import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { auditRenderedContrast, focusRingContrast } from './theme-contrast.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const ROOT = path.resolve(import.meta.dirname, '../site');
const SHARED = {
  '/relay/v1/privacy-pipeline.js': '../clinical/shared/privacy-pipeline.mjs',
};
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

let receivedPayloads = [];
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/api/feedback' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      receivedPayloads.push(payload);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({
        ok: true,
        received: true,
        simulated: true,
        feedbackId: 'fb-20261212-a1b2c3d4',
        tags: ['source:web-feedback', 'triage:new', `role:${payload.role}`],
        keywords: ['qr', 'tableau'],
      }));
    }
    if (SHARED[url.pathname]) {
      const data = await fs.readFile(path.resolve(ROOT, SHARED[url.pathname]));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(data);
    }
    let name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!path.extname(name)) name = `${name}.html`;
    if (!name || name.includes('..') || name.includes('\\')) { res.writeHead(404); return res.end(); }
    const resolved = path.resolve(ROOT, name);
    if (!resolved.startsWith(ROOT + path.sep)) { res.writeHead(404); return res.end(); }
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(name)] || 'application/octet-stream',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath(), args: ['--no-sandbox'] });

try {
  // 1. Layout, CSP, same-origin, and light/dark contrast across viewports
  for (const width of [320, 390, 768, 1440]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addInitScript((t) => {
        localStorage.setItem('pharmasoins:theme', t);
      }, theme);
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('request', (req) => requests.push(req.url()));

      await page.goto(`${base}/commentaires.html`, { waitUntil: 'networkidle' });
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        h1: document.querySelectorAll('h1').length,
        skip: Boolean(document.querySelector('a.skip')),
        has911: Boolean(document.querySelector('a[href="tel:911"]')),
        has811: Boolean(document.querySelector('a[href="tel:811"]')),
      }));
      assert.ok(metrics.overflow <= 1, `overflow ${metrics.overflow} at ${width}px (${theme})`);
      assert.equal(metrics.h1, 1, `expected single h1 at ${width}px`);
      assert.equal(metrics.skip, true, `expected skip link at ${width}px`);
      assert.equal(metrics.has911, true, 'missing 911 link');
      assert.equal(metrics.has811, true, 'missing 811 link');
      assert.deepEqual(errors, [], `unexpected runtime/console errors at ${width}px (${theme}): ${errors.join(' | ')}`);
      assert.ok(requests.every((u) => u.startsWith(base) || u.startsWith('data:')), 'same-origin requests only');

      const contrast = await auditRenderedContrast(page);
      assert.deepEqual(contrast.failures, [], `contrast failures at ${width}px (${theme}): ${JSON.stringify(contrast.failures)}`);
      if (width === 1440) {
        const ring = await focusRingContrast(page, '#fb-submit');
        assert.equal(ring.ok, true, `focus ring failed on #fb-submit (${theme}): ${JSON.stringify(ring)}`);
      }
      await context.close();
    }
  }

  // 2. Context pre-selection, FR/EN switching, client-side PII blocking, and valid submission
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${base}/commentaires.html?role=pharmacist&from=tableau`, { waitUntil: 'networkidle' });

    assert.equal(await page.locator('#fb-role-pharmacist').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#fb-area').inputValue(), 'tableau');
    assert.match(await page.locator('h1').innerText(), /Commentaires et suggestions/);

    // Toggle FR -> EN
    await page.locator('#site-lang-toggle').click();
    assert.match(await page.locator('h1').innerText(), /Feedback & suggestions/);
    assert.match(await page.locator('#fb-submit').innerText(), /Send feedback/);

    // Fill PII (synthetic RAMQ) and confirm client-side gate blocks fetch
    receivedPayloads = [];
    await page.fill('#fb-title', 'Test feedback with identifier');
    await page.fill('#fb-message', 'Testing client PII check with TREM 8001 0101 inside details.');
    await page.check('#fb-privacy-confirm');
    await page.click('#fb-submit');

    await page.locator('#fb-error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#fb-error').innerText(), /RAMQ number/);
    assert.equal(receivedPayloads.length, 0, 'client PII gate must block network submission');

    // Remove PII and submit clean feedback
    await page.fill('#fb-message', 'Adding a direct QR reprint button in the pharmacy dashboard helps workflow.');
    await page.click('#fb-submit');

    await page.locator('#fb-success-card').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#fb-success-id').innerText(), 'fb-20261212-a1b2c3d4');
    assert.equal(receivedPayloads.length, 1);
    assert.equal(receivedPayloads[0].role, 'pharmacist');
    assert.equal(receivedPayloads[0].area, 'tableau');
    assert.equal(receivedPayloads[0].locale, 'en');
    assert.equal(receivedPayloads[0].sourcePath, '/tableau');

    await context.close();
  }

  console.log('feedback-browser: PASS');
} finally {
  await browser.close();
  server.close();
}
