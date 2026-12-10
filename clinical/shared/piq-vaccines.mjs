// Deterministic validator for Pharmasoins MSSS PIQ vaccine and immunoglobulin catalogs.
// Zero external imports so it runs identically in browsers and Node.js.
// Documentation support only: clinical applicability, current Quebec public funding eligibility,
// and official MSSS PIQ guidance must be verified by a pharmacist at use time.

export const PIQ_VACCINES_V1_SCHEMA_VERSION = 'pharmasoins-piq-vaccines-v1';

export const PIQ_COVERAGE_CODES = Object.freeze(['G', 'R', 'A']);

export const PIQ_VACCINE_CATEGORIES = Object.freeze([
  'routine-pediatric',
  'routine-adult',
  'seasonal-respiratory',
  'travel',
  'high-risk-occupational',
  'immunoglobulin-mab',
  'diagnostic-tst',
]);

export const PIQ_VACCINE_TYPES = Object.freeze([
  'inactivated',
  'live-attenuated',
  'mrna',
  'subunit-recombinant',
  'toxoid-conjugate',
  'polysaccharide',
  'immunoglobulin-mab',
  'diagnostic',
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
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

function validateLocalizedArray(arr, path, errors, { minItems = 1, maxItems = 10, minLen = 4, maxLen = 500 } = {}) {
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

function scanStringsForPii(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in PIQ vaccine catalog`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in PIQ vaccine catalog`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPii(v, `${path}.${k}`, errors);
  }
}

/**
 * Validate a MSSS PIQ vaccine and immunoglobulin catalog against pharmasoins-piq-vaccines-v1.
 */
export function validatePiqVaccineCatalog(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ['PIQ vaccine catalog must be an object'] };

  if (doc.schemaVersion !== PIQ_VACCINES_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${PIQ_VACCINES_V1_SCHEMA_VERSION}`);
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
      errors.push('disclaimer: must preserve 911 and 811 emergency/Info-Sante notices in both fr and en');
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
      errors.push('provenance.curationMode: unverified PIQ vaccine catalogs must use "automatically curated; not human verified"');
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

  if (!Array.isArray(doc.vaccines) || doc.vaccines.length < 1 || doc.vaccines.length > 80) {
    errors.push('vaccines: must be an array of 1..80 vaccine/immunizing entries');
  } else {
    const seenIds = new Set();
    doc.vaccines.forEach((vac, idx) => {
      const p = `vaccines[${idx}]`;
      if (!isObj(vac)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof vac.id !== 'string' || !SLUG_RE.test(vac.id)) {
        errors.push(`${p}.id: must be a lowercase kebab-case slug`);
      } else if (seenIds.has(vac.id)) {
        errors.push(`${p}.id: duplicate vaccine id "${vac.id}"`);
      } else {
        seenIds.add(vac.id);
      }
      if (typeof vac.piqCode !== 'string' || vac.piqCode.trim().length < 2 || vac.piqCode.length > 60) {
        errors.push(`${p}.piqCode: must be a 2..60 char PIQ abbreviation`);
      }
      validateLocalized(vac.name, `${p}.name`, errors, { minLen: 2, maxLen: 180 });
      if (!PIQ_VACCINE_CATEGORIES.includes(vac.category)) {
        errors.push(`${p}.category: must be one of ${PIQ_VACCINE_CATEGORIES.join(', ')}`);
      }
      if (!PIQ_VACCINE_TYPES.includes(vac.vaccineType)) {
        errors.push(`${p}.vaccineType: must be one of ${PIQ_VACCINE_TYPES.join(', ')}`);
      }
      validateStringArray(vac.commercialNames, `${p}.commercialNames`, errors, {
        minItems: 0,
        maxItems: 20,
        minLen: 2,
        maxLen: 100,
      });
      if (typeof vac.availableInCanada !== 'boolean') {
        errors.push(`${p}.availableInCanada: must be boolean`);
      }

      const codesPresent = new Set();
      if (!Array.isArray(vac.indications) || vac.indications.length < 1 || vac.indications.length > 20) {
        errors.push(`${p}.indications: must be an array of 1..20 indication objects`);
      } else {
        vac.indications.forEach((ind, iIdx) => {
          const ip = `${p}.indications[${iIdx}]`;
          if (!isObj(ind)) {
            errors.push(`${ip}: must be an object`);
            return;
          }
          if (!PIQ_COVERAGE_CODES.includes(ind.code)) {
            errors.push(`${ip}.code: must be one of G, R, A`);
          } else {
            codesPresent.add(ind.code);
          }
          validateLocalized(ind.population, `${ip}.population`, errors, { minLen: 2, maxLen: 260 });
          validateLocalized(ind.criteria, `${ip}.criteria`, errors, { minLen: 4, maxLen: 900 });
        });
      }

      const cov = vac.coverageSummary;
      if (!isObj(cov)) {
        errors.push(`${p}.coverageSummary: object required`);
      } else {
        for (const [flag, code] of [['hasFree', 'G'], ['hasRecommended', 'R'], ['hasAuthorized', 'A']]) {
          if (typeof cov[flag] !== 'boolean') {
            errors.push(`${p}.coverageSummary.${flag}: must be boolean`);
          } else if (Array.isArray(vac.indications) && vac.indications.length > 0 && cov[flag] !== codesPresent.has(code)) {
            errors.push(`${p}.coverageSummary.${flag}: boolean (${cov[flag]}) must match presence of indication code "${code}"`);
          }
        }
        validateLocalized(cov.summary, `${p}.coverageSummary.summary`, errors, { minLen: 4, maxLen: 900 });
      }

      if (!Array.isArray(vac.dosingSchedules) || vac.dosingSchedules.length < 1 || vac.dosingSchedules.length > 12) {
        errors.push(`${p}.dosingSchedules: must be an array of 1..12 schedule objects`);
      } else {
        vac.dosingSchedules.forEach((ds, dIdx) => {
          const dp = `${p}.dosingSchedules[${dIdx}]`;
          if (!isObj(ds)) {
            errors.push(`${dp}: must be an object`);
            return;
          }
          validateLocalized(ds.population, `${dp}.population`, errors, { minLen: 2, maxLen: 260 });
          if (typeof ds.doses !== 'string' || ds.doses.trim().length < 1 || ds.doses.length > 120) {
            errors.push(`${dp}.doses: must be a 1..120 char string`);
          }
          if (typeof ds.route !== 'string' || ds.route.trim().length < 1 || ds.route.length > 80) {
            errors.push(`${dp}.route: must be a 1..80 char string`);
          }
          validateLocalized(ds.schedule, `${dp}.schedule`, errors, { minLen: 4, maxLen: 900 });
          if (ds.minimumIntervals === undefined) {
            errors.push(`${dp}.minimumIntervals: required localized object or explicit null`);
          } else if (ds.minimumIntervals !== null) {
            validateLocalized(ds.minimumIntervals, `${dp}.minimumIntervals`, errors, { minLen: 4, maxLen: 600 });
          }
          if (ds.booster === undefined) {
            errors.push(`${dp}.booster: required localized object or explicit null`);
          } else if (ds.booster !== null) {
            validateLocalized(ds.booster, `${dp}.booster`, errors, { minLen: 4, maxLen: 600 });
          }
        });
      }

      validateLocalizedArray(vac.contraindications, `${p}.contraindications`, errors, {
        minItems: 1,
        maxItems: 8,
        minLen: 4,
        maxLen: 500,
      });
      validateLocalizedArray(vac.precautions, `${p}.precautions`, errors, {
        minItems: 1,
        maxItems: 10,
        minLen: 4,
        maxLen: 500,
      });

      if (vac.interchangeability === undefined) {
        errors.push(`${p}.interchangeability: required localized object or explicit null`);
      } else if (vac.interchangeability !== null) {
        validateLocalized(vac.interchangeability, `${p}.interchangeability`, errors, { minLen: 4, maxLen: 800 });
      }
      if (vac.pregnancyLactation === undefined) {
        errors.push(`${p}.pregnancyLactation: required localized object or explicit null`);
      } else if (vac.pregnancyLactation !== null) {
        validateLocalized(vac.pregnancyLactation, `${p}.pregnancyLactation`, errors, { minLen: 4, maxLen: 800 });
      }

      if (vac.relatedProtocolIds !== undefined) {
        validateStringArray(vac.relatedProtocolIds, `${p}.relatedProtocolIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }
      if (vac.relatedBillingActIds !== undefined) {
        validateStringArray(vac.relatedBillingActIds, `${p}.relatedBillingActIds`, errors, {
          minItems: 0,
          maxItems: 15,
          minLen: 2,
          maxLen: 100,
          pattern: SLUG_RE,
        });
      }

      if (vac.piqUpdatedDate === undefined) {
        errors.push(`${p}.piqUpdatedDate: required YYYY-MM-DD string or explicit null`);
      } else if (vac.piqUpdatedDate !== null && (typeof vac.piqUpdatedDate !== 'string' || !DATE_RE.test(vac.piqUpdatedDate))) {
        errors.push(`${p}.piqUpdatedDate: must match YYYY-MM-DD or be explicit null`);
      }
      if (vac.sourceQuote !== undefined && vac.sourceQuote !== null && (typeof vac.sourceQuote !== 'string' || vac.sourceQuote.trim().length < 2 || vac.sourceQuote.length > 240)) {
        errors.push(`${p}.sourceQuote: optional quote must be 2..240 chars or null`);
      }
      if (typeof vac.retrievedAt !== 'string' || !DATE_RE.test(vac.retrievedAt)) {
        errors.push(`${p}.retrievedAt: must match YYYY-MM-DD`);
      }
      if (!Number.isInteger(vac.ttlDays) || vac.ttlDays < 30 || vac.ttlDays > 365) {
        errors.push(`${p}.ttlDays: must be an integer 30..365`);
      }

      if (!Array.isArray(vac.citations) || vac.citations.length < 1 || vac.citations.length > 6) {
        errors.push(`${p}.citations: must be an array of 1..6 citations`);
      } else {
        const citIds = new Set();
        vac.citations.forEach((c, cIdx) => {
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

  scanStringsForPii(doc, 'piqVaccineCatalog', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarize counts for reporting, tests, and audit output.
 */
export function summarizePiqVaccineCatalog(doc) {
  const vaccines = Array.isArray(doc?.vaccines) ? doc.vaccines : [];
  const byCategory = {};
  const byCoverageCode = { G: 0, R: 0, A: 0 };
  let totalIndications = 0;
  let totalSchedules = 0;
  let withSourceQuote = 0;
  let availableInCanada = 0;
  for (const v of vaccines) {
    if (v?.category) byCategory[v.category] = (byCategory[v.category] || 0) + 1;
    if (v?.availableInCanada) availableInCanada += 1;
    if (typeof v?.sourceQuote === 'string' && v.sourceQuote.trim()) withSourceQuote += 1;
    if (v?.coverageSummary?.hasFree) byCoverageCode.G += 1;
    if (v?.coverageSummary?.hasRecommended) byCoverageCode.R += 1;
    if (v?.coverageSummary?.hasAuthorized) byCoverageCode.A += 1;
    totalIndications += Array.isArray(v?.indications) ? v.indications.length : 0;
    totalSchedules += Array.isArray(v?.dosingSchedules) ? v.dosingSchedules.length : 0;
  }
  return {
    totalVaccines: vaccines.length,
    availableInCanada,
    byCategory,
    byCoverageCode,
    totalIndications,
    totalSchedules,
    withSourceQuote,
  };
}
