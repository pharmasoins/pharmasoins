/**
 * Zero-dependency Source Registry schema & law-abiding fetch guard.
 * Safe for both browser and Node runtimes. Never stores clinical/patient data.
 */

export const SOURCE_REGISTRY_V1_SCHEMA_VERSION = 'pharmasoins-source-registry-v1';

export const VALID_RIGHTS_STATUSES = Object.freeze([
  'open',
  'attribution',
  'cite-only',
  'permission-required',
  'forbidden',
]);

export const VALID_SOURCE_STATUSES = Object.freeze([
  'active',
  'manual-drop',
  'permission-required',
  'disabled',
]);

export const VALID_ACCESS_METHODS = Object.freeze([
  'api',
  'open-data-json',
  'open-data-csv',
  'html',
  'pdf',
  'oai-pmh',
  'manual-drop',
]);

export const VALID_ROBOTS_POLICIES = Object.freeze([
  'allowed',
  'no-robots-404',
  'disallowed',
  'waf-challenge',
  'manual-only',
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

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DNS_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d+(?:\.\d+){3}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value, minLen = 1, maxLen = 500) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function isDisallowedHostShape(hostname) {
  if (typeof hostname !== 'string' || !hostname || hostname.length > 253) return true;
  if (hostname !== hostname.toLowerCase()) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    return true;
  }
  if (IPV4_RE.test(hostname) || hostname.includes(':')) return true;
  return !DNS_HOST_RE.test(hostname);
}

function matchesForbiddenDomain(hostname) {
  return FORBIDDEN_BASE_DOMAINS.some(
    (base) => hostname === base || hostname.endsWith(`.${base}`)
  );
}

/**
 * Returns true if the given host or URL targets a forbidden domain, uses an
 * invalid/local/IP hostname, or uses a non-https URL scheme.
 */
export function isForbiddenHost(hostOrUrl) {
  if (typeof hostOrUrl !== 'string') return true;
  const raw = hostOrUrl.trim().toLowerCase();
  if (!raw) return true;

  let hostname = raw;
  const looksLikeUrl = raw.includes('://') || raw.includes('/') || /^[a-z][a-z0-9+.-]*:/.test(raw);
  if (looksLikeUrl) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return true;
    }
    if (parsed.protocol !== 'https:') return true;
    hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  } else {
    hostname = raw.replace(/\.$/, '');
  }

  if (isDisallowedHostShape(hostname)) return true;
  return matchesForbiddenDomain(hostname);
}

function parseStrictHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (isDisallowedHostShape(hostname) || matchesForbiddenDomain(hostname)) return null;
  return parsed;
}

function scanForPiiStrings(node, pathLabel, errors) {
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
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      scanForPiiStrings(node[i], `${pathLabel}[${i}]`, errors);
    }
    return;
  }
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      scanForPiiStrings(v, `${pathLabel}.${k}`, errors);
    }
  }
}

/**
 * Validates a `pharmasoins-source-registry-v1` document for schema integrity,
 * fail-closed copyright/robots compliance, and absence of PII patterns.
 */
export function validateSourceRegistry(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Registry root must be a plain object'] };
  }

  if (doc.schemaVersion !== SOURCE_REGISTRY_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${SOURCE_REGISTRY_V1_SCHEMA_VERSION}"`);
  }
  if (doc.jurisdiction !== 'QC') {
    errors.push('jurisdiction must be "QC"');
  }
  if (!isValidIsoDate(doc.effectiveDate)) {
    errors.push('effectiveDate must be a valid YYYY-MM-DD date');
  }
  if (!isValidIsoDate(doc.updatedAt)) {
    errors.push('updatedAt must be a valid YYYY-MM-DD date');
  }
  if (!isPlainObject(doc.maintainerNotice) || !isNonEmptyString(doc.maintainerNotice.fr, 2, 1000) || !isNonEmptyString(doc.maintainerNotice.en, 2, 1000)) {
    errors.push('maintainerNotice must contain non-empty fr and en strings');
  }

  if (!Array.isArray(doc.sources) || doc.sources.length < 1 || doc.sources.length > 100) {
    errors.push('sources must be an array with 1 to 100 entries');
  } else {
    const seenIds = new Set();
    doc.sources.forEach((src, index) => {
      const p = `sources[${index}]`;
      if (!isPlainObject(src)) {
        errors.push(`${p} must be an object`);
        return;
      }

      if (typeof src.id !== 'string' || !KEBAB_ID_RE.test(src.id) || src.id.length < 2 || src.id.length > 80) {
        errors.push(`${p}.id must be a kebab-case string (2..80 chars)`);
      } else if (seenIds.has(src.id)) {
        errors.push(`${p}.id "${src.id}" is duplicated`);
      } else {
        seenIds.add(src.id);
      }

      if (!isNonEmptyString(src.name, 2, 200)) {
        errors.push(`${p}.name must be a string of 2..200 chars`);
      }
      if (!isNonEmptyString(src.authority, 2, 140)) {
        errors.push(`${p}.authority must be a string of 2..140 chars`);
      }
      if (!parseStrictHttpsUrl(src.homepage)) {
        errors.push(`${p}.homepage must be a valid non-forbidden https:// URL`);
      }

      if (!Array.isArray(src.allowedHosts) || src.allowedHosts.length < 1 || src.allowedHosts.length > 10) {
        errors.push(`${p}.allowedHosts must be an array of 1..10 hostnames`);
      } else {
        const seenHosts = new Set();
        src.allowedHosts.forEach((host, hIdx) => {
          if (typeof host !== 'string' || host !== host.toLowerCase() || isDisallowedHostShape(host) || matchesForbiddenDomain(host)) {
            errors.push(`${p}.allowedHosts[${hIdx}] ("${String(host)}") is invalid or forbidden`);
          } else if (seenHosts.has(host)) {
            errors.push(`${p}.allowedHosts[${hIdx}] ("${host}") is duplicated`);
          } else {
            seenHosts.add(host);
          }
        });
      }

      if (!isPlainObject(src.licence) || !isNonEmptyString(src.licence.name, 2, 140) || !isNonEmptyString(src.licence.spdxOrTag, 2, 80)) {
        errors.push(`${p}.licence must define name (2..140 chars) and spdxOrTag (2..80 chars)`);
      } else if (src.licence.url !== null && !parseStrictHttpsUrl(src.licence.url)) {
        errors.push(`${p}.licence.url must be null or a valid non-forbidden https:// URL`);
      }

      if (!VALID_RIGHTS_STATUSES.includes(src.rightsStatus)) {
        errors.push(`${p}.rightsStatus must be one of: ${VALID_RIGHTS_STATUSES.join(', ')}`);
      }
      if (!VALID_ACCESS_METHODS.includes(src.accessMethod)) {
        errors.push(`${p}.accessMethod must be one of: ${VALID_ACCESS_METHODS.join(', ')}`);
      }
      if (!VALID_SOURCE_STATUSES.includes(src.status)) {
        errors.push(`${p}.status must be one of: ${VALID_SOURCE_STATUSES.join(', ')}`);
      }
      if (!isValidIsoDate(src.robotsCheckedAt)) {
        errors.push(`${p}.robotsCheckedAt must be a valid YYYY-MM-DD date`);
      }
      if (!VALID_ROBOTS_POLICIES.includes(src.robotsPolicy)) {
        errors.push(`${p}.robotsPolicy must be one of: ${VALID_ROBOTS_POLICIES.join(', ')}`);
      }
      if (!Number.isInteger(src.updateCadenceHours) || src.updateCadenceHours < 1 || src.updateCadenceHours > 17520) {
        errors.push(`${p}.updateCadenceHours must be an integer between 1 and 17520`);
      }
      if (!Array.isArray(src.entities) || src.entities.length < 1 || src.entities.length > 20 || src.entities.some((e) => !isNonEmptyString(e, 1, 100))) {
        errors.push(`${p}.entities must be an array of 1..20 non-empty strings`);
      }
      if (!Number.isInteger(src.priority) || src.priority < 1 || src.priority > 4) {
        errors.push(`${p}.priority must be an integer between 1 and 4`);
      }
      if (src.notes !== undefined && src.notes !== null && (typeof src.notes !== 'string' || src.notes.length > 500)) {
        errors.push(`${p}.notes must be a string <= 500 chars when provided`);
      }

      // Hard law-abiding invariants
      if (src.rightsStatus === 'forbidden' && src.status !== 'disabled') {
        errors.push(`${p}: forbidden source must have status "disabled"`);
      }
      if (src.rightsStatus === 'permission-required' && src.status !== 'permission-required' && src.status !== 'disabled') {
        errors.push(`${p}: permission-required source must have status "permission-required" or "disabled"`);
      }
      if ((src.robotsPolicy === 'disallowed' || src.robotsPolicy === 'waf-challenge' || src.robotsPolicy === 'manual-only') && src.status === 'active') {
        errors.push(`${p}: source with robotsPolicy "${src.robotsPolicy}" cannot be "active"`);
      }
      if (src.accessMethod === 'manual-drop' && src.status === 'active') {
        errors.push(`${p}: manual-drop source cannot have status "active"`);
      }
    });
  }

  scanForPiiStrings(doc, 'registry', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Checks fail-closed whether a registered source may be fetched at `targetUrl`.
 */
export function isSourceFetchPermitted(registry, sourceId, targetUrl) {
  if (!isPlainObject(registry) || !Array.isArray(registry.sources)) {
    return { ok: false, reason: 'Invalid source registry document' };
  }
  const source = registry.sources.find((s) => s && s.id === sourceId);
  if (!source) {
    return { ok: false, reason: `Unknown sourceId "${sourceId}"` };
  }
  if (source.status !== 'active') {
    return { ok: false, reason: `Source "${sourceId}" is not active (status="${source.status}")` };
  }
  if (source.rightsStatus === 'permission-required' || source.rightsStatus === 'forbidden') {
    return { ok: false, reason: `Source "${sourceId}" has restricted rightsStatus "${source.rightsStatus}"` };
  }
  if (source.robotsPolicy !== 'allowed' && source.robotsPolicy !== 'no-robots-404') {
    return { ok: false, reason: `Source "${sourceId}" robotsPolicy "${source.robotsPolicy}" does not permit automated fetch` };
  }
  if (source.accessMethod === 'manual-drop') {
    return { ok: false, reason: `Source "${sourceId}" is configured for manual-drop only` };
  }

  const parsed = parseStrictHttpsUrl(targetUrl);
  if (!parsed) {
    return { ok: false, reason: `Target URL "${String(targetUrl)}" must be a valid https:// URL without credentials, non-443 port, local/IP host, or forbidden domain` };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!Array.isArray(source.allowedHosts) || !source.allowedHosts.includes(hostname)) {
    return { ok: false, reason: `Host "${hostname}" is not in allowedHosts for "${sourceId}"` };
  }
  return { ok: true, source };
}

/**
 * Evaluates pack freshness relative to `ttlHours` using a YYYY-MM-DD `updatedDate`.
 */
export function evaluatePackFreshness({ updatedDate, ttlHours, nowMs = Date.now() }) {
  if (!isValidIsoDate(updatedDate) || !Number.isFinite(ttlHours) || ttlHours <= 0 || !Number.isFinite(nowMs)) {
    return {
      updatedDate: typeof updatedDate === 'string' ? updatedDate : null,
      ttlHours: Number.isFinite(ttlHours) ? ttlHours : null,
      ageHours: null,
      stale: true,
      overdueHours: null,
    };
  }
  const updatedMs = Date.parse(`${updatedDate}T00:00:00.000Z`);
  const ageHours = Math.max(0, Math.round(((nowMs - updatedMs) / 3600000) * 100) / 100);
  const stale = ageHours > ttlHours;
  const overdueHours = stale ? Math.round((ageHours - ttlHours) * 100) / 100 : 0;
  return {
    updatedDate,
    ttlHours,
    ageHours,
    stale,
    overdueHours,
  };
}
