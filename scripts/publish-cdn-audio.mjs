import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(ROOT, 'audio');
const MANIFEST_PATH = path.join(AUDIO_DIR, 'manifest.json');
const TARGET_PACK_BYTES = Math.floor(4.5 * 1024 * 1024);

const require = createRequire(import.meta.url);
const { VOCAB } = require(path.join(ROOT, 'data', 'vocab.js'));
const Sync = require(path.join(ROOT, 'js', 'sync.js'));
const AudioEngine = require(path.join(ROOT, 'js', 'audio.js'));

function buildCorpusSets() {
  const phrases = new Set();
  const singles = new Set();
  for (const ch of Object.keys(VOCAB)) {
    for (const item of VOCAB[ch]) {
      const cleaned = AudioEngine.normalizeTtsText(item.w);
      if (!cleaned) continue;
      const lower = cleaned.toLowerCase();
      if (AudioEngine.isMultiWordPhrase(cleaned)) phrases.add(lower);
      else singles.add(lower);
    }
  }
  return { phrases, singles };
}

function printStats() {
  const { phrases, singles } = buildCorpusSets();
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.log(JSON.stringify({
      corpus: { phrases: phrases.size, singles: singles.size, total: phrases.size + singles.size },
      cdn: { exists: false, packs: 0, totalClips: 0, geminiPhrasesCovered: 0, geminiPhrasesMissing: phrases.size, singlesCovered: 0 }
    }, null, 2));
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
  const phraseModels = new Map();
  const singleKeys = new Set();
  const modelBreakdown = {};
  let totalBytes = 0;
  let totalClips = 0;

  for (const p of packs) {
    totalBytes += Number(p.bytes) || 0;
    const keys = Array.isArray(p.keys) ? p.keys : [];
    totalClips += keys.length;
    for (const k of keys) {
      const pri = AudioEngine.parseGeminiModelPriority(k);
      if (pri > 0) {
        const parts = k.split('|');
        const model = parts[0];
        const phraseLower = parts.slice(3).join('|').toLowerCase();
        if (phrases.has(phraseLower)) {
          const prev = phraseModels.get(phraseLower);
          if (!prev || pri > AudioEngine.parseGeminiModelPriority(prev)) {
            phraseModels.set(phraseLower, k);
          }
        }
        modelBreakdown[model] = (modelBreakdown[model] || 0) + 1;
      } else if (k.startsWith('dict|uk|')) {
        const w = k.slice('dict|uk|'.length).toLowerCase();
        if (singles.has(w)) singleKeys.add(w);
      }
    }
  }

  console.log(JSON.stringify({
    corpus: { phrases: phrases.size, singles: singles.size, total: phrases.size + singles.size },
    cdn: {
      updatedAt: manifest.updatedAt || '',
      packs: packs.length,
      totalBytes,
      totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
      totalClips,
      geminiPhrasesCovered: phraseModels.size,
      geminiPhrasesMissing: phrases.size - phraseModels.size,
      singlesCovered: singleKeys.size,
      singlesMissing: singles.size - singleKeys.size,
      modelBreakdown
    }
  }, null, 2));
}

function selectAndPublishRecords(allRecords) {
  const { phrases, singles } = buildCorpusSets();
  const bestPhraseRec = new Map();
  const bestSingleRec = new Map();
  let droppedNonCorpus = 0;
  let droppedNonGeminiPhrase = 0;

  for (const rec of allRecords) {
    if (!rec || !rec.key || !rec.buffer) continue;
    const k = rec.key;
    if (k.startsWith('fallback|')) continue;

    const pri = AudioEngine.parseGeminiModelPriority(k);
    if (pri > 0) {
      const parts = k.split('|');
      const phraseLower = parts.slice(3).join('|').toLowerCase();
      if (!phrases.has(phraseLower)) {
        droppedNonCorpus++;
        continue;
      }
      const prev = bestPhraseRec.get(phraseLower);
      if (!prev || pri > AudioEngine.parseGeminiModelPriority(prev.key)) {
        bestPhraseRec.set(phraseLower, rec);
      }
      continue;
    }

    if (k.startsWith('dict|uk|')) {
      const wordLower = k.slice('dict|uk|'.length).toLowerCase();
      if (!singles.has(wordLower)) {
        droppedNonCorpus++;
        continue;
      }
      if (!bestSingleRec.has(wordLower)) {
        bestSingleRec.set(wordLower, rec);
      }
      continue;
    }

    droppedNonGeminiPhrase++;
  }

  const selected = [
    ...Array.from(bestPhraseRec.values()),
    ...Array.from(bestSingleRec.values())
  ];
  if (!selected.length) {
    throw new Error('未找到匹配的 Gemini TTS 短语或词典单词音频，请先生成或同步音频后再打包。');
  }

  if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true });
  for (const name of fs.readdirSync(AUDIO_DIR)) {
    if (/^pack-\d+\.icpack$/i.test(name)) {
      fs.unlinkSync(path.join(AUDIO_DIR, name));
    }
  }

  // Pack in chunks targeting TARGET_PACK_BYTES compressed size
  const packsMeta = [];
  let cursor = 0;
  let packIdx = 1;
  while (cursor < selected.length) {
    let chunkSize = Math.min(350, selected.length - cursor);
    let buf = AudioEngine.packClipsToBuffer(selected.slice(cursor, cursor + chunkSize), { compress: true });
    while (buf.byteLength > TARGET_PACK_BYTES && chunkSize > 25) {
      chunkSize = Math.max(25, Math.floor(chunkSize * 0.7));
      buf = AudioEngine.packClipsToBuffer(selected.slice(cursor, cursor + chunkSize), { compress: true });
    }
    const batch = selected.slice(cursor, cursor + chunkSize);
    cursor += chunkSize;
    const fileName = 'pack-' + String(packIdx).padStart(2, '0') + '.icpack';
    fs.writeFileSync(path.join(AUDIO_DIR, fileName), Buffer.from(buf));
    packsMeta.push({
      file: fileName,
      bytes: buf.byteLength,
      count: batch.length,
      keys: batch.map(r => r.key)
    });
    packIdx++;
  }

  const manifest = {
    version: 1,
    updatedAt: new Date().toISOString(),
    packs: packsMeta
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(JSON.stringify({
    publishedPacks: packsMeta.length,
    geminiPhrasesPublished: bestPhraseRec.size,
    geminiPhrasesTotal: phrases.size,
    geminiPhrasesMissing: phrases.size - bestPhraseRec.size,
    singlesPublished: bestSingleRec.size,
    singlesTotal: singles.size,
    droppedNonCorpus,
    droppedNonGeminiPhrase
  }, null, 2));
  console.log('\nNext step: git add audio && git commit -m "feat: publish CDN audio packs" && git push origin main');
}

async function fetchYoudaoUkMp3(word, retries = 3) {
  const url = 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(word) + '&type=2';
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      const res = await fetch(url, { signal: ac.signal });
      clearTimeout(timer);
      if (res && res.ok) {
        const mime = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
        const buf = await res.arrayBuffer();
        if (buf && buf.byteLength > 200) {
          return {
            key: AudioEngine.makeSingleDictCacheKey(word),
            mimeType: mime,
            buffer: buf
          };
        }
      }
    } catch (e) {}
    if (attempt < retries) {
      await new Promise(r => setTimeout(r, 200 * attempt));
    }
  }
  return null;
}

async function appendSinglesToCdn() {
  const { singles } = buildCorpusSets();
  let manifest = { version: 1, updatedAt: '', packs: [] };
  if (fs.existsSync(MANIFEST_PATH)) {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    if (!Array.isArray(manifest.packs)) manifest.packs = [];
  }

  const existingKeys = new Set();
  let maxPackIdx = 0;
  for (const p of manifest.packs) {
    const m = String(p.file || '').match(/pack-(\d+)\.icpack/i);
    if (m) maxPackIdx = Math.max(maxPackIdx, parseInt(m[1], 10));
    for (const k of (p.keys || [])) existingKeys.add(k);
  }

  const missingSingles = [];
  for (const w of singles) {
    const k = AudioEngine.makeSingleDictCacheKey(w);
    if (!existingKeys.has(k)) missingSingles.push(w);
  }

  if (!missingSingles.length) {
    console.log('All singles already covered in CDN manifest.');
    printStats();
    return;
  }

  console.log(`Downloading ${missingSingles.length} single-word UK MP3s (concurrency=24)...`);
  const records = [];
  const failed = [];
  let cursor = 0;
  const conc = Math.min(24, missingSingles.length);
  const workers = Array.from({ length: conc }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= missingSingles.length) break;
      const w = missingSingles[idx];
      const rec = await fetchYoudaoUkMp3(w, 3);
      if (rec) records.push(rec);
      else failed.push(w);
      const done = records.length + failed.length;
      if (done % 250 === 0 || done === missingSingles.length) {
        process.stdout.write(`\rFetched ${done}/${missingSingles.length} (ok=${records.length}, fail=${failed.length})   `);
      }
    }
  });
  await Promise.all(workers);
  process.stdout.write('\n');

  if (!records.length) {
    throw new Error('Failed to fetch any single-word MP3 from Youdao.');
  }

  // Deterministic alphabetical order by key
  records.sort((a, b) => a.key.localeCompare(b.key));

  if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const newPacksMeta = [];
  let pos = 0;
  let packIdx = maxPackIdx + 1;
  while (pos < records.length) {
    let chunkSize = Math.min(450, records.length - pos);
    let buf = AudioEngine.packClipsToBuffer(records.slice(pos, pos + chunkSize), { compress: false });
    while (buf.byteLength > TARGET_PACK_BYTES && chunkSize > 25) {
      chunkSize = Math.max(25, Math.floor(chunkSize * 0.7));
      buf = AudioEngine.packClipsToBuffer(records.slice(pos, pos + chunkSize), { compress: false });
    }
    const batch = records.slice(pos, pos + chunkSize);
    pos += chunkSize;
    const fileName = 'pack-' + String(packIdx).padStart(2, '0') + '.icpack';
    fs.writeFileSync(path.join(AUDIO_DIR, fileName), Buffer.from(buf));
    const entry = {
      file: fileName,
      bytes: buf.byteLength,
      count: batch.length,
      keys: batch.map(r => r.key)
    };
    manifest.packs.push(entry);
    newPacksMeta.push({ file: fileName, count: batch.length, bytes: buf.byteLength });
    packIdx++;
  }

  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({
    addedPacks: newPacksMeta.length,
    singlesFetched: records.length,
    singlesFailed: failed.length,
    failedSample: failed.slice(0, 10),
    newPacksMeta
  }, null, 2));
  printStats();
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--stats')) {
    printStats();
    return;
  }

  if (args.includes('--append-singles')) {
    await appendSinglesToCdn();
    return;
  }

  const icpackIdx = args.indexOf('--icpack');
  if (icpackIdx !== -1 && args[icpackIdx + 1]) {
    const filePath = path.resolve(args[icpackIdx + 1]);
    const raw = fs.readFileSync(filePath);
    const abuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const records = AudioEngine.unpackClipsFromBuffer(abuf);
    selectAndPublishRecords(records);
    return;
  }

  const gistIdx = args.indexOf('--from-gist');
  if (gistIdx !== -1 && args[gistIdx + 1]) {
    const token = args[gistIdx + 1].trim();
    await AudioEngine.clearAudioCache();
    Sync.clearAudioCloudMeta();
    const res = await Sync.syncAudioWithGist(
      { token },
      Sync.createEmptyStore(),
      AudioEngine,
      {
        onProgress: msg => process.stdout.write('\r' + msg + '        ')
      }
    );
    process.stdout.write('\n');
    console.log('Fetched from cloud Gist:', { downloaded: res.downloaded, totalCloudClips: res.totalCloudClips });
    const records = await AudioEngine.getAllCachedRecords();
    selectAndPublishRecords(records);
    return;
  }

  console.error('Usage:\n  node scripts/publish-cdn-audio.mjs --stats\n  node scripts/publish-cdn-audio.mjs --append-singles\n  node scripts/publish-cdn-audio.mjs --icpack <exported.icpack>\n  node scripts/publish-cdn-audio.mjs --from-gist <ghp_token>');
  process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
