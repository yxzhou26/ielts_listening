(function () {
  'use strict';

  const VOCAB = window.VOCAB || {};
  const CHAPTER_GROUPS = window.CHAPTER_GROUPS || [];
  const FSRS = window.FSRS;
  const Sync = window.SyncManager;
  const AudioEng = window.AudioEngine;

  // Build deduplicated word catalog prioritized by Ch5 -> Ch3 -> Ch4 -> Ch8 (on-demand)
  const ORDERED_CHAPTERS = [
    ...Object.keys(VOCAB).filter(function (k) { return k.indexOf('5.') === 0; }),
    ...Object.keys(VOCAB).filter(function (k) { return k.indexOf('3.') === 0; }),
    ...Object.keys(VOCAB).filter(function (k) { return k.indexOf('4.') === 0; }),
    ...Object.keys(VOCAB).filter(function (k) { return k.indexOf('8.') === 0; })
  ];

  const WORD_INDEX = new Map();
  const WORD_ALIAS_INDEX = new Map();
  const ORDERED_KEYS = [];
  ORDERED_CHAPTERS.forEach(function (ch) {
    (VOCAB[ch] || []).forEach(function (item) {
      const k = FSRS.wordKey(item.w);
      if (!WORD_INDEX.has(k)) {
        WORD_INDEX.set(k, { key: k, w: item.w, p: item.p || '', m: item.m || '', ch: ch, chapters: [ch] });
        ORDERED_KEYS.push(k);
      } else {
        const ex = WORD_INDEX.get(k);
        if (!ex.chapters.includes(ch)) ex.chapters.push(ch);
      }
    });
  });

  function registerWordAlias(alias, canonKey) {
    const a = String(alias || '').trim().toLowerCase();
    if (a && !WORD_INDEX.has(a) && !WORD_ALIAS_INDEX.has(a)) {
      WORD_ALIAS_INDEX.set(a, canonKey);
    }
  }

  ORDERED_KEYS.forEach(function (k) {
    const meta = WORD_INDEX.get(k);
    if (!meta) return;
    const forms = typeof FSRS.expandAcceptedForms === 'function' ? FSRS.expandAcceptedForms(meta.w) : [k];
    for (let i = 0; i < forms.length; i++) {
      const f = forms[i];
      registerWordAlias(f, k);
      const noHyphen = f.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
      registerWordAlias(noHyphen, k);
      const noSpace = noHyphen.replace(/\s+/g, '');
      if (noSpace !== noHyphen) registerWordAlias(noSpace, k);
    }
    const base = forms[0] || k;
    if (/^[a-z]+(?: [a-z]+)*$/.test(base)) {
      registerWordAlias(base + 's', k);
      registerWordAlias(base + 'es', k);
      if (base.slice(-1) === 'y' && base.length > 2 && !/[aeiou]y$/.test(base)) {
        registerWordAlias(base.slice(0, -1) + 'ies', k);
      }
      if (base.length >= 4 && base.slice(-1) === 's' && base.slice(-2) !== 'ss') {
        registerWordAlias(base.slice(0, -1), k);
      }
      if (base.length >= 4 && base.slice(-3) === 'ies') {
        registerWordAlias(base.slice(0, -3) + 'y', k);
      }
    }
  });

  const LEGACY_SHELL_CORES = {
    'academic teaching staff': 'teaching staff',
    'family ticket type': 'family ticket',
    'subject access guide': 'subject access',
    'special feature': 'feature',
    'general english practice': 'general english',
    'organic food vegetable': 'organic food',
    'be prone to': 'prone'
  };
  const LEGACY_PREFIXES = new Set([
    'in', 'on', 'at', 'under', 'off', 'out', 'per', 'inside', 'outside', 'be',
    'north', 'south', 'east', 'west', 'northern', 'southern', 'eastern', 'western',
    'side', 'back', 'front', 'rear', 'top', 'bottom', 'upper', 'lower',
    'inner', 'outer', 'outdoor', 'indoor', 'underground', 'main',
    'local', 'current', 'previous', 'extra', 'free', 'big', 'good',
    'short', 'long', 'total', 'high', 'low',
    'first', 'second', 'third'
  ]);

  function resolveCanonicalWordKey(rawKey) {
    const nk = FSRS.wordKey(rawKey);
    if (!nk) return '';
    if (WORD_INDEX.has(nk)) return nk;
    if (WORD_ALIAS_INDEX.has(nk)) return WORD_ALIAS_INDEX.get(nk);
    const cleaned = nk.replace(/\(.*?\)/g, '').replace(/=.*$/, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
    if (WORD_INDEX.has(cleaned)) return cleaned;
    if (WORD_ALIAS_INDEX.has(cleaned)) return WORD_ALIAS_INDEX.get(cleaned);
    if (LEGACY_SHELL_CORES[cleaned]) {
      const sh = LEGACY_SHELL_CORES[cleaned];
      if (WORD_INDEX.has(sh)) return sh;
      if (WORD_ALIAS_INDEX.has(sh)) return WORD_ALIAS_INDEX.get(sh);
    }
    const ws = cleaned.split(' ').filter(Boolean);
    if (ws.length >= 2 && LEGACY_PREFIXES.has(ws[0])) {
      const rest = ws.slice(1).join(' ');
      if (WORD_INDEX.has(rest)) return rest;
      if (WORD_ALIAS_INDEX.has(rest)) return WORD_ALIAS_INDEX.get(rest);
      if (ws.length >= 3 && (ws[1] === 'the' || ws[1] === 'a' || ws[1] === 'an')) {
        const rest2 = ws.slice(2).join(' ');
        if (WORD_INDEX.has(rest2)) return rest2;
        if (WORD_ALIAS_INDEX.has(rest2)) return WORD_ALIAS_INDEX.get(rest2);
      }
    }
    return '';
  }

  function transformStoreToCatalog(s) {
    if (typeof Sync.migrateCardsToCatalog !== 'function') return s;
    return Sync.migrateCardsToCatalog(s, resolveCanonicalWordKey, function (k) {
      const m = WORD_INDEX.get(k);
      return m ? m.w : '';
    }).store;
  }

  function migrateStoreCardsInPlace() {
    if (typeof Sync.migrateCardsToCatalog !== 'function') return { changed: false };
    const res = Sync.migrateCardsToCatalog(store, resolveCanonicalWordKey, function (k) {
      const m = WORD_INDEX.get(k);
      return m ? m.w : '';
    });
    if (res.changed) {
      store = res.store;
      Sync.saveLocalStore(store);
    }
    return res;
  }

  // App state
  let store = Sync.loadLocalStore();
  let ghCfg = Sync.loadGhConfig();
  let syncTimer = null;
  let audioSyncTimer = null;
  let prefetchTimer = null;
  let isSyncing = false;
  let isAudioSyncing = false;
  let audioSyncStatusText = '';
  let lastAudioSyncAdded = 0;
  let lastCloudAudioCount = 0;
  let activeScreen = 'review';

  // Review queue state
  let queue = [];
  let queueDone = 0;
  let queueTotalInitial = 0;
  let currentItem = null; // { key, w, p, m, ch, card }
  let cardPhase = 'ask'; // 'ask' | 'feedback-ok' | 'feedback-err'
  let cardStartMs = 0;
  let cardAudioStartMs = 0;
  let cardFirstKeyMs = 0;
  let cardBackspaces = 0;
  let cardReplays = 0;
  let cardHintUsed = false;
  let cardGradedOnSubmit = false;
  let lastCardEval = null;
  let lastCardTelemetry = null;
  let recommendedGrade = 3;
  let customScopeLabel = '';
  let extraNewQuota = 0;

  // Batch dictation state
  let batchState = null; // { chap, words, shuffle, blockRunning, blockTimer, alignHist }
  let leechFilter = 'all';

  function qs(sel) { return document.querySelector(sel); }
  function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function todayKey(ts) {
    const d = new Date(ts || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function getTodayStats() {
    const dk = todayKey();
    const log = store.dailyLogs[dk];
    if (!log) return { reviewed: 0, correct: 0, newLearned: 0 };
    if (log.devices) {
      let reviewed = 0, correct = 0, newLearned = 0;
      Object.keys(log.devices).forEach(function (id) {
        reviewed += Number(log.devices[id].reviewed) || 0;
        correct += Number(log.devices[id].correct) || 0;
        newLearned += Number(log.devices[id].newLearned) || 0;
      });
      return { reviewed: reviewed, correct: correct, newLearned: newLearned };
    }
    return {
      reviewed: Number(log.reviewed) || 0,
      correct: Number(log.correct) || 0,
      newLearned: Number(log.newLearned) || 0
    };
  }

  function recordDailyActivity(isNew, ok) {
    const dk = todayKey();
    const devId = Sync.getDeviceId();
    if (!store.dailyLogs[dk]) store.dailyLogs[dk] = { reviewed: 0, correct: 0, newLearned: 0, devices: {} };
    const day = store.dailyLogs[dk];
    if (!day.devices) day.devices = {};
    if (!day.devices[devId]) day.devices[devId] = { reviewed: 0, correct: 0, newLearned: 0 };
    const dev = day.devices[devId];
    dev.reviewed += 1;
    if (ok) dev.correct += 1;
    if (isNew) dev.newLearned += 1;

    let reviewed = 0, correct = 0, newLearned = 0;
    Object.keys(day.devices).forEach(function (id) {
      reviewed += Number(day.devices[id].reviewed) || 0;
      correct += Number(day.devices[id].correct) || 0;
      newLearned += Number(day.devices[id].newLearned) || 0;
    });
    day.reviewed = reviewed;
    day.correct = correct;
    day.newLearned = newLearned;
  }

  function persistStore(immediateSync) {
    store.updatedAt = Date.now();
    Sync.saveLocalStore(store);
    scheduleCloudSync(!!immediateSync);
  }

  function updateSyncPill(stateText, cls) {
    const pill = qs('#sync-pill');
    if (!pill) return;
    pill.textContent = stateText;
    pill.className = 'sync-pill' + (cls ? ' ' + cls : '');
  }

  function refreshSyncPillFromCfg() {
    if (!ghCfg.token) {
      updateSyncPill('☁️ 未连接云端', '');
      return;
    }
    if (isSyncing) {
      updateSyncPill('⏳ 同步进度中…', '');
      return;
    }
    if (isAudioSyncing) {
      updateSyncPill(audioSyncStatusText ? ('⏳ ' + audioSyncStatusText) : '⏳ 同步语音中…', '');
      return;
    }
    if (ghCfg.lastSyncAt) {
      const d = new Date(ghCfg.lastSyncAt);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const audioSuffix = lastCloudAudioCount > 0 ? (' · 🔊' + lastCloudAudioCount) : '';
      updateSyncPill('☁️ 已同步 ' + hh + ':' + mm + audioSuffix, 'ok');
    } else {
      updateSyncPill('☁️ 已连接 · 待同步', 'ok');
    }
  }

  function scheduleCloudSync(immediate) {
    if (!ghCfg.token || !ghCfg.autoSync) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      runCloudSync(false, { syncAudio: false });
    }, immediate ? 200 : 4000);
  }

  function scheduleAudioCloudSync(delayMs) {
    if (!ghCfg.token || !ghCfg.syncAudio) return;
    if (audioSyncTimer) clearTimeout(audioSyncTimer);
    audioSyncTimer = setTimeout(function () {
      runAudioCloudSync(false);
    }, delayMs || 5000);
  }

  function buildCloudAudioSyncFilters() {
    const aiCfg = AudioEng.loadAiStudioConfig();
    const kCfg = AudioEng.loadKokoroConfig();
    const isKokoro = store.settings && store.settings.audioVoice === 'kokoro';

    const priorityKeys = new Set();
    if (Array.isArray(queue) && queue.length) {
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        const norm = item && item.w ? AudioEng.normalizeTtsText(item.w) : '';
        if (!norm) continue;
        if (AudioEng.isMultiWordPhrase(norm)) {
          priorityKeys.add(isKokoro ? AudioEng.makeKokoroCacheKey(norm, kCfg) : AudioEng.makeCacheKey(norm, aiCfg));
        } else {
          priorityKeys.add(isKokoro ? AudioEng.makeKokoroCacheKey(norm, kCfg) : AudioEng.makeSingleDictCacheKey(norm));
        }
      }
    }

    let keyFilter = null;
    if (ghCfg.syncAudioCurrentOnly !== false) {
      const modelPrefix = isKokoro
        ? ('kokoro2|' + (kCfg.voice || 'bf_emma') + '|')
        : AudioEng.makeCacheKey('', aiCfg);
      keyFilter = function (k) {
        if (!k) return false;
        return k.indexOf('dict|uk|') === 0 || k.indexOf(modelPrefix) === 0;
      };
    }

    return { priorityKeys: priorityKeys, keyFilter: keyFilter };
  }

  async function runAudioCloudSync(showInfo) {
    if (!ghCfg.token || !ghCfg.syncAudio || isAudioSyncing) return;
    isAudioSyncing = true;
    audioSyncStatusText = '同步语音中…';
    refreshSyncPillFromCfg();
    const audioInfo = qs('#gh-audio-sync-info');
    const filters = buildCloudAudioSyncFilters();
    let lastLiveRefreshMs = 0;
    try {
      const res = await Sync.syncAudioWithGist(ghCfg, store, AudioEng, {
        keyFilter: filters.keyFilter,
        priorityKeys: filters.priorityKeys,
        onShardDownloaded: function () {
          const nowMs = Date.now();
          if (nowMs - lastLiveRefreshMs >= 1200) {
            lastLiveRefreshMs = nowMs;
            refreshAiCacheInfo();
            refreshAiInitBanner();
          }
        },
        onProgress: function (msg) {
          audioSyncStatusText = msg || '同步语音中…';
          refreshSyncPillFromCfg();
          if (showInfo && audioInfo) {
            audioInfo.style.color = 'var(--dim)';
            audioInfo.textContent = '⏳ ' + msg;
          }
        }
      });
      const prevIds = (store.audioCloud && store.audioCloud.gistIds) || [];
      const newIds = (res.gistIds || []);
      const idsChanged = prevIds.length !== newIds.length || newIds.some(function (id, idx) { return prevIds[idx] !== id; });
      store = res.store;
      Sync.saveLocalStore(store);
      if (idsChanged && ghCfg.gistId) {
        await Sync.syncWithGist(ghCfg, store, 'bidirectional', undefined, { transformStore: transformStoreToCatalog });
      }
      lastCloudAudioCount = res.totalCloudClips || 0;
      ghCfg.lastSyncAt = Date.now();
      Sync.saveGhConfig(ghCfg);
      isAudioSyncing = false;
      audioSyncStatusText = '';
      refreshSyncPillFromCfg();
      if (res.downloaded > 0) {
        await refreshAiCacheInfo();
        await refreshAiInitBanner();
      }
      if (showInfo && audioInfo) {
        audioInfo.style.color = 'var(--green)';
        const skipTxt = res.skippedOldModel > 0 ? ('（跳过 ' + res.skippedOldModel + ' 条旧模型提速）') : '';
        audioInfo.textContent = '✓ 云端语音已同步：上传 ' + res.uploaded + ' 条 · 拉取 ' + res.downloaded + ' 条 · 云端共 ' + res.totalCloudClips + ' 条（' + res.gistIds.length + ' 个分片库）' + skipTxt;
      }
    } catch (err) {
      isAudioSyncing = false;
      audioSyncStatusText = '';
      refreshSyncPillFromCfg();
      if (showInfo && audioInfo) {
        audioInfo.style.color = 'var(--red)';
        audioInfo.textContent = '✗ 云端语音同步失败: ' + err.message;
      }
    }
  }

  async function runCloudSync(showInfo, opts) {
    if (!ghCfg.token || isSyncing) return;
    isSyncing = true;
    refreshSyncPillFromCfg();
    const shouldSyncAudio = opts && typeof opts.syncAudio === 'boolean' ? opts.syncAudio : !!showInfo;
    try {
      const res = await Sync.syncWithGist(ghCfg, store, 'bidirectional', undefined, { transformStore: transformStoreToCatalog });
      store = transformStoreToCatalog(Sync.mergeProgress(store, res.store));
      Sync.saveLocalStore(store);
      ghCfg.gistId = res.gistId || ghCfg.gistId;
      ghCfg.username = res.username || ghCfg.username;
      ghCfg.lastSyncAt = Date.now();
      Sync.saveGhConfig(ghCfg);
      isSyncing = false;
      refreshSyncPillFromCfg();
      if (showInfo) {
        const info = qs('#gh-sync-info');
        if (info) {
          info.style.color = 'var(--green)';
          info.textContent = '✓ 同步成功！账号: ' + (ghCfg.username || 'GitHub') + ' · Gist: ' + ghCfg.gistId;
        }
      }
      // Refresh in-memory card pointers without disturbing active card or rebuilding the queue mid-study.
      if (currentItem && store.cards[currentItem.key]) {
        currentItem.card = store.cards[currentItem.key];
      }
      for (let i = 0; i < queue.length; i++) {
        const qi = queue[i];
        if (qi && store.cards[qi.key]) qi.card = store.cards[qi.key];
      }
      renderActiveScreen();
      if (ghCfg.syncAudio && shouldSyncAudio) {
        runAudioCloudSync(showInfo);
      }
    } catch (err) {
      isSyncing = false;
      updateSyncPill('⚠️ 同步异常', 'err');
      if (showInfo) {
        const info = qs('#gh-sync-info');
        if (info) {
          info.style.color = 'var(--red)';
          info.textContent = '✗ 同步失败: ' + err.message;
        }
      }
    }
  }

  function updateExamCountdown() {
    const el = qs('#exam-countdown');
    if (!el) return;
    const diffDays = Math.ceil((FSRS.EXAM_DATE_MS - Date.now()) / FSRS.DAY_MS);
    if (diffDays > 0) {
      el.textContent = '距 1.10 考试还有 ' + diffDays + ' 天 · 冲听阅双8 / 小分≥5.5';
    } else if (diffDays === 0) {
      el.textContent = '今天 1.10 考试 · 沉着发挥，听阅双8！';
    } else {
      el.textContent = '1.10 考期 · FSRS 持续保持提取率';
    }
  }

  // Build card entry helper
  function getOrCreateCard(key) {
    if (store.cards[key]) return store.cards[key];
    const meta = WORD_INDEX.get(key);
    return FSRS.createCard({ w: meta ? meta.w : key }, meta ? meta.ch : '');
  }

  function matchesPriority(key, priorityMode) {
    const meta = WORD_INDEX.get(key);
    if (!meta) return true;
    if (priorityMode === 'ch5') return meta.chapters.some(function (c) { return c.indexOf('5.') === 0; });
    if (priorityMode === 'ch3') return meta.chapters.some(function (c) { return c.indexOf('3.') === 0; });
    if (priorityMode === 'ch4') return meta.chapters.some(function (c) { return c.indexOf('4.') === 0; });
    if (priorityMode === 'ch8') return meta.chapters.some(function (c) { return c.indexOf('8.') === 0; });
    if (priorityMode === 'core3' || priorityMode === 'ch5_ch3') {
      return meta.chapters.some(function (c) { return c.indexOf('5.') === 0 || c.indexOf('3.') === 0 || c.indexOf('4.') === 0; });
    }
    return true;
  }

  function makeQueueItem(key, overrideChap) {
    const canonKey = resolveCanonicalWordKey(key) || key;
    const meta = WORD_INDEX.get(canonKey) || { key: canonKey, w: canonKey, p: '', m: '', ch: overrideChap || '' };
    const card = getOrCreateCard(canonKey);
    return {
      key: canonKey,
      w: meta.w,
      p: meta.p,
      m: meta.m,
      ch: overrideChap || card.ch || meta.ch,
      card: card
    };
  }

  function saveActiveSession() {
    if (!queue || !queue.length) {
      Sync.clearSessionCache();
      return;
    }
    Sync.saveSessionCache({
      date: todayKey(),
      priorityMode: store.settings.priorityMode || 'core3',
      customScopeLabel: customScopeLabel || '',
      queueKeys: queue.map(function (x) { return x.key; }),
      queueDone: queueDone,
      queueTotalInitial: queueTotalInitial,
      extraNewQuota: extraNewQuota,
      updatedAt: Date.now()
    });
  }

  function restoreSavedSession() {
    const snap = Sync.loadSessionCache();
    if (!snap || snap.date !== todayKey()) return false;
    if (!Array.isArray(snap.queueKeys) || !snap.queueKeys.length) return false;
    const curPriority = store.settings.priorityMode || 'core3';
    if (!snap.customScopeLabel && snap.priorityMode !== curPriority) return false;

    const now = Date.now();
    const todayEnd = FSRS.startOfLocalDay(now) + FSRS.DAY_MS - 1;
    const dueLearning = [];
    const dueReviewWithR = [];
    const newItems = [];
    const seen = new Set();

    for (let i = 0; i < snap.queueKeys.length; i++) {
      const k = resolveCanonicalWordKey(snap.queueKeys[i]);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const item = makeQueueItem(k);
      const c = item.card;
      if (!c) continue;
      if (c.st === 4) continue;
      if (c.st === 2 && c.due > todayEnd) continue;

      if (c.st === 1 || c.st === 3) {
        dueLearning.push(item);
      } else if (c.st === 2) {
        const elapsed = Math.max(0, (now - (c.last || now)) / FSRS.DAY_MS);
        const r = FSRS.retrievability(elapsed, c.s);
        dueReviewWithR.push({ item: item, r: r });
      } else {
        newItems.push(item);
      }
    }

    if (!dueLearning.length && !dueReviewWithR.length && !newItems.length) {
      Sync.clearSessionCache();
      return false;
    }

    dueReviewWithR.sort(function (a, b) { return a.r - b.r; });
    const dueReview = dueReviewWithR.map(function (x) { return x.item; });

    queue = FSRS.buildInterleavedQueue({
      dueLearning: dueLearning,
      dueReview: dueReview,
      newItems: newItems,
      getGroupKey: function (x) { return x.ch; },
      getItemKey: function (x) { return x.key; },
      avoidFirstKey: snap.queueKeys[0]
    });

    queueDone = Math.max(0, Number(snap.queueDone) || 0);
    queueTotalInitial = Math.max(queueDone + queue.length, Number(snap.queueTotalInitial) || queue.length);
    customScopeLabel = snap.customScopeLabel || '';
    extraNewQuota = Math.max(0, Number(snap.extraNewQuota) || 0);
    saveActiveSession();
    loadNextCard();
    return true;
  }

  function buildTodayQueue(opts) {
    const o = opts || {};
    const now = Date.now();
    const todayEnd = FSRS.startOfLocalDay(now) + FSRS.DAY_MS - 1;
    const priorityMode = store.settings.priorityMode || 'core3';

    if (o.customKeys && o.customKeys.length) {
      customScopeLabel = o.label || '专项训练';
      const customItems = o.customKeys.map(function (k) { return makeQueueItem(k, o.chap); });
      queue = FSRS.interleaveByGroup(customItems, function (x) { return x.ch; });
      if (queue.length > 1 && o.avoidFirstKey && queue[0].key === o.avoidFirstKey) {
        const swapIdx = 1 + Math.floor(Math.random() * Math.min(queue.length - 1, 6));
        const tmp = queue[0];
        queue[0] = queue[swapIdx];
        queue[swapIdx] = tmp;
      }
      queueDone = 0;
      queueTotalInitial = queue.length;
      saveActiveSession();
      loadNextCard();
      return;
    }

    customScopeLabel = '';
    const dueLearning = [];
    const dueReview = [];

    Object.keys(store.cards).forEach(function (rawK) {
      const k = resolveCanonicalWordKey(rawK);
      if (!k) return;
      const c = store.cards[rawK];
      if (!c || c.st === 0 || c.st === 4) return;
      if (o.onlyChap && c.ch !== o.onlyChap) return;
      const isDue = (c.st === 1 || c.st === 3) ? (c.due <= now + 60000) : (c.due <= todayEnd);
      if (!isDue) return;
      const elapsed = Math.max(0, (now - (c.last || now)) / FSRS.DAY_MS);
      const r = FSRS.retrievability(elapsed, c.s);
      if (c.st === 1 || c.st === 3) {
        dueLearning.push({ key: k, r: r, due: c.due || 0 });
      } else {
        dueReview.push({ key: k, r: r, due: c.due || 0 });
      }
    });

    dueLearning.sort(function (a, b) { return a.due - b.due; });
    dueReview.sort(function (a, b) { return a.r - b.r; });

    const todayStats = getTodayStats();
    const quota = Math.max(0, (Number(store.settings.dailyNewQuota) || 100) + extraNewQuota - todayStats.newLearned);
    const sourceKeys = o.onlyChap
      ? (VOCAB[o.onlyChap] || []).map(function (x) { return FSRS.wordKey(x.w); })
      : ORDERED_KEYS;

    // Collect ALL eligible new cards across matching chapters, then interleave across chapters before slicing quota
    const seenNew = new Set();
    const newCandidates = [];
    for (let i = 0; i < sourceKeys.length; i++) {
      const k = sourceKeys[i];
      if (seenNew.has(k)) continue;
      const c = store.cards[k];
      if (c && c.st > 0) continue;
      if (!o.onlyChap && !matchesPriority(k, priorityMode)) continue;
      seenNew.add(k);
      newCandidates.push(makeQueueItem(k, o.onlyChap));
    }

    const interleavedNew = FSRS.interleaveByGroup(newCandidates, function (x) { return x.ch; }).slice(0, quota);
    const dueLearningItems = dueLearning.map(function (x) { return makeQueueItem(x.key, o.onlyChap); });
    const dueReviewItems = dueReview.map(function (x) { return makeQueueItem(x.key, o.onlyChap); });

    const combined = FSRS.buildInterleavedQueue({
      dueLearning: dueLearningItems,
      dueReview: dueReviewItems,
      newItems: interleavedNew,
      getGroupKey: function (x) { return x.ch; },
      getItemKey: function (x) { return x.key; },
      avoidFirstKey: o.avoidFirstKey || ''
    });

    if (o.onlyChap) customScopeLabel = '章节 ' + o.onlyChap;
    queue = combined;
    queueDone = 0;
    queueTotalInitial = queue.length;
    saveActiveSession();
    loadNextCard();
  }

  function computeGlobalStats() {
    const now = Date.now();
    const todayEnd = FSRS.startOfLocalDay(now) + FSRS.DAY_MS - 1;
    let dueReview = 0;
    let learning = 0;
    let archived = 0;
    let leeches = 0;
    let learnedCount = 0;
    let examRSum = 0;
    let examActiveCount = 0;
    let examStrongCount = 0;
    let famSum = 0;

    Object.keys(store.cards).forEach(function (rawK) {
      const k = resolveCanonicalWordKey(rawK);
      if (!k) return;
      const c = store.cards[rawK];
      if (!c || c.st === 0) return;
      learnedCount++;
      famSum += FSRS.getCardFamiliarity(c).score;
      if (c.st === 4) {
        archived++;
      } else if (c.st === 1 || c.st === 3) {
        learning++;
      } else if (c.st === 2 && c.due <= todayEnd) {
        dueReview++;
      }
      if ((c.lapses || 0) >= 2 && c.st !== 4) leeches++;

      const er = FSRS.examRetrievability(c, now, FSRS.EXAM_DATE_MS);
      examRSum += er;
      examActiveCount++;
      if (er >= 0.90) examStrongCount++;
    });

    const avgExamR = examActiveCount ? Math.round((examRSum / examActiveCount) * 100) : 0;
    const avgFam = learnedCount ? Math.round(famSum / learnedCount) : 0;
    return {
      totalCorpus: ORDERED_KEYS.length,
      learnedCount: learnedCount,
      dueReview: dueReview,
      learning: learning,
      archived: archived,
      leeches: leeches,
      avgExamR: avgExamR,
      examStrongCount: examStrongCount,
      avgFam: avgFam
    };
  }

  function renderReviewMetrics() {
    const el = qs('#review-metrics');
    if (!el) return;
    const gs = computeGlobalStats();
    const today = getTodayStats();
    const quota = Number(store.settings.dailyNewQuota) || 100;
    el.innerHTML =
      '<div class="metric-card">' +
        '<div class="metric-lbl"><span>今日待复习 (Due)</span><span>最低R优先</span></div>' +
        '<div class="metric-val yellow">' + gs.dueReview + '</div>' +
        '<div class="metric-sub">含回炉/学习中 ' + gs.learning + ' 词</div>' +
      '</div>' +
      '<div class="metric-card">' +
        '<div class="metric-lbl"><span>今日完成进度</span><span>' + today.reviewed + ' 次测试</span></div>' +
        '<div class="metric-val accent">' + today.newLearned + ' / ' + quota + '</div>' +
        '<div class="metric-sub">今日新词 · 正确率 ' + (today.reviewed ? Math.round(today.correct / today.reviewed * 100) : 0) + '%</div>' +
      '</div>' +
      '<div class="metric-card">' +
        '<div class="metric-lbl"><span>1.10 考场预测提取率</span><span>DSR模型</span></div>' +
        '<div class="metric-val green">' + (gs.learnedCount ? gs.avgExamR + '%' : '—') + '</div>' +
        '<div class="metric-sub">高稳词 (考场R≥90%): ' + gs.examStrongCount + ' 词</div>' +
      '</div>' +
      '<div class="metric-card">' +
        '<div class="metric-lbl"><span>先筛后背 &amp; 盲区</span><span>总词池 ' + gs.totalCorpus + '</span></div>' +
        '<div class="metric-val purple">' + gs.archived + '</div>' +
        '<div class="metric-sub">已归档秒过 · 水蛭盲区 ' + gs.leeches + ' 词</div>' +
      '</div>';
  }

  function syncSettingsUI() {
    qs('#cfg-retention').value = String(store.settings.requestRetention || 0.92);
    qs('#cfg-quota').value = String(store.settings.dailyNewQuota || 100);
    qs('#cfg-priority').value = store.settings.priorityMode || 'core3';
    qs('#cfg-rate').value = String(store.settings.audioRate || 1.25);
    qs('#cfg-voice').value = store.settings.audioVoice || 'tts';
  }

  function loadNextCard() {
    if (prefetchTimer) { clearTimeout(prefetchTimer); prefetchTimer = null; }
    renderReviewMetrics();
    const stage = qs('#fsrs-stage');
    if (!stage) return;

    if (!queue.length) {
      currentItem = null;
      Sync.clearSessionCache();
      stage.innerHTML =
        '<div class="empty-card">' +
          '<h3>🎉 今日 FSRS 听写队列已全部清空！</h3>' +
          '<p>所有到期复习词和今日新词配额都已完成。你可以再抽 20 个新词冲刺，或者去「顽固盲区池」清剿错词。</p>' +
          '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">' +
            '<button class="btn btn-primary" id="empty-extra-btn">+ 再抽 20 个新词继续</button>' +
            '<button class="btn btn-ghost" id="empty-leech-btn">去顽固盲区池看看</button>' +
          '</div>' +
        '</div>';
      const eb = qs('#empty-extra-btn');
      if (eb) eb.onclick = function () { extraNewQuota += 20; buildTodayQueue(); };
      const lb = qs('#empty-leech-btn');
      if (lb) lb.onclick = function () { switchScreen('leech'); };
      return;
    }

    currentItem = queue[0];
    cardPhase = 'ask';
    cardReplays = 0;
    cardHintUsed = false;
    cardAudioStartMs = 0;
    cardFirstKeyMs = 0;
    cardBackspaces = 0;
    cardGradedOnSubmit = false;
    lastCardEval = null;
    lastCardTelemetry = null;
    cardStartMs = Date.now();
    renderCurrentCard();
    playCurrentCardAudio(false);

    if (queue.length > 1) {
      const nextWords = queue.slice(1, 4).map(function (it) { return it.w; }).filter(Boolean);
      const vMode = store.settings.audioVoice || 'tts';
      prefetchTimer = setTimeout(function () {
        nextWords.forEach(function (nw) {
          AudioEng.prefetch(nw, vMode);
        });
      }, 350);
    }
  }

  function playCurrentCardAudio(isManual) {
    if (!currentItem) return;
    if (isManual) cardReplays++;
    AudioEng.speak(currentItem.w, {
      rate: store.settings.audioRate || 1.25,
      voice: store.settings.audioVoice || 'tts',
      onStart: function () {
        if (!isManual && cardAudioStartMs === 0) {
          cardAudioStartMs = Date.now();
        }
      }
    }).then(function (ok) {
      if (ok && (store.settings.audioVoice === 'aistudio' || store.settings.audioVoice === 'kokoro') && ghCfg.token && ghCfg.syncAudio) {
        scheduleAudioCloudSync(6000);
      }
    });
  }

  let regenBusy = false;

  async function regenerateCurrentAudio() {
    if (!currentItem || regenBusy) return;
    if (typeof AudioEng.regenerateAudio !== 'function') return;
    regenBusy = true;
    const statusEl = qs('#card-audio-status');
    const setStatus = function (msg, color) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.style.color = color;
    };
    try {
      setStatus('🔄 正在重新生成「' + currentItem.w + '」的语音…', 'var(--dim)');
      const res = await AudioEng.regenerateAudio(currentItem.w, store.settings.audioVoice || 'tts');
      setStatus('✓ 已重新生成' + (res && res.source ? ('（' + res.source + '）') : '') + ' · 正在播放', 'var(--green)');
      // 用 speak 直接播放：不算一次「重听」，避免影响熟悉度评分
      AudioEng.speak(currentItem.w, {
        rate: store.settings.audioRate || 1.25,
        voice: store.settings.audioVoice || 'tts'
      });
    } catch (err) {
      setStatus('✗ 重新生成失败：' + ((err && err.message) || err), 'var(--red)');
    } finally {
      regenBusy = false;
    }
  }

  let cardGridResizeTimer = null;

  // 按视口实测给听写卡双栏定高：卡片顶部以下的可用高度即两栏高度，
  // 这样提交前后高度不变，浏览器不会因为内容变长而自动滚动。
  function syncCardGridHeight() {
    if (typeof window === 'undefined') return;
    const grid = qs('.card-grid');
    if (!grid) return;
    if (window.matchMedia && window.matchMedia('(max-width: 1080px)').matches) {
      grid.style.height = '';
      grid.style.removeProperty('--card-grid-h');
      return;
    }
    const top = Math.max(0, grid.getBoundingClientRect().top);
    const avail = Math.floor(window.innerHeight - top - 20);
    const h = Math.max(320, Math.min(520, avail));
    grid.style.height = h + 'px';
  }

  function scheduleSyncCardGridHeight() {
    if (cardGridResizeTimer) clearTimeout(cardGridResizeTimer);
    cardGridResizeTimer = setTimeout(function () {
      cardGridResizeTimer = null;
      syncCardGridHeight();
    }, 120);
  }

  function renderCurrentCard() {
    const stage = qs('#fsrs-stage');
    if (!stage || !currentItem) return;
    const c = currentItem.card;
    const now = Date.now();
    const total = Math.max(queueTotalInitial, queueDone + queue.length);
    const pct = total ? Math.round((queueDone / total) * 100) : 0;

    let statusBadge = '<span class="tag new">新词 · 未测试</span>';
    if (c.st === 1 || c.st === 3) {
      statusBadge = '<span class="tag relearn">回炉重学 · 错 ' + (c.lapses || 1) + ' 次</span>';
    } else if (c.st === 2) {
      const rNow = Math.round(FSRS.retrievability(Math.max(0, (now - c.last) / FSRS.DAY_MS), c.s) * 100);
      const rExam = Math.round(FSRS.examRetrievability(c, now, FSRS.EXAM_DATE_MS) * 100);
      statusBadge = '<span class="tag rev">复习 · 当前R=' + rNow + '% · S=' + c.s.toFixed(1) + '天 · D=' + c.d.toFixed(1) + ' · 1.10预测' + rExam + '%</span>';
    }
    const famMeta = FSRS.getCardFamiliarity(c);
    const famBadge = '<span class="tag fam-badge ' + famMeta.cls + '">熟悉度 ' +
      (c.reps || c.st ? (famMeta.score + '% · ' + famMeta.label) : '未测试') + '</span>';
    const leechBadge = (c.lapses || 0) >= 2 ? '<span class="tag leech">🩸 水蛭词</span>' : '';
    const scopeText = customScopeLabel ? (' · ' + esc(customScopeLabel)) : '';

    let progressStripHtml = '';
    if (c.reps > 0 || c.st > 0) {
      const avgTxt = c.avgMs > 0 ? (' · 均时 ' + (c.avgMs / 1000).toFixed(1) + 's') : '';
      const repTxt = c.replaysTotal > 0 ? (' · 累计重听 ' + c.replaysTotal + ' 次') : '';
      progressStripHtml =
        '<div class="card-progress-strip">' +
          '<div class="fam-bar"><div class="fam-bar-fill ' + famMeta.cls + '" style="width:' + famMeta.score + '%"></div></div>' +
          '<span>已缓存进度：练习 ' + (c.reps || 0) + ' 次 · 失败 ' + (c.lapses || 0) + ' 次 · 连对 ' + (c.streak || 0) + ' 次' + avgTxt + repTxt + '</span>' +
        '</div>';
    }

    stage.innerHTML =
      '<div class="queue-bar">' +
        '<span>已完成 ' + queueDone + ' · 队列剩余 ' + queue.length + scopeText + '</span>' +
        '<div class="queue-rail"><div class="queue-fill" style="width:' + pct + '%"></div></div>' +
        '<span>' + pct + '%</span>' +
      '</div>' +
      '<div class="fsrs-card">' +
        '<div class="card-top">' +
          statusBadge +
          famBadge +
          leechBadge +
          '<span class="tag">Ch ' + esc(currentItem.ch) + '</span>' +
          '<div class="card-top-right">' +
            '<button class="btn btn-ghost btn-sm" id="btn-card-hint" type="button">👁 提示释义 [Alt+H / F1]</button>' +
            '<button class="btn btn-ghost btn-sm" id="btn-card-regen" type="button" title="删掉这条词的本地音频缓存，按当前音源重新合成">🔄 重新生成语音</button>' +
            '<button class="btn btn-ghost btn-sm" id="btn-card-sieve" type="button" title="已经完全反射的简单词直接归档，不占复习配额">⚡ 太熟归档 [Alt+S]</button>' +
          '</div>' +
        '</div>' +
        progressStripHtml +
        '<div class="card-grid">' +
          '<div class="card-main">' +
            '<button class="audio-hero" id="btn-card-play" type="button">' +              '<div class="audio-hero-main">🔊 点击听音拼写 <span style="font-size:12px;color:var(--accent);font-family:var(--mono);">[F2 / Tab]</span></div>' +
              '<div class="audio-hero-sub" id="card-audio-status">倍速 ' + (store.settings.audioRate || 1.25) + 'x · 听到后直接盲打并按 Enter 提交</div>' +
            '</button>' +
            '<div class="hint-box" id="card-hint-box">' +
              (currentItem.p ? '<span class="ipa">/' + esc(currentItem.p) + '/</span>' : '') +
              '<span>' + esc(currentItem.m || '暂无释义') + '</span>' +
            '</div>' +
            '<div class="input-row">' +
              '<input class="spell-input" id="fsrs-input" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="听音盲打拼写（简写/全称与单复数均容错）...">' +
              '<button class="btn btn-primary" id="btn-fsrs-submit" type="button">提交</button>' +
            '</div>' +
            '<div class="kbd-hint">' +
              '<span><kbd>Enter</kbd> 提交 / 确认评分</span>' +
              '<span><kbd>F2</kbd> 或 <kbd>Tab</kbd> 重播</span>' +
              '<span><kbd>Alt+H</kbd> / <kbd>F1</kbd> / <kbd>?</kbd> 提示释义</span>' +
              '<span><kbd>1</kbd>~<kbd>4</kbd> 直接评分（输入时可用）</span>' +
              '<span><kbd>Alt+S</kbd> 秒过归档</span>' +
            '</div>' +
            '<div class="card-main-actions" id="fsrs-actions"></div>' +
          '</div>' +
          '<div class="card-side">' +
            '<div class="card-side-placeholder" id="card-side-holder">' +
              '<div class="csh-title">📋 解析区</div>' +
              '<div>提交后这里显示：正确拼写 · 音标 · 释义 · 逐字符纠错 · 熟悉度变化 · 助记笔记</div>' +
              '<div style="color:var(--dim);">左栏只保留听音与评分，所以提交时页面不会往下跳。</div>' +
            '</div>' +
            '<div class="feedback-box" id="fsrs-feedback"></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    AudioEng.setStatusHandler(function (msg, isErr) {
      const st = qs('#card-audio-status');
      if (st) {
        st.textContent = msg;
        st.style.color = isErr ? 'var(--red)' : 'var(--dim)';
      }
    });

    qs('#btn-card-play').onclick = function () { playCurrentCardAudio(true); qs('#fsrs-input').focus(); };
    const regenBtn = qs('#btn-card-regen');
    if (regenBtn) regenBtn.onclick = function () { regenerateCurrentAudio(); };
    qs('#btn-card-hint').onclick = toggleHint;
    qs('#btn-card-sieve').onclick = quickArchiveCurrent;
    qs('#btn-fsrs-submit').onclick = submitCurrentAnswer;

    const inp = qs('#fsrs-input');
    inp.addEventListener('keydown', function (e) {
      if (cardPhase !== 'ask' || e.isComposing) return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        cardBackspaces++;
      } else if (!cardFirstKeyMs && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !parseGradeKey(e) && e.key !== '?' && e.key !== '？') {
        cardFirstKeyMs = Date.now();
      }
    });
    inp.focus();
    syncCardGridHeight();
  }

  function toggleHint() {
    const hb = qs('#card-hint-box');
    if (!hb) return;
    cardHintUsed = true;
    hb.classList.toggle('on');
    const inp = qs('#fsrs-input');
    if (inp && cardPhase === 'ask') inp.focus();
  }

  function quickArchiveCurrent() {
    if (!currentItem) return;
    const now = Date.now();
    const isNew = !currentItem.card.st;
    store.cards[currentItem.key] = FSRS.archiveCard(currentItem.card, now);
    recordDailyActivity(isNew, true);
    persistStore(false);
    queue.shift();
    queueDone++;
    saveActiveSession();
    loadNextCard();
  }

  function renderDiffHtml(diff) {
    const typedHtml = diff.typedSegs.length
      ? diff.typedSegs.map(function (s) {
          return '<span class="' + (s.cls === 'ok' ? 'ch-ok' : 'ch-extra') + '">' + esc(s.ch) + '</span>';
        }).join('')
      : '<span style="color:var(--dim);font-style:italic;">（未输入）</span>';
    const targetHtml = diff.targetSegs.map(function (s) {
      return '<span class="' + (s.cls === 'ok' ? 'ch-ok' : 'ch-miss') + '">' + esc(s.ch) + '</span>';
    }).join('');
    return '<div class="diff-wrap">' +
      '<div class="diff-line"><span class="diff-lbl">你的拼写</span>' + typedHtml + '</div>' +
      '<div class="diff-line"><span class="diff-lbl">标准拼写</span>' + targetHtml + '</div>' +
    '</div>';
  }

  function renderFamEvalHtml(evalRes, savedNotice) {
    const deltaSign = evalRes.delta > 0 ? ('+' + evalRes.delta) : String(evalRes.delta);
    const deltaCls = evalRes.delta > 0 ? 'up' : (evalRes.delta < 0 ? 'down' : 'flat');
    const chips = evalRes.reasons.map(function (r) {
      return '<span class="fam-reason-chip">' + esc(r) + '</span>';
    }).join('');
    return '<div class="fam-eval-panel">' +
      '<div class="fam-eval-top">' +
        '<span class="tag fam-badge ' + evalRes.cls + '">综合熟悉度 ' + evalRes.score + '/100 · ' + evalRes.label + '</span>' +
        '<span class="fam-delta ' + deltaCls + '">变化 ' + deltaSign + '</span>' +
        '<div class="fam-bar"><div class="fam-bar-fill ' + evalRes.cls + '" style="width:' + evalRes.score + '%"></div></div>' +
        (savedNotice ? '<span style="margin-left:auto;font-size:11px;color:var(--green);font-family:var(--mono);">' + esc(savedNotice) + '</span>' : '') +
      '</div>' +
      '<div class="fam-reasons">' + chips + '</div>' +
    '</div>';
  }

  function submitCurrentAnswer() {
    if (!currentItem || cardPhase !== 'ask') return;
    const inp = qs('#fsrs-input');
    const typed = inp ? inp.value : '';
    const now = Date.now();
    const baseMs = (cardAudioStartMs > 0 && (!cardFirstKeyMs || cardAudioStartMs <= cardFirstKeyMs))
      ? cardAudioStartMs
      : (cardFirstKeyMs || cardStartMs);
    const durationMs = Math.max(200, now - baseMs);
    const thinkMs = (cardAudioStartMs > 0 && cardFirstKeyMs >= cardAudioStartMs)
      ? (cardFirstKeyMs - cardAudioStartMs)
      : 0;
    const diag = FSRS.diagnoseSpelling(typed, currentItem.w, currentItem.ch);
    const fb = qs('#fsrs-feedback');
    if (!fb) return;
    const sideHolder = qs('#card-side-holder');
    if (sideHolder) sideHolder.style.display = 'none';

    inp.readOnly = true;
    qs('#btn-fsrs-submit').disabled = true;

    const cleanLen = FSRS.primaryAnswerForm(currentItem.w).length;
    const evalRes = FSRS.evaluateFamiliarity({
      ok: diag.ok,
      durationMs: durationMs,
      thinkMs: thinkMs,
      replays: cardReplays,
      backspaces: cardBackspaces,
      hintUsed: cardHintUsed,
      wordLen: cleanLen,
      prevCard: currentItem.card
    });
    lastCardEval = evalRes;
    lastCardTelemetry = {
      ok: diag.ok,
      durationMs: durationMs,
      replays: cardReplays,
      backspaces: cardBackspaces,
      hintUsed: cardHintUsed,
      famScore: evalRes.score
    };

    const existingNote = currentItem.card.note || '';
    const revealHtml =
      '<div class="word-reveal-card">' +
        '<div class="wr-line">' +
          '<span class="wr-label">英文</span>' +
          '<span class="word-reveal-main">' + esc(currentItem.w) + '</span>' +
          '<button class="btn btn-ghost btn-sm" id="btn-reveal-play" type="button">🔊 听读音</button>' +
          '<button class="btn btn-ghost btn-sm" id="btn-reveal-regen" type="button" title="重新合成这条音频">🔄 重生成</button>' +
        '</div>' +
        '<div class="wr-line">' +
          '<span class="wr-label">读音</span>' +
          '<span class="ipa">' + (currentItem.p ? '/' + esc(currentItem.p) + '/' : '暂无音标') + '</span>' +
        '</div>' +
        '<div class="wr-line">' +
          '<span class="wr-label">翻译</span>' +
          '<span class="word-reveal-mean">' + esc(currentItem.m || '暂无释义') + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="note-row">' +
        '<input class="note-input" id="fsrs-note-inp" value="' + esc(existingNote) + '" placeholder="💡 最小信息助记笔记（例：双c双m / 注意-s复数）...">' +
        '<button class="btn btn-ghost btn-sm" id="btn-save-note" type="button">保存助记</button>' +
      '</div>';

    if (diag.ok) {
      cardPhase = 'feedback-ok';
      inp.classList.add('ok');
      const reqR = Number(store.settings.requestRetention) || 0.92;
      const previews = FSRS.previewGrades(currentItem.card, now, reqR);
      recommendedGrade = evalRes.grade;

      const sec = (durationMs / 1000).toFixed(1);
      const speedText = recommendedGrade === 4
        ? ('⚡ ' + sec + 's 肌肉反射 · 建议秒杀')
        : (recommendedGrade === 2 ? ('⏱ ' + sec + 's 略慢/重听/修改多 · 建议吃力') : ('✓ ' + sec + 's 流畅拼写 · 建议良好'));

      fb.innerHTML =
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">' +
          '<span class="latency-badge">' + speedText + '</span>' +
          (diag.softNote ? '<span class="tag" style="color:var(--green);border-color:var(--green);">✓ ' + esc(diag.softNote) + '</span>' : '') +
          (cardReplays > 0 ? '<span class="tag">重听 ' + cardReplays + ' 次</span>' : '') +
          (cardBackspaces >= 2 ? '<span class="tag">退格 ' + cardBackspaces + ' 次</span>' : '') +
        '</div>' +
        renderFamEvalHtml(evalRes, '') +
        revealHtml;
      const actions = qs('#fsrs-actions');
      if (actions) actions.innerHTML = '<div class="grade-grid">' +
          '<button class="grade-btn g1' + (recommendedGrade === 1 ? ' rec' : '') + '" data-grade="1" type="button">' +
            (recommendedGrade === 1 ? '<span class="rec-badge">推荐</span>' : '') +
            '<div class="grade-title">[1] 重来</div><div class="grade-ivl">' + previews[1].label + '</div>' +
          '</button>' +
          '<button class="grade-btn g2' + (recommendedGrade === 2 ? ' rec' : '') + '" data-grade="2" type="button">' +
            (recommendedGrade === 2 ? '<span class="rec-badge">推荐</span>' : '') +
            '<div class="grade-title">[2] 吃力</div><div class="grade-ivl">' + previews[2].label + '</div>' +
          '</button>' +
          '<button class="grade-btn g3' + (recommendedGrade === 3 ? ' rec' : '') + '" data-grade="3" type="button">' +
            (recommendedGrade === 3 ? '<span class="rec-badge">推荐</span>' : '') +
            '<div class="grade-title">[3] 良好</div><div class="grade-ivl">' + previews[3].label + '</div>' +
          '</button>' +
          '<button class="grade-btn g4' + (recommendedGrade === 4 ? ' rec' : '') + '" data-grade="4" type="button">' +
            (recommendedGrade === 4 ? '<span class="rec-badge">推荐</span>' : '') +
            '<div class="grade-title">[4] 秒杀</div><div class="grade-ivl">' + previews[4].label + '</div>' +
          '</button>' +
          '<button class="grade-btn ga" id="btn-grade-archive" type="button">' +
            '<div class="grade-title">[A] 归档</div><div class="grade-ivl">永久跳过</div>' +
          '</button>' +
        '</div>';
      fb.classList.add('on');
      bindNoteHandler();
      qsa('.grade-btn[data-grade]').forEach(function (b) {
        b.onclick = function () { applyGrade(parseInt(b.dataset.grade, 10)); };
      });
      const archBtn = qs('#btn-grade-archive');
      if (archBtn) archBtn.onclick = quickArchiveCurrent;
      inp.blur();
    } else {
      cardPhase = 'feedback-err';
      inp.classList.add('err');
      // Persist error + familiarity drop immediately so closing/refreshing mid-retype never loses progress
      const c = currentItem.card;
      const isNew = !c.st;
      c.lastTyped = typed.trim();
      const tagSet = new Set([...(c.errTags || []), ...diag.tags]);
      c.errTags = Array.from(tagSet);
      const reqR = Number(store.settings.requestRetention) || 0.92;
      const res = FSRS.reviewCard(c, 1, now, reqR, lastCardTelemetry);
      currentItem.card = res.card;
      store.cards[currentItem.key] = res.card;
      recordDailyActivity(isNew, false);
      persistStore(false);
      cardGradedOnSubmit = true;
      renderReviewMetrics();

      const tagsHtml = diag.tags.map(function (t) { return '<span class="diag-tag">⚠️ ' + esc(t) + '</span>'; }).join('');
      fb.innerHTML =
        renderDiffHtml(diag.diff) +
        '<div class="diag-tags">' + tagsHtml + '</div>' +
        renderFamEvalHtml(evalRes, '✓ 本词熟悉度与失败进度已自动缓存') +
        revealHtml;
      const errActions = qs('#fsrs-actions');
      if (errActions) {
        errActions.innerHTML =
          '<div class="retype-box">' +
            '<div class="retype-title">✍️ 强制肌肉纠错：请盲打一遍正确拼写后按 Enter（本词将在 5 词后再次抽测）</div>' +
            '<div class="input-row" style="margin-bottom:0;">' +
              '<input class="spell-input" id="fsrs-retype" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="照着正确拼写敲一遍...">' +
              '<button class="btn btn-ghost btn-sm" id="btn-retype-skip" type="button">直接进入下一词</button>' +
            '</div>' +
          '</div>';
      }
      fb.classList.add('on');
      bindNoteHandler();
      playCurrentCardAudio(false);

      const retype = qs('#fsrs-retype');
      const skipBtn = qs('#btn-retype-skip');
      if (skipBtn) skipBtn.onclick = function () { applyGrade(1); };
      if (retype) {
        retype.focus();
        retype.addEventListener('keydown', function (e) {
          if (e.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (FSRS.isSpellingMatch(retype.value, currentItem.w)) {
              applyGrade(1);
            } else {
              retype.style.borderColor = 'var(--red)';
              retype.value = '';
              retype.placeholder = '拼写还不对，请再对照敲一遍: ' + FSRS.primaryAnswerForm(currentItem.w);
            }
          }
        });
      }
    }
  }

  function bindNoteHandler() {
    const revPlayBtn = qs('#btn-reveal-play');
    if (revPlayBtn) {
      revPlayBtn.onclick = function () {
        playCurrentCardAudio(false);
      };
    }
    const revRegenBtn = qs('#btn-reveal-regen');
    if (revRegenBtn) {
      revRegenBtn.onclick = function () {
        regenerateCurrentAudio();
      };
    }
    const noteInp = qs('#fsrs-note-inp');
    const saveBtn = qs('#btn-save-note');
    if (!noteInp || !saveBtn) return;
    const saveFn = function () {
      if (!currentItem) return;
      currentItem.card.note = noteInp.value.trim();
      currentItem.card.noteUpdatedAt = Date.now();
      store.cards[currentItem.key] = currentItem.card;
      persistStore(false);
      saveBtn.textContent = '✓ 已保存';
      setTimeout(function () { if (saveBtn) saveBtn.textContent = '保存助记'; }, 1200);
    };
    saveBtn.onclick = saveFn;
    noteInp.addEventListener('change', saveFn);
  }

  function parseGradeKey(e) {
    if (!e || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return 0;
    const k = String(e.key || '');
    if (k === '1' || k === '2' || k === '3' || k === '4') return parseInt(k, 10);
    const c = String(e.code || '');
    if (c === 'Digit1' || c === 'Numpad1') return 1;
    if (c === 'Digit2' || c === 'Numpad2') return 2;
    if (c === 'Digit3' || c === 'Numpad3') return 3;
    if (c === 'Digit4' || c === 'Numpad4') return 4;
    return 0;
  }

  function quickGradeFromAsk(grade) {
    if (!currentItem || cardPhase !== 'ask') return;
    const inp = qs('#fsrs-input');
    const typed = inp ? inp.value : '';
    if (grade === 1 && !FSRS.isSpellingMatch(typed, currentItem.w)) {
      submitCurrentAnswer();
      return;
    }
    const now = Date.now();
    const baseMs = (cardAudioStartMs > 0 && (!cardFirstKeyMs || cardAudioStartMs <= cardFirstKeyMs))
      ? cardAudioStartMs
      : (cardFirstKeyMs || cardStartMs);
    const durationMs = Math.max(200, now - baseMs);
    const thinkMs = (cardAudioStartMs > 0 && cardFirstKeyMs >= cardAudioStartMs)
      ? (cardFirstKeyMs - cardAudioStartMs)
      : 0;
    const cleanLen = FSRS.primaryAnswerForm(currentItem.w).length;
    const evalRes = FSRS.evaluateFamiliarity({
      ok: grade > 1,
      durationMs: durationMs,
      thinkMs: thinkMs,
      replays: cardReplays,
      backspaces: cardBackspaces,
      hintUsed: cardHintUsed,
      wordLen: cleanLen,
      prevCard: currentItem.card
    });
    lastCardEval = evalRes;
    lastCardTelemetry = {
      ok: grade > 1,
      durationMs: durationMs,
      replays: cardReplays,
      backspaces: cardBackspaces,
      hintUsed: cardHintUsed,
      famScore: evalRes.score
    };
    applyGrade(grade);
  }

  function applyGrade(grade) {
    if (!currentItem) return;
    let updatedCard = currentItem.card;
    if (!(cardGradedOnSubmit && grade === 1)) {
      const now = Date.now();
      const isNew = !currentItem.card.st;
      const reqR = Number(store.settings.requestRetention) || 0.92;
      const res = FSRS.reviewCard(currentItem.card, grade, now, reqR, lastCardTelemetry);
      updatedCard = res.card;
      store.cards[currentItem.key] = updatedCard;
      recordDailyActivity(isNew, grade > 1);
      persistStore(false);
    }

    const finished = queue.shift();
    if (grade === 1) {
      // Intra-session re-queue with randomized spacing (4-7 cards later)
      finished.card = updatedCard;
      const offset = 4 + Math.floor(Math.random() * 4);
      const insertPos = Math.min(offset, queue.length);
      queue.splice(insertPos, 0, finished);
    } else {
      queueDone++;
    }
    saveActiveSession();
    loadNextCard();
  }

  // ── CHAPTERS & BATCH DICTATION ──
  function getChapterStats(ch) {
    const list = VOCAB[ch] || [];
    const now = Date.now();
    const todayEnd = FSRS.startOfLocalDay(now) + FSRS.DAY_MS - 1;
    let arch = 0, rev = 0, due = 0, fresh = 0, famSum = 0, studied = 0;
    const seen = new Set();
    list.forEach(function (w) {
      const k = FSRS.wordKey(w.w);
      if (seen.has(k)) return;
      seen.add(k);
      const c = store.cards[k];
      if (!c || c.st === 0) {
        fresh++;
      } else {
        studied++;
        famSum += FSRS.getCardFamiliarity(c).score;
        if (c.st === 4) arch++;
        else if (c.st === 1 || c.st === 3 || c.due <= todayEnd) due++;
        else rev++;
      }
    });
    const total = seen.size || 1;
    const avgFam = studied ? Math.round(famSum / studied) : 0;
    return { total: total, rawLen: list.length, arch: arch, rev: rev, due: due, fresh: fresh, studied: studied, avgFam: avgFam };
  }

  function renderChapters() {
    const home = qs('#chapters-home');
    const batch = qs('#batch-view');
    if (!home || !batch) return;
    if (batchState) {
      home.style.display = 'none';
      batch.style.display = 'block';
      renderBatchDictation();
      return;
    }
    home.style.display = 'block';
    batch.style.display = 'none';

    let html = '';
    CHAPTER_GROUPS.forEach(function (g) {
      const chs = Object.keys(VOCAB).filter(g.match);
      html += '<div class="group-hdr">' +
        '<h2>' + esc(g.title) + '</h2>' +
        '<span class="group-badge">' + esc(g.badge) + '</span>' +
        '<span class="group-desc">' + esc(g.desc) + '</span>' +
      '</div><div class="chap-grid">';

      chs.forEach(function (ch) {
        const st = getChapterStats(ch);
        const pArch = (st.arch / st.total * 100).toFixed(1);
        const pRev = (st.rev / st.total * 100).toFixed(1);
        const pDue = (st.due / st.total * 100).toFixed(1);
        html +=
          '<div class="chap-card">' +
            '<div class="chap-top">' +
              '<span class="chap-name">Ch ' + esc(ch) + '</span>' +
              '<span class="chap-cnt">' + st.rawLen + ' 词</span>' +
            '</div>' +
            '<div class="chap-bar">' +
              '<div class="bar-arch" style="width:' + pArch + '%"></div>' +
              '<div class="bar-rev" style="width:' + pRev + '%"></div>' +
              '<div class="bar-due" style="width:' + pDue + '%"></div>' +
            '</div>' +
            '<div class="chap-meta">' +
              '<span>已学 ' + (st.arch + st.rev + st.due) + '/' + st.total + (st.studied ? ' · 熟悉 ' + st.avgFam + '%' : '') + '</span>' +
              '<span>待复习 ' + st.due + '</span>' +
            '</div>' +
            '<div class="chap-btns">' +
              '<button class="btn btn-primary" data-fsrs-chap="' + esc(ch) + '">🧠 FSRS抽取</button>' +
              '<button class="btn btn-ghost" data-seq-chap="' + esc(ch) + '">✍️ 顺序</button>' +
              '<button class="btn btn-ghost" data-shuf-chap="' + esc(ch) + '">🎲 乱序</button>' +
            '</div>' +
          '</div>';
      });
      html += '</div>';
    });
    home.innerHTML = html;

    qsa('[data-fsrs-chap]').forEach(function (b) {
      b.onclick = function () {
        switchScreen('review');
        buildTodayQueue({ onlyChap: b.dataset.fsrsChap });
      };
    });
    qsa('[data-seq-chap]').forEach(function (b) {
      b.onclick = function () { startBatchDictation(b.dataset.seqChap, false); };
    });
    qsa('[data-shuf-chap]').forEach(function (b) {
      b.onclick = function () { startBatchDictation(b.dataset.shufChap, true); };
    });
  }

  function shuffleArr(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function startBatchDictation(chap, doShuffle) {
    stopBatchBlock();
    const raw = (VOCAB[chap] || []).slice();
    const words = doShuffle ? shuffleArr(raw) : raw;
    batchState = {
      chap: chap,
      words: words,
      shuffle: !!doShuffle,
      values: words.map(function () { return ''; }),
      replays: words.map(function () { return 0; }),
      backspaces: words.map(function () { return 0; }),
      graded: null,
      blockRunning: false,
      blockTimer: null,
      activeIdx: 0,
      alignHist: []
    };
    renderChapters();
  }

  function stopBatchBlock() {
    AudioEng.stop();
    if (batchState && batchState.blockTimer) {
      clearTimeout(batchState.blockTimer);
      batchState.blockTimer = null;
    }
    if (batchState) batchState.blockRunning = false;
  }

  function renderBatchDictation() {
    const box = qs('#batch-view');
    if (!box || !batchState) return;
    const rowsHtml = batchState.words.map(function (w, i) {
      const g = batchState.graded ? batchState.graded[i] : null;
      const cls = g ? (g.ok ? 'ok' : 'err') : '';
      const ans = g ? (esc(w.w) + (w.p ? ' /' + esc(w.p) + '/' : '') + (w.m ? ' · ' + esc(w.m) : '')) : '';
      const ico = g ? (g.ok ? '✓' : '✗') : '';
      return '<div class="b-row' + (i === batchState.activeIdx ? ' active' : '') + '" id="brow-' + i + '">' +
        '<button class="btn btn-ghost btn-sm" type="button" data-bplay="' + i + '" style="padding:2px 6px;">🔊</button>' +
        '<div class="b-num">' + (i + 1) + '</div>' +
        '<input class="b-inp ' + cls + '" id="binp-' + i + '" data-bidx="' + i + '" value="' + esc(batchState.values[i]) + '" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">' +
        '<div class="b-ans ' + (g && g.ok ? 'ok' : '') + '" title="' + ans + '">' + ans + '</div>' +
        '<div style="text-align:center;font-family:var(--mono);color:' + (g && g.ok ? 'var(--green)' : 'var(--red)') + ';">' + ico + '</div>' +
      '</div>';
    }).join('');

    const summary = batchState.graded
      ? ('正确 ' + batchState.graded.filter(function (x) { return x.ok; }).length + ' / ' + batchState.words.length)
      : ('共 ' + batchState.words.length + ' 词 · 倍速 ' + (store.settings.audioRate || 1.25) + 'x');

    box.innerHTML =
      '<div class="batch-panel">' +
        '<div class="batch-head">' +
          '<button class="btn btn-ghost btn-sm" id="btn-batch-back">← 返回章节</button>' +
          '<strong>Ch ' + esc(batchState.chap) + (batchState.shuffle ? ' · 乱序' : ' · 顺序') + '</strong>' +
          '<span style="font-family:var(--mono);font-size:12px;color:var(--dim);">' + summary + '</span>' +
          '<div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button class="btn btn-ghost btn-sm" id="btn-batch-block">' + (batchState.blockRunning ? '⏹ 停止连播' : '▶ 自动连播') + '</button>' +
            '<button class="btn btn-ghost btn-sm" id="btn-batch-gap" title="当前行及后面下移一格">插空</button>' +
            '<button class="btn btn-ghost btn-sm" id="btn-batch-up" title="当前行删除并上移一格">上移</button>' +
          '</div>' +
        '</div>' +
        '<div class="batch-rows">' + rowsHtml + '</div>' +
        '<div class="batch-foot">' +
          '<span style="font-size:12px;color:var(--dim);flex:1;">Enter 跳下一格并自动发音 · 提交后错词与正确词将自动同步进 FSRS 记忆库</span>' +
          '<button class="btn btn-primary" id="btn-batch-grade">批改并同步到 FSRS</button>' +
        '</div>' +
      '</div>';

    qs('#btn-batch-back').onclick = function () { stopBatchBlock(); batchState = null; renderChapters(); };
    qs('#btn-batch-block').onclick = toggleBatchBlock;
    qs('#btn-batch-gap').onclick = batchInsertGap;
    qs('#btn-batch-up').onclick = batchShiftUp;
    qs('#btn-batch-grade').onclick = gradeBatchAndSync;

    qsa('[data-bplay]').forEach(function (b) {
      b.onclick = function () {
        const idx = parseInt(b.dataset.bplay, 10);
        batchState.activeIdx = idx;
        if (batchState.replays) batchState.replays[idx] = (batchState.replays[idx] || 0) + 1;
        AudioEng.speak(batchState.words[idx].w, { rate: store.settings.audioRate || 1.25, voice: store.settings.audioVoice || 'tts' });
        const inp = qs('#binp-' + idx);
        if (inp) inp.focus();
      };
    });

    qsa('.b-inp').forEach(function (inp) {
      const idx = parseInt(inp.dataset.bidx, 10);
      inp.addEventListener('input', function () { batchState.values[idx] = inp.value; });
      inp.addEventListener('focus', function () {
        batchState.activeIdx = idx;
        qsa('.b-row').forEach(function (r) { r.classList.remove('active'); });
        const row = qs('#brow-' + idx);
        if (row) row.classList.add('active');
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Backspace' || e.key === 'Delete') {
          if (batchState.backspaces) batchState.backspaces[idx] = (batchState.backspaces[idx] || 0) + 1;
        } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = idx + 1;
          if (next < batchState.words.length) {
            const ni = qs('#binp-' + next);
            if (ni) {
              ni.focus();
              ni.scrollIntoView({ block: 'center', behavior: 'smooth' });
              AudioEng.speak(batchState.words[next].w, { rate: store.settings.audioRate || 1.25, voice: store.settings.audioVoice || 'tts' });
            }
          }
        } else if (e.key === 'ArrowUp' && idx > 0) {
          e.preventDefault();
          const pi = qs('#binp-' + (idx - 1));
          if (pi) pi.focus();
        } else if (e.key === 'F2') {
          e.preventDefault();
          if (batchState.replays) batchState.replays[idx] = (batchState.replays[idx] || 0) + 1;
          AudioEng.speak(batchState.words[idx].w, { rate: store.settings.audioRate || 1.25, voice: store.settings.audioVoice || 'tts' });
        }
      });
    });

    const cur = qs('#binp-' + batchState.activeIdx);
    if (cur) cur.focus();
  }

  function batchInsertGap() {
    if (!batchState) return;
    const idx = batchState.activeIdx;
    for (let i = batchState.values.length - 1; i > idx; i--) batchState.values[i] = batchState.values[i - 1];
    batchState.values[idx] = '';
    batchState.graded = null;
    renderBatchDictation();
  }

  function batchShiftUp() {
    if (!batchState) return;
    const idx = batchState.activeIdx;
    for (let i = idx; i < batchState.values.length - 1; i++) batchState.values[i] = batchState.values[i + 1];
    batchState.values[batchState.values.length - 1] = '';
    batchState.graded = null;
    renderBatchDictation();
  }

  function toggleBatchBlock() {
    if (!batchState) return;
    if (batchState.blockRunning) {
      stopBatchBlock();
      renderBatchDictation();
      return;
    }
    batchState.blockRunning = true;
    const btn = qs('#btn-batch-block');
    if (btn) btn.textContent = '⏹ 停止连播';
    const step = function (i) {
      if (!batchState || !batchState.blockRunning || i >= batchState.words.length) {
        stopBatchBlock();
        if (batchState) renderBatchDictation();
        return;
      }
      batchState.activeIdx = i;
      const inp = qs('#binp-' + i);
      if (inp) { inp.focus(); inp.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      AudioEng.speak(batchState.words[i].w, { rate: store.settings.audioRate || 1.25, voice: store.settings.audioVoice || 'tts' }).then(function () {
        if (!batchState || !batchState.blockRunning) return;
        batchState.blockTimer = setTimeout(function () { step(i + 1); }, 2000);
      });
    };
    step(batchState.activeIdx);
  }

  function gradeBatchAndSync() {
    if (!batchState) return;
    stopBatchBlock();
    const now = Date.now();
    const reqR = Number(store.settings.requestRetention) || 0.92;
    let correct = 0;
    batchState.graded = batchState.words.map(function (w, i) {
      const typed = batchState.values[i] || '';
      const diag = FSRS.diagnoseSpelling(typed, w.w, batchState.chap);
      const key = FSRS.wordKey(w.w);
      const prev = getOrCreateCard(key);
      const isNew = !prev.st;
      const rep = (batchState.replays && batchState.replays[i]) || 0;
      const bs = (batchState.backspaces && batchState.backspaces[i]) || 0;
      const dur = diag.ok ? 2800 : 4000;
      const ev = FSRS.evaluateFamiliarity({
        ok: diag.ok,
        durationMs: dur,
        replays: rep,
        backspaces: bs,
        hintUsed: false,
        wordLen: FSRS.primaryAnswerForm(w.w).length,
        prevCard: prev
      });
      const telemetry = {
        ok: diag.ok,
        durationMs: dur,
        replays: rep,
        backspaces: bs,
        hintUsed: false,
        famScore: ev.score
      };
      const res = FSRS.reviewCard(prev, diag.ok ? ev.grade : 1, now, reqR, telemetry);
      if (!diag.ok) {
        res.card.lastTyped = typed.trim();
        res.card.errTags = Array.from(new Set([...(prev.errTags || []), ...diag.tags]));
      }
      store.cards[key] = res.card;
      recordDailyActivity(isNew, diag.ok);
      if (diag.ok) correct++;
      return diag;
    });

    const pct = Math.round(correct / (batchState.words.length || 1) * 100);
    store.sessions.push({
      id: new Date(now).toISOString() + '|' + batchState.chap,
      chap: batchState.chap,
      pct: pct,
      correct: correct,
      total: batchState.words.length,
      mode: batchState.shuffle ? 'batch-shuffle' : 'batch',
      date: new Date(now).toISOString()
    });
    persistStore(true);
    renderBatchDictation();
  }

  // ── LEECH LAB ──
  function getLeechCards() {
    const all = Object.keys(store.cards).map(function (rawK) {
      const k = resolveCanonicalWordKey(rawK) || rawK;
      const c = store.cards[rawK];
      const meta = WORD_INDEX.get(k) || { w: c.w || k, p: '', m: '', ch: c.ch || '' };
      return Object.assign({}, meta, { key: k, card: c, fam: FSRS.getCardFamiliarity(c) });
    }).filter(function (x) {
      if (!x.card || x.card.st === 4) return false;
      if (leechFilter === 'lowfam') return x.card.st > 0 && x.fam.score < 50;
      return (x.card.lapses || 0) > 0 || x.card.st === 3 || (x.card.note && x.card.note.trim());
    });

    const filtered = all.filter(function (x) {
      const c = x.card;
      const tags = c.errTags || [];
      if (leechFilter === 'lowfam') return x.fam.score < 50;
      if (leechFilter === 'leech') return (c.lapses || 0) >= 2;
      if (leechFilter === 'plural') return tags.includes('单复数漏错');
      if (leechFilter === 'double') return tags.includes('双写字母');
      if (leechFilter === 'phrase') return tags.includes('吞音/连读短语');
      if (leechFilter === 'noted') return Boolean(c.note && c.note.trim());
      return (c.lapses || 0) > 0 || c.st === 3;
    });

    filtered.sort(function (a, b) {
      if (leechFilter === 'lowfam') {
        return a.fam.score - b.fam.score || (b.card.lapses || 0) - (a.card.lapses || 0);
      }
      return (b.card.lapses || 0) - (a.card.lapses || 0) || a.fam.score - b.fam.score || (b.card.last || 0) - (a.card.last || 0);
    });
    return filtered;
  }

  function renderLeechLab() {
    const fBar = qs('#leech-filters');
    const listEl = qs('#leech-list');
    if (!fBar || !listEl) return;

    const filters = [
      ['all', '全部错词'],
      ['lowfam', '📉 低熟悉度 (<50%)'],
      ['leech', '🩸 水蛭词 (错≥2次)'],
      ['plural', '单复数陷阱'],
      ['double', '双写字母'],
      ['phrase', '吞音/连读短语'],
      ['noted', '含助记笔记']
    ];
    const items = getLeechCards();

    fBar.innerHTML = filters.map(function (f) {
      return '<button class="filter-chip' + (leechFilter === f[0] ? ' on' : '') + '" data-lfilter="' + f[0] + '">' + f[1] + '</button>';
    }).join('') +
      '<button class="btn btn-primary btn-sm" id="btn-drill-leech" style="margin-left:auto;" ' + (items.length ? '' : 'disabled') + '>' +
        '🎯 对当前 ' + items.length + ' 词启动专项清剿' +
      '</button>';

    qsa('[data-lfilter]').forEach(function (b) {
      b.onclick = function () { leechFilter = b.dataset.lfilter; renderLeechLab(); };
    });
    const drillBtn = qs('#btn-drill-leech');
    if (drillBtn) {
      drillBtn.onclick = function () {
        if (!items.length) return;
        switchScreen('review');
        buildTodayQueue({ customKeys: items.map(function (x) { return x.key; }), label: '盲区清剿 (' + items.length + '词)' });
      };
    }

    if (!items.length) {
      listEl.innerHTML = '<div class="empty-card"><h3>暂无此类盲区词</h3><p>做题时答错或熟悉度偏低的词会自动归入此处，并标记错误类型与你的助记笔记。</p></div>';
      return;
    }

    listEl.innerHTML = items.slice(0, 150).map(function (x) {
      const c = x.card;
      const fm = x.fam || FSRS.getCardFamiliarity(c);
      const tags = (c.errTags || []).map(function (t) { return '<span class="diag-tag">' + esc(t) + '</span>'; }).join('');
      const metaBits = [
        '<span class="tag fam-badge ' + fm.cls + '">熟悉度 ' + fm.score + '% · ' + fm.label + '</span>',
        '<span class="tag leech">错 ' + (c.lapses || 0) + ' 次</span>'
      ];
      if (c.avgMs > 0) metaBits.push('<span class="tag">均时 ' + (c.avgMs / 1000).toFixed(1) + 's</span>');
      if (c.replaysTotal > 0) metaBits.push('<span class="tag">重听 ' + c.replaysTotal + ' 次</span>');
      return '<div class="leech-item">' +
        '<div>' +
          '<div class="leech-word">' + esc(x.w) + '</div>' +
          '<div class="leech-sub">' + (x.p ? '/' + esc(x.p) + '/ · ' : '') + esc(x.m) + '</div>' +
          '<div class="leech-sub">Ch ' + esc(x.ch) + (c.lastTyped ? ' · 上次误拼: ' + esc(c.lastTyped) : '') + '</div>' +
        '</div>' +
        '<div class="leech-mid">' +
          '<div class="leech-tags">' +
            metaBits.join('') +
            tags +
          '</div>' +
          '<input class="note-input" data-lnote="' + esc(x.key) + '" value="' + esc(c.note || '') + '" placeholder="添加 1 句助记（自动保存并同步云端）...">' +
        '</div>' +
        '<div style="display:flex;gap:6px;">' +
          '<button class="btn btn-ghost btn-sm" data-lplay="' + esc(x.w) + '">🔊</button>' +
          '<button class="btn btn-ghost btn-sm" data-larch="' + esc(x.key) + '">归档</button>' +
        '</div>' +
      '</div>';
    }).join('');

    qsa('[data-lplay]').forEach(function (b) {
      b.onclick = function () { AudioEng.speak(b.dataset.lplay, { rate: store.settings.audioRate || 1.25, voice: store.settings.audioVoice || 'tts' }); };
    });
    qsa('[data-larch]').forEach(function (b) {
      b.onclick = function () {
        const k = b.dataset.larch;
        store.cards[k] = FSRS.archiveCard(getOrCreateCard(k), Date.now());
        persistStore(false);
        renderLeechLab();
      };
    });
    qsa('[data-lnote]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        const k = inp.dataset.lnote;
        const c = getOrCreateCard(k);
        c.note = inp.value.trim();
        c.noteUpdatedAt = Date.now();
        store.cards[k] = c;
        persistStore(false);
      });
    });
  }

  // ── STATS & CHARTS ──
  function renderStats() {
    const el = qs('#stats-metrics');
    if (!el) return;
    const gs = computeGlobalStats();
    const coverage = Math.round((gs.learnedCount / (gs.totalCorpus || 1)) * 100);
    el.innerHTML =
      '<div class="metric-card"><div class="metric-lbl">语料库覆盖率</div><div class="metric-val accent">' + coverage + '%</div><div class="metric-sub">已接触 ' + gs.learnedCount + ' / ' + gs.totalCorpus + ' 词 · 平均熟悉度 ' + (gs.learnedCount ? gs.avgFam + '%' : '—') + '</div></div>' +
      '<div class="metric-card"><div class="metric-lbl">已归档秒过</div><div class="metric-val purple">' + gs.archived + '</div><div class="metric-sub">已排除的肌肉反射词</div></div>' +
      '<div class="metric-card"><div class="metric-lbl">1.10 考场平均提取率</div><div class="metric-val green">' + (gs.learnedCount ? gs.avgExamR + '%' : '—') + '</div><div class="metric-sub">目标 ≥ 90%</div></div>' +
      '<div class="metric-card"><div class="metric-lbl">顽固水蛭词</div><div class="metric-val yellow">' + gs.leeches + '</div><div class="metric-sub">遗忘 ≥ 2 次需助记</div></div>';

    drawExamChart();
    drawActivityChart();
  }

  function setupCanvas(id) {
    const c = qs('#' + id);
    if (!c) return null;
    const dpr = window.devicePixelRatio || 1;
    const W = c.parentElement.clientWidth - 32 || 420;
    const H = 190;
    c.width = W * dpr;
    c.height = H * dpr;
    c.style.width = W + 'px';
    c.style.height = H + 'px';
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    return { ctx: ctx, W: W, H: H };
  }

  function drawBarChart(canvasId, labels, values, colors, emptyText) {
    const cv = setupCanvas(canvasId);
    if (!cv) return;
    const ctx = cv.ctx, W = cv.W, H = cv.H;
    const maxV = Math.max.apply(null, values.concat([1]));
    const sum = values.reduce(function (a, b) { return a + b; }, 0);
    if (sum === 0 && emptyText) {
      ctx.fillStyle = '#8190a0';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(emptyText, W / 2, H / 2);
      return;
    }
    const padL = 34, padR = 12, padT = 22, padB = 34;
    const cW = W - padL - padR;
    const cH = H - padT - padB;
    const slot = cW / labels.length;
    const barW = Math.min(44, slot * 0.56);

    ctx.strokeStyle = '#1e2a35';
    ctx.beginPath();
    ctx.moveTo(padL, padT + cH);
    ctx.lineTo(padL + cW, padT + cH);
    ctx.stroke();

    labels.forEach(function (lbl, i) {
      const v = values[i];
      const bh = (v / maxV) * cH;
      const x = padL + i * slot + (slot - barW) / 2;
      const y = padT + cH - bh;
      ctx.fillStyle = Array.isArray(colors) ? colors[i] : colors;
      ctx.fillRect(x, y, barW, bh);

      ctx.fillStyle = '#d6e0ea';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      if (v > 0) ctx.fillText(String(v), x + barW / 2, y - 5);

      ctx.fillStyle = '#8190a0';
      ctx.font = '10px sans-serif';
      ctx.fillText(lbl, x + barW / 2, padT + cH + 16);
    });
  }

  function drawExamChart() {
    const now = Date.now();
    const buckets = [0, 0, 0, 0]; // <60, 60-79, 80-89, >=90
    Object.keys(store.cards).forEach(function (rawK) {
      const k = resolveCanonicalWordKey(rawK);
      if (!k) return;
      const c = store.cards[rawK];
      if (!c || !c.st) return;
      const r = FSRS.examRetrievability(c, now, FSRS.EXAM_DATE_MS) * 100;
      if (r >= 90) buckets[3]++;
      else if (r >= 80) buckets[2]++;
      else if (r >= 60) buckets[1]++;
      else buckets[0]++;
    });
    drawBarChart(
      'chart-exam-r',
      ['<60% 危险', '60-79% 巩固', '80-89% 良好', '≥90% 稳拿'],
      buckets,
      ['#f85149', '#d29922', '#4493f8', '#3fb950'],
      '开始听写后将预测你 1.10 考场当天的回忆概率分布'
    );
  }

  function drawActivityChart() {
    const labels = [];
    const values = [];
    const now = Date.now();
    for (let i = 13; i >= 0; i--) {
      const ts = now - i * FSRS.DAY_MS;
      const dk = todayKey(ts);
      const d = new Date(ts);
      labels.push((d.getMonth() + 1) + '/' + d.getDate());
      const log = store.dailyLogs[dk];
      let rev = 0;
      if (log) {
        if (log.devices) {
          Object.keys(log.devices).forEach(function (id) { rev += Number(log.devices[id].reviewed) || 0; });
        } else {
          rev = Number(log.reviewed) || 0;
        }
      }
      values.push(rev);
    }
    drawBarChart('chart-activity', labels, values, '#4493f8', '暂无近 14 天练习记录');
  }

  // ── NAVIGATION & MODALS ──
  function switchScreen(name) {
    activeScreen = name;
    qsa('.screen').forEach(function (s) { s.classList.remove('on'); });
    qsa('.nav-tab').forEach(function (t) { t.classList.remove('on'); });
    const sc = qs('#sc-' + name);
    const tb = qs('#tab-' + name);
    if (sc) sc.classList.add('on');
    if (tb) tb.classList.add('on');
    renderActiveScreen();
    scheduleSyncCardGridHeight();
  }

  function renderActiveScreen() {
    if (activeScreen === 'review') renderReviewMetrics();
    else if (activeScreen === 'chapters') renderChapters();
    else if (activeScreen === 'leech') renderLeechLab();
    else if (activeScreen === 'stats') renderStats();
  }

  function openSyncModal() {
    const modal = qs('#modal-sync');
    if (!modal) return;
    qs('#gh-token-inp').value = ghCfg.token || '';
    const chk = qs('#gh-sync-audio-chk');
    if (chk) chk.checked = ghCfg.syncAudio !== false;
    const curChk = qs('#gh-sync-current-model-chk');
    if (curChk) curChk.checked = ghCfg.syncAudioCurrentOnly !== false;
    const info = qs('#gh-sync-info');
    if (ghCfg.token && ghCfg.gistId) {
      info.style.color = 'var(--green)';
      info.textContent = '已连接账号: ' + (ghCfg.username || 'GitHub') + ' · Gist ID: ' + ghCfg.gistId;
    } else {
      info.style.color = 'var(--dim)';
      info.textContent = '尚未连接 GitHub Gist，当前仅存储在本地浏览器。';
    }
    const audioInfo = qs('#gh-audio-sync-info');
    if (audioInfo) {
      const shards = (store.audioCloud && store.audioCloud.gistIds) ? store.audioCloud.gistIds.length : 0;
      audioInfo.style.color = 'var(--dim)';
      audioInfo.textContent = shards > 0
        ? ('已关联 ' + shards + ' 个云端语音分片 Gist' + (lastCloudAudioCount ? (' · 云端共 ' + lastCloudAudioCount + ' 条') : ''))
        : '开启后，生成的 Gemini TTS 语音会自动压缩分片上传到私有 Gist。';
    }
    modal.classList.add('on');
  }

  function closeSyncModal() {
    const modal = qs('#modal-sync');
    if (modal) modal.classList.remove('on');
  }

  async function refreshAiCacheInfo() {
    const el = qs('#ai-cache-info');
    if (!el) return;
    const h = await AudioEng.getStorageHealth();
    const mb = h.usageBytes > 0 ? ((h.usageBytes / 1048576).toFixed(1) + ' MB') : '';
    const quotaMb = h.quotaBytes > 0 ? ((h.quotaBytes / 1073741824).toFixed(1) + ' GB') : '';
    if (!h.dbOpen) {
      el.style.color = 'var(--red)';
      el.textContent = '⚠️ 本地存储不可用（' + (h.errorName || 'UNKNOWN') + '）：' +
        (h.hint || '音频只存在内存里，刷新后需重新生成') +
        ' · 本次会话内存中 ' + h.memCount + ' 条';
      return;
    }
    el.style.color = '';
    const pBadge = h.persisted ? '🔒 持久存储已锁定 · ' : '💾 ';
    let txt = pBadge + '本地 IndexedDB 已缓存 ' + h.clipCount + ' 条音频' +
      (mb ? ('（占用 ' + mb + (quotaMb ? ' / 配额 ' + quotaMb : '') + '，刷新/重开无需重新生成）') : '（重复复习不消耗任何算力/API额度）');
    if (h.hint) txt += ' · ⚠️ ' + h.hint;
    if (h.errorCount > 0) txt += ' · 本次会话已记录 ' + h.errorCount + ' 次存储异常（未落盘的音频刷新后会重新生成）';
    el.textContent = txt;
  }

  const INIT_UI_KEY = 'ielts_fsrs_init_ui_v1';

  function loadInitUiPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(INIT_UI_KEY) || '{}');
      return {
        scope: raw.scope || 'dual_all',
        provider: raw.provider || 'auto'
      };
    } catch (e) {
      return { scope: 'dual_all', provider: 'auto' };
    }
  }

  function saveInitUiPrefs() {
    try {
      localStorage.setItem(INIT_UI_KEY, JSON.stringify({
        scope: (qs('#ai-init-scope') && qs('#ai-init-scope').value) || 'dual_all',
        provider: (qs('#ai-init-provider') && qs('#ai-init-provider').value) || 'auto'
      }));
    } catch (e) {}
  }

  function applyAiProviderUi() {
    const sel = qs('#ai-provider-sel');
    const provider = sel && (sel.value === 'google' || sel.value === 'aisoui') ? sel.value : 'aisoui';
    const modelSel = qs('#ai-model-sel');
    if (modelSel) {
      let firstVisible = null;
      Array.prototype.forEach.call(modelSel.options, function (opt) {
        const scope = opt.getAttribute('data-provider') || 'any';
        const visible = scope === 'any' || scope === provider;
        opt.hidden = !visible;
        opt.disabled = !visible;
        if (visible && !firstVisible) firstVisible = opt;
      });
      const cur = modelSel.options[modelSel.selectedIndex];
      if (!cur || cur.disabled) {
        const preferred = provider === 'aisoui'
          ? Array.prototype.find.call(modelSel.options, function (o) {
            return o.value === 'gemini-3.8-flash-tts';
          })
          : null;
        const target = preferred || firstVisible;
        if (target) modelSel.value = target.value;
      }
    }
    const keyInp = qs('#ai-key-inp');
    if (keyInp) {
      keyInp.placeholder = provider === 'aisoui'
        ? '粘贴 Aisoui API Key (sk-live-...)'
        : '粘贴 Gemini API Key (AIza...)';
    }
  }

  function refreshCdnAudioStatus(extraMsg) {
    const el = qs('#cdn-audio-status');
    if (!el || typeof AudioEng.getCdnManifestStats !== 'function') return;
    const stats = AudioEng.getCdnManifestStats();
    if (!stats || !stats.loaded || !stats.packCount) {
      el.style.color = 'var(--dim)';
      el.textContent = extraMsg || '🌐 GitHub Pages CDN：当前仓库尚未托管静态音频包（导出压缩包或从 Gist 运行 publish-cdn-audio.mjs 后可全球免 Token 秒加载）';
      return;
    }
    el.style.color = 'var(--green)';
    el.textContent = '🌐 GitHub Pages CDN 已托管 ' + stats.packCount + ' 个分片包（共 ' + stats.totalClips + ' 条 · 含 Gemini 短语 ' + stats.geminiPhraseCount + ' 条 + 单词 ' + stats.singleWordCount + ' 条）' + (extraMsg ? (' · ' + extraMsg) : '');
  }

  function refreshInitScopeLabels() {
    const scopeSel = qs('#ai-init-scope');
    if (!scopeSel) return;
    const allList = getInitWordsList('dual_all');
    let phrases = 0;
    let singles = 0;
    for (let i = 0; i < allList.length; i++) {
      if (AudioEng.isMultiWordPhrase(allList[i].text)) phrases++;
      else singles++;
    }
    const coreCount = getInitWordsList('dual_core').length;
    Array.prototype.forEach.call(scopeSel.options, function (opt) {
      if (opt.value === 'dual_all') opt.textContent = '🚀 全库并行 (短语 ' + phrases + ' + 单词 ' + singles + ' = ' + (phrases + singles) + ' 词)';
      else if (opt.value === 'dual_core') opt.textContent = '⚡ 13天核心3章并行 (Ch5+Ch3+Ch4 共 ' + coreCount + ' 词)';
      else if (opt.value === 'phrases_all') opt.textContent = '✨ 仅全库短语 (≥2词 · ' + phrases + '条)';
      else if (opt.value === 'singles_dict') opt.textContent = '📖 仅全部单词 (' + singles + '词)';
    });
  }

  async function runCdnAudioBoot() {
    if (typeof AudioEng.loadCdnAudioManifest !== 'function') return;
    const manifest = await AudioEng.loadCdnAudioManifest();
    refreshCdnAudioStatus();
    if (!manifest || !manifest.packs || !manifest.packs.length) return;
    const filters = buildCloudAudioSyncFilters();
    let lastRefreshMs = 0;
    try {
      const res = await AudioEng.syncAudioFromCdn({
        priorityKeys: filters.priorityKeys,
        onPackLoaded: function () {
          const nowMs = Date.now();
          if (nowMs - lastRefreshMs >= 800) {
            lastRefreshMs = nowMs;
            refreshAiCacheInfo();
            refreshAiInitBanner();
          }
        },
        onProgress: function (msg) {
          refreshCdnAudioStatus(msg);
        }
      });
      if (res && res.downloaded > 0) {
        await refreshAiCacheInfo();
        await refreshAiInitBanner();
        refreshCdnAudioStatus('本轮秒加载 ' + res.downloaded + ' 条');
      } else {
        refreshCdnAudioStatus('本地已全部就绪');
      }
    } catch (e) {}
  }

  function openAiStudioModal() {
    const modal = qs('#modal-aistudio');
    if (!modal) return;
    const kCfg = AudioEng.loadKokoroConfig();
    if (qs('#kokoro-voice-sel')) qs('#kokoro-voice-sel').value = kCfg.voice || 'bf_emma';
    if (qs('#kokoro-device-sel')) qs('#kokoro-device-sel').value = kCfg.device || 'auto';
    if (qs('#kokoro-workers-sel')) qs('#kokoro-workers-sel').value = String(kCfg.workers || 4);
    if (qs('#kokoro-test-status')) qs('#kokoro-test-status').textContent = '';

    const cfg = AudioEng.loadAiStudioConfig();
    qs('#ai-key-inp').value = cfg.apiKey || '';
    qs('#ai-provider-sel').value = cfg.provider === 'google' ? 'google' : 'aisoui';
    qs('#ai-accent-sel').value = cfg.accent || 'uk';
    qs('#ai-voice-sel').value = cfg.voiceName || 'Kore';
    qs('#ai-model-sel').value = cfg.model || 'gemini-3.8-flash-tts';
    applyAiProviderUi();
    qs('#ai-test-status').textContent = '';
    refreshAiCacheInfo();
    refreshCdnAudioStatus();
    modal.classList.add('on');
  }

  function getActivePhraseProvider() {
    const sel = qs('#ai-init-provider');
    const v = sel ? sel.value : 'auto';
    if (v === 'kokoro' || v === 'aistudio') return v;
    return store.settings.audioVoice === 'kokoro' ? 'kokoro' : 'aistudio';
  }

  function closeAiStudioModal() {
    const modal = qs('#modal-aistudio');
    if (modal) modal.classList.remove('on');
  }

  function getInitWordsList(scope) {
    const list = [];
    const seen = new Set();
    ORDERED_KEYS.forEach(function (k) {
      const meta = WORD_INDEX.get(k);
      if (!meta) return;
      if (scope === 'phrases_core' || scope === 'dual_core') {
        const isCore = meta.chapters.some(function (c) { return c.indexOf('5.') === 0 || c.indexOf('3.') === 0 || c.indexOf('4.') === 0; });
        if (!isCore) return;
      }
      const normText = AudioEng.normalizeTtsText(meta.w);
      if (!normText) return;
      const isPhrase = AudioEng.isMultiWordPhrase(normText);
      if (scope === 'singles_dict' && isPhrase) return;
      if ((scope === 'phrases_all' || scope === 'phrases_core') && !isPhrase) return;
      const lower = normText.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      list.push({ w: meta.w, text: normText, ch: meta.ch });
    });
    return list;
  }

  function formatLaneStatusText(lane, isAi) {
    if (!lane || !lane.enabled) return '当前范围未启用';
    if (lane.status === 'waiting') {
      return '⏱️ 自动重试倒计时 ' + lane.waitSeconds + 's…' + (lane.retryNote ? (' · ' + lane.retryNote) : '');
    }
    if (lane.status === 'fallback') {
      const head = lane.currentWord ? ('🔄 ' + (lane.errorMsg ? '已切词典兜底' : 'Gemini额度已满') + ' · 词典英音兜底中: ' + lane.currentWord) : '🔄 正在用词典/有道英音并行兜底…';
      return head + ' · ' + lane.active + ' 线程';
    }
    if (lane.status === 'quota_daily') {
      const fbCnt = (lane.fallbackCached || 0) + (lane.fallbackReady || 0);
      return fbCnt > 0
        ? ('⚠️ 今日Gemini额度已满 · 已用词典英音兜底 ' + fbCnt + ' 条（有额度后可一键覆盖）')
        : ('⚠️ ' + (lane.errorMsg || '今日配额已满'));
    }
    if (lane.status === 'error') return '✗ ' + (lane.errorMsg || '异常中断');
    if (lane.status === 'paused') return '⏸ 已暂停（可随时断点续传）';
    if (lane.status === 'done') {
      if (!isAi && lane.youdaoReady > 0) {
        return '✓ 完成（本地缓存 ' + lane.cached + ' + 有道直连预热 ' + lane.youdaoReady + '）';
      }
      return '🎉 全部 ' + lane.total + ' 条已永久缓存';
    }
    if (lane.status === 'running') {
      const head = lane.currentWord ? ('正在处理: ' + lane.currentWord + (lane.currentChap ? ' (Ch ' + lane.currentChap + ')' : '')) : '高速处理中…';
      return head + ' · ' + lane.active + '/' + lane.concurrency + ' 线程运行中';
    }
    return '待命';
  }

  async function refreshAiInitBanner() {
    const banner = qs('#ai-init-banner');
    if (!banner) return;
    const st = AudioEng.getCorpusInitState();
    const isShow = store.settings.audioVoice === 'aistudio' || store.settings.audioVoice === 'kokoro' || st.running;
    banner.classList.toggle('on', isShow);
    if (!isShow) return;

    if (st.running || st.status === 'waiting' || st.status === 'paused' || st.status === 'quota_daily' || st.status === 'error' || st.status === 'fallback') {
      updateInitProgressUI(st);
      return;
    }

    const provider = getActivePhraseProvider();
    const isKokoro = provider === 'kokoro';
    const cfg = AudioEng.loadAiStudioConfig();
    const kCfg = AudioEng.loadKokoroConfig();
    const scopeSel = qs('#ai-init-scope');
    const scope = scopeSel ? scopeSel.value : 'dual_all';
    const wordsList = getInitWordsList(scope);
    const keys = await AudioEng.getCachedKeysSet();

    let aiTotal = 0, aiCached = 0, aiFallback = 0;
    let sgTotal = 0, sgCached = 0;
    const singleUseKokoro = isKokoro;
    for (let i = 0; i < wordsList.length; i++) {
      const item = wordsList[i];
      if (AudioEng.isMultiWordPhrase(item.text)) {
        aiTotal++;
        const pKey = isKokoro ? AudioEng.makeKokoroCacheKey(item.text, kCfg) : AudioEng.makeCacheKey(item.text, cfg);
        if (keys.has(pKey)) {
          aiCached++;
        } else if (keys.has(AudioEng.makePhraseFallbackCacheKey(item.text)) || AudioEng.hasPhraseFallbackUrl(item.text)) {
          aiFallback++;
        }
      } else {
        sgTotal++;
        const sKey = singleUseKokoro ? AudioEng.makeKokoroCacheKey(item.text, kCfg) : AudioEng.makeSingleDictCacheKey(item.text);
        if (keys.has(sKey)) sgCached++;
      }
    }

    const total = (aiTotal + sgTotal) || 1;
    const cached = aiCached + sgCached;
    const pct = Math.round((cached / total) * 100);
    const aiPct = aiTotal ? Math.round((aiCached / aiTotal) * 100) : 0;
    const aiFbPct = aiTotal ? Math.min(100 - aiPct, Math.round((aiFallback / aiTotal) * 100)) : 0;
    const sgPct = sgTotal ? Math.round((sgCached / sgTotal) * 100) : 0;
    const aiConc = isKokoro ? String(kCfg.workers || 4) : ((qs('#ai-init-ai-conc') && qs('#ai-init-ai-conc').value) || '6');
    const sgConc = singleUseKokoro ? aiConc : ((qs('#ai-init-single-conc') && qs('#ai-init-single-conc').value) || '12');
    const rtInfo = isKokoro ? AudioEng.getKokoroRuntimeInfo() : null;
    const rtTag = (rtInfo && rtInfo.device) ? (' [' + String(rtInfo.device).toUpperCase() + (rtInfo.dtype ? '·' + rtInfo.dtype : '') + ']') : '';

    const activeModel = cfg.model || 'gemini-3.8-flash-tts';
    const lane1Label = isKokoro
      ? ('🆓 线路1 · Kokoro 短语' + rtTag + ' (' + kCfg.voice + ')')
      : ('✨ 线路1 · ' + activeModel + ' 短语(≥2词)');
    const lane2Label = singleUseKokoro
      ? ('🆓 线路2 · Kokoro 单词' + rtTag)
      : '📖 线路2 · 词典/有道英音 单词';
    if (qs('#banner-ai-label')) qs('#banner-ai-label').textContent = lane1Label;
    if (qs('#modal-ai-label')) qs('#modal-ai-label').textContent = isKokoro ? ('🆓 线路1 · Kokoro 短语' + rtTag) : ('✨ 线路1 · ' + activeModel);
    if (qs('#banner-single-label')) qs('#banner-single-label').textContent = lane2Label;
    if (qs('#modal-single-label')) qs('#modal-single-label').textContent = singleUseKokoro ? ('🆓 线路2 · Kokoro 单词' + rtTag) : '📖 线路2 · 词典/有道单词';

    qs('#banner-init-title').textContent = (isKokoro ? '🆓 Kokoro 全词库永久缓存进度：' : '🚀 双线路并行音源就绪度：') + cached + ' / ' + total + ' 条 (' + pct + '%)';
    qs('#banner-init-fill').style.width = pct + '%';
    qs('#modal-init-fill').style.width = pct + '%';

    let bannerSub = '未填 AI Key 也可先跑「仅全部单词」，或在「音源与并发设置」切换免费 Kokoro';
    if (isKokoro) {
      bannerSub = cached >= total
        ? '✓ 全库短语 + 单词已永久缓存至本地 IndexedDB，刷新/离线直接秒播'
        : ('Kokoro ' + aiConc + ' 线程并行生成短语 + 单词并永久写入本地存储，刷新不丢失');
    } else if (scope === 'singles_dict' || cfg.apiKey) {
      if (cached >= total) {
        bannerSub = '✓ 当前范围全库音源已就绪，离线可秒播';
      } else if (aiFallback > 0) {
        bannerSub = '已由词典/有道英音兜底 ' + aiFallback + ' 条短语；有额度后点击按钮自动用 Gemini 覆盖';
      } else {
        bannerSub = 'AI 短语线 (' + aiConc + '并发) + 词典/有道单词线 (' + sgConc + '并发) 两条线路同时加速';
      }
    }
    qs('#banner-init-sub').textContent = st.storageWarning ? ('⚠️ ' + st.storageWarning) : bannerSub;
    qs('#banner-init-sub').style.color = st.storageWarning ? 'var(--red)' : '';

    if (qs('#banner-ai-fill')) qs('#banner-ai-fill').style.width = aiPct + '%';
    if (qs('#banner-ai-fb-fill')) qs('#banner-ai-fb-fill').style.width = aiFbPct + '%';
    if (qs('#modal-ai-fill')) qs('#modal-ai-fill').style.width = aiPct + '%';
    if (qs('#modal-ai-fb-fill')) qs('#modal-ai-fb-fill').style.width = aiFbPct + '%';
    if (qs('#banner-single-fill')) qs('#banner-single-fill').style.width = sgPct + '%';
    if (qs('#modal-single-fill')) qs('#modal-single-fill').style.width = sgPct + '%';

    const aiMetaTxt = aiTotal
      ? (aiCached + '/' + aiTotal + ' (' + (isKokoro ? 'Kokoro ' : 'AI ') + aiPct + '%' + (aiFallback > 0 ? ' · 兜底 ' + aiFallback : '') + ') · ' + aiConc + '线程')
      : '未启用';
    const sgMetaTxt = sgTotal ? (sgCached + '/' + sgTotal + ' (' + sgPct + '%) · ' + sgConc + '线程') : '未启用';
    if (qs('#banner-ai-meta')) qs('#banner-ai-meta').textContent = aiMetaTxt;
    if (qs('#modal-ai-meta')) qs('#modal-ai-meta').textContent = aiMetaTxt;
    if (qs('#banner-single-meta')) qs('#banner-single-meta').textContent = sgMetaTxt;
    if (qs('#modal-single-meta')) qs('#modal-single-meta').textContent = sgMetaTxt;
    if (qs('#banner-ai-txt')) {
      qs('#banner-ai-txt').textContent = aiTotal
        ? (aiCached >= aiTotal
          ? ('✓ 全部短语已由 ' + (isKokoro ? 'Kokoro' : 'Gemini') + ' 永久缓存')
          : (aiFallback > 0
            ? ('待覆盖 ' + (aiTotal - aiCached) + ' 条（其中 ' + aiFallback + ' 条已有词典兜底可正常听写）')
            : ('待合成 ' + (aiTotal - aiCached) + ' 条短语' + (isKokoro ? '（免费无限额）' : '（额度满时自动词典兜底）'))))
        : '当前范围不含短语';
    }
    if (qs('#modal-ai-txt')) qs('#modal-ai-txt').textContent = qs('#banner-ai-txt') ? qs('#banner-ai-txt').textContent : '';
    if (qs('#banner-single-txt')) qs('#banner-single-txt').textContent = sgTotal ? (sgCached >= sgTotal ? '✓ 全部单词已永久缓存' : '待生成 ' + (sgTotal - sgCached) + ' 个单词（' + (singleUseKokoro ? 'Kokoro 英音' : '词典+有道英音') + '）') : '当前范围不含单词';
    if (qs('#modal-single-txt')) qs('#modal-single-txt').textContent = qs('#banner-single-txt') ? qs('#banner-single-txt').textContent : '';

    const btn = qs('#btn-banner-init');
    if (btn) {
      if (cached >= total) {
        btn.textContent = '✓ 全库已就绪';
      } else if (isKokoro) {
        btn.textContent = '🆓 Kokoro 全词库并行初始化';
      } else if (aiFallback > 0 && aiCached < aiTotal) {
        btn.textContent = '✨ Gemini 覆盖兜底 (' + (aiTotal - aiCached) + '条)';
      } else {
        btn.textContent = '🚀 双线路并行初始化';
      }
      btn.disabled = cached >= total;
    }
    const mTxt = qs('#ai-init-progress-txt');
    if (mTxt) mTxt.textContent = '当前范围内已缓存 ' + cached + ' / ' + total + ' 条' + (aiFallback > 0 ? ('（含词典兜底 ' + aiFallback + ' 条）') : '') + '（本地总缓存 ' + keys.size + ' 条）';
  }

  function updateInitProgressUI(st) {
    const total = st.total || 1;
    const pct = Math.min(100, Math.round((st.cached / total) * 100));
    const bFill = qs('#banner-init-fill');
    const mFill = qs('#modal-init-fill');
    if (bFill) bFill.style.width = pct + '%';
    if (mFill) mFill.style.width = pct + '%';

    const lanes = st.lanes || {};
    const ai = lanes.ai || {};
    const sg = lanes.single || {};
    const isKokoro = ai.provider === 'kokoro';
    const sgKokoro = sg.provider === 'kokoro';
    const backendSuffix = (isKokoro && ai.backend) ? (' [' + ai.backend + ']') : '';
    const activeModel = (AudioEng.loadAiStudioConfig().model) || 'gemini-3.8-flash-tts';
    if (qs('#banner-ai-label')) qs('#banner-ai-label').textContent = isKokoro ? ('🆓 线路1 · Kokoro 短语' + backendSuffix) : ('✨ 线路1 · ' + activeModel + ' 短语(≥2词)');
    if (qs('#modal-ai-label')) qs('#modal-ai-label').textContent = isKokoro ? ('🆓 线路1 · Kokoro 短语' + backendSuffix) : ('✨ 线路1 · ' + activeModel);
    if (qs('#banner-single-label')) qs('#banner-single-label').textContent = sgKokoro ? ('🆓 线路2 · Kokoro 单词' + backendSuffix) : '📖 线路2 · 词典/有道英音 单词';
    if (qs('#modal-single-label')) qs('#modal-single-label').textContent = sgKokoro ? ('🆓 线路2 · Kokoro 单词' + backendSuffix) : '📖 线路2 · 词典/有道单词';
    const aiPct = ai.enabled && ai.total ? Math.min(100, Math.round((ai.cached / ai.total) * 100)) : 0;
    const aiFbCount = ai.enabled ? ((ai.fallbackCached || 0) + (ai.fallbackReady || 0)) : 0;
    const aiFbPct = ai.enabled && ai.total ? Math.min(100 - aiPct, Math.round((aiFbCount / ai.total) * 100)) : 0;
    const sgDoneCount = sg.enabled ? Math.min(sg.total, sg.cached + (sg.youdaoReady || 0)) : 0;
    const sgPct = sg.enabled && sg.total ? Math.min(100, Math.round((sgDoneCount / sg.total) * 100)) : 0;

    if (qs('#banner-ai-fill')) qs('#banner-ai-fill').style.width = aiPct + '%';
    if (qs('#banner-ai-fb-fill')) qs('#banner-ai-fb-fill').style.width = aiFbPct + '%';
    if (qs('#modal-ai-fill')) qs('#modal-ai-fill').style.width = aiPct + '%';
    if (qs('#modal-ai-fb-fill')) qs('#modal-ai-fb-fill').style.width = aiFbPct + '%';
    if (qs('#banner-single-fill')) qs('#banner-single-fill').style.width = sgPct + '%';
    if (qs('#modal-single-fill')) qs('#modal-single-fill').style.width = sgPct + '%';

    const aiMeta = ai.enabled
      ? (ai.cached + '/' + ai.total + ' (' + (isKokoro ? 'Kokoro ' : 'AI ') + aiPct + '%' + (aiFbCount > 0 ? ' · 兜底 ' + aiFbCount : '') + ') · ' + (ai.active || 0) + '/' + (ai.concurrency || 4) + '线程')
      : '未启用';
    const sgMeta = sg.enabled
      ? (sgDoneCount + '/' + sg.total + ' (' + sgPct + '%) · ' + (sg.active || 0) + '/' + (sg.concurrency || 12) + '线程')
      : '未启用';
    if (qs('#banner-ai-meta')) qs('#banner-ai-meta').textContent = aiMeta;
    if (qs('#modal-ai-meta')) qs('#modal-ai-meta').textContent = aiMeta;
    if (qs('#banner-single-meta')) qs('#banner-single-meta').textContent = sgMeta;
    if (qs('#modal-single-meta')) qs('#modal-single-meta').textContent = sgMeta;

    const aiLine = formatLaneStatusText(ai, true);
    const sgLine = formatLaneStatusText(sg, false);
    if (qs('#banner-ai-txt')) qs('#banner-ai-txt').textContent = aiLine;
    if (qs('#modal-ai-txt')) qs('#modal-ai-txt').textContent = aiLine;
    if (qs('#banner-single-txt')) qs('#banner-single-txt').textContent = sgLine;
    if (qs('#modal-single-txt')) qs('#modal-single-txt').textContent = sgLine;

    const speedTxt = st.speedPerMin > 0 ? (' · 约 ' + st.speedPerMin + ' 条/分') : '';
    const bTitle = qs('#banner-init-title');
    if (bTitle) bTitle.textContent = '🚀 双线路并行音源就绪度：' + st.cached + ' / ' + total + ' 条 (' + pct + '%)' + speedTxt;

    let statusLine = '';
    if (st.status === 'fallback') {
      statusLine = '🔄 Gemini 今日额度已满，短语线已切换词典/有道英音并行兜底（恢复额度后点按钮自动覆盖）';
    } else if (st.status === 'running') {
      statusLine = '⚡ 双线并发运行中 · 本轮已缓存 +' + st.sessionAdded + ' 条' + speedTxt;
    } else if (st.status === 'waiting') {
      statusLine = '⏱️ AI 短语线触发 RPM 限频倒计时 ' + st.waitSeconds + 's（单词线正常并行中）';
    } else if (st.status === 'paused') {
      statusLine = '⏸ 已暂停（总缓存 ' + st.cached + ' / ' + total + ' 条，下次点击从断点续跑）';
    } else if (st.status === 'quota_daily' || st.status === 'error') {
      statusLine = (aiFbCount > 0
        ? ('✓ Gemini 今日额度已满 · 已用词典/有道英音兜底 ' + aiFbCount + ' 条，有额度后可一键覆盖')
        : ('⚠️ ' + (st.errorMsg || 'AI 线路已中断'))) + (sg.status === 'done' ? ' · 单词/有道线已全部完成' : '');
    } else if (st.status === 'done') {
      statusLine = '🎉 所选范围双线路全库音源已全部完成并缓存！';
    } else {
      statusLine = '已缓存 ' + st.cached + ' / ' + total + ' 条';
    }

    const bSub = qs('#banner-init-sub');
    const mTxt = qs('#ai-init-progress-txt');
    const storageWarn = st.storageWarning || '';
    if (bSub) {
      bSub.textContent = storageWarn ? ('⚠️ ' + storageWarn) : statusLine;
      bSub.style.color = storageWarn ? 'var(--red)' : '';
    }
    if (mTxt) {
      mTxt.textContent = storageWarn ? ('⚠️ ' + storageWarn + ' · ' + statusLine) : statusLine;
      mTxt.style.color = storageWarn ? 'var(--red)'
        : ((st.status === 'error' || st.status === 'quota_daily' || st.status === 'fallback') ? 'var(--yellow)'
          : (st.status === 'done' ? 'var(--green)' : 'var(--dim)'));
    }

    const bBtn = qs('#btn-banner-init');
    if (bBtn) {
      bBtn.disabled = st.status === 'done';
      bBtn.textContent = st.running ? '⏸ 暂停初始化' : (st.status === 'done' ? '✓ 双线已就绪' : (aiFbCount > 0 ? '✨ Gemini 覆盖兜底' : '▶ 继续并行初始化'));
    }
    const startBtn = qs('#btn-start-init');
    const pauseBtn = qs('#btn-pause-init');
    if (startBtn) startBtn.disabled = !!st.running;
    if (pauseBtn) pauseBtn.disabled = !st.running;
    refreshAiCacheInfo();

    if (ghCfg.token && ghCfg.syncAudio && st.sessionAdded > lastAudioSyncAdded) {
      const isFinalStop = st.status === 'paused' || st.status === 'done' || st.status === 'quota_daily' || st.status === 'error';
      if (st.sessionAdded - lastAudioSyncAdded >= 200 || isFinalStop) {
        lastAudioSyncAdded = st.sessionAdded;
        runAudioCloudSync(false);
      }
    }
  }

  function triggerCorpusInitFromUI() {
    const scope = (qs('#ai-init-scope') && qs('#ai-init-scope').value) || 'dual_all';
    const initType = scope === 'singles_dict' ? 'singles' : (scope === 'phrases_all' ? 'phrases' : 'dual');
    const phraseProvider = getActivePhraseProvider();
    const cfg = AudioEng.loadAiStudioConfig();
    const kCfg = AudioEng.loadKokoroConfig();
    if (initType !== 'singles' && phraseProvider === 'aistudio' && !cfg.apiKey) {
      openAiStudioModal();
      const st = qs('#ai-test-status');
      if (st) { st.style.color = 'var(--yellow)'; st.textContent = '请先粘贴 API Key，或上方切换免费 Kokoro 本地英音 / 仅单词有道线'; }
      return;
    }
    lastAudioSyncAdded = 0;
    const mode = (qs('#ai-init-mode') && qs('#ai-init-mode').value) || 'batch';
    const aiConc = phraseProvider === 'kokoro'
      ? (parseInt((qs('#kokoro-workers-sel') && qs('#kokoro-workers-sel').value) || String(kCfg.workers || 4), 10) || 4)
      : (parseInt((qs('#ai-init-ai-conc') && qs('#ai-init-ai-conc').value) || '6', 10) || 6);
    const sgConc = parseInt((qs('#ai-init-single-conc') && qs('#ai-init-single-conc').value) || '12', 10) || 12;
    const wordsList = getInitWordsList(scope);
    const singleProvider = phraseProvider === 'kokoro' ? 'kokoro' : 'dict';
    AudioEng.startCorpusInit({
      phraseProvider: phraseProvider,
      singleProvider: singleProvider,
      cfg: cfg,
      kokoroCfg: kCfg,
      initType: initType,
      wordsList: wordsList,
      batchSize: 10,
      mode: mode,
      aiConcurrency: aiConc,
      singleConcurrency: sgConc
    }).catch(function (err) {
      const mTxt = qs('#ai-init-progress-txt');
      if (mTxt) { mTxt.style.color = 'var(--red)'; mTxt.textContent = '✗ ' + err.message; }
    });
  }

  function bindGlobalEvents() {
    window.addEventListener('resize', scheduleSyncCardGridHeight);
    qsa('.nav-tab').forEach(function (tab) {
      tab.onclick = function () { switchScreen(tab.dataset.screen); };
    });

    qs('#cfg-retention').onchange = function (e) {
      store.settings.requestRetention = parseFloat(e.target.value);
      store.settings.updatedAt = Date.now();
      persistStore(false);
    };
    qs('#cfg-quota').onchange = function (e) {
      store.settings.dailyNewQuota = parseInt(e.target.value, 10);
      store.settings.updatedAt = Date.now();
      persistStore(false);
      Sync.clearSessionCache();
      buildTodayQueue();
    };
    qs('#cfg-priority').onchange = function (e) {
      store.settings.priorityMode = e.target.value;
      store.settings.updatedAt = Date.now();
      persistStore(false);
      Sync.clearSessionCache();
      buildTodayQueue();
    };
    qs('#cfg-rate').onchange = function (e) {
      store.settings.audioRate = parseFloat(e.target.value);
      store.settings.updatedAt = Date.now();
      persistStore(false);
      if (currentItem) playCurrentCardAudio(false);
    };
    qs('#cfg-voice').onchange = function (e) {
      store.settings.audioVoice = e.target.value;
      store.settings.updatedAt = Date.now();
      persistStore(false);
      refreshAiInitBanner();
      if (e.target.value === 'aistudio' && !AudioEng.loadAiStudioConfig().apiKey) {
        openAiStudioModal();
      }
    };

    qs('#btn-banner-cfg').onclick = openAiStudioModal;
    qs('#btn-banner-init').onclick = function () {
      const st = AudioEng.getCorpusInitState();
      if (st.running) AudioEng.pauseCorpusInit();
      else triggerCorpusInitFromUI();
    };
    qs('#btn-start-init').onclick = function () {
      AudioEng.saveAiStudioConfig(readAiForm());
      triggerCorpusInitFromUI();
    };
    qs('#btn-pause-init').onclick = function () { AudioEng.pauseCorpusInit(); };
    if (qs('#ai-init-provider')) qs('#ai-init-provider').onchange = function () { saveInitUiPrefs(); refreshAiInitBanner(); };
    if (qs('#ai-init-scope')) qs('#ai-init-scope').onchange = function () { saveInitUiPrefs(); refreshAiInitBanner(); };
    if (qs('#ai-init-ai-conc')) qs('#ai-init-ai-conc').onchange = refreshAiInitBanner;
    if (qs('#ai-init-single-conc')) qs('#ai-init-single-conc').onchange = refreshAiInitBanner;

    qs('#btn-export-icpack').onclick = async function () {
      const mTxt = qs('#ai-init-progress-txt');
      try {
        mTxt.style.color = 'var(--dim)';
        mTxt.textContent = '⏳ 正在打包本地音频为 .icpack…';
        const res = await AudioEng.exportAudioCachePack();
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'ielts-corpus-audio-' + res.count + 'words-' + todayKey() + '.icpack';
        a.click();
        URL.revokeObjectURL(url);
        mTxt.style.color = 'var(--green)';
        mTxt.textContent = '✓ 已导出 ' + res.count + ' 条音频的离线包 (.icpack)';
      } catch (err) {
        mTxt.style.color = 'var(--red)';
        mTxt.textContent = '✗ 导出失败: ' + err.message;
      }
    };

    if (qs('#btn-export-cdn-pack')) {
      qs('#btn-export-cdn-pack').onclick = async function () {
        const mTxt = qs('#ai-init-progress-txt');
        try {
          mTxt.style.color = 'var(--dim)';
          mTxt.textContent = '⏳ 正在按 IMA-ADPCM 4.5倍压缩生成 CDN 音源包…';
          const res = await AudioEng.exportAudioCachePack({ compress: true });
          const url = URL.createObjectURL(res.blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'ielts-cdn-audio-' + res.count + 'words-' + todayKey() + '.icpack';
          a.click();
          URL.revokeObjectURL(url);
          mTxt.style.color = 'var(--green)';
          mTxt.textContent = '✓ 已导出 ' + res.count + ' 条压缩音频包（可用 publish-cdn-audio.mjs 发布到 GitHub Pages CDN）';
        } catch (err) {
          mTxt.style.color = 'var(--red)';
          mTxt.textContent = '✗ 导出压缩包失败: ' + err.message;
        }
      };
    }

    qs('#inp-import-icpack').onchange = function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const mTxt = qs('#ai-init-progress-txt');
      mTxt.style.color = 'var(--dim)';
      mTxt.textContent = '⏳ 正在解压并导入 .icpack 离线音源包…';
      const reader = new FileReader();
      reader.onload = async function () {
        try {
          const res = await AudioEng.importAudioCachePack(reader.result);
          await refreshAiCacheInfo();
          await refreshAiInitBanner();
          mTxt.style.color = 'var(--green)';
          mTxt.textContent = '✓ 成功导入 ' + res.importedCount + ' 条离线音频！';
        } catch (err) {
          mTxt.style.color = 'var(--red)';
          mTxt.textContent = '✗ 导入失败: ' + err.message;
        }
      };
      reader.readAsArrayBuffer(file);
    };

    qs('#btn-open-aistudio').onclick = openAiStudioModal;
    qs('#btn-close-aistudio').onclick = closeAiStudioModal;
    qs('#modal-aistudio').onclick = function (e) { if (e.target === qs('#modal-aistudio')) closeAiStudioModal(); };

    qs('#btn-toggle-ai-key').onclick = function () {
      const inp = qs('#ai-key-inp');
      inp.type = inp.type === 'password' ? 'text' : 'password';
      qs('#btn-toggle-ai-key').textContent = inp.type === 'password' ? '显示' : '隐藏';
    };

    const readKokoroForm = function () {
      return {
        voice: (qs('#kokoro-voice-sel') && qs('#kokoro-voice-sel').value) || 'bf_emma',
        dtype: 'auto',
        device: (qs('#kokoro-device-sel') && qs('#kokoro-device-sel').value) || 'auto',
        workers: parseInt((qs('#kokoro-workers-sel') && qs('#kokoro-workers-sel').value) || '4', 10) || 4
      };
    };

    if (qs('#kokoro-workers-sel')) {
      qs('#kokoro-workers-sel').onchange = function () {
        AudioEng.saveKokoroConfig(readKokoroForm());
        refreshAiInitBanner();
      };
    }

    if (qs('#btn-save-kokoro')) {
      qs('#btn-save-kokoro').onclick = function () {
        const kc = AudioEng.saveKokoroConfig(readKokoroForm());
        store.settings.audioVoice = 'kokoro';
        store.settings.updatedAt = Date.now();
        qs('#cfg-voice').value = 'kokoro';
        persistStore(false);
        const st = qs('#kokoro-test-status');
        if (st) {
          st.style.color = 'var(--green)';
          st.textContent = '✓ 已启用 Kokoro 免费本地英音 (' + kc.voice + ' · ' + kc.device + ' · ' + kc.workers + '线程)';
        }
        refreshAiInitBanner();
        if (currentItem) playCurrentCardAudio(false);
      };
    }

    if (qs('#btn-test-kokoro')) {
      qs('#btn-test-kokoro').onclick = async function () {
        const kc = AudioEng.saveKokoroConfig(readKokoroForm());
        const st = qs('#kokoro-test-status');
        st.style.color = 'var(--dim)';
        st.textContent = '⏳ 正在初始化 Kokoro 本地模型（首次需下载约90MB，后续永久缓存）…';
        try {
          const res = await AudioEng.synthesizeKokoroAudio('a great variety of', kc, {
            onProgress: function (info) {
              if (info && typeof info.progress === 'number') {
                st.textContent = '📥 下载/加载模型中: ' + Math.round(info.progress) + '% ' + (info.file ? ('(' + info.file.split('/').pop() + ')') : '');
              }
            }
          });
          await refreshAiCacheInfo();
          const blobUrl = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
          const audio = new Audio(blobUrl);
          audio.playbackRate = Number(store.settings.audioRate) || 1.25;
          audio.onended = function () { URL.revokeObjectURL(blobUrl); };
          audio.onerror = function () { URL.revokeObjectURL(blobUrl); };
          await audio.play();
          const rtInfo = AudioEng.getKokoroRuntimeInfo();
          const backendNote = rtInfo && rtInfo.device ? (' [' + String(rtInfo.device).toUpperCase() + (rtInfo.dtype ? '·' + rtInfo.dtype : '') + ']') : '';
          const fbNote = (rtInfo && rtInfo.fallbackReason) ? (' · ' + rtInfo.fallbackReason) : '';
          st.style.color = 'var(--green)';
          st.textContent = '✓ 试听成功' + backendNote + '！(' + (res.fromCache ? '来自本地缓存' : '已生成并缓存') + fbNote + ')';
        } catch (err) {
          st.style.color = 'var(--red)';
          st.textContent = '✗ Kokoro 试听失败: ' + err.message;
        }
      };
    }

    if (qs('#btn-clear-kokoro-cache')) {
      qs('#btn-clear-kokoro-cache').onclick = async function () {
        const deleted = await AudioEng.clearKokoroCache();
        await refreshAiCacheInfo();
        await refreshAiInitBanner();
        const st = qs('#kokoro-test-status');
        if (st) {
          st.style.color = 'var(--dim)';
          st.textContent = '✓ 已清理 ' + deleted + ' 条 Kokoro 缓存音频，下次初始化/播放将用新引擎重新生成。';
        }
      };
    }

    const readAiForm = function () {
      return {
        apiKey: qs('#ai-key-inp').value.trim(),
        provider: qs('#ai-provider-sel').value,
        accent: qs('#ai-accent-sel').value,
        voiceName: qs('#ai-voice-sel').value,
        model: qs('#ai-model-sel').value
      };
    };

    if (qs('#ai-provider-sel')) qs('#ai-provider-sel').onchange = applyAiProviderUi;

    qs('#btn-save-ai').onclick = function () {
      const cfg = AudioEng.saveAiStudioConfig(readAiForm());
      const st = qs('#ai-test-status');
      if (!cfg.apiKey) {
        st.style.color = 'var(--red)';
        st.textContent = cfg.provider === 'aisoui'
          ? '✗ 请先粘贴 Aisoui API Key（sk-live-…）'
          : '✗ 请先粘贴 Google AI Studio API Key（AIza…）';
        return;
      }
      const mismatch = AudioEng.keyProviderMismatch(cfg);
      if (mismatch) {
        st.style.color = 'var(--red)';
        st.textContent = '✗ Key 与线路不匹配：' + mismatch;
        return;
      }
      store.settings.audioVoice = 'aistudio';
      store.settings.updatedAt = Date.now();
      qs('#cfg-voice').value = 'aistudio';
      persistStore(false);
      st.style.color = 'var(--green)';
      st.textContent = '✓ 已保存并切换为 ' + (cfg.provider === 'aisoui' ? 'Aisoui 中转' : 'Google 直连') +
        ' · ' + cfg.model + ' (' + cfg.voiceName + ' · ' + cfg.accent.toUpperCase() + ')';
      refreshAiInitBanner();
      if (currentItem) playCurrentCardAudio(false);
    };

    qs('#btn-test-ai').onclick = async function () {
      const cfg = AudioEng.saveAiStudioConfig(readAiForm());
      const st = qs('#ai-test-status');
      if (!cfg.apiKey) {
        st.style.color = 'var(--red)';
        st.textContent = '✗ 请先填入 API Key 再试听';
        return;
      }
      st.style.color = 'var(--dim)';
      st.textContent = '⏳ 正在向 ' + cfg.model + ' 请求生成试听音频…';
      try {
        const res = await AudioEng.synthesizeAiStudioAudio('a great variety of', cfg);
        await refreshAiCacheInfo();
        const blobUrl = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
        const audio = new Audio(blobUrl);
        audio.playbackRate = Number(store.settings.audioRate) || 1.25;
        audio.onended = function () { URL.revokeObjectURL(blobUrl); };
        audio.onerror = function () { URL.revokeObjectURL(blobUrl); };
        await audio.play();
        st.style.color = 'var(--green)';
        st.textContent = '✓ ' + cfg.model + ' 试听成功！(' + (res.fromCache ? '来自本地缓存' : '实时生成并已缓存') + ')';
      } catch (err) {
        st.style.color = 'var(--red)';
        st.textContent = '✗ 试听失败: ' + err.message;
      }
    };

    qs('#btn-clear-ai-cache').onclick = async function () {
      await AudioEng.clearAudioCache();
      await refreshAiCacheInfo();
      const st = qs('#ai-test-status');
      st.style.color = 'var(--dim)';
      st.textContent = '已清空本地音频缓存。';
    };

    qs('#btn-rebuild-queue').onclick = function () {
      const prevKey = currentItem ? currentItem.key : '';
      Sync.clearSessionCache();
      buildTodayQueue({ avoidFirstKey: prevKey });
    };
    qs('#btn-extra-new').onclick = function () { extraNewQuota += 20; buildTodayQueue(); };

    // Sync modal controls
    qs('#sync-pill').onclick = openSyncModal;
    qs('#btn-close-sync').onclick = closeSyncModal;
    qs('#modal-sync').onclick = function (e) { if (e.target === qs('#modal-sync')) closeSyncModal(); };

    qs('#btn-toggle-token').onclick = function () {
      const inp = qs('#gh-token-inp');
      inp.type = inp.type === 'password' ? 'text' : 'password';
      qs('#btn-toggle-token').textContent = inp.type === 'password' ? '显示' : '隐藏';
    };

    qs('#btn-gh-connect').onclick = async function () {
      const token = qs('#gh-token-inp').value.trim();
      const info = qs('#gh-sync-info');
      info.style.color = 'var(--dim)';
      info.textContent = '⏳ 正在验证 Token 并检索私有 Gist…';
      try {
        const res = await Sync.connectOrInitGist(token, store, undefined, { transformStore: transformStoreToCatalog });
        store = res.store;
        Sync.saveLocalStore(store);
        const keepAudioSync = qs('#gh-sync-audio-chk') ? qs('#gh-sync-audio-chk').checked : (ghCfg.syncAudio !== false);
        const keepCurOnly = qs('#gh-sync-current-model-chk') ? qs('#gh-sync-current-model-chk').checked : (ghCfg.syncAudioCurrentOnly !== false);
        ghCfg = { token: token, gistId: res.gistId, autoSync: true, syncAudio: keepAudioSync, syncAudioCurrentOnly: keepCurOnly, lastSyncAt: Date.now(), username: res.username };
        Sync.saveGhConfig(ghCfg);
        refreshSyncPillFromCfg();
        info.style.color = 'var(--green)';
        info.textContent = (res.action === 'created' ? '✓ 已创建私有云端 Gist！' : '✓ 已发现历史云端备份并完成合并！') +
          ' 账号: ' + res.username + ' · Gist: ' + res.gistId;
        buildTodayQueue();
        if (ghCfg.syncAudio) runAudioCloudSync(true);
      } catch (err) {
        info.style.color = 'var(--red)';
        info.textContent = '✗ 连接失败: ' + err.message;
      }
    };

    qs('#btn-gh-sync-now').onclick = function () { runCloudSync(true, { syncAudio: true }); };
    qs('#btn-gh-sync-audio').onclick = function () { runAudioCloudSync(true); };
    qs('#gh-sync-audio-chk').onchange = function (e) {
      ghCfg.syncAudio = !!e.target.checked;
      Sync.saveGhConfig(ghCfg);
      if (ghCfg.syncAudio && ghCfg.token) runAudioCloudSync(true);
    };
    if (qs('#gh-sync-current-model-chk')) {
      qs('#gh-sync-current-model-chk').onchange = function (e) {
        ghCfg.syncAudioCurrentOnly = !!e.target.checked;
        Sync.saveGhConfig(ghCfg);
        if (ghCfg.syncAudio && ghCfg.token) runAudioCloudSync(true);
      };
    }
    qs('#btn-gh-disconnect').onclick = function () {
      ghCfg = { token: '', gistId: '', autoSync: true, syncAudio: true, syncAudioCurrentOnly: true, lastSyncAt: 0, username: '' };
      Sync.saveGhConfig(ghCfg);
      if (Sync.clearAudioCloudMeta) Sync.clearAudioCloudMeta();
      lastCloudAudioCount = 0;
      qs('#gh-token-inp').value = '';
      refreshSyncPillFromCfg();
      qs('#gh-sync-info').style.color = 'var(--dim)';
      qs('#gh-sync-info').textContent = '已断开云端连接（本地数据保留，云端 Gist 不会被删除）。';
      const audioInfo = qs('#gh-audio-sync-info');
      if (audioInfo) audioInfo.textContent = '';
    };

    // JSON export / import
    qs('#btn-export-json').onclick = function () {
      const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ielts-fsrs-progress-' + todayKey() + '.json';
      a.click();
      URL.revokeObjectURL(url);
    };

    qs('#inp-import-json').onchange = function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        try {
          const parsed = JSON.parse(String(reader.result || '{}'));
          store = Sync.mergeProgress(store, parsed);
          migrateStoreCardsInPlace();
          persistStore(true);
          alert('导入并合并成功！当前已有 ' + Object.keys(store.cards).length + ' 个词条记录。');
          buildTodayQueue();
        } catch (err) {
          alert('JSON 格式有误: ' + err.message);
        }
      };
      reader.readAsText(file);
    };

    const resetLocalBtn = qs('#btn-reset-local');
    if (resetLocalBtn) {
      resetLocalBtn.onclick = function () {
        if (!confirm('确定清空本机所有记忆曲线、错词与统计数据吗？（不会删除已绑定的云端 Gist）')) return;
        store = Sync.createEmptyStore();
        Sync.saveLocalStore(store);
        Sync.clearSessionCache();
        extraNewQuota = 0;
        syncSettingsUI();
        buildTodayQueue();
        refreshAiInitBanner();
        renderActiveScreen();
        closeSyncModal();
      };
    }

    // Legacy import
    qs('#btn-detect-legacy').onclick = function () {
      const info = qs('#legacy-import-info');
      try {
        const wl3_srs = JSON.parse(localStorage.getItem('wl3_srs') || '{}');
        const wl3_wb = JSON.parse(localStorage.getItem('wl3_wb') || '{}');
        const wl3_hist = JSON.parse(localStorage.getItem('wl3_hist') || '{}');
        if (!Object.keys(wl3_srs).length && !Object.keys(wl3_wb).length && !Object.keys(wl3_hist).length) {
          info.style.color = 'var(--yellow)';
          info.textContent = '当前域名下未检测到旧版 wl3_* 数据（不同域名下可通过下方粘贴 JSON 导入）。';
          return;
        }
        const res = Sync.importLegacyWangluData({ wl3_srs: wl3_srs, wl3_wb: wl3_wb, wl3_hist: wl3_hist }, store);
        store = res.store;
        persistStore(true);
        info.style.color = 'var(--green)';
        info.textContent = '✓ 成功迁移 ' + res.importedCards + ' 条词汇记录与 ' + res.importedSessions + ' 次历史听写！';
        buildTodayQueue();
      } catch (err) {
        info.style.color = 'var(--red)';
        info.textContent = '✗ 迁移出错: ' + err.message;
      }
    };

    qs('#btn-import-legacy').onclick = function () {
      const info = qs('#legacy-import-info');
      try {
        const raw = JSON.parse(qs('#legacy-json-inp').value.trim() || '{}');
        const res = Sync.importLegacyWangluData({
          wl3_srs: raw.wl3_srs || raw.srs || {},
          wl3_wb: raw.wl3_wb || raw.wb || {},
          wl3_hist: raw.wl3_hist || raw.hist || {}
        }, store);
        store = res.store;
        persistStore(true);
        info.style.color = 'var(--green)';
        info.textContent = '✓ 成功导入 ' + res.importedCards + ' 条词汇记录与 ' + res.importedSessions + ' 次历史！';
        buildTodayQueue();
      } catch (err) {
        info.style.color = 'var(--red)';
        info.textContent = '✗ JSON 解析失败: ' + err.message;
      }
    };

    // Global keyboard shortcuts on Review screen
    document.addEventListener('keydown', function (e) {
      if (e.isComposing || e.repeat) return;
      if (e.key === 'Escape') {
        const modalOpen = qs('#modal-sync').classList.contains('on') || qs('#modal-aistudio').classList.contains('on');
        if (modalOpen) {
          closeSyncModal();
          closeAiStudioModal();
        } else {
          const act = document.activeElement;
          if (act && (act.id === 'fsrs-input' || act.id === 'fsrs-retype')) {
            act.blur();
          }
        }
        return;
      }
      if (activeScreen !== 'review' || !currentItem) return;
      if (qs('#modal-sync').classList.contains('on') || qs('#modal-aistudio').classList.contains('on')) return;

      const activeEl = document.activeElement;
      const inNote = activeEl && (activeEl.id === 'fsrs-note-inp' || activeEl.tagName === 'TEXTAREA');
      if (inNote) return;

      if (e.key === 'F2' || e.key === 'Tab') {
        e.preventDefault();
        playCurrentCardAudio(true);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
        e.preventDefault();
        quickArchiveCurrent();
        return;
      }

      const inInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA');
      const isAltH = e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'h' || e.key === 'H' || e.code === 'KeyH');
      const isQuestionHint = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '?' || e.key === '？');
      const isBareH = !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'h' || e.key === 'H') && !inInput;
      if (cardPhase === 'ask' && (e.key === 'F1' || isAltH || isQuestionHint || isBareH)) {
        e.preventDefault();
        toggleHint();
        return;
      }

      const g = parseGradeKey(e);
      if (cardPhase === 'ask') {
        if (e.key === 'Enter' && e.target && e.target.id === 'fsrs-input' && activeEl && activeEl.id === 'fsrs-input') {
          e.preventDefault();
          submitCurrentAnswer();
        } else if (g) {
          e.preventDefault();
          quickGradeFromAsk(g);
        }
      } else if (cardPhase === 'feedback-ok') {
        if (g) {
          e.preventDefault();
          applyGrade(g);
        } else if (e.key === 'a' || e.key === 'A') {
          e.preventDefault();
          quickArchiveCurrent();
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          applyGrade(recommendedGrade);
        }
      } else if (cardPhase === 'feedback-err') {
        if (g === 1) {
          e.preventDefault();
          applyGrade(1);
        }
      }
    });
  }

  function init() {
    updateExamCountdown();
    migrateStoreCardsInPlace();
    syncSettingsUI();
    const uiPrefs = loadInitUiPrefs();
    if (qs('#ai-init-scope')) qs('#ai-init-scope').value = uiPrefs.scope;
    if (qs('#ai-init-provider')) qs('#ai-init-provider').value = uiPrefs.provider;
    AudioEng.ensurePersistentStorage();
    refreshSyncPillFromCfg();
    AudioEng.onCorpusInitProgress(updateInitProgressUI);
    bindGlobalEvents();
    refreshInitScopeLabels();
    if (!restoreSavedSession()) {
      buildTodayQueue();
    }
    refreshAiInitBanner();
    runCdnAudioBoot();

    // Auto pull & merge on startup if cloud sync is configured
    if (ghCfg.token && ghCfg.autoSync) {
      runCloudSync(false, { syncAudio: true });
    }
  }

  init();
})();
