import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  compileProtocolToTriples,
  compileDecisionTreeToTriples,
  compileBillingReferenceListsToTriples,
  compileCatalogToTriples,
  compileDpdProductsToTriples,
  pushCompiledAssetsOverSsh,
} from '../scripts/compile-protocols-to-dkg.mjs';
import { auditAllProtocols } from '../scripts/audit-protocols.mjs';
import { summarizeSignoffStatus, generateSignoffPacket } from '../scripts/signoff-protocol.mjs';
import { collectCitationUrls, auditCitationUrls } from '../scripts/verify-citation-urls.mjs';
import { PROTOCOL_V2_SCHEMA_VERSION } from '../clinical/shared/protocols.mjs';
import { PL67_DECISION_TREES } from '../clinical/shared/pl67-decision-trees.mjs';

function makeMinimalV2() {
  return {
    schemaVersion: PROTOCOL_V2_SCHEMA_VERSION,
    id: 'test-compile-protocol',
    title: { fr: 'Protocole test\nFR', en: 'Test protocol "EN"' },
    framework: 'PL67',
    category: 'minor-ailment-pl67',
    clinicalDomains: ['dermatologie'],
    verificationStatus: 'community-proposed',
    effectiveDate: '2026-12-07',
    summary: { fr: 'Résumé propre de test.', en: 'Clean test summary.' },
    emergencyRouting: {
      emergencyNumber: '911',
      infoSanteNumber: '811',
      emergencyGuidance: { fr: 'Appeler 911 en urgence.', en: 'Call 911 in emergency.' },
      infoSanteGuidance: { fr: 'Appeler 811 au besoin.', en: 'Call 811 as needed.' },
    },
    provenance: {
      curationMode: 'automatically curated; not human verified',
      cleanRoomBasis: 'Clean-room authored from INESSS and OPQ.',
      humanVerification: 'unverified',
      lastReviewedAt: '2026-12-07',
    },
    regulatoryEligibility: {
      framework: 'PL67',
      activeLawSummary: { fr: 'Cadre PL 67 actif.', en: 'Active PL 67 framework.' },
      prerequisites: [
        { id: 'p1', label: { fr: 'Critère clinique validé.', en: 'Validated clinical criterion.' }, citationRef: 'opq' },
      ],
      legalExclusions: [
        { id: 'e1', label: { fr: 'Exclusion pédiatrique < 2 ans.', en: 'Pediatric exclusion < 2 yrs.' }, citationRef: 'opq' },
      ],
      documentationRequired: [{ fr: 'Note clinique locale.', en: 'Local clinical note.' }],
      physicianCommunicationRequired: false,
    },
    citations: [
      {
        id: 'opq',
        authority: 'OPQ',
        title: 'Normes d’exercice',
        url: 'https://www.opq.org/',
        publishedDate: '2026-12-07',
      },
    ],
    intakeQuestions: [
      { id: 'severe_pain', type: 'boolean', label: { fr: 'Douleur sévère ?', en: 'Severe pain?' } },
    ],
    redFlags: [
      {
        code: 'severe-pain',
        severity: 'urgent-911',
        label: { fr: 'Douleur sévère immédiate', en: 'Immediate severe pain' },
        when: { questionId: 'severe_pain', equals: true },
        citationRef: 'opq',
      },
    ],
    decisionTree: [
      {
        id: 'node-urgent',
        priority: 1,
        outcome: 'urgent-911',
        label: { fr: 'Référer au 911', en: 'Refer to 911' },
        rationale: { fr: 'Drapeau rouge aigu présent.', en: 'Acute red flag present.' },
        when: { any: [{ redFlagSeverity: 'urgent-911' }] },
        citationRef: 'opq',
      },
    ],
    therapeuticOptions: [
      {
        id: 'mupirocin-2pct',
        line: 'first-line',
        population: 'all',
        medicationInn: 'Mupirocin',
        route: 'Topical',
        regimen: { fr: 'Onguent 2 % TID', en: '2% ointment TID' },
        duration: { fr: '5 jours', en: '5 days' },
        citationRef: 'opq',
      },
    ],
    nonPharmacologic: [
      { id: 'hygiene', label: { fr: 'Hygiène douce locale.', en: 'Gentle local hygiene.' }, citationRef: 'opq' },
    ],
    followUpPlan: [
      {
        id: 'fu-48h',
        timeframe: { fr: '48 à 72 h', en: '48 to 72 h' },
        criteria: { fr: 'Persistance des lésions.', en: 'Persistent lesions.' },
        actionIfNotImproved: { fr: 'Consulter un médecin.', en: 'See a physician.' },
        citationRef: 'opq',
      },
    ],
    pl67Checklist: [
      { id: 'ck1', label: { fr: 'Vérifier les allergies.', en: 'Check allergies.' }, citationRef: 'opq' },
    ],
    actionTemplates: [
      { id: 'act1', label: { fr: 'Enregistrer dans le dossier local.', en: 'Save in local chart.' } },
    ],
  };
}

test('compileProtocolToTriples emits deterministic escaped N-Triples with 911/811 and curation label', () => {
  const proto = makeMinimalV2();
  const a = compileProtocolToTriples(proto);
  const b = compileProtocolToTriples(proto);
  assert.deepEqual(a, b);
  const joined = a.join('\n');
  assert.match(joined, /<https:\/\/pharmasoins\.ca\/ka\/protocol\/test-compile-protocol>/);
  assert.match(joined, /"automatically curated; not human verified"/);
  assert.match(joined, /"911"/);
  assert.match(joined, /"811"/);
  assert.match(joined, /"Protocole test\\nFR"@fr/);
  assert.match(joined, /"Test protocol \\"EN\\""@en/);
  assert.match(joined, /#TherapeuticRegimen>/);
  assert.match(joined, /"Mupirocin"/);
});

test('compileCatalogToTriples and compileDpdProductsToTriples preserve provenance and OGL attribution', () => {
  const cat = compileCatalogToTriples({
    references: [
      {
        id: 'inesss-ref-1',
        title: 'GUO Test',
        authority: 'INESSS',
        category: 'guo-pmn',
        accessType: 'free-public',
        isPdf: true,
        url: 'https://www.inesss.qc.ca/test.pdf',
        summary: { fr: 'Résumé', en: 'Summary' },
        keywords: ['test'],
      },
    ],
  });
  assert.ok(cat.some((line) => line.includes('ReferenceCatalogEntry')));

  const dpd = compileDpdProductsToTriples([
    {
      drugCode: 12345,
      din: '02245678',
      brandName: 'TESTMED',
      activeIngredients: 'AMOXICILLIN',
      sourceUrl: 'https://health-products.canada.ca/api/drug/drugproduct/?id=12345&lang=fr&type=json',
      matchedInns: ['Amoxicillin'],
    },
  ]);
  assert.ok(dpd.some((line) => line.includes('Open Government Licence – Canada')));
  assert.ok(dpd.some((line) => line.includes('"Amoxicillin"')));
  assert.ok(dpd.some((line) => line.includes('automatically curated; not human verified')));
});

test('pushCompiledAssetsOverSsh rejects unsafe host, graphId, and kaName before invoking ssh', () => {
  assert.throws(
    () => pushCompiledAssetsOverSsh([], { host: '-oProxyCommand=evil', graphId: 'pharmasoins' }),
    /Invalid SSH host/,
  );
  assert.throws(
    () => pushCompiledAssetsOverSsh([], { host: 'dkg.example.invalid', graphId: "bad'graph" }),
    /pharmasoins context graph/,
  );
  assert.throws(
    () => pushCompiledAssetsOverSsh([{ kaName: "bad'ka" }], { host: 'dkg.example.invalid', graphId: 'pharmasoins' }),
    /Invalid KA name/,
  );
});

test('auditAllProtocols detects forbidden boilerplate and lexical overlap with private corpus', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-audit-'));
  try {
    const protoDir = path.join(tmp, 'protocols', 'conditions');
    const corpusDir = path.join(tmp, 'private-corpus');
    fs.mkdirSync(protoDir, { recursive: true });
    fs.mkdirSync(corpusDir, { recursive: true });

    fs.writeFileSync(
      path.join(corpusDir, 'sample.md'),
      'Phrase unique de test copied directly verbatim into the clean protocol output without paraphrasing at all.',
    );

    const bad = makeMinimalV2();
    bad.summary.en = 'Phrase unique de test copied directly verbatim into the clean protocol output without paraphrasing at all.';
    fs.writeFileSync(path.join(protoDir, 'bad.json'), JSON.stringify(bad, null, 2));

    const res = auditAllProtocols({ root: tmp, privateCorpusDir: corpusDir, maxOverlapShingles: 2 });
    assert.equal(res.ok, false);
    assert.ok(res.results[0].errors.some((e) => e.includes('matching 8-word shingles')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auditAllProtocols passes across all committed clinical protocol JSON files', () => {
  const res = auditAllProtocols();
  assert.equal(res.ok, true, JSON.stringify(res.results.filter((r) => !r.ok)));
  assert.ok(res.results.length >= 40);
});

test('signoff-protocol enforces human pharmacist confirmation, blocks automated reviewers, and generates Wave 1 packet', async () => {
  const { applyProtocolSignoff, generateSignoffPacket } = await import('../scripts/signoff-protocol.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-signoff-test-'));
  try {
    const condDir = path.join(tmp, 'protocols', 'conditions');
    const docsDir = path.join(tmp, 'docs');
    fs.mkdirSync(condDir, { recursive: true });
    fs.mkdirSync(docsDir, { recursive: true });

    const proto = makeMinimalV2();
    const protoPath = path.join(condDir, `${proto.id}.json`);
    fs.writeFileSync(protoPath, `${JSON.stringify(proto, null, 2)}\n`, 'utf8');

    const reportPath = path.join(docsDir, 'pharmasoins-cg-build-report.md');
    fs.writeFileSync(
      reportPath,
      `| [ ] | \`${proto.id}\` | Test protocol | \`PL67\` | 1 | 1 | 0 | 1 | 1 | 1 | \`community-proposed\` |\n`,
      'utf8',
    );

    const dryRun = applyProtocolSignoff({ root: tmp, protocolId: proto.id, reportPath });
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.applied, false);
    assert.equal(JSON.parse(fs.readFileSync(protoPath, 'utf8')).verificationStatus, 'community-proposed');

    assert.throws(
      () => applyProtocolSignoff({
        root: tmp,
        protocolId: proto.id,
        reviewer: 'Dr. Claire Tremblay (OPQ #00000)',
        apply: true,
        confirmHumanReview: false,
        reportPath,
      }),
      /--confirm-human-pharmacist-review/,
    );

    assert.throws(
      () => applyProtocolSignoff({
        root: tmp,
        protocolId: proto.id,
        reviewer: 'AI Agent',
        apply: true,
        confirmHumanReview: true,
        reportPath,
      }),
      /Automated reviewer identity/,
    );

    const applied = applyProtocolSignoff({
      root: tmp,
      protocolId: proto.id,
      reviewer: 'Dr. Claire Tremblay (OPQ #00000)',
      reviewDate: '2026-12-07',
      notes: 'Synthetic unit-test review',
      apply: true,
      confirmHumanReview: true,
      reportPath,
    });
    assert.equal(applied.applied, true);
    assert.equal(applied.verificationStatus, 'pharmacist-verified');
    assert.equal(applied.reportRowUpdated, true);

    const updatedJson = JSON.parse(fs.readFileSync(protoPath, 'utf8'));
    assert.equal(updatedJson.verificationStatus, 'pharmacist-verified');
    assert.equal(updatedJson.provenance.humanVerification, 'pharmacist-verified');
    assert.equal(updatedJson.provenance.reviewedBy, 'Dr. Claire Tremblay (OPQ #00000)');
    assert.match(fs.readFileSync(reportPath, 'utf8'), new RegExp(`\\| \\[x\\] \\| \`${proto.id}\` .* \\| \`pharmacist-verified\` \\|`));

    const packet = generateSignoffPacket({ wave: 'wave1' });
    for (const id of [
      'pl67-conjonctivite-bacterienne',
      'pl67-douleur-legere-a-moderee',
      'pl67-dysfonction-erectile',
      'pl67-impetigo',
      'pl67-morsures-cutanees',
      'pl67-onychomycose',
      'pl67-pharyngite-streptocoque',
      'pl67-prophylaxie-pre-exposition-vih',
      'pl67-sinusite-bacterienne-aigue',
      'pl67-vaginose-bacterienne',
    ]) {
      assert.ok(packet.includes(id), `Wave 1 packet missing ${id}`);
    }
    assert.ok(packet.includes('911'));
    assert.ok(packet.includes('811'));
    assert.ok(packet.includes('community-proposed'));
    assert.ok(packet.includes('automatically curated; not human verified'));
    assert.ok(packet.includes('--confirm-human-pharmacist-review'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compileDecisionTreeToTriples and compileBillingReferenceListsToTriples emit deterministic zero-AQPP N-Triples', () => {
  for (const tree of Object.values(PL67_DECISION_TREES)) {
    const a = compileDecisionTreeToTriples(tree);
    const b = compileDecisionTreeToTriples(tree);
    assert.deepEqual(a, b);
    const joined = a.join('\n');
    assert.match(joined, /https:\/\/pharmasoins\.ca\/ontology#BillingDecisionTree>/);
    assert.match(joined, /"automatically curated; not human verified"/);
    assert.match(joined, /"911"/);
    assert.match(joined, /"811"/);
    assert.match(joined, /decisionTreeSha256>/);
    assert.equal(/aqpp/i.test(joined), false, `${tree.id} must not emit AQPP`);
  }

  const refsA = compileBillingReferenceListsToTriples();
  const refsB = compileBillingReferenceListsToTriples();
  assert.deepEqual(refsA, refsB);
  const refsJoined = refsA.join('\n');
  assert.match(refsJoined, /#BillingReferenceCatalog>/);
  assert.equal(refsA.filter((line) => line.includes('#BillingReferenceList>')).length, 4);
  assert.equal(refsA.filter((line) => line.includes('#BillingReferenceItem>')).length, 43);
  assert.equal(refsA.filter((line) => line.includes('#CoverageRegime>')).length, 4);
  assert.equal(refsA.filter((line) => line.includes('#ScopeCriterion>')).length, 3);
  assert.equal(/aqpp/i.test(refsJoined), false);
});

test('summarizeSignoffStatus returns exact wave counts and generateSignoffPacket renders waves 2, 3A, and 3B without AQPP', () => {
  const status = summarizeSignoffStatus();
  assert.equal(status.ok, true);
  assert.equal(status.total, 67);
  assert.equal(status.verified, 0);
  assert.equal(status.pending, 67);
  assert.equal(status.waves.wave1.total, 10);
  assert.equal(status.waves.wave1.verified, 0);
  assert.equal(status.waves.wave1.pending, 10);
  assert.equal(status.waves.wave1.packet, 'docs/signoff-wave1-pl67.md');
  assert.equal(status.waves.wave2.total, 21);
  assert.equal(status.waves.wave2.packet, 'docs/signoff-wave2-chronic.md');
  assert.equal(status.waves['wave3-pl31'].total, 9);
  assert.equal(status.waves['wave3-pl31'].packet, 'docs/signoff-wave3-pl31.md');
  assert.equal(status.waves['wave3-pl41'].total, 27);
  assert.equal(status.waves['wave3-pl41'].packet, 'docs/signoff-wave3-pl41.md');

  const waveChecks = [
    { wave: 'wave2', ids: ['chronic-anticoagulotherapie', 'chronic-anxiete-generalisee', 'chronic-depression-majeure', 'chronic-douleur-chronique', 'chronic-fibrillation-auriculaire', 'chronic-goutte', 'chronic-insomnie', 'chronic-insuffisance-cardiaque', 'chronic-maladie-coronarienne-sca', 'chronic-maladie-renale-chronique', 'chronic-osteoporose', 'chronic-tdah', 'chronic-thromboembolie-veineuse', 'chronic-trouble-bipolaire'], expectedHeading: 'Review Index (21 Conditions)' },
    { wave: 'wave3-pl31', ids: ['pl31-gonorrhee-chlamydia', 'pl31-zona'], expectedHeading: 'Wave 3A' },
    { wave: 'wave3-pl41', ids: ['pl41-infection-urinaire-femme', 'pl41-vaginite-levure'], expectedHeading: 'Wave 3B' },
  ];

  for (const check of waveChecks) {
    const packet = generateSignoffPacket({ wave: check.wave });
    assert.ok(packet.includes(check.expectedHeading), `${check.wave} missing heading "${check.expectedHeading}"`);
    for (const id of check.ids) {
      assert.ok(packet.includes(id), `${check.wave} packet missing ${id}`);
    }
    assert.ok(packet.includes('911'), `${check.wave} missing 911`);
    assert.ok(packet.includes('811'), `${check.wave} missing 811`);
    assert.ok(packet.includes('community-proposed'), `${check.wave} missing community-proposed`);
    assert.equal(/aqpp/i.test(packet), false, `${check.wave} packet must contain zero AQPP matches`);
  }
});

test('auditCitationUrls treats 200/403 as passing (with HEAD->GET fallback) and fails on 404', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-url-audit-'));
  try {
    const condDir = path.join(tmp, 'protocols', 'conditions');
    fs.mkdirSync(condDir, { recursive: true });

    const proto = makeMinimalV2();
    proto.citations = [
      { id: 'c-ok', authority: 'OPQ', title: 'OK Ref', url: 'https://ok.example.invalid/doc', publishedDate: '2026-12-07' },
      { id: 'c-waf', authority: 'INESSS', title: 'WAF Ref', url: 'https://waf.example.invalid/doc', publishedDate: '2026-12-07' },
    ];
    fs.writeFileSync(path.join(condDir, `${proto.id}.json`), JSON.stringify(proto, null, 2), 'utf8');

    const calls = [];
    const mockFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', hasSignal: Boolean(init.signal) });
      if (url === 'https://ok.example.invalid/doc') return { status: 200, url };
      if (url === 'https://waf.example.invalid/doc') return { status: 403, url };
      if (url === 'https://missing.example.invalid/doc') return { status: 404, url };
      return { status: 500, url };
    };

    const passReport = await auditCitationUrls({ root: tmp, includeCatalog: false, concurrency: 2, fetchImpl: mockFetch });
    assert.equal(passReport.ok, true);
    assert.equal(passReport.total, 2);
    assert.equal(passReport.okCount, 1);
    assert.equal(passReport.brokenCount, 0);
    assert.equal(passReport.wafOrNetworkCount, 1);
    assert.equal(passReport.wafOrNetwork[0].url, 'https://waf.example.invalid/doc');
    assert.equal(passReport.wafOrNetwork[0].status, 403);
    assert.deepEqual(
      calls.filter((c) => c.url === 'https://waf.example.invalid/doc').map((c) => c.method),
      ['HEAD', 'GET'],
    );
    assert.ok(calls.every((c) => c.hasSignal));

    fs.writeFileSync(
      path.join(tmp, 'protocols', 'references-catalog.json'),
      JSON.stringify({
        references: [
          { id: 'ref-ok-dup', url: 'https://ok.example.invalid/doc' },
          { id: 'ref-broken', url: 'https://missing.example.invalid/doc' },
        ],
      }, null, 2),
      'utf8',
    );

    const collected = collectCitationUrls({ root: tmp, includeCatalog: true });
    assert.equal(collected.length, 3);
    assert.deepEqual(
      collected.find((item) => item.url === 'https://ok.example.invalid/doc')?.sources,
      ['catalog:ref-ok-dup', 'protocol:test-compile-protocol#c-ok'],
    );

    const failReport = await auditCitationUrls({ root: tmp, includeCatalog: true, concurrency: 2, fetchImpl: mockFetch });
    assert.equal(failReport.ok, false);
    assert.equal(failReport.total, 3);
    assert.equal(failReport.okCount, 1);
    assert.equal(failReport.brokenCount, 1);
    assert.equal(failReport.wafOrNetworkCount, 1);
    assert.equal(failReport.broken[0].url, 'https://missing.example.invalid/doc');
    assert.equal(failReport.broken[0].status, 404);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
