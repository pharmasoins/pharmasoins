#!/usr/bin/env node
/**
 * Builds the local SQLite FTS5 (+ optional local multilingual ONNX dense vectors)
 * bilingual hybrid search index (`data/hybrid-search.sqlite`) directly from the
 * canonical local Pharmasoins packs under `protocols/`.
 *
 * Zero external API calls, zero PHI, deterministic atomic swap.
 * Pass `--with-embeddings` (when `@huggingface/transformers` is installed on Oracle VPS)
 * to compute local 384-dim `Xenova/multilingual-e5-small` (q8) embeddings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHybridSearchIndex } from '../clinical/shared/hybrid-search-index.mjs';
import { PL67_DECISION_TREES } from '../clinical/shared/pl67-decision-trees.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_OUT = path.join(ROOT, 'data', 'hybrid-search.sqlite');
const DEFAULT_MODEL = 'Xenova/multilingual-e5-small';

function loc(v, lang) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((item) => loc(item, lang)).filter(Boolean).join(' ');
  if (typeof v === 'object') {
    if (v[lang] !== undefined) return loc(v[lang], lang);
    if (v.fr !== undefined) return loc(v.fr, lang);
    if (v.en !== undefined) return loc(v.en, lang);
    if (v.label !== undefined) return loc(v.label, lang);
    if (v.title !== undefined) return loc(v.title, lang);
    if (v.name !== undefined) return loc(v.name, lang);
    if (v.summary !== undefined) return loc(v.summary, lang);
    if (v.description !== undefined) return loc(v.description, lang);
  }
  return '';
}

function bilingual(v) {
  const fr = loc(v, 'fr');
  const en = loc(v, 'en');
  return fr && en && fr !== en ? `${fr} ${en}` : (fr || en);
}

export function collectHybridSearchDocuments(root = ROOT) {
  const docs = [];
  const readFrom = (relDir) => {
    const dir = path.join(root, relDir);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .sort()
      .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
  };
  const readJson = (relPath) => {
    const full = path.join(root, relPath);
    if (!fs.existsSync(full)) return null;
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  };

  // 1. Clinical protocols
  for (const p of readFrom('protocols/conditions')) {
    const meds = (p.therapeuticOptions || []).flatMap((opt) => [
      loc(opt.medicationInn, 'fr'),
      loc(opt.medicationName, 'fr'),
      loc(opt.medicationName, 'en'),
    ]).filter(Boolean);
    const motifs = (p.clinicalPresentation?.motifs || []).map((m) => bilingual(m));
    const redFlags = (p.redFlags || []).map((r) => bilingual(r.label || r.description || r));
    docs.push({
      docId: `protocol:${p.id}`,
      kind: 'protocol',
      entityId: p.id,
      titleFr: loc(p.title, 'fr'),
      titleEn: loc(p.title, 'en'),
      body: [bilingual(p.description), ...motifs, ...redFlags].filter(Boolean).join(' '),
      keywords: [p.id, p.framework, p.category, ...(p.clinicalDomains || []), ...(p.searchTerms || []), ...meds].filter(Boolean).join(' '),
      updatedAt: p.provenance?.lastReviewedAt || p.effectiveDate || '',
    });
  }

  // 2. Clinical guidelines
  for (const g of readFrom('protocols/guidelines')) {
    const drugs = (g.pharmacotherapyOptions || []).flatMap((d) => [
      loc(d.inn, 'fr'),
      loc(d.inn, 'en'),
      bilingual(d.drugClass),
      bilingual(d.name),
      bilingual(d.firstLine || d.role),
    ]);
    const diag = (g.diagnosticCriteria || []).map((d) => bilingual(d.title || d.label || d.criterion || d));
    const targets = (g.therapeuticTargets || []).map((t) => bilingual(t.label || t.target || t));
    docs.push({
      docId: `guideline:${g.id}`,
      kind: 'guideline',
      entityId: g.id,
      titleFr: loc(g.title, 'fr'),
      titleEn: loc(g.title, 'en'),
      body: [bilingual(g.conditionName), bilingual(g.summary), ...drugs, ...diag, ...targets].filter(Boolean).join(' '),
      keywords: [
        g.id,
        g.framework,
        ...(g.clinicalDomains || []),
        ...(g.relatedProtocolIds || []),
        ...(g.keywords || []),
      ].filter(Boolean).join(' '),
      updatedAt: g.provenance?.lastReviewedAt || g.effectiveDate || '',
    });
  }

  // 3. Clinical evidence items
  for (const pack of readFrom('protocols/clinical-evidence')) {
    for (const item of pack.items || []) {
      const takeaways = (item.clinicalTakeaways || []).map((t) => bilingual(t));
      docs.push({
        docId: `evidence:${item.id}`,
        kind: 'clinical-evidence',
        entityId: item.id,
        titleFr: loc(item.title, 'fr'),
        titleEn: loc(item.title, 'en'),
        body: [bilingual(item.summary), ...takeaways].filter(Boolean).join(' '),
        keywords: [item.id, item.clinicalScope, item.sourceType, ...(item.conditions || []), ...(item.medications || []), ...(item.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: item.retrievedAt || item.publishedDate || '',
      });
    }
  }

  // 4. Drug references (`inn` is bilingual `{fr, en}`)
  for (const pack of readFrom('protocols/drug-references')) {
    for (const entry of pack.entries || []) {
      const innFr = loc(entry.inn, 'fr');
      const innEn = loc(entry.inn, 'en');
      const clsFr = loc(entry.therapeuticClass, 'fr');
      const clsEn = loc(entry.therapeuticClass, 'en');
      docs.push({
        docId: `drug-ref:${entry.id}`,
        kind: 'drug-reference',
        entityId: entry.id,
        titleFr: clsFr ? `${innFr} — ${clsFr}` : innFr,
        titleEn: clsEn ? `${innEn} — ${clsEn}` : innEn,
        body: [
          bilingual(entry.bill67Scope),
          bilingual(entry.contraindications),
          bilingual(entry.renalHepaticDosing),
          bilingual(entry.keyInteractions),
          bilingual(entry.pregnancyLactation),
        ].filter(Boolean).join(' '),
        keywords: [
          entry.id,
          innFr,
          innEn,
          clsFr,
          clsEn,
          ...(entry.brandNames || []),
          ...(entry.relatedProtocolIds || []),
          ...(entry.dpdSampleDins || []),
        ].filter(Boolean).join(' '),
        updatedAt: entry.retrievedAt || pack.provenance?.lastReviewedAt || pack.effectiveDate || '',
      });
    }
  }

  // 5. Drug interactions (`objectDrug` / `precipitantDrug`)
  for (const pack of readFrom('protocols/drug-interactions')) {
    for (const pair of pack.interactions || []) {
      const objFr = loc(pair.objectDrug, 'fr');
      const objEn = loc(pair.objectDrug, 'en');
      const precFr = loc(pair.precipitantDrug, 'fr');
      const precEn = loc(pair.precipitantDrug, 'en');
      docs.push({
        docId: `interaction:${pair.id}`,
        kind: 'drug-interaction',
        entityId: pair.id,
        titleFr: [objFr, precFr].filter(Boolean).join(' + '),
        titleEn: [objEn, precEn].filter(Boolean).join(' + '),
        body: [
          bilingual(pair.mechanism),
          bilingual(pair.clinicalEffect),
          bilingual(pair.managementGuidance),
          bilingual(pair.monitoringParameters),
          bilingual(pair.quebecContextNote),
        ].filter(Boolean).join(' '),
        keywords: [
          pair.id,
          objFr,
          objEn,
          precFr,
          precEn,
          loc(pair.objectClass, 'fr'),
          loc(pair.precipitantClass, 'fr'),
          pair.cluster,
          pair.severity,
          ...(pair.objectAliases || []),
          ...(pair.precipitantAliases || []),
          ...(pair.relatedProtocolIds || []),
        ].filter(Boolean).join(' '),
        updatedAt: pair.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 6. Billing acts & decision trees
  for (const pack of readFrom('protocols/billing')) {
    for (const act of pack.acts || []) {
      docs.push({
        docId: `billing:${act.id}`,
        kind: 'billing-act',
        entityId: act.id,
        titleFr: loc(act.title, 'fr'),
        titleEn: loc(act.title, 'en'),
        body: [bilingual(act.description), bilingual(act.notes)].filter(Boolean).join(' '),
        keywords: [act.id, act.category, act.legalInstrument, act.claimability, ...(act.rules || [])].filter(Boolean).join(' '),
        updatedAt: pack.effectiveDate || '',
      });
    }
  }
  for (const [id, tree] of Object.entries(PL67_DECISION_TREES)) {
    const nodeTexts = Object.values(tree.nodes || {}).map((n) => bilingual(n.prompt || n.question || n.title));
    const outcomeTexts = Object.values(tree.outcomes || {}).map((o) => bilingual(o.title || o.summary || o.guidance));
    docs.push({
      docId: `decision-tree:${id}`,
      kind: 'decision-tree',
      entityId: id,
      titleFr: loc(tree.title, 'fr'),
      titleEn: loc(tree.title, 'en'),
      body: [
        bilingual(tree.compactSteps),
        bilingual(tree.particularities),
        ...nodeTexts,
        ...outcomeTexts,
      ].filter(Boolean).join(' '),
      keywords: [id, tree.coverageRegime, ...(tree.rules || [])].filter(Boolean).join(' '),
      updatedAt: tree.effectiveDate || '',
    });
  }

  // 7. PIQ vaccines & Travel destinations
  for (const pack of readFrom('protocols/piq-vaccines')) {
    for (const v of pack.vaccines || []) {
      docs.push({
        docId: `piq:${v.id}`,
        kind: 'piq-vaccine',
        entityId: v.id,
        titleFr: loc(v.name || v.title, 'fr'),
        titleEn: loc(v.name || v.title, 'en'),
        body: [
          bilingual(v.coverageSummary),
          bilingual(v.indications),
          bilingual(v.dosingSchedules),
          bilingual(v.contraindications),
          bilingual(v.precautions),
        ].filter(Boolean).join(' '),
        keywords: [v.id, v.piqCode, v.category, v.vaccineType, ...(v.commercialNames || []), ...(v.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: v.piqUpdatedDate || v.retrievedAt || pack.effectiveDate || '',
      });
    }
  }
  for (const pack of readFrom('protocols/travel-destinations')) {
    for (const d of pack.destinations || []) {
      docs.push({
        docId: `travel:${d.id}`,
        kind: 'travel-destination',
        entityId: d.id,
        titleFr: loc(d.name || d.countryName, 'fr'),
        titleEn: loc(d.name || d.countryName, 'en'),
        body: [
          bilingual(d.region),
          bilingual(d.malariaProphylaxisGuidance),
          bilingual(d.yellowFeverRequirement),
          bilingual(d.vectorBorneRisks),
          bilingual(d.keyClinicalNotes),
        ].filter(Boolean).join(' '),
        keywords: [d.id, d.iso2, d.malariaRisk, ...(d.recommendedVaccines || []), ...(d.requiredVaccines || [])].filter(Boolean).join(' '),
        updatedAt: d.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 8. Practice notes (explicitly tagged as anecdotal-peer-note)
  for (const pack of readFrom('protocols/practice-notes')) {
    for (const n of pack.notes || []) {
      const hintText = (arr) => (Array.isArray(arr) ? arr.map((item) => bilingual(item)).filter(Boolean).join(' ') : '');
      docs.push({
        docId: `practice-note:${n.id}`,
        kind: 'practice-note',
        entityId: n.id,
        titleFr: loc(n.title, 'fr'),
        titleEn: loc(n.title, 'en'),
        body: [
          bilingual(n.scenario),
          bilingual(n.practicalTakeaway),
          bilingual(n.officialCrossCheck),
          hintText(n.intakeQuestionsToEnsure),
          hintText(n.documentationChecklist),
        ].filter(Boolean).join(' '),
        keywords: [n.id, n.topic, ...(n.billingRules || []), ...(n.conditions || []), ...(n.medications || []), ...(n.keywords || [])].filter(Boolean).join(' '),
        updatedAt: n.observedDate || pack.effectiveDate || '',
      });
    }
  }

  // 9. Professional activities & practice questions
  for (const pack of readFrom('protocols/activities')) {
    for (const act of pack.activities || []) {
      docs.push({
        docId: `activity:${act.id}`,
        kind: 'professional-activity',
        entityId: act.id,
        titleFr: loc(act.title, 'fr'),
        titleEn: loc(act.title, 'en'),
        body: [bilingual(act.summary), bilingual(act.legalBasis), bilingual(act.conditions), bilingual(act.exclusions)].filter(Boolean).join(' '),
        keywords: [act.id, act.category, act.status, ...(act.relatedProtocolIds || []), ...(act.relatedBillingActIds || []), ...(act.relatedRuleCodes || [])].filter(Boolean).join(' '),
        updatedAt: pack.effectiveDate || '',
      });
    }
    for (const pq of pack.practiceQuestions || []) {
      docs.push({
        docId: `practice-question:${pq.id}`,
        kind: 'practice-question',
        entityId: pq.id,
        titleFr: loc(pq.question, 'fr'),
        titleEn: loc(pq.question, 'en'),
        body: [bilingual(pq.answer), bilingual(pq.keyPoints)].filter(Boolean).join(' '),
        keywords: [pq.id, ...(pq.relatedActivityIds || [])].filter(Boolean).join(' '),
        updatedAt: pack.effectiveDate || '',
      });
    }
  }

  // 10. Lab intervals & Lab requisitions
  for (const pack of readFrom('protocols/lab-intervals')) {
    for (const iv of pack.intervals || []) {
      docs.push({
        docId: `lab-interval:${iv.id}`,
        kind: 'lab-interval',
        entityId: iv.id,
        titleFr: `${iv.analyteCode || ''} — ${loc(iv.name, 'fr')}`.replace(/^\s*—\s*/, '').trim(),
        titleEn: `${iv.analyteCode || ''} — ${loc(iv.name, 'en')}`.replace(/^\s*—\s*/, '').trim(),
        body: [bilingual(iv.clinicalSignificance), bilingual(iv.samplingNotes), iv.siUnit, iv.conventionalUnit].filter(Boolean).join(' '),
        keywords: [iv.id, iv.analyteCode, iv.panel, iv.category, ...(iv.aliases || []), ...(iv.relatedMedications || []), ...(iv.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: iv.retrievedAt || pack.effectiveDate || '',
      });
    }
  }
  for (const pack of readFrom('protocols/lab-requisitions')) {
    for (const t of pack.tests || []) {
      docs.push({
        docId: `lab-req-test:${t.id}`,
        kind: 'lab-requisition',
        entityId: t.id,
        titleFr: loc(t.name, 'fr'),
        titleEn: loc(t.name, 'en'),
        body: [
          bilingual(t.department),
          bilingual(t.sectionLabel),
          bilingual(t.tubeOrMedium),
          bilingual(t.fastingOrTiming),
          bilingual(t.pharmacistOrderingScope),
          bilingual(t.followUpIndications),
        ].filter(Boolean).join(' '),
        keywords: [t.id, t.formNumber, t.printoCode, ...(t.aliases || []), ...(t.labCodes || []), ...(t.relatedMedications || []), ...(t.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: t.retrievedAt || pack.effectiveDate || '',
      });
    }
    for (const panel of pack.followUpPanels || []) {
      docs.push({
        docId: `lab-req-panel:${panel.id}`,
        kind: 'lab-requisition',
        entityId: panel.id,
        titleFr: loc(panel.title, 'fr'),
        titleEn: loc(panel.title, 'en'),
        body: [bilingual(panel.clinicalContext), bilingual(panel.recommendedTiming), bilingual(panel.clinicalTriggers)].filter(Boolean).join(' '),
        keywords: [panel.id, ...(panel.formNumbers || []), ...(panel.relatedMedications || []), ...(panel.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: pack.effectiveDate || '',
      });
    }
  }

  // 11. Lactation & Pregnancy profiles
  for (const pack of readFrom('protocols/lactation-pregnancy')) {
    for (const pr of pack.profiles || []) {
      docs.push({
        docId: `lactation:${pr.id}`,
        kind: 'lactation-pregnancy',
        entityId: pr.id,
        titleFr: loc(pr.drugName, 'fr'),
        titleEn: loc(pr.drugName, 'en'),
        body: [
          bilingual(pr.lactationSummary),
          bilingual(pr.pregnancySummary),
          bilingual(pr.infantMonitoring),
          bilingual(pr.saferAlternative),
          bilingual(pr.quebecContextNote),
        ].filter(Boolean).join(' '),
        keywords: [pr.id, pr.category, loc(pr.drugClass, 'fr'), pr.lactationCompatibility, pr.pregnancyRiskCategory, ...(pr.aliases || []), ...(pr.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: pr.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 12. Pediatric dosing rules
  for (const pack of readFrom('protocols/pediatric-dosing')) {
    for (const r of pack.rules || []) {
      docs.push({
        docId: `pediatric:${r.id}`,
        kind: 'pediatric-dosing',
        entityId: r.id,
        titleFr: `${loc(r.drugName, 'fr')} — ${loc(r.indication, 'fr')}`.replace(/\s*—\s*$/, '').trim(),
        titleEn: `${loc(r.drugName, 'en')} — ${loc(r.indication, 'en')}`.replace(/\s*—\s*$/, '').trim(),
        body: [
          bilingual(r.weightBasedDose),
          bilingual(r.maxSingleDose),
          bilingual(r.maxDailyCap),
          bilingual(r.reconstitutionBud),
          bilingual(r.concentrationSafetyWarning),
          bilingual(r.counselingNotes),
        ].filter(Boolean).join(' '),
        keywords: [r.id, r.category, loc(r.drugName, 'fr'), loc(r.drugName, 'en'), ...(r.aliases || []), ...(r.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: r.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 13. Renal / Hepatic dosing & SADMANS sick-day rules
  for (const pack of readFrom('protocols/renal-hepatic-dosing')) {
    for (const r of pack.rules || []) {
      docs.push({
        docId: `renal-hepatic:${r.id}`,
        kind: 'renal-hepatic-dosing',
        entityId: r.id,
        titleFr: loc(r.drugName, 'fr'),
        titleEn: loc(r.drugName, 'en'),
        body: [
          bilingual(r.renalContraindicationCutoff),
          bilingual(r.hepaticChildPughGuidance),
          bilingual(r.dialysisNote),
          bilingual(r.saferAlternative),
          bilingual(r.quebecContextNote),
        ].filter(Boolean).join(' '),
        keywords: [r.id, r.category, r.organDomain, r.sadmansLetter, loc(r.drugClass, 'fr'), ...(r.aliases || []), ...(r.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: r.retrievedAt || pack.effectiveDate || '',
      });
    }
    for (const s of pack.sickDayRules || []) {
      docs.push({
        docId: `sadmans:${s.id}`,
        kind: 'renal-hepatic-dosing',
        entityId: s.id,
        titleFr: `SADMANS ${s.sadmansLetter || ''} — ${loc(s.drugClassLabel, 'fr')}`.trim(),
        titleEn: `SADMANS ${s.sadmansLetter || ''} — ${loc(s.drugClassLabel, 'en')}`.trim(),
        body: [bilingual(s.holdTriggers), bilingual(s.restartGuidance), bilingual(s.specialWarnings), bilingual(s.euglycemicDkaWarning)].filter(Boolean).join(' '),
        keywords: [s.id, 'sadmans', s.sadmansLetter, ...(s.exemplarDrugs || []), ...(s.aliases || []), ...(s.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: s.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 14. Counter matrices (do-not-crush, inhaler devices, narrow therapeutic index, etc.)
  for (const pack of readFrom('protocols/counter-matrices')) {
    for (const r of pack.rules || []) {
      docs.push({
        docId: `counter-matrix:${r.id}`,
        kind: 'counter-matrix',
        entityId: r.id,
        titleFr: loc(r.drugName, 'fr'),
        titleEn: loc(r.drugName, 'en'),
        body: [
          bilingual(r.canadianFormulation),
          bilingual(r.clinicalHazard),
          bilingual(r.enteralTubeGuidance),
          bilingual(r.canadianAlternative),
        ].filter(Boolean).join(' '),
        keywords: [r.id, pack.matrixKind, r.group, r.actionFlag, ...(r.aliases || []), ...(r.dpdDins || []), ...(r.relatedProtocolIds || [])].filter(Boolean).join(' '),
        updatedAt: r.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 15. Safety alerts (Health Canada recalls)
  for (const pack of readFrom('protocols/safety-alerts')) {
    for (const a of pack.alerts || []) {
      docs.push({
        docId: `safety-alert:${a.id}`,
        kind: 'safety-alert',
        entityId: a.id,
        titleFr: loc(a.title, 'fr'),
        titleEn: loc(a.title, 'en'),
        body: [bilingual(a.product), bilingual(a.issue), bilingual(a.actionSummary)].filter(Boolean).join(' '),
        keywords: [a.id, a.category, a.recallClass, a.organization, ...(a.matchedInns || []), ...(a.dins || [])].filter(Boolean).join(' '),
        updatedAt: a.publishedAt || a.retrievedAt || pack.effectiveDate || '',
      });
    }
  }

  // 16. RAMQ exception codes
  const ramqPack = readJson('protocols/ramq-codes.json');
  for (const c of ramqPack?.codes || []) {
    docs.push({
      docId: `ramq-code:${c.code}`,
      kind: 'ramq-code',
      entityId: c.code,
      titleFr: `${c.code} — ${loc(c.label, 'fr')}`.trim(),
      titleEn: `${c.code} — ${loc(c.label, 'en')}`.trim(),
      body: [bilingual(c.summary), bilingual(c.conditions), bilingual(c.exclusions)].filter(Boolean).join(' '),
      keywords: [c.code, c.category, c.verificationStatus].filter(Boolean).join(' '),
      updatedAt: c.effectiveDate || ramqPack.updatedAt || '',
    });
  }

  // 17. Official clinical references catalog (Boîte à outils)
  const refCat = readJson('protocols/references-catalog.json');
  for (const ref of refCat?.references || []) {
    docs.push({
      docId: `ref-catalog:${ref.id}`,
      kind: 'reference-catalog',
      entityId: ref.id,
      titleFr: loc(ref.title, 'fr'),
      titleEn: loc(ref.title, 'en'),
      body: [ref.authority, ref.category, ref.url].filter(Boolean).join(' '),
      keywords: [ref.id, ref.authority, ref.category, ref.language, ...(ref.tags || [])].filter(Boolean).join(' '),
      updatedAt: refCat.updatedAt || '',
    });
  }

  return docs;
}

async function computeLocalEmbeddings(docs, { modelId = DEFAULT_MODEL, cacheDir = null } = {}) {
  const { pipeline, env } = await import('@huggingface/transformers');
  if (cacheDir) env.cacheDir = cacheDir;
  env.allowLocalModels = true;
  const extractor = await pipeline('feature-extraction', modelId, { dtype: 'q8' });
  const embeddings = new Map();
  let dim = 0;
  const batchSize = 16;
  for (let i = 0; i < docs.length; i += batchSize) {
    const batch = docs.slice(i, i + batchSize);
    const inputs = batch.map((d) => {
      const txt = `passage: ${d.titleFr} | ${d.titleEn}. ${d.keywords}. ${d.body}`.slice(0, 1200);
      return txt;
    });
    const out = await extractor(inputs, { pooling: 'mean', normalize: true });
    const dims = out.dims; // [batch, dim]
    dim = dims[dims.length - 1];
    const flat = out.data;
    for (let j = 0; j < batch.length; j += 1) {
      const slice = flat.slice(j * dim, (j + 1) * dim);
      embeddings.set(batch[j].docId, Float32Array.from(slice));
    }
  }
  return { embeddings, embeddingDim: dim, embeddingModel: modelId };
}

function parseCliArgs(argv) {
  const out = {
    out: DEFAULT_OUT,
    withEmbeddings: false,
    model: DEFAULT_MODEL,
    cacheDir: process.env.PHARMASOINS_HF_CACHE_DIR || null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) out.out = path.resolve(argv[++i]);
    else if (arg === '--with-embeddings') out.withEmbeddings = true;
    else if (arg === '--model' && argv[i + 1]) out.model = argv[++i];
    else if (arg === '--cache-dir' && argv[i + 1]) out.cacheDir = path.resolve(argv[++i]);
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/build-hybrid-search-index.mjs [--out <path>] [--with-embeddings] [--model <hf-id>] [--cache-dir <dir>] [--json]');
    process.exit(0);
  }
  const startedAt = Date.now();
  const docs = collectHybridSearchDocuments(ROOT);
  let embeddings = null;
  let embeddingDim = 0;
  let embeddingModel = null;

  if (opts.withEmbeddings) {
    const emb = await computeLocalEmbeddings(docs, { modelId: opts.model, cacheDir: opts.cacheDir });
    embeddings = emb.embeddings;
    embeddingDim = emb.embeddingDim;
    embeddingModel = emb.embeddingModel;
  }

  const res = writeHybridSearchIndex(opts.out, docs, { embeddings, embeddingModel, embeddingDim });
  const summary = {
    ok: true,
    ...res,
    elapsedMs: Date.now() - startedAt,
  };
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`hybrid-search-index: wrote ${summary.docCount} docs (${summary.vectorCount} vectors, model=${summary.embeddingModel || 'none'}) to ${summary.dbPath} in ${summary.elapsedMs} ms`);
  }
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error(`build-hybrid-search-index error: ${err?.message || String(err)}`);
    process.exit(1);
  });
}
