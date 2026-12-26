import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REFERENCES_SCHEMA_VERSION,
  validateReferencesCatalog,
  validateLocalReferenceEntry,
  searchReferences,
  mergeLocalReferences,
} from '../clinical/shared/references-catalog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'references-catalog.json'), 'utf8'));

test('committed references-catalog.json passes validation with 7 categories and >= 80 entries', () => {
  const res = validateReferencesCatalog(CATALOG);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(CATALOG.schemaVersion, REFERENCES_SCHEMA_VERSION);
  assert.equal(CATALOG.categories.length, 7);
  assert.ok(CATALOG.references.length >= 80, `Expected >= 80 references, got ${CATALOG.references.length}`);
  const aqpp = CATALOG.references.find((r) => r.id.startsWith('aqpp-'));
  assert.equal(aqpp?.accessType, 'free-account-required');
});

test('searchReferences supports bilingual PL 67 synonyms, accent folding, and title-first ranking', () => {
  const acneHits = searchReferences(CATALOG, { query: 'acne' });
  assert.ok(acneHits.some((r) => r.authority === 'ABCPQ' && r.accessType === 'free-account-required'));

  const pinkEyeHits = searchReferences(CATALOG, { query: 'pink eye' });
  assert.ok(pinkEyeHits.some((r) => r.id === 'abcpq-pl67-conjonctivite-bacterienne'));

  const inesssHits = searchReferences(CATALOG, { query: 'INESSS' });
  assert.ok(inesssHits.length >= 2);
  assert.equal(inesssHits[0].title.toLowerCase().includes('inesss'), true);
});

test('validateReferencesCatalog rejects non-HTTPS URLs, storage mirrors, duplicate URLs, and PII', () => {
  const bad = structuredClone(CATALOG);
  bad.references[0].url = 'http://insecure.example.com/guide.pdf';
  bad.references[1].url = 'https://mirror.example.supabase.co/storage/v1/object/public/docs/a.pdf';
  bad.references[2].url = bad.references[3].url;
  bad.references[4].title = 'Patient TEST12345678 note@example.com';

  const res = validateReferencesCatalog(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('https://')));
  assert.ok(res.errors.some((e) => e.includes('object-storage mirror')));
  assert.ok(res.errors.some((e) => e.includes('duplicate URL')));
  assert.ok(res.errors.some((e) => e.includes('RAMQ identifier')));
  assert.ok(res.errors.some((e) => e.includes('email address')));
});

test('mergeLocalReferences filters unsafe URLs/PII, namespaces IDs, and preserves accessType', () => {
  const originalLen = CATALOG.references.length;
  assert.equal(validateLocalReferenceEntry({ title: 'Bad', url: 'javascript:alert(1)' }).ok, false);

  const merged = mergeLocalReferences(CATALOG, [
    {
      id: CATALOG.references[0].id,
      title: 'Protocole interne anticoagulation',
      url: 'https://intranet.pharmacie.local/anticoag.pdf',
      category: 'populations-particulieres',
      accessType: 'free-account-required',
    },
    {
      title: 'XSS link',
      url: 'javascript:alert(1)',
    },
    {
      title: 'Insecure HTTP link',
      url: 'http://intranet.pharmacie.local/a.pdf',
    },
    {
      title: 'Mirror leak',
      url: 'https://cdn.example.com/storage/v1/object/public/a.pdf',
    },
    {
      title: 'Leak RAMQ TEST12345678 test@example.com',
      url: 'https://intranet.pharmacie.local/b.pdf',
    },
  ]);

  assert.equal(CATALOG.references.length, originalLen);
  assert.equal(merged.length, originalLen + 1);
  const localItem = merged[merged.length - 1];
  assert.equal(localItem.sourceScope, 'local');
  assert.equal(localItem.id.startsWith('local-'), true);
  assert.notEqual(localItem.id, CATALOG.references[0].id);
  assert.equal(localItem.accessType, 'free-account-required');
  assert.equal(localItem.isPdf, true);
});

test('catalog covers 100+ references across all 7 categories with SQHA, INESSS PMN and APPSQ chronic toolboxes', () => {
  assert.ok(
    CATALOG.references.length >= 100,
    `Expected >= 100 references for the Phase-2 Boîte à outils, got ${CATALOG.references.length}`,
  );

  const categoryIds = CATALOG.categories.map((category) => category.id);
  assert.deepEqual(
    [...new Set(CATALOG.references.map((ref) => ref.category))].sort(),
    [...categoryIds].sort(),
    'every declared category must contain at least one reference',
  );

  const byId = new Map(CATALOG.references.map((ref) => [ref.id, ref]));
  const requiredIds = [
    'sqha-hta-lignes-directrices',
    'inesss-pmn-ordonnances-associees',
    'inesss-protocole-medical-national-hta',
    'appsq-boite-a-outils-hta',
    'appsq-boite-a-outils-dm',
    'appsq-boite-a-outils-dlp',
    'appsq-boite-a-outils-hypot4',
  ];
  for (const id of requiredIds) {
    assert.ok(byId.has(id), `missing required Phase-2 reference: ${id}`);
    assert.ok(byId.get(id).title.length >= 3, `${id} must carry a usable title`);
  }

  assert.equal(byId.get('sqha-hta-lignes-directrices').authority, 'SQHA');
  assert.equal(byId.get('inesss-pmn-ordonnances-associees').authority, 'INESSS');
  assert.equal(byId.get('inesss-protocole-medical-national-hta').authority, 'INESSS');

  // APPSQ chronic-care toolboxes belong to the clinical-tools category.
  for (const id of [
    'appsq-boite-a-outils-hta',
    'appsq-boite-a-outils-dm',
    'appsq-boite-a-outils-dlp',
    'appsq-boite-a-outils-hypot4',
  ]) {
    assert.equal(byId.get(id).category, 'outils-cliniques', `${id} must live in outils-cliniques`);
    assert.equal(byId.get(id).authority, 'APPSQ');
  }
});

test('cleaned ABCPQ titles keep proper capitalization, accents and typographic apostrophes for all 46 entries', () => {
  const abcpq = CATALOG.references.filter((ref) => ref.id.startsWith('abcpq-'));
  assert.equal(abcpq.length, 46, 'the ABCPQ PL 41/PL 31/PL 67 algorithmes set must contain 46 entries');

  for (const ref of abcpq) {
    assert.equal(ref.authority, 'ABCPQ', `${ref.id} authority`);
    assert.match(ref.title, /\s\(ABCPQ\)$/, `${ref.id} title suffix`);
    assert.doesNotMatch(ref.title, /'/, `${ref.id} must use a typographic apostrophe, not a straight quote`);
    assert.doesNotMatch(ref.title, / {2,}/, `${ref.id} has doubled spaces`);
    assert.equal(ref.title, ref.title.trim(), `${ref.id} title must be trimmed`);

    const stem = ref.title.replace(/\s\(ABCPQ\)$/, '');
    assert.ok(stem.length >= 2, `${ref.id} title stem`);
    assert.match(stem[0], /\p{Lu}/u, `${ref.id} title must start with an uppercase letter`);
  }

  const lyme = abcpq.find((ref) => ref.id === 'abcpq-algo-maladie-de-lyme');
  assert.equal(lyme.title, 'Maladie de Lyme (ABCPQ)', 'Lyme title must be cleaned and properly capitalized');

  const conjunctivitis = abcpq.find((ref) => ref.id === 'abcpq-pl67-conjonctivite-bacterienne');
  assert.equal(conjunctivitis.title, 'Conjonctivite bactérienne (ABCPQ)', 'accents must be preserved');
});

test('hypertension search stays on hypertension sources and excludes Warfarine/INR and Hypolipémiants', () => {
  const hits = searchReferences(CATALOG, { query: 'hypertension' });
  assert.ok(hits.length >= 3, `expected several hypertension references, got ${hits.length}`);

  const ids = hits.map((ref) => ref.id);
  assert.ok(ids.includes('sqha-hta-lignes-directrices'), 'SQHA HTA guideline must surface');
  assert.ok(ids.includes('inesss-protocole-medical-national-hta'), 'INESSS HTA protocol must surface');
  assert.ok(!ids.includes('inesss-protocole-medical-national-warfarine'), 'Warfarine must not surface for HTA');
  assert.ok(!ids.includes('inesss-protocole-medical-national-hypolipemiants'), 'Hypolipémiants must not surface for HTA');
  assert.ok(!ids.includes('appsq-boite-a-outils-anticoag'), 'anticoagulation toolbox must not surface for HTA');

  const haystack = hits
    .map((ref) => [ref.id, ref.title, ref.authority, ref.category, ...(ref.tags || [])].join(' '))
    .join(' ');
  assert.doesNotMatch(haystack, /warfarine|warfarin/i, 'Warfarine/INR references leaked into HTA results');
  assert.doesNotMatch(haystack, /\binr\b/i, 'INR references leaked into HTA results');
  assert.doesNotMatch(haystack, /hypolip[ée]miants?|hypolipemiants?/i, 'Hypolipémiants references leaked into HTA results');
});

test('20261208 Boîte à outils additions from reference portal are present and searchable', () => {
  const byId = new Map(CATALOG.references.map((ref) => [ref.id, ref]));
  for (const id of [
    'inesss-outils-cliniques',
    'msss-protocole-d-immunisation-du-quebec-piq',
    'opq-pratique-professionnelle',
    'pharmd-ca-references-pharmacie-quebec',
  ]) {
    assert.ok(byId.has(id), `missing added reference ${id}`);
    assert.equal(byId.get(id).accessType, 'public');
  }
  assert.ok(searchReferences(CATALOG, { query: 'PharmD' }).some((r) => r.id === 'pharmd-ca-references-pharmacie-quebec'));
  assert.ok(searchReferences(CATALOG, { query: 'PIQ' }).some((r) => r.id === 'msss-protocole-d-immunisation-du-quebec-piq'));
});

test('Diabetes Canada 2025 Cardiorenal Protection PDF is present in Boîte à outils and synchronized in references-catalog-data.mjs', async () => {
  const { REFERENCES_CATALOG } = await import('../clinical/shared/references-catalog-data.mjs');
  assert.deepEqual(REFERENCES_CATALOG, CATALOG);

  const entry = CATALOG.references.find((r) => r.id === 'diabetes-canada-prescription-cardiorenal-protection');
  assert.ok(entry, 'missing diabetes-canada-prescription-cardiorenal-protection in references-catalog.json');
  assert.equal(entry.category, 'outils-cliniques');
  assert.equal(entry.authority, 'Diabetes Canada');
  assert.equal(entry.isPdf, true);
  assert.equal(entry.accessType, 'public');
  assert.equal(
    entry.url,
    'https://www.diabetes.ca/getContentAsset/50b0d363-fe5a-4cc4-a9b1-0a0430bc4db4/0f6cf596-933c-4f74-b36a-77091c512445/prescription-for-cardiovascular-protection-with-diabetes.pdf?language=en',
  );

  assert.ok(searchReferences(CATALOG, { query: 'cardiorenal' }).some((r) => r.id === entry.id));
  assert.ok(searchReferences(CATALOG, { query: 'finerenone' }).some((r) => r.id === entry.id));
});

test('20261226 toolbox overhaul: >= 170 verified retail references, multi-token/synonym search, authority filter, and no (Québec) clutter', () => {
  assert.ok(
    CATALOG.references.length >= 170,
    `Expected >= 170 references after toolbox expansion, got ${CATALOG.references.length}`,
  );

  // Clean labels: no "(Québec)" / "(Quebec)" suffix on pratique-qc category or toolbox modal title.
  const pratiqueCat = CATALOG.categories.find((c) => c.id === 'pratique-qc');
  assert.ok(pratiqueCat, 'pratique-qc category must still exist');
  assert.doesNotMatch(pratiqueCat.label.fr, /\(Qu[ée]bec\)/i);
  assert.doesNotMatch(pratiqueCat.label.en, /\(Quebec\)/i);

  const pharmdEntry = CATALOG.references.find((r) => r.id === 'pharmd-ca-references-pharmacie-quebec');
  assert.ok(pharmdEntry);
  assert.doesNotMatch(pharmdEntry.title, /\(Qu[ée]bec\)/i);

  const tableauHtml = fs.readFileSync(path.join(ROOT, 'site', 'tableau.html'), 'utf8');
  assert.match(tableauHtml, /<h2 id="toolbox-modal-title">Boîte à outils clinique<\/h2>/);
  assert.doesNotMatch(tableauHtml, /Boîte à outils clinique \(Québec\)/);

  // Multi-token AND search + bilingual clinical synonyms.
  const paxHits = searchReferences(CATALOG, { query: 'paxlovid interactions' });
  assert.ok(
    paxHits.some((r) => r.id === 'liverpool-covid-interactions'),
    'multi-token "paxlovid interactions" must surface Liverpool COVID-19 interaction checker',
  );

  const renalHits = searchReferences(CATALOG, { query: 'clcr renal' });
  assert.ok(
    renalHits.some((r) => r.id === 'mdcalc-cockcroft-gault'),
    'multi-token "clcr renal" must surface Cockcroft-Gault CrCl calculator',
  );

  const crushHits = searchReferences(CATALOG, { query: 'crush' });
  assert.ok(
    crushHits.some((r) => r.id === 'modifymeds-base-de-donnees-couper-ecraser' || r.id === 'hug-tableau-des-medicaments-a-ne-pas-ecraser-couper'),
    'synonym "crush" must surface ModifyMeds / HUG do-not-crush references',
  );

  const shortageHits = searchReferences(CATALOG, { query: 'shortage' });
  assert.ok(
    shortageHits.some((r) => r.id === 'sante-canada-penuries'),
    'synonym "shortage" must surface Drug Shortages Canada',
  );

  const poisonHits = searchReferences(CATALOG, { query: 'antipoison' });
  assert.ok(
    poisonHits.some((r) => r.id === 'infopoison-capq'),
    '"antipoison" must surface Centre antipoison du Québec',
  );

  // Authority filter narrows results strictly to matching authority.
  const mdcalcHits = searchReferences(CATALOG, { authority: 'MDCalc' });
  assert.ok(mdcalcHits.length >= 4, `expected >= 4 MDCalc tools, got ${mdcalcHits.length}`);
  assert.ok(mdcalcHits.every((r) => r.authority === 'MDCalc'));

  // Local bookmarks preserve summary safely.
  const merged = mergeLocalReferences(CATALOG, [
    {
      title: 'Guide comptoir antibiotiques',
      authority: 'Pharmacie locale',
      url: 'https://intranet.pharmacie.example/abx',
      summary: 'Aide-mémoire posologie pédiatrique',
    },
  ]);
  const added = merged[merged.length - 1];
  assert.equal(added.summary, 'Aide-mémoire posologie pédiatrique');
});
