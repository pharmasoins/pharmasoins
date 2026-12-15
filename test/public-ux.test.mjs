import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RelayStore } from '../relay/store.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { approveKeyWithRegistration } from './helpers/relay-registration-fixture.mjs';

const site = (name) => fs.readFile(new URL(`../site/${name}`, import.meta.url), 'utf8');

test('public navigation keeps a way home and no retired writer or Reclamacie surface', async () => {
  for (const name of ['index.html', 'patient.html', 'professionnel.html', 'documents.html']) {
    const html = await site(name);
    assert.match(html, /href="\/"/, name);
    assert.doesNotMatch(html, /href="\/writer|Dépôt de sources|Réclamacie|reclamacie/i, name);
  }
  await assert.rejects(fs.access(new URL('../site/writer.html', import.meta.url)));
  await assert.rejects(fs.access(new URL('../site/writer.js', import.meta.url)));
  const professional = await site('professionnel.html');
  assert.match(professional, /id="open-workspace-link" href="\/tableau"/);
  // The local workspace is served by each pharmacy, never by the central Pages site.
  assert.doesNotMatch(professional, /href="\/consultation\/(?:staff|equipe)"|href="\/collecte\//);
  assert.doesNotMatch(professional, /Groupes de travail/);
});

test('staff language is fr/en only, defaults to French and lives in settings', async () => {
  const local = await site('../clinical/public/consultation/staff.html');
  assert.doesNotMatch(local, /<select id="language" class="language-select"><\/select>\s*<div class="sync-status"/);
  assert.match(local, /<dialog id="settings-dialog"[\s\S]*id="language"[\s\S]*<\/dialog>/);
  assert.doesNotMatch(local, /id="nav-resources"|id="resources-panel"/);
  assert.match(local, /id="booking-panel"[\s\S]*id="booking-blocks"/);
  assert.match(local, /id="settings-language"/);
  const workspace = await site('../clinical/public/consultation/staff.js');
  assert.match(workspace, /LOCALES\.filter\(\(code\) => code === 'fr' \|\| code === 'en'\)/);
  assert.match(workspace, /consultations\/\$\{current\.consultation\.id\}\/book/);
  // The central page is discovery/redirect only: it has no credential field, no workspace and no
  // local workspace script.
  const central = await site('equipe.html');
  assert.doesNotMatch(central, /type="password"|id="login-panel"|id="workspace"/);
  assert.match(central, /src="\/staff-discovery\.js\?v=[\w-]+"/);
  assert.match(central, /staff-origins/);
});

test('patient intake has a directory list, a prior-file gate, staged form and a stepped timeline', async () => {
  const html = await site('formulaire.html');
  assert.match(html, /id="search"/);
  assert.doesNotMatch(html, /id="phone"/);
  assert.match(html, /id="view-prior"[\s\S]*name="prior-file"[\s\S]*value="yes"[\s\S]*value="no"[\s\S]*value="unsure"/);
  assert.match(html, /id="stage-review"[\s\S]*id="review-summary"/);
  assert.match(html, /id="tracking-timeline"/);
  assert.doesNotMatch(html, /id="tracking-safety"|id="non-urgent-notice"/, 'the 911/811 notice lives only on /patient');
  assert.doesNotMatch(html, /trackingIntro/);
  const script = await site('intake.js');
  assert.match(script, /query = \$\('search'\)\.value\.trim\(\)/);
  assert.match(script, /\/relay\/v1\/directory\?q=/);
  assert.match(script, /priorFile/);
  assert.doesNotMatch(script, /key-code|keyInputLabel|keyVerifyButton/, 'the public manual key code is removed, not hidden');
  assert.match(script, /requestDirectoryKey/, 'the approved directory-trust self-start requests the connector token');
  assert.doesNotMatch(script, /console\.(?:log|error|warn)\(/);
  assert.match(script, /function scheduleTrackingPoll\(\)/);
  assert.match(script, /nextStatusPollDelayMs\(/);
});

test('pharmacy workspace entry and registration are discoverable from the professional and staff pages', async () => {
  const professional = await site('professionnel.html');
  assert.match(professional, /id="open-workspace-link" href="\/tableau"/);
  assert.match(professional, /href="\/"/, 'professional page keeps a home path');
  const staffHtml = await site('equipe.html');
  assert.match(staffHtml, /id="register-link" href="\/inscription"/);
  const localStaff = await site('../clinical/public/consultation/staff.html');
  assert.match(localStaff, /id="register-link" href="\/inscription"/);
  const register = await site('inscription.html');
  assert.match(register, /id="register-form"/);
  assert.match(register, /id="r-email"/);
  assert.match(register, /id="register-email-sent"/);
  assert.match(register, /Mode local simulé/);
  assert.match(register, /class="skip" href="#main"/);
  assert.match(register, /href="\/"/, 'registration page has a home path');
  assert.match(register, /href="\/connexion"/, 'registration page links to pharmacy sign-in');
});

test('llms.txt is valid UTF-8 and describes the current accountless plus central staff reality', async () => {
  const bytes = await fs.readFile(new URL('../site/llms.txt', import.meta.url));
  const text = bytes.toString('utf8');
  assert.equal(Buffer.byteLength(text, 'utf8'), bytes.length);
  assert.doesNotMatch(text, /\uFFFD|\u00C3\u00A9/);
  assert.match(text, /professionnel/);
  assert.match(text, /demande de consultation sans compte/);
  assert.doesNotMatch(text, /\/writer|Dépôt propriétaire|Réclamacie/);
});

test('the public directory lists only active, verified, key-published pharmacies', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'public-directory-'));
  const databaseFile = path.join(dir, 'relay.sqlite');
  const store = new RelayStore(databaseFile);
  try {
    const base = { address: '1 rue Fictive', city: 'Montréal', postalCode: '', phone: '5145550100', timezone: 'America/Toronto' };
    store.upsertPharmacy({ ...base, id: 'visible', name: 'Environnement de présentation', active: true, verifiedAt: '2026-11-16T00:00:00.000Z' });
    store.upsertPharmacy({ ...base, id: 'unverified', name: 'Unverified pharmacy', active: true, verifiedAt: null });
    store.upsertPharmacy({ ...base, id: 'inactive', name: 'Inactive pharmacy', active: false, verifiedAt: '2026-11-16T00:00:00.000Z' });
    store.insertConnector({ id: 'connector-visible', pharmacyId: 'visible', secretHash: 'a'.repeat(64) });
    store.publishKey({ connectorId: 'connector-visible', keyId: 'a'.repeat(32), publicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } });
    approveKeyWithRegistration(store, {
      pharmacyId: 'visible', connectorId: 'connector-visible', keyId: 'a'.repeat(32),
    });
    const { app, stop } = createRelayApp({
      config: { databaseFile, publicOrigin: 'https://relay.example', limits: {} },
      store,
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      const all = await (await fetch(`${origin}/relay/v1/directory`)).json();
      assert.deepEqual(all.pharmacies.map((pharmacy) => pharmacy.id), ['visible']);
      const search = await (await fetch(`${origin}/relay/v1/directory?q=pr%C3%A9sentation`)).json();
      assert.deepEqual(search.pharmacies.map((pharmacy) => pharmacy.id), ['visible']);
      const phone = await (await fetch(`${origin}/relay/v1/directory?phone=5145550100`)).json();
      assert.deepEqual(phone.pharmacies.map((pharmacy) => pharmacy.id), ['visible']);
      assert.equal(listForbidden(all, 'unverified'), true);
      assert.equal(listForbidden(all, 'inactive'), true);
      assert.equal(all.pharmacies[0].hasOwnProperty('content'), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      stop();
    }
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function listForbidden(payload, id) {
  return !payload.pharmacies.some((pharmacy) => pharmacy.id === id);
}

test('the hosted demo staff origin states its synthetic and hosted-TLS limits', async () => {
  const html = await site('demo-origin.html');
  assert.match(html, /Espace du personnel de la pharmacie/);
  assert.match(html, /Pharmacie Pharmasoins/);
  assert.match(html, /Cloudflare Tunnel/);
  assert.match(html, /pas sur un serveur de pharmacie/i);
  assert.match(html, /base SQLite locale/i);
  assert.match(html, /href="\/consultation\/equipe"/);
  assert.doesNotMatch(html, /type="password"|recovery|reset code|demo\.staff/i);
});
