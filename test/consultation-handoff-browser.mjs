import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { buildPages, CSP } from '../scripts/build-pages.mjs';
import { consultationWorker, derivationKey, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

const runner = await consultationWorker();
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'consultation-browser-'));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
const out = buildPages({ outDir: path.join(dir, 'dist') });
const errors = [];
let dropReplacement = false;

const api = (action, body, cookie) => runner.proxy(new Request(origin + prefix + action, {
  method: body ? 'POST' : 'GET',
  headers: { ...(body && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }) },
  body: body ? JSON.stringify(body) : undefined,
}));
const cookieFrom = (response) => response.headers.get('set-cookie').split(';')[0];
const valueOf = (cookie) => cookie.split('=')[1];

async function context(viewport) {
  const session = await browser.newContext({ viewport });
  session.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  await session.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const isAiProxy = url.origin === 'https://api.pharmasoins.ca' && url.pathname.startsWith('/api/ai/');
    assert.ok(url.origin === origin || isAiProxy, `no third-party requests: ${url.origin}`);
    if (isAiProxy) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'AI_CANADA_UNAVAILABLE' }) });
    if (url.pathname.startsWith('/relay/v1/handoff/') || url.pathname === '/relay/v1/client-config') {
      const result = await runner.proxy(new Request(url, {
        method: req.method(), headers: await req.allHeaders(), body: req.postData() || undefined,
      }));
      if (dropReplacement && url.pathname.endsWith('/handoff/replace') && result.status === 201) {
        dropReplacement = false;
        await result.arrayBuffer();
        return route.abort('failed');
      }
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

try {
  await runner.set({ CONSULTATION_MODE: 'off' });
  const closed = await context({ width: 390, height: 844 });
  const gate = await closed.newPage();
  await gate.goto(origin + '/formulaire');
  await gate.waitForLoadState('networkidle');
  assert.equal(await gate.locator('#view-closed').isVisible(), false);
  assert.equal(await gate.locator('#view-form').isVisible(), true);
  assert.equal(await gate.locator('#view-lookup').isVisible(), false);
  await closed.close();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const owner = await context(viewport);
    const page = await owner.newPage();
    await page.goto(origin + '/patient.html');
    await page.evaluate(() => localStorage.setItem('aipharmagent.intake.lang', 'it'));
    await page.getByRole('link', { name: 'Remplir le formulaire' }).click();
    await page.locator('#public-reason').waitFor();
    assert.equal(await page.locator('#lang').inputValue(), 'fr');
    assert.equal(await page.locator('#lang option').count(), 8);
    assert.equal(await page.locator('#view-lookup').isVisible(), false);
    assert.equal(await page.locator('#intent-field').isHidden(), true);
    assert.equal(await page.locator('#public-intent').count(), 0);
    assert.equal(await page.locator('#handoff-callback-btn').isVisible(), false);
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#public-reason').getAttribute('aria-invalid'), 'true');
    await page.locator('#public-reason').fill('Fictional example');
    await page.locator('.category-card[data-category="voyage"]').click();
    assert.equal(await page.locator('.category-card[data-category="voyage"]').getAttribute('aria-checked'), 'true');
    await page.locator('#lang').selectOption('zh-Hant');
    await page.waitForFunction(() => document.documentElement.lang === 'zh-Hant');
    assert.equal(await page.locator('#public-reason').inputValue(), 'Fictional example');
    assert.equal(await page.locator('.category-card[data-category="voyage"]').getAttribute('aria-checked'), 'true');
    await page.locator('#lang').selectOption('fr');
    await page.waitForFunction(() => document.documentElement.lang === 'fr');
    assert.equal(await page.locator('.category-card[data-category="voyage"]').getAttribute('aria-checked'), 'true');
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#private-firstName').waitFor();
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#private-firstName').getAttribute('aria-invalid'), 'true');
    await page.locator('#private-firstName').fill('Fictional');
    await page.locator('#private-lastName').fill('Browser');
    await page.locator('#private-phone').fill('5145550199');
    await page.locator('#private-ramq').fill('ABCD95031500');
    await page.locator('#private-sex button[data-value="female"]').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-review').waitFor();
    assert.equal(await page.locator('#stage-review-title').innerText(), 'Révision');
    assert.match(await page.locator('#review-summary').innerText(), /Fictional/);
    assert.match(await page.locator('#review-summary').innerText(), /Browser/);
    assert.equal(await page.locator('#handoff-callback-btn').isVisible(), false);
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true, 'privacy consent is required');
    await page.locator('#patient-privacy-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), false);
    assert.equal(await page.locator('#handoff-submit').isVisible(), true);
    // Two tabs start with no owner cookie, then submit different requests together.
    const sibling = await owner.newPage();
    await sibling.goto(origin + '/formulaire?lang=fr');
    await sibling.locator('#public-reason').fill('Fictional sibling request');
    await sibling.locator('#stage-next').click();
    await sibling.locator('#stage-next').click();
    await sibling.locator('#stage-next').click();
    await sibling.locator('#private-firstName').fill('Fictional');
    await sibling.locator('#private-lastName').fill('Second Tab');
    await sibling.locator('#private-phone').fill('5145550199');
    await sibling.locator('#private-ramq').fill('ABCD95031500');
    await sibling.locator('#private-sex button[data-value="female"]').click();
    await sibling.locator('#stage-next').click();
    await sibling.locator('#patient-privacy-consent').check();
    const receipts = await Promise.all([page, sibling].map(async (tab) => {
      const [response] = await Promise.all([
        tab.waitForResponse((res) => res.url().endsWith('/handoff/requests')), tab.locator('#handoff-submit').click(),
      ]);
      return response.status();
    }));
    assert.deepEqual(receipts, [201, 201]);
    await sibling.locator('#receipt-view').click();
    await sibling.locator('#patient-details').waitFor();
    assert.match(await sibling.locator('#answers').innerText(), /Fictional sibling request/);
    await sibling.close();
    await page.locator('#handoff-link').waitFor();
    for (const id of ['handoff-qr-notice', 'handoff-code-notice', 'open-receipt-followup', 'receipt-home']) {
      assert.equal(await page.locator(`#${id}`).count(), 0, id);
    }
    assert.equal(await page.locator('#handoff-link-label').isVisible(), true);
    assert.equal((await page.locator('#handoff-link-label').textContent()).trim(), 'Lien pour accéder à votre formulaire :');
    assert.equal(await page.locator('#receipt-patient-actions').isVisible(), true);
    assert.match(await page.locator('#receipt-edit').getAttribute('href'), /^\/formulaire\?modifier=[a-f0-9]{64}$/);
    const href = await page.locator('#handoff-link').getAttribute('href');
    const qr = PNG.sync.read(await page.locator('#handoff-qr').screenshot());
    assert.equal(jsQR(new Uint8ClampedArray(qr.data), qr.width, qr.height)?.data, href);
    assert.match(href, /^https:\/\/pharmasoins\.ca\/remise#r=[a-f0-9]{64}$/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);

    const visitor = await context(viewport);
    const scan = await visitor.newPage();
    await scan.goto(href);
    await scan.locator('#apercu-panel').waitFor({ state: 'visible' });
    const apercu = await scan.locator('#apercu-panel').innerText();
    assert.match(apercu, /Fictional example/);
    assert.doesNotMatch(apercu, /5145550199|514-555-0199|ABCD95031500/);
    assert.equal(await scan.locator('#answers').isVisible(), false);
    assert.equal(await scan.locator('#apercu-signup').isVisible(), true);
    await scan.locator('#apercu-signin').click();
    await scan.waitForURL((url) => url.pathname === '/connexion');
    assert.equal(await scan.locator('#connexion-pending').isVisible(), true);
    assert.equal(await scan.locator('#answers').count(), 0);
    await visitor.close();

    const caseHref = await page.locator('#receipt-view').getAttribute('href');
    await page.goto(origin + caseHref);
    await page.locator('#patient-details').waitFor();
    assert.match(await page.locator('#answers').innerText(), /Fictional example/);
    assert.match(await page.locator('#answers').innerText(), /Pr\u00e9vention/);
    assert.match(await page.locator('#answers').innerText(), /ABCD •••• 1500/);
    assert.doesNotMatch(await page.locator('#answers').innerText(), /ABCD95031500/);
    // Identity is masked on the reopenable tracking view.
    assert.doesNotMatch(await page.locator('#answers').innerText(), /15 mars 1995|1995-03-15/);
    assert.doesNotMatch(await page.locator('#answers').innerText(), /Fictional Browser|5145550199|514-555-0199/);
    assert.match(await page.locator('#answers').innerText(), /F••••/);
    assert.match(await page.locator('#answers').innerText(), /B••••/);
    assert.match(await page.locator('#answers').innerText(), /\(•••\) •••-••99/);
    // One availability line, a clean stepper and no duplicate notices.
    assert.equal(await page.locator('#qr-validity').isVisible(), true);
    assert.match(await page.locator('#qr-validity').innerText(), /48 h/);
    for (const id of ['code-notice', 'replacement-note', 'saved-link']) {
      assert.equal(await page.locator(`#${id}`).count(), 0, id);
    }
    assert.equal(await page.locator('#patient-progress-list .step-node').count(), 6);
    assert.deepEqual(await page.locator('#patient-progress-list .step-caption').allInnerTexts(),
      ['Formulaire envoyé', 'Vérification équipe', 'Évaluation pharmacien', 'Intervention pharmacien', 'Suivi(s)', 'Terminée']);
    assert.equal(await page.locator('#patient-progress-list li[data-state="current"]').count(), 1);
    assert.doesNotMatch(await page.locator('body').innerText(), /Alertes bloquées/);
    assert.match(await page.locator('#prepared-status').innerText(), /Préparée/);
    dropReplacement = true;
    const oldRef = new URL(href).hash.slice(3);
    await page.locator('#replace').click();
    await page.waitForFunction(() => document.querySelector('#message').textContent.length > 0);
    const staleStatus = await page.evaluate(async (ref) => {
      const response = await fetch('/relay/v1/handoff/patient', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref }),
      });
      return response.status;
    }, oldRef);
    assert.equal(staleStatus, 403);
    await page.goto(origin + caseHref);
    await page.locator('#patient-details').waitFor();
    const newHref = await page.locator('#replacement-link').getAttribute('href');
    assert.notEqual(newHref, href);
    await page.locator('#revoke').click();
    await page.locator('#patient-details').waitFor({ state: 'hidden' });
    const stale = await owner.newPage();
    await stale.goto(origin + '/invitation');
    await stale.locator('#open-standalone').waitFor();
    assert.equal(await stale.locator('#open-standalone').getAttribute('href'), '/formulaire?lang=fr');
    await owner.close();
    console.log('PASS standalone intake and scanned QR at ' + viewport.width + 'px');
  }

  // 3. A claimed /remise#case= dossier has six progress steps, follows a live pharmacy update
  // without a reload, and a completed (done) file keeps print/PDF, copy summary, the access note
  // and the email receipt.
  const began = await (await api('pharmacy-start', { phone: '5141111111', flow: 'signup' })).json();
  const staffCookie = cookieFrom(await api('pharmacy-verify', {
    challenge: began.challenge, code: await fixtureOtp(derivationKey, began.challenge), authorized: true,
  }));
  const terms = await (await api('pharmacy-terms', null, staffCookie)).json();
  assert.equal((await api('pharmacy-settings', { callbacks: false, accept: terms.hash }, staffCookie)).status, 200);

  const ownerCookie = cookieFrom(await api('session', {}));
  const created = await (await api('requests', {
    attempt: randomBytes(32).toString('hex'), locale: 'fr', intent: null, storageConsent: true,
    identity: {
      firstName: 'Fictional', lastName: 'Completed', sex: 'female', phone: '5145550199',
      ramq: 'ABCD95031500', dateOfBirth: '1995-03-15', email: 'invented@example.invalid',
    },
    answers: { reason: 'Fictional completed reason' },
  }, ownerCookie)).json();
  assert.ok(created.ok, JSON.stringify(created));
  assert.equal((await api('pharmacy-claim', { ref: created.ref, confirm: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-clinical', {
    id: created.caseId,
    intervention: { actType: 'consultation', patientSummary: 'Fictional completed patient summary' },
  }, staffCookie)).status, 200);

  const completedContext = await context({ width: 390, height: 844 });
  await completedContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await completedContext.addCookies([
    { name: '__Host-ps_consultation_owner', value: valueOf(ownerCookie), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
    { name: '__Host-ps_consultation_staff', value: valueOf(staffCookie), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
  ]);
  const completedPage = await completedContext.newPage();
  await completedPage.goto(origin + '/remise?lang=fr#case=' + created.caseId);
  await completedPage.locator('#patient-details').waitFor();
  const progress = completedPage.locator('#patient-progress-list');
  assert.equal(await progress.locator('.step-node').count(), 6);
  assert.deepEqual(await progress.locator('.step-caption').allInnerTexts(),
    ['Formulaire envoyé', 'Vérification équipe', 'Évaluation pharmacien', 'Intervention pharmacien', 'Suivi(s)', 'Terminée']);

  // Three updates arrive in one polling cycle; the already-open page must reflect them by itself.
  assert.equal((await api('pharmacy-case-meta', { id: created.caseId, step: 'tech_confirmed', done: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-meta', { id: created.caseId, step: 'pharmacist_eval', done: true }, staffCookie)).status, 200);
  assert.equal((await api('pharmacy-case-clinical', { id: created.caseId, noFollowUpRequired: true }, staffCookie)).status, 200);
  await completedPage.waitForFunction(() => {
    const items = document.querySelectorAll('#patient-progress-list li');
    return items[1]?.dataset.state === 'done' && items[2]?.dataset.state === 'done'
      && items[4]?.dataset.state === 'done';
  }, null, { timeout: 25_000 });

  assert.equal((await api('pharmacy-state', { id: created.caseId, status: 'done' }, staffCookie)).status, 200);
  await completedPage.goto(origin + '/remise?lang=fr#case=' + created.caseId);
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
  console.log('PASS six-step live tracking and completed dossier actions');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await runner.mf.dispose();
  await fs.rm(dir, { recursive: true, force: true });
}
