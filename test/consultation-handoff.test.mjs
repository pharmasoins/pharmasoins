import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { onRequest } from '../functions/relay/v1/[[path]].js';
import { purgeConsultations } from '../cloudflare/worker/consultation-handoff.mjs';
import { qrMatrixAuto, qrMatrixH } from '../clinical/qr.mjs';
import { consultationWorker, derivationKey, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

let runner;
before(async () => { runner = await consultationWorker(); });
after(async () => { await runner?.mf.dispose(); });

const makeForm = () => ({
  attempt: randomBytes(32).toString('hex'),
  locale: 'zh-Hant', intent: null, storageConsent: true,
  identity: { firstName: 'Fictional', lastName: 'Name', phone: '5145550199', ramq: 'ABCD95031500', sex: 'female', dateOfBirth: '1995-03-15' },
  answers: { reason: 'Fictional question', intensity: 0 },
});

function send(action, body, headers = {}, host = origin) {
  return runner.proxy(new Request(host + prefix + action, {
    method: body ? 'POST' : 'GET',
    headers: body ? { origin, 'content-type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
  }));
}

async function count() {
  return (await runner.db.prepare('SELECT count(*) AS n FROM consultation_handoffs').first()).n;
}
const cookieFrom = (response) => response.headers.get('set-cookie').split(';')[0];
const begin = async () => cookieFrom(await send('session', {}));

// Isolated-fixture pharmacy signup. No password is involved in this phone-OTP flow; if a future
// fixture calls signup/reset with a password it must use the strong fixture value
// `Fictional-Pass-2026!` rather than a weak literal.
async function signUpPharmacy(phone) {
  const begun = await send('pharmacy-start', { phone, flow: 'signup' });
  assert.equal(begun.status, 200);
  const { challenge } = await begun.json();
  const code = await fixtureOtp(derivationKey, challenge);
  const verified = await send('pharmacy-verify', { challenge, code, authorized: true });
  assert.equal(verified.status, 200);
  return cookieFrom(verified);
}

async function acceptPharmacyTerms(cookie) {
  const terms = await (await send('pharmacy-terms', null, { cookie })).json();
  assert.equal((await send('pharmacy-settings', { callbacks: true, accept: terms.hash }, { cookie })).status, 200);
  return terms;
}

async function resetIsolatedState() {
  await runner.db.batch([
    runner.db.prepare('DELETE FROM consultation_handoffs'),
    runner.db.prepare('DELETE FROM consultation_staff_sessions'),
    runner.db.prepare('DELETE FROM consultation_phone_challenges'),
    runner.db.prepare('DELETE FROM consultation_claim_attempts'),
    runner.db.prepare('DELETE FROM consultation_pharmacies'),
  ]);
  await runner.set({});
}

test('connects fixture signup, exclusive claim, callback, dated history and one-time patient recovery in D1', async () => {
  assert.equal((await send('pharmacy-start', { phone: '5141111111', flow: 'signup' })).status, 404);
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  try {
    assert.equal((await send('pharmacy-start', { phone: '5141111111', flow: 'signin' })).status, 409);
    assert.equal((await send('pharmacy-start', { phone: '5145550108', flow: 'signup' })).status, 422);
    const signup = async (phone) => {
      const begun = await send('pharmacy-start', { phone, flow: 'signup' });
      assert.equal(begun.status, 200);
      const { challenge } = await begun.json();
      const code = await fixtureOtp(derivationKey, challenge);
      assert.equal((await send('pharmacy-verify', { challenge, code, authorized: false })).status, 400);
      const proof = { challenge, code, authorized: true };
      const results = await Promise.all([send('pharmacy-verify', proof), send('pharmacy-verify', proof)]);
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 403]);
      return cookieFrom(results.find(({ status }) => status === 200));
    };
    const first = { cookie: await signup('514 111 1111') };
    const second = { cookie: await signup('514-555-0102') };
    assert.match(first.cookie, /^__Host-ps_consultation_staff=/);
    assert.equal((await send('pharmacy-self', null, first)).status, 200);
    const signIn = await (await send('pharmacy-start', { phone: '5141111111', flow: 'signin' })).json();
    assert.equal((await send('pharmacy-verify', { challenge: signIn.challenge, code: await fixtureOtp(derivationKey, signIn.challenge), authorized: true })).status, 200);
    const owner = { cookie: await begin() };
    const individual = { ...makeForm(), identity: { ...makeForm().identity, email: 'qa@example.invalid' } };
    const { ref } = await (await send('requests', individual, owner)).json();
    assert.equal((await send('pharmacy-claim', { ref, confirm: true }, first)).status, 409);
    const terms = await (await send('pharmacy-terms', null, first)).json();
    assert.ok(terms.version && terms.hash);
    assert.equal((await send('pharmacy-settings', { callbacks: true, accept: terms.hash }, first)).status, 200);
    assert.equal((await send('pharmacy-settings', { callbacks: false, accept: terms.hash }, second)).status, 200);
    const claims = await Promise.all([first, second].map((headers) => send('pharmacy-claim', { ref, confirm: true }, headers)));
    assert.deepEqual(claims.map(({ status }) => status).sort(), [200, 409]);
    const winner = claims.findIndex(({ status }) => status === 200);
    const [owning, other] = winner === 0 ? [first, second] : [second, first];
    const { id } = await claims[winner].json();
    assert.equal((await send('pharmacy-case', { id }, other)).status, 404);
    const attached = await (await send('pharmacy-case', { id }, owning)).json();
    assert.equal(attached.form.identity.email, 'qa@example.invalid');
    assert.equal(attached.form.answers.intensity, 0);
    assert.equal((await send('pharmacy-state', { id, status: 'callback' }, other)).status, 404);
    assert.equal((await send('pharmacy-state', { id, status: 'callback' }, owning)).status, 200);
    const retry = await send('pharmacy-claim', { ref, confirm: true }, owning);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { ok: true, id });
    assert.equal((await send('pharmacy-claim', { ref, confirm: true }, other)).status, 409);
    assert.equal((await send('pharmacy-claim', { ref, confirm: true })).status, 401);
    const owningId = winner === 0 ? 'fx-qc-founder' : 'fx-qc-sud';
    await runner.db.prepare('UPDATE consultation_pharmacies SET terms_hash = NULL WHERE id = ?').bind(owningId).run();
    const staleTerms = await send('pharmacy-claim', { ref, confirm: true }, owning);
    assert.equal(staleTerms.status, 409);
    assert.equal((await staleTerms.json()).code, 'terms-required');
    await runner.db.prepare('UPDATE consultation_pharmacies SET terms_hash = ?, eligible = 0 WHERE id = ?')
      .bind(terms.hash, owningId).run();
    assert.equal((await send('pharmacy-claim', { ref, confirm: true }, owning)).status, 401);
    await runner.db.prepare('UPDATE consultation_pharmacies SET eligible = 1 WHERE id = ?').bind(owningId).run();
    const status = await (await send('patient', { ref }, owner)).json();
    assert.deepEqual(status.history.map((entry) => entry.state), ['received', 'callback']);
    assert.deepEqual(Object.keys(status.history[0]), ['state', 'updatedAt']);
    assert.ok(status.history[1].updatedAt >= status.history[0].updatedAt);
    const directory = await (await send('directory')).json();
    assert.equal(directory.pharmacies.length, 1);
    const callback = { ...makeForm(), callbackPharmacy: directory.pharmacies[0].id };
    const callbackResponse = await send('requests', callback, owner);
    assert.equal(callbackResponse.status, 201);
    const callbackReceipt = await callbackResponse.json();
    assert.equal((await send('pharmacy-claim', { ref: callbackReceipt.ref, confirm: true }, first)).status, 409);
    const items = await (await send('pharmacy-cases', null, first)).json();
    assert.ok(items.cases.some((entry) => entry.callback === 1 && entry.status === 'received'));
    assert.equal((await send('recover', { ref })).status, 403);
    const { proof } = await (await send('recover', { ref }, owner)).json();
    assert.match(proof, /^[a-f0-9]{64}$/);
    const destination = { cookie: await begin() };
    assert.equal((await send('redeem', { proof }, destination)).status, 200);
    assert.equal((await send('redeem', { proof }, destination)).status, 410);
    assert.equal((await send('patient', { ref }, owner)).status, 403);
    assert.equal((await send('patient', { ref }, destination)).status, 200);
    const saved = await (await send('saved', {}, destination)).json();
    assert.deepEqual(saved.requests.map((entry) => entry.ref), [ref]);
    const oldSaved = await (await send('saved', {}, owner)).json();
    assert.equal(oldSaved.requests.length, 1);
    const replacement = await (await send('replace', { ref }, destination)).json();
    assert.equal((await send('pharmacy-claim', { ref, confirm: true }, owning)).status, 409);
    assert.equal((await send('pharmacy-claim', { ref: replacement.ref, confirm: true }, owning)).status, 409);
    const revoked = await (await send('requests', makeForm(), owner)).json();
    assert.equal((await send('pharmacy-claim', { ref: revoked.ref, confirm: true }, owning)).status, 200);
    assert.equal((await send('revoke', { ref: revoked.ref }, owner)).status, 200);
    assert.equal((await send('pharmacy-claim', { ref: revoked.ref, confirm: true }, owning)).status, 409);
  } finally {
    await runner.db.batch([
      runner.db.prepare('DELETE FROM consultation_handoffs'),
      runner.db.prepare('DELETE FROM consultation_staff_sessions'),
      runner.db.prepare('DELETE FROM consultation_phone_challenges'),
      runner.db.prepare('DELETE FROM consultation_pharmacies'),
    ]);
    await runner.set({});
  }
});

test('disabled Worker, closed cutoff, malformed config, missing binding and aliases fail closed', async () => {
  for (const overrides of [{ CONSULTATION_MODE: 'off' }, { CONSULTATION_EXPIRES_AT: 'invalid' },
    { CONSULTATION_EXPIRES_AT: '2020-01-01T00:00:00Z' }, { CONSULTATION_ENCRYPTION_KEY: 'invalid' }]) {
    await runner.set(overrides);
    assert.equal((await send('config')).status, 404);
    assert.equal((await send('requests', makeForm())).status, 404);
  }
  await runner.set({});
  assert.equal((await send('config', null, {}, 'https://preview.pharmasoins.ca')).status, 404);
  assert.equal((await runner.mf.dispatchFetch('https://example.invalid' + prefix + 'config')).status, 404);
  const absent = await onRequest({ request: new Request(origin + prefix + 'config'), env: {} });
  assert.equal(absent.status, 404);
  assert.equal(await count(), 0);
});

test('eight locales share the questionnaire, and the scoped callback directory is empty', async () => {
  for (const lang of ['fr', 'en', 'vi', 'zh-Hans', 'zh-Hant', 'es', 'el', 'it']) {
    const response = await send('config?lang=' + lang);
    assert.equal(response.status, 200);
    const { definition } = await response.json();
    assert.equal(definition.identity.filter((field) => field.required).length, 5);
    assert.ok(definition.identity.find((field) => field.id === 'intolerances'));
    assert.equal(definition.questions.find((field) => field.id === 'preferences'), undefined);
    assert.equal(definition.questions.find((field) => field.id === 'clsc'), undefined);
    assert.equal(definition.questions.find((field) => field.id === 'support'), undefined);
    assert.ok(definition.questions.find((field) => field.id === 'reason' && field.required));
    for (const field of [...definition.identity, ...definition.questions]) assert.ok(field.label, field.id);
    const address = definition.identity.find((field) => field.id === 'address');
    const priorFile = definition.identity.find((field) => field.id === 'priorFile');
    const alreadyConsulted = definition.questions.find((field) => field.id === 'alreadyConsulted');
    assert.equal(address.required, false);
    assert.equal(address.hint, '');
    assert.ok(definition.identity.find((field) => field.id === 'firstName'));
    assert.ok(definition.identity.find((field) => field.id === 'lastName'));
    assert.ok(definition.identity.find((field) => field.id === 'dueDate'));
    assert.equal(definition.identity.find((field) => field.id === 'limitations'), undefined);
    assert.equal(priorFile, undefined, 'standalone flow no longer asks about an existing pharmacy file');
    assert.ok(alreadyConsulted);
  }
  assert.deepEqual(await (await send('directory')).json(), { ok: true, pharmacies: [] });
  assert.equal(await count(), 0);
});

test('refuses unsupported values, missing consent, oversized requests and foreign or missing origin before storage', async () => {
  const cookie = await begin();
  for (const invalid of [
    { locale: 'unsupported' }, { storageConsent: false },
    { answers: { reason: 'Fictional', intensity: 12 } }, { answers: { reason: '  ' } }, { identity: {} },
    { identity: { firstName: 'Fictional', lastName: 'Name', email: 'not-an-address' } }, { callback: 'anything' },
  ]) {
    assert.equal((await send('requests', { ...makeForm(), ...invalid }, { cookie })).status, 400);
  }
  assert.equal((await send('requests', makeForm(), { origin: 'https://example.invalid' })).status, 403);
  assert.equal((await send('requests', makeForm(), { origin: '' })).status, 403);
  assert.equal((await send('requests', makeForm(), { 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await send('requests', { ...makeForm(), overflow: 'X'.repeat(33_000) })).status, 413);
  assert.equal(await count(), 0);
});

test('idempotent QR creates an encrypted row, with private cookie ownership and no read via the code alone', async () => {
  const form = makeForm();
  const session = await send('session', {});
  const cookie = cookieFrom(session);
  const responses = await Promise.all([send('requests', form, { cookie }), send('requests', form, { cookie })]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
  const [first, second] = await Promise.all(responses.map((r) => r.json()));
  assert.equal(first.ref, second.ref);
  assert.equal(first.url, origin + '/remise#r=' + first.ref);
  assert.match(first.ref, /^[a-f0-9]{64}$/);
  assert.equal(first.matrix.length, 57);
  assert.equal(new URL(first.url).search, '');
  assert.equal(responses[0].headers.get('cache-control'), 'no-store');
  assert.equal(responses[0].headers.get('referrer-policy'), 'no-referrer');
  assert.match(session.headers.get('set-cookie'), /^__Host-.*Path=\/; Secure; HttpOnly; SameSite=Strict/);
  assert.equal(await count(), 1);
  assert.equal(responses[0].headers.get('set-cookie'), null);
  assert.equal((await send('requests', { ...form, locale: 'en' }, { cookie })).status, 409);
  const row = JSON.stringify(await runner.db.prepare('SELECT * FROM consultation_handoffs').first());
  for (const value of ['Fictional', first.ref, cookie.split('=')[1], form.attempt, form.identity.ramq, form.identity.phone]) assert.ok(!row.includes(value));
  assert.equal((await send('patient', { ref: first.ref })).status, 403);
  const otherOwner = await begin();
  const other = await send('requests', makeForm(), { cookie: otherOwner });
  const anotherCode = await other.json();
  assert.notEqual(anotherCode.ref, first.ref);
  assert.equal((await send('patient', { ref: first.ref }, { cookie: otherOwner })).status, 403);
  assert.equal((await send('patient', { ref: first.ref }, { cookie: cookie + '; ' + cookie })).status, 403);
  assert.equal((await send('professional', { ref: first.ref }, { cookie })).status, 404);
  const reopened = await (await send('patient', { ref: first.ref }, { cookie: cookie + '; ps_demo=ignored' })).json();
  assert.equal(reopened.form.identity.fullName, 'Fictional Name');
  assert.equal(reopened.form.identity.firstName, 'Fictional');
  assert.equal(reopened.form.identity.lastName, 'Name');
  assert.equal(reopened.form.locale, 'zh-Hant');
  assert.equal(reopened.form.answers.intensity, 0);
  assert.equal(reopened.status.state, 'prepared');
  assert.ok(Number.isSafeInteger(reopened.status.updatedAt));

  const rotations = await Promise.all([send('replace', { ref: first.ref }, { cookie }), send('replace', { ref: first.ref }, { cookie })]);
  assert.deepEqual(rotations.map((r) => r.status).sort(), [200, 201]);
  const discarded = rotations.find((r) => r.status === 201);
  await discarded.arrayBuffer();
  const replacement = await rotations.find((r) => r.status === 200).json();
  assert.equal((await send('replace', { ref: first.ref }, { cookie: otherOwner })).status, 403);
  assert.equal((await send('replace', { ref: first.ref })).status, 403);
  assert.equal((await send('patient', { ref: first.ref }, { cookie })).status, 403);
  assert.equal((await send('patient', { ref: replacement.ref }, { cookie })).status, 200);
  assert.equal((await send('revoke', { ref: replacement.ref }, { cookie })).status, 200);
  assert.equal((await send('patient', { ref: replacement.ref }, { cookie })).status, 410);
  const ciphertext = await runner.db.prepare('SELECT ref_ciphertext FROM consultation_handoffs WHERE revoked = 1').first();
  assert.equal(ciphertext.ref_ciphertext, null);
  assert.equal((await send('replace', { ref: first.ref }, { cookie })).status, 403);
});

test('expiry denies reads before automatic purge', async () => {
  const form = makeForm();
  const owner = await begin();
  const response = await send('requests', form, { cookie: owner });
  const { ref, expiresAt } = await response.json();
  assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 48 * 60 * 60_000);
  await runner.db.prepare('UPDATE consultation_handoffs SET expires_at = 1, draft_expires_at = 1').run();
  assert.equal((await send('patient', { ref }, { cookie: owner })).status, 410);
  await purgeConsultations({ CONSULTATION_DB: runner.db });
  assert.equal(await count(), 0);
  assert.equal((await send('patient', { ref }, { cookie: owner })).status, 403);
});

test('distinct first submissions require a browser session and remain owned by that session', async () => {
  const forms = [makeForm(), makeForm()];
  const refused = await Promise.all(forms.map((form) => send('requests', form)));
  assert.deepEqual(refused.map((res) => res.status), [403, 403]);
  assert.equal(await count(), 0);
  const cookie = await begin();
  assert.equal(cookieFrom(await send('session', {}, { cookie })), cookie);
  const accepted = await Promise.all(forms.map((form) => send('requests', form, { cookie })));
  assert.deepEqual(accepted.map((res) => res.status), [201, 201]);
  for (const response of accepted) {
    assert.equal(response.headers.get('set-cookie'), null);
    const { ref } = await response.json();
    assert.equal((await send('patient', { ref }, { cookie })).status, 200);
  }
});

test('qrMatrixH uses V10-H for <=119 bytes, V12-H for <=155 bytes, then falls back to auto-L and rejects empty input', () => {
  const v10 = qrMatrixH('A'.repeat(119));
  assert.equal(v10.version, 10);
  assert.equal(v10.size, 57);
  assert.equal(v10.rows.length, 57);
  assert.equal(v10.rows[0].length, 57);

  const v12Min = qrMatrixH('A'.repeat(120));
  assert.equal(v12Min.version, 12);
  assert.equal(v12Min.size, 65);
  const v12Max = qrMatrixH('A'.repeat(155));
  assert.equal(v12Max.version, 12);
  assert.equal(v12Max.size, 65);

  // Multi-byte characters are measured as UTF-8 bytes: 60 * 2 = 120 bytes -> V12-H.
  const utf8 = qrMatrixH('é'.repeat(60));
  assert.equal(utf8.version, 12);
  assert.equal(utf8.size, 65);

  // Beyond V12-H, the encoder keeps working through the auto level-L fallback.
  const overflow = 'A'.repeat(156);
  const auto = qrMatrixAuto(overflow);
  const fallback = qrMatrixH(overflow);
  assert.equal(fallback.version, auto.version);
  assert.equal(fallback.size, auto.size);

  assert.throws(() => qrMatrixH(''), /QR text required/);
  assert.throws(() => qrMatrixH(null), /QR text required/);
  assert.throws(() => qrMatrixH(42), /QR text required/);
});

test('COU intake stores a localized default motif and preview exposes the red flag', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  try {
    const owner = { cookie: await begin() };

    const fr = await (await send('requests', {
      ...makeForm(),
      locale: 'fr',
      answers: {
        category: 'cou',
        intensity: 0,
        dynamicQa: [{ id: 'cou_pregnancy_test', group: 'red_flags', question: 'Test de grossesse ?', answer: 'Oui', isRedFlag: true }],
      },
    }, owner)).json();
    const frPreviewResponse = await send('preview', { ref: fr.ref });
    assert.equal(frPreviewResponse.status, 200);
    const frPreview = (await frPreviewResponse.json()).preview;
    assert.equal(frPreview.locale, 'fr');
    assert.equal(frPreview.category, 'cou');
    assert.equal(frPreview.motif, 'Contraception orale d’urgence');
    assert.equal(frPreview.redFlag, true);
    assert.ok(frPreview.dynamicQa.some((qa) => qa.id === 'cou_pregnancy_test'));

    const en = await (await send('requests', {
      ...makeForm(),
      locale: 'en',
      answers: {
        category: 'cou',
        intensity: 0,
        dynamicQa: [{ id: 'cou_pregnancy_test', group: 'red_flags', question: 'Pregnancy test?', answer: 'No', isRedFlag: true }],
      },
    }, owner)).json();
    const enPreview = (await (await send('preview', { ref: en.ref })).json()).preview;
    assert.equal(enPreview.locale, 'en');
    assert.equal(enPreview.category, 'cou');
    assert.equal(enPreview.motif, 'Emergency oral contraception');
    assert.equal(enPreview.redFlag, false);
  } finally {
    await resetIsolatedState();
  }
});

test('relay ai-translate strips PII, returns 200, and rejects an invalid target locale', async () => {
  const response = await send('ai-translate', {
    sourceLocale: 'fr',
    targetLocale: 'en',
    motif: 'Mal de gorge. RAMQ ABCD95031500, courriel jean@example.com, tel 514-555-0199.',
    identity: {
      firstName: 'Jean', lastName: 'Secret', ramq: 'ABCD95031500',
      phone: '514-555-0199', email: 'jean@example.com',
    },
    clinicalTexts: { onset: 'Depuis 2 jours', tried: '514-555-0199' },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.privacyNotice, 'Jamais envoyé à l’IA : nom, RAMQ, téléphone, courriel, adresse et photos.');
  const wire = JSON.stringify(body);
  for (const secret of ['ABCD95031500', 'jean@example.com', '514-555-0199']) {
    assert.ok(!wire.includes(secret), `translation response leaked ${secret}`);
  }
  assert.match(wire, /\[REDACTED(?:_[A-Z]+)?\]/);

  const invalid = await send('ai-translate', { targetLocale: 'de', motif: 'Test' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'locale-invalid');
});

test('pharmacy-refuse-ref claims the code as refused and the patient sees the explicit state', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  try {
    const cookie = await signUpPharmacy('5141111111');
    await acceptPharmacyTerms(cookie);
    const owner = { cookie: await begin() };
    const { ref } = await (await send('requests', makeForm(), owner)).json();

    const refused = await send('pharmacy-refuse-ref', { ref, confirm: true }, { cookie });
    assert.equal(refused.status, 200);
    const refusal = await refused.json();
    assert.equal(refusal.ok, true);
    assert.equal(refusal.status, 'refused');
    assert.match(refusal.id, /^[a-f0-9]{64}$/);

    // A retry is idempotent and returns the same case.
    const retry = await send('pharmacy-refuse-ref', { ref, confirm: true }, { cookie });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).id, refusal.id);

    const caseDetail = await (await send('pharmacy-case', { id: refusal.id }, { cookie })).json();
    assert.equal(caseDetail.status, 'refused');
    assert.equal(caseDetail.form.identity.firstName, 'Fictional');

    const patient = await (await send('patient', { ref }, owner)).json();
    assert.equal(patient.status.state, 'refused');
  } finally {
    await resetIsolatedState();
  }
});

// The worker keeps a short, localized preview motif for every intake category. Extract the frozen
// map from source so the eight-locale contract is asserted without coupling to HTTP status codes.
async function previewMotifs() {
  const source = await fs.readFile(new URL('../cloudflare/worker/consultation-handoff.mjs', import.meta.url), 'utf8');
  const marker = 'const PREVIEW_MOTIFS = Object.freeze(';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'PREVIEW_MOTIFS must be declared in consultation-handoff.mjs');
  const end = source.indexOf('\n});', start);
  assert.ok(end > start, 'PREVIEW_MOTIFS object literal must be closed');
  const literal = source.slice(start + marker.length, end + 2);
  const context = vm.createContext({});
  vm.runInContext(`globalThis.__motifs = (${literal});`, context);
  return vm.runInContext('__motifs', context);
}

test('nouveau-dossier has an eight-locale preview motif alongside every intake category', async () => {
  const motifs = await previewMotifs();
  const locales = ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant'];
  assert.deepEqual(Object.keys(motifs).sort(), [...locales].sort());

  for (const locale of locales) {
    for (const category of ['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier']) {
      assert.equal(typeof motifs[locale][category], 'string', `${locale}/${category} motif must be a string`);
      assert.ok(motifs[locale][category].trim().length > 0, `${locale}/${category} motif must not be empty`);
    }
  }

  assert.equal(motifs.fr['nouveau-dossier'], 'Nouveau dossier');
  assert.equal(motifs.en['nouveau-dossier'], 'New file');
  assert.equal(motifs.vi['nouveau-dossier'], 'Hồ sơ mới');
  assert.equal(motifs.es['nouveau-dossier'], 'Nuevo expediente');
  assert.equal(motifs.el['nouveau-dossier'], 'Νέος φάκελος');
  assert.equal(motifs.it['nouveau-dossier'], 'Nuovo fascicolo');
  assert.equal(motifs['zh-Hans']['nouveau-dossier'], '新档案');
  assert.equal(motifs['zh-Hant']['nouveau-dossier'], '新檔案');
});

test('nouveau-dossier intake is accepted, normalized and previewed with its default motif', async () => {
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  try {
    const owner = { cookie: await begin() };
    for (const [locale, expectedMotif] of [['fr', 'Nouveau dossier patient'], ['en', 'New patient file']]) {
      const response = await send('requests', {
        ...makeForm(),
        locale,
        answers: { category: 'nouveau-dossier', intensity: 0 },
      }, owner);
      assert.equal(response.status, 201, `${locale} nouveau-dossier intake must be accepted`);
      const { ref } = await response.json();
      const previewResponse = await send('preview', { ref });
      assert.equal(previewResponse.status, 200);
      const { preview } = await previewResponse.json();
      assert.equal(preview.locale, locale);
      assert.equal(preview.category, 'nouveau-dossier');
      assert.equal(preview.motif, expectedMotif);
      assert.equal(preview.redFlag, false);
    }
  } finally {
    await resetIsolatedState();
  }
});

test('live production mode operates without a 7-day cutoff and blocks isolated fixtures', async () => {
  await runner.set({
    CONSULTATION_MODE: 'live',
    CONSULTATION_PHARMACY_MODE: 'live',
    CONSULTATION_EXPIRES_AT: '',
  });
  try {
    const configRes = await send('config?lang=fr');
    assert.equal(configRes.status, 200);

    const pharmacyConfigRes = await send('pharmacy-config');
    assert.equal(pharmacyConfigRes.status, 200);
    const pharmacyConfig = await pharmacyConfigRes.json();
    assert.equal(pharmacyConfig.ok, true);
    assert.equal(pharmacyConfig.fixtures, false);
    assert.equal(pharmacyConfig.live, true);

    const beforeCreate = Date.now();
    const owner = await begin();
    const created = await send('requests', makeForm(), { cookie: owner });
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.ok(Number.isFinite(body.expiresAt));
    assert.ok(body.expiresAt >= beforeCreate + 47 * 60 * 60_000);
    assert.ok(body.expiresAt <= Date.now() + 49 * 60 * 60_000);

    const preview = await send('preview', { ref: body.ref });
    assert.equal(preview.status, 200);

    await runner.set({
      CONSULTATION_MODE: 'live',
      CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
      CONSULTATION_EXPIRES_AT: '',
    });
    assert.equal((await send('config?lang=fr')).status, 404);
  } finally {
    await resetIsolatedState();
  }
});

test('unauthenticated saved query returns an empty request list without 403', async () => {
  const res = await send('saved', {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, requests: [] });
});
