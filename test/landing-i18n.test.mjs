import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { SITE_PAGE_EN } from '../site/site-lang.js';

const MAIN_PAGES = [
  'index.html', 'patient.html', 'professionnel.html',
  'documents.html', 'don.html', 'connexion.html', 'inscription.html',
  'tableau.html', 'conditions.html',
];

test('landing page keeps updated tags, concise QR copy, history benefit, and header FR/EN toggle', async () => {
  const html = await fs.readFile(new URL('../site/index.html', import.meta.url), 'utf8');

  const patientCard = html.match(/<a id="patient"[\s\S]*?<\/a>/)[0];
  assert.match(patientCard, />Formulaire</);
  assert.doesNotMatch(patientCard, />Sans compte</);

  const proCard = html.match(/<a id="professionnel"[\s\S]*?<\/a>/)[0];
  assert.match(proCard, />Tableau de bord</);
  assert.doesNotMatch(proCard, /Équipes du Québec/);

  assert.match(html, /Un code QR encrypté transmet votre formulaire à la pharmacie de votre choix/);
  assert.doesNotMatch(html, /Un code QR temporaire permet de transmettre le résumé structuré/);

  assert.match(html, /Vos réponses restent sur votre appareil/);
  assert.match(html, /Données encryptées et locales/);
  assert.match(html, /<a href="\/don\.html">Don<\/a>/);
  assert.doesNotMatch(html, /sans appel inutile|de bout en bout/);

  assert.match(html, /id="site-lang-toggle"/);
  assert.doesNotMatch(html, /<select id="lang"/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.match(html, /src="\/site-lang\.js\?v=[^"]+"/);
  assert.doesNotMatch(html, /href="\/agent\.html"/);
  assert.match(html, /Conçu par un pharmacien communautaire/);
  assert.match(html, /Pensé pour les officines du Québec et les activités encadrées par les Projets de Loi 31, 41 et 67\./);
  assert.match(html, /Code transparent sous licence GNU GPLv3, auditable et ouvert au grand public sur GitHub\./);
});

test('all main pages expose the shared FR/EN toggle while patient form keeps 8-language support', async () => {
  for (const name of MAIN_PAGES) {
    const html = await fs.readFile(new URL(`../site/${name}`, import.meta.url), 'utf8');
    assert.match(html, /id="site-lang-toggle"/, `${name} missing #site-lang-toggle`);
    if (name !== 'don.html') {
      assert.match(html, /src="\/site-lang\.js\?v=[^"]+"/, `${name} missing site-lang.js`);
    }
  }
  const documents = await fs.readFile(new URL('../site/documents.html', import.meta.url), 'utf8');
  const docExecScripts = [...documents.matchAll(/<script\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => !/type="application\/ld\+json"/i.test(tag));
  assert.equal(docExecScripts.length, 2, 'documents.html keeps only theme.js and site-lang.js as executable scripts');

  const formHtml = await fs.readFile(new URL('../site/formulaire.html', import.meta.url), 'utf8');
  assert.match(formHtml, /<select id="lang"/);
  assert.doesNotMatch(formHtml, /id="site-lang-toggle"/);
});

test('site-lang.js defines English translations for landing keys without technical jargon on home', async () => {
  const html = await fs.readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  const keys = new Set([
    ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n-aria-label="([^"]+)"/g)].map((m) => m[1]),
  ]);

  for (const key of keys) {
    const val = SITE_PAGE_EN.landing[key] ?? SITE_PAGE_EN.shared[key];
    assert.equal(typeof val, 'string', `missing EN key ${key}`);
    assert.ok(val.trim().length > 0, `empty EN key ${key}`);
  }
  const homeEnText = Object.values(SITE_PAGE_EN.landing).join(' ');
  assert.doesNotMatch(homeEnText, /\b(?:MCP|graphe)\b/i);
});

test('professionnel.html language toggle matches current DOM hooks without stale #technical-heading', async () => {
  const proHtml = await fs.readFile(new URL('../site/professionnel.html', import.meta.url), 'utf8');
  const langJs = await fs.readFile(new URL('../site/site-lang.js', import.meta.url), 'utf8');
  assert.match(proHtml, /id="open-workspace-link" href="\/tableau"/);
  assert.match(proHtml, /id="apercu-tableau"/);
  assert.match(proHtml, /id="espace"/);
  assert.match(proHtml, /id="communaute-github"/);
  assert.doesNotMatch(langJs, /getElementById\('technical-heading'\)/);
  assert.equal(typeof SITE_PAGE_EN.professionnel.openWorkspace, 'string');
  assert.equal(typeof SITE_PAGE_EN.professionnel.teamSpace, 'string');
  assert.equal(typeof SITE_PAGE_EN.professionnel.commHeading, 'string');
  assert.equal(typeof SITE_PAGE_EN.patient.examplesHeading, 'string');
});
