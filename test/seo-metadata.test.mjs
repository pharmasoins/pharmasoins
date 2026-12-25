import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPages } from '../scripts/build-pages.mjs';

const siteUrl = new URL('../site/', import.meta.url);
const rootUrl = new URL('../', import.meta.url);
const readSite = (name) => fs.readFile(new URL(name, siteUrl), 'utf8');
const readRoot = (name) => fs.readFile(new URL(name, rootUrl), 'utf8');

const PUBLIC_PAGES = [
  { file: 'index.html', canonical: 'https://pharmasoins.ca/', enAlt: 'https://pharmasoins.ca/en/', types: ['Organization', 'WebSite', 'SoftwareApplication'] },
  { file: 'patient.html', canonical: 'https://pharmasoins.ca/patient', enAlt: 'https://pharmasoins.ca/en/patient', types: ['WebPage', 'BreadcrumbList', 'HowTo'] },
  { file: 'professionnel.html', canonical: 'https://pharmasoins.ca/professionnel', enAlt: 'https://pharmasoins.ca/en/pharmacist', types: ['WebPage', 'BreadcrumbList', 'SoftwareApplication'] },
  { file: 'documents.html', canonical: 'https://pharmasoins.ca/documents', enAlt: 'https://pharmasoins.ca/en/documents', types: ['WebPage', 'BreadcrumbList'] },
  { file: 'faq.html', canonical: 'https://pharmasoins.ca/faq', enAlt: 'https://pharmasoins.ca/en/faq', types: ['WebPage', 'BreadcrumbList', 'FAQPage'] },
  { file: 'don.html', canonical: 'https://pharmasoins.ca/don', types: ['WebPage', 'BreadcrumbList'] },
  { file: 'commentaires.html', canonical: 'https://pharmasoins.ca/commentaires', types: ['WebPage', 'BreadcrumbList'] },
  { file: 'formulaire.html', canonical: 'https://pharmasoins.ca/formulaire', types: ['WebPage', 'BreadcrumbList'] },
];

test('all public indexable pages ship complete SEO metadata, hreflang, social cards, and CSP-safe JSON-LD', async () => {
  for (const { file, canonical, enAlt, types } of PUBLIC_PAGES) {
    const html = await readSite(file);
    assert.match(html, /<html lang="fr-CA">/, `${file} uses fr-CA lang`);

    const title = html.match(/<title>([^<]+)<\/title>/)?.[1]?.trim() ?? '';
    assert.ok(title.length >= 20 && title.length <= 65, `${file} title length ${title.length} (${title})`);

    const desc = html.match(/<meta name="description" content="([^"]+)">/)?.[1] ?? '';
    assert.ok(desc.length >= 120 && desc.length <= 160, `${file} description length ${desc.length}`);

    assert.match(html, /<meta name="robots" content="index, follow, max-image-preview:large">/, `${file} robots directive`);
    assert.equal(html.match(/<link rel="canonical" href="([^"]+)">/)?.[1], canonical, `${file} canonical`);
    if (enAlt) {
      assert.ok(html.includes(`<link rel="alternate" hreflang="fr-CA" href="${canonical}">`), `${file} fr-CA hreflang`);
      assert.ok(html.includes(`<link rel="alternate" hreflang="en-CA" href="${enAlt}">`), `${file} en-CA hreflang`);
      assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${canonical}">`), `${file} x-default hreflang`);
    }
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/, `${file} manifest link`);

    assert.equal(html.match(/<meta property="og:url" content="([^"]+)">/)?.[1], canonical, `${file} og:url`);
    assert.match(html, /<meta property="og:locale" content="fr_CA">/, `${file} og:locale`);
    assert.match(html, /<meta property="og:locale:alternate" content="en_CA">/, `${file} og:locale:alternate`);
    assert.match(html, /<meta property="og:title" content="[^"]+">/, `${file} og:title`);
    assert.match(html, /<meta property="og:description" content="[^"]+">/, `${file} og:description`);
    assert.match(html, /<meta property="og:image" content="https:\/\/pharmasoins\.ca\/og-image\.png">/, `${file} og:image`);

    assert.match(html, /<meta name="twitter:card" content="summary_large_image">/, `${file} twitter:card`);
    assert.match(html, /<meta name="twitter:title" content="[^"]+">/, `${file} twitter:title`);
    assert.match(html, /<meta name="twitter:description" content="[^"]+">/, `${file} twitter:description`);
    assert.match(html, /<meta name="twitter:image" content="https:\/\/pharmasoins\.ca\/og-image\.png">/, `${file} twitter:image`);

    // Strictly forbid executable inline scripts while allowing JSON-LD data blocks.
    assert.doesNotMatch(html, /<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i, `${file} has no inline executable script`);

    const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.equal(ldMatches.length, 1, `${file} has one JSON-LD block`);
    const rawJson = ldMatches[0][1];
    assert.doesNotMatch(rawJson, /@pharmasoins\.ca/, `${file} JSON-LD must not embed unprotected emails`);
    assert.doesNotMatch(
      rawJson,
      /certifi[ée]\s+Loi\s+25|(?<!pas une )validation clinique automatique|remboursement garanti/i,
      `${file} JSON-LD avoids clinical/legal overclaims`,
    );

    const parsed = JSON.parse(rawJson);
    assert.equal(parsed['@context'], 'https://schema.org', `${file} schema.org context`);
    const graphTypes = (parsed['@graph'] || [parsed]).map((node) => node['@type']);
    for (const expectedType of types) {
      assert.ok(graphTypes.includes(expectedType), `${file} JSON-LD missing @type ${expectedType}`);
    }
  }
});

test('faq.html FAQPage JSON-LD covers every visible FAQ question', async () => {
  const faq = await readSite('faq.html');
  const visibleCount = (faq.match(/<details class="faq-item"/g) || []).length;
  const ld = JSON.parse(faq.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const faqNode = ld['@graph'].find((node) => node['@type'] === 'FAQPage');
  assert.ok(faqNode && Array.isArray(faqNode.mainEntity), 'FAQPage mainEntity array present');
  assert.equal(faqNode.mainEntity.length, visibleCount, `FAQPage JSON-LD (${faqNode.mainEntity.length}) should cover all ${visibleCount} visible questions`);
  for (const item of faqNode.mainEntity) {
    assert.equal(item['@type'], 'Question');
    assert.ok(typeof item.name === 'string' && item.name.length >= 10);
    assert.equal(item.acceptedAnswer?.['@type'], 'Answer');
    assert.ok(typeof item.acceptedAnswer?.text === 'string' && item.acceptedAnswer.text.length >= 25);
  }
});

test('sitemap.xml, robots.txt, and llms.txt expose clean canonicals and valid crawl directives', async () => {
  const [sitemap, robots, llms, formulaire] = await Promise.all([
    readSite('sitemap.xml'),
    readSite('robots.txt'),
    readSite('llms.txt'),
    readSite('formulaire.html'),
  ]);

  const urlBlocks = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  assert.equal(urlBlocks.length, PUBLIC_PAGES.length);
  for (const block of urlBlocks) {
    assert.match(block, /<loc>https:\/\/pharmasoins\.ca\/[^<]*<\/loc>/);
    assert.match(block, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
  }

  for (const rule of ['/tableau', '/demandes', '/remise', '/suivi', '/invitation', '/agent', '/p/', '/relay/', '/api/', '/mcp', '/status']) {
    assert.match(robots, new RegExp(`^Disallow: ${rule.replace(/[/]/g, '\\/')}$`, 'm'), `robots.txt disallows ${rule}`);
  }

  const connexionBlock = llms.slice(llms.indexOf('## Connexion'), llms.indexOf('## Recherche'));
  assert.doesNotMatch(connexionBlock, /pharmasoins\.ca\/[a-z-]+\.html/, 'llms.txt connection URLs avoid .html 308 redirects');
  assert.match(connexionBlock, /https:\/\/pharmasoins\.ca\/patient\b/);
  assert.match(connexionBlock, /https:\/\/pharmasoins\.ca\/documents\b/);
  assert.match(connexionBlock, /https:\/\/pharmasoins\.ca\/faq\b/);
  assert.match(connexionBlock, /https:\/\/pharmasoins\.ca\/soins\b/);
  assert.match(connexionBlock, /https:\/\/pharmasoins\.ca\/en\/\b/);

  assert.match(formulaire, /id="intake-photo-thumb"[^>]*width="84"[^>]*height="84"/, 'formulaire.html photo thumbnail specifies explicit width/height');
});

test('generated bilingual care guides (/soins/*, /en/care/*) and /en/ mirrors obey OPQ, 911/811, provenance, CSP, and hreflang invariants', () => {
  const tmpDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ps-seo-gen-'));
  try {
    buildPages({ outDir: tmpDir });
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const expectedConditions = fsSync.readdirSync(path.join(repoRoot, 'protocols', 'conditions'))
      .filter((f) => f.endsWith('.json') && !f.includes('template')).length;
    const frGuideFiles = fsSync.readdirSync(path.join(tmpDir, 'soins')).filter((f) => f.endsWith('.html') && f !== 'index.html').sort();
    const enGuideFiles = fsSync.readdirSync(path.join(tmpDir, 'en', 'care')).filter((f) => f.endsWith('.html') && f !== 'index.html').sort();
    assert.equal(frGuideFiles.length, expectedConditions, `expected ${expectedConditions} FR condition guides`);
    assert.deepEqual(enGuideFiles, frGuideFiles, `EN care guides mirror all ${expectedConditions} FR slugs`);

    // Verify every generated care guide (FR + EN) and hub obeys strict clinical safety & SEO hygiene.
    const generatedPages = [
      ...['soins/index.html', 'en/care/index.html', 'en/index.html', 'en/patient.html', 'en/pharmacist.html', 'en/documents.html', 'en/faq.html'],
      ...frGuideFiles.map((f) => `soins/${f}`),
      ...enGuideFiles.map((f) => `en/care/${f}`),
    ];

    for (const rel of generatedPages) {
      const html = fsSync.readFileSync(path.join(tmpDir, rel), 'utf8');
      const isEn = rel.startsWith('en/');
      assert.match(html, new RegExp(`<html lang="${isEn ? 'en-CA' : 'fr-CA'}">`), `${rel} lang`);
      const title = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? '';
      assert.ok(title.length >= 20 && title.length <= 72, `${rel} title length ${title.length} (${title})`);
      const desc = html.match(/<meta name="description" content="([^"]+)">/)?.[1] ?? '';
      assert.ok(desc.length >= 115 && desc.length <= 165, `${rel} description length ${desc.length}`);
      assert.match(html, /<link rel="canonical" href="https:\/\/pharmasoins\.ca\/[^"]*">/, `${rel} canonical`);
      assert.match(html, /<link rel="alternate" hreflang="fr-CA" href="https:\/\/pharmasoins\.ca\/[^"]*">/, `${rel} fr-CA hreflang`);
      assert.match(html, /<link rel="alternate" hreflang="en-CA" href="https:\/\/pharmasoins\.ca\/en\/[^"]*">/, `${rel} en-CA hreflang`);
      assert.match(html, /<link rel="alternate" hreflang="x-default" href="https:\/\/pharmasoins\.ca\/[^"]*">/, `${rel} x-default hreflang`);

      // Strict CSP / Trusted Types safety: zero inline executable scripts, zero inline event handlers, zero raw emails outside email_off.
      assert.doesNotMatch(html, /<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i, `${rel} no inline executable JS`);
      assert.doesNotMatch(html, /\son[a-z]+=/i, `${rel} no inline event handlers`);
      const unprotected = html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '');
      assert.doesNotMatch(unprotected, /@pharmasoins\.ca/, `${rel} wraps emails in email_off`);

      // Valid JSON-LD.
      const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      assert.equal(ldMatches.length, 1, `${rel} one JSON-LD block`);
      const parsed = JSON.parse(ldMatches[0][1]);
      assert.equal(parsed['@context'], 'https://schema.org');

      // Clinical condition guides must include 911, 811, provenance label, and omit prescription dosing tables.
      if ((rel.startsWith('soins/') || rel.startsWith('en/care/')) && !rel.endsWith('index.html')) {
        assert.match(html, /href="tel:911"/, `${rel} includes 911 emergency link`);
        assert.match(html, /href="tel:811"/, `${rel} includes 811 Info-Santé link`);
        assert.match(html, /automatically curated; not human verified/, `${rel} preserves provenance label`);
        assert.doesNotMatch(html, /100 mg PO BID|50 mg\/kg\/jour|500 mg PO BID|therapeuticOptions/i, `${rel} omits Rx dosing regimens from public consumer pages`);
      }
    }

    // Verify generated multilingual sitemap has all unique canonical URLs with xhtml hreflang links.
    const expectedTotal = (5 * 2) + 3 + 2 + (expectedConditions * 2);
    const builtSitemap = fsSync.readFileSync(path.join(tmpDir, 'sitemap.xml'), 'utf8');
    const locs = [...builtSitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.equal(locs.length, expectedTotal, `expected ${expectedTotal} bilingual canonical URLs in dist/sitemap.xml, got ${locs.length}`);
    assert.equal(new Set(locs).size, expectedTotal, 'all sitemap URLs must be unique');
    assert.match(builtSitemap, /xhtml:link rel="alternate" hreflang="en-CA"/);
  } finally {
    fsSync.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enterprise hero copy and internal compliance docs remain consistent without contradictions', async () => {
  const [proHtml, faqHtml, condHtml, langJs, efvpMd, securityMd, llmsTxt] = await Promise.all([
    readSite('professionnel.html'),
    readSite('faq.html'),
    readSite('conditions.html'),
    readSite('site-lang.js'),
    readRoot('docs/vendor-efvp-checklist.md'),
    readRoot('SECURITY.md'),
    readSite('llms.txt'),
  ]);

  assert.doesNotMatch(proHtml, /sans mot de passe obligatoire|ou OneDrive/i, 'professionnel.html avoids enterprise red-flag copy');
  assert.doesNotMatch(faqHtml, /ni mot de passe obligatoire|ou OneDrive/i, 'faq.html avoids enterprise red-flag copy');
  assert.doesNotMatch(langJs, /no mandatory password|or OneDrive/i, 'site-lang.js avoids enterprise red-flag copy');
  assert.doesNotMatch(condHtml, /NIP à 6 chiffres/i, 'conditions.html removes outdated 6-digit PIN reference');
  assert.match(condHtml, /code d’accès aléatoire Base32 de 12 caractères/);
  assert.match(efvpMd, /local nominative staff registry/i, 'vendor-efvp-checklist reconciles local staff registry');
  assert.doesNotMatch(efvpMd, /no in-app staff login accounts/i, 'vendor-efvp-checklist removes contradiction');
  assert.match(securityMd, /realPatientReady: false/, 'SECURITY.md aligns central-relay status with llms.txt');
  assert.match(llmsTxt, /Aucune pharmacie réelle n’est activée pour les patients sur ce site/);
});
