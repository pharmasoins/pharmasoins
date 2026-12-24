import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORBIDDEN_BASE_DOMAINS,
  SOURCE_REGISTRY_V1_SCHEMA_VERSION,
  evaluatePackFreshness,
  isForbiddenHost,
  isSourceFetchPermitted,
  validateSourceRegistry,
} from '../clinical/shared/source-registry.mjs';
import {
  assertOutsideRepo,
  fetchRegisteredSource,
  loadSourceRegistry,
} from '../scripts/enrich/fetch.mjs';
import { auditSourcesAndFreshness } from '../scripts/refresh-sources.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REGISTRY_PATH = path.join(ROOT, 'protocols', 'sources', 'registry.json');

function cloneRegistry() {
  return JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
}

test('committed protocols/sources/registry.json validates cleanly with >= 20 sources', () => {
  const doc = loadSourceRegistry(REGISTRY_PATH);
  const res = validateSourceRegistry(doc);
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.equal(doc.schemaVersion, SOURCE_REGISTRY_V1_SCHEMA_VERSION);
  assert.ok(doc.sources.length >= 20, `expected >= 20 sources, got ${doc.sources.length}`);

  const cardiosmile = doc.sources.find((s) => s.id === 'cardiosmile-scientific-references');
  assert.equal(cardiosmile.status, 'manual-drop');
  assert.equal(cardiosmile.robotsPolicy, 'manual-only');
  assert.equal(doc.sources.find((s) => s.id === 'health-canada-lnhpd-and-phytosterols').licence.spdxOrTag, 'OGL-Canada-2.0');
  assert.equal(doc.sources.find((s) => s.id === 'optilab-chum-requisitions').homepage, 'https://www.chumontreal.qc.ca/repertoire/laboratoires');
  assert.equal(doc.sources.find((s) => s.id === 'diabetes-canada-cpg').homepage, 'https://www.diabetes.ca/for-professionals/full-guidelines');
});

test('isForbiddenHost blocks forbidden domains, subdomains, localhost/IPs, and http://', () => {
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('abcpq.ca'));
  assert.ok(FORBIDDEN_BASE_DOMAINS.includes('vigilance.ca'));
  assert.equal(isForbiddenHost('abcpq.ca'), true);
  assert.equal(isForbiddenHost('sub.vigilance.ca'), true);
  assert.equal(isForbiddenHost('https://portal.abcpq.ca/guide'), true);
  assert.equal(isForbiddenHost('http://health-products.canada.ca/api'), true);
  assert.equal(isForbiddenHost('localhost'), true);
  assert.equal(isForbiddenHost('127.0.0.1'), true);
  assert.equal(isForbiddenHost('health-products.canada.ca'), false);
  assert.equal(isForbiddenHost('https://api.fda.gov/drug/label.json'), false);
});

test('validateSourceRegistry rejects forbidden domains, WAF/disallowed active entries, permission-required active entries, and PHI patterns', () => {
  {
    const doc = cloneRegistry();
    doc.sources[0].allowedHosts = ['abcpq.ca'];
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /abcpq\.ca/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].homepage = 'https://www.vigilance.ca/rx';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /homepage/);
  }
  {
    const doc = cloneRegistry();
    const shortage = doc.sources.find((s) => s.id === 'health-product-shortages-canada');
    shortage.status = 'active';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /waf-challenge/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].robotsPolicy = 'disallowed';
    doc.sources[0].status = 'active';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /disallowed/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].robotsPolicy = 'manual-only';
    doc.sources[0].status = 'active';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /manual-only/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].rightsStatus = 'permission-required';
    doc.sources[0].status = 'active';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /permission-required/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].notes = 'Example RAMQ AAAA01010101 should fail';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /RAMQ/);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].notes = 'Contact clinician@example.com for access';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /email/i);
  }
  {
    const doc = cloneRegistry();
    doc.sources[0].notes = 'Call 514-555-0199 for support';
    const res = validateSourceRegistry(doc);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /phone/i);
  }
});

test('fetchRegisteredSource fails closed for permission-required, manual-drop, disallowed robots.txt, inside-repo paths, and unallowed hosts', async () => {
  const registry = loadSourceRegistry(REGISTRY_PATH);
  assert.equal(
    isSourceFetchPermitted(registry, 'health-product-shortages-canada', 'https://healthproductshortages.ca/api/v1/shortages').ok,
    false
  );
  assert.equal(
    isSourceFetchPermitted(registry, 'ramq-liste-medicaments', 'https://www.ramq.gouv.qc.ca/liste.pdf').ok,
    false
  );

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-source-reg-deny-'));
  try {
    let networkCalled = false;
    const neverFetch = async () => {
      networkCalled = true;
      throw new Error('Network should not have been called');
    };

    await assert.rejects(
      fetchRegisteredSource({
        sourceId: 'health-product-shortages-canada',
        url: 'https://healthproductshortages.ca/api/v1/shortages',
        outDir: tmpOut,
        fetchImpl: neverFetch,
      }),
      /not active|permission-required/i
    );
    await assert.rejects(
      fetchRegisteredSource({
        sourceId: 'ramq-liste-medicaments',
        url: 'https://www.ramq.gouv.qc.ca/liste',
        outDir: tmpOut,
        fetchImpl: neverFetch,
      }),
      /not active|manual-drop/i
    );
    await assert.rejects(
      fetchRegisteredSource({
        sourceId: 'health-canada-dpd',
        url: 'https://evil.example/dpd.json',
        outDir: tmpOut,
        fetchImpl: neverFetch,
      }),
      /not in allowedHosts/i
    );
    await assert.rejects(
      fetchRegisteredSource({
        sourceId: 'health-canada-dpd',
        url: 'https://health-products.canada.ca/api/drug/product/',
        outDir: path.join(ROOT, 'protocols', 'raw-should-fail'),
        fetchImpl: neverFetch,
      }),
      /inside repository root/i
    );
    assert.throws(() => assertOutsideRepo(ROOT, ROOT), /inside repository root/i);
    assert.equal(networkCalled, false);

    // Real robotsPermits check rejecting Disallow: / (use distinct origin; robotsPermits passes a URL object to fetchImpl)
    let robotsChecked = false;
    let apiAttempted = false;
    const disallowRobotsFetch = async (targetUrl) => {
      if (String(targetUrl) === 'https://europepmc.org/robots.txt') {
        robotsChecked = true;
        return new Response('User-agent: *\nDisallow: /\n', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      apiAttempted = true;
      return new Response('{}', { status: 200 });
    };
    await assert.rejects(
      fetchRegisteredSource({
        sourceId: 'europe-pmc',
        url: 'https://europepmc.org/webservices/rest/search?query=warfarin',
        outDir: tmpOut,
        minIntervalMs: 0,
        fetchImpl: disallowRobotsFetch,
      }),
      /robots\.txt does not permit/i
    );
    assert.equal(robotsChecked, true);
    assert.equal(apiAttempted, false);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('fetchRegisteredSource writes payload outside repo on 200 and handles 304 Not Modified on conditional re-fetch', async () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-source-reg-ok-'));
  try {
    const targetUrl = 'https://health-products.canada.ca/api/drug/activeingredient/?lang=en&type=json&ingredientname=Edoxaban';
    const seenRequests = [];

    const mockFetch200 = async (reqUrl, init = {}) => {
      if (String(reqUrl) === 'https://health-products.canada.ca/robots.txt') {
        return new Response('Not Found', { status: 404 });
      }
      seenRequests.push({ url: String(reqUrl), headers: init.headers, redirect: init.redirect });
      return new Response(JSON.stringify([{ drug_code: 999001, ingredient_name: 'EDOXABAN TOSYLATE' }]), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          etag: '"dpd-etag-v1"',
          'last-modified': 'Sun, 13 Dec 2026 02:33:06 GMT',
        },
      });
    };

    const res1 = await fetchRegisteredSource({
      sourceId: 'health-canada-dpd',
      url: targetUrl,
      outDir: tmpOut,
      minIntervalMs: 0,
      fetchImpl: mockFetch200,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.status, 200);
    assert.equal(res1.notModified, false);
    assert.ok(fs.existsSync(res1.filePath));
    assertOutsideRepo(res1.filePath, ROOT);
    assert.equal(seenRequests[0].redirect, 'error');

    const mockFetch304 = async (reqUrl, init = {}) => {
      if (String(reqUrl) === 'https://health-products.canada.ca/robots.txt') {
        return new Response('Not Found', { status: 404 });
      }
      seenRequests.push({ url: String(reqUrl), headers: init.headers, redirect: init.redirect });
      return new Response(null, { status: 304 });
    };

    const res2 = await fetchRegisteredSource({
      sourceId: 'health-canada-dpd',
      url: targetUrl,
      outDir: tmpOut,
      minIntervalMs: 0,
      fetchImpl: mockFetch304,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.status, 304);
    assert.equal(res2.notModified, true);
    assert.equal(res2.sha256, res1.sha256);
    assert.equal(res2.filePath, res1.filePath);
    assert.equal(seenRequests[1].headers['If-None-Match'], '"dpd-etag-v1"');
    assert.equal(seenRequests[1].headers['If-Modified-Since'], 'Sun, 13 Dec 2026 02:33:06 GMT');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('evaluatePackFreshness and auditSourcesAndFreshness summarize registry and packs cleanly', () => {
  const fresh = evaluatePackFreshness({
    updatedDate: '2026-12-10',
    ttlHours: 168,
    nowMs: Date.parse('2026-12-14T00:00:00.000Z'),
  });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.ageHours, 96);
  assert.equal(fresh.overdueHours, 0);

  const stale = evaluatePackFreshness({
    updatedDate: '2026-11-01',
    ttlHours: 720,
    nowMs: Date.parse('2026-12-14T00:00:00.000Z'),
  });
  assert.equal(stale.stale, true);
  assert.ok(stale.overdueHours > 0);

  const report = auditSourcesAndFreshness({
    root: ROOT,
    nowMs: Date.parse('2026-12-14T00:00:00.000Z'),
  });
  assert.equal(report.ok, true);
  assert.equal(report.registryValid, true);
  assert.equal(report.registryErrors.length, 0);
  assert.ok(report.sourceCounts.total >= 20);
  assert.ok(report.packCounts.total > 0);
});
