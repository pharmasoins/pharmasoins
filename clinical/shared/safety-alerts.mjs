/**
 * Zero-dependency Health Canada Pharmacy Recalls & Safety Alerts validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Never stores patient PHI or consumer contacts.
 */

export const SAFETY_ALERTS_V1_SCHEMA_VERSION = 'pharmasoins-safety-alerts-v1';

export const VALID_ALERT_CATEGORIES = Object.freeze([
  'drug',
  'biologic-vaccine',
  'natural-health-product',
  'medical-device',
  'health-product',
]);

export const VALID_RECALL_CLASSES = Object.freeze([
  'Type I',
  'Type II',
  'Type III',
  'Advisory',
  'Unknown',
]);

export const VALID_ALERT_STATUSES = Object.freeze([
  'active',
  'archived',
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
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/;
const FORBIDDEN_MENTION_RE = new RegExp(
  `(?<![a-z0-9-])(?:${FORBIDDEN_BASE_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|')})(?![a-z0-9-])`,
  'i',
);

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NID_RE = /^\d{1,12}$/;
const DIN_RE = /^\d{8}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OGL_URL = 'https://open.canada.ca/en/open-government-licence-canada';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value, minLen = 1, maxLen = 2000) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen;
}

function isLocalizedPair(value, minLen = 1, maxLen = 1500) {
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

function isStrictRecallUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (FORBIDDEN_BASE_DOMAINS.some((base) => hostname === base || hostname.endsWith(`.${base}`))) {
    return false;
  }
  return hostname === 'recalls-rappels.canada.ca';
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

/**
 * Validates a `pharmasoins-safety-alerts-v1` Health Canada OGL-Canada v2.0 catalog document.
 */
export function validateSafetyAlertCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Safety alert catalog root must be a plain object'] };
  }

  if (doc.schemaVersion !== SAFETY_ALERTS_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${SAFETY_ALERTS_V1_SCHEMA_VERSION}"`);
  }
  if (typeof doc.id !== 'string' || !KEBAB_ID_RE.test(doc.id) || doc.id.length < 2 || doc.id.length > 80) {
    errors.push('id must be a kebab-case string (2..80 chars)');
  }
  if (doc.jurisdiction !== 'CA' && doc.jurisdiction !== 'QC') {
    errors.push('jurisdiction must be "CA" or "QC"');
  }
  if (!isValidIsoDate(doc.effectiveDate)) {
    errors.push('effectiveDate must be a valid YYYY-MM-DD date');
  }
  if (!isValidIsoDate(doc.retrievedAt)) {
    errors.push('retrievedAt must be a valid YYYY-MM-DD date');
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
    if (!/recalls-rappels\.canada\.ca/i.test(doc.disclaimer.fr) || !/recalls-rappels\.canada\.ca/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer must direct verification against recalls-rappels.canada.ca in fr and en');
    }
  }

  if (!isPlainObject(doc.licence)) {
    errors.push('licence object is required');
  } else {
    if (!isNonEmptyString(doc.licence.name, 2, 160)) {
      errors.push('licence.name must be a non-empty string');
    }
    if (doc.licence.spdxOrTag !== 'OGL-Canada-2.0') {
      errors.push('licence.spdxOrTag must be "OGL-Canada-2.0"');
    }
    if (doc.licence.url !== OGL_URL) {
      errors.push(`licence.url must be "${OGL_URL}"`);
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
    if (doc.provenance.sourceId !== 'health-canada-recalls-opendata') {
      errors.push('provenance.sourceId must be "health-canada-recalls-opendata"');
    }
    if (!isStrictRecallUrl(doc.provenance.sourceUrl)) {
      errors.push('provenance.sourceUrl must be a valid https://recalls-rappels.canada.ca/... URL');
    }
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt must be a valid YYYY-MM-DD date');
    }
  }

  if (!Array.isArray(doc.alerts) || doc.alerts.length < 1 || doc.alerts.length > 500) {
    errors.push('alerts must be an array with 1 to 500 entries');
  } else {
    const seenIds = new Set();
    const seenNids = new Set();

    doc.alerts.forEach((alert, idx) => {
      const p = `alerts[${idx}]`;
      if (!isPlainObject(alert)) {
        errors.push(`${p} must be an object`);
        return;
      }

      if (typeof alert.id !== 'string' || !KEBAB_ID_RE.test(alert.id) || alert.id.length < 2 || alert.id.length > 120) {
        errors.push(`${p}.id must be a kebab-case string (2..120 chars)`);
      } else if (seenIds.has(alert.id)) {
        errors.push(`${p}.id "${alert.id}" is duplicated`);
      } else {
        seenIds.add(alert.id);
      }

      if (typeof alert.nid !== 'string' || !NID_RE.test(alert.nid)) {
        errors.push(`${p}.nid must be a digit string (1..12 digits)`);
      } else if (seenNids.has(alert.nid)) {
        errors.push(`${p}.nid "${alert.nid}" is duplicated`);
      } else {
        seenNids.add(alert.nid);
      }

      if (!isValidIsoDate(alert.publishedAt)) {
        errors.push(`${p}.publishedAt must be a valid YYYY-MM-DD date`);
      }
      if (!VALID_ALERT_STATUSES.includes(alert.status)) {
        errors.push(`${p}.status must be one of: ${VALID_ALERT_STATUSES.join(', ')}`);
      }
      if (!VALID_ALERT_CATEGORIES.includes(alert.category)) {
        errors.push(`${p}.category must be one of: ${VALID_ALERT_CATEGORIES.join(', ')}`);
      }
      if (!isNonEmptyString(alert.rawCategory, 1, 200)) {
        errors.push(`${p}.rawCategory must be a non-empty string (1..200 chars)`);
      }
      if (!VALID_RECALL_CLASSES.includes(alert.recallClass)) {
        errors.push(`${p}.recallClass must be one of: ${VALID_RECALL_CLASSES.join(', ')}`);
      }

      if (!isNonEmptyString(alert.title, 1, 360)) errors.push(`${p}.title must be 1..360 chars`);
      if (!isNonEmptyString(alert.product, 1, 360)) errors.push(`${p}.product must be 1..360 chars`);
      if (!isNonEmptyString(alert.issue, 1, 360)) errors.push(`${p}.issue must be 1..360 chars`);
      if (!isNonEmptyString(alert.actionSummary, 1, 800)) errors.push(`${p}.actionSummary must be 1..800 chars`);
      if (!isNonEmptyString(alert.organization, 1, 160)) errors.push(`${p}.organization must be 1..160 chars`);

      if (!isStrictRecallUrl(alert.url)) {
        errors.push(`${p}.url ("${String(alert.url)}") must be a strict https://recalls-rappels.canada.ca/... URL`);
      }

      if (!Array.isArray(alert.matchedInns) || alert.matchedInns.length > 20 || alert.matchedInns.some((m) => !isNonEmptyString(m, 1, 120))) {
        errors.push(`${p}.matchedInns must be an array of 0..20 non-empty strings`);
      }
      if (!Array.isArray(alert.dins) || alert.dins.length > 20 || alert.dins.some((d) => typeof d !== 'string' || !DIN_RE.test(d))) {
        errors.push(`${p}.dins must be an array of 0..20 8-digit DIN strings`);
      }
      if (!isValidIsoDate(alert.retrievedAt)) {
        errors.push(`${p}.retrievedAt must be a valid YYYY-MM-DD date`);
      }
      if (!Number.isInteger(alert.ttlDays) || alert.ttlDays < 1 || alert.ttlDays > 90) {
        errors.push(`${p}.ttlDays must be an integer between 1 and 90`);
      }
    });
  }

  scanStringsForSafety(doc, 'safetyAlerts', errors);
  return { ok: errors.length === 0, errors };
}
