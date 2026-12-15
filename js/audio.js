(function (root) {
  'use strict';

  const AURL_CACHE_KEY = 'ielts_fsrs_audio_urls_v1';
  const AISTUDIO_CFG_KEY = 'ielts_fsrs_aistudio_cfg_v1';
  const KOKORO_CFG_KEY = 'ielts_fsrs_kokoro_cfg_v1';
  const GEMINI_QUOTA_KEY = 'ielts_fsrs_gemini_quota_v1';
  const ASSET_VER = '20261215g';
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
  let audioUrlsSaveTimer = null;
  try {
    if (typeof localStorage !== 'undefined') {
      audioUrls = JSON.parse(localStorage.getItem(AURL_CACHE_KEY) || '{}');
    }
  } catch (e) { audioUrls = {}; }

  function scheduleSaveAudioUrls() {
    if (typeof localStorage === 'undefined') return;
    if (audioUrlsSaveTimer) return;
    audioUrlsSaveTimer = setTimeout(function () {
      audioUrlsSaveTimer = null;
      try { localStorage.setItem(AURL_CACHE_KEY, JSON.stringify(audioUrls)); } catch (e) {}
    }, 500);
  }

  let speakSeq = 0;
  let activeSpeechCancel = null;
  let activeAudioCancel = null;
  let statusHandler = null;
  let dbPromise = null;

  // Full-corpus dual-lane parallel initializer state
  let initListeners = [];
  let initAbortFlag = false;
  let initLastEmitMs = 0;
  let initEmitTimer = null;
  let initStartedAtMs = 0;

  function createDefaultLaneStates() {
    return {
      ai: {
        enabled: false,
        provider: 'aistudio',
        backend: '',
        status: 'idle',
        concurrency: 6,
        active: 0,
        total: 0,
        cached: 0,
        fallbackCached: 0,
        fallbackReady: 0,
        processed: 0,
        sessionAdded: 0,
        currentWord: '',
        currentChap: '',
        waitSeconds: 0,
        errorMsg: ''
      },
      single: {
        enabled: false,
        provider: 'dict',
        status: 'idle',
        concurrency: 12,
        active: 0,
        total: 0,
        cached: 0,
        youdaoReady: 0,
        processed: 0,
        sessionAdded: 0,
        currentWord: '',
        currentChap: '',
        errorMsg: ''
      }
    };
  }

  let initState = {
    running: false,
    status: 'idle', // 'idle' | 'running' | 'waiting' | 'paused' | 'quota_daily' | 'done' | 'error'
    mode: 'dual', // 'dual' | 'phrases' | 'singles'
    total: 0,
    cached: 0,
    sessionAdded: 0,
    currentWord: '',
    currentChap: '',
    waitSeconds: 0,
    errorMsg: '',
    speedPerMin: 0,
    lanes: createDefaultLaneStates()
  };

  function setStatusHandler(fn) {
    statusHandler = typeof fn === 'function' ? fn : null;
  }

  function notifyStatus(msg, isError) {
    if (statusHandler) statusHandler(msg, !!isError);
  }

  function onCorpusInitProgress(fn) {
    if (typeof fn === 'function') initListeners.push(fn);
    return function () {
      initListeners = initListeners.filter(function (x) { return x !== fn; });
    };
  }

  function cloneInitState() {
    return Object.assign({}, initState, {
      lanes: {
        ai: Object.assign({}, initState.lanes.ai),
        single: Object.assign({}, initState.lanes.single)
      }
    });
  }

  function emitInitProgress(force) {
    const dispatch = function () {
      initLastEmitMs = Date.now();
      const snap = cloneInitState();
      initListeners.forEach(function (fn) {
        try { fn(snap); } catch (e) {}
      });
    };

    if (force) {
      if (initEmitTimer) {
        clearTimeout(initEmitTimer);
        initEmitTimer = null;
      }
      dispatch();
      return;
    }

    const elapsed = Date.now() - initLastEmitMs;
    if (elapsed >= 120) {
      dispatch();
    } else if (!initEmitTimer) {
      initEmitTimer = setTimeout(function () {
        initEmitTimer = null;
        dispatch();
      }, Math.max(20, 120 - elapsed));
    }
  }

  function getCorpusInitState() {
    return cloneInitState();
  }

  // 语音线路：google = Google AI Studio 直连（x-goog-api-key）；aisoui = Aisoui 中转（Bearer + /v1/audio/speech）
  const AISOUI_SPEECH_URL = 'https://api.aisoui.com/v1/audio/speech';
  const GOOGLE_TTS_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

  function inferTtsProvider(apiKey) {
    return /^sk-/i.test(String(apiKey || '').trim()) ? 'aisoui' : 'google';
  }

  function resolveTtsProvider(cfg) {
    const p = cfg && cfg.provider;
    if (p === 'aisoui' || p === 'google') return p;
    return inferTtsProvider(cfg && cfg.apiKey);
  }

  // Key 形态与所选线路互相冲突时，直接把话说明白：
  // 否则 sk-live-… 被发到 Google 只会得到一句 "API key not valid"（HTTP 400），很难反应过来是线路选错了。
  function keyProviderMismatch(cfg) {
    const key = String((cfg && cfg.apiKey) || '').trim();
    if (!key) return '';
    const provider = resolveTtsProvider(cfg);
    if (provider === 'google' && /^sk-/i.test(key)) {
      return 'sk-… 是 Aisoui 中转密钥，请把「接口线路」切到「Aisoui 中转」';
    }
    if (provider === 'aisoui' && /^AIza/i.test(key)) {
      return 'AIza… 是 Google 直连密钥，请把「接口线路」切到「Google AI Studio 直连」';
    }
    return '';
  }

  function defaultAiStudioConfig() {
    return {
      apiKey: '',
      provider: 'aisoui',
      model: 'gemini-3.8-flash-tts',
      voiceName: 'Kore',
      accent: 'uk'
    };
  }

  function loadAiStudioConfig() {
    const def = defaultAiStudioConfig();
    try {
      if (typeof localStorage === 'undefined') return def;
      const raw = JSON.parse(localStorage.getItem(AISTUDIO_CFG_KEY) || '{}');
      const apiKey = String(raw.apiKey || '').trim();
      // 老配置没有 provider 字段：按 Key 形态推断（AIza… → Google 直连，sk-… → Aisoui）
      const provider = (raw.provider === 'aisoui' || raw.provider === 'google')
        ? raw.provider
        : (apiKey ? inferTtsProvider(apiKey) : def.provider);
      return {
        apiKey: apiKey,
        provider: provider,
        model: raw.model || def.model,
        voiceName: raw.voiceName || def.voiceName,
        accent: raw.accent === 'au' || raw.accent === 'us' ? raw.accent : 'uk'
      };
    } catch (e) {
      return def;
    }
  }

  let geminiQuotaMem = null;

  function todayLocalStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function loadGeminiQuotaMark() {
    if (geminiQuotaMem) return geminiQuotaMem;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = JSON.parse(localStorage.getItem(GEMINI_QUOTA_KEY) || 'null');
        if (raw && typeof raw === 'object') {
          geminiQuotaMem = raw;
          return raw;
        }
      }
    } catch (e) {}
    return null;
  }

  function markGeminiDailyQuotaExhausted(apiKey, model) {
    const mark = {
      day: todayLocalStr(),
      keyTail: String(apiKey || '').slice(-6),
      model: String(model || ''),
      at: Date.now()
    };
    geminiQuotaMem = mark;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GEMINI_QUOTA_KEY, JSON.stringify(mark));
      }
    } catch (e) {}
    return mark;
  }

  function clearGeminiDailyQuotaMark() {
    geminiQuotaMem = null;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(GEMINI_QUOTA_KEY);
      }
    } catch (e) {}
  }

  function isGeminiQuotaExhaustedToday(apiKey, model) {
    const mark = loadGeminiQuotaMark();
    if (!mark || mark.day !== todayLocalStr()) return false;
    if (mark.keyTail !== String(apiKey || '').slice(-6)) return false;
    if (!mark.model || !model) return true;
    return mark.model === String(model);
  }

  function saveAiStudioConfig(cfg) {
    const prev = loadAiStudioConfig();
    const def = defaultAiStudioConfig();
    const apiKey = String((cfg && cfg.apiKey) || '').trim();
    const explicitProvider = cfg && (cfg.provider === 'aisoui' || cfg.provider === 'google')
      ? cfg.provider
      : '';
    const next = {
      apiKey: apiKey,
      provider: explicitProvider || (apiKey ? inferTtsProvider(apiKey) : prev.provider),
      model: (cfg && cfg.model) || def.model,
      voiceName: (cfg && cfg.voiceName) || def.voiceName,
      accent: (cfg && (cfg.accent === 'au' || cfg.accent === 'us')) ? cfg.accent : 'uk'
    };
    if (next.apiKey !== prev.apiKey || next.model !== prev.model || next.provider !== prev.provider) {
      clearGeminiDailyQuotaMark();
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AISTUDIO_CFG_KEY, JSON.stringify(next));
      }
    } catch (e) {}
    return next;
  }

  function defaultKokoroConfig() {
    return {
      voice: 'bf_emma',
      dtype: 'auto',
      device: 'auto',
      workers: 4
    };
  }

  function loadKokoroConfig() {
    const def = defaultKokoroConfig();
    try {
      if (typeof localStorage === 'undefined') return def;
      const raw = JSON.parse(localStorage.getItem(KOKORO_CFG_KEY) || '{}');
      const workers = Math.max(1, Math.min(8, parseInt(raw.workers, 10) || def.workers));
      return {
        voice: raw.voice || def.voice,
        dtype: raw.dtype || def.dtype,
        device: (raw.device === 'wasm' || raw.device === 'webgpu') ? raw.device : 'auto',
        workers: workers
      };
    } catch (e) {
      return def;
    }
  }

  function saveKokoroConfig(cfg) {
    const prev = loadKokoroConfig();
    const def = defaultKokoroConfig();
    const workers = Math.max(1, Math.min(8, parseInt(cfg && cfg.workers, 10) || def.workers));
    const next = {
      voice: (cfg && cfg.voice) || def.voice,
      dtype: (cfg && cfg.dtype) || def.dtype,
      device: (cfg && (cfg.device === 'wasm' || cfg.device === 'webgpu')) ? cfg.device : 'auto',
      workers: workers
    };
    if (next.device !== prev.device || next.dtype !== prev.dtype) {
      resetKokoroPool();
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(KOKORO_CFG_KEY, JSON.stringify(next));
      }
    } catch (e) {}
    return next;
  }

  function makeKokoroCacheKey(cleanedText, kCfg) {
    const kc = kCfg || loadKokoroConfig();
    return 'kokoro2|' + (kc.voice || 'bf_emma') + '|' + String(cleanedText || '').trim().toLowerCase();
  }

  function prepareKokoroText(rawText) {
    let t = normalizeTtsText(rawText);
    t = t.replace(/^[^\w]+|[^\w.!?]+$/g, '').trim();
    if (!t || !/[A-Za-z0-9]/.test(t)) return '';
    if (!/[.!?]$/.test(t)) t += '.';
    return t;
  }

  function validateKokoroPcm16(pcmBytes, sampleRate, text) {
    const sr = Number(sampleRate) || 24000;
    const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes || 0);
    const evenLen = bytes.byteLength & ~1;
    const n = evenLen / 2;
    if (n < Math.floor(sr * 0.08)) {
      return { ok: false, reason: 'TOO_SHORT', rms: 0, durMs: (n / sr) * 1000 };
    }
    const durMs = (n / sr) * 1000;
    const cleanLen = String(text || '').replace(/[^A-Za-z0-9]/g, '').length || 4;
    if (durMs > Math.max(4000, cleanLen * 320 + 2500)) {
      return { ok: false, reason: 'RUNAWAY_DURATION', rms: 0, durMs: durMs };
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, evenLen);
    let sumSq = 0;
    let clipped = 0;
    let zcrCount = 0;
    let prevPos = view.getInt16(0, true) >= 0;
    for (let i = 0; i < n; i++) {
      const s = view.getInt16(i * 2, true) / 32768;
      sumSq += s * s;
      if (Math.abs(s) >= 0.99) clipped++;
      const pos = s >= 0;
      if (i > 0 && pos !== prevPos) zcrCount++;
      prevPos = pos;
    }
    const rms = Math.sqrt(sumSq / n);
    if (rms < 0.003) return { ok: false, reason: 'SILENCE', rms: rms, durMs: durMs };
    if ((clipped / n) > 0.18) return { ok: false, reason: 'HEAVY_CLIPPING', rms: rms, durMs: durMs };
    if ((zcrCount / n) > 0.38) return { ok: false, reason: 'STATIC_NOISE', rms: rms, durMs: durMs };
    return { ok: true, reason: '', rms: rms, durMs: durMs };
  }

  function float32ToPcm16Bytes(samples) {
    const len = samples ? samples.length : 0;
    const bytes = new Uint8Array(len * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < len; i++) {
      let s = samples[i];
      if (!Number.isFinite(s)) s = 0;
      else if (s > 1) s = 1;
      else if (s < -1) s = -1;
      const val = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      view.setInt16(i * 2, val, true);
    }
    return bytes;
  }

  const kokoroPool = [];
  let kokoroReqSeq = 0;
  let kokoroProgressCb = null;
  let kokoroRuntimeInfo = { device: '', dtype: '', poolSize: 0, fallbackReason: '' };

  function resetKokoroPool() {
    for (let i = 0; i < kokoroPool.length; i++) {
      const slot = kokoroPool[i];
      if (!slot) continue;
      if (slot.pending) {
        slot.pending.forEach(function (req) {
          req.reject(new Error('Kokoro 推理池已重置'));
        });
        slot.pending.clear();
      }
      if (slot.worker && typeof slot.worker.terminate === 'function') {
        try { slot.worker.terminate(); } catch (e) {}
      }
    }
    kokoroPool.length = 0;
    kokoroRuntimeInfo = { device: '', dtype: '', poolSize: 0, fallbackReason: '' };
  }

  function getKokoroRuntimeInfo() {
    return Object.assign({}, kokoroRuntimeInfo);
  }

  function createKokoroSlot(slotIdx) {
    if (kokoroPool[slotIdx] && kokoroPool[slotIdx].worker) return kokoroPool[slotIdx];
    if (typeof Worker === 'undefined') throw new Error('当前环境不支持 Web Worker');
    const worker = new Worker('js/kokoro-worker.js?v=' + ASSET_VER, { type: 'module' });
    const slot = {
      index: slotIdx,
      worker: worker,
      pending: new Map(),
      readyPromise: null,
      ready: false,
      device: '',
      dtype: ''
    };
    worker.onmessage = function (event) {
      const d = event.data || {};
      if (d.type === 'progress') {
        if (kokoroProgressCb && (slotIdx === 0 || d.workerIndex === 0)) {
          try { kokoroProgressCb(d); } catch (e) {}
        }
        return;
      }
      if (d.device) {
        slot.device = d.device;
        slot.dtype = d.dtype || slot.dtype;
        kokoroRuntimeInfo.device = d.device;
        kokoroRuntimeInfo.dtype = d.dtype || kokoroRuntimeInfo.dtype;
      }
      if (d.fallbackReason) {
        kokoroRuntimeInfo.fallbackReason = d.fallbackReason;
      }
      const req = slot.pending.get(d.id);
      if (!req) return;
      slot.pending.delete(d.id);
      if (d.type === 'error') {
        req.reject(new Error(d.message || 'Kokoro 推理失败'));
      } else {
        req.resolve(d);
      }
    };
    worker.onerror = function (err) {
      const msg = (err && err.message) || 'Kokoro Web Worker 加载失败';
      slot.pending.forEach(function (req) {
        req.reject(new Error(msg));
      });
      slot.pending.clear();
      slot.worker = null;
      slot.ready = false;
      slot.readyPromise = null;
    };
    kokoroPool[slotIdx] = slot;
    return slot;
  }

  function callKokoroSlot(slot, payload) {
    const id = ++kokoroReqSeq;
    return new Promise(function (resolve, reject) {
      slot.pending.set(id, { resolve: resolve, reject: reject });
      slot.worker.postMessage(Object.assign({}, payload, { id: id, workerIndex: slot.index }));
    });
  }

  async function initSingleKokoroSlot(slotIdx, kCfg, onProgress) {
    const slot = createKokoroSlot(slotIdx);
    if (slot.ready) return { device: slot.device, dtype: slot.dtype };
    if (slot.readyPromise) return slot.readyPromise;
    const prevCb = kokoroProgressCb;
    if (typeof onProgress === 'function') kokoroProgressCb = onProgress;
    slot.readyPromise = (async function () {
      try {
        const res = await callKokoroSlot(slot, {
          type: 'init',
          dtype: kCfg.dtype || 'auto',
          device: kCfg.device || 'auto'
        });
        slot.ready = true;
        slot.device = res.device || '';
        slot.dtype = res.dtype || '';
        kokoroRuntimeInfo.device = slot.device;
        kokoroRuntimeInfo.dtype = slot.dtype;
        if (res.fallbackReason) kokoroRuntimeInfo.fallbackReason = res.fallbackReason;
        kokoroRuntimeInfo.poolSize = Math.max(kokoroRuntimeInfo.poolSize, kokoroPool.filter(Boolean).length);
        return res;
      } finally {
        if (typeof onProgress === 'function') kokoroProgressCb = prevCb;
      }
    })();
    try {
      return await slot.readyPromise;
    } catch (err) {
      slot.readyPromise = null;
      throw err;
    }
  }

  async function ensureKokoroPool(desiredSize, kCfgOverride, onProgress) {
    const kc = kCfgOverride || loadKokoroConfig();
    const size = Math.max(1, Math.min(8, parseInt(desiredSize, 10) || kc.workers || 4));
    // Warm slot 0 first so the ONNX model is downloaded once into Cache Storage before spinning up extra workers
    const firstInfo = await initSingleKokoroSlot(0, kc, onProgress);
    if (size > 1) {
      const rest = [];
      for (let i = 1; i < size; i++) {
        rest.push(initSingleKokoroSlot(i, kc, null));
      }
      await Promise.all(rest);
    }
    kokoroRuntimeInfo.poolSize = size;
    return getKokoroRuntimeInfo();
  }

  async function ensureKokoroReady(kCfgOverride, onProgress) {
    const kc = kCfgOverride || loadKokoroConfig();
    return initSingleKokoroSlot(0, kc, onProgress);
  }

  function pickKokoroSlot(preferredIdx, kCfg) {
    if (typeof preferredIdx === 'number' && preferredIdx >= 0 && kokoroPool[preferredIdx] && kokoroPool[preferredIdx].worker) {
      return kokoroPool[preferredIdx];
    }
    let best = null;
    for (let i = 0; i < kokoroPool.length; i++) {
      const s = kokoroPool[i];
      if (!s || !s.worker) continue;
      if (!best || s.pending.size < best.pending.size) best = s;
    }
    return best || createKokoroSlot(0);
  }

  async function synthesizeKokoroAudio(cleanedText, kCfgOverride, opts) {
    const kc = kCfgOverride || loadKokoroConfig();
    const o = opts || {};
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned) throw new Error('EMPTY_TEXT');
    const cacheKey = makeKokoroCacheKey(cleaned, kc);

    const cached = await cacheGet(cacheKey);
    if (cached && cached.buffer) {
      return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/wav', fromCache: true };
    }
    if (inflightMap.has(cacheKey)) {
      return inflightMap.get(cacheKey);
    }

    const prevCb = kokoroProgressCb;
    if (typeof o.onProgress === 'function') kokoroProgressCb = o.onProgress;

    const promise = (async function () {
      const promptText = prepareKokoroText(cleaned);
      if (!promptText) throw new Error('EMPTY_KOKORO_TEXT');
      let pcmBytes;
      let sampleRate = 24000;
      if (typeof o.kokoroSynthImpl === 'function') {
        const res = await o.kokoroSynthImpl(promptText, kc);
        sampleRate = (res && res.sampleRate) || 24000;
        if (res && res.pcmBytes) {
          pcmBytes = res.pcmBytes instanceof Uint8Array ? res.pcmBytes : new Uint8Array(res.pcmBytes);
        } else if (res && res.audio) {
          pcmBytes = float32ToPcm16Bytes(res.audio);
        } else {
          throw new Error('KOKORO_EMPTY_AUDIO');
        }
      } else {
        const targetIdx = typeof o.workerIndex === 'number' ? o.workerIndex : undefined;
        if (typeof targetIdx === 'number') {
          await initSingleKokoroSlot(targetIdx, kc, o.onProgress);
        } else {
          await ensureKokoroReady(kc, o.onProgress);
        }
        const slot = pickKokoroSlot(targetIdx, kc);
        const msg = await callKokoroSlot(slot, {
          type: 'generate',
          text: promptText,
          voice: kc.voice || 'bf_emma',
          dtype: kc.dtype || 'auto',
          device: kc.device || 'auto'
        });
        sampleRate = msg.sampleRate || 24000;
        pcmBytes = new Uint8Array(msg.pcmBuffer);
      }

      const check = validateKokoroPcm16(pcmBytes, sampleRate, promptText);
      if (!check.ok) {
        throw new Error('INVALID_KOKORO_AUDIO:' + check.reason);
      }
      const trimmed = trimPcmSilence(pcmBytes, sampleRate, { preMs: 65, postMs: 95 });
      const wavBuf = pcmToWavBuffer(trimmed, sampleRate);
      await cachePut({
        key: cacheKey,
        buffer: wavBuf,
        mimeType: 'audio/wav',
        createdAt: Date.now()
      });
      await cacheDelete(makePhraseFallbackCacheKey(cleaned));
      clearPhraseFallbackUrl(cleaned);
      return { buffer: wavBuf, mimeType: 'audio/wav', fromCache: false };
    })();

    inflightMap.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      inflightMap.delete(cacheKey);
      if (typeof o.onProgress === 'function') kokoroProgressCb = prevCb;
    }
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
      .replace(/\./g, '')
      .replace(/\s+/g, ' ');
    return t.trim();
  }

  function accentEnglishName(accent) {
    if (accent === 'au') return 'Australian';
    if (accent === 'us') return 'American';
    return 'British';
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

  function buildGeminiBatchPrompt(cleanedItems, accent) {
    const accName = accentEnglishName(accent);
    return 'Say each of the following ' + cleanedItems.length +
      ' English items clearly in a natural ' + accName +
      ' accent, pausing for one full second of complete silence between items. ' +
      'Say only the items themselves without numbers or extra words:\n\n' +
      cleanedItems.join('\n\n...\n\n');
  }

  const AISOUI_ACCENT_STYLE = {
    uk: 'British accent, clear IELTS pronunciation, moderate pace.',
    au: 'Australian accent, clear IELTS pronunciation, moderate pace.',
    us: 'American accent, clear IELTS pronunciation, moderate pace.'
  };
  const AISOUI_BATCH_STYLE = ' Say one item at a time with a 1s pause between.';
  const AISOUI_MAX_CHARS = 3800;

  function aisouiStyleFor(cfg, isBatch) {
    const base = AISOUI_ACCENT_STYLE[(cfg && cfg.accent) || 'uk'] || AISOUI_ACCENT_STYLE.uk;
    return isBatch ? base + AISOUI_BATCH_STYLE : base;
  }

  /**
   * 统一两条线路的请求描述：
   * - google 直连要用自然语言 prompt（含口音指令）
   * - aisoui 中转的 /v1/audio/speech 只吃正文 text + style 指令，正文里不能混说明句
   */
  function buildTtsRequest(cleanedText, cfg, isBatch) {
    const items = isBatch ? (cleanedText || []) : null;
    return {
      provider: resolveTtsProvider(cfg),
      prompt: isBatch
        ? buildGeminiBatchPrompt(items, cfg.accent)
        : buildGeminiTtsPrompt(cleanedText, cfg.accent),
      text: isBatch ? items.join('\n\n') : String(cleanedText || ''),
      style: aisouiStyleFor(cfg, isBatch)
    };
  }

  function extractApiErrorText(errJson, fallback) {
    if (!errJson) return fallback;
    if (typeof errJson === 'string') return errJson;
    if (typeof errJson.error === 'string') return errJson.error;
    if (errJson.error && typeof errJson.error.message === 'string') return errJson.error.message;
    if (typeof errJson.message === 'string') return errJson.message;
    return fallback;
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
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataLen, true);

    new Uint8Array(buffer, 44).set(bytes.subarray(0, dataLen));
    return buffer;
  }

  function isRiffWav(bytes) {
    return bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  }

  // Aisoui 配音返回完整 WAV（Base64）：采样率/声道写在 fmt 块，PCM 在 data 块，
  // 不能假定「24kHz 单声道 + 44 字节头」，否则批量切分会整体跑偏。
  function parseWavPcm(bytes) {
    if (!isRiffWav(bytes) || bytes.byteLength < 44) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let off = 12;
    let sampleRate = 0;
    let channels = 1;
    let dataOff = -1;
    let dataLen = 0;
    while (off + 8 <= bytes.byteLength) {
      const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
      const size = view.getUint32(off + 4, true);
      const body = off + 8;
      if (id === 'fmt ' && body + 16 <= bytes.byteLength) {
        channels = view.getUint16(body + 2, true) || 1;
        sampleRate = view.getUint32(body + 4, true) || 0;
      } else if (id === 'data') {
        dataOff = body;
        dataLen = Math.min(size, bytes.byteLength - body);
        break;
      }
      off = body + size + (size % 2);
    }
    if (dataOff < 0 || dataLen < 2) return null;

    let pcm = bytes.subarray(dataOff, dataOff + (dataLen & ~1));
    if (channels > 1) {
      const frames = Math.floor(pcm.byteLength / 2 / channels);
      const src = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const out = new Uint8Array(frames * 2);
      const dst = new DataView(out.buffer);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += src.getInt16((i * channels + c) * 2, true);
        dst.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(sum / channels))), true);
      }
      pcm = out;
    }
    return { pcm: pcm, sampleRate: sampleRate || 24000 };
  }

  function computeFrameRms(pcmBytes, sampleRate) {
    const evenLen = pcmBytes.byteLength & ~1;
    const totalSamples = evenLen / 2;
    const frameSamples = Math.max(1, Math.floor((sampleRate || 24000) * 0.02)); // 20ms
    const numFrames = Math.floor(totalSamples / frameSamples);
    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, evenLen);
    const rms = new Float64Array(numFrames);
    for (let f = 0; f < numFrames; f++) {
      let sumSq = 0;
      const base = f * frameSamples * 2;
      for (let s = 0; s < frameSamples; s++) {
        const val = view.getInt16(base + s * 2, true);
        sumSq += val * val;
      }
      rms[f] = Math.sqrt(sumSq / frameSamples);
    }
    const sorted = Array.from(rms).sort(function (a, b) { return a - b; });
    const p10 = sorted.length ? sorted[Math.floor(sorted.length * 0.1)] : 0;
    const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 0;
    const thresh = Math.max(120, p10 + 0.045 * (p90 - p10));
    return { rms: rms, frameSamples: frameSamples, numFrames: numFrames, thresh: thresh, evenLen: evenLen };
  }

  function trimPcmSilence(pcmBytes, sampleRate, opts) {
    const o = opts || {};
    const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes || 0);
    const sr = Number(sampleRate) || 24000;
    const info = computeFrameRms(bytes, sr);
    if (!info.numFrames) return bytes.subarray(0, info.evenLen);

    let firstActive = -1;
    let lastActive = -1;
    for (let f = 0; f < info.numFrames; f++) {
      if (info.rms[f] >= info.thresh) {
        if (firstActive < 0) firstActive = f;
        lastActive = f;
      }
    }
    if (firstActive < 0) return bytes.subarray(0, info.evenLen);

    const preMs = (typeof o.preMs === 'number' && o.preMs >= 0) ? o.preMs : 45;
    const postMs = (typeof o.postMs === 'number' && o.postMs >= 0) ? o.postMs : 75;
    const preBytes = Math.floor(sr * (preMs / 1000)) * 2;
    const postBytes = Math.floor(sr * (postMs / 1000)) * 2;
    const startByte = Math.max(0, (firstActive * info.frameSamples * 2) - preBytes) & ~1;
    const endByte = Math.min(info.evenLen, ((lastActive + 1) * info.frameSamples * 2) + postBytes) & ~1;
    return bytes.slice(startByte, Math.max(startByte, endByte));
  }

  function splitBatchPcm(pcmBytes, sampleRate, expectedCount) {
    const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes || 0);
    const sr = Number(sampleRate) || 24000;
    if (expectedCount <= 1) return [trimPcmSilence(bytes, sr)];

    const info = computeFrameRms(bytes, sr);
    if (!info.numFrames) return null;

    let firstActive = -1;
    let lastActive = -1;
    for (let f = 0; f < info.numFrames; f++) {
      if (info.rms[f] >= info.thresh) {
        if (firstActive < 0) firstActive = f;
        lastActive = f;
      }
    }
    if (firstActive < 0 || lastActive <= firstActive) return null;

    const runs = [];
    let runStart = -1;
    for (let f = firstActive; f <= lastActive; f++) {
      if (info.rms[f] < info.thresh) {
        if (runStart < 0) runStart = f;
      } else if (runStart >= 0) {
        const len = f - runStart;
        if (len * 20 >= 220) runs.push({ start: runStart, end: f, len: len });
        runStart = -1;
      }
    }

    const neededGaps = expectedCount - 1;
    if (runs.length < neededGaps) return null;

    runs.sort(function (a, b) { return b.len - a.len; });
    const topGaps = runs.slice(0, neededGaps);
    const smallestTop = topGaps[neededGaps - 1];
    if (smallestTop.len * 20 < 260) return null;
    if (runs.length >= expectedCount) {
      const nextGap = runs[neededGaps];
      if (smallestTop.len < 1.45 * nextGap.len) return null;
    }

    topGaps.sort(function (a, b) { return a.start - b.start; });
    const boundaries = [0];
    for (let i = 0; i < topGaps.length; i++) {
      const midFrame = Math.floor((topGaps[i].start + topGaps[i].end) / 2);
      boundaries.push((midFrame * info.frameSamples * 2) & ~1);
    }
    boundaries.push(info.evenLen);

    const slices = [];
    for (let i = 0; i < expectedCount; i++) {
      const seg = bytes.subarray(boundaries[i], boundaries[i + 1]);
      const trimmed = trimPcmSilence(seg, sr);
      const durMs = ((trimmed.byteLength / 2) / sr) * 1000;
      if (durMs < 160 || durMs > 6000) return null;
      slices.push(trimmed);
    }
    return slices;
  }

  function toPlayableAudio(base64Data, mimeType) {
    const bytes = base64ToBytes(base64Data);
    const mt = String(mimeType || '').toLowerCase();
    if (isRiffWav(bytes) || mt.indexOf('audio/mpeg') === 0 || mt.indexOf('audio/mp3') === 0 || mt.indexOf('audio/ogg') === 0) {
      const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return { buffer: exact, mimeType: isRiffWav(bytes) ? 'audio/wav' : mt };
    }
    const sr = parseSampleRate(mimeType);
    const trimmed = trimPcmSilence(bytes, sr);
    return { buffer: pcmToWavBuffer(trimmed, sr), mimeType: 'audio/wav' };
  }

  let dbLastError = null;
  let dbRetryAt = 0;
  let storageErrorCount = 0;

  function noteStorageError(err, fallbackName) {
    storageErrorCount += 1;
    dbLastError = {
      name: (err && err.name) || fallbackName || 'STORAGE_ERROR',
      message: (err && err.message) || '',
      at: Date.now()
    };
    return dbLastError;
  }

  function describeStorageError(name) {
    const n = String(name || '');
    if (n === 'NO_INDEXEDDB') return '当前环境不支持 IndexedDB，音频只能存在内存里（刷新即丢）';
    if (n === 'QuotaExceededError') return '本地存储空间不足（配额用尽），请清理站点数据或改用更小的音源';
    if (n === 'SecurityError') return '浏览器安全策略拒绝了 IndexedDB（用 file:// 直接打开页面或隐私模式时会这样）';
    if (n === 'InvalidStateError') return '数据库连接已失效，请刷新页面后重试';
    if (n === 'VersionError') return '本地数据库版本冲突，请清理站点数据后重试';
    if (n === 'OPEN_FAILED') return 'IndexedDB 打不开，请检查是否被其他标签页占用或浏览器禁用了站点数据';
    if (n === 'WRITE_FAILED' || n === 'AbortError') return '写入本地数据库失败，音频未能落盘';
    return '本地存储不可用';
  }

  function openAudioDb() {
    if (typeof indexedDB === 'undefined') {
      noteStorageError(null, 'NO_INDEXEDDB');
      return Promise.resolve(null);
    }
    if (dbPromise) return dbPromise;
    // 打开失败后允许重试，避免一次瞬时失败把整个会话锁死在「只写内存」状态
    if (Date.now() < dbRetryAt) return Promise.resolve(null);
    dbPromise = new Promise(function (resolve) {
      let settled = false;
      const fail = function (err) {
        if (settled) return;
        settled = true;
        noteStorageError(err, 'OPEN_FAILED');
        dbPromise = null;
        dbRetryAt = Date.now() + 5000;
        resolve(null);
      };
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function (e) {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function (e) {
          if (settled) return;
          settled = true;
          const db = e.target.result;
          try {
            // 其他标签页要求升级或连接被浏览器关闭时，丢掉缓存句柄，下次重新打开
            db.onversionchange = function () {
              try { db.close(); } catch (e2) {}
              dbPromise = null;
            };
            db.onclose = function () { dbPromise = null; };
          } catch (e2) {}
          dbLastError = null;
          resolve(db);
        };
        req.onerror = function () { fail(req.error); };
        req.onblocked = function () { noteStorageError(null, 'OPEN_FAILED'); };
      } catch (e) {
        fail(e);
      }
    });
    return dbPromise;
  }

  let persistPromise = null;

  async function getStoragePersistenceInfo() {
    const out = { persisted: false, usageBytes: 0, quotaBytes: 0 };
    try {
      if (typeof navigator !== 'undefined' && navigator.storage) {
        if (typeof navigator.storage.persisted === 'function') {
          out.persisted = await navigator.storage.persisted();
        }
        if (typeof navigator.storage.estimate === 'function') {
          const est = await navigator.storage.estimate();
          if (est) {
            out.usageBytes = Number(est.usage) || 0;
            out.quotaBytes = Number(est.quota) || 0;
          }
        }
      }
    } catch (e) {}
    return out;
  }

  async function ensurePersistentStorage() {
    if (persistPromise) return persistPromise;
    persistPromise = (async function () {
      try {
        if (typeof navigator !== 'undefined' && navigator.storage) {
          let isPersisted = typeof navigator.storage.persisted === 'function'
            ? await navigator.storage.persisted()
            : false;
          if (!isPersisted && typeof navigator.storage.persist === 'function') {
            await navigator.storage.persist();
          }
        }
      } catch (e) {}
      return getStoragePersistenceInfo();
    })();
    return persistPromise;
  }

  function setMemCache(key, rec) {
    // Keep RAM mirror bounded in browser (IndexedDB stores all 5,208+ clips persistently)
    if (typeof indexedDB !== 'undefined' && memAudioCache.size >= 180 && !memAudioCache.has(key)) {
      const oldest = memAudioCache.keys().next().value;
      if (oldest !== undefined) memAudioCache.delete(oldest);
    }
    memAudioCache.set(key, rec);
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
          if (rec && rec.buffer) setMemCache(key, rec);
          resolve(rec);
        };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function cachePut(rec) {
    setMemCache(rec.key, rec);
    if (!persistPromise) ensurePersistentStorage();
    const db = await openAudioDb();
    if (!db) return false;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(rec);
        tx.oncomplete = function () {
          dbLastError = null;
          resolve(true);
        };
        // 静默吞掉写入失败 = 用户以为缓存好了，一刷新全没了。这里必须记下原因。
        tx.onerror = function () {
          noteStorageError(tx.error, 'WRITE_FAILED');
          resolve(false);
        };
        tx.onabort = function () {
          noteStorageError(tx.error, 'WRITE_FAILED');
          resolve(false);
        };
      } catch (e) {
        noteStorageError(e, 'WRITE_FAILED');
        resolve(false);
      }
    });
  }

  async function cacheDelete(key) {
    if (!key) return;
    memAudioCache.delete(key);
    const db = await openAudioDb();
    if (!db) return;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      } catch (e) {
        resolve();
      }
    });
  }

  async function deleteCachedKeysBatch(keys) {
    if (!keys || !keys.length) return;
    for (let i = 0; i < keys.length; i++) {
      if (keys[i]) memAudioCache.delete(keys[i]);
    }
    const db = await openAudioDb();
    if (!db) return;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const st = tx.objectStore(IDB_STORE);
        for (let i = 0; i < keys.length; i++) {
          if (keys[i]) st.delete(keys[i]);
        }
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      } catch (e) {
        resolve();
      }
    });
  }

  async function getCachedKeysSet() {
    const keys = new Set(memAudioCache.keys());
    const db = await openAudioDb();
    if (!db) return keys;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAllKeys();
        req.onsuccess = function () {
          (req.result || []).forEach(function (k) { keys.add(k); });
          resolve(keys);
        };
        req.onerror = function () { resolve(keys); };
      } catch (e) {
        resolve(keys);
      }
    });
  }

  async function getAllCachedRecords() {
    const db = await openAudioDb();
    if (!db) return Array.from(memAudioCache.values());
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = function () {
          const arr = req.result || [];
          resolve(arr.length ? arr : Array.from(memAudioCache.values()));
        };
        req.onerror = function () { resolve(Array.from(memAudioCache.values())); };
      } catch (e) {
        resolve(Array.from(memAudioCache.values()));
      }
    });
  }

  async function getCachedRecordsByKeys(keys) {
    const cleanKeys = Array.from(new Set((Array.isArray(keys) ? keys : []).filter(Boolean)));
    if (!cleanKeys.length) return [];

    const out = [];
    const missingFromMem = [];
    for (let i = 0; i < cleanKeys.length; i++) {
      const k = cleanKeys[i];
      const m = memAudioCache.get(k);
      if (m && m.buffer) out.push(m);
      else missingFromMem.push(k);
    }
    if (!missingFromMem.length) return out;

    const db = await openAudioDb();
    if (!db) return out;

    const chunkSize = 200;
    for (let i = 0; i < missingFromMem.length; i += chunkSize) {
      const chunk = missingFromMem.slice(i, i + chunkSize);
      const batchRes = await new Promise(function (resolve) {
        const found = [];
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const st = tx.objectStore(IDB_STORE);
          for (let j = 0; j < chunk.length; j++) {
            const req = st.get(chunk[j]);
            req.onsuccess = function () {
              if (req.result && req.result.buffer) found.push(req.result);
            };
          }
          tx.oncomplete = function () { resolve(found); };
          tx.onerror = function () { resolve(found); };
          tx.onabort = function () { resolve(found); };
        } catch (e) {
          resolve(found);
        }
      });
      for (let j = 0; j < batchRes.length; j++) {
        out.push(batchRes[j]);
      }
    }
    return out;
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

  // 存储自检：一次调用看清「到底有没有真的写进 IndexedDB」，避免刷新后凭空归零却无迹可查
  async function getStorageHealth() {
    const health = {
      protocol: (typeof location !== 'undefined' && location.protocol) || '',
      indexedDbAvailable: typeof indexedDB !== 'undefined',
      dbOpen: false,
      errorName: dbLastError ? String(dbLastError.name || '') : '',
      errorMessage: dbLastError ? String(dbLastError.message || '') : '',
      clipCount: 0,
      memCount: memAudioCache.size,
      errorCount: storageErrorCount,
      persisted: false,
      usageBytes: 0,
      quotaBytes: 0,
      hint: ''
    };
    const db = await openAudioDb();
    health.dbOpen = !!db;
    if (db) {
      try {
        health.clipCount = await new Promise(function (resolve) {
          try {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).count();
            req.onsuccess = function () { resolve(Number(req.result) || 0); };
            req.onerror = function () { resolve(0); };
          } catch (e) { resolve(0); }
        });
      } catch (e) {}
    }
    try {
      const info = await getStoragePersistenceInfo();
      health.persisted = !!info.persisted;
      health.usageBytes = Number(info.usageBytes) || 0;
      health.quotaBytes = Number(info.quotaBytes) || 0;
    } catch (e) {}
    if (!health.dbOpen) {
      const name = health.protocol === 'file:' ? 'SecurityError' : (health.errorName || 'OPEN_FAILED');
      health.hint = describeStorageError(name);
      health.errorName = health.errorName || name;
    } else if (health.quotaBytes > 0 && health.usageBytes / health.quotaBytes > 0.9) {
      health.hint = '存储配额已用超过 90%，继续缓存可能写入失败';
    }
    return health;
  }

  // 写-读-删 一次真实往返：用来判断「本次生成的音频到底有没有落盘」。
  // 只查 objStoreNames 或 count() 是看不出来的——那些在写入全部失败时也会"正常返回"。
  async function probeStorageRoundTrip() {
    const db = await openAudioDb();
    if (!db) return { ok: false, errorName: (dbLastError && dbLastError.name) || 'OPEN_FAILED' };
    const key = '__probe__' + Date.now();
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put({
          key: key,
          buffer: new ArrayBuffer(16),
          mimeType: 'application/octet-stream',
          createdAt: Date.now()
        });
        tx.oncomplete = function () {
          try {
            const rt = db.transaction(IDB_STORE, 'readonly');
            const req = rt.objectStore(IDB_STORE).get(key);
            req.onsuccess = function () {
              const got = !!req.result;
              try {
                const dt = db.transaction(IDB_STORE, 'readwrite');
                dt.objectStore(IDB_STORE).delete(key);
              } catch (e) {}
              resolve({ ok: got, errorName: got ? '' : 'READ_BACK_EMPTY' });
            };
            req.onerror = function () { resolve({ ok: false, errorName: 'READ_FAILED' }); };
          } catch (e) {
            resolve({ ok: false, errorName: (e && e.name) || 'READ_FAILED' });
          }
        };
        tx.onerror = function () { resolve({ ok: false, errorName: (tx.error && tx.error.name) || 'WRITE_FAILED' }); };
        tx.onabort = function () { resolve({ ok: false, errorName: (tx.error && tx.error.name) || 'WRITE_ABORTED' }); };
      } catch (e) {
        resolve({ ok: false, errorName: (e && e.name) || 'WRITE_FAILED' });
      }
    });
  }

  async function clearKokoroCache() {
    const allKeys = await getCachedKeysSet();
    const toDelete = [];
    allKeys.forEach(function (k) {
      if (String(k).indexOf('kokoro|') === 0 || String(k).indexOf('kokoro2|') === 0) {
        toDelete.push(k);
      }
    });
    if (toDelete.length) {
      await deleteCachedKeysBatch(toDelete);
    }
    return toDelete.length;
  }

  async function clearAudioCache() {
    memAudioCache.clear();
    // 直链记录也是「音源」的一部分：清了音频却留着直链，会把死链当成已就绪
    audioUrls = {};
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(AURL_CACHE_KEY);
    } catch (e) {}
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

  // Binary .icpack format: "ICPK" (4B) + headerLen Uint32LE (4B) + JSON index + payloads (WAV/MP3 or IMA-ADPCM)
  function packClipsToParts(records, opts) {
    const compress = !!(opts && opts.compress);
    const encoder = new TextEncoder();
    const index = [];
    const payloadBuffers = [];
    let offset = 0;

    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (!r || !r.key || !r.buffer) continue;
      const buf = r.buffer instanceof ArrayBuffer
        ? r.buffer
        : r.buffer.buffer.slice(r.buffer.byteOffset, r.buffer.byteOffset + r.buffer.byteLength);
      const mt = r.mimeType || 'audio/wav';
      if (compress && mt === 'audio/wav') {
        try {
          const extracted = extractPcmFromWav(buf);
          const dstRate = extracted.sampleRate > 16000 ? 16000 : extracted.sampleRate;
          const resampled = resampleInt16(extracted.samples, extracted.sampleRate, dstRate);
          const adpcm = encodeImaAdpcm(resampled);
          const abuf = adpcm.buffer.slice(adpcm.byteOffset, adpcm.byteOffset + adpcm.byteLength);
          index.push({
            key: r.key,
            mimeType: 'audio/x-ima-adpcm',
            sr: dstRate,
            n: resampled.length,
            offset: offset,
            length: abuf.byteLength
          });
          payloadBuffers.push(abuf);
          offset += abuf.byteLength;
          continue;
        } catch (e) {}
      }
      index.push({ key: r.key, mimeType: mt, offset: offset, length: buf.byteLength });
      payloadBuffers.push(buf);
      offset += buf.byteLength;
    }

    const headerBytes = encoder.encode(JSON.stringify(index));
    const preamble = new ArrayBuffer(8 + headerBytes.byteLength);
    const view = new DataView(preamble);
    writeAscii(view, 0, 'ICPK');
    view.setUint32(4, headerBytes.byteLength, true);
    new Uint8Array(preamble, 8).set(headerBytes);
    return { parts: [preamble].concat(payloadBuffers), count: index.length, totalBytes: preamble.byteLength + offset };
  }

  function packClipsToBuffer(records, opts) {
    const packed = packClipsToParts(records, opts);
    const out = new Uint8Array(packed.totalBytes);
    let pos = 0;
    for (let i = 0; i < packed.parts.length; i++) {
      const u8 = new Uint8Array(packed.parts[i]);
      out.set(u8, pos);
      pos += u8.byteLength;
    }
    return out.buffer;
  }

  function unpackClipsFromBuffer(arrayBuffer) {
    const buf = arrayBuffer instanceof ArrayBuffer
      ? arrayBuffer
      : arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);
    if (buf.byteLength < 8) throw new Error('无效的 .icpack 文件');
    const view = new DataView(buf);
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== 'ICPK') throw new Error('文件格式不匹配（非 ICPK 音源包）');

    const headerLen = view.getUint32(4, true);
    const dataStart = 8 + headerLen;
    if (dataStart > buf.byteLength) throw new Error('音源包头长度损坏');

    const headerJson = new TextDecoder().decode(new Uint8Array(buf, 8, headerLen));
    const index = JSON.parse(headerJson);
    if (!Array.isArray(index)) throw new Error('音源包索引损坏');

    const now = Date.now();
    const out = [];
    for (let i = 0; i < index.length; i++) {
      const entry = index[i];
      const start = dataStart + entry.offset;
      const end = start + entry.length;
      if (end > buf.byteLength) throw new Error('音源包载荷截断');
      if (entry.mimeType === 'audio/x-ima-adpcm') {
        const adpcmBytes = new Uint8Array(buf, start, entry.length);
        const sr = Number(entry.sr) || 16000;
        const n = Number(entry.n) || Math.max(1, (adpcmBytes.byteLength - 4) * 2 + 1);
        const samples = decodeImaAdpcm(adpcmBytes, n);
        const wavBuf = pcmToWavBuffer(int16ToLeBytes(samples), sr);
        out.push({
          key: entry.key,
          mimeType: 'audio/wav',
          buffer: wavBuf,
          createdAt: now
        });
      } else {
        out.push({
          key: entry.key,
          mimeType: entry.mimeType || 'audio/wav',
          buffer: buf.slice(start, end),
          createdAt: now
        });
      }
    }
    return out;
  }

  async function exportAudioCachePack(opts) {
    const records = await getAllCachedRecords();
    if (!records.length) throw new Error('当前本地缓存为空，无需导出');
    const packed = packClipsToParts(records, opts);
    return {
      blob: new Blob(packed.parts, { type: 'application/octet-stream' }),
      count: packed.count
    };
  }

  // ---- GitHub Pages Static CDN Loader & Gemini-First Resolution ----
  let cdnManifest = null;
  const cdnKeyToPack = new Map();
  const cdnPhraseBestKey = new Map();
  const inflightCdnPacks = new Map();
  const CDN_CONCURRENCY = 6;

  function parseGeminiModelPriority(key) {
    const model = String(key || '').split('|')[0];
    if (model.indexOf('gemini-3.8-flash-tts') === 0) return 50;
    if (model.indexOf('gemini-3.8-flash-lite-tts') === 0) return 45;
    if (model.indexOf('gemini-3.8-') === 0) return 42;
    if (model.indexOf('gemini-3.1-') === 0) return 35;
    if (model.indexOf('gemini-2.5-pro') === 0) return 30;
    if (model.indexOf('gemini-2.5-flash') === 0) return 25;
    if (model.indexOf('gemini-') === 0) return 20;
    return 0;
  }

  function extractGeminiKeyParts(key) {
    const parts = String(key || '').split('|');
    if (parts.length < 4 || parts[0].indexOf('gemini-') !== 0) return null;
    return {
      model: parts[0],
      voiceName: parts[1],
      accent: parts[2],
      phraseLower: parts.slice(3).join('|').toLowerCase()
    };
  }

  function scoreGeminiCandidate(key, cfg) {
    const base = parseGeminiModelPriority(key) * 100;
    if (!base) return 0;
    const p = extractGeminiKeyParts(key);
    if (!p) return base;
    let bonus = 0;
    if (cfg) {
      if (cfg.accent && p.accent === cfg.accent) bonus += 10;
      if (cfg.voiceName && p.voiceName === cfg.voiceName) bonus += 5;
    }
    return base + bonus;
  }

  function indexCdnManifest(data, baseUrl) {
    const packs = Array.isArray(data && data.packs) ? data.packs : [];
    cdnManifest = {
      version: Number(data && data.version) || 1,
      updatedAt: String((data && data.updatedAt) || ''),
      baseUrl: baseUrl,
      packs: packs
    };
    cdnKeyToPack.clear();
    cdnPhraseBestKey.clear();
    for (let i = 0; i < packs.length; i++) {
      const p = packs[i];
      if (!p || !p.file || !Array.isArray(p.keys)) continue;
      for (let j = 0; j < p.keys.length; j++) {
        const k = p.keys[j];
        if (!k) continue;
        cdnKeyToPack.set(k, { pack: p, baseUrl: baseUrl });
        const gp = extractGeminiKeyParts(k);
        if (gp && gp.phraseLower) {
          const prev = cdnPhraseBestKey.get(gp.phraseLower);
          if (!prev || parseGeminiModelPriority(k) > parseGeminiModelPriority(prev)) {
            cdnPhraseBestKey.set(gp.phraseLower, k);
          }
        }
      }
    }
    return cdnManifest;
  }

  function getCdnManifestStats() {
    if (!cdnManifest) {
      return { loaded: false, packCount: 0, totalClips: 0, geminiPhraseCount: 0, singleWordCount: 0, updatedAt: '' };
    }
    let singleWordCount = 0;
    cdnKeyToPack.forEach(function (_v, k) {
      if (k.indexOf('dict|uk|') === 0) singleWordCount++;
    });
    return {
      loaded: true,
      packCount: cdnManifest.packs.length,
      totalClips: cdnKeyToPack.size,
      geminiPhraseCount: cdnPhraseBestKey.size,
      singleWordCount: singleWordCount,
      updatedAt: cdnManifest.updatedAt || ''
    };
  }

  async function loadCdnAudioManifest(opts) {
    const o = opts || {};
    const f = o.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return null;
    const baseUrl = String(o.baseUrl || './audio/').replace(/\/?$/, '/');
    const url = baseUrl + 'manifest.json?v=' + encodeURIComponent(ASSET_VER);
    try {
      const res = await f(url, { cache: 'no-cache' });
      if (!res || !res.ok) return null;
      const data = await res.json();
      if (!data || !Array.isArray(data.packs)) return null;
      return indexCdnManifest(data, baseUrl);
    } catch (e) {
      return null;
    }
  }

  async function fetchAndInstallCdnPack(pack, baseUrl, fetchImpl) {
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('FETCH_UNAVAILABLE');
    const cacheId = String(baseUrl || '') + pack.file;
    if (inflightCdnPacks.has(cacheId)) return inflightCdnPacks.get(cacheId);

    const promise = (async function () {
      const url = String(baseUrl || './audio/') + pack.file + '?v=' + encodeURIComponent(ASSET_VER);
      const res = await f(url);
      if (!res || !res.ok) throw new Error('CDN 包拉取失败 HTTP ' + (res ? res.status : 'ERR'));
      const buf = await res.arrayBuffer();
      const records = unpackClipsFromBuffer(buf);
      const localKeys = await getCachedKeysSet();
      const toInstall = [];
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (r && r.key && r.key.indexOf('fallback|') !== 0 && !localKeys.has(r.key)) {
          toInstall.push(r);
        }
      }
      if (toInstall.length) {
        await putCachedRecordsBatch(toInstall);
      }
      return { file: pack.file, total: records.length, installed: toInstall.length };
    })();

    inflightCdnPacks.set(cacheId, promise);
    try {
      return await promise;
    } finally {
      inflightCdnPacks.delete(cacheId);
    }
  }

  async function fetchCdnClipOnDemand(key, opts) {
    if (!key) return null;
    const o = opts || {};
    if (!cdnManifest && o.autoLoadManifest !== false) {
      await loadCdnAudioManifest(o);
    }
    const entry = cdnKeyToPack.get(key);
    if (!entry) return null;
    await fetchAndInstallCdnPack(entry.pack, entry.baseUrl, o.fetchImpl);
    return cacheGet(key);
  }

  async function syncAudioFromCdn(opts) {
    const o = opts || {};
    const onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    const onPackLoaded = typeof o.onPackLoaded === 'function' ? o.onPackLoaded : null;
    const priorityKeys = (o.priorityKeys && typeof o.priorityKeys.has === 'function') ? o.priorityKeys : null;

    if (!cdnManifest || o.forceReload) {
      await loadCdnAudioManifest(o);
    }
    const stats = getCdnManifestStats();
    if (!cdnManifest || !cdnManifest.packs.length) {
      return {
        loadedPacks: 0,
        downloaded: 0,
        totalCdnClips: stats.totalClips,
        geminiPhraseCount: stats.geminiPhraseCount,
        singleWordCount: stats.singleWordCount
      };
    }

    const localKeys = await getCachedKeysSet();
    const needed = [];
    for (let i = 0; i < cdnManifest.packs.length; i++) {
      const p = cdnManifest.packs[i];
      const keys = Array.isArray(p && p.keys) ? p.keys : [];
      let missingCount = 0;
      let priorityHits = 0;
      let geminiHits = 0;
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j];
        if (!localKeys.has(k)) {
          missingCount++;
          if (priorityKeys && priorityKeys.has(k)) priorityHits++;
          if (parseGeminiModelPriority(k) > 0) geminiHits++;
        }
      }
      if (missingCount > 0) {
        needed.push({ pack: p, score: priorityHits * 1000 + geminiHits, missingCount: missingCount });
      }
    }

    if (!needed.length) {
      return {
        loadedPacks: 0,
        downloaded: 0,
        totalCdnClips: stats.totalClips,
        geminiPhraseCount: stats.geminiPhraseCount,
        singleWordCount: stats.singleWordCount
      };
    }

    needed.sort(function (a, b) { return b.score - a.score; });

    let loadedPacks = 0;
    let downloaded = 0;
    let cursor = 0;
    const conc = Math.max(1, Math.min(o.concurrency || CDN_CONCURRENCY, needed.length));
    const workers = [];
    for (let w = 0; w < conc; w++) {
      workers.push((async function () {
        while (true) {
          const idx = cursor++;
          if (idx >= needed.length) break;
          const item = needed[idx];
          const res = await fetchAndInstallCdnPack(item.pack, cdnManifest.baseUrl, o.fetchImpl);
          loadedPacks++;
          downloaded += res.installed;
          onProgress('CDN 秒加载进度 ' + loadedPacks + '/' + needed.length + ' 包 (' + downloaded + ' 条)…');
          if (onPackLoaded) {
            try { onPackLoaded({ loadedPacks: loadedPacks, totalPacks: needed.length, downloaded: downloaded }); } catch (e) {}
          }
        }
      })());
    }
    await Promise.all(workers);

    return {
      loadedPacks: loadedPacks,
      downloaded: downloaded,
      totalCdnClips: stats.totalClips,
      geminiPhraseCount: stats.geminiPhraseCount,
      singleWordCount: stats.singleWordCount
    };
  }

  async function findBestCachedGeminiClip(cleanedText, preferredCfg) {
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned) return null;
    const cfg = preferredCfg || loadAiStudioConfig();
    const exactKey = makeCacheKey(cleaned, cfg);
    const exact = await cacheGet(exactKey);
    if (exact && exact.buffer) {
      return { buffer: exact.buffer, mimeType: exact.mimeType || 'audio/wav', key: exactKey, model: cfg.model };
    }

    const lower = cleaned.toLowerCase();
    const allKeys = await getCachedKeysSet();
    let bestKey = '';
    let bestScore = -1;
    allKeys.forEach(function (k) {
      const gp = extractGeminiKeyParts(k);
      if (!gp || gp.phraseLower !== lower) return;
      const sc = scoreGeminiCandidate(k, cfg);
      if (sc > bestScore) {
        bestScore = sc;
        bestKey = k;
      }
    });
    if (!bestKey) return null;
    const rec = await cacheGet(bestKey);
    if (!rec || !rec.buffer) return null;
    return { buffer: rec.buffer, mimeType: rec.mimeType || 'audio/wav', key: bestKey, model: bestKey.split('|')[0] };
  }

  function findBestCdnGeminiKey(cleanedText, preferredCfg) {
    const lower = String(cleanedText || '').trim().toLowerCase();
    if (!lower) return '';
    const cfg = preferredCfg || loadAiStudioConfig();
    const exactKey = makeCacheKey(lower, cfg);
    if (cdnKeyToPack.has(exactKey)) return exactKey;
    return cdnPhraseBestKey.get(lower) || '';
  }

  function findCdnSingleKey(cleanedText) {
    const lower = String(cleanedText || '').trim().toLowerCase();
    if (!lower || isMultiWordPhrase(lower)) return '';
    const k = makeSingleDictCacheKey(lower);
    return cdnKeyToPack.has(k) ? k : '';
  }

  async function importAudioCachePack(arrayBuffer) {
    const records = unpackClipsFromBuffer(arrayBuffer);
    await putCachedRecordsBatch(records);
    return { importedCount: records.length };
  }

  async function putCachedRecordsBatch(records) {
    if (!records || !records.length) return 0;
    const db = await openAudioDb();
    if (!db) {
      records.forEach(function (r) { if (r && r.key) memAudioCache.set(r.key, r); });
      return records.length;
    }

    const chunkSize = 150;
    for (let i = 0; i < records.length; i += chunkSize) {
      const chunk = records.slice(i, i + chunkSize);
      await new Promise(function (resolve, reject) {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const st = tx.objectStore(IDB_STORE);
        chunk.forEach(function (r) {
          if (r && r.key) {
            setMemCache(r.key, r);
            st.put(r);
          }
        });
        tx.oncomplete = function () {
          dbLastError = null;
          resolve();
        };
        tx.onerror = function () {
          noteStorageError(tx.error, 'WRITE_FAILED');
          reject(new Error('写入 IndexedDB 失败：' + describeStorageError((tx.error && tx.error.name) || 'WRITE_FAILED')));
        };
        tx.onabort = function () {
          noteStorageError(tx.error, 'WRITE_FAILED');
          reject(new Error('写入 IndexedDB 被中止：' + describeStorageError((tx.error && tx.error.name) || 'WRITE_FAILED')));
        };
      });
    }
    return records.length;
  }

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    if (typeof Buffer !== 'undefined' && typeof btoa === 'undefined') {
      return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
    }
    const chunk = 0x8000;
    let bin = '';
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  const IMA_INDEX_TABLE = [
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8
  ];
  const IMA_STEP_TABLE = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
    34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
    157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544,
    598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878,
    2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
    6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818,
    18500, 20350, 22385, 24623, 27086, 29794, 32767
  ];

  function extractPcmFromWav(wavBuffer) {
    const buf = wavBuffer instanceof ArrayBuffer
      ? wavBuffer
      : wavBuffer.buffer.slice(wavBuffer.byteOffset, wavBuffer.byteOffset + wavBuffer.byteLength);
    if (buf.byteLength < 44) throw new Error('WAV 数据过短');
    const view = new DataView(buf);
    const sr = view.getUint32(24, true) || 24000;

    let pos = 12;
    let dataOffset = 44;
    let dataSize = buf.byteLength - 44;
    while (pos + 8 <= buf.byteLength) {
      const id = String.fromCharCode(
        view.getUint8(pos), view.getUint8(pos + 1), view.getUint8(pos + 2), view.getUint8(pos + 3)
      );
      const sz = view.getUint32(pos + 4, true);
      if (id === 'data') {
        dataOffset = pos + 8;
        dataSize = Math.min(sz, buf.byteLength - dataOffset);
        break;
      }
      pos += 8 + sz + (sz & 1);
    }

    const nSamples = Math.floor(dataSize / 2);
    const samples = new Int16Array(nSamples);
    for (let i = 0; i < nSamples; i++) {
      samples[i] = view.getInt16(dataOffset + i * 2, true);
    }
    return { sampleRate: sr, samples: samples };
  }

  function resampleInt16(samples, srcRate, dstRate) {
    if (!samples || !samples.length || srcRate === dstRate) return samples;
    const outLen = Math.max(1, Math.round((samples.length * dstRate) / srcRate));
    const out = new Int16Array(outLen);
    if (outLen === 1) {
      out[0] = samples[0];
      return out;
    }
    const ratio = (samples.length - 1) / (outLen - 1);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[idx];
      const s1 = idx + 1 < samples.length ? samples[idx + 1] : s0;
      out[i] = Math.round(s0 + (s1 - s0) * frac);
    }
    return out;
  }

  function encodeImaAdpcm(samples) {
    if (!samples || !samples.length) return new Uint8Array(4);
    const nibbleCount = Math.max(0, samples.length - 1);
    const byteLen = 4 + Math.ceil(nibbleCount / 2);
    const out = new Uint8Array(byteLen);
    const view = new DataView(out.buffer);

    let predictor = samples[0];
    let stepIndex = 0;
    view.setInt16(0, predictor, true);
    view.setUint8(2, stepIndex);
    view.setUint8(3, 0);

    let bytePos = 4;
    let lowNibble = true;
    let curByte = 0;

    for (let i = 1; i < samples.length; i++) {
      const sample = samples[i];
      const step = IMA_STEP_TABLE[stepIndex];
      let diff = sample - predictor;
      let code = 0;
      if (diff < 0) {
        code = 8;
        diff = -diff;
      }
      let vpdiff = step >> 3;
      if (diff >= step) {
        code |= 4;
        diff -= step;
        vpdiff += step;
      }
      if (diff >= (step >> 1)) {
        code |= 2;
        diff -= (step >> 1);
        vpdiff += (step >> 1);
      }
      if (diff >= (step >> 2)) {
        code |= 1;
        vpdiff += (step >> 2);
      }

      if (code & 8) predictor -= vpdiff;
      else predictor += vpdiff;
      if (predictor > 32767) predictor = 32767;
      else if (predictor < -32768) predictor = -32768;

      stepIndex += IMA_INDEX_TABLE[code];
      if (stepIndex < 0) stepIndex = 0;
      else if (stepIndex > 88) stepIndex = 88;

      if (lowNibble) {
        curByte = code & 0x0f;
        lowNibble = false;
      } else {
        out[bytePos++] = curByte | ((code & 0x0f) << 4);
        lowNibble = true;
      }
    }
    if (!lowNibble) {
      out[bytePos] = curByte;
    }
    return out;
  }

  function decodeImaAdpcm(adpcmBytes, sampleCount) {
    const bytes = adpcmBytes instanceof Uint8Array ? adpcmBytes : new Uint8Array(adpcmBytes || 0);
    if (bytes.byteLength < 4 || !sampleCount) return new Int16Array(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let predictor = view.getInt16(0, true);
    let stepIndex = Math.max(0, Math.min(88, view.getUint8(2)));

    const out = new Int16Array(sampleCount);
    out[0] = predictor;

    let outIdx = 1;
    for (let bytePos = 4; bytePos < bytes.byteLength && outIdx < sampleCount; bytePos++) {
      const b = bytes[bytePos];
      for (let shift = 0; shift <= 4 && outIdx < sampleCount; shift += 4) {
        const code = (b >> shift) & 0x0f;
        const step = IMA_STEP_TABLE[stepIndex];
        let vpdiff = step >> 3;
        if (code & 4) vpdiff += step;
        if (code & 2) vpdiff += (step >> 1);
        if (code & 1) vpdiff += (step >> 2);

        if (code & 8) predictor -= vpdiff;
        else predictor += vpdiff;
        if (predictor > 32767) predictor = 32767;
        else if (predictor < -32768) predictor = -32768;

        stepIndex += IMA_INDEX_TABLE[code];
        if (stepIndex < 0) stepIndex = 0;
        else if (stepIndex > 88) stepIndex = 88;

        out[outIdx++] = predictor;
      }
    }
    return out;
  }

  const IS_LITTLE_ENDIAN = (new Uint8Array(new Uint16Array([1]).buffer))[0] === 1;

  function int16ToLeBytes(samples) {
    if (IS_LITTLE_ENDIAN && samples instanceof Int16Array) {
      return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    }
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(i * 2, samples[i], true);
    }
    return bytes;
  }

  function encodeClipForCloud(record) {
    if (!record || !record.key || !record.buffer) throw new Error('无效音频记录');
    if (record.mimeType && record.mimeType !== 'audio/wav') {
      const rawBuf = record.buffer instanceof ArrayBuffer
        ? record.buffer
        : record.buffer.buffer.slice(record.buffer.byteOffset, record.buffer.byteOffset + record.buffer.byteLength);
      return {
        k: record.key,
        mt: record.mimeType,
        d: bytesToBase64(new Uint8Array(rawBuf))
      };
    }
    const extracted = extractPcmFromWav(record.buffer);
    const dstRate = extracted.sampleRate > 16000 ? 16000 : extracted.sampleRate;
    const resampled = resampleInt16(extracted.samples, extracted.sampleRate, dstRate);
    const adpcm = encodeImaAdpcm(resampled);
    return {
      k: record.key,
      sr: dstRate,
      n: resampled.length,
      d: bytesToBase64(adpcm)
    };
  }

  function decodeClipFromCloud(wireObj) {
    if (!wireObj || !wireObj.k || !wireObj.d) throw new Error('无效云端音频条目');
    if (wireObj.mt && wireObj.mt !== 'audio/wav') {
      const rawBytes = base64ToBytes(wireObj.d);
      const exactBuf = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength);
      return {
        key: wireObj.k,
        mimeType: wireObj.mt,
        buffer: exactBuf,
        createdAt: Date.now()
      };
    }
    const adpcm = base64ToBytes(wireObj.d);
    const sr = Number(wireObj.sr) || 16000;
    const n = Number(wireObj.n) || Math.max(1, (adpcm.byteLength - 4) * 2 + 1);
    const samples = decodeImaAdpcm(adpcm, n);
    const wavBuf = pcmToWavBuffer(int16ToLeBytes(samples), sr);
    return {
      key: wireObj.k,
      mimeType: 'audio/wav',
      buffer: wavBuf,
      createdAt: Date.now()
    };
  }

  function isMultiWordPhrase(text) {
    const cleaned = normalizeTtsText(text);
    return cleaned.split(/\s+/).filter(Boolean).length >= 2;
  }

  function makeSingleDictCacheKey(cleanedText) {
    return 'dict|uk|' + String(cleanedText || '').toLowerCase();
  }

  function makePhraseFallbackCacheKey(cleanedText) {
    return 'fallback|uk|' + String(cleanedText || '').trim().toLowerCase();
  }

  function hasPhraseFallbackUrl(cleanedText) {
    const cleaned = String(cleanedText || '').trim();
    return Boolean(cleaned && audioUrls[cleaned] && audioUrls[cleaned].indexOf('dict.youdao.com') !== -1);
  }

  function clearPhraseFallbackUrl(cleanedText) {
    const cleaned = String(cleanedText || '').trim();
    if (cleaned && audioUrls[cleaned] && audioUrls[cleaned].indexOf('dict.youdao.com') !== -1) {
      delete audioUrls[cleaned];
      scheduleSaveAudioUrls();
    }
  }

  function makeCacheKey(cleanedText, cfg) {
    return [cfg.model, cfg.voiceName, cfg.accent, String(cleanedText || '').toLowerCase()].join('|');
  }

  async function callGeminiTtsApi(req, cfg, fetchImpl) {
    const mismatch = keyProviderMismatch(cfg);
    if (mismatch) throw new Error('Key 与线路不匹配：' + mismatch);
    if (resolveTtsProvider(cfg) === 'aisoui') return callAisouiSpeechApi(req, cfg, fetchImpl);
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('FETCH_UNAVAILABLE');
    const url = GOOGLE_TTS_BASE + encodeURIComponent(cfg.model) + ':generateContent';
    const body = {
      contents: [{ parts: [{ text: req.prompt }] }],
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
        const msg = extractApiErrorText(errJson, '');
        if (msg) detail += ': ' + msg;
        if (/API key not valid|API_KEY_INVALID/i.test(msg)) {
          detail += '（该错误来自 Google：Key 本身无效，或把 Aisoui 的 sk- 密钥发到了 Google 线路）';
        }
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
    return audioPart;
  }

  // Aisoui 中转：POST https://api.aisoui.com/v1/audio/speech
  // 鉴权只认 Authorization: Bearer sk-live-…（x-goog-api-key 无效）
  // 成功返回 { audio: [{ data: '<WAV Base64>', ... }], modelId, transcript, cost, promptTokens, completionTokens }
  async function callAisouiSpeechApi(req, cfg, fetchImpl) {
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('FETCH_UNAVAILABLE');
    const payload = {
      model: cfg.model,
      text: String(req.text || ''),
      voice: cfg.voiceName || 'Kore'
    };
    if (req.style) payload.style = req.style;

    const res = await f(AISOUI_SPEECH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + String(cfg.apiKey || '').trim()
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      let detail = 'HTTP ' + res.status;
      try {
        const errJson = await res.json();
        const msg = extractApiErrorText(errJson, '');
        if (msg) detail += ': ' + msg;
      } catch (e) {}
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    const list = data && Array.isArray(data.audio) ? data.audio : [];
    const first = list[0] || {};
    const b64 = first.data || first.base64 || first.b64_json ||
      (data && typeof data.data === 'string' ? data.data : '');
    if (!b64) throw new Error('NO_AUDIO_IN_RESPONSE');
    return {
      data: b64,
      mimeType: first.mimeType || first.mime_type || (data && data.mimeType) || 'audio/wav',
      transcript: (data && data.transcript) || ''
    };
  }

  async function synthesizeAiStudioAudio(cleanedText, cfgOverride, fetchImpl, opts) {
    const cfg = cfgOverride || loadAiStudioConfig();
    if (!cfg.apiKey) throw new Error('MISSING_API_KEY');
    const force = !!(opts && opts.force);
    const cacheKey = makeCacheKey(cleanedText, cfg);

    if (!force) {
      const cached = await cacheGet(cacheKey);
      if (cached && cached.buffer) {
        return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/wav', fromCache: true };
      }

      if (inflightMap.has(cacheKey)) {
        return inflightMap.get(cacheKey);
      }
    }

    const promise = (async function () {
      const req = buildTtsRequest(cleanedText, cfg, false);
      const audioPart = await callGeminiTtsApi(req, cfg, fetchImpl);
      const playable = toPlayableAudio(audioPart.data, audioPart.mimeType || audioPart.mime_type);
      await cachePut({
        key: cacheKey,
        buffer: playable.buffer,
        mimeType: playable.mimeType,
        createdAt: Date.now()
      });
      // Overwrite / clean up temporary dictionary fallback once real Gemini audio is cached
      await cacheDelete(makePhraseFallbackCacheKey(cleanedText));
      clearPhraseFallbackUrl(cleanedText);
      return { buffer: playable.buffer, mimeType: playable.mimeType, fromCache: false };
    })();

    if (!force) inflightMap.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      if (!force) inflightMap.delete(cacheKey);
    }
  }

  async function synthesizeAiStudioBatch(cleanedItems, cfgOverride, fetchImpl) {
    const cfg = cfgOverride || loadAiStudioConfig();
    if (!cfg.apiKey) throw new Error('MISSING_API_KEY');
    if (!cleanedItems || !cleanedItems.length) return [];
    if (cleanedItems.length === 1) {
      const one = await synthesizeAiStudioAudio(cleanedItems[0], cfg, fetchImpl);
      return [one];
    }

    const req = buildTtsRequest(cleanedItems, cfg, true);
    // Aisoui 单人正文上限 4000 字：超长批次退化为逐条合成，避免整批吃 400
    if (req.provider === 'aisoui' && req.text.length > AISOUI_MAX_CHARS) {
      const out = [];
      for (let i = 0; i < cleanedItems.length; i++) {
        const one = await synthesizeAiStudioAudio(cleanedItems[i], cfg, fetchImpl);
        out.push({
          key: makeCacheKey(cleanedItems[i], cfg),
          buffer: one.buffer,
          mimeType: one.mimeType,
          createdAt: Date.now()
        });
      }
      return out;
    }

    const audioPart = await callGeminiTtsApi(req, cfg, fetchImpl);
    const mime = audioPart.mimeType || audioPart.mime_type || '';
    let sr = parseSampleRate(mime);
    let bytes = base64ToBytes(audioPart.data);
    if (isRiffWav(bytes)) {
      const parsed = parseWavPcm(bytes);
      if (parsed) {
        bytes = parsed.pcm;
        sr = parsed.sampleRate || sr;
      } else if (bytes.byteLength > 44) {
        bytes = bytes.subarray(44);
      }
    }

    const slices = splitBatchPcm(bytes, sr, cleanedItems.length);
    if (!slices) throw new Error('BATCH_SPLIT_AMBIGUOUS');

    const saved = [];
    const fallbackKeysToRemove = [];
    const now = Date.now();
    for (let i = 0; i < cleanedItems.length; i++) {
      const wavBuf = pcmToWavBuffer(slices[i], sr);
      const key = makeCacheKey(cleanedItems[i], cfg);
      saved.push({ key: key, buffer: wavBuf, mimeType: 'audio/wav', createdAt: now });
      fallbackKeysToRemove.push(makePhraseFallbackCacheKey(cleanedItems[i]));
      clearPhraseFallbackUrl(cleanedItems[i]);
    }
    await putCachedRecordsBatch(saved);
    await deleteCachedKeysBatch(fallbackKeysToRemove);
    return saved;
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isDailyQuotaError(err) {
    const msg = String((err && err.message) || '');
    return /PerDay|requests per day|daily/i.test(msg);
  }

  function parseRetrySeconds(err) {
    const msg = String((err && err.message) || '');
    const m = msg.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)s/i);
    return m ? Math.max(5, Math.ceil(parseFloat(m[1]))) : 20;
  }

  // 上游抖动（503/502/504/429/网络中断）不能把整条线打死：
  // 分类 → 退避重试 → 连续失败才降级成词典兜底，并继续轮询等恢复。
  const RETRYABLE_STATUS = { 408: 1, 425: 1, 429: 1, 500: 1, 502: 1, 503: 1, 504: 1 };
  const MAX_TASK_ATTEMPTS = 8;
  const MAX_CONSECUTIVE_ERRORS = 12;

  function classifyTtsError(err) {
    const status = Number(err && err.status) || 0;
    const msg = String((err && err.message) || '');
    if (status === 429 && isDailyQuotaError(err)) return 'quota_daily';
    if (status === 503 || status === 429 || /请求过于频繁|too many requests|rate limit|overloaded|servers? (?:is )?busy|繁忙/i.test(msg)) {
      return 'rate_limit';
    }
    if (RETRYABLE_STATUS[status]) return 'transient';
    if (!status) return 'transient'; // 断网、CORS 抖动、超时都没有 status
    if (status === 400 || status === 401 || status === 402 || status === 403 || status === 404) return 'fatal';
    return 'transient';
  }

  function nextRetryDelayMs(attempt, err, baseMsOverride) {
    const hinted = parseRetrySeconds(err);
    const baseMs = Number(baseMsOverride) > 0 ? Number(baseMsOverride) : (Math.min(Math.max(3, hinted), 20) * 1000);
    const expMs = Math.min(120000, baseMs * Math.pow(2, Math.min(Math.max(attempt - 1, 0), 4)));
    return expMs + Math.floor(Math.random() * 800);
  }

  function pauseCorpusInit() {
    initAbortFlag = true;
    if (initState.running) {
      initState.running = false;
      initState.status = 'paused';
      initState.waitSeconds = 0;
      if (initState.lanes.ai.enabled && initState.lanes.ai.status !== 'done' && initState.lanes.ai.status !== 'quota_daily') {
        initState.lanes.ai.status = 'paused';
        initState.lanes.ai.active = 0;
        initState.lanes.ai.waitSeconds = 0;
      }
      if (initState.lanes.single.enabled && initState.lanes.single.status !== 'done') {
        initState.lanes.single.status = 'paused';
        initState.lanes.single.active = 0;
      }
      emitInitProgress(true);
    }
  }

  function dedupeInitItems(wordsList) {
    const seen = new Set();
    const phrases = [];
    const singles = [];
    for (let i = 0; i < wordsList.length; i++) {
      const raw = wordsList[i];
      const text = normalizeTtsText(raw.w || raw.text || raw);
      if (!text) continue;
      const lower = text.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const item = { text: text, ch: raw.ch || '' };
      if (isMultiWordPhrase(text)) phrases.push(item);
      else singles.push(item);
    }
    return { phrases: phrases, singles: singles };
  }

  function buildAiTaskQueue(pendingPhrases, mode, batchSize) {
    const tasks = [];
    let i = 0;
    while (i < pendingPhrases.length) {
      const cur = pendingPhrases[i];
      if (mode === 'single' || /,/.test(cur.text)) {
        tasks.push({ type: 'solo', item: cur });
        i += 1;
      } else {
        const group = [];
        while (i < pendingPhrases.length && group.length < batchSize) {
          if (/,/.test(pendingPhrases[i].text)) break;
          group.push(pendingPhrases[i]);
          i += 1;
        }
        if (group.length === 1) {
          tasks.push({ type: 'solo', item: group[0] });
        } else if (group.length > 1) {
          tasks.push({ type: 'batch', items: group });
        }
      }
    }
    return tasks;
  }

  function recomputeAggregateInitState(forceEmit) {
    const ai = initState.lanes.ai;
    const sg = initState.lanes.single;
    initState.total = (ai.enabled ? ai.total : 0) + (sg.enabled ? sg.total : 0);
    initState.cached = (ai.enabled ? ai.cached : 0) + (sg.enabled ? sg.cached : 0);
    initState.sessionAdded = (ai.enabled ? ai.sessionAdded : 0) + (sg.enabled ? sg.sessionAdded : 0);
    initState.waitSeconds = ai.enabled ? ai.waitSeconds : 0;

    const elapsedMin = Math.max(1 / 60, (Date.now() - initStartedAtMs) / 60000);
    const totalDoneNow = (ai.enabled ? ai.sessionAdded : 0) + (sg.enabled ? (sg.sessionAdded + sg.youdaoReady) : 0);
    initState.speedPerMin = Math.round(totalDoneNow / elapsedMin);

    initState.currentWord = (ai.enabled && ai.status === 'running' && ai.currentWord)
      ? ai.currentWord
      : ((sg.enabled && sg.currentWord) || ai.currentWord || '');
    initState.currentChap = (ai.enabled && ai.status === 'running' && ai.currentChap)
      ? ai.currentChap
      : ((sg.enabled && sg.currentChap) || ai.currentChap || '');

    const aiBusy = ai.enabled && (ai.status === 'running' || ai.status === 'waiting' || ai.status === 'fallback');
    const sgBusy = sg.enabled && sg.status === 'running';

    if (initAbortFlag) {
      initState.status = 'paused';
      initState.running = false;
    } else if (aiBusy || sgBusy) {
      initState.running = true;
      if (ai.status === 'fallback') initState.status = 'fallback';
      else initState.status = (ai.status === 'waiting' && !sgBusy) ? 'waiting' : 'running';
    } else {
      initState.running = false;
      if (ai.enabled && (ai.status === 'quota_daily' || ai.status === 'error')) {
        initState.status = ai.status;
        initState.errorMsg = ai.errorMsg;
      } else {
        initState.status = 'done';
        initState.currentWord = '';
        initState.errorMsg = '';
      }
    }
    emitInitProgress(!!forceEmit);
  }

  async function startCorpusInit(opts) {
    if (initState.running) return;
    const o = opts || {};
    const initType = (o.initType === 'phrases' || o.initType === 'singles') ? o.initType : 'dual';
    const phraseProvider = o.phraseProvider === 'kokoro' ? 'kokoro' : 'aistudio';
    const singleProvider = o.singleProvider === 'kokoro'
      ? 'kokoro'
      : (o.singleProvider === 'dict' ? 'dict' : (phraseProvider === 'kokoro' ? 'kokoro' : 'dict'));
    const cfg = o.cfg || loadAiStudioConfig();
    const kCfg = o.kokoroCfg || loadKokoroConfig();
    if (initType !== 'singles' && phraseProvider === 'aistudio' && !cfg.apiKey) {
      throw new Error(resolveTtsProvider(cfg) === 'aisoui'
        ? '请先填写并保存 Aisoui API Key（sk-live-…）'
        : '请先填写并保存 Google AI Studio API Key（AIza…）');
    }

    ensurePersistentStorage();
    // Clear daily exhaustion mark at the start of an explicit run so recovered quota can overwrite fallback clips
    if (initType !== 'singles' && phraseProvider === 'aistudio') clearGeminiDailyQuotaMark();

    const mode = phraseProvider === 'kokoro' ? 'single' : (o.mode === 'single' ? 'single' : 'batch');
    const batchSize = Math.max(1, Math.min(12, parseInt(o.batchSize, 10) || 10));
    const useKokoroSingles = singleProvider === 'kokoro';
    const aiConc = phraseProvider === 'kokoro'
      ? Math.max(1, Math.min(8, parseInt(o.aiConcurrency, 10) || kCfg.workers || 4))
      : Math.max(1, Math.min(16, parseInt(o.aiConcurrency, 10) || 6));
    const sgConc = useKokoroSingles
      ? Math.max(1, Math.min(8, parseInt(o.aiConcurrency, 10) || kCfg.workers || 4))
      : Math.max(1, Math.min(32, parseInt(o.singleConcurrency, 10) || 12));
    const wordsList = Array.isArray(o.wordsList) ? o.wordsList : [];

    const partitioned = dedupeInitItems(wordsList);
    const useAi = initType === 'dual' || initType === 'phrases';
    const useSingle = initType === 'dual' || initType === 'singles';

    // 先做一次真实的写-读-删往返：写不进去时，界面上的"已缓存"刷新后就会归零，
    // 表现正是「每次点初始化都从头重新下载」。
    const storageProbe = await probeStorageRoundTrip();
    const storageWarning = (storageProbe && storageProbe.ok)
      ? ''
      : ('本地存储写入失败（' + describeStorageError((storageProbe && storageProbe.errorName) || 'WRITE_FAILED') +
        '）：本轮生成的音频刷新后会重新下载');
    if (!(storageProbe && storageProbe.ok)) {
      notifyStatus('⚠️ ' + storageWarning, true);
    }

    const existingKeys = await getCachedKeysSet();
    const pendingPhrases = [];
    const existingFallbackKeys = new Set();
    let cachedPhrases = 0;
    let initFallbackCached = 0;
    let initFallbackReady = 0;
    if (useAi) {
      for (let i = 0; i < partitioned.phrases.length; i++) {
        const item = partitioned.phrases[i];
        const primaryKey = phraseProvider === 'kokoro'
          ? makeKokoroCacheKey(item.text, kCfg)
          : makeCacheKey(item.text, cfg);
        if (existingKeys.has(primaryKey)) {
          cachedPhrases++;
        } else {
          // Even if a fallback clip exists, keep in pendingPhrases so Kokoro/Gemini overwrites cleanly
          pendingPhrases.push(item);
          const fbKey = makePhraseFallbackCacheKey(item.text);
          if (existingKeys.has(fbKey)) {
            existingFallbackKeys.add(fbKey);
            initFallbackCached++;
          } else if (hasPhraseFallbackUrl(item.text)) {
            initFallbackReady++;
          }
        }
      }
    }

    const pendingSingles = [];
    let cachedSingles = 0;
    let readySingles = 0; // 已有可播放直链（词典/有道）：无需每轮重拉
    if (useSingle) {
      for (let i = 0; i < partitioned.singles.length; i++) {
        const item = partitioned.singles[i];
        const sgKey = useKokoroSingles
          ? makeKokoroCacheKey(item.text, kCfg)
          : makeSingleDictCacheKey(item.text);
        if (existingKeys.has(sgKey)) {
          cachedSingles++;
        } else if (!useKokoroSingles && audioUrls[item.text]) {
          readySingles++;
        } else {
          pendingSingles.push(item);
        }
      }
    }

    initAbortFlag = false;
    initStartedAtMs = Date.now();
    const lanes = createDefaultLaneStates();

    lanes.ai.enabled = useAi;
    lanes.ai.provider = phraseProvider;
    lanes.ai.concurrency = aiConc;
    lanes.ai.total = useAi ? partitioned.phrases.length : 0;
    lanes.ai.cached = cachedPhrases;
    lanes.ai.fallbackCached = initFallbackCached;
    lanes.ai.fallbackReady = initFallbackReady;
    lanes.ai.processed = cachedPhrases;
    lanes.ai.status = useAi ? (pendingPhrases.length ? 'running' : 'done') : 'idle';
    lanes.ai.currentWord = pendingPhrases.length ? pendingPhrases[0].text : '';
    lanes.ai.currentChap = pendingPhrases.length ? pendingPhrases[0].ch : '';

    lanes.single.enabled = useSingle;
    lanes.single.provider = singleProvider;
    lanes.single.concurrency = sgConc;
    lanes.single.total = useSingle ? partitioned.singles.length : 0;
    lanes.single.cached = cachedSingles;
    lanes.single.processed = cachedSingles + readySingles;
    lanes.single.youdaoReady = readySingles;
    lanes.single.status = useSingle ? (pendingSingles.length ? 'running' : 'done') : 'idle';
    lanes.single.currentWord = pendingSingles.length ? pendingSingles[0].text : '';
    lanes.single.currentChap = pendingSingles.length ? pendingSingles[0].ch : '';

    initState = {
      running: true,
      status: 'running',
      mode: initType,
      total: lanes.ai.total + lanes.single.total,
      cached: cachedPhrases + cachedSingles,
      sessionAdded: 0,
      currentWord: lanes.ai.currentWord || lanes.single.currentWord,
      currentChap: lanes.ai.currentChap || lanes.single.currentChap,
      waitSeconds: 0,
      errorMsg: '',
      speedPerMin: 0,
      storageProbe: storageProbe,
      storageWarning: storageWarning,
      lanes: lanes
    };
    recomputeAggregateInitState(true);

    if (!pendingPhrases.length && !pendingSingles.length) {
      initState.running = false;
      initState.status = 'done';
      emitInitProgress(true);
      return;
    }

    const aiTasks = buildAiTaskQueue(pendingPhrases, mode, batchSize);
    const retryBaseMs = Number(o.retryBaseMs) > 0 ? Number(o.retryBaseMs) : 0;
    let aiPauseUntilMs = 0;
    let aiCooldownPromise = null;
    let aiStopped = false;
    let aiFallbackMode = false;
    let aiConsecutiveErrors = 0;
    let aiProbeAtMs = 0;
    let aiProbeDelayMs = 60000;
    let aiRetryNote = '';

    // 进入兜底但仍然定期探测上游是否恢复（不要求用户手动重跑）
    const enterAiFallback = function (message, canProbe) {
      aiFallbackMode = true;
      aiPauseUntilMs = 0;
      initState.lanes.ai.status = 'fallback';
      initState.lanes.ai.errorMsg = message || '';
      aiProbeAtMs = canProbe ? Date.now() + aiProbeDelayMs : 0;
    };

    // 探测命中：退出兜底、放一条任务重新走 AI
    const maybeResumeAiLane = function () {
      if (!aiFallbackMode || !aiProbeAtMs || Date.now() < aiProbeAtMs) return;
      aiFallbackMode = false;
      aiProbeAtMs = 0;
      aiConsecutiveErrors = 0;
      aiProbeDelayMs = Math.min(aiProbeDelayMs * 2, 300000);
      initState.lanes.ai.status = 'running';
      initState.lanes.ai.errorMsg = '上游恢复探测中…';
      aiRetryNote = '';
    };

    const markOverwrittenFallback = function (text) {
      const fbKey = makePhraseFallbackCacheKey(text);
      if (existingFallbackKeys.has(fbKey)) {
        existingFallbackKeys.delete(fbKey);
        initState.lanes.ai.fallbackCached = Math.max(0, initState.lanes.ai.fallbackCached - 1);
      }
    };

    const waitForAiCooldown = async function () {
      if (aiPauseUntilMs <= Date.now() || aiStopped || aiFallbackMode || initAbortFlag) return;
      if (!aiCooldownPromise) {
        aiCooldownPromise = (async function () {
          initState.lanes.ai.status = 'waiting';
          while (Date.now() < aiPauseUntilMs && !initAbortFlag && !aiStopped && !aiFallbackMode) {
            initState.lanes.ai.waitSeconds = Math.max(1, Math.ceil((aiPauseUntilMs - Date.now()) / 1000));
            recomputeAggregateInitState(true);
            await sleepMs(Math.min(1000, Math.max(50, aiPauseUntilMs - Date.now())));
          }
          initState.lanes.ai.waitSeconds = 0;
          if (!initAbortFlag && !aiStopped && !aiFallbackMode) {
            initState.lanes.ai.status = 'running';
          }
          aiCooldownPromise = null;
          recomputeAggregateInitState(true);
        })();
      }
      await aiCooldownPromise;
    };

    // Unified Kokoro work-stealing pool when Kokoro handles phrases and/or singles
    const runKokoroUnifiedPool = async function () {
      const phraseQueue = useAi ? pendingPhrases.slice() : [];
      const singleQueue = (useSingle && useKokoroSingles) ? pendingSingles.slice() : [];
      const totalTodo = phraseQueue.length + singleQueue.length;
      if (!totalTodo) {
        if (useAi) initState.lanes.ai.status = 'done';
        if (useSingle && useKokoroSingles) initState.lanes.single.status = 'done';
        recomputeAggregateInitState(true);
        return;
      }

      const poolSize = Math.min(aiConc, totalTodo);
      initState.lanes.ai.concurrency = poolSize;
      if (useKokoroSingles) initState.lanes.single.concurrency = poolSize;

      if (!o.kokoroSynthImpl) {
        try {
          const msgTxt = '正在初始化 ' + poolSize + ' 个 Kokoro 并行线程（优先 WebGPU）…';
          if (useAi && phraseQueue.length) initState.lanes.ai.currentWord = msgTxt;
          if (useSingle && useKokoroSingles && singleQueue.length) initState.lanes.single.currentWord = msgTxt;
          recomputeAggregateInitState(true);

          const rtInfo = await ensureKokoroPool(poolSize, kCfg, function (info) {
            if (info && typeof info.progress === 'number') {
              const pTxt = '下载/加载 Kokoro 模型 ' + Math.round(info.progress) + '%…';
              if (useAi && phraseQueue.length) initState.lanes.ai.currentWord = pTxt;
              if (useSingle && useKokoroSingles && singleQueue.length) initState.lanes.single.currentWord = pTxt;
              recomputeAggregateInitState(false);
            }
          });
          if (rtInfo && rtInfo.device) {
            const bTag = String(rtInfo.device).toUpperCase() + (rtInfo.dtype ? ('·' + rtInfo.dtype) : '');
            initState.lanes.ai.backend = bTag;
            recomputeAggregateInitState(true);
          }
        } catch (poolErr) {
          if (useAi) {
            initState.lanes.ai.status = 'error';
            initState.lanes.ai.errorMsg = (poolErr && poolErr.message) || 'Kokoro 初始化失败';
          }
          if (useSingle && useKokoroSingles) {
            initState.lanes.single.status = 'error';
            initState.lanes.single.errorMsg = (poolErr && poolErr.message) || 'Kokoro 初始化失败';
          }
          recomputeAggregateInitState(true);
          return;
        }
      }

      const half = Math.max(1, Math.floor(poolSize / 2));
      const workers = [];
      for (let w = 0; w < poolSize; w++) {
        workers.push((async function (workerId) {
          const preferSingles = (useSingle && useKokoroSingles && singleQueue.length > 0) &&
            (!useAi || !phraseQueue.length || workerId >= half);
          let curActiveLane = null;
          const setWorkerLane = function (nextLane) {
            if (curActiveLane === nextLane) return;
            if (curActiveLane === 'ai') initState.lanes.ai.active = Math.max(0, initState.lanes.ai.active - 1);
            if (curActiveLane === 'single') initState.lanes.single.active = Math.max(0, initState.lanes.single.active - 1);
            curActiveLane = nextLane;
            if (curActiveLane === 'ai') initState.lanes.ai.active += 1;
            if (curActiveLane === 'single') initState.lanes.single.active += 1;
          };

          try {
            while (!initAbortFlag) {
              let kind = null;
              let item = null;
              if (preferSingles) {
                if (singleQueue.length) { kind = 'single'; item = singleQueue.shift(); }
                else if (phraseQueue.length) { kind = 'ai'; item = phraseQueue.shift(); }
              } else {
                if (phraseQueue.length) { kind = 'ai'; item = phraseQueue.shift(); }
                else if (singleQueue.length) { kind = 'single'; item = singleQueue.shift(); }
              }
              if (!item) break;

              setWorkerLane(kind);
              const laneObj = kind === 'ai' ? initState.lanes.ai : initState.lanes.single;
              laneObj.currentWord = item.text;
              laneObj.currentChap = item.ch;
              recomputeAggregateInitState(false);

              try {
                const kRes = await synthesizeKokoroAudio(item.text, kCfg, {
                  workerIndex: workerId,
                  kokoroSynthImpl: o.kokoroSynthImpl
                });
                if (!initState.lanes.ai.backend && kokoroRuntimeInfo.device) {
                  initState.lanes.ai.backend = String(kokoroRuntimeInfo.device).toUpperCase() + (kokoroRuntimeInfo.dtype ? ('·' + kokoroRuntimeInfo.dtype) : '');
                }
                laneObj.processed += 1;
                if (!kRes.fromCache) {
                  laneObj.cached += 1;
                  laneObj.sessionAdded += 1;
                }
                if (kind === 'ai') markOverwrittenFallback(item.text);
              } catch (err) {
                laneObj.processed += 1;
              }
              recomputeAggregateInitState(false);
            }
          } finally {
            setWorkerLane(null);
            recomputeAggregateInitState(false);
          }
        })(w));
      }

      await Promise.all(workers);
      if (!initAbortFlag) {
        if (useAi && initState.lanes.ai.status !== 'error') {
          initState.lanes.ai.status = 'done';
          initState.lanes.ai.currentWord = '';
        }
        if (useSingle && useKokoroSingles && initState.lanes.single.status !== 'error') {
          initState.lanes.single.status = 'done';
          initState.lanes.single.currentWord = '';
        }
      }
      recomputeAggregateInitState(true);
    };

    const runAiLane = async function () {
      if (!useAi || !aiTasks.length) {
        if (useAi) initState.lanes.ai.status = 'done';
        return;
      }
      const workerCount = Math.min(aiConc, aiTasks.length);
      initState.lanes.ai.concurrency = workerCount;
      const workers = [];
      for (let w = 0; w < workerCount; w++) {
        workers.push((async function (workerId) {
          if (workerId > 0) await sleepMs(workerId * 40);
          let countedActive = false;
          try {
            while (!initAbortFlag && !aiStopped) {
              maybeResumeAiLane();
              if (!aiFallbackMode) {
                if (countedActive && aiPauseUntilMs > Date.now()) {
                  initState.lanes.ai.active = Math.max(0, initState.lanes.ai.active - 1);
                  countedActive = false;
                }
                await waitForAiCooldown();
              }
              if (initAbortFlag || aiStopped) break;
              const task = aiTasks.shift();
              if (!task) break;

              if (aiFallbackMode && task.type === 'batch') {
                for (let k = task.items.length - 1; k >= 0; k--) {
                  aiTasks.unshift({ type: 'solo', item: task.items[k] });
                }
                continue;
              }

              if (!countedActive) {
                initState.lanes.ai.active += 1;
                countedActive = true;
              }
              const leadItem = task.type === 'batch' ? task.items[0] : task.item;
              initState.lanes.ai.currentWord = leadItem.text;
              initState.lanes.ai.currentChap = leadItem.ch;
              recomputeAggregateInitState(false);

              try {
                if (aiFallbackMode) {
                  const fbRes = await fetchAndCachePhraseFallbackAudio(task.item.text, o.fetchImpl);
                  initState.lanes.ai.processed += 1;
                  if (fbRes && fbRes.buffer && !fbRes.fromCache) {
                    existingFallbackKeys.add(makePhraseFallbackCacheKey(task.item.text));
                    initState.lanes.ai.fallbackCached += 1;
                  } else if (fbRes && fbRes.source === 'youdao_fallback_url') {
                    initState.lanes.ai.fallbackReady += 1;
                  }
                } else if (task.type === 'batch') {
                  await synthesizeAiStudioBatch(task.items.map(function (x) { return x.text; }), cfg, o.fetchImpl);
                  initState.lanes.ai.cached += task.items.length;
                  initState.lanes.ai.processed += task.items.length;
                  initState.lanes.ai.sessionAdded += task.items.length;
                  for (let m = 0; m < task.items.length; m++) {
                    markOverwrittenFallback(task.items[m].text);
                  }
                } else {
                  const res = await synthesizeAiStudioAudio(task.item.text, cfg, o.fetchImpl);
                  initState.lanes.ai.processed += 1;
                  if (!res.fromCache) {
                    initState.lanes.ai.cached += 1;
                    initState.lanes.ai.sessionAdded += 1;
                  }
                  markOverwrittenFallback(task.item.text);
                }
                aiConsecutiveErrors = 0;
                aiRetryNote = '';
                initState.lanes.ai.retryNote = '';
              } catch (err) {
                if (!initAbortFlag && !aiStopped) {
                  if (task.type === 'batch' && err && err.message === 'BATCH_SPLIT_AMBIGUOUS') {
                    for (let k = task.items.length - 1; k >= 0; k--) {
                      aiTasks.unshift({ type: 'solo', item: task.items[k] });
                    }
                  } else {
                    const kind = classifyTtsError(err);
                    const attempts = (task.attempts || 0) + 1;
                    task.attempts = attempts;

                    if (kind === 'quota_daily') {
                      markGeminiDailyQuotaExhausted(cfg.apiKey, cfg.model);
                      enterAiFallback('Gemini 今日额度已用尽，剩余短语已切换词典/有道英音并行兜底（恢复额度后自动覆盖）', false);
                      aiTasks.unshift(task);
                    } else if (kind === 'fatal') {
                      // 鉴权/余额/模型不存在：重试没有意义，直接整体切兜底，任务继续推进
                      enterAiFallback(
                        'AI 线路不可用（' + ((err && err.message) || '鉴权或余额错误') + '），已切词典/有道英音兜底；修正后重跑会自动用 Gemini 覆盖',
                        true
                      );
                      aiTasks.unshift(task);
                    } else if (attempts > MAX_TASK_ATTEMPTS) {
                      // 单条任务重试到顶：降级这一条，别拖死整条线
                      if (task.type === 'batch') {
                        for (let k = task.items.length - 1; k >= 0; k--) {
                          aiTasks.unshift({ type: 'solo', item: task.items[k] });
                        }
                      } else {
                        initState.lanes.ai.processed += 1;
                        initState.lanes.ai.degraded = (initState.lanes.ai.degraded || 0) + 1;
                        try {
                          const fb = await fetchAndCachePhraseFallbackAudio(task.item.text, o.fetchImpl);
                          if (fb && fb.buffer) initState.lanes.ai.fallbackCached += 1;
                          else if (fb && fb.source === 'youdao_fallback_url') initState.lanes.ai.fallbackReady += 1;
                        } catch (e2) {}
                      }
                    } else if (aiConsecutiveErrors + 1 >= MAX_CONSECUTIVE_ERRORS) {
                      aiConsecutiveErrors += 1;
                      enterAiFallback(
                        '上游持续' + (kind === 'rate_limit' ? '限频/503' : '不稳定') + '（连续 ' + aiConsecutiveErrors +
                        ' 次失败），先切词典/有道兜底保证可用，稍后会自动探测恢复',
                        true
                      );
                      aiTasks.unshift(task);
                    } else {
                      // 轮询重试：退避等待后原任务重新入队，整条线不退出
                      aiConsecutiveErrors += 1;
                      aiTasks.unshift(task);
                      const delayMs = nextRetryDelayMs(attempts, err, retryBaseMs);
                      aiPauseUntilMs = Math.max(aiPauseUntilMs, Date.now() + delayMs);
                      aiRetryNote = (kind === 'rate_limit' ? '上游 503/限频' : '网络/上游抖动') +
                        ' · 第 ' + attempts + '/' + MAX_TASK_ATTEMPTS + ' 次重试，' + Math.ceil(delayMs / 1000) + 's 后继续';
                      initState.lanes.ai.status = 'waiting';
                      initState.lanes.ai.retryNote = aiRetryNote;
                      initState.lanes.ai.errorMsg = '';
                    }
                  }
                }
              }
              recomputeAggregateInitState(false);
            }
          } finally {
            if (countedActive) {
              initState.lanes.ai.active = Math.max(0, initState.lanes.ai.active - 1);
            }
            recomputeAggregateInitState(false);
          }
        })(w));
      }
      await Promise.all(workers);
      if (!initAbortFlag && !aiStopped && initState.lanes.ai.status !== 'error') {
        initState.lanes.ai.status = aiFallbackMode ? 'quota_daily' : 'done';
        initState.lanes.ai.currentWord = '';
      }
      recomputeAggregateInitState(true);
    };

    const runSingleLane = async function () {
      if (!useSingle || !pendingSingles.length) {
        if (useSingle) initState.lanes.single.status = 'done';
        return;
      }
      const sgQueue = pendingSingles.slice();
      const workerCount = Math.min(sgConc, sgQueue.length);
      initState.lanes.single.concurrency = workerCount;
      const workers = [];
      for (let w = 0; w < workerCount; w++) {
        workers.push((async function (workerId) {
          if (workerId > 0) await sleepMs(workerId * 15);
          let countedActive = false;
          try {
            while (!initAbortFlag) {
              const item = sgQueue.shift();
              if (!item) break;
              if (!countedActive) {
                initState.lanes.single.active += 1;
                countedActive = true;
              }
              initState.lanes.single.currentWord = item.text;
              initState.lanes.single.currentChap = item.ch;
              recomputeAggregateInitState(false);
              try {
                const res = await fetchAndCacheSingleWordAudio(item.text, o.fetchImpl);
                initState.lanes.single.processed += 1;
                if (res && res.buffer) {
                  if (!res.fromCache) {
                    initState.lanes.single.cached += 1;
                    initState.lanes.single.sessionAdded += 1;
                  }
                } else if (res && res.source === 'youdao_url') {
                  initState.lanes.single.youdaoReady += 1;
                }
              } catch (e) {
                initState.lanes.single.processed += 1;
              }
              recomputeAggregateInitState(false);
            }
          } finally {
            if (countedActive) {
              initState.lanes.single.active = Math.max(0, initState.lanes.single.active - 1);
            }
            recomputeAggregateInitState(false);
          }
        })(w));
      }
      await Promise.all(workers);
      if (!initAbortFlag) {
        initState.lanes.single.status = 'done';
        initState.lanes.single.currentWord = '';
      }
      recomputeAggregateInitState(true);
    };

    if (phraseProvider === 'kokoro') {
      const tasks = [runKokoroUnifiedPool()];
      if (useSingle && !useKokoroSingles) tasks.push(runSingleLane());
      await Promise.all(tasks);
    } else {
      await Promise.all([runAiLane(), runSingleLane()]);
    }
    recomputeAggregateInitState(true);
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

  function playLocalTts(text, rate, playId, onStart) {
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
            if (typeof onStart === 'function') { try { onStart(); } catch (e) {} }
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

  function playRemoteAudio(url, label, rate, playId, onCleanup, onStart) {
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
        if (typeof onStart === 'function') { try { onStart(); } catch (e) {} }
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

  let youdaoFetchCorsBlocked = false;

  async function fetchDictionaryAudio(word, fetchImpl) {
    const failedAt = realFailures.get(word) || 0;
    if (failedAt && Date.now() - failedAt < 60000) return null;
    if (audioUrls[word] && audioUrls[word].indexOf('dict.youdao.com') === -1) return audioUrls[word];
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return null;
    let ac = null;
    let timer = null;
    try {
      const fetchOpts = {};
      if (!fetchImpl && typeof AbortController !== 'undefined') {
        ac = new AbortController();
        timer = setTimeout(function () { try { ac.abort(); } catch (e2) {} }, 2500);
        fetchOpts.signal = ac.signal;
      }
      const res = await f('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), fetchOpts);
      if (timer) { clearTimeout(timer); timer = null; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const ph = (data && data[0] && data[0].phonetics) || [];
      const uk = ph.find(function (x) { return x.audio && /uk|_gb/i.test(x.audio); });
      const any = ph.find(function (x) { return x.audio; });
      const url = uk ? uk.audio : (any ? any.audio : null);
      if (url) {
        audioUrls[word] = url;
        scheduleSaveAudioUrls();
        return url;
      }
    } catch (e) {
      if (timer) { clearTimeout(timer); timer = null; }
    }
    realFailures.set(word, Date.now());
    return null;
  }

  async function fetchAndCacheDictionaryMp3(cleanedText, fetchImpl) {
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned || isMultiWordPhrase(cleaned)) return null;
    const cacheKey = makeSingleDictCacheKey(cleaned);

    const cached = await cacheGet(cacheKey);
    if (cached && cached.buffer) {
      return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/mpeg', fromCache: true };
    }
    if (inflightMap.has(cacheKey)) {
      return inflightMap.get(cacheKey);
    }

    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return null;

    const promise = (async function () {
      const url = await fetchDictionaryAudio(cleaned, f);
      if (!url) return null;
      try {
        const mp3Res = await f(url);
        if (!mp3Res.ok) return null;
        const mime = mp3Res.headers && mp3Res.headers.get ? (mp3Res.headers.get('content-type') || 'audio/mpeg') : 'audio/mpeg';
        const buf = await mp3Res.arrayBuffer();
        if (!buf || !buf.byteLength) return null;
        await cachePut({
          key: cacheKey,
          mimeType: mime.split(';')[0].trim() || 'audio/mpeg',
          buffer: buf,
          createdAt: Date.now()
        });
        return { buffer: buf, mimeType: mime.split(';')[0].trim() || 'audio/mpeg', fromCache: false };
      } catch (e) {
        return null;
      }
    })();

    inflightMap.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      inflightMap.delete(cacheKey);
    }
  }

  async function fetchAndCacheYoudaoUkMp3(cleanedText, fetchImpl) {
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned || isMultiWordPhrase(cleaned)) return null;
    if (!fetchImpl && youdaoFetchCorsBlocked) return null;
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return null;
    const cacheKey = makeSingleDictCacheKey(cleaned);
    const yUrl = youdaoUrl(cleaned, 2);
    try {
      const res = await f(yUrl);
      if (!res.ok) return null;
      const mime = res.headers && res.headers.get ? (res.headers.get('content-type') || 'audio/mpeg') : 'audio/mpeg';
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength <= 200) return null;
      const cleanMime = mime.split(';')[0].trim() || 'audio/mpeg';
      await cachePut({
        key: cacheKey,
        mimeType: cleanMime,
        buffer: buf,
        createdAt: Date.now()
      });
      return { buffer: buf, mimeType: cleanMime, fromCache: false, source: 'youdao' };
    } catch (e) {
      if (!fetchImpl && typeof window !== 'undefined') {
        youdaoFetchCorsBlocked = true;
      }
      return null;
    }
  }

  async function fetchAndCacheSingleWordAudio(cleanedText, fetchImpl) {
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned || isMultiWordPhrase(cleaned)) return null;
    const cacheKey = makeSingleDictCacheKey(cleaned);

    const cached = await cacheGet(cacheKey);
    if (cached && cached.buffer) {
      return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/mpeg', fromCache: true, source: 'cache' };
    }

    const dictRes = await fetchAndCacheDictionaryMp3(cleaned, fetchImpl);
    if (dictRes && dictRes.buffer) {
      return Object.assign({}, dictRes, { source: 'dict' });
    }

    const youdaoRes = await fetchAndCacheYoudaoUkMp3(cleaned, fetchImpl);
    if (youdaoRes && youdaoRes.buffer) {
      return youdaoRes;
    }

    // Fallback when Youdao binary fetch is CORS-blocked in browser: pre-record Youdao UK endpoint
    const yUrl = youdaoUrl(cleaned, 2);
    audioUrls[cleaned] = yUrl;
    scheduleSaveAudioUrls();
    return { buffer: null, mimeType: 'audio/mpeg', fromCache: false, source: 'youdao_url', url: yUrl };
  }

  /**
   * 重新生成单条音频：先删掉它对应的缓存（含词典/有道 URL 记录），再按当前音源重新合成。
   * 供听写页「重新生成语音」用——某条读错/含糊/上次失败时，不必清空整库。
   */
  async function regenerateAudio(rawWord, voiceMode, opts) {
    const o = opts || {};
    const cleaned = normalizeTtsText(rawWord);
    if (!cleaned) throw new Error('EMPTY_TEXT');
    const mode = voiceMode === 'kokoro' ? 'kokoro' : 'aistudio';
    const isPhrase = isMultiWordPhrase(cleaned);

    if (mode === 'kokoro') {
      const kCfg = o.kokoroCfg || loadKokoroConfig();
      await cacheDelete(makeKokoroCacheKey(cleaned, kCfg));
      const res = await synthesizeKokoroAudio(cleaned, kCfg, o);
      return { buffer: res.buffer, mimeType: res.mimeType, source: 'kokoro' };
    }

    if (isPhrase) {
      const cfg = o.cfg || loadAiStudioConfig();
      if (!cfg.apiKey) throw new Error('请先在「音源配置」里填好 API Key');
      const mismatch = keyProviderMismatch(cfg);
      if (mismatch) throw new Error('Key 与线路不匹配：' + mismatch);
      // 不先删旧音频：合成成功才会覆盖，失败时原来的缓存仍可正常重听
      const res = await synthesizeAiStudioAudio(cleaned, cfg, o.fetchImpl, { force: true });
      return { buffer: res.buffer, mimeType: res.mimeType, source: 'gemini' };
    }

    // 单词：走免费词典/有道，清掉缓存与 URL 记录后重拉
    await cacheDelete(makeSingleDictCacheKey(cleaned));
    if (audioUrls[cleaned]) {
      delete audioUrls[cleaned];
      scheduleSaveAudioUrls();
    }
    realFailures.delete(cleaned);
    const res = await fetchAndCacheSingleWordAudio(cleaned, o.fetchImpl);
    if (!res || !res.buffer) throw new Error('词典/有道都没返回音频，请稍后再试');
    return { buffer: res.buffer, mimeType: res.mimeType, source: res.source || 'dict' };
  }

  async function fetchAndCachePhraseFallbackAudio(cleanedText, fetchImpl) {
    const cleaned = String(cleanedText || '').trim();
    if (!cleaned) return null;
    const fbKey = makePhraseFallbackCacheKey(cleaned);

    const cached = await cacheGet(fbKey);
    if (cached && cached.buffer) {
      return { buffer: cached.buffer, mimeType: cached.mimeType || 'audio/mpeg', fromCache: true, source: 'fallback_cache' };
    }
    if (inflightMap.has(fbKey)) {
      return inflightMap.get(fbKey);
    }

    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return null;

    const promise = (async function () {
      const yUrl = youdaoUrl(cleaned, 2);
      try {
        const res = await f(yUrl);
        if (res && res.ok) {
          const mime = res.headers && res.headers.get ? (res.headers.get('content-type') || 'audio/mpeg') : 'audio/mpeg';
          const buf = await res.arrayBuffer();
          if (buf && buf.byteLength > 200) {
            const cleanMime = mime.split(';')[0].trim() || 'audio/mpeg';
            await cachePut({
              key: fbKey,
              mimeType: cleanMime,
              buffer: buf,
              createdAt: Date.now()
            });
            return { buffer: buf, mimeType: cleanMime, fromCache: false, source: 'youdao_fallback' };
          }
        }
      } catch (e) {}

      // Fallback when Youdao binary fetch is CORS-blocked in browser
      audioUrls[cleaned] = yUrl;
      scheduleSaveAudioUrls();
      return { buffer: null, mimeType: 'audio/mpeg', fromCache: false, source: 'youdao_fallback_url', url: yUrl };
    })();

    inflightMap.set(fbKey, promise);
    try {
      return await promise;
    } finally {
      inflightMap.delete(fbKey);
    }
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

  async function prefetch(word, voiceMode, opts) {
    const cleaned = normalizeTtsText(word);
    if (!cleaned) return;
    const o = opts || {};
    if (voiceMode === 'kokoro') {
      try { await synthesizeKokoroAudio(cleaned, loadKokoroConfig()); } catch (e) {}
      return;
    }
    if (isMultiWordPhrase(cleaned)) {
      const cfg = loadAiStudioConfig();
      const cachedAi = await findBestCachedGeminiClip(cleaned, cfg);
      if (cachedAi && cachedAi.buffer) return;
      const cdnKey = findBestCdnGeminiKey(cleaned, cfg);
      if (cdnKey) {
        try {
          const cdnRec = await fetchCdnClipOnDemand(cdnKey, { autoLoadManifest: false, fetchImpl: o.fetchImpl });
          if (cdnRec && cdnRec.buffer) return;
        } catch (e) {}
      }
      if (voiceMode !== 'aistudio') return;
      if (!cfg.apiKey || isGeminiQuotaExhaustedToday(cfg.apiKey, cfg.model)) {
        try { await fetchAndCachePhraseFallbackAudio(cleaned, o.fetchImpl); } catch (e) {}
        return;
      }
      try { await synthesizeAiStudioAudio(cleaned, cfg, o.fetchImpl); } catch (e) {}
    } else {
      const preKey = makeSingleDictCacheKey(cleaned);
      const cached = await cacheGet(preKey);
      if (cached && cached.buffer) return;
      const cdnSingleKey = findCdnSingleKey(cleaned);
      if (cdnSingleKey) {
        try {
          const cdnRec = await fetchCdnClipOnDemand(cdnSingleKey, { autoLoadManifest: false, fetchImpl: o.fetchImpl });
          if (cdnRec && cdnRec.buffer) return;
        } catch (e) {}
      }
      if (!o.fetchImpl && youdaoFetchCorsBlocked && audioUrls[cleaned]) return;
      try { await fetchAndCacheSingleWordAudio(cleaned, o.fetchImpl); } catch (e) {}
    }
  }

  async function playSingleWordCachedChain(cleaned, rate, myId, fireStart) {
    // 1. 本地 IndexedDB 缓存命中 -> 0 请求秒播
    const preKey = makeSingleDictCacheKey(cleaned);
    const preCached = await cacheGet(preKey);
    if (myId !== speakSeq) return 'stop';
    if (preCached && preCached.buffer) {
      const preBlobUrl = URL.createObjectURL(new Blob([preCached.buffer], { type: preCached.mimeType || 'audio/mpeg' }));
      const preRes = await playRemoteAudio(preBlobUrl, '英音单词 (已缓存 · 0 请求)', rate, myId, function () {
        URL.revokeObjectURL(preBlobUrl);
      }, fireStart);
      if (preRes === 'ended') return 'ended';
      if (preRes === 'cancelled') return 'stop';
      if (preRes === 'blocked') {
        notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
        return 'stop';
      }
    }

    // 2. GitHub Pages CDN 静态语音包按需秒加载（装包后整批单词都会进本地 IndexedDB）
    const cdnSingleKey = findCdnSingleKey(cleaned);
    if (cdnSingleKey) {
      try {
        notifyStatus('🌐 正在从 GitHub Pages CDN 秒加载单词语音包…');
        const cdnRec = await fetchCdnClipOnDemand(cdnSingleKey, { autoLoadManifest: false });
        if (myId !== speakSeq) return 'stop';
        if (cdnRec && cdnRec.buffer) {
          const cdnBlobUrl = URL.createObjectURL(new Blob([cdnRec.buffer], { type: cdnRec.mimeType || 'audio/mpeg' }));
          const cdnRes = await playRemoteAudio(cdnBlobUrl, '英音单词 (CDN 已缓存)', rate, myId, function () {
            URL.revokeObjectURL(cdnBlobUrl);
          }, fireStart);
          if (cdnRes === 'ended') return 'ended';
          if (cdnRes === 'cancelled') return 'stop';
          if (cdnRes === 'blocked') {
            notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
            return 'stop';
          }
        }
      } catch (e) {}
    }

    // 3. 已知 CORS 拦截且保存过有道直链时，直接播直链而不反复卡在 dictionaryapi.dev / doomed fetch
    if (youdaoFetchCorsBlocked && audioUrls[cleaned] && audioUrls[cleaned].indexOf('dict.youdao.com') !== -1) {
      const rFast = await playRemoteAudio(audioUrls[cleaned], '有道英音 (直连)', rate, myId, null, fireStart);
      if (rFast === 'ended') return 'ended';
      if (rFast === 'cancelled') return 'stop';
    }

    notifyStatus('📖 单词免AI额度 · 正在读取词典/有道英音…');
    const cachedDict = await fetchAndCacheSingleWordAudio(cleaned);
    if (myId !== speakSeq) return 'stop';
    if (cachedDict && cachedDict.buffer) {
      const blobUrl = URL.createObjectURL(new Blob([cachedDict.buffer], { type: cachedDict.mimeType }));
      const label = '词典/有道英音 (单词免AI额度' + (cachedDict.fromCache ? ' · 已缓存' : ' · 已缓存到本地') + ')';
      const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
        URL.revokeObjectURL(blobUrl);
      }, fireStart);
      if (playRes === 'ended') return 'ended';
      if (playRes === 'cancelled') return 'stop';
      if (playRes === 'blocked') {
        notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
        return 'stop';
      }
    }
    const directUrl = (cachedDict && cachedDict.url) || await fetchDictionaryAudio(cleaned);
    if (myId !== speakSeq) return 'stop';
    if (directUrl) {
      const isYoudao = directUrl.indexOf('dict.youdao.com') !== -1;
      const r = await playRemoteAudio(directUrl, isYoudao ? '有道英音 (预热直连)' : '词典真人 (单词免AI额度)', rate, myId, null, fireStart);
      if (r === 'ended') return 'ended';
      if (r === 'cancelled') return 'stop';
    }
    return 'miss';
  }

  async function speak(word, opts) {
    stop();
    const myId = speakSeq;
    const o = opts || {};
    const rate = Number(o.rate) || 1.25;
    const voiceMode = o.voice || 'tts';
    const cleaned = normalizeTtsText(word);
    if (!cleaned) return false;

    const isPhrase = isMultiWordPhrase(cleaned);
    const isSingleToken = !isPhrase && /^[A-Za-z'’-]+$/.test(cleaned);
    let started = false;
    const fireStart = function () {
      if (started) return;
      started = true;
      if (typeof o.onStart === 'function') {
        try { o.onStart(); } catch (e) {}
      }
    };

    if (voiceMode === 'kokoro') {
      const kCfg = loadKokoroConfig();
      const kKey = makeKokoroCacheKey(cleaned, kCfg);
      const cachedK = await cacheGet(kKey);
      if (myId !== speakSeq) return false;
      if (cachedK && cachedK.buffer) {
        const blobUrl = URL.createObjectURL(new Blob([cachedK.buffer], { type: cachedK.mimeType || 'audio/wav' }));
        const label = 'Kokoro 英音 · ' + kCfg.voice + ' · 已永久缓存';
        const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
          URL.revokeObjectURL(blobUrl);
        }, fireStart);
        if (playRes === 'ended') return true;
        if (playRes === 'cancelled') return false;
        if (playRes === 'blocked') {
          notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
          return false;
        }
      }
      try {
        notifyStatus('🆓 Kokoro 本地英音 (' + kCfg.voice + ') 合成中（首次加载后永久缓存）…');
        const res = await synthesizeKokoroAudio(cleaned, kCfg, {
          onProgress: function (info) {
            if (myId !== speakSeq) return;
            if (info && typeof info.progress === 'number') {
              notifyStatus('📥 正在下载/加载 Kokoro 模型: ' + Math.round(info.progress) + '%…');
            }
          }
        });
        if (myId !== speakSeq) return false;
        const blobUrl = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
        const label = 'Kokoro 英音 · ' + kCfg.voice + (res.fromCache ? ' · 已永久缓存' : ' · 本地免费合成');
        const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
          URL.revokeObjectURL(blobUrl);
        }, fireStart);
        if (playRes === 'ended') return true;
        if (playRes === 'cancelled') return false;
        if (playRes === 'blocked') {
          notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
          return false;
        }
      } catch (err) {
        if (myId !== speakSeq) return false;
        notifyStatus('⚠️ Kokoro 加载失败 (' + (err ? err.message : '未知错误') + ')，临时回退词典/有道英音', true);
        if (isSingleToken) {
          const singleOutcome = await playSingleWordCachedChain(cleaned, rate, myId, fireStart);
          if (singleOutcome === 'ended') return true;
          if (singleOutcome === 'stop') return false;
        } else {
          const fb = await fetchAndCachePhraseFallbackAudio(cleaned);
          if (myId !== speakSeq) return false;
          if (fb && fb.buffer) {
            const blobUrl = URL.createObjectURL(new Blob([fb.buffer], { type: fb.mimeType }));
            const playRes = await playRemoteAudio(blobUrl, '词典/有道英音 (临时回退)', rate, myId, function () {
              URL.revokeObjectURL(blobUrl);
            }, fireStart);
            if (playRes === 'ended') return true;
            if (playRes === 'cancelled') return false;
          } else if (fb && fb.url) {
            const r = await playRemoteAudio(fb.url, '词典/有道英音 (临时回退)', rate, myId, null, fireStart);
            if (r === 'ended') return true;
            if (r === 'cancelled') return false;
          }
        }
      }
    }

    if (voiceMode === 'aistudio') {
      if (isPhrase) {
        const cfg = loadAiStudioConfig();
        const cachedAi = await findBestCachedGeminiClip(cleaned, cfg);
        if (myId !== speakSeq) return false;
        if (cachedAi && cachedAi.buffer) {
          const pMeta = extractGeminiKeyParts(cachedAi.key);
          const blobUrl = URL.createObjectURL(new Blob([cachedAi.buffer], { type: cachedAi.mimeType || 'audio/wav' }));
          const label = (cachedAi.model || cfg.model) + ' · ' + ((pMeta && pMeta.voiceName) || cfg.voiceName) + ' · ' + accentLabel((pMeta && pMeta.accent) || cfg.accent) + ' · 已缓存';
          const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
            URL.revokeObjectURL(blobUrl);
          }, fireStart);
          if (playRes === 'ended') return true;
          if (playRes === 'cancelled') return false;
          if (playRes === 'blocked') {
            notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
            return false;
          }
        }

        const cdnGeminiKey = findBestCdnGeminiKey(cleaned, cfg);
        if (cdnGeminiKey) {
          try {
            notifyStatus('🌐 正在从 GitHub Pages CDN 秒加载 Gemini 语音…');
            const cdnRec = await fetchCdnClipOnDemand(cdnGeminiKey, { autoLoadManifest: false });
            if (myId !== speakSeq) return false;
            if (cdnRec && cdnRec.buffer) {
              const pMeta = extractGeminiKeyParts(cdnGeminiKey);
              const blobUrl = URL.createObjectURL(new Blob([cdnRec.buffer], { type: cdnRec.mimeType || 'audio/wav' }));
              const label = ((pMeta && pMeta.model) || cfg.model) + ' · CDN 已缓存';
              const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
                URL.revokeObjectURL(blobUrl);
              }, fireStart);
              if (playRes === 'ended') return true;
              if (playRes === 'cancelled') return false;
              if (playRes === 'blocked') {
                notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
                return false;
              }
            }
          } catch (e) {}
        }

        // 正式音频不在缓存里时，先看兜底音频/已保存的直链：
        // 「重听」只是播一遍，不该为了听一遍再花 Token 重新合成一次。
        const cachedFb = await cacheGet(makePhraseFallbackCacheKey(cleaned));
        if (myId !== speakSeq) return false;
        if (cachedFb && cachedFb.buffer) {
          const fbBlobUrl = URL.createObjectURL(new Blob([cachedFb.buffer], { type: cachedFb.mimeType || 'audio/mpeg' }));
          const fbRes = await playRemoteAudio(fbBlobUrl, '词典/有道英音 (兜底音频 · 需要可点「重新生成语音」升级)', rate, myId, function () {
            URL.revokeObjectURL(fbBlobUrl);
          }, fireStart);
          if (fbRes === 'ended') return true;
          if (fbRes === 'cancelled') return false;
          if (fbRes === 'blocked') {
            notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
            return false;
          }
        }
        const savedFbUrl = audioUrls[cleaned];
        if (savedFbUrl) {
          const urlRes = await playRemoteAudio(savedFbUrl, '词典/有道英音 (直链兜底 · 需要可点「重新生成语音」升级)', rate, myId, null, fireStart);
          if (urlRes === 'ended') return true;
          if (urlRes === 'cancelled') return false;
        }

        let needFallback = false;
        if (!cfg.apiKey) {
          notifyStatus('⚠️ 未配置 AI Studio Key，已使用词典/有道英音兜底', true);
          needFallback = true;
        } else if (isGeminiQuotaExhaustedToday(cfg.apiKey, cfg.model)) {
          notifyStatus('📖 ' + cfg.model + ' 今日额度已满 · 使用词典/有道英音兜底（可切换 3.8 Lite 或待恢复后覆盖）');
          needFallback = true;
        } else {
          try {
            notifyStatus('✨ ' + cfg.model + ' (' + cfg.voiceName + ' · ' + accentLabel(cfg.accent) + ') 生成中…');
            const res = await synthesizeAiStudioAudio(cleaned, cfg);
            if (myId !== speakSeq) return false;
            const blobUrl = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
            const label = cfg.model + ' · ' + cfg.voiceName + ' · ' + accentLabel(cfg.accent) + (res.fromCache ? ' · 已缓存' : '');
            const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
              URL.revokeObjectURL(blobUrl);
            }, fireStart);
            if (playRes === 'ended') return true;
            if (playRes === 'cancelled') return false;
            if (playRes === 'blocked') {
              notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
              return false;
            }
          } catch (err) {
            if (myId !== speakSeq) return false;
            needFallback = true;
            if (err && err.status === 429 && isDailyQuotaError(err)) {
              markGeminiDailyQuotaExhausted(cfg.apiKey, cfg.model);
              notifyStatus('⚠️ ' + cfg.model + ' 今日额度已用尽，已自动切换词典/有道英音兜底（恢复额度后自动覆盖）', true);
            } else {
              const msg = (err && err.status === 429)
                ? '⚠️ AI Studio 触发频率限制，临时使用词典/有道英音兜底'
                : ('⚠️ AI Studio 失败 (' + (err ? err.message : '未知错误') + ')，临时使用词典/有道英音兜底');
              notifyStatus(msg, true);
            }
          }
        }

        if (needFallback) {
          const fb = await fetchAndCachePhraseFallbackAudio(cleaned);
          if (myId !== speakSeq) return false;
          if (fb && fb.buffer) {
            const blobUrl = URL.createObjectURL(new Blob([fb.buffer], { type: fb.mimeType }));
            const playRes = await playRemoteAudio(blobUrl, '词典/有道英音 (Gemini额度兜底 · 待覆盖)', rate, myId, function () {
              URL.revokeObjectURL(blobUrl);
            }, fireStart);
            if (playRes === 'ended') return true;
            if (playRes === 'cancelled') return false;
            if (playRes === 'blocked') {
              notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
              return false;
            }
          } else if (fb && fb.url) {
            const r = await playRemoteAudio(fb.url, '词典/有道英音 (Gemini额度兜底 · 待覆盖)', rate, myId, null, fireStart);
            if (r === 'ended') return true;
            if (r === 'cancelled') return false;
          }
        }
      } else if (isSingleToken) {
        const singleOutcome = await playSingleWordCachedChain(cleaned, rate, myId, fireStart);
        if (singleOutcome === 'ended') return true;
        if (singleOutcome === 'stop') return false;
      }
    }

    // Strict Gemini-first priority for >=2-word phrases even when voice mode is 'tts' or 'real'
    if (voiceMode !== 'kokoro' && isPhrase) {
      const cfg = loadAiStudioConfig();
      const bestGemini = await findBestCachedGeminiClip(cleaned, cfg);
      if (myId !== speakSeq) return false;
      if (bestGemini && bestGemini.buffer) {
        const blobUrl = URL.createObjectURL(new Blob([bestGemini.buffer], { type: bestGemini.mimeType || 'audio/wav' }));
        const label = (bestGemini.model || 'Gemini TTS') + ' · 优先使用真人连读';
        const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
          URL.revokeObjectURL(blobUrl);
        }, fireStart);
        if (playRes === 'ended') return true;
        if (playRes === 'cancelled') return false;
        if (playRes === 'blocked') {
          notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
          return false;
        }
      }
      const cdnKey = findBestCdnGeminiKey(cleaned, cfg);
      if (cdnKey) {
        try {
          const cdnRec = await fetchCdnClipOnDemand(cdnKey, { autoLoadManifest: false });
          if (myId !== speakSeq) return false;
          if (cdnRec && cdnRec.buffer) {
            const blobUrl = URL.createObjectURL(new Blob([cdnRec.buffer], { type: cdnRec.mimeType || 'audio/wav' }));
            const label = (cdnKey.split('|')[0] || 'Gemini TTS') + ' · CDN 秒播';
            const playRes = await playRemoteAudio(blobUrl, label, rate, myId, function () {
              URL.revokeObjectURL(blobUrl);
            }, fireStart);
            if (playRes === 'ended') return true;
            if (playRes === 'cancelled') return false;
            if (playRes === 'blocked') {
              notifyStatus('浏览器拦截自动播放，请点击喇叭按钮重听 (F2)', true);
              return false;
            }
          }
        } catch (e) {}
      }
    }

    if (voiceMode === 'real' && isSingleToken) {
      const preKey = makeSingleDictCacheKey(cleaned);
      const preCached = await cacheGet(preKey);
      if (myId !== speakSeq) return false;
      if (preCached && preCached.buffer) {
        const preBlobUrl = URL.createObjectURL(new Blob([preCached.buffer], { type: preCached.mimeType || 'audio/mpeg' }));
        const preRes = await playRemoteAudio(preBlobUrl, '词典真人发音 · 已缓存', rate, myId, function () {
          URL.revokeObjectURL(preBlobUrl);
        }, fireStart);
        if (preRes === 'ended') return true;
        if (preRes === 'cancelled') return false;
      }
      const cdnSingleKey = findCdnSingleKey(cleaned);
      if (cdnSingleKey) {
        try {
          const cdnRec = await fetchCdnClipOnDemand(cdnSingleKey, { autoLoadManifest: false });
          if (myId !== speakSeq) return false;
          if (cdnRec && cdnRec.buffer) {
            const cdnBlobUrl = URL.createObjectURL(new Blob([cdnRec.buffer], { type: cdnRec.mimeType || 'audio/mpeg' }));
            const cdnRes = await playRemoteAudio(cdnBlobUrl, '词典/英音发音 · CDN 已缓存', rate, myId, function () {
              URL.revokeObjectURL(cdnBlobUrl);
            }, fireStart);
            if (cdnRes === 'ended') return true;
            if (cdnRes === 'cancelled') return false;
          }
        } catch (e) {}
      }
      notifyStatus('正在加载词典真人发音…');
      const cachedDict = await fetchAndCacheDictionaryMp3(cleaned);
      if (myId !== speakSeq) return false;
      if (cachedDict && cachedDict.buffer) {
        const blobUrl = URL.createObjectURL(new Blob([cachedDict.buffer], { type: cachedDict.mimeType }));
        const label = '词典真人发音' + (cachedDict.fromCache ? ' · 已缓存' : '');
        const res = await playRemoteAudio(blobUrl, label, rate, myId, function () {
          URL.revokeObjectURL(blobUrl);
        }, fireStart);
        if (res === 'ended') return true;
        if (res === 'cancelled') return false;
      }
      const dictUrl = await fetchDictionaryAudio(cleaned);
      if (myId !== speakSeq) return false;
      if (dictUrl) {
        const res = await playRemoteAudio(dictUrl, '词典真人发音', rate, myId, null, fireStart);
        if (res === 'ended') return true;
        if (res === 'cancelled') return false;
      }
    }

    if (voiceMode === 'tts' && isSingleToken) {
      const cachedSingleOutcome = await playSingleWordCachedChain(cleaned, rate, myId, fireStart);
      if (cachedSingleOutcome === 'ended') return true;
      if (cachedSingleOutcome === 'stop') return false;
    }

    const localOk = await playLocalTts(word, rate, myId, fireStart);
    if (localOk === true) return true;
    if (localOk === null || myId !== speakSeq) return false;

    const youdaoTypes = [2, 1];
    for (let i = 0; i < youdaoTypes.length; i++) {
      const t = youdaoTypes[i];
      const label = t === 2 ? '有道英音' : '有道美音';
      const r = await playRemoteAudio(youdaoUrl(cleaned, t), label, rate, myId, null, fireStart);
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
        const r = await playRemoteAudio(youdaoUrl(tokens[i], 2), '逐词英音', rate, myId, null, fireStart);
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
    defaultAiStudioConfig: defaultAiStudioConfig,
    loadAiStudioConfig: loadAiStudioConfig,
    saveAiStudioConfig: saveAiStudioConfig,
    defaultKokoroConfig: defaultKokoroConfig,
    loadKokoroConfig: loadKokoroConfig,
    saveKokoroConfig: saveKokoroConfig,
    makeKokoroCacheKey: makeKokoroCacheKey,
    prepareKokoroText: prepareKokoroText,
    validateKokoroPcm16: validateKokoroPcm16,
    float32ToPcm16Bytes: float32ToPcm16Bytes,
    clearKokoroCache: clearKokoroCache,
    ensureKokoroReady: ensureKokoroReady,
    ensureKokoroPool: ensureKokoroPool,
    resetKokoroPool: resetKokoroPool,
    getKokoroRuntimeInfo: getKokoroRuntimeInfo,
    ensurePersistentStorage: ensurePersistentStorage,
    getStoragePersistenceInfo: getStoragePersistenceInfo,
    getStorageHealth: getStorageHealth,
    probeStorageRoundTrip: probeStorageRoundTrip,
    describeStorageError: describeStorageError,
    synthesizeKokoroAudio: synthesizeKokoroAudio,
    makeCacheKey: makeCacheKey,
    makeSingleDictCacheKey: makeSingleDictCacheKey,
    makePhraseFallbackCacheKey: makePhraseFallbackCacheKey,
    hasPhraseFallbackUrl: hasPhraseFallbackUrl,
    markGeminiDailyQuotaExhausted: markGeminiDailyQuotaExhausted,
    clearGeminiDailyQuotaMark: clearGeminiDailyQuotaMark,
    isGeminiQuotaExhaustedToday: isGeminiQuotaExhaustedToday,
    isMultiWordPhrase: isMultiWordPhrase,
    fetchAndCacheDictionaryMp3: fetchAndCacheDictionaryMp3,
    fetchAndCacheYoudaoUkMp3: fetchAndCacheYoudaoUkMp3,
    fetchAndCacheSingleWordAudio: fetchAndCacheSingleWordAudio,
    fetchAndCachePhraseFallbackAudio: fetchAndCachePhraseFallbackAudio,
    regenerateAudio: regenerateAudio,
    classifyTtsError: classifyTtsError,
    nextRetryDelayMs: nextRetryDelayMs,
    notifyStatus: notifyStatus,
    buildGeminiTtsPrompt: buildGeminiTtsPrompt,
    buildGeminiBatchPrompt: buildGeminiBatchPrompt,
    buildTtsRequest: buildTtsRequest,
    resolveTtsProvider: resolveTtsProvider,
    inferTtsProvider: inferTtsProvider,
    keyProviderMismatch: keyProviderMismatch,
    parseWavPcm: parseWavPcm,
    pcmToWavBuffer: pcmToWavBuffer,
    trimPcmSilence: trimPcmSilence,
    splitBatchPcm: splitBatchPcm,
    toPlayableAudio: toPlayableAudio,
    synthesizeAiStudioAudio: synthesizeAiStudioAudio,
    synthesizeAiStudioBatch: synthesizeAiStudioBatch,
    getCachedKeysSet: getCachedKeysSet,
    getAllCachedRecords: getAllCachedRecords,
    getCachedRecordsByKeys: getCachedRecordsByKeys,
    putCachedRecordsBatch: putCachedRecordsBatch,
    getCachedClipCount: getCachedClipCount,
    clearAudioCache: clearAudioCache,
    bytesToBase64: bytesToBase64,
    resampleInt16: resampleInt16,
    encodeImaAdpcm: encodeImaAdpcm,
    decodeImaAdpcm: decodeImaAdpcm,
    encodeClipForCloud: encodeClipForCloud,
    decodeClipFromCloud: decodeClipFromCloud,
    packClipsToBuffer: packClipsToBuffer,
    unpackClipsFromBuffer: unpackClipsFromBuffer,
    exportAudioCachePack: exportAudioCachePack,
    importAudioCachePack: importAudioCachePack,
    parseGeminiModelPriority: parseGeminiModelPriority,
    loadCdnAudioManifest: loadCdnAudioManifest,
    getCdnManifestStats: getCdnManifestStats,
    syncAudioFromCdn: syncAudioFromCdn,
    fetchCdnClipOnDemand: fetchCdnClipOnDemand,
    findBestCachedGeminiClip: findBestCachedGeminiClip,
    findCdnSingleKey: findCdnSingleKey,
    startCorpusInit: startCorpusInit,
    pauseCorpusInit: pauseCorpusInit,
    getCorpusInitState: getCorpusInitState,
    onCorpusInitProgress: onCorpusInitProgress
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.AudioEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
