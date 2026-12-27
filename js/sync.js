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
  const AUDIO_CLOUD_META_KEY = 'ielts_fsrs_audio_cloud_meta_v1';
  const MAX_SHARD_CLIPS = 120;
  const MAX_SHARD_CHARS = 900000;
  const MAX_SHARDS_PER_GIST = 10;
  const INDEX_CONCURRENCY = 10;
  const DOWNLOAD_CONCURRENCY = 12;
  const UPLOAD_CONCURRENCY = 3;
  let audioCloudMetaMem = {};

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
      priorityMode: 'core3', // 'core3' | 'ch5' | 'ch3' | 'ch4' | 'ch8' | 'all' | 'custom'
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
    if (base.settings.priorityMode === 'ch5_ch3') {
      base.settings.priorityMode = 'core3';
    }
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
      if (typeof localStorage === 'undefined') return { token: '', gistId: '', autoSync: true, syncAudio: true, syncAudioCurrentOnly: true, lastSyncAt: 0, username: '' };
      const raw = JSON.parse(localStorage.getItem(GH_CFG_KEY) || '{}');
      return {
        token: raw.token || '',
        gistId: raw.gistId || '',
        autoSync: raw.autoSync !== false,
        syncAudio: raw.syncAudio !== false,
        syncAudioCurrentOnly: raw.syncAudioCurrentOnly !== false,
        lastSyncAt: Number(raw.lastSyncAt) || 0,
        username: raw.username || ''
      };
    } catch (e) {
      return { token: '', gistId: '', autoSync: true, syncAudio: true, syncAudioCurrentOnly: true, lastSyncAt: 0, username: '' };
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

  async function connectOrInitGist(token, localStore, fetchImpl, opts) {
    const cleanToken = String(token || '').trim();
    const transform = opts && typeof opts.transformStore === 'function' ? opts.transformStore : null;
    const info = await verifyTokenAndDiscoverGist(cleanToken, fetchImpl);
    if (info.gistId) {
      const remoteStore = await fetchGistStore(cleanToken, info.gistId, fetchImpl);
      let merged = mergeProgress(localStore, remoteStore);
      if (transform) merged = normalizeStore(transform(merged));
      await writeGistStore(cleanToken, info.gistId, merged, fetchImpl);
      return {
        action: 'merged',
        gistId: info.gistId,
        username: info.username,
        store: merged
      };
    }
    let initial = normalizeStore(localStore);
    if (transform) initial = normalizeStore(transform(initial));
    const created = await writeGistStore(cleanToken, '', initial, fetchImpl);
    return {
      action: 'created',
      gistId: created.id,
      username: info.username,
      store: initial
    };
  }

  async function syncWithGist(cfg, localStore, mode, fetchImpl, opts) {
    if (!cfg || !cfg.token) throw new Error('尚未配置 GitHub Token');
    if (!cfg.gistId) {
      return connectOrInitGist(cfg.token, localStore, fetchImpl, opts);
    }
    const transform = opts && typeof opts.transformStore === 'function' ? opts.transformStore : null;
    const remoteStore = await fetchGistStore(cfg.token, cfg.gistId, fetchImpl);
    let merged = mergeProgress(localStore, remoteStore);
    if (transform) merged = normalizeStore(transform(merged));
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

  function loadAudioCloudMeta() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(AUDIO_CLOUD_META_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            audioCloudMetaMem = parsed;
            return parsed;
          }
        }
      }
    } catch (e) {}
    return audioCloudMetaMem && typeof audioCloudMetaMem === 'object' ? audioCloudMetaMem : {};
  }

  function saveAudioCloudMeta(meta) {
    audioCloudMetaMem = meta && typeof meta === 'object' ? meta : {};
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AUDIO_CLOUD_META_KEY, JSON.stringify(audioCloudMetaMem));
      }
    } catch (e) {}
    return audioCloudMetaMem;
  }

  function clearAudioCloudMeta() {
    audioCloudMetaMem = {};
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(AUDIO_CLOUD_META_KEY);
      }
    } catch (e) {}
  }

  async function runPool(items, concurrency, workerFn) {
    if (!items || !items.length) return [];
    const n = Math.max(1, Math.min(concurrency || 1, items.length));
    const results = new Array(items.length);
    let cursor = 0;
    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) break;
        results[idx] = await workerFn(items[idx], idx);
      }
    }
    const workers = [];
    for (let i = 0; i < n; i++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  async function apiJsonWithRetry(url, options, fetchImpl, maxRetries) {
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('Fetch API 不可用');
    const retries = typeof maxRetries === 'number' ? maxRetries : 3;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const res = await f(url, options);
      if (res.ok) return res.json();
      let msg = 'HTTP ' + res.status;
      try {
        const errData = await res.json();
        if (errData && errData.message) msg += ': ' + errData.message;
      } catch (e) {}
      const retryAfterRaw = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
      const isRetryable = res.status === 429 || (res.status === 403 && (Boolean(retryAfterRaw) || /rate\s*limit|secondary|abuse|retry/i.test(msg)));
      if (!isRetryable || attempt >= retries) {
        throw new Error(msg);
      }
      const retryAfterSec = retryAfterRaw ? parseFloat(retryAfterRaw) : NaN;
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(20000, Math.ceil(retryAfterSec * 1000))
        : Math.min(15000, 1000 * Math.pow(2, attempt));
      await new Promise(function (resolve) { setTimeout(resolve, waitMs); });
    }
  }

  async function listUserGists(token, fetchImpl) {
    const all = [];
    const maxPages = 5;
    for (let page = 1; page <= maxPages; page++) {
      const url = page === 1
        ? 'https://api.github.com/gists?per_page=100'
        : ('https://api.github.com/gists?per_page=100&page=' + page);
      const batch = await apiJsonWithRetry(url, {
        method: 'GET',
        headers: ghHeaders(token),
        cache: 'no-store'
      }, fetchImpl);
      if (!Array.isArray(batch) || !batch.length) break;
      for (let i = 0; i < batch.length; i++) all.push(batch[i]);
      if (batch.length < 100) break;
    }
    return all;
  }

  async function fetchRawText(rawUrl, fetchImpl) {
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('Fetch API 不可用');
    const res = await f(rawUrl);
    if (!res.ok) throw new Error('拉取大文件失败 HTTP ' + res.status);
    return res.text();
  }

  async function syncAudioWithGist(ghCfg, localStore, audioEngine, opts) {
    if (!ghCfg || !ghCfg.token) throw new Error('尚未配置 GitHub Token');
    if (!audioEngine) throw new Error('AudioEngine 不可用');
    const o = opts || {};
    const fetchImpl = o.fetchImpl;
    const onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    const keyFilter = typeof o.keyFilter === 'function' ? o.keyFilter : null;
    const priorityKeys = (o.priorityKeys && typeof o.priorityKeys.has === 'function') ? o.priorityKeys : null;
    const onShardDownloaded = typeof o.onShardDownloaded === 'function' ? o.onShardDownloaded : null;
    const token = String(ghCfg.token).trim();
    const store = normalizeStore(localStore);

    onProgress('并行检索云端索引与本地缓存…');
    const discoveredIds = new Set((store.audioCloud && store.audioCloud.gistIds) || []);
    const pair = await Promise.all([
      listUserGists(token, fetchImpl),
      audioEngine.getCachedKeysSet()
    ]);
    const gists = pair[0];
    const localKeys = pair[1];

    const listById = {};
    if (Array.isArray(gists)) {
      gists.forEach(function (g) {
        if (g && g.id && g.files && g.files[AUDIO_INDEX_FILE]) {
          discoveredIds.add(g.id);
          listById[g.id] = {
            updatedAt: g.updated_at || '',
            files: g.files || {}
          };
        }
      });
    }

    const metaCache = loadAudioCloudMeta();
    const idList = Array.from(discoveredIds);
    const gistStateById = {};
    const staleGids = [];
    const remoteKeys = new Set();
    const skippedOldModelKeys = new Set();

    const downloadQueue = [];
    let totalQueuedShards = 0;
    let doneShards = 0;
    let downloaded = 0;
    let indexesFinished = false;
    let activeDownloaders = 0;
    let downloadIdleResolve = null;
    let downloadIdlePromise = null;
    let downloadErr = null;

    let writeBuffer = [];
    let writeChain = Promise.resolve();
    const scheduleFlush = function (force) {
      if (!writeBuffer.length) return writeChain;
      if (!force && writeBuffer.length < 80) return writeChain;
      const batch = writeBuffer;
      writeBuffer = [];
      writeChain = writeChain.then(async function () {
        await audioEngine.putCachedRecordsBatch(batch);
        if (onShardDownloaded) {
          try { onShardDownloaded({ downloaded: downloaded, totalShards: totalQueuedShards, doneShards: doneShards }); } catch (e) {}
        }
      });
      return writeChain;
    };

    const fullGistPromises = {};
    const getFullGistFiles = function (gid) {
      if (!fullGistPromises[gid]) {
        fullGistPromises[gid] = apiJsonWithRetry('https://api.github.com/gists/' + encodeURIComponent(gid), {
          method: 'GET',
          headers: ghHeaders(token),
          cache: 'no-store'
        }, fetchImpl).then(function (gd) {
          return (gd && gd.files) || {};
        });
      }
      return fullGistPromises[gid];
    };

    const popBestTask = function () {
      if (!downloadQueue.length) return null;
      let bestIdx = 0;
      let bestPri = downloadQueue[0].priority || 0;
      for (let i = 1; i < downloadQueue.length; i++) {
        const p = downloadQueue[i].priority || 0;
        if (p > bestPri) {
          bestPri = p;
          bestIdx = i;
        }
      }
      const task = downloadQueue[bestIdx];
      downloadQueue.splice(bestIdx, 1);
      return task;
    };

    const processShardTask = async function (task) {
      let fObj = task.fileObj;
      let rawShard = '';
      if (fObj && !fObj.truncated && typeof fObj.content === 'string') {
        rawShard = fObj.content;
      } else if (fObj && fObj.raw_url) {
        try {
          rawShard = await fetchRawText(fObj.raw_url, fetchImpl);
        } catch (e) { rawShard = ''; }
      }
      if (!rawShard) {
        const fullFiles = await getFullGistFiles(task.gid);
        fObj = fullFiles[task.sName];
        if (!fObj) { doneShards++; return; }
        rawShard = await readGistFileContent(fObj, fetchImpl);
      }

      const arr = JSON.parse(rawShard || '[]');
      if (Array.isArray(arr)) {
        const shardDecoded = [];
        for (let j = 0; j < arr.length; j++) {
          const wire = arr[j];
          if (!wire || !wire.k) continue;
          remoteKeys.add(wire.k);
          if (keyFilter && !keyFilter(wire.k)) {
            if (!localKeys.has(wire.k)) skippedOldModelKeys.add(wire.k);
            continue;
          }
          if (!localKeys.has(wire.k)) {
            localKeys.add(wire.k);
            shardDecoded.push(audioEngine.decodeClipFromCloud(wire));
            if (shardDecoded.length % 40 === 0) {
              await new Promise(function (resolve) { setTimeout(resolve, 0); });
            }
          }
        }
        if (shardDecoded.length) {
          for (let j = 0; j < shardDecoded.length; j++) {
            writeBuffer.push(shardDecoded[j]);
          }
          downloaded += shardDecoded.length;
          scheduleFlush(false);
        }
      }
      doneShards++;
      onProgress('并发拉取云语音分片 ' + doneShards + '/' + totalQueuedShards + ' (' + downloaded + ' 条)…');
    };

    const runDownloadWorker = async function () {
      try {
        while (true) {
          const task = popBestTask();
          if (!task) break;
          await processShardTask(task);
        }
      } catch (err) {
        if (!downloadErr) downloadErr = err;
      } finally {
        activeDownloaders--;
        if (downloadQueue.length > 0 && activeDownloaders < DOWNLOAD_CONCURRENCY) {
          pumpDownloaders();
        } else if (activeDownloaders === 0 && downloadQueue.length === 0 && indexesFinished && downloadIdleResolve) {
          downloadIdleResolve();
          downloadIdleResolve = null;
        }
      }
    };

    const pumpDownloaders = function () {
      while (downloadQueue.length > 0 && activeDownloaders < DOWNLOAD_CONCURRENCY) {
        activeDownloaders++;
        runDownloadWorker();
      }
      if (activeDownloaders === 0 && downloadQueue.length === 0 && indexesFinished && downloadIdleResolve) {
        downloadIdleResolve();
        downloadIdleResolve = null;
      }
    };

    const waitForAllDownloads = function () {
      if (activeDownloaders === 0 && downloadQueue.length === 0 && indexesFinished) {
        return Promise.resolve();
      }
      if (!downloadIdlePromise) {
        downloadIdlePromise = new Promise(function (resolve) {
          downloadIdleResolve = resolve;
        });
      }
      return downloadIdlePromise;
    };

    const enqueueGistShards = function (gs, deferPump) {
      const shardNames = Object.keys(gs.shards || {});
      for (let s = 0; s < shardNames.length; s++) {
        const sName = shardNames[s];
        const keysInShard = Array.isArray(gs.shards[sName]) ? gs.shards[sName] : [];
        let missingWanted = false;
        let priorityHits = 0;
        for (let kIdx = 0; kIdx < keysInShard.length; kIdx++) {
          const rk = keysInShard[kIdx];
          remoteKeys.add(rk);
          if (!localKeys.has(rk)) {
            if (keyFilter && !keyFilter(rk)) {
              skippedOldModelKeys.add(rk);
            } else {
              missingWanted = true;
              if (priorityKeys && priorityKeys.has(rk)) priorityHits++;
            }
          }
        }
        if (missingWanted) {
          totalQueuedShards++;
          downloadQueue.push({
            gid: gs.id,
            sName: sName,
            fileObj: (gs.files && gs.files[sName]) || null,
            priority: priorityHits
          });
        }
      }
      if (!deferPump) pumpDownloaders();
    };

    for (let i = 0; i < idList.length; i++) {
      const gid = idList[i];
      const listItem = listById[gid];
      const cached = metaCache[gid];
      if (cached && cached.shards && listItem && listItem.updatedAt && cached.updatedAt === listItem.updatedAt) {
        const gs = {
          id: gid,
          updatedAt: cached.updatedAt,
          shards: cached.shards,
          shardCount: Object.keys(cached.shards).length,
          files: listItem.files || {}
        };
        gistStateById[gid] = gs;
        enqueueGistShards(gs, true);
      } else {
        staleGids.push(gid);
      }
    }
    pumpDownloaders();

    if (staleGids.length) {
      let idxDone = 0;
      await runPool(staleGids, INDEX_CONCURRENCY, async function (gid) {
        const listItem = listById[gid];
        let files = (listItem && listItem.files) || {};
        let updatedAt = (listItem && listItem.updatedAt) || '';
        let shardsMap = null;

        const idxFile = files[AUDIO_INDEX_FILE];
        if (idxFile) {
          try {
            let idxRaw = '';
            if (!idxFile.truncated && typeof idxFile.content === 'string') {
              idxRaw = idxFile.content;
            } else if (idxFile.raw_url) {
              idxRaw = await fetchRawText(idxFile.raw_url, fetchImpl);
            }
            if (idxRaw) {
              const parsed = JSON.parse(idxRaw);
              if (parsed && parsed.shards && typeof parsed.shards === 'object') {
                shardsMap = parsed.shards;
              }
            }
          } catch (e) { shardsMap = null; }
        }

        if (!shardsMap) {
          try {
            const gistData = await apiJsonWithRetry('https://api.github.com/gists/' + encodeURIComponent(gid), {
              method: 'GET',
              headers: ghHeaders(token),
              cache: 'no-store'
            }, fetchImpl);
            files = (gistData && gistData.files) || {};
            updatedAt = (gistData && gistData.updated_at) || updatedAt;
            if (files[AUDIO_INDEX_FILE]) {
              const idxRaw = await readGistFileContent(files[AUDIO_INDEX_FILE], fetchImpl);
              const parsed = JSON.parse(idxRaw || '{}');
              shardsMap = (parsed && parsed.shards && typeof parsed.shards === 'object') ? parsed.shards : {};
            } else {
              shardsMap = {};
            }
          } catch (e) {
            return;
          }
        }

        if (updatedAt) {
          metaCache[gid] = { updatedAt: updatedAt, shards: shardsMap };
        }
        const gs = {
          id: gid,
          updatedAt: updatedAt,
          shards: shardsMap,
          shardCount: Object.keys(shardsMap).length,
          files: files
        };
        gistStateById[gid] = gs;
        idxDone++;
        onProgress('同步索引 ' + idxDone + '/' + staleGids.length + (totalQueuedShards ? (' · 并发拉取分片 ' + doneShards + '/' + totalQueuedShards) : '…'));
        enqueueGistShards(gs, false);
      });
      saveAudioCloudMeta(metaCache);
    }

    indexesFinished = true;
    pumpDownloaders();
    await waitForAllDownloads();
    if (downloadErr) throw downloadErr;
    await scheduleFlush(true);
    await writeChain;

    const gistStates = [];
    for (let i = 0; i < idList.length; i++) {
      const gs = gistStateById[idList[i]];
      if (gs) gistStates.push(gs);
    }

    // Zero-scan delta diff: identify missing remote keys solely from localKeys set
    const keysToUpload = [];
    localKeys.forEach(function (k) {
      if (k && k.indexOf('fallback|') !== 0 && !remoteKeys.has(k)) {
        keysToUpload.push(k);
      }
    });

    let uploaded = 0;
    if (keysToUpload.length) {
      const toUploadRaw = (typeof audioEngine.getCachedRecordsByKeys === 'function')
        ? await audioEngine.getCachedRecordsByKeys(keysToUpload)
        : await audioEngine.getAllCachedRecords();
      const toUpload = toUploadRaw.filter(function (r) {
        return r && r.key && r.buffer && r.key.indexOf('fallback|') !== 0 && !remoteKeys.has(r.key);
      });

      if (toUpload.length) {
        const encodedItems = [];
        const encodeChunk = 25;
        for (let i = 0; i < toUpload.length; i++) {
          encodedItems.push(audioEngine.encodeClipForCloud(toUpload[i]));
          if ((i + 1) % encodeChunk === 0 && i + 1 < toUpload.length) {
            onProgress('正在压缩新语音 ' + (i + 1) + '/' + toUpload.length + '…');
            await new Promise(function (resolve) { setTimeout(resolve, 0); });
          }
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

        let shardIdx = 0;
        // 1. Fill existing non-full Gists first via PATCH
        for (let gIdx = 0; gIdx < gistStates.length && shardIdx < pendingShards.length; gIdx++) {
          const gs = gistStates[gIdx];
          if (gs.shardCount >= MAX_SHARDS_PER_GIST) continue;
          const filesPayload = {};
          const shardsMap = Object.assign({}, gs.shards);
          const capacity = MAX_SHARDS_PER_GIST - gs.shardCount;
          let taken = 0;
          let patchClips = 0;
          while (shardIdx < pendingShards.length && taken < capacity) {
            const items = pendingShards[shardIdx++];
            const sName = nextShardName(shardsMap);
            const keys = items.map(function (x) { return x.k; });
            shardsMap[sName] = keys;
            filesPayload[sName] = { content: JSON.stringify(items) };
            keys.forEach(function (k) { remoteKeys.add(k); });
            patchClips += items.length;
            taken++;
          }
          filesPayload[AUDIO_INDEX_FILE] = { content: JSON.stringify({ version: 1, shards: shardsMap }) };
          onProgress('正在增量上传语音分片到 Gist (' + (uploaded + patchClips) + '/' + toUpload.length + ')…');
          const patched = await apiJsonWithRetry('https://api.github.com/gists/' + encodeURIComponent(gs.id), {
            method: 'PATCH',
            headers: ghHeaders(token),
            body: JSON.stringify({ description: AUDIO_GIST_DESC, files: filesPayload })
          }, fetchImpl);
          uploaded += patchClips;
          gs.shards = shardsMap;
          gs.shardCount = Object.keys(shardsMap).length;
          if (patched && patched.updated_at) {
            gs.updatedAt = patched.updated_at;
            metaCache[gs.id] = { updatedAt: patched.updated_at, shards: shardsMap };
          }
        }

        // 2. Pack remaining shards into new Gists and upload concurrently
        const newGistBatches = [];
        while (shardIdx < pendingShards.length) {
          const filesPayload = {};
          const shardsMap = {};
          let taken = 0;
          let batchClips = 0;
          while (shardIdx < pendingShards.length && taken < MAX_SHARDS_PER_GIST) {
            const items = pendingShards[shardIdx++];
            const sName = nextShardName(shardsMap);
            const keys = items.map(function (x) { return x.k; });
            shardsMap[sName] = keys;
            filesPayload[sName] = { content: JSON.stringify(items) };
            keys.forEach(function (k) { remoteKeys.add(k); });
            batchClips += items.length;
            taken++;
          }
          filesPayload[AUDIO_INDEX_FILE] = { content: JSON.stringify({ version: 1, shards: shardsMap }) };
          newGistBatches.push({ filesPayload: filesPayload, shardsMap: shardsMap, batchClips: batchClips });
        }

        if (newGistBatches.length) {
          await runPool(newGistBatches, UPLOAD_CONCURRENCY, async function (batch) {
            onProgress('并发上传云语音 (' + uploaded + '/' + toUpload.length + ')…');
            const created = await apiJsonWithRetry('https://api.github.com/gists', {
              method: 'POST',
              headers: ghHeaders(token),
              body: JSON.stringify({ description: AUDIO_GIST_DESC, public: false, files: batch.filesPayload })
            }, fetchImpl);
            uploaded += batch.batchClips;
            if (created && created.id) {
              discoveredIds.add(created.id);
              const updAt = created.updated_at || '';
              if (updAt) {
                metaCache[created.id] = { updatedAt: updAt, shards: batch.shardsMap };
              }
              gistStates.push({
                id: created.id,
                updatedAt: updAt,
                shards: batch.shardsMap,
                shardCount: Object.keys(batch.shardsMap).length
              });
            }
            onProgress('并发上传云语音 (' + uploaded + '/' + toUpload.length + ')…');
          });
        }
        saveAudioCloudMeta(metaCache);
      }
    }

    store.audioCloud = { gistIds: Array.from(discoveredIds) };
    return {
      uploaded: uploaded,
      downloaded: downloaded,
      skippedOldModel: skippedOldModelKeys.size,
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

  function migrateCardsToCatalog(rawStore, resolveKeyFn, getWordFn) {
    const store = normalizeStore(rawStore);
    if (typeof resolveKeyFn !== 'function') {
      return { store: store, migratedCount: 0, droppedCount: 0, changed: false };
    }
    const oldCards = store.cards || {};
    const nextCards = {};
    let migratedCount = 0;
    let droppedCount = 0;
    let changed = false;

    const keys = Object.keys(oldCards);
    for (let i = 0; i < keys.length; i++) {
      const oldKey = keys[i];
      const oldCard = oldCards[oldKey];
      if (!oldCard) {
        changed = true;
        continue;
      }
      const canonKey = resolveKeyFn(oldKey);
      if (!canonKey) {
        droppedCount++;
        changed = true;
        continue;
      }
      if (canonKey !== oldKey) {
        migratedCount++;
        changed = true;
      }
      const merged = nextCards[canonKey] ? mergeCards(nextCards[canonKey], oldCard) : Object.assign({}, oldCard);
      if (typeof getWordFn === 'function') {
        const displayW = getWordFn(canonKey);
        if (displayW && merged.w !== displayW) {
          merged.w = displayW;
        }
      }
      nextCards[canonKey] = merged;
    }

    if (changed) {
      store.cards = nextCards;
    }
    return {
      store: store,
      migratedCount: migratedCount,
      droppedCount: droppedCount,
      changed: changed
    };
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
    migrateCardsToCatalog: migrateCardsToCatalog,
    verifyTokenAndDiscoverGist: verifyTokenAndDiscoverGist,
    connectOrInitGist: connectOrInitGist,
    syncWithGist: syncWithGist,
    syncAudioWithGist: syncAudioWithGist,
    clearAudioCloudMeta: clearAudioCloudMeta,
    importLegacyWangluData: importLegacyWangluData
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SyncManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
