(function (root) {
  'use strict';

  const STORE_KEY = 'ielts_fsrs_store_v1';
  const SESSION_KEY = 'ielts_fsrs_session_v1';
  const GH_CFG_KEY = 'ielts_fsrs_gh_cfg_v1';
  const DEVICE_ID_KEY = 'ielts_fsrs_device_id_v1';
  const GIST_FILENAME = 'ielts-fsrs-progress.json';
  const GIST_DESCRIPTION = 'IELTS Listening FSRS Progress (Thoughts Memo)';
  const AUDIO_INDEX_FILE = 'ielts-fsrs-audio-index.json';
  const AUDIO_GIST_DESC = 'IELTS Listening FSRS Audio Shards';
  const MAX_SHARD_CLIPS = 50;
  const MAX_SHARD_CHARS = 600000;
  const MAX_SHARDS_PER_GIST = 6;

  function getDeviceId() {
    try {
      if (typeof localStorage !== 'undefined') {
        let id = localStorage.getItem(DEVICE_ID_KEY);
        if (!id) {
          id = 'dev_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
          localStorage.setItem(DEVICE_ID_KEY, id);
        }
        return id;
      }
    } catch (e) {}
    return 'dev_default';
  }

  function defaultSettings() {
    return {
      dailyNewQuota: 100,
      requestRetention: 0.92,
      priorityMode: 'ch5_ch3', // 'ch5_ch3' | 'all' | 'custom'
      customChapters: [],
      audioRate: 1.25,
      audioVoice: 'tts',
      updatedAt: 0
    };
  }

  function createEmptyStore() {
    return {
      version: 1,
      updatedAt: 0,
      cards: {},
      dailyLogs: {},
      sessions: [],
      audioCloud: { gistIds: [] },
      settings: defaultSettings()
    };
  }

  function normalizeStore(raw) {
    const base = createEmptyStore();
    if (!raw || typeof raw !== 'object') return base;
    base.version = 1;
    base.updatedAt = Number(raw.updatedAt) || 0;
    base.cards = (raw.cards && typeof raw.cards === 'object') ? raw.cards : {};
    base.dailyLogs = (raw.dailyLogs && typeof raw.dailyLogs === 'object') ? raw.dailyLogs : {};
    base.sessions = Array.isArray(raw.sessions) ? raw.sessions : [];
    const rawGistIds = raw.audioCloud && Array.isArray(raw.audioCloud.gistIds) ? raw.audioCloud.gistIds : [];
    base.audioCloud = {
      gistIds: Array.from(new Set(rawGistIds.filter(Boolean)))
    };
    base.settings = Object.assign(defaultSettings(), raw.settings || {});
    return base;
  }

  function loadLocalStore() {
    try {
      if (typeof localStorage === 'undefined') return createEmptyStore();
      const s = localStorage.getItem(STORE_KEY);
      if (!s) return createEmptyStore();
      return normalizeStore(JSON.parse(s));
    } catch (e) {
      return createEmptyStore();
    }
  }

  function saveLocalStore(store) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORE_KEY, JSON.stringify(store));
      }
    } catch (e) {}
    return store;
  }

  function loadSessionCache() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function saveSessionCache(snap) {
    try {
      if (typeof localStorage !== 'undefined') {
        if (!snap) {
          localStorage.removeItem(SESSION_KEY);
        } else {
          localStorage.setItem(SESSION_KEY, JSON.stringify(snap));
        }
      }
    } catch (e) {}
    return snap;
  }

  function clearSessionCache() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch (e) {}
  }

  function loadGhConfig() {
    try {
      if (typeof localStorage === 'undefined') return { token: '', gistId: '', autoSync: true, syncAudio: true, lastSyncAt: 0, username: '' };
      const raw = JSON.parse(localStorage.getItem(GH_CFG_KEY) || '{}');
      return {
        token: raw.token || '',
        gistId: raw.gistId || '',
        autoSync: raw.autoSync !== false,
        syncAudio: raw.syncAudio !== false,
        lastSyncAt: Number(raw.lastSyncAt) || 0,
        username: raw.username || ''
      };
    } catch (e) {
      return { token: '', gistId: '', autoSync: true, syncAudio: true, lastSyncAt: 0, username: '' };
    }
  }

  function saveGhConfig(cfg) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GH_CFG_KEY, JSON.stringify(cfg));
      }
    } catch (e) {}
    return cfg;
  }

  function mergeCards(cardA, cardB) {
    if (!cardA) return Object.assign({}, cardB);
    if (!cardB) return Object.assign({}, cardA);
    const lastA = Number(cardA.last) || 0;
    const lastB = Number(cardB.last) || 0;
    const primary = (lastB > lastA || (lastB === lastA && (cardB.reps || 0) > (cardA.reps || 0)))
      ? Object.assign({}, cardB)
      : Object.assign({}, cardA);

    const noteTimeA = Number(cardA.noteUpdatedAt) || (cardA.note ? lastA : 0);
    const noteTimeB = Number(cardB.noteUpdatedAt) || (cardB.note ? lastB : 0);
    if (cardB.note && (!cardA.note || noteTimeB > noteTimeA)) {
      primary.note = cardB.note;
      primary.noteUpdatedAt = noteTimeB;
    } else if (cardA.note && (!cardB.note || noteTimeA >= noteTimeB)) {
      primary.note = cardA.note;
      primary.noteUpdatedAt = noteTimeA;
    }

    const tagSet = new Set([...(cardA.errTags || []), ...(cardB.errTags || [])]);
    primary.errTags = Array.from(tagSet);
    primary.lapses = Math.max(Number(cardA.lapses) || 0, Number(cardB.lapses) || 0);
    primary.replaysTotal = Math.max(Number(cardA.replaysTotal) || 0, Number(cardB.replaysTotal) || 0);
    if (!(typeof primary.fam === 'number' && primary.fam > 0)) {
      const otherFam = (typeof cardB.fam === 'number' && cardB.fam > 0) ? cardB.fam : cardA.fam;
      if (typeof otherFam === 'number' && otherFam > 0) primary.fam = otherFam;
    }
    if (!(Number(primary.avgMs) > 0)) {
      const otherAvg = Number(cardB.avgMs) > 0 ? Number(cardB.avgMs) : Number(cardA.avgMs);
      if (otherAvg > 0) primary.avgMs = otherAvg;
    }
    primary.streak = Number(primary.streak) || 0;
    const histMap = new Map();
    [...(cardA.hist || []), ...(cardB.hist || [])].forEach(function (h) {
      if (h && h.t) histMap.set(h.t, h);
    });
    primary.hist = Array.from(histMap.values())
      .sort(function (x, y) { return (x.t || 0) - (y.t || 0); })
      .slice(-5);
    if (!primary.ch) primary.ch = cardA.ch || cardB.ch || '';
    return primary;
  }

  function mergeDailyLogs(logsA, logsB) {
    const out = {};
    const dates = new Set([...Object.keys(logsA || {}), ...Object.keys(logsB || {})]);
    dates.forEach(function (d) {
      const a = logsA[d] || {};
      const b = logsB[d] || {};
      const devA = (a.devices && typeof a.devices === 'object') ? a.devices : null;
      const devB = (b.devices && typeof b.devices === 'object') ? b.devices : null;
      if (devA || devB) {
        const devices = {};
        const devIds = new Set([...Object.keys(devA || {}), ...Object.keys(devB || {})]);
        let reviewed = 0, correct = 0, newLearned = 0;
        devIds.forEach(function (id) {
          const da = (devA && devA[id]) || {};
          const db = (devB && devB[id]) || {};
          const mergedDev = {
            reviewed: Math.max(Number(da.reviewed) || 0, Number(db.reviewed) || 0),
            correct: Math.max(Number(da.correct) || 0, Number(db.correct) || 0),
            newLearned: Math.max(Number(da.newLearned) || 0, Number(db.newLearned) || 0)
          };
          devices[id] = mergedDev;
          reviewed += mergedDev.reviewed;
          correct += mergedDev.correct;
          newLearned += mergedDev.newLearned;
        });
        out[d] = { reviewed: reviewed, correct: correct, newLearned: newLearned, devices: devices };
      } else {
        out[d] = {
          reviewed: Math.max(Number(a.reviewed) || 0, Number(b.reviewed) || 0),
          correct: Math.max(Number(a.correct) || 0, Number(b.correct) || 0),
          newLearned: Math.max(Number(a.newLearned) || 0, Number(b.newLearned) || 0)
        };
      }
    });
    return out;
  }

  function mergeSessions(sessA, sessB) {
    const map = new Map();
    const all = [...(sessA || []), ...(sessB || [])];
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if (!s) continue;
      const id = s.id || (String(s.date || '') + '|' + String(s.chap || ''));
      if (!map.has(id)) map.set(id, s);
    }
    return Array.from(map.values())
      .sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); })
      .slice(-200);
  }

  function mergeProgress(localRaw, remoteRaw) {
    const a = normalizeStore(localRaw);
    const b = normalizeStore(remoteRaw);
    const mergedCards = {};
    const keys = new Set([...Object.keys(a.cards), ...Object.keys(b.cards)]);
    keys.forEach(function (k) {
      mergedCards[k] = mergeCards(a.cards[k], b.cards[k]);
    });

    const settings = (b.settings.updatedAt || 0) > (a.settings.updatedAt || 0)
      ? Object.assign(defaultSettings(), b.settings)
      : Object.assign(defaultSettings(), a.settings);

    const mergedAudioIds = Array.from(new Set([
      ...((a.audioCloud && a.audioCloud.gistIds) || []),
      ...((b.audioCloud && b.audioCloud.gistIds) || [])
    ].filter(Boolean)));

    return {
      version: 1,
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0, Date.now()),
      cards: mergedCards,
      dailyLogs: mergeDailyLogs(a.dailyLogs, b.dailyLogs),
      sessions: mergeSessions(a.sessions, b.sessions),
      audioCloud: { gistIds: mergedAudioIds },
      settings: settings
    };
  }

  function ghHeaders(token) {
    return {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    };
  }

  async function apiJson(url, options, fetchImpl) {
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('Fetch API 不可用');
    const res = await f(url, options);
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const errData = await res.json();
        if (errData && errData.message) msg += ': ' + errData.message;
      } catch (e) {}
      throw new Error(msg);
    }
    return res.json();
  }

  async function verifyTokenAndDiscoverGist(token, fetchImpl) {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) throw new Error('请输入 GitHub Token');
    const user = await apiJson('https://api.github.com/user', {
      method: 'GET',
      headers: ghHeaders(cleanToken)
    }, fetchImpl);
    const gists = await apiJson('https://api.github.com/gists?per_page=100', {
      method: 'GET',
      headers: ghHeaders(cleanToken),
      cache: 'no-store'
    }, fetchImpl);
    const found = Array.isArray(gists)
      ? gists.find(function (g) { return g.files && g.files[GIST_FILENAME]; })
      : null;
    return {
      username: user.login || '',
      gistId: found ? found.id : ''
    };
  }

  async function fetchGistStore(token, gistId, fetchImpl) {
    const data = await apiJson('https://api.github.com/gists/' + encodeURIComponent(gistId), {
      method: 'GET',
      headers: ghHeaders(token),
      cache: 'no-store'
    }, fetchImpl);
    const file = data && data.files && data.files[GIST_FILENAME];
    if (!file || !file.content) return createEmptyStore();
    return normalizeStore(JSON.parse(file.content));
  }

  async function writeGistStore(token, gistId, store, fetchImpl) {
    const files = {};
    files[GIST_FILENAME] = { content: JSON.stringify(store) };
    if (gistId) {
      return apiJson('https://api.github.com/gists/' + encodeURIComponent(gistId), {
        method: 'PATCH',
        headers: ghHeaders(token),
        body: JSON.stringify({ description: GIST_DESCRIPTION, files: files })
      }, fetchImpl);
    }
    return apiJson('https://api.github.com/gists', {
      method: 'POST',
      headers: ghHeaders(token),
      body: JSON.stringify({ description: GIST_DESCRIPTION, public: false, files: files })
    }, fetchImpl);
  }

  async function connectOrInitGist(token, localStore, fetchImpl) {
    const cleanToken = String(token || '').trim();
    const info = await verifyTokenAndDiscoverGist(cleanToken, fetchImpl);
    if (info.gistId) {
      const remoteStore = await fetchGistStore(cleanToken, info.gistId, fetchImpl);
      const merged = mergeProgress(localStore, remoteStore);
      await writeGistStore(cleanToken, info.gistId, merged, fetchImpl);
      return {
        action: 'merged',
        gistId: info.gistId,
        username: info.username,
        store: merged
      };
    }
    const created = await writeGistStore(cleanToken, '', normalizeStore(localStore), fetchImpl);
    return {
      action: 'created',
      gistId: created.id,
      username: info.username,
      store: normalizeStore(localStore)
    };
  }

  async function syncWithGist(cfg, localStore, mode, fetchImpl) {
    if (!cfg || !cfg.token) throw new Error('尚未配置 GitHub Token');
    if (!cfg.gistId) {
      return connectOrInitGist(cfg.token, localStore, fetchImpl);
    }
    const remoteStore = await fetchGistStore(cfg.token, cfg.gistId, fetchImpl);
    const merged = mergeProgress(localStore, remoteStore);
    if (mode !== 'pullOnly' || Object.keys(localStore.cards || {}).length > 0) {
      await writeGistStore(cfg.token, cfg.gistId, merged, fetchImpl);
    }
    return {
      action: 'synced',
      gistId: cfg.gistId,
      username: cfg.username || '',
      store: merged
    };
  }

  async function readGistFileContent(fileObj, fetchImpl) {
    if (!fileObj) return '';
    if (!fileObj.truncated && typeof fileObj.content === 'string') {
      return fileObj.content;
    }
    if (fileObj.raw_url) {
      const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
      if (!f) throw new Error('Fetch API 不可用');
      const res = await f(fileObj.raw_url);
      if (!res.ok) throw new Error('拉取大文件失败 HTTP ' + res.status);
      return res.text();
    }
    return fileObj.content || '';
  }

  function nextShardName(existingShardsMap) {
    let idx = 1;
    while (true) {
      const name = 'shard-' + String(idx).padStart(2, '0') + '.json';
      if (!existingShardsMap[name]) return name;
      idx++;
    }
  }

  async function syncAudioWithGist(ghCfg, localStore, audioEngine, opts) {
    if (!ghCfg || !ghCfg.token) throw new Error('尚未配置 GitHub Token');
    if (!audioEngine) throw new Error('AudioEngine 不可用');
    const o = opts || {};
    const fetchImpl = o.fetchImpl;
    const onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    const token = String(ghCfg.token).trim();
    const store = normalizeStore(localStore);

    onProgress('检索云端音频分片仓库…');
    const discoveredIds = new Set((store.audioCloud && store.audioCloud.gistIds) || []);
    const gists = await apiJson('https://api.github.com/gists?per_page=100', {
      method: 'GET',
      headers: ghHeaders(token),
      cache: 'no-store'
    }, fetchImpl);
    if (Array.isArray(gists)) {
      gists.forEach(function (g) {
        if (g && g.id && g.files && g.files[AUDIO_INDEX_FILE]) {
          discoveredIds.add(g.id);
        }
      });
    }

    const localKeys = await audioEngine.getCachedKeysSet();
    const remoteKeys = new Set();
    const gistStates = [];
    let downloaded = 0;

    const idList = Array.from(discoveredIds);
    for (let i = 0; i < idList.length; i++) {
      const gid = idList[i];
      let gistData = null;
      try {
        gistData = await apiJson('https://api.github.com/gists/' + encodeURIComponent(gid), {
          method: 'GET',
          headers: ghHeaders(token),
          cache: 'no-store'
        }, fetchImpl);
      } catch (e) {
        continue;
      }

      const files = (gistData && gistData.files) || {};
      let shardsMap = {};
      if (files[AUDIO_INDEX_FILE]) {
        try {
          const idxRaw = await readGistFileContent(files[AUDIO_INDEX_FILE], fetchImpl);
          const parsedIdx = JSON.parse(idxRaw || '{}');
          if (parsedIdx && parsedIdx.shards && typeof parsedIdx.shards === 'object') {
            shardsMap = parsedIdx.shards;
          }
        } catch (e) {}
      }

      const shardNames = Object.keys(shardsMap);
      const neededShards = [];
      for (let s = 0; s < shardNames.length; s++) {
        const sName = shardNames[s];
        const keysInShard = Array.isArray(shardsMap[sName]) ? shardsMap[sName] : [];
        let missingAny = false;
        for (let kIdx = 0; kIdx < keysInShard.length; kIdx++) {
          const rk = keysInShard[kIdx];
          remoteKeys.add(rk);
          if (!localKeys.has(rk)) missingAny = true;
        }
        if (missingAny && files[sName]) {
          neededShards.push(sName);
        }
      }

      if (neededShards.length) {
        const decodedBatch = [];
        for (let n = 0; n < neededShards.length; n++) {
          const sName = neededShards[n];
          onProgress('正在拉取云端语音分片 ' + sName + '…');
          const rawShard = await readGistFileContent(files[sName], fetchImpl);
          const arr = JSON.parse(rawShard || '[]');
          if (!Array.isArray(arr)) continue;
          for (let j = 0; j < arr.length; j++) {
            const wire = arr[j];
            if (!wire || !wire.k) continue;
            remoteKeys.add(wire.k);
            if (!localKeys.has(wire.k)) {
              decodedBatch.push(audioEngine.decodeClipFromCloud(wire));
              localKeys.add(wire.k);
              downloaded++;
            }
          }
        }
        if (decodedBatch.length) {
          await audioEngine.putCachedRecordsBatch(decodedBatch);
        }
      }

      gistStates.push({
        id: gid,
        shards: shardsMap,
        shardCount: shardNames.length
      });
    }

    // Upload local clips that are not yet in any cloud shard (skip temporary fallback| clips until Gemini overwrites)
    const localRecords = await audioEngine.getAllCachedRecords();
    const toUpload = localRecords.filter(function (r) {
      return r && r.key && r.buffer && r.key.indexOf('fallback|') !== 0 && !remoteKeys.has(r.key);
    });

    let uploaded = 0;
    if (toUpload.length) {
      onProgress('正在压缩 ' + toUpload.length + ' 条新语音准备上传…');
      const encodedItems = [];
      for (let i = 0; i < toUpload.length; i++) {
        encodedItems.push(audioEngine.encodeClipForCloud(toUpload[i]));
      }

      // Pack encoded clips into shards bounded by MAX_SHARD_CLIPS and MAX_SHARD_CHARS
      const pendingShards = [];
      let curItems = [];
      let curChars = 2;
      for (let i = 0; i < encodedItems.length; i++) {
        const item = encodedItems[i];
        const itemStrLen = JSON.stringify(item).length + 1;
        if (curItems.length > 0 && (curItems.length >= MAX_SHARD_CLIPS || curChars + itemStrLen > MAX_SHARD_CHARS)) {
          pendingShards.push(curItems);
          curItems = [];
          curChars = 2;
        }
        curItems.push(item);
        curChars += itemStrLen;
      }
      if (curItems.length) pendingShards.push(curItems);

      let activeGist = gistStates.find(function (g) { return g.shardCount < MAX_SHARDS_PER_GIST; }) || null;
      let shardIdx = 0;
      while (shardIdx < pendingShards.length) {
        const filesPayload = {};
        const shardsMap = activeGist ? Object.assign({}, activeGist.shards) : {};
        const capacity = activeGist ? (MAX_SHARDS_PER_GIST - activeGist.shardCount) : MAX_SHARDS_PER_GIST;
        let taken = 0;

        while (shardIdx < pendingShards.length && taken < capacity) {
          const items = pendingShards[shardIdx++];
          const sName = nextShardName(shardsMap);
          const keys = items.map(function (x) { return x.k; });
          shardsMap[sName] = keys;
          filesPayload[sName] = { content: JSON.stringify(items) };
          keys.forEach(function (k) { remoteKeys.add(k); });
          uploaded += items.length;
          taken++;
        }

        filesPayload[AUDIO_INDEX_FILE] = { content: JSON.stringify({ version: 1, shards: shardsMap }) };

        if (activeGist) {
          onProgress('正在增量上传语音分片到 Gist (' + uploaded + '/' + toUpload.length + ')…');
          await apiJson('https://api.github.com/gists/' + encodeURIComponent(activeGist.id), {
            method: 'PATCH',
            headers: ghHeaders(token),
            body: JSON.stringify({ description: AUDIO_GIST_DESC, files: filesPayload })
          }, fetchImpl);
          activeGist.shards = shardsMap;
          activeGist.shardCount = Object.keys(shardsMap).length;
          if (activeGist.shardCount >= MAX_SHARDS_PER_GIST) activeGist = null;
        } else {
          onProgress('正在创建新语音分片 Gist (' + uploaded + '/' + toUpload.length + ')…');
          const created = await apiJson('https://api.github.com/gists', {
            method: 'POST',
            headers: ghHeaders(token),
            body: JSON.stringify({ description: AUDIO_GIST_DESC, public: false, files: filesPayload })
          }, fetchImpl);
          if (created && created.id) {
            discoveredIds.add(created.id);
            const newState = { id: created.id, shards: shardsMap, shardCount: Object.keys(shardsMap).length };
            gistStates.push(newState);
            activeGist = newState.shardCount < MAX_SHARDS_PER_GIST ? newState : null;
          }
        }
      }
    }

    store.audioCloud = { gistIds: Array.from(discoveredIds) };
    return {
      uploaded: uploaded,
      downloaded: downloaded,
      totalCloudClips: remoteKeys.size,
      gistIds: store.audioCloud.gistIds,
      store: store
    };
  }

  // Import from legacy wanglu-dictation-app (wl3_srs, wl3_wb, wl3_hist)
  function importLegacyWangluData(rawLegacy, currentStore) {
    const FSRS = root.FSRS || require('./fsrs.js');
    const store = normalizeStore(currentStore);
    const srsMap = (rawLegacy && rawLegacy.wl3_srs) || {};
    const wbMap = (rawLegacy && rawLegacy.wl3_wb) || {};
    const histMap = (rawLegacy && rawLegacy.wl3_hist) || {};
    const stageDays = [1, 2, 4, 7, 15, 30];
    let importedCards = 0;

    Object.keys(srsMap).forEach(function (chap) {
      const chapWords = srsMap[chap] || {};
      Object.keys(chapWords).forEach(function (wk) {
        const rec = chapWords[wk];
        if (!rec) return;
        const key = FSRS.wordKey(wk);
        const stage = Number(rec.stage) || 0;
        const estStability = rec.mastered ? 60 : (stage > 0 ? (stageDays[Math.min(stage, stageDays.length) - 1] || 1) : 0.4);
        const importedCard = {
          w: wk,
          ch: chap,
          st: rec.mastered ? 4 : (stage > 0 ? 2 : 3),
          d: clampD(5.2 - stage * 0.4 + (rec.lapses || 0) * 0.6),
          s: estStability,
          due: rec.dueAt || (rec.lastAt || Date.now()),
          last: rec.lastAt || Date.now(),
          reps: rec.reps || 1,
          lapses: rec.lapses || 0,
          lastTyped: '',
          errTags: (rec.lapses || 0) > 0 ? ['历史错词'] : [],
          note: '',
          noteUpdatedAt: 0
        };
        store.cards[key] = mergeCards(store.cards[key], importedCard);
        importedCards++;
      });
    });

    Object.keys(wbMap).forEach(function (wk) {
      const w = wbMap[wk];
      if (!w) return;
      const key = FSRS.wordKey(w.word || wk);
      const existing = store.cards[key] || FSRS.createCard({ w: w.word || wk }, w.chap || '');
      existing.lapses = Math.max(existing.lapses || 0, Number(w.n) || 1);
      if (!existing.st) {
        existing.st = 3;
        existing.s = 0.4;
        existing.d = 6.5;
        existing.due = Date.now();
        existing.last = Date.now();
      }
      if (!existing.errTags.includes('历史错词')) existing.errTags.push('历史错词');
      store.cards[key] = existing;
      importedCards++;
    });

    const importedSessions = [];
    Object.keys(histMap).forEach(function (chap) {
      const arr = histMap[chap] || [];
      arr.forEach(function (s) {
        importedSessions.push({
          id: (s.date || '') + '|' + chap,
          chap: chap,
          pct: s.pct,
          correct: s.correct,
          total: s.total,
          mode: s.mode || 'legacy',
          date: s.date
        });
      });
    });
    store.sessions = mergeSessions(store.sessions, importedSessions);
    store.updatedAt = Date.now();
    return { store: store, importedCards: importedCards, importedSessions: importedSessions.length };
  }

  function clampD(v) {
    return Math.max(1, Math.min(10, Number(v.toFixed(2))));
  }

  const api = {
    STORE_KEY: STORE_KEY,
    SESSION_KEY: SESSION_KEY,
    GH_CFG_KEY: GH_CFG_KEY,
    GIST_FILENAME: GIST_FILENAME,
    AUDIO_INDEX_FILE: AUDIO_INDEX_FILE,
    getDeviceId: getDeviceId,
    defaultSettings: defaultSettings,
    createEmptyStore: createEmptyStore,
    normalizeStore: normalizeStore,
    loadLocalStore: loadLocalStore,
    saveLocalStore: saveLocalStore,
    loadSessionCache: loadSessionCache,
    saveSessionCache: saveSessionCache,
    clearSessionCache: clearSessionCache,
    loadGhConfig: loadGhConfig,
    saveGhConfig: saveGhConfig,
    mergeCards: mergeCards,
    mergeDailyLogs: mergeDailyLogs,
    mergeSessions: mergeSessions,
    mergeProgress: mergeProgress,
    verifyTokenAndDiscoverGist: verifyTokenAndDiscoverGist,
    connectOrInitGist: connectOrInitGist,
    syncWithGist: syncWithGist,
    syncAudioWithGist: syncAudioWithGist,
    importLegacyWangluData: importLegacyWangluData
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SyncManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
