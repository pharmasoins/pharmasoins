import {
  buildLocalPharmacyCopy, buildZeroPiiAiBrief, computeDashboardMetrics,
  formatZeroPiiAiBriefText, projectDashboardCaseJsonLd,
} from '../../clinical/shared/clinical-metrics.mjs';
import { analyzeConsultation, assistConsultation } from '../../clinical/shared/ai-clinical.mjs';
import { normalizePhone } from '../../clinical/shared/phone.mjs';
import { emailConfigured, sendDirectLinkEmail, sendOpaqueLinkEmail } from './consultation-email.mjs';
import { smsConfigured, sendDirectLinkSms } from './consultation-sms.mjs';
import { isolatedPharmacyEnabled, pharmacySession, publicPharmacyProfile } from './consultation-phone.mjs';
import { handleVaccinationAction, VACCINATION_ACTIONS } from './consultation-vaccination.mjs';
import { currentTerms } from './terms.mjs';
import { hex, json, sha256 } from './util.mjs';

const STATES = ['received', 'callback', 'done', 'cancelled', 'unreachable', 'refused'];
const APPROACHES = ['counter', 'phone', 'assisted', 'web'];
const URGENCIES = ['urgent', 'semi-urgent', 'non-urgent'];
const cleanMultiline = (v, max = 2000) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const ASSISTED_INTENTS = ['symptoms', 'renewal', 'chronic-followup', 'prevention', 'other', 'consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier'];
const ASSISTED_CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
const ASSISTED_LOCALES = new Set(['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant', 'ar']);
const ASSISTED_ANSWER_ENUMS = {
  forSelf: ['self', 'other'],
  alreadyConsulted: ['yes', 'no', 'unknown'],
  familyDoctorAware: ['yes', 'no', 'unknown'],
  course: ['sudden', 'progressive', 'unknown'],
  smoking: ['no', 'yes', 'former'],
  alcohol: ['no', 'yes'],
  otherPharmacy: ['no', 'yes'],
  medsChanged: ['no', 'yes'],
  otcNatural: ['no', 'yes'],
};
const ASSISTED_ANSWER_TEXT = {
  reason: 1000, product: 300, productRecommendedBy: 200, onset: 200,
  location: 200, quality: 200, onsetCircumstances: 300, aggravating: 300,
  relieving: 300, associated: 1000, labs: 500, tried: 1000,
  smokingAmount: 100, alcoholPerWeek: 100, otherPharmacyDetails: 500,
  medsChangedDetails: 500, otcNaturalDetails: 500, other: 1000,
};
const EMAIL_BASIC = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const WORKFLOW_STEPS = ['patient_form', 'tech_confirmed', 'pharmacist_eval', 'intervention', 'follow_up', 'completed'];
const FOLLOWUP_STATUSES = ['pending', 'completed', 'cancelled'];
const FOLLOWUP_OUTCOMES = ['intervention', 'stable', 'adjusted', 'referred', 'unreachable', 'other'];
const OPENING_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOT_MINUTES = [10, 15, 20, 30, 45, 60];
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
function isValidCalendarDate(value) {
  const s = String(value ?? '').trim();
  if (!DATE_ONLY.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const TOKEN = /^[a-f0-9]{64}$/;
const FOLLOWUP_ID = /^[A-Za-z0-9-]{8,64}$/;
const CASE_CODE = /^PS-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const PATIENT_LINK = /^PAT-[A-Z0-9]{4,64}$/;
const PUBLIC_ORIGIN = 'https://pharmasoins.ca';
const refuse = (status, code) => json(status, { ok: false, code });
const REASONING_MODES = new Set(['auto', 'low', 'high']);
const reasoningModeFrom = (request) => {
  const raw = String(request?.headers?.get?.('x-ps-ai-reasoning') ?? '').trim().toLowerCase();
  return REASONING_MODES.has(raw) ? raw : 'auto';
};
const aiUnavailableResponse = (result) => {
  const outage = result?.aiUnavailable || result?.vertexUnavailable;
  return outage
    ? json(outage.status === 429 ? 429 : 503, {
        ok: false,
        error: 'AI_CANADA_UNAVAILABLE',
        region: outage.region || 'ca-central-1',
        retryable: outage.retryable !== false,
      })
    : null;
};
const liveVerificationRequired = (env, pharmacy) => (
  env?.CONSULTATION_MODE === 'live'
  && pharmacy?.phone_control !== 'verified'
  && pharmacy?.verification_status !== 'verified'
);
const CLAIM_WINDOW_MS = 15 * 60_000;
const CLAIM_LIMIT = 10;
const DIRECT_LINK_COOLDOWN_MS = 60_000;
const DIRECT_LINK_DEST_WINDOW_MS = 15 * 60_000;
const DIRECT_LINK_DEST_LIMIT = 3;
const DIRECT_LINK_PHARMACY_WINDOW_MS = 60 * 60_000;
const DIRECT_LINK_SMS_HOURLY = 40;
const DIRECT_LINK_EMAIL_HOURLY = 60;

const DEFAULT_HOURS = {
  slotMinutes: 30,
  days: {
    mon: { open: true, start: '09:00', end: '18:00' },
    tue: { open: true, start: '09:00', end: '18:00' },
    wed: { open: true, start: '09:00', end: '18:00' },
    thu: { open: true, start: '09:00', end: '18:00' },
    fri: { open: true, start: '09:00', end: '18:00' },
    sat: { open: true, start: '09:00', end: '17:00' },
    sun: { open: true, start: '10:00', end: '17:00' },
  },
};

function parseOpeningHours(rawJson) {
  let parsed = null;
  if (typeof rawJson === 'string' && rawJson) {
    try { parsed = JSON.parse(rawJson); } catch { parsed = null; }
  }
  const days = {};
  for (const day of OPENING_DAYS) {
    const fallback = DEFAULT_HOURS.days[day];
    const src = parsed?.days?.[day];
    days[day] = {
      open: typeof src?.open === 'boolean' ? src.open : fallback.open,
      start: HHMM.test(String(src?.start ?? '')) ? String(src.start) : fallback.start,
      end: HHMM.test(String(src?.end ?? '')) ? String(src.end) : fallback.end,
    };
  }
  const slotMinutes = SLOT_MINUTES.includes(Number(parsed?.slotMinutes)) ? Number(parsed.slotMinutes) : 30;
  return { slotMinutes, days };
}

function validateOpeningHours(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const slotMinutes = input.slotMinutes === undefined ? 30 : Number(input.slotMinutes);
  if (!SLOT_MINUTES.includes(slotMinutes) || !input.days || typeof input.days !== 'object') return null;
  const days = {};
  for (const day of OPENING_DAYS) {
    const entry = input.days[day];
    if (!entry || typeof entry !== 'object') return null;
    const open = entry.open === true;
    const start = String(entry.start ?? '');
    const end = String(entry.end ?? '');
    if (!HHMM.test(start) || !HHMM.test(end)) return null;
    if (open && start >= end) return null;
    days[day] = { open, start, end };
  }
  return { slotMinutes, days };
}

const safeJsonObj = (raw) => {
  if (!raw) return {};
  try {
    const val = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return val && typeof val === 'object' && !Array.isArray(val) ? val : {};
  } catch { return {}; }
};

const safeJsonArr = (raw) => {
  if (!raw) return [];
  try {
    const val = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(val) ? val : [];
  } catch { return []; }
};

const cleanStr = (val, max) => {
  if (typeof val !== 'string') return '';
  const s = val.normalize('NFC').replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
};

const normKey = (val) => String(val ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .trim();

const cleanRamq = (val) => String(val ?? '')
  .normalize('NFKC')
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, '');

const intWithin = (value, min, max) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};

const numWithin = (value, min, max) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : null;
};

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function addDaysIso(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export const CASE_ACTIONS = [
  'pharmacy-cases', 'pharmacy-case', 'pharmacy-claim', 'pharmacy-refuse-ref', 'pharmacy-state', 'pharmacy-case-delete', 'pharmacy-settings', 'pharmacy-terms',
  'pharmacy-appointment', 'pharmacy-hours', 'pharmacy-profile', 'pharmacy-case-create', 'pharmacy-case-meta',
  'pharmacy-followups', 'pharmacy-followup-create', 'pharmacy-followup-update',
  'pharmacy-case-clinical', 'pharmacy-case-patient-link', 'pharmacy-case-email-summary',
  'pharmacy-direct-link-status', 'pharmacy-send-direct-link',
  'pharmacy-case-ai', 'pharmacy-ai-queue', 'pharmacy-ai-analyze', 'pharmacy-ai-assist',
  'pharmacy-followup-create-by-case',
  ...VACCINATION_ACTIONS,
];

export function pharmacyName(id) {
  return {
    'fx-qc-founder': 'Pharmacie du Centre',
    'fx-qc-nord': 'Pharmacie du Nord',
    'fx-qc-sud': 'Pharmacie du Sud',
  }[id] ?? 'Pharmacie';
}

/** Opaque, non-identifying human code derived from the case hash: PS-ABCD-EF12. */
export function deriveCaseCode(creationHash) {
  const hash = String(creationHash ?? '');
  return 'PS-' + hash.slice(0, 4).toUpperCase() + '-' + hash.slice(4, 8).toUpperCase();
}

/**
 * Tenant-local, non-reversible patient link. The raw identity key never leaves memory; only the
 * keyed HMAC (or a salted SHA-256 fallback) is stored. Returns nulls when identity is insufficient.
 */
export async function derivePatientLink(deriveHmac, pharmacyId, form) {
  const tenant = String(pharmacyId ?? '');
  if (!tenant) return { patientKeyHash: null, patientLinkId: null };
  const ramq = cleanRamq(form?.identity?.ramq);
  let rawKey = null;
  if (ramq.length >= 12) {
    rawKey = tenant + ':ramq:' + ramq;
  } else {
    const first = normKey(form?.identity?.firstName);
    const last = normKey(form?.identity?.lastName);
    const dob = String(form?.identity?.dateOfBirth ?? '');
    if (first && last && DATE_ONLY.test(dob)) {
      rawKey = tenant + ':namedob:' + first + '|' + last + '|' + dob;
    }
  }
  if (!rawKey) return { patientKeyHash: null, patientLinkId: null };
  const patientKeyHash = deriveHmac
    ? await deriveHmac('patient-key', rawKey)
    : await sha256('patient-key:' + tenant + ':' + rawKey);
  return { patientKeyHash, patientLinkId: 'PAT-' + patientKeyHash.slice(0, 8).toUpperCase() };
}

/**
 * Legacy rows stored a separate `documentation` flag. It now belongs to the single `intervention`
 * step: merge it forward on read so old payloads never expose a step the 6-step UI does not know,
 * and so toggling intervention off cannot be resurrected by a stale documentation flag.
 */
function normalizeWorkflowSteps(raw) {
  const steps = safeJsonObj(raw);
  if (steps.documentation === true) steps.intervention = true;
  delete steps.documentation;
  return steps;
}

/**
 * The visible 6-step progress is derived, never stored as the whole truth: explicit stored flags can
 * only add completion, and patient_form is always true once a case exists.
 */
export function computeAutoWorkflowSteps({ row, clinical = {}, followUpCount = 0 }) {
  const stored = normalizeWorkflowSteps(row?.workflow_steps_json ?? row?.workflowStepsJson);
  const done = row?.status === 'done';
  return {
    patient_form: true,
    tech_confirmed: Boolean(clinical.techConfirmedAt || row?.approach === 'assisted' || stored.tech_confirmed === true || done),
    pharmacist_eval: Boolean(clinical.evalSavedAt || clinical.evaluation?.assessment || clinical.pl67?.confirmed
      || stored.pharmacist_eval === true || done),
    intervention: Boolean(clinical.interventionSavedAt || clinical.intervention?.summary || clinical.intervention?.patientSummary
      || clinical.documentationSavedAt || clinical.documentation?.finalNote
      || stored.intervention === true || stored.documentation === true || done),
    follow_up: Boolean(followUpCount > 0 || clinical.noFollowUpRequired === true || stored.follow_up === true || done),
    completed: Boolean(done || stored.completed === true),
  };
}

export async function callbackDirectory(db) {
  const terms = await currentTerms();
  const rows = await db.prepare(`
    SELECT id, address FROM consultation_pharmacies WHERE callbacks = 1 AND eligible = 1 AND terms_hash = ? ORDER BY address, id
  `).bind(terms.hash).all();
  return rows.results.map((row) => ({ ...row, name: pharmacyName(row.id) }));
}

function validateLocalOrProdOrigin(value, env) {
  if (typeof value !== 'string') return null;
  if (value === PUBLIC_ORIGIN) return value;
  if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
    if (/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value)) return value;
    if (/^https:\/\/192\.168\.\d{1,3}\.\d{1,3}:\d{1,5}$/.test(value)) return value;
  }
  return null;
}

async function readClinical(row, cryptoOps) {
  if (!row?.clinical_ciphertext || !cryptoOps?.open) return {};
  try {
    const parsed = JSON.parse(await cryptoOps.open(row.creation_hash + ':clinical', row.clinical_ciphertext));
    return isObject(parsed) ? parsed : {};
  } catch { return {}; }
}

async function readNotes(row, cryptoOps, creationHash = row?.creation_hash, rawOverride = undefined) {
  const raw = rawOverride !== undefined ? rawOverride : (row?.notes_json ?? row?.notesJson);
  if (typeof raw !== 'string' || !raw) return [];
  if (raw.startsWith('enc:v1:')) {
    if (!cryptoOps?.open || !creationHash) return [];
    try {
      return safeJsonArr(await cryptoOps.open(`${creationHash}:notes`, raw.slice(7)));
    } catch { return []; }
  }
  return safeJsonArr(raw);
}

async function sealNotes(cryptoOps, creationHash, notes) {
  const list = Array.isArray(notes) ? notes : [];
  if (!list.length) return null;
  const serialized = JSON.stringify(list);
  if (cryptoOps?.seal && creationHash) {
    return 'enc:v1:' + (await cryptoOps.seal(`${creationHash}:notes`, serialized));
  }
  return serialized;
}

const hasVitals = (clinical) => Array.isArray(clinical?.vitals) && clinical.vitals.length > 0;
const hasLabs = (clinical) => Array.isArray(clinical?.labs) && clinical.labs.length > 0;
const hasIntervention = (clinical) => Boolean(clinical?.interventionSavedAt
  || clinical?.intervention?.summary || clinical?.intervention?.patientSummary);

function workflowContext(row, clinical, followUpCount) {
  return computeAutoWorkflowSteps({
    row: { status: row?.status, approach: row?.approach, workflow_steps_json: row?.workflow_steps_json },
    clinical,
    followUpCount,
  });
}

/**
 * Keeps the stored step mirror in `consultation_handoffs` aligned with the follow-up table so a
 * patient polling /remise#case= sees `follow_up` flip in the same request that schedules it.
 */
async function persistFollowUpStep(db, pharmacyId, caseId, now) {
  if (!caseId) return;
  const row = await db.prepare(`
    SELECT workflow_steps_json FROM consultation_handoffs
    WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
  `).bind(caseId, pharmacyId, now).first();
  if (!row) return;
  const steps = normalizeWorkflowSteps(row.workflow_steps_json);
  steps.patient_form = true;
  const count = await db.prepare(`
    SELECT COUNT(*) AS n FROM consultation_followups
    WHERE pharmacy_id = ? AND case_id = ? AND status != 'cancelled'
  `).bind(pharmacyId, caseId).first();
  steps.follow_up = Number(count?.n) > 0;
  await db.prepare(`
    UPDATE consultation_handoffs SET workflow_steps_json = ?, updated_at = ?
    WHERE creation_hash = ? AND pharmacy_id = ?
  `).bind(JSON.stringify(steps), now, caseId, pharmacyId).run();
}

function dashboardBundle({
  form, clinical, caseCode, patientLinkId = null, pharmacyId = 'local', status, urgency, approach,
  workflowSteps, now, notes = [], followUps = [], createdAt = null, updatedAt = null,
}) {
  const metrics = computeDashboardMetrics({ form, clinical, now: new Date(now) });
  const aiBrief = buildZeroPiiAiBrief({ caseCode, patientLinkId, form, clinical, metrics, followUps });
  const aiBriefText = formatZeroPiiAiBriefText(aiBrief);
  const dkgJsonLd = projectDashboardCaseJsonLd({
    caseCode, patientLinkId, pharmacyId, form, status, approach, urgency, workflowSteps, clinical, metrics,
    followUps, createdAt, updatedAt,
  });
  const localCopy = buildLocalPharmacyCopy({ caseCode, form, clinical, metrics, notes, followUps });
  return { metrics, aiBrief, aiBriefText, dkgJsonLd, localCopy };
}

/**
 * Lazily backfills the opaque case code and tenant-local patient link on a row that predates S6.
 * The UPDATE is COALESCE-based so a concurrent writer's value is never overwritten.
 */
async function ensureCaseIdentity(db, row, pharmacyId, openForm, derive) {
  let form = null;
  if (row?.ciphertext && openForm) {
    try { form = await openForm(row); } catch { form = null; }
  }
  const caseCode = row?.case_code || deriveCaseCode(row?.creation_hash);
  const link = form
    ? await derivePatientLink(derive, pharmacyId, form)
    : { patientKeyHash: null, patientLinkId: null };
  try {
    await db.prepare(`
      UPDATE consultation_handoffs SET case_code = COALESCE(case_code, ?), patient_link_id = COALESCE(patient_link_id, ?),
        patient_key_hash = COALESCE(patient_key_hash, ?) WHERE creation_hash = ?
    `).bind(caseCode, link.patientLinkId, link.patientKeyHash, row.creation_hash).run();
  } catch { /* backfill is best-effort; the response still carries the derived values */ }
  return {
    caseCode: row?.case_code || caseCode,
    patientLinkId: row?.patient_link_id || link.patientLinkId,
    patientKeyHash: link.patientKeyHash,
  };
}

function sanitizeVitals(input, now) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const item of input.slice(0, 50)) {
    if (!isObject(item)) continue;
    const kind = item.kind === 'blood-pressure' || item.kind === 'glycemia' ? item.kind : null;
    const measuredOn = DATE_ONLY.test(String(item.measuredOn ?? '')) ? String(item.measuredOn) : null;
    if (!kind || !measuredOn) continue;
    out.push({
      id: cleanStr(item.id, 64) || crypto.randomUUID(),
      kind,
      measuredOn,
      sbp: kind === 'blood-pressure' ? intWithin(item.sbp, 40, 300) : null,
      dbp: kind === 'blood-pressure' ? intWithin(item.dbp, 20, 200) : null,
      pulse: kind === 'blood-pressure' ? intWithin(item.pulse, 20, 300) : null,
      glycemia: kind === 'glycemia' ? numWithin(item.glycemia, 0.1, 50) : null,
      note: cleanStr(item.note ?? '', 500) || null,
      recordedAt: Number.isSafeInteger(item.recordedAt) ? item.recordedAt : now,
    });
  }
  return out;
}

function sanitizeLabs(input, now) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const item of input.slice(0, 100)) {
    if (!isObject(item)) continue;
    const analyte = cleanStr(item.analyte, 60);
    if (!analyte) continue;
    const value = cleanStr(item.value === undefined || item.value === null ? '' : String(item.value), 40) || null;
    out.push({
      id: cleanStr(item.id, 64) || crypto.randomUUID(),
      analyte,
      value,
      unit: cleanStr(item.unit ?? '', 24) || null,
      collectedOn: DATE_ONLY.test(String(item.collectedOn ?? '')) ? String(item.collectedOn) : null,
      referenceRange: cleanStr(item.referenceRange ?? '', 80) || null,
      availability: ['available', 'not-available', 'not-checked'].includes(item.availability)
        ? item.availability : (value ? 'available' : 'not-checked'),
      source: item.source === 'dsq' ? 'dsq' : 'manual',
      recordedAt: Number.isSafeInteger(item.recordedAt) ? item.recordedAt : now,
    });
  }
  return out;
}

const triState = (value) => (value === true ? true : value === false ? false : null);
const EVAL_TEMPLATES = new Set(['soap', 'plan-de-soins', 'dap', 'condition-mineure', 'ajustement', '']);

function sanitizeTechComplements(input) {
  if (!isObject(input)) return null;
  const patch = {};
  const yesNo = (v) => (v === 'yes' || v === 'no' ? v : (v === null || v === '' ? null : undefined));
  const smokingVal = (v) => (['yes', 'no', 'former'].includes(v) ? v : (v === null || v === '' ? null : undefined));
  for (const key of ['allergies', 'intolerances']) {
    if (Object.hasOwn(input, key)) patch[key] = input[key] === null ? null : (cleanStr(input[key], 500) || null);
  }
  if (Object.hasOwn(input, 'smoking')) {
    const v = smokingVal(input.smoking);
    if (v !== undefined) patch.smoking = v;
  }
  for (const key of ['alcohol', 'otherPharmacy', 'medsChanged', 'otcNatural']) {
    if (Object.hasOwn(input, key)) {
      const v = yesNo(input[key]);
      if (v !== undefined) patch[key] = v;
    }
  }
  for (const [key, max] of [
    ['smokingAmount', 100], ['alcoholPerWeek', 100],
    ['otherPharmacyDetails', 500], ['medsChangedDetails', 500], ['otcNaturalDetails', 500],
  ]) {
    if (Object.hasOwn(input, key)) patch[key] = input[key] === null ? null : (cleanStr(input[key], max) || null);
  }
  return patch;
}

function buildWorkerCaseSearchText({ caseCode, creationHash, form, clinical, notes }) {
  const parts = [caseCode, creationHash];
  const pushVals = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const val of Object.values(obj)) {
      if (typeof val === 'string' && val.trim()) parts.push(val);
      else if (typeof val === 'number' && Number.isFinite(val)) parts.push(String(val));
    }
  };
  pushVals(form?.identity);
  pushVals(form?.answers);
  pushVals(clinical?.techComplements);
  pushVals(clinical?.evaluation);
  pushVals(clinical?.intervention);
  pushVals(clinical?.documentation);
  for (const n of Array.isArray(notes) ? notes : []) {
    if (n?.text) parts.push(n.text);
  }
  for (const l of Array.isArray(clinical?.labs) ? clinical.labs : []) {
    if (l?.analyte) parts.push(l.analyte);
    if (l?.value) parts.push(String(l.value));
  }
  for (const v of Array.isArray(clinical?.vitals) ? clinical.vitals : []) {
    if (v?.note) parts.push(v.note);
  }
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
}

function sanitizeEvaluation(input) {
  if (!isObject(input)) return null;
  const patch = {};
  if (Object.hasOwn(input, 'conditions')) patch.conditions = cleanStr(input.conditions, 2000);
  if (Object.hasOwn(input, 'meds')) patch.meds = cleanStr(input.meds, 2000);
  if (Object.hasOwn(input, 'assessment')) patch.assessment = cleanStr(input.assessment, 4000);
  if (Object.hasOwn(input, 'template')) {
    const tpl = cleanStr(input.template ?? '', 40);
    if (EVAL_TEMPLATES.has(tpl)) patch.template = tpl || null;
  }
  if (Object.hasOwn(input, 'smoker')) patch.smoker = triState(input.smoker);
  if (Object.hasOwn(input, 'treatedHta')) patch.treatedHta = triState(input.treatedHta);
  if (Object.hasOwn(input, 'frsModelAcknowledged')) patch.frsModelAcknowledged = input.frsModelAcknowledged === true;
  if (Object.hasOwn(input, 'pharmInitials')) patch.pharmInitials = cleanStr(input.pharmInitials, 16) || null;
  return patch;
}

function sanitizePl67(input) {
  if (!isObject(input)) return null;
  const patch = {};
  if (Object.hasOwn(input, 'activityCategory')) patch.activityCategory = cleanStr(input.activityCategory, 80) || null;
  if (Object.hasOwn(input, 'serviceDate')) patch.serviceDate = DATE_ONLY.test(String(input.serviceDate ?? '')) ? String(input.serviceDate) : null;
  if (Object.hasOwn(input, 'authorityBasis')) patch.authorityBasis = cleanStr(input.authorityBasis, 200) || null;
  if (Object.hasOwn(input, 'coverageBasis')) patch.coverageBasis = Array.isArray(input.coverageBasis)
    ? input.coverageBasis.slice(0, 10).map((v) => cleanStr(v, 80)).filter(Boolean) : cleanStr(input.coverageBasis, 400) || null;
  if (Object.hasOwn(input, 'activityRationale')) patch.activityRationale = cleanStr(input.activityRationale, 2000) || null;
  if (Object.hasOwn(input, 'dimensions')) patch.dimensions = isObject(input.dimensions) ? input.dimensions : null;
  if (Object.hasOwn(input, 'confirmed')) patch.confirmed = input.confirmed === true;
  return patch;
}

function sanitizeIntervention(input) {
  if (!isObject(input)) return null;
  const patch = {};
  if (Object.hasOwn(input, 'actType')) patch.actType = cleanStr(input.actType, 120) || null;
  if (Object.hasOwn(input, 'summary')) patch.summary = cleanStr(input.summary, 4000) || null;
  if (Object.hasOwn(input, 'patientSummary')) patch.patientSummary = cleanStr(input.patientSummary, 2000) || null;
  if (Object.hasOwn(input, 'aiDrafted')) patch.aiDrafted = input.aiDrafted === true;
  if (Object.hasOwn(input, 'executedAt')) {
    patch.executedAt = Number.isSafeInteger(input.executedAt) ? input.executedAt : (cleanStr(input.executedAt, 32) || null);
  }
  if (Object.hasOwn(input, 'pharmInitials')) patch.pharmInitials = cleanStr(input.pharmInitials, 16) || null;
  return patch;
}

function sanitizeDocumentation(input) {
  if (!isObject(input)) return null;
  const patch = {};
  if (Object.hasOwn(input, 'finalNote')) patch.finalNote = cleanStr(input.finalNote, 8000) || null;
  if (Object.hasOwn(input, 'aiGenerated')) patch.aiGenerated = input.aiGenerated === true;
  if (Object.hasOwn(input, 'documentedAt')) {
    patch.documentedAt = Number.isSafeInteger(input.documentedAt) ? input.documentedAt : (cleanStr(input.documentedAt, 32) || null);
  }
  return patch;
}

function sanitizeTechBiometrics(input) {
  if (!isObject(input)) return null;
  const patch = {};
  if (Object.hasOwn(input, 'weightKg')) patch.weightKg = numWithin(input.weightKg, 0.5, 500);
  if (Object.hasOwn(input, 'heightCm')) patch.heightCm = numWithin(input.heightCm, 20, 260);
  return patch;
}

// Screenshots are transient AI input only: bounded, image-only data URLs. They are never written to
// D1, notes, clinical ciphertext or logs, and the AI prompt carries them beside the scrubbed text.
const AI_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|jpg|webp);base64,/;
const AI_IMAGE_MAX_COUNT = 4;
const AI_IMAGE_MAX_CHARS = 950_000;

function sanitizeAiImages(input) {
  if (!Array.isArray(input)) return undefined;
  const images = [];
  for (const item of input) {
    if (images.length >= AI_IMAGE_MAX_COUNT) break;
    if (typeof item !== 'string' || item.length > AI_IMAGE_MAX_CHARS) continue;
    if (!AI_IMAGE_DATA_URL.test(item)) continue;
    images.push(item);
  }
  return images.length ? images : undefined;
}

async function caseDetailBundle(db, row, pharmacy, form, cryptoOps, now) {
  const clinical = await readClinical(row, cryptoOps);
  const linkedFollowUps = await db.prepare(`
    SELECT id, status, due_on, appointment_at, urgency, ciphertext
    FROM consultation_followups WHERE pharmacy_id = ? AND case_id = ? ORDER BY due_on ASC
  `).bind(pharmacy.id, row.creation_hash).all();
  const workflowSteps = workflowContext(row, clinical, linkedFollowUps.results.length);
  const caseCode = row.case_code || deriveCaseCode(row.creation_hash);
  const urgency = URGENCIES.includes(row.urgency) ? row.urgency : 'non-urgent';
  const approach = APPROACHES.includes(row.approach) ? row.approach : 'web';
  const followUps = await Promise.all(linkedFollowUps.results.map(async (item) => {
    let data = {};
    if (item.ciphertext && cryptoOps?.open) {
      try { data = JSON.parse(await cryptoOps.open(`${item.id}:followup`, item.ciphertext)); } catch { data = {}; }
    }
    return {
      id: item.id,
      dueOn: item.due_on,
      appointmentAt: item.appointment_at ?? null,
      status: FOLLOWUP_STATUSES.includes(item.status) ? item.status : 'pending',
      urgency: URGENCIES.includes(item.urgency) ? item.urgency : 'non-urgent',
      actType: typeof data?.actType === 'string' ? data.actType : null,
      note: typeof data?.note === 'string' ? data.note : null,
      rxNumber: typeof data?.rxNumber === 'string' ? data.rxNumber : null,
      occurrenceIndex: Number.isInteger(data?.occurrenceIndex) ? data.occurrenceIndex : null,
      plannedCount: Number.isInteger(data?.plannedCount) ? data.plannedCount : null,
    };
  }));
  const asIso = (value) => (typeof value === 'number' ? new Date(value).toISOString() : (typeof value === 'string' ? value : null));
  const notes = await readNotes(row, cryptoOps);
  const bundle = dashboardBundle({
    form,
    clinical,
    caseCode,
    patientLinkId: row.patient_link_id ?? null,
    pharmacyId: pharmacy.id,
    status: row.status,
    urgency,
    approach,
    workflowSteps,
    now,
    notes,
    followUps,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  });
  return { clinical, workflowSteps, notes, caseCode, urgency, approach, ...bundle, followUps, linkedFollowUpCount: linkedFollowUps.results.length };
}

async function patientHistory(db, pharmacy, patientLinkId, currentHash, now, openForm, cryptoOps) {
  if (!patientLinkId) return [];
  const rows = await db.prepare(`
    SELECT creation_hash, case_code, status, urgency, approach, created_at, updated_at, ciphertext, clinical_ciphertext
    FROM consultation_handoffs
    WHERE pharmacy_id = ? AND patient_link_id = ? AND creation_hash != ? AND case_expires_at > ?
    ORDER BY created_at DESC LIMIT 25
  `).bind(pharmacy.id, patientLinkId, currentHash, now).all();
  const out = [];
  for (const item of rows.results) {
    let itemForm = null;
    if (item.ciphertext && openForm) {
      try { itemForm = await openForm(item); } catch { itemForm = null; }
    }
    const itemClinical = await readClinical(item, cryptoOps);
    out.push({
      id: item.creation_hash,
      caseCode: item.case_code || deriveCaseCode(item.creation_hash),
      status: item.status,
      urgency: URGENCIES.includes(item.urgency) ? item.urgency : 'non-urgent',
      approach: APPROACHES.includes(item.approach) ? item.approach : 'web',
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      reason: cleanStr(itemForm?.answers?.reason ?? '', 120) || null,
      interventionAct: cleanStr(itemClinical?.intervention?.actType ?? '', 80) || null,
      hasInterventionSummary: Boolean(itemClinical?.intervention?.patientSummary),
    });
  }
  return out;
}

export async function pharmacyCaseAction(action, env, request, body, now, caseExpiresAt, openForm, readAddenda,
  cryptoOps = null, derive = null) {
  const db = env.CONSULTATION_DB;
  const pharmacy = await pharmacySession(request, db, now);
  if (!pharmacy) return refuse(401, 'pharmacy-signin-required');
  const terms = await currentTerms();
  const settings = await db.prepare('SELECT callbacks, terms_hash, opening_hours_json FROM consultation_pharmacies WHERE id = ?')
    .bind(pharmacy.id).first();
  if (VACCINATION_ACTIONS.includes(action)) {
    return handleVaccinationAction(action, db, pharmacy, body, cryptoOps);
  }
  if (action === 'pharmacy-terms') return json(200, { ok: true, version: terms.version, hash: terms.hash,
    accepted: settings.terms_hash === terms.hash, callbacks: settings.callbacks === 1, address: pharmacy.address });
  if (action === 'pharmacy-direct-link-status') {
    const simulatedFallback = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
    const emailMode = emailConfigured(env) ? 'live' : (simulatedFallback ? 'simulated' : 'unavailable');
    const smsMode = smsConfigured(env) ? 'live' : (simulatedFallback ? 'simulated' : 'unavailable');
    return json(200, {
      ok: true,
      shortPath: '/p/' + encodeURIComponent(pharmacy.id),
      email: { ready: emailMode !== 'unavailable', mode: emailMode, provider: 'resend' },
      sms: { ready: smsMode !== 'unavailable', mode: smsMode, provider: 'telnyx' },
    });
  }
  if (action === 'pharmacy-hours') {
    if (body === null) {
      return json(200, { ok: true, openingHours: parseOpeningHours(settings?.opening_hours_json) });
    }
    const valid = validateOpeningHours(body?.openingHours ?? body?.hours ?? body);
    if (!valid) return refuse(400, 'request-invalid');
    await db.prepare('UPDATE consultation_pharmacies SET opening_hours_json = ? WHERE id = ?')
      .bind(JSON.stringify(valid), pharmacy.id).run();
    return json(200, { ok: true, openingHours: valid });
  }
  if (action === 'pharmacy-profile') {
    if (body === null) {
      return json(200, { ok: true, pharmacy: publicPharmacyProfile(pharmacy) });
    }
    const name = cleanStr(body?.name, 160);
    const street = cleanStr(body?.street, 200);
    const city = cleanStr(body?.city, 120);
    const province = cleanStr(body?.province || 'QC', 2).toUpperCase();
    const compactPostal = cleanStr(body?.postalCode, 12).toUpperCase().replace(/\s+/g, '');
    const postalCode = /^[GHJ]\d[A-Z]\d[A-Z]\d$/.test(compactPostal)
      ? `${compactPostal.slice(0, 3)} ${compactPostal.slice(3)}`
      : '';
    const phone = normalizePhone(body?.phone ?? '');
    const fax = cleanStr(body?.fax, 40) || null;
    const rawEmail = cleanStr(body?.email, 254).toLowerCase();
    if (rawEmail && !EMAIL_BASIC.test(rawEmail)) return refuse(400, 'request-invalid');
    const email = rawEmail || null;
    const applicantName = cleanStr(body?.applicantName, 160) || null;
    if (!name || !street || !city || province !== 'QC' || !postalCode || !phone) {
      return refuse(400, 'request-invalid');
    }
    const phoneTaken = await db.prepare('SELECT id FROM consultation_pharmacies WHERE phone = ? AND id <> ?')
      .bind(phone, pharmacy.id).first();
    if (phoneTaken) return refuse(409, 'phone-in-use');
    if (email) {
      const emailTaken = await db.prepare('SELECT id FROM consultation_pharmacies WHERE lower(email) = lower(?) AND id <> ?')
        .bind(email, pharmacy.id).first();
      if (emailTaken) return refuse(409, 'email-in-use');
    }
    const address = `${street}, ${city}, ${province} ${postalCode}`;
    try {
      await db.prepare(`
        UPDATE consultation_pharmacies
        SET name = ?, street = ?, city = ?, province = ?, postal_code = ?, address = ?,
          phone = ?, fax = ?, email = ?, applicant_name = ?,
          phone_control = CASE WHEN phone = ? THEN phone_control ELSE 'unverified' END
        WHERE id = ?
      `).bind(name, street, city, province, postalCode, address, phone, fax, email, applicantName, phone, pharmacy.id).run();
    } catch (error) {
      const msg = String(error?.message ?? '');
      if (/unique/i.test(msg)) {
        return refuse(409, /email/i.test(msg) ? 'email-in-use' : 'phone-in-use');
      }
      throw error;
    }
    const updated = await db.prepare(`
      SELECT id, phone, address, name, street, city, province, postal_code, email, fax, applicant_name,
        verification_status, phone_control
      FROM consultation_pharmacies WHERE id = ?
    `).bind(pharmacy.id).first();
    return json(200, { ok: true, pharmacy: publicPharmacyProfile(updated) });
  }
  if (action === 'pharmacy-settings') {
    if (typeof body?.callbacks !== 'boolean' || (body.accept !== undefined && body.accept !== terms.hash)) {
      return refuse(400, 'request-invalid');
    }
    const accepted = body.accept === terms.hash ? terms.hash : settings.terms_hash;
    if (body.callbacks && accepted !== terms.hash) return refuse(409, 'terms-required');
    await db.prepare('UPDATE consultation_pharmacies SET callbacks = ?, terms_hash = ? WHERE id = ?')
      .bind(Number(body.callbacks), accepted, pharmacy.id).run();
    return json(200, { ok: true });
  }
  if (action === 'pharmacy-claim') {
    if (typeof body?.ref !== 'string' || !TOKEN.test(body.ref) || body.confirm !== true) return refuse(400, 'request-invalid');
    if (settings.terms_hash !== terms.hash) return refuse(409, 'terms-required');
    if (liveVerificationRequired(env, pharmacy)) return refuse(403, 'verification-required');
    const refHash = await sha256(body.ref);
    // A lost response must be retryable by the pharmacy that already owns this active code, before the
    // failure limiter can ever turn a legitimate idempotent retry into a 429.
    const owned = await db.prepare(`
      SELECT creation_hash, case_code, patient_link_id FROM consultation_handoffs
      WHERE ref_hash = ? AND pharmacy_id = ? AND claimed_ref_hash = ref_hash AND case_expires_at > ?
        AND ciphertext IS NOT NULL AND revoked = 0
    `).bind(refHash, pharmacy.id, now).first();
    if (owned) return json(200, { ok: true, id: owned.creation_hash });
    const attempts = await db.prepare(`
      SELECT count(*) AS n FROM consultation_claim_attempts WHERE pharmacy_id = ? AND attempted_at > ?
    `).bind(pharmacy.id, now - CLAIM_WINDOW_MS).first();
    if (attempts.n >= CLAIM_LIMIT) return refuse(429, 'rate-limited');
    const liveSharedRef = `
      ref_hash = ? AND revoked = 0 AND expires_at > ? AND shared_at IS NOT NULL AND ciphertext IS NOT NULL
      AND EXISTS (SELECT 1 FROM consultation_pharmacies WHERE id = ? AND eligible = 1 AND terms_hash = ?)
    `;
    const refAccess = [refHash, now, pharmacy.id, terms.hash];
    const changed = await db.prepare(`
      UPDATE consultation_handoffs SET pharmacy_id = ?, status = 'received', updated_at = ?, case_expires_at = ?,
        claimed_ref_hash = ref_hash
      WHERE ${liveSharedRef} AND pharmacy_id IS NULL AND draft_expires_at > ?
      RETURNING creation_hash, ciphertext, case_code
    `).bind(pharmacy.id, now, caseExpiresAt, ...refAccess, now).first();
    if (changed) {
      await ensureCaseIdentity(db, changed, pharmacy.id, openForm, derive);
      return json(200, { ok: true, id: changed.creation_hash });
    }
    // A concurrent claim can win between the UPDATE and this point. If it was the same pharmacy,
    // this is a legitimate idempotent retry: return success and do not count a failure.
    const ownedAfter = await db.prepare(`
      SELECT creation_hash, case_code, patient_link_id FROM consultation_handoffs
      WHERE ref_hash = ? AND pharmacy_id = ? AND claimed_ref_hash = ref_hash AND case_expires_at > ?
        AND ciphertext IS NOT NULL AND revoked = 0
    `).bind(refHash, pharmacy.id, now).first();
    if (ownedAfter) return json(200, { ok: true, id: ownedAfter.creation_hash });
    // Check and insert the failure in one statement so concurrent misses cannot both pass a stale
    // count and exceed the limit.
    const recorded = await db.prepare(`
      INSERT INTO consultation_claim_attempts (pharmacy_id, attempted_at)
      SELECT ?, ? WHERE (
        SELECT count(*) FROM consultation_claim_attempts WHERE pharmacy_id = ? AND attempted_at > ?
      ) < ?
    `).bind(pharmacy.id, now, pharmacy.id, now - CLAIM_WINDOW_MS, CLAIM_LIMIT).run();
    if (!recorded.meta.changes) return refuse(429, 'rate-limited');
    return refuse(409, 'request-closed');
  }
  if (action === 'pharmacy-refuse-ref') {
    // An explicit pharmacist refusal is not a silent drop: the case is claimed into the refusing
    // pharmacy, marked `refused`, and the patient sees that state plus this pharmacy's coordinates.
    if (typeof body?.ref !== 'string' || !TOKEN.test(body.ref)) return refuse(400, 'request-invalid');
    if (body.confirm !== undefined && body.confirm !== true) return refuse(400, 'request-invalid');
    if (settings.terms_hash !== terms.hash) return refuse(409, 'terms-required');
    if (liveVerificationRequired(env, pharmacy)) return refuse(403, 'verification-required');
    const refHash = await sha256(body.ref);
    const owned = await db.prepare(`
      SELECT creation_hash FROM consultation_handoffs
      WHERE ref_hash = ? AND pharmacy_id = ? AND claimed_ref_hash = ref_hash AND status = 'refused'
        AND case_expires_at > ? AND ciphertext IS NOT NULL AND revoked = 0
    `).bind(refHash, pharmacy.id, now).first();
    if (owned) return json(200, { ok: true, id: owned.creation_hash, status: 'refused' });
    const attempts = await db.prepare(`
      SELECT count(*) AS n FROM consultation_claim_attempts WHERE pharmacy_id = ? AND attempted_at > ?
    `).bind(pharmacy.id, now - CLAIM_WINDOW_MS).first();
    if (Number(attempts?.n ?? 0) >= CLAIM_LIMIT) return refuse(429, 'rate-limited');
    const liveSharedRef = `
      ref_hash = ? AND revoked = 0 AND expires_at > ? AND shared_at IS NOT NULL AND ciphertext IS NOT NULL
      AND EXISTS (SELECT 1 FROM consultation_pharmacies WHERE id = ? AND eligible = 1 AND terms_hash = ?)
    `;
    const changed = await db.prepare(`
      UPDATE consultation_handoffs SET pharmacy_id = ?, status = 'refused', updated_at = ?,
        case_expires_at = ?, claimed_ref_hash = ref_hash, appointment_at = NULL
      WHERE ${liveSharedRef} AND pharmacy_id IS NULL AND draft_expires_at > ?
      RETURNING creation_hash, ciphertext, case_code
    `).bind(pharmacy.id, now, caseExpiresAt, refHash, now, pharmacy.id, terms.hash, now).first();
    if (changed) {
      await ensureCaseIdentity(db, changed, pharmacy.id, openForm, derive);
      return json(200, { ok: true, id: changed.creation_hash, status: 'refused' });
    }
    const ownedAfter = await db.prepare(`
      SELECT creation_hash FROM consultation_handoffs
      WHERE ref_hash = ? AND pharmacy_id = ? AND claimed_ref_hash = ref_hash AND status = 'refused'
        AND case_expires_at > ? AND ciphertext IS NOT NULL AND revoked = 0
    `).bind(refHash, pharmacy.id, now).first();
    if (ownedAfter) return json(200, { ok: true, id: ownedAfter.creation_hash, status: 'refused' });
    const recorded = await db.prepare(`
      INSERT INTO consultation_claim_attempts (pharmacy_id, attempted_at)
      SELECT ?, ? WHERE (
        SELECT count(*) FROM consultation_claim_attempts WHERE pharmacy_id = ? AND attempted_at > ?
      ) < ?
    `).bind(pharmacy.id, now, pharmacy.id, now - CLAIM_WINDOW_MS, CLAIM_LIMIT).run();
    if (!recorded.meta.changes) return refuse(429, 'rate-limited');
    return refuse(409, 'request-closed');
  }
  if (action === 'pharmacy-cases') {
    const rows = await db.prepare(`
      SELECT creation_hash, status, created_at AS createdAt, updated_at AS updatedAt, callback_requested AS callback,
        appointment_at AS appointmentAt, approach, urgency, workflow_steps_json AS workflowStepsJson,
        notes_json AS notesJson, ciphertext, case_code AS caseCode, patient_link_id AS patientLinkId,
        clinical_ciphertext AS clinicalCiphertext
      FROM consultation_handoffs WHERE pharmacy_id = ? AND case_expires_at > ?
      ORDER BY updated_at DESC, creation_hash LIMIT 100
    `).bind(pharmacy.id, now).all();
    const counts = await db.prepare(`
      SELECT case_id AS caseId, count(*) AS n FROM consultation_followups
      WHERE pharmacy_id = ? AND case_id IS NOT NULL AND status != 'cancelled' GROUP BY case_id
    `).bind(pharmacy.id).all();
    const followCounts = new Map(counts.results.map((row) => [row.caseId, Number(row.n)]));
    const cases = await Promise.all(rows.results.map(async (row) => {
      let patientName = null;
      let phone = null;
      let reason = null;
      let category = null;
      let form = null;
      if (row.ciphertext && openForm) {
        try {
          form = await openForm(row);
          const idLayer = form?.identity ?? {};
          const ramqRaw = cleanStr(idLayer.ramq ?? '', 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
          const ramqFormatted = ramqRaw ? ramqRaw.replace(/(.{4})(?=.)/g, '$1 ').trim() : '';
          patientName = cleanStr(idLayer.fullName || `${idLayer.firstName ?? ''} ${idLayer.lastName ?? ''}`, 80) || ramqFormatted || null;
          phone = cleanStr(idLayer.phone ?? '', 40) || null;
          reason = cleanStr(form?.answers?.reason ?? '', 120) || null;
          category = cleanStr(form?.answers?.category ?? form?.intent ?? '', 40) || null;
        } catch { /* unreadable row keeps summary null */ }
      }
      const clinical = await readClinical(row, cryptoOps);
      const notes = await readNotes(row, cryptoOps);
      const workflowSteps = workflowContext(row, clinical, followCounts.get(row.creation_hash) ?? 0);
      const caseCode = row.caseCode || deriveCaseCode(row.creation_hash);
      return {
        id: row.creation_hash,
        caseCode,
        patientLinkId: row.patientLinkId ?? null,
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        callback: row.callback,
        appointmentAt: row.appointmentAt,
        approach: APPROACHES.includes(row.approach) ? row.approach : 'web',
        urgency: URGENCIES.includes(row.urgency) ? row.urgency : 'non-urgent',
        intent: form?.intent ?? null,
        category,
        workflowSteps,
        hasVitals: hasVitals(clinical),
        hasLabs: hasLabs(clinical),
        hasIntervention: hasIntervention(clinical),
        notesCount: notes.length,
        patientName,
        phone,
        reason,
        searchText: buildWorkerCaseSearchText({ caseCode, creationHash: row.creation_hash, form, clinical, notes }),
      };
    }));
    return json(200, { ok: true, cases });
  }
  if (action === 'pharmacy-case-create') {
    if (!cryptoOps?.seal) return refuse(500, 'unavailable');
    const rawFromFuId = typeof body?.fromFollowUpId === 'string' && FOLLOWUP_ID.test(body.fromFollowUpId) ? body.fromFollowUpId : null;
    if (body?.fromFollowUpId !== undefined && body?.fromFollowUpId !== null && body?.fromFollowUpId !== '' && !rawFromFuId) {
      return refuse(400, 'request-invalid');
    }
    let sourceFuRow = null;
    let sourceFuData = {};
    if (rawFromFuId) {
      sourceFuRow = await db.prepare('SELECT id, due_on, appointment_at, urgency, ciphertext FROM consultation_followups WHERE id = ? AND pharmacy_id = ?')
        .bind(rawFromFuId, pharmacy.id).first();
      if (!sourceFuRow) return refuse(404, 'request-unavailable');
      if (sourceFuRow.ciphertext && cryptoOps?.open) {
        try { sourceFuData = JSON.parse(await cryptoOps.open(`${sourceFuRow.id}:followup`, sourceFuRow.ciphertext)); } catch { sourceFuData = {}; }
      }
    }
    const firstName = cleanStr(body?.firstName ?? sourceFuData.patientFirstName, 60);
    const lastName = cleanStr(body?.lastName ?? sourceFuData.patientLastName, 60);
    const phone = cleanStr(body?.phone ?? sourceFuData.patientPhone, 40);
    const ramq = cleanRamq(body?.ramq ?? sourceFuData.patientRamq).slice(0, 12);
    const fuRxNumber = cleanStr(body?.rxNumber ?? sourceFuData.rxNumber, 64);
    const fuRxRef = cleanStr(body?.rxRef ?? sourceFuData.rxRef, 64);
    const hasNamePhone = Boolean(firstName && lastName && phone);
    const hasRamqPhone = Boolean(ramq.length >= 12 && phone);
    const hasFollowUpAnchor = Boolean(sourceFuRow && (ramq.length >= 4 || fuRxNumber || fuRxRef || (firstName && lastName) || phone));
    if (!hasNamePhone && !hasRamqPhone && !hasFollowUpAnchor) return refuse(400, 'request-invalid');
    const approach = body?.approach === undefined ? (sourceFuRow ? 'phone' : 'counter') : String(body.approach);
    const urgency = body?.urgency === undefined ? (sourceFuRow && URGENCIES.includes(sourceFuRow.urgency) ? sourceFuRow.urgency : 'non-urgent') : String(body.urgency);
    if (!APPROACHES.includes(approach) || !URGENCIES.includes(urgency)) return refuse(400, 'request-invalid');
    const appointmentAt = body?.appointmentAt === undefined || body?.appointmentAt === null ? (sourceFuRow?.appointment_at ?? null) : Number(body.appointmentAt);
    if (appointmentAt !== null && (!Number.isSafeInteger(appointmentAt) || appointmentAt < now - 366 * 86_400_000 || appointmentAt > now + 2 * 366 * 86_400_000)) {
      return refuse(400, 'request-invalid');
    }
    const cleanEmail = cleanStr(body?.email, 254).toLowerCase();
    const compactPostal = cleanStr(body?.postalCode, 12).toUpperCase().replace(/\s+/g, '');
    const postalCode = /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(compactPostal)
      ? `${compactPostal.slice(0, 3)} ${compactPostal.slice(3)}`
      : cleanStr(body?.postalCode, 12);
    const weightVal = Number(body?.weightKg);
    const heightVal = Number(body?.heightCm);
    const pregnant = ['yes', 'no', 'not-applicable', 'undisclosed'].includes(String(body?.pregnant ?? ''))
      ? String(body.pregnant) : '';
    const breastfeeding = ['yes', 'no', 'not-applicable', 'undisclosed'].includes(String(body?.breastfeeding ?? ''))
      ? String(body.breastfeeding) : '';
    const dueDate = pregnant === 'yes' && isValidCalendarDate(body?.dueDate)
      ? String(body.dueDate).trim() : '';
    const allergies = cleanStr(body?.allergies, 1000);
    const intolerances = cleanStr(body?.intolerances, 1000);
    const address = cleanStr(body?.address, 300);
    const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
    const identity = {
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(fullName ? { fullName } : {}),
      ...(phone ? { phone } : {}),
      ...(cleanEmail && EMAIL_BASIC.test(cleanEmail) ? { email: cleanEmail } : {}),
      ...(ramq ? { ramq } : {}),
      ...(cleanStr(body?.sex, 20) ? { sex: cleanStr(body.sex, 20) } : {}),
      ...(isValidCalendarDate(body?.dateOfBirth) ? { dateOfBirth: String(body.dateOfBirth).trim() } : {}),
      ...(address ? { address } : {}),
      ...(postalCode ? { postalCode } : {}),
      ...(Number.isFinite(weightVal) && weightVal > 0 && weightVal <= 400 ? { weightKg: Math.round(weightVal * 10) / 10 } : {}),
      ...(Number.isFinite(heightVal) && heightVal > 0 && heightVal <= 300 ? { heightCm: Math.round(heightVal * 10) / 10 } : {}),
      ...(allergies ? { allergies } : {}),
      ...(intolerances ? { intolerances } : {}),
      ...(pregnant ? { pregnant } : {}),
      ...(dueDate ? { dueDate } : {}),
      ...(breastfeeding ? { breastfeeding } : {}),
    };
    const rawAnswers = body?.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : {};
    const answers = {};
    for (const [key, allowed] of Object.entries(ASSISTED_ANSWER_ENUMS)) {
      if (typeof rawAnswers[key] === 'string' && allowed.includes(rawAnswers[key])) answers[key] = rawAnswers[key];
    }
    for (const [key, max] of Object.entries(ASSISTED_ANSWER_TEXT)) {
      const cleaned = cleanStr(rawAnswers[key], max);
      if (cleaned) answers[key] = cleaned;
    }
    if (rawAnswers.intensity !== undefined && rawAnswers.intensity !== null && rawAnswers.intensity !== '') {
      const intensity = Number(rawAnswers.intensity);
      if (Number.isInteger(intensity) && intensity >= 0 && intensity <= 10) answers.intensity = intensity;
    }
    const fallbackFuReason = sourceFuRow
      ? (cleanStr(sourceFuData.note, 1000) || (fuRxNumber ? `Suivi clinique — Rx ${fuRxNumber}` : 'Suivi clinique'))
      : '';
    const reasonText = cleanStr(body?.reason ?? rawAnswers?.reason, 1000) || fallbackFuReason;
    if (reasonText) answers.reason = reasonText;
    if (sourceFuRow && fuRxNumber && !answers.product) answers.product = `Rx ${fuRxNumber}`;
    if (sourceFuRow && fuRxRef && !answers.other) answers.other = `Rx Réf. ${fuRxRef}`;
    if (Array.isArray(rawAnswers.dynamicQa) && rawAnswers.dynamicQa.length) {
      const cleanQa = rawAnswers.dynamicQa
        .slice(0, 25)
        .map((item) => ({
          id: cleanStr(item?.id ?? '', 64) || undefined,
          question: cleanStr(item?.question ?? '', 300),
          answer: cleanStr(String(item?.answer ?? ''), 500),
          isRedFlag: Boolean(item?.isRedFlag),
        }))
        .filter((item) => item.question && item.answer);
      if (cleanQa.length) answers.dynamicQa = cleanQa;
    }
    if (!answers.product) delete answers.productRecommendedBy;
    if (answers.smoking !== 'yes') delete answers.smokingAmount;
    if (answers.alcohol !== 'yes') delete answers.alcoholPerWeek;
    if (answers.otherPharmacy !== 'yes') delete answers.otherPharmacyDetails;
    if (answers.medsChanged !== 'yes') delete answers.medsChangedDetails;
    if (answers.otcNatural !== 'yes') delete answers.otcNaturalDetails;
    const intent = ASSISTED_INTENTS.includes(String(body?.intent ?? '')) ? String(body.intent) : 'consultation';
    const rawCat = String(rawAnswers?.category ?? '').trim().toLowerCase();
    if (ASSISTED_CATEGORIES.has(rawCat)) answers.category = rawCat;
    else if (ASSISTED_CATEGORIES.has(intent)) answers.category = intent;
    const caseLocale = ASSISTED_LOCALES.has(body?.locale) ? body.locale : 'fr';
    const form = { version: 1, locale: caseLocale, intent, identity, answers };
    const serialized = JSON.stringify(form);
    const creationHash = hex(crypto.getRandomValues(new Uint8Array(32)));
    const refHash = await sha256('direct:' + creationHash);
    const ownerHash = await sha256('pharmacy:' + pharmacy.id + ':' + creationHash);
    const payloadMac = await sha256(creationHash + ':' + serialized);
    const ciphertext = await cryptoOps.seal(creationHash, serialized);
    const caseCode = deriveCaseCode(creationHash);
    const { patientKeyHash, patientLinkId } = await derivePatientLink(derive, pharmacy.id, form);
    const initialNote = cleanStr(body?.note ?? sourceFuData?.interventionNote ?? sourceFuData?.note, 2000);
    const notesJson = initialNote ? await sealNotes(cryptoOps, creationHash, [{ text: initialNote, at: now }]) : null;
    const workflowStepsJson = approach === 'assisted' ? JSON.stringify({ patient_form: true, tech_confirmed: true }) : null;
    const status = STATES.includes(body?.status) ? body.status : (appointmentAt ? 'callback' : 'received');
    await db.prepare(`
      INSERT INTO consultation_handoffs (
        ref_hash, creation_hash, owner_hash, payload_mac, ciphertext,
        expires_at, updated_at, revoked, pharmacy_id, status, callback_requested,
        created_at, shared_at, draft_expires_at, case_expires_at, appointment_at,
        approach, urgency, workflow_steps_json, notes_json,
        case_code, patient_link_id, patient_key_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      refHash, creationHash, ownerHash, payloadMac, ciphertext,
      caseExpiresAt, now, pharmacy.id, status, appointmentAt ? 1 : 0,
      now, now, caseExpiresAt, caseExpiresAt, appointmentAt,
      approach, urgency, workflowStepsJson, notesJson,
      caseCode, patientLinkId, patientKeyHash,
    ).run();
    if (sourceFuRow) {
      await db.prepare('UPDATE consultation_followups SET case_id = ?, updated_at = ? WHERE id = ? AND pharmacy_id = ?')
        .bind(creationHash, now, sourceFuRow.id, pharmacy.id).run();
      await persistFollowUpStep(db, pharmacy.id, creationHash, now);
    }
    return json(201, { ok: true, id: creationHash, caseCode, patientLinkId });
  }
  if (action === 'pharmacy-followups') {
    if (!cryptoOps?.open) return refuse(500, 'unavailable');
    const rows = await db.prepare(`
      SELECT id, pharmacy_id, case_id, status, due_on, appointment_at, urgency, ciphertext, created_at, updated_at
      FROM consultation_followups WHERE pharmacy_id = ?
      ORDER BY due_on ASC, created_at ASC LIMIT 200
    `).bind(pharmacy.id).all();
    const followUps = await Promise.all(rows.results.map(async (row) => {
      let data = {};
      try { data = JSON.parse(await cryptoOps.open(`${row.id}:followup`, row.ciphertext)); } catch { data = {}; }
      return {
        id: row.id,
        caseId: row.case_id ?? null,
        status: FOLLOWUP_STATUSES.includes(row.status) ? row.status : 'pending',
        dueOn: row.due_on,
        appointmentAt: row.appointment_at ?? null,
        urgency: URGENCIES.includes(row.urgency) ? row.urgency : 'non-urgent',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...data,
      };
    }));
    return json(200, { ok: true, followUps });
  }
  if (action === 'pharmacy-ai-queue') {
    if (body !== null && body !== undefined) return refuse(400, 'request-invalid');
    const rows = await db.prepare(`
      SELECT creation_hash, case_code AS caseCode, patient_link_id AS patientLinkId, status, urgency, approach,
        appointment_at AS appointmentAt, workflow_steps_json AS workflowStepsJson, clinical_ciphertext AS clinicalCiphertext,
        ciphertext, created_at AS createdAt, updated_at AS updatedAt
      FROM consultation_handoffs WHERE pharmacy_id = ? AND case_expires_at > ?
      ORDER BY updated_at DESC, creation_hash LIMIT 100
    `).bind(pharmacy.id, now).all();
    const counts = await db.prepare(`
      SELECT case_id AS caseId, count(*) AS n FROM consultation_followups
      WHERE pharmacy_id = ? AND case_id IS NOT NULL AND status != 'cancelled' GROUP BY case_id
    `).bind(pharmacy.id).all();
    const followCounts = new Map(counts.results.map((row) => [row.caseId, Number(row.n)]));
    const cases = [];
    for (const row of rows.results) {
      const clinical = await readClinical(row, cryptoOps);
      const workflowSteps = workflowContext(row, clinical, followCounts.get(row.creation_hash) ?? 0);
      let intent = null;
      let category = null;
      if (row.ciphertext && openForm) {
        try {
          const opened = await openForm(row);
          intent = opened?.intent ?? null;
          category = cleanStr(opened?.answers?.category ?? opened?.intent ?? '', 40) || null;
        } catch { intent = null; category = null; }
      }
      cases.push({
        id: row.creation_hash,
        caseCode: row.caseCode || deriveCaseCode(row.creation_hash),
        patientLinkId: row.patientLinkId ?? null,
        status: row.status,
        urgency: URGENCIES.includes(row.urgency) ? row.urgency : 'non-urgent',
        approach: APPROACHES.includes(row.approach) ? row.approach : 'web',
        intent,
        category,
        appointmentAt: row.appointmentAt ?? null,
        workflowSteps,
        pl67Confirmed: clinical?.pl67?.confirmed === true,
        pl67Activity: clinical?.pl67?.activityCategory ?? null,
        hasVitals: hasVitals(clinical),
        hasLabs: hasLabs(clinical),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    const followRows = await db.prepare(`
      SELECT id, case_id AS caseId, status, due_on AS dueOn, appointment_at AS appointmentAt, urgency,
        created_at AS createdAt, updated_at AS updatedAt
      FROM consultation_followups WHERE pharmacy_id = ? AND status != 'cancelled'
      ORDER BY due_on ASC, created_at ASC LIMIT 200
    `).bind(pharmacy.id).all();
    const byCaseId = new Map(cases.map((item) => [item.id, item]));
    const followUps = followRows.results.map((row) => {
      const parent = row.caseId ? byCaseId.get(row.caseId) : null;
      return {
        id: row.id,
        caseCode: parent?.caseCode ?? null,
        patientLinkId: parent?.patientLinkId ?? null,
        status: FOLLOWUP_STATUSES.includes(row.status) ? row.status : 'pending',
        urgency: URGENCIES.includes(row.urgency) ? row.urgency : 'non-urgent',
        dueOn: row.dueOn,
        appointmentAt: row.appointmentAt ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
    const missedPl67Candidates = cases
      .filter((item) => (item.status === 'done' || item.workflowSteps.intervention === true) && !item.pl67Confirmed)
      .map((item) => ({
        id: item.id,
        caseCode: item.caseCode,
        patientLinkId: item.patientLinkId,
        status: item.status,
        urgency: item.urgency,
        pl67Confirmed: item.pl67Confirmed,
        pl67Activity: item.pl67Activity,
        workflowSteps: item.workflowSteps,
      }));
    return json(200, { ok: true, zeroPii: true, cases, followUps, missedPl67Candidates });
  }
  if (action === 'pharmacy-case-ai') {
    if (!isObject(body)) return refuse(400, 'request-invalid');
    const byCode = typeof body.caseCode === 'string' && CASE_CODE.test(body.caseCode) ? body.caseCode : null;
    const byId = typeof body.id === 'string' && TOKEN.test(body.id) ? body.id : null;
    if ((!byCode && !byId) || (byCode && byId)) return refuse(400, 'request-invalid');
    const row = await db.prepare(`
      SELECT creation_hash, case_code, patient_link_id, status, urgency, approach, workflow_steps_json,
        clinical_ciphertext, ciphertext, created_at, updated_at
      FROM consultation_handoffs
      WHERE pharmacy_id = ? AND ${byCode ? 'case_code' : 'creation_hash'} = ? AND case_expires_at > ?
    `).bind(pharmacy.id, byCode ?? byId, now).first();
    if (!row) return refuse(404, 'request-unavailable');
    let form = null;
    if (row.ciphertext && openForm) {
      try { form = await openForm(row); } catch { form = null; }
    }
    const detail = await caseDetailBundle(db, row, pharmacy, form, cryptoOps, now);
    let linkedCaseCodes = [];
    if (row.patient_link_id) {
      const linked = await db.prepare(`
        SELECT creation_hash, case_code FROM consultation_handoffs
        WHERE pharmacy_id = ? AND patient_link_id = ? AND creation_hash != ? AND case_expires_at > ?
        ORDER BY created_at DESC LIMIT 25
      `).bind(pharmacy.id, row.patient_link_id, row.creation_hash, now).all();
      linkedCaseCodes = linked.results.map((item) => item.case_code || deriveCaseCode(item.creation_hash));
    }
    return json(200, {
      ok: true,
      zeroPii: true,
      caseCode: detail.caseCode,
      patientLinkId: row.patient_link_id ?? null,
      status: row.status,
      approach: detail.approach,
      urgency: detail.urgency,
      workflowSteps: detail.workflowSteps,
      metrics: detail.metrics,
      aiBrief: detail.aiBrief,
      aiBriefText: detail.aiBriefText,
      dkgJsonLd: detail.dkgJsonLd,
      linkedCaseCodes,
    });
  }
  if (action === 'pharmacy-ai-analyze') {
    const images = sanitizeAiImages(body?.images);
    let payload = null;
    if (typeof body?.id === 'string' && TOKEN.test(body.id)) {
      const existing = await db.prepare(`
        SELECT creation_hash, pharmacy_id, ciphertext, clinical_ciphertext
        FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
      `).bind(body.id, pharmacy.id, now).first();
      if (!existing) return refuse(404, 'request-unavailable');
      let form = {};
      if (existing.ciphertext && openForm) {
        try { form = await openForm(existing); } catch { form = {}; }
      }
      let clinical = {};
      if (existing.clinical_ciphertext && cryptoOps?.open) {
        try { clinical = safeJsonObj(await cryptoOps.open(existing.creation_hash + ':clinical', existing.clinical_ciphertext)); } catch { clinical = {}; }
      }
      payload = {
        form,
        clinical,
        ...(body?.locale ? { locale: body.locale } : {}),
        ...(body?.patientLocale ? { patientLocale: body.patientLocale } : {}),
        ...(body?.sourceLocale ? { sourceLocale: body.sourceLocale } : {}),
        ...(typeof body?.motif === 'string' && body.motif.trim() ? { motif: body.motif } : {}),
        ...(Array.isArray(body?.dynamicQa) ? { dynamicQa: body.dynamicQa } : {}),
        ...(typeof body?.allergies === 'string' && body.allergies.trim() ? { allergies: body.allergies } : {}),
        ...(typeof body?.intolerances === 'string' && body.intolerances.trim() ? { intolerances: body.intolerances } : {}),
        pharmacistClarification: body?.pharmacistClarification ?? clinical?.pharmacistClarification ?? '',
        template: body?.template ?? clinical?.evaluation?.template ?? 'soap',
        metrics: body?.metrics,
        ...(body?.previousAnalysis !== undefined ? { previousAnalysis: body.previousAnalysis } : {}),
        ...(body?.existingSoapNote !== undefined ? { existingSoapNote: body.existingSoapNote } : {}),
        ...(body?.existingPatientSummary !== undefined ? { existingPatientSummary: body.existingPatientSummary } : {}),
        ...(body?.cachedDkgContext !== undefined ? { cachedDkgContext: body.cachedDkgContext } : {}),
        ...(body?.imagesDeidentifiedConfirmed === true ? { imagesDeidentifiedConfirmed: true } : {}),
        ...(images ? { images } : {}),
      };
    } else if (body?.clinical && typeof body.clinical === 'object') {
      payload = {
        ...body.clinical,
        ...(body?.patientLocale ? { patientLocale: body.patientLocale } : {}),
        ...(body?.sourceLocale ? { sourceLocale: body.sourceLocale } : {}),
        pharmacistClarification: body?.pharmacistClarification ?? body.clinical?.pharmacistClarification ?? '',
        template: body?.template ?? body.clinical?.template ?? 'soap',
        metrics: body?.metrics ?? body.clinical?.metrics,
        ...(body?.previousAnalysis !== undefined ? { previousAnalysis: body.previousAnalysis } : {}),
        ...(body?.existingSoapNote !== undefined ? { existingSoapNote: body.existingSoapNote } : {}),
        ...(body?.existingPatientSummary !== undefined ? { existingPatientSummary: body.existingPatientSummary } : {}),
        ...(body?.cachedDkgContext !== undefined ? { cachedDkgContext: body.cachedDkgContext } : {}),
        ...(body?.imagesDeidentifiedConfirmed === true ? { imagesDeidentifiedConfirmed: true } : {}),
        ...(images ? { images } : {}),
      };
    } else {
      return refuse(400, 'request-invalid');
    }
    const analysis = await analyzeConsultation(payload, { env, reasoningMode: reasoningModeFrom(request) });
    const unavailable = aiUnavailableResponse(analysis);
    if (unavailable) return unavailable;
    return json(200, analysis);
  }
  if (action === 'pharmacy-ai-assist') {
    const mode = cleanStr(body?.mode, 32).toLowerCase();
    if (!['tech-guidance', 'evaluation', 'intervention', 'documentation', 'followup', 'ingest-data'].includes(mode)) {
      return refuse(400, 'request-invalid');
    }
    // Vision payloads stay in memory for this call only. `ingest-data` is the technician/pharmacist
    // screenshot ingestion mode; role/text identify the upload slot without storing the image.
    const images = sanitizeAiImages(body?.images);
    const ingestRole = cleanStr(body?.role, 32).toLowerCase() || undefined;
    const ingestText = cleanStr(body?.text, 8000) || undefined;
    let payload = null;
    if (typeof body?.id === 'string' && TOKEN.test(body.id)) {
      const existing = await db.prepare(`
        SELECT creation_hash, pharmacy_id, ciphertext, clinical_ciphertext, notes_json
        FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
      `).bind(body.id, pharmacy.id, now).first();
      if (!existing) return refuse(404, 'request-unavailable');
      let form = {};
      if (existing.ciphertext && openForm) {
        try { form = await openForm(existing); } catch { form = {}; }
      }
      let clinical = {};
      if (existing.clinical_ciphertext && cryptoOps?.open) {
        try { clinical = safeJsonObj(await cryptoOps.open(existing.creation_hash + ':clinical', existing.clinical_ciphertext)); } catch { clinical = {}; }
      }
      payload = {
        mode,
        locale: body?.locale ?? form?.locale ?? 'fr',
        ...(body?.patientLocale ? { patientLocale: body.patientLocale } : {}),
        ...(body?.sourceLocale ? { sourceLocale: body.sourceLocale } : {}),
        form,
        clinical,
        ...(typeof body?.motif === 'string' && body.motif.trim() ? { motif: body.motif } : {}),
        ...(Array.isArray(body?.dynamicQa) ? { dynamicQa: body.dynamicQa } : {}),
        ...(typeof body?.allergies === 'string' && body.allergies.trim() ? { allergies: body.allergies } : {}),
        ...(typeof body?.intolerances === 'string' && body.intolerances.trim() ? { intolerances: body.intolerances } : {}),
        notes: await readNotes(existing, cryptoOps),
        pharmacistClarification: body?.pharmacistClarification ?? clinical?.pharmacistClarification ?? '',
        evalNotes: body?.evalNotes ?? clinical?.evaluation?.assessment ?? '',
        interventionNotes: body?.interventionNotes ?? clinical?.intervention?.summary ?? '',
        template: body?.template ?? clinical?.evaluation?.template ?? 'soap',
        selectedPlan: Array.isArray(body?.selectedPlan) ? body.selectedPlan : undefined,
        metrics: body?.metrics,
        ...(body?.previousAnalysis !== undefined ? { previousAnalysis: body.previousAnalysis } : {}),
        ...(body?.existingNote !== undefined ? { existingNote: body.existingNote } : {}),
        ...(body?.existingPatientSummary !== undefined ? { existingPatientSummary: body.existingPatientSummary } : {}),
        ...(body?.cachedDkgContext !== undefined ? { cachedDkgContext: body.cachedDkgContext } : {}),
        naturalRequest: cleanStr(body?.naturalRequest, 600) || undefined,
        role: ingestRole,
        text: ingestText,
        images,
      };
    } else if (body?.clinical && typeof body.clinical === 'object') {
      payload = {
        ...body.clinical,
        mode,
        locale: body?.locale ?? body.clinical?.locale ?? 'fr',
        ...(body?.patientLocale ? { patientLocale: body.patientLocale } : {}),
        ...(body?.sourceLocale ? { sourceLocale: body.sourceLocale } : {}),
        pharmacistClarification: body?.pharmacistClarification ?? body.clinical?.pharmacistClarification ?? '',
        evalNotes: body?.evalNotes ?? '',
        interventionNotes: body?.interventionNotes ?? '',
        template: body?.template ?? 'soap',
        selectedPlan: Array.isArray(body?.selectedPlan) ? body.selectedPlan : undefined,
        metrics: body?.metrics ?? body.clinical?.metrics,
        ...(body?.previousAnalysis !== undefined ? { previousAnalysis: body.previousAnalysis } : {}),
        ...(body?.existingNote !== undefined ? { existingNote: body.existingNote } : {}),
        ...(body?.existingPatientSummary !== undefined ? { existingPatientSummary: body.existingPatientSummary } : {}),
        ...(body?.cachedDkgContext !== undefined ? { cachedDkgContext: body.cachedDkgContext } : {}),
        naturalRequest: cleanStr(body?.naturalRequest, 600) || undefined,
        role: ingestRole,
        text: ingestText,
        images,
      };
    } else {
      return refuse(400, 'request-invalid');
    }
    const assisted = await assistConsultation(payload, { env, reasoningMode: reasoningModeFrom(request) });
    const unavailable = aiUnavailableResponse(assisted);
    if (unavailable) return unavailable;
    return json(assisted?.code === 'mode-invalid' ? 400 : 200, assisted);
  }
  if (action === 'pharmacy-followup-create') {
    if (!cryptoOps?.seal) return refuse(500, 'unavailable');
    const firstName = cleanStr(body?.firstName, 60);
    const lastName = cleanStr(body?.lastName, 60);
    const phone = cleanStr(body?.phone, 40);
    const ramq = cleanStr(body?.ramq, 14).replace(/\s+/g, '').toUpperCase();
    const rxNumber = cleanStr(body?.rxNumber, 64);
    const rxRef = cleanStr(body?.rxRef, 64);
    const hasNamePhone = Boolean(firstName && lastName && phone);
    if (ramq.length < 4 && !rxNumber && !hasNamePhone) return refuse(400, 'request-invalid');
    const firstDueOn = cleanStr(body?.firstDueOn ?? '', 10);
    if (!DATE_ONLY.test(firstDueOn)) return refuse(400, 'request-invalid');
    const plannedCount = body?.plannedCount === undefined ? 1 : Number(body.plannedCount);
    const intervalDays = body?.intervalDays === undefined || body?.intervalDays === null ? 14 : Number(body.intervalDays);
    if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) return refuse(400, 'request-invalid');
    if (plannedCount > 1 && (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365)) return refuse(400, 'request-invalid');
    const urgency = body?.urgency === undefined ? 'non-urgent' : String(body.urgency);
    if (!URGENCIES.includes(urgency)) return refuse(400, 'request-invalid');
    const appointmentAt = body?.appointmentAt === undefined || body?.appointmentAt === null ? null : Number(body.appointmentAt);
    if (appointmentAt !== null && (!Number.isSafeInteger(appointmentAt) || appointmentAt <= 0)) return refuse(400, 'request-invalid');
    const caseId = typeof body?.caseId === 'string' && TOKEN.test(body.caseId) ? body.caseId : null;
    const basePayload = {
      patientFirstName: firstName || null,
      patientLastName: lastName || null,
      patientPhone: phone || null,
      patientRamq: ramq || null,
      rxNumber: rxNumber || null,
      rxRef: rxRef || null,
      actType: cleanStr(body?.actType, 120) || 'suivi-clinique',
      intervalDays,
      plannedCount,
      initials: cleanStr(body?.initials, 16) || null,
      note: cleanStr(body?.note, 1000) || null,
    };
    const created = [];
    for (let idx = 0; idx < plannedCount; idx += 1) {
      const id = crypto.randomUUID();
      const dueOn = idx === 0 ? firstDueOn : addDaysIso(firstDueOn, idx * intervalDays);
      const itemAppt = idx === 0 ? appointmentAt : null;
      const payload = { ...basePayload, occurrenceIndex: idx + 1 };
      const sealed = await cryptoOps.seal(`${id}:followup`, JSON.stringify(payload));
      await db.prepare(`
        INSERT INTO consultation_followups (id, pharmacy_id, case_id, status, due_on, appointment_at, urgency, ciphertext, created_at, updated_at)
        VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
      `).bind(id, pharmacy.id, caseId, dueOn, itemAppt, urgency, sealed, now, now).run();
      created.push({ id, caseId, status: 'pending', dueOn, appointmentAt: itemAppt, urgency, createdAt: now, updatedAt: now, ...payload });
    }
    await persistFollowUpStep(db, pharmacy.id, caseId, now);
    return json(201, { ok: true, id: created[0]?.id ?? null, followUp: created[0] ?? null, followUps: created });
  }
  if (action === 'pharmacy-followup-create-by-case') {
    if (!cryptoOps?.seal || !openForm) return refuse(500, 'unavailable');
    const rawId = typeof body?.id === 'string' && TOKEN.test(body.id) ? body.id : null;
    const rawCode = typeof body?.caseCode === 'string' && /^PS-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(body.caseCode.trim())
      ? body.caseCode.trim().toUpperCase() : null;
    if (!rawId && !rawCode) return refuse(400, 'request-invalid');
    const firstDueOn = cleanStr(body?.firstDueOn ?? '', 10);
    if (!DATE_ONLY.test(firstDueOn)) return refuse(400, 'request-invalid');
    const plannedCount = body?.plannedCount === undefined ? 1 : Number(body.plannedCount);
    const intervalDays = body?.intervalDays === undefined || body?.intervalDays === null ? 14 : Number(body.intervalDays);
    if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) return refuse(400, 'request-invalid');
    if (plannedCount > 1 && (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365)) return refuse(400, 'request-invalid');
    const urgency = body?.urgency === undefined ? 'non-urgent' : String(body.urgency);
    if (!URGENCIES.includes(urgency)) return refuse(400, 'request-invalid');
    const appointmentAt = body?.appointmentAt === undefined || body?.appointmentAt === null ? null : Number(body.appointmentAt);
    if (appointmentAt !== null && (!Number.isSafeInteger(appointmentAt) || appointmentAt <= 0)) return refuse(400, 'request-invalid');
    const existing = rawId
      ? await db.prepare(`
          SELECT creation_hash, pharmacy_id, ciphertext, case_code
          FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
        `).bind(rawId, pharmacy.id, now).first()
      : await db.prepare(`
          SELECT creation_hash, pharmacy_id, ciphertext, case_code
          FROM consultation_handoffs WHERE pharmacy_id = ? AND case_code = ? AND case_expires_at > ?
        `).bind(pharmacy.id, rawCode, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    const caseId = existing.creation_hash;
    let form = {};
    try { form = await openForm(existing); } catch { form = {}; }
    const idLayer = form?.identity ?? {};
    const firstName = cleanStr(idLayer.firstName ?? '', 60);
    const lastName = cleanStr(idLayer.lastName ?? '', 60);
    const phone = cleanStr(idLayer.phone ?? '', 40);
    const ramq = cleanRamq(idLayer.ramq ?? '').slice(0, 12);
    if (!phone && ramq.length < 4 && (!firstName || !lastName)) return refuse(409, 'patient-identity-missing');
    const basePayload = {
      patientFirstName: firstName || null,
      patientLastName: lastName || null,
      patientPhone: phone || null,
      patientRamq: ramq || null,
      rxNumber: cleanStr(body?.rxNumber, 64) || null,
      rxRef: cleanStr(body?.rxRef, 64) || null,
      actType: cleanStr(body?.actType, 120) || 'suivi-clinique',
      intervalDays,
      plannedCount,
      initials: cleanStr(body?.initials, 16) || null,
      note: cleanStr(body?.note, 1000) || null,
    };
    const createdMeta = [];
    for (let idx = 0; idx < plannedCount; idx += 1) {
      const id = crypto.randomUUID();
      const dueOn = idx === 0 ? firstDueOn : addDaysIso(firstDueOn, idx * intervalDays);
      const itemAppt = idx === 0 ? appointmentAt : null;
      const payload = { ...basePayload, occurrenceIndex: idx + 1 };
      const sealed = await cryptoOps.seal(`${id}:followup`, JSON.stringify(payload));
      await db.prepare(`
        INSERT INTO consultation_followups (id, pharmacy_id, case_id, status, due_on, appointment_at, urgency, ciphertext, created_at, updated_at)
        VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
      `).bind(id, pharmacy.id, caseId, dueOn, itemAppt, urgency, sealed, now, now).run();
      createdMeta.push({
        id,
        caseId,
        status: 'pending',
        dueOn,
        appointmentAt: itemAppt,
        urgency,
        actType: basePayload.actType,
        intervalDays,
        plannedCount,
        occurrenceIndex: idx + 1,
        note: basePayload.note,
        createdAt: now,
        updatedAt: now,
      });
    }
    await persistFollowUpStep(db, pharmacy.id, caseId, now);
    return json(201, {
      ok: true,
      caseId,
      caseCode: existing.case_code || deriveCaseCode(existing.creation_hash),
      id: createdMeta[0]?.id ?? null,
      followUp: createdMeta[0] ?? null,
      createdIds: createdMeta.map((item) => item.id),
      followUps: createdMeta,
    });
  }
  if (action === 'pharmacy-followup-update') {
    const id = typeof body?.id === 'string' && FOLLOWUP_ID.test(body.id) ? body.id : null;
    if (!id) return refuse(400, 'request-invalid');
    const existing = await db.prepare('SELECT id, case_id, status, due_on, appointment_at, urgency, ciphertext FROM consultation_followups WHERE id = ? AND pharmacy_id = ?')
      .bind(id, pharmacy.id).first();
    if (!existing) return refuse(404, 'request-unavailable');
    const nextStatus = body?.status === undefined ? existing.status : String(body.status);
    if (!FOLLOWUP_STATUSES.includes(nextStatus)) return refuse(400, 'request-invalid');
    const nextDue = body?.dueOn === undefined ? existing.due_on : String(body.dueOn);
    if (!DATE_ONLY.test(nextDue)) return refuse(400, 'request-invalid');
    const nextAppt = body?.appointmentAt === undefined ? existing.appointment_at : (body.appointmentAt === null ? null : Number(body.appointmentAt));
    if (nextAppt !== null && (!Number.isSafeInteger(nextAppt) || nextAppt <= 0)) return refuse(400, 'request-invalid');
    const nextUrgency = body?.urgency === undefined ? (existing.urgency ?? 'non-urgent') : String(body.urgency);
    if (!URGENCIES.includes(nextUrgency)) return refuse(400, 'request-invalid');
    if (Object.hasOwn(body ?? {}, 'outcome') && body.outcome !== null && body.outcome !== '' && !FOLLOWUP_OUTCOMES.includes(body.outcome)) {
      return refuse(400, 'request-invalid');
    }
    let nextCaseId = existing.case_id;
    if (Object.hasOwn(body ?? {}, 'caseId')) {
      if (body.caseId === null || body.caseId === '') {
        nextCaseId = null;
      } else if (typeof body.caseId === 'string' && TOKEN.test(body.caseId)) {
        const linkedCase = await db.prepare('SELECT creation_hash FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ?')
          .bind(body.caseId, pharmacy.id).first();
        if (!linkedCase) return refuse(400, 'request-invalid');
        nextCaseId = body.caseId;
      } else {
        return refuse(400, 'request-invalid');
      }
    }

    const payloadFields = [
      'ramq', 'patientRamq', 'firstName', 'patientFirstName', 'lastName', 'patientLastName',
      'phone', 'patientPhone', 'rxNumber', 'rxRef', 'initials', 'note', 'actType',
      'outcome', 'interventionNote', 'completedAt',
    ];
    const touchesPayload = payloadFields.some((k) => Object.hasOwn(body ?? {}, k)) || nextStatus !== existing.status;
    let nextCiphertext = existing.ciphertext;
    if (touchesPayload && cryptoOps?.open && cryptoOps?.seal) {
      let data = {};
      try { data = JSON.parse(await cryptoOps.open(`${id}:followup`, existing.ciphertext)); } catch { data = {}; }
      const next = { ...data };
      if (Object.hasOwn(body, 'firstName') || Object.hasOwn(body, 'patientFirstName')) {
        next.patientFirstName = cleanStr(body.firstName ?? body.patientFirstName, 60) || null;
      }
      if (Object.hasOwn(body, 'lastName') || Object.hasOwn(body, 'patientLastName')) {
        next.patientLastName = cleanStr(body.lastName ?? body.patientLastName, 60) || null;
      }
      if (Object.hasOwn(body, 'phone') || Object.hasOwn(body, 'patientPhone')) {
        next.patientPhone = cleanStr(body.phone ?? body.patientPhone, 40) || null;
      }
      if (Object.hasOwn(body, 'ramq') || Object.hasOwn(body, 'patientRamq')) {
        next.patientRamq = cleanStr(body.ramq ?? body.patientRamq, 14).replace(/\s+/g, '').toUpperCase() || null;
      }
      if (Object.hasOwn(body, 'rxNumber')) next.rxNumber = cleanStr(body.rxNumber, 64) || null;
      if (Object.hasOwn(body, 'rxRef')) next.rxRef = cleanStr(body.rxRef, 64) || null;
      if (Object.hasOwn(body, 'initials')) next.initials = cleanStr(body.initials, 16).toUpperCase() || null;
      if (Object.hasOwn(body, 'note')) next.note = cleanStr(body.note, 1000) || null;
      if (Object.hasOwn(body, 'outcome')) next.outcome = FOLLOWUP_OUTCOMES.includes(body.outcome) ? body.outcome : null;
      if (Object.hasOwn(body, 'interventionNote')) next.interventionNote = cleanMultiline(body.interventionNote, 2000) || null;
      if (nextStatus === 'completed' && !next.completedAt) next.completedAt = now;
      else if (nextStatus === 'pending') next.completedAt = null;
      if (Object.hasOwn(body, 'actType')) {
        const cleanAct = cleanStr(body.actType, 120);
        if (!cleanAct) return refuse(400, 'request-invalid');
        next.actType = cleanAct;
      }
      const hasNamePhone = Boolean(next.patientFirstName && next.patientLastName && next.patientPhone);
      if (String(next.patientRamq ?? '').length < 4 && !next.rxNumber && !next.rxRef && !hasNamePhone) {
        return refuse(400, 'request-invalid');
      }
      nextCiphertext = await cryptoOps.seal(`${id}:followup`, JSON.stringify(next));
    }

    await db.prepare('UPDATE consultation_followups SET case_id = ?, status = ?, due_on = ?, appointment_at = ?, urgency = ?, ciphertext = ?, updated_at = ? WHERE id = ? AND pharmacy_id = ?')
      .bind(nextCaseId, nextStatus, nextDue, nextAppt, nextUrgency, nextCiphertext, now, id, pharmacy.id).run();
    await persistFollowUpStep(db, pharmacy.id, nextCaseId, now);
    if (existing.case_id && existing.case_id !== nextCaseId) {
      await persistFollowUpStep(db, pharmacy.id, existing.case_id, now);
    }
    return json(200, { ok: true });
  }
  if (action === 'pharmacy-send-direct-link') {
    const channel = body?.channel === 'sms' || body?.channel === 'email' ? body.channel : null;
    if (!channel) return refuse(400, 'channel-invalid');
    const rawDest = typeof body?.destination === 'string' ? body.destination.trim() : '';
    let normalizedDest = null;
    if (channel === 'email') {
      const lowered = rawDest.toLowerCase();
      if (!lowered || lowered.length > 160 || !EMAIL_BASIC.test(lowered)) return refuse(400, 'email-invalid');
      normalizedDest = lowered;
    } else {
      normalizedDest = normalizePhone(rawDest);
      if (!normalizedDest) return refuse(400, 'phone-invalid');
    }
    if (liveVerificationRequired(env, pharmacy)) return refuse(403, 'verification-required');
    if (!isolatedPharmacyEnabled(env)) {
      if (channel === 'sms' && !smsConfigured(env)) {
        return json(503, { ok: false, code: 'sms-unavailable' });
      }
      if (channel === 'email' && !emailConfigured(env)) {
        return json(503, { ok: false, code: 'email-unavailable' });
      }
    }

    const destHash = derive
      ? await derive('direct-link', `${pharmacy.id}:${channel}:${normalizedDest}`)
      : await sha256(`direct-link:${pharmacy.id}:${channel}:${normalizedDest}`);
    const hourlyLimit = channel === 'sms' ? DIRECT_LINK_SMS_HOURLY : DIRECT_LINK_EMAIL_HOURLY;
    // Atomically reserve the quota slot before calling the upstream SMS/email provider,
    // preventing parallel requests from bypassing cooldown/hourly limits, then refund on failure.
    const reserved = await db.prepare(`
      INSERT INTO consultation_direct_link_sends (pharmacy_id, channel, dest_hash, sent_at)
      SELECT ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND dest_hash = ? AND sent_at > ?
      )
      AND (
        SELECT count(*) FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND dest_hash = ? AND sent_at > ?
      ) < ?
      AND (
        SELECT count(*) FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND sent_at > ?
      ) < ?
      RETURNING id
    `).bind(
      pharmacy.id, channel, destHash, now,
      pharmacy.id, channel, destHash, now - DIRECT_LINK_COOLDOWN_MS,
      pharmacy.id, channel, destHash, now - DIRECT_LINK_DEST_WINDOW_MS, DIRECT_LINK_DEST_LIMIT,
      pharmacy.id, channel, now - DIRECT_LINK_PHARMACY_WINDOW_MS, hourlyLimit,
    ).first();

    if (!reserved?.id) {
      const latestDest = await db.prepare(`
        SELECT sent_at AS sentAt FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND dest_hash = ?
        ORDER BY sent_at DESC LIMIT 1
      `).bind(pharmacy.id, channel, destHash).first();
      if (latestDest && Number(latestDest.sentAt) > now - DIRECT_LINK_COOLDOWN_MS) {
        const retryAfterSec = Math.max(1, Math.ceil((Number(latestDest.sentAt) + DIRECT_LINK_COOLDOWN_MS - now) / 1000));
        return json(429, { ok: false, code: 'recipient-rate-limited', retryAfterSec });
      }
      const destCount = await db.prepare(`
        SELECT count(*) AS n, min(sent_at) AS oldest FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND dest_hash = ? AND sent_at > ?
      `).bind(pharmacy.id, channel, destHash, now - DIRECT_LINK_DEST_WINDOW_MS).first();
      if (Number(destCount?.n ?? 0) >= DIRECT_LINK_DEST_LIMIT) {
        const oldest = Number(destCount?.oldest ?? now);
        const retryAfterSec = Math.max(1, Math.ceil((oldest + DIRECT_LINK_DEST_WINDOW_MS - now) / 1000));
        return json(429, { ok: false, code: 'recipient-rate-limited', retryAfterSec });
      }
      const pharmacyCount = await db.prepare(`
        SELECT count(*) AS n, min(sent_at) AS oldest FROM consultation_direct_link_sends
        WHERE pharmacy_id = ? AND channel = ? AND sent_at > ?
      `).bind(pharmacy.id, channel, now - DIRECT_LINK_PHARMACY_WINDOW_MS).first();
      if (Number(pharmacyCount?.n ?? 0) >= hourlyLimit) {
        const oldest = Number(pharmacyCount?.oldest ?? now);
        const retryAfterSec = Math.max(1, Math.ceil((oldest + DIRECT_LINK_PHARMACY_WINDOW_MS - now) / 1000));
        return json(429, { ok: false, code: 'pharmacy-rate-limited', retryAfterSec });
      }
      return json(429, { ok: false, code: 'recipient-rate-limited', retryAfterSec: 1 });
    }

    const origin = validateLocalOrProdOrigin(body?.origin, env) || PUBLIC_ORIGIN;
    const locale = body?.locale === 'en' ? 'en' : 'fr';
    const url = `${origin}/p/${encodeURIComponent(pharmacy.id)}${locale === 'en' ? '?l=en' : ''}`;
    const displayName = cleanStr(pharmacy.name ?? '', 120) || pharmacyName(pharmacy.id);
    let sendResult;
    try {
      sendResult = channel === 'sms'
        ? await sendDirectLinkSms(env, { to: normalizedDest, url, pharmacyName: displayName, locale })
        : await sendDirectLinkEmail(env, { to: normalizedDest, url, pharmacyName: displayName, locale });
    } catch (error) {
      await db.prepare('DELETE FROM consultation_direct_link_sends WHERE id = ?').bind(reserved.id).run().catch(() => {});
      throw error;
    }
    if (!sendResult?.ok) {
      await db.prepare('DELETE FROM consultation_direct_link_sends WHERE id = ?').bind(reserved.id).run();
      const status = String(sendResult?.code ?? '').endsWith('-unavailable')
        ? 503
        : (String(sendResult?.code ?? '').endsWith('-invalid') ? 400 : 502);
      return json(status, { ok: false, code: sendResult?.code || `${channel}-failed` });
    }
    return json(200, {
      ok: true,
      sent: true,
      channel,
      provider: channel === 'sms' ? 'telnyx' : 'resend',
      simulated: sendResult.simulated === true,
      url,
      ...(channel === 'sms' ? { segments: sendResult.segments ?? 1, gsm7: sendResult.gsm7 === true } : {}),
    });
  }
  if (typeof body?.id !== 'string' || !TOKEN.test(body.id)) return refuse(400, 'request-invalid');
  if (action === 'pharmacy-case-meta') {
    // The patient form is the immutable source record: once a case exists it can never be "un-done"
    // from the dashboard. Every other step, including the new intervention step, remains toggleable.
    if (body.step === 'patient_form' && body.done === false) return refuse(409, 'patient-form-immutable');
    const existing = await db.prepare(`
      SELECT creation_hash, status, urgency, approach, workflow_steps_json, notes_json, clinical_ciphertext
      FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    let nextUrgency = URGENCIES.includes(existing.urgency) ? existing.urgency : 'non-urgent';
    let nextApproach = APPROACHES.includes(existing.approach) ? existing.approach : 'web';
    const nextSteps = normalizeWorkflowSteps(existing.workflow_steps_json);
    const nextNotes = await readNotes(existing, cryptoOps);
    if (body.urgency !== undefined) {
      if (!URGENCIES.includes(body.urgency)) return refuse(400, 'request-invalid');
      nextUrgency = body.urgency;
    }
    if (body.approach !== undefined) {
      if (!APPROACHES.includes(body.approach)) return refuse(400, 'request-invalid');
      nextApproach = body.approach;
    }
    if (body.step !== undefined) {
      // `documentation` is the legacy seventh step; accept it as an alias for `intervention`.
      const step = body.step === 'documentation' ? 'intervention' : body.step;
      if (!WORKFLOW_STEPS.includes(step) || typeof body.done !== 'boolean') return refuse(400, 'request-invalid');
      nextSteps[step] = body.done;
    }
    if (body.note !== undefined) {
      const noteText = cleanStr(body.note, 2000);
      if (!noteText) return refuse(400, 'request-invalid');
      nextNotes.push({ text: noteText, at: now });
      if (nextNotes.length > 100) nextNotes.shift();
    }
    const sealedNotes = await sealNotes(cryptoOps, body.id, nextNotes);
    await db.prepare(`
      UPDATE consultation_handoffs SET urgency = ?, approach = ?, workflow_steps_json = ?, notes_json = ?, updated_at = ?
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(nextUrgency, nextApproach, JSON.stringify(nextSteps), sealedNotes, now, body.id, pharmacy.id, now).run();
    const clinical = await readClinical(existing, cryptoOps);
    const workflowSteps = computeAutoWorkflowSteps({
      row: { status: existing.status, approach: nextApproach, workflow_steps_json: JSON.stringify(nextSteps) },
      clinical,
    });
    return json(200, { ok: true, urgency: nextUrgency, approach: nextApproach, workflowSteps, notes: nextNotes });
  }
  if (action === 'pharmacy-appointment') {
    const value = body.appointmentAt;
    // A pharmacy can set or clear only its own case. Keep the date in a plausible window so a typo
    // cannot push the calendar into an arbitrary year; the case itself remains the privacy boundary.
    if (value !== null && (!Number.isSafeInteger(value) || value < now - 366 * 86_400_000
        || value > now + 2 * 366 * 86_400_000)) return refuse(400, 'request-invalid');
    const updated = await db.prepare(`
      UPDATE consultation_handoffs SET appointment_at = ?
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(value, body.id, pharmacy.id, now).run();
    return updated.meta.changes
      ? json(200, { ok: true, appointmentAt: value })
      : refuse(404, 'request-unavailable');
  }
  if (action === 'pharmacy-state') {
    if (!STATES.includes(body.status)) return refuse(400, 'request-invalid');
    const existing = await db.prepare(`
      SELECT status, approach, workflow_steps_json FROM consultation_handoffs
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    const steps = normalizeWorkflowSteps(existing.workflow_steps_json);
    steps.patient_form = true;
    const updated = await db.prepare(`
      UPDATE consultation_handoffs SET status = ?, workflow_steps_json = ?,
        updated_at = CASE WHEN status <> ? THEN ? ELSE updated_at END,
        appointment_at = CASE WHEN ? = 'refused' THEN NULL ELSE appointment_at END
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.status, JSON.stringify(steps), body.status, now, body.status, body.id, pharmacy.id, now).run();
    return updated.meta.changes
      ? json(200, {
          ok: true,
          workflowSteps: computeAutoWorkflowSteps({
            row: { status: body.status, approach: existing.approach, workflow_steps_json: JSON.stringify(steps) },
          }),
        })
      : refuse(404, 'request-unavailable');
  }
  if (action === 'pharmacy-case-delete') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return refuse(400, 'request-invalid');
    const existing = await db.prepare(`
      SELECT creation_hash FROM consultation_handoffs
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    const fuRes = await db.prepare(`
      DELETE FROM consultation_followups WHERE pharmacy_id = ? AND case_id = ?
    `).bind(pharmacy.id, id).run();
    await db.prepare(`DELETE FROM consultation_status_history WHERE creation_hash = ?`).bind(id).run();
    await db.prepare(`DELETE FROM consultation_addenda WHERE creation_hash = ?`).bind(id).run();
    const delRes = await db.prepare(`
      DELETE FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ?
    `).bind(id, pharmacy.id).run();
    return delRes.meta.changes
      ? json(200, { ok: true, id, deletedFollowUps: fuRes?.meta?.changes ?? 0 })
      : refuse(404, 'request-unavailable');
  }
  if (action === 'pharmacy-case-clinical') {
    if (!cryptoOps?.seal || !cryptoOps?.open || !openForm) return refuse(500, 'unavailable');
    const existing = await db.prepare(`
      SELECT creation_hash, pharmacy_id, status, approach, urgency, workflow_steps_json, clinical_ciphertext, ciphertext,
        notes_json, case_code, patient_link_id, created_at, updated_at
      FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    let form = {};
    try { form = await openForm(existing); } catch { form = {}; }
    const clinical = await readClinical(existing, cryptoOps);
    const steps = normalizeWorkflowSteps(existing.workflow_steps_json);
    steps.patient_form = true;
    let changed = false;

    if (Object.hasOwn(body, 'vitals')) {
      const vitals = sanitizeVitals(body.vitals, now);
      if (!vitals) return refuse(400, 'request-invalid');
      clinical.vitals = vitals;
      changed = true;
    }
    if (Object.hasOwn(body, 'labs')) {
      const labs = sanitizeLabs(body.labs, now);
      if (!labs) return refuse(400, 'request-invalid');
      clinical.labs = labs;
      changed = true;
    }
    if (Object.hasOwn(body, 'techBiometrics')) {
      const bio = sanitizeTechBiometrics(body.techBiometrics);
      if (!bio) return refuse(400, 'request-invalid');
      clinical.techBiometrics = { ...(isObject(clinical.techBiometrics) ? clinical.techBiometrics : {}), ...bio };
      changed = true;
    }
    if (Object.hasOwn(body, 'techComplements')) {
      const comp = sanitizeTechComplements(body.techComplements);
      if (!comp) return refuse(400, 'request-invalid');
      clinical.techComplements = { ...(isObject(clinical.techComplements) ? clinical.techComplements : {}), ...comp };
      changed = true;
    }
    if (body.confirmTech === true) {
      clinical.techConfirmedAt = now;
      if (body.techInitials !== undefined) clinical.techInitials = cleanStr(body.techInitials, 16) || null;
      steps.tech_confirmed = true;
      changed = true;
    }
    if (Object.hasOwn(body, 'evaluation')) {
      const patch = sanitizeEvaluation(body.evaluation);
      if (!patch) return refuse(400, 'request-invalid');
      const patchKeys = Object.keys(patch);
      const isCalcOnlyEval = body.calcOnly === true || patchKeys.every((k) => k === 'treatedHta' || k === 'frsModelAcknowledged');
      clinical.evaluation = { ...(isObject(clinical.evaluation) ? clinical.evaluation : {}), ...patch };
      if (!isCalcOnlyEval) {
        clinical.evalSavedAt = now;
        steps.pharmacist_eval = true;
      }
      changed = true;
    }
    if (Object.hasOwn(body, 'pl67')) {
      const patch = sanitizePl67(body.pl67);
      if (!patch) return refuse(400, 'request-invalid');
      clinical.pl67 = { ...(isObject(clinical.pl67) ? clinical.pl67 : {}), ...patch };
      clinical.evalSavedAt = now;
      steps.pharmacist_eval = true;
      changed = true;
    }
    if (Object.hasOwn(body, 'intervention')) {
      const patch = sanitizeIntervention(body.intervention);
      if (!patch) return refuse(400, 'request-invalid');
      clinical.intervention = { ...(isObject(clinical.intervention) ? clinical.intervention : {}), ...patch };
      clinical.interventionSavedAt = now;
      steps.intervention = true;
      changed = true;
    }
    if (Object.hasOwn(body, 'documentation')) {
      const patch = sanitizeDocumentation(body.documentation);
      if (!patch) return refuse(400, 'request-invalid');
      clinical.documentation = { ...(isObject(clinical.documentation) ? clinical.documentation : {}), ...patch };
      clinical.documentationSavedAt = now;
      // Final documentation is part of the single intervention step in the 6-step workflow.
      steps.intervention = true;
      changed = true;
    }
    if (Object.hasOwn(body, 'noFollowUpRequired')) {
      if (typeof body.noFollowUpRequired !== 'boolean') return refuse(400, 'request-invalid');
      clinical.noFollowUpRequired = body.noFollowUpRequired;
      changed = true;
    }
    if (Object.hasOwn(body, 'pharmacistClarification')) {
      if (body.pharmacistClarification !== null && typeof body.pharmacistClarification !== 'string') {
        return refuse(400, 'request-invalid');
      }
      clinical.pharmacistClarification = cleanStr(body.pharmacistClarification ?? '', 2000) || null;
      changed = true;
    }
    if (!changed) return refuse(400, 'request-invalid');

    const fuRows = await db.prepare(`
      SELECT status FROM consultation_followups
      WHERE pharmacy_id = ? AND case_id = ? AND status != 'cancelled'
    `).bind(pharmacy.id, existing.creation_hash).all();
    const followUpCount = fuRows.results.length;
    steps.follow_up = Boolean(clinical.noFollowUpRequired === true || followUpCount > 0);

    const sealed = await cryptoOps.seal(existing.creation_hash + ':clinical', JSON.stringify(clinical));
    await db.prepare(`
      UPDATE consultation_handoffs SET clinical_ciphertext = ?, workflow_steps_json = ?, updated_at = ?
      WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(sealed, JSON.stringify(steps), now, existing.creation_hash, pharmacy.id, now).run();

    const workflowSteps = computeAutoWorkflowSteps({
      row: { status: existing.status, approach: existing.approach, workflow_steps_json: JSON.stringify(steps) },
      clinical,
      followUpCount,
    });
    const caseCode = existing.case_code || deriveCaseCode(existing.creation_hash);
    const urgency = URGENCIES.includes(existing.urgency) ? existing.urgency : 'non-urgent';
    const approach = APPROACHES.includes(existing.approach) ? existing.approach : 'web';
    const asIso = (value) => (typeof value === 'number' ? new Date(value).toISOString() : (typeof value === 'string' ? value : null));
    const bundle = dashboardBundle({
      form,
      clinical,
      caseCode,
      patientLinkId: existing.patient_link_id ?? null,
      pharmacyId: pharmacy.id,
      status: existing.status,
      urgency,
      approach,
      workflowSteps,
      now,
      notes: await readNotes(existing, cryptoOps),
      followUps: fuRows.results.map((item) => ({ status: item.status })),
      createdAt: asIso(existing.created_at),
      updatedAt: asIso(existing.updated_at),
    });
    return json(200, {
      ok: true,
      clinical,
      metrics: bundle.metrics,
      workflowSteps,
      aiBrief: bundle.aiBrief,
      aiBriefText: bundle.aiBriefText,
      dkgJsonLd: bundle.dkgJsonLd,
      localCopy: bundle.localCopy,
    });
  }
  if (action === 'pharmacy-case-patient-link') {
    const existing = await db.prepare(`
      SELECT creation_hash, patient_link_id, patient_key_hash
      FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    let patientLinkId = null;
    if (body.split === true) {
      // Explicit split: a case-local opaque id that never joins another dossier automatically.
      patientLinkId = 'PAT-' + existing.creation_hash.slice(0, 8).toUpperCase();
      await db.prepare(`
        UPDATE consultation_handoffs SET patient_link_id = ?, patient_key_hash = NULL, updated_at = ?
        WHERE creation_hash = ? AND pharmacy_id = ?
      `).bind(patientLinkId, now, existing.creation_hash, pharmacy.id).run();
    } else {
      let targetLink = null;
      if (typeof body.targetCaseId === 'string' && TOKEN.test(body.targetCaseId)) {
        const target = await db.prepare(`
          SELECT creation_hash, patient_link_id FROM consultation_handoffs
          WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
        `).bind(body.targetCaseId, pharmacy.id, now).first();
        if (!target) return refuse(404, 'request-unavailable');
        targetLink = target.patient_link_id || ('PAT-' + target.creation_hash.slice(0, 8).toUpperCase());
      } else if (typeof body.targetPatientLinkId === 'string' && PATIENT_LINK.test(body.targetPatientLinkId)) {
        const target = await db.prepare(`
          SELECT 1 FROM consultation_handoffs
          WHERE pharmacy_id = ? AND patient_link_id = ? AND case_expires_at > ? LIMIT 1
        `).bind(pharmacy.id, body.targetPatientLinkId, now).first();
        if (!target) return refuse(404, 'request-unavailable');
        targetLink = body.targetPatientLinkId;
      } else {
        return refuse(400, 'request-invalid');
      }
      patientLinkId = targetLink;
      await db.prepare(`
        UPDATE consultation_handoffs SET patient_link_id = ?, patient_key_hash = NULL, updated_at = ?
        WHERE creation_hash = ? AND pharmacy_id = ?
      `).bind(patientLinkId, now, existing.creation_hash, pharmacy.id).run();
    }
    return json(200, { ok: true, patientLinkId });
  }
  if (action === 'pharmacy-case-email-summary') {
    if (!openForm) return refuse(500, 'unavailable');
    const existing = await db.prepare(`
      SELECT creation_hash, pharmacy_id, status, ciphertext, case_code
      FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
    `).bind(body.id, pharmacy.id, now).first();
    if (!existing) return refuse(404, 'request-unavailable');
    let form = null;
    try { form = await openForm(existing); } catch { form = null; }
    const to = form?.identity?.email;
    if (!to) return refuse(409, 'patient-email-missing');
    const origin = validateLocalOrProdOrigin(body?.origin, env) || PUBLIC_ORIGIN;
    const url = origin + '/remise#case=' + existing.creation_hash;
    const caseCode = existing.case_code || deriveCaseCode(existing.creation_hash);
    const result = await sendOpaqueLinkEmail(env, {
      to,
      kind: 'summary',
      url,
      caseCode,
      pharmacyName: pharmacyName(pharmacy.id),
      locale: form?.locale === 'en' ? 'en' : 'fr',
    });
    if (!result.ok) return json(result.code === 'email-unavailable' ? 503 : 502, { ok: false, code: result.code });
    return json(200, { ok: true, sent: true, simulated: result.simulated === true, caseCode });
  }
  const row = await db.prepare(`
    SELECT * FROM consultation_handoffs WHERE creation_hash = ? AND pharmacy_id = ? AND case_expires_at > ?
  `).bind(body.id, pharmacy.id, now).first();
  if (!row) return refuse(404, 'request-unavailable');
  const form = await openForm(row);
  // Legacy rows are backfilled on first open; COALESCE keeps a concurrent value authoritative.
  if (!row.case_code || !row.patient_link_id) {
    const identity = await ensureCaseIdentity(db, row, pharmacy.id, openForm, derive);
    if (!row.case_code) row.case_code = identity.caseCode;
    if (!row.patient_link_id) row.patient_link_id = identity.patientLinkId;
  }
  const detail = await caseDetailBundle(db, row, pharmacy, form, cryptoOps, now);
  const history = await patientHistory(db, pharmacy, row.patient_link_id, row.creation_hash, now, openForm, cryptoOps);
  return json(200, {
    ok: true,
    id: row.creation_hash,
    form,
    status: row.status,
    callback: Boolean(row.callback_requested),
    appointmentAt: row.appointment_at ?? null,
    approach: detail.approach,
    urgency: detail.urgency,
    category: cleanStr(form?.answers?.category ?? form?.intent ?? '', 40) || null,
    caseCode: detail.caseCode,
    patientLinkId: row.patient_link_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    workflowSteps: detail.workflowSteps,
    clinical: detail.clinical,
    notes: detail.notes,
    addenda: readAddenda ? await readAddenda(row) : [],
    followUps: detail.followUps,
    patientHistory: history,
    metrics: detail.metrics,
    aiBrief: detail.aiBrief,
    aiBriefText: detail.aiBriefText,
    dkgJsonLd: detail.dkgJsonLd,
    localCopy: detail.localCopy,
    hasPatientEmail: Boolean(form?.identity?.email),
  });
}
