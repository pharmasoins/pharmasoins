import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const readSite = (name) => fs.readFileSync(path.join(root, 'site', name), 'utf8');

test('theme.js removes unnecessary cookie consent UI and clears any legacy consent key without demo storage', () => {
  const themeJs = readSite('theme.js');
  for (const forbidden of [
    '#ps-cookie-banner',
    '#ps-cookie-dialog',
    'pharmasoinsConsent',
    'Accepter tous les témoins',
    'data-cookie-preferences',
  ]) {
    assert.ok(!themeJs.includes(forbidden), `unexpected cookie consent artifact in theme.js: ${forbidden}`);
  }
  assert.doesNotMatch(themeJs, /conseil/i);
  assert.ok(themeJs.includes('pharmasoins:cookie-consent'));
  assert.ok(themeJs.includes('/patient-demo'));
  assert.match(themeJs, /removeItem\(COOKIE_KEY\)/);
});

test('faq.html covers all core categories, strict CSP constraints, email protection, and accurate zero-tracker bilingual keys', () => {
  const faqHtml = readSite('faq.html');
  const siteLangJs = readSite('site-lang.js');

  assert.match(faqHtml, /<html lang="fr-CA">/);
  assert.match(faqHtml, /<link rel="stylesheet" href="\/styles\.css\?v=20261206-ux1">/);
  assert.match(faqHtml, /<script src="\/theme\.js\?v=20261207-audit"><\/script>/);
  assert.match(faqHtml, /<script type="module" src="\/site-lang\.js\?v=[^"]+"><\/script>/);
  assert.doesNotMatch(faqHtml, /<form\b|<input\b|<style\b|<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i);
  assert.doesNotMatch(faqHtml, /conseil/i);

  for (const id of ['faq-general', 'faq-patients', 'faq-pharmaciens', 'faq-vaccination', 'faq-confidentialite']) {
    assert.ok(faqHtml.includes(`id="${id}"`), `missing section ${id}`);
  }
  const items = faqHtml.match(/<details class="faq-item"/g) || [];
  assert.ok(items.length >= 15, `expected at least 15 FAQ items, got ${items.length}`);

  assert.match(faqHtml, /<!--email_off-->.*?contact@pharmasoins\.ca.*?<!--\/email_off-->/);
  const outsideEmailOff = faqHtml.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '');
  assert.doesNotMatch(outsideEmailOff, /contact@pharmasoins\.ca/, 'every contact@pharmasoins.ca occurrence must be inside email_off');

  assert.doesNotMatch(faqHtml, /data-cookie-preferences|footer-cookie-btn/);
  assert.match(faqHtml, /aucun témoin publicitaire/i);
  assert.ok(faqHtml.includes('data-faq="btnCookieDetails"'));

  const faqKeys = [...faqHtml.matchAll(/data-faq="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(faqKeys.length >= 30);
  for (const key of faqKeys) {
    assert.ok(siteLangJs.includes(`${key}:`), `missing EN translation key ${key} in site-lang.js`);
  }
});

test('public pages expose FAQ links, omit unnecessary cookie triggers, and documents.html accurately lists session cookies', () => {
  for (const page of ['index.html', 'patient.html', 'professionnel.html', 'documents.html', 'don.html']) {
    const html = readSite(page);
    assert.ok(html.includes('href="/faq.html"'), `${page} should link /faq.html`);
  }

  for (const page of ['index.html', 'documents.html', 'faq.html']) {
    assert.doesNotMatch(readSite(page), /data-cookie-preferences|footer-cookie-btn/, `${page} should not include cookie preference triggers`);
  }

  const docsHtml = readSite('documents.html');
  assert.doesNotMatch(docsHtml, /analytics|<form\b|<input\b/i);
  assert.ok(docsHtml.includes('__Host-ps_consultation_owner'));
  assert.ok(docsHtml.includes('__Host-ps_consultation_staff'));
  assert.match(docsHtml, /aucun témoin publicitaire/i);

  const donJs = readSite('don.js');
  const navFaqMatches = donJs.match(/navFaq:\s*'FAQ'/g) || [];
  assert.equal(navFaqMatches.length, 2, 'don.js must define navFaq in both fr and en copies');
});
