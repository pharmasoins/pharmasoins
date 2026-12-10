// Deterministic validator for Pharmasoins clean-room clinical evidence packs.
// Zero external imports so it runs identically in browsers and Node.js.
// Documentation support only: automatically curated material is not human verified;
// a licensed Quebec pharmacist must verify applicability against official sources.

export const CLINICAL_EVIDENCE_V1_SCHEMA_VERSION = 'pharmasoins-clinical-evidence-v1';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s<>"]+$/;
const PMID_RE = /^\d{1,12}$/;
const DOI_RE = /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/;

const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

export const EVIDENCE_SOURCE_TYPES = Object.freeze([
  'guideline-summary',
  'rct-or-review',
  'practice-bulletin',
  'deprescribing-algorithm',
  'stewardship-recommendation',
  'immunization-guidance',
  'sti-guidance',
  'regulatory-clarification',
]);

export const EVIDENCE_CLINICAL_SCOPES = Object.freeze([
  'bill-67-minor-ailment',
  'chronic-condition',
  'deprescribing',
  'vaccination',
  'sti-prevention',
  'travel-health',
  'pediatrics-bill-67',
  'regulatory-scope',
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

function isForbiddenHostUrl(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return FORBIDDEN_BASE_DOMAINS.some((base) => host === base || host.endsWith(`.${base}`));
  } catch {
    return true;
  }
}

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

function validateLocalizedArray(arr, path, errors, { minItems = 0, maxItems = 30, minLen = 2, maxLen = 600 } = {}) {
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

function validateStringArray(arr, path, errors, { minItems = 0, maxItems = 30, minLen = 2, maxLen = 120, pattern = null } = {}) {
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

function scanStringsForPii(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in clinical evidence`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in clinical evidence`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPii(v, `${path}.${k}`, errors);
  }
}

/**
 * Validate a clean-room clinical evidence pack against pharmasoins-clinical-evidence-v1.
 */
export function validateClinicalEvidencePack(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ['clinical evidence pack must be an object'] };

  if (doc.schemaVersion !== CLINICAL_EVIDENCE_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${CLINICAL_EVIDENCE_V1_SCHEMA_VERSION}`);
  }
  if (typeof doc.id !== 'string' || !SLUG_RE.test(doc.id)) {
    errors.push('id: must be a lowercase kebab-case slug');
  }
  if (doc.jurisdiction !== 'QC') {
    errors.push('jurisdiction: must be "QC"');
  }
  validateLocalized(doc.title, 'title', errors, { minLen: 2, maxLen: 200 });
  validateLocalized(doc.description, 'description', errors, { minLen: 2, maxLen: 800 });
  validateLocalized(doc.disclaimer, 'disclaimer', errors, { minLen: 10, maxLen: 900 });
  if (isObj(doc.disclaimer)) {
    if (!/pharmacien/i.test(String(doc.disclaimer.fr || '')) || !/pharmacist/i.test(String(doc.disclaimer.en || ''))) {
      errors.push('disclaimer: must explicitly reference pharmacist verification in both fr and en');
    }
    if (!/911/.test(String(doc.disclaimer.fr || '')) || !/811/.test(String(doc.disclaimer.fr || ''))
      || !/911/.test(String(doc.disclaimer.en || '')) || !/811/.test(String(doc.disclaimer.en || ''))) {
      errors.push('disclaimer: must preserve 911 and 811 emergency/Info-Santé notices in both fr and en');
    }
  }
  if (typeof doc.effectiveDate !== 'string' || !DATE_RE.test(doc.effectiveDate)) {
    errors.push('effectiveDate: must match YYYY-MM-DD');
  }
  if (!['draft-template', 'community-proposed', 'pharmacist-verified'].includes(doc.verificationStatus)) {
    errors.push('verificationStatus: invalid value');
  }

  const prov = doc.provenance;
  if (!isObj(prov)) {
    errors.push('provenance: object required');
  } else {
    if (prov.curationMode !== 'automatically curated; not human verified' && prov.curationMode !== 'pharmacist-verified') {
      errors.push('provenance.curationMode: invalid value');
    }
    if (!['unverified', 'pharmacist-verified'].includes(prov.humanVerification)) {
      errors.push('provenance.humanVerification: invalid value');
    }
    if (prov.humanVerification === 'unverified' && prov.curationMode !== 'automatically curated; not human verified') {
      errors.push('provenance.curationMode: unverified packs must use "automatically curated; not human verified"');
    }
    if (typeof prov.cleanRoomBasis !== 'string' || prov.cleanRoomBasis.trim().length < 5 || prov.cleanRoomBasis.length > 800) {
      errors.push('provenance.cleanRoomBasis: must be a 5..800 char string');
    }
    if (typeof prov.lastReviewedAt !== 'string' || !DATE_RE.test(prov.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt: must match YYYY-MM-DD');
    }
    if (typeof prov.sourceAuthority !== 'string' || prov.sourceAuthority.trim().length < 2 || prov.sourceAuthority.length > 160) {
      errors.push('provenance.sourceAuthority: must be a 2..160 char string');
    }
    validateStringArray(prov.sourceUrls, 'provenance.sourceUrls', errors, {
      minItems: 1,
      maxItems: 40,
      minLen: 10,
      maxLen: 500,
      pattern: HTTPS_URL_RE,
    });
    if (Array.isArray(prov.sourceUrls)) {
      prov.sourceUrls.forEach((u, idx) => {
        if (typeof u === 'string' && HTTPS_URL_RE.test(u) && isForbiddenHostUrl(u)) {
          errors.push(`provenance.sourceUrls[${idx}]: forbidden host "${u}"`);
        }
      });
    }
  }

  if (!Array.isArray(doc.items) || doc.items.length < 1 || doc.items.length > 80) {
    errors.push('items: must be an array of 1..80 evidence items');
  } else {
    const seenIds = new Set();
    doc.items.forEach((item, idx) => {
      const p = `items[${idx}]`;
      if (!isObj(item)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof item.id !== 'string' || !SLUG_RE.test(item.id)) {
        errors.push(`${p}.id: must be a lowercase kebab-case slug`);
      } else if (seenIds.has(item.id)) {
        errors.push(`${p}.id: duplicate item id "${item.id}"`);
      } else {
        seenIds.add(item.id);
      }
      if (typeof item.sourceId !== 'string' || !SLUG_RE.test(item.sourceId)) {
        errors.push(`${p}.sourceId: must be a lowercase kebab-case slug`);
      }
      if (!EVIDENCE_SOURCE_TYPES.includes(item.sourceType)) {
        errors.push(`${p}.sourceType: invalid value`);
      }
      if (!EVIDENCE_CLINICAL_SCOPES.includes(item.clinicalScope)) {
        errors.push(`${p}.clinicalScope: invalid value`);
      }
      validateLocalized(item.title, `${p}.title`, errors, { minLen: 2, maxLen: 260 });
      validateLocalized(item.summary, `${p}.summary`, errors, { minLen: 10, maxLen: 900 });
      validateLocalizedArray(item.clinicalTakeaways, `${p}.clinicalTakeaways`, errors, {
        minItems: 1,
        maxItems: 10,
        minLen: 5,
        maxLen: 500,
      });
      validateStringArray(item.conditions, `${p}.conditions`, errors, {
        minItems: 1,
        maxItems: 15,
        minLen: 2,
        maxLen: 80,
      });
      if (item.medications !== undefined) {
        validateStringArray(item.medications, `${p}.medications`, errors, {
          minItems: 0,
          maxItems: 25,
          minLen: 2,
          maxLen: 80,
        });
      }
      if (item.relatedProtocolIds !== undefined) {
        validateStringArray(item.relatedProtocolIds, `${p}.relatedProtocolIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (item.relatedBillingActIds !== undefined) {
        validateStringArray(item.relatedBillingActIds, `${p}.relatedBillingActIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (typeof item.publishedDate !== 'string' || !DATE_RE.test(item.publishedDate)) {
        errors.push(`${p}.publishedDate: must match YYYY-MM-DD`);
      }
      if (typeof item.retrievedAt !== 'string' || !DATE_RE.test(item.retrievedAt)) {
        errors.push(`${p}.retrievedAt: must match YYYY-MM-DD`);
      }
      if (!Number.isInteger(item.ttlDays) || item.ttlDays < 30 || item.ttlDays > 730) {
        errors.push(`${p}.ttlDays: must be an integer 30..730`);
      }
      if (typeof item.licence !== 'string' || item.licence.trim().length < 2 || item.licence.length > 120) {
        errors.push(`${p}.licence: must be a 2..120 char string`);
      }
      if (item.sourceQuote !== undefined && item.sourceQuote !== null && (typeof item.sourceQuote !== 'string' || item.sourceQuote.trim().length < 2 || item.sourceQuote.length > 240)) {
        errors.push(`${p}.sourceQuote: optional quote must be 2..240 chars or null`);
      }

      if (!Array.isArray(item.citations) || item.citations.length < 1 || item.citations.length > 8) {
        errors.push(`${p}.citations: must be an array of 1..8 citations`);
      } else {
        const citIds = new Set();
        item.citations.forEach((c, cIdx) => {
          const cp = `${p}.citations[${cIdx}]`;
          if (!isObj(c)) {
            errors.push(`${cp}: must be an object`);
            return;
          }
          if (typeof c.id !== 'string' || !ID_RE.test(c.id)) {
            errors.push(`${cp}.id: valid identifier required`);
          } else if (citIds.has(c.id)) {
            errors.push(`${cp}.id: duplicate citation id "${c.id}"`);
          } else {
            citIds.add(c.id);
          }
          if (typeof c.authority !== 'string' || c.authority.trim().length < 2 || c.authority.length > 140) {
            errors.push(`${cp}.authority: must be a 2..140 char string`);
          }
          if (typeof c.title !== 'string' || c.title.trim().length < 3 || c.title.length > 320) {
            errors.push(`${cp}.title: must be a 3..320 char string`);
          }
          if (typeof c.url !== 'string' || !HTTPS_URL_RE.test(c.url)) {
            errors.push(`${cp}.url: must be a valid https:// URL`);
          } else if (isForbiddenHostUrl(c.url)) {
            errors.push(`${cp}.url: forbidden host "${c.url}"`);
          }
          if (typeof c.publishedDate !== 'string' || !DATE_RE.test(c.publishedDate)) {
            errors.push(`${cp}.publishedDate: must match YYYY-MM-DD`);
          }
          if (c.pmid !== undefined && (typeof c.pmid !== 'string' || !PMID_RE.test(c.pmid))) {
            errors.push(`${cp}.pmid: must be numeric digits`);
          }
          if (c.doi !== undefined && (typeof c.doi !== 'string' || !DOI_RE.test(c.doi))) {
            errors.push(`${cp}.doi: invalid DOI format`);
          }
        });
      }
    });
  }

  scanStringsForPii(doc, 'clinicalEvidencePack', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarize counts for reporting, tests, and audit output.
 */
export function summarizeClinicalEvidencePack(doc) {
  const items = Array.isArray(doc?.items) ? doc.items : [];
  const byScope = {};
  const bySourceType = {};
  for (const item of items) {
    if (item?.clinicalScope) byScope[item.clinicalScope] = (byScope[item.clinicalScope] ?? 0) + 1;
    if (item?.sourceType) bySourceType[item.sourceType] = (bySourceType[item.sourceType] ?? 0) + 1;
  }
  return {
    id: doc?.id ?? null,
    effectiveDate: doc?.effectiveDate ?? null,
    verificationStatus: doc?.verificationStatus ?? null,
    totalItems: items.length,
    byScope,
    bySourceType,
  };
}
