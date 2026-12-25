// Slice S4 browser checks adapted to the S5A revision: split names, no saved contact, /remise#case=
// auto-load, one storage consent, and a fresh code after revocation.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import { buildPages, CSP } from '../scripts/build-pages.mjs';
import { consultationWorker, derivationKey, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

const runner = await consultationWorker();
await runner.set({
  CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
  CONSULTATION_FIXTURE_DRAFT_MINUTES: '2880',
  CONSULTATION_FIXTURE_CASE_MINUTES: '8000',
  CONSULTATION_FIXTURE_RECOVERY_MINUTES: '10',
});
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'consultation-s4-browser-'));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
const out = buildPages({ outDir: path.join(dir, 'dist') });
const errors = [];
let delayPath = '';
const ramq = 'ABCD95031500';
const token = () => randomBytes(32).toString('hex');

async function context(viewport = { width: 1440, height: 900 }, { notifyDenied = false } = {}) {
  const session = await browser.newContext({ viewport });
  if (notifyDenied) {
    await session.addInitScript(() => {
      try { Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'denied' }); } catch { /* keep default */ }
    });
  }
  session.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  await session.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const isAiProxy = url.origin === 'https://api.pharmasoins.ca' && url.pathname.startsWith('/api/ai/');
    if (url.origin !== origin && !isAiProxy) throw new Error('third-party request: ' + url.origin);
    if (isAiProxy) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'AI_CANADA_UNAVAILABLE' }) });
    if (url.pathname.startsWith('/relay/v1/handoff/') || url.pathname === '/relay/v1/client-config') {
      if (delayPath && url.pathname.endsWith(delayPath)) await new Promise((resolve) => setTimeout(resolve, 500));
      const result = await runner.proxy(new Request(url, {
        method: req.method(), headers: await req.allHeaders(), body: req.postData() || undefined,
      }));
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    const requested = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(out, path.extname(requested) ? requested : requested + '.html');
    try {
      const body = await fs.readFile(file);
      const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(file)] || 'application/octet-stream';
      return route.fulfill({ body, contentType: type + '; charset=utf-8', headers: { 'content-security-policy': CSP } });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return route.fulfill({ status: 404 });
    }
  });
  return session;
}

const api = (action, body, cookie) => runner.proxy(new Request(origin + prefix + action, {
  method: body ? 'POST' : 'GET',
  headers: { ...(body && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }) },
  body: body ? JSON.stringify(body) : undefined,
}));
const cookieFrom = (response) => response.headers.get('set-cookie').split(';')[0];
const valueOf = (cookie) => cookie.split('=')[1];

function form(reason = 'Fictional S4 browser reason') {
  return {
    attempt: token(), locale: 'fr', intent: null, storageConsent: true,
    identity: { firstName: 'Fictional', lastName: 'Browser', sex: 'female', phone: '5145550199', ramq, dateOfBirth: '1995-03-15' },
    answers: { reason },
  };
}

async function newRequest(body = form()) {
  const owner = cookieFrom(await api('session', {}));
  const created = await (await api('requests', body, owner)).json();
  assert.ok(created.ok, JSON.stringify(created));
  return { owner, ownerToken: valueOf(owner), ...created };
}

async function newRequestWith(owner, body = form()) {
  const created = await (await api('requests', body, owner)).json();
  assert.ok(created.ok, JSON.stringify(created));
  return { owner, ownerToken: valueOf(owner), ...created };
}

async function openCase(session, request) {
  const page = await session.newPage();
  await page.goto(origin + '/remise?lang=fr#case=' + request.caseId);
  await page.locator('#patient-details').waitFor();
  return page;
}

async function fillIdentity(page) {
  await page.locator('#private-firstName').fill('Fictional');
  await page.locator('#private-lastName').fill('Browser');
  await page.locator('#private-phone').fill('5145550199');
  await page.locator('#private-ramq').fill(ramq);
  await page.locator('#private-sex button[data-value="female"]').click();
}

try {
  // 1. Draft save and resume; no saved-contact key is ever written.
  const owner = await context({ width: 390, height: 844 });
  const page = await owner.newPage();
  await page.goto(origin + '/formulaire?lang=fr');
  await page.locator('#public-reason').waitFor();
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => localStorage.getItem('ps_consultation_draft_v1')), null, 'a blank open creates no ghost draft');
  assert.equal(await page.locator('#save-contact-field').count(), 0, 'the saved-contact block is gone');
  await page.locator('#public-reason').fill('Mal de tête brouillon');
  await page.locator('#stage-next').click();
  await page.locator('#stage-1').waitFor();
  await page.locator('#stage-next').click();
  await page.locator('#stage-2').waitFor();
  await page.locator('#stage-next').click();
  await page.locator('#stage-3').waitFor();
  await fillIdentity(page);
  await page.locator('#save-later').click();
  await page.waitForFunction(() => document.querySelector('#draft-notice').textContent.includes('navigateur'));
  assert.equal(await page.locator('#draft-notice').innerText(), 'Vos réponses restent dans votre navigateur.');
  await page.waitForTimeout(700);
  const stored = await page.evaluate(() => ({
    draft: localStorage.getItem('ps_consultation_draft_v1'), contact: localStorage.getItem('ps_consultation_contact_v1'),
  }));
  assert.ok(stored.draft);
  assert.ok(!stored.draft.includes(ramq), 'draft never contains the RAMQ number');
  const parsed = JSON.parse(stored.draft);
  assert.equal(parsed.identity.ramq, undefined);
  assert.equal(parsed.identity.sex, undefined);
  assert.equal(parsed.identity.firstName, 'Fictional');
  assert.equal(parsed.stage, 3);
  assert.equal(stored.contact, null);

  await page.goto(origin + '/formulaire?lang=fr&reprendre=1');
  await page.waitForFunction(() => /^4\/5$/.test(document.querySelector('#step-count').textContent.trim()));
  assert.equal(await page.locator('#private-firstName').inputValue(), 'Fictional');
  assert.equal(await page.locator('#private-lastName').inputValue(), 'Browser');
  assert.equal(await page.locator('#draft-notice').innerText(), 'Vos réponses restent dans votre navigateur.');
  assert.doesNotMatch(await page.locator('#draft-notice').innerText(), /RAMQ/);
  // Intolerance starts unselected until explicitly chosen, then click Non and check round-trip.
  await page.locator('#form-progress li[data-done="true"] button').nth(2).click();
  await page.locator('#stage-2').waitFor();
  assert.equal(await page.locator('#private-intolerances-choice button[data-value="none"]').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#private-intolerances-choice button[data-value="yes"]').getAttribute('aria-pressed'), 'false');
  await page.locator('#stage-next').click();
  await page.locator('#stage-3').waitFor();
  await page.locator('#private-ramq').fill(ramq);
  await page.locator('#private-sex button[data-value="female"]').click();
  await page.locator('#stage-next').click();
  await page.locator('#stage-review').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('ps_consultation_contact_v1')), null);
  await page.close();

  // 2. A submitted request appears in the sent list and links to its case view.
  const requestPage = await owner.newPage();
  await requestPage.goto(origin + '/formulaire?lang=fr');
  await requestPage.locator('#public-reason').fill('Fictional sent reason');
  await requestPage.locator('#stage-next').click();
  await requestPage.locator('#stage-next').click();
  await requestPage.locator('#stage-next').click();
  await fillIdentity(requestPage);
  await requestPage.locator('#stage-next').click();
  await requestPage.locator('#patient-privacy-consent').check();
  const [receipt] = await Promise.all([
    requestPage.waitForResponse((response) => response.url().endsWith('/handoff/requests')),
    requestPage.locator('#handoff-submit').click(),
  ]);
  assert.equal(receipt.status(), 201);
  await requestPage.locator('#handoff-link').waitFor();
  for (const id of ['handoff-qr-notice', 'handoff-code-notice', 'open-receipt-followup', 'receipt-home']) {
    assert.equal(await requestPage.locator(`#${id}`).count(), 0, id);
  }
  assert.equal(await requestPage.locator('#handoff-link-label').isVisible(), true);
  assert.equal(await requestPage.locator('#receipt-patient-actions').isVisible(), true);
  assert.match(await requestPage.locator('#receipt-edit').getAttribute('href'), /^\/formulaire\?modifier=[a-f0-9]{64}$/);
  assert.match(await requestPage.locator('#receipt-view').getAttribute('href'), /^\/remise#case=[a-f0-9]{64}$/);
  assert.equal(await requestPage.locator('#receipt-requests').getAttribute('href'), '/demandes?lang=fr');
  const href = await requestPage.locator('#handoff-link').getAttribute('href');
  await requestPage.goto(origin + '/demandes?lang=fr');
  await requestPage.locator('#requests').waitFor();
  assert.match(await requestPage.locator('#requests').innerText(), /Demande/);
  const caseHref = await requestPage.locator('#requests a.request-followup').first().getAttribute('href');
  assert.match(caseHref, /#case=[a-f0-9]{64}$/);
  await requestPage.close();
  await owner.close();

  // 3. Unclaimed delete removes the form and its QR.
  const removable = await newRequest();
  const deleteContext = await context();
  await deleteContext.addCookies([{ name: '__Host-ps_consultation_owner', value: removable.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const deletePage = await openCase(deleteContext, removable);
  assert.equal(await deletePage.locator('#delete-form').isVisible(), true);
  assert.equal(await deletePage.locator('#edit-answers').isVisible(), true);
  assert.match(await deletePage.locator('#replacement-link').getAttribute('href'), /#r=[a-f0-9]{64}$/);
  // The reopenable tracking view masks identity: no birth date, masked name and all but two phone digits.
  const mask = await deletePage.locator('#answers').evaluate((list) => {
    const rows = [...list.querySelectorAll('dt')].map((dt) => ({
      term: dt.textContent, value: dt.nextElementSibling?.textContent ?? '',
    }));
    return { rows, body: list.innerText };
  });
  assert.equal(mask.rows.some(({ term }) => /naissance/i.test(term)), false, 'no date-of-birth row');
  assert.doesNotMatch(mask.body, /15 mars 1995|1995-03-15/);
  const phoneRow = mask.rows.find(({ term }) => /téléphone/i.test(term));
  assert.ok(phoneRow, 'phone row is present');
  assert.equal((phoneRow.value.match(/\d/g) ?? []).join(''), '99', 'only the last two phone digits stay visible');
  assert.match(phoneRow.value, /^•+99$/);
  const nameRows = mask.rows.filter(({ term }) => /^(prénom|nom)$/i.test(term));
  assert.equal(nameRows.length, 2);
  assert.ok(nameRows.every(({ value }) => /^[A-Z]••••$/.test(value)), JSON.stringify(nameRows));
  assert.ok(nameRows.every(({ value }) => !/Fictional|Browser/.test(value)));
  // One spare availability line, no duplicate QR/replacement notices.
  assert.equal(await deletePage.locator('#qr-validity').isVisible(), true);
  assert.match(await deletePage.locator('#qr-validity').innerText(), /48 h/);
  for (const id of ['code-notice', 'replacement-note', 'saved-link']) {
    assert.equal(await deletePage.locator(`#${id}`).count(), 0, id);
  }
  // The six-step visual stepper renders one clean current node.
  const stepper = await deletePage.locator('#patient-progress-list').evaluate((list) => ({
    nodes: [...list.querySelectorAll('.step-node')].map((node) => {
      const box = node.getBoundingClientRect();
      return { width: box.width, height: box.height };
    }),
    states: [...list.children].map((item) => item.dataset.state),
    overflow: list.scrollWidth - list.clientWidth,
  }));
  assert.equal(stepper.nodes.length, 6);
  assert.deepEqual(await deletePage.locator('#patient-progress-list .step-caption').allInnerTexts(),
    ['Formulaire envoyé', 'Vérification équipe', 'Évaluation pharmacien', 'Intervention pharmacien', 'Suivi(s)', 'Terminée']);
  assert.ok(stepper.nodes.every(({ width, height }) => width >= 20 && height >= 20), JSON.stringify(stepper.nodes));
  assert.ok(stepper.overflow <= 1, `stepper does not overflow (${stepper.overflow}px)`);
  assert.ok(stepper.states.filter((state) => state === 'current').length <= 1);
  await deletePage.locator('#delete-form').click();
  await deletePage.waitForFunction(() => document.querySelector('#message').textContent.includes('supprimé'));
  await deletePage.goto(origin + '/remise?lang=fr#case=' + removable.caseId);
  await deletePage.waitForFunction(() => document.querySelector('#message').textContent.includes('appareil'));
  assert.equal(await deletePage.locator('#patient-details').isVisible(), false);
  await deleteContext.close();

  // 4. Pre-claim edit rotates the reference and preserves split names.
  const edit = await newRequest();
  const editContext = await context();
  await editContext.addCookies([{ name: '__Host-ps_consultation_owner', value: edit.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const editPage = await openCase(editContext, edit);
  await editPage.locator('#edit-answers').click();
  await editPage.locator('#public-reason').waitFor();
  await editPage.waitForFunction(() => document.querySelector('#public-reason')?.value?.length > 0);
  await editPage.locator('#public-reason').fill('Fictional edited reason');
  for (let stage = 0; stage < 3; stage += 1) await editPage.locator('#stage-next').click();
  await editPage.locator('#private-firstName').waitFor();
  await editPage.waitForFunction(() => document.querySelector('#private-firstName')?.value === 'Fictional');
  assert.equal(await editPage.locator('#private-lastName').inputValue(), 'Browser');
  await editPage.locator('#stage-next').click();
  await editPage.locator('#patient-privacy-consent').check();
  const [edited] = await Promise.all([
    editPage.waitForResponse((response) => response.url().endsWith('/handoff/edit')),
    editPage.locator('#handoff-submit').click(),
  ]);
  assert.equal(edited.status(), 200);
  await editPage.locator('#handoff-updated').waitFor();
  assert.match(await editPage.locator('#handoff-updated').innerText(), /remplace l’ancien/);
  const newHref = await editPage.locator('#handoff-link').getAttribute('href');
  assert.notEqual(newHref, origin + '/remise#r=' + edit.ref);
  // The old QR reference no longer resolves for the owner.
  const stale = await api('patient', { ref: edit.ref }, edit.owner);
  assert.equal(stale.status, 403);
  await editContext.close();

  // 5. A revoked code offers a fresh code with one storage consent.
  const cancelled = await newRequest();
  const cancelContext = await context();
  await cancelContext.addCookies([{ name: '__Host-ps_consultation_owner', value: cancelled.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const cancelPage = await openCase(cancelContext, cancelled);
  await cancelPage.locator('#revoke').click();
  await cancelPage.waitForFunction(() => document.querySelector('#message').textContent.includes('annulé'));
  await cancelPage.goto(origin + '/remise?lang=fr#case=' + cancelled.caseId);
  await cancelPage.locator('#new-code-block').waitFor();
  assert.equal(await cancelPage.locator('#new-code-storage').isChecked(), false);
  assert.equal(await cancelPage.locator('#new-code-share').count(), 0);
  const beforeConsent = cancelPage.url();
  await cancelPage.locator('#create-new-code').click();
  await cancelPage.waitForTimeout(300);
  assert.equal(cancelPage.url(), beforeConsent);
  assert.match(await cancelPage.locator('#new-code-message').innerText(), /consentement/);
  await cancelPage.locator('#new-code-storage').check();
  await cancelPage.locator('#create-new-code').click();
  await cancelPage.waitForURL((url) => /#case=[a-f0-9]{64}$/.test(url.hash));
  await cancelPage.locator('#patient-details').waitFor();
  assert.equal(await cancelPage.locator('#new-code-block').isVisible(), false);
  assert.equal(await cancelPage.locator('#qr-actions').isVisible(), true);
  assert.equal(await cancelPage.locator('#replacement').isVisible(), true);
  assert.match(await cancelPage.locator('#replacement-link').getAttribute('href'), /#r=[a-f0-9]{64}$/);
  await cancelContext.close();

  // 6. A delay on archive must never leak the previous case into the newly opened one.
  const raceOwner = cookieFrom(await api('session', {}));
  const raceA = await newRequestWith(raceOwner, form('Fictional race A'));
  const raceB = await newRequestWith(raceOwner, form('Fictional race B'));
  const raceContext = await context();
  await raceContext.addCookies([{ name: '__Host-ps_consultation_owner', value: valueOf(raceOwner), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const racePage = await openCase(raceContext, raceA);
  delayPath = '/handoff/archive';
  await racePage.locator('#revoke').click();
  await racePage.waitForTimeout(100);
  await racePage.evaluate((hash) => { location.hash = hash; }, '#case=' + raceB.caseId);
  await racePage.locator('#patient-details').waitFor();
  await racePage.waitForTimeout(800);
  assert.equal(new URL(racePage.url()).hash, '');
  assert.match(await racePage.locator('#answers').innerText(), /Fictional race B/);
  assert.doesNotMatch(await racePage.locator('#answers').innerText(), /Fictional race A/);
  assert.equal(await racePage.locator('#new-code-block').isVisible(), false);
  delayPath = '';
  await raceContext.close();

  // 7. A browser that blocks notifications shows no "Alertes bloquées" clutter in the tracking card.
  const blocked = await newRequest(form('Fictional blocked-notification reason'));
  const blockedContext = await context(undefined, { notifyDenied: true });
  await blockedContext.addCookies([{ name: '__Host-ps_consultation_owner', value: blocked.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const blockedPage = await openCase(blockedContext, blocked);
  assert.equal(await blockedPage.locator('#patient-tracking-card').isVisible(), true);
  assert.equal(await blockedPage.locator('#patient-notify-box').isVisible(), false);
  assert.doesNotMatch(await blockedPage.locator('body').innerText(), /Alertes bloquées/);
  await blockedContext.close();

  // 8. Post-claim addendum is visible to the patient and to the claiming pharmacy.
  const claimed = await newRequest(form('Fictional claimed reason'));
  const began = await (await api('pharmacy-start', { phone: '5141111111', flow: 'signup' })).json();
  const staffCookie = cookieFrom(await api('pharmacy-verify', { challenge: began.challenge, code: await fixtureOtp(derivationKey, began.challenge), authorized: true }));
  const terms = await (await api('pharmacy-terms', null, staffCookie)).json();
  assert.equal((await api('pharmacy-settings', { callbacks: false, accept: terms.hash }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-claim', { ref: claimed.ref, confirm: true }, staffCookie)).status, 200);
  assert.equal((await api('addendum', { ref: claimed.ref, text: 'Fictional dated addition' }, claimed.owner)).status, 200);

  const claimedEditContext = await context();
  await claimedEditContext.addCookies([{ name: '__Host-ps_consultation_owner', value: claimed.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const claimedEditPage = await claimedEditContext.newPage();
  await claimedEditPage.goto(origin + '/formulaire?lang=fr&modifier=' + claimed.caseId);
  await claimedEditPage.waitForFunction(() => document.querySelector('#edit-notice').textContent.includes('reçue par la pharmacie'));
  assert.equal(await claimedEditPage.locator('#public-reason').inputValue(), '');
  await claimedEditContext.close();

  const staffContext = await context();
  await staffContext.addCookies([
    { name: '__Host-ps_consultation_owner', value: claimed.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
    { name: '__Host-ps_consultation_staff', value: valueOf(staffCookie), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
  ]);
  const patientView = await openCase(staffContext, claimed);
  await patientView.locator('#claimed-notice').waitFor();
  assert.equal(await patientView.locator('#claimed-notice').isVisible(), true);
  assert.match(await patientView.locator('#addenda').innerText(), /Fictional dated addition/);
  assert.equal(await patientView.locator('#edit-answers').isVisible(), false);
  assert.equal(await patientView.locator('#qr-actions').isVisible(), false);
  assert.equal(await patientView.locator('#addendum-block').isVisible(), true);
  await patientView.close();

  const dashboard = await staffContext.newPage();
  await dashboard.goto(origin + '/tableau');
  await dashboard.locator('#dashboard').waitFor();
  await dashboard.locator('button[data-panel="cases"]').click();
  await dashboard.locator('#case-list button').first().click();
  await dashboard.locator('#case-answers').waitFor();
  assert.match(await dashboard.locator('#case-answers').innerText(), /ABCD 9503 1500/);
  assert.match(await dashboard.locator('#case-addenda').innerText(), /Fictional dated addition/);
  // The per-case appointment controls were removed from the Phase-2 dossier; scheduling lives in
  // the separate calendar panel, so only the retained case summary is asserted here.
  await staffContext.close();

  // 9. A completed (done) dossier keeps the six-step progress, print/PDF and copy-summary actions,
  // the access note and the email receipt. An intermediate pharmacy update reaches an open
  // /remise#case= page through the live poller, without a reload.
  const completedForm = form('Fictional completed reason');
  completedForm.identity = { ...completedForm.identity, email: 'invented@example.invalid' };
  const completed = await newRequest(completedForm);
  assert.equal((await api('pharmacy-claim', { ref: completed.ref, confirm: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-clinical', {
    id: completed.caseId,
    intervention: { actType: 'consultation', patientSummary: 'Fictional completed patient summary' },
  }, staffCookie)).status, 200);

  const completedContext = await context({ width: 390, height: 844 });
  await completedContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await completedContext.addCookies([
    { name: '__Host-ps_consultation_owner', value: completed.ownerToken, domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
    { name: '__Host-ps_consultation_staff', value: valueOf(staffCookie), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
  ]);
  const completedPage = await openCase(completedContext, completed);
  const progress = completedPage.locator('#patient-progress-list');
  assert.equal(await progress.locator('.step-node').count(), 6);
  assert.deepEqual(await progress.locator('.step-caption').allInnerTexts(),
    ['Formulaire envoyé', 'Vérification équipe', 'Évaluation pharmacien', 'Intervention pharmacien', 'Suivi(s)', 'Terminée']);
  const stepState = (index) => progress.locator(`li:nth-child(${index})`).getAttribute('data-state');
  assert.notEqual(await stepState(3), 'done');
  assert.notEqual(await stepState(5), 'done');

  // Three pharmacy updates land in the same polling cycle: the open page follows along by itself.
  assert.equal((await api('pharmacy-case-meta', { id: completed.caseId, step: 'tech_confirmed', done: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-meta', { id: completed.caseId, step: 'pharmacist_eval', done: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-clinical', { id: completed.caseId, noFollowUpRequired: true }, staffCookie)).status, 200);
  await completedPage.waitForFunction(() => {
    const items = document.querySelectorAll('#patient-progress-list li');
    return items[1]?.dataset.state === 'done' && items[2]?.dataset.state === 'done'
      && items[4]?.dataset.state === 'done';
  }, null, { timeout: 25_000 });

  assert.equal((await api('pharmacy-state', { id: completed.caseId, status: 'done' }, staffCookie)).status, 200);
  await completedPage.goto(origin + '/remise?lang=fr#case=' + completed.caseId);
  await completedPage.locator('#completed-access-note').waitFor({ state: 'visible' });
  assert.match(await completedPage.locator('#completed-access-note').innerText(), /reste accessible/i);
  assert.equal(await progress.locator('.step-node').count(), 6);
  assert.equal(await progress.locator('li[data-state="done"]').count(), 6);
  assert.equal(await progress.locator('li[data-state="current"]').count(), 0);

  assert.equal(await completedPage.locator('#intervention-summary-block').isVisible(), true);
  assert.equal(await completedPage.locator('#print-patient-summary').isVisible(), true);
  assert.equal((await completedPage.locator('#print-patient-summary').innerText()).trim(), 'Imprimer / PDF');
  assert.equal(await completedPage.locator('#copy-patient-summary').isVisible(), true);
  assert.equal((await completedPage.locator('#copy-patient-summary').innerText()).trim(), 'Copier le résumé');
  await completedPage.locator('#copy-patient-summary').click();
  await completedPage.waitForFunction(() =>
    document.querySelector('#copy-patient-summary-status')?.textContent.trim().length > 0);
  assert.match(await completedPage.locator('#copy-patient-summary-status').innerText(), /Résumé copié/);
  assert.equal(await completedPage.locator('#email-receipt-box').isVisible(), true);
  assert.equal((await completedPage.locator('#email-receipt-btn').innerText()).trim(), 'Recevoir ce lien par courriel');
  await completedContext.close();

  assert.deepEqual(errors, []);
  console.log('PASS S4 drafts, demandes, case edit/delete, renewal, claim, addendum and completed dossier');
} finally {
  await browser.close();
  await runner.mf.dispose();
  await fs.rm(dir, { recursive: true, force: true });
}
