(function (root) {
  'use strict';

  const STORE_KEY = 'ielts_fsrs_store_v1';
  const GH_CFG_KEY = 'ielts_fsrs_gh_cfg_v1';
  const DEVICE_ID_KEY = 'ielts_fsrs_device_id_v1';
  const GIST_FILENAME = 'ielts-fsrs-progress.json';
  const GIST_DESCRIPTION = 'IELTS Listening FSRS Progress (Thoughts Memo)';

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

  function loadGhConfig() {
    try {
      if (typeof localStorage === 'undefined') return { token: '', gistId: '', autoSync: true, lastSyncAt: 0, username: '' };
      const raw = JSON.parse(localStorage.getItem(GH_CFG_KEY) || '{}');
      return {
        token: raw.token || '',
        gistId: raw.gistId || '',
        autoSync: raw.autoSync !== false,
        lastSyncAt: Number(raw.lastSyncAt) || 0,
        username: raw.username || ''
      };
    } catch (e) {
      return { token: '', gistId: '', autoSync: true, lastSyncAt: 0, username: '' };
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

    return {
      version: 1,
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0, Date.now()),
      cards: mergedCards,
      dailyLogs: mergeDailyLogs(a.dailyLogs, b.dailyLogs),
      sessions: mergeSessions(a.sessions, b.sessions),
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
    GH_CFG_KEY: GH_CFG_KEY,
    GIST_FILENAME: GIST_FILENAME,
    getDeviceId: getDeviceId,
    defaultSettings: defaultSettings,
    createEmptyStore: createEmptyStore,
    normalizeStore: normalizeStore,
    loadLocalStore: loadLocalStore,
    saveLocalStore: saveLocalStore,
    loadGhConfig: loadGhConfig,
    saveGhConfig: saveGhConfig,
    mergeCards: mergeCards,
    mergeDailyLogs: mergeDailyLogs,
    mergeSessions: mergeSessions,
    mergeProgress: mergeProgress,
    verifyTokenAndDiscoverGist: verifyTokenAndDiscoverGist,
    connectOrInitGist: connectOrInitGist,
    syncWithGist: syncWithGist,
    importLegacyWangluData: importLegacyWangluData
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SyncManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
