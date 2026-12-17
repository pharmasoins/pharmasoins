// Production copy audit: no development-environment wording, Cloudflare-safe email addresses,
// one empty-state message, and consistent page titles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = fileURLToPath(new URL('../site/', import.meta.url));
const read = (name) => fs.readFile(path.join(siteDir, name), 'utf8');
const siteFiles = async (pattern) => (await fs.readdir(siteDir)).filter((name) => pattern.test(name));

test('public copy never exposes development-environment wording', async () => {
  for (const name of await siteFiles(/\.(?:html|js|txt)$/)) {
    const text = await read(name);
    assert.doesNotMatch(text, /dans cet environnement|in this environment/, name);
  }

  const inscription = await read('inscription.html');
  assert.match(inscription, /L’inscription en ligne des pharmacies n’est pas encore ouverte\./);
  const connexion = await read('connexion.html');
  assert.match(connexion, /La connexion pharmacie en ligne n’est pas encore ouverte\./);

  const lang = await read('site-lang.js');
  assert.match(lang, /closed: 'Online pharmacy registration is not open yet\.'/);
  assert.match(lang, /closed: 'Online pharmacy sign-in is not open yet\.'/);

  const documents = await read('documents.html');
  assert.match(documents, /envoi facultatif d’un lien direct vers le formulaire par message texte \(SMS\)[\s\S]*zéro renseignement clinique/);
  assert.match(documents, /Aucune donnée patient réelle n’est conservée sur les serveurs de pharmasoins\.ca/);

  const llms = await read('llms.txt');
  assert.match(llms, /Aucune pharmacie réelle n’est activée pour les patients sur ce site/);
});

test('every public email address sits inside a Cloudflare email_off block', async () => {
  for (const name of await siteFiles(/\.html$/)) {
    const html = await read(name);
    assert.equal((html.match(/<!--email_off-->/g) ?? []).length,
      (html.match(/<!--\/email_off-->/g) ?? []).length, `${name} has balanced email_off markers`);
    const unprotected = html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '');
    assert.doesNotMatch(unprotected, /@pharmasoins\.ca/, `${name} leaves an email address unprotected`);
  }
  for (const name of ['index.html', 'documents.html', 'don.html', 'conditions.html', 'contrat-art77.html']) {
    assert.match(await read(name), /<!--email_off-->[\s\S]*@pharmasoins\.ca[\s\S]*?<!--\/email_off-->/, name);
  }
});

test('/demandes shows the empty-state message once and keeps the non-empty state clean', async () => {
  const script = await read('demandes.js');
  assert.match(script, /\$\('empty-message'\)\.textContent = copy\.emptyTwo;/);
  assert.doesNotMatch(script, /\$\('message'\)\.textContent[^\n]*copy\.emptyTwo/);
  assert.match(script, /\$\('empty-state'\)\.hidden = hasDraft \|\| sent > 0;/);
});

test('page titles use one descriptive order and separator', async () => {
  assert.match(await read('remise.html'), /<title>Demande de consultation — Pharmasoins<\/title>/);
  assert.match(await read('invitation.html'), /<title>Formulaire de consultation — Pharmasoins<\/title>/);
  assert.match(await read('formulaire.html'), /<title>Demande de consultation — Pharmasoins<\/title>/);

  const handoff = await read('consultation-handoff.js');
  assert.match(handoff, /document\.title = text\(\)\.title \+ ' — Pharmasoins';/);
  assert.doesNotMatch(handoff, /Pharmasoins - /);

  const intake = await read('intake.js');
  assert.match(intake, /document\.title = handoffCopy\(state\.locale\)\.title \+ ' — Pharmasoins';/);
  assert.match(intake, /document\.title = copy\.title \+ ' — Pharmasoins';/);
  assert.doesNotMatch(intake, /'Pharmasoins — ' \+/);

  const remise = await read('remise.js');
  assert.match(remise, /document\.title = copy\.title \+ ' — Pharmasoins';/);
});
