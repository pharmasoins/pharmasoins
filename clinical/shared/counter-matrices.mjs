/**
 * Zero-dependency Wave 3A retail-counter practical reference matrix schema & validator.
 * Covers 4 clean-room matrix kinds:
 *   - `do-not-crush` (oral solid alteration & enteral-tube safety)
 *   - `opened-product-bud` (non-pediatric opened/in-use BUD & stability)
 *   - `inhaler-device` (Canadian inhaler platforms, priming, flow & equivalence)
 *   - `topical-steroid-ftu` (Canadian Classes I-VII potency shifts & Long/Finlay 1991 FTU chart)
 *
 * Strictly safe for browser & Node runtimes. Never stores clinical/patient data.
 */

import { FORBIDDEN_BASE_DOMAINS } from './source-registry.mjs';

export const COUNTER_MATRIX_V1_SCHEMA_VERSION = 'pharmasoins-counter-matrix-v1';

export const VALID_MATRIX_KINDS = Object.freeze([
  'do-not-crush',
  'opened-product-bud',
  'inhaler-device',
  'topical-steroid-ftu',
]);

export const VALID_DO_NOT_CRUSH_FLAGS = Object.freeze([
  'NEVER_CRUSH_OR_OPEN',
  'OPEN_AND_SPRINKLE_ONLY_NEVER_CRUSH',
  'SPLIT_ON_SCORE_ONLY_NEVER_CRUSH',
  'HAZARDOUS_NO_CRUSH_GLOVES',
  'SL_DISSOLVE_DO_NOT_SWALLOW',
]);

export const VALID_DO_NOT_CRUSH_GROUPS = Object.freeze([
  'bioavailability-spike',
  'adhd-stimulants',
  'neuro-psych-parkinsons-epilepsy',
  'gi-ec-mucosal-irritants',
  'hazardous-teratogen-niosh',
  'cv-uro-endocrine-sl-other',
]);

export const VALID_BUD_CATEGORIES = Object.freeze([
  'insulin',
  'glp1-gip',
  'ophthalmic',
  'inhaler',
  'oral-emergency-other',
]);

export const VALID_REFRIG_AFTER_OPEN = Object.freeze([
  'true',
  'false',
  'either',
  'na',
]);

export const VALID_INHALER_TYPES = Object.freeze([
  'pmdi-spacer',
  'dpi-multi-dose',
  'dpi-capsule',
  'smi-soft-mist',
  'non-marketed-flag',
]);

export const VALID_POTENCY_CLASSES = Object.freeze([
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
]);

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EIGHT_DIGIT_RE = /^\d{8}$/;
const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;
const PERSONAL_PATH_RE = /(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyString(v, min = 1, max = 2000) {
  if (typeof v !== 'string') return false;
  const len = v.trim().length;
  return len >= min && len <= max;
}

function isLocalizedPair(v, min = 2, max = 2000) {
  return isPlainObject(v) && isNonEmptyString(v.fr, min, max) && isNonEmptyString(v.en, min, max);
}

function isValidIsoDate(v) {
  if (typeof v !== 'string' || !ISO_DATE_RE.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === v;
}

function isSafeHttpsUrl(raw) {
  if (typeof raw !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local')) return false;
  if (FORBIDDEN_BASE_DOMAINS.some((base) => host === base || host.endsWith(`.${base}`))) return false;
  return true;
}

function scanStrings(node, pathLabel, errors) {
  if (typeof node === 'string') {
    if (RAMQ_PII_RE.test(node)) errors.push(`${pathLabel}: matches RAMQ PII pattern`);
    if (EMAIL_RE.test(node)) errors.push(`${pathLabel}: contains email address (EMAIL_RE violation)`);
    if (PHONE_RE.test(node)) errors.push(`${pathLabel}: contains 10-digit phone number (PHONE_RE violation)`);
    if (PERSONAL_PATH_RE.test(node)) errors.push(`${pathLabel}: contains personal filesystem path`);
    if (/\bPharmaSoins\b/.test(node)) errors.push(`${pathLabel}: must spell "Pharmasoins" with lowercase "s"`);
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) scanStrings(node[i], `${pathLabel}[${i}]`, errors);
    return;
  }
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) scanStrings(v, `${pathLabel}.${k}`, errors);
  }
}

function validateCitations(citations, label, errors) {
  if (!Array.isArray(citations) || citations.length < 1) {
    errors.push(`${label}.citations must be a non-empty array`);
    return;
  }
  const seen = new Set();
  citations.forEach((c, idx) => {
    const cp = `${label}.citations[${idx}]`;
    if (!isPlainObject(c)) {
      errors.push(`${cp} must be an object`);
      return;
    }
    if (!isNonEmptyString(c.id, 2, 100) || seen.has(c.id)) {
      errors.push(`${cp}.id missing or duplicated`);
    } else {
      seen.add(c.id);
    }
    if (!isNonEmptyString(c.authority, 2, 180)) errors.push(`${cp}.authority missing`);
    if (!isNonEmptyString(c.title, 2, 320)) errors.push(`${cp}.title missing`);
    if (!isSafeHttpsUrl(c.url)) errors.push(`${cp}.url must be a safe non-forbidden https:// URL`);
    if (!isValidIsoDate(c.publishedDate)) errors.push(`${cp}.publishedDate must be YYYY-MM-DD`);
    if (!isNonEmptyString(c.sourceId, 2, 80)) errors.push(`${cp}.sourceId missing`);
    if (!isNonEmptyString(c.licenceTag, 2, 80)) errors.push(`${cp}.licenceTag missing`);
  });
}

function validateCommonRow(item, label, errors, { requireEmergency = true } = {}) {
  if (!isPlainObject(item)) {
    errors.push(`${label} must be an object`);
    return;
  }
  if (typeof item.id !== 'string' || !KEBAB_ID_RE.test(item.id) || item.id.length < 2 || item.id.length > 90) {
    errors.push(`${label}.id must be kebab-case (2..90 chars)`);
  }
  if (item.sourceQuote === undefined) {
    errors.push(`${label}.sourceQuote must be a string (12..240 chars) or explicit null`);
  } else if (item.sourceQuote !== null) {
    if (typeof item.sourceQuote !== 'string' || item.sourceQuote.trim().length < 12 || item.sourceQuote.trim().length > 240) {
      errors.push(`${label}.sourceQuote must be 12..240 chars when non-null`);
    }
  } else if (!isNonEmptyString(item.nullQuoteReason, 8, 400)) {
    errors.push(`${label}.nullQuoteReason required when sourceQuote is null`);
  }
  if (requireEmergency) {
    if (!isLocalizedPair(item.emergencyGuidance, 4, 500)) {
      errors.push(`${label}.emergencyGuidance must contain fr and en strings`);
    } else {
      for (const lang of ['fr', 'en']) {
        if (!item.emergencyGuidance[lang].includes('911') || !item.emergencyGuidance[lang].includes('811')) {
          errors.push(`${label}.emergencyGuidance.${lang} must preserve 911 and 811 routing`);
        }
      }
    }
  }
  if (!isValidIsoDate(item.retrievedAt)) errors.push(`${label}.retrievedAt must be YYYY-MM-DD`);
  if (!Number.isInteger(item.ttlDays) || item.ttlDays < 1 || item.ttlDays > 365) {
    errors.push(`${label}.ttlDays must be an integer 1..365`);
  }
  if (item.relatedProtocolIds !== undefined && (!Array.isArray(item.relatedProtocolIds) || item.relatedProtocolIds.some((x) => !isNonEmptyString(x, 2, 120)))) {
    errors.push(`${label}.relatedProtocolIds must be an array of non-empty strings`);
  }
  if (item.relatedGuidelineIds !== undefined && (!Array.isArray(item.relatedGuidelineIds) || item.relatedGuidelineIds.some((x) => !isNonEmptyString(x, 2, 120)))) {
    errors.push(`${label}.relatedGuidelineIds must be an array of non-empty strings`);
  }
  if (item.relatedLabIntervalCodes !== undefined && (!Array.isArray(item.relatedLabIntervalCodes) || item.relatedLabIntervalCodes.some((x) => !isNonEmptyString(x, 1, 80)))) {
    errors.push(`${label}.relatedLabIntervalCodes must be an array of non-empty strings`);
  }
  if (item.relatedBillingActIds !== undefined && (!Array.isArray(item.relatedBillingActIds) || item.relatedBillingActIds.some((x) => !isNonEmptyString(x, 2, 120)))) {
    errors.push(`${label}.relatedBillingActIds must be an array of non-empty strings`);
  }
  validateCitations(item.citations, label, errors);
}

function validateDinNpnLists(item, label, errors, { required = true } = {}) {
  const dins = Array.isArray(item.dpdDins) ? item.dpdDins : [];
  const npns = Array.isArray(item.lnhpdNpns) ? item.lnhpdNpns : [];
  if (!Array.isArray(item.dpdDins)) errors.push(`${label}.dpdDins must be an array`);
  if (!Array.isArray(item.lnhpdNpns)) errors.push(`${label}.lnhpdNpns must be an array`);
  for (const d of dins) {
    if (typeof d !== 'string' || !EIGHT_DIGIT_RE.test(d)) errors.push(`${label}.dpdDins contains invalid 8-digit DIN "${String(d)}"`);
  }
  for (const n of npns) {
    if (typeof n !== 'string' || !EIGHT_DIGIT_RE.test(n)) errors.push(`${label}.lnhpdNpns contains invalid 8-digit NPN "${String(n)}"`);
  }
  if (required && dins.length + npns.length < 1) {
    errors.push(`${label} must specify at least one live 8-digit DIN or LNHPD NPN`);
  }
}

/**
 * Validates a `pharmasoins-counter-matrix-v1` retail-counter reference matrix catalog.
 */
export function validateCounterMatrixCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Counter matrix document must be a plain object'] };
  }
  if (doc.schemaVersion !== COUNTER_MATRIX_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${COUNTER_MATRIX_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 3 || doc.id.length > 90) {
    errors.push('id must be a kebab-case string (3..90 chars)');
  }
  if (!VALID_MATRIX_KINDS.includes(doc.matrixKind)) {
    errors.push(`matrixKind must be one of: ${VALID_MATRIX_KINDS.join(', ')}`);
  }
  if (doc.jurisdiction !== 'QC') errors.push('jurisdiction must be "QC"');
  if (!isLocalizedPair(doc.title, 4, 240)) errors.push('title must have fr and en strings');
  if (!isLocalizedPair(doc.description, 10, 1200)) errors.push('description must have fr and en strings');
  if (!isLocalizedPair(doc.disclaimer, 20, 1400)) {
    errors.push('disclaimer must have fr and en strings');
  } else {
    for (const lang of ['fr', 'en']) {
      if (!doc.disclaimer[lang].includes('911') || !doc.disclaimer[lang].includes('811')) {
        errors.push(`disclaimer.${lang} must preserve 911 and 811 routing`);
      }
    }
    if (!/not human verified/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer.en must explicitly state "not human verified"');
    }
  }
  if (!isValidIsoDate(doc.effectiveDate)) errors.push('effectiveDate must be YYYY-MM-DD');
  if (doc.verificationStatus !== 'community-proposed') {
    errors.push('verificationStatus must remain "community-proposed"');
  }
  if (!isPlainObject(doc.licence) || !isNonEmptyString(doc.licence.name, 2, 200) || !isNonEmptyString(doc.licence.spdxOrTag, 2, 100)) {
    errors.push('licence must define name and spdxOrTag');
  } else if (doc.licence.url !== null && !isSafeHttpsUrl(doc.licence.url)) {
    errors.push('licence.url must be null or a safe https:// URL');
  }
  if (!isPlainObject(doc.provenance)) {
    errors.push('provenance must be an object');
  } else {
    if (doc.provenance.curationMode !== 'automatically curated; not human verified') {
      errors.push('provenance.curationMode must be "automatically curated; not human verified"');
    }
    if (doc.provenance.humanVerification !== 'unverified') {
      errors.push('provenance.humanVerification must be "unverified"');
    }
    if (!isNonEmptyString(doc.provenance.cleanRoomBasis, 10, 1500)) {
      errors.push('provenance.cleanRoomBasis missing');
    }
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt must be YYYY-MM-DD');
    }
    if (!isNonEmptyString(doc.provenance.sourceAuthority, 4, 320)) {
      errors.push('provenance.sourceAuthority missing');
    }
    if (!Array.isArray(doc.provenance.sourceUrls) || doc.provenance.sourceUrls.length < 1 || doc.provenance.sourceUrls.some((u) => !isSafeHttpsUrl(u))) {
      errors.push('provenance.sourceUrls must contain safe non-forbidden https:// URLs');
    }
  }

  const seenIds = new Set();
  const checkUnique = (id, label) => {
    if (typeof id === 'string') {
      if (seenIds.has(id)) errors.push(`${label}: duplicate id "${id}"`);
      seenIds.add(id);
    }
  };

  if (doc.matrixKind === 'do-not-crush') {
    if (!Array.isArray(doc.rules) || doc.rules.length < 1) {
      errors.push('rules must be a non-empty array for do-not-crush');
    } else {
      doc.rules.forEach((r, i) => {
        const lp = `rules[${i}]`;
        validateCommonRow(r, lp, errors);
        checkUnique(r?.id, lp);
        if (!VALID_DO_NOT_CRUSH_GROUPS.includes(r?.group)) errors.push(`${lp}.group invalid`);
        if (!VALID_DO_NOT_CRUSH_FLAGS.includes(r?.actionFlag)) errors.push(`${lp}.actionFlag invalid`);
        if (!isLocalizedPair(r?.drugName, 2, 200)) errors.push(`${lp}.drugName required`);
        if (!isLocalizedPair(r?.canadianFormulation, 4, 500)) errors.push(`${lp}.canadianFormulation required`);
        if (!isNonEmptyString(r?.dosageFormType, 2, 120)) errors.push(`${lp}.dosageFormType required`);
        if (!isLocalizedPair(r?.clinicalHazard, 8, 900)) errors.push(`${lp}.clinicalHazard required`);
        if (!isLocalizedPair(r?.enteralTubeGuidance, 4, 700)) errors.push(`${lp}.enteralTubeGuidance required`);
        if (!isLocalizedPair(r?.canadianAlternative, 4, 700)) errors.push(`${lp}.canadianAlternative required`);
        if (!Array.isArray(r?.aliases) || r.aliases.length < 1) errors.push(`${lp}.aliases must be non-empty`);
        validateDinNpnLists(r, lp, errors, { required: true });
      });
    }
  } else if (doc.matrixKind === 'opened-product-bud') {
    if (!Array.isArray(doc.rules) || doc.rules.length < 1) {
      errors.push('rules must be a non-empty array for opened-product-bud');
    } else {
      doc.rules.forEach((r, i) => {
        const lp = `rules[${i}]`;
        validateCommonRow(r, lp, errors);
        checkUnique(r?.id, lp);
        if (!VALID_BUD_CATEGORIES.includes(r?.category)) errors.push(`${lp}.category invalid`);
        if (!isLocalizedPair(r?.productName, 2, 240)) errors.push(`${lp}.productName required`);
        if (!isLocalizedPair(r?.canadianPresentation, 4, 500)) errors.push(`${lp}.canadianPresentation required`);
        if (!isLocalizedPair(r?.unopenedStorage, 3, 300)) errors.push(`${lp}.unopenedStorage required`);
        if (!isLocalizedPair(r?.openedInUseBud, 2, 320)) errors.push(`${lp}.openedInUseBud required`);
        if (!isLocalizedPair(r?.inUseTempRange, 2, 240)) errors.push(`${lp}.inUseTempRange required`);
        if (!VALID_REFRIG_AFTER_OPEN.includes(r?.refrigerateAfterOpeningAllowed)) {
          errors.push(`${lp}.refrigerateAfterOpeningAllowed must be one of: ${VALID_REFRIG_AFTER_OPEN.join(', ')}`);
        }
        if (!isLocalizedPair(r?.criticalCounterWarning, 6, 800)) errors.push(`${lp}.criticalCounterWarning required`);
        if (!Array.isArray(r?.aliases) || r.aliases.length < 1) errors.push(`${lp}.aliases must be non-empty`);
        validateDinNpnLists(r, lp, errors, { required: true });
      });
    }
  } else if (doc.matrixKind === 'inhaler-device') {
    if (!Array.isArray(doc.platforms) || doc.platforms.length < 1) {
      errors.push('platforms must be a non-empty array for inhaler-device');
    } else {
      doc.platforms.forEach((p, i) => {
        const lp = `platforms[${i}]`;
        validateCommonRow(p, lp, errors);
        checkUnique(p?.id, lp);
        if (!VALID_INHALER_TYPES.includes(p?.deviceType)) errors.push(`${lp}.deviceType invalid`);
        if (typeof p?.isMarketedInCanada !== 'boolean') errors.push(`${lp}.isMarketedInCanada must be boolean`);
        if (!isLocalizedPair(p?.platformName, 2, 200)) errors.push(`${lp}.platformName required`);
        if (!isLocalizedPair(p?.canadianBrandsSummary, 4, 500)) errors.push(`${lp}.canadianBrandsSummary required`);
        if (!isLocalizedPair(p?.primingAndShaking, 3, 600)) errors.push(`${lp}.primingAndShaking required`);
        if (!isLocalizedPair(p?.inspiratoryFlowAndTechnique, 4, 700)) errors.push(`${lp}.inspiratoryFlowAndTechnique required`);
        if (!isLocalizedPair(p?.doseCounterAndCue, 2, 500)) errors.push(`${lp}.doseCounterAndCue required`);
        if (!isLocalizedPair(p?.cleaningRinseAndKeyError, 4, 700)) errors.push(`${lp}.cleaningRinseAndKeyError required`);
        if (!isLocalizedPair(p?.equivalenceLinkNote, 4, 600)) errors.push(`${lp}.equivalenceLinkNote required`);
        if (typeof p?.icsRinseRequired !== 'boolean') errors.push(`${lp}.icsRinseRequired must be boolean`);
        if (typeof p?.neverSwallowCapsule !== 'boolean') errors.push(`${lp}.neverSwallowCapsule must be boolean`);
        if (!Array.isArray(p?.aliases) || p.aliases.length < 1) errors.push(`${lp}.aliases must be non-empty`);
        validateDinNpnLists(p, lp, errors, { required: p?.isMarketedInCanada === true });
        if (p?.isMarketedInCanada === false && Array.isArray(p?.dpdDins) && p.dpdDins.length > 0) {
          errors.push(`${lp}: non-marketed Canadian flag must have empty dpdDins`);
        }
      });
    }
  } else if (doc.matrixKind === 'topical-steroid-ftu') {
    if (!Array.isArray(doc.steroids) || doc.steroids.length < 1) {
      errors.push('steroids must be a non-empty array for topical-steroid-ftu');
    } else {
      doc.steroids.forEach((s, i) => {
        const lp = `steroids[${i}]`;
        validateCommonRow(s, lp, errors);
        checkUnique(s?.id, lp);
        if (!VALID_POTENCY_CLASSES.includes(s?.potencyClass)) errors.push(`${lp}.potencyClass must be I..VII`);
        if (!isLocalizedPair(s?.potencyLabel, 2, 120)) errors.push(`${lp}.potencyLabel required`);
        if (!isLocalizedPair(s?.moleculeAndVehicle, 4, 400)) errors.push(`${lp}.moleculeAndVehicle required`);
        if (!isLocalizedPair(s?.canadianBrandsSummary, 4, 400)) errors.push(`${lp}.canadianBrandsSummary required`);
        if (!isLocalizedPair(s?.anatomicalAndDurationCap, 6, 700)) errors.push(`${lp}.anatomicalAndDurationCap required`);
        if (typeof s?.isOtc !== 'boolean') errors.push(`${lp}.isOtc must be boolean`);
        if (s?.isOtc === true && Array.isArray(s?.relatedBillingActIds) && s.relatedBillingActIds.length > 0) {
          errors.push(`${lp}: OTC topical item must have empty relatedBillingActIds`);
        }
        if (!Array.isArray(s?.aliases) || s.aliases.length < 1) errors.push(`${lp}.aliases must be non-empty`);
        validateDinNpnLists(s, lp, errors, { required: true });
      });
    }
    if (!Array.isArray(doc.ftuRules) || doc.ftuRules.length < 1) {
      errors.push('ftuRules must be a non-empty array for topical-steroid-ftu');
    } else {
      doc.ftuRules.forEach((f, i) => {
        const lp = `ftuRules[${i}]`;
        if (!isPlainObject(f)) {
          errors.push(`${lp} must be an object`);
          return;
        }
        if (typeof f.id !== 'string' || !KEBAB_ID_RE.test(f.id)) errors.push(`${lp}.id must be kebab-case`);
        checkUnique(f.id, lp);
        if (!isLocalizedPair(f.bodyArea, 2, 160)) errors.push(`${lp}.bodyArea required`);
        for (const k of ['adultFtu', 'pediatric3to6moFtu', 'pediatric1to2yFtu', 'pediatric3to5yFtu', 'pediatric6to10yFtu']) {
          if (typeof f[k] !== 'number' || !Number.isFinite(f[k]) || f[k] <= 0 || f[k] > 30) {
            errors.push(`${lp}.${k} must be a positive number <= 30`);
          }
        }
        if (!isLocalizedPair(f.note, 4, 400)) errors.push(`${lp}.note required`);
        if (!/^\d+$/.test(String(f.primaryPmid || ''))) errors.push(`${lp}.primaryPmid must be a numeric PMID`);
        validateCitations(f.citations, lp, errors);
      });
    }
  }

  scanStrings(doc, 'counterMatrix', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarizes counts and provenance metadata for a counter matrix document.
 */
export function summarizeCounterMatrixCatalog(doc) {
  if (!isPlainObject(doc)) return { id: null, matrixKind: null, totalRows: 0 };
  const primaryRows = doc.matrixKind === 'inhaler-device'
    ? (doc.platforms ?? [])
    : doc.matrixKind === 'topical-steroid-ftu'
      ? (doc.steroids ?? [])
      : (doc.rules ?? []);
  const extraRows = doc.matrixKind === 'topical-steroid-ftu' ? (doc.ftuRules ?? []) : [];
  return {
    id: doc.id ?? null,
    matrixKind: doc.matrixKind ?? null,
    totalRows: primaryRows.length + extraRows.length,
    primaryRows: primaryRows.length,
    ftuRows: extraRows.length,
    disclosedNullQuotes: primaryRows.filter((r) => r && r.sourceQuote === null).length,
    withQuote: primaryRows.filter((r) => typeof r?.sourceQuote === 'string' && r.sourceQuote.trim().length > 0).length,
  };
}
