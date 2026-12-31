// Deterministic validator for Pharmasoins human-curated anecdotal field notes (`practice-notes` sub-graph).
// Zero external imports so it runs identically in browsers and Node.js.
// Anecdotal peer observations are NOT clinical evidence and NOT RAMQ adjudication;
// a licensed Quebec pharmacist must verify applicability against official RAMQ/OPQ/INESSS sources.

export const PRACTICE_NOTES_V1_SCHEMA_VERSION = 'pharmasoins-practice-notes-v1';
export const PRACTICE_NOTES_SUBGRAPH_NAME = 'practice-notes';
export const PRACTICE_NOTE_EVIDENCE_TIER = 'anecdotal-peer-discussion';
export const PRACTICE_NOTE_VERIFICATION_STATUS = 'unverified-anecdote';
export const PRACTICE_NOTE_CURATION_MODE = 'human-curated anecdotal field note; not official RAMQ/OPQ authority';

export const PRACTICE_NOTE_TOPICS = Object.freeze([
  'billing-edge-case',
  'claimability-cumulation',
  'scope-of-practice',
  'clinical-triage',
  'chronic-care-pec',
  'lab-ordering',
  'documentation',
]);

export const PRACTICE_NOTE_CONSENSUS_LEVELS = Object.freeze([
  'consensus',
  'mixed',
  'debated',
  'single-report',
]);

export const PRACTICE_NOTE_CLAIMABILITY_SIGNALS = Object.freeze([
  'reported-billable',
  'reported-non-billable',
  'context-dependent',
  'clinical-scope-only',
]);

export const PRACTICE_NOTE_ALIGNMENT_LEVELS = Object.freeze([
  'aligned',
  'nuanced-verify',
  'potential-conflict',
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;
const SOCIAL_URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me|messenger\.com)(?:\/|\b)/i;
const PRIVATE_HEADER_RE = /(?:^|\n)\s*(?:from|to|sent|sender|recipient|author|user|assistant|patient[_ -]?id|chart[_ -]?(?:id|number)|dossier|courriel|email|t[eé]l[eé]phone|phone|adresse|address)\s*[:=]/im;

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validateLocalized(obj, path, errors, { minLen = 2, maxLen = 600 } = {}) {
  if (!isObj(obj)) {
    errors.push(`${path}: must be an object with fr/en keys`);
    return;
  }
  for (const lang of ['fr', 'en']) {
    if (typeof obj[lang] !== 'string' || obj[lang].trim().length < minLen || obj[lang].length > maxLen) {
      errors.push(`${path}.${lang}: must be a non-empty string (${minLen}..${maxLen} chars)`);
    }
  }
}

function validateLocalizedArray(arr, path, errors, { minItems = 0, maxItems = 10, minLen = 2, maxLen = 400 } = {}) {
  if (arr === undefined) {
    if (minItems > 0) errors.push(`${path}: required array of ${minItems}..${maxItems} localized strings`);
    return;
  }
  if (!Array.isArray(arr) || arr.length < minItems || arr.length > maxItems) {
    errors.push(`${path}: must be an array of ${minItems}..${maxItems} localized strings`);
    return;
  }
  arr.forEach((item, i) => validateLocalized(item, `${path}[${i}]`, errors, { minLen, maxLen }));
}

function validateStringArray(arr, path, errors, { minItems = 0, maxItems = 25, minLen = 2, maxLen = 120, pattern = null } = {}) {
  if (arr === undefined) {
    if (minItems > 0) errors.push(`${path}: required array of ${minItems}..${maxItems} strings`);
    return;
  }
  if (!Array.isArray(arr) || arr.length < minItems || arr.length > maxItems) {
    errors.push(`${path}: must be an array of ${minItems}..${maxItems} strings`);
    return;
  }
  arr.forEach((item, idx) => {
    const p = `${path}[${idx}]`;
    if (typeof item !== 'string' || item.trim().length < minLen || item.length > maxLen) {
      errors.push(`${p}: must be a string (${minLen}..${maxLen} chars)`);
    } else if (pattern && !pattern.test(item)) {
      errors.push(`${p}: invalid format`);
    }
  });
}

function scanStringsForPiiAndLeakage(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in practice notes`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in practice notes`);
    if (SOCIAL_URL_RE.test(value)) errors.push(`${path}: social/Facebook URL not allowed in practice notes`);
    if (PRIVATE_HEADER_RE.test(value)) errors.push(`${path}: private chat or transcript header not allowed in practice notes`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPiiAndLeakage(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPiiAndLeakage(v, `${path}.${k}`, errors);
  }
}

/**
 * Validate a clean-room pharmacist anecdotal practice-notes pack against pharmasoins-practice-notes-v1.
 */
export function validatePracticeNotesPack(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ['practice notes pack must be an object'] };

  if (doc.schemaVersion !== PRACTICE_NOTES_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${PRACTICE_NOTES_V1_SCHEMA_VERSION}`);
  }
  if (typeof doc.id !== 'string' || !SLUG_RE.test(doc.id)) {
    errors.push('id: must be a lowercase kebab-case slug');
  }
  if (doc.subGraphName !== PRACTICE_NOTES_SUBGRAPH_NAME) {
    errors.push(`subGraphName: must be "${PRACTICE_NOTES_SUBGRAPH_NAME}"`);
  }
  if (doc.jurisdiction !== 'QC') {
    errors.push('jurisdiction: must be "QC"');
  }
  if (typeof doc.effectiveDate !== 'string' || !DATE_RE.test(doc.effectiveDate)) {
    errors.push('effectiveDate: must match YYYY-MM-DD');
  }
  if (doc.evidenceTier !== PRACTICE_NOTE_EVIDENCE_TIER) {
    errors.push(`evidenceTier: must be "${PRACTICE_NOTE_EVIDENCE_TIER}"`);
  }
  if (doc.verificationStatus !== PRACTICE_NOTE_VERIFICATION_STATUS) {
    errors.push(`verificationStatus: must be "${PRACTICE_NOTE_VERIFICATION_STATUS}"`);
  }

  validateLocalized(doc.title, 'title', errors, { minLen: 2, maxLen: 200 });
  validateLocalized(doc.description, 'description', errors, { minLen: 2, maxLen: 900 });
  validateLocalized(doc.disclaimer, 'disclaimer', errors, { minLen: 10, maxLen: 1000 });
  if (isObj(doc.disclaimer)) {
    const fr = String(doc.disclaimer.fr || '');
    const en = String(doc.disclaimer.en || '');
    if (!/pharmacien/i.test(fr) || !/pharmacist/i.test(en)) {
      errors.push('disclaimer: must explicitly reference pharmacist verification in both fr and en');
    }
    if (!/911/.test(fr) || !/811/.test(fr) || !/911/.test(en) || !/811/.test(en)) {
      errors.push('disclaimer: must preserve 911 and 811 emergency/Info-Santé notices in both fr and en');
    }
    if (!/RAMQ/i.test(fr) || !/OPQ/i.test(fr) || !/RAMQ/i.test(en) || !/OPQ/i.test(en)) {
      errors.push('disclaimer: must explicitly reference RAMQ and OPQ verification in both fr and en');
    }
  }

  const prov = doc.provenance;
  if (!isObj(prov)) {
    errors.push('provenance: object required');
  } else {
    if (prov.curationMode !== PRACTICE_NOTE_CURATION_MODE) {
      errors.push(`provenance.curationMode: must be "${PRACTICE_NOTE_CURATION_MODE}"`);
    }
    if (prov.humanCurated !== true) {
      errors.push('provenance.humanCurated: must be true');
    }
    if (prov.deidentifiedConfirmed !== true) {
      errors.push('provenance.deidentifiedConfirmed: must be true');
    }
    if (prov.noVerbatimThirdPartyPosts !== true) {
      errors.push('provenance.noVerbatimThirdPartyPosts: must be true');
    }
    if (typeof prov.lastReviewedAt !== 'string' || !DATE_RE.test(prov.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt: must match YYYY-MM-DD');
    }
  }

  if (!Array.isArray(doc.notes) || doc.notes.length < 1 || doc.notes.length > 200) {
    errors.push('notes: must be an array of 1..200 practice notes');
  } else {
    const seenIds = new Set();
    doc.notes.forEach((note, idx) => {
      const p = `notes[${idx}]`;
      if (!isObj(note)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof note.id !== 'string' || !SLUG_RE.test(note.id)) {
        errors.push(`${p}.id: must be a lowercase kebab-case slug`);
      } else if (seenIds.has(note.id)) {
        errors.push(`${p}.id: duplicate note id "${note.id}"`);
      } else {
        seenIds.add(note.id);
      }
      if (!PRACTICE_NOTE_TOPICS.includes(note.topic)) {
        errors.push(`${p}.topic: invalid value`);
      }
      if (typeof note.observedDate !== 'string' || !DATE_RE.test(note.observedDate)) {
        errors.push(`${p}.observedDate: must match YYYY-MM-DD`);
      }
      if (!PRACTICE_NOTE_CONSENSUS_LEVELS.includes(note.consensusLevel)) {
        errors.push(`${p}.consensusLevel: invalid value`);
      }
      if (!PRACTICE_NOTE_CLAIMABILITY_SIGNALS.includes(note.claimabilitySignal)) {
        errors.push(`${p}.claimabilitySignal: invalid value`);
      }
      if (!PRACTICE_NOTE_ALIGNMENT_LEVELS.includes(note.officialRuleAlignment)) {
        errors.push(`${p}.officialRuleAlignment: invalid value`);
      }

      validateLocalized(note.title, `${p}.title`, errors, { minLen: 2, maxLen: 220 });
      validateLocalized(note.scenario, `${p}.scenario`, errors, { minLen: 10, maxLen: 900 });
      validateLocalized(note.practicalTakeaway, `${p}.practicalTakeaway`, errors, { minLen: 10, maxLen: 1100 });
      validateLocalized(note.officialCrossCheck, `${p}.officialCrossCheck`, errors, { minLen: 10, maxLen: 900 });

      if (note.caveats !== undefined) {
        validateLocalizedArray(note.caveats, `${p}.caveats`, errors, { minItems: 0, maxItems: 10, minLen: 2, maxLen: 400 });
      }
      if (note.intakeQuestionsToEnsure !== undefined) {
        validateLocalizedArray(note.intakeQuestionsToEnsure, `${p}.intakeQuestionsToEnsure`, errors, { minItems: 0, maxItems: 8, minLen: 4, maxLen: 260 });
      }
      if (note.documentationChecklist !== undefined) {
        validateLocalizedArray(note.documentationChecklist, `${p}.documentationChecklist`, errors, { minItems: 0, maxItems: 8, minLen: 4, maxLen: 260 });
      }
      if (note.billingRules !== undefined) {
        validateStringArray(note.billingRules, `${p}.billingRules`, errors, { minItems: 0, maxItems: 15, minLen: 2, maxLen: 60 });
      }
      for (const relField of [
        'relatedBillingActIds',
        'relatedActivityIds',
        'relatedDecisionTreeIds',
        'relatedProtocolIds',
        'relatedGuidelineIds',
      ]) {
        if (note[relField] !== undefined) {
          validateStringArray(note[relField], `${p}.${relField}`, errors, {
            minItems: 0,
            maxItems: 15,
            minLen: 2,
            maxLen: 100,
            pattern: SLUG_RE,
          });
        }
      }
      for (const tagField of ['conditions', 'medications', 'keywords']) {
        if (note[tagField] !== undefined) {
          validateStringArray(note[tagField], `${p}.${tagField}`, errors, {
            minItems: 0,
            maxItems: 25,
            minLen: 2,
            maxLen: 100,
          });
        }
      }
    });
  }

  scanStringsForPiiAndLeakage(doc, 'practiceNotesPack', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Return a skeleton practice note template for human-in-the-loop intake.
 */
export function createPracticeNoteTemplate(observedDate = new Date().toISOString().slice(0, 10)) {
  return {
    id: 'replace-with-kebab-case-slug',
    topic: 'billing-edge-case',
    observedDate,
    consensusLevel: 'consensus',
    claimabilitySignal: 'context-dependent',
    officialRuleAlignment: 'nuanced-verify',
    title: {
      fr: 'Titre concis en français (sans donnée nominative)',
      en: 'Concise English title (de-identified)',
    },
    scenario: {
      fr: 'Résumé dépersonnalisé de la situation clinique ou de facturation observée au comptoir.',
      en: 'De-identified summary of the clinical or billing scenario observed at the counter.',
    },
    practicalTakeaway: {
      fr: 'Synthèse pratique issue des échanges entre pharmaciens (ex. ordre des actes, justification, suivi).',
      en: 'Practical takeaway distilled from pharmacist peer discussions (e.g., act sequence, rationale, follow-up).',
    },
    officialCrossCheck: {
      fr: 'Recoupement avec les textes officiels RAMQ / OPQ / INESSS en vigueur.',
      en: 'Cross-check against current official RAMQ / OPQ / INESSS guidance.',
    },
    caveats: [],
    intakeQuestionsToEnsure: [],
    documentationChecklist: [],
    billingRules: [],
    relatedBillingActIds: [],
    relatedActivityIds: [],
    relatedDecisionTreeIds: [],
    relatedProtocolIds: [],
    relatedGuidelineIds: [],
    conditions: [],
    medications: [],
    keywords: [],
  };
}

const HINT_STOPWORDS = new Set([
  'les', 'des', 'une', 'pour', 'avec', 'dans', 'depuis', 'sans', 'sur', 'par', 'aux', 'est', 'sont',
  'mais', 'oui', 'non', 'que', 'qui', 'quoi', 'mon', 'mes', 'son', 'ses', 'chez', 'patient', 'patiente',
  'consultation', 'consult', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'has', 'been',
  'were', 'was', 'are', 'you', 'your', 'about', 'into', 'after', 'before', 'since', 'days', 'day', 'week',
  'weeks', 'jour', 'jours', 'semaine', 'semaines', 'quand', 'comment', 'au', 'de', 'du', 'en', 'et', 'ou',
  'le', 'la', 'un', 'il', 'elle', 'je', 'ai', 'suis', 'avez', 'vous', 'nous',
]);

const PRACTICE_NOTE_TOPIC_ALIASES = Object.freeze({
  pharyngitis: Object.freeze([
    'pharyngitis', 'pharyngite', 'mal de gorge', 'sore throat', 'gorge', 'throat', 'angine',
    'amygdalite', 'amygdal', 'centor', 'mcisaac', 'strep', 'streptocoque', 'radt',
  ]),
  uti: Object.freeze(['uti', 'urinary', 'infection urinaire', 'cystite', 'urinaire']),
  eye: Object.freeze(['conjunctivitis', 'conjonctivite', 'red eye', 'oeil rouge', 'oeil']),
  skin: Object.freeze(['skin', 'peau', 'rash', 'eruption', 'dermatite']),
  respiratory: Object.freeze(['respiratory', 'toux', 'cough', 'rhume', 'cold', 'sinusite', 'asthme']),
  gi: Object.freeze(['gi', 'diarrhea', 'diarrhee', 'reflux', 'nausee', 'estomac']),
});

const INTAKE_BILLING_LEAK_RE = /\b(?:ramq|regle\s*\d+|rule\s*\d+|factur\w*|billing|claimab\w*|adjudic\w*|honoraire|loi\s*67|bill\s*67|annexe\s*i\b)\b/i;

function foldHintText(value) {
  return String(value ?? '')
    .replace(/[đð]/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function hintTokens(text) {
  return (String(text ?? '').match(/[a-z0-9]+/g) || []).filter((t) => t.length >= 4 && !HINT_STOPWORDS.has(t));
}

function localizedHintTextList(note, field, lang, altLang) {
  const raw = Array.isArray(note?.[field]) ? note[field] : [];
  const out = [];
  for (const item of raw) {
    let text = '';
    if (typeof item === 'string') text = item;
    else if (isObj(item)) text = String(item[lang] ?? item[altLang] ?? '').trim();
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length >= 4) out.push(clean);
  }
  return out;
}

/**
 * Deterministically match human-curated practice notes for a patient motif/topic and return
 * compact, strictly non-identifying intake/documentation hints in the requested locale.
 * Pure and zero-import so it runs identically in Node.js, Cloudflare Workers, and browsers.
 */
export function matchPracticeNoteIntakeHints(
  notes,
  { motif = '', topic = '', category = '', locale = 'fr', maxNotes = 2, maxItems = 6 } = {},
) {
  const list = Array.isArray(notes) ? notes : (Array.isArray(notes?.notes) ? notes.notes : []);
  const safeMaxNotes = Math.max(0, Math.min(Number.isFinite(Number(maxNotes)) ? Math.trunc(Number(maxNotes)) : 2, 10));
  const safeMaxItems = Math.max(1, Math.min(Number.isFinite(Number(maxItems)) ? Math.trunc(Number(maxItems)) : 6, 12));
  const lang = String(locale ?? '').trim().toLowerCase().startsWith('en') ? 'en' : 'fr';
  const altLang = lang === 'en' ? 'fr' : 'en';
  if (!list.length || safeMaxNotes === 0) {
    return { matchedNoteIds: [], intakeQuestionsToEnsure: [], documentationChecklist: [] };
  }

  const topicFolded = foldHintText(topic).trim();
  const categoryFolded = foldHintText(category).trim();
  const motifFolded = foldHintText(motif).trim();
  const aliases = topicFolded && PRACTICE_NOTE_TOPIC_ALIASES[topicFolded]
    ? [...PRACTICE_NOTE_TOPIC_ALIASES[topicFolded]]
    : [];
  if (categoryFolded && categoryFolded !== 'consultation' && PRACTICE_NOTE_TOPIC_ALIASES[categoryFolded]) {
    aliases.push(...PRACTICE_NOTE_TOPIC_ALIASES[categoryFolded]);
  }
  const phraseQueries = [...new Set([motifFolded, topicFolded, ...aliases].map((p) => p.trim()).filter((p) => p.length >= 3))];
  const tokenQueries = [...new Set([
    ...hintTokens(motifFolded),
    ...aliases.flatMap((a) => hintTokens(a)),
    ...hintTokens(topicFolded),
  ])];

  const scored = [];
  for (const note of list) {
    if (!isObj(note)) continue;
    const noteTitle = foldHintText([
      typeof note.title === 'string' ? note.title : (note.title?.fr ?? ''),
      typeof note.title === 'string' ? '' : (note.title?.en ?? ''),
    ].filter(Boolean).join(' '));
    const noteId = foldHintText(note.id ?? '');
    const noteTopic = foldHintText(note.topic ?? '');
    const keywords = (Array.isArray(note.keywords) ? note.keywords : []).map(foldHintText);
    const conditions = (Array.isArray(note.conditions) ? note.conditions : []).map(foldHintText);
    const medications = (Array.isArray(note.medications) ? note.medications : []).map(foldHintText);
    const extraText = foldHintText([
      ...localizedHintTextList(note, 'intakeQuestionsToEnsure', lang, altLang),
      ...localizedHintTextList(note, 'documentationChecklist', lang, altLang),
    ].join(' '));
    const fullText = [noteId, noteTopic, noteTitle, ...keywords, ...conditions, ...medications, extraText].filter(Boolean).join(' ');

    let score = 0;
    if (topicFolded && noteTopic === topicFolded) score += 3;
    for (const phrase of phraseQueries) {
      if (phrase === topicFolded && phrase !== motifFolded && !aliases.includes(phrase)) continue;
      const hitKeyword = keywords.some((k) => k === phrase || k.includes(phrase) || (k.length >= 4 && phrase.includes(k)));
      if (hitKeyword) { score += 6; continue; }
      const hitCondition = conditions.some((c) => c === phrase || c.includes(phrase) || (c.length >= 4 && phrase.includes(c)));
      if (hitCondition) { score += 4; continue; }
      const hitMed = medications.some((m) => m === phrase || m.includes(phrase) || (m.length >= 4 && phrase.includes(m)));
      if (hitMed) { score += 4; continue; }
      if (noteTitle.includes(phrase) || noteId.includes(phrase)) { score += 3; continue; }
      if (extraText.includes(phrase)) { score += 1; continue; }
      if (fullText.includes(phrase)) score += 1;
    }
    for (const token of tokenQueries) {
      if (token.length < 4) continue;
      if (keywords.some((k) => k === token || k.split(/\s+/).includes(token))) { score += 3; continue; }
      if ([...conditions, ...medications].some((v) => v === token || v.split(/\s+/).includes(token))) { score += 2; continue; }
      if (noteTitle.split(/\s+/).includes(token) || noteId.split(/-/).includes(token)) { score += 1; continue; }
      if (fullText.split(/\s+/).includes(token)) score += 0.5;
    }
    if (score >= 4) scored.push({ note, score });
  }

  scored.sort((a, b) => b.score - a.score || String(a.note.id ?? '').localeCompare(String(b.note.id ?? '')));
  const matched = scored.slice(0, safeMaxNotes).map((entry) => entry.note);
  const matchedNoteIds = matched.map((n) => String(n.id ?? '')).filter(Boolean);

  const cleanString = (raw) => {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (text.length < 4) return '';
    if (RAMQ_PII_RE.test(text) || EMAIL_RE.test(text) || PHONE_RE.test(text) || SOCIAL_URL_RE.test(text) || PRIVATE_HEADER_RE.test(text)) return '';
    return text.length > 260 ? `${text.slice(0, 257).trimEnd()}...` : text;
  };
  const collect = (field, { rejectBillingLeak = false } = {}) => {
    const seen = new Set();
    const out = [];
    for (const note of matched) {
      for (const raw of localizedHintTextList(note, field, lang, altLang)) {
        const text = cleanString(raw);
        if (!text) continue;
        if (rejectBillingLeak && INTAKE_BILLING_LEAK_RE.test(foldHintText(text))) continue;
        const key = foldHintText(text);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
        if (out.length >= safeMaxItems) return out;
      }
    }
    return out;
  };

  return {
    matchedNoteIds,
    intakeQuestionsToEnsure: collect('intakeQuestionsToEnsure', { rejectBillingLeak: true }),
    documentationChecklist: collect('documentationChecklist'),
  };
}

/**
 * Summarize counts for reporting, tests, and audit output.
 */
export function summarizePracticeNotesPack(doc) {
  const notes = Array.isArray(doc?.notes) ? doc.notes : [];
  const byTopic = {};
  const byAlignment = {};
  for (const note of notes) {
    if (note?.topic) byTopic[note.topic] = (byTopic[note.topic] ?? 0) + 1;
    if (note?.officialRuleAlignment) byAlignment[note.officialRuleAlignment] = (byAlignment[note.officialRuleAlignment] ?? 0) + 1;
  }
  return {
    id: doc?.id ?? null,
    subGraphName: doc?.subGraphName ?? null,
    effectiveDate: doc?.effectiveDate ?? null,
    evidenceTier: doc?.evidenceTier ?? null,
    verificationStatus: doc?.verificationStatus ?? null,
    totalNotes: notes.length,
    byTopic,
    byAlignment,
  };
}
