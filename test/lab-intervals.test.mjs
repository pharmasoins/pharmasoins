import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAB_PANELS } from '../clinical/shared/clinical-metrics.mjs';
import {
  FORBIDDEN_BASE_DOMAINS,
  LAB_INTERVALS_V1_SCHEMA_VERSION,
  evaluateLabValue,
  validateLabIntervalCatalog,
} from '../clinical/shared/lab-intervals.mjs';
import { compileLabIntervalsToTriples } from '../scripts/compile-protocols-to-dkg.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';
import {
  clearPharmasoinsGraphCache,
  lookupLabInterval,
  searchClinicalKnowledge,
} from '../pharmasoins-graph.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_PATH = path.join(ROOT, 'protocols', 'lab-intervals', 'quebec-si-lab-intervals.json');
const PS = 'https://pharmasoins.ca/ontology#';

function clonePack() {
  return JSON.parse(fs.readFileSync(PACK_PATH, 'utf8'));
}

test('committed quebec-si-lab-intervals.json validates and covers all 44 LAB_PANELS analytes with matching SI units', () => {
  const doc = clonePack();
  const res = validateLabIntervalCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, LAB_INTERVALS_V1_SCHEMA_VERSION);
  assert.ok(doc.intervals.length >= 55, `expected >= 55 analytes, got ${doc.intervals.length}`);

  const byCode = new Map(doc.intervals.map((entry) => [entry.analyteCode, entry]));
  let expectedCount = 0;
  for (const panel of LAB_PANELS) {
    for (const lab of panel.labs) {
      expectedCount += 1;
      const found = byCode.get(lab.id);
      assert.ok(found, `Missing LAB_PANELS analyte ${panel.id}/${lab.id}`);
      assert.equal(found.panel, panel.id, `Panel mismatch for ${lab.id}`);
      assert.equal(found.siUnit, lab.unit, `SI unit mismatch for ${lab.id}`);
    }
  }
  assert.equal(expectedCount, 44);
  for (const tdmCode of [
    'lithium_tdm',
    'digoxine_tdm',
    'vancomycine_tdm',
    'phenytoine_tdm',
    'carbamazepine_tdm',
    'acide_valproique_tdm',
    'theophylline_tdm',
  ]) {
    assert.ok(byCode.has(tdmCode), `Missing TDM analyte ${tdmCode}`);
  }
});

test('validateLabIntervalCatalog rejects forbidden domains, inverted ranges, missing 911/811, and PHI strings', () => {
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('reclamacie.com'));
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('appsq.org'));

  {
    const bad = clonePack();
    bad.intervals[0].citations[0].url = 'https://reclamacie.com/labo';
    const res = validateLabIntervalCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /reclamacie\.com|forbidden/i);
  }
  {
    const bad = clonePack();
    bad.provenance.cleanRoomBasis = 'Adapted cleanly after checking appsq.org guide.';
    const res = validateLabIntervalCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /forbidden/i);
  }
  {
    const bad = clonePack();
    bad.intervals[0].referenceRanges[0].low = 50;
    bad.intervals[0].referenceRanges[0].high = 10;
    const res = validateLabIntervalCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /low.*high/i);
  }
  {
    const bad = clonePack();
    bad.disclaimer.fr = 'Vérifiez toujours le rapport du laboratoire.';
    const res = validateLabIntervalCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /911.*811|811/);
  }
  {
    const bad = clonePack();
    bad.intervals[0].samplingNotes = {
      fr: 'Patient ABCD12345678 tel 514-555-0199 test@example.com',
      en: 'Patient ABCD12345678 tel 514-555-0199 test@example.com',
    };
    const res = validateLabIntervalCatalog(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /RAMQ/);
    assert.match(res.errors.join('\n'), /email/i);
    assert.match(res.errors.join('\n'), /phone/i);
  }
});

test('evaluateLabValue distinguishes in-range, low, high, critical-low, critical-high, and refuses unit mismatches', () => {
  const doc = clonePack();
  const k = doc.intervals.find((i) => i.analyteCode === 'k');
  const glucose = doc.intervals.find((i) => i.analyteCode === 'glucose');
  const inr = doc.intervals.find((i) => i.analyteCode === 'inr');

  assert.equal(evaluateLabValue(k, { value: 4.2, unit: 'mmol/L' }).status, 'in-range');
  assert.equal(evaluateLabValue(k, { value: 3.1, unit: 'mmol/L' }).status, 'low');
  assert.equal(evaluateLabValue(k, { value: 5.5, unit: 'mmol/L' }).status, 'high');
  assert.equal(evaluateLabValue(k, { value: 2.3, unit: 'mmol/L' }).status, 'critical-low');
  assert.equal(evaluateLabValue(k, { value: 6.8, unit: 'mmol/L' }).status, 'critical-high');

  const kMismatch = evaluateLabValue(k, { value: 4.2, unit: 'mg/dL' });
  assert.equal(kMismatch.status, 'unit-mismatch');
  assert.equal(kMismatch.expectedUnit, 'mmol/L');

  const glcMismatch = evaluateLabValue(glucose, { value: 95, unit: 'mg/dL' });
  assert.equal(glcMismatch.status, 'unit-mismatch');
  assert.equal(glcMismatch.expectedUnit, 'mmol/L');

  assert.equal(evaluateLabValue(inr, { value: 2.5, unit: '' }).status, 'in-range');
  assert.equal(evaluateLabValue(inr, { value: 5.1 }).status, 'critical-high');
});

test('compileLabIntervalsToTriples compiles deterministically with expected RDF types and SHA-256 predicate', () => {
  const doc = clonePack();
  const triplesA = compileLabIntervalsToTriples(doc);
  const triplesB = compileLabIntervalsToTriples(doc);
  assert.deepEqual(triplesA, triplesB);
  assert.ok(triplesA.length > 2000, `expected > 2000 triples, got ${triplesA.length}`);

  const joined = triplesA.join('\n');
  assert.ok(joined.includes(`<${PS}LabIntervalCatalog>`));
  assert.ok(joined.includes(`<${PS}LabInterval>`));
  assert.ok(joined.includes(`<${PS}labIntervalSha256>`));
  assert.ok(joined.includes(`<${PS}LabReferenceRange>`));
  assert.ok(joined.includes(`<${PS}Citation>`));
});

test('lookupLabInterval and searchClinicalKnowledge query mocked SWM bindings cleanly and reject PHI', async () => {
  clearPharmasoinsGraphCache();
  const doc = clonePack();
  const sampleSubset = doc.intervals.filter((i) => ['lithium_tdm', 'k', 'creatinine'].includes(i.analyteCode));

  const mockSparql = async (_method, _path, body) => {
    const q = String(body?.sparql || '');
    if (q.includes('?lab a ps:LabInterval') && q.includes('dcterms:identifier ?id')) {
      return {
        results: {
          bindings: sampleSubset.map((entry) => ({
            lab: { value: `https://pharmasoins.ca/ka/lab-intervals/${doc.id}#lab/${entry.id}` },
            id: { value: entry.id },
            analyteCode: { value: entry.analyteCode },
            panel: { value: entry.panel },
            category: { value: entry.category },
            siUnit: { value: entry.siUnit },
            ...(entry.conventionalUnit ? { convUnit: { value: entry.conventionalUnit } } : {}),
            ...(entry.conversionToConventional ? { convFactor: { value: String(entry.conversionToConventional.factor) } } : {}),
            ...(entry.criticalThresholds?.low !== null && entry.criticalThresholds?.low !== undefined ? { critLow: { value: String(entry.criticalThresholds.low) } } : {}),
            ...(entry.criticalThresholds?.high !== null && entry.criticalThresholds?.high !== undefined ? { critHigh: { value: String(entry.criticalThresholds.high) } } : {}),
            retrievedAt: { value: entry.retrievedAt },
            ttlDays: { value: String(entry.ttlDays) },
          })),
        },
      };
    }
    if (q.includes('?lab a ps:LabInterval') && q.includes('VALUES ?pred { ps:analyteName')) {
      const bindings = [];
      for (const entry of sampleSubset) {
        const uri = `https://pharmasoins.ca/ka/lab-intervals/${doc.id}#lab/${entry.id}`;
        bindings.push({ lab: { value: uri }, pred: { value: `${PS}analyteName` }, val: { value: entry.name.fr, 'xml:lang': 'fr' } });
        bindings.push({ lab: { value: uri }, pred: { value: `${PS}analyteName` }, val: { value: entry.name.en, 'xml:lang': 'en' } });
        for (const a of entry.aliases) {
          bindings.push({ lab: { value: uri }, pred: { value: `${PS}alias` }, val: { value: a } });
        }
        bindings.push({ lab: { value: uri }, pred: { value: `${PS}pharmacistRole` }, val: { value: entry.clinicalSignificance.pharmacistRole.fr, 'xml:lang': 'fr' } });
        if (entry.samplingNotes) {
          bindings.push({ lab: { value: uri }, pred: { value: `${PS}samplingNotes` }, val: { value: entry.samplingNotes.fr, 'xml:lang': 'fr' } });
        }
        if (entry.criticalThresholds?.action) {
          bindings.push({ lab: { value: uri }, pred: { value: `${PS}criticalAction` }, val: { value: entry.criticalThresholds.action.fr, 'xml:lang': 'fr' } });
        }
        for (const m of entry.relatedMedications) {
          bindings.push({ lab: { value: uri }, pred: { value: `${PS}relatedMedication` }, val: { value: m } });
        }
      }
      return { results: { bindings } };
    }
    if (q.includes('ps:hasReferenceRange')) {
      const bindings = [];
      for (const entry of sampleSubset) {
        const uri = `https://pharmasoins.ca/ka/lab-intervals/${doc.id}#lab/${entry.id}`;
        entry.referenceRanges.forEach((rng, idx) => {
          const rUri = `${uri}/range/${idx}`;
          bindings.push({ lab: { value: uri }, rng: { value: rUri }, pred: { value: `${PS}population` }, val: { value: rng.population.fr, 'xml:lang': 'fr' } });
          bindings.push({ lab: { value: uri }, rng: { value: rUri }, pred: { value: `${PS}sex` }, val: { value: rng.sex } });
          if (rng.low !== null) bindings.push({ lab: { value: uri }, rng: { value: rUri }, pred: { value: `${PS}lowValue` }, val: { value: String(rng.low) } });
          if (rng.high !== null) bindings.push({ lab: { value: uri }, rng: { value: rUri }, pred: { value: `${PS}highValue` }, val: { value: String(rng.high) } });
        });
      }
      return { results: { bindings } };
    }
    if (q.includes('ps:clinicalSignificanceLow')) {
      return { results: { bindings: [] } };
    }
    if (q.includes('ps:hasCitation')) {
      const bindings = [];
      for (const entry of sampleSubset) {
        const uri = `https://pharmasoins.ca/ka/lab-intervals/${doc.id}#lab/${entry.id}`;
        entry.citations.forEach((c, idx) => {
          bindings.push({
            lab: { value: uri },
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

  const tdmRes = await lookupLabInterval({ panel: 'tdm', query: 'lithémie', language: 'fr', request: mockSparql });
  assert.equal(tdmRes.items.length, 1);
  assert.equal(tdmRes.items[0].analyteCode, 'lithium_tdm');
  assert.equal(tdmRes.items[0].siUnit, 'mmol/L');
  assert.ok(tdmRes.items[0].referenceRanges.length >= 2);
  assert.ok(tdmRes.items[0].citations.length >= 1);

  const medRes = await lookupLabInterval({ medication: 'Spironolactone', language: 'fr', request: mockSparql });
  assert.equal(medRes.items.length, 1);
  assert.equal(medRes.items[0].analyteCode, 'k');

  const semLab = await searchClinicalKnowledge({
    query: 'lithium bilan renal creatinine',
    includeCatalog: false,
    language: 'fr',
    request: mockSparql,
  });
  assert.ok(semLab.matchedLabIntervals.length >= 2);
  assert.ok(semLab.matchedLabIntervals.some((l) => l.analyteCode === 'lithium_tdm'));

  const semUnrelated = await searchClinicalKnowledge({
    query: 'mal de gorge streptocoque fievre',
    includeCatalog: false,
    language: 'fr',
    request: mockSparql,
  });
  assert.equal(semUnrelated.matchedLabIntervals.length, 0);

  await assert.rejects(() => lookupLabInterval({ query: 'ABCD12345678', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupLabInterval({ query: 'clinician@example.com', request: mockSparql }), /Patient-identifying/i);
  await assert.rejects(() => lookupLabInterval({ query: '514-555-0199', request: mockSparql }), /Patient-identifying/i);
});

test('auditSourcesAndFreshness includes lab-intervals catalog cleanly', () => {
  const report = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
  });
  assert.equal(report.ok, true);
  assert.equal(report.packCounts.byFolder['lab-intervals'].total, 1);
  assert.equal(report.packCounts.byFolder['lab-intervals'].stale, 0);
});
