import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FORBIDDEN_BASE_DOMAINS,
  validateClinicalEvidencePack,
} from '../clinical/shared/clinical-evidence.mjs';
import { compileClinicalEvidenceToTriples } from '../scripts/compile-protocols-to-dkg.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACK_FILES = [
  'protocols/clinical-evidence/piq-immunization-catchup-coadministration.json',
  'protocols/clinical-evidence/otc-self-care-red-flag-and-nhp-triage.json',
  'protocols/clinical-evidence/cold-chain-excursions-and-biosimilars-qc.json',
];

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

test('Wave 3C Track 2 evidence packs pass schema validation, brand hygiene, 911/811, and zero forbidden domains', () => {
  const billingIds = new Set(readJson('protocols/billing/quebec-pharmacy-fee-schedule.json').acts.map((a) => a.id));
  const conditionIds = new Set(
    fs.readdirSync(path.join(ROOT, 'protocols/conditions'))
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .map((f) => readJson(`protocols/conditions/${f}`).id)
  );

  for (const rel of PACK_FILES) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const doc = JSON.parse(raw);
    const res = validateClinicalEvidencePack(doc);
    assert.equal(res.ok, true, `${rel} failed validation: ${res.errors.join('; ')}`);

    assert.equal(doc.verificationStatus, 'community-proposed', rel);
    assert.equal(doc.provenance.curationMode, 'automatically curated; not human verified', rel);
    assert.equal(doc.provenance.humanVerification, 'unverified', rel);
    assert.equal(doc.effectiveDate, '2026-12-25', rel);
    assert.match(doc.disclaimer.fr, /911/, rel);
    assert.match(doc.disclaimer.fr, /811/, rel);
    assert.match(doc.disclaimer.en, /911/, rel);
    assert.match(doc.disclaimer.en, /811/, rel);
    assert.doesNotMatch(raw, /\bPharmaSoins\b/, `${rel} must spell Pharmasoins with lowercase s`);

    const urls = [
      ...(doc.provenance.sourceUrls ?? []),
      ...doc.items.flatMap((i) => (i.citations ?? []).map((c) => c.url)),
    ];
    for (const u of urls) {
      const host = new URL(u).hostname.toLowerCase();
      for (const base of FORBIDDEN_BASE_DOMAINS) {
        assert.equal(host === base || host.endsWith(`.${base}`), false, `${rel} references forbidden host ${host}`);
      }
    }

    for (const item of doc.items) {
      assert.equal(item.retrievedAt, '2026-12-25', `${rel}:${item.id}`);
      assert.ok(item.sourceQuote && item.sourceQuote.length >= 12, `${rel}:${item.id} needs sourceQuote`);
      for (const pid of item.relatedProtocolIds ?? []) {
        assert.equal(conditionIds.has(pid), true, `${rel}:${item.id} unknown protocol ${pid}`);
      }
      for (const aid of item.relatedBillingActIds ?? []) {
        assert.equal(billingIds.has(aid), true, `${rel}:${item.id} unknown billing act ${aid}`);
      }
    }
  }
});

test('Wave 3C Track 2 packs cover required clinical anchors and counts', () => {
  const p3a = readJson(PACK_FILES[0]);
  const p3b = readJson(PACK_FILES[1]);
  const p3c = readJson(PACK_FILES[2]);

  assert.ok(p3a.items.length >= 8 && p3a.items.length <= 10, `Pack 3A count=${p3a.items.length}`);
  assert.ok(p3b.items.length >= 9 && p3b.items.length <= 10, `Pack 3B count=${p3b.items.length}`);
  assert.ok(p3c.items.length >= 8 && p3c.items.length <= 9, `Pack 3C count=${p3c.items.length}`);

  const t3a = collectStrings(p3a).join(' ');
  assert.match(t3a, /Shingrix/);
  assert.match(t3a, /28/);
  assert.match(t3a, /Pneu-C-20/);
  assert.match(t3a, /Pneu-C-21/);
  assert.match(t3a, /Gardasil 9/);
  assert.match(t3a, /nirsevimab/i);
  assert.match(t3a, /prescription-vaccin/);
  assert.match(t3a, /administration-vaccination-pharmacien/);

  const t3b = collectStrings(p3b).join(' ');
  assert.match(t3b, /dextromethorphan/i);
  assert.match(t3b, /<\s*6/);
  assert.match(t3b, /St\. John's Wort/);
  assert.match(t3b, /CYP3A4/);
  assert.match(t3b, /docusate/i);
  assert.match(t3b, /loperamide/i);
  assert.match(t3b, /benzalkonium/i);

  const t3c = collectStrings(p3c).join(' ');
  assert.match(t3c, /DSP/);
  assert.match(t3c, /NE PAS UTILISER/);
  assert.match(t3c, /adalimumab/i);
  assert.match(t3c, /etanercept/i);
  assert.match(t3c, /infliximab/i);
  assert.match(t3c, /ustekinumab/i);
  assert.match(t3c, /denosumab/i);
  assert.match(t3c, /Toujeo/i);
});

test('Wave 3C Track 2 packs compile cleanly to DKG N-Triples', () => {
  for (const rel of PACK_FILES) {
    const doc = readJson(rel);
    const triples = compileClinicalEvidenceToTriples(doc);
    assert.ok(Array.isArray(triples) && triples.length >= doc.items.length * 5, `${rel} produced too few triples`);
    for (const t of triples) {
      assert.match(t, /^<[^>]+>\s+<[^>]+>\s+.+\s+\.$/u, `Malformed N-Triple in ${rel}: ${t}`);
    }
  }
});
