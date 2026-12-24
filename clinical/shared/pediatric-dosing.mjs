/**
 * Zero-dependency Pharmasoins Pediatric Weight-Based Dosing, Canadian Concentrations &
 * Reconstituted Suspension BUD schema & validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 * Documentation support only — NOT an automated patient dosing calculator.
 */

export const PEDIATRIC_DOSING_V1_SCHEMA_VERSION = 'pharmasoins-pediatric-dosing-v1';

export const VALID_PEDIATRIC_CATEGORIES = Object.freeze([
  'analgesics-antipyretics',
  'antibiotics-reconstituted',
  'antivirals-antifungals',
  'respiratory-croup',
  'allergy-gi-nutrition',
]);

export const VALID_STORAGE_MODES = Object.freeze([
  'refrigerate-only',
  'room-temp-do-not-refrigerate',
  'room-temp-or-refrigerate',
  'ready-to-use-room-temp',
  'ready-to-use-refrigerate-after-opening',
  'device-inhaler-room-temp',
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
 * Accent-folding lowercase normalization for deterministic FR/EN pediatric dosing lookup.
 */
export function normalizePediatricDosingText(value) {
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
 * Strictly validates a `pharmasoins-pediatric-dosing-v1` catalog document.
 */
export function validatePediatricDosingCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Pediatric dosing catalog root must be a plain object'] };
  }
  if (doc.schemaVersion !== PEDIATRIC_DOSING_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${PEDIATRIC_DOSING_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 2 || doc.id.length > 80) {
    errors.push('id must be kebab-case (2..80 chars)');
  }
  if (doc.jurisdiction !== 'QC') errors.push('jurisdiction must be "QC"');
  if (!isValidIsoDate(doc.effectiveDate)) errors.push('effectiveDate must be YYYY-MM-DD');
  if (doc.verificationStatus !== 'community-proposed') {
    errors.push('verificationStatus must be "community-proposed"');
  }
  if (!isLocalizedPair(doc.title, 4, 240)) errors.push('title must have { fr, en }');
  if (!isLocalizedPair(doc.description, 10, 1500)) errors.push('description must have { fr, en }');
  if (!isLocalizedPair(doc.disclaimer, 20, 1500)) {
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

  if (doc.hardExclusions !== undefined) {
    if (!Array.isArray(doc.hardExclusions) || doc.hardExclusions.length > 20) {
      errors.push('hardExclusions must be an array of 0..20 entries');
    } else {
      const seenEx = new Set();
      doc.hardExclusions.forEach((ex, i) => {
        const ep = `hardExclusions[${i}]`;
        if (!isPlainObject(ex)) {
          errors.push(`${ep} must be an object`);
          return;
        }
        if (typeof ex.id !== 'string' || !KEBAB_ID_RE.test(ex.id) || ex.id.length < 2 || ex.id.length > 80) {
          errors.push(`${ep}.id must be kebab-case (2..80 chars)`);
        } else if (seenEx.has(ex.id)) {
          errors.push(`${ep}.id "${ex.id}" is duplicated`);
        } else {
          seenEx.add(ex.id);
        }
        if (!isLocalizedPair(ex.drugOrProduct, 2, 200)) errors.push(`${ep}.drugOrProduct must have { fr, en }`);
        if (!isLocalizedPair(ex.minAgeOrExclusion, 2, 240)) errors.push(`${ep}.minAgeOrExclusion must have { fr, en }`);
        if (!isLocalizedPair(ex.clinicalRisk, 4, 400)) errors.push(`${ep}.clinicalRisk must have { fr, en }`);
        if (!isLocalizedPair(ex.saferGuidance, 4, 400)) errors.push(`${ep}.saferGuidance must have { fr, en }`);
      });
    }
  }

  const seenIds = new Set();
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
      } else if (seenIds.has(r.id)) {
        errors.push(`${rp}.id "${r.id}" is duplicated`);
      } else {
        seenIds.add(r.id);
      }
      if (!VALID_PEDIATRIC_CATEGORIES.includes(r.category)) {
        errors.push(`${rp}.category must be one of: ${VALID_PEDIATRIC_CATEGORIES.join(', ')}`);
      }
      if (!isLocalizedPair(r.drugName, 2, 160)) errors.push(`${rp}.drugName must have { fr, en }`);
      if (!isLocalizedPair(r.indication, 4, 300)) errors.push(`${rp}.indication must have { fr, en }`);
      if (!Array.isArray(r.aliases) || r.aliases.length < 1 || r.aliases.length > 24 || r.aliases.some((a) => !isNonEmptyString(a, 2, 120))) {
        errors.push(`${rp}.aliases must be 1..24 non-empty strings`);
      }
      if (!Number.isInteger(r.minAgeMonths) || r.minAgeMonths < 0 || r.minAgeMonths > 216) {
        errors.push(`${rp}.minAgeMonths must be integer 0..216`);
      }
      if (!isLocalizedPair(r.weightBasedDose, 4, 500)) errors.push(`${rp}.weightBasedDose must have { fr, en }`);
      if (!isLocalizedPair(r.maxSingleDose, 2, 240)) errors.push(`${rp}.maxSingleDose must have { fr, en }`);
      if (!isLocalizedPair(r.maxDailyCap, 2, 240)) errors.push(`${rp}.maxDailyCap must have { fr, en }`);
      if (!Array.isArray(r.canadianConcentrations) || r.canadianConcentrations.length < 1 || r.canadianConcentrations.length > 10 || r.canadianConcentrations.some((c) => !isNonEmptyString(c, 2, 120))) {
        errors.push(`${rp}.canadianConcentrations must be 1..10 strings`);
      }
      if (!isPlainObject(r.reconstitutionBud)) {
        errors.push(`${rp}.reconstitutionBud object is required`);
      } else {
        if (typeof r.reconstitutionBud.isReconstituted !== 'boolean') {
          errors.push(`${rp}.reconstitutionBud.isReconstituted must be boolean`);
        }
        if (r.reconstitutionBud.budDays !== null && (!Number.isInteger(r.reconstitutionBud.budDays) || r.reconstitutionBud.budDays < 1 || r.reconstitutionBud.budDays > 365)) {
          errors.push(`${rp}.reconstitutionBud.budDays must be null or integer 1..365`);
        }
        if (!VALID_STORAGE_MODES.includes(r.reconstitutionBud.storageMode)) {
          errors.push(`${rp}.reconstitutionBud.storageMode invalid`);
        }
        if (!isLocalizedPair(r.reconstitutionBud.storageInstructions, 4, 420)) {
          errors.push(`${rp}.reconstitutionBud.storageInstructions must have { fr, en }`);
        }
      }
      if (r.concentrationSafetyWarning !== null && !isLocalizedPair(r.concentrationSafetyWarning, 4, 500)) {
        errors.push(`${rp}.concentrationSafetyWarning must be null or { fr, en }`);
      }
      if (!isLocalizedPair(r.counselingNotes, 8, 700)) errors.push(`${rp}.counselingNotes must have { fr, en }`);
      if (r.healthCanadaDivergenceNote !== undefined && r.healthCanadaDivergenceNote !== null && !isLocalizedPair(r.healthCanadaDivergenceNote, 4, 600)) {
        errors.push(`${rp}.healthCanadaDivergenceNote must be null or { fr, en } (4..600)`);
      }
      if (r.fdaSetId !== undefined && r.fdaSetId !== null && !isNonEmptyString(r.fdaSetId, 4, 80)) {
        errors.push(`${rp}.fdaSetId must be null or 4..80 char string`);
      }
      if (r.fdaEffectiveTime !== undefined && r.fdaEffectiveTime !== null && !/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(r.fdaEffectiveTime)) {
        errors.push(`${rp}.fdaEffectiveTime must be null, YYYYMMDD, or YYYY-MM-DD`);
      }
      if (r.quebecContextNote !== null && !isLocalizedPair(r.quebecContextNote, 4, 500)) {
        errors.push(`${rp}.quebecContextNote must be null or { fr, en }`);
      }
      if (r.relatedBillingActIds !== undefined && (!Array.isArray(r.relatedBillingActIds) || r.relatedBillingActIds.length > 8 || r.relatedBillingActIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id)))) {
        errors.push(`${rp}.relatedBillingActIds must be 0..8 kebab-case IDs`);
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
      if (!isValidIsoDate(r.retrievedAt)) errors.push(`${rp}.retrievedAt must be YYYY-MM-DD`);
      if (!Number.isInteger(r.ttlDays) || r.ttlDays < 1 || r.ttlDays > 730) errors.push(`${rp}.ttlDays must be 1..730`);
      validateCitationsArray(r.citations, rp, errors);
    });
  }

  scanStringsForSafety(doc, 'pediatricDosing', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarizes a validated pediatric dosing/BUD catalog for audit reports.
 */
export function summarizePediatricDosingCatalog(doc) {
  const byCategory = {};
  const byStorage = {};
  let reconstitutedCount = 0;
  let withQuote = 0;
  let maxQuoteLen = 0;
  const sourceIds = new Set();
  const licenceTags = new Set();
  for (const r of doc.rules ?? []) {
    byCategory[r.category] = (byCategory[r.category] || 0) + 1;
    const sm = r.reconstitutionBud?.storageMode || 'unknown';
    byStorage[sm] = (byStorage[sm] || 0) + 1;
    if (r.reconstitutionBud?.isReconstituted) reconstitutedCount += 1;
    if (r.sourceQuote) {
      withQuote += 1;
      maxQuoteLen = Math.max(maxQuoteLen, r.sourceQuote.length);
    }
    for (const c of r.citations ?? []) {
      if (c.sourceId) sourceIds.add(c.sourceId);
      if (c.licenceTag) licenceTags.add(c.licenceTag);
    }
  }
  return {
    id: doc.id,
    effectiveDate: doc.effectiveDate,
    verificationStatus: doc.verificationStatus,
    totalRules: (doc.rules ?? []).length,
    reconstitutedCount,
    withSourceQuote: withQuote,
    maxSourceQuoteLength: maxQuoteLen,
    byCategory,
    byStorageMode: byStorage,
    distinctSourceIds: [...sourceIds].sort(),
    distinctLicenceTags: [...licenceTags].sort(),
  };
}
