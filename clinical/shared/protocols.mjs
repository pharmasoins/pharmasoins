// Deterministic community clinical protocol and RAMQ catalog validator/evaluator.
// Zero external imports so it runs identically in browsers and Node.js.

export const PROTOCOL_SCHEMA_VERSION = 'pharmasoins-protocol-v1';
export const PROTOCOL_V2_SCHEMA_VERSION = 'pharmasoins-protocol-v2';
export const RAMQ_SCHEMA_VERSION = 'pharmasoins-ramq-v1';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const RAMQ_CODE_RE = /^[A-Z0-9_-]{1,16}$/;
const DIN_RE = /^\d{8}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s]+$/;
const IPV4_RE = /^\d+(?:\.\d+){3}$/;
const FORBIDDEN_BASE_DOMAINS = Object.freeze([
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

// Heuristic screen against accidental PII commits in public protocol JSON files.
const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

const PROTOCOL_SCHEMAS = new Set([PROTOCOL_SCHEMA_VERSION, PROTOCOL_V2_SCHEMA_VERSION]);
const FRAMEWORKS = new Set(['PL67', 'PL41', 'PL31', 'chronic-adjustment', 'general']);
const CATEGORIES = new Set([
  'minor-ailment-pl67',
  'minor-ailment-pl41-pl31',
  'chronic-care',
  'prevention-prophylaxis',
  'testing-triage',
]);
const PROTOCOL_STATUSES = new Set(['draft-template', 'community-proposed', 'pharmacist-verified']);
const RAMQ_STATUSES = new Set(['needs-official-verification', 'community-proposed', 'pharmacist-verified']);
const QUESTION_TYPES = new Set(['boolean', 'number', 'text', 'single-select', 'multi-select']);
const SEVERITIES = new Set(['urgent-911', 'refer-md-same-day', 'refer-md-72h', 'pharmacist-caution']);
const DECISION_OUTCOMES = new Set([
  'urgent-911',
  'refer-md-same-day',
  'refer-md-72h',
  'refer-optometrist-urgent',
  'observation-supportive',
  'test-then-treat',
  'initiate-therapy',
  'adjust-therapy',
  'refer-specialist',
]);
const THERAPY_LINES = new Set([
  'first-line',
  'second-line',
  'allergy-non-type1',
  'allergy-type1',
  'special-population',
  'supportive',
]);
const POPULATIONS = new Set([
  'adult',
  'pediatric',
  'pregnancy',
  'lactation',
  'contact-lens',
  'renal-adjusted',
  'geriatric',
  'all',
]);
const CURATION_MODES = new Set(['automatically curated; not human verified', 'pharmacist-verified']);

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function isForbiddenCitationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !HTTPS_URL_RE.test(rawUrl)) return true;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return true;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (IPV4_RE.test(host) || host.includes(':')) return true;
  return FORBIDDEN_BASE_DOMAINS.some((base) => host === base || host.endsWith(`.${base}`));
}

function scanStringsForPii(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in protocol definitions`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in protocol definitions`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      scanStringsForPii(v, `${path}.${k}`, errors);
    }
  }
}

function validateLocalized(obj, path, errors, maxLen = 500) {
  if (!isObj(obj)) {
    errors.push(`${path}: must be an object with fr/en keys`);
    return;
  }
  for (const lang of ['fr', 'en']) {
    if (typeof obj[lang] !== 'string' || obj[lang].trim().length < 2 || obj[lang].length > maxLen) {
      errors.push(`${path}.${lang}: must be a non-empty string (2..${maxLen} chars)`);
    }
  }
}

function validateCitations(list, path, errors, requireIds = false) {
  const citationIds = new Set();
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(`${path}: at least one primary HTTPS citation is required`);
    return citationIds;
  }
  list.forEach((c, idx) => {
    const p = `${path}[${idx}]`;
    if (!isObj(c)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (requireIds || c.id !== undefined) {
      if (typeof c.id !== 'string' || !ID_RE.test(c.id)) {
        errors.push(`${p}.id: valid identifier required`);
      } else if (citationIds.has(c.id)) {
        errors.push(`${p}.id: duplicate citation id "${c.id}"`);
      } else {
        citationIds.add(c.id);
      }
    }
    if (typeof c.authority !== 'string' || c.authority.trim().length < 2) errors.push(`${p}.authority: required`);
    if (typeof c.title !== 'string' || c.title.trim().length < 3) errors.push(`${p}.title: required`);
    if (typeof c.url !== 'string' || !HTTPS_URL_RE.test(c.url)) errors.push(`${p}.url: must be a valid https:// URL`);
    if (typeof c.publishedDate !== 'string' || !DATE_RE.test(c.publishedDate)) {
      errors.push(`${p}.publishedDate: must match YYYY-MM-DD`);
    }
  });
  return citationIds;
}

function validateQuestionCondition(when, path, qIds, isV2, errors) {
  if (!isObj(when) || typeof when.questionId !== 'string' || !when.questionId) {
    errors.push(`${path}: questionId required`);
    return;
  }
  if (isV2 && !qIds.has(when.questionId)) {
    errors.push(`${path}.questionId: unknown question "${when.questionId}"`);
  }
  const hasOp = ['equals', 'in', 'includes', 'gte', 'lte'].some((k) => when[k] !== undefined);
  if (!hasOp) {
    errors.push(`${path}: specify at least one condition (equals, in, includes, gte, lte)`);
  }
}

function validateCitationRef(ref, path, citationIds, enforceKnown, errors) {
  if (typeof ref !== 'string' || !ref.trim()) {
    errors.push(`${path}: required`);
    return;
  }
  if (enforceKnown && !citationIds.has(ref)) {
    errors.push(`${path}: unknown citationRef "${ref}"`);
  }
}

function validateCitedRuleList(list, path, citationIds, enforceKnown, errors) {
  if (!Array.isArray(list)) {
    errors.push(`${path}: must be an array`);
    return;
  }
  const seen = new Set();
  list.forEach((item, idx) => {
    const p = `${path}[${idx}]`;
    if (!isObj(item)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (typeof item.id !== 'string' || !ID_RE.test(item.id)) {
      errors.push(`${p}.id: invalid identifier`);
    } else if (seen.has(item.id)) {
      errors.push(`${p}.id: duplicate id "${item.id}"`);
    } else {
      seen.add(item.id);
    }
    validateLocalized(item.label, `${p}.label`, errors);
    validateCitationRef(item.citationRef, `${p}.citationRef`, citationIds, enforceKnown, errors);
  });
}

function validateDecisionPredicate(pred, path, qIds, calcIds, errors) {
  if (!isObj(pred)) {
    errors.push(`${path}: must be an object`);
    return;
  }
  const targets = ['questionId', 'calculatorId', 'redFlagSeverity'].filter((k) => pred[k] !== undefined);
  if (targets.length !== 1) {
    errors.push(`${path}: specify exactly one of questionId, calculatorId, or redFlagSeverity`);
    return;
  }
  if (pred.questionId !== undefined) {
    if (typeof pred.questionId !== 'string' || !qIds.has(pred.questionId)) {
      errors.push(`${path}.questionId: unknown question "${pred.questionId}"`);
    }
    if (!['equals', 'in', 'includes', 'gte', 'lte'].some((k) => pred[k] !== undefined)) {
      errors.push(`${path}: question predicate requires equals, in, includes, gte, or lte`);
    }
  } else if (pred.calculatorId !== undefined) {
    if (typeof pred.calculatorId !== 'string' || !calcIds.has(pred.calculatorId)) {
      errors.push(`${path}.calculatorId: unknown calculator "${pred.calculatorId}"`);
    }
    if (!['equals', 'gte', 'lte'].some((k) => pred[k] !== undefined)) {
      errors.push(`${path}: calculator predicate requires equals, gte, or lte`);
    }
  } else if (!SEVERITIES.has(pred.redFlagSeverity)) {
    errors.push(`${path}.redFlagSeverity: invalid severity`);
  }
}

function validateV2Extensions(protocol, qIds, citationIds, errors) {
  if (!CATEGORIES.has(protocol.category)) errors.push('category: invalid value for v2 protocol');
  if (!Array.isArray(protocol.clinicalDomains) || protocol.clinicalDomains.length === 0) {
    errors.push('clinicalDomains: non-empty array required for v2 protocol');
  } else {
    protocol.clinicalDomains.forEach((d, idx) => {
      if (typeof d !== 'string' || !SLUG_RE.test(d)) {
        errors.push(`clinicalDomains[${idx}]: must be lowercase kebab-case`);
      }
    });
  }
  if (protocol.summary === undefined) errors.push('summary: required for v2 protocol');

  const er = protocol.emergencyRouting;
  if (!isObj(er)) {
    errors.push('emergencyRouting: object required for v2 protocol');
  } else {
    if (er.emergencyNumber !== '911') errors.push('emergencyRouting.emergencyNumber: must be "911"');
    if (er.infoSanteNumber !== '811') errors.push('emergencyRouting.infoSanteNumber: must be "811"');
    validateLocalized(er.emergencyGuidance, 'emergencyRouting.emergencyGuidance', errors);
    validateLocalized(er.infoSanteGuidance, 'emergencyRouting.infoSanteGuidance', errors);
  }

  const prov = protocol.provenance;
  if (!isObj(prov)) {
    errors.push('provenance: object required for v2 protocol');
  } else {
    if (!CURATION_MODES.has(prov.curationMode)) {
      errors.push('provenance.curationMode: must be "automatically curated; not human verified" or "pharmacist-verified"');
    }
    if (typeof prov.cleanRoomBasis !== 'string' || prov.cleanRoomBasis.trim().length < 5) {
      errors.push('provenance.cleanRoomBasis: required');
    }
    if (!['unverified', 'pharmacist-verified'].includes(prov.humanVerification)) {
      errors.push('provenance.humanVerification: invalid value');
    }
    if (prov.humanVerification === 'unverified' && prov.curationMode !== 'automatically curated; not human verified') {
      errors.push('provenance.curationMode: unverified protocols must use "automatically curated; not human verified"');
    }
    if (prov.humanVerification === 'pharmacist-verified' && protocol.verificationStatus !== 'pharmacist-verified') {
      errors.push('provenance.humanVerification: verified provenance requires verificationStatus "pharmacist-verified"');
    }
    if (typeof prov.lastReviewedAt !== 'string' || !DATE_RE.test(prov.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt: must match YYYY-MM-DD');
    }
  }

  const reg = protocol.regulatoryEligibility;
  if (!isObj(reg)) {
    errors.push('regulatoryEligibility: object required for v2 protocol');
  } else {
    if (typeof reg.framework !== 'string' || reg.framework.trim().length < 2) {
      errors.push('regulatoryEligibility.framework: required');
    }
    validateLocalized(reg.activeLawSummary, 'regulatoryEligibility.activeLawSummary', errors);
    validateCitedRuleList(reg.prerequisites, 'regulatoryEligibility.prerequisites', citationIds, true, errors);
    validateCitedRuleList(reg.legalExclusions, 'regulatoryEligibility.legalExclusions', citationIds, true, errors);
    if (!Array.isArray(reg.documentationRequired) || reg.documentationRequired.length === 0) {
      errors.push('regulatoryEligibility.documentationRequired: non-empty array required');
    } else {
      reg.documentationRequired.forEach((d, idx) => validateLocalized(d, `regulatoryEligibility.documentationRequired[${idx}]`, errors));
    }
    if (typeof reg.physicianCommunicationRequired !== 'boolean') {
      errors.push('regulatoryEligibility.physicianCommunicationRequired: boolean required');
    }
    if (reg.regulatoryNotes !== undefined) {
      validateLocalized(reg.regulatoryNotes, 'regulatoryEligibility.regulatoryNotes', errors);
    }
  }

  const calcIds = new Set();
  if (protocol.clinicalCalculators !== undefined) {
    if (!Array.isArray(protocol.clinicalCalculators)) {
      errors.push('clinicalCalculators: must be an array');
    } else {
      protocol.clinicalCalculators.forEach((calc, idx) => {
        const p = `clinicalCalculators[${idx}]`;
        if (!isObj(calc)) {
          errors.push(`${p}: must be an object`);
          return;
        }
        if (typeof calc.id !== 'string' || !ID_RE.test(calc.id)) {
          errors.push(`${p}.id: invalid identifier`);
        } else if (calcIds.has(calc.id)) {
          errors.push(`${p}.id: duplicate calculator id "${calc.id}"`);
        } else {
          calcIds.add(calc.id);
        }
        validateLocalized(calc.name, `${p}.name`, errors);
        validateLocalized(calc.description, `${p}.description`, errors);
        validateCitationRef(calc.citationRef, `${p}.citationRef`, citationIds, true, errors);
        if (!Array.isArray(calc.items) || calc.items.length === 0) {
          errors.push(`${p}.items: non-empty array required`);
        } else {
          const itemIds = new Set();
          calc.items.forEach((item, j) => {
            const ip = `${p}.items[${j}]`;
            if (!isObj(item)) {
              errors.push(`${ip}: must be an object`);
              return;
            }
            if (typeof item.id !== 'string' || !ID_RE.test(item.id)) errors.push(`${ip}.id: invalid identifier`);
            else if (itemIds.has(item.id)) errors.push(`${ip}.id: duplicate item id "${item.id}"`);
            else itemIds.add(item.id);
            if (typeof item.questionId !== 'string' || !qIds.has(item.questionId)) {
              errors.push(`${ip}.questionId: unknown question "${item.questionId}"`);
            }
            if (
              isObj(item.when)
              && typeof item.when.questionId === 'string'
              && typeof item.questionId === 'string'
              && item.when.questionId !== item.questionId
            ) {
              errors.push(`${ip}.when.questionId: must match item.questionId "${item.questionId}"`);
            }
            validateLocalized(item.label, `${ip}.label`, errors);
            if (typeof item.points !== 'number' || !Number.isFinite(item.points)) {
              errors.push(`${ip}.points: finite number required`);
            }
            validateQuestionCondition(item.when, `${ip}.when`, qIds, true, errors);
          });
        }
        if (!Array.isArray(calc.bands) || calc.bands.length === 0) {
          errors.push(`${p}.bands: non-empty array required`);
        } else {
          const bandIds = new Set();
          calc.bands.forEach((band, j) => {
            const bp = `${p}.bands[${j}]`;
            if (!isObj(band)) {
              errors.push(`${bp}: must be an object`);
              return;
            }
            if (typeof band.id !== 'string' || !ID_RE.test(band.id)) errors.push(`${bp}.id: invalid identifier`);
            else if (bandIds.has(band.id)) errors.push(`${bp}.id: duplicate band id "${band.id}"`);
            else bandIds.add(band.id);
            if (typeof band.minScore !== 'number' || typeof band.maxScore !== 'number' || band.minScore > band.maxScore) {
              errors.push(`${bp}: valid minScore <= maxScore required`);
            }
            validateLocalized(band.label, `${bp}.label`, errors);
            validateLocalized(band.recommendation, `${bp}.recommendation`, errors);
          });
        }
      });
    }
  }

  if (!Array.isArray(protocol.decisionTree) || protocol.decisionTree.length === 0) {
    errors.push('decisionTree: non-empty array required for v2 protocol');
  } else {
    const nodeIds = new Set();
    protocol.decisionTree.forEach((node, idx) => {
      const p = `decisionTree[${idx}]`;
      if (!isObj(node)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof node.id !== 'string' || !ID_RE.test(node.id)) {
        errors.push(`${p}.id: invalid identifier`);
      } else if (nodeIds.has(node.id)) {
        errors.push(`${p}.id: duplicate decision node "${node.id}"`);
      } else {
        nodeIds.add(node.id);
      }
      if (!Number.isInteger(node.priority) || node.priority < 1 || node.priority > 1000) {
        errors.push(`${p}.priority: integer 1..1000 required`);
      }
      if (!DECISION_OUTCOMES.has(node.outcome)) errors.push(`${p}.outcome: invalid outcome`);
      validateLocalized(node.label, `${p}.label`, errors);
      validateLocalized(node.rationale, `${p}.rationale`, errors);
      validateCitationRef(node.citationRef, `${p}.citationRef`, citationIds, true, errors);
      if (!isObj(node.when)) {
        errors.push(`${p}.when: object required`);
      } else {
        const hasFallback = node.when.fallback === true;
        const hasAll = Array.isArray(node.when.all) && node.when.all.length > 0;
        const hasAny = Array.isArray(node.when.any) && node.when.any.length > 0;
        if (!hasFallback && !hasAll && !hasAny) {
          errors.push(`${p}.when: specify fallback: true, non-empty all[], or non-empty any[]`);
        }
        if (Array.isArray(node.when.all)) {
          node.when.all.forEach((pred, j) => validateDecisionPredicate(pred, `${p}.when.all[${j}]`, qIds, calcIds, errors));
        }
        if (Array.isArray(node.when.any)) {
          node.when.any.forEach((pred, j) => validateDecisionPredicate(pred, `${p}.when.any[${j}]`, qIds, calcIds, errors));
        }
      }
    });
  }

  if (!Array.isArray(protocol.therapeuticOptions)) {
    errors.push('therapeuticOptions: must be an array for v2 protocol');
  } else {
    const thIds = new Set();
    protocol.therapeuticOptions.forEach((opt, idx) => {
      const p = `therapeuticOptions[${idx}]`;
      if (!isObj(opt)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof opt.id !== 'string' || !ID_RE.test(opt.id)) {
        errors.push(`${p}.id: invalid identifier`);
      } else if (thIds.has(opt.id)) {
        errors.push(`${p}.id: duplicate id "${opt.id}"`);
      } else {
        thIds.add(opt.id);
      }
      if (!THERAPY_LINES.has(opt.line)) errors.push(`${p}.line: invalid line`);
      if (!POPULATIONS.has(opt.population)) errors.push(`${p}.population: invalid population`);
      if (typeof opt.medicationInn !== 'string' || opt.medicationInn.trim().length < 2) {
        errors.push(`${p}.medicationInn: required`);
      }
      if (typeof opt.route !== 'string' || opt.route.trim().length < 2) {
        errors.push(`${p}.route: required`);
      }
      validateLocalized(opt.regimen, `${p}.regimen`, errors);
      validateLocalized(opt.duration, `${p}.duration`, errors);
      if (opt.maxDose !== undefined) validateLocalized(opt.maxDose, `${p}.maxDose`, errors);
      if (opt.cautions !== undefined) validateLocalized(opt.cautions, `${p}.cautions`, errors);
      validateCitationRef(opt.citationRef, `${p}.citationRef`, citationIds, true, errors);
    });
  }

  validateCitedRuleList(protocol.nonPharmacologic, 'nonPharmacologic', citationIds, true, errors);

  if (!Array.isArray(protocol.followUpPlan)) {
    errors.push('followUpPlan: must be an array for v2 protocol');
  } else {
    const fuIds = new Set();
    protocol.followUpPlan.forEach((fu, idx) => {
      const p = `followUpPlan[${idx}]`;
      if (!isObj(fu)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof fu.id !== 'string' || !ID_RE.test(fu.id)) {
        errors.push(`${p}.id: invalid identifier`);
      } else if (fuIds.has(fu.id)) {
        errors.push(`${p}.id: duplicate id "${fu.id}"`);
      } else {
        fuIds.add(fu.id);
      }
      validateLocalized(fu.timeframe, `${p}.timeframe`, errors);
      validateLocalized(fu.criteria, `${p}.criteria`, errors);
      validateLocalized(fu.actionIfNotImproved, `${p}.actionIfNotImproved`, errors);
      validateCitationRef(fu.citationRef, `${p}.citationRef`, citationIds, true, errors);
    });
  }

  if (protocol.externalCatalogRefs !== undefined) {
    if (!Array.isArray(protocol.externalCatalogRefs)) {
      errors.push('externalCatalogRefs: must be an array');
    } else {
      protocol.externalCatalogRefs.forEach((refId, idx) => {
        if (typeof refId !== 'string' || !ID_RE.test(refId)) {
          errors.push(`externalCatalogRefs[${idx}]: invalid catalog reference id`);
        }
      });
    }
  }
}

/**
 * Validate a clinical protocol object against the Pharmasoins v1/v2 schema and PII guards.
 */
export function validateClinicalProtocol(protocol) {
  const errors = [];
  if (!isObj(protocol)) return { ok: false, errors: ['protocol must be an object'] };

  if (!PROTOCOL_SCHEMAS.has(protocol.schemaVersion)) {
    errors.push(`schemaVersion must be ${PROTOCOL_SCHEMA_VERSION} or ${PROTOCOL_V2_SCHEMA_VERSION}`);
  }
  const isV2 = protocol.schemaVersion === PROTOCOL_V2_SCHEMA_VERSION;

  if (typeof protocol.id !== 'string' || !SLUG_RE.test(protocol.id)) {
    errors.push('id: must be a lowercase kebab-case slug');
  }
  validateLocalized(protocol.title, 'title', errors);
  if (!FRAMEWORKS.has(protocol.framework)) errors.push('framework: invalid value');
  if (!PROTOCOL_STATUSES.has(protocol.verificationStatus)) errors.push('verificationStatus: invalid value');
  if (typeof protocol.effectiveDate !== 'string' || !DATE_RE.test(protocol.effectiveDate)) {
    errors.push('effectiveDate: must match YYYY-MM-DD');
  }
  if (protocol.summary !== undefined) validateLocalized(protocol.summary, 'summary', errors);
  const citationIds = validateCitations(protocol.citations, 'citations', errors, isV2);

  const qIds = new Set();
  if (!Array.isArray(protocol.intakeQuestions)) {
    errors.push('intakeQuestions: must be an array');
  } else {
    protocol.intakeQuestions.forEach((q, idx) => {
      const p = `intakeQuestions[${idx}]`;
      if (!isObj(q) || typeof q.id !== 'string' || !ID_RE.test(q.id)) {
        errors.push(`${p}.id: invalid identifier`);
        return;
      }
      if (qIds.has(q.id)) errors.push(`${p}.id: duplicate question id "${q.id}"`);
      qIds.add(q.id);
      if (!QUESTION_TYPES.has(q.type)) errors.push(`${p}.type: invalid question type`);
      validateLocalized(q.label, `${p}.label`, errors);
      if ((q.type === 'single-select' || q.type === 'multi-select') && (!Array.isArray(q.options) || q.options.length === 0)) {
        errors.push(`${p}.options: non-empty options array required for ${q.type}`);
      }
      if (Array.isArray(q.options)) {
        q.options.forEach((opt, j) => {
          if (!isObj(opt) || typeof opt.value !== 'string' || !opt.value.trim()) {
            errors.push(`${p}.options[${j}].value: required`);
          }
          validateLocalized(opt?.label, `${p}.options[${j}].label`, errors);
        });
      }
    });
  }

  if (!Array.isArray(protocol.redFlags)) {
    errors.push('redFlags: must be an array');
  } else {
    const rfCodes = new Set();
    protocol.redFlags.forEach((rf, idx) => {
      const p = `redFlags[${idx}]`;
      if (!isObj(rf)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof rf.code !== 'string' || !SLUG_RE.test(rf.code)) errors.push(`${p}.code: must be kebab-case`);
      else if (rfCodes.has(rf.code)) errors.push(`${p}.code: duplicate redFlag code "${rf.code}"`);
      else rfCodes.add(rf.code);
      if (!SEVERITIES.has(rf.severity)) errors.push(`${p}.severity: invalid severity`);
      validateLocalized(rf.label, `${p}.label`, errors);
      validateQuestionCondition(rf.when, `${p}.when`, qIds, isV2, errors);
      validateCitationRef(rf.citationRef, `${p}.citationRef`, citationIds, isV2, errors);
    });
  }

  if (!Array.isArray(protocol.pl67Checklist)) {
    errors.push('pl67Checklist: must be an array');
  } else if (isV2) {
    const chkIds = new Set();
    protocol.pl67Checklist.forEach((item, idx) => {
      const p = `pl67Checklist[${idx}]`;
      if (!isObj(item) || typeof item.id !== 'string' || !ID_RE.test(item.id)) errors.push(`${p}.id: invalid`);
      else if (chkIds.has(item.id)) errors.push(`${p}.id: duplicate id "${item.id}"`);
      else chkIds.add(item.id);
      validateLocalized(item?.label, `${p}.label`, errors);
      if (item?.citationRef !== undefined) validateCitationRef(item.citationRef, `${p}.citationRef`, citationIds, true, errors);
    });
  }

  if (!Array.isArray(protocol.actionTemplates)) {
    errors.push('actionTemplates: must be an array');
  } else if (isV2) {
    const tplIds = new Set();
    protocol.actionTemplates.forEach((item, idx) => {
      const p = `actionTemplates[${idx}]`;
      if (!isObj(item) || typeof item.id !== 'string' || !ID_RE.test(item.id)) errors.push(`${p}.id: invalid`);
      else if (tplIds.has(item.id)) errors.push(`${p}.id: duplicate id "${item.id}"`);
      else tplIds.add(item.id);
      validateLocalized(item?.label, `${p}.label`, errors);
    });
  }

  if (isV2) {
    validateV2Extensions(protocol, qIds, citationIds, errors);
  }

  scanStringsForPii(protocol, 'protocol', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a RAMQ billing code catalog against the Pharmasoins v1 schema and PII guards.
 */
export function validateRamqCodeCatalog(catalog) {
  const errors = [];
  if (!isObj(catalog)) return { ok: false, errors: ['catalog must be an object'] };
  if (catalog.schemaVersion !== RAMQ_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${RAMQ_SCHEMA_VERSION}`);
  }
  if (typeof catalog.updatedAt !== 'string' || !DATE_RE.test(catalog.updatedAt)) {
    errors.push('updatedAt: must match YYYY-MM-DD');
  }
  if (!Array.isArray(catalog.codes) || catalog.codes.length === 0) {
    errors.push('codes: non-empty array required');
  } else {
    const seen = new Set();
    catalog.codes.forEach((entry, idx) => {
      const p = `codes[${idx}]`;
      if (!isObj(entry)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof entry.code !== 'string' || !RAMQ_CODE_RE.test(entry.code)) {
        errors.push(`${p}.code: invalid code format`);
      } else if (seen.has(entry.code)) {
        errors.push(`${p}.code: duplicate code "${entry.code}"`);
      } else {
        seen.add(entry.code);
      }
      if (typeof entry.category !== 'string' || entry.category.trim().length < 2) {
        errors.push(`${p}.category: required`);
      }
      validateLocalized(entry.label, `${p}.label`, errors, 200);
      validateLocalized(entry.summary, `${p}.summary`, errors, 600);
      if (!RAMQ_STATUSES.has(entry.verificationStatus)) {
        errors.push(`${p}.verificationStatus: invalid value`);
      }
      if (typeof entry.effectiveDate !== 'string' || !DATE_RE.test(entry.effectiveDate)) {
        errors.push(`${p}.effectiveDate: must match YYYY-MM-DD`);
      }
      if (!Array.isArray(entry.conditions)) errors.push(`${p}.conditions: array required`);
      else if (entry.conditions.some((item) => typeof item !== 'string' || !item.trim())) {
        errors.push(`${p}.conditions: items must be non-empty strings`);
      }
      if (!Array.isArray(entry.exclusions)) errors.push(`${p}.exclusions: array required`);
      else if (entry.exclusions.some((item) => typeof item !== 'string' || !item.trim())) {
        errors.push(`${p}.exclusions: items must be non-empty strings`);
      }
      if (entry.inn !== undefined && (typeof entry.inn !== 'string' || entry.inn.trim().length < 2 || entry.inn.length > 200)) {
        errors.push(`${p}.inn: must be a non-empty string (2..200 chars)`);
      }
      if (entry.therapeuticClass !== undefined && (typeof entry.therapeuticClass !== 'string' || entry.therapeuticClass.trim().length < 2 || entry.therapeuticClass.length > 200)) {
        errors.push(`${p}.therapeuticClass: must be a non-empty string (2..200 chars)`);
      }
      if (entry.ramqAppendix !== undefined && (typeof entry.ramqAppendix !== 'string' || entry.ramqAppendix.trim().length < 1 || entry.ramqAppendix.length > 120)) {
        errors.push(`${p}.ramqAppendix: must be a non-empty string (1..120 chars)`);
      }
      if (entry.dinList !== undefined) {
        if (!Array.isArray(entry.dinList)) {
          errors.push(`${p}.dinList: must be an array of 8-digit DIN strings`);
        } else {
          entry.dinList.forEach((din, dIdx) => {
            if (typeof din !== 'string' || !DIN_RE.test(din)) {
              errors.push(`${p}.dinList[${dIdx}]: must be an 8-digit DIN string`);
            }
          });
        }
      }
      if (entry.recognizedIndication !== undefined) {
        validateLocalized(entry.recognizedIndication, `${p}.recognizedIndication`, errors, 2000);
      }
      if (entry.initialDurationMonths !== undefined && entry.initialDurationMonths !== null) {
        if (!Number.isInteger(entry.initialDurationMonths) || entry.initialDurationMonths < 1 || entry.initialDurationMonths > 120) {
          errors.push(`${p}.initialDurationMonths: must be a positive integer (1..120) or null`);
        }
      }
      if (entry.renewalCriteria !== undefined && entry.renewalCriteria !== null) {
        validateLocalized(entry.renewalCriteria, `${p}.renewalCriteria`, errors, 2000);
      }
      if (entry.relatedProtocolIds !== undefined) {
        if (!Array.isArray(entry.relatedProtocolIds)) {
          errors.push(`${p}.relatedProtocolIds: must be an array of kebab-case strings`);
        } else {
          entry.relatedProtocolIds.forEach((pid, rIdx) => {
            if (typeof pid !== 'string' || !SLUG_RE.test(pid)) {
              errors.push(`${p}.relatedProtocolIds[${rIdx}]: must be lowercase kebab-case`);
            }
          });
        }
      }
      if (entry.sourceDocumentDate !== undefined && !isValidIsoDate(entry.sourceDocumentDate)) {
        errors.push(`${p}.sourceDocumentDate: must be a valid YYYY-MM-DD date`);
      }
      validateCitations(entry.citations, `${p}.citations`, errors);
      if (Array.isArray(entry.citations)) {
        entry.citations.forEach((c, cIdx) => {
          if (isObj(c) && typeof c.url === 'string' && HTTPS_URL_RE.test(c.url) && isForbiddenCitationUrl(c.url)) {
            errors.push(`${p}.citations[${cIdx}].url: forbidden or non-public URL host`);
          }
        });
      }
    });
  }
  scanStringsForPii(catalog, 'ramqCatalog', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Filter intake questions deterministically using age/sex showWhen rules.
 */
export function filterIntakeQuestions(protocol, patientContext = {}) {
  const questions = Array.isArray(protocol?.intakeQuestions) ? protocol.intakeQuestions : [];
  const age = typeof patientContext.age === 'number' && Number.isFinite(patientContext.age)
    ? patientContext.age
    : null;
  const sex = typeof patientContext.sex === 'string' ? patientContext.sex : null;

  return questions.filter((q) => {
    const rule = q?.showWhen;
    if (!rule) return true;
    if (typeof rule.ageMin === 'number' && (age === null || age < rule.ageMin)) return false;
    if (typeof rule.ageMax === 'number' && (age === null || age > rule.ageMax)) return false;
    if (Array.isArray(rule.sex) && (!sex || !rule.sex.includes(sex))) return false;
    return true;
  });
}

function matchesCondition(when, answer) {
  if (answer === undefined || answer === null || answer === '') return false;
  if (typeof answer === 'number' && !Number.isFinite(answer)) return false;
  if (when.equals !== undefined && answer !== when.equals) return false;
  if (Array.isArray(when.in) && !when.in.includes(answer)) return false;
  if (when.includes !== undefined && (!Array.isArray(answer) || !answer.includes(when.includes))) return false;
  if (typeof when.gte === 'number' && (typeof answer !== 'number' || !Number.isFinite(answer) || answer < when.gte)) return false;
  if (typeof when.lte === 'number' && (typeof answer !== 'number' || !Number.isFinite(answer) || answer > when.lte)) return false;
  return true;
}

function matchesNumeric(when, num) {
  if (typeof num !== 'number' || !Number.isFinite(num)) return false;
  if (when.equals !== undefined && num !== when.equals) return false;
  if (typeof when.gte === 'number' && num < when.gte) return false;
  if (typeof when.lte === 'number' && num > when.lte) return false;
  return true;
}

/**
 * Deterministically evaluate red flags triggered by structured patient/pharmacist answers.
 */
export function evaluateProtocolRedFlags(protocol, answers = {}) {
  const redFlags = Array.isArray(protocol?.redFlags) ? protocol.redFlags : [];
  const triggered = [];
  for (const rf of redFlags) {
    if (!rf?.when?.questionId) continue;
    const answer = answers[rf.when.questionId];
    if (matchesCondition(rf.when, answer)) {
      triggered.push({
        code: rf.code,
        severity: rf.severity,
        label: rf.label,
        triggeredBy: rf.when.questionId,
        citationRef: rf.citationRef,
      });
    }
  }
  return triggered;
}

/**
 * Deterministically compute clinical calculator scores and matching risk/action bands.
 */
export function evaluateProtocolCalculators(protocol, answers = {}) {
  const calculators = Array.isArray(protocol?.clinicalCalculators) ? protocol.clinicalCalculators : [];
  const results = {};
  for (const calc of calculators) {
    if (!calc?.id) continue;
    let score = 0;
    const matchedItems = [];
    for (const item of calc.items ?? []) {
      const answer = answers[item.questionId];
      if (matchesCondition(item.when, answer)) {
        score += item.points;
        matchedItems.push({ id: item.id, questionId: item.questionId, points: item.points, label: item.label });
      }
    }
    const band = (calc.bands ?? []).find((b) => score >= b.minScore && score <= b.maxScore) ?? null;
    results[calc.id] = {
      id: calc.id,
      name: calc.name,
      score,
      matchedItems,
      band,
    };
  }
  return results;
}

function matchesDecisionPredicate(pred, answers, calcResults, redFlags) {
  if (!isObj(pred)) return false;
  if (pred.questionId !== undefined) return matchesCondition(pred, answers[pred.questionId]);
  if (pred.calculatorId !== undefined) return matchesNumeric(pred, calcResults[pred.calculatorId]?.score);
  if (pred.redFlagSeverity !== undefined) return redFlags.some((rf) => rf.severity === pred.redFlagSeverity);
  return false;
}

/**
 * Deterministically evaluate red flags, calculators, and prioritized decision-tree branches.
 */
export function evaluateProtocolDecisionTree(protocol, answers = {}) {
  const redFlags = evaluateProtocolRedFlags(protocol, answers);
  const calculators = evaluateProtocolCalculators(protocol, answers);
  const nodes = Array.isArray(protocol?.decisionTree) ? [...protocol.decisionTree] : [];
  nodes.sort((a, b) => (a.priority ?? 1000) - (b.priority ?? 1000));

  const matchedDecisions = [];
  for (const node of nodes) {
    const when = node?.when;
    if (!isObj(when)) continue;
    let matched = false;
    if (when.fallback === true) {
      matched = true;
    } else {
      const hasAll = Array.isArray(when.all) && when.all.length > 0;
      const hasAny = Array.isArray(when.any) && when.any.length > 0;
      const allOk = !hasAll || when.all.every((p) => matchesDecisionPredicate(p, answers, calculators, redFlags));
      const anyOk = !hasAny || when.any.some((p) => matchesDecisionPredicate(p, answers, calculators, redFlags));
      matched = (hasAll || hasAny) && allOk && anyOk;
    }
    if (matched) {
      matchedDecisions.push({
        id: node.id,
        priority: node.priority,
        outcome: node.outcome,
        label: node.label,
        rationale: node.rationale,
        citationRef: node.citationRef,
      });
    }
  }

  return {
    redFlags,
    calculators,
    matchedDecisions,
    primaryDecision: matchedDecisions[0] ?? null,
  };
}
