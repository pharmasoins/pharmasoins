// Synthetic consultation service: patient accounts, two-layer consultations, payload-bound
// submission, notifications and the pharmacist read model. No graph, no provider unless configured,
// no mailer. Every method takes the account or pharmacy from a verified session supplied by HTTP.
import { createHash, randomBytes as nodeRandomBytes, randomUUID, scrypt as nodeScrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../identity.mjs';
import {
  LOCALES, isLocale, normalizeEmail, normalizePrivateAnswers, normalizeConsultationAnswers,
  buildSummary, presenceFlags, STATUSES, CASE_KINDS, FORM_VERSIONS, NEW_RX_FORM_VERSION,
  questionsFor, normalizeAnswersFor, buildNewRxSummary, normalizeFinalComment, missingQuestionsFor,
  FOLLOW_UP_PRIORITIES, normalizePrivacyConsent,
} from './schema.mjs';
import { buildPrivateMatchers, redactPrivate as redactPrivateValue } from './privacy.mjs';
import {
  CHANNELS, PATIENT_ID, SLOT_MS, URGENCIES, VITAL_KINDS, WORKFLOW_STEP_IDS,
  DEFAULT_OPENING_HOURS, newPatientId, normalizeOpeningHours, torontoDay, verifyClinicalAuditRows,
} from './store.mjs';
import { normalizeRamq } from '../shared/ramq.mjs';
import { buildConsultationPreview, buildStructuredCopy, computeCaseMetrics } from './calculators.mjs';
import { emptyPl67, normalizePl67, pl67Issues, PL67_DIMENSIONS } from './pl67.mjs';
import { assistantStatus, runAssistantTurn, staticTurn, openingQuestion, closingQuestion, validateAiProcessor, isTestAssistantTransport } from './assistant.mjs';
import { catalogFor } from './i18n.mjs';
import { encryptBackup, decryptBackup, MAX_BACKUP_BYTES } from './backup.mjs';
import { isSubmissionId, isSubmissionHash } from '../shared/submission-id.mjs';
import { DEFAULT_ENVIRONMENT, resolveNonclinicalEnvironment } from '../shared/environment.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_DKLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SCRYPT_PARAMS = Object.freeze({ N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM });
const MAX_SCRYPT_CONCURRENCY = 4;

// Bounded concurrency queue so concurrent async scrypt derivations do not saturate libuv threads or memory.
let activeScryptOps = 0;
const pendingScryptOps = [];
function withScryptSlot(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeScryptOps += 1;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => {
        activeScryptOps -= 1;
        const next = pendingScryptOps.shift();
        if (next) next();
      });
    };
    if (activeScryptOps < MAX_SCRYPT_CONCURRENCY) start();
    else pendingScryptOps.push(start);
  });
}

function scryptAsync(password, salt, dkLen, params) {
  return withScryptSlot(() => new Promise((resolve, reject) => {
    nodeScrypt(password, salt, dkLen, params, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  }));
}

// Fixed throwaway hash used to pay the scrypt cost on an unknown account. This is timing parity for
// the 401/400 body, not a security guarantee.
const TIMING_PARITY_HASH = `scrypt$N=${SCRYPT_N}$r=${SCRYPT_R}$p=${SCRYPT_P}$dkLen=${SCRYPT_DKLEN}$${'00'.repeat(16)}$${'00'.repeat(64)}`;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const OPERATION = /^[A-Za-z0-9-]{8,64}$/;
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 256;
const MESSAGE_MAX = 2000;
const NOTE_MAX = 4000;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const RESET_TTL = 30 * 60 * 1000;
const HOLD_MS = 10 * 60 * 1000;
const MAX_RANGE = 16;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// A callback window is a 30-minute step aligned to :00/:30 in America/Toronto. Toronto is UTC-4/-5,
// but the check reads the real local clock so a future offset change cannot silently pass.
const TORONTO_CLOCK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

export function isAlignedSlot(startsAt, slotMinutes = 30) {
  if (!Number.isSafeInteger(startsAt) || startsAt % 1000 !== 0) return false;
  if (startsAt % 60_000 !== 0) return false;
  const parts = Object.fromEntries(TORONTO_CLOCK.formatToParts(new Date(startsAt)).map((part) => [part.type, part.value]));
  if (parts.second !== '00') return false;
  const step = Number.isInteger(slotMinutes) && slotMinutes > 0 ? slotMinutes : 30;
  const minute = Number(parts.minute);
  if (step === 45) return minute % 15 === 0;
  return minute % step === 0;
}

// A refused transition must roll back anything already written in the same transaction, so refusals
// inside store.tx are thrown and converted back to codes-only responses at the boundary.
class Refusal extends Error {}

function attempt(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof Refusal) return fail(error.message);
    throw error;
  }
}

// One operation contract for staff assistance, used by the write path and by restore verification.
// It binds the case, tenant, verified actor, base revision and the exact normalized payload/comment,
// so a replayed identity cannot mean a different operation.
function amendmentBinding({
  consultationId, pharmacyId, actor, baseRevision, publicAnswers, privateAnswers, comment,
}) {
  return sha256(canonicalJson({
    caseId: consultationId, pharmacyId, actor, baseRevision,
    public: publicAnswers, private: privateAnswers, comment: comment ?? null,
  }));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function parsePasswordHash(encoded) {
  if (typeof encoded !== 'string' || !encoded) return null;
  if (encoded.startsWith('scrypt$')) {
    const parts = encoded.split('$');
    if (parts.length !== 7) return null;
    const [, nPart, rPart, pPart, dPart, salt, hex] = parts;
    if (!/^N=\d+$/.test(nPart) || !/^r=\d+$/.test(rPart) || !/^p=\d+$/.test(pPart) || !/^dkLen=\d+$/.test(dPart)) return null;
    const N = Number(nPart.slice(2));
    const r = Number(rPart.slice(2));
    const p = Number(pPart.slice(2));
    const dkLen = Number(dPart.slice(6));
    if (!Number.isInteger(N) || N < 16384 || N > 65536 || (N & (N - 1)) !== 0) return null;
    if (!Number.isInteger(r) || r < 1 || r > 16) return null;
    if (!Number.isInteger(p) || p < 1 || p > 4) return null;
    if (!Number.isInteger(dkLen) || dkLen < 32 || dkLen > 64) return null;
    if (!/^[a-f0-9]{16,64}$/.test(salt)) return null;
    if (!new RegExp(`^[a-f0-9]{${dkLen * 2}}$`).test(hex)) return null;
    return {
      selfDescribing: true,
      salt,
      expected: Buffer.from(hex, 'hex'),
      dkLen,
      params: { N, r, p, maxmem: SCRYPT_MAXMEM },
    };
  }
  const parts = encoded.split(':');
  if (parts.length !== 2) return null;
  const [salt, hex] = parts;
  if (!salt || salt.length > 128 || !/^[a-f0-9]{128}$/.test(hex || '')) return null;
  return {
    selfDescribing: false,
    salt,
    expected: Buffer.from(hex, 'hex'),
    dkLen: 64,
    params: { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 },
  };
}

export function hashPassword(password, salt = nodeRandomBytes(16).toString('hex')) {
  const digest = scryptSync(password, salt, SCRYPT_DKLEN, SCRYPT_PARAMS).toString('hex');
  return `scrypt$N=${SCRYPT_N}$r=${SCRYPT_R}$p=${SCRYPT_P}$dkLen=${SCRYPT_DKLEN}$${salt}$${digest}`;
}

export async function hashPasswordAsync(password, salt = nodeRandomBytes(16).toString('hex')) {
  const derived = await scryptAsync(password, salt, SCRYPT_DKLEN, SCRYPT_PARAMS);
  return `scrypt$N=${SCRYPT_N}$r=${SCRYPT_R}$p=${SCRYPT_P}$dkLen=${SCRYPT_DKLEN}$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || password.length > PASSWORD_MAX) return false;
  const parsed = parsePasswordHash(encoded);
  if (!parsed) return false;
  const actual = scryptSync(password, parsed.salt, parsed.dkLen, parsed.params);
  return actual.length === parsed.expected.length && timingSafeEqual(actual, parsed.expected);
}

export async function verifyPasswordAsync(password, encoded) {
  if (typeof password !== 'string' || password.length > PASSWORD_MAX) return false;
  const parsed = parsePasswordHash(encoded);
  if (!parsed) return false;
  const actual = await scryptAsync(password, parsed.salt, parsed.dkLen, parsed.params);
  return actual.length === parsed.expected.length && timingSafeEqual(actual, parsed.expected);
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').trim();
  if (!text || text.length > max) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)) return null;
  return text;
}

// A restore payload is untrusted even after decryption: it is validated field by field and bounded
// before any row is written.
const BACKUP_LIMITS = Object.freeze({
  consultations: 5000, messages: 20000, notes: 20000, notifications: 20000, blocks: 10000,
  labs: 20000, reviews: 20000, followUps: 20000, amendments: 20000, vitals: 20000, documents: 2000,
  legalHolds: 2000, corrections: 20000,
});
const BLOCK_STATES = new Set(['open', 'held', 'booked', 'cancelled']);
const LAB_SOURCES = new Set(['dsq', 'manual']);
const LAB_AVAILABILITY = new Set(['available', 'not-available', 'not-checked']);
const FOLLOW_UP_STATE = new Set(['pending', 'completed', 'cancelled']);

// Local attachments: four browsable formats and plain text. Audio and video are a different product
// with different consent, retention and review obligations, so they are not accepted here at all.
const DOCUMENT_TYPES = Object.freeze({
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'text/plain': 'text',
});
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_DOCUMENTS_PER_CASE = 10;
// Every accepted attachment must fit the encrypted export the pharmacy can actually restore. The
// envelope bound is 4 MiB of plaintext and base64 inflates bytes by ~4/3, so the whole tenant's
// attachments are capped at 2 MiB raw: a further upload is refused BEFORE it is stored instead of
// being accepted into a state that has no supported recovery.
const MAX_DOCUMENT_BYTES_PER_PHARMACY = 2 * 1024 * 1024;
const DOCUMENT_NAME_MAX = 120;
const DOCUMENT_NOTE_MAX = 300;
const CLINICAL_META_LIMITS = { conditions: 20, condition: 60, meds: 2000, interpretation: 4000, initials: 8 };
const CLINICAL_META_DEFAULT = Object.freeze({
  conditions: [], meds: '', interpretation: '', techInitials: '', pharmInitials: '',
  techComplete: false, pharmComplete: false,
  // One plain next step for the selected case, written by the pharmacist. Never a coverage or
  // eligibility outcome.
  nextAction: '',
  // The Framingham table is a transcription, not a validated local model; the pharmacist must opt in
  // per case before a percentage can be produced.
  frsModelAcknowledged: false,
});
const CONSENT_KEYS = ['collection', 'recordRetention', 'deidentifiedAiHelp'];
// Optional patient reason categories stored on the local case. Server-owned: staff may read but never
// rewrite this code, and the clinical-meta save path strips any client-supplied value.
const PL67_INTENT_CODES = ['symptoms', 'prevention', 'chronic-followup', 'renewal', 'adverse-effect', 'administration', 'other', 'unknown'];
// Recorded contact outcomes. A patient-safe projection exposes only the count and the last outcome.
const CONTACT_OUTCOMES = Object.freeze(['reached', 'no-answer', 'voicemail', 'wrong-number']);
const BOOKING_ID = /^[A-Za-z0-9-]{6,64}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const asString = (value, max) => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null);
const asTimestamp = (value) => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null);
const asDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? value : null;
};
const asJsonObject = (value, max) => {
  if (typeof value !== 'string' || value.length > max) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? value : null;
  } catch { return null; }
};
const asJsonArray = (value, max) => {
  if (typeof value !== 'string' || value.length > max) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
};

// Explicit consent is recorded, never implied: each statement is a stored boolean plus the server
// time it was given. A consent object without a timestamp is not evidence and is refused.
function normalizeConsent(value, { at = null, channel = null } = {}) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, code: 'invalid-consent' };
  for (const key of Object.keys(value)) {
    if (!CONSENT_KEYS.includes(key) && key !== 'consentedAt' && key !== 'channel' && key !== 'privacyConsent') {
      return { ok: false, code: 'invalid-consent' };
    }
  }
  for (const key of CONSENT_KEYS) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return { ok: false, code: 'invalid-consent' };
  }
  if (value.channel !== undefined && value.channel !== null && !CHANNELS.includes(value.channel)) {
    return { ok: false, code: 'invalid-consent' };
  }
  const privacy = normalizePrivacyConsent(value.privacyConsent);
  if (!privacy.ok) return { ok: false, code: 'invalid-consent' };
  const consentedAt = at ?? asTimestamp(value.consentedAt);
  if (!consentedAt) return { ok: false, code: 'invalid-consent' };
  return {
    ok: true,
    value: {
      collection: value.collection === true,
      recordRetention: value.recordRetention === true,
      deidentifiedAiHelp: value.deidentifiedAiHelp === true,
      consentedAt,
      channel: CHANNELS.includes(value.channel) ? value.channel : (CHANNELS.includes(channel) ? channel : null),
      ...(privacy.privacyConsent ? { privacyConsent: privacy.privacyConsent } : {}),
    },
  };
}

// The clinical payload is a bounded, known-key object. An unknown key is refused instead of silently
// dropped, so a misspelled field cannot look saved and then vanish from the preview.
export function normalizeClinicalMetaInput(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, code: 'invalid-clinical-meta' };
  // `bpTreatmentStatus` is optional (unanswered is not "untreated"), so it is no longer part of the
  // stored default but stays an accepted key.
  const known = new Set([...Object.keys(CLINICAL_META_DEFAULT), 'smoker', 'bpTreatmentStatus', 'pl67']);
  for (const key of Object.keys(value)) if (!known.has(key)) return { ok: false, code: 'invalid-clinical-meta' };
  const meta = { ...CLINICAL_META_DEFAULT, conditions: [] };
  if (value.conditions !== undefined) {
    if (!Array.isArray(value.conditions) || value.conditions.length > CLINICAL_META_LIMITS.conditions) {
      return { ok: false, code: 'invalid-clinical-meta' };
    }
    for (const entry of value.conditions) {
      const text = cleanText(entry, CLINICAL_META_LIMITS.condition);
      if (!text) return { ok: false, code: 'invalid-clinical-meta' };
      meta.conditions.push(text);
    }
  }
  for (const field of ['meds', 'interpretation']) {
    if (value[field] === undefined) continue;
    if (value[field] === '') { meta[field] = ''; continue; }
    const text = cleanText(value[field], CLINICAL_META_LIMITS[field]);
    if (!text) return { ok: false, code: 'invalid-clinical-meta' };
    meta[field] = text;
  }
  for (const field of ['techInitials', 'pharmInitials']) {
    if (value[field] === undefined) continue;
    const text = String(value[field] ?? '').normalize('NFC').trim().toUpperCase();
    if (!/^[A-Z0-9]{0,8}$/.test(text)) return { ok: false, code: 'invalid-clinical-meta' };
    meta[field] = text;
  }
  for (const field of ['techComplete', 'pharmComplete', 'frsModelAcknowledged']) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'boolean') return { ok: false, code: 'invalid-clinical-meta' };
    meta[field] = value[field];
  }
  if (value.bpTreatmentStatus !== undefined) {
    if (!['yes', 'no'].includes(value.bpTreatmentStatus)) return { ok: false, code: 'invalid-clinical-meta' };
    meta.bpTreatmentStatus = value.bpTreatmentStatus;
  }
  if (value.smoker !== undefined && value.smoker !== null) {
    if (typeof value.smoker !== 'boolean') return { ok: false, code: 'invalid-clinical-meta' };
    meta.smoker = value.smoker;
  }
  if (value.nextAction !== undefined) {
    const text = cleanText(value.nextAction, 200);
    if (!text && value.nextAction !== '') return { ok: false, code: 'invalid-clinical-meta' };
    meta.nextAction = text ?? '';
  }
  // The patient's optional reason category is server-owned evidence. Only the one code is accepted
  // here, and the caller strips any staff-supplied replacement before normalization.
  if (value.pl67 !== undefined) {
    if (value.pl67 === null) {
      meta.pl67 = null;
    } else {
      const worksheet = normalizePl67(value.pl67, value.pl67);
      if (!worksheet.ok) return { ok: false, code: 'invalid-clinical-meta' };
      meta.pl67 = worksheet.value;
    }
  }
  return { ok: true, value: meta };
}

const VITAL_NOTE_MAX = 200;
function normalizeVitalInput({ kind, measuredOn, sbp, dbp, pulse, glycemia, note } = {}) {
  if (!VITAL_KINDS.includes(kind)) return { ok: false, code: 'invalid-vital' };
  const date = asDateOnly(String(measuredOn ?? ''));
  if (!date) return { ok: false, code: 'invalid-vital' };
  const noteText = note === undefined || note === null || note === '' ? null : cleanText(note, VITAL_NOTE_MAX);
  if (note && !noteText) return { ok: false, code: 'invalid-vital' };
  const blank = (value) => value === undefined || value === null || value === '';
  const boundedInt = (value, low, high) => Number.isInteger(Number(value)) && Number(value) >= low && Number(value) <= high;
  if (kind === 'blood-pressure') {
    if (!boundedInt(sbp, 60, 260)) return { ok: false, code: 'invalid-vital' };
    const diastolic = blank(dbp) ? null : Number(dbp);
    if (diastolic !== null && !boundedInt(diastolic, 30, 180)) return { ok: false, code: 'invalid-vital' };
    const pulseValue = blank(pulse) ? null : Number(pulse);
    if (pulseValue !== null && !boundedInt(pulseValue, 20, 250)) return { ok: false, code: 'invalid-vital' };
    return {
      ok: true,
      value: {
        kind, measuredOn: date, sbp: Number(sbp), dbp: diastolic, pulse: pulseValue,
        glycemia: null, note: noteText,
      },
    };
  }
  const value = blank(glycemia) ? Number.NaN : Number(glycemia);
  if (!Number.isFinite(value) || value < 0.5 || value > 50) return { ok: false, code: 'invalid-vital' };
  return { ok: true, value: { kind, measuredOn: date, sbp: null, dbp: null, pulse: null, glycemia: value, note: noteText } };
}

// Magic-byte check: the declared media type must match the bytes. A PDF renamed .png is refused, and
// so is any audio/video container, because those media types are not accepted at all.
function documentMagic(kind, bytes) {
  if (kind === 'pdf') return bytes.subarray(0, 5).toString('latin1') === '%PDF-';
  if (kind === 'png') {
    return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (kind === 'jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (kind === 'webp') {
    return bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
      && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  if (kind === 'text') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return text.length > 0 && !/[\u0000\u0007\u000b\u000c\u001a\u001b]/u.test(text);
    } catch { return false; }
  }
  return false;
}

function decodeDocument({ mimeType, dataBase64 } = {}) {
  const kind = DOCUMENT_TYPES[String(mimeType ?? '')];
  if (!kind) return { ok: false, code: 'document-type-refused' };
  if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/u.test(dataBase64)) return { ok: false, code: 'document-invalid' };
  const bytes = Buffer.from(dataBase64, 'base64');
  // A non-canonical encoding would decode to the same bytes and is refused, so the stored string is
  // exactly the bytes that were validated.
  if (bytes.length === 0 || bytes.toString('base64') !== dataBase64) return { ok: false, code: 'document-invalid' };
  if (bytes.length > MAX_DOCUMENT_BYTES) return { ok: false, code: 'document-too-large' };
  if (!documentMagic(kind, bytes)) return { ok: false, code: 'document-content-refused' };
  return { ok: true, sizeBytes: bytes.length };
}

function normalizeFilename(value) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').replace(/[\\/]/gu, ' ')
    .replace(/\.{2,}/gu, '.').replace(/\s+/gu, ' ').trim();
  if (!text || text.length > DOCUMENT_NAME_MAX || /[\u0000-\u001f\u007f]/u.test(text)) return null;
  return text;
}

function validateBackupRows(data, pharmacyId, rawClinicalMetaById = null) {
  const refuse = () => { throw new Error('backup-invalid'); };
  if (!data || typeof data !== 'object' || Array.isArray(data)) refuse();
  const { consultations, messages, notes, notifications, blocks } = data;
  // Version-1 backups predate the new rows; an absent collection is read as empty, never invented.
  const labs = data.labs ?? [];
  const reviews = data.reviews ?? [];
  const followUps = data.followUps ?? [];
  const amendments = data.amendments ?? [];
  const vitals = data.vitals ?? [];
  const documents = data.documents ?? [];
  if (![consultations, messages, notes, notifications, blocks, labs, reviews, followUps, amendments, vitals, documents].every(Array.isArray)) refuse();
  if (consultations.length > BACKUP_LIMITS.consultations || messages.length > BACKUP_LIMITS.messages
    || notes.length > BACKUP_LIMITS.notes || notifications.length > BACKUP_LIMITS.notifications
    || blocks.length > BACKUP_LIMITS.blocks || labs.length > BACKUP_LIMITS.labs
    || reviews.length > BACKUP_LIMITS.reviews || followUps.length > BACKUP_LIMITS.followUps
    || amendments.length > BACKUP_LIMITS.amendments || vitals.length > BACKUP_LIMITS.vitals
    || documents.length > BACKUP_LIMITS.documents) refuse();
  const ids = new Set();
  const rows = consultations.map((row) => {
    if (!row || typeof row !== 'object') refuse();
    const id = asString(row.id, 64);
    if (!id || ids.has(id)) refuse();
    ids.add(id);
    if (row.pharmacy_id !== pharmacyId || !STATUSES.includes(row.status) || !isLocale(row.locale)) refuse();
    if (!asString(row.account_id, 64) || !Number.isInteger(row.revision) || row.revision < 0) refuse();
    if (row.follow_up !== 0 && row.follow_up !== 1) refuse();
    const kind = row.kind ?? 'consultation';
    if (!CASE_KINDS.includes(kind)) refuse();
    const formVersion = row.form_version ?? FORM_VERSIONS[kind];
    if (formVersion !== FORM_VERSIONS[kind]) refuse();
    const publicAnswers = asJsonObject(row.public_answers, 65536);
    const privateAnswers = asJsonObject(row.private_answers, 65536);
    const summary = row.summary === null ? null : asJsonObject(row.summary, 65536);
    const transcriptFlags = row.transcript_flags === null ? null : asJsonObject(row.transcript_flags, 16384);
    if (!publicAnswers || !privateAnswers) refuse();
    if ((summary === null && row.summary !== null) || (transcriptFlags === null && row.transcript_flags !== null)) refuse();
    if (!asTimestamp(row.created_at) || !asTimestamp(row.updated_at)) refuse();
    const finalComment = row.final_comment === null || row.final_comment === undefined
      ? null : asString(row.final_comment, 1000);
    if (finalComment === null && row.final_comment !== null && row.final_comment !== undefined) refuse();
    const originalPublic = row.original_public_answers === null || row.original_public_answers === undefined
      ? null : asJsonObject(row.original_public_answers, 65536);
    const originalPrivate = row.original_private_answers === null || row.original_private_answers === undefined
      ? null : asJsonObject(row.original_private_answers, 65536);
    const baselinePublic = row.baseline_public_answers === null || row.baseline_public_answers === undefined
      ? null : asJsonObject(row.baseline_public_answers, 65536);
    const baselinePrivate = row.baseline_private_answers === null || row.baseline_private_answers === undefined
      ? null : asJsonObject(row.baseline_private_answers, 65536);
    const submittedPublic = row.submitted_public_answers === null || row.submitted_public_answers === undefined
      ? null : asJsonObject(row.submitted_public_answers, 65536);
    const submittedPrivate = row.submitted_private_answers === null || row.submitted_private_answers === undefined
      ? null : asJsonObject(row.submitted_private_answers, 65536);
    if (row.original_public_answers != null && !originalPublic) refuse();
    if (row.original_private_answers != null && !originalPrivate) refuse();
    if ((originalPublic === null) !== (originalPrivate === null)) refuse();
    if ((baselinePublic === null) !== (baselinePrivate === null)) refuse();
    if ((submittedPublic === null) !== (submittedPrivate === null)) refuse();
    if (row.erased_at !== null && row.erased_at !== undefined && !asTimestamp(row.erased_at)) refuse();
    const originalSource = row.original_source ?? null;
    if (originalSource !== null && !['patient-submission', 'pre-assist-baseline', 'public-intake', 'staff-assisted-submission'].includes(originalSource)) refuse();
    const assistedBy = row.assisted_by === null || row.assisted_by === undefined
      ? null : asString(row.assisted_by, 60);
    if (assistedBy === null && row.assisted_by !== null && row.assisted_by !== undefined) refuse();
    const assistedAt = row.assisted_at === null || row.assisted_at === undefined
      ? null : asTimestamp(row.assisted_at);
    if (assistedAt === null && row.assisted_at !== null && row.assisted_at !== undefined) refuse();
    if ((assistedBy === null) !== (assistedAt === null)) refuse();
    if (originalSource === 'staff-assisted-submission' && assistedBy === null) refuse();
    // The submission ledger identity is one exact operation. A present value must match the canonical
    // contract exactly: silently coercing or nulling an accepted id would let a restore and a replay
    // commit the same operation twice. Missing/null stays a genuine legacy ambiguity.
    const submissionId = row.submission_id === null || row.submission_id === undefined
      ? null : (isSubmissionId(row.submission_id) ? row.submission_id : null);
    if (submissionId === null && row.submission_id !== null && row.submission_id !== undefined) refuse();
    const submissionHash = row.submission_hash === null || row.submission_hash === undefined
      ? null : (isSubmissionHash(row.submission_hash) ? row.submission_hash : null);
    if (submissionHash === null && row.submission_hash !== null && row.submission_hash !== undefined) refuse();
    // The ledger always records the id and its canonical payload hash together.
    if ((submissionId === null) !== (submissionHash === null)) refuse();
    // The originating public-intake case binds that exact operation to one case. It is only meaningful
    // on a recorded public-intake submission; an origin without one is a corrupt binding, not a legacy
    // row, and is refused rather than restored as a guessing surface.
    const intakeCaseId = row.intake_case_id === null || row.intake_case_id === undefined
      ? null : (typeof row.intake_case_id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(row.intake_case_id)
        ? row.intake_case_id : null);
    if (intakeCaseId === null && row.intake_case_id !== null && row.intake_case_id !== undefined) refuse();
    if (intakeCaseId !== null && (originalSource !== 'public-intake' || submissionId === null)) refuse();
    // Version 8 adds the channel, the explicit consent record and the clinical payload. A row written
    // by an older version reads as `web` with no consent/meta, and is never guessed at.
    const channel = row.channel ?? 'web';
    if (!CHANNELS.includes(channel)) refuse();
    let consentJson = null;
    if (row.consent_json !== null && row.consent_json !== undefined) {
      const parsed = asJsonObject(row.consent_json, 2048);
      if (!parsed) refuse();
      const consent = normalizeConsent(JSON.parse(parsed));
      if (!consent.ok) refuse();
      consentJson = JSON.stringify(consent.value);
    }
    let clinicalMetaJson = null;
    if (row.clinical_meta_json !== null && row.clinical_meta_json !== undefined) {
      const parsed = asJsonObject(row.clinical_meta_json, 65536);
      if (!parsed) refuse();
      const rawMeta = JSON.parse(parsed);
      const meta = normalizeClinicalMetaInput(rawMeta);
      if (!meta.ok) refuse();
      if (rawClinicalMetaById && canonicalJson(rawMeta) !== canonicalJson(meta.value)) {
        rawClinicalMetaById.set(id, rawMeta);
      }
      clinicalMetaJson = JSON.stringify(meta.value);
    }
    const patientId = row.patient_id === null || row.patient_id === undefined
      ? newPatientId(id) : (PATIENT_ID.test(String(row.patient_id)) ? String(row.patient_id) : null);
    if (patientId === null) refuse();
    // Version 11 care-responsibility facts. An older backup carries none and restores as unassigned;
    // a present value is validated exactly rather than coerced.
    const assignedTo = row.assigned_to === null || row.assigned_to === undefined
      ? null : asString(row.assigned_to, 60);
    if (assignedTo === null && row.assigned_to !== null && row.assigned_to !== undefined) refuse();
    const assignedAt = row.assigned_at === null || row.assigned_at === undefined
      ? null : asTimestamp(row.assigned_at);
    if (assignedAt === null && row.assigned_at !== null && row.assigned_at !== undefined) refuse();
    if ((assignedTo === null) !== (assignedAt === null)) refuse();
    const closureKind = row.closure_kind === null || row.closure_kind === undefined
      ? null : row.closure_kind;
    if (closureKind !== null && !['clinical', 'administrative'].includes(closureKind)) refuse();
    let contactAttemptsJson = null;
    if (row.contact_attempts_json !== null && row.contact_attempts_json !== undefined) {
      const parsed = asJsonArray(row.contact_attempts_json, 8192);
      if (!parsed || parsed.length > 50) refuse();
      for (const attempt of parsed) {
        if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) refuse();
        if (!CONTACT_OUTCOMES.includes(attempt.outcome) || !asTimestamp(attempt.at)) refuse();
        if (attempt.note !== null && attempt.note !== undefined
          && (typeof attempt.note !== 'string' || attempt.note.length > 500)) refuse();
        if (attempt.actor !== null && attempt.actor !== undefined
          && (typeof attempt.actor !== 'string' || attempt.actor.length > 60)) refuse();
      }
      contactAttemptsJson = JSON.stringify(parsed.map((attempt) => ({
        outcome: attempt.outcome, note: attempt.note ?? null, actor: attempt.actor ?? null, at: attempt.at,
      })));
    }
    const urgency = row.urgency === null || row.urgency === undefined ? 'non-urgent' : row.urgency;
    if (!URGENCIES.includes(urgency)) refuse();
    let workflowStepsJson = null;
    if (row.workflow_steps_json !== null && row.workflow_steps_json !== undefined) {
      const parsedSteps = asJsonObject(row.workflow_steps_json, 2048);
      if (!parsedSteps) refuse();
      const stepObj = JSON.parse(parsedSteps);
      for (const [stepKey, stepVal] of Object.entries(stepObj)) {
        if (!WORKFLOW_STEP_IDS.includes(stepKey) || typeof stepVal !== 'boolean') refuse();
      }
      workflowStepsJson = JSON.stringify(stepObj);
    }
    return {
      id, account_id: row.account_id, pharmacy_id: pharmacyId, status: row.status, locale: row.locale,
      revision: row.revision, public_answers: publicAnswers, private_answers: privateAnswers,
      summary, submission_id: submissionId,
      submission_hash: submissionHash, transcript_flags: transcriptFlags,
      created_at: row.created_at, updated_at: row.updated_at,
      submitted_at: row.submitted_at === null ? null : asTimestamp(row.submitted_at),
      completed_at: row.completed_at === null ? null : asTimestamp(row.completed_at),
      follow_up: row.follow_up, kind, form_version: formVersion, final_comment: finalComment,
      hidden_at: row.hidden_at === null || row.hidden_at === undefined ? null : asTimestamp(row.hidden_at),
      original_public_answers: originalPublic, original_private_answers: originalPrivate,
      original_source: originalSource,
      baseline_public_answers: baselinePublic, baseline_private_answers: baselinePrivate,
      baseline_captured_at: row.baseline_captured_at === null || row.baseline_captured_at === undefined
        ? null : asTimestamp(row.baseline_captured_at),
      submitted_public_answers: submittedPublic, submitted_private_answers: submittedPrivate,
      intake_case_id: intakeCaseId,
      channel, urgency, workflow_steps_json: workflowStepsJson,
      consent_json: consentJson, clinical_meta_json: clinicalMetaJson, patient_id: patientId,
      assisted_by: assistedBy, assisted_at: assistedAt,
      assigned_to: assignedTo, assigned_at: assignedAt, closure_kind: closureKind,
      contact_attempts_json: contactAttemptsJson,
      // The erasure tombstone travels with the backup: a restored dossier is still erased.
      erased_at: row.erased_at === null || row.erased_at === undefined ? null : asTimestamp(row.erased_at),
    };
  });
  const messageRows = messages.map((row) => {
    if (!row || typeof row !== 'object' || !ids.has(row.consultation_id)) refuse();
    if (row.role !== 'assistant' && row.role !== 'patient') refuse();
    if (!isLocale(row.locale) || !asString(row.content, 8000) || !asTimestamp(row.created_at)) refuse();
    return {
      consultation_id: row.consultation_id, role: row.role, locale: row.locale,
      content: row.content, created_at: row.created_at,
    };
  });
  const noteRows = notes.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    if (!asString(row.staff_user, 60) || !asString(row.body, 4000) || !asTimestamp(row.created_at)) refuse();
    return {
      consultation_id: row.consultation_id, staff_user: row.staff_user,
      pharmacy_id: pharmacyId, body: row.body, created_at: row.created_at,
    };
  });
  const notificationRows = notifications.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    if (row.audience !== 'staff' && row.audience !== 'patient') refuse();
    if (!asString(row.kind, 40) || !asJsonObject(row.payload_json, 16384) || !asTimestamp(row.created_at)) refuse();
    if (row.read_at !== null && !asTimestamp(row.read_at)) refuse();
    return {
      audience: row.audience, pharmacy_id: pharmacyId, consultation_id: row.consultation_id,
      kind: row.kind, payload_json: row.payload_json, created_at: row.created_at, read_at: row.read_at,
    };
  });
  const followUpIds = new Set();
  const followUpRows = followUps.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || followUpIds.has(id) || !FOLLOW_UP_STATE.has(row.status)) refuse();
    followUpIds.add(id);
    if (!Number.isInteger(row.revision) || row.revision < 0) refuse();
    if (!FOLLOW_UP_PRIORITIES.includes(row.priority)) refuse();
    if (row.due_on !== null && row.due_on !== undefined && !asDateOnly(row.due_on)) refuse();
    if (!asString(row.created_by, 60) || !asTimestamp(row.created_at) || !asTimestamp(row.updated_at)) refuse();
    if (row.note !== null && row.note !== undefined && typeof row.note !== 'string') refuse();
    if (row.note && row.note.length > 4000) refuse();
    const followUrgency = row.urgency === null || row.urgency === undefined ? 'non-urgent' : row.urgency;
    if (!URGENCIES.includes(followUrgency)) refuse();
    const boundedText = (val, max) => (val === null || val === undefined ? null : asString(val, max));
    const boundedInt = (val, min, max) => (val === null || val === undefined ? null : (Number.isInteger(val) && val >= min && val <= max ? val : null));
    const checkStr = (val, max) => { if (val !== null && val !== undefined && boundedText(val, max) === null) refuse(); return boundedText(val, max); };
    const checkInt = (val, min, max) => { if (val !== null && val !== undefined && boundedInt(val, min, max) === null) refuse(); return boundedInt(val, min, max); };
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId, status: row.status,
      due_on: row.due_on ?? null, priority: row.priority, note: row.note ?? null, revision: row.revision,
      created_by: row.created_by, created_at: row.created_at, updated_at: row.updated_at,
      completed_at: row.completed_at ?? null, cancelled_at: row.cancelled_at ?? null,
      legacy: row.legacy ? 1 : 0,
      rx_number: checkStr(row.rx_number, 64),
      rx_ref: checkStr(row.rx_ref, 64),
      act_type: checkStr(row.act_type, 120),
      interval_days: checkInt(row.interval_days, 1, 365),
      planned_count: checkInt(row.planned_count, 1, 12),
      occurrence_index: checkInt(row.occurrence_index, 1, 12),
      initials: checkStr(row.initials, 16),
      patient_first_name: checkStr(row.patient_first_name, 60),
      patient_last_name: checkStr(row.patient_last_name, 60),
      patient_phone: checkStr(row.patient_phone, 40),
      patient_ramq: checkStr(row.patient_ramq, 14),
      urgency: followUrgency,
      scheduled_at: row.scheduled_at === null || row.scheduled_at === undefined
        ? null : (Number.isSafeInteger(row.scheduled_at) && row.scheduled_at > 0 ? row.scheduled_at : refuse()),
    };
  });
  const labIds = new Set();
  const labRows = labs.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || labIds.has(id)) refuse();
    labIds.add(id);
    if (!asString(row.analyte, 80) || !LAB_SOURCES.has(row.source) || !LAB_AVAILABILITY.has(row.availability)) refuse();
    if (row.availability === 'available' ? !asString(row.value, 80) : !(row.value === null || row.value === undefined)) refuse();
    if (row.value && row.value.length > 80) refuse();
    if (row.unit !== null && row.unit !== undefined && (typeof row.unit !== 'string' || row.unit.length > 20)) refuse();
    if (row.collected_on !== null && row.collected_on !== undefined && !asDateOnly(row.collected_on)) refuse();
    if (row.reference_range !== null && row.reference_range !== undefined
      && (typeof row.reference_range !== 'string' || row.reference_range.length > 80)) refuse();
    if (row.note !== null && row.note !== undefined && (typeof row.note !== 'string' || row.note.length > 2000)) refuse();
    if (!asString(row.actor, 60) || !asTimestamp(row.created_at)) refuse();
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId, analyte: row.analyte,
      value: row.value ?? null, unit: row.unit ?? null, collected_on: row.collected_on ?? null,
      reference_range: row.reference_range ?? null, source: row.source, availability: row.availability,
      note: row.note ?? null, actor: row.actor, created_at: row.created_at,
    };
  });
  const reviewIds = new Set();
  const reviewRows = reviews.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || reviewIds.has(id)) refuse();
    reviewIds.add(id);
    if (!asString(row.reviewer, 60) || row.role !== 'pharmacist' || !/^[a-f0-9]{64}$/.test(String(row.digest ?? ''))) refuse();
    if (!Number.isInteger(row.revision) || row.revision < 0 || !asTimestamp(row.created_at)) refuse();
    if (row.superseded_at !== null && row.superseded_at !== undefined && !asTimestamp(row.superseded_at)) refuse();
    const digestVersion = row.digest_version === null || row.digest_version === undefined
      ? 1 : Number(row.digest_version);
    if (![1, 2].includes(digestVersion)) refuse();
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId, reviewer: row.reviewer,
      role: row.role, digest: row.digest, digest_version: digestVersion,
      revision: row.revision, created_at: row.created_at,
      superseded_at: row.superseded_at ?? null, superseded_reason: row.superseded_reason ?? null,
    };
  });
  const blockIds = new Set();
  const blockRows = blocks.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId) refuse();
    const id = asString(row.id, 64);
    if (!id || blockIds.has(id) || !BLOCK_STATES.has(row.state)) refuse();
    blockIds.add(id);
    if (!Number.isSafeInteger(row.starts_at) || !Number.isInteger(row.revision)) refuse();
    if (row.consultation_id !== null && !ids.has(row.consultation_id)) refuse();
    if (row.follow_up_id !== null && row.follow_up_id !== undefined && !followUpIds.has(row.follow_up_id)) refuse();
    if (row.consultation_id && row.follow_up_id) refuse();
    if (!asString(row.created_by, 60) || !asTimestamp(row.created_at) || !asTimestamp(row.updated_at)) refuse();
    if (row.hold_expires_at !== null && !Number.isSafeInteger(row.hold_expires_at)) refuse();
    return {
      id, pharmacy_id: pharmacyId, starts_at: row.starts_at, state: row.state,
      consultation_id: row.consultation_id, follow_up_id: row.follow_up_id ?? null,
      hold_expires_at: row.hold_expires_at,
      created_by: row.created_by, created_at: row.created_at, updated_at: row.updated_at,
      revision: row.revision,
    };
  });
  const amendmentIds = new Set();
  const amendmentRows = amendments.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || amendmentIds.has(id)) refuse();
    amendmentIds.add(id);
    if (!asString(row.actor, 60) || !asString(row.operation_id, 64) || !/^[a-f0-9]{64}$/.test(String(row.binding_hash ?? ''))) refuse();
    if (!Number.isInteger(row.base_revision) || !Number.isInteger(row.resulting_revision)
      || row.resulting_revision <= row.base_revision) refuse();
    if (!asJsonObject(row.public_answers, 65536) || !asJsonObject(row.private_answers, 65536)) refuse();
    if (row.comment !== null && row.comment !== undefined
      && (typeof row.comment !== 'string' || row.comment.length > 1000)) refuse();
    if (!asTimestamp(row.created_at)) refuse();
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId, actor: row.actor,
      comment: row.comment ?? null,
      base_revision: row.base_revision, resulting_revision: row.resulting_revision,
      operation_id: row.operation_id, binding_hash: row.binding_hash,
      public_answers: row.public_answers, private_answers: row.private_answers, created_at: row.created_at,
    };
  });
  // Vital signs and attachments are validated exactly like the live write path before any row is
  // written: a restored document must still decode, match its declared media type and respect the
  // per-file bound.
  const vitalIds = new Set();
  const vitalRows = vitals.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || vitalIds.has(id)) refuse();
    vitalIds.add(id);
    const normalized = normalizeVitalInput({
      kind: row.kind, measuredOn: row.measured_on, sbp: row.sbp, dbp: row.dbp, pulse: row.pulse,
      glycemia: row.glycemia, note: row.note,
    });
    if (!normalized.ok) refuse();
    if (!asString(row.actor, 60) || !asTimestamp(row.created_at)) refuse();
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId,
      kind: normalized.value.kind, measured_on: normalized.value.measuredOn,
      sbp: normalized.value.sbp, dbp: normalized.value.dbp, pulse: normalized.value.pulse,
      glycemia: normalized.value.glycemia, note: normalized.value.note,
      actor: row.actor, created_at: row.created_at,
    };
  });
  const documentIds = new Set();
  const documentRows = documents.map((row) => {
    if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId || !ids.has(row.consultation_id)) refuse();
    const id = asString(row.id, 64);
    if (!id || documentIds.has(id)) refuse();
    documentIds.add(id);
    const filename = normalizeFilename(row.filename);
    if (!filename) refuse();
    const decoded = decodeDocument({ mimeType: row.mime_type, dataBase64: row.data_base64 });
    if (!decoded.ok) refuse();
    if (!Number.isInteger(row.size_bytes) || row.size_bytes !== decoded.sizeBytes) refuse();
    if (row.context_note !== null && row.context_note !== undefined
      && (typeof row.context_note !== 'string' || !cleanText(row.context_note, DOCUMENT_NOTE_MAX))) refuse();
    if (!asString(row.actor, 60) || !asTimestamp(row.created_at)) refuse();
    return {
      id, consultation_id: row.consultation_id, pharmacy_id: pharmacyId, filename,
      mime_type: row.mime_type, size_bytes: row.size_bytes, context_note: row.context_note ?? null,
      data_base64: row.data_base64, actor: row.actor, created_at: row.created_at,
    };
  });
  // Local staff authentication travels with the pharmacy's encrypted backup so a restore returns a
  // usable, correctly scoped auth state without a central service. An absent block is a backup made
  // before this field existed: existing local auth is left untouched, never invented or cleared.
  let staffRows = null;
  if (data.staff !== undefined && data.staff !== null) {
    const staff = data.staff;
    if (!staff || typeof staff !== 'object' || Array.isArray(staff)) refuse();
    if (!Array.isArray(staff.credentials) || staff.credentials.length > 500) refuse();
    const names = new Set();
    const credentials = staff.credentials.map((row) => {
      if (!row || typeof row !== 'object') refuse();
      const username = asString(row.username, 60);
      if (!username || names.has(username)) refuse();
      names.add(username);
      if (row.password_hash !== null && row.password_hash !== undefined) {
        const rawHash = String(row.password_hash);
        const parsedHash = parsePasswordHash(rawHash);
        if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(rawHash) && !parsedHash?.selfDescribing) refuse();
      }
      if (row.role !== null && row.role !== undefined && row.role !== 'pharmacist') refuse();
      if (row.disabled_at !== null && row.disabled_at !== undefined && !asTimestamp(row.disabled_at)) refuse();
      if (!Number.isInteger(row.session_epoch) || row.session_epoch < 0) refuse();
      if (!asTimestamp(row.updated_at)) refuse();
      return {
        username, password_hash: row.password_hash ?? null, role: row.role ?? null,
        disabled_at: row.disabled_at ?? null, session_epoch: row.session_epoch, updated_at: row.updated_at,
      };
    });
    let recovery = null;
    if (staff.recovery !== null && staff.recovery !== undefined) {
      if (!staff.recovery || typeof staff.recovery !== 'object' || Array.isArray(staff.recovery)) refuse();
      {
        const rawRecovery = String(staff.recovery.credential_hash ?? '');
        const parsedRecovery = parsePasswordHash(rawRecovery);
        if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(rawRecovery) && !parsedRecovery?.selfDescribing) refuse();
      }
      if (!asTimestamp(staff.recovery.created_at)) refuse();
      if (staff.recovery.used_at !== null && staff.recovery.used_at !== undefined
        && !asTimestamp(staff.recovery.used_at)) refuse();
      recovery = {
        credential_hash: staff.recovery.credential_hash,
        created_at: staff.recovery.created_at,
        used_at: staff.recovery.used_at ?? null,
      };
    }
    staffRows = { credentials, recovery };
  }
  // Legal holds and correction annotations are safety-relevant rows. `undefined` means an older backup
  // and is preserved as such, so a restore never deletes current holds or annotations.
  let legalHoldRows;
  if (data.legalHolds !== undefined) {
    if (!Array.isArray(data.legalHolds) || data.legalHolds.length > BACKUP_LIMITS.legalHolds) refuse();
    legalHoldRows = data.legalHolds.map((row) => {
      if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId) refuse();
      const id = asString(row.id, 64);
      if (!id) refuse();
      const consultationId = row.consultation_id === null || row.consultation_id === undefined
        ? null : asString(row.consultation_id, 64);
      if (consultationId === null && row.consultation_id !== null && row.consultation_id !== undefined) refuse();
      if (consultationId !== null && !ids.has(consultationId)) refuse();
      const patientId = row.patient_id === null || row.patient_id === undefined
        ? null : (PATIENT_ID.test(String(row.patient_id)) ? String(row.patient_id) : null);
      if (patientId === null && row.patient_id !== null && row.patient_id !== undefined) refuse();
      if (patientId === null && consultationId === null) refuse();
      if (!asString(row.reason, 500) || !asString(row.placed_by, 60) || !asTimestamp(row.placed_at)) refuse();
      const releasedAt = row.released_at === null || row.released_at === undefined ? null : asTimestamp(row.released_at);
      if (releasedAt === null && row.released_at !== null && row.released_at !== undefined) refuse();
      const releasedBy = row.released_by === null || row.released_by === undefined ? null : asString(row.released_by, 60);
      if (releasedBy === null && row.released_by !== null && row.released_by !== undefined) refuse();
      return {
        id, pharmacy_id: pharmacyId, consultation_id: consultationId, patient_id: patientId,
        reason: row.reason, placed_by: row.placed_by, placed_at: row.placed_at,
        released_at: releasedAt, released_by: releasedBy,
      };
    });
    if (new Set(legalHoldRows.map((row) => row.id)).size !== legalHoldRows.length) refuse();
  }
  let correctionRows;
  if (data.corrections !== undefined) {
    if (!Array.isArray(data.corrections) || data.corrections.length > BACKUP_LIMITS.corrections) refuse();
    correctionRows = data.corrections.map((row) => {
      if (!row || typeof row !== 'object' || row.pharmacy_id !== pharmacyId) refuse();
      const id = asString(row.id, 64);
      const consultationId = asString(row.consultation_id, 64);
      if (!id || !consultationId || !ids.has(consultationId)) refuse();
      if (!asString(row.note, 2000) || !asString(row.actor, 60) || !asTimestamp(row.created_at)) refuse();
      const patientId = row.patient_id === null || row.patient_id === undefined
        ? null : (PATIENT_ID.test(String(row.patient_id)) ? String(row.patient_id) : null);
      if (patientId === null && row.patient_id !== null && row.patient_id !== undefined) refuse();
      return {
        id, pharmacy_id: pharmacyId, consultation_id: consultationId, patient_id: patientId,
        note: row.note, actor: row.actor, created_at: row.created_at,
      };
    });
    if (new Set(correctionRows.map((row) => row.id)).size !== correctionRows.length) refuse();
  }
  let openingHours;
  if (data.openingHours !== undefined && data.openingHours !== null) {
    const parsedHours = normalizeOpeningHours(data.openingHours);
    if (!parsedHours.ok) refuse();
    openingHours = parsedHours.value;
  }
  return {
    consultations: rows, messages: messageRows, notes: noteRows,
    notifications: notificationRows, blocks: blockRows,
    labs: labRows, reviews: reviewRows, followUps: followUpRows, amendments: amendmentRows,
    vitals: vitalRows, documents: documentRows,
    staff: staffRows, legalHolds: legalHoldRows, corrections: correctionRows,
    ...(openingHours !== undefined ? { openingHours } : {}),
  };
}


export function createConsultationService({
  store, now = () => new Date(), randomBytes = nodeRandomBytes,
  sessionTtlMs = SESSION_TTL, resetTtlMs = RESET_TTL,
  assistantTransport = null, assistant = null,
  environment = DEFAULT_ENVIRONMENT,
  backupKey = null, backupDir = null,
  backupSync = null,
  // Trusted clinical-role mapping for restoring attestations: (username, pharmacyId) => role|null.
  // Imported logins are not qualified by default; tests inject a synthetic mapping.
  staffRoleResolver = () => null,
} = {}) {
  if (!store || typeof store.tx !== 'function') throw new Error('Persistent store required');
  if (!Number.isInteger(sessionTtlMs) || sessionTtlMs < 60_000) throw new Error('Invalid session TTL');
  if (!Number.isInteger(resetTtlMs) || resetTtlMs < 60_000) throw new Error('Invalid reset TTL');
  if (backupKey !== null && (!Buffer.isBuffer(backupKey) || backupKey.length !== 32)) {
    throw new Error('Invalid consultation backup key');
  }
  if (backupKey !== null && (typeof backupDir !== 'string' || !backupDir)) {
    throw new Error('Consultation backup directory required with a key');
  }
  // A directly constructed service cannot bypass the environment gate. `clinical` is refused even with
  // otherwise complete assistant configuration, and the ambient `AIPHARM_ENV` must agree with the
  // explicit constructor value so a config typo cannot be silently ignored.
  const environmentName = resolveNonclinicalEnvironment({
    configured: environment, fromEnv: process.env.AIPHARM_ENV,
  });
  // AI stays off unless an explicit, validated opt-in is supplied. In C1 even a complete opt-in is not
  // sufficient for an external endpoint: only a transport minted by the module's test factory may be
  // used. A built-in live-fetch adapter is refused by the same rule.
  const assistantAuthorization = validateAiProcessor(assistant);
  if (assistantAuthorization && !isTestAssistantTransport(assistantTransport)) {
    throw new Error('ai-external-provider-disabled');
  }
  const apiKey = assistantAuthorization ? assistantAuthorization.key : null;

  const stamp = () => now().toISOString();
  const secret = () => randomBytes(32).toString('base64url');
  const expires = (ms) => new Date(now().getTime() + ms).toISOString();
  const status = () => assistantStatus({ apiKey });

  function validatePassword(password) {
    if (typeof password !== 'string') return 'weak-password';
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return 'weak-password';
    return null;
  }

  function accountView(account) {
    return {
      locale: account.locale, email: account.emailNormalized,
      notifyEmail: account.notifyEmail ?? null,
      notifyEmailVerified: Boolean(account.notifyEmailVerifiedAt),
      // No mailer exists: this is a capability state, never a "sent" claim.
      emailDelivery: 'unconfigured',
    };
  }

  function setNotifyEmail({ accountId, email } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    const normalized = normalizeEmail(email);
    if (!normalized) return fail('invalid-email');
    if (!store.setNotifyEmail(accountId, normalized)) return fail('account-not-found');
    return {
      ok: true, notifyEmail: normalized, notifyEmailVerified: false, emailDelivery: 'unconfigured',
    };
  }

  function openSession(account) {
    const token = secret();
    const session = {
      id: randomUUID(), accountId: account.id, tokenHash: sha256(token),
      csrf: randomBytes(18).toString('base64url'), createdAt: stamp(), expiresAt: expires(sessionTtlMs),
    };
    store.insertPatientSession(session);
    return { ok: true, token, csrf: session.csrf, account: accountView(account) };
  }

  // ---- accounts ----
  function register({ email, password, locale } = {}) {
    const normalized = normalizeEmail(email);
    if (!normalized) return fail('invalid-email');
    const weak = validatePassword(password);
    if (weak) return fail(weak);
    if (!isLocale(locale)) return fail('invalid-locale');
    if (store.findAccountByEmail(normalized)) {
      verifyPassword(password, TIMING_PARITY_HASH);
      return fail('registration-refused');
    }
    const account = {
      id: randomUUID(), emailNormalized: normalized, passwordHash: hashPassword(password),
      locale, createdAt: stamp(),
    };
    return store.tx(() => {
      try {
        store.insertAccount(account);
      } catch (error) {
        if (/UNIQUE/i.test(String(error?.message || ''))) return fail('registration-refused');
        throw error;
      }
      return openSession(account);
    });
  }

  async function registerAsync({ email, password, locale } = {}) {
    const normalized = normalizeEmail(email);
    if (!normalized) return fail('invalid-email');
    const weak = validatePassword(password);
    if (weak) return fail(weak);
    if (!isLocale(locale)) return fail('invalid-locale');
    if (store.findAccountByEmail(normalized)) {
      await verifyPasswordAsync(password, TIMING_PARITY_HASH);
      return fail('registration-refused');
    }
    const passwordHash = await hashPasswordAsync(password);
    const account = {
      id: randomUUID(), emailNormalized: normalized, passwordHash,
      locale, createdAt: stamp(),
    };
    return store.tx(() => {
      try {
        store.insertAccount(account);
      } catch (error) {
        if (/UNIQUE/i.test(String(error?.message || ''))) return fail('registration-refused');
        throw error;
      }
      return openSession(account);
    });
  }

  function login({ email, password } = {}) {
    const normalized = normalizeEmail(email);
    if (!normalized) return fail('invalid-credentials');
    if (typeof password !== 'string' || password.length > PASSWORD_MAX) return fail('invalid-credentials');
    const account = store.findAccountByEmail(normalized);
    // Timing parity: a miss runs the same scrypt verification as a wrong password, so the identical
    // 401 does not reveal whether the account exists.
    if (!account || account.disabledAt) {
      verifyPassword(password, TIMING_PARITY_HASH);
      return fail('invalid-credentials');
    }
    if (!verifyPassword(password, account.passwordHash)) return fail('invalid-credentials');
    if (!String(account.passwordHash || '').startsWith('scrypt$')) {
      store.setAccountPassword(account.id, hashPassword(password));
    }
    return openSession(account);
  }

  async function loginAsync({ email, password } = {}) {
    const normalized = normalizeEmail(email);
    if (!normalized) return fail('invalid-credentials');
    if (typeof password !== 'string' || password.length > PASSWORD_MAX) return fail('invalid-credentials');
    const account = store.findAccountByEmail(normalized);
    if (!account || account.disabledAt) {
      await verifyPasswordAsync(password, TIMING_PARITY_HASH);
      return fail('invalid-credentials');
    }
    if (!(await verifyPasswordAsync(password, account.passwordHash))) return fail('invalid-credentials');
    if (!String(account.passwordHash || '').startsWith('scrypt$')) {
      const upgraded = await hashPasswordAsync(password);
      store.setAccountPassword(account.id, upgraded);
    }
    return openSession(account);
  }

  function sessionFromToken(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const session = store.findPatientSessionByHash(sha256(token));
    if (!session || session.revokedAt || now().getTime() >= Date.parse(session.expiresAt)) return null;
    const account = store.getAccount(session.accountId);
    if (!account || account.disabledAt) return null;
    return { session, account };
  }

  function logout({ session } = {}) {
    if (!session) return fail('unauthenticated');
    store.revokePatientSession(session.id, stamp());
    return { ok: true };
  }

  // No mailer is configured. The HTTP endpoint refuses explicitly and never creates or echoes a token.
  function requestReset() {
    return fail('mail-unavailable');
  }

  // Used by tests and by a future mailer integration; never exposed over HTTP while mail is absent.
  function issueResetToken({ accountId } = {}) {
    const account = store.getAccount(String(accountId ?? ''));
    if (!account || account.disabledAt) return fail('account-not-found');
    const token = secret();
    const record = {
      id: randomUUID(), accountId: account.id, tokenHash: sha256(token),
      createdAt: stamp(), expiresAt: expires(resetTtlMs),
    };
    store.insertResetToken(record);
    return { ok: true, token, expiresAt: record.expiresAt };
  }

  function resetPassword({ token, password } = {}) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return fail('reset-invalid');
    const weak = validatePassword(password);
    if (weak) return fail(weak);
    return store.tx(() => {
      const record = store.findResetTokenByHash(sha256(token));
      if (!record || record.usedAt || now().getTime() >= Date.parse(record.expiresAt)) return fail('reset-invalid');
      if (!store.consumeResetToken(record.id, stamp())) return fail('reset-invalid');
      store.setAccountPassword(record.accountId, hashPassword(password));
      // A password reset invalidates every existing patient session for that account.
      store.revokePatientSessionsForAccount(record.accountId, stamp());
      return { ok: true };
    });
  }

  // ---- consultations ----
  function listPharmacies() {
    return { ok: true, pharmacies: store.listPharmacies() };
  }

  function patientConsultationView(consultation, { booking = null, unread = 0 } = {}) {
    return {
      id: consultation.id, status: consultation.status, locale: consultation.locale,
      revision: consultation.revision, pharmacyId: consultation.pharmacyId,
      kind: consultation.kind, formVersion: consultation.formVersion,
      channel: consultation.channel ?? 'web', consent: consultation.consent ?? null,
      publicAnswers: consultation.publicAnswers, privateAnswers: consultation.privateAnswers,
      summary: consultation.summary, submittedAt: consultation.submittedAt,
      completedAt: consultation.completedAt, followUp: consultation.followUp,
      finalComment: consultation.finalComment ?? '',
      amended: Boolean(consultation.originalPublicAnswers),
      updatedAt: consultation.updatedAt,
      redFlags: consultation.transcriptFlags?.redFlags ?? [],
      complete: consultation.transcriptFlags?.complete === true,
      phase: consultation.transcriptFlags?.phase ?? 'questioning',
      requestedHuman: Boolean(consultation.transcriptFlags?.requestedHuman),
      booking: booking ? blockView(booking) : null,
      unread,
      submissionId: consultation.status === 'submitted' || consultation.status === 'completed'
        ? consultation.submissionId : null,
    };
  }

  // A bounded, single-line patient identity for the authenticated staff worklist. This is staff-only
  // data on a tenant-scoped endpoint: the display name and a short description of the request, never
  // answers, the transcript, laboratories or a RAMQ value. The public/patient payloads are untouched.
  function listText(value, max = 120) {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  function queueItem(consultation) {
    return {
      id: consultation.id, status: consultation.status, locale: consultation.locale,
      submittedAt: consultation.submittedAt, followUp: consultation.followUp,
      kind: consultation.kind, createdAt: consultation.createdAt, updatedAt: consultation.updatedAt,
    };
  }

  // The staff worklist adds the bounded identity/description; patient-facing lists never do. A booking
  // is a window only (no patient identity) and consent is the stored statement, so neither can leak an
  // answer, a RAMQ, a date of birth or a laboratory value into the list.
  function computeProgressSteps(consultation, { hasReview = false, hasNotes = false, hasFollowUps = false } = {}) {
    const overrides = consultation.workflowSteps && typeof consultation.workflowSteps === 'object'
      ? consultation.workflowSteps : {};
    const auto = {
      patient_form: consultation.status !== 'draft' || Object.keys(consultation.publicAnswers ?? {}).length > 0,
      tech_confirmed: Boolean(consultation.assignedTo)
        || consultation.clinicalMeta?.techComplete === true
        || Boolean(consultation.assistedBy),
      pharmacist_eval: Boolean(hasReview) || consultation.clinicalMeta?.pharmComplete === true,
      documentation: Boolean(consultation.finalComment)
        || Boolean(hasNotes)
        || Boolean(consultation.clinicalMeta?.nextAction),
      follow_up: Boolean(consultation.followUp) || Boolean(hasFollowUps),
      completed: consultation.status === 'completed',
    };
    return WORKFLOW_STEP_IDS.map((id) => ({
      id,
      done: typeof overrides[id] === 'boolean' ? overrides[id] : auto[id],
      manual: typeof overrides[id] === 'boolean',
    }));
  }

  function worklistItem(consultation, { booking = null, hasUnread = false, progressSteps = null } = {}) {
    return {
      ...queueItem(consultation),
      channel: consultation.channel ?? 'web',
      urgency: consultation.urgency ?? 'non-urgent',
      progressSteps: progressSteps ?? computeProgressSteps(consultation),
      consent: consultation.consent ?? null,
      booking: booking ? { blockId: booking.id, ...windowPayload(booking) } : null,
      hasUnread,
      // Care responsibility facts: who acknowledged the case, and a 48-hour waiting badge. The badge is
      // a prompt, not a promised response time.
      assignedTo: consultation.assignedTo ?? null,
      assignedAt: consultation.assignedAt ?? null,
      overdue: consultation.status === 'submitted' && Boolean(consultation.submittedAt)
        && now().getTime() - Date.parse(consultation.submittedAt) > 48 * 60 * 60 * 1000,
      patientName: listText(consultation.privateAnswers?.fullName, 80)
        ?? listText([consultation.privateAnswers?.firstName, consultation.privateAnswers?.lastName].filter(Boolean).join(' '), 80),
      patientDescription: listText(consultation.publicAnswers?.reason, 120)
        ?? listText(consultation.publicAnswers?.medication, 120),
    };
  }

  function createConsultation({ accountId, locale } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    if (!isLocale(locale)) return fail('invalid-locale');
    const consultation = {
      id: randomUUID(), accountId, locale, publicAnswers: {}, privateAnswers: {},
      kind: 'consultation', formVersion: FORM_VERSIONS.consultation, createdAt: stamp(),
    };
    store.insertConsultation(consultation);
    const saved = store.getConsultation(consultation.id);
    return { ok: true, consultation: patientConsultationView(saved) };
  }

  // A staff-created case. The default kind stays `new-rx` (the QR new-Rx workflow and its existing
  // callers); `consultation` is the counter/phone encounter. Both can be created with their answers,
  // consent and — for a phone or counter appointment — an open window (`blockId`) or direct slot
  // timestamp (`startsAt`), in one transaction.
  function staffCreateCase({
    pharmacyId, staffUser, locale, kind, channel, urgency, publicAnswers, privateAnswers,
    blockId, startsAt, consent,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    if (!isLocale(locale)) return fail('invalid-locale');
    const caseKind = kind === undefined || kind === null ? 'new-rx' : String(kind);
    if (!CASE_KINDS.includes(caseKind)) return fail('invalid-kind');
    const caseChannel = channel === undefined || channel === null ? 'counter' : String(channel);
    if (!CHANNELS.includes(caseChannel)) return fail('invalid-channel');
    const caseUrgency = urgency === undefined || urgency === null || urgency === ''
      ? 'non-urgent' : String(urgency);
    if (!URGENCIES.includes(caseUrgency)) return fail('invalid-urgency');
    const formVersion = FORM_VERSIONS[caseKind];
    const publicLayer = publicAnswers === undefined || publicAnswers === null
      ? { ok: true, answers: {} } : normalizeAnswersFor(formVersion, publicAnswers);
    if (!publicLayer.ok) return fail(publicLayer.code);
    const rawPrivate = privateAnswers && typeof privateAnswers === 'object' && !Array.isArray(privateAnswers)
      ? { ...privateAnswers } : privateAnswers;
    if (rawPrivate && typeof rawPrivate === 'object' && !Array.isArray(rawPrivate)) {
      const fn = typeof rawPrivate.firstName === 'string' ? rawPrivate.firstName.trim() : '';
      const ln = typeof rawPrivate.lastName === 'string' ? rawPrivate.lastName.trim() : '';
      if ((fn || ln) && !rawPrivate.fullName) rawPrivate.fullName = [fn, ln].filter(Boolean).join(' ');
    }
    const privateLayer = rawPrivate === undefined || rawPrivate === null
      ? { ok: true, answers: {} } : normalizePrivateAnswers(rawPrivate);
    if (!privateLayer.ok) return fail(privateLayer.code);
    const consentLayer = normalizeConsent(consent, { at: stamp(), channel: caseChannel });
    if (!consentLayer.ok) return fail(consentLayer.code);
    const wantsBooking = blockId !== undefined && blockId !== null && blockId !== '';
    const wantsDirectSlot = !wantsBooking && startsAt !== undefined && startsAt !== null && startsAt !== '';
    if (wantsBooking && !BOOKING_ID.test(String(blockId))) return fail('invalid-block');
    if (wantsDirectSlot && (!Number.isSafeInteger(Number(startsAt)) || Number(startsAt) <= 0 || Number(startsAt) % 60_000 !== 0)) {
      return fail('invalid-slot');
    }
    const accountId = randomUUID();
    const consultationId = randomUUID();
    const at = stamp();
    return attempt(() => store.tx(() => {
      store.insertSystemAccount({
        id: accountId, emailNormalized: `invitation+${accountId}@invalid.local`,
        passwordHash: `disabled:${sha256(accountId)}`, locale, createdAt: at,
        disabledAt: at,
      });
      store.insertConsultation({
        id: consultationId, accountId, locale, publicAnswers: publicLayer.answers,
        privateAnswers: privateLayer.answers, kind: caseKind, formVersion,
        channel: caseChannel, urgency: caseUrgency, createdAt: at,
      });
      // The case belongs to the staff member's pharmacy from creation; the patient never chooses a
      // tenant, and routing is never derived from a scanned code.
      store.db.prepare('UPDATE consultations SET pharmacy_id = ? WHERE id = ?').run(pharmacy.id, consultationId);
      // Same-pharmacy dossier linking by an exact normalized RAMQ only. No name/DOB guess.
      store.linkRamq({
        consultationId, pharmacyId: pharmacy.id, privateAnswers: privateLayer.answers, at,
      });
      if (consentLayer.value) {
        store.updateConsultationMeta({
          id: consultationId, pharmacyId: pharmacy.id, consentJson: JSON.stringify(consentLayer.value), at,
        });
      }
      let booking = null;
      if (wantsBooking) {
        store.releaseExpiredHolds(now().getTime());
        const block = store.getBlockForPharmacy(pharmacy.id, String(blockId));
        if (!block) throw new Refusal('slot-not-found');
        if (!store.bookOpenBlock({
          pharmacyId: pharmacy.id, blockId: block.id, consultationId, at, nowMs: now().getTime(),
        })) throw new Refusal('slot-taken');
        if (!store.setConsultationStatus(consultationId, 'booked', at)) throw new Refusal('not-bookable');
        booking = blockView(store.getBlock(block.id));
      } else if (wantsDirectSlot) {
        const booked = ensureAndBookSlot({
          pharmacyId: pharmacy.id, startsAt: Number(startsAt), staffUser, consultationId,
        });
        if (!store.setConsultationStatus(consultationId, 'booked', at)) throw new Refusal('not-bookable');
        booking = blockView(booked);
      }
      return {
        ok: true,
        consultation: {
          ...patientConsultationView(store.getConsultation(consultationId)),
          urgency: caseUrgency,
        },
        booking,
      };
    }));
  }

  function listConsultations({ accountId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return { ok: true, consultations: store.listConsultationsByAccount(accountId).map(queueItem) };
  }

  function getConsultation({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    return {
      ok: true,
      consultation: patientConsultationView(consultation, {
        booking: store.bookedBlockForConsultation(consultation.id),
        unread: store.countUnreadPatientNotifications(accountId),
      }),
      assistant: status(),
    };
  }

  function editable(consultation) {
    return consultation.status === 'draft' || consultation.status === 'interviewing';
  }

  function saveConsultation({
    accountId, consultationId, revision, publicAnswers, privateAnswers, operationId, locale,
    finalComment,
  } = {}) {
    const isNew = publicAnswers === undefined && privateAnswers === undefined;
    if (!isNew && (publicAnswers === undefined || privateAnswers === undefined)) return fail('invalid-input');
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    // The form version is immutable per case, so a pre-read chooses the exact normalizer; the write
    // transaction still re-reads ownership, revision and status before anything is stored.
    const preview = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
    if (!preview) return fail('consultation-not-found');
    const formVersion = preview.formVersion;
    const commentLayer = normalizeFinalComment(finalComment);
    if (!commentLayer.ok) return fail(commentLayer.code);
    // The locale is optional. An omitted-locale caller keeps the legacy binding hash and its exact
    // replay behaviour; a locale-aware caller binds the locale into the same operation and revision.
    const hasLocale = locale !== undefined;
    if (hasLocale && !isLocale(locale)) return fail('invalid-locale');
    const publicLayer = isNew ? { ok: true, answers: undefined } : normalizeAnswersFor(formVersion, publicAnswers);
    if (!publicLayer.ok) return fail(publicLayer.code);
    const privateLayer = isNew ? { ok: true, answers: undefined } : normalizePrivateAnswers(privateAnswers);
    if (!privateLayer.ok) return fail(privateLayer.code);
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    if (typeof operationId !== 'string' || !OPERATION.test(operationId)) return fail('invalid-operation');
    return store.tx(() => {
      const current = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!current) return fail('consultation-not-found');
      if (current.formVersion !== formVersion) return fail('invalid-input');
      const nextPublic = publicLayer.answers ?? current.publicAnswers;
      const nextPrivate = privateLayer.answers ?? current.privateAnswers;
      // The closing comment is patient prose: it is redacted with the same private-value matchers as
      // the transcript before it is stored, so it cannot leak an identifier into the case or print.
      const matchers = buildPrivateMatchers(nextPrivate);
      const nextComment = commentLayer.value === null ? null : redact(commentLayer.value, matchers);
      const hasComment = commentLayer.value !== null;
      const binding = sha256(canonicalJson(hasLocale
        ? { revision, public: nextPublic, private: nextPrivate, locale, comment: hasComment ? nextComment : undefined }
        : { revision, public: nextPublic, private: nextPrivate, comment: hasComment ? nextComment : undefined }));
      const existing = store.getSaveOperation(current.id, operationId);
      if (existing) {
        if (existing.bindingHash !== binding) return fail('operation-conflict');
        if (current.revision === existing.resultingRevision && editable(current)) {
          return {
            ok: true, revision: current.revision, status: current.status, locale: current.locale,
            idempotent: true, updatedAt: current.updatedAt,
          };
        }
        return fail('operation-already-used');
      }
      if (!editable(current)) return fail('already-submitted');
      // A locale write is serialized with the interview turn: a provider reply produced in the old
      // language can never be appended after the locale already changed. Refusal is retryable.
      if (hasLocale && turnsInFlight.has(current.id)) return fail('turn-in-progress');
      if (current.revision !== revision) return fail('revision-conflict');
      const at = stamp();
      if (!store.updateDraftConsultation(
        current.id, accountId, revision, nextPublic, nextPrivate, operationId, binding, at,
        hasLocale ? locale : null, hasComment ? nextComment : null,
      )) {
        const latest = store.getConsultationForAccount(accountId, current.id);
        return fail(latest && !editable(latest) ? 'already-submitted' : 'revision-conflict');
      }
      store.insertSaveOperation({
        consultationId: current.id, operationId, bindingHash: binding,
        baseRevision: revision, resultingRevision: revision + 1, createdAt: at,
      });
      store.supersedeReviews(current.id, at, 'case-edited');
      return {
        ok: true, revision: revision + 1, status: 'draft',
        locale: hasLocale ? locale : current.locale, updatedAt: at,
      };
    });
  }

  function submitConsultation({
    accountId, consultationId, revision, pharmacyId, publicAnswers, privateAnswers, submissionId,
    finalComment, consentDetails, privacyConsent,
  } = {}) {
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    if (!isSubmissionId(submissionId)) return fail('invalid-submission');
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    // The QR/phone form states the pharmacy record-retention consent explicitly; it is stored with
    // this case and never implied by the submission.
    const consentLayer = normalizeConsent(consentDetails, { at: stamp() });
    if (!consentLayer.ok) return fail(consentLayer.code);
    const privacyLayer = normalizePrivacyConsent(privacyConsent);
    if (!privacyLayer.ok) return fail(privacyLayer.code);
    // The form version is read before normalization because the rules differ; the transaction below
    // re-checks ownership, revision and status, so this read is never the authorization.
    const preview = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
    if (!preview) return fail('consultation-not-found');
    const publicLayer = normalizeAnswersFor(preview.formVersion, publicAnswers, { requireComplete: true });
    if (!publicLayer.ok) return fail(publicLayer.code);
    // A new-Rx QR form is filled in person with a technician; identification is optional there and
    // must not be a submission gate. The ordinary consultation keeps its documented required name.
    const privateLayer = normalizePrivateAnswers(privateAnswers, { requireComplete: preview.kind !== 'new-rx' });
    if (!privateLayer.ok) return fail(privateLayer.code);
    const commentLayer = normalizeFinalComment(finalComment);
    if (!commentLayer.ok) return fail(commentLayer.code);
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    // Ordinary patient routing needs a connected tenant. A case already bound to this pharmacy was
    // created by its own staff (QR new-Rx or counter consultation) or already committed there: that is
    // local staff work, not real-patient routing, so `connected` is not the gate for it.
    const alreadyOwned = preview.pharmacyId === pharmacy.id;
    if (!pharmacy.connected && !alreadyOwned) return fail('pharmacy-unavailable');
    return store.tx(() => {
      const current = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!current) return fail('consultation-not-found');
      if (current.formVersion !== preview.formVersion) return fail('invalid-input');
      if (!alreadyOwned && current.pharmacyId && current.pharmacyId !== pharmacy.id) return fail('pharmacy-unavailable');
      const matchers = buildPrivateMatchers(privateLayer.answers);
      const nextComment = commentLayer.value === null ? null : redact(commentLayer.value, matchers);
      const binding = sha256(canonicalJson({
        public: publicLayer.answers, private: privateLayer.answers, comment: nextComment ?? undefined,
      }));
      if (!editable(current)) {
        if (current.submissionId !== submissionId) return fail('already-submitted');
        if (current.submissionHash !== binding) return fail('submission-conflict');
        return {
          ok: true, status: current.status, idempotent: true, revision: current.revision,
          submittedAt: current.submittedAt,
        };
      }
      const transcriptFlags = current.transcriptFlags ?? { redFlags: [], requestedHuman: false };
      const summary = current.kind === 'new-rx'
        ? buildNewRxSummary(publicLayer.answers, { locale: current.locale })
        : buildSummary(publicLayer.answers, { redFlags: transcriptFlags.redFlags, locale: current.locale });
      const at = stamp();
      if (!store.submitConsultation({
        id: current.id, accountId, revision, pharmacyId: pharmacy.id,
        publicAnswers: publicLayer.answers, privateAnswers: privateLayer.answers, summary,
        submissionId, submissionHash: binding, transcriptFlags, at, finalComment: nextComment,
      })) {
        const latest = store.getConsultationForAccount(accountId, current.id);
        if (latest && !editable(latest)) {
          if (latest.submissionId !== submissionId) return fail('already-submitted');
          if (latest.submissionHash !== binding) return fail('submission-conflict');
          return { ok: true, status: latest.status, idempotent: true, revision: latest.revision, submittedAt: latest.submittedAt };
        }
        return fail('revision-conflict');
      }
      // A submitted case has no live QR capability left; an unanswered phone form cannot mutate it.
      store.endInvitationSessions(current.id, at);
      // Same-pharmacy dossier linking by the exact normalized RAMQ the patient supplied.
      store.linkRamq({
        consultationId: current.id, pharmacyId: pharmacy.id, privateAnswers: privateLayer.answers, at,
      });
      if (consentLayer.value || privacyLayer.privacyConsent) {
        const mergedConsent = consentLayer.value
          ? { ...consentLayer.value, channel: consentLayer.value.channel ?? current.channel }
          : {
              collection: true,
              recordRetention: true,
              deidentifiedAiHelp: true,
              consentedAt: at,
              channel: current.channel,
            };
        if (privacyLayer.privacyConsent) {
          mergedConsent.privacyConsent = privacyLayer.privacyConsent;
        }
        store.updateConsultationMeta({
          id: current.id, pharmacyId: pharmacy.id, at,
          consentJson: JSON.stringify(mergedConsent),
        });
      }
      store.addNotification({
        audience: 'staff', pharmacyId: pharmacy.id, consultationId: current.id,
        kind: current.kind === 'new-rx' ? 'new-rx-submitted' : 'consultation-submitted',
        payload: { consultationId: current.id, locale: current.locale, kind: current.kind },
        createdAt: at,
      });
      return { ok: true, status: 'submitted', revision: revision + 1, submittedAt: at };
    });
  }

  // ---- assistant transcript ----
  function history(consultation) {
    return store.listMessages(consultation.id);
  }

  // Defence in depth: one normalizer removes reformatted private values before the text is stored
  // or handed to the provider.
  function redact(text, matchers) {
    return redactPrivateValue(text, matchers);
  }

  function transcriptState(consultation, messages) {
    const assistantTurns = messages.filter((entry) => entry.role === 'assistant').length;
    const answeredCount = messages.filter((entry) => entry.role === 'patient').length;
    const last = messages.at(-1);
    return { assistantTurns, answeredCount, lastRole: last?.role ?? null, lastContent: last?.content ?? '' };
  }

  function startInterview({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return store.tx(() => {
      const current = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!current) return fail('consultation-not-found');
      if (!editable(current)) return fail('already-submitted');
      const messages = history(current);
      if (messages.length === 0) {
        store.addMessage({
          consultationId: current.id, role: 'assistant', locale: current.locale,
          content: openingQuestion(current.locale), createdAt: stamp(),
        });
        store.setConsultationStatus(current.id, 'interviewing', stamp());
      }
      return { ok: true, messages: history(current), assistant: status() };
    });
  }

  // Fixed patient-facing emergency text. The provider never supplies it, so a red flag cannot be
  // softened, mistranslated or hidden by model prose.
  function emergencyMessage(locale) {
    return catalogFor(locale).draft.redFlag;
  }

  // One turn at a time per consultation: overlapping turns would call the provider twice and store
  // two replies. In-process only; a second concurrent turn is refused without touching the provider.
  const turnsInFlight = new Set();

  // Interview phases are persisted, never inferred from prose: `questioning` collects answers,
  // `closing-awaiting-answer` accepts exactly one bounded final patient message, `complete` is
  // closed. A red flag or a human request closes immediately with the fixed safety text.
  function phaseOf(consultation, messages) {
    const flags = consultation.transcriptFlags ?? {};
    if (typeof flags.phase === 'string'
      && ['questioning', 'closing-awaiting-answer', 'complete'].includes(flags.phase)) return flags.phase;
    // Legacy rows predate `phase`. They recover only on recognized server closing text with no later
    // patient line and no safety/human stop; arbitrary model prose is never treated as recoverable.
    if (flags.complete !== true) return 'questioning';
    if ((Array.isArray(flags.redFlags) && flags.redFlags.length) || flags.requestedHuman) return 'complete';
    const last = messages.at(-1);
    if (last && last.role === 'assistant' && last.content === closingQuestion(last.locale)) {
      return 'closing-awaiting-answer';
    }
    return 'complete';
  }

  // The turn is computed outside the write transaction: a configured provider is an async call.
  async function assistantTurn({ accountId, consultationId, message, operationId } = {}) {
    const text = cleanText(message, MESSAGE_MAX);
    if (!text) return fail('invalid-message');
    if (operationId !== undefined && (typeof operationId !== 'string' || !OPERATION.test(operationId))) {
      return fail('invalid-operation');
    }
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    const key = String(consultationId ?? '');
    if (turnsInFlight.has(key)) return fail('turn-in-progress');
    turnsInFlight.add(key);
    try {
      return await runTurn();
    } finally {
      turnsInFlight.delete(key);
    }

    async function runTurn() {
      const prepared = store.tx(() => {
        const current = store.getConsultationForAccount(accountId, key);
        if (!current) return fail('consultation-not-found');
        if (!editable(current)) return fail('already-submitted');
        const existing = history(current);
        const state = transcriptState(current, existing);
        const matchers = buildPrivateMatchers(current.privateAnswers);
        const flags = current.transcriptFlags ?? {};
        // A stored red flag freezes the interview completely: no provider call, nothing new stored.
        const storedFlags = Array.isArray(flags.redFlags) ? flags.redFlags : [];
        if (storedFlags.length) {
          return { ok: true, emergency: true, redFlags: storedFlags, consultation: current, messages: existing };
        }
        const phase = phaseOf(current, existing);
        const redacted = redact(text, matchers);
        // The replay binding covers the exact patient text only: the phase itself changes when the
        // answer is accepted, and binding it would make a legitimate replay look like a conflict.
        const binding = operationId ? sha256(canonicalJson({ message: redacted })) : null;
        // A lost acknowledgement replays the exact same final answer without appending it again; the
        // check comes before the closed branch because the stored phase is already `complete` then.
        if (flags.finalOperationId && operationId && flags.finalOperationId === operationId
          && flags.finalBindingHash === binding) {
          return {
            ok: true, terminal: true, phase, replay: true, consultation: current,
            messages: existing, requestedHuman: Boolean(flags.requestedHuman),
          };
        }
        if (phase === 'complete') {
          // Closed means closed: no later message is appended, even by the patient's own client.
          return fail('interview-complete');
        }
        if (phase === 'closing-awaiting-answer') {
          if (flags.finalOperationId) return fail('interview-complete');
          const at = stamp();
          store.addMessage({
            consultationId: current.id, role: 'patient', locale: current.locale,
            content: redacted, createdAt: at,
          });
          const nextFlags = {
            ...flags, phase: 'complete', complete: true,
            finalOperationId: operationId ?? null, finalBindingHash: binding, finalAt: at,
          };
          store.setTranscriptFlags(current.id, nextFlags);
          store.supersedeReviews(current.id, at, 'interview-finalized');
          return {
            ok: true, terminal: true, phase: 'complete', consultation: current,
            messages: history(current), requestedHuman: Boolean(flags.requestedHuman),
          };
        }
        store.addMessage({
          consultationId: current.id, role: 'patient', locale: current.locale,
          content: redacted, createdAt: stamp(),
        });
        const messages = history(current);
        return {
          ok: true, consultation: current, messages, matchers,
          assistantTurns: state.assistantTurns, answeredCount: state.answeredCount,
        };
      });
      if (!prepared.ok) return prepared;
      if (prepared.emergency) {
        return {
          ok: true, complete: true, phase: 'complete', requestedHuman: false,
          nextQuestion: emergencyMessage(prepared.consultation.locale),
          redFlags: prepared.redFlags, closing: null, messages: prepared.messages, assistant: status(),
        };
      }
      if (prepared.terminal) {
        return {
          ok: true, complete: true, phase: 'complete', replay: prepared.replay === true,
          requestedHuman: prepared.requestedHuman, nextQuestion: '',
          redFlags: [], closing: closingQuestion(prepared.consultation.locale),
          messages: prepared.messages, assistant: status(),
        };
      }
      const consultation = prepared.consultation;
      const transcript = prepared.messages.map((entry) => ({ role: entry.role, content: entry.content }));
      let turn;
      try {
        turn = await runAssistantTurn({
          locale: consultation.locale,
          presence: presenceFlags(consultation.privateAnswers),
          transcript,
          collected: consultation.publicAnswers,
          answered: Object.keys(consultation.publicAnswers),
          assistantTurns: prepared.assistantTurns,
          answeredCount: prepared.answeredCount,
          // The full normalized private matcher set is checked against every provider string before
          // anything is stored or summarized.
          privateMatchers: prepared.matchers,
        }, { transport: assistantTransport, apiKey });
      } catch {
        turn = { ...staticTurn({
          locale: consultation.locale, assistantTurns: prepared.assistantTurns, answeredCount: prepared.answeredCount,
        }), fallback: 'static', fallbackReason: 'transport-error' };
      }
      // Terminal conditions: a red flag, the closing question (provider or turn cap), or a request
      // for a human. A red flag and a human request are closed immediately; a normal closing leaves
      // exactly one final patient answer, then closes.
      const redFlags = Array.isArray(turn.redFlags) ? turn.redFlags : [];
      const emergency = redFlags.length > 0;
      const requestedHuman = Boolean(turn.requestedHuman);
      const closing = !emergency && !requestedHuman && Boolean(turn.complete);
      const phase = emergency || requestedHuman ? 'complete' : closing ? 'closing-awaiting-answer' : 'questioning';
      return store.tx(() => {
        // Re-read inside the write transaction: a submit that landed during the provider call must
        // not gain an assistant line.
        const fresh = store.getConsultationForAccount(accountId, consultation.id);
        if (!fresh || !editable(fresh)) return fail('already-submitted');
        // The model's question is discarded for a red flag and for a human request; the fixed catalog
        // text is the only assistant reply in the emergency case. A locale change that slipped past
        // the in-flight guard replaces the reply with the static question at the same position, so no
        // old-language text is ever appended after the locale changed.
        let content = emergency ? emergencyMessage(fresh.locale) : (requestedHuman ? '' : (turn.nextQuestion ?? ''));
        if (fresh.locale !== consultation.locale && !emergency && !requestedHuman) {
          const current = history(fresh);
          content = staticTurn({
            locale: fresh.locale,
            assistantTurns: current.filter((entry) => entry.role === 'assistant').length,
            answeredCount: current.filter((entry) => entry.role === 'patient').length,
          }).nextQuestion;
        }
        if (content) {
          store.addMessage({
            consultationId: consultation.id, role: 'assistant', locale: fresh.locale,
            content, createdAt: stamp(),
          });
        }
        // The closing phase is persisted so the interview cannot reopen and exactly one final answer
        // is accepted, surviving the patient's next answer and any reload.
        store.setTranscriptFlags(consultation.id, {
          redFlags, requestedHuman, complete: phase === 'complete', phase,
        });
        return {
          ok: true, complete: phase === 'complete', phase, requestedHuman, nextQuestion: content,
          redFlags, closing: emergency || requestedHuman ? null : (turn.closing ?? null),
          messages: history(consultation), assistant: turn.status ?? status(),
        };
      });
    }
  }

  // ---- pharmacist side (pharmacyId comes from the verified staff session) ----
  const TORONTO_DAY = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  function torontoToday() {
    const parts = Object.fromEntries(TORONTO_DAY.formatToParts(now()).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  // The old `follow_up` boolean had no work item. Each completed flagged case gets exactly one
  // undated pending child, idempotently, so an old record is represented without inventing a date.
  function ensureLegacyFollowUps(pharmacyId) {
    const at = stamp();
    const rows = store.db.prepare(`SELECT id FROM consultations c WHERE c.pharmacy_id = ? AND c.status = 'completed'
      AND c.follow_up = 1 AND NOT EXISTS (SELECT 1 FROM consultation_follow_ups f WHERE f.consultation_id = c.id)`)
      .all(pharmacyId);
    for (const row of rows) {
      store.insertFollowUp({
        id: randomUUID(), consultationId: row.id, pharmacyId, status: 'pending',
        dueOn: null, priority: 2, note: null, createdBy: 'legacy-import', createdAt: at, legacy: true,
      });
    }
    return rows.length;
  }

  // Follow-up children have their own safe projection: reference, due date, manual priority and
  // parent kind. Notes and patient answers are deliberately not searchable.
  function matchesFollowUpSearch(item, q) {
    const needle = String(q ?? '').trim().toLowerCase().slice(0, 40);
    if (!needle) return true;
    // The staff search text is free local input, so the priority is matched by every catalogue label
    // the child can be displayed with, not only by the English internal word.
    const priorityLabels = LOCALES
      .map((locale) => catalogFor(locale).followUp[`p${item.priority}`] ?? '').join(' ');
    // Reference means the short case reference the staff already sees in the case heading, plus the
    // child id. The note stays out of the haystack on purpose.
    const haystack = [
      item.consultationId ?? '', String(item.consultationId ?? '').slice(0, 8),
      item.id, item.id.slice(0, 8), item.dueOn ?? '', String(item.priority), priorityLabels,
      item.status, item.parentKind ?? '', item.parentStatus ?? '',
    ].join(' ').toLowerCase();
    return haystack.includes(needle);
  }

  const SAFE_SEARCH = /^[a-z0-9-]{1,40}$/i;  function matchesSearch(consultation, q) {
    if (!q) return true;
    const needle = String(q).trim().toLowerCase().slice(0, 40);
    if (!needle) return true;
    // Only non-sensitive identity the queue already carries: reference prefix, state, kind, language,
    // submission date. A name, RAMQ or an answer never reaches this function.
    const haystack = [
      consultation.id.slice(0, 8), consultation.id, consultation.status, consultation.kind,
      consultation.locale, consultation.submittedAt ? consultation.submittedAt.slice(0, 10) : '',
    ].join(' ').toLowerCase();
    return haystack.includes(needle);
  }

  function staffQueue({ pharmacyId, statuses, followUp = false, kind = null, channel = null, q = '' } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    if (followUp === true) ensureLegacyFollowUps(pharmacy.id);
    const kindFilter = CASE_KINDS.includes(kind) ? kind : null;
    const channelFilter = CHANNELS.includes(channel) ? channel : null;
    const unread = new Set(store.unreadConsultationIds(pharmacy.id));
    const query = typeof q === 'string' ? q : '';
    // The waiting list is `submitted`: a confirmed callback window moves the case to `booked`, so a
    // submitted case has no confirmed date or time yet.
    // The new-Rx workflow lists its own draft/interviewing cases plus later states, because a case is
    // created before the phone ever opens it. This branch is scoped to `kind === 'new-rx'` and to the
    // verified staff tenant, so an ordinary patient draft is never exposed.
    const newRxWorklist = kindFilter === 'new-rx' && !Array.isArray(statuses);
    const list = followUp === true
      ? store.listFollowUps(pharmacy.id, ['pending']).map((item) => {
        const parent = store.getConsultationForPharmacy(pharmacy.id, item.consultationId);
        return {
          ...followUpView(item, store.bookedBlockForFollowUp(item.id)),
          parentKind: parent?.kind ?? 'consultation', parentStatus: parent?.status ?? 'completed',
        };
      }).filter((item) => matchesFollowUpSearch(item, query))
      : store.listConsultationsByPharmacy(pharmacy.id, Array.isArray(statuses)
        ? statuses.filter((value) => STATUSES.includes(value))
        : newRxWorklist ? ['draft', 'interviewing', 'submitted', 'booked', 'completed'] : ['submitted', 'booked'])
        .filter((row) => (kindFilter ? row.kind === kindFilter : true))
        .filter((row) => (channelFilter ? row.channel === channelFilter : true))
        .filter((row) => matchesSearch(row, query))
        .map((row) => worklistItem(row, {
          booking: store.bookedBlockForConsultation(row.id),
          hasUnread: unread.has(row.id),
          progressSteps: computeProgressSteps(row, {
            hasReview: Boolean(store.currentReview(row.id)),
            hasNotes: store.listNotes(row.id).length > 0,
            hasFollowUps: store.listFollowUpsForConsultation(pharmacy.id, row.id).length > 0,
          }),
        }));
    const all = store.listConsultationsByPharmacy(pharmacy.id, ['submitted', 'booked', 'completed']);
    const pendingFollowUps = store.listFollowUps(pharmacy.id, ['pending']);
    const today = torontoToday();
    return {
      ok: true,
      consultations: followUp === true ? [] : list,
      followUps: followUp === true ? list : [],
      counts: {
        waiting: all.filter((row) => row.status === 'submitted').length,
        booked: all.filter((row) => row.status === 'booked').length,
        completed: all.filter((row) => row.status === 'completed').length,
        followUps: pendingFollowUps.length,
        overdue: pendingFollowUps.filter((item) => item.dueOn && item.dueOn < today).length,
        newRx: all.filter((row) => row.kind === 'new-rx' && (row.status === 'submitted' || row.status === 'booked')).length,
        consultations: all.filter((row) => row.kind === 'consultation' && (row.status === 'submitted' || row.status === 'booked')).length,
        channels: {
          counter: all.filter((row) => row.channel === 'counter').length,
          phone: all.filter((row) => row.channel === 'phone').length,
          web: all.filter((row) => row.channel === 'web').length,
        },
      },
      today,
    };
  }

  function followUpView(item, booking = null) {
    return {
      id: item.id, consultationId: item.consultationId, status: item.status, dueOn: item.dueOn,
      priority: item.priority, note: item.note, revision: item.revision,
      createdAt: item.createdAt, updatedAt: item.updatedAt, completedAt: item.completedAt,
      cancelledAt: item.cancelledAt, legacy: item.legacy, booking: blockView(booking),
      rxNumber: item.rxNumber ?? null, rxRef: item.rxRef ?? null, actType: item.actType ?? null,
      intervalDays: item.intervalDays ?? null, plannedCount: item.plannedCount ?? null,
      occurrenceIndex: item.occurrenceIndex ?? null, initials: item.initials ?? null,
      patientFirstName: item.patientFirstName ?? null, patientLastName: item.patientLastName ?? null,
      patientPhone: item.patientPhone ?? null, patientRamq: item.patientRamq ?? null,
      urgency: item.urgency ?? 'non-urgent',
      scheduledAt: item.scheduledAt ?? booking?.startsAt ?? null,
    };
  }

  // The review digest binds the exact case payload a pharmacist attested, including the
  // technician-entered laboratories. It is a hash, so it can be stored without storing a second copy
  // of the private layer.
  // Version 2 binds every clinical element a pharmacist attests: the answers, laboratories, vital
  // signs, the content hash of each attachment with its context, the clinical assessment and the
  // consent, plus the exact evidence provenance. Version 1 bound only answers/labs/provenance, so a
  // current v1 attestation can never survive as "current" once this module runs (see the restore path).
  const CASE_DIGEST_VERSION = 2;

  const labDigestRow = (lab) => ({
    id: lab.id, analyte: lab.analyte, value: lab.value, unit: lab.unit, collectedOn: lab.collectedOn,
    referenceRange: lab.referenceRange, source: lab.source, availability: lab.availability,
  });

  // Digest order is canonical, never the order a SQL query happened to return. Rows are sorted by
  // their stable id before hashing so live and restored cases always sign the same sequence.
  const byId = (left, right) => String(left.id ?? '').localeCompare(String(right.id ?? ''));

  const vitalDigestRow = (vital) => ({
    kind: vital.kind, measuredOn: vital.measuredOn, sbp: vital.sbp, dbp: vital.dbp,
    pulse: vital.pulse, glycemia: vital.glycemia, note: vital.note,
  });

  const documentDigestRow = (document) => ({
    filename: document.filename, mimeType: document.mimeType, sizeBytes: document.sizeBytes,
    contextNote: document.contextNote, contentSha256: sha256(String(document.dataBase64 ?? '')),
  });

  const provenanceOf = (consultation) => ({
    source: consultation.originalSource ?? null,
    originalPublic: consultation.originalPublicAnswers,
    originalPrivate: consultation.originalPrivateAnswers,
    baselinePublic: consultation.baselinePublicAnswers,
    baselinePrivate: consultation.baselinePrivateAnswers,
    submittedPublic: consultation.submittedPublicAnswers,
    submittedPrivate: consultation.submittedPrivateAnswers,
  });

  function caseDigest(consultation) {
    const messages = store.listMessages(consultation.id)
      .filter((entry) => entry.role === 'patient').map((entry) => entry.content);
    return sha256(canonicalJson({
      version: CASE_DIGEST_VERSION,
      id: consultation.id, kind: consultation.kind, formVersion: consultation.formVersion,
      revision: consultation.revision, locale: consultation.locale,
      publicAnswers: consultation.publicAnswers, privateAnswers: consultation.privateAnswers,
      finalComment: consultation.finalComment ?? '', patientMessages: messages,
      labs: store.listLabs(consultation.id).slice().sort(byId).map(labDigestRow),
      vitals: store.listVitals(consultation.id).slice().sort(byId).map(vitalDigestRow),
      documents: store.documentsForDigest(consultation.id).slice().sort(byId).map(documentDigestRow),
      clinicalMeta: consultation.clinicalMeta ?? null,
      provenance: provenanceOf(consultation),
    }));
  }

  // Recompute the exact review digest from a restored backup payload before it can be trusted as a
  // CURRENT human attestation. The digest contract is the same one the live review uses.
  function restoredCaseDigest(row, data, version = CASE_DIGEST_VERSION, clinicalMetaOverride = undefined) {
    const publicAnswers = JSON.parse(row.public_answers);
    const privateAnswers = JSON.parse(row.private_answers);
    const patientMessages = data.messages
      .filter((entry) => entry.consultation_id === row.id && entry.role === 'patient')
      .map((entry) => entry.content);
    const caseLabs = data.labs.filter((lab) => lab.consultation_id === row.id).slice().sort(byId).map((lab) => ({
      id: lab.id, analyte: lab.analyte, value: lab.value, unit: lab.unit, collectedOn: lab.collected_on,
      referenceRange: lab.reference_range, source: lab.source, availability: lab.availability,
    }));
    const snapshot = (value) => (value === null || value === undefined ? null : JSON.parse(value));
    const provenance = {
      source: row.original_source ?? null,
      originalPublic: snapshot(row.original_public_answers),
      originalPrivate: snapshot(row.original_private_answers),
      baselinePublic: snapshot(row.baseline_public_answers),
      baselinePrivate: snapshot(row.baseline_private_answers),
      submittedPublic: snapshot(row.submitted_public_answers),
      submittedPrivate: snapshot(row.submitted_private_answers),
    };
    // Version 1 keeps the exact historical contract. It is never recomputed as version 2: a legacy
    // attestation stays bound to what it actually signed and cannot be upgraded to cover new data.
    if (Number(version) <= 1) {
      return sha256(canonicalJson({
        id: row.id, kind: row.kind ?? 'consultation', formVersion: row.form_version ?? 'consultation-v1',
        revision: row.revision, locale: row.locale, publicAnswers, privateAnswers,
        finalComment: row.final_comment ?? '', patientMessages, labs: caseLabs, provenance,
      }));
    }
    // Backup rows use the stored snake_case columns; the digest contract is the camelCase shape.
    const caseVitals = data.vitals.filter((vital) => vital.consultation_id === row.id)
      .slice().sort(byId)
      .map((vital) => vitalDigestRow({
        kind: vital.kind, measuredOn: vital.measured_on, sbp: vital.sbp, dbp: vital.dbp,
        pulse: vital.pulse, glycemia: vital.glycemia, note: vital.note,
      }));
    const caseDocuments = data.documents.filter((document) => document.consultation_id === row.id)
      .slice().sort(byId)
      .map((document) => documentDigestRow({
        filename: document.filename, mimeType: document.mime_type,
        sizeBytes: Number(document.size_bytes), contextNote: document.context_note,
        dataBase64: document.data_base64,
      }));
    return sha256(canonicalJson({
      version: CASE_DIGEST_VERSION,
      id: row.id, kind: row.kind ?? 'consultation', formVersion: row.form_version ?? 'consultation-v1',
      revision: row.revision, locale: row.locale, publicAnswers, privateAnswers,
      finalComment: row.final_comment ?? '', patientMessages, labs: caseLabs,
      vitals: caseVitals, documents: caseDocuments,
      clinicalMeta: clinicalMetaOverride !== undefined ? clinicalMetaOverride : snapshot(row.clinical_meta_json),
      provenance,
    }));
  }

  // A decrypted backup is untrusted input. Staff assistance must recompute to its exact operation
  // binding, and a current pharmacist review must match a trusted role mapping and the restored case
  // digest; otherwise the restore is refused before any write. Superseded reviews stay historical and
  // are never promoted to current.
  // A restored snapshot must be internally consistent before it can be trusted: the declared source
  // selects an exact snapshot, and no row is labelled patient-submission unless the original equals
  // the submitted payload (both layers). Inconsistent provenance refuses the whole restore; nothing is
  // inferred or silently repaired.
  function provenanceIsConsistent(row) {
    const parse = (value) => (value === null || value === undefined ? null : JSON.parse(value));
    const source = row.original_source ?? null;
    if (source !== null && !['patient-submission', 'pre-assist-baseline', 'public-intake', 'staff-assisted-submission'].includes(source)) return false;
    const originalPublic = parse(row.original_public_answers);
    const originalPrivate = parse(row.original_private_answers);
    // A recorded original without a declared source is unverifiable provenance: nobody can say whose
    // evidence it is, so it is refused rather than shown as patient testimony.
    if (source === null && (originalPublic !== null || originalPrivate !== null)) return false;
    const baselinePublic = parse(row.baseline_public_answers);
    const baselinePrivate = parse(row.baseline_private_answers);
    const submittedPublic = parse(row.submitted_public_answers);
    const submittedPrivate = parse(row.submitted_private_answers);
    const same = (a, b) => canonicalJson(a) === canonicalJson(b);
    const submitted = submittedPublic !== null;
    const terminal = ['submitted', 'booked', 'completed'].includes(row.status);
    // A submitted snapshot exists only after a real submission.
    if (submitted && !terminal) return false;
    if (source !== null && (!submitted || !terminal)) return false;
    if (source === 'patient-submission' || source === 'public-intake') {
      // Nobody assisted before submission: the original is the submitted payload, not a baseline.
      // `public-intake` states that the case arrived through the accountless central form.
      if (originalPublic === null || baselinePublic !== null) return false;
      if (!same(originalPublic, submittedPublic)) return false;
      if (!same(originalPrivate ?? {}, submittedPrivate ?? {})) return false;
    }
    if (source === 'pre-assist-baseline') {
      if (originalPublic === null || baselinePublic === null) return false;
      if (!same(originalPublic, baselinePublic)) return false;
      if (!same(originalPrivate ?? {}, baselinePrivate ?? {})) return false;
    }
    if (source === 'staff-assisted-submission') {
      // Staff entered the answers because the patient could not use the QR form. There is no patient
      // speech to show: no original snapshot is allowed, the submitted snapshot IS the staff entry,
      // and the staff member and time are mandatory. Anything else would present staff text as the
      // patient's own words.
      if (originalPublic !== null || originalPrivate !== null) return false;
      if (submittedPublic === null) return false;
      if (typeof row.assisted_by !== 'string' || !row.assisted_by) return false;
      if (!asTimestamp(row.assisted_at ?? null)) return false;
    }
    // Legacy/unknown attribution (source null) keeps its stored defaults and is never labelled a
    // patient submission; a current review for such a row is refused by the review loop below.
    return true;
  }

  function verifyRestoredProvenance(data, pharmacyId, rawClinicalMetaById = new Map()) {
    const byId = new Map(data.consultations.map((row) => [row.id, row]));
    for (const row of data.consultations) {
      if (!provenanceIsConsistent(row)) return { ok: false };
    }
    for (const row of data.amendments) {
      const caseRow = byId.get(row.consultation_id);
      if (!caseRow) return { ok: false };
      const expected = amendmentBinding({
        consultationId: row.consultation_id, pharmacyId, actor: row.actor,
        baseRevision: row.base_revision,
        publicAnswers: JSON.parse(row.public_answers), privateAnswers: JSON.parse(row.private_answers),
        comment: row.comment ?? null,
      });
      if (expected !== row.binding_hash) return { ok: false };
    }
    const currentByCase = new Map();
    for (const review of data.reviews) {
      if (review.superseded_at !== null) continue;
      if (currentByCase.has(review.consultation_id)) return { ok: false };
      currentByCase.set(review.consultation_id, review);
    }
    // A version-1 attestation signed only answers/labs/provenance. It is preserved exactly as history
    // but demoted on restore: keeping it "current" would let it vouch for vitals, documents and the
    // clinical assessment it never covered.
    const demote = [];
    for (const [caseId, review] of currentByCase) {
      const caseRow = byId.get(caseId);
      if (!caseRow) return { ok: false };
      if (staffRoleResolver(review.reviewer, pharmacyId) !== 'pharmacist') return { ok: false };
      const version = Number(review.digest_version ?? 1);
      if (version <= 1) {
        demote.push(review);
        continue;
      }
      // A current attestation needs a declared, verifiable evidence source; an unknown legacy origin
      // cannot become a current human review.
      if ((caseRow.original_source ?? null) === null || caseRow.submitted_public_answers == null) return { ok: false };
      if (restoredCaseDigest(caseRow, data, version) !== review.digest) {
        const rawMeta = rawClinicalMetaById.get(caseId);
        if (rawMeta === undefined || restoredCaseDigest(caseRow, data, version, rawMeta) !== review.digest) {
          return { ok: false };
        }
        // Preserve the exact signed legacy clinicalMeta JSON so idempotent attestation and subsequent
        // backup/restore round-trips keep matching without forging or re-signing the review digest.
        caseRow.clinical_meta_json = JSON.stringify(rawMeta);
      }
    }
    // A historical row can only claim history if its actor is still a trusted pharmacist of the same
    // tenant; it is never used as current verification.
    for (const review of data.reviews) {
      if (review.superseded_at === null) continue;
      if (staffRoleResolver(review.reviewer, pharmacyId) !== 'pharmacist') return { ok: false };
    }
    return { ok: true, demote };
  }

  function staffCase({ pharmacyId, consultationId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    ensureLegacyFollowUps(pharmacy.id);
    const followUps = store.listFollowUpsForConsultation(pharmacy.id, consultation.id)
      .map((item) => followUpView(item, store.bookedBlockForFollowUp(item.id)));
    const reviews = store.listReviews(consultation.id);
    const currentReview = store.currentReview(consultation.id);
    const vitals = store.listVitals(consultation.id);
    const labs = store.listLabs(consultation.id);
    const notes = store.listNotes(consultation.id);
    return {
      ok: true,
      workflow: caseWorkflow({ consultation, followUps }),
      progressSteps: computeProgressSteps(consultation, {
        hasReview: Boolean(currentReview),
        hasNotes: notes.length > 0,
        hasFollowUps: followUps.length > 0,
      }),
      consultation: {
        id: consultation.id, kind: consultation.kind, formVersion: consultation.formVersion,
        status: consultation.status, locale: consultation.locale, patientId: consultation.patientId,
        // A tenant-local association exists either as the plaintext development value or as the keyed tag.
        ramqLinked: Boolean(consultation.ramqNormalized || consultation.ramqTagged),
        assistedBy: consultation.assistedBy ?? null, assistedAt: consultation.assistedAt ?? null,
        originalSource: consultation.originalSource ?? null,
        channel: consultation.channel ?? 'web',
        urgency: consultation.urgency ?? 'non-urgent',
        assignedTo: consultation.assignedTo ?? null,
        assignedAt: consultation.assignedAt ?? null,
        closureKind: consultation.closureKind ?? null,
        contactAttempts: consultation.contactAttempts ?? [],
        revision: consultation.revision, submittedAt: consultation.submittedAt,
        completedAt: consultation.completedAt, followUp: consultation.followUp,
        hiddenAt: consultation.hiddenAt, finalComment: consultation.finalComment ?? '',
        privateAnswers: consultation.privateAnswers, publicAnswers: consultation.publicAnswers,
        summary: consultation.summary, amended: consultation.amended,
        consent: consultation.consent ?? null,
        clinicalMeta: consultation.clinicalMeta ?? { ...CLINICAL_META_DEFAULT },
      },
      // The patient's own evidence is shown separately from the effective, staff-assisted answers.
      originalAnswers: consultation.originalPublicAnswers
        ? {
          publicAnswers: consultation.originalPublicAnswers,
          privateAnswers: consultation.originalPrivateAnswers,
          source: consultation.originalSource ?? null,
          // "Empty" covers both layers: an empty baseline is not a patient submission, and private
          // values alone are still patient evidence.
          empty: Object.keys(consultation.originalPublicAnswers).length === 0
            && Object.keys(consultation.originalPrivateAnswers ?? {}).length === 0,
        }
        : null,
      submittedAnswers: consultation.submittedPublicAnswers
        ? {
          publicAnswers: consultation.submittedPublicAnswers,
          privateAnswers: consultation.submittedPrivateAnswers,
        }
        : null,
      amendments: store.listAmendments(consultation.id),
      messages: store.listMessages(consultation.id),
      notes,
      labs,
      vitals,
      // Metadata only: the bytes are served by the authenticated document route.
      documents: store.listDocuments(consultation.id),
      calculations: computeCaseMetrics({
        consultation, vitals, labs,
        clinicalMeta: consultation.clinicalMeta ?? {}, now: now(),
      }),
      reviews,
      currentReview,
      followUps,
      booking: blockView(store.bookedBlockForConsultation(consultation.id)),
      invitations: store.listInvitations(pharmacy.id, consultation.id),
      assistant: status(),
    };
  }

  // ---- technician laboratories (staff only) ----
  const LAB_MAX = { analyte: 80, value: 80, unit: 20, referenceRange: 80, note: 2000 };
  function staffAddLab({
    pharmacyId, consultationId, actor, analyte, value, unit, collectedOn, referenceRange, source,
    availability, note,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    // Laboratories belong to both case kinds: a counter consultation needs the same DSQ values.
    if (!CASE_KINDS.includes(consultation.kind)) return fail('not-supported');
    const analyser = cleanText(analyte, LAB_MAX.analyte);
    if (!analyser) return fail('invalid-lab');
    if (!['dsq', 'manual'].includes(source)) return fail('invalid-lab');
    if (!['available', 'not-available', 'not-checked'].includes(availability)) return fail('invalid-lab');
    const val = availability === 'available' ? cleanText(value, LAB_MAX.value) : null;
    if (availability === 'available' && !val) return fail('invalid-lab');
    const unitText = unit === undefined || unit === null || unit === '' ? null : cleanText(unit, LAB_MAX.unit);
    if (unit && !unitText) return fail('invalid-lab');
    const date = collectedOn === undefined || collectedOn === null || collectedOn === ''
      ? null : String(collectedOn);
    if (date && !asDateOnly(date)) return fail('invalid-lab');
    const range = referenceRange === undefined || referenceRange === null || referenceRange === ''
      ? null : cleanText(referenceRange, LAB_MAX.referenceRange);
    if (referenceRange && !range) return fail('invalid-lab');
    const noteText = note === undefined || note === null || note === '' ? null : cleanText(note, LAB_MAX.note);
    if (note && !noteText) return fail('invalid-lab');
    const at = stamp();
    store.addLab({
      id: randomUUID(), consultationId: consultation.id, pharmacyId: pharmacy.id, analyte: analyser,
      value: val, unit: unitText, collectedOn: date, referenceRange: range, source, availability,
      note: noteText, actor: String(actor ?? '').slice(0, 60), createdAt: at,
    });
    store.supersedeReviews(consultation.id, at, 'labs-changed');
    return {
      ok: true, labs: store.listLabs(consultation.id), currentReview: store.currentReview(consultation.id),
    };
  }

  function staffRemoveLab({ pharmacyId, consultationId, labId } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!store.removeLab(consultation.id, String(pharmacyId), String(labId ?? ''))) return fail('lab-not-found');
    const at = stamp();
    store.supersedeReviews(consultation.id, at, 'labs-changed');
    return {
      ok: true, labs: store.listLabs(consultation.id), currentReview: store.currentReview(consultation.id),
    };
  }

  // ---- vital signs (staff only) ----
  function staffAddVital({
    pharmacyId, consultationId, actor, kind, measuredOn, sbp, dbp, pulse, glycemia, note,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const layer = normalizeVitalInput({ kind, measuredOn, sbp, dbp, pulse, glycemia, note });
    if (!layer.ok) return fail(layer.code);
    // A vital sign is attributable: the actor is the verified staff username, never an empty string.
    const recordedBy = cleanText(actor, 60);
    if (!recordedBy) return fail('invalid-actor');
    const at = stamp();
    return store.tx(() => {
      store.addVital({
        id: randomUUID(), consultationId: consultation.id, pharmacyId: pharmacy.id,
        ...layer.value, actor: recordedBy, createdAt: at,
      });
      // A recorded vital sign is a clinical input: an earlier attestation no longer covers the case.
      store.supersedeReviews(consultation.id, at, 'vitals-changed');
      return { ok: true, vitals: store.listVitals(consultation.id), currentReview: store.currentReview(consultation.id) };
    });
  }

  function staffRemoveVital({ pharmacyId, consultationId, vitalId } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!store.removeVital(consultation.id, String(pharmacyId), String(vitalId ?? ''))) return fail('vital-not-found');
    const at = stamp();
    store.supersedeReviews(consultation.id, at, 'vitals-changed');
    return { ok: true, vitals: store.listVitals(consultation.id), currentReview: store.currentReview(consultation.id) };
  }

  // ---- bounded local documents (staff only) ----
  function staffAddDocument({
    pharmacyId, consultationId, staffUser, filename, mimeType, dataBase64, contextNote,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const name = normalizeFilename(filename);
    if (!name) return fail('invalid-document');
    const note = contextNote === undefined || contextNote === null || contextNote === ''
      ? null : cleanText(contextNote, DOCUMENT_NOTE_MAX);
    if (contextNote && !note) return fail('invalid-document');
    const decoded = decodeDocument({ mimeType, dataBase64 });
    if (!decoded.ok) return fail(decoded.code);
    const recordedBy = cleanText(staffUser, 60);
    if (!recordedBy) return fail('invalid-actor');
    return attempt(() => store.tx(() => {
      // The count is read inside the write transaction, so two uploads cannot both pass the bound.
      if (store.countDocuments(consultation.id) >= MAX_DOCUMENTS_PER_CASE) throw new Refusal('document-limit');
      if (store.totalDocumentBytes(pharmacy.id) + decoded.sizeBytes > MAX_DOCUMENT_BYTES_PER_PHARMACY) {
        throw new Refusal('document-storage-full');
      }
      const at = stamp();
      store.addDocument({
        id: randomUUID(), consultationId: consultation.id, pharmacyId: pharmacy.id,
        filename: name, mimeType, sizeBytes: decoded.sizeBytes, contextNote: note,
        dataBase64, actor: recordedBy, createdAt: at,
      });
      store.supersedeReviews(consultation.id, at, 'documents-changed');
      return {
        ok: true, documents: store.listDocuments(consultation.id),
        currentReview: store.currentReview(consultation.id),
      };
    }));
  }

  function staffGetDocument({ pharmacyId, consultationId, documentId } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const document = store.getDocument(consultation.id, String(pharmacyId), String(documentId ?? ''));
    if (!document) return fail('document-not-found');
    return { ok: true, document };
  }

  function staffRemoveDocument({ pharmacyId, consultationId, documentId } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!store.removeDocument(consultation.id, String(pharmacyId), String(documentId ?? ''))) {
      return fail('document-not-found');
    }
    const at = stamp();
    store.supersedeReviews(consultation.id, at, 'documents-changed');
    return {
      ok: true, documents: store.listDocuments(consultation.id),
      currentReview: store.currentReview(consultation.id),
    };
  }

  // ---- channel, consent and the pharmacist assessment ----
  // A changed clinical payload supersedes the attestation; a channel or consent correction does not,
  // because neither is part of what the pharmacist attested.
  function staffUpdateClinicalMeta({
    pharmacyId, consultationId, clinicalMeta, consent, channel,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (clinicalMeta === undefined && consent === undefined && channel === undefined) return fail('invalid-input');
    // A partial payload is merged over the stored assessment, so omitting `conditions` never erases
    // them; clearing a field is explicit (empty string or empty array). The patient's reported reason
    // category is server-owned and a staff payload can never replace it.
    const patch = clinicalMeta === undefined ? undefined : { ...clinicalMeta };
    if (patch) { delete patch.pl67; delete patch.nextAction; }
    const merged = patch === undefined
      ? undefined : { ...(consultation.clinicalMeta ?? {}), ...patch };
    const patchChanged = patch !== undefined && Object.keys(patch)
      .some((key) => canonicalJson(patch[key]) !== canonicalJson((consultation.clinicalMeta ?? {})[key]));
    if (patchChanged && merged?.pl67?.confirmed === true) {
      merged.pl67 = { ...merged.pl67, confirmed: false, confirmedBy: null, confirmedAt: null };
    }
    const metaLayer = normalizeClinicalMetaInput(merged);
    if (!metaLayer.ok) return fail(metaLayer.code);
    const consentLayer = normalizeConsent(consent, { at: stamp(), channel: consultation.channel });
    if (!consentLayer.ok) return fail(consentLayer.code);
    if (channel !== undefined && channel !== null && !CHANNELS.includes(channel)) return fail('invalid-channel');
    const metaChanged = metaLayer.value !== null
      && canonicalJson(metaLayer.value) !== canonicalJson(consultation.clinicalMeta ?? null);
    return attempt(() => store.tx(() => {
      const at = stamp();
      const consentJson = consentLayer.value ? JSON.stringify(consentLayer.value) : null;
      const metaJson = metaLayer.value ? JSON.stringify(metaLayer.value) : null;
      if (!store.updateConsultationMeta({
        id: consultation.id, pharmacyId: pharmacy.id, at,
        channel: CHANNELS.includes(channel) ? channel : null,
        consentJson, clinicalMetaJson: metaJson,
      })) throw new Refusal('consultation-not-found');
      if (metaChanged) store.supersedeReviews(consultation.id, at, 'clinical-meta-changed');
      const fresh = store.getConsultationForPharmacy(pharmacy.id, consultation.id);
      return {
        ok: true,
        consultation: {
          id: fresh.id, channel: fresh.channel, consent: fresh.consent ?? null,
          clinicalMeta: fresh.clinicalMeta ?? { ...CLINICAL_META_DEFAULT },
        },
        currentReview: store.currentReview(fresh.id),
        calculations: computeCaseMetrics({
          consultation: fresh, vitals: store.listVitals(fresh.id), labs: store.listLabs(fresh.id),
          clinicalMeta: fresh.clinicalMeta ?? {}, now: now(),
        }),
      };
    }));
  }

  // ---- selected-case workflow summary (step 2) ----
  // Four facts about the selected case, derived only from existing assignment, contact, booking,
  // review and follow-up records. Unknown stays visible; nothing here is a coverage or claim status.
  function caseWorkflow({ consultation, followUps }) {
    const attempts = consultation.contactAttempts ?? [];
    const last = attempts.length ? attempts[attempts.length - 1] : null;
    const booking = store.bookedBlockForConsultation(consultation.id);
    const pending = followUps.filter((item) => item.status === 'pending');
    const assignedRole = consultation.assignedTo && typeof staffRoleResolver === 'function'
      ? staffRoleResolver(consultation.assignedTo, consultation.pharmacyId) : null;
    let owner = 'pharmacist';
    let code = 'review';
    if (['completed', 'cancelled'].includes(consultation.status)) {
      owner = 'none'; code = 'closed';
    } else if (!consultation.assignedTo) {
      owner = 'unassigned'; code = 'unassigned';
    } else if (assignedRole === 'technician') {
      owner = 'technician';
    } else if (assignedRole !== 'pharmacist') {
      owner = 'unknown';
    }
    if (consultation.status === 'submitted' || consultation.status === 'booked') {
      if (!consultation.assignedTo) code = 'unassigned';
      else if (!store.currentReview(consultation.id)) code = 'review';
      else if (pending.length) code = 'follow-up';
      else code = 'monitor';
    }
    let callback = 'none';
    if (last?.outcome === 'reached') callback = 'reached';
    else if (attempts.length) callback = 'attempted';
    else if (pending.length) callback = 'follow-up-planned';
    else if (consultation.status === 'submitted') callback = 'needed';
    else if (consultation.status === 'completed') callback = 'not-planned';
    const missing = [...new Set(Array.isArray(consultation.summary?.missing) ? consultation.summary.missing : [])];
    return {
      responsibility: { owner, code, assignedTo: consultation.assignedTo ?? null },
      callback: {
        state: callback, attempts: attempts.length,
        lastOutcome: last?.outcome ?? null, lastAt: last?.at ?? null,
        dueOn: pending[0]?.dueOn ?? null, priority: pending[0]?.priority ?? null,
      },
      booking: blockView(booking),
      missingInformation: missing,
      reportedIntent: consultation.clinicalMeta?.pl67?.reportedIntent ?? null,
      nextAction: consultation.clinicalMeta?.nextAction ?? '',
    };
  }

  function staffSetNextAction({ pharmacyId, consultationId, staffUser, role, nextAction } = {}) {
    if (role !== 'pharmacist') return fail('role-unverified');
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!['submitted', 'booked'].includes(consultation.status)) return fail('not-submittable');
    const text = cleanText(nextAction, 200);
    if (!text && String(nextAction ?? '').trim() !== '') return fail('invalid-next-action');
    const merged = { ...(consultation.clinicalMeta ?? {}), nextAction: text ?? '' };
    const changed = (consultation.clinicalMeta?.nextAction ?? '') !== (text ?? '');
    if (changed && merged.pl67?.confirmed === true) {
      merged.pl67 = { ...merged.pl67, confirmed: false, confirmedBy: null, confirmedAt: null };
    }
    const metaLayer = normalizeClinicalMetaInput(merged);
    if (!metaLayer.ok) return fail(metaLayer.code);
    return attempt(() => store.tx(() => {
      const at = stamp();
      if (!store.updateConsultationMeta({
        id: consultation.id, pharmacyId: pharmacy.id, at,
        clinicalMetaJson: JSON.stringify(metaLayer.value),
      })) throw new Refusal('consultation-not-found');
      if (changed) store.supersedeReviews(consultation.id, at, 'next-action-changed');
      const fresh = store.getConsultationForPharmacy(pharmacy.id, consultation.id);
      return {
        ok: true, nextAction: text ?? '', nextActionBy: String(staffUser ?? '').slice(0, 60), at,
        currentReview: store.currentReview(fresh.id),
      };
    }));
  }

  // ---- Bill 67 decision and claims worksheet (step 3) ----
  // A technician may record a clarification only. Every clinical/authority/coverage entry and the
  // confirmation are pharmacist acts; the service refuses the rest even if the UI is bypassed.
  const WORKSHEET_TECH_KEYS = new Set(['clarification']);

  // Restore normalizes clinical meta to its full known-key shape before recomputing a review digest.
  // Store that same shape now so a worksheet-backed review remains verifiable after restore.
  function metaWithWorksheet(consultation, pl67) {
    return {
      ...CLINICAL_META_DEFAULT, conditions: [],
      ...(consultation.clinicalMeta ?? {}),
      pl67,
    };
  }

  // Attribution is preserved only for the same stored question. A client id is not proof of
  // identity: a replacement that reuses an id with different text is new, gets a server-generated
  // id and is stamped now. New questions never choose their own id.
  function stampUnresolvedQuestions(incoming, previous, { staffUser, at }) {
    const previousQuestions = previous?.unresolvedQuestions ?? [];
    const previousById = new Map(previousQuestions.map((question) => [question.id, question]));
    const stampActor = String(staffUser ?? '').slice(0, 60);
    const usedIds = new Set();
    return (incoming ?? []).map((question) => {
      const old = question.id ? previousById.get(question.id) : null;
      if (old && old.text === question.text && !usedIds.has(old.id)) {
        usedIds.add(old.id);
        return { ...question, id: old.id, by: old.by, at: old.at };
      }
      const id = randomUUID();
      usedIds.add(id);
      return { ...question, id, by: stampActor, at };
    });
  }

  function saveWorksheet({ pharmacyId, consultationId, staffUser, role, patch } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!['submitted', 'booked', 'completed'].includes(consultation.status)) return fail('not-submittable');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fail('invalid-worksheet');
    const current = consultation.clinicalMeta?.pl67 ?? emptyPl67();
    if (current.confirmed === true) return fail('worksheet-confirmed');
    if (role !== 'pharmacist') {
      for (const key of Object.keys(patch)) {
        if (!WORKSHEET_TECH_KEYS.has(key)) return fail('role-unverified');
      }
    }
    const layer = normalizePl67(patch, current);
    if (!layer.ok) return fail(layer.code);
    const issues = pl67Issues(layer.value, { now: now() });
    if (issues.length) return { ok: false, code: issues[0] };
    layer.value.unresolvedQuestions = stampUnresolvedQuestions(layer.value.unresolvedQuestions, current, {
      staffUser, at: stamp(),
    });
    const onlyClarification = canonicalJson({ ...layer.value, clarification: '' })
      === canonicalJson({ ...current, clarification: '' });
    if (canonicalJson(layer.value) === canonicalJson(current)) {
      return { ok: true, pl67: current, currentReview: store.currentReview(consultation.id), dimensions: PL67_DIMENSIONS };
    }
    const changedFields = Object.keys(layer.value).filter((key) => canonicalJson(layer.value[key]) !== canonicalJson(current[key]));
    return attempt(() => store.tx(() => {
      const at = stamp();
      store.updateConsultationMeta({
        id: consultation.id, pharmacyId: pharmacy.id, at,
        clinicalMetaJson: JSON.stringify(metaWithWorksheet(consultation, layer.value)),
      });
      if (!onlyClarification && store.currentReview(consultation.id)) {
        store.supersedeReviews(consultation.id, at, 'worksheet-changed');
      }
      const actor = String(staffUser ?? '').slice(0, 60);
      for (const field of changedFields.slice(0, 12)) {
        store.insertClinicalAudit({
          id: randomUUID(), at, pharmacyId: pharmacy.id, actor, actorRole: role,
          action: `worksheet-change:${field}`.slice(0, 60), objectType: 'consultation',
          objectId: consultation.id, outcome: 'success',
        });
      }
      return {
        ok: true, pl67: layer.value, currentReview: store.currentReview(consultation.id),
        dimensions: PL67_DIMENSIONS, changedFields,
      };
    }));
  }

  function confirmWorksheet({ pharmacyId, consultationId, staffUser, role, patch } = {}) {
    if (role !== 'pharmacist') return fail('role-unverified');
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (consultation.clinicalMeta?.pl67?.confirmed === true) return fail('worksheet-confirmed');
    if (!['submitted', 'booked', 'completed'].includes(consultation.status)) return fail('not-submittable');
    if ((consultation.originalSource ?? null) === null || consultation.submittedPublicAnswers === null) {
      return fail('review-evidence-missing');
    }
    const currentPl67 = consultation.clinicalMeta?.pl67 ?? emptyPl67();
    const layer = normalizePl67(patch ?? {}, currentPl67);
    if (!layer.ok) return fail(layer.code);
    const at = stamp();
    layer.value.unresolvedQuestions = stampUnresolvedQuestions(layer.value.unresolvedQuestions, currentPl67, {
      staffUser, at,
    });
    const worksheet = {
      ...layer.value, confirmed: true,
      confirmedBy: String(staffUser ?? '').slice(0, 60), confirmedAt: at,
    };
    const issues = pl67Issues(worksheet, { requireComplete: true, now: now() });
    if (issues.length) return { ok: false, code: issues[0], issues };
    // Confirmation may carry a last patch. Audit those field changes too, not just the confirmation
    // flags, so the confirm route cannot rewrite clinical fields without a field-level record.
    const changedFields = Object.keys(worksheet).filter((key) => (
      !['confirmed', 'confirmedBy', 'confirmedAt'].includes(key)
      && canonicalJson(worksheet[key]) !== canonicalJson(currentPl67[key])
    ));
    return attempt(() => store.tx(() => {
      store.updateConsultationMeta({
        id: consultation.id, pharmacyId: pharmacy.id, at,
        clinicalMetaJson: JSON.stringify(metaWithWorksheet(consultation, worksheet)),
      });
      store.supersedeReviews(consultation.id, at, 'worksheet-confirmed');
      const fresh = store.getConsultationForPharmacy(pharmacy.id, consultation.id);
      const digest = caseDigest(fresh);
      store.addReview({
        id: randomUUID(), consultationId: fresh.id, pharmacyId: pharmacy.id,
        reviewer: String(staffUser ?? '').slice(0, 60), role, digest,
        digestVersion: CASE_DIGEST_VERSION, revision: fresh.revision, createdAt: at,
      });
      store.insertClinicalAudit({
        id: randomUUID(), at, pharmacyId: pharmacy.id,
        actor: String(staffUser ?? '').slice(0, 60), actorRole: role,
        action: 'worksheet-confirm', objectType: 'consultation', objectId: fresh.id,
        outcome: 'success',
      });
      for (const field of [...changedFields, 'confirmed', 'confirmedBy', 'confirmedAt']) {
        store.insertClinicalAudit({
          id: randomUUID(), at, pharmacyId: pharmacy.id,
          actor: String(staffUser ?? '').slice(0, 60), actorRole: role,
          action: `worksheet-change:${field}`.slice(0, 60), objectType: 'consultation',
          objectId: fresh.id, outcome: 'success',
        });
      }
      return {
        ok: true, pl67: worksheet, currentReview: store.currentReview(fresh.id),
        review: store.currentReview(fresh.id),
      };
    }));
  }

  // ---- patient dossiers (one tenant only) ----
  // A dossier is an explicit association between cases of this pharmacy, addressed by an opaque
  // tenant-local `patientId`. It is never derived from a name, a date of birth or a RAMQ, and it is
  // refused across tenants. Every lookup starts from the verified session tenant.
  function staffPatientList({ pharmacyId, q = '' } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const needle = String(q ?? '').trim().toLowerCase().slice(0, 40);
    const patients = store.listPatientsSummary(pharmacy.id).filter((row) => !needle
      || [...row.names, ...row.dateOfBirths, ...row.phones, row.patientId].join(' ').toLowerCase().includes(needle));
    return { ok: true, patients };
  }

  function staffPatientDossier({ pharmacyId, patientId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const key = String(patientId ?? '');
    if (!PATIENT_ID.test(key)) return fail('patient-not-found');
    const rows = store.listConsultationsForPatient(pharmacy.id, key);
    if (!rows.length) return fail('patient-not-found');
    const latest = rows[0];
    return {
      ok: true,
      patient: {
        patientId: key,
        fullName: rows.find((row) => row.privateAnswers?.fullName)?.privateAnswers.fullName ?? '',
        dateOfBirth: rows.find((row) => row.privateAnswers?.dateOfBirth)?.privateAnswers.dateOfBirth ?? '',
        phone: rows.find((row) => row.privateAnswers?.phone)?.privateAnswers.phone ?? '',
        caseCount: rows.length,
        latestAt: latest.submittedAt ?? latest.updatedAt,
        cases: rows.map((row) => ({
          id: row.id, kind: row.kind, status: row.status, channel: row.channel ?? 'web',
          submittedAt: row.submittedAt, updatedAt: row.updatedAt, createdAt: row.createdAt,
          consent: row.consent ?? null,
          vitals: store.listVitals(row.id),
          documents: store.listDocuments(row.id),
        })),
      },
    };
  }

  // Staff explicitly confirm that a case belongs to an existing dossier of this pharmacy. Matching
  // identity fields are shown as candidates only; nothing is merged on a guess.
  function staffAssociatePatient({ pharmacyId, consultationId, patientId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const caseId = String(consultationId ?? '');
    const target = String(patientId ?? '');
    if (!PATIENT_ID.test(target)) return fail('invalid-patient');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, caseId);
    if (!consultation) return fail('consultation-not-found');
    if (consultation.patientId === target) {
      // Same response shape as the writing path: an idempotent call still names the dossier.
      const existing = staffPatientDossier({ pharmacyId: pharmacy.id, patientId: target });
      return {
        ok: true, patientId: target, idempotent: true,
        patient: existing.ok ? existing.patient : undefined,
      };
    }
    const at = stamp();
    if (!store.associatePatient({ pharmacyId: pharmacy.id, patientId: target, consultationId: caseId, at })) {
      return fail('patient-not-found');
    }
    return { ok: true, patientId: target, patient: staffPatientDossier({ pharmacyId: pharmacy.id, patientId: target }).patient };
  }

  // Undo an automatic same-RAMQ association (for example a mistyped number that shared a dossier).
  // The case keeps its own record and gets its own opaque dossier id; no clinical row is deleted and no
  // other case is changed.
  function staffSplitPatient({ pharmacyId, consultationId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const caseId = String(consultationId ?? '');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, caseId);
    if (!consultation) return fail('consultation-not-found');
    const at = stamp();
    if (!store.splitPatient({ consultationId: caseId, pharmacyId: pharmacy.id, at })) {
      return fail('consultation-not-found');
    }
    const fresh = store.getConsultationForPharmacy(pharmacy.id, caseId);
    return { ok: true, patientId: fresh.patientId, split: fresh.patientId !== consultation.patientId };
  }

  // ---- patient rights: legal holds, access/portability export, correction, erasure, retention ----
  // The retention schedule is a per-pharmacy decision with a documented default. It never deletes a
  // case under an active legal hold, and every decision is written to the access audit by the caller.
  const RETENTION_DEFAULT_DAYS = 1825;
  const RETENTION_MIN_DAYS = 30;
  const RETENTION_MAX_DAYS = 3650;

  function retentionPolicy(pharmacyId) {
    const stored = store.getRetentionPolicy(pharmacyId);
    const days = Number(stored?.clinicalRetentionDays ?? RETENTION_DEFAULT_DAYS);
    return {
      clinicalRetentionDays: Number.isInteger(days) && days >= RETENTION_MIN_DAYS && days <= RETENTION_MAX_DAYS
        ? days : RETENTION_DEFAULT_DAYS,
      source: stored ? 'pharmacy' : 'server-default',
    };
  }

  function staffSetRetention({ pharmacyId, clinicalRetentionDays } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const days = Number(clinicalRetentionDays);
    if (!Number.isInteger(days) || days < RETENTION_MIN_DAYS || days > RETENTION_MAX_DAYS) {
      return fail('retention-policy-invalid');
    }
    const policy = store.setRetentionPolicy({ pharmacyId: pharmacy.id, policy: { clinicalRetentionDays: days }, at: stamp() });
    return { ok: true, policy: { ...policy, source: 'pharmacy' } };
  }

  function staffListHolds({ pharmacyId, patientId = null, consultationId = null } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    return {
      ok: true,
      holds: store.listLegalHolds({
        pharmacyId: pharmacy.id,
        patientId: patientId ? String(patientId) : null,
        consultationId: consultationId ? String(consultationId) : null,
      }),
    };
  }

  function staffPlaceHold({ pharmacyId, consultationId, staffUser, reason } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const text = String(reason ?? '').trim().slice(0, 500);
    if (text.length < 3) return fail('hold-reason-required');
    const hold = store.placeLegalHold({
      id: randomUUID(), pharmacyId: pharmacy.id, consultationId: consultation.id,
      patientId: consultation.patientId ?? null, reason: text, placedBy: String(staffUser ?? 'staff'), at: stamp(),
    });
    return { ok: true, hold };
  }

  function staffReleaseHold({ pharmacyId, holdId, staffUser } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    if (!store.releaseLegalHold({
      pharmacyId: pharmacy.id, holdId: String(holdId ?? ''), releasedBy: String(staffUser ?? 'staff'), at: stamp(),
    })) return fail('hold-not-found');
    return { ok: true };
  }

  // A correction is an annotation attached to the case; the patient's original submission is preserved
  // exactly as it was submitted and is never silently rewritten.
  function staffCorrection({ pharmacyId, consultationId, staffUser, note } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const text = String(note ?? '').trim().slice(0, 2000);
    if (text.length < 3) return fail('correction-required');
    const correction = store.addCorrection({
      id: randomUUID(), pharmacyId: pharmacy.id, consultationId: consultation.id,
      patientId: consultation.patientId ?? null, note: text, actor: String(staffUser ?? 'staff'), at: stamp(),
    });
    return { ok: true, correction };
  }

  // Structured access/portability export for the patient's own dossier: answers, vitals, labs, notes and
  // metadata, plus a readable text summary. Staff authentication hashes and the audit chain are never
  // part of it.
  function staffExportPatient({ pharmacyId, patientId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const key = String(patientId ?? '');
    if (!PATIENT_ID.test(key)) return fail('patient-not-found');
    const rows = store.listConsultationsForPatient(pharmacy.id, key);
    if (!rows.length) return fail('patient-not-found');
    const cases = rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      channel: row.channel ?? 'web',
      createdAt: row.createdAt,
      submittedAt: row.submittedAt,
      completedAt: row.completedAt,
      publicAnswers: row.publicAnswers ?? {},
      privateAnswers: row.privateAnswers ?? {},
      consent: row.consent ?? null,
      vitals: store.listVitals(row.id),
      labs: store.listLabs(row.id),
      notes: store.listNotes(row.id),
      documents: store.listDocuments(row.id).map((document) => ({
        id: document.id, filename: document.filename, mimeType: document.mimeType,
        sizeBytes: document.sizeBytes, createdAt: document.createdAt,
      })),
      corrections: store.listCorrections({ pharmacyId: pharmacy.id, consultationId: row.id }),
    }));
    const first = rows.find((row) => row.privateAnswers?.fullName) ?? rows[0];
    const exportData = {
      format: 'pharmasoins-patient-export',
      version: 1,
      generatedAt: stamp(),
      pharmacy: { id: pharmacy.id, name: pharmacy.name },
      patient: {
        patientId: key,
        fullName: first.privateAnswers?.fullName ?? '',
        dateOfBirth: first.privateAnswers?.dateOfBirth ?? '',
        phone: first.privateAnswers?.phone ?? '',
      },
      caseCount: cases.length,
      cases,
      holds: store.listLegalHolds({ pharmacyId: pharmacy.id, patientId: key }),
    };
    const lines = [
      `Dossier ${key} — ${pharmacy.name}`,
      `Nom : ${exportData.patient.fullName || '(non fourni)'}`,
      `Date de naissance : ${exportData.patient.dateOfBirth || '(non fournie)'}`,
      `Téléphone : ${exportData.patient.phone || '(non fourni)'}`,
      `Cas : ${cases.length}`,
      '',
    ];
    for (const item of cases) {
      lines.push(`- ${item.submittedAt ?? item.createdAt} · ${item.kind} · ${item.status}`);
      for (const [field, value] of Object.entries(item.publicAnswers ?? {})) {
        if (value === undefined || value === null || value === '') continue;
        lines.push(`  ${field} : ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
      }
      if (item.vitals.length) lines.push(`  signes vitaux : ${item.vitals.length}`);
      if (item.labs.length) lines.push(`  analyses : ${item.labs.length}`);
      if (item.documents.length) lines.push(`  documents : ${item.documents.length}`);
      for (const correction of item.corrections) lines.push(`  correction ${correction.at} : ${correction.note}`);
    }
    return { ok: true, patientId: key, json: exportData, text: `${lines.join('\n')}\n` };
  }

  // Lawful erasure: an explicit confirmation, blocked by any active legal hold, scrubbing this tenant's
  // rows for the dossier. The audit trail is preserved and the offline encrypted backups are NOT
  // rewritten — the response says both plainly.
  function staffErasePatient({ pharmacyId, patientId, confirm } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const key = String(patientId ?? '');
    if (!PATIENT_ID.test(key)) return fail('patient-not-found');
    if (confirm !== true) return fail('erase-unconfirmed');
    if (!store.listConsultationsForPatient(pharmacy.id, key).length) return fail('patient-not-found');
    const result = store.erasePatientData({ pharmacyId: pharmacy.id, patientId: key, at: stamp() });
    // The store re-checks the hold inside BEGIN IMMEDIATE; its refusal wins over the earlier read.
    if (result.ok === false) return fail(result.code);
    return {
      ok: true,
      erased: result.erased,
      erasedAt: result.erasedAt,
      warning: 'Les sauvegardes chiffrées déjà exportées ne sont pas réécrites; conservez la trace de cette demande.',
    };
  }

  // Patients whose latest activity is older than the retention period. An active legal hold (on the
  // dossier or on one of its cases) excludes the dossier from the schedule.
  function retentionCandidates(pharmacyId) {
    const policy = retentionPolicy(pharmacyId);
    const cutoffMs = now().getTime() - policy.clinicalRetentionDays * 24 * 60 * 60 * 1000;
    const cutoff = new Date(cutoffMs).toISOString();
    const patients = store.listPatientsSummary(pharmacyId)
      // An already erased dossier is a tombstone: it never reappears in a preview or a run.
      .filter((row) => !row.erasedAt)
      .filter((row) => row.latestAt && String(row.latestAt) < cutoff)
      .filter((row) => !store.hasActiveLegalHold({ pharmacyId, patientId: row.patientId }))
      .map((row) => ({ patientId: row.patientId, latestAt: row.latestAt, cases: row.cases.length }));
    return { policy: { ...policy, cutoff }, patients };
  }

  function staffRetentionPreview({ pharmacyId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const { policy, patients } = retentionCandidates(pharmacy.id);
    return { ok: true, policy, patients, total: patients.length };
  }

  // Applies the schedule: erasure scrub per eligible dossier. Every erasure is its own audit decision,
  // and a held dossier is never included.
  function staffRetentionRun({ pharmacyId, staffUser = null, confirm } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    if (confirm !== true) return fail('retention-unconfirmed');
    const { policy, patients } = retentionCandidates(pharmacy.id);
    const erased = [];
    const held = [];
    for (const patient of patients) {
      // Each erasure runs in its own BEGIN IMMEDIATE transaction and re-checks the hold there; a hold
      // placed after the preview therefore moves the dossier to `held` instead of being erased.
      const result = store.erasePatientData({ pharmacyId: pharmacy.id, patientId: patient.patientId, at: stamp() });
      if (result.ok === false) {
        held.push({ patientId: patient.patientId, code: result.code });
        continue;
      }
      erased.push({ patientId: patient.patientId, cases: result.erased.cases, erasedAt: result.erasedAt });
      // One audit entry per purged dossier: the aggregate request entry alone cannot name which
      // dossiers were anonymized. `insertClinicalAudit` is re-entrant, so this is not a second write
      // path for the clinical rows themselves.
      try {
        store.insertClinicalAudit({
          id: randomUUID(), at: stamp(), pharmacyId: pharmacy.id, actor: staffUser,
          actorRole: staffUser ? staffRoleResolver(staffUser, pharmacy.id) : null,
          action: 'retention-erase', objectType: 'patient', objectId: patient.patientId,
          patientId: patient.patientId, purpose: `retention-${policy.clinicalRetentionDays}d`,
          outcome: 'success',
        });
      } catch { /* the chain verifier exposes a missing entry */ }
    }
    return {
      ok: true,
      policy,
      erased,
      held,
      total: erased.length,
      note: 'Sauvegardes chiffrées hors ligne non réécrites; le journal d’accès est conservé.',
    };
  }


  // ---- Aperçu (complete copy / de-identified copy) ----
  function staffPreview({ pharmacyId, consultationId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const vitals = store.listVitals(consultation.id);
    const labs = store.listLabs(consultation.id);
    const calculations = computeCaseMetrics({
      consultation, vitals, labs, clinicalMeta: consultation.clinicalMeta ?? {}, now: now(),
    });
    return {
      ok: true,
      preview: buildConsultationPreview({
        consultation, vitals, labs, calculations, locale: consultation.locale,
      }),
      // The AI-facing copy is a structural whitelist of codes: no identity, free text, attachment,
      // note or date can appear in it, and nothing is transmitted anywhere.
      deidentifiedPreview: buildStructuredCopy({ consultation, vitals, labs }),
      calculations,
    };
  }

  // Withdrawing a confirmed encounter is an explicit staff action over existing statuses: a booked
  // window is released and the patient is told; nothing is deleted from the pharmacy record.
  function staffSetStatus({ pharmacyId, consultationId, status: next } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (next !== 'cancelled') return fail('not-supported');
    if (!['submitted', 'booked'].includes(consultation.status)) return fail('not-submittable');
    return attempt(() => store.tx(() => {
      const at = stamp();
      const block = store.bookedBlockForConsultation(consultation.id);
      if (!store.cancelConsultation({ id: consultation.id, pharmacyId: pharmacy.id, at })) {
        throw new Refusal('not-submittable');
      }
      if (block && !store.releaseBlock({ id: block.id, pharmacyId: pharmacy.id, at })) {
        throw new Refusal('not-submittable');
      }
      notify({
        audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id,
        kind: 'consultation-cancelled',
        payload: { consultationId: consultation.id, ...(block ? windowPayload(block) : {}) }, at,
      });
      return { ok: true, status: 'cancelled', booking: null };
    }));
  }

  // Responsible-pharmacist acknowledgement. It is explicit, attributed and distinct from the
  // notification read flag and from opening the dossier; a technician may assist the case without
  // accepting clinical responsibility for it.
  function staffAssign({ pharmacyId, consultationId, staffUser } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const actor = cleanText(staffUser, 60);
    if (!actor) return fail('unauthenticated');
    return attempt(() => store.tx(() => {
      const at = stamp();
      if (!store.assignConsultation({
        id: consultation.id, pharmacyId: pharmacy.id, staffUser: actor, at,
      })) throw new Refusal('not-submittable');
      const fresh = store.getConsultationForPharmacy(pharmacy.id, consultation.id);
      return {
        ok: true, assignedTo: fresh.assignedTo, assignedAt: fresh.assignedAt,
        unchanged: consultation.assignedTo === actor,
      };
    }));
  }

  // One recorded contact attempt. The note is staff-private; the patient-facing tracking projection
  // gets only the attempt count and the last outcome.
  function staffContactAttempt({ pharmacyId, consultationId, staffUser, outcome, note } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (consultation.status === 'cancelled') return fail('not-submittable');
    if (!CONTACT_OUTCOMES.includes(outcome)) return fail('invalid-outcome');
    const hasNote = note !== undefined && note !== null && note !== '';
    const text = hasNote ? cleanText(note, 500) : null;
    if (hasNote && !text) return fail('invalid-note');
    const attempt = {
      outcome, note: text, actor: String(staffUser ?? '').slice(0, 60), at: stamp(),
    };
    const log = store.addContactAttempt({
      id: consultation.id, pharmacyId: pharmacy.id, attempt, at: attempt.at,
    });
    if (!log) return fail('consultation-not-found');
    return {
      ok: true, contactAttemptCount: log.length, lastContactOutcome: attempt.outcome,
      contactAttempts: log,
    };
  }

  // Month badges for the staff calendar: booked appointments per Toronto day, never a patient detail.
  function staffMonthCalendar({ pharmacyId, month } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const value = String(month ?? '');
    if (!MONTH.test(value)) return fail('invalid-month');
    const [year, monthNumber] = value.split('-').map(Number);
    const start = Date.UTC(year, monthNumber - 1, 1) - 24 * 60 * 60 * 1000;
    const end = Date.UTC(year, monthNumber, 1) + 24 * 60 * 60 * 1000;
    return {
      ok: true,
      month: value,
      days: store.listMonthBlockCounts(pharmacy.id, start, end).filter((row) => row.day.startsWith(value)),
    };
  }

  // ---- pharmacist review attestation ----
  // The role is not inferred from a login: HTTP supplies it from the protected staff-account mapping.
  // An imported Réclamacie login has no clinical role by default, so it cannot attest.
  function staffAttestReview({ pharmacyId, consultationId, staffUser, role } = {}) {
    if (role !== 'pharmacist') return fail('role-unverified');
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!['submitted', 'booked', 'completed'].includes(consultation.status)) return fail('not-submittable');
    // The write side of the restore rule: a current review exists only with the evidence the restore
    // can re-verify. Attesting a legacy row without a declared source and submitted snapshot would
    // create a review no backup could ever prove, refusing every later restore of this tenant.
    if ((consultation.originalSource ?? null) === null || consultation.submittedPublicAnswers === null) {
      return fail('review-evidence-missing');
    }
    const digest = caseDigest(consultation);
    const current = store.currentReview(consultation.id);
    if (current && current.digest === digest) return { ok: true, review: current, idempotent: true };
    if (current) return fail('review-stale');
    const review = {
      id: randomUUID(), consultationId: consultation.id, pharmacyId, reviewer: String(staffUser ?? '').slice(0, 60),
      role, digest, digestVersion: CASE_DIGEST_VERSION,
      revision: consultation.revision, createdAt: stamp(),
    };
    store.addReview(review);
    return { ok: true, review: store.currentReview(consultation.id) };
  }

  function staffGetOpeningHours({ pharmacyId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    return { ok: true, openingHours: store.getOpeningHours(pharmacy.id) };
  }

  function staffSetOpeningHours({ pharmacyId, hours } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const normalized = normalizeOpeningHours(hours);
    if (!normalized.ok) return fail(normalized.code);
    return {
      ok: true,
      openingHours: store.setOpeningHours({ pharmacyId: pharmacy.id, hours: normalized.value, at: stamp() }),
    };
  }

  function staffSetUrgency({ pharmacyId, consultationId, urgency } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const level = String(urgency ?? '');
    if (!URGENCIES.includes(level)) return fail('invalid-urgency');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    store.setConsultationUrgency({ id: consultation.id, pharmacyId: pharmacy.id, urgency: level, at: stamp() });
    return { ok: true, urgency: level };
  }

  function staffUpdateProgressStep({ pharmacyId, consultationId, step, done } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const stepId = String(step ?? '');
    if (!WORKFLOW_STEP_IDS.includes(stepId) || typeof done !== 'boolean') return fail('invalid-step');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const nextSteps = { ...(consultation.workflowSteps ?? {}), [stepId]: done };
    store.setConsultationWorkflowSteps({
      id: consultation.id, pharmacyId: pharmacy.id, workflowStepsJson: JSON.stringify(nextSteps), at: stamp(),
    });
    const updated = store.getConsultationForPharmacy(pharmacy.id, consultation.id);
    return {
      ok: true,
      progressSteps: computeProgressSteps(updated, {
        hasReview: Boolean(store.currentReview(consultation.id)),
        hasNotes: store.listNotes(consultation.id).length > 0,
        hasFollowUps: store.listFollowUpsForConsultation(pharmacy.id, consultation.id).length > 0,
      }),
    };
  }

  function ensureAndBookSlot({ pharmacyId, startsAt, staffUser = 'staff', consultationId = null, followUpId = null }) {
    const ts = Number(startsAt);
    if (!Number.isSafeInteger(ts) || ts <= 0 || ts % 60_000 !== 0) {
      throw new Refusal('invalid-slot');
    }
    store.releaseExpiredHolds(now().getTime());
    const at = stamp();
    let block = store.getLiveBlockAt(pharmacyId, ts);
    if (block) {
      if (consultationId && block.state === 'booked' && block.consultationId === consultationId) return block;
      if (followUpId && block.state === 'booked' && block.followUpId === followUpId) return block;
      if (block.state !== 'open') throw new Refusal('block-unavailable');
    } else {
      const id = randomUUID();
      store.insertBlock({
        id, pharmacyId, startsAt: ts,
        createdBy: String(staffUser ?? 'staff').slice(0, 60), createdAt: at, updatedAt: at,
      });
      block = store.getBlock(id);
    }
    if (followUpId) {
      if (!store.assignBlockToFollowUp({ id: block.id, pharmacyId, followUpId, at })) {
        throw new Refusal('block-unavailable');
      }
    } else if (consultationId) {
      if (!store.assignBlock({ id: block.id, pharmacyId, consultationId, at })) {
        throw new Refusal('block-unavailable');
      }
    }
    return store.getBlock(block.id);
  }

  function addDaysIso(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  }

  function staffCreateStandaloneFollowUp({
    pharmacyId, staffUser, locale = 'fr', firstName, lastName, phone, ramq,
    rxNumber, rxRef, actType, firstDueOn, intervalDays, plannedCount = 1,
    urgency = 'non-urgent', initials, note, scheduledAt,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const caseLocale = isLocale(locale) ? locale : 'fr';
    const fn = cleanText(firstName, 60);
    const ln = cleanText(lastName, 60);
    const ph = cleanText(phone, 40);
    if (!fn || !ln || !ph) return fail('invalid-follow-up');
    const count = plannedCount === undefined || plannedCount === null || plannedCount === '' ? 1 : Number(plannedCount);
    if (!Number.isInteger(count) || count < 1 || count > 12) return fail('invalid-follow-up');
    const interval = intervalDays === undefined || intervalDays === null || intervalDays === '' ? null : Number(intervalDays);
    if (count > 1 && (!Number.isInteger(interval) || interval < 1 || interval > 365)) return fail('invalid-follow-up');
    if (count === 1 && interval !== null && (!Number.isInteger(interval) || interval < 1 || interval > 365)) return fail('invalid-follow-up');
    const urg = urgency === undefined || urgency === null || urgency === '' ? 'non-urgent' : String(urgency);
    if (!URGENCIES.includes(urg)) return fail('invalid-urgency');
    const wantsSlot = scheduledAt !== undefined && scheduledAt !== null && scheduledAt !== '';
    const slotMs = wantsSlot ? Number(scheduledAt) : null;
    if (wantsSlot && (!Number.isSafeInteger(slotMs) || slotMs <= 0 || slotMs % 60_000 !== 0)) return fail('invalid-slot');
    const dueStart = firstDueOn ? asDateOnly(firstDueOn) : (slotMs ? torontoDay(slotMs) : torontoToday());
    if (!dueStart) return fail('invalid-due-date');
    const ramqRaw = typeof ramq === 'string' ? ramq.trim().toUpperCase() : '';
    const ramqClean = ramqRaw ? (normalizeRamq(ramqRaw) ?? cleanText(ramqRaw, 14)) : null;
    if (ramqRaw && !ramqClean) return fail('invalid-follow-up');
    const rx = cleanText(rxNumber, 64);
    const ref = cleanText(rxRef, 64);
    const act = cleanText(actType, 120);
    const init = cleanText(initials, 16);
    const noteText = note ? cleanText(note, NOTE_MAX) : null;
    if (note && !noteText) return fail('invalid-note');
    const priority = urg === 'urgent' ? 1 : urg === 'semi-urgent' ? 2 : 3;
    const at = stamp();
    const actor = String(staffUser ?? 'staff').slice(0, 60);
    return attempt(() => store.tx(() => {
      const accountId = randomUUID();
      const consultationId = randomUUID();
      const fullName = `${fn} ${ln}`;
      const reason = [act, rx ? `Rx ${rx}` : null].filter(Boolean).join(' · ') || 'Suivi clinique';
      const privateAnswers = { firstName: fn, lastName: ln, fullName, phone: ph, ...(ramqClean ? { ramq: ramqClean } : {}) };
      store.insertSystemAccount({
        id: accountId, emailNormalized: `invitation+${accountId}@invalid.local`,
        passwordHash: `disabled:${sha256(accountId)}`, locale: caseLocale, createdAt: at, disabledAt: at,
      });
      store.insertConsultation({
        id: consultationId, accountId, locale: caseLocale,
        publicAnswers: { reason }, privateAnswers,
        kind: 'consultation', formVersion: FORM_VERSIONS.consultation,
        channel: 'phone', urgency: urg, createdAt: at,
      });
      store.db.prepare(`UPDATE consultations SET pharmacy_id = ?, follow_up = 1, status = 'completed',
        closure_kind = 'clinical', completed_at = ?, updated_at = ? WHERE id = ?`)
        .run(pharmacy.id, at, at, consultationId);
      store.linkRamq({ consultationId, pharmacyId: pharmacy.id, privateAnswers, at });
      const createdIds = [];
      for (let idx = 0; idx < count; idx += 1) {
        const id = randomUUID();
        const dueOn = idx === 0 ? dueStart : addDaysIso(dueStart, idx * (interval ?? 0));
        store.insertFollowUp({
          id, consultationId, pharmacyId: pharmacy.id, status: 'pending',
          dueOn, priority, note: noteText, createdBy: actor, createdAt: at, legacy: false,
          rxNumber: rx, rxRef: ref, actType: act, intervalDays: interval,
          plannedCount: count, occurrenceIndex: idx + 1, initials: init,
          patientFirstName: fn, patientLastName: ln, patientPhone: ph, patientRamq: ramqClean,
          urgency: urg, scheduledAt: idx === 0 ? slotMs : null,
        });
        createdIds.push(id);
      }
      let firstBooking = null;
      if (wantsSlot && createdIds.length > 0) {
        firstBooking = blockView(ensureAndBookSlot({
          pharmacyId: pharmacy.id, startsAt: slotMs, staffUser: actor, followUpId: createdIds[0],
        }));
      }
      const created = createdIds.map((id) => {
        const row = store.getFollowUp(pharmacy.id, id);
        return followUpView(row, row.id === createdIds[0] ? store.bookedBlockForFollowUp(row.id) : null);
      });
      return {
        ok: true,
        consultationId,
        followUps: created,
        booking: firstBooking,
      };
    }));
  }

  // ---- follow-up children ----
  function followUpInput({ dueOn, priority, note } = {}) {
    const due = dueOn === undefined || dueOn === null || dueOn === '' ? null : String(dueOn);
    if (due && !asDateOnly(due)) return fail('invalid-due-date');
    const level = priority === undefined || priority === null ? 2 : Number(priority);
    if (!FOLLOW_UP_PRIORITIES.includes(level)) return fail('invalid-priority');
    const text = note === undefined || note === null || note === '' ? null : cleanText(note, NOTE_MAX);
    if (note && !text) return fail('invalid-note');
    return { ok: true, dueOn: due, priority: level, note: text };
  }

  function staffCreateFollowUp({ pharmacyId, consultationId, staffUser, dueOn, priority, note } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const input = followUpInput({ dueOn, priority, note });
    if (!input.ok) return fail(input.code);
    const item = {
      id: randomUUID(), consultationId: consultation.id, pharmacyId: pharmacy.id, status: 'pending',
      dueOn: input.dueOn, priority: input.priority, note: input.note,
      createdBy: String(staffUser ?? '').slice(0, 60), createdAt: stamp(),
    };
    store.insertFollowUp(item);
    return { ok: true, followUps: store.listFollowUpsForConsultation(pharmacy.id, consultation.id).map((row) => followUpView(row)) };
  }

  function staffUpdateFollowUp({ pharmacyId, followUpId, revision, dueOn, priority, note } = {}) {
    const item = store.getFollowUp(String(pharmacyId ?? ''), String(followUpId ?? ''));
    if (!item) return fail('follow-up-not-found');
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    const input = followUpInput({ dueOn, priority, note });
    if (!input.ok) return fail(input.code);
    const at = stamp();
    if (!store.updateFollowUp({
      id: item.id, pharmacyId: item.pharmacyId, revision, dueOn: input.dueOn,
      priority: input.priority, note: input.note, at,
    })) return fail('revision-conflict');
    return { ok: true, followUp: followUpView(store.getFollowUp(item.pharmacyId, item.id)) };
  }

  function staffCompleteFollowUp({ pharmacyId, followUpId, revision, note } = {}) {
    const item = store.getFollowUp(String(pharmacyId ?? ''), String(followUpId ?? ''));
    if (!item) return fail('follow-up-not-found');
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    const text = cleanText(note, NOTE_MAX);
    if (!text) return fail('note-required');
    const at = stamp();
    if (!store.completeFollowUp({ id: item.id, pharmacyId: item.pharmacyId, revision, note: text, at })) {
      return fail('revision-conflict');
    }
    return { ok: true, followUp: followUpView(store.getFollowUp(item.pharmacyId, item.id)) };
  }

  function staffCancelFollowUp({ pharmacyId, followUpId, revision } = {}) {
    const item = store.getFollowUp(String(pharmacyId ?? ''), String(followUpId ?? ''));
    if (!item) return fail('follow-up-not-found');
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    const at = stamp();
    const block = store.bookedBlockForFollowUp(item.id);
    if (block) store.releaseBlock({ id: block.id, pharmacyId: item.pharmacyId, at });
    if (!store.cancelFollowUp({ id: item.id, pharmacyId: item.pharmacyId, revision, at })) return fail('revision-conflict');
    return { ok: true, followUp: followUpView(store.getFollowUp(item.pharmacyId, item.id)) };
  }

  // A follow-up appointment is a staff booking of an open window or direct slot timestamp. The
  // follow-up stays pending until its work is explicitly completed; the appointment is separate from the work state.
  function staffBookFollowUp({ pharmacyId, staffUser, followUpId, blockId, startsAt } = {}) {
    const item = store.getFollowUp(String(pharmacyId ?? ''), String(followUpId ?? ''));
    if (!item || item.status !== 'pending') return fail('follow-up-not-found');
    const wantsDirect = (blockId === undefined || blockId === null || blockId === '')
      && startsAt !== undefined && startsAt !== null && startsAt !== '';
    return attempt(() => store.tx(() => {
      store.releaseExpiredHolds(now().getTime());
      const existing = store.bookedBlockForFollowUp(item.id);
      if (wantsDirect) {
        const ts = Number(startsAt);
        if (existing && existing.startsAt === ts) {
          return { ok: true, booking: blockView(existing), unchanged: true, followUp: followUpView(item, existing) };
        }
        const at = stamp();
        if (existing && !store.releaseBlock({ id: existing.id, pharmacyId: item.pharmacyId, at })) throw new Refusal('slot-taken');
        const booked = ensureAndBookSlot({
          pharmacyId: item.pharmacyId, startsAt: ts, staffUser, followUpId: item.id,
        });
        store.db.prepare('UPDATE consultation_follow_ups SET scheduled_at = ?, updated_at = ? WHERE id = ? AND pharmacy_id = ?')
          .run(ts, at, item.id, item.pharmacyId);
        const updated = store.getFollowUp(item.pharmacyId, item.id);
        return { ok: true, booking: blockView(booked), followUp: followUpView(updated, booked) };
      }
      const target = store.getBlockForPharmacy(item.pharmacyId, String(blockId ?? ''));
      if (!target) return fail('slot-not-found');
      if (existing && existing.id === target.id) {
        return { ok: true, booking: blockView(existing), unchanged: true, followUp: followUpView(item, existing) };
      }
      if (target.state !== 'open') return fail('slot-taken');
      const at = stamp();
      if (existing && !store.releaseBlock({ id: existing.id, pharmacyId: item.pharmacyId, at })) throw new Refusal('slot-taken');
      if (!store.assignBlockToFollowUp({
        id: target.id, pharmacyId: item.pharmacyId, followUpId: item.id, at,
      })) throw new Refusal('slot-taken');
      return {
        ok: true, booking: blockView(store.getBlock(target.id)),
        followUp: followUpView(item, store.getBlock(target.id)),
      };
    }));
  }

  // A staff booking of a submitted case: supports either an existing `blockId` or direct `startsAt`.
  function staffBookConsultation({ pharmacyId, staffUser, consultationId, blockId, startsAt } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const wantsDirect = (blockId === undefined || blockId === null || blockId === '')
      && startsAt !== undefined && startsAt !== null && startsAt !== '';
    return attempt(() => store.tx(() => {
      const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      store.releaseExpiredHolds(now().getTime());
      const existing = store.bookedBlockForConsultation(consultation.id);
      if (wantsDirect) {
        const ts = Number(startsAt);
        if (existing && existing.startsAt === ts) {
          return { ok: true, booking: blockView(existing), unchanged: true, status: consultation.status };
        }
        if (consultation.status !== 'submitted') return fail('not-bookable');
        const at = stamp();
        if (!store.bookConsultation({ id: consultation.id, accountId: consultation.accountId, pharmacyId: pharmacy.id, at })) {
          throw new Refusal('not-bookable');
        }
        const booked = ensureAndBookSlot({
          pharmacyId: pharmacy.id, startsAt: ts, staffUser, consultationId: consultation.id,
        });
        const payload = { consultationId: consultation.id, ...windowPayload(booked) };
        notify({ audience: 'staff', pharmacyId: pharmacy.id, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
        notify({ audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
        return { ok: true, status: 'booked', booking: blockView(booked) };
      }
      const target = store.getBlockForPharmacy(pharmacy.id, String(blockId ?? ''));
      if (!target) return fail('slot-not-found');
      if (existing && existing.id === target.id) {
        return { ok: true, booking: blockView(existing), unchanged: true, status: consultation.status };
      }
      if (consultation.status !== 'submitted') return fail('not-bookable');
      if (target.state !== 'open') return fail('slot-taken');
      const at = stamp();
      if (!store.bookConsultation({ id: consultation.id, accountId: consultation.accountId, pharmacyId: pharmacy.id, at })) {
        throw new Refusal('not-bookable');
      }
      if (!store.assignBlock({ id: target.id, pharmacyId: pharmacy.id, consultationId: consultation.id, at })) {
        throw new Refusal('slot-taken');
      }
      const payload = { consultationId: consultation.id, ...windowPayload(target) };
      notify({ audience: 'staff', pharmacyId: pharmacy.id, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
      notify({ audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
      return { ok: true, status: 'booked', booking: blockView(store.getBlock(target.id)) };
    }));
  }

  // ---- QR invitations (staff-created new-Rx case only) ----
  const INVITATION_TTL = 30 * 60 * 1000;
  const INVITATION_SESSION_TTL = 2 * 60 * 60 * 1000;

  function staffCreateInvitation({ pharmacyId, consultationId, staffUser, ttlMs = INVITATION_TTL } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    // The QR form is bound to whichever case the staff member created: a counter consultation and a
    // new-Rx request use the same single-use, form-only phone session.
    if (!CASE_KINDS.includes(consultation.kind)) return fail('not-supported');
    if (!editable(consultation)) return fail('already-submitted');
    if (!Number.isInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 60 * 60 * 1000) return fail('invalid-expiry');
    const token = secret();
    const at = stamp();
    return store.tx(() => {
      store.revokePendingInvitations(pharmacy.id, consultation.id, at);
      store.insertInvitation({
        id: randomUUID(), pharmacyId: pharmacy.id, consultationId: consultation.id,
        tokenHash: sha256(token), createdBy: String(staffUser ?? '').slice(0, 60),
        createdAt: at, expiresAt: new Date(now().getTime() + ttlMs).toISOString(),
      });
      return {
        ok: true, token, expiresAt: new Date(now().getTime() + ttlMs).toISOString(),
        consultationId: consultation.id,
      };
    });
  }

  function staffRevokeInvitation({ pharmacyId, consultationId } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    store.revokePendingInvitations(consultation.pharmacyId, consultation.id, stamp());
    return { ok: true, invitations: store.listInvitations(consultation.pharmacyId, consultation.id) };
  }

  function findInvitation(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    return store.findInvitationByHash(sha256(token));
  }

  function redeemInvitation({ token } = {}) {
    const invitation = findInvitation(token);
    if (!invitation) return fail('invitation-invalid');
    if (invitation.revokedAt || invitation.redeemedAt) return fail('invitation-invalid');
    if (now().getTime() >= Date.parse(invitation.expiresAt)) return fail('invitation-expired');
    const consultation = store.getConsultation(invitation.consultationId);
    if (!consultation || !editable(consultation) || consultation.pharmacyId !== invitation.pharmacyId) {
      return fail('invitation-invalid');
    }
    return attempt(() => store.tx(() => {
      if (!store.redeemInvitation({ id: invitation.id, at: stamp() })) throw new Refusal('invitation-invalid');
      const sessionToken = secret();
      const created = stamp();
      store.insertInvitationSession({
        id: randomUUID(), invitationId: invitation.id, consultationId: consultation.id,
        pharmacyId: invitation.pharmacyId, tokenHash: sha256(sessionToken), createdAt: created,
        expiresAt: new Date(now().getTime() + INVITATION_SESSION_TTL).toISOString(),
      });
      return {
        ok: true, sessionToken, expiresAt: new Date(now().getTime() + INVITATION_SESSION_TTL).toISOString(),
        consultation: patientConsultationView(store.getConsultation(consultation.id)),
        pharmacyName: store.getPharmacy(invitation.pharmacyId)?.name ?? '',
      };
    }));
  }

  function invitationSession(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const session = store.findInvitationSessionByHash(sha256(token));
    if (!session || session.endedAt || now().getTime() >= Date.parse(session.expiresAt)) return null;
    return session;
  }

  function invitationCase({ sessionToken } = {}) {
    const session = invitationSession(sessionToken);
    if (!session) return fail('invitation-invalid');
    const consultation = store.getConsultation(session.consultationId);
    if (!consultation || consultation.pharmacyId !== session.pharmacyId) return fail('invitation-invalid');
    if (!editable(consultation)) return fail('already-submitted');
    return {
      ok: true, consultation: patientConsultationView(consultation),
      pharmacyName: store.getPharmacy(session.pharmacyId)?.name ?? '',
    };
  }

  function invitationSave({ sessionToken, ...rest } = {}) {
    const session = invitationSession(sessionToken);
    if (!session) return fail('invitation-invalid');
    const consultation = store.getConsultation(session.consultationId);
    if (!consultation || !editable(consultation)) return fail('already-submitted');
    return saveConsultation({ ...rest, accountId: consultation.accountId, consultationId: consultation.id });
  }

  function invitationSubmit({ sessionToken, ...rest } = {}) {
    const session = invitationSession(sessionToken);
    if (!session) return fail('invitation-invalid');
    const consultation = store.getConsultation(session.consultationId);
    if (!consultation || !editable(consultation)) return fail('already-submitted');
    return submitConsultation({
      ...rest, accountId: consultation.accountId, consultationId: consultation.id,
      pharmacyId: consultation.pharmacyId,
    });
  }

  // ---- patient lifecycle (own cases only) ----
  function patientHide({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    if (!store.getConsultationForAccount(accountId, String(consultationId ?? ''))) return fail('consultation-not-found');
    return { ok: true, hidden: store.hideConsultation(String(consultationId), accountId, stamp()) };
  }

  function patientRestore({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    if (!store.getConsultationForAccount(accountId, String(consultationId ?? ''))) return fail('consultation-not-found');
    return { ok: true, restored: store.restoreConsultation(String(consultationId), accountId, stamp()) };
  }

  function patientDeleteDraft({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!editable(consultation)) return fail('delete-not-allowed');
    return store.tx(() => {
      if (!store.deleteDraftConsultation(consultation.id, accountId)) throw new Refusal('delete-not-allowed');
      return { ok: true, deleted: true };
    });
  }

  function patientCancelDraft({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return store.tx(() => {
      const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      if (!editable(consultation)) return fail('cancel-not-allowed');
      const at = stamp();
      if (!store.cancelDraftConsultation(consultation.id, accountId, at)) throw new Refusal('cancel-not-allowed');
      store.revokePendingInvitations(consultation.pharmacyId, consultation.id, at);
      store.endInvitationSessions(consultation.id, at);
      return { ok: true, status: 'cancelled' };
    });
  }

  function listHiddenConsultations({ accountId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return { ok: true, consultations: store.listHiddenConsultationsByAccount(accountId).map(queueItem) };
  }


  function staffAddNote({ pharmacyId, consultationId, staffUser, body } = {}) {
    const text = cleanText(body, NOTE_MAX);
    if (!text) return fail('invalid-note');
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const note = {
      consultationId: consultation.id, staffUser: String(staffUser ?? '').slice(0, 60),
      pharmacyId, body: text, createdAt: stamp(),
    };
    store.addNote(note);
    return { ok: true, notes: store.listNotes(consultation.id) };
  }

  // A technician may assist or correct the same versioned form. This is a staff-authorised,
  // staff-attributed write; it never uses the phone capability, never changes the patient's original
  // submission, and any relevant change invalidates the pharmacist review that attested it.
  function staffAssist({
    pharmacyId, consultationId, staffUser, revision, publicAnswers, privateAnswers, operationId,
    finalComment,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const current = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!current) return fail('consultation-not-found');
    if (!CASE_KINDS.includes(current.kind)) return fail('not-supported');
    if (!editable(current) && !['submitted', 'booked'].includes(current.status)) return fail('already-submitted');
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    if (typeof operationId !== 'string' || !OPERATION.test(operationId)) return fail('invalid-operation');
    const formVersion = current.formVersion;
    const publicLayer = publicAnswers === undefined
      ? { ok: true, answers: current.publicAnswers }
      : normalizeAnswersFor(formVersion, publicAnswers);
    if (!publicLayer.ok) return fail(publicLayer.code);
    const privateLayer = privateAnswers === undefined
      ? { ok: true, answers: current.privateAnswers }
      : normalizePrivateAnswers(privateAnswers, { requireComplete: false });
    if (!privateLayer.ok) return fail(privateLayer.code);
    const commentLayer = normalizeFinalComment(finalComment);
    if (!commentLayer.ok) return fail(commentLayer.code);
    const actor = String(staffUser ?? '').slice(0, 60);
    // The binding uses the exact comment that is stored: redaction happens once, before the hash, so a
    // replay and a restore recompute the same canonical value (the patient-save path does the same).
    const matchers = buildPrivateMatchers(privateLayer.answers);
    const comment = commentLayer.value === null ? null : redact(commentLayer.value, matchers);
    const binding = amendmentBinding({
      consultationId: current.id, pharmacyId: pharmacy.id, actor, baseRevision: revision,
      publicAnswers: publicLayer.answers, privateAnswers: privateLayer.answers, comment,
    });
    const replay = (stored) => ({
      ok: true, idempotent: true, revision: stored.resultingRevision, amended: true,
      reviewInvalidated: true, operationCreatedAt: stored.createdAt,
    });
    try {
      return store.tx(() => {
        const fresh = store.getConsultationForPharmacy(pharmacy.id, current.id);
        if (!fresh) return fail('consultation-not-found');
        if (!editable(fresh) && !['submitted', 'booked'].includes(fresh.status)) return fail('already-submitted');
        const existing = store.getAmendment(fresh.id, operationId);
        if (existing) {
          if (existing.bindingHash !== binding) return fail('operation-conflict');
          return replay(existing);
        }
        if (fresh.revision !== revision) return fail('revision-conflict');
        const at = stamp();
        // The pre-assist baseline is captured before the first staff mutation, once, in the same
        // transaction. An empty draft baseline is stored as empty and is never presented as a patient
        // submission; `original_source` records which evidence is the patient's.
        if (editable(fresh)) store.captureBaselineIfAbsent({ id: fresh.id, at });
        const summary = fresh.kind === 'new-rx'
          ? buildNewRxSummary(publicLayer.answers, { locale: fresh.locale })
          : buildSummary(publicLayer.answers, {
            redFlags: fresh.transcriptFlags?.redFlags ?? [], locale: fresh.locale,
          });
        if (!store.updateAssistedConsultation({
          id: fresh.id, pharmacyId: pharmacy.id, revision, publicAnswers: publicLayer.answers,
          privateAnswers: privateLayer.answers, summary, at,
        })) return fail('revision-conflict');
        store.insertAmendment({
          id: randomUUID(), consultationId: fresh.id, pharmacyId: pharmacy.id, actor,
          baseRevision: revision, resultingRevision: revision + 1, operationId, bindingHash: binding,
          publicAnswers: publicLayer.answers, privateAnswers: privateLayer.answers,
          comment: comment ?? null, createdAt: at,
        });
        store.supersedeReviews(fresh.id, at, 'staff-amended');
        if (comment !== null) {
          store.db.prepare('UPDATE consultations SET final_comment = ? WHERE id = ?').run(comment, fresh.id);
        }
        return { ok: true, revision: revision + 1, amended: true, reviewInvalidated: true };
      });
    } catch (error) {
      // Two service instances can race the same operation; the UNIQUE constraint is the arbiter.
      if (/UNIQUE/i.test(String(error?.message || ''))) {
        const stored = store.getAmendment(current.id, operationId);
        if (stored && stored.bindingHash === binding) return replay(stored);
        return fail('operation-conflict');
      }
      if (error?.busy === true) return fail('busy');
      throw error;
    }
  }


  // A patient who cannot fill the QR form (counter or phone) still gets a complete, attributable
  // flow: the authenticated staff member enters the answers with the patient, records that the
  // patient consented, and submits once. The provenance source says exactly that, the staff member
  // and time are stored, the pre-entry state is kept as the baseline, and no label ever presents the
  // entry as the patient's own submission. The pharmacist still reviews and completes afterwards.
  function staffAssistedSubmit({
    pharmacyId, staffUser, consultationId, revision, publicAnswers, privateAnswers, operationId,
    consentDetails,
  } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const current = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
    if (!current) return fail('consultation-not-found');
    if (!CASE_KINDS.includes(current.kind)) return fail('not-supported');
    if (!Number.isInteger(revision) || revision < 0) return fail('invalid-revision');
    if (typeof operationId !== 'string' || !OPERATION.test(operationId)) return fail('invalid-operation');
    const actor = cleanText(staffUser, 60);
    if (!actor) return fail('invalid-actor');
    const consentLayer = normalizeConsent(consentDetails, { at: stamp(), channel: current.channel });
    if (!consentLayer.ok) return fail(consentLayer.code);
    // The patient's consent to collection and pharmacy-record retention is a statement the staff
    // member records in person. It is never implied by pressing submit.
    if (consentLayer.value?.collection !== true || consentLayer.value?.recordRetention !== true) {
      return fail('consent-required');
    }
    const publicLayer = normalizeAnswersFor(current.formVersion, publicAnswers, { requireComplete: true });
    if (!publicLayer.ok) return fail(publicLayer.code);
    const privateLayer = normalizePrivateAnswers(privateAnswers, { requireComplete: current.kind !== 'new-rx' });
    if (!privateLayer.ok) return fail(privateLayer.code);
    const binding = amendmentBinding({
      consultationId: current.id, pharmacyId: pharmacy.id, actor, baseRevision: revision,
      publicAnswers: publicLayer.answers, privateAnswers: privateLayer.answers, comment: null,
    });
    const replay = (stored) => ({
      ok: true, idempotent: true, status: 'submitted', revision: stored.resultingRevision,
      operationCreatedAt: stored.createdAt,
    });
    // A lost acknowledgement may be retried after the case is already submitted: the stored operation
    // replays to its own revision instead of being refused as a second submission.
    const stored = store.getAmendment(current.id, operationId);
    if (stored) return stored.bindingHash === binding ? replay(stored) : fail('operation-conflict');
    if (!editable(current)) return fail('already-submitted');
    try {
      return store.tx(() => {
        const fresh = store.getConsultationForPharmacy(pharmacy.id, current.id);
        if (!fresh) return fail('consultation-not-found');
        if (!editable(fresh)) return fail('already-submitted');
        const existing = store.getAmendment(fresh.id, operationId);
        if (existing) {
          if (existing.bindingHash !== binding) return fail('operation-conflict');
          return replay(existing);
        }
        if (fresh.revision !== revision) return fail('revision-conflict');
        const at = stamp();
        const summary = fresh.kind === 'new-rx'
          ? buildNewRxSummary(publicLayer.answers, { locale: fresh.locale })
          : buildSummary(publicLayer.answers, {
            redFlags: fresh.transcriptFlags?.redFlags ?? [], locale: fresh.locale,
          });
        if (!store.submitAssistedConsultation({
          id: fresh.id, pharmacyId: pharmacy.id, revision, publicAnswers: publicLayer.answers,
          privateAnswers: privateLayer.answers, summary, actor, at,
        })) return fail('revision-conflict');
        store.insertAmendment({
          id: randomUUID(), consultationId: fresh.id, pharmacyId: pharmacy.id, actor,
          baseRevision: revision, resultingRevision: revision + 1, operationId, bindingHash: binding,
          publicAnswers: publicLayer.answers, privateAnswers: privateLayer.answers, comment: null,
          createdAt: at,
        });
        store.endInvitationSessions(fresh.id, at);
        store.revokePendingInvitations(pharmacy.id, fresh.id, at);
        store.updateConsultationMeta({
          id: fresh.id, pharmacyId: pharmacy.id, at,
          consentJson: JSON.stringify({ ...consentLayer.value, channel: fresh.channel }),
        });
        store.supersedeReviews(fresh.id, at, 'staff-assisted-submission');
        store.addNotification({
          audience: 'staff', pharmacyId: pharmacy.id, consultationId: fresh.id,
          kind: fresh.kind === 'new-rx' ? 'new-rx-submitted' : 'consultation-submitted',
          payload: { consultationId: fresh.id, locale: fresh.locale, kind: fresh.kind, assisted: true },
          createdAt: at,
        });
        return { ok: true, status: 'submitted', revision: revision + 1, submittedAt: at, assistedBy: actor };
      });
    } catch (error) {
      if (/UNIQUE/i.test(String(error?.message || ''))) {
        const stored = store.getAmendment(current.id, operationId);
        if (stored && stored.bindingHash === binding) return replay(stored);
        return fail('operation-conflict');
      }
      if (error?.busy === true) return fail('busy');
      throw error;
    }
  }

  // Completion requires a documented note supplied in the same request. The transition is checked
  // inside the write transaction and a refusal throws, so the inserted note is rolled back and a
  // refused completion never leaves a note behind.
  function staffComplete({ pharmacyId, consultationId, staffUser, note, followUp = false, closureKind = 'clinical' } = {}) {
    const consultation = store.getConsultationForPharmacy(String(pharmacyId ?? ''), String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    const kind = closureKind === undefined || closureKind === null ? 'clinical' : String(closureKind);
    if (!['clinical', 'administrative'].includes(kind)) return fail('invalid-closure');
    const text = cleanText(note, NOTE_MAX);
    if (!text) return fail('note-required');
    const completable = (row) => Boolean(row) && (row.status === 'submitted' || row.status === 'booked');
    if (!completable(consultation)) return fail('not-submittable');
    const refused = new Error('completion-refused');
    try {
      return store.tx(() => {
        const fresh = store.getConsultationForPharmacy(String(pharmacyId ?? ''), consultation.id);
        if (!completable(fresh)) throw refused;
        const at = stamp();
        store.addNote({
          consultationId: consultation.id, staffUser: String(staffUser ?? '').slice(0, 60),
          pharmacyId, body: text, createdAt: at,
        });
        if (!store.completeConsultation({
          id: consultation.id, pharmacyId, at, followUp: followUp === true, closureKind: kind,
        })) throw refused;
        if (followUp === true) {
          store.insertFollowUp({
            id: randomUUID(), consultationId: consultation.id, pharmacyId, status: 'pending',
            dueOn: null, priority: 2, note: null,
            createdBy: String(staffUser ?? '').slice(0, 60), createdAt: at,
          });
        }
        return { ok: true, status: 'completed', closureKind: kind, notes: store.listNotes(consultation.id) };
      });
    } catch (error) {
      if (error === refused) return fail('not-submittable');
      throw error;
    }
  }

  // ---- callback calendar (P4) ----
  // 30-minute blocks, hold-then-confirm. Every mutation re-reads its rows inside the write
  // transaction, so exactly one of two concurrent confirms wins and the loser gets `slot-taken`.
  // Holds expire lazily on read; no timer.
  function slotDurationMs(pharmacyId) {
    const mins = pharmacyId ? store.getOpeningHours(pharmacyId)?.slotMinutes : null;
    return (Number.isInteger(mins) && mins > 0 ? mins : 30) * 60_000;
  }

  function blockView(block) {
    if (!block) return null;
    const stepMs = block.pharmacyId ? slotDurationMs(block.pharmacyId) : SLOT_MS;
    return {
      id: block.id, startsAt: block.startsAt, endsAt: block.startsAt + stepMs,
      state: block.state, holdExpiresAt: block.holdExpiresAt,
    };
  }

  const staffBlockView = (block) => ({
    ...blockView(block), consultationId: block.consultationId, followUpId: block.followUpId ?? null,
  });

  function windowPayload(block) {
    const stepMs = block?.pharmacyId ? slotDurationMs(block.pharmacyId) : SLOT_MS;
    return { startsAt: block.startsAt, endsAt: block.startsAt + stepMs };
  }

  function notify({ audience, pharmacyId, consultationId, kind, payload, at }) {
    store.addNotification({ audience, pharmacyId, consultationId, kind, payload, createdAt: at });
  }

  // Bounds are optional: a grid shows every window from the current one onwards unless the caller
  // narrows it. `from` starts one window back so a window in progress is still visible.
  function rangeBounds(from, to, stepMs = SLOT_MS) {
    const start = Number.isSafeInteger(from) ? from : now().getTime() - Math.max(SLOT_MS, stepMs);
    const end = Number.isSafeInteger(to) ? to : Number.MAX_SAFE_INTEGER;
    return { from: start, to: Math.max(start, end) };
  }

  function staffCreateBlocks({ pharmacyId, staffUser, startsAt, count = 1 } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const start = Number(startsAt);
    const total = Number(count ?? 1);
    const mins = store.getOpeningHours(pharmacy.id)?.slotMinutes ?? 30;
    const stepMs = mins * 60_000;
    if (!isAlignedSlot(start, mins)) return fail('slot-invalid');
    if (!Number.isInteger(total) || total < 1 || total > MAX_RANGE) return fail('slot-invalid');
    // A window that has elapsed can no longer be a callback; one still in progress is
    // legal, so the bound is the window's end, not its start.
    if (start + stepMs <= now().getTime()) return fail('slot-invalid');
    const at = stamp();
    return attempt(() => store.tx(() => {
      const blocks = [];
      for (let index = 0; index < total; index += 1) {
        const id = randomUUID();
        try {
          store.insertBlock({
            id, pharmacyId: pharmacy.id, startsAt: start + index * stepMs,
            createdBy: String(staffUser ?? '').slice(0, 60), createdAt: at, updatedAt: at,
          });
        } catch (error) {
          // The partial unique index, not a read-then-write, is what refuses a duplicate slot.
          if (/UNIQUE/i.test(String(error?.message || ''))) throw new Refusal('slot-exists');
          throw error;
        }
        blocks.push(store.getBlock(id));
      }
      return { ok: true, blocks: blocks.map(staffBlockView), now: now().getTime() };
    }));
  }

  function staffBlocks({ pharmacyId, from, to } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const bounds = rangeBounds(Number(from), Number(to), slotDurationMs(pharmacy.id));
    store.releaseExpiredHolds(now().getTime());
    return {
      ok: true,
      blocks: store.listBlocks(pharmacy.id, bounds).map(staffBlockView),
      now: now().getTime(),
      ...bounds,
    };
  }

  // An open or held window is withdrawn; a booked one also cancels the booking, because a staff
  // "cancel" on a booked slot must leave the patient informed rather than silently dropped.
  function staffCancelBlock({ pharmacyId, blockId } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    return attempt(() => store.tx(() => {
      store.releaseExpiredHolds(now().getTime());
      const block = store.getBlockForPharmacy(pharmacy.id, String(blockId ?? ''));
      if (!block || block.state === 'cancelled') return fail('slot-not-found');
      const at = stamp();
      if (block.state === 'booked' && block.followUpId) {
        // Cancelling a follow-up appointment releases the window and notifies the patient; the
        // follow-up work item itself stays pending, so the care task cannot silently disappear.
        const followUp = store.getFollowUp(pharmacy.id, block.followUpId);
        if (!followUp || !store.releaseBlock({ id: block.id, pharmacyId: pharmacy.id, at })) {
          throw new Refusal('slot-taken');
        }
        return {
          ok: true, block: staffBlockView(store.getBlock(block.id)),
          cancelledBooking: true, followUp: followUpView(followUp), now: now().getTime(),
        };
      }
      if (block.state === 'booked') {
        const consultation = store.getConsultationForPharmacy(pharmacy.id, block.consultationId);
        if (!consultation || !store.reopenConsultation({ id: consultation.id, pharmacyId: pharmacy.id, at })) {
          throw new Refusal('not-bookable');
        }
        if (!store.releaseBlock({ id: block.id, pharmacyId: pharmacy.id, at })) throw new Refusal('slot-taken');
        notify({
          audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id,
          kind: 'booking-cancelled', payload: { consultationId: consultation.id, ...windowPayload(block) }, at,
        });
        return { ok: true, block: staffBlockView(store.getBlock(block.id)), cancelledBooking: true, now: now().getTime() };
      }
      if (!store.cancelBlock({ id: block.id, pharmacyId: pharmacy.id, at })) throw new Refusal('slot-taken');
      return { ok: true, block: staffBlockView(store.getBlock(block.id)), cancelledBooking: false, now: now().getTime() };
    }));
  }

  // One transaction: release the old window, take the new one (by blockId or direct startsAt), notify once.
  function staffMoveBooking({ pharmacyId, staffUser, consultationId, blockId, startsAt } = {}) {
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const wantsDirect = (blockId === undefined || blockId === null || blockId === '')
      && startsAt !== undefined && startsAt !== null && startsAt !== '';
    return attempt(() => store.tx(() => {
      const consultation = store.getConsultationForPharmacy(pharmacy.id, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      if (consultation.status !== 'booked') return fail('not-bookable');
      store.releaseExpiredHolds(now().getTime());
      const current = store.bookedBlockForConsultation(consultation.id);
      if (!current) return fail('not-bookable');
      if (wantsDirect) {
        const ts = Number(startsAt);
        if (current.startsAt === ts) {
          return { ok: true, booking: blockView(current), unchanged: true, now: now().getTime() };
        }
        const at = stamp();
        if (!store.releaseBlock({ id: current.id, pharmacyId: pharmacy.id, at })) throw new Refusal('slot-taken');
        const booked = ensureAndBookSlot({
          pharmacyId: pharmacy.id, startsAt: ts, staffUser, consultationId: consultation.id,
        });
        notify({
          audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id,
          kind: 'booking-moved', payload: { consultationId: consultation.id, from: windowPayload(current), to: windowPayload(booked) }, at,
        });
        return { ok: true, booking: blockView(booked), now: now().getTime() };
      }
      const target = store.getBlockForPharmacy(pharmacy.id, String(blockId ?? ''));
      if (!target) return fail('slot-not-found');
      if (target.id === current.id) {
        return { ok: true, booking: blockView(current), unchanged: true, now: now().getTime() };
      }
      if (target.state !== 'open') return fail('slot-taken');
      const at = stamp();
      if (!store.releaseBlock({ id: current.id, pharmacyId: pharmacy.id, at })) throw new Refusal('slot-taken');
      if (!store.assignBlock({
        id: target.id, pharmacyId: pharmacy.id, consultationId: consultation.id, at,
      })) throw new Refusal('slot-taken');
      notify({
        audience: 'patient', pharmacyId: pharmacy.id, consultationId: consultation.id,
        kind: 'booking-moved', payload: { consultationId: consultation.id, from: windowPayload(current), to: windowPayload(target) }, at,
      });
      return { ok: true, booking: blockView(store.getBlock(target.id)), now: now().getTime() };
    }));
  }

  function patientCalendar({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
    if (!consultation) return fail('consultation-not-found');
    if (!consultation.pharmacyId) return fail('not-bookable');
    store.releaseExpiredHolds(now().getTime());
    const bounds = rangeBounds(null, null, slotDurationMs(consultation.pharmacyId));
    const blocks = store.listBlocks(consultation.pharmacyId, bounds);
    return {
      ok: true,
      consultationId: consultation.id,
      status: consultation.status,
      booking: blockView(store.bookedBlockForConsultation(consultation.id)),
      // Every live window of that pharmacy: taken ones stay visible as disabled options with their
      // state label. `mine` marks the caller's own hold, never another patient's consultation.
      blocks: blocks.map((block) => ({ ...blockView(block), mine: block.consultationId === consultation.id })),
      now: now().getTime(),
      ...bounds,
    };
  }

  function patientHoldBlock({ accountId, consultationId, blockId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return attempt(() => store.tx(() => {
      const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      if (consultation.status !== 'submitted') return fail('not-bookable');
      const at = stamp();
      const nowMs = now().getTime();
      store.releaseExpiredHolds(nowMs);
      const block = store.getBlockForPharmacy(consultation.pharmacyId, String(blockId ?? ''));
      if (!block) return fail('slot-not-found');
      if (block.state === 'held' && block.consultationId === consultation.id) {
        return { ok: true, block: blockView(block), holdExpiresAt: block.holdExpiresAt, now: nowMs };
      }
      if (block.state !== 'open') return fail('slot-taken');
      const holdExpiresAt = nowMs + HOLD_MS;
      store.releaseHeldBlocks({ consultationId: consultation.id, keepId: block.id, at });
      if (!store.holdBlock({
        id: block.id, pharmacyId: consultation.pharmacyId, consultationId: consultation.id, holdExpiresAt, at,
      })) throw new Refusal('slot-taken');
      return {
        ok: true, block: blockView(store.getBlock(block.id)), holdExpiresAt, holdMs: HOLD_MS, now: nowMs,
      };
    }));
  }

  function patientConfirmBlock({ accountId, consultationId, blockId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return attempt(() => store.tx(() => {
      const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      const nowMs = now().getTime();
      const block = store.getBlockForPharmacy(consultation.pharmacyId, String(blockId ?? ''));
      if (!block) return fail('slot-not-found');
      // Expiry is judged on the pre-release row: the lazy release below clears `consultation_id`, so
      // reading after it would report a patient's own lapsed hold as a window someone else took.
      const own = block.state === 'held' && block.consultationId === consultation.id;
      const expired = own && block.holdExpiresAt !== null && block.holdExpiresAt <= nowMs;
      store.releaseExpiredHolds(nowMs);
      if (expired) return fail('hold-expired');
      // The window is checked before the consultation status, so the loser of a concurrent confirm
      // reports `slot-taken` about the window it lost rather than a generic refusal.
      if (!own) return fail('slot-taken');
      if (consultation.status !== 'submitted') return fail('not-bookable');
      const at = stamp();
      if (!store.bookConsultation({
        id: consultation.id, accountId, pharmacyId: consultation.pharmacyId, at,
      })) throw new Refusal('not-bookable');
      if (!store.bookBlock({
        id: block.id, pharmacyId: consultation.pharmacyId, consultationId: consultation.id, at,
      })) throw new Refusal('slot-taken');
      const payload = { consultationId: consultation.id, ...windowPayload(block) };
      notify({ audience: 'staff', pharmacyId: consultation.pharmacyId, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
      notify({ audience: 'patient', pharmacyId: consultation.pharmacyId, consultationId: consultation.id, kind: 'booking-confirmed', payload, at });
      return {
        ok: true, status: 'booked', booking: blockView(store.getBlock(block.id)),
        unread: store.countUnreadPatientNotifications(accountId), now: nowMs,
      };
    }));
  }

  function patientCancelBooking({ accountId, consultationId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return attempt(() => store.tx(() => {
      const consultation = store.getConsultationForAccount(accountId, String(consultationId ?? ''));
      if (!consultation) return fail('consultation-not-found');
      if (consultation.status !== 'booked') return fail('not-bookable');
      const block = store.bookedBlockForConsultation(consultation.id);
      if (!block) return fail('not-bookable');
      const at = stamp();
      if (!store.reopenConsultation({
        id: consultation.id, pharmacyId: consultation.pharmacyId, at,
      })) throw new Refusal('not-bookable');
      if (!store.releaseBlock({ id: block.id, pharmacyId: consultation.pharmacyId, at })) throw new Refusal('not-bookable');
      notify({
        audience: 'staff', pharmacyId: consultation.pharmacyId, consultationId: consultation.id,
        kind: 'booking-cancelled', payload: { consultationId: consultation.id, ...windowPayload(block) }, at,
      });
      return { ok: true, status: 'submitted', booking: null, now: now().getTime() };
    }));
  }

  function patientNotifications({ accountId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return {
      ok: true,
      count: store.countUnreadPatientNotifications(accountId),
      notifications: store.listPatientNotifications(accountId),
    };
  }

  function markPatientNotificationsRead({ accountId } = {}) {
    if (!UUID.test(String(accountId ?? ''))) return fail('unauthenticated');
    return { ok: true, marked: store.markPatientNotificationsRead(accountId, stamp()) };
  }

  function notificationCount({ pharmacyId } = {}) {
    return { ok: true, count: store.countUnreadNotifications(String(pharmacyId ?? '')) };
  }

  function markNotificationsRead({ pharmacyId, consultationId = null } = {}) {
    return {
      ok: true,
      marked: store.markNotificationsRead(
        String(pharmacyId ?? ''), stamp(), consultationId ? String(consultationId) : null,
      ),
    };
  }

  // ---- encrypted local backup (pharmacy scope only) ----
  // The key lives in the service environment, never in this database, the export or the webroot, so
  // a downloaded file alone cannot be decrypted. A missing key disables the feature honestly rather
  // than producing an unencrypted or dummy success.
  const backupAvailable = () => backupKey !== null;
  const safeName = (value) => String(value ?? '').replace(/[^a-z0-9-]/gi, '').slice(0, 64) || 'pharmacie';

  function snapshotFiles() {
    try {
      return fs.readdirSync(backupDir).filter((name) => /^pre-restore-[A-Za-z0-9-]+\.json$/.test(name));
    } catch { return []; }
  }

  function backupStatus() {
    // Offsite sync is configured by the operator in the connector file; the settings view only reports
    // mode/target and never a credential or key. Scheduling is an OS timer calling the CLI.
    const sync = backupSync
      ? {
        configured: true,
        mode: backupSync.mode,
        intervalHours: backupSync.intervalHours,
        target: backupSync.mode === 'local'
          ? backupSync.destination
          : backupSync.mode === 'rclone' ? `${backupSync.rcloneRemote}${backupSync.remotePath}` : `${backupSync.remote}:${backupSync.remotePath}`,
        scheduled: false,
      }
      : { configured: false, mode: null, intervalHours: null, target: null, scheduled: false };
    if (!backupAvailable()) {
      return {
        ok: true, available: false, keyConfigured: false, snapshotCount: 0, lastSnapshotAt: null, sync,
      };
    }
    const files = snapshotFiles();
    let lastSnapshotAt = null;
    for (const name of files) {
      try {
        const at = fs.statSync(path.join(backupDir, name)).mtime.toISOString();
        if (!lastSnapshotAt || at > lastSnapshotAt) lastSnapshotAt = at;
      } catch { /* a vanished snapshot is not an error */ }
    }
    return {
      ok: true, available: true, keyConfigured: true, snapshotCount: files.length, lastSnapshotAt, sync,
    };
  }

  function writeSnapshot(pharmacyId) {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(backupDir, 0o700); } catch { /* existing directory */ }
    const createdAt = stamp();
    ensureLegacyFollowUps(pharmacyId);
    const data = store.exportPharmacyScope(pharmacyId);
    const envelope = encryptBackup(backupKey, pharmacyId, {
      kind: 'pharmacy-data', version: 4, pharmacyId, createdAt, data,
    });
    const name = `pre-restore-${createdAt.replace(/[:.]/g, '-')}-${safeName(pharmacyId)}.json`;
    const target = path.join(backupDir, name);
    const temporary = path.join(backupDir, `.${name}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify(envelope), { mode: 0o600 });
    fs.renameSync(temporary, target);
    fs.chmodSync(target, 0o600);
    return name;
  }

  function createBackup({ pharmacyId } = {}) {
    if (!backupAvailable()) return fail('backup-unavailable');
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    const createdAt = stamp();
    ensureLegacyFollowUps(pharmacy.id);
    const payload = {
      kind: 'pharmacy-data', version: 4, pharmacyId: pharmacy.id, createdAt,
      data: store.exportPharmacyScope(pharmacy.id),
    };
    // Attachments live in the same scope, so a tenant with many large documents can exceed the
    // envelope bound. That is reported as a bounded refusal, never an unhandled error.
    let envelope;
    try {
      envelope = encryptBackup(backupKey, pharmacy.id, payload);
    } catch {
      return fail('backup-too-large');
    }
    return {
      ok: true, filename: `consultations-${safeName(pharmacy.id)}-${createdAt.replace(/[:.]/g, '-')}.json`,
      envelope,
    };
  }

  function restoreBackup({ pharmacyId, envelope, confirm, preview = false } = {}) {
    if (!backupAvailable()) return fail('backup-unavailable');
    const pharmacy = store.getPharmacy(String(pharmacyId ?? ''));
    if (!pharmacy) return fail('pharmacy-unavailable');
    if (preview !== true && confirm !== true) return fail('restore-unconfirmed');
    let payload;
    try {
      payload = decryptBackup(backupKey, pharmacy.id, envelope);
    } catch { return fail('backup-invalid'); }
    // Version 1 envelopes predate laboratories, reviews and follow-up children; version 3 adds the
    // pharmacy-local staff authentication block; version 4 adds vitals, documents, the channel and the
    // consent/clinical payloads. A future version is refused rather than guessed.
    if (payload.kind !== 'pharmacy-data' || ![1, 2, 3, 4].includes(payload.version) || payload.pharmacyId !== pharmacy.id) {
      return fail('backup-invalid');
    }
    const rawClinicalMetaById = new Map();
    let data;
    try {
      data = validateBackupRows(payload.data, pharmacy.id, rawClinicalMetaById);
    } catch { return fail('backup-invalid'); }
    // The access log travels with the encrypted backup; a broken chain is refused before any mutation.
    if (payload.data.clinicalAudit !== undefined) {
      if (!Array.isArray(payload.data.clinicalAudit)) return fail('backup-invalid');
      const chain = verifyClinicalAuditRows(payload.data.clinicalAudit);
      if (!chain.ok) return fail('backup-invalid');
      if (payload.data.clinicalAudit.some((row) => row?.pharmacyId !== pharmacy.id)) return fail('backup-invalid');
      data.clinicalAudit = payload.data.clinicalAudit;
    }
    // Provenance/trust verification happens before preview or any mutation.
    const verified = verifyRestoredProvenance(data, pharmacy.id, rawClinicalMetaById);
    if (!verified.ok) return fail('backup-invalid');
    // Demoted legacy attestations are written as history in the same restore, never as current proof.
    if (verified.demote.length) {
      const demotedAt = new Date().toISOString();
      for (const review of verified.demote) {
        review.superseded_at = demotedAt;
        review.superseded_reason = 'legacy-digest-version';
      }
    }
    const createdAt = typeof payload.createdAt === 'string' ? payload.createdAt : null;
    // A preview decrypts, authenticates and validates the payload but writes nothing; the UI shows
    // these counts before the destructive confirmation.
    if (preview === true) {
      return {
        ok: true, preview: {
          consultations: data.consultations.length, messages: data.messages.length,
          notes: data.notes.length, notifications: data.notifications.length, blocks: data.blocks.length,
          labs: data.labs.length, reviews: data.reviews.length, followUps: data.followUps.length,
          amendments: data.amendments.length, vitals: data.vitals.length, documents: data.documents.length,
        }, createdAt, version: payload.version,
      };
    }
    let snapshot;
    try {
      snapshot = writeSnapshot(pharmacy.id);
    } catch { return fail('backup-unavailable'); }
    const restored = store.restorePharmacyScope(pharmacy.id, data);
    return { ok: true, restored, snapshot, createdAt, version: payload.version };
  }

  function assistantStatusView() {
    return {
      ok: true, ...status(), environment: environmentName,
      authorization: assistantAuthorization ? 'test-injected-transport' : 'static',
      opening: openingQuestion('fr'),
    };
  }

  return {
    register, registerAsync, login, loginAsync, sessionFromToken, logout, requestReset, issueResetToken, resetPassword, setNotifyEmail,
    listPharmacies, createConsultation, listConsultations, getConsultation, saveConsultation,
    submitConsultation, startInterview, assistantTurn, assistantStatus: assistantStatusView,
    staffQueue, staffCase, staffAddNote, staffAssist, staffComplete, notificationCount, markNotificationsRead,
    staffCreateCase, staffAddLab, staffRemoveLab, staffAttestReview, staffAssistedSubmit,
    staffAddVital, staffRemoveVital, staffAddDocument, staffGetDocument, staffRemoveDocument,
    staffUpdateClinicalMeta, staffPatientList, staffPatientDossier, staffAssociatePatient, staffSplitPatient, staffPreview, staffSetStatus,
    staffSetNextAction, saveWorksheet, confirmWorksheet,
    staffGetOpeningHours, staffSetOpeningHours, staffUpdateProgressStep, staffSetUrgency, staffCreateStandaloneFollowUp,
    staffListHolds, staffPlaceHold, staffReleaseHold, staffCorrection, staffExportPatient, staffErasePatient,
    staffSetRetention, staffRetentionPreview, staffRetentionRun,
    staffAssign, staffContactAttempt,
    staffMonthCalendar,
    staffCreateFollowUp, staffUpdateFollowUp, staffCompleteFollowUp, staffCancelFollowUp,
    staffBookFollowUp, staffBookConsultation,
    staffCreateInvitation, staffRevokeInvitation, redeemInvitation, invitationCase,
    invitationSave, invitationSubmit,
    patientHide, patientRestore, patientDeleteDraft, patientCancelDraft, listHiddenConsultations,
    staffCreateBlocks, staffBlocks, staffCancelBlock, staffMoveBooking,
    backupStatus, createBackup, restoreBackup,
    patientCalendar, patientHoldBlock, patientConfirmBlock, patientCancelBooking,
    patientNotifications, markPatientNotificationsRead,
    hashPassword, hashPasswordAsync, verifyPassword, verifyPasswordAsync,
  };
}

export { LOCALES };
