import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { consultationWorker, origin, prefix } from './helpers/consultation-handoff.mjs';

const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let runner;
const request = (action, body, cookie) => new Request(origin + (action.startsWith('/relay/v1/') ? action : prefix + action), {
  method: body !== undefined ? 'POST' : 'GET',
  headers: { ...(body !== undefined && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }) },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});
const send = (action, body, cookie) => runner.proxy(request(action, body, cookie));
const cookieFrom = (response) => response.headers.get('set-cookie')?.split(';')[0];

before(async () => {
  runner = await consultationWorker();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
});

after(async () => { await runner?.mf.dispose(); });

test('email-only signup confirms single-use link, signs in, masks placeholder phone, and receives direct QR submissions', async () => {
  const email = 'pharmacien.direct@example.invalid';
  const password = 'Fictional-Secret-2026!';
  const signupRes = await send('pharmacy-signup-email', {
    email,
    password,
    pharmacyName: 'Pharmacie Quartier Direct',
    termsVersion: '2026-12-04-v1',
    origin,
    locale: 'fr',
  });
  assert.equal(signupRes.status, 200);
  const signup = await signupRes.json();
  assert.equal(signup.ok, true);
  assert.equal(signup.pendingConfirmation, true);
  assert.equal(signup.simulated, true);
  assert.ok(signup.pharmacyId);
  assert.ok(signup.devConfirmUrl);

  const token = new URL(signup.devConfirmUrl).hash.replace(/^#confirm=/, '').split('&')[0];
  assert.match(token, /^[a-f0-9]{64}$/);

  const confirmRes = await send('pharmacy-confirm-email', { token });
  assert.equal(confirmRes.status, 200);
  const confirm = await confirmRes.json();
  assert.equal(confirm.ok, true);
  assert.equal(confirm.confirmed, true);
  assert.equal(confirm.pharmacy.name, 'Pharmacie Quartier Direct');
  assert.equal(confirm.pharmacy.phone, '');

  const staffCookie = cookieFrom(confirmRes);
  assert.ok(staffCookie);

  // Token is strictly single-use.
  const replayRes = await send('pharmacy-confirm-email', { token });
  assert.equal(replayRes.status, 403);

  // Duplicate email signup is rejected without overwriting the confirmed account.
  const dupRes = await send('pharmacy-signup-email', {
    email,
    password,
    pharmacyName: 'Autre Pharmacie',
    origin,
  });
  assert.equal(dupRes.status, 409);
  assert.equal((await dupRes.json()).code, 'email-in-use');

  // Sign-in with email + password succeeds and keeps phone placeholder masked.
  const signinRes = await send('pharmacy-signin', { phone: email, password });
  assert.equal(signinRes.status, 200);
  const signin = await signinRes.json();
  assert.equal(signin.pharmacy.id, signup.pharmacyId);
  assert.equal(signin.pharmacy.phone, '');
  const signedInCookie = cookieFrom(signinRes);

  // Public pharmacy endpoint resolves name without exposing email or secrets.
  const pubRes = await send(`pharmacy-public?id=${encodeURIComponent(signup.pharmacyId)}`);
  assert.equal(pubRes.status, 200);
  const pub = await pubRes.json();
  assert.equal(pub.ok, true);
  assert.equal(pub.pharmacy.name, 'Pharmacie Quartier Direct');
  assert.equal(pub.pharmacy.email, undefined);

  // Adaptive questions endpoint works publicly and zero-PII.
  const qRes = await send('ai-questions', { locale: 'fr', category: 'consultation', motif: 'Mal de gorge et fièvre' });
  assert.equal(qRes.status, 200);
  const qJson = await qRes.json();
  assert.equal(qJson.ok, true);
  assert.ok(qJson.questions.length >= 5);

  // Patient submits directly to targetPharmacy with category, dynamicQa and compressed photo.
  const ownerCookie = cookieFrom(await send('session', {}));
  const directForm = {
    attempt: randomBytes(32).toString('hex'),
    locale: 'fr',
    intent: 'symptoms',
    storageConsent: true,
    targetPharmacy: signup.pharmacyId,
    identity: {
      firstName: 'Sophie',
      lastName: 'Patient',
      phone: '5145550122',
      ramq: 'PATS92051200',
      sex: 'female',
      dateOfBirth: '1992-05-12',
      allergies: 'Pénicilline',
    },
    answers: {
      category: 'consultation',
      reason: 'Mal de gorge intense depuis 2 jours',
      dictationUsed: true,
      dynamicQa: [
        { id: 'throat_fever', group: 'clinical', question: 'Fièvre > 38 °C ?', answer: 'Oui', isRedFlag: false },
        { id: 'throat_cough', group: 'clinical', question: 'Toux ?', answer: 'Non', isRedFlag: false },
      ],
      photoAttachment: {
        dataUrl: SAMPLE_PNG_DATA_URL,
        mimeType: 'image/png',
        width: 1,
        height: 1,
        bytes: 67,
      },
    },
  };
  const submitRes = await send('requests', directForm, ownerCookie);
  assert.equal(submitRes.status, 201);
  const submitted = await submitRes.json();
  assert.equal(submitted.ok, true);
  assert.equal(submitted.directPharmacy.id, signup.pharmacyId);

  // Pharmacy sees the case immediately in pharmacy-cases without scanning a QR.
  const listRes = await send('pharmacy-cases', undefined, signedInCookie);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.cases.length, 1);
  assert.equal(list.cases[0].id, submitted.caseId);
  assert.equal(list.cases[0].status, 'received');
  // The dashboard list already speaks the unified six-step contract (no legacy documentation step).
  assert.deepEqual(
    Object.keys(list.cases[0].workflowSteps).sort(),
    ['completed', 'follow_up', 'intervention', 'patient_form', 'pharmacist_eval', 'tech_confirmed'],
  );
  assert.equal(list.cases[0].workflowSteps.patient_form, true);
  assert.equal('documentation' in list.cases[0].workflowSteps, false);

  // Pharmacy runs AI analysis and persists pharmacist clarification.
  const analyzeRes = await send('pharmacy-ai-analyze', {
    id: submitted.caseId,
    pharmacistClarification: 'Exsudat blanc visible à l’examen.',
  }, signedInCookie);
  assert.equal(analyzeRes.status, 200);
  const analysis = await analyzeRes.json();
  assert.equal(analysis.ok, true);
  assert.ok(analysis.decisionRapide.headline);
  assert.equal(analysis.documentationOnly, true);
  assert.equal(analysis.decisionRapide.triage, null);
  assert.deepEqual(analysis.planRapide, []);
  assert.ok(analysis.references.every((r) => r.url.startsWith('https://')));

  const clinRes = await send('pharmacy-case-clinical', {
    id: submitted.caseId,
    pharmacistClarification: 'Exsudat blanc confirmé.',
  }, signedInCookie);
  assert.equal(clinRes.status, 200);
  assert.equal((await clinRes.json()).clinical.pharmacistClarification, 'Exsudat blanc confirmé.');

  // Autonomous unclaimed QR submission exposes non-PII category + dynamicQa in preview, NEVER photo or identity.
  const autonomousForm = {
    ...directForm,
    attempt: randomBytes(32).toString('hex'),
  };
  delete autonomousForm.targetPharmacy;
  const autoRes = await send('requests', autonomousForm, ownerCookie);
  assert.equal(autoRes.status, 201);
  const autoJson = await autoRes.json();
  const prevRes = await send('preview', { ref: autoJson.ref });
  assert.equal(prevRes.status, 200);
  const prev = await prevRes.json();
  assert.equal(prev.preview.answers.category, 'consultation');
  assert.equal(prev.preview.answers.dynamicQa.length, 2);
  assert.equal(prev.preview.answers.photoAttachment, undefined);
  const prevWire = JSON.stringify(prev);
  assert.doesNotMatch(prevWire, /Sophie/);
  assert.doesNotMatch(prevWire, /PATS92051200/);
  assert.doesNotMatch(prevWire, /data:image\/png/);
});
