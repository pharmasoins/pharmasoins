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
import {
  summarizeDrugInteractionCatalog,
  validateDrugInteractionCatalog,
} from '../clinical/shared/drug-interactions.mjs';
import {
  summarizeLactationPregnancyCatalog,
  validateLactationPregnancyCatalog,
} from '../clinical/shared/lactation-pregnancy.mjs';
import {
  summarizePediatricDosingCatalog,
  validatePediatricDosingCatalog,
} from '../clinical/shared/pediatric-dosing.mjs';
import {
  summarizeRenalHepaticDosingCatalog,
  validateRenalHepaticDosingCatalog,
} from '../clinical/shared/renal-hepatic-dosing.mjs';
import {
  summarizeCounterMatrixCatalog,
  validateCounterMatrixCatalog,
} from '../clinical/shared/counter-matrices.mjs';
import { validateLabRequisitionCatalog } from '../clinical/shared/lab-requisitions.mjs';
import { validateClinicalGuideline } from '../clinical/shared/guidelines.mjs';
import { validateClinicalProtocol } from '../clinical/shared/protocols.mjs';
import { validateLabIntervalCatalog } from '../clinical/shared/lab-intervals.mjs';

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
      return decodeBasicEntities(collectStrings(parsed).join(' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' '));
    } catch {
      return decodeBasicEntities(raw.replace(/<\/?[a-zA-Z][^>]*>/g, ' '));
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

function loadSourceRegistryMap(root = ROOT) {
  const regPath = path.join(root, 'protocols', 'sources', 'registry.json');
  const map = new Map();
  if (!fs.existsSync(regPath)) return map;
  try {
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    for (const src of reg.sources ?? []) {
      if (src?.id) map.set(src.id, src);
    }
  } catch { /* reported by validate-protocols */ }
  return map;
}

export function auditDrugInteractionDoc(doc, {
  fileLabel = 'drug-interactions',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  labIntervalCodes = new Set(),
  sourceRegistryMap = new Map(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateDrugInteractionCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'drug-interactions', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }

  for (const pair of doc.interactions ?? []) {
    checkForbiddenHosts((pair.citations ?? []).map((c) => c.url), `interactions[${pair.id}].citations`, errors);
    for (const protoId of pair.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`interactions[${pair.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const code of pair.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(code)) {
        errors.push(`interactions[${pair.id}].relatedLabIntervalCodes: unknown labIntervalCode "${code}"`);
      }
    }
    if (sourceRegistryMap.size > 0) {
      for (const cit of pair.citations ?? []) {
        const regSrc = sourceRegistryMap.get(cit.sourceId);
        if (!regSrc) {
          errors.push(`provenance: interactions[${pair.id}].citations[${cit.id}] unknown sourceId "${cit.sourceId}"`);
          continue;
        }
        if (regSrc.status === 'disabled' || regSrc.rightsStatus === 'forbidden' || regSrc.rightsStatus === 'permission-required') {
          errors.push(`provenance: interactions[${pair.id}].citations[${cit.id}] references disallowed sourceId "${cit.sourceId}" (status=${regSrc.status})`);
        }
        if (cit.licenceTag !== regSrc.licence?.spdxOrTag) {
          errors.push(`licence: interactions[${pair.id}].citations[${cit.id}] licenceTag "${cit.licenceTag}" does not match registry "${regSrc.licence?.spdxOrTag}" for "${cit.sourceId}"`);
        }
        try {
          const host = new URL(cit.url).hostname.toLowerCase().replace(/\.$/, '');
          if (!Array.isArray(regSrc.allowedHosts) || !regSrc.allowedHosts.includes(host)) {
            errors.push(`provenance: interactions[${pair.id}].citations[${cit.id}] host "${host}" not in allowedHosts for "${cit.sourceId}"`);
          }
        } catch {
          errors.push(`provenance: interactions[${pair.id}].citations[${cit.id}] invalid URL "${cit.url}"`);
        }
      }
    }
  }

  // Keep sourceQuote excluded from prose shingle checks so short verbatim provenance quotes do not false-positive.
  const prosePayload = (doc.interactions ?? []).map((pair) => ({
    mechanism: pair.mechanism,
    clinicalEffect: pair.clinicalEffect,
    managementGuidance: pair.managementGuidance,
    monitoringParameters: pair.monitoringParameters,
    quebecContextNote: pair.quebecContextNote,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.interactions ?? [], 'interactions', corpusShingles, { verifyQuotes, requireQuotes }, errors);

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'drug-interactions',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeDrugInteractionCatalog(doc),
  };
}

function checkRegistryCitations(citations, itemLabel, sourceRegistryMap, errors) {
  if (!sourceRegistryMap || sourceRegistryMap.size === 0) return;
  for (const cit of citations ?? []) {
    const regSrc = sourceRegistryMap.get(cit.sourceId);
    if (!regSrc) {
      errors.push(`provenance: ${itemLabel}.citations[${cit.id}] unknown sourceId "${cit.sourceId}"`);
      continue;
    }
    if (regSrc.status === 'disabled' || regSrc.rightsStatus === 'forbidden' || regSrc.rightsStatus === 'permission-required') {
      errors.push(`provenance: ${itemLabel}.citations[${cit.id}] references disallowed sourceId "${cit.sourceId}" (status=${regSrc.status})`);
    }
    if (cit.licenceTag !== regSrc.licence?.spdxOrTag) {
      errors.push(`licence: ${itemLabel}.citations[${cit.id}] licenceTag "${cit.licenceTag}" does not match registry "${regSrc.licence?.spdxOrTag}" for "${cit.sourceId}"`);
    }
    try {
      const host = new URL(cit.url).hostname.toLowerCase().replace(/\.$/, '');
      if (!Array.isArray(regSrc.allowedHosts) || !regSrc.allowedHosts.includes(host)) {
        errors.push(`provenance: ${itemLabel}.citations[${cit.id}] host "${host}" not in allowedHosts for "${cit.sourceId}"`);
      }
    } catch {
      errors.push(`provenance: ${itemLabel}.citations[${cit.id}] invalid URL "${cit.url}"`);
    }
  }
}

export function auditLactationPregnancyDoc(doc, {
  fileLabel = 'lactation-pregnancy',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  labIntervalCodes = new Set(),
  billingActIds = new Set(),
  sourceRegistryMap = new Map(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateLactationPregnancyCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'lactation-pregnancy', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }

  for (const p of doc.profiles ?? []) {
    checkForbiddenHosts((p.citations ?? []).map((c) => c.url), `profiles[${p.id}].citations`, errors);
    for (const protoId of p.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`profiles[${p.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const code of p.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(code)) {
        errors.push(`profiles[${p.id}].relatedLabIntervalCodes: unknown labIntervalCode "${code}"`);
      }
    }
    for (const actId of p.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`profiles[${p.id}].relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
    checkRegistryCitations(p.citations, `profiles[${p.id}]`, sourceRegistryMap, errors);
    if (p.sourceQuote && sourceRegistryMap.size > 0) {
      const hasOpenPrimary = (p.citations ?? []).some((c) => sourceRegistryMap.get(c.sourceId)?.rightsStatus === 'open');
      if (!hasOpenPrimary) {
        errors.push(`copyright: profiles[${p.id}] has sourceQuote without an open primary source citation (avoid cite-only quotes)`);
      }
    }
  }

  const prosePayload = (doc.profiles ?? []).map((p) => ({
    lactationSummary: p.lactationSummary,
    pregnancySummary: p.pregnancySummary,
    infantMonitoring: p.infantMonitoring,
    milkSupplyEffect: p.milkSupplyEffect,
    saferAlternative: p.saferAlternative,
    healthCanadaDivergenceNote: p.healthCanadaDivergenceNote,
    quebecContextNote: p.quebecContextNote,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.profiles ?? [], 'profiles', corpusShingles, { verifyQuotes, requireQuotes }, errors);
  return {
    file: fileLabel,
    id: doc.id,
    kind: 'lactation-pregnancy',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeLactationPregnancyCatalog(doc),
  };
}

export function auditPediatricDosingDoc(doc, {
  fileLabel = 'pediatric-dosing',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  labIntervalCodes = new Set(),
  billingActIds = new Set(),
  sourceRegistryMap = new Map(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validatePediatricDosingCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'pediatric-dosing', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }

  for (const r of doc.rules ?? []) {
    checkForbiddenHosts((r.citations ?? []).map((c) => c.url), `rules[${r.id}].citations`, errors);
    for (const protoId of r.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`rules[${r.id}].relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const code of r.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(code)) {
        errors.push(`rules[${r.id}].relatedLabIntervalCodes: unknown labIntervalCode "${code}"`);
      }
    }
    for (const actId of r.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`rules[${r.id}].relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
    checkRegistryCitations(r.citations, `rules[${r.id}]`, sourceRegistryMap, errors);
    if (r.sourceQuote && sourceRegistryMap.size > 0) {
      const hasOpenPrimary = (r.citations ?? []).some((c) => sourceRegistryMap.get(c.sourceId)?.rightsStatus === 'open');
      if (!hasOpenPrimary) {
        errors.push(`copyright: rules[${r.id}] has sourceQuote without an open primary source citation (avoid cite-only quotes)`);
      }
    }
  }

  const prosePayload = (doc.rules ?? []).map((r) => ({
    indication: r.indication,
    weightBasedDose: r.weightBasedDose,
    reconstitutionStorage: r.reconstitutionBud?.storageInstructions,
    concentrationSafetyWarning: r.concentrationSafetyWarning,
    counselingNotes: r.counselingNotes,
    healthCanadaDivergenceNote: r.healthCanadaDivergenceNote,
    quebecContextNote: r.quebecContextNote,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const quoteStats = evaluateQuotes(doc.rules ?? [], 'rules', corpusShingles, { verifyQuotes, requireQuotes }, errors);
  return {
    file: fileLabel,
    id: doc.id,
    kind: 'pediatric-dosing',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizePediatricDosingCatalog(doc),
  };
}

export function auditRenalHepaticDosingDoc(doc, {
  fileLabel = 'renal-hepatic-dosing',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  labIntervalCodes = new Set(),
  billingActIds = new Set(),
  sourceRegistryMap = new Map(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateRenalHepaticDosingCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'renal-hepatic-dosing', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }

  const checkItem = (item, label) => {
    checkForbiddenHosts((item.citations ?? []).map((c) => c.url), `${label}.citations`, errors);
    for (const protoId of item.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`${label}.relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const code of item.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(code)) {
        errors.push(`${label}.relatedLabIntervalCodes: unknown labIntervalCode "${code}"`);
      }
    }
    for (const actId of item.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`${label}.relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
    checkRegistryCitations(item.citations, label, sourceRegistryMap, errors);
    if (item.sourceQuote && sourceRegistryMap.size > 0) {
      const hasOpenPrimary = (item.citations ?? []).some((c) => sourceRegistryMap.get(c.sourceId)?.rightsStatus === 'open');
      if (!hasOpenPrimary) {
        errors.push(`copyright: ${label} has sourceQuote without an open primary source citation (avoid cite-only quotes)`);
      }
    }
  };

  for (const r of doc.rules ?? []) checkItem(r, `rules[${r.id}]`);
  for (const sd of doc.sickDayRules ?? []) checkItem(sd, `sickDayRules[${sd.id}]`);

  const prosePayload = [
    ...(doc.rules ?? []).map((r) => ({
      cutoff: r.renalContraindicationCutoff,
      tiers: r.renalDosingTiers,
      hepatic: r.hepaticChildPughGuidance,
      dialysis: r.dialysisNote,
      alt: r.saferAlternative,
      neverStop: r.neverAbruptlyStopWarning,
      hcDiv: r.healthCanadaDivergenceNote,
      qcNote: r.quebecContextNote,
      emg: r.emergencyGuidance,
    })),
    ...(doc.sickDayRules ?? []).map((sd) => ({
      hold: sd.holdTriggers,
      restart: sd.restartGuidance,
      warnings: sd.specialWarnings,
      euglycemic: sd.euglycemicDkaWarning,
      emg: sd.emergencyGuidance,
    })),
  ];
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  const allItems = [...(doc.rules ?? []), ...(doc.sickDayRules ?? [])];
  const quoteStats = evaluateQuotes(allItems, 'items', corpusShingles, { verifyQuotes, requireQuotes }, errors);
  return {
    file: fileLabel,
    id: doc.id,
    kind: 'renal-hepatic-dosing',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeRenalHepaticDosingCatalog(doc),
  };
}

export function auditCounterMatrixDoc(doc, {
  fileLabel = 'counter-matrices',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  guidelineIds = new Set(),
  labIntervalCodes = new Set(),
  billingActIds = new Set(),
  sourceRegistryMap = new Map(),
  verifyQuotes = false,
  requireQuotes = false,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateCounterMatrixCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'counter-matrices', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }
  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }
  const primaryRows = doc.matrixKind === 'inhaler-device'
    ? (doc.platforms ?? [])
    : doc.matrixKind === 'topical-steroid-ftu'
      ? (doc.steroids ?? [])
      : (doc.rules ?? []);
  const checkItem = (item, label) => {
    checkForbiddenHosts((item.citations ?? []).map((c) => c.url), `${label}.citations`, errors);
    for (const protoId of item.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(protoId)) {
        errors.push(`${label}.relatedProtocolIds: unknown protocol "${protoId}"`);
      }
    }
    for (const gId of item.relatedGuidelineIds ?? []) {
      if (guidelineIds.size > 0 && !guidelineIds.has(gId)) {
        errors.push(`${label}.relatedGuidelineIds: unknown guideline "${gId}"`);
      }
    }
    for (const code of item.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(code)) {
        errors.push(`${label}.relatedLabIntervalCodes: unknown labIntervalCode "${code}"`);
      }
    }
    for (const actId of item.relatedBillingActIds ?? []) {
      if (billingActIds.size > 0 && !billingActIds.has(actId)) {
        errors.push(`${label}.relatedBillingActIds: unknown billing act "${actId}"`);
      }
    }
    checkRegistryCitations(item.citations, label, sourceRegistryMap, errors);
    if (item.sourceQuote && sourceRegistryMap.size > 0) {
      const hasOpenPrimary = (item.citations ?? []).some((c) => sourceRegistryMap.get(c.sourceId)?.rightsStatus === 'open');
      if (!hasOpenPrimary) {
        errors.push(`copyright: ${label} has sourceQuote without an open primary source citation (avoid cite-only quotes)`);
      }
    }
  };
  primaryRows.forEach((r) => checkItem(r, `rows[${r.id}]`));
  if (doc.matrixKind === 'topical-steroid-ftu') {
    (doc.ftuRules ?? []).forEach((f) => checkItem(f, `ftuRules[${f.id}]`));
  }
  const prosePayload = primaryRows.map((r) => ({
    formulation: r.canadianFormulation || r.canadianPresentation || r.canadianBrandsSummary,
    hazard: r.clinicalHazard,
    enteral: r.enteralTubeGuidance,
    alt: r.canadianAlternative,
    unopened: r.unopenedStorage,
    bud: r.openedInUseBud,
    temp: r.inUseTempRange,
    warn: r.criticalCounterWarning,
    prime: r.primingAndShaking,
    flow: r.inspiratoryFlowAndTechnique,
    cue: r.doseCounterAndCue,
    clean: r.cleaningRinseAndKeyError,
    eq: r.equivalenceLinkNote,
    cap: r.anatomicalAndDurationCap,
    emg: r.emergencyGuidance,
  }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }
  const quoteStats = evaluateQuotes(primaryRows, 'rows', corpusShingles, { verifyQuotes, requireQuotes }, errors);
  return {
    file: fileLabel,
    id: doc.id,
    kind: 'counter-matrices',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    quoteStats,
    summary: summarizeCounterMatrixCatalog(doc),
  };
}

export function auditLabRequisitionDoc(doc, {
  fileLabel = 'lab-requisitions',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
  labIntervalCodes = new Set(),
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateLabRequisitionCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'lab-requisitions', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }

  checkForbiddenHosts(doc.provenance?.sourceUrls ?? [], 'provenance.sourceUrls', errors);
  for (const form of doc.forms ?? []) {
    checkForbiddenHosts((form.citations ?? []).map((c) => c.url), `forms[${form.id}].citations`, errors);
  }
  for (const testItem of doc.tests ?? []) {
    checkForbiddenHosts((testItem.citations ?? []).map((c) => c.url), `tests[${testItem.id}].citations`, errors);
    for (const pid of testItem.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(pid)) {
        errors.push(`tests[${testItem.id}].relatedProtocolIds: unknown protocol "${pid}"`);
      }
    }
    for (const lc of testItem.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(lc)) {
        errors.push(`tests[${testItem.id}].relatedLabIntervalCodes: unknown labIntervalCode "${lc}"`);
      }
    }
  }
  for (const panel of doc.followUpPanels ?? []) {
    checkForbiddenHosts((panel.citations ?? []).map((c) => c.url), `followUpPanels[${panel.id}].citations`, errors);
    for (const pid of panel.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(pid)) {
        errors.push(`followUpPanels[${panel.id}].relatedProtocolIds: unknown protocol "${pid}"`);
      }
    }
    for (const lc of panel.relatedLabIntervalCodes ?? []) {
      if (labIntervalCodes.size > 0 && !labIntervalCodes.has(lc)) {
        errors.push(`followUpPanels[${panel.id}].relatedLabIntervalCodes: unknown labIntervalCode "${lc}"`);
      }
    }
  }

  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) {
    errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  }

  const prosePayload = {
    description: doc.description,
    forms: (doc.forms ?? []).map((f) => ({ scopeNote: f.scopeNote, crossFormNote: f.crossFormNote })),
    tests: (doc.tests ?? []).map((t) => ({ pharmacistFollowUpRole: t.pharmacistFollowUpRole })),
    followUpPanels: (doc.followUpPanels ?? []).map((p) => ({
      clinicalContext: p.clinicalContext,
      recommendedTiming: p.recommendedTiming,
      clinicalTriggers: p.clinicalTriggers,
    })),
  };
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }

  return {
    file: fileLabel,
    id: doc.id,
    kind: 'lab-requisitions',
    ok: errors.length === 0,
    errors,
    warnings,
    overlapMatches: overlap.overlapMatches,
    summary: {
      id: doc.id,
      formsCount: (doc.forms ?? []).length,
      testsCount: (doc.tests ?? []).length,
      followUpPanelsCount: (doc.followUpPanels ?? []).length,
    },
  };
}

export function auditGuidelineDoc(doc, {
  fileLabel = 'guideline',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateClinicalGuideline(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'guideline', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }
  checkForbiddenHosts((doc.citations ?? []).map((c) => c.url), 'citations', errors);
  checkForbiddenHosts((doc.publicPatientResources ?? []).map((r) => r.url), 'publicPatientResources', errors);
  for (const pid of doc.relatedProtocolIds ?? []) {
    if (protocolIds.size > 0 && !protocolIds.has(pid)) errors.push(`relatedProtocolIds: unknown protocol "${pid}"`);
  }
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  const proseCopy = structuredClone(doc);
  delete proseCopy.citations;
  delete proseCopy.publicPatientResources;
  delete proseCopy.provenance;
  const overlap = checkOverlap(proseCopy, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }
  return { file: fileLabel, id: doc.id, kind: 'guideline', ok: errors.length === 0, errors, warnings, overlapMatches: overlap.overlapMatches };
}

export function auditConditionProtocolDoc(doc, {
  fileLabel = 'condition-protocol',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateClinicalProtocol(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'condition-protocol', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }
  checkForbiddenHosts((doc.citations ?? []).map((c) => c.url), 'citations', errors);
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  const proseCopy = structuredClone(doc);
  delete proseCopy.citations;
  delete proseCopy.provenance;
  const overlap = checkOverlap(proseCopy, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }
  return { file: fileLabel, id: doc.id, kind: 'condition-protocol', ok: errors.length === 0, errors, warnings, overlapMatches: overlap.overlapMatches };
}

export function auditLabIntervalDoc(doc, {
  fileLabel = 'lab-intervals',
  corpusShingles = [],
  maxOverlapShingles = 0,
  shingleSize = 12,
  protocolIds = new Set(),
} = {}) {
  const errors = [];
  const warnings = [];
  const schemaRes = validateLabIntervalCatalog(doc);
  if (!schemaRes.ok) {
    return { file: fileLabel, id: doc?.id ?? null, kind: 'lab-intervals', ok: false, errors: schemaRes.errors.map((e) => `schema: ${e}`), warnings, overlapMatches: 0 };
  }
  for (const entry of doc.intervals ?? []) {
    checkForbiddenHosts((entry.citations ?? []).map((c) => c.url), `intervals[${entry.id}].citations`, errors);
    for (const pid of entry.relatedProtocolIds ?? []) {
      if (protocolIds.size > 0 && !protocolIds.has(pid)) errors.push(`intervals[${entry.id}].relatedProtocolIds: unknown protocol "${pid}"`);
    }
  }
  const allText = collectStrings(doc).join('\n');
  for (const re of FORBIDDEN_BOILERPLATE_PATTERNS) {
    if (re.test(allText)) errors.push(`clean-room: forbidden boilerplate match (${re})`);
  }
  if (/\bPharmaSoins\b/.test(allText)) errors.push('brand: must spell "Pharmasoins" with a lowercase "s"');
  const prosePayload = (doc.intervals ?? []).map((i) => ({ clinicalSignificance: i.clinicalSignificance, samplingNotes: i.samplingNotes }));
  const overlap = checkOverlap(prosePayload, corpusShingles, { shingleSize, maxOverlapShingles });
  if (overlap.exceeded) {
    errors.push(`clean-room: ${overlap.overlapMatches} matching ${shingleSize}-word shingles with corpus file "${overlap.matchedFile}" (limit ${maxOverlapShingles})`);
  }
  return { file: fileLabel, id: doc.id, kind: 'lab-intervals', ok: errors.length === 0, errors, warnings, overlapMatches: overlap.overlapMatches };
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

  const labIntervalCodes = new Set();
  const liDir = path.join(root, 'protocols', 'lab-intervals');
  if (fs.existsSync(liDir)) {
    for (const file of fs.readdirSync(liDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))) {
      try {
        const liDoc = JSON.parse(fs.readFileSync(path.join(liDir, file), 'utf8'));
        for (const entry of liDoc.intervals ?? []) {
          if (entry?.analyteCode) labIntervalCodes.add(entry.analyteCode);
        }
      } catch { /* reported by validate-protocols */ }
    }
  }

  const guidelineIds = new Set();
  const guideDir = path.join(root, 'protocols', 'guidelines');
  if (fs.existsSync(guideDir)) {
    for (const file of fs.readdirSync(guideDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))) {
      try {
        guidelineIds.add(JSON.parse(fs.readFileSync(path.join(guideDir, file), 'utf8')).id);
      } catch { /* reported by validate-protocols */ }
    }
  }

  const sourceRegistryMap = loadSourceRegistryMap(root);

  const corpusDocs = loadCorpusDocs(corpusDirs, shingleSize);
  const results = [];
  const seenItemIds = new Map();
  const seenDrugIds = new Map();
  const seenInteractionIds = new Map();
  const seenLactPregIds = new Map();
  const seenPedDoseIds = new Map();
  const seenRenalHepIds = new Map();
  const seenLabReqIds = new Map();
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

  const diDir = path.join(root, 'protocols', 'drug-interactions');
  if (fs.existsSync(diDir)) {
    for (const file of fs.readdirSync(diDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/drug-interactions/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(diDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'drug-interactions', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditDrugInteractionDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        labIntervalCodes,
        sourceRegistryMap,
        verifyQuotes,
        requireQuotes,
      });
      for (const pair of doc.interactions ?? []) {
        if (pair?.id) {
          if (seenInteractionIds.has(pair.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate interaction id "${pair.id}" (already in ${seenInteractionIds.get(pair.id)})`);
          } else {
            seenInteractionIds.set(pair.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const lrDir = path.join(root, 'protocols', 'lab-requisitions');
  if (fs.existsSync(lrDir)) {
    for (const file of fs.readdirSync(lrDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/lab-requisitions/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(lrDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'lab-requisitions', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditLabRequisitionDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        labIntervalCodes,
      });
      for (const item of [...(doc.tests ?? []), ...(doc.followUpPanels ?? [])]) {
        if (item?.id) {
          if (seenLabReqIds.has(item.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate lab requisition id "${item.id}" (already in ${seenLabReqIds.get(item.id)})`);
          } else {
            seenLabReqIds.set(item.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const lpDir = path.join(root, 'protocols', 'lactation-pregnancy');
  if (fs.existsSync(lpDir)) {
    for (const file of fs.readdirSync(lpDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/lactation-pregnancy/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(lpDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'lactation-pregnancy', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditLactationPregnancyDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        labIntervalCodes,
        billingActIds,
        sourceRegistryMap,
        verifyQuotes,
        requireQuotes,
      });
      for (const p of doc.profiles ?? []) {
        if (p?.id) {
          if (seenLactPregIds.has(p.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate lactation-pregnancy id "${p.id}" (already in ${seenLactPregIds.get(p.id)})`);
          } else {
            seenLactPregIds.set(p.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const pdDir = path.join(root, 'protocols', 'pediatric-dosing');
  if (fs.existsSync(pdDir)) {
    for (const file of fs.readdirSync(pdDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/pediatric-dosing/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(pdDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'pediatric-dosing', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditPediatricDosingDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        labIntervalCodes,
        billingActIds,
        sourceRegistryMap,
        verifyQuotes,
        requireQuotes,
      });
      for (const r of doc.rules ?? []) {
        if (r?.id) {
          if (seenPedDoseIds.has(r.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate pediatric-dosing id "${r.id}" (already in ${seenPedDoseIds.get(r.id)})`);
          } else {
            seenPedDoseIds.set(r.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const rhDir = path.join(root, 'protocols', 'renal-hepatic-dosing');
  if (fs.existsSync(rhDir)) {
    for (const file of fs.readdirSync(rhDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/renal-hepatic-dosing/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(rhDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'renal-hepatic-dosing', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditRenalHepaticDosingDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        labIntervalCodes,
        billingActIds,
        sourceRegistryMap,
        verifyQuotes,
        requireQuotes,
      });
      for (const item of [...(doc.rules ?? []), ...(doc.sickDayRules ?? [])]) {
        if (item?.id) {
          if (seenRenalHepIds.has(item.id)) {
            res.ok = false;
            res.errors.push(`cross-catalog duplicate renal-hepatic-dosing id "${item.id}" (already in ${seenRenalHepIds.get(item.id)})`);
          } else {
            seenRenalHepIds.set(item.id, label);
          }
        }
      }
      results.push(res);
    }
  }

  const cmDir = path.join(root, 'protocols', 'counter-matrices');
  const seenCounterMatrixIds = new Map();
  if (fs.existsSync(cmDir)) {
    for (const file of fs.readdirSync(cmDir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
      const label = `protocols/counter-matrices/${file}`;
      if (!matchesOnlyFilter(label, onlyFiles)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(cmDir, file), 'utf8'));
      } catch (err) {
        results.push({ file: label, kind: 'counter-matrices', ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
        continue;
      }
      const res = auditCounterMatrixDoc(doc, {
        fileLabel: label,
        corpusShingles: corpusDocs,
        maxOverlapShingles,
        shingleSize,
        protocolIds,
        guidelineIds,
        labIntervalCodes,
        billingActIds,
        sourceRegistryMap,
        verifyQuotes,
        requireQuotes,
      });
      if (doc?.id) {
        if (seenCounterMatrixIds.has(doc.id)) {
          res.ok = false;
          res.errors.push(`cross-catalog duplicate counter-matrix id "${doc.id}"`);
        } else {
          seenCounterMatrixIds.set(doc.id, label);
        }
      }
      results.push(res);
    }
  }

  if (onlyFiles.length > 0) {
    for (const [subDir, kind, auditorFn] of [
      ['guidelines', 'guideline', auditGuidelineDoc],
      ['conditions', 'condition-protocol', auditConditionProtocolDoc],
      ['lab-intervals', 'lab-intervals', auditLabIntervalDoc],
    ]) {
      const dir = path.join(root, 'protocols', subDir);
      if (!fs.existsSync(dir)) continue;
      for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.template.json')).sort()) {
        const label = `protocols/${subDir}/${file}`;
        if (!matchesOnlyFilter(label, onlyFiles)) continue;
        let doc;
        try {
          doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        } catch (err) {
          results.push({ file: label, kind, ok: false, errors: [err.message], warnings: [], overlapMatches: 0 });
          continue;
        }
        results.push(auditorFn(doc, {
          fileLabel: label,
          corpusShingles: corpusDocs,
          maxOverlapShingles,
          shingleSize,
          protocolIds,
        }));
      }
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
