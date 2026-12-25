import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateTravelDestinationCatalog } from '../clinical/shared/travel-destinations.mjs';
import { mergeGacTravelAdvisories } from '../scripts/refresh-travel-advisories.mjs';
import {
  classifyLegacyKaForPrune,
  mapSubjectToCanonicalKaName,
} from '../scripts/prune-legacy-swm-duplicates.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TRAVEL_PATH = path.join(ROOT, 'protocols', 'travel-destinations', 'quebec-travel-destinations.json');
const SERVICE_PATH = path.join(ROOT, 'deploy', 'oracle-vps', 'pharmasoins-refresh.service');
const TIMER_PATH = path.join(ROOT, 'deploy', 'oracle-vps', 'pharmasoins-refresh.timer');

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const PS = 'https://pharmasoins.ca/ontology#';

function loadRealTravelCatalog() {
  return JSON.parse(fs.readFileSync(TRAVEL_PATH, 'utf8'));
}

function buildMatchingGacPayload(catalog, overrides = {}) {
  const data = {};
  for (const dest of catalog.destinations) {
    const gacCit = dest.citations.find(
      (c) => c.id.endsWith('-gac') || /voyage\.gc\.ca|travel\.gc\.ca/i.test(c.url),
    );
    data[dest.iso2] = {
      'country-iso': dest.iso2,
      'advisory-state': 0,
      'date-published': {
        date: `${gacCit?.publishedDate || '2026-12-01'} 10:00:00`,
      },
      ...(overrides[dest.iso2] || {}),
    };
  }
  return { metadata: { generated: '2026-12-25' }, data };
}

test('mergeGacTravelAdvisories: unchanged GAC dates return changed=false and preserve all 57 destinations', () => {
  const catalog = loadRealTravelCatalog();
  const originalSnapshot = JSON.stringify(catalog);
  const gacJson = buildMatchingGacPayload(catalog);

  const res = mergeGacTravelAdvisories(catalog, gacJson, {
    forceTouch: false,
    today: '2026-12-25',
  });

  assert.equal(res.changed, false);
  assert.equal(res.updatedCitations, 0);
  assert.equal(res.sha256Before, res.sha256After);
  assert.equal(res.catalog.destinations.length, 57);
  assert.equal(res.matchedDestinations, 57);
  assert.equal(res.catalog.effectiveDate, catalog.effectiveDate);
  assert.equal(JSON.stringify(catalog), originalSnapshot);
  assert.equal(validateTravelDestinationCatalog(res.catalog).ok, true);
});

test('mergeGacTravelAdvisories: updated GAC date sets changed=true and passes schema validation', () => {
  const catalog = loadRealTravelCatalog();
  const gacJson = buildMatchingGacPayload(catalog, {
    MX: { 'date-published': { date: '2026-12-24 14:30:00' } },
  });
  // Ensure sub-region entry PT-20 never overrides country-level PT
  gacJson.data['PT-20'] = {
    'country-iso': 'PT',
    'date-published': { date: '2020-01-01 00:00:00' },
  };

  const res = mergeGacTravelAdvisories(catalog, gacJson, { today: '2026-12-25' });

  assert.equal(res.changed, true);
  assert.equal(res.updatedCitations, 1);
  assert.notEqual(res.sha256Before, res.sha256After);
  assert.equal(res.catalog.effectiveDate, '2026-12-25');
  assert.equal(res.catalog.provenance.lastReviewedAt, '2026-12-25');
  assert.equal(res.catalog.destinations.length, 57);

  const mx = res.catalog.destinations.find((d) => d.id === 'mexico');
  const mxGac = mx.citations.find((c) => c.id === 'mx-gac');
  assert.equal(mxGac.publishedDate, '2026-12-24');
  assert.equal(mx.retrievedAt, '2026-12-25');

  const pt = res.catalog.destinations.find((d) => d.iso2 === 'PT');
  if (pt) {
    const ptGac = pt.citations.find((c) => c.id.endsWith('-gac'));
    assert.notEqual(ptGac?.publishedDate, '2020-01-01');
  }

  assert.equal(validateTravelDestinationCatalog(res.catalog).ok, true);
});

test('mergeGacTravelAdvisories: forceTouch=true marks changed=true and refreshes top-level review dates', () => {
  const catalog = loadRealTravelCatalog();
  const gacJson = buildMatchingGacPayload(catalog);

  const res = mergeGacTravelAdvisories(catalog, gacJson, {
    forceTouch: true,
    today: '2026-12-25',
  });

  assert.equal(res.changed, true);
  assert.equal(res.updatedCitations, 0);
  assert.equal(res.catalog.effectiveDate, '2026-12-25');
  assert.equal(res.catalog.provenance.lastReviewedAt, '2026-12-25');
  assert.equal(res.catalog.destinations.length, 57);
  assert.equal(validateTravelDestinationCatalog(res.catalog).ok, true);
});

test('classifyLegacyKaForPrune: prunes verified duplicate *Sha256 when canonical exists', () => {
  const subject = 'https://pharmasoins.ca/ka/safety-alerts/health-canada-pharmacy-recalls';
  const res = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0042',
    quads: [
      { subject, predicate: RDF_TYPE, object: `${PS}SafetyAlertCatalog` },
      { subject, predicate: `${PS}safetyAlertSha256`, object: 'a'.repeat(64) },
      { subject: `${subject}#hc-1`, predicate: RDF_TYPE, object: `${PS}SafetyAlert` },
    ],
    duplicateSubjects: new Set([subject]),
    canonicalKaExists: true,
  });

  assert.equal(res.action, 'prune');
  assert.equal(res.category, 'duplicate-sha256');
});

test('classifyLegacyKaForPrune: refuses duplicate *Sha256 when canonical KA is missing', () => {
  const subject = 'https://pharmasoins.ca/ka/travel-dest/quebec-travel-destinations';
  const res = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0010',
    quads: [
      { subject, predicate: `${PS}travelDestSha256`, object: 'b'.repeat(64) },
      { subject: `${subject}#mx`, predicate: RDF_TYPE, object: `${PS}TravelDestination` },
    ],
    duplicateSubjects: new Set([subject]),
    canonicalKaExists: false,
  });

  assert.equal(res.action, 'keep');
  assert.equal(res.category, 'unique-asset');
  assert.deepEqual(res.missingCanonicals, [subject]);
});

test('classifyLegacyKaForPrune: refuses duplicate *Sha256 bundled with non-duplicate *Sha256 or unrelated class', () => {
  const dupSubject = 'https://pharmasoins.ca/ka/safety-alerts/health-canada-pharmacy-recalls';
  const nonDupSubject = 'https://pharmasoins.ca/ka/drug-ref/bill67-drug-labels';

  const bundledSha = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0050',
    quads: [
      { subject: dupSubject, predicate: `${PS}safetyAlertSha256`, object: 'a'.repeat(64) },
      { subject: nonDupSubject, predicate: `${PS}drugRefSha256`, object: 'c'.repeat(64) },
    ],
    duplicateSubjects: new Set([dupSubject]),
    canonicalKaExists: true,
  });
  assert.equal(bundledSha.action, 'keep');
  assert.equal(bundledSha.category, 'mixed-asset');

  const bundledUnique = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0051',
    quads: [
      { subject: dupSubject, predicate: `${PS}safetyAlertSha256`, object: 'a'.repeat(64) },
      { subject: 'https://pharmasoins.ca/ka/dpd/00001234', predicate: RDF_TYPE, object: `${PS}ProductMetadata` },
    ],
    duplicateSubjects: new Set([dupSubject]),
    canonicalKaExists: true,
  });
  assert.equal(bundledUnique.action, 'keep');
  assert.equal(bundledUnique.category, 'mixed-asset');
});

test('classifyLegacyKaForPrune: prunes pure legacy SafetyAlert and refuses mixed legacy assets', () => {
  const pure = classifyLegacyKaForPrune({
    kaName: 'migrated-legacy-swm-0007',
    quads: [
      {
        subject: 'https://aipharmagent.org/healthcanada/recall-12345',
        predicate: RDF_TYPE,
        object: `${PS}SafetyAlert`,
      },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: false,
  });
  assert.equal(pure.action, 'prune');
  assert.equal(pure.category, 'legacy-safety-alert');

  const mixedDpd = classifyLegacyKaForPrune({
    kaName: 'migrated-legacy-swm-0008',
    quads: [
      {
        subject: 'https://aipharmagent.org/healthcanada/recall-12345',
        predicate: RDF_TYPE,
        object: `${PS}SafetyAlert`,
      },
      {
        subject: 'https://pharmasoins.ca/ka/dpd/00123456',
        predicate: RDF_TYPE,
        object: `${PS}ProductMetadata`,
      },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: false,
  });
  assert.equal(mixedDpd.action, 'keep');
  assert.equal(mixedDpd.category, 'mixed-asset');

  const mixedProto = classifyLegacyKaForPrune({
    kaName: 'migrated-legacy-swm-0009',
    quads: [
      {
        subject: 'https://aipharmagent.org/healthcanada/recall-99999',
        predicate: RDF_TYPE,
        object: `${PS}SafetyAlert`,
      },
      {
        subject: 'https://pharmasoins.ca/ka/protocol/pl67-uti',
        predicate: RDF_TYPE,
        object: `${PS}ClinicalProtocol`,
      },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: false,
  });
  assert.equal(mixedProto.action, 'keep');
  assert.equal(mixedProto.category, 'mixed-asset');
});

test('classifyLegacyKaForPrune: prunes superseded-by-canonical when 100% covered and fails closed when partially covered or mixed', () => {
  const subject = 'https://pharmasoins.ca/ka/guideline/diabete-type-2';
  const covered = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0067',
    quads: [
      { subject, predicate: RDF_TYPE, object: `${PS}ClinicalGuideline` },
      { subject, predicate: `${PS}guidelineSha256`, object: 'd'.repeat(64) },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: new Set([subject]),
    canonicalCoversAllSubjects: new Set([subject]),
  });
  assert.equal(covered.action, 'prune');
  assert.equal(covered.category, 'superseded-by-canonical');

  const partial = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0067',
    quads: [
      { subject, predicate: RDF_TYPE, object: `${PS}ClinicalGuideline` },
      { subject, predicate: `${PS}guidelineSha256`, object: 'd'.repeat(64) },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: new Set([subject]),
    canonicalCoversAllSubjects: new Set(),
  });
  assert.equal(partial.action, 'keep');
  assert.equal(partial.category, 'unique-asset');

  const mixed = classifyLegacyKaForPrune({
    kaName: 'migrated-swm-0067',
    quads: [
      { subject, predicate: RDF_TYPE, object: `${PS}ClinicalGuideline` },
      { subject, predicate: `${PS}guidelineSha256`, object: 'd'.repeat(64) },
      { subject: 'https://pharmasoins.ca/ka/dpd/95103', predicate: RDF_TYPE, object: `${PS}ProductMetadata` },
    ],
    duplicateSubjects: new Set(),
    canonicalKaExists: new Set([subject]),
    canonicalCoversAllSubjects: new Set([subject]),
  });
  assert.equal(mixed.action, 'keep');
  assert.equal(mixed.category, 'mixed-asset');
});

test('mapSubjectToCanonicalKaName matches compile-protocols-to-dkg.mjs naming rules', () => {
  assert.equal(
    mapSubjectToCanonicalKaName('https://pharmasoins.ca/ka/safety-alerts/health-canada-pharmacy-recalls'),
    'safety-alerts-health-canada-pharmacy-recalls',
  );
  assert.equal(
    mapSubjectToCanonicalKaName('https://pharmasoins.ca/ka/drug-ref/bill67-drug-labels'),
    'drugref-bill67-drug-labels',
  );
  assert.equal(
    mapSubjectToCanonicalKaName('https://pharmasoins.ca/ka/counter-matrices/do-not-crush-matrix'),
    'do-not-crush-matrix',
  );
  assert.equal(
    mapSubjectToCanonicalKaName('https://pharmasoins.ca/ka/ramq-codes/quebec-ramq-codes'),
    'ramq-codes-quebec',
  );
  assert.equal(
    mapSubjectToCanonicalKaName('https://pharmasoins.ca/ka/travel-dest/quebec-travel-destinations'),
    'travel-dest-quebec-travel-destinations',
  );
});

test('systemd refresh service and timer units use strict LF and contain no secrets or personal paths', () => {
  const serviceText = fs.readFileSync(SERVICE_PATH, 'utf8');
  const timerText = fs.readFileSync(TIMER_PATH, 'utf8');

  assert.equal(serviceText.includes('\r'), false, 'service file must use LF line endings');
  assert.equal(timerText.includes('\r'), false, 'timer file must use LF line endings');

  assert.match(serviceText, /^Type=oneshot$/m);
  assert.match(serviceText, /^WorkingDirectory=\/root\/pharmasoins-cg$/m);
  assert.match(serviceText, /^EnvironmentFile=\/root\/pharmasoins-cg\/\.env$/m);
  assert.match(serviceText, /^ExecStart=\/usr\/bin\/node \/root\/pharmasoins-cg\/scripts\/oracle-auto-refresh\.mjs --graph 0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155\/pharmasoins --status-file \/root\/pharmasoins-cg\/data\/oracle-refresh-status\.json --json$/m);
  assert.match(serviceText, /^Nice=10$/m);
  assert.match(serviceText, /^TimeoutStartSec=600$/m);

  assert.match(timerText, /^OnCalendar=\*-\*-\* 05:15:00 UTC$/m);
  assert.match(timerText, /^RandomizedDelaySec=15m$/m);
  assert.match(timerText, /^Persistent=true$/m);
  assert.match(timerText, /^WantedBy=timers\.target$/m);

  for (const [label, content] of [['service', serviceText], ['timer', timerText]]) {
    assert.equal(content.includes('PharmaSoins'), false, `${label} must spell Pharmasoins with lowercase s`);
    assert.doesNotMatch(content, /[A-Za-z]:\\|\/Users\/|\/home\/|DKG_API_TOKEN=|Bearer\s+/i);
  }
});
