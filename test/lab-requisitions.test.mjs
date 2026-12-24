import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORBIDDEN_BASE_DOMAINS,
  LAB_REQUISITIONS_V1_SCHEMA_VERSION,
  validateLabRequisitionCatalog,
} from '../clinical/shared/lab-requisitions.mjs';
import { compileLabRequisitionsToTriples } from '../scripts/compile-protocols-to-dkg.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupLabRequisition,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'lab-requisitions', 'optilab-chum-requisitions.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

test('committed optilab-chum-requisitions.json validates and faithfully covers CHUM-106620 V13 and CHUM-251350 V7 forms, codes, and cross-refs', () => {
  const doc = clonePack();
  const res = validateLabRequisitionCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, LAB_REQUISITIONS_V1_SCHEMA_VERSION);
  assert.equal(doc.licence.spdxOrTag, 'QC-Public-Hospital-Attribution');
  assert.ok(doc.provenance.sourceUrls.includes('https://www.chumontreal.qc.ca/repertoire/laboratoires'));
  assert.equal(JSON.stringify(doc).includes('professionnels-de-la-sante/les-laboratoires'), false);
  assert.equal(doc.provenance.sourceDocuments.every((d) => d.sha256ReceiptStatus === 'HOLD-awaiting-founder-pdf-outside-git'), true);
  assert.equal(doc.forms.length, 2);
  assert.ok(doc.tests.length >= 115, `expected >= 115 requisition tests, got ${doc.tests.length}`);
  assert.ok(doc.followUpPanels.length >= 18, `expected >= 18 follow-up panels, got ${doc.followUpPanels.length}`);

  // Stage 3 remediation assertions: lithium HOLD, specimen accuracy, allergy stripping, 4-tier scopes, codeStatus, 811 parity
  const li = doc.tests.find((t) => t.id === 'chum-lithium');
  assert.match(li.tubeOrMedium.en, /UNRESOLVED \/ HOLD/i);
  assert.match(li.tubeOrMedium.en, /BARRICOR/i);
  for (const stoolId of ['chum-micro-selles-hpylo', 'chum-micro-selles-cdiff', 'chum-micro-selles-enteropathogenes']) {
    const t = doc.tests.find((x) => x.id === stoolId);
    assert.match(t.tubeOrMedium.en, /stool container/i);
    assert.doesNotMatch(t.mandatoryClinicalInfo.en, /penicillin/i);
  }
  const respViral = doc.tests.find((x) => x.id === 'chum-micro-resp-sup-virus');
  assert.match(respViral.tubeOrMedium.en, /viral transport medium/i);
  assert.doesNotMatch(respViral.mandatoryClinicalInfo.en, /penicillin/i);
  for (const nbId of ['chum-micro-autopsie', 'chum-micro-preservation-organe']) {
    assert.doesNotMatch(doc.tests.find((x) => x.id === nbId).mandatoryClinicalInfo.en, /penicillin/i);
  }
  for (const mdId of ['chum-hgpo-75g-hype2', 'chum-rsosi', 'chum-hgpo-grossesse-hypg2', 'chum-micro-urogen-strepto-b', 'chum-sero-rubeole-igg', 'chum-etude-hemoglobine']) {
    assert.equal(doc.tests.find((x) => x.id === mdId).pharmacistOrderingScope, 'physician-ordered-community-reference', mdId);
  }
  assert.equal(doc.tests.filter((t) => t.codeStatus === 'coded').length, 48);
  assert.equal(doc.tests.filter((t) => t.codeStatus === 'checkbox-only').length, 72);
  for (const p of doc.followUpPanels) {
    assert.match(p.clinicalTriggers.fr, /\b811\b/, `missing 811 FR on ${p.id}`);
    assert.match(p.clinicalTriggers.en, /\b811\b/, `missing 811 EN on ${p.id}`);
  }
  const dmPanel = doc.followUpPanels.find((p) => p.id === 'followup-diabete-type-2');
  assert.match(dmPanel.clinicalTriggers.en, /1,000 mg\/day/);
  assert.match(dmPanel.clinicalTriggers.en, /eGFR 30–45/);
  const mtxPanel = doc.followUpPanels.find((p) => p.id === 'followup-methotrexate-immunosuppresseur-amiodarone');
  assert.match(mtxPanel.recommendedTiming.en, /PFT\/DLCO \+ CXR/);
  assert.match(mtxPanel.recommendedTiming.en, /ECG\/QTc/);
  const liPanel = doc.followUpPanels.find((p) => p.id === 'followup-lithium-tdm');
  assert.match(liPanel.clinicalContext.en, /NSAID DDI/i);

  const f1 = doc.forms.find((f) => f.formNumber === 'CHUM-106620');
  const f2 = doc.forms.find((f) => f.formNumber === 'CHUM-251350');
  assert.ok(f1 && f1.formVersion === 'V13' && f1.formDate === '2026-11' && f1.printoCode === '26735');
  assert.ok(f2 && f2.formVersion === 'V7' && f2.formDate === '2026-07' && f2.printoCode === '27413');

  const allCodes = new Set(doc.tests.flatMap((t) => t.labCodes ?? []));
  for (const expectedCode of [
    'HYPE2', 'HYPG2', 'MALU', 'PROCR', 'CVCMV', 'CVVIH', 'HBADN', 'HCARN', 'LSHCG',
    'CGU', 'CGRE', 'CGGO', 'CGCOL', 'CGVA', 'MU', 'TU', 'TMU', 'MCO', 'TCO', 'TMCO', 'MVA', 'TVA', 'TMVA',
    'GORGE', 'CFKP', 'GONO', 'CGOE', 'ACANC', 'OREIL', 'CMYCO', 'PUSP', 'PUPRA', 'LIQBI', 'CVRI',
    'CBRON', 'CLEG', 'NOCA', 'PJIRO', 'GALAC', 'PCRTB', 'PARES', 'COVID', 'INRVC',
    'HPYLO', 'SELLE', 'LSGVE', 'CLOSD', 'XECPS', 'CURI', 'LEGUR', 'VAGI', 'STRBD',
    'XHSZV', 'LSOVG', 'ERVT', 'SARMT', 'STAU', 'BRCAC', 'HC', 'FSMAL', 'CRYPA', 'BKHEM',
    'CBIO1', 'XCMVQ', 'CATHE', 'CLEV', 'CULCR', 'MEPAN', 'LCRPA', 'ENTEL', 'STERI', 'ŒIL',
  ]) {
    assert.ok(allCodes.has(expectedCode), `Missing OPTiLAB code ${expectedCode}`);
  }

  const validProtoIds = new Set(
    fs.readdirSync(path.join(ROOT, 'protocols', 'conditions'))
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'conditions', f), 'utf8')).id),
  );
  const validIntervalCodes = new Set(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'lab-intervals', 'quebec-si-lab-intervals.json'), 'utf8')).intervals.map((i) => i.analyteCode),
  );

  for (const item of [...doc.tests, ...doc.followUpPanels]) {
    for (const pid of item.relatedProtocolIds ?? []) {
      assert.ok(validProtoIds.has(pid), `Unknown protocolId "${pid}" in ${item.id}`);
    }
    for (const lc of item.relatedLabIntervalCodes ?? []) {
      assert.ok(validIntervalCodes.has(lc), `Unknown labIntervalCode "${lc}" in ${item.id}`);
    }
  }
});

test('validateLabRequisitionCatalog rejects forbidden domains, missing 911/811, unknown form/test refs, and PHI strings', () => {
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('reclamacie.com'));
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('abcpq.ca'));

  {
    const bad = clonePack();
    bad.tests[0].citations[0].url = 'https://reclamacie.com/requisition';
    const res = validateLabRequisitionCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /reclamacie\.com|forbidden/i);
  }
  {
    const bad = clonePack();
    bad.disclaimer.fr = 'Vérifiez toujours auprès du laboratoire local.';
    const res = validateLabRequisitionCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /911|811|OPTiLAB|OPQ/i);
  }
  {
    const bad = clonePack();
    bad.tests[0].formNumber = 'CHUM-UNKNOWN';
    const res = validateLabRequisitionCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /formNumber/i);
  }
  {
    const bad = clonePack();
    bad.followUpPanels[0].recommendedTestIds = ['non-existent-test-id'];
    const res = validateLabRequisitionCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /recommendedTestIds/i);
  }
  {
    const bad = clonePack();
    bad.tests[0].pharmacistFollowUpRole = {
      fr: 'Patient ABCD12345678 tel 514-555-0199 test@example.com',
      en: 'Patient ABCD12345678 tel 514-555-0199 test@example.com',
    };
    const res = validateLabRequisitionCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /RAMQ/);
    assert.match(res.errors.join('\n'), /email/i);
    assert.match(res.errors.join('\n'), /phone/i);
  }
});

test('compileLabRequisitionsToTriples compiles deterministically with forms, tests, panels, and SHA-256 predicate', () => {
  const doc = clonePack();
  const triplesA = compileLabRequisitionsToTriples(doc);
  const triplesB = compileLabRequisitionsToTriples(doc);
  assert.deepEqual(triplesA, triplesB);
  assert.ok(triplesA.length > 5000, `expected > 5000 triples, got ${triplesA.length}`);

  const joined = triplesA.join('\n');
  assert.ok(joined.includes(`<${PS}LabRequisitionCatalog>`));
  assert.ok(joined.includes(`<${PS}LabRequisitionForm>`));
  assert.ok(joined.includes(`<${PS}LabRequisitionTest>`));
  assert.ok(joined.includes(`<${PS}LabFollowUpPanel>`));
  assert.ok(joined.includes(`<${PS}labRequisitionSha256>`));
  assert.ok(joined.includes(`<${PS}licenceTag>`));
  assert.ok(joined.includes(`<${PS}codeStatus>`));
  assert.ok(joined.includes(`<${PS}sha256ReceiptStatus>`));
  assert.ok(joined.includes(`<${PS}recommendsRequisitionTest>`));
  assert.ok(joined.includes(`<${PS}Citation>`));
});

test('lookupLabRequisition and searchClinicalKnowledge query mocked SWM bindings cleanly and reject PHI', async () => {
  clearPharmasoinsGraphCache();
  const doc = clonePack();
  const sampleTests = doc.tests.filter((t) => [
    'chum-lithium',
    'chum-creatinine-dfge',
    'chum-hba1c',
    'chum-micro-peau-ongles-mycoses',
    'chum-taan-ct-ng-gorge',
    'chum-micro-gorge-taan-cggo',
  ].includes(t.id));
  const samplePanels = doc.followUpPanels.filter((p) => [
    'followup-lithium-tdm',
    'followup-diabete-type-2',
    'followup-onychomycose-mycologie',
  ].includes(p.id));

  const mockSparql = async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?form a ps:LabRequisitionForm') && q.includes('ps:formNumber ?formNumber')) {
      return {
        results: {
          bindings: doc.forms.map((f) => ({
            form: { value: `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#form/${f.id}` },
            id: { value: f.id },
            formNumber: { value: f.formNumber },
            formVersion: { value: f.formVersion },
            formDate: { value: f.formDate },
            printoCode: { value: f.printoCode },
            institution: { value: f.institution },
            pageCount: { value: String(f.pageCount) },
          })),
        },
      };
    }
    if (q.includes('?form a ps:LabRequisitionForm') && q.includes('VALUES ?pred { ps:serviceTitle')) {
      const bindings = [];
      for (const f of doc.forms) {
        const uri = `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#form/${f.id}`;
        bindings.push({ form: { value: uri }, pred: { value: `${PS}serviceTitle` }, val: { value: f.serviceTitle.fr, 'xml:lang': 'fr' } });
        bindings.push({ form: { value: uri }, pred: { value: `${PS}scopeNote` }, val: { value: f.scopeNote.fr, 'xml:lang': 'fr' } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?test a ps:LabRequisitionTest') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: sampleTests.map((t) => ({
            test: { value: `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#test/${t.id}` },
            id: { value: t.id },
            formNumber: { value: t.formNumber },
            printoCode: { value: t.printoCode },
            department: { value: t.department },
            specimenSite: { value: t.specimenSite },
            orderingScope: { value: t.pharmacistOrderingScope },
            retrievedAt: { value: t.retrievedAt },
            ttlDays: { value: String(t.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?test a ps:LabRequisitionTest') && q.includes('VALUES ?pred { ps:sectionLabel')) {
      const bindings = [];
      for (const t of sampleTests) {
        const uri = `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#test/${t.id}`;
        bindings.push({ test: { value: uri }, pred: { value: `${PS}sectionLabel` }, val: { value: t.sectionLabel.fr, 'xml:lang': 'fr' } });
        bindings.push({ test: { value: uri }, pred: { value: `${PS}testName` }, val: { value: t.name.fr, 'xml:lang': 'fr' } });
        bindings.push({ test: { value: uri }, pred: { value: `${PS}testName` }, val: { value: t.name.en, 'xml:lang': 'en' } });
        for (const a of t.aliases) bindings.push({ test: { value: uri }, pred: { value: `${PS}alias` }, val: { value: a } });
        for (const c of t.labCodes) bindings.push({ test: { value: uri }, pred: { value: `${PS}labCode` }, val: { value: c } });
        if (t.tubeOrMedium) bindings.push({ test: { value: uri }, pred: { value: `${PS}tubeOrMedium` }, val: { value: t.tubeOrMedium.fr, 'xml:lang': 'fr' } });
        if (t.fastingOrTiming) bindings.push({ test: { value: uri }, pred: { value: `${PS}fastingOrTiming` }, val: { value: t.fastingOrTiming.fr, 'xml:lang': 'fr' } });
        bindings.push({ test: { value: uri }, pred: { value: `${PS}pharmacistFollowUpRole` }, val: { value: t.pharmacistFollowUpRole.fr, 'xml:lang': 'fr' } });
        for (const m of t.relatedMedications) bindings.push({ test: { value: uri }, pred: { value: `${PS}relatedMedication` }, val: { value: m } });
        for (const p of t.relatedProtocolIds) bindings.push({ test: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: p } });
        for (const l of t.relatedLabIntervalCodes) bindings.push({ test: { value: uri }, pred: { value: `${PS}relatedLabIntervalCode` }, val: { value: l } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?panel a ps:LabFollowUpPanel') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: samplePanels.map((p) => ({
            panel: { value: `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#panel/${p.id}` },
            id: { value: p.id },
          })),
        },
      };
    }
    if (q.includes('?panel a ps:LabFollowUpPanel') && q.includes('VALUES ?pred { dcterms:title')) {
      const bindings = [];
      for (const p of samplePanels) {
        const uri = `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#panel/${p.id}`;
        bindings.push({ panel: { value: uri }, pred: { value: 'http://purl.org/dc/terms/title' }, val: { value: p.title.fr, 'xml:lang': 'fr' } });
        bindings.push({ panel: { value: uri }, pred: { value: `${PS}clinicalContext` }, val: { value: p.clinicalContext.fr, 'xml:lang': 'fr' } });
        bindings.push({ panel: { value: uri }, pred: { value: `${PS}recommendedTiming` }, val: { value: p.recommendedTiming.fr, 'xml:lang': 'fr' } });
        bindings.push({ panel: { value: uri }, pred: { value: `${PS}clinicalTriggers` }, val: { value: p.clinicalTriggers.fr, 'xml:lang': 'fr' } });
        for (const fn of p.formNumbers) bindings.push({ panel: { value: uri }, pred: { value: `${PS}formNumber` }, val: { value: fn } });
        for (const tid of p.recommendedTestIds) bindings.push({ panel: { value: uri }, pred: { value: `${PS}recommendedTestId` }, val: { value: tid } });
        for (const m of p.relatedMedications) bindings.push({ panel: { value: uri }, pred: { value: `${PS}relatedMedication` }, val: { value: m } });
        for (const pid of p.relatedProtocolIds) bindings.push({ panel: { value: uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: pid } });
      }
      return { results: { bindings } };
    }
    if (q.includes('?item ps:hasCitation')) {
      const bindings = [];
      for (const item of [...sampleTests, ...samplePanels]) {
        const kind = item.formNumber ? 'test' : 'panel';
        const uri = `https://pharmasoins.ca/ka/lab-requisitions/${doc.id}#${kind}/${item.id}`;
        item.citations.forEach((c, idx) => {
          bindings.push({
            item: { value: uri },
            c: { value: `${uri}/citation/${idx}` },
            authority: { value: c.authority },
            title: { value: c.title },
            url: { value: c.url },
            date: { value: c.publishedDate },
          });
        });
      }
      return { results: { bindings } };
    }
    return { results: { bindings: [] } };
  };

  const cmycoRes = await lookupLabRequisition({ labCode: 'CMYCO', protocolId: 'pl67-onychomycose', language: 'fr', request: mockSparql });
  assert.equal(cmycoRes.items.length, 1);
  assert.equal(cmycoRes.items[0].id, 'chum-micro-peau-ongles-mycoses');
  assert.equal(cmycoRes.items[0].formNumber, 'CHUM-251350');
  assert.equal(cmycoRes.items[0].printoCode, '27413');
  assert.ok(cmycoRes.panels.some((p) => p.id === 'followup-onychomycose-mycologie'));

  const liRes = await lookupLabRequisition({ medication: 'lithium', language: 'fr', request: mockSparql });
  assert.ok(liRes.items.some((i) => i.id === 'chum-lithium'));
  assert.ok(liRes.items.some((i) => i.id === 'chum-creatinine-dfge'));
  assert.ok(liRes.panels.some((p) => p.id === 'followup-lithium-tdm'));

  const semRes = await searchClinicalKnowledge({
    query: 'requête laboratoire suivi diabète HbA1c metformine CHUM-106620',
    includeCatalog: false,
    language: 'fr',
    request: mockSparql,
  });
  assert.ok(semRes.matchedLabRequisitions.length >= 2);
  assert.ok(semRes.matchedLabRequisitions.some((item) => item.id === 'followup-diabete-type-2' || item.id === 'chum-hba1c'));

  await assert.rejects(() => lookupLabRequisition({ query: 'ABCD12345678', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupLabRequisition({ query: 'clinician@example.com', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupLabRequisition({ query: '514-555-0199', request: mockSparql }), /Patient-identifying/i);
});

test('auditSourcesAndFreshness includes lab-requisitions catalog cleanly', () => {
  const report = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-16T12:00:00.000Z'),
  });
  assert.equal(report.ok, true);
  assert.equal(report.packCounts.byFolder['lab-requisitions'].total, 1);
  assert.equal(report.packCounts.byFolder['lab-requisitions'].stale, 0);
});
