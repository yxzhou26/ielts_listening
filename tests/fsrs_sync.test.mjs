import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { VOCAB, CHAPTER_GROUPS } = require('../data/vocab.js');
const FSRS = require('../js/fsrs.js');
const Sync = require('../js/sync.js');
const AudioEngine = require('../js/audio.js');

test('Corpus integrity: 31 chapters (Ch.3/4/5 core + Ch.8 survival, no Ch.11) and 3612 deduplicated words loaded', () => {
  const chs = Object.keys(VOCAB);
  assert.equal(chs.length, 31);
  assert.equal(chs.some(ch => ch.startsWith('11.')), false, 'Ch.11 must be excluded in 13-day minimalist corpus');
  assert.deepEqual(chs.filter(ch => ch.startsWith('8.')).sort(), ['8.1', '8.2', '8.3']);
  for (const ch of chs) {
    assert.ok(VOCAB[ch].length > 0, `Chapter ${ch} must remain non-empty`);
  }
  const coreTotal = chs.filter(ch => /^[345]\./.test(ch)).reduce((sum, ch) => sum + VOCAB[ch].length, 0);
  const ch8Total = chs.filter(ch => ch.startsWith('8.')).reduce((sum, ch) => sum + VOCAB[ch].length, 0);
  const total = chs.reduce((sum, ch) => sum + VOCAB[ch].length, 0);
  assert.equal(coreTotal, 3505);
  assert.equal(ch8Total, 107);
  assert.equal(total, 3612);
  assert.deepEqual(CHAPTER_GROUPS.map(g => g.id), ['ch5', 'ch3', 'ch4', 'ch8']);
  assert.equal(Sync.defaultSettings().priorityMode, 'core3');
  assert.equal(Sync.normalizeStore({ settings: { priorityMode: 'ch5_ch3' } }).settings.priorityMode, 'core3');

  const norm = w => String(w || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/=.*$/, '').replace(/\s+/g, ' ').trim();
  const normSet = new Set();
  const noSpaceSet = new Set();
  for (const ch of chs) {
    for (const item of VOCAB[ch]) {
      assert.ok(item.p && String(item.p).trim(), `Entry missing IPA phonetic: ${item.w}`);
      assert.ok(item.m && String(item.m).trim(), `Entry missing Chinese meaning: ${item.w}`);
      const nk = norm(item.w);
      const nsk = nk.replace(/[\s-]+/g, '');
      assert.equal(normSet.has(nk), false, `Duplicate normalized entry found: ${nk}`);
      assert.equal(noSpaceSet.has(nsk), false, `Duplicate space/no-space entry found: ${nk}`);
      normSet.add(nk);
      noSpaceSet.add(nsk);
    }
  }

  const PLURAL_EXCEPTIONS = new Set(['wood', 'initial', 'firm', 'commercial', 'household', 'variable', 'individual', 'professional', 'passage', 'road runner']);
  for (const base of normSet) {
    if (PLURAL_EXCEPTIONS.has(base)) continue;
    if (/^[a-z]+(?: [a-z]+)*$/.test(base)) {
      assert.equal(normSet.has(base + 's'), false, `Redundant +s plural still present: ${base} / ${base}s`);
      assert.equal(normSet.has(base + 'es'), false, `Redundant +es plural still present: ${base} / ${base}es`);
      if (base.endsWith('y') && base.length > 2 && !/[aeiou]y$/.test(base)) {
        assert.equal(normSet.has(base.slice(0, -1) + 'ies'), false, `Redundant -ies plural still present: ${base}`);
      }
    }
  }
  // Merged variants must still accept both spellings
  assert.equal(FSRS.isSpellingMatch('sun cream', 'sun cream=suncream'), true);
  assert.equal(FSRS.isSpellingMatch('suncream', 'sun cream=suncream'), true);

  // Redundant wrappers must be pruned while cores and idiom exceptions remain
  for (const dropped of ['in chemistry lab', 'on small scale', 'per day', 'eastern beach', 'side entrance', 'local walking club', 'academic teaching staff', 'be out of temper']) {
    assert.equal(normSet.has(dropped), false, `Redundant wrapper still present: ${dropped}`);
  }
  for (const kept of ['chemistry lab', 'small scale', 'at least', 'on foot', 'main course', 'current account', 'underground railway', 'out of temper', 'side effects']) {
    assert.equal(normSet.has(kept), true, `Expected core or semantic exception missing: ${kept}`);
  }
});

test('FSRS retrievability and interval math invariants', () => {
  // At elapsedDays === stability, R should equal 0.90
  const rAtS = FSRS.retrievability(10, 10);
  assert.ok(Math.abs(rAtS - 0.9) < 1e-6, `Expected 0.9, got ${rAtS}`);
  assert.equal(FSRS.retrievability(0, 10), 1);
  assert.equal(FSRS.retrievability(5, 0), 0);

  // Higher desired retention produces shorter or equal intervals
  const ivl90 = FSRS.nextInterval(20, 0.90);
  const ivl95 = FSRS.nextInterval(20, 0.95);
  assert.ok(ivl95 < ivl90, `Expected ivl95 (${ivl95}) < ivl90 (${ivl90})`);
});

test('FSRS review transitions: Easy > Good > Hard stability, Again increments lapses', () => {
  const now = new Date('2026-12-08T10:00:00+08:00').getTime();
  const base = FSRS.createCard({ w: 'accommodation' }, '3.2');

  const rHard = FSRS.reviewCard(base, 2, now, 0.92);
  const rGood = FSRS.reviewCard(base, 3, now, 0.92);
  const rEasy = FSRS.reviewCard(base, 4, now, 0.92);
  assert.ok(rEasy.card.s > rGood.card.s && rGood.card.s > rHard.card.s);

  // Subsequent review after 4 days
  const later = now + 4 * FSRS.DAY_MS;
  const rAgain = FSRS.reviewCard(rGood.card, 1, later, 0.92);
  assert.equal(rAgain.card.st, 3);
  assert.equal(rAgain.card.lapses, 1);
  assert.ok(rAgain.card.due <= later + 11 * 60 * 1000);
  assert.ok(rAgain.card.s < rGood.card.s);
});

test('Exam-day retrievability forecast and latency grade recommendation', () => {
  const now = new Date('2026-12-08T10:00:00+08:00').getTime();
  const card = FSRS.reviewCard(FSRS.createCard({ w: 'monotonous' }, '4.2'), 4, now, 0.92).card;
  const er = FSRS.examRetrievability(card, now, FSRS.EXAM_DATE_MS);
  assert.ok(er > 0 && er < 1);

  assert.equal(FSRS.recommendGrade({ ok: false, durationMs: 1000, replays: 0, hintUsed: false, wordLen: 5 }), 1);
  assert.equal(FSRS.recommendGrade({ ok: true, durationMs: 1400, replays: 0, hintUsed: false, wordLen: 6 }), 4);
  assert.equal(FSRS.recommendGrade({ ok: true, durationMs: 8000, replays: 0, hintUsed: false, wordLen: 6 }), 2);
  assert.equal(FSRS.recommendGrade({ ok: true, durationMs: 2200, replays: 0, hintUsed: true, wordLen: 6 }), 2);
  assert.equal(FSRS.recommendGrade({ ok: true, durationMs: 2800, replays: 1, hintUsed: false, wordLen: 6 }), 3);
});

test('Spelling match handles UK/US variants, special corpus entries, and error diagnosis', () => {
  assert.equal(FSRS.isSpellingMatch('organisation', 'organization'), true);
  assert.equal(FSRS.isSpellingMatch('archeologist', 'archaeologist=archeologist'), true);
  assert.equal(FSRS.isSpellingMatch('RA', 'RA(research assistant)'), true);
  assert.equal(FSRS.isSpellingMatch('research assistant', 'RA(research assistant)'), true);

  const dPlural = FSRS.diagnoseSpelling('banana', 'bananas', '3.2');
  assert.equal(dPlural.ok, true);
  assert.equal(dPlural.matchKind, 'plural');
  assert.equal(dPlural.softNote, '单复数容错通过');

  const dDouble = FSRS.diagnoseSpelling('accomodation', 'accommodation', '3.2');
  assert.equal(dDouble.ok, false);
  assert.ok(dDouble.tags.includes('双写字母'));

  const dPhrase = FSRS.diagnoseSpelling('a great variety', 'a great variety of', '5.3-1');
  assert.equal(dPhrase.ok, false);
  assert.ok(dPhrase.tags.includes('吞音/连读短语'));
});

test('SyncManager mergeProgress keeps latest card state, preserves mnemonic notes, and merges multi-device daily logs', () => {
  const local = Sync.createEmptyStore();
  local.cards['accommodation'] = {
    w: 'accommodation', ch: '3.2', st: 2, d: 5.5, s: 4.0, due: 2000, last: 1000,
    reps: 2, lapses: 1, lastTyped: 'accomodation', errTags: ['双写字母'],
    note: '双c双m', noteUpdatedAt: 1500
  };
  local.dailyLogs['2026-12-08'] = {
    reviewed: 10, correct: 8, newLearned: 5,
    devices: { dev_pc: { reviewed: 10, correct: 8, newLearned: 5 } }
  };

  const remote = Sync.createEmptyStore();
  remote.cards['accommodation'] = {
    w: 'accommodation', ch: '3.2', st: 2, d: 5.1, s: 9.5, due: 5000, last: 3000,
    reps: 3, lapses: 1, lastTyped: '', errTags: [],
    note: '', noteUpdatedAt: 0
  };
  remote.cards['hostel'] = {
    w: 'hostel', ch: '3.2', st: 4, d: 1.5, s: 180, due: 9000, last: 3500,
    reps: 1, lapses: 0, lastTyped: '', errTags: [], note: '', noteUpdatedAt: 0
  };
  remote.dailyLogs['2026-12-08'] = {
    reviewed: 6, correct: 6, newLearned: 3,
    devices: { dev_ipad: { reviewed: 6, correct: 6, newLearned: 3 } }
  };

  const merged = Sync.mergeProgress(local, remote);
  assert.equal(merged.cards['accommodation'].s, 9.5); // newer last=3000 wins
  assert.equal(merged.cards['accommodation'].note, '双c双m'); // non-empty note preserved
  assert.ok(merged.cards['accommodation'].errTags.includes('双写字母')); // tags unioned
  assert.equal(merged.cards['hostel'].st, 4); // remote-only card preserved
  assert.equal(merged.dailyLogs['2026-12-08'].reviewed, 16); // multi-device counts summed cleanly
  assert.equal(merged.dailyLogs['2026-12-08'].newLearned, 8);
});

test('SyncManager Gist connectOrInitGist discovers existing gist and merges via mocked fetch', async () => {
  const local = Sync.createEmptyStore();
  local.cards['bananas'] = FSRS.archiveCard(FSRS.createCard({ w: 'bananas' }, '3.2'), 2000);

  const remote = Sync.createEmptyStore();
  remote.cards['rubbish'] = FSRS.archiveCard(FSRS.createCard({ w: 'rubbish' }, '3.2'), 2500);

  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts.method });
    if (url.endsWith('/user')) {
      return { ok: true, json: async () => ({ login: 'talentstream' }) };
    }
    if (url.includes('/gists?per_page=100')) {
      return { ok: true, json: async () => ([{ id: 'gist_123', files: { [Sync.GIST_FILENAME]: {} } }]) };
    }
    if (url.endsWith('/gists/gist_123') && opts.method === 'GET') {
      return { ok: true, json: async () => ({ id: 'gist_123', files: { [Sync.GIST_FILENAME]: { content: JSON.stringify(remote) } } }) };
    }
    if (url.endsWith('/gists/gist_123') && opts.method === 'PATCH') {
      return { ok: true, json: async () => ({ id: 'gist_123' }) };
    }
    throw new Error('Unexpected URL ' + url);
  };

  const res = await Sync.connectOrInitGist('ghp_test_token', local, mockFetch);
  assert.equal(res.action, 'merged');
  assert.equal(res.username, 'talentstream');
  assert.equal(res.gistId, 'gist_123');
  assert.ok(res.store.cards['bananas']);
  assert.ok(res.store.cards['rubbish']);
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 1);
});

test('AudioEngine pcmToWavBuffer builds valid 44-byte RIFF/WAVE header', () => {
  const pcm = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
  const wav = AudioEngine.pcmToWavBuffer(pcm, 24000);
  assert.equal(wav.byteLength, 48);

  const view = new DataView(wav);
  const tag = (off) => String.fromCharCode(
    view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3)
  );
  assert.equal(tag(0), 'RIFF');
  assert.equal(view.getUint32(4, true), 40);
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(tag(36), 'data');
  assert.equal(view.getUint32(40, true), 4);
  assert.equal(view.getUint8(44), 0x01);
  assert.equal(view.getUint8(47), 0x04);
});

test('AudioEngine buildGeminiTtsPrompt formats IELTS accent prompts cleanly', () => {
  assert.equal(
    AudioEngine.buildGeminiTtsPrompt('accommodation', 'uk'),
    'Say clearly in a British accent: accommodation'
  );
  assert.equal(
    AudioEngine.buildGeminiTtsPrompt('a great variety of', 'uk'),
    'Say naturally in a conversational British accent: a great variety of'
  );
  assert.equal(
    AudioEngine.buildGeminiTtsPrompt('hostel', 'au'),
    'Say naturally in an Australian accent: hostel'
  );
  assert.equal(
    AudioEngine.buildGeminiTtsPrompt('rubbish', 'us'),
    'Say naturally in an American accent: rubbish'
  );
});

test('AudioEngine synthesizeAiStudioAudio calls Gemini TTS REST API, converts PCM to WAV, and caches', async () => {
  await AudioEngine.clearAudioCache();
  const pcmB64 = Buffer.from([0x10, 0x20, 0x30, 0x40]).toString('base64');
  let fetchCount = 0;
  let capturedReq = null;

  const mockFetch = async (url, opts) => {
    fetchCount++;
    capturedReq = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              inlineData: {
                mimeType: 'audio/L16;codec=pcm;rate=24000',
                data: pcmB64
              }
            }]
          }
        }]
      })
    };
  };

  const cfg = {
    apiKey: 'AIzaTestKey',
    model: 'gemini-2.5-flash-preview-tts',
    voiceName: 'Kore',
    accent: 'uk'
  };

  const first = await AudioEngine.synthesizeAiStudioAudio('a great variety of', cfg, mockFetch);
  assert.equal(fetchCount, 1);
  assert.equal(first.fromCache, false);
  assert.equal(first.mimeType, 'audio/wav');
  assert.equal(first.buffer.byteLength, 48);
  assert.ok(capturedReq.url.includes('gemini-2.5-flash-preview-tts:generateContent'));
  assert.equal(capturedReq.headers['x-goog-api-key'], 'AIzaTestKey');
  assert.deepEqual(capturedReq.body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(capturedReq.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');

  // Second call for same phrase must hit cache without calling fetch
  const second = await AudioEngine.synthesizeAiStudioAudio('a great variety of', cfg, mockFetch);
  assert.equal(fetchCount, 1);
  assert.equal(second.fromCache, true);
  assert.equal(second.buffer.byteLength, 48);
});

test('AudioEngine routes sk-live keys to Aisoui /v1/audio/speech and caches the returned WAV', async () => {
  await AudioEngine.clearAudioCache();
  const wavB64 = Buffer.from(AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 150), 24000)).toString('base64');
  let fetchCount = 0;
  let captured = null;

  const mockFetch = async (url, opts) => {
    fetchCount++;
    captured = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ audio: [{ data: wavB64, mimeType: 'audio/wav' }] }) };
  };

  const cfg = {
    apiKey: 'sk-live-test',
    provider: 'aisoui',
    model: 'gemini-3.8-flash-tts',
    voiceName: 'Kore',
    accent: 'uk'
  };

  const first = await AudioEngine.synthesizeAiStudioAudio('a great variety of', cfg, mockFetch);

  assert.equal(fetchCount, 1);
  assert.equal(captured.url, 'https://api.aisoui.com/v1/audio/speech');
  assert.equal(captured.headers.Authorization, 'Bearer sk-live-test');
  assert.equal(captured.headers['x-goog-api-key'], undefined);
  assert.equal(captured.body.model, 'gemini-3.8-flash-tts');
  assert.equal(captured.body.text, 'a great variety of');
  assert.equal(captured.body.voice, 'Kore');
  assert.match(captured.body.style, /British/);
  assert.equal(first.fromCache, false);
  assert.equal(first.mimeType, 'audio/wav');

  // 同一条内容必须命中缓存，不再打上游
  const second = await AudioEngine.synthesizeAiStudioAudio('a great variety of', cfg, mockFetch);
  assert.equal(fetchCount, 1);
  assert.equal(second.fromCache, true);
});

test('AudioEngine Aisoui batch splits WAV PCM by silence and requests 1s item pauses', async () => {
  await AudioEngine.clearAudioCache();
  const sr = 24000;
  const gap = new Uint8Array(Math.floor(sr * 0.6) * 2);
  const batchPcm = concatUint8([
    gap,
    makeSyntheticTonePcm(sr, 350),
    gap,
    makeSyntheticTonePcm(sr, 380),
    gap,
    makeSyntheticTonePcm(sr, 360),
    gap
  ]);
  const wavB64 = Buffer.from(AudioEngine.pcmToWavBuffer(batchPcm, sr)).toString('base64');

  let captured = null;
  const mockFetch = async (url, opts) => {
    captured = { url, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ audio: [{ data: wavB64, mimeType: 'audio/wav' }] }) };
  };

  const cfg = {
    apiKey: 'sk-live-batch',
    provider: 'aisoui',
    model: 'gemini-3.8-flash-tts',
    voiceName: 'Puck',
    accent: 'au'
  };
  const items = ['notice board', 'natural habitat', 'give sb. A sack'];
  const saved = await AudioEngine.synthesizeAiStudioBatch(items, cfg, mockFetch);

  assert.equal(captured.url, 'https://api.aisoui.com/v1/audio/speech');
  assert.match(captured.body.text, /notice board[\s\S]*natural habitat[\s\S]*give sb\. A sack/);
  assert.match(captured.body.style, /Australian/);
  assert.match(captured.body.style, /pause/i);
  assert.ok(captured.body.style.length <= 120, 'Aisoui style 上限 120 字');
  assert.equal(saved.length, 3);

  const keys = await AudioEngine.getCachedKeysSet();
  for (const item of items) {
    assert.ok(keys.has(AudioEngine.makeCacheKey(item, cfg)), `missing cache for ${item}`);
  }
});

test('AudioEngine infers TTS provider from key shape and keeps Google payload shape', () => {
  assert.equal(AudioEngine.inferTtsProvider('sk-live-abc'), 'aisoui');
  assert.equal(AudioEngine.inferTtsProvider('AIzaSyABC'), 'google');
  assert.equal(AudioEngine.resolveTtsProvider({ apiKey: 'sk-live-abc' }), 'aisoui');
  assert.equal(AudioEngine.resolveTtsProvider({ apiKey: 'AIzaSyABC' }), 'google');
  assert.equal(AudioEngine.resolveTtsProvider({ apiKey: 'AIzaSyABC', provider: 'aisoui' }), 'aisoui');

  const aisouiReq = AudioEngine.buildTtsRequest('natural habitat', { model: 'gemini-3.8-flash-tts', accent: 'uk', provider: 'aisoui' }, false);
  assert.equal(aisouiReq.provider, 'aisoui');
  assert.equal(aisouiReq.text, 'natural habitat', 'Aisoui 正文不能混入口音说明句');
  assert.match(aisouiReq.style, /British/);

  const googleReq = AudioEngine.buildTtsRequest('natural habitat', { model: 'gemini-2.5-flash-preview-tts', accent: 'uk' }, false);
  assert.equal(googleReq.provider, 'google');
  assert.match(googleReq.prompt, /British accent: natural habitat/);
});

test('AudioEngine rejects key/line mismatches before spending a request', async () => {
  assert.match(AudioEngine.keyProviderMismatch({ apiKey: 'sk-live-x', provider: 'google' }), /Aisoui 中转/);
  assert.match(AudioEngine.keyProviderMismatch({ apiKey: 'AIzaSyX', provider: 'aisoui' }), /Google AI Studio 直连/);
  assert.equal(AudioEngine.keyProviderMismatch({ apiKey: 'sk-live-x', provider: 'aisoui' }), '');
  assert.equal(AudioEngine.keyProviderMismatch({ apiKey: 'AIzaSyX', provider: 'google' }), '');
  assert.equal(AudioEngine.keyProviderMismatch({ apiKey: 'sk-live-x' }), '');
  assert.equal(AudioEngine.keyProviderMismatch({ apiKey: 'AIzaSyX' }), '');

  // sk- 密钥 + Google 线路：必须本地拦下，不能把请求发到 Google 换回一句 "API key not valid"
  let calls = 0;
  const mockFetch = async () => { calls++; return { ok: true, json: async () => ({}) }; };
  const badCfg = { apiKey: 'sk-live-mismatch', provider: 'google', model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' };
  await assert.rejects(
    () => AudioEngine.synthesizeAiStudioAudio('notice board', badCfg, mockFetch),
    /Key 与线路不匹配/
  );
  assert.equal(calls, 0);
});

test('AudioEngine storage health reports IndexedDB availability and failure hints', async () => {
  assert.match(AudioEngine.describeStorageError('QuotaExceededError'), /空间不足/);
  assert.match(AudioEngine.describeStorageError('SecurityError'), /file:\/\//);
  assert.match(AudioEngine.describeStorageError('NO_INDEXEDDB'), /不支持 IndexedDB/);
  assert.equal(AudioEngine.describeStorageError(''), '本地存储不可用');

  const h = await AudioEngine.getStorageHealth();
  assert.equal(typeof h.dbOpen, 'boolean');
  assert.equal(typeof h.errorCount, 'number');
  assert.equal(typeof h.memCount, 'number');
  // Node 环境没有 indexedDB：必须给出可读原因，而不是静默返回 0
  assert.equal(h.indexedDbAvailable, false);
  assert.equal(h.dbOpen, false);
  assert.match(h.hint, /IndexedDB/);

  // 真实写-读-删探测：写不进去时必须明确报告失败原因
  const probe = await AudioEngine.probeStorageRoundTrip();
  assert.equal(probe.ok, false);
  assert.ok(probe.errorName, 'probe must report a reason');
});

test('AudioEngine classifies 503/429/401 errors and backs off exponentially', () => {
  assert.equal(AudioEngine.classifyTtsError({ status: 503, message: '请求过于频繁，请稍后再试' }), 'rate_limit');
  assert.equal(AudioEngine.classifyTtsError({ status: 429, message: 'requests per day exceeded' }), 'quota_daily');
  assert.equal(AudioEngine.classifyTtsError({ status: 429, message: 'rate limited' }), 'rate_limit');
  assert.equal(AudioEngine.classifyTtsError({ status: 500 }), 'transient');
  assert.equal(AudioEngine.classifyTtsError({ status: 0 }), 'transient');
  assert.equal(AudioEngine.classifyTtsError({}), 'transient');
  assert.equal(AudioEngine.classifyTtsError({ status: 401, message: 'API Key 无效' }), 'fatal');
  assert.equal(AudioEngine.classifyTtsError({ status: 402 }), 'fatal');

  const d1 = AudioEngine.nextRetryDelayMs(1, { status: 503 }, 100);
  const d5 = AudioEngine.nextRetryDelayMs(5, { status: 503 }, 100);
  assert.ok(d1 >= 100 && d1 <= 900, 'first retry ~base + jitter');
  assert.ok(d5 >= 1600 && d5 <= 2400, 'later retries back off further');
  assert.ok(AudioEngine.nextRetryDelayMs(9, { status: 503 }, 100000) <= 120800, 'retry delay must be capped');
});

test('AudioEngine keeps the AI lane alive through 503s by retrying until success', async () => {
  await AudioEngine.clearAudioCache();
  const wavB64 = Buffer.from(AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 200), 24000)).toString('base64');
  let calls = 0;
  const mockFetch = async (url) => {
    assert.equal(url, 'https://api.aisoui.com/v1/audio/speech');
    calls++;
    if (calls <= 2) {
      return { ok: false, status: 503, json: async () => ({ error: '请求过于频繁，请稍后再试' }) };
    }
    return { ok: true, json: async () => ({ audio: [{ data: wavB64, mimeType: 'audio/wav' }] }) };
  };
  const cfg = {
    apiKey: 'sk-live-retry',
    provider: 'aisoui',
    model: 'gemini-3.8-flash-tts',
    voiceName: 'Kore',
    accent: 'uk'
  };

  await AudioEngine.startCorpusInit({
    cfg,
    wordsList: [{ w: 'notice board' }],
    initType: 'phrases',
    phraseProvider: 'aistudio',
    batchSize: 1,
    aiConcurrency: 1,
    retryBaseMs: 15,
    fetchImpl: mockFetch
  });

  const st = AudioEngine.getCorpusInitState();
  assert.equal(calls, 3, 'two 503s then one success');
  assert.equal(st.lanes.ai.status, 'done', '503 must not kill the lane');
  const keys = await AudioEngine.getCachedKeysSet();
  assert.ok(keys.has(AudioEngine.makeCacheKey('notice board', cfg)), 'clip cached after retry');
});

test('AudioEngine regenerateAudio drops the cached clip and synthesizes a fresh one', async () => {
  await AudioEngine.clearAudioCache();
  const wavB64 = Buffer.from(AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 180), 24000)).toString('base64');
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return { ok: true, json: async () => ({ audio: [{ data: wavB64, mimeType: 'audio/wav' }] }) };
  };
  const cfg = { apiKey: 'sk-live-regen', provider: 'aisoui', model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' };

  const first = await AudioEngine.regenerateAudio('notice board', 'aistudio', { cfg, fetchImpl: mockFetch });
  assert.equal(first.source, 'gemini');
  assert.equal(calls, 1);

  // 第二次「重新生成」必须重新请求上游，说明旧缓存确实被清掉了
  const second = await AudioEngine.regenerateAudio('notice board', 'aistudio', { cfg, fetchImpl: mockFetch });
  assert.equal(second.source, 'gemini');
  assert.equal(calls, 2);

  // 单个单词走免费词典，同样先删缓存再重拉
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, ...new Array(240).fill(0x11)]).buffer;
  let dictCalls = 0;
  const dictMock = async (url) => {
    dictCalls++;
    if (url.includes('api.dictionaryapi.dev')) {
      return { ok: true, json: async () => ([{ phonetics: [{ audio: 'https://example.com/mp3/bananas.mp3' }] }]) };
    }
    return { ok: true, headers: { get: () => 'audio/mpeg' }, arrayBuffer: async () => fakeMp3.slice(0) };
  };
  const word = await AudioEngine.regenerateAudio('bananas', 'aistudio', { fetchImpl: dictMock });
  assert.equal(word.source, 'dict');
  assert.ok(dictCalls >= 2);
});

test('AudioEngine regenerateAudio keeps the previous clip when the upstream fails', async () => {
  await AudioEngine.clearAudioCache();
  const wavB64 = Buffer.from(AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 160), 24000)).toString('base64');
  const cfg = { apiKey: 'sk-live-keep', provider: 'aisoui', model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' };
  const okFetch = async () => ({ ok: true, json: async () => ({ audio: [{ data: wavB64, mimeType: 'audio/wav' }] }) });

  await AudioEngine.synthesizeAiStudioAudio('notice board', cfg, okFetch);
  const key = AudioEngine.makeCacheKey('notice board', cfg);
  assert.ok((await AudioEngine.getCachedKeysSet()).has(key));

  // 重新生成失败时，不许把用户手里能听的旧音频弄丢
  const badFetch = async () => ({ ok: false, status: 503, json: async () => ({ error: '请求过于频繁，请稍后再试' }) });
  await assert.rejects(
    () => AudioEngine.regenerateAudio('notice board', 'aistudio', { cfg, fetchImpl: badFetch }),
    /503/
  );
  assert.ok((await AudioEngine.getCachedKeysSet()).has(key), '旧音频必须保留，重听仍然可用');
});

test('AudioEngine does not re-fetch single words that already have a playable URL', async () => {
  await AudioEngine.clearAudioCache();
  const urlOnlyFetch = async (url) => {
    if (url.includes('api.dictionaryapi.dev')) {
      return { ok: true, json: async () => ([{ phonetics: [{ audio: 'https://dict.youdao.com/dictvoice?audio=zucchini&type=2' }] }]) };
    }
    // 音频二进制被 CORS/403 拦掉，只剩直链可用
    return { ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) };
  };

  await AudioEngine.startCorpusInit({
    wordsList: [{ w: 'zucchini', ch: '3.2' }],
    initType: 'singles',
    phraseProvider: 'aistudio',
    singleConcurrency: 1,
    fetchImpl: urlOnlyFetch
  });
  let st = AudioEngine.getCorpusInitState();
  assert.equal(st.lanes.single.cached, 0);
  assert.equal(st.lanes.single.youdaoReady, 1, '只剩直链的词应记为已就绪');

  // 第二轮：既然已经有可播放直链，就一个请求都不该再发
  let calls = 0;
  const countingFetch = async () => { calls++; throw new Error('should not fetch again'); };
  await AudioEngine.startCorpusInit({
    wordsList: [{ w: 'zucchini', ch: '3.2' }],
    initType: 'singles',
    phraseProvider: 'aistudio',
    singleConcurrency: 1,
    fetchImpl: countingFetch
  });
  st = AudioEngine.getCorpusInitState();
  assert.equal(calls, 0, '有直链的单词不该每轮重拉');
  assert.equal(st.lanes.single.youdaoReady, 1);
  assert.equal(st.lanes.single.sessionAdded, 0);
});

test('AudioEngine Aisoui error body surfaces as readable status-mapped message', async () => {
  await AudioEngine.clearAudioCache();
  const cfg = { apiKey: 'sk-live-bad', provider: 'aisoui', model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' };
  const mockFetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: 'API Key 无效或已吊销，请在控制台重新创建' })
  });
  await assert.rejects(
    () => AudioEngine.synthesizeAiStudioAudio('notice board', cfg, mockFetch),
    (err) => {
      assert.equal(err.status, 401);
      assert.match(err.message, /401/);
      assert.match(err.message, /API Key 无效/);
      return true;
    }
  );
});

function makeSyntheticTonePcm(sampleRate, durationMs, amp = 8000) {
  const samples = Math.floor(sampleRate * (durationMs / 1000));
  const buf = new ArrayBuffer(samples * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples; i++) {
    const val = Math.round(amp * Math.sin(2 * Math.PI * 400 * (i / sampleRate)));
    view.setInt16(i * 2, val, true);
  }
  return new Uint8Array(buf);
}

function concatUint8(chunks) {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

test('AudioEngine trimPcmSilence trims leading and trailing silence cleanly', () => {
  const sr = 24000;
  const lead = new Uint8Array(Math.floor(sr * 0.5) * 2); // 500ms silence
  const tone = makeSyntheticTonePcm(sr, 400);              // 400ms tone
  const tail = new Uint8Array(Math.floor(sr * 0.5) * 2); // 500ms silence
  const combined = concatUint8([lead, tone, tail]);

  const trimmed = AudioEngine.trimPcmSilence(combined, sr);
  const trimmedMs = ((trimmed.byteLength / 2) / sr) * 1000;
  // 400ms tone + 45ms pre-pad + 75ms post-pad ≈ 520ms (well under original 1400ms)
  assert.ok(trimmedMs >= 420 && trimmedMs <= 620, `Expected ~520ms, got ${trimmedMs}ms`);
});

test('AudioEngine splitBatchPcm splits 3 words by silence and rejects mismatched count', () => {
  const sr = 24000;
  const t1 = makeSyntheticTonePcm(sr, 350);
  const g1 = new Uint8Array(Math.floor(sr * 0.6) * 2);
  const t2 = makeSyntheticTonePcm(sr, 380);
  const g2 = new Uint8Array(Math.floor(sr * 0.6) * 2);
  const t3 = makeSyntheticTonePcm(sr, 360);
  const batchPcm = concatUint8([g1, t1, g1, t2, g2, t3, g1]);

  const slices = AudioEngine.splitBatchPcm(batchPcm, sr, 3);
  assert.ok(Array.isArray(slices));
  assert.equal(slices.length, 3);
  slices.forEach((s) => {
    const ms = ((s.byteLength / 2) / sr) * 1000;
    assert.ok(ms >= 350 && ms <= 560, `Slice duration out of range: ${ms}ms`);
  });

  // Verification gate must return null if expectedCount does not match actual pauses
  const rejected = AudioEngine.splitBatchPcm(batchPcm, sr, 4);
  assert.equal(rejected, null);
});

test('AudioEngine .icpack packClipsToBuffer and unpackClipsFromBuffer round-trip cleanly', () => {
  const wav1 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 100), 24000);
  const wav2 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 120), 24000);
  const input = [
    { key: 'gemini-2.5-flash-preview-tts|Kore|uk|accommodation', mimeType: 'audio/wav', buffer: wav1 },
    { key: 'gemini-2.5-flash-preview-tts|Kore|uk|a great variety of', mimeType: 'audio/wav', buffer: wav2 }
  ];

  const packed = AudioEngine.packClipsToBuffer(input);
  const unpacked = AudioEngine.unpackClipsFromBuffer(packed);
  assert.equal(unpacked.length, 2);
  assert.equal(unpacked[0].key, input[0].key);
  assert.equal(unpacked[1].key, input[1].key);
  assert.equal(unpacked[0].buffer.byteLength, wav1.byteLength);
  assert.equal(unpacked[1].buffer.byteLength, wav2.byteLength);
  assert.deepEqual(new Uint8Array(unpacked[0].buffer), new Uint8Array(wav1));
  assert.deepEqual(new Uint8Array(unpacked[1].buffer), new Uint8Array(wav2));
});

function pearsonCorrelation(arrA, arrB) {
  const n = Math.min(arrA.length, arrB.length);
  let sumA = 0, sumB = 0;
  for (let i = 0; i < n; i++) { sumA += arrA[i]; sumB += arrB[i]; }
  const meanA = sumA / n, meanB = sumB / n;
  let num = 0, denA = 0, denB = 0;
  for (let i = 0; i < n; i++) {
    const da = arrA[i] - meanA;
    const db = arrB[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  return num / Math.sqrt(denA * denB);
}

test('AudioEngine IMA-ADPCM cloud codec achieves >4.5x compression with >0.98 waveform correlation', () => {
  const sr24 = 24000;
  const pcm24Bytes = makeSyntheticTonePcm(sr24, 600, 12000); // 600ms 24kHz 16-bit PCM
  const wav24 = AudioEngine.pcmToWavBuffer(pcm24Bytes, sr24);

  const wire = AudioEngine.encodeClipForCloud({
    key: 'gemini-2.5-flash-preview-tts|Kore|uk|accommodation',
    mimeType: 'audio/wav',
    buffer: wav24
  });
  assert.equal(wire.sr, 16000);
  const ratio = wav24.byteLength / wire.d.length;
  assert.ok(ratio > 4.5, `Expected compression ratio > 4.5x, got ${ratio.toFixed(2)}x`);

  const decoded = AudioEngine.decodeClipFromCloud(wire);
  assert.equal(decoded.key, wire.k);
  assert.equal(decoded.mimeType, 'audio/wav');

  // Compare resampled 16kHz reference vs decoded 16kHz waveform
  const refView = new DataView(pcm24Bytes.buffer, pcm24Bytes.byteOffset, pcm24Bytes.byteLength);
  const ref24 = new Int16Array(pcm24Bytes.byteLength / 2);
  for (let i = 0; i < ref24.length; i++) ref24[i] = refView.getInt16(i * 2, true);
  const ref16 = AudioEngine.resampleInt16(ref24, 24000, 16000);

  const decView = new DataView(decoded.buffer, 44);
  const dec16 = new Int16Array((decoded.buffer.byteLength - 44) / 2);
  for (let i = 0; i < dec16.length; i++) dec16[i] = decView.getInt16(i * 2, true);

  const corr = pearsonCorrelation(ref16, dec16);
  assert.ok(corr > 0.98, `Expected waveform correlation > 0.98, got ${corr.toFixed(4)}`);
});

test('SyncManager syncAudioWithGist uploads sharded clips, skips duplicates, and restores on fresh device', async () => {
  await AudioEngine.clearAudioCache();
  const wav1 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 200, 9000), 24000);
  const wav2 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 220, 9000), 24000);
  const k1 = 'gemini-2.5-flash-preview-tts|Kore|uk|bananas';
  const k2 = 'gemini-2.5-flash-preview-tts|Kore|uk|hostel';

  await AudioEngine.putCachedRecordsBatch([
    { key: k1, mimeType: 'audio/wav', buffer: wav1 },
    { key: k2, mimeType: 'audio/wav', buffer: wav2 }
  ]);

  // Mock GitHub Gist store in memory
  const gistsDb = new Map();
  let nextId = 1;
  const mockFetch = async (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    if (url.includes('/gists?per_page=100') && method === 'GET') {
      const list = Array.from(gistsDb.values()).map(g => ({
        id: g.id,
        files: Object.fromEntries(Object.keys(g.files).map(fn => [fn, { filename: fn }]))
      }));
      return { ok: true, json: async () => list };
    }
    if (url.endsWith('/gists') && method === 'POST') {
      const body = JSON.parse(opts.body);
      const id = 'audio_gist_' + (nextId++);
      const rec = { id, description: body.description, files: {} };
      for (const [fn, fobj] of Object.entries(body.files)) {
        rec.files[fn] = { filename: fn, content: fobj.content, truncated: false };
      }
      gistsDb.set(id, rec);
      return { ok: true, json: async () => rec };
    }
    const m = url.match(/\/gists\/([^/?]+)$/);
    if (m && method === 'GET') {
      const rec = gistsDb.get(decodeURIComponent(m[1]));
      if (!rec) return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
      return { ok: true, json: async () => rec };
    }
    if (m && method === 'PATCH') {
      const rec = gistsDb.get(decodeURIComponent(m[1]));
      const body = JSON.parse(opts.body);
      for (const [fn, fobj] of Object.entries(body.files)) {
        rec.files[fn] = { filename: fn, content: fobj.content, truncated: false };
      }
      return { ok: true, json: async () => rec };
    }
    throw new Error('Unexpected fetch ' + method + ' ' + url);
  };

  // 1. Device A initial upload
  const storeA = Sync.createEmptyStore();
  const res1 = await Sync.syncAudioWithGist({ token: 'ghp_test' }, storeA, AudioEngine, { fetchImpl: mockFetch });
  assert.equal(res1.uploaded, 2);
  assert.equal(res1.downloaded, 0);
  assert.equal(res1.totalCloudClips, 2);
  assert.equal(res1.gistIds.length, 1);

  // 2. Device A second sync should skip duplicates
  const res2 = await Sync.syncAudioWithGist({ token: 'ghp_test' }, res1.store, AudioEngine, { fetchImpl: mockFetch });
  assert.equal(res2.uploaded, 0);
  assert.equal(res2.downloaded, 0);
  assert.equal(res2.totalCloudClips, 2);

  // 3. Fresh Device B clears local cache and restores from cloud via auto-discovery
  await AudioEngine.clearAudioCache();
  assert.equal(await AudioEngine.getCachedClipCount(), 0);
  const storeB = Sync.createEmptyStore();
  const res3 = await Sync.syncAudioWithGist({ token: 'ghp_test' }, storeB, AudioEngine, { fetchImpl: mockFetch });
  assert.equal(res3.downloaded, 2);
  assert.equal(res3.uploaded, 0);
  assert.equal(await AudioEngine.getCachedClipCount(), 2);

  // 4. mergeProgress unions audioCloud.gistIds cleanly
  const merged = Sync.mergeProgress({ audioCloud: { gistIds: ['g1'] } }, { audioCloud: { gistIds: ['g1', 'g2'] } });
  assert.deepEqual(merged.audioCloud.gistIds, ['g1', 'g2']);
});

test('FSRS interleaveByGroup and buildInterleavedQueue mix chapters and reviews cleanly', () => {
  // Deterministic PRNG (LCG)
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const items = [
    { w: 'a1', ch: '5.2' }, { w: 'a2', ch: '5.2' }, { w: 'a3', ch: '5.2' },
    { w: 'b1', ch: '3.2' }, { w: 'b2', ch: '3.2' }, { w: 'b3', ch: '3.2' },
    { w: 'c1', ch: '4.2' }, { w: 'c2', ch: '4.2' }, { w: 'c3', ch: '4.2' }
  ];
  const interleaved = FSRS.interleaveByGroup(items, x => x.ch, rng);
  assert.equal(interleaved.length, 9);
  for (let i = 1; i < interleaved.length; i++) {
    assert.notEqual(interleaved[i].ch, interleaved[i - 1].ch, `Adjacent same chapter at index ${i}`);
  }

  const dueReview = [
    { w: 'r1', ch: '5.2' }, { w: 'r2', ch: '3.2' }, { w: 'r3', ch: '4.2' }, { w: 'r4', ch: '11.1' }
  ];
  const newItems = [
    { w: 'n1', ch: '5.3' }, { w: 'n2', ch: '3.3' }, { w: 'n3', ch: '4.3' }, { w: 'n4', ch: '11.2' }
  ];
  const mixed = FSRS.buildInterleavedQueue({ dueLearning: [], dueReview, newItems, rng });
  assert.equal(mixed.length, 8);
  const firstHalfNew = mixed.slice(0, 4).filter(x => x.w.startsWith('n')).length;
  const secondHalfRev = mixed.slice(4).filter(x => x.w.startsWith('r')).length;
  assert.ok(firstHalfNew >= 1 && secondHalfRev >= 1, 'Reviews and new items should be interleaved across the queue');
});

test('AudioEngine isMultiWordPhrase routes single words vs >=2-word phrases accurately', () => {
  assert.equal(AudioEngine.isMultiWordPhrase('accommodation'), false);
  assert.equal(AudioEngine.isMultiWordPhrase('RA(research assistant)'), false);
  assert.equal(AudioEngine.isMultiWordPhrase('archaeologist=archeologist'), false);
  assert.equal(AudioEngine.isMultiWordPhrase('notice board'), true);
  assert.equal(AudioEngine.isMultiWordPhrase('a great variety of'), true);
  assert.equal(AudioEngine.isMultiWordPhrase('give sb. A sack'), true);
});

test('AudioEngine encodeClipForCloud and decodeClipFromCloud pass through audio/mpeg MP3 bytes', () => {
  const mp3Fake = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x11, 0x22, 0x33]).buffer;
  const wire = AudioEngine.encodeClipForCloud({
    key: 'dict|uk|bananas',
    mimeType: 'audio/mpeg',
    buffer: mp3Fake
  });
  assert.equal(wire.mt, 'audio/mpeg');
  assert.equal(wire.sr, undefined);

  const decoded = AudioEngine.decodeClipFromCloud(wire);
  assert.equal(decoded.key, 'dict|uk|bananas');
  assert.equal(decoded.mimeType, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(decoded.buffer), new Uint8Array(mp3Fake));
});

test('FSRS evaluateFamiliarity scores reaction speed, replays, backspaces, failures, and persists card telemetry', () => {
  const fresh = FSRS.createCard({ w: 'accommodation' }, '3.2');
  assert.equal(FSRS.getCardFamiliarity(fresh).label, '未测试');

  // 1. Fast accurate response with 0 replays & 0 backspaces -> high familiarity & Easy (4)
  const fastEval = FSRS.evaluateFamiliarity({
    ok: true,
    durationMs: 1400,
    replays: 0,
    backspaces: 0,
    hintUsed: false,
    wordLen: 13,
    prevCard: fresh
  });
  assert.ok(fastEval.score >= 90, `Expected mastered familiarity >= 90, got ${fastEval.score}`);
  assert.equal(fastEval.grade, 4);
  assert.equal(fastEval.label, '掌握');

  // 2. Heavy replays + backspaces + slow time -> Hard (2) and reduced familiarity
  const hesitantEval = FSRS.evaluateFamiliarity({
    ok: true,
    durationMs: 9200,
    replays: 2,
    backspaces: 5,
    hintUsed: false,
    wordLen: 13,
    prevCard: fresh
  });
  assert.ok(hesitantEval.score < 55, `Expected low familiarity < 55, got ${hesitantEval.score}`);
  assert.equal(hesitantEval.grade, 2);
  assert.ok(hesitantEval.reasons.some(r => r.includes('重听 2 次')));
  assert.ok(hesitantEval.reasons.some(r => r.includes('退格修改 5 次')));

  // 3. Review card persistence updates fam, streak, avgMs, replaysTotal, hist (max 5)
  let card = fresh;
  const t0 = new Date('2026-12-09T10:00:00+08:00').getTime();
  for (let i = 0; i < 6; i++) {
    const ok = i !== 2; // fail on attempt 2
    const ev = FSRS.evaluateFamiliarity({
      ok,
      durationMs: ok ? 1800 : 4200,
      replays: ok ? 0 : 2,
      backspaces: ok ? 0 : 3,
      hintUsed: false,
      wordLen: 13,
      prevCard: card
    });
    const res = FSRS.reviewCard(card, ev.grade, t0 + i * 60000, 0.92, {
      ok,
      durationMs: ok ? 1800 : 4200,
      replays: ok ? 0 : 2,
      backspaces: ok ? 0 : 3,
      famScore: ev.score
    });
    card = res.card;
    if (i === 2) {
      assert.equal(card.streak, 0);
      assert.ok(card.fam <= 38, `Expected failure cap <= 38, got ${card.fam}`);
    }
  }
  assert.equal(card.hist.length, 5);
  assert.equal(card.streak, 3);
  assert.equal(card.replaysTotal, 2);
  assert.ok(card.avgMs > 0);
  assert.ok(card.fam >= 70);
});

test('SyncManager mergeCards preserves fam, avgMs, max replaysTotal, and dedupes hist capped at 5', () => {
  const localCard = {
    w: 'environment', ch: '3.3', st: 2, d: 5.0, s: 6.0, due: 9000, last: 5000,
    reps: 3, lapses: 1, fam: 74, streak: 2, avgMs: 2200, replaysTotal: 3,
    hist: [
      { t: 1000, ok: 1, ms: 2000, rep: 0, bs: 0, g: 3, fam: 70 },
      { t: 2000, ok: 0, ms: 4000, rep: 2, bs: 3, g: 1, fam: 30 },
      { t: 5000, ok: 1, ms: 1900, rep: 0, bs: 0, g: 4, fam: 74 }
    ],
    lastTyped: '', errTags: ['拼写混淆'], note: '', noteUpdatedAt: 0
  };
  const remoteCard = {
    w: 'environment', ch: '3.3', st: 2, d: 4.8, s: 10.0, due: 12000, last: 7000,
    reps: 4, lapses: 1, fam: 82, streak: 3, avgMs: 2050, replaysTotal: 4,
    hist: [
      { t: 2000, ok: 0, ms: 4000, rep: 2, bs: 3, g: 1, fam: 30 },
      { t: 3000, ok: 1, ms: 2100, rep: 0, bs: 0, g: 3, fam: 60 },
      { t: 4000, ok: 1, ms: 1800, rep: 0, bs: 0, g: 3, fam: 72 },
      { t: 7000, ok: 1, ms: 1600, rep: 0, bs: 0, g: 4, fam: 82 }
    ],
    lastTyped: '', errTags: [], note: '', noteUpdatedAt: 0
  };

  const merged = Sync.mergeCards(localCard, remoteCard);
  assert.equal(merged.fam, 82);
  assert.equal(merged.streak, 3);
  assert.equal(merged.avgMs, 2050);
  assert.equal(merged.replaysTotal, 4);
  assert.equal(merged.hist.length, 5);
  assert.deepEqual(merged.hist.map(h => h.t), [2000, 3000, 4000, 5000, 7000]);
});

test('FSRS buildInterleavedQueue interleaves dueLearning into early window and respects avoidFirstKey', () => {
  let seed = 101;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const dueLearning = [
    { key: 'l1', w: 'l1', ch: '5.2' },
    { key: 'l2', w: 'l2', ch: '3.2' }
  ];
  const dueReview = [
    { key: 'r1', w: 'r1', ch: '4.2' },
    { key: 'r2', w: 'r2', ch: '5.3' },
    { key: 'r3', w: 'r3', ch: '3.3' },
    { key: 'r4', w: 'r4', ch: '11.1' }
  ];
  const newItems = [
    { key: 'n1', w: 'n1', ch: '5.1' },
    { key: 'n2', w: 'n2', ch: '3.1' },
    { key: 'n3', w: 'n3', ch: '4.1' },
    { key: 'n4', w: 'n4', ch: '11.2' }
  ];

  const firstRun = FSRS.buildInterleavedQueue({
    dueLearning: dueLearning.slice(),
    dueReview: dueReview.slice(),
    newItems: newItems.slice(),
    rng
  });
  assert.equal(firstRun.length, 10);
  // Both learning items appear in the early portion of the queue
  assert.ok(firstRun.slice(0, 6).filter(x => x.key.startsWith('l')).length >= 1);

  // Even when a single dueLearning item exists, avoidFirstKey prevents it from locking slot 0
  for (const prevFirst of ['l1', 'r1', 'n1']) {
    const q = FSRS.buildInterleavedQueue({
      dueLearning: [{ key: 'l1', w: 'l1', ch: '5.2' }],
      dueReview: dueReview.slice(),
      newItems: newItems.slice(),
      avoidFirstKey: prevFirst,
      rng
    });
    assert.notEqual(q[0].key, prevFirst, `Expected first item not to repeat ${prevFirst}`);
  }
});

test('AudioEngine startCorpusInit runs dual lanes concurrently (AI phrases + single words/Youdao)', async () => {
  await AudioEngine.clearAudioCache();
  const pcmB64 = Buffer.from(makeSyntheticTonePcm(24000, 80, 7000)).toString('base64');
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, ...new Array(240).fill(0x11)]).buffer;

  let aiActive = 0, aiPeak = 0;
  let sgActive = 0, sgPeak = 0;

  const mockFetch = async (url) => {
    if (url.includes(':generateContent')) {
      aiActive++;
      aiPeak = Math.max(aiPeak, aiActive);
      await new Promise(r => setTimeout(r, 25));
      aiActive--;
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcmB64 } }] } }]
        })
      };
    }
    if (url.includes('api.dictionaryapi.dev') || url.includes('dict.youdao.com') || url.includes('example.com/mp3')) {
      sgActive++;
      sgPeak = Math.max(sgPeak, sgActive);
      await new Promise(r => setTimeout(r, 25));
      sgActive--;
      if (url.includes('api.dictionaryapi.dev')) {
        // Test dictionary fallback to Youdao UK
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return {
        ok: true,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => fakeMp3.slice(0)
      };
    }
    throw new Error('Unexpected URL ' + url);
  };

  const wordsList = [
    { w: 'a great variety of', ch: '5.3' },
    { w: 'notice board', ch: '5.2' },
    { w: 'credit card', ch: '5.1' },
    { w: 'bus stop', ch: '5.1' },
    { w: 'bananas', ch: '3.2' },
    { w: 'hostel', ch: '3.2' },
    { w: 'library', ch: '3.1' },
    { w: 'campus', ch: '3.1' },
    { w: 'passport', ch: '3.4' },
    { w: 'tickets', ch: '3.4' }
  ];

  const states = [];
  const off = AudioEngine.onCorpusInitProgress((s) => states.push(s));
  await AudioEngine.startCorpusInit({
    initType: 'dual',
    cfg: { apiKey: 'AIzaTestDual', model: 'gemini-2.5-flash-preview-tts', voiceName: 'Kore', accent: 'uk' },
    wordsList,
    mode: 'single',
    aiConcurrency: 3,
    singleConcurrency: 4,
    fetchImpl: mockFetch
  });
  off();

  const final = AudioEngine.getCorpusInitState();
  assert.equal(final.status, 'done');
  assert.equal(final.running, false);
  assert.equal(final.total, 10);
  assert.equal(final.cached, 10);
  assert.equal(final.lanes.ai.cached, 4);
  assert.equal(final.lanes.single.cached, 6);
  assert.ok(aiPeak >= 2, `Expected parallel AI lane peak >= 2, got ${aiPeak}`);
  assert.ok(sgPeak >= 2, `Expected parallel single-word lane peak >= 2, got ${sgPeak}`);
  assert.equal(await AudioEngine.getCachedClipCount(), 10);
  assert.ok(states.length >= 2);
});

test('AudioEngine dual-lane fault isolation keeps caching single words even if AI hits daily 429 quota', async () => {
  await AudioEngine.clearAudioCache();
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, ...new Array(240).fill(0x22)]).buffer;

  const mockFetch = async (url) => {
    if (url.includes(':generateContent')) {
      return {
        ok: false,
        status: 429,
        json: async () => ({ error: { message: 'Quota exceeded for PerDay limit' } })
      };
    }
    if (url.includes('api.dictionaryapi.dev')) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    if (url.includes('dict.youdao.com')) {
      await new Promise(r => setTimeout(r, 10));
      return {
        ok: true,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => fakeMp3.slice(0)
      };
    }
    throw new Error('Unexpected URL ' + url);
  };

  const cfg = { apiKey: 'AIzaQuota', model: 'gemini-2.5-flash-preview-tts', voiceName: 'Kore', accent: 'uk' };
  await AudioEngine.startCorpusInit({
    initType: 'dual',
    cfg,
    wordsList: [
      { w: 'notice board', ch: '5.2' },
      { w: 'museum', ch: '3.2' },
      { w: 'garden', ch: '3.2' }
    ],
    mode: 'single',
    aiConcurrency: 2,
    singleConcurrency: 3,
    fetchImpl: mockFetch
  });

  const final = AudioEngine.getCorpusInitState();
  assert.equal(final.lanes.ai.status, 'quota_daily');
  assert.equal(final.lanes.ai.fallbackCached, 1);
  assert.equal(final.lanes.single.status, 'done');
  assert.equal(final.lanes.single.cached, 2);
  assert.equal(await AudioEngine.getCachedClipCount(), 3);
  const keysAfterQuota = await AudioEngine.getCachedKeysSet();
  assert.ok(keysAfterQuota.has(AudioEngine.makePhraseFallbackCacheKey('notice board')));
  assert.ok(AudioEngine.isGeminiQuotaExhaustedToday(cfg.apiKey));
});

test('AudioEngine auto-overwrites temporary fallback clips with Gemini WAV once quota recovers and keeps cloud Gist clean', async () => {
  await AudioEngine.clearAudioCache();
  const cfg = { apiKey: 'AIzaRecovered', model: 'gemini-2.5-flash-preview-tts', voiceName: 'Kore', accent: 'uk' };
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, ...new Array(240).fill(0x22)]).buffer;
  const pcmB64 = Buffer.from(makeSyntheticTonePcm(24000, 100, 8000)).toString('base64');

  // Step 1: Simulate exhausted quota -> fallback clip cached under fallback|uk|notice board
  await AudioEngine.fetchAndCachePhraseFallbackAudio('notice board', async () => ({
    ok: true,
    headers: { get: () => 'audio/mpeg' },
    arrayBuffer: async () => fakeMp3.slice(0)
  }));
  const fbKey = AudioEngine.makePhraseFallbackCacheKey('notice board');
  assert.ok((await AudioEngine.getCachedKeysSet()).has(fbKey));

  // Verify SyncManager.syncAudioWithGist skips uploading temporary fallback| clips
  let uploadCount = 0;
  const mockCloudFetch = async (url, opts) => {
    if (url.includes('/gists?per_page=100')) return { ok: true, json: async () => [] };
    if (url.endsWith('/gists') && opts && opts.method === 'POST') {
      uploadCount++;
      return { ok: true, json: async () => ({ id: 'g_skip' }) };
    }
    throw new Error('Unexpected fetch ' + url);
  };
  const syncRes = await Sync.syncAudioWithGist({ token: 'ghp_test' }, Sync.createEmptyStore(), AudioEngine, { fetchImpl: mockCloudFetch });
  assert.equal(syncRes.uploaded, 0);
  assert.equal(uploadCount, 0);

  // Step 2: Quota recovers -> startCorpusInit generates real Gemini WAV and removes temporary fallback clip
  const mockRecoveredFetch = async (url) => {
    if (url.includes(':generateContent')) {
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcmB64 } }] } }]
        })
      };
    }
    throw new Error('Unexpected fetch ' + url);
  };

  await AudioEngine.startCorpusInit({
    initType: 'phrases',
    cfg,
    wordsList: [{ w: 'notice board', ch: '5.2' }],
    mode: 'single',
    aiConcurrency: 2,
    fetchImpl: mockRecoveredFetch
  });

  const final = AudioEngine.getCorpusInitState();
  assert.equal(final.lanes.ai.status, 'done');
  assert.equal(final.lanes.ai.cached, 1);
  assert.equal(final.lanes.ai.fallbackCached, 0);
  assert.equal(AudioEngine.isGeminiQuotaExhaustedToday(cfg.apiKey), false);

  const keysAfterRecover = await AudioEngine.getCachedKeysSet();
  assert.ok(keysAfterRecover.has(AudioEngine.makeCacheKey('notice board', cfg)));
  assert.equal(keysAfterRecover.has(fbKey), false, 'Temporary fallback clip must be deleted once overwritten by Gemini');
});

test('AudioEngine float32ToPcm16Bytes clamps and encodes LE 16-bit PCM accurately', () => {
  const f32 = new Float32Array([-1.5, -0.5, 0, 0.5, 1.5]);
  const bytes = AudioEngine.float32ToPcm16Bytes(f32);
  assert.equal(bytes.byteLength, 10);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getInt16(0, true), -32768);
  assert.equal(view.getInt16(2, true), -16384);
  assert.equal(view.getInt16(4, true), 0);
  assert.ok(Math.abs(view.getInt16(6, true) - 16384) <= 1);
  assert.equal(view.getInt16(8, true), 32767);
});

test('AudioEngine synthesizeKokoroAudio caches trimmed WAV, overwrites fallback, and works with cloud IMA-ADPCM codec', async () => {
  await AudioEngine.clearAudioCache();
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, ...new Array(240).fill(0x22)]).buffer;
  await AudioEngine.fetchAndCachePhraseFallbackAudio('notice board', async () => ({
    ok: true,
    headers: { get: () => 'audio/mpeg' },
    arrayBuffer: async () => fakeMp3.slice(0)
  }));
  const fbKey = AudioEngine.makePhraseFallbackCacheKey('notice board');
  assert.ok((await AudioEngine.getCachedKeysSet()).has(fbKey));

  // Build Float32Array tone with silence padding
  const sr = 24000;
  const f32 = new Float32Array(sr); // 1s total: 200ms silence + 500ms tone + 300ms silence
  for (let i = Math.floor(sr * 0.2); i < Math.floor(sr * 0.7); i++) {
    f32[i] = 0.4 * Math.sin(2 * Math.PI * 440 * (i / sr));
  }

  let calls = 0;
  const kCfg = { voice: 'bf_emma', dtype: 'q8', device: 'auto' };
  const first = await AudioEngine.synthesizeKokoroAudio('notice board', kCfg, {
    kokoroSynthImpl: async () => {
      calls++;
      return { audio: f32, sampleRate: sr };
    }
  });
  assert.equal(calls, 1);
  assert.equal(first.fromCache, false);
  assert.equal(first.mimeType, 'audio/wav');

  // Verify cache hit on second call + fallback deleted + cloud ADPCM encoding works
  const second = await AudioEngine.synthesizeKokoroAudio('notice board', kCfg, {
    kokoroSynthImpl: async () => { throw new Error('Should not re-synthesize cached clip'); }
  });
  assert.equal(second.fromCache, true);
  assert.equal((await AudioEngine.getCachedKeysSet()).has(fbKey), false);

  const wire = AudioEngine.encodeClipForCloud({
    key: AudioEngine.makeKokoroCacheKey('notice board', kCfg),
    mimeType: first.mimeType,
    buffer: first.buffer
  });
  assert.equal(wire.sr, 16000);
});

test('AudioEngine startCorpusInit runs Kokoro for both phrases & single words in parallel and caches persistently with zero regen', async () => {
  await AudioEngine.clearAudioCache();
  const f32 = new Float32Array(12000);
  for (let i = 1000; i < 9000; i++) f32[i] = 0.35 * Math.sin(2 * Math.PI * 330 * (i / 24000));

  const kCfg = { voice: 'bm_george', dtype: 'auto', device: 'auto', workers: 4 };
  const wordsList = [
    { w: 'a great variety of', ch: '5.3' },
    { w: 'credit card', ch: '5.1' },
    { w: 'notice board', ch: '5.2' },
    { w: 'bus stop', ch: '5.1' },
    { w: 'car park', ch: '5.1' },
    { w: 'city centre', ch: '5.2' },
    { w: 'museum', ch: '3.2' },
    { w: 'library', ch: '3.1' }
  ];

  let kokoroActive = 0;
  let kokoroPeak = 0;
  await AudioEngine.startCorpusInit({
    initType: 'dual',
    phraseProvider: 'kokoro',
    singleProvider: 'kokoro',
    cfg: { apiKey: '' },
    kokoroCfg: kCfg,
    wordsList,
    aiConcurrency: 4,
    kokoroSynthImpl: async () => {
      kokoroActive++;
      kokoroPeak = Math.max(kokoroPeak, kokoroActive);
      await new Promise(r => setTimeout(r, 20));
      kokoroActive--;
      return { audio: f32, sampleRate: 24000 };
    }
  });

  const final = AudioEngine.getCorpusInitState();
  assert.equal(final.status, 'done');
  assert.equal(final.lanes.ai.provider, 'kokoro');
  assert.equal(final.lanes.single.provider, 'kokoro');
  assert.equal(final.lanes.ai.concurrency, 4);
  assert.equal(final.lanes.ai.cached, 6);
  assert.equal(final.lanes.single.cached, 2);
  assert.ok(kokoroPeak >= 2, `Expected multi-worker Kokoro peak >= 2, got ${kokoroPeak}`);
  assert.equal(await AudioEngine.getCachedClipCount(), 8);

  const keys = await AudioEngine.getCachedKeysSet();
  assert.ok(keys.has(AudioEngine.makeKokoroCacheKey('museum', kCfg)));
  assert.ok(keys.has(AudioEngine.makeKokoroCacheKey('notice board', kCfg)));

  // Re-running init after reload must not re-synthesize already cached clips
  let secondRunSynthCalls = 0;
  await AudioEngine.startCorpusInit({
    initType: 'dual',
    phraseProvider: 'kokoro',
    singleProvider: 'kokoro',
    cfg: { apiKey: '' },
    kokoroCfg: kCfg,
    wordsList,
    aiConcurrency: 4,
    kokoroSynthImpl: async () => {
      secondRunSynthCalls++;
      return { audio: f32, sampleRate: 24000 };
    }
  });
  assert.equal(secondRunSynthCalls, 0);
  assert.equal(AudioEngine.getCorpusInitState().status, 'done');
});

test('AudioEngine normalizeTtsText and prepareKokoroText avoid "uh" injection and enforce punctuation cadence', () => {
  assert.equal(AudioEngine.normalizeTtsText('a great variety of'), 'a great variety of');
  assert.equal(AudioEngine.normalizeTtsText('give sb. A sack'), 'give somebody a sack');
  assert.equal(AudioEngine.prepareKokoroText('bus'), 'bus.');
  assert.equal(AudioEngine.prepareKokoroText('a great variety of'), 'a great variety of.');
  assert.equal(AudioEngine.prepareKokoroText('...'), '');
});

test('AudioEngine validateKokoroPcm16 rejects silence/clipping/runaway and clearKokoroCache preserves non-Kokoro keys', async () => {
  const sr = 24000;
  const goodPcm = AudioEngine.float32ToPcm16Bytes(
    Float32Array.from({ length: 12000 }, (_, i) => 0.35 * Math.sin(2 * Math.PI * 350 * (i / sr)))
  );
  assert.equal(AudioEngine.validateKokoroPcm16(goodPcm, sr, 'bus.').ok, true);

  const silencePcm = new Uint8Array(24000);
  assert.equal(AudioEngine.validateKokoroPcm16(silencePcm, sr, 'bus.').ok, false);
  assert.equal(AudioEngine.validateKokoroPcm16(silencePcm, sr, 'bus.').reason, 'SILENCE');

  const clipPcm = AudioEngine.float32ToPcm16Bytes(new Float32Array(12000).fill(1.0));
  assert.equal(AudioEngine.validateKokoroPcm16(clipPcm, sr, 'bus.').ok, false);
  assert.equal(AudioEngine.validateKokoroPcm16(clipPcm, sr, 'bus.').reason, 'HEAVY_CLIPPING');

  const runawayPcm = AudioEngine.float32ToPcm16Bytes(
    Float32Array.from({ length: sr * 8 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 300 * (i / sr)))
  );
  assert.equal(AudioEngine.validateKokoroPcm16(runawayPcm, sr, 'bus.').ok, false);
  assert.equal(AudioEngine.validateKokoroPcm16(runawayPcm, sr, 'bus.').reason, 'RUNAWAY_DURATION');

  await AudioEngine.clearAudioCache();
  const wav = AudioEngine.pcmToWavBuffer(goodPcm, sr);
  const kKey = AudioEngine.makeKokoroCacheKey('bus', { voice: 'bf_emma' });
  assert.ok(kKey.startsWith('kokoro2|'), `Expected kokoro2| prefix, got ${kKey}`);
  await AudioEngine.putCachedRecordsBatch([
    { key: 'kokoro|bf_emma|bus', mimeType: 'audio/wav', buffer: wav },
    { key: kKey, mimeType: 'audio/wav', buffer: wav },
    { key: 'dict|uk|bus', mimeType: 'audio/wav', buffer: wav }
  ]);
  const removed = await AudioEngine.clearKokoroCache();
  assert.equal(removed, 2);
  const remaining = await AudioEngine.getCachedKeysSet();
  assert.equal(remaining.has('dict|uk|bus'), true);
  assert.equal(remaining.has(kKey), false);
});

test('AudioEngine defaults to gemini-3.8-flash-tts, supports 3.8 Flash & Flash-Lite, and isolates quota by model', async () => {
  await AudioEngine.clearAudioCache();
  AudioEngine.clearGeminiDailyQuotaMark();

  assert.equal(AudioEngine.defaultAiStudioConfig().model, 'gemini-3.8-flash-tts');

  const urls = [];
  const pcmB64 = AudioEngine.bytesToBase64(new Uint8Array([0, 4, 0, 4]));
  const mockFetch = async (url, init) => {
    urls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcmB64 } }]
          }
        }]
      })
    };
  };

  const cfgFlash = { apiKey: 'AIzaTest38', model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' };
  const cfgLite = { apiKey: 'AIzaTest38', model: 'gemini-3.8-flash-lite-tts', voiceName: 'Puck', accent: 'au' };

  const rFlash = await AudioEngine.synthesizeAiStudioAudio('natural habitat', cfgFlash, mockFetch);
  const rLite = await AudioEngine.synthesizeAiStudioAudio('natural habitat', cfgLite, mockFetch);

  assert.equal(urls.length, 2);
  assert.equal(rFlash.fromCache, false);
  assert.equal(rLite.fromCache, false);
  assert.ok(urls[0].url.includes('/v1beta/models/gemini-3.8-flash-tts:generateContent'));
  assert.ok(urls[1].url.includes('/v1beta/models/gemini-3.8-flash-lite-tts:generateContent'));
  assert.equal(urls[0].headers['x-goog-api-key'], 'AIzaTest38');
  assert.deepEqual(urls[0].body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(urls[0].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.equal(urls[1].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');

  // Verify model-scoped daily quota isolation + backwards compatibility
  AudioEngine.markGeminiDailyQuotaExhausted('AIzaTest38', 'gemini-2.5-flash-preview-tts');
  assert.equal(AudioEngine.isGeminiQuotaExhaustedToday('AIzaTest38', 'gemini-2.5-flash-preview-tts'), true);
  assert.equal(AudioEngine.isGeminiQuotaExhaustedToday('AIzaTest38', 'gemini-3.8-flash-tts'), false);
  assert.equal(AudioEngine.isGeminiQuotaExhaustedToday('AIzaTest38', 'gemini-3.8-flash-lite-tts'), false);
  assert.equal(AudioEngine.isGeminiQuotaExhaustedToday('AIzaTest38'), true);

  AudioEngine.clearGeminiDailyQuotaMark();
});

test('AudioEngine getCachedRecordsByKeys returns only requested keys', async () => {
  await AudioEngine.clearAudioCache();
  const wav = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 120, 8000), 24000);
  await AudioEngine.putCachedRecordsBatch([
    { key: 'k_alpha', mimeType: 'audio/wav', buffer: wav },
    { key: 'k_beta', mimeType: 'audio/wav', buffer: wav },
    { key: 'k_gamma', mimeType: 'audio/wav', buffer: wav }
  ]);
  const res = await AudioEngine.getCachedRecordsByKeys(['k_alpha', 'k_gamma', 'k_missing', 'k_alpha']);
  const gotKeys = res.map(r => r.key).sort();
  assert.deepEqual(gotKeys, ['k_alpha', 'k_gamma']);
});

test('SyncManager syncAudioWithGist uses raw_url, caches index by updated_at, skips full scan on 0-diff, and uploads concurrently', async () => {
  await AudioEngine.clearAudioCache();
  Sync.clearAudioCloudMeta();

  const wav = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 140, 8000), 24000);
  const clipA = AudioEngine.encodeClipForCloud({ key: 'gemini-3.8-flash-tts|Kore|uk|alpha phrase', mimeType: 'audio/wav', buffer: wav });
  const clipB = AudioEngine.encodeClipForCloud({ key: 'gemini-3.8-flash-tts|Kore|uk|beta phrase', mimeType: 'audio/wav', buffer: wav });

  const shardJsonA = JSON.stringify([clipA]);
  const shardJsonB = JSON.stringify([clipB]);
  const indexJson1 = JSON.stringify({ version: 1, shards: { 'shard-01.json': [clipA.k] } });
  const indexJson2 = JSON.stringify({ version: 1, shards: { 'shard-01.json': [clipB.k] } });

  let fullGistGetCount = 0;
  let rawIndexGetCount = 0;
  let rawShardGetCount = 0;
  let postInFlight = 0;
  let peakPostInFlight = 0;

  const gistsList = [
    {
      id: 'fast_gid_1',
      updated_at: '2026-12-14T10:00:00Z',
      files: {
        'ielts-fsrs-audio-index.json': { raw_url: 'https://raw.example/fast_gid_1/index.json' },
        'shard-01.json': { raw_url: 'https://raw.example/fast_gid_1/shard-01.json' }
      }
    },
    {
      id: 'fast_gid_2',
      updated_at: '2026-12-14T10:00:01Z',
      files: {
        'ielts-fsrs-audio-index.json': { raw_url: 'https://raw.example/fast_gid_2/index.json' },
        'shard-01.json': { raw_url: 'https://raw.example/fast_gid_2/shard-01.json' }
      }
    }
  ];

  let nextPostId = 1;
  const mockFetch = async (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    if (url.includes('/gists?per_page=100') && method === 'GET') {
      return { ok: true, json: async () => gistsList };
    }
    if (url.endsWith('/index.json')) {
      rawIndexGetCount++;
      assert.ok(!opts || !opts.headers || !opts.headers.Authorization, 'raw_url fetch must not send Authorization header');
      const txt = url.includes('fast_gid_1') ? indexJson1 : indexJson2;
      return { ok: true, text: async () => txt };
    }
    if (url.endsWith('/shard-01.json')) {
      rawShardGetCount++;
      const txt = url.includes('fast_gid_1') ? shardJsonA : shardJsonB;
      return { ok: true, text: async () => txt };
    }
    if (/\/gists\/[^/?]+$/.test(url) && method === 'GET') {
      fullGistGetCount++;
      throw new Error('Should not fall back to full GET /gists/{id} when raw_url succeeds: ' + url);
    }
    if (url.endsWith('/gists') && method === 'POST') {
      postInFlight++;
      peakPostInFlight = Math.max(peakPostInFlight, postInFlight);
      await new Promise(r => setTimeout(r, 25));
      postInFlight--;
      const body = JSON.parse(opts.body);
      const id = 'new_fast_gid_' + (nextPostId++);
      return {
        ok: true,
        json: async () => ({
          id,
          updated_at: '2026-12-14T10:05:00Z',
          files: body.files
        })
      };
    }
    throw new Error('Unexpected fetch ' + method + ' ' + url);
  };

  let fullScanCalls = 0;
  let targetedReadCalls = 0;
  let lastTargetedKeys = [];
  const instrumentedAudio = Object.assign({}, AudioEngine, {
    getAllCachedRecords: async () => {
      fullScanCalls++;
      return AudioEngine.getAllCachedRecords();
    },
    getCachedRecordsByKeys: async (keys) => {
      targetedReadCalls++;
      lastTargetedKeys = keys.slice();
      return AudioEngine.getCachedRecordsByKeys(keys);
    }
  });

  // 1. First sync: pulls indexes + shards via raw_url (0 full GET /gists/{id} calls) and 0 full IDB scans
  const res1 = await Sync.syncAudioWithGist({ token: 'ghp_fast' }, Sync.createEmptyStore(), instrumentedAudio, { fetchImpl: mockFetch });
  assert.equal(res1.downloaded, 2);
  assert.equal(res1.uploaded, 0);
  assert.equal(fullGistGetCount, 0, 'must never call full GET /gists/{id} when raw_url is present');
  assert.equal(rawIndexGetCount, 2);
  assert.equal(rawShardGetCount, 2);
  assert.equal(fullScanCalls, 0, 'must not full-scan IndexedDB on 0-diff sync');
  assert.equal(targetedReadCalls, 0);

  // 2. Second sync with unchanged updated_at: 0 raw_url index requests, 0 shard downloads, 0 IDB scans
  const res2 = await Sync.syncAudioWithGist({ token: 'ghp_fast' }, res1.store, instrumentedAudio, { fetchImpl: mockFetch });
  assert.equal(res2.downloaded, 0);
  assert.equal(res2.uploaded, 0);
  assert.equal(rawIndexGetCount, 2, 'unchanged updated_at must hit metadata cache without refetching index');
  assert.equal(rawShardGetCount, 2);
  assert.equal(fullScanCalls, 0);

  // 3. Delta upload: add >1200 large clips (~15 shards => 2 new Gists) to trigger concurrent POST uploads + targeted key lookup
  const bigTone = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 120, 8000), 24000);
  const newClips = [];
  for (let i = 0; i < 1205; i++) {
    newClips.push({ key: 'gemini-3.8-flash-tts|Kore|uk|bulk_' + i, mimeType: 'audio/wav', buffer: bigTone });
  }
  await AudioEngine.putCachedRecordsBatch(newClips);

  // Pretend existing 2 gists are full (10 shards each) via metaCache or test with fresh store without old gists for concurrent POST verification
  Sync.clearAudioCloudMeta();
  gistsList.length = 0;
  const res3 = await Sync.syncAudioWithGist({ token: 'ghp_fast' }, Sync.createEmptyStore(), instrumentedAudio, { fetchImpl: mockFetch });
  assert.equal(fullScanCalls, 0, 'must use getCachedRecordsByKeys instead of getAllCachedRecords');
  assert.equal(targetedReadCalls, 1);
  assert.equal(lastTargetedKeys.length, 1207); // 2 downloaded earlier + 1205 newly added
  assert.equal(res3.uploaded, 1207);
  assert.ok(peakPostInFlight >= 2, `Expected concurrent POST uploads >= 2, got ${peakPostInFlight}`);

  Sync.clearAudioCloudMeta();
});

test('SyncManager syncAudioWithGist pipelines downloads before all indexes finish, prioritizes queue keys, and filters obsolete models', async () => {
  await AudioEngine.clearAudioCache();
  Sync.clearAudioCloudMeta();

  const wav = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 120, 8000), 24000);
  const clipNewA = AudioEngine.encodeClipForCloud({ key: 'gemini-3.8-flash-tts|Kore|uk|today phrase', mimeType: 'audio/wav', buffer: wav });
  const clipNewB = AudioEngine.encodeClipForCloud({ key: 'gemini-3.8-flash-tts|Kore|uk|later phrase', mimeType: 'audio/wav', buffer: wav });
  const clipDict = AudioEngine.encodeClipForCloud({ key: 'dict|uk|airport', mimeType: 'audio/wav', buffer: wav });
  const clipOldKokoro = AudioEngine.encodeClipForCloud({ key: 'kokoro2|bf_emma|old phrase', mimeType: 'audio/wav', buffer: wav });
  const clipOld25 = AudioEngine.encodeClipForCloud({ key: 'gemini-2.5-flash-preview-tts|Kore|uk|old25', mimeType: 'audio/wav', buffer: wav });

  const gistsList = [
    {
      id: 'pipe_fast_gid',
      updated_at: '2026-12-14T11:00:00Z',
      files: {
        'ielts-fsrs-audio-index.json': { raw_url: 'https://raw.example/pipe_fast/index.json' },
        'shard-later.json': { raw_url: 'https://raw.example/pipe_fast/shard-later.json' },
        'shard-priority.json': { raw_url: 'https://raw.example/pipe_fast/shard-priority.json' },
        'shard-old.json': { raw_url: 'https://raw.example/pipe_fast/shard-old.json' }
      }
    },
    {
      id: 'pipe_slow_gid',
      updated_at: '2026-12-14T11:00:01Z',
      files: {
        'ielts-fsrs-audio-index.json': { raw_url: 'https://raw.example/pipe_slow/index.json' },
        'shard-dict.json': { raw_url: 'https://raw.example/pipe_slow/shard-dict.json' }
      }
    }
  ];

  const events = [];
  let slowIndexFinished = false;
  let shardDownloadedWhileSlowIndexPending = false;
  let oldShardRequested = false;

  const mockFetch = async (url) => {
    if (url.includes('/gists?per_page=100')) {
      return { ok: true, json: async () => gistsList };
    }
    if (url.endsWith('/pipe_fast/index.json')) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          version: 1,
          shards: {
            'shard-later.json': [clipNewB.k],
            'shard-priority.json': [clipNewA.k],
            'shard-old.json': [clipOldKokoro.k, clipOld25.k]
          }
        })
      };
    }
    if (url.endsWith('/pipe_slow/index.json')) {
      await new Promise(r => setTimeout(r, 90));
      slowIndexFinished = true;
      return {
        ok: true,
        text: async () => JSON.stringify({
          version: 1,
          shards: { 'shard-dict.json': [clipDict.k] }
        })
      };
    }
    if (url.endsWith('/shard-priority.json')) {
      if (!slowIndexFinished) shardDownloadedWhileSlowIndexPending = true;
      events.push('shard-priority');
      return { ok: true, text: async () => JSON.stringify([clipNewA]) };
    }
    if (url.endsWith('/shard-later.json')) {
      if (!slowIndexFinished) shardDownloadedWhileSlowIndexPending = true;
      events.push('shard-later');
      return { ok: true, text: async () => JSON.stringify([clipNewB]) };
    }
    if (url.endsWith('/shard-dict.json')) {
      events.push('shard-dict');
      return { ok: true, text: async () => JSON.stringify([clipDict]) };
    }
    if (url.endsWith('/shard-old.json')) {
      oldShardRequested = true;
      return { ok: true, text: async () => JSON.stringify([clipOldKokoro, clipOld25]) };
    }
    throw new Error('Unexpected URL ' + url);
  };

  let callbackFired = false;
  const res = await Sync.syncAudioWithGist({ token: 'ghp_pipe' }, Sync.createEmptyStore(), AudioEngine, {
    fetchImpl: mockFetch,
    priorityKeys: new Set([clipNewA.k]),
    keyFilter: k => k.startsWith('dict|uk|') || k.startsWith('gemini-3.8-flash-tts|Kore|uk|'),
    onShardDownloaded: () => { callbackFired = true; }
  });

  assert.equal(shardDownloadedWhileSlowIndexPending, true, 'must stream-download fast gist shards before slow index finishes');
  assert.equal(oldShardRequested, false, 'must skip downloading shards containing only obsolete models');
  assert.equal(res.skippedOldModel, 2);
  assert.equal(res.downloaded, 3);
  assert.equal(res.uploaded, 0);
  assert.equal(res.totalCloudClips, 5, 'remoteKeys still tracks skipped keys so they are never re-uploaded');
  assert.equal(callbackFired, true);
  assert.equal(events[0], 'shard-priority', 'priority shard must be popped ahead of non-priority shards');

  const cached = await AudioEngine.getCachedKeysSet();
  assert.ok(cached.has(clipNewA.k) && cached.has(clipNewB.k) && cached.has(clipDict.k));
  assert.ok(!cached.has(clipOldKokoro.k) && !cached.has(clipOld25.k));

  Sync.clearAudioCloudMeta();
});

test('AudioEngine compressed .icpack packs IMA-ADPCM >3x smaller and unpacks back to valid WAV', () => {
  const wav1 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 600, 9000), 24000);
  const wav2 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 500, 8500), 24000);
  const recs = [
    { key: 'gemini-3.8-flash-tts|Kore|uk|a great variety of', mimeType: 'audio/wav', buffer: wav1 },
    { key: 'gemini-3.8-flash-tts|Kore|uk|notice board', mimeType: 'audio/wav', buffer: wav2 }
  ];
  const rawPack = AudioEngine.packClipsToBuffer(recs);
  const cmpPack = AudioEngine.packClipsToBuffer(recs, { compress: true });
  assert.ok(cmpPack.byteLength * 3 < rawPack.byteLength, `Expected >3x compression, got raw=${rawPack.byteLength} vs cmp=${cmpPack.byteLength}`);

  const unpacked = AudioEngine.unpackClipsFromBuffer(cmpPack);
  assert.equal(unpacked.length, 2);
  assert.equal(unpacked[0].mimeType, 'audio/wav');
  const h0 = String.fromCharCode(...new Uint8Array(unpacked[0].buffer, 0, 4));
  assert.equal(h0, 'RIFF');
  assert.ok(unpacked[0].buffer.byteLength > 44);
});

test('AudioEngine findBestCachedGeminiClip prioritizes active and highest Gemini model versions', async () => {
  await AudioEngine.clearAudioCache();
  const wav25 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 120, 4000), 24000);
  const wav38Lite = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 130, 5000), 24000);
  const wav38 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 140, 6000), 24000);

  await AudioEngine.putCachedRecordsBatch([
    { key: 'gemini-2.5-flash-preview-tts|Kore|uk|notice board', mimeType: 'audio/wav', buffer: wav25 },
    { key: 'gemini-3.8-flash-lite-tts|Puck|au|notice board', mimeType: 'audio/wav', buffer: wav38Lite }
  ]);

  // Even if preferred config points to gemini-3.8-flash-tts (missing), fallback finds 3.8-flash-lite over 2.5
  const pick1 = await AudioEngine.findBestCachedGeminiClip('notice board', { model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' });
  assert.ok(pick1);
  assert.equal(pick1.model, 'gemini-3.8-flash-lite-tts');

  // Once 3.8-flash-tts is cached, it wins over 3.8-flash-lite
  await AudioEngine.putCachedRecordsBatch([
    { key: 'gemini-3.8-flash-tts|Kore|uk|notice board', mimeType: 'audio/wav', buffer: wav38 }
  ]);
  const pick2 = await AudioEngine.findBestCachedGeminiClip('notice board', { model: 'gemini-3.8-flash-tts', voiceName: 'Kore', accent: 'uk' });
  assert.ok(pick2);
  assert.equal(pick2.model, 'gemini-3.8-flash-tts');
});

test('AudioEngine syncAudioFromCdn and fetchCdnClipOnDemand load manifest, prioritize queue, and cache packs', async () => {
  await AudioEngine.clearAudioCache();
  const wavP1 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 200, 8000), 24000);
  const wavP2 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 220, 8500), 24000);
  const k1 = 'gemini-3.8-flash-tts|Kore|uk|solar panel';
  const k2 = 'gemini-3.8-flash-tts|Kore|uk|plastic bag';
  const k3 = 'dict|uk|airport';

  const pack1 = AudioEngine.packClipsToBuffer([{ key: k1, mimeType: 'audio/wav', buffer: wavP1 }], { compress: true });
  const pack2 = AudioEngine.packClipsToBuffer([
    { key: k2, mimeType: 'audio/wav', buffer: wavP2 },
    { key: k3, mimeType: 'audio/wav', buffer: wavP1 }
  ], { compress: true });

  const manifest = {
    version: 1,
    updatedAt: '2026-12-15T00:00:00Z',
    packs: [
      { file: 'pack-01.icpack', bytes: pack1.byteLength, count: 1, keys: [k1] },
      { file: 'pack-02.icpack', bytes: pack2.byteLength, count: 2, keys: [k2, k3] }
    ]
  };

  const fetchedPacks = [];
  const mockFetch = async (url) => {
    if (url.includes('manifest.json')) {
      return { ok: true, json: async () => manifest };
    }
    if (url.includes('pack-01.icpack')) {
      fetchedPacks.push('pack-01');
      return { ok: true, arrayBuffer: async () => pack1.slice(0) };
    }
    if (url.includes('pack-02.icpack')) {
      fetchedPacks.push('pack-02');
      return { ok: true, arrayBuffer: async () => pack2.slice(0) };
    }
    throw new Error('Unexpected CDN fetch: ' + url);
  };

  const syncRes = await AudioEngine.syncAudioFromCdn({
    baseUrl: 'https://cdn.example/audio/',
    forceReload: true,
    concurrency: 1,
    priorityKeys: new Set([k2]),
    fetchImpl: mockFetch
  });

  assert.equal(syncRes.loadedPacks, 2);
  assert.equal(syncRes.downloaded, 3);
  assert.equal(syncRes.geminiPhraseCount, 2);
  assert.equal(syncRes.singleWordCount, 1);
  assert.equal(fetchedPacks[0], 'pack-02', 'pack containing priorityKeys must download first');

  // Re-running sync must download 0 packs because everything is now cached
  fetchedPacks.length = 0;
  const syncRes2 = await AudioEngine.syncAudioFromCdn({
    baseUrl: 'https://cdn.example/audio/',
    fetchImpl: mockFetch
  });
  assert.equal(syncRes2.loadedPacks, 0);
  assert.equal(fetchedPacks.length, 0);

  // On-demand fetch works after clearing cache
  await AudioEngine.clearAudioCache();
  const rec = await AudioEngine.fetchCdnClipOnDemand(k1, { autoLoadManifest: false, fetchImpl: mockFetch });
  assert.ok(rec && rec.buffer);
  assert.equal(rec.mimeType, 'audio/wav');
});

test('FSRS spelling match accepts abbreviation/full-form equivalents, singular/plural tolerance, and UK/US hyphen variants', () => {
  // Abbreviations <-> full forms (both directions)
  assert.equal(FSRS.isSpellingMatch('teaching assistant', 'TA'), true);
  assert.equal(FSRS.isSpellingMatch('ta', 'teaching assistant'), true);
  assert.equal(FSRS.isSpellingMatch('Doctor of Philosophy', 'PHD'), true);
  assert.equal(FSRS.isSpellingMatch('Ph.D.', 'PHD'), true);
  assert.equal(FSRS.isSpellingMatch('be allergic to something', 'be allergic to sth.'), true);
  assert.equal(FSRS.isSpellingMatch('be allergic to sth', 'be allergic to something'), true);
  assert.equal(FSRS.isSpellingMatch('give somebody a sack', 'give sb. A sack'), true);
  assert.equal(FSRS.isSpellingMatch('give sb a sack', 'give sb. A sack'), true);
  assert.equal(FSRS.isSpellingMatch('self access laboratory', 'self-access lab'), true);
  assert.equal(FSRS.isSpellingMatch('self-access lab', 'self-access laboratory'), true);
  assert.equal(FSRS.isSpellingMatch('closed circuit television', 'closed-circuit TV'), true);
  assert.equal(FSRS.isSpellingMatch('open book examination', 'open-book exam'), true);
  assert.equal(FSRS.isSpellingMatch('curriculum vitae', 'CV'), true);
  assert.equal(FSRS.isSpellingMatch('automated teller machine', 'ATM'), true);
  assert.equal(FSRS.diagnoseSpelling('self-access laboratory', 'self-access lab', '5.3-9').softNote, '简写/全称等价通过');

  // Singular <-> plural tolerance (single words & multi-word phrases)
  assert.equal(FSRS.isSpellingMatch('tutorials', 'tutorial'), true);
  assert.equal(FSRS.isSpellingMatch('bus', 'buses'), true);
  assert.equal(FSRS.isSpellingMatch('butterfly', 'butterflies'), true);
  assert.equal(FSRS.isSpellingMatch('shelf', 'shelves'), true);
  assert.equal(FSRS.isSpellingMatch('solar panels', 'solar panel'), true);
  assert.equal(FSRS.isSpellingMatch('case study', 'case studies'), true);
  assert.equal(FSRS.isSpellingMatch('self-access laboratories', 'self-access lab'), true);
  assert.equal(FSRS.diagnoseSpelling('solar panels', 'solar panel', '11.3').softNote, '单复数容错通过');

  // UK/US phrase variants + hyphen/possessive normalization
  assert.equal(FSRS.isSpellingMatch('semi synthesized material', 'semi-synthesised materials'), true);
  assert.equal(FSRS.isSpellingMatch("traveler's cheque", "traveller's check"), true);

  // Safety guards against false positives
  assert.equal(FSRS.isSpellingMatch('a', 'as'), false);
  assert.equal(FSRS.isSpellingMatch('accomodation', 'accommodation'), false);
  assert.equal(FSRS.isSpellingMatch('a great variety', 'a great variety of'), false);
});

test('SyncManager migrateCardsToCatalog remaps legacy deduplicated/pruned keys, merges progress, and drops orphans', () => {
  const store = Sync.createEmptyStore();
  store.cards['sun cream'] = { w: 'sun cream', ch: '5.3-10', st: 2, s: 5, d: 5, due: 2000, last: 1000, reps: 1, lapses: 0, note: '旧笔记', noteUpdatedAt: 1000 };
  store.cards['tutorials'] = { w: 'tutorials', ch: '11.4', st: 2, s: 3, d: 6, due: 4000, last: 2000, reps: 2, lapses: 1 };
  store.cards['tutorial'] = { w: 'tutorial', ch: '3.2', st: 2, s: 8, d: 4, due: 9000, last: 5000, reps: 4, lapses: 0 };
  store.cards['in chemistry lab'] = { w: 'in chemistry lab', ch: '5.3-6', st: 3, s: 0.4, d: 6, due: 1500, last: 1500, reps: 1, lapses: 1 };
  store.cards['removed_ghost_word'] = { w: 'removed_ghost_word', ch: '3.2', st: 2, s: 2, d: 5, due: 2000, last: 1000, reps: 1, lapses: 0 };

  const canonMap = new Map([
    ['sun cream', 'sun cream=suncream'],
    ['tutorials', 'tutorial'],
    ['tutorial', 'tutorial'],
    ['in chemistry lab', 'chemistry lab']
  ]);
  const displayMap = new Map([
    ['sun cream=suncream', 'sun cream=suncream'],
    ['tutorial', 'tutorial'],
    ['chemistry lab', 'chemistry lab']
  ]);

  const res = Sync.migrateCardsToCatalog(
    store,
    k => canonMap.get(k) || '',
    k => displayMap.get(k) || ''
  );

  assert.equal(res.changed, true);
  assert.equal(res.migratedCount, 3);
  assert.equal(res.droppedCount, 1);
  assert.equal(res.store.cards['sun cream'], undefined);
  assert.equal(res.store.cards['in chemistry lab'], undefined);
  assert.equal(res.store.cards['removed_ghost_word'], undefined);
  assert.equal(res.store.cards['sun cream=suncream'].w, 'sun cream=suncream');
  assert.equal(res.store.cards['sun cream=suncream'].note, '旧笔记');
  assert.equal(res.store.cards['chemistry lab'].w, 'chemistry lab');
  // Merged tutorial keeps newer last=5000 stability=8 AND preserves max lapses=1 from tutorials
  assert.equal(res.store.cards['tutorial'].s, 8);
  assert.equal(res.store.cards['tutorial'].lapses, 1);
});

test('SyncManager syncWithGist applies opts.transformStore before PATCHing Gist so legacy keys do not persist', async () => {
  let remoteStore = Sync.createEmptyStore();
  remoteStore.cards['sun cream'] = { w: 'sun cream', ch: '5.3-10', st: 2, s: 5, d: 5, due: 2000, last: 1000, reps: 1, lapses: 0 };
  remoteStore.cards['in chemistry lab'] = { w: 'in chemistry lab', ch: '5.3-6', st: 3, s: 0.4, d: 6, due: 1500, last: 1500, reps: 1, lapses: 1 };

  const gistFile = Sync.GIST_FILENAME || 'ielts-fsrs-progress.json';
  const patchedPayloads = [];
  const mockFetch = async (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    if (url.endsWith('/gists/gist_prog_1') && method === 'GET') {
      return {
        ok: true,
        json: async () => ({
          id: 'gist_prog_1',
          files: { [gistFile]: { content: JSON.stringify(remoteStore) } }
        })
      };
    }
    if (url.endsWith('/gists/gist_prog_1') && method === 'PATCH') {
      const body = JSON.parse(opts.body);
      const written = JSON.parse(body.files[gistFile].content);
      patchedPayloads.push(written);
      remoteStore = written;
      return { ok: true, json: async () => ({ id: 'gist_prog_1' }) };
    }
    throw new Error('Unexpected fetch ' + method + ' ' + url);
  };

  const canonMap = new Map([
    ['sun cream', 'sun cream=suncream'],
    ['in chemistry lab', 'chemistry lab'],
    ['chemistry lab', 'chemistry lab']
  ]);
  const displayMap = new Map([
    ['sun cream=suncream', 'sun cream=suncream'],
    ['chemistry lab', 'chemistry lab']
  ]);
  const transformStore = (s) => Sync.migrateCardsToCatalog(
    s,
    k => canonMap.get(k) || '',
    k => displayMap.get(k) || ''
  ).store;

  const localStore = Sync.createEmptyStore();
  const cfg = { token: 'ghp_test', gistId: 'gist_prog_1', username: 'tester' };

  // First sync: remote had legacy keys, transformStore runs BEFORE PATCH so Gist gets clean canonical keys
  const res1 = await Sync.syncWithGist(cfg, localStore, 'bidirectional', mockFetch, { transformStore });
  assert.equal(patchedPayloads.length, 1);
  assert.equal(patchedPayloads[0].cards['sun cream'], undefined);
  assert.equal(patchedPayloads[0].cards['in chemistry lab'], undefined);
  assert.equal(patchedPayloads[0].cards['sun cream=suncream'].w, 'sun cream=suncream');
  assert.equal(patchedPayloads[0].cards['chemistry lab'].w, 'chemistry lab');
  assert.equal(res1.store.cards['sun cream'], undefined);
  assert.equal(res1.store.cards['chemistry lab'].w, 'chemistry lab');

  // Second sync: Gist no longer re-injects legacy keys, so migrateCardsToCatalog reports changed=false
  const res2 = await Sync.syncWithGist(cfg, res1.store, 'bidirectional', mockFetch, { transformStore });
  const checkMig = Sync.migrateCardsToCatalog(
    res2.store,
    k => canonMap.get(k) || '',
    k => displayMap.get(k) || ''
  );
  assert.equal(checkMig.changed, false);
});

test('AudioEngine CDN packs cover single-word MP3s, prioritize queue single words, and prefetch without external requests', async () => {
  await AudioEngine.clearAudioCache();
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb]).buffer;
  const fakeMp3B = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0xff, 0xfb]).buffer;
  const wavP1 = AudioEngine.pcmToWavBuffer(makeSyntheticTonePcm(24000, 200, 8000), 24000);

  const geminiPackKeys = [];
  const geminiRecords = [];
  for (let i = 0; i < 5; i++) {
    const gk = `gemini-3.8-flash-tts|Kore|uk|sample phrase ${i}`;
    geminiPackKeys.push(gk);
    geminiRecords.push({ key: gk, mimeType: 'audio/wav', buffer: wavP1 });
  }
  const singlePackKeys = ['dict|uk|schedule', 'dict|uk|tutorial'];
  const geminiPackBuf = AudioEngine.packClipsToBuffer(geminiRecords, { compress: true });
  const singlePackBuf = AudioEngine.packClipsToBuffer([
    { key: 'dict|uk|schedule', mimeType: 'audio/mpeg', buffer: fakeMp3 },
    { key: 'dict|uk|tutorial', mimeType: 'audio/mpeg', buffer: fakeMp3B }
  ], { compress: false });

  const manifest = {
    version: 1,
    updatedAt: '2026-12-15T14:00:00Z',
    packs: [
      { file: 'pack-01.icpack', bytes: geminiPackBuf.byteLength, count: geminiPackKeys.length, keys: geminiPackKeys },
      { file: 'pack-08.icpack', bytes: singlePackBuf.byteLength, count: singlePackKeys.length, keys: singlePackKeys }
    ]
  };

  const fetchedUrls = [];
  const mockFetch = async (url) => {
    fetchedUrls.push(url);
    if (url.includes('manifest.json')) return { ok: true, json: async () => manifest };
    if (url.includes('pack-01.icpack')) return { ok: true, arrayBuffer: async () => geminiPackBuf.slice(0) };
    if (url.includes('pack-08.icpack')) return { ok: true, arrayBuffer: async () => singlePackBuf.slice(0) };
    throw new Error('Unexpected external URL fetched: ' + url);
  };

  // Load manifest and prioritize single word 'dict|uk|schedule' over 5-clip Gemini pack
  const syncRes = await AudioEngine.syncAudioFromCdn({
    baseUrl: 'https://cdn.example/audio/',
    forceReload: true,
    concurrency: 1,
    priorityKeys: new Set(['dict|uk|schedule']),
    fetchImpl: mockFetch
  });
  assert.equal(syncRes.singleWordCount, 2);
  assert.equal(syncRes.downloaded, 7);
  const packOrder = fetchedUrls.filter(u => u.includes('.icpack'));
  assert.ok(packOrder[0].includes('pack-08.icpack'), 'single-word queue priority pack must download before non-priority Gemini pack');

  // Verify findCdnSingleKey & prefetch install from CDN pack without ever hitting external dictionary/Youdao URLs
  await AudioEngine.clearAudioCache();
  fetchedUrls.length = 0;
  assert.equal(AudioEngine.findCdnSingleKey('schedule'), 'dict|uk|schedule');
  await AudioEngine.prefetch('schedule', 'tts', { fetchImpl: mockFetch });
  assert.equal(fetchedUrls.length, 1);
  assert.ok(fetchedUrls[0].includes('pack-08.icpack'));
  const cachedAfterPrefetch = await AudioEngine.getCachedRecordsByKeys(['dict|uk|schedule', 'dict|uk|tutorial']);
  assert.equal(cachedAfterPrefetch.length, 2);
  assert.equal(cachedAfterPrefetch[0].mimeType, 'audio/mpeg');
});
