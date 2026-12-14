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

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--stats')) {
    printStats();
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

  console.error('Usage:\n  node scripts/publish-cdn-audio.mjs --stats\n  node scripts/publish-cdn-audio.mjs --icpack <exported.icpack>\n  node scripts/publish-cdn-audio.mjs --from-gist <ghp_token>');
  process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
