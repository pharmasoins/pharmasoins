// Client-side reversible Zero-PHI pseudonymization layer for the Pharmasoins AI Assistant tab.
// Ensures no real patient names, RAMQ/NAM numbers, DOBs, phones, emails, or street addresses ever
// leave the browser when calling CQL Canada (Mode 1 proxy or Mode 2 direct BYOK) or any remote LLM.
// Pure ESM with zero Node built-ins and zero relative imports so it runs identically in browsers and tests.

const HARD_PII_PATTERNS = [
  { kind: 'ramq', re: /(?<![\p{L}\p{N}])[A-Z]{4}[\s.\-\u2010-\u2015/]?(?:\d{8}|\d{4}[\s.\-\u2010-\u2015/]\d{4}|\d{2}(?:[\s.\-\u2010-\u2015/]\d{2}){3})(?!\d)/giu, token: '[REDACTED_NAM]' },
  { kind: 'sin', re: /\b(?:nas|sin|ass\.?\s*soc\.?)\s*[:=#-]?\s*\d{3}[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{3}\b/gi, token: '[REDACTED_SIN]' },
  { kind: 'email', re: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, token: '[REDACTED_EMAIL]' },
  { kind: 'phone', re: /(?<!\d)(?:\+?1[\s.\-\u2010-\u2015/]?)?\(?\d{3}\)?[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{2}[\s.\-\u2010-\u2015/]?\d{2}(?!\d)/g, token: '[REDACTED_PHONE]' },
  { kind: 'postal', re: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][\s.\-\u2010-\u2015]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi, token: '[REDACTED_POSTAL]' },
  {
    kind: 'dob',
    re: /\b(?:ddn|dob|date\s+de\s+naissance|date\s+of\s+birth|naissance|n[eé]e?(?:\s+le)?|born(?:\s+on)?)\b(?:\s*[:=])?\s*(?:(?:19|20)\d{2}[-/.\u2010-\u2015]\d{1,2}[-/.\u2010-\u2015]\d{1,2}|\d{1,2}[-/.\u2010-\u2015]\d{1,2}[-/.\u2010-\u2015](?:(?:19|20)?\d{2}))\b/giu,
    token: '[REDACTED_DATE]',
  },
  {
    kind: 'address',
    re: /(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s*,?\s+(?:rue|avenue|ave\.?|av\.?|boul\.?|boulevard|chemin|ch\.?|rang|route|place|all[eé]e|c[oô]te|mont[eé]e|impasse|street|st\.?|road|rd\.?|drive|dr\.?)\s+[\p{L}\p{N}'’.-]+(?:\s+[\p{L}\p{N}'’.-]+){0,4}(?![\p{L}\p{N}])/giu,
    token: '[REDACTED_ADDRESS]',
  },
];

const ACCENT_MAP = {
  a: 'aàâäáãå',
  c: 'cç',
  e: 'eéèêë',
  i: 'iíìîï',
  o: 'oóòôöõ',
  u: 'uúùûü',
  n: 'nñ',
  y: 'yýÿ',
};

// Common French/English everyday words that also happen to be Quebec surnames (e.g. "Côté", "Roy", "Blanc")
// so standalone words like "sur le côté droit" are never misidentified as a patient surname!
// Full names ("Amélie Côté") still match and pseudonymize cleanly.
const SURNAME_ONLY_STOP_WORDS = new Set([
  'cote', 'roy', 'fort', 'blanc', 'noir', 'petit', 'grand', 'jeune', 'long', 'court',
  'droit', 'gauche', 'champ', 'bois', 'pierre', 'page', 'terre', 'mer', 'vent', 'temps',
  'jour', 'nuit', 'soir', 'matin', 'main', 'pied', 'tete', 'dos', 'bras', 'oeil', 'nez',
  'cou', 'rose', 'vert', 'brun', 'gris', 'roux', 'loup', 'pont', 'mont', 'parc', 'rue',
  'jean', 'marie', 'paul', 'marc', 'luc', 'anne', 'claire', 'louis', 'martin', 'richard',
]);

function cleanStr(v, max = 500) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fold(v) {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function escapeRegExp(v) {
  return String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLooseNameRegex(literal) {
  const clean = cleanStr(literal, 120);
  if (clean.length < 2) return null;
  let pattern = '';
  for (const ch of clean.normalize('NFC')) {
    if (/\s/.test(ch)) {
      pattern += '\\s+';
      continue;
    }
    const base = fold(ch);
    if (ACCENT_MAP[base]) {
      pattern += `[${ACCENT_MAP[base]}]`;
    } else if ("'’‘`".includes(ch)) {
      pattern += "['’‘`]";
    } else {
      pattern += escapeRegExp(ch);
    }
  }
  return new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
}

function approxAgeBracket(dob) {
  const raw = cleanStr(dob, 24);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return '';
  const birthYear = Number(m[1]);
  const birthMonth = Number(m[2]);
  const birthDay = Number(m[3]);
  const now = new Date();
  let age = now.getFullYear() - birthYear;
  if (now.getMonth() + 1 < birthMonth || (now.getMonth() + 1 === birthMonth && now.getDate() < birthDay)) {
    age -= 1;
  }
  if (!Number.isFinite(age) || age < 0 || age > 120) return '';
  if (age < 18) return `${age} ans (pédiatrie)`;
  if (age >= 90) return '90+ ans';
  const low = Math.floor(age / 5) * 5;
  return `~${low}-${low + 4} ans`;
}

export function scrubHardPii(rawText, maxLen = 4000) {
  let text = String(rawText ?? '').slice(0, maxLen);
  let redactionCount = 0;
  const kinds = new Set();
  for (const rule of HARD_PII_PATTERNS) {
    rule.re.lastIndex = 0;
    const next = text.replace(rule.re, () => {
      redactionCount += 1;
      kinds.add(rule.kind);
      return rule.token;
    });
    text = next;
  }
  return { text, redactionCount, kinds: [...kinds] };
}

function patientKeyFrom({ firstName = '', lastName = '', fullName = '', ramq = '', phone = '' } = {}) {
  const cleanRamq = cleanStr(ramq, 24).replace(/\s+/g, '').toUpperCase();
  if (cleanRamq.length >= 8) return `ramq:${cleanRamq}`;
  const full = fold(fullName || `${firstName} ${lastName}`);
  if (full.length >= 3) return `name:${full}`;
  const digits = cleanStr(phone, 32).replace(/\D/g, '');
  if (digits.length >= 10) return `phone:${digits.slice(-10)}`;
  return '';
}

function displayNameFrom({ firstName = '', lastName = '', fullName = '', initials = '', rxNumber = '' } = {}) {
  const joined = cleanStr(fullName || `${firstName} ${lastName}`, 120);
  if (joined) return joined;
  const init = cleanStr(initials, 16);
  if (init) return `Patient (${init})`;
  const rx = cleanStr(rxNumber, 40);
  if (rx) return `Dossier Rx ${rx}`;
  return 'Patient';
}

/**
 * Create a reversible local pseudonymization session from the currently decrypted local vault state.
 * Real names, RAMQ, DOB, phones, and addresses stay strictly in local memory inside this session object.
 */
export function createVaultPrivacySession({
  cases = [],
  followUps = [],
  vaccinations = null,
  chat = null,
  todayIso = '',
} = {}) {
  const today = cleanStr(todayIso, 16) || new Date().toISOString().slice(0, 10);
  const patientsByKey = new Map();
  const patientsByName = new Map();
  const patientsByPhone = new Map();
  const patientsByAlias = new Map();
  const casesByAlias = new Map();
  const casesById = new Map();
  const followUpsByAlias = new Map();
  const followUpsById = new Map();
  const vaccinationsByAlias = new Map();
  const agendaByAlias = new Map();
  const chatTabsByAlias = new Map();

  let patientSeq = 0;

  function registerPatient(info = {}) {
    const firstName = cleanStr(info.firstName, 60);
    const lastName = cleanStr(info.lastName, 60);
    const fullName = cleanStr(info.fullName || `${firstName} ${lastName}`, 120);
    const ramq = cleanStr(info.ramq, 24);
    const phone = cleanStr(info.phone, 40);
    const dob = cleanStr(info.dob, 24);
    const email = cleanStr(info.email, 120);
    const address = cleanStr(info.address, 200);
    const key = patientKeyFrom({ firstName, lastName, fullName, ramq, phone })
      || `anon:${++patientSeq}`;
    const nameKey = fold(fullName.replace(/-d[eé]mo\b/giu, ''));
    const phoneDigits = phone.replace(/\D/g, '').slice(-10);

    let rec = patientsByKey.get(key)
      || (nameKey.length >= 3 ? patientsByName.get(nameKey) : null)
      || (phoneDigits.length === 10 ? patientsByPhone.get(phoneDigits) : null);
    if (!rec) {
      const idx = patientsByAlias.size + 1;
      const alias = `[P-${String(idx).padStart(2, '0')}]`;
      rec = {
        alias,
        key,
        firstName,
        lastName,
        fullName: displayNameFrom({ firstName, lastName, fullName, initials: info.initials, rxNumber: info.rxNumber }),
        ramq,
        phone,
        email,
        address,
        ageBracket: approxAgeBracket(dob),
        nameVariants: new Set(),
      };
      patientsByKey.set(key, rec);
      patientsByAlias.set(alias, rec);
    } else {
      patientsByKey.set(key, rec);
      if (!rec.firstName && firstName) rec.firstName = firstName;
      if (!rec.lastName && lastName) rec.lastName = lastName;
      if ((!rec.fullName || rec.fullName === 'Patient') && fullName) rec.fullName = fullName;
      if (!rec.ramq && ramq) rec.ramq = ramq;
      if (!rec.phone && phone) rec.phone = phone;
      if (!rec.email && email) rec.email = email;
      if (!rec.address && address) rec.address = address;
      if (!rec.ageBracket && dob) rec.ageBracket = approxAgeBracket(dob);
    }
    if (nameKey.length >= 3) patientsByName.set(nameKey, rec);
    if (phoneDigits.length === 10) patientsByPhone.set(phoneDigits, rec);

    if (fullName.length >= 3) rec.nameVariants.add(fullName);
    if (firstName && lastName) {
      rec.nameVariants.add(`${firstName} ${lastName}`);
      rec.nameVariants.add(`${lastName}, ${firstName}`);
      rec.nameVariants.add(`${lastName} ${firstName}`);
    }
    if (lastName.length >= 3 && !SURNAME_ONLY_STOP_WORDS.has(fold(lastName))) rec.nameVariants.add(lastName);
    if (firstName.length >= 4 && !SURNAME_ONLY_STOP_WORDS.has(fold(firstName))) rec.nameVariants.add(firstName);
    // Strip demo suffixes like "-Démo" so typing "Chantal Pelletier" still matches "Chantal Pelletier-Démo"
    const strippedFull = fullName.replace(/-d[eé]mo\b/giu, '').trim();
    if (strippedFull.length >= 3 && strippedFull !== fullName) rec.nameVariants.add(strippedFull);
    const strippedLast = lastName.replace(/-d[eé]mo\b/giu, '').trim();
    if (strippedLast.length >= 3 && strippedLast !== lastName) {
      if (!SURNAME_ONLY_STOP_WORDS.has(fold(strippedLast))) rec.nameVariants.add(strippedLast);
      if (firstName) rec.nameVariants.add(`${firstName} ${strippedLast}`);
    }
    return rec;
  }

  // Pass 1: Register all patients across consultations, follow-ups, and vaccinations first so
  // every free-text field can be scrubbed against the complete roster.
  const caseList = Array.isArray(cases) ? cases : [];
  const fuList = Array.isArray(followUps) ? followUps : [];
  const vaxAppts = Array.isArray(vaccinations?.appointments) ? vaccinations.appointments : [];
  const vaxWait = Array.isArray(vaccinations?.waitingList) ? vaccinations.waitingList : [];
  const chatTabs = Array.isArray(chat?.tabs) ? chat.tabs : [];
  const chatMsgs = Array.isArray(chat?.messages) ? chat.messages : [];
  const chatStickies = Array.isArray(chat?.stickies) ? chat.stickies : [];

  const casePatientMap = new Map();
  for (const c of caseList) {
    const id = c?.form?.identity ?? {};
    const pat = registerPatient({
      firstName: id.firstName,
      lastName: id.lastName,
      fullName: id.fullName || c.patientName || '',
      ramq: id.ramq,
      phone: id.phone || c.phone || '',
      dob: id.dob,
      email: id.email,
      address: id.address,
    });
    casePatientMap.set(c.id, pat);
  }

  const fuPatientMap = new Map();
  for (const f of fuList) {
    const linkedCasePat = f?.caseId ? casePatientMap.get(f.caseId) : null;
    const pat = registerPatient({
      firstName: f.patientFirstName || linkedCasePat?.firstName || '',
      lastName: f.patientLastName || linkedCasePat?.lastName || '',
      ramq: f.patientRamq || linkedCasePat?.ramq || '',
      phone: f.patientPhone || linkedCasePat?.phone || '',
      initials: f.initials || '',
      rxNumber: f.rxNumber || '',
    });
    fuPatientMap.set(f.id, pat);
  }

  const vaxPatientMap = new Map();
  for (const a of vaxAppts) {
    const pat = registerPatient({
      fullName: a.patientName || '',
      phone: a.phone || '',
      dob: a.dob || '',
      ramq: a.ramq || '',
      email: a.email || '',
    });
    vaxPatientMap.set(a.id, pat);
  }

  // Build ordered matcher list (longest variants first so "Chantal Pelletier" matches before "Pelletier").
  const nameMatchers = [];
  const seenVariant = new Map();
  for (const pat of patientsByAlias.values()) {
    for (const variant of pat.nameVariants) {
      const k = fold(variant);
      if (!k || k.length < 3) continue;
      // Avoid ambiguous single-word matches if two different patients share the same surname.
      if (seenVariant.has(k) && seenVariant.get(k) !== pat.alias) {
        seenVariant.set(k, null);
        continue;
      }
      seenVariant.set(k, pat.alias);
    }
  }
  // Never leave a known patient name unredacted even if two patients share the same surname:
  // unique matches map to [P-xx], ambiguous matches map safely to [REDACTED_NAME].
  const addedMatchers = new Set();
  for (const pat of patientsByAlias.values()) {
    for (const variant of pat.nameVariants) {
      const k = fold(variant);
      if (!k || k.length < 3 || addedMatchers.has(k)) continue;
      addedMatchers.add(k);
      const targetAlias = seenVariant.get(k) || '[REDACTED_NAME]';
      const re = buildLooseNameRegex(variant);
      if (re) nameMatchers.push({ re, alias: targetAlias, len: variant.length });
    }
    if (pat.ramq && pat.ramq.length >= 6) {
      const rk = `ramq:${fold(pat.ramq)}`;
      if (!addedMatchers.has(rk)) {
        addedMatchers.add(rk);
        const re = buildLooseNameRegex(pat.ramq);
        if (re) nameMatchers.push({ re, alias: pat.alias, len: pat.ramq.length + 5 });
      }
    }
  }
  nameMatchers.sort((a, b) => b.len - a.len);

  function scrubTextWithAliases(raw, maxLen = 2000) {
    let text = String(raw ?? '').slice(0, maxLen);
    let aliasHits = 0;
    const matchedAliases = new Set();
    for (const m of nameMatchers) {
      m.re.lastIndex = 0;
      text = text.replace(m.re, () => {
        aliasHits += 1;
        matchedAliases.add(m.alias);
        return m.alias;
      });
    }
    const hard = scrubHardPii(text, maxLen);
    return {
      text: hard.text,
      aliasHits,
      matchedAliases: [...matchedAliases],
      redactionCount: aliasHits + hard.redactionCount,
      redactedKinds: [
        ...(aliasHits > 0 ? ['patient-name'] : []),
        ...hard.kinds,
      ],
    };
  }

  // Pass 2: Build compact, scrubbed alias summaries for every vault entity.
  const scrubbedCases = [];
  caseList.forEach((c, idx) => {
    const alias = `CASE-${idx + 1}`;
    const pat = casePatientMap.get(c.id);
    const ans = c?.form?.answers ?? {};
    const clin = c?.clinical ?? {};
    const summary = {
      alias,
      caseCode: cleanStr(c.caseCode, 24),
      patientAlias: pat?.alias || '[P-00]',
      ageBracket: pat?.ageBracket || '',
      status: cleanStr(c.status, 32) || 'new',
      urgency: cleanStr(c.urgency, 32) || 'non-urgent',
      category: cleanStr(c.category || ans.category, 48) || 'consultation',
      approach: cleanStr(c.approach, 32) || '',
      language: cleanStr(c.form?.language || c.language, 16) || 'fr',
      appointmentAt: c.appointmentAt ? new Date(c.appointmentAt).toISOString().slice(0, 16) : '',
      reason: scrubTextWithAliases(ans.reason || ans.motif || ans.travelDestination || c.reason || '', 260).text,
      allergies: scrubTextWithAliases(ans.allergies || clin.allergies || '', 180).text,
      medications: scrubTextWithAliases(ans.medications || ans.currentMeds || '', 220).text,
      hasSoapDraft: Boolean(cleanStr(clin.soapDraft || clin.evaluation || clin.pharmacistNote || clin.intervention?.summary, 40)),
      notesCount: Array.isArray(c.notes) ? c.notes.length : (Number(c.notesCount) || 0),
    };
    const record = { alias, id: c.id, caseCode: c.caseCode, patient: pat, raw: c, summary };
    casesByAlias.set(alias, record);
    casesById.set(c.id, record);
    scrubbedCases.push(summary);
  });

  const scrubbedFollowUps = [];
  fuList.forEach((f, idx) => {
    const alias = `FU-${idx + 1}`;
    const pat = fuPatientMap.get(f.id);
    const linkedCase = f.caseId ? casesById.get(f.caseId) : null;
    const overdue = Boolean(f.status === 'pending' && f.dueOn && f.dueOn < today);
    const dueToday = Boolean(f.status === 'pending' && f.dueOn === today);
    const summary = {
      alias,
      patientAlias: pat?.alias || '[P-00]',
      caseAlias: linkedCase?.alias || '',
      status: cleanStr(f.status, 24) || 'pending',
      dueOn: cleanStr(f.dueOn, 16),
      overdue,
      dueToday,
      urgency: cleanStr(f.urgency, 24) || 'non-urgent',
      actType: cleanStr(f.actType, 80) || 'suivi-clinique',
      outcome: cleanStr(f.outcome, 40),
      note: scrubTextWithAliases(f.note || '', 240).text,
      interventionNote: scrubTextWithAliases(f.interventionNote || '', 200).text,
    };
    const record = { alias, id: f.id, patient: pat, linkedCase, raw: f, summary };
    followUpsByAlias.set(alias, record);
    followUpsById.set(f.id, record);
    scrubbedFollowUps.push(summary);
  });

  const scrubbedVaccinations = [];
  vaxAppts.forEach((a, idx) => {
    const alias = `VAX-${idx + 1}`;
    const pat = vaxPatientMap.get(a.id);
    const summary = {
      alias,
      patientAlias: pat?.alias || '[P-00]',
      date: cleanStr(a.date || a.clinicDate, 16),
      time: cleanStr(a.time || a.slotTime, 16),
      status: cleanStr(a.status, 32) || 'planned',
      vaccines: Array.isArray(a.vaccines)
        ? a.vaccines.map((v) => cleanStr(typeof v === 'string' ? v : (v?.name || v?.label || v?.code), 60)).filter(Boolean)
        : [],
      preReviewDone: Boolean(a.preReviewDone || a.preImmunizationCompleted),
    };
    vaccinationsByAlias.set(alias, { alias, id: a.id, patient: pat, raw: a, summary });
    scrubbedVaccinations.push(summary);
  });

  const tabMap = new Map();
  chatTabs.forEach((t, idx) => {
    const alias = `TAB-${idx + 1}`;
    const rec = { alias, id: t.id, title: cleanStr(t.title, 80), archived: Boolean(t.archived) };
    tabMap.set(t.id, rec);
    chatTabsByAlias.set(alias, rec);
  });

  const scrubbedAgenda = [];
  chatMsgs.filter((m) => m?.dueDate || (m?.isTask && m?.taskStatus !== 'done')).forEach((m, idx) => {
    const alias = `TASK-${idx + 1}`;
    const tab = tabMap.get(m.tabId);
    const summary = {
      alias,
      tabAlias: tab?.alias || 'TAB-1',
      tabTitle: tab?.title || 'Laboratoire',
      dueDate: cleanStr(m.dueDate, 16),
      shiftSlot: cleanStr(m.shiftSlot, 16),
      urgent: Boolean(m.urgent),
      isTask: Boolean(m.isTask),
      taskStatus: cleanStr(m.taskStatus, 16) || 'todo',
      text: scrubTextWithAliases(m.text || '', 220).text,
    };
    agendaByAlias.set(alias, { alias, id: m.id, raw: m, summary });
    scrubbedAgenda.push(summary);
  });

  const scrubbedStickies = chatStickies.map((s) => ({
    color: cleanStr(s.color, 16) || 'amber',
    text: scrubTextWithAliases(s.text || '', 180).text,
  }));

  function rehydrateDisplayText(raw) {
    let out = String(raw ?? '');
    // Replace [P-01] tokens with local patient display name (never sent back out)
    out = out.replace(/\[P-\d{2,3}\]/g, (tok) => {
      const pat = patientsByAlias.get(tok);
      return pat ? pat.fullName : tok;
    });
    return out;
  }

  function resolvePatient(aliasOrName) {
    const s = cleanStr(aliasOrName, 120);
    if (!s) return null;
    const direct = patientsByAlias.get(s.toUpperCase());
    if (direct) return direct;
    const bracketed = patientsByAlias.get(`[${s.replace(/^\[|\]$/g, '').toUpperCase()}]`);
    if (bracketed) return bracketed;
    const folded = fold(s);
    for (const pat of patientsByAlias.values()) {
      if (fold(pat.fullName) === folded) return pat;
      for (const v of pat.nameVariants) {
        if (fold(v) === folded) return pat;
      }
    }
    return null;
  }

  function resolveCase(aliasOrId) {
    const s = cleanStr(aliasOrId, 80);
    if (!s) return null;
    const key = s.replace(/^\[|\]$/g, '').toUpperCase();
    return casesByAlias.get(key) || casesById.get(s) || null;
  }

  function resolveFollowUp(aliasOrId) {
    const s = cleanStr(aliasOrId, 80);
    if (!s) return null;
    const key = s.replace(/^\[|\]$/g, '').toUpperCase();
    return followUpsByAlias.get(key) || followUpsById.get(s) || null;
  }

  function resolveVaccination(aliasOrId) {
    const s = cleanStr(aliasOrId, 80);
    if (!s) return null;
    const key = s.replace(/^\[|\]$/g, '').toUpperCase();
    if (vaccinationsByAlias.has(key)) return vaccinationsByAlias.get(key);
    for (const rec of vaccinationsByAlias.values()) {
      if (rec.id === s) return rec;
    }
    return null;
  }

  function resolveAgendaTask(aliasOrId) {
    const s = cleanStr(aliasOrId, 80);
    if (!s) return null;
    const key = s.replace(/^\[|\]$/g, '').toUpperCase();
    if (agendaByAlias.has(key)) return agendaByAlias.get(key);
    for (const rec of agendaByAlias.values()) {
      if (rec.id === s) return rec;
    }
    return null;
  }

  function resolveChatTab(aliasOrId) {
    const s = cleanStr(aliasOrId, 80);
    if (!s) return chatTabsByAlias.get('TAB-1') || null;
    const key = s.replace(/^\[|\]$/g, '').toUpperCase();
    if (chatTabsByAlias.has(key)) return chatTabsByAlias.get(key);
    const f = fold(s);
    for (const tab of chatTabsByAlias.values()) {
      if (tab.id === s || fold(tab.title) === f) return tab;
    }
    return chatTabsByAlias.get('TAB-1') || null;
  }

  return {
    today,
    stats: {
      patientsCount: patientsByAlias.size,
      casesCount: scrubbedCases.length,
      followUpsCount: scrubbedFollowUps.length,
      overdueFollowUpsCount: scrubbedFollowUps.filter((f) => f.overdue).length,
      todayFollowUpsCount: scrubbedFollowUps.filter((f) => f.dueToday).length,
      vaccinationsCount: scrubbedVaccinations.length,
      waitingListCount: vaxWait.length,
      openTasksCount: scrubbedAgenda.filter((t) => t.taskStatus !== 'done').length,
    },
    scrubbedContext: {
      today,
      cases: scrubbedCases,
      followUps: scrubbedFollowUps,
      vaccinations: scrubbedVaccinations,
      waitingListCount: vaxWait.length,
      chatTabs: [...chatTabsByAlias.values()].filter((t) => !t.archived),
      agendaTasks: scrubbedAgenda,
      stickies: scrubbedStickies,
    },
    scrubPrompt(text) {
      return scrubTextWithAliases(text, 4000);
    },
    rehydrateDisplayText,
    resolvePatient,
    resolveCase,
    resolveFollowUp,
    resolveVaccination,
    resolveAgendaTask,
    resolveChatTab,
    getPatientByAlias: (alias) => patientsByAlias.get(alias) || null,
    listLinkableRecords() {
      const patients = [...patientsByAlias.values()].map((p) => ({
        kind: 'patient',
        id: p.key,
        alias: p.alias,
        label: p.fullName,
        meta: [p.ageBracket, p.phone].filter(Boolean).join(' · '),
      }));
      const consultations = [...casesByAlias.values()].map((c) => {
        const localReason = cleanStr(
          c.raw?.form?.answers?.reason
          || c.raw?.form?.answers?.motif
          || c.raw?.form?.answers?.travelDestination
          || c.raw?.reason
          || '',
          90,
        );
        return {
          kind: 'consultation',
          id: c.id,
          alias: c.alias,
          patientAlias: c.patient?.alias || '',
          label: c.patient?.fullName || c.caseCode || 'Consultation',
          meta: [c.caseCode, localReason].filter(Boolean).join(' · ').slice(0, 96),
        };
      });
      return { patients, consultations };
    },
  };
}
