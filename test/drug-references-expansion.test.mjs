import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DRUG_REFERENCE_V1_SCHEMA_VERSION,
  FORBIDDEN_BASE_DOMAINS,
  summarizeDrugReferenceCatalog,
  validateDrugReferenceCatalog,
} from '../clinical/shared/drug-references.mjs';
import { compileDrugReferencesToTriples } from '../scripts/compile-protocols-to-dkg.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DR_DIR = path.join(ROOT, 'protocols', 'drug-references');
const EXTENDED_PATH = path.join(DR_DIR, 'extended-bill67-chronic-drug-labels.json');
const PS = 'https://pharmasoins.ca/ontology#';

function readExtendedCatalog() {
  return JSON.parse(fs.readFileSync(EXTENDED_PATH, 'utf8'));
}

test('extended-bill67-chronic-drug-labels.json validates strictly with >= 56 entries and clean provenance', () => {
  const doc = readExtendedCatalog();
  const res = validateDrugReferenceCatalog(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, DRUG_REFERENCE_V1_SCHEMA_VERSION);
  assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified');
  assert.equal(doc.provenance.humanVerification, 'unverified');

  const summary = summarizeDrugReferenceCatalog(doc);
  assert.equal(summary.totalEntries, 56);
  assert.ok(summary.entriesWithDins >= 52, `expected >= 52 entries with live DPD DINs, got ${summary.entriesWithDins}`);
  assert.ok(summary.entriesWithSourceQuote >= 50, `expected >= 50 verbatim sourceQuotes, got ${summary.entriesWithSourceQuote}`);
});

test('all drug reference catalogs achieve 100% real clinical protocol coverage with zero duplicate IDs or forbidden hosts', () => {
  const catalogFiles = fs.readdirSync(DR_DIR)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
    .sort();
  assert.equal(catalogFiles.length, 7);

  const seenIds = new Set();
  const coveredProtocols = new Set();
  const entryIds = new Set();

  for (const file of catalogFiles) {
    const doc = JSON.parse(fs.readFileSync(path.join(DR_DIR, file), 'utf8'));
    const check = validateDrugReferenceCatalog(doc);
    assert.equal(check.ok, true, `${file}: ${check.errors.join('\n')}`);
    for (const entry of doc.entries ?? []) {
      assert.equal(seenIds.has(entry.id), false, `duplicate DrugReference id "${entry.id}" in ${file}`);
      seenIds.add(entry.id);
      entryIds.add(entry.id);
      for (const p of entry.relatedProtocolIds ?? []) coveredProtocols.add(p);
    }
  }

  assert.equal(entryIds.size, 355);

  // Assert all 56 non-template clinical protocols in protocols/conditions/*.json are covered
  const condDir = path.join(ROOT, 'protocols', 'conditions');
  const realProtocols = [];
  const uncoveredProtocols = [];
  for (const file of fs.readdirSync(condDir).filter((f) => f.endsWith('.json')).sort()) {
    const proto = JSON.parse(fs.readFileSync(path.join(condDir, file), 'utf8'));
    if (proto.verificationStatus === 'draft-template') continue;
    realProtocols.push(proto.id);
    if (!coveredProtocols.has(proto.id)) uncoveredProtocols.push(proto.id);
  }
  assert.ok(realProtocols.length >= 59);
  assert.deepEqual(uncoveredProtocols, [], `uncovered clinical protocols: ${uncoveredProtocols.join(', ')}`);

  // Assert all 7 Sprint A2 TDM drugs and all 4 Canadian DOACs are present
  for (const tdmId of ['lithium', 'digoxin', 'vancomycin', 'phenytoin', 'carbamazepine', 'valproic-acid', 'theophylline']) {
    assert.ok(entryIds.has(tdmId), `missing TDM DrugReference "${tdmId}"`);
  }
  for (const doacId of ['apixaban', 'rivaroxaban', 'edoxaban', 'dabigatran']) {
    assert.ok(entryIds.has(doacId), `missing DOAC DrugReference "${doacId}"`);
  }

  // Assert zero DailyMed or FORBIDDEN_BASE_DOMAINS URLs in extended catalog
  const extendedRaw = fs.readFileSync(EXTENDED_PATH, 'utf8');
  assert.equal(/dailymed\.nlm\.nih\.gov/i.test(extendedRaw), false, 'DailyMed URL must not appear in extended catalog');
  for (const baseDomain of FORBIDDEN_BASE_DOMAINS) {
    assert.equal(extendedRaw.toLowerCase().includes(baseDomain), false, `forbidden domain "${baseDomain}" found`);
  }
});

test('extended catalog enforces clinical precision safeguards and compiles deterministically to DKG N-Triples', () => {
  const doc = readExtendedCatalog();
  const byId = new Map(doc.entries.map((e) => [e.id, e]));

  // Verify single-agent vs. combination accuracy caught during Chief verification
  assert.equal(byId.get('dolutegravir').boxedWarnings, null);
  assert.equal(byId.get('varenicline').boxedWarnings, null);
  assert.equal(byId.get('levonorgestrel').boxedWarnings, null);
  assert.equal(byId.get('norethindrone').boxedWarnings, null);
  assert.equal(byId.get('drospirenone').boxedWarnings, null);
  assert.equal(byId.get('tretinoin').boxedWarnings, null);
  assert.deepEqual(byId.get('cytisine').dpdSampleDins, []);
  assert.deepEqual(byId.get('dimethicone').dpdSampleDins, []);
  assert.equal(byId.get('domperidone').sourceQuote, null);
  assert.equal(byId.get('benzydamine').sourceQuote, null);
  assert.equal(byId.get('cytisine').sourceQuote, null);
  assert.equal(byId.get('dimethicone').sourceQuote, null);

  // Verify Tretinoin DINs do NOT collide with Isotretinoin DINs
  const tretDins = new Set(byId.get('tretinoin').dpdSampleDins);
  const isoDins = new Set(byId.get('isotretinoin').dpdSampleDins);
  assert.ok(tretDins.size >= 1 && isoDins.size >= 1);
  for (const din of tretDins) {
    assert.equal(isoDins.has(din), false, `tretinoin must not share isotretinoin DIN ${din}`);
  }

  // Deterministic N-Triples compilation
  const t1 = compileDrugReferencesToTriples(doc);
  const t2 = compileDrugReferencesToTriples(doc);
  assert.deepEqual(t1, t2);
  const joined = t1.join('\n');
  assert.ok(joined.includes(`<${PS}DrugReferenceCatalog>`));
  assert.ok(joined.includes(`<${PS}DrugReferenceEntry>`));
  assert.ok(joined.includes(`<${PS}drugRefSha256>`));

  // Freshness audit
  const freshness = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
  });
  assert.equal(freshness.ok, true);
});
