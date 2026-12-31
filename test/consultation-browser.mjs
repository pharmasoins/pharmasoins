// Synthetic browser harness for the consultation module. Not part of `npm test`.
// Starts the real collecte app with the consultation module mounted and drives the guest path, the
// staged patient form, the language contract, the print view and the grouped pharmacist workspace in
// Chromium at 1440/768/390/320 px. Screenshots are written to /tmp/opencode.
//
// PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs \
// CHROME_PATH=/path/to/chrome \
// node test/consultation-browser.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import net from 'node:net';
import { randomBytes, scryptSync } from 'node:crypto';
import { CollecteStore } from '../clinical/collecte-store.mjs';
import { createCollecteService } from '../clinical/collecte.mjs';
import { createCollecteApp } from '../clinical/collecte-http.mjs';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { createConsultationService } from '../clinical/consultation/service.mjs';
import { mountConsultation } from '../clinical/consultation/http.mjs';
import { createStaffAuth } from '../clinical/consultation/staff-auth.mjs';
import { createTestAssistantTransport, openingQuestion } from '../clinical/consultation/assistant.mjs';
import { CATALOG } from '../clinical/consultation/i18n.mjs';
import { createRequire } from 'node:module';
import { auditRenderedContrast, auditDisabledStates, focusRingContrast } from './theme-contrast.mjs';
const harnessRequire = createRequire(import.meta.url);
const jsQRDecoder = harnessRequire(process.env.JSQR_MODULE || '/tmp/qr-oracle/node_modules/jsqr');
const { PNG } = harnessRequire(process.env.PNGJS_MODULE || '/tmp/qr-oracle/node_modules/pngjs');

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const ORIGIN = 'https://aipharmagent.com';
const PASSWORD = 'synthetic-browser-pass';
const STAFF_PASSWORD = 'synthetic-staff-pass';
const PHARMACY = 'pharmacie-test-synthetique';
const OTHER_PHARMACY = 'pharmacie-synthetique-alpha';
const SHOT_DIR = process.env.SHOT_DIR || '/tmp/opencode';
const PRIVATE = {
  fullName: 'Patient Fictif Navigateur',
  dob: '1985-04-12',
  phone: '555-0177',
  allergies: 'Allergie fictive aux arachides',
};
const PUBLIC = {
  reason: 'Démangeaisons fictives au bras depuis deux jours.',
  onset: 'Depuis deux jours',
  associated: 'Aucun autre symptôme rapporté.',
  tried: 'Crème fictive pendant un jour, effet partiel.',
};
const LOCALES = Object.keys(CATALOG);
const STAFF_LOCALES = ['fr', 'en'];
async function setStaffLang(page, locale) {
  if (!(await page.locator('#settings-dialog[open]').count())) await page.click('#settings-open');
  await page.selectOption('#language', locale);
  await page.waitForFunction((expected) => document.documentElement.lang === expected, locale);
  await page.click('#settings-close');
}
// Same-origin staff API used where the Wave 2 dashboard deliberately has no dedicated control
// (the new-Rx technician flow is no longer a primary tab), so the browser harness still drives the
// real server contract with the real cookie session and CSRF token.
const staffApi = async (page, path, { method = 'GET', body } = {}) => page.evaluate(async ({ path, method, body }) => {
  const session = await (await fetch('/consultation/api/staff/session', { cache: 'no-store' })).json();
  const response = await fetch(`/consultation${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-consultation-csrf': session.csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, ...(await response.json().catch(() => ({}))) };
}, { path, method, body });

const results = [];
const check = (name, condition, detail = '') => {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
};

function hash(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const value = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return value;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consultation-browser-'));
const dbFile = path.join(dir, 'db.sqlite');
const port = await freePort();
const LOCAL_ORIGIN = `http://127.0.0.1:${port}`;
const sessionKey = randomBytes(32);
const collecteStore = new CollecteStore(dbFile);
const consultationStore = new ConsultationStore(dbFile);
const collecteService = createCollecteService({
  pharmacyId: PHARMACY, name: 'Pharmacie Pharmasoins',
  displayBaseUrl: 'https://aipharmagent.com/collecte/p', store: collecteStore,
});
const otherCollecteService = createCollecteService({
  pharmacyId: OTHER_PHARMACY, name: 'Pharmacie synthétique Alpha',
  displayBaseUrl: 'https://aipharmagent.com/collecte/p', store: collecteStore,
});
const backupDir = path.join(dir, 'consultation-backups');
const consultationService = createConsultationService({
  store: consultationStore, backupKey: randomBytes(32), backupDir,
});
const staffAccounts = {
  owner: { pharmacyId: PHARMACY, hash: hash(STAFF_PASSWORD), role: 'pharmacist' },
  alpha: { pharmacyId: OTHER_PHARMACY, hash: hash(STAFF_PASSWORD) },
};
const app = createCollecteApp({
  services: { [PHARMACY]: collecteService, [OTHER_PHARMACY]: otherCollecteService },
  staffAccounts,
  staffSessionRevocation: {
    isRevoked: (sid) => collecteStore.isStaffSessionRevoked(sid),
    revoke: (sid, at) => collecteStore.revokeStaffSession(sid, at),
  },
  sessionKey, origin: LOCAL_ORIGIN, secureCookies: false,
});
mountConsultation(app, {
  store: consultationStore, service: consultationService, staffAccounts,
  staffAuth: createStaffAuth({ store: consultationStore, accounts: staffAccounts }),
  sessionKey, origin: LOCAL_ORIGIN, secureCookies: false,
  patientLimit: 5000, staffLimit: 5000, loginLimit: 500,
});
const server = app.listen(port, '127.0.0.1');
await once(server, 'listening');
const local = `${LOCAL_ORIGIN}/consultation`;

// Second instance with a fake provider: the first turn returns a red flag, the second completes the
// interview, so both terminal paths can be driven in a real browser (the main instance stays
// unconfigured).
const EMERGENCY_QUESTION = 'Question du modèle jamais affichée?';
let fakeProviderCalls = 0;
const fakeTransport = async () => {
  fakeProviderCalls += 1;
  if (fakeProviderCalls === 1) {
    return JSON.stringify({
      locale: 'fr', nextQuestion: EMERGENCY_QUESTION, complete: false, collected: {},
      redFlags: ['chest-pain'], missing: [], requestedHuman: false,
    });
  }
  return JSON.stringify({
    locale: 'fr', nextQuestion: 'Question ignorée?', complete: true, collected: {},
    redFlags: [], missing: [], requestedHuman: false,
  });
};
const emergencyPort = await freePort();
const emergencyOrigin = `http://127.0.0.1:${emergencyPort}`;
const emergencyStore = new ConsultationStore(':memory:');
const emergencyService = createConsultationService({
  store: emergencyStore,
  assistant: { enabled: true, processor: 'deepseek', approvedAssessmentRef: 'test-fixture', key: 'k'.repeat(32) },
  assistantTransport: createTestAssistantTransport(fakeTransport),
});
const emergencyApp = createCollecteApp({
  services: { [PHARMACY]: collecteService, [OTHER_PHARMACY]: otherCollecteService }, staffAccounts, sessionKey,
  origin: emergencyOrigin, secureCookies: false,
});
mountConsultation(emergencyApp, {
  store: emergencyStore, service: emergencyService, staffAccounts,
  staffAuth: createStaffAuth({ store: emergencyStore, accounts: staffAccounts }),
  sessionKey,
  origin: emergencyOrigin, secureCookies: false,
  patientLimit: 5000, staffLimit: 5000, loginLimit: 500,
});
const emergencyServer = emergencyApp.listen(emergencyPort, '127.0.0.1');
await once(emergencyServer, 'listening');
const emergencyBase = `${emergencyOrigin}/consultation`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || chromium.executablePath(), args: ['--no-sandbox'],
});

async function newPage(viewport, { locale = 'fr-CA', timezoneId } = {}) {
  const context = await browser.newContext({ viewport, locale, permissions: [], ...(timezoneId ? { timezoneId } : {}) });
  const page = await context.newPage();
  const errors = [];
  const external = [];
  const requests = [];
  page.on('pageerror', (error) => { errors.push(error.message); if (process.env.DEBUG_BROWSER) console.log('PAGEERROR', error.message); });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/Failed to load resource: the server responded with a status of (400|401|403|404|409|413|429)/.test(message.text())) return;
    errors.push(message.text());
  });
  page.on('request', (request) => {
    const url = request.url();
    requests.push(url);
    if (!url.startsWith(local) && !url.startsWith('data:') && !url.startsWith(emergencyBase)) external.push(url);
  });
  return { context, page, errors, external, requests };
}

async function noOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`no horizontal overflow (${label})`, overflow <= 1, `${overflow}px`);
}

async function shot(page, name, { fullPage = false } = {}) {
  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage });
  } catch {
    // A screenshot failure must not fail the run.
  }
}

async function openSignIn(page) {
  await page.click('#signin-open');
  await page.waitForSelector('#auth-panel:not(.hidden)');
}

async function signIn(page, email, { register = true } = {}) {
  await openSignIn(page);
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click(register ? '#register-submit' : '#login-submit');
  await page.waitForSelector('#app:not(.hidden)');
}

async function newCase(page) {
  await page.click('#nav-new');
  await page.waitForSelector('#draft-panel:not(.hidden)');
  await page.waitForSelector('#q-reason');
}

async function goStage(page, target) {
  for (let index = 0; index < 4; index += 1) {
    const current = await page.evaluate(() => {
      const review = document.querySelector('#stage-review');
      if (review && !review.classList.contains('hidden')) return '3';
      const step = document.querySelector('#progress li[aria-current="step"]');
      return (step?.textContent ?? '').slice(0, 1);
    });
    if (current === String(target)) return;
    await page.click('#stage-next');
    await page.waitForTimeout(80);
  }
}

async function guestStage(page, target) {
  for (let index = 0; index < 4; index += 1) {
    const current = await page.evaluate(() => {
      const review = document.querySelector('#guest-stage-review');
      if (review && !review.classList.contains('hidden')) return '3';
      const step = document.querySelector('#guest-progress li[aria-current="step"]');
      return (step?.textContent ?? '').slice(0, 1);
    });
    if (current === String(target)) return;
    await page.click('#guest-next');
    await page.waitForTimeout(80);
  }
}

try {
  // ---- 1. public entry: every lang link beats a conflicting stored preference ----
  const entry = await newPage({ width: 390, height: 820 });
  await entry.page.goto(`${local}/?lang=xx`);
  await entry.page.waitForSelector('#start-panel:not(.hidden)');
  check('an invalid ?lang= falls back to French', await entry.page.evaluate(() => document.documentElement.lang) === 'fr');
  await entry.page.evaluate(() => localStorage.setItem('consultation:lang', 'en'));
  for (const locale of LOCALES) {
    await entry.page.goto(`${local}/?lang=${locale}`);
    await entry.page.waitForSelector('#start-panel:not(.hidden)');
    const lang = await entry.page.evaluate(() => document.documentElement.lang);
    check(`lang link ${locale} beats the stored preference`, lang === locale, lang);
    check(`lang link ${locale} localizes the title`, await entry.page.title() === CATALOG[locale].draft.title);
    check(`lang link ${locale} localizes the primary start action`,
      await entry.page.textContent('#guest-start') === CATALOG[locale].steps.guestStart);
  }
  await entry.context.close();

  // Blocked storage is safe.
  const blockedContext = await browser.newContext({ viewport: { width: 390, height: 820 }, locale: 'fr-CA' });
  await blockedContext.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new Error('storage-blocked'); },
    });
  });
  const blocked = await blockedContext.newPage();
  const blockedErrors = [];
  blocked.on('pageerror', (error) => blockedErrors.push(error.message));
  await blocked.goto(`${local}/?lang=vi`);
  await blocked.waitForSelector('#start-panel:not(.hidden)');
  check('blocked storage still honours ?lang=', await blocked.evaluate(() => document.documentElement.lang) === 'vi');
  await blocked.goto(`${local}/`);
  await blocked.waitForSelector('#start-panel:not(.hidden)');
  check('blocked storage falls back to French without an error', await blocked.evaluate(() => document.documentElement.lang) === 'fr');
  check('blocked storage raises no page error', blockedErrors.length === 0, blockedErrors.join(' | '));
  await blockedContext.close();

  // The public patient page no longer advertises the old account/sign-in route.
  const publicPatient = fs.readFileSync(new URL('../site/patient.html', import.meta.url), 'utf8');
  check('the public patient page has no old sign-in CTA', !/view=signin|Se connecter à un ancien compte patient/.test(publicPatient));

  // ---- 2. guest path: reason first, review, local print, no server call ----
  const guest = await newPage({ width: 390, height: 820 });
  await guest.page.goto(`${local}/?lang=vi`);
  await guest.page.waitForSelector('#start-panel:not(.hidden)');
  await guest.page.focus('#guest-start');
  await guest.page.keyboard.press('Enter');
  await guest.page.waitForSelector('#guest-panel:not(.hidden)');
  check('the guest form starts at the reason stage', /^1\./.test(await guest.page.textContent('#guest-progress li[aria-current="step"]')));
  check('the guest path collects no private identifying field',
    await guest.page.locator('#guest-panel [id^="private-"], #guest-panel input[name^="private-"]').count() === 0);
  const answerRequests = [];
  guest.page.on('request', (request) => {
    if (request.url().includes('/api/')) answerRequests.push(request.url());
  });
  await guest.page.click('#guest-next');
  await guest.page.waitForSelector('#g-reason-error:not(.hidden)');
  check('a blank guest reason is refused near the field', await guest.page.locator('#g-reason-error').isVisible());
  check('the refused field reports aria-invalid', await guest.page.getAttribute('#g-reason', 'aria-invalid') === 'true');
  check('the focused field is the one in error', await guest.page.evaluate(() => document.activeElement?.id) === 'g-reason');
  check('the guest error is an assertive alert', await guest.page.getAttribute('#guest-message', 'role') === 'alert');
  const guestReason = `Douleur fictive à l’épaule ${Date.now()}`;
  await guest.page.fill('#g-reason', guestReason);
  await guestStage(guest.page, 2);
  check('stage 2 groups the questions', (await guest.page.locator('#guest-stage-fields > fieldset, #guest-stage-fields > details').count()) >= 3);
  await guest.page.fill('#g-onset', 'Depuis hier');
  await guest.page.selectOption('#g-course', 'sudden');
  await guest.page.fill('#g-intensity', '0');
  await guest.page.selectOption('#language', 'en');
  await guest.page.waitForFunction(() => document.documentElement.lang === 'en');
  check('guest text survives the language change', await guest.page.inputValue('#g-onset') === 'Depuis hier');
  check('guest enum survives the language change', await guest.page.inputValue('#g-course') === 'sudden');
  check('guest zero survives the language change', await guest.page.inputValue('#g-intensity') === '0');
  check('guest stage survives the language change',
    (await guest.page.textContent('#guest-progress li[aria-current="step"]')).startsWith('2'));
  await guest.page.selectOption('#language', 'vi');
  await guest.page.waitForFunction(() => document.documentElement.lang === 'vi');
  // Keyboard only: Enter on Continue reaches review, Enter on Back returns to details.
  await guest.page.focus('#guest-next');
  await guest.page.keyboard.press('Enter');
  await guest.page.waitForSelector('#guest-stage-review:not(.hidden)');
  check('Enter on Continue reaches the review stage', await guest.page.locator('#guest-stage-review').isVisible());
  await guest.page.focus('#guest-back');
  await guest.page.keyboard.press('Enter');
  await guest.page.waitForFunction(() => (document.querySelector('#guest-progress li[aria-current="step"]')?.textContent ?? '').startsWith('2'));
  check('Enter on Back returns to the details stage', (await guest.page.textContent('#guest-progress li[aria-current="step"]')).startsWith('2'));
  await guestStage(guest.page, 3);
  const reviewText = await guest.page.textContent('#guest-review-list');
  check('the review shows the entered answer', reviewText.includes(guestReason), reviewText.slice(0, 80));
  check('the review marks a missing answer as not provided', reviewText.includes(CATALOG.vi.steps.notProvided));
  check('the guest URL carries the language only', [...new URL(guest.page.url()).searchParams.keys()].join(',') === 'lang');
  check('guest preparation made no answer-bearing request', answerRequests.length === 0, answerRequests.join(','));
  await guest.page.evaluate(() => {
    window.__prints = 0;
    window.print = () => { window.__prints += 1; };
  });
  await guest.page.click('#guest-print-action');
  check('the print action opens the print dialog once', await guest.page.evaluate(() => window.__prints) === 1);
  const guestPrint = await guest.page.textContent('#guest-print');
  check('the local print view uses the selected catalogue', guestPrint.includes(CATALOG.vi.print.title), guestPrint.slice(0, 60));
  check('the local print view keeps the answer unchanged', guestPrint.includes(guestReason));
  check('the local print view states it is unverified', guestPrint.includes(CATALOG.vi.print.unverified));
  check('the local print view omits the private layer', guestPrint.includes(CATALOG.vi.print.privateOmitted));
  check('the guest review hides the live inputs', await guest.page.locator('#guest-stage-fields input, #guest-stage-fields textarea').count() === 0);
  await guest.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-guest-review-390.png') }).catch(() => {});
  await noOverflow(guest.page, 'guest review 390');

  // Cancelling the optional sign-in returns to the prepared review instead of dropping it.
  await guest.page.click('#guest-signin');
  await guest.page.waitForSelector('#auth-panel:not(.hidden)');
  await guest.page.click('#auth-cancel');
  await guest.page.waitForSelector('#guest-panel:not(.hidden)');
  check('cancelling sign-in returns to the prepared review', await guest.page.locator('#guest-stage-review').isVisible());
  check('cancelling sign-in keeps the prepared answers',
    (await guest.page.textContent('#guest-review-list')).includes(guestReason));

  // Optional connected delivery: sign-in at review transfers the prepared answers once.
  await guest.page.click('#guest-signin');
  await guest.page.waitForSelector('#auth-panel:not(.hidden)');
  await guest.page.fill('#email', 'guest-transfer@example.test');
  await guest.page.fill('#password', PASSWORD);
  await guest.page.click('#register-submit');
  await guest.page.waitForSelector('#draft-panel:not(.hidden)');
  check('the guest language survives authentication', await guest.page.evaluate(() => document.documentElement.lang) === 'vi');
  check('the guest answers are transferred into the owned draft',
    (await guest.page.textContent('#review-list')).includes(guestReason));
  check('the transfer lands on the review stage', await guest.page.locator('#stage-review').isVisible());
  check('the transferred draft asks for the private name only at delivery',
    await guest.page.locator('#private-fullName').count() === 1);
  await guest.page.click('#nav-list');
  await guest.page.waitForSelector('#consultation-list li');
  check('the transfer creates exactly one draft', await guest.page.locator('#consultation-list li').count() === 1);
  await guest.context.close();

  // ---- 3. authenticated staged form: language change keeps every value and the stage ----
  const desktop = await newPage({ width: 1440, height: 900 });
  await desktop.page.goto(`${local}/?lang=fr`);
  await desktop.page.waitForSelector('#start-panel:not(.hidden)');
  check('the public entry offers a primary start and a secondary sign-in',
    await desktop.page.locator('#guest-start').isVisible() && await desktop.page.locator('#signin-open').isVisible());
  await signIn(desktop.page, 'fictif-browser@example.test');
  check('registration signs the patient in', await desktop.page.locator('#list-panel').isVisible());
  await newCase(desktop.page);
  check('stage 1 asks the reason first', await desktop.page.locator('#q-reason').count() === 1);
  const reasonDescribedBy = await desktop.page.getAttribute('#q-reason', 'aria-describedby') ?? '';
  const reasonHintPresent = await desktop.page.locator('#q-reason-hint').count() > 0;
  check('the reason field is described by its error and only by an existing hint',
    await desktop.page.locator('#q-reason-error').count() === 1
      && reasonDescribedBy.trim().split(/\s+/).sort().join(' ')
        === (reasonHintPresent ? 'q-reason-error q-reason-hint' : 'q-reason-error'),
    reasonDescribedBy);
  check('the save state is a polite status', await desktop.page.getAttribute('#save-state', 'role') === 'status');
  check('stage 1 shows no private identifying field', await desktop.page.locator('#private-fields input').count() === 0);
  check('hidden stages are not in the document', await desktop.page.locator('#q-onset').count() === 0);
  const progress = await desktop.page.textContent('#progress');
  check('the progress rail names all three stages', /1\./.test(progress) && /2\./.test(progress) && /3\./.test(progress), progress);
  await desktop.page.fill('#q-reason', PUBLIC.reason);
  await desktop.page.selectOption('#q-forSelf', 'self');
  await goStage(desktop.page, 2);
  await desktop.page.fill('#q-onset', PUBLIC.onset);
  await desktop.page.selectOption('#q-course', 'progressive');
  await desktop.page.fill('#q-intensity', '0');
  await desktop.page.selectOption('#q-alreadyConsulted', 'unknown');
  await desktop.page.fill('#q-tried', PUBLIC.tried);
  await desktop.page.fill('#q-location', 'Épaule gauche');
  await desktop.page.fill('#q-location', '');
  // Static next question in the selected language, from the same position.
  const frTranscript = await desktop.page.textContent('#transcript');
  check('the static assistant opens in the saved language', frTranscript.includes(openingQuestion('fr')), frTranscript.slice(0, 60));
  // Change the language before the debounce fires: values and stage must survive.
  await desktop.page.selectOption('#language', 'en');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'en');
  check('the selector change updates the URL', new URL(desktop.page.url()).searchParams.get('lang') === 'en');
  check('the stage survives the language change', (await desktop.page.textContent('#progress li[aria-current="step"]')).startsWith('2'));
  check('the text value survives the language change', await desktop.page.inputValue('#q-onset') === PUBLIC.onset);
  check('a zero value survives the language change', await desktop.page.inputValue('#q-intensity') === '0');
  check('an enum value survives the language change', await desktop.page.inputValue('#q-course') === 'progressive');
  check('a cleared field stays cleared after the language change', await desktop.page.inputValue('#q-location') === '');
  check('the pending static question follows the new language',
    await desktop.page.evaluate((expected) => document.querySelector('#transcript')?.textContent?.includes(expected), CATALOG.en.questions.reason.q),
    await desktop.page.textContent('#transcript'));
  const englishReview = await desktop.page.textContent('#progress');
  check('the progress labels follow the new language', englishReview.includes(CATALOG.en.steps.details), englishReview);
  await desktop.page.waitForFunction(() => /Saved|Enregistré/.test(document.querySelector('#save-state')?.textContent ?? ''));
  await desktop.page.selectOption('#language', 'fr');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'fr');
  await goStage(desktop.page, 3);
  check('review shows the private name field for the connected path', await desktop.page.locator('#private-fullName').count() === 1);
  check('the optional private details are collapsed', await desktop.page.locator('#private-fields details').count() === 1
    && await desktop.page.locator('#private-phone').isHidden());
  const reviewHtml = await desktop.page.textContent('#review-list');
  check('the review keeps the entered text', reviewHtml.includes(PUBLIC.reason));
  check('the review marks missing answers', reviewHtml.includes(CATALOG.fr.steps.notProvided));
  await desktop.page.click('#stage-back');
  await desktop.page.waitForFunction(() => (document.querySelector('#progress li[aria-current="step"]')?.textContent ?? '').startsWith('2'));
  check('Back keeps the values', await desktop.page.inputValue('#q-onset') === PUBLIC.onset);
  await goStage(desktop.page, 3);

  // Reload keeps the chosen language and the answers from the server.
  await desktop.page.reload();
  await desktop.page.waitForSelector('#app:not(.hidden)');
  await desktop.page.waitForSelector('#consultation-list li button');
  check('a reload keeps the chosen language', await desktop.page.evaluate(() => document.documentElement.lang) === 'fr');
  await desktop.page.locator('#consultation-list li button').first().click();
  await desktop.page.waitForSelector('#draft-panel:not(.hidden)');
  await goStage(desktop.page, 2);
  check('a reopened draft keeps the saved answers', await desktop.page.inputValue('#q-onset') === PUBLIC.onset);
  check('a reopened draft keeps a zero answer', await desktop.page.inputValue('#q-intensity') === '0');

  // One turn, then a language change: the pending question follows the same sequence position in the
  // new language while the patient's own words and the answered question stay untouched.
  await desktop.page.click('#assistant-panel summary');
  await desktop.page.fill('#assistant-message', 'Réponse fictive du patient.');
  await desktop.page.click('#assistant-send');
  await desktop.page.waitForFunction(() => document.querySelectorAll('#transcript li').length >= 3);
  check('the next static question follows the sequence',
    (await desktop.page.textContent('#transcript')).includes(CATALOG.fr.questions.forSelf.q));
  await desktop.page.selectOption('#language', 'en');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'en');
  const pendingEn = await desktop.page.textContent('#transcript');
  check('the pending question is re-rendered in the selected language',
    pendingEn.includes(CATALOG.en.questions.forSelf.q) && !pendingEn.includes(CATALOG.fr.questions.forSelf.q), pendingEn);
  check('the patient text is never translated', pendingEn.includes('Réponse fictive du patient.'));
  check('the answered opening keeps its original language attribute',
    await desktop.page.evaluate(() => document.querySelector('#transcript li')?.getAttribute('lang') === 'fr'));
  await desktop.page.selectOption('#language', 'fr');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'fr');

  // ---- 4. print link carries the display language and the server document follows it ----
  await goStage(desktop.page, 3);
  const draftPrintHref = await desktop.page.getAttribute('#draft-print-link', 'href');
  check('the draft print link carries ?lang=', /[?&]lang=fr/.test(draftPrintHref ?? ''), draftPrintHref ?? '');
  const printPage = await desktop.context.newPage();
  await printPage.goto(`${LOCAL_ORIGIN}${draftPrintHref}`);
  check('the server print document uses the requested language', (await printPage.title()) === CATALOG.fr.print.title);
  check('a draft print document carries a date instead of a blank',
    /\d{4}-\d{2}-\d{2}/.test(await printPage.textContent('body')));
  check('the server print document omits the private name before submission',
    !(await printPage.textContent('body')).includes(PRIVATE.fullName));
  await printPage.close();

  // ---- 5. delivery: private layer here, manual PDF, connected send ----
  await desktop.page.selectOption('#pharmacy', PHARMACY);
  await desktop.page.selectOption('#language', 'en');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'en');
  check('the chosen pharmacy survives a language change', await desktop.page.inputValue('#pharmacy') === PHARMACY);
  await desktop.page.selectOption('#language', 'fr');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'fr');
  check('the pharmacy stays selected after switching back', await desktop.page.inputValue('#pharmacy') === PHARMACY);
  await desktop.page.fill('#private-fullName', PRIVATE.fullName);
  await desktop.page.click('#private-fields details summary');
  check('expanding the optional details reveals the private fields', await desktop.page.locator('#private-phone').isVisible());
  await desktop.page.fill('#private-phone', PRIVATE.phone);
  await desktop.page.fill('#private-allergies', PRIVATE.allergies);
  await desktop.page.selectOption('#pharmacy', PHARMACY);
  const submitRequests = [];
  desktop.page.on('request', (request) => {
    if (request.url().includes('/submit')) submitRequests.push(request.url());
  });
  check('privacy consent checkbox starts unchecked on legacy patient form',
    (await desktop.page.isChecked('#patient-privacy-consent')) === false);
  check('legacy patient form exposes clickable RPRP mailto and 811/911 notice',
    (await desktop.page.getAttribute('#patient-privacy-consent-rights a', 'href')) === 'mailto:confidentialite@pharmasoins.ca'
      && /811/.test(await desktop.page.textContent('#patient-privacy-consent-remote') ?? '')
      && /911/.test(await desktop.page.textContent('#patient-privacy-consent-remote') ?? ''));
  await desktop.page.click('#submit');
  await desktop.page.waitForSelector('#patient-privacy-consent-error:not(.hidden)');
  check('unchecked privacy consent blocks submission without sending network request',
    submitRequests.length === 0
      && (await desktop.page.textContent('#patient-privacy-consent-error') ?? '').length > 5);
  await desktop.page.check('#patient-privacy-consent');
  await desktop.page.evaluate(() => {
    const button = document.querySelector('#submit');
    button.click();
    button.click();
  });
  await desktop.page.waitForSelector('#submitted-panel:not(.hidden)');
  check('a double tap sends exactly one submission', submitRequests.length === 1, String(submitRequests.length));
  const printHref = await desktop.page.getAttribute('#print-link', 'href');
  check('the completion print link carries the display language', /[?&]lang=fr/.test(printHref ?? ''), printHref ?? '');
  const submittedPrint = await desktop.context.newPage();
  await submittedPrint.goto(`${LOCAL_ORIGIN}${printHref}`);
  const submittedText = await submittedPrint.textContent('body');
  check('the print document contains the consultation layer', submittedText.includes(PUBLIC.reason));
  check('the print document states the summary is unverified', new RegExp(CATALOG.fr.print.unverified.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(submittedText));
  check('the print document omits the private name', !submittedText.includes(PRIVATE.fullName));
  check('the print document omits the private phone', !submittedText.includes(PRIVATE.phone));
  check('the print document omits the private allergies text', !submittedText.includes(PRIVATE.allergies));
  check('the print document says the private layer is omitted', submittedText.includes(CATALOG.fr.print.privateOmitted));
  for (const locale of LOCALES) {
    await submittedPrint.goto(`${LOCAL_ORIGIN}/consultation/impression/${printHref.split('/impression/')[1].split('?')[0]}?lang=${locale}`);
    const body = await submittedPrint.textContent('body');
    check(`print labels follow ${locale}`, body.includes(CATALOG[locale].print.title) && body.includes(CATALOG[locale].print.unverified));
    check(`print omits the private name in ${locale}`, !body.includes(PRIVATE.fullName));
  }
  await submittedPrint.goto(`${LOCAL_ORIGIN}/consultation/impression/${printHref.split('/impression/')[1].split('?')[0]}?lang=zz`);
  check('an invalid print lang falls back to the saved locale',
    (await submittedPrint.textContent('body')).includes(CATALOG.fr.print.title));
  await submittedPrint.close();

  // ---- 5b. hostile patient text is escaped by the shared renderer ----
  const hostile = await newPage({ width: 1024, height: 800 });
  await hostile.page.goto(`${local}/?lang=fr`);
  await hostile.page.waitForSelector('#start-panel:not(.hidden)');
  await signIn(hostile.page, 'hostile-browser@example.test');
  await newCase(hostile.page);
  const payload = '<img src=x onerror="window.__xss=1"> & <script>window.__xss=2<\/script>';
  await hostile.page.fill('#q-reason', payload);
  await goStage(hostile.page, 3);
  await hostile.page.fill('#private-fullName', 'Patient Hostile Fictif');
  await hostile.page.selectOption('#pharmacy', PHARMACY);
  await hostile.page.check('#patient-privacy-consent');
  await hostile.page.click('#submit');
  await hostile.page.waitForSelector('#submitted-panel:not(.hidden)');
  const hostileHref = await hostile.page.getAttribute('#print-link', 'href');
  const hostilePrint = await hostile.context.newPage();
  await hostilePrint.goto(`${LOCAL_ORIGIN}${hostileHref}`);
  const hostileHtml = await hostilePrint.content();
  check('hostile text is escaped in the print document',
    hostileHtml.includes('&lt;img') && !hostileHtml.includes('<img src=x'));
  check('a hostile string executes no script', await hostilePrint.evaluate(() => window.__xss) === undefined);
  check('the hostile answer is preserved as text', (await hostilePrint.textContent('body')).includes('<img src=x'));
  await hostilePrint.close();
  await hostile.context.close();

  // ---- 6. history list and locale re-render keep every row ----
  await desktop.page.click('#nav-new');
  await desktop.page.waitForSelector('#draft-panel:not(.hidden)');
  await desktop.page.click('#nav-list');
  await desktop.page.waitForSelector('#consultation-list li');
  await desktop.page.waitForFunction(() => document.querySelectorAll('#consultation-list li').length >= 2);
  const beforeRows = await desktop.page.locator('#consultation-list li').count();
  await desktop.page.selectOption('#language', 'en');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'en');
  check('a language change keeps the history rows', await desktop.page.locator('#consultation-list li').count() === beforeRows, String(beforeRows));
  await desktop.page.selectOption('#language', 'fr');
  await desktop.page.waitForFunction(() => document.documentElement.lang === 'fr');

  // ---- 6b. switching between drafts never renders the other case's fields ----
  const isolation = await newPage({ width: 1024, height: 800 });
  await isolation.page.goto(`${local}/?lang=fr`);
  await isolation.page.waitForSelector('#start-panel:not(.hidden)');
  await signIn(isolation.page, 'isolation-browser@example.test');
  await newCase(isolation.page);
  await isolation.page.fill('#q-reason', 'Premier cas isolé.');
  await goStage(isolation.page, 2);
  await isolation.page.fill('#q-onset', 'Premier début.');
  await newCase(isolation.page);
  await isolation.page.fill('#q-reason', 'Deuxième cas isolé.');
  await goStage(isolation.page, 2);
  await isolation.page.fill('#q-onset', 'Deuxième début.');
  await isolation.page.click('#nav-list');
  await isolation.page.waitForFunction(() => document.querySelectorAll('#consultation-list li').length === 2);
  await isolation.page.locator('#consultation-list li').nth(1).locator('button').first().click();
  await isolation.page.waitForSelector('#draft-panel:not(.hidden)');
  check('reopening the older draft shows its own reason', await isolation.page.inputValue('#q-reason') === 'Premier cas isolé.');
  await goStage(isolation.page, 2);
  check('reopening the older draft shows its own details', await isolation.page.inputValue('#q-onset') === 'Premier début.');
  await isolation.page.click('#nav-list');
  await isolation.page.waitForSelector('#consultation-list li');
  await isolation.page.locator('#consultation-list li').first().locator('button').first().click();
  await isolation.page.waitForSelector('#draft-panel:not(.hidden)');
  check('reopening the newest draft shows its own reason', await isolation.page.inputValue('#q-reason') === 'Deuxième cas isolé.');
  await goStage(isolation.page, 2);
  check('reopening the newest draft shows its own details', await isolation.page.inputValue('#q-onset') === 'Deuxième début.');
  await isolation.context.close();

  // ---- 7. save races: delayed, lost response, revision conflict, navigation ----
  const races = await newPage({ width: 1024, height: 800 });
  await races.page.goto(`${local}/`);
  await races.page.waitForSelector('#start-panel:not(.hidden)');
  await signIn(races.page, 'races-browser@example.test');
  await newCase(races.page);
  await races.page.fill('#q-reason', PUBLIC.reason);
  await goStage(races.page, 2);
  await races.page.fill('#q-onset', 'Premier texte conservé');
  await races.page.waitForFunction(() => /Saved|Enregistré/.test(document.querySelector('#save-state')?.textContent ?? ''), null, { timeout: 15000 });

  // A delayed save must finish before navigation, and the value must survive the round trip.
  await races.page.route('**/api/consultations/*/save', async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 900); });
    await route.continue();
  });
  await races.page.fill('#q-onset', 'Texte enregistré pendant la navigation');
  await races.page.click('#nav-list');
  await races.page.waitForSelector('#list-panel:not(.hidden)', { timeout: 15000 });
  await races.page.waitForSelector('#consultation-list li button');
  await races.page.locator('#consultation-list li button').first().click();
  await races.page.waitForSelector('#draft-panel:not(.hidden)');
  await goStage(races.page, 2);
  check('navigation waits for the pending save and keeps the edit',
    await races.page.inputValue('#q-onset') === 'Texte enregistré pendant la navigation');
  await races.page.unroute('**/api/consultations/*/save');

  // A lost response is reported, the value stays, and a manual save recovers.
  let aborted = 0;
  await races.page.route('**/api/consultations/*/save', async (route) => {
    aborted += 1;
    await route.abort();
  });
  await races.page.fill('#q-onset', 'Texte après réponse perdue');
  await races.page.waitForFunction(() => document.querySelector('#save-state')?.classList.contains('error'), null, { timeout: 20000 });
  check('a lost response is reported, never shown as saved',
    await races.page.locator('#save-state.error').isVisible()
      && !/Saved|Enregistré/.test(await races.page.textContent('#save-state')));
  check('the edit survives the failed save', await races.page.inputValue('#q-onset') === 'Texte après réponse perdue');
  check('retries are bounded', aborted >= 1 && aborted <= 3, String(aborted));
  await races.page.unroute('**/api/consultations/*/save');
  await races.page.click('#save');
  await races.page.waitForFunction(() => /Saved|Enregistré/.test(document.querySelector('#save-state')?.textContent ?? ''), null, { timeout: 15000 });
  check('a manual save after recovery succeeds', /Saved|Enregistré/.test(await races.page.textContent('#save-state')));

  // Offline is the same bounded failure: an error, the value kept, then a successful manual save.
  await races.context.setOffline(true);
  await races.page.fill('#q-onset', 'Texte hors ligne conservé');
  await races.page.waitForFunction(() => document.querySelector('#save-state')?.classList.contains('error'), null, { timeout: 20000 });
  check('offline saves are reported as a failure, not as saved',
    !/Saved|Enregistré/.test(await races.page.textContent('#save-state')));
  check('the offline edit stays in the page', await races.page.inputValue('#q-onset') === 'Texte hors ligne conservé');
  await races.context.setOffline(false);
  await races.page.click('#save');
  await races.page.waitForFunction(() => /Saved|Enregistré/.test(document.querySelector('#save-state')?.textContent ?? ''), null, { timeout: 15000 });
  check('the offline edit saves once the network is back', /Saved|Enregistré/.test(await races.page.textContent('#save-state')));

  // A revision conflict is surfaced with the reload action instead of a silent overwrite.
  const second = await races.context.newPage();
  await second.goto(`${local}/`);
  await second.waitForSelector('#app:not(.hidden)');
  await second.waitForSelector('#consultation-list li button');
  await second.locator('#consultation-list li button').first().click();
  await second.waitForSelector('#draft-panel:not(.hidden)');
  await goStage(second, 2);
  await second.fill('#q-onset', 'Texte écrit depuis le second onglet');
  await second.click('#save');
  await second.waitForFunction(() => /Saved|Enregistré/.test(document.querySelector('#save-state')?.textContent ?? ''), null, { timeout: 15000 });
  await races.page.fill('#q-onset', 'Texte écrit depuis le premier onglet');
  await races.page.click('#save');
  await races.page.waitForSelector('#reload-server:not(.hidden)', { timeout: 15000 });
  check('a revision conflict is announced', /plus récente|newer/.test(await races.page.textContent('#save-state')), await races.page.textContent('#save-state'));
  check('a revision conflict offers the server reload', await races.page.locator('#reload-server').isVisible());
  races.page.once('dialog', (dialog) => { void dialog.accept(); });
  await races.page.click('#reload-server');
  await races.page.waitForFunction(() => document.querySelector('#save-state')?.textContent === '', null, { timeout: 15000 });
  await goStage(races.page, 2);
  check('the server version wins after an explicit reload',
    await races.page.inputValue('#q-onset') === 'Texte écrit depuis le second onglet');
  await second.close();
  await races.context.close();

  // ---- 8. assistant terminal states stay the fixed catalogue text ----
  const emergency = await newPage({ width: 390, height: 820 });
  await emergency.page.goto(`${emergencyBase}/?lang=fr`);
  await emergency.page.waitForSelector('#start-panel:not(.hidden)');
  await signIn(emergency.page, 'emergency-browser@example.test');
  await newCase(emergency.page);
  await emergency.page.click('#assistant-panel summary');
  await emergency.page.fill('#assistant-message', 'Douleur forte dans la poitrine.');
  await emergency.page.click('#assistant-send');
  await emergency.page.waitForFunction(
    (expected) => document.querySelector('#assistant-alert')?.textContent === expected,
    CATALOG.fr.draft.redFlag,
  );
  check('the emergency banner is assertive and fixed', await emergency.page.getAttribute('#assistant-alert', 'role') === 'alert');
  check('the emergency banner is not model prose', !(await emergency.page.textContent('#assistant-alert')).includes(EMERGENCY_QUESTION));
  check('the interview input is disabled after a red flag', await emergency.page.locator('#assistant-message').isDisabled());
  const emergencyTranscript = await emergency.page.textContent('#transcript');
  check('the transcript stores the fixed message, not the model question',
    emergencyTranscript.includes(CATALOG.fr.draft.redFlag) && !emergencyTranscript.includes(EMERGENCY_QUESTION));
  await noOverflow(emergency.page, 'emergency 390');
  await emergency.context.close();

  // ---- 9. every locale at 320 px, all stages ----
  for (const locale of LOCALES) {
    const mobile = await newPage({ width: 320, height: 780 });
    await mobile.page.goto(`${local}/?lang=${locale}`);
    await mobile.page.waitForSelector('#start-panel:not(.hidden)');
    await noOverflow(mobile.page, `entry ${locale} 320`);
    await mobile.page.click('#guest-start');
    await mobile.page.waitForSelector('#guest-panel:not(.hidden)');
    check(`the reason question follows ${locale}`,
      (await mobile.page.textContent('#guest-stage-fields')).includes(CATALOG[locale].questions.reason.q));
    await noOverflow(mobile.page, `guest stage 1 ${locale} 320`);
    const nextBox = await mobile.page.locator('#guest-next').boundingBox();
    check(`the primary control is at least 44px tall (${locale} 320)`, Boolean(nextBox) && nextBox.height >= 44, String(nextBox?.height));
    await mobile.page.fill('#g-reason', 'Motif fictif pour la largeur mobile.');
    await guestStage(mobile.page, 2);
    await noOverflow(mobile.page, `guest stage 2 ${locale} 320`);
    if (locale === 'el') await shot(mobile.page, 'consultation-guest-stage2-el-320', { fullPage: true });
    await guestStage(mobile.page, 3);
    await noOverflow(mobile.page, `guest review ${locale} 320`);
    await mobile.page.evaluate(() => { window.print = () => {}; });
    await mobile.page.click('#guest-print-action');
    check(`guest print labels follow ${locale}`, (await mobile.page.textContent('#guest-print')).includes(CATALOG[locale].print.title));
    await noOverflow(mobile.page, `guest print ${locale} 320`);
    if (locale === 'el' || locale === 'zh-Hant') {
      await shot(mobile.page, `consultation-guest-${locale}-320`, { fullPage: true });
    }
    await mobile.context.close();
  }
  for (const width of [390, 768, 1440]) {
    const sized = await newPage({ width, height: 800 });
    await sized.page.goto(`${local}/?lang=fr`);
    await sized.page.waitForSelector('#start-panel:not(.hidden)');
    await signIn(sized.page, `sized-${width}@example.test`);
    await newCase(sized.page);
    await noOverflow(sized.page, `draft stage 1 ${width}`);
    await sized.page.fill('#q-reason', PUBLIC.reason);
    await goStage(sized.page, 2);
    await noOverflow(sized.page, `draft stage 2 ${width}`);
    await sized.page.fill('#q-onset', PUBLIC.onset);
    await goStage(sized.page, 3);
    await noOverflow(sized.page, `draft review ${width}`);
    if (width === 390) await shot(sized.page, 'consultation-draft-390');
    if (width === 1440) await shot(sized.page, 'consultation-draft-1440');
    await sized.context.close();
  }

  // ---- 10. grouped pharmacist workspace ----
  const publicProfessional = fs.readFileSync(new URL('../site/professionnel.html', import.meta.url), 'utf8');
  const professionalCta = publicProfessional.match(/<a class="button" id="open-workspace-link" href="(\/tableau)">Créer ou ouvrir mon dossier pharmacie<\/a>/);
  const connexionPage = fs.readFileSync(new URL('../site/connexion.html', import.meta.url), 'utf8');
  const connexionClosed = connexionPage.match(/<p id="connexion-closed"[^>]*>([\s\S]*?)<\/p>/);
  check('the public professional page opens the shared folder workspace, not the retired equipe route',
    Boolean(professionalCta) && professionalCta?.[1] === '/tableau' && !publicProfessional.includes('href="/equipe"'),
    professionalCta?.[1] ?? '');
  check('phone sign-in fails closed until configured',
    /<form id="connexion-form"[^>]*\bhidden\b/.test(connexionPage)
      && connexionPage.includes('id="login-phone"')
      && connexionPage.includes('id="login-password"')
      && connexionPage.includes('href="/inscription"')
      && /La connexion pharmacie en ligne n[’']est pas encore ouverte/.test(connexionClosed?.[1] ?? ''));
  // The central page must not advertise a route only the pharmacy's own connector serves.
  check('the central professional page does not link the pharmacy-local staff route', !/href="\/consultation\/(?:staff|equipe)"/.test(publicProfessional));
  const professionalEntry = await newPage({ width: 1440, height: 900 });
  await professionalEntry.page.goto(`${LOCAL_ORIGIN}/consultation/equipe`);
  await professionalEntry.page.waitForSelector('#login-panel:not(.hidden)');
  check('the local equipe route opens the local staff login', await professionalEntry.page.locator('#username').isVisible());
  check('the professional entry made no external request', professionalEntry.external.length === 0, professionalEntry.external.join(','));
  await professionalEntry.context.close();

  const staff = await newPage({ width: 1440, height: 900 });
  await staff.page.goto(`${local}/?lang=vi`);
  await staff.page.evaluate(() => localStorage.setItem('consultation:lang', 'vi'));
  await staff.page.goto(`${local}/equipe`);
  await staff.page.waitForSelector('#login-panel:not(.hidden)');
  check('the staff page uses its own preference, not the patient language',
    await staff.page.evaluate(() => document.documentElement.lang) === 'fr');
  check('the staff login labels the username field, not an email',
    await staff.page.textContent('#username-label') === CATALOG.fr.staff.usernameLabel);
  await staff.page.fill('#username', 'owner');
  await staff.page.fill('#password', STAFF_PASSWORD);
  await staff.page.click('#login-submit');
  await staff.page.waitForSelector('#workspace:not(.hidden)');
  await staff.page.waitForSelector('#schedule-view:not(.hidden)');
  const DASH = CATALOG.fr.staff.dashboard;
  check('the workspace opens on the day schedule', await staff.page.locator('#schedule-view').isVisible());
  check('the schedule is the default pressed tab',
    (await staff.page.getAttribute('#nav-horaire', 'aria-pressed')) === 'true');
  check('the three views are labelled once, in the top bar',
    (await staff.page.textContent('#nav-horaire')) === DASH.tabs.horaire
      && (await staff.page.textContent('#nav-patients')) === DASH.tabs.patients
      && (await staff.page.textContent('#nav-historique')) === DASH.tabs.historique
      && (await staff.page.locator('#nav-consultations').count()) === 0);
  check('the new-Rx workflow left the primary navigation',
    (await staff.page.locator('#nav-newrx').count()) === 0
      && !/Nouvelle ordonnance/.test(await staff.page.textContent('#topbar')));
  check('the schedule carries the counter, phone and assisted actions without legacy blocks',
    (await staff.page.textContent('#counter-open')) === 'Consultation comptoir'
      && (await staff.page.textContent('#phone-open')) === 'Téléphone'
      && (await staff.page.locator('#assisted-open').isVisible())
      && (await staff.page.locator('#blocks-open').count()) === 0);
  check('the schedule exposes the theme toggle right in the top bar',
    await staff.page.locator('#theme-toggle').isVisible());
  check('the month calendar renders beside the schedule',
    await staff.page.locator('#month-calendar').isVisible()
      && (await staff.page.locator('#month-grid button.month-day').count()) >= 28);
  // 2026-11-01 00:00 UTC is 31 October in Toronto; the title must name the month its days belong to.
  const expectedMonth = new Intl.DateTimeFormat('fr', { month: 'long', year: 'numeric', timeZone: 'America/Toronto' })
    .format(new Date()).toLowerCase();
  const monthTitle = (await staff.page.textContent('#month-title')).trim();
  const firstDayLabel = (await staff.page.locator('#month-grid button.month-day').first().getAttribute('aria-label')) ?? '';
  check('the month calendar title names the month its days belong to',
    monthTitle.toLowerCase() === expectedMonth
      && firstDayLabel.toLowerCase().includes(monthTitle.split(' ')[0].toLowerCase()),
    `${monthTitle} vs ${expectedMonth} / ${firstDayLabel}`);
  check('the calendar arrows switch months cleanly and stay on the target month', await (async () => {
    await staff.page.click('#month-next');
    await staff.page.waitForTimeout(100);
    const nextTitle = (await staff.page.textContent('#month-title')).trim();
    await staff.page.click('#month-prev');
    await staff.page.waitForTimeout(100);
    const restoredTitle = (await staff.page.textContent('#month-title')).trim();
    return nextTitle !== monthTitle && restoredTitle === monthTitle;
  })());
  await staff.page.click('#settings-open');
  await staff.page.waitForSelector('#settings-dialog[open]');
  check('the pharmacist language selector is fr/en only',
    JSON.stringify(await staff.page.locator('#language option').evaluateAll((options) => options.map((option) => option.value))) === JSON.stringify(STAFF_LOCALES));
  check('the pharmacist language defaults to French', (await staff.page.inputValue('#language')) === 'fr');
  await staff.page.click('#settings-close');

  await staff.page.click('#nav-patients');
  await staff.page.waitForSelector('#patients-view:not(.hidden)');
  await staff.page.waitForSelector('#patients-list li');
  check('the Patients view lists the pharmacy dossiers', (await staff.page.locator('#patients-list li').count()) >= 1);
  check('opening Patients hides the schedule', await staff.page.locator('#schedule-view').isHidden());
  await staff.page.click('#nav-historique');
  await staff.page.waitForSelector('#history-view:not(.hidden)');
  await staff.page.waitForSelector('#history-table tr');
  check('the history table lists every case with an open action',
    (await staff.page.locator('#history-table tr').count()) >= 2
      && (await staff.page.locator('#history-table button').count()) >= 2);
  check('each history row offers Ouvrir, Suivi and Imprimer',
    (await staff.page.locator('#history-table tr').first().locator('button').count()) === 3);
  await staff.page.click('#nav-horaire');
  await staff.page.waitForSelector('#schedule-view:not(.hidden)');

  await staff.page.click('#waiting-open');
  await staff.page.waitForSelector('#waiting-dialog[open]');
  await staff.page.waitForSelector('#queue-list li button');
  check('the waiting list opens as a dialog over the schedule', await staff.page.locator('#waiting-dialog').isVisible());
  check('the waiting list holds the submitted requests', (await staff.page.locator('#queue-list li').count()) >= 1);
  await staff.page.waitForFunction(() => document.querySelector('#badge')?.textContent === '2');
  check('the badge counts both new requests', (await staff.page.textContent('#badge')) === '2');
  const queueText = await staff.page.textContent('#queue-list');
  check('a waiting row names the state and the patient',
    queueText.includes(CATALOG.fr.list.submitted) && queueText.includes(PRIVATE.fullName), queueText);
  check('a waiting row carries a submission time without a truncated identifier',
    /\d/.test(queueText) && !/[0-9a-f]{8} —/.test(queueText), queueText);
  // The waiting list is newest first; this patient's case is the older submission. A delayed response
  // for the first click must never replace the case chosen last.
  const submittedQueue = await staff.page.evaluate(async () => (
    await (await fetch('/consultation/api/staff/queue?status=submitted')).json()
  ).consultations);
  check('two submitted cases exist for the race', submittedQueue.length >= 2, String(submittedQueue.length));
  const olderId = submittedQueue.at(-1).id;
  await staff.page.route('**/api/staff/consultations/*', async (route) => {
    if (route.request().url().endsWith(submittedQueue[0].id)) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    await route.continue();
  });
  await staff.page.locator('#queue-list li').first().locator('button').last().click();
  // The dialog closes on selection, so the second click is dispatched on the same rendered rows.
  await staff.page.evaluate(() => {
    const rows = document.querySelectorAll('#queue-list li');
    rows[rows.length - 1].querySelectorAll('button')[1].click();
  });
  await staff.page.waitForSelector('#dossier-view:not(.hidden)');
  await staff.page.waitForTimeout(700);
  check('a slower case response never replaces the last chosen case',
    (await staff.page.textContent('#case-title')).includes(olderId.slice(0, 8)),
    await staff.page.textContent('#case-title'));
  await staff.page.unroute('**/api/staff/consultations/*');
  await staff.page.waitForFunction(() => document.querySelector('#badge')?.textContent === '1');
  check('acknowledging one case keeps the other unread',
    (await staff.page.textContent('#badge')) === '1');
  const privateLayer = await staff.page.textContent('#private-layer');
  check('the dossier shows the private layer to the pharmacist',
    privateLayer.includes(PRIVATE.fullName) && privateLayer.includes(PRIVATE.phone));
  check('the 6-step workflow progress panel and urgency selector render in the selected case',
    await staff.page.locator('#workflow-progress-panel').isVisible()
      && (await staff.page.locator('#workflow-progress-list li').count()) === 6
      && await staff.page.locator('#case-urgency').isVisible());
  await staff.page.selectOption('#case-urgency', 'urgent');
  await staff.page.locator('#workflow-progress-list li button').nth(2).click();
  await staff.page.waitForFunction(() => document.querySelectorAll('#workflow-progress-list li[data-state="done"]').length >= 1);
  check('the dossier shows the consultation layer', (await staff.page.textContent('#consult-layer')).includes(PUBLIC.reason));
  check('the dossier labels the assistant summary unverified', /non vérifié/.test(await staff.page.textContent('#summary-warn')));
  check('the dossier writes down that the private rail never reaches the AI',
    /jamais envoyées à l’IA/.test(await staff.page.textContent('#privacy-shield')));
  // Unsent staff text is bound to its case: it never follows the pharmacist into another folder,
  // and reopening the first case restores it.
  const openWaitingRow = async (index) => {
    await staff.page.click('#waiting-open');
    await staff.page.waitForSelector('#waiting-dialog[open]');
    await staff.page.waitForSelector('#queue-list li button');
    await staff.page.locator('#queue-list li').nth(index).locator('button').last().click();
    await staff.page.waitForSelector('#dossier-view:not(.hidden)');
  };
  const backToSchedule = async () => {
    await staff.page.click('#dossier-back');
    await staff.page.waitForSelector('#schedule-view:not(.hidden)');
  };
  await staff.page.fill('#note-body', 'Note fictive non encore ajoutée.');
  await backToSchedule();
  await openWaitingRow(0);
  check('an unsent note never follows into another case', await staff.page.inputValue('#note-body') === '');
  check('another case opens with its own empty completion note', await staff.page.inputValue('#complete-note') === '');
  await backToSchedule();
  await openWaitingRow(submittedQueue.length - 1);
  check('reopening the first case restores its unsent note',
    await staff.page.inputValue('#note-body') === 'Note fictive non encore ajoutée.');
  // A delayed note response for the case just left must not paint its notes into the next case.
  await staff.page.route('**/api/staff/consultations/*/notes', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await staff.page.click('#add-note');
  await backToSchedule();
  await openWaitingRow(0);
  await staff.page.waitForTimeout(700);
  check('a delayed note response never appears in another case',
    !(await staff.page.textContent('#notes')).includes('Note fictive non encore ajoutée.'));
  await staff.page.unroute('**/api/staff/consultations/*/notes');
  // An unsent note and an unsent completion note both survive a language change.
  await staff.page.fill('#note-body', 'Note fictive non encore ajoutée.');
  await staff.page.fill('#complete-note', 'Note fictive non encore envoyée.');
  await setStaffLang(staff.page, 'en');
  check('the staff page title follows the display language',
    await staff.page.title() === CATALOG.en.staff.title, await staff.page.title());
  check('the waiting list labels follow the display language',
    (await staff.page.textContent('#queue-list')).includes(CATALOG.en.list.submitted));
  check('an unsent completion note survives a language change',
    await staff.page.inputValue('#complete-note') === 'Note fictive non encore envoyée.');
  check('an unsent note body survives the language change',
    await staff.page.inputValue('#note-body') === 'Note fictive non encore ajoutée.');
  await setStaffLang(staff.page, 'fr');
  await staff.page.click('#complete-button');
  await staff.page.waitForFunction(() => /terminé/i.test(document.querySelector('#complete-message')?.textContent ?? ''));
  check('completion with the documented note succeeds', /terminé/i.test(await staff.page.textContent('#complete-message')));
  const completedLabel = CATALOG.fr.staff.dashboard.statuses.completed;
  await staff.page.waitForFunction(
    (label) => (document.querySelector('#case-title')?.textContent ?? '').includes(label), completedLabel);
  check('the case heading follows the completed status',
    (await staff.page.textContent('#case-title')).includes(completedLabel));
  check('the completion note appears in the case record',
    (await staff.page.textContent('#notes')).includes('Note fictive non encore envoyée.'));
  await shot(staff.page, 'consultation-staff-desktop');
  await noOverflow(staff.page, 'staff desktop');

  // ---- 10b. counter case where the patient cannot fill the QR form ----
  await staff.page.click('#dossier-back');
  await staff.page.waitForSelector('#schedule-view:not(.hidden)');
  await staff.page.click('#counter-open');
  await staff.page.waitForSelector('#consultation-dialog[open]');
  await staff.page.fill('#create-first-name', 'Patient');
  await staff.page.fill('#create-last-name', 'Comptoir');
  await staff.page.fill('#create-phone', '5145550191');
  await staff.page.click('#create-submit');
  await staff.page.waitForSelector('#dossier-view:not(.hidden)', { timeout: 15000 });
  check('the counter case opens with a live QR and the technician entry',
    await staff.page.locator('#assist-toggle').isVisible());
  // The patient rail is part of the page, not a nested scroller: a height-capped sticky rail clipped
  // Identification and overlapped the clinical column.
  const rail = await staff.page.evaluate(() => {
    const node = document.querySelector('.patient-rail');
    const style = getComputedStyle(node);
    return {
      position: style.position,
      clipped: node.scrollHeight - node.clientHeight,
      cards: node.querySelectorAll('.rail-card').length,
      identification: /Identification/i.test(node.textContent ?? ''),
    };
  });
  check('the patient rail shows every card without its own scrollbar',
    rail.position !== 'sticky' && rail.clipped <= 1 && rail.cards >= 2 && rail.identification,
    JSON.stringify(rail));
  check('age is unavailable before an exact date of birth is entered',
    (await staff.page.textContent('#calc-age')) === '—'
      && (await staff.page.textContent('#calc-age-hint')).length > 20);

  await staff.page.click('#assist-toggle');
  await staff.page.waitForSelector('#assist-panel:not(.hidden)');
  await staff.page.fill('#a-reason', 'Démangeaisons fictives au bras depuis deux jours.');
  await staff.page.selectOption('#a-forSelf', 'self');
  await staff.page.fill('#a-p-fullName', 'Patient Fictif Assistance');
  await staff.page.fill('#a-p-dateOfBirth', '1960-05-05');
  await staff.page.selectOption('#a-p-sex', 'female');
  await staff.page.fill('#a-p-weightKg', '70');
  await staff.page.fill('#a-p-phone', '5145550108');
  check('a draft without patient evidence explains why attestation is unavailable',
    (await staff.page.textContent('#review-guidance')).length > 20
      && (await staff.page.locator('#review-attest').isDisabled()));
  // Sending on the patient's behalf requires the explicit consent record.
  await staff.page.click('#assist-submit');
  const consentRefusal = await staff.page.textContent('#assist-submit-message');
  check('the assisted submission is refused without the patient consent',
    consentRefusal.length > 0 && (await staff.page.locator('#review-attest').isDisabled()),
    `${consentRefusal} | attest=${await staff.page.locator('#review-attest').isDisabled()}`);
  await staff.page.check('#assist-consent');
  await staff.page.click('#assist-submit');
  await staff.page.waitForFunction(() => (document.querySelector('#case-title')?.textContent ?? '').includes('En attente')
    && document.querySelector('#review-attest')?.disabled === false, null, { timeout: 15000 });
  check('the staff-assisted submission is attributable and opens pharmacist review',
    (await staff.page.textContent('#session-summary')).includes('owner')
      && (await staff.page.locator('#review-attest').isEnabled()));
  const assistedPanel = await staff.page.textContent('#assist-submitted');
  check('the staff entry is named as staff-submitted, never as the patient submission',
    (await staff.page.textContent('#assist-submitted-title')) === CATALOG.fr.assist.staffSubmittedTitle
      && /personnel/i.test(assistedPanel)
      && !/transmise par le patient/i.test(assistedPanel), assistedPanel.slice(0, 160));
  // The submit block belongs to an editable case only; it is gone once the case is submitted.
  await staff.page.waitForSelector('#assist-submit-block.hidden', { state: 'attached' });
  // Laboratory inputs and a vital sign feed the calculators; the Framingham table stays unavailable
  // until the pharmacist acknowledges the transcribed model.
  const assistId = (await staff.page.textContent('#case-title')).match(/[0-9a-f]{8}/)?.[0] ?? '';
  check('the assisted case reference is visible', assistId.length === 8, assistId);
  for (const [analyte, value, unit] of [
    ['Créatinine', '100', 'µmol/L'], ['Chol', '5.2', 'mmol/L'], ['HDL', '1.3', 'mmol/L'],
  ]) {
    await staff.page.fill('#lab-analyte', analyte);
    await staff.page.fill('#lab-value', value);
    await staff.page.fill('#lab-unit', unit);
    await staff.page.fill('#lab-date', '2026-11-10');
    await staff.page.selectOption('#lab-availability', 'available');
    await staff.page.selectOption('#lab-source', 'dsq');
    await staff.page.click('#lab-add');
    await staff.page.waitForFunction((name) => (document.querySelector('#labs-list')?.textContent ?? '').includes(name), analyte, { timeout: 15000 });
  }
  const previewBeforeVital = await staff.page.textContent('#preview-text');
  await staff.page.fill('#vital-sbp', '138');
  await staff.page.fill('#vital-dbp', '86');
  await staff.page.fill('#vital-date', '2026-11-11');
  await staff.page.click('#vital-add');
  await staff.page.waitForFunction(() => (document.querySelector('#vitals-list')?.textContent ?? '').includes('138'), null, { timeout: 15000 });
  // A clinical write refreshes the Aperçu through `refreshCase`, without closing and reopening.
  await staff.page.waitForFunction(
    () => /TA 138\/86/.test(document.querySelector('#preview-text')?.textContent ?? ''),
    null, { timeout: 15000 },
  );
  check('the Aperçu updates automatically after a vital sign is added',
    !previewBeforeVital.includes('138/86')
      && /TA 138\/86/.test(await staff.page.textContent('#preview-text')));
  // A real browser must list an uploaded attachment. This is the regression for a loop variable
  // named `document` shadowing the DOM global: server-only tests stayed green while every rendered
  // document list threw.
  const docPath = path.join(dir, 'contexte-fictif.txt');
  fs.writeFileSync(docPath, 'Contexte fictif de démonstration.\n');
  await staff.page.setInputFiles('#document-file', docPath);
  await staff.page.fill('#document-note', 'document fictif');
  await staff.page.click('#document-add');
  await staff.page.waitForFunction(() => /contexte-fictif\.txt/.test(document.querySelector('#documents-list')?.textContent ?? ''), null, { timeout: 20000 });
  check('an uploaded document is listed with a download link',
    (await staff.page.locator('#documents-list a').count()) === 1
      && (await staff.page.locator('#documents-list a').first().getAttribute('href')).includes('/documents/'));
  await staff.page.selectOption('#meta-smoker', 'no');
  await staff.page.selectOption('#meta-hta', 'yes');
  await staff.page.click('#meta-save');
  await staff.page.waitForFunction(() => /Cockcroft/.test(document.querySelector('#calc-clcr-hint')?.textContent ?? ''), null, { timeout: 15000 });
  check('the creatinine clearance is computed and states its limits',
    /\d/.test(await staff.page.textContent('#calc-clcr'))
      && /Cockcroft/.test(await staff.page.textContent('#calc-clcr-hint')));
  check('the transcribed Framingham model stays unavailable until acknowledged',
    (await staff.page.textContent('#calc-frs')) === '—'
      && /non validée|not validated/.test(await staff.page.textContent('#calc-frs-hint')));
  await staff.page.check('#meta-frs-ack');
  await staff.page.click('#meta-save');
  await staff.page.waitForFunction(() => /%/.test(document.querySelector('#calc-frs')?.textContent ?? ''), null, { timeout: 15000 });
  check('an acknowledged model yields a labelled estimate',
    /%/.test(await staff.page.textContent('#calc-frs'))
      && /Framingham/.test(await staff.page.textContent('#calc-frs-hint')));

  // The AI-facing copy is a structural whitelist and the full copy is explicitly local/identifying.
  const assistedCaseId = await staff.page.evaluate(async () => {
    const list = await (await fetch('/consultation/api/staff/queue?status=submitted')).json();
    return (list.consultations ?? []).find((row) => row.patientName === 'Patient Fictif Assistance')?.id ?? '';
  });
  check('the assisted case is listed in the waiting list', assistedCaseId.length > 8, assistedCaseId);
  const assistedPreview = await staffApi(staff.page, `/api/staff/consultations/${assistedCaseId}/preview`, {});
  const aiCopy = String(assistedPreview.deidentifiedPreview ?? '');
  check('the AI copy carries structured codes only',
    /answer\.forSelf=self/.test(aiCopy)
      && /lab\.creatinine=available/.test(aiCopy)
      && /vital\.blood-pressure=recorded/.test(aiCopy)
      && !/Patient Fictif|Démangeaisons|1960-05-05|5145550108/.test(aiCopy)
      && !/\d{4}-\d{2}-\d{2}/.test(aiCopy), aiCopy);
  check('the complete copy is the identifying local record',
    assistedPreview.preview.includes('Patient Fictif Assistance')
      && assistedPreview.preview.includes('Démangeaisons fictives'));
  // Patient history is an explicit, staff-confirmed association; nothing is merged on a name match.
  await staff.page.click('#patient-link summary');
  const linkOptions = await staff.page.locator('#patient-link-select option').evaluateAll(
    (options) => options.map((option) => option.value).filter(Boolean),
  );
  check('association candidates are addressed by opaque tenant-local ids',
    linkOptions.length >= 1 && linkOptions.every((value) => /^p_[0-9a-f-]{36}$/.test(value)), linkOptions.join(','));
  await staff.page.selectOption('#patient-link-select', linkOptions[0]);
  await staff.page.click('#patient-link-save');
  await staff.page.waitForFunction(() => /associé|linked/i.test(document.querySelector('#patient-link-message')?.textContent ?? ''), null, { timeout: 15000 });
  // The count is refreshed by the follow-up read; wait for the rendered value, not just the message.
  await staff.page.waitForFunction(() => Number(document.querySelector('#patient-history-count')?.textContent?.match(/\d+/)?.[0] ?? 0) >= 2, null, { timeout: 15000 });
  check('the case joins the chosen dossier only after the explicit confirmation',
    /associé|linked/i.test(await staff.page.textContent('#patient-link-message'))
      && Number((await staff.page.textContent('#patient-history-count')).match(/\d+/)?.[0] ?? 0) >= 2);
  await noOverflow(staff.page, 'assisted case 1440');
  await shot(staff.page, 'consultation-assisted-1440');

  // A second pharmacy never sees the case.
  const otherStaff = await newPage({ width: 390, height: 820 });
  await otherStaff.page.goto(`${local}/equipe`);
  await otherStaff.page.waitForSelector('#login-panel:not(.hidden)');
  await otherStaff.page.fill('#username', 'alpha');
  await otherStaff.page.fill('#password', STAFF_PASSWORD);
  await otherStaff.page.click('#login-submit');
  await otherStaff.page.waitForSelector('#workspace:not(.hidden)');
  await otherStaff.page.click('#waiting-open');
  await otherStaff.page.waitForSelector('#waiting-dialog[open]');
  await otherStaff.page.waitForFunction(() => document.querySelectorAll('#queue-list li').length === 0);
  check('another pharmacy sees an empty waiting list', await otherStaff.page.locator('#queue-list li').count() === 0);
  const crossCase = await otherStaff.page.evaluate(async () => {
    const list = await (await fetch('/consultation/api/staff/queue?status=completed')).json();
    return list;
  });
  check('another pharmacy cannot list the completed case', crossCase.consultations.length === 0, JSON.stringify(crossCase));
  await otherStaff.page.click('#waiting-close');
  await noOverflow(otherStaff.page, 'staff 390');
  await shot(otherStaff.page, 'consultation-staff-390', { fullPage: true });
  await otherStaff.context.close();
  await staff.context.close();

  // The queue itself, at a phone width, with real rows: the dashboard work starts there.
  const mobileStaff = await newPage({ width: 390, height: 820 });
  await mobileStaff.page.goto(`${local}/equipe`);
  await mobileStaff.page.waitForSelector('#login-panel:not(.hidden)');
  await mobileStaff.page.fill('#username', 'owner');
  await mobileStaff.page.fill('#password', STAFF_PASSWORD);
  await mobileStaff.page.click('#login-submit');
  await mobileStaff.page.waitForSelector('#workspace:not(.hidden)');
  await mobileStaff.page.waitForFunction(() => document.querySelectorAll('#queue-list li').length >= 1);
  check('the mobile queue identifies each row',
    (await mobileStaff.page.textContent('#queue-list')).includes(PRIVATE.fullName));
  await noOverflow(mobileStaff.page, 'staff queue 390');
  await shot(mobileStaff.page, 'consultation-staff-queue-390', { fullPage: true });
  await mobileStaff.context.close();

  // Blocked browser storage is a convenience failure, not a boot failure.
  const blockedStaffContext = await browser.newContext({ viewport: { width: 390, height: 820 }, locale: 'fr-CA' });
  await blockedStaffContext.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new Error('storage-blocked'); },
    });
  });
  const blockedStaff = await blockedStaffContext.newPage();
  const blockedStaffErrors = [];
  blockedStaff.on('pageerror', (error) => blockedStaffErrors.push(error.message));
  await blockedStaff.goto(`${local}/equipe`);
  await blockedStaff.waitForSelector('#login-panel:not(.hidden)');
  check('the staff workspace loads with blocked storage',
    await blockedStaff.textContent('#login-title') === CATALOG.fr.staff.login);
  check('blocked storage raises no staff page error', blockedStaffErrors.length === 0, blockedStaffErrors.join(' | '));
  await blockedStaffContext.close();

  // ---- 11. opening hours, automatic slots, callback calendar (keyboard only) ----
  const blockStart = (() => { const date = new Date(Date.now() + 86_400_000); date.setHours(10, 0, 0, 0); return date.getTime(); })();
  const calendarStaff = await newPage({ width: 1440, height: 900 });
  await calendarStaff.page.goto(`${local}/equipe`);
  await calendarStaff.page.waitForSelector('#login-panel:not(.hidden)');
  await calendarStaff.page.fill('#username', 'owner');
  await calendarStaff.page.fill('#password', STAFF_PASSWORD);
  await calendarStaff.page.click('#login-submit');
  await calendarStaff.page.waitForSelector('#workspace:not(.hidden)');
  await calendarStaff.page.waitForSelector('#schedule-view:not(.hidden)');
  // Configuring opening hours in Settings updates automatic slots on the schedule.
  await calendarStaff.page.click('#settings-open');
  await calendarStaff.page.waitForSelector('#settings-dialog[open]');
  await calendarStaff.page.selectOption('#hours-slot-minutes', '20');
  await calendarStaff.page.click('#hours-save');
  await calendarStaff.page.waitForFunction(() => /enregistr/i.test(document.querySelector('#hours-message')?.textContent ?? ''));
  await calendarStaff.page.click('#settings-close');
  check('opening hours populate automatic slot chips on the schedule',
    (await calendarStaff.page.locator('#open-slot-chips button.chip').count()) >= 1);
  // Seed 3 30-min patient callback blocks via the staff blocks endpoint for the keyboard-only patient picker.
  const createdBlocks = await staffApi(calendarStaff.page, '/api/calendar/staff/blocks', {
    method: 'POST', body: { startsAt: blockStart, count: 3 },
  });
  check('a three-window callback range is created', createdBlocks.ok && createdBlocks.blocks?.length === 3);
  await noOverflow(calendarStaff.page, 'staff calendar desktop');

  const calendarPatient = await newPage({ width: 1440, height: 900 });
  await calendarPatient.page.goto(`${local}/?lang=fr`);
  await calendarPatient.page.waitForSelector('#start-panel:not(.hidden)');
  await signIn(calendarPatient.page, 'calendar-browser@example.test');
  await newCase(calendarPatient.page);
  await calendarPatient.page.fill('#q-reason', PUBLIC.reason);
  await goStage(calendarPatient.page, 2);
  await calendarPatient.page.fill('#q-onset', PUBLIC.onset);
  await goStage(calendarPatient.page, 3);
  await calendarPatient.page.fill('#private-fullName', 'Patient Fictif Calendrier');
  await calendarPatient.page.selectOption('#pharmacy', PHARMACY);
  await calendarPatient.page.check('#patient-privacy-consent');
  await calendarPatient.page.click('#submit');
  await calendarPatient.page.waitForSelector('#submitted-panel:not(.hidden)');
  await calendarPatient.page.waitForSelector('#slot-list li button');
  check('the patient sees the pharmacy callback windows', (await calendarPatient.page.locator('#slot-list li').count()) === 3);
  check('no window is booked yet', /Aucune fenêtre réservée/.test(await calendarPatient.page.textContent('#booking-window')));
  await calendarPatient.page.focus('#print-link');
  let tabbed = 0;
  while (tabbed < 8 && !(await calendarPatient.page.evaluate(() => document.activeElement?.closest('#slot-list') !== null))) {
    await calendarPatient.page.keyboard.press('Tab');
    tabbed += 1;
  }
  check('Tab reaches the slot buttons without a mouse', await calendarPatient.page.evaluate(() => document.activeElement?.closest('#slot-list') !== null), `tabs=${tabbed}`);
  await calendarPatient.page.keyboard.press('Enter');
  await calendarPatient.page.waitForSelector('#hold-confirm');
  check('Enter on a slot holds it', /Retenue 10 minutes/.test(await calendarPatient.page.textContent('#slot-list')));
  check('the held slot reports aria-pressed', await calendarPatient.page.locator('#slot-list button[aria-pressed="true"]').count() === 1);
  await calendarPatient.page.focus('#hold-confirm');
  await calendarPatient.page.keyboard.press('Enter');
  await calendarPatient.page.waitForSelector('#booking-cancel:not(.hidden)');
  check('confirming books the window', /Fenêtre réservée/.test(await calendarPatient.page.textContent('#booking-window')));
  await calendarPatient.page.waitForSelector('#patient-badge:not(.hidden)');
  check('the confirmation raises one unread badge', (await calendarPatient.page.textContent('#patient-badge')) === '1');
  await calendarPatient.page.click('#patient-badge');
  await calendarPatient.page.waitForFunction(() => document.querySelector('#patient-badge')?.classList.contains('hidden'));
  check('the badge clears once read', await calendarPatient.page.locator('#patient-badge').isHidden());
  await noOverflow(calendarPatient.page, 'patient calendar booked 1440');
  // A plain day toggle re-reads the grid; check the booked case in History -> Dossier -> Schedule.
  await calendarStaff.page.click('#date-prev');
  await calendarStaff.page.click('#date-next');
  await calendarStaff.page.click('#nav-historique');
  await calendarStaff.page.waitForSelector('#history-view:not(.hidden)');
  await calendarStaff.page.locator('#history-table tr', { hasText: CATALOG.fr.staff.dashboard.statuses.booked })
    .first().locator('button').first().click();
  await calendarStaff.page.waitForSelector('#dossier-view:not(.hidden)');
  check('a booked case opens from the history table',
    (await calendarStaff.page.textContent('#case-title')).includes(CATALOG.fr.staff.dashboard.statuses.booked));
  const bookingButtons = await calendarStaff.page.locator('#booking-blocks button').allTextContents();
  check('a booked case offers only rescheduling and no second booking',
    bookingButtons.every((label) => label.trim() === CATALOG.fr.calendar.moveHere)
      && !bookingButtons.some((label) => label.trim() === 'Planifier'),
    JSON.stringify(bookingButtons));
  await calendarStaff.page.click('#dossier-back');
  await calendarStaff.page.waitForSelector('#schedule-view:not(.hidden)');
  const blockDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(blockStart));
  await calendarStaff.page.fill('#staff-date', blockDay);
  await calendarStaff.page.waitForFunction(() => document.querySelectorAll('#schedule-list li').length >= 1);
  check('the day schedule lists the booked consultation',
    /Planifiée/.test(await calendarStaff.page.textContent('#schedule-list')));
  await noOverflow(calendarStaff.page, 'staff calendar case');
  await calendarPatient.context.close();
  await calendarStaff.context.close();

  // A pharmacist device outside Montreal still enters Montreal wall time: the same 10:00 creates a
  // 10:00 America/Toronto window (15:00 UTC in March, EST).
  const tokyo = await newPage({ width: 1280, height: 900 }, { timezoneId: 'Asia/Tokyo' });
  await tokyo.page.goto(`${local}/equipe`);
  await tokyo.page.waitForSelector('#login-panel:not(.hidden)');
  await tokyo.page.fill('#username', 'owner');
  await tokyo.page.fill('#password', STAFF_PASSWORD);
  await tokyo.page.click('#login-submit');
  await tokyo.page.waitForSelector('#workspace:not(.hidden)');
  await tokyo.page.waitForSelector('#schedule-view:not(.hidden)');
  const expectedToronto = Date.UTC(2027, 2, 10, 15, 0);
  await tokyo.page.click('#counter-open');
  await tokyo.page.waitForSelector('#consultation-dialog[open]');
  await tokyo.page.fill('#create-first-name', 'Tokyo');
  await tokyo.page.fill('#create-last-name', 'Montreal');
  await tokyo.page.fill('#create-phone', '5145550195');
  await tokyo.page.fill('#create-date', '2027-03-10');
  await tokyo.page.selectOption('#create-time', String(expectedToronto));
  await tokyo.page.click('#create-submit');
  await tokyo.page.waitForSelector('#dossier-view:not(.hidden)', { timeout: 15000 });
  const tokyoBlocks = await tokyo.page.evaluate(async (ts) => (
    await (await fetch(`/consultation/api/calendar/staff/blocks?from=${ts - 3600_000}&to=${ts + 3600_000}`)).json()
  ).blocks, expectedToronto);
  check('a device outside Montreal creates a Montreal wall-time window',
    tokyoBlocks.some((block) => block.startsAt === expectedToronto), JSON.stringify(tokyoBlocks.map((b) => b.startsAt)));
  await tokyo.context.close();

  // ---- 12. settings: theme, notification preference and encrypted backup UI ----
  const settings = await newPage({ width: 1440, height: 1000 });
  await settings.page.goto(`${local}/equipe`);
  await settings.page.waitForSelector('#login-panel:not(.hidden)');
  await settings.page.fill('#username', 'owner');
  await settings.page.fill('#password', STAFF_PASSWORD);
  await settings.page.click('#login-submit');
  await settings.page.waitForSelector('#workspace:not(.hidden)');
  await settings.page.click('#settings-open');
  await settings.page.waitForSelector('#settings-dialog[open]');
  check('settings expose an enabled encrypted local backup', await settings.page.locator('#backup-create').isEnabled());
  check('settings describe the key custody limit', /AES-256-GCM/.test(await settings.page.textContent('#settings-backup-key')));
  await settings.page.selectOption('#theme-select', 'dark');
  check('the dark theme is applied to the document',
    await settings.page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
  check('the theme survives a reload',
    await settings.page.evaluate(() => localStorage.getItem('consultation:staff-theme')) === 'dark');

  const downloadPromise = settings.page.waitForEvent('download');
  await settings.page.click('#backup-create');
  const download = await downloadPromise;
  const backupPath = path.join(dir, 'settings-backup.json');
  await download.saveAs(backupPath);
  const backupText = fs.readFileSync(backupPath, 'utf8');
  check('the downloaded backup is encrypted and carries no private value',
    JSON.parse(backupText).format === 'aipharmagent-consultation-backup'
      && !backupText.includes(PRIVATE.fullName) && !backupText.includes(PUBLIC.reason));

  await settings.page.setInputFiles('#backup-file', backupPath);
  await settings.page.waitForSelector('#backup-apply:not(.hidden)');
  check('a restore preview shows what the file contains',
    /Aperçu/.test(await settings.page.textContent('#backup-message')));
  await settings.page.click('#backup-apply');
  check('restore without the confirmation is refused',
    (await settings.page.textContent('#backup-message')) === CATALOG.fr.settings.backupConfirmRequired);
  await settings.page.check('#backup-confirm');
  await settings.page.click('#backup-apply');
  await settings.page.waitForFunction(() => /Restauration terminée/.test(document.querySelector('#backup-message')?.textContent ?? ''));
  check('a confirmed restore completes with a pre-restore snapshot',
    /Restauration terminée/.test(await settings.page.textContent('#backup-message')));
  await settings.page.keyboard.press('Escape');
  await settings.context.close();

  // ---- 12b. theme matrix: rendered contrast, no flash, reload and logout persistence ----
  {
    const themed = await newPage({ width: 1440, height: 1000 });
    const page = themed.page;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const audit = async (label) => {
      const result = await auditRenderedContrast(page);
      check(`${label}: rendered text and UI contrast`, result.failures.length === 0 && result.textChecks >= 5,
        JSON.stringify(result.failures.slice(0, 4)));
    };
    await page.goto(`${local}/equipe`, { waitUntil: 'domcontentloaded' });
    const boot = await page.evaluate(() => {
      const script = document.querySelector('head script[src*="theme-boot"]');
      return { present: Boolean(script), sync: Boolean(script) && !script.defer && !script.async };
    });
    check('a synchronous external script applies the stored theme before the module', boot.present && boot.sync,
      JSON.stringify(boot));
    await audit('staff sign-in light');
    const ringSignIn = await focusRingContrast(page, '#username');
    check('the sign-in field focus ring meets 3:1', ringSignIn.ok, JSON.stringify(ringSignIn));

    // System theme: no stored override, the OS preference drives both palettes.
    await page.evaluate(() => localStorage.setItem('consultation:staff-theme', 'system'));
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const systemDark = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      background: getComputedStyle(document.body).backgroundColor,
    }));
    check('the system theme follows a dark OS preference',
      systemDark.theme === 'system' && !/255, 255, 255/.test(systemDark.background), JSON.stringify(systemDark));
    await audit('staff sign-in system dark');
    const ringSystemDark = await focusRingContrast(page, '#username');
    check('the sign-in field focus ring meets 3:1 in system dark', ringSystemDark.ok, JSON.stringify(ringSystemDark));
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.waitForTimeout(100);
    const systemLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check('the system theme follows a light OS preference', systemLight === 'rgb(246, 248, 251)', systemLight);
    await audit('staff sign-in system light');
    const ringSystemLight = await focusRingContrast(page, '#username');
    check('the sign-in field focus ring meets 3:1 in system light', ringSystemLight.ok, JSON.stringify(ringSystemLight));

    // The stored preference is the only input: no server write, no cookie.
    await page.evaluate(() => localStorage.setItem('consultation:staff-theme', 'dark'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    const darkAtLoad = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      background: getComputedStyle(document.body).backgroundColor,
    }));
    check('the dark theme is applied at DOMContentLoaded after reload',
      darkAtLoad.theme === 'dark' && !/255, 255, 255/.test(darkAtLoad.background), JSON.stringify(darkAtLoad));
    await audit('staff sign-in dark');
    const ringSignInDark = await focusRingContrast(page, '#username');
    check('the sign-in field focus ring meets 3:1 in dark', ringSignInDark.ok, JSON.stringify(ringSignInDark));

    await page.fill('#username', 'owner');
    await page.fill('#password', STAFF_PASSWORD);
    await page.click('#login-submit');
    await page.waitForSelector('#workspace:not(.hidden)');
    await audit('staff workspace dark');
    const ringWorkspace = await focusRingContrast(page, '#queue-search');
    check('the workspace search focus ring meets 3:1', ringWorkspace.ok, JSON.stringify(ringWorkspace));
    const disabledWorkspace = await auditDisabledStates(page);
    check('workspace disabled controls keep a non-colour cue',
      disabledWorkspace.failures.length === 0, JSON.stringify(disabledWorkspace.failures.slice(0, 3)));
    const workspaceSampled = await page.evaluate(() => ({
      search: Boolean(document.querySelector('#queue-search')),
      primary: Array.from(document.querySelectorAll('button:not(:disabled)'))
        .some((node) => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'),
      calendarCells: document.querySelectorAll('.month-day').length,
      checkboxes: document.querySelectorAll('input[type="checkbox"]').length,
    }));
    check('the workspace audit sampled search, primary, calendar and choice controls',
      workspaceSampled.search && workspaceSampled.primary && workspaceSampled.calendarCells > 0
        && workspaceSampled.checkboxes > 0, JSON.stringify(workspaceSampled));
    await page.screenshot({ path: path.join(SHOT_DIR, 'theme-dark-workspace.png') });
    await page.click('#waiting-open');
    await page.waitForSelector('#waiting-dialog[open]');
    await page.waitForSelector('#queue-list li button', { timeout: 20000 });
    await audit('staff waiting dialog dark');
    const waitingDark = await page.evaluate(() => ({
      rows: document.querySelectorAll('#queue-list li').length,
      rowText: document.querySelector('#queue-list li')?.textContent?.trim().slice(0, 40) ?? '',
      labels: Array.from(document.querySelectorAll('#queue-list .queue-meta'))
        .map((node) => node.textContent.trim()).filter(Boolean).slice(0, 4),
    }));
    check('the open waiting dialog has a measured row and status label in dark',
      waitingDark.rows >= 1 && waitingDark.rowText.length > 0 && waitingDark.labels.length >= 1,
      JSON.stringify(waitingDark));
    const ringWaitingDark = await focusRingContrast(page, '#queue-list li button');
    check('a waiting-list row keeps a 3:1 focus ring in dark', ringWaitingDark.ok, JSON.stringify(ringWaitingDark));
    await page.click('#waiting-close');
    await page.click('#settings-open');
    await page.waitForSelector('#settings-dialog[open]');
    await audit('staff settings dialog dark');
    const themeLabel = (await page.textContent('#settings-theme-label')) ?? '';
    const themeState = await page.evaluate(() => {
      const select = document.getElementById('theme-select');
      return { value: select?.value, named: Boolean(select?.labels?.length) };
    });
    check('the theme control is named in French and reports its state',
      /Thème/i.test(themeLabel) && themeState.named && themeState.value === 'dark',
      JSON.stringify({ themeLabel, themeState }));
    const badgeLabels = await page.evaluate(() => Array.from(document.querySelectorAll(
      '.sync-status, .slot-state, .channel-badge, .state-badge, .tag',
    )).map((node) => node.textContent.trim()).filter(Boolean));
    check('status badges keep a text label in dark', badgeLabels.length >= 1, JSON.stringify(badgeLabels.slice(0, 4)));
    const ringDark = await focusRingContrast(page, '#theme-select');
    check('the focus ring meets 3:1 in dark', ringDark.ok, JSON.stringify(ringDark));
    await page.selectOption('#theme-select', 'light');
    await page.waitForTimeout(150);
    await audit('staff settings dialog light');
    const ringLight = await focusRingContrast(page, '#theme-select');
    check('the focus ring meets 3:1 in light', ringLight.ok, JSON.stringify(ringLight));
    await page.click('#settings-close');
    await audit('staff workspace light');
    const ringWorkspaceLight = await focusRingContrast(page, '#queue-search');
    check('the workspace search focus ring meets 3:1 in light', ringWorkspaceLight.ok, JSON.stringify(ringWorkspaceLight));
    await page.click('#waiting-open');
    await page.waitForSelector('#waiting-dialog[open]');
    await page.waitForSelector('#queue-list li button', { timeout: 20000 });
    await audit('staff waiting dialog light');
    const waitingLight = await page.evaluate(() => ({
      rows: document.querySelectorAll('#queue-list li').length,
      labels: Array.from(document.querySelectorAll('#queue-list .queue-meta'))
        .map((node) => node.textContent.trim()).filter(Boolean).length,
    }));
    check('the open waiting dialog has a measured row and status label in light',
      waitingLight.rows >= 1 && waitingLight.labels >= 1, JSON.stringify(waitingLight));
    const ringWaitingLight = await focusRingContrast(page, '#queue-list li button');
    check('a waiting-list row keeps a 3:1 focus ring in light', ringWaitingLight.ok, JSON.stringify(ringWaitingLight));
    await page.click('#waiting-close');

    // Authenticated views under the system preference: dark then light, without a reload.
    await page.click('#settings-open');
    await page.waitForSelector('#settings-dialog[open]');
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.selectOption('#theme-select', 'system');
    await page.click('#settings-close');
    await audit('staff workspace system dark');
    const ringSystemWorkspaceDark = await focusRingContrast(page, '#queue-search');
    check('the workspace focus ring meets 3:1 in system dark', ringSystemWorkspaceDark.ok, JSON.stringify(ringSystemWorkspaceDark));
    const systemCanvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check('the authenticated system-dark workspace uses the dark canvas',
      systemCanvas === 'rgb(11, 20, 27)', systemCanvas);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.waitForTimeout(100);
    await audit('staff workspace system light');
    const ringSystemWorkspaceLight = await focusRingContrast(page, '#queue-search');
    check('the workspace focus ring meets 3:1 in system light', ringSystemWorkspaceLight.ok, JSON.stringify(ringSystemWorkspaceLight));
    await page.click('#settings-open');
    await page.waitForSelector('#settings-dialog[open]');
    await page.selectOption('#theme-select', 'light');
    await page.click('#settings-close');

    await page.click('#waiting-open');
    await page.waitForSelector('#queue-list li button', { timeout: 20000 });
    await page.locator('#queue-list li').first().locator('button').last().click();
    await page.waitForSelector('#dossier-view:not(.hidden)', { timeout: 20000 });
    const nativeChoices = await page.evaluate(() => {
      const checked = document.getElementById('consent-ai');
      const unchecked = document.getElementById('consent-collection');
      if (checked) checked.checked = true;
      if (unchecked) unchecked.checked = false;
      return ['consent-ai', 'consent-collection'].map((id) => {
        const node = document.getElementById(id);
        return node ? { id, checked: node.checked, visible: node.getBoundingClientRect().width > 0 } : { id, missing: true };
      });
    });
    check('the dossier exercises a visible checked and unchecked choice',
      nativeChoices.every((entry) => entry.visible)
        && nativeChoices.some((entry) => entry.checked === true)
        && nativeChoices.some((entry) => entry.checked === false), JSON.stringify(nativeChoices));
    await audit('staff dossier light');
    const ringDossier = await focusRingContrast(page, '#note-body');
    check('the dossier note focus ring meets 3:1 in light', ringDossier.ok, JSON.stringify(ringDossier));
    await page.click('#theme-toggle');
    await page.waitForTimeout(100);
    await audit('staff dossier dark');
    await page.screenshot({ path: path.join(SHOT_DIR, 'theme-dark-dossier.png') });
    if (await page.locator('#review-attest').isEnabled()) {
      await page.click('#review-attest');
      await page.waitForSelector('#review-attest:disabled', { timeout: 15000 });
    }
    const disabledDossier = await auditDisabledStates(page);
    check('dossier disabled controls keep a non-colour cue with real samples',
      disabledDossier.checks >= 1 && disabledDossier.failures.length === 0,
      JSON.stringify({ sampled: disabledDossier.sampled, failures: disabledDossier.failures.slice(0, 3) }));
    const ringDossierDark = await focusRingContrast(page, '#note-body');
    check('the dossier note focus ring meets 3:1 in dark', ringDossierDark.ok, JSON.stringify(ringDossierDark));

    // Print/PDF in a system-dark session must resolve the complete light palette, including notices.
    await page.evaluate(() => {
      localStorage.setItem('consultation:staff-theme', 'system');
      document.documentElement.dataset.theme = 'system';
    });
    await page.emulateMedia({ media: 'print', colorScheme: 'dark', reducedMotion: 'reduce' });
    const printPalette = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const staff = getComputedStyle(document.body);
      const token = (style, name) => style.getPropertyValue(name).trim();
      return {
        text: token(root, '--text'), muted: token(root, '--text-muted'), surface: token(root, '--surface'),
        raised: token(root, '--surface-raised'), sunken: token(root, '--surface-sunken'),
        border: token(root, '--border'), accentSoft: token(root, '--accent-soft'), warning: token(root, '--warning'),
        warningSoft: token(root, '--warning-soft'), pendingSoft: token(root, '--pending-soft'),
        onDanger: token(root, '--on-danger'), onWarning: token(root, '--on-warning'),
        danger: token(root, '--danger'), success: token(root, '--success'),
        staffBorder: token(staff, '--border'), staffMuted: token(staff, '--text-muted'),
        staffWarning: token(staff, '--warning'), staffAccentSoft: token(staff, '--accent-soft'),
        staffOnDanger: token(staff, '--on-danger'), staffOnWarning: token(staff, '--on-warning'),
        background: getComputedStyle(document.body).backgroundColor,
      };
    });
    check('print resolves the complete light palette in a system-dark session',
      printPalette.text === '#182c46' && printPalette.surface === '#ffffff'
        && printPalette.raised === '#ffffff' && printPalette.sunken === '#f3f6f8'
        && printPalette.border === '#6f7f95' && printPalette.accentSoft === '#eaf1fa'
        && printPalette.warning === '#735517' && printPalette.warningSoft === '#f8f2e5'
        && printPalette.pendingSoft === '#f8f2e5' && printPalette.onDanger === '#ffffff'
        && printPalette.onWarning === '#ffffff'
        && printPalette.staffBorder === '#6f7f95' && printPalette.staffMuted === '#526176'
        && printPalette.staffWarning === '#735517' && printPalette.staffAccentSoft === '#eaf1fa'
        && printPalette.staffOnDanger === '#ffffff' && printPalette.staffOnWarning === '#ffffff'
        && /255, 255, 255/.test(printPalette.background),
      JSON.stringify(printPalette));
    const printAudit = await auditRenderedContrast(page);
    check('print text keeps 4.5:1 on the light palette', printAudit.failures.length === 0,
      JSON.stringify(printAudit.failures.slice(0, 3)));
    await page.emulateMedia({ media: 'screen', colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.evaluate(() => localStorage.setItem('consultation:staff-theme', 'dark'));
    await page.click('#logout');
    await page.waitForSelector('#login-panel:not(.hidden)');
    const afterLogout = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      stored: localStorage.getItem('consultation:staff-theme'),
    }));
    check('the theme preference survives logout', afterLogout.theme === 'dark' && afterLogout.stored === 'dark',
      JSON.stringify(afterLogout));
    await themed.context.close();
  }


  // ---- 12c. public/patient pages keep the pre-W2-01a palette ----
  {
    const pub = await newPage({ width: 1440, height: 900 });
    await pub.page.goto(`${local}/patient`, { waitUntil: 'domcontentloaded' });
    const patientPalette = await pub.page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const field = document.querySelector('input:not([type="hidden"])');
      return {
        staffClass: document.body.classList.contains('staff'),
        theme: document.documentElement.dataset.theme || null,
        path: location.pathname, title: document.title,
        sheets: document.styleSheets.length,
        bodyStart: document.body.textContent.trim().slice(0, 40),
        muted: root.getPropertyValue('--text-muted').trim(),
        border: root.getPropertyValue('--border').trim(),
        focus: root.getPropertyValue('--focus').trim(),
        fieldBorder: field ? getComputedStyle(field).borderTopColor : null,
        boot: Boolean(document.querySelector('script[src*="theme-boot"]')),
      };
    });
    check('patient pages keep the unified consultation palette and no theme boot',
      !patientPalette.staffClass && patientPalette.theme === null
        && patientPalette.muted.toLowerCase() === '#526478'
        && patientPalette.border.toLowerCase() === '#c5d1df'
        && patientPalette.focus.toLowerCase() === '#2459a2'
        && (!patientPalette.fieldBorder || patientPalette.fieldBorder === 'rgb(197, 209, 223)')
        && !patientPalette.boot,
      JSON.stringify(patientPalette));
    const patientDisabled = await pub.page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button')).filter((node) => !node.disabled);
      buttons.slice(0, 2).forEach((node) => { node.disabled = true; });
      return Array.from(document.querySelectorAll('button:disabled'))
        .map((node) => ({ id: node.id, border: getComputedStyle(node).borderTopStyle }));
    });
    check('patient disabled controls keep their previous border',
      patientDisabled.length >= 1 && patientDisabled.every((entry) => entry.border !== 'dashed'),
      JSON.stringify(patientDisabled));
    await pub.page.goto(`${local}/invitation`, { waitUntil: 'domcontentloaded' });
    const inviteDisabled = await pub.page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button')).filter((node) => !node.disabled);
      buttons.slice(0, 1).forEach((node) => { node.disabled = true; });
      return Array.from(document.querySelectorAll('button:disabled'))
        .map((node) => ({ id: node.id, border: getComputedStyle(node).borderTopStyle }));
    });
    check('invitation disabled controls keep their previous border',
      inviteDisabled.every((entry) => entry.border !== 'dashed'), JSON.stringify(inviteDisabled));
    await pub.context.close();
  }

  // ---- 13. new-Rx: QR form, technician laboratories, pharmacist review, follow-up, mobile case ----
  {
    const staff = await newPage({ width: 1440, height: 950 });
    await staff.page.goto(`${local}/equipe`);
    await staff.page.waitForSelector('#login-panel:not(.hidden)');
    await staff.page.fill('#username', 'owner');
    await staff.page.fill('#password', STAFF_PASSWORD);
    await staff.page.click('#login-submit');
    await staff.page.waitForSelector('#workspace:not(.hidden)');
    // The new-Rx workflow is no longer a primary tab: its case is created by the technician flow and
    // reached through the same waiting list once the patient's form is submitted.
    const rxCreated = await staffApi(staff.page, '/api/staff/cases', {
      method: 'POST', body: { locale: 'fr', kind: 'new-rx', channel: 'counter' },
    });
    check('a technician can still open a new-prescription case', rxCreated.consultation?.kind === 'new-rx', JSON.stringify(rxCreated));
    check('the new-Rx kind stays out of the primary navigation',
      await staff.page.locator('#nav-newrx').count() === 0);
    const rxInvitation = await staffApi(staff.page, `/api/staff/consultations/${rxCreated.consultation.id}/invitations`, {
      method: 'POST', body: {},
    });
    const invitationUrl = String(rxInvitation.url ?? '');
    check('the invitation link uses the fragment and carries no patient identity',
      /^https?:\/\/[^/]+\/consultation\/invitation#[A-Za-z0-9_-]{43}$/.test(invitationUrl)
        && !invitationUrl.includes('Patient') && !invitationUrl.includes('RAMQ'), invitationUrl);

    // The server renders the same QR the sheet prints; it must decode to the fragment URL, not merely
    // exist as markup.
    const qrContext = await browser.newContext({ viewport: { width: 320, height: 320 } });
    const qrPage = await qrContext.newPage();
    await qrPage.setContent(`<body style="margin:0;background:#fff"><img id="qr" width="300" height="300" alt="" src="${rxInvitation.qrSvg ?? ''}"></body>`);
    await qrPage.waitForFunction(() => document.querySelector('#qr')?.complete === true);
    const qrPng = await qrPage.locator('#qr').screenshot();
    await qrContext.close();
    const raster = PNG.sync.read(qrPng);
    const decoded = jsQRDecoder(new Uint8ClampedArray(raster.data), raster.width, raster.height);
    check('the printed QR actually decodes to the invitation link', decoded?.data === invitationUrl, decoded?.data ?? 'no decode');

    const phone = await newPage({ width: 390, height: 844 });
    await phone.page.goto(invitationUrl);
    await phone.page.waitForSelector('#form-panel:not(.hidden)', { timeout: 15000 });
    check('the phone cannot see a dossier or history in the QR flow',
      await phone.page.locator('#list-panel').count() === 0 && await phone.page.locator('#transcript').count() === 0);
    check('the fragment capability is removed from the address bar after redemption',
      (await phone.page.evaluate(() => location.hash)) === '');
    check('stage one shows no identity field', await phone.page.locator('#p-fullName').count() === 0);
    await phone.page.fill('#q-reason', 'Renouvellement fictif pour la pression.');
    await phone.page.fill('#q-medication', 'Médicament fictif 10 mg');
    await phone.page.selectOption('#q-newPatient', 'no');
    await phone.page.click('#next');
    await phone.page.waitForFunction(() => /2\./.test(document.querySelector('#progress')?.textContent ?? ''));
    check('stage two is a clinical detail stage, not identity', await phone.page.locator('#p-fullName').count() === 0);
    for (const [id, value] of [
      ['q-pregnancy', 'not-applicable'], ['q-breastfeeding', 'no'], ['q-smoking', 'none'],
      ['q-allergies', 'yes'], ['q-brandOnly', 'no'], ['q-insuranceChange', 'no'],
      ['q-otherPharmacy', 'no'], ['q-medsChanged', 'no'], ['q-symptoms', 'no'],
      ['q-otc', 'no'], ['q-adherence', 'regular'],
    ]) await phone.page.selectOption(`#${id}`, value);
    check('a positive allergy answer reveals its conditional detail',
      await phone.page.locator('#q-allergyDetails').isVisible());
    // Next without the conditional detail is refused and focuses the missing field.
    await phone.page.click('#next');
    check('the conditional detail is required before review',
      await phone.page.locator('#stage-review').isHidden());
    check('the missing conditional detail receives focus',
      await phone.page.evaluate(() => document.activeElement?.id) === 'q-allergyDetails');
    await phone.page.fill('#q-allergyDetails', 'Allergie fictive aux arachides');
    await noOverflow(phone.page, 'phone newRx stage 2 390');
    await phone.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-newrx-phone-390.png'), fullPage: false });
    await phone.page.setViewportSize({ width: 320, height: 720 });
    await noOverflow(phone.page, 'phone newRx stage 2 320');
    await phone.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-newrx-phone-320.png'), fullPage: false });
    await phone.page.setViewportSize({ width: 390, height: 844 });
    await phone.page.click('#next');
    await phone.page.waitForSelector('#stage-review:not(.hidden)');
    check('identity stays optional and collapsed on review', await phone.page.locator('#p-fullName').isHidden());
    // The patient's own private value, distinct from the technician's later entry.
    await phone.page.click('#stage-review details.optional-details summary');
    await phone.page.fill('#p-phone', '5145550199');
    await phone.page.click('#submit');
    await phone.page.waitForSelector('#done-panel:not(.hidden)');
    check('the phone submits without a name or RAMQ', await phone.page.locator('#form-panel').isHidden());
    // A second use of the same capability is refused, even on the same phone.
    const replay = await phone.page.evaluate(async (url) => {
      const token = url.split('#')[1];
      const response = await fetch('/consultation/api/invitations/redeem', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      return response.status;
    }, invitationUrl);
    check('a submitted invitation cannot be redeemed again', replay === 404, String(replay));
    await phone.context.close();

    // The same QR page serves a counter consultation: three stages and an explicit retention consent.
    const consultCase = await staffApi(staff.page, '/api/staff/cases', {
      method: 'POST', body: { locale: 'fr', kind: 'consultation', channel: 'counter' },
    });
    const consultInvitation = await staffApi(staff.page, `/api/staff/consultations/${consultCase.consultation.id}/invitations`, {
      method: 'POST', body: {},
    });
    const consultPhone = await newPage({ width: 390, height: 844 });
    await consultPhone.page.goto(consultInvitation.url);
    await consultPhone.page.waitForSelector('#form-panel:not(.hidden)', { timeout: 15000 });
    check('a counter consultation QR opens the consultation questionnaire',
      (await consultPhone.page.textContent('#form-title')).includes(CATALOG.fr.patientConsultation.title));
    await consultPhone.page.click('#next');
    check('the consultation first stage requires a reason',
      await consultPhone.page.locator('#stage-review').isHidden()
        && await consultPhone.page.evaluate(() => document.activeElement?.id) === 'q-reason');
    await consultPhone.page.fill('#q-reason', 'Démangeaisons fictives depuis deux jours.');
    await consultPhone.page.click('#next');
    await consultPhone.page.waitForFunction(() => /2\./.test(document.querySelector('#progress')?.textContent ?? ''));
    check('the consultation second stage asks symptoms, not identity',
      (await consultPhone.page.locator('#p-fullName').count()) === 0
        && await consultPhone.page.locator('#q-location').isVisible());
    await consultPhone.page.click('#next');
    await consultPhone.page.waitForSelector('#stage-review:not(.hidden)');
    check('the consultation review asks for the name and the retention consent',
      await consultPhone.page.locator('#p-fullName').isVisible()
        && await consultPhone.page.locator('#consent-record').isVisible());
    await consultPhone.page.click('#submit');
    check('the consultation cannot be sent without a name',
      await consultPhone.page.locator('#done-panel').isHidden());
    await consultPhone.page.fill('#p-fullName', 'Patient Fictif Consultation');
    await consultPhone.page.click('#submit');
    check('the consultation cannot be sent without consent',
      await consultPhone.page.locator('#done-panel').isHidden());
    await consultPhone.page.check('#consent-record');
    await consultPhone.page.click('#submit');
    await consultPhone.page.waitForSelector('#done-panel:not(.hidden)', { timeout: 15000 });
    check('the consultation QR submits once with the explicit consent',
      await consultPhone.page.locator('#form-panel').isHidden());
    await consultPhone.context.close();

    // The submitted form reaches the same waiting list; the row names the kind because no name was given.
    await staff.page.click('#waiting-open');
    await staff.page.waitForSelector('#waiting-dialog[open]');
    const rxRow = `#queue-list li[data-case-id="${rxCreated.consultation.id}"]`;
    await staff.page.waitForSelector(`${rxRow} button`, { timeout: 15000 });
    check('the submitted new-Rx case reaches the waiting list',
      /Nouvelle ordonnance|new prescription/i.test(await staff.page.textContent(rxRow)));
    await staff.page.locator(rxRow).locator('button').last().click();
    await staff.page.waitForSelector('#dossier-view:not(.hidden)');
    check('a submitted dossier shows laboratories and hides the spent invitation panel',
      await staff.page.locator('#labs-panel').isVisible() && await staff.page.locator('#invitation-panel').isHidden());
    await noOverflow(staff.page, 'staff newRx desktop');
    await shot(staff.page, 'consultation-newrx-staff-1440');
    await staff.page.fill('#lab-analyte', 'Créatinine fictive');
    await staff.page.fill('#lab-value', '82');
    await staff.page.fill('#lab-unit', 'µmol/L');
    await staff.page.fill('#lab-date', '2026-11-10');
    await staff.page.selectOption('#lab-availability', 'available');
    await staff.page.selectOption('#lab-source', 'dsq');
    await staff.page.click('#lab-add');
    await staff.page.waitForFunction(() => /Créatinine fictive/.test(document.querySelector('#labs-list')?.textContent ?? ''));
    check('a technician laboratory is added to the case', /82/.test(await staff.page.textContent('#labs-list')));
    await staff.page.click('#review-attest');
    await staff.page.waitForFunction(() => /Révision courante/.test(document.querySelector('#review-current')?.textContent ?? ''));
    check('a trusted pharmacist role can attest the exact case', /Révision courante/.test(await staff.page.textContent('#review-current')));
    await staff.page.click('#assist-toggle');
    await staff.page.waitForSelector('#assist-panel:not(.hidden)');
    check('the technician editor opens on demand', await staff.page.locator('#assist-panel').isVisible());
    await staff.page.fill('#a-medication', 'Médicament fictif corrigé au comptoir');
    await staff.page.fill('#a-p-phone', '5145550102');
    await staff.page.click('#assist-save');
    await staff.page.waitForFunction(() => /corrigé au comptoir/.test(document.querySelector('#consult-layer')?.textContent ?? ''), null, { timeout: 15000 });
    check('a staff amendment changes the effective answers', /corrigé au comptoir/.test(await staff.page.textContent('#consult-layer')));
    // Both patient-evidence panels show the patient's private value, never the staff-entered one, and
    // the effective field keeps the staff value as a distinct layer.
    const originalProvenance = await staff.page.textContent('#assist-original-list');
    const submittedProvenance = await staff.page.textContent('#assist-submitted-list');
    check('the patient phone is visible in the original and submitted evidence panels',
      originalProvenance.includes('5145550199') && submittedProvenance.includes('5145550199'),
      `${originalProvenance} | ${submittedProvenance}`);
    check('the staff-entered phone is never presented as patient evidence',
      !originalProvenance.includes('5145550102') && !submittedProvenance.includes('5145550102'));
    check('the private evidence value carries its localized field label',
      submittedProvenance.includes(CATALOG.fr.privateLabels.phone));
    check('the effective private value stays distinct from the patient snapshot',
      await staff.page.inputValue('#a-p-phone') === '5145550102');
    await staff.page.click('#assist-original summary');
    await staff.page.click('#assist-submitted summary');
    check('the patient evidence panels expand with the localized phone label and value',
      await staff.page.locator('#assist-submitted-list').isVisible()
        && (await staff.page.locator('#assist-submitted-list').innerText()).includes('5145550199')
        && (await staff.page.locator('#assist-submitted-list').innerText()).includes(CATALOG.fr.privateLabels.phone));
    await staff.page.locator('#assist-original').scrollIntoViewIfNeeded();
    await staff.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-provenance-1440.png') });
    check('the patient original remains visible separately', await staff.page.locator('#assist-original').isVisible());
    check('the original keeps the patient wording',
      /Médicament fictif 10 mg/.test(await staff.page.textContent('#assist-original')));
    check('a post-submission correction names the patient submission as its evidence',
      (await staff.page.textContent('#assist-original-title')) === CATALOG.fr.assist.originalSubmitted,
      await staff.page.textContent('#assist-original-title'));
    check('the amendment invalidates the pharmacist review',
      /Aucune révision courante/.test(await staff.page.textContent('#review-current')));
    check('the invalidated review remains in history',
      /Invalidée/.test(await staff.page.textContent('#review-list')));
    await staff.page.locator('#assist-panel').scrollIntoViewIfNeeded();
    await staff.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-newrx-assist-1440.png'), fullPage: false });
    await staff.page.fill('#followup-due', '2026-12-01');
    await staff.page.fill('#followup-note', 'Rappel fictif pour la tension.');
    const followUpsBefore = await staff.page.locator('#case-followups li').count();
    await staff.page.click('#followup-add');
    await staff.page.waitForFunction((before) => document.querySelectorAll('#case-followups li').length > before, followUpsBefore, { timeout: 15000 });
    check('a follow-up child is created on the encounter record',
      await staff.page.locator('#case-followups li').count() === followUpsBefore + 1
        && /2026-12-01/.test(await staff.page.textContent('#case-followups')));
    await staff.page.click('#dossier-back');
    await staff.page.waitForSelector('#schedule-view:not(.hidden)');
    await staff.page.selectOption('#filter-followup', 'followup');
    await staff.page.waitForFunction(() => document.querySelectorAll('#followup-list li').length >= 1, null, { timeout: 15000 });
    check('the follow-up list loads without a server refusal',
      (await staff.page.textContent('#calendar-message')) === '', await staff.page.textContent('#calendar-message'));
    check('the follow-up appears in the Suivi filter with its due date',
      /2026-12-01/.test(await staff.page.textContent('#followup-list')));

    // The rendered search contract must agree with what the server filters on: reference, due date and
    // the priority the row shows. The private note is deliberately not searchable.
    check('the search control states the generic fields it filters',
      (await staff.page.getAttribute('#queue-search', 'placeholder')) === CATALOG.fr.queue.placeholder
        && (await staff.page.textContent('#queue-search-label')) === CATALOG.fr.queue.search);
    const followUpTexts = () => staff.page.locator('#followup-list li').allTextContents();
    await staff.page.fill('#queue-search', '2026-12-01');
    await staff.page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('#followup-list li')];
      return rows.length >= 1 && rows.every((row) => row.textContent.includes('2026-12-01'));
    }, null, { timeout: 15000 });
    check('a due-date search returns the dated follow-up without unrelated rows',
      (await followUpTexts()).length >= 1);
    const followUpParent = await staff.page.evaluate(async () => (
      (await (await fetch('/consultation/api/staff/queue?followUp=1')).json()).followUps[0]?.consultationId ?? ''
    ));
    await staff.page.fill('#queue-search', followUpParent.slice(0, 8));
    await staff.page.waitForFunction(() => document.querySelectorAll('#followup-list li').length >= 1, null, { timeout: 15000 });
    check('the case reference shown in the heading finds its follow-up',
      (await followUpTexts()).some((value) => value.includes('2026-12-01')));
    await staff.page.fill('#queue-search', CATALOG.fr.followUp.p2);
    await staff.page.waitForFunction((label) => {
      const rows = [...document.querySelectorAll('#followup-list li')];
      return rows.length >= 1 && rows.every((row) => row.textContent.includes(label));
    }, CATALOG.fr.followUp.p2, { timeout: 15000 });
    check('the localized priority label the row shows is searchable',
      (await followUpTexts()).every((value) => value.includes(CATALOG.fr.followUp.p2)));
    await staff.page.fill('#queue-search', 'Rappel fictif');
    await staff.page.waitForFunction(() => document.querySelectorAll('#followup-list li').length === 0, null, { timeout: 15000 });
    check('a private follow-up note never becomes searchable', await staff.page.locator('#followup-list li').count() === 0);
    check('an empty search result is explained, not a blank pane',
      await staff.page.locator('#followup-empty').isVisible());
    await staff.page.fill('#queue-search', '');
    await staff.page.waitForFunction(() => document.querySelectorAll('#followup-list li').length >= 1, null, { timeout: 15000 });
    await noOverflow(staff.page, 'staff suivi search 1440');
    await shot(staff.page, 'consultation-suivi-search-1440', { fullPage: false });
    // Every display language keeps the truthful search contract.
    for (const locale of STAFF_LOCALES) {
      await setStaffLang(staff.page, locale);
      await staff.page.waitForFunction(
        (expected) => document.querySelector('#queue-search')?.getAttribute('placeholder') === expected,
        CATALOG[locale].queue.placeholder, { timeout: 15000 });
      check(`the search contract follows ${locale}`,
        (await staff.page.textContent('#queue-search-label')) === CATALOG[locale].queue.search);
    }
    await setStaffLang(staff.page, 'fr');
    await staff.page.selectOption('#filter-followup', 'all');
    // The schedule keeps its 420 px editor beside the grid, never over it.
    const layout = await staff.page.evaluate(() => {
      const grid = document.querySelector('.schedule-layout #calendar-panel').getBoundingClientRect();
      const editor = document.querySelector('.schedule-layout #quick-panel').getBoundingClientRect();
      return { gridRight: grid.right, editorLeft: editor.left, editorWidth: editor.width };
    });
    check('the quick editor sits beside the schedule grid',
      layout.editorWidth <= 460 && layout.editorLeft >= layout.gridRight - 2, JSON.stringify(layout));
    // The legacy callback labels used to overwrite the dashboard heading and a stray grid row pushed
    // the schedule panel 367 px down while the month calendar was clipped by the sidebar.
    const scheduleLayout = await staff.page.evaluate(() => {
      const panel = document.querySelector('#calendar-panel').getBoundingClientRect();
      const sidebar = document.querySelector('.right-sidebar').getBoundingClientRect();
      const month = document.querySelector('#month-calendar').getBoundingClientRect();
      const quick = document.querySelector('#quick-panel').getBoundingClientRect();
      return {
        panelTop: panel.top, sidebarTop: sidebar.top,
        monthBottom: month.bottom, sidebarBottom: sidebar.bottom,
        quickHeight: quick.height,
        title: document.querySelector('#calendar-title').textContent,
        eyebrow: document.querySelector('#calendar-eyebrow').textContent,
      };
    });
    check('the schedule and the editor start on the same top edge',
      Math.abs(scheduleLayout.panelTop - scheduleLayout.sidebarTop) <= 2,
      JSON.stringify(scheduleLayout));
    check('the schedule keeps the Horaire dashboard heading, not the legacy callback label',
      scheduleLayout.title === DASH.schedule.title && scheduleLayout.eyebrow === DASH.schedule.eyebrow,
      `${scheduleLayout.title} / ${scheduleLayout.eyebrow}`);
    check('the month calendar fits inside the height-capped sidebar',
      scheduleLayout.monthBottom <= scheduleLayout.sidebarBottom + 1,
      JSON.stringify(scheduleLayout));
    await staff.page.locator('#splitter').focus();
    await staff.page.keyboard.press('ArrowUp');
    const splitterUp = await staff.page.evaluate(() => ({
      quick: document.querySelector('#quick-panel').getBoundingClientRect().height,
      monthBottom: document.querySelector('#month-calendar').getBoundingClientRect().bottom,
      sidebarBottom: document.querySelector('.right-sidebar').getBoundingClientRect().bottom,
    }));
    check('the splitter keyboard shrinks the editor and the calendar stays inside',
      splitterUp.quick < scheduleLayout.quickHeight
        && splitterUp.monthBottom <= splitterUp.sidebarBottom + 1,
      JSON.stringify(splitterUp));
    await staff.page.keyboard.press('End');
    const splitterEnd = await staff.page.evaluate(() => document.querySelector('#quick-panel').getBoundingClientRect().height);
    check('the splitter End key restores the editor within the sidebar', splitterEnd >= splitterUp.quick);
    // The phone channel opens its creation modal, and Assisted mode includes Non à tout + Nouveau suivi.
    await staff.page.click('#phone-open');
    await staff.page.waitForSelector('#consultation-dialog[open]');
    check('the phone action opens its modal and focuses the first name',
      (await staff.page.evaluate(() => document.activeElement?.id)) === 'create-first-name');
    await staff.page.fill('#create-first-name', 'Patient');
    await staff.page.fill('#create-last-name', 'Téléphone Fictif');
    await staff.page.fill('#create-phone', '5145550177');
    await staff.page.selectOption('#create-urgency', 'urgent');
    await staff.page.fill('#create-reason', 'Motif téléphone fictif');
    await staff.page.click('#create-submit');
    await staff.page.waitForSelector('#create-link-box:not(.hidden)', { timeout: 15000 });
    check('a saved phone consultation issues a shareable patient link and urgency pill',
      /\/consultation\/invitation#/.test(await staff.page.textContent('#create-link-value'))
        && (await staff.page.locator('.urgency-pill[data-urgency="urgent"]').count()) >= 1);
    await staff.page.click('#create-close');

    await staff.page.click('#assisted-open');
    await staff.page.waitForSelector('#assisted-dialog[open]');
    await staff.page.fill('#assisted-first-name', 'Alex');
    await staff.page.fill('#assisted-last-name', 'ModeAssiste');
    await staff.page.fill('#assisted-phone', '5145550166');
    await staff.page.selectOption('#assisted-sex', 'male');
    await staff.page.fill('#assisted-dob', '1988-06-20');
    await staff.page.fill('#assisted-reason', 'Collecte assistée fictive');
    await staff.page.selectOption('#assisted-urgency', 'semi-urgent');
    await staff.page.click('#assisted-none-all');
    check('Non à tout marks all six collecte items as No',
      (await staff.page.locator('#assisted-triage-grid button[data-val="no"][aria-pressed="true"]').count()) === 6);
    await staff.page.check('#assisted-consent');
    await staff.page.click('#assisted-submit');
    await staff.page.waitForSelector('#dossier-view:not(.hidden)', { timeout: 15000 });
    check('an assisted consultation opens with 6-step progress and semi-urgent tag',
      (await staff.page.locator('#workflow-progress-list li').count()) === 6
        && (await staff.page.inputValue('#case-urgency')) === 'semi-urgent');
    await staff.page.click('#dossier-back');
    await staff.page.waitForSelector('#schedule-view:not(.hidden)');

    // Nouveau suivi standalone creation in the right sidebar.
    await staff.page.fill('#quick-first-name', 'Marie');
    await staff.page.fill('#quick-last-name', 'SuiviFictif');
    await staff.page.fill('#quick-phone', '5145550155');
    await staff.page.fill('#quick-rx', 'RX-404');
    await staff.page.selectOption('#quick-urgency', 'urgent');
    await staff.page.fill('#quick-count', '2');
    await staff.page.click('#quick-save');
    await staff.page.waitForFunction(() => /planifié/i.test(document.querySelector('#quick-message')?.textContent ?? ''));
    check('Nouveau suivi creates a dated follow-up on the schedule',
      /SuiviFictif|RX-404/.test(await staff.page.textContent('#followup-list')));
    const contrastOf = (selector) => staff.page.evaluate((selector) => {
      const parse = (value) => value.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = (rgb) => {
        const [r, g, b] = rgb.map((channel) => {
          const c = channel / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const element = document.querySelector(selector);
      let node = element;
      let background = 'rgba(0, 0, 0, 0)';
      while (node && (background === 'rgba(0, 0, 0, 0)' || background === 'transparent')) {
        background = getComputedStyle(node).backgroundColor;
        node = node.parentElement;
      }
      const fg = lum(parse(getComputedStyle(element).color));
      const bg = lum(parse(background));
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    }, selector);
    const headingContrast = await contrastOf('#calendar-title');
    check('the schedule heading keeps readable contrast', headingContrast >= 4.5, headingContrast.toFixed(2));
    await noOverflow(staff.page, 'staff schedule 1440');
    await staff.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-schedule-1440.png'), fullPage: false });

    // Mobile: the dossier replaces the schedule, with a visible Back that restores it.
    const mobile = await newPage({ width: 390, height: 844 });
    await mobile.page.goto(`${local}/equipe`);
    await mobile.page.waitForSelector('#login-panel:not(.hidden)');
    await mobile.page.fill('#username', 'owner');
    await mobile.page.fill('#password', STAFF_PASSWORD);
    await mobile.page.click('#login-submit');
    await mobile.page.waitForSelector('#workspace:not(.hidden)');
    await mobile.page.waitForSelector('#schedule-view:not(.hidden)');
    await mobile.page.click('#waiting-open');
    await mobile.page.waitForSelector('#waiting-dialog[open]');
    await mobile.page.waitForSelector('#queue-list li button');
    await mobile.page.locator('#queue-list li').first().locator('button').last().click();
    await mobile.page.waitForSelector('#dossier-view:not(.hidden)');
    check('the mobile dossier hides the schedule', await mobile.page.locator('#schedule-view').isHidden());
    check('the mobile dossier has a visible Back control',
      await mobile.page.locator('#dossier-back').isVisible());
    await noOverflow(mobile.page, 'mobile active case 390');
    await mobile.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-case-390.png'), fullPage: false });
    await mobile.page.click('#dossier-back');
    await mobile.page.waitForSelector('#schedule-view:not(.hidden)');
    check('Back returns to the schedule on mobile', await mobile.page.locator('#dossier-view').isHidden());
    check('the stacked schedule hides the desktop splitter', await mobile.page.locator('#splitter').isHidden());
    await noOverflow(mobile.page, 'mobile schedule 390');
    await mobile.context.close();

    // Dark mode is a real theme, not a filter: the schedule is rendered and still readable.
    await staff.page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await staff.page.waitForTimeout(50);
    await staff.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-schedule-dark-1440.png'), fullPage: false });
    check('dark mode exposes a dark canvas variable',
      (await staff.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim().toLowerCase())) === '#0b141b');
    const darkContrast = await contrastOf('#calendar-title');
    check('the schedule heading keeps contrast in dark mode', darkContrast >= 4.5, darkContrast.toFixed(2));
    check('the staff workspace made no external request', staff.external.length === 0, staff.external.join(','));
    await staff.context.close();

    // A login without an operator-set role sees a truthful unavailable action, not a failing button.
    const noRole = await newPage({ width: 1280, height: 900 });
    await noRole.page.goto(`${local}/equipe`);
    await noRole.page.waitForSelector('#login-panel:not(.hidden)');
    await noRole.page.fill('#username', 'alpha');
    await noRole.page.fill('#password', STAFF_PASSWORD);
    await noRole.page.click('#login-submit');
    await noRole.page.waitForSelector('#workspace:not(.hidden)');
    const noRoleCase = await staffApi(noRole.page, '/api/staff/cases', {
      method: 'POST', body: { locale: 'fr', kind: 'new-rx', channel: 'counter' },
    });
    const noRoleInvitation = await staffApi(noRole.page, `/api/staff/consultations/${noRoleCase.consultation.id}/invitations`, {
      method: 'POST', body: {},
    });
    const noRolePhone = await newPage({ width: 390, height: 844 });
    await noRolePhone.page.goto(noRoleInvitation.url);
    await noRolePhone.page.waitForSelector('#form-panel:not(.hidden)', { timeout: 15000 });
    await noRolePhone.page.fill('#q-reason', 'Renouvellement fictif sans rôle.');
    await noRolePhone.page.fill('#q-medication', 'Médicament fictif 5 mg');
    await noRolePhone.page.selectOption('#q-newPatient', 'no');
    await noRolePhone.page.click('#next');
    await noRolePhone.page.waitForFunction(() => /2\./.test(document.querySelector('#progress')?.textContent ?? ''));
    for (const [id, value] of [
      ['q-pregnancy', 'not-applicable'], ['q-breastfeeding', 'no'], ['q-smoking', 'none'],
      ['q-allergies', 'no'], ['q-brandOnly', 'no'], ['q-insuranceChange', 'no'],
      ['q-otherPharmacy', 'no'], ['q-medsChanged', 'no'], ['q-symptoms', 'no'],
      ['q-otc', 'no'], ['q-adherence', 'regular'],
    ]) await noRolePhone.page.selectOption(`#${id}`, value);
    await noRolePhone.page.click('#next');
    await noRolePhone.page.waitForSelector('#stage-review:not(.hidden)');
    await noRolePhone.page.click('#submit');
    await noRolePhone.page.waitForSelector('#done-panel:not(.hidden)', { timeout: 15000 });
    await noRolePhone.context.close();
    await noRole.page.click('#waiting-open');
    await noRole.page.waitForSelector('#waiting-dialog[open]');
    await noRole.page.waitForFunction(() => document.querySelectorAll('#queue-list li').length >= 1, null, { timeout: 15000 });
    await noRole.page.locator('#queue-list li').first().locator('button').last().click();
    await noRole.page.waitForSelector('#dossier-view:not(.hidden)');
    check('a login without a clinical role cannot press attestation',
      await noRole.page.locator('#review-attest').isDisabled());
    check('the unavailable role is explained, not hidden',
      /Rôle non vérifié/.test(await noRole.page.textContent('#review-role-note')));
    await noRole.context.close();
  }

  // ---- 13b. phone revision conflict: explicit recovery keeps the patient's unsent input ----
  {
    const staff = await newPage({ width: 1440, height: 950 });
    await staff.page.goto(`${local}/equipe`);
    await staff.page.waitForSelector('#login-panel:not(.hidden)');
    await staff.page.fill('#username', 'owner');
    await staff.page.fill('#password', STAFF_PASSWORD);
    await staff.page.click('#login-submit');
    await staff.page.waitForSelector('#workspace:not(.hidden)');
    let latestCaseId = '';
    const freshInvitation = async () => {
      const created = await staffApi(staff.page, '/api/staff/cases', {
        method: 'POST', body: { locale: 'fr', kind: 'new-rx', channel: 'counter' },
      });
      latestCaseId = created.consultation.id;
      const invitation = await staffApi(staff.page, `/api/staff/consultations/${latestCaseId}/invitations`, {
        method: 'POST', body: {},
      });
      return invitation.url;
    };
    // The amendment goes through the same server operation the technician editor calls, on a draft
    // that the dashboard deliberately does not list before the patient submits.
    const assist = async (medication) => {
      const view = await staffApi(staff.page, `/api/staff/consultations/${latestCaseId}`);
      const result = await staffApi(staff.page, `/api/staff/consultations/${latestCaseId}/assist`, {
        method: 'POST',
        body: {
          revision: view.consultation.revision,
          operationId: crypto.randomUUID().replaceAll('-', '').slice(0, 40),
          publicAnswers: { ...view.consultation.publicAnswers, medication },
          privateAnswers: { ...view.consultation.privateAnswers },
        },
      });
      check('the technician amendment is stored on the draft', result.ok === true, JSON.stringify(result));
    };
    const reopenLatestCase = async () => {
      if (await staff.page.locator('#dossier-view').isVisible()) await staff.page.click('#dossier-back');
      await staff.page.waitForSelector('#schedule-view:not(.hidden)');
      if (!(await staff.page.locator('#waiting-dialog[open]').count())) {
        await staff.page.click('#waiting-open');
        await staff.page.waitForSelector('#waiting-dialog[open]');
      }
      const row = `#queue-list li[data-case-id="${latestCaseId}"]`;
      await staff.page.waitForSelector(`${row} button`, { timeout: 15000 });
      await staff.page.locator(row).locator('button').last().click();
      await staff.page.waitForSelector('#dossier-view:not(.hidden)');
      if ((await staff.page.getAttribute('#assist-toggle', 'aria-expanded')) !== 'true') {
        await staff.page.click('#assist-toggle');
      }
      await staff.page.waitForSelector('#assist-panel:not(.hidden)');
    };
    const stageTwo = async (page, suffix) => {
      await page.fill('#q-reason', `Renouvellement fictif ${suffix}`);
      await page.fill('#q-medication', 'Médicament fictif 10 mg');
      await page.selectOption('#q-newPatient', 'no');
      await page.click('#next');
      await page.waitForFunction(() => /2\./.test(document.querySelector('#progress')?.textContent ?? ''));
      for (const [id, value] of [
        ['q-pregnancy', 'not-applicable'], ['q-breastfeeding', 'no'], ['q-smoking', 'none'],
        ['q-allergies', 'yes'], ['q-brandOnly', 'no'], ['q-insuranceChange', 'no'],
        ['q-otherPharmacy', 'no'], ['q-medsChanged', 'no'], ['q-symptoms', 'no'],
        ['q-otc', 'no'], ['q-adherence', 'regular'],
      ]) await page.selectOption(`#${id}`, value);
      await page.fill('#q-allergyDetails', `Allergie fictive ${suffix}`);
    };

    // A. The phone keeps unsent values through a save conflict and reapplies them explicitly.
    const invitationA = await freshInvitation();
    const phoneA = await newPage({ width: 390, height: 844 });
    await phoneA.page.goto(invitationA);
    await phoneA.page.waitForSelector('#form-panel:not(.hidden)', { timeout: 15000 });
    await stageTwo(phoneA.page, 'conflit A');
    await assist('Médicament fictif corrigé au comptoir A');
    await phoneA.page.click('#save');
    await phoneA.page.waitForSelector('#conflict-panel:not(.hidden)', { timeout: 15000 });
    check('a stale phone save opens the explicit conflict panel',
      (await phoneA.page.textContent('#conflict-title')) === CATALOG.fr.conflict.title);
    check('the conflict panel takes focus so a screen reader announces it',
      await phoneA.page.evaluate(() => document.activeElement?.id) === 'conflict-title');
    check('unsent clinical input is preserved during the conflict',
      await phoneA.page.inputValue('#q-allergyDetails') === 'Allergie fictive conflit A');
    await noOverflow(phoneA.page, 'phone conflict 390');
    await shot(phoneA.page, 'consultation-conflict-390');
    check('the staff correction is never injected into the unsent local answers',
      await phoneA.page.inputValue('#q-allergyDetails') === 'Allergie fictive conflit A'
        && !(await phoneA.page.textContent('#stage-fields')).includes('corrigé au comptoir A'));
    await phoneA.page.click('#conflict-reapply');
    await phoneA.page.waitForFunction(
      (expected) => document.querySelector('#message')?.textContent === expected,
      CATALOG.fr.conflict.reapplied, { timeout: 15000 });
    check('reapplying keeps the patient wording instead of the staff correction',
      await phoneA.page.inputValue('#q-allergyDetails') === 'Allergie fictive conflit A'
        && await phoneA.page.locator('#conflict-panel').isHidden()
        && !(await phoneA.page.textContent('#stage-fields')).includes('corrigé au comptoir A'));
    await phoneA.page.click('#next');
    await phoneA.page.waitForSelector('#stage-review:not(.hidden)');
    const reviewA = await phoneA.page.textContent('#review-list');
    check('the reviewed answers are the patient ones after reapplying',
      reviewA.includes('Médicament fictif 10 mg') && !reviewA.includes('corrigé au comptoir A'));
    await phoneA.page.click('#submit');
    await phoneA.page.waitForSelector('#done-panel:not(.hidden)', { timeout: 15000 });
    check('the recovered phone form submits once', await phoneA.page.locator('#form-panel').isHidden());
    await phoneA.context.close();

    await reopenLatestCase();
    await staff.page.waitForFunction(() => (document.querySelector('#consult-layer')?.textContent ?? '').includes('Médicament fictif 10 mg'), null, { timeout: 15000 });
    check('the technician editor follows the patient\u2019s later answers instead of a superseded mirror',
      await staff.page.inputValue('#a-medication') === 'Médicament fictif 10 mg');
    check('after a pre-submit correction the original panel is an empty pre-assistance baseline',
      (await staff.page.textContent('#assist-original-title')) === CATALOG.fr.assist.originalEmpty,
      await staff.page.textContent('#assist-original-title'));
    check('no staff-authored text is ever shown as patient evidence',
      !(await staff.page.textContent('#assist-original')).includes('corrigé au comptoir A'));
    check('the empty pre-assistance baseline shows no private value',
      (await staff.page.textContent('#assist-original-list')).trim() === '',
      await staff.page.textContent('#assist-original-list'));
    check('the case states the submitted patient version is kept separately',
      (await staff.page.textContent('#assist-warn')).includes(CATALOG.fr.assist.submitSnapshot));
    await noOverflow(staff.page, 'staff conflict case 1440');
    await staff.page.locator('#assist-warn').scrollIntoViewIfNeeded();
    await staff.page.screenshot({ path: path.join(SHOT_DIR, 'consultation-origin-baseline-1440.png'), fullPage: false });

    // B. The other explicit choice: load the pharmacy version, then continue from it.
    const invitationB = await freshInvitation();
    const phoneB = await newPage({ width: 390, height: 844 });
    await phoneB.page.goto(invitationB);
    await phoneB.page.waitForSelector('#form-panel:not(.hidden)', { timeout: 15000 });
    await phoneB.page.fill('#q-reason', 'Renouvellement fictif conflit B');
    await phoneB.page.fill('#q-medication', 'Médicament fictif 20 mg');
    await phoneB.page.selectOption('#q-newPatient', 'no');
    await assist('Médicament fictif corrigé au comptoir B');
    await phoneB.page.click('#save');
    await phoneB.page.waitForSelector('#conflict-panel:not(.hidden)', { timeout: 15000 });
    check('the conflict is announced with the refusing save reason',
      (await phoneB.page.textContent('#conflict-note')).includes(CATALOG.fr.conflict.saveConflict));
    check('the local stage-one answers survive until the patient chooses',
      await phoneB.page.inputValue('#q-reason') === 'Renouvellement fictif conflit B'
        && await phoneB.page.inputValue('#q-medication') === 'Médicament fictif 20 mg');
    await phoneB.page.click('#conflict-reload');
    await phoneB.page.waitForFunction(
      (expected) => document.querySelector('#message')?.textContent === expected,
      CATALOG.fr.conflict.reloaded, { timeout: 15000 });
    check('loading the pharmacy version shows the staff correction only after the explicit action',
      await phoneB.page.inputValue('#q-medication') === 'Médicament fictif corrigé au comptoir B');
    check('the reloaded form no longer holds the unsent local reason',
      await phoneB.page.inputValue('#q-reason') === '');
    await phoneB.page.fill('#q-reason', 'Renouvellement fictif conflit B relu');
    await phoneB.page.selectOption('#q-newPatient', 'no');
    await phoneB.page.click('#next');
    await phoneB.page.waitForFunction(() => /2\./.test(document.querySelector('#progress')?.textContent ?? ''));
    for (const [id, value] of [
      ['q-pregnancy', 'not-applicable'], ['q-breastfeeding', 'no'], ['q-smoking', 'none'],
      ['q-allergies', 'no'], ['q-brandOnly', 'no'], ['q-insuranceChange', 'no'],
      ['q-otherPharmacy', 'no'], ['q-medsChanged', 'no'], ['q-symptoms', 'no'],
      ['q-otc', 'no'], ['q-adherence', 'regular'],
    ]) await phoneB.page.selectOption(`#${id}`, value);
    await phoneB.page.click('#next');
    await phoneB.page.waitForSelector('#stage-review:not(.hidden)');
    check('the reloaded review keeps the pharmacy correction visible for review',
      (await phoneB.page.textContent('#review-list')).includes('Médicament fictif corrigé au comptoir B'));
    await phoneB.page.click('#submit');
    await phoneB.page.waitForSelector('#done-panel:not(.hidden)', { timeout: 15000 });
    await phoneB.context.close();

    await reopenLatestCase();
    await staff.page.waitForFunction(() => (document.querySelector('#consult-layer')?.textContent ?? '').includes('corrigé au comptoir B'), null, { timeout: 15000 });
    check('the reloaded submission keeps the staff correction as the effective answer',
      (await staff.page.textContent('#consult-layer')).includes('corrigé au comptoir B'));
    check('a pharmacy-version reload still leaves no patient-original claim for staff text',
      !(await staff.page.textContent('#assist-original')).includes('corrigé au comptoir B'));
    await noOverflow(staff.page, 'staff conflict reload 1440');
    await staff.context.close();
  }

  // ---- 14. notification permission states: granted needs no second enable step ----
  {
    const grantedContext = await browser.newContext({ viewport: { width: 1024, height: 800 }, permissions: ['notifications'] });
    const granted = await grantedContext.newPage();
    await granted.goto(`${local}/`);
    await granted.waitForSelector('#start-panel:not(.hidden)');
    await granted.waitForFunction(() => document.querySelector('#notify-enable')?.classList.contains('hidden') ?? false, null, { timeout: 5000 }).catch(() => {});
    check('a granted permission does not ask for a second enable step', await granted.locator('#notify-enable').isHidden());
    check('a granted permission is reported as active', /activ|autoris|enabled|allowed/i.test(await granted.textContent('#notify-state')));
    await grantedContext.close();

    const deniedContext = await browser.newContext({ viewport: { width: 1024, height: 800 } });
    await deniedContext.addInitScript(() => {
      const Denied = function NotificationStub() {};
      Object.defineProperty(Denied, 'permission', { value: 'denied' });
      Denied.requestPermission = async () => 'denied';
      Object.defineProperty(window, 'Notification', { configurable: true, value: Denied });
    });
    const denied = await deniedContext.newPage();
    await denied.goto(`${local}/`);
    await denied.waitForSelector('#start-panel:not(.hidden)');
    check('a denied permission is stated and not nagged with an enable button',
      await denied.locator('#notify-enable').isHidden() && /refus|denied/i.test(await denied.textContent('#notify-state')));
    await deniedContext.close();

    const unsupportedContext = await browser.newContext({ viewport: { width: 1024, height: 800 } });
    await unsupportedContext.addInitScript(() => {
      Object.defineProperty(window, 'Notification', { configurable: true, value: undefined });
    });
    const unsupported = await unsupportedContext.newPage();
    await unsupported.goto(`${local}/`);
    await unsupported.waitForSelector('#start-panel:not(.hidden)');
    check('an unsupported browser states the limit instead of pretending',
      /ne prend pas en charge|unsupported|not support/i.test(await unsupported.textContent('#notify-state')));
    await unsupportedContext.close();
  }

  check('the patient page made no external request', desktop.external.length === 0, desktop.external.join(','));
  check('the guest page made no external request', guest.external.length === 0, guest.external.join(','));
  check('no patient page errors', desktop.errors.length === 0, desktop.errors.join(' | '));

} finally {
  await browser.close();
  server.close();
  emergencyServer.close();
  collecteStore.close();
  consultationStore.close();
  emergencyStore.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} checks passed, ${failed.length} failed`);
if (failed.length) process.exitCode = 1;
