import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VOCAB_PATH = path.join(ROOT, 'data', 'vocab.js');

const require = createRequire(import.meta.url);
const { VOCAB } = require(VOCAB_PATH);

const norm = (w) =>
  String(w || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/=.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

const noSpace = (w) => norm(w).replace(/[\s-]+/g, '');

// Curated Part 1 survival corpus (Ch.8): strictly single words, UK IPA, concise Chinese meaning.
const CH8_CANDIDATES = {
  '8.1': [
    // Months
    { w: 'January', p: 'ˈdʒænjuəri', m: '一月' },
    { w: 'February', p: 'ˈfebruəri', m: '二月' },
    { w: 'March', p: 'mɑːtʃ', m: '三月' },
    { w: 'April', p: 'ˈeɪprəl', m: '四月' },
    { w: 'May', p: 'meɪ', m: '五月' },
    { w: 'June', p: 'dʒuːn', m: '六月' },
    { w: 'July', p: 'dʒuˈlaɪ', m: '七月' },
    { w: 'August', p: 'ˈɔːɡəst', m: '八月' },
    { w: 'September', p: 'sepˈtembə', m: '九月' },
    { w: 'October', p: 'ɒkˈtəʊbə', m: '十月' },
    { w: 'November', p: 'nəʊˈvembə', m: '十一月' },
    { w: 'December', p: 'dɪˈsembə', m: '十二月' },
    // Weekdays
    { w: 'Monday', p: 'ˈmʌndeɪ', m: '星期一' },
    { w: 'Tuesday', p: 'ˈtjuːzdeɪ', m: '星期二' },
    { w: 'Wednesday', p: 'ˈwenzdeɪ', m: '星期三' },
    { w: 'Thursday', p: 'ˈθɜːzdeɪ', m: '星期四' },
    { w: 'Friday', p: 'ˈfraɪdeɪ', m: '星期五' },
    { w: 'Saturday', p: 'ˈsætədeɪ', m: '星期六' },
    { w: 'Sunday', p: 'ˈsʌndeɪ', m: '星期日' },
    // Time / Seasons / Frequency
    { w: 'midnight', p: 'ˈmɪdnaɪt', m: '午夜' },
    { w: 'autumn', p: 'ˈɔːtəm', m: '秋天' },
    { w: 'winter', p: 'ˈwɪntə', m: '冬天' },
    { w: 'spring', p: 'sprɪŋ', m: '春天' },
    { w: 'morning', p: 'ˈmɔːnɪŋ', m: '早上' },
    { w: 'afternoon', p: 'ˌɑːftəˈnuːn', m: '下午' },
    { w: 'annually', p: 'ˈænjuəli', m: '每年地' },
    { w: 'monthly', p: 'ˈmʌnθli', m: '每月的；每月' },
    { w: 'fortnightly', p: 'ˈfɔːtnaɪtli', m: '每两周地' },
    // Ordinals
    { w: 'first', p: 'fɜːst', m: '第一' },
    { w: 'fourth', p: 'fɔːθ', m: '第四' },
    { w: 'fifth', p: 'fɪfθ', m: '第五' },
    { w: 'sixth', p: 'sɪksθ', m: '第六' },
    { w: 'seventh', p: 'ˈsevnθ', m: '第七' },
    { w: 'eighth', p: 'eɪtθ', m: '第八' },
    { w: 'ninth', p: 'naɪnθ', m: '第九' },
    { w: 'tenth', p: 'tenθ', m: '第十' },
    { w: 'eleventh', p: 'ɪˈlevnθ', m: '第十一' },
    { w: 'twelfth', p: 'twelfθ', m: '第十二' },
    { w: 'thirteenth', p: 'ˌθɜːˈtiːnθ', m: '第十三' },
    { w: 'fourteenth', p: 'ˌfɔːˈtiːnθ', m: '第十四' },
    { w: 'fifteenth', p: 'ˌfɪfˈtiːnθ', m: '第十五' },
    { w: 'sixteenth', p: 'ˌsɪksˈtiːnθ', m: '第十六' },
    { w: 'seventeenth', p: 'ˌsevnˈtiːnθ', m: '第十七' },
    { w: 'eighteenth', p: 'ˌeɪˈtiːnθ', m: '第十八' },
    { w: 'nineteenth', p: 'ˌnaɪnˈtiːnθ', m: '第十九' },
    { w: 'twentieth', p: 'ˈtwentiəθ', m: '第二十' },
    { w: 'thirtieth', p: 'ˈθɜːtiəθ', m: '第三十' },
    { w: 'fortieth', p: 'ˈfɔːtiəθ', m: '第四十' },
    { w: 'fiftieth', p: 'ˈfɪftiəθ', m: '第五十' },
    { w: 'eightieth', p: 'ˈeɪtiəθ', m: '第八十' },
    { w: 'ninetieth', p: 'ˈnaɪntiəθ', m: '第九十' }
  ],
  '8.2': [
    // Confusable teens vs tys
    { w: 'thirteen', p: 'ˌθɜːˈtiːn', m: '十三' },
    { w: 'thirty', p: 'ˈθɜːti', m: '三十' },
    { w: 'fourteen', p: 'ˌfɔːˈtiːn', m: '十四' },
    { w: 'forty', p: 'ˈfɔːti', m: '四十' },
    { w: 'fifteen', p: 'ˌfɪfˈtiːn', m: '十五' },
    { w: 'fifty', p: 'ˈfɪfti', m: '五十' },
    { w: 'sixteen', p: 'ˌsɪksˈtiːn', m: '十六' },
    { w: 'sixty', p: 'ˈsɪksti', m: '六十' },
    { w: 'seventeen', p: 'ˌsevnˈtiːn', m: '十七' },
    { w: 'seventy', p: 'ˈsevnti', m: '七十' },
    { w: 'eighteen', p: 'ˌeɪˈtiːn', m: '十八' },
    { w: 'eighty', p: 'ˈeɪti', m: '八十' },
    { w: 'nineteen', p: 'ˌnaɪnˈtiːn', m: '十九' },
    { w: 'ninety', p: 'ˈnaɪnti', m: '九十' },
    // Quantities
    { w: 'hundred', p: 'ˈhʌndrəd', m: '百' },
    { w: 'thousand', p: 'ˈθaʊznd', m: '千' },
    { w: 'dozen', p: 'ˈdʌzn', m: '一打（十二个）' },
    { w: 'double', p: 'ˈdʌbl', m: '双倍；双（重读字母/数字）' },
    { w: 'triple', p: 'ˈtrɪpl', m: '三倍；三（连读字母/数字）' },
    // Currency & billing
    { w: 'pound', p: 'paʊnd', m: '英镑；磅' },
    { w: 'pence', p: 'pens', m: '便士（penny 复数）' },
    { w: 'euro', p: 'ˈjʊərəʊ', m: '欧元' },
    { w: 'sterling', p: 'ˈstɜːlɪŋ', m: '英镑；标准纯银' },
    { w: 'refund', p: 'ˈriːfʌnd', m: '退款' },
    { w: 'receipt', p: 'rɪˈsiːt', m: '收据' },
    { w: 'cheque', p: 'tʃek', m: '支票' },
    { w: 'voucher', p: 'ˈvaʊtʃə', m: '代金券；凭证' },
    { w: 'invoice', p: 'ˈɪnvɔɪs', m: '发票；账单' }
  ],
  '8.3': [
    // Street & address terms
    { w: 'avenue', p: 'ˈævənjuː', m: '大道；林荫道' },
    { w: 'boulevard', p: 'ˈbuːləvɑːd', m: '林荫大道' },
    { w: 'crescent', p: 'ˈkresnt', m: '新月形街；新月形' },
    { w: 'terrace', p: 'ˈterəs', m: '排屋街；露台' },
    { w: 'lane', p: 'leɪn', m: '小巷；车道' },
    { w: 'drive', p: 'draɪv', m: '私家车道；（路名）大道' },
    { w: 'court', p: 'kɔːt', m: '庭院；小街；球场' },
    { w: 'square', p: 'skweə', m: '广场；正方形' },
    { w: 'road', p: 'rəʊd', m: '道路；公路' },
    { w: 'street', p: 'striːt', m: '街道' },
    { w: 'estate', p: 'ɪˈsteɪt', m: '住宅区；庄园' },
    { w: 'borough', p: 'ˈbʌrə', m: '自治镇；行政区' },
    { w: 'parish', p: 'ˈpærɪʃ', m: '教区；行政村' },
    { w: 'postcode', p: 'ˈpəʊstkəʊd', m: '邮政编码' },
    { w: 'apartment', p: 'əˈpɑːtmənt', m: '公寓' },
    { w: 'district', p: 'ˈdɪstrɪkt', m: '地区；行政区' },
    { w: 'county', p: 'ˈkaʊnti', m: '郡；县' },
    { w: 'province', p: 'ˈprɒvɪns', m: '省' },
    // Personal info & spelling/punctuation
    { w: 'forename', p: 'ˈfɔːneɪm', m: '名字（first name）' },
    { w: 'nickname', p: 'ˈnɪkneɪm', m: '昵称；绰号' },
    { w: 'vegetarian', p: 'ˌvedʒəˈteəriən', m: '素食者；素食的' },
    { w: 'email', p: 'ˈiːmeɪl', m: '电子邮件' },
    { w: 'hyphen', p: 'ˈhaɪfn', m: '连字符（-）' },
    { w: 'underscore', p: 'ˌʌndəˈskɔː', m: '下划线（_）' },
    { w: 'apostrophe', p: 'əˈpɒstrəfi', m: '撇号；所有格符号（\'）' },
    { w: 'slash', p: 'slæʃ', m: '斜杠（/）' },
    { w: 'colon', p: 'ˈkəʊlən', m: '冒号（:）' },
    { w: 'comma', p: 'ˈkɒmə', m: '逗号（,）' }
  ]
};

const normSet = new Set();
const noSpaceSet = new Set();
const nextVocab = {};

// Preserve all Ch.3, Ch.4, Ch.5 sections verbatim and drop Ch.11
let coreCount = 0;
let removedCh11 = 0;
for (const ch of Object.keys(VOCAB)) {
  if (/^[345]\./.test(ch)) {
    nextVocab[ch] = VOCAB[ch];
    for (const item of VOCAB[ch]) {
      normSet.add(norm(item.w));
      noSpaceSet.add(noSpace(item.w));
      coreCount++;
    }
  } else if (/^11\./.test(ch)) {
    removedCh11 += VOCAB[ch].length;
  }
}

// Add deduplicated Ch.8 survival entries
let ch8Count = 0;
const skippedDupes = [];
for (const ch of Object.keys(CH8_CANDIDATES)) {
  const kept = [];
  for (const item of CH8_CANDIDATES[ch]) {
    const nk = norm(item.w);
    const nsk = noSpace(item.w);
    if (!nk || normSet.has(nk) || noSpaceSet.has(nsk)) {
      skippedDupes.push(`${ch}:${item.w}`);
      continue;
    }
    normSet.add(nk);
    noSpaceSet.add(nsk);
    kept.push(item);
    ch8Count++;
  }
  nextVocab[ch] = kept;
}

const header = `(function (root) {
  'use strict';

  const CHAPTER_GROUPS = [
    {
      id: 'ch5',
      title: '第 5 章 · 吞音连读混合',
      badge: '⭐⭐⭐⭐⭐ 强推',
      priority: 1,
      desc: '最治“阅读7听力5”的一章！专攻英澳连读、弱读、失爆、词组',
      match: function (k) { return k.indexOf('5.') === 0; }
    },
    {
      id: 'ch3',
      title: '第 3 章 · 特别名词',
      badge: '⭐⭐⭐⭐⭐ 必刷',
      priority: 1,
      desc: 'Part 1 & Part 4 填空最高频名词库，直接换分',
      match: function (k) { return k.indexOf('3.') === 0; }
    },
    {
      id: 'ch4',
      title: '第 4 章 · 形容词与副词',
      badge: '⭐⭐⭐⭐⭐ 必刷',
      priority: 1,
      desc: 'Part 4 填空 + Part 2/3 表达态度和同义替换高频词',
      match: function (k) { return k.indexOf('4.') === 0; }
    },
    {
      id: 'ch8',
      title: '第 8 章 · 生存语料（数字/日期/邮编）',
      badge: '⭐⭐⭐ 按需',
      priority: 2,
      desc: 'Part 1 数字/日期/字母/邮编若还会错，花 1–2 天过一遍；全对则跳过（默认不进必刷队列）',
      match: function (k) { return k.indexOf('8.') === 0; }
    }
  ];

  const VOCAB = `;

const footer = `;

  const api = { VOCAB: VOCAB, CHAPTER_GROUPS: CHAPTER_GROUPS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.VOCAB = VOCAB;
  root.CHAPTER_GROUPS = CHAPTER_GROUPS;
})(typeof globalThis !== 'undefined' ? globalThis : window);
`;

const output = header + JSON.stringify(nextVocab, null, 2) + footer;
fs.writeFileSync(VOCAB_PATH, output, 'utf8');

console.log(JSON.stringify({
  chapters: Object.keys(nextVocab).length,
  coreCount,
  ch8Count,
  ch8Breakdown: Object.fromEntries(Object.keys(CH8_CANDIDATES).map(ch => [ch, nextVocab[ch].length])),
  removedCh11,
  total: coreCount + ch8Count,
  skippedDupes
}, null, 2));
