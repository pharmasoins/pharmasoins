// Zero-PII Clinical Workflow AI Assistance for Tech/ATP & Pharmacist Stages.
// Every exported entry point scrubs identifying data via scrubClinicalPayloadForAi()
// and scrubTextForAi() before any outbound CQL Canada (direct.api.cql.ca) call or local fallback synthesis.

import {
  AI_PRIVACY_NOTICE,
  scrubTextForAi,
  scrubClinicalPayloadForAi,
  extractBannedTokens,
  sanitizeImages,
  parseClinicalTextOffline,
  computeClinicalReasoningEffort,
  invokeClinicalAi,
  localAiMeta,
  detectConsultationTopic,
  gatherCandidateCatalogReferences,
  languageNameFor,
  buildPatientLanguageContextRule,
  deriveFallbackTechSignals,
  ageToFiveYearBand,
} from './ai-clinical.mjs';
import {
  AQPP_DISCLAIMER,
  buildCompactDecisionTreeGuidance,
  matchAqppClaimabilityRules,
} from './aqpp-claimability-data.mjs';
import { SUPPORTED_LOCALES, translateProtocolQaItem } from './cou-questions-i18n.mjs';
import { fetchClinicalKnowledgeContext } from './dkg-rag.mjs';
import { buildClinicalDocAiInstruction } from './clinical-docs.mjs';
import { buildGroundingTraceAllowlist, validateGroundedClinicalOutput } from './clinical-output-validator.mjs';

export { parseClinicalTextOffline, sanitizeImages };

const VALID_TEMPLATES = new Set(['soap', 'soapier', 'plan-de-soins', 'dap', 'condition-mineure', 'ajustement']);

/**
 * Remove internal knowledge-graph / MCP naming before returning text to users.
 */
export function stripInternalRagMentions(value, locale = 'fr') {
  const text = String(value ?? '');
  if (!text) return '';
  const isEn = locale === 'en';
  const replacement = isEn ? 'Quebec clinical protocols' : 'protocoles cliniques du Québec';
  const leadReplacement = isEn ? 'per clinical protocols' : 'selon les protocoles cliniques du Québec';
  return text
    .replace(/(?:selon|d['’]après|via|issu(?:e|s)?\s+de)\s+(?:le\s+|la\s+|l['’])?(?:Pharmasoins\s+MCP|MCP\s+Pharmasoins|DKG\s+clinique|protocoles?\s+DKG\s+Pharmasoins|Pharmasoins\s+DKG)\b/gi, leadReplacement)
    .replace(/\b(?:Pharmasoins\s+MCP|MCP\s+Pharmasoins|DKG\s+clinique|protocoles?\s+DKG\s+Pharmasoins|Pharmasoins\s+DKG)\b/gi, replacement)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Normalize a safe approximate age bracket (5-year band only — never exact DOB) for natural prose.
 */
function formatApproxAgeBracket(ageBand, locale = 'fr') {
  const raw = cleanLine(ageBand ?? '', 32).replace(/\s*[-–]\s*/g, '–');
  if (!raw) return '';
  const isEn = locale === 'en';
  if (/^\d{1,2}–\d{1,3}$/.test(raw) || /^\d{1,2}\+$/.test(raw)) {
    return isEn ? `${raw} yrs` : `${raw} ans`;
  }
  if (isEn) return raw.replace(/\bans\b/gi, 'yrs');
  return raw.replace(/\b(?:yrs?|years?)\b/gi, 'ans');
}

/**
 * Build a natural, de-identified patient reference ("Patiente (55–59 ans)" / "Patient (60–64 ans)")
 * using biological sex and coarse 5-year age band only (Law 25 safe — never exact DOB or name).
 */
export function formatNaturalPatientRef({ sex = '', ageBand = '', locale = 'fr', includeAge = true } = {}) {
  const isEn = locale === 'en';
  const sx = String(sex ?? '').trim().toLowerCase();
  const isFemale = sx === 'female' || sx === 'f' || sx === 'femme';
  const isMale = sx === 'male' || sx === 'm' || sx === 'h' || sx === 'homme';
  const ageText = includeAge ? formatApproxAgeBracket(ageBand, locale) : '';
  if (isEn) {
    const noun = isFemale ? 'Female patient' : (isMale ? 'Male patient' : 'Patient');
    return ageText ? `${noun} (${ageText})` : noun;
  }
  const noun = isFemale ? 'Patiente' : 'Patient';
  return ageText ? `${noun} (${ageText})` : noun;
}

/**
 * Replace robotic bracketed placeholders (`[Patient]`, `[PATIENT]`, `[NOM]`) with natural
 * `Patiente` / `Patient` wording (with proper French gender agreement and optional approx. age in headers).
 */
export function replaceBracketedPatientTokens(value, { sex = '', ageBand = '', locale = 'fr' } = {}) {
  const raw = String(value ?? '');
  if (!raw) return '';
  const isEn = locale === 'en';
  const sx = String(sex ?? '').trim().toLowerCase();
  const isFemale = sx === 'female' || sx === 'f' || sx === 'femme';
  const headerRef = formatNaturalPatientRef({ sex, ageBand, locale, includeAge: true });
  const capNoun = isEn ? 'Patient' : (isFemale ? 'Patiente' : 'Patient');
  const lowNoun = isEn ? 'patient' : (isFemale ? 'patiente' : 'patient');
  const TOKEN_RE = /\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi;

  let out = raw;
  // Upgrade header-line bracketed token (e.g., "NOTE ... — [Patient]") to include approx. age if not already present.
  out = out.replace(
    /^(.*?(?:—|-|:)\s*)\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\](.*)$/im,
    (full, before, after) => {
      const hasAgeAlready = Boolean(ageBand) && /\b\d{1,2}\s*[-–]\s*\d{1,3}|\b\d{1,2}\+/.test(after);
      return `${before}${hasAgeAlready ? capNoun : headerRef}${after}`;
    },
  );
  if (!isEn && isFemale) {
    out = out
      .replace(/\bchez\s+le\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'chez la patiente')
      .replace(/\bdu\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'de la patiente')
      .replace(/\bau\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'à la patiente')
      .replace(/\ble\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'la patiente')
      .replace(/\b(?:la|de\s+la|à\s+la|chez\s+la)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, (m) => m.replace(TOKEN_RE, 'patiente'));
  } else if (!isEn) {
    out = out.replace(
      /\b(le|la|du|de\s+la|au|à\s+la|chez\s+le|chez\s+la)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi,
      (_, art) => `${art} ${lowNoun}`,
    );
  } else {
    out = out.replace(
      /\b(the|for\s+the|with\s+the|to\s+the)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi,
      (_, art) => `${art} ${lowNoun}`,
    );
  }
  out = out.replace(TOKEN_RE, capNoun);
  return out;
}
const ACT_LABELS = {
  consultation: 'Consultation pharmacien',
  adaptation: 'Ajustement / modification de thérapie',
  prolongation: 'Prolongation d’ordonnance',
  'minor-ailment': 'Condition mineure / prophylaxie',
  'otc-recommendation': 'Recommandation MVL / mesures non pharm.',
  referral: 'Orientation / référence médicale',
  vaccination: 'Évaluation / administration vaccinale',
  other: 'Autre acte clinique',
};
const VALID_ACT_TYPES = new Set(Object.keys(ACT_LABELS));
const FOLLOWUP_TYPES = new Set(['suivi-clinique', 'vaccination', 'labo', 'autre']);

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Only the coarse 5-year age band is ever forwarded to the model. Exact age and date of birth
 * stay on the device; `scrubbed.ageBand` is produced by the shared privacy pipeline.
 */
function safeAgeBand(metricsSrc, scrubbed) {
  const band = String(scrubbed?.ageBand ?? '').trim();
  if (band) return band;
  return ageToFiveYearBand(metricsSrc?.ageBand ?? metricsSrc?.ageYears ?? metricsSrc?.age);
}

/**
 * Propagates a Canadian AI gateway outage to the caller so the API layer can answer 503/429
 * instead of silently serving a local protocol answer as if the model had run.
 */
function aiUnavailableField(aiRes) {
  return {
    ...(aiRes?.aiUnavailable ? { aiUnavailable: aiRes.aiUnavailable } : {}),
  };
}

function strictFiniteNum(val, { positive = false, min = -Infinity, max = Infinity } = {}) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const n = Number(typeof val === 'string' ? val.replace(',', '.') : val);
  if (!Number.isFinite(n)) return null;
  if (positive && n <= 0) return null;
  if (n < min || n > max) return null;
  return n;
}

function cleanLine(val, max = 300) {
  return String(val ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(val, max = 20_000) {
  return String(val ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function fold(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

// Scrub identifiers on each line while preserving the clinical note's line breaks.
export function scrubMultilineText(value, max = 20_000, bannedTokens = []) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => scrubTextForAi(line, max, bannedTokens))
    .join('\n')
    .slice(0, max);
}

export function sanitizeExtraContext(input = {}, scrubbed, bannedTokens = []) {
  const src = isObj(input) ? input : {};
  const clin = isObj(src.clinical) ? src.clinical : {};
  const evalObj = isObj(src.evaluation) ? src.evaluation : (isObj(clin.evaluation) ? clin.evaluation : {});
  const intObj = isObj(src.intervention) ? src.intervention : (isObj(clin.intervention) ? clin.intervention : {});
  const docObj = isObj(src.documentation) ? src.documentation : (isObj(clin.documentation) ? clin.documentation : {});

  const metricsSrc = isObj(src.metrics) ? src.metrics : {};
  const safeMetrics = {
    ageBand: safeAgeBand(metricsSrc, scrubbed),
    bmi: strictFiniteNum(metricsSrc.bmi?.value ?? metricsSrc.bmi, { min: 5, max: 120 }),
    egfr: strictFiniteNum(
      metricsSrc.egfrCkdEpi?.value ?? metricsSrc.dfge?.value ?? metricsSrc.egfr?.value ?? metricsSrc.egfr,
      { min: 1, max: 250 },
    ),
    crcl: strictFiniteNum(metricsSrc.clcr?.value ?? metricsSrc.crcl?.value ?? metricsSrc.crcl, { min: 1, max: 300 }),
    frs10Pct: strictFiniteNum(
      metricsSrc.frs?.score ?? metricsSrc.frs10?.riskPct ?? metricsSrc.frs10Pct,
      { min: 0, max: 100 },
    ),
  };

  const rawNotes = src.notes ?? clin.notes ?? src.techNotes ?? clin.techNotes;
  const notesArr = Array.isArray(rawNotes)
    ? rawNotes.slice(-6).map((n) => scrubTextForAi(n?.text ?? n, 300, bannedTokens)).filter(Boolean)
    : (typeof rawNotes === 'string' && rawNotes.trim()
        ? [scrubTextForAi(rawNotes, 800, bannedTokens)].filter(Boolean)
        : []);
  const rawTemplate = String(src.template ?? src.requestedTemplate ?? clin.template ?? evalObj.template ?? '').trim();

  return {
    template: VALID_TEMPLATES.has(rawTemplate) ? rawTemplate : 'soap',
    subjectiveSummary: scrubTextForAi(
      src.subjectiveSummary ?? clin.subjectiveSummary ?? evalObj.subjectiveSummary ?? '',
      1200,
      bannedTokens,
    ),
    evalNotes: scrubTextForAi(src.evalNotes ?? evalObj.assessment ?? '', 2500, bannedTokens),
    conditionsText: scrubTextForAi(src.conditions ?? evalObj.conditions ?? '', 800, bannedTokens),
    medsText: scrubTextForAi(src.meds ?? evalObj.meds ?? '', 800, bannedTokens),
    interventionNotes: scrubTextForAi(src.interventionNotes ?? intObj.summary ?? '', 2000, bannedTokens),
    interventionPatientSummary: scrubTextForAi(src.existingPatientSummary ?? intObj.patientSummary ?? '', 1200, bannedTokens),
    interventionActType: cleanLine(src.actType ?? intObj.actType ?? '', 60),
    selectedPlan: Array.isArray(src.selectedPlan)
      ? src.selectedPlan.slice(0, 8).map((p) => scrubTextForAi(p?.label ?? p, 160, bannedTokens)).filter(Boolean)
      : [],
    decisionHeadline: scrubTextForAi(src.decisionHeadline ?? '', 160, bannedTokens),
    finalNoteExisting: scrubMultilineText(
      src.finalNoteExisting ?? src.finalizedNote ?? src.finalNote ?? src.existingNote ?? docObj.finalNote ?? intObj.finalizedNote ?? '',
      4000,
      bannedTokens,
    ),
    notes: notesArr,
    metrics: safeMetrics,
    followUpsCount: Array.isArray(src.followUps) ? src.followUps.length : 0,
  };
}

export function sanitizePreviousAnalysis(raw, bannedTokens = []) {
  if (!isObj(raw)) return null;
  const triage = cleanLine(raw.triage ?? '', 40);
  const headline = scrubTextForAi(raw.headline ?? '', 120, bannedTokens);
  const rationale = scrubTextForAi(raw.rationale ?? '', 220, bannedTokens);
  const attentionPoints = Array.isArray(raw.attentionPoints)
    ? raw.attentionPoints.slice(0, 3).map((x) => scrubTextForAi(x, 120, bannedTokens)).filter(Boolean)
    : [];
  const claimabilityRule = cleanLine(raw.claimabilityRule ?? '', 60);
  const claimabilityStatus = cleanLine(raw.claimabilityStatus ?? '', 40);
  const planLabels = Array.isArray(raw.planLabels)
    ? raw.planLabels.slice(0, 5).map((x) => scrubTextForAi(x, 110, bannedTokens)).filter(Boolean)
    : [];
  const clarificationSnapshot = scrubMultilineText(raw.clarificationSnapshot ?? '', 1600, bannedTokens);
  if (!triage && !headline && !rationale && !claimabilityRule && !planLabels.length) return null;
  return {
    triage,
    headline,
    rationale,
    attentionPoints,
    claimabilityRule,
    claimabilityStatus,
    planLabels,
    clarificationSnapshot,
  };
}

export function buildAnalysisDraftDefaults({
  scrubbed,
  topic,
  aqppMatches = [],
  extra = {},
  bannedTokens = [],
} = {}) {
  const safeExtra = isObj(extra) ? extra : {};
  const rawTemplate = String(safeExtra.template ?? safeExtra.requestedTemplate ?? '').trim();
  const template = VALID_TEMPLATES.has(rawTemplate) ? rawTemplate : 'soap';
  const aqppTop = Array.isArray(aqppMatches) ? (aqppMatches[0] ?? null) : null;
  const draftExtra = { ...safeExtra, template, selectedPlan: Array.isArray(safeExtra.selectedPlan) ? safeExtra.selectedPlan : [] };
  const rawDraft = buildFallbackEvaluationDraft(scrubbed, topic, aqppTop, draftExtra);
  const fallbackSoap = formatStructuredClinicalNote(
    cleanMultiline(scrubMultilineText(rawDraft, 4000, bannedTokens), 4000),
    template,
  );
  const fallbackActType = inferActTypeFallback(scrubbed, topic, draftExtra);
  const rawSummary = buildPatientSummaryFallback(scrubbed, draftExtra);
  const fallbackPatientSummary = scrubTextForAi(rawSummary, 1600, bannedTokens) || rawSummary;
  const fallbackFollowUp = normalizeMergedFollowUpSuggestion(
    null,
    buildFallbackFollowUp(scrubbed, topic, { ...draftExtra, notes: Array.isArray(safeExtra.notes) ? safeExtra.notes : [] }),
    bannedTokens,
  );
  return { template, fallbackSoap, fallbackActType, fallbackPatientSummary, fallbackFollowUp };
}

export function coerceSoapDraftToString(raw) {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw.map((item) => coerceSoapDraftToString(item)).filter(Boolean).join('\n');
  }
  if (!isObj(raw)) return '';
  const CANON_KEY_MAP = {
    s: 'S — Subjectif :',
    subjectif: 'S — Subjectif :',
    subjective: 'S — Subjectif :',
    o: 'O — Objectif :',
    objectif: 'O — Objectif :',
    objective: 'O — Objectif :',
    a: 'A — Analyse :',
    analyse: 'A — Analyse :',
    analysis: 'A — Analyse :',
    assessment: 'A — Analyse :',
    p: 'P — Plan d’intervention :',
    plan: 'P — Plan d’intervention :',
    i: 'I — Intervention :',
    intervention: 'I — Intervention :',
    e: 'E — Évaluation :',
    evaluation: 'E — Évaluation :',
    r: 'R — Révision / Suivi :',
    revision: 'R — Révision / Suivi :',
    suivi: 'R — Révision / Suivi :',
  };
  const blocks = [];
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined || v === '') continue;
    const keyClean = String(k).trim();
    const mappedHeader = CANON_KEY_MAP[fold(keyClean).replace(/[^a-z]/g, '')] || (keyClean.endsWith(':') ? keyClean : `${keyClean} :`);
    let body = '';
    if (Array.isArray(v)) {
      body = v.map((item) => {
        const line = typeof item === 'string' ? item.trim() : coerceSoapDraftToString(item).trim();
        if (!line) return '';
        return /^[-•*]/.test(line) ? line : `- ${line}`;
      }).filter(Boolean).join('\n');
    } else if (isObj(v)) {
      body = coerceSoapDraftToString(v);
    } else {
      body = String(v).trim();
    }
    if (body) blocks.push(`${mappedHeader}\n${body}`);
  }
  return blocks.join('\n\n');
}

export function normalizeUnifiedAnalysisDrafts({
  aiReply,
  scrubbed,
  topic,
  aqppMatches = [],
  extra = {},
  bannedTokens = [],
  existingSoapNote = '',
  existingPatientSummary = '',
} = {}) {
  const defaults = buildAnalysisDraftDefaults({ scrubbed, topic, aqppMatches, extra, bannedTokens });
  const { template, fallbackSoap, fallbackActType, fallbackPatientSummary, fallbackFollowUp } = defaults;

  const loc = scrubbed?.locale === 'en' ? 'en' : 'fr';
  const existingFormatted = existingSoapNote
    ? formatStructuredClinicalNote(cleanMultiline(scrubMultilineText(existingSoapNote, 4000, bannedTokens), 4000), template)
    : '';
  const coercedSoap = coerceSoapDraftToString(aiReply?.soapDraft ?? aiReply?.text ?? '');
  const rawSoap = cleanMultiline(
    scrubMultilineText(coercedSoap, 4000, bannedTokens),
    4000,
  );
  let soapDraft = rawSoap ? formatStructuredClinicalNote(rawSoap, template) : '';
  if ((template === 'soap' || template === 'soapier') && soapDraft && countSoapSections(soapDraft, template) < 2) {
    soapDraft = existingFormatted && countSoapSections(existingFormatted, template) >= 2 ? existingFormatted : fallbackSoap;
  }
  if (!soapDraft) {
    soapDraft = existingFormatted || fallbackSoap;
  }
  soapDraft = replaceBracketedPatientTokens(stripInternalRagMentions(soapDraft, loc), {
    sex: scrubbed?.sex,
    ageBand: scrubbed?.ageBand,
    locale: loc,
  });

  const rawAct = String(aiReply?.actType ?? '').trim();
  const actType = VALID_ACT_TYPES.has(rawAct) ? rawAct : fallbackActType;
  const cleanExistingSummary = existingPatientSummary
    ? simplifyPatientLanguage(scrubTextForAi(existingPatientSummary, 1600, bannedTokens))
    : '';
  const rawPatientSummary = (typeof aiReply?.patientSummary === 'string' && aiReply.patientSummary.trim())
    ? simplifyPatientLanguage(scrubTextForAi(aiReply.patientSummary, 1600, bannedTokens))
    : (cleanExistingSummary || fallbackPatientSummary);
  const patientSummary = stripInternalRagMentions(rawPatientSummary || fallbackPatientSummary, loc);
  const followUpSuggestion = sanitizeFollowUpRagMentions(
    normalizeMergedFollowUpSuggestion(
      aiReply?.followUpSuggestion,
      fallbackFollowUp,
      bannedTokens,
    ),
    loc,
  );

  return {
    template,
    soapDraft,
    actType,
    actLabel: ACT_LABELS[actType],
    patientSummary: patientSummary || fallbackPatientSummary,
    followUpSuggestion,
  };
}

function sanitizeFollowUpRagMentions(fu, locale = 'fr') {
  if (!isObj(fu)) return fu;
  return {
    ...fu,
    note: stripInternalRagMentions(fu.note ?? '', locale),
    rationale: stripInternalRagMentions(fu.rationale ?? '', locale),
    items: Array.isArray(fu.items)
      ? fu.items.map((item) => ({
          ...item,
          label: stripInternalRagMentions(item?.label ?? '', locale),
          note: stripInternalRagMentions(item?.note ?? '', locale),
        }))
      : [],
  };
}

function scrubAllStrings(obj, bannedTokens = []) {
  if (typeof obj === 'string') return scrubTextForAi(obj, 4500, bannedTokens);
  if (Array.isArray(obj)) return obj.map((v) => scrubAllStrings(v, bannedTokens));
  if (isObj(obj)) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = scrubAllStrings(v, bannedTokens);
    return out;
  }
  return obj;
}

function clampInt(value, fallback, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function compactGuidanceItem(value, max = 100) {
  const text = cleanLine(value, max);
  return text.replace(/^\s*(?:signes?\s+vitaux?|signe\s+vital|labo(?:ratoire)?(?:\s+dsq)?|labo\s+dsq)\s*[:\-–—]\s*/i, '');
}

function buildFallbackTechGuidance(scrubbed, topic, extra) {
  const extraText = [extra?.evalNotes, extra?.conditionsText, extra?.medsText, ...(extra?.notes ?? [])].filter(Boolean).join(' ');
  const { suggestedVitals: rawVitals, suggestedLabs: rawLabs } = deriveFallbackTechSignals(scrubbed, topic, extraText);
  const uniqueVitals = rawVitals.map((v) => compactGuidanceItem(v)).filter(Boolean).slice(0, 4);
  const uniqueLabs = rawLabs.map((l) => compactGuidanceItem(l)).filter(Boolean).slice(0, 4);
  const needsCollection = uniqueVitals.length > 0 || uniqueLabs.length > 0;

  if (scrubbed.category === 'nouveau-dossier' && !needsCollection) {
    const isEn = scrubbed.locale === 'en';
    return {
      needsCollection: false,
      summary: isEn
        ? 'New patient file: Tech/ATP confirms file opening, allergies, prior pharmacy transfer and DSQ profile; no vitals or labs needed.'
        : 'Nouveau dossier : Tech/ATP valide ouverture, allergies, transfert de pharmacie et profil DSQ ; aucun signe vital ni bilan requis.',
      suggestedVitals: [],
      suggestedLabs: [],
      rationale: isEn
        ? 'No acute clinical concern or red flag: administrative and global-profile verification only.'
        : 'Aucun motif clinique aigu ni drapeau rouge : vérification administrative et du profil global seulement.',
    };
  }

  const summary = needsCollection
    ? `Collecte ciblée recommandée avant validation pharmacien (${[...uniqueVitals, ...uniqueLabs].slice(0, 3).join(' ; ')}).`
    : 'Aucun signe vital ni bilan de laboratoire indispensable d’emblée : valider allergies, poids au besoin et DSQ avant transfert au pharmacien.';
  const rationale = needsCollection
    ? 'Ces paramètres facilitent la collecte initiale et l’évaluation du pharmacien.'
    : 'Motif courant ou préventif ne requérant pas de mesure technique systématique sans drapeau rouge.';

  return { needsCollection, summary, suggestedVitals: uniqueVitals, suggestedLabs: uniqueLabs, rationale };
}

/**
 * Guide Tech/ATP on whether vitals or labs should be collected before pharmacist handoff.
 */
export async function generateTechGuidance(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const fallback = buildFallbackTechGuidance(scrubbed, topic, extra);

  // Static byte-identical system prompt per locale for CQL KV prefix caching.
  const systemPrompt = scrubbed.locale === 'en'
    ? 'You assist a Quebec pharmacy technician (ATP/tech) preparing initial intake. From strictly de-identified clinical context in the user JSON, output STRICT JSON: { needsCollection: boolean, summary: string (max 160 chars), suggestedVitals: string[] (max 4), suggestedLabs: string[] (max 4), rationale: string (max 220 chars) }. Never request or emit patient identifiers. When patientSourceLanguage differs from English, interpret unaccented/abbreviated wording accurately and write strictly in English.'
    : 'Tu aides un technicien / ATP en pharmacie au Québec. À partir de faits cliniques dépersonnalisés, réponds en JSON STRICT uniquement : { "needsCollection": boolean, "summary": string (max 160 car.), "suggestedVitals": string[] (max 4), "suggestedLabs": string[] (max 4), "rationale": string (max 220 car.) }. Indique clairement si des signes vitaux ou laboratoires du DSQ sont pertinents avant l’évaluation pharmacien. Si patientSourceLanguage diffère du français, interprète fidèlement toute saisie sans accents et rédige strictement en français.';

  const effortRes = computeClinicalReasoningEffort({
    task: 'tech-guidance',
    scrubbed,
    extra,
    userPreference: reasoningMode || userAi?.reasoningMode,
  });
  const aiRes = await invokeClinicalAi({
    env,
    task: 'tech-guidance',
    reasoningEffort: effortRes.effort,
    reasoningReasons: effortRes.reasons,
    thinkingLevel: 'LOW',
    fetchImpl,
    maxTokens: 900,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify({ clinicalFacts: scrubbed, topic, metrics: extra.metrics }) },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  if (aiReply && typeof aiReply.summary === 'string' && aiReply.summary.trim()) {
    const suggestedVitals = Array.isArray(aiReply.suggestedVitals)
      ? aiReply.suggestedVitals.map((s) => compactGuidanceItem(scrubTextForAi(String(s), 100, bannedTokens))).filter(Boolean).slice(0, 4)
      : fallback.suggestedVitals;
    const suggestedLabs = Array.isArray(aiReply.suggestedLabs)
      ? aiReply.suggestedLabs.map((s) => compactGuidanceItem(scrubTextForAi(String(s), 100, bannedTokens))).filter(Boolean).slice(0, 4)
      : fallback.suggestedLabs;
    const needsCollection = typeof aiReply.needsCollection === 'boolean'
      ? aiReply.needsCollection
      : (suggestedVitals.length > 0 || suggestedLabs.length > 0);
    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      needsCollection,
      summary: scrubTextForAi(aiReply.summary, 180, bannedTokens) || fallback.summary,
      suggestedVitals,
      suggestedLabs,
      rationale: scrubTextForAi(aiReply.rationale || fallback.rationale, 240, bannedTokens) || fallback.rationale,
    };
  }

  return {
    ok: true,
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    ...scrubAllStrings(fallback, bannedTokens),
  };
}

function summarizeClinicalLines(scrubbed, extra) {
  const bits = [];
  if (scrubbed.ageBand) bits.push(scrubbed.ageBand);
  if (scrubbed.sex) bits.push(scrubbed.sex === 'female' ? 'F' : scrubbed.sex === 'male' ? 'H' : scrubbed.sex);
  if (scrubbed.weightKg) bits.push(`${scrubbed.weightKg} kg`);
  if (scrubbed.allergies) bits.push(`Allergies : ${scrubbed.allergies}`);
  else bits.push('Allergies : à valider au dossier');
  if (extra.metrics?.egfr) bits.push(`DFGe : ${extra.metrics.egfr} mL/min/1,73 m²`);
  if (extra.metrics?.crcl) bits.push(`ClCr : ${extra.metrics.crcl} mL/min`);
  if (extra.metrics?.frs10Pct !== null && extra.metrics?.frs10Pct !== undefined) bits.push(`FRS 10 ans : ${extra.metrics.frs10Pct} %`);
  const vitalsStr = scrubbed.vitals.map((v) => (
    v.sbp ? `TA ${v.sbp}/${v.dbp ?? '?'}` : v.glucose ? `Glycémie ${v.glucose} mmol/L` : v.kind
  )).filter(Boolean).join(', ');
  if (vitalsStr) bits.push(`Signes vitaux : ${vitalsStr}`);
  const labsStr = scrubbed.labs.map((l) => `${l.name} ${l.value}${l.unit ? ` ${l.unit}` : ''}`).slice(0, 4).join(', ');
  if (labsStr) bits.push(`Labos : ${labsStr}`);
  if (Array.isArray(extra?.notes) && extra.notes.length) {
    bits.push(`Notes tech : ${extra.notes.join(' ; ')}`);
  }
  return bits;
}

const SOAP_CANONICAL_LABELS = {
  S: 'S — Subjectif :',
  O: 'O — Objectif :',
  A: 'A — Analyse :',
  P: 'P — Plan d’intervention :',
  I: 'I — Intervention :',
  E: 'E — Évaluation :',
  R: 'R — Révision / Suivi :',
};

function soapKeyForLabel(label, allowIer = false) {
  const f = fold(label).replace(/\s+/g, ' ').trim();
  if (/^(subjectif|subjective)$/.test(f)) return 'S';
  if (/^(objectif|objective)$/.test(f)) return 'O';
  if (/^(analyse|analysis|appreciation|assessment)$/.test(f)) return 'A';
  if (/^plan(?:\s+d['’]?\s*intervention)?$/.test(f)) return 'P';
  if (allowIer) {
    if (/^intervention$/.test(f)) return 'I';
    if (/^evaluation$/.test(f)) return 'E';
    if (/^(?:revision(?:\s*\/\s*suivi)?|suivi|follow[\s-]?up)$/.test(f)) return 'R';
  } else if (/^evaluation$/.test(f)) {
    return 'A';
  }
  return '';
}

/**
 * Deterministic SOAP / SOAPIER post-processor. Extracts any inline S/O/A/P(/I/E/R) markers and
 * always re-emits clean, line-separated section headers instead of a wall of text.
 */
export function formatStructuredClinicalNote(text, template = 'soap') {
  const raw = cleanMultiline(text, 4500);
  if (!raw) return '';
  if (template !== 'soap' && template !== 'soapier') return raw;

  const isSoapier = template === 'soapier';
  let working = raw;
  const markerRe = isSoapier
    ? /(?:^|(?<=[\s.;:!?]))([SOAPIER])\b[ \t]*(?:[—–\-:(]+[ \t]*)?(Subjectif|Subjective|Objectif|Objective|Analyse|Analysis|Appr[ée]ciation|Appreciation|Assessment|[ÉE]valuation|Evaluation|Plan[ \t]+d['’]?[ \t]*intervention|Plan|Intervention|R[ée]vision(?:[ \t]*\/[ \t]*Suivi)?|Revision(?:[ \t]*\/[ \t]*Follow[- ]?up)?|Suivi)(?=$|[\s)—–\-:])([ \t)—–\-:]*)/gi
    : /\b([SOAP])\b[ \t]*(?:[—–\-:(]+[ \t]*)?(Subjectif|Subjective|Objectif|Objective|Analyse|Analysis|Appr[ée]ciation|Appreciation|Assessment|[ÉE]valuation|Evaluation|Plan[ \t]+d['’]?[ \t]*intervention|Plan)\b([ \t)—–\-:]*)/gi;
  working = working.replace(markerRe, (full, letter, label, tail) => {
    const upper = String(letter).toUpperCase();
    if (isSoapier && letter !== upper) return full;
    const labelKey = soapKeyForLabel(label, isSoapier);
    if (isSoapier && labelKey && labelKey !== upper) return full;
    if (isSoapier && !/[—–\-:(]/.test(full) && !/[:—–-]/.test(tail || '')) return full;
    return `\n@@${labelKey || upper}@@\n`;
  });

  if (!/@@[SOAPIER]@@/.test(working)) {
    const labelOnlyRe = isSoapier
      ? /(?:^|(?<=[\s.;:!?]))(Subjectif|Subjective|Objectif|Objective|Analyse|Analysis|Appr[ée]ciation|Appreciation|Assessment|[ÉE]valuation|Evaluation|Plan[ \t]+d['’]?[ \t]*intervention|Plan|Intervention|R[ée]vision(?:[ \t]*\/[ \t]*Suivi)?|Revision(?:[ \t]*\/[ \t]*Follow[- ]?up)?|Suivi)\s*[:—–-]\s*/gi
      : /(?:^|(?<=[\s.;:!?]))(Subjectif|Subjective|Objectif|Objective|Analyse|Analysis|Appr[ée]ciation|Appreciation|Assessment|[ÉE]valuation|Evaluation|Plan[ \t]+d['’]?[ \t]*intervention|Plan)\s*[:—–-]\s*/gi;
    working = working.replace(labelOnlyRe, (_m, label) => `\n@@${soapKeyForLabel(label, isSoapier) || 'S'}@@\n`);
  }
  if (!/@@[SOAPIER]@@/.test(working)) {
    const letterRe = isSoapier
      ? /(?:^|\n)\s*([SOAPIER])\s*[:—–-]\s*/g
      : /(?:^|\n)\s*([SOAP])\s*[:—–-]\s*/g;
    working = working.replace(letterRe, (_m, letter) => `\n@@${String(letter).toUpperCase()}@@\n`);
  }

  const parts = working.split(/@@([SOAPIER])@@/);
  const map = new Map();
  const order = [];
  const preamble = cleanMultiline(parts[0] || '', 1200);
  for (let i = 1; i < parts.length; i += 2) {
    const key = parts[i];
    const content = cleanMultiline(parts[i + 1] || '', 3000);
    if (!map.has(key)) {
      map.set(key, content);
      order.push(key);
    } else {
      map.set(key, cleanMultiline(`${map.get(key)}\n${content}`, 3000));
    }
  }
  if (!order.length) return raw;
  if (preamble) {
    const first = order[0];
    map.set(first, cleanMultiline(`${preamble}\n${map.get(first)}`, 3000));
  }
  return order.map((key) => `${SOAP_CANONICAL_LABELS[key]}\n${map.get(key).trim()}`).join('\n\n');
}

function countSoapSections(text, template = 'soap') {
  const re = template === 'soapier' ? /^(?:S|O|A|P|I|E|R) — /gm : /^(?:S|O|A|P) — /gm;
  return (String(text ?? '').match(re) || []).length;
}

export function isNewFileOrNewRxContext(scrubbed, extra = {}) {
  if (scrubbed?.category === 'nouveau-dossier') return true;
  const qaBlob = Array.isArray(scrubbed?.dynamicQa)
    ? scrubbed.dynamicQa.map((q) => `${q?.question || ''} ${q?.answer || ''}`).join(' ')
    : '';
  const combined = fold([
    scrubbed?.motif,
    scrubbed?.pharmacistClarification,
    scrubbed?.otherPharmacy,
    extra?.evalNotes,
    qaBlob,
  ].filter(Boolean).join(' '));
  return /\b(?:nouveau dossier|ouverture de dossier|nouvelle ordonnance|nouvelle prescription|new file|new patient file|new prescription|new rx|nueva receta|nuevo expediente|abrir expediente|transfert de dossier)\b/.test(combined);
}

const RED_FLAG_TEXT_RE = /\b(douleur.{0,20}(?:poitrine|thorac)|serre.{0,20}poitrine|chest pain|essoufflement|dyspn[eé]e|difficult[eé].{0,15}respir|gorge.{0,15}(?:enfl|ferm|bloqu)|throat closing|anaphylax|suicid|paralys|avc|stroke|saignement abondant)\b/i;

function hasDeclaredRedFlag(scrubbed, extra = {}) {
  if (Array.isArray(scrubbed?.redFlags) && scrubbed.redFlags.length > 0) return true;
  if (Array.isArray(scrubbed?.dynamicQa) && scrubbed.dynamicQa.some((q) => {
    if (!q?.isRedFlag) return false;
    const ans = fold(q.answer);
    return ans === 'oui' || ans === 'yes' || ans === 'true' || ans === '1' || ans === 'si' || ans === 'co';
  })) {
    return true;
  }
  const combined = fold([scrubbed?.motif, extra?.evalNotes, extra?.subjectiveSummary].filter(Boolean).join(' '));
  return RED_FLAG_TEXT_RE.test(combined);
}

function buildFallbackEvaluationDraft(scrubbed, topic, aqppTop, extra) {
  const redFlagPresent = hasDeclaredRedFlag(scrubbed, extra);
  const redFlagHeader = redFlagPresent
    ? '⚠️ SIGNAUX D’ALARME DÉCLARÉS — Révision clinique prioritaire requise par le pharmacien (évaluer orientation 911 / urgence avant toute autre démarche).\n\n'
    : '';
  const template = extra.template;
  const isNewFile = isNewFileOrNewRxContext(scrubbed, extra);
  const motif = scrubbed.motif || (isNewFile ? 'Ouverture de nouveau dossier pharmaceutique et nouvelle ordonnance' : 'Consultation clinique');
  const contextParts = summarizeClinicalLines(scrubbed, extra);
  const qaEntries = scrubbed.dynamicQa.filter((q) => q?.answer && q.answer !== '—');
  const qaLines = (qaEntries.length ? qaEntries : scrubbed.dynamicQa)
    .slice(0, isNewFile ? 5 : 4)
    .map((q) => `${q.question} -> ${q.answer}`)
    .join(' ; ');
  const clar = [scrubbed.pharmacistClarification, extra.conditionsText, extra.medsText].filter(Boolean).join(' · ');
  const newFileExtras = isNewFile
    ? [
        scrubbed.otherPharmacy ? `Pharmacie antérieure : ${scrubbed.otherPharmacy}` : '',
        scrubbed.medsChanged ? `Changements récents : ${scrubbed.medsChanged}` : '',
        scrubbed.otcNatural ? `MVL / PSN : ${scrubbed.otcNatural}` : '',
      ].filter(Boolean)
    : [];
  const clarWithExtras = [newFileExtras.join(' · '), clar].filter(Boolean).join(' · ');
  const planLines = extra.selectedPlan.length
    ? extra.selectedPlan.map((p) => `- ${p}`).join('\n')
    : '- Valider DSQ, allergies et innocuité\n- Option retenue + enseignement patient et drapeaux rouges (48-72 h)';
  const aqppLine = aqppTop ? `${aqppTop.rule} — ${aqppTop.title} (critères à valider au comptoir)` : 'Évaluation clinique en pharmacie';
  const analysisPlaceholder = redFlagPresent
    ? '⚠️ SIGNAUX D’ALARME DÉCLARÉS — À évaluer par le pharmacien (vérification clinique, DSQ et orientation médicale / 911 au besoin).'
    : `À compléter par le pharmacien après vérification clinique et consultation du DSQ (${aqppLine}).`;
  const subjectiveSummary = cleanLine(extra.subjectiveSummary || '', 1200);
  const subjectiveLead = subjectiveSummary
    ? `${subjectiveSummary}${scrubbed.pharmacistClarification && !subjectiveSummary.includes(scrubbed.pharmacistClarification) ? ` Précision pharmacien : ${scrubbed.pharmacistClarification}.` : ''}`
    : `${motif}.${qaLines ? ` ${qaLines}.` : ''}${clar ? ` Précision pharmacien : ${clar}.` : ''}`;

  if (template === 'plan-de-soins') {
    return [
      `PROBLÈME / BESOIN : ${subjectiveSummary || motif}${clarWithExtras ? ` (${clarWithExtras})` : ''}`,
      `DONNÉES OBJECTIVÉES : ${contextParts.join(' · ')}${qaLines ? `\nQuestions ciblées : ${qaLines}` : ''}`,
      `OBJECTIF THÉRAPEUTIQUE : Soulager ou stabiliser de façon sécuritaire sans signaux d’alarme.`,
      `PLAN DE SOINS :\n${planLines}`,
      `SUIVI / ENCADREMENT : Réévaluation si aggravation ou absence d’amélioration dans 48-72 h. (${aqppLine})`,
    ].join('\n\n');
  }
  if (template === 'dap') {
    return [
      `D — DONNÉES : ${subjectiveSummary || motif}. ${contextParts.join(' · ')}.${!subjectiveSummary && qaLines ? ` Collecte : ${qaLines}.` : ''}${clarWithExtras ? ` Précision : ${clarWithExtras}.` : ''}`,
      `A — ANALYSE : Évaluation clinique en pharmacie (${topic}). Vérification DSQ, contre-indications et admissibilité (${aqppLine}).`,
      `P — PLAN :\n${planLines}`,
    ].join('\n\n');
  }
  if (template === 'condition-mineure') {
    return [
      `CONDITION MINEURE ÉVALUÉE : ${subjectiveSummary || motif}`,
      `CRITÈRES CLINIQUES & SÉCURITÉ : ${contextParts.join(' · ')}${!subjectiveSummary && qaLines ? `\nRéponses ciblées : ${qaLines}` : ''}${clarWithExtras ? `\nPrécisions : ${clarWithExtras}` : ''}`,
      `CONDUITE (INESSS / PL 31 / PL 67) :\n${planLines}`,
      `ENCADREMENT : ${aqppLine}. Signes de réorientation remis.`,
    ].join('\n\n');
  }
  if (template === 'ajustement') {
    return [
      `AJUSTEMENT THÉRAPEUTIQUE : ${subjectiveSummary || motif}`,
      `PROFIL & FONCTION RÉNO-HÉPATIQUE : ${contextParts.join(' · ')}${clarWithExtras ? `\nContexte : ${clarWithExtras}` : ''}`,
      `MODIFICATION PROPOSÉE & JUSTIFICATION :\n${planLines}`,
      `SURVEILLANCE & COMMUNICATION : Suivi efficacité/tolérance planifié. (${aqppLine})`,
    ].join('\n\n');
  }
  if (template === 'soapier') {
    const objParts = [...contextParts];
    if (scrubbed.intolerances) objParts.push(`Intolérances : ${scrubbed.intolerances}`);
    const subjText = isNewFile && !subjectiveSummary
      ? [
          `Demande d’ouverture de nouveau dossier / nouvelle ordonnance (${motif}).`,
          qaLines ? `Collecte patient : ${qaLines}.` : '',
          newFileExtras.length ? `${newFileExtras.join(' · ')}.` : '',
          clar ? `Précisions : ${clar}.` : '',
        ].filter(Boolean).join(' ')
      : subjectiveLead;
    const interventionBlock = extra.interventionNotes
      || (extra.selectedPlan.length
        ? extra.selectedPlan.map((p) => `- ${p}`).join('\n')
        : '- À compléter par le pharmacien (validation DSQ, allergies, contre-indications, décision clinique et enseignement remis au patient).');
    const evaluationBlock = extra.evalNotes
      || 'À compléter par le pharmacien après vérification au comptoir (tolérance et compréhension des consignes).';
    const revisionBlock = redFlagPresent
      ? 'À déterminer par le pharmacien après évaluation des signaux d’alarme (reconsulter ou composer le 911/811 en cas d’urgence).'
      : 'À déterminer par le pharmacien ; reconsulter ou composer le 811/911 en cas d’aggravation ou de signal d’alarme.';
    return `${redFlagHeader}` + [
      `S — Subjectif :\n${subjText}`,
      `O — Objectif :\n${objParts.join(' · ')}.`,
      `A — Analyse :\n${isNewFile ? 'À compléter par le pharmacien (validation du nouveau dossier et de la nouvelle ordonnance au DSQ).' : analysisPlaceholder}${clar ? ` Contexte : ${clar}.` : ''}`,
      `P — Plan d’intervention :\n${planLines}`,
      `I — Intervention :\n${interventionBlock}`,
      `E — Évaluation :\n${evaluationBlock}`,
      `R — Révision / Suivi :\n${revisionBlock}`,
    ].join('\n\n');
  }
  if (isNewFile) {
    const subjParts = subjectiveSummary
      ? [subjectiveLead]
      : [
          `Demande d’ouverture de nouveau dossier / nouvelle ordonnance (${motif}).`,
          qaLines ? `Collecte patient : ${qaLines}.` : '',
          newFileExtras.length ? `${newFileExtras.join(' · ')}.` : '',
          clar ? `Précisions : ${clar}.` : '',
        ].filter(Boolean);
    const objParts = [...contextParts];
    if (scrubbed.intolerances) objParts.push(`Intolérances : ${scrubbed.intolerances}`);
    const newFilePlan = extra.selectedPlan.length
      ? extra.selectedPlan.map((p) => `- ${p}`).join('\n')
      : [
          '- À compléter par le pharmacien : validation du nouveau dossier patient au DSQ (allergies, intolérances, profil médicamenteux).',
          '- À compléter par le pharmacien : validation clinique de l’ordonnance (indication, posologie, interactions, contre-indications) et enseignement.',
          '- Rappeler les signes d’alarme et ressources (Info-Santé 811 ou 911 en urgence).',
        ].join('\n');
    return `${redFlagHeader}` + [
      `S — Subjectif :\n${subjParts.join(' ')}`,
      `O — Objectif :\n${objParts.join(' · ')}.`,
      'A — Analyse :\nÀ compléter par le pharmacien après vérification du nouveau dossier et de l’ordonnance au DSQ.',
      `P — Plan d’intervention :\n${newFilePlan}`,
    ].join('\n\n');
  }
  return `${redFlagHeader}` + [
    `S — Subjectif :\n${subjectiveLead}`,
    `O — Objectif :\n${contextParts.join(' · ')}.`,
    `A — Analyse :\n${analysisPlaceholder}`,
    `P — Plan d’intervention :\n${planLines}`,
  ].join('\n\n');
}

function buildPatientSummaryFallback(scrubbed, extra) {
  const planText = extra.selectedPlan.length
    ? extra.selectedPlan.join(' ; ')
    : (extra.interventionNotes ? 'les mesures convenues avec votre pharmacien' : 'les mesures discutées avec votre pharmacien');
  return simplifyPatientLanguage([
    `Voici le résumé de votre rencontre en pharmacie au sujet de : ${scrubbed.motif || 'votre demande'}.`,
    `Ce qui a été décidé : ${planText}.`,
    'Ce que vous devez faire : suivez les indications remises et prenez vos médicaments comme convenu avec votre pharmacien.',
    'Quand nous rappeler : si les symptômes s’aggravent, ne s’améliorent pas après 48 à 72 h, ou en cas d’urgence, composez le 811 ou le 911.',
  ].join('\n'));
}

function buildDkgExtraContext(scrubbed, extra) {
  return {
    conditionsText: [extra.conditionsText, ...(scrubbed.conditions || [])].filter(Boolean).join(', '),
    medsText: extra.medsText,
    evalNotes: extra.evalNotes,
    interventionNotes: extra.interventionNotes,
  };
}

/**
 * Generate structured editable Évaluation clinique text plus plain-language patientSummary using de-identified clinical data.
 */
export async function generateEvaluationDraft(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const previousAnalysis = sanitizePreviousAnalysis(input?.previousAnalysis, bannedTokens);
  const aqppMatches = matchAqppClaimabilityRules(scrubbed, topic);
  const aqppTop = aqppMatches[0] ?? null;
  const pl67DecisionGuidance = aqppTop
    ? {
        rule: aqppTop.rule,
        title: aqppTop.title,
        coverageRegime: aqppTop.coverageRegime || '',
        decisionTreeId: aqppTop.decisionTreeId || '',
        decisionSteps: (aqppTop.decisionSteps ?? []).slice(0, 4),
        exclusions: (aqppTop.exclusions ?? []).slice(0, 3),
        trees: buildCompactDecisionTreeGuidance([aqppTop.decisionTreeId || aqppTop.rule]),
      }
    : null;
  const fallbackText = buildFallbackEvaluationDraft(scrubbed, topic, aqppTop, extra);
  const inferredAct = inferActTypeFallback(scrubbed, topic, extra);
  const patientFallback = buildPatientSummaryFallback(scrubbed, extra);
  const followUpFallback = buildFallbackFollowUp(scrubbed, topic, extra);
  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed,
    extra: buildDkgExtraContext(scrubbed, extra),
    task: 'evaluation',
    cachedDkgContext: input?.cachedDkgContext ?? null,
    fetchImpl,
  });

  const isEnLocale = scrubbed.locale === 'en';
  const newFileOrNewRx = isNewFileOrNewRxContext(scrubbed, extra);
  const patientRef = formatNaturalPatientRef({
    sex: scrubbed.sex,
    ageBand: safeAgeBand(extra.metrics, scrubbed),
    locale: scrubbed.locale,
    includeAge: true,
  });
  // Static byte-identical system prompt per locale for CQL KV prefix caching.
  const systemPrompt = isEnLocale
    ? 'You act strictly as a documentation assistant for a Quebec pharmacist (documentationOnly=true). Be concise, clinical, and actionable (1-4 bullets per section, zero filler prose). NEVER invent absent patient measurements, lab values, or verifications as already performed. Write (1) an editable clinical note draft matching `template` (`soap`, `soapier`, `plan-de-soins`, `dap`, `condition-mineure`, `ajustement`): in "S — Subjectif :" and "O — Objectif :", restate only supplied de-identified facts, vitals, labs, and pharmacist notes (use natural `patientRef` wording like "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]"); in "A — Analyse :" and "P — Plan d’intervention :", when `dkgKnowledgeContext` is provided, actively synthesize a CONCRETE, PRECISE, Quebec-grounded draft assessment and treatment/titration/monitoring proposal for pharmacist validation (exact first-line/alternative drug options, usual doses & renal/hepatic adjustments, therapeutic targets, specific lab/follow-up intervals, interactions, red flags, and Bill 67 / RAMQ documentation criteria) — if a warning sign / red flag is present, place "⚠️ SIGNAUX D’ALARME DÉCLARÉS" first and prioritize pharmacist evaluation / 911 / medical referral; (2) a plain-language draft `patientSummary` (3-4 short sentences max, <=450 chars, draft for pharmacist review, including 811/911), best `actType` from ["consultation","adaptation","prolongation","minor-ailment","otc-recommendation","referral","vaccination","other"], AND (3) `followUpSuggestion` (set recommended=false if any warning sign / red flag is present). For `soap`, use exact headers "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :"; for `soapier`, add "I — Intervention :", "E — Évaluation :", "R — Révision / Suivi :". STRICT ZERO PII (no name, RAMQ, exact DOB, phone, email, address) and NEVER mention "Pharmasoins MCP" or "DKG clinique". Write ALL fields in clinical English. Output STRICT JSON only: { "template": string, "text": string, "patientSummary": string, "actType": string, "followUpSuggestion": { "recommended": boolean, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number, "note": string, "rationale": string, "items": [{ "label": string, "note": string, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number }] } }.'
    : 'Tu agis strictement comme assistant de documentation clinique pour un pharmacien du Québec (documentationOnly=true). Adopte un style télégraphique, concret et précis (1 à 4 puces par section, zéro remplissage). N’invente JAMAIS de mesures patient, de résultats de laboratoire ni de vérifications (DSQ/comptoir) absents des données fournies. Rédige (1) une ébauche clinique modifiable selon le gabarit demandé (`soap`, `soapier`, `plan-de-soins`, `dap`, `condition-mineure`, `ajustement`) : dans « S — Subjectif : » et « O — Objectif : », synthétise uniquement les faits dépersonnalisés, signes vitaux, labos et notes saisis (utilise la formulation naturelle `patientRef` ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) ; dans « A — Analyse : » et « P — Plan d’intervention : », lorsque `dkgKnowledgeContext` est fourni, élabore une proposition d’analyse et de PLAN DE TRAITEMENT / SUIVI CONCRET ET PRÉCIS appuyée sur les protocoles cliniques fournis (molécules de 1re/2e intention, posologies usuelles et ajustements rénaux/hépatiques, cibles thérapeutiques, analyses/délais de surveillance, interactions, conseils et critères Loi 67 / RAMQ) à valider par le pharmacien — si un signal d’alarme est présent, place « ⚠️ SIGNAUX D’ALARME DÉCLARÉS » en tête et priorise l’évaluation pharmacien / 911 / orientation médicale ; (2) une ébauche de `patientSummary` simple (3 à 4 phrases courtes max, <=450 car., à réviser par le pharmacien, incluant 811/911), le meilleur `actType` parmi ["consultation","adaptation","prolongation","minor-ailment","otc-recommendation","referral","vaccination","other"], ET (3) `followUpSuggestion` (recommended=false si un signal d’alarme est présent). Pour `soap`, sépare « S — Subjectif : », « O — Objectif : », « A — Analyse : », « P — Plan d’intervention : » ; pour `soapier`, ajoute « I — Intervention : », « E — Évaluation : », « R — Révision / Suivi : ». STRICT ZÉRO PII (aucun nom, NAM/RAMQ, DDN exacte, téléphone, courriel ou adresse) et ne mentionne JAMAIS « Pharmasoins MCP » ni « DKG clinique ». Rédige TOUT en français clinique du Québec. Réponds en JSON STRICT : { "template": string, "text": string, "patientSummary": string, "actType": string, "followUpSuggestion": { "recommended": boolean, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number, "note": string, "rationale": string, "items": [{ "label": string, "note": string, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number }] } }.';

  const effortRes = computeClinicalReasoningEffort({
    task: 'evaluation',
    scrubbed,
    extra,
    aqppCandidates: aqppMatches,
    userPreference: reasoningMode || userAi?.reasoningMode,
  });
  const aiRes = await invokeClinicalAi({
    env,
    task: 'evaluation',
    reasoningEffort: effortRes,
    userPreference: reasoningMode || userAi?.reasoningMode,
    reasoningReasons: effortRes.reasons,
    fetchImpl,
    maxTokens: 4000,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: JSON.stringify({
          template: extra.template,
          patientRef,
          newFileOrNewRx,
          clinicalFacts: scrubbed,
          metrics: extra.metrics,
          selectedPlan: extra.selectedPlan,
          ...(extra.subjectiveSummary ? { subjectiveSummary: extra.subjectiveSummary } : {}),
          ...(extra.notes.length ? { notes: extra.notes } : {}),
          aqppRule: aqppTop ? { rule: aqppTop.rule, title: aqppTop.title } : null,
          ...(previousAnalysis ? { previousAnalysis } : {}),
          ...(pl67DecisionGuidance ? { pl67DecisionGuidance } : {}),
          ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
        }),
      },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  const evalAllowlist = buildGroundingTraceAllowlist({
    mcpTrace: dkgContext?.mcpTrace ?? null,
    dkgPromptBlock: dkgContext?.promptBlock ?? null,
    aqppCandidates: aqppMatches,
    scrubbed,
    extra,
  });

  const coercedEvalText = coerceSoapDraftToString(aiReply?.text ?? '');
  if (aiReply && coercedEvalText.trim()) {
    const resolvedTemplate = VALID_TEMPLATES.has(String(aiReply.template ?? '')) ? String(aiReply.template) : extra.template;
    const scrubbedText = cleanMultiline(scrubMultilineText(coercedEvalText, 4000, bannedTokens), 4000);
    let formatted = formatStructuredClinicalNote(scrubbedText, resolvedTemplate);
    if ((resolvedTemplate === 'soap' || resolvedTemplate === 'soapier') && countSoapSections(formatted, resolvedTemplate) < 2) {
      formatted = formatStructuredClinicalNote(fallbackText, resolvedTemplate);
    }
    const actType = VALID_ACT_TYPES.has(String(aiReply.actType ?? '').trim()) ? String(aiReply.actType).trim() : inferredAct;
    const rawPatient = typeof aiReply.patientSummary === 'string' && aiReply.patientSummary.trim()
      ? simplifyPatientLanguage(scrubTextForAi(aiReply.patientSummary, 1600, bannedTokens))
      : patientFallback;
    const naturalEvalText = replaceBracketedPatientTokens(
      stripInternalRagMentions(formatted || fallbackText, scrubbed.locale),
      { sex: scrubbed.sex, ageBand: safeAgeBand(extra.metrics, scrubbed), locale: scrubbed.locale },
    );
    const validatedEval = validateGroundedClinicalOutput(naturalEvalText, evalAllowlist, { locale: scrubbed.locale });
    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      template: resolvedTemplate,
      actType,
      actLabel: ACT_LABELS[actType],
      text: validatedEval.text,
      patientSummary: replaceBracketedPatientTokens(
        stripInternalRagMentions(rawPatient || patientFallback, scrubbed.locale),
        { sex: scrubbed.sex, ageBand: safeAgeBand(extra.metrics, scrubbed), locale: scrubbed.locale },
      ),
      followUpSuggestion: sanitizeFollowUpRagMentions(
        normalizeMergedFollowUpSuggestion(aiReply.followUpSuggestion, followUpFallback, bannedTokens),
        scrubbed.locale,
      ),
      groundingValidation: {
        unverifiedCount: validatedEval.unverifiedItems.length,
        unverifiedItems: validatedEval.unverifiedItems,
        injectedSafetyNotices: validatedEval.injectedSafetyNotices,
      },
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
    };
  }

  return {
    ok: true,
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    template: extra.template,
    actType: inferredAct,
    actLabel: ACT_LABELS[inferredAct],
    text: replaceBracketedPatientTokens(
      stripInternalRagMentions(
        formatStructuredClinicalNote(cleanMultiline(scrubMultilineText(fallbackText, 4000, bannedTokens), 4000), extra.template),
        scrubbed.locale,
      ),
      { sex: scrubbed.sex, ageBand: safeAgeBand(extra.metrics, scrubbed), locale: scrubbed.locale },
    ),
    patientSummary: replaceBracketedPatientTokens(
      stripInternalRagMentions(scrubTextForAi(patientFallback, 1600, bannedTokens) || patientFallback, scrubbed.locale),
      { sex: scrubbed.sex, ageBand: safeAgeBand(extra.metrics, scrubbed), locale: scrubbed.locale },
    ),
    followUpSuggestion: sanitizeFollowUpRagMentions(
      normalizeMergedFollowUpSuggestion(null, followUpFallback, bannedTokens),
      scrubbed.locale,
    ),
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
  };
}

function inferActTypeFallback(scrubbed, topic, extra) {
  const blob = fold([scrubbed.motif, extra.evalNotes, extra.interventionNotes, scrubbed.pharmacistClarification].join(' '));
  if (scrubbed.category === 'vaccination' || topic === 'vaccination' || /\bvaccin/.test(blob)) return 'vaccination';
  if (/(urgenc|911|refer.*medecin|orientation medical|consulter un medecin)/.test(blob)) return 'referral';
  if (/(prolong|renouvel|depannage)/.test(blob)) return 'prolongation';
  if (/(ajust|dosage|posologie|substitu|cible|titre|deprescri)/.test(blob)) return 'adaptation';
  if (['pharyngitis', 'uti', 'eye', 'skin'].includes(topic) || /(prescription|antibio|strep|radt|condition mineure|pl 31)/.test(blob)) {
    return 'minor-ailment';
  }
  if (/(mvl|sans ordonnance|conseil.*mvl|otc|hydratation)/.test(blob)) return 'otc-recommendation';
  return 'consultation';
}

function simplifyPatientLanguage(text) {
  return cleanMultiline(text, 1600)
    .replace(/\bPRN\b/gi, 'au besoin')
    .replace(/\bBID\b/gi, 'deux fois par jour')
    .replace(/\bTID\b/gi, 'trois fois par jour')
    .replace(/\bQID\b/gi, 'quatre fois par jour')
    .replace(/\bQD\b/gi, 'une fois par jour')
    .replace(/\bPO\b/gi, 'par la bouche')
    .replace(/\bSC\b/gi, 'sous la peau')
    .replace(/\bIM\b/gi, 'dans le muscle')
    .replace(/\bHTA\b/gi, 'tension artérielle')
    .replace(/\bHbA1c\b/gi, 'sucre moyen')
    .replace(/\bDFGe\b/gi, 'fonction des reins')
    .replace(/\bIMC\b/gi, 'poids santé')
    .replace(/\bFRS\b/gi, 'risque cardiaque');
}

function buildFallbackFinalizedNote(scrubbed, topic, extra, aqppTop) {
  const baseNote = extra.finalNoteExisting
    || buildFallbackEvaluationDraft(scrubbed, topic, aqppTop, extra);
  const combined = extra.interventionNotes && !baseNote.includes(extra.interventionNotes)
    ? `${baseNote}\n- Intervention : ${extra.interventionNotes}`
    : baseNote;
  return formatStructuredClinicalNote(combined, extra.template);
}

/**
 * Infer intervention act type, polish the structured SOAP note, preserve optional
 * pharmacist notes, and draft a plain-language patient summary.
 */
export async function generateInterventionDraft(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const previousAnalysis = sanitizePreviousAnalysis(input?.previousAnalysis, bannedTokens);
  const inferredAct = inferActTypeFallback(scrubbed, topic, extra);
  const aqppMatches = matchAqppClaimabilityRules(scrubbed, topic);
  const aqppTop = aqppMatches[0] ?? null;
  const internalFallback = extra.interventionNotes
    || (extra.selectedPlan.length ? extra.selectedPlan.map((p) => `• ${p}`).join('\n') : `Acte réalisé pour : ${scrubbed.motif || 'motif clinique'}. Dossier et allergies vérifiés.`);
  const finalizedFallback = buildFallbackFinalizedNote(scrubbed, topic, extra, aqppTop);
  const patientFallback = buildPatientSummaryFallback(scrubbed, extra);
  const followUpFallback = buildFallbackFollowUp(scrubbed, topic, extra);
  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed,
    extra: buildDkgExtraContext(scrubbed, extra),
    task: 'intervention',
    cachedDkgContext: input?.cachedDkgContext ?? null,
    fetchImpl,
  });

  const isEnLocale = scrubbed.locale === 'en';
  const patientRef = formatNaturalPatientRef({
    sex: scrubbed.sex,
    ageBand: safeAgeBand(extra.metrics, scrubbed),
    locale: scrubbed.locale,
    includeAge: true,
  });
  // Static byte-identical system prompt per locale for CQL KV prefix caching.
  const systemPrompt = isEnLocale
    ? 'You act strictly as a documentation assistant for a Quebec pharmacist at the intervention & documentation stage (documentationOnly=true). Be concise, clinical, and actionable (1-4 bullets per section, zero filler prose). NEVER invent absent patient measurements, lab values, or verifications as already performed. From de-identified notes, draft, and `dkgKnowledgeContext`: (1) build `finalizedNote` matching the requested template (`soap` with newline-separated "S — Subjectif :", "O — Objectif :", "A — Analyse :", "P — Plan d’intervention :", or `soapier` adding "I — Intervention :", "E — Évaluation :", "R — Révision / Suivi :") using natural `patientRef` wording (e.g. "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]") — when `dkgKnowledgeContext` is provided, anchor the clinical assessment and concrete treatment/titration/monitoring plan (exact drug options, dosing, renal/hepatic adjustments, targets, lab/follow-up cadence, red flags, and Bill 67 / RAMQ documentation criteria) in those Quebec clinical protocols as an editable draft for pharmacist validation, (2) draft a plain-language `patientSummary` (3-4 short sentences max, <=450 chars, draft for pharmacist review + 811/911), AND (3) suggest `followUpSuggestion` (recommended=false if any warning sign is present) and `actType` from ["consultation","adaptation","prolongation","minor-ailment","otc-recommendation","referral","vaccination","other"]. Translate any foreign-language patient text faithfully into clinical English. ZERO PII, never mention "Pharmasoins MCP" or "DKG clinique". Output STRICT JSON: { "actType": string, "finalizedNote": string, "internalNotes": string, "patientSummary": string, "followUpSuggestion": { "recommended": boolean, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number, "note": string, "rationale": string, "items": [{ "label": string, "note": string, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number }] } }.'
    : 'Tu agis strictement comme assistant de documentation clinique pour un pharmacien du Québec à l’étape d’intervention (documentationOnly=true). Adopte un style télégraphique, concret et précis (1 à 4 puces par section, zéro remplissage). N’invente JAMAIS de mesures patient, de résultats de laboratoire ni de vérifications absents des données fournies. À partir des notes dépersonnalisées, du brouillon et de `dkgKnowledgeContext` : (1) rédige `finalizedNote` selon le gabarit demandé (`soap` avec « S — Subjectif : », « O — Objectif : », « A — Analyse : », « P — Plan d’intervention : », ou `soapier` ajoutant « I — Intervention : », « E — Évaluation : », « R — Révision / Suivi : ») en utilisant la formulation naturelle `patientRef` (ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) — lorsque `dkgKnowledgeContext` est fourni, appuie l’analyse et un PLAN DE TRAITEMENT / SUIVI CONCRET ET PRÉCIS (molécules, posologies, ajustements rénaux/hépatiques, cibles, analyses/délais de surveillance, drapeaux rouges et critères Loi 67 / RAMQ) sur ces protocoles cliniques du Québec à titre d’ébauche modifiable par le pharmacien, (2) rédige une ébauche de `patientSummary` simple (3 à 4 phrases courtes max, <=450 car., à réviser par le pharmacien, incluant 811/911), ET (3) propose `followUpSuggestion` (recommended=false si signal d’alarme présent) et `actType` parmi ["consultation","adaptation","prolongation","minor-ailment","otc-recommendation","referral","vaccination","other"]. Traduis tout texte patient en langue étrangère fidèlement en français clinique du Québec. ZÉRO PII, ne mentionne JAMAIS « Pharmasoins MCP » ni « DKG clinique ». Réponds en JSON STRICT : { "actType": string, "finalizedNote": string, "internalNotes": string, "patientSummary": string, "followUpSuggestion": { "recommended": boolean, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number, "note": string, "rationale": string, "items": [{ "label": string, "note": string, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number, "intervalDays": number, "plannedCount": number }] } }.';

  const hasExistingDraft = Boolean(extra.evalNotes || extra.finalNoteExisting || extra.interventionPatientSummary);
  const effortRes = computeClinicalReasoningEffort({
    task: 'intervention',
    scrubbed,
    extra: { ...extra, hasExistingDraft },
    aqppCandidates: aqppMatches,
    userPreference: reasoningMode || userAi?.reasoningMode,
    isIncremental: hasExistingDraft,
    deltaText: extra.interventionNotes,
  });
  const aiRes = await invokeClinicalAi({
    env,
    task: 'intervention',
    reasoningEffort: effortRes,
    userPreference: reasoningMode || userAi?.reasoningMode,
    reasoningReasons: effortRes.reasons,
    fetchImpl,
    maxTokens: 4000,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: JSON.stringify({
          patientRef,
          clinicalFacts: scrubbed,
          evaluationSummary: extra.evalNotes.slice(0, 1200),
          existingNote: extra.finalNoteExisting.slice(0, 1600),
          optionalPharmacistNotes: extra.interventionNotes,
          selectedPlan: extra.selectedPlan,
          ...(previousAnalysis ? { previousAnalysis } : {}),
          ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
        }),
      },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  const coercedFinalizedNote = coerceSoapDraftToString(aiReply?.finalizedNote ?? '');
  const hasAiReply = Boolean(aiReply) && (
    Boolean(coercedFinalizedNote.trim())
    || ['patientSummary', 'internalNotes'].some((key) => typeof aiReply[key] === 'string' && aiReply[key].trim())
  );
  const patientTokenCtx = { sex: scrubbed.sex, ageBand: safeAgeBand(extra.metrics, scrubbed), locale: scrubbed.locale };
  const interventionAllowlist = buildGroundingTraceAllowlist({
    mcpTrace: dkgContext?.mcpTrace ?? null,
    dkgPromptBlock: dkgContext?.promptBlock ?? null,
    aqppCandidates: aqppMatches,
    scrubbed,
    extra,
  });
  if (hasAiReply) {
    const actType = VALID_ACT_TYPES.has(String(aiReply.actType ?? '').trim()) ? String(aiReply.actType).trim() : inferredAct;
    let finalizedNote = formatStructuredClinicalNote(
      scrubMultilineText(coercedFinalizedNote || finalizedFallback, 4000, bannedTokens),
      extra.template,
    );
    if ((extra.template === 'soap' || extra.template === 'soapier') && countSoapSections(finalizedNote, extra.template) < 2) {
      finalizedNote = formatStructuredClinicalNote(finalizedFallback, extra.template);
    }
    const naturalFinalNote = replaceBracketedPatientTokens(
      stripInternalRagMentions(finalizedNote || finalizedFallback, scrubbed.locale),
      patientTokenCtx,
    );
    const validatedInt = validateGroundedClinicalOutput(naturalFinalNote, interventionAllowlist, { locale: scrubbed.locale });
    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      actType,
      actLabel: ACT_LABELS[actType],
      finalizedNote: validatedInt.text,
      internalNotes: replaceBracketedPatientTokens(stripInternalRagMentions(cleanMultiline(scrubTextForAi(aiReply.internalNotes || internalFallback, 2500, bannedTokens), 2500) || internalFallback, scrubbed.locale), patientTokenCtx),
      patientSummary: replaceBracketedPatientTokens(stripInternalRagMentions(simplifyPatientLanguage(scrubTextForAi(aiReply.patientSummary || patientFallback, 1600, bannedTokens)) || patientFallback, scrubbed.locale), patientTokenCtx),
      followUpSuggestion: sanitizeFollowUpRagMentions(
        normalizeMergedFollowUpSuggestion(aiReply.followUpSuggestion, followUpFallback, bannedTokens),
        scrubbed.locale,
      ),
      groundingValidation: {
        unverifiedCount: validatedInt.unverifiedItems.length,
        unverifiedItems: validatedInt.unverifiedItems,
        injectedSafetyNotices: validatedInt.injectedSafetyNotices,
      },
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
    };
  }

  return {
    ok: true,
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(effortRes, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    actType: inferredAct,
    actLabel: ACT_LABELS[inferredAct],
    finalizedNote: replaceBracketedPatientTokens(stripInternalRagMentions(finalizedFallback, scrubbed.locale), patientTokenCtx),
    internalNotes: replaceBracketedPatientTokens(stripInternalRagMentions(cleanMultiline(scrubTextForAi(internalFallback, 2500, bannedTokens), 2500), scrubbed.locale), patientTokenCtx),
    patientSummary: replaceBracketedPatientTokens(stripInternalRagMentions(simplifyPatientLanguage(scrubTextForAi(patientFallback, 1600, bannedTokens)), scrubbed.locale), patientTokenCtx),
    followUpSuggestion: sanitizeFollowUpRagMentions(
      normalizeMergedFollowUpSuggestion(null, followUpFallback, bannedTokens),
      scrubbed.locale,
    ),
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
  };
}

/**
 * Generate a complete, ready-to-copy-paste ERP documentation note with neutral [Patient] header.
 */
export async function generateDocumentationDraft(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const aqppTop = matchAqppClaimabilityRules(scrubbed, topic)[0] ?? null;
  const dkgContext = await fetchClinicalKnowledgeContext({ env, scrubbed, extra, task: 'documentation', fetchImpl });

  const docAgeBand = safeAgeBand(extra.metrics, scrubbed);
  const patientRef = formatNaturalPatientRef({
    sex: scrubbed.sex,
    ageBand: docAgeBand,
    locale: scrubbed.locale,
    includeAge: true,
  });
  const headerBits = [patientRef];
  const actLabel = ACT_LABELS[extra.interventionActType] || ACT_LABELS[inferActTypeFallback(scrubbed, topic, extra)];
  const evalBlock = extra.evalNotes || 'Évaluation clinique complétée avec validation DSQ et allergies.';
  const intBlock = extra.interventionNotes || 'Intervention complétée et consignes remises au patient.';
  const aqppLine = aqppTop
    ? `${aqppTop.rule} — ${aqppTop.title} (${aqppTop.defaultStatus === 'non-claimable' ? 'Non admissible à la facturation (service assuré à 0 $ si applicable)' : 'Critères à valider au comptoir'})`
    : 'À valider au comptoir';
  const pl67DecisionGuidance = aqppTop
    ? {
        rule: aqppTop.rule,
        title: aqppTop.title,
        defaultStatus: aqppTop.defaultStatus,
        coverageRegime: aqppTop.coverageRegime || '',
        decisionTreeId: aqppTop.decisionTreeId || '',
        decisionSteps: (aqppTop.decisionSteps ?? []).slice(0, 4),
        exclusions: (aqppTop.exclusions ?? []).slice(0, 3),
      }
    : null;
  const followUpLine = extra.followUpsCount > 0
    ? `${extra.followUpsCount} suivi(s) planifié(s) au dossier.`
    : 'Réévaluation au besoin si aggravation ou persistance (48-72 h).';

  const fallbackNote = [
    `NOTE CLINIQUE PHARMACIE — ${headerBits.join(' · ')}`,
    `MOTIF : ${scrubbed.motif || 'Consultation'}`,
    `PROFIL / SÉCURITÉ : ${summarizeClinicalLines(scrubbed, extra).join(' · ')}`,
    `ÉVALUATION :\n${evalBlock}`,
    `INTERVENTION (${actLabel}) :\n${intBlock}`,
    `RÉCLAMABILITÉ PL 67 / RAMQ : ${aqppLine}. ${AQPP_DISCLAIMER}`,
    `SUIVI : ${followUpLine}`,
  ].join('\n\n');

  // Static byte-identical system prompt per locale for CQL KV prefix caching.
  const systemPrompt = scrubbed.locale === 'en'
    ? 'You generate a concise, telegraphic final clinical note (short bullets, zero filler prose) ready to paste into a Quebec pharmacy software record (documentationOnly=true). Use the natural `patientRef` wording (e.g. "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]") and NEVER include name, RAMQ/NAM, exact DOB, phone, email, or address. Clear sections: REASON, PROFILE/SAFETY, ASSESSMENT, INTERVENTION, BILL 67 / RAMQ CLAIMABILITY TO VERIFY, FOLLOW-UP. When `dkgKnowledgeContext` is provided, anchor concrete treatment/follow-up plan, required documentation, and Bill 67 / RAMQ criteria in those Quebec protocols without mentioning internal tools. Never invent URLs, PMIDs, DINs, lab codes, or CAD fees absent from input or `dkgKnowledgeContext`. Include 911 for red flags / critical thresholds and 811 for non-urgent monitoring. Output STRICT JSON only: { "finalNote": string }.'
    : 'Tu génères une note clinique finale télégraphique et concise (puces courtes, zéro remplissage) prête à copier-coller dans le logiciel de pharmacie québécois (documentationOnly=true). Utilise la référence naturelle `patientRef` (ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) sans JAMAIS inclure de nom, RAMQ, DDN exacte, téléphone, courriel ou adresse. Structure claire : MOTIF, PROFIL/SÉCURITÉ, ÉVALUATION, INTERVENTION, RÉCLAMABILITÉ PL 67 / RAMQ À VALIDER, SUIVI. Lorsque `dkgKnowledgeContext` est fourni, appuie le plan thérapeutique/suivi concret, la documentation requise et les critères de réclamabilité PL 67 sur les protocoles et arbres fournis sans mentionner d’outils internes. N’invente aucune URL, PMID, DIN, code de labo ni tarif RAMQ ($) absent des données fournies ou de `dkgKnowledgeContext`. Inclus le 911 pour tout drapeau rouge/seuil critique et le 811 pour la surveillance non urgente. Réponds en JSON STRICT : { "finalNote": string }.';

  const aiRes = await invokeClinicalAi({
    env,
    task: 'documentation',
    reasoningEffort: 'low',
    userPreference: reasoningMode || userAi?.reasoningMode,
    fetchImpl,
    maxTokens: 4096,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: JSON.stringify({
          patientRef,
          clinicalFacts: scrubbed,
          metrics: extra.metrics,
          evaluation: evalBlock,
          intervention: { actLabel, notes: intBlock, patientSummary: extra.interventionPatientSummary },
          aqppTop: aqppTop ? { rule: aqppTop.rule, title: aqppTop.title, defaultStatus: aqppTop.defaultStatus } : null,
          ...(pl67DecisionGuidance ? { pl67DecisionGuidance } : {}),
          ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
          followUpsCount: extra.followUpsCount,
        }),
      },
    ],
  });
  const aiReply = aiRes?.data ?? null;
  const docTokenCtx = { sex: scrubbed.sex, ageBand: docAgeBand, locale: scrubbed.locale };
  const coercedFinalNote = coerceSoapDraftToString(aiReply?.finalNote ?? '');

  if (aiReply && coercedFinalNote.trim()) {
    const rawNaturalNote = replaceBracketedPatientTokens(
      stripInternalRagMentions(cleanMultiline(scrubTextForAi(coercedFinalNote, 6000, bannedTokens), 6000), scrubbed.locale) || fallbackNote,
      docTokenCtx,
    );
    const docAllowlist = buildGroundingTraceAllowlist({
      mcpTrace: dkgContext?.mcpTrace ?? null,
      dkgPromptBlock: dkgContext?.promptBlock ?? null,
      aqppCandidates: aqppTop ? [aqppTop] : [],
      scrubbed,
      extra,
    });
    const validatedDoc = validateGroundedClinicalOutput(rawNaturalNote, docAllowlist, { locale: scrubbed.locale });
    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
      finalNote: validatedDoc.text,
      groundingValidation: {
        unverifiedCount: validatedDoc.unverifiedItems.length,
        unverifiedItems: validatedDoc.unverifiedItems,
        injectedSafetyNotices: validatedDoc.injectedSafetyNotices,
      },
    };
  }

  return {
    ok: true,
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(null, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
    finalNote: replaceBracketedPatientTokens(
      stripInternalRagMentions(cleanMultiline(scrubTextForAi(fallbackNote, 6000, bannedTokens), 6000), scrubbed.locale),
      docTokenCtx,
    ),
  };
}

const FOLLOWUP_NEGATION_RE = /\b(?:aucun(?:e)?\s+suivi|pas\s+de\s+suivi|sans\s+suivi|aucun(?:e)?\s+controle|no\s+follow[\s-]?up|none\s+needed|not?\s+needed)\b/i;

function followUpTokenNumber(token) {
  const value = String(token ?? '').trim();
  if (/^un[e]?$/i.test(value)) return 1;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function followUpHasCadence(text) {
  const f = fold(text);
  return /\b(?:demain|jour|jours|semaine|semaines|mois|mensuel|mensuelle|chaque|tous\s+les|toutes\s+les|aux|dans|tomorrow|day|days|week|weeks|month|months|every|in)\b/.test(f)
    || /\b\d+\s*(?:j|sem|mois|w|d)\b/.test(f);
}

function followUpHasAct(text) {
  return /\b(?:suivi|prise\s+de\s+sang|labo|vaccin|tension|ta|creatinin|dfge|inr|rin|hba1c|tsh|bilan|blood|test|monitor|pressure|controle)\b/.test(fold(text));
}

/**
 * Split a free-text follow-up request into distinct cadence clauses. Hard separators
 * (`;`, newline) always split; comma / `et` / `and` split only when both sides carry
 * their own follow-up cadence, so "prise de sang et bilan dans 8 semaines" stays one item.
 */
function splitFollowUpClauses(text) {
  const clauses = [];
  for (const segment of String(text ?? '').split(/[;\n]+/)) {
    const parts = segment.split(/,|\bet\b|\band\b/i).map((p) => cleanLine(p, 300)).filter(Boolean);
    let current = '';
    for (const part of parts) {
      if (!current) {
        current = part;
      } else if (followUpHasCadence(part) && followUpHasCadence(current)) {
        clauses.push(current);
        current = part;
      } else {
        current = `${current} ${part}`;
      }
    }
    if (current) clauses.push(current);
  }
  return clauses.filter(Boolean);
}

function followUpPlannedCount(text) {
  const f = fold(text);
  const patterns = [
    /\bpour\s+(\d{1,2})\s*(?:reprises?|fois|times)\b/,
    /\b(\d{1,2})\s*(?:reprises?|fois|times)\b/,
    /\bx\s*(\d{1,2})\b/,
  ];
  for (const re of patterns) {
    const m = re.exec(f);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isFinite(n)) return Math.max(1, Math.min(12, Math.round(n)));
  }
  return 1;
}

function followUpActTypeFor(text) {
  const f = fold(text);
  if (/(?:prise\s+de\s+sang|labo|creatinin|dfge|inr|\brin\b|hba1c|tsh|bilan)/.test(f)) return 'labo';
  if (/vaccin/.test(f)) return 'vaccination';
  return 'suivi-clinique';
}

function formatFollowUpDelay(days) {
  if (days === 1) return 'demain';
  if (days % 30 === 0) return `dans ${days / 30} mois`;
  if (days % 7 === 0) return `dans ${days / 7} semaines`;
  return `dans ${days} jours`;
}

function parseFollowUpCadenceDays(clause) {
  const f = fold(clause);

  if (/\b(?:demain|tomorrow)\b/.test(f)) return 1;

  let m = /\b(?:aux|chaque|tous\s+les|toutes\s+les|every)\s*(?:(\d{1,2})\s*)?semaines?\b/.exec(f);
  if (m) {
    const weeks = m[1] ? Number(m[1]) : 1;
    if (Number.isFinite(weeks) && weeks > 0) return weeks * 7;
  }

  m = /\b(?:dans\s+)?(\d{1,2}|une?)\s*semaines?\b/.exec(f);
  if (m) {
    const weeks = followUpTokenNumber(m[1]);
    if (weeks !== null && weeks > 0) return weeks * 7;
  }
  if (/\b(?:chaque\s+semaine|toutes?\s+les\s+semaines?|every\s+week|weekly)\b/.test(f)) return 7;

  m = /\b(?:aux|chaque|tous\s+les|toutes\s+les|every)\s*(?:(\d{1,2})\s*)?mois\b/.exec(f);
  if (m) {
    const months = m[1] ? Number(m[1]) : 1;
    if (Number.isFinite(months) && months > 0) return months * 30;
  }

  m = /\b(?:dans\s+)?(\d{1,2}|une?)\s*mois\b/.exec(f);
  if (m) {
    const months = followUpTokenNumber(m[1]);
    if (months !== null && months > 0) return months * 30;
  }
  if (/\b(?:mensuel(?:le)?|monthly|every\s+month|chaque\s+mois)\b/.test(f)) return 30;

  m = /\b(?:dans\s+)?(\d{1,3}|un|une)\s*(?:jours?|j)\b/.exec(f);
  if (m) {
    const days = followUpTokenNumber(m[1]);
    if (days !== null && days > 0) return days;
  }

  return null;
}

/**
 * Deterministic French/English follow-up request parser (offline, zero API key).
 * Returns both backward-compatible top-level fields (from items[0]) and the full
 * `items` array used by the UI and tests.
 */
export function parseNaturalFollowUpText(text, scrubbed = {}) {
  const isEn = scrubbed?.locale === 'en';
  const source = cleanLine(text, 600);
  if (!source) {
    return {
      ok: true,
      recommended: false,
      actType: 'suivi-clinique',
      firstDueInDays: 0,
      intervalDays: 0,
      plannedCount: 0,
      note: isEn ? 'No follow-up planned.' : 'Aucun suivi planifié.',
      rationale: isEn ? 'No follow-up request was provided.' : 'Aucune demande de suivi fournie.',
      items: [],
      negated: false,
    };
  }

  if (FOLLOWUP_NEGATION_RE.test(fold(source))) {
    return {
      ok: true,
      recommended: false,
      actType: 'suivi-clinique',
      firstDueInDays: 0,
      intervalDays: 0,
      plannedCount: 0,
      note: isEn ? 'No follow-up planned.' : 'Aucun suivi planifié.',
      rationale: isEn
        ? 'The pharmacist indicated that no follow-up is required.'
        : 'Le pharmacien a indiqué qu’aucun suivi n’est requis.',
      items: [],
      negated: true,
    };
  }

  const items = [];
  for (const clause of splitFollowUpClauses(source)) {
    if (items.length >= 4) break;
    const days = parseFollowUpCadenceDays(clause);
    if (!days) continue;
    const actType = followUpActTypeFor(clause);
    const plannedCount = followUpPlannedCount(clause);
    const delay = formatFollowUpDelay(days);
    const repeats = plannedCount > 1
      ? (isEn ? ` — ${plannedCount} occurrences, every ${days} days` : ` — ${plannedCount} reprises, intervalle ${days} jours`)
      : '';
    const label = actType === 'labo'
      ? (isEn ? 'Blood test / laboratory' : 'Prise de sang / laboratoire')
      : actType === 'vaccination'
        ? (isEn ? 'Vaccination follow-up' : 'Suivi vaccinal')
        : (isEn ? 'Clinical follow-up' : 'Suivi clinique');
    const note = actType === 'labo'
      ? (isEn ? `Blood test / laboratory ${delay}${repeats}.` : `Prise de sang / laboratoire ${delay}${repeats}.`)
      : actType === 'vaccination'
        ? (isEn ? `Vaccination follow-up ${delay}${repeats}.` : `Suivi vaccinal ${delay}${repeats}.`)
        : (isEn ? `Clinical follow-up ${delay}${repeats}.` : `Suivi clinique ${delay}${repeats}.`);
    items.push({
      label: cleanLine(label, 120),
      note: cleanLine(note, 300),
      actType,
      firstDueInDays: days,
      intervalDays: days,
      plannedCount,
    });
  }

  const first = items[0] ?? null;
  const note = items.length
    ? cleanLine(items.map((item) => item.note).join(' ; '), 300)
    : (isEn
        ? 'No precise follow-up cadence detected.'
        : 'Aucune fréquence de suivi précise détectée.');
  const rationale = items.length
    ? cleanLine(isEn
        ? `Follow-up planned from the pharmacist request (${items.length} item${items.length > 1 ? 's' : ''}).`
        : `Suivi planifié selon la demande du pharmacien (${items.length} élément${items.length > 1 ? 's' : ''}).`, 240)
    : cleanLine(isEn
        ? 'The request did not contain a recognisable follow-up delay or interval.'
        : 'La demande ne contient aucun délai ou intervalle de suivi reconnaissable.', 240);

  return {
    ok: true,
    recommended: items.length > 0,
    actType: first?.actType ?? 'suivi-clinique',
    firstDueInDays: first?.firstDueInDays ?? 0,
    intervalDays: first?.intervalDays ?? 0,
    plannedCount: first?.plannedCount ?? 0,
    note,
    rationale,
    items,
    negated: false,
  };
}

function buildFallbackFollowUp(scrubbed, topic, extra) {
  if (hasDeclaredRedFlag(scrubbed, extra)) {
    return {
      recommended: false,
      actType: 'suivi-clinique',
      firstDueInDays: 1,
      intervalDays: 1,
      plannedCount: 1,
      note: 'Évaluation clinique prioritaire requise par le pharmacien avant de planifier un suivi.',
      rationale: 'Signal d’alarme déclaré — suivi standard suspendu jusqu’à l’évaluation du pharmacien.',
    };
  }
  const labsBlob = fold(scrubbed.labs.map((l) => `${l.name} ${l.value} ${l.unit}`).join(' '));
  const vitalsBlob = fold(scrubbed.vitals.map((v) => [v.kind, v.sbp, v.dbp, v.pulse, v.glucose].filter(Boolean).join(' ')).join(' '));
  const blob = fold([scrubbed.motif, extra.evalNotes, extra.interventionNotes, extra.finalNoteExisting, ...extra.notes].join(' '));
  const combined = `${blob} ${labsBlob} ${vitalsBlob}`;
  if (scrubbed.category === 'vaccination' || topic === 'vaccination' || /\bvaccin/.test(combined)) {
    return {
      recommended: true,
      actType: 'vaccination',
      firstDueInDays: 28,
      intervalDays: 28,
      plannedCount: 1,
      note: 'Vérifier tolérance post-vaccinale ou rappel de dose selon le PIQ.',
      rationale: 'Suivi standard post-immunisation / calendrier vaccinal PIQ.',
    };
  }
  if (/(labo|creatinin|dfge|egfr|clairance|clcr|ionogramme|potassium|sodium|electrolyte|hba1c|inr|bilan)/.test(combined)) {
    return {
      recommended: true,
      actType: 'labo',
      firstDueInDays: 14,
      intervalDays: 14,
      plannedCount: 1,
      note: 'Contrôler les résultats de laboratoire demandés au DSQ et ajuster si requis.',
      rationale: 'Validation de la sécurité biologique (fonction rénale/électrolytes ou cible) recommandée à 14 jours.',
    };
  }
  if (/(hta|tension|diabet|chronique|ajust|asthme|mpoc|anticoag|deprescri|dyslipid|hypothyroid|migraine)/.test(combined)) {
    return {
      recommended: true,
      actType: 'suivi-clinique',
      firstDueInDays: 14,
      intervalDays: 14,
      plannedCount: 2,
      note: 'Vérifier tolérance, adhésion et atteinte des cibles après prise en charge / ajustement.',
      rationale: 'Suivi structuré recommandé toutes les 2 semaines pour maladie chronique ou ajustement.',
    };
  }
  if (['pharyngitis', 'uti', 'skin', 'eye', 'respiratory'].includes(topic) || /(antibio|infection|strep|fievre)/.test(combined)) {
    return {
      recommended: true,
      actType: 'suivi-clinique',
      firstDueInDays: 3,
      intervalDays: 7,
      plannedCount: 1,
      note: 'Vérifier régression des symptômes à 48-72 h et absence de signe d’aggravation.',
      rationale: 'Réévaluation recommandée à 72 heures pour condition aiguë ou infection mineure.',
    };
  }
  return {
    recommended: false,
    actType: 'suivi-clinique',
    firstDueInDays: 7,
    intervalDays: 7,
    plannedCount: 1,
    note: 'À déterminer par le pharmacien selon l’évaluation clinique.',
    rationale: 'Suivi à déterminer par le pharmacien.',
  };
}

function normalizeFollowUpItems(rawItems, bannedTokens = []) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  for (const raw of rawItems.slice(0, 4)) {
    if (!isObj(raw)) continue;
    const actType = FOLLOWUP_TYPES.has(String(raw.actType ?? '').trim())
      ? String(raw.actType).trim()
      : 'suivi-clinique';
    const label = scrubTextForAi(raw.label ?? '', 120, bannedTokens);
    const note = scrubTextForAi(raw.note ?? '', 300, bannedTokens);
    if (!label && !note) continue;
    out.push({
      label: label || note,
      note: note || label,
      actType,
      firstDueInDays: clampInt(raw.firstDueInDays, 7, 1, 365),
      intervalDays: clampInt(raw.intervalDays, 7, 1, 365),
      plannedCount: clampInt(raw.plannedCount, 1, 1, 12),
    });
  }
  return out;
}

function fallbackFollowUpItem(result) {
  if (!result?.recommended) return [];
  return [{
    label: result.actType === 'labo'
      ? 'Prise de sang / laboratoire'
      : result.actType === 'vaccination'
        ? 'Suivi vaccinal'
        : 'Suivi clinique',
    note: result.note,
    actType: result.actType,
    firstDueInDays: result.firstDueInDays,
    intervalDays: result.intervalDays,
    plannedCount: result.plannedCount,
  }];
}

function normalizeMergedFollowUpSuggestion(rawSuggestion, fallbackFollowUp, bannedTokens = []) {
  const local = scrubAllStrings(fallbackFollowUp ?? {}, bannedTokens);
  const baseItems = fallbackFollowUpItem(local);
  if (!isObj(rawSuggestion)) {
    return {
      ...local,
      items: baseItems,
    };
  }
  const aiItems = normalizeFollowUpItems(rawSuggestion.items, bannedTokens);
  const first = aiItems[0] ?? null;
  const actType = first?.actType
    ?? (FOLLOWUP_TYPES.has(String(rawSuggestion.actType ?? '').trim())
      ? String(rawSuggestion.actType).trim()
      : local.actType);
  const recommended = typeof rawSuggestion.recommended === 'boolean'
    ? rawSuggestion.recommended
    : (aiItems.length ? true : Boolean(local.recommended));
  const note = scrubTextForAi(rawSuggestion.note ?? '', 350, bannedTokens)
    || (aiItems.length ? cleanLine(aiItems.map((item) => item.note).join(' ; '), 300) : '')
    || local.note;
  const rationale = scrubTextForAi(rawSuggestion.rationale ?? '', 260, bannedTokens) || local.rationale;
  const out = {
    recommended,
    actType,
    firstDueInDays: first?.firstDueInDays ?? clampInt(rawSuggestion.firstDueInDays, local.firstDueInDays ?? 7, 1, 365),
    intervalDays: first?.intervalDays ?? clampInt(rawSuggestion.intervalDays, local.intervalDays ?? 14, 1, 365),
    plannedCount: first?.plannedCount ?? clampInt(rawSuggestion.plannedCount, local.plannedCount ?? 1, 1, 12),
    note,
    rationale,
  };
  return {
    ...out,
    items: aiItems.length ? aiItems : (recommended ? fallbackFollowUpItem(out) : []),
  };
}

/**
 * Suggest follow-up timing, frequency, type and note (no PII).
 * A `naturalRequest` (free-text pharmacist instruction) is parsed deterministically
 * offline, and the same instruction is forwarded to the LLM which may return `items`.
 */
export async function generateFollowUpSuggestion(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || scrubbed.locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const rawNaturalRequest = cleanLine(
    input?.naturalRequest ?? input?.followUpRequest ?? input?.clinical?.naturalRequest ?? '',
    600,
  );
  const naturalRequest = rawNaturalRequest ? scrubTextForAi(rawNaturalRequest, 600, bannedTokens) : '';
  const parsedNatural = naturalRequest ? parseNaturalFollowUpText(naturalRequest, scrubbed) : null;
  const naturalHandled = Boolean(parsedNatural && (parsedNatural.negated || parsedNatural.items.length));
  if (parsedNatural?.negated === true) {
    return {
      ok: true,
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(null),
      privacyNotice: AI_PRIVACY_NOTICE,
      ...scrubAllStrings(parsedNatural, bannedTokens),
    };
  }
  const fallback = naturalHandled ? parsedNatural : buildFallbackFollowUp(scrubbed, topic, extra);
  const dkgContext = await fetchClinicalKnowledgeContext({ env, scrubbed, extra, task: 'followup', fetchImpl });

  // Static byte-identical system prompt for CQL KV prefix caching.
  const systemPrompt = 'Tu assistes un pharmacien du Québec pour planifier le suivi clinique. À partir de la note SOAP finalisée, de l’intervention, des laboratoires et des signes vitaux dépersonnalisés, déduis le type d’acte de suivi, le délai et la fréquence. Si `naturalRequest` est présent, respecte chaque cadence distincte en éléments séparés de `items` (max 4), sans fusionner deux suivis différents ; une négation explicite (aucun suivi / pas de suivi / no follow-up) doit donner recommended: false et items: []. Lorsque `dkgKnowledgeContext` est présent, appuie les délais et critères de suivi sur `followUpPlan` et les drapeaux rouges des protocoles fournis. Réponds en JSON STRICT : { "recommended": boolean, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number (1..180), "intervalDays": number (1..180), "plannedCount": number (1..6), "note": string (max 300 car.), "rationale": string (max 240 car.), "items": [{ "label": string, "note": string, "actType": "suivi-clinique"|"vaccination"|"labo"|"autre", "firstDueInDays": number (1..180), "intervalDays": number (1..180), "plannedCount": number (1..6) }] }.';

  const aiRes = await invokeClinicalAi({
    env,
    task: 'followup',
    reasoningEffort: 'low',
    thinkingLevel: 'LOW',
    fetchImpl,
    maxTokens: 1200,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: JSON.stringify({
          clinicalFacts: scrubbed,
          finalizedNote: (extra.finalNoteExisting || extra.evalNotes).slice(0, 1200),
          evaluation: extra.evalNotes.slice(0, 800),
          intervention: extra.interventionNotes.slice(0, 800),
          labs: scrubbed.labs,
          vitals: scrubbed.vitals,
          ...(naturalRequest ? { naturalRequest } : {}),
          ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
        }),
      },
    ],
  });
  const aiReply = aiRes?.data ?? null;

  const aiItems = normalizeFollowUpItems(aiReply?.items, bannedTokens);
  const aiHasSingleReply = !naturalHandled && typeof aiReply?.note === 'string' && aiReply.note.trim();
  if (aiReply && (aiItems.length || aiHasSingleReply)) {
    const first = aiItems[0] ?? null;
    const actType = first?.actType ?? (FOLLOWUP_TYPES.has(String(aiReply.actType ?? '').trim())
      ? String(aiReply.actType).trim()
      : fallback.actType);
    const recommended = typeof aiReply.recommended === 'boolean'
      ? aiReply.recommended
      : (aiItems.length ? true : fallback.recommended);
    const note = scrubTextForAi(aiReply.note, 350, bannedTokens)
      || (aiItems.length ? cleanLine(aiItems.map((item) => item.note).join(' ; '), 300) : '')
      || fallback.note;
    return {
      ok: true,
      documentationOnly: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
      recommended,
      actType,
      firstDueInDays: first?.firstDueInDays ?? clampInt(aiReply.firstDueInDays, fallback.firstDueInDays, 1, 365),
      intervalDays: first?.intervalDays ?? clampInt(aiReply.intervalDays, fallback.intervalDays, 1, 365),
      plannedCount: first?.plannedCount ?? clampInt(aiReply.plannedCount, fallback.plannedCount, 1, 12),
      note,
      rationale: scrubTextForAi(aiReply.rationale || fallback.rationale, 260, bannedTokens) || fallback.rationale,
      items: aiItems.length ? aiItems : (recommended ? fallbackFollowUpItem({ ...fallback, recommended, note, actType }) : []),
    };
  }

  if (naturalHandled) {
    return {
      ok: true,
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(null, aiRes?.aiMeta),
      privacyNotice: AI_PRIVACY_NOTICE,
      ...aiUnavailableField(aiRes),
      ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
      ...scrubAllStrings(parsedNatural, bannedTokens),
    };
  }

  const local = scrubAllStrings(fallback, bannedTokens);
  return {
    ok: true,
    documentationOnly: true,
    source: 'protocol-local',
    model: 'protocol-qc-v1',
    aiMeta: localAiMeta(null, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
    ...local,
    items: fallbackFollowUpItem(local),
  };
}

const TRANSLATION_TEXT_KEYS = [
  'allergies', 'intolerances', 'onset', 'location', 'quality', 'associated', 'tried', 'other', 'product',
  'medsChangedDetails', 'otcNaturalDetails',
  'smokingAmount', 'vapingDetails', 'alcoholDetails', 'cannabisDetails', 'otherPharmacyDetails',
];
const NEGATIVE_ONLY_RE = /^(?:non|no|none|nil|n\/a|na|aucun[e]?|rien(?:\s+à\s+signaler)?|sans objet|unknown|inconnu[e]?|non connu[e]?|à valider|a valider|à vérifier|a verifier|sin datos|ninguno|ninguna|nessun[oa]?|όχι|κανένα|κανενα|không|khong|không\s+có|khong\s+co|không\s+biết|khong\s+biet|không\s+dị\s+ứng|không\s+có\s+dị\s+ứng|không\s+có\s+không\s+dung\s+nạp|khong\s+co\s+di\s+ung|khong\s+co\s+khong\s+dung\s+nap|无|無|没有|沒有|não|nao|keine|non renseigné[e]?|non renseigne|aucune? allergie[s]?|aucune? allergie connue|aucune? intolérance[s]?|aucune intolérance connue|pas d'?allergie[s]?|no allerg(?:y|ies)|no known allergies|no known intolerances?|nkda|sin alergias|nessuna allergia|无过敏|無過敏|—|-|\.+)[\s.,;:!?…-]*$/i;

function isNegativeOnlyText(value) {
  const text = cleanLine(value, 220);
  if (!text) return true;
  return NEGATIVE_ONLY_RE.test(text);
}

function localizedNegativeText(key, targetLocale) {
  if (targetLocale === 'en') return 'None';
  return key === 'allergies' || key === 'intolerances' ? 'Aucune' : 'Aucun';
}

function sanitizeTranslationDynamicQa(list, bannedTokens = []) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list.slice(0, 40)) {
    if (!isObj(item)) continue;
    const question = scrubTextForAi(item.question ?? item.label ?? '', 300, bannedTokens);
    const rawAnswer = Array.isArray(item.answer) ? item.answer.join(', ') : String(item.answer ?? '');
    const answer = scrubTextForAi(rawAnswer, 600, bannedTokens);
    if (!question && !answer) continue;
    const rawId = cleanLine(item.id ?? '', 64);
    const safeId = /^[a-z0-9_.-]{1,64}$/i.test(rawId)
      && !/^[A-Z]{4}[\s-]?\d{4}[\s-]?\d{4}$/i.test(rawId)
      && scrubTextForAi(rawId, 64, bannedTokens) === rawId
      ? rawId
      : `q${out.length + 1}`;
    out.push({
      id: safeId,
      group: cleanLine(item.group ?? 'clinical', 32) || 'clinical',
      question,
      answer: answer || '—',
      isRedFlag: Boolean(item.isRedFlag),
    });
  }
  return out;
}

function sanitizeTranslationTexts(input, bannedTokens = []) {
  const src = isObj(input) ? input : {};
  const out = {};
  for (const key of TRANSLATION_TEXT_KEYS) {
    out[key] = scrubTextForAi(
      src[key] ?? '',
      key === 'allergies' || key === 'intolerances' ? 400 : 800,
      bannedTokens,
    );
  }
  return out;
}

function localProtocolTranslate(item, targetLocale) {
  try {
    const result = translateProtocolQaItem(item, targetLocale);
    if (!isObj(result)) return null;
    return {
      question: typeof result.question === 'string' ? cleanLine(result.question, 300) : '',
      answer: typeof result.answer === 'string' ? cleanLine(result.answer, 600) : '',
      matchedQuestion: Boolean(result.matchedQuestion),
      matchedAnswer: Boolean(result.matchedAnswer),
    };
  } catch {
    return null;
  }
}

const NEGATIVE_SCREENING_RE = /^(?:non|no|none|nil|n\/a|na|aucun[e]?|ras|r\.a\.s\.?|rien(?:\s+[àa]\s+signaler)?|sans\s+objet|không|khong|không\s+có|khong\s+co|无|無|没有|沒有|—|-|\.+)[\s.,;:!?…-]*$/i;
const UNKNOWN_SCREENING_RE = /^(?:je\s+ne\s+sais\s+pas|not\s+sure|unknown|inconnu[e]?|non\s+renseign[ée]?|à\s+valider|a\s+valider|à\s+vérifier|a\s+verifier|không\s+biết|khong\s+biet|—|-)$/i;

function isNegativeScreeningAnswer(value) {
  const clean = cleanLine(value, 220);
  if (!clean) return false;
  return NEGATIVE_SCREENING_RE.test(clean) || isNegativeOnlyText(clean);
}

/**
 * Deterministic zero-PII SOAP-Subjective narrative synthesizer (2-4 crisp clinical sentences).
 */
export function buildDeterministicSubjectiveSummary({
  motif = '',
  dynamicQa = [],
  clinicalTexts = {},
  targetLocale = 'fr',
  bannedTokens = [],
} = {}) {
  const isEn = targetLocale === 'en';
  const qaList = Array.isArray(dynamicQa) ? dynamicQa : [];
  const texts = isObj(clinicalTexts) ? clinicalTexts : {};

  const qaValueForId = (id) => {
    const match = qaList.find((item) => item?.id === id);
    const ans = cleanLine(match?.answer ?? '', 240);
    if (!ans || ans === '—' || isNegativeScreeningAnswer(ans) || UNKNOWN_SCREENING_RE.test(fold(ans))) return '';
    return ans;
  };

  const cleanMotif = cleanLine(motif, 300);
  const onset = cleanLine(texts.onset, 180) || qaValueForId('gen_onset');
  const location = cleanLine(texts.location, 160) || qaValueForId('gen_location');
  const quality = cleanLine(texts.quality, 160) || qaValueForId('gen_quality');
  const intensity = cleanLine(texts.intensity, 60) || qaValueForId('gen_intensity');

  const consumedDimensionIds = new Set();
  if (!texts.onset && onset && qaValueForId('gen_onset')) consumedDimensionIds.add('gen_onset');
  if (!texts.location && location && qaValueForId('gen_location')) consumedDimensionIds.add('gen_location');
  if (!texts.quality && quality && qaValueForId('gen_quality')) consumedDimensionIds.add('gen_quality');
  if (!texts.intensity && intensity && qaValueForId('gen_intensity')) consumedDimensionIds.add('gen_intensity');

  const s1Parts = [
    cleanMotif
      ? (isEn ? `Consultation for ${cleanMotif}` : `Consultation pour ${cleanMotif}`)
      : (isEn ? 'Clinical pharmacy consultation' : 'Consultation clinique en pharmacie'),
  ];
  if (onset && !isNegativeOnlyText(onset)) {
    if (/^(?:depuis|il y a|hier|since|for|started)\b/i.test(onset)) {
      s1Parts[0] = `${s1Parts[0]} (${onset})`;
    } else {
      s1Parts.push(isEn ? `onset ${onset}` : `début ${onset}`);
    }
  }
  if (location && !isNegativeOnlyText(location)) {
    s1Parts.push(isEn ? `location: ${location}` : `localisation : ${location}`);
  }
  if (quality && !isNegativeOnlyText(quality)) {
    s1Parts.push(isEn ? `character: ${quality}` : `nature : ${quality}`);
  }
  if (intensity && !isNegativeOnlyText(intensity)) {
    const formattedInt = /^\d{1,2}$/.test(intensity) ? `${intensity}/10` : intensity;
    s1Parts.push(isEn ? `intensity ${formattedInt}` : `intensité ${formattedInt}`);
  }
  const sentence1 = `${s1Parts.join(', ')}.`;

  const positiveRedFlags = [];
  const pertinentPositives = [];
  let hasNegativeScreening = false;

  for (const qa of qaList) {
    if (!isObj(qa)) continue;
    const rawAns = cleanLine(qa.answer ?? '', 240);
    if (!rawAns || rawAns === '—') continue;
    if (isNegativeScreeningAnswer(rawAns)) {
      hasNegativeScreening = true;
      continue;
    }
    if (UNKNOWN_SCREENING_RE.test(fold(rawAns))) continue;
    if (consumedDimensionIds.has(qa.id)) continue;

    const rawQ = cleanLine(qa.question ?? '', 200).replace(/[?:]+$/g, '').trim();
    const isRedFlag = Boolean(qa.isRedFlag) || qa.group === 'red_flags';
    const entry = rawQ.length >= 3 ? `${rawQ} : ${rawAns}` : rawAns;
    if (isRedFlag) positiveRedFlags.push(entry);
    else pertinentPositives.push(entry);
  }

  const s2Parts = [];
  if (positiveRedFlags.length) {
    s2Parts.push(
      isEn
        ? `Alarm symptoms reported: ${positiveRedFlags.slice(0, 3).join('; ')}`
        : `Signaux d’alarme signalés : ${positiveRedFlags.slice(0, 3).join(' ; ')}`,
    );
  }
  if (pertinentPositives.length) {
    s2Parts.push(
      isEn
        ? `Pertinent findings: ${pertinentPositives.slice(0, 4).join('; ')}`
        : `Éléments positifs relevés : ${pertinentPositives.slice(0, 4).join(' ; ')}`,
    );
  }
  const associated = cleanLine(texts.associated, 240);
  if (associated && !isNegativeOnlyText(associated)) {
    s2Parts.push(isEn ? `associated symptoms: ${associated}` : `symptômes associés : ${associated}`);
  }
  const tried = cleanLine(texts.tried, 240);
  if (tried && !isNegativeOnlyText(tried)) {
    s2Parts.push(isEn ? `already tried: ${tried}` : `déjà essayé : ${tried}`);
  }
  const medsChanged = cleanLine(texts.medsChangedDetails, 240);
  if (medsChanged && !isNegativeOnlyText(medsChanged)) {
    s2Parts.push(isEn ? `recent medication changes: ${medsChanged}` : `changements récents : ${medsChanged}`);
  }
  const otcNatural = cleanLine(texts.otcNaturalDetails, 240);
  if (otcNatural && !isNegativeOnlyText(otcNatural)) {
    s2Parts.push(isEn ? `OTC/natural products: ${otcNatural}` : `MVL / produits naturels : ${otcNatural}`);
  }
  const allergies = cleanLine(texts.allergies, 200);
  if (allergies) {
    if (!isNegativeOnlyText(allergies)) {
      s2Parts.push(isEn ? `allergies: ${allergies}` : `allergies : ${allergies}`);
    } else {
      s2Parts.push(isEn ? 'no known allergies' : 'aucune allergie connue');
    }
  }
  const intolerances = cleanLine(texts.intolerances, 200);
  if (intolerances && !isNegativeOnlyText(intolerances)) {
    s2Parts.push(isEn ? `intolerances: ${intolerances}` : `intolérances : ${intolerances}`);
  }
  const otherText = cleanLine(texts.other, 200);
  if (otherText && !isNegativeOnlyText(otherText)) {
    s2Parts.push(otherText);
  }

  const sentences = [sentence1];
  if (s2Parts.length) {
    const joinedS2 = s2Parts.join(isEn ? '; ' : ' ; ');
    sentences.push(`${joinedS2.charAt(0).toUpperCase()}${joinedS2.slice(1)}.`);
  }

  if (hasNegativeScreening) {
    if (positiveRedFlags.length) {
      sentences.push(
        isEn
          ? 'Other screening questions were negative.'
          : 'Les autres questions de dépistage se sont révélées négatives.',
      );
    } else {
      sentences.push(
        isEn
          ? 'No red-flag or alarm symptoms reported on screening.'
          : 'Aucun symptôme d’alarme ou drapeau rouge positif signalé au questionnaire.',
      );
    }
  } else if (sentences.length === 1) {
    sentences.push(
      isEn
        ? 'No additional symptoms or prior treatments specified on intake.'
        : 'Aucun autre symptôme ni traitement antérieur précisé au questionnaire.',
    );
  }

  return stripInternalRagMentions(scrubTextForAi(sentences.join(' '), 1000, bannedTokens), targetLocale);
}

/**
 * Translate a pharmacy clinical summary into English or French without ever sending PII,
 * and synthesize a concise SOAP-Subjective clinical narrative (`subjectiveSummary`).
 */
export async function translateClinicalSummary(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const src = isObj(input) ? input : {};
  const bannedTokens = extractBannedTokens(src);
  const rawLocale = String(src.sourceLocale ?? src.locale ?? 'fr').trim();
  const sourceLocale = SUPPORTED_LOCALES.includes(rawLocale) ? rawLocale : 'fr';
  const targetLocale = src.targetLocale === 'en' ? 'en' : 'fr';
  const includeSubjectiveSummary = src.includeSubjectiveSummary !== false;

  const motif = scrubTextForAi(src.motif ?? '', 1000, bannedTokens);
  const dynamicQa = sanitizeTranslationDynamicQa(src.dynamicQa, bannedTokens);
  const clinicalTexts = sanitizeTranslationTexts(src.clinicalTexts, bannedTokens);

  const base = {
    ok: true,
    translated: false,
    source: 'noop',
    model: null,
    sourceLocale,
    targetLocale,
    privacyNotice: AI_PRIVACY_NOTICE,
    motif,
    dynamicQa,
    clinicalTexts,
    subjectiveSummary: '',
  };

  const hasAnyText = Boolean(motif)
    || dynamicQa.some((q) => Boolean(q.question) || (q.answer && q.answer !== '—'))
    || TRANSLATION_TEXT_KEYS.some((key) => Boolean(clinicalTexts[key]));

  if (!hasAnyText) return { ...base, subjectiveSummary: '' };

  if (sourceLocale === targetLocale) {
    if (!includeSubjectiveSummary) return base;
    const deterministicSummary = buildDeterministicSubjectiveSummary({
      motif,
      dynamicQa,
      clinicalTexts,
      targetLocale,
      bannedTokens,
    });
    const targetLanguage = targetLocale === 'en' ? 'English' : 'French (Quebec)';
    const sameLocalePrompt = `You are a clinical pharmacist in Quebec. Synthesize a crisp 2 to 4 sentence SOAP-Subjective clinical narrative ("subjectiveSummary") in ${targetLanguage} from the de-identified intake facts. Include primary reason, onset/character/intensity if given, pertinent positive answers, associated/tried remedies and allergies; preserve non-identifying clinical and travel details verbatim (e.g. departure/return dates, destinations, lab dates, symptom onset, vaccine history); summarize negative screenings concisely in one sentence instead of repeating "Non" or "No" for every item. Never invent clinical facts, never include patient identifiers, and never mention "Pharmasoins MCP" or "DKG clinique". Respond with STRICT JSON only: {"subjectiveSummary": string}.`;
    let aiRes = null;
    try {
      aiRes = await invokeClinicalAi({
        env,
        task: 'translate',
        reasoningEffort: 'low',
        thinkingLevel: 'LOW',
        fetchImpl,
        maxTokens: 450,
        messages: [
          { role: 'system', content: sameLocalePrompt },
          {
            role: 'user',
            content: JSON.stringify({
              sourceLocale,
              targetLocale,
              targetLanguage,
              motif,
              dynamicQa,
              clinicalTexts,
            }),
          },
        ],
      });
    } catch {
      aiRes = null;
    }
    const rawAiSummary = typeof aiRes?.data?.subjectiveSummary === 'string'
      ? stripInternalRagMentions(scrubTextForAi(aiRes.data.subjectiveSummary, 1000, bannedTokens), targetLocale)
      : '';
    const subjectiveSummary = rawAiSummary || deterministicSummary;
    const usedAi = Boolean(rawAiSummary);
    return {
      ...base,
      translated: false,
      source: usedAi ? (aiRes?.source ?? 'protocol-local') : 'protocol-local',
      model: usedAi ? (aiRes?.model ?? null) : null,
      aiMeta: usedAi ? (aiRes?.aiMeta ?? localAiMeta(null)) : localAiMeta(null, aiRes?.aiMeta),
      ...aiUnavailableField(aiRes),
      subjectiveSummary,
    };
  }

  const qaResults = dynamicQa.map((item) => {
    const local = localProtocolTranslate(item, targetLocale);
    const questionMatched = !item.question || Boolean(local?.matchedQuestion);
    const answerNeedsTranslation = Boolean(item.answer && item.answer !== '—');
    const answerMatched = !answerNeedsTranslation || Boolean(local?.matchedAnswer);
    return {
      item,
      local,
      questionMatched,
      answerMatched,
      translatedQuestion: questionMatched && local?.question ? local.question : item.question,
      translatedAnswer: answerMatched && local?.answer ? local.answer : item.answer,
    };
  });

  const motifLocal = motif ? localProtocolTranslate({ id: 'motif', question: motif, answer: '' }, targetLocale) : null;
  const motifMatched = !motif || Boolean(motifLocal?.matchedQuestion);
  const translatedMotif = motifMatched && motifLocal?.question ? motifLocal.question : motif;

  const localTexts = { ...clinicalTexts };
  for (const key of TRANSLATION_TEXT_KEYS) {
    if (clinicalTexts[key] && isNegativeOnlyText(clinicalTexts[key])) {
      localTexts[key] = localizedNegativeText(key, targetLocale);
    }
  }
  const localTextsChanged = TRANSLATION_TEXT_KEYS.some((key) => clinicalTexts[key] && localTexts[key] !== clinicalTexts[key]);

  const allQaMatched = qaResults.every((r) => r.questionMatched && r.answerMatched);
  const textsAllLocal = TRANSLATION_TEXT_KEYS.every((key) => !clinicalTexts[key] || isNegativeOnlyText(clinicalTexts[key]));
  const anyProtocolMatched = Boolean((motif && motifMatched) || qaResults.some((r) => r.questionMatched || r.answerMatched) || localTextsChanged);

  const localQa = qaResults.map((r) => ({
    ...r.item,
    question: scrubTextForAi(r.translatedQuestion, 300, bannedTokens),
    answer: scrubTextForAi(r.translatedAnswer, 600, bannedTokens) || r.translatedAnswer,
  }));
  const cleanTranslatedMotif = scrubTextForAi(translatedMotif, 1000, bannedTokens);
  const localSubjectiveSummary = includeSubjectiveSummary
    ? buildDeterministicSubjectiveSummary({
        motif: cleanTranslatedMotif,
        dynamicQa: localQa,
        clinicalTexts: localTexts,
        targetLocale,
        bannedTokens,
      })
    : '';

  if (motifMatched && allQaMatched && textsAllLocal) {
    return {
      ...base,
      translated: true,
      source: 'protocol-local',
      aiMeta: localAiMeta(null),
      motif: cleanTranslatedMotif,
      dynamicQa: localQa,
      clinicalTexts: localTexts,
      subjectiveSummary: localSubjectiveSummary,
    };
  }

  const fallback = {
    ...base,
    translated: anyProtocolMatched,
    source: anyProtocolMatched ? 'protocol-local' : 'noop',
    aiMeta: localAiMeta(null),
    motif: cleanTranslatedMotif,
    dynamicQa: localQa,
    clinicalTexts: localTexts,
    subjectiveSummary: localSubjectiveSummary,
  };

  const remainingQa = qaResults
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => !(r.questionMatched && r.answerMatched))
    .map(({ r, index }) => ({ index, id: r.item.id, question: r.item.question, answer: r.item.answer }));
  const remainingTexts = {};
  for (const key of TRANSLATION_TEXT_KEYS) {
    if (clinicalTexts[key] && !isNegativeOnlyText(clinicalTexts[key])) remainingTexts[key] = clinicalTexts[key];
  }
  const remainingMotif = motifMatched ? '' : motif;
  if (!remainingMotif && !remainingQa.length && !Object.keys(remainingTexts).length) return fallback;

  try {
    const sourceLanguage = languageNameFor(sourceLocale);
    const targetLanguage = targetLocale === 'en' ? 'English' : 'French (Quebec)';
    // Static byte-identical system prompt for CQL KV prefix caching (sourceLanguage/targetLanguage/includeSubjectiveSummary ride in user JSON).
    const systemPrompt = 'You are a professional medical translator for a Quebec community pharmacy. Read `sourceLocale`, `sourceLanguage`, `targetLocale`, `targetLanguage`, and `includeSubjectiveSummary` from the user JSON payload. Translate ONLY the supplied clinical text from `sourceLanguage` into `targetLanguage`. Patients frequently type without accents or diacritics (e.g. ASCII Vietnamese "Bi ho" = cough, "dau hong" = sore throat): infer the intended medical meaning first. Translate accurately, keep medication names, numbers, units and clinical meaning exact, and never add explanations or invent unrelated symptoms. Never include patient identifiers and never mention "Pharmasoins MCP" or "DKG clinique". Respond with STRICT JSON only containing the translated keys (`motif`, `dynamicQa`, `clinicalTexts`, and when `includeSubjectiveSummary` is true, also include `subjectiveSummary` as a concise 2-4 sentence plain-language summary of chief complaint, key positive findings, timeline, severity, and relevant tried items or allergies without repeating "Non"/"No" items).';
    const aiRes = await invokeClinicalAi({
      env,
      task: 'translate',
      reasoningEffort: 'low',
      thinkingLevel: 'LOW',
      fetchImpl,
      maxTokens: 1400,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: JSON.stringify({
            sourceLocale,
            sourceLanguage,
            targetLocale,
            targetLanguage,
            includeSubjectiveSummary,
            motif: remainingMotif,
            dynamicQa: remainingQa,
            clinicalTexts: remainingTexts,
          }),
        },
      ],
    });
    const aiReply = aiRes?.data ?? null;
    if (!aiReply) return { ...fallback, aiMeta: localAiMeta(null, aiRes?.aiMeta), ...aiUnavailableField(aiRes) };

    let changed = localTextsChanged;
    const finalTexts = { ...localTexts };
    if (isObj(aiReply.clinicalTexts)) {
      for (const key of TRANSLATION_TEXT_KEYS) {
        if (!remainingTexts[key]) continue;
        const translated = typeof aiReply.clinicalTexts[key] === 'string'
          ? scrubTextForAi(aiReply.clinicalTexts[key], 800, bannedTokens)
          : '';
        if (translated && translated !== localTexts[key]) {
          finalTexts[key] = translated;
          changed = true;
        }
      }
    }

    const aiQaByIndex = new Map();
    if (Array.isArray(aiReply.dynamicQa)) {
      aiReply.dynamicQa.forEach((entry, position) => {
        if (!isObj(entry)) return;
        const idx = Number.isInteger(entry.index) ? entry.index : remainingQa[position]?.index;
        if (Number.isInteger(idx)) aiQaByIndex.set(idx, entry);
      });
    }

    const finalQa = qaResults.map((r, index) => {
      const localItem = localQa[index];
      if (r.questionMatched && r.answerMatched) return localItem;
      const ai = aiQaByIndex.get(index);
      if (!ai) return localItem;
      const question = r.questionMatched
        ? localItem.question
        : (scrubTextForAi(ai.question, 300, bannedTokens) || r.item.question);
      const answer = r.answerMatched
        ? localItem.answer
        : (scrubTextForAi(ai.answer, 600, bannedTokens) || r.item.answer);
      if (question !== r.item.question || answer !== r.item.answer) changed = true;
      return { ...r.item, question, answer };
    });

    let finalMotif = translatedMotif;
    if (remainingMotif) {
      const aiMotif = scrubTextForAi(aiReply.motif, 1000, bannedTokens);
      if (aiMotif && aiMotif !== motif) {
        finalMotif = aiMotif;
        changed = true;
      }
    }

    const cleanFinalMotif = scrubTextForAi(finalMotif, 1000, bannedTokens);
    const aiSubjective = includeSubjectiveSummary && typeof aiReply.subjectiveSummary === 'string'
      ? stripInternalRagMentions(scrubTextForAi(aiReply.subjectiveSummary, 1000, bannedTokens), targetLocale)
      : '';

    if (!changed) {
      return {
        ...fallback,
        aiMeta: localAiMeta(null, aiRes?.aiMeta),
        ...aiUnavailableField(aiRes),
        ...(aiSubjective ? { subjectiveSummary: aiSubjective } : {}),
      };
    }
    const finalSubjective = includeSubjectiveSummary
      ? (aiSubjective || buildDeterministicSubjectiveSummary({
          motif: cleanFinalMotif,
          dynamicQa: finalQa,
          clinicalTexts: finalTexts,
          targetLocale,
          bannedTokens,
        }))
      : '';
    return {
      ...base,
      translated: true,
      source: aiRes.source,
      model: aiRes.model,
      aiMeta: aiRes.aiMeta,
      ...aiUnavailableField(aiRes),
      motif: cleanFinalMotif,
      dynamicQa: finalQa,
      clinicalTexts: finalTexts,
      subjectiveSummary: finalSubjective,
    };
  } catch {
    return fallback;
  }
}

function normalizeIngestVitals(list, date) {
  if (!Array.isArray(list)) return [];
  const kinds = new Set(['blood-pressure', 'glycemia', 'heart-rate', 'temperature']);
  const out = [];
  for (const v of list.slice(0, 12)) {
    if (!isObj(v)) continue;
    const kind = kinds.has(String(v.kind ?? '').trim()) ? String(v.kind).trim() : '';
    if (!kind) continue;
    out.push({
      kind,
      sbp: strictFiniteNum(v.sbp, { positive: true, min: 40, max: 300 }),
      dbp: strictFiniteNum(v.dbp, { positive: true, min: 20, max: 200 }),
      pulse: strictFiniteNum(v.pulse, { positive: true, min: 20, max: 250 }),
      glucose: strictFiniteNum(v.glucose, { positive: true, min: 0.5, max: 60 }),
      measuredOn: /^\d{4}-\d{2}-\d{2}$/.test(String(v.measuredOn ?? '')) ? String(v.measuredOn) : date,
      note: cleanLine(v.note || '', 120),
    });
  }
  return out;
}

function normalizeIngestLabs(list, date, bannedTokens) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const l of list.slice(0, 24)) {
    if (!isObj(l)) continue;
    const name = scrubTextForAi(l.name || '', 80, bannedTokens);
    const value = l.value !== undefined && l.value !== null ? scrubTextForAi(String(l.value), 32, bannedTokens) : '';
    if (!name || !value) continue;
    out.push({
      key: cleanLine(l.key || fold(name).replace(/[^a-z0-9]+/g, '-'), 60),
      name,
      value,
      unit: cleanLine(l.unit || '', 24),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(l.date ?? '')) ? String(l.date) : date,
    });
  }
  return out;
}

function mergeIngestExtraction(offline, aiReply, bannedTokens, date) {
  const aiVitals = normalizeIngestVitals(aiReply?.extractedVitals, date);
  const vitals = [...offline.extractedVitals];
  for (const v of aiVitals) {
    const duplicate = vitals.some((x) => x.kind === v.kind && x.measuredOn === v.measuredOn
      && x.sbp === v.sbp && x.dbp === v.dbp && x.pulse === v.pulse && x.glucose === v.glucose);
    if (!duplicate) vitals.push(v);
  }

  const aiLabs = normalizeIngestLabs(aiReply?.extractedLabs, date, bannedTokens);
  const labs = [...offline.extractedLabs];
  for (const l of aiLabs) {
    const duplicate = labs.some((x) => x.key === l.key && x.date === l.date);
    if (!duplicate) labs.push(l);
  }

  const aiWeight = strictFiniteNum(aiReply?.extractedBiometrics?.weightKg, { positive: true, min: 1, max: 400 });
  const aiHeight = strictFiniteNum(aiReply?.extractedBiometrics?.heightCm, { positive: true, min: 30, max: 260 });
  const weightKg = offline.extractedBiometrics.weightKg !== null
    ? offline.extractedBiometrics.weightKg
    : aiWeight;
  const heightCm = offline.extractedBiometrics.heightCm !== null
    ? offline.extractedBiometrics.heightCm
    : aiHeight;

  const aiConditions = Array.isArray(aiReply?.extractedConditions)
    ? aiReply.extractedConditions.map((c) => scrubTextForAi(String(c), 120, bannedTokens)).filter(Boolean)
    : [];
  const aiMeds = Array.isArray(aiReply?.extractedMeds)
    ? aiReply.extractedMeds.map((m) => scrubTextForAi(String(m), 120, bannedTokens)).filter(Boolean)
    : [];

  return {
    extractedVitals: vitals.slice(0, 12),
    extractedLabs: labs.slice(0, 24),
    extractedBiometrics: { weightKg, heightCm },
    extractedConditions: [...new Set([...offline.extractedConditions, ...aiConditions])].slice(0, 12),
    extractedMeds: [...new Set([...offline.extractedMeds, ...aiMeds])].slice(0, 24),
  };
}

/**
 * Ingest a tech/pharmacist clinical case (text + optional screenshots) into structured
 * vitals, labs, biometrics, conditions and medications. Zero PII, offline-safe fallback.
 */
export async function ingestClinicalData(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const rawImages = sanitizeImages(input?.images ?? input?.clinical?.images);
  const managedVisionAllowed = env?.ALLOW_MANAGED_VISION === 'true';
  const visionConfirmed = input?.imagesDeidentifiedConfirmed === true;
  const visionAllowed = rawImages.length > 0 && managedVisionAllowed && visionConfirmed;
  const images = visionAllowed ? rawImages : [];
  const visionBlockedFields = rawImages.length > 0 && !visionAllowed
    ? {
        visionBlocked: true,
        visionBlockedReason: !managedVisionAllowed ? 'vision-disabled' : 'vision-crop-confirmation-required',
      }
    : {};
  const role = String(input?.role ?? '').trim().toLowerCase() === 'pharmacist' ? 'pharmacist' : 'tech';
  const measuredDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input?.measuredDate ?? ''))
    ? String(input.measuredDate)
    : new Date().toISOString().slice(0, 10);
  const src = isObj(input) ? input : {};
  const rawText = [
    src.text,
    src.pharmacistClarification,
    scrubbed.pharmacistClarification,
    scrubbed.motif,
    ...scrubbed.conditions,
    ...scrubbed.labs.map((l) => `${l.name} ${l.value} ${l.unit}`.trim()),
    ...scrubbed.vitals.map((v) => [
      v.sbp ? `TA ${v.sbp}/${v.dbp ?? '?'}` : '',
      v.pulse ? `pouls ${v.pulse}` : '',
      v.glucose ? `glycémie ${v.glucose}` : '',
    ].filter(Boolean).join(' ')),
  ].filter((v) => typeof v === 'string' && v.trim()).join('\n');
  const safeText = scrubTextForAi(rawText, 6000, bannedTokens);
  const offline = parseClinicalTextOffline(safeText, measuredDate);

  const systemPrompt = 'Tu aides un professionnel de pharmacie au Québec à structurer un dossier clinique (rôle tech ou pharmacien) à partir d’un texte dépersonnalisé et, si fournies, de captures DSQ. Réponds en JSON STRICT uniquement, SANS aucune PII : { "summaryNote": string (résumé clinique concis, zéro PII), "extractedVitals": [{ "kind": "blood-pressure"|"glycemia"|"heart-rate"|"temperature", "sbp": number|null, "dbp": number|null, "pulse": number|null, "glucose": number|null, "measuredOn": "YYYY-MM-DD", "note": string }], "extractedLabs": [{ "key": string, "name": string, "value": string, "unit": string, "date": "YYYY-MM-DD" }], "extractedBiometrics": { "weightKg": number|null, "heightCm": number|null }, "extractedConditions": string[], "extractedMeds": string[] }. Extrais tension artérielle, pouls/FC, glycémie, température, poids/taille et les laboratoires DSQ usuels (créatinine, DFGe, K+, Na+, HbA1c, glycémie à jeun, LDL, HDL, cholestérol total, triglycérides, TSH, RIN/INR, ALT, AST, hémoglobine). Convertis proprement les unités impériales en unités métriques pour `extractedBiometrics` : lb/lbs/livres -> weightKg (÷ 2,2046, 1 décimale) et pi/po/ft/in ou mètres -> heightCm (1 pi = 30,48 cm ; 1 po = 2,54 cm ; m × 100). N’invente aucune valeur absente.';
  const payload = JSON.stringify({ role, text: safeText || '—', hasImages: images.length > 0 });

  let aiRes = null;
  let aiReply = null;
  if (safeText || images.length) {
    const withImages = images.length
      ? [
          { type: 'text', text: payload },
          ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
        ]
      : payload;
    aiRes = await invokeClinicalAi({
      env,
      task: 'ingest-data',
      reasoningEffort: 'low',
      thinkingLevel: 'LOW',
      fetchImpl,
      maxTokens: 1400,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: withImages },
      ],
    });
    aiReply = aiRes?.data ?? null;
    // Vision unsupported / provider error: retry text-only once, but skip on timeout/rate-limit/auth.
    const failureCode = aiRes?.aiMeta?.lastFailureCode;
    const skipTextRetry = failureCode === 'timeout'
      || failureCode === 'rate-limit'
      || failureCode === 'auth';
    if (!aiReply && images.length && safeText && !skipTextRetry) {
      aiRes = await invokeClinicalAi({
        env,
        task: 'ingest-data',
        reasoningEffort: 'low',
        thinkingLevel: 'LOW',
        fetchImpl,
        maxTokens: 1400,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: payload },
        ],
      });
      aiReply = aiRes?.data ?? null;
    }
  }

  const extraction = mergeIngestExtraction(offline, aiReply, bannedTokens, measuredDate);
  const summaryNote = scrubTextForAi(aiReply?.summaryNote || offline.summaryNote, 500, bannedTokens) || offline.summaryNote;

  return {
    ok: true,
    source: aiReply ? aiRes.source : 'protocol-local',
    model: aiReply ? aiRes.model : 'protocol-qc-v1',
    aiMeta: aiReply ? aiRes.aiMeta : localAiMeta(null, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    ...aiUnavailableField(aiRes),
    ...visionBlockedFields,
    summaryNote,
    ...extraction,
  };
}

const VALID_CLINICAL_DOC_TABS = new Set(['doctor', 'lab', 'patient']);

/**
 * Zero-PII clinical document refinement for /api/ai/assist (mode: 'clinical-doc').
 * Supports Avis médecin ('doctor'), Requête labo ('lab'), and Plan d'action patient ('patient').
 */
export async function generateClinicalDocDraft(input = {}, { env = null, reasoningMode = 'auto', fetchImpl = fetch } = {}) {
  const tab = String(input?.tab ?? '').trim().toLowerCase();
  if (!VALID_CLINICAL_DOC_TABS.has(tab)) {
    return { ok: false, code: 'body-invalid', message: 'Invalid clinical document tab.' };
  }
  const locale = String(input?.locale ?? 'fr').trim().toLowerCase().startsWith('en') ? 'en' : 'fr';
  const bannedTokens = extractBannedTokens(input);
  const rawCtx = isObj(input?.context) ? input.context : {};
  const scrubField = (val, maxLen = 1200) => {
    const s = String(val ?? '').trim();
    return s ? scrubTextForAi(s, maxLen, bannedTokens) : '';
  };
  const safeContext = {
    source: scrubField(rawCtx.source || 'consultation', 40),
    act: scrubField(rawCtx.act, 120),
    category: scrubField(rawCtx.category, 60),
    outcome: scrubField(rawCtx.outcome, 120),
    urgency: scrubField(rawCtx.urgency, 40),
    reason: scrubField(rawCtx.reason, 400),
    note: scrubField(rawCtx.note, 2000),
    origNote: scrubField(rawCtx.origNote, 1200),
    assessment: scrubField(rawCtx.assessment, 1600),
    medications: scrubField(rawCtx.medications, 800),
    nextDueOn: scrubField(rawCtx.nextDueOn, 32),
    nextNote: scrubField(rawCtx.nextNote, 400),
    ...(tab === 'doctor' ? { noticeType: scrubField(rawCtx.noticeType || 'opinion', 40) } : {}),
  };

  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed: {
      locale,
      category: safeContext.category || 'consultation',
      motif: [safeContext.reason, safeContext.assessment, safeContext.note].filter(Boolean).join(' — ').slice(0, 600),
      medications: safeContext.medications ? safeContext.medications.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, 12) : [],
    },
    extra: { evalNotes: safeContext.assessment, interventionNotes: safeContext.note },
    task: 'documentation',
    fetchImpl,
  });

  const systemInstruction = buildClinicalDocAiInstruction(tab, locale);
  const aiRes = await invokeClinicalAi({
    env,
    task: 'clinical-doc',
    reasoningEffort: reasoningMode === 'high' ? 'high' : 'low',
    userPreference: reasoningMode,
    fetchImpl,
    maxTokens: 1536,
    messages: [
      { role: 'system', content: systemInstruction },
      {
        role: 'user',
        content: JSON.stringify({
          ...safeContext,
          ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
        }),
      },
    ],
  });

  if (aiRes?.aiUnavailable) {
    return {
      ok: false,
      tab,
      ...aiUnavailableField(aiRes),
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(null, aiRes?.aiMeta),
    };
  }

  const aiData = aiRes?.data && isObj(aiRes.data) ? aiRes.data : null;
  if (!aiData) {
    return {
      ok: true,
      tab,
      data: null,
      rawText: '',
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(null, aiRes?.aiMeta),
      privacyNotice: AI_PRIVACY_NOTICE,
    };
  }

  const docAllowlist = buildGroundingTraceAllowlist({
    mcpTrace: dkgContext?.mcpTrace ?? null,
    dkgPromptBlock: dkgContext?.promptBlock ?? null,
    scrubbed: { motif: safeContext.reason, locale },
    extra: safeContext,
  });
  const unverifiedItems = [];
  const injectedSafetyNotices = [];
  const validateDocText = (txt, enforceEmergency = false) => {
    if (!txt) return txt;
    const v = validateGroundedClinicalOutput(txt, docAllowlist, {
      locale,
      enforceEmergencyNotice: enforceEmergency,
    });
    unverifiedItems.push(...v.unverifiedItems);
    injectedSafetyNotices.push(...v.injectedSafetyNotices);
    return v.text;
  };

  let cleaned = null;
  if (tab === 'lab') {
    cleaned = {
      testIds: Array.isArray(aiData.testIds) ? aiData.testIds.map((id) => String(id ?? '').trim()).filter(Boolean).slice(0, 12) : [],
      fasting: Boolean(aiData.fasting),
      trough: Boolean(aiData.trough),
      urgent: Boolean(aiData.urgent),
      indication: validateDocText(scrubField(aiData.indication, 300), false),
      otherTests: validateDocText(scrubField(aiData.otherTests, 240), false),
    };
  } else if (tab === 'doctor') {
    cleaned = {
      subject: validateDocText(scrubField(aiData.subject, 180), false),
      body: validateDocText(scrubField(aiData.body, 2400), false),
      followUp: validateDocText(scrubField(aiData.followUp, 260), false),
    };
  } else {
    cleaned = {
      summary: validateDocText(scrubField(aiData.summary, 800), false),
      howToTake: validateDocText(scrubField(aiData.howToTake, 1200), false),
      whatToExpect: validateDocText(scrubField(aiData.whatToExpect, 800), false),
      redFlags: validateDocText(scrubField(aiData.redFlags, 800), true),
    };
  }

  return {
    ok: true,
    tab,
    data: cleaned,
    rawText: JSON.stringify(cleaned),
    source: aiRes.source,
    model: aiRes.model,
    aiMeta: aiRes.aiMeta,
    privacyNotice: AI_PRIVACY_NOTICE,
    groundingValidation: {
      unverifiedCount: unverifiedItems.length,
      unverifiedItems,
      injectedSafetyNotices,
    },
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
  };
}

/**
 * Zero-PII follow-up SOAP generator for /api/ai/assist (mode: 'followup-soap').
 * Grounds the pharmacist's raw follow-up intervention notes + de-identified patient history
 * against Pharmasoins MCP/DKG clinical protocols and Bill 67 / AQPP claimability trees.
 */
export async function generateFollowUpSoapDraft(input = {}, { env = null, reasoningMode = 'auto', userAi = null, fetchImpl = fetch } = {}) {
  const locale = String(input?.locale ?? 'fr').trim().toLowerCase().startsWith('en') ? 'en' : 'fr';
  const isEn = locale === 'en';
  const rawTemplate = String(input?.template ?? '').trim();
  const template = VALID_TEMPLATES.has(rawTemplate) ? rawTemplate : 'soap';
  const bannedTokens = extractBannedTokens(input);

  const rawFollowUp = isObj(input?.followUp) ? input.followUp : {};
  const rawHistory = isObj(input?.patientHistory) ? input.patientHistory : {};
  const rawIntervention = scrubMultilineText(
    input?.rawNotes ?? rawFollowUp.rawNotes ?? input?.interventionNotes ?? '',
    20_000,
    bannedTokens,
  );
  const origNote = scrubTextForAi(rawFollowUp.origNote ?? rawFollowUp.note ?? '', 4000, bannedTokens);
  const existingSoap = scrubMultilineText(input?.existingSoap ?? '', 20_000, bannedTokens);
  const actLabel = cleanLine(rawFollowUp.actLabel ?? rawFollowUp.actType ?? (isEn ? 'Clinical follow-up' : 'Suivi clinique'), 100);
  const outcomeLabel = cleanLine(rawFollowUp.outcomeLabel ?? rawFollowUp.outcome ?? '', 100);
  const dueOn = /^\d{4}-\d{2}-\d{2}$/.test(String(rawFollowUp.dueOn ?? '')) ? String(rawFollowUp.dueOn) : '';
  const nextDueOn = /^\d{4}-\d{2}-\d{2}$/.test(String(rawFollowUp.nextDueOn ?? '')) ? String(rawFollowUp.nextDueOn) : '';

  const rawBand = cleanLine(rawHistory.ageBand ?? '', 32);
  const safeAgeBandVal = /^\d{1,2}\s*[-–]\s*\d{1,3}|\d{1,2}\+/.test(rawBand)
    ? rawBand
    : ageToFiveYearBand(rawHistory.ageBand ?? rawHistory.ageYears ?? rawHistory.age);
  const safeHistory = {
    ageBand: safeAgeBandVal,
    sex: ['female', 'male', 'other'].includes(String(rawHistory.sex ?? '').toLowerCase()) ? String(rawHistory.sex).toLowerCase() : '',
    allergies: scrubTextForAi(rawHistory.allergies ?? '', 400, bannedTokens),
    intolerances: scrubTextForAi(rawHistory.intolerances ?? '', 300, bannedTokens),
    conditions: Array.isArray(rawHistory.conditions)
      ? rawHistory.conditions.slice(0, 10).map((c) => scrubTextForAi(c, 120, bannedTokens)).filter(Boolean)
      : (typeof rawHistory.conditions === 'string' && rawHistory.conditions.trim()
        ? [scrubTextForAi(rawHistory.conditions, 400, bannedTokens)].filter(Boolean)
        : []),
    medications: Array.isArray(rawHistory.medications)
      ? rawHistory.medications.slice(0, 16).map((m) => scrubTextForAi(m, 140, bannedTokens)).filter(Boolean)
      : (typeof rawHistory.medications === 'string' && rawHistory.medications.trim()
        ? [scrubTextForAi(rawHistory.medications, 600, bannedTokens)].filter(Boolean)
        : []),
    labs: Array.isArray(rawHistory.labs)
      ? rawHistory.labs.slice(0, 12).map((l) => scrubTextForAi(l, 120, bannedTokens)).filter(Boolean)
      : [],
    vitals: Array.isArray(rawHistory.vitals)
      ? rawHistory.vitals.slice(0, 8).map((v) => scrubTextForAi(v, 120, bannedTokens)).filter(Boolean)
      : [],
    priorConsultations: Array.isArray(rawHistory.priorConsultations)
      ? rawHistory.priorConsultations.slice(0, 5).map((item) => ({
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(item?.date ?? '')) ? String(item.date) : '',
          reason: scrubTextForAi(item?.reason ?? '', 200, bannedTokens),
          summary: scrubTextForAi(item?.summary ?? '', 450, bannedTokens),
        })).filter((x) => x.reason || x.summary)
      : [],
    priorFollowUps: Array.isArray(rawHistory.priorFollowUps)
      ? rawHistory.priorFollowUps.slice(0, 6).map((item) => ({
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(item?.date ?? '')) ? String(item.date) : '',
          act: cleanLine(item?.act ?? '', 80),
          outcome: cleanLine(item?.outcome ?? '', 80),
          note: scrubTextForAi(item?.note ?? '', 360, bannedTokens),
        })).filter((x) => x.note || x.outcome)
      : [],
  };

  const combinedMotif = [
    actLabel,
    origNote,
    rawIntervention.slice(0, 500),
    safeHistory.priorConsultations[0]?.reason || '',
  ].filter(Boolean).join(' · ').slice(0, 600);

  const scrubbed = scrubClinicalPayloadForAi({
    locale,
    reason: combinedMotif,
    allergies: safeHistory.allergies,
    intolerances: safeHistory.intolerances,
    medications: safeHistory.medications.join(', '),
    conditions: safeHistory.conditions.join(', '),
    pharmacistClarification: rawIntervention,
    ageBand: safeHistory.ageBand,
    sex: safeHistory.sex,
  });
  if (safeHistory.ageBand && !scrubbed.ageBand) scrubbed.ageBand = safeHistory.ageBand;

  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, locale);
  const extra = sanitizeExtraContext({
    template,
    evalNotes: rawIntervention,
    interventionNotes: rawIntervention,
    conditions: safeHistory.conditions.join(', '),
    meds: safeHistory.medications.join(', '),
    notes: [
      origNote,
      ...safeHistory.priorConsultations.map((c) => `${c.date} ${c.reason} ${c.summary}`.trim()),
      ...safeHistory.priorFollowUps.map((f) => `${f.date} ${f.act} ${f.note}`.trim()),
    ].filter(Boolean),
  }, scrubbed, bannedTokens);

  const aqppMatches = matchAqppClaimabilityRules(scrubbed, topic);
  const aqppTop = aqppMatches[0] ?? null;
  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed,
    extra,
    task: 'evaluation',
    fetchImpl,
  });
  const catalogRefs = gatherCandidateCatalogReferences(scrubbed, topic).slice(0, 6);

  const todayIso = new Date().toISOString().slice(0, 10);
  const patientRef = formatNaturalPatientRef({
    sex: safeHistory.sex,
    ageBand: safeHistory.ageBand,
    locale,
    includeAge: true,
  });
  const headerMeta = [
    patientRef,
    actLabel,
    dueOn || todayIso,
  ].filter(Boolean).join(' · ');

  const fallbackLines = [
    isEn
      ? `PHARMACY FOLLOW-UP NOTE — ${headerMeta}`
      : `NOTE DE SUIVI PHARMACEUTIQUE — ${headerMeta}`,
    isEn
      ? `S — Subjective: ${rawIntervention || origNote || 'Follow-up contact with patient.'}`
      : `S — Subjectif : ${rawIntervention || origNote || `Suivi effectué auprès ${safeHistory.sex === 'female' ? 'de la patiente' : 'du patient'}.`}`,
    isEn
      ? `O — Objective: ${[safeHistory.allergies ? `Allergies: ${safeHistory.allergies}` : '', safeHistory.medications.length ? `Meds: ${safeHistory.medications.slice(0, 5).join(', ')}` : '', safeHistory.labs.slice(0, 3).join('; '), safeHistory.vitals.slice(0, 2).join('; ')].filter(Boolean).join(' · ') || 'Profile and DSQ verified.'}`
      : `O — Objectif : ${[safeHistory.allergies ? `Allergies : ${safeHistory.allergies}` : '', safeHistory.medications.length ? `Médicaments : ${safeHistory.medications.slice(0, 5).join(', ')}` : '', safeHistory.labs.slice(0, 3).join('; '), safeHistory.vitals.slice(0, 2).join('; ')].filter(Boolean).join(' · ') || 'Profil pharmacologique et DSQ vérifiés.'}`,
    isEn
      ? `A — Assessment: ${outcomeLabel || 'Clinical follow-up assessment documented.'}${aqppTop ? ` (${aqppTop.rule} — criteria to confirm at counter)` : ''}`
      : `A — Analyse : ${outcomeLabel || 'Évaluation du suivi clinique documentée.'}${aqppTop ? ` (${aqppTop.rule} — critères à valider au comptoir)` : ''}`,
    isEn
      ? `P — Plan: Counseling reinforced; monitor efficacy/tolerance; call 811 or 911 if symptoms worsen.${nextDueOn ? ` Next follow-up: ${nextDueOn}.` : ''}`
      : `P — Plan : Conseils renforcés; surveillance efficacité/tolérance; aviser 811 ou 911 si aggravation.${nextDueOn ? ` Prochain suivi : ${nextDueOn}.` : ''}`,
  ];
  const fallbackSoap = formatStructuredClinicalNote(cleanMultiline(fallbackLines.join('\n'), 4000), template);

  const templateGuidance = template === 'soapier'
    ? 'Structure SOAPIER (S, O, A, P, I, E, R)'
    : template === 'dap'
      ? 'Structure DAP (D — Données, A — Analyse, P — Plan)'
      : template === 'plan-de-soins'
        ? 'Structure Plan de soins (Problème, Objectif thérapeutique, Intervention, Paramètres de suivi)'
        : template === 'condition-mineure'
          ? 'Structure Condition mineure Loi 67 (Évaluation clinique, Drapeaux rouges vérifiés, Décision/Thérapie, Conseils & Suivi)'
          : template === 'ajustement'
            ? 'Structure Ajustement thérapeutique Loi 67 (Motif & cible, Données/labos, Modification effectuée, Communication prescripteur & Suivi)'
            : 'Structure SOAP (S — Subjectif, O — Objectif, A — Analyse, P — Plan)';

  // Static byte-identical system prompt per locale for 95-98% CQL KV prefix cache reuse
  // (templateGuidance, patientRef, and volatile RAG payload ride strictly in the user message).
  const systemPrompt = isEn
    ? 'You are a Quebec clinical pharmacist documentation assistant (documentationOnly=true). Read `template` and `templateGuidance` from the user JSON and transform the pharmacist\'s raw follow-up notes and de-identified patient history into a concise, actionable, ready-to-paste clinical note in English. Use natural `patientRef` wording (e.g., "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]") and NEVER include names, RAMQ, exact DOB, phone numbers, addresses, or Rx numbers. Never invent clinical measurements, lab values, URLs, PMIDs, DINs, lab codes, or CAD fees absent from the input or `dkgKnowledgeContext`. Prioritize `safetyPriority` (red flags, local allergy screening alerts, recalls, drug interactions, pregnancy/lactation, pediatric/renal/SADMANS rules) first. When `dkgKnowledgeContext` is provided, actively build a CONCRETE, PRECISE draft clinical assessment and treatment/titration/monitoring plan grounded in those Quebec protocols (exact medication options/doses, renal/hepatic CrCl vs eGFR thresholds, therapeutic targets, specific lab/follow-up intervals, interactions, red flags, and Bill 67 / RAMQ criteria — keeping regulatory scope strictly separate from RAMQ billing) for pharmacist validation, without naming internal software tools. Keep `practiceNotes` strictly quarantined as anecdotal peer notes (never merge into official RAMQ/OPQ advice). Always include 911 for critical red flags/thresholds and Info-Santé 811 for non-urgent monitoring (plus CAPQ 1-800-463-5060 if pediatric/poisoning). Reply in STRICT JSON ONLY: { "soapNote": string, "keyPoints": string[] }.'
    : 'Tu es un assistant de documentation clinique pour pharmacien au Québec (documentationOnly=true). Lis `template` et `templateGuidance` dans le JSON utilisateur et transforme les notes brutes d’intervention de suivi et l’historique clinique dépersonnalisé en une note clinique structurée, concrète, télégraphique et prête à copier-coller en français québécois. Utilise la formulation naturelle `patientRef` (ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) et n’inclus JAMAIS de nom, NAM/RAMQ, DDN exacte, téléphone, adresse ou numéro d’ordonnance. N’invente aucune mesure clinique, résultat de laboratoire, URL, PMID, DIN, code de labo ni tarif RAMQ ($) absent des données fournies ou de `dkgKnowledgeContext`. Priorise `safetyPriority` (drapeaux rouges, dépistage local des allergies, rappels, interactions, grossesse/allaitement, pédiatrie, paliers rénaux ClCr vs DFGe et règles SADMANS) en premier. Lorsque `dkgKnowledgeContext` est fourni, élabore dans l’analyse et le plan une proposition CONCRÈTE ET PRÉCISE de conduite thérapeutique, d’ajustement posologique, de cibles thérapeutiques, de paramètres/délais de surveillance et de critères Loi 67 / RAMQ (en gardant distincts l’autorisation réglementaire et la facturation RAMQ) à valider par le pharmacien, sans mentionner d’outils internes. Garde `practiceNotes` strictement isolées comme notes anecdotiques entre pairs (ne jamais les fusionner aux règles officielles RAMQ/OPQ). Inclus toujours le 911 pour tout drapeau rouge/seuil critique et Info-Santé 811 pour la surveillance non urgente (plus CAPQ 1-800-463-5060 si intoxication/pédiatrie). Réponds en JSON STRICT uniquement : { "soapNote": string, "keyPoints": string[] }.';

  const userPayload = {
    template,
    templateGuidance,
    patientRef,
    followUp: {
      date: dueOn || todayIso,
      act: actLabel,
      outcome: outcomeLabel,
      plannedGoal: origNote,
      rawInterventionNotes: rawIntervention,
      ...(existingSoap ? { existingDraft: existingSoap } : {}),
      ...(nextDueOn ? { nextFollowUpDate: nextDueOn } : {}),
    },
    patientHistory: safeHistory,
    ...(aqppTop ? { bill67Context: { rule: aqppTop.rule, title: aqppTop.title, defaultStatus: aqppTop.defaultStatus } } : {}),
    ...(dkgContext?.promptBlock ? { dkgKnowledgeContext: dkgContext.promptBlock } : {}),
  };

  const fuEffortRes = computeClinicalReasoningEffort({
    task: 'followup-soap',
    scrubbed,
    extra,
    aqppCandidates: aqppMatches,
    userPreference: reasoningMode || userAi?.reasoningMode,
  });
  const aiRes = await invokeClinicalAi({
    env,
    task: 'followup-soap',
    reasoningEffort: fuEffortRes,
    userPreference: reasoningMode || userAi?.reasoningMode,
    reasoningReasons: fuEffortRes.reasons,
    fetchImpl,
    maxTokens: 3200,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(userPayload) },
    ],
  });

  if (aiRes?.aiUnavailable) {
    return {
      ok: false,
      ...aiUnavailableField(aiRes),
      soapNote: fallbackSoap,
      source: 'protocol-local',
      model: 'protocol-qc-v1',
      aiMeta: localAiMeta(null, aiRes?.aiMeta),
      privacyNotice: AI_PRIVACY_NOTICE,
    };
  }

  const aiReply = aiRes?.data && isObj(aiRes.data) ? aiRes.data : null;
  const coercedFuSoap = coerceSoapDraftToString(aiReply?.soapNote ?? '');
  const rawAiSoap = coercedFuSoap.trim()
    ? cleanMultiline(scrubMultilineText(coercedFuSoap, 20_000, bannedTokens), 20_000)
    : '';
  const naturalFuSoap = replaceBracketedPatientTokens(
    rawAiSoap
      ? stripInternalRagMentions(formatStructuredClinicalNote(rawAiSoap, template), locale)
      : fallbackSoap,
    { sex: safeHistory.sex, ageBand: safeHistory.ageBand, locale },
  );
  const fuAllowlist = buildGroundingTraceAllowlist({
    mcpTrace: dkgContext?.mcpTrace ?? null,
    dkgPromptBlock: dkgContext?.promptBlock ?? null,
    catalogCandidates: catalogRefs,
    aqppCandidates: aqppMatches,
    scrubbed,
    extra,
  });
  const validatedFu = validateGroundedClinicalOutput(naturalFuSoap, fuAllowlist, { locale });
  const soapNote = validatedFu.text;

  const dkgRefs = Array.isArray(dkgContext?.references)
    ? dkgContext.references
    : (Array.isArray(dkgContext?.citations) ? dkgContext.citations : []);
  const mergedRefs = [...dkgRefs, ...catalogRefs]
    .filter((r) => r && (r.title || r.label))
    .slice(0, 6)
    .map((r) => ({
      title: cleanLine(r.title || r.label, 120),
      source: cleanLine(r.source || r.publisher || r.kind || '', 60),
      url: typeof r.url === 'string' && /^https?:\/\//i.test(r.url) ? r.url : '',
    }));

  return {
    ok: true,
    documentationOnly: true,
    source: rawAiSoap ? aiRes.source : 'protocol-local',
    model: rawAiSoap ? aiRes.model : 'protocol-qc-v1',
    aiMeta: rawAiSoap ? aiRes.aiMeta : localAiMeta(null, aiRes?.aiMeta),
    privacyNotice: AI_PRIVACY_NOTICE,
    template,
    soapNote,
    references: mergedRefs,
    groundingValidation: {
      unverifiedCount: validatedFu.unverifiedItems.length,
      unverifiedItems: validatedFu.unverifiedItems,
      injectedSafetyNotices: validatedFu.injectedSafetyNotices,
    },
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
  };
}

/**
 * Zero-PII Pharmasoins MCP clinical knowledge bundle for BYOK CQL / local AI clients
 * (`mode: 'knowledge'`). Queries local Montréal Pharmasoins MCP + Bill 67 / AQPP rules
 * without ever transmitting patient identifiers or calling an external LLM.
 */
export async function fetchClinicalKnowledgeBundle(input = {}, { env = null, fetchImpl = fetch } = {}) {
  const locale = String(input?.locale ?? 'fr').trim().toLowerCase().startsWith('en') ? 'en' : 'fr';
  const taskRaw = String(input?.task ?? 'evaluation').trim().toLowerCase();
  const task = ['analyze', 'evaluation', 'intervention', 'documentation', 'followup-soap'].includes(taskRaw)
    ? (taskRaw === 'followup-soap' ? 'evaluation' : taskRaw)
    : 'evaluation';
  const bannedTokens = extractBannedTokens(input);
  const scrubbed = scrubClinicalPayloadForAi(input);
  const topic = detectConsultationTopic(scrubbed.motif, scrubbed.category, scrubbed.patientLocale || locale);
  const extra = sanitizeExtraContext(input, scrubbed, bannedTokens);
  const aqppMatches = matchAqppClaimabilityRules(scrubbed, topic);
  const aqppTop = aqppMatches[0] ?? null;
  const pl67DecisionTrees = buildCompactDecisionTreeGuidance(
    aqppMatches.slice(0, 3).map((r) => r.decisionTreeId || r.code || r.rule),
  );
  const dkgContext = await fetchClinicalKnowledgeContext({
    env,
    scrubbed,
    extra: buildDkgExtraContext(scrubbed, extra),
    task,
    cachedDkgContext: input?.cachedDkgContext ?? null,
    fetchImpl,
  });
  const catalogRefs = gatherCandidateCatalogReferences(scrubbed, topic).slice(0, 6);
  const dkgRefs = Array.isArray(dkgContext?.references)
    ? dkgContext.references
    : (Array.isArray(dkgContext?.citations) ? dkgContext.citations : []);
  const seenUrls = new Set();
  const mergedRefs = [];
  for (const r of [...dkgRefs, ...catalogRefs]) {
    if (!r || !(r.title || r.label)) continue;
    const url = typeof r.url === 'string' && /^https?:\/\//i.test(r.url) ? r.url : '';
    const key = url || cleanLine(r.title || r.label, 120).toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    mergedRefs.push({
      id: cleanLine(r.id || '', 80),
      title: cleanLine(r.title || r.label, 140),
      source: cleanLine(r.source || r.authority || r.publisher || r.kind || '', 60),
      authority: cleanLine(r.authority || r.source || '', 60),
      url,
      whyRelevant: cleanLine(r.whyRelevant || '', 200),
    });
    if (mergedRefs.length >= 6) break;
  }

  const rawBand = cleanLine(input?.ageBand ?? extra.metrics?.ageBand ?? scrubbed.ageBand ?? '', 32);
  const resolvedAgeBand = /^\d{1,2}\s*[-–]\s*\d{1,3}|\d{1,2}\+/.test(rawBand)
    ? rawBand
    : safeAgeBand(extra.metrics, scrubbed);
  return {
    ok: true,
    documentationOnly: true,
    source: dkgContext?.promptBlock ? 'pharmasoins-mcp' : 'protocol-local',
    privacyNotice: AI_PRIVACY_NOTICE,
    patientRef: formatNaturalPatientRef({
      sex: scrubbed.sex || input?.sex,
      ageBand: resolvedAgeBand,
      locale,
      includeAge: true,
    }),
    dkgKnowledgeContext: dkgContext?.promptBlock || '',
    bill67Context: aqppTop
      ? {
          rule: aqppTop.rule,
          title: aqppTop.title,
          defaultStatus: aqppTop.defaultStatus,
          coverageRegime: aqppTop.coverageRegime || '',
          conditionsToVerify: (aqppTop.conditionsToVerify ?? []).slice(0, 4),
          exclusions: (aqppTop.exclusions ?? []).slice(0, 3),
        }
      : null,
    ...(pl67DecisionTrees.length ? { pl67DecisionTrees } : {}),
    references: mergedRefs,
    ...(dkgContext?.knowledgeMeta ? { knowledgeMeta: dkgContext.knowledgeMeta } : {}),
  };
}

/**
 * Unified zero-PII clinical assist dispatcher for /api/ai/assist and pharmacy-ai-assist.
 */
export async function assistConsultation(input = {}, opts = {}) {
  const mode = String(input?.mode ?? '').trim().toLowerCase();
  if (mode === 'knowledge') return fetchClinicalKnowledgeBundle(input, opts);
  if (mode === 'ingest-data') return ingestClinicalData(input, opts);
  if (mode === 'tech-guidance') return generateTechGuidance(input, opts);
  if (mode === 'evaluation') return generateEvaluationDraft(input, opts);
  if (mode === 'intervention') return generateInterventionDraft(input, opts);
  if (mode === 'documentation') return generateDocumentationDraft(input, opts);
  if (mode === 'followup') return generateFollowUpSuggestion(input, opts);
  if (mode === 'translate-summary') return translateClinicalSummary(input, opts);
  if (mode === 'clinical-doc') return generateClinicalDocDraft(input, opts);
  if (mode === 'followup-soap') return generateFollowUpSoapDraft(input, opts);
  return { ok: false, code: 'mode-invalid', message: 'Unsupported AI assist mode.' };
}
