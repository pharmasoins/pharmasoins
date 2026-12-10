#!/usr/bin/env node
// Clean-room copyright, provenance, cross-reference, and structural audit for
// protocols/clinical-evidence/*.json and protocols/drug-references/*.json.
// 12-word shingles are used to detect verbatim copying of downloaded source prose.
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

function tokenizeNormalized(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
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

function loadCorpusShingles(corpusDirs = [], shingleSize = 12) {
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
          const plain = /\.(html|htm|xml)$/i.test(entry.name) ? raw.replace(/<[^>]+>/g, ' ') : raw;
          const tokens = tokenizeNormalized(stripUrls(plain));
          corpus.push({ file: path.relative(corpusDir, full), shingles: buildShingles(tokens, shingleSize) });
        }
      }
    };
    walk(corpusDir);
  }
  return corpus;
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

function checkOverlap(prosePayload, corpusShingles, { shingleSize = 12, maxOverlapShingles = 0 } = {}) {
  let maxMatched = 0;
  let matchedFile = null;
  if (!corpusShingles.length) return { overlapMatches: 0, matchedFile: null };
  const tokens = tokenizeNormalized(collectStrings(prosePayload).join(' '));
  const shingles = buildShingles(tokens, shingleSize);
  for (const corpusDoc of corpusShingles) {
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
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateClinicalEvidencePack(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  for (const item of doc.items ?? []) {
    checkForbiddenHosts((item.citations ?? []).map((c) => c.url), `items[${item.id}].citations`, errors);
    for (const protoId of item.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`items[${item.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const actId of item.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`items[${item.id}].relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
  }

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }

  const prosePayload = (doc.items ?? []).map((item) => ({
    title: item.title,
    summary: item.summary,
    clinicalTakeaways: item.clinicalTakeaways,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'clinical-evidence',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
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
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateDrugReferenceCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  for (const entry of doc.entries ?? []) {
    checkForbiddenHosts((entry.citations ?? []).map((c) => c.url), `entries[${entry.id}].citations`, errors);
    for (const protoId of entry.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`entries[${entry.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const actId of entry.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`entries[${entry.id}].relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
  }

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

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'drug-references',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    summary: summarizeDrugReferenceCatalog(doc),
  };
}

export function auditAllClinicalEvidence({
  root = ROOT,
  corpusDirs = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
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

  const corpusShingles = loadCorpusShingles(corpusDirs, shingleSize);
  const results = [];
  const seenItemIds = new Map();
  const seenDrugIds = new Map();

  const evDir = path.join(root, 'protocols', 'clinical-evidence');
  if (fs.existsSync(evDir)) {
    for (const file of fs.readdirSync(evDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/clinical-evidence/${file}`;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(evDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'clinical-evidence', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditClinicalEvidencePack(doc, {
        fileLabel: label,
        corpusShingles,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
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
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(drDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'drug-references', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditDrugReferenceDoc(doc, {
        fileLabel: label,
        corpusShingles,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        billingActIds,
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

  const failures = results.filter((r) => !r.ok);
  const warnings = results.flatMap((r) => (r.warnings ?? []).map((w) => `${r.file}: ${w}`));
  return {
    ok: failures.length === 0,
    totalFiles: results.length,
    passedFiles: results.length - failures.length,
    failedFiles: failures.length,
    corpusDocsLoaded: corpusShingles.length,
    failures,
    warnings,
    results,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opts = { summary: false, corpusDirs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--summary') opts.summary = true;
    else if ((argv[i] === '--corpus' || argv[i] === '--private-corpus') && argv[i + 1]) {
      opts.corpusDirs.push(argv[++i]);
    }
  }
  const report = auditAllClinicalEvidence({ corpusDirs: opts.corpusDirs });
  if (opts.summary) {
    console.log(JSON.stringify({
      ok: report.ok,
      totalFiles: report.totalFiles,
      passedFiles: report.passedFiles,
      failedFiles: report.failedFiles,
      corpusDocsLoaded: report.corpusDocsLoaded,
      failures: report.failures,
      warnings: report.warnings,
    }, null, 2));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
  if (!report.ok) process.exitCode = 1;
}
