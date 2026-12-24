/**
 * Zero-dependency Quebec OPTiLAB Laboratory Requisitions & Pharmacist Follow-Up Panels schema & validator.
 * Safe for Node, Cloudflare Worker, and browser runtimes. Zero patient-identifying data.
 */

export const LAB_REQUISITIONS_V1_SCHEMA_VERSION = 'pharmasoins-lab-requisitions-v1';

export const VALID_REQUISITION_DEPARTMENTS = Object.freeze([
  'biochimie-hematologie',
  'epreuves-fonctionnelles',
  'urine-miction',
  'urine-24h',
  'diagnostic-moleculaire',
  'serologie',
  'selles',
  'microbiologie',
]);

export const VALID_ORDERING_SCOPES = Object.freeze([
  'pharmacist-autonomous-monitoring',
  'pharmacist-targeted-protocol',
  'physician-ordered-community-reference',
  'specialist-hospital-only',
]);

export const VALID_CODE_STATUSES = Object.freeze([
  'coded',
  'checkbox-only',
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
const LAB_CODE_RE = /^[A-Z0-9Œ]{2,12}$/u;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH_RE = /^\d{4}-\d{2}$/;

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

function validateCitationsArray(citations, pathLabel, errors) {
  if (!Array.isArray(citations) || citations.length < 1 || citations.length > 6) {
    errors.push(`${pathLabel}.citations must be an array of 1..6 citations`);
    return;
  }
  citations.forEach((cit, cIdx) => {
    const cp = `${pathLabel}.citations[${cIdx}]`;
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

/**
 * Strictly validates a `pharmasoins-lab-requisitions-v1` catalog document.
 */
export function validateLabRequisitionCatalog(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['Lab requisition catalog root must be a plain object'] };
  }

  if (doc.schemaVersion !== LAB_REQUISITIONS_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${LAB_REQUISITIONS_V1_SCHEMA_VERSION}"`);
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
    if (!/OPTiLAB/i.test(doc.disclaimer.fr) || !/OPTiLAB/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer must reference OPTiLAB verification in fr and en');
    }
    if (!/(?:OPQ|INESSS)/i.test(doc.disclaimer.fr) || !/(?:OPQ|INESSS)/i.test(doc.disclaimer.en)) {
      errors.push('disclaimer must reference OPQ/INESSS clinical verification in fr and en');
    }
  }

  if (!isPlainObject(doc.licence)) {
    errors.push('licence object is required');
  } else {
    if (!isNonEmptyString(doc.licence.name, 2, 240)) {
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
    if (!isNonEmptyString(doc.provenance.cleanRoomBasis, 10, 2000)) {
      errors.push('provenance.cleanRoomBasis must be a non-empty string (10..2000 chars)');
    }
    if (!isValidIsoDate(doc.provenance.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt must be a valid YYYY-MM-DD date');
    }
    if (!isNonEmptyString(doc.provenance.sourceAuthority, 2, 300)) {
      errors.push('provenance.sourceAuthority must be a non-empty string');
    }
    if (!isNonEmptyString(doc.provenance.sourceId, 2, 120)) {
      errors.push('provenance.sourceId must be a non-empty string');
    }
    if (!Array.isArray(doc.provenance.sourceUrls) || doc.provenance.sourceUrls.length < 1 || doc.provenance.sourceUrls.length > 10) {
      errors.push('provenance.sourceUrls must be an array of 1..10 valid https:// URLs');
    } else {
      doc.provenance.sourceUrls.forEach((u, uIdx) => {
        if (isForbiddenHostOrUrl(u)) {
          errors.push(`provenance.sourceUrls[${uIdx}] ("${String(u)}") must be a valid non-forbidden https:// URL`);
        }
      });
    }
    if (!Array.isArray(doc.provenance.sourceDocuments) || doc.provenance.sourceDocuments.length < 1 || doc.provenance.sourceDocuments.length > 10) {
      errors.push('provenance.sourceDocuments must be an array of 1..10 entries');
    } else {
      doc.provenance.sourceDocuments.forEach((sd, sdIdx) => {
        const sp = `provenance.sourceDocuments[${sdIdx}]`;
        if (!isPlainObject(sd)) {
          errors.push(`${sp} must be an object`);
          return;
        }
        if (!isNonEmptyString(sd.id, 2, 120)) errors.push(`${sp}.id required`);
        if (!isNonEmptyString(sd.title, 2, 300)) errors.push(`${sp}.title required`);
        if (isForbiddenHostOrUrl(sd.url)) errors.push(`${sp}.url must be a valid non-forbidden https:// URL`);
        if (!isNonEmptyString(sd.ingestionMode, 2, 80)) errors.push(`${sp}.ingestionMode required`);
        if (sd.pdfSha256 !== null && (typeof sd.pdfSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sd.pdfSha256))) {
          errors.push(`${sp}.pdfSha256 must be null or a 64-char hex SHA-256 string`);
        }
        if (!isNonEmptyString(sd.sha256ReceiptStatus, 2, 120)) errors.push(`${sp}.sha256ReceiptStatus required`);
      });
    }
  }

  const formPrintoByNumber = new Map();
  if (!Array.isArray(doc.forms) || doc.forms.length < 1 || doc.forms.length > 10) {
    errors.push('forms must be an array with 1 to 10 entries');
  } else {
    const seenFormIds = new Set();
    doc.forms.forEach((form, idx) => {
      const fp = `forms[${idx}]`;
      if (!isPlainObject(form)) {
        errors.push(`${fp} must be an object`);
        return;
      }
      if (typeof form.id !== 'string' || !KEBAB_ID_RE.test(form.id) || form.id.length < 2 || form.id.length > 80) {
        errors.push(`${fp}.id must be a kebab-case string (2..80 chars)`);
      } else if (seenFormIds.has(form.id)) {
        errors.push(`${fp}.id "${form.id}" is duplicated`);
      } else {
        seenFormIds.add(form.id);
      }
      if (!isNonEmptyString(form.formNumber, 2, 40)) {
        errors.push(`${fp}.formNumber is required`);
      } else if (formPrintoByNumber.has(form.formNumber)) {
        errors.push(`${fp}.formNumber "${form.formNumber}" is duplicated`);
      }
      if (!isNonEmptyString(form.formVersion, 1, 20)) errors.push(`${fp}.formVersion is required`);
      if (typeof form.formDate !== 'string' || !YEAR_MONTH_RE.test(form.formDate)) {
        errors.push(`${fp}.formDate must be YYYY-MM`);
      }
      if (!isNonEmptyString(form.printoCode, 2, 20)) errors.push(`${fp}.printoCode is required`);
      if (isNonEmptyString(form.formNumber, 2, 40) && isNonEmptyString(form.printoCode, 2, 20) && !formPrintoByNumber.has(form.formNumber)) {
        formPrintoByNumber.set(form.formNumber, form.printoCode);
      }
      if (!isNonEmptyString(form.institution, 2, 160)) errors.push(`${fp}.institution is required`);
      if (!isLocalizedPair(form.serviceTitle, 240)) errors.push(`${fp}.serviceTitle must have { fr, en }`);
      if (!Number.isInteger(form.pageCount) || form.pageCount < 1 || form.pageCount > 20) {
        errors.push(`${fp}.pageCount must be an integer 1..20`);
      }
      if (!isLocalizedPair(form.scopeNote, 600)) errors.push(`${fp}.scopeNote must have { fr, en }`);
      if (
        !isPlainObject(form.mandatoryFields)
        || !Array.isArray(form.mandatoryFields.fr) || form.mandatoryFields.fr.length < 1
        || !Array.isArray(form.mandatoryFields.en) || form.mandatoryFields.en.length < 1
        || form.mandatoryFields.fr.some((x) => !isNonEmptyString(x, 1, 160))
        || form.mandatoryFields.en.some((x) => !isNonEmptyString(x, 1, 160))
      ) {
        errors.push(`${fp}.mandatoryFields must have non-empty fr[] and en[] arrays`);
      }
      if (form.crossFormNote !== null && !isLocalizedPair(form.crossFormNote, 360)) {
        errors.push(`${fp}.crossFormNote must be null or { fr, en }`);
      }
      validateCitationsArray(form.citations, fp, errors);
    });
  }

  const seenTestIds = new Set();
  if (!Array.isArray(doc.tests) || doc.tests.length < 1 || doc.tests.length > 300) {
    errors.push('tests must be an array with 1 to 300 entries');
  } else {
    doc.tests.forEach((testItem, idx) => {
      const tp = `tests[${idx}]`;
      if (!isPlainObject(testItem)) {
        errors.push(`${tp} must be an object`);
        return;
      }
      if (typeof testItem.id !== 'string' || !KEBAB_ID_RE.test(testItem.id) || testItem.id.length < 2 || testItem.id.length > 90) {
        errors.push(`${tp}.id must be a kebab-case string (2..90 chars)`);
      } else if (seenTestIds.has(testItem.id)) {
        errors.push(`${tp}.id "${testItem.id}" is duplicated`);
      } else {
        seenTestIds.add(testItem.id);
      }

      if (!formPrintoByNumber.has(testItem.formNumber)) {
        errors.push(`${tp}.formNumber "${String(testItem.formNumber)}" must match an entry in forms[]`);
      } else if (testItem.printoCode !== formPrintoByNumber.get(testItem.formNumber)) {
        errors.push(`${tp}.printoCode "${String(testItem.printoCode)}" does not match form "${testItem.formNumber}"`);
      }

      if (!VALID_REQUISITION_DEPARTMENTS.includes(testItem.department)) {
        errors.push(`${tp}.department must be one of: ${VALID_REQUISITION_DEPARTMENTS.join(', ')}`);
      }
      if (!isLocalizedPair(testItem.sectionLabel, 240)) {
        errors.push(`${tp}.sectionLabel must have { fr, en }`);
      }
      if (typeof testItem.specimenSite !== 'string' || !KEBAB_ID_RE.test(testItem.specimenSite)) {
        errors.push(`${tp}.specimenSite must be kebab-case`);
      }
      if (!Array.isArray(testItem.specimenOptions) || testItem.specimenOptions.length > 16 || testItem.specimenOptions.some((s) => !isNonEmptyString(s, 1, 120))) {
        errors.push(`${tp}.specimenOptions must be 0..16 non-empty strings`);
      }
      if (!isLocalizedPair(testItem.name, 200)) {
        errors.push(`${tp}.name must have { fr, en }`);
      }
      if (!Array.isArray(testItem.aliases) || testItem.aliases.length < 1 || testItem.aliases.length > 20 || testItem.aliases.some((a) => !isNonEmptyString(a, 1, 140))) {
        errors.push(`${tp}.aliases must be 1..20 non-empty strings`);
      }
      if (!Array.isArray(testItem.labCodes) || testItem.labCodes.length > 12 || testItem.labCodes.some((c) => typeof c !== 'string' || !LAB_CODE_RE.test(c))) {
        errors.push(`${tp}.labCodes must be 0..12 uppercase OPTiLAB code strings`);
      } else {
        const expectedCodeStatus = testItem.labCodes.length > 0 ? 'coded' : 'checkbox-only';
        if (!VALID_CODE_STATUSES.includes(testItem.codeStatus)) {
          errors.push(`${tp}.codeStatus must be one of: ${VALID_CODE_STATUSES.join(', ')}`);
        } else if (testItem.codeStatus !== expectedCodeStatus) {
          errors.push(`${tp}.codeStatus "${testItem.codeStatus}" must match labCodes (${expectedCodeStatus})`);
        }
      }
      if (testItem.tubeOrMedium !== null && !isLocalizedPair(testItem.tubeOrMedium, 320)) {
        errors.push(`${tp}.tubeOrMedium must be null or { fr, en }`);
      }
      if (testItem.fastingOrTiming !== null && !isLocalizedPair(testItem.fastingOrTiming, 240)) {
        errors.push(`${tp}.fastingOrTiming must be null or { fr, en }`);
      }
      if (testItem.reflexRule !== null && !isLocalizedPair(testItem.reflexRule, 260)) {
        errors.push(`${tp}.reflexRule must be null or { fr, en }`);
      }
      if (testItem.mandatoryClinicalInfo !== null && !isLocalizedPair(testItem.mandatoryClinicalInfo, 320)) {
        errors.push(`${tp}.mandatoryClinicalInfo must be null or { fr, en }`);
      }
      if (!VALID_ORDERING_SCOPES.includes(testItem.pharmacistOrderingScope)) {
        errors.push(`${tp}.pharmacistOrderingScope must be one of: ${VALID_ORDERING_SCOPES.join(', ')}`);
      }
      if (!isLocalizedPair(testItem.pharmacistFollowUpRole, 700)) {
        errors.push(`${tp}.pharmacistFollowUpRole must have { fr, en }`);
      }
      if (!Array.isArray(testItem.followUpIndications) || testItem.followUpIndications.length > 12 || testItem.followUpIndications.some((s) => !isNonEmptyString(s, 1, 140))) {
        errors.push(`${tp}.followUpIndications must be 0..12 non-empty strings`);
      }
      if (!Array.isArray(testItem.relatedMedications) || testItem.relatedMedications.length > 16 || testItem.relatedMedications.some((m) => !isNonEmptyString(m, 1, 100))) {
        errors.push(`${tp}.relatedMedications must be 0..16 non-empty strings`);
      }
      if (!Array.isArray(testItem.relatedProtocolIds) || testItem.relatedProtocolIds.length > 16 || testItem.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${tp}.relatedProtocolIds must be 0..16 kebab-case strings`);
      }
      if (!Array.isArray(testItem.relatedLabIntervalCodes) || testItem.relatedLabIntervalCodes.length > 16 || testItem.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
        errors.push(`${tp}.relatedLabIntervalCodes must be 0..16 snake_case analyteCode strings`);
      }
      if (!isValidIsoDate(testItem.retrievedAt)) {
        errors.push(`${tp}.retrievedAt must be a valid YYYY-MM-DD date`);
      }
      if (!Number.isInteger(testItem.ttlDays) || testItem.ttlDays < 1 || testItem.ttlDays > 730) {
        errors.push(`${tp}.ttlDays must be an integer between 1 and 730`);
      }
      validateCitationsArray(testItem.citations, tp, errors);
    });
  }

  if (!Array.isArray(doc.followUpPanels) || doc.followUpPanels.length < 1 || doc.followUpPanels.length > 40) {
    errors.push('followUpPanels must be an array with 1 to 40 entries');
  } else {
    const seenPanelIds = new Set();
    doc.followUpPanels.forEach((panel, idx) => {
      const pp = `followUpPanels[${idx}]`;
      if (!isPlainObject(panel)) {
        errors.push(`${pp} must be an object`);
        return;
      }
      if (typeof panel.id !== 'string' || !KEBAB_ID_RE.test(panel.id) || panel.id.length < 2 || panel.id.length > 90) {
        errors.push(`${pp}.id must be a kebab-case string (2..90 chars)`);
      } else if (seenPanelIds.has(panel.id)) {
        errors.push(`${pp}.id "${panel.id}" is duplicated`);
      } else {
        seenPanelIds.add(panel.id);
      }
      if (!isLocalizedPair(panel.title, 220)) errors.push(`${pp}.title must have { fr, en }`);
      if (!isLocalizedPair(panel.clinicalContext, 600)) errors.push(`${pp}.clinicalContext must have { fr, en }`);
      if (!Array.isArray(panel.formNumbers) || panel.formNumbers.length < 1 || panel.formNumbers.some((fn) => !formPrintoByNumber.has(fn))) {
        errors.push(`${pp}.formNumbers must contain valid formNumber entries from forms[]`);
      }
      if (!Array.isArray(panel.recommendedTestIds) || panel.recommendedTestIds.length < 1 || panel.recommendedTestIds.some((tid) => !seenTestIds.has(tid))) {
        errors.push(`${pp}.recommendedTestIds must contain valid test IDs defined in tests[]`);
      }
      if (!isLocalizedPair(panel.recommendedTiming, 450)) errors.push(`${pp}.recommendedTiming must have { fr, en }`);
      if (!isLocalizedPair(panel.clinicalTriggers, 600)) errors.push(`${pp}.clinicalTriggers must have { fr, en }`);
      if (!Array.isArray(panel.relatedMedications) || panel.relatedMedications.length > 20 || panel.relatedMedications.some((m) => !isNonEmptyString(m, 1, 100))) {
        errors.push(`${pp}.relatedMedications must be 0..20 non-empty strings`);
      }
      if (!Array.isArray(panel.relatedProtocolIds) || panel.relatedProtocolIds.length > 16 || panel.relatedProtocolIds.some((id) => typeof id !== 'string' || !KEBAB_ID_RE.test(id))) {
        errors.push(`${pp}.relatedProtocolIds must be 0..16 kebab-case strings`);
      }
      if (!Array.isArray(panel.relatedLabIntervalCodes) || panel.relatedLabIntervalCodes.length > 20 || panel.relatedLabIntervalCodes.some((c) => typeof c !== 'string' || !ANALYTE_CODE_RE.test(c))) {
        errors.push(`${pp}.relatedLabIntervalCodes must be 0..20 snake_case analyteCode strings`);
      }
      validateCitationsArray(panel.citations, pp, errors);
    });
  }

  scanStringsForSafety(doc, 'labRequisitions', errors);
  return { ok: errors.length === 0, errors };
}
