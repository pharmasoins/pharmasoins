#!/usr/bin/env node
/**
 * Law-abiding raw corpus fetcher for Milestone A4 (56 new Bill 67, minor-ailment,
 * HIV PEP/PrEP, contraception, TDM, and chronic disease DrugReferenceEntry records).
 *
 * Queries ONLY active open-rights sources (`health-canada-dpd`, `openfda-drug-label`)
 * via `fetchRegisteredSource`, writes all raw payloads strictly outside Git under
 * `DEFAULT_RAW_ROOT`, and emits a compact grounding summary at `<rawDir>/a4-drug-summary.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RAW_ROOT, fetchRegisteredSource } from './fetch.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DPD_BASE = 'https://health-products.canada.ca/api/drug';
const OPENFDA_BASE = 'https://api.fda.gov/drug/label.json';

export const A4_DRUG_TARGETS = [
  // Group A: 11 uncovered clinical protocols (36 drugs)
  {
    id: 'metoclopramide',
    dpdIngredients: ['METOCLOPRAMIDE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"METOCLOPRAMIDE"'],
  },
  {
    id: 'ondansetron',
    dpdIngredients: ['ONDANSETRON'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"ONDANSETRON"'],
  },
  {
    id: 'domperidone',
    dpdIngredients: ['DOMPERIDONE'],
    expectedAiCount: 1,
    usMarketed: false,
  },
  {
    id: 'bictegravir-emtricitabine-tenofovir-alafenamide',
    dpdIngredients: ['BICTEGRAVIR', 'EMTRICITABINE', 'TENOFOVIR ALAFENAMIDE'],
    dpdAllIngredientsMatch: ['BICTEGRAVIR', 'EMTRICITABINE', 'TENOFOVIR'],
    expectedAiCount: 3,
    openfdaQueries: ['openfda.generic_name:"BICTEGRAVIR" AND openfda.generic_name:"EMTRICITABINE"'],
  },
  {
    id: 'dolutegravir',
    dpdIngredients: ['DOLUTEGRAVIR'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"TIVICAY"', 'openfda.generic_name:"DOLUTEGRAVIR SODIUM"'],
    openfdaExcludeGeneric: /ABACAVIR|LAMIVUDINE|RILPIVIRINE/i,
  },
  {
    id: 'tenofovir-disoproxil-emtricitabine',
    dpdIngredients: ['EMTRICITABINE', 'TENOFOVIR DISOPROXIL'],
    dpdAllIngredientsMatch: ['EMTRICITABINE', 'TENOFOVIR DISOPROXIL'],
    expectedAiCount: 2,
    openfdaQueries: ['openfda.generic_name:"EMTRICITABINE" AND openfda.generic_name:"TENOFOVIR DISOPROXIL FUMARATE"'],
  },
  {
    id: 'tenofovir-alafenamide-emtricitabine',
    dpdIngredients: ['EMTRICITABINE', 'TENOFOVIR ALAFENAMIDE'],
    dpdAllIngredientsMatch: ['EMTRICITABINE', 'TENOFOVIR ALAFENAMIDE'],
    expectedAiCount: 2,
    openfdaQueries: ['openfda.brand_name:"DESCOVY"', 'openfda.generic_name:"EMTRICITABINE AND TENOFOVIR ALAFENAMIDE FUMARATE"'],
    openfdaExcludeGeneric: /BICTEGRAVIR|ELVITEGRAVIR|DARUNAVIR|COBICISTAT|RILPIVIRINE/i,
  },
  {
    id: 'raltegravir',
    dpdIngredients: ['RALTEGRAVIR'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"ISENTRESS"', 'openfda.generic_name:"RALTEGRAVIR"'],
  },
  {
    id: 'cabotegravir',
    dpdIngredients: ['CABOTEGRAVIR'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"APRETUDE"', 'openfda.brand_name:"VOCABRIA"'],
    openfdaExcludeGeneric: /RILPIVIRINE/i,
  },
  {
    id: 'benzoyl-peroxide',
    dpdIngredients: ['BENZOYL PEROXIDE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"BENZOYL PEROXIDE" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'adapalene',
    dpdIngredients: ['ADAPALENE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"DIFFERIN" AND openfda.generic_name:"ADAPALENE"'],
    openfdaExcludeGeneric: /BENZOYL/i,
  },
  {
    id: 'tretinoin',
    dpdIngredients: ['TRETINOIN'],
    dpdExcludeIngredients: ['ISOTRETINOIN', 'ALITRETINOIN'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: [
      'openfda.brand_name:"RETIN-A" AND openfda.route:"TOPICAL"',
      'openfda.generic_name:"TRETINOIN" AND openfda.route:"TOPICAL" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"',
    ],
  },
  {
    id: 'clindamycin-topical',
    dpdIngredients: ['CLINDAMYCIN'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"CLINDAMYCIN PHOSPHATE" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'azelaic-acid',
    dpdIngredients: ['AZELAIC ACID'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"FINACEA"', 'openfda.generic_name:"AZELAIC ACID" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'isotretinoin',
    dpdIngredients: ['ISOTRETINOIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"ISOTRETINOIN" AND boxed_warning:"EMBRYO"'],
  },
  {
    id: 'triamcinolone-acetonide',
    dpdIngredients: ['TRIAMCINOLONE ACETONIDE', 'TRIAMCINOLONE'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS|BUCCAL|DENTAL|MUCOUS/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"TRIAMCINOLONE ACETONIDE" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'benzydamine',
    dpdIngredients: ['BENZYDAMINE'],
    expectedAiCount: 1,
    usMarketed: false,
  },
  {
    id: 'lidocaine-topical',
    dpdIngredients: ['LIDOCAINE'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS|MUCOUS|TRANSDERMAL|BUCCAL/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: [
      'openfda.generic_name:"LIDOCAINE" AND openfda.route:"TOPICAL" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"',
      'openfda.generic_name:"LIDOCAINE HYDROCHLORIDE" AND openfda.route:"TOPICAL"',
    ],
    openfdaExcludeGeneric: /GLYCERIN|PRILOCAINE|TETRACAINE|MENTHOL/i,
  },
  {
    id: 'nicotine',
    dpdIngredients: ['NICOTINE', 'NICOTINE POLACRILEX', 'NICOTINE BITARTRATE'],
    dpdScanFromStartToo: true,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"NICOTINE"'],
  },
  {
    id: 'varenicline',
    dpdIngredients: ['VARENICLINE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"VARENICLINE"'],
  },
  {
    id: 'bupropion',
    dpdIngredients: ['BUPROPION'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"BUPROPION HYDROCHLORIDE" AND boxed_warning:"SUICIDAL"'],
  },
  {
    id: 'cytisine',
    dpdIngredients: ['CYTISINE'],
    dpdSkip: true,
    usMarketed: false,
  },
  {
    id: 'ethinyl-estradiol-levonorgestrel',
    dpdIngredients: ['ETHINYL ESTRADIOL', 'LEVONORGESTREL'],
    dpdAllIngredientsMatch: ['ETHINYL ESTRADIOL', 'LEVONORGESTREL'],
    expectedAiCount: 2,
    openfdaQueries: ['openfda.generic_name:"LEVONORGESTREL AND ETHINYL ESTRADIOL" AND boxed_warning:"CIGARETTE"'],
  },
  {
    id: 'norethindrone',
    dpdIngredients: ['NORETHINDRONE', 'NORETHISTERONE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"CAMILA"', 'openfda.brand_name:"ERRIN"', 'openfda.generic_name:"NORETHINDRONE"'],
    openfdaExcludeGeneric: /ETHINYL/i,
  },
  {
    id: 'drospirenone',
    dpdIngredients: ['DROSPIRENONE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"SLYND"'],
    openfdaExcludeGeneric: /ETHINYL/i,
  },
  {
    id: 'medroxyprogesterone-acetate',
    dpdIngredients: ['MEDROXYPROGESTERONE'],
    expectedAiCount: 1,
    dpdBrandHint: /DEPO-PROVERA|MEDROXYPROGESTERONE/i,
    openfdaQueries: ['openfda.generic_name:"MEDROXYPROGESTERONE ACETATE" AND boxed_warning:"BONE"'],
  },
  {
    id: 'ulipristal-acetate',
    dpdIngredients: ['ULIPRISTAL'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"ULIPRISTAL ACETATE"'],
  },
  {
    id: 'levonorgestrel',
    dpdIngredients: ['LEVONORGESTREL'],
    dpdRouteMatch: /ORAL/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.brand_name:"PLAN B ONE-STEP"', 'openfda.brand_name:"TAKE ACTION"', 'openfda.generic_name:"LEVONORGESTREL" AND openfda.route:"ORAL"'],
    openfdaExcludeGeneric: /ETHINYL/i,
  },
  {
    id: 'hydrocortisone-topical',
    dpdIngredients: ['HYDROCORTISONE'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"HYDROCORTISONE" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'betamethasone-valerate',
    dpdIngredients: ['BETAMETHASONE VALERATE', 'BETAMETHASONE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"BETAMETHASONE VALERATE" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'tacrolimus-topical',
    dpdIngredients: ['TACROLIMUS'],
    dpdRouteMatch: /TOPICAL|CUTANEOUS/i,
    dpdScanMax: 80,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"TACROLIMUS" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'pimecrolimus',
    dpdIngredients: ['PIMECROLIMUS'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"PIMECROLIMUS" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'hydroxyzine',
    dpdIngredients: ['HYDROXYZINE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"HYDROXYZINE"'],
  },
  {
    id: 'permethrin',
    dpdIngredients: ['PERMETHRIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"PERMETHRIN" AND openfda.route:"TOPICAL"'],
  },
  {
    id: 'dimethicone',
    dpdIngredients: ['DIMETHICONE'],
    dpdSkip: true,
    usMarketed: false,
  },
  {
    id: 'folic-acid',
    dpdIngredients: ['FOLIC ACID'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"FOLIC ACID" AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"'],
    openfdaExcludeGeneric: /IRON|FERROUS|CYANOCOBALAMIN|PYRIDOXINE|CHOLECALCIFEROL/i,
  },

  // Group B: 7 TDM analytes & 13 priority chronic / anticoagulation medications (20 drugs)
  {
    id: 'edoxaban',
    dpdIngredients: ['EDOXABAN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"EDOXABAN" AND boxed_warning:"DISCONTINUATION"'],
  },
  {
    id: 'dabigatran',
    dpdIngredients: ['DABIGATRAN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"DABIGATRAN ETEXILATE" AND boxed_warning:"DISCONTINUATION"'],
  },
  {
    id: 'lithium',
    dpdIngredients: ['LITHIUM'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"LITHIUM CARBONATE" AND boxed_warning:"LITHIUM TOXICITY"'],
  },
  {
    id: 'digoxin',
    dpdIngredients: ['DIGOXIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"DIGOXIN"'],
  },
  {
    id: 'vancomycin',
    dpdIngredients: ['VANCOMYCIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"VANCOMYCIN HYDROCHLORIDE"'],
  },
  {
    id: 'phenytoin',
    dpdIngredients: ['PHENYTOIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"PHENYTOIN"'],
  },
  {
    id: 'carbamazepine',
    dpdIngredients: ['CARBAMAZEPINE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"CARBAMAZEPINE" AND boxed_warning:"APLASTIC"'],
  },
  {
    id: 'valproic-acid',
    dpdIngredients: ['VALPROIC ACID', 'DIVALPROEX', 'VALPROATE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"DIVALPROEX SODIUM" AND boxed_warning:"HEPATOTOXICITY"'],
  },
  {
    id: 'theophylline',
    dpdIngredients: ['THEOPHYLLINE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"THEOPHYLLINE"'],
  },
  {
    id: 'amiodarone',
    dpdIngredients: ['AMIODARONE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"AMIODARONE HYDROCHLORIDE" AND boxed_warning:"PULMONARY TOXICITY"'],
  },
  {
    id: 'methotrexate',
    dpdIngredients: ['METHOTREXATE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"METHOTREXATE" AND boxed_warning:"MORTALITY"'],
  },
  {
    id: 'furosemide',
    dpdIngredients: ['FUROSEMIDE'],
    dpdRouteMatch: /ORAL/i,
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"FUROSEMIDE" AND openfda.route:"ORAL"'],
  },
  {
    id: 'spironolactone',
    dpdIngredients: ['SPIRONOLACTONE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"SPIRONOLACTONE"'],
  },
  {
    id: 'gabapentin',
    dpdIngredients: ['GABAPENTIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"GABAPENTIN"'],
  },
  {
    id: 'pregabalin',
    dpdIngredients: ['PREGABALIN'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"PREGABALIN"'],
  },
  {
    id: 'clopidogrel',
    dpdIngredients: ['CLOPIDOGREL'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"CLOPIDOGREL" AND boxed_warning:"CYP2C19"'],
  },
  {
    id: 'sacubitril-valsartan',
    dpdIngredients: ['SACUBITRIL', 'VALSARTAN'],
    dpdAllIngredientsMatch: ['SACUBITRIL', 'VALSARTAN'],
    expectedAiCount: 2,
    openfdaQueries: ['openfda.generic_name:"SACUBITRIL AND VALSARTAN"'],
  },
  {
    id: 'alendronate',
    dpdIngredients: ['ALENDRONATE', 'ALENDRONIC'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"ALENDRONATE SODIUM"'],
  },
  {
    id: 'denosumab',
    dpdIngredients: ['DENOSUMAB'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"DENOSUMAB" AND boxed_warning:"HYPOCALCEMIA"'],
  },
  {
    id: 'insulin-glargine',
    dpdIngredients: ['INSULIN GLARGINE'],
    expectedAiCount: 1,
    openfdaQueries: ['openfda.generic_name:"INSULIN GLARGINE"'],
  },
];

function buildOpenFdaUrl(query) {
  return `${OPENFDA_BASE}?search=${encodeURIComponent(query)}&limit=3`;
}

function cleanSnippet(arrOrStr, maxLen = 600) {
  const raw = Array.isArray(arrOrStr) ? arrOrStr[0] : arrOrStr;
  if (typeof raw !== 'string') return null;
  const normalized = raw
    .replace(/\s+/g, ' ')
    .replace(/\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/g, '[official contact]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[official contact]')
    .trim();
  return normalized ? normalized.slice(0, maxLen) : null;
}

function pickCleanShortQuote(label) {
  const candidates = [
    ...(Array.isArray(label?.boxed_warning) ? label.boxed_warning : []),
    ...(Array.isArray(label?.warnings_and_cautions) ? label.warnings_and_cautions : []),
    ...(Array.isArray(label?.warnings_and_precautions) ? label.warnings_and_precautions : []),
    ...(Array.isArray(label?.contraindications) ? label.contraindications : []),
    ...(Array.isArray(label?.warnings) ? label.warnings : []),
    ...(Array.isArray(label?.dosage_and_administration) ? label.dosage_and_administration : []),
    ...(Array.isArray(label?.use_in_specific_populations) ? label.use_in_specific_populations : []),
    ...(Array.isArray(label?.indications_and_usage) ? label.indications_and_usage : []),
  ];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const text = raw.replace(/\s+/g, ' ').trim();
    const sentences = text.split(/(?<=[.!?])\s+/);
    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length < 40 || trimmed.length > 215) continue;
      if (/\d{3}[-.\s]\d{3}[-.\s]\d{4}|@|fda\.gov\/medwatch|1-800/i.test(trimmed)) continue;
      if (/^(?:\d+\s+)?CONTRAINDICATIONS\b.*\bNone\b/i.test(trimmed)) continue;
      if (/^\[?see\s+[A-Z]/i.test(trimmed)) continue;
      if (/^(WARNING|CONTRAINDICATIONS|BOXED WARNING|DOSAGE AND ADMINISTRATION):?\s*$/i.test(trimmed)) continue;
      if (trimmed.split(/\s+/).length < 6) continue;
      return trimmed;
    }
    if (
      text.length >= 45
      && text.length <= 215
      && text.split(/\s+/).length >= 6
      && !/\d{3}[-.\s]\d{3}[-.\s]\d{4}|@|1-800/i.test(text)
      && !/\bCONTRAINDICATIONS\b.*\bNone\b/i.test(text)
    ) {
      return text;
    }
  }
  return null;
}

function formatEffectiveDate(rawTime) {
  const s = String(rawTime || '').replace(/[^0-9]/g, '');
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return new Date().toISOString().slice(0, 10);
}

async function resolveDpdForTarget(target, rawDir) {
  if (target.dpdSkip) {
    return { dpdSampleDins: [], primaryProduct: null };
  }
  const foundDins = [];
  let primaryProduct = null;
  const candidateCodes = [];
  const seenCodes = new Set();
  const scanMax = target.dpdScanMax || 40;

  for (const ingQuery of target.dpdIngredients) {
    const url = `${DPD_BASE}/activeingredient/?lang=en&type=json&ingredientname=${encodeURIComponent(ingQuery)}`;
    let rows = [];
    try {
      const meta = await fetchRegisteredSource({
        sourceId: 'health-canada-dpd',
        url,
        outDir: rawDir,
        minIntervalMs: 250,
      });
      const parsed = JSON.parse(fs.readFileSync(meta.filePath, 'utf8'));
      if (Array.isArray(parsed)) rows = parsed;
    } catch {
      rows = [];
    }
    for (let i = rows.length - 1; i >= 0 && candidateCodes.length < scanMax; i -= 1) {
      const dc = Number(rows[i]?.drug_code);
      if (!Number.isSafeInteger(dc) || dc < 1 || seenCodes.has(dc)) continue;
      seenCodes.add(dc);
      candidateCodes.push(dc);
    }
    if (target.dpdScanFromStartToo && rows.length > 0) {
      for (let i = 0; i < rows.length && candidateCodes.length < scanMax + 30; i += 1) {
        const dc = Number(rows[i]?.drug_code);
        if (!Number.isSafeInteger(dc) || dc < 1 || seenCodes.has(dc)) continue;
        seenCodes.add(dc);
        candidateCodes.push(dc);
      }
    }
    if (candidateCodes.length >= scanMax) break;
  }

  for (const dc of candidateCodes) {
    if (foundDins.length >= 8) break;
    try {
      const prodMeta = await fetchRegisteredSource({
        sourceId: 'health-canada-dpd',
        url: `${DPD_BASE}/drugproduct/?id=${dc}&lang=fr&type=json`,
        outDir: rawDir,
        minIntervalMs: 250,
      });
      const prod = JSON.parse(fs.readFileSync(prodMeta.filePath, 'utf8'));
      if (!prod || prod.class_name !== 'Humain') continue;
      if (target.expectedAiCount && Number(prod.number_of_ais) !== target.expectedAiCount) continue;

      const din = String(prod.drug_identification_number || '').trim();
      if (!/^\d{8}$/.test(din)) continue;

      if (target.dpdRouteMatch) {
        const routeMeta = await fetchRegisteredSource({
          sourceId: 'health-canada-dpd',
          url: `${DPD_BASE}/route/?id=${dc}&lang=en&type=json`,
          outDir: rawDir,
          minIntervalMs: 250,
        });
        const routeRows = JSON.parse(fs.readFileSync(routeMeta.filePath, 'utf8'));
        const routes = (Array.isArray(routeRows) ? routeRows : [routeRows])
          .map((r) => String(r?.route_of_administration_name || ''));
        if (!routes.some((r) => target.dpdRouteMatch.test(r))) continue;
      }

      if (
        (Array.isArray(target.dpdAllIngredientsMatch) && target.dpdAllIngredientsMatch.length > 0)
        || (Array.isArray(target.dpdExcludeIngredients) && target.dpdExcludeIngredients.length > 0)
      ) {
        const aiMeta = await fetchRegisteredSource({
          sourceId: 'health-canada-dpd',
          url: `${DPD_BASE}/activeingredient/?id=${dc}&lang=en&type=json`,
          outDir: rawDir,
          minIntervalMs: 250,
        });
        const aiRows = JSON.parse(fs.readFileSync(aiMeta.filePath, 'utf8'));
        const aiNames = (Array.isArray(aiRows) ? aiRows : []).map((r) => String(r?.ingredient_name || '').toUpperCase());
        if (Array.isArray(target.dpdExcludeIngredients)) {
          if (target.dpdExcludeIngredients.some((ex) => aiNames.some((n) => n.includes(ex)))) continue;
        }
        if (Array.isArray(target.dpdAllIngredientsMatch)) {
          const allMatch = target.dpdAllIngredientsMatch.every((needle) => aiNames.some((n) => n.includes(needle)));
          if (!allMatch) continue;
        }
      }

      if (target.dpdBrandHint && foundDins.length === 0 && !target.dpdBrandHint.test(String(prod.brand_name || ''))) {
        // Still allow if we're deep into candidates, but prefer matching topical/route brands first
        if (candidateCodes.indexOf(dc) < Math.min(18, candidateCodes.length - 4)) continue;
      }

      const statusMeta = await fetchRegisteredSource({
        sourceId: 'health-canada-dpd',
        url: `${DPD_BASE}/status/?id=${dc}&lang=en&type=json`,
        outDir: rawDir,
        minIntervalMs: 250,
      });
      const st = JSON.parse(fs.readFileSync(statusMeta.filePath, 'utf8'));
      const statusText = String(st?.status || '');
      const isMarketed = st?.external_status_code === 2 || /marketed|commercialis/i.test(statusText);
      if (!isMarketed) continue;

      if (!foundDins.includes(din)) foundDins.push(din);
      if (!primaryProduct) {
        primaryProduct = {
          drugCode: dc,
          din,
          brandName: String(prod.brand_name || '').trim(),
          lastUpdateDate: /^\d{4}-\d{2}-\d{2}$/.test(String(prod.last_update_date || ''))
            ? prod.last_update_date
            : new Date().toISOString().slice(0, 10),
          citationUrl: `${DPD_BASE}/drugproduct/?id=${dc}&lang=fr&type=json`,
        };
      }
    } catch {
      // Skip errored candidate
    }
  }

  return {
    dpdSampleDins: foundDins.slice(0, 8),
    primaryProduct,
  };
}

async function resolveOpenFdaForTarget(target, rawDir) {
  if (target.usMarketed === false) return null;
  const fallbacks = [
    ...(target.openfdaQueries || []),
    `openfda.substance_name:"${target.dpdIngredients[0]}"`,
  ];
  for (const query of fallbacks) {
    const url = buildOpenFdaUrl(query);
    try {
      const meta = await fetchRegisteredSource({
        sourceId: 'openfda-drug-label',
        url,
        outDir: rawDir,
        minIntervalMs: 400,
      });
      const doc = JSON.parse(fs.readFileSync(meta.filePath, 'utf8'));
      const candidates = Array.isArray(doc?.results) ? doc.results : [];
      const label = candidates.find((cand) => {
        if (!cand) return false;
        if (target.openfdaExcludeGeneric) {
          const gen = (cand.openfda?.generic_name || []).join(' ');
          const brand = (cand.openfda?.brand_name || []).join(' ');
          if (target.openfdaExcludeGeneric.test(`${gen} ${brand}`)) return false;
        }
        return true;
      }) || (target.openfdaExcludeGeneric ? null : candidates[0]);
      if (!label) continue;
      return {
        url,
        effectiveDate: formatEffectiveDate(label.effective_time),
        filePath: meta.filePath,
        brandName: label.openfda?.brand_name?.[0] || null,
        genericName: label.openfda?.generic_name?.[0] || null,
        route: label.openfda?.route?.[0] || null,
        hasBoxedWarning: Array.isArray(label.boxed_warning) && label.boxed_warning.length > 0,
        sourceQuoteCandidate: pickCleanShortQuote(label),
        snippets: {
          boxed_warning: cleanSnippet(label.boxed_warning, 700),
          contraindications: cleanSnippet(label.contraindications, 700),
          dosage_and_administration: cleanSnippet(label.dosage_and_administration, 700),
          drug_interactions: cleanSnippet(label.drug_interactions, 700),
          use_in_specific_populations: cleanSnippet(label.use_in_specific_populations || label.pregnancy || label.lactation, 700),
          warnings: cleanSnippet(label.warnings_and_cautions || label.warnings_and_precautions || label.warnings, 700),
        },
      };
    } catch {
      // Try next fallback query
    }
  }
  return null;
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const rawDir = process.env.PHARMASOINS_ENRICH_RAW_DIR || DEFAULT_RAW_ROOT;
  const outSummary = path.join(rawDir, 'a4-drug-summary.json');
  const filterIds = new Set(process.argv.slice(2).filter((a) => !a.startsWith('-')));
  const existingSummary = fs.existsSync(outSummary)
    ? JSON.parse(fs.readFileSync(outSummary, 'utf8'))
    : { results: {} };

  const results = { ...(existingSummary.results || {}) };
  let processed = 0;

  for (const target of A4_DRUG_TARGETS) {
    if (filterIds.size > 0 && !filterIds.has(target.id)) continue;
    const dpd = await resolveDpdForTarget(target, rawDir);
    const openfda = await resolveOpenFdaForTarget(target, rawDir);
    results[target.id] = {
      id: target.id,
      dpdSampleDins: dpd.dpdSampleDins,
      dpdPrimary: dpd.primaryProduct,
      openfda,
    };
    processed += 1;
    console.log(
      `[${processed}] ${target.id}: dins=${dpd.dpdSampleDins.length}`
      + ` (${dpd.primaryProduct?.drugCode || 'none'})`
      + ` | openfda=${openfda ? `OK(boxed=${openfda.hasBoxedWarning},quote=${Boolean(openfda.sourceQuoteCandidate)})` : (target.usMarketed === false ? 'CA-only' : 'MISS')}`
    );
  }

  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(outSummary, `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    targetCount: Object.keys(results).length,
    results,
  }, null, 2)}\n`, 'utf8');
  console.log(`Saved summary to ${outSummary}`);
}
