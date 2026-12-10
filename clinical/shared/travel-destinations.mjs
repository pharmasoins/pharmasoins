// Deterministic validator for Pharmasoins country travel-health reference catalogs.
// Zero external imports so it runs identically in browsers and Node.js.
// Documentation support only: clinical applicability, current outbreak notices, and
// official MSSS PIQ / PHAC THAMA / CATMAT guidance must be verified by a pharmacist at use time.

export const TRAVEL_DESTINATIONS_V1_SCHEMA_VERSION = 'pharmasoins-travel-destinations-v1';

export const MALARIA_RISK_LEVELS = Object.freeze(['none', 'low-regional', 'moderate-high']);
export const TRAVELERS_DIARRHEA_RISK_LEVELS = Object.freeze(['low', 'moderate', 'high']);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const ISO2_RE = /^[A-Z]{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s<>"]+$/;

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
  'inspq.qc.ca',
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

function validateLocalized(obj, path, errors, { minLen = 2, maxLen = 700 } = {}) {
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

function validateLocalizedArray(arr, path, errors, { minItems = 1, maxItems = 6, minLen = 4, maxLen = 500 } = {}) {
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
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in travel destination catalog`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in travel destination catalog`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPii(v, `${path}.${k}`, errors);
  }
}

/**
 * Validate a country travel-health reference catalog against pharmasoins-travel-destinations-v1.
 */
export function validateTravelDestinationCatalog(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ['travel destination catalog must be an object'] };

  if (doc.schemaVersion !== TRAVEL_DESTINATIONS_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${TRAVEL_DESTINATIONS_V1_SCHEMA_VERSION}`);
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
      errors.push('provenance.curationMode: unverified destination catalogs must use "automatically curated; not human verified"');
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

  if (!Array.isArray(doc.destinations) || doc.destinations.length < 1 || doc.destinations.length > 120) {
    errors.push('destinations: must be an array of 1..120 country entries');
  } else {
    const seenIds = new Set();
    const seenIso2 = new Set();
    doc.destinations.forEach((dest, idx) => {
      const p = `destinations[${idx}]`;
      if (!isObj(dest)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof dest.id !== 'string' || !SLUG_RE.test(dest.id)) {
        errors.push(`${p}.id: must be a lowercase kebab-case slug`);
      } else if (seenIds.has(dest.id)) {
        errors.push(`${p}.id: duplicate destination id "${dest.id}"`);
      } else {
        seenIds.add(dest.id);
      }
      if (typeof dest.iso2 !== 'string' || !ISO2_RE.test(dest.iso2)) {
        errors.push(`${p}.iso2: must be a 2-letter uppercase ISO country code`);
      } else if (seenIso2.has(dest.iso2)) {
        errors.push(`${p}.iso2: duplicate iso2 code "${dest.iso2}"`);
      } else {
        seenIso2.add(dest.iso2);
      }
      validateLocalized(dest.name, `${p}.name`, errors, { minLen: 2, maxLen: 120 });
      if (typeof dest.region !== 'string' || dest.region.trim().length < 2 || dest.region.length > 80) {
        errors.push(`${p}.region: must be a 2..80 char string`);
      }
      if (typeof dest.popularQuebecDestination !== 'boolean') {
        errors.push(`${p}.popularQuebecDestination: must be boolean`);
      }

      validateStringArray(dest.recommendedVaccines, `${p}.recommendedVaccines`, errors, {
        minItems: 1,
        maxItems: 20,
        minLen: 2,
        maxLen: 80,
      });
      validateStringArray(dest.requiredVaccines, `${p}.requiredVaccines`, errors, {
        minItems: 0,
        maxItems: 10,
        minLen: 2,
        maxLen: 80,
      });

      if (dest.yellowFeverRequirement === undefined) {
        errors.push(`${p}.yellowFeverRequirement: required localized object or explicit null`);
      } else if (dest.yellowFeverRequirement !== null) {
        validateLocalized(dest.yellowFeverRequirement, `${p}.yellowFeverRequirement`, errors, { minLen: 4, maxLen: 700 });
      }

      if (!MALARIA_RISK_LEVELS.includes(dest.malariaRisk)) {
        errors.push(`${p}.malariaRisk: must be one of ${MALARIA_RISK_LEVELS.join(', ')}`);
      }
      if (dest.malariaProphylaxisGuidance === undefined) {
        errors.push(`${p}.malariaProphylaxisGuidance: required localized object or explicit null`);
      } else if (dest.malariaRisk === 'none' && dest.malariaProphylaxisGuidance !== null) {
        errors.push(`${p}.malariaProphylaxisGuidance: must be explicit null when malariaRisk is "none"`);
      } else if (dest.malariaRisk !== 'none' && dest.malariaProphylaxisGuidance === null) {
        errors.push(`${p}.malariaProphylaxisGuidance: required localized object when malariaRisk is "${dest.malariaRisk}"`);
      } else if (dest.malariaProphylaxisGuidance !== null) {
        validateLocalized(dest.malariaProphylaxisGuidance, `${p}.malariaProphylaxisGuidance`, errors, { minLen: 4, maxLen: 700 });
      }

      if (dest.altitudeRisk === undefined) {
        errors.push(`${p}.altitudeRisk: required localized object or explicit null`);
      } else if (dest.altitudeRisk !== null) {
        validateLocalized(dest.altitudeRisk, `${p}.altitudeRisk`, errors, { minLen: 4, maxLen: 600 });
      }

      validateStringArray(dest.vectorBorneRisks, `${p}.vectorBorneRisks`, errors, {
        minItems: 0,
        maxItems: 12,
        minLen: 2,
        maxLen: 80,
      });
      if (!TRAVELERS_DIARRHEA_RISK_LEVELS.includes(dest.travelersDiarrheaRisk)) {
        errors.push(`${p}.travelersDiarrheaRisk: must be one of ${TRAVELERS_DIARRHEA_RISK_LEVELS.join(', ')}`);
      }

      validateLocalizedArray(dest.keyClinicalNotes, `${p}.keyClinicalNotes`, errors, {
        minItems: 1,
        maxItems: 6,
        minLen: 4,
        maxLen: 500,
      });

      if (dest.relatedProtocolIds !== undefined) {
        validateStringArray(dest.relatedProtocolIds, `${p}.relatedProtocolIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (dest.relatedBillingActIds !== undefined) {
        validateStringArray(dest.relatedBillingActIds, `${p}.relatedBillingActIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (dest.sourceQuote !== undefined && dest.sourceQuote !== null && (typeof dest.sourceQuote !== 'string' || dest.sourceQuote.trim().length < 2 || dest.sourceQuote.length > 240)) {
        errors.push(`${p}.sourceQuote: optional quote must be 2..240 chars or null`);
      }
      if (typeof dest.retrievedAt !== 'string' || !DATE_RE.test(dest.retrievedAt)) {
        errors.push(`${p}.retrievedAt: must match YYYY-MM-DD`);
      }
      if (!Number.isInteger(dest.ttlDays) || dest.ttlDays < 30 || dest.ttlDays > 365) {
        errors.push(`${p}.ttlDays: must be an integer 30..365`);
      }

      if (!Array.isArray(dest.citations) || dest.citations.length < 1 || dest.citations.length > 6) {
        errors.push(`${p}.citations: must be an array of 1..6 citations`);
      } else {
        const citIds = new Set();
        dest.citations.forEach((c, cIdx) => {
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
          if (c.sourceJurisdiction !== undefined && !['CA', 'US', 'INTL'].includes(c.sourceJurisdiction)) {
            errors.push(`${cp}.sourceJurisdiction: must be "CA", "US", or "INTL"`);
          }
        });
      }
    });
  }

  scanStringsForPii(doc, 'travelDestinationCatalog', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarize counts for reporting, tests, and audit output.
 */
export function summarizeTravelDestinationCatalog(doc) {
  const destinations = Array.isArray(doc?.destinations) ? doc.destinations : [];
  const byMalariaRisk = { none: 0, 'low-regional': 0, 'moderate-high': 0 };
  let yellowFeverCount = 0;
  let altitudeRiskCount = 0;
  let popularCount = 0;
  let withSourceQuote = 0;
  for (const d of destinations) {
    if (d?.malariaRisk && Object.hasOwn(byMalariaRisk, d.malariaRisk)) {
      byMalariaRisk[d.malariaRisk] += 1;
    }
    if (d?.yellowFeverRequirement) yellowFeverCount += 1;
    if (d?.altitudeRisk) altitudeRiskCount += 1;
    if (d?.popularQuebecDestination) popularCount += 1;
    if (typeof d?.sourceQuote === 'string' && d.sourceQuote.trim()) withSourceQuote += 1;
  }
  return {
    id: doc?.id ?? null,
    effectiveDate: doc?.effectiveDate ?? null,
    verificationStatus: doc?.verificationStatus ?? null,
    totalDestinations: destinations.length,
    popularQuebecDestinations: popularCount,
    yellowFeverCount,
    altitudeRiskCount,
    byMalariaRisk,
    withSourceQuote,
  };
}
