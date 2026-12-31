import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { ALLOWED_HOSTS } from '../scripts/intake.mjs';

const site = await fs.readFile(new URL('../site/site.js', import.meta.url), 'utf8');
function element(value = '') {
  return { value, textContent: '', hidden: false, disabled: false, required: false, files: [], type: 'password', checked: true,
    handlers: {}, addEventListener(name, handler) { this.handlers[name] = handler; },
    setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {} }, reportValidity: () => true };
}
function fixture() {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  return { get, document: { getElementById: get, querySelector: (id) => get(id.slice(1)), querySelectorAll: () => [] } };
}

test('base facts render aggregates without echoing operational content or claiming clinical readiness', async () => {
  const { get, document } = fixture();
  vm.runInNewContext(site, { document, navigator: {}, Intl, Date, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ officialDocuments: 3, sourceSegments: 9, candidateCount: 2, proposals: 1,
      sharedClinicalReady: true, sourceVersion: 2, updatedAt: '2026-10-29T12:00:00Z',
      pipeline: { status: 'failed', lastCompletedAt: '2026-10-29T12:00:00Z', criticalStages: 1, degradedStages: 1, totalStages: 5, error: 'PRIVATE patient.pdf' },
      reviewedCoverage: { status: 'reported', total: 10, unknown: 8, reviewed: 2 }, independentSourceNeeds: 1 }) }) });
  await new Promise(setImmediate);
  assert.equal(get('base-version').textContent, 'Version 2');
  assert.equal(get('pipeline-stages').textContent, '1 étape en échec sur 5 · 1 étape dégradée');
  assert.match(get('pipeline-date').textContent, /Cycle en échec/);
  assert.equal(get('coverage-unknown').textContent, '8 / 10');
  assert.equal(get('independent-needs').textContent, '1');
  assert.doesNotMatch(get('status-message').textContent, /prête|validés/);
  assert.doesNotMatch(get('pipeline-date').textContent, /PRIVATE|patient/);
  // Technical inventory and #references blocks were removed from professionnel.html; it keeps clinical/billing honesty.
  const html = await fs.readFile(new URL('../site/professionnel.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /Pour les équipes techniques|État documentaire de la base|site\.js|id="references"/);
  assert.match(html, /ne calcule aucun montant et ne transmet aucune demande à la Régie de l’assurance maladie du Québec \(RAMQ\)/);
  const docs = await fs.readFile(new URL('../site/documents.html', import.meta.url), 'utf8');
  assert.match(docs, /ne détecte pas les actes facturables/);
});

test('pipeline aggregates distinguish critical from degraded and do not render an incomplete old shape', async () => {
  const { get, document } = fixture();
  vm.runInNewContext(site, { document, navigator: {}, Intl, Date, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ officialDocuments: 1, sourceSegments: 1, candidateCount: 0, proposals: 0,
      sharedClinicalReady: false, updatedAt: '2026-10-29T12:00:00Z',
      pipeline: { status: 'degraded', lastCompletedAt: '2026-10-29T12:00:00Z', criticalStages: 0, degradedStages: 2, totalStages: 6 } }) }) });
  await new Promise(setImmediate);
  assert.equal(get('pipeline-stages').textContent, '0 étape en échec sur 6 · 2 étapes dégradées');
  assert.match(get('pipeline-date').textContent, /Cycle dégradé/);
  const legacy = fixture();
  vm.runInNewContext(site, { document: legacy.document, navigator: {}, Intl, Date, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ officialDocuments: 1, sourceSegments: 1, candidateCount: 0, proposals: 0,
      sharedClinicalReady: false, updatedAt: '2026-10-29T12:00:00Z',
      pipeline: { status: 'completed', lastCompletedAt: '2026-10-29T12:00:00Z', degradedStages: 0, totalStages: 6 } }) }) });
  await new Promise(setImmediate);
  assert.equal(legacy.get('pipeline-stages').textContent, '');
  assert.doesNotMatch(legacy.get('pipeline-date').textContent, /Cycle (?:terminé|dégradé|en échec)/);
});

test('status only renders genuine nonnegative aggregate counts, never upgrades clinical coverage', async () => {
  const { get, document } = fixture();
  vm.runInNewContext(site, { document, navigator: {}, Intl, Date, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ officialDocuments: 12, sourceSegments: 30, candidateCount: 7, proposals: 3, sharedClinicalReady: false, updatedAt: '2026-10-29T12:00:00Z' }) }) });
  await new Promise(setImmediate);
  assert.equal(get('count-documents').textContent, '12');
  assert.match(get('status-message').textContent, /La disponibilité documentaire ne démontre pas une préparation à l’usage clinique/);
  assert.match(get('status-message').textContent, /pharmacien doit en évaluer l’applicabilité/);
  assert.doesNotMatch(get('status-message').textContent, /Aucune référence|encore vide|aucune preuve/i);
  assert.match(get('status-date').textContent, /heure du Québec/);
});

test('unavailable and malformed status leave totals unknown', async () => {
  for (const response of [{ ok: false }, { ok: true, json: async () => ({ officialDocuments: -1 }) }]) {
    const { get, document } = fixture();
    get('count-documents').textContent = '—';
    vm.runInNewContext(site, { document, navigator: {}, Intl, Date, AbortSignal, fetch: async () => response });
    await new Promise(setImmediate);
    assert.equal(get('count-documents').textContent, '—');
    assert.match(get('status-message').textContent, /Aucun total/);
  }
});

test('public pages retain review boundaries without exposing private paths or unrelated graphs', async () => {
  for (const name of ['index', 'patient', 'professionnel', 'agent', 'documents']) {
    const html = await fs.readFile(new URL(`../site/${name}.html`, import.meta.url), 'utf8');
    assert.match(html, /lang="fr-CA"/);
    assert.doesNotMatch(html, /\/home\/miniclaw|trac-marketing|OriginTrail/);
    assert.doesNotMatch(html, /(?:src|href)="https?:\/\/[^\"]+\.(?:js|css|woff)/);
    const ids = [...html.matchAll(/\bid="([^\"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length);
  }
  const html = await fs.readFile(new URL('../site/agent.html', import.meta.url), 'utf8');
  const professional = await fs.readFile(new URL('../site/professionnel.html', import.meta.url), 'utf8');
  assert.match(html, /contextGraphId vaut exactement pharmasoins/);
  assert.match(html, /Accès sur invitation en lecture seule[\s\S]*OAuth 2\.1[\s\S]*github\.com\/pharmasoins\/pharmasoins/);
  assert.doesNotMatch(html, /sans jeton requis|aucun jeton requis/i);
  assert.match(html, /list_topics[\s\S]*search_catalog[\s\S]*get_document[\s\S]*search_products/);
  assert.match(html, /assurance qualité automatisée[\s\S]*vérification par un pharmacien requise au moment de l’intervention/);
  assert.match(html, /search_evidence puis get_evidence/);
  assert.match(html, /graphe est vide ou inaccessible/);
  assert.doesNotMatch(professional, /Réclamacie|reclamacie/i);
  assert.match(html, /Authorization: Bearer/);
  assert.match(professional, /ne calcule aucun montant et ne transmet aucune demande à la Régie de l’assurance maladie du Québec \(RAMQ\)/);
  assert.match(html, /Une révision humaine individuelle, lorsqu’elle existe, est distincte et liée au contenu exact/);
});

test('public copy keeps clinical limits honest without the retired writer or Reclamacie branding', async () => {
  const read = (name) => fs.readFile(new URL(`../site/${name}.html`, import.meta.url), 'utf8');
  const [patient, documents, professionnel] = await Promise.all([read('patient'), read('documents'), read('professionnel')]);
  assert.match(documents, /ce site ne fournit pas de conseil clinique personnalisé/);
  assert.doesNotMatch(patient, /conseil/i);
  assert.match(patient, /Remplissez le formulaire en quelques minutes/);
  assert.match(patient, /Préparez votre consultation/);
  assert.doesNotMatch(patient, /Familiprix|727-8967|view=signin/);
  assert.match(professionnel, /jugement clinique[\s\S]*activité professionnelle[\s\S]*critères de couverture[\s\S]*suivi administratif/);
  for (const html of [patient, documents, professionnel]) {
    assert.doesNotMatch(html, /href="\/writer|Dépôt de sources|Réclamacie|reclamacie/i);
  }
});

test('public branding is Pharmasoins on pharmasoins.ca while the clinical graph id stays aipharmagent', async () => {
  const read = (name) => fs.readFile(new URL(`../site/${name}`, import.meta.url), 'utf8');
  const pages = ['index', 'patient', 'professionnel', 'agent', 'documents', 'demo-origin', 'formulaire', 'equipe', 'inscription', 'invitation', 'patient-demo'];
  for (const name of pages) {
    const html = await read(`${name}.html`);
    assert.doesNotMatch(html, /AI PharmAgent/, name);
    assert.doesNotMatch(html, /https:\/\/aipharmagent\.com/, name);
  }
  const agent = await read('agent.html');
  assert.match(agent, /https:\/\/pharmasoins\.ca\/mcp/);
  assert.match(agent, /contextGraphId vaut exactement pharmasoins/);
  const instructions = await read('llms.txt');
  assert.match(instructions, /^# Pharmasoins/);
  assert.match(instructions, /https:\/\/pharmasoins\.ca\/mcp/);
  assert.match(instructions, /Graphe attendu : pharmasoins/);
  assert.match(instructions, /sur invitation uniquement/i);
  assert.match(instructions, /github\.com\/pharmasoins\/pharmasoins\/tree\/main\/protocols/);
  assert.doesNotMatch(instructions, /aucun jeton requis|sans jeton requis|N’inventez ni OAuth/i);
  assert.doesNotMatch(instructions, /AI PharmAgent/);
  const intakeScript = await read('intake.js');
  assert.match(intakeScript, /new Notification\('Pharmasoins'/);
  assert.match(intakeScript, /@pharmasoins\.ca`/);
  // Local storage keys stay unchanged so an in-progress form survives the rename.
  assert.match(intakeScript, /const TRACKING_KEY = 'aipharmagent\.tracking'/);
});

test('the privacy notice names Pharmasoins and its privacy contact without attributing the project to a pharmacy', async () => {
  const documents = await fs.readFile(new URL('../site/documents.html', import.meta.url), 'utf8');
  assert.match(documents, /Responsable de la protection des renseignements personnels \(RPRP\) — Pharmacien/);
  assert.match(documents, /confidentialite@pharmasoins\.ca/);
  assert.match(documents, /N’envoyez jamais de renseignements de santé[^<]*par courriel/);
  assert.match(documents, /ne se déclare pas conforme à la Loi 25 ou à la LRSSS/);
  assert.match(documents, /hébergés directement à Montréal, Québec/);
  assert.doesNotMatch(documents, /ni hébergé au Québec/);
  // The project is not owned or operated by a participating pharmacy; the old operator/contact block
  // must not return as the project's privacy contact.
  assert.doesNotMatch(documents, /Familiprix Florence Le Inc\., 2500 Rue Jean-Talon E/);
  assert.doesNotMatch(documents, /514-727-8967/);
  // Local-first pharmacy vault architecture and privacy notices replace legacy relay contact forms.
  assert.match(documents, /Dossier local partagé de la pharmacie et sauvegardes/);
  assert.doesNotMatch(documents, /Resend|coffre/i);
  assert.match(documents, /Compte et accès local de la pharmacie/);
  assert.match(documents, /envoi SMS hébergé partagé sont <strong>désactivés<\/strong>[\s\S]*zéro renseignement clinique/);
  assert.match(documents, /hébergement privé avec relais optionnel/);
  assert.match(documents, /ps_consultation_draft_v1/);
  assert.doesNotMatch(documents, /certification (?:Loi 25|LRSSS)/);
});

test('agent workflow keeps patient documents outside the knowledge service and bounds clinical actions', async () => {
  const html = await fs.readFile(new URL('../site/agent.html', import.meta.url), 'utf8');
  const prompt = html.match(/<textarea id="prompt"[^>]*>([\s\S]*?)<\/textarea>/)[1];
  const instructions = await fs.readFile(new URL('../site/llms.txt', import.meta.url), 'utf8');
  assert.match(prompt, /llms\.txt/);
  assert.match(prompt, /aucune donnée patient dans les outils MCP ou le Web/);
  assert.match(prompt, /contextGraphId vaut exactement pharmasoins; sinon, arrête/);
  assert.match(prompt, /N’écris ni dans le graphe ni dans un dossier/);
  assert.match(prompt, /validation du pharmacien/);
  assert.match(html, /\(OCR\) relèvent d’une plateforme séparément autorisée/);
  assert.match(html, /aucun accès ne doit être présumé/);
  for (const text of [instructions]) {
    assert.match(text, /plateforme autorisée/);
    assert.match(text, /n’as pas accès à son contenu|n’avez pas accès à son contenu/);
    assert.match(text, /OCR/);
    assert.match(text, /validation du pharmacien/);
    assert.match(text, /date du service/);
    assert.match(text, /réclamation transmise ou payée sans confirmation/);
    assert.match(text, /connecteur d’agenda autorisé/);
    assert.match(text, /confirmation explicite avant toute écriture/);
    assert.match(text, /Jamais au graphe/);
    assert.match(text, /réglages sécurisés/);
  }
  assert.match(html, /site\.js\?v=20261225-ux12/);
  assert.match(html, /styles\.css\?v=20261231-don1/);
});

test('home offers patient and pharmacist choices on the same lane and keeps the status inventory on the professional page', async () => {
  const read = (name) => fs.readFile(new URL(`../site/${name}.html`, import.meta.url), 'utf8');
  const [index, patient, professionnel, agent] = await Promise.all([read('index'), read('patient'), read('professionnel'), read('agent')]);
  assert.match(index, /<h1[^>]*>La pharmacie,<br><span>adaptée à vos besoins\.<\/span><\/h1>/);
  assert.doesNotMatch(index, /en construction|Instructions complètes · llms\.txt|Pour les équipes/i);
  const entrances = index.match(/<nav class="entrances"[\s\S]*?<\/nav>/)[0];
  const choices = [...entrances.matchAll(/<a id="([a-z]+)" href="\/([a-z]+)">/g)].map(([, id, page]) => `${id}:${page}`);
  assert.deepEqual(choices, ['patient:formulaire', 'professionnel:professionnel']);
  assert.doesNotMatch(entrances, /id="agent"|Outils techniques|\bMCP\b|graphe/i);
  assert.match(entrances, /href="\/professionnel">[\s\S]*<strong>Pharmacien<\/strong>[\s\S]*Ouvrir l’espace pharmacien/);
  const header = index.match(/<header class="bar">[\s\S]*?<\/header>/)[0];
  assert.match(header, /href="\/professionnel">Pharmacien<\/a>/);
  assert.doesNotMatch(header, /href="\/agent\.html"|Outils techniques/);
  const footer = index.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)[0];
  assert.doesNotMatch(footer, /Pour les agents/);
  for (const href of ['/#a-propos', '/documents', '/documents#confidentialite', '/conditions', 'https://github.com/pharmasoins/pharmasoins']) {
    assert.ok(footer.includes(`href="${href}"`), `footer link ${href}`);
  }
  // The landing and professional pages carry no documentary inventory counters.
  assert.doesNotMatch(index, /<details|<table|<textarea|<form|Notre objectif :/);
  for (const id of ['status-date', 'status-message', 'count-documents', 'count-segments', 'count-candidates',
    'count-proposals', 'base-version', 'pipeline-date', 'pipeline-stages', 'coverage-unknown', 'independent-needs']) {
    assert.doesNotMatch(index, new RegExp(`id="${id}"`), id);
    assert.doesNotMatch(professionnel, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(professionnel, /Pour les équipes techniques|État documentaire de la base/);
  // Public audience pages reach each other, /documents.html and home, omit /agent.html, and keep the skip link.
  const documentsHtml = await read('documents');
  for (const [name, html] of Object.entries({ index, patient, professionnel, documents: documentsHtml })) {
    assert.match(html, /<a class="skip" href="#main"/, name);
    assert.match(html, /href="\/"/, name);
    assert.doesNotMatch(html, /href="\/agent\.html"/, `${name} excludes /agent.html`);
  }
  for (const [name, html] of Object.entries({ patient, professionnel })) {
    for (const target of ['patient', 'professionnel', 'documents']) {
      assert.match(html, new RegExp(`href="/${target}"`), `${name} → ${target}`);
    }
  }
  assert.match(patient, /<h1 id="title">Préparez votre consultation\.<\/h1>/);
  assert.doesNotMatch(patient, /joindre votre pharmacie|Comment joindre|joindre-pharmacie|annuaire/i);
  assert.match(patient, /href="\/formulaire\?lang=fr">Remplir le formulaire/);
  assert.match(patient, /href="\/demandes">Mes demandes/);
  const mainStart = patient.indexOf('<main');
  const ctaPos = patient.indexOf('class="cta-row"');
  const stepsPos = patient.indexOf('class="flow-steps"');
  assert.doesNotMatch(index + patient, /\b(?:essai|essais|fictif|fictifs|démonstration)\b/i);
  const safetyPos = patient.indexOf('class="safety"');
  assert.ok(safetyPos > ctaPos && safetyPos < stepsPos, 'the 911/811 line sits below the buttons and before the steps');
  for (const marker of ['href="tel:911"', 'href="tel:811"', 'option 1']) {
    const at = patient.indexOf(marker, mainStart);
    assert.ok(at > ctaPos && at < stepsPos, marker);
  }
  assert.match(patient, /code QR/i);
  assert.match(patient, /espace de travail/i);
  assert.doesNotMatch(patient, /espace chiffré local/i);
  assert.match(patient, /id="a11y-text-toggle"/);
  const documents = await read('documents');
  assert.match(documents, /<h1 id="title">Préparer sa consultation\. Comprendre ses références\.<\/h1>/);
  assert.equal((documents.match(/class="doc-card"/g) ?? []).length, 3);
  assert.match(documents, /href="#confidentialite"/);
  assert.match(documents, /id="inscription-telephone"/);
  assert.doesNotMatch(patient, /view=signin|Se connecter à un ancien compte patient/);
  assert.doesNotMatch(patient, /patient-demo\.html|Essayer le parcours fictif/);
  assert.doesNotMatch(patient, /Pharmacies disponibles|Pharmacie Pharmasoins|514-555-0142/);
  assert.doesNotMatch(patient, /Familiprix|727-8967/);
  assert.match(patient, /<svg[^>]*class="home-illustration"[^>]*aria-hidden="true"/);
  assert.match(patient, /href="tel:911"/);
  assert.match(patient, /href="tel:811"/);
  assert.doesNotMatch(patient, /<(?:form|input)\b/);
  const demoHtml = await read('patient-demo');
  const demoJs = await fs.readFile(new URL('../site/patient-demo.js', import.meta.url), 'utf8');
  assert.match(demoHtml, /Exemple de parcours — aucune demande envoyée, aucun rendez-vous réel\./);
  assert.match(demoHtml, /connect-src 'none'/);
  assert.match(demoHtml, /form-action 'none'/);
  assert.doesNotMatch(demoHtml, /<(?:form|input)\b|contenteditable/i);
  assert.doesNotMatch(demoJs, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|sendBeacon)\b/);
  // The professional entry point opens the local-first pharmacy vault workspace without an account.
  assert.match(professionnel, /id="open-workspace-link" href="\/tableau">Créer ou ouvrir mon dossier pharmacie</);
  assert.doesNotMatch(professionnel, /href="\/equipe"/);
  assert.match(professionnel, /Démarrez en 10 secondes/);
  assert.doesNotMatch(professionnel, /L’inscription en ligne n’est pas disponible/);
  assert.doesNotMatch(professionnel, /J’ai déjà un lien d’accès/);
  assert.doesNotMatch(professionnel, /class="button[^"]*" href="\/equipe"/);
  assert.doesNotMatch(professionnel, /href="\/consultation\/(?:staff|equipe)"/);
  assert.doesNotMatch(professionnel, /reclamacie\.com|Réclamacie/i);
  assert.doesNotMatch(professionnel, /essai|fictif|démonstration|synthétique/i);
  // The page's above-fold purpose is the pharmacist workspace, not the source inventory.
  assert.match(professionnel, /<h1 id="title">Espace pharmacie<\/h1>/);
  assert.match(professionnel, /jugement clinique[\s\S]*activité professionnelle[\s\S]*critères de couverture[\s\S]*suivi administratif/);
  assert.match(professionnel, /ne calcule aucun montant et ne transmet aucune demande à la Régie de l’assurance maladie du Québec \(RAMQ\)/);
  assert.doesNotMatch(professionnel, /Votre espace de travail pharmacien|appuyez vos décisions cliniques et vos réclamations/);
  assert.doesNotMatch(professionnel, /<h1[^>]*>Les sources professionnelles/);
  assert.doesNotMatch(professionnel, /Groupes de travail/);
  assert.doesNotMatch(professionnel, /id="references"/);
  assert.doesNotMatch(professionnel, /href="\/collecte\/"/);
  assert.match(professionnel, /Démarrez en 10 secondes/);
  assert.match(professionnel, /Partagez le code QR/);
  assert.match(professionnel, /Recevez, documentez et planifiez/);
  assert.match(professionnel, /id="pro-demo-mode-link" href="\/tableau\?demo=1"/);
  assert.match(professionnel, /id="espace-ramq-note"/);
  assert.match(professionnel, /id="apercu-tableau"/);
  assert.match(professionnel, /id="avantages-pharmacie"/);
  for (const shot of ['/img/dashboard-queue.png', '/img/dashboard-dossier.png', '/img/dashboard-vaccination.png']) {
    assert.ok(professionnel.includes(`src="${shot}"`), `professionnel missing ${shot}`);
  }
  // Dashboard screenshots open in a lightbox driven by site/pro-lightbox.js.
  assert.match(professionnel, /class="pro-shot-trigger"/);
  assert.match(professionnel, /id="pro-shot-lightbox"/);
  assert.match(professionnel, /src="\/pro-lightbox\.js\?v=/);
  await fs.access(new URL('../site/pro-lightbox.js', import.meta.url));
  assert.match(patient, /id="exemples-patient"/);
  assert.match(professionnel, /id="communaute-github"/);
  assert.match(professionnel, /href="https:\/\/github\.com\/pharmasoins\/pharmasoins"/);
  assert.doesNotMatch(professionnel, /Pour les équipes techniques|État documentaire de la base|\/site\.js/);
  assert.match(agent, /href="\/llms\.txt">Consignes pour votre agent/);
  assert.match(agent, /<dt>Serveur<\/dt>/);
  assert.match(agent, /<textarea id="prompt"[^>]*>[^<]*\(Streamable HTTP\)/);
  for (const match of index.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(index.includes(`id="${match[1]}"`), `Missing anchor ${match[1]}`);
  }
});

test('audience pages carry the current stylesheet and site script versions', async () => {
  const read = (name) => fs.readFile(new URL(`../site/${name}.html`, import.meta.url), 'utf8');
  const pages = await Promise.all(['index', 'patient', 'professionnel', 'agent'].map(async (name) => [name, await read(name)]));
  // professionnel.html and patient.html load the 20261208 a11y revision that ships the
  // enlarged-text toggle styles; the other audience pages remain on their earlier revision.
  const expectedStyles = {
    index: '20261231-don1', patient: '20261231-don1', professionnel: '20261231-don1', agent: '20261231-don1',
  };
  const scripts = new Set();
  for (const [name, html] of pages) {
    assert.equal(html.match(/href="\/styles\.css\?v=([^"]+)"/)[1], expectedStyles[name], `${name} styles version`);
    const script = html.match(/src="\/site\.js\?v=([^"]+)"/);
    if (script) scripts.add(script[1]);
  }
  assert.deepEqual([...scripts], ['20261225-ux12']);
});

test('site script degrades silently on pages without the copy button or the status block', () => {
  let requested = false;
  const bare = { getElementById: () => null, querySelectorAll: () => [] };
  assert.doesNotThrow(() => vm.runInNewContext(site, { document: bare, navigator: {},
    Intl, Date, AbortSignal, fetch: async () => { requested = true; throw new Error('unexpected'); } }));
  assert.equal(requested, false);
});

test('copy controls work with collapsed instructions and expose a manual fallback', async () => {
  for (const fails of [false, true]) {
    const { get, document } = fixture();
    get('prompt').value = 'Safe reader instructions';
    get('copied').hidden = true;
    let copied;
    const panel = { open: false };
    let focused = false;
    let selected = false;
    get('prompt').closest = () => panel;
    get('prompt').focus = () => { focused = true; };
    get('prompt').select = () => { selected = true; };
    vm.runInNewContext(site, { document, Intl, Date, AbortSignal,
      navigator: { clipboard: { writeText: async value => {
        if (fails) throw new Error('Permission denied');
        copied = value;
      } } }, fetch: async () => ({ ok: false }) });
    get('copy').handlers.click();
    await new Promise(setImmediate);
    assert.equal(get('copied').hidden, false);
    if (fails) {
      assert.match(get('copied').textContent, /Sélectionnez le texte/);
      assert.equal(panel.open, true);
      assert.equal(focused, true);
      assert.equal(selected, true);
    }
    else {
      assert.equal(copied, 'Safe reader instructions');
      assert.match(get('copied').textContent, /Aucun jeton/);
    }
  }
});

test('accessible instructions live on the agent page and the retired writer is gone from navigation', async () => {
  const index = await fs.readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  const html = await fs.readFile(new URL('../site/agent.html', import.meta.url), 'utf8');
  assert.match(html, /<main id="main"[^>]*tabindex="-1"/);
  assert.match(html, /<summary id="prompt-label">/);
  assert.match(html, /<textarea id="prompt"[^>]*aria-labelledby="prompt-label"/);
  for (const page of [index, html]) {
    assert.doesNotMatch(page, /href="\/writer|Dépôt de sources/);
  }
  await assert.rejects(fs.access(new URL('../site/writer.html', import.meta.url)));
});

test('relay server exposes every root-level ES module imported by intake, register and connexion', async () => {
  const relayServer = await fs.readFile(new URL('../relay/server.mjs', import.meta.url), 'utf8');
  for (const entry of ['intake.js', 'register.js', 'connexion.js']) {
    const src = await fs.readFile(new URL(`../site/${entry}`, import.meta.url), 'utf8');
    for (const match of src.matchAll(/^import\s+[^;]*?\s+from\s+'\/([^/']+\.js)'/gm)) {
      const asset = match[1];
      await fs.access(new URL(`../site/${asset}`, import.meta.url));
      assert.ok(
        relayServer.includes(`'${asset}'`) || relayServer.includes(`'/${asset}'`),
        `relay/server.mjs must serve /${asset} imported by site/${entry}`,
      );
    }
  }
});
