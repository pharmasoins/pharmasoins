/**
 * Zero-dependency Pharmasoins Renal (eGFR / Cockcroft-Gault CrCl) & Hepatic (Child-Pugh A/B/C)
 * Dosing Thresholds and SADMANS Sick-Day Management schema & validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 * Documentation and reference support only — NOT an automated patient-specific dosing calculator.
 */

export const RENAL_HEPATIC_DOSING_V1_SCHEMA_VERSION = 'pharmasoins-renal-hepatic-dosing-v1';

export const VALID_RENAL_HEPATIC_CATEGORIES = Object.freeze([
  'anticoagulants-doacs',
  'diabetes-cardiorenal',
  'anti-infectives-antivirals',
  'neuro-pain-opioids',
  'gout-rheumatology',
  'cardiovascular-statins',
  'gi-psychiatry',
  'analgesics-nsaids',
]);

export const VALID_ORGAN_DOMAINS = Object.freeze([
  'renal',
  'hepatic',
  'both',
]);

export const VALID_RENAL_METRICS = Object.freeze([
  'cockcroft-gault-crcl',
  'egfr',
  'both-crcl-egfr',
  'none-primary-hepatic',
]);

export const VALID_SADMANS_LETTERS = Object.freeze([
  'S-sulfonylurea',
  'A-acei',
  'D-diuretic',
  'M-metformin',
  'A-arb',
  'N-nsaid',
  'S-sglt2i',
]);

export const FORBIDDEN_BASE_DOMAINS = Object.freeze([
  'reclamacie.com',
  'appsq.org',
  'abcpq.ca',
  'vigilance.ca',
  'rxvigilance.com',
  'cps.pharmacists.ca',
  'e-therapeutics.ca',
  'uptodate.com',
  'mdbriefcase.com',
  'journaldesfemmes.fr',
  'passeportsante.net',
  'eatingwell.com',
  'hygieacademie.com',
  'soscuisine.com',
  'sacsleaf.ca',
  'aqpp.qc.ca',
]);

const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;
const CAPQ_PUBLIC_HOTLINE_RE = /\b1-800-463-5060\b/g;
const FORBIDDEN_MENTION_RE = new RegExp(
  `(?<![a-z0-9-])(?:${FORBIDDEN_BASE_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|')})(?![a-z0-9-])`,
  'i',
);
const CAPITAL_S_BRAND_RE = /\bPharmaSoins\b/;

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ANALYTE_CODE_RE = /^[a-z0-9_]+$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const AVOID_CI_RE = /\b(?:avoid|contraindicat|not recommended|évider|évit|contre-indiqu|non recommand)/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value, minLen = 1, maxLen = 2000) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen;
}

function isLocalizedPair(value, minLen = 2, maxLen = 1500) {
  return (
    isPlainObject(value)
    && isNonEmptyString(value.fr, minLen, maxLen)
    && isNonEmptyString(value.en, minLen, maxLen)
  );
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function isForbiddenHostOrUrl(urlString) {
  if (typeof urlString !== 'string' || !urlString.trim()) return true;
  let parsed;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return true;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || /^\d+(?:\.\d+){3}$/.test(hostname)) {
    return true;
  }
  return FORBIDDEN_BASE_DOMAINS.some((base) => hostname === base || hostname.endsWith(`.${base}`));
}

/**
 * Accent-folding lowercase normalization for deterministic FR/EN renal/hepatic dosing lookup.
 */
export function normalizeRenalHepaticText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9:/]+/g, ' ')
    .trim();
}

function scanStringsForSafety(node, pathLabel, errors) {
  if (typeof node === 'string') {
    if (RAMQ_PII_RE.test(node)) errors.push(`${pathLabel} contains a string matching RAMQ identifier pattern`);
    if (EMAIL_RE.test(node)) errors.push(`${pathLabel} contains an email address`);
    const scrubbedPhone = node.replace(CAPQ_PUBLIC_HOTLINE_RE, '');
    if (PHONE_RE.test(scrubbedPhone)) errors.push(`${pathLabel} contains a phone number pattern`);
    if (FORBIDDEN_MENTION_RE.test(node)) errors.push(`${pathLabel} references a forbidden domain`);
    if (CAPITAL_S_BRAND_RE.test(node)) errors.push(`${pathLabel} must spell "Pharmasoins" with a lowercase "s"`);
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      scanStringsForSafety(node[i], `${pathLabel}[${i}]`, errors);
    }
    return;
  }
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      scanStringsForSafety(v, `${pathLabel}.${k}`, errors);
    }
  }
}

function validateCitationsArray(citations, pathLabel, errors) {
  if (!Array.isArray(citations) || citations.length < 1 || citations.length > 6) {
    errors.push(`${pathLabel}.citations must be an array of 1..6 citations`);
    return;
  }
  citations.forEach((cit, idx) => {
    const cp = `${pathLabel}.citations[${idx}]`;
    if (!isPlainObject(cit)) {
      errors.push(`${cp} must be an object`);
      return;
    }
    if (!isNonEmptyString(cit.id, 1, 80)) errors.push(`${cp}.id required`);
    if (!isNonEmptyString(cit.authority, 2, 160)) errors.push(`${cp}.authority required`);
    if (!isNonEmptyString(cit.title, 2, 260)) errors.push(`${cp}.title required`);
    if (isForbiddenHostOrUrl(cit.url)) errors.push(`${cp}.url ("${String(cit.url)}") must be a valid non-forbidden https:// URL`);
    if (!isValidIsoDate(cit.publishedDate)) errors.push(`${cp}.publishedDate must be YYYY-MM-DD`);
    if (!isNonEmptyString(cit.sourceId, 2, 80)) errors.push(`${cp}.sourceId required`);
    if (!isNonEmptyString(cit.licenceTag, 2, 80)) errors.push(`${cp}.licenceTag required`);
  });
}

/**
 * Strictly validates a `pharmasoins-renal-hepatic-dosing-v1` catalog document.
 */
export function validateRenalHepaticDosingCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Renal/hepatic dosing catalog root must be a plain object'] };
  }
  if (doc.schemaVersion !== RENAL_HEPATIC_DOSING_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${RENAL_HEPATIC_DOSING_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 2 || doc.id.length > 80) {
    errors.push('id must be kebab-case (2..80 chars)');
  }
  if (doc.jurisdiction !== 'QC') errors.push('jurisdiction must be "QC"');
  if (!isValidIsoDate(doc.effectiveDate)) errors.push('effectiveDate must be YYYY-MM-DD');
  if (doc.verificationStatus !== 'community-proposed') {
    errors.push('verificationStatus must be "community-proposed"');
  }
  if (!isLocalizedPair(doc.title, 4, 260)) errors.push('title must have { fr, en }');
  if (!isLocalizedPair(doc.description, 10, 1500)) errors.push('description must have { fr, en }');
  if (!isLocalizedPair(doc.disclaimer, 30, 1600)) {
    errors.push('disclaimer must have { fr, en }');
  } else {
    if (!/\b911\b/.test(doc.disclaimer.fr) || !/\b811\b/.test(doc.disclaimer.fr)) {
      errors.push('disclaimer.fr must reference both 911 and 811');
    }
    if (!/\b911\b/.test(doc.disclaimer.en) || !/\b811\b/.test(doc.disclaimer.en)) {
      errors.push('disclaimer.en must reference both 911 and 811');
    }
    if (!/not human verified/i.test(doc.disclaimer.en) || !/non .*valid/i.test(doc.disclaimer.fr)) {
      errors.push('disclaimer must state content is not human verified in both fr and en');
    }
    if (!/not an automated/i.test(doc.disclaimer.en) || !/non .*calculat/i.test(doc.disclaimer.fr)) {
      errors.push('disclaimer must explicitly state NOT an automated dosing calculator in both fr and en');
    }
  }
  if (!isPlainObject(doc.licence)) {
    errors.push('licence object is required');
  } else {
    if (!isNonEmptyString(doc.licence.name, 2, 240)) errors.push('licence.name required');
    if (!isNonEmptyString(doc.licence.spdxOrTag, 2, 80)) errors.push('licence.spdxOrTag required');
    if (doc.licence.url !== null && isForbiddenHostOrUrl(doc.licence.url)) {
      errors.push('licence.url must be null or valid non-forbidden https:// URL');
    }
  }
  if (!isPlainObject(doc.provenance)) {
    errors.push('provenance object is required');
  } else {
    if (doc.provenance.curationMode !== 'automatically curated; not human verified') {
      errors.push('provenance.curationMode must be "automatically curated; not human verified"');
    }
    if (doc.provenance.humanVerification !== 'unverified') {
      errors.push('provenance.humanVerification must be "unverified"');
    }
    if (!isNonEmptyString(doc.provenance.cleanRoomBasis, 10, 2000)) errors.push('provenance.cleanRoomBasis required');
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) errors.push('provenance.lastReviewedAt must be YYYY-MM-DD');
    if (!isNonEmptyString(doc.provenance.sourceAuthority, 2, 300)) errors.push('provenance.sourceAuthority required');
    if (!Array.isArray(doc.provenance.sourceUrls) || doc.provenance.sourceUrls.length < 1 || doc.provenance.sourceUrls.length > 20) {
      errors.push('provenance.sourceUrls must contain 1..20 valid https:// URLs');
    } else {
      doc.provenance.sourceUrls.forEach((u, i) => {
        if (isForbiddenHostOrUrl(u)) errors.push(`provenance.sourceUrls[${i}] invalid or forbidden URL`);
      });
    }
  }

  const seenRuleIds = new Set();
  if (!Array.isArray(doc.rules) || doc.rules.length < 1 || doc.rules.length > 150) {
    errors.push('rules must be an array of 1..150 entries');
  } else {
    doc.rules.forEach((r, idx) => {
      const rp = `rules[${idx}]`;
      if (!isPlainObject(r)) {
        errors.push(`${rp} must be an object`);
        return;
      }
      if (typeof r.id !== 'string' || !KEBAB_ID_RE.test(r.id) || r.id.length < 2 || r.id.length > 90) {
        errors.push(`${rp}.id must be kebab-case (2..90 chars)`);
      } else if (seenRuleIds.has(r.id)) {
        errors.push(`${rp}.id "${r.id}" is duplicated`);
      } else {
        seenRuleIds.add(r.id);
      }
      if (!VALID_RENAL_HEPATIC_CATEGORIES.includes(r.category)) {
        errors.push(`${rp}.category invalid`);
      }
      if (!VALID_ORGAN_DOMAINS.includes(r.organDomain)) {
        errors.push(`${rp}.organDomain invalid`);
      }
      if (!VALID_RENAL_METRICS.includes(r.renalMetric)) {
        errors.push(`${rp}.renalMetric invalid`);
      }
      if (!isLocalizedPair(r.drugName, 2, 160)) errors.push(`${rp}.drugName must have { fr, en }`);
      if (!isLocalizedPair(r.drugClass, 2, 160)) errors.push(`${rp}.drugClass must have { fr, en }`);
      if (!Array.isArray(r.aliases) || r.aliases.length < 1 || r.aliases.length > 24 || r.aliases.some((a) => !isNonEmptyString(a, 2, 120))) {
        errors.push(`${rp}.aliases must be 1..24 non-empty strings`);
      }
      if (r.sadmansLetter !== null && !VALID_SADMANS_LETTERS.includes(r.sadmansLetter)) {
        errors.push(`${rp}.sadmansLetter must be null or one of: ${VALID_SADMANS_LETTERS.join(', ')}`);
      }
      if (!isLocalizedPair(r.renalContraindicationCutoff, 2, 300)) {
        errors.push(`${rp}.renalContraindicationCutoff must have { fr, en }`);
      }
      if (!Array.isArray(r.renalDosingTiers) || r.renalDosingTiers.length < 1 || r.renalDosingTiers.length > 8) {
        errors.push(`${rp}.renalDosingTiers must be an array of 1..8 entries`);
      } else {
        r.renalDosingTiers.forEach((tier, ti) => {
          if (!isPlainObject(tier) || !isNonEmptyString(tier.band, 2, 120) || !isLocalizedPair(tier.guidance, 2, 420)) {
            errors.push(`${rp}.renalDosingTiers[${ti}] must have band and { fr, en } guidance`);
          }
        });
      }
      if (!isLocalizedPair(r.hepaticChildPughGuidance, 4, 650)) {
        errors.push(`${rp}.hepaticChildPughGuidance must have { fr, en }`);
      }
      if (!isLocalizedPair(r.dialysisNote, 4, 500)) {
        errors.push(`${rp}.dialysisNote must have { fr, en }`);
      }
      const needsAlt = AVOID_CI_RE.test(r.renalContraindicationCutoff?.en || '') || AVOID_CI_RE.test(r.hepaticChildPughGuidance?.en || '');
      if (needsAlt && r.saferAlternative === null) {
        errors.push(`${rp}.saferAlternative required when renal/hepatic avoid or contraindication applies`);
      }
      if (r.saferAlternative !== null && !isLocalizedPair(r.saferAlternative, 3, 450)) {
        errors.push(`${rp}.saferAlternative must be null or { fr, en }`);
      }
      if (r.neverAbruptlyStopWarning !== undefined && r.neverAbruptlyStopWarning !== null && !isLocalizedPair(r.neverAbruptlyStopWarning, 4, 420)) {
        errors.push(`${rp}.neverAbruptlyStopWarning must be null or { fr, en }`);
      }
      if (r.healthCanadaDivergenceNote !== undefined && r.healthCanadaDivergenceNote !== null && !isLocalizedPair(r.healthCanadaDivergenceNote, 4, 650)) {
        errors.push(`${rp}.healthCanadaDivergenceNote must be null or { fr, en }`);
      }
      if (r.quebecContextNote !== null && !isLocalizedPair(r.quebecContextNote, 4, 500)) {
        errors.push(`${rp}.quebecContextNote must be null or { fr, en }`);
      }
      if (!isLocalizedPair(r.emergencyGuidance, 8, 500)) {
        errors.push(`${rp}.emergencyGuidance must have { fr, en }`);
      } else {
        if (!/\b911\b/.test(r.emergencyGuidance.fr) || !/\b811\b/.test(r.emergencyGuidance.fr)) {
          errors.push(`${rp}.emergencyGuidance.fr must include 911 and 811`);
        }
        if (!/\b911\b/.test(r.emergencyGuidance.en) || !/\b811\b/.test(r.emergencyGuidance.en)) {
          errors.push(`${rp}.emergencyGuidance.en must include 911 and 811`);
        }
      }
      if (r.fdaSetId !== undefined && r.fdaSetId !== null && !isNonEmptyString(r.fdaSetId, 4, 80)) {
        errors.push(`${rp}.fdaSetId must be null or 4..80 char string`);
      }
      if (r.fdaEffectiveTime !== undefined && r.fdaEffectiveTime !== null && !/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(r.fdaEffectiveTime)) {
        errors.push(`${rp}.fdaEffectiveTime must be null, YYYYMMDD, or YYYY-MM-DD`);
      }
      if (r.sourceQuote !== null && !isNonEmptyString(r.sourceQuote, 12, 240)) {
        errors.push(`${rp}.sourceQuote must be null or 12..240 chars`);
      }
      if (!Array.isArray(r.relatedProtocolIds) || r.relatedProtocolIds.length > 12 || r.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${rp}.relatedProtocolIds must be 0..12 kebab-case IDs`);
      }
      if (!Array.isArray(r.relatedLabIntervalCodes) || r.relatedLabIntervalCodes.length > 12 || r.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
        errors.push(`${rp}.relatedLabIntervalCodes must be 0..12 snake_case codes`);
      }
      if (r.relatedBillingActIds !== undefined && (!Array.isArray(r.relatedBillingActIds) || r.relatedBillingActIds.length > 8 || r.relatedBillingActIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id)))) {
        errors.push(`${rp}.relatedBillingActIds must be 0..8 kebab-case IDs`);
      }
      if (!isValidIsoDate(r.retrievedAt)) errors.push(`${rp}.retrievedAt must be YYYY-MM-DD`);
      if (!Number.isInteger(r.ttlDays) || r.ttlDays < 1 || r.ttlDays > 730) errors.push(`${rp}.ttlDays must be 1..730`);
      validateCitationsArray(r.citations, rp, errors);
    });
  }

  const seenSdIds = new Set();
  const seenLetters = new Set();
  if (!Array.isArray(doc.sickDayRules) || doc.sickDayRules.length !== 7) {
    errors.push('sickDayRules must be an array of all 7 SADMANS classes');
  } else {
    doc.sickDayRules.forEach((sd, idx) => {
      const sp = `sickDayRules[${idx}]`;
      if (!isPlainObject(sd)) {
        errors.push(`${sp} must be an object`);
        return;
      }
      if (typeof sd.id !== 'string' || !KEBAB_ID_RE.test(sd.id) || sd.id.length < 2 || sd.id.length > 90) {
        errors.push(`${sp}.id must be kebab-case`);
      } else if (seenSdIds.has(sd.id)) {
        errors.push(`${sp}.id "${sd.id}" is duplicated`);
      } else {
        seenSdIds.add(sd.id);
      }
      if (!VALID_SADMANS_LETTERS.includes(sd.sadmansLetter)) {
        errors.push(`${sp}.sadmansLetter invalid`);
      } else {
        seenLetters.add(sd.sadmansLetter);
      }
      if (!isLocalizedPair(sd.drugClassLabel, 2, 160)) errors.push(`${sp}.drugClassLabel must have { fr, en }`);
      if (!Array.isArray(sd.exemplarDrugs) || sd.exemplarDrugs.length < 1 || sd.exemplarDrugs.length > 12 || sd.exemplarDrugs.some((d) => !isNonEmptyString(d, 2, 80))) {
        errors.push(`${sp}.exemplarDrugs must be 1..12 strings`);
      }
      if (!Array.isArray(sd.aliases) || sd.aliases.length < 1 || sd.aliases.length > 24 || sd.aliases.some((a) => !isNonEmptyString(a, 2, 120))) {
        errors.push(`${sp}.aliases must be 1..24 strings`);
      }
      if (!isLocalizedPair(sd.holdTriggers, 6, 600)) errors.push(`${sp}.holdTriggers must have { fr, en }`);
      if (!isLocalizedPair(sd.restartGuidance, 6, 600)) errors.push(`${sp}.restartGuidance must have { fr, en }`);
      if (!isLocalizedPair(sd.specialWarnings, 6, 700)) errors.push(`${sp}.specialWarnings must have { fr, en }`);
      if (sd.euglycemicDkaWarning !== null && !isLocalizedPair(sd.euglycemicDkaWarning, 6, 500)) {
        errors.push(`${sp}.euglycemicDkaWarning must be null or { fr, en }`);
      }
      if (!isLocalizedPair(sd.emergencyGuidance, 8, 500)) {
        errors.push(`${sp}.emergencyGuidance must have { fr, en }`);
      } else {
        if (!/\b911\b/.test(sd.emergencyGuidance.fr) || !/\b811\b/.test(sd.emergencyGuidance.fr)) {
          errors.push(`${sp}.emergencyGuidance.fr must include 911 and 811`);
        }
        if (!/\b911\b/.test(sd.emergencyGuidance.en) || !/\b811\b/.test(sd.emergencyGuidance.en)) {
          errors.push(`${sp}.emergencyGuidance.en must include 911 and 811`);
        }
      }
      if (sd.fdaSetId !== undefined && sd.fdaSetId !== null && !isNonEmptyString(sd.fdaSetId, 4, 80)) {
        errors.push(`${sp}.fdaSetId must be null or 4..80 char string`);
      }
      if (sd.fdaEffectiveTime !== undefined && sd.fdaEffectiveTime !== null && !/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(sd.fdaEffectiveTime)) {
        errors.push(`${sp}.fdaEffectiveTime must be null, YYYYMMDD, or YYYY-MM-DD`);
      }
      if (sd.sourceQuote !== null && !isNonEmptyString(sd.sourceQuote, 12, 240)) {
        errors.push(`${sp}.sourceQuote must be null or 12..240 chars`);
      }
      if (!Array.isArray(sd.relatedProtocolIds) || sd.relatedProtocolIds.length > 12 || sd.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${sp}.relatedProtocolIds must be 0..12 kebab-case IDs`);
      }
      if (!Array.isArray(sd.relatedLabIntervalCodes) || sd.relatedLabIntervalCodes.length > 12 || sd.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
        errors.push(`${sp}.relatedLabIntervalCodes must be 0..12 snake_case codes`);
      }
      if (sd.relatedBillingActIds !== undefined && (!Array.isArray(sd.relatedBillingActIds) || sd.relatedBillingActIds.length > 8 || sd.relatedBillingActIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id)))) {
        errors.push(`${sp}.relatedBillingActIds must be 0..8 kebab-case IDs`);
      }
      if (!isValidIsoDate(sd.retrievedAt)) errors.push(`${sp}.retrievedAt must be YYYY-MM-DD`);
      if (!Number.isInteger(sd.ttlDays) || sd.ttlDays < 1 || sd.ttlDays > 730) errors.push(`${sp}.ttlDays must be 1..730`);
      validateCitationsArray(sd.citations, sp, errors);
    });
    for (const letter of VALID_SADMANS_LETTERS) {
      if (!seenLetters.has(letter)) errors.push(`sickDayRules missing required SADMANS class "${letter}"`);
    }
  }

  scanStringsForSafety(doc, 'renalHepaticDosing', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarizes a validated renal/hepatic dosing + SADMANS catalog for audit reports.
 */
export function summarizeRenalHepaticDosingCatalog(doc) {
  const byCategory = {};
  const byMetric = {};
  const byOrgan = {};
  let withQuote = 0;
  let maxQuoteLen = 0;
  const sourceIds = new Set();
  const licenceTags = new Set();
  const allItems = [...(doc.rules ?? []), ...(doc.sickDayRules ?? [])];
  for (const r of doc.rules ?? []) {
    byCategory[r.category] = (byCategory[r.category] || 0) + 1;
    byMetric[r.renalMetric] = (byMetric[r.renalMetric] || 0) + 1;
    byOrgan[r.organDomain] = (byOrgan[r.organDomain] || 0) + 1;
  }
  for (const item of allItems) {
    if (item.sourceQuote) {
      withQuote += 1;
      maxQuoteLen = Math.max(maxQuoteLen, item.sourceQuote.length);
    }
    for (const c of item.citations ?? []) {
      if (c.sourceId) sourceIds.add(c.sourceId);
      if (c.licenceTag) licenceTags.add(c.licenceTag);
    }
  }
  return {
    id: doc.id,
    effectiveDate: doc.effectiveDate,
    verificationStatus: doc.verificationStatus,
    totalRules: (doc.rules ?? []).length,
    totalSickDayRules: (doc.sickDayRules ?? []).length,
    withSourceQuote: withQuote,
    maxSourceQuoteLength: maxQuoteLen,
    byCategory,
    byRenalMetric: byMetric,
    byOrganDomain: byOrgan,
    distinctSourceIds: [...sourceIds].sort(),
    distinctLicenceTags: [...licenceTags].sort(),
  };
}
