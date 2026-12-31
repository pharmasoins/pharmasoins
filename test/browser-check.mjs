import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { auditRenderedContrast, focusRingContrast } from './theme-contrast.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const ROOT = path.resolve(import.meta.dirname, '../site');
const SHARED = {
  '/relay/v1/envelope.js': '../clinical/shared/envelope.mjs',
  '/relay/v1/ics.js': '../clinical/shared/ics.mjs',
  '/relay/v1/relay-browser.js': '../clinical/shared/relay-browser.mjs',
  '/relay/v1/ramq.js': '../clinical/shared/ramq.mjs',
  '/relay/v1/input-format.js': '../clinical/shared/input-format.mjs',
  '/relay/v1/privacy-pipeline.js': '../clinical/shared/privacy-pipeline.mjs',
  '/relay/v1/clinical-metrics.js': '../clinical/shared/clinical-metrics.mjs',
  '/relay/v1/ai-endpoint.js': '../clinical/shared/ai-endpoint.mjs',
  '/relay/v1/pii-guard.js': '../clinical/shared/pii-guard.mjs',
  '/relay/v1/byok-client.js': '../clinical/shared/byok-client.mjs',
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
};
let statusMode = 'ok';
const status = (overrides = {}) => ({ officialDocuments: 42, sourceSegments: 221, candidateCount: 42, proposals: 5, sharedClinicalReady: false, updatedAt: '2026-11-07T12:00:00.000Z', sourceVersion: 12, pipeline: { status: 'failed', lastCompletedAt: '2026-11-07T11:00:00.000Z', criticalStages: 2, degradedStages: 1, totalStages: 6 }, reviewedCoverage: { status: 'reported', total: 31, unknown: 31, reviewed: 0 }, independentSourceNeeds: 1, ...overrides });
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/status') {
      if (statusMode === 'unavailable') { res.writeHead(503); return res.end('unavailable'); }
      if (statusMode === 'bad') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"officialDocuments":"many"}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(status()));
    }
    if (url.pathname === '/relay/v1/client-config') {
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, pharmacyIntake: true, synthetic: false }));
    }
    if (SHARED[url.pathname]) {
      const data = await fs.readFile(path.resolve(ROOT, SHARED[url.pathname]));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(data);
    }
    if (url.pathname === '/refused.js') return req.socket.destroy();
    let name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!path.extname(name)) name = `${name}.html`;
    if (!name || name.includes('..') || name.includes('\\')) { res.writeHead(404); return res.end(); }
    const resolved = path.resolve(ROOT, name);
    if (!resolved.startsWith(ROOT + path.sep)) { res.writeHead(404); return res.end(); }
    const data = await fs.readFile(resolved);
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream', 'content-security-policy': name === 'patient-demo.html' ? "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'none'; font-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'" : '' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath(), args: ['--no-sandbox'] });
const results = [];
const check = (name, condition, detail = '') => { results.push({ name, ok: Boolean(condition), detail }); if (!condition) console.log(`FAIL ${name} ${detail}`); };
async function pageAt(width, height, route, { javaScriptEnabled = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, javaScriptEnabled, permissions: [] });
  const page = await context.newPage();
  const errors = [];
  const expected = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const url = message.location()?.url;
    if (/Failed to load resource.*(?:401|400|404)/.test(message.text())) return;
    errors.push(`${message.text()} [${url || ''}]`);
  });
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(`${base}${route}`, { waitUntil: 'networkidle' });
  return { context, page, errors, requests, expected };
}

for (const width of [320, 390, 768, 1024, 1440]) {
  for (const route of ['/', '/patient.html', '/professionnel.html', '/documents.html', '/patient-demo.html']) {
    const { context, page, errors, requests } = await pageAt(width, 900, route);
    const metrics = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - innerWidth, h1: document.querySelectorAll('h1').length, skip: Boolean(document.querySelector('a.skip')), storage: localStorage.length + sessionStorage.length }));
    check(`${route} ${width}px no horizontal overflow`, metrics.overflow <= 1, String(metrics.overflow));
    check(`${route} ${width}px one h1`, metrics.h1 === 1, String(metrics.h1));
    check(`${route} ${width}px skip link`, metrics.skip);
    check(`${route} ${width}px no runtime errors`, errors.length === 0, errors.join(' | '));
    check(`${route} ${width}px same-origin only`, requests.every((value) => value.startsWith(base) || value.startsWith('data:')), requests.filter((value) => !value.startsWith(base)).join(','));
    if (route === '/') {
      const entrances = await page.evaluate(() => {
        const toPlain = (rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        const nav = document.querySelector('nav.entrances');
        const patient = document.querySelector('#patient');
        const pro = document.querySelector('#professionnel');
        const read = (element) => (element ? toPlain(element.getBoundingClientRect()) : null);
        return {
          inNav: Boolean(nav && patient && pro && nav.contains(patient) && nav.contains(pro)),
          patient: read(patient),
          pro: read(pro),
        };
      });
      check(`home ${width}px patient and pharmacist cards live inside nav.entrances`,
        entrances.inNav && entrances.patient && entrances.pro
          && entrances.patient.width >= 44 && entrances.patient.height >= 44
          && entrances.pro.width >= 44 && entrances.pro.height >= 44,
        JSON.stringify(entrances));
      check(`home ${width}px entrance cards ${width >= 768 ? 'share one horizontal lane' : 'stack vertically'}`,
        width >= 768
          ? Math.abs(entrances.patient.y - entrances.pro.y) <= 2
          : entrances.pro.y >= entrances.patient.y + entrances.patient.height,
        JSON.stringify({ patient: entrances.patient, pro: entrances.pro }));
      check(`home ${width}px landing sections are visible`,
        await page.locator('#comment-ca-marche').isVisible()
          && await page.locator('#pl67').isVisible()
          && await page.locator('#a-propos').isVisible());
      check(`home ${width}px plain language`, !/\b(?:MCP|graphe)\b/i.test(await page.locator('body').innerText()));
    }
    if (route === '/agent.html') {
      check(`${route} ${width}px technical heading`, await page.getByRole('heading', { name: 'Pour les équipes techniques' }).isVisible());
    }
    if (route === '/documents.html') {
      check(`${route} ${width}px source heading`, await page.getByRole('heading', { name: 'Des sources citées et datées avant de partager' }).isVisible());
    }
    if (route === '/agent.html') {
      check(`agent ${width}px technical region has its visible name`,
        await page.getByRole('region', { name: 'Pour les équipes techniques', exact: true }).isVisible());
      check(`agent ${width}px accessible names and search description use plain language`,
        await page.getByRole('region', { name: /MCP/ }).count() === 0
        && (await page.locator('meta[name="description"]').getAttribute('content')).includes('intelligence artificielle'));
    }
    if (route === '/professionnel.html') {
      await page.locator('#apercu-tableau').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const imgs = Array.from(document.querySelectorAll('#apercu-tableau img'));
        return imgs.length === 3 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      });
      const proChecks = await page.evaluate(() => ({
        shots: Array.from(document.querySelectorAll('#apercu-tableau img')).every((img) => img.complete && img.naturalWidth > 0),
        benefits: Boolean(document.querySelector('#avantages-pharmacie')),
        body: document.body.textContent ?? '',
      }));
      check(`professionnel ${width}px showcase screenshots loaded`, proChecks.shots);
      check(`professionnel ${width}px benefits section visible`, proChecks.benefits && await page.locator('#avantages-pharmacie').isVisible());
      check(`professionnel ${width}px GitHub community section visible`, await page.locator('#communaute-github').isVisible());
      check(`professionnel ${width}px hides technical documentary section`, !proChecks.body.includes('Pour les équipes techniques') && !proChecks.body.includes('État documentaire de la base'));
      if (width === 390 || width === 1440) {
        await page.locator('#site-lang-toggle').click();
        await page.waitForFunction(() => document.getElementById('title')?.textContent === 'Pharmacy space');
        check(`professionnel ${width}px switches heading, dashboard preview & GitHub invitation to English`,
          (await page.locator('#title').textContent()) === 'Pharmacy space'
            && (await page.locator('#apercu-heading').textContent()) === 'Inside the pharmacy dashboard'
            && (await page.locator('#communaute-heading').textContent()) === 'Share your feedback or contribute directly on GitHub');
        await page.locator('#site-lang-toggle').click();
        await page.waitForFunction(() => document.getElementById('title')?.textContent === 'Espace pharmacie');
        check(`professionnel ${width}px switches back to French`,
          (await page.locator('#title').textContent()) === 'Espace pharmacie');
      }
    }
    if (route === '/patient-demo.html') check(`demo ${width}px no storage`, metrics.storage === 0);
    await context.close();
  }
}

// /professionnel.html screenshot lightbox: opens on the first shot, advances, and Escape closes.
{
  const { context, page, errors } = await pageAt(1440, 900, '/professionnel.html');
  await page.locator('#apercu-tableau').scrollIntoViewIfNeeded();
  const dialog = page.locator('#pro-shot-lightbox');
  await page.locator('.pro-shot-trigger').first().click();
  await page.waitForFunction(() => document.getElementById('pro-shot-lightbox')?.open === true);
  check('professionnel lightbox opens on the first screenshot with a 1 / 3 counter',
    await dialog.evaluate((node) => node.open) === true
      && (await page.locator('#pro-lightbox-counter').innerText()).trim() === '1 / 3'
      && await page.locator('#pro-lightbox-img').getAttribute('src') === '/img/dashboard-queue.png');
  await page.locator('#pro-lightbox-next').click();
  check('professionnel lightbox next advances the counter to 2 / 3',
    (await page.locator('#pro-lightbox-counter').innerText()).trim() === '2 / 3'
      && await page.locator('#pro-lightbox-img').getAttribute('src') === '/img/dashboard-dossier.png');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('pro-shot-lightbox')?.open === false);
  check('professionnel lightbox Escape closes cleanly',
    await dialog.evaluate((node) => node.open) === false && errors.length === 0,
    errors.join(' | '));
  await context.close();
}

for (const width of [320, 390, 768, 1024, 1440]) {
  const { context, page } = await pageAt(width, 900, '/patient.html');
  const bodyText = await page.locator('body').textContent();
  check(`patient ${width}px primary action opens the redesigned intake`,
    await page.locator('main a.button').first().getAttribute('href') === '/formulaire?lang=fr'
      && !/joindre votre pharmacie|Comment joindre|annuaire/i.test(bodyText ?? '')
      && !/Pharmacies disponibles|Pharmacie Pharmasoins|514-555-0142/.test(bodyText ?? ''));
  const cta = await page.locator('.cta-row').boundingBox();
  const steps = await page.locator('.flow-steps').boundingBox();
  const safetyBox = await page.locator('.safety').boundingBox();
  check(`patient ${width}px safety line sits below the buttons and before the steps`,
    cta && safetyBox && steps && safetyBox.y > cta.y && safetyBox.y < steps.y
      && safetyBox.x >= 0 && safetyBox.x + safetyBox.width <= width,
    JSON.stringify({ cta, safetyBox, steps }));
  await page.evaluate(() => localStorage.setItem('aipharmagent.intake.lang', 'it'));
  await page.getByRole('link', { name: 'Remplir le formulaire' }).click();
  const language = page.locator('#lang');
  await language.locator('option[value="it"]').waitFor({ state: 'attached' });
  check(`intake ${width}px French entry overrides saved Italian`, await language.inputValue() === 'fr');
  check(`intake ${width}px native language names`, (await language.locator('option').allTextContents()).join('|')
    === 'Français|English|Tiếng Việt|简体中文|繁體中文|Español|Ελληνικά|Italiano');
  let languageReached = false;
  for (let press = 0; press < 30; press += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.id) === 'lang') { languageReached = true; break; }
  }
  check(`intake ${width}px keyboard Tab reaches language`, languageReached);
  await page.evaluate(() => history.replaceState(null, '', location.pathname + '?lang=fr&source=essai#main'));
  await language.selectOption('el');
  const greekTheme = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
    label: document.getElementById('theme-toggle')?.getAttribute('aria-label'),
  }));
  check(`intake ${width}px manual switch`, await page.locator('html').getAttribute('lang') === 'el'
    && greekTheme.theme === 'light' && greekTheme.pressed === 'false'
    && greekTheme.label === 'Θέμα : Σκούρο', JSON.stringify(greekTheme));
  await page.reload();
  check(`intake ${width}px refresh keeps manual selection`, await language.inputValue() === 'el'
    && new URL(page.url()).searchParams.get('lang') === 'el'
    && new URL(page.url()).searchParams.get('source') === 'essai' && new URL(page.url()).hash === '#main');
  await page.goto(base + '/patient.html');
  await page.getByRole('link', { name: 'Remplir le formulaire' }).click();
  await language.locator('option[value="fr"]').waitFor({ state: 'attached' });
  check(`intake ${width}px fresh French entry resets language`, await language.inputValue() === 'fr');
  await context.close();
}

// Each audience page carries the same navigation and the landing page carries no inventory.
{
  const { context, page } = await pageAt(1440, 900, '/');
  const landing = await page.evaluate(() => ({
    nav: [...document.querySelectorAll('header nav a')].map((a) => a.getAttribute('href')),
    choices: [...document.querySelectorAll('nav.entrances a')].map((a) => a.getAttribute('href')),
    inventory: document.querySelectorAll('.inventory, #count-documents, #status-message').length,
  }));
  check('landing header nav reaches the public pages without /agent.html',
    ['/patient', '/professionnel', '/documents'].every((href) => landing.nav.includes(href))
      && !landing.nav.includes('/agent.html') && !landing.nav.includes('/agent'),
    landing.nav.join(','));
  check('landing has exactly two audience choices', landing.choices.join(',') === '/formulaire,/professionnel', landing.choices.join(','));
  check('landing shows no status inventory', landing.inventory === 0, String(landing.inventory));
  await context.close();
  for (const route of ['/patient.html', '/professionnel.html']) {
    const { context: pageContext, page: audiencePage } = await pageAt(1440, 900, route);
    const nav = await audiencePage.evaluate(() => [...document.querySelectorAll('header nav a')].map((a) => a.getAttribute('href')));
    check(`${route} header nav reaches the public pages without /agent.html`,
      ['/patient', '/professionnel', '/documents'].every((href) => nav.includes(href))
        && !nav.includes('/agent.html') && !nav.includes('/agent'),
      nav.join(','));
    if (route === '/patient.html') {
      check('patient primary action opens the redesigned intake', await audiencePage.locator('main a.button').first().getAttribute('href') === '/formulaire?lang=fr');
      check('patient secondary action is a discreet requests link', await audiencePage.locator('.cta-row .text-link').getAttribute('href') === '/demandes');
      check('patient page does not repeat dead language links', await audiencePage.locator('.lang-switch a').count() === 0);
      const text = await audiencePage.locator('body').textContent();
      check('patient page never says conseil', !/conseil/i.test(text), (text.match(/.{0,40}conseil.{0,40}/i) || [''])[0]);
    }
    await pageContext.close();
  }
}

// Keyboard skip link is first focus target, then the two choices in order.
{
  const { context, page } = await pageAt(390, 900, '/');
  await page.keyboard.press('Tab');
  const first = await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.trim() }));
  check('home keyboard first focus is skip link', first.tag === 'A' && first.text === 'Aller au contenu', JSON.stringify(first));
  await page.keyboard.press('Enter');
  check('home skip link moves focus to main', await page.evaluate(() => document.activeElement?.id === 'main'));
  const order = [];
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.getAttribute('href') || ''));
  }
  check('home tab order visits the two audience choices in order',
    order.join(',') === '/formulaire,/professionnel', order.join(','));
  check('keyboard focus on a choice is visible',
    await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle) !== 'none');
  await context.close();
}

// Clipboard denial reveals and focuses the selectable prompt (now on the agent page).
{
  const { context, page } = await pageAt(390, 900, '/agent.html');
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => ({ writeText: () => Promise.reject(new Error('denied')) }) });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#copy');
  await page.waitForFunction(() => !document.querySelector('#copied').hidden);
  const fallback = await page.evaluate(() => ({ text: document.querySelector('#copied').textContent, open: document.querySelector('#prompt').closest('details').open, focused: document.activeElement?.id }));
  check('clipboard denial is explained', fallback.text.includes('Copie indisponible'), fallback.text);
  check('clipboard denial opens and focuses prompt', fallback.open && fallback.focused === 'prompt', JSON.stringify(fallback));
  await context.close();
}

// Status failure and malformed responses for /status stay verified in test/site.test.mjs.

// A different socket reset (an unrelated asset) is still collected, unlike the mocked writer reset.
{
  const { context, page, errors } = await pageAt(390, 900, '/');
  await page.evaluate(() => new Promise((resolve) => { const script = document.createElement('script'); script.src = '/refused.js'; script.onerror = resolve; document.head.append(script); }));
  check('unrelated resource network failure is still reported', errors.some((value) => value.includes('/refused.js')), errors.join(' | '));
  await context.close();
}

// Synthetic patient demo reaches a local receipt without storage and resets on reload.
{
  const { context, page, requests } = await pageAt(390, 900, '/patient-demo.html');
  await page.getByRole('button', { name: 'Ajouter un récit d’exemple' }).click();
  await page.fill('#fictional-narrative', 'Scénario entièrement fictif, sans nom ni coordonnée réelle.');
  await page.getByRole('button', { name: 'Continuer', exact: true }).click();
  for (let i = 0; i < 20; i++) {
    if (await page.getByText('Relire et préparer les questions restantes').count()) break;
    await page.locator('.main-choices .choice').first().click();
    if (await page.locator('.followup .choice').count()) await page.locator('.followup .choice').first().click();
    await page.locator('[data-next]').click();
  }
  check('demo reaches review', await page.getByText('Relire et préparer les questions restantes').count() > 0);
  const boxes = page.locator('label.consent input');
  await boxes.nth(0).check(); await boxes.nth(1).check();
  check('demo confirm enabled after both consents', await page.locator('[data-confirm]').isEnabled());
  await page.getByRole('button', { name: /Modifier/ }).first().click();
  await page.getByRole('button', { name: 'Continuer sans récit' }).click();
  await page.getByRole('button', { name: 'Revenir à la relecture' }).click();
  check('demo edits reset confirmations', !(await page.locator('label.consent input').nth(0).isChecked()) && !(await page.locator('label.consent input').nth(1).isChecked()));
  await page.locator('label.consent input').nth(0).check(); await page.locator('label.consent input').nth(1).check();
  await page.locator('[data-confirm]').click();
  check('demo completes locally', await page.getByText('Simulation terminée').count() > 0);
  check('demo stores nothing', await page.evaluate(() => localStorage.length + sessionStorage.length === 0));
  check('demo makes no external requests', requests.every((value) => value.startsWith(base) || value.startsWith('data:')));
  await page.reload({ waitUntil: 'networkidle' });
  check('demo reload resets', await page.getByText('Étape 1 sur').count() > 0);
  await context.close();
}

// /professionnel.html and /staff.html trial framing, empty-state guidance, single registration link and return link at 5 widths.
for (const width of [320, 390, 768, 1024, 1440]) {
  {
    const { context, page, errors } = await pageAt(width, 900, '/professionnel.html');
    const pro = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      title: document.querySelector('#title')?.textContent?.trim() ?? '',
      body: document.querySelector('main')?.textContent ?? '',
      cta: document.querySelector('#open-workspace-link')?.getAttribute('href') ?? '',
      ctaBand: document.querySelector('#pro-cta-open-link')?.getAttribute('href') ?? '',
      demoHref: document.querySelector('#pro-demo-mode-link')?.getAttribute('href') ?? '',
      ramqLineHeights: [...document.querySelectorAll('#espace-ramq-note > span')].map((span) => span.getBoundingClientRect().height),
      ramqWidth: document.querySelector('#espace-ramq-note')?.getBoundingClientRect().width ?? 0,
      ramqText: document.querySelector('#espace-ramq-note')?.textContent ?? '',
      firstTimerHintCount: document.querySelectorAll('#pro-first-timer-hint').length,
      openWorkspaceHeight: document.querySelector('#open-workspace-link')?.getBoundingClientRect().height ?? 0,
      demoModeHeight: document.querySelector('#pro-demo-mode-link')?.getBoundingClientRect().height ?? 0,
      benefitPaddingLeft: (() => {
        const el = document.querySelector('.pro-benefit-card');
        return el ? parseFloat(getComputedStyle(el).paddingLeft) || 0 : 0;
      })(),
      communityPaddingLeft: (() => {
        const el = document.querySelector('.pro-community-section');
        return el ? parseFloat(getComputedStyle(el).paddingLeft) || 0 : 0;
      })(),
      equipeLinks: document.querySelectorAll('a[href*="/equipe"]').length,
      shotTriggers: document.querySelectorAll('.pro-shot-trigger').length,
      lightbox: Boolean(document.querySelector('#pro-shot-lightbox')),
    }));
    check(`professionnel ${width}px production entry and four-state separation`,
      pro.overflow <= 1
        && pro.title === 'Espace pharmacie'
        && pro.body.includes('Démarrez en 10 secondes')
        && pro.body.includes('Créer ou ouvrir mon dossier pharmacie')
        && !pro.body.includes('J’ai déjà un lien d’accès')
        && !pro.body.includes('L’inscription en ligne n’est pas disponible')
        && !/essai|fictif|démonstration|synthétique/i.test(pro.body)
        && pro.body.includes('ne transmet aucune demande à la Régie de l’assurance maladie du Québec (RAMQ)')
        && pro.cta === '/tableau' && pro.ctaBand === '/tableau'
        && pro.demoHref === '/tableau?demo=1'
        && pro.firstTimerHintCount === 0
        && pro.demoModeHeight > 0 && pro.demoModeHeight < pro.openWorkspaceHeight - 4
        && pro.benefitPaddingLeft >= 16 && pro.communityPaddingLeft >= 18
        && (width !== 1440 || (
          pro.ramqWidth > 800
          && pro.ramqLineHeights.length === 2
          && pro.ramqLineHeights.every((height) => height > 0 && height <= 30)
          && !pro.ramqText.includes('administratif.Pharmasoins')
          && /administratif\.\s+Pharmasoins/.test(pro.ramqText)
        ))
        && pro.equipeLinks === 0
        && pro.shotTriggers >= 3 && pro.lightbox
        && errors.length === 0,
      JSON.stringify({ pro: { overflow: pro.overflow, title: pro.title, cta: pro.cta, ctaBand: pro.ctaBand, shotTriggers: pro.shotTriggers, demoModeHeight: pro.demoModeHeight, openWorkspaceHeight: pro.openWorkspaceHeight, benefitPaddingLeft: pro.benefitPaddingLeft, communityPaddingLeft: pro.communityPaddingLeft, ramqWidth: pro.ramqWidth, ramqText: pro.ramqText.slice(0, 180) }, errors }));
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width, height: 900 }, permissions: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/relay/v1/directory**', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, pharmacies: [], hasMore: false }),
    }));
    await page.goto(`${base}/equipe.html`, { waitUntil: 'networkidle' });
    const staff = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      message: document.querySelector('#staff-message')?.textContent?.trim() ?? '',
      lead: document.querySelector('.lead')?.textContent?.trim() ?? '',
      regCount: document.querySelectorAll('a[href="/inscription"]').length,
      regText: document.querySelector('a[href="/inscription"]')?.textContent?.trim() ?? '',
      returnText: document.querySelector('main a[href="/professionnel.html"]')?.textContent?.trim() ?? '',
    }));
    const contrast = await auditRenderedContrast(page);
    check(`staff ${width}px empty guidance, technician note, single register link, return link and contrast`,
      staff.overflow <= 1
        && staff.message.includes('Aucune pharmacie ne propose de lien de connexion pour le moment')
        && staff.lead.includes('Le technicien peut ajouter une précision; le pharmacien confirme et indique la prochaine action.')
        && staff.regCount === 1
        && staff.regText === 'Inscrire ma pharmacie'
        && staff.returnText === 'Retour à l’espace pharmacie'
        && contrast.failures.length === 0 && errors.length === 0,
      JSON.stringify({ staff, contrast: contrast.failures.slice(0, 2), errors }));
    await context.close();
  }
}

// Above-fold pharmacy contact guidance, callable emergency links and privacy box across five widths.
for (const width of [320, 390, 768, 1024, 1440]) {
  {
    const { context, page } = await pageAt(width, 900, '/');
    const homePos = await page.evaluate(() => ({
      ledeY: document.querySelector('.home-lede')?.getBoundingClientRect().top ?? 9999,
      navY: document.querySelector('.entrances')?.getBoundingClientRect().top ?? -1,
      text: document.querySelector('.home-lede')?.textContent ?? '',
      patient: document.querySelector('#patient')?.textContent ?? '',
    }));
    check(`home ${width}px lede above entrance cards`,
      homePos.ledeY < homePos.navY && homePos.text.includes('gratuite et open source')
        && homePos.patient.includes('Préparer ma consultation'), JSON.stringify(homePos));
    await context.close();
  }
  {
    const { context, page } = await pageAt(width, 900, '/patient.html');
    const patientPos = await page.evaluate(() => {
      const cta = document.querySelector('.cta-row')?.getBoundingClientRect().top ?? -1;
      const steps = document.querySelector('.flow-steps')?.getBoundingClientRect().top ?? 9999;
      const safety = document.querySelector('.safety');
      const tel911 = safety?.querySelector('a[href="tel:911"]');
      const tel811 = safety?.querySelector('a[href="tel:811"]');
      return {
        safetyAfterCta: (safety?.getBoundingClientRect().top ?? -1) > cta,
        safetyBeforeSteps: (safety?.getBoundingClientRect().top ?? 9999) < steps,
        safetyPx: safety ? parseFloat(getComputedStyle(safety).fontSize) : 0,
        has911: Boolean(tel911 && tel911.getBoundingClientRect().height > 0),
        has811: Boolean(tel811 && tel811.getBoundingClientRect().height > 0),
        hasOption1: (safety?.textContent ?? '').includes('option 1'),
      };
    });
    check(`patient ${width}px callable 911/811 line below CTA and before steps`,
      patientPos.safetyAfterCta && patientPos.safetyBeforeSteps && patientPos.safetyPx >= 14 && patientPos.has911 && patientPos.has811 && patientPos.hasOption1,
      JSON.stringify(patientPos));
    await context.close();
  }
  {
    const { context, page } = await pageAt(width, 900, '/documents.html');
    const docsTop = await page.evaluate(() => {
      const h1 = document.querySelector('#title');
      return {
        h1: h1?.textContent?.trim() ?? '',
        cards: document.querySelectorAll('.doc-card').length,
        hasPrivacyAnchor: Boolean(document.querySelector('#confidentialite')),
      };
    });
    check(`documents ${width}px H1 and three cards`,
      docsTop.h1 === 'Préparer sa consultation. Comprendre ses références.' && docsTop.cards === 3 && docsTop.hasPrivacyAnchor,
      JSON.stringify(docsTop));
    await context.close();
  }
}

// Fictional regressions for #49: paginated staff directory states and closed-registration link destination at 390px.
{
  // 1. Page 1 without staffOrigin (hasMore: true) -> Page 2 with staffOrigin (hasMore: false).
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, permissions: [] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/relay/v1/directory**', (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? '0');
    if (offset === 0) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          pharmacies: [{ id: 'fictive-no-staff', name: 'Pharmacie Sans Lien', city: 'Montréal', staffOrigin: null }],
          hasMore: true,
        }),
      });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        pharmacies: [{ id: 'fictive-with-staff', name: 'Pharmacie Fictive Accès', city: 'Québec', phone: '4185550109', staffOrigin: 'https://demo-fictive.example' }],
        hasMore: false,
      }),
    });
  });
  await page.goto(`${base}/equipe.html`, { waitUntil: 'networkidle' });
  const pageOneState = await page.evaluate(() => ({
    cardCount: document.querySelectorAll('#staff-origins li').length,
    moreVisible: !document.getElementById('staff-more')?.hidden,
    message: document.getElementById('staff-message')?.textContent?.trim() ?? '',
  }));
  check('staff paginated page 1 without staffOrigin shows interim guidance and keeps Afficher plus visible',
    pageOneState.cardCount === 0 && pageOneState.moreVisible
      && pageOneState.message.includes('Aucun lien de connexion affiché sur cette page')
      && !pageOneState.message.includes('Aucune pharmacie ne propose de lien de connexion pour le moment'),
    JSON.stringify(pageOneState));
  await page.click('#staff-more');
  await page.waitForSelector('#staff-origins li');
  const pageTwoState = await page.evaluate(() => ({
    cardCount: document.querySelectorAll('#staff-origins li').length,
    moreHidden: Boolean(document.getElementById('staff-more')?.hidden),
    message: document.getElementById('staff-message')?.textContent?.trim() ?? '',
    href: document.querySelector('#staff-origins a.button.primary')?.getAttribute('href') ?? '',
  }));
  check('staff paginated page 2 reveals pharmacy card, clears message, and hides Afficher plus',
    pageTwoState.cardCount === 1 && pageTwoState.moreHidden && pageTwoState.message === ''
      && pageTwoState.href === 'https://demo-fictive.example/consultation/equipe' && errors.length === 0,
    JSON.stringify({ pageTwoState, errors }));
  await context.close();
}

{
  // 2. Page 1 without staffOrigin (hasMore: true) -> Page 2 also without staffOrigin (hasMore: false).
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, permissions: [] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/relay/v1/directory**', async (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? '0');
    if (offset > 0) await new Promise((resolve) => setTimeout(resolve, 150));
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        pharmacies: [{ id: `fictive-${offset}`, name: `Pharmacie Sans Lien ${offset}`, staffOrigin: null }],
        hasMore: offset === 0,
      }),
    });
  });
  await page.goto(`${base}/equipe.html`, { waitUntil: 'networkidle' });
  const pageOneEmpty = await page.evaluate(() => ({
    moreVisible: !document.getElementById('staff-more')?.hidden,
    message: document.getElementById('staff-message')?.textContent?.trim() ?? '',
  }));
  await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/relay/v1/directory' && url.searchParams.get('offset') === '1';
    }),
    page.click('#staff-more'),
  ]);
  await page.waitForFunction(() => {
    const more = document.getElementById('staff-more');
    const message = document.getElementById('staff-message')?.textContent?.trim() ?? '';
    return more?.hidden === true && message !== '' && message !== 'Chargement…';
  });
  const exhausted = await page.evaluate(() => ({
    cardCount: document.querySelectorAll('#staff-origins li').length,
    moreHidden: Boolean(document.getElementById('staff-more')?.hidden),
    message: document.getElementById('staff-message')?.textContent?.trim() ?? '',
  }));
  check('staff announces final empty state only after paginated results are exhausted',
    pageOneEmpty.moreVisible && pageOneEmpty.message.includes('Aucun lien de connexion affiché sur cette page')
      && exhausted.cardCount === 0 && exhausted.moreHidden
      && exhausted.message.includes('Aucune pharmacie ne propose de lien de connexion pour le moment')
      && errors.length === 0,
    JSON.stringify({ pageOneEmpty, exhausted, errors }));
  await context.close();
}

{
  // 3. Closed registration destination from staff page link.
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, permissions: [] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/relay/v1/directory**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, pharmacies: [], hasMore: false }),
  }));
  await page.route('**/relay/v1/client-config', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, registration: 'closed-synthetic-only' }),
  }));
  await page.goto(`${base}/equipe.html`, { waitUntil: 'networkidle' });
  await Promise.all([
    page.waitForURL('**/inscription'),
    page.click('#register-link'),
  ]);
  await page.waitForSelector('#register-form', { state: 'attached' });
  const regState = await page.evaluate(() => ({
    formHidden: Boolean(document.getElementById('register-form')?.hidden),
    heading: document.getElementById('register-form')?.closest('main')?.querySelector('h1')?.textContent?.trim() ?? '',
    closed: Boolean(document.getElementById('register-closed') && !document.getElementById('register-closed').hidden),
  }));
  check('staff register link opens the pharmacy registration page with the form held closed',
    regState.formHidden && /Inscrire ma pharmacie/i.test(regState.heading) && regState.closed && errors.length === 0,
    JSON.stringify({ regState, errors }));
  await context.close();
}
// #51, #52, #57: accessible >=44x44 tap targets, >=16px notices / >=14px fine print, and clean print chrome across 5 widths.
for (const width of [320, 390, 768, 1024, 1440]) {
  for (const route of ['/', '/patient.html', '/professionnel.html', '/documents.html', '/connexion.html', '/equipe.html', '/inscription.html', '/formulaire.html?lang=fr']) {
    const { context, page, errors } = await pageAt(width, 900, route);
    const ux = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - innerWidth;
      const targets = [...document.querySelectorAll('header nav a, header .lang a, #theme-toggle, #lang, summary, .mcp-snippet-head .small-button')]
        .filter((el) => {
          const s = getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { tag: el.tagName, id: el.id || el.textContent.trim().slice(0, 20), w: Math.round(r.width), h: Math.round(r.height) };
        });
      const smallTargets = targets.filter((t) => t.w < 44 || t.h < 44);
      const noticeNodes = [...document.querySelectorAll('.notice-inline, #validation-notice, #non-urgent-notice, .safety, .entrances a > span:not(.entrance-arrow), .flow-step p')]
        .filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
      const smallNotices = noticeNodes
        .map((el) => ({ cls: el.id || el.className, px: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((entry) => entry.px < 14);
      const fineNodes = [...document.querySelectorAll('.fine, .footer, .eyebrow, .lang a')]
        .filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
      const smallFine = fineNodes
        .map((el) => ({ cls: el.className || el.tagName, px: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((entry) => entry.px < 14);
      return { overflow, smallTargets, smallNotices, smallFine };
    });
    const lightAudit = route === '/agent.html' ? { failures: [] } : await auditRenderedContrast(page);
    check(`${route} ${width}px no overflow, >=44px targets, >=16px notices, >=14px fine print and contrast`,
      ux.overflow <= 1 && ux.smallTargets.length === 0 && ux.smallNotices.length === 0 && ux.smallFine.length === 0
        && lightAudit.failures.length === 0 && errors.length === 0,
      JSON.stringify({ ux, contrast: lightAudit.failures.slice(0, 2), errors }));
    await context.close();
  }
}

// /intake.html pre-form entry: 5 widths, 8 locales, callable 911/811, contrast, and 3 distinct lookup states.
{
  const { context, page, errors } = await pageAt(1440, 900, '/formulaire.html?lang=fr');
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const metrics = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      fieldTop: document.getElementById('search')?.getBoundingClientRect().top ?? -1,
      hasNotice: Boolean(document.getElementById('non-urgent-notice')),
    }));
    check(`intake ${width}px no overflow`, metrics.overflow <= 1, String(metrics.overflow));
    check(`intake ${width}px starts at the lookup form without a repeated 911/811 notice`,
      metrics.fieldTop > 0 && metrics.hasNotice === false, JSON.stringify(metrics));
  }
  const lightAudit = await auditRenderedContrast(page);
  check('intake light contrast', lightAudit.failures.length === 0, JSON.stringify(lightAudit.failures.slice(0, 3)));
  await page.click('#theme-toggle');
  await page.mouse.move(0, 0);
  await page.waitForTimeout(100);
  check('intake dark theme applies', await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
  const darkAudit = await auditRenderedContrast(page);
  check('intake dark contrast', darkAudit.failures.length === 0, JSON.stringify(darkAudit.failures.slice(0, 3)));
  await page.click('#theme-toggle');
  check('intake theme toggles back to light', await page.evaluate(() => document.documentElement.dataset.theme) === 'light');
  for (const locale of ['fr', 'en', 'vi', 'zh-Hans', 'zh-Hant', 'es', 'el', 'it']) {
    await page.selectOption('#lang', locale);
    check(`intake ${locale} sets html lang`,
      await page.getAttribute('html', 'lang') === locale
        && await page.locator('#non-urgent-notice').count() === 0);
  }
  await page.selectOption('#lang', 'fr');
  check('intake local check has no runtime errors before simulated abort', errors.length === 0, errors.join(' | '));
  let mode = 'empty';
  await context.route('**/relay/v1/directory**', (route) => {
    if (mode === 'abort') return route.abort().catch(() => {});
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, pharmacies: [], hasMore: false }),
    });
  });
  await page.fill('#search', '');
  await page.click('#lookup-submit');
  await page.waitForSelector('#lookup-error:not([hidden])');
  const emptyText = (await page.locator('#lookup-error').textContent()).trim();
  mode = 'nomatch';
  await page.fill('#search', 'zzz-no-such-pharmacy');
  await page.click('#lookup-submit');
  await page.waitForFunction((prev) => {
    const node = document.querySelector('#lookup-error');
    return Boolean(node && !node.hidden && node.textContent.trim().length > 0 && node.textContent.trim() !== prev);
  }, emptyText);
  const noMatchText = (await page.locator('#lookup-error').textContent()).trim();
  mode = 'abort';
  await page.fill('#search', '');
  await page.click('#lookup-submit');
  await page.waitForFunction((prev) => {
    const node = document.querySelector('#lookup-error');
    return Boolean(node && !node.hidden && node.textContent.trim().length > 0 && node.textContent.trim() !== prev);
  }, noMatchText);
  const errorText = (await page.locator('#lookup-error').textContent()).trim();
  check('intake empty, no-match and temporary-error states are distinct with phone fallback',
    emptyText.includes('Aucune pharmacie n’est affichée pour le moment')
      && noMatchText.includes('Aucune pharmacie trouvée')
      && errorText.includes('La recherche est temporairement indisponible')
      && [emptyText, noMatchText, errorText].every((text) => text.toLowerCase().endsWith('appelez votre pharmacie à son numéro habituel.'))
      && new Set([emptyText, noMatchText, errorText]).size === 3,
    JSON.stringify({ emptyText, noMatchText, errorText }));
  check('intake simulated abort causes no uncaught runtime errors',
    errors.every((entry) => entry.includes('/relay/v1/directory')), errors.join(' | '));
  await context.close();
}

// Fictional browser regression for #50 pagination 503 failure, visible #more-error alert, localization, and retry clearing.
{
  const { context, page } = await pageAt(390, 900, '/formulaire.html?lang=fr');
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  let offsetTwoCalls = 0;
  const pageOne = [
    { id: 'fictive-1', name: 'Pharmacie Fictive Un', address: '1 rue Test', city: 'Montréal', phone: '5145550101', timezone: 'America/Toronto', key: null },
    { id: 'fictive-2', name: 'Pharmacie Fictive Deux', address: '2 rue Test', city: 'Laval', phone: '4505550102', timezone: 'America/Toronto', key: null },
  ];
  const pageTwo = [
    { id: 'fictive-3', name: 'Pharmacie Fictive Trois', address: '3 rue Test', city: 'Québec', phone: '4185550103', timezone: 'America/Toronto', key: null },
  ];
  await context.route('**/relay/v1/directory**', (route) => {
    const reqUrl = new URL(route.request().url());
    const offset = Number(reqUrl.searchParams.get('offset') ?? '0');
    if (offset === 0) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, pharmacies: pageOne, hasMore: true }),
      });
    }
    offsetTwoCalls += 1;
    if (offsetTwoCalls === 1) {
      return route.fulfill({
        status: 503, contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'relay-unavailable' }),
      });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, pharmacies: pageTwo, hasMore: false }),
    });
  });
  await page.click('#lookup-submit');
  await page.waitForSelector('#view-confirm:not([hidden])');
  check('intake pagination starts with 2 cards and visible show-more button',
    (await page.locator('#pharmacy-list li').count()) === 2
      && (await page.locator('#more-pharmacies').isVisible()));
  await page.click('#more-pharmacies');
  await page.waitForSelector('#more-error:not([hidden])');
  const failState = await page.evaluate(() => {
    const alert = document.getElementById('more-error');
    const lookupAlert = document.getElementById('lookup-error');
    return {
      confirmVisible: !document.getElementById('view-confirm')?.hidden,
      cardCount: document.querySelectorAll('#pharmacy-list li').length,
      moreVisible: !document.getElementById('more-pharmacies')?.hidden,
      moreErrorVisible: Boolean(alert && !alert.hidden && alert.getBoundingClientRect().height > 0),
      moreRole: alert?.getAttribute('role') ?? '',
      moreText: alert?.textContent?.trim() ?? '',
      lookupHidden: Boolean(lookupAlert?.hidden),
    };
  });
  check('intake pagination 503 keeps results visible and shows #more-error alert with phone fallback',
    failState.confirmVisible && failState.cardCount === 2 && failState.moreVisible
      && failState.moreErrorVisible && failState.moreRole === 'alert'
      && failState.moreText.includes('La recherche est temporairement indisponible')
      && failState.moreText.toLowerCase().endsWith('appelez votre pharmacie à son numéro habituel.')
      && failState.lookupHidden,
    JSON.stringify(failState));
  await page.selectOption('#lang', 'en');
  const enMoreError = (await page.locator('#more-error').textContent()).trim();
  await page.selectOption('#lang', 'fr');
  const frMoreError = (await page.locator('#more-error').textContent()).trim();
  check('intake pagination alert re-localizes cleanly across language switches',
    enMoreError.includes('Search is temporarily unavailable')
      && enMoreError.toLowerCase().endsWith('call your pharmacy at its usual number.')
      && frMoreError.includes('La recherche est temporairement indisponible'),
    JSON.stringify({ enMoreError, frMoreError }));
  await page.click('#more-pharmacies');
  await page.waitForFunction(() => document.querySelectorAll('#pharmacy-list li').length === 3);
  const retryState = await page.evaluate(() => ({
    cardCount: document.querySelectorAll('#pharmacy-list li').length,
    moreHidden: Boolean(document.getElementById('more-pharmacies')?.hidden),
    moreErrorHidden: Boolean(document.getElementById('more-error')?.hidden),
    moreErrorText: document.getElementById('more-error')?.textContent ?? '',
  }));
  check('intake pagination retry appends results, clears #more-error and hides show-more',
    retryState.cardCount === 3 && retryState.moreHidden && retryState.moreErrorHidden && retryState.moreErrorText === '',
    JSON.stringify(retryState));
  check('intake pagination test had no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await context.close();
}

// Fictional browser regression for #50 missing verification key: warning preserved, continuation blocked.
{
  const { context, page, errors } = await pageAt(390, 900, '/formulaire.html?lang=fr');
  await context.route('**/relay/v1/directory**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      pharmacies: [{
        id: 'fictive-nokey', name: 'Pharmacie Fictive Sans Clé', address: '10 rue Test',
        city: 'Montréal', phone: '5145550199', timezone: 'America/Toronto', key: null,
      }],
      hasMore: false,
    }),
  }));
  await page.click('#lookup-submit');
  await page.waitForSelector('#key-error:not([hidden])');
  const beforeForce = await page.evaluate(() => ({
    confirmVisible: !document.getElementById('view-confirm')?.hidden,
    cardCount: document.querySelectorAll('#pharmacy-list li').length,
    keyText: document.getElementById('key-error')?.textContent?.trim() ?? '',
    submitDisabled: Boolean(document.getElementById('confirm-submit')?.disabled),
    backDisabled: Boolean(document.getElementById('confirm-back')?.disabled),
    priorHidden: Boolean(document.getElementById('view-prior')?.hidden),
    formHidden: Boolean(document.getElementById('view-form')?.hidden),
  }));
  // Even if the disabled button is force-enabled and clicked in DOM, startCase must preserve keyMismatch.
  await page.evaluate(() => {
    const btn = document.getElementById('confirm-submit');
    if (btn) { btn.disabled = false; btn.click(); }
  });
  await page.waitForTimeout(50);
  const afterForce = await page.evaluate(() => ({
    keyText: document.getElementById('key-error')?.textContent?.trim() ?? '',
    priorHidden: Boolean(document.getElementById('view-prior')?.hidden),
    formHidden: Boolean(document.getElementById('view-form')?.hidden),
  }));
  check('intake missing key displays key warning, disables continue, and never falls back to false no-match',
    beforeForce.confirmVisible && beforeForce.cardCount === 1
      && beforeForce.keyText.includes('empreinte réelle')
      && beforeForce.keyText.toLowerCase().endsWith('appelez la pharmacie à son numéro habituel.')
      && !beforeForce.keyText.includes('Aucune pharmacie trouvée')
      && beforeForce.submitDisabled && !beforeForce.backDisabled
      && beforeForce.priorHidden && beforeForce.formHidden
      && afterForce.keyText === beforeForce.keyText && afterForce.priorHidden && afterForce.formHidden
      && errors.length === 0,
    JSON.stringify({ beforeForce, afterForce, errors }));
  await context.close();
}

for (const route of ['/patient.html', '/professionnel.html', '/documents.html', '/formulaire.html?lang=fr']) {
  const { context, page } = await pageAt(390, 900, route);
  if (await page.locator('#theme-toggle').count()) {
    await page.click('#theme-toggle');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(100);
    check(`${route} 390px dark theme applies`, await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
    const darkAudit = await auditRenderedContrast(page);
    check(`${route} 390px dark contrast passes`, darkAudit.failures.length === 0, JSON.stringify(darkAudit.failures.slice(0, 2)));
  }
  await page.emulateMedia({ media: 'print', colorScheme: 'dark', reducedMotion: 'reduce' });
  const printChrome = await page.evaluate(() => {
    const hidden = [...document.querySelectorAll('.theme-control, .theme-toggle, .lang, nav, button, select, .button')]
      .map((el) => ({ sel: el.className || el.tagName, display: getComputedStyle(el).display }));
    const visibleBrand = document.querySelector('.mark, .brand');
    const visibleH1 = document.querySelector('h1');
    return {
      allChromeHidden: hidden.every((item) => item.display === 'none'),
      badChrome: hidden.filter((item) => item.display !== 'none'),
      brandVisible: Boolean(visibleBrand && getComputedStyle(visibleBrand).display !== 'none'),
      h1Visible: Boolean(visibleH1 && getComputedStyle(visibleH1).display !== 'none'),
      bg: getComputedStyle(document.documentElement).backgroundColor,
    };
  });
  check(`${route} 390px print hides interactive chrome and keeps brand/heading on white`,
    printChrome.allChromeHidden && printChrome.brandVisible && printChrome.h1Visible && /255, 255, 255/.test(printChrome.bg),
    JSON.stringify(printChrome));
  if (route.startsWith('/formulaire')) {
    const field = page.locator('#search');
    const label = page.locator('label[for="search"]');
    const notice = page.locator('#non-urgent-notice');
    check('printed intake omits search controls and the repeated safety line',
      await field.isHidden() && await label.isHidden() && await notice.count() === 0);
    await page.emulateMedia({ media: 'screen' });
    check('intake lookup form is available on screen', await page.locator('#lookup-form').isVisible());
  }
  if (route === '/patient.html') {
    const safety = page.locator('.safety');
    check('printed patient retains visible 911, 811 and pharmacy guidance without a disclosure',
      await safety.isVisible() && (await page.locator('details').count()) === 0
        && /911/.test(await safety.innerText()) && /811/.test(await safety.innerText()));
  }
  if (route === '/patient.html' || route.startsWith('/formulaire')) {
    await page.emulateMedia({ media: 'print' });
    for (const format of ['A4', 'Letter']) {
      const pdf = await page.pdf({ format, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } });
      // Chromium emits one uncompressed page dictionary per printed sheet.
      const sheets = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
      check(`${route} prints on one ${format} sheet`, sheets === 1, String(sheets));
    }
  }
  await context.close();
}
// No-JS explanation remains readable.
{
  const { context, page } = await pageAt(390, 900, '/documents.html', { javaScriptEnabled: false });
  check('comment page readable without JavaScript', (await page.locator('body').textContent()).includes('Confidentialité et droits'));
  await context.close();
}

// W2-01b: public theme matrix. The choice is local to the browser, so a reload is the only input.
for (const width of [1440, 390, 320]) {
  for (const route of ['/', '/patient.html', '/professionnel.html', '/inscription.html']) {
    const { context, page, errors } = await pageAt(width, 900, route);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const light = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      stored: localStorage.getItem('pharmasoins:theme'),
      pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
      label: document.getElementById('theme-toggle')?.getAttribute('aria-label'),
      background: getComputedStyle(document.body).backgroundColor,
    }));
    check(`${route} ${width}px light default`,
      light.theme === 'light' && light.pressed === 'false' && light.label === 'Passer au mode sombre'
        && ['rgb(255, 255, 255)', 'rgb(243, 246, 248)', 'rgb(246, 248, 251)', 'rgb(248, 250, 252)'].includes(light.background),
      JSON.stringify(light));
    const lightContrast = await auditRenderedContrast(page);
    check(`${route} ${width}px light contrast`, lightContrast.failures.length === 0,
      JSON.stringify(lightContrast.failures.slice(0, 3)));
    // A mouse click does not give the button its :focus-visible ring; Tab onto it first.
    let lightFocused = false;
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement?.id) === 'theme-toggle') { lightFocused = true; break; }
    }
    const lightRing = lightFocused ? await focusRingContrast(page, '#theme-toggle') : { ok: false, reason: 'unreached' };
    check(`${route} ${width}px light theme focus ring`, lightRing.ok, JSON.stringify(lightRing));
    await page.click('#theme-toggle');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(100);
    const dark = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      stored: localStorage.getItem('pharmasoins:theme'),
      pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
      label: document.getElementById('theme-toggle')?.getAttribute('aria-label'),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    check(`${route} ${width}px dark theme applies`,
      dark.theme === 'dark' && dark.stored === 'dark' && dark.pressed === 'true'
        && dark.label === 'Passer au mode clair', JSON.stringify(dark));
    check(`${route} ${width}px dark has no overflow`, dark.overflow <= 1, String(dark.overflow));
    const contrast = await auditRenderedContrast(page);
    check(`${route} ${width}px dark contrast`, contrast.failures.length === 0, JSON.stringify(contrast.failures.slice(0, 3)));
    await page.evaluate(() => document.activeElement?.blur?.());
    let darkFocused = false;
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement?.id) === 'theme-toggle') { darkFocused = true; break; }
    }
    const ring = darkFocused ? await focusRingContrast(page, '#theme-toggle') : { ok: false, reason: 'unreached' };
    check(`${route} ${width}px theme focus ring`, ring.ok, JSON.stringify(ring));
    await page.reload({ waitUntil: 'networkidle' });
    const reloaded = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
    }));
    check(`${route} ${width}px theme survives reload`,
      reloaded.theme === 'dark' && reloaded.pressed === 'true', JSON.stringify(reloaded));
    await page.emulateMedia({ media: 'print', colorScheme: 'dark', reducedMotion: 'reduce' });
    const print = await page.evaluate(() => ({
      ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
      paper: getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(),
      background: getComputedStyle(document.documentElement).backgroundColor,
      home: (() => {
        const node = document.querySelector('.home');
        if (!node) return null;
        const style = getComputedStyle(node);
        return {
          ink: style.color, background: style.backgroundColor,
          header: getComputedStyle(node.querySelector('.bar')).backgroundColor,
          brand: getComputedStyle(node.querySelector('.mark')).color,
        };
      })(),
    }));
    check(`${route} ${width}px print stays light`,
      ['#192f40', '#182c46'].includes(print.ink) && /fff/i.test(print.paper)
        && /255, 255, 255/.test(print.background)
        && (!print.home || (print.home.ink === 'rgb(25, 47, 64)' && print.home.header === 'rgb(255, 255, 255)'
          && print.home.brand === 'rgb(25, 47, 64)' && /255, 255, 255/.test(print.home.background))),
      JSON.stringify(print));
    await page.emulateMedia({ media: 'screen', colorScheme: 'light', reducedMotion: 'reduce' });
    await page.click('#theme-toggle');
    await page.waitForTimeout(100);
    const reset = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      stored: localStorage.getItem('pharmasoins:theme'),
      pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
      background: getComputedStyle(document.body).backgroundColor,
    }));
    check(`${route} ${width}px theme toggles back to light`,
      reset.theme === 'light' && reset.stored === 'light' && reset.pressed === 'false'
        && ['rgb(255, 255, 255)', 'rgb(243, 246, 248)', 'rgb(246, 248, 251)', 'rgb(248, 250, 252)'].includes(reset.background)
        && errors.length === 0,
      JSON.stringify({ reset, errors }));
    await context.close();
  }
}

// documents.html follows the shared theme script, ignores OS dark mode by default, and toggles locally.
for (const width of [1440, 390, 320]) {
  const { context, page, errors } = await pageAt(width, 900, '/documents.html');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  const light = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? null,
    scripts: [...document.querySelectorAll('script:not([type="application/ld+json"])')].map((node) => node.getAttribute('src')),
    toggles: document.querySelectorAll('#theme-toggle').length,
    pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
    background: getComputedStyle(document.body).backgroundColor,
    color: getComputedStyle(document.body).color,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }));
  check(`/documents.html ${width}px OS dark keeps the light default with theme and language scripts`,
    light.theme === 'light' && light.scripts.length === 2 && light.scripts[0].startsWith('/theme.js') && light.scripts[1].startsWith('/site-lang.js')
      && light.toggles === 1 && light.pressed === 'false'
      && ['rgb(255, 255, 255)', 'rgb(246, 248, 251)', 'rgb(248, 250, 252)'].includes(light.background)
      && ['rgb(61, 80, 99)', 'rgb(15, 23, 42)'].includes(light.color)
      && light.overflow <= 1, JSON.stringify(light));
  const lightContrast = await auditRenderedContrast(page);
  check(`/documents.html ${width}px light contrast`, lightContrast.failures.length === 0,
    JSON.stringify(lightContrast.failures.slice(0, 3)));
  check(`/documents.html ${width}px no runtime errors`, errors.length === 0, errors.join(' | '));
  await page.click('#theme-toggle');
  await page.mouse.move(0, 0);
  await page.waitForTimeout(100);
  const dark = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
    stored: localStorage.getItem('pharmasoins:theme'),
    background: getComputedStyle(document.body).backgroundColor,
    color: getComputedStyle(document.body).color,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }));
  check(`/documents.html ${width}px dark theme applies`,
    dark.theme === 'dark' && dark.pressed === 'true' && dark.stored === 'dark'
    && ['rgb(11, 20, 27)', 'rgb(11, 15, 23)'].includes(dark.background)
    && ['rgb(199, 212, 225)', 'rgb(241, 245, 249)'].includes(dark.color)
      && dark.overflow <= 1,
    JSON.stringify(dark));
  const contrast = await auditRenderedContrast(page);
  check(`/documents.html ${width}px dark contrast`, contrast.failures.length === 0,
    JSON.stringify(contrast.failures.slice(0, 3)));
  await page.emulateMedia({ media: 'print', colorScheme: 'dark', reducedMotion: 'reduce' });
  const print = await page.evaluate(() => ({
    ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
    background: getComputedStyle(document.documentElement).backgroundColor,
  }));
  check(`/documents.html ${width}px print stays light`,
    ['#192f40', '#182c46'].includes(print.ink) && /255, 255, 255/.test(print.background), JSON.stringify(print));
  await page.emulateMedia({ media: 'screen', colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  await page.click('#theme-toggle');
  await page.waitForTimeout(100);
  const back = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    pressed: document.getElementById('theme-toggle')?.getAttribute('aria-pressed'),
    stored: localStorage.getItem('pharmasoins:theme'),
    background: getComputedStyle(document.body).backgroundColor,
    color: getComputedStyle(document.body).color,
  }));
  check(`/documents.html ${width}px toggles back to light`,
    back.theme === 'light' && back.pressed === 'false' && back.stored === 'light'
      && ['rgb(255, 255, 255)', 'rgb(246, 248, 251)', 'rgb(248, 250, 252)'].includes(back.background)
      && ['rgb(61, 80, 99)', 'rgb(15, 23, 42)'].includes(back.color), JSON.stringify(back));
  await context.close();
}

// Registration opens only when the pharmacy handoff config is available; no request is sent.
for (const scenario of ['pending', 'normal', 'delayed', 'failed']) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const calls = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/handoff\/pharmacy-start/.test(request.url())) calls.push(request.url());
  });
  await page.route('**/relay/v1/handoff/pharmacy-config', async (route) => {
    if (scenario === 'failed') return route.abort().catch(() => {});
    if (scenario === 'pending') {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }).catch(() => {});
    }
    if (scenario === 'delayed') await new Promise((resolve) => setTimeout(resolve, 800));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.goto(`${base}/inscription.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(scenario === 'pending' ? 250 : 1200);
  const formHidden = await page.evaluate(() => document.getElementById('register-form')?.hidden !== false);
  const available = scenario === 'normal' || scenario === 'delayed';
  check(`register ${scenario} config controls the form and sends no account request`,
    formHidden === !available && calls.length === 0,
    JSON.stringify({ scenario, formHidden, calls }));
  await context.close();
}

// S5A registration has no geolocation capture.

// Zero-tracker policy check: no cookie consent banner/modal/triggers and legacy consent cleanup.
{
  const { context, page, errors } = await pageAt(1440, 900, '/');
  const initial = await page.evaluate(() => ({
    bannerCount: document.querySelectorAll('#ps-cookie-banner').length,
    dialogCount: document.querySelectorAll('#ps-cookie-dialog').length,
    triggerCount: document.querySelectorAll('[data-cookie-preferences]').length,
    consentGlobal: typeof window.pharmasoinsConsent,
    localStorageLength: localStorage.length,
    sessionStorageLength: sessionStorage.length,
  }));
  check('/ renders without cookie consent banner, modal, preference triggers, or initial storage',
    initial.bannerCount === 0
      && initial.dialogCount === 0
      && initial.triggerCount === 0
      && initial.consentGlobal === 'undefined'
      && initial.localStorageLength === 0
      && initial.sessionStorageLength === 0
      && errors.length === 0,
    JSON.stringify({ initial, errors }));

  await page.evaluate(() => {
    localStorage.setItem('pharmasoins:cookie-consent', '{"version":1,"analytics":false}');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(100);
  const afterLegacyCleanup = await page.evaluate(() => localStorage.getItem('pharmasoins:cookie-consent'));
  check('legacy pharmasoins:cookie-consent key is removed automatically on reload',
    afterLegacyCleanup === null && errors.length === 0,
    JSON.stringify({ afterLegacyCleanup, errors }));
  await context.close();
}

{
  const { context, page, errors } = await pageAt(390, 844, '/patient-demo.html');
  const demoState = await page.evaluate(() => ({
    bannerCount: document.querySelectorAll('#ps-cookie-banner').length,
    dialogCount: document.querySelectorAll('#ps-cookie-dialog').length,
    storageCount: localStorage.length + sessionStorage.length,
  }));
  check('/patient-demo.html injects no cookie banner/dialog and leaves browser storage at zero',
    demoState.bannerCount === 0 && demoState.dialogCount === 0 && demoState.storageCount === 0 && errors.length === 0,
    JSON.stringify({ demoState, errors }));
  await context.close();
}

for (const width of [1440, 1024, 768, 390, 320]) {
  const { context, page, errors } = await pageAt(width, 900, '/faq.html');
  const audit = await page.evaluate(() => {
    const items = [...document.querySelectorAll('details.faq-item')];
    const summaries = [...document.querySelectorAll('details.faq-item summary')];
    const smallSummary = summaries.find((el) => {
      const rect = el.getBoundingClientRect();
      return rect.height < 44 || rect.width < 44;
    });
    return {
      title: document.getElementById('title')?.textContent?.trim() || '',
      overflow: document.documentElement.scrollWidth - innerWidth,
      itemCount: items.length,
      smallSummary: smallSummary ? smallSummary.textContent : null,
      bodyText: document.body.innerText,
    };
  });
  check(`/faq.html ${width}px renders cleanly without horizontal overflow or small summary targets`,
    audit.title === 'Foire aux questions' && audit.overflow <= 1 && audit.itemCount >= 15
      && audit.smallSummary === null && !/conseil/i.test(audit.bodyText) && errors.length === 0,
    JSON.stringify({ width, overflow: audit.overflow, itemCount: audit.itemCount, smallSummary: audit.smallSummary, errors }));

  const lightContrast = await auditRenderedContrast(page);
  check(`/faq.html ${width}px light contrast passes`, lightContrast.failures.length === 0,
    JSON.stringify(lightContrast.failures.slice(0, 3)));

  if (width === 1440 || width === 390) {
    await page.click('#theme-toggle');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(100);
    const darkContrast = await auditRenderedContrast(page);
    check(`/faq.html ${width}px dark contrast passes`, darkContrast.failures.length === 0,
      JSON.stringify(darkContrast.failures.slice(0, 3)));
    await page.click('#theme-toggle');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(100);
  }

  if (width === 1440) {
    const secondSummary = page.locator('details.faq-item summary').nth(1);
    await secondSummary.click();
    const isSecondOpen = await page.locator('details.faq-item').nth(1).evaluate((el) => el.open);
    await page.click('#site-lang-toggle');
    await page.waitForTimeout(100);
    const enTitle = await page.locator('#title').textContent();
    await page.locator('[data-faq="chipPrivacy"]').click();
    const privacySummary = page.locator('#faq-confidentialite details.faq-item').nth(1).locator('summary');
    await privacySummary.click();
    await page.waitForTimeout(100);
    const faqCheck = await page.evaluate(() => ({
      q16Answer: document.querySelector('#faq-confidentialite [data-faq="a16"]')?.textContent || '',
      dialogCount: document.querySelectorAll('#ps-cookie-dialog').length,
      triggerCount: document.querySelectorAll('[data-cookie-preferences]').length,
    }));
    check('/faq.html accordion, EN toggle, and accurate zero-tracker cookie disclosure work cleanly',
      isSecondOpen && enTitle?.trim() === 'Frequently asked questions'
        && faqCheck.q16Answer.includes('No. Pharmasoins uses no advertising cookies')
        && faqCheck.dialogCount === 0 && faqCheck.triggerCount === 0,
      JSON.stringify({ isSecondOpen, enTitle, faqCheck }));
  }
  await context.close();
}

await browser.close();
server.close();
const failed = results.filter((result) => !result.ok);
console.log(JSON.stringify({ checks: results.length, failed: failed.length, failures: failed }, null, 2));
process.exitCode = failed.length ? 1 : 0;
