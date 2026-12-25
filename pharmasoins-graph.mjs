import { isIP } from "node:net";
import { dkgRequest, pharmasoinsGraphId } from "./scripts/dkg.mjs";
import { decodeBinding } from "./evidence.mjs";
import { INTAKE_PHI } from "./scripts/curate.mjs";

export const PHARMASOINS_ONTOLOGY = "https://pharmasoins.ca/ontology#";
export const PHARMASOINS_CURATION_LABEL = "automatically curated; not human verified";
export const PHARMASOINS_CURATION_WARNING = "Source-backed SWM protocols and catalog entries may be automatically curated; not human verified. Review statuses remain distinct and retrieval does not certify clinical correctness. A pharmacist must verify clinical applicability and official sources (OPQ, INESSS, RAMQ, Santé Canada) at use time.";
const INDEX_CACHE_TTL_MS = 60_000;
const protocolIndexCache = new Map();
const catalogEntriesCache = new Map();
const decisionTreeIndexCache = new Map();
const guidelineIndexCache = new Map();
const billingIndexCache = new Map();
const activitiesIndexCache = new Map();
const evidenceIndexCache = new Map();
const drugRefIndexCache = new Map();
const travelDestIndexCache = new Map();
const piqVaccineIndexCache = new Map();
const labIntervalIndexCache = new Map();
const safetyAlertIndexCache = new Map();
const practiceNotesIndexCache = new Map();

export const PRACTICE_NOTES_SUBGRAPH_NAME = "practice-notes";
export const PRACTICE_NOTES_WARNING = "Human-curated anecdotal peer field notes from the isolated `practice-notes` sub-graph (`unverified-anecdote`). These notes provide supplementary practical context only and NEVER constitute official RAMQ billing adjudication or OPQ/INESSS clinical authority. A licensed Quebec pharmacist must verify applicability against current official sources.";

export function clearPharmasoinsGraphCache() {
  protocolIndexCache.clear();
  catalogEntriesCache.clear();
  decisionTreeIndexCache.clear();
  guidelineIndexCache.clear();
  billingIndexCache.clear();
  activitiesIndexCache.clear();
  evidenceIndexCache.clear();
  drugRefIndexCache.clear();
  travelDestIndexCache.clear();
  piqVaccineIndexCache.clear();
  labIntervalIndexCache.clear();
  safetyAlertIndexCache.clear();
  practiceNotesIndexCache.clear();
}

export function isSafePublicHttpsUrl(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f<>\\]/u.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:"
      && !parsed.username
      && !parsed.password
      && (!parsed.port || parsed.port === "443")
      && host.includes(".")
      && !isIP(host.replace(/^\[|\]$/g, ""))
      && !/(?:^|\.)(?:localhost|local|internal|lan|home)\.?$/i.test(host);
  } catch {
    return false;
  }
}

function sanitizeSwmText(value, maxLen = 500) {
  if (typeof value !== "string") return undefined;
  const clean = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!clean) return undefined;
  if (INTAKE_PHI.test(clean)) return undefined;
  return clean.slice(0, maxLen);
}
const PROTOCOL_BASE_PREFIX = "https://pharmasoins.ca/ka/protocol/";
const DECISION_TREE_BASE_PREFIX = "https://pharmasoins.ca/ka/decision-tree/";
const GUIDELINE_BASE_PREFIX = "https://pharmasoins.ca/ka/guideline/";
const BILLING_BASE_PREFIX = "https://pharmasoins.ca/ka/billing/";
const ACTIVITIES_BASE_PREFIX = "https://pharmasoins.ca/ka/activities/";
const EVIDENCE_BASE_PREFIX = "https://pharmasoins.ca/ka/evidence/";
const DRUG_REF_BASE_PREFIX = "https://pharmasoins.ca/ka/drug-ref/";
const TRAVEL_DEST_BASE_PREFIX = "https://pharmasoins.ca/ka/travel-dest/";
const PIQ_VACCINE_BASE_PREFIX = "https://pharmasoins.ca/ka/piq-vaccines/";
const LAB_INTERVAL_BASE_PREFIX = "https://pharmasoins.ca/ka/lab-intervals/";
const SAFETY_ALERT_BASE_PREFIX = "https://pharmasoins.ca/ka/safety-alerts/";
const PRACTICE_NOTES_BASE_PREFIX = "https://pharmasoins.ca/ka/practice-notes/";
const ALERT_CATEGORIES = new Set([
  "drug",
  "biologic-vaccine",
  "natural-health-product",
  "medical-device",
  "health-product",
]);
const RECALL_CLASSES = new Map([
  ["type i", "Type I"],
  ["type ii", "Type II"],
  ["type iii", "Type III"],
  ["advisory", "Advisory"],
  ["unknown", "Unknown"],
]);
const LAB_PANELS = new Set([
  "fsc",
  "lipidique",
  "ferrique",
  "renal",
  "diabete",
  "hepatique",
  "thyroide",
  "autres",
  "tdm",
  "coagulation-cardio",
]);
const LAB_CATEGORIES = new Set([
  "reference-interval",
  "therapeutic-target",
  "tdm-range",
]);
const BILLING_SCHEDULE_ID = "quebec-pharmacy-fee-schedule";
const GUIDELINE_SECTIONS = new Set([
  "all",
  "diagnostic",
  "targets",
  "pharmacotherapy",
  "interactions",
  "titration",
  "monitoring",
  "special-populations",
  "counseling",
]);
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const DCTERMS_TITLE = "http://purl.org/dc/terms/title";
const DCTERMS_DESC = "http://purl.org/dc/terms/description";
const DCTERMS_ID = "http://purl.org/dc/terms/identifier";
const DCTERMS_DATE = "http://purl.org/dc/terms/date";
const PROV_PRIMARY = "http://www.w3.org/ns/prov#hadPrimarySource";

const SAFE_PROTOCOL_ID = /^[a-z0-9][a-z0-9._-]{0,120}$/iu;

const CLINICAL_SYNONYMS = [
  ["pharyngite", "streptocoque", "strep", "mal de gorge", "gorge", "sore throat", "amygdalite", "tonsillitis", "centor", "penicilline", "amoxicilline"],
  ["sinusite", "rhinosinusite", "sinus", "congestion faciale", "douleur faciale", "sinus pressure", "amoxicilline-clavulanate", "ecoulement purulent"],
  ["conjonctivite", "oeil rouge", "yeux", "ecoulement oculaire", "paupieres collees", "pink eye", "conjunctivitis", "polymyxine", "trimethoprime", "erythromycine", "tobramycine"],
  ["impetigo", "croutes", "lesion cutanee", "mupirocine", "acide fusidique", "fusidic acid"],
  ["morsure", "morsures", "mordu", "bite", "bites", "chien", "chat", "morsure animale", "amoxicilline-clavulanate"],
  ["onychomycose", "ongle", "mycose ongle", "champignon", "nail fungus", "ciclopirox", "efinaconazole", "terbinafine"],
  ["vaginose", "vaginose bacterienne", "pertes vaginales", "gardnerella", "metronidazole", "clindamycine", "bacterial vaginosis"],
  ["dysfonction erectile", "erectile", "impotence", "sildenafil", "tadalafil", "vardenafil", "pde5", "nitrate"],
  {
    triggers: ["prep", "ppe", "vih", "hiv", "exposition vih", "prophylaxie vih", "prophylaxie post exposition", "emtricitabine", "tenofovir", "truvada"],
    expand: ["prophylaxie", "prep", "ppe", "vih", "hiv", "exposition vih", "emtricitabine", "tenofovir", "truvada"],
  },
  {
    triggers: ["douleur", "douleur legere", "pain", "cephalee", "mal de tete", "fievre", "entorse", "acetaminophene", "ibuprofene", "naproxene", "ains", "nsaid"],
    expand: ["douleur", "douleur legere", "pain", "cephalee", "mal de tete", "fievre", "entorse", "acetaminophene", "ibuprofene", "naproxene", "ains", "nsaid"],
    excludeWhen: ["fievre jaune", "yellow fever", "fievre typhoide", "typhoid fever"],
  },
  ["hypertension", "hta", "tension arterielle", "pression arterielle", "blood pressure", "amlodipine", "perindopril", "ramipril", "valsartan", "losartan", "hydrochlorothiazide"],
  ["diabete", "diabetes", "diabete type 2", "glycemie", "hba1c", "metformine", "metformin", "semaglutide", "empagliflozine", "sitagliptine", "insuline"],
  ["dyslipidemie", "cholesterol", "ldl", "statine", "atorvastatine", "rosuvastatine", "ezetimibe"],
  ["asthme", "asthma", "inhalateur", "salbutamol", "albuterol", "budesonide", "fluticasone", "bronchospasme", "crise respiratoire"],
  ["mpoc", "copd", "bronchite chronique", "emphyseme", "tiotropium", "umeclidinium", "exacerbation"],
  ["hypothyroidie", "hypothyroidism", "tsh", "thyroide", "levothyroxine", "synthroid"],
  ["migraine", "cephalee migraineuse", "triptan", "sumatriptan", "propranolol", "amitriptyline", "topiramate"],
  ["anticoagulotherapie", "anticoagulant", "warfarine", "warfarin", "rin", "inr", "apixaban", "rivaroxaban", "dabigatran", "edoxaban", "aod", "doac"],
  ["tdah", "adhd", "deficit attention", "methylphenidate", "lisdexamfetamine", "amphetamine", "atomoxetine"],
  {
    triggers: ["chlamydia", "gonorrhee", "itss", "ist", "sti", "tap", "cefixime", "uretrite", "cervicite"],
    expand: ["chlamydia", "gonorrhee", "itss", "ist", "sti", "tap", "azithromycine", "doxycycline", "cefixime"],
  },
  ["influenza", "grippe", "flu", "oseltamivir", "tamiflu", "antiviral"],
  ["zona", "shingles", "herpes zoster", "eruption vesiculaire", "valacyclovir", "famciclovir"],
  {
    triggers: ["lyme", "tique", "piqure de tique", "morsure de tique", "tick bite", "erytheme migrant"],
    expand: ["lyme", "tique", "piqure de tique", "morsure de tique", "tick bite", "doxycycline"],
  },
  ["acne", "acne mineure", "comedons", "peroxyde de benzoyle", "benzoyl peroxide", "adapalene"],
  ["aphtes", "aphtes buccaux", "ulcere buccal", "stomatite aphteuse", "canker sore"],
  ["candidose", "candidose orale", "candidose cutanee", "muguet", "oral thrush", "nystatine", "clotrimazole", "fluconazole", "miconazole"],
  ["contraception", "cou", "contraception orale urgence", "contraception hormonale", "emergency contraception", "levonorgestrel", "ulipristal", "plan b", "ella"],
  ["dermatite", "dermatite atopique", "dermatite de contact", "eczema", "hydrocortisone", "betamethasone"],
  ["dyspepsie", "reflux", "rgo", "gerd", "heartburn", "brulure estomac", "ipp", "pantoprazole", "omeprazole", "famotidine"],
  ["erytheme fessier", "dermite siege", "diaper rash", "oxyde de zinc", "couche"],
  ["hemorroides", "hemorrhoids", "saignement rectal", "prurit anal", "suppositoire"],
  ["herpes labial", "feu sauvage", "bouton de fievre", "cold sore", "valacyclovir", "acyclovir"],
  ["nausees", "vomissements", "antiemetique", "nausea", "vomiting", "ondansetron", "metoclopramide"],
  ["nausees grossesse", "vomissements grossesse", "nvp", "pregnancy nausea", "hyperemese", "doxylamine", "pyridoxine", "diclectin"],
  ["pediculose", "poux", "head lice", "lentes", "permethrine", "dimethicone"],
  ["vaginite", "vaginite a levure", "candidose vulvovaginale", "yeast infection", "demangeaison vaginale", "clotrimazole", "fluconazole"],
  ["infection urinaire", "cystite", "uti", "dysurie", "nitrofurantoine", "nitrofurantoin", "trimethoprime", "fosfomycine"],
  ["rhinite allergique", "allergie saisonniere", "allergic rhinitis", "eternuements", "cetirizine", "fluticasone", "mometasone"],
  ["cessation tabagique", "tabagisme", "smoking cessation", "nicotine", "timbre", "varenicline", "bupropion"],
  {
    triggers: ["paludisme", "malaria", "antipaludeen", "antimalarial", "atovaquone", "proguanil", "malarone", "mefloquine", "chloroquine", "primaquine"],
    expand: ["paludisme", "malaria", "antipaludeen", "antimalarial", "atovaquone", "proguanil", "malarone", "mefloquine", "chloroquine", "primaquine", "doxycycline"],
  },
  {
    triggers: ["diarrhee voyageur", "diarrhee du voyageur", "travelers diarrhea", "turista", "loperamide", "bismuth", "subsalicylate", "rifaximine", "rifaximin", "dukoral"],
    expand: ["diarrhee voyageur", "travelers diarrhea", "turista", "loperamide", "bismuth", "subsalicylate", "rifaximine", "rifaximin", "azithromycine", "ciprofloxacine", "rehydratation", "dukoral"],
  },
  ["mal aigu des montagnes", "mal des montagnes", "altitude", "haute altitude", "mountain sickness", "ams", "hape", "hace", "acetazolamide", "diamox", "acclimatation"],
  ["mal des transports", "cinetose", "motion sickness", "scopolamine", "transderm", "dimenhydrinate", "gravol", "meclizine", "bonamine", "decalage horaire", "jet lag", "melatonine", "melatonin"],
  ["sante voyage", "travel health", "medecine des voyages", "travel medicine", "fievre jaune", "yellow fever", "stamaril", "yf-vax", "typhoide", "typhoid", "vivaxim", "vivotif", "typhim", "hepatite a", "hepatite b", "twinrix", "havrix", "engerix", "rage", "rabies", "encephalite japonaise", "japanese encephalitis", "ixiaro", "chikungunya", "ixchiq", "meningocoque", "cholera", "deet", "icaridine", "icaridin", "repulsif", "insect repellent", "zika", "dengue"],
  ["prophylaxie valve", "endocardite", "prophylaxie dentaire", "cytoprotectrice", "ains", "perinatalite", "acide folique"],
  ["pl67", "loi 67", "bill 67", "ramq", "inesss", "opq", "abcpq", "appsq", "prescrire", "evaluation", "aide-memoire"],
  ["facturation", "reclamable", "remuneration", "tarif", "honoraires", "couverture universelle", "rgam", "6.2.4.1"],
  ["regle 30", "condition courante", "conditions courantes", "annexe i", "mvl"],
  {
    triggers: ["regle 31", "prescrire en prevention"],
    expand: ["regle 31", "prescrire en prevention", "prophylaxie", "mal des transports"],
  },
  ["regle 32", "prise en charge", "pec", "maladie chronique"],
  ["regle 38", "cessation", "arret de traitement", "tenue de dossier"],
  ["regle 10", "opinion pharmaceutique", "amorce"],
  ["depression", "depression majeure", "major depression", "antidepresseur", "isrs", "ssri", "snri", "sertraline", "escitalopram", "venlafaxine", "duloxetine", "bupropion", "canmat", "km"],
  ["anxiete", "anxiete generalisee", "tag", "gad", "generalized anxiety", "anxiety", "pregabaline", "buspirone", "kl"],
  ["insuffisance cardiaque", "heart failure", "fraction ejection", "furosemide", "sacubitril", "spironolactone", "carvedilol", "bisoprolol", "maladie coronarienne", "kn"],
  ["insuffisance renale", "irc", "ckd", "chronic kidney", "dfge", "egfr", "creatinine", "clairance", "cockcroft", "kdigo", "albuminurie"],
  ["osteoporose", "osteoporosis", "denosumab", "alendronate", "risedronate", "zoledronique", "fracture", "vitamine d", "calcium"],
  ["goutte", "gout", "allopurinol", "colchicine", "febuxostat", "acide urique", "crise de goutte"],
  ["otite", "otite moyenne aigue", "otite externe", "otalgie", "ear pain", "ear infection", "otitis media", "otitis externa"],
  ["tinea", "teigne", "pied d athlete", "dermatophytose", "oxyures", "pinworms", "pyrantel", "gale", "scabies"],
  ["deprescription", "deprescribing", "sevrage", "tapering", "beers", "stopp", "benzodiazepine", "lorazepam", "zopiclone"],
  ["obesite", "obesity", "gestion poids", "surpoids", "liraglutide", "tirzepatide", "orlistat"],
  ["douleur chronique", "chronic pain", "opioide", "opioid", "morphine", "hydromorphone", "oxycodone", "naloxone", "gabapentine"],
  {
    triggers: ["vaccin", "vaccins", "vaccination", "immunisation", "immunization", "piq", "gci", "ccni", "naci", "calendrier vaccinal", "rattrapage vaccinal", "regle 42"],
    expand: ["vaccin", "vaccins", "vaccination", "immunisation", "immunization", "piq", "gci", "ccni", "naci", "calendrier", "rattrapage"],
  },
  {
    triggers: ["shingrix", "zona-su", "vaccin zona", "zoster vaccine"],
    expand: ["shingrix", "zona-su", "zona", "shingles", "zoster"],
  },
  ["vrs", "rsv", "beyfortus", "nirsevimab", "ac-vrs", "arexvy", "abrysvo", "mresvia"],
  ["pneumocoque", "pneumococcal", "pneu-c", "pneu-p", "capvaxive", "prevnar", "vaxneuvance", "pneumovax"],
  ["vph", "hpv", "gardasil", "papillome"],
  ["meningocoque", "meningococcal", "men-b", "men-c", "men-c-acwy", "men-c-c", "bexsero", "trumenba", "menactra", "menveo", "nimenrix", "menquadfi", "neisvac"],
  ["rro", "rro-var", "mmr", "mmrv", "rougeole", "rubeole", "oreillons", "priorix", "proquad"],
  ["varicelle", "varicella", "varivax", "varilrix", "varig"],
  ["rotavirus", "rotarix", "rotateq"],
  ["dcat", "tdap", "tetanos", "coqueluche", "diphterie", "pediacel", "infanrix", "adacel", "boostrix", "tig"],
  ["hib", "haemophilus", "act-hib"],
  ["fluzone", "flulaval", "flumist", "fluad", "flucelvax", "fluviral", "influvac", "inf-injectable", "inf-intranasal", "arepanrix", "h5n1"],
  ["covid", "covid-19", "comirnaty", "spikevax", "nuvaxovid"],
  ["imvamune", "mpox", "variole"],
  ["tuberculine", "tct", "tubersol", "bcg"],
  ["immunoglobuline", "immunoglobulines", "hbig", "varig", "rig", "tig"],
  ["triglycerides", "hypertriglyceridemie", "tg", "bilan lipidique", "pancreatite", "hba1c"],
  ["spotting", "norethindrone", "movisse", "lolo", "slynd", "nextstellis"],
  ["gad-7", "gad7", "phq-9", "phq9"],
];

const STOPWORDS = new Set([
  "avec", "dans", "pour", "sans", "plus", "chez", "sous", "entre", "vers", "mais", "donc",
  "elle", "elles", "nous", "vous", "leurs", "cette", "cet", "ces", "les", "des", "une",
  "de", "du", "en", "et", "la", "le", "ou", "au",
  "the", "and", "for", "with", "from", "that", "this", "patient", "patiente", "symptome",
  "symptomes", "jours", "jour", "depuis", "tout", "tous", "tres", "bien", "avoir", "etre",
]);

const MCP_EXTRA_PHI_PATTERNS = [
  /(?<![A-Z0-9])[A-Z]{4}(?:[\s.\-\u2010-\u2015/]?\d{2}){4}(?!\d)/i,
  /(?<!\d)(?:\+?1[\s.\-\u2010-\u2015/]?)?\(?\d{3}\)?[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{2}[\s.\-\u2010-\u2015/]?\d{2}(?!\d)/,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/iu,
  /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][\s.\-\u2010-\u2015]?\d[ABCEGHJ-NPRSTV-Z]\d\b/i,
  /\b(?:ddn|dob|date\s+de\s+naissance|n[eé]e?\s+le|born)\b(?:\s*[:=])?\s*\d{1,2}[-/.\u2010-\u2015]\d{1,2}[-/.\u2010-\u2015](?:(?:19|20)?\d{2})\b/iu,
  /\b(?:M\.|Mme\.?|Mlle\.?|Monsieur|Madame|Mr\.?|Mrs\.?|Ms\.?)\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,}/u,
  /(?<![\p{L}\p{N}])\d{1,5}\s*,?\s+(?:rue|avenue|ave\.?|boul\.?|boulevard|chemin|street|st\.?|road|rd\.?)\s+[\p{L}\p{N}'’.-]+/iu,
];

function assertNoPhi(value, name) {
  if (typeof value !== "string") return "";
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new Error(`Invalid control characters in ${name}`);
  }
  const normalized = value.normalize("NFKC");
  if (INTAKE_PHI.test(normalized) || MCP_EXTRA_PHI_PATTERNS.some((re) => re.test(normalized))) {
    throw new Error(`Patient-identifying information is not accepted in ${name}`);
  }
  return value.trim();
}

export function normalizeClinicalText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

export function bindingLang(raw) {
  if (typeof raw === "string") {
    const m = /@([A-Za-z][A-Za-z-]*)$/u.exec(raw);
    return m ? m[1].toLowerCase() : null;
  }
  if (raw && typeof raw === "object" && typeof raw["xml:lang"] === "string") {
    return raw["xml:lang"].toLowerCase();
  }
  return null;
}

function escapeSparqlString(value) {
  return String(value)
    .replace(/\\/gu, "\\\\")
    .replace(/"/gu, '\\"')
    .replace(/\r/gu, "\\r")
    .replace(/\n/gu, "\\n")
    .replace(/\t/gu, "\\t");
}

function extractBindings(payload) {
  const rows = payload?.result?.bindings ?? payload?.results?.bindings ?? [];
  return Array.isArray(rows) ? rows : [];
}

async function runSwmQuery(sparql, { graphId, subGraphName, request = dkgRequest, timeoutMs = 15000 } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const payload = await request("POST", "/api/query", {
    sparql,
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    ...(subGraphName ? { subGraphName } : {}),
  }, { timeoutMs });
  return extractBindings(payload);
}

function chooseLocalized(map, language = "fr") {
  if (!map) return undefined;
  const preferred = language === "en" ? "en" : "fr";
  const fallback = preferred === "en" ? "fr" : "en";
  return map[preferred] || map[fallback] || map.und;
}

function setLocalized(target, key, raw, language = "fr", maxLen = 800) {
  const val = sanitizeSwmText(decodeBinding(raw), maxLen);
  if (val === undefined) return;
  const lang = bindingLang(raw) || "und";
  if (!target._loc) target._loc = {};
  if (!target._loc[key]) target._loc[key] = {};
  if (!target._loc[key][lang]) target._loc[key][lang] = val;
  target[key] = chooseLocalized(target._loc[key], language);
}

function stripLoc(obj) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripLoc);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "_loc") continue;
    out[k] = stripLoc(v);
  }
  return out;
}

export function expandClinicalTerms(input) {
  const baseTerms = new Set();
  const parts = Array.isArray(input) ? input : [input];
  const combinedNorm = parts.map((p) => normalizeClinicalText(p)).filter(Boolean).join(" ");

  for (const token of combinedNorm.split(/\s+/u)) {
    if (token.length >= 2 && !STOPWORDS.has(token)) baseTerms.add(token);
  }
  const expanded = new Set(baseTerms);
  for (const rawCluster of CLINICAL_SYNONYMS) {
    const isArray = Array.isArray(rawCluster);
    const rawTriggers = isArray ? rawCluster : (rawCluster.triggers || []);
    const rawExpand = isArray ? rawCluster : (rawCluster.expand || rawTriggers);
    const rawExclude = isArray ? [] : (rawCluster.excludeWhen || []);

    let triggerNorm = combinedNorm;
    for (const ex of rawExclude) {
      const exNorm = normalizeClinicalText(ex);
      if (exNorm) triggerNorm = triggerNorm.split(exNorm).join(" ");
    }
    const triggerTokens = new Set(
      triggerNorm.split(/\s+/u).filter((t) => t.length >= 2 && !STOPWORDS.has(t)),
    );

    const hit = rawTriggers.some((item) => {
      const phrase = normalizeClinicalText(item);
      if (!phrase) return false;
      return phrase.includes(" ") ? triggerNorm.includes(phrase) : triggerTokens.has(phrase);
    });
    if (hit) {
      for (const item of rawExpand) {
        const phrase = normalizeClinicalText(item);
        for (const t of phrase.split(/\s+/u)) {
          if (t.length >= 2 && !STOPWORDS.has(t)) expanded.add(t);
        }
      }
    }
  }
  return {
    baseTerms: [...baseTerms],
    expandedTerms: [...expanded],
    normalizedPhrase: combinedNorm,
  };
}

function scoreTextMatch(haystack, { baseTerms, expandedTerms, normalizedPhrase }) {
  const norm = normalizeClinicalText(haystack);
  if (!norm) return { score: 0, matchedTerms: [] };
  let score = 0;
  const matched = new Set();
  if (normalizedPhrase && normalizedPhrase.length >= 4 && norm.includes(normalizedPhrase)) {
    score += 10;
  }
  const words = new Set(norm.split(/\s+/u));
  for (const term of baseTerms) {
    if (words.has(term)) {
      score += 5;
      matched.add(term);
    } else if (norm.includes(term)) {
      score += 3;
      matched.add(term);
    }
  }
  for (const term of expandedTerms) {
    if (baseTerms.includes(term)) continue;
    if (words.has(term)) {
      score += 2.5;
      matched.add(term);
    } else if (norm.includes(term)) {
      score += 1.5;
      matched.add(term);
    }
  }
  return { score, matchedTerms: [...matched] };
}

async function fetchProtocolIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = protocolIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?protocol ?id ?title ?description ?framework ?category ?effectiveDate ?verificationStatus ?curationLabel ?humanVerification
WHERE {
  ?protocol a ps:ClinicalProtocol ;
    dcterms:identifier ?id ;
    dcterms:title ?title .
  OPTIONAL { ?protocol dcterms:description ?description }
  OPTIONAL { ?protocol ps:framework ?framework }
  OPTIONAL { ?protocol ps:category ?category }
  OPTIONAL { ?protocol dcterms:date ?effectiveDate }
  OPTIONAL { ?protocol ps:verificationStatus ?verificationStatus }
  OPTIONAL { ?protocol ps:curationLabel ?curationLabel }
  OPTIONAL { ?protocol ps:humanVerification ?humanVerification }
} LIMIT 500`,
    { graphId, request },
  );

  const map = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.protocol);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = map.get(id);
    if (!rec) {
      rec = {
        id,
        uri,
        framework: sanitizeSwmText(decodeBinding(row.framework), 80),
        category: sanitizeSwmText(decodeBinding(row.category), 100),
        effectiveDate: sanitizeSwmText(decodeBinding(row.effectiveDate), 40),
        verificationStatus: sanitizeSwmText(decodeBinding(row.verificationStatus), 80) || "unverified",
        humanVerification: sanitizeSwmText(decodeBinding(row.humanVerification), 80) || "unverified",
        curationLabel: sanitizeSwmText(decodeBinding(row.curationLabel), 120) || PHARMASOINS_CURATION_LABEL,
        clinicalDomains: [],
        medications: [],
        redFlagLabels: [],
      };
      map.set(id, rec);
    }
    setLocalized(rec, "title", row.title, language);
    setLocalized(rec, "description", row.description, language);
  }

  if (map.size > 0) {
    const byUri = new Map([...map.values()].map((item) => [item.uri, item]));
    const domainRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?protocol ?domain WHERE {
  ?protocol a ps:ClinicalProtocol ; ps:clinicalDomain ?domain .
} LIMIT 500`,
      { graphId, request },
    ).catch(() => []);
    for (const row of domainRows) {
      const rec = byUri.get(decodeBinding(row.protocol));
      const domain = sanitizeSwmText(decodeBinding(row.domain), 80);
      if (rec && domain && !rec.clinicalDomains.includes(domain)) {
        rec.clinicalDomains.push(domain);
      }
    }

    const therapyRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?protocol ?inn WHERE {
  ?protocol a ps:ClinicalProtocol ; ps:hasTherapeuticOption ?t .
  ?t ps:medicationInn ?inn .
} LIMIT 500`,
      { graphId, request },
    ).catch(() => []);
    for (const row of therapyRows) {
      const rec = byUri.get(decodeBinding(row.protocol));
      const inn = sanitizeSwmText(decodeBinding(row.inn), 120);
      if (rec && inn && !rec.medications.includes(inn)) {
        rec.medications.push(inn);
      }
    }

    const rfRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?protocol ?label WHERE {
  ?protocol a ps:ClinicalProtocol ; ps:hasRedFlag ?rf .
  ?rf rdfs:label ?label .
} LIMIT 500`,
      { graphId, request },
    ).catch(() => []);
    for (const row of rfRows) {
      const rec = byUri.get(decodeBinding(row.protocol));
      const label = sanitizeSwmText(decodeBinding(row.label), 240);
      const lang = bindingLang(row.label);
      if (rec && label && (!lang || lang === language || lang === "fr") && !rec.redFlagLabels.includes(label)) {
        rec.redFlagLabels.push(label);
      }
    }
  }

  const result = [...map.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    protocolIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

function buildNodeMap(triples) {
  const nodes = new Map();
  for (const row of triples) {
    const s = decodeBinding(row.s);
    const p = decodeBinding(row.p);
    if (!s || !p) continue;
    let entry = nodes.get(s);
    if (!entry) {
      entry = { uri: s, props: new Map() };
      nodes.set(s, entry);
    }
    if (!entry.props.has(p)) entry.props.set(p, []);
    entry.props.get(p).push(row.o);
  }
  return nodes;
}

function makePickers(language = "fr") {
  const pref = language === "en" ? "en" : "fr";
  const alt = pref === "en" ? "fr" : "en";
  const pickOne = (node, pred, maxLen = 600) => {
    const vals = node?.props.get(pred);
    if (!vals?.length) return undefined;
    for (const raw of vals) if (bindingLang(raw) === pref) return sanitizeSwmText(decodeBinding(raw), maxLen);
    for (const raw of vals) if (!bindingLang(raw)) return sanitizeSwmText(decodeBinding(raw), maxLen);
    for (const raw of vals) if (bindingLang(raw) === alt) return sanitizeSwmText(decodeBinding(raw), maxLen);
    return sanitizeSwmText(decodeBinding(vals[0]), maxLen);
  };
  const pickMany = (node, pred, maxLen = 200) => (node?.props.get(pred) || [])
    .map((raw) => sanitizeSwmText(decodeBinding(raw), maxLen))
    .filter((v) => v !== undefined);
  const pickChildUris = (node, pred) => (node?.props.get(pred) || [])
    .map((raw) => decodeBinding(raw))
    .filter((v) => v !== undefined);
  return { pickOne, pickMany, pickChildUris };
}

function assembleCitations(root, nodes, pickOne, pickChildUris) {
  return pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasCitation`).map((cUri) => {
    const cn = nodes.get(cUri);
    const url = pickOne(cn, `${PHARMASOINS_ONTOLOGY}sourceDocument`, 500) || pickOne(cn, PROV_PRIMARY, 500);
    return {
      uri: cUri,
      id: cUri.split("#citation/")[1] ? decodeURIComponent(cUri.split("#citation/")[1]) : undefined,
      authority: pickOne(cn, `${PHARMASOINS_ONTOLOGY}authority`, 100),
      title: pickOne(cn, DCTERMS_TITLE, 240),
      url: isSafePublicHttpsUrl(url) ? url : undefined,
      publishedDate: pickOne(cn, `${PHARMASOINS_ONTOLOGY}publishedDate`, 40),
    };
  }).filter((c) => isSafePublicHttpsUrl(c.url));
}

function assembleProtocol(triples, baseUri, idHint, language = "fr") {
  if (!triples.length) return null;
  const nodes = buildNodeMap(triples);
  const root = nodes.get(baseUri);
  if (!root) return null;

  const { pickOne, pickMany, pickChildUris } = makePickers(language);
  const protocolId = pickOne(root, DCTERMS_ID, 140) || idHint;
  const citations = assembleCitations(root, nodes, pickOne, pickChildUris);

  const eligUri = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasRegulatoryEligibility`)[0];
  const eligNode = eligUri ? nodes.get(eligUri) : null;
  const regulatoryEligibility = eligNode ? {
    framework: pickOne(eligNode, `${PHARMASOINS_ONTOLOGY}framework`),
    activeLawSummary: pickOne(eligNode, `${PHARMASOINS_ONTOLOGY}activeLawSummary`),
    physicianCommunicationRequired: pickOne(eligNode, `${PHARMASOINS_ONTOLOGY}physicianCommunicationRequired`) === "true",
    regulatoryNotes: pickOne(eligNode, `${PHARMASOINS_ONTOLOGY}regulatoryNotes`),
    prerequisites: pickChildUris(eligNode, `${PHARMASOINS_ONTOLOGY}hasPrerequisite`).map((u) => pickOne(nodes.get(u), RDFS_LABEL)).filter(Boolean),
    legalExclusions: pickChildUris(eligNode, `${PHARMASOINS_ONTOLOGY}hasLegalExclusion`).map((u) => pickOne(nodes.get(u), RDFS_LABEL)).filter(Boolean),
    documentationRequired: pickChildUris(eligNode, `${PHARMASOINS_ONTOLOGY}requiresDocumentation`).map((u) => pickOne(nodes.get(u), RDFS_LABEL)).filter(Boolean),
  } : undefined;

  const redFlags = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasRedFlag`).map((rfUri) => {
    const rn = nodes.get(rfUri);
    return {
      code: pickOne(rn, `${PHARMASOINS_ONTOLOGY}ruleCode`),
      severity: pickOne(rn, `${PHARMASOINS_ONTOLOGY}severity`),
      label: pickOne(rn, RDFS_LABEL),
    };
  }).filter((item) => item.label || item.code);

  const decisionTree = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasDecisionNode`).map((dUri) => {
    const dn = nodes.get(dUri);
    const prioRaw = pickOne(dn, `${PHARMASOINS_ONTOLOGY}priority`);
    return {
      priority: prioRaw !== undefined ? Number(prioRaw) : 99,
      outcome: pickOne(dn, `${PHARMASOINS_ONTOLOGY}outcome`),
      label: pickOne(dn, RDFS_LABEL),
      rationale: pickOne(dn, `${PHARMASOINS_ONTOLOGY}rationale`),
    };
  }).sort((a, b) => a.priority - b.priority);

  const therapeuticOptions = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasTherapeuticOption`).map((tUri) => {
    const tn = nodes.get(tUri);
    return {
      line: pickOne(tn, `${PHARMASOINS_ONTOLOGY}therapyLine`),
      population: pickOne(tn, `${PHARMASOINS_ONTOLOGY}targetPopulation`),
      medicationInn: pickOne(tn, `${PHARMASOINS_ONTOLOGY}medicationInn`),
      route: pickOne(tn, `${PHARMASOINS_ONTOLOGY}route`),
      regimen: pickOne(tn, `${PHARMASOINS_ONTOLOGY}regimen`),
      duration: pickOne(tn, `${PHARMASOINS_ONTOLOGY}duration`),
      maxDose: pickOne(tn, `${PHARMASOINS_ONTOLOGY}maxDose`),
      cautions: pickOne(tn, `${PHARMASOINS_ONTOLOGY}cautions`),
    };
  }).filter((item) => item.medicationInn || item.regimen);

  const nonPharmacologic = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasNonPharmacologicMeasure`)
    .map((u) => pickOne(nodes.get(u), RDFS_LABEL))
    .filter(Boolean);

  const followUpPlan = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasFollowUpMilestone`).map((fUri) => {
    const fn = nodes.get(fUri);
    return {
      timeframe: pickOne(fn, `${PHARMASOINS_ONTOLOGY}timeframe`),
      criteria: pickOne(fn, `${PHARMASOINS_ONTOLOGY}criteria`),
      actionIfNotImproved: pickOne(fn, `${PHARMASOINS_ONTOLOGY}actionIfNotImproved`),
    };
  }).filter((item) => item.timeframe || item.criteria);

  const pl67Checklist = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasChecklistItem`)
    .map((u) => pickOne(nodes.get(u), RDFS_LABEL))
    .filter(Boolean);

  const actionTemplates = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasActionTemplate`)
    .map((u) => pickOne(nodes.get(u), RDFS_LABEL))
    .filter(Boolean);

  const externalCatalogLinks = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasExternalCatalogLink`).map((xUri) => {
    const xn = nodes.get(xUri);
    const url = pickOne(xn, `${PHARMASOINS_ONTOLOGY}officialUrl`, 500);
    return {
      id: pickOne(xn, DCTERMS_ID, 140),
      title: pickOne(xn, DCTERMS_TITLE, 240),
      authority: pickOne(xn, `${PHARMASOINS_ONTOLOGY}authority`, 100),
      url: isSafePublicHttpsUrl(url) ? url : undefined,
    };
  }).filter((x) => x.title && isSafePublicHttpsUrl(x.url));

  return {
    id: protocolId,
    uri: baseUri,
    title: pickOne(root, DCTERMS_TITLE, 240) || pickOne(root, RDFS_LABEL, 240),
    description: pickOne(root, DCTERMS_DESC, 800),
    framework: pickOne(root, `${PHARMASOINS_ONTOLOGY}framework`, 80),
    category: pickOne(root, `${PHARMASOINS_ONTOLOGY}category`, 100),
    effectiveDate: pickOne(root, DCTERMS_DATE, 40),
    verificationStatus: pickOne(root, `${PHARMASOINS_ONTOLOGY}verificationStatus`, 80) || "unverified",
    humanVerification: pickOne(root, `${PHARMASOINS_ONTOLOGY}humanVerification`, 80) || "unverified",
    curationLabel: pickOne(root, `${PHARMASOINS_ONTOLOGY}curationLabel`, 120) || PHARMASOINS_CURATION_LABEL,
    clinicalDomains: pickMany(root, `${PHARMASOINS_ONTOLOGY}clinicalDomain`),
    emergencyRouting: {
      emergencyNumber: pickOne(root, `${PHARMASOINS_ONTOLOGY}emergencyNumber`) || "911",
      infoSanteNumber: pickOne(root, `${PHARMASOINS_ONTOLOGY}infoSanteNumber`) || "811",
      emergencyGuidance: pickOne(root, `${PHARMASOINS_ONTOLOGY}emergencyGuidance`),
      infoSanteGuidance: pickOne(root, `${PHARMASOINS_ONTOLOGY}infoSanteGuidance`),
    },
    ...(regulatoryEligibility ? { regulatoryEligibility } : {}),
    redFlags,
    decisionTree,
    therapeuticOptions,
    nonPharmacologic,
    followUpPlan,
    pl67Checklist,
    actionTemplates,
    citations,
    externalCatalogLinks,
  };
}

export async function listPharmasoinsProtocols({ limit = 25, offset = 0, language = "fr", graphId, request = dkgRequest } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const all = await fetchProtocolIndex({ graphId, language, request });
  all.sort((a, b) => a.id.localeCompare(b.id));
  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    total: all.length,
    protocols: all.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getProtocol(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const cleanId = assertNoPhi(id, "id").replace(/^https:\/\/pharmasoins\.ca\/ka\/protocol\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid protocol id");
  }
  const baseUri = `${PROTOCOL_BASE_PREFIX}${encodeURIComponent(cleanId)}`;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}#"))
} LIMIT 1500`,
    { graphId, request },
  );
  const protocol = assembleProtocol(rows, baseUri, cleanId, language);
  if (!protocol) return null;
  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    protocol,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

function assembleDecisionTree(triples, baseUri, idHint, language = "fr") {
  if (!triples.length) return null;
  const nodes = buildNodeMap(triples);
  const root = nodes.get(baseUri);
  if (!root) return null;

  const { pickOne, pickMany, pickChildUris } = makePickers(language);
  const treeId = pickOne(root, DCTERMS_ID, 140) || idHint;
  const citations = assembleCitations(root, nodes, pickOne, pickChildUris);

  const treeNodes = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasDecisionNode`).map((nUri) => {
    const nn = nodes.get(nUri);
    const prioRaw = pickOne(nn, `${PHARMASOINS_ONTOLOGY}priority`, 20);
    return {
      id: pickOne(nn, DCTERMS_ID, 100),
      priority: prioRaw !== undefined ? Number(prioRaw) : 99,
      factKey: pickOne(nn, `${PHARMASOINS_ONTOLOGY}factKey`, 100),
      question: pickOne(nn, RDFS_LABEL, 500),
      yesNext: pickOne(nn, `${PHARMASOINS_ONTOLOGY}yesNext`, 100),
      noNext: pickOne(nn, `${PHARMASOINS_ONTOLOGY}noNext`, 100),
      trackA: pickOne(nn, `${PHARMASOINS_ONTOLOGY}trackA`, 100),
      trackB: pickOne(nn, `${PHARMASOINS_ONTOLOGY}trackB`, 100),
    };
  }).filter((n) => n.id || n.question).sort((a, b) => a.priority - b.priority);

  const outcomes = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasOutcome`).map((oUri) => {
    const on = nodes.get(oUri);
    return {
      id: pickOne(on, DCTERMS_ID, 100),
      status: pickOne(on, `${PHARMASOINS_ONTOLOGY}outcomeStatus`, 80),
      label: pickOne(on, RDFS_LABEL, 320),
    };
  }).filter((o) => o.id || o.label);

  const compactSteps = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasCompactStep`).map((sUri) => {
    const sn = nodes.get(sUri);
    const prioRaw = pickOne(sn, `${PHARMASOINS_ONTOLOGY}priority`, 20);
    return {
      priority: prioRaw !== undefined ? Number(prioRaw) : 99,
      label: pickOne(sn, RDFS_LABEL, 600),
    };
  }).filter((s) => s.label).sort((a, b) => a.priority - b.priority).map((s) => s.label);

  const particularities = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasParticularity`)
    .map((u) => pickOne(nodes.get(u), RDFS_LABEL, 500))
    .filter(Boolean);

  const nonCumulation = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasNonCumulationRule`)
    .map((u) => pickOne(nodes.get(u), RDFS_LABEL, 500))
    .filter(Boolean);

  const referenceLists = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}referencesList`);

  return {
    id: treeId,
    uri: baseUri,
    title: pickOne(root, DCTERMS_TITLE, 240) || pickOne(root, RDFS_LABEL, 240),
    description: pickOne(root, DCTERMS_DESC, 800),
    framework: pickOne(root, `${PHARMASOINS_ONTOLOGY}framework`, 80),
    category: pickOne(root, `${PHARMASOINS_ONTOLOGY}category`, 100),
    coverageRegime: pickOne(root, `${PHARMASOINS_ONTOLOGY}coverageRegime`, 120),
    entryNodeId: pickOne(root, `${PHARMASOINS_ONTOLOGY}entryNodeId`, 100),
    rules: pickMany(root, `${PHARMASOINS_ONTOLOGY}ramqRule`, 120),
    effectiveDate: pickOne(root, DCTERMS_DATE, 40),
    verificationStatus: pickOne(root, `${PHARMASOINS_ONTOLOGY}verificationStatus`, 80) || "unverified",
    humanVerification: pickOne(root, `${PHARMASOINS_ONTOLOGY}humanVerification`, 80) || "unverified",
    curationLabel: pickOne(root, `${PHARMASOINS_ONTOLOGY}curationLabel`, 120) || PHARMASOINS_CURATION_LABEL,
    disclaimer: pickOne(root, `${PHARMASOINS_ONTOLOGY}disclaimer`, 500),
    nodes: treeNodes,
    outcomes,
    compactSteps,
    particularities,
    nonCumulation,
    referenceLists,
    citations,
  };
}

async function fetchDecisionTreeIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = decisionTreeIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?tree ?id ?title ?description ?framework ?category ?coverageRegime ?entryNodeId ?effectiveDate ?verificationStatus ?curationLabel ?humanVerification
WHERE {
  ?tree a ps:BillingDecisionTree ;
    dcterms:identifier ?id ;
    dcterms:title ?title .
  OPTIONAL { ?tree dcterms:description ?description }
  OPTIONAL { ?tree ps:framework ?framework }
  OPTIONAL { ?tree ps:category ?category }
  OPTIONAL { ?tree ps:coverageRegime ?coverageRegime }
  OPTIONAL { ?tree ps:entryNodeId ?entryNodeId }
  OPTIONAL { ?tree dcterms:date ?effectiveDate }
  OPTIONAL { ?tree ps:verificationStatus ?verificationStatus }
  OPTIONAL { ?tree ps:curationLabel ?curationLabel }
  OPTIONAL { ?tree ps:humanVerification ?humanVerification }
} LIMIT 100`,
    { graphId, request },
  );

  const map = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.tree);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = map.get(id);
    if (!rec) {
      rec = {
        id,
        uri,
        framework: sanitizeSwmText(decodeBinding(row.framework), 80),
        category: sanitizeSwmText(decodeBinding(row.category), 100),
        coverageRegime: sanitizeSwmText(decodeBinding(row.coverageRegime), 120),
        entryNodeId: sanitizeSwmText(decodeBinding(row.entryNodeId), 100),
        effectiveDate: sanitizeSwmText(decodeBinding(row.effectiveDate), 40),
        verificationStatus: sanitizeSwmText(decodeBinding(row.verificationStatus), 80) || "unverified",
        humanVerification: sanitizeSwmText(decodeBinding(row.humanVerification), 80) || "unverified",
        curationLabel: sanitizeSwmText(decodeBinding(row.curationLabel), 120) || PHARMASOINS_CURATION_LABEL,
        rules: [],
        keywords: [],
      };
      map.set(id, rec);
    }
    setLocalized(rec, "title", row.title, language);
    setLocalized(rec, "description", row.description, language);
  }

  if (map.size > 0) {
    const byUri = new Map([...map.values()].map((item) => [item.uri, item]));
    const ruleRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?tree ?rule WHERE {
  ?tree a ps:BillingDecisionTree ; ps:ramqRule ?rule .
} LIMIT 200`,
      { graphId, request },
    ).catch(() => []);
    for (const row of ruleRows) {
      const rec = byUri.get(decodeBinding(row.tree));
      const rule = sanitizeSwmText(decodeBinding(row.rule), 120);
      if (rec && rule && !rec.rules.includes(rule)) rec.rules.push(rule);
    }

    const kwRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?tree ?keyword WHERE {
  ?tree a ps:BillingDecisionTree ; ps:keyword ?keyword .
} LIMIT 300`,
      { graphId, request },
    ).catch(() => []);
    for (const row of kwRows) {
      const rec = byUri.get(decodeBinding(row.tree));
      const kw = sanitizeSwmText(decodeBinding(row.keyword), 80);
      if (rec && kw && !rec.keywords.includes(kw)) rec.keywords.push(kw);
    }
  }

  const result = [...map.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    decisionTreeIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function listDecisionTrees({ limit = 25, offset = 0, language = "fr", graphId, request = dkgRequest } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const all = await fetchDecisionTreeIndex({ graphId, language, request });
  all.sort((a, b) => a.id.localeCompare(b.id));
  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    total: all.length,
    decisionTrees: all.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

function pickCitationRef(node, baseUri) {
  const vals = node?.props.get(`${PHARMASOINS_ONTOLOGY}hasCitation`) || [];
  for (const raw of vals) {
    const uri = decodeBinding(raw);
    if (uri && uri.startsWith(`${baseUri}#citation/`)) {
      return decodeURIComponent(uri.slice(`${baseUri}#citation/`.length));
    }
  }
  return undefined;
}

function assembleGuideline(triples, baseUri, idHint, language = "fr", section = "all") {
  if (!triples.length) return null;
  const nodes = buildNodeMap(triples);
  const root = nodes.get(baseUri);
  if (!root) return null;

  const { pickOne, pickMany, pickChildUris } = makePickers(language);
  const guidelineId = pickOne(root, DCTERMS_ID, 140) || idHint;
  const citations = assembleCitations(root, nodes, pickOne, pickChildUris);
  const includeAll = section === "all";

  const diagnosticCriteria = (includeAll || section === "diagnostic")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasDiagnosticCriterion`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          category: pickOne(n, `${PHARMASOINS_ONTOLOGY}category`, 80),
          title: pickOne(n, RDFS_LABEL, 600),
          criteria: pickOne(n, `${PHARMASOINS_ONTOLOGY}criteria`, 600),
          labThresholds: pickOne(n, `${PHARMASOINS_ONTOLOGY}labThresholds`, 600),
          clinicalNotes: pickOne(n, `${PHARMASOINS_ONTOLOGY}clinicalNotes`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.title || x.criteria)
    : undefined;

  const therapeuticTargets = (includeAll || section === "targets")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasTherapeuticTarget`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          population: pickOne(n, `${PHARMASOINS_ONTOLOGY}targetPopulation`, 600),
          parameter: pickOne(n, `${PHARMASOINS_ONTOLOGY}parameter`, 600),
          targetRange: pickOne(n, `${PHARMASOINS_ONTOLOGY}targetRange`, 600),
          rationale: pickOne(n, `${PHARMASOINS_ONTOLOGY}rationale`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.population || x.targetRange)
    : undefined;

  const pharmacotherapyOptions = (includeAll || section === "pharmacotherapy")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasPharmacotherapyOption`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          drugClass: pickOne(n, `${PHARMASOINS_ONTOLOGY}drugClass`, 600),
          medicationInn: pickOne(n, `${PHARMASOINS_ONTOLOGY}medicationInn`, 120),
          brandExamplesCanada: pickMany(n, `${PHARMASOINS_ONTOLOGY}brandExample`, 80),
          therapyRole: pickOne(n, `${PHARMASOINS_ONTOLOGY}therapyRole`, 60),
          t3T4Ratio: pickOne(n, `${PHARMASOINS_ONTOLOGY}t3T4Ratio`, 40),
          startingDose: pickOne(n, `${PHARMASOINS_ONTOLOGY}startingDose`, 600),
          maintenanceAndMaxDose: pickOne(n, `${PHARMASOINS_ONTOLOGY}maintenanceAndMaxDose`, 600),
          titrationGuidance: pickOne(n, `${PHARMASOINS_ONTOLOGY}titrationGuidance`, 600),
          renalAdjustment: pickOne(n, `${PHARMASOINS_ONTOLOGY}renalAdjustment`, 600),
          hepaticAdjustment: pickOne(n, `${PHARMASOINS_ONTOLOGY}hepaticAdjustment`, 600),
          contraindications: pickOne(n, `${PHARMASOINS_ONTOLOGY}contraindications`, 600),
          adverseEffects: pickOne(n, `${PHARMASOINS_ONTOLOGY}adverseEffects`, 600),
          onsetAndPeak: pickOne(n, `${PHARMASOINS_ONTOLOGY}onsetAndPeak`, 600),
          canadianAvailabilityAndCoverage: pickOne(n, `${PHARMASOINS_ONTOLOGY}canadianAvailabilityAndCoverage`, 600),
          clinicalPearls: pickOne(n, `${PHARMASOINS_ONTOLOGY}clinicalPearls`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.medicationInn || x.drugClass)
    : undefined;

  const doseEquivalences = (includeAll || section === "pharmacotherapy")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasDoseEquivalence`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          summary: pickOne(n, `${PHARMASOINS_ONTOLOGY}summary`, 600),
          cautions: pickOne(n, `${PHARMASOINS_ONTOLOGY}cautions`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.summary)
    : undefined;

  const interactions = (includeAll || section === "interactions")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasInteraction`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          category: pickOne(n, `${PHARMASOINS_ONTOLOGY}category`, 60),
          direction: pickOne(n, `${PHARMASOINS_ONTOLOGY}direction`, 600),
          interactingAgents: pickMany(n, `${PHARMASOINS_ONTOLOGY}interactingAgent`, 120),
          mechanism: pickOne(n, `${PHARMASOINS_ONTOLOGY}mechanism`, 600),
          clinicalManagement: pickOne(n, `${PHARMASOINS_ONTOLOGY}clinicalManagement`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.interactingAgents.length > 0 || x.clinicalManagement)
    : undefined;

  const titrationAndAlgorithms = (includeAll || section === "titration")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasTitrationAlgorithm`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          profile: pickOne(n, `${PHARMASOINS_ONTOLOGY}profile`, 600),
          initialDose: pickOne(n, `${PHARMASOINS_ONTOLOGY}initialDose`, 600),
          stepAdjustment: pickOne(n, `${PHARMASOINS_ONTOLOGY}stepAdjustment`, 600),
          monitoringInterval: pickOne(n, `${PHARMASOINS_ONTOLOGY}monitoringInterval`, 600),
          escalationOrReferralCriteria: pickOne(n, `${PHARMASOINS_ONTOLOGY}escalationOrReferralCriteria`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.profile || x.stepAdjustment)
    : undefined;

  const doseStepLadder = (includeAll || section === "titration")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasDoseStep`).map((u) => {
        const n = nodes.get(u);
        const prioRaw = pickOne(n, `${PHARMASOINS_ONTOLOGY}priority`, 20);
        return {
          priority: prioRaw !== undefined ? Number(prioRaw) : 99,
          currentDose: pickOne(n, `${PHARMASOINS_ONTOLOGY}currentDose`, 80),
          nextStepUp: pickOne(n, `${PHARMASOINS_ONTOLOGY}nextStepUp`, 80),
          context: pickOne(n, `${PHARMASOINS_ONTOLOGY}context`, 100),
          note: pickOne(n, `${PHARMASOINS_ONTOLOGY}note`, 600),
        };
      }).filter((x) => x.currentDose && x.nextStepUp).sort((a, b) => a.priority - b.priority)
        .map(({ priority: _p, ...step }) => step)
    : undefined;

  const monitoringSchedule = (includeAll || section === "monitoring")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasMonitoringMilestone`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          phase: pickOne(n, `${PHARMASOINS_ONTOLOGY}phase`, 600),
          parameters: pickOne(n, `${PHARMASOINS_ONTOLOGY}parameters`, 600),
          interval: pickOne(n, `${PHARMASOINS_ONTOLOGY}interval`, 600),
          actionThresholds: pickOne(n, `${PHARMASOINS_ONTOLOGY}actionThresholds`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.phase || x.parameters)
    : undefined;

  const specialPopulations = (includeAll || section === "special-populations")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasSpecialPopulationGuidance`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          population: pickOne(n, `${PHARMASOINS_ONTOLOGY}targetPopulation`, 600),
          recommendations: pickOne(n, `${PHARMASOINS_ONTOLOGY}recommendations`, 600),
          cautionsAndExclusions: pickOne(n, `${PHARMASOINS_ONTOLOGY}cautionsAndExclusions`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.population || x.recommendations)
    : undefined;

  const nonPharmacologicAndCounseling = (includeAll || section === "counseling")
    ? pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasCounselingGuidance`).map((u) => {
        const n = nodes.get(u);
        return {
          id: pickOne(n, DCTERMS_ID, 120),
          topic: pickOne(n, RDFS_LABEL, 600),
          guidance: pickOne(n, `${PHARMASOINS_ONTOLOGY}guidance`, 600),
          expectedTimelineOrEffect: pickOne(n, `${PHARMASOINS_ONTOLOGY}expectedTimelineOrEffect`, 600),
          citationRef: pickCitationRef(n, baseUri),
        };
      }).filter((x) => x.topic || x.guidance)
    : undefined;

  const publicPatientResources = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasPublicPatientResource`).map((u) => {
    const n = nodes.get(u);
    const url = pickOne(n, `${PHARMASOINS_ONTOLOGY}officialUrl`, 500);
    return {
      id: pickOne(n, DCTERMS_ID, 120),
      authority: pickOne(n, `${PHARMASOINS_ONTOLOGY}authority`, 120),
      title: pickOne(n, DCTERMS_TITLE, 600),
      url: isSafePublicHttpsUrl(url) ? url : undefined,
    };
  }).filter((x) => x.title && isSafePublicHttpsUrl(x.url));

  const externalCatalogLinks = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}hasExternalCatalogLink`).map((xUri) => {
    const xn = nodes.get(xUri);
    const url = pickOne(xn, `${PHARMASOINS_ONTOLOGY}officialUrl`, 500);
    return {
      id: pickOne(xn, DCTERMS_ID, 140),
      title: pickOne(xn, DCTERMS_TITLE, 240),
      authority: pickOne(xn, `${PHARMASOINS_ONTOLOGY}authority`, 100),
      url: isSafePublicHttpsUrl(url) ? url : undefined,
    };
  }).filter((x) => x.title && isSafePublicHttpsUrl(x.url));

  const relatedProtocolIds = pickChildUris(root, `${PHARMASOINS_ONTOLOGY}relatesToProtocol`)
    .map((u) => (u.startsWith(PROTOCOL_BASE_PREFIX) ? decodeURIComponent(u.slice(PROTOCOL_BASE_PREFIX.length)) : u))
    .filter(Boolean);

  return {
    id: guidelineId,
    uri: baseUri,
    title: pickOne(root, DCTERMS_TITLE, 240) || pickOne(root, RDFS_LABEL, 240),
    conditionName: pickOne(root, `${PHARMASOINS_ONTOLOGY}conditionName`, 240),
    description: pickOne(root, DCTERMS_DESC, 800),
    framework: pickOne(root, `${PHARMASOINS_ONTOLOGY}framework`, 80),
    effectiveDate: pickOne(root, DCTERMS_DATE, 40),
    verificationStatus: pickOne(root, `${PHARMASOINS_ONTOLOGY}verificationStatus`, 80) || "unverified",
    humanVerification: pickOne(root, `${PHARMASOINS_ONTOLOGY}humanVerification`, 80) || "unverified",
    curationLabel: pickOne(root, `${PHARMASOINS_ONTOLOGY}curationLabel`, 120) || PHARMASOINS_CURATION_LABEL,
    cleanRoomBasis: pickOne(root, `${PHARMASOINS_ONTOLOGY}cleanRoomBasis`, 600),
    reconstructedFromPrimarySources: pickOne(root, `${PHARMASOINS_ONTOLOGY}reconstructedFromPrimarySources`, 20) === "true",
    clinicalDomains: pickMany(root, `${PHARMASOINS_ONTOLOGY}clinicalDomain`),
    keywords: pickMany(root, `${PHARMASOINS_ONTOLOGY}keyword`, 100),
    relatedProtocolIds,
    emergencyRouting: {
      emergencyNumber: pickOne(root, `${PHARMASOINS_ONTOLOGY}emergencyNumber`) || "911",
      infoSanteNumber: pickOne(root, `${PHARMASOINS_ONTOLOGY}infoSanteNumber`) || "811",
      emergencyGuidance: pickOne(root, `${PHARMASOINS_ONTOLOGY}emergencyGuidance`, 600),
      infoSanteGuidance: pickOne(root, `${PHARMASOINS_ONTOLOGY}infoSanteGuidance`, 600),
    },
    ...(diagnosticCriteria !== undefined ? { diagnosticCriteria } : {}),
    ...(therapeuticTargets !== undefined ? { therapeuticTargets } : {}),
    ...(pharmacotherapyOptions !== undefined ? { pharmacotherapyOptions } : {}),
    ...(doseEquivalences !== undefined ? { doseEquivalences } : {}),
    ...(interactions !== undefined ? { interactions } : {}),
    ...(titrationAndAlgorithms !== undefined ? { titrationAndAlgorithms } : {}),
    ...(doseStepLadder !== undefined ? { doseStepLadder } : {}),
    ...(monitoringSchedule !== undefined ? { monitoringSchedule } : {}),
    ...(specialPopulations !== undefined ? { specialPopulations } : {}),
    ...(nonPharmacologicAndCounseling !== undefined ? { nonPharmacologicAndCounseling } : {}),
    publicPatientResources,
    citations,
    externalCatalogLinks,
  };
}

async function fetchGuidelineIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = guidelineIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?guideline ?id ?title ?conditionName ?description ?framework ?effectiveDate ?verificationStatus ?curationLabel ?humanVerification
WHERE {
  ?guideline a ps:ClinicalGuideline ;
    dcterms:identifier ?id ;
    dcterms:title ?title .
  OPTIONAL { ?guideline ps:conditionName ?conditionName }
  OPTIONAL { ?guideline dcterms:description ?description }
  OPTIONAL { ?guideline ps:framework ?framework }
  OPTIONAL { ?guideline dcterms:date ?effectiveDate }
  OPTIONAL { ?guideline ps:verificationStatus ?verificationStatus }
  OPTIONAL { ?guideline ps:curationLabel ?curationLabel }
  OPTIONAL { ?guideline ps:humanVerification ?humanVerification }
} LIMIT 200`,
    { graphId, request },
  );

  const map = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.guideline);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = map.get(id);
    if (!rec) {
      rec = {
        id,
        uri,
        framework: sanitizeSwmText(decodeBinding(row.framework), 80),
        effectiveDate: sanitizeSwmText(decodeBinding(row.effectiveDate), 40),
        verificationStatus: sanitizeSwmText(decodeBinding(row.verificationStatus), 80) || "unverified",
        humanVerification: sanitizeSwmText(decodeBinding(row.humanVerification), 80) || "unverified",
        curationLabel: sanitizeSwmText(decodeBinding(row.curationLabel), 120) || PHARMASOINS_CURATION_LABEL,
        clinicalDomains: [],
        keywords: [],
        relatedProtocolIds: [],
        medications: [],
      };
      map.set(id, rec);
    }
    setLocalized(rec, "title", row.title, language);
    setLocalized(rec, "conditionName", row.conditionName, language);
    setLocalized(rec, "description", row.description, language);
  }

  if (map.size > 0) {
    const byUri = new Map([...map.values()].map((item) => [item.uri, item]));
    const [domainRows, kwRows, relRows, medRows] = await Promise.all([
      runSwmQuery(
        `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?guideline ?domain WHERE {
  ?guideline a ps:ClinicalGuideline ; ps:clinicalDomain ?domain .
} LIMIT 500`,
        { graphId, request },
      ).catch(() => []),
      runSwmQuery(
        `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?guideline ?keyword WHERE {
  ?guideline a ps:ClinicalGuideline ; ps:keyword ?keyword .
} LIMIT 1200`,
        { graphId, request },
      ).catch(() => []),
      runSwmQuery(
        `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?guideline ?proto WHERE {
  ?guideline a ps:ClinicalGuideline ; ps:relatesToProtocol ?proto .
} LIMIT 400`,
        { graphId, request },
      ).catch(() => []),
      runSwmQuery(
        `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?guideline ?inn WHERE {
  ?guideline a ps:ClinicalGuideline ; ps:hasPharmacotherapyOption ?opt .
  ?opt ps:medicationInn ?inn .
} LIMIT 500`,
        { graphId, request },
      ).catch(() => []),
    ]);

    for (const row of domainRows) {
      const rec = byUri.get(decodeBinding(row.guideline));
      const domain = sanitizeSwmText(decodeBinding(row.domain), 80);
      if (rec && domain && !rec.clinicalDomains.includes(domain)) rec.clinicalDomains.push(domain);
    }
    for (const row of kwRows) {
      const rec = byUri.get(decodeBinding(row.guideline));
      const kw = sanitizeSwmText(decodeBinding(row.keyword), 100);
      if (rec && kw && !rec.keywords.includes(kw)) rec.keywords.push(kw);
    }
    for (const row of relRows) {
      const rec = byUri.get(decodeBinding(row.guideline));
      const rawProto = decodeBinding(row.proto);
      const pid = rawProto?.startsWith(PROTOCOL_BASE_PREFIX)
        ? sanitizeSwmText(decodeURIComponent(rawProto.slice(PROTOCOL_BASE_PREFIX.length)), 120)
        : sanitizeSwmText(rawProto, 120);
      if (rec && pid && !rec.relatedProtocolIds.includes(pid)) rec.relatedProtocolIds.push(pid);
    }
    for (const row of medRows) {
      const rec = byUri.get(decodeBinding(row.guideline));
      const inn = sanitizeSwmText(decodeBinding(row.inn), 120);
      if (rec && inn && !rec.medications.includes(inn)) rec.medications.push(inn);
    }
  }

  const result = [...map.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    guidelineIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function listGuidelines({
  query = "",
  domain = "",
  limit = 25,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanDomain = assertNoPhi(domain, "domain");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 5000));

  const index = await fetchGuidelineIndex({ graphId, language, request });
  const normDomain = normalizeClinicalText(cleanDomain);
  const terms = expandClinicalTerms(cleanQuery);

  const scored = index
    .filter((g) => {
      if (!normDomain) return true;
      return (g.clinicalDomains || []).some((d) => normalizeClinicalText(d) === normDomain);
    })
    .map((g) => {
      const searchable = [
        g.id,
        g.title,
        g.conditionName,
        g.description,
        ...(g.clinicalDomains || []),
        ...(g.keywords || []),
        ...(g.medications || []),
        ...(g.relatedProtocolIds || []),
      ].join(" ");
      if (!terms.expandedTerms.length) {
        return { ...g, score: 1, matchedTerms: [] };
      }
      const { score, matchedTerms } = scoreTextMatch(searchable, terms);
      return { ...g, score, matchedTerms };
    })
    .filter((g) => g.score > 0)
    .sort((a, b) => (terms.expandedTerms.length ? b.score - a.score || a.id.localeCompare(b.id) : a.id.localeCompare(b.id)));

  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    total: scored.length,
    offset: safeOffset,
    limit: safeLimit,
    guidelines: scored.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getGuideline(id, { section = "all", language = "fr", graphId, request = dkgRequest } = {}) {
  const cleanId = assertNoPhi(id, "id").replace(/^https:\/\/pharmasoins\.ca\/ka\/guideline\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid guideline id");
  }
  const cleanSection = assertNoPhi(String(section || "all"), "section").toLowerCase() || "all";
  if (!GUIDELINE_SECTIONS.has(cleanSection)) {
    throw new Error("Invalid guideline section");
  }
  const baseUri = `${GUIDELINE_BASE_PREFIX}${encodeURIComponent(cleanId)}`;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}#"))
} LIMIT 8000`,
    { graphId, request },
  );
  const guideline = assembleGuideline(rows, baseUri, cleanId, language, cleanSection);
  if (!guideline) return null;
  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    section: cleanSection,
    guideline,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

const BILLING_LIST_PREDICATES = { billableWhen: "billableWhen", notBillableWhen: "notBillableWhen", limit: "limits", note: "notes" };

function billingInstrumentId(value) {
  if (typeof value !== "string") return "";
  const marker = "/#instrument/";
  const idx = value.indexOf(marker);
  if (idx >= 0) return decodeURIComponent(value.slice(idx + marker.length));
  if (value.includes("#instrument/")) return decodeURIComponent(value.split("#instrument/").pop());
  return "";
}

async function fetchBillingIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = billingIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?act ?id ?title ?description ?category ?fee ?unit ?claimability ?legal ?feeLabel ?rule
WHERE {
  ?act a ps:BillingAct ;
    dcterms:identifier ?id ;
    dcterms:title ?title .
  OPTIONAL { ?act dcterms:description ?description }
  OPTIONAL { ?act ps:actCategory ?category }
  OPTIONAL { ?act ps:feeAmountCad ?fee }
  OPTIONAL { ?act ps:feeUnit ?unit }
  OPTIONAL { ?act ps:claimability ?claimability }
  OPTIONAL { ?act ps:legalInstrument ?legal }
  OPTIONAL { ?act ps:feeLabel ?feeLabel }
  OPTIONAL { ?act ps:relatesToRule ?rule }
} LIMIT 400`,
    { graphId: targetGraph, request },
  );

  const map = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.act);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = map.get(uri);
    if (!rec) {
      rec = {
        id,
        uri,
        category: "",
        feeAmountCad: 0,
        feeUnit: "",
        claimability: "verify-criteria",
        legalInstrument: "",
        rules: [],
      };
      map.set(uri, rec);
    }
    setLocalized(rec, "title", row.title, language);
    setLocalized(rec, "description", row.description, language);
    setLocalized(rec, "feeLabel", row.feeLabel, language);
    const category = sanitizeSwmText(decodeBinding(row.category), 80);
    if (category) rec.category = category;
    const fee = Number(decodeBinding(row.fee));
    if (Number.isFinite(fee)) rec.feeAmountCad = fee;
    const unit = sanitizeSwmText(decodeBinding(row.unit), 60);
    if (unit) rec.feeUnit = unit;
    const claimability = sanitizeSwmText(decodeBinding(row.claimability), 40);
    if (claimability) rec.claimability = claimability;
    const legal = billingInstrumentId(decodeBinding(row.legal));
    if (legal) rec.legalInstrument = legal;
    const rule = sanitizeSwmText(decodeBinding(row.rule), 40);
    if (rule && !rec.rules.includes(rule)) rec.rules.push(rule);
  }

  const result = [...map.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    billingIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

async function fetchBillingScheduleMeta({ graphId, request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `meta:${targetGraph}`;
  if (request === dkgRequest) {
    const hit = billingIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return { ...hit.data };
  }

  const rootIri = `${BILLING_BASE_PREFIX}${BILLING_SCHEDULE_ID}`;
  const safeRoot = escapeSparqlString(rootIri);
  const [managerRows, indexationRows, exclusionRows] = await Promise.all([
    runSwmQuery(
      `SELECT ?p ?o WHERE { <${safeRoot}> ?p ?o } LIMIT 120`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?s ?p ?o WHERE {
  <${safeRoot}> ps:hasIndexation ?s .
  ?s ?p ?o .
} LIMIT 120`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?s ?label WHERE {
  <${safeRoot}> ps:indexationExclusion ?s .
  ?s <http://www.w3.org/2000/01/rdf-schema#label> ?label .
} LIMIT 60`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const meta = { agreementPeriod: null, retroactivePayment: null, indexation: [], indexationExclusions: [] };
  const localized = new Map();
  for (const row of managerRows) {
    const predicate = decodeBinding(row.p);
    const object = decodeBinding(row.o);
    if (!predicate) continue;
    if (predicate.endsWith("agreementPeriodFrom")) meta.agreementPeriod = { ...(meta.agreementPeriod || {}), from: object };
    else if (predicate.endsWith("agreementPeriodTo")) meta.agreementPeriod = { ...(meta.agreementPeriod || {}), to: object };
    else if (predicate.endsWith("retroactiveFrom")) meta.retroactivePayment = { ...(meta.retroactivePayment || {}), from: object };
    else if (predicate.endsWith("retroactiveTo")) meta.retroactivePayment = { ...(meta.retroactivePayment || {}), to: object };
    else if (predicate.endsWith("retroactiveNote")) {
      const lang = bindingLang(row.o) || "und";
      if (!localized.has("note")) localized.set("note", {});
      localized.get("note")[lang] = sanitizeSwmText(object, 300);
    }
  }
  if (localized.has("note")) meta.retroactivePayment = { ...(meta.retroactivePayment || {}), note: localized.get("note") };

  const indexation = new Map();
  for (const row of indexationRows) {
    const subject = decodeBinding(row.s);
    const predicate = decodeBinding(row.p);
    const object = decodeBinding(row.o);
    if (!subject || !predicate) continue;
    const idx = subject.split("#indexation/")[1];
    if (!idx) continue;
    if (!indexation.has(idx)) indexation.set(idx, {});
    const rec = indexation.get(idx);
    if (predicate === "http://purl.org/dc/terms/date") rec.effectiveDate = object;
    else if (predicate.endsWith("pilulierPct")) rec.pilulierPct = Number(object);
    else if (predicate.endsWith("clinicalPct")) rec.clinicalPct = Number(object);
    else if (predicate.endsWith("otherPct")) rec.otherPct = Number(object);
  }
  meta.indexation = [...indexation.values()].sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));

  const exclusions = new Map();
  for (const row of exclusionRows) {
    const subject = decodeBinding(row.s);
    if (!subject) continue;
    const idx = subject.split("#indexationExclusion/")[1];
    if (idx === undefined) continue;
    if (!exclusions.has(idx)) exclusions.set(idx, {});
    const lang = bindingLang(row.label) || "und";
    const value = sanitizeSwmText(decodeBinding(row.label), 300);
    if (value && !exclusions.get(idx)[lang]) exclusions.get(idx)[lang] = value;
  }
  meta.indexationExclusions = [...exclusions.values()]
    .map((v) => v.fr ?? v.en ?? Object.values(v)[0])
    .filter(Boolean);

  if (request === dkgRequest) billingIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: meta });
  return meta;
}

export async function listBillingActs({
  query = "",
  category = "",
  legalInstrument = "",
  claimability = "",
  limit = 25,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanCategory = assertNoPhi(category, "category");
  const cleanInstrument = assertNoPhi(legalInstrument, "legalInstrument");
  const cleanClaimability = assertNoPhi(claimability, "claimability");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 5000));
  const targetGraph = graphId || pharmasoinsGraphId();

  const [index, schedule] = await Promise.all([
    fetchBillingIndex({ graphId: targetGraph, language, request }),
    fetchBillingScheduleMeta({ graphId: targetGraph, request }).catch(() => null),
  ]);
  const terms = expandClinicalTerms([cleanQuery, cleanCategory, cleanInstrument, cleanClaimability].filter(Boolean));

  let acts = index.map((act) => {
    const searchable = [act.id, act.title, act.description, act.category, act.legalInstrument, act.claimability, ...(act.rules || [])].join(" ");
    if (!terms.expandedTerms.length) return { ...act, score: 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    return { ...act, score, matchedTerms };
  });

  if (cleanCategory) acts = acts.filter((act) => act.category === cleanCategory);
  if (cleanInstrument) acts = acts.filter((act) => act.legalInstrument === cleanInstrument);
  if (cleanClaimability) acts = acts.filter((act) => act.claimability === cleanClaimability);
  if (cleanQuery) acts = acts.filter((act) => act.score > 0);
  acts.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: acts.length,
    limit: safeLimit,
    offset: safeOffset,
    schedule,
    acts: acts.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getBillingAct(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const rawId = assertNoPhi(id, "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/billing\/[^#]+#act\//u, "")
    .replace(/^#act\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid billing act id");
  }
  const targetGraph = graphId || pharmasoinsGraphId();
  const resolveRows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?act WHERE {
  ?act a ps:BillingAct ;
    dcterms:identifier "${escapeSparqlString(cleanId)}" .
} LIMIT 5`,
    { graphId: targetGraph, request },
  );
  const baseUri = decodeBinding(resolveRows[0]?.act);
  if (!baseUri) return null;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}/"))
} LIMIT 1500`,
    { graphId: targetGraph, request },
  );

  const act = {
    id: cleanId,
    category: "",
    fee: { amountCad: 0, unit: "" },
    claimability: "",
    legalInstrument: "",
    billableWhen: [],
    notBillableWhen: [],
    limits: [],
    notes: [],
    rules: [],
    citations: [],
  };
  const listNodes = { billableWhen: new Map(), notBillableWhen: new Map(), limit: new Map(), note: new Map() };
  const serviceCodes = new Map();
  const ensureServiceCode = (idx) => {
    if (!serviceCodes.has(idx)) serviceCodes.set(idx, { code: "", label: {}, serviceTypes: new Map(), interventionCodes: new Map() });
    return serviceCodes.get(idx);
  };
  let found = false;

  const putListValue = (bucket, nodeUri, raw) => {
    const target = listNodes[bucket];
    if (!target) return;
    if (!target.has(nodeUri)) target.set(nodeUri, {});
    const lang = bindingLang(raw) || "und";
    const val = sanitizeSwmText(decodeBinding(raw), 600);
    if (val && !target.get(nodeUri)[lang]) target.get(nodeUri)[lang] = val;
  };

  for (const row of rows) {
    const subject = decodeBinding(row.s);
    const predicate = decodeBinding(row.p);
    if (!subject || !predicate) continue;
    if (subject === baseUri) {
      found = true;
      switch (predicate) {
        case "http://purl.org/dc/terms/identifier": break;
        case "http://purl.org/dc/terms/title": setLocalized(act, "title", row.o, language); break;
        case "http://purl.org/dc/terms/description": setLocalized(act, "description", row.o, language); break;
        case `${PHARMASOINS_ONTOLOGY}feeLabel`: setLocalized(act.fee, "label", row.o, language); break;
        case `${PHARMASOINS_ONTOLOGY}actCategory`: act.category = sanitizeSwmText(decodeBinding(row.o), 80) || act.category; break;
        case `${PHARMASOINS_ONTOLOGY}feeUnit`: act.fee.unit = sanitizeSwmText(decodeBinding(row.o), 60) || act.fee.unit; break;
        case `${PHARMASOINS_ONTOLOGY}feeAmountCad`: { const n = Number(decodeBinding(row.o)); if (Number.isFinite(n)) act.fee.amountCad = n; break; }
        case `${PHARMASOINS_ONTOLOGY}claimability`: act.claimability = sanitizeSwmText(decodeBinding(row.o), 40) || act.claimability; break;
        case `${PHARMASOINS_ONTOLOGY}legalInstrument`: act.legalInstrument = billingInstrumentId(decodeBinding(row.o)) || act.legalInstrument; break;
        case `${PHARMASOINS_ONTOLOGY}relatesToRule`: { const rule = sanitizeSwmText(decodeBinding(row.o), 40); if (rule && !act.rules.includes(rule)) act.rules.push(rule); break; }
        default: break;
      }
    } else if (subject.startsWith(`${baseUri}/`)) {
      const suffix = subject.slice(baseUri.length + 1);
      const segments = suffix.split("/");
      if (segments[0] === "serviceCode") {
        const sc = ensureServiceCode(Number(segments[1]));
        const isIdentifier = predicate === "http://purl.org/dc/terms/identifier";
        const isLabel = predicate === "http://www.w3.org/2000/01/rdf-schema#label";
        if (segments.length === 2) {
          if (isIdentifier) sc.code = sanitizeSwmText(decodeBinding(row.o), 8) || sc.code;
          else if (isLabel) {
            const lang = bindingLang(row.o) || "und";
            const val = sanitizeSwmText(decodeBinding(row.o), 300);
            if (val && !sc.label[lang]) sc.label[lang] = val;
          }
        } else if (segments[2] === "serviceType" || segments[2] === "interventionCode") {
          const target = segments[2] === "serviceType" ? sc.serviceTypes : sc.interventionCodes;
          const idx = Number(segments[3]);
          if (!target.has(idx)) target.set(idx, { code: "", label: {} });
          const entry = target.get(idx);
          if (isIdentifier) entry.code = sanitizeSwmText(decodeBinding(row.o), 8) || entry.code;
          else if (isLabel) {
            const lang = bindingLang(row.o) || "und";
            const val = sanitizeSwmText(decodeBinding(row.o), 300);
            if (val && !entry.label[lang]) entry.label[lang] = val;
          }
        }
        continue;
      }
      if (predicate !== "http://www.w3.org/2000/01/rdf-schema#label") continue;
      const bucket = segments[0];
      if (Object.prototype.hasOwnProperty.call(BILLING_LIST_PREDICATES, bucket)) putListValue(bucket, subject, row.o);
    }
  }

  if (!found) return null;

  for (const [bucket, nodes] of Object.entries(listNodes)) {
    const key = BILLING_LIST_PREDICATES[bucket];
    act[key] = [...nodes.values()].map((v) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0]).filter(Boolean);
  }

  act.serviceCodes = [...serviceCodes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, sc]) => ({
      code: sc.code,
      label: sc.label[language] ?? sc.label.fr ?? sc.label.en ?? "",
      serviceTypes: [...sc.serviceTypes.entries()].sort((a, b) => a[0] - b[0]).map(([, st]) => ({
        code: st.code,
        label: st.label[language] ?? st.label.fr ?? st.label.en ?? "",
      })),
      interventionCodes: [...sc.interventionCodes.entries()].sort((a, b) => a[0] - b[0]).map(([, ic]) => ({
        code: ic.code,
        label: ic.label[language] ?? ic.label.fr ?? ic.label.en ?? "",
      })),
    }));

  try {
    const citeRows = await runSwmQuery(
      `SELECT ?c ?authority ?title ?url ?date WHERE {
  <${escaped}> <${PHARMASOINS_ONTOLOGY}hasCitation> ?c .
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}authority> ?authority }
  OPTIONAL { ?c <http://purl.org/dc/terms/title> ?title }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}sourceDocument> ?url }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}publishedDate> ?date }
} LIMIT 40`,
      { graphId: targetGraph, request },
    );
    act.citations = citeRows.map((row) => ({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title: sanitizeSwmText(decodeBinding(row.title), 320) || "",
      url: sanitizeSwmText(decodeBinding(row.url), 500) || "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
    })).filter((c) => c.title || c.url);
  } catch {
    act.citations = [];
  }

  try {
    const itemRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?item ?pseudo ?label ?rule ?code ?type ?amount ?coverage WHERE {
  ?item ps:relatesToAct <${escaped}> ;
    ps:pseudoDin ?pseudo .
  OPTIONAL { ?item <http://www.w3.org/2000/01/rdf-schema#label> ?label }
  OPTIONAL { ?item ps:rule ?rule }
  OPTIONAL { ?item ps:serviceCode ?code }
  OPTIONAL { ?item ps:serviceType ?type }
  OPTIONAL { ?item ps:feeAmountCad ?amount }
  OPTIONAL { ?item ps:coverage ?coverage }
} LIMIT 200`,
      { graphId: targetGraph, request },
    );
    const byUri = new Map();
    for (const row of itemRows) {
      const uri = decodeBinding(row.item);
      if (!uri) continue;
      if (!byUri.has(uri)) {
        byUri.set(uri, {
          pseudoDin: sanitizeSwmText(decodeBinding(row.pseudo), 12) || "",
          rule: sanitizeSwmText(decodeBinding(row.rule), 8) || "",
          serviceCode: sanitizeSwmText(decodeBinding(row.code), 8) || "",
          serviceType: sanitizeSwmText(decodeBinding(row.type), 12) || "",
          amountCad: Number(decodeBinding(row.amount)) || 0,
          coverage: sanitizeSwmText(decodeBinding(row.coverage), 10) || "",
          label: {},
        });
      }
      const rec = byUri.get(uri);
      if (row.label) {
        const lang = bindingLang(row.label) || "und";
        const val = sanitizeSwmText(decodeBinding(row.label), 300);
        if (val && !rec.label[lang]) rec.label[lang] = val;
      }
    }
    act.billingItems = [...byUri.values()].map((item) => ({
      ...item,
      label: item.label[language] ?? item.label.fr ?? item.label.en ?? "",
    }));
  } catch {
    act.billingItems = [];
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    act: stripLoc(act),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

const ACTIVITY_LIST_PREDICATES = { condition: "conditions", exclusion: "exclusions", documentation: "documentation" };

async function fetchActivitiesIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = activitiesIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?act ?id ?title ?summary ?category ?status ?legalBasis
WHERE {
  ?act a ps:ProfessionalActivity ;
    dcterms:identifier ?id ;
    dcterms:title ?title .
  OPTIONAL { ?act dcterms:description ?summary }
  OPTIONAL { ?act ps:activityCategory ?category }
  OPTIONAL { ?act ps:activityStatus ?status }
  OPTIONAL { ?act ps:legalBasis ?legalBasis }
} LIMIT 200`,
    { graphId: targetGraph, request },
  );

  const map = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.act);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = map.get(uri);
    if (!rec) {
      rec = { id, uri, category: "", status: "", summary: "", legalBasis: "" };
      map.set(uri, rec);
    }
    setLocalized(rec, "title", row.title, language);
    setLocalized(rec, "summary", row.summary, language);
    setLocalized(rec, "legalBasis", row.legalBasis, language);
    const category = sanitizeSwmText(decodeBinding(row.category), 80);
    if (category) rec.category = category;
    const status = sanitizeSwmText(decodeBinding(row.status), 60);
    if (status) rec.status = status;
  }

  const result = [...map.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    activitiesIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function listProfessionalActivities({
  query = "",
  category = "",
  status = "",
  limit = 25,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanCategory = assertNoPhi(category, "category");
  const cleanStatus = assertNoPhi(status, "status");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 5000));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchActivitiesIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanQuery, cleanCategory, cleanStatus].filter(Boolean));

  let activities = index.map((act) => {
    const searchable = [act.id, act.title, act.summary, act.legalBasis, act.category, act.status].join(" ");
    if (!terms.expandedTerms.length) return { ...act, score: 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    return { ...act, score, matchedTerms };
  });

  if (cleanCategory) activities = activities.filter((act) => act.category === cleanCategory);
  if (cleanStatus) activities = activities.filter((act) => act.status === cleanStatus);
  if (cleanQuery) activities = activities.filter((act) => act.score > 0);
  activities.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: activities.length,
    limit: safeLimit,
    offset: safeOffset,
    activities: activities.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getProfessionalActivity(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const rawId = assertNoPhi(id, "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/activities\/[^#]+#activity\//u, "")
    .replace(/^#activity\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) throw new Error("Invalid professional activity id");

  const targetGraph = graphId || pharmasoinsGraphId();
  const resolveRows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?act WHERE {
  ?act a ps:ProfessionalActivity ;
    dcterms:identifier "${escapeSparqlString(cleanId)}" .
} LIMIT 5`,
    { graphId: targetGraph, request },
  );
  const baseUri = decodeBinding(resolveRows[0]?.act);
  if (!baseUri) return null;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}/"))
} LIMIT 1500`,
    { graphId: targetGraph, request },
  );

  const activity = {
    id: cleanId,
    category: "",
    status: "",
    conditions: [],
    exclusions: [],
    documentation: [],
    relatedProtocolIds: [],
    relatedBillingActIds: [],
    rules: [],
    citations: [],
  };
  const listNodes = { condition: new Map(), exclusion: new Map(), documentation: new Map() };
  let found = false;

  const putListValue = (bucket, nodeUri, raw) => {
    const target = listNodes[bucket];
    if (!target) return;
    if (!target.has(nodeUri)) target.set(nodeUri, {});
    const lang = bindingLang(raw) || "und";
    const val = sanitizeSwmText(decodeBinding(raw), 600);
    if (val && !target.get(nodeUri)[lang]) target.get(nodeUri)[lang] = val;
  };

  for (const row of rows) {
    const subject = decodeBinding(row.s);
    const predicate = decodeBinding(row.p);
    if (!subject || !predicate) continue;
    if (subject === baseUri) {
      found = true;
      switch (predicate) {
        case "http://purl.org/dc/terms/identifier": break;
        case "http://purl.org/dc/terms/title": setLocalized(activity, "title", row.o, language); break;
        case "http://purl.org/dc/terms/description": setLocalized(activity, "summary", row.o, language); break;
        case `${PHARMASOINS_ONTOLOGY}legalBasis`: setLocalized(activity, "legalBasis", row.o, language); break;
        case `${PHARMASOINS_ONTOLOGY}activityCategory`: activity.category = sanitizeSwmText(decodeBinding(row.o), 80) || activity.category; break;
        case `${PHARMASOINS_ONTOLOGY}activityStatus`: activity.status = sanitizeSwmText(decodeBinding(row.o), 60) || activity.status; break;
        case `${PHARMASOINS_ONTOLOGY}relatesToRule`: { const rule = sanitizeSwmText(decodeBinding(row.o), 40); if (rule && !activity.rules.includes(rule)) activity.rules.push(rule); break; }
        case `${PHARMASOINS_ONTOLOGY}relatesToProtocol`: {
          const raw = decodeBinding(row.o);
          const pid = raw?.startsWith(PROTOCOL_BASE_PREFIX) ? decodeURIComponent(raw.slice(PROTOCOL_BASE_PREFIX.length)) : "";
          if (pid && !activity.relatedProtocolIds.includes(pid)) activity.relatedProtocolIds.push(pid);
          break;
        }
        case `${PHARMASOINS_ONTOLOGY}relatesToBillingAct`: {
          const raw = decodeBinding(row.o);
          const marker = "#act/";
          const idx = raw ? raw.indexOf(marker) : -1;
          const bid = idx >= 0 ? decodeURIComponent(raw.slice(idx + marker.length)) : "";
          if (bid && !activity.relatedBillingActIds.includes(bid)) activity.relatedBillingActIds.push(bid);
          break;
        }
        default: break;
      }
    } else if (subject.startsWith(`${baseUri}/`)) {
      if (predicate !== "http://www.w3.org/2000/01/rdf-schema#label") continue;
      const suffix = subject.slice(baseUri.length + 1);
      const bucket = suffix.split("/")[0];
      if (Object.prototype.hasOwnProperty.call(ACTIVITY_LIST_PREDICATES, bucket)) putListValue(bucket, subject, row.o);
    }
  }

  if (!found) return null;

  for (const [bucket, nodes] of Object.entries(listNodes)) {
    const key = ACTIVITY_LIST_PREDICATES[bucket];
    activity[key] = [...nodes.values()].map((v) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0]).filter(Boolean);
  }

  try {
    const citeRows = await runSwmQuery(
      `SELECT ?c ?authority ?title ?url ?date WHERE {
  <${escaped}> <${PHARMASOINS_ONTOLOGY}hasCitation> ?c .
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}authority> ?authority }
  OPTIONAL { ?c <http://purl.org/dc/terms/title> ?title }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}sourceDocument> ?url }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}publishedDate> ?date }
} LIMIT 40`,
      { graphId: targetGraph, request },
    );
    activity.citations = citeRows.map((row) => ({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title: sanitizeSwmText(decodeBinding(row.title), 320) || "",
      url: sanitizeSwmText(decodeBinding(row.url), 500) || "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
    })).filter((c) => c.title || c.url);
  } catch {
    activity.citations = [];
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    activity: stripLoc(activity),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchPracticeQuestionsIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `questions:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = activitiesIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?q ?id ?question ?answer ?activity
WHERE {
  ?q a ps:PracticeQuestion ;
    dcterms:identifier ?id ;
    dcterms:title ?question .
  OPTIONAL { ?q dcterms:description ?answer }
  OPTIONAL { ?q ps:relatesToActivity ?activity }
} LIMIT 200`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.q);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = byUri.get(uri);
    if (!rec) {
      rec = { id, uri, relatedActivityIds: [] };
      byUri.set(uri, rec);
    }
    setLocalized(rec, "question", row.question, language);
    setLocalized(rec, "answer", row.answer, language);
    const activityUri = decodeBinding(row.activity);
    if (activityUri) {
      const marker = "#activity/";
      const idx = activityUri.indexOf(marker);
      const activityId = idx >= 0 ? decodeURIComponent(activityUri.slice(idx + marker.length)) : "";
      if (activityId && !rec.relatedActivityIds.includes(activityId)) rec.relatedActivityIds.push(activityId);
    }
  }

  const result = [...byUri.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    activitiesIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function listPracticeQuestions({
  query = "",
  activityId = "",
  limit = 25,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanActivity = assertNoPhi(activityId, "activityId");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 5000));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchPracticeQuestionsIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanQuery, cleanActivity].filter(Boolean));

  let questions = index.map((q) => {
    const searchable = [q.id, q.question, q.answer, ...(q.relatedActivityIds || [])].join(" ");
    if (!terms.expandedTerms.length) return { ...q, score: 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    return { ...q, score, matchedTerms };
  });

  if (cleanActivity) questions = questions.filter((q) => (q.relatedActivityIds || []).includes(cleanActivity));
  if (cleanQuery) questions = questions.filter((q) => q.score > 0);
  questions.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: questions.length,
    limit: safeLimit,
    offset: safeOffset,
    questions: questions.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getPracticeQuestion(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const rawId = assertNoPhi(id, "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/activities\/[^#]+#question\//u, "")
    .replace(/^#question\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) throw new Error("Invalid practice question id");

  const targetGraph = graphId || pharmasoinsGraphId();
  const resolveRows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?q WHERE {
  ?q a ps:PracticeQuestion ;
    dcterms:identifier "${escapeSparqlString(cleanId)}" .
} LIMIT 5`,
    { graphId: targetGraph, request },
  );
  const baseUri = decodeBinding(resolveRows[0]?.q);
  if (!baseUri) return null;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}/"))
} LIMIT 800`,
    { graphId: targetGraph, request },
  );

  const question = { id: cleanId, keyPoints: [], relatedActivityIds: [], citations: [] };
  const points = new Map();
  let found = false;

  for (const row of rows) {
    const subject = decodeBinding(row.s);
    const predicate = decodeBinding(row.p);
    if (!subject || !predicate) continue;
    if (subject === baseUri) {
      found = true;
      if (predicate === "http://purl.org/dc/terms/title") setLocalized(question, "question", row.o, language);
      else if (predicate === "http://purl.org/dc/terms/description") setLocalized(question, "answer", row.o, language);
      else if (predicate === `${PHARMASOINS_ONTOLOGY}relatesToActivity`) {
        const raw = decodeBinding(row.o);
        const marker = "#activity/";
        const idx = raw ? raw.indexOf(marker) : -1;
        const activityId = idx >= 0 ? decodeURIComponent(raw.slice(idx + marker.length)) : "";
        if (activityId && !question.relatedActivityIds.includes(activityId)) question.relatedActivityIds.push(activityId);
      }
    } else if (subject.startsWith(`${baseUri}/keyPoint/`)) {
      if (predicate !== "http://www.w3.org/2000/01/rdf-schema#label") continue;
      if (!points.has(subject)) points.set(subject, {});
      const lang = bindingLang(row.o) || "und";
      const val = sanitizeSwmText(decodeBinding(row.o), 500);
      if (val && !points.get(subject)[lang]) points.get(subject)[lang] = val;
    }
  }

  if (!found) return null;
  question.keyPoints = [...points.values()].map((v) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0]).filter(Boolean);

  try {
    const citeRows = await runSwmQuery(
      `SELECT ?c ?authority ?title ?url ?date WHERE {
  <${escaped}> <${PHARMASOINS_ONTOLOGY}hasCitation> ?c .
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}authority> ?authority }
  OPTIONAL { ?c <http://purl.org/dc/terms/title> ?title }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}sourceDocument> ?url }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}publishedDate> ?date }
} LIMIT 20`,
      { graphId: targetGraph, request },
    );
    question.citations = citeRows.map((row) => ({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title: sanitizeSwmText(decodeBinding(row.title), 320) || "",
      url: sanitizeSwmText(decodeBinding(row.url), 500) || "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
    })).filter((c) => c.title || c.url);
  } catch {
    question.citations = [];
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    question: stripLoc(question),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchAllBillingItems({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `items:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = billingIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }
  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?item ?pseudo ?label ?rule ?code ?type ?amount ?coverage ?act WHERE {
  ?item a ps:BillingItem ;
    ps:pseudoDin ?pseudo .
  OPTIONAL { ?item <http://www.w3.org/2000/01/rdf-schema#label> ?label }
  OPTIONAL { ?item ps:rule ?rule }
  OPTIONAL { ?item ps:serviceCode ?code }
  OPTIONAL { ?item ps:serviceType ?type }
  OPTIONAL { ?item ps:feeAmountCad ?amount }
  OPTIONAL { ?item ps:coverage ?coverage }
  OPTIONAL { ?item ps:relatesToAct ?act }
} LIMIT 500`,
    { graphId: targetGraph, request },
  );
  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.item);
    if (!uri) continue;
    if (!byUri.has(uri)) {
      byUri.set(uri, {
        pseudoDin: sanitizeSwmText(decodeBinding(row.pseudo), 12) || "",
        rule: sanitizeSwmText(decodeBinding(row.rule), 8) || "",
        serviceCode: sanitizeSwmText(decodeBinding(row.code), 8) || "",
        serviceType: sanitizeSwmText(decodeBinding(row.type), 12) || "",
        amountCad: Number(decodeBinding(row.amount)) || 0,
        coverage: sanitizeSwmText(decodeBinding(row.coverage), 10) || "",
        relatedActId: "",
        label: {},
      });
    }
    const rec = byUri.get(uri);
    const actUri = decodeBinding(row.act);
    if (actUri) {
      const marker = "#act/";
      const idx = actUri.indexOf(marker);
      if (idx >= 0) rec.relatedActId = decodeURIComponent(actUri.slice(idx + marker.length));
    }
    if (row.label) {
      const lang = bindingLang(row.label) || "und";
      const val = sanitizeSwmText(decodeBinding(row.label), 300);
      if (val && !rec.label[lang]) rec.label[lang] = val;
    }
  }
  const result = [...byUri.values()].map((item) => ({
    ...item,
    label: item.label[language] ?? item.label.fr ?? item.label.en ?? "",
  }));
  if (request === dkgRequest && result.length > 0) {
    billingIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function lookupBillingCode({
  pseudoDin = "",
  query = "",
  limit = 25,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanPseudo = assertNoPhi(String(pseudoDin || "").trim(), "pseudoDin");
  const cleanQuery = assertNoPhi(String(query || "").trim(), "query");
  if (cleanPseudo && !/^\d{5,10}$/u.test(cleanPseudo)) throw new Error("Invalid pseudo-DIN");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const targetGraph = graphId || pharmasoinsGraphId();

  const items = await fetchAllBillingItems({ graphId: targetGraph, language, request });
  let matches = items;
  if (cleanPseudo) {
    const normalized = cleanPseudo.padStart(8, "0");
    matches = items.filter((item) => item.pseudoDin === normalized || item.pseudoDin === cleanPseudo);
  } else if (cleanQuery) {
    const terms = normalizeClinicalText(cleanQuery).split(/\s+/u).filter((w) => w.length >= 2);
    matches = items
      .map((item) => {
        const haystack = normalizeClinicalText([item.pseudoDin, item.label, item.rule, item.serviceCode, item.serviceType, item.relatedActId].join(" "));
        const hits = terms.filter((term) => haystack.includes(term)).length;
        return { item, hits };
      })
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || a.item.pseudoDin.localeCompare(b.item.pseudoDin))
      .map((entry) => entry.item);
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: matches.length,
    items: matches.slice(0, safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

function isEvidenceStale(retrievedAt, ttlDays) {
  if (typeof retrievedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(retrievedAt)) return false;
  const ttl = Number(ttlDays);
  if (!Number.isFinite(ttl) || ttl <= 0) return false;
  const parsed = Date.parse(`${retrievedAt}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  return (Date.now() - parsed) > ttl * 86_400_000;
}

async function fetchClinicalEvidenceIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `evidence:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = evidenceIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?item ?id ?sourceId ?sourceType ?scope ?publishedDate ?retrievedAt ?ttlDays ?licence ?sourceQuote
WHERE {
  ?item a ps:ClinicalEvidenceItem ;
    dcterms:identifier ?id .
  OPTIONAL { ?item ps:sourceId ?sourceId }
  OPTIONAL { ?item ps:sourceType ?sourceType }
  OPTIONAL { ?item ps:clinicalScope ?scope }
  OPTIONAL { ?item ps:publishedDate ?publishedDate }
  OPTIONAL { ?item ps:retrievedAt ?retrievedAt }
  OPTIONAL { ?item ps:ttlDays ?ttlDays }
  OPTIONAL { ?item ps:licence ?licence }
  OPTIONAL { ?item ps:sourceQuote ?sourceQuote }
} LIMIT 1000`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.item);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = byUri.get(uri);
    if (!rec) {
      const ttlRaw = Number(decodeBinding(row.ttlDays));
      const retrievedAt = sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "";
      const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : 180;
      rec = {
        id,
        uri,
        sourceId: sanitizeSwmText(decodeBinding(row.sourceId), 120) || "",
        sourceType: sanitizeSwmText(decodeBinding(row.sourceType), 80) || "",
        clinicalScope: sanitizeSwmText(decodeBinding(row.scope), 80) || "",
        publishedDate: sanitizeSwmText(decodeBinding(row.publishedDate), 20) || "",
        retrievedAt,
        ttlDays,
        stale: isEvidenceStale(retrievedAt, ttlDays),
        licence: sanitizeSwmText(decodeBinding(row.licence), 140) || "",
        ...(row.sourceQuote ? { sourceQuote: sanitizeSwmText(decodeBinding(row.sourceQuote), 240) || "" } : {}),
        conditions: [],
        medications: [],
        relatedProtocolIds: [],
        relatedBillingActIds: [],
      };
      byUri.set(uri, rec);
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?item ?pred ?val WHERE {
  ?item a ps:ClinicalEvidenceItem ;
    ?pred ?val .
  VALUES ?pred { dcterms:title dcterms:description ps:conditionTag ps:medicationInn ps:relatedProtocolId ps:relatedBillingActId }
} LIMIT 5000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.item));
      const pred = decodeBinding(row.pred);
      if (!rec || !pred) continue;
      if (pred === "http://purl.org/dc/terms/title") {
        setLocalized(rec, "title", row.val, language);
        continue;
      }
      if (pred === "http://purl.org/dc/terms/description") {
        setLocalized(rec, "summary", row.val, language);
        continue;
      }
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}conditionTag` && !rec.conditions.includes(val)) rec.conditions.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}medicationInn` && !rec.medications.includes(val)) rec.medications.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedProtocolId` && !rec.relatedProtocolIds.includes(val)) rec.relatedProtocolIds.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedBillingActId` && !rec.relatedBillingActIds.includes(val)) rec.relatedBillingActIds.push(val);
    }
  }

  const result = [...byUri.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    evidenceIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function listClinicalEvidence({
  query = "",
  sourceId = "",
  clinicalScope = "",
  condition = "",
  medication = "",
  billingActId = "",
  limit = 25,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanSource = assertNoPhi(sourceId, "sourceId");
  const cleanScope = assertNoPhi(clinicalScope, "clinicalScope");
  const cleanCondition = assertNoPhi(condition, "condition");
  const cleanMedication = assertNoPhi(medication, "medication");
  const cleanActId = assertNoPhi(billingActId, "billingActId");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 5000));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchClinicalEvidenceIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanQuery, cleanCondition, cleanMedication].filter(Boolean));
  const condNorm = normalizeClinicalText(cleanCondition);
  const medNorm = normalizeClinicalText(cleanMedication);

  let items = index.filter((item) => {
    if (cleanSource && item.sourceId !== cleanSource) return false;
    if (cleanScope && item.clinicalScope !== cleanScope) return false;
    if (cleanActId && !(item.relatedBillingActIds || []).includes(cleanActId)) return false;
    if (condNorm) {
      const hay = normalizeClinicalText([item.title, item.summary, ...(item.conditions || [])].join(" "));
      if (!hay.includes(condNorm)) return false;
    }
    if (medNorm) {
      const hay = normalizeClinicalText([item.title, item.summary, ...(item.medications || [])].join(" "));
      if (!hay.includes(medNorm)) return false;
    }
    return true;
  }).map((item) => {
    const searchable = [
      item.id,
      item.sourceId,
      item.clinicalScope,
      item.title,
      item.summary,
      ...(item.conditions || []),
      ...(item.medications || []),
      ...(item.relatedProtocolIds || []),
      ...(item.relatedBillingActIds || []),
    ].join(" ");
    if (!terms.expandedTerms.length) return { ...item, score: 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    return { ...item, score, matchedTerms };
  });

  if (cleanQuery || cleanCondition || cleanMedication) {
    items = items.filter((item) => item.score > 0);
  }
  items.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: items.length,
    limit: safeLimit,
    offset: safeOffset,
    items: items.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function getClinicalEvidence(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const rawId = assertNoPhi(id, "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/evidence\/[^#]+#item\//u, "")
    .replace(/^#item\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) throw new Error("Invalid clinical evidence id");

  const targetGraph = graphId || pharmasoinsGraphId();
  const resolveRows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?item WHERE {
  ?item a ps:ClinicalEvidenceItem ;
    dcterms:identifier "${escapeSparqlString(cleanId)}" .
} LIMIT 5`,
    { graphId: targetGraph, request },
  );
  const baseUri = decodeBinding(resolveRows[0]?.item);
  if (!baseUri) return null;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}/takeaway/"))
} LIMIT 800`,
    { graphId: targetGraph, request },
  );

  const item = {
    id: cleanId,
    sourceId: "",
    sourceType: "",
    clinicalScope: "",
    clinicalTakeaways: [],
    conditions: [],
    medications: [],
    relatedProtocolIds: [],
    relatedBillingActIds: [],
    publishedDate: "",
    retrievedAt: "",
    ttlDays: 180,
    stale: false,
    licence: "",
    citations: [],
  };
  const takeaways = new Map();
  let found = false;

  for (const row of rows) {
    const subject = decodeBinding(row.s);
    const predicate = decodeBinding(row.p);
    if (!subject || !predicate) continue;
    if (subject === baseUri) {
      found = true;
      switch (predicate) {
        case "http://purl.org/dc/terms/title": setLocalized(item, "title", row.o, language); break;
        case "http://purl.org/dc/terms/description": setLocalized(item, "summary", row.o, language); break;
        case `${PHARMASOINS_ONTOLOGY}sourceId`: item.sourceId = sanitizeSwmText(decodeBinding(row.o), 120) || item.sourceId; break;
        case `${PHARMASOINS_ONTOLOGY}sourceType`: item.sourceType = sanitizeSwmText(decodeBinding(row.o), 80) || item.sourceType; break;
        case `${PHARMASOINS_ONTOLOGY}clinicalScope`: item.clinicalScope = sanitizeSwmText(decodeBinding(row.o), 80) || item.clinicalScope; break;
        case `${PHARMASOINS_ONTOLOGY}conditionTag`: { const v = sanitizeSwmText(decodeBinding(row.o), 100); if (v && !item.conditions.includes(v)) item.conditions.push(v); break; }
        case `${PHARMASOINS_ONTOLOGY}medicationInn`: { const v = sanitizeSwmText(decodeBinding(row.o), 100); if (v && !item.medications.includes(v)) item.medications.push(v); break; }
        case `${PHARMASOINS_ONTOLOGY}relatedProtocolId`: { const v = sanitizeSwmText(decodeBinding(row.o), 120); if (v && !item.relatedProtocolIds.includes(v)) item.relatedProtocolIds.push(v); break; }
        case `${PHARMASOINS_ONTOLOGY}relatedBillingActId`: { const v = sanitizeSwmText(decodeBinding(row.o), 120); if (v && !item.relatedBillingActIds.includes(v)) item.relatedBillingActIds.push(v); break; }
        case `${PHARMASOINS_ONTOLOGY}publishedDate`: item.publishedDate = sanitizeSwmText(decodeBinding(row.o), 20) || item.publishedDate; break;
        case `${PHARMASOINS_ONTOLOGY}retrievedAt`: item.retrievedAt = sanitizeSwmText(decodeBinding(row.o), 20) || item.retrievedAt; break;
        case `${PHARMASOINS_ONTOLOGY}ttlDays`: { const n = Number(decodeBinding(row.o)); if (Number.isFinite(n) && n > 0) item.ttlDays = n; break; }
        case `${PHARMASOINS_ONTOLOGY}licence`: item.licence = sanitizeSwmText(decodeBinding(row.o), 140) || item.licence; break;
        case `${PHARMASOINS_ONTOLOGY}sourceQuote`: item.sourceQuote = sanitizeSwmText(decodeBinding(row.o), 240) || item.sourceQuote; break;
        default: break;
      }
    } else if (subject.startsWith(`${baseUri}/takeaway/`)) {
      if (predicate !== "http://www.w3.org/2000/01/rdf-schema#label") continue;
      if (!takeaways.has(subject)) takeaways.set(subject, {});
      const lang = bindingLang(row.o) || "und";
      const val = sanitizeSwmText(decodeBinding(row.o), 550);
      if (val && !takeaways.get(subject)[lang]) takeaways.get(subject)[lang] = val;
    }
  }

  if (!found) return null;
  item.stale = isEvidenceStale(item.retrievedAt, item.ttlDays);
  const sortedTakeaways = [...takeaways.entries()].sort((a, b) => {
    const ai = Number(a[0].split("/").pop());
    const bi = Number(b[0].split("/").pop());
    return (Number.isFinite(ai) && Number.isFinite(bi)) ? ai - bi : a[0].localeCompare(b[0]);
  });
  item.clinicalTakeaways = sortedTakeaways
    .map(([, v]) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0])
    .filter(Boolean);

  try {
    const citeRows = await runSwmQuery(
      `SELECT ?c ?authority ?title ?url ?date ?pmid ?doi WHERE {
  <${escaped}> <${PHARMASOINS_ONTOLOGY}hasCitation> ?c .
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}authority> ?authority }
  OPTIONAL { ?c <http://purl.org/dc/terms/title> ?title }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}sourceDocument> ?url }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}publishedDate> ?date }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}pmid> ?pmid }
  OPTIONAL { ?c <${PHARMASOINS_ONTOLOGY}doi> ?doi }
} LIMIT 20`,
      { graphId: targetGraph, request },
    );
    item.citations = citeRows.map((row) => {
      const url = sanitizeSwmText(decodeBinding(row.url), 500) || "";
      const pmid = sanitizeSwmText(decodeBinding(row.pmid), 20);
      const doi = sanitizeSwmText(decodeBinding(row.doi), 120);
      return {
        authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
        title: sanitizeSwmText(decodeBinding(row.title), 320) || "",
        url: isSafePublicHttpsUrl(url) ? url : "",
        publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
        ...(pmid ? { pmid } : {}),
        ...(doi ? { doi } : {}),
      };
    }).filter((c) => c.title || c.url);
  } catch {
    item.citations = [];
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    item: stripLoc(item),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchDrugReferenceIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `drugref:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = drugRefIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?entry ?id ?retrievedAt
WHERE {
  ?entry a ps:DrugReferenceEntry ;
    dcterms:identifier ?id .
  OPTIONAL { ?entry ps:retrievedAt ?retrievedAt }
} LIMIT 500`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.entry);
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = byUri.get(uri);
    if (!rec) {
      rec = {
        id,
        uri,
        bill67Scope: [],
        dpdSampleDins: [],
        relatedProtocolIds: [],
        relatedBillingActIds: [],
        retrievedAt: sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "",
      };
      byUri.set(uri, rec);
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?entry ?pred ?val WHERE {
  ?entry a ps:DrugReferenceEntry ;
    ?pred ?val .
  VALUES ?pred { ps:inn ps:therapeuticClass ps:boxedWarnings ps:renalHepaticDosing ps:pregnancyLactation ps:bill67Scope ps:dpdDin ps:relatedProtocolId ps:relatedBillingActId }
} LIMIT 8000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.entry));
      const pred = decodeBinding(row.pred);
      if (!rec || !pred) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}inn`) { setLocalized(rec, "inn", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}therapeuticClass`) { setLocalized(rec, "therapeuticClass", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}boxedWarnings`) { setLocalized(rec, "boxedWarnings", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}renalHepaticDosing`) { setLocalized(rec, "renalHepaticDosing", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}pregnancyLactation`) { setLocalized(rec, "pregnancyLactation", row.val, language); continue; }
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}bill67Scope` && !rec.bill67Scope.includes(val)) rec.bill67Scope.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}dpdDin` && !rec.dpdSampleDins.includes(val)) rec.dpdSampleDins.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedProtocolId` && !rec.relatedProtocolIds.includes(val)) rec.relatedProtocolIds.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedBillingActId` && !rec.relatedBillingActIds.includes(val)) rec.relatedBillingActIds.push(val);
    }
  }

  const result = [...byUri.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    drugRefIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

async function hydrateDrugReferenceEntries(entries, { graphId, language = "fr", request = dkgRequest } = {}) {
  if (!entries.length) return [];
  const targetGraph = graphId || pharmasoinsGraphId();
  const uris = entries.map((e) => e.uri).filter(Boolean);
  if (!uris.length) return entries;
  const valuesClause = uris.map((u) => `<${escapeSparqlString(u)}>`).join(" ");

  const [ciKiRows, citeRows] = await Promise.all([
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?entry ?pred ?node ?label WHERE {
  VALUES ?entry { ${valuesClause} }
  VALUES ?pred { ps:contraindication ps:keyInteraction }
  ?entry ?pred ?node .
  ?node rdfs:label ?label .
} LIMIT 1500`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?entry ?c ?authority ?title ?url ?date ?jurisdiction WHERE {
  VALUES ?entry { ${valuesClause} }
  ?entry ps:hasCitation ?c .
  OPTIONAL { ?c ps:authority ?authority }
  OPTIONAL { ?c dcterms:title ?title }
  OPTIONAL { ?c ps:sourceDocument ?url }
  OPTIONAL { ?c ps:publishedDate ?date }
  OPTIONAL { ?c ps:sourceJurisdiction ?jurisdiction }
} LIMIT 500`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const byEntry = new Map(entries.map((e) => [e.uri, {
    ...e,
    contraindications: [],
    keyInteractions: [],
    citations: [],
    _ciNodes: new Map(),
    _kiNodes: new Map(),
  }]));

  for (const row of ciKiRows) {
    const rec = byEntry.get(decodeBinding(row.entry));
    const pred = decodeBinding(row.pred);
    const node = decodeBinding(row.node);
    const val = sanitizeSwmText(decodeBinding(row.label), 450);
    if (!rec || !pred || !node || !val) continue;
    const map = pred === `${PHARMASOINS_ONTOLOGY}contraindication` ? rec._ciNodes : rec._kiNodes;
    if (!map.has(node)) map.set(node, {});
    const lang = bindingLang(row.label) || "und";
    if (!map.get(node)[lang]) map.get(node)[lang] = val;
  }

  for (const row of citeRows) {
    const rec = byEntry.get(decodeBinding(row.entry));
    if (!rec) continue;
    const url = sanitizeSwmText(decodeBinding(row.url), 500) || "";
    const title = sanitizeSwmText(decodeBinding(row.title), 320) || "";
    if (!title && !url) continue;
    const sourceJurisdiction = sanitizeSwmText(decodeBinding(row.jurisdiction), 10);
    rec.citations.push({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title,
      url: isSafePublicHttpsUrl(url) ? url : "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
      ...(sourceJurisdiction ? { sourceJurisdiction } : {}),
    });
  }

  const pickList = (nodeMap) => [...nodeMap.entries()]
    .sort((a, b) => {
      const ai = Number(a[0].split("/").pop());
      const bi = Number(b[0].split("/").pop());
      return (Number.isFinite(ai) && Number.isFinite(bi)) ? ai - bi : a[0].localeCompare(b[0]);
    })
    .map(([, v]) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0])
    .filter(Boolean);

  return entries.map((e) => {
    const rec = byEntry.get(e.uri);
    const { _ciNodes, _kiNodes, ...clean } = rec;
    clean.contraindications = pickList(_ciNodes);
    clean.keyInteractions = pickList(_kiNodes);
    return clean;
  });
}

export async function lookupDrugReference({
  id = "",
  inn = "",
  query = "",
  protocolId = "",
  limit = 10,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const rawId = assertNoPhi(String(id || "").trim(), "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/drug-ref\/[^#]+#drug\//u, "")
    .replace(/^#drug\//u, "");
  if (cleanId && !SAFE_PROTOCOL_ID.test(cleanId)) throw new Error("Invalid drug reference id");
  const cleanInn = assertNoPhi(String(inn || "").trim(), "inn");
  const cleanQuery = assertNoPhi(String(query || "").trim(), "query");
  const cleanProto = assertNoPhi(String(protocolId || "").trim(), "protocolId");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 50));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchDrugReferenceIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanInn, cleanQuery].filter(Boolean));
  const innNorm = normalizeClinicalText(cleanInn || cleanQuery);

  let matches = index.filter((entry) => {
    if (cleanId && entry.id !== cleanId) return false;
    if (cleanProto && !(entry.relatedProtocolIds || []).includes(cleanProto) && !(entry.bill67Scope || []).includes(cleanProto)) return false;
    return true;
  }).map((entry) => {
    const searchable = [
      entry.id,
      entry.inn,
      entry.therapeuticClass,
      ...(entry.bill67Scope || []),
      ...(entry.dpdSampleDins || []),
      ...(entry.relatedProtocolIds || []),
      entry.boxedWarnings,
      entry.renalHepaticDosing,
      entry.pregnancyLactation,
    ].filter(Boolean).join(" ");
    if (!terms.expandedTerms.length) return { ...entry, score: 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    const exactInn = innNorm && normalizeClinicalText(entry.inn || entry.id) === innNorm ? 12 : 0;
    return { ...entry, score: score + exactInn, matchedTerms };
  });

  if (cleanInn || cleanQuery) {
    matches = matches.filter((m) => m.score > 0);
  }
  matches.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const hydrated = await hydrateDrugReferenceEntries(matches.slice(0, safeLimit), { graphId: targetGraph, language, request });
  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: matches.length,
    limit: safeLimit,
    items: hydrated,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchTravelDestinationIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `traveldest:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = travelDestIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?dest ?id ?iso2 ?region ?popular ?malariaRisk ?diarrheaRisk ?retrievedAt ?ttlDays
WHERE {
  ?dest a ps:TravelDestination ;
    dcterms:identifier ?id ;
    ps:iso2 ?iso2 .
  OPTIONAL { ?dest ps:region ?region }
  OPTIONAL { ?dest ps:popularQuebecDestination ?popular }
  OPTIONAL { ?dest ps:malariaRisk ?malariaRisk }
  OPTIONAL { ?dest ps:travelersDiarrheaRisk ?diarrheaRisk }
  OPTIONAL { ?dest ps:retrievedAt ?retrievedAt }
  OPTIONAL { ?dest ps:ttlDays ?ttlDays }
} LIMIT 300`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.dest);
    const id = sanitizeSwmText(decodeBinding(row.id), 120);
    const iso2 = sanitizeSwmText(decodeBinding(row.iso2), 8);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = byUri.get(uri);
    if (!rec) {
      const ttlRaw = Number(decodeBinding(row.ttlDays));
      const retrievedAt = sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "";
      const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : 180;
      rec = {
        id,
        iso2: (iso2 || "").toUpperCase(),
        uri,
        region: sanitizeSwmText(decodeBinding(row.region), 80) || "",
        popularQuebecDestination: decodeBinding(row.popular) === "true",
        malariaRisk: sanitizeSwmText(decodeBinding(row.malariaRisk), 40) || "none",
        travelersDiarrheaRisk: sanitizeSwmText(decodeBinding(row.diarrheaRisk), 40) || "moderate",
        yellowFeverRequirement: null,
        malariaProphylaxisGuidance: null,
        altitudeRisk: null,
        recommendedVaccines: [],
        requiredVaccines: [],
        vectorBorneRisks: [],
        relatedProtocolIds: [],
        relatedBillingActIds: [],
        retrievedAt,
        ttlDays,
        stale: isEvidenceStale(retrievedAt, ttlDays),
      };
      byUri.set(uri, rec);
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?dest ?pred ?val WHERE {
  ?dest a ps:TravelDestination ;
    ?pred ?val .
  VALUES ?pred { ps:countryName ps:yellowFeverRequirement ps:malariaProphylaxisGuidance ps:altitudeRisk ps:recommendedVaccine ps:requiredVaccine ps:vectorBorneRisk ps:relatedProtocolId ps:relatedBillingActId ps:sourceQuote }
} LIMIT 4000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.dest));
      const pred = decodeBinding(row.pred);
      if (!rec || !pred) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}countryName`) { setLocalized(rec, "name", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}yellowFeverRequirement`) { setLocalized(rec, "yellowFeverRequirement", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}malariaProphylaxisGuidance`) { setLocalized(rec, "malariaProphylaxisGuidance", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}altitudeRisk`) { setLocalized(rec, "altitudeRisk", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}sourceQuote`) {
        const q = sanitizeSwmText(decodeBinding(row.val), 240);
        if (q) rec.sourceQuote = q;
        continue;
      }
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}recommendedVaccine` && !rec.recommendedVaccines.includes(val)) rec.recommendedVaccines.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}requiredVaccine` && !rec.requiredVaccines.includes(val)) rec.requiredVaccines.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}vectorBorneRisk` && !rec.vectorBorneRisks.includes(val)) rec.vectorBorneRisks.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedProtocolId` && !rec.relatedProtocolIds.includes(val)) rec.relatedProtocolIds.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedBillingActId` && !rec.relatedBillingActIds.includes(val)) rec.relatedBillingActIds.push(val);
    }
  }

  const result = [...byUri.values()].map(stripLoc);
  if (request === dkgRequest && result.length > 0) {
    travelDestIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

async function hydrateTravelDestinations(entries, { graphId, language = "fr", request = dkgRequest } = {}) {
  if (!entries.length) return [];
  const targetGraph = graphId || pharmasoinsGraphId();
  const uris = entries.map((e) => e.uri).filter(Boolean);
  if (!uris.length) return entries;
  const valuesClause = uris.map((u) => `<${escapeSparqlString(u)}>`).join(" ");

  const [noteRows, citeRows] = await Promise.all([
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?dest ?node ?label WHERE {
  VALUES ?dest { ${valuesClause} }
  ?dest ps:clinicalNote ?node .
  ?node rdfs:label ?label .
} LIMIT 1200`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?dest ?c ?authority ?title ?url ?date ?jurisdiction WHERE {
  VALUES ?dest { ${valuesClause} }
  ?dest ps:hasCitation ?c .
  OPTIONAL { ?c ps:authority ?authority }
  OPTIONAL { ?c dcterms:title ?title }
  OPTIONAL { ?c ps:sourceDocument ?url }
  OPTIONAL { ?c ps:publishedDate ?date }
  OPTIONAL { ?c ps:sourceJurisdiction ?jurisdiction }
} LIMIT 500`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const byDest = new Map(entries.map((e) => [e.uri, {
    ...e,
    keyClinicalNotes: [],
    citations: [],
    _noteNodes: new Map(),
  }]));

  for (const row of noteRows) {
    const rec = byDest.get(decodeBinding(row.dest));
    const node = decodeBinding(row.node);
    const val = sanitizeSwmText(decodeBinding(row.label), 500);
    if (!rec || !node || !val) continue;
    if (!rec._noteNodes.has(node)) rec._noteNodes.set(node, {});
    const lang = bindingLang(row.label) || "und";
    if (!rec._noteNodes.get(node)[lang]) rec._noteNodes.get(node)[lang] = val;
  }

  for (const row of citeRows) {
    const rec = byDest.get(decodeBinding(row.dest));
    if (!rec) continue;
    const url = sanitizeSwmText(decodeBinding(row.url), 500) || "";
    const title = sanitizeSwmText(decodeBinding(row.title), 320) || "";
    if (!title && !url) continue;
    const sourceJurisdiction = sanitizeSwmText(decodeBinding(row.jurisdiction), 10);
    rec.citations.push({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title,
      url: isSafePublicHttpsUrl(url) ? url : "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
      ...(sourceJurisdiction ? { sourceJurisdiction } : {}),
    });
  }

  return entries.map((e) => {
    const rec = byDest.get(e.uri);
    const { _noteNodes, ...clean } = rec;
    clean.keyClinicalNotes = [..._noteNodes.entries()]
      .sort((a, b) => {
        const ai = Number(a[0].split("/").pop());
        const bi = Number(b[0].split("/").pop());
        return (Number.isFinite(ai) && Number.isFinite(bi)) ? ai - bi : a[0].localeCompare(b[0]);
      })
      .map(([, v]) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0])
      .filter(Boolean);
    return clean;
  });
}

export async function lookupTravelDestination({
  iso2 = "",
  country = "",
  query = "",
  malariaRisk = "",
  yellowFeverRequired,
  popularOnly = false,
  limit = 10,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanIso2 = assertNoPhi(String(iso2 || "").trim(), "iso2").toUpperCase();
  if (cleanIso2 && !/^[A-Z]{2}$/u.test(cleanIso2)) {
    throw new Error("Invalid iso2 country code");
  }
  const cleanCountry = assertNoPhi(String(country || "").trim(), "country");
  const cleanQuery = assertNoPhi(String(query || "").trim(), "query");
  const cleanMalaria = assertNoPhi(String(malariaRisk || "").trim(), "malariaRisk");
  if (cleanMalaria && !["none", "low-regional", "moderate-high"].includes(cleanMalaria)) {
    throw new Error("Invalid malariaRisk filter");
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 60));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchTravelDestinationIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanCountry, cleanQuery].filter(Boolean));
  const countryNorm = normalizeClinicalText(cleanCountry || cleanQuery);

  let matches = index.filter((dest) => {
    if (cleanIso2 && dest.iso2 !== cleanIso2) return false;
    if (cleanMalaria && dest.malariaRisk !== cleanMalaria) return false;
    if (yellowFeverRequired === true) {
      if (!(dest.requiredVaccines || []).includes("fievre-jaune")) return false;
    } else if (yellowFeverRequired === false) {
      if ((dest.requiredVaccines || []).includes("fievre-jaune")) return false;
    }
    if (popularOnly && !dest.popularQuebecDestination) return false;
    return true;
  }).map((dest) => {
    const searchable = [
      dest.id,
      dest.iso2,
      dest.name,
      dest.region,
      ...(dest.recommendedVaccines || []),
      ...(dest.requiredVaccines || []),
      ...(dest.vectorBorneRisks || []),
      dest.yellowFeverRequirement,
      dest.malariaProphylaxisGuidance,
      dest.altitudeRisk,
    ].filter(Boolean).join(" ");
    if (!terms.expandedTerms.length) return { ...dest, score: dest.popularQuebecDestination ? 2 : 1, matchedTerms: [] };
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    const exactCountry = countryNorm && (normalizeClinicalText(dest.name || dest.id) === countryNorm || normalizeClinicalText(dest.id) === countryNorm) ? 20 : 0;
    const exactIsoBoost = cleanIso2 && dest.iso2 === cleanIso2 ? 25 : 0;
    return { ...dest, score: score + exactCountry + exactIsoBoost, matchedTerms };
  });

  if (cleanCountry || cleanQuery) {
    matches = matches.filter((m) => m.score > 0);
  }
  matches.sort((a, b) => b.score - a.score || (b.popularQuebecDestination ? 1 : 0) - (a.popularQuebecDestination ? 1 : 0) || a.id.localeCompare(b.id));

  const hydrated = await hydrateTravelDestinations(matches.slice(0, safeLimit), { graphId: targetGraph, language, request });
  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: matches.length,
    limit: safeLimit,
    items: hydrated,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchPiqVaccineIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `piqvac:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = piqVaccineIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?vac ?id ?piqCode ?category ?vaccineType ?availableInCanada ?hasFree ?hasRec ?hasAuth ?piqUpdatedDate ?retrievedAt ?ttlDays
WHERE {
  ?vac a ps:PiqVaccine ;
    dcterms:identifier ?id ;
    ps:piqCode ?piqCode .
  OPTIONAL { ?vac ps:category ?category }
  OPTIONAL { ?vac ps:vaccineType ?vaccineType }
  OPTIONAL { ?vac ps:availableInCanada ?availableInCanada }
  OPTIONAL { ?vac ps:hasFreeProgram ?hasFree }
  OPTIONAL { ?vac ps:hasRecommendedProgram ?hasRec }
  OPTIONAL { ?vac ps:hasAuthorizedOnly ?hasAuth }
  OPTIONAL { ?vac ps:piqUpdatedDate ?piqUpdatedDate }
  OPTIONAL { ?vac ps:retrievedAt ?retrievedAt }
  OPTIONAL { ?vac ps:ttlDays ?ttlDays }
} LIMIT 200`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.vac);
    const id = sanitizeSwmText(decodeBinding(row.id), 120);
    const piqCode = sanitizeSwmText(decodeBinding(row.piqCode), 60);
    if (!uri || !id || !SAFE_PROTOCOL_ID.test(id)) continue;
    let rec = byUri.get(uri);
    if (!rec) {
      const ttlRaw = Number(decodeBinding(row.ttlDays));
      const retrievedAt = sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "";
      const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : 180;
      const updatedRaw = sanitizeSwmText(decodeBinding(row.piqUpdatedDate), 20) || null;
      rec = {
        id,
        piqCode: piqCode || id,
        uri,
        category: sanitizeSwmText(decodeBinding(row.category), 60) || "",
        vaccineType: sanitizeSwmText(decodeBinding(row.vaccineType), 60) || "",
        availableInCanada: decodeBinding(row.availableInCanada) !== "false",
        coverageSummary: {
          hasFree: decodeBinding(row.hasFree) === "true",
          hasRecommended: decodeBinding(row.hasRec) === "true",
          hasAuthorized: decodeBinding(row.hasAuth) === "true",
          summary: "",
        },
        commercialNames: [],
        coverageCodes: [],
        interchangeability: null,
        pregnancyLactation: null,
        relatedProtocolIds: [],
        relatedBillingActIds: [],
        piqUpdatedDate: updatedRaw,
        retrievedAt,
        ttlDays,
        stale: isEvidenceStale(retrievedAt, ttlDays),
      };
      byUri.set(uri, rec);
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?vac ?pred ?val WHERE {
  ?vac a ps:PiqVaccine ;
    ?pred ?val .
  VALUES ?pred { ps:vaccineName ps:coverageSummary ps:commercialName ps:coverageCode ps:interchangeability ps:pregnancyLactation ps:relatedProtocolId ps:relatedBillingActId ps:sourceQuote }
} LIMIT 4000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.vac));
      const pred = decodeBinding(row.pred);
      if (!rec || !pred) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}vaccineName`) { setLocalized(rec, "name", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}coverageSummary`) { setLocalized(rec.coverageSummary, "summary", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}interchangeability`) { setLocalized(rec, "interchangeability", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}pregnancyLactation`) { setLocalized(rec, "pregnancyLactation", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}sourceQuote`) {
        const q = sanitizeSwmText(decodeBinding(row.val), 240);
        if (q) rec.sourceQuote = q;
        continue;
      }
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}commercialName` && !rec.commercialNames.includes(val)) rec.commercialNames.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}coverageCode` && !rec.coverageCodes.includes(val)) rec.coverageCodes.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedProtocolId` && !rec.relatedProtocolIds.includes(val)) rec.relatedProtocolIds.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedBillingActId` && !rec.relatedBillingActIds.includes(val)) rec.relatedBillingActIds.push(val);
    }
  }

  const result = [...byUri.values()].map((rec) => {
    const cleaned = stripLoc(rec);
    if (cleaned.coverageSummary) {
      cleaned.coverageSummary = stripLoc(cleaned.coverageSummary);
    }
    return cleaned;
  });
  if (request === dkgRequest && result.length > 0) {
    piqVaccineIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

async function hydratePiqVaccines(entries, { graphId, language = "fr", request = dkgRequest } = {}) {
  if (!entries.length) return [];
  const targetGraph = graphId || pharmasoinsGraphId();
  const uris = entries.map((e) => e.uri).filter(Boolean);
  if (!uris.length) return entries;
  const valuesClause = uris.map((u) => `<${escapeSparqlString(u)}>`).join(" ");

  const [indRows, doseRows, listRows, citeRows] = await Promise.all([
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?vac ?ind ?pred ?val WHERE {
  VALUES ?vac { ${valuesClause} }
  ?vac ps:hasIndication ?ind .
  ?ind ?pred ?val .
  VALUES ?pred { ps:coverageCode ps:population ps:criteria }
} LIMIT 3000`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?vac ?ds ?pred ?val WHERE {
  VALUES ?vac { ${valuesClause} }
  ?vac ps:hasDosingSchedule ?ds .
  ?ds ?pred ?val .
  VALUES ?pred { ps:population ps:doses ps:route ps:schedule ps:minimumIntervals ps:booster }
} LIMIT 3000`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?vac ?listPred ?node ?label WHERE {
  VALUES ?vac { ${valuesClause} }
  VALUES ?listPred { ps:contraindication ps:precaution }
  ?vac ?listPred ?node .
  ?node rdfs:label ?label .
} LIMIT 1500`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?vac ?c ?authority ?title ?url ?date ?jurisdiction WHERE {
  VALUES ?vac { ${valuesClause} }
  ?vac ps:hasCitation ?c .
  OPTIONAL { ?c ps:authority ?authority }
  OPTIONAL { ?c dcterms:title ?title }
  OPTIONAL { ?c ps:sourceDocument ?url }
  OPTIONAL { ?c ps:publishedDate ?date }
  OPTIONAL { ?c ps:sourceJurisdiction ?jurisdiction }
} LIMIT 600`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const byVac = new Map(entries.map((e) => [e.uri, {
    ...e,
    indications: [],
    dosingSchedules: [],
    contraindications: [],
    precautions: [],
    citations: [],
    _indNodes: new Map(),
    _dsNodes: new Map(),
    _ciNodes: new Map(),
    _precNodes: new Map(),
  }]));

  const sortBySuffix = (nodeMap) => [...nodeMap.entries()].sort((a, b) => {
    const ai = Number(a[0].split("/").pop());
    const bi = Number(b[0].split("/").pop());
    return (Number.isFinite(ai) && Number.isFinite(bi)) ? ai - bi : a[0].localeCompare(b[0]);
  });

  for (const row of indRows) {
    const rec = byVac.get(decodeBinding(row.vac));
    const node = decodeBinding(row.ind);
    const pred = decodeBinding(row.pred);
    if (!rec || !node || !pred) continue;
    if (!rec._indNodes.has(node)) rec._indNodes.set(node, { code: "" });
    const target = rec._indNodes.get(node);
    if (pred === `${PHARMASOINS_ONTOLOGY}coverageCode`) {
      const code = sanitizeSwmText(decodeBinding(row.val), 8);
      if (code) target.code = code;
    } else if (pred === `${PHARMASOINS_ONTOLOGY}population`) {
      setLocalized(target, "population", row.val, language);
    } else if (pred === `${PHARMASOINS_ONTOLOGY}criteria`) {
      setLocalized(target, "criteria", row.val, language);
    }
  }

  for (const row of doseRows) {
    const rec = byVac.get(decodeBinding(row.vac));
    const node = decodeBinding(row.ds);
    const pred = decodeBinding(row.pred);
    if (!rec || !node || !pred) continue;
    if (!rec._dsNodes.has(node)) rec._dsNodes.set(node, { doses: "", route: "", minimumIntervals: null, booster: null });
    const target = rec._dsNodes.get(node);
    if (pred === `${PHARMASOINS_ONTOLOGY}doses`) {
      target.doses = sanitizeSwmText(decodeBinding(row.val), 120) || target.doses;
    } else if (pred === `${PHARMASOINS_ONTOLOGY}route`) {
      target.route = sanitizeSwmText(decodeBinding(row.val), 80) || target.route;
    } else if (pred === `${PHARMASOINS_ONTOLOGY}population`) {
      setLocalized(target, "population", row.val, language);
    } else if (pred === `${PHARMASOINS_ONTOLOGY}schedule`) {
      setLocalized(target, "schedule", row.val, language);
    } else if (pred === `${PHARMASOINS_ONTOLOGY}minimumIntervals`) {
      setLocalized(target, "minimumIntervals", row.val, language);
    } else if (pred === `${PHARMASOINS_ONTOLOGY}booster`) {
      setLocalized(target, "booster", row.val, language);
    }
  }

  for (const row of listRows) {
    const rec = byVac.get(decodeBinding(row.vac));
    const listPred = decodeBinding(row.listPred);
    const node = decodeBinding(row.node);
    const val = sanitizeSwmText(decodeBinding(row.label), 500);
    if (!rec || !listPred || !node || !val) continue;
    const map = listPred === `${PHARMASOINS_ONTOLOGY}contraindication` ? rec._ciNodes : rec._precNodes;
    if (!map.has(node)) map.set(node, {});
    const lang = bindingLang(row.label) || "und";
    if (!map.get(node)[lang]) map.get(node)[lang] = val;
  }

  for (const row of citeRows) {
    const rec = byVac.get(decodeBinding(row.vac));
    if (!rec) continue;
    const url = sanitizeSwmText(decodeBinding(row.url), 500) || "";
    const title = sanitizeSwmText(decodeBinding(row.title), 320) || "";
    if (!title && !url) continue;
    const sourceJurisdiction = sanitizeSwmText(decodeBinding(row.jurisdiction), 10);
    rec.citations.push({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title,
      url: isSafePublicHttpsUrl(url) ? url : "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
      ...(sourceJurisdiction ? { sourceJurisdiction } : {}),
    });
  }

  return entries.map((e) => {
    const rec = byVac.get(e.uri);
    const { _indNodes, _dsNodes, _ciNodes, _precNodes, ...clean } = rec;
    clean.indications = sortBySuffix(_indNodes).map(([, ind]) => stripLoc(ind));
    clean.dosingSchedules = sortBySuffix(_dsNodes).map(([, ds]) => stripLoc(ds));
    clean.contraindications = sortBySuffix(_ciNodes)
      .map(([, v]) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0])
      .filter(Boolean);
    clean.precautions = sortBySuffix(_precNodes)
      .map(([, v]) => v[language] ?? v.fr ?? v.en ?? Object.values(v)[0])
      .filter(Boolean);
    return clean;
  });
}

export async function lookupPiqVaccine({
  id = "",
  piqCode = "",
  query = "",
  coverageCode = "",
  category = "",
  freeOnly = false,
  limit = 10,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const rawId = assertNoPhi(String(id || "").trim(), "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/piq-vaccines\/[^#]+#vaccine\//u, "")
    .replace(/^#vaccine\//u, "");
  if (cleanId && !SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid PIQ vaccine id");
  }
  const cleanCode = assertNoPhi(String(piqCode || "").trim(), "piqCode");
  const cleanQuery = assertNoPhi(String(query || "").trim(), "query");
  const cleanCoverage = assertNoPhi(String(coverageCode || "").trim(), "coverageCode").toUpperCase();
  if (cleanCoverage && !["G", "R", "A"].includes(cleanCoverage)) {
    throw new Error("Invalid coverageCode filter (expected G, R, or A)");
  }
  const cleanCategory = assertNoPhi(String(category || "").trim(), "category");
  if (cleanCategory && ![
    "routine-pediatric",
    "routine-adult",
    "seasonal-respiratory",
    "travel",
    "high-risk-occupational",
    "immunoglobulin-mab",
    "diagnostic-tst",
  ].includes(cleanCategory)) {
    throw new Error("Invalid category filter");
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 60));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchPiqVaccineIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanId, cleanCode, cleanQuery].filter(Boolean));
  const codeNorm = normalizeClinicalText(cleanCode);
  const queryNorm = normalizeClinicalText(cleanQuery || cleanCode);

  let matches = index.filter((vac) => {
    if (cleanId && vac.id !== cleanId) return false;
    if (cleanCategory && vac.category !== cleanCategory) return false;
    if (cleanCoverage && !(vac.coverageCodes || []).includes(cleanCoverage)) return false;
    if (freeOnly && !vac.coverageSummary?.hasFree) return false;
    return true;
  }).map((vac) => {
    const searchable = [
      vac.id,
      vac.piqCode,
      vac.name,
      vac.category,
      vac.vaccineType,
      ...(vac.commercialNames || []),
      vac.coverageSummary?.summary,
      vac.interchangeability,
      vac.pregnancyLactation,
    ].filter(Boolean).join(" ");
    const idNorm = normalizeClinicalText(vac.id);
    const piqCodeNorm = normalizeClinicalText(vac.piqCode);
    const exactIdHit = Boolean((cleanId && vac.id === cleanId) || (queryNorm && idNorm === queryNorm));
    const exactCodeHit = Boolean((codeNorm && piqCodeNorm === codeNorm) || (queryNorm && piqCodeNorm === queryNorm));
    const exactBrandHit = Boolean(
      queryNorm && (vac.commercialNames || []).some((b) => {
        const bNorm = normalizeClinicalText(b);
        return bNorm === queryNorm || (queryNorm.length >= 4 && bNorm.includes(queryNorm));
      }),
    );
    const directHit = exactIdHit || exactCodeHit || exactBrandHit;
    if (!terms.expandedTerms.length) {
      return { ...vac, score: vac.coverageSummary?.hasFree ? 2 : 1, directHit, matchedTerms: [] };
    }
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    const exactIdBoost = exactIdHit ? 30 : 0;
    const exactCodeBoost = exactCodeHit ? 25 : 0;
    const exactBrandBoost = exactBrandHit ? 20 : 0;
    const exactNameBoost = queryNorm && normalizeClinicalText(vac.name || vac.piqCode || vac.id) === queryNorm ? 15 : 0;
    return {
      ...vac,
      score: score + exactIdBoost + exactCodeBoost + exactBrandBoost + exactNameBoost,
      directHit,
      matchedTerms,
    };
  });

  if (cleanId || cleanCode || cleanQuery) {
    matches = matches.filter((m) => m.score > 0);
    if (matches.some((m) => m.directHit)) {
      matches = matches.filter((m) => m.directHit);
    }
  }
  matches.sort((a, b) => b.score - a.score || (b.coverageSummary?.hasFree ? 1 : 0) - (a.coverageSummary?.hasFree ? 1 : 0) || a.id.localeCompare(b.id));

  const hydrated = await hydratePiqVaccines(matches.slice(0, safeLimit), { graphId: targetGraph, language, request });
  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: matches.length,
    limit: safeLimit,
    items: hydrated,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

function parseFiniteBinding(raw) {
  const txt = decodeBinding(raw);
  if (txt === undefined || txt === null || txt === "") return null;
  const num = Number(txt);
  return Number.isFinite(num) ? num : null;
}

async function fetchLabIntervalIndex({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `labint:${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = labIntervalIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?lab ?id ?analyteCode ?panel ?category ?siUnit ?convUnit ?convFactor ?critLow ?critHigh ?retrievedAt ?ttlDays
WHERE {
  ?lab a ps:LabInterval ;
    dcterms:identifier ?id ;
    ps:analyteCode ?analyteCode .
  OPTIONAL { ?lab ps:panel ?panel }
  OPTIONAL { ?lab ps:category ?category }
  OPTIONAL { ?lab ps:siUnit ?siUnit }
  OPTIONAL { ?lab ps:conventionalUnit ?convUnit }
  OPTIONAL { ?lab ps:conversionFactor ?convFactor }
  OPTIONAL { ?lab ps:criticalLow ?critLow }
  OPTIONAL { ?lab ps:criticalHigh ?critHigh }
  OPTIONAL { ?lab ps:retrievedAt ?retrievedAt }
  OPTIONAL { ?lab ps:ttlDays ?ttlDays }
} LIMIT 250`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.lab);
    const id = sanitizeSwmText(decodeBinding(row.id), 120);
    const analyteCode = sanitizeSwmText(decodeBinding(row.analyteCode), 48);
    if (!uri || !id || !analyteCode || !SAFE_PROTOCOL_ID.test(id)) continue;
    if (!byUri.has(uri)) {
      const ttlRaw = Number(decodeBinding(row.ttlDays));
      const retrievedAt = sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "";
      const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : 180;
      const siDecoded = decodeBinding(row.siUnit);
      const siUnit = typeof siDecoded === "string" ? (sanitizeSwmText(siDecoded, 32) || "") : "";
      const convUnit = sanitizeSwmText(decodeBinding(row.convUnit), 32) || null;
      const convFactor = parseFiniteBinding(row.convFactor);
      const critLow = parseFiniteBinding(row.critLow);
      const critHigh = parseFiniteBinding(row.critHigh);
      byUri.set(uri, {
        id,
        analyteCode,
        uri,
        panel: sanitizeSwmText(decodeBinding(row.panel), 40) || "",
        category: sanitizeSwmText(decodeBinding(row.category), 40) || "",
        siUnit,
        conventionalUnit: convUnit,
        conversionToConventional: convFactor !== null && convFactor > 0
          ? { factor: convFactor, formula: null }
          : null,
        criticalThresholds: (critLow !== null || critHigh !== null)
          ? { low: critLow, high: critHigh, action: null }
          : null,
        clinicalSignificance: { low: null, high: null, pharmacistRole: "" },
        samplingNotes: null,
        aliases: [],
        relatedMedications: [],
        relatedProtocolIds: [],
        retrievedAt,
        ttlDays,
        stale: isEvidenceStale(retrievedAt, ttlDays),
      });
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?lab ?pred ?val WHERE {
  ?lab a ps:LabInterval ;
    ?pred ?val .
  VALUES ?pred { ps:analyteName ps:alias ps:conversionFormula ps:criticalAction ps:pharmacistRole ps:samplingNotes ps:relatedMedication ps:relatedProtocolId }
} LIMIT 5000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.lab));
      const pred = decodeBinding(row.pred);
      if (!rec || !pred) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}analyteName`) { setLocalized(rec, "name", row.val, language); continue; }
      if (pred === `${PHARMASOINS_ONTOLOGY}conversionFormula` && rec.conversionToConventional) {
        setLocalized(rec.conversionToConventional, "formula", row.val, language);
        continue;
      }
      if (pred === `${PHARMASOINS_ONTOLOGY}criticalAction` && rec.criticalThresholds) {
        setLocalized(rec.criticalThresholds, "action", row.val, language);
        continue;
      }
      if (pred === `${PHARMASOINS_ONTOLOGY}pharmacistRole`) {
        setLocalized(rec.clinicalSignificance, "pharmacistRole", row.val, language);
        continue;
      }
      if (pred === `${PHARMASOINS_ONTOLOGY}samplingNotes`) {
        setLocalized(rec, "samplingNotes", row.val, language);
        continue;
      }
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}alias` && !rec.aliases.includes(val)) rec.aliases.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedMedication` && !rec.relatedMedications.includes(val)) rec.relatedMedications.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}relatedProtocolId` && !rec.relatedProtocolIds.includes(val)) rec.relatedProtocolIds.push(val);
    }
  }

  const result = [...byUri.values()].map((rec) => {
    const cleaned = stripLoc(rec);
    if (cleaned.conversionToConventional) {
      cleaned.conversionToConventional = stripLoc(cleaned.conversionToConventional);
    }
    if (cleaned.criticalThresholds) {
      cleaned.criticalThresholds = stripLoc(cleaned.criticalThresholds);
    }
    if (cleaned.clinicalSignificance) {
      cleaned.clinicalSignificance = stripLoc(cleaned.clinicalSignificance);
    }
    return cleaned;
  });
  if (request === dkgRequest && result.length > 0) {
    labIntervalIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

async function hydrateLabIntervals(entries, { graphId, language = "fr", request = dkgRequest } = {}) {
  if (!entries.length) return [];
  const targetGraph = graphId || pharmasoinsGraphId();
  const uris = entries.map((e) => e.uri).filter(Boolean);
  if (!uris.length) return entries;
  const valuesClause = uris.map((u) => `<${escapeSparqlString(u)}>`).join(" ");

  const [rangeRows, sigRows, citeRows] = await Promise.all([
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?lab ?rng ?pred ?val WHERE {
  VALUES ?lab { ${valuesClause} }
  ?lab ps:hasReferenceRange ?rng .
  ?rng ?pred ?val .
  VALUES ?pred { ps:population ps:sex ps:lowValue ps:highValue ps:note }
} LIMIT 3000`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?lab ?pred ?val WHERE {
  VALUES ?lab { ${valuesClause} }
  ?lab ?pred ?val .
  VALUES ?pred { ps:clinicalSignificanceLow ps:clinicalSignificanceHigh }
} LIMIT 1000`,
      { graphId: targetGraph, request },
    ).catch(() => []),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?lab ?c ?authority ?title ?url ?date WHERE {
  VALUES ?lab { ${valuesClause} }
  ?lab ps:hasCitation ?c .
  OPTIONAL { ?c ps:authority ?authority }
  OPTIONAL { ?c dcterms:title ?title }
  OPTIONAL { ?c ps:sourceDocument ?url }
  OPTIONAL { ?c ps:publishedDate ?date }
} LIMIT 800`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const byLab = new Map(entries.map((e) => [e.uri, {
    ...e,
    clinicalSignificance: { ...(e.clinicalSignificance || { low: null, high: null, pharmacistRole: "" }) },
    referenceRanges: [],
    citations: [],
    curationLabel: PHARMASOINS_CURATION_LABEL,
    _rangeNodes: new Map(),
  }]));

  const sortBySuffix = (nodeMap) => [...nodeMap.entries()].sort((a, b) => {
    const ai = Number(a[0].split("/").pop());
    const bi = Number(b[0].split("/").pop());
    return (Number.isFinite(ai) && Number.isFinite(bi)) ? ai - bi : a[0].localeCompare(b[0]);
  });

  for (const row of rangeRows) {
    const rec = byLab.get(decodeBinding(row.lab));
    const node = decodeBinding(row.rng);
    const pred = decodeBinding(row.pred);
    if (!rec || !node || !pred) continue;
    if (!rec._rangeNodes.has(node)) rec._rangeNodes.set(node, { population: "", sex: "any", low: null, high: null, note: null });
    const target = rec._rangeNodes.get(node);
    if (pred === `${PHARMASOINS_ONTOLOGY}population`) setLocalized(target, "population", row.val, language);
    else if (pred === `${PHARMASOINS_ONTOLOGY}sex`) target.sex = sanitizeSwmText(decodeBinding(row.val), 16) || "any";
    else if (pred === `${PHARMASOINS_ONTOLOGY}lowValue`) target.low = parseFiniteBinding(row.val);
    else if (pred === `${PHARMASOINS_ONTOLOGY}highValue`) target.high = parseFiniteBinding(row.val);
    else if (pred === `${PHARMASOINS_ONTOLOGY}note`) setLocalized(target, "note", row.val, language);
  }

  for (const row of sigRows) {
    const rec = byLab.get(decodeBinding(row.lab));
    const pred = decodeBinding(row.pred);
    if (!rec || !pred) continue;
    if (pred === `${PHARMASOINS_ONTOLOGY}clinicalSignificanceLow`) setLocalized(rec.clinicalSignificance, "low", row.val, language);
    else if (pred === `${PHARMASOINS_ONTOLOGY}clinicalSignificanceHigh`) setLocalized(rec.clinicalSignificance, "high", row.val, language);
  }

  for (const row of citeRows) {
    const rec = byLab.get(decodeBinding(row.lab));
    if (!rec) continue;
    const url = sanitizeSwmText(decodeBinding(row.url), 500) || "";
    const title = sanitizeSwmText(decodeBinding(row.title), 320) || "";
    if (!title && !url) continue;
    rec.citations.push({
      authority: sanitizeSwmText(decodeBinding(row.authority), 140) || "",
      title,
      url: isSafePublicHttpsUrl(url) ? url : "",
      publishedDate: sanitizeSwmText(decodeBinding(row.date), 20) || "",
    });
  }

  return entries.map((e) => {
    const rec = byLab.get(e.uri);
    const { _rangeNodes, ...clean } = rec;
    clean.clinicalSignificance = stripLoc(clean.clinicalSignificance);
    clean.referenceRanges = sortBySuffix(_rangeNodes).map(([, rng]) => stripLoc(rng));
    return clean;
  });
}

const LAB_PHI_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const LAB_PHI_PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/;

function assertNoStrictInputPhi(value, name) {
  const clean = assertNoPhi(value, name);
  if (LAB_PHI_EMAIL_RE.test(clean) || LAB_PHI_PHONE_RE.test(clean)) {
    throw new Error(`Patient-identifying information is not accepted in ${name}`);
  }
  return clean;
}

export async function lookupLabInterval({
  id = "",
  analyteCode = "",
  panel = "",
  category = "",
  query = "",
  medication = "",
  limit = 10,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const rawId = assertNoStrictInputPhi(String(id || "").trim(), "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/lab-intervals\/[^#]+#lab\//u, "")
    .replace(/^#lab\//u, "");
  if (cleanId && !SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid lab interval id");
  }
  const cleanCode = assertNoStrictInputPhi(String(analyteCode || "").trim(), "analyteCode").toLowerCase();
  if (cleanCode && !/^[a-z0-9_]{1,48}$/u.test(cleanCode)) {
    throw new Error("Invalid analyteCode filter");
  }
  const cleanPanel = assertNoStrictInputPhi(String(panel || "").trim(), "panel").toLowerCase();
  if (cleanPanel && !LAB_PANELS.has(cleanPanel)) {
    throw new Error("Invalid lab panel filter");
  }
  const cleanCategory = assertNoStrictInputPhi(String(category || "").trim(), "category").toLowerCase();
  if (cleanCategory && !LAB_CATEGORIES.has(cleanCategory)) {
    throw new Error("Invalid lab category filter");
  }
  const cleanQuery = assertNoStrictInputPhi(String(query || "").trim(), "query");
  const cleanMedication = assertNoStrictInputPhi(String(medication || "").trim(), "medication");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 60));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchLabIntervalIndex({ graphId: targetGraph, language, request });
  const terms = expandClinicalTerms([cleanId, cleanCode, cleanQuery, cleanMedication].filter(Boolean));
  const queryNorm = normalizeClinicalText(cleanQuery || cleanCode || cleanId);
  const medNorm = normalizeClinicalText(cleanMedication);

  let matches = index.filter((entry) => {
    if (cleanId && entry.id !== cleanId) return false;
    if (cleanCode && String(entry.analyteCode || "").toLowerCase() !== cleanCode) return false;
    if (cleanPanel && entry.panel !== cleanPanel) return false;
    if (cleanCategory && entry.category !== cleanCategory) return false;
    if (medNorm) {
      const medsText = normalizeClinicalText((entry.relatedMedications || []).join(" "));
      if (!medsText.includes(medNorm)) return false;
    }
    return true;
  }).map((entry) => {
    const searchable = [
      entry.id,
      entry.analyteCode,
      entry.name,
      entry.panel,
      entry.category,
      entry.siUnit,
      ...(entry.aliases || []),
      ...(entry.relatedMedications || []),
      ...(entry.relatedProtocolIds || []),
      entry.clinicalSignificance?.pharmacistRole,
      entry.samplingNotes,
    ].filter(Boolean).join(" ");
    const idNorm = normalizeClinicalText(entry.id);
    const codeNorm = normalizeClinicalText(entry.analyteCode);
    const nameNorm = normalizeClinicalText(entry.name || entry.analyteCode || entry.id);
    const exactIdHit = Boolean((cleanId && entry.id === cleanId) || (queryNorm && idNorm === queryNorm));
    const exactCodeHit = Boolean((cleanCode && codeNorm === cleanCode) || (queryNorm && codeNorm === queryNorm));
    const exactAliasHit = Boolean(
      queryNorm && (entry.aliases || []).some((a) => {
        const aNorm = normalizeClinicalText(a);
        return aNorm === queryNorm || (queryNorm.length >= 4 && aNorm.includes(queryNorm));
      }),
    );
    const directHit = exactIdHit || exactCodeHit || exactAliasHit;
    if (!terms.expandedTerms.length) {
      return { ...entry, score: entry.criticalThresholds ? 2 : 1, directHit, matchedTerms: [] };
    }
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    const boost = (exactIdHit ? 35 : 0) + (exactCodeHit ? 30 : 0) + (exactAliasHit ? 20 : 0) + (queryNorm && nameNorm.includes(queryNorm) ? 15 : 0);
    return {
      ...entry,
      score: score + boost,
      directHit,
      matchedTerms,
    };
  });

  if (cleanId || cleanCode || cleanQuery || cleanMedication) {
    matches = matches.filter((m) => m.score > 0);
    if (matches.some((m) => m.directHit)) {
      matches = matches.filter((m) => m.directHit);
    }
  }
  matches.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const hydrated = await hydrateLabIntervals(matches.slice(0, safeLimit), { graphId: targetGraph, language, request });
  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    total: matches.length,
    limit: safeLimit,
    items: hydrated,
    curationLabel: PHARMASOINS_CURATION_LABEL,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

function recallSeverityWeight(recallClass) {
  if (recallClass === "Type I") return 6;
  if (recallClass === "Type II") return 3;
  if (recallClass === "Type III") return 1;
  return 0;
}

async function fetchSafetyAlertIndex({ graphId, request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `safetyalert:${targetGraph}`;
  if (request === dkgRequest) {
    const hit = safetyAlertIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?alert ?id ?nid ?publishedAt ?alertStatus ?category ?rawCategory ?recallClass ?title ?product ?issue ?actionSummary ?organization ?url ?retrievedAt ?ttlDays
WHERE {
  ?alert a ps:SafetyAlert ;
    dcterms:identifier ?id ;
    ps:recallNid ?nid .
  OPTIONAL { ?alert ps:publishedDate ?publishedAt }
  OPTIONAL { ?alert ps:alertStatus ?alertStatus }
  OPTIONAL { ?alert ps:category ?category }
  OPTIONAL { ?alert ps:rawCategory ?rawCategory }
  OPTIONAL { ?alert ps:recallClass ?recallClass }
  OPTIONAL { ?alert dcterms:title ?title }
  OPTIONAL { ?alert ps:productName ?product }
  OPTIONAL { ?alert ps:recallIssue ?issue }
  OPTIONAL { ?alert ps:actionSummary ?actionSummary }
  OPTIONAL { ?alert ps:authority ?organization }
  OPTIONAL { ?alert ps:sourceDocument ?url }
  OPTIONAL { ?alert ps:retrievedAt ?retrievedAt }
  OPTIONAL { ?alert ps:ttlDays ?ttlDays }
} LIMIT 600`,
    { graphId: targetGraph, request },
  );

  const byUri = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.alert);
    const id = sanitizeSwmText(decodeBinding(row.id), 120);
    const nid = sanitizeSwmText(decodeBinding(row.nid), 20);
    if (!uri || !id || !nid || !SAFE_PROTOCOL_ID.test(id)) continue;
    if (!byUri.has(uri)) {
      const ttlRaw = Number(decodeBinding(row.ttlDays));
      const retrievedAt = sanitizeSwmText(decodeBinding(row.retrievedAt), 20) || "";
      const ttlDays = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : 7;
      const rawUrl = sanitizeSwmText(decodeBinding(row.url), 500) || "";
      byUri.set(uri, {
        id,
        nid,
        uri,
        publishedAt: sanitizeSwmText(decodeBinding(row.publishedAt), 20) || "",
        status: sanitizeSwmText(decodeBinding(row.alertStatus), 24) || "active",
        category: sanitizeSwmText(decodeBinding(row.category), 40) || "health-product",
        rawCategory: sanitizeSwmText(decodeBinding(row.rawCategory), 200) || "",
        recallClass: sanitizeSwmText(decodeBinding(row.recallClass), 24) || "Unknown",
        title: sanitizeSwmText(decodeBinding(row.title), 360) || id,
        product: sanitizeSwmText(decodeBinding(row.product), 360) || "",
        issue: sanitizeSwmText(decodeBinding(row.issue), 360) || "",
        actionSummary: sanitizeSwmText(decodeBinding(row.actionSummary), 800) || "",
        organization: sanitizeSwmText(decodeBinding(row.organization), 160) || "Santé Canada",
        url: isSafePublicHttpsUrl(rawUrl) ? rawUrl : "",
        matchedInns: [],
        dins: [],
        retrievedAt,
        ttlDays,
        stale: isEvidenceStale(retrievedAt, ttlDays),
        curationLabel: PHARMASOINS_CURATION_LABEL,
      });
    }
  }

  if (byUri.size > 0) {
    const tagRows = await runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?alert ?pred ?val WHERE {
  ?alert a ps:SafetyAlert ;
    ?pred ?val .
  VALUES ?pred { ps:matchedInn ps:din }
} LIMIT 4000`,
      { graphId: targetGraph, request },
    ).catch(() => []);
    for (const row of tagRows) {
      const rec = byUri.get(decodeBinding(row.alert));
      const pred = decodeBinding(row.pred);
      const val = sanitizeSwmText(decodeBinding(row.val), 120);
      if (!rec || !pred || !val) continue;
      if (pred === `${PHARMASOINS_ONTOLOGY}matchedInn` && !rec.matchedInns.includes(val)) rec.matchedInns.push(val);
      else if (pred === `${PHARMASOINS_ONTOLOGY}din` && !rec.dins.includes(val)) rec.dins.push(val);
    }
  }

  const result = [...byUri.values()].sort((a, b) => (
    b.publishedAt.localeCompare(a.publishedAt) || (Number(b.nid) - Number(a.nid))
  ));
  if (request === dkgRequest && result.length > 0) {
    safetyAlertIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function lookupSafetyAlerts({
  id = "",
  nid = "",
  query = "",
  medication = "",
  din = "",
  category = "",
  recallClass = "",
  activeOnly = true,
  limit = 15,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const rawId = assertNoStrictInputPhi(String(id || "").trim(), "id");
  const cleanId = rawId
    .replace(/^https:\/\/pharmasoins\.ca\/ka\/safety-alerts\/[^#]+#alert\//u, "")
    .replace(/^#alert\//u, "");
  if (cleanId && !SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid safety alert id");
  }
  const cleanNid = assertNoStrictInputPhi(String(nid || "").trim(), "nid");
  if (cleanNid && !/^\d{1,12}$/u.test(cleanNid)) {
    throw new Error("Invalid recall nid filter");
  }
  const cleanDin = assertNoStrictInputPhi(String(din || "").trim(), "din");
  if (cleanDin && !/^\d{8}$/u.test(cleanDin)) {
    throw new Error("Invalid DIN filter (expected 8 digits)");
  }
  const cleanCategory = assertNoStrictInputPhi(String(category || "").trim(), "category").toLowerCase();
  if (cleanCategory && !ALERT_CATEGORIES.has(cleanCategory)) {
    throw new Error("Invalid safety alert category filter");
  }
  const rawRecallClass = assertNoStrictInputPhi(String(recallClass || "").trim(), "recallClass");
  let cleanRecallClass = "";
  if (rawRecallClass) {
    const mapped = RECALL_CLASSES.get(rawRecallClass.toLowerCase());
    if (!mapped) throw new Error("Invalid recallClass filter");
    cleanRecallClass = mapped;
  }
  const cleanQuery = assertNoStrictInputPhi(String(query || "").trim(), "query");
  const cleanMedication = assertNoStrictInputPhi(String(medication || "").trim(), "medication");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 15, 60));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchSafetyAlertIndex({ graphId: targetGraph, request });
  const terms = expandClinicalTerms([cleanId, cleanNid, cleanQuery, cleanMedication, cleanDin].filter(Boolean));
  const medNorm = normalizeClinicalText(cleanMedication);

  let matches = index.filter((entry) => {
    if (cleanId && entry.id !== cleanId) return false;
    if (cleanNid && entry.nid !== cleanNid) return false;
    if (activeOnly && entry.status !== "active") return false;
    if (cleanCategory && entry.category !== cleanCategory) return false;
    if (cleanRecallClass && entry.recallClass !== cleanRecallClass) return false;
    if (cleanDin && !(entry.dins || []).includes(cleanDin)) return false;
    if (medNorm) {
      const medSearch = normalizeClinicalText([
        ...(entry.matchedInns || []),
        entry.product,
        entry.title,
      ].filter(Boolean).join(" "));
      if (!medSearch.includes(medNorm)) return false;
    }
    return true;
  }).map((entry) => {
    const searchable = [
      entry.id,
      entry.nid,
      entry.recallClass,
      entry.category,
      entry.rawCategory,
      entry.title,
      entry.product,
      entry.issue,
      entry.actionSummary,
      ...(entry.matchedInns || []),
      ...(entry.dins || []),
    ].filter(Boolean).join(" ");
    const sevBoost = recallSeverityWeight(entry.recallClass);
    const exactIdBoost = (cleanId && entry.id === cleanId) || (cleanNid && entry.nid === cleanNid) || (cleanDin && (entry.dins || []).includes(cleanDin)) ? 30 : 0;
    if (!terms.expandedTerms.length) {
      return { ...entry, score: sevBoost + exactIdBoost, matchedTerms: [] };
    }
    const { score, matchedTerms } = scoreTextMatch(searchable, terms);
    const innBoost = medNorm && (entry.matchedInns || []).some((m) => normalizeClinicalText(m).includes(medNorm)) ? 12 : 0;
    return {
      ...entry,
      score: score > 0 ? score + sevBoost + exactIdBoost + innBoost : exactIdBoost,
      matchedTerms,
    };
  });

  if (cleanId || cleanNid || cleanQuery || cleanMedication || cleanDin) {
    matches = matches.filter((m) => m.score > 0);
  }
  matches.sort((a, b) => (
    b.score - a.score
    || b.publishedAt.localeCompare(a.publishedAt)
    || (Number(b.nid) - Number(a.nid))
  ));

  const items = matches.slice(0, safeLimit).map(({ uri: _uri, score: _score, matchedTerms: _mt, ...item }) => item);
  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    language: language === "en" ? "en" : "fr",
    total: matches.length,
    limit: safeLimit,
    items,
    licence: "Open Government Licence - Canada v2.0",
    licenceUrl: "https://open.canada.ca/en/open-government-licence-canada",
    curationLabel: PHARMASOINS_CURATION_LABEL,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

const VALID_PRACTICE_NOTE_TOPICS = new Set([
  "billing-edge-case",
  "claimability-cumulation",
  "scope-of-practice",
  "clinical-triage",
  "chronic-care-pec",
  "lab-ordering",
  "documentation",
]);
const VALID_PRACTICE_NOTE_SIGNALS = new Set([
  "reported-billable",
  "reported-non-billable",
  "context-dependent",
  "clinical-scope-only",
]);
const VALID_PRACTICE_NOTE_CONSENSUS = new Set([
  "consensus",
  "mixed",
  "debated",
  "single-report",
]);

async function fetchPracticeNotesIndex({
  graphId,
  subGraphName = PRACTICE_NOTES_SUBGRAPH_NAME,
  language = "fr",
  request = dkgRequest,
} = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}|${subGraphName}|${language}`;
  if (request === dkgRequest) {
    const hit = practiceNotesIndexCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
  }

  const [rows, multiRows] = await Promise.all([
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?note ?id ?packId ?topic ?observedDate ?consensusLevel ?claimabilitySignal ?officialRuleAlignment ?evidenceTier ?verificationStatus ?curationMode WHERE {
  ?note a ps:PracticeNote ;
    dcterms:identifier ?id .
  OPTIONAL { ?note ps:packId ?packId }
  OPTIONAL { ?note ps:topic ?topic }
  OPTIONAL { ?note ps:observedDate ?observedDate }
  OPTIONAL { ?note ps:consensusLevel ?consensusLevel }
  OPTIONAL { ?note ps:claimabilitySignal ?claimabilitySignal }
  OPTIONAL { ?note ps:officialRuleAlignment ?officialRuleAlignment }
  OPTIONAL { ?note ps:evidenceTier ?evidenceTier }
  OPTIONAL { ?note ps:verificationStatus ?verificationStatus }
  OPTIONAL { ?note ps:curationMode ?curationMode }
} LIMIT 500`,
      { graphId: targetGraph, subGraphName, request },
    ),
    runSwmQuery(
      `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?note ?prop ?val WHERE {
  VALUES ?prop {
    <http://purl.org/dc/terms/title>
    <http://www.w3.org/2000/01/rdf-schema#label>
    <${PHARMASOINS_ONTOLOGY}scenario>
    <${PHARMASOINS_ONTOLOGY}practicalTakeaway>
    <${PHARMASOINS_ONTOLOGY}officialCrossCheck>
    <${PHARMASOINS_ONTOLOGY}caveat>
    <${PHARMASOINS_ONTOLOGY}billingRule>
    <${PHARMASOINS_ONTOLOGY}relatedBillingActId>
    <${PHARMASOINS_ONTOLOGY}relatedActivityId>
    <${PHARMASOINS_ONTOLOGY}relatedDecisionTreeId>
    <${PHARMASOINS_ONTOLOGY}relatedProtocolId>
    <${PHARMASOINS_ONTOLOGY}relatedGuidelineId>
    <${PHARMASOINS_ONTOLOGY}condition>
    <${PHARMASOINS_ONTOLOGY}medicationInn>
    <${PHARMASOINS_ONTOLOGY}keyword>
  }
  ?note a ps:PracticeNote ; ?prop ?val .
} LIMIT 5000`,
      { graphId: targetGraph, subGraphName, request },
    ).catch(() => []),
  ]);

  const byNote = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.note);
    const id = sanitizeSwmText(decodeBinding(row.id), 120);
    if (!uri || !id) continue;
    if (!byNote.has(uri)) {
      byNote.set(uri, {
        uri,
        id,
        packId: sanitizeSwmText(decodeBinding(row.packId), 120) || "",
        subGraphName,
        topic: sanitizeSwmText(decodeBinding(row.topic), 60) || "",
        observedDate: sanitizeSwmText(decodeBinding(row.observedDate), 20) || "",
        consensusLevel: sanitizeSwmText(decodeBinding(row.consensusLevel), 40) || "",
        claimabilitySignal: sanitizeSwmText(decodeBinding(row.claimabilitySignal), 60) || "",
        officialRuleAlignment: sanitizeSwmText(decodeBinding(row.officialRuleAlignment), 60) || "",
        evidenceTier: sanitizeSwmText(decodeBinding(row.evidenceTier), 60) || "anecdotal-peer-discussion",
        verificationStatus: sanitizeSwmText(decodeBinding(row.verificationStatus), 60) || "unverified-anecdote",
        curationMode: sanitizeSwmText(decodeBinding(row.curationMode), 160) || "human-curated anecdotal field note; not official RAMQ/OPQ authority",
        title: id,
        scenario: "",
        practicalTakeaway: "",
        officialCrossCheck: "",
        caveats: [],
        _caveatsByLang: { fr: [], en: [], und: [] },
        billingRules: [],
        relatedBillingActIds: [],
        relatedActivityIds: [],
        relatedDecisionTreeIds: [],
        relatedProtocolIds: [],
        relatedGuidelineIds: [],
        conditions: [],
        medications: [],
        keywords: [],
      });
    }
  }

  const LOC_PROP = {
    [DCTERMS_TITLE]: ["title", 260],
    [RDFS_LABEL]: ["title", 260],
    [`${PHARMASOINS_ONTOLOGY}scenario`]: ["scenario", 1000],
    [`${PHARMASOINS_ONTOLOGY}practicalTakeaway`]: ["practicalTakeaway", 1200],
    [`${PHARMASOINS_ONTOLOGY}officialCrossCheck`]: ["officialCrossCheck", 1000],
  };
  const PROP_FIELD = {
    [`${PHARMASOINS_ONTOLOGY}billingRule`]: "billingRules",
    [`${PHARMASOINS_ONTOLOGY}relatedBillingActId`]: "relatedBillingActIds",
    [`${PHARMASOINS_ONTOLOGY}relatedActivityId`]: "relatedActivityIds",
    [`${PHARMASOINS_ONTOLOGY}relatedDecisionTreeId`]: "relatedDecisionTreeIds",
    [`${PHARMASOINS_ONTOLOGY}relatedProtocolId`]: "relatedProtocolIds",
    [`${PHARMASOINS_ONTOLOGY}relatedGuidelineId`]: "relatedGuidelineIds",
    [`${PHARMASOINS_ONTOLOGY}condition`]: "conditions",
    [`${PHARMASOINS_ONTOLOGY}medicationInn`]: "medications",
    [`${PHARMASOINS_ONTOLOGY}keyword`]: "keywords",
  };
  for (const row of multiRows) {
    const rec = byNote.get(decodeBinding(row.note));
    const prop = decodeBinding(row.prop);
    if (!rec || !prop) continue;
    if (LOC_PROP[prop]) {
      const [locField, maxLen] = LOC_PROP[prop];
      setLocalized(rec, locField, row.val, language, maxLen);
      continue;
    }
    const val = sanitizeSwmText(decodeBinding(row.val), 500);
    if (!val) continue;
    if (prop === `${PHARMASOINS_ONTOLOGY}caveat`) {
      const lang = bindingLang(row.val) || "und";
      const bucket = rec._caveatsByLang[lang] ? lang : "und";
      if (!rec._caveatsByLang[bucket].includes(val)) rec._caveatsByLang[bucket].push(val);
      continue;
    }
    const field = PROP_FIELD[prop];
    if (field && !rec[field].includes(val)) {
      rec[field].push(val);
    }
  }

  const prefLang = language === "en" ? "en" : "fr";
  const altLang = prefLang === "en" ? "fr" : "en";
  const result = [...byNote.values()].map((rec) => {
    const caveats = rec._caveatsByLang[prefLang].length
      ? rec._caveatsByLang[prefLang]
      : (rec._caveatsByLang[altLang].length ? rec._caveatsByLang[altLang] : rec._caveatsByLang.und);
    const { _caveatsByLang, ...rest } = rec;
    return stripLoc({ ...rest, caveats });
  });

  if (request === dkgRequest && result.length > 0) {
    practiceNotesIndexCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

/**
 * Search human-curated anecdotal pharmacist practice notes in the isolated `practice-notes` sub-graph.
 */
export async function lookupPracticeNotes({
  id = "",
  query = "",
  topic = "",
  billingRule = "",
  billingActId = "",
  protocolId = "",
  claimabilitySignal = "",
  consensusLevel = "",
  limit = 10,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const rawId = assertNoPhi(String(id || "").trim(), "id");
  const cleanId = rawId
    .replace(new RegExp(`^${PRACTICE_NOTES_BASE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^#]+#note/`, "u"), "")
    .replace(/^#note\//u, "");
  if (cleanId && !SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid practice note id");
  }
  const cleanQuery = assertNoPhi(String(query || "").trim(), "query");
  const cleanTopic = assertNoPhi(String(topic || "").trim(), "topic");
  if (cleanTopic && !VALID_PRACTICE_NOTE_TOPICS.has(cleanTopic)) {
    throw new Error("Invalid practice note topic filter");
  }
  const cleanBillingRule = assertNoPhi(String(billingRule || "").trim(), "billingRule");
  const cleanBillingAct = assertNoPhi(String(billingActId || "").trim(), "billingActId");
  const cleanProtocol = assertNoPhi(String(protocolId || "").trim(), "protocolId");
  const cleanSignal = assertNoPhi(String(claimabilitySignal || "").trim(), "claimabilitySignal");
  if (cleanSignal && !VALID_PRACTICE_NOTE_SIGNALS.has(cleanSignal)) {
    throw new Error("Invalid claimabilitySignal filter");
  }
  const cleanConsensus = assertNoPhi(String(consensusLevel || "").trim(), "consensusLevel");
  if (cleanConsensus && !VALID_PRACTICE_NOTE_CONSENSUS.has(cleanConsensus)) {
    throw new Error("Invalid consensusLevel filter");
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 50));
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchPracticeNotesIndex({
    graphId: targetGraph,
    subGraphName: PRACTICE_NOTES_SUBGRAPH_NAME,
    language,
    request,
  });

  const ruleNorm = normalizeClinicalText(cleanBillingRule);
  const terms = expandClinicalTerms([cleanId, cleanQuery, cleanBillingRule, cleanBillingAct, cleanProtocol].filter(Boolean));
  const queryNorm = normalizeClinicalText(cleanQuery);

  let matches = index
    .filter((note) => {
      if (cleanId && note.id !== cleanId) return false;
      if (cleanTopic && note.topic !== cleanTopic) return false;
      if (cleanSignal && note.claimabilitySignal !== cleanSignal) return false;
      if (cleanConsensus && note.consensusLevel !== cleanConsensus) return false;
      if (ruleNorm && !(note.billingRules || []).some((r) => normalizeClinicalText(r).includes(ruleNorm))) return false;
      if (cleanBillingAct && !(note.relatedBillingActIds || []).includes(cleanBillingAct)) return false;
      if (cleanProtocol && !(note.relatedProtocolIds || []).includes(cleanProtocol)) return false;
      return true;
    })
    .map((note) => {
      if (!terms.expandedTerms.length) {
        return { ...note, score: 1, matchedTerms: [] };
      }
      const searchable = [
        note.id,
        note.title,
        note.topic,
        note.scenario,
        note.practicalTakeaway,
        note.officialCrossCheck,
        ...(note.caveats || []),
        ...(note.billingRules || []),
        ...(note.relatedBillingActIds || []),
        ...(note.relatedActivityIds || []),
        ...(note.relatedDecisionTreeIds || []),
        ...(note.relatedProtocolIds || []),
        ...(note.relatedGuidelineIds || []),
        ...(note.conditions || []),
        ...(note.medications || []),
        ...(note.keywords || []),
      ].filter(Boolean).join(" ");
      const { score, matchedTerms } = scoreTextMatch(searchable, terms);
      const idBoost = (cleanId && note.id === cleanId) || (queryNorm && normalizeClinicalText(note.id) === queryNorm) ? 25 : 0;
      const ruleBoost = ruleNorm && (note.billingRules || []).some((r) => normalizeClinicalText(r) === ruleNorm) ? 10 : 0;
      const actBoost = cleanBillingAct && (note.relatedBillingActIds || []).includes(cleanBillingAct) ? 10 : 0;
      return {
        ...note,
        score: score + idBoost + ruleBoost + actBoost,
        matchedTerms,
      };
    });

  if (cleanId || cleanQuery || cleanBillingRule || cleanBillingAct || cleanProtocol) {
    matches = matches.filter((m) => m.score > 0);
  }
  matches.sort((a, b) => b.score - a.score || b.observedDate.localeCompare(a.observedDate) || a.id.localeCompare(b.id));

  return {
    contextGraphId: targetGraph,
    subGraphName: PRACTICE_NOTES_SUBGRAPH_NAME,
    view: "shared-working-memory",
    evidenceTier: "anecdotal-peer-discussion",
    verificationStatus: "unverified-anecdote",
    total: matches.length,
    limit: safeLimit,
    items: matches.slice(0, safeLimit),
    warning: PRACTICE_NOTES_WARNING,
  };
}

export async function getDecisionTree(id, { language = "fr", graphId, request = dkgRequest } = {}) {
  const cleanId = assertNoPhi(id, "id").replace(/^https:\/\/pharmasoins\.ca\/ka\/decision-tree\//u, "");
  if (!SAFE_PROTOCOL_ID.test(cleanId)) {
    throw new Error("Invalid decision tree id");
  }
  const baseUri = `${DECISION_TREE_BASE_PREFIX}${encodeURIComponent(cleanId)}`;
  const escaped = escapeSparqlString(baseUri);
  const rows = await runSwmQuery(
    `SELECT ?s ?p ?o WHERE {
  ?s ?p ?o .
  FILTER(STR(?s) = "${escaped}" || STRSTARTS(STR(?s), "${escaped}#"))
} LIMIT 1500`,
    { graphId, request },
  );
  const decisionTree = assembleDecisionTree(rows, baseUri, cleanId, language);
  if (!decisionTree) return null;
  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    decisionTree,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

export async function searchProtocols({
  query = "",
  topic = "",
  framework = "",
  category = "",
  limit = 10,
  offset = 0,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanTopic = assertNoPhi(topic, "topic");
  const cleanFramework = assertNoPhi(framework, "framework");
  const cleanCategory = assertNoPhi(category, "category");
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 100));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 500));

  const index = await fetchProtocolIndex({ graphId, language, request });
  const terms = expandClinicalTerms([cleanQuery, cleanTopic]);

  const scored = index
    .filter((p) => {
      if (cleanFramework && normalizeClinicalText(p.framework) !== normalizeClinicalText(cleanFramework)) return false;
      if (cleanCategory && !normalizeClinicalText(p.category).includes(normalizeClinicalText(cleanCategory))) return false;
      return true;
    })
    .map((p) => {
      const searchable = [
        p.id,
        p.title,
        p.description,
        p.category,
        ...(p.clinicalDomains || []),
        ...(p.medications || []),
        ...(p.redFlagLabels || []),
      ].join(" ");
      if (!terms.expandedTerms.length) {
        return { ...p, score: 1, matchedTerms: [] };
      }
      const { score, matchedTerms } = scoreTextMatch(searchable, terms);
      return { ...p, score, matchedTerms };
    })
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    contextGraphId: graphId || pharmasoinsGraphId(),
    view: "shared-working-memory",
    total: scored.length,
    offset: safeOffset,
    limit: safeLimit,
    queryTerms: terms.expandedTerms.slice(0, 20),
    protocols: scored.slice(safeOffset, safeOffset + safeLimit),
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

async function fetchCatalogEntries({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const cacheKey = `${targetGraph}:${language}`;
  if (request === dkgRequest) {
    const hit = catalogEntriesCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data.map((entry) => ({ ...entry }));
  }

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?entry ?id ?title ?authority ?url ?category ?accessType ?description ?curationLabel
WHERE {
  ?entry a ps:ReferenceCatalogEntry ;
    dcterms:identifier ?id ;
    dcterms:title ?title ;
    ps:authority ?authority ;
    ps:officialUrl ?url .
  OPTIONAL { ?entry ps:category ?category }
  OPTIONAL { ?entry ps:accessType ?accessType }
  OPTIONAL { ?entry dcterms:description ?description }
  OPTIONAL { ?entry ps:curationLabel ?curationLabel }
} LIMIT 500`,
    { graphId, request },
  );

  const kwRows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
SELECT ?entry ?keyword WHERE {
  ?entry a ps:ReferenceCatalogEntry ; ps:keyword ?keyword .
} LIMIT 500`,
    { graphId, request },
  ).catch(() => []);

  const map = new Map();
  for (const row of rows) {
    const id = sanitizeSwmText(decodeBinding(row.id), 140);
    const uri = decodeBinding(row.entry);
    const url = decodeBinding(row.url);
    if (!id || !uri || !isSafePublicHttpsUrl(url)) continue;
    let rec = map.get(uri);
    if (!rec) {
      rec = {
        id,
        uri,
        title: sanitizeSwmText(decodeBinding(row.title), 240),
        authority: sanitizeSwmText(decodeBinding(row.authority), 100),
        url: url.trim(),
        category: sanitizeSwmText(decodeBinding(row.category), 100),
        accessType: sanitizeSwmText(decodeBinding(row.accessType), 40),
        curationLabel: sanitizeSwmText(decodeBinding(row.curationLabel), 120) || PHARMASOINS_CURATION_LABEL,
        keywords: [],
      };
      map.set(uri, rec);
    }
    setLocalized(rec, "description", row.description, language);
  }
  for (const row of kwRows) {
    const rec = map.get(decodeBinding(row.entry));
    const kw = sanitizeSwmText(decodeBinding(row.keyword), 80);
    if (rec && kw && !rec.keywords.includes(kw)) rec.keywords.push(kw);
  }
  const result = [...map.values()].map(stripLoc).filter((item) => item.title && isSafePublicHttpsUrl(item.url));
  if (request === dkgRequest && result.length > 0) {
    catalogEntriesCache.set(cacheKey, { expiresAt: Date.now() + INDEX_CACHE_TTL_MS, data: result });
  }
  return result;
}

export async function searchClinicalKnowledge({
  query = "",
  motifs = [],
  clinicalDomain = "",
  category = "",
  medications = [],
  allergies = [],
  limit = 6,
  includeCatalog = true,
  detailLimit = 2,
  language = "fr",
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanQuery = assertNoPhi(query, "query");
  const cleanDomain = assertNoPhi(clinicalDomain, "clinicalDomain");
  const cleanCategory = assertNoPhi(category, "category");
  const cleanMotifs = (Array.isArray(motifs) ? motifs : []).map((m, i) => assertNoPhi(String(m || ""), `motifs[${i}]`)).filter(Boolean);
  const cleanMeds = (Array.isArray(medications) ? medications : []).map((m, i) => assertNoPhi(String(m || ""), `medications[${i}]`)).filter(Boolean);
  const cleanAllergies = (Array.isArray(allergies) ? allergies : []).map((a, i) => assertNoPhi(String(a || ""), `allergies[${i}]`)).filter(Boolean);

  const safeLimit = Math.max(1, Math.min(Number(limit) || 6, 20));
  const safeDetailLimit = Math.max(0, Math.min(Number(detailLimit) || 2, 4));

  const queryParts = [cleanQuery, cleanDomain, cleanCategory, ...cleanMotifs, ...cleanMeds].filter(Boolean);
  const terms = expandClinicalTerms(queryParts);
  const targetGraph = graphId || pharmasoinsGraphId();

  const index = await fetchProtocolIndex({ graphId: targetGraph, language, request });
  const rankedProtocols = index
    .map((p) => {
      const searchable = [
        p.id,
        p.title,
        p.description,
        p.category,
        ...(p.clinicalDomains || []),
        ...(p.medications || []),
        ...(p.redFlagLabels || []),
      ].join(" ");
      if (!terms.expandedTerms.length) {
        return { ...p, score: 1, matchedTerms: [] };
      }
      const { score, matchedTerms } = scoreTextMatch(searchable, terms);
      return { ...p, score, matchedTerms };
    })
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, safeLimit);

  const detailedProtocols = [];
  for (const summary of rankedProtocols.slice(0, safeDetailLimit)) {
    try {
      const full = await getProtocol(summary.id, { graphId: targetGraph, language, request });
      if (full?.protocol) {
        detailedProtocols.push({
          ...full.protocol,
          score: summary.score,
          matchedTerms: summary.matchedTerms,
        });
      }
    } catch {
      detailedProtocols.push(summary);
    }
  }

  let catalogReferences = [];
  if (includeCatalog && terms.expandedTerms.length > 0) {
    try {
      const catalog = await fetchCatalogEntries({ graphId: targetGraph, language, request });
      catalogReferences = catalog
        .map((entry) => {
          const text = [entry.id, entry.title, entry.authority, entry.category, entry.description, ...(entry.keywords || [])].join(" ");
          const { score, matchedTerms } = scoreTextMatch(text, terms);
          return { ...entry, score, matchedTerms };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
        .slice(0, 6);
    } catch {
      catalogReferences = [];
    }
  }

  let detailedDecisionTrees = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const treeIndex = await fetchDecisionTreeIndex({ graphId: targetGraph, language, request });
      const rankedTrees = treeIndex
        .map((t) => {
          const searchable = [t.id, t.title, t.description, t.coverageRegime, ...(t.rules || []), ...(t.keywords || [])].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...t, score, matchedTerms };
        })
        .filter((t) => t.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 2);

      for (const summary of rankedTrees) {
        try {
          const full = await getDecisionTree(summary.id, { graphId: targetGraph, language, request });
          if (full?.decisionTree) {
            detailedDecisionTrees.push({
              ...full.decisionTree,
              score: summary.score,
              matchedTerms: summary.matchedTerms,
            });
          } else {
            detailedDecisionTrees.push(summary);
          }
        } catch {
          detailedDecisionTrees.push(summary);
        }
      }
    } catch {
      detailedDecisionTrees = [];
    }
  }

  let detailedGuidelines = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const guidelineIndex = await fetchGuidelineIndex({ graphId: targetGraph, language, request });
      const rankedGuidelines = guidelineIndex
        .map((g) => {
          const searchable = [
            g.id,
            g.title,
            g.conditionName,
            g.description,
            ...(g.clinicalDomains || []),
            ...(g.keywords || []),
            ...(g.medications || []),
          ].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...g, score, matchedTerms };
        })
        .filter((g) => g.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 2);

      for (const summary of rankedGuidelines.slice(0, 1)) {
        try {
          const full = await getGuideline(summary.id, { graphId: targetGraph, language, request });
          if (full?.guideline) {
            detailedGuidelines.push({
              ...full.guideline,
              score: summary.score,
              matchedTerms: summary.matchedTerms,
            });
          } else {
            detailedGuidelines.push(summary);
          }
        } catch {
          detailedGuidelines.push(summary);
        }
      }
    } catch {
      detailedGuidelines = [];
    }
  }

  let billingActs = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const billingIndex = await fetchBillingIndex({ graphId: targetGraph, language, request });
      billingActs = billingIndex
        .map((act) => {
          const searchable = [act.id, act.title, act.description, act.category, act.legalInstrument, ...(act.rules || [])].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...act, score, matchedTerms };
        })
        .filter((act) => act.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 4);
    } catch {
      billingActs = [];
    }
  }

  let professionalActivities = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const actIndex = await fetchActivitiesIndex({ graphId: targetGraph, language, request });
      professionalActivities = actIndex
        .map((act) => {
          const searchable = [act.id, act.title, act.summary, act.legalBasis, act.category, act.status].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...act, score, matchedTerms };
        })
        .filter((act) => act.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
    } catch {
      professionalActivities = [];
    }
  }

  let practiceQuestions = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const qIndex = await fetchPracticeQuestionsIndex({ graphId: targetGraph, language, request });
      practiceQuestions = qIndex
        .map((q) => {
          const searchable = [q.id, q.question, q.answer, ...(q.relatedActivityIds || [])].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...q, score, matchedTerms };
        })
        .filter((q) => q.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
    } catch {
      practiceQuestions = [];
    }
  }

  let clinicalEvidenceItems = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const evIndex = await fetchClinicalEvidenceIndex({ graphId: targetGraph, language, request });
      const rankedEv = evIndex
        .map((ev) => {
          const searchable = [
            ev.id,
            ev.sourceId,
            ev.clinicalScope,
            ev.title,
            ev.summary,
            ...(ev.conditions || []),
            ...(ev.medications || []),
            ...(ev.relatedProtocolIds || []),
          ].join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          return { ...ev, score, matchedTerms };
        })
        .filter((ev) => ev.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
      for (const summary of rankedEv) {
        try {
          const full = await getClinicalEvidence(summary.id, { graphId: targetGraph, language, request });
          clinicalEvidenceItems.push(full?.item ? { ...full.item, score: summary.score, matchedTerms: summary.matchedTerms } : summary);
        } catch {
          clinicalEvidenceItems.push(summary);
        }
      }
    } catch {
      clinicalEvidenceItems = [];
    }
  }

  let drugReferences = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const drIndex = await fetchDrugReferenceIndex({ graphId: targetGraph, language, request });
      const medNorms = cleanMeds.map((m) => normalizeClinicalText(m)).filter(Boolean);
      const rankedDr = drIndex
        .map((dr) => {
          const searchable = [
            dr.id,
            dr.inn,
            dr.therapeuticClass,
            ...(dr.bill67Scope || []),
            ...(dr.relatedProtocolIds || []),
            dr.boxedWarnings,
            dr.renalHepaticDosing,
            dr.pregnancyLactation,
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          const drNorm = normalizeClinicalText(`${dr.id} ${dr.inn}`);
          const medBoost = medNorms.some((m) => m.length >= 3 && drNorm.includes(m)) ? 10 : 0;
          return { ...dr, score: score + medBoost, matchedTerms };
        })
        .filter((dr) => dr.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
      if (rankedDr.length > 0) {
        drugReferences = await hydrateDrugReferenceEntries(rankedDr, { graphId: targetGraph, language, request });
      }
    } catch {
      drugReferences = [];
    }
  }

  let travelDestinations = [];
  if (terms.baseTerms.length > 0) {
    try {
      const tdIndex = await fetchTravelDestinationIndex({ graphId: targetGraph, language, request });
      const rankedTd = tdIndex
        .map((td) => {
          const geoNorm = normalizeClinicalText([td.id, td.name, td.region].filter(Boolean).join(" "));
          const geoWords = new Set(geoNorm.split(/\s+/u));
          const hasGeoBaseHit = terms.baseTerms.some((t) => (t.length >= 3 && geoWords.has(t)) || (t.length >= 4 && geoNorm.includes(t)));
          if (!hasGeoBaseHit) return { ...td, score: 0, matchedTerms: [] };
          const searchable = [
            td.id,
            td.iso2,
            td.name,
            td.region,
            ...(td.recommendedVaccines || []),
            ...(td.requiredVaccines || []),
            ...(td.vectorBorneRisks || []),
            td.yellowFeverRequirement,
            td.malariaProphylaxisGuidance,
            td.altitudeRisk,
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          const nameNorm = normalizeClinicalText(td.name || td.id);
          const nameBoost = nameNorm && terms.baseTerms.some((t) => nameNorm.split(/\s+/u).includes(t)) ? 15 : 0;
          return { ...td, score: score + nameBoost, matchedTerms };
        })
        .filter((td) => td.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 2);
      if (rankedTd.length > 0) {
        travelDestinations = await hydrateTravelDestinations(rankedTd, { graphId: targetGraph, language, request });
      }
    } catch {
      travelDestinations = [];
    }
  }

  let piqVaccines = [];
  if (terms.baseTerms.length > 0) {
    try {
      const pvIndex = await fetchPiqVaccineIndex({ graphId: targetGraph, language, request });
      const pvDomainGate = terms.baseTerms.some((t) => [
        "vaccin", "vaccins", "vaccination", "immunisation", "immunization", "piq", "rappel", "booster",
        "calendrier", "rattrapage", "immunoglobuline", "immunoglobulines", "anticorps", "tct", "tuberculine", "bcg",
      ].includes(t));
      const rankedPv = pvIndex
        .map((vac) => {
          const identityNorm = normalizeClinicalText([vac.id, vac.piqCode, vac.name, ...(vac.commercialNames || [])].filter(Boolean).join(" "));
          const identityWords = new Set(identityNorm.split(/\s+/u));
          const hasIdentityHit = terms.baseTerms.some((t) => (t.length >= 3 && identityWords.has(t)) || (t.length >= 4 && identityNorm.includes(t)));
          if (!hasIdentityHit && !pvDomainGate) return { ...vac, score: 0, matchedTerms: [] };
          const searchable = [
            vac.id,
            vac.piqCode,
            vac.name,
            vac.category,
            vac.vaccineType,
            ...(vac.commercialNames || []),
            vac.coverageSummary?.summary,
            vac.interchangeability,
            vac.pregnancyLactation,
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          const idBoost = terms.baseTerms.some((t) => identityWords.has(t)) ? 12 : 0;
          return { ...vac, score: score + idBoost, matchedTerms };
        })
        .filter((vac) => vac.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
      if (rankedPv.length > 0) {
        piqVaccines = await hydratePiqVaccines(rankedPv, { graphId: targetGraph, language, request });
      }
    } catch {
      piqVaccines = [];
    }
  }

  let matchedLabIntervals = [];
  if (terms.baseTerms.length > 0) {
    try {
      const liIndex = await fetchLabIntervalIndex({ graphId: targetGraph, language, request });
      const labDomainGate = terms.baseTerms.some((t) => [
        "lab", "labs", "labo", "laboratoire", "laboratory", "analyse", "analyses", "bilan", "biologie",
        "valeur", "valeurs", "intervalle", "intervalles", "tdm", "creux", "trough", "si", "toxicite",
      ].includes(t));
      const rankedLi = liIndex
        .map((entry) => {
          const identityNorm = normalizeClinicalText([entry.id, entry.analyteCode, entry.name, ...(entry.aliases || [])].filter(Boolean).join(" "));
          const identityWords = new Set(identityNorm.split(/\s+/u));
          const hasAnalyteHit = terms.baseTerms.some((t) => (t.length >= 2 && identityWords.has(t)) || (t.length >= 4 && identityNorm.includes(t)));
          if (!hasAnalyteHit && !labDomainGate) return { ...entry, score: 0, matchedTerms: [] };
          const searchable = [
            entry.id,
            entry.analyteCode,
            entry.name,
            entry.panel,
            ...(entry.aliases || []),
            ...(entry.relatedMedications || []),
            entry.clinicalSignificance?.pharmacistRole,
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          const idBoost = terms.baseTerms.some((t) => identityWords.has(t)) ? 14 : 0;
          return { ...entry, score: score + idBoost, matchedTerms };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 3);
      if (rankedLi.length > 0) {
        matchedLabIntervals = await hydrateLabIntervals(rankedLi, { graphId: targetGraph, language, request });
      }
    } catch {
      matchedLabIntervals = [];
    }
  }

  let matchedSafetyAlerts = [];
  if (terms.baseTerms.length > 0) {
    try {
      const saIndex = await fetchSafetyAlertIndex({ graphId: targetGraph, request });
      const SA_GATE_WORDS = new Set([
        "rappel", "rappels", "recall", "recalls", "alerte", "alertes", "alert", "alerts",
        "retrait", "avis", "sante", "canada",
      ]);
      const saDomainGate = terms.baseTerms.some((t) => SA_GATE_WORDS.has(t) || t === "contamination" || t === "impurete" || t === "lot");
      const baseFiltered = terms.baseTerms.filter((t) => !SA_GATE_WORDS.has(t));
      const expandedFiltered = terms.expandedTerms.filter((t) => !SA_GATE_WORDS.has(t));
      const termsForScoring = baseFiltered.length > 0
        ? { baseTerms: baseFiltered, expandedTerms: expandedFiltered, normalizedPhrase: baseFiltered.join(" ") }
        : terms;
      const dinMatch = /\b\d{8}\b/.exec(cleanQuery);
      const queryDin = dinMatch ? dinMatch[0] : "";
      const medNorms = cleanMeds.map((m) => normalizeClinicalText(m)).filter((m) => m.length >= 4);

      matchedSafetyAlerts = saIndex
        .filter((sa) => sa.status === "active")
        .map((sa) => {
          const dinHit = Boolean(queryDin && (sa.dins || []).includes(queryDin));
          const innJoined = normalizeClinicalText([
            ...(sa.matchedInns || []),
            sa.product,
            sa.title,
          ].filter(Boolean).join(" "));
          const medHit = medNorms.some((m) => innJoined.includes(m));
          const searchable = [
            sa.id,
            sa.nid,
            sa.recallClass,
            sa.category,
            sa.title,
            sa.product,
            sa.issue,
            sa.actionSummary,
            ...(sa.matchedInns || []),
            ...(sa.dins || []),
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, termsForScoring);
          if (!dinHit && !medHit && (!saDomainGate || score === 0)) {
            return { ...sa, score: 0, matchedTerms: [] };
          }
          const totalScore = score
            + recallSeverityWeight(sa.recallClass)
            + (dinHit ? 40 : 0)
            + (medHit ? 15 : 0);
          return { ...sa, score: totalScore, matchedTerms };
        })
        .filter((sa) => sa.score > 0)
        .sort((a, b) => (
          recallSeverityWeight(b.recallClass) - recallSeverityWeight(a.recallClass)
          || b.publishedAt.localeCompare(a.publishedAt)
          || b.score - a.score
        ))
        .slice(0, 3)
        .map(({ uri: _uri, ...clean }) => clean);
    } catch {
      matchedSafetyAlerts = [];
    }
  }

  let matchedPracticeNotes = [];
  if (terms.expandedTerms.length > 0) {
    try {
      const pnIndex = await fetchPracticeNotesIndex({
        graphId: targetGraph,
        subGraphName: PRACTICE_NOTES_SUBGRAPH_NAME,
        language,
        request,
      });
      const matchedProtoIds = new Set(rankedProtocols.map((p) => p.id).filter(Boolean));
      const matchedActIds = new Set(billingActs.map((a) => a.id).filter(Boolean));
      matchedPracticeNotes = pnIndex
        .map((note) => {
          const searchable = [
            note.id,
            note.title,
            note.topic,
            note.scenario,
            note.practicalTakeaway,
            note.officialCrossCheck,
            ...(note.billingRules || []),
            ...(note.relatedBillingActIds || []),
            ...(note.relatedProtocolIds || []),
            ...(note.conditions || []),
            ...(note.medications || []),
            ...(note.keywords || []),
          ].filter(Boolean).join(" ");
          const { score, matchedTerms } = scoreTextMatch(searchable, terms);
          const protoBoost = (note.relatedProtocolIds || []).some((id) => matchedProtoIds.has(id)) ? 3 : 0;
          const actBoost = (note.relatedBillingActIds || []).some((id) => matchedActIds.has(id)) ? 2 : 0;
          return { ...note, score: score + protoBoost + actBoost, matchedTerms };
        })
        .filter((note) => note.score >= 4)
        .sort((a, b) => b.score - a.score || b.observedDate.localeCompare(a.observedDate) || a.id.localeCompare(b.id))
        .slice(0, 2);
    } catch {
      matchedPracticeNotes = [];
    }
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    queryTerms: terms.expandedTerms.slice(0, 24),
    allergiesProvidedNotChecked: cleanAllergies.slice(0, 12),
    allergiesScreeningPerformed: false,
    matchedProtocols: detailedProtocols.length ? detailedProtocols : rankedProtocols.slice(0, safeDetailLimit),
    matchedGuidelines: detailedGuidelines,
    matchedDecisionTrees: detailedDecisionTrees,
    matchedBillingActs: billingActs,
    matchedClinicalEvidence: clinicalEvidenceItems,
    matchedDrugReferences: drugReferences,
    matchedTravelDestinations: travelDestinations,
    matchedPiqVaccines: piqVaccines,
    matchedLabIntervals,
    matchedSafetyAlerts,
    matchedProfessionalActivities: professionalActivities,
    matchedPracticeQuestions: practiceQuestions,
    matchedPracticeNotes,
    protocolSummaries: rankedProtocols,
    catalogReferences,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

/**
 * Search Health Canada DPD ProductMetadata records stored in the pharmasoins SWM graph.
 */
export async function searchPharmasoinsProducts({
  din,
  drugCode,
  term,
  limit = 10,
  graphId,
  request = dkgRequest,
} = {}) {
  const cleanDin = din === undefined ? undefined : assertNoPhi(String(din).trim(), "din");
  if (cleanDin !== undefined && !/^\d{8}$/u.test(cleanDin)) {
    throw new Error("din must be an 8-digit string");
  }
  const rawCode = drugCode === undefined ? undefined : assertNoPhi(String(drugCode).trim(), "drugCode");
  if (rawCode !== undefined && !/^[1-9]\d{0,8}$/u.test(rawCode)) {
    throw new Error("drugCode must be a positive integer (1..999999999)");
  }
  let cleanTerm;
  if (term !== undefined) {
    cleanTerm = assertNoPhi(String(term).trim(), "term");
    if (cleanTerm.length < 2 || cleanTerm.length > 120) {
      throw new Error("term must be 2..120 characters");
    }
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new Error("Invalid limit: expected integer 1..10");
  }
  if (cleanDin === undefined && rawCode === undefined && cleanTerm === undefined) {
    throw new Error("Provide at least one of din, drugCode, or term");
  }

  const targetGraph = graphId || pharmasoinsGraphId();
  const filterPatterns = [
    cleanDin ? `?product ps:din "${escapeSparqlString(cleanDin)}" .` : "",
    rawCode ? `?product ps:drugCode "${escapeSparqlString(rawCode)}" .` : "",
  ].filter(Boolean).join("\n  ");

  const rows = await runSwmQuery(
    `PREFIX ps: <${PHARMASOINS_ONTOLOGY}>
PREFIX prov: <http://www.w3.org/ns/prov#>
SELECT ?product ?drugCode ?din ?brandName ?activeIngredients ?dosageForm ?route ?companyName ?productStatus ?sourceDocument ?inn
WHERE {
  ?product a ps:ProductMetadata ;
    ps:drugCode ?drugCode ;
    ps:din ?din .
  ${filterPatterns}
  OPTIONAL { ?product ps:brandName ?brandName }
  OPTIONAL { ?product ps:activeIngredients ?activeIngredients }
  OPTIONAL { ?product ps:dosageForm ?dosageForm }
  OPTIONAL { ?product ps:route ?route }
  OPTIONAL { ?product ps:companyName ?companyName }
  OPTIONAL { ?product ps:productStatus ?productStatus }
  OPTIONAL { ?product ps:sourceDocument ?sourceDocument }
  OPTIONAL { ?product prov:hadPrimarySource ?sourceDocument }
  OPTIONAL { ?product ps:matchesMedicationInn ?inn }
} LIMIT 600`,
    { graphId: targetGraph, request },
  );

  const byProduct = new Map();
  for (const row of rows) {
    const uri = decodeBinding(row.product);
    const codeStr = sanitizeSwmText(decodeBinding(row.drugCode), 20);
    const dinStr = sanitizeSwmText(decodeBinding(row.din), 16);
    if (!uri || !codeStr || !dinStr) continue;
    let rec = byProduct.get(uri);
    if (!rec) {
      const sourceUrl = sanitizeSwmText(decodeBinding(row.sourceDocument), 500);
      rec = {
        id: uri,
        drugCode: Number(codeStr),
        din: dinStr,
        brandName: sanitizeSwmText(decodeBinding(row.brandName), 200),
        activeIngredientsText: sanitizeSwmText(decodeBinding(row.activeIngredients), 500),
        dosageForm: sanitizeSwmText(decodeBinding(row.dosageForm), 160),
        route: sanitizeSwmText(decodeBinding(row.route), 160),
        companyName: sanitizeSwmText(decodeBinding(row.companyName), 200),
        productStatus: sanitizeSwmText(decodeBinding(row.productStatus), 80),
        sourceUrl: isSafePublicHttpsUrl(sourceUrl) ? sourceUrl : undefined,
        matchedInns: [],
        licence: "Open Government Licence – Canada v2.0",
        curationLabel: PHARMASOINS_CURATION_LABEL,
      };
      byProduct.set(uri, rec);
    }
    const inn = sanitizeSwmText(decodeBinding(row.inn), 120);
    if (inn && !rec.matchedInns.includes(inn)) rec.matchedInns.push(inn);
  }

  let items = [...byProduct.values()];
  if (cleanTerm) {
    const terms = expandClinicalTerms(cleanTerm);
    const rawNorm = normalizeClinicalText(cleanTerm);
    items = items
      .map((item) => {
        const haystack = [
          item.din,
          String(item.drugCode),
          item.brandName,
          item.activeIngredientsText,
          item.dosageForm,
          item.route,
          item.companyName,
          ...item.matchedInns,
        ].filter(Boolean).join(" ");
        const { score: textScore } = scoreTextMatch(haystack, terms);
        const exactSub = rawNorm && normalizeClinicalText(haystack).includes(rawNorm) ? 6 : 0;
        return { item, score: textScore + exactSub };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.item.drugCode - b.item.drugCode)
      .slice(0, limit)
      .map((entry) => entry.item);
  } else {
    items = items.sort((a, b) => a.drugCode - b.drugCode).slice(0, limit);
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    wmFallback: false,
    licence: "Open Government Licence – Canada v2.0",
    licenceUrl: "https://open.canada.ca/en/open-government-licence-canada",
    curationLabel: PHARMASOINS_CURATION_LABEL,
    count: items.length,
    items,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}

/**
 * Summarize pharmasoins SWM entity counts, protocol frameworks, verification states, and clinical domains.
 */
export async function listPharmasoinsTopics({ graphId, language = "fr", request = dkgRequest } = {}) {
  const targetGraph = graphId || pharmasoinsGraphId();
  const [protocols, guidelines, billingActs, professionalActivities, practiceQuestions, clinicalEvidence, drugReferences, travelDestinations, piqVaccines, labIntervals, safetyAlerts, practiceNotes, countRows] = await Promise.all([
    fetchProtocolIndex({ graphId: targetGraph, language, request }),
    fetchGuidelineIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchBillingIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchActivitiesIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchPracticeQuestionsIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchClinicalEvidenceIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchDrugReferenceIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchTravelDestinationIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchPiqVaccineIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchLabIntervalIndex({ graphId: targetGraph, language, request }).catch(() => []),
    fetchSafetyAlertIndex({ graphId: targetGraph, request }).catch(() => []),
    fetchPracticeNotesIndex({ graphId: targetGraph, subGraphName: PRACTICE_NOTES_SUBGRAPH_NAME, language, request }).catch(() => []),
    runSwmQuery(
      `SELECT ?type (COUNT(DISTINCT ?s) AS ?count)
WHERE {
  ?s a ?type .
}
GROUP BY ?type
LIMIT 100`,
      { graphId: targetGraph, request },
    ).catch(() => []),
  ]);

  const entityCounts = {};
  for (const row of countRows) {
    const rawType = decodeBinding(row.type);
    const shortType = rawType?.startsWith(PHARMASOINS_ONTOLOGY)
      ? rawType.slice(PHARMASOINS_ONTOLOGY.length)
      : sanitizeSwmText(rawType, 120);
    const countVal = Number(decodeBinding(row.count));
    if (shortType && Number.isFinite(countVal)) {
      entityCounts[shortType] = countVal;
    }
  }

  const frameworks = {};
  const categories = {};
  const verificationStatuses = {};
  const clinicalDomains = {};
  for (const proto of protocols) {
    if (proto.framework) frameworks[proto.framework] = (frameworks[proto.framework] || 0) + 1;
    if (proto.category) categories[proto.category] = (categories[proto.category] || 0) + 1;
    const status = proto.verificationStatus || "unverified";
    verificationStatuses[status] = (verificationStatuses[status] || 0) + 1;
    for (const domain of proto.clinicalDomains || []) {
      clinicalDomains[domain] = (clinicalDomains[domain] || 0) + 1;
    }
  }

  return {
    contextGraphId: targetGraph,
    view: "shared-working-memory",
    totalProtocols: protocols.length,
    totalGuidelines: guidelines.length,
    totalBillingActs: billingActs.length,
    totalBillingItems: (await fetchAllBillingItems({ graphId: targetGraph, language, request }).catch(() => [])).length,
    totalProfessionalActivities: professionalActivities.length,
    totalPracticeQuestions: practiceQuestions.length,
    totalClinicalEvidence: clinicalEvidence.length,
    totalDrugReferences: drugReferences.length,
    totalTravelDestinations: travelDestinations.length,
    totalPiqVaccines: piqVaccines.length,
    totalLabIntervals: labIntervals.length,
    totalSafetyAlerts: safetyAlerts.length,
    totalPracticeNotes: practiceNotes.length,
    subGraphs: [PRACTICE_NOTES_SUBGRAPH_NAME],
    entityCounts,
    frameworks,
    categories,
    verificationStatuses,
    clinicalDomains,
    curationLabel: PHARMASOINS_CURATION_LABEL,
    warning: PHARMASOINS_CURATION_WARNING,
  };
}
