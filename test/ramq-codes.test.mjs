import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  RAMQ_SCHEMA_VERSION,
  validateRamqCodeCatalog,
} from '../clinical/shared/protocols.mjs';
import {
  parseCsvRfc4180,
  parseRamqExceptionDropRows,
} from '../scripts/import-ramq-exception-codes.mjs';
import { assertOutsideRepo } from '../scripts/enrich/fetch.mjs';
import { compileAll, compileRamqCodesToTriples } from '../scripts/compile-protocols-to-dkg.mjs';
import {
  countLocalProtocolInventory,
  queryLocalSwmParity,
} from '../scripts/audit-swm-parity.mjs';
import {
  clearPharmasoinsGraphCache,
  expandClinicalTerms,
  lookupBillingCode,
  lookupRamqCodes,
} from '../pharmasoins-graph.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PS = 'https://pharmasoins.ca/ontology#';

function makeSyntheticCatalog() {
  return {
    schemaVersion: RAMQ_SCHEMA_VERSION,
    updatedAt: '2026-12-25',
    codes: [
      {
        code: 'EX002',
        category: 'medicament-exception',
        label: { fr: 'Code EX002 — Molécule bêta', en: 'Code EX002 — Beta molecule' },
        summary: { fr: 'Entrée synthétique de test B.', en: 'Synthetic test entry B.' },
        verificationStatus: 'needs-official-verification',
        effectiveDate: '2026-12-25',
        conditions: ['Condition synthétique B'],
        exclusions: ['Exclusion synthétique B'],
        inn: 'beta-example-mab',
        therapeuticClass: 'Synthetic biologic class',
        ramqAppendix: 'Annexe synthétique B',
        dinList: ['09990002'],
        recognizedIndication: { fr: 'Indication synthétique FR B.', en: 'Synthetic indication EN B.' },
        initialDurationMonths: null,
        renewalCriteria: null,
        relatedProtocolIds: ['chronic-osteoporose'],
        sourceDocumentDate: '2026-12-20',
        citations: [
          {
            authority: 'RAMQ (synthetic fixture)',
            title: 'Synthetic reference B',
            url: 'https://example.org/ramq-fixture-b',
            publishedDate: '2026-12-20',
          },
        ],
      },
      {
        code: 'EX001',
        category: 'medicament-exception',
        label: { fr: 'Code EX001 — Molécule alpha', en: 'Code EX001 — Alpha molecule' },
        summary: { fr: 'Entrée synthétique de test A.', en: 'Synthetic test entry A.' },
        verificationStatus: 'community-proposed',
        effectiveDate: '2026-12-25',
        conditions: ['Condition synthétique A'],
        exclusions: [],
        inn: 'alpha-example-nib',
        therapeuticClass: 'Synthetic class A',
        ramqAppendix: 'Annexe synthétique A',
        dinList: ['09990001', '09990003'],
        recognizedIndication: { fr: 'Indication synthétique FR A.', en: 'Synthetic indication EN A.' },
        initialDurationMonths: 6,
        renewalCriteria: { fr: 'Critère synthétique FR.', en: 'Synthetic renewal EN.' },
        relatedProtocolIds: ['chronic-diabete-type-2'],
        sourceDocumentDate: '2026-12-24',
        citations: [
          {
            authority: 'RAMQ (synthetic fixture)',
            title: 'Synthetic reference A',
            url: 'https://example.org/ramq-fixture-a',
            publishedDate: '2026-12-24',
          },
        ],
      },
    ],
  };
}

test('validateRamqCodeCatalog keeps protocols/ramq-codes.json backward compatible and validates structured medicament-exception fields', () => {
  const existing = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'ramq-codes.json'), 'utf8'));
  assert.deepEqual(existing.codes.map((c) => c.code), ['O', 'N', '6', 'P', 'G']);
  assert.equal(validateRamqCodeCatalog(existing).ok, true);

  const synthetic = makeSyntheticCatalog();
  assert.equal(validateRamqCodeCatalog(synthetic).ok, true);

  // Reject bad code format/whitespace
  const badCode = structuredClone(synthetic);
  badCode.codes[0].code = 'ex 001';
  assert.equal(validateRamqCodeCatalog(badCode).ok, false);

  // Reject invalid DIN
  const badDin = structuredClone(synthetic);
  badDin.codes[1].dinList = ['12345'];
  assert.equal(validateRamqCodeCatalog(badDin).ok, false);

  // Reject non-positive initialDurationMonths
  const badDur = structuredClone(synthetic);
  badDur.codes[1].initialDurationMonths = 0;
  assert.equal(validateRamqCodeCatalog(badDur).ok, false);

  // Reject invalid relatedProtocolIds
  const badProto = structuredClone(synthetic);
  badProto.codes[1].relatedProtocolIds = ['Not Kebab'];
  assert.equal(validateRamqCodeCatalog(badProto).ok, false);

  // Reject invalid calendar sourceDocumentDate
  const badDate = structuredClone(synthetic);
  badDate.codes[1].sourceDocumentDate = '2026-02-31';
  assert.equal(validateRamqCodeCatalog(badDate).ok, false);

  // Reject forbidden citation domain and http:// URL
  const forbiddenUrl = structuredClone(synthetic);
  forbiddenUrl.codes[1].citations[0].url = 'https://www.abcpq.ca/fake';
  assert.equal(validateRamqCodeCatalog(forbiddenUrl).ok, false);

  const httpUrl = structuredClone(synthetic);
  httpUrl.codes[1].citations[0].url = 'http://example.org/insecure';
  assert.equal(validateRamqCodeCatalog(httpUrl).ok, false);

  // Reject PII patterns (synthetic RAMQ, email, 10-digit phone)
  const withRamq = structuredClone(synthetic);
  withRamq.codes[1].summary.en = 'Patient ABCD12345678 note';
  assert.equal(validateRamqCodeCatalog(withRamq).ok, false);

  const withEmail = structuredClone(synthetic);
  withEmail.codes[1].summary.en = 'Contact clinician@example.org';
  assert.equal(validateRamqCodeCatalog(withEmail).ok, false);

  const withPhone = structuredClone(synthetic);
  withPhone.codes[1].summary.en = 'Call 514-555-0199';
  assert.equal(validateRamqCodeCatalog(withPhone).ok, false);
});

test('parseRamqExceptionDropRows and parseCsvRfc4180 normalize, merge DINs, scrub PII, and refuse pharmacist-verified', () => {
  const csv = [
    'code,inn,therapeuticClass,ramqAppendix,din,indication_fr,indication_en,initialDurationMonths,renewal_fr,renewal_en,relatedProtocolIds,citationUrl',
    'EX001,"alpha-example-nib","Synthetic, Class A","Annexe A",09990003,"Note email user@example.org tel 514-555-0199 ABCD12345678","Indication A",6,"Renouv FR","Renew EN",chronic-asthme,https://example.org/a',
    'EX001,"alpha-example-nib","Synthetic, Class A","Annexe A",09990001,"Doublon DIN","Duplicate DIN",6,"Renouv FR","Renew EN",chronic-mpoc,https://example.org/a',
  ].join('\r\n');

  const rows = parseCsvRfc4180(csv);
  assert.equal(rows.length, 2);

  const parsed = parseRamqExceptionDropRows(rows, { sourceDate: '2026-12-25' });
  assert.equal(parsed.codes.length, 1);
  assert.equal(parsed.codes[0].code, 'EX001');
  assert.equal(parsed.codes[0].verificationStatus, 'needs-official-verification');
  assert.deepEqual(parsed.codes[0].dinList, ['09990001', '09990003']);
  assert.deepEqual(parsed.codes[0].relatedProtocolIds, ['chronic-asthme', 'chronic-mpoc']);
  assert.equal(parsed.scrubbedCount, 3);
  assert.doesNotMatch(parsed.codes[0].recognizedIndication.fr, /@example\.org|514-555-0199|ABCD12345678/);

  const catalog = {
    schemaVersion: RAMQ_SCHEMA_VERSION,
    updatedAt: '2026-12-25',
    codes: parsed.codes,
  };
  assert.equal(validateRamqCodeCatalog(catalog).ok, true);

  const community = parseRamqExceptionDropRows(rows, {
    sourceDate: '2026-12-25',
    defaultStatus: 'community-proposed',
  });
  assert.equal(community.codes[0].verificationStatus, 'community-proposed');

  assert.throws(
    () => parseRamqExceptionDropRows(rows, { sourceDate: '2026-12-25', defaultStatus: 'pharmacist-verified' }),
    /pharmacist-verified/,
  );
  assert.throws(
    () => parseRamqExceptionDropRows([{ code: 'EX009', verificationStatus: 'pharmacist-verified' }]),
    /pharmacist-verified/,
  );
});

test('import-ramq-exception-codes enforces assertOutsideRepo and supports outside-repo --dry-run', () => {
  const insidePath = path.join(ROOT, 'protocols', 'ramq-codes.json');
  assert.throws(() => assertOutsideRepo(insidePath, ROOT), /inside repository root/i);

  const badRun = spawnSync(
    process.execPath,
    ['scripts/import-ramq-exception-codes.mjs', '--input', insidePath, '--dry-run'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  assert.notEqual(badRun.status, 0);
  assert.match(badRun.stderr, /inside repository root/i);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ramq-drop-'));
  try {
    const dropFile = path.join(tmpDir, 'synthetic-drop.json');
    fs.writeFileSync(dropFile, JSON.stringify({
      codes: [
        {
          code: 'EX001',
          inn: 'alpha-example-nib',
          dinList: ['09990001'],
          indication_fr: 'Indication synthétique EX001',
          indication_en: 'Synthetic indication EX001',
          citationUrl: 'https://example.org/ramq-ex001',
        },
      ],
    }), 'utf8');

    const okRun = spawnSync(
      process.execPath,
      [
        'scripts/import-ramq-exception-codes.mjs',
        '--input', dropFile,
        '--merge-existing',
        '--source-date', '2026-12-25',
        '--dry-run',
        '--json',
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(okRun.status, 0, okRun.stderr);
    const summary = JSON.parse(okRun.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.importedCount, 1);
    assert.equal(summary.totalCount, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compileRamqCodesToTriples emits deterministic N-Triples and compileAll({ onlyRamqCodes: true }) emits ramq-codes-quebec', () => {
  const catA = makeSyntheticCatalog();
  const catB = structuredClone(catA);
  catB.codes.reverse();

  const tA = compileRamqCodesToTriples(catA);
  const tB = compileRamqCodesToTriples(catB);
  assert.deepEqual(tA, tB, 'output must be deterministic regardless of input array order');

  const ntriples = tA.join('\n');
  assert.match(ntriples, /<https:\/\/pharmasoins\.ca\/ka\/ramq-codes\/quebec-ramq-codes>/);
  assert.match(ntriples, /#RamqCodeCatalog>/);
  assert.match(ntriples, /#ramqCodesSha256>/);
  assert.match(ntriples, /#RamqCodeEntry>/);
  assert.match(ntriples, /#code\/EX001>/);
  assert.match(ntriples, /#ramqCode> "EX001"/);
  assert.match(ntriples, /#inn> "alpha-example-nib"/);
  assert.match(ntriples, /#din> "09990001"/);
  assert.match(ntriples, /#recognizedIndicationFr>/);
  assert.match(ntriples, /#recognizedIndicationEn>/);
  assert.match(ntriples, /#initialDurationMonths> "6"\^\^<http:\/\/www\.w3\.org\/2001\/XMLSchema#integer>/);
  assert.match(ntriples, /#renewalCriteriaFr>/);
  assert.match(ntriples, /#renewalCriteriaEn>/);
  assert.match(ntriples, /#sourceDocumentDate> "2026-12-24"/);
  assert.match(ntriples, /#citationUrl> "https:\/\/example\.org\/ramq-fixture-a"/);

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ramq-compile-'));
  try {
    const compiled = compileAll({ root: ROOT, outDir: tmpOut, onlyRamqCodes: true });
    assert.equal(compiled.assetCount, 1);
    assert.equal(compiled.assets[0].kaName, 'ramq-codes-quebec');
    assert.equal(compiled.assets[0].protocolId, 'quebec-ramq-codes');
    assert.ok(compiled.totalTriples >= 50);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('lookupRamqCodes and lookupBillingCode support filtering, LIMIT >= 1000, clean degradation, and PHI fail-closed guards', async () => {
  clearPharmasoinsGraphCache();
  await assert.rejects(() => lookupRamqCodes({ query: 'ABCD 1234 5678' }), /Patient-identifying/i);
  await assert.rejects(() => lookupRamqCodes({ query: 'user@example.org' }), /Patient-identifying/i);
  await assert.rejects(() => lookupRamqCodes({ query: '514-555-0199' }), /Patient-identifying/i);
  await assert.rejects(() => lookupRamqCodes({ inn: 'ABCD12345678' }), /Patient-identifying/i);

  const seenQueries = [];
  const ex1Uri = 'https://pharmasoins.ca/ka/ramq-codes/quebec-ramq-codes#code/EX001';
  const refUri = 'https://pharmasoins.ca/ka/ramq-codes/quebec-ramq-codes#code/O';
  const mockRequest = async (_method, _path, body) => {
    const sparql = String(body?.sparql || '');
    seenQueries.push(sparql);
    if (sparql.includes('?entry a ps:RamqCodeEntry') && sparql.includes('ps:ramqCode ?code')) {
      return {
        result: {
          bindings: [
            {
              entry: { value: ex1Uri },
              code: { value: 'EX001' },
              category: { value: 'medicament-exception' },
              status: { value: 'community-proposed' },
              effectiveDate: { value: '2026-12-25' },
              labelFr: { value: 'Code EX001 — Molécule alpha' },
              labelEn: { value: 'Code EX001 — Alpha molecule' },
              summaryFr: { value: 'Entrée synthétique FR' },
              summaryEn: { value: 'Synthetic summary EN' },
              inn: { value: 'alpha-example-nib' },
              therapeuticClass: { value: 'Synthetic class A' },
              ramqAppendix: { value: 'Annexe A' },
              indFr: { value: 'Indication synthétique FR' },
              indEn: { value: 'Synthetic indication EN' },
              duration: { value: '6' },
              sourceDocumentDate: { value: '2026-12-24' },
            },
            {
              entry: { value: refUri },
              code: { value: 'O' },
              category: { value: 'service-exception' },
              status: { value: 'needs-official-verification' },
              effectiveDate: { value: '2026-12-04' },
              labelFr: { value: 'Code O — Vérifier RAMQ' },
              labelEn: { value: 'Code O — Verify RAMQ' },
              summaryFr: { value: 'Référence service O' },
              summaryEn: { value: 'Service reference O' },
            },
          ],
        },
      };
    }
    if (sparql.includes('VALUES ?pred { ps:din')) {
      return {
        result: {
          bindings: [
            { entry: { value: ex1Uri }, pred: { value: `${PS}din` }, val: { value: '09990001' } },
            { entry: { value: ex1Uri }, pred: { value: `${PS}citationUrl` }, val: { value: 'https://example.org/ramq-a' } },
            { entry: { value: ex1Uri }, pred: { value: `${PS}relatedProtocolId` }, val: { value: 'chronic-diabete-type-2' } },
          ],
        },
      };
    }
    return { result: { bindings: [] } };
  };

  const byCode = await lookupRamqCodes({ code: 'ex001', language: 'en', request: mockRequest });
  assert.equal(byCode.total, 1);
  assert.equal(byCode.codes[0].code, 'EX001');
  assert.equal(byCode.codes[0].label, 'Code EX001 — Alpha molecule');
  assert.deepEqual(byCode.codes[0].dinList, ['09990001']);
  assert.deepEqual(byCode.codes[0].citationUrls, ['https://example.org/ramq-a']);
  assert.match(byCode.unverifiedDisclaimer, /not human verified/i);
  assert.ok(seenQueries.some((q) => /\bLIMIT\s+1000\b/i.test(q)));

  const byInn = await lookupRamqCodes({ inn: 'alpha-example', request: mockRequest });
  assert.equal(byInn.total, 1);
  assert.equal(byInn.codes[0].code, 'EX001');

  const byCat = await lookupRamqCodes({ category: 'service-exception', request: mockRequest });
  assert.equal(byCat.total, 1);
  assert.equal(byCat.codes[0].code, 'O');

  const billingEnriched = await lookupBillingCode({ query: 'EX001', request: mockRequest });
  assert.equal(billingEnriched.total, 0);
  assert.equal(billingEnriched.ramqExceptionCodes.length, 1);
  assert.equal(billingEnriched.ramqExceptionCodes[0].code, 'EX001');

  const throwingRamqMock = async (_method, _path, body) => {
    if (String(body?.sparql || '').includes('ps:RamqCodeEntry')) {
      throw new Error('Older graph missing class');
    }
    return { result: { bindings: [] } };
  };
  const degraded = await lookupBillingCode({ query: 'EX001', request: throwingRamqMock });
  assert.deepEqual(degraded.ramqExceptionCodes, []);
});

test('Wave 3C synonym clusters expand accurately without polluting atorvastatine or metformine', () => {
  const ins = expandClinicalTerms('insomnie');
  assert.ok(ins.expandedTerms.includes('daridorexant'));
  assert.ok(ins.expandedTerms.includes('lemborexant'));
  assert.ok(ins.expandedTerms.includes('zopiclone'));
  assert.ok(ins.expandedTerms.includes('tcc'));

  const acs = expandClinicalTerms('SCA');
  assert.ok(acs.expandedTerms.includes('infarctus'));
  assert.ok(acs.expandedTerms.includes('dapt'));
  assert.ok(acs.expandedTerms.includes('colchicine'));
  assert.ok(acs.expandedTerms.includes('ticagrelor'));
  assert.ok(acs.expandedTerms.includes('clopidogrel'));

  const vte = expandClinicalTerms('TEV');
  assert.ok(vte.expandedTerms.includes('tvp'));
  assert.ok(vte.expandedTerms.includes('embolie'));
  assert.ok(vte.expandedTerms.includes('apixaban'));
  assert.ok(vte.expandedTerms.includes('rivaroxaban'));

  const bip = expandClinicalTerms('bipolaire');
  assert.ok(bip.expandedTerms.includes('lithium'));
  assert.ok(bip.expandedTerms.includes('lamotrigine'));
  assert.ok(bip.expandedTerms.includes('valproate'));
  assert.ok(bip.expandedTerms.includes('sjs'));

  const vac = expandClinicalTerms('rattrapage vaccinal');
  assert.ok(vac.expandedTerms.includes('chaine'));
  assert.ok(vac.expandedTerms.includes('froid'));

  const bio = expandClinicalTerms('biosimilaire');
  assert.ok(bio.expandedTerms.includes('adalimumab'));
  assert.ok(bio.expandedTerms.includes('ustekinumab'));
  assert.ok(bio.expandedTerms.includes('denosumab'));

  const nhp = expandClinicalTerms("st john's wort");
  assert.ok(nhp.expandedTerms.includes('millepertuis'));
  assert.ok(nhp.expandedTerms.includes('dextromethorphane'));

  const lice = expandClinicalTerms('poux');
  assert.ok(lice.expandedTerms.includes('gale'));
  assert.ok(lice.expandedTerms.includes('verrue'));

  const ramq = expandClinicalTerms('code exception ramq');
  assert.ok(ramq.expandedTerms.includes('exception'));
  assert.ok(ramq.expandedTerms.includes('ramq'));

  // Non-pollution checks
  const atorva = expandClinicalTerms('atorvastatine');
  for (const forbidden of ['bipolaire', 'lithium', 'lamotrigine', 'insomnie', 'daridorexant', 'zopiclone', 'lemborexant']) {
    assert.equal(atorva.expandedTerms.includes(forbidden), false, `atorvastatine polluted with "${forbidden}"`);
  }

  const met = expandClinicalTerms('metformine');
  for (const forbidden of ['poux', 'pediculose', 'gale', 'scabies', 'verrue', 'permethrine']) {
    assert.equal(met.expandedTerms.includes(forbidden), false, `metformine polluted with "${forbidden}"`);
  }
});

test('audit-swm-parity counts RamqCodeEntry and queryLocalSwmParity queries localhost without leaking tokens', async () => {
  const local = countLocalProtocolInventory(ROOT);
  assert.equal(local.packs['ramq-codes.json'], 1);
  assert.equal(local.entities.RamqCodeEntry, 5);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-audit-local-'));
  try {
    const fakeToken = 'synthetic-local-token-never-print';
    const tokenFile = path.join(tmpDir, 'auth.token');
    fs.writeFileSync(tokenFile, `${fakeToken}\n`, 'utf8');

    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
      if (init.body.includes('COUNT(*) AS ?triples')) {
        return new Response(JSON.stringify({ result: { bindings: [{ triples: { value: '100' }, subjects: { value: '10' } }] } }), { status: 200 });
      }
      if (init.body.includes('GROUP BY ?type')) {
        return new Response(JSON.stringify({ result: { bindings: [{ type: { value: `${PS}RamqCodeEntry` }, count: { value: '5' } }] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: { bindings: [] } }), { status: 200 });
    };

    const res = await queryLocalSwmParity({
      graphId: 'pharmasoins',
      fetchImpl: mockFetch,
      envPaths: [],
      tokenPath: tokenFile,
    });
    assert.equal(res.totalTriples, 100);
    assert.equal(res.classCounts.RamqCodeEntry, 5);
    assert.ok(calls.length >= 3);
    assert.ok(calls.every((c) => c.url === 'http://127.0.0.1:9200/api/query'));
    assert.ok(calls.every((c) => c.auth === `Bearer ${fakeToken}`));
    assert.equal(JSON.stringify(res).includes(fakeToken), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
