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

  const afterPluralNodes = [];
  let pluralDropped = 0;
  for (const node of keptList) {
    if (pluralDropSet.has(node.nk)) {
      pluralDropped++;
      continue;
    }
    afterPluralNodes.push(node);
  }

  // Step 5: Rule-based pruning of redundant preposition, locative, generic-modifier, and shell wrappers
  const KEEP_WRAPPER_EXCEPTIONS = new Set([
    'at least', 'on foot', 'for sale', 'on sale', 'out of temper',
    'to some degree', 'up to date', 'out on loan', 'in advance',
    'in circulation', 'out circulation', 'be allergic to sth.',
    'main course', 'underground railway', 'second-hand',
    'central park', 'central station', 'central heating', 'overhead view', 'mid-range',
    'side effects', 'front desk', 'high seasons',
    'current account', 'extra charge', 'good value', 'good steering',
    'total block', 'high wind', 'high rank', 'high protein', 'poor quality'
  ]);

  const PREP_WRAPPERS = new Set(['in', 'on', 'at', 'under', 'off', 'out', 'per', 'inside', 'outside', 'be']);
  const ART_WORDS = new Set(['the', 'a', 'an']);
  const LOCATIVE_WRAPPERS = new Set([
    'north', 'south', 'east', 'west', 'northern', 'southern', 'eastern', 'western',
    'side', 'back', 'front', 'rear', 'top', 'bottom', 'upper', 'lower',
    'inner', 'outer', 'outdoor', 'indoor', 'underground', 'main',
    'first', 'second', 'third', 'fourth'
  ]);
  const ORDINAL_FLOOR = new Set(['first', 'second', 'third', 'fourth']);
  const GENERIC_MOD_WRAPPERS = new Set([
    'local', 'current', 'previous', 'extra', 'free', 'big', 'good',
    'short', 'long', 'total', 'high', 'low'
  ]);
  const SHELL_PHRASE_PAIRS = new Map([
    ['academic teaching staff', 'teaching staff'],
    ['family ticket type', 'family ticket'],
    ['subject access guide', 'subject access'],
    ['special feature', 'feature'],
    ['general english practice', 'general english'],
    ['organic food vegetable', 'organic food']
  ]);

  const postPluralSet = new Set(afterPluralNodes.map(n => n.nk));
  function singularizeToken(t) {
    if (t.length >= 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
    if (t.length >= 4 && /(sh|ch|x|z|s)es$/.test(t)) return t.slice(0, -2);
    if (t.length >= 4 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
    return t;
  }
  function findExistingCore(rest) {
    if (!rest) return '';
    if (postPluralSet.has(rest)) return rest;
    const ws = rest.split(' ');
    const last = ws[ws.length - 1];
    const altPlural = [...ws.slice(0, -1), last + 's'].join(' ');
    if (postPluralSet.has(altPlural)) return altPlural;
    const altSing = [...ws.slice(0, -1), singularizeToken(last)].join(' ');
    if (postPluralSet.has(altSing)) return altSing;
    return '';
  }

  let prepDropped = 0;
  let locativeDropped = 0;
  let genericModDropped = 0;
  let shellDropped = 0;
  const prunedExamples = { prep: [], locative: [], genericMod: [], shell: [] };
  const finalNodes = [];

  for (const node of afterPluralNodes) {
    const k = node.nk;
    const ws = k.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    if (ws.length < 2 || KEEP_WRAPPER_EXCEPTIONS.has(k)) {
      finalNodes.push(node);
      continue;
    }

    // Rule D: Exact same-meaning shells
    if (SHELL_PHRASE_PAIRS.has(k) && postPluralSet.has(SHELL_PHRASE_PAIRS.get(k))) {
      shellDropped++;
      prunedExamples.shell.push(node.entry.w + ' -> ' + SHELL_PHRASE_PAIRS.get(k));
      continue;
    }

    const first = ws[0];
    const restTokens = ws.slice(1);
    const rest = restTokens.join(' ');

    // Rule A: Preposition / 'per' / 'be' wrappers
    if (PREP_WRAPPERS.has(first)) {
      let core = '';
      if (first === 'be' && k === 'be prone to' && postPluralSet.has('prone')) {
        core = 'prone';
      } else {
        core = findExistingCore(rest);
        if (!core && restTokens.length >= 2 && ART_WORDS.has(restTokens[0])) {
          core = findExistingCore(restTokens.slice(1).join(' '));
        }
      }
      if (core && core !== k) {
        prepDropped++;
        prunedExamples.prep.push(node.entry.w + ' -> ' + core);
        continue;
      }
    }

    // Rule B: Directional / Positional / Floor-Ordinal wrappers
    if (LOCATIVE_WRAPPERS.has(first)) {
      const okLoc = !ORDINAL_FLOOR.has(first) || rest === 'floor';
      const core = okLoc ? findExistingCore(rest) : '';
      if (core && core !== k) {
        locativeDropped++;
        prunedExamples.locative.push(node.entry.w + ' -> ' + core);
        continue;
      }
    }

    // Rule C: Generic Determiner/Qualifier wrappers
    if (GENERIC_MOD_WRAPPERS.has(first)) {
      const core = findExistingCore(rest);
      if (core && core !== k) {
        genericModDropped++;
        prunedExamples.genericMod.push(node.entry.w + ' -> ' + core);
        continue;
      }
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
    prepDropped,
    locativeDropped,
    genericModDropped,
    shellDropped,
    phrases,
    singles,
    prunedExamples
  }, null, 2));
}

cleanVocab();
