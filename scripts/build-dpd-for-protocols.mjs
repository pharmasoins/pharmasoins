// Build Health Canada DPD ProductMetadata records (OGL-Canada v2.0) matched to Pharmasoins protocol medicationInn entries.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DPD_LICENCE_MANIFEST,
  buildDpdProductUrl,
  fetchDpdProduct,
  validateDpdLicenceManifest,
} from './health-canada-dpd.mjs';
import { USER_AGENT } from './official-http.mjs';
import { robotsPermits } from './robots.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DPD_API_BASE = 'https://health-products.canada.ca/api/drug';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeToken(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\u0153/g, 'oe')
    .replace(/\u00e6/g, 'ae')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const SALT_AND_FORM_STOPWORDS = new Set([
  'acid', 'acide', 'sodium', 'sodique', 'calcium', 'potassium', 'magnesium',
  'hydrochloride', 'chlorhydrate', 'acetate', 'phosphate', 'sulfate', 'fumarate',
  'alafenamide', 'disoproxil', 'maleate', 'tartrate', 'succinate', 'citrate',
  'monohydrate', 'propionate', 'valerate', 'furoate', 'acetonide', 'etexilate',
  'tromethamine', 'axetil', 'salts', 'sels', 'oral', 'orale', 'intranasal',
  'intravaginal', 'topical', 'topique', 'patch', 'timbre', 'ring', 'anneau',
  'spray', 'cream', 'creme', 'extended', 'release', 'double', 'dose', 'high',
  'low', 'short', 'term', 'tier', 'adult', 'pediatric', 'single', 'standard',
  'plus', 'only', 'prefer', 'preferred', 'strictly', 'pregnant', 'non',
  'multivitamin', 'prenatal', 'inhaler', 'fast', 'acting', 'gum', 'lozenge',
  'macrocrystals', 'microsphere', 'replacement', 'therapy',
  'inhibitor', 'pump', 'proton', 'corticosteroid', 'inhaled', 'ics', 'xr', 'sr',
  'mr', 'er', 'mlr', 'oros', 'dmpa', 'iud', 'bic', 'ftc', 'taf', 'tdf', 'rzv',
  'bisulfate', 'pamoate', 'bromide', 'bromure', 'micronized', 'micronisee',
  'conjugated', 'conjugues', 'transdermal', 'transdermique', 'otic', 'otique',
  'ophthalmic', 'ophtalmique', 'vaginal', 'vaginale', 'human', 'humaine',
  'mixed', 'mixtes', 'sous', 'subsalicylate', 'mononitrate', 'dinitrate',
  'ferrous', 'ferreux', 'peroxide', 'peroxyde', 'mesylate', 'besylate',
  'gluconate', 'nitrate', 'lactate', 'chloride', 'chlorure', 'note', 'canada',
]);

const INN_SYNONYM_GROUPS = [
  ['acetaminophen', 'acetaminophene'],
  ['ibuprofen', 'ibuprofene'],
  ['naproxen', 'naproxene'],
  ['diclofenac'],
  ['mefenamic', 'mefenamique'],
  ['celecoxib'],
  ['amoxicillin', 'amoxicilline'],
  ['clavulanic', 'clavulanate', 'clavulanique'],
  ['ampicillin', 'ampicilline'],
  ['penicillin v', 'phenoxymethylpenicillin', 'phenoxymethylpenicilline', 'penicilline v'],
  ['cefadroxil'],
  ['cephalexin', 'cefalexin', 'cephalexine', 'cefalexine'],
  ['cefuroxime'],
  ['cefixime'],
  ['ceftriaxone'],
  ['clindamycin', 'clindamycine'],
  ['azithromycin', 'azithromycine'],
  ['clarithromycin', 'clarithromycine'],
  ['doxycycline'],
  ['mupirocin', 'mupirocine'],
  ['fusidic', 'fusidique'],
  ['ozenoxacin', 'ozenoxacine'],
  ['acyclovir'],
  ['valacyclovir'],
  ['famciclovir'],
  ['docosanol'],
  ['metronidazole'],
  ['fluconazole'],
  ['terbinafine'],
  ['itraconazole'],
  ['ciclopirox'],
  ['efinaconazole'],
  ['ketoconazole'],
  ['terconazole'],
  ['nitrofurantoin', 'nitrofurantoine'],
  ['fosfomycin', 'fosfomycine'],
  ['trimethoprim', 'trimethoprime'],
  ['sulfamethoxazole'],
  ['ciprofloxacin', 'ciprofloxacine'],
  ['levofloxacin', 'levofloxacine'],
  ['moxifloxacin', 'moxifloxacine'],
  ['oseltamivir'],
  ['zanamivir'],
  ['salbutamol'],
  ['budesonide'],
  ['fluticasone'],
  ['ciclesonide'],
  ['mometasone'],
  ['formoterol'],
  ['salmeterol'],
  ['vilanterol'],
  ['tiotropium'],
  ['umeclidinium'],
  ['glycopyrronium'],
  ['olodaterol'],
  ['montelukast'],
  ['epinephrine'],
  ['dexamethasone'],
  ['prednisone'],
  ['hydrocortisone'],
  ['betamethasone'],
  ['triamcinolone'],
  ['desonide'],
  ['tacrolimus'],
  ['pimecrolimus'],
  ['pantoprazole'],
  ['omeprazole'],
  ['esomeprazole'],
  ['rabeprazole'],
  ['lansoprazole'],
  ['famotidine'],
  ['misoprostol'],
  ['metformin', 'metformine'],
  ['empagliflozin', 'empagliflozine'],
  ['dapagliflozin', 'dapagliflozine'],
  ['canagliflozin', 'canagliflozine'],
  ['semaglutide'],
  ['dulaglutide'],
  ['liraglutide'],
  ['gliclazide'],
  ['sitagliptin', 'sitagliptine'],
  ['linagliptin', 'linagliptine'],
  ['glargine', 'degludec', 'insuline'],
  ['finerenone'],
  ['atorvastatin', 'atorvastatine'],
  ['rosuvastatin', 'rosuvastatine'],
  ['ezetimibe'],
  ['fenofibrate'],
  ['icosapent'],
  ['evolocumab'],
  ['alirocumab'],
  ['ramipril'],
  ['perindopril'],
  ['losartan'],
  ['candesartan'],
  ['irbesartan'],
  ['valsartan'],
  ['telmisartan'],
  ['amlodipine'],
  ['nifedipine'],
  ['labetalol'],
  ['methyldopa'],
  ['hydrochlorothiazide'],
  ['indapamide'],
  ['chlorthalidone'],
  ['bisoprolol'],
  ['metoprolol'],
  ['propranolol'],
  ['spironolactone'],
  ['levothyroxine'],
  ['apixaban'],
  ['rivaroxaban'],
  ['edoxaban'],
  ['dabigatran'],
  ['warfarin', 'warfarine'],
  ['sumatriptan'],
  ['rizatriptan'],
  ['eletriptan'],
  ['zolmitriptan'],
  ['amitriptyline'],
  ['topiramate'],
  ['erenumab'],
  ['fremanezumab'],
  ['galcanezumab'],
  ['atogepant'],
  ['rimegepant'],
  ['ubrogepant'],
  ['lisdexamfetamine'],
  ['methylphenidate'],
  ['amphetamine', 'dextroamphetamine'],
  ['atomoxetine'],
  ['guanfacine'],
  ['levonorgestrel'],
  ['ulipristal'],
  ['ethinyl', 'ethinylestradiol'],
  ['norethindrone'],
  ['norelgestromin'],
  ['etonogestrel'],
  ['desogestrel'],
  ['norgestimate'],
  ['drospirenone'],
  ['medroxyprogesterone'],
  ['permethrin', 'permethrine'],
  ['pyrethrins', 'pyrethrin', 'pyrethrine'],
  ['piperonyl'],
  ['dimethicone'],
  ['nystatin', 'nystatine'],
  ['clotrimazole'],
  ['miconazole'],
  ['adapalene'],
  ['tretinoine', 'tretinoin'],
  ['isotretinoin'],
  ['benzoyl', 'benzoyle'],
  ['azelaic', 'azelaique'],
  ['salicylic', 'salicylique'],
  ['cetirizine'],
  ['loratadine'],
  ['desloratadine'],
  ['bilastine'],
  ['fexofenadine'],
  ['rupatadine'],
  ['olopatadine'],
  ['azelastine'],
  ['ketotifen', 'ketotifene'],
  ['varenicline'],
  ['bupropion'],
  ['nicotine'],
  ['cytisine'],
  ['doxylamine'],
  ['pyridoxine'],
  ['ondansetron'],
  ['metoclopramide'],
  ['domperidone'],
  ['dimenhydrinate'],
  ['diphenhydramine'],
  ['loperamide'],
  ['bismuth'],
  ['polyethylene', 'macrogol'],
  ['acetazolamide'],
  ['atovaquone'],
  ['proguanil'],
  ['chloroquine'],
  ['mefloquine'],
  ['primaquine'],
  ['sildenafil'],
  ['tadalafil'],
  ['vardenafil'],
  ['emtricitabine'],
  ['tenofovir'],
  ['bictegravir'],
  ['dolutegravir'],
  ['raltegravir'],
  ['cabotegravir'],
  ['lidocaine'],
  ['benzydamine'],
  ['pramoxine'],
  ['hydroxyzine'],
  ['folic', 'folique'],
  ['polymyxin', 'polymyxine'],
  ['gramicidin', 'gramicidine'],
  ['bacitracin', 'bacitracine'],
  ['erythromycin', 'erythromycine'],
  ['tobramycin', 'tobramycine'],
  ['oxymetazoline'],
  ['xylometazoline'],
  ['phenylephrine'],
  ['phenazopyridine'],
  ['methocarbamol'],
  ['cyclobenzaprine'],
  ['glucagon'],
  ['dextrose'],
  ['asa', 'aas', 'aspirin', 'acetylsalicylic', 'acetylsalicylique'],
  ['lithium', 'carbonate de lithium'],
  ['digoxin', 'digoxine'],
  ['vancomycin', 'vancomycine'],
  ['phenytoin', 'phenytoine'],
  ['carbamazepine'],
  ['valproic', 'valproique', 'valproate', 'divalproex'],
  ['theophylline'],
  ['allopurinol'],
  ['febuxostat'],
  ['colchicine'],
  ['denosumab'],
  ['alendronate'],
  ['risedronate'],
  ['zoledronic', 'zoledronique'],
  ['sacubitril'],
  ['furosemide'],
  ['carvedilol'],
  ['amiodarone'],
  ['clozapine'],
  ['methotrexate'],
  ['methimazole'],
  ['propylthiouracil', 'propylthiouracile'],
  ['tirzepatide'],
  ['sertraline'],
  ['escitalopram'],
  ['venlafaxine'],
  ['desvenlafaxine'],
  ['pregabalin', 'pregabaline'],
  ['gabapentin', 'gabapentine'],
  ['lamotrigine'],
  ['sevelamer'],
  ['enoxaparin', 'enoxaparine'],
  ['dalteparin', 'dalteparine'],
  ['tinzaparin', 'tinzaparine'],
  ['duloxetine'],
  ['piperacillin', 'piperacilline'],
  ['shingrix', 'zoster'],
  ['estradiol', 'oestradiol'],
  ['estrone', 'oestrone'],
  ['estrogens', 'oestrogenes'],
  ['progesterone'],
  ['bazedoxifene'],
  ['prasterone'],
  ['ospemifene'],
  ['tibolone'],
  ['fezolinetant'],
  ['alfuzosin', 'alfuzosine'],
  ['silodosin', 'silodosine'],
  ['tamsulosin', 'tamsulosine'],
  ['prazosin', 'prazosine'],
  ['solifenacin', 'solifenacine'],
  ['oxybutynin', 'oxybutynine'],
  ['baclofen', 'baclofene'],
  ['doxepin', 'doxepine'],
  ['pizotifen', 'pizotifene', 'pizotyline'],
  ['nitroglycerin', 'nitroglycerine'],
  ['isotretinoin', 'isotretinoine'],
  ['ivermectin', 'ivermectine'],
  ['ofloxacin', 'ofloxacine'],
  ['cyanocobalamin', 'cyanocobalamine'],
  ['rifaximin', 'rifaximine'],
  ['melatonin', 'melatonine'],
  ['aspart', 'asparte'],
  ['insulin', 'insuline'],
  ['penicillin', 'penicilline'],
];

const INN_SYNONYMS = new Map();
for (const group of INN_SYNONYM_GROUPS) {
  for (const term of group) {
    const existing = INN_SYNONYMS.get(term) ?? [];
    INN_SYNONYMS.set(term, [...new Set([...existing, ...group])]);
  }
}

const NON_DRUG_ADVISORY_RE = /(?:^avoid\b|^eviter\b|^none$|^aucun|^non[- ]pharm|oral rehydration|rehydratation|clinical surveillance|confirmatory bacterial|copper intrauterine|hair conditioner|rapid gas|preservative free|ceramide|calcium carbonate|sodium chloride|ginger|psyllium|zinc oxide|deprescribing)/i;

/**
 * Extract unique medicationInn strings across authored clinical protocols, guidelines,
 * drug references, and lab intervals.
 */
export function collectProtocolInns(
  root = ROOT,
  { includeDrugRefs = true, includeGuidelines = true, includeLabIntervals = true } = {},
) {
  const inns = new Set();
  const readJsonDir = (relDir) => {
    const dir = path.join(root, 'protocols', relDir);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
      .sort()
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  };

  for (const proto of readJsonDir('conditions')) {
    for (const opt of proto.therapeuticOptions ?? []) {
      if (typeof opt?.medicationInn === 'string' && opt.medicationInn.trim()) {
        inns.add(opt.medicationInn.trim());
      }
    }
  }
  if (includeGuidelines) {
    for (const guide of readJsonDir('guidelines')) {
      for (const opt of guide.pharmacotherapyOptions ?? []) {
        if (typeof opt?.medicationInn === 'string' && opt.medicationInn.trim()) {
          inns.add(opt.medicationInn.trim());
        }
      }
    }
  }
  if (includeDrugRefs) {
    for (const dr of readJsonDir('drug-references')) {
      for (const entry of dr.entries ?? []) {
        if (typeof entry?.inn === 'string' && entry.inn.trim()) {
          inns.add(entry.inn.trim());
        } else if (entry?.inn && typeof entry.inn === 'object') {
          for (const lang of ['fr', 'en']) {
            if (typeof entry.inn[lang] === 'string' && entry.inn[lang].trim()) {
              inns.add(entry.inn[lang].trim());
            }
          }
        }
      }
    }
  }
  if (includeLabIntervals) {
    for (const li of readJsonDir('lab-intervals')) {
      for (const entry of li.intervals ?? []) {
        for (const med of entry?.relatedMedications ?? []) {
          if (typeof med === 'string' && med.trim()) {
            inns.add(med.trim());
          }
        }
      }
    }
  }
  return [...inns].sort((a, b) => a.localeCompare(b));
}

export const collectAllClinicalInns = collectProtocolInns;

/**
 * Extract structured drug-reference seeds (`id`, `inns`, `dpdSampleDins`) across
 * all `protocols/drug-references/*.json` packs for direct DIN-based DPD enrichment.
 */
export function collectDrugReferenceSeeds(root = ROOT) {
  const dir = path.join(root, 'protocols', 'drug-references');
  if (!fs.existsSync(dir)) return [];
  const seeds = [];
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
    .sort();
  for (const file of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const entry of doc.entries ?? []) {
      const inns = [];
      if (typeof entry?.inn === 'string' && entry.inn.trim()) {
        inns.push(entry.inn.trim());
      } else if (entry?.inn && typeof entry.inn === 'object') {
        for (const lang of ['en', 'fr']) {
          if (typeof entry.inn[lang] === 'string' && entry.inn[lang].trim()) {
            inns.push(entry.inn[lang].trim());
          }
        }
      }
      const dins = [...new Set(
        (entry?.dpdSampleDins ?? [])
          .map((d) => String(d ?? '').replace(/\D/g, ''))
          .filter((d) => d.length === 8),
      )];
      seeds.push({
        id: String(entry?.id ?? ''),
        sourceFile: file,
        inns: [...new Set(inns)],
        dpdSampleDins: dins,
      });
    }
  }
  return seeds;
}

function innSearchCandidates(inn) {
  const norm = normalizeToken(inn);
  if (!norm || NON_DRUG_ADVISORY_RE.test(norm)) return [];

  const out = [];
  const pushUnique = (token) => {
    if (token && token.length >= 4 && !SALT_AND_FORM_STOPWORDS.has(token) && !out.includes(token)) {
      out.push(token);
    }
  };

  if (INN_SYNONYMS.has(norm)) {
    for (const s of INN_SYNONYMS.get(norm)) pushUnique(s);
  }

  const parts = String(inn)
    .split(/[/+,;\-]|->|\bou\b|\bet\b|\bor\b|\band\b/i)
    .map((s) => normalizeToken(s))
    .filter((s) => s.length >= 4);

  for (const part of parts) {
    if (INN_SYNONYMS.has(part)) {
      for (const s of INN_SYNONYMS.get(part)) pushUnique(s);
    }
    const words = part.split(/\s+/).filter((w) => w.length >= 4 && !SALT_AND_FORM_STOPWORDS.has(w));
    for (const w of words) {
      if (INN_SYNONYMS.has(w)) {
        for (const s of INN_SYNONYMS.get(w)) pushUnique(s);
      }
      pushUnique(w);
    }
    if (!part.includes(' ')) pushUnique(part);
  }

  return out.length ? out : [norm];
}

function matchInnsForText(text, protocolInns) {
  const normText = ` ${normalizeToken(text)} `;
  if (!normText.trim()) return [];
  const matches = [];
  for (const inn of protocolInns) {
    const candidates = innSearchCandidates(inn);
    if (candidates.some((cand) => cand.length >= 4 && normText.includes(` ${cand} `))) {
      matches.push(inn);
    }
  }
  return matches;
}

async function fetchDpdJson(url, { fetchImpl = fetch, timeoutMs = 12000 } = {}) {
  const res = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
  });
  if (res.status === 429 || res.status === 403) {
    await res.body?.cancel?.().catch(() => {});
    const err = new Error(`DPD HTTP ${res.status} for ${url}`);
    err.status = res.status;
    err.rateLimited = true;
    throw err;
  }
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    const err = new Error(`DPD HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function formatIngredients(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  return rows
    .map((r) => {
      const name = String(r?.ingredient_name ?? '').trim();
      const strength = String(r?.strength ?? '').trim();
      const unit = String(r?.strength_unit ?? '').trim();
      return [name, [strength, unit].filter(Boolean).join(' ')].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join('; ');
}

function formatSingleField(rows, field) {
  if (!rows) return '';
  const list = Array.isArray(rows) ? rows : [rows];
  return [...new Set(list.map((r) => String(r?.[field] ?? '').trim()).filter(Boolean))].join(', ');
}

async function enrichDrugCode(drugCode, seedMeta, protocolInns, { fetchImpl = fetch } = {}) {
  const rec = await fetchDpdProduct({
    drugCode,
    manifest: DPD_LICENCE_MANIFEST,
    fetchImpl,
    robotsImpl: async () => true,
  });
  if (rec.scopeStatus !== 'human') return null;

  const [ingRows, formRows, routeRows, statusRow] = await Promise.all([
    fetchDpdJson(`${DPD_API_BASE}/activeingredient/?id=${drugCode}&lang=fr&type=json`, { fetchImpl }).catch(() => []),
    fetchDpdJson(`${DPD_API_BASE}/form/?id=${drugCode}&lang=fr&type=json`, { fetchImpl }).catch(() => []),
    fetchDpdJson(`${DPD_API_BASE}/route/?id=${drugCode}&lang=fr&type=json`, { fetchImpl }).catch(() => []),
    fetchDpdJson(`${DPD_API_BASE}/status/?id=${drugCode}&lang=fr&type=json`, { fetchImpl }).catch(() => null),
  ]);

  const activeIngredients = formatIngredients(ingRows);
  const dosageForm = formatSingleField(formRows, 'pharmaceutical_form_name');
  const route = formatSingleField(routeRows, 'route_of_administration_name');
  const productStatus = typeof statusRow?.status === 'string' ? statusRow.status.trim() : '';

  const matchCorpus = `${rec.brandName} ${activeIngredients} ${seedMeta?.brandName ?? ''}`;
  const matchedInns = matchInnsForText(matchCorpus, protocolInns);

  return {
    drugCode: rec.drugCode,
    din: rec.din,
    brandName: rec.brandName,
    ...(activeIngredients ? { activeIngredients } : {}),
    ...(dosageForm ? { dosageForm } : {}),
    ...(route ? { route } : {}),
    companyName: rec.companyName,
    ...(productStatus ? { productStatus } : {}),
    sourceUrl: buildDpdProductUrl(rec.drugCode),
    matchedInns,
  };
}

async function lookupDrugCodeByDin(din, { fetchImpl = fetch } = {}) {
  const cleanDin = String(din ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(cleanDin)) return null;
  const rows = await fetchDpdJson(
    `${DPD_API_BASE}/drugproduct/?din=${cleanDin}&lang=fr&type=json`,
    { fetchImpl },
  );
  const list = Array.isArray(rows) ? rows : (rows ? [rows] : []);
  for (const row of list) {
    const code = Number(row?.drug_code);
    if (Number.isSafeInteger(code) && code >= 1) {
      return { drugCode: code, brandName: String(row?.brand_name ?? '').trim() };
    }
  }
  return null;
}

/**
 * Query Santé Canada DPD REST endpoints respectfully to build OGL-Canada 2.0 records linked to protocol INNs.
 */
export async function buildDpdRecordsForProtocols({
  root = ROOT,
  outFile = path.join(ROOT, 'data', 'dkg-compiled', 'dpd-records.json'),
  delayMs = 60,
  maxSeed = 60,
  maxDrugRefDins = 400,
  maxExtraInns = 150,
  includeDrugRefs = true,
  fetchImpl = fetch,
  robotsImpl = robotsPermits,
} = {}) {
  validateDpdLicenceManifest(DPD_LICENCE_MANIFEST);
  const seed = JSON.parse(fs.readFileSync(path.join(root, 'health-canada-dpd-seed.json'), 'utf8'));
  const protocolInns = collectProtocolInns(root, { includeDrugRefs });
  const drugRefSeeds = includeDrugRefs ? collectDrugReferenceSeeds(root) : [];

  const probeUrls = [
    `${DPD_API_BASE}/drugproduct/?id=26905&lang=fr&type=json`,
    `${DPD_API_BASE}/drugproduct/?din=02041685&lang=fr&type=json`,
    `${DPD_API_BASE}/activeingredient/?id=26905&lang=fr&type=json`,
    `${DPD_API_BASE}/form/?id=26905&lang=fr&type=json`,
    `${DPD_API_BASE}/route/?id=26905&lang=fr&type=json`,
    `${DPD_API_BASE}/status/?id=26905&lang=fr&type=json`,
  ];
  for (const url of probeUrls) {
    const ok = await robotsImpl(url, { fetchImpl });
    if (!ok) {
      throw new Error(`Robots policy refused DPD endpoint: ${url}`);
    }
  }

  const byDrugCode = new Map();
  const byDin = new Map();
  const stats = {
    protocolInnsTotal: protocolInns.length,
    includeDrugRefs,
    seedTotal: seed.products.length,
    seedFetched: 0,
    seedErrors: [],
    drugRefEntriesTotal: drugRefSeeds.length,
    drugRefEntriesMatched: 0,
    drugRefDinsFetched: 0,
    drugRefErrors: [],
    extraInnLookups: 0,
    extraDrugCodesFetched: 0,
    rateLimitedAborted: false,
  };

  for (const item of seed.products.slice(0, maxSeed)) {
    const drugCode = Number(item?.drugCode);
    if (!Number.isSafeInteger(drugCode) || drugCode < 1) continue;
    if (stats.seedFetched > 0) await sleep(delayMs);
    try {
      const record = await enrichDrugCode(drugCode, item, protocolInns, { fetchImpl });
      if (!record) continue;
      byDrugCode.set(record.drugCode, record);
      byDin.set(record.din, record);
      stats.seedFetched += 1;
    } catch (err) {
      stats.seedErrors.push({ drugCode, din: item?.din, message: err.message });
      if (err?.rateLimited || err?.status === 429 || err?.category === 'dpd-rate-limited') {
        stats.rateLimitedAborted = true;
        break;
      }
    }
  }

  const coveredInns = new Set();
  const registerRecord = (rec, extraInns = []) => {
    for (const extra of extraInns) {
      if (extra && !rec.matchedInns.includes(extra)) rec.matchedInns.push(extra);
    }
    rec.matchedInns.sort((a, b) => a.localeCompare(b));
    byDrugCode.set(rec.drugCode, rec);
    byDin.set(rec.din, rec);
    for (const inn of rec.matchedInns) coveredInns.add(inn);
  };

  for (const rec of byDrugCode.values()) {
    for (const inn of rec.matchedInns ?? []) coveredInns.add(inn);
  }

  // Stage 2: Direct DIN enrichment for every protocols/drug-references/*.json entry.
  if (includeDrugRefs && !stats.rateLimitedAborted && maxDrugRefDins > 0) {
    for (const entry of drugRefSeeds) {
      if (stats.drugRefDinsFetched >= maxDrugRefDins) break;
      const alreadyByDin = entry.dpdSampleDins.find((din) => byDin.has(din));
      if (alreadyByDin) {
        registerRecord(byDin.get(alreadyByDin), entry.inns);
        stats.drugRefEntriesMatched += 1;
        continue;
      }
      if (entry.dpdSampleDins.length === 0) continue;

      let resolvedRec = null;
      for (const din of entry.dpdSampleDins.slice(0, 3)) {
        await sleep(delayMs);
        try {
          const hit = await lookupDrugCodeByDin(din, { fetchImpl });
          if (!hit) continue;
          if (byDrugCode.has(hit.drugCode)) {
            resolvedRec = byDrugCode.get(hit.drugCode);
            break;
          }
          const rec = await enrichDrugCode(hit.drugCode, { brandName: hit.brandName }, protocolInns, { fetchImpl });
          if (!rec) continue;
          resolvedRec = rec;
          stats.drugRefDinsFetched += 1;
          if (/commercialis|marketed/i.test(rec.productStatus ?? '')) break;
        } catch (err) {
          stats.drugRefErrors.push({ id: entry.id, din, message: err.message });
          if (err?.rateLimited || err?.status === 429 || err?.category === 'dpd-rate-limited') {
            stats.rateLimitedAborted = true;
            break;
          }
        }
      }
      if (stats.rateLimitedAborted) break;
      if (resolvedRec) {
        registerRecord(resolvedRec, entry.inns);
        stats.drugRefEntriesMatched += 1;
      }
    }
  }

  // Stage 3: Ingredient-name lookup for remaining uncovered INNs (EN first, then FR fallback).
  if (!stats.rateLimitedAborted && maxExtraInns > 0) {
    const triedTokens = new Set();
    const uncovered = protocolInns.filter((inn) => !coveredInns.has(inn));
    for (const inn of uncovered) {
      if (coveredInns.has(inn)) continue;
      if (stats.extraInnLookups >= maxExtraInns) break;
      const tokensToTry = innSearchCandidates(inn)
        .filter((t) => t && !t.includes(' ') && t.length >= 4 && !triedTokens.has(t))
        .slice(0, 2);
      if (tokensToTry.length === 0) continue;

      let rows = [];
      for (const token of tokensToTry) {
        if (stats.extraInnLookups >= maxExtraInns) break;
        triedTokens.add(token);
        const capitalized = token.charAt(0).toUpperCase() + token.slice(1);
        for (const lang of ['en', 'fr']) {
          if (stats.extraInnLookups >= maxExtraInns) break;
          await sleep(delayMs);
          stats.extraInnLookups += 1;
          try {
            const found = await fetchDpdJson(
              `${DPD_API_BASE}/activeingredient/?lang=${lang}&type=json&ingredientname=${encodeURIComponent(capitalized)}`,
              { fetchImpl },
            );
            if (Array.isArray(found) && found.length > 0) {
              rows = found;
              break;
            }
          } catch (err) {
            if (err?.rateLimited || err?.status === 429 || err?.category === 'dpd-rate-limited') {
              stats.rateLimitedAborted = true;
              break;
            }
          }
        }
        if (stats.rateLimitedAborted || rows.length > 0) break;
      }
      if (stats.rateLimitedAborted) break;
      if (!Array.isArray(rows) || rows.length === 0) continue;

      try {
        const seenCodes = new Set();
        const candidateCodes = [];
        for (let idx = rows.length - 1; idx >= 0 && candidateCodes.length < 5; idx -= 1) {
          const code = Number(rows[idx]?.drug_code);
          if (!Number.isSafeInteger(code) || code < 1 || seenCodes.has(code) || byDrugCode.has(code)) continue;
          seenCodes.add(code);
          candidateCodes.push(code);
        }
        let chosenRec = null;
        for (const candidateCode of candidateCodes) {
          await sleep(delayMs);
          try {
            const rec = await enrichDrugCode(candidateCode, null, protocolInns, { fetchImpl });
            if (!rec) continue;
            if (!chosenRec) chosenRec = rec;
            if (/commercialis|marketed/i.test(rec.productStatus ?? '')) {
              chosenRec = rec;
              break;
            }
          } catch (innerErr) {
            if (innerErr?.rateLimited || innerErr?.status === 429 || innerErr?.category === 'dpd-rate-limited') {
              throw innerErr;
            }
          }
        }
        if (!chosenRec) continue;
        registerRecord(chosenRec, [inn]);
        stats.extraDrugCodesFetched += 1;
      } catch (err) {
        if (err?.rateLimited || err?.status === 429 || err?.category === 'dpd-rate-limited') {
          stats.rateLimitedAborted = true;
          break;
        }
      }
    }
  }

  const records = [...byDrugCode.values()].sort((a, b) => a.drugCode - b.drugCode);
  const unmatchedInns = protocolInns.filter((inn) => !coveredInns.has(inn));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(records, null, 2)}\n`, 'utf8');

  return {
    outFile,
    recordCount: records.length,
    matchedProtocolInnsCount: coveredInns.size,
    unmatchedProtocolInnsCount: unmatchedInns.length,
    unmatchedProtocolInns: unmatchedInns,
    stats,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let outFile = path.join(ROOT, 'data', 'dkg-compiled', 'dpd-records.json');
  let maxSeed = 60;
  let maxDrugRefDins = 400;
  let maxExtraInns = 150;
  let delayMs = 60;
  let includeDrugRefs = true;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] === '--out' || argv[i] === '--output' || argv[i] === '-o') && argv[i + 1]) outFile = path.resolve(argv[++i]);
    else if (argv[i] === '--max-seed' && argv[i + 1]) maxSeed = Number(argv[++i]);
    else if (argv[i] === '--max-drug-ref-dins' && argv[i + 1]) maxDrugRefDins = Number(argv[++i]);
    else if (argv[i] === '--max-extra' && argv[i + 1]) maxExtraInns = Number(argv[++i]);
    else if (argv[i] === '--delay-ms' && argv[i + 1]) delayMs = Number(argv[++i]);
    else if (argv[i] === '--include-drug-refs') includeDrugRefs = true;
    else if (argv[i] === '--no-drug-refs') includeDrugRefs = false;
  }
  const summary = await buildDpdRecordsForProtocols({
    outFile,
    maxSeed,
    maxDrugRefDins,
    maxExtraInns,
    delayMs,
    includeDrugRefs,
  });
  console.log(JSON.stringify(summary, null, 2));
}
