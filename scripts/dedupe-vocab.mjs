import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VOCAB_PATH = path.join(ROOT, 'data', 'vocab.js');

const require = createRequire(import.meta.url);
const { VOCAB } = require(VOCAB_PATH);

const SEMANTIC_PLURAL_EXCEPTIONS = new Set([
  'wood',        // 木材 vs woods (森林)
  'initial',     // 最初的 vs initials (缩写)
  'firm',        // 坚实的 vs firms (公司)
  'commercial',  // 商业的 vs commercials (广告)
  'household',   // 家用的 vs households (家庭)
  'variable',    // 变化的 vs variables (变量)
  'individual',  // 个人的 vs individuals (个人名词)
  'professional',// 专业的 vs professionals (专业人士)
  'passage',     // 文章 vs passages (通行/通道)
  'road runner'  // 跑步者 vs road runners (走鹃)
]);

const UK_US_VARIANTS = [
  ['organise', 'organize'], ['organisation', 'organization'], ['colour', 'color'],
  ['licence', 'license'], ['practise', 'practice'], ['defence', 'defense'], ['offence', 'offense'],
  ['labour', 'labor'], ['behaviour', 'behavior'], ['favourite', 'favorite'], ['neighbour', 'neighbor'],
  ['honour', 'honor'], ['recognise', 'recognize'], ['specialise', 'specialize'], ['analyse', 'analyze'],
  ['travelled', 'traveled'], ['travelling', 'traveling'], ['catalogue', 'catalog'], ['programme', 'program'],
  ['archaeologist', 'archeologist'], ['fertiliser', 'fertilizer'], ['centre', 'center'],
  ['theatre', 'theater'], ['metre', 'meter'], ['kilometre', 'kilometer'], ['cancelled', 'canceled']
];

const UK_US_PARTNER = new Map();
for (const [uk, us] of UK_US_VARIANTS) {
  UK_US_PARTNER.set(uk, us);
  UK_US_PARTNER.set(us, uk);
}

function normKey(w) {
  return String(w || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/=.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function noSpaceKey(w) {
  return normKey(w).replace(/[\s-]+/g, '');
}

function mergeAltForm(keptEntry, extraRaw) {
  const existingForms = new Set(
    String(keptEntry.w || '')
      .split('=')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const candidate = String(extraRaw || '').split('=')[0].trim();
  if (candidate && !existingForms.has(candidate.toLowerCase())) {
    keptEntry.w = String(keptEntry.w || '').trim() + '=' + candidate;
  }
}

function fillMissingMeta(keptEntry, droppedItem) {
  if (!keptEntry.p && droppedItem.p) keptEntry.p = droppedItem.p;
  if (!keptEntry.m && droppedItem.m) keptEntry.m = droppedItem.m;
}

function cleanVocab() {
  const origChapters = Object.keys(VOCAB);
  const priorityChapters = [
    ...origChapters.filter(k => k.startsWith('5.')),
    ...origChapters.filter(k => k.startsWith('3.')),
    ...origChapters.filter(k => k.startsWith('4.')),
    ...origChapters.filter(k => k.startsWith('11.'))
  ];

  let beforeCount = 0;
  for (const ch of origChapters) beforeCount += VOCAB[ch].length;

  // Step 1-3: Traverse in sprint priority order (5 -> 3 -> 4 -> 11)
  // Dedupe exact normalized words, space/hyphen-vs-nospace variants, and UK/US variant pairs
  const keptList = [];
  const byNorm = new Map();
  const byNoSpace = new Map();

  let exactDropped = 0;
  let spaceMerged = 0;
  let variantMerged = 0;

  for (const ch of priorityChapters) {
    for (const rawItem of VOCAB[ch]) {
      const item = { w: String(rawItem.w || '').trim(), p: rawItem.p || '', m: rawItem.m || '' };
      const nk = normKey(item.w);
      const nsk = noSpaceKey(item.w);
      if (!nk) continue;

      if (byNorm.has(nk)) {
        fillMissingMeta(byNorm.get(nk).entry, item);
        exactDropped++;
        continue;
      }

      if (byNoSpace.has(nsk)) {
        const prev = byNoSpace.get(nsk);
        fillMissingMeta(prev.entry, item);
        mergeAltForm(prev.entry, item.w);
        spaceMerged++;
        continue;
      }

      const partner = UK_US_PARTNER.get(nk);
      if (partner && byNorm.has(partner)) {
        const prev = byNorm.get(partner);
        fillMissingMeta(prev.entry, item);
        mergeAltForm(prev.entry, item.w);
        variantMerged++;
        continue;
      }

      const node = { ch, entry: item, nk, nsk };
      keptList.push(node);
      byNorm.set(nk, node);
      byNoSpace.set(nsk, node);
    }
  }

  // Step 4: Drop redundant +s / +es / -y->-ies plurals when singular base exists
  const keptNormSet = new Set(keptList.map(n => n.nk));
  const pluralDropSet = new Set();
  for (const base of keptNormSet) {
    if (SEMANTIC_PLURAL_EXCEPTIONS.has(base)) continue;
    if (/^[a-z]+(?: [a-z]+)*$/.test(base)) {
      if (keptNormSet.has(base + 's')) pluralDropSet.add(base + 's');
      if (keptNormSet.has(base + 'es')) pluralDropSet.add(base + 'es');
      if (base.endsWith('y') && base.length > 2 && !/[aeiou]y$/.test(base)) {
        const ies = base.slice(0, -1) + 'ies';
        if (keptNormSet.has(ies)) pluralDropSet.add(ies);
      }
    }
  }

  const finalNodes = [];
  let pluralDropped = 0;
  for (const node of keptList) {
    if (pluralDropSet.has(node.nk)) {
      pluralDropped++;
      continue;
    }
    finalNodes.push(node);
  }

  // Group back into original chapter key order
  const newVocab = {};
  for (const ch of origChapters) newVocab[ch] = [];
  for (const node of finalNodes) {
    newVocab[node.ch].push(node.entry);
  }

  const afterCount = finalNodes.length;
  let phrases = 0;
  let singles = 0;
  for (const node of finalNodes) {
    const words = node.nk.split(/\s+/).filter(Boolean);
    if (words.length >= 2) phrases++;
    else singles++;
  }

  // Preserve CHAPTER_GROUPS header and trailing wrapper verbatim from existing data/vocab.js
  const srcText = fs.readFileSync(VOCAB_PATH, 'utf8');
  const vocabDeclIdx = srcText.indexOf('  const VOCAB = {');
  const endMarker = '\n  const api = { VOCAB: VOCAB';
  const apiIdx = srcText.indexOf(endMarker);
  if (vocabDeclIdx < 0 || apiIdx < 0) {
    throw new Error('Could not locate VOCAB block in data/vocab.js');
  }

  const header = srcText.slice(0, vocabDeclIdx);
  const footer = srcText.slice(apiIdx);
  const serialized = JSON.stringify(newVocab, null, 2);
  const nextSrc = header + '  const VOCAB = ' + serialized + ';\n' + footer;
  fs.writeFileSync(VOCAB_PATH, nextSrc, 'utf8');

  console.log(JSON.stringify({
    chapters: origChapters.length,
    emptyChapters: origChapters.filter(ch => newVocab[ch].length === 0).length,
    beforeCount,
    afterCount,
    removedTotal: beforeCount - afterCount,
    exactDropped,
    spaceMerged,
    variantMerged,
    pluralDropped,
    phrases,
    singles
  }, null, 2));
}

cleanVocab();
