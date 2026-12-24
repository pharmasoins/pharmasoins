// Deterministic validator for Pharmasoins Bill 67 / chronic retail drug reference catalogs.
// Zero external imports so it runs identically in browsers and Node.js.
// Documentation support only: clinical applicability and official monographs must be verified
// by a licensed Quebec pharmacist at use time.

export const DRUG_REFERENCE_V1_SCHEMA_VERSION = 'pharmasoins-drug-reference-v1';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s<>"]+$/;
const DIN_RE = /^\d{8}$/;

const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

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

function validateLocalizedArray(arr, path, errors, { minItems = 0, maxItems = 15, minLen = 2, maxLen = 400 } = {}) {
  if (arr === undefined) return;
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
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in drug reference catalog`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in drug reference catalog`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPii(v, `${path}.${k}`, errors);
  }
}

/**
 * Validate a Bill 67 / chronic drug reference catalog against pharmasoins-drug-reference-v1.
 */
export function validateDrugReferenceCatalog(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ['drug reference catalog must be an object'] };

  if (doc.schemaVersion !== DRUG_REFERENCE_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${DRUG_REFERENCE_V1_SCHEMA_VERSION}`);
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
      errors.push('provenance.curationMode: unverified drug references must use "automatically curated; not human verified"');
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

  if (!Array.isArray(doc.entries) || doc.entries.length < 1 || doc.entries.length > 120) {
    errors.push('entries: must be an array of 1..120 drug reference entries');
  } else {
    const seenIds = new Set();
    doc.entries.forEach((entry, idx) => {
      const p = `entries[${idx}]`;
      if (!isObj(entry)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof entry.id !== 'string' || !SLUG_RE.test(entry.id)) {
        errors.push(`${p}.id: must be a lowercase kebab-case slug`);
      } else if (seenIds.has(entry.id)) {
        errors.push(`${p}.id: duplicate entry id "${entry.id}"`);
      } else {
        seenIds.add(entry.id);
      }
      validateLocalized(entry.inn, `${p}.inn`, errors, { minLen: 2, maxLen: 160 });
      if (entry.aliases !== undefined) {
        validateStringArray(entry.aliases, `${p}.aliases`, errors, {
          minItems: 0,
          maxItems: 20,
          minLen: 2,
          maxLen: 80,
        });
      }
      validateLocalized(entry.therapeuticClass, `${p}.therapeuticClass`, errors, { minLen: 2, maxLen: 200 });
      validateStringArray(entry.bill67Scope, `${p}.bill67Scope`, errors, {
        minItems: 1,
        maxItems: 15,
        minLen: 2,
        maxLen: 100,
      });
      if (entry.dpdSampleDins !== undefined) {
        validateStringArray(entry.dpdSampleDins, `${p}.dpdSampleDins`, errors, {
          minItems: 0,
          maxItems: 8,
          minLen: 8,
          maxLen: 8,
          pattern: DIN_RE,
        });
      }
      if (entry.boxedWarnings !== undefined && entry.boxedWarnings !== null) {
        validateLocalized(entry.boxedWarnings, `${p}.boxedWarnings`, errors, { minLen: 2, maxLen: 600 });
      }
      if (entry.contraindications !== undefined) {
        validateLocalizedArray(entry.contraindications, `${p}.contraindications`, errors, {
          minItems: 0,
          maxItems: 8,
          minLen: 2,
          maxLen: 400,
        });
      }
      if (entry.renalHepaticDosing === undefined) {
        errors.push(`${p}.renalHepaticDosing: required localized object or explicit null`);
      } else if (entry.renalHepaticDosing !== null) {
        validateLocalized(entry.renalHepaticDosing, `${p}.renalHepaticDosing`, errors, { minLen: 2, maxLen: 600 });
      }
      if (entry.keyInteractions !== undefined) {
        validateLocalizedArray(entry.keyInteractions, `${p}.keyInteractions`, errors, {
          minItems: 0,
          maxItems: 8,
          minLen: 2,
          maxLen: 400,
        });
      }
      if (entry.pregnancyLactation === undefined) {
        errors.push(`${p}.pregnancyLactation: required localized object or explicit null`);
      } else if (entry.pregnancyLactation !== null) {
        validateLocalized(entry.pregnancyLactation, `${p}.pregnancyLactation`, errors, { minLen: 2, maxLen: 600 });
      }
      if (entry.sourceQuote !== undefined && entry.sourceQuote !== null && (typeof entry.sourceQuote !== 'string' || entry.sourceQuote.trim().length < 2 || entry.sourceQuote.length > 240)) {
        errors.push(`${p}.sourceQuote: optional quote must be 2..240 chars or null`);
      }

      if (entry.relatedProtocolIds !== undefined) {
        validateStringArray(entry.relatedProtocolIds, `${p}.relatedProtocolIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (entry.relatedBillingActIds !== undefined) {
        validateStringArray(entry.relatedBillingActIds, `${p}.relatedBillingActIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (typeof entry.retrievedAt !== 'string' || !DATE_RE.test(entry.retrievedAt)) {
        errors.push(`${p}.retrievedAt: must match YYYY-MM-DD`);
      }

      if (!Array.isArray(entry.citations) || entry.citations.length < 1 || entry.citations.length > 6) {
        errors.push(`${p}.citations: must be an array of 1..6 citations`);
      } else {
        const citIds = new Set();
        entry.citations.forEach((c, cIdx) => {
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
          if (c.sourceJurisdiction !== undefined && !['CA', 'US'].includes(c.sourceJurisdiction)) {
            errors.push(`${cp}.sourceJurisdiction: must be "CA" or "US"`);
          }
        });
      }
    });
  }

  scanStringsForPii(doc, 'drugReferenceCatalog', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarize counts for reporting, tests, and audit output.
 */
export function summarizeDrugReferenceCatalog(doc) {
  const entries = Array.isArray(doc?.entries) ? doc.entries : [];
  let withDins = 0;
  let totalDins = 0;
  let entriesWithSourceQuote = 0;
  const nullFieldCounts = { boxedWarnings: 0, renalHepaticDosing: 0, pregnancyLactation: 0 };
  for (const e of entries) {
    const dins = Array.isArray(e?.dpdSampleDins) ? e.dpdSampleDins : [];
    if (dins.length > 0) withDins += 1;
    totalDins += dins.length;
    if (typeof e?.sourceQuote === 'string' && e.sourceQuote.trim()) entriesWithSourceQuote += 1;
    if (e?.boxedWarnings === null) nullFieldCounts.boxedWarnings += 1;
    if (e?.renalHepaticDosing === null) nullFieldCounts.renalHepaticDosing += 1;
    if (e?.pregnancyLactation === null) nullFieldCounts.pregnancyLactation += 1;
  }
  return {
    id: doc?.id ?? null,
    effectiveDate: doc?.effectiveDate ?? null,
    verificationStatus: doc?.verificationStatus ?? null,
    totalEntries: entries.length,
    entriesWithDins: withDins,
    totalDins,
    entriesWithSourceQuote,
    nullFieldCounts,
  };
}
