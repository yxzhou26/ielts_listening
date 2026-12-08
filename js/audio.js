(function (root) {
  'use strict';

  const AURL_CACHE_KEY = 'ielts_fsrs_audio_urls_v1';
  const AISTUDIO_CFG_KEY = 'ielts_fsrs_aistudio_cfg_v1';
  const IDB_NAME = 'ielts_fsrs_ai_audio_db';
  const IDB_STORE = 'clips';
  const TTS_FIXES = {
    'OHPEN': 'open',
    'give sb. A sack': 'give sb. a sack',
    '综合测试': 'test'
  };

  let voices = [];
  let voicesLoaded = false;
  const badVoices = new Set();
  const realFailures = new Map();
  const memAudioCache = new Map();
  const inflightMap = new Map();
  let audioUrls = {};
  try {
    if (typeof localStorage !== 'undefined') {
      audioUrls = JSON.parse(localStorage.getItem(AURL_CACHE_KEY) || '{}');
    }
  } catch (e) { audioUrls = {}; }

  let speakSeq = 0;
  let activeSpeechCancel = null;
  let activeAudioCancel = null;
  let statusHandler = null;
  let dbPromise = null;

  function setStatusHandler(fn) {
    statusHandler = typeof fn === 'function' ? fn : null;
  }

  function notifyStatus(msg, isError) {
    if (statusHandler) statusHandler(msg, !!isError);
  }

  function defaultAiStudioConfig() {
    return {
      apiKey: '',
      model: 'gemini-2.5-flash-preview-tts',
      voiceName: 'Kore',
      accent: 'uk'
    };
  }

  function loadAiStudioConfig() {
    const def = defaultAiStudioConfig();
    try {
      if (typeof localStorage === 'undefined') return def;
      const raw = JSON.parse(localStorage.getItem(AISTUDIO_CFG_KEY) || '{}');
      return {
        apiKey: String(raw.apiKey || '').trim(),
        model: raw.model || def.model,
        voiceName: raw.voiceName || def.voiceName,
        accent: raw.accent === 'au' || raw.accent === 'us' ? raw.accent : 'uk'
      };
    } catch (e) {
      return def;
    }
  }

  function saveAiStudioConfig(cfg) {
    const def = defaultAiStudioConfig();
    const next = {
      apiKey: String((cfg && cfg.apiKey) || '').trim(),
      model: (cfg && cfg.model) || def.model,
      voiceName: (cfg && cfg.voiceName) || def.voiceName,
      accent: (cfg && (cfg.accent === 'au' || cfg.accent === 'us')) ? cfg.accent : 'uk'
    };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AISTUDIO_CFG_KEY, JSON.stringify(next));
      }
    } catch (e) {}
    return next;
  }

  function initVoices() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const v = window.speechSynthesis.getVoices();
    if (v && v.length) {
      voices = v;
      voicesLoaded = true;
    }
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    initVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = initVoices;
    }
  }

  function normalizeTtsText(w) {
    let t = TTS_FIXES[w] || String(w || '');
    t = t
      .replace(/\(.*?\)/g, '')
      .replace(/=.*$/, '')
      .replace(/\bsth\./gi, 'something')
      .replace(/\bsb\./gi, 'somebody')
      .replace(/,(\S)/g, ', $1')
      .replace(/\./g, '');
    return t.replace(/\ba\b/gi, function (m) { return m === 'A' ? 'A' : 'uh'; }).trim();
  }

  function buildGeminiTtsPrompt(cleanedText, accent) {
    const t = String(cleanedText || '').trim();
    const isPhrase = /\s/.test(t);
    if (accent === 'au') {
      return 'Say naturally in an Australian accent: ' + t;
    }
    if (accent === 'us') {
      return 'Say naturally in an American accent: ' + t;
    }
    return (isPhrase ? 'Say naturally in a conversational British accent: ' : 'Say clearly in a British accent: ') + t;
  }

  function base64ToBytes(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined' && typeof atob === 'undefined') {
      const buf = Buffer.from(clean, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function parseSampleRate(mimeType) {
    const m = String(mimeType || '').match(/rate=(\d+)/i);
    const sr = m ? parseInt(m[1], 10) : 24000;
    return Number.isFinite(sr) && sr > 0 ? sr : 24000;
  }

  function writeAscii(view, offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  function pcmToWavBuffer(pcmBytes, sampleRate) {
    const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes || 0);
    const sr = Number(sampleRate) || 24000;
    const dataLen = bytes.byteLength & ~1;
    const buffer = new ArrayBuffer(44 + dataLen);
    const view = new DataView(buffer);

    writeAscii(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataLen, true);
    writeAscii(view, 8, 'WAVE');
    writeAscii(view, 12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
    view.setUint16(22, 1, true);  // NumChannels = 1 (Mono)
    view.setUint32(24, sr, true); // SampleRate
    view.setUint32(28, sr * 2, true); // ByteRate = SampleRate * 1 * 16/8
    view.setUint16(32, 2, true);  // BlockAlign = 2
    view.setUint16(34, 16, true); // BitsPerSample = 16
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataLen, true);

    new Uint8Array(buffer, 44).set(bytes.subarray(0, dataLen));
    return buffer;
  }

  function isRiffWav(bytes) {
    return bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  }

  function toPlayableAudio(base64Data, mimeType) {
    const bytes = base64ToBytes(base64Data);
    const mt = String(mimeType || '').toLowerCase();
    if (isRiffWav(bytes) || mt.indexOf('audio/mpeg') === 0 || mt.indexOf('audio/mp3') === 0 || mt.indexOf('audio/ogg') === 0) {
      const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return { buffer: exact, mimeType: isRiffWav(bytes) ? 'audio/wav' : mt };
    }
    const sr = parseSampleRate(mimeType);
    return { buffer: pcmToWavBuffer(bytes, sr), mimeType: 'audio/wav' };
  }

  function openAudioDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function (e) {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function (e) { resolve(e.target.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function cacheGet(key) {
    if (memAudioCache.has(key)) return memAudioCache.get(key);
    const db = await openAudioDb();
    if (!db) return null;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = function () {
          const rec = req.result || null;
          if (rec && rec.buffer) memAudioCache.set(key, rec);
          resolve(rec);
        };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function cachePut(rec) {
    memAudioCache.set(rec.key, rec);
    const db = await openAudioDb();
    if (!db) return;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(rec);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      } catch (e) {
        resolve();
      }
    });
  }

  async function getCachedClipCount() {
    const db = await openAudioDb();
    if (!db) return memAudioCache.size;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).count();
        req.onsuccess = function () { resolve(Number(req.result) || 0); };
        req.onerror = function () { resolve(memAudioCache.size); };
      } catch (e) {
        resolve(memAudioCache.size);
      }
    });
  }

  async function clearAudioCache() {
    memAudioCache.clear();
    const db = await openAudioDb();
    if (!db) return;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      } catch (e) {
        resolve();
      }
    });
  }

  function makeCacheKey(cleanedText, cfg) {
    return [cfg.model, cfg.voiceName, cfg.accent, cleanedText.toLowerCase()].join('|');
  }

  async function synthesizeAiStudioAudio(cleanedText, cfgOverride, fetchImpl) {
    const cfg = cfgOverride || loadAiStudioConfig();
    if (!cfg.apiKey) throw new Error('MISSING_API_KEY');
    const cacheKey = makeCacheKey(cleanedText, cfg);

    const cached = await cacheGet(cacheKey);
    if (cached && cached.buffer) {
      return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/wav', fromCache: true };
    }

    if (inflightMap.has(cacheKey)) {
      return inflightMap.get(cacheKey);
    }

    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('FETCH_UNAVAILABLE');

    const promise = (async function () {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(cfg.model) + ':generateContent';
      const promptText = buildGeminiTtsPrompt(cleanedText, cfg.accent);
      const body = {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: cfg.voiceName }
            }
          }
        }
      };

      const res = await f(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey
        },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        let detail = 'HTTP ' + res.status;
        try {
          const errJson = await res.json();
          if (errJson && errJson.error && errJson.error.message) detail += ': ' + errJson.error.message;
        } catch (e) {}
        const err = new Error(detail);
        err.status = res.status;
        throw err;
      }

      const data = await res.json();
      const parts = (data && data.candidates && data.candidates[0] &&
        data.candidates[0].content && data.candidates[0].content.parts) || [];
      let audioPart = null;
      for (let i = 0; i < parts.length; i++) {
        const inline = parts[i].inlineData || parts[i].inline_data;
        if (inline && inline.data) {
          audioPart = inline;
          break;
        }
      }
      if (!audioPart) throw new Error('NO_AUDIO_IN_RESPONSE');

      const playable = toPlayableAudio(audioPart.data, audioPart.mimeType || audioPart.mime_type);
      await cachePut({
        key: cacheKey,
        buffer: playable.buffer,
        mimeType: playable.mimeType,
        createdAt: Date.now()
      });
      return { buffer: playable.buffer, mimeType: playable.mimeType, fromCache: false };
    })();

    inflightMap.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      inflightMap.delete(cacheKey);
    }
  }

  function voiceScore(v) {
    const name = v.name || '';
    const lang = (v.lang || '').toLowerCase().replace('_', '-');
    const online = /online|natural|neural|enhanced/i.test(name);
    const remote = v.localService === false;
    let s = 0;
    if (lang.indexOf('en-gb') === 0) s += 100;
    else if (lang.indexOf('en-au') === 0) s += 80;
    else if (lang.indexOf('en-us') === 0) s += 60;
    else if (lang.indexOf('en') === 0) s += 40;
    if (!online && !remote) s += 60;
    if (remote) s -= 30;
    if (badVoices.has(name)) s -= 200;
    return s;
  }

  function waitVoices(ms) {
    return new Promise(function (resolve) {
      if (voicesLoaded || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve();
        return;
      }
      const t0 = Date.now();
      const iv = setInterval(function () {
        initVoices();
        if (voicesLoaded || Date.now() - t0 > ms) {
          clearInterval(iv);
          resolve();
        }
      }, 80);
    });
  }

  function playLocalTts(text, rate, playId) {
    return new Promise(function (resolve) {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve(false);
        return;
      }
      waitVoices(1000).then(function () {
        if (playId !== speakSeq) { resolve(null); return; }
        const t = normalizeTtsText(text);
        const sp = Math.max(0.5, Math.min(2, Number(rate) || 1));
        const candidates = voices.slice()
          .filter(function (v) { return /^en/i.test(v.lang || ''); })
          .sort(function (a, b) { return voiceScore(b) - voiceScore(a); })
          .slice(0, 4);
        if (!candidates.length || !candidates.some(function (v) { return v.localService !== false; })) {
          resolve(false);
          return;
        }
        let resolved = false;
        let attemptCleanup = function () {};
        const done = function (val) {
          if (resolved) return;
          resolved = true;
          attemptCleanup();
          if (activeSpeechCancel === cancel) activeSpeechCancel = null;
          resolve(val);
        };
        const cancel = function () { done(null); };
        activeSpeechCancel = cancel;

        const speakAt = function (idx) {
          if (resolved) return;
          if (playId !== speakSeq) { done(null); return; }
          while (idx < candidates.length && badVoices.has(candidates[idx].name)) idx++;
          if (idx >= candidates.length) { done(false); return; }
          const v = candidates[idx];
          let attemptDone = false;
          let startTimer = null;
          let endTimer = null;
          const u = new SpeechSynthesisUtterance(t);
          u.voice = v;
          u.lang = v.lang;
          u.rate = sp;

          const clearAttempt = function () {
            if (startTimer) clearTimeout(startTimer);
            if (endTimer) clearTimeout(endTimer);
            u.onstart = u.onend = u.onerror = null;
          };
          attemptCleanup = clearAttempt;
          const fail = function () {
            if (attemptDone || resolved) return;
            attemptDone = true;
            clearAttempt();
            badVoices.add(v.name);
            window.speechSynthesis.cancel();
            setTimeout(function () { speakAt(idx + 1); }, 50);
          };

          u.onstart = function () {
            if (attemptDone || resolved) return;
            if (startTimer) { clearTimeout(startTimer); startTimer = null; }
            notifyStatus('🔊 本地英音 (' + v.lang + ' · ' + sp + 'x)');
            const est = Math.max(10000, Math.min(45000, (t.length * 420 / sp) + 6000));
            endTimer = setTimeout(fail, est);
          };
          u.onend = function () {
            if (attemptDone || resolved) return;
            attemptDone = true;
            clearAttempt();
            done(true);
          };
          u.onerror = fail;
          window.speechSynthesis.cancel();
          setTimeout(function () {
            if (attemptDone || resolved) return;
            try { window.speechSynthesis.speak(u); } catch (e) { fail(); }
          }, 50);
          startTimer = setTimeout(fail, 2500);
        };
        speakAt(0);
      });
    });
  }

  function playRemoteAudio(url, label, rate, playId, onCleanup) {
    return new Promise(function (resolve) {
      if (playId !== speakSeq) {
        if (onCleanup) onCleanup();
        resolve('cancelled');
        return;
      }
      if (typeof Audio === 'undefined') {
        if (onCleanup) onCleanup();
        resolve('error');
        return;
      }
      let settled = false;
      let loadTimer = null;
      let playTimer = null;
      const a = new Audio();
      const finish = function (reason) {
        if (settled) return;
        settled = true;
        if (loadTimer) clearTimeout(loadTimer);
        if (playTimer) clearTimeout(playTimer);
        a.onplaying = a.onended = a.onerror = null;
        if (reason !== 'ended') { try { a.pause(); } catch (e) {} }
        if (activeAudioCancel === cancel) activeAudioCancel = null;
        if (onCleanup) { try { onCleanup(); } catch (e) {} }
        resolve(reason);
      };
      const cancel = function () { finish('cancelled'); };
      activeAudioCancel = cancel;
      a.preload = 'auto';
      a.playbackRate = Math.max(0.5, Math.min(2, Number(rate) || 1));
      a.onplaying = function () {
        if (playId !== speakSeq) { finish('cancelled'); return; }
        if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
        notifyStatus('🔊 ' + label + ' (' + a.playbackRate + 'x)');
        playTimer = setTimeout(function () { finish('timeout'); }, 25000);
      };
      a.onended = function () { finish('ended'); };
      a.onerror = function () { finish('error'); };
      loadTimer = setTimeout(function () { finish('timeout'); }, 7000);
      try {
        a.src = url;
        const p = a.play();
        if (p && p.catch) {
          p.catch(function (err) {
            finish(err && err.name === 'NotAllowedError' ? 'blocked' : 'error');
          });
        }
      } catch (e) {
        finish('error');
      }
    });
  }

  function youdaoUrl(text, type) {
    return 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(text) + '&type=' + type;
  }

  async function fetchDictionaryAudio(word) {
    const failedAt = realFailures.get(word) || 0;
    if (failedAt && Date.now() - failedAt < 60000) return null;
    if (audioUrls[word]) return audioUrls[word];
    try {
      const res = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const ph = (data && data[0] && data[0].phonetics) || [];
      const uk = ph.find(function (x) { return x.audio && /uk|_gb/i.test(x.audio); });
      const any = ph.find(function (x) { return x.audio; });
      const url = uk ? uk.audio : (any ? any.audio : null);
      if (url) {
        audioUrls[word] = url;
        try { localStorage.setItem(AURL_CACHE_KEY, JSON.stringify(audioUrls)); } catch (e) {}
        return url;
      }
    } catch (e) {}
    realFailures.set(word, Date.now());
    return null;
  }

  function stop() {
    speakSeq++;
    if (activeSpeechCancel) { const c = activeSpeechCancel; activeSpeechCancel = null; c(); }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (activeAudioCancel) { const c = activeAudioCancel; activeAudioCancel = null; c(); }
  }

  function accentLabel(acc) {
    if (acc === 'au') return '澳音';
    if (acc === 'us') return '美音';
    return '英音';
  }

  async function prefetch(word) {
    const cfg = loadAiStudioConfig();
    if (!cfg.apiKey) return;
    const cleaned = normalizeTtsText(word);
    if (!cleaned) return;
    try {
      await synthesizeAiStudioAudio(cleaned, cfg);
    } catch (e) {
      // Quietly ignore prefetch errors
    }
  }

  async function speak(word, opts) {
    stop();
    const myId = speakSeq;
    const o = opts || {};
    const rate = Number(o.rate) || 1.25;
    const voiceMode = o.voice || 'tts';
    const cleaned = normalizeTtsText(word);
    if (!cleaned) return false;

    if (voiceMode === 'aistudio') {
      const cfg = loadAiStudioConfig();
      if (!cfg.apiKey) {
        notifyStatus('⚠️ 未配置 AI Studio Key，已临时回退默认英音', true);
      } else {
        try {
          notifyStatus('✨ AI Studio (' + cfg.voiceName + ' · ' + accentLabel(cfg.accent) + ') 生成中…');
          const res = await synthesizeAiStudioAudio(cleaned, cfg);
          if (myId !== speakSeq) return false;
          const blobUrl = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
          const label = 'AI Studio · ' + cfg.voiceName + ' · ' + accentLabel(cfg.accent) + (res.fromCache ? ' · 已缓存' : '');
          const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
            URL.revokeObjectURL(blobUrl);
          });
          if (playRes === 'ended') return true;
          if (playRes === 'cancelled') return false;
          if (playRes === 'blocked') {
            notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
            return false;
          }
        } catch (err) {
          if (myId !== speakSeq) return false;
          const msg = (err && err.status === 429)
            ? '⚠️ AI Studio 触发频率限制，本词临时降级常规英音'
            : ('⚠️ AI Studio 失败 (' + (err ? err.message : '未知错误') + ')，临时降级常规英音');
          notifyStatus(msg, true);
        }
      }
    }

    const isSingle = !/\s/.test(cleaned) && /^[A-Za-z'’-]+$/.test(cleaned);
    if (voiceMode === 'real' && isSingle) {
      notifyStatus('正在加载词典真人发音…');
      const dictUrl = await fetchDictionaryAudio(cleaned);
      if (myId !== speakSeq) return false;
      if (dictUrl) {
        const res = await playRemoteAudio(dictUrl, '词典真人发音', rate, myId);
        if (res === 'ended') return true;
        if (res === 'cancelled') return false;
      }
    }

    const localOk = await playLocalTts(word, rate, myId);
    if (localOk === true) return true;
    if (localOk === null || myId !== speakSeq) return false;

    const youdaoTypes = [2, 1];
    for (let i = 0; i < youdaoTypes.length; i++) {
      const t = youdaoTypes[i];
      const label = t === 2 ? '有道英音' : '有道美音';
      const r = await playRemoteAudio(youdaoUrl(cleaned, t), label, rate, myId);
      if (r === 'ended') return true;
      if (r === 'cancelled') return false;
      if (r === 'blocked') {
        notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
        return false;
      }
    }

    const tokens = cleaned.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || [];
    if (tokens.length > 1) {
      for (let i = 0; i < tokens.length; i++) {
        const r = await playRemoteAudio(youdaoUrl(tokens[i], 2), '逐词英音', rate, myId);
        if (r === 'cancelled') return false;
      }
      return true;
    }

    notifyStatus('发音失败，请检查网络连接或浏览器语音权限', true);
    return false;
  }

  const api = {
    speak: speak,
    prefetch: prefetch,
    stop: stop,
    setStatusHandler: setStatusHandler,
    normalizeTtsText: normalizeTtsText,
    loadAiStudioConfig: loadAiStudioConfig,
    saveAiStudioConfig: saveAiStudioConfig,
    buildGeminiTtsPrompt: buildGeminiTtsPrompt,
    pcmToWavBuffer: pcmToWavBuffer,
    toPlayableAudio: toPlayableAudio,
    synthesizeAiStudioAudio: synthesizeAiStudioAudio,
    getCachedClipCount: getCachedClipCount,
    clearAudioCache: clearAudioCache
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.AudioEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
