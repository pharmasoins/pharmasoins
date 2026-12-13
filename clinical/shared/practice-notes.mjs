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
