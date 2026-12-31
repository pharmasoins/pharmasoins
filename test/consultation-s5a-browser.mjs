import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildPages, CSP } from '../scripts/build-pages.mjs';
import { onRequest as onAiAnalyze } from '../functions/api/ai/analyze.js';
import { onRequest as onAiAssist } from '../functions/api/ai/assist.js';
import { encodePinQr } from '../clinical/shared/vault-crypto.mjs';
import { consultationWorker, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

const runner = await consultationWorker();
await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', LOCAL_PREVIEW_DEMO_PHONES: '5145550199' });
const SECRET = 'a'.repeat(64);
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'consultation-s5a-browser-'));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
const out = buildPages({ outDir: path.join(dir, 'dist') });
const errors = [];
const translationPayloads = [];
let lastChallenge = null;

const ADDRESS_STUB = {
  ok: true,
  address: {
    street: '1234 Rue Sainte-Catherine Ouest',
    city: 'Montréal',
    province: 'QC',
    postalCode: 'H3G 1P1',
  },
  place: { name: 'Pharmacie Fictive Stub', formattedPhone: '514 555-0199' },
};

async function context(viewport = { width: 1440, height: 900 }) {
  const session = await browser.newContext({ viewport });
  session.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  await session.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isAiProxy = url.origin === 'https://api.pharmasoins.ca' && url.pathname.startsWith('/api/ai/');
    if (url.origin !== origin && !isAiProxy) throw new Error(`third-party request: ${url.origin}${url.pathname}`);
    if (url.pathname === '/api/ai/assist' || url.pathname === '/api/ai/analyze') {
      const rawBody = request.postData() || '';
      const fn = url.pathname === '/api/ai/assist' ? onAiAssist : onAiAnalyze;
      const localUrl = isAiProxy ? `${origin}${url.pathname}${url.search}` : request.url();
      const result = await fn({
        request: new Request(localUrl, { method: request.method(), headers: await request.allHeaders(), body: rawBody || undefined }),
        env: {},
      });
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    if (url.pathname.endsWith('/ai-translate') || url.pathname === '/api/ai/translate') {
      translationPayloads.push(request.postData() || '');
    }
    if (url.pathname === '/relay/v1/handoff/pharmacy-address-search') {
      const body = JSON.parse(request.postData() || '{}');
      const query = String(body.query ?? '').trim();
      return route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          ok: true,
          suggestions: query.length >= 3
            ? [{ placeId: 'stub-addr-1', text: `${query} — 1234 Rue Sainte-Catherine Ouest, Montréal, QC H3G 1P1` }]
            : [],
        }),
      });
    }
    if (url.pathname === '/relay/v1/handoff/pharmacy-address-detail') {
      return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(ADDRESS_STUB) });
    }
    if (url.pathname.startsWith('/relay/v1/handoff/') || url.pathname === '/relay/v1/client-config') {
      const result = await runner.proxy(new Request(url, {
        method: request.method(), headers: await request.allHeaders(), body: request.postData() || undefined,
      }));
      if (url.pathname.endsWith('/handoff/pharmacy-start')) {
        const body = await result.clone().json().catch(() => null);
        if (body?.challenge) lastChallenge = body.challenge;
      }
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    const requested = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(out, path.extname(requested) ? requested : requested + '.html');
    try {
      const body = await fs.readFile(file);
      const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' }[path.extname(file)] || 'application/octet-stream';
      return route.fulfill({ body, contentType: type + '; charset=utf-8', headers: { 'content-security-policy': CSP } });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return route.fulfill({ status: 404 });
    }
  });
  return session;
}

const api = (action, body, cookie) => runner.proxy(new Request(origin + (action.startsWith('/relay/v1/') ? action : prefix + action), {
  method: body ? 'POST' : 'GET',
  headers: { ...(body && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }) },
  body: body ? JSON.stringify(body) : undefined,
}));
const cookieFrom = (response) => response.headers.get('set-cookie').split(';')[0];
const valueOf = (cookie) => cookie.split('=')[1];
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');

function form() {
  return {
    attempt: hex(), locale: 'fr', intent: 'prevention', storageConsent: true,
    identity: { firstName: 'Fictional', lastName: 'Secret', phone: '5145550199', ramq: 'ABCD95031500', sex: 'male', dateOfBirth: '1995-03-15' },
    answers: { reason: 'Fictional secret reason', course: 'sudden', intensity: 7 },
  };
}

try {
  const owner = cookieFrom(await api('session', {}));
  const created = await (await api('requests', form(), owner)).json();
  assert.equal(created.ok, true);

  // 1. The owner case view auto-loads on #case= and shows the active QR with no choice buttons.
  const ownerContext = await context({ width: 390, height: 844 });
  await ownerContext.addCookies([{ name: '__Host-ps_consultation_owner', value: valueOf(owner), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ownerContext.newPage();
  await page.goto(origin + '/remise?lang=fr#case=' + created.caseId);
  await page.locator('#patient-details').waitFor();
  assert.equal(await page.locator('#choices').count(), 0);
  assert.equal(await page.locator('#preview').count(), 0);
  assert.equal(await page.locator('#replacement').isVisible(), true);
  assert.match(await page.locator('#replacement-link').getAttribute('href'), /#r=[a-f0-9]{64}$/);
  assert.equal(await page.locator('#new-code-share').count(), 0);
  // Replacing keeps the owner on #case= so a refresh cannot fall into the scan-only login route.
  const beforeReplace = await page.locator('#replacement-link').getAttribute('href');
  await page.locator('#replace').click();
  await page.waitForFunction((previous) => document.querySelector('#replacement-link').getAttribute('href') !== previous, beforeReplace);
  assert.match(page.url(), /#case=[a-f0-9]{64}$/);
  await page.reload();
  await page.locator('#patient-details').waitFor();
  await ownerContext.close();

  // 2. A signed-out QR scan displays the read-only non-PII apercu before letting the pharmacy sign in or sign up.
  const guestReq = await (await api('requests', form(), owner)).json();
  assert.equal(guestReq.ok, true);
  const guestContext = await context({ width: 1440, height: 900 });
  const guest = await guestContext.newPage();
  await guest.goto(origin + '/remise?lang=fr#r=' + guestReq.ref);
  await guest.locator('#apercu-panel').waitFor({ state: 'visible' });
  const apercuText = await guest.locator('#apercu-panel').innerText();
  assert.match(apercuText, /Fictional secret reason/);
  assert.match(apercuText, /7 \/ 10/);
  assert.doesNotMatch(apercuText, /5145550199|514-555-0199|ABCD95031500|Fictional Secret\b/);
  assert.equal(await guest.locator('#apercu-signup').isVisible(), true);
  await guest.locator('#apercu-signin').click();
  await guest.waitForURL((url) => url.pathname === '/connexion');
  await guest.locator('#connexion-pending').waitFor({ state: 'visible' });
  await guestContext.close();

  // 2b. Signed-out PSQ1: PIN-QR scan still offers the #apercu-pin-box preview when pharmacy-config is 200.
  const pinQr = await encodePinQr(form(), { pin: 'vital-dioxyde-effigie-enzyme' });
  const pinGuestContext = await context({ width: 1440, height: 900 });
  const pinGuest = await pinGuestContext.newPage();
  await pinGuest.goto(origin + '/remise?lang=fr#q=' + encodeURIComponent(pinQr.payload));
  await pinGuest.locator('#apercu-panel').waitFor({ state: 'visible' });
  assert.equal(new URL(pinGuest.url()).pathname, '/remise');
  await pinGuest.locator('#apercu-pin-box').waitFor({ state: 'visible' });
  await pinGuest.locator('#apercu-pin-input').fill('sable-avion-rouge-lune');
  await pinGuest.locator('#apercu-pin-unlock').click();
  await pinGuest.waitForFunction(() => /invalide/i.test(document.getElementById('apercu-pin-status')?.textContent ?? ''));
  await pinGuest.locator('#apercu-pin-input').fill('vital-dioxyde-effigie-enzyme');
  assert.equal(await pinGuest.locator('#apercu-pin-input').inputValue(), 'vital-dioxyde-effigie-enzyme');
  await pinGuest.locator('#apercu-pin-input').press('Enter');
  await pinGuest.locator('#apercu-answers').waitFor({ state: 'visible' });
  const pinApercu = await pinGuest.locator('#apercu-panel').innerText();
  assert.match(pinApercu, /Fictional secret reason/);
  assert.match(pinApercu, /7 \/ 10/);
  assert.doesNotMatch(pinApercu, /5145550199|514-555-0199|ABCD95031500|Fictional Secret\b/);
  await pinGuest.locator('#apercu-signin').click();
  await pinGuest.waitForURL((url) => url.pathname === '/connexion');
  await pinGuest.locator('#connexion-pending').waitFor({ state: 'visible' });
  await pinGuestContext.close();

  // 3. Simplified email-only registration + confirmation link, plus fixture pharmacy seed for phone sign-in.
  const registerContext = await context({ width: 390, height: 844 });
  const register = await registerContext.newPage();
  await register.goto(origin + '/inscription');
  await register.locator('#register-form').waitFor();
  await register.locator('#register-trust-banner').waitFor({ state: 'visible' });
  assert.match(await register.locator('#register-trust-banner').innerText(), /Sécurité clinique|gratuit|open source/i);
  assert.equal((await register.locator('label[for="r-email"]').innerText()).trim(), 'Courriel *');
  assert.doesNotMatch(await register.locator('#register-form').innerText(), /Courriel professionnel/i);
  assert.match(await register.locator('.register-password .hint').innerText(), /majuscule[\s\S]*chiffre[\s\S]*symbole/i);
  for (const id of ['r-name', 'r-address', 'r-phone', 'r-fax']) {
    assert.equal(await register.locator(`#${id}`).isVisible(), true, `${id} should be optional and visible`);
    assert.equal(await register.locator(`#${id}`).getAttribute('required'), null, `${id} should stay optional`);
  }
  assert.doesNotMatch(await register.locator('body').innerText(), /Version active/i);
  await register.locator('#r-email').fill('fictional.email@example.invalid');
  await register.locator('#r-password').fill('Fictional-Pass-2026!');
  await register.locator('#r-password-confirm').fill('Fictional-Pass-2026!');
  // The Places stub fills the optional coordinates and prefills the pharmacy name/phone.
  await register.locator('#r-address').fill('1234 Rue Sainte');
  await register.locator('#r-address-suggestions li').first().waitFor({ state: 'visible' });
  await register.locator('#r-address-suggestions li').first().click();
  await register.waitForFunction(() => (document.getElementById('r-address')?.value ?? '').includes('1234 Rue Sainte-Catherine Ouest')
    && (document.getElementById('r-name')?.value ?? '') === 'Pharmacie Fictive Stub'
    && /514\D*555\D*0199/.test(document.getElementById('r-phone')?.value ?? ''));
  assert.match(await register.locator('#r-address').inputValue(), /1234 Rue Sainte-Catherine Ouest, Montréal, QC H3G 1P1/);
  assert.equal(await register.locator('#r-name').inputValue(), 'Pharmacie Fictive Stub');
  assert.match(await register.locator('#r-phone').inputValue(), /514\D*555\D*0199/);
  await register.locator('#r-fax').fill('5145550198');
  await register.locator('#r-terms').check();
  await register.locator('#register-submit').click();
  await register.locator('#register-email-sent').waitFor({ state: 'visible' });
  assert.match(await register.locator('#email-sent-desc').innerText(), /fictional\.email@example\.invalid/);
  await register.locator('#dev-confirm-link').click();
  await register.waitForURL((url) => url.pathname === '/tableau');
  await register.locator('#dashboard').waitFor();
  assert.doesNotMatch(await register.locator('body').innerText(), /Version active/i);
  await registerContext.close();

  // Seed legacy phone-verified pharmacy fixture for Section 5 & Section 7 phone+password sign-in tests.
  const startRes = await api('pharmacy-start', {
    phone: '5145550100',
    flow: 'signup',
    channel: 'voice',
    branch: { name: 'Pharmacie Fictive Nord', street: '100 Rue Fictive', city: 'Montréal', province: 'QC', postalCode: 'H2X 1A1' },
    email: 'fictional@example.invalid',
    password: 'Fictional-Pass-2026!',
    applicantName: 'Fictional Applicant',
    authority: true,
    termsVersion: '2026-12-04-v1',
  });
  assert.equal(startRes.status, 200);
  const startJson = await startRes.json();
  const verifyRes = await api('pharmacy-verify', {
    challenge: startJson.challenge,
    code: await fixtureOtp(SECRET, startJson.challenge),
    authorized: true,
  });
  assert.equal(verifyRes.status, 200);

  // 5. Sign-in, unified /tableau overhaul workflow, and a signed-in QR scan land on the tableau claim panel.
  const second = await (await api('requests', form(), owner)).json();
  const signinContext = await context({ width: 1440, height: 900 });
  const signin = await signinContext.newPage();
  await signin.goto(origin + '/connexion');
  await signin.locator('#connexion-form').waitFor();
  await signin.locator('#login-phone').fill('5145550100');
  await signin.locator('#login-password').fill('Fictional-Pass-2026!');
  await signin.locator('#login-submit').click();
  await signin.waitForURL((url) => url.pathname === '/tableau');
  await signin.locator('#dashboard').waitFor();
  assert.equal(await signin.locator('#counter-open').count(), 0);
  assert.equal(await signin.locator('#phone-open').count(), 0);
  assert.equal(await signin.locator('#qr-print-open').isVisible(), true);
  assert.equal(await signin.locator('#assisted-open').isVisible(), true);
  assert.equal(await signin.locator('#qr-print-open').evaluate((el) => el.classList.contains('btn-qr-standout')), true);
  assert.equal(await signin.locator('#assisted-open').evaluate((el) => el.classList.contains('btn-assisted-standout')), true);
  await signin.locator('button[data-panel="patients"]').click();
  await signin.locator('#patients-panel').waitFor({ state: 'visible' });
  await signin.locator('button[data-panel="schedule"]').click();
  assert.equal(await signin.locator('#quick-panel').isVisible(), true);
  assert.equal(await signin.locator('#quick-panel .eyebrow').count(), 0);
  assert.equal(await signin.locator('#open-slot-row').count(), 0);
  assert.equal(await signin.locator('#open-slot-chips').count(), 0);
  assert.equal(await signin.locator('#quick-initials').count(), 0);
  assert.equal(await signin.locator('#quick-manual-details').count(), 0);
  assert.equal(await signin.locator('#quick-patient-name').isVisible(), true);
  assert.equal(await signin.locator('#quick-urgent-toggle').evaluate((node) => node.tagName), 'BUTTON');
  assert.equal(await signin.locator('#quick-urgent-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(await signin.locator('#quick-urgency').inputValue(), 'non-urgent');
  const quickHeaderLayout = await signin.evaluate(() => {
    const titleRect = document.getElementById('quick-title').getBoundingClientRect();
    const urgentRect = document.getElementById('quick-urgent-toggle').getBoundingClientRect();
    const nameRect = document.getElementById('quick-patient-name').getBoundingClientRect();
    const phoneRect = document.getElementById('quick-phone').getBoundingClientRect();
    return {
      titleTop: titleRect.top,
      urgentTop: urgentRect.top,
      urgentRightOfTitle: urgentRect.left > titleRect.right,
      nameTop: nameRect.top,
      phoneTop: phoneRect.top,
      phoneRightOfName: phoneRect.left > nameRect.right,
    };
  });
  assert.ok(Math.abs(quickHeaderLayout.titleTop - quickHeaderLayout.urgentTop) <= 12, 'Urgent toggle aligns on same header line as Nouveau suivi');
  assert.equal(quickHeaderLayout.urgentRightOfTitle, true, 'Urgent toggle sits to the right of Nouveau suivi');
  assert.ok(Math.abs(quickHeaderLayout.nameTop - quickHeaderLayout.phoneTop) <= 8, 'Full name and phone sit on the same row');
  assert.equal(quickHeaderLayout.phoneRightOfName, true, 'Phone sits to the right of Full name');
  assert.equal(await signin.locator('#month-calendar').isVisible(), true);

  // Printable Patient QR dialog + 3 format switches (Papier standard, Étiquette pharmacie, Reçu).
  await signin.locator('#qr-print-open').click();
  await signin.locator('#patient-qr-dialog[open]').waitFor();
  await signin.waitForFunction(() => {
    const c = document.getElementById('patient-qr-canvas');
    return Boolean(c && c.width > 0 && c.height > 0);
  });
  assert.equal(await signin.locator('#patient-qr-sheet').getAttribute('data-print-format'), 'letter');
  assert.match(await signin.locator('#patient-qr-link').getAttribute('href'), /\/formulaire/);
  await signin.locator('#qr-format-group button[data-qr-format="label"]').click();
  assert.equal(await signin.locator('#patient-qr-sheet').getAttribute('data-print-format'), 'label');
  await signin.locator('#qr-format-group button[data-qr-format="receipt"]').click();
  assert.equal(await signin.locator('#patient-qr-sheet').getAttribute('data-print-format'), 'receipt');
  const receiptLabel = await signin.locator('#qr-format-group button[data-qr-format="receipt"]').innerText();
  assert.match(receiptLabel, /Reçu Rx/);
  assert.match(receiptLabel, /80 mm/);
  assert.doesNotMatch(receiptLabel, /Zebra/i);
  await signin.locator('#patient-qr-close').click();
  await signin.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  // Calendar < / > navigation updates and stays on target month.
  const monthBefore = (await signin.locator('#month-title').innerText()).trim();
  await signin.locator('#month-next').click();
  const monthNext = (await signin.locator('#month-title').innerText()).trim();
  assert.notEqual(monthNext, monthBefore);
  await signin.locator('#month-prev').click();
  assert.equal((await signin.locator('#month-title').innerText()).trim(), monthBefore);

  // Mode assisté (RAMQ+phone primary ID, no date/time slot section, red missing validation) -> Consultations.
  await signin.locator('#assisted-open').click();
  await signin.locator('#assisted-dialog[open]').waitFor();
  assert.equal((await signin.locator('#assisted-modal-title').innerText()).trim(), 'Mode assisté');
  assert.equal(await signin.locator('#assisted-date').count(), 0);
  assert.equal(await signin.locator('#assisted-time').count(), 0);
  await signin.locator('#assisted-submit').click();
  await signin.locator('#assisted-missing-alert').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#assisted-ramq').getAttribute('aria-invalid'), 'true');
  assert.equal(await signin.locator('#assisted-phone').getAttribute('aria-invalid'), 'true');
  assert.equal(await signin.locator('#assisted-reason').getAttribute('aria-invalid'), 'true');
  await signin.locator('#assisted-no-ramq').check();
  await signin.locator('#assisted-first-name').fill('Camille');
  await signin.locator('#assisted-last-name').fill('Tableau');
  await signin.locator('#assisted-phone').fill('5145550144');
  assert.equal(await signin.locator('#assisted-phone').inputValue(), '(514) 555-0144');
  await signin.locator('#assisted-sex-pills button[data-assisted-sex="female"]').click();
  assert.equal(await signin.locator('#assisted-sex').inputValue(), 'female');
  await signin.locator('#assisted-dob').fill('1991-04-10');
  await signin.locator('#assisted-extra-id-details summary').click();
  await signin.locator('#assisted-email').fill('camille@example.com');
  await signin.locator('#assisted-address').fill('100 Rue Exemple');
  await signin.locator('#assisted-postal').fill('h2x1y4');
  assert.equal(await signin.locator('#assisted-intent-pills .category-card').count(), 4);
  assert.equal(await signin.locator('#assisted-dictate-btn').count(), 0);
  await signin.locator('#assisted-intent-pills button[data-assisted-intent="consultation"]').click();
  await signin.locator('#assisted-reason').fill('Collecte tableau unifiée');
  await signin.locator('#assisted-product').fill('Acétaminophène');
  assert.equal(await signin.locator('#assisted-product-rec-wrap').isVisible(), true);
  await signin.locator('#assisted-product-rec').fill('Pharmacien');
  assert.equal(await signin.locator('#assisted-onset').count(), 0);
  await signin.locator('#assisted-course').selectOption('progressive');
  await signin.locator('#assisted-symptoms-details summary').click();
  assert.equal(await signin.locator('#assisted-symptoms-details').evaluate((el) => el.open), true);
  await signin.locator('#assisted-intensity').fill('6');
  await signin.locator('#assisted-none-all').click();
  assert.equal(
    await signin.locator('#assisted-triage-grid button[data-val="no"][aria-pressed="true"]').count(),
    6,
  );
  await signin.locator('#assisted-triage-grid [data-triage-key="allergies"] button[data-val="yes"]').click();
  await signin.locator('#assisted-allergies-detail').waitFor({ state: 'visible' });
  await signin.locator('#assisted-allergies-detail').fill('Pénicilline');
  await signin.locator('#assisted-lifestyle-grid [data-triage-key="smoking"] button[data-val="yes"]').click();
  await signin.locator('#assisted-smoking-amount').waitFor({ state: 'visible' });
  await signin.locator('#assisted-smoking-amount').fill('5 cig/jour');
  await signin.locator('#assisted-consent').check();
  // Track AI requests on signin page so we can assert plain-text Tech note makes zero /api/ai/ingest-data calls.
  const signinAiRequests = [];
  signin.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/ai/') || /\/pharmacy-ai-/.test(pathname)) {
      signinAiRequests.push({ path: pathname, body: req.postData() || '' });
    }
  });
  await signin.locator('#assisted-submit').click();
  await signin.locator('#case-detail').waitFor({ state: 'visible' });

  // Section 1: concise SOAP-S narrative + collapsed raw Q&A details.
  await signin.locator('#case-answers .summary-subjective-card').waitFor({ state: 'visible' });
  // The patient surname is a known identifier, so the reason may render it as [REDACTED].
  assert.match(await signin.locator('#case-answers .summary-subjective-text').innerText(), /Collecte (?:tableau|\[REDACTED\]) unifiée|Acétaminophène/i);
  await signin.locator('#case-answers .summary-qa-details').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#case-answers .summary-qa-details').evaluate((el) => el.open), false);

  // Phase 2 dossier: consolidated 5-step workflow rail (Formulaire patient, Tech / ATP, Intervention pharmacien, Suivi, Terminé)
  // and removed legacy documentation/closure/section-intervention/Tech-AI/DKG/NL-follow-up controls.
  assert.equal(await signin.locator('#workflow-progress-list li').count(), 5);
  const railLabels = await signin.evaluate(() => Array.from(document.querySelectorAll('#workflow-progress-list li'))
    .map((li) => li.querySelector('.workflow-step-label')?.childNodes?.[0]?.textContent?.trim() ?? ''));
  assert.deepEqual(railLabels, [
    'Formulaire patient', 'Tech / ATP', 'Intervention pharmacien',
    'Suivi', 'Terminé',
  ]);
  assert.equal(await signin.locator('#workflow-progress-list li[data-state="done"] .workflow-step-sub').count(), 0);
  for (const absentId of ['section-documentation', 'section-closure', 'section-intervention', 'workflow-jump-ai',
    'tech-complements-none-missing', 'patient-link-select', 'ai-plan-details', 'calc-optional-details',
    'tech-ai-guidance', 'ai-dkg-sources-box', 'ai-preview-details', 'case-fu-nl-input', 'case-fu-ai-plan-btn', 'followup-ai-suggest-btn']) {
    assert.equal(await signin.locator(`#${absentId}`).count(), 0, `#${absentId} must be absent`);
  }
  // Right-rail utilities live under the progression list.
  assert.equal(await signin.locator('#workflow-progress-panel #rail-toolbox-btn').count(), 1);
  assert.equal(await signin.locator('#workflow-progress-panel #rail-scroll-top-btn').count(), 1);

  // Section 2 (Tech / ATP): #save-case-note reads "Ajouter" and saves plain text WITHOUT calling AI ingest.
  assert.equal((await signin.locator('#save-case-note').innerText()).trim(), 'Ajouter');
  assert.equal(await signin.locator('#tech-capture-dropzone').count(), 0);
  await signin.locator('#ai-decision-card').waitFor({ state: 'visible' });
  await signin.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  const aiReqCountBeforeNote = signinAiRequests.length;
  await signin.locator('#case-note-input').fill('Patient signale céphalée légère au comptoir.');
  await signin.locator('#save-case-note').click();
  await signin.waitForFunction(() => /Note enregistrée/.test(document.getElementById('tech-ingest-status')?.textContent ?? ''));
  await signin.waitForFunction(() => /céphalée légère/.test(document.getElementById('case-notes-list')?.textContent ?? ''));
  assert.equal(signinAiRequests.length, aiReqCountBeforeNote, 'plain-text note must not call AI endpoints');
  assert.equal(signinAiRequests.some((r) => /ingest-data/.test(r.path)), false);

  // Add Créatinine & HbA1c through structured Laboratoires tab.
  if (!(await signin.locator('#tech-complements-details').evaluate((el) => el.open))) {
    await signin.locator('#tech-complements-summary').click();
  }
  await signin.locator('#collecte-tab-labs').click();
  await signin.locator('#lab-panels button[data-panel="renal"]').click();
  await signin.locator('#lab-panel-body input[aria-label="Valeur Créatinine"]').fill('90');
  await signin.waitForFunction(() => document.getElementById('lab-save-status')?.dataset?.state === 'saved');
  await signin.locator('#lab-panels button[data-panel="diabete"]').click();
  await signin.locator('#lab-panel-body input[aria-label="Valeur HbA1c"]').fill('7.1');
  await signin.waitForFunction(() => document.getElementById('lab-save-status')?.dataset?.state === 'saved');
  await signin.waitForFunction(() => /Créatinine/.test(document.getElementById('labs-list')?.textContent ?? ''));

  assert.equal((await signin.locator('#ai-panel-title').innerText()).trim(), 'Synthèse IA');
  await signin.locator('#pharm-capture-dropzone').waitFor({ state: 'visible' });
  await signin.locator('#pharmacist-reanalyze-btn').waitFor({ state: 'visible' });
  await signin.locator('#ai-decision-card').waitFor({ state: 'visible' });
  assert.doesNotMatch(await signin.locator('body').innerText(), /Sans PII|IA OpenCode Go|Pharmasoins MCP|DKG clinique|Analyse déterministe sans transmission externe/i);
  assert.ok((await signin.locator('#pharm-ai-judgment-disclaimer').innerText()).length < 240, 'AI disclaimer must stay short');
  assert.equal(await signin.locator('#ai-explainer-details').count(), 0);
  assert.equal(
    await signin.evaluate(() => {
      const bar = document.getElementById('ai-engine-meta');
      const disc = document.getElementById('pharm-ai-judgment-disclaimer');
      const btn = document.getElementById('ai-open-settings-btn');
      return Boolean(bar?.classList.contains('ai-footer-bar') && disc && btn && bar.contains(disc) && bar.contains(btn)
        && btn.getBoundingClientRect().left >= disc.getBoundingClientRect().left);
    }),
    true,
    '#pharm-ai-judgment-disclaimer and #ai-open-settings-btn sit in compact .ai-footer-bar',
  );
  await signin.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  assert.equal(
    await signin.evaluate(() => {
      const clarRect = document.querySelector('.pharm-clar-col')?.getBoundingClientRect();
      const evalRect = document.getElementById('eval-assessment')?.getBoundingClientRect();
      const planRect = document.querySelector('.patient-summary-field')?.getBoundingClientRect();
      const claimRect = document.getElementById('ai-claimability-box')?.getBoundingClientRect();
      return Boolean(
        document.querySelector('.pharm-plan-grid')
        && clarRect && evalRect && evalRect.left >= clarRect.right - 2
        && planRect && claimRect && claimRect.left >= planRect.right - 2
      );
    }),
    true,
    'Précisions sits left of Note clinique and Plan patient sits left of Références / Claimability on desktop',
  );

  await signin.locator('#section-pharmacist-eval #intervention-block').waitFor({ state: 'visible' });
  assert.equal((await signin.locator('#intervention-ai-draft-btn').innerText()).trim(), 'Affiner (IA)');
  for (const presentId of ['eval-assessment', 'intervention-patient-summary', 'copy-local-btn', 'copy-ai-btn', 'print-case-btn', 'export-case-pdf-btn', 'ai-preview-btn']) {
    assert.equal(await signin.locator(`#${presentId}`).count(), 1, `#${presentId} must exist`);
  }

  const summaryText = await signin.locator('#case-answers').innerText();
  assert.match(summaryText, /Consultation/);
  assert.match(summaryText, /camille@example\.com/);
  assert.match(summaryText, /100 Rue Exemple, H2X 1Y4/);
  assert.match(summaryText, /Pénicilline/);
  assert.match(summaryText, /5 cig\/jour/);
  assert.equal(await signin.locator('#workflow-progress-list li').count(), 5);
  assert.equal(await signin.locator('#workflow-progress-list button', { hasText: 'Rouvrir' }).count(), 0);
  const railText = await signin.locator('#workflow-progress-list').innerText();
  assert.match(railText, /\bSuivi\b/);
  assert.doesNotMatch(railText, /si requis/);
  await signin.locator('#case-filter-toggle-btn').click();
  assert.equal((await signin.locator('label[for="case-group"]').innerText()).trim(), 'Filtrer');
  assert.equal(await signin.locator('#case-sort').inputValue(), 'urgency');
  await signin.locator('#case-filter-done-btn').click();

  // Urgent toggle + elapsed timer moved into the case detail context actions (top right), not the tech section.
  assert.equal(await signin.locator('#section-tech-intake #case-urgent-toggle').count(), 0);
  assert.equal(await signin.locator('.case-detail-context-actions #case-urgent-toggle').isVisible(), true);
  assert.equal(await signin.locator('.case-detail-context-actions #case-elapsed-timer').isVisible(), true);
  assert.equal(await signin.locator('#case-elapsed-timer').getAttribute('data-stopped'), 'false');
  const urgentTimerStart = await signin.locator('#case-elapsed-timer').innerText();
  await signin.waitForTimeout(1100);
  assert.notEqual(await signin.locator('#case-elapsed-timer').innerText(), urgentTimerStart);
  await signin.locator('#case-urgent-toggle').click();
  await signin.waitForFunction(() => document.getElementById('case-urgent-toggle')?.getAttribute('aria-pressed') === 'true');
  assert.equal((await signin.locator('#case-detail-urgency-badge').innerText()).trim(), 'Urgent');

  assert.equal(await signin.locator('#collecte-tab-vitals').getAttribute('aria-selected'), 'false');
  await signin.locator('#collecte-tab-vitals').click();
  assert.equal(await signin.locator('#collecte-tab-vitals').getAttribute('aria-selected'), 'true');
  assert.equal(await signin.locator('#tech-collecte-pane-vitals').isVisible(), true);
  await signin.locator('#vital-date').fill('2026-12-01');
  await signin.locator('#vital-sbp').fill('128');
  await signin.locator('#vital-dbp').fill('82');
  await signin.locator('#vital-add').click();
  await signin.waitForFunction(() => /128\/82/.test(document.getElementById('vitals-list')?.textContent ?? ''));

  await signin.locator('#eval-ai-generate-btn').click();
  await signin.waitForFunction(() => /S — Subjectif/.test(document.getElementById('eval-assessment')?.value ?? ''));
  const evalDraft = await signin.locator('#eval-assessment').inputValue();
  for (const section of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(evalDraft.includes(section), `structured SOAP note must include ${section}`);
  }
  await signin.waitForFunction(() => (document.getElementById('intervention-patient-summary')?.value ?? '').trim().length > 10);

  await signin.locator('#case-more-actions-summary').click();
  await signin.locator('#ai-preview-btn').click();
  await signin.locator('#ai-preview-dialog[open]').waitFor();
  assert.ok((await signin.locator('#ai-brief-preview').innerText()).length > 20);
  await signin.locator('#ai-preview-close-btn').click();
  await signin.locator('#ai-preview-dialog[open]').waitFor({ state: 'detached' });

  await signin.evaluate(() => {
    window.__origS5aPrint = window.print;
    window.__s5aPrintText = '';
    window.print = () => {
      window.__s5aPrintText = document.getElementById('case-print-sheet')?.innerText ?? '';
    };
  });
  try {
    await signin.locator('#case-more-actions-summary').click();
    await signin.locator('#export-case-pdf-btn').click();
    const s5aPrint = await signin.evaluate(() => window.__s5aPrintText);
    assert.match(s5aPrint, /Pharmacie Fictive Nord/);
    assert.match(s5aPrint, /Collecte .* unifiée/);
    assert.match(s5aPrint, /128\/82/);
    assert.match(s5aPrint, /cr[eé]atinine\s*:\s*90/i);
    assert.match(s5aPrint, /S — Subjectif/);
    assert.match(s5aPrint, /Résumé simplifié pour le patient/);
  } finally {
    await signin.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
      if (window.__origS5aPrint) window.print = window.__origS5aPrint;
      delete window.__origS5aPrint;
      delete window.__s5aPrintText;
    });
  }

  await signin.locator('#intervention-ai-draft-btn').click();
  await signin.waitForFunction(() => /Résumé patient et acte suggérés/.test(document.getElementById('intervention-message')?.textContent ?? ''));

  await signin.locator('#intervention-patient-summary').fill('Conseil patient lecture seule');
  await signin.locator('#intervention-save-btn').click();
  await signin.waitForFunction(() => document.querySelector('#workflow-progress-list li:nth-child(3)')?.getAttribute('data-state') === 'done');

  // Nouveau suivi (RAMQ live-formatted or combined Full name + Phone, clickable/unclickable header Urgent toggle)
  await signin.locator('button[data-panel="schedule"]').click();
  assert.equal(await signin.locator('#quick-rx-ref').count(), 0);
  assert.equal(await signin.locator('#quick-act-type option[value="vaccination"]').count(), 0);
  await signin.locator('#quick-ramq').fill('SUIV90010101');
  assert.equal(await signin.locator('#quick-ramq').inputValue(), 'SUIV 9001 0101');
  await signin.locator('#quick-rx').fill('RX-102');
  await signin.locator('#quick-patient-name').fill('Marc Testeur');
  await signin.locator('#quick-phone').fill('5145550191');
  await signin.locator('#quick-urgent-toggle').click();
  assert.equal(await signin.locator('#quick-urgent-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await signin.locator('#quick-urgency').inputValue(), 'urgent');
  await signin.locator('#quick-urgent-toggle').click();
  assert.equal(await signin.locator('#quick-urgent-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(await signin.locator('#quick-urgency').inputValue(), 'non-urgent');
  await signin.locator('#quick-urgent-toggle').click();
  assert.equal(await signin.locator('#quick-urgent-toggle').getAttribute('aria-pressed'), 'true');
  await signin.locator('#quick-save').click();
  await signin.waitForFunction(() => /Suivi\(s\) planifié\(s\)/.test(document.getElementById('quick-message')?.textContent ?? ''));
  await signin.waitForFunction(() => /Marc Testeur/.test(document.getElementById('schedule-list')?.textContent ?? ''));

  // Full name + Phone alone (no RAMQ, no Rx #) succeeds through splitFullName -> firstName/lastName + phone.
  await signin.locator('#quick-patient-name').fill('Sophie Tremblay');
  await signin.locator('#quick-phone').fill('5145550192');
  await signin.locator('#quick-save').click();
  await signin.waitForFunction(() => /Sophie Tremblay/.test(document.getElementById('schedule-list')?.textContent ?? ''));

  await signin.locator('button[data-panel="settings"]').click();
  await signin.locator('#pharmacy-profile-section').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#settings-panel').isVisible(), true);
  assert.equal(await signin.locator('#opening-hours-section').isVisible(), true);
  assert.equal(await signin.locator('#settings-tab-hours').count(), 0);
  assert.equal(await signin.locator('#settings-tab-storage').isVisible(), false);

  await signin.locator('button[data-settings-tab="stats"]').click();
  await signin.locator('#settings-stats-section').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#pharmacy-profile-section').isVisible(), false);

  await signin.locator('button[data-settings-tab="accueil"]').click();
  await signin.locator('#settings-posters-card').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#settings-qr-dialog #settings-qr-studio').isVisible(), false);
  await signin.locator('#settings-qr-open').click();
  await signin.locator('#settings-qr-dialog[open]').waitFor();
  assert.equal(await signin.locator('#settings-qr-dialog #settings-qr-studio').isVisible(), true);
  await signin.locator('#settings-qr-close').click();
  await signin.locator('#settings-qr-dialog[open]').waitFor({ state: 'detached' });

  await signin.locator('button[data-settings-tab="pharmacy"]').click();
  await signin.locator('#pharmacy-profile-section').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#profile-name').inputValue(), 'Pharmacie Fictive Nord');
  await signin.locator('#profile-name').fill('Pharmacie Fictive Modifiée');
  await signin.locator('#profile-save').click();
  await signin.waitForFunction(() => /enregistrées/i.test(document.getElementById('profile-message')?.textContent ?? ''));

  await signin.locator('#opening-hours-section').waitFor({ state: 'visible' });
  await signin.locator('#hours-slot-minutes').selectOption('45');
  await signin.locator('#opening-hours-grid .hours-row input[type="checkbox"]').first().uncheck();
  assert.equal(await signin.locator('#opening-hours-grid .hours-row input[type="time"]').first().isDisabled(), true);
  await signin.locator('#hours-save').click();
  await signin.waitForFunction(() => /enregistrées/i.test(document.getElementById('hours-message')?.textContent ?? ''));

  // Updating opening hours in Paramètres -> Horaire updates available slots in Nouveau suivi > Heure disponible.
  await signin.locator('button[data-panel="schedule"]').click();
  await signin.locator('#quick-date').fill('2026-12-15');
  await signin.locator('#quick-date').dispatchEvent('change');
  await signin.waitForFunction(() => [...document.querySelectorAll('#quick-time option')].some((opt) => /(?:h\s*|:)45/.test(opt.textContent ?? '')));
  await signin.locator('#quick-date').fill('2026-12-14');
  await signin.locator('#quick-date').dispatchEvent('change');
  await signin.waitForFunction(() => /fermée|closed/i.test(document.getElementById('quick-time')?.options?.[0]?.textContent ?? ''));
  const desktopOverflow = await signin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(desktopOverflow <= 0, `Schedule desktop should not overflow horizontally (got ${desktopOverflow}px)`);

  // Switch dashboard language FR -> EN -> FR and verify both static chrome and dynamic content toggle cleanly.
  await signin.locator('#site-lang-toggle').click();
  await signin.waitForFunction(() => document.documentElement.dataset.siteLang === 'en');
  assert.equal((await signin.locator('button[data-panel="schedule"]').innerText()).trim(), 'Schedule');
  assert.equal((await signin.locator('button[data-panel="tools"]').innerText()).trim(), 'Tools');
  assert.equal(await signin.locator('button[data-panel="settings"]').getAttribute('aria-label'), 'Settings');
  assert.equal(await signin.locator('#toolbox-open').getAttribute('aria-label'), 'Toolbox');
  assert.equal((await signin.locator('#quick-title').innerText()).trim(), 'New follow-up');
  assert.equal((await signin.locator('label[for="quick-patient-name"]').innerText()).trim(), 'Full name');
  assert.equal((await signin.locator('#quick-ai-fill-btn').innerText()).trim(), 'Generate & schedule (AI)');
  assert.equal((await signin.locator('#quick-save').innerText()).trim(), 'Schedule follow-up');
  assert.equal((await signin.locator('label:has(#filter-all-dates)').innerText()).trim(), 'All dates');
  assert.equal(await signin.locator('#filter-all-dates').count(), 1, '#filter-all-dates checkbox remains intact after translation');
  assert.match(await signin.locator('#day-summary').innerText(), /Overdue/);
  assert.match(await signin.locator('#day-summary').innerText(), /Pending/);
  assert.match(await signin.locator('#day-summary').innerText(), /Completed/);
  assert.doesNotMatch(await signin.locator('#day-summary').innerText(), /Appointments · Consultations/);
  assert.equal((await signin.locator('#month-calendar .month-weekdays span').first().innerText()).trim(), 'MON');
  assert.match(await signin.locator('#quick-time option').first().innerText(), /Pharmacy closed/);

  await signin.locator('button[data-panel="settings"]').click();
  await signin.locator('button[data-settings-tab="pharmacy"]').click();
  assert.equal((await signin.locator('#settings-tab-ai').innerText()).trim(), 'Clinical AI');
  assert.match(await signin.locator('#opening-hours-grid .hours-row strong').first().innerText(), /Monday/);

  await signin.locator('#site-lang-toggle').click();
  await signin.waitForFunction(() => document.documentElement.dataset.siteLang === 'fr');
  assert.equal((await signin.locator('button[data-panel="schedule"]').innerText()).trim(), 'Horaire');
  assert.equal((await signin.locator('button[data-panel="tools"]').innerText()).trim(), 'Outils');
  assert.equal((await signin.locator('#settings-tab-ai').innerText()).trim(), 'IA clinique');
  assert.match(await signin.locator('#opening-hours-grid .hours-row strong').first().innerText(), /Lundi/);
  await signin.locator('button[data-panel="schedule"]').click();
  assert.equal((await signin.locator('#quick-title').innerText()).trim(), 'Nouveau suivi');
  assert.equal((await signin.locator('label[for="quick-patient-name"]').innerText()).trim(), 'Nom complet');
  assert.equal((await signin.locator('label:has(#filter-all-dates)').innerText()).trim(), 'Toutes les dates');
  assert.equal((await signin.locator('#month-calendar .month-weekdays span').first().innerText()).trim(), 'LUN');
  assert.match(await signin.locator('#day-summary').innerText(), /En retard/);
  assert.match(await signin.locator('#day-summary').innerText(), /En attente/);
  assert.match(await signin.locator('#day-summary').innerText(), /Complété/);
  assert.match(await signin.locator('#quick-time option').first().innerText(), /Pharmacie fermée/);
  await signin.locator('#date-today').click();

  // Switch to Vaccination tab, configure lot/pharmacist, create appointment, test triage/PIQ/Shingrix 2nd dose/waitlist/stats, and reload.
  await signin.locator('button[data-panel="vaccination"]').click();
  await signin.locator('#vaccination-panel').waitFor({ state: 'visible' });
  await signin.waitForFunction(() => document.querySelector('#vacc-syncStatus')?.classList.contains('online'));

  await signin.locator('#vacc-scheduleDate').fill('2026-12-14');
  await signin.locator('#vacc-btnNew').click();

  await signin.locator('#vacc-btnSettings').click();
  await signin.locator('#vacc-settingsDialog[open]').waitFor();
  await signin.locator('#vacc-btnSaveSettings:not([disabled])').waitFor();
  await signin.locator('#vacc-lotVaccine').selectOption('grippe');
  await signin.locator('#vacc-lotNumber').fill('FLUV-QC-26');
  await Promise.all([
    signin.waitForResponse((res) => res.url().endsWith('/handoff/pharmacy-vaccination-settings') && res.request().method() === 'POST'),
    signin.locator('#vacc-btnAddLot').click(),
  ]);
  await signin.waitForFunction(() => /FLUV-QC-26/.test(document.getElementById('vacc-vaccineLots')?.textContent ?? ''));
  await signin.locator('#vacc-pharmacistName').fill('Dre Anne Vaccination');
  await signin.locator('#vacc-licenseNumber').fill('246810');
  await signin.locator('#vacc-btnSaveSettings').click();
  await signin.waitForFunction(() => /Paramètres sauvegardés/i.test(document.getElementById('vacc-toast')?.textContent ?? ''));
  await signin.locator('#vacc-btnCloseSettings').click();

  await signin.locator('#vacc-patientName').fill('Jeanne Shingrix');
  await signin.locator('#vacc-phone').fill('5145550177');
  await signin.locator('#vacc-ramq').fill('SHIJ60510101');
  await signin.locator('#vacc-vaccineGrippe').check();
  await signin.locator('#vacc-grippeProduct').selectOption('regulier');
  await signin.locator('#vacc-vaccineZona').check();
  await signin.locator('#vacc-shingrixDose').selectOption('1');
  await signin.locator('#vacc-btnPreImmunization').click();
  await signin.locator('#vacc-clinicalDialog[open]').waitFor();
  await signin.locator('#vacc-clinicalInformationGiven').check();
  await signin.locator('#vacc-clinicalForm button[type="submit"]').click();
  await signin.locator('#vacc-clinicalDialog[open]').waitFor({ state: 'detached' });
  await signin.locator('#vacc-btnSave').click();
  await signin.waitForFunction(() => /Jeanne Shingrix/.test(document.getElementById('vacc-schedule')?.textContent ?? ''));

  await signin.locator('#vacc-schedule .vacc-quick-vaccine').first().click();
  await signin.waitForFunction(() => document.querySelector('#vacc-schedule .vacc-quick-vaccine.is-active') !== null);
  await signin.locator('#vacc-schedule .vacc-shingrix-second-dose').first().click();
  await signin.waitForFunction(() => /2e dose|Shingrix/i.test(document.getElementById('vacc-toast')?.textContent ?? ''));

  await signin.locator('#vacc-btnOpenInterests').click();
  await signin.locator('#vacc-interestListDialog[open]').waitFor();
  await signin.locator('#vacc-btnNewInterest').click();
  await signin.locator('#vacc-interestDialog[open]').waitFor();
  await signin.locator('#vacc-interestName').fill('Paul Liste');
  await signin.locator('#vacc-interestPhone').fill('5145550166');
  await signin.locator('#vacc-interestRamq').fill('LISP70010101');
  await signin.locator('#vacc-interestVaccineCovid').check();
  await signin.locator('#vacc-btnSaveInterest').click();
  await signin.waitForFunction(() => /Paul Liste/.test(document.getElementById('vacc-interestList')?.textContent ?? ''));
  await signin.locator('#vacc-btnCloseInterestList').click();

  await signin.locator('#vacc-btnStats').click();
  await signin.locator('#vacc-statsDialog[open]').waitFor();
  assert.match(await signin.locator('#vacc-activeTotal').innerText(), /[12]/);
  await signin.locator('#vacc-btnCloseStats').click();

  // Reload and confirm Paramètres & Vaccination both persisted.
  await signin.reload();
  await signin.locator('#dashboard').waitFor({ state: 'visible' });
  await signin.locator('button[data-panel="settings"]').click();
  await signin.locator('button[data-settings-tab="pharmacy"]').click();
  assert.equal(await signin.locator('#profile-name').inputValue(), 'Pharmacie Fictive Modifiée');
  assert.equal(await signin.locator('#opening-hours-section').isVisible(), true);
  assert.equal(await signin.locator('#hours-slot-minutes').inputValue(), '45');
  await signin.locator('button[data-panel="vaccination"]').click();
  await signin.waitForFunction(() => /Jeanne Shingrix/.test(document.getElementById('vacc-schedule')?.textContent ?? ''));

  await signin.goto(origin + '/remise?lang=fr#r=' + second.ref);
  await signin.waitForURL((url) => url.pathname === '/tableau');
  await signin.locator('#claim-dialog[open]').waitFor();
  await signin.locator('#claim-ref').waitFor();
  // A scanned /remise QR lands on Consultations with the claim modal, never on Paramètres.
  assert.equal(await signin.locator('#cases-panel').isVisible(), true);
  assert.equal(await signin.locator('#settings-panel').isVisible(), false);
  assert.equal(await signin.locator('#claim-dialog #claim-panel').isVisible(), true);
  assert.equal((await signin.locator('#claim-heading').innerText()).trim(), 'Ajouter une demande de consultation');
  assert.equal(await signin.locator('label:has(#claim-terms) a[href="/conditions"]').count(), 1);
  assert.equal(await signin.locator('#claim-ref').inputValue(), second.ref);
  assert.equal(await signin.locator('#claim-panel').isVisible(), true);
  await signin.locator('#claim-terms').check();
  await signin.locator('#claim-confirm').click();
  await signin.locator('#case-detail').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#pl67-details').count(), 0);
  assert.equal(await signin.locator('#dkg-preview-details').count(), 0);

  // The Consultations header button re-opens the claim dialog on demand.
  await signin.locator('#cases-claim-open').click();
  await signin.locator('#claim-dialog[open]').waitFor();
  assert.equal(await signin.locator('#claim-dialog #claim-panel').isVisible(), true);
  await signin.locator('#claim-close').click();
  await signin.locator('#claim-dialog[open]').waitFor({ state: 'detached' });

  // The right rail opens the patient history dialog; the dossier-link autocomplete still finds the other patient.
  await signin.locator('#rail-patient-link-btn').click();
  await signin.locator('#patient-link-dialog[open]').waitFor();
  assert.equal(await signin.locator('#patient-link-dialog').isVisible(), true);
  assert.equal(await signin.locator('#patient-link-details').evaluate((el) => el.open), true);
  await signin.locator('#patient-link-search').fill('Camille');
  await signin.waitForFunction(() => Boolean(document.getElementById('patient-link-results')?.querySelector?.('button[data-case-id]')));
  assert.ok((await signin.locator('#patient-link-results button[data-case-id]').count()) >= 1);
  assert.equal(await signin.locator('#patient-link-select').count(), 0);
  await signin.locator('#patient-link-search').fill('');
  await signin.locator('#patient-link-close').click();
  await signin.locator('#patient-link-dialog[open]').waitFor({ state: 'detached' });

  // Unconfirmed QR case waits for Tech / ATP confirm before auto-running Pharmacist AI.
  assert.equal(await signin.locator('#ai-decision-card').isVisible(), false);
  assert.match(await signin.locator('#ai-panel-status').innerText(), /En attente de validation Tech \/ ATP/);
  await signin.locator('#tech-confirm-btn').click();
  await signin.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });

  // Consolidated Section 4 (Suivi): #followup-ai-box with collapsed ✎ edit box, 1-click Planifier suivi (IA),
  // Aucun suivi, and collapsed manual details.
  await signin.locator('#followup-ai-box').waitFor({ state: 'visible' });
  assert.equal(await signin.locator('#followup-ai-edit-wrap').isVisible(), false);
  assert.equal(await signin.locator('#followup-ai-apply-btn').isVisible(), true);
  assert.equal(await signin.locator('#case-fu-manual-details').evaluate((el) => el.open), false);

  await signin.locator('#followup-ai-edit-btn').click();
  await signin.locator('#followup-ai-edit-wrap').waitFor({ state: 'visible' });
  await signin.locator('#followup-ai-edit-input').fill('Suivi symptômes dans 7 jours');
  await signin.locator('#followup-ai-apply-btn').click();
  await signin.waitForFunction(() => /Suivi\(s\) enregistré\(s\)/.test(document.getElementById('case-fu-message')?.textContent ?? ''));
  assert.equal(await signin.locator('#followup-ai-edit-wrap').isVisible(), false);

  // Manual follow-up inputs live in a collapsed details block; open it before using the date.
  if (!(await signin.locator('#case-fu-manual-details').evaluate((el) => el.open))) {
    await signin.locator('#case-fu-manual-details summary').click();
  }
  assert.equal(await signin.locator('#case-fu-manual-details').evaluate((el) => el.open), true);
  await signin.locator('#case-fu-date').fill('2026-12-20');
  await signin.locator('#case-fu-add').click();
  await signin.locator('#complete-confirm-dialog[open]').waitFor();
  await signin.locator('#complete-confirm-keep').click();
  await signin.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });
  await signin.locator('#no-followup-btn').click();
  await signin.locator('#complete-confirm-dialog[open]').waitFor();
  await signin.locator('#complete-confirm-keep').click();
  await signin.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });

  await signin.locator('#intervention-patient-summary').fill('Conseil visible côté patient');
  await signin.locator('#intervention-save-btn').click();
  await signin.waitForFunction(() => /enregistrée/i.test(document.getElementById('intervention-message')?.textContent ?? ''));

  // 5b. English intake -> French aperçu/dashboard clinical translation; the outbound payload is zero PII.
  const englishForm = {
    ...form(),
    locale: 'en',
    answers: {
      category: 'cou',
      reason: 'How long ago did the unprotected intercourse (or contraceptive failure) occur?',
      dynamicQa: [
        { id: 'cou_delay', group: 'timeline', question: 'How long ago did the unprotected intercourse (or contraceptive failure) occur?', answer: 'Less than 24 h' },
        { id: 'cou_pregnancy_test', group: 'red_flags', question: 'Have you had a recent pregnancy test, and was it positive?', answer: 'No' },
      ],
    },
  };
  const englishReq = await (await api('requests', englishForm, owner)).json();
  assert.equal(englishReq.ok, true);

  const translationGuestContext = await context({ width: 1440, height: 900 });
  const translationGuest = await translationGuestContext.newPage();
  await translationGuest.goto(origin + '/remise?lang=fr#r=' + englishReq.ref);
  await translationGuest.locator('#apercu-panel').waitFor({ state: 'visible' });
  await translationGuest.locator('#apercu-translation-status').waitFor({ state: 'visible' });
  await translationGuest.waitForFunction(() => /Traduit de : anglais/i.test(document.getElementById('apercu-translation-status')?.textContent ?? ''));
  const translatedApercu = await translationGuest.locator('#apercu-answers').innerText();
  assert.match(translatedApercu, /Moins de 24 h/);
  assert.match(translatedApercu, /Quel est le délai|test de grossesse/i);
  assert.doesNotMatch(translatedApercu, /Less than 24 h|How long ago/);
  await translationGuestContext.close();

  await signin.goto(origin + '/remise?lang=fr#r=' + englishReq.ref);
  await signin.waitForURL((url) => url.pathname === '/tableau');
  await signin.locator('#claim-dialog[open]').waitFor();
  await signin.locator('#claim-ref').waitFor();
  assert.equal(await signin.locator('#cases-panel').isVisible(), true);
  assert.equal(await signin.locator('#settings-panel').isVisible(), false);
  assert.equal(await signin.locator('#claim-dialog #claim-panel').isVisible(), true);
  assert.equal(await signin.locator('#claim-ref').inputValue(), englishReq.ref);
  await signin.locator('#claim-terms').check();
  await signin.locator('#claim-confirm').click();
  await signin.locator('#case-detail').waitFor({ state: 'visible' });
  await signin.waitForFunction(() => /Moins de 24 h/.test(document.getElementById('case-answers')?.textContent ?? ''));
  assert.doesNotMatch(await signin.locator('#case-answers').innerText(), /Less than 24 h|How long ago/);
  assert.ok(translationPayloads.length >= 1, 'expected a clinical translation request');
  assert.doesNotMatch(translationPayloads.join('\n'), /Fictional|Secret|5145550199|ABCD95031500/, 'zero-PII clinical translation payload');

  // 5b-ii. Spanish free-text intake (via #r= and offline PSQ1: #q=) re-translates back to French
  // while opening #apercu-translation-original by default for verification.
  const spanishForm = {
    ...form(),
    locale: 'es',
    identity: {
      ...form().identity,
      firstName: 'María',
      lastName: 'González',
      allergies: 'Penicilina (urticaria)',
    },
    answers: {
      category: 'consultation',
      reason: 'Dolor de garganta muy fuerte desde hace 3 días',
      tried: 'Ibuprofeno 400 mg sin alivio',
      dynamicQa: [
        { id: 'ai_q_fever', group: 'clinical', question: '¿Tiene fiebre superior a 38 °C?', answer: 'Sí, 38,9 °C desde ayer' },
      ],
    },
  };
  const spanishReq = await (await api('requests', spanishForm, owner)).json();
  assert.equal(spanishReq.ok, true);

  const esCapturedPayloads = [];
  const esGuestCtx = await context({ width: 1440, height: 900 });
  const esGuestPage = await esGuestCtx.newPage();
  await esGuestPage.route('**/relay/v1/handoff/ai-translate', async (route) => {
    const raw = route.request().postData() || '';
    esCapturedPayloads.push(raw);
    return route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        ok: true,
        translated: true,
        source: 'cql',
        model: 'DeepSeek-V4.1-Flash-1214',
        region: 'ca-bc-direct',
        sourceLocale: 'es',
        targetLocale: 'fr',
        motif: 'Mal de gorge très intense depuis 3 jours',
        dynamicQa: [
          { id: 'ai_q_fever', group: 'clinical', question: 'Avez-vous de la fièvre supérieure à 38 °C ?', answer: 'Oui, 38,9 °C depuis hier' },
        ],
        clinicalTexts: {
          reason: 'Mal de gorge très intense depuis 3 jours',
          allergies: 'Pénicilline (urticaire)',
          tried: 'Ibuprofène 400 mg sans soulagement',
        },
      }),
    });
  });
  await esGuestPage.goto(origin + '/remise?lang=fr#r=' + spanishReq.ref);
  await esGuestPage.locator('#apercu-panel').waitFor({ state: 'visible' });
  await esGuestPage.waitForFunction(() => /Traduit de : espagnol/i.test(document.getElementById('apercu-translation-status')?.textContent ?? ''));
  const esFrText = await esGuestPage.locator('#apercu-answers').innerText();
  assert.match(esFrText, /Mal de gorge très intense depuis 3 jours/);
  assert.match(esFrText, /Avez-vous de la fièvre supérieure à 38 °C \?/);
  assert.match(esFrText, /Oui, 38,9 °C depuis hier/);
  assert.match(esFrText, /Pénicilline \(urticaire\)/);
  assert.match(esFrText, /Ibuprofène 400 mg sans soulagement/);
  assert.equal(await esGuestPage.locator('#apercu-translation-original').isVisible(), true);
  assert.equal(await esGuestPage.locator('#apercu-translation-original').evaluate((el) => el.open), true);
  assert.equal((await esGuestPage.locator('#apercu-translation-original summary').innerText()).trim(), 'Voir le texte original (espagnol)');
  const esOrigText = await esGuestPage.locator('#apercu-translation-original').innerText();
  assert.match(esOrigText, /Dolor de garganta muy fuerte desde hace 3 días/);
  assert.match(esOrigText, /¿Tiene fiebre superior a 38 °C\?/);
  assert.match(esOrigText, /Sí, 38,9 °C desde ayer/);
  assert.match(esOrigText, /Penicilina \(urticaria\)/);
  assert.match(esOrigText, /Ibuprofeno 400 mg sin alivio/);

  const esPinQr = await encodePinQr(spanishForm, { pin: '551199' });
  await esGuestPage.goto(origin + '/remise?lang=fr#q=' + encodeURIComponent(esPinQr.payload));
  await esGuestPage.locator('#apercu-pin-input').fill('551199');
  await esGuestPage.locator('#apercu-pin-unlock').click();
  await esGuestPage.waitForFunction(() => /Traduit de : espagnol/i.test(document.getElementById('apercu-translation-status')?.textContent ?? ''));
  assert.match(await esGuestPage.locator('#apercu-answers').innerText(), /Mal de gorge très intense depuis 3 jours/);
  assert.equal(await esGuestPage.locator('#apercu-translation-original').evaluate((el) => el.open), true);
  assert.match(await esGuestPage.locator('#apercu-translation-original').innerText(), /Dolor de garganta muy fuerte desde hace 3 días/);
  assert.ok(esCapturedPayloads.length >= 2, 'expected both #r= and #q= Spanish aperçus to call ai-translate');
  assert.doesNotMatch(esCapturedPayloads.join('\n'), /María|González|5145550199|ABCD95031500/, 'zero-PII Spanish aperçu translation payload');
  await esGuestCtx.close();

  // 5c. Pharmacist refusal through #case-refuse-btn sets the case refused cleanly.
  signin.once('dialog', (dialog) => dialog.accept());
  await signin.locator('#case-refuse-btn').waitFor({ state: 'visible' });
  await signin.locator('#case-refuse-btn').click();
  await signin.locator('#case-detail').waitFor({ state: 'hidden' });
  await signinContext.close();

  // The patient opening the refused case sees the explicit refusal alert, not a silent drop.
  const refusedContext = await context({ width: 390, height: 844 });
  await refusedContext.addCookies([{ name: '__Host-ps_consultation_owner', value: valueOf(owner), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const refusedPage = await refusedContext.newPage();
  await refusedPage.goto(origin + '/remise?lang=fr#case=' + englishReq.caseId);
  await refusedPage.locator('#patient-refused-alert').waitFor({ state: 'visible' });
  assert.match(await refusedPage.locator('#patient-refused-alert').innerText(), /ne peut pas prendre en charge|autre pharmacie/i);
  await refusedContext.close();

  // Claimed /remise#case= shows 911/811 banner, 6-step tracking, wait position and read-only patient intervention summary.
  const trackedContext = await context({ width: 390, height: 844 });
  await trackedContext.addCookies([{ name: '__Host-ps_consultation_owner', value: valueOf(owner), domain: 'pharmasoins.ca', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const trackedPage = await trackedContext.newPage();
  await trackedPage.goto(origin + '/remise?lang=fr#case=' + second.caseId);
  await trackedPage.locator('#patient-tracking-card').waitFor({ state: 'visible' });
  assert.match(await trackedPage.locator('#patient-emergency').innerText(), /911[\s\S]*811/);
  assert.match((await trackedPage.locator('#patient-case-code').innerText()).trim(), /PS-[A-Z0-9]{4}-[A-Z0-9]{4}/);
  assert.equal(await trackedPage.locator('#patient-progress-list li').count(), 6);
  await trackedPage.locator('#intervention-summary-block').waitFor({ state: 'visible' });
  assert.match(await trackedPage.locator('#intervention-summary-text').innerText(), /Conseil visible côté patient/);
  assert.equal(await trackedPage.locator('#print-patient-summary').isVisible(), true);
  const notifyAvailable = await trackedPage.evaluate(() => typeof Notification !== 'undefined' && Notification.permission !== 'denied');
  assert.equal(await trackedPage.locator('#patient-notify-box').isVisible(), notifyAvailable);
  if (notifyAvailable) assert.equal(await trackedPage.locator('#patient-notify-btn').isVisible(), true);
  await trackedContext.close();

  // 6. The intake receipt offers patient controls in the patient's own browser, suppresses stub address autocomplete, and uses 5 patient intents.
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', LOCAL_PREVIEW_DEMO_PHONES: '5145550199', PLACES_STUB: '1', GOOGLE_PLACES_API_KEY: '' });
  const intakeContext = await context({ width: 390, height: 844 });
  const intake = await intakeContext.newPage();
  await intake.goto(origin + '/formulaire?lang=fr');
  await intake.locator('#public-reason').waitFor();
  await intake.locator('#intake-category-cards button').first().waitFor();
  assert.ok((await intake.locator('#intake-category-cards button').count()) >= 4, 'intake exposes the category cards');
  await intake.locator('#public-reason').fill('Fictional receipt reason');
  await intake.locator('#stage-next').click();
  await intake.locator('#stage-1').waitFor();
  assert.match(await intake.locator('#stage-1-title').innerText(), /Questions/i);
  await intake.locator('#stage-next').click();
  await intake.locator('#stage-2').waitFor();
  await intake.locator('#private-heightCm').fill("5'10\"");
  assert.match(await intake.locator('#private-heightCm-bio-live').innerText(), /177,8 cm/);
  await intake.locator('#private-weightKg').fill('165 lb');
  assert.match(await intake.locator('#private-weightKg-bio-live').innerText(), /74,8 kg/);
  await intake.locator('#stage-next').click();
  await intake.locator('#stage-3').waitFor();
  await intake.locator('#private-firstName').fill('Fictional');
  await intake.locator('#private-lastName').fill('Preview');
  await intake.locator('#private-phone').fill('5145550199');
  await intake.locator('#private-ramq').fill('ABCD95031500');
  await intake.locator('#private-sex button[data-value="male"]').click();
  await intake.locator('#private-address').fill('1234 Rue');
  await intake.waitForTimeout(350);
  assert.equal(await intake.locator('#private-address-suggestions').count(), 0);
  await intake.locator('#stage-next').click();
  await intake.locator('#patient-privacy-consent').check();
  const [receipt] = await Promise.all([
    intake.waitForResponse((response) => response.url().endsWith('/handoff/requests')),
    intake.locator('#handoff-submit').click(),
  ]);
  assert.equal(receipt.status(), 201);
  await intake.locator('#handoff-emergency').waitFor({ state: 'visible' });
  assert.match(await intake.locator('#handoff-emergency').innerText(), /911[\s\S]*811/);
  await intake.locator('#receipt-patient-actions').waitFor();
  assert.match(await intake.locator('#receipt-edit').getAttribute('href'), /^\/formulaire\?modifier=[a-f0-9]{64}$/);
  assert.match(await intake.locator('#receipt-view').getAttribute('href'), /^\/remise#case=[a-f0-9]{64}$/);
  assert.match(await intake.locator('#receipt-requests').getAttribute('href'), /^\/demandes/);
  assert.equal(await intake.locator('#receipt-preview').count(), 0);
  await intakeContext.close();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures', LOCAL_PREVIEW_DEMO_PHONES: '5145550199', PLACES_STUB: '', GOOGLE_PLACES_API_KEY: '' });

  // 7. A browser that blocks sessionStorage still carries the scan reference through sign-in.
  const blockedRef = (await (await api('requests', form(), owner)).json()).ref;
  const blockedContext = await context({ width: 1440, height: 900 });
  await blockedContext.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('blocked', 'SecurityError'); },
    });
  });
  const blocked = await blockedContext.newPage();
  await blocked.goto(origin + '/remise?lang=fr#r=' + blockedRef);
  await blocked.locator('#apercu-panel').waitFor({ state: 'visible' });
  assert.equal(await blocked.locator('#apercu-signin').getAttribute('href'), '/connexion#r=' + blockedRef);
  assert.equal(await blocked.locator('#apercu-signup').getAttribute('href'), '/inscription#r=' + blockedRef);
  await blocked.locator('#apercu-signin').click();
  await blocked.waitForURL((url) => url.pathname === '/connexion');
  await blocked.locator('#connexion-form').waitFor();
  await blocked.waitForFunction(() => location.hash === '' && !document.getElementById('connexion-pending').hidden);
  assert.equal(await blocked.locator('#connexion-pending').isVisible(), true);
  assert.equal(await blocked.locator('a[href^="/inscription"]').first().getAttribute('href'), '/inscription#r=' + blockedRef);
  await blocked.locator('#login-phone').fill('5145550100');
  await blocked.locator('#login-password').fill('Fictional-Pass-2026!');
  await blocked.locator('#login-submit').click();
  await blocked.waitForURL((url) => url.pathname === '/tableau');
  await blocked.waitForFunction((ref) => location.hash === ''
    && document.getElementById('claim-ref')?.value === ref, blockedRef);
  await blocked.locator('#claim-dialog[open]').waitFor();
  await blocked.locator('#claim-panel').waitFor();
  assert.equal(await blocked.locator('#cases-panel').isVisible(), true);
  assert.equal(await blocked.locator('#settings-panel').isVisible(), false);
  assert.equal(await blocked.locator('#claim-dialog #claim-panel').isVisible(), true);
  assert.equal(await blocked.locator('#claim-ref').inputValue(), blockedRef);
  await blocked.goto(origin + '/inscription#r=' + blockedRef);
  await blocked.waitForFunction(() => location.hash === '' && !document.getElementById('register-pending').hidden);
  assert.equal(await blocked.locator('#register-pending').isVisible(), true);
  assert.equal(await blocked.locator('a[href^="/connexion"]').first().getAttribute('href'), '/connexion#r=' + blockedRef);
  await blockedContext.close();

  // 8. A saved-contact value left by the removed opt-in feature is deleted by intake and by demandes.
  const storageContext = await context({ width: 390, height: 844 });
  const storage = await storageContext.newPage();
  await storage.goto(origin + '/');
  await storage.evaluate(() => localStorage.setItem('ps_consultation_contact_v1',
    JSON.stringify({ fullName: 'Stale', phone: '5145550199' })));
  await storage.goto(origin + '/formulaire?lang=fr');
  await storage.waitForFunction(() => document.querySelector('#lang')?.options.length >= 8);
  assert.equal(await storage.evaluate(() => localStorage.getItem('ps_consultation_contact_v1')), null);
  await storage.evaluate(() => localStorage.setItem('ps_consultation_contact_v1',
    JSON.stringify({ fullName: 'Stale', phone: '5145550199' })));
  await storage.goto(origin + '/demandes?lang=fr');
  await storage.waitForFunction(() => document.querySelector('#empty-message')?.textContent?.trim().length > 0);
  assert.equal(await storage.evaluate(() => localStorage.getItem('ps_consultation_contact_v1')), null);
  await storageContext.close();

  // 9. Language picker locks after Stage 0, and switching language at Stage 0 keeps allergy choices & detail intact.
  const allergyContext = await context({ width: 390, height: 844 });
  const allergy = await allergyContext.newPage();
  await allergy.goto(origin + '/formulaire?lang=fr');
  await allergy.locator('#public-reason').waitFor();
  await allergy.locator('#public-reason').fill('Test allergies');
  await allergy.locator('#stage-next').click();
  await allergy.locator('#stage-next').click();
  await allergy.locator('#private-allergies-choice').waitFor();
  assert.equal(await allergy.locator('#lang').isDisabled(), true);
  assert.equal(await allergy.locator('#intake-preferences').isVisible(), false);
  assert.equal(await allergy.locator('#private-allergies-choice button[data-value="none"]').getAttribute('aria-pressed'), 'false');
  assert.equal(await allergy.locator('#private-allergies-choice button[data-value="yes"]').getAttribute('aria-pressed'), 'false');
  assert.equal(await allergy.locator('#private-allergies').isVisible(), false);
  for (const lang of ['en', 'zh-Hans', 'el', 'fr']) {
    await allergy.locator('#stage-back').click();
    await allergy.locator('#stage-back').click();
    await allergy.locator('#lang').selectOption(lang);
    await allergy.waitForFunction((code) => document.documentElement.lang === code, lang);
    await allergy.locator('#stage-next').click();
    await allergy.locator('#stage-next').click();
    await allergy.locator('#private-allergies-choice').waitFor();
    assert.equal(await allergy.locator('#private-allergies-choice button[data-value="none"]').getAttribute('aria-pressed'), 'false', lang);
    assert.equal(await allergy.locator('#private-allergies').isVisible(), false, lang);
  }
  await allergy.locator('#private-allergies-choice button[data-value="yes"]').click();
  await allergy.locator('#private-allergies').fill('Pénicilline');
  assert.equal(await allergy.locator('#private-allergies').isVisible(), true);
  for (const lang of ['en', 'es']) {
    await allergy.locator('#stage-back').click();
    await allergy.locator('#stage-back').click();
    await allergy.locator('#lang').selectOption(lang);
    await allergy.waitForFunction((code) => document.documentElement.lang === code, lang);
    await allergy.locator('#stage-next').click();
    await allergy.locator('#stage-next').click();
    await allergy.locator('#private-allergies-choice').waitFor();
    assert.equal(await allergy.locator('#private-allergies-choice button[data-value="yes"]').getAttribute('aria-pressed'), 'true', lang);
    assert.equal(await allergy.locator('#private-allergies').isVisible(), true, lang);
    assert.equal(await allergy.locator('#private-allergies').inputValue(), 'Pénicilline', lang);
  }
  await allergyContext.close();

  assert.deepEqual(errors, []);
  console.log('PASS S5A case view, QR redirects, registration/OTP, sign-in and receipt actions');
} finally {
  await browser.close();
  await runner.mf.dispose();
  await fs.rm(dir, { recursive: true, force: true });
}
