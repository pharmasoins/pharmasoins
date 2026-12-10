#!/usr/bin/env node
// On-demand Stage 3 clinical audit packet builder.
// NEVER invoked automatically by npm run check, validate-protocols.mjs, or CI.
// Pairs deterministic numeric/threshold/RAMQ extraction and raw-source matching
// so DeepSeek V4.1 Flash + Claude Opus 5.5 can audit efficiently without excess context cost.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadCorpusDocs,
  normalizeAuditText,
  verifySourceQuoteInCorpus,
} from './audit-clinical-evidence.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const SIGNAL_PATTERNS = [
  { name: 'doses', re: /\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|µg|g|mL|L|UI|IU|mmol|%)(?:\/(?:kg|j|d|jour|day|dose))?\b/giu },
  { name: 'ages', re: /\b\d+(?:[.,]\d+)?\s*(?:ans?|mois|semaines?|jours?|years?|months?|weeks?|days?)\b/giu },
  { name: 'renal', re: /\b(?:DFGe|eGFR|ClCr|CrCl|clairance|RNI|INR)\s*(?:[<>≤≥=]|de)?\s*\d+(?:[.,]\d+)?/giu },
  { name: 'ramq', re: /\b(?:R[eè]gle|Rule)\s*(?:30|31|32|37|38|42|10)\b|6\.2\.4\.1/giu },
  { name: 'din', re: /\b\d{8}\b/g },
  { name: 'altitude', re: /\b\d[\s\u00a0]?\d{3}\s*m\b/giu },
];

const HIGH_RISK_TERMS_RE = /\b(?:pediatr|enfant|child|infant|nourrisson|grossesse|pregnan|allait|lactat|boxed|encadr|contraindic|contre-indic|g6pd|primaquine|mefloquine|fievre jaune|yellow fever|anaphyl|911|regle\s*(?:30|31|32|38|42)|malaria|paludisme|acetazolamide|loperamide|rifaximin|scopolamine|rabies|rage|azithromyc|doxycyclin|egfr|dfge|clcr|crcl|gratuite|recommandee|autorisee|live-attenuated|vivant|immunodepr|asplen|beyfortus|nirsevimab|shingrix|zona-su|pneu-c|men-b|vrs|vph|rro|varicelle)\b/i;

function extractSignals(record) {
  const flat = JSON.stringify(record);
  const found = {};
  for (const { name, re } of SIGNAL_PATTERNS) {
    const matches = flat.match(re) || [];
    const uniq = [...new Set(matches.map((m) => m.replace(/\s+/g, ' ').trim()))].slice(0, 12);
    if (uniq.length) found[name] = uniq;
  }
  return found;
}

function classifyRiskTier(record, quoteCheck, signals) {
  if (!quoteCheck.found) return 'HIGH';
  const flat = normalizeAuditText(JSON.stringify(record));
  if (HIGH_RISK_TERMS_RE.test(flat)) return 'HIGH';
  if (signals.doses?.length || signals.renal?.length || signals.ramq?.length) return 'HIGH';
  return 'MEDIUM';
}

function findRawSnippet(record, quoteCheck, corpusDocs) {
  if (!corpusDocs.length) return { matchedFile: null, snippet: '(no corpus docs loaded)' };
  if (quoteCheck.found && quoteCheck.matchedFile) {
    const doc = corpusDocs.find((d) => d.file === quoteCheck.matchedFile);
    if (doc) {
      const normRaw = normalizeAuditText(doc.rawPlain);
      const normQuote = normalizeAuditText(record.sourceQuote || '');
      const pos = normRaw.indexOf(normQuote);
      if (pos >= 0 && doc.rawPlain.length > 0) {
        const approxRatio = pos / Math.max(1, normRaw.length);
        const rawCenter = Math.floor(approxRatio * doc.rawPlain.length);
        const start = Math.max(0, rawCenter - 420);
        const end = Math.min(doc.rawPlain.length, rawCenter + 480);
        return {
          matchedFile: doc.file,
          snippet: doc.rawPlain.slice(start, end).replace(/\s+/g, ' ').trim(),
        };
      }
      return {
        matchedFile: doc.file,
        snippet: doc.rawPlain.slice(0, 850).replace(/\s+/g, ' ').trim(),
      };
    }
  }

  // Fallback keyword search across corpus docs
  const keywords = normalizeAuditText([
    record.id,
    record.inn?.en,
    record.name?.en,
    record.title?.en,
  ].filter(Boolean).join(' '))
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .slice(0, 5);

  let bestDoc = null;
  let bestScore = 0;
  let firstHitIdx = 0;
  for (const doc of corpusDocs) {
    let score = 0;
    let earliest = doc.rawPlain.length;
    const low = normalizeAuditText(doc.rawPlain);
    for (const kw of keywords) {
      const idx = low.indexOf(kw);
      if (idx >= 0) {
        score += 1;
        if (idx < earliest) earliest = idx;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestDoc = doc;
      firstHitIdx = earliest;
    }
  }
  if (!bestDoc) return { matchedFile: null, snippet: '(no matching corpus excerpt found)' };
  const approxStart = Math.max(0, Math.floor((firstHitIdx / Math.max(1, bestDoc.normalizedText.length)) * bestDoc.rawPlain.length) - 200);
  return {
    matchedFile: bestDoc.file,
    snippet: bestDoc.rawPlain.slice(approxStart, approxStart + 700).replace(/\s+/g, ' ').trim(),
  };
}

function recordsFromDoc(doc) {
  if (Array.isArray(doc?.items)) return { kind: 'clinical-evidence', list: doc.items };
  if (Array.isArray(doc?.entries)) return { kind: 'drug-references', list: doc.entries };
  if (Array.isArray(doc?.destinations)) return { kind: 'travel-destinations', list: doc.destinations };
  if (Array.isArray(doc?.vaccines)) return { kind: 'piq-vaccines', list: doc.vaccines };
  return { kind: 'unknown', list: [] };
}

export function prepareClinicalAuditPackets({
  root = ROOT,
  files = [],
  corpusDirs = [],
  outDir,
} = {}) {
  if (!files.length) throw new Error('At least one target JSON file is required (--files)');
  if (!outDir) throw new Error('Output directory is required (--out)');

  const corpusDocs = loadCorpusDocs(corpusDirs, 12);
  const packetItems = [];

  for (const rawFile of files) {
    const absPath = path.isAbsolute(rawFile) ? rawFile : path.join(root, rawFile);
    const relPath = path.relative(root, absPath).replace(/\\/g, '/');
    const doc = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    const { kind, list } = recordsFromDoc(doc);

    for (const rec of list) {
      const quoteCheck = verifySourceQuoteInCorpus(rec.sourceQuote, corpusDocs);
      const signals = extractSignals(rec);
      const riskTier = classifyRiskTier(rec, quoteCheck, signals);
      const { matchedFile, snippet } = findRawSnippet(rec, quoteCheck, corpusDocs);
      packetItems.push({
        file: relPath,
        kind,
        id: rec.id,
        riskTier,
        quoteVerified: quoteCheck.found,
        quoteReason: quoteCheck.reason,
        sourceQuote: rec.sourceQuote ?? null,
        signals,
        relatedProtocolIds: rec.relatedProtocolIds ?? [],
        relatedBillingActIds: rec.relatedBillingActIds ?? [],
        dpdSampleDins: rec.dpdSampleDins ?? undefined,
        record: rec,
        corpusMatch: { matchedFile, snippet },
      });
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const fullPath = path.join(outDir, 'audit-packet-full.json');
  const fullPayload = {
    generatedAt: new Date().toISOString(),
    corpusDocsLoaded: corpusDocs.length,
    totalRecords: packetItems.length,
    highRiskCount: packetItems.filter((x) => x.riskTier === 'HIGH').length,
    unverifiedQuotes: packetItems.filter((x) => !x.quoteVerified).map((x) => ({ file: x.file, id: x.id, reason: x.quoteReason })),
    items: packetItems,
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(fullPayload, null, 2)}\n`, 'utf8');

  const highRiskItems = packetItems.filter((x) => x.riskTier === 'HIGH');
  const mdLines = [
    '# Pharmasoins Stage 3 High-Risk Clinical Audit Packet',
    '',
    `- Generated: ${fullPayload.generatedAt}`,
    `- Total Records: ${fullPayload.totalRecords}`,
    `- High-Risk / Flagged Records: ${highRiskItems.length}`,
    `- Corpus Docs Loaded: ${corpusDocs.length}`,
    `- Unverified Quotes: ${fullPayload.unverifiedQuotes.length}`,
    '',
  ];

  for (const item of highRiskItems) {
    mdLines.push(`## [${item.kind}] ${item.file} :: \`${item.id}\``);
    mdLines.push(`- QuoteVerified: **${item.quoteVerified}** (${item.quoteReason}) | Signals: ${JSON.stringify(item.signals)}`);
    if (item.sourceQuote) mdLines.push(`- SourceQuote: "${item.sourceQuote}"`);
    if (item.dpdSampleDins) mdLines.push(`- DPD Sample DINs: ${JSON.stringify(item.dpdSampleDins)}`);
    mdLines.push(`- Billing/Protocols: acts=${JSON.stringify(item.relatedBillingActIds)} | protocols=${JSON.stringify(item.relatedProtocolIds)}`);
    if (item.kind === 'clinical-evidence') {
      mdLines.push(`- Title (FR): ${item.record.title?.fr}`);
      mdLines.push(`- Summary (FR): ${item.record.summary?.fr}`);
      for (const tk of (item.record.clinicalTakeaways ?? []).slice(0, 4)) {
        mdLines.push(`  - Takeaway (FR): ${tk.fr}`);
      }
    } else if (item.kind === 'drug-references') {
      mdLines.push(`- INN: ${item.record.inn?.fr} / ${item.record.inn?.en}`);
      mdLines.push(`- BoxedWarnings: ${item.record.boxedWarnings === null ? 'null' : item.record.boxedWarnings?.en}`);
      mdLines.push(`- Renal/Hepatic: ${item.record.renalHepaticDosing === null ? 'null' : item.record.renalHepaticDosing?.en}`);
      mdLines.push(`- Pregnancy/Lactation: ${item.record.pregnancyLactation === null ? 'null' : item.record.pregnancyLactation?.en}`);
      for (const ci of (item.record.contraindications ?? []).slice(0, 3)) {
        mdLines.push(`  - CI (EN): ${ci.en}`);
      }
    } else if (item.kind === 'travel-destinations') {
      mdLines.push(`- Country: ${item.record.name?.fr} (${item.record.iso2}) | Malaria: ${item.record.malariaRisk} | TD: ${item.record.travelersDiarrheaRisk}`);
      mdLines.push(`- RequiredVaccines: ${JSON.stringify(item.record.requiredVaccines)} | YF: ${item.record.yellowFeverRequirement === null ? 'null' : item.record.yellowFeverRequirement?.en}`);
      mdLines.push(`- MalariaGuidance: ${item.record.malariaProphylaxisGuidance === null ? 'null' : item.record.malariaProphylaxisGuidance?.en}`);
      mdLines.push(`- AltitudeRisk: ${item.record.altitudeRisk === null ? 'null' : item.record.altitudeRisk?.en}`);
    } else if (item.kind === 'piq-vaccines') {
      mdLines.push(`- PIQ Code: ${item.record.piqCode} | Name: ${item.record.name?.fr} | Type: ${item.record.vaccineType} | AvailableCA: ${item.record.availableInCanada} | Updated: ${item.record.piqUpdatedDate ?? 'null'}`);
      mdLines.push(`- CommercialNames: ${JSON.stringify(item.record.commercialNames ?? [])}`);
      mdLines.push(`- CoverageSummary: G=${item.record.coverageSummary?.hasFree} R=${item.record.coverageSummary?.hasRecommended} A=${item.record.coverageSummary?.hasAuthorized} | ${item.record.coverageSummary?.summary?.fr}`);
      for (const ind of item.record.indications ?? []) {
        mdLines.push(`  - [${ind.code}] ${ind.population?.fr}: ${ind.criteria?.fr}`);
      }
      for (const ds of item.record.dosingSchedules ?? []) {
        mdLines.push(`  - Dose (${ds.population?.fr}): ${ds.doses} | Route=${ds.route} | ${ds.schedule?.fr} | MinInt=${ds.minimumIntervals === null ? 'null' : ds.minimumIntervals?.fr}`);
      }
      for (const ci of (item.record.contraindications ?? []).slice(0, 3)) {
        mdLines.push(`  - CI (FR): ${ci.fr}`);
      }
      mdLines.push(`- PregnancyLactation: ${item.record.pregnancyLactation === null ? 'null' : item.record.pregnancyLactation?.fr}`);
    }
    mdLines.push(`- Matched Raw Excerpt (${item.corpusMatch.matchedFile || 'none'}):`);
    mdLines.push(`  > ${item.corpusMatch.snippet.slice(0, 600)}`);
    mdLines.push('');
  }

  const highRiskPath = path.join(outDir, 'audit-packet-high-risk.md');
  fs.writeFileSync(highRiskPath, `${mdLines.join('\n')}\n`, 'utf8');

  return {
    ok: true,
    fullPath,
    highRiskPath,
    totalRecords: fullPayload.totalRecords,
    highRiskCount: highRiskItems.length,
    unverifiedQuotesCount: fullPayload.unverifiedQuotes.length,
    corpusDocsLoaded: corpusDocs.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opts = { files: [], corpusDirs: [], outDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--files' && argv[i + 1]) {
      for (const f of argv[++i].split(',')) {
        if (f.trim()) opts.files.push(f.trim());
      }
    } else if (argv[i] === '--corpus' && argv[i + 1]) {
      opts.corpusDirs.push(argv[++i]);
    } else if (argv[i] === '--out' && argv[i + 1]) {
      opts.outDir = argv[++i];
    }
  }
  const res = prepareClinicalAuditPackets(opts);
  console.log(JSON.stringify(res, null, 2));
}
