import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';

const site = new URL('../site/', import.meta.url);
const page = await readFile(new URL('documents.html', site), 'utf8');
const home = await readFile(new URL('index.html', site), 'utf8');
const patient = await readFile(new URL('patient.html', site), 'utf8');
const professional = await readFile(new URL('professionnel.html', site), 'utf8');
const agent = await readFile(new URL('agent.html', site), 'utf8');
const styles = await readFile(new URL('styles.css', site), 'utf8');
const llms = await readFile(new URL('llms.txt', site), 'utf8');
const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');

const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);

test('page d’explication : langue, titre, canonique et structure', () => {
  assert.match(page, /<html lang="fr-CA">/);
  assert.match(page, /<title>Documents \| Pharmasoins<\/title>/);
  assert.match(page, /<link rel="canonical" href="https:\/\/pharmasoins\.ca\/documents">/);
  assert.match(page, /<meta name="description" content="Préparer sa consultation, comprendre les références/);
  assert.equal((page.match(/<h1\b/g) || []).length, 1);
  assert.match(page, /<main id="main"[^>]*tabindex="-1"/);
  assert.match(page, /class="skip" href="#main"/);
  assert.match(page, /<a class="mark" href="\/"/);
  const pageIds = ids(page);
  assert.equal(new Set(pageIds).size, pageIds.length, 'IDs must be unique');
  for (const id of ['main', 'pour-qui', 'questions', 'fonctionnement', 'sources', 'collaboration', 'confidentialite']) {
    assert.ok(pageIds.includes(id), `missing #${id}`);
  }
  for (const [, target] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(pageIds.includes(target), `unresolved #${target}`);
});

test('accueil : entrées d’audience et liens d’explication résolus', () => {
  const pageIds = ids(page);
  const homeIds = ids(home);
  const professionalIds = ids(professional);
  const audience = { 'patient.html': patient, 'professionnel.html': professional, 'agent.html': agent };
  // Every /documents.html#fragment on any public page resolves to an explanation section.
  for (const html of [home, patient, professional, agent]) {
    for (const [, target] of html.matchAll(/href="\/documents\.html#([^"]+)"/g)) assert.ok(pageIds.includes(target), `unresolved /documents.html#${target}`);
  }
  // The landing page keeps only the three choice anchors, so /#patient, /#professionnel and /#agent still resolve.
  for (const [, target] of page.matchAll(/href="\/#([^"]+)"/g)) assert.ok(homeIds.includes(target), `unresolved /#${target}`);
  // A fragment into an audience page resolves on that page.
  for (const [, name, target] of page.matchAll(/href="\/([a-z]+\.html)#([^"]+)"/g)) {
    assert.ok(audience[name] && ids(audience[name]).includes(target), `unresolved /${name}#${target}`);
  }
  assert.match(home, /<a href="\/documents">Documents<\/a>/);
  // The five explanation links left the landing page; their sections all remain, and the audience pages carry the live ones.
  for (const id of ['fonctionnement', 'pour-qui', 'questions', 'collaboration']) assert.ok(pageIds.includes(id), `missing /documents#${id}`);
  assert.match(agent, /href="\/documents(?:\.html)?#fonctionnement"/);
  assert.doesNotMatch(patient, /#pour-qui|À qui s’adresse le projet/);
  for (const id of ['patient', 'professionnel', 'comment-ca-marche', 'pl67', 'a-propos']) assert.ok(homeIds.includes(id), `missing home #${id}`);
  assert.ok(!professionalIds.includes('obsidian'), 'retired professionnel #obsidian must not return');
  assert.match(agent, /https:\/\/pharmasoins\.ca\/mcp/);
  assert.match(agent, /contextGraphId vaut exactement pharmasoins/);
  assert.doesNotMatch(home, /href="\/writer"/);

});

test('statut automatique, vérification humaine et évaluation du pharmacien', () => {
  // The labelling and limit wording stays on agent and documents pages; #references was removed from professionnel.html.
  for (const [name, html] of [['explanation', page], ['agent', agent]]) {
    assert.match(html, /assurance qualité automatisée/, name);
    assert.match(html, /vérification[^<]{0,40}pharmacien[^<]{0,60}intervention|vérification[^<]{0,40}pharmacien/, name);
    assert.match(html, /révision humaine[^<]{0,80}rattachée|révision humaine[^<]{0,80}distincte|vérification humaine[^<]{0,80}distincte/, name);
    assert.match(html, /pharmacien[^<]{0,120}applicabilité/, name);
  }
  assert.doesNotMatch(professional, /id="references"/);
  for (const html of [home, patient, professional, agent]) {
    assert.doesNotMatch(html, /mémoire clinique partagée est encore vide/);
    assert.doesNotMatch(html, /Aucune référence clinique révisée n’y est accessible/);
    assert.doesNotMatch(html, /Seule une approbation humaine nominative/);
  }
  assert.match(page, /Tout contenu incertain ou non étayé demeure hors ligne/);
});

test('mémoire privée, mémoire partagée et architecture locale sans brouillons', () => {
  assert.match(page, /Architecture locale et zéro base centrale de patients/);
  for (const html of [agent, page]) assert.match(html, /mémoire partagée|mémoire publique/);
  assert.match(agent, /brouillons privés/);
  assert.match(agent, /aucune donnée patient dans les outils MCP ou le Web/);
  assert.match(agent, /<textarea id="prompt" readonly/);
  assert.match(agent, /ni agenda, ni écriture au dossier, ni facturation/);
  assert.match(page, /aucune base centrale de dossiers patients n’est activée/);
  assert.match(page, /Compte et accès local de la pharmacie/);
  assert.match(page, /ne transmet aucune réclamation/);
});

test('licence GNU GPLv3, collaboration ouverte et droits de tiers', () => {
  assert.match(license, /^\s*GNU GENERAL PUBLIC LICENSE\b/);
  assert.match(license, /Version 3, 29 June 2007/);
  assert.match(license, /https:\/\/www\.gnu\.org\/licenses\//);
  assert.doesNotMatch(license, /MIT License|Apache License/);
  assert.match(page, /licence GNU GPLv3/);
  assert.doesNotMatch(page, /MIT|Apache 2\.0|Aucun dépôt public/);
  assert.match(page, /ne s’applique pas automatiquement aux documents et extraits de tiers/);
  assert.match(llms, /licence GNU GPLv3/);
  assert.doesNotMatch(llms, /licence MIT|licence Apache 2\.0|Aucun dépôt public/);
  for (const text of [page, llms]) {
    assert.doesNotMatch(text, /gitlab\.com|href="\/LICENSE"/i);
    for (const link of text.matchAll(/https:\/\/github\.com\/[^"'\s<`)]+/g)) {
      const url = link[0].replace(/[.,;:]+$/, '');
      const allowed = url.startsWith('https://github.com/pharmasoins/pharmasoins/blob/main/docs/')
        || url === 'https://github.com/pharmasoins/pharmasoins/tree/main/protocols'
        || url === 'https://github.com/pharmasoins/pharmasoins';
      assert.ok(
        allowed,
        `only governance-doc or source-verification links are allowed on public pages, got ${url}`,
      );
    }
  }
});

test('sources classées : extraits publiés, cibles de collecte et références externes', () => {
  assert.match(page, /Extraits choisis et sources publiques indexées/);
  assert.match(page, /non sur l’ensemble des publications de ces organismes/);
  assert.match(page, /Cibles documentaires encadrées/);
  assert.match(page, /Ressources externes de référence seulement/);
  assert.match(page, /non intégrée/);
  assert.match(page, /Un lien vers une ressource externe n’implique ni affiliation, ni approbation, ni droit de réutilisation automatique/);
  for (const name of ['INSPQ', 'A.P.E.S.', 'RUSHGQ', 'Santé Canada', 'PubMed']) assert.ok(page.includes(name), name);
  assert.match(page, /n’émet pas de lignes directrices québécoises/);
  for (const html of [home, page]) {
    assert.doesNotMatch(html, /remboursement garanti|réclamation garantie|gains de temps mesurés/i);
    assert.doesNotMatch(html, /(?:^|[^\d])(?:19|221|672)\s+(?:entités|références|extraits)/i);
  }
  assert.match(page, /ne détecte pas les actes facturables/);
  assert.match(page, /absence de résultat ne prouve ni qu’un acte est permis ni qu’il est interdit/);
});

test('mission et parcours patient restent sans base centrale de patients', () => {
  assert.match(page, /Architecture locale et zéro base centrale de patients/);
  assert.match(page, /préparer une demande structurée/);
  assert.match(page, /Aucune donnée patient réelle n’est conservée sur les serveurs de pharmasoins\.ca/);
  assert.match(page, /Dossier local partagé de la pharmacie et sauvegardes/);
  assert.doesNotMatch(page, /Resend|coffre/i);
});

test('références externes présentées comme des références', () => {
  for (const url of [
    'https://www.opq.org/',
    'https://www.inesss.qc.ca/',
    'https://msss.gouv.qc.ca/professionnels/vaccination/protocole-d-immunisation-du-quebec-piq',
    'https://www.legisquebec.gouv.qc.ca/fr/document/lc/P-10',
    'https://www.ramq.gouv.qc.ca/fr/professionnels/pharmacien-pharmacienne/manuel-pharmaciens',
    'https://www.apesquebec.org/',
    'https://rushgq.org/',
    'https://pubmed.ncbi.nlm.nih.gov/',
  ]) assert.ok(page.includes(url), url);
  assert.doesNotMatch(page, /reclamacie|Réclamacie/i);
  assert.match(page, /Un lien vers une ressource externe n’implique ni affiliation, ni approbation/);
  assert.match(page, /sans confondre un texte historique avec les règles applicables aujourd’hui/);
  assert.match(page, /Les références demeurent partielles/);
});

test('avis de confidentialité : droits, cadres applicables et non-garanties', () => {
  for (const text of ['EFVP', 'Loi 25', 'LRSSS', 'PIPEDA', 'aucun témoin publicitaire']) assert.ok(page.includes(text), text);
  assert.match(page, /Ce site ne fournit pas de conseil clinique personnalisé|ne fournit pas de conseil clinique personnalisé/);
  assert.match(page, /directement sur votre navigateur \(patient\) ou auprès de la pharmacie/);
  assert.doesNotMatch(page, /réponse dans les 30 jours/);
  assert.match(page, /ne se déclare pas conforme à la Loi 25 ou à la LRSSS/);
  assert.match(page, /hébergés directement à Montréal, Québec/);
  assert.match(page, /TLS\) et le chiffrement au repos ne remplacent pas la sécurité physique et informatique/);
  assert.doesNotMatch(page, /certification (?:Loi 25|LRSSS|HIPAA|RGPD)|chiffrement de bout en bout garanti|garantie de non-entraînement/i);
});

test('les pages publiques expliquent les sigles et identifient les détails techniques', () => {
  assert.match(agent, />Pour les équipes techniques<\/h2>/);
  assert.doesNotMatch(professional, /Pour les équipes techniques|État documentaire de la base/);
  assert.match(page, />Des sources citées et datées avant de partager<\/h2>/);
  assert.ok(page.includes('Ordre des pharmaciens du Québec (OPQ)'));
  assert.ok(page.includes('Loi sur les renseignements de santé et de services sociaux (LRSSS)'));
  assert.ok(page.includes('évaluation des facteurs relatifs à la vie privée (EFVP)'));
  assert.ok(agent.includes('Model Context Protocol (MCP)'));
});

test('page sans script inline, formulaire ni ressource tierce', () => {
  const scripts = [...page.matchAll(/<script\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => !/type="application\/ld\+json"/i.test(tag));
  assert.equal(scripts.length, 2);
  assert.equal(scripts[0], '<script src="/theme.js?v=20261225-audit1">');
  assert.match(scripts[1], /^<script type="module" src="\/site-lang\.js\?v=[^"]+">$/);
  assert.doesNotMatch(page, /<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i);
  assert.doesNotMatch(page, /fetch\(|XMLHttpRequest|sendBeacon|analytics/i);
  assert.doesNotMatch(page, /<link[^>]+rel="stylesheet"[^>]+href="(?:https?:)?\/\//i);
  assert.doesNotMatch(page, /<form|<input|<textarea|<select(?! id="theme-select")/i);
  assert.doesNotMatch(page, /patient-demo\.html|\.zip|releases/i);
  assert.doesNotMatch(page, /@import|fonts\.googleapis|cdn\./i);
  assert.match(page, /<link rel="stylesheet" href="\/styles\.css\?v=20261231-pro1">/);
  assert.match(styles, /\.comment \.comment-intro/);
});
