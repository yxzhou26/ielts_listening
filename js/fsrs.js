(function (root) {
  'use strict';

  const DAY_MS = 86400000;
  const EXAM_DATE_ISO = '2027-01-10T09:00:00+08:00';
  const EXAM_DATE_MS = new Date(EXAM_DATE_ISO).getTime();

  // FSRS-4.5 default parameters
  const DEFAULT_W = [
    0.4872, 1.4003, 3.7145, 13.8206,
    5.1618, 1.2298, 0.8975, 0.031,
    1.6474, 0.1367, 1.0461,
    2.1072, 0.0793, 0.3246, 1.587,
    0.2272, 2.8755
  ];
  const FACTOR = 19 / 81;
  const DECAY = -0.5;

  const VARIANTS = [
    ['organise', 'organize'], ['organisation', 'organization'], ['colour', 'color'],
    ['licence', 'license'], ['practise', 'practice'], ['defence', 'defense'], ['offence', 'offense'],
    ['labour', 'labor'], ['behaviour', 'behavior'], ['favourite', 'favorite'], ['neighbour', 'neighbor'],
    ['honour', 'honor'], ['recognise', 'recognize'], ['specialise', 'specialize'], ['analyse', 'analyze'],
    ['travelled', 'traveled'], ['travelling', 'traveling'], ['catalogue', 'catalog'], ['programme', 'program'],
    ['archaeologist', 'archeologist'], ['fertiliser', 'fertilizer'], ['centre', 'center'],
    ['theatre', 'theater'], ['metre', 'meter'], ['kilometre', 'kilometer'], ['cancelled', 'canceled'],
    ['traveller', 'traveler'], ['cheque', 'check'], ['synthesised', 'synthesized'],
    ['centred', 'centered'], ['email', 'e-mail'], ['wifi', 'wi-fi']
  ];

  // Safe shorthand <-> full-form equivalence groups (first entry is canonical form)
  const ABBREV_GROUPS = [
    ['sb', 'somebody', 'someone'],
    ['sth', 'something'],
    ['tv', 'television', 'tvs', 'televisions'],
    ['ta', 'teaching assistant', 'teaching assistants', 'tas'],
    ['ra', 'research assistant', 'research assistants', 'ras'],
    ['phd', 'doctor of philosophy', 'phds'],
    ['cv', 'curriculum vitae', 'cvs'],
    ['atm', 'automated teller machine', 'automated teller machines', 'automatic teller machine', 'automatic teller machines', 'atms'],
    ['vip', 'very important person', 'very important persons', 'vips'],
    ['cd', 'compact disc', 'compact discs', 'compact disk', 'compact disks', 'cds'],
    ['id', 'identity', 'identification', 'ids'],
    ['lab', 'laboratory', 'laboratories', 'labs'],
    ['exam', 'examination', 'examinations', 'exams'],
    ['gym', 'gymnasium', 'gymnasiums', 'gyms'],
    ['uni', 'university', 'universities', 'unis'],
    ['info', 'information'],
    ['photo', 'photograph', 'photographs', 'photos'],
    ['phone', 'telephone', 'telephones', 'phones'],
    ['bike', 'bicycle', 'bicycles', 'bikes'],
    ['fridge', 'refrigerator', 'refrigerators', 'fridges'],
    ['advert', 'advertisement', 'advertisements', 'adverts', 'ad', 'ads'],
    ['math', 'maths', 'mathematics'],
    ['prof', 'professor', 'professors', 'profs'],
    ['dept', 'department', 'departments', 'depts'],
    ['dr', 'doc', 'doctor', 'doctors'],
    ['vet', 'veterinarian', 'veterinarians', 'veterinary', 'vets'],
    ['dorm', 'dormitory', 'dormitories', 'dorms'],
    ['memo', 'memorandum', 'memoranda', 'memos'],
    ['flu', 'influenza'],
    ['veg', 'veggie', 'veggies', 'vegetable', 'vegetables'],
    ['stats', 'statistics'],
    ['intro', 'introduction', 'introductions', 'intros'],
    ['admin', 'administration'],
    ['demo', 'demonstration', 'demonstrations', 'demos'],
    ['tech', 'technology', 'technologies'],
    ['bio', 'biology'],
    ['chem', 'chemistry'],
    ['psych', 'psychology'],
    ['econ', 'economics'],
    ['approx', 'approximately'],
    ['max', 'maximum'],
    ['min', 'minimum'],
    ['avg', 'average'],
    ['govt', 'government', 'governments'],
    ['org', 'organisation', 'organisations', 'organization', 'organizations', 'orgs'],
    ['km', 'kilometre', 'kilometres', 'kilometer', 'kilometers', 'kms'],
    ['kg', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'kgs'],
    ['cm', 'centimetre', 'centimetres', 'centimeter', 'centimeters', 'cms'],
    ['mm', 'millimetre', 'millimetres', 'millimeter', 'millimeters', 'mms'],
    ['ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters', 'mls'],
    ['ave', 'avenue', 'avenues'],
    ['rd', 'road', 'roads'],
    ['blvd', 'boulevard', 'boulevards'],
    ['ltd', 'limited'],
    ['inc', 'incorporated'],
    ['vs', 'versus'],
    ['etc', 'et cetera'],
    ['ok', 'okay'],
    ['uk', 'united kingdom'],
    ['usa', 'united states', 'united states of america'],
    ['ac', 'air conditioning', 'air conditioner', 'air conditioners'],
    ['pc', 'personal computer', 'personal computers', 'pcs'],
    ['diy', 'do it yourself'],
    ['jan', 'january'],
    ['feb', 'february'],
    ['apr', 'april'],
    ['jun', 'june'],
    ['jul', 'july'],
    ['aug', 'august'],
    ['sep', 'sept', 'september'],
    ['oct', 'october'],
    ['nov', 'november'],
    ['dec', 'december'],
    ['mon', 'monday'],
    ['tue', 'tues', 'tuesday'],
    ['thu', 'thur', 'thurs', 'thursday'],
    ['fri', 'friday'],
    ['1st', 'first'],
    ['2nd', 'second'],
    ['3rd', 'third'],
    ['4th', 'fourth']
  ];

  const VARIANT_CANON_MAP = new Map();
  for (let vi = 0; vi < VARIANTS.length; vi++) {
    const ukForm = VARIANTS[vi][0];
    const usForm = VARIANTS[vi][1];
    VARIANT_CANON_MAP.set(ukForm, ukForm);
    VARIANT_CANON_MAP.set(usForm, ukForm);
    VARIANT_CANON_MAP.set(ukForm + 's', ukForm + 's');
    VARIANT_CANON_MAP.set(usForm + 's', ukForm + 's');
  }

  const ABBREV_TOKEN_MAP = new Map();
  const ABBREV_PHRASE_RULES = [];
  for (let ai = 0; ai < ABBREV_GROUPS.length; ai++) {
    const grp = ABBREV_GROUPS[ai];
    const canon = grp[0];
    for (let aj = 0; aj < grp.length; aj++) {
      const form = grp[aj];
      if (form.indexOf(' ') !== -1) {
        ABBREV_PHRASE_RULES.push({ form: form, canon: canon });
      } else {
        ABBREV_TOKEN_MAP.set(form, canon);
      }
    }
  }
  ABBREV_PHRASE_RULES.sort(function (a, b) { return b.form.length - a.form.length; });
  for (let pi = 0; pi < ABBREV_PHRASE_RULES.length; pi++) {
    const escForm = ABBREV_PHRASE_RULES[pi].form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    ABBREV_PHRASE_RULES[pi].re = new RegExp('(?:^|\\s)' + escForm + '(?=\\s|$)', 'g');
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function startOfLocalDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function norm(s) {
    return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function wordKey(w) {
    return norm(w);
  }

  function expandAcceptedForms(answer) {
    const raw = String(answer || '').trim();
    const forms = new Set();
    const parts = raw.split('=').map(function (p) { return norm(p); }).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      forms.add(p);
      const parenMatch = p.match(/^([^(]+)\(([^)]+)\)$/);
      if (parenMatch) {
        forms.add(norm(parenMatch[1]));
        forms.add(norm(parenMatch[2]));
      }
    }
    if (!forms.size) forms.add(norm(raw));
    return Array.from(forms);
  }

  function isVariantEqual(a, b) {
    if (a === b) return true;
    return canonicalUkUsToken(a) === canonicalUkUsToken(b);
  }

  function canonicalUkUsToken(tok) {
    if (!tok) return '';
    if (VARIANT_CANON_MAP.has(tok)) return VARIANT_CANON_MAP.get(tok);
    if (tok.slice(-2) === "'s") {
      const stem = tok.slice(0, -2);
      if (VARIANT_CANON_MAP.has(stem)) return VARIANT_CANON_MAP.get(stem) + "'s";
    }
    return tok;
  }

  function normalizeFlexible(s) {
    return String(s || '')
      .trim()
      .toLowerCase()
      .replace(/’/g, "'")
      .replace(/\./g, '')
      .replace(/-/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isSingleWordPluralEqual(a, b) {
    if (!a || !b || a === b) return false;
    if (a.length < 3 || b.length < 3) return false;
    if (!/^[a-z']+$/.test(a) || !/^[a-z']+$/.test(b)) return false;
    if (a + 's' === b || b + 's' === a) return true;
    if (a + 'es' === b || b + 'es' === a) return true;
    if ((a.slice(-1) === 'y' && a.length > 2 && !/[aeiou]y$/.test(a) && a.slice(0, -1) + 'ies' === b) ||
        (b.slice(-1) === 'y' && b.length > 2 && !/[aeiou]y$/.test(b) && b.slice(0, -1) + 'ies' === a)) {
      return true;
    }
    if ((a.slice(-1) === 'f' && a.slice(0, -1) + 'ves' === b) ||
        (b.slice(-1) === 'f' && b.slice(0, -1) + 'ves' === a) ||
        (a.slice(-2) === 'fe' && a.slice(0, -2) + 'ves' === b) ||
        (b.slice(-2) === 'fe' && b.slice(0, -2) + 'ves' === a)) {
      return true;
    }
    return false;
  }

  function canonicalizeAbbrevText(flexStr) {
    let out = String(flexStr || '');
    for (let i = 0; i < ABBREV_PHRASE_RULES.length; i++) {
      const rule = ABBREV_PHRASE_RULES[i];
      out = out.replace(rule.re, function (m) {
        return (m.charAt(0) === ' ' ? ' ' : '') + rule.canon;
      });
    }
    const tokens = out.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (ABBREV_TOKEN_MAP.has(t)) {
        tokens[i] = ABBREV_TOKEN_MAP.get(t);
      }
    }
    return tokens.join(' ');
  }

  function tokensMatchWithPlural(strA, strB) {
    const wa = String(strA || '').split(/\s+/).filter(Boolean);
    const wb = String(strB || '').split(/\s+/).filter(Boolean);
    if (!wa.length || wa.length !== wb.length) {
      return { matched: false, usedPlural: false, usedVariant: false };
    }
    let usedPlural = false;
    let usedVariant = false;
    for (let i = 0; i < wa.length; i++) {
      if (wa[i] === wb[i]) continue;
      const ca = canonicalUkUsToken(wa[i]);
      const cb = canonicalUkUsToken(wb[i]);
      if (ca === cb) {
        usedVariant = true;
        continue;
      }
      if (isSingleWordPluralEqual(ca, cb)) {
        usedPlural = true;
        continue;
      }
      return { matched: false, usedPlural: false, usedVariant: false };
    }
    return { matched: true, usedPlural: usedPlural, usedVariant: usedVariant };
  }

  function evaluateSpellingMatch(typed, answer) {
    const a = norm(typed);
    if (!a) return { ok: false, matchKind: 'none' };
    const forms = expandAcceptedForms(answer);

    for (let i = 0; i < forms.length; i++) {
      if (a === forms[i]) return { ok: true, matchKind: 'exact' };
      if (isVariantEqual(a, forms[i])) return { ok: true, matchKind: 'variant' };
    }

    const flexA = normalizeFlexible(a);
    const canonA = canonicalizeAbbrevText(flexA);
    for (let i = 0; i < forms.length; i++) {
      const flexB = normalizeFlexible(forms[i]);
      if (flexA === flexB) return { ok: true, matchKind: 'variant' };

      const directTok = tokensMatchWithPlural(flexA, flexB);
      if (directTok.matched) {
        return { ok: true, matchKind: directTok.usedPlural ? 'plural' : 'variant' };
      }

      const canonB = canonicalizeAbbrevText(flexB);
      if (canonA === canonB) {
        return { ok: true, matchKind: 'abbrev' };
      }
      const canonTok = tokensMatchWithPlural(canonA, canonB);
      if (canonTok.matched) {
        return { ok: true, matchKind: canonTok.usedPlural ? 'plural' : 'abbrev' };
      }
    }

    return { ok: false, matchKind: 'none' };
  }

  function isSpellingMatch(typed, answer) {
    return evaluateSpellingMatch(typed, answer).ok;
  }

  function primaryAnswerForm(answer) {
    const forms = expandAcceptedForms(answer);
    return forms[0] || norm(answer);
  }

  function diffChars(typed, target) {
    const a = norm(typed);
    const b = primaryAnswerForm(target);
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, function () { return new Array(n + 1).fill(0); });
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) dp[i][j] = 1 + dp[i + 1][j + 1];
        else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const typedSegs = [];
    const targetSegs = [];
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && a[i] === b[j]) {
        typedSegs.push({ ch: a[i], cls: 'ok' });
        targetSegs.push({ ch: b[j], cls: 'ok' });
        i++;
        j++;
      } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
        targetSegs.push({ ch: b[j], cls: 'miss' });
        j++;
      } else {
        typedSegs.push({ ch: a[i], cls: 'extra' });
        i++;
      }
    }
    return { typedSegs: typedSegs, targetSegs: targetSegs, cleanTarget: b };
  }

  function hasDoubleLetterIssue(a, b) {
    const targetDoubles = b.match(/([a-z])\1/g) || [];
    const typedDoubles = a.match(/([a-z])\1/g) || [];
    if (targetDoubles.length && targetDoubles.join(',') !== typedDoubles.join(',')) return true;
    if (typedDoubles.length && !targetDoubles.length) return true;
    return false;
  }

  function isPluralDiff(a, b) {
    if (!a) return false;
    if (a + 's' === b || b + 's' === a) return true;
    if (a + 'es' === b || b + 'es' === a) return true;
    if (a.replace(/y$/, 'ies') === b || b.replace(/y$/, 'ies') === a) return true;
    const wa = a.split(' ');
    const wb = b.split(' ');
    if (wa.length === wb.length && wa.length > 1) {
      let diffCount = 0;
      let pluralFound = false;
      for (let i = 0; i < wa.length; i++) {
        if (wa[i] !== wb[i]) {
          diffCount++;
          if (wa[i] + 's' === wb[i] || wb[i] + 's' === wa[i] || wa[i] + 'es' === wb[i] || wb[i] + 'es' === wa[i]) {
            pluralFound = true;
          }
        }
      }
      if (diffCount === 1 && pluralFound) return true;
    }
    return false;
  }

  function diagnoseSpelling(typed, answer, chapter) {
    const matchRes = evaluateSpellingMatch(typed, answer);
    const ok = matchRes.ok;
    const a = norm(typed);
    const b = primaryAnswerForm(answer);
    const diff = diffChars(a, answer);
    const tags = [];
    let softNote = '';
    if (ok) {
      if (matchRes.matchKind === 'plural') softNote = '单复数容错通过';
      else if (matchRes.matchKind === 'abbrev') softNote = '简写/全称等价通过';
    } else {
      if (isPluralDiff(a, b)) tags.push('单复数漏错');
      if (/\s/.test(b) || String(chapter || '').indexOf('5.') === 0) tags.push('吞音/连读短语');
      if (a && hasDoubleLetterIssue(a, b)) tags.push('双写字母');
      if (!tags.length) tags.push(a ? '拼写混淆' : '未听出留空');
    }
    return { ok: ok, diff: diff, tags: tags, matchKind: matchRes.matchKind, softNote: softNote };
  }

  function retrievability(elapsedDays, stability) {
    if (!stability || stability <= 0) return 0;
    if (elapsedDays <= 0) return 1;
    return Math.pow(1 + FACTOR * (elapsedDays / stability), DECAY);
  }

  function nextInterval(stability, requestRetention, maxDays) {
    const r = clamp(Number(requestRetention) || 0.92, 0.70, 0.99);
    const cap = maxDays || 365;
    const raw = (stability / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
    return clamp(Math.round(raw), 1, cap);
  }

  function examRetrievability(card, nowMs, examDateMs) {
    if (!card || !card.st || !card.s || card.s <= 0) return 0;
    const targetMs = examDateMs || EXAM_DATE_MS;
    const refMs = Math.max(card.last || nowMs || Date.now(), targetMs);
    const elapsedDays = Math.max(0, (refMs - (card.last || nowMs || Date.now())) / DAY_MS);
    return retrievability(elapsedDays, card.s);
  }

  function createCard(wordObj, chapter) {
    return {
      w: wordObj.w,
      ch: chapter || '',
      st: 0, // 0=New, 1=Learning, 2=Review, 3=Relearning, 4=Archived(Sieved)
      d: 0,
      s: 0,
      due: 0,
      last: 0,
      reps: 0,
      lapses: 0,
      fam: 0, // 0-100 multi-factor familiarity score
      streak: 0,
      avgMs: 0,
      replaysTotal: 0,
      hist: [],
      lastTyped: '',
      errTags: [],
      note: '',
      noteUpdatedAt: 0
    };
  }

  function getFamiliarityMeta(score, isUntested) {
    if (isUntested || score <= 0) {
      return { score: 0, level: 'new', label: '未测试', cls: 'fam-new' };
    }
    const s = clamp(Math.round(score), 1, 100);
    if (s <= 29) return { score: s, level: 'unfamiliar', label: '陌生', cls: 'fam-1' };
    if (s <= 54) return { score: s, level: 'shaky', label: '生疏', cls: 'fam-2' };
    if (s <= 74) return { score: s, level: 'vague', label: '模糊', cls: 'fam-3' };
    if (s <= 89) return { score: s, level: 'familiar', label: '熟悉', cls: 'fam-4' };
    return { score: s, level: 'mastered', label: '掌握', cls: 'fam-5' };
  }

  function getCardFamiliarity(card) {
    if (!card || (!card.st && !card.reps && !card.fam)) {
      return getFamiliarityMeta(0, true);
    }
    if (card.st === 4) {
      return getFamiliarityMeta(100, false);
    }
    if (typeof card.fam === 'number' && card.fam > 0) {
      return getFamiliarityMeta(card.fam, false);
    }
    const inferred = clamp(
      Math.round(35 + Math.min(45, Math.log2(1 + (card.s || 0)) * 11) - (card.lapses || 0) * 14),
      10,
      92
    );
    return getFamiliarityMeta(inferred, false);
  }

  function evaluateFamiliarity(params) {
    const p = params || {};
    const ok = Boolean(p.ok);
    const len = clamp(Number(p.wordLen) || 6, 2, 40);
    const durationMs = Math.max(0, Number(p.durationMs) || 0);
    const replays = Math.max(0, Number(p.replays) || 0);
    const bs = Math.max(0, Number(p.backspaces) || 0);
    const hintUsed = Boolean(p.hintUsed);
    const prevCard = p.prevCard || null;

    const fastBudget = 1600 + len * 130;
    const goodBudget = 3200 + len * 190;
    const slowBudget = 4500 + len * 250;

    const prevLapses = Number(prevCard && prevCard.lapses) || 0;
    const prevStreak = Number(prevCard && prevCard.streak) || 0;
    const hasPrev = Boolean(prevCard && (prevCard.reps > 0 || prevCard.fam > 0 || prevCard.st > 0));
    const prevFam = hasPrev ? getCardFamiliarity(prevCard).score : 0;

    let attemptScore = 0;
    if (!ok) {
      attemptScore = clamp(
        Math.round(18 - Math.min(8, replays * 3) - (hintUsed ? 4 : 0) - Math.min(6, prevLapses * 2)),
        5,
        25
      );
    } else {
      let raw = 96;
      if (durationMs <= fastBudget) {
        raw += 4;
      } else if (durationMs <= goodBudget) {
        raw -= Math.round(((durationMs - fastBudget) / Math.max(1, goodBudget - fastBudget)) * 14);
      } else if (durationMs <= slowBudget) {
        raw -= 14 + Math.round(((durationMs - goodBudget) / Math.max(1, slowBudget - goodBudget)) * 14);
      } else {
        raw -= 28 + Math.min(18, Math.round(((durationMs - slowBudget) / 1000) * 3));
      }

      if (replays === 1) raw -= 10;
      else if (replays === 2) raw -= 22;
      else if (replays >= 3) raw -= 32 + Math.min(12, (replays - 3) * 5);

      if (bs === 2) raw -= 4;
      else if (bs >= 3) raw -= Math.min(18, 4 + (bs - 2) * 3);

      if (hintUsed) raw -= 22;
      if (prevLapses > 0 && prevStreak < 2) raw -= Math.min(14, prevLapses * 5);
      if (replays === 0 && !hintUsed) raw += Math.min(8, prevStreak * 2);

      attemptScore = clamp(Math.round(raw), 28, 100);
    }

    let score = attemptScore;
    if (hasPrev) {
      if (!ok) {
        score = clamp(
          Math.min(Math.round(prevFam * 0.35 + attemptScore * 0.65), Math.max(8, prevFam - 10), 45),
          5,
          45
        );
      } else {
        score = clamp(Math.round(prevFam * 0.4 + attemptScore * 0.6), 20, 100);
      }
    }

    const delta = hasPrev ? (score - prevFam) : score;
    let grade = 3;
    if (!ok) {
      grade = 1;
    } else if (hintUsed || replays >= 2 || durationMs > slowBudget || (bs >= 4 && durationMs > goodBudget) || score < 58) {
      grade = 2;
    } else if (replays === 0 && !hintUsed && bs <= 1 && durationMs <= fastBudget && (prevLapses === 0 || prevStreak >= 2)) {
      grade = 4;
    }

    const sec = (durationMs / 1000).toFixed(1);
    const reasons = [];
    if (!ok) reasons.push('拼写错误');
    if (durationMs <= fastBudget) reasons.push('耗时 ' + sec + 's (极快)');
    else if (durationMs <= slowBudget) reasons.push('耗时 ' + sec + 's (正常)');
    else reasons.push('耗时 ' + sec + 's (偏慢)');

    reasons.push(replays === 0 ? '0重听' : ('重听 ' + replays + ' 次'));
    if (bs >= 2) reasons.push('退格修改 ' + bs + ' 次');
    if (hintUsed) reasons.push('看过提示');
    if (prevLapses > 0) reasons.push('历史错 ' + prevLapses + ' 次');
    if (ok && prevStreak >= 1) reasons.push('连对 ' + (prevStreak + 1) + ' 次');

    const meta = getFamiliarityMeta(score, false);
    return {
      score: meta.score,
      attemptScore: attemptScore,
      prevFam: prevFam,
      delta: delta,
      level: meta.level,
      label: meta.label,
      cls: meta.cls,
      grade: grade,
      reasons: reasons
    };
  }

  function initDifficulty(grade) {
    return clamp(DEFAULT_W[4] - DEFAULT_W[5] * (grade - 3), 1, 10);
  }

  function nextDifficulty(d, grade) {
    const d0_3 = DEFAULT_W[4];
    const nextD = DEFAULT_W[7] * d0_3 + (1 - DEFAULT_W[7]) * (d - DEFAULT_W[6] * (grade - 3));
    return clamp(nextD, 1, 10);
  }

  function nextRecallStability(d, s, r, grade) {
    const hardPenalty = grade === 2 ? DEFAULT_W[15] : 1;
    const easyBonus = grade === 4 ? DEFAULT_W[16] : 1;
    const gain = Math.exp(DEFAULT_W[8]) *
      (11 - d) *
      Math.pow(s, -DEFAULT_W[9]) *
      (Math.exp(DEFAULT_W[10] * (1 - r)) - 1) *
      hardPenalty *
      easyBonus;
    return Math.max(0.1, s * (1 + gain));
  }

  function nextForgetStability(d, s, r) {
    const sf = DEFAULT_W[11] *
      Math.pow(d, -DEFAULT_W[12]) *
      (Math.pow(s + 1, DEFAULT_W[13]) - 1) *
      Math.exp(DEFAULT_W[14] * (1 - r));
    return clamp(sf, 0.2, Math.max(0.2, s));
  }

  function reviewCard(card, grade, nowMs, requestRetention, telemetry) {
    const now = nowMs || Date.now();
    const g = clamp(parseInt(grade, 10) || 3, 1, 4);
    const reqR = clamp(Number(requestRetention) || 0.92, 0.70, 0.99);
    const tel = telemetry || null;
    const next = Object.assign({}, card, {
      errTags: Array.isArray(card.errTags) ? card.errTags.slice() : [],
      hist: Array.isArray(card.hist) ? card.hist.slice() : []
    });

    const isFirst = !next.reps || !next.s || next.s <= 0 || next.st === 0;
    let newS = 0;
    let newD = 0;

    if (isFirst) {
      newS = DEFAULT_W[g - 1];
      newD = initDifficulty(g);
    } else {
      const elapsed = Math.max(0, (now - (next.last || now)) / DAY_MS);
      const r = retrievability(elapsed, next.s);
      newD = nextDifficulty(next.d || DEFAULT_W[4], g);
      if (g === 1) {
        newS = nextForgetStability(newD, next.s, r);
      } else {
        newS = nextRecallStability(newD, next.s, r, g);
      }
    }

    next.d = Number(newD.toFixed(4));
    next.s = Number(newS.toFixed(4));
    next.last = now;
    next.reps = (next.reps || 0) + 1;

    // Per-word familiarity & telemetry caching
    const telMs = tel && Number(tel.durationMs) > 0 ? clamp(Math.round(Number(tel.durationMs)), 200, 60000) : 0;
    const telRep = tel ? Math.max(0, Number(tel.replays) || 0) : 0;
    const telBs = tel ? Math.max(0, Number(tel.backspaces) || 0) : 0;
    next.replaysTotal = (Number(card.replaysTotal) || 0) + telRep;
    if (telMs > 0) {
      next.avgMs = Number(card.avgMs) > 0
        ? Math.round(Number(card.avgMs) * 0.65 + telMs * 0.35)
        : telMs;
    } else {
      next.avgMs = Number(card.avgMs) || 0;
    }

    let fam = (tel && typeof tel.famScore === 'number')
      ? tel.famScore
      : evaluateFamiliarity({
          ok: g > 1,
          durationMs: telMs || (g === 4 ? 1500 : g === 2 ? 6500 : 2800),
          replays: telRep,
          backspaces: telBs,
          hintUsed: Boolean(tel && tel.hintUsed),
          wordLen: (card.w || '').length || 6,
          prevCard: card
        }).score;

    if (g === 1) fam = Math.min(fam, 38);
    else if (g === 2) fam = Math.min(fam, 68);
    else if (g === 4) fam = Math.max(fam, 85);

    next.fam = clamp(Math.round(fam), 0, 100);
    next.streak = g > 1 ? (Number(card.streak) || 0) + 1 : 0;
    next.hist.push({
      t: now,
      ok: g > 1 ? 1 : 0,
      ms: telMs,
      rep: telRep,
      bs: telBs,
      g: g,
      fam: next.fam
    });
    if (next.hist.length > 5) {
      next.hist = next.hist.slice(-5);
    }

    if (g === 1) {
      next.st = isFirst ? 1 : 3;
      next.lapses = (next.lapses || 0) + 1;
      next.due = now + 10 * 60 * 1000;
      return { card: next, intervalDays: 0, label: '10分钟' };
    }

    const ivl = nextInterval(next.s, reqR);
    next.st = 2;
    next.due = startOfLocalDay(now) + ivl * DAY_MS;
    return { card: next, intervalDays: ivl, label: ivl + '天' };
  }

  function archiveCard(card, nowMs) {
    const now = nowMs || Date.now();
    return Object.assign({}, card, {
      st: 4,
      d: 1.5,
      s: 180,
      last: now,
      due: now + 180 * DAY_MS,
      reps: (card.reps || 0) + 1,
      fam: 100,
      streak: Math.max((Number(card.streak) || 0) + 1, 3),
      avgMs: Number(card.avgMs) || 0,
      replaysTotal: Number(card.replaysTotal) || 0,
      hist: Array.isArray(card.hist) ? card.hist.slice(-5) : [],
      errTags: Array.isArray(card.errTags) ? card.errTags.slice() : []
    });
  }

  function previewGrades(card, nowMs, requestRetention) {
    const out = {};
    for (let g = 1; g <= 4; g++) {
      out[g] = reviewCard(card, g, nowMs, requestRetention);
    }
    return out;
  }

  function recommendGrade(params) {
    return evaluateFamiliarity(params).grade;
  }

  function shuffleWithRng(arr, rng) {
    const out = (arr || []).slice();
    const r = typeof rng === 'function' ? rng : Math.random;
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function interleaveByGroup(items, getGroupKey, rng) {
    if (!items || !items.length) return [];
    const r = typeof rng === 'function' ? rng : Math.random;
    const keyFn = typeof getGroupKey === 'function'
      ? getGroupKey
      : function (x) { return (x && x.ch) || ''; };

    const buckets = new Map();
    for (let i = 0; i < items.length; i++) {
      const k = String(keyFn(items[i]) || '');
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(items[i]);
    }
    buckets.forEach(function (arr, k) {
      buckets.set(k, shuffleWithRng(arr, r));
    });

    const result = [];
    let lastKey = null;
    while (buckets.size > 0) {
      const keys = shuffleWithRng(Array.from(buckets.keys()), r);
      if (keys.length > 1 && keys[0] === lastKey) {
        const swap = keys[1];
        keys[1] = keys[0];
        keys[0] = swap;
      }
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const b = buckets.get(k);
        if (!b || !b.length) continue;
        result.push(b.shift());
        lastKey = k;
        if (!b.length) buckets.delete(k);
      }
    }
    return result;
  }

  function bandedShuffle(items, bandSize, rng) {
    if (!items || !items.length) return [];
    const r = typeof rng === 'function' ? rng : Math.random;
    const size = Math.max(2, bandSize || 8);
    const out = [];
    for (let i = 0; i < items.length; i += size) {
      const band = shuffleWithRng(items.slice(i, i + size), r);
      for (let j = 0; j < band.length; j++) out.push(band[j]);
    }
    return out;
  }

  function mixStreams(streamA, streamB, keyFn, rng, initialCredit) {
    const out = [];
    let ia = 0;
    let ib = 0;
    const total = streamA.length + streamB.length;
    if (!total) return out;
    let credit = typeof initialCredit === 'number' ? initialCredit : 0;
    let lastGroup = null;

    while (ia < streamA.length || ib < streamB.length) {
      let pickA = false;
      if (ia >= streamA.length) {
        pickA = false;
      } else if (ib >= streamB.length) {
        pickA = true;
      } else {
        const groupA = String(keyFn(streamA[ia]) || '');
        const groupB = String(keyFn(streamB[ib]) || '');
        if (groupA === lastGroup && groupB !== lastGroup) {
          pickA = false;
        } else if (groupB === lastGroup && groupA !== lastGroup) {
          pickA = true;
        } else {
          credit += streamA.length / total;
          if (credit >= 0.5) {
            pickA = true;
            credit -= 1;
          } else {
            pickA = false;
          }
        }
      }
      const chosen = pickA ? streamA[ia++] : streamB[ib++];
      lastGroup = String(keyFn(chosen) || '');
      out.push(chosen);
    }
    return out;
  }

  function buildInterleavedQueue(opts) {
    const o = opts || {};
    const r = typeof o.rng === 'function' ? o.rng : Math.random;
    const keyFn = typeof o.getGroupKey === 'function'
      ? o.getGroupKey
      : function (x) { return (x && x.ch) || ''; };
    const itemKeyFn = typeof o.getItemKey === 'function'
      ? o.getItemKey
      : function (x) { return x && (x.key || x.w); };

    const learning = interleaveByGroup(o.dueLearning || [], keyFn, r);
    const rev = bandedShuffle(o.dueReview || [], 8, r);
    const fresh = interleaveByGroup(o.newItems || [], keyFn, r);

    const mixed = mixStreams(rev, fresh, keyFn, r, (r() - 0.5) * 0.6);

    let result;
    if (learning.length > 0 && mixed.length > 0) {
      const frontLen = Math.min(mixed.length, Math.max(learning.length * 3, 10));
      const front = mixStreams(learning, mixed.slice(0, frontLen), keyFn, r, (r() - 0.5) * 0.6);
      result = front.concat(mixed.slice(frontLen));
    } else {
      result = learning.concat(mixed);
    }

    if (result.length > 1 && o.avoidFirstKey) {
      const avoid = String(o.avoidFirstKey);
      if (String(itemKeyFn(result[0]) || '') === avoid) {
        const limit = Math.min(result.length - 1, 8);
        const preferred = [];
        const fallback = [];
        const nextGroup = result.length > 2 ? String(keyFn(result[1]) || '') : null;
        for (let idx = 1; idx <= limit; idx++) {
          if (String(itemKeyFn(result[idx]) || '') === avoid) continue;
          if (nextGroup && String(keyFn(result[idx]) || '') !== nextGroup) {
            preferred.push(idx);
          } else {
            fallback.push(idx);
          }
        }
        const pool = preferred.length ? preferred : fallback;
        if (pool.length) {
          const chosenIdx = pool[Math.floor(r() * pool.length)];
          const tmp = result[0];
          result[0] = result[chosenIdx];
          result[chosenIdx] = tmp;
        }
      }
    }

    return result;
  }

  const api = {
    DAY_MS: DAY_MS,
    EXAM_DATE_ISO: EXAM_DATE_ISO,
    EXAM_DATE_MS: EXAM_DATE_MS,
    DEFAULT_W: DEFAULT_W,
    norm: norm,
    wordKey: wordKey,
    startOfLocalDay: startOfLocalDay,
    expandAcceptedForms: expandAcceptedForms,
    evaluateSpellingMatch: evaluateSpellingMatch,
    isSpellingMatch: isSpellingMatch,
    primaryAnswerForm: primaryAnswerForm,
    diffChars: diffChars,
    diagnoseSpelling: diagnoseSpelling,
    retrievability: retrievability,
    nextInterval: nextInterval,
    examRetrievability: examRetrievability,
    createCard: createCard,
    getFamiliarityMeta: getFamiliarityMeta,
    getCardFamiliarity: getCardFamiliarity,
    evaluateFamiliarity: evaluateFamiliarity,
    reviewCard: reviewCard,
    archiveCard: archiveCard,
    previewGrades: previewGrades,
    recommendGrade: recommendGrade,
    shuffleWithRng: shuffleWithRng,
    interleaveByGroup: interleaveByGroup,
    buildInterleavedQueue: buildInterleavedQueue
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.FSRS = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
