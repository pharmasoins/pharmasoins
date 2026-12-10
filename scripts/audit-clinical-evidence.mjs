#!/usr/bin/env node
// Clean-room copyright, provenance, cross-reference, and structural audit for
// protocols/clinical-evidence/*.json, protocols/drug-references/*.json, and
// protocols/travel-destinations/*.json.
// 12-word shingles detect verbatim copying of downloaded source prose; optional
// --verify-quotes / --require-quotes flags deterministically verify short provenance quotes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORBIDDEN_BASE_DOMAINS,
  summarizeClinicalEvidencePack,
  validateClinicalEvidencePack,
} from '../clinical/shared/clinical-evidence.mjs';
import {
  summarizeDrugReferenceCatalog,
  validateDrugReferenceCatalog,
} from '../clinical/shared/drug-references.mjs';
import {
  summarizeTravelDestinationCatalog,
  validateTravelDestinationCatalog,
} from '../clinical/shared/travel-destinations.mjs';
import {
  summarizePiqVaccineCatalog,
  validatePiqVaccineCatalog,
} from '../clinical/shared/piq-vaccines.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const FORBIDDEN_BOILERPLATE_PATTERNS = [
  /\bsacsleaf\b/i,
  /reclamacie/i,
  /\bappsq\b/i,
  /\baqpp\b/i,
  /\babcpq\b/i,
  /\btous droits r[eé]serv[eé]s\b/i,
  /\brx\s*vigilance\b/i,
  /\bvigilance sant[eé]\b/i,
  /\buptodate\b/i,
  /\bmd\s*briefcase\b/i,
];

function stripUrls(text) {
  return String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeAuditText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenizeNormalized(text) {
  const norm = normalizeAuditText(text);
  return norm ? norm.split(/\s+/).filter((w) => w.length >= 2) : [];
}

function buildShingles(tokens, n = 12) {
  const shingles = new Set();
  for (let i = 0; i <= tokens.length - n; i += 1) {
    shingles.add(tokens.slice(i, i + n).join(' '));
  }
  return shingles;
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

function decodeBasicEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&(?:nbsp|apos|rsquo|lsquo|ldquo|rdquo|quot|amp|lt|gt);/gi, (m) => {
      const k = m.toLowerCase();
      if (k === '&nbsp;') return ' ';
      if (k === '&amp;') return '&';
      if (k === '&lt;') return '<';
      if (k === '&gt;') return '>';
      if (k === '&quot;' || k === '&ldquo;' || k === '&rdquo;') return '"';
      return "'";
    });
}

function extractPlainCorpusText(raw, filename) {
  if (/\.(html|htm|xml)$/i.test(filename)) {
    return decodeBasicEntities(raw.replace(/<[^>]+>/g, ' '));
  }
  if (/\.json$/i.test(filename)) {
    try {
      const parsed = JSON.parse(raw);
      return decodeBasicEntities(collectStrings(parsed).join(' ').replace(/<[^>]+>/g, ' '));
    } catch {
      return decodeBasicEntities(raw.replace(/<[^>]+>/g, ' '));
    }
  }
  return raw;
}

export function loadCorpusDocs(corpusDirs = [], shingleSize = 12) {
  const corpus = [];
  const dirs = Array.isArray(corpusDirs) ? corpusDirs : [corpusDirs];
  for (const corpusDir of dirs) {
    if (!corpusDir || !fs.existsSync(corpusDir)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(md|txt|html|htm|xml|json)$/i.test(entry.name)) {
          const raw = fs.readFileSync(full, 'utf8');
          const plain = extractPlainCorpusText(raw, entry.name);
          const cleaned = stripUrls(plain);
          const normalizedText = normalizeAuditText(cleaned);
          const tokens = tokenizeNormalized(cleaned);
          corpus.push({
            file: path.relative(corpusDir, full),
            fullPath: full,
            rawPlain: plain,
            normalizedText,
            shingles: buildShingles(tokens, shingleSize),
          });
        }
      }
    };
    walk(corpusDir);
  }
  return corpus;
}

export function verifySourceQuoteInCorpus(quote, corpusDocs = []) {
  if (typeof quote !== 'string' || !quote.trim()) {
    return { found: false, matchedFile: null, reason: 'missing' };
  }
  const normQuote = normalizeAuditText(stripUrls(quote));
  if (normQuote.length < 12) {
    return { found: false, matchedFile: null, reason: 'too-short' };
  }
  for (const doc of corpusDocs) {
    if (doc.normalizedText && doc.normalizedText.includes(normQuote)) {
      return { found: true, matchedFile: doc.file, reason: 'ok' };
    }
  }
  return { found: false, matchedFile: null, reason: 'not-found' };
}

function checkForbiddenHosts(urls, label, errors) {
  for (const rawUrl of urls) {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (FORBIDDEN_BASE_DOMAINS.some((base) => host === base || host.endsWith(`.${base}`))) {
        errors.push(`${label}: host "${host}" is forbidden`);
      }
    } catch {
      errors.push(`${label}: invalid URL "${rawUrl}"`);
    }
  }
}

function checkCrossRefs(records, arrayLabel, { protocolIds, billingActIds }, errors) {
  for (const rec of records ?? []) {
    checkForbiddenHosts((rec.citations ?? []).map((c) => c.url), `${arrayLabel}[${rec.id}].citations`, errors);
    for (const protoId of rec.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`${arrayLabel}[${rec.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const actId of rec.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`${arrayLabel}[${rec.id}].relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
  }
}

function evaluateQuotes(records, arrayLabel, corpusDocs, { verifyQuotes = false, requireQuotes = false } = {}, errors) {
  const quoteStats = {
    totalRecords: records.length,
    withQuote: 0,
    verifiedInCorpus: 0,
    missingQuote: 0,
    unverifiedQuotes: 0,
  };
  for (const rec of records) {
    const hasQuote = typeof rec?.sourceQuote === 'string' && rec.sourceQuote.trim().length > 0;
    if (hasQuote) quoteStats.withQuote += 1;
    else quoteStats.missingQuote += 1;

    if (requireQuotes && !hasQuote) {
      errors.push(`provenance: ${arrayLabel}[${rec?.id || 'unknown'}] missing required sourceQuote`);
      continue;
    }
    if (verifyQuotes && hasQuote && corpusDocs.length > 0) {
      const check = verifySourceQuoteInCorpus(rec.sourceQuote, corpusDocs);
      if (check.found) {
        quoteStats.verifiedInCorpus += 1;
      } else {
        quoteStats.unverifiedQuotes += 1;
        errors.push(`provenance: sourceQuote for ${arrayLabel}[${rec?.id || 'unknown'}] not found verbatim in corpus (${check.reason})`);
      }
    }
  }
  return quoteStats;
}

function checkOverlap(prosePayload, corpusDocs, { shingleSize = 12, maxOverlapShingles = 0 } = {}) {
  let maxMatched = 0;
  let matchedFile = null;
  if (!corpusDocs.length) return { overlapMatches: 0, matchedFile: null };
  const tokens = tokenizeNormalized(collectStrings(prosePayload).join(' '));
  const shingles = buildShingles(tokens, shingleSize);
  for (const corpusDoc of corpusDocs) {
    let matched = 0;
    for (const shingle of shingles) {
      if (corpusDoc.shingles.has(shingle)) matched += 1;
    }
    if (matched > maxMatched) {
      maxMatched = matched;
      matchedFile = corpusDoc.file;
    }
  }
  return { overlapMatches: maxMatched, matchedFile, exceeded: maxMatched > maxOverlapShingles };
}

export function auditClinicalEvidencePack(doc, {
  fileLabel = 'clinical-evidence',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  billingActIds = new Set(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateClinicalEvidencePack(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  checkCrossRefs(doc.items ?? [], 'items', { protocolIds, billingActIds }, errors);

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }

  // Keep sourceQuote excluded from prose shingle checks so short verbatim quotes never trip copyright rules.
  const prosePayload = (doc.items ?? []).map((item) => ({
    title: item.title,
    summary: item.summary,
    clinicalTakeaways: item.clinicalTakeaways,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.items ?? [], 'items', corpusShingles, { verifyQuotes, requireQuotes }, errors);

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'clinical-evidence',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeClinicalEvidencePack(doc),
  };
}

export function auditDrugReferenceDoc(doc, {
  fileLabel = 'drug-references',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  billingActIds = new Set(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateDrugReferenceCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  checkCrossRefs(doc.entries ?? [], 'entries', { protocolIds, billingActIds }, errors);

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }

  const prosePayload = (doc.entries ?? []).map((entry) => ({
    boxedWarnings: entry.boxedWarnings,
    contraindications: entry.contraindications,
    renalHepaticDosing: entry.renalHepaticDosing,
    keyInteractions: entry.keyInteractions,
    pregnancyLactation: entry.pregnancyLactation,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.entries ?? [], 'entries', corpusShingles, { verifyQuotes, requireQuotes }, errors);

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'drug-references',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeDrugReferenceCatalog(doc),
  };
}

export function auditTravelDestinationDoc(doc, {
  fileLabel = 'travel-destinations',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  billingActIds = new Set(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateTravelDestinationCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  checkCrossRefs(doc.destinations ?? [], 'destinations', { protocolIds, billingActIds }, errors);

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }

  const prosePayload = (doc.destinations ?? []).map((dest) => ({
    yellowFeverRequirement: dest.yellowFeverRequirement,
    malariaProphylaxisGuidance: dest.malariaProphylaxisGuidance,
    altitudeRisk: dest.altitudeRisk,
    keyClinicalNotes: dest.keyClinicalNotes,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.destinations ?? [], 'destinations', corpusShingles, { verifyQuotes, requireQuotes }, errors);

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'travel-destinations',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeTravelDestinationCatalog(doc),
  };
}

export function auditPiqVaccineDoc(doc, {
  fileLabel = 'piq-vaccines',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  billingActIds = new Set(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validatePiqVaccineCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  checkCrossRefs(doc.vaccines ?? [], 'vaccines', { protocolIds, billingActIds }, errors);

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }

  const prosePayload = (doc.vaccines ?? []).map((vac) => ({
    coverageSummary: vac.coverageSummary?.summary,
    indications: (vac.indications ?? []).map((ind) => ({ population: ind.population, criteria: ind.criteria })),
    dosingSchedules: (vac.dosingSchedules ?? []).map((ds) => ({
      population: ds.population,
      schedule: ds.schedule,
      minimumIntervals: ds.minimumIntervals,
      booster: ds.booster,
    })),
    contraindications: vac.contraindications,
    precautions: vac.precautions,
    interchangeability: vac.interchangeability,
    pregnancyLactation: vac.pregnancyLactation,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.vaccines ?? [], 'vaccines', corpusShingles, { verifyQuotes, requireQuotes }, errors);

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'piq-vaccines',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizePiqVaccineCatalog(doc),
  };
}

function matchesOnlyFilter(label, onlyFiles = []) {
  if (!onlyFiles.length) return true;
  const base = path.basename(label);
  return onlyFiles.some((f) => label === f || base === f || label.includes(f));
}

export function auditAllClinicalEvidence({
  root = ROOT,
  corpusDirs = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  verifyQuotes = false,
  requireQuotes = false,
  onlyFiles = [],
} = {}) {
  const protocolIds = new Set();
  const condDir = path.join(root, 'protocols', 'conditions');
  if (fs.existsSync(condDir)) {
    for (const file of fs.readdirSync(condDir).filter((f) => f.endsWith('.json'))) {
      try {
        protocolIds.add(JSON.parse(fs.readFileSync(path.join(condDir, file), 'utf8')).id);
      } catch { /* reported by validate-protocols */ }
    }
  }

  const billingActIds = new Set();
  const billingDir = path.join(root, 'protocols', 'billing');
  if (fs.existsSync(billingDir)) {
    for (const file of fs.readdirSync(billingDir).filter((f) => f.endsWith('.json'))) {
      try {
        const schedule = JSON.parse(fs.readFileSync(path.join(billingDir, file), 'utf8'));
        for (const act of schedule.acts ?? []) billingActIds.add(act.id);
      } catch { /* reported by validate-protocols */ }
    }
  }

  const corpusDocs = loadCorpusDocs(corpusDirs, shingleSize);
  const results = [];
  const seenItemIds = new Map();
  const seenDrugIds = new Map();
  const seenTravelIds = new Map();
  const seenTravelIso2 = new Map();
  const seenPiqVaccineIds = new Map();

  const evDir = path.join(root, 'protocols', 'clinical-evidence');
  if (fs.existsSync(evDir)) {
    for (const file of fs.readdirSync(evDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/clinical-evidence/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(evDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'clinical-evidence', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditClinicalEvidencePack(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
        verifyQuotes,
        requireQuotes,
      });
      for (const item of doc.items ?? []) {
        if (!item?.id) continue;
        if (seenItemIds.has(item.id)) {
          res.ok = false;
          res.errors.push(`cross-pack duplicate item id "${item.id}" (already in ${seenItemIds.get(item.id)})`);
        } else {
          seenItemIds.set(item.id, label);
        }
      }
      results.push(res);
    }
  }

  const drDir = path.join(root, 'protocols', 'drug-references');
  if (fs.existsSync(drDir)) {
    for (const file of fs.readdirSync(drDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/drug-references/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(drDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'drug-references', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditDrugReferenceDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
        verifyQuotes,
        requireQuotes,
      });
      for (const entry of doc.entries ?? []) {
        if (!entry?.id) continue;
        if (seenDrugIds.has(entry.id)) {
          res.ok = false;
          res.errors.push(`cross-catalog duplicate drug id "${entry.id}" (already in ${seenDrugIds.get(entry.id)})`);
        } else {
          seenDrugIds.set(entry.id, label);
        }
      }
      results.push(res);
    }
  }

  const tdDir = path.join(root, 'protocols', 'travel-destinations');
  if (fs.existsSync(tdDir)) {
    for (const file of fs.readdirSync(tdDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/travel-destinations/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(tdDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'travel-destinations', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditTravelDestinationDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
        verifyQuotes,
        requireQuotes,
      });
      for (const dest of doc.destinations ?? []) {
        if (dest?.id) {
          if (seenTravelIds.has(dest.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate destination id "${dest.id}" (already in ${seenTravelIds.get(dest.id)})`);
          } else {
            seenTravelIds.set(dest.id, label);
          }
        }
        if (dest?.iso2) {
          if (seenTravelIso2.has(dest.iso2)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate iso2 "${dest.iso2}" (already in ${seenTravelIso2.get(dest.iso2)})`);
          } else {
            seenTravelIso2.set(dest.iso2, label);
          }
        }
      }
      results.push(res);
    }
  }

  const pvDir = path.join(root, 'protocols', 'piq-vaccines');
  if (fs.existsSync(pvDir)) {
    for (const file of fs.readdirSync(pvDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/piq-vaccines/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(pvDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'piq-vaccines', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditPiqVaccineDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
        verifyQuotes,
        requireQuotes,
      });
      for (const vac of doc.vaccines ?? []) {
        if (vac?.id) {
          if (seenPiqVaccineIds.has(vac.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate PIQ vaccine id "${vac.id}" (already in ${seenPiqVaccineIds.get(vac.id)})`);
          } else {
            seenPiqVaccineIds.set(vac.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const failures = results.filter((r) => !r.ok);
  const warnings = results.flatMap((r) => (r.warnings ?? []).map((w) => `${r.file}: ${w}`));
  return {
    ok: failures.length === 0,
    totalFiles: results.length,
    passedFiles: results.length - failures.length,
    failedFiles: failures.length,
    corpusDocsLoaded: corpusDocs.length,
    verifyQuotes,
    requireQuotes,
    failures,
    warnings,
    results,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opts = { summary: false, corpusDirs: [], verifyQuotes: false, requireQuotes: false, onlyFiles: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--summary') opts.summary = true;
    else if (argv[i] === '--verify-quotes') opts.verifyQuotes = true;
    else if (argv[i] === '--require-quotes') opts.requireQuotes = true;
    else if (argv[i] === '--only' && argv[i + 1]) {
      for (const part of argv[++i].split(',')) {
        const clean = part.trim();
        if (clean) opts.onlyFiles.push(clean);
      }
    } else if ((argv[i] === '--corpus' || argv[i] === '--private-corpus') && argv[i + 1]) {
      opts.corpusDirs.push(argv[++i]);
    }
  }
  const report = auditAllClinicalEvidence({
    corpusDirs: opts.corpusDirs,
    verifyQuotes: opts.verifyQuotes,
    requireQuotes: opts.requireQuotes,
    onlyFiles: opts.onlyFiles,
  });
  if (opts.summary) {
    console.log(JSON.stringify({
      ok: report.ok,
      totalFiles: report.totalFiles,
      passedFiles: report.passedFiles,
      failedFiles: report.failedFiles,
      corpusDocsLoaded: report.corpusDocsLoaded,
      verifyQuotes: report.verifyQuotes,
      requireQuotes: report.requireQuotes,
      quoteStatsByFile: Object.fromEntries(report.results.filter((r) => r.quoteStats).map((r) => [r.file, r.quoteStats])),
      failures: report.failures,
      warnings: report.warnings,
    }, null, 2));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
  if (!report.ok) process.exitCode = 1;
}
