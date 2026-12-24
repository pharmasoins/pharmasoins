/**
 * Zero-dependency Pharmasoins High-Risk Retail Drug Interactions schema & validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 * Documentation support only: clinical applicability must be verified by a licensed
 * Quebec pharmacist at use time.
 */

export const DRUG_INTERACTIONS_V1_SCHEMA_VERSION = 'pharmasoins-drug-interactions-v1';

export const VALID_INTERACTION_CLUSTERS = Object.freeze([
  'anticoagulants-antiplatelets',
  'paxlovid-nirmatrelvir-ritonavir',
  'raasi-triple-whammy-hyperkalemia',
  'narrow-therapeutic-index',
  'serotonergic-and-qt',
  'cyp-retail-pairs',
  'absorption-chelation',
  'nhp-food-cannabis',
]);

export const VALID_INTERACTION_TYPES = Object.freeze([
  'drug-drug',
  'drug-food',
  'drug-nhp',
  'drug-cannabis',
]);

export const VALID_INTERACTION_SEVERITIES = Object.freeze([
  'contraindicated',
  'major',
  'moderate',
]);

export const VALID_EVIDENCE_LEVELS = Object.freeze([
  'established',
  'probable',
  'suspected',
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
 * Accent-folding lowercase normalization for deterministic FR/EN interaction lookup.
 */
export function normalizeDrugInteractionText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scanStringsForSafety(node, pathLabel, errors) {
  if (typeof node === 'string') {
    if (RAMQ_PII_RE.test(node)) {
      errors.push(`${pathLabel} contains a string matching RAMQ identifier pattern`);
    }
    if (EMAIL_RE.test(node)) {
      errors.push(`${pathLabel} contains an email address`);
    }
    if (PHONE_RE.test(node)) {
      errors.push(`${pathLabel} contains a phone number pattern`);
    }
    if (FORBIDDEN_MENTION_RE.test(node)) {
      errors.push(`${pathLabel} references a forbidden domain`);
    }
    if (CAPITAL_S_BRAND_RE.test(node)) {
      errors.push(`${pathLabel} must spell "Pharmasoins" with a lowercase "s"`);
    }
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
  const seenCitIds = new Set();
  citations.forEach((cit, cIdx) => {
    const cp = `${pathLabel}.citations[${cIdx}]`;
    if (!isPlainObject(cit)) {
      errors.push(`${cp} must be an object`);
      return;
    }
    if (!isNonEmptyString(cit.id, 1, 80)) {
      errors.push(`${cp}.id required`);
    } else if (seenCitIds.has(cit.id)) {
      errors.push(`${cp}.id "${cit.id}" is duplicated`);
    } else {
      seenCitIds.add(cit.id);
    }
    if (!isNonEmptyString(cit.authority, 2, 160)) errors.push(`${cp}.authority required`);
    if (!isNonEmptyString(cit.title, 3, 320)) errors.push(`${cp}.title required`);
    if (isForbiddenHostOrUrl(cit.url)) {
      errors.push(`${cp}.url ("${String(cit.url)}") must be valid non-forbidden https:// URL`);
    }
    if (!isValidIsoDate(cit.publishedDate)) {
      errors.push(`${cp}.publishedDate must be a valid YYYY-MM-DD date`);
    }
    if (!['CA', 'US', 'INTL'].includes(cit.sourceJurisdiction)) {
      errors.push(`${cp}.sourceJurisdiction must be "CA", "US", or "INTL"`);
    }
    if (typeof cit.sourceId !== 'string' || !KEBAB_ID_RE.test(cit.sourceId) || cit.sourceId.length < 2 || cit.sourceId.length > 80) {
      errors.push(`${cp}.sourceId must be a kebab-case registry sourceId`);
    }
    if (!isNonEmptyString(cit.licenceTag, 2, 80)) {
      errors.push(`${cp}.licenceTag is required`);
    }
  });
}

/**
 * Strictly validates a `pharmasoins-drug-interactions-v1` catalog document.
 */
export function validateDrugInteractionCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Drug interaction catalog root must be a plain object'] };
  }

  if (doc.schemaVersion !== DRUG_INTERACTIONS_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${DRUG_INTERACTIONS_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 2 || doc.id.length > 80) {
    errors.push('id must be a kebab-case string (2..80 chars)');
  }
  if (doc.jurisdiction !== 'QC') {
    errors.push('jurisdiction must be "QC"');
  }
  if (!isValidIsoDate(doc.effectiveDate)) {
    errors.push('effectiveDate must be a valid YYYY-MM-DD date');
  }
  if (doc.verificationStatus !== 'community-proposed') {
    errors.push('verificationStatus must be "community-proposed"');
  }

  if (!isLocalizedPair(doc.title, 2, 240)) {
    errors.push('title must have bilingual { fr, en } strings');
  }
  if (!isLocalizedPair(doc.description, 10, 1500)) {
    errors.push('description must have bilingual { fr, en } strings');
  }
  if (!isLocalizedPair(doc.disclaimer, 20, 1500)) {
    errors.push('disclaimer must have bilingual { fr, en } strings');
  } else {
    if (!/\b911\b/.test(doc.disclaimer.fr) || !/\b811\b/.test(doc.disclaimer.fr)) {
      errors.push('disclaimer.fr must reference both 911 and 811');
    }
    if (!/\b911\b/.test(doc.disclaimer.en) || !/\b811\b/.test(doc.disclaimer.en)) {
      errors.push('disclaimer.en must reference both 911 and 811');
    }
    if (!/pharmacien/i.test(doc.disclaimer.fr) || !/pharmacist/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer must explicitly reference pharmacist verification in both fr and en');
    }
  }

  if (!isPlainObject(doc.licence)) {
    errors.push('licence object is required');
  } else {
    if (!isNonEmptyString(doc.licence.name, 2, 180)) {
      errors.push('licence.name must be a non-empty string');
    }
    if (!isNonEmptyString(doc.licence.spdxOrTag, 2, 80)) {
      errors.push('licence.spdxOrTag must be a non-empty string');
    }
    if (doc.licence.url !== null && isForbiddenHostOrUrl(doc.licence.url)) {
      errors.push('licence.url must be null or a valid non-forbidden https:// URL');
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
    if (!isNonEmptyString(doc.provenance.cleanRoomBasis, 10, 1500)) {
      errors.push('provenance.cleanRoomBasis must be a non-empty string (10..1500 chars)');
    }
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt must be a valid YYYY-MM-DD date');
    }
    if (!isNonEmptyString(doc.provenance.sourceAuthority, 2, 300)) {
      errors.push('provenance.sourceAuthority must be a non-empty string');
    }
    if (!Array.isArray(doc.provenance.sourceUrls) || doc.provenance.sourceUrls.length < 1 || doc.provenance.sourceUrls.length > 60) {
      errors.push('provenance.sourceUrls must be an array of 1..60 https:// URLs');
    } else {
      doc.provenance.sourceUrls.forEach((u, idx) => {
        if (isForbiddenHostOrUrl(u)) {
          errors.push(`provenance.sourceUrls[${idx}] ("${String(u)}") must be valid non-forbidden https:// URL`);
        }
      });
    }
  }

  if (!Array.isArray(doc.interactions) || doc.interactions.length < 1 || doc.interactions.length > 200) {
    errors.push('interactions must be an array of 1..200 interaction pairs');
  } else {
    const seenIds = new Set();
    doc.interactions.forEach((pair, idx) => {
      const pp = `interactions[${idx}]`;
      if (!isPlainObject(pair)) {
        errors.push(`${pp} must be an object`);
        return;
      }
      if (typeof pair.id !== 'string' || !KEBAB_ID_RE.test(pair.id) || pair.id.length < 3 || pair.id.length > 100) {
        errors.push(`${pp}.id must be a kebab-case string (3..100 chars)`);
      } else if (seenIds.has(pair.id)) {
        errors.push(`${pp}.id "${pair.id}" is duplicated`);
      } else {
        seenIds.add(pair.id);
      }

      if (!VALID_INTERACTION_CLUSTERS.includes(pair.cluster)) {
        errors.push(`${pp}.cluster must be one of: ${VALID_INTERACTION_CLUSTERS.join(', ')}`);
      }
      if (!VALID_INTERACTION_TYPES.includes(pair.interactionType)) {
        errors.push(`${pp}.interactionType must be one of: ${VALID_INTERACTION_TYPES.join(', ')}`);
      }
      if (!VALID_INTERACTION_SEVERITIES.includes(pair.severity)) {
        errors.push(`${pp}.severity must be one of: ${VALID_INTERACTION_SEVERITIES.join(', ')}`);
      }
      if (!VALID_EVIDENCE_LEVELS.includes(pair.evidenceLevel)) {
        errors.push(`${pp}.evidenceLevel must be one of: ${VALID_EVIDENCE_LEVELS.join(', ')}`);
      }

      if (!isLocalizedPair(pair.objectDrug, 2, 160)) {
        errors.push(`${pp}.objectDrug must have bilingual { fr, en } strings`);
      }
      if (!isLocalizedPair(pair.objectClass, 2, 160)) {
        errors.push(`${pp}.objectClass must have bilingual { fr, en } strings`);
      }
      if (!isLocalizedPair(pair.precipitantDrug, 2, 160)) {
        errors.push(`${pp}.precipitantDrug must have bilingual { fr, en } strings`);
      }
      if (!isLocalizedPair(pair.precipitantClass, 2, 160)) {
        errors.push(`${pp}.precipitantClass must have bilingual { fr, en } strings`);
      }

      if (!Array.isArray(pair.objectAliases) || pair.objectAliases.length < 1 || pair.objectAliases.length > 24 || pair.objectAliases.some((a) => !isNonEmptyString(a, 2, 100))) {
        errors.push(`${pp}.objectAliases must be 1..24 non-empty strings (2..100 chars)`);
      }
      if (!Array.isArray(pair.precipitantAliases) || pair.precipitantAliases.length < 1 || pair.precipitantAliases.length > 24 || pair.precipitantAliases.some((a) => !isNonEmptyString(a, 2, 100))) {
        errors.push(`${pp}.precipitantAliases must be 1..24 non-empty strings (2..100 chars)`);
      }

      if (!isLocalizedPair(pair.mechanism, 5, 800)) {
        errors.push(`${pp}.mechanism must have bilingual { fr, en } strings`);
      }
      if (!isLocalizedPair(pair.clinicalEffect, 5, 800)) {
        errors.push(`${pp}.clinicalEffect must have bilingual { fr, en } strings`);
      }
      if (!isLocalizedPair(pair.managementGuidance, 5, 900)) {
        errors.push(`${pp}.managementGuidance must have bilingual { fr, en } strings`);
      }
      if (pair.monitoringParameters !== null && !isLocalizedPair(pair.monitoringParameters, 3, 600)) {
        errors.push(`${pp}.monitoringParameters must be null or bilingual { fr, en } strings`);
      }
      if (pair.quebecContextNote !== null && !isLocalizedPair(pair.quebecContextNote, 5, 600)) {
        errors.push(`${pp}.quebecContextNote must be null or bilingual { fr, en } strings`);
      }

      if (pair.sourceQuote !== null) {
        if (typeof pair.sourceQuote !== 'string' || pair.sourceQuote.trim().length < 12 || pair.sourceQuote.length > 240) {
          errors.push(`${pp}.sourceQuote must be null or a string between 12 and 240 chars`);
        }
      }

      if (pair.relatedProtocolIds !== undefined) {
        if (!Array.isArray(pair.relatedProtocolIds) || pair.relatedProtocolIds.length > 12 || pair.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
          errors.push(`${pp}.relatedProtocolIds must be 0..12 kebab-case strings`);
        }
      }
      if (pair.relatedLabIntervalCodes !== undefined) {
        if (!Array.isArray(pair.relatedLabIntervalCodes) || pair.relatedLabIntervalCodes.length > 12 || pair.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
          errors.push(`${pp}.relatedLabIntervalCodes must be 0..12 snake_case analyteCode strings`);
        }
      }

      if (!isValidIsoDate(pair.retrievedAt)) {
        errors.push(`${pp}.retrievedAt must be a valid YYYY-MM-DD date`);
      }
      if (!Number.isInteger(pair.ttlDays) || pair.ttlDays < 1 || pair.ttlDays > 730) {
        errors.push(`${pp}.ttlDays must be an integer between 1 and 730`);
      }

      validateCitationsArray(pair.citations, pp, errors);
    });
  }

  scanStringsForSafety(doc, 'drugInteractions', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Summarize counts and provenance metadata for reporting, audits, and tests.
 */
export function summarizeDrugInteractionCatalog(doc) {
  const interactions = Array.isArray(doc?.interactions) ? doc.interactions : [];
  const byCluster = {};
  const bySeverity = {};
  const byType = {};
  const sourceIds = new Set();
  const licenceTags = new Set();
  let withSourceQuote = 0;
  let maxSourceQuoteLength = 0;

  for (const pair of interactions) {
    if (pair?.cluster) byCluster[pair.cluster] = (byCluster[pair.cluster] || 0) + 1;
    if (pair?.severity) bySeverity[pair.severity] = (bySeverity[pair.severity] || 0) + 1;
    if (pair?.interactionType) byType[pair.interactionType] = (byType[pair.interactionType] || 0) + 1;
    if (typeof pair?.sourceQuote === 'string' && pair.sourceQuote.trim()) {
      withSourceQuote += 1;
      if (pair.sourceQuote.length > maxSourceQuoteLength) maxSourceQuoteLength = pair.sourceQuote.length;
    }
    for (const cit of pair?.citations ?? []) {
      if (cit?.sourceId) sourceIds.add(cit.sourceId);
      if (cit?.licenceTag) licenceTags.add(cit.licenceTag);
    }
  }

  return {
    id: doc?.id ?? null,
    effectiveDate: doc?.effectiveDate ?? null,
    verificationStatus: doc?.verificationStatus ?? null,
    totalInteractions: interactions.length,
    withSourceQuote,
    maxSourceQuoteLength,
    byCluster,
    bySeverity,
    byType,
    distinctSourceIds: [...sourceIds].sort(),
    distinctLicenceTags: [...licenceTags].sort(),
  };
}
