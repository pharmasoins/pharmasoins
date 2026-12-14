/**
 * Zero-dependency Quebec SI Laboratory Reference Intervals & TDM Targets schema & evaluator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 */

export const LAB_INTERVALS_V1_SCHEMA_VERSION = 'pharmasoins-lab-intervals-v1';

export const VALID_LAB_PANELS = Object.freeze([
  'fsc',
  'lipidique',
  'ferrique',
  'renal',
  'diabete',
  'hepatique',
  'thyroide',
  'autres',
  'tdm',
  'coagulation-cardio',
]);

export const VALID_LAB_CATEGORIES = Object.freeze([
  'reference-interval',
  'therapeutic-target',
  'tdm-range',
]);

export const VALID_RANGE_SEXES = Object.freeze([
  'any',
  'female',
  'male',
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

function isLocalizedPair(value, maxLen = 1500) {
  return (
    isPlainObject(value)
    && isNonEmptyString(value.fr, 1, maxLen)
    && isNonEmptyString(value.en, 1, maxLen)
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
 * Normalizes a laboratory SI unit for safe unit-mismatch refusal matching `clinical-metrics.mjs`.
 */
export function normalizeLabUnit(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[µμ]/gu, 'u')
    .replace(/litres?|liters?/gu, 'l')
    .replace(/\s+/gu, '');
}

/**
 * Strictly validates a `pharmasoins-lab-intervals-v1` catalog document.
 */
export function validateLabIntervalCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Lab interval catalog root must be a plain object'] };
  }

  if (doc.schemaVersion !== LAB_INTERVALS_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${LAB_INTERVALS_V1_SCHEMA_VERSION}"`);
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

  if (!isLocalizedPair(doc.title, 240)) {
    errors.push('title must have bilingual { fr, en } strings');
  }
  if (!isLocalizedPair(doc.description, 1500)) {
    errors.push('description must have bilingual { fr, en } strings');
  }
  if (!isLocalizedPair(doc.disclaimer, 1500)) {
    errors.push('disclaimer must have bilingual { fr, en } strings');
  } else {
    if (!/\b911\b/.test(doc.disclaimer.fr) || !/\b811\b/.test(doc.disclaimer.fr)) {
      errors.push('disclaimer.fr must reference both 911 and 811');
    }
    if (!/\b911\b/.test(doc.disclaimer.en) || !/\b811\b/.test(doc.disclaimer.en)) {
      errors.push('disclaimer.en must reference both 911 and 811');
    }
    if (!/laborat/i.test(doc.disclaimer.fr) || !/laborat/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer must mention laboratory-specific verification in fr and en');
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
      errors.push('provenance.cleanRoomBasis must be a non-empty string (10..2000 chars)');
    }
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt must be a valid YYYY-MM-DD date');
    }
    if (!isNonEmptyString(doc.provenance.sourceAuthority, 2, 300)) {
      errors.push('provenance.sourceAuthority must be a non-empty string');
    }
  }

  if (!Array.isArray(doc.intervals) || doc.intervals.length < 1 || doc.intervals.length > 120) {
    errors.push('intervals must be an array with 1 to 120 entries');
  } else {
    const seenIds = new Set();
    const seenCodes = new Set();

    doc.intervals.forEach((item, index) => {
      const p = `intervals[${index}]`;
      if (!isPlainObject(item)) {
        errors.push(`${p} must be an object`);
        return;
      }

      if (typeof item.id !== 'string' || !KEBAB_ID_RE.test(item.id) || item.id.length < 2 || item.id.length > 80) {
        errors.push(`${p}.id must be a kebab-case string (2..80 chars)`);
      } else if (seenIds.has(item.id)) {
        errors.push(`${p}.id "${item.id}" is duplicated`);
      } else {
        seenIds.add(item.id);
      }

      if (typeof item.analyteCode !== 'string' || !ANALYTE_CODE_RE.test(item.analyteCode) || item.analyteCode.length < 1 || item.analyteCode.length > 48) {
        errors.push(`${p}.analyteCode must match /^[a-z0-9_]+$/ (1..48 chars)`);
      } else if (seenCodes.has(item.analyteCode)) {
        errors.push(`${p}.analyteCode "${item.analyteCode}" is duplicated`);
      } else {
        seenCodes.add(item.analyteCode);
      }

      if (!VALID_LAB_PANELS.includes(item.panel)) {
        errors.push(`${p}.panel must be one of: ${VALID_LAB_PANELS.join(', ')}`);
      }
      if (!VALID_LAB_CATEGORIES.includes(item.category)) {
        errors.push(`${p}.category must be one of: ${VALID_LAB_CATEGORIES.join(', ')}`);
      }
      if (!isLocalizedPair(item.name, 160)) {
        errors.push(`${p}.name must have bilingual { fr, en } strings`);
      }
      if (!Array.isArray(item.aliases) || item.aliases.length < 1 || item.aliases.length > 16 || item.aliases.some((a) => !isNonEmptyString(a, 1, 120))) {
        errors.push(`${p}.aliases must be an array of 1..16 non-empty strings`);
      }

      if (typeof item.siUnit !== 'string' || item.siUnit.length > 32) {
        errors.push(`${p}.siUnit must be a string (0..32 chars)`);
      } else if (item.siUnit.trim() === '' && item.analyteCode !== 'inr') {
        errors.push(`${p}.siUnit cannot be empty except for dimensionless analytes (inr)`);
      }

      if (item.conventionalUnit !== null && !isNonEmptyString(item.conventionalUnit, 1, 32)) {
        errors.push(`${p}.conventionalUnit must be null or a string (1..32 chars)`);
      }

      if (item.conversionToConventional !== null) {
        const c = item.conversionToConventional;
        if (!isPlainObject(c) || typeof c.factor !== 'number' || !Number.isFinite(c.factor) || c.factor <= 0 || !isLocalizedPair(c.formula, 240)) {
          errors.push(`${p}.conversionToConventional must be null or { factor > 0, formula: { fr, en } }`);
        }
      }

      if (!Array.isArray(item.referenceRanges) || item.referenceRanges.length < 1 || item.referenceRanges.length > 10) {
        errors.push(`${p}.referenceRanges must have 1..10 entries`);
      } else {
        item.referenceRanges.forEach((rng, rIdx) => {
          const rp = `${p}.referenceRanges[${rIdx}]`;
          if (!isPlainObject(rng)) {
            errors.push(`${rp} must be an object`);
            return;
          }
          if (!isLocalizedPair(rng.population, 180)) {
            errors.push(`${rp}.population must have bilingual { fr, en } strings`);
          }
          if (!VALID_RANGE_SEXES.includes(rng.sex)) {
            errors.push(`${rp}.sex must be one of: ${VALID_RANGE_SEXES.join(', ')}`);
          }
          const hasLow = rng.low !== null && rng.low !== undefined;
          const hasHigh = rng.high !== null && rng.high !== undefined;
          if (hasLow && (typeof rng.low !== 'number' || !Number.isFinite(rng.low))) {
            errors.push(`${rp}.low must be a finite number or null`);
          }
          if (hasHigh && (typeof rng.high !== 'number' || !Number.isFinite(rng.high))) {
            errors.push(`${rp}.high must be a finite number or null`);
          }
          if (!hasLow && !hasHigh) {
            errors.push(`${rp} must define at least one of low or high`);
          } else if (hasLow && hasHigh && typeof rng.low === 'number' && typeof rng.high === 'number' && rng.low > rng.high) {
            errors.push(`${rp} has low (${rng.low}) > high (${rng.high})`);
          }
          if (rng.note !== undefined && rng.note !== null && !isLocalizedPair(rng.note, 360)) {
            errors.push(`${rp}.note must be null/omitted or bilingual { fr, en }`);
          }
        });
      }

      if (item.criticalThresholds !== null) {
        const crit = item.criticalThresholds;
        if (!isPlainObject(crit)) {
          errors.push(`${p}.criticalThresholds must be null or an object`);
        } else {
          const hasLow = crit.low !== null && crit.low !== undefined;
          const hasHigh = crit.high !== null && crit.high !== undefined;
          if (hasLow && (typeof crit.low !== 'number' || !Number.isFinite(crit.low))) {
            errors.push(`${p}.criticalThresholds.low must be finite number or null`);
          }
          if (hasHigh && (typeof crit.high !== 'number' || !Number.isFinite(crit.high))) {
            errors.push(`${p}.criticalThresholds.high must be finite number or null`);
          }
          if (!hasLow && !hasHigh) {
            errors.push(`${p}.criticalThresholds must specify at least low or high`);
          } else if (hasLow && hasHigh && typeof crit.low === 'number' && typeof crit.high === 'number' && crit.low >= crit.high) {
            errors.push(`${p}.criticalThresholds.low must be strictly < high`);
          }
          if (!isLocalizedPair(crit.action, 400)) {
            errors.push(`${p}.criticalThresholds.action must be bilingual { fr, en }`);
          }
        }
      }

      if (!isPlainObject(item.clinicalSignificance)) {
        errors.push(`${p}.clinicalSignificance object is required`);
      } else {
        const cs = item.clinicalSignificance;
        if (cs.low !== null && !isLocalizedPair(cs.low, 400)) {
          errors.push(`${p}.clinicalSignificance.low must be null or bilingual { fr, en }`);
        }
        if (cs.high !== null && !isLocalizedPair(cs.high, 400)) {
          errors.push(`${p}.clinicalSignificance.high must be null or bilingual { fr, en }`);
        }
        if (!isLocalizedPair(cs.pharmacistRole, 600)) {
          errors.push(`${p}.clinicalSignificance.pharmacistRole must be bilingual { fr, en }`);
        }
      }

      if (item.samplingNotes !== null && !isLocalizedPair(item.samplingNotes, 600)) {
        errors.push(`${p}.samplingNotes must be null or bilingual { fr, en }`);
      }

      if (!Array.isArray(item.relatedMedications) || item.relatedMedications.length > 16 || item.relatedMedications.some((m) => !isNonEmptyString(m, 1, 100))) {
        errors.push(`${p}.relatedMedications must be an array of 0..16 non-empty strings`);
      }
      if (!Array.isArray(item.relatedProtocolIds) || item.relatedProtocolIds.length > 12 || item.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${p}.relatedProtocolIds must be an array of 0..12 kebab-case strings`);
      }

      if (!isValidIsoDate(item.retrievedAt)) {
        errors.push(`${p}.retrievedAt must be a valid YYYY-MM-DD date`);
      }
      if (!Number.isInteger(item.ttlDays) || item.ttlDays < 1 || item.ttlDays > 730) {
        errors.push(`${p}.ttlDays must be an integer between 1 and 730`);
      }

      if (!Array.isArray(item.citations) || item.citations.length < 1 || item.citations.length > 6) {
        errors.push(`${p}.citations must be an array of 1..6 citations`);
      } else {
        item.citations.forEach((cit, cIdx) => {
          const cp = `${p}.citations[${cIdx}]`;
          if (!isPlainObject(cit)) {
            errors.push(`${cp} must be an object`);
            return;
          }
          if (!isNonEmptyString(cit.id, 1, 80)) errors.push(`${cp}.id required`);
          if (!isNonEmptyString(cit.authority, 2, 120)) errors.push(`${cp}.authority required`);
          if (!isNonEmptyString(cit.title, 2, 240)) errors.push(`${cp}.title required`);
          if (isForbiddenHostOrUrl(cit.url)) {
            errors.push(`${cp}.url ("${String(cit.url)}") must be valid non-forbidden https:// URL`);
          }
          if (!isValidIsoDate(cit.publishedDate)) {
            errors.push(`${cp}.publishedDate must be a valid YYYY-MM-DD date`);
          }
        });
      }
    });
  }

  scanStringsForSafety(doc, 'labIntervals', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Evaluates a numeric laboratory result against an analyte entry with strict unit enforcement.
 * Inclusive on `referenceRanges` `[low, high]`; critical thresholds trigger strictly beyond `< crit.low` or `> crit.high`.
 */
export function evaluateLabValue(interval, { value, unit, sex = 'any' } = {}) {
  if (!isPlainObject(interval) || !Array.isArray(interval.referenceRanges) || interval.referenceRanges.length === 0) {
    return { status: 'invalid-interval' };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { status: 'invalid-value' };
  }

  const expectedNorm = normalizeLabUnit(interval.siUnit || '');
  if (expectedNorm === '') {
    if (unit !== undefined && unit !== null && normalizeLabUnit(unit) !== '') {
      return { status: 'unit-mismatch', expectedUnit: interval.siUnit };
    }
  } else {
    if (typeof unit !== 'string' || normalizeLabUnit(unit) !== expectedNorm) {
      return { status: 'unit-mismatch', expectedUnit: interval.siUnit };
    }
  }

  const normalizedSex = VALID_RANGE_SEXES.includes(sex) ? sex : 'any';
  const primaryRange = (
    (normalizedSex !== 'any' && interval.referenceRanges.find((r) => r.sex === normalizedSex))
    || interval.referenceRanges.find((r) => r.sex === 'any')
    || interval.referenceRanges[0]
  );

  const crit = interval.criticalThresholds;
  if (crit && typeof crit === 'object') {
    if (typeof crit.low === 'number' && Number.isFinite(crit.low) && value < crit.low) {
      return {
        status: 'critical-low',
        value,
        unit: interval.siUnit,
        criticalThreshold: crit.low,
        action: crit.action,
        range: primaryRange,
      };
    }
    if (typeof crit.high === 'number' && Number.isFinite(crit.high) && value > crit.high) {
      return {
        status: 'critical-high',
        value,
        unit: interval.siUnit,
        criticalThreshold: crit.high,
        action: crit.action,
        range: primaryRange,
      };
    }
  }

  if (typeof primaryRange.low === 'number' && Number.isFinite(primaryRange.low) && value < primaryRange.low) {
    return { status: 'low', value, unit: interval.siUnit, range: primaryRange };
  }
  if (typeof primaryRange.high === 'number' && Number.isFinite(primaryRange.high) && value > primaryRange.high) {
    return { status: 'high', value, unit: interval.siUnit, range: primaryRange };
  }
  return { status: 'in-range', value, unit: interval.siUnit, range: primaryRange };
}
