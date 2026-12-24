/**
 * Zero-dependency Pharmasoins Lactation & Pregnancy/Teratogenicity Safety schema & validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 * Documentation support only: clinical applicability must be verified by a licensed
 * Quebec pharmacist at use time.
 */

export const LACTATION_PREGNANCY_V1_SCHEMA_VERSION = 'pharmasoins-lactation-pregnancy-v1';

export const VALID_LACTATION_CATEGORIES = Object.freeze([
  'analgesics-antiinflammatories',
  'antibiotics-antifungals',
  'antihistamines-respiratory',
  'psychotropics-antiepileptics',
  'cardiovascular-anticoagulants',
  'endocrine-gi',
  'antivirals',
  'topicals-retinoids',
  'contraceptives-reproductive',
  'galactagogues-other',
  'vaccines-immunizations',
]);

export const VALID_LACTATION_COMPATIBILITIES = Object.freeze([
  'preferred',
  'compatible',
  'caution-monitor',
  'avoid-or-contraindicated',
]);

export const VALID_LACTATION_RISK_TIERS = Object.freeze([
  'compatible-preferred',
  'compatible-monitor',
  'caution-alternative-preferred',
  'avoid-milk-supply',
  'contraindicated',
]);

export const VALID_MILK_SUPPLY_CATEGORIES = Object.freeze([
  'none',
  'may-decrease',
  'may-increase-off-label-risk',
  'unknown',
]);

export const VALID_PREGNANCY_RISKS = Object.freeze([
  'preferred-or-compatible',
  'caution-trimester-specific',
  'avoid-unless-essential',
  'contraindicated-teratogen',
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
const NBK_ID_RE = /^NBK\d{4,10}$/;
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
 * Accent-folding lowercase normalization for deterministic FR/EN lactation/pregnancy lookup.
 */
export function normalizeLactationPregnancyText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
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
 * Strictly validates a `pharmasoins-lactation-pregnancy-v1` catalog document.
 */
export function validateLactationPregnancyCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Lactation/pregnancy catalog root must be a plain object'] };
  }
  if (doc.schemaVersion !== LACTATION_PREGNANCY_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${LACTATION_PREGNANCY_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 2 || doc.id.length > 80) {
    errors.push('id must be a kebab-case string (2..80 chars)');
  }
  if (doc.jurisdiction !== 'QC') errors.push('jurisdiction must be "QC"');
  if (!isValidIsoDate(doc.effectiveDate)) errors.push('effectiveDate must be a valid YYYY-MM-DD date');
  if (doc.verificationStatus !== 'community-proposed') {
    errors.push('verificationStatus must be "community-proposed"');
  }
  if (!isLocalizedPair(doc.title, 4, 240)) errors.push('title must have bilingual { fr, en } strings');
  if (!isLocalizedPair(doc.description, 10, 1500)) errors.push('description must have bilingual { fr, en } strings');
  if (!isLocalizedPair(doc.disclaimer, 20, 1500)) {
    errors.push('disclaimer must have bilingual { fr, en } strings');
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
    if (!isNonEmptyString(doc.provenance.cleanRoomBasis, 10, 2000)) {
      errors.push('provenance.cleanRoomBasis required');
    }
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

  const seenIds = new Set();
  if (!Array.isArray(doc.profiles) || doc.profiles.length < 1 || doc.profiles.length > 200) {
    errors.push('profiles must be an array of 1..200 entries');
  } else {
    doc.profiles.forEach((p, idx) => {
      const pp = `profiles[${idx}]`;
      if (!isPlainObject(p)) {
        errors.push(`${pp} must be an object`);
        return;
      }
      if (typeof p.id !== 'string' || !KEBAB_ID_RE.test(p.id) || p.id.length < 2 || p.id.length > 90) {
        errors.push(`${pp}.id must be kebab-case (2..90 chars)`);
      } else if (seenIds.has(p.id)) {
        errors.push(`${pp}.id "${p.id}" is duplicated`);
      } else {
        seenIds.add(p.id);
      }
      if (!VALID_LACTATION_CATEGORIES.includes(p.category)) {
        errors.push(`${pp}.category must be one of: ${VALID_LACTATION_CATEGORIES.join(', ')}`);
      }
      if (!isLocalizedPair(p.drugName, 2, 160)) errors.push(`${pp}.drugName must have { fr, en }`);
      if (!isLocalizedPair(p.drugClass, 2, 160)) errors.push(`${pp}.drugClass must have { fr, en }`);
      if (!Array.isArray(p.aliases) || p.aliases.length < 1 || p.aliases.length > 24 || p.aliases.some((a) => !isNonEmptyString(a, 2, 120))) {
        errors.push(`${pp}.aliases must be 1..24 non-empty strings`);
      }
      if (!VALID_LACTATION_COMPATIBILITIES.includes(p.lactationCompatibility)) {
        errors.push(`${pp}.lactationCompatibility invalid`);
      }
      if (!VALID_LACTATION_RISK_TIERS.includes(p.lactationRiskTier)) {
        errors.push(`${pp}.lactationRiskTier must be one of: ${VALID_LACTATION_RISK_TIERS.join(', ')}`);
      }
      if (p.relativeInfantDosePercent !== null && !isNonEmptyString(p.relativeInfantDosePercent, 1, 80)) {
        errors.push(`${pp}.relativeInfantDosePercent must be null or 1..80 char string`);
      }
      if (!VALID_MILK_SUPPLY_CATEGORIES.includes(p.milkSupplyCategory)) {
        errors.push(`${pp}.milkSupplyCategory must be one of: ${VALID_MILK_SUPPLY_CATEGORIES.join(', ')}`);
      }
      if (!VALID_PREGNANCY_RISKS.includes(p.pregnancyRiskCategory)) {
        errors.push(`${pp}.pregnancyRiskCategory invalid`);
      }
      if (typeof p.teratogenicityFlag !== 'boolean') errors.push(`${pp}.teratogenicityFlag must be boolean`);
      if (!isLocalizedPair(p.lactationSummary, 10, 900)) errors.push(`${pp}.lactationSummary must have { fr, en } (10..900)`);
      if (!isLocalizedPair(p.pregnancySummary, 10, 900)) errors.push(`${pp}.pregnancySummary must have { fr, en } (10..900)`);
      if (p.infantMonitoring !== null && !isLocalizedPair(p.infantMonitoring, 4, 500)) {
        errors.push(`${pp}.infantMonitoring must be null or { fr, en }`);
      }
      if (p.milkSupplyEffect !== null && !isLocalizedPair(p.milkSupplyEffect, 4, 400)) {
        errors.push(`${pp}.milkSupplyEffect must be null or { fr, en }`);
      }
      if ((p.lactationCompatibility === 'avoid-or-contraindicated' || p.pregnancyRiskCategory === 'contraindicated-teratogen') && p.saferAlternative === null) {
        errors.push(`${pp}.saferAlternative must be non-null for avoid-or-contraindicated lactation or contraindicated-teratogen pregnancy entries`);
      }
      if (p.saferAlternative !== null && !isLocalizedPair(p.saferAlternative, 3, 400)) {
        errors.push(`${pp}.saferAlternative must be null or { fr, en }`);
      }
      if (p.healthCanadaDivergenceNote !== undefined && p.healthCanadaDivergenceNote !== null && !isLocalizedPair(p.healthCanadaDivergenceNote, 4, 600)) {
        errors.push(`${pp}.healthCanadaDivergenceNote must be null or { fr, en } (4..600)`);
      }
      if (p.fdaSetId !== undefined && p.fdaSetId !== null && !isNonEmptyString(p.fdaSetId, 4, 80)) {
        errors.push(`${pp}.fdaSetId must be null or 4..80 char string`);
      }
      if (p.fdaEffectiveTime !== undefined && p.fdaEffectiveTime !== null && !/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(p.fdaEffectiveTime)) {
        errors.push(`${pp}.fdaEffectiveTime must be null, YYYYMMDD, or YYYY-MM-DD`);
      }
      if (p.quebecContextNote !== null && !isLocalizedPair(p.quebecContextNote, 4, 500)) {
        errors.push(`${pp}.quebecContextNote must be null or { fr, en }`);
      }
      if (p.relatedBillingActIds !== undefined && (!Array.isArray(p.relatedBillingActIds) || p.relatedBillingActIds.length > 8 || p.relatedBillingActIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id)))) {
        errors.push(`${pp}.relatedBillingActIds must be 0..8 kebab-case IDs`);
      }
      if (p.lactmedNbkId !== null && (typeof p.lactmedNbkId !== 'string' || !NBK_ID_RE.test(p.lactmedNbkId))) {
        errors.push(`${pp}.lactmedNbkId must be null or NBK######`);
      }
      if (p.lactmedNbkUrl !== null && isForbiddenHostOrUrl(p.lactmedNbkUrl)) {
        errors.push(`${pp}.lactmedNbkUrl must be null or valid https:// URL`);
      }
      if (p.lactmedRevisionDate !== null && !isValidIsoDate(p.lactmedRevisionDate)) {
        errors.push(`${pp}.lactmedRevisionDate must be null or YYYY-MM-DD`);
      }
      if (p.sourceQuote !== null && (!isNonEmptyString(p.sourceQuote, 12, 240))) {
        errors.push(`${pp}.sourceQuote must be null or 12..240 chars`);
      }
      if (!Array.isArray(p.relatedProtocolIds) || p.relatedProtocolIds.length > 12 || p.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${pp}.relatedProtocolIds must be 0..12 kebab-case IDs`);
      }
      if (!Array.isArray(p.relatedLabIntervalCodes) || p.relatedLabIntervalCodes.length > 12 || p.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
        errors.push(`${pp}.relatedLabIntervalCodes must be 0..12 snake_case codes`);
      }
      if (!isValidIsoDate(p.retrievedAt)) errors.push(`${pp}.retrievedAt must be YYYY-MM-DD`);
      if (!Number.isInteger(p.ttlDays) || p.ttlDays < 1 || p.ttlDays > 730) errors.push(`${pp}.ttlDays must be 1..730`);
      validateCitationsArray(p.citations, pp, errors);
    });
  }

  scanStringsForSafety(doc, 'lactationPregnancy', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarizes a validated lactation/pregnancy safety catalog for audit reports.
 */
export function summarizeLactationPregnancyCatalog(doc) {
  const byCategory = {};
  const byLactation = {};
  const byPregnancy = {};
  let withLactmed = 0;
  let teratogens = 0;
  let withQuote = 0;
  let maxQuoteLen = 0;
  const sourceIds = new Set();
  const licenceTags = new Set();
  for (const p of doc.profiles ?? []) {
    byCategory[p.category] = (byCategory[p.category] || 0) + 1;
    byLactation[p.lactationCompatibility] = (byLactation[p.lactationCompatibility] || 0) + 1;
    byPregnancy[p.pregnancyRiskCategory] = (byPregnancy[p.pregnancyRiskCategory] || 0) + 1;
    if (p.lactmedNbkId) withLactmed += 1;
    if (p.teratogenicityFlag) teratogens += 1;
    if (p.sourceQuote) {
      withQuote += 1;
      maxQuoteLen = Math.max(maxQuoteLen, p.sourceQuote.length);
    }
    for (const c of p.citations ?? []) {
      if (c.sourceId) sourceIds.add(c.sourceId);
      if (c.licenceTag) licenceTags.add(c.licenceTag);
    }
  }
  return {
    id: doc.id,
    effectiveDate: doc.effectiveDate,
    verificationStatus: doc.verificationStatus,
    totalProfiles: (doc.profiles ?? []).length,
    withLactmedNbk: withLactmed,
    teratogenicityFlagged: teratogens,
    withSourceQuote: withQuote,
    maxSourceQuoteLength: maxQuoteLen,
    byCategory,
    byLactationCompatibility: byLactation,
    byPregnancyRisk: byPregnancy,
    distinctSourceIds: [...sourceIds].sort(),
    distinctLicenceTags: [...licenceTags].sort(),
  };
}
