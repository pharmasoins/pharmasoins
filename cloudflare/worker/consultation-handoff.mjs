import { qrMatrixH } from '../../clinical/qr.mjs';
import { generateAdaptiveQuestions, translateClinicalSummary } from '../../clinical/shared/ai-clinical.mjs';
import { LOCALES, normalizeHandoff, record, standaloneDefinition } from '../../clinical/consultation/handoff-definition.mjs';
import { constantTimeEqual, hex, json, readJson, sha256 } from './util.mjs';
import { isolatedPharmacyEnabled, pharmacyAccessEnabled, phoneAction, purgePharmacySessions } from './consultation-phone.mjs';
import { placesDetail, placesEnabled, placesSearch } from './consultation-places.mjs';
import { CASE_ACTIONS, callbackDirectory, computeAutoWorkflowSteps, deriveCaseCode, derivePatientLink, pharmacyCaseAction, pharmacyName } from './consultation-cases.mjs';
import { VACCINATION_GET_ACTIONS } from './consultation-vaccination.mjs';
import { sendOpaqueLinkEmail } from './consultation-email.mjs';
import {
  clientIpFromRequest,
  enforceTurnstileIfConfigured,
  releaseDurableRateLimit,
  sha256Hex,
  takeDurableRateLimit,
} from './pages-guard.mjs';
import { currentTerms } from './terms.mjs';

const ORIGIN = 'https://pharmasoins.ca';
const PREFIX = '/relay/v1/handoff/';
const COOKIE = '__Host-ps_consultation_owner';
// S4: the QR claim window is 48 hours. Draft and case lifetimes stay separate clocks.
const TTL_MS = 48 * 60 * 60 * 1000;
const COOKIE_MAX_AGE_S = 48 * 60 * 60;
const LIVE_CASE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const LIVE_MAX_ACTIVE_HANDOFFS = 100_000;
const ADDENDUM_MAX = 2000;
const TOKEN = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const fail = (status, code) => json(status, { ok: false, code, form: null });

const REASONING_MODES = new Set(['auto', 'low', 'high']);
function reasoningModeFrom(request) {
  const raw = String(request?.headers?.get?.('x-ps-ai-reasoning') ?? '').trim().toLowerCase();
  return REASONING_MODES.has(raw) ? raw : 'auto';
}

export function consultationRoute(url, path) {
  return path.startsWith(PREFIX)
    || (path === '/relay/v1/directory' && url.searchParams.get('purpose') === 'consultation-callback');
}

function cutoff(env) {
  const value = env.CONSULTATION_EXPIRES_AT;
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? Date.parse(value) : NaN;
}

export async function purgeConsultations(env, now = Date.now()) {
  if (!env.CONSULTATION_DB) return;
  const db = env.CONSULTATION_DB;
  await db.batch([
    db.prepare('DELETE FROM consultation_handoffs WHERE COALESCE(case_expires_at, draft_expires_at) <= ?').bind(now),
    db.prepare('UPDATE consultation_handoffs SET ref_ciphertext = NULL WHERE expires_at <= ? AND ref_ciphertext IS NOT NULL').bind(now),
    db.prepare('UPDATE consultation_handoffs SET recovery_hash = NULL, recovery_until = NULL WHERE recovery_until <= ?').bind(now),
    db.prepare('DELETE FROM consultation_addenda WHERE creation_hash NOT IN (SELECT creation_hash FROM consultation_handoffs)'),
    db.prepare('DELETE FROM consultation_claim_attempts WHERE attempted_at <= ?').bind(now - 24 * 60 * 60_000),
    db.prepare('DELETE FROM consultation_direct_link_sends WHERE sent_at <= ?').bind(now - 24 * 60 * 60_000),
  ]);
  try {
    await db.prepare('DELETE FROM api_rate_limits WHERE expires_at <= ?').bind(now).run();
  } catch (err) {
    if (!/no such table/i.test(String(err?.message ?? ''))) throw err;
  }
  if (pharmacyAccessEnabled(env)) await purgePharmacySessions(env.CONSULTATION_DB, now);
}

function draw(ref) {
  // A fragment is used to keep the opaque reference out of server access logs and referrers.
  // Level-H error recovery (30 %) keeps the handoff QR readable behind the central Pharmasoins logo.
  const url = ORIGIN + '/remise#r=' + ref;
  return { url, matrix: qrMatrixH(url).rows };
}

function ownerCookie(request) {
  const matches = (request.headers.get('cookie') || '').split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(COOKIE + '='));
  const value = matches[0]?.slice(COOKIE.length + 1) ?? '';
  return matches.length === 1 && TOKEN.test(value) ? value : null;
}

// The email link may be previewed on a loopback/LAN origin during local development, but anything
// else is refused so a blended origin can never be put into an email.
function localOrProdOrigin(value, env) {
  if (typeof value !== 'string' || !value) return null;
  if (value === ORIGIN) return value;
  if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
    if (/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value)) return value;
    if (/^https:\/\/192\.168\.\d{1,3}\.\d{1,3}:\d{1,5}$/.test(value)) return value;
  }
  return null;
}

function scope(env) {
  return (env.CONSULTATION_MODE === 'open' || env.CONSULTATION_MODE === 'live')
    && !(env.CONSULTATION_MODE === 'live' && env.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures')
    && typeof env.CONSULTATION_DB?.prepare === 'function'
    && TOKEN.test(env.CONSULTATION_DERIVATION_KEY || '')
    && TOKEN.test(env.CONSULTATION_ENCRYPTION_KEY || '')
    && env.CONSULTATION_DERIVATION_KEY !== env.CONSULTATION_ENCRYPTION_KEY;
}

function unhex(value) {
  return Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16));
}

async function crypt(keyValue, creationHash, data, decrypt = false) {
  const key = await crypto.subtle.importKey('raw', unhex(keyValue), 'AES-GCM', false, [decrypt ? 'decrypt' : 'encrypt']);
  const extra = encoder.encode(creationHash);
  if (decrypt) {
    const bytes = unhex(data);
    return decoder.decode(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: extra,
    }, key, bytes.slice(12)));
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: extra }, key, encoder.encode(data));
  return hex(iv) + hex(sealed);
}

async function signer(env) {
  const key = await crypto.subtle.importKey('raw', unhex(env.CONSULTATION_DERIVATION_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (label, value) => hex(await crypto.subtle.sign('HMAC', key, encoder.encode(label + ':' + value)));
}

function fixtureMinutes(value, min, max) {
  return /^\d+$/.test(value ?? '') && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

async function create(owner, env, body, now, qrExpiresAt, draftExpiresAt, caseExpiresAt, parseOptions = {}) {
  if (!record(body)) return fail(400, 'request-invalid');
  const { callbackPharmacy, targetPharmacy, ...answers } = body;
  if (callbackPharmacy !== undefined && (!pharmacyAccessEnabled(env)
      || typeof callbackPharmacy !== 'string' || !/^[a-z0-9-]{1,63}$/.test(callbackPharmacy))) {
    return fail(400, 'request-invalid');
  }
  if (targetPharmacy !== undefined && (!pharmacyAccessEnabled(env)
      || typeof targetPharmacy !== 'string' || !/^[a-z0-9-]{1,63}$/.test(targetPharmacy))) {
    return fail(400, 'request-invalid');
  }
  if (callbackPharmacy && targetPharmacy) return fail(400, 'request-invalid');
  const form = normalizeHandoff(answers, parseOptions);
  if (!form || typeof body.attempt !== 'string' || !TOKEN.test(body.attempt)) return fail(400, 'request-invalid');
  const db = env.CONSULTATION_DB;
  let directTargetRow = null;
  if (targetPharmacy) {
    directTargetRow = await db.prepare(`
      SELECT id, name, address, verification_status, phone_control
      FROM consultation_pharmacies WHERE id = ? AND eligible = 1
    `).bind(targetPharmacy).first();
    if (!directTargetRow) return fail(409, 'pharmacy-unavailable');
    if (env.CONSULTATION_MODE === 'live'
        && directTargetRow.phone_control !== 'verified'
        && directTargetRow.verification_status !== 'verified') {
      return fail(409, 'pharmacy-unavailable');
    }
  }
  const assignedPharmacyId = callbackPharmacy ?? targetPharmacy ?? null;
  const derive = await signer(env);
  const ref = await derive('ref', body.attempt);
  const refHash = await sha256(ref);
  const creationHash = await sha256(body.attempt);
  const ownerHash = await sha256(owner);
  const serialized = JSON.stringify(form);
  const caseCode = deriveCaseCode(creationHash);
  const { patientKeyHash, patientLinkId } = assignedPharmacyId
    ? await derivePatientLink(derive, assignedPharmacyId, form)
    : { patientKeyHash: null, patientLinkId: null };
  const payloadMac = await derive('form', creationHash + ':' + serialized + (assignedPharmacyId ? ':' + assignedPharmacyId : ''));
  const receipt = draw(ref);
  const ciphertext = await crypt(env.CONSULTATION_ENCRYPTION_KEY, creationHash, serialized);
  const refCiphertext = await crypt(env.CONSULTATION_ENCRYPTION_KEY, creationHash + ':ref', ref);
  const termsHash = callbackPharmacy ? (await currentTerms()).hash : null;
  const maxActive = env.CONSULTATION_MODE === 'live' ? LIVE_MAX_ACTIVE_HANDOFFS : 100;
  const written = await db.prepare(`
    INSERT INTO consultation_handoffs (ref_hash, creation_hash, owner_hash, payload_mac, ciphertext,
      expires_at, updated_at, pharmacy_id, status, callback_requested, ref_ciphertext,
      created_at, shared_at, draft_expires_at, case_expires_at,
      case_code, patient_link_id, patient_key_hash)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM consultation_handoffs WHERE COALESCE(case_expires_at, draft_expires_at) > ?) < ?
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM consultation_pharmacies WHERE id = ? AND eligible = 1 AND callbacks = 1 AND terms_hash = ?
      ))
    ON CONFLICT(creation_hash) DO NOTHING
  `).bind(refHash, creationHash, ownerHash, payloadMac, ciphertext, qrExpiresAt, now, assignedPharmacyId,
    assignedPharmacyId ? 'received' : 'prepared', Number(Boolean(callbackPharmacy)), refCiphertext, now, now,
    draftExpiresAt, assignedPharmacyId ? caseExpiresAt : null, caseCode, patientLinkId, patientKeyHash, now,
    maxActive, callbackPharmacy ?? null, callbackPharmacy ?? null, termsHash).run();
  const saved = await db.prepare('SELECT * FROM consultation_handoffs WHERE creation_hash = ?').bind(creationHash).first();
  if (!saved) return callbackPharmacy ? fail(409, 'callback-unavailable') : fail(429, 'rate-limited');
  if (!saved.ciphertext || !constantTimeEqual(saved.owner_hash, ownerHash) || saved.ref_hash !== refHash || !constantTimeEqual(saved.payload_mac, payloadMac)
      || saved.revoked || saved.expires_at <= now) return fail(409, 'request-closed');
  return json(written.meta.changes ? 201 : 200, {
    ok: true, ref, caseId: saved.creation_hash, caseCode: saved.case_code || caseCode, expiresAt: saved.expires_at, ...receipt,
    callback: saved.callback_requested ? await receivedPharmacy(db, saved.pharmacy_id) : null,
    directPharmacy: directTargetRow ? {
      id: directTargetRow.id,
      name: directTargetRow.name || pharmacyName(directTargetRow.id),
      address: directTargetRow.address || '',
    } : null,
  });
}

async function replace(db, env, previous, previousHash, ownerHash, now) {
  const derive = await signer(env);
  const ref = await derive('replace', previous);
  const nextHash = await sha256(ref);
  const receipt = draw(ref);
  const current = await db.prepare(`
    SELECT creation_hash FROM consultation_handoffs WHERE ref_hash = ? AND owner_hash = ?
      AND revoked = 0 AND expires_at > ? AND ciphertext IS NOT NULL
  `).bind(previousHash, ownerHash, now).first();
  const refCiphertext = current
    ? await crypt(env.CONSULTATION_ENCRYPTION_KEY, current.creation_hash + ':ref', ref)
    : null;
  const changed = await db.prepare(`
    UPDATE consultation_handoffs SET ref_hash = ?, prior_ref_hash = ref_hash,
      ref_ciphertext = ?
    WHERE ref_hash = ? AND owner_hash = ? AND revoked = 0 AND expires_at > ? AND ciphertext IS NOT NULL
  `).bind(nextHash, refCiphertext, previousHash, ownerHash, now).run();
  if (changed.meta.changes) {
    return json(201, { ok: true, ref, ...receipt });
  }
  // A lost response leaves the old code unreadable. Only the same owner can repeat the last change.
  const previousChange = await db.prepare(`
    SELECT 1 FROM consultation_handoffs
    WHERE ref_hash = ? AND prior_ref_hash = ? AND owner_hash = ? AND revoked = 0 AND expires_at > ?
      AND ciphertext IS NOT NULL
  `).bind(nextHash, previousHash, ownerHash, now).first();
  if (previousChange) return json(200, { ok: true, ref, ...receipt });
  return fail(403, 'patient-access-required');
}

async function saved(db, env, ownerHash, now) {
  const rows = await db.prepare(`
    SELECT creation_hash, status, created_at, updated_at, expires_at, ref_ciphertext, revoked,
      case_expires_at, draft_expires_at, pharmacy_id, case_code, appointment_at, clinical_ciphertext
    FROM consultation_handoffs
    WHERE owner_hash = ? AND COALESCE(case_expires_at, draft_expires_at) > ? AND ciphertext IS NOT NULL
    ORDER BY created_at DESC, creation_hash
  `).bind(ownerHash, now).all();
  const requests = await Promise.all(rows.results.map(async (row) => {
    let hasInterventionSummary = false;
    if (row.clinical_ciphertext) {
      try {
        const clinical = JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':clinical', row.clinical_ciphertext, true));
        hasInterventionSummary = Boolean(clinical?.intervention?.patientSummary);
      } catch { hasInterventionSummary = false; }
    }
    return {
      caseId: row.creation_hash,
      caseCode: row.case_code || deriveCaseCode(row.creation_hash),
      ref: !row.revoked && row.expires_at > now && row.ref_ciphertext
        ? await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':ref', row.ref_ciphertext, true) : null,
      state: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
      claimed: Boolean(row.pharmacy_id),
      appointmentAt: row.appointment_at ?? null,
      hasInterventionSummary,
      qrExpiresAt: row.expires_at, availableUntil: row.case_expires_at ?? row.draft_expires_at,
      pharmacy: await receivedPharmacy(db, row.pharmacy_id),
    };
  }));
  return json(200, { ok: true, requests });
}

async function readAddenda(env, creationHash) {
  const rows = await env.CONSULTATION_DB.prepare(`
    SELECT id, author, ciphertext, created_at FROM consultation_addenda
    WHERE creation_hash = ? ORDER BY created_at, id LIMIT 50
  `).bind(creationHash).all();
  return Promise.all(rows.results.map(async (row) => ({
    author: row.author,
    createdAt: row.created_at,
    text: JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, creationHash + ':addendum', row.ciphertext, true)).text,
  })));
}

async function edit(ownerHash, env, body, now) {
  const { caseId, attempt } = body;
  if (!TOKEN.test(caseId ?? '') || !TOKEN.test(attempt ?? '')) return fail(400, 'request-invalid');
  const { caseId: _caseId, ...requestBody } = body;
  const form = normalizeHandoff(requestBody);
  if (!form) return fail(400, 'request-invalid');
  const db = env.CONSULTATION_DB;
  const row = await db.prepare(`
    SELECT creation_hash, ref_hash, expires_at, draft_expires_at, pharmacy_id, revoked
    FROM consultation_handoffs WHERE creation_hash = ? AND owner_hash = ? AND ciphertext IS NOT NULL
  `).bind(caseId, ownerHash).first();
  if (!row) return fail(403, 'patient-access-required');
  if (row.pharmacy_id) return fail(409, 'claimed-immutable');
  if (row.revoked) return fail(410, 'revoked');
  if (row.expires_at <= now || row.draft_expires_at <= now) return fail(410, 'expired');
  const derive = await signer(env);
  const ref = await derive('edit', caseId + ':' + attempt);
  const refHash = await sha256(ref);
  const serialized = JSON.stringify(form);
  const payloadMac = await derive('form', row.creation_hash + ':' + serialized);
  const ciphertext = await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash, serialized);
  const refCiphertext = await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':ref', ref);
  const changed = await db.prepare(`
    UPDATE consultation_handoffs SET ref_hash = ?, prior_ref_hash = ref_hash, payload_mac = ?, ciphertext = ?,
      ref_ciphertext = ?, case_code = COALESCE(case_code, ?), updated_at = ?
    WHERE creation_hash = ? AND owner_hash = ? AND pharmacy_id IS NULL AND revoked = 0
      AND expires_at > ? AND draft_expires_at > ?
  `).bind(refHash, payloadMac, ciphertext, refCiphertext, deriveCaseCode(row.creation_hash), now, caseId, ownerHash, now, now).run();
  if (!changed.meta.changes) return fail(409, 'request-closed');
  return json(200, { ok: true, ref, expiresAt: row.expires_at, ...draw(ref) });
}

async function remove(ownerHash, env, body, now) {
  const ref = typeof body.ref === 'string' && TOKEN.test(body.ref) ? body.ref : null;
  const caseId = typeof body.caseId === 'string' && TOKEN.test(body.caseId) ? body.caseId : null;
  if (!ref && !caseId) return fail(400, 'request-invalid');
  const db = env.CONSULTATION_DB;
  const row = await db.prepare(`SELECT creation_hash, pharmacy_id FROM consultation_handoffs
    WHERE ${ref ? 'ref_hash' : 'creation_hash'} = ? AND owner_hash = ?`).bind(ref ? await sha256(ref) : caseId, ownerHash).first();
  if (!row) return fail(403, 'patient-access-required');
  // A claimed case belongs to the pharmacy now. Its received copy is immutable; only the pharmacy
  // can close it, so the patient is told to contact the pharmacy instead of erasing it.
  if (row.pharmacy_id) return fail(409, 'claimed-locked');
  // Guard the delete itself: a concurrent claim can win after the read above. Rely on ON DELETE
  // CASCADE for addenda; deleting them first would erase a copy a claim may just have acquired.
  const deleted = await db.prepare(`
    DELETE FROM consultation_handoffs WHERE creation_hash = ? AND owner_hash = ? AND pharmacy_id IS NULL
    RETURNING creation_hash
  `).bind(row.creation_hash, ownerHash).first();
  if (deleted) return json(200, { ok: true, code: 'deleted' });
  const current = await db.prepare('SELECT pharmacy_id FROM consultation_handoffs WHERE creation_hash = ? AND owner_hash = ?')
    .bind(row.creation_hash, ownerHash).first();
  return current?.pharmacy_id ? fail(409, 'claimed-locked') : fail(403, 'patient-access-required');
}

async function addendum(ownerHash, env, body, now) {
  const ref = typeof body.ref === 'string' && TOKEN.test(body.ref) ? body.ref : null;
  const caseId = typeof body.caseId === 'string' && TOKEN.test(body.caseId) ? body.caseId : null;
  const text = typeof body.text === 'string' ? body.text.normalize('NFC').trim() : '';
  if ((!ref && !caseId) || !text || text.length > ADDENDUM_MAX) return fail(400, 'request-invalid');
  const db = env.CONSULTATION_DB;
  const row = await db.prepare(`SELECT creation_hash, pharmacy_id, case_expires_at FROM consultation_handoffs
    WHERE ${ref ? 'ref_hash' : 'creation_hash'} = ? AND owner_hash = ? AND ciphertext IS NOT NULL`)
    .bind(ref ? await sha256(ref) : caseId, ownerHash).first();
  if (!row) return fail(403, 'patient-access-required');
  if (!row.pharmacy_id) return fail(409, 'not-claimed');
  if ((row.case_expires_at ?? 0) <= now) return fail(410, 'expired');
  const count = await db.prepare('SELECT count(*) AS n FROM consultation_addenda WHERE creation_hash = ?')
    .bind(row.creation_hash).first();
  if (count.n >= 20) return fail(429, 'addendum-limit');
  const sealed = await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':addendum', JSON.stringify({ text }));
  await db.prepare(`INSERT INTO consultation_addenda (creation_hash, author, ciphertext, created_at)
    VALUES (?, 'patient', ?, ?)`).bind(row.creation_hash, sealed, now).run();
  return json(200, { ok: true, addenda: await readAddenda(env, row.creation_hash) });
}

// Lets the owner reopen an expired or revoked request long enough to start a fresh code with the same
// answers. It returns only metadata to the owner cookie ({ ok: true, state, expired, revoked }); the
// decrypted form is never returned from here and no ciphertext is decrypted until renew() runs. It
// never revives the old reference. Retention is enforced here: an expired QR or a revoked code may be
// reopened while the case/draft clock still allows it, but once that clock has passed nothing decrypts.
async function archive(env, ownerHash, body, now) {
  const ref = typeof body.ref === 'string' && TOKEN.test(body.ref) ? body.ref : null;
  const caseId = typeof body.caseId === 'string' && TOKEN.test(body.caseId) ? body.caseId : null;
  if (!ref && !caseId) return fail(400, 'request-invalid');
  const row = await env.CONSULTATION_DB.prepare(`SELECT * FROM consultation_handoffs
    WHERE ${ref ? 'ref_hash' : 'creation_hash'} = ?`).bind(ref ? await sha256(ref) : caseId).first();
  if (!row?.ciphertext || !constantTimeEqual(row.owner_hash, ownerHash)) return fail(403, 'patient-access-required');
  // A claimed copy is immutable: never reopen it to mint a new code. The patient may create a new
  // request or a dated addendum through the normal post-claim views.
  if (row.pharmacy_id) return fail(409, 'claimed-immutable');
  if ((row.case_expires_at ?? row.draft_expires_at) <= now) return fail(410, 'expired');
  return json(200, { ok: true, state: row.status,
    expired: row.expires_at <= now || Boolean(row.revoked), revoked: Boolean(row.revoked) });
}

async function archiveForm(env, row) {
  return JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash, row.ciphertext, true));
}

// Renewal is deliberately server-authoritative: the client sends only the originating reference/case
// and an attempt id. The server re-reads the source row, enforces ownership, unclaimed state, retention
// and expired/revoked status, then decrypts and creates the replacement through the normal create path.
async function renew(owner, env, body, now, qrExpiresAt, draftExpiresAt, caseExpiresAt) {
  if (!record(body) || !TOKEN.test(body.attempt ?? '')) return fail(400, 'request-invalid');
  const keys = Object.keys(body);
  const ref = typeof body.ref === 'string' && TOKEN.test(body.ref) ? body.ref : null;
  const caseId = typeof body.caseId === 'string' && TOKEN.test(body.caseId) ? body.caseId : null;
  if ((!ref && !caseId) || (ref && caseId) || !keys.every((key) => ['ref', 'caseId', 'attempt'].includes(key))) {
    return fail(400, 'request-invalid');
  }
  const db = env.CONSULTATION_DB;
  const row = await db.prepare(`SELECT * FROM consultation_handoffs
    WHERE ${ref ? 'ref_hash' : 'creation_hash'} = ?`).bind(ref ? await sha256(ref) : caseId).first();
  if (!row?.ciphertext || !constantTimeEqual(row.owner_hash, await sha256(owner))) return fail(403, 'patient-access-required');
  if (row.pharmacy_id) return fail(409, 'claimed-immutable');
  if ((row.case_expires_at ?? row.draft_expires_at) <= now) return fail(410, 'expired');
  if (!(row.expires_at <= now || Boolean(row.revoked))) return fail(409, 'request-closed');
  const form = await archiveForm(env, row);
  // The retained payload may still have the removed shareConsent flag or a legacy pregnancy answer
  // without a due date. Parse it leniently here only; new intake keeps its strict validation.
  return create(owner, env, { ...form, attempt: body.attempt }, now, qrExpiresAt, draftExpiresAt, caseExpiresAt,
    { retainLegacy: true });
}

async function redeem(db, body, ownerHash, now) {
  if (!record(body) || Object.keys(body).length !== 1
      || typeof body.proof !== 'string' || !TOKEN.test(body.proof)) return fail(400, 'request-invalid');
  const changed = await db.prepare(`
    UPDATE consultation_handoffs SET owner_hash = ?, recovery_hash = NULL, recovery_until = NULL
    WHERE recovery_hash = ? AND recovery_until > ? AND COALESCE(case_expires_at, draft_expires_at) > ?
      AND ciphertext IS NOT NULL
    RETURNING creation_hash
  `).bind(ownerHash, await sha256(body.proof), now, now).first();
  return changed ? json(200, { ok: true }) : fail(410, 'recovery-unavailable');
}

async function recover(db, row, form, ownerHash, now, recoveryMinutes) {
  if (!/^[^@]+@[^@]+\.(?:example|invalid|test)$/i.test(form.identity.email ?? '')) {
    return fail(409, 'fixture-email-required');
  }
  const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
  const changed = await db.prepare(`
    UPDATE consultation_handoffs SET recovery_hash = ?, recovery_until = ?
    WHERE creation_hash = ? AND owner_hash = ? AND COALESCE(case_expires_at, draft_expires_at) > ?
      AND ciphertext IS NOT NULL
  `).bind(await sha256(proof), Math.min(row.case_expires_at ?? row.draft_expires_at, now + recoveryMinutes * 60_000),
    row.creation_hash, ownerHash, now).run();
  return changed.meta.changes ? json(200, { ok: true, proof }) : fail(409, 'recovery-unavailable');
}

async function receivedPharmacy(db, id) {
  if (!id) return null;
  const row = await db.prepare('SELECT name, address FROM consultation_pharmacies WHERE id = ?').bind(id).first();
  return row ? { name: row.name || pharmacyName(id), address: row.address } : null;
}

const INTAKE_CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']);
// Short clinical motifs keep the preview readable when the intake only supplied a category.
const PREVIEW_MOTIFS = Object.freeze({
  fr: {
    consultation: 'Consultation', voyage: 'Santé voyage',
    cou: 'Contraception orale d’urgence', vaccination: 'Vaccination', 'nouveau-dossier': 'Nouveau dossier',
  },
  en: {
    consultation: 'Consultation', voyage: 'Travel health',
    cou: 'Emergency oral contraception', vaccination: 'Vaccination', 'nouveau-dossier': 'New file',
  },
  vi: {
    consultation: 'Tư vấn', voyage: 'Sức khỏe du lịch',
    cou: 'Thuốc tránh thai khẩn cấp', vaccination: 'Tiêm chủng', 'nouveau-dossier': 'Hồ sơ mới',
  },
  es: {
    consultation: 'Consulta', voyage: 'Salud de viaje',
    cou: 'Anticoncepción oral de emergencia', vaccination: 'Vacunación', 'nouveau-dossier': 'Nuevo expediente',
  },
  el: {
    consultation: 'Συμβουλευτική', voyage: 'Υγεία ταξιδιωτών',
    cou: 'Επείγουσα αντισύλληψη από του στόματος', vaccination: 'Εμβολιασμός', 'nouveau-dossier': 'Νέος φάκελος',
  },
  it: {
    consultation: 'Consultazione', voyage: 'Salute in viaggio',
    cou: 'Contraccezione orale d’emergenza', vaccination: 'Vaccinazione', 'nouveau-dossier': 'Nuovo fascicolo',
  },
  'zh-Hans': {
    consultation: '咨询', voyage: '旅行健康',
    cou: '紧急口服避孕', vaccination: '疫苗接种', 'nouveau-dossier': '新档案',
  },
  'zh-Hant': {
    consultation: '諮詢', voyage: '旅行健康',
    cou: '緊急口服避孕藥', vaccination: '疫苗接種', 'nouveau-dossier': '新檔案',
  },
});
// normalizeHandoff inserts one of these when a COU intake omitted its reason.
const DEFAULT_COU_REASONS = new Set([
  'Contraception orale d’urgence (COU)',
  'Emergency oral contraception (ECP)',
]);
const PREVIEW_TEXT_FIELDS = ['onset', 'location', 'quality', 'associated', 'tried', 'product'];
const TRANSLATE_FIELDS = ['sourceLocale', 'targetLocale', 'motif', 'dynamicQa', 'clinicalTexts'];
const TRANSLATE_PII_FIELDS = new Set([
  'name', 'firstname', 'lastname', 'fullname', 'ramq', 'phone', 'email', 'address',
  'postalcode', 'dob', 'dateofbirth', 'birthdate', 'photoattachment',
  'nom', 'prenom', 'nomcomplet', 'telephone', 'tel', 'courriel', 'adresse',
  'codepostal', 'datenaissance', 'ddn', 'nas', 'sin', 'nam', 'identite', 'identity',
]);

function previewCategory(form) {
  const category = form?.answers?.category;
  if (INTAKE_CATEGORIES.has(category)) return category;
  return INTAKE_CATEGORIES.has(form?.intent) ? form.intent : null;
}

function previewMotif(category, reason, locale) {
  const labels = PREVIEW_MOTIFS[locale] ?? PREVIEW_MOTIFS.fr;
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  if (!category) return trimmed || null;
  if (category === 'cou' && (!trimmed || DEFAULT_COU_REASONS.has(trimmed))) return labels.cou;
  return trimmed || labels[category] || null;
}

function previewClinicalTexts(answers, identity) {
  const texts = {};
  const set = (key, value) => {
    if (typeof value === 'string' && value.trim()) texts[key] = value.trim();
  };
  set('reason', answers?.reason);
  for (const field of PREVIEW_TEXT_FIELDS) set(field, answers?.[field]);
  for (const field of ['allergies', 'intolerances']) set(field, identity?.[field] || answers?.[field]);
  return texts;
}

// `isRedFlag` marks the question as a warning-sign prompt; the flag is active only when the
// patient actually answered yes, matching the clinical display rule.
function previewRedFlag(dynamicQa) {
  const affirmative = /^(?:yes|oui|true|1)\b/i;
  return Array.isArray(dynamicQa) && dynamicQa.some((qa) => {
    if (!qa || !(qa.isRedFlag || qa.group === 'red_flags')) return false;
    return affirmative.test(String(qa.answer ?? '').trim());
  });
}

// The relay translate route accepts the same allowlist as the Pages Function. Identifier keys are
// removed recursively so a caller cannot smuggle PII through nested clinical objects.
function withoutPii(value, depth = 0) {
  if (depth > 5) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50)
      .map((entry) => withoutPii(entry, depth + 1))
      .filter((entry) => entry !== undefined);
  }
  if (!record(value)) return value;
  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (TRANSLATE_PII_FIELDS.has(key.toLowerCase())) continue;
    const next = withoutPii(entry, depth + 1);
    if (next !== undefined) clean[key] = next;
  }
  return clean;
}

function translatePayload(body) {
  const source = record(body) ? body : {};
  let targetLocale = 'fr';
  if (source.targetLocale !== undefined && source.targetLocale !== null && source.targetLocale !== '') {
    const normalized = typeof source.targetLocale === 'string' ? source.targetLocale.trim().toLowerCase() : '';
    if (normalized !== 'fr' && normalized !== 'en') return null;
    targetLocale = normalized;
  }
  const payload = { targetLocale };
  for (const field of TRANSLATE_FIELDS) {
    if (field === 'targetLocale' || source[field] === undefined) continue;
    const clean = withoutPii(source[field]);
    if (clean !== undefined) payload[field] = clean;
  }
  return payload;
}

async function previewByRef(env, body, now) {
  if (!record(body) || Object.keys(body).length !== 1
      || typeof body.ref !== 'string' || !TOKEN.test(body.ref)) {
    return fail(400, 'request-invalid');
  }
  const row = await env.CONSULTATION_DB.prepare(`
    SELECT creation_hash, case_code, pharmacy_id, revoked, expires_at, created_at, ciphertext
    FROM consultation_handoffs WHERE ref_hash = ?
  `).bind(await sha256(body.ref)).first();
  if (!row?.ciphertext) return fail(404, 'request-closed');
  if (row.revoked) return fail(410, 'revoked');
  if (row.expires_at <= now) return fail(410, 'expired');
  if (row.pharmacy_id) return fail(409, 'already-claimed');
  const form = JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash, row.ciphertext, true));
  const locale = LOCALES.includes(form?.locale) ? form.locale : 'fr';
  const category = previewCategory(form);
  const motif = previewMotif(category, form?.answers?.reason, locale);
  const dynamicQa = Array.isArray(form?.answers?.dynamicQa)
    ? form.answers.dynamicQa.slice(0, 25).map((qa) => ({
        id: qa?.id ?? '',
        group: qa?.group ?? 'clinical',
        question: qa?.question ?? '',
        answer: qa?.answer ?? '',
        isRedFlag: Boolean(qa?.isRedFlag),
      }))
    : null;
  return json(200, {
    ok: true,
    preview: {
      locale,
      category,
      motif,
      redFlag: previewRedFlag(dynamicQa),
      dynamicQa,
      clinicalTexts: previewClinicalTexts(form?.answers, form?.identity),
      intent: form?.intent ?? null,
      caseCode: row.case_code || deriveCaseCode(row.creation_hash),
      createdAt: row.created_at,
      qrExpiresAt: row.expires_at,
      answers: {
        category: form?.answers?.category ?? null,
        reason: form?.answers?.reason ?? null,
        dynamicQa,
        onset: form?.answers?.onset ?? null,
        course: form?.answers?.course ?? null,
        intensity: form?.answers?.intensity ?? null,
        location: form?.answers?.location ?? null,
        quality: form?.answers?.quality ?? null,
        associated: form?.answers?.associated ?? null,
        tried: form?.answers?.tried ?? null,
        product: form?.answers?.product ?? null,
      },
      clinicalContext: {
        allergies: form?.identity?.allergies || form?.answers?.allergies || null,
        intolerances: form?.identity?.intolerances || form?.answers?.intolerances || null,
        pregnant: form?.identity?.pregnant ?? null,
        breastfeeding: form?.identity?.breastfeeding ?? null,
      },
    },
  });
}

export async function handleConsultation(request, env, url, path, now = Date.now()) {
  const live = env.CONSULTATION_MODE === 'live';
  const end = live ? Number.POSITIVE_INFINITY : cutoff(env);
  if (!scope(env) || url.origin !== ORIGIN || (!live && (now >= end || !Number.isFinite(end)
      || end - now > 7 * 24 * 60 * 60_000))) return fail(404, 'handoff-disabled');

  const directory = path === '/relay/v1/directory';
  const fixture = isolatedPharmacyEnabled(env);
  const pharmacyEnabled = pharmacyAccessEnabled(env);
  const draftMinutes = fixture ? fixtureMinutes(env.CONSULTATION_FIXTURE_DRAFT_MINUTES, 30, 2880) : 2880;
  const caseMinutes = fixture ? fixtureMinutes(env.CONSULTATION_FIXTURE_CASE_MINUTES, 31, 10080) : null;
  const recoveryMinutes = fixture ? fixtureMinutes(env.CONSULTATION_FIXTURE_RECOVERY_MINUTES, 1, 30) : 30;
  if (!draftMinutes || (fixture && (!caseMinutes || !recoveryMinutes))) return fail(404, 'handoff-disabled');
  const qrExpiresAt = Math.min(end, now + TTL_MS);
  const draftExpiresAt = Math.min(end, now + draftMinutes * 60_000);
  // A claimed case keeps its own clock. Without a fixture override it lives to the deployment cutoff
  // (or 90 days in live mode), never shorter than the QR window it came from.
  const caseExpiresAt = caseMinutes
    ? Math.min(end, now + caseMinutes * 60_000)
    : (live ? now + LIVE_CASE_TTL_MS : end);
  const action = path.slice(PREFIX.length);
  const cases = CASE_ACTIONS.includes(action);
  const pharmacy = cases || ['pharmacy-config', 'pharmacy-public', 'pharmacy-self', 'pharmacy-start', 'pharmacy-verify',
    'pharmacy-signup-email', 'pharmacy-confirm-email', 'pharmacy-signin', 'pharmacy-signout',
    'pharmacy-password-reset-request', 'pharmacy-password-reset-confirm',
    'pharmacy-address-search', 'pharmacy-address-detail'].includes(action);
  const recovery = action === 'recover' || action === 'redeem';
  if ((pharmacy || recovery) && !pharmacyEnabled) return fail(404, 'handoff-disabled');
  const db = env.CONSULTATION_DB;
  const openForm = async (row) => JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash, row.ciphertext, true));
  const cryptoOps = {
    seal: (aad, plain) => crypt(env.CONSULTATION_ENCRYPTION_KEY, aad, plain, false),
    open: (aad, cipher) => crypt(env.CONSULTATION_ENCRYPTION_KEY, aad, cipher, true),
  };
  const derive = await signer(env);
  if (request.method === 'GET') {
    if (directory) return json(200, { ok: true, pharmacies: pharmacyEnabled ? await callbackDirectory(db) : [] });
    if (action === 'pharmacy-config') {
      return json(200, { ok: true, fixtures: fixture, live: env.CONSULTATION_PHARMACY_MODE === 'live',
        places: { enabled: placesEnabled(env), stub: env.PLACES_STUB === '1' } });
    }
    if (action === 'pharmacy-public') {
      const id = String(url.searchParams.get('id') ?? '').trim();
      if (!/^[a-z0-9-]{1,63}$/.test(id)) return fail(400, 'request-invalid');
      const row = await db.prepare(`
        SELECT id, name, address, phone FROM consultation_pharmacies WHERE id = ? AND eligible = 1
      `).bind(id).first();
      if (!row) return fail(404, 'pharmacy-unavailable');
      const rawPhone = String(row.phone ?? '');
      return json(200, {
        ok: true,
        pharmacy: {
          id: row.id,
          name: row.name || pharmacyName(row.id),
          address: row.address || '',
          phone: /^email:/i.test(rawPhone) ? '' : rawPhone,
        },
      });
    }
    if (action === 'pharmacy-self') return phoneAction(action, env, env.CONSULTATION_DB, null, request, now, end);
    if (['pharmacy-terms', 'pharmacy-cases', 'pharmacy-hours', 'pharmacy-profile', 'pharmacy-followups', 'pharmacy-ai-queue',
      'pharmacy-direct-link-status', ...VACCINATION_GET_ACTIONS].includes(action)) {
      return pharmacyCaseAction(action, env, request, null, now, caseExpiresAt, openForm, (row) => readAddenda(env, row.creation_hash), cryptoOps, derive);
    }
    if (action === 'config') {
      const requested = url.searchParams.get('lang');
      return json(200, {
        ok: true,
        definition: standaloneDefinition(LOCALES.includes(requested) ? requested : 'fr'),
        places: { enabled: placesEnabled(env), stub: env.PLACES_STUB === '1' },
      });
    }
    return fail(404, 'not-found');
  }
  if (request.method !== 'POST' || directory) return fail(405, 'method-not-allowed');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== ORIGIN || (fetchSite && fetchSite !== 'same-origin')) return fail(403, 'origin-refused');
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return fail(400, 'request-invalid');
  const pharmacyWrite = [
    'pharmacy-start', 'pharmacy-verify', 'pharmacy-signup-email', 'pharmacy-confirm-email', 'pharmacy-signin', 'pharmacy-signout',
    'pharmacy-password-reset-request', 'pharmacy-password-reset-confirm',
  ].includes(action);
  const caseWrite = cases && !['pharmacy-terms', 'pharmacy-cases', 'pharmacy-followups', 'pharmacy-ai-queue',
    'pharmacy-direct-link-status',
    'pharmacy-vaccination-bootstrap', 'pharmacy-vaccination-manifest', 'pharmacy-vaccination-backup-status'].includes(action);
  const publicPlaces = ['address-search', 'address-detail'].includes(action);
  if (!pharmacyWrite && !caseWrite && !recovery && !publicPlaces
      && !['session', 'preview', 'ai-questions', 'ai-translate', 'requests', 'patient', 'revoke', 'replace', 'saved', 'followup', 'edit', 'delete',
        'addendum', 'archive', 'renew', 'email-receipt', 'pharmacy-address-search', 'pharmacy-address-detail'].includes(action)) return fail(404, 'not-found');
  const hasPhotoCap = action === 'requests' || action === 'pharmacy-assisted-intake';
  // Multimodal screenshot passes (up to 4 bounded images) need room; every other write stays tight.
  const hasAiVision = action === 'pharmacy-ai-assist' || action === 'pharmacy-ai-analyze';
  const maxBody = action === 'pharmacy-vaccination-backup-restore'
    ? 4 * 1024 * 1024
    : (hasAiVision ? 4 * 1024 * 1024 : (hasPhotoCap ? 256 * 1024 : 32 * 1024));
  const body = await readJson(request, maxBody);
  if (hasPhotoCap && record(body)) {
    const rawPhoto = body?.answers?.photoAttachment;
    const hasValidPhoto = record(rawPhoto) && typeof rawPhoto.dataUrl === 'string'
      && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]{16,220000}$/.test(rawPhoto.dataUrl);
    let trimmed = body;
    if (hasValidPhoto) {
      const { photoAttachment: _ignoredPhoto, ...restAnswers } = body.answers;
      trimmed = { ...body, answers: restAnswers };
    }
    if (new TextEncoder().encode(JSON.stringify(trimmed)).length > 32 * 1024) {
      return fail(413, 'body-too-large');
    }
  }
  if (action === 'preview') return previewByRef(env, body, now);
  const clientIp = clientIpFromRequest(request);
  const rateLimited = (retryAfterSec, code = 'rate-limited') => json(
    429,
    { ok: false, code, retryAfterSec, form: null },
    { 'retry-after': String(Math.max(1, Number(retryAfterSec) || 1)) },
  );
  if (action === 'ai-questions') {
    const ipLimit = await takeDurableRateLimit(env, 'worker-ai-questions', clientIp, { limit: 20, windowMs: 60_000, now });
    if (!ipLimit.allowed) return rateLimited(ipLimit.retryAfterSec);
    const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken);
    if (!turnstile.ok) return fail(403, turnstile.code);
    const globalCap = Math.max(1, Number(env?.GLOBAL_AI_HOURLY_LIMIT || 400));
    const globalLimit = await takeDurableRateLimit(env, 'worker-ai-global', 'global', { limit: globalCap, windowMs: 3_600_000, now });
    if (!globalLimit.allowed) return rateLimited(globalLimit.retryAfterSec);
    const { turnstileToken: _ignoredTurnstile, ...questionInput } = record(body) ? body : {};
    const questions = await generateAdaptiveQuestions(questionInput, { env, reasoningMode: reasoningModeFrom(request) });
    const qOutage = questions?.aiUnavailable || questions?.vertexUnavailable;
    if (qOutage) {
      return json(qOutage.status === 429 ? 429 : 503, {
        ok: false,
        error: 'AI_CANADA_UNAVAILABLE',
        region: qOutage.region || 'ca-central-1',
        retryable: qOutage.retryable !== false,
      });
    }
    return json(200, questions);
  }
  if (action === 'ai-translate') {
    const ipLimit = await takeDurableRateLimit(env, 'worker-ai-translate', clientIp, { limit: 20, windowMs: 60_000, now });
    if (!ipLimit.allowed) return rateLimited(ipLimit.retryAfterSec);
    const payload = translatePayload(body);
    if (!payload) return fail(400, 'locale-invalid');
    const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken);
    if (!turnstile.ok) return fail(403, turnstile.code);
    const globalCap = Math.max(1, Number(env?.GLOBAL_AI_HOURLY_LIMIT || 400));
    const globalLimit = await takeDurableRateLimit(env, 'worker-ai-global', 'global', { limit: globalCap, windowMs: 3_600_000, now });
    if (!globalLimit.allowed) return rateLimited(globalLimit.retryAfterSec);
    const translated = await translateClinicalSummary(payload, { env, reasoningMode: reasoningModeFrom(request) });
    const trOutage = translated?.aiUnavailable || translated?.vertexUnavailable;
    if (trOutage) {
      return json(trOutage.status === 429 ? 429 : 503, {
        ok: false,
        error: 'AI_CANADA_UNAVAILABLE',
        region: trOutage.region || 'ca-central-1',
        retryable: trOutage.retryable !== false,
      });
    }
    return json(200, translated);
  }
  if (action === 'address-search' || action === 'address-detail'
      || action === 'pharmacy-address-search' || action === 'pharmacy-address-detail') {
    const ipLimit = await takeDurableRateLimit(env, 'worker-places', clientIp, { limit: 30, windowMs: 60_000, now });
    if (!ipLimit.allowed) return rateLimited(ipLimit.retryAfterSec);
    const globalCap = Math.max(1, Number(env?.GLOBAL_PLACES_HOURLY_LIMIT || 600));
    const globalLimit = await takeDurableRateLimit(env, 'worker-places-global', 'global', { limit: globalCap, windowMs: 3_600_000, now });
    if (!globalLimit.allowed) return rateLimited(globalLimit.retryAfterSec);
    const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken);
    if (!turnstile.ok) return fail(403, turnstile.code);
    if (action === 'address-search') return placesSearch(env, body, fetch, { mode: 'address' });
    if (action === 'address-detail') return placesDetail(env, body);
    if (action === 'pharmacy-address-search') return placesSearch(env, body, fetch, { mode: 'pharmacy' });
    return placesDetail(env, body);
  }
  if (pharmacyWrite) {
    const pharmacyLimits = {
      'pharmacy-start': { bucket: 'worker-pharmacy-start', limit: 30, windowMs: 15 * 60_000, turnstile: true },
      'pharmacy-signup-email': { bucket: 'worker-pharmacy-signup-email', limit: 20, windowMs: 15 * 60_000, turnstile: true },
      'pharmacy-signin': { bucket: 'worker-pharmacy-signin', limit: 40, windowMs: 15 * 60_000, turnstile: false },
      'pharmacy-password-reset-request': { bucket: 'worker-pharmacy-reset', limit: 15, windowMs: 15 * 60_000, turnstile: true },
    }[action];
    if (pharmacyLimits) {
      const ipLimit = await takeDurableRateLimit(env, pharmacyLimits.bucket, clientIp, {
        limit: pharmacyLimits.limit,
        windowMs: pharmacyLimits.windowMs,
        now,
      });
      if (!ipLimit.allowed) return rateLimited(ipLimit.retryAfterSec);
      if (pharmacyLimits.turnstile) {
        const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken);
        if (!turnstile.ok) return fail(403, turnstile.code);
      }
    }
    return phoneAction(action, env, env.CONSULTATION_DB, body, request, now, end);
  }
  if (caseWrite) return pharmacyCaseAction(action, env, request, body, now, caseExpiresAt, openForm, (row) => readAddenda(env, row.creation_hash), cryptoOps, derive);
  const owner = ownerCookie(request);
  if (action === 'session') {
    if (!record(body) || Object.keys(body).length) return fail(400, 'request-invalid');
    const token = owner ?? hex(crypto.getRandomValues(new Uint8Array(32)));
    // The owner cookie never silently outlives the 48-hour claim window, including in fixture
    // mode. Multi-clock tests advance an explicit clock instead of relying on the cookie.
    const maxAge = Math.ceil(Math.min(end - now, COOKIE_MAX_AGE_S * 1000) / 1000);
    return json(200, { ok: true }, {
      'set-cookie': COOKIE + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + maxAge,
    });
  }
  if (action === 'saved' && !owner) {
    return record(body) && !Object.keys(body).length
      ? json(200, { ok: true, requests: [] })
      : fail(400, 'request-invalid');
  }
  if (!owner) return fail(403, 'patient-access-required');
  const ownerHash = await sha256(owner);
  if (action === 'email-receipt') {
    if (!record(body)) return fail(400, 'request-invalid');
    const keys = Object.keys(body);
    if (!keys.every((key) => ['caseId', 'origin', 'email', 'turnstileToken'].includes(key))
        || typeof body.caseId !== 'string' || !TOKEN.test(body.caseId)) {
      return fail(400, 'request-invalid');
    }
    const requested = body.origin === undefined || body.origin === null ? ORIGIN : localOrProdOrigin(body.origin, env);
    if (!requested) return fail(400, 'request-invalid');
    const receiptRow = await db.prepare('SELECT * FROM consultation_handoffs WHERE creation_hash = ?').bind(body.caseId).first();
    if (!receiptRow?.ciphertext || !constantTimeEqual(receiptRow.owner_hash, ownerHash)) return fail(403, 'patient-access-required');
    if ((receiptRow.case_expires_at ?? receiptRow.draft_expires_at) <= now) return fail(410, 'expired');
    const receiptForm = await openForm(receiptRow);
    // Send exclusively to the recipient email stored inside the sealed consultation record.
    const storedEmail = typeof receiptForm?.identity?.email === 'string'
      ? receiptForm.identity.email.trim().toLowerCase()
      : '';
    if (!storedEmail) return fail(409, 'patient-email-missing');
    const requestedEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (requestedEmail && requestedEmail !== storedEmail) {
      return fail(403, 'email-mismatch');
    }
    const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken);
    if (!turnstile.ok) return fail(403, turnstile.code);

    const rcptKey = await sha256Hex('worker-email-receipt:' + storedEmail);
    const globalCap = Math.max(1, Number(env?.GLOBAL_EMAIL_RECEIPT_HOURLY_LIMIT || 60));
    const reserved = [];
    const rollback = async () => {
      for (const entry of reserved) {
        await releaseDurableRateLimit(env, entry.bucket, entry.key, { windowMs: entry.windowMs, now });
      }
    };
    for (const check of [
      { bucket: 'worker-email-receipt-rcpt-cd', key: rcptKey, limit: 1, windowMs: 120_000, code: 'recipient-rate-limited' },
      { bucket: 'worker-email-receipt-rcpt-day', key: rcptKey, limit: 3, windowMs: 24 * 60 * 60_000, code: 'recipient-rate-limited' },
      { bucket: 'worker-email-receipt-ip', key: clientIp, limit: 10, windowMs: 15 * 60_000, code: 'rate-limited' },
      { bucket: 'worker-email-receipt-global', key: 'global', limit: globalCap, windowMs: 3_600_000, code: 'rate-limited' },
    ]) {
      const res = await takeDurableRateLimit(env, check.bucket, check.key, {
        limit: check.limit,
        windowMs: check.windowMs,
        now,
      });
      if (!res.allowed) {
        await rollback();
        return rateLimited(res.retryAfterSec, check.code);
      }
      reserved.push(check);
    }

    // /remise#case= doubles as the QR page while unclaimed and the tracking/summary page once claimed.
    const url = requested + '/remise#case=' + receiptRow.creation_hash;
    const sent = await sendOpaqueLinkEmail(env, {
      to: storedEmail,
      kind: 'receipt',
      url,
      caseCode: receiptRow.case_code || deriveCaseCode(receiptRow.creation_hash),
      pharmacyName: receiptRow.pharmacy_id ? pharmacyName(receiptRow.pharmacy_id) : null,
      locale: LOCALES.includes(receiptForm?.locale) ? receiptForm.locale : 'fr',
    });
    if (!sent.ok) {
      await rollback();
      return fail(sent.code === 'email-invalid' ? 400 : (sent.code === 'email-unavailable' ? 503 : 502), sent.code);
    }
    return json(200, { ok: true, sent: true, simulated: sent.simulated === true, caseCode: receiptRow.case_code || deriveCaseCode(receiptRow.creation_hash) });
  }
  if (action === 'requests') return create(owner, env, body, now, qrExpiresAt, draftExpiresAt, caseExpiresAt);
  if (action === 'edit') return record(body) ? edit(ownerHash, env, body, now) : fail(400, 'request-invalid');
  if (action === 'delete') return record(body) ? remove(ownerHash, env, body, now) : fail(400, 'request-invalid');
  if (action === 'addendum') return record(body) ? addendum(ownerHash, env, body, now) : fail(400, 'request-invalid');
  if (action === 'archive') return record(body) ? archive(env, ownerHash, body, now) : fail(400, 'request-invalid');
  if (action === 'renew') return record(body)
    ? renew(owner, env, body, now, qrExpiresAt, draftExpiresAt, caseExpiresAt) : fail(400, 'request-invalid');
  if (action === 'saved') return record(body) && !Object.keys(body).length
    ? saved(db, env, ownerHash, now) : fail(400, 'request-invalid');
  if (action === 'redeem') return redeem(db, body, ownerHash, now);
  const byCase = action === 'followup'
    || (['recover', 'patient'].includes(action) && Object.hasOwn(body ?? {}, 'caseId'));
  const value = byCase ? body?.caseId : body?.ref;
  if (!record(body) || Object.keys(body).length !== 1 || typeof value !== 'string' || !TOKEN.test(value)) {
    return fail(400, 'request-invalid');
  }
  const hash = byCase ? value : await sha256(value);
  if (action === 'replace') return replace(db, env, value, hash, ownerHash, now);
  const row = await db.prepare(byCase
    ? 'SELECT * FROM consultation_handoffs WHERE creation_hash = ?'
    : 'SELECT * FROM consultation_handoffs WHERE ref_hash = ?').bind(hash).first();
  // Even cases that have expired or been revoked disclose their state only to the owner.
  if (!row?.ciphertext || !constantTimeEqual(row.owner_hash, ownerHash)) return fail(403, 'patient-access-required');
  if ((row.case_expires_at ?? row.draft_expires_at) <= now) return fail(410, 'expired');
  if (!byCase && (row.expires_at <= now || row.revoked)) return fail(410, row.revoked ? 'revoked' : 'expired');
  if (action === 'recover') return recover(db, row, await openForm(row), ownerHash, now, recoveryMinutes);
  if (action === 'patient' || action === 'followup') {
    const form = await openForm(row);
    const history = await db.prepare(`
      SELECT status AS state, updated_at AS updatedAt FROM consultation_status_history
      WHERE creation_hash = ? ORDER BY updated_at, status <> 'callback-requested', id
    `).bind(row.creation_hash).all();
    const active = !row.pharmacy_id && !row.revoked && row.expires_at > now && Boolean(row.ref_ciphertext);
    const activeRef = active
      ? await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':ref', row.ref_ciphertext, true)
      : null;
    let clinical = {};
    if (row.clinical_ciphertext) {
      try {
        const parsed = JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, row.creation_hash + ':clinical', row.clinical_ciphertext, true));
        clinical = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch { clinical = {}; }
    }
    const followUpRows = await db.prepare(`
      SELECT id, status, due_on, appointment_at, urgency, ciphertext
      FROM consultation_followups WHERE case_id = ? AND status != 'cancelled' ORDER BY due_on ASC
    `).bind(row.creation_hash).all();
    const workflowSteps = computeAutoWorkflowSteps({ row, clinical, followUpCount: followUpRows.results.length });
    const followUps = await Promise.all(followUpRows.results.map(async (item) => {
      let data = {};
      try {
        data = JSON.parse(await crypt(env.CONSULTATION_ENCRYPTION_KEY, `${item.id}:followup`, item.ciphertext, true));
      } catch { data = {}; }
      return {
        id: item.id,
        dueOn: item.due_on,
        appointmentAt: item.appointment_at ?? null,
        actType: typeof data?.actType === 'string' ? data.actType : null,
        status: ['pending', 'completed', 'cancelled'].includes(item.status) ? item.status : 'pending',
        occurrenceIndex: Number.isInteger(data?.occurrenceIndex) ? data.occurrenceIndex : null,
        plannedCount: Number.isInteger(data?.plannedCount) ? data.plannedCount : null,
      };
    }));
    let waitPosition = null;
    if (row.pharmacy_id && ['received', 'callback'].includes(row.status)) {
      const waiting = await db.prepare(`
        SELECT creation_hash, urgency, appointment_at, created_at FROM consultation_handoffs
        WHERE pharmacy_id = ? AND status IN ('received', 'callback') AND case_expires_at > ?
      `).bind(row.pharmacy_id, now).all();
      const rank = { urgent: 0, 'semi-urgent': 1, 'non-urgent': 2 };
      const sorted = waiting.results.slice().sort((left, right) =>
        (rank[left.urgency] ?? 2) - (rank[right.urgency] ?? 2)
        || (left.appointment_at === null ? 1 : 0) - (right.appointment_at === null ? 1 : 0)
        || ((left.appointment_at ?? 0) - (right.appointment_at ?? 0))
        || (left.created_at - right.created_at)
        || String(left.creation_hash).localeCompare(String(right.creation_hash)));
      const index = sorted.findIndex((item) => item.creation_hash === row.creation_hash);
      if (index >= 0) waitPosition = { position: index + 1, totalWaiting: sorted.length };
    }
    // A refused case still belongs to the pharmacy that refused it: the patient keeps seeing the
    // explicit `refused` state and the refusing pharmacy's name/address so they can consult elsewhere.
    const state = row.status === 'refused' ? 'refused' : row.status;
    return json(200, { ok: true, caseId: row.creation_hash,
      caseCode: row.case_code || deriveCaseCode(row.creation_hash),
      status: { state, updatedAt: row.updated_at },
      appointmentAt: row.appointment_at ?? null,
      history: history.results, form,
      pharmacy: await receivedPharmacy(db, row.pharmacy_id),
      addenda: await readAddenda(env, row.creation_hash),
      workflowSteps,
      waitPosition,
      interventionSummary: clinical?.intervention?.patientSummary ? {
        text: clinical.intervention.patientSummary,
        actType: clinical.intervention.actType ?? null,
        recordedAt: clinical.interventionSavedAt ?? null,
      } : null,
      followUps,
      hasEmail: Boolean(form?.identity?.email),
      qrExpiresAt: row.expires_at, availableUntil: row.case_expires_at ?? row.draft_expires_at,
      revoked: Boolean(row.revoked), expired: row.expires_at <= now,
      ...(activeRef ? { ref: activeRef, qr: draw(activeRef) } : {}) });
  }
  if (action !== 'revoke') return fail(404, 'not-found');
  const result = await db.prepare(`
    UPDATE consultation_handoffs SET revoked = 1, ref_ciphertext = NULL
    WHERE ref_hash = ? AND owner_hash = ? AND revoked = 0 AND expires_at > ?
  `).bind(hash, ownerHash, now).run();
  return result.meta.changes ? json(200, { ok: true, code: 'revoked' }) : fail(409, 'request-closed');
}
