import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright');

const require = createRequire(import.meta.url);
const jsQR = require(process.env.JSQR_MODULE || 'jsqr');
const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');
import { onRequest as onAiQuestions } from '../functions/api/ai/questions.js';
import { onRequest as onAiAnalyze } from '../functions/api/ai/analyze.js';
import { onRequest as onAiAssist } from '../functions/api/ai/assist.js';
import { onRequest as onAiTranslate } from '../functions/api/ai/translate.js';
import { onRequest as onAiStatus } from '../functions/api/ai/status.js';
import { buildPages, CSP } from '../scripts/build-pages.mjs';
import { consultationWorker, origin } from './helpers/consultation-handoff.mjs';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';

const runner = await consultationWorker();
await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-intake-browser-'));
const out = buildPages({ outDir: path.join(dir, 'dist') });
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--no-sandbox'],
});
const errors = [];
const aiPayloads = [];
const aiResponses = [];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function safeFulfill(route, payload) {
  try {
    await route.fulfill(payload);
  } catch (err) {
    if (!/Route is already handled|Target (?:page, context or browser )?has been closed/i.test(String(err?.message ?? ''))) {
      throw err;
    }
  }
}

async function openContext(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: 'fr-CA' });
  ctx.on('page', (page) => page.on('pageerror', (err) => errors.push(err.message)));
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort().catch(() => {});
    if (url.pathname === '/api/ai/status') {
      const result = await onAiStatus({
        request: new Request(url, { method: req.method(), headers: await req.allHeaders() }),
        env: {},
      });
      return safeFulfill(route, { status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    }
    if (url.pathname === '/api/ai/questions' || url.pathname === '/api/ai/analyze' || url.pathname === '/api/ai/assist' || url.pathname === '/api/ai/translate') {
      const rawBody = req.postData() || '';
      if (rawBody) aiPayloads.push({ path: url.pathname, body: rawBody });
      const fn = url.pathname === '/api/ai/questions'
        ? onAiQuestions
        : (url.pathname === '/api/ai/assist'
            ? onAiAssist
            : (url.pathname === '/api/ai/translate' ? onAiTranslate : onAiAnalyze));
      const result = await fn({
        request: new Request(url, { method: req.method(), headers: await req.allHeaders(), body: rawBody || undefined }),
        env: {},
      });
      const responseBody = await result.text();
      if (url.pathname === '/api/ai/questions') aiResponses.push({ path: url.pathname, body: responseBody });
      return safeFulfill(route, { status: result.status, headers: Object.fromEntries(result.headers), body: responseBody });
    }
    if (url.pathname.startsWith('/relay/v1/handoff/') || url.pathname === '/relay/v1/client-config' || url.pathname === '/relay/v1/terms') {
      const rawBody = req.postData() || '';
      if (rawBody && /\/(?:ai-questions|pharmacy-ai-(?:analyze|assist))$/.test(url.pathname)) {
        aiPayloads.push({ path: url.pathname, body: rawBody });
      }
      const result = await runner.proxy(new Request(url, {
        method: req.method(), headers: await req.allHeaders(), body: rawBody || undefined,
      }));
      const responseBody = await result.text();
      if (url.pathname.endsWith('/ai-questions')) aiResponses.push({ path: url.pathname, body: responseBody });
      return safeFulfill(route, { status: result.status, headers: Object.fromEntries(result.headers), body: responseBody });
    }
    const requested = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(out, path.extname(requested) ? requested : `${requested}.html`);
    try {
      const body = await fs.readFile(file);
      const type = MIME_TYPES[path.extname(file)] || 'application/octet-stream';
      return safeFulfill(route, { body, contentType: type, headers: { 'content-security-policy': CSP } });
    } catch {
      return safeFulfill(route, { status: 404 });
    }
  });
  return ctx;
}

try {
  // 1. Simplified email-only pharmacy signup -> instant confirmation link -> /tableau.
  const staffCtx = await openContext({ width: 1440, height: 900 });
  const staffPage = await staffCtx.newPage();
  await staffPage.goto(`${origin}/inscription`);
  await staffPage.locator('#register-form').waitFor({ state: 'visible' });
  await staffPage.locator('#r-email').fill('clinixio.test@example.invalid');
  await staffPage.locator('#r-password').fill('Fictional-Secret-2026!');
  await staffPage.locator('#r-password-confirm').fill('Fictional-Secret-2026!');
  await staffPage.locator('#r-name').fill('Pharmacie Clinixio QC');
  await staffPage.locator('#r-terms').check();
  await staffPage.locator('#register-submit').click();
  await staffPage.locator('#register-email-sent').waitFor({ state: 'visible' });
  await staffPage.locator('#dev-confirm-link').click();
  await staffPage.waitForURL((u) => u.pathname === '/tableau');
  await staffPage.locator('#dashboard').waitFor({ state: 'visible' });
  // Set pharmacy coordinates in Paramètres -> Pharmacie so printable case sheet includes both pharmacy name & phone.
  await staffPage.locator('button[data-panel="settings"]').click();
  await staffPage.locator('#profile-street').fill('100 Rue Principale');
  await staffPage.locator('#profile-city').fill('Montréal');
  await staffPage.locator('#profile-postal').fill('H2X 1A1');
  await staffPage.locator('#profile-phone-input').fill('5145550101');
  await staffPage.locator('#profile-save').click();
  await staffPage.waitForFunction(() => /enregistrées/i.test(document.getElementById('profile-message')?.textContent ?? ''));
  await staffPage.locator('button[data-panel="schedule"]').click();

  // 2. Unified Patient QR / Direct-link dialog (?pharmacy=<id>) focuses #direct-link-dest and dispatches SMS + Email.
  assert.equal(await staffPage.locator('#direct-link-open').count(), 0);
  await staffPage.locator('#qr-print-open').click();
  await staffPage.locator('#patient-qr-dialog[open]').waitFor();
  assert.equal(await staffPage.evaluate(() => document.activeElement?.id), 'direct-link-dest');
  const qrHref = await staffPage.locator('#patient-qr-link').getAttribute('href');
  assert.match(qrHref, /\?pharmacy=ph-[a-f0-9]+/);
  assert.equal(await staffPage.locator('#patient-qr-email').count(), 0);
  assert.equal(await staffPage.locator('#patient-qr-sms').count(), 0);
  assert.equal((await staffPage.locator('#direct-link-tab-sms').innerText()).trim(), 'SMS');
  assert.equal((await staffPage.locator('#direct-link-tab-email').innerText()).trim(), 'Courriel');
  assert.doesNotMatch(await staffPage.locator('#patient-qr-dialog').innerText(), /Telnyx|Resend|Zebra/i);
  await staffPage.waitForFunction(() => /Mode simulation local|^Prêt$/i.test(document.getElementById('direct-link-channel-status')?.textContent ?? ''));
  assert.doesNotMatch(await staffPage.locator('#direct-link-channel-status').innerText(), /Telnyx|Resend/i);
  await staffPage.locator('#direct-link-dest').fill('5145550199');
  const [smsRes] = await Promise.all([
    staffPage.waitForResponse((res) => res.url().endsWith('/pharmacy-send-direct-link') && res.status() === 200),
    staffPage.locator('#direct-link-send-btn').click(),
  ]);
  const smsJson = await smsRes.json();
  assert.equal(smsJson.ok, true);
  assert.match(smsJson.url ?? '', /\/p\/ph-/);
  await staffPage.waitForFunction(() => /Lien envoyé par SMS/i.test(document.getElementById('direct-link-status')?.textContent ?? ''));
  assert.equal(await staffPage.locator('#direct-link-dest').inputValue(), '');
  await staffPage.locator('#direct-link-tab-email').click();
  await staffPage.locator('#direct-link-dest').fill('patient.direct@example.invalid');
  const [emailRes] = await Promise.all([
    staffPage.waitForResponse((res) => res.url().endsWith('/pharmacy-send-direct-link') && res.status() === 200),
    staffPage.locator('#direct-link-send-btn').click(),
  ]);
  const emailJson = await emailRes.json();
  assert.equal(emailJson.ok, true);
  assert.match(emailJson.url ?? '', /\/p\/ph-/);
  await staffPage.waitForFunction(() => /Lien envoyé par courriel/i.test(document.getElementById('direct-link-status')?.textContent ?? ''));
  assert.equal(await staffPage.locator('#direct-link-dest').inputValue(), '');
  await staffPage.locator('#patient-qr-close').click();
  await staffPage.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  // Ensure staff stays on Horaire tab so the live incoming badge + toast trigger when patient submits.
  assert.equal(await staffPage.locator('#cases-badge').isVisible(), false);

  // 3. Direct patient flow on /formulaire?pharmacy=<id> (Clinixio 5-step intake + photo + adaptive Q&A).
  const patientCtx = await openContext({ width: 390, height: 844 });
  const patientPage = await patientCtx.newPage();
  await patientPage.goto(qrHref);
  await patientPage.locator('#view-form').waitFor({ state: 'visible' });
  await patientPage.locator('#direct-pharmacy-banner').waitFor({ state: 'visible' });
  assert.match(await patientPage.locator('#direct-pharmacy-banner').innerText(), /Pharmacie Clinixio QC/);

  // Step 0: Category + Motif + Photo upload (compressed via canvas).
  await patientPage.locator('#intake-category-cards button[data-category="consultation"]').click();
  await patientPage.locator('#public-reason').fill('Mal de gorge et fièvre depuis 2 jours');
  await patientPage.locator('#intake-photo-input').setInputFiles({
    name: 'gorge.png',
    mimeType: 'image/png',
    buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'),
  });
  await patientPage.locator('#intake-photo-preview-wrap').waitFor({ state: 'visible' });
  await patientPage.locator('#stage-next').click();

  // Step 1: Adaptive targeted questions + 1-click pill answers (no refresh button).
  assert.equal(await patientPage.locator('#ai-questions-refresh').count(), 0);
  await patientPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  const questionCards = await patientPage.locator('#ai-questions-host .ai-question-card').count();
  assert.ok(questionCards >= 5, `expected >= 5 adaptive questions, got ${questionCards}`);
  // The Wave 1 badges were removed from the patient step: no "Sans PII" chip and no model label.
  assert.equal(await patientPage.locator('.ai-privacy-badge').count(), 0);
  const step1Text = await patientPage.locator('body').innerText();
  assert.doesNotMatch(step1Text, /Sans PII|IA OpenCode Go/);
  for (const [qid, choice] of [
    ['throat_breath', 'no'],
    ['throat_trismus', 'no'],
    ['throat_saliva', 'no'],
    ['throat_neck', 'no'],
    ['throat_fever', 'yes'],
    ['throat_cough', 'no'],
    ['throat_nodes', 'yes'],
    ['throat_exudate', 'yes'],
  ]) {
    const card = patientPage.locator(`#ai-questions-host .ai-question-card[data-question-id="${qid}"]`);
    if (await card.count()) {
      await card.locator(`button.toggle-pill[data-value="${choice}"]`).click();
    }
  }
  await patientPage.locator('#stage-next').click();

  // Step 2: Allergies & safety start unselected (neither Oui nor Non pressed).
  for (const sel of [
    '#private-allergies-choice button[data-value="yes"]',
    '#private-allergies-choice button[data-value="no"]',
    '#private-allergies-choice button[data-value="none"]',
    '#private-intolerances-choice button[data-value="yes"]',
    '#private-intolerances-choice button[data-value="no"]',
    '#private-intolerances-choice button[data-value="none"]',
  ]) {
    if (await patientPage.locator(sel).count()) {
      assert.equal(await patientPage.locator(sel).getAttribute('aria-pressed'), 'false', `${sel} must start unselected`);
    }
  }
  await patientPage.locator('#private-allergies-choice button[data-value="yes"]').click();
  await patientPage.locator('#private-allergies').fill('Pénicilline');
  await patientPage.locator('#stage-next').click();

  // Step 3: Identity & RAMQ.
  await patientPage.locator('#private-firstName').fill('Léa');
  await patientPage.locator('#private-lastName').fill('Tremblay');
  await patientPage.locator('#private-phone').fill('5145550133');
  await patientPage.locator('#private-ramq').fill('TREL92051200');
  await patientPage.locator('#private-sex button[data-value="female"]').click();
  await patientPage.locator('#stage-next').click();

  // Step 4: Review & direct send with the current two-button handoff.
  await patientPage.locator('#stage-review').waitFor({ state: 'visible' });
  assert.equal((await patientPage.locator('#stage-review-title').innerText()).trim(), 'Révision');
  assert.equal(await patientPage.locator('#handoff-submit').isVisible(), true);
  assert.equal(await patientPage.locator('#handoff-callback-btn').count(), 1);
  const reviewText = await patientPage.locator('#review-summary').innerText();
  assert.match(reviewText, /Consultation/);
  assert.match(reviewText, /Photo jointe/);
  assert.equal(await patientPage.locator('#patient-privacy-consent').isChecked(), false);
  assert.equal(
    await patientPage.locator('#patient-privacy-consent-rights a[href="mailto:confidentialite@pharmasoins.ca"]').count(),
    1,
    'RPRP mailto link stays clickable after paint',
  );
  assert.equal(await patientPage.locator('#handoff-submit').isDisabled(), true, 'privacy consent is required before submission');
  await patientPage.locator('#patient-privacy-consent').check();
  assert.equal(await patientPage.locator('#handoff-submit').isDisabled(), false);
  await patientPage.locator('#handoff-submit').click();
  await patientPage.locator('#direct-sent-box').waitFor({ state: 'visible' });
  assert.match(await patientPage.locator('#direct-sent-box').innerText(), /Pharmacie Clinixio QC/);

  // 4. Live incoming toast + badge in /tableau -> Décision rapide, Plan rapide, photo modal, Boîte à outils.
  await staffPage.locator('#incoming-toast').waitFor({ state: 'visible', timeout: 15_000 });
  assert.match(await staffPage.locator('#incoming-toast-title').innerText(), /Léa Tremblay/);
  assert.equal((await staffPage.locator('#cases-badge').innerText()).trim(), '1');
  await staffPage.locator('#incoming-toast-open').click();
  await staffPage.locator('#case-detail').waitFor({ state: 'visible', timeout: 10_000 }).catch(async (err) => {
    const diag = await staffPage.evaluate(() => ({
      casesHidden: document.getElementById('cases-panel')?.hidden,
      detailHidden: document.getElementById('case-detail')?.hidden,
      res: document.getElementById('result')?.textContent,
      listText: document.getElementById('case-list')?.innerText,
      toastHidden: document.getElementById('incoming-toast')?.hidden,
    }));
    throw new Error(`case-detail remained hidden: ${JSON.stringify(diag)} | errors=${JSON.stringify(errors)} | ${err.message}`);
  });
  assert.equal(await staffPage.locator('#cases-badge').isVisible(), false);

  // Phase 2: the Progression rail is a fixed 5-step workflow (Pharmacien + Intervention merged into Intervention pharmacien),
  // with 4 dossier stages on the left and no Plan rapide or optional calculator noise.
  assert.equal(await staffPage.locator('#workflow-progress-list li').count(), 5);
  const railLabels = await staffPage.evaluate(() => Array.from(document.querySelectorAll('#workflow-progress-list li'))
    .map((li) => li.querySelector('.workflow-step-label')?.childNodes?.[0]?.textContent?.trim() ?? ''));
  assert.deepEqual(railLabels, [
    'Formulaire patient', 'Tech / ATP', 'Intervention pharmacien',
    'Suivi', 'Terminé',
  ]);
  assert.equal(await staffPage.locator('#workflow-progress-list li[data-state="done"] .workflow-step-sub').count(), 0);
  assert.equal(await staffPage.locator('#case-detail .dossier-section .stage-step-num').count(), 4);
  assert.equal(await staffPage.locator('.dashboard-title-row #vault-sync-pill').count(), 1);
  const chromePositions = await staffPage.evaluate(() => ({
    workspaceTopbar: getComputedStyle(document.querySelector('.dashboard-workspace-topbar')).position,
    headerTop: getComputedStyle(document.querySelector('header.top')).position,
    contextBar: getComputedStyle(document.querySelector('#case-detail .case-detail-context-bar')).position,
  }));
  assert.equal(chromePositions.workspaceTopbar, 'sticky');
  assert.equal(chromePositions.headerTop, 'static');
  assert.equal(chromePositions.contextBar, 'static');
  for (const absentId of ['section-documentation', 'section-closure', 'section-intervention', 'workflow-jump-ai',
    'rail-jump-tech-btn', 'rail-jump-eval-btn', 'rail-jump-followup-btn',
    'tech-complements-none-missing', 'tech-biometrics-details', 'patient-link-select',
    'ai-plan-details', 'ai-plan-card', 'ai-plan-custom-input', 'ai-document-plan-btn', 'calc-optional-details']) {
    assert.equal(await staffPage.locator(`#${absentId}`).count(), 0, `#${absentId} must be absent`);
  }
  assert.equal(await staffPage.locator('#workflow-progress-panel #rail-scroll-top-btn').count(), 1);
  assert.equal(await staffPage.locator('#workflow-progress-panel #rail-delete-case-btn').count(), 1);

  // Verify unwrapped layout: #ai-clinical-panel inside #section-pharmacist-eval, scroll-to-top on open, Labs tab hidden initially, Progression right rail separate & clickable.
  const layoutCheck = await staffPage.evaluate(() => {
    const aiPanel = document.getElementById('ai-clinical-panel');
    const pharmEval = document.getElementById('section-pharmacist-eval');
    const progPanel = document.getElementById('workflow-progress-panel');
    const mainCol = document.querySelector('.dossier-main');
    const activeRow = document.querySelector('#case-list li.is-active-row');
    const dupSummaryName = document.querySelector('#case-detail #case-answers .summary-patient-name');
    const progRect = progPanel?.getBoundingClientRect();
    const mainRect = mainCol?.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      labsPaneHidden: document.getElementById('tech-collecte-pane-labs')?.hidden === true,
      labsTabSelected: document.getElementById('collecte-tab-labs')?.getAttribute('aria-selected'),
      aiInsidePharmEval: Boolean(pharmEval && aiPanel && pharmEval.contains(aiPanel)),
      aiContainsProg: Boolean(aiPanel && progPanel && aiPanel.contains(progPanel)),
      progContainsAi: Boolean(aiPanel && progPanel && progPanel.contains(aiPanel)),
      aiInsideMain: Boolean(mainCol && aiPanel && mainCol.contains(aiPanel)),
      progRightOfMain: Boolean(progRect && mainRect && progRect.left >= mainRect.right - 2),
      activeRowHeight: activeRow ? activeRow.getBoundingClientRect().height : -1,
      dupNameHeight: dupSummaryName ? dupSummaryName.getBoundingClientRect().height : -1,
    };
  });
  assert.ok(layoutCheck.scrollY <= 8, `expected openCase scrollY <= 8, got ${layoutCheck.scrollY}`);
  assert.equal(layoutCheck.labsPaneHidden, true);
  assert.equal(layoutCheck.labsTabSelected, 'false');
  assert.equal(layoutCheck.aiInsidePharmEval, true);
  assert.equal(layoutCheck.aiContainsProg, false);
  assert.equal(layoutCheck.progContainsAi, false);
  assert.equal(layoutCheck.aiInsideMain, true);
  assert.equal(layoutCheck.progRightOfMain, true);
  assert.ok(layoutCheck.activeRowHeight >= 0 && layoutCheck.activeRowHeight <= 2, `active card row should collapse vertically, got ${layoutCheck.activeRowHeight}`);
  assert.ok(layoutCheck.dupNameHeight >= 0 && layoutCheck.dupNameHeight <= 2, `duplicate patient name in summary should stay visually collapsed, got ${layoutCheck.dupNameHeight}`);

  // Wait for case summary & translation/synthesis banner, verify Section 1 SOAP-S narrative + collapsed raw Q&A,
  // and verify Pharmacist AI does NOT auto-call before Tech / ATP confirmation.
  await staffPage.locator('#case-translation-banner').waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {});
  await staffPage.locator('#case-answers .summary-subjective-card').waitFor({ state: 'visible' });
  const subjText = await staffPage.locator('#case-answers .summary-subjective-text').innerText();
  assert.match(subjText, /Mal de gorge|fièvre/i, `expected concise SOAP-S narrative, got: ${subjText}`);
  await staffPage.locator('#case-answers .summary-qa-details').waitFor({ state: 'visible' });
  assert.equal(
    await staffPage.locator('#case-answers .summary-qa-details').evaluate((el) => el.open),
    false,
    'raw Q&A details must start collapsed inside Section 1',
  );
  await staffPage.locator('#case-answers .summary-qa-details > summary').click();
  assert.equal(await staffPage.locator('#case-answers .summary-qa-details').evaluate((el) => el.open), true);
  await staffPage.locator('#case-answers .summary-qa-details > summary').click();
  assert.equal(await staffPage.locator('#case-answers .summary-qa-details').evaluate((el) => el.open), false);

  for (const removedId of ['tech-ai-guidance', 'ai-dkg-sources-box', 'ai-preview-details', 'case-fu-nl-input', 'case-fu-ai-plan-btn', 'followup-ai-suggest-btn']) {
    assert.equal(await staffPage.locator(`#${removedId}`).count(), 0, `#${removedId} must be removed`);
  }
  assert.equal(await staffPage.locator('#ai-decision-card').isVisible(), false, 'Pharmacist AI must stay hidden before Tech confirmation');
  assert.match(await staffPage.locator('#ai-panel-status').innerText(), /En attente de validation Tech \/ ATP/);
  assert.equal(
    aiPayloads.filter((p) => /analyze$/.test(p.path)).length,
    0,
    'Pharmacist AI must not auto-call before Tech / ATP confirmation',
  );

  // Simple acute complaint hides irrelevant calculators until vitals/labs warrant them.
  const initialCalcState = await staffPage.evaluate(() => ({
    wrapHidden: document.getElementById('calc-scores-wrap')?.hidden === true,
    gridHidden: document.getElementById('calc-scores-grid')?.hidden === true,
    gridCards: document.querySelectorAll('#calc-scores-grid .calc-kpi-card').length,
    optCount: document.querySelectorAll('#calc-optional-details').length,
  }));
  assert.equal(initialCalcState.wrapHidden, true, 'simple acute pharyngitis must hide calculator block completely');
  assert.equal(initialCalcState.gridHidden, true, 'simple acute pharyngitis must hide irrelevant calculators');
  assert.equal(initialCalcState.gridCards, 0);
  assert.equal(initialCalcState.optCount, 0);

  // Section 2 (Tech / ATP): plain text note button reads "Ajouter", saves locally WITHOUT calling AI ingest,
  // and Collecte de données tabs hold biometrics, vitals, and labs.
  assert.equal((await staffPage.locator('#save-case-note').innerText()).trim(), 'Ajouter');
  assert.equal(await staffPage.locator('#tech-capture-dropzone').count(), 0);
  const aiCountBeforeNote = aiPayloads.length;
  await staffPage.locator('#case-note-input').fill('Température 38,6 °C au comptoir, dysphagie légère sans stridor.');
  await staffPage.locator('#save-case-note').click();
  await staffPage.waitForFunction(() => /Note enregistrée/.test(document.getElementById('tech-ingest-status')?.textContent ?? ''));
  await staffPage.waitForFunction(() => /dysphagie légère/.test(document.getElementById('case-notes-list')?.textContent ?? ''));
  assert.equal(
    aiPayloads.length,
    aiCountBeforeNote,
    'plain text Tech note must NOT make any AI network request (/api/ai/ingest-data)',
  );
  assert.equal(aiPayloads.some((p) => /ingest-data/.test(p.path)), false);

  // Imperial biometrics inline preview + structured vitals + labs -> calculators activate.
  if (!(await staffPage.locator('#tech-complements-details').evaluate((el) => el.open))) {
    await staffPage.locator('#tech-complements-summary').click();
  }
  await staffPage.locator('#tech-weight').fill('50lbs');
  await staffPage.locator('#tech-weight').dispatchEvent('change');
  await staffPage.waitForFunction(() => /22,7 kg/.test(document.getElementById('tech-weight-live')?.textContent ?? ''));
  await staffPage.locator('#tech-height').fill('175');
  await staffPage.locator('#tech-height').dispatchEvent('change');

  await staffPage.locator('#collecte-tab-vitals').click();
  await staffPage.locator('#vital-sbp').fill('152');
  await staffPage.locator('#vital-dbp').fill('96');
  await staffPage.locator('#vital-pulse').fill('88');
  await staffPage.locator('#vital-add').click();
  await staffPage.waitForFunction(() => /152\/96/.test(document.getElementById('vitals-list')?.textContent ?? ''));

  await staffPage.locator('#collecte-tab-labs').click();
  assert.equal(await staffPage.locator('#collecte-tab-labs').getAttribute('aria-selected'), 'true');
  assert.equal(await staffPage.locator('#tech-collecte-pane-labs').evaluate((el) => el.hidden), false);
  assert.equal(await staffPage.locator('#lab-panel-body').evaluate((el) => el.hidden), true, 'Laboratoires starts minimized');
  await staffPage.locator('#lab-panels button[data-panel="fsc"]').click();
  assert.equal(await staffPage.locator('#lab-panel-body').evaluate((el) => el.hidden), false, 'clicking lab panel expands table');
  await staffPage.locator('#lab-panels button[data-panel="fsc"]').click();
  assert.equal(await staffPage.locator('#lab-panel-body').evaluate((el) => el.hidden), true, 're-clicking lab panel minimizes table');

  await staffPage.locator('#lab-panels button[data-panel="renal"]').click();
  await staffPage.locator('#lab-panel-body input[aria-label="Valeur Créatinine"]').fill('84');
  await staffPage.waitForFunction(() => document.getElementById('lab-save-status')?.dataset?.state === 'saved');
  await staffPage.waitForFunction(() => /Créatinine/.test(document.getElementById('labs-list')?.textContent ?? ''));
  await staffPage.waitForFunction(() => document.getElementById('calc-scores-wrap')?.hidden === false
    && document.getElementById('calc-scores-grid')?.hidden === false
    && document.querySelectorAll('#calc-scores-grid .calc-kpi-card').length > 0);
  await staffPage.locator('#collecte-tab-general').click();

  // The consolidated Tech Collecte de données accordion holds inline biometrics + tabs above ingest-block.
  const techLayout = await staffPage.evaluate(() => {
    const complements = document.getElementById('tech-complements-details');
    const ingest = document.getElementById('tech-ingest-block');
    const generalPane = document.getElementById('tech-collecte-pane-general');
    const bioInline = document.getElementById('tech-biometrics-inline');
    const summary = document.getElementById('tech-complements-summary');
    const summaryText = summary?.textContent ?? '';
    const completed = /\(complet\)/.test(summaryText);
    return {
      complementsOpen: complements?.open === true,
      completed,
      complementsBeforeIngest: Boolean(complements && ingest
        && (complements.compareDocumentPosition(ingest) & Node.DOCUMENT_POSITION_FOLLOWING)),
      bioInsideGeneral: Boolean(generalPane && bioInline && generalPane.contains(bioInline)),
      bioDetailsCount: document.querySelectorAll('#tech-biometrics-details').length,
      summaryText,
    };
  });
  assert.equal(techLayout.complementsBeforeIngest, true, '#tech-complements-details must sit above #tech-ingest-block');
  assert.equal(techLayout.bioInsideGeneral, true, '#tech-biometrics-inline must live inside #tech-collecte-pane-general');
  assert.equal(techLayout.bioDetailsCount, 0);
  assert.match(techLayout.summaryText, /^Collecte de données \((?:complet|à compléter)\)$/);

  // Confirm Tech / ATP -> triggers unified Pharmacist AI analysis with Tech notes + patient subjectiveSummary.
  const analyzeCountBeforeTechConfirm = aiPayloads.filter((p) => /analyze$/.test(p.path)).length;
  await staffPage.locator('#tech-initials').fill('AB');
  await staffPage.locator('#tech-confirm-btn').click();
  await staffPage.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });
  const analyzePayloadsAfterConfirm = aiPayloads
    .filter((p) => /analyze$/.test(p.path))
    .slice(analyzeCountBeforeTechConfirm);
  assert.equal(analyzePayloadsAfterConfirm.length, 1, 'Tech confirm must trigger unified Pharmacist AI analysis');
  const firstAnalyzeBody = JSON.parse(analyzePayloadsAfterConfirm[0].body);
  assert.ok(
    Array.isArray(firstAnalyzeBody.notes) && firstAnalyzeBody.notes.some((n) => /dysphagie légère/.test(String(n))),
    `Pharmacist AI payload must include Tech notes: ${JSON.stringify(firstAnalyzeBody.notes)}`,
  );
  assert.ok(
    typeof firstAnalyzeBody.subjectiveSummary === 'string' && firstAnalyzeBody.subjectiveSummary.length > 0,
    'Pharmacist AI payload must include subjectiveSummary',
  );

  // Section 3 (Pharmacist View): side-by-side .pharm-plan-grid on desktop, compact footer bar, zero MCP/DKG/deterministic noise.
  assert.equal((await staffPage.locator('#ai-panel-title').innerText()).trim(), 'Suggestion IA (pharmacien)');
  await staffPage.locator('#pharm-capture-dropzone').waitFor({ state: 'visible' });
  const slimBox = await staffPage.locator('#pharm-capture-dropzone').boundingBox();
  assert.ok(slimBox && slimBox.height <= 56, `expected compact capture bar <= 56px, got ${slimBox?.height}`);
  assert.equal(await staffPage.locator('#pharm-capture-info').evaluate((el) => el.hidden), true);
  await staffPage.locator('#pharm-capture-info-btn').click();
  await staffPage.locator('#pharm-capture-privacy-note').waitFor({ state: 'visible' });
  await staffPage.locator('#pharm-capture-info-btn').click();
  assert.equal(await staffPage.locator('#pharm-capture-info').evaluate((el) => el.hidden), true);
  await staffPage.locator('#pharmacist-reanalyze-btn').waitFor({ state: 'visible' });
  const aiPanelText = await staffPage.locator('#ai-clinical-panel').innerText();
  assert.doesNotMatch(aiPanelText, /Sans PII|IA OpenCode Go|Pharmasoins MCP|DKG clinique/i);
  assert.ok((await staffPage.locator('#pharm-ai-judgment-disclaimer').innerText()).length < 240, 'AI disclaimer must stay short');
  assert.equal(await staffPage.locator('#ai-explainer-details').count(), 0, 'redundant #ai-explainer-details must be removed');
  assert.doesNotMatch(await staffPage.locator('#ai-source-badge').innerText(), /Analyse déterministe sans transmission externe/i);

  const footerCheck = await staffPage.evaluate(() => {
    const bar = document.getElementById('ai-engine-meta');
    const disclaimer = document.getElementById('pharm-ai-judgment-disclaimer');
    const settingsBtn = document.getElementById('ai-open-settings-btn');
    const barRect = bar?.getBoundingClientRect();
    const discRect = disclaimer?.getBoundingClientRect();
    const setRect = settingsBtn?.getBoundingClientRect();
    return {
      isFooterBar: Boolean(bar?.classList.contains('ai-footer-bar')),
      disclaimerInside: Boolean(bar && disclaimer && bar.contains(disclaimer)),
      settingsInside: Boolean(bar && settingsBtn && bar.contains(settingsBtn)),
      settingsOnRight: Boolean(discRect && setRect && setRect.left >= discRect.left && barRect && setRect.right <= barRect.right + 2),
      singleLineBar: Boolean(barRect && barRect.height <= 64),
    };
  });
  assert.deepEqual(footerCheck, {
    isFooterBar: true,
    disclaimerInside: true,
    settingsInside: true,
    settingsOnRight: true,
    singleLineBar: true,
  });

  // Merged Intervention pharmacien section keeps Précisions in main column and Claimability/Références side-by-side on desktop.
  await staffPage.locator('#intervention-block').waitFor({ state: 'visible' });
  assert.equal((await staffPage.locator('#intervention-ai-draft-btn').innerText()).trim(), 'Affiner (IA)');
  for (const presentId of ['eval-assessment', 'intervention-patient-summary', 'patient-summary-sync-badge', 'copy-patient-summary-btn', 'copy-local-btn', 'copy-ai-btn', 'print-case-btn', 'export-case-pdf-btn', 'ai-preview-btn']) {
    assert.equal(await staffPage.locator(`#${presentId}`).count(), 1, `#${presentId} must exist`);
  }
  await staffPage.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  const pharmGridCheck = await staffPage.evaluate(() => {
    const grid = document.querySelector('.pharm-plan-grid');
    const clarRect = document.querySelector('.pharm-clar-col')?.getBoundingClientRect();
    const evalBox = document.getElementById('eval-assessment')?.getBoundingClientRect();
    const planRect = document.querySelector('.patient-summary-field')?.getBoundingClientRect();
    const claimBox = document.getElementById('ai-claimability-box')?.getBoundingClientRect();
    const refs = document.getElementById('ai-references-card');
    return {
      hasGrid: Boolean(grid),
      sideBySide: Boolean(clarRect && evalBox && evalBox.left >= clarRect.right - 2 && planRect && claimBox && claimBox.left >= planRect.right - 2),
      clarAboveEvalBottom: Boolean(clarRect && refs),
    };
  });
  assert.equal(pharmGridCheck.hasGrid, true);
  assert.equal(pharmGridCheck.sideBySide, true, 'desktop layout places Précisions left of Note clinique and Plan patient left of Références/Claimability');

  // Full-width stage header bars act as accordions without separate Réduire/Afficher text buttons, and auto-expand when targeted via Progression rail.
  assert.doesNotMatch(
    await staffPage.locator('.stage-collapse-btn[data-collapse-section="section-patient-form"]').innerText(),
    /\b(?:Réduire|Afficher)\b/,
  );
  await staffPage.locator('.stage-collapse-btn[data-collapse-section="section-patient-form"]').click();
  assert.equal(
    await staffPage.locator('.stage-collapse-btn[data-collapse-section="section-patient-form"]').getAttribute('aria-expanded'),
    'false',
  );
  // Clicking Progression rail navigates smoothly to dossier sections.
  for (const label of ['Formulaire patient', 'Tech / ATP', 'Intervention pharmacien']) {
    await staffPage.locator('#workflow-progress-panel button', { hasText: label }).click();
  }
  assert.equal(
    await staffPage.locator('.stage-collapse-btn[data-collapse-section="section-patient-form"]').getAttribute('aria-expanded'),
    'true',
  );

  // Verify photo viewer modal inside #case-answers.
  await staffPage.locator('.summary-photo-card button').click();
  await staffPage.locator('#summary-photo-modal[open]').waitFor();
  assert.match(await staffPage.locator('#summary-photo-full').getAttribute('src') ?? '', /^data:image\/jpeg;base64,/);
  await staffPage.locator('#summary-photo-modal button').click();
  await staffPage.locator('#summary-photo-modal[open]').waitFor({ state: 'detached' });

  // Verify Pharmacist Décision rapide, AQPP Claimability box, Références, and zero banned labels.
  await staffPage.locator('#ai-decision-card').waitFor({ state: 'visible' });
  assert.equal(await staffPage.locator('.ai-privacy-badge', { hasText: 'Sans PII' }).count(), 0);
  const dashboardText = await staffPage.locator('body').innerText();
  assert.doesNotMatch(dashboardText, /Sans PII|IA OpenCode Go|Pharmasoins MCP|DKG clinique/i);
  assert.match(await staffPage.locator('#ai-scores-box').innerText(), /McIsaac|Centor/);
  assert.match(await staffPage.locator('#ai-attention-box').innerText(), /Pénicilline/);
  await staffPage.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  assert.match(await staffPage.locator('#ai-claimability-rule').innerText(), /Règle|AQPP/i);
  assert.match(await staffPage.locator('#ai-claimability-box').innerText(), /vérif|Critères|Facturable/i);
  await staffPage.locator('#ai-claimability-detail-btn').click();
  await staffPage.locator('#claimability-detail-dialog[open]').waitFor();
  assert.match(await staffPage.locator('#claimability-detail-rule').innerText(), /Règle|AQPP/i);
  await staffPage.locator('#claimability-detail-close').click();
  await staffPage.locator('#claimability-detail-dialog[open]').waitFor({ state: 'detached' });
  assert.ok((await staffPage.locator('#ai-references-list li a').count()) >= 1);
  const firstRefHref = await staffPage.locator('#ai-references-list li a').first().getAttribute('href');
  assert.match(firstRefHref ?? '', /^https:\/\//);

  // Verify single-purpose clinical document modals hide cross-tabs.
  await staffPage.locator('#case-patient-plan-btn').click();
  await staffPage.locator('#clinical-docs-dialog[open]').waitFor();
  assert.equal(await staffPage.locator('#cdoc-tabs').isVisible(), false, 'Plan patient modal must hide Avis médecin / Lab tabs');
  assert.match(await staffPage.locator('#cdoc-title').innerText(), /Plan d’action patient/i);
  await staffPage.locator('#cdoc-close').click();
  await staffPage.locator('#clinical-docs-dialog[open]').waitFor({ state: 'detached' });

  // Pharmacist clarification triggers re-analysis -> AI draft/intervention/follow-up (without noisy eval-message banner).
  await staffPage.locator('#pharmacist-clarification').fill('Exsudat blanc visible à l’examen.');
  await staffPage.locator('#pharmacist-reanalyze-btn').click();
  await staffPage.waitForFunction(() => /Exsudat blanc/.test(document.getElementById('eval-assessment')?.value ?? '') || !document.getElementById('pharmacist-reanalyze-btn')?.disabled);
  assert.doesNotMatch(await staffPage.locator('#eval-message').innerText(), /actualisés avec vos précisions/i);

  assert.equal(
    await staffPage.locator('#eval-template-select').inputValue(),
    'soap',
    'SOAP must be selected by default',
  );
  await staffPage.locator('#eval-ai-generate-btn').click();
  await staffPage.waitForFunction(() => /Ébauche générée/.test(document.getElementById('eval-message')?.textContent ?? ''));
  const evalDraft = await staffPage.locator('#eval-assessment').inputValue();
  assert.ok(evalDraft.length > 20);
  for (const section of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(evalDraft.includes(section), `structured SOAP note must include ${section}`);
  }
  await staffPage.waitForFunction(() => (document.getElementById('intervention-patient-summary')?.value ?? '').trim().length > 10);

  // #ai-preview-btn opens #ai-preview-dialog showing depersonalized #ai-brief-preview (no PII).
  await staffPage.locator('#case-more-actions-summary').click();
  await staffPage.locator('#ai-preview-btn').click();
  await staffPage.locator('#ai-preview-dialog[open]').waitFor();
  const previewText = await staffPage.locator('#ai-brief-preview').innerText();
  assert.ok(previewText.length > 30, '#ai-brief-preview must render depersonalized case preview');
  assert.doesNotMatch(previewText, /Léa|Tremblay|TREL92051200|5145550133/);
  await staffPage.locator('#ai-preview-close-btn').click();
  await staffPage.locator('#ai-preview-dialog[open]').waitFor({ state: 'detached' });

  // #print-case-btn & #export-case-pdf-btn populate #case-print-sheet cleanly with pharmacy header, subjective, vitals/labs, plan & patient summary.
  await staffPage.evaluate(() => {
    window.__origCasePrint = window.print;
    window.__casePrintSnaps = [];
    window.print = () => {
      const sheet = document.getElementById('case-print-sheet');
      window.__casePrintSnaps.push({
        hidden: sheet?.hidden,
        bodyClass: document.body.className,
        text: sheet?.innerText ?? '',
      });
    };
  });
  try {
    await staffPage.locator('#case-more-actions-summary').click();
    await staffPage.locator('#export-case-pdf-btn').click();
    const pdfSnap = await staffPage.evaluate(() => window.__casePrintSnaps.at(-1));
    assert.equal(pdfSnap.hidden, false);
    assert.match(pdfSnap.bodyClass, /\bprint-case-sheet\b/);
    assert.match(pdfSnap.text, /Pharmacie Clinixio QC/);
    assert.match(pdfSnap.text, /514.*555.*0101/);
    assert.match(pdfSnap.text, /Mal de gorge/);
    assert.match(pdfSnap.text, /152\/96/);
    assert.match(pdfSnap.text, /cr[eé]atinine\s*:\s*84/i);
    assert.match(pdfSnap.text, /S — Subjectif/);
    assert.match(pdfSnap.text, /Résumé simplifié pour le patient/);
    await staffPage.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await staffPage.locator('#case-more-actions-summary').click();
    await staffPage.locator('#print-case-btn').click();
    assert.equal(await staffPage.evaluate(() => window.__casePrintSnaps.length), 2);
  } finally {
    await staffPage.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
      if (window.__origCasePrint) window.print = window.__origCasePrint;
      delete window.__origCasePrint;
      delete window.__casePrintSnaps;
    });
  }

  await staffPage.locator('#intervention-ai-draft-btn').click();
  await staffPage.waitForFunction(() => /Résumé patient et acte suggérés/.test(document.getElementById('intervention-message')?.textContent ?? ''));
  assert.match(await staffPage.locator('#intervention-message').innerText(), /Résumé patient/);
  assert.match(await staffPage.locator('#eval-assessment').inputValue(), /S — Subjectif/, '#intervention-ai-draft-btn must preserve existing SOAP note');

  // Section 4 (Suivi): consolidated #followup-ai-box with ✎ edit toggle, 1-click Planifier suivi (IA), Aucun suivi, and collapsed manual details.
  await staffPage.locator('#followup-ai-box').waitFor({ state: 'visible' });
  assert.equal(await staffPage.locator('#followup-ai-edit-wrap').isVisible(), false, '#followup-ai-edit-wrap starts collapsed');
  assert.equal(await staffPage.locator('#followup-ai-edit-btn').getAttribute('aria-expanded'), 'false');
  assert.equal((await staffPage.locator('#followup-ai-apply-btn').innerText()).trim(), 'Planifier suivi (IA)');
  assert.equal(await staffPage.locator('#no-followup-btn').isVisible(), true);
  assert.equal(await staffPage.locator('#case-fu-manual-details').evaluate((el) => el.open), false);

  await staffPage.locator('#case-fu-manual-details summary').click();
  assert.equal(await staffPage.locator('#case-fu-manual-details').evaluate((el) => el.open), true);
  assert.equal(await staffPage.locator('#case-fu-date').isVisible(), true);
  await staffPage.locator('#case-fu-date').fill('2026-01-15');
  assert.equal(await staffPage.locator('#case-fu-date').inputValue(), '2026-01-15');
  await staffPage.locator('#case-fu-manual-details summary').click();
  assert.equal(await staffPage.locator('#case-fu-manual-details').evaluate((el) => el.open), false);

  // 1-click Planifier suivi (IA) schedules directly without jumping back to top, and reveals Terminer la consultation.
  assert.equal(await staffPage.locator('#case-complete-btn').isVisible(), false, 'complete button stays hidden before follow-up');
  await staffPage.locator('#followup-ai-apply-btn').scrollIntoViewIfNeeded();
  const scrollBeforeFollowUp = await staffPage.evaluate(() => window.scrollY);
  assert.ok(scrollBeforeFollowUp > 100, `expected scrolled viewport near follow-up section, got ${scrollBeforeFollowUp}`);
  await staffPage.locator('#followup-ai-apply-btn').click();
  await staffPage.waitForFunction(() => /Suivi\(s\) enregistré\(s\)/.test(document.getElementById('case-fu-message')?.textContent ?? ''));
  await staffPage.waitForFunction(() => (document.getElementById('case-followups-list')?.children?.length ?? 0) >= 1);
  const scrollAfterFollowUp = await staffPage.evaluate(() => window.scrollY);
  assert.ok(scrollAfterFollowUp > 100 && Math.abs(scrollAfterFollowUp - scrollBeforeFollowUp) <= 260,
    `planning follow-up must preserve scroll position (before=${scrollBeforeFollowUp}, after=${scrollAfterFollowUp})`);
  await staffPage.locator('#case-complete-btn').waitFor({ state: 'visible' });

  // Editing via ✎ (#followup-ai-edit-btn) -> typing in #followup-ai-edit-input -> #followup-ai-apply-btn schedules custom items cleanly.
  await staffPage.locator('#followup-ai-edit-btn').click();
  await staffPage.locator('#followup-ai-edit-wrap').waitFor({ state: 'visible' });
  assert.equal(await staffPage.locator('#followup-ai-edit-btn').getAttribute('aria-expanded'), 'true');
  await staffPage.locator('#followup-ai-edit-input').fill('Suivi de la tension dans 2 semaines puis prise de sang dans 8 semaines');
  await staffPage.locator('#followup-ai-apply-btn').click();
  await staffPage.waitForFunction(() => /Suivi\(s\) enregistré\(s\)/.test(document.getElementById('case-fu-message')?.textContent ?? ''));
  assert.equal(await staffPage.locator('#followup-ai-edit-wrap').isVisible(), false);
  assert.match(await staffPage.locator('#case-followups-list').innerText(), /tension|prise de sang|suivi/i);

  await staffPage.locator('#no-followup-btn').click();
  await staffPage.locator('#complete-confirm-dialog[open]').waitFor();
  await staffPage.locator('#complete-confirm-keep').click();
  await staffPage.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });

  // Boîte à outils search + Vos références local bookmark add & remove.
  await staffPage.locator('#toolbox-open').click();
  await staffPage.locator('#toolbox-dialog[open]').waitFor();
  await staffPage.locator('#toolbox-search').fill('Streptocoque');
  await staffPage.waitForFunction(() => document.querySelectorAll('#toolbox-results li').length >= 1);
  await staffPage.locator('#toolbox-add-details summary').click();
  await staffPage.locator('#toolbox-custom-title').fill('Repère strep comptoir');
  await staffPage.locator('#toolbox-custom-authority').fill('Équipe clinique');
  await staffPage.locator('#toolbox-custom-url').fill('https://www.inesss.qc.ca/repere-local-strep');
  await staffPage.locator('#toolbox-custom-add-btn').click();
  await staffPage.waitForFunction(() => /Repère strep comptoir/.test(document.getElementById('toolbox-results')?.textContent ?? ''));
  await staffPage.locator('#toolbox-results button', { hasText: 'Supprimer' }).click();
  await staffPage.locator('#toolbox-close').click();
  await staffPage.locator('#toolbox-dialog[open]').waitFor({ state: 'detached' });

  // The old close button is gone: the identity bar minimizes/restores the dossier, and the timer
  // and urgent toggle stay grouped in the context action bar.
  assert.equal(await staffPage.locator('#case-detail-close').count(), 0);
  const contextActions = staffPage.locator('.case-detail-context-actions');
  assert.equal(await contextActions.locator('#case-elapsed-timer').count(), 1);
  assert.equal(await contextActions.locator('#case-urgent-toggle').count(), 1);
  await staffPage.locator('#case-detail-identity').click();
  assert.equal(await staffPage.locator('#case-detail').evaluate((el) => el.classList.contains('is-minimized')), true);
  assert.equal(await staffPage.locator('#case-detail-identity').getAttribute('aria-expanded'), 'false');
  await staffPage.locator('#case-detail-identity').click();
  assert.equal(await staffPage.locator('#case-detail').evaluate((el) => el.classList.contains('is-minimized')), false);
  assert.equal(await staffPage.locator('#case-detail-identity').getAttribute('aria-expanded'), 'true');
  // Back to the case list through the Consultations tab, then reset the filter: the active row is
  // deliberately collapsed while a dossier is open, so the filter change is what restores the list.
  await staffPage.locator('button[data-panel="schedule"]').click();
  await staffPage.locator('button[data-panel="cases"]').click();
  await staffPage.locator('#cases-panel').waitFor({ state: 'visible' });
  await staffPage.locator('#case-group').selectOption('closed');
  await staffPage.locator('#case-group').selectOption('open');
  await staffPage.locator('#case-list .case-card-btn').first().waitFor({ state: 'visible' });
  const checkCardHoverContrast = async (themeMode) => {
    await staffPage.evaluate((mode) => {
      document.documentElement.dataset.theme = mode;
    }, themeMode);
    const card = staffPage.locator('#case-list .case-card-btn').first();
    await card.hover();
    const styles = await staffPage.evaluate(() => {
      const btn = document.querySelector('#case-list .case-card-btn');
      const name = btn?.querySelector('.case-card-name');
      return {
        bg: getComputedStyle(btn).backgroundColor,
        btnColor: getComputedStyle(btn).color,
        nameColor: getComputedStyle(name).color,
      };
    });
    const parseRgb = (s) => {
      const rgba = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(s);
      if (rgba) return rgba.slice(1, 4).map(Number);
      const oklab = /oklab\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(s);
      if (oklab) {
        const [L, a, b] = oklab.slice(1, 4).map(Number);
        const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        const s_ = L - 0.0894841775 * a - 1.291485548 * b;
        const [l, m, n] = [l_ ** 3, m_ ** 3, s_ ** 3];
        const linear = [
          4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * n,
          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * n,
          -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * n,
        ];
        return linear.map((value) => {
          const clamped = Math.max(0, Math.min(1, value));
          const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
          return Math.round(encoded * 255);
        });
      }
      return [0, 0, 0];
    };
    const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const bgLum = lum(parseRgb(styles.bg));
    const fgLum = lum(parseRgb(styles.nameColor));
    assert.ok(Math.abs(bgLum - fgLum) >= 90, `${themeMode} card hover contrast too low: bg=${styles.bg} name=${styles.nameColor}`);
  };
  await checkCardHoverContrast('light');
  await checkCardHoverContrast('dark');
  await staffPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // Phase 2 navigation: Patients tab + indexed panel, fast dossier-link dialog (no legacy
  // <select>), Claim + QR studio inside Paramètres, and standout QR / assisted actions in Horaire.
  // Dispatching the card's click opens the dossier even when the collapsed active row is clipped.
  await staffPage.locator('#case-list .case-card-btn').first().dispatchEvent('click');
  await staffPage.locator('#case-detail').waitFor({ state: 'visible' });

  await staffPage.locator('#rail-patient-link-btn').click();
  await staffPage.locator('#patient-link-dialog[open]').waitFor();
  assert.equal(await staffPage.locator('#patient-link-details').evaluate((el) => el.open), true);
  await staffPage.locator('#patient-link-search').fill('Léa');
  await staffPage.waitForFunction(() => (document.getElementById('patient-link-results')?.children?.length ?? 0) > 0);
  assert.equal(await staffPage.locator('#patient-link-select').count(), 0);
  await staffPage.locator('#patient-link-search').fill('');
  await staffPage.locator('#patient-link-close').click();
  await staffPage.locator('#patient-link-dialog[open]').waitFor({ state: 'detached' });
  // Minimizing then restoring keeps the dossier usable without a close button.
  await staffPage.locator('#case-detail-identity').click();
  assert.equal(await staffPage.locator('#case-detail').evaluate((el) => el.classList.contains('is-minimized')), true);
  await staffPage.locator('#case-detail-identity').click();
  assert.equal(await staffPage.locator('#case-detail').evaluate((el) => el.classList.contains('is-minimized')), false);
  assert.equal(await staffPage.locator('#case-detail-identity').getAttribute('aria-expanded'), 'true');
  await staffPage.locator('button[data-panel="patients"]').click();
  await staffPage.locator('#patients-panel').waitFor({ state: 'visible' });
  assert.match(await staffPage.locator('#patients-count').innerText(), /patient/);
  assert.ok((await staffPage.locator('#patients-list li').count()) >= 1);

  // Claim lives in its own dialog opened from Consultations, not inside Paramètres.
  await staffPage.locator('button[data-panel="cases"]').click();
  await staffPage.locator('#cases-panel').waitFor({ state: 'visible' });
  await staffPage.locator('#cases-claim-open').click();
  await staffPage.locator('#claim-dialog[open]').waitFor();
  assert.equal(await staffPage.evaluate(() => Boolean(document.getElementById('claim-dialog')?.contains(document.getElementById('claim-panel')))), true);
  assert.equal(await staffPage.locator('#claim-panel').isVisible(), true);
  await staffPage.locator('#claim-close').click();
  await staffPage.locator('#claim-dialog[open]').waitFor({ state: 'detached' });

  await staffPage.locator('button[data-panel="settings"]').click();
  await staffPage.locator('#settings-panel').waitFor({ state: 'visible' });
  await staffPage.locator('button[data-settings-tab="accueil"]').click();
  await staffPage.locator('#settings-posters-card').waitFor({ state: 'visible' });
  assert.equal(await staffPage.locator('#settings-posters-card').isVisible(), true);
  assert.equal(await staffPage.evaluate(() => Boolean(document.getElementById('settings-panel')?.contains(document.getElementById('claim-panel')))), false);
  await staffPage.locator('#settings-qr-open').click();
  await staffPage.locator('#settings-qr-dialog[open]').waitFor();
  assert.equal(await staffPage.locator('#settings-qr-studio').isVisible(), true);
  assert.equal(await staffPage.evaluate(() => Boolean(document.getElementById('settings-qr-dialog')?.contains(document.getElementById('settings-qr-studio')))), true);
  await staffPage.locator('#settings-qr-close').click();
  await staffPage.locator('#settings-qr-dialog[open]').waitFor({ state: 'detached' });
  await staffPage.locator('button[data-settings-tab="stats"]').click();
  await staffPage.locator('#settings-stats-section').waitFor({ state: 'visible' });
  for (const id of ['stat-cases-open', 'stat-cases-done', 'stat-cases-urgent', 'stat-followups-count', 'stat-avg-duration']) {
    assert.equal(await staffPage.locator(`#${id}`).count(), 1, `#${id} must exist`);
    assert.ok((await staffPage.locator(`#${id}`).innerText()).trim().length > 0, `#${id} must render a value`);
  }
  assert.match(await staffPage.locator('#stat-cases-open').innerText(), /^\d+$/);
  assert.match(await staffPage.locator('#stat-cases-done').innerText(), /^\d+$/);

  await staffPage.locator('button[data-panel="schedule"]').click();
  assert.equal(await staffPage.locator('#qr-print-open').evaluate((el) => el.classList.contains('btn-qr-standout')), true);
  assert.equal(await staffPage.locator('#assisted-open').evaluate((el) => el.classList.contains('btn-assisted-standout')), true);
  await staffPage.locator('button[data-panel="cases"]').click();

  // 4b. Vietnamese Santé voyage translation banner, "Không" -> "Aucune", contextual Règle 31, and strict cross-case isolation.
  const viTravelPage = await patientCtx.newPage();
  await viTravelPage.goto(qrHref);
  await viTravelPage.locator('#view-form').waitFor({ state: 'visible' });
  await viTravelPage.locator('#lang').selectOption('vi');
  await viTravelPage.waitForFunction(() => document.documentElement.lang === 'vi');
  await viTravelPage.locator('#intake-category-cards button[data-category="voyage"]').click();
  await viTravelPage.locator('#public-reason').fill('Tư vấn sức khỏe du lịch Việt Nam');
  await viTravelPage.locator('#stage-next').click();
  await viTravelPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await viTravelPage.locator('#stage-next').click();
  for (const sel of [
    '#private-allergies-choice button[data-value="yes"]',
    '#private-allergies-choice button[data-value="none"]',
    '#private-intolerances-choice button[data-value="yes"]',
    '#private-intolerances-choice button[data-value="none"]',
  ]) {
    assert.equal(await viTravelPage.locator(sel).getAttribute('aria-pressed'), 'false', `${sel} starts unselected in vi`);
  }
  await viTravelPage.locator('#private-allergies-choice button[data-value="yes"]').click();
  await viTravelPage.locator('#private-allergies').fill('Không có');
  await viTravelPage.locator('#private-intolerances-choice button[data-value="yes"]').click();
  await viTravelPage.locator('#private-intolerances').fill('Không');
  await viTravelPage.locator('#stage-next').click();
  await viTravelPage.locator('#private-firstName').fill('Minh');
  await viTravelPage.locator('#private-lastName').fill('Nguyen');
  await viTravelPage.locator('#private-phone').fill('5145550188');
  await viTravelPage.locator('#private-ramq').fill('NGUM90010100');
  await viTravelPage.locator('#private-sex button[data-value="male"]').click();
  await viTravelPage.locator('#stage-next').click();
  await viTravelPage.locator('#stage-review').waitFor({ state: 'visible' });
  await viTravelPage.locator('#patient-privacy-consent').check();
  await viTravelPage.locator('#handoff-submit').click();
  await viTravelPage.locator('#direct-sent-box').waitFor({ state: 'visible' });
  await viTravelPage.close();

  const frRashPage = await patientCtx.newPage();
  await frRashPage.goto(qrHref);
  await frRashPage.locator('#view-form').waitFor({ state: 'visible' });
  await frRashPage.locator('#intake-category-cards button[data-category="consultation"]').click();
  await frRashPage.locator('#public-reason').fill('Éruption cutanée au bras depuis 3 jours');
  await frRashPage.locator('#stage-next').click();
  await frRashPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await frRashPage.locator('#stage-next').click();
  await frRashPage.locator('#stage-next').click();
  await frRashPage.locator('#private-firstName').fill('Sophie');
  await frRashPage.locator('#private-lastName').fill('Gagnon');
  await frRashPage.locator('#private-phone').fill('5145550144');
  await frRashPage.locator('#private-ramq').fill('GAGS91040400');
  await frRashPage.locator('#private-sex button[data-value="female"]').click();
  await frRashPage.locator('#stage-next').click();
  await frRashPage.locator('#stage-review').waitFor({ state: 'visible' });
  await frRashPage.locator('#patient-privacy-consent').check();
  await frRashPage.locator('#handoff-submit').click();
  await frRashPage.locator('#direct-sent-box').waitFor({ state: 'visible' });
  await frRashPage.close();

  // Trigger immediate incoming case poll on staffPage instead of waiting 10s.
  await staffPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const minhCard = staffPage.locator('#case-list .case-card-btn', { hasText: 'Minh Nguyen' });
  const sophieCard = staffPage.locator('#case-list .case-card-btn', { hasText: 'Sophie Gagnon' });
  await minhCard.waitFor({ state: 'visible', timeout: 15_000 });
  await sophieCard.waitFor({ state: 'visible', timeout: 15_000 });

  // Verify Default Clinical Note Style setting in Paramètres -> IA persists across reload and applies to opened consultations.
  await staffPage.locator('button[data-panel="settings"]').click();
  await staffPage.locator('button[data-settings-tab="ai"]').click();
  await staffPage.locator('#ai-default-template-select').selectOption('soapier');
  await staffPage.waitForFunction(() => /SOAPIER/.test(document.getElementById('ai-settings-message')?.textContent ?? ''));
  await staffPage.reload();
  await staffPage.locator('#dashboard').waitFor({ state: 'visible' });
  await staffPage.locator('button[data-panel="settings"]').click();
  await staffPage.locator('button[data-settings-tab="ai"]').click();
  assert.equal(await staffPage.locator('#ai-default-template-select').inputValue(), 'soapier');
  await staffPage.locator('button[data-panel="cases"]').click();
  await staffPage.locator('#cases-panel').waitFor({ state: 'visible' });
  await staffPage.locator('#case-list .case-card-btn', { hasText: 'Minh Nguyen' }).waitFor({ state: 'visible', timeout: 15_000 });

  let delayViTranslate = true;
  await staffPage.route('**/api/ai/translate', async (route) => {
    if (delayViTranslate) await new Promise((r) => setTimeout(r, 650));
    await route.fallback().catch(() => {});
  });
  await minhCard.click();
  await staffPage.locator('#case-translation-banner').waitFor({ state: 'visible', timeout: 5_000 });
  assert.match(await staffPage.locator('#case-translation-banner').innerText(), /Traduction IA|Vietnamien|Synthèse/i);
  await staffPage.locator('#case-translation-banner').waitFor({ state: 'hidden', timeout: 10_000 });
  assert.equal(
    await staffPage.locator('#eval-template-select').inputValue(),
    'soapier',
    'default clinical note template SOAPIER from Paramètres -> IA must apply to newly opened consultations',
  );
  // Restore default SOAP before subsequent mock tests.
  await staffPage.locator('button[data-panel="settings"]').click();
  await staffPage.locator('button[data-settings-tab="ai"]').click();
  await staffPage.locator('#ai-default-template-select').selectOption('soap');
  await staffPage.locator('button[data-panel="cases"]').click();
  await staffPage.locator('#case-detail').waitFor({ state: 'visible' });

  // Pharmacist AI stays idle until Tech confirms Minh's case.
  assert.equal(await staffPage.locator('#ai-decision-card').isVisible(), false);
  await staffPage.locator('#tech-confirm-btn').click();
  await staffPage.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });
  delayViTranslate = false;
  await staffPage.unroute('**/api/ai/translate');

  assert.doesNotMatch(await staffPage.locator('#case-answers').innerText(), /Không/i);
  assert.doesNotMatch(await staffPage.locator('#tech-complements-grid').innerText(), /Không/i);
  assert.equal(await staffPage.locator('[data-tech-comp-key="allergies"] button[data-val="no"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await staffPage.locator('[data-tech-comp-key="intolerances"] button[data-val="no"]').getAttribute('aria-pressed'), 'true');
  await staffPage.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  assert.match(await staffPage.locator('#ai-claimability-rule').innerText(), /Règle 31/i);
  assert.match(await staffPage.locator('#ai-claimability-box').innerText(), /diarrhée|voyage/i);
  assert.doesNotMatch(await staffPage.locator('#ai-claimability-box').innerText(), /lévonorgestrel|PrEP VIH|statine/i);

  // Strict cross-case AI spillover check: hold Sophie's AI analyze response and assert Minh's Santé voyage AI never appears.
  let holdSophieAi = true;
  let releaseSophieAi;
  const sophieAiGate = new Promise((resolve) => { releaseSophieAi = resolve; });
  const sophieRouteHandler = async (route) => {
    if (holdSophieAi) await sophieAiGate;
    await route.fallback().catch(() => {});
  };
  await staffPage.route('**/relay/v1/handoff/pharmacy-ai-analyze', sophieRouteHandler);
  await staffPage.route('**/api/ai/analyze', sophieRouteHandler);
  await sophieCard.click();
  await staffPage.waitForFunction(() => /Sophie Gagnon/.test(document.getElementById('case-detail-title')?.textContent ?? ''));
  for (const hiddenSel of ['#ai-decision-card', '#ai-claimability-box']) {
    assert.equal(await staffPage.locator(hiddenSel).isVisible(), false, `${hiddenSel} must reset hidden on newly opened consultation`);
  }
  assert.equal(await staffPage.locator('#ai-references-list li').count(), 0, 'prior references must clear on newly opened consultation');
  assert.doesNotMatch(
    await staffPage.locator('#ai-clinical-panel').innerText(),
    /Règle 31|voyage|diarrhée|Vietnam/i,
    'prior Santé voyage AI must never spill into newly opened consultation',
  );
  await staffPage.locator('#tech-confirm-btn').click();
  await staffPage.waitForFunction(() => {
    const loader = document.getElementById('ai-analysis-loading');
    const status = document.getElementById('ai-panel-status')?.textContent ?? '';
    return Boolean((loader && !loader.hidden) || /Analyse clinique en cours/.test(status));
  });
  for (const hiddenSel of ['#ai-decision-card', '#ai-claimability-box']) {
    assert.equal(await staffPage.locator(hiddenSel).isVisible(), false, `${hiddenSel} must remain hidden while new case AI loads`);
  }
  assert.equal(await staffPage.locator('#ai-references-list li').count(), 0, 'references must stay empty while new case AI loads');
  holdSophieAi = false;
  releaseSophieAi();
  await staffPage.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });
  await staffPage.unroute('**/relay/v1/handoff/pharmacy-ai-analyze', sophieRouteHandler);
  await staffPage.unroute('**/api/ai/analyze', sophieRouteHandler);
  assert.doesNotMatch(await staffPage.locator('#ai-clinical-panel').innerText(), /voyage|Vietnam|Règle 31/i);

  // Permanent deletion via right rail × button (cancel keeps case; confirm deletes permanently).
  await staffPage.locator('#rail-delete-case-btn').click();
  await staffPage.locator('#delete-case-confirm-dialog[open]').waitFor();
  await staffPage.locator('#delete-case-confirm-cancel').click();
  await staffPage.locator('#delete-case-confirm-dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await staffPage.locator('#case-detail').isVisible(), true);

  await staffPage.locator('#rail-delete-case-btn').click();
  await staffPage.locator('#delete-case-confirm-dialog[open]').waitFor();
  await staffPage.locator('#delete-case-confirm-ok').click();
  await staffPage.locator('#delete-case-confirm-dialog[open]').waitFor({ state: 'detached' });
  await staffPage.locator('#case-detail').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await staffPage.locator('#case-list').innerText(), /Sophie Gagnon/);

  // 5. Autonomous flow with 0-10 scale intensity persistence -> non-PII /remise Aperçu never leaks name, RAMQ, or photo.
  const autoPage = await patientCtx.newPage();
  await autoPage.goto(`${origin}/formulaire`);
  await autoPage.locator('#public-reason').fill('Douleur au dos depuis 3 jours');
  await autoPage.locator('#intake-photo-input').setInputFiles({
    name: 'rash.png',
    mimeType: 'image/png',
    buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'),
  });
  await autoPage.locator('#intake-photo-preview-wrap').waitFor({ state: 'visible' });
  await autoPage.locator('#stage-next').click();
  await autoPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  const scaleCard = autoPage.locator('#ai-questions-host .ai-question-card', { has: autoPage.locator('.ai-scale-group') });
  assert.equal(await scaleCard.count(), 1);
  const pill7 = scaleCard.locator('.ai-scale-group button[data-value="7"]');
  await pill7.click();
  assert.equal(await pill7.getAttribute('aria-pressed'), 'true');
  assert.match(await scaleCard.locator('.ai-scale-value').innerText(), /7 \/ 10/);
  await autoPage.locator('#stage-next').click();
  await autoPage.locator('#stage-next').click();
  await autoPage.locator('#private-firstName').fill('Autonome');
  await autoPage.locator('#private-lastName').fill('Privee');
  await autoPage.locator('#private-phone').fill('5145550199');
  await autoPage.locator('#private-ramq').fill('PRIA90010100');
  await autoPage.locator('#private-sex button[data-value="other"]').click();
  await autoPage.locator('#stage-next').click();
  await autoPage.locator('#stage-review').waitFor({ state: 'visible' });
  assert.match(await autoPage.locator('#review-summary').innerText(), /7\/10/);
  await autoPage.locator('#patient-privacy-consent').check();
  await autoPage.locator('#handoff-submit').click();
  await autoPage.locator('#handoff-link').waitFor({ state: 'visible' });
  const remUrl = await autoPage.locator('#handoff-link').getAttribute('href');

  const visitorCtx = await openContext({ width: 390, height: 844 });
  const visitorPage = await visitorCtx.newPage();
  await visitorPage.goto(remUrl);
  await visitorPage.locator('#apercu-panel').waitFor({ state: 'visible' });
  const apercuHtml = await visitorPage.locator('#apercu-panel').innerHTML();
  const apercuText = await visitorPage.locator('#apercu-panel').innerText();
  assert.match(apercuText, /Consultation/);
  assert.match(apercuText, /Douleur au dos depuis 3 jours/);
  assert.doesNotMatch(apercuText, /Autonome|Privee|PRIA90010100|5145550199/);
  assert.doesNotMatch(apercuHtml, /data:image\//);

  // 6. Language selection works at Stage 0, locks/hides after leaving Stage 0, and translated controls
  // (Ajouter une photo, Précisions complémentaires, targeted AI questions) load cleanly in target language
  // while voice dictation remains removed.
  const localeCtx = await openContext({ width: 390, height: 844 });
  const localePage = await localeCtx.newPage();
  await localePage.goto(`${origin}/formulaire?lang=fr`);
  await localePage.locator('#public-reason').waitFor({ state: 'visible' });
  await localePage.locator('#lang').selectOption('zh-Hans');
  await localePage.waitForFunction(() => document.documentElement.lang === 'zh-Hans');
  assert.equal(await localePage.locator('#intake-dictate-btn').count(), 0);
  assert.equal((await localePage.locator('#intake-photo-label-text').innerText()).trim(), '添加照片');
  await localePage.locator('#public-reason').fill('喉咙痛和发烧2天');
  const payloadCountBefore = aiPayloads.length;
  await localePage.locator('#stage-next').click();
  await localePage.locator('#stage-1').waitFor({ state: 'visible' });
  assert.equal(await localePage.locator('#lang').isDisabled(), true, 'lang selector locked after Stage 0');
  assert.equal(await localePage.locator('#intake-preferences').isVisible(), false, 'lang selector hidden after Stage 0');
  await localePage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await localePage.locator('#intake-classic-symptoms summary').click();
  const stage1ZhText = await localePage.locator('#stage-1').innerText();
  assert.match(stage1ZhText, /补充说明（选填）/);
  assert.doesNotMatch(stage1ZhText, /Précisions complémentaires|Actualiser les questions|Avez-vous|Depuis quand/);
  const zhQuestions = await localePage.locator('#ai-questions-host').innerText();
  assert.match(zhQuestions, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(zhQuestions, /Avez-vous|Depuis quand|Quelle est|Êtes-vous|Difficulté à respirer/);
  const zhPayload = aiPayloads.slice(payloadCountBefore)
    .map((entry) => { try { return JSON.parse(entry.body); } catch { return null; } })
    .find((entry) => entry?.locale === 'zh-Hans' && entry?.category);
  assert.ok(zhPayload, 'expected an AI question request in Simplified Chinese');

  // Verify Vietnamese also switches cleanly at Stage 0 and produces Vietnamese Stage 1 Q&A + Photo.
  const viPage = await localeCtx.newPage();
  await viPage.goto(`${origin}/formulaire?lang=fr`);
  await viPage.locator('#public-reason').waitFor({ state: 'visible' });
  await viPage.locator('#lang').selectOption('vi');
  await viPage.waitForFunction(() => document.documentElement.lang === 'vi');
  assert.equal(await viPage.locator('#intake-dictate-btn').count(), 0);
  assert.equal((await viPage.locator('#intake-photo-label-text').innerText()).trim(), 'Thêm ảnh');
  await viPage.locator('#public-reason').fill('Đau họng và sốt 2 ngày');
  await viPage.locator('#stage-next').click();
  await viPage.locator('#stage-1').waitFor({ state: 'visible' });
  await viPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  const viQuestions = await viPage.locator('#ai-questions-host').innerText();
  assert.match(viQuestions, /[ăâđêôơư]/i);
  assert.doesNotMatch(viQuestions, /Avez-vous|Depuis quand|Quelle est|Êtes-vous|Difficulté à respirer/);
  assert.equal((await viPage.locator('#intake-classic-symptoms-summary').innerText()).trim(), 'Chi tiết bổ sung (không bắt buộc)');
  await localeCtx.close();

  // 6b. Selecting Spanish on Stage 0 localizes every stage, AI Q&A, extra details & receipt with zero French leaks.
  const esCtx = await openContext({ width: 390, height: 844 });
  const esPage = await esCtx.newPage();
  const ES_FR_LEAK_RE = /Pharmacie · Québec|Mes demandes|Accueil|Dicter|Ajouter une photo|Retirer la photo|Actualiser les questions|Précisions complémentaires|Enregistrer le code QR|Pour quelle raison|Avez-vous|Depuis quand|Effacer le brouillon|M’envoyer le formulaire/;
  await esPage.goto(`${origin}/formulaire?lang=fr`);
  await esPage.locator('#public-reason').waitFor({ state: 'visible' });
  await esPage.locator('#lang').selectOption('es');
  await esPage.waitForFunction(() => document.documentElement.lang === 'es');
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Stage 0 Spanish has zero French chrome');
  await esPage.locator('#public-reason').fill('Dolor de garganta fuerte desde hace 3 días');
  await esPage.locator('#stage-next').click();
  await esPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await esPage.locator('#intake-classic-symptoms summary').click();
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Stage 1 Spanish has zero French chrome');
  await esPage.locator('#stage-next').click();
  await esPage.locator('#stage-2').waitFor({ state: 'visible' });
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Stage 2 Spanish has zero French chrome');
  await esPage.locator('#stage-next').click();
  await esPage.locator('#private-firstName').waitFor({ state: 'visible' });
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Stage 3 Spanish has zero French chrome');
  await esPage.locator('#private-firstName').fill('Carlos');
  await esPage.locator('#private-lastName').fill('Mendoza');
  await esPage.locator('#private-phone').fill('5145550177');
  await esPage.locator('#private-ramq').fill('MENC95031500');
  await esPage.locator('#private-sex button[data-value="male"]').click();
  await esPage.locator('#stage-next').click();
  await esPage.locator('#stage-review').waitFor({ state: 'visible' });
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Stage 4 review Spanish has zero French chrome');
  await esPage.locator('#patient-privacy-consent').check();
  await esPage.locator('#handoff-submit').click();
  await esPage.locator('#handoff-link').waitFor({ state: 'visible' });
  assert.equal((await esPage.locator('#handoff-email-send').innerText()).trim(), 'Enviarme el formulario por correo');
  assert.doesNotMatch(await esPage.locator('body').innerText(), ES_FR_LEAK_RE, 'Receipt Spanish has zero French chrome');
  await esCtx.close();

  // 7. COU hides the free-text reason, still loads targeted COU questions, and advances cleanly.
  const couCtx = await openContext({ width: 390, height: 844 });
  const couPage = await couCtx.newPage();
  await couPage.goto(`${origin}/formulaire?lang=fr`);
  await couPage.locator('#intake-category-cards button[data-category="cou"]').click();
  assert.equal(await couPage.locator('#public-reason').isVisible(), false);
  assert.equal(await couPage.locator('#public-reason').evaluate((el) => el.closest('.field')?.hidden === true), true);
  await couPage.locator('#stage-next').click();
  await couPage.locator('#stage-1').waitFor({ state: 'visible' });
  await couPage.locator('#ai-questions-host .ai-question-card[data-question-id="cou_delay"]').waitFor({ state: 'visible' });
  assert.equal(await couPage.locator('#form-error').isVisible(), false);
  const couText = await couPage.locator('#ai-questions-host').innerText();
  assert.match(couText, /délai|rapport|24 h/i);
  assert.match(await couPage.locator('#ai-questions-status').innerText(), /Contraception orale d’urgence/i);
  await couPage.locator('#stage-next').click();
  await couPage.locator('#stage-2').waitFor({ state: 'visible' });
  await couCtx.close();

  // 8. Hypertension produces targeted blood-pressure questions without fixed-form safety topics.
  const bpCtx = await openContext({ width: 390, height: 844 });
  const bpPage = await bpCtx.newPage();
  await bpPage.goto(`${origin}/formulaire?lang=fr`);
  await bpPage.locator('#intake-category-cards button[data-category="consultation"]').click();
  await bpPage.locator('#public-reason').fill('Tension artérielle élevée');
  await bpPage.locator('#stage-next').click();
  await bpPage.locator('#ai-questions-host .ai-question-card[data-question-id="bp_redflag"]').waitFor({ state: 'visible' });
  assert.equal(await bpPage.locator('#ai-questions-host .ai-question-card').count(), 5);
  const bpText = await bpPage.locator('#ai-questions-host').innerText();
  assert.match(bpText, /tension|pression|systolique|diastolique/i);
  assert.doesNotMatch(bpText, /grossesse|enceinte|allerg|intolér|taille|poids|tabac|alcool|fume|smok|pregnan|height|weight/i);
  await bpPage.locator('#stage-next').click();
  await bpPage.locator('#stage-2').waitFor({ state: 'visible' });
  await bpCtx.close();

  // 9. When /ai-questions is slow, Stage 1 displays a localized loading skeleton without French flash,
  // then renders target-language questions once the response arrives.
  const slowCtx = await openContext({ width: 390, height: 844 });
  const slowPage = await slowCtx.newPage();
  let slowClosed = false;
  await slowPage.route('**/relay/v1/handoff/ai-questions', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1800));
    if (slowClosed) return route.abort().catch(() => {});
    return route.fallback().catch(() => {});
  });
  await slowPage.goto(`${origin}/formulaire?lang=zh-Hans`);
  await slowPage.locator('#intake-category-cards button[data-category="consultation"]').click();
  await slowPage.locator('#public-reason').fill('喉咙痛');
  await slowPage.locator('#stage-next').click();
  await slowPage.locator('#ai-questions-host .ai-questions-skeleton').waitFor({ state: 'visible', timeout: 2500 });
  assert.equal(await slowPage.locator('#ai-questions-host').getAttribute('aria-busy'), 'true');
  assert.equal(await slowPage.locator('#ai-questions-host .ai-question-card').count(), 0);
  await slowPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await slowPage.locator('#ai-questions-host').getAttribute('aria-busy'), 'false');
  assert.ok(await slowPage.locator('#ai-questions-host .ai-question-card').count() >= 5);
  assert.doesNotMatch(await slowPage.locator('#ai-questions-host').innerText(), /Avez-vous|Depuis quand/);
  slowClosed = true;
  await slowCtx.close();

  // 10. Desktop "Continue on my phone" button opens a zero-PHI QR modal preserving language and category,
  // hides once past Stage 0, and stays hidden on mobile viewports.
  const desktopCtx = await openContext({ width: 1440, height: 900 });
  const desktopPage = await desktopCtx.newPage();
  await desktopPage.goto(`${origin}/formulaire?lang=fr`);
  await desktopPage.locator('#phone-handoff-btn').waitFor({ state: 'visible' });
  assert.match(await desktopPage.locator('#phone-handoff-btn').innerText(), /Continuer sur mon téléphone/);
  await desktopPage.locator('#lang').selectOption('en');
  await desktopPage.waitForFunction(() => document.documentElement.lang === 'en');
  assert.match(await desktopPage.locator('#phone-handoff-btn').innerText(), /Continue on my phone/);
  await desktopPage.locator('#intake-category-cards button[data-category="voyage"]').click();
  await desktopPage.locator('#phone-handoff-btn').click();
  await desktopPage.locator('#phone-handoff-dialog[open]').waitFor({ state: 'visible' });
  await desktopPage.waitForFunction(() => (document.getElementById('phone-handoff-qr')?.width || 0) >= 120);
  const qrBuffer = await desktopPage.locator('#phone-handoff-qr').screenshot();
  const parsedQr = PNG.sync.read(qrBuffer);
  const decodedQr = jsQR(new Uint8ClampedArray(parsedQr.data), parsedQr.width, parsedQr.height, {
    inversionAttempts: 'attemptBoth',
  })?.data;
  assert.ok(decodedQr, 'desktop phone-handoff QR must decode cleanly');
  const parsedHandoffUrl = new URL(decodedQr);
  assert.equal(parsedHandoffUrl.pathname, '/formulaire');
  assert.equal(parsedHandoffUrl.searchParams.get('lang'), 'en');
  assert.equal(parsedHandoffUrl.searchParams.get('cat'), 'voyage');
  assert.equal(parsedHandoffUrl.hash, '');
  await desktopPage.locator('#phone-handoff-close').click();
  assert.equal(await desktopPage.locator('#phone-handoff-dialog[open]').count(), 0);
  await desktopPage.locator('#public-reason').fill('Trip vaccines');
  await desktopPage.locator('#stage-next').click();
  await desktopPage.locator('#stage-1').waitFor({ state: 'visible' });
  assert.equal(await desktopPage.locator('#phone-handoff-btn').isVisible(), false, 'phone-handoff hides after Stage 0');
  await desktopCtx.close();

  const mobileCtx = await openContext({ width: 390, height: 844 });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(decodedQr);
  await mobilePage.locator('#intake-category-cards button[data-category="voyage"][aria-checked="true"]').waitFor({ state: 'visible' });
  assert.equal(await mobilePage.evaluate(() => document.documentElement.lang), 'en');
  assert.equal(await mobilePage.locator('#phone-handoff-btn').isVisible(), false, 'phone-handoff stays hidden on mobile');
  await mobileCtx.close();

  // 11. Vietnamese diacritic-free "Bi ho" preserves patientLocale='vi', translates to French SOAP-S + SOAP note,
  // propagates Tech notes + subjectiveSummary on Tech confirm without surfacing internal MCP/DKG branding or PII leaks.
  const viBiHoPage = await patientCtx.newPage();
  await viBiHoPage.goto(qrHref);
  await viBiHoPage.locator('#view-form').waitFor({ state: 'visible' });
  await viBiHoPage.locator('#lang').selectOption('vi');
  await viBiHoPage.waitForFunction(() => document.documentElement.lang === 'vi');
  await viBiHoPage.locator('#intake-category-cards button[data-category="consultation"]').click();
  await viBiHoPage.locator('#public-reason').fill('Bi ho');
  await viBiHoPage.locator('#stage-next').click();
  await viBiHoPage.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await viBiHoPage.locator('#stage-next').click();
  await viBiHoPage.locator('#stage-next').click();
  await viBiHoPage.locator('#private-firstName').fill('Nam');
  await viBiHoPage.locator('#private-lastName').fill('Pham');
  await viBiHoPage.locator('#private-phone').fill('5145550177');
  await viBiHoPage.locator('#private-ramq').fill('PHAN65010100');
  await viBiHoPage.locator('#private-sex button[data-value="male"]').click();
  await viBiHoPage.locator('#stage-next').click();
  await viBiHoPage.locator('#stage-review').waitFor({ state: 'visible' });
  await viBiHoPage.locator('#patient-privacy-consent').check();
  await viBiHoPage.locator('#handoff-submit').click();
  await viBiHoPage.locator('#direct-sent-box').waitFor({ state: 'visible' });
  await viBiHoPage.close();

  const capturedBiHoAnalyze = [];
  await staffPage.route('**/api/ai/translate', async (route) => {
    await safeFulfill(route, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        translated: true,
        source: 'cql',
        model: 'DeepSeek-V4.1-Flash-1214',
        region: 'ca-bc-direct',
        sourceLocale: 'vi',
        targetLocale: 'fr',
        motif: 'Toux',
        subjectiveSummary: 'Motif : Toux sèche aiguë sans drapeau rouge respiratoire.',
        dynamicQa: [],
        clinicalTexts: {},
      }),
    });
  });
  await staffPage.route('**/relay/v1/handoff/pharmacy-ai-analyze', async (route) => {
    const raw = route.request().postData() || '{}';
    capturedBiHoAnalyze.push(JSON.parse(raw));
    await safeFulfill(route, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        source: 'cql',
        model: 'DeepSeek-V4.1-Flash-1214',
        region: 'ca-bc-direct',
        aiMeta: {
          provider: 'cql',
          providerLabel: 'CQL Canada direct (Colombie-Britannique) via proxy Montréal (ca-montreal-1)',
          model: 'DeepSeek-V4.1-Flash-1214',
          modelDisplay: 'DeepSeek-V4.1-Flash-1214 (CQL Canada · ZDR)',
          region: 'ca-bc-direct',
          proxyRegion: 'ca-montreal-1',
          reasoningEffort: 'low',
          zdrEnforced: true,
        },
        knowledgeMeta: {
          source: 'dkg-pharmasoins',
          transport: 'mcp-rpc',
          matchedProtocols: [{ id: 'toux-aigue', title: 'Toux aiguë et symptômes respiratoires' }],
          matchedBillingActs: [{ id: 'regle-30', title: 'Règle 30 — Condition courante' }],
        },
        decisionRapide: {
          triage: 'pharmacy-treatable',
          headline: 'Toux aiguë sans drapeau rouge',
          rationale: 'Évaluation clinique en pharmacie possible après validation DSQ et allergies.',
          attentionPoints: ['Confirmer absence de dyspnée et prise d’IECA'],
        },
        claimability: {
          status: 'verify-criteria',
          rule: 'Règle 30',
          title: 'Condition courante / service à 0 $ si MVL hors annexe I',
          rationale: 'Vérifier admissibilité selon traitement retenu.',
          conditionsToVerify: ['Vérifier drapeaux rouges et profil DSQ'],
        },
        planRapide: [
          { id: 'p1', category: 'Conseil', label: 'Mesures non pharmacologiques et sirop adapté', detail: 'Miel, hydratation, DXM au besoin' },
        ],
        explainer: { factsUsed: ['Toux traduite du vietnamien'], reasoningSteps: ['Origine virale probable sans drapeau rouge'], missingInfo: [] },
        patientSummary: 'Hydratez-vous bien et reconsultez si fièvre, essoufflement ou toux > 3 semaines.',
        soapDraft: [
          'S — Subjectif :',
          'Toux aiguë évoluant sans drapeau rouge rapporté.',
          '',
          'O — Objectif :',
          'Âge et profil validés au dossier.',
          '',
          'A — Analyse :',
          'Toux aiguë d’allure virale sans critère de gravité ; exclusion dyspnée et médication à risque au DSQ.',
          '',
          'P — Plan d’intervention :',
          '- Hydratation, miel le soir si toléré, option antitussive/expectorante après validation DSQ ; reconsulter si aggravation ou > 3 semaines.',
        ].join('\n'),
        template: 'soap',
        actType: 'otc-recommendation',
      }),
    });
  });

  await staffPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const namCard = staffPage.locator('#case-list .case-card-btn', { hasText: 'Nam Pham' });
  await namCard.waitFor({ state: 'visible', timeout: 15_000 });
  await namCard.click();
  await staffPage.waitForFunction(() => /Nam Pham/.test(document.getElementById('case-detail-title')?.textContent ?? ''));
  await staffPage.waitForFunction(() => /Toux sèche aiguë/.test(document.getElementById('case-answers')?.textContent ?? ''));

  // Before Tech confirmation, Pharmacist AI is NOT auto-called.
  assert.equal(capturedBiHoAnalyze.length, 0);
  assert.equal(await staffPage.locator('#ai-decision-card').isVisible(), false);

  // Tech adds plain note (no AI call) then confirms -> unified AI receives patientLocale, motif, subjectiveSummary & Tech notes.
  await staffPage.locator('#case-note-input').fill('Température 37,8 °C, aucune dyspnée.');
  await staffPage.locator('#save-case-note').click();
  await staffPage.waitForFunction(() => /Note enregistrée/.test(document.getElementById('tech-ingest-status')?.textContent ?? ''));
  await staffPage.locator('#tech-confirm-btn').click();
  await staffPage.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });

  assert.equal(capturedBiHoAnalyze.length, 1);
  assert.equal(capturedBiHoAnalyze[0].patientLocale, 'vi');
  assert.equal(capturedBiHoAnalyze[0].sourceLocale, 'vi');
  assert.equal(capturedBiHoAnalyze[0].motif, 'Toux');
  assert.match(capturedBiHoAnalyze[0].subjectiveSummary ?? '', /Toux sèche aiguë/);
  assert.ok(Array.isArray(capturedBiHoAnalyze[0].notes) && capturedBiHoAnalyze[0].notes.some((n) => /37,8 °C/.test(String(n))));

  assert.equal(await staffPage.locator('#ai-dkg-sources-box').count(), 0);
  assert.equal(await staffPage.locator('#tech-ai-guidance').count(), 0);
  assert.equal(await staffPage.locator('#tech-ai-refresh-btn').count(), 0);
  assert.doesNotMatch(await staffPage.locator('body').innerText(), /Pharmasoins MCP|DKG clinique/i);
  await staffPage.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  assert.match(await staffPage.locator('#ai-claimability-rule').innerText(), /Règle 30/);
  const soapVal = await staffPage.locator('#eval-assessment').inputValue();
  assert.match(soapVal, /S — Subjectif/);
  assert.match(soapVal, /Toux aiguë/);
  assert.doesNotMatch(soapVal, /Bi ho/i);

  await staffPage.setViewportSize({ width: 390, height: 844 });
  const overflow390 = await staffPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow390 <= 1, `unexpected 390px overflow on tableau with claimability side card: ${overflow390}px`);
  await staffPage.setViewportSize({ width: 1440, height: 900 });

  await minhCard.click();
  await staffPage.waitForFunction(() => /Minh Nguyen/.test(document.getElementById('case-detail-title')?.textContent ?? ''));
  assert.equal(await staffPage.locator('#ai-dkg-sources-box').count(), 0);

  await staffPage.unroute('**/api/ai/translate');
  await staffPage.unroute('**/relay/v1/handoff/pharmacy-ai-analyze');

  assert.ok(aiPayloads.length >= 4, `expected captured AI endpoint calls, got ${aiPayloads.length}`);
  const combinedAiPayloads = aiPayloads.map((p) => `${p.path}:${p.body}`).join('\n')
    + '\n' + JSON.stringify(capturedBiHoAnalyze);
  const piiRe = /Léa|Tremblay|TREL92051200|5145550133|Autonome|Privee|PRIA90010100|5145550199|Minh|Nguyen|NGUM90010100|5145550188|Sophie|Gagnon|GAGS91040400|5145550144|(?<!Việt\s)\bNam\b|\bPham\b|PHAN65010100|5145550177|data:image\//i;
  const leak = combinedAiPayloads.match(piiRe);
  assert.equal(
    leak ? `${leak[0]} @ ${combinedAiPayloads.slice(Math.max(0, leak.index - 60), leak.index + 80)}` : null,
    null,
    'zero patient PII or base64 photo ever sent to AI endpoints',
  );

  assert.deepEqual(errors, []);
  console.log('PASS ai-intake-browser: email signup, dual QR, 5-step Clinixio flow, live alert, Décision rapide, Boîte à outils & non-PII Aperçu');
} finally {
  await browser.close();
  await runner.mf.dispose();
  await fs.rm(dir, { recursive: true, force: true });
}
