import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { sha256 } from '../cloudflare/worker/util.mjs';
import { pharmacyCaseAction } from '../cloudflare/worker/consultation-cases.mjs';
import { sendPasswordResetEmail } from '../cloudflare/worker/consultation-email.mjs';
import { confirmSignupEmail, phoneAction, requestPasswordReset, confirmPasswordReset } from '../cloudflare/worker/consultation-phone.mjs';
import { placesSearch, placesDetail, verifyPharmacyWithPlaces } from '../cloudflare/worker/consultation-places.mjs';
import { renderAnswers } from '../site/consultation-display.js';
import { sanitizeImages } from '../clinical/shared/ai-clinical.mjs';
import { onRequest as analyzeOnRequest } from '../functions/api/ai/analyze.js';
import { onRequest as assistOnRequest } from '../functions/api/ai/assist.js';
import { LOCALES, standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import { consultationWorker, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

let runner;
const SECRET = 'a'.repeat(64);
// Unified six-step dashboard workflow shared by the Worker and the pharmacy client.
const WORKFLOW_STEP_KEYS = ['patient_form', 'tech_confirmed', 'pharmacist_eval', 'intervention', 'follow_up', 'completed'];
const SORTED_WORKFLOW_STEP_KEYS = [...WORKFLOW_STEP_KEYS].sort();
const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const request = (action, body, cookie) => new Request(origin + (action.startsWith('/relay/v1/') ? action : prefix + action), {
  method: body ? 'POST' : 'GET',
  headers: { ...(body && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }) },
  body: body && JSON.stringify(body),
});
const send = (action, body, cookie) => runner.proxy(request(action, body, cookie));
const cookieFrom = (response) => response.headers.get('set-cookie')?.split(';')[0];
let owner;
let staff;

before(async () => {
  runner = await consultationWorker();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  owner = cookieFrom(await send('session', {}));
});

after(async () => { await runner?.mf.dispose(); });

function profile(overrides = {}) {
  return {
    phone: '5145550100', flow: 'signup', channel: 'voice',
    branch: { name: 'Pharmacie Fictive Nord', street: '100 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1' },
    email: 'fictional@example.invalid', fax: '', password: 'Fictional-Pass-2026!', applicantName: 'Fictional Applicant',
    authority: true, termsVersion: '2026-12-04-v1', ...overrides,
  };
}

async function signup(overrides = {}) {
  const phone = overrides.phone ?? '5145550100';
  const response = await send('pharmacy-start', profile({
    email: `fixture-${String(phone).replace(/\D/g, '')}@example.invalid`, ...overrides,
  }));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  return response.json();
}

async function verify(challenge, code) {
  return send('pharmacy-verify', {
    challenge, code: code ?? await fixtureOtp(SECRET, challenge), authorized: true,
  });
}

const clearChallenge = (phone) => runner.db.prepare('DELETE FROM consultation_phone_challenges WHERE phone = ?').bind(phone).run();

function patientForm() {
  return {
    attempt: randomBytes(32).toString('hex'), locale: 'fr', intent: 'prevention', storageConsent: true,
    identity: { firstName: 'Fictional', lastName: 'Secret Name', phone: '5145550199', ramq: 'ABCD95031500', sex: 'female', dateOfBirth: '1995-03-15' },
    answers: { reason: 'Fictional free text with Fictional Secret Name and ABCD95031500', course: 'sudden', intensity: 7 },
  };
}

test('migration 0007 upgrades a populated 0006 database and preserves existing sessions', async () => {
  const upgraded = await consultationWorker({
    async beforeMigration(file, db) {
      if (file !== '0007_consultation_s5a.sql') return;
      await db.batch([
        db.prepare("INSERT INTO consultation_pharmacies (id, phone, address, created_at, eligible) VALUES ('fx-qc-founder', '5141111111', 'Montréal, QC', ?, 1)")
          .bind(Date.now()),
        db.prepare("INSERT INTO consultation_staff_sessions (token_hash, pharmacy_id, expires_at) VALUES (?, 'fx-qc-founder', ?)")
          .bind('a'.repeat(64), Date.now() + 60_000),
      ]);
    },
  });
  try {
    const pharmacy = await upgraded.db.prepare("SELECT verification_status, phone_control FROM consultation_pharmacies WHERE id = 'fx-qc-founder'").first();
    assert.equal(pharmacy.verification_status, 'verified');
    assert.equal(pharmacy.phone_control, 'unverified');
    const session = await upgraded.db.prepare('SELECT last_seen_at, created_at FROM consultation_staff_sessions').first();
    assert.ok(session.last_seen_at > Date.now());
    assert.ok(session.created_at < session.last_seen_at);
  } finally {
    await upgraded.mf.dispose();
  }
});

test('migration 0008 drops guest preview tables left by the earlier 0007 on an isolated database', async () => {
  const upgraded = await consultationWorker({
    async beforeMigration(file, db) {
      if (file !== '0008_consultation_s5a_cleanup.sql') return;
      await db.batch([
        db.prepare('CREATE TABLE consultation_preview_grants (creation_hash TEXT, grant_hash TEXT, expires_at INTEGER)'),
        db.prepare('CREATE TABLE consultation_preview_attempts (grant_hash TEXT, source_hash TEXT, attempted_at INTEGER)'),
      ]);
    },
  });
  try {
    const tables = await upgraded.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'consultation_preview%' ORDER BY name").all();
    assert.deepEqual(tables.results, []);
  } finally {
    await upgraded.mf.dispose();
  }
});

test('registration stores a pending profile, verifies the fixture OTP and never returns the code', async () => {
  const started = await signup();
  assert.ok(started.challenge);
  assert.equal('code' in started, false);
  assert.equal(started.branch.name, 'Pharmacie Fictive Nord');
  const pending = await runner.db.prepare("SELECT eligible, verification_status, password_hash, password_salt FROM consultation_pharmacies WHERE phone = '5145550100'").first();
  assert.equal(pending.eligible, 0);
  assert.equal(pending.verification_status, 'pending');
  assert.notEqual(pending.password_hash, 'Fictional-Pass-2026!');
  assert.ok(pending.password_hash && pending.password_salt);
  const verified = await verify(started.challenge);
  assert.equal(verified.status, 200);
  staff = cookieFrom(verified);
  const terms = await (await send('pharmacy-terms', null, staff)).json();
  assert.equal((await send('pharmacy-settings', { callbacks: false, accept: terms.hash }, staff)).status, 200);
  const self = await (await send('pharmacy-self', null, staff)).json();
  assert.equal(self.ok, true);
  assert.equal(self.pharmacy.verificationStatus, 'verified');
  const activated = await runner.db.prepare("SELECT eligible, verification_status, phone_verified_at FROM consultation_pharmacies WHERE phone = '5145550100'").first();
  assert.equal(activated.eligible, 1);
  assert.equal(activated.verification_status, 'verified');
  assert.ok(activated.phone_verified_at > 0);
});

test('wrong branch, invalid password, sign-in lockout and good sign-in are deterministic', async () => {
  const manual = await send('pharmacy-start', profile({ phone: '5145550100', branch: { name: 'Wrong', street: '999 Wrong', city: 'Laval', province: 'QC', postalCode: 'H7A 1A1' } }));
  assert.equal(manual.status, 422);
  assert.equal((await manual.json()).code, 'manual-review');

  const started = await signup({
    phone: '5145550102',
    branch: { name: 'Pharmacie Fictive Sud', street: '200 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A2' },
  });
  assert.equal((await send('pharmacy-verify', { challenge: started.challenge, code: '000000', authorized: true })).status, 403);
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await send('pharmacy-signin', { phone: '5145550100', password: 'wrong-password' })).status, 401);
  }
  assert.equal((await send('pharmacy-signin', { phone: '5145550100', password: 'wrong-password' })).status, 429);
  await runner.db.prepare("DELETE FROM consultation_signin_attempts WHERE pharmacy_id = 'fx-qc-nord'").run();
  const signedIn = await send('pharmacy-signin', { phone: '5145550100', password: 'Fictional-Pass-2026!' });
  assert.equal(signedIn.status, 200);
  const body = await signedIn.json();
  assert.equal('password_hash' in body.pharmacy, false);
  assert.equal('password_salt' in body.pharmacy, false);
  assert.equal('eligible' in body.pharmacy, false);
});

test('the owner followup returns the active reference and QR only while unclaimed', async () => {
  const created = await send('requests', patientForm(), owner);
  assert.equal(created.status, 201);
  const { ref, caseId } = await created.json();
  const followup = await send('followup', { caseId }, owner);
  assert.equal(followup.status, 200);
  const body = await followup.json();
  assert.equal(body.caseId, caseId);
  assert.equal(body.ref, ref);
  assert.match(body.qr.url, new RegExp('#r=' + ref + '$'));
  assert.equal(body.qr.matrix.length, 57);
  const other = cookieFrom(await send('session', {}));
  assert.equal((await send('followup', { caseId }, other)).status, 403);
  assert.equal((await send('pharmacy-claim', { ref, confirm: true }, staff)).status, 200);
  const claimed = await send('followup', { caseId }, owner);
  assert.equal(claimed.status, 200);
  const after = await claimed.json();
  assert.equal('ref' in after, false);
  assert.equal('qr' in after, false);
});

test('the removed guest preview endpoints are gone', async () => {
  const created = await send('requests', patientForm(), owner);
  const { ref } = await created.json();
  const direct = await runner.mf.dispatchFetch(origin + '/relay/v1/preview', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ previewToken: 'a'.repeat(64) }),
  });
  assert.equal(direct.status, 404);
  assert.equal((await send('preview-enable', { ref, consent: true }, owner)).status, 404);
  assert.equal((await send('preview-close', { ref }, owner)).status, 404);
  assert.equal((await send('patient', { ref }, owner)).status, 200);
});

test('SMS fixture, OTP attempt cap and expiry fail closed', async () => {
  const sms = await signup({
    phone: '5145550109', channel: 'sms',
    branch: { name: 'Pharmacie Fictive SMS', street: '375 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A4' },
  });
  assert.equal(sms.channel, 'sms');
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await send('pharmacy-verify', { challenge: sms.challenge, code: '000000', authorized: true })).status, 403);
  }
  assert.equal((await verify(sms.challenge)).status, 403);

  const voice = await signup({
    phone: '5145550103',
    branch: { name: 'Pharmacie Fictive Voix', street: '350 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A3' },
  });
  await runner.db.prepare('UPDATE consultation_phone_challenges SET expires_at = ? WHERE challenge_hash = ?')
    .bind(1, await sha256(voice.challenge)).run();
  assert.equal((await verify(voice.challenge)).status, 403);
});

test('runtime demo phone follows the full fixture OTP flow only with the local env value', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', LOCAL_PREVIEW_DEMO_PHONES: '5145550199' });
  const started = await signup({
    phone: '5145550199',
    branch: { name: 'Pharmacie Démo', street: '42 Rue Démo', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1' },
    applicantName: 'Demo Applicant', email: 'demo@example.invalid',
  });
  assert.ok(started.challenge);
  assert.equal('code' in started, false);
  assert.equal((await verify(started.challenge)).status, 200);
});

test('SMS requests fall back to voice for lines that are not SMS-capable', async () => {
  await clearChallenge('5145550103');
  const voiceOnly = await signup({
    phone: '5145550103', channel: 'sms',
    branch: { name: 'Pharmacie Fictive Voix', street: '350 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A3' },
  });
  assert.equal(voiceOnly.channel, 'voice');
  await clearChallenge('5145550102');
  const location = await signup({
    phone: '5145550102', channel: 'sms',
    branch: { name: 'Pharmacie Fictive Sud', street: '200 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A2' },
  });
  assert.equal(location.channel, 'voice');
});

test('a password over 128 characters is rejected as too long', async () => {
  const response = await send('pharmacy-start', profile({ password: 'x'.repeat(129) }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'password-too-long');
});

test('the local address stub returns suggestions and a Québec address only when enabled', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', PLACES_STUB: '1', GOOGLE_PLACES_API_KEY: '' });
  const config = await (await send('pharmacy-config')).json();
  assert.equal(config.places.enabled, true);
  assert.equal(config.places.stub, true);
  const search = await send('pharmacy-address-search', { query: 'Pharmacie Fictive' });
  assert.equal(search.status, 200);
  const { suggestions } = await search.json();
  assert.ok(suggestions.length > 0);
  const detail = await send('pharmacy-address-detail', { placeId: suggestions[0].placeId });
  assert.equal(detail.status, 200);
  assert.deepEqual((await detail.json()).address, {
    street: '100 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1',
  });
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', PLACES_STUB: '', GOOGLE_PLACES_API_KEY: '' });
  assert.equal((await send('pharmacy-address-search', { query: 'Pharmacie' })).status, 404);
});

test('a duplicate pharmacy email is refused without replacing the first account', async () => {
  await clearChallenge('5145550103');
  await signup({
    phone: '5145550103',
    branch: { name: 'Pharmacie Fictive Voix', street: '350 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A3' },
    email: 'shared-address@example.invalid',
  });
  const duplicate = await send('pharmacy-start', profile({
    phone: '5145550109', email: 'shared-address@example.invalid',
    branch: { name: 'Pharmacie Fictive SMS', street: '375 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A4' },
  }));
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, 'email-in-use');
});

const CLAIM_REF = 'a'.repeat(64);

// Minimal DOM fake shared by the page-script harness. Elements start hidden like the server HTML and
// only record the properties the pending-claim code touches.
function pageElement(tag = 'div') {
  return {
    tag, hidden: true, textContent: '', value: '', href: '', checked: false, disabled: false,
    width: 0, className: '', dataset: {}, style: {}, children: [],
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {},
    getAttribute() { return null; }, append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; }, insertBefore() {},
    closest() { return null; }, focus() {}, setSelectionRange() {},
    reportValidity() { return true; }, querySelector() { return null; }, querySelectorAll() { return []; },
  };
}

// Runs a real site page script with a throwing sessionStorage (SecurityError-like) and a working
// in-memory location/history so the un-storable pending claim path is exercised as production code.
async function runPageScript(file, { hash = '', signedIn = false, configAvailable = true, followupData = null } = {}) {
  const source = (await fs.readFile(new URL('../site/' + file, import.meta.url), 'utf8'))
    .replace(/^import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^import .*$/gm, '');
  const elements = new Map();
  const elementFor = (id) => {
    if (!elements.has(id)) elements.set(id, pageElement());
    return elements.get(id);
  };
  const links = { register: pageElement(), connexion: pageElement(), signin: pageElement() };
  links.register.href = '/inscription';
  links.connexion.href = '/connexion';
  links.signin.href = '/connexion';
  const rewrites = [];
  const replacements = [];
  const assignments = [];
  const document = {
    documentElement: {},
    addEventListener() {},
    removeEventListener() {},
    getElementById: elementFor,
    createElement: (tag) => pageElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text ?? '') }),
    querySelector: (selector) => (selector === '#signin-link a' ? links.signin : null),
    querySelectorAll: (selector) => {
      if (selector.includes('/inscription')) return [links.register];
      if (selector.includes('/connexion')) return [links.connexion];
      return [];
    },
  };
  const pathname = { 'remise.js': '/remise', 'connexion.js': '/connexion', 'register.js': '/inscription', 'tableau.js': '/tableau' }[file];
  const location = {
    hash, pathname, search: '',
    replace(url) { replacements.push(url); },
    assign(url) { assignments.push(url); },
  };
  const history = { state: null, replaceState(state, title, url) { rewrites.push(url); } };
  const blockedStorage = {
    getItem() { throw new Error('SecurityError: session storage blocked'); },
    setItem() { throw new Error('SecurityError: session storage blocked'); },
    removeItem() { throw new Error('SecurityError: session storage blocked'); },
  };
  const handoffFetch = async (action) => {
    if (action === 'pharmacy-config') return { ok: configAvailable, fixtures: true };
    if (action.startsWith('config?lang=')) {
      return { ok: true, definition: { intent: { values: [] }, identity: [], questions: [] } };
    }
    if (action === 'pharmacy-self') return { ok: signedIn, pharmacy: { address: '1 rue Fictive', phone: '5145550100' } };
    if (action === 'followup') return followupData ?? { ok: false };
    if (action === 'preview') {
      return {
        ok: true,
        preview: {
          locale: 'fr',
          intent: 'symptoms',
          caseCode: 'PS-TEST-0001',
          answers: { reason: 'Motif apercu', intensity: 5 },
          clinicalContext: {},
        },
      };
    }
    if (action === 'pharmacy-cases' || action === 'pharmacy-terms') return { ok: false };
    return { ok: false };
  };
  class Option { constructor(text, value) { this.text = text; this.value = value; } }
  const context = vm.createContext({
    document, location, history, sessionStorage: blockedStorage, localStorage: {},
    handoffFetch, fetch: async () => ({ ok: false }), AbortSignal: globalThis.AbortSignal,
    URL, URLSearchParams, Intl, crypto: globalThis.crypto, Option, console,
    addEventListener() {}, setTimeout, clearTimeout,
    requestAnimationFrame: () => 0,
    window: { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
    handoffCopy: () => ({}),
    followupCopy: () => ({
      progressTitle: 'Progression de votre consultation',
      stepForm: 'Formulaire envoyé', stepTech: 'Vérification équipe', stepEval: 'Évaluation pharmacien',
      stepIntervention: 'Intervention pharmacien', stepFollowup: 'Suivi(s)', stepDone: 'Terminée',
      stepDoneSub: 'Terminé', stepCurrentSub: 'En cours', stepPendingSub: 'À venir', stepRefusedSub: 'Refusée',
      emailInputPlaceholder: 'votre@courriel.ca', emailInvalid: 'Courriel invalide.', emailUnavailable: 'Indisponible.',
      interventionPrint: 'Imprimer / PDF', copySummaryBtn: 'Copier le résumé',
      followupsTitle: 'Suivis', completedAccessNote: 'Consultation terminée.',
      claimedTrackNote: 'Suivi par {pharmacy}', qrValidTrackNote: 'Code QR valide jusqu’au {date}',
      waitPosition: 'Position {pos} sur {total}',
    }),
    followupUrl: () => '', followupDate: () => '', preferredFollowupLocale: () => 'fr',
    statusLabel: () => '', renderAddenda() {}, renderAnswers() {}, drawHandoff() {},
    attachPlacesAutocomplete() { return () => {}; },
    readBrowserByokConfig: () => ({}),
    normalizeByokConfig: (x) => (x && typeof x === 'object' ? x : {}),
    generateClinicCacheSalt: () => '0'.repeat(32),
    saveBrowserByokConfig: (x) => x,
    CQL_BYOK_DEFAULT_ENDPOINT: 'https://direct.api.cql.ca/v1',
    LOCAL_BYOK_DEFAULT_ENDPOINT: 'http://localhost:11434/v1',
    SMS_BYOK_PROVIDERS: ['none', 'pingram', 'clicksend', 'voipms', 'telnyx', 'webhook'],
    EMAIL_CLIENT_PREFS: ['mailto', 'outlook', 'gmail', 'copy'],
    buildCompactPmsShare: () => ({ text: '', charCount: 0, singleSmsSegment: true, shortFallbackText: '', shortFallbackCharCount: 0 }),
    buildZeroPhiEmailDraft: () => ({ subject: '', body: '', fullText: '', mailtoHref: () => '', outlookWebHref: () => '', gmailHref: () => '' }),
    buildZeroPhiSmsText: () => '',
    consultationStates: { received: 'Recue' }, needsIdentityConfirmation: () => false,
    TORONTO: 'America/Toronto',
    closed: new Set(['done', 'cancelled', 'unreachable', 'refused']),
    APPROACH_LABELS: { counter: 'Comptoir', phone: 'Téléphone', assisted: 'Assisté', tablet: 'Tablette', web: 'En ligne' },
    APPROACH_LABELS_EN: { counter: 'Counter', phone: 'Phone', assisted: 'Assisted', tablet: 'Tablet', web: 'Online' },
    APPROACH_FORM_LABELS: { web: 'Rempli en ligne', counter: 'Rempli au comptoir', phone: 'Rempli par téléphone', assisted: 'Rempli au comptoir (mode assisté)', tablet: 'Rempli sur tablette (kiosque)' },
    APPROACH_FORM_LABELS_EN: { web: 'Filled online', counter: 'Filled at counter', phone: 'Filled by phone', assisted: 'Filled at counter (assisted)', tablet: 'Filled on tablet (kiosk)' },
    URGENCY_LABELS: { urgent: 'Urgent', 'semi-urgent': 'Semi-urgent', 'non-urgent': 'Non urgent' },
    URGENCY_LABELS_EN: { urgent: 'Urgent', 'semi-urgent': 'Semi-urgent', 'non-urgent': 'Non-urgent' },
    URGENCY_ORDER: { urgent: 0, 'semi-urgent': 1, 'non-urgent': 2 },
    ACT_LABELS: { 'suivi-clinique': 'Suivi clinique', ajustement: 'Ajustement', labo: 'Labo', vaccination: 'Vaccination', autre: 'Autre' },
    ACT_LABELS_EN: { 'suivi-clinique': 'Clinical follow-up', ajustement: 'Adjustment', labo: 'Lab', vaccination: 'Vaccination', autre: 'Other' },
    FOLLOWUP_OUTCOME_LABELS: { intervention: 'Intervention effectuée', stable: 'Stable / cible atteinte', adjusted: 'Ajustement / modification', referred: 'Référence médecin', unreachable: 'Non rejoint', other: 'Autre' },
    FOLLOWUP_OUTCOME_LABELS_EN: { intervention: 'Intervention done', stable: 'Stable / target met', adjusted: 'Adjustment / change', referred: 'MD referral', unreachable: 'Unreachable', other: 'Other' },
    CASE_STATUS_EN: { received: 'Pending', callback: 'Scheduled', done: 'Completed', completed: 'Completed', cancelled: 'Cancelled', unreachable: 'Unreachable', refused: 'Declined' },
    PROGRESS_STEPS: [],
    CATEGORY_DEFS: { consultation: { label: 'Consultation', en: 'Consultation' } },
    AI_REASONING_STORAGE_KEY: 'pharmasoins:ai-reasoning-v1',
    AI_REASONING_VALUES: ['auto', 'low', 'high'],
    AI_RETIRED_STORAGE_PREFIXES: ['ps_ai_', 'ps_or_'],
    AI_MODE_MANAGED: 'cql', AI_MODE_SELF_HOSTED: 'self-hosted-openai', AI_MODE_DISABLED: 'disabled',
    AI_MANAGED_MODEL_LABEL: 'Digby-Dart-1 (CQL Canada)', AI_DEEP_MODEL_LABEL: 'DeepSeek-V4.1-Flash-1214 (CQL Canada)',
    AI_MANAGED_PROVIDER_LABEL: 'Montréal → CQL Colombie-Britannique · sans conservation',
    AI_MANAGED_PROVIDER_LABEL_EN: 'Montreal → CQL British Columbia · nothing saved',
    AI_SELF_HOSTED_LABEL: 'Serveur local privé', AI_SELF_HOSTED_LABEL_EN: 'Private local server',
    AI_CANADA_UNAVAILABLE_MESSAGE: 'IA clinique canadienne temporairement indisponible (CQL Canada).',
    AI_ENDPOINT_BADGE_LABELS: { local: 'Sur cet ordinateur', lan: 'Réseau interne', public: 'Serveur externe', blocked: 'Adresse refusée' },
    AI_ENDPOINT_BADGE_LABELS_EN: { local: 'This computer', lan: 'Internal network', public: 'External server', blocked: 'Blocked address' },
    parsePendingClaim: () => {
      const h = new URLSearchParams(String(location.hash ?? '').replace(/^#/, ''));
      const q = (h.get('q') ?? '').trim();
      if (q.startsWith('PSQ1:')) return q;
      const v = (h.get('v') ?? '').trim();
      if (v.startsWith('PSV1:')) return v;
      const r = (h.get('r') ?? '').trim();
      return /^[a-f0-9]{64}$/.test(r) ? r : '';
    },
    claimHashSuffix: (c) => (!c ? '' : c.startsWith('PSQ1:') ? '#q=' + encodeURIComponent(c) : c.startsWith('PSV1:') ? '#v=' + encodeURIComponent(c) : /^[a-f0-9]{64}$/.test(c) ? '#r=' + c : ''),
    safeStorage: () => null,
    purgeLegacyAiStorage: () => {},
    aiCanadaFailureMessage: () => '',
    readAiErrorPayload: async () => null,
    addIsoDays: (d) => d,
    addIsoMonths: (d) => d,
    weekStartMonday: (d) => d,
    monthGridInfo: () => ({ startIso: '', endIso: '', cells: [] }),
    formatMonthHeading: () => '',
    formatWeekHeading: () => '',
    formatStatsDuration: () => '—',
    createTableauDonateBinder: () => () => {},
  });
  vm.runInContext(source, context, { filename: file });
  for (let tick = 0; tick < 6; tick += 1) await new Promise((resolve) => setImmediate(resolve));
  return {
    probe: (expression) => vm.runInContext(expression, context),
    elements, links, rewrites, replacements, assignments,
  };
}

test('blocked sessionStorage keeps a validated claim reference in page memory and the handoff links', async () => {
  // remise: guest scan reveals non-PII apercu and carries the reference on signup/signin links without sessionStorage.
  const guestScan = await runPageScript('remise.js', { hash: '#r=' + CLAIM_REF });
  assert.equal(guestScan.elements.get('apercu-panel').hidden, false);
  assert.equal(guestScan.elements.get('apercu-answers').hidden, false);
  assert.equal(guestScan.elements.get('apercu-signin').href, '/connexion#r=' + CLAIM_REF);
  assert.equal(guestScan.elements.get('apercu-signup').href, '/inscription#r=' + CLAIM_REF);
  assert.deepEqual(guestScan.replacements, []);
  const signedInScan = await runPageScript('remise.js', { hash: '#r=' + CLAIM_REF, signedIn: true });
  assert.deepEqual(signedInScan.replacements, ['/tableau#r=' + CLAIM_REF]);
  const rejectedScan = await runPageScript('remise.js', { hash: '#r=not-a-valid-reference' });
  assert.deepEqual(rejectedScan.replacements, []);
  assert.notEqual(rejectedScan.elements.get('apercu-panel')?.hidden, false);

  // connexion: keep the reference, reveal the pending banner and offer /inscription#r= after scrubbing.
  const connexion = await runPageScript('connexion.js', { hash: '#r=' + CLAIM_REF });
  assert.equal(connexion.probe('pendingRef'), CLAIM_REF);
  assert.equal(connexion.elements.get('connexion-pending').hidden, false);
  assert.equal(connexion.links.register.href, '/inscription#r=' + CLAIM_REF);
  assert.equal(connexion.rewrites.at(-1), '/connexion');
  const badConnexion = await runPageScript('connexion.js', { hash: '#r=not-a-valid-reference' });
  assert.equal(badConnexion.probe('pendingRef'), null);
  assert.equal(badConnexion.elements.get('connexion-pending')?.hidden ?? true, true);
  assert.equal(badConnexion.links.register.href, '/inscription');

  // register: keep the reference and hand it to sign-in through /connexion#r=.
  const register = await runPageScript('register.js', { hash: '#r=' + CLAIM_REF });
  assert.equal(register.probe('pendingRef'), CLAIM_REF);
  assert.equal(register.elements.get('register-pending').hidden, false);
  assert.equal(register.links.connexion.href, '/connexion#r=' + CLAIM_REF);
  assert.equal(register.rewrites.at(-1), '/inscription');
  const badRegister = await runPageScript('register.js', { hash: '#r=not-a-valid-reference' });
  assert.equal(badRegister.probe('pendingRef'), null);
  assert.equal(badRegister.elements.get('register-pending')?.hidden ?? true, true);
  assert.equal(badRegister.links.connexion.href, '/connexion');

  // tableau: read the fragment into memory, prefill the claim and scrub the URL.
  const tableau = await runPageScript('tableau.js', { hash: '#r=' + CLAIM_REF, signedIn: true });
  assert.equal(tableau.probe('pending'), CLAIM_REF);
  assert.equal(tableau.elements.get('claim-ref').value, CLAIM_REF);
  assert.equal(tableau.rewrites.at(-1), '/tableau');
  const badTableau = await runPageScript('tableau.js', { hash: '#r=not-a-valid-reference', signedIn: true });
  assert.equal(badTableau.probe('pending'), '');
  assert.equal(badTableau.elements.get('claim-ref').value, '');
});

test('unavailable pharmacy configuration keeps the sign-in form closed', async () => {
  const page = await runPageScript('connexion.js', { configAvailable: false });
  assert.equal(page.elements.get('connexion-closed').hidden, false);
  assert.equal(page.elements.get('connexion-form').hidden, true);
});

test('every locale has a full-name label and legacy fullName renders once without duplicating split names', () => {
  const labels = {
    fr: 'Nom complet', en: 'Full name', vi: 'Họ tên', 'zh-Hans': '姓名', 'zh-Hant': '姓名',
    es: 'Nombre completo', el: 'Ονοματεπώνυμο', it: 'Nome completo',
  };
  const node = (tag) => ({ tag, children: [], textContent: '', replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } });
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => node(tag) };
  try {
    const legacy = { intent: null, identity: { fullName: 'Camille Legacy', phone: '5145550199' }, answers: { reason: 'Motif' } };
    for (const locale of LOCALES) {
      const definition = standaloneDefinition(locale);
      const host = node('dl');
      renderAnswers(host, legacy, definition);
      const terms = host.children.filter((entry) => entry.tag === 'dt').map((entry) => entry.textContent);
      const values = host.children.filter((entry) => entry.tag === 'dd').map((entry) => entry.textContent);
      assert.equal(terms.filter((text) => text === labels[locale]).length, 1, locale);
      assert.equal(values.filter((text) => text === 'Camille Legacy').length, 1, locale);
    }
    const modern = {
      intent: null,
      identity: { firstName: 'Camille', lastName: 'Moderne', fullName: 'Camille Moderne', phone: '5145550199' },
      answers: { reason: 'Motif' },
    };
    const definition = standaloneDefinition('fr');
    const host = node('dl');
    renderAnswers(host, modern, definition);
    const terms = host.children.filter((entry) => entry.tag === 'dt').map((entry) => entry.textContent);
    const values = host.children.filter((entry) => entry.tag === 'dd').map((entry) => entry.textContent);
    assert.equal(terms.includes('Prénom'), true);
    assert.equal(terms.includes('Nom'), true);
    assert.equal(terms.filter((text) => text === definition.fullNameLabel).length, 0);
    assert.equal(values.filter((text) => text === 'Camille Moderne').length, 0);
  } finally {
    globalThis.document = previous;
  }
});

test('changing intake locale preserves both allergy choices and the detail field', async () => {
  const source = (await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '').replace(/\ninit\(\);\s*$/, '\n');
  let choice;
  const field = { insertBefore(select) { choice = select; } };
  const input = { ...pageElement(), closest: () => field };
  const document = {
    getElementById: () => input,
    createElement: () => ({
      ...pageElement(),
      addEventListener(event, listener) { this[event] = listener; },
    }),
  };
  const context = vm.createContext({ document, setTimeout: () => 0, clearTimeout() {} });
  vm.runInContext(source, context);
  const state = vm.runInContext('state', context);
  const attach = vm.runInContext('attachAllergyChoice', context);
  const copy = vm.runInContext('STATIC', context);
  state.controls['private-allergies'] = {};
  for (const locale of LOCALES) {
    state.locale = locale;
    state.copy = copy[locale];
    attach();
    assert.equal(choice.value, '', locale);
    assert.equal(input.hidden, true, locale);
    assert.equal(state.privateAnswers.allergies, undefined, locale);
  }
  choice.value = 'none';
  choice.change();
  for (const locale of LOCALES) {
    state.locale = locale;
    state.copy = copy[locale];
    attach();
    assert.equal(choice.value, 'none', locale);
    assert.equal(input.hidden, true, locale);
    assert.equal(state.privateAnswers.allergies, copy[locale].allergyNone, locale);
  }
  choice.value = 'yes';
  choice.change();
  assert.equal(input.hidden, false);
  assert.equal(input.value, '');
  assert.equal(state.privateAnswers.allergies, undefined);
  state.privateAnswers.allergies = input.value = 'Synthetic allergy';
  for (const locale of LOCALES) {
    state.locale = locale;
    state.copy = copy[locale];
    attach();
    assert.equal(choice.value, 'yes', locale);
    assert.equal(input.hidden, false, locale);
    assert.equal(input.value, 'Synthetic allergy', locale);
    assert.equal(state.privateAnswers.allergies, input.value, locale);
  }
});

test('Worker places address mode and dashboard overhaul APIs persist encrypted cases, hours, meta and follow-ups in D1', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', PLACES_STUB: '1', GOOGLE_PLACES_API_KEY: '' });
  const addrSearch = await send('address-search', { query: '1234 Rue Sainte-Catherine', lang: 'fr' });
  assert.equal(addrSearch.status, 200);
  const { suggestions } = await addrSearch.json();
  assert.equal(suggestions[0]?.placeId, 'stub-addr-1');
  const addrDetail = await send('address-detail', { placeId: 'stub-addr-1' });
  assert.equal(addrDetail.status, 200);
  assert.equal((await addrDetail.json()).address.postalCode, 'H3G 1P1');
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', PLACES_STUB: '', GOOGLE_PLACES_API_KEY: '' });

  // Unauthenticated calls to dashboard overhaul actions fail closed.
  assert.equal((await send('pharmacy-hours', null)).status, 401);
  assert.equal((await send('pharmacy-followups', null)).status, 401);

  // Opening hours GET default + POST update + GET persisted.
  const defaultHoursRes = await send('pharmacy-hours', null, staff);
  assert.equal(defaultHoursRes.status, 200);
  const defaultHours = await defaultHoursRes.json();
  assert.equal(defaultHours.openingHours.slotMinutes, 30);

  const nextHours = {
    slotMinutes: 45,
    days: { ...defaultHours.openingHours.days, sun: { open: false, start: '10:00', end: '17:00' } },
  };
  const savedHoursRes = await send('pharmacy-hours', { openingHours: nextHours }, staff);
  assert.equal(savedHoursRes.status, 200);
  assert.equal((await (await send('pharmacy-hours', null, staff)).json()).openingHours.slotMinutes, 45);
  assert.equal((await (await send('pharmacy-hours', null, staff)).json()).openingHours.days.sun.open, false);

  // Direct counter/phone/assisted case creation with encrypted payload + appointmentAt + meta updates.
  const slotMs = Date.now() + 3_600_000;
  const createdRes = await send('pharmacy-case-create', {
    firstName: 'Fictional',
    lastName: 'Comptoir',
    phone: '5145550188',
    email: 'Fictional@Example.COM',
    ramq: 'COMF90010100',
    sex: 'female',
    dateOfBirth: '1990-01-01',
    address: '100 Rue Exemple',
    postalCode: 'h2x1y4',
    intent: 'symptoms',
    allergies: 'Pénicilline',
    pregnant: 'yes',
    dueDate: '2026-10-15',
    approach: 'assisted',
    urgency: 'urgent',
    reason: 'Renouvellement synthétique au comptoir',
    appointmentAt: slotMs,
    answers: {
      product: 'Ibuprofène',
      productRecommendedBy: 'Médecin',
      smoking: 'no',
      smokingAmount: 'should-be-dropped',
      alcohol: 'yes',
      alcoholPerWeek: '2/sem',
      intensity: 6,
    },
    note: 'Note initiale synthétique',
  }, staff);
  assert.equal(createdRes.status, 201);
  const { id: caseId } = await createdRes.json();

  const detailBefore = await (await send('pharmacy-case', { id: caseId }, staff)).json();
  assert.equal(detailBefore.ok, true);
  assert.equal(detailBefore.approach, 'assisted');
  assert.equal(detailBefore.urgency, 'urgent');
  assert.equal(detailBefore.workflowSteps.patient_form, true);
  assert.equal(detailBefore.workflowSteps.tech_confirmed, true);
  assert.equal(detailBefore.notes[0]?.text, 'Note initiale synthétique');
  assert.equal(detailBefore.form.intent, 'symptoms');
  assert.equal(detailBefore.form.identity.firstName, 'Fictional');
  assert.equal(detailBefore.form.identity.email, 'fictional@example.com');
  assert.equal(detailBefore.form.identity.postalCode, 'H2X 1Y4');
  assert.equal(detailBefore.form.identity.allergies, 'Pénicilline');
  assert.equal(detailBefore.form.identity.dueDate, '2026-10-15');
  assert.equal(detailBefore.form.answers.product, 'Ibuprofène');
  assert.equal(detailBefore.form.answers.alcoholPerWeek, '2/sem');
  assert.equal(detailBefore.form.answers.intensity, 6);
  assert.equal(detailBefore.form.answers.smokingAmount, undefined);

  const metaRes = await send('pharmacy-case-meta', {
    id: caseId,
    urgency: 'semi-urgent',
    step: 'pharmacist_eval',
    done: true,
    note: 'Évaluation effectuée.',
  }, staff);
  assert.equal(metaRes.status, 200);
  const metaBody = await metaRes.json();
  assert.equal(metaBody.urgency, 'semi-urgent');
  assert.equal(metaBody.workflowSteps.pharmacist_eval, true);
  assert.equal(metaBody.notes.length, 2);

  // `notes_json` must be encrypted at rest in D1 (`enc:v1:...`), while still supporting legacy JSON reads.
  const rawRow = await runner.db.prepare('SELECT notes_json FROM consultation_handoffs WHERE creation_hash = ?').bind(caseId).first();
  assert.ok(typeof rawRow?.notes_json === 'string' && rawRow.notes_json.startsWith('enc:v1:'), `expected enc:v1 prefix, got ${rawRow?.notes_json}`);
  assert.equal(rawRow.notes_json.includes('Note initiale'), false);
  assert.equal(rawRow.notes_json.includes('Évaluation effectuée'), false);

  const listAfter = await (await send('pharmacy-cases', null, staff)).json();
  const listedCase = listAfter.cases.find((item) => item.id === caseId);
  assert.equal(listedCase?.notesCount, 2);
  const detailAfter = await (await send('pharmacy-case', { id: caseId }, staff)).json();
  assert.deepEqual(detailAfter.notes.map((n) => n.text), ['Note initiale synthétique', 'Évaluation effectuée.']);

  const savedRawNotes = rawRow.notes_json;
  await runner.db.prepare('UPDATE consultation_handoffs SET notes_json = ? WHERE creation_hash = ?')
    .bind(JSON.stringify([{ text: 'Legacy plaintext note', at: 1000 }]), caseId)
    .run();
  const legacyDetail = await (await send('pharmacy-case', { id: caseId }, staff)).json();
  assert.equal(legacyDetail.notes[0]?.text, 'Legacy plaintext note');
  const upgradedRes = await send('pharmacy-case-meta', { id: caseId, note: 'Upgrade to enc' }, staff);
  assert.equal(upgradedRes.status, 200);
  const upgradedRow = await runner.db.prepare('SELECT notes_json FROM consultation_handoffs WHERE creation_hash = ?').bind(caseId).first();
  assert.ok(String(upgradedRow?.notes_json ?? '').startsWith('enc:v1:'));
  assert.equal(String(upgradedRow?.notes_json ?? '').includes('Upgrade to enc'), false);
  await runner.db.prepare('UPDATE consultation_handoffs SET notes_json = ? WHERE creation_hash = ?')
    .bind(savedRawNotes, caseId)
    .run();

  // Standalone follow-ups (multiple occurrences spaced by intervalDays) + status update.
  const fuCreate = await send('pharmacy-followup-create', {
    firstName: 'Fictional',
    lastName: 'Suivi',
    phone: '5145550177',
    rxNumber: 'RX-555',
    rxRef: 'REF-9',
    actType: 'Vaccination',
    firstDueOn: '2026-12-05',
    intervalDays: 10,
    plannedCount: 3,
    urgency: 'urgent',
    initials: 'AB',
    note: 'Suivi synthétique chiffré',
    caseId,
  }, staff);
  assert.equal(fuCreate.status, 201);
  const { followUps: createdFollowUps } = await fuCreate.json();
  assert.equal(createdFollowUps.length, 3);
  assert.deepEqual(createdFollowUps.map((f) => f.dueOn), ['2026-12-05', '2026-12-15', '2026-12-25']);

  const listedBefore = await (await send('pharmacy-followups', null, staff)).json();
  assert.equal(listedBefore.ok, true);
  assert.equal(listedBefore.followUps.length, 3);
  assert.equal(listedBefore.followUps[0].rxNumber, 'RX-555');

  const fuUpdate = await send('pharmacy-followup-update', {
    id: createdFollowUps[0].id,
    status: 'completed',
  }, staff);
  assert.equal(fuUpdate.status, 200);
  const listedAfter = await (await send('pharmacy-followups', null, staff)).json();
  assert.equal(listedAfter.followUps.find((f) => f.id === createdFollowUps[0].id)?.status, 'completed');

  // Permanent consultation deletion requires auth and cascades across linked follow-ups, history, and addenda.
  assert.equal((await send('pharmacy-case-delete', { id: caseId })).status, 401);
  const delRes = await send('pharmacy-case-delete', { id: caseId }, staff);
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.ok, true);
  assert.equal(delJson.deletedFollowUps, 3);
  assert.equal((await send('pharmacy-case', { id: caseId }, staff)).status, 404);
  const afterDelFu = await (await send('pharmacy-followups', null, staff)).json();
  assert.equal(afterDelFu.followUps.filter((f) => f.caseId === caseId).length, 0);
});

test('clinical intake extensions, immutable patient_form, 6-step dossier, longitudinal linking, zero-PII AI and email links', async () => {
  // 1. Config exposes 5 simplified patient intents while accepting all 8 legacy PL67 intents.
  const cfg = await (await send('config?lang=fr')).json();
  assert.deepEqual(
    cfg.definition.intent.values.map((v) => v.value),
    ['symptoms', 'renewal', 'chronic-followup', 'prevention', 'other'],
  );
  assert.equal(cfg.definition.intent.allValues.length, 8);

  // Stale detail text is cleared when its conditional toggle is 'no'.
  const richForm = {
    attempt: randomBytes(32).toString('hex'),
    locale: 'fr',
    intent: 'adverse-effect', // legacy PL67 intent remains accepted
    storageConsent: true,
    identity: {
      firstName: 'Camille',
      lastName: 'Clinique',
      phone: '5145550199',
      email: 'camille@example.invalid',
      ramq: 'CLIC85561500',
      sex: 'female',
      dateOfBirth: '1985-06-15',
      heightCm: 165.5,
      weightKg: 71.2,
    },
    answers: {
      reason: 'Renouvellement et suivi TA pour Camille Clinique (CLIC85561500)',
      smoking: 'yes',
      smokingAmount: '5 par jour',
      alcohol: 'no',
      alcoholPerWeek: 'ne doit pas survivre',
      otherPharmacy: 'yes',
      otherPharmacyDetails: 'Pharmacie Coin',
      medsChanged: 'yes',
      medsChangedDetails: 'Nouvel antihypertenseur',
      otcNatural: 'no',
      otcNaturalDetails: 'stale detail',
    },
  };
  const created1 = await send('requests', richForm, owner);
  assert.equal(created1.status, 201);
  const req1 = await created1.json();

  // Claim case 1 (staff from prior test is already verified and accepted terms).
  assert.equal((await send('pharmacy-claim', { ref: req1.ref, confirm: true }, staff)).status, 200);

  // 2. patient_form cannot be reopened once submitted.
  const reopenAttempt = await send('pharmacy-case-meta', { id: req1.caseId, step: 'patient_form', done: false }, staff);
  assert.equal(reopenAttempt.status, 409);
  assert.equal((await reopenAttempt.json()).code, 'patient-form-immutable');

  // 3. pharmacy-case-clinical computes live BMI/ClCr/CKD-EPI/FRS and updates the 6-step workflow.
  const techSave = await send('pharmacy-case-clinical', {
    id: req1.caseId,
    techBiometrics: { weightKg: 68.0, heightCm: 165.5 },
    vitals: [{ kind: 'blood-pressure', sbp: 136, dbp: 84, pulse: 72, measuredOn: '2026-12-01' }],
    labs: [{ analyte: 'Créatinine', value: 78, unit: 'µmol/L', collectedOn: '2026-11-30' }],
    confirmTech: true,
    techInitials: 'TP',
  }, staff);
  assert.equal(techSave.status, 200);
  const techBody = await techSave.json();
  assert.equal(techBody.workflowSteps.patient_form, true);
  assert.equal(techBody.workflowSteps.tech_confirmed, true);
  assert.equal(techBody.metrics.bmi.value, 24.8);
  assert.ok(techBody.metrics.clcr.value > 0);
  assert.ok(techBody.metrics.egfrCkdEpi.value > 0);

  // Before intervention.patientSummary exists, owner saved() must NOT claim hasInterventionSummary: true.
  const savedBeforeSummary = await (await send('saved', {}, owner)).json();
  const entryBefore = savedBeforeSummary.requests.find((r) => r.caseId === req1.caseId);
  assert.equal(entryBefore.hasInterventionSummary, false);

  // Add pharmacist eval, intervention (split internal vs patient summary), documentation & noFollowUpRequired.
  // Verify checking HTA traitée only (calcOnly) NEVER completes Validation pharmacien prematurely.
  const htaCalcRes = await send('pharmacy-case-clinical', {
    id: req1.caseId,
    evaluation: { treatedHta: true, frsModelAcknowledged: true },
    calcOnly: true,
  }, staff);
  assert.equal(htaCalcRes.status, 200);
  const htaCalcBody = await htaCalcRes.json();
  assert.equal(htaCalcBody.workflowSteps.pharmacist_eval, false);

  const clinSave = await send('pharmacy-case-clinical', {
    id: req1.caseId,
    evaluation: { assessment: 'Évaluation interne privée pour Camille Clinique', smoker: true, treatedHta: true, pharmInitials: 'PH' },
    pl67: { activityCategory: 'chronic-followup', serviceDate: '2026-12-01', confirmed: true },
    intervention: {
      actType: 'adaptation',
      summary: 'Note interne confidentielle: ajustement dose pour CLIC85561500.',
      patientSummary: 'Poursuivre le nouveau comprimé chaque matin et reprendre la tension dans 2 semaines.',
    },
    documentation: { finalNote: 'Documenté au dossier local.' },
    noFollowUpRequired: true,
  }, staff);
  assert.equal(clinSave.status, 200);
  const clinBody = await clinSave.json();
  assert.equal(clinBody.workflowSteps.pharmacist_eval, true);
  assert.equal(clinBody.workflowSteps.intervention, true);
  // The retired 7th `documentation` flag is folded into `intervention`; never exposed as a step.
  assert.equal(clinBody.workflowSteps.documentation, undefined);
  assert.deepEqual(Object.keys(clinBody.workflowSteps).sort(), SORTED_WORKFLOW_STEP_KEYS);
  assert.equal(clinBody.workflowSteps.follow_up, true);

  // 4. Owner followup & saved now expose sanitized patient summary, 6-step progress, caseCode, and stripped conditional fields.
  const fuView = await (await send('followup', { caseId: req1.caseId }, owner)).json();
  assert.match(fuView.caseCode, /^PS-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(fuView.workflowSteps.intervention, true);
  assert.equal(fuView.interventionSummary.text, 'Poursuivre le nouveau comprimé chaque matin et reprendre la tension dans 2 semaines.');
  assert.equal(fuView.hasEmail, true);
  assert.equal(fuView.form.answers.alcoholPerWeek, undefined);
  assert.equal(fuView.form.answers.otcNaturalDetails, undefined);
  assert.equal(fuView.form.answers.otherPharmacyDetails, 'Pharmacie Coin');
  assert.equal(JSON.stringify(fuView.interventionSummary).includes('ajustement dose'), false);
  assert.equal(JSON.stringify(fuView).includes('Évaluation interne privée'), false);

  const savedAfterSummary = await (await send('saved', {}, owner)).json();
  const entryAfter = savedAfterSummary.requests.find((r) => r.caseId === req1.caseId);
  assert.equal(entryAfter.hasInterventionSummary, true);

  // 5. Email receipt & summary simulation + refusal without email.
  const emailReceipt = await send('email-receipt', { caseId: req1.caseId, origin: 'http://127.0.0.1:8795' }, owner);
  assert.equal(emailReceipt.status, 200);
  assert.equal((await emailReceipt.json()).simulated, true);
  const emailSummary = await send('pharmacy-case-email-summary', { id: req1.caseId, origin: 'http://127.0.0.1:8795' }, staff);
  assert.equal(emailSummary.status, 200);
  assert.equal((await emailSummary.json()).simulated, true);

  const noEmailCase = await (await send('requests', patientForm(), owner)).json();
  const noEmailRes = await send('email-receipt', { caseId: noEmailCase.caseId }, owner);
  assert.equal(noEmailRes.status, 409);
  assert.equal((await noEmailRes.json()).code, 'patient-email-missing');

  // 6. Cross-visit longitudinal patientLinkId via shared RAMQ, split & re-link.
  const visit2Form = {
    ...richForm,
    attempt: randomBytes(32).toString('hex'),
    answers: { reason: 'Deuxième visite de suivi' },
  };
  const visit2 = await (await send('requests', visit2Form, owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: visit2.ref, confirm: true }, staff)).status, 200);
  const detail2 = await (await send('pharmacy-case', { id: visit2.caseId }, staff)).json();
  assert.match(detail2.patientLinkId, /^PAT-[A-Z0-9]{8}$/);
  assert.ok(detail2.patientHistory.some((h) => h.id === req1.caseId && h.caseCode === fuView.caseCode));
  assert.equal(detail2.metrics?.bmi?.value, 26);

  const splitRes = await (await send('pharmacy-case-patient-link', { id: visit2.caseId, split: true }, staff)).json();
  assert.equal(splitRes.ok, true);
  assert.notEqual(splitRes.patientLinkId, detail2.patientLinkId);
  const afterSplit = await (await send('pharmacy-case', { id: visit2.caseId }, staff)).json();
  assert.equal(afterSplit.patientHistory.length, 0);

  const relinkRes = await (await send('pharmacy-case-patient-link', { id: visit2.caseId, targetCaseId: req1.caseId }, staff)).json();
  assert.equal(relinkRes.patientLinkId, detail2.patientLinkId);

  // 7. Zero-PII AI queue & case endpoints (and GET-only queue guard).
  assert.equal((await send('pharmacy-ai-queue', {}, staff)).status, 404);
  const aiQueue = await (await send('pharmacy-ai-queue', null, staff)).json();
  assert.equal(aiQueue.ok, true);
  assert.equal(aiQueue.zeroPii, true);
  const aiQueueRaw = JSON.stringify(aiQueue);
  assert.equal(aiQueueRaw.includes('Camille Clinique'), false);
  assert.equal(aiQueueRaw.includes('CLIC85561500'), false);
  assert.equal(aiQueueRaw.includes('camille@example.invalid'), false);
  // visit2 had no PL-67 confirmation yet; if intervention marked done or closed, it shows in missedPl67Candidates; req1 is confirmed so omitted.
  assert.equal(aiQueue.missedPl67Candidates.some((c) => c.caseCode === fuView.caseCode), false);

  const aiCase = await (await send('pharmacy-case-ai', { caseCode: fuView.caseCode }, staff)).json();
  assert.equal(aiCase.ok, true);
  assert.equal(aiCase.zeroPii, true);
  assert.equal(aiCase.dkgJsonLd['@graph'][0]['pharm:dkgUal'], null);
  assert.equal(aiCase.dkgJsonLd['@graph'][0].publishStatus, 'local_only');
  assert.ok(aiCase.linkedCaseCodes.length >= 1);
  const aiCaseRaw = JSON.stringify(aiCase);
  assert.equal(aiCaseRaw.includes('Camille Clinique'), false);
  assert.equal(aiCaseRaw.includes('CLIC85561500'), false);
  assert.equal(aiCaseRaw.includes('camille@example.invalid'), false);

  // 8. RAMQ + Téléphone only Mode assisté creation + zero-PII pharmacy-ai-assist + zero-PII followup-create-by-case.
  const quickAssistedRes = await send('pharmacy-case-create', {
    ramq: 'ABVD 1234 2345',
    phone: '(514) 555-0199',
    intent: 'cou',
    approach: 'assisted',
    urgency: 'urgent',
    reason: 'Pharyngite aiguë (ABVD 1234 2345)',
    answers: { dynamicQa: [{ id: 'q1', question: 'Fièvre ?', answer: 'Oui', isRedFlag: false }] },
  }, staff);
  assert.equal(quickAssistedRes.status, 201);
  const quickAssisted = await quickAssistedRes.json();
  assert.match(quickAssisted.caseCode, /^PS-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  const assistOut = await (await send('pharmacy-ai-assist', {
    id: quickAssisted.id,
    mode: 'tech-guidance',
  }, staff)).json();
  assert.equal(assistOut.ok, true);
  assert.equal(JSON.stringify(assistOut).includes('ABVD 1234 2345'), false);
  assert.equal(JSON.stringify(assistOut).includes('514-555-0199'), false);

  const fuByCase = await (await send('pharmacy-followup-create-by-case', {
    caseCode: quickAssisted.caseCode,
    firstDueOn: '2026-12-10',
    plannedCount: 2,
    intervalDays: 14,
    actType: 'suivi-clinique',
    urgency: 'urgent',
    note: 'Contrôle à 72h',
  }, staff)).json();
  assert.equal(fuByCase.ok, true);
  assert.equal(fuByCase.followUps.length, 2);
  assert.equal(fuByCase.followUps[0].caseId, quickAssisted.id);
  const fuRaw = JSON.stringify(fuByCase);
  assert.equal(fuRaw.includes('ABVD12342345'), false);
  assert.equal(fuRaw.includes('514-555-0199'), false);
});

test('legacy documentation saves fold into the six-step intervention workflow', async () => {
  const created = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: created.ref, confirm: true }, staff)).status, 200);

  // A documentation-only save writes the legacy ciphertext but advances the unified intervention step.
  const docSave = await send('pharmacy-case-clinical', {
    id: created.caseId,
    documentation: { finalNote: 'Note de documentation héritée.' },
  }, staff);
  assert.equal(docSave.status, 200);
  const docBody = await docSave.json();
  assert.deepEqual(Object.keys(docBody.workflowSteps).sort(), SORTED_WORKFLOW_STEP_KEYS);
  assert.equal(docBody.workflowSteps.intervention, true);
  assert.equal('documentation' in docBody.workflowSteps, false);

  // The retired `documentation` step id is accepted as an alias for intervention on the meta endpoint.
  const aliasCase = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: aliasCase.ref, confirm: true }, staff)).status, 200);
  const aliasOn = await send('pharmacy-case-meta', { id: aliasCase.caseId, step: 'documentation', done: true }, staff);
  assert.equal(aliasOn.status, 200);
  const aliasOnBody = await aliasOn.json();
  assert.deepEqual(Object.keys(aliasOnBody.workflowSteps).sort(), SORTED_WORKFLOW_STEP_KEYS);
  assert.equal(aliasOnBody.workflowSteps.intervention, true);
  assert.equal('documentation' in aliasOnBody.workflowSteps, false);

  const aliasOff = await send('pharmacy-case-meta', { id: aliasCase.caseId, step: 'documentation', done: false }, staff);
  assert.equal(aliasOff.status, 200);
  assert.equal((await aliasOff.json()).workflowSteps.intervention, false);
});

test('follow-up creation and updates live-sync workflowSteps.follow_up into the patient lookup', async () => {
  const created = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: created.ref, confirm: true }, staff)).status, 200);

  const before = await (await send('followup', { caseId: created.caseId }, owner)).json();
  assert.equal(before.workflowSteps.follow_up, false);

  const createdFollowUp = await send('pharmacy-followup-create', {
    firstName: 'Fictional',
    lastName: 'Suivi direct',
    phone: '5145550166',
    firstDueOn: '2026-12-20',
    plannedCount: 1,
    intervalDays: 14,
    actType: 'suivi-clinique',
    caseId: created.caseId,
  }, staff);
  assert.equal(createdFollowUp.status, 201);
  const followUp = (await createdFollowUp.json()).followUps[0];

  const afterCreate = await (await send('followup', { caseId: created.caseId }, owner)).json();
  assert.equal(afterCreate.workflowSteps.follow_up, true);
  assert.equal(afterCreate.followUps.length, 1);
  assert.equal(afterCreate.followUps[0].id, followUp.id);

  const cancelled = await send('pharmacy-followup-update', { id: followUp.id, status: 'cancelled' }, staff);
  assert.equal(cancelled.status, 200);
  const afterCancel = await (await send('followup', { caseId: created.caseId }, owner)).json();
  assert.equal(afterCancel.workflowSteps.follow_up, false);
  assert.equal(afterCancel.followUps.length, 0);
});

test('pharmacy-ai-assist ingests bounded multimodal data without persisting images', async () => {
  const form = patientForm();
  form.identity.email = 'ingest@example.invalid';
  const created = await (await send('requests', form, owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: created.ref, confirm: true }, staff)).status, 200);

  const assist = await send('pharmacy-ai-assist', {
    id: created.caseId,
    mode: 'ingest-data',
    role: 'tech',
    text: 'TA 128/82 pouls 74 poids 80 kg taille 170 cm créatinine 78 µmol/L',
    // More than the four-image cap: only the bounded valid images may reach the AI call.
    images: Array.from({ length: 6 }, () => SAMPLE_PNG_DATA_URL),
    imagesDeidentifiedConfirmed: true,
  }, staff);
  assert.equal(assist.status, 200);
  const body = await assist.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, 'protocol-local');
  // The Worker re-sanitizes images and requires ALLOW_MANAGED_VISION === 'true'; without it they are stripped.
  assert.equal(body.visionBlocked, true);
  assert.equal(body.visionBlockedReason, 'vision-disabled');
  assert.equal(body.extractedBiometrics.weightKg, 80);
  assert.equal(body.extractedBiometrics.heightCm, 170);
  assert.ok(body.extractedVitals.some((v) => v.kind === 'blood-pressure' && v.sbp === 128 && v.dbp === 82));
  assert.equal(JSON.stringify(body).includes('data:image'), false);

  // The shared allowlist keeps only four bounded png/jpeg/webp data URLs.
  assert.equal(sanitizeImages(Array.from({ length: 8 }, () => SAMPLE_PNG_DATA_URL)).length, 4);
  assert.deepEqual(sanitizeImages(['not-an-image', SAMPLE_PNG_DATA_URL, 'data:text/plain;base64,AAAA']), [SAMPLE_PNG_DATA_URL]);

  // Screenshots are transient AI input: neither notes nor the stored clinical payload keep them.
  const [detail, row] = await Promise.all([
    send('pharmacy-case', { id: created.caseId }, staff).then((response) => response.json()),
    runner.db.prepare('SELECT notes_json, clinical_ciphertext FROM consultation_handoffs WHERE creation_hash = ?')
      .bind(created.caseId).first(),
  ]);
  assert.equal(detail.notes.length, 0);
  assert.equal(JSON.stringify(detail.clinical).includes('data:image'), false);
  assert.equal(JSON.stringify(detail.notes).includes('data:image'), false);
  assert.equal(String(row.notes_json ?? '').includes('data:image'), false);
  assert.equal(String(row.clinical_ciphertext ?? '').includes('data:image'), false);
});

test('AI Functions enforce Law 25 vision opt-in, reject legacy BYOK headers, and require crop attestation', async () => {
  const makeRequest = (path, headers = {}) => new Request(`https://pharmasoins.ca/api/ai/${path}`, {
    method: 'POST',
    headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ mode: 'ingest-data', text: 'TA 128/82', images: [SAMPLE_PNG_DATA_URL] }),
  });
  const legacyByok = { 'x-ps-ai-provider': 'openai', 'x-ps-ai-key': 'sk-test-byok-key-12345' };

  const analyzeDisabled = await analyzeOnRequest({ request: makeRequest('analyze'), env: {} });
  assert.equal(analyzeDisabled.status, 403);
  assert.equal((await analyzeDisabled.json()).code, 'vision-disabled');
  const analyzeLegacy = await analyzeOnRequest({ request: makeRequest('analyze', legacyByok), env: {} });
  assert.equal(analyzeLegacy.status, 400);
  assert.equal((await analyzeLegacy.json()).code, 'byok-removed');
  const analyzeNoCrop = await analyzeOnRequest({ request: makeRequest('analyze'), env: { ALLOW_MANAGED_VISION: 'true' } });
  assert.equal(analyzeNoCrop.status, 400);
  assert.equal((await analyzeNoCrop.json()).code, 'vision-crop-confirmation-required');

  const assistDisabled = await assistOnRequest({ request: makeRequest('assist'), env: {} });
  assert.equal(assistDisabled.status, 403);
  assert.equal((await assistDisabled.json()).code, 'vision-disabled');
  const assistLegacy = await assistOnRequest({ request: makeRequest('assist', legacyByok), env: {} });
  assert.equal(assistLegacy.status, 400);
  assert.equal((await assistLegacy.json()).code, 'byok-removed');
  const assistNoCrop = await assistOnRequest({ request: makeRequest('assist'), env: { ALLOW_MANAGED_VISION: 'true' } });
  assert.equal(assistNoCrop.status, 400);
  assert.equal((await assistNoCrop.json()).code, 'vision-crop-confirmation-required');
});

test("nouveau-dossier intake submits and its preview exposes the localized motif without identity", async () => {
  for (const [locale, motif] of [['fr', 'Nouveau dossier patient'], ['en', 'New patient file']]) {
    const form = { ...patientForm(), locale, intent: 'other', answers: { category: 'nouveau-dossier' } };
    const created = await send('requests', form, owner);
    assert.equal(created.status, 201, locale);
    const { ref } = await created.json();
    const preview = await (await send('preview', { ref })).json();
    assert.equal(preview.preview.locale, locale);
    assert.equal(preview.preview.category, 'nouveau-dossier');
    assert.equal(preview.preview.motif, motif);
    assert.equal(preview.preview.answers.reason, motif);
    assert.equal(preview.preview.intent, 'other');
    const wire = JSON.stringify(preview.preview);
    assert.equal(wire.includes('Secret Name'), false);
    assert.equal(wire.includes('ABCD95031500'), false);
    assert.equal(wire.includes('5145550199'), false);
  }
});

test('completed remise cases render all six steps with print, copy and email controls', async () => {
  // The controls exist in the real page markup, not just in the script's synthetic DOM.
  const remiseHtml = await fs.readFile(new URL('../site/remise.html', import.meta.url), 'utf8');
  for (const id of ['print-patient-summary', 'copy-patient-summary', 'email-receipt-box']) {
    assert.match(remiseHtml, new RegExp(`id="${id}"`), id);
  }

  const caseId = 'b'.repeat(64);
  const workflowSteps = Object.fromEntries(WORKFLOW_STEP_KEYS.map((key) => [key, true]));
  const completed = {
    ok: true,
    caseId,
    caseCode: 'PS-ABCD-1234',
    status: { state: 'done', updatedAt: Date.now() },
    form: { locale: 'fr', identity: { email: 'patient@example.invalid' }, answers: { reason: 'Motif synthétique' } },
    pharmacy: null,
    history: [],
    workflowSteps,
    followUps: [],
    interventionSummary: { text: 'Résumé patient synthétique.', actType: 'adaptation', recordedAt: Date.now() },
    hasEmail: true,
    appointmentAt: null,
    waitPosition: null,
    addenda: [],
    availableUntil: Date.now() + 60_000,
    qrExpiresAt: Date.now() + 60_000,
    revoked: false,
    expired: false,
  };

  const page = await runPageScript('remise.js', { hash: '#case=' + caseId, followupData: completed });
  const steps = page.elements.get('patient-progress-list').children;
  assert.equal(steps.length, 6);
  assert.deepEqual(steps.map((step) => step.dataset.state), ['done', 'done', 'done', 'done', 'done', 'done']);
  assert.equal(steps[0].children[2].textContent, 'Terminé');
  assert.equal(page.elements.get('print-patient-summary').textContent, 'Imprimer / PDF');
  assert.equal(page.elements.get('copy-patient-summary').textContent, 'Copier le résumé');
  assert.equal(page.elements.get('email-receipt-box').hidden, false);
  assert.equal(page.elements.get('email-receipt-input').value, 'patient@example.invalid');
  assert.equal(page.elements.get('intervention-summary-block').hidden, false);
  assert.equal(page.elements.get('completed-access-note').hidden, false);

  const noEmail = await runPageScript('remise.js', { hash: '#case=' + caseId, followupData: { ...completed, hasEmail: false, form: { locale: 'fr', identity: {}, answers: { reason: 'Motif synthétique' } } } });
  assert.equal(noEmail.elements.get('email-receipt-box').hidden, false);
  assert.equal(noEmail.elements.get('email-receipt-input').value, '');

  // A pending follow-up leaves the fifth step current; legacy documentation marks intervention done.
  const pending = await runPageScript('remise.js', {
    hash: '#case=' + caseId,
    followupData: {
      ...completed,
      status: { state: 'received', updatedAt: Date.now() },
      workflowSteps: { patient_form: true, documentation: true },
      interventionSummary: null,
    },
  });
  const pendingSteps = pending.elements.get('patient-progress-list').children;
  assert.equal(pendingSteps[1].dataset.state, 'current');
  assert.equal(pendingSteps[1].children[2].textContent, 'En cours');
  assert.equal(pendingSteps[3].dataset.state, 'done');
  assert.equal(pendingSteps[4].dataset.state, 'pending');
  assert.equal(pendingSteps[4].children[2].textContent, 'À venir');
  assert.equal(pendingSteps[5].dataset.state, 'pending');
});

test('Google Places autocomplete falls back to searchText for street addresses and verifyPharmacyWithPlaces matches operational QC pharmacies by phone', async () => {
  const fakeEnv = { GOOGLE_PLACES_API_KEY: 'test-key-with-at-least-20-chars', PLACES_STUB: '' };
  const samplePlace = {
    id: 'ChIJRealPharmacy1',
    displayName: { text: 'Pharmaprix Centre' },
    formattedAddress: '390 Rue Sainte-Catherine Ouest, Montréal, QC H3B 1A1, Canada',
    nationalPhoneNumber: '(514) 555-0177',
    primaryType: 'pharmacy',
    types: ['pharmacy', 'health', 'point_of_interest', 'establishment'],
    businessStatus: 'OPERATIONAL',
    googleMapsUri: 'https://maps.google.com/?cid=123',
    addressComponents: [
      { longText: '390', types: ['street_number'] },
      { longText: 'Rue Sainte-Catherine Ouest', types: ['route'] },
      { longText: 'Montréal', types: ['locality'] },
      { shortText: 'QC', types: ['administrative_area_level_1'] },
      { longText: 'H3B 1A1', types: ['postal_code'] },
    ],
  };
  const calls = [];
  const fetchMock = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith(':autocomplete')) return Response.json({ suggestions: [] });
    if (url.endsWith(':searchText')) return Response.json({ places: [samplePlace] });
    if (url.includes('/places/ChIJRealPharmacy1')) return Response.json(samplePlace);
    return new Response('not found', { status: 404 });
  };

  // Autocomplete returning [] for a street address falls back to searchText(includedType:'pharmacy').
  const searchRes = await placesSearch(fakeEnv, { query: '390 Rue Sainte-Catherine Montreal' }, fetchMock);
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.suggestions[0].placeId, 'ChIJRealPharmacy1');
  assert.match(searchJson.suggestions[0].text, /Pharmaprix Centre/);

  // Place detail returns both structured address and place phone/name metadata.
  const detailRes = await placesDetail(fakeEnv, { placeId: 'ChIJRealPharmacy1' }, fetchMock);
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  assert.equal(detailJson.address.postalCode, 'H3B 1A1');
  assert.equal(detailJson.place.phone, '5145550177');
  assert.equal(detailJson.place.isPharmacy, true);

  // Matching QC operational pharmacy + matching phone verifies deterministically (zero AI).
  const okMatch = await verifyPharmacyWithPlaces(fakeEnv, {
    name: 'Pharmaprix Centre', street: '390 Rue Sainte-Catherine Ouest', city: 'Montréal',
    province: 'QC', postalCode: 'H3B 1A1', phone: '514-555-0177', placeId: 'ChIJRealPharmacy1',
  }, fetchMock);
  assert.equal(okMatch.outcome, 'match');
  assert.equal(okMatch.rule, 'google-places-pharmacy-v1');

  // Wrong phone refuses match -> manual review.
  const wrongPhone = await verifyPharmacyWithPlaces(fakeEnv, {
    name: 'Pharmaprix Centre', street: '390 Rue Sainte-Catherine Ouest', city: 'Montréal',
    province: 'QC', postalCode: 'H3B 1A1', phone: '514-555-9999', placeId: 'ChIJRealPharmacy1',
  }, fetchMock);
  assert.equal(wrongPhone.outcome, 'manual-review');
  assert.equal(wrongPhone.reason, 'google-places-no-phone-match');

  // Non-pharmacy place or permanently closed place refuses match.
  const nonPharmacyFetch = async () => Response.json({ places: [{ ...samplePlace, primaryType: 'restaurant', types: ['restaurant'] }] });
  const badType = await verifyPharmacyWithPlaces(fakeEnv, {
    name: 'Cafe', street: '390 Rue Sainte-Catherine Ouest', city: 'Montréal',
    province: 'QC', postalCode: 'H3B 1A1', phone: '514-555-0177',
  }, nonPharmacyFetch);
  assert.equal(badType.outcome, 'manual-review');

  const closedFetch = async () => Response.json({ places: [{ ...samplePlace, businessStatus: 'CLOSED_PERMANENTLY' }] });
  const closedRes = await verifyPharmacyWithPlaces(fakeEnv, {
    name: 'Pharmaprix Centre', street: '390 Rue Sainte-Catherine Ouest', city: 'Montréal',
    province: 'QC', postalCode: 'H3B 1A1', phone: '514-555-0177',
  }, closedFetch);
  assert.equal(closedRes.outcome, 'manual-review');
});

test('password reset sends from contact@pharmasoins.ca, enforces single-use reset, and hides 514-111-1111 test hint', async () => {
  // 1. UI copy no longer leaks 514-111-1111 hint or "Inscrivez de nouveau votre pharmacie".
  const [connHtml, langJs] = await Promise.all([
    fs.readFile(new URL('../site/connexion.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/site-lang.js', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(connHtml, /514-111-1111|Inscrivez de nouveau votre pharmacie/);
  assert.doesNotMatch(langJs, /514-111-1111|Register your pharmacy again/);
  assert.match(connHtml, /contact@pharmasoins\.ca/);
  assert.match(connHtml, /id="forgot-password-toggle"/);

  // 2. Resend payload uses Pharmasoins <contact@pharmasoins.ca> by default.
  const sentEmails = [];
  const emailRes = await sendPasswordResetEmail(
    { RESEND_API_KEY: 're_test_key_123456' },
    { to: 'shared-address@example.invalid', url: 'https://pharmasoins.ca/connexion#reset=' + 'a'.repeat(64), pharmacyName: 'Pharmacie Fictive Voix', locale: 'fr' },
    async (url, init) => {
      sentEmails.push({ url, body: JSON.parse(init.body) });
      return Response.json({ id: 'email_1' });
    },
  );
  assert.equal(emailRes.ok, true);
  assert.equal(sentEmails[0].body.from, 'Pharmasoins <contact@pharmasoins.ca>');
  assert.deepEqual(sentEmails[0].body.to, ['shared-address@example.invalid']);

  // 3. Unknown identifier still answers 200 without minting any token (anti-enumeration).
  const unknownRes = await send('pharmacy-password-reset-request', { identifier: 'nobody@example.invalid', origin });
  assert.equal(unknownRes.status, 200);
  const resetCount = await runner.db.prepare('SELECT count(*) AS n FROM consultation_password_resets').first();
  assert.equal(resetCount.n, 0);

  // 4. Known verified pharmacy account receives reset link from contact@pharmasoins.ca and resets password once.
  await clearChallenge('5145550109');
  const smsSignup = await signup({
    phone: '5145550109',
    email: 'reset-sms@example.invalid',
    branch: { name: 'Pharmacie Fictive SMS', street: '375 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A4' },
  });
  assert.equal((await verify(smsSignup.challenge)).status, 200);

  const deliveries = [];
  const reqRes = await requestPasswordReset(
    { RESEND_API_KEY: 're_test_key_123456' },
    runner.db,
    { identifier: 'reset-sms@example.invalid', origin, locale: 'fr' },
    Date.now(),
    async (_url, init) => {
      deliveries.push(JSON.parse(init.body));
      return Response.json({ id: 'email_2' });
    },
  );
  assert.equal(reqRes.status, 200);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].from, 'Pharmasoins <contact@pharmasoins.ca>');
  assert.deepEqual(deliveries[0].to, ['reset-sms@example.invalid']);
  const match = /#reset=([a-f0-9]{64})/.exec(deliveries[0].text);
  assert.ok(match, 'reset link token embedded in email');
  const token = match[1];

  // Confirm reset sets the new password and invalidates prior sessions.
  const confirmRes = await send('pharmacy-password-reset-confirm', { token, password: 'Fictional-Secret-Phrase-2026!' });
  assert.equal(confirmRes.status, 200);

  // Old password is refused, new password succeeds, and replaying the reset token fails closed.
  const oldSignin = await send('pharmacy-signin', { phone: '5145550109', password: 'Fictional-Pass-2026!' });
  assert.equal(oldSignin.status, 401);
  const newSignin = await send('pharmacy-signin', { phone: 'reset-sms@example.invalid', password: 'Fictional-Secret-Phrase-2026!' });
  assert.equal(newSignin.status, 200);
  const replay = await confirmPasswordReset({}, runner.db, { token, password: 'Another-Secret-Phrase-2026!' }, Date.now());
  assert.equal(replay.status, 403);
  assert.equal((await replay.json()).code, 'reset-invalid');
});

test('unclaimed preview returns non-PII clinical apercu, pharmacy-profile updates editable fields, and RAMQ-only follow-ups work', async () => {
  // 1. Create a fresh patient consultation and inspect public read-only preview.
  const form = patientForm();
  form.answers.reason = 'Toux sèche depuis 3 jours';
  const created = await (await send('requests', form, owner)).json();
  assert.equal(created.ok, true);

  const previewRes = await send('preview', { ref: created.ref });
  assert.equal(previewRes.status, 200);
  const previewBody = await previewRes.json();
  assert.equal(previewBody.ok, true);
  assert.equal(previewBody.preview.intent, 'prevention');
  assert.equal(previewBody.preview.answers.intensity, 7);
  assert.equal(previewBody.preview.identity, undefined);
  const rawPreview = JSON.stringify(previewBody.preview);
  assert.equal(rawPreview.includes('5145550199'), false);
  assert.equal(rawPreview.includes('ABCD95031500'), false);
  assert.equal(rawPreview.includes('identity'), false);

  // Claiming locks preview out with 409 already-claimed.
  const claimRes = await send('pharmacy-claim', { ref: created.ref, confirm: true }, staff);
  assert.equal(claimRes.status, 200);
  const claimedPreview = await send('preview', { ref: created.ref });
  assert.equal(claimedPreview.status, 409);
  assert.equal((await claimedPreview.json()).code, 'already-claimed');

  // Revoked request refuses preview with 410.
  const revokedReq = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('revoke', { ref: revokedReq.ref }, owner)).status, 200);
  const revokedPreview = await send('preview', { ref: revokedReq.ref });
  assert.equal(revokedPreview.status, 410);

  // 2. pharmacy-self & pharmacy-profile read/update all editable fields and reflect in receivedPharmacy.
  const getProfileRes = await send('pharmacy-profile', null, staff);
  assert.equal(getProfileRes.status, 200);
  const currentProf = (await getProfileRes.json()).pharmacy;
  assert.ok(currentProf.name);
  assert.ok(currentProf.postalCode);

  const badPostalRes = await send('pharmacy-profile', { ...currentProf, postalCode: 'INVALID' }, staff);
  assert.equal(badPostalRes.status, 400);

  const dupEmailRes = await send('pharmacy-profile', { ...currentProf, email: 'reset-sms@example.invalid' }, staff);
  assert.equal(dupEmailRes.status, 409);

  const updatedRes = await send('pharmacy-profile', {
    ...currentProf,
    name: 'Pharmacie Éditée Sud',
    street: '450 Rue Éditée',
    city: 'Québec',
    postalCode: 'g1r 2b3',
    fax: '4185550199',
    applicantName: 'Dre Sophie Éditée',
  }, staff);
  assert.equal(updatedRes.status, 200);
  const updatedBody = await updatedRes.json();
  assert.equal(updatedBody.pharmacy.name, 'Pharmacie Éditée Sud');
  assert.equal(updatedBody.pharmacy.postalCode, 'G1R 2B3');
  assert.equal(updatedBody.pharmacy.fax, '4185550199');
  assert.equal(updatedBody.pharmacy.applicantName, 'Dre Sophie Éditée');

  const selfRes = await (await send('pharmacy-self', null, staff)).json();
  assert.equal(selfRes.pharmacy.name, 'Pharmacie Éditée Sud');

  const ownerCheck = await (await send('followup', { caseId: created.caseId }, owner)).json();
  assert.equal(ownerCheck.pharmacy.name, 'Pharmacie Éditée Sud');
  assert.match(ownerCheck.pharmacy.address, /450 Rue Éditée, Québec, QC G1R 2B3/);

  // 3. RAMQ-only follow-up creation succeeds without firstName/lastName/phone, and legacy name+phone still works.
  const ramqOnly = await send('pharmacy-followup-create', {
    ramq: 'TEST80010101',
    firstName: '',
    lastName: '',
    phone: '',
    rxNumber: 'RX-700',
    urgency: 'urgent',
    actType: 'suivi-clinique',
    firstDueOn: '2026-12-10',
    plannedCount: 1,
  }, staff);
  assert.equal(ramqOnly.status, 201);
  const ramqJson = await ramqOnly.json();
  assert.equal(ramqJson.followUps[0].patientRamq, 'TEST80010101');
  assert.equal(ramqJson.followUps[0].rxRef, null);

  const missingBoth = await send('pharmacy-followup-create', {
    ramq: 'AB',
    firstName: '',
    lastName: '',
    phone: '',
    firstDueOn: '2026-12-10',
    plannedCount: 1,
  }, staff);
  assert.equal(missingBoth.status, 400);

  // 4. Rx-only follow-up creation succeeds without RAMQ or name+phone, persists rxRef, and can be updated with RAMQ later.
  const rxOnly = await send('pharmacy-followup-create', {
    ramq: '',
    firstName: '',
    lastName: '',
    phone: '',
    rxNumber: 'RX-ONLY-701',
    rxRef: 'REF-701',
    urgency: 'non-urgent',
    actType: 'suivi-clinique',
    firstDueOn: '2026-12-12',
    plannedCount: 1,
  }, staff);
  assert.equal(rxOnly.status, 201);
  const rxOnlyJson = await rxOnly.json();
  assert.equal(rxOnlyJson.followUps[0].rxNumber, 'RX-ONLY-701');
  assert.equal(rxOnlyJson.followUps[0].rxRef, 'REF-701');
  assert.equal(rxOnlyJson.followUps[0].patientRamq, null);

  const rxOnlyId = rxOnlyJson.followUps[0].id;
  const rxUpdate = await send('pharmacy-followup-update', {
    id: rxOnlyId,
    ramq: 'TEST80010101',
    rxRef: 'REF-701B',
    urgency: 'urgent',
    note: 'RAMQ ajoutée',
  }, staff);
  assert.equal(rxUpdate.status, 200);

  const fuListRes = await send('pharmacy-followups', null, staff);
  assert.equal(fuListRes.status, 200);
  const fuListJson = await fuListRes.json();
  const updatedRxOnly = fuListJson.followUps.find((f) => f.id === rxOnlyId);
  assert.equal(updatedRxOnly?.patientRamq, 'TEST80010101');
  assert.equal(updatedRxOnly?.rxRef, 'REF-701B');
  assert.equal(updatedRxOnly?.urgency, 'urgent');
  assert.equal(updatedRxOnly?.note, 'RAMQ ajoutée');

  // 3b. Follow-up outcome + interventionNote persistence, reopen completedAt reset, and fromFollowUpId promotion.
  const actFuCreate = await send('pharmacy-followup-create', {
    ramq: 'BRUN82020202',
    firstName: 'Marc',
    lastName: 'Brun',
    phone: '514-555-0244',
    rxNumber: 'RX-ACT-702',
    rxRef: 'REF-ACT-702',
    urgency: 'urgent',
    actType: 'suivi-clinique',
    note: 'Vérifier TA après ajustement',
    firstDueOn: '2026-12-14',
    plannedCount: 1,
  }, staff);
  assert.equal(actFuCreate.status, 201);
  const actFuId = (await actFuCreate.json()).followUps[0].id;

  const completeWithOutcome = await send('pharmacy-followup-update', {
    id: actFuId,
    outcome: 'intervention',
    interventionNote: 'S — TA 142/88\nA — Amélioration partielle\nP — Poursuivre dose actuelle',
    status: 'completed',
  }, staff);
  assert.equal(completeWithOutcome.status, 200);
  const completedList = (await (await send('pharmacy-followups', null, staff)).json()).followUps;
  const completedBody = completedList.find((f) => f.id === actFuId);
  assert.equal(completedBody?.outcome, 'intervention');
  assert.equal(completedBody?.interventionNote, 'S — TA 142/88\nA — Amélioration partielle\nP — Poursuivre dose actuelle');
  assert.equal(completedBody?.status, 'completed');
  assert.ok(Number.isSafeInteger(completedBody?.completedAt) && completedBody.completedAt > 0);

  const reopenedWorkerFu = await send('pharmacy-followup-update', { id: actFuId, status: 'pending' }, staff);
  assert.equal(reopenedWorkerFu.status, 200);
  const reopenedList = (await (await send('pharmacy-followups', null, staff)).json()).followUps;
  assert.equal(reopenedList.find((f) => f.id === actFuId)?.completedAt, null);

  const promoFuCreate = await send('pharmacy-followup-create', {
    ramq: '',
    firstName: '',
    lastName: '',
    phone: '',
    rxNumber: 'RX-ACT-703',
    rxRef: 'REF-ACT-703',
    urgency: 'semi-urgent',
    actType: 'Ajustement',
    note: 'À réévaluer en consultation',
    firstDueOn: '2026-12-15',
    plannedCount: 1,
  }, staff);
  assert.equal(promoFuCreate.status, 201);
  const promoFuId = (await promoFuCreate.json()).followUps[0].id;

  const promoRes = await send('pharmacy-case-create', {
    fromFollowUpId: promoFuId,
    locale: 'vi',
    reason: 'Suivi Ajustement — RX-ACT-703',
  }, staff);
  assert.equal(promoRes.status, 201);
  const promoJson = await promoRes.json();
  assert.ok(promoJson.id);

  const promoCaseRes = await send('pharmacy-case', { id: promoJson.id }, staff);
  assert.equal(promoCaseRes.status, 200);
  const promoCaseJson = await promoCaseRes.json();
  assert.equal(promoCaseJson.id, promoJson.id);
  assert.equal(promoCaseJson.form.locale, 'vi');

  const afterPromoList = await (await send('pharmacy-followups', null, staff)).json();
  const linkedWorkerFu = afterPromoList.followUps.find((f) => f.id === promoFuId);
  assert.equal(linkedWorkerFu?.caseId, promoJson.id);
  const dbFuRow = await runner.db.prepare('SELECT case_id FROM consultation_followups WHERE id = ?').bind(promoFuId).first();
  assert.equal(dbFuRow?.case_id, promoJson.id);
});

test('Worker vaccination endpoints persist encrypted records, enforce concurrency, Shingrix 2nd dose, waitlist, and backup/restore', async () => {
  const statusRes = await (await send('pharmacy-vaccination-backup-status', null, staff)).json();
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.configured, true);

  const manifest1 = await (await send('pharmacy-vaccination-manifest', null, staff)).json();
  const manifest2 = await (await send('pharmacy-vaccination-manifest', null, staff)).json();
  assert.equal(manifest1.updatedAt, manifest2.updatedAt);

  const boot1 = await (await send('pharmacy-vaccination-bootstrap', null, staff)).json();
  assert.equal(boot1.ok, true);
  assert.deepEqual(boot1.appointments, []);

  // Save pharmacist settings + active vaccine lot, and reject stale baseUpdatedAt with 409.
  const saveSettings = await send('pharmacy-vaccination-settings', {
    settings: {
      pharmacistName: 'Dre Claire Vaccin',
      licenseNumber: '98765',
      vaccineLots: [{ id: 'lot-fluviral', vaccine: 'grippe', product: 'regulier', lot: 'FLUV-2026', current: true, active: true }],
    },
    baseUpdatedAt: boot1.settingsUpdatedAt,
  }, staff);
  assert.equal(saveSettings.status, 200);
  const settingsJson = await saveSettings.json();
  assert.equal(settingsJson.settings.pharmacistName, 'Dre Claire Vaccin');
  assert.equal(settingsJson.settings.vaccineLots.length, 1);

  const staleSettings = await send('pharmacy-vaccination-settings', {
    settings: { pharmacistName: 'Stale', licenseNumber: '111' },
    baseUpdatedAt: boot1.settingsUpdatedAt,
  }, staff);
  assert.equal(staleSettings.status, 409);

  // Create Shingrix dose 1 appointment & check D1 ciphertext-at-rest (zero plaintext PII).
  const apptId = 'appt-' + randomBytes(6).toString('hex');
  const saveAppt = await send('pharmacy-vaccination-appointment-save', {
    id: apptId,
    baseRevision: 0,
    appointment: {
      id: apptId,
      date: '2026-12-12',
      time: '10:00',
      name: 'Fictional Vacc Patient',
      phone: '514-555-0188',
      ramq: 'VACP60050101',
      birthDate: '1960-05-01',
      vaccines: { grippe: true, zona: true },
      vaccineDetails: { grippeProduct: 'regulier', shingrixDose: '1' },
      status: 'planifie',
      notes: 'Note sensible confid',
    },
  }, staff);
  assert.equal(saveAppt.status, 200);
  const savedAppt = (await saveAppt.json()).appointment;
  assert.equal(savedAppt.revision, 1);

  const d1Row = await runner.db.prepare('SELECT ciphertext FROM consultation_vaccination_appointments WHERE appointment_id = ?').bind(apptId).first();
  assert.ok(d1Row.ciphertext.length > 20);
  assert.equal(d1Row.ciphertext.includes('Fictional Vacc Patient'), false);
  assert.equal(d1Row.ciphertext.includes('VACP60050101'), false);

  // Stale revision update fails with 409 conflict.
  const staleAppt = await send('pharmacy-vaccination-appointment-save', {
    id: apptId,
    baseRevision: 0,
    appointment: { ...savedAppt, status: 'present' },
  }, staff);
  assert.equal(staleAppt.status, 409);

  // Schedule Shingrix 2nd dose.
  const secondDose = await send('pharmacy-vaccination-shingrix-second', {
    id: apptId,
    baseRevision: 1,
  }, staff);
  assert.equal(secondDose.status, 200);
  const secondJson = await secondDose.json();
  assert.equal(secondJson.appointment.vaccineDetails.shingrixDose, '2');

  // Create interest, link/schedule to an appointment, then return to interest.
  const intId = 'int-' + randomBytes(6).toString('hex');
  const saveInt = await send('pharmacy-vaccination-interest-save', {
    id: intId,
    baseRevision: 0,
    interest: {
      id: intId,
      name: 'Liste Attente Patient',
      phone: '514-555-0177',
      ramq: 'LIST75010101',
      birthDate: '1975-01-01',
      vaccines: { covid: true },
      status: 'a_appeler',
    },
  }, staff);
  assert.equal(saveInt.status, 200);

  const scheduledId = 'appt-' + randomBytes(6).toString('hex');
  const scheduleFromInt = await send('pharmacy-vaccination-appointment-save', {
    id: scheduledId,
    baseRevision: 0,
    interestId: intId,
    interestRevision: 1,
    appointment: {
      id: scheduledId,
      date: '2026-12-14',
      time: '11:00',
      name: 'Liste Attente Patient',
      phone: '514-555-0177',
      ramq: 'LIST75010101',
      birthDate: '1975-01-01',
      vaccines: { covid: true },
      status: 'planifie',
    },
  }, staff);
  assert.equal(scheduleFromInt.status, 200);

  const returned = await send('pharmacy-vaccination-return-interest', {
    id: scheduledId,
    baseRevision: 1,
    interestId: intId,
    interestRevision: 2,
    appointment: (await scheduleFromInt.json()).appointment,
  }, staff);
  assert.equal(returned.status, 200);
  assert.equal((await returned.json()).interest.status, 'a_appeler');

  // Bulk pre-immunization review & encrypted backup export/restore.
  const status = await (await send('pharmacy-vaccination-backup-status', null, staff)).json();
  assert.equal(status.ok, true);
  assert.equal(status.configured, true);
  assert.equal(status.legacyImportSupported, false);

  const legacyRejected = await send('pharmacy-vaccination-backup-restore', {
    envelope: {
      backupType: 'reclamacie-vaccination',
      backupVersion: 1,
      pharmacyId: 'default',
      appointments: [],
      interests: [],
    },
    preview: true,
    replace: true,
  }, staff);
  assert.equal(legacyRejected.status, 400);
  assert.equal((await legacyRejected.json()).code, 'backup-invalid');

  const bulk = await send('pharmacy-vaccination-bulk-review', {
    pharmacistName: 'Dre Claire Vaccin',
    licenseNumber: '98765',
  }, staff);
  assert.equal(bulk.status, 200);
  assert.ok((await bulk.json()).appointments >= 2);

  const exported = await (await send('pharmacy-vaccination-backup-export', {}, staff)).json();
  assert.equal(exported.ok, true);
  assert.equal(exported.envelope.format, 'pharmasoins-vaccination-encrypted');

  // Delete one appointment then preview & confirm replace-restore to bring everything back.
  assert.equal((await send('pharmacy-vaccination-appointment-delete', {
    id: secondJson.appointment.id,
    baseRevision: secondJson.appointment.revision + 1,
  }, staff)).status, 200);

  const previewRestore = await send('pharmacy-vaccination-backup-restore', {
    envelope: exported.envelope,
    preview: true,
    replace: true,
  }, staff);
  assert.equal(previewRestore.status, 200);
  assert.ok((await previewRestore.json()).appointments >= 2);

  const confirmRestore = await send('pharmacy-vaccination-backup-restore', {
    envelope: exported.envelope,
    confirm: true,
    replace: true,
  }, staff);
  assert.equal(confirmRestore.status, 200);

  const bootAfter = await (await send('pharmacy-vaccination-bootstrap', null, staff)).json();
  assert.ok(bootAfter.appointments.some((a) => a.id === secondJson.appointment.id));
});

test('the password policy reports short passwords and each missing complexity class', async () => {
  const cases = [
    ['Aa1!b', 'password-too-short'],
    ['lowercase-pass-2026!', 'password-requirements'],
    ['Nodigit-Pass!', 'password-requirements'],
    ['NoSymbolPass2026', 'password-requirements'],
  ];
  for (const [password, code] of cases) {
    const response = await send('pharmacy-start', profile({ password }));
    assert.equal(response.status, 400, password);
    assert.equal((await response.json()).code, code, password);
  }
});

test('pharmacy-signup-email stores the optional coordinates and refuses an already-owned phone', async () => {
  const signupBody = {
    email: 'email-signup@example.invalid',
    password: 'Email-Signup-2026!',
    pharmacyName: 'Pharmacie Courriel',
    termsVersion: '2026-12-04-v1',
    authority: true,
    origin,
    street: '500 Rue Courriel',
    city: 'Montréal',
    postalCode: 'h2x 1a9',
    placeId: 'ChIJEmailSignup01',
    phone: '(514) 555-0144',
    fax: '5145550145',
  };
  const response = await send('pharmacy-signup-email', signupBody);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.pendingConfirmation, true);
  assert.equal(body.email, 'email-signup@example.invalid');
  assert.equal(body.simulated, true);
  assert.match(body.devConfirmUrl, /#confirm=[a-f0-9]{64}$/);

  const saved = await runner.db.prepare(`SELECT phone, pending_phone, address, street, city, province, postal_code, fax, email, verification_status, evidence_json
    FROM consultation_pharmacies WHERE lower(email) = 'email-signup@example.invalid'`).first();
  assert.equal(saved.phone, 'email:email-signup@example.invalid');
  assert.equal(saved.pending_phone, '5145550144');
  assert.equal(saved.street, '500 Rue Courriel');
  assert.equal(saved.city, 'Montréal');
  assert.equal(saved.province, 'QC');
  assert.equal(saved.postal_code, 'H2X 1A9');
  assert.equal(saved.fax, '5145550145');
  assert.equal(saved.address, '500 Rue Courriel, Montréal, QC H2X 1A9');
  assert.equal(saved.verification_status, 'email-pending');
  assert.equal(JSON.parse(saved.evidence_json).placeId, 'ChIJEmailSignup01');

  // A free-form address alone is accepted and persisted when no structured street/city is sent.
  const addressOnly = await send('pharmacy-signup-email', {
    email: 'email-address-only@example.invalid',
    password: 'Address-Only-2026!',
    pharmacyName: 'Pharmacie Adresse',
    authority: true,
    origin,
    address: '123 Rue Adresse Seule, Montréal, QC H2X 1A1',
  });
  assert.equal(addressOnly.status, 200);
  const addressRow = await runner.db.prepare(`SELECT phone, address FROM consultation_pharmacies
    WHERE lower(email) = 'email-address-only@example.invalid'`).first();
  assert.equal(addressRow.address, '123 Rue Adresse Seule, Montréal, QC H2X 1A1');
  assert.equal(addressRow.phone, 'email:email-address-only@example.invalid');

  // An eligible pharmacy already owns 514-555-0100, so a second email signup cannot claim the number.
  const duplicatePhone = await send('pharmacy-signup-email', {
    email: 'email-phone-duplicate@example.invalid',
    password: 'Duplicate-Phone-2026!',
    pharmacyName: 'Pharmacie Duplicata',
    authority: true,
    origin,
    phone: '5145550100',
  });
  assert.equal(duplicatePhone.status, 409);
  assert.equal((await duplicatePhone.json()).code, 'phone-in-use');
});

test('pharmacy-refuse-ref claims the ref idempotently and the patient sees the refusing pharmacy', async () => {
  const created = await send('requests', patientForm(), owner);
  assert.equal(created.status, 201);
  const { ref, caseId } = await created.json();

  const refused = await send('pharmacy-refuse-ref', { ref, confirm: true }, staff);
  assert.equal(refused.status, 200);
  const refusedBody = await refused.json();
  assert.equal(refusedBody.ok, true);
  assert.equal(refusedBody.status, 'refused');
  assert.equal(refusedBody.id, caseId);

  // A retry after a lost response is idempotent and never re-claims another pharmacy's case.
  const retry = await send('pharmacy-refuse-ref', { ref, confirm: true }, staff);
  assert.equal(retry.status, 200);
  const retryBody = await retry.json();
  assert.equal(retryBody.status, 'refused');
  assert.equal(retryBody.id, caseId);

  const patientView = await (await send('followup', { caseId }, owner)).json();
  assert.equal(patientView.status.state, 'refused');
  const self = await (await send('pharmacy-self', null, staff)).json();
  assert.equal(patientView.pharmacy.name, self.pharmacy.name);
  assert.equal(patientView.pharmacy.address, self.pharmacy.address);

  // pharmacy-state 'refused' also clears any appointment previously booked on the case.
  const claimed = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: claimed.ref, confirm: true }, staff)).status, 200);
  assert.equal((await send('pharmacy-appointment', {
    id: claimed.caseId, appointmentAt: Date.now() + 3_600_000,
  }, staff)).status, 200);
  const stateChange = await send('pharmacy-state', { id: claimed.caseId, status: 'refused' }, staff);
  assert.equal(stateChange.status, 200);
  const stored = await runner.db.prepare('SELECT status, appointment_at FROM consultation_handoffs WHERE creation_hash = ?')
    .bind(claimed.caseId).first();
  assert.equal(stored.status, 'refused');
  assert.equal(stored.appointment_at, null);
  const stateView = await (await send('followup', { caseId: claimed.caseId }, owner)).json();
  assert.equal(stateView.status.state, 'refused');
  assert.equal(stateView.appointmentAt, null);
});

test('a COU category preview shows its localized motif and the relay ai-translate route localizes clinical text', async () => {
  const couQuestion = 'Quel est le délai depuis le rapport sexuel non protégé (ou l’échec contraceptif) ?';
  const couForm = {
    attempt: randomBytes(32).toString('hex'),
    locale: 'fr',
    intent: null,
    storageConsent: true,
    identity: {
      firstName: 'Fictional', lastName: 'Secret Name', phone: '5145550199', ramq: 'ABCD95031500',
      sex: 'female', dateOfBirth: '1995-03-15',
    },
    answers: { category: 'cou' },
  };
  const created = await send('requests', couForm, owner);
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const { ref } = await created.json();
  const previewRes = await send('preview', { ref });
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json();
  assert.equal(preview.preview.category, 'cou');
  assert.equal(preview.preview.motif, 'Contraception orale d’urgence');
  assert.equal(preview.preview.intent, null);
  assert.equal(preview.preview.answers.reason, 'Contraception orale d’urgence (COU)');

  const translateRes = await send('/relay/v1/handoff/ai-translate', {
    sourceLocale: 'fr',
    targetLocale: 'en',
    dynamicQa: [{ id: 'cou_delay', question: couQuestion, answer: 'Non' }],
    clinicalTexts: { intolerances: 'Aucune intolérance connue' },
  });
  assert.equal(translateRes.status, 200);
  const translated = await translateRes.json();
  assert.equal(translated.ok, true);
  assert.equal(translated.translated, true);
  assert.equal(translated.source, 'protocol-local');
  assert.equal(translated.targetLocale, 'en');
  assert.equal(translated.dynamicQa[0].question, 'How long ago did the unprotected intercourse (or contraceptive failure) occur?');
  assert.equal(translated.dynamicQa[0].answer, 'No');
  assert.equal(translated.clinicalTexts.intolerances, 'None');

  const badLocale = await send('/relay/v1/handoff/ai-translate', { sourceLocale: 'fr', targetLocale: 'de' });
  assert.equal(badLocale.status, 400);
  assert.equal((await badLocale.json()).code, 'locale-invalid');
});

test('pharmacy-ai-assist forwards a natural follow-up request and returns multi-item follow-ups', async () => {
  const created = await (await send('requests', patientForm(), owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: created.ref, confirm: true }, staff)).status, 200);

  const assist = await send('pharmacy-ai-assist', {
    id: created.caseId,
    mode: 'followup',
    naturalRequest: 'suivi TA aux mois pour 2 reprises et prise de sang dans 8 semaines',
  }, staff);
  assert.equal(assist.status, 200);
  const body = await assist.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, 'protocol-local');
  assert.equal(body.recommended, true);
  assert.equal(body.items.length, 2);

  // The forwarded natural request becomes two distinct follow-up cadences.
  assert.equal(body.items[0].actType, 'suivi-clinique');
  assert.equal(body.items[0].firstDueInDays, 30);
  assert.equal(body.items[0].intervalDays, 30);
  assert.equal(body.items[0].plannedCount, 2);
  assert.equal(body.items[1].actType, 'labo');
  assert.equal(body.items[1].firstDueInDays, 56);
  assert.equal(body.items[1].intervalDays, 56);
  assert.equal(body.items[1].plannedCount, 1);

  // Forwarding the request must not leak any stored patient identity back to the client.
  const raw = JSON.stringify(body);
  assert.equal(raw.includes('Secret Name'), false);
  assert.equal(raw.includes('ABCD95031500'), false);
  assert.equal(raw.includes('5145550199'), false);
});

test('live pharmacy mode disables fixture bypasses, fails closed on missing keys, and verifies 100k and legacy 210k PBKDF2', async () => {
  await runner.set({
    CONSULTATION_MODE: 'live',
    CONSULTATION_PHARMACY_MODE: 'live',
    CONSULTATION_EXPIRES_AT: '',
    RESEND_API_KEY: '',
    GOOGLE_PLACES_API_KEY: '',
    PLACES_STUB: '',
  });
  try {
    // 5141111111 demo bypass must not sign in during live mode.
    const bypassRes = await send('pharmacy-signin', { phone: '5141111111', password: 'Fictional-Pass-2026!' });
    assert.equal(bypassRes.status, 401);
    assert.equal((await bypassRes.json()).code, 'credentials-invalid');
    assert.equal(bypassRes.headers.get('set-cookie'), null);

    // Fixture phones and fixture branches do not match in live mode without Places.
    const startFounder = await send('pharmacy-start', profile({ phone: '5141111111' }));
    assert.equal(startFounder.status, 422);
    assert.equal((await startFounder.json()).code, 'manual-review');

    const startNord = await send('pharmacy-start', profile({ phone: '5145550100' }));
    assert.equal(startNord.status, 422);
    assert.equal((await startNord.json()).code, 'manual-review');

    // pharmacy-signup-email without RESEND_API_KEY fails closed (never simulated) and stores 100k KDF.
    const email = 'live-kdf-100k@example.invalid';
    const signupRes = await send('pharmacy-signup-email', {
      email,
      password: 'Live-Phrase-2026!',
      pharmacyName: 'Pharmacie Test Live',
      authority: true,
    });
    assert.equal(signupRes.status, 503);
    assert.equal((await signupRes.json()).code, 'email-unavailable');

    const row100k = await runner.db.prepare(
      'SELECT id, password_kdf FROM consultation_pharmacies WHERE lower(email) = lower(?)',
    ).bind(email).first();
    assert.equal(row100k?.password_kdf, 'pbkdf2-sha256-100000');

    await runner.db.prepare('UPDATE consultation_pharmacies SET eligible = 1 WHERE id = ?').bind(row100k.id).run();
    const signin100k = await send('pharmacy-signin', { phone: email, password: 'Live-Phrase-2026!' });
    assert.equal(signin100k.status, 200);

    // Legacy pbkdf2-sha256-210000 hashes remain verifiable after capping new hashes at 100,000.
    const legacyEmail = 'legacy-kdf-210k@example.invalid';
    const legacySaltHex = randomBytes(16).toString('hex');
    const legacyPassword = 'Legacy-Phrase-2026!';
    const keyMaterial = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(legacyPassword), 'PBKDF2', false, ['deriveBits'],
    );
    const legacyBits = await crypto.subtle.deriveBits({
      name: 'PBKDF2',
      salt: Uint8Array.from(legacySaltHex.match(/../g), (b) => parseInt(b, 16)),
      iterations: 210_000,
      hash: 'SHA-256',
    }, keyMaterial, 256);
    const legacyHashHex = Array.from(new Uint8Array(legacyBits), (b) => b.toString(16).padStart(2, '0')).join('');
    await runner.db.prepare(`
      INSERT INTO consultation_pharmacies
        (id, phone, address, created_at, eligible, name, email, password_hash, password_salt, password_kdf, verification_status)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'pbkdf2-sha256-210000', 'email-verified')
    `).bind('ph-legacy-210k', `email:${legacyEmail}`, 'Montréal, QC', Date.now(), 'Pharmacie Legacy', legacyEmail, legacyHashHex, legacySaltHex).run();

    const signin210k = await send('pharmacy-signin', { phone: legacyEmail, password: legacyPassword });
    assert.equal(signin210k.status, 200);
  } finally {
    await runner.db.prepare("DELETE FROM consultation_staff_sessions WHERE pharmacy_id IN ('ph-legacy-210k') OR pharmacy_id IN (SELECT id FROM consultation_pharmacies WHERE lower(email) = 'live-kdf-100k@example.invalid')").run();
    await runner.db.prepare("DELETE FROM consultation_pharmacies WHERE id = 'ph-legacy-210k' OR lower(email) = 'live-kdf-100k@example.invalid'").run();
    await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  }
});

test('Wave 3A: live mode refuses 127.0.0.1 origin on email-receipt and falls back to https://pharmasoins.ca on email-summary', async () => {
  const reqLive = await (await send('requests', {
    ...patientForm(),
    identity: { ...patientForm().identity, email: 'live-origin@example.invalid' },
  }, owner)).json();
  assert.equal((await send('pharmacy-claim', { ref: reqLive.ref, confirm: true }, staff)).status, 200);

  await runner.set({
    CONSULTATION_MODE: 'live',
    CONSULTATION_PHARMACY_MODE: 'live',
    RESEND_API_KEY: '',
  });
  const origFetch = globalThis.fetch;
  try {
    const receiptRes = await send('email-receipt', {
      caseId: reqLive.caseId,
      origin: 'http://127.0.0.1:8795',
      email: 'live-origin@example.invalid',
    }, owner);
    assert.equal(receiptRes.status, 400);
    assert.equal((await receiptRes.json()).code, 'request-invalid');

    let sentEmailBody = null;
    globalThis.fetch = async (_url, init) => {
      sentEmailBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: 'live-summary-msg-1' }), { status: 200 });
    };
    const now = Date.now();
    const summaryRes = await pharmacyCaseAction(
      'pharmacy-case-email-summary',
      {
        CONSULTATION_DB: runner.db,
        CONSULTATION_MODE: 'live',
        CONSULTATION_PHARMACY_MODE: 'live',
        RESEND_API_KEY: 're_live_mock_key_12345',
        RESEND_FROM: 'noreply@pharmasoins.ca',
      },
      new Request('https://pharmasoins.ca/relay/v1/handoff/pharmacy-case-email-summary', {
        method: 'POST',
        headers: { cookie: staff, origin: 'https://pharmasoins.ca' },
      }),
      { id: reqLive.caseId, origin: 'http://127.0.0.1:8795' },
      now,
      () => now + 86_400_000,
      async () => ({ locale: 'fr', identity: { email: 'live-origin@example.invalid' } }),
      async () => [],
    );
    assert.equal(summaryRes.status, 200);
    assert.equal((await summaryRes.json()).simulated, false);
    assert.match(sentEmailBody.text, new RegExp(`https://pharmasoins\\.ca/remise#case=${reqLive.caseId}`));
    assert.doesNotMatch(sentEmailBody.text, /127\.0\.0\.1/);
  } finally {
    globalThis.fetch = origFetch;
    await runner.set({ CONSULTATION_MODE: 'live', CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  }
});

test('Security Wave 2 (C1, H3, M5): pending email signup is immutable on resend, unverified phone goes to pending_phone + live mode requires verification, and token confirms are race-safe', async () => {
  await runner.set({ CONSULTATION_MODE: 'open', CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  const envFixture = {
    CONSULTATION_MODE: 'open',
    CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
    CONSULTATION_DERIVATION_KEY: SECRET,
  };
  const baseNow = Date.now();
  const baseEnd = baseNow + 24 * 60 * 60_000;
  const dummyReq = (ip = '198.51.100.70') => new Request(origin + prefix + 'pharmacy-signup-email', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip },
  });

  // C1: pending signup re-submit after cooldown must NOT overwrite password_hash or name.
  const c1Email = 'c1-protect@example.invalid';
  const origPass = 'Orig-Protect-2026!';
  const attackerPass = 'Attacker-Over-2026!';
  const s1 = await phoneAction('pharmacy-signup-email', envFixture, runner.db, {
    email: c1Email,
    password: origPass,
    pharmacyName: 'Pharmacie Originale C1',
    phone: '4185550177',
    origin,
  }, dummyReq(), baseNow, baseEnd);
  assert.equal(s1.status, 200);

  // H3: Another signup with the same unverified phone is not blocked from DB uniqueness.
  const concurrentUnverifiedPhone = await phoneAction('pharmacy-signup-email', envFixture, runner.db, {
    email: 'h3-unverified-second@example.invalid',
    password: 'Second-Unverified-2026!',
    pharmacyName: 'Pharmacie Seconde H3',
    phone: '4185550177',
    origin,
  }, dummyReq('198.51.100.71'), baseNow, baseEnd);
  assert.equal(concurrentUnverifiedPhone.status, 200);

  // Within 45s cooldown -> 429 wait-before-resend
  const tooSoon = await phoneAction('pharmacy-signup-email', envFixture, runner.db, {
    email: c1Email,
    password: attackerPass,
    pharmacyName: 'Pharmacie Attaque',
    origin,
  }, dummyReq(), baseNow + 5_000, baseEnd);
  assert.equal(tooSoon.status, 429);

  // After 45s cooldown -> resends to email, preserves original pharmacyName and password_hash
  const resend = await phoneAction('pharmacy-signup-email', envFixture, runner.db, {
    email: c1Email,
    password: attackerPass,
    pharmacyName: 'Pharmacie Attaque',
    origin,
  }, dummyReq(), baseNow + 50_000, baseEnd);
  assert.equal(resend.status, 200);
  const resendBody = await resend.json();
  const confirmTok = new URL(resendBody.devConfirmUrl).hash.replace(/^#confirm=/, '').split('&')[0];

  const rowC1 = await runner.db.prepare('SELECT id, name, phone, pending_phone FROM consultation_pharmacies WHERE lower(email) = ?')
    .bind(c1Email).first();
  assert.equal(rowC1.name, 'Pharmacie Originale C1');
  assert.equal(rowC1.phone, `email:${c1Email}`);
  assert.equal(rowC1.pending_phone, '4185550177');

  // M5 (email confirmation): concurrent confirm calls allow only one winner (200), loser gets 403.
  const [cWin, cLose] = await Promise.all([
    confirmSignupEmail(envFixture, runner.db, { token: confirmTok }, baseNow + 60_000, baseEnd),
    confirmSignupEmail(envFixture, runner.db, { token: confirmTok }, baseNow + 60_000, baseEnd),
  ]);
  assert.deepEqual([cWin.status, cLose.status].sort((a, b) => a - b), [200, 403]);
  const winnerCookie = cookieFrom(cWin.status === 200 ? cWin : cLose);

  // Original password signs in; attacker's password fails.
  assert.equal((await send('pharmacy-signin', { phone: c1Email, password: attackerPass })).status, 401);
  assert.equal((await send('pharmacy-signin', { phone: c1Email, password: origPass })).status, 200);

  // M5 (password reset confirmation): concurrent confirmPasswordReset calls allow only one winner.
  const resetReq = await requestPasswordReset(envFixture, runner.db, { identifier: c1Email, origin }, baseNow + 70_000);
  assert.equal(resetReq.status, 200);
  // Create a direct deterministic reset row for atomic race check
  const raceResetTok = randomBytes(32).toString('hex');
  await runner.db.prepare(`
    INSERT INTO consultation_password_resets (token_hash, pharmacy_id, issued_at, expires_at, used_at)
    VALUES (?, ?, ?, ?, NULL)
  `).bind(await sha256(raceResetTok), rowC1.id, baseNow + 71_000, baseNow + 600_000).run();
  const [rWin, rLose] = await Promise.all([
    confirmPasswordReset(envFixture, runner.db, { token: raceResetTok, password: 'New-Winner-2026!' }, baseNow + 72_000),
    confirmPasswordReset(envFixture, runner.db, { token: raceResetTok, password: 'New-Loser-2026!' }, baseNow + 72_000),
  ]);
  assert.deepEqual([rWin.status, rLose.status].sort((a, b) => a - b), [200, 403]);
  // Verify the surviving password matches whichever call succeeded (or check only one succeeded)
  const winnerIsFirst = rWin.status === 200;
  assert.equal((await send('pharmacy-self', null, winnerCookie)).status, 401);
  const postResetSignin = await send('pharmacy-signin', {
    phone: c1Email,
    password: winnerIsFirst ? 'New-Winner-2026!' : 'New-Loser-2026!',
  });
  assert.equal(postResetSignin.status, 200);
  const postResetCookie = cookieFrom(postResetSignin);
  assert.equal((await send('pharmacy-signin', {
    phone: c1Email,
    password: winnerIsFirst ? 'New-Loser-2026!' : 'New-Winner-2026!',
  })).status, 401);

  // H3: live mode requires verified phone/branch for PHI claims, refuses, direct links, and direct targetPharmacy intake.
  const terms = await (await send('pharmacy-terms', null, postResetCookie)).json();
  assert.equal((await send('pharmacy-settings', { callbacks: false, accept: terms.hash }, postResetCookie)).status, 200);
  const created = await (await send('requests', patientForm(), owner)).json();

  await runner.set({ CONSULTATION_MODE: 'live', CONSULTATION_PHARMACY_MODE: 'live' });
  try {
    assert.equal((await send('pharmacy-claim', { ref: created.ref, confirm: true }, postResetCookie)).status, 403);
    assert.equal((await send('pharmacy-refuse-ref', { ref: created.ref, confirm: true }, postResetCookie)).status, 403);
    const dlDenied = await send('pharmacy-send-direct-link', { channel: 'sms', destination: '5145550198', origin }, postResetCookie);
    assert.equal(dlDenied.status, 403);
    assert.equal((await dlDenied.json()).code, 'verification-required');
    const directDenied = await send('requests', { ...patientForm(), targetPharmacy: rowC1.id }, owner);
    assert.equal(directDenied.status, 409);
    assert.equal((await directDenied.json()).code, 'pharmacy-unavailable');
  } finally {
    await runner.set({ CONSULTATION_MODE: 'open', CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  }

  // H3: Changing phone via pharmacy-profile resets phone_control to 'unverified'.
  const profRes = await send('pharmacy-profile', {
    name: 'Pharmacie Nord Profil Test',
    street: '100 Rue Fictive',
    city: 'Montréal',
    province: 'QC',
    postalCode: 'H2X 1A1',
    phone: '5145550177',
    email: 'fictional@example.invalid',
  }, staff);
  assert.equal(profRes.status, 200);
  assert.equal((await profRes.json()).pharmacy.phoneControl, 'unverified');
  // Restore original fixture phone and verified control for downstream assertions if any.
  await runner.db.prepare(`UPDATE consultation_pharmacies SET phone = '5145550100', phone_control = 'verified' WHERE id = 'fx-qc-nord'`).run();
});

test('Security Wave 2 (C2 worker, H1 worker, M1, M3, M4, L2, L4): worker rate limits, Turnstile, email-receipt lock, OTP atomic counter, IP signin lockout, bypass gate, and refuse limiter', async () => {
  const sendIp = (action, body, ip, cookie) => runner.proxy(new Request(origin + prefix + action, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: {
      ...(body !== undefined && { origin, 'content-type': 'application/json' }),
      'cf-connecting-ip': ip,
      ...(cookie && { cookie }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }));

  try {
    // H1 worker: cannot override email-receipt recipient to an attacker email.
    const richReq = await (await send('requests', {
      ...patientForm(),
      identity: { ...patientForm().identity, email: 'real-patient@example.invalid' },
    }, owner)).json();
    const mismatch = await sendIp('email-receipt', {
      caseId: richReq.caseId,
      origin,
      email: 'attacker@example.invalid',
    }, '203.0.113.10', owner);
    assert.equal(mismatch.status, 403);
    assert.equal((await mismatch.json()).code, 'email-mismatch');

    const sentReceipt = await sendIp('email-receipt', {
      caseId: richReq.caseId,
      origin,
      email: 'real-patient@example.invalid',
    }, '203.0.113.10', owner);
    assert.equal(sentReceipt.status, 200);

    // Immediate cooldown block (1/120s per recipient)
    const cooledReceipt = await sendIp('email-receipt', {
      caseId: richReq.caseId,
      origin,
    }, '203.0.113.11', owner);
    assert.equal(cooledReceipt.status, 429);
    assert.equal((await cooledReceipt.json()).code, 'recipient-rate-limited');

    // M4: 5 failures from IP A lock IP A only; IP B signs in smoothly.
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await sendIp('pharmacy-signin', { phone: '5145550100', password: 'wrong' }, '203.0.113.21')).status, 401);
    }
    const lockedIpA = await sendIp('pharmacy-signin', { phone: '5145550100', password: 'Fictional-Pass-2026!' }, '203.0.113.21');
    assert.equal(lockedIpA.status, 429);
    assert.equal((await lockedIpA.json()).code, 'signin-locked');

    const okIpB = await sendIp('pharmacy-signin', { phone: '5145550100', password: 'Fictional-Pass-2026!' }, '198.51.100.22');
    assert.equal(okIpB.status, 200);

    // C2 worker: durable IP limit (20/60s on ai-questions) + Turnstile enforcement when configured in non-fixture mode.
    for (let i = 0; i < 20; i += 1) {
      const ok = await sendIp('ai-questions', { locale: 'fr', category: 'consultation', motif: 'Toux sèche' }, '203.0.113.31');
      assert.equal(ok.status, 200);
    }
    const blockedAi = await sendIp('ai-questions', { locale: 'fr', category: 'consultation', motif: 'Toux sèche' }, '203.0.113.31');
    assert.equal(blockedAi.status, 429);
    assert.ok(Number(blockedAi.headers.get('retry-after')) >= 1);

    await runner.set({
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'live',
      TURNSTILE_SECRET_KEY: 'turnstile-test-secret',
    });
    const noTurnstile = await sendIp('ai-questions', { locale: 'fr', category: 'consultation', motif: 'Toux' }, '203.0.113.32');
    assert.equal(noTurnstile.status, 403);
    assert.equal((await noTurnstile.json()).code, 'auth-required');

    // M3: live pharmacy mode refuses loopback/LAN origins on reset + email signup.
    await runner.set({
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'live',
      TURNSTILE_SECRET_KEY: '',
    });
    const badReset = await sendIp('pharmacy-password-reset-request', {
      identifier: 'fictional@example.invalid',
      origin: 'http://127.0.0.1:8795',
    }, '203.0.113.33');
    assert.equal(badReset.status, 400);
    const badSignup = await sendIp('pharmacy-signup-email', {
      email: 'm3-check@example.invalid',
      password: 'Valid-Pass-2026!',
      pharmacyName: 'Test M3',
      origin: 'https://192.168.1.5:8795',
    }, '203.0.113.33');
    assert.equal(badSignup.status, 400);

    // L2: without ALLOW_FIXTURE_BYPASS='1', 5141111111 cannot bypass signin/signup auth even in isolated-fixtures.
    await runner.set({
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
      TURNSTILE_SECRET_KEY: '',
      ALLOW_FIXTURE_BYPASS: '',
    });
    const noBypassSignin = await sendIp('pharmacy-signin', { phone: '5141111111', password: 'wrong' }, '203.0.113.41');
    assert.equal(noBypassSignin.status, 401);
    const noBypassStart = await sendIp('pharmacy-start', {
      phone: '5141111111',
      flow: 'signup',
      branch: { name: 'Fictional', street: '1 Rue X', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1' },
    }, '203.0.113.41');
    assert.equal(noBypassStart.status, 400);

    await runner.set({
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
      ALLOW_FIXTURE_BYPASS: '1',
    });
    const allowedBypass = await sendIp('pharmacy-signin', { phone: '5141111111', password: 'wrong' }, '203.0.113.42');
    assert.equal(allowedBypass.status, 200);
    assert.equal((await allowedBypass.json()).bypass, true);

    // M1: 4 bad OTP tries + valid 5th try succeeds (and 5 bad tries locks out even the right code).
    await runner.set({ CONSULTATION_MODE: 'open', CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', ALLOW_FIXTURE_BYPASS: '' });
    const otpStart = await (await sendIp('pharmacy-start', { phone: '5145550100', flow: 'signin' }, '203.0.113.43')).json();
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await sendIp('pharmacy-verify', { challenge: otpStart.challenge, code: '000000', authorized: true }, '203.0.113.43')).status, 403);
    }
    const fifthValid = await sendIp('pharmacy-verify', {
      challenge: otpStart.challenge,
      code: await fixtureOtp(SECRET, otpStart.challenge),
      authorized: true,
    }, '203.0.113.43');
    assert.equal(fifthValid.status, 200);

    // L4: pharmacy-refuse-ref enforces terms and shares consultation_claim_attempts limiter.
    for (let i = 0; i < 10; i += 1) {
      const miss = await send('pharmacy-refuse-ref', { ref: 'f'.repeat(64), confirm: true }, staff);
      assert.equal(miss.status, 409);
    }
    const limitedRefuse = await send('pharmacy-refuse-ref', { ref: 'f'.repeat(64), confirm: true }, staff);
    assert.equal(limitedRefuse.status, 429);
    assert.equal((await limitedRefuse.json()).code, 'rate-limited');
  } finally {
    await runner.db.prepare('DELETE FROM consultation_claim_attempts').run();
    await runner.db.prepare('DELETE FROM api_rate_limits').run();
    await runner.set({
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
      TURNSTILE_SECRET_KEY: '',
      ALLOW_FIXTURE_BYPASS: '',
    });
  }
});
