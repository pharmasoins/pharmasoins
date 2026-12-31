// Web-standard zero-PII Semantic Clinical Knowledge Retrieval (DKG RAG) for Pharmasoins AI.
// Queries the Pharmasoins MCP endpoint (/api/clinical-search with automatic Streamable HTTP /mcp
// fallback on 404/405, or direct .../mcp JSON-RPC) or direct DKG v10 SWM (/api/query) over
// the read-only `pharmasoins` clinical protocol context graph. Fail-open on timeouts/errors.

export const DEFAULT_PHARMASOINS_DKG_GRAPH_ID = '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins-curated';

const PS = 'https://pharmasoins.ca/ontology#';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const DCTERMS_TITLE = 'http://purl.org/dc/terms/title';
const DCTERMS_DESC = 'http://purl.org/dc/terms/description';
const DCTERMS_ID = 'http://purl.org/dc/terms/identifier';
const PROV_PRIMARY = 'http://www.w3.org/ns/prov#hadPrimarySource';

const VALID_TASKS = new Set(['analyze', 'evaluation', 'intervention', 'documentation', 'followup', 'followup-soap']);

const SCAR_HISTORY_RE = /\b(?:sjs|ten|dress|agep|peag|stevens?-?johnson|necrolyse|epidermolyse|scar|desquamation|syndrome\s+de\s+lyell)\b/i;
const BETA_LACTAM_ALLERGY_RE = /\b(?:penicill?in|amoxicill?in|ampicill?in|cloxacill?in|piperacill?in|clavulin|beta-?lactam|cephalospor|cefalex|cephalex|cefadrox|cefprozil|cefaclor|cefurox|cefixim|ceftriax|cefazolin)/i;
const PENICILLIN_ALLERGY_RE = /\b(?:penicill?in|amoxicill?in|ampicill?in|cloxacill?in|piperacill?in|clavulin)/i;
const PENICILLIN_DRUG_RE = /\b(?:penicill?in|amoxicill?in|ampicill?in|cloxacill?in|piperacill?in|clavulin|amox-?clav)/i;
const SHARED_R1_CEPH_RE = /\b(?:cefalex|cephalex|cefadrox|cefprozil|cefaclor)/i;
const DISSIMILAR_R1_CEPH_RE = /\b(?:cefurox|cefixim|ceftriax|cefazolin)/i;
const ANY_BETA_LACTAM_DRUG_RE = /\b(?:penicill?in|amoxicill?in|ampicill?in|cloxacill?in|piperacill?in|clavulin|amox-?clav|cefalex|cephalex|cefadrox|cefprozil|cefaclor|cefurox|cefixim|ceftriax|cefazolin|cephalospor|meropenem|ertapenem|imipenem)/i;

const ALLERGY_CROSS_REACTIVITY_RULES = Object.freeze([
  {
    id: 'sulfonamide-antibiotic',
    allergyRe: /\b(?:sulfa(?:mid|methox|diaz|salaz)?|bactrim|septra|tmp-?smx|cotrimoxazole)/i,
    directDrugRe: /\b(?:sulfamethox|bactrim|septra|tmp-?smx|cotrimoxazole|sulfasalaz|sulfadiaz)/i,
    crossDrugRe: /\b(?:furosemide|hydrochlorothiaz|hctz|indapamide|celecoxib|gliclazide|glyburide)/i,
    directWarningFr: 'Allergie sulfamide antibiotique déclarée : éviter TMP-SMX (Bactrim/Septra) et sulfamides arylamines.',
    directWarningEn: 'Reported sulfonamide antibiotic allergy: avoid TMP-SMX (Bactrim/Septra) and arylamine sulfonamides.',
    crossWarningFr: 'Allergie sulfamide déclarée : réactivité croisée généralement absente avec sulfonamides non antibiotiques (diurétiques/célécoxib), sauf antécédent SCAR/SJS/TEN.',
    crossWarningEn: 'Reported sulfa allergy: cross-reactivity is generally absent with non-antibiotic sulfonamides unless prior SCAR/SJS/TEN.',
  },
  {
    id: 'nsaid-asa',
    allergyRe: /\b(?:ains|nsaid|ibuprofen|naproxen|diclofenac|celecoxib|meloxicam|ketorolac|aspirin|aas|\basa\b)/i,
    directDrugRe: /\b(?:ibuprofen|naproxen|diclofenac|meloxicam|ketorolac|indomethacin|aspirin|aas|\basa\b|advil|motrin|aleve)/i,
    crossDrugRe: /\b(?:celecoxib|etoricoxib)/i,
    directWarningFr: 'Allergie/intolérance AINS ou AAS déclarée : vérifier réaction (urticaire/angio-œdème/asthme AERD) avant tout AINS.',
    directWarningEn: 'Reported NSAID/ASA allergy: verify reaction phenotype (urticaria/angioedema/AERD asthma) before any NSAID.',
    crossWarningFr: 'Allergie AINS déclarée + inhibiteur COX-2 : évaluer le phénotype allergique au dossier avant usage.',
    crossWarningEn: 'Reported NSAID allergy with COX-2 inhibitor: verify allergic phenotype before use.',
  },
  {
    id: 'acei-angioedema',
    allergyRe: /\b(?:iec|acei|ramipril|perindopril|lisinopril|enalapril|quinapril|trandolapril|angio-?oedem|angioedem)/i,
    directDrugRe: /\b(?:ramipril|perindopril|lisinopril|enalapril|quinapril|trandolapril|sacubitril|entresto)/i,
    crossDrugRe: /\b(?:losartan|valsartan|candesartan|irbesartan|telmisartan|olmesartan)/i,
    directWarningFr: 'Allergie/angio-œdème aux IECA déclaré : contre-indication aux IECA et au sacubitril-valsartan (Entresto).',
    directWarningEn: 'Reported ACEi allergy/angioedema: contraindicated for ACEi and sacubitril-valsartan (Entresto).',
    crossWarningFr: 'Antécédent d’angio-œdème sous IECA + ARA envisagé : prudence et surveillance étroite requises.',
    crossWarningEn: 'Prior ACEi angioedema with ARB considered: exercise caution and counsel on angioedema signs.',
  },
  {
    id: 'macrolide',
    allergyRe: /\b(?:macrolide|azithromyc|clarithromyc|erythromyc)/i,
    directDrugRe: /\b(?:azithromyc|clarithromyc|erythromyc)/i,
    crossDrugRe: null,
    directWarningFr: 'Allergie macrolide déclarée : éviter azithromycine/clarithromycine/érythromycine selon la réaction documentée.',
    directWarningEn: 'Reported macrolide allergy: avoid azithromycin/clarithromycin/erythromycin per documented reaction.',
  },
  {
    id: 'fluoroquinolone',
    allergyRe: /\b(?:fluoroquinolon|quinolon|ciproflox|levoflox|moxiflox)/i,
    directDrugRe: /\b(?:ciproflox|levoflox|moxiflox)/i,
    crossDrugRe: null,
    directWarningFr: 'Allergie fluoroquinolone déclarée : éviter ciprofloxacine/lévofloxacine/moxifloxacine.',
    directWarningEn: 'Reported fluoroquinolone allergy: avoid ciprofloxacin/levofloxacin/moxifloxacin.',
  },
]);

/**
 * Deterministic local allergy & cross-reactivity screener (INESSS 2025 R1 side-chain beta-lactam logic).
 * Fixes the silent gap where semantic_clinical_search returns `allergiesScreeningPerformed: false`.
 */
export function screenAllergiesLocally({ allergies = [], medications = [], query = '', language = 'fr' } = {}) {
  const isEn = language === 'en';
  const cleanAllergies = (Array.isArray(allergies) ? allergies : splitList(allergies, 8, 80))
    .map((a) => scrubString(String(a || ''), 80))
    .filter((a) => a && !/^(?:aucun[e]?|nkda|nka|none|non|n\/a|ras|rien|pas d['’]allergie)$/iu.test(a));

  if (!cleanAllergies.length) {
    return {
      status: 'missing-patient-allergies',
      allergiesScreeningPerformed: true,
      providedAllergies: [],
      alerts: [],
      lowRiskNotes: [],
      note: isEn
        ? 'No patient allergies provided — verify allergy status and reaction history in the pharmacy profile/DSQ before dispensing.'
        : 'Aucune allergie patient fournie — confirmer le statut allergique et le type de réaction au dossier pharmacie / DSQ avant remise.',
    };
  }

  const allergyBlob = norm(cleanAllergies.join(' '));
  const clinicalBlob = norm([
    ...(Array.isArray(medications) ? medications : []),
    query,
  ].filter(Boolean).join(' '));

  const alerts = [];
  const lowRiskNotes = [];

  // INESSS 2025 Beta-Lactam R1 Side-Chain & SCAR Logic
  if (BETA_LACTAM_ALLERGY_RE.test(allergyBlob) && ANY_BETA_LACTAM_DRUG_RE.test(clinicalBlob)) {
    const hasScar = SCAR_HISTORY_RE.test(allergyBlob);
    if (hasScar) {
      alerts.push({
        ruleId: 'beta-lactam-scar',
        severity: 'high',
        kind: 'scar-avoid-all',
        message: isEn
          ? 'Severe cutaneous adverse reaction (SCAR: SJS/TEN/DRESS/AGEP) to beta-lactam reported — ABSOLUTE avoidance of ALL beta-lactams (INESSS 2025).'
          : 'Réaction cutanée grave (SCAR : SJS/TEN/DRESS/PEAG) aux bêta-lactamines déclarée — évitement ABSOLU de TOUTES les bêta-lactamines (INESSS 2025).',
      });
    } else if (PENICILLIN_ALLERGY_RE.test(allergyBlob)) {
      if (PENICILLIN_DRUG_RE.test(clinicalBlob)) {
        alerts.push({
          ruleId: 'beta-lactam-penicillin',
          severity: 'high',
          kind: 'direct-class-match',
          message: isEn
            ? 'Reported penicillin allergy: avoid penicillins (amoxicillin, amox-clav, penicillin V) until reaction phenotype/severity is verified (INESSS 2025).'
            : 'Allergie pénicilline déclarée : éviter les pénicillines (amoxicilline, clavulin, pénicilline V) jusqu’à vérification du phénotype/gravité (INESSS 2025).',
        });
      }
      if (SHARED_R1_CEPH_RE.test(clinicalBlob)) {
        alerts.push({
          ruleId: 'beta-lactam-shared-r1',
          severity: 'high',
          kind: 'shared-r1-cross-reactivity',
          message: isEn
            ? 'Shared R1 side-chain cross-reactivity (INESSS 2025): aminopenicillin/penicillin allergy with cephalexin/cefadroxil/cefprozil/cefaclor — avoid if severe/immediate IgE reaction; verify index reaction.'
            : 'Réactivité croisée chaîne latérale R1 similaire (INESSS 2025) : allergie pénicilline/aminopénicilline avec céfalexine/céfadroxil/céfprozil/céfaclor — éviter si réaction IgE immédiate/sévère ; confirmer au DSQ.',
        });
      }
      if (DISSIMILAR_R1_CEPH_RE.test(clinicalBlob) && !PENICILLIN_DRUG_RE.test(clinicalBlob) && !SHARED_R1_CEPH_RE.test(clinicalBlob)) {
        lowRiskNotes.push({
          ruleId: 'beta-lactam-dissimilar-r1',
          severity: 'info',
          kind: 'dissimilar-r1-low-risk',
          message: isEn
            ? 'INESSS 2025 R1 side-chain note: cefuroxime/cefixime/ceftriaxone/cefazolin have dissimilar R1 side chains from penicillins (negligible IgE cross-reactivity); confirm absence of SCAR (SJS/TEN/DRESS/AGEP).'
            : 'Note INESSS 2025 chaîne latérale R1 : céfuroxime/céfixime/ceftriaxone/céfazoline ont une chaîne R1 différente des pénicillines (réactivité croisée IgE négligeable) ; confirmer l’absence de SCAR (SJS/TEN/DRESS/PEAG).',
        });
      }
    }
  }

  for (const rule of ALLERGY_CROSS_REACTIVITY_RULES) {
    if (!rule.allergyRe.test(allergyBlob)) continue;
    if (rule.directDrugRe && rule.directDrugRe.test(clinicalBlob)) {
      alerts.push({
        ruleId: rule.id,
        severity: 'high',
        kind: 'direct-class-match',
        message: isEn ? rule.directWarningEn : rule.directWarningFr,
      });
    } else if (rule.crossDrugRe && rule.crossDrugRe.test(clinicalBlob)) {
      alerts.push({
        ruleId: rule.id,
        severity: 'moderate',
        kind: 'cross-reactivity-check',
        message: isEn ? rule.crossWarningEn : rule.crossWarningFr,
      });
    }
  }

  return {
    status: 'checked-locally',
    allergiesScreeningPerformed: true,
    providedAllergies: cleanAllergies.slice(0, 6),
    alerts,
    lowRiskNotes,
    note: alerts.length
      ? (isEn
        ? `${alerts.length} local allergy/cross-reactivity alert(s) flagged — confirm index reaction in pharmacy profile/DSQ.`
        : `${alerts.length} alerte(s) locale(s) d’allergie/réactivité croisée détectée(s) — confirmer la réaction initiale au dossier / DSQ.`)
      : (lowRiskNotes.length
        ? lowRiskNotes[0].message
        : (isEn
          ? 'Provided allergies checked locally against listed medications with no high-risk collision; still verify complete DSQ profile.'
          : 'Allergies déclarées vérifiées localement sans collision à haut risque détectée ; confirmer néanmoins le profil complet au DSQ.')),
  };
}

const RAMQ_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}[\s-]?\d{4}[\s-]?\d{4})(?![\p{L}\p{N}])/giu;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/g;
const POSTAL_RE = /\b[ABCEGHJKLMNPRSTVXY]\d[ABCEGHJKLMNPRSTVWXYZ]\s?\d[ABCEGHJKLMNPRSTVWXYZ]\d\b/gi;
const SAFE_HTTP_RE = /^https:\/\/[^\s"'<>]+$/iu;
const SAFE_LOOPBACK_HTTP_RE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}(?:\/[^\s"'<>]*)?$/iu;
const SAFE_PROTOCOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,120}$/iu;

export function isAllowedMcpEndpoint(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f<>\\]/u.test(trimmed)) return false;
  if (SAFE_HTTP_RE.test(trimmed)) return true;
  if (!SAFE_LOOPBACK_HTTP_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const port = Number(parsed.port);
    return parsed.protocol === 'http:'
      && !parsed.username
      && !parsed.password
      && Number.isInteger(port)
      && port >= 1
      && port <= 65535
      && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
  } catch {
    return false;
  }
}
const SAFE_GRAPH_ID_RE = /^(?:0x[a-fA-F0-9]{40}\/)?pharmasoins(?:-curated)?$/;
const CURATION_DEFAULT_LABEL = 'automatically curated; not human verified';
const DKG_CURATION_WARNING = 'Source-backed SWM protocols and catalog entries may be automatically curated; not human verified. Review statuses remain distinct and retrieval does not certify clinical correctness. A pharmacist must verify clinical applicability and official sources (OPQ, INESSS, RAMQ, Santé Canada) at use time.';

export function isSafePublicHttpsUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f<>\\]/u.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const unbracketed = host.replace(/^\[|\]$/g, '');
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    if (!host.includes('.')) return false;
    if (/^\d+(?:\.\d+){1,3}$/.test(unbracketed)) return false;
    if (/^0x[a-f0-9]+$/i.test(unbracketed) || /^\[.*\]$/.test(host) || unbracketed.includes(':')) return false;
    if (/(?:^|\.)(?:localhost|local|internal|lan|home)\.?$/i.test(host)) return false;
    return SAFE_HTTP_RE.test(trimmed);
  } catch {
    return false;
  }
}

const CLINICAL_SYNONYMS = [
  ['pharyngite', 'streptocoque', 'strep', 'mal de gorge', 'gorge', 'sore throat', 'amygdalite', 'tonsillitis', 'centor', 'penicilline', 'amoxicilline'],
  ['sinusite', 'rhinosinusite', 'sinus', 'congestion faciale', 'douleur faciale', 'sinus pressure', 'amoxicilline-clavulanate', 'ecoulement purulent'],
  ['conjonctivite', 'oeil rouge', 'yeux', 'ecoulement oculaire', 'paupieres collees', 'pink eye', 'conjunctivitis', 'polymyxine', 'trimethoprime', 'erythromycine', 'tobramycine'],
  ['impetigo', 'croutes', 'lesion cutanee', 'mupirocine', 'acide fusidique', 'fusidic acid'],
  ['morsure', 'morsures', 'mordu', 'bite', 'bites', 'chien', 'chat', 'morsure animale', 'amoxicilline-clavulanate'],
  ['onychomycose', 'ongle', 'mycose ongle', 'champignon', 'nail fungus', 'ciclopirox', 'efinaconazole', 'terbinafine'],
  ['vaginose', 'vaginose bacterienne', 'pertes vaginales', 'gardnerella', 'metronidazole', 'clindamycine', 'bacterial vaginosis'],
  ['dysfonction erectile', 'erectile', 'impotence', 'sildenafil', 'tadalafil', 'vardenafil', 'pde5', 'nitrate'],
  {
    triggers: ['prep', 'ppe', 'vih', 'hiv', 'exposition vih', 'prophylaxie vih', 'prophylaxie post exposition', 'emtricitabine', 'tenofovir', 'truvada'],
    expand: ['prophylaxie', 'prep', 'ppe', 'vih', 'hiv', 'exposition vih', 'emtricitabine', 'tenofovir', 'truvada'],
  },
  {
    triggers: ['douleur', 'douleur legere', 'pain', 'cephalee', 'mal de tete', 'fievre', 'entorse', 'acetaminophene', 'ibuprofene', 'naproxene', 'ains', 'nsaid'],
    expand: ['douleur', 'douleur legere', 'pain', 'cephalee', 'mal de tete', 'fievre', 'entorse', 'acetaminophene', 'ibuprofene', 'naproxene', 'ains', 'nsaid'],
    excludeWhen: ['fievre jaune', 'yellow fever', 'fievre typhoide', 'typhoid fever'],
  },
  ['hypertension', 'hta', 'tension arterielle', 'pression arterielle', 'amlodipine', 'perindopril', 'ramipril', 'valsartan', 'losartan', 'hydrochlorothiazide'],
  ['diabete', 'diabete type 2', 'glycemie', 'hba1c', 'metformine', 'semaglutide', 'empagliflozine', 'sitagliptine', 'insuline'],
  ['dyslipidemie', 'cholesterol', 'ldl', 'statine', 'atorvastatine', 'rosuvastatine', 'ezetimibe'],
  ['asthme', 'inhalateur', 'salbutamol', 'budesonide', 'fluticasone', 'bronchospasme', 'crise respiratoire'],
  ['toux', 'toux aigue', 'toux seche', 'toux grasse', 'cough', 'rhume', 'cold', 'bronchite', 'bronchite aigue', 'expectoration', 'sirop', 'dextromethorphane', 'guaifenesine', 'miel', 'bi ho'],
  ['mpoc', 'bronchite chronique', 'emphyseme', 'tiotropium', 'umeclidinium', 'exacerbation'],
  ['hypothyroidie', 'tsh', 'thyroide', 'levothyroxine', 'synthroid'],
  ['migraine', 'cephalee migraineuse', 'triptan', 'sumatriptan', 'propranolol', 'amitriptyline', 'topiramate'],
  ['anticoagulotherapie', 'anticoagulant', 'warfarine', 'rin', 'inr', 'apixaban', 'rivaroxaban', 'dabigatran', 'edoxaban', 'aod', 'doac'],
  ['tdah', 'deficit attention', 'methylphenidate', 'lisdexamfetamine', 'amphetamine', 'atomoxetine'],
  {
    triggers: ['chlamydia', 'gonorrhee', 'itss', 'ist', 'sti', 'tap', 'cefixime', 'uretrite', 'cervicite'],
    expand: ['chlamydia', 'gonorrhee', 'itss', 'ist', 'sti', 'tap', 'azithromycine', 'doxycycline', 'cefixime'],
  },
  ['influenza', 'grippe', 'oseltamivir', 'tamiflu', 'antiviral'],
  ['zona', 'herpes zoster', 'eruption vesiculaire', 'valacyclovir', 'famciclovir'],
  {
    triggers: ['lyme', 'tique', 'piqure de tique', 'morsure de tique', 'tick bite', 'erytheme migrant'],
    expand: ['lyme', 'tique', 'piqure de tique', 'morsure de tique', 'tick bite', 'doxycycline'],
  },
  ['acne', 'acne mineure', 'comedons', 'peroxyde de benzoyle', 'adapalene'],
  ['aphtes', 'aphtes buccaux', 'ulcere buccal', 'stomatite aphteuse'],
  ['candidose', 'candidose orale', 'candidose cutanee', 'muguet', 'nystatine', 'clotrimazole', 'fluconazole', 'miconazole'],
  ['contraception', 'cou', 'contraception orale urgence', 'contraception hormonale', 'levonorgestrel', 'ulipristal', 'plan b', 'ella'],
  ['dermatite', 'dermatite atopique', 'dermatite de contact', 'eczema', 'hydrocortisone', 'betamethasone'],
  ['dyspepsie', 'reflux', 'rgo', 'brulure estomac', 'ipp', 'pantoprazole', 'omeprazole', 'famotidine'],
  ['erytheme fessier', 'dermite siege', 'oxyde de zinc', 'couche'],
  ['hemorroides', 'saignement rectal', 'prurit anal', 'suppositoire'],
  ['herpes labial', 'feu sauvage', 'bouton de fievre', 'valacyclovir', 'acyclovir'],
  ['nausees', 'vomissements', 'antiemetique', 'nausea', 'vomiting', 'ondansetron', 'metoclopramide'],
  ['nausees grossesse', 'vomissements grossesse', 'nvp', 'pregnancy nausea', 'hyperemese', 'doxylamine', 'pyridoxine', 'diclectin'],
  ['pediculose', 'poux', 'lentes', 'permethrine', 'dimethicone'],
  ['vaginite', 'vaginite a levure', 'candidose vulvovaginale', 'demangeaison vaginale', 'clotrimazole', 'fluconazole'],
  ['infection urinaire', 'cystite', 'dysurie', 'nitrofurantoine', 'trimethoprime', 'fosfomycine'],
  ['rhinite allergique', 'allergie saisonniere', 'eternuements', 'cetirizine', 'fluticasone', 'mometasone'],
  ['cessation tabagique', 'tabagisme', 'nicotine', 'timbre', 'varenicline', 'bupropion'],
  {
    triggers: ['paludisme', 'malaria', 'antipaludeen', 'antimalarial', 'atovaquone', 'proguanil', 'malarone', 'mefloquine', 'chloroquine', 'primaquine'],
    expand: ['paludisme', 'malaria', 'antipaludeen', 'antimalarial', 'atovaquone', 'proguanil', 'malarone', 'mefloquine', 'chloroquine', 'primaquine', 'doxycycline'],
  },
  {
    triggers: ['diarrhee voyageur', 'diarrhee du voyageur', 'travelers diarrhea', 'turista', 'loperamide', 'bismuth', 'subsalicylate', 'rifaximine', 'rifaximin', 'dukoral'],
    expand: ['diarrhee voyageur', 'travelers diarrhea', 'turista', 'loperamide', 'bismuth', 'subsalicylate', 'rifaximine', 'rifaximin', 'azithromycine', 'ciprofloxacine', 'rehydratation', 'dukoral'],
  },
  ['mal aigu des montagnes', 'mal des montagnes', 'altitude', 'haute altitude', 'mountain sickness', 'ams', 'hape', 'hace', 'acetazolamide', 'diamox', 'acclimatation'],
  ['mal des transports', 'cinetose', 'motion sickness', 'scopolamine', 'transderm', 'dimenhydrinate', 'gravol', 'meclizine', 'bonamine', 'decalage horaire', 'jet lag', 'melatonine', 'melatonin'],
  ['sante voyage', 'travel health', 'medecine des voyages', 'travel medicine', 'fievre jaune', 'yellow fever', 'stamaril', 'yf-vax', 'typhoide', 'typhoid', 'vivaxim', 'vivotif', 'typhim', 'hepatite a', 'hepatite b', 'twinrix', 'havrix', 'engerix', 'rage', 'rabies', 'encephalite japonaise', 'japanese encephalitis', 'ixiaro', 'chikungunya', 'ixchiq', 'meningocoque', 'cholera', 'deet', 'icaridine', 'icaridin', 'repulsif', 'insect repellent', 'zika', 'dengue'],
  ['prophylaxie valve', 'endocardite', 'prophylaxie dentaire', 'cytoprotectrice', 'ains', 'perinatalite', 'acide folique'],
  ['pl67', 'loi 67', 'bill 67', 'ramq', 'inesss', 'opq', 'abcpq', 'appsq', 'prescrire', 'evaluation', 'aide-memoire'],
  ['facturation', 'reclamable', 'remuneration', 'tarif', 'honoraires', 'couverture universelle', 'rgam', '6.2.4.1'],
  ['regle 30', 'condition courante', 'conditions courantes', 'annexe i', 'mvl'],
  {
    triggers: ['regle 31', 'prescrire en prevention'],
    expand: ['regle 31', 'prescrire en prevention', 'prophylaxie', 'mal des transports'],
  },
  ['regle 32', 'prise en charge', 'pec', 'maladie chronique'],
  ['regle 38', 'cessation', 'arret de traitement', 'tenue de dossier'],
  ['regle 10', 'opinion pharmaceutique', 'amorce'],
  ['depression', 'depression majeure', 'major depression', 'antidepresseur', 'isrs', 'ssri', 'snri', 'sertraline', 'escitalopram', 'venlafaxine', 'duloxetine', 'bupropion', 'canmat', 'km'],
  ['anxiete', 'anxiete generalisee', 'tag', 'gad', 'generalized anxiety', 'anxiety', 'pregabaline', 'buspirone', 'kl'],
  ['insuffisance cardiaque', 'heart failure', 'hfref', 'hfpef', 'hfmref', 'nt-probnp', 'fraction ejection', 'furosemide', 'sacubitril', 'entresto', 'spironolactone', 'carvedilol', 'bisoprolol', 'eplerenone', 'kn'],
  ['fibrillation auriculaire', 'atrial fibrillation', 'chads-65', 'chads65', 'amiodarone', 'flecainide', 'propafenone', 'dronedarone', 'sotalol', 'arythmie'],
  ['maladie coronarienne', 'syndrome coronarien aigu', 'sca', 'acs', 'angine', 'angina', 'dapt', 'nitroglycerine', 'nitroglycerin', 'ticagrelor', 'prasugrel', 'colcot'],
  ['thromboembolie veineuse', 'tev', 'vte', 'tvp', 'dvt', 'embolie pulmonaire', 'pulmonary embolism', 'thrombophlebite', 'svt', 'fondaparinux', 'enoxaparine', 'enoxaparin', 'dalteparine', 'dalteparin', 'tinzaparine', 'tinzaparin'],
  ['maladie vasculaire', 'mvas', 'pad', 'arteriopathie peripherique', 'avc', 'stroke', 'ict', 'tia', 'insuffisance veineuse', 'cvi', 'abi', 'orthostase', 'hypotension orthostatique', 'midodrine', 'raynaud', 'pericardite', 'pericarditis'],
  ['insuffisance renale', 'irc', 'ckd', 'chronic kidney', 'dfge', 'egfr', 'creatinine', 'clairance', 'cockcroft', 'kdigo', 'albuminurie'],
  ['osteoporose', 'osteoporosis', 'denosumab', 'alendronate', 'risedronate', 'zoledronique', 'fracture', 'vitamine d', 'calcium'],
  ['goutte', 'gout', 'allopurinol', 'colchicine', 'febuxostat', 'acide urique', 'crise de goutte'],
  ['otite', 'otite moyenne aigue', 'otite externe', 'otalgie', 'ear pain', 'ear infection', 'otitis media', 'otitis externa'],
  ['tinea', 'teigne', 'pied d athlete', 'dermatophytose', 'oxyures', 'pinworms', 'pyrantel', 'gale', 'scabies'],
  ['deprescription', 'deprescribing', 'sevrage', 'tapering', 'beers', 'stopp', 'benzodiazepine', 'lorazepam', 'zopiclone'],
  ['obesite', 'obesity', 'gestion poids', 'surpoids', 'liraglutide', 'tirzepatide', 'orlistat'],
  ['douleur chronique', 'chronic pain', 'opioide', 'opioid', 'morphine', 'hydromorphone', 'oxycodone', 'naloxone', 'gabapentine'],
  ['substances designees', 'controlled substances', 'csr', 'sor 2025 242', 'methadone', 'metadol', 'suboxone', 'sublocade', 'kadian', 'fentanyl', 'validite ordonnance', 'tdo', 'oat'],
  ['ecraser', 'broye', 'do not crush', 'sonde enterale', 'enteral tube', 'oros', 'ghost tablet', 'sprinkle', 'saupoudrer', 'niosh', 'concerta', 'biphentin'],
  ['bud', 'dlu', 'stabilite', 'stability', 'ouverture', 'opened', 'nitrostat', 'pradaxa', 'awiqli', 'wegovy', 'mounjaro', 'nuvaring', 'enstilar', 'epipen', 'baqsimi'],
  ['inhalateur', 'inhaler', 'spacer', 'turbuhaler', 'diskus', 'ellipta', 'respimat', 'breezhaler', 'genuair', 'handihaler', 'symbicort', 'inspiolto'],
  ['corticosteroide topique', 'topical steroid', 'potence', 'potency', 'ftu', 'clobetasol', 'mometasone', 'betamethasone', 'desonide', 'clobetasone', 'hydroval'],
  {
    triggers: ['vaccin', 'vaccins', 'vaccination', 'immunisation', 'immunization', 'piq', 'gci', 'ccni', 'naci', 'calendrier vaccinal', 'rattrapage vaccinal', 'regle 42'],
    expand: ['vaccin', 'vaccins', 'vaccination', 'immunisation', 'immunization', 'piq', 'gci', 'ccni', 'naci', 'calendrier', 'rattrapage'],
  },
  {
    triggers: ['shingrix', 'zona-su', 'vaccin zona', 'zoster vaccine'],
    expand: ['shingrix', 'zona-su', 'zona', 'shingles', 'zoster'],
  },
  ['vrs', 'rsv', 'beyfortus', 'nirsevimab', 'ac-vrs', 'arexvy', 'abrysvo', 'mresvia'],
  ['pneumocoque', 'pneumococcal', 'pneu-c', 'pneu-p', 'capvaxive', 'prevnar', 'vaxneuvance', 'pneumovax'],
  ['vph', 'hpv', 'gardasil', 'papillome'],
  ['meningocoque', 'meningococcal', 'men-b', 'men-c', 'men-c-acwy', 'men-c-c', 'bexsero', 'trumenba', 'menactra', 'menveo', 'nimenrix', 'menquadfi', 'neisvac'],
  ['rro', 'rro-var', 'mmr', 'mmrv', 'rougeole', 'rubeole', 'oreillons', 'priorix', 'proquad'],
  ['varicelle', 'varicella', 'varivax', 'varilrix', 'varig'],
  ['rotavirus', 'rotarix', 'rotateq'],
  ['dcat', 'tdap', 'tetanos', 'coqueluche', 'diphterie', 'pediacel', 'infanrix', 'adacel', 'boostrix', 'tig'],
  ['hib', 'haemophilus', 'act-hib'],
  ['fluzone', 'flulaval', 'flumist', 'fluad', 'flucelvax', 'fluviral', 'influvac', 'inf-injectable', 'inf-intranasal', 'arepanrix', 'h5n1'],
  ['covid', 'covid-19', 'comirnaty', 'spikevax', 'nuvaxovid'],
  ['imvamune', 'mpox', 'variole'],
  ['tuberculine', 'tct', 'tubersol', 'bcg'],
  ['immunoglobuline', 'immunoglobulines', 'hbig', 'varig', 'rig', 'tig'],
  ['triglycerides', 'hypertriglyceridemie', 'tg', 'bilan lipidique', 'pancreatite', 'hba1c'],
  ['spotting', 'norethindrone', 'movisse', 'lolo', 'slynd', 'nextstellis'],
  ['gad-7', 'gad7', 'phq-9', 'phq9'],
  ['trouble bipolaire', 'bipolaire', 'bipolar', 'manie', 'lurasidone', 'latuda', 'cariprazine', 'vraylar', 'asenapine', 'saphris'],
  ['schizophrenie', 'schizophrenia', 'psychose', 'clozapine', 'clozaril', 'paliperidone', 'invega', 'aripiprazole', 'abilify', 'brexpiprazole', 'rexulti', 'haloperidol', 'methotrimeprazine', 'nozinan'],
  ['zyprexa', 'olanzapine'],
  ['seroquel', 'quetiapine'],
  ['lamotrigine', 'lamictal', 'sjs', 'ten'],
  ['oxcarbazepine', 'trileptal', 'hla-b1502'],
  ['insomnie', 'insomnia', 'tcc-i', 'cbt-i', 'lemborexant', 'dayvigo', 'daridorexant', 'quviviq', 'doxepine', 'silenor'],
  ['sublinox', 'zolpidem'],
  ['tdah', 'adhd', 'biphentin', 'foquest', 'concerta', 'adderall xr', 'guanfacine', 'intuniv', 'atomoxetine', 'strattera'],
  ['tdo', 'oud', 'buprenorphine', 'suboxone', 'enseignement-naloxone', 'narcan', 'naloxone'],
  ['tua', 'aud', 'acamprosate', 'campral', 'naltrexone', 'revia'],
  ['algie vasculaire', 'cluster headache', 'cephalee abus medicamenteux', 'moh', 'cam', 'erenumab', 'aimovig', 'fremanezumab', 'ajovy', 'galcanezumab', 'emgality', 'rimegepant', 'nurtec', 'ubrogepant', 'ubrelvy', 'atogepant', 'qulipta'],
  ['trintellix', 'vortioxetine', 'viibryd', 'vilazodone', 'manerix', 'moclobemide'],
  ['celexa', 'citalopram'],
  ['prozac', 'fluoxetine'],
  ['maxalt', 'rizatriptan'],
  ['relpax', 'eletriptan'],
  ['zomig', 'zolmitriptan'],
  ['rivotril', 'clonazepam'],
  ['desyrel', 'trazodone'],
  ['methadose', 'metadol', 'methadone'],
  ['arthrose', 'osteoarthritis', 'peg-3', 'kh'],
  ['hyperthyroidie', 'hyperthyroidism', 'graves', 'trab', 'tapazole', 'methimazole', 'propylthiouracil', 'ptu'],
  ['menopause', 'thm', 'mht', 'estradot', 'estrogel', 'vagifem', 'estradiol', 'prometrium', 'progesterone', 'tibella', 'tibolone', 'veozah', 'fezolinetant'],
  ['anemie ferriprive', 'iron deficiency', 'palafer', 'ferrous fumarate', 'reticulocytes', 'cyanocobalamin', 'vitamine b12', 'cholecalciferol'],
  ['diabete type 1', 'type 1 diabetes', 't1d', 'dt1', 'acidocetose', 'dka', 'cetones', 'ketones', 'baqsimi', 'glucagon'],
  ['h pylori', 'pbmt', 'colite ulcereuse', 'maladie crohn', 'mici', 'ibd', 'calprotectine', 'mezavant', 'salofalk', 'azathioprine'],
  ['constipation chronique', 'chronic constipation', 'resotran', 'prucalopride', 'constella', 'linaclotide', 'dicetel', 'pinaverium', 'trimebutine'],
  ['lokelma', 'sodium zirconium cyclosilicate', 'veltassa', 'patiromer', 'sevelamer', 'renvela', 'one-alpha', 'alfacalcidol'],
  ['evenity', 'romosozumab', 'osnuvo', 'teriparatide', 'aclasta', 'zoledronic acid', 'evista', 'raloxifene'],
  ['celebrex', 'celecoxib'],
  ['mobicox', 'meloxicam'],
  ['dilaudid', 'hydromorphone'],
  ['oxyneo', 'oxycodone'],
  ['butrans', 'buprenorphine-transdermal'],
  ['nucynta', 'tapentadol'],
  ['actonel', 'risedronate'],
  ['losec', 'omeprazole'],
  ['nexium', 'esomeprazole'],
  ['pariet', 'rabeprazole'],
  ['dexilant', 'dexlansoprazole'],
  ['pentasa', 'mesalamine'],
  ['tresiba', 'insulin-degludec'],
  ['awiqli', 'insulin-icodec'],
  ['diamicron', 'diamicron mr', 'gliclazide'],
  ['mounjaro', 'tirzepatide'],
];

const STOPWORDS = new Set([
  'avec', 'dans', 'pour', 'sans', 'plus', 'chez', 'sous', 'entre', 'vers', 'mais', 'donc',
  'les', 'des', 'une', 'de', 'du', 'en', 'et', 'la', 'le', 'ou', 'au',
  'the', 'and', 'for', 'with', 'from', 'patient', 'patiente', 'symptome',
  'symptomes', 'jours', 'jour', 'depuis', 'tout', 'tous', 'tres', 'bien', 'avoir', 'etre',
]);

function scrubString(value, max = 360) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(RAMQ_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(PHONE_RE, ' ')
    .replace(POSTAL_RE, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function norm(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
}

function decodeNtLiteral(binding) {
  if (typeof binding !== 'string') return binding?.value;
  if (binding.startsWith('"')) {
    try {
      const parsed = JSON.parse(binding);
      return typeof parsed === 'string' ? parsed : undefined;
    } catch {
      try {
        const cleaned = binding.replace(/@[A-Za-z][A-Za-z-]*$/u, '').replace(/\^\^<[^>]*>$/u, '');
        const parsed = JSON.parse(cleaned);
        return typeof parsed === 'string' ? parsed : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return binding;
}

function bindingLang(raw) {
  if (typeof raw === 'string') {
    const m = /@([A-Za-z][A-Za-z-]*)$/u.exec(raw);
    return m ? m[1].toLowerCase() : null;
  }
  if (raw && typeof raw === 'object' && typeof raw['xml:lang'] === 'string') {
    return raw['xml:lang'].toLowerCase();
  }
  return null;
}

function splitList(raw, maxItems, maxLen = 80) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((item) => scrubString(String(item || ''), maxLen)).filter(Boolean))].slice(0, maxItems);
  }
  if (typeof raw !== 'string') return [];
  return [...new Set(
    raw.split(/[,;\n]+/).map((item) => scrubString(item, maxLen)).filter(Boolean),
  )].slice(0, maxItems);
}

function expandTerms(parts) {
  const base = new Set();
  const phrase = parts.map((p) => norm(p)).filter(Boolean).join(' ');
  for (const tok of phrase.split(/\s+/u)) {
    if (tok.length >= 2 && !STOPWORDS.has(tok)) base.add(tok);
  }
  const expanded = new Set(base);
  for (const rawCluster of CLINICAL_SYNONYMS) {
    const isArray = Array.isArray(rawCluster);
    const rawTriggers = isArray ? rawCluster : (rawCluster.triggers || []);
    const rawExpand = isArray ? rawCluster : (rawCluster.expand || rawTriggers);
    const rawExclude = isArray ? [] : (rawCluster.excludeWhen || []);

    let triggerPhrase = phrase;
    for (const ex of rawExclude) {
      const exNorm = norm(ex);
      if (exNorm) triggerPhrase = triggerPhrase.split(exNorm).join(' ');
    }
    const triggerToks = new Set(triggerPhrase.split(/\s+/u).filter((t) => t.length >= 2 && !STOPWORDS.has(t)));

    const hit = rawTriggers.some((item) => {
      const entry = norm(item);
      if (!entry) return false;
      return entry.includes(' ') ? triggerPhrase.includes(entry) : triggerToks.has(entry);
    });
    if (hit) {
      for (const item of rawExpand) {
        const entry = norm(item);
        for (const tok of entry.split(/\s+/u)) {
          if (tok.length >= 2 && !STOPWORDS.has(tok)) expanded.add(tok);
        }
      }
    }
  }
  return { base: [...base], expanded: [...expanded], phrase };
}

function scoreMatch(haystack, terms) {
  const n = norm(haystack);
  if (!n) return 0;
  let score = 0;
  if (terms.phrase && terms.phrase.length >= 4 && n.includes(terms.phrase)) score += 10;
  const words = new Set(n.split(/\s+/u));
  for (const t of terms.base) {
    if (words.has(t)) score += 5;
    else if (n.includes(t)) score += 3;
  }
  for (const t of terms.expanded) {
    if (terms.base.includes(t)) continue;
    if (words.has(t)) score += 2.5;
    else if (n.includes(t)) score += 1.5;
  }
  return score;
}

export function shouldQueryClinicalKnowledge({ task = 'analyze', scrubbed = null, routineNewFile = false } = {}) {
  if (routineNewFile) return false;
  if (!VALID_TASKS.has(String(task || ''))) return false;
  if (!scrubbed || typeof scrubbed !== 'object') return false;
  if (scrubString(scrubbed.motif, 120)) return true;
  if (scrubString(scrubbed.associated, 120)) return true;
  if (scrubString(scrubbed.tried, 120)) return true;
  if (scrubString(scrubbed.pharmacistClarification, 120)) return true;
  if (Array.isArray(scrubbed.labs) && scrubbed.labs.length > 0) return true;
  if (Array.isArray(scrubbed.vitals) && scrubbed.vitals.length > 0) return true;
  if (scrubbed.category && scrubbed.category !== 'nouveau-dossier') return true;
  return false;
}

export function extractClinicalConceptKeys(rawText) {
  const phrase = norm(rawText);
  if (!phrase) return [];
  const tokens = new Set(phrase.split(/\s+/u).filter((t) => t.length >= 2 && !STOPWORDS.has(t)));
  const concepts = [];
  for (let i = 0; i < CLINICAL_SYNONYMS.length; i += 1) {
    const rawCluster = CLINICAL_SYNONYMS[i];
    const isArray = Array.isArray(rawCluster);
    const rawTriggers = isArray ? rawCluster : (rawCluster.triggers || []);
    const rawExclude = isArray ? [] : (rawCluster.excludeWhen || []);
    let triggerPhrase = phrase;
    for (const ex of rawExclude) {
      const exNorm = norm(ex);
      if (exNorm) triggerPhrase = triggerPhrase.split(exNorm).join(' ');
    }
    const triggerToks = new Set(triggerPhrase.split(/\s+/u).filter((t) => t.length >= 2 && !STOPWORDS.has(t)));
    const hit = rawTriggers.some((item) => {
      const entry = norm(item);
      if (!entry) return false;
      return entry.includes(' ') ? triggerPhrase.includes(entry) : triggerToks.has(entry);
    });
    if (hit) concepts.push(`syn:${i}`);
  }
  const RISK_TOKEN_RE = /\b(?:dfge|egfr|clcr|crcl|creatinine|creatinin|grossesse|allaitement|enceinte|dialyse|cirrhose|penicilline|amoxicilline|sulfamide|ains|warfarine|warfarin|apixaban|rivaroxaban|dabigatran|edoxaban|lithium|digoxine|methotrexate|amiodarone|insuline|rin|inr)\b/gu;
  for (const m of phrase.match(RISK_TOKEN_RE) ?? []) {
    concepts.push(`risk:${m}`);
  }
  return [...new Set(concepts)].sort();
}

export function knowledgeQueryFingerprint(queryPayload = {}) {
  const language = queryPayload?.language === 'en' ? 'en' : 'fr';
  const normList = (arr) => [...new Set(
    (Array.isArray(arr) ? arr : [])
      .map((x) => norm(x))
      .filter(Boolean),
  )].sort();
  const categories = normList([
    ...(queryPayload?.category ? [queryPayload.category] : []),
    ...(Array.isArray(queryPayload?.categories) ? queryPayload.categories : []),
  ]);
  const canonical = {
    language,
    query: norm(queryPayload?.query || ''),
    motifs: normList(queryPayload?.motifs),
    medications: normList(queryPayload?.medications),
    categories,
    ...(Array.isArray(queryPayload?.allergies) && queryPayload.allergies.length
      ? { allergies: normList(queryPayload.allergies) }
      : {}),
  };
  return JSON.stringify(canonical);
}

export function validateCachedDkgContext(cached, expectedFingerprint) {
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) return null;
  if (!expectedFingerprint || cached.queryFingerprint !== expectedFingerprint) return null;
  if (!cached.promptBlock || typeof cached.promptBlock !== 'object' || Array.isArray(cached.promptBlock)) return null;
  let serializedLen = 0;
  try {
    serializedLen = JSON.stringify(cached.promptBlock).length;
  } catch {
    return null;
  }
  if (!serializedLen || serializedLen > 4200) return null;
  const safeCitations = Array.isArray(cached.citations)
    ? cached.citations
        .filter((c) => c && typeof c === 'object' && isSafePublicHttpsUrl(c.url))
        .slice(0, 12)
    : [];
  const prevMeta = cached.knowledgeMeta && typeof cached.knowledgeMeta === 'object' && !Array.isArray(cached.knowledgeMeta)
    ? cached.knowledgeMeta
    : {};
  return {
    promptBlock: cached.promptBlock,
    knowledgeMeta: {
      ...prevMeta,
      reusedCache: true,
    },
    citations: safeCitations,
    queryFingerprint: expectedFingerprint,
  };
}

function buildKnowledgeQuery({ scrubbed, extra = {} }) {
  const language = scrubbed?.locale === 'en' ? 'en' : 'fr';
  const motifs = splitList(
    [
      scrubbed?.motif || '',
      extra?.conditionsText || '',
      Array.isArray(scrubbed?.extractedConditions) ? scrubbed.extractedConditions.join(', ') : '',
    ].filter(Boolean).join(', '),
    6,
    120,
  );
  const medications = splitList(
    [
      ...(Array.isArray(scrubbed?.extractedMeds) ? scrubbed.extractedMeds : []),
      scrubbed?.tried || '',
      extra?.medsText || '',
    ].filter(Boolean).join(', '),
    10,
    80,
  );
  const rawAllergies = splitList(scrubbed?.allergies || '', 8, 80)
    .filter((a) => !/^(?:aucun[e]?|none|n\/a|ras|rien)$/iu.test(a));

  const structuredTriggerHints = [];
  const pregVal = norm(scrubbed?.pregnant || '');
  const bfVal = norm(scrubbed?.breastfeeding || '');
  if (pregVal === 'yes' || pregVal === 'oui' || pregVal === 'true') {
    structuredTriggerHints.push('grossesse pregnancy');
  }
  if (bfVal === 'yes' || bfVal === 'oui' || bfVal === 'true') {
    structuredTriggerHints.push('allaitement lactation');
  }
  const ageBandRaw = String(scrubbed?.ageBand ?? extra?.metrics?.ageBand ?? '').trim();
  const ageBandMatch = /^(\d{1,3})\s*[-–]\s*(\d{1,3})/.exec(ageBandRaw);
  const exactAgeNum = Number(extra?.metrics?.ageYears ?? scrubbed?.ageYears);
  if ((Number.isFinite(exactAgeNum) && exactAgeNum > 0 && exactAgeNum < 18) || (ageBandMatch && Number(ageBandMatch[2]) < 18)) {
    structuredTriggerHints.push('pediatrique pediatric enfant');
  }
  const egfrMetric = Number(extra?.metrics?.egfr ?? extra?.metrics?.egfrCkdEpi?.value ?? extra?.metrics?.dfge?.value);
  const crclMetric = Number(extra?.metrics?.crcl ?? extra?.metrics?.clcr?.value);
  const hasLowRenalLab = Array.isArray(scrubbed?.labs) && scrubbed.labs.some((l) => {
    const ln = norm(l?.name || l?.analyte || l?.key || '');
    const lv = Number(String(l?.value ?? '').replace(',', '.'));
    return (/(?:dfge|egfr|clcr|crcl)/.test(ln) && Number.isFinite(lv) && lv > 0 && lv < 60)
      || (/creatinin/.test(ln) && Number.isFinite(lv) && lv > 130);
  });
  if ((Number.isFinite(egfrMetric) && egfrMetric > 0 && egfrMetric < 60)
    || (Number.isFinite(crclMetric) && crclMetric > 0 && crclMetric < 60)
    || hasLowRenalLab) {
    structuredTriggerHints.push('renal dfge clcr sadmans');
  }
  const rawDinBlob = [scrubbed?.motif, scrubbed?.pharmacistClarification, extra?.medsText, ...medications].filter(Boolean).join(' ');
  if (/\b\d{8}\b/.test(rawDinBlob)) {
    structuredTriggerHints.push('rappel recall');
  }

  const query = scrubString(
    [
      scrubbed?.motif,
      scrubbed?.associated,
      scrubbed?.tried,
      scrubbed?.pharmacistClarification,
      extra?.conditionsText,
      typeof extra?.evalNotes === 'string' ? extra.evalNotes.slice(0, 140) : '',
      typeof extra?.interventionNotes === 'string' ? extra.interventionNotes.slice(0, 140) : '',
      ...structuredTriggerHints,
    ].filter(Boolean).join(' '),
    420,
  );

  const baseQuery = scrubString(
    [
      scrubbed?.motif,
      scrubbed?.associated,
      scrubbed?.tried,
      extra?.conditionsText,
    ].filter(Boolean).join(' '),
    360,
  );
  const clinicalConcepts = extractClinicalConceptKeys(
    [
      scrubbed?.motif,
      scrubbed?.associated,
      scrubbed?.tried,
      scrubbed?.pharmacistClarification,
      extra?.conditionsText,
      extra?.medsText,
      extra?.evalNotes,
      extra?.interventionNotes,
    ].filter(Boolean).join(' '),
  );

  return {
    query,
    motifs,
    category: scrubString(scrubbed?.category || '', 60),
    medications,
    allergies: rawAllergies,
    language,
    baseQuery,
    clinicalConcepts,
  };
}

function compactProtocolForPrompt(p) {
  return {
    id: scrubString(p.id || '', 80),
    title: scrubString(p.title || '', 160),
    ...(p.framework ? { framework: scrubString(p.framework, 60) } : {}),
    verificationStatus: scrubString(p.verificationStatus || 'unverified', 60) || 'unverified',
    curationLabel: scrubString(p.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
    ...(p.description ? { description: scrubString(p.description, 240) } : {}),
    ...(p.regulatoryEligibility ? {
      regulatoryEligibility: {
        framework: scrubString(p.regulatoryEligibility.framework || '', 60),
        activeLawSummary: scrubString(p.regulatoryEligibility.activeLawSummary || '', 240),
        physicianCommunicationRequired: Boolean(p.regulatoryEligibility.physicianCommunicationRequired),
        prerequisites: (p.regulatoryEligibility.prerequisites || []).slice(0, 4).map((x) => scrubString(x, 120)),
        legalExclusions: (p.regulatoryEligibility.legalExclusions || []).slice(0, 4).map((x) => scrubString(x, 120)),
        ...(Array.isArray(p.regulatoryEligibility.documentationRequired) && p.regulatoryEligibility.documentationRequired.length ? {
          documentationRequired: p.regulatoryEligibility.documentationRequired.slice(0, 3).map((x) => scrubString(x, 120)),
        } : {}),
      },
    } : {}),
    ...(Array.isArray(p.pl67Checklist) && p.pl67Checklist.length ? {
      pl67Checklist: p.pl67Checklist.slice(0, 4).map((x) => scrubString(x, 120)),
    } : {}),
    ...(Array.isArray(p.redFlags) && p.redFlags.length ? {
      redFlags: p.redFlags.slice(0, 6).map((rf) => ({
        severity: scrubString(rf.severity || '', 24),
        label: scrubString(rf.label || '', 140),
      })),
    } : {}),
    ...(Array.isArray(p.decisionTree) && p.decisionTree.length ? {
      decisionTree: p.decisionTree.slice(0, 5).map((d) => ({
        outcome: scrubString(d.outcome || '', 40),
        label: scrubString(d.label || '', 120),
        rationale: scrubString(d.rationale || '', 160),
      })),
    } : {}),
    ...(Array.isArray(p.therapeuticOptions) && p.therapeuticOptions.length ? {
      therapeuticOptions: p.therapeuticOptions.slice(0, 5).map((t) => ({
        line: scrubString(t.line || '', 32),
        medicationInn: scrubString(t.medicationInn || '', 80),
        regimen: scrubString(t.regimen || '', 180),
        duration: scrubString(t.duration || '', 80),
        cautions: scrubString(t.cautions || '', 140),
      })),
    } : {}),
    ...(Array.isArray(p.nonPharmacologic) && p.nonPharmacologic.length ? {
      nonPharmacologic: p.nonPharmacologic.slice(0, 4).map((x) => scrubString(x, 120)),
    } : {}),
    ...(Array.isArray(p.followUpPlan) && p.followUpPlan.length ? {
      followUpPlan: p.followUpPlan.slice(0, 3).map((f) => ({
        timeframe: scrubString(f.timeframe || '', 80),
        criteria: scrubString(f.criteria || '', 120),
        actionIfNotImproved: scrubString(f.actionIfNotImproved || '', 120),
      })),
    } : {}),
  };
}

function compactDecisionTreeForPrompt(t) {
  return {
    id: scrubString(t.id || '', 80),
    title: scrubString(t.title || '', 160),
    ...(t.framework ? { framework: scrubString(t.framework, 60) } : {}),
    ...(t.coverageRegime ? { coverageRegime: scrubString(t.coverageRegime, 80) } : {}),
    ...(Array.isArray(t.rules) && t.rules.length ? {
      rules: t.rules.slice(0, 4).map((r) => scrubString(r, 60)).filter(Boolean),
    } : {}),
    curationLabel: scrubString(t.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
    ...(t.disclaimer ? { disclaimer: scrubString(t.disclaimer, 220) } : {}),
    ...(Array.isArray(t.compactSteps) && t.compactSteps.length ? {
      compactSteps: t.compactSteps.slice(0, 5).map((s) => scrubString(s, 200)).filter(Boolean),
    } : {}),
    ...(Array.isArray(t.particularities) && t.particularities.length ? {
      particularities: t.particularities.slice(0, 4).map((x) => scrubString(x, 160)).filter(Boolean),
    } : {}),
    ...(Array.isArray(t.nonCumulation) && t.nonCumulation.length ? {
      nonCumulation: t.nonCumulation.slice(0, 3).map((x) => scrubString(x, 180)).filter(Boolean),
    } : {}),
    ...(Array.isArray(t.nodes) && t.nodes.length ? {
      nodes: t.nodes.slice(0, 6).map((n) => ({
        ...(n.factKey ? { factKey: scrubString(n.factKey, 60) } : {}),
        ...(n.question ? { question: scrubString(n.question, 160) } : {}),
        ...(n.yesNext ? { yesNext: scrubString(n.yesNext, 60) } : {}),
        ...(n.noNext ? { noNext: scrubString(n.noNext, 60) } : {}),
        ...(n.trackA ? { trackA: scrubString(n.trackA, 60) } : {}),
        ...(n.trackB ? { trackB: scrubString(n.trackB, 60) } : {}),
      })),
    } : {}),
  };
}

function compactBillingForPrompt(act) {
  return {
    id: scrubString(act.id || '', 80),
    title: scrubString(act.title || '', 160),
    feeAmountCad: Number(act.feeAmountCad) || 0,
    feeUnit: scrubString(act.feeUnit || '', 60),
    legalInstrument: scrubString(act.legalInstrument || '', 20),
    claimability: scrubString(act.claimability || '', 40),
    ...(act.category ? { category: scrubString(act.category, 60) } : {}),
    curationLabel: scrubString(act.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactActivityForPrompt(act) {
  return {
    id: scrubString(act.id || '', 80),
    title: scrubString(act.title || '', 160),
    category: scrubString(act.category || '', 60),
    status: scrubString(act.status || '', 40),
    ...(act.legalBasis ? { legalBasis: scrubString(act.legalBasis, 240) } : {}),
    curationLabel: scrubString(act.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactQuestionForPrompt(q) {
  return {
    id: scrubString(q.id || '', 80),
    question: scrubString(q.question || '', 200),
    ...(q.relatedActivityIds?.length ? { relatedActivityIds: q.relatedActivityIds.slice(0, 4).map((a) => scrubString(a, 80)) } : {}),
    curationLabel: scrubString(q.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactClinicalEvidenceForPrompt(ev) {
  return {
    id: scrubString(ev.id || '', 80),
    ...(ev.sourceId ? { sourceId: scrubString(ev.sourceId, 60) } : {}),
    ...(ev.clinicalScope ? { clinicalScope: scrubString(ev.clinicalScope, 60) } : {}),
    title: scrubString(ev.title || '', 160),
    ...(ev.summary ? { summary: scrubString(ev.summary, 220) } : {}),
    ...(Array.isArray(ev.clinicalTakeaways) && ev.clinicalTakeaways.length ? {
      clinicalTakeaways: ev.clinicalTakeaways.slice(0, 3).map((t) => scrubString(t, 150)).filter(Boolean),
    } : {}),
    ...(Array.isArray(ev.relatedBillingActIds) && ev.relatedBillingActIds.length ? {
      relatedBillingActIds: ev.relatedBillingActIds.slice(0, 3).map((b) => scrubString(b, 80)).filter(Boolean),
    } : {}),
    ...(ev.stale ? { stale: true } : {}),
    curationLabel: scrubString(ev.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactDrugReferenceForPrompt(dr) {
  return {
    id: scrubString(dr.id || '', 80),
    inn: scrubString(dr.inn || '', 100),
    ...(dr.therapeuticClass ? { therapeuticClass: scrubString(dr.therapeuticClass, 100) } : {}),
    ...(Array.isArray(dr.dpdSampleDins) && dr.dpdSampleDins.length ? {
      dpdSampleDins: dr.dpdSampleDins.slice(0, 2).map((d) => scrubString(d, 16)).filter(Boolean),
    } : {}),
    ...(dr.boxedWarnings ? { boxedWarnings: scrubString(dr.boxedWarnings, 180) } : {}),
    ...(dr.renalHepaticDosing ? { renalHepaticDosing: scrubString(dr.renalHepaticDosing, 180) } : {}),
    ...(Array.isArray(dr.keyInteractions) && dr.keyInteractions.length ? {
      keyInteractions: dr.keyInteractions.slice(0, 2).map((k) => scrubString(k, 130)).filter(Boolean),
    } : {}),
    ...(dr.pregnancyLactation ? { pregnancyLactation: scrubString(dr.pregnancyLactation, 160) } : {}),
    curationLabel: scrubString(dr.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactTravelDestinationForPrompt(td) {
  return {
    id: scrubString(td.id || '', 80),
    ...(td.iso2 ? { iso2: scrubString(td.iso2, 8) } : {}),
    name: scrubString(td.name || td.id || '', 100),
    ...(Array.isArray(td.recommendedVaccines) && td.recommendedVaccines.length ? {
      recommendedVaccines: td.recommendedVaccines.slice(0, 6).map((v) => scrubString(v, 60)).filter(Boolean),
    } : {}),
    ...(Array.isArray(td.requiredVaccines) && td.requiredVaccines.length ? {
      requiredVaccines: td.requiredVaccines.slice(0, 4).map((v) => scrubString(v, 60)).filter(Boolean),
    } : {}),
    ...(td.yellowFeverRequirement ? { yellowFeverRequirement: scrubString(td.yellowFeverRequirement, 160) } : {}),
    malariaRisk: scrubString(td.malariaRisk || 'none', 32),
    ...(td.malariaProphylaxisGuidance ? { malariaProphylaxisGuidance: scrubString(td.malariaProphylaxisGuidance, 180) } : {}),
    ...(td.altitudeRisk ? { altitudeRisk: scrubString(td.altitudeRisk, 140) } : {}),
    ...(td.travelersDiarrheaRisk ? { travelersDiarrheaRisk: scrubString(td.travelersDiarrheaRisk, 24) } : {}),
    curationLabel: scrubString(td.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactPiqVaccineForPrompt(v) {
  return {
    id: scrubString(v.id || '', 80),
    piqCode: scrubString(v.piqCode || v.id || '', 60),
    name: scrubString(v.name || v.piqCode || v.id || '', 120),
    ...(Array.isArray(v.commercialNames) && v.commercialNames.length ? {
      commercialNames: v.commercialNames.slice(0, 5).map((b) => scrubString(b, 60)).filter(Boolean),
    } : {}),
    ...(Array.isArray(v.coverageCodes) && v.coverageCodes.length ? {
      coverageCodes: v.coverageCodes.slice(0, 3).map((c) => scrubString(c, 8)).filter(Boolean),
    } : {}),
    ...(v.coverageSummary?.summary ? { coverageSummary: scrubString(v.coverageSummary.summary, 200) } : {}),
    ...(Array.isArray(v.indications) && v.indications.length ? {
      indications: v.indications.slice(0, 4).map((ind) => ({
        code: scrubString(ind.code || '', 4),
        population: scrubString(ind.population || '', 100),
        criteria: scrubString(ind.criteria || '', 150),
      })),
    } : {}),
    ...(Array.isArray(v.dosingSchedules) && v.dosingSchedules.length ? {
      dosingSchedules: v.dosingSchedules.slice(0, 3).map((ds) => ({
        population: scrubString(ds.population || '', 100),
        doses: scrubString(ds.doses || '', 60),
        route: scrubString(ds.route || '', 40),
        schedule: scrubString(ds.schedule || '', 150),
      })),
    } : {}),
    ...(Array.isArray(v.contraindications) && v.contraindications.length ? {
      contraindications: v.contraindications.slice(0, 2).map((c) => scrubString(c, 130)).filter(Boolean),
    } : {}),
    ...(v.piqUpdatedDate ? { piqUpdatedDate: scrubString(v.piqUpdatedDate, 20) } : {}),
    curationLabel: scrubString(v.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactLabIntervalForPrompt(li) {
  const ranges = Array.isArray(li.referenceRanges) ? li.referenceRanges : [];
  const primary = ranges[0] || null;
  return {
    id: scrubString(li.id || '', 80),
    analyteCode: scrubString(li.analyteCode || '', 48),
    name: scrubString(li.name || li.analyteCode || li.id || '', 120),
    panel: scrubString(li.panel || '', 40),
    siUnit: scrubString(li.siUnit ?? '', 32),
    ...(primary ? {
      primaryRange: {
        population: scrubString(primary.population || '', 120),
        low: typeof primary.low === 'number' && Number.isFinite(primary.low) ? primary.low : null,
        high: typeof primary.high === 'number' && Number.isFinite(primary.high) ? primary.high : null,
      },
    } : {}),
    ...(li.criticalThresholds ? {
      criticalThresholds: {
        low: typeof li.criticalThresholds.low === 'number' && Number.isFinite(li.criticalThresholds.low) ? li.criticalThresholds.low : null,
        high: typeof li.criticalThresholds.high === 'number' && Number.isFinite(li.criticalThresholds.high) ? li.criticalThresholds.high : null,
        action: scrubString(li.criticalThresholds.action || '', 180),
      },
    } : {}),
    ...(li.clinicalSignificance?.pharmacistRole ? {
      pharmacistRole: scrubString(li.clinicalSignificance.pharmacistRole, 180),
    } : {}),
    ...(li.samplingNotes ? { samplingNotes: scrubString(li.samplingNotes, 150) } : {}),
    curationLabel: scrubString(li.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactLabRequisitionForPrompt(lr) {
  return {
    id: scrubString(lr.id || '', 80),
    entryType: scrubString(lr.entryType || 'requisition-test', 30),
    ...(lr.formNumber ? { formNumber: scrubString(lr.formNumber, 32) } : {}),
    ...(Array.isArray(lr.formNumbers) && lr.formNumbers.length ? { formNumbers: lr.formNumbers.slice(0, 2) } : {}),
    ...(Array.isArray(lr.labCodes) && lr.labCodes.length ? { labCodes: lr.labCodes.slice(0, 6) } : {}),
    name: scrubString(lr.title || lr.name || lr.id || '', 120),
    ...(lr.tubeOrMedium ? { tubeOrMedium: scrubString(lr.tubeOrMedium, 120) } : {}),
    ...(lr.pharmacistOrderingScope ? { scope: scrubString(lr.pharmacistOrderingScope, 32) } : {}),
    ...(lr.pharmacistFollowUpRole ? { followUpRole: scrubString(lr.pharmacistFollowUpRole, 180) } : {}),
    ...(lr.recommendedTiming ? { timing: scrubString(lr.recommendedTiming, 160) } : {}),
    ...(Array.isArray(lr.recommendedTestIds) && lr.recommendedTestIds.length ? { recommendedTestIds: lr.recommendedTestIds.slice(0, 6) } : {}),
    curationLabel: scrubString(lr.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactDrugInteractionForPrompt(di) {
  return {
    id: scrubString(di.id || '', 90),
    pair: scrubString(`${di.objectDrug || ''} + ${di.precipitantDrug || ''}`, 140),
    severity: scrubString(di.severity || '', 24),
    interactionType: scrubString(di.interactionType || 'drug-drug', 24),
    managementGuidance: scrubString(di.managementGuidance || '', 260),
    ...(di.quebecContextNote ? { quebecContextNote: scrubString(di.quebecContextNote, 180) } : {}),
    emergencyNotice: '911 / Info-Santé 811',
    curationLabel: scrubString(di.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

export function compactLactationPregnancyForPrompt(lp) {
  return {
    id: scrubString(lp.id || '', 90),
    drug: scrubString(lp.drugName || lp.id || '', 120),
    lactationRiskTier: scrubString(lp.lactationRiskTier || lp.lactationCompatibility || '', 40),
    pregnancyRiskCategory: scrubString(lp.pregnancyRiskCategory || '', 40),
    ...(lp.teratogenicityFlag ? { teratogenicityFlag: true } : {}),
    ...(lp.relativeInfantDosePercent ? { rid: scrubString(lp.relativeInfantDosePercent, 40) } : {}),
    lactationSummary: scrubString(lp.lactationSummary || '', 340),
    pregnancySummary: scrubString(lp.pregnancySummary || '', 340),
    ...(lp.saferAlternative ? { saferAlternative: scrubString(lp.saferAlternative, 160) } : {}),
    ...(lp.healthCanadaDivergenceNote ? { hcNote: scrubString(lp.healthCanadaDivergenceNote, 180) } : {}),
    emergencyNotice: '911 / Info-Santé 811',
    curationLabel: scrubString(lp.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

export function compactPediatricDosingForPrompt(pd) {
  return {
    id: scrubString(pd.id || '', 90),
    drug: scrubString(pd.drugName || pd.id || '', 120),
    minAgeMonths: Number.isInteger(pd.minAgeMonths) ? pd.minAgeMonths : 0,
    weightBasedDose: scrubString(pd.weightBasedDose || '', 180),
    maxSingleDose: scrubString(pd.maxSingleDose || '', 100),
    maxDailyCap: scrubString(pd.maxDailyCap || '', 100),
    canadianConcentrations: Array.isArray(pd.canadianConcentrations)
      ? pd.canadianConcentrations.slice(0, 4).map((c) => scrubString(c, 80)).filter(Boolean)
      : [],
    reconstitutionStorage: scrubString(pd.reconstitutionBud?.storageMode || pd.reconstitutionStorage || '', 48),
    ...(pd.reconstitutionBud?.budDays != null ? { budDays: Number(pd.reconstitutionBud.budDays) } : {}),
    storageInstructions: scrubString(pd.reconstitutionBud?.storageInstructions || pd.storageInstructions || '', 180),
    ...(pd.concentrationSafetyWarning ? { concentrationSafetyWarning: scrubString(pd.concentrationSafetyWarning, 180) } : {}),
    hardExclusions: 'Avoid codeine/tramadol <18y, ASA <18y (viral/Reye), OTC cough/cold <6y, benzocaine <2y, honey <12mo; fever <3mo = ED/911',
    emergencyNotice: '911 / Info-Santé 811 / CAPQ 1-800-463-5060',
    curationLabel: scrubString(pd.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

export function compactRenalHepaticDosingForPrompt(rh) {
  return {
    id: scrubString(rh.id || '', 90),
    drug: scrubString(rh.drugName || rh.id || '', 120),
    renalMetric: scrubString(rh.renalMetric || '', 40),
    cutoff: scrubString(rh.renalContraindicationCutoff || '', 200),
    hepatic: scrubString(rh.hepaticChildPughGuidance || '', 200),
    ...(rh.saferAlternative ? { saferAlternative: scrubString(rh.saferAlternative, 140) } : {}),
    ...(rh.sadmansLetter ? { sadmansLetter: scrubString(rh.sadmansLetter, 32) } : {}),
    emergencyNotice: '911 / Info-Santé 811',
    curationLabel: scrubString(rh.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

export function compactCounterMatrixForPrompt(cm) {
  const base = {
    id: scrubString(cm.id || '', 90),
    matrixKind: scrubString(cm.matrixKind || '', 40),
    label: scrubString(cm.label || cm.id || '', 160),
    ...(cm.actionFlag ? { actionFlag: scrubString(cm.actionFlag, 48) } : {}),
    ...(cm.potencyClass ? { potencyClass: scrubString(cm.potencyClass, 12) } : {}),
    ...(cm.openedInUseBud ? { bud: scrubString(cm.openedInUseBud, 160) } : {}),
    ...(cm.inUseTempRange ? { tempRange: scrubString(cm.inUseTempRange, 100) } : {}),
    ...(cm.clinicalHazard ? { hazard: scrubString(cm.clinicalHazard, 200) } : {}),
    ...(cm.enteralTubeGuidance ? { enteral: scrubString(cm.enteralTubeGuidance, 140) } : {}),
    ...(cm.saferAlternative ? { alternative: scrubString(cm.saferAlternative, 140) } : {}),
    ...(cm.primingAndShaking ? { priming: scrubString(cm.primingAndShaking, 140) } : {}),
    ...(cm.inspiratoryFlowAndTechnique ? { technique: scrubString(cm.inspiratoryFlowAndTechnique, 160) } : {}),
    ...(cm.anatomicalAndDurationCap ? { cap: scrubString(cm.anatomicalAndDurationCap, 180) } : {}),
    ...(cm.counselingNotes ? { counseling: scrubString(cm.counselingNotes, 160) } : {}),
    emergencyNotice: (() => {
      let notice = scrubString(cm.emergencyGuidance || '911 / Info-Santé 811 / CAPQ', 260) || '911 / Info-Santé 811';
      if (!/911/.test(notice) || !/811/.test(notice)) {
        notice = `${notice} — 911 / Info-Santé 811`;
      }
      return notice;
    })(),
    curationLabel: scrubString(cm.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
  return base;
}

export function compactSickDayRuleForPrompt(sd) {
  return {
    id: scrubString(sd.id || '', 90),
    sadmansLetter: scrubString(sd.sadmansLetter || '', 32),
    holdTriggers: scrubString(sd.holdTriggers || '', 180),
    restartGuidance: scrubString(sd.restartGuidance || '', 180),
    ...(sd.euglycemicDkaWarning ? { euglycemicDkaWarning: scrubString(sd.euglycemicDkaWarning, 180) } : {}),
    specialWarnings: scrubString(sd.specialWarnings || '', 180),
    emergencyNotice: '911 / Info-Santé 811',
    curationLabel: scrubString(sd.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function compactSafetyAlertForPrompt(sa) {
  return {
    id: scrubString(sa.id || '', 80),
    nid: scrubString(sa.nid || '', 20),
    publishedAt: scrubString(sa.publishedAt || '', 20),
    recallClass: scrubString(sa.recallClass || '', 24),
    category: scrubString(sa.category || '', 40),
    title: scrubString(sa.title || '', 180),
    product: scrubString(sa.product || '', 160),
    issue: scrubString(sa.issue || '', 140),
    actionSummary: scrubString(sa.actionSummary || '', 220),
    ...(Array.isArray(sa.matchedInns) && sa.matchedInns.length ? {
      matchedInns: sa.matchedInns.slice(0, 4).map((m) => scrubString(m, 60)).filter(Boolean),
    } : {}),
    ...(Array.isArray(sa.dins) && sa.dins.length ? { dins: sa.dins.slice(0, 4) } : {}),
    curationLabel: scrubString(sa.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  };
}

function localizedPracticeNoteList(raw, language = 'fr', maxItems = 4, maxLen = 220) {
  if (!Array.isArray(raw)) return [];
  const pref = language === 'en' ? 'en' : 'fr';
  const alt = pref === 'en' ? 'fr' : 'en';
  return raw
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object' && !Array.isArray(item)) return String(item[pref] ?? item[alt] ?? '');
      return '';
    })
    .map((item) => scrubString(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function compactPracticeNoteForPrompt(note, language = 'fr') {
  const intakeQuestions = localizedPracticeNoteList(note.intakeQuestionsToEnsure, language, 4, 220);
  const documentationChecklist = localizedPracticeNoteList(note.documentationChecklist, language, 4, 220);
  return {
    id: scrubString(note.id || '', 90),
    title: scrubString(note.title || note.id || '', 160),
    evidenceTier: 'anecdotal-peer-discussion',
    consensusLevel: scrubString(note.consensusLevel || '', 30),
    claimabilitySignal: scrubString(note.claimabilitySignal || '', 40),
    officialRuleAlignment: scrubString(note.officialRuleAlignment || '', 40),
    ...(Array.isArray(note.billingRules) && note.billingRules.length ? {
      billingRules: note.billingRules.slice(0, 4).map((r) => scrubString(r, 40)).filter(Boolean),
    } : {}),
    practicalTakeaway: scrubString(note.practicalTakeaway || '', 320),
    officialCrossCheck: scrubString(note.officialCrossCheck || '', 260),
    ...(intakeQuestions.length ? { intakeQuestionsToEnsure: intakeQuestions } : {}),
    ...(documentationChecklist.length ? { documentationChecklist } : {}),
    ...(note.observedDate ? { observedDate: scrubString(note.observedDate, 20) } : {}),
  };
}

function compactGuidelineForPrompt(g) {
  return {
    id: scrubString(g.id || '', 80),
    title: scrubString(g.title || '', 160),
    ...(g.conditionName ? { conditionName: scrubString(g.conditionName, 120) } : {}),
    curationLabel: scrubString(g.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
    ...(g.emergencyRouting ? {
      emergencyRouting: {
        emergencyNumber: scrubString(g.emergencyRouting.emergencyNumber || '911', 8),
        infoSanteNumber: scrubString(g.emergencyRouting.infoSanteNumber || '811', 8),
        ...(g.emergencyRouting.emergencyGuidance ? { emergencyGuidance: scrubString(g.emergencyRouting.emergencyGuidance, 180) } : {}),
      },
    } : {}),
    ...(Array.isArray(g.therapeuticTargets) && g.therapeuticTargets.length ? {
      therapeuticTargets: g.therapeuticTargets.slice(0, 3).map((t) => ({
        population: scrubString(t.population || '', 120),
        targetRange: scrubString(t.targetRange || '', 140),
      })),
    } : {}),
    ...(Array.isArray(g.pharmacotherapyOptions) && g.pharmacotherapyOptions.length ? {
      pharmacotherapyOptions: g.pharmacotherapyOptions.slice(0, 4).map((p) => ({
        medicationInn: scrubString(p.medicationInn || '', 80),
        therapyRole: scrubString(p.therapyRole || '', 40),
        startingDose: scrubString(p.startingDose || '', 140),
        maintenanceAndMaxDose: scrubString(p.maintenanceAndMaxDose || '', 140),
      })),
    } : {}),
    ...(Array.isArray(g.interactions) && g.interactions.length ? {
      interactions: g.interactions.slice(0, 4).map((i) => ({
        category: scrubString(i.category || '', 40),
        interactingAgents: (i.interactingAgents || []).slice(0, 5).map((a) => scrubString(a, 60)).filter(Boolean),
        clinicalManagement: scrubString(i.clinicalManagement || '', 150),
      })),
    } : {}),
    ...(Array.isArray(g.monitoringSchedule) && g.monitoringSchedule.length ? {
      monitoringSchedule: g.monitoringSchedule.slice(0, 3).map((m) => ({
        phase: scrubString(m.phase || '', 100),
        parameters: scrubString(m.parameters || '', 120),
        interval: scrubString(m.interval || '', 100),
      })),
    } : {}),
  };
}

function buildVerifiedCitations(
  matchedProtocols,
  catalogReferences,
  language = 'fr',
  matchedDecisionTrees = [],
  matchedGuidelines = [],
  matchedClinicalEvidence = [],
  matchedDrugReferences = [],
  matchedTravelDestinations = [],
  matchedPiqVaccines = [],
  matchedLabIntervals = [],
  matchedLabRequisitions = [],
  matchedDrugInteractions = [],
  matchedSafetyAlerts = [],
  matchedLactationPregnancy = [],
  matchedPediatricDosing = [],
  matchedRenalHepaticDosing = [],
  matchedSickDayRules = [],
  matchedCounterMatrices = [],
) {
  const citations = [];
  const seen = new Set();

  const pushCite = ({ id, title, authority, url, whyRelevant }) => {
    const cleanUrl = typeof url === 'string' ? url.trim() : '';
    if (!isSafePublicHttpsUrl(cleanUrl)) return;
    if (seen.has(cleanUrl)) return;
    seen.add(cleanUrl);
    citations.push({
      id: scrubString(id || `dkg-${citations.length + 1}`, 120) || `dkg-${citations.length + 1}`,
      title: scrubString(title || authority || cleanUrl, 180),
      authority: scrubString(authority || 'Pharmasoins DKG', 80) || 'Pharmasoins DKG',
      url: cleanUrl,
      accessType: 'open',
      whyRelevant: scrubString(whyRelevant, 220),
      source: 'dkg-pharmasoins',
    });
  };

  for (const proto of matchedProtocols || []) {
    const protoTitle = proto.title || proto.id || 'Protocole Pharmasoins';
    for (const cite of proto.citations || []) {
      pushCite({
        id: cite.id ? `dkg-${proto.id}-${cite.id}` : '',
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `DKG reference cited by protocol « ${protoTitle} ».`
          : `Source DKG associée au protocole « ${protoTitle} ».`,
      });
    }
    for (const link of proto.externalCatalogLinks || []) {
      pushCite({
        id: link.id ? `dkg-ref-${link.id}` : '',
        title: link.title,
        authority: link.authority,
        url: link.url,
        whyRelevant: language === 'en'
          ? `Official resource linked to protocol « ${protoTitle} ».`
          : `Référence officielle reliée au protocole « ${protoTitle} ».`,
      });
    }
  }

  for (const tree of matchedDecisionTrees || []) {
    const treeTitle = tree.title || tree.id || 'Arbre décisionnel PL 67';
    for (const cite of tree.citations || []) {
      pushCite({
        id: cite.id ? `dkg-tree-${tree.id}-${cite.id}` : '',
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Official reference cited by decision tree « ${treeTitle} ».`
          : `Référence officielle associée à l’arbre « ${treeTitle} ».`,
      });
    }
  }

  for (const guide of matchedGuidelines || []) {
    const guideTitle = guide.title || guide.id || 'Ligne directrice Pharmasoins';
    for (const cite of guide.citations || []) {
      pushCite({
        id: cite.id ? `dkg-guide-${guide.id}-${cite.id}` : '',
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Official reference cited by clinical guideline « ${guideTitle} ».`
          : `Référence officielle associée à la ligne directrice « ${guideTitle} ».`,
      });
    }
    for (const res of guide.publicPatientResources || []) {
      pushCite({
        id: res.id ? `dkg-guide-res-${res.id}` : '',
        title: res.title,
        authority: res.authority,
        url: res.url,
        whyRelevant: language === 'en'
          ? `Public patient resource linked to guideline « ${guideTitle} ».`
          : `Ressource publique patient reliée à la ligne directrice « ${guideTitle} ».`,
      });
    }
  }

  for (const entry of catalogReferences || []) {
    pushCite({
      id: entry.id ? `dkg-cat-${entry.id}` : '',
      title: entry.title,
      authority: entry.authority,
      url: entry.url,
      whyRelevant: language === 'en'
        ? 'Semantic match from the Pharmasoins DKG reference catalog.'
        : 'Référence issue de la recherche sémantique DKG Pharmasoins.',
    });
  }

  for (const ev of matchedClinicalEvidence || []) {
    const evTitle = ev.title || ev.id || 'Données cliniques Pharmasoins';
    for (const cite of ev.citations || []) {
      const pmidSuffix = cite.pmid ? ` (PMID ${cite.pmid})` : '';
      pushCite({
        id: cite.id ? `dkg-ev-${ev.id}-${cite.id}` : `dkg-ev-${ev.id}`,
        title: `${cite.title || evTitle}${pmidSuffix}`,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Clinical evidence source for « ${evTitle} ».`
          : `Source clinique associée à « ${evTitle} ».`,
      });
    }
  }

  for (const dr of matchedDrugReferences || []) {
    const drName = dr.inn || dr.id || 'Référence médicament';
    for (const cite of dr.citations || []) {
      pushCite({
        id: cite.id ? `dkg-dr-${dr.id}-${cite.id}` : `dkg-dr-${dr.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Official drug reference for « ${drName} ».`
          : `Monographie / référence officielle pour « ${drName} ».`,
      });
    }
  }

  for (const td of matchedTravelDestinations || []) {
    const tdName = td.name || td.id || 'Destination';
    for (const cite of td.citations || []) {
      pushCite({
        id: cite.id ? `dkg-td-${td.id}-${cite.id}` : `dkg-td-${td.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Official travel health guidance for « ${tdName} ».`
          : `Recommandations officielles santé-voyage pour « ${tdName} ».`,
      });
    }
  }

  for (const pv of matchedPiqVaccines || []) {
    const pvName = pv.name || pv.piqCode || pv.id || 'Vaccin PIQ';
    for (const cite of pv.citations || []) {
      pushCite({
        id: cite.id ? `dkg-pv-${pv.id}-${cite.id}` : `dkg-pv-${pv.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Official MSSS PIQ chapter for « ${pvName} ».`
          : `Chapitre officiel du PIQ pour « ${pvName} ».`,
      });
    }
  }

  for (const li of matchedLabIntervals || []) {
    const liName = li.name || li.analyteCode || li.id || 'Analyse SI';
    for (const cite of li.citations || []) {
      pushCite({
        id: cite.id ? `dkg-li-${li.id}-${cite.id}` : `dkg-li-${li.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Quebec SI reference & clinical guidance for « ${liName} ».`
          : `Référence SI Québec et suivi clinique pour « ${liName} ».`,
      });
    }
  }

  for (const lr of matchedLabRequisitions || []) {
    const lrName = lr.title || lr.name || lr.id || 'Requête OPTiLAB';
    for (const cite of lr.citations || []) {
      pushCite({
        id: cite.id ? `dkg-lr-${lr.id}-${cite.id}` : `dkg-lr-${lr.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Quebec OPTiLAB requisition & follow-up guidance for « ${lrName} ».`
          : `Requête OPTiLAB Québec et suivi pharmaceutique pour « ${lrName} ».`,
      });
    }
  }

  for (const di of matchedDrugInteractions || []) {
    const pairTitle = `${di.objectDrug || ''} + ${di.precipitantDrug || ''}`.trim() || di.id || 'Interaction';
    for (const cite of di.citations || []) {
      pushCite({
        id: cite.id ? `dkg-di-${di.id}-${cite.id}` : `dkg-di-${di.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Drug interaction guidance (${di.severity || 'major'}) for ${pairTitle}.`
          : `Interaction médicamenteuse (${di.severity || 'major'}) pour ${pairTitle}.`,
      });
    }
  }

  for (const sa of matchedSafetyAlerts || []) {
    pushCite({
      id: sa.id ? `dkg-sa-${sa.id}` : '',
      title: sa.title,
      authority: sa.organization || 'Santé Canada',
      url: sa.url,
      whyRelevant: language === 'en'
        ? `Health Canada safety alert (${sa.recallClass || 'Alert'}) — ${sa.product || sa.title}.`
        : `Avis de rappel Santé Canada (${sa.recallClass || 'Alerte'}) — ${sa.product || sa.title}.`,
    });
  }

  for (const lp of matchedLactationPregnancy || []) {
    const label = lp.drugName || lp.id || 'Medication';
    for (const cite of lp.citations || []) {
      pushCite({
        id: cite.id ? `dkg-lp-${lp.id}-${cite.id}` : `dkg-lp-${lp.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Lactation/pregnancy safety (${lp.lactationRiskTier || lp.lactationCompatibility || 'review'}) for ${label}.`
          : `Sécurité allaitement/grossesse (${lp.lactationRiskTier || lp.lactationCompatibility || 'review'}) pour ${label}.`,
      });
    }
  }

  for (const pd of matchedPediatricDosing || []) {
    const label = pd.drugName || pd.id || 'Medication';
    for (const cite of pd.citations || []) {
      pushCite({
        id: cite.id ? `dkg-pd-${pd.id}-${cite.id}` : `dkg-pd-${pd.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Pediatric dosing, Canadian concentration & BUD guidance for ${label}.`
          : `Posologie pédiatrique, concentration canadienne et DLU pour ${label}.`,
      });
    }
  }

  for (const rh of matchedRenalHepaticDosing || []) {
    const label = rh.drugName || rh.id || 'Medication';
    for (const cite of rh.citations || []) {
      pushCite({
        id: cite.id ? `dkg-rh-${rh.id}-${cite.id}` : `dkg-rh-${rh.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Renal/hepatic dosing (${rh.renalMetric || 'CrCl/eGFR'}) & Child-Pugh reference for ${label}.`
          : `Référence posologique rénale/hépatique (${rh.renalMetric || 'ClCr/DFGe'}) et Child-Pugh pour ${label}.`,
      });
    }
  }

  for (const sd of matchedSickDayRules || []) {
    for (const cite of sd.citations || []) {
      pushCite({
        id: cite.id ? `dkg-sd-${sd.id}-${cite.id}` : `dkg-sd-${sd.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `SADMANS sick-day rule (${sd.sadmansLetter || ''}).`
          : `Règle jours de maladie SADMANS (${sd.sadmansLetter || ''}).`,
      });
    }
  }

  for (const cm of matchedCounterMatrices || []) {
    for (const cite of cm.citations || []) {
      pushCite({
        id: cite.id ? `dkg-cm-${cm.id}-${cite.id}` : `dkg-cm-${cm.id}`,
        title: cite.title,
        authority: cite.authority,
        url: cite.url,
        whyRelevant: language === 'en'
          ? `Retail-counter safety matrix (${cm.matrixKind || 'counter'}): ${cm.label || cm.id}.`
          : `Matrice pratique au comptoir (${cm.matrixKind || 'comptoir'}) : ${cm.label || cm.id}.`,
      });
    }
  }

  return citations.slice(0, 6);
}

function buildMcpTraceAllowlist(data, citations = []) {
  const urls = new Set();
  const pmids = new Set();
  const dins = new Set();
  const pseudoDins = new Set();
  const labCodes = new Set();
  const feeAmountsCad = new Set();
  const protocolIds = new Set();
  let urgent911Required = false;
  let pediatricPoisoningRequired = false;
  const urgentReasons = [];

  for (const c of citations || []) {
    if (c?.url) urls.add(String(c.url));
  }
  const harvestCites = (list) => {
    for (const c of list || []) {
      if (c?.url) urls.add(String(c.url));
      if (c?.pmid) pmids.add(String(c.pmid));
      const pmidMatch = /\bPMID\s*[:#]?\s*(\d{6,9})\b/i.exec(`${c?.title || ''} ${c?.id || ''} ${c?.url || ''}`);
      if (pmidMatch) pmids.add(pmidMatch[1]);
    }
  };
  for (const p of data?.matchedProtocols || []) {
    if (p?.id) protocolIds.add(String(p.id));
    harvestCites(p?.citations);
    harvestCites(p?.externalCatalogLinks);
    for (const rf of p?.redFlags || []) {
      const sev = String(rf?.severity || '').toLowerCase();
      if (sev.includes('911') || sev.includes('urgent') || sev.includes('critical')) {
        // Record red flag presence (only force 911 invariant when severity explicitly states urgent-911)
        if (sev === 'urgent-911') {
          urgent911Required = true;
          urgentReasons.push(scrubString(rf?.label || 'urgent-911', 120));
        }
      }
    }
  }
  for (const g of data?.matchedGuidelines || []) {
    if (g?.id) protocolIds.add(String(g.id));
    harvestCites(g?.citations);
  }
  for (const t of data?.matchedDecisionTrees || []) {
    if (t?.id) protocolIds.add(String(t.id));
    harvestCites(t?.citations);
  }
  for (const a of data?.matchedBillingActs || []) {
    if (a?.id) protocolIds.add(String(a.id));
    if (a?.feeAmountCad !== undefined && a?.feeAmountCad !== null) feeAmountsCad.add(Number(a.feeAmountCad).toFixed(2));
    if (a?.pseudoDin) pseudoDins.add(String(a.pseudoDin));
    for (const pd of a?.pseudoDins || []) pseudoDins.add(String(pd));
    harvestCites(a?.citations);
  }
  for (const dr of data?.matchedDrugReferences || []) {
    for (const d of dr?.dpdSampleDins || []) dins.add(String(d));
    harvestCites(dr?.citations);
  }
  for (const sa of data?.matchedSafetyAlerts || []) {
    for (const d of sa?.dins || []) dins.add(String(d));
    if (sa?.url) urls.add(String(sa.url));
  }
  for (const lr of data?.matchedLabRequisitions || []) {
    if (lr?.formNumber) labCodes.add(String(lr.formNumber).toUpperCase());
    for (const fn of lr?.formNumbers || []) labCodes.add(String(fn).toUpperCase());
    for (const lc of lr?.labCodes || []) labCodes.add(String(lc).toUpperCase());
    harvestCites(lr?.citations);
  }
  for (const pd of data?.matchedPediatricDosing || []) {
    if (pd?.id) pediatricPoisoningRequired = Boolean(pd?.poisoningAlert || pediatricPoisoningRequired);
    harvestCites(pd?.citations);
  }
  for (const ev of data?.matchedClinicalEvidence || []) {
    harvestCites(ev?.citations);
    if (ev?.pmid) pmids.add(String(ev.pmid));
  }

  return {
    urls: [...urls],
    pmids: [...pmids],
    dins: [...dins],
    pseudoDins: [...pseudoDins],
    labCodes: [...labCodes],
    feeAmountsCad: [...feeAmountsCad],
    protocolIds: [...protocolIds],
    urgent911Required,
    pediatricPoisoningRequired,
    urgentReasons: [...new Set(urgentReasons)].slice(0, 6),
  };
}

function finalizeKnowledgeResult(data, { transport, graphId, language, allergyScreening = null, sourceHealthWarnings = [] }) {
  const rawMatchedProtocols = Array.isArray(data?.matchedProtocols) ? data.matchedProtocols : [];
  const rawMatchedSafetyAlerts = Array.isArray(data?.matchedSafetyAlerts) ? data.matchedSafetyAlerts : [];
  const hasLexicalProtocol = rawMatchedProtocols.some((p) => !Array.isArray(p?.matchedTerms) || p.matchedTerms.length > 0);
  const hasDirectSafetyHit = rawMatchedSafetyAlerts.length > 0;
  // Defense-in-depth: drop zero-term vector-only protocol noise when a direct safety alert or lexical protocol matched.
  const matchedProtocols = rawMatchedProtocols.filter((p) => {
    if (!Array.isArray(p?.matchedTerms) || p.matchedTerms.length > 0) return true;
    const score = Number(p?.score || 0);
    return score >= (hasDirectSafetyHit || hasLexicalProtocol ? 52 : 35);
  });
  const matchedGuidelines = Array.isArray(data?.matchedGuidelines) ? data.matchedGuidelines : [];
  const matchedDecisionTrees = Array.isArray(data?.matchedDecisionTrees) ? data.matchedDecisionTrees : [];
  const matchedBillingActs = Array.isArray(data?.matchedBillingActs) ? data.matchedBillingActs : [];
  const matchedClinicalEvidence = Array.isArray(data?.matchedClinicalEvidence) ? data.matchedClinicalEvidence : [];
  const matchedDrugReferences = Array.isArray(data?.matchedDrugReferences) ? data.matchedDrugReferences : [];
  const matchedTravelDestinations = Array.isArray(data?.matchedTravelDestinations) ? data.matchedTravelDestinations : [];
  const matchedPiqVaccines = Array.isArray(data?.matchedPiqVaccines) ? data.matchedPiqVaccines : [];
  const matchedLabIntervals = Array.isArray(data?.matchedLabIntervals) ? data.matchedLabIntervals : [];
  const matchedLabRequisitions = Array.isArray(data?.matchedLabRequisitions) ? data.matchedLabRequisitions : [];
  const matchedDrugInteractions = Array.isArray(data?.matchedDrugInteractions) ? data.matchedDrugInteractions : [];
  const matchedLactationPregnancy = Array.isArray(data?.matchedLactationPregnancy) ? data.matchedLactationPregnancy : [];
  const matchedPediatricDosing = Array.isArray(data?.matchedPediatricDosing) ? data.matchedPediatricDosing : [];
  const matchedRenalHepaticDosing = Array.isArray(data?.matchedRenalHepaticDosing) ? data.matchedRenalHepaticDosing : [];
  const matchedSickDayRules = Array.isArray(data?.matchedSickDayRules) ? data.matchedSickDayRules : [];
  const matchedCounterMatrices = Array.isArray(data?.matchedCounterMatrices) ? data.matchedCounterMatrices : [];
  const matchedSafetyAlerts = Array.isArray(data?.matchedSafetyAlerts) ? data.matchedSafetyAlerts : [];
  const matchedProfessionalActivities = Array.isArray(data?.matchedProfessionalActivities) ? data.matchedProfessionalActivities : [];
  const matchedPracticeQuestions = Array.isArray(data?.matchedPracticeQuestions) ? data.matchedPracticeQuestions : [];
  const matchedPracticeNotes = Array.isArray(data?.matchedPracticeNotes) ? data.matchedPracticeNotes : [];
  const catalogReferences = Array.isArray(data?.catalogReferences) ? data.catalogReferences : [];
  if (
    !matchedProtocols.length
    && !matchedGuidelines.length
    && !matchedDecisionTrees.length
    && !matchedBillingActs.length
    && !matchedClinicalEvidence.length
    && !matchedDrugReferences.length
    && !matchedTravelDestinations.length
    && !matchedPiqVaccines.length
    && !matchedLabIntervals.length
    && !matchedLabRequisitions.length
    && !matchedDrugInteractions.length
    && !matchedLactationPregnancy.length
    && !matchedPediatricDosing.length
    && !matchedRenalHepaticDosing.length
    && !matchedSickDayRules.length
    && !matchedCounterMatrices.length
    && !matchedSafetyAlerts.length
    && !matchedProfessionalActivities.length
    && !matchedPracticeQuestions.length
    && !matchedPracticeNotes.length
    && !catalogReferences.length
  ) return null;

  let detailedPromptProtocols = matchedProtocols.slice(0, 2).map(compactProtocolForPrompt);
  let detailedPromptGuidelines = matchedGuidelines.slice(0, 1).map(compactGuidelineForPrompt);
  let detailedPromptTrees = matchedDecisionTrees.slice(0, 2).map(compactDecisionTreeForPrompt);
  let detailedPromptBilling = matchedBillingActs.slice(0, 3).map(compactBillingForPrompt);
  let detailedPromptEvidence = matchedClinicalEvidence.slice(0, 2).map(compactClinicalEvidenceForPrompt);
  let detailedPromptDrugRefs = matchedDrugReferences.slice(0, 2).map(compactDrugReferenceForPrompt);
  let detailedPromptTravelDests = matchedTravelDestinations.slice(0, 2).map(compactTravelDestinationForPrompt);
  let detailedPromptPiqVaccines = matchedPiqVaccines.slice(0, 2).map(compactPiqVaccineForPrompt);
  let detailedPromptLabIntervals = matchedLabIntervals.slice(0, 2).map(compactLabIntervalForPrompt);
  let detailedPromptLabRequisitions = matchedLabRequisitions.slice(0, 2).map(compactLabRequisitionForPrompt);
  let detailedPromptDrugInteractions = matchedDrugInteractions.slice(0, 2).map(compactDrugInteractionForPrompt);
  let detailedPromptLactPreg = matchedLactationPregnancy.slice(0, 2).map(compactLactationPregnancyForPrompt);
  let detailedPromptPedDose = matchedPediatricDosing.slice(0, 2).map(compactPediatricDosingForPrompt);
  let detailedPromptRenalHep = matchedRenalHepaticDosing.slice(0, 2).map(compactRenalHepaticDosingForPrompt);
  let detailedPromptSickDay = matchedSickDayRules.slice(0, 2).map(compactSickDayRuleForPrompt);
  let detailedPromptCounterMatrices = matchedCounterMatrices.slice(0, 2).map(compactCounterMatrixForPrompt);
  let detailedPromptSafetyAlerts = matchedSafetyAlerts.slice(0, 2).map(compactSafetyAlertForPrompt);
  let detailedPromptActivities = matchedProfessionalActivities.slice(0, 3).map(compactActivityForPrompt);
  let detailedPromptQuestions = matchedPracticeQuestions.slice(0, 3).map(compactQuestionForPrompt);
  let detailedPromptPracticeNotes = matchedPracticeNotes.slice(0, 2).map((n) => compactPracticeNoteForPrompt(n, language));
  let compactCatalog = catalogReferences.slice(0, 4).map((c) => ({
    title: scrubString(c.title || '', 140),
    authority: scrubString(c.authority || '', 60),
    url: isSafePublicHttpsUrl(c.url) ? c.url.trim() : '',
    curationLabel: scrubString(c.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
  })).filter((c) => c.title && c.url);

  const curationWarning = scrubString(data?.warning || '', 320) || DKG_CURATION_WARNING;
  const priorityRedFlags = [];
  const priorityLegalExclusions = [];
  const seenRf = new Set();
  const seenEx = new Set();
  for (const p of detailedPromptProtocols) {
    for (const rf of p.redFlags || []) {
      const k = `${rf.severity || ''}|${rf.label || ''}`.toLowerCase();
      if (rf.label && !seenRf.has(k) && priorityRedFlags.length < 6) {
        seenRf.add(k);
        priorityRedFlags.push(rf);
      }
    }
    for (const ex of p.regulatoryEligibility?.legalExclusions || []) {
      const k = String(ex).toLowerCase();
      if (ex && !seenEx.has(k) && priorityLegalExclusions.length < 5) {
        seenEx.add(k);
        priorityLegalExclusions.push(ex);
      }
    }
  }
  // Deduplicate: strip repeated redFlags/legalExclusions & verbose description from protocol objects once lifted to safetyPriority
  if (priorityRedFlags.length || priorityLegalExclusions.length) {
    detailedPromptProtocols = detailedPromptProtocols.map((p) => {
      const next = { ...p };
      if (priorityRedFlags.length && next.redFlags) delete next.redFlags;
      if (priorityLegalExclusions.length && next.regulatoryEligibility?.legalExclusions) {
        const { legalExclusions: _dropEx, ...restElig } = next.regulatoryEligibility;
        next.regulatoryEligibility = restElig;
      }
      if (next.description && (next.therapeuticOptions?.length || next.decisionTree?.length)) {
        delete next.description;
      }
      return next;
    });
  }
  const hasSafetyPriority = Boolean(
    priorityRedFlags.length
    || priorityLegalExclusions.length
    || allergyScreening
    || detailedPromptSafetyAlerts.length
    || detailedPromptDrugInteractions.length
    || detailedPromptLactPreg.length
    || detailedPromptPedDose.length
    || detailedPromptRenalHep.length
    || detailedPromptSickDay.length,
  );
  const buildPromptBlock = () => ({
    graphId: graphId || data?.contextGraphId || DEFAULT_PHARMASOINS_DKG_GRAPH_ID,
    curationNotice: CURATION_DEFAULT_LABEL,
    ...(Array.isArray(sourceHealthWarnings) && sourceHealthWarnings.length ? { sourceHealthWarnings } : {}),
    ...(hasSafetyPriority ? {
      safetyPriority: {
        ...(allergyScreening ? { allergyScreening } : {}),
        ...(priorityRedFlags.length ? { redFlags: priorityRedFlags } : {}),
        ...(priorityLegalExclusions.length ? { legalExclusions: priorityLegalExclusions } : {}),
      },
    } : {}),
    ...(detailedPromptSafetyAlerts.length ? { safetyAlerts: detailedPromptSafetyAlerts } : {}),
    ...(detailedPromptDrugInteractions.length ? { drugInteractions: detailedPromptDrugInteractions } : {}),
    ...(detailedPromptLactPreg.length ? { lactationPregnancy: detailedPromptLactPreg } : {}),
    ...(detailedPromptPedDose.length ? { pediatricDosing: detailedPromptPedDose } : {}),
    ...(detailedPromptRenalHep.length ? { renalHepaticDosing: detailedPromptRenalHep } : {}),
    ...(detailedPromptSickDay.length ? { sickDayRules: detailedPromptSickDay } : {}),
    matchedProtocols: detailedPromptProtocols,
    ...(detailedPromptGuidelines.length ? { matchedGuidelines: detailedPromptGuidelines } : {}),
    ...(detailedPromptTrees.length ? { matchedDecisionTrees: detailedPromptTrees } : {}),
    ...(detailedPromptBilling.length ? { billingActs: detailedPromptBilling } : {}),
    ...(detailedPromptActivities.length ? { professionalActivities: detailedPromptActivities } : {}),
    ...(detailedPromptLabIntervals.length ? { labIntervals: detailedPromptLabIntervals } : {}),
    ...(detailedPromptLabRequisitions.length ? { labRequisitions: detailedPromptLabRequisitions } : {}),
    ...(detailedPromptCounterMatrices.length ? { counterMatrices: detailedPromptCounterMatrices } : {}),
    ...(detailedPromptDrugRefs.length ? { drugReferences: detailedPromptDrugRefs } : {}),
    ...(detailedPromptEvidence.length ? { clinicalEvidence: detailedPromptEvidence } : {}),
    ...(detailedPromptTravelDests.length ? { travelDestinations: detailedPromptTravelDests } : {}),
    ...(detailedPromptPiqVaccines.length ? { piqVaccines: detailedPromptPiqVaccines } : {}),
    ...(detailedPromptQuestions.length ? { practiceQuestions: detailedPromptQuestions } : {}),
    ...(compactCatalog.length ? { catalogReferences: compactCatalog } : {}),
    ...(detailedPromptPracticeNotes.length ? {
      practiceNotes: detailedPromptPracticeNotes,
      anecdotalPracticeNotesQuarantine: 'ANECDOTAL PEER NOTES ONLY — NOT official RAMQ/OPQ/INESSS rules; keep strictly isolated from official scope and billing guidance.',
    } : {}),
  });

  let promptBlock = buildPromptBlock();
  // Trim redundant catalogReferences early when clinical protocols/guidelines already match (citations stay on result.citations).
  if (compactCatalog.length > 0 && (detailedPromptProtocols.length > 0 || detailedPromptGuidelines.length > 0) && JSON.stringify(promptBlock).length > 2600) {
    compactCatalog = [];
    promptBlock = buildPromptBlock();
  }
  const tooLarge = () => JSON.stringify(promptBlock).length > 3600;

  if (tooLarge() && detailedPromptPracticeNotes.length > 1) {
    detailedPromptPracticeNotes = detailedPromptPracticeNotes.slice(0, 1);
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPracticeNotes.some((n) => (n.intakeQuestionsToEnsure?.length || 0) > 2 || (n.documentationChecklist?.length || 0) > 2)) {
    detailedPromptPracticeNotes = detailedPromptPracticeNotes.map((n) => ({
      ...n,
      ...(n.intakeQuestionsToEnsure?.length ? { intakeQuestionsToEnsure: n.intakeQuestionsToEnsure.slice(0, 2) } : {}),
      ...(n.documentationChecklist?.length ? { documentationChecklist: n.documentationChecklist.slice(0, 2) } : {}),
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPracticeNotes.length > 0) {
    detailedPromptPracticeNotes = detailedPromptPracticeNotes.map((n) => ({
      id: n.id,
      title: n.title,
      evidenceTier: n.evidenceTier,
      consensusLevel: n.consensusLevel,
      claimabilitySignal: n.claimabilitySignal,
      officialRuleAlignment: n.officialRuleAlignment,
      practicalTakeaway: scrubString(n.practicalTakeaway || '', 160),
      ...(n.intakeQuestionsToEnsure?.length ? { intakeQuestionsToEnsure: n.intakeQuestionsToEnsure.slice(0, 2) } : {}),
      ...(n.documentationChecklist?.length ? { documentationChecklist: n.documentationChecklist.slice(0, 2) } : {}),
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPracticeNotes.length > 0) {
    detailedPromptPracticeNotes = [];
    promptBlock = buildPromptBlock();
  }

  if (tooLarge() && detailedPromptProtocols.length > 1) {
    detailedPromptProtocols = [detailedPromptProtocols[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptTrees.length > 1) {
    detailedPromptTrees = [detailedPromptTrees[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && compactCatalog.length > 0) {
    compactCatalog = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptEvidence.length > 1) {
    detailedPromptEvidence = [detailedPromptEvidence[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptDrugRefs.length > 1) {
    detailedPromptDrugRefs = [detailedPromptDrugRefs[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPiqVaccines.length > 1) {
    detailedPromptPiqVaccines = [detailedPromptPiqVaccines[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLabIntervals.length > 1) {
    detailedPromptLabIntervals = [detailedPromptLabIntervals[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLabRequisitions.length > 1) {
    detailedPromptLabRequisitions = [detailedPromptLabRequisitions[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptDrugInteractions.length > 1) {
    detailedPromptDrugInteractions = [detailedPromptDrugInteractions[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLactPreg.length > 1) {
    detailedPromptLactPreg = [detailedPromptLactPreg[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPedDose.length > 1) {
    detailedPromptPedDose = [detailedPromptPedDose[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptRenalHep.length > 1) {
    detailedPromptRenalHep = [detailedPromptRenalHep[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptSickDay.length > 1) {
    detailedPromptSickDay = [detailedPromptSickDay[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptCounterMatrices.length > 1) {
    detailedPromptCounterMatrices = [detailedPromptCounterMatrices[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptSafetyAlerts.length > 1) {
    detailedPromptSafetyAlerts = [detailedPromptSafetyAlerts[0]];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptBilling.length > 1) {
    detailedPromptBilling = detailedPromptBilling.slice(0, 1);
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptActivities.length > 1) {
    detailedPromptActivities = detailedPromptActivities.slice(0, 1);
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptQuestions.length > 1) {
    detailedPromptQuestions = detailedPromptQuestions.slice(0, 1);
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptGuidelines.length > 0) {
    detailedPromptGuidelines = detailedPromptGuidelines.map((g) => ({
      id: g.id,
      title: g.title,
      ...(g.conditionName ? { conditionName: g.conditionName } : {}),
      ...(g.emergencyRouting ? {
        emergencyRouting: {
          emergencyNumber: g.emergencyRouting.emergencyNumber || '911',
          infoSanteNumber: g.emergencyRouting.infoSanteNumber || '811',
          ...(g.emergencyRouting.emergencyGuidance ? { emergencyGuidance: scrubString(g.emergencyRouting.emergencyGuidance, 140) } : {}),
        },
      } : {}),
      curationLabel: g.curationLabel,
      ...(g.therapeuticTargets ? { therapeuticTargets: g.therapeuticTargets.slice(0, 2) } : {}),
      ...(g.pharmacotherapyOptions ? { pharmacotherapyOptions: g.pharmacotherapyOptions.slice(0, 2) } : {}),
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptTrees.length > 0) {
    detailedPromptTrees = detailedPromptTrees.map((t) => ({
      id: t.id,
      title: t.title,
      ...(t.coverageRegime ? { coverageRegime: t.coverageRegime } : {}),
      ...(t.rules ? { rules: t.rules.slice(0, 2) } : {}),
      ...(t.compactSteps ? { compactSteps: t.compactSteps.slice(0, 2) } : {}),
      curationLabel: t.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptProtocols.length > 0) {
    detailedPromptProtocols = detailedPromptProtocols.map((p) => ({
      id: p.id,
      title: p.title,
      ...(p.framework ? { framework: p.framework } : {}),
      curationLabel: p.curationLabel,
      ...(p.redFlags ? { redFlags: p.redFlags.slice(0, 3) } : {}),
      ...(p.therapeuticOptions ? { therapeuticOptions: p.therapeuticOptions.slice(0, 3) } : {}),
      ...(p.decisionTree ? { decisionTree: p.decisionTree.slice(0, 2) } : {}),
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptEvidence.length > 0) {
    detailedPromptEvidence = detailedPromptEvidence.map((ev) => ({
      id: ev.id,
      title: ev.title,
      ...(ev.clinicalTakeaways ? { clinicalTakeaways: ev.clinicalTakeaways.slice(0, 1) } : {}),
      curationLabel: ev.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptDrugRefs.length > 0) {
    detailedPromptDrugRefs = detailedPromptDrugRefs.map((dr) => ({
      id: dr.id,
      inn: dr.inn,
      ...(dr.boxedWarnings ? { boxedWarnings: dr.boxedWarnings } : {}),
      ...(dr.renalHepaticDosing ? { renalHepaticDosing: dr.renalHepaticDosing } : {}),
      curationLabel: dr.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptGuidelines.length > 0 && detailedPromptProtocols.length > 0) {
    detailedPromptGuidelines = [{
      id: detailedPromptGuidelines[0].id,
      title: detailedPromptGuidelines[0].title,
      curationLabel: detailedPromptGuidelines[0].curationLabel,
    }];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptQuestions.length > 0) {
    detailedPromptQuestions = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptActivities.length > 0) {
    detailedPromptActivities = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptProtocols.length > 0) {
    detailedPromptProtocols = [{
      id: detailedPromptProtocols[0].id,
      title: detailedPromptProtocols[0].title,
      ...(detailedPromptProtocols[0].framework ? { framework: detailedPromptProtocols[0].framework } : {}),
      curationLabel: detailedPromptProtocols[0].curationLabel,
      ...(detailedPromptProtocols[0].redFlags ? { redFlags: detailedPromptProtocols[0].redFlags.slice(0, 2) } : {}),
    }];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptTrees.length > 0) {
    detailedPromptTrees = [{
      id: detailedPromptTrees[0].id,
      title: detailedPromptTrees[0].title,
      ...(detailedPromptTrees[0].coverageRegime ? { coverageRegime: detailedPromptTrees[0].coverageRegime } : {}),
      curationLabel: detailedPromptTrees[0].curationLabel,
    }];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptBilling.length > 0) {
    detailedPromptBilling = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptDrugRefs.length > 0) {
    detailedPromptDrugRefs = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptTravelDests.length > 0) {
    detailedPromptTravelDests = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPiqVaccines.length > 0) {
    detailedPromptPiqVaccines = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLabIntervals.length > 0) {
    detailedPromptLabIntervals = [];
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLabRequisitions.length > 0) {
    // Keep compact OPTiLAB form/code identifiers (both singular formNumber on tests and plural formNumbers on panels).
    detailedPromptLabRequisitions = detailedPromptLabRequisitions.slice(0, 2).map((lr) => ({
      id: lr.id,
      ...(lr.formNumber ? { formNumber: lr.formNumber } : {}),
      ...(Array.isArray(lr.formNumbers) && lr.formNumbers.length ? { formNumbers: lr.formNumbers.slice(0, 2) } : {}),
      ...(lr.name ? { name: scrubString(lr.name, 70) } : {}),
      ...(Array.isArray(lr.labCodes) && lr.labCodes.length ? { labCodes: lr.labCodes.slice(0, 4) } : {}),
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptDrugInteractions.length > 0) {
    detailedPromptDrugInteractions = detailedPromptDrugInteractions.map((di) => ({
      id: di.id,
      pair: di.pair,
      severity: di.severity,
      managementGuidance: scrubString(di.managementGuidance || '', 220),
      emergencyNotice: '911 / Info-Santé 811',
      curationLabel: di.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptLactPreg.length > 0) {
    detailedPromptLactPreg = detailedPromptLactPreg.map((lp) => ({
      id: lp.id,
      drug: lp.drug,
      lactationRiskTier: lp.lactationRiskTier,
      pregnancyRiskCategory: lp.pregnancyRiskCategory,
      pregnancySummary: scrubString(lp.pregnancySummary || '', 220),
      ...(lp.saferAlternative ? { saferAlternative: scrubString(lp.saferAlternative, 120) } : {}),
      emergencyNotice: '911 / Info-Santé 811',
      curationLabel: lp.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptPedDose.length > 0) {
    detailedPromptPedDose = detailedPromptPedDose.map((pd) => ({
      id: pd.id,
      drug: pd.drug,
      weightBasedDose: scrubString(pd.weightBasedDose || '', 120),
      maxDailyCap: scrubString(pd.maxDailyCap || '', 80),
      canadianConcentrations: pd.canadianConcentrations.slice(0, 3),
      reconstitutionStorage: pd.reconstitutionStorage,
      ...(pd.budDays != null ? { budDays: pd.budDays } : {}),
      hardExclusions: 'codeine/tramadol/ASA <18y, cough/cold <6y, benzocaine <2y, honey <12mo, fever <3mo=911',
      emergencyNotice: '911 / Info-Santé 811',
      curationLabel: pd.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptSafetyAlerts.length > 0) {
    // Keep critical recall DIN/title/class rather than dropping active safety alerts completely
    detailedPromptSafetyAlerts = detailedPromptSafetyAlerts.slice(0, 1).map((sa) => ({
      id: sa.id,
      recallClass: sa.recallClass,
      title: scrubString(sa.title || '', 120),
      ...(Array.isArray(sa.dins) && sa.dins.length ? { dins: sa.dins.slice(0, 3) } : {}),
      curationLabel: sa.curationLabel,
    }));
    promptBlock = buildPromptBlock();
  }
  if (tooLarge() && detailedPromptEvidence.length > 0) {
    detailedPromptEvidence = [];
    promptBlock = buildPromptBlock();
  }

  const citations = buildVerifiedCitations(
    matchedProtocols,
    catalogReferences,
    language,
    matchedDecisionTrees,
    matchedGuidelines,
    matchedClinicalEvidence,
    matchedDrugReferences,
    matchedTravelDestinations,
    matchedPiqVaccines,
    matchedLabIntervals,
    matchedLabRequisitions,
    matchedDrugInteractions,
    matchedSafetyAlerts,
    matchedLactationPregnancy,
    matchedPediatricDosing,
    matchedRenalHepaticDosing,
    matchedSickDayRules,
    matchedCounterMatrices,
  );
  const knowledgeMeta = {
    source: 'dkg-pharmasoins',
    transport,
    graphId: graphId || data?.contextGraphId || DEFAULT_PHARMASOINS_DKG_GRAPH_ID,
    curationLabel: CURATION_DEFAULT_LABEL,
    matchedProtocols: matchedProtocols.slice(0, 4).map((p) => ({
      id: p.id,
      title: p.title || p.id,
      ...(p.framework ? { framework: p.framework } : {}),
      curationLabel: scrubString(p.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
      ...(p.score !== undefined ? { score: p.score } : {}),
    })),
    ...(matchedGuidelines.length ? {
      matchedGuidelines: matchedGuidelines.slice(0, 4).map((g) => ({
        id: g.id,
        title: g.title || g.id,
        ...(g.conditionName ? { conditionName: g.conditionName } : {}),
        curationLabel: scrubString(g.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
        ...(g.score !== undefined ? { score: g.score } : {}),
      })),
    } : {}),
    ...(matchedDecisionTrees.length ? {
      matchedDecisionTrees: matchedDecisionTrees.slice(0, 4).map((t) => ({
        id: t.id,
        title: t.title || t.id,
        ...(t.framework ? { framework: t.framework } : {}),
        curationLabel: scrubString(t.curationLabel || CURATION_DEFAULT_LABEL, 120) || CURATION_DEFAULT_LABEL,
        ...(t.score !== undefined ? { score: t.score } : {}),
      })),
    } : {}),
    ...(matchedBillingActs.length ? {
      matchedBillingActs: matchedBillingActs.slice(0, 4).map((a) => ({
        id: a.id,
        title: a.title || a.id,
        feeAmountCad: Number(a.feeAmountCad) || 0,
        feeUnit: scrubString(a.feeUnit || '', 60),
        legalInstrument: scrubString(a.legalInstrument || '', 20),
        claimability: scrubString(a.claimability || '', 40),
      })),
    } : {}),
    ...(matchedClinicalEvidence.length ? {
      matchedClinicalEvidence: matchedClinicalEvidence.slice(0, 4).map((ev) => ({
        id: ev.id,
        title: ev.title || ev.id,
        ...(ev.sourceId ? { sourceId: scrubString(ev.sourceId, 60) } : {}),
        ...(ev.clinicalScope ? { clinicalScope: scrubString(ev.clinicalScope, 60) } : {}),
        ...(ev.stale ? { stale: true } : {}),
      })),
    } : {}),
    ...(matchedDrugReferences.length ? {
      matchedDrugReferences: matchedDrugReferences.slice(0, 4).map((dr) => ({
        id: dr.id,
        inn: dr.inn || dr.id,
        ...(Array.isArray(dr.dpdSampleDins) && dr.dpdSampleDins.length ? { dpdSampleDins: dr.dpdSampleDins.slice(0, 3) } : {}),
      })),
    } : {}),
    ...(matchedTravelDestinations.length ? {
      matchedTravelDestinations: matchedTravelDestinations.slice(0, 4).map((td) => ({
        id: td.id,
        iso2: td.iso2 || '',
        name: td.name || td.id,
        malariaRisk: td.malariaRisk || 'none',
      })),
    } : {}),
    ...(matchedPiqVaccines.length ? {
      matchedPiqVaccines: matchedPiqVaccines.slice(0, 4).map((v) => ({
        id: v.id,
        piqCode: v.piqCode || v.id,
        name: v.name || v.piqCode || v.id,
        hasFree: Boolean(v.coverageSummary?.hasFree),
      })),
    } : {}),
    ...(matchedLabIntervals.length ? {
      matchedLabIntervals: matchedLabIntervals.slice(0, 4).map((li) => ({
        id: li.id,
        analyteCode: li.analyteCode || li.id,
        name: li.name || li.analyteCode || li.id,
        panel: li.panel || '',
        siUnit: li.siUnit ?? '',
      })),
    } : {}),
    ...(matchedLabRequisitions.length ? {
      matchedLabRequisitions: matchedLabRequisitions.slice(0, 4).map((lr) => ({
        id: lr.id,
        entryType: lr.entryType || 'requisition-test',
        name: lr.title || lr.name || lr.id,
        ...(lr.formNumber ? { formNumber: lr.formNumber } : {}),
        ...(Array.isArray(lr.formNumbers) && lr.formNumbers.length ? { formNumbers: lr.formNumbers.slice(0, 2) } : {}),
        ...(Array.isArray(lr.labCodes) && lr.labCodes.length ? { labCodes: lr.labCodes.slice(0, 6) } : {}),
      })),
    } : {}),
    ...(matchedDrugInteractions.length ? {
      matchedDrugInteractions: matchedDrugInteractions.slice(0, 4).map((di) => ({
        id: di.id,
        pair: `${di.objectDrug || ''} + ${di.precipitantDrug || ''}`.trim(),
        severity: di.severity || 'major',
        cluster: di.cluster || '',
        interactionType: di.interactionType || 'drug-drug',
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    ...(matchedLactationPregnancy.length ? {
      matchedLactationPregnancy: matchedLactationPregnancy.slice(0, 4).map((lp) => ({
        id: lp.id,
        drug: lp.drugName || lp.id,
        lactationRiskTier: lp.lactationRiskTier || lp.lactationCompatibility || '',
        pregnancyRiskCategory: lp.pregnancyRiskCategory || '',
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    ...(matchedPediatricDosing.length ? {
      matchedPediatricDosing: matchedPediatricDosing.slice(0, 4).map((pd) => ({
        id: pd.id,
        drug: pd.drugName || pd.id,
        reconstitutionStorage: pd.reconstitutionBud?.storageMode || pd.reconstitutionStorage || '',
        ...(pd.reconstitutionBud?.budDays != null ? { budDays: Number(pd.reconstitutionBud.budDays) } : {}),
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    ...(matchedRenalHepaticDosing.length ? {
      matchedRenalHepaticDosing: matchedRenalHepaticDosing.slice(0, 4).map((rh) => ({
        id: rh.id,
        drug: rh.drugName || rh.id,
        renalMetric: rh.renalMetric || '',
        ...(rh.sadmansLetter ? { sadmansLetter: rh.sadmansLetter } : {}),
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    ...(matchedSickDayRules.length ? {
      matchedSickDayRules: matchedSickDayRules.slice(0, 4).map((sd) => ({
        id: sd.id,
        sadmansLetter: sd.sadmansLetter || '',
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    ...(matchedSafetyAlerts.length ? {
      matchedSafetyAlerts: matchedSafetyAlerts.slice(0, 4).map((sa) => ({
        id: sa.id,
        nid: sa.nid || '',
        publishedAt: sa.publishedAt || '',
        recallClass: sa.recallClass || 'Unknown',
        category: sa.category || 'health-product',
        title: sa.title || sa.id,
      })),
    } : {}),
    ...(matchedProfessionalActivities.length ? {
      matchedProfessionalActivities: matchedProfessionalActivities.slice(0, 4).map((a) => ({
        id: a.id,
        title: a.title || a.id,
        category: scrubString(a.category || '', 60),
        status: scrubString(a.status || '', 40),
      })),
    } : {}),
    ...(matchedPracticeNotes.length ? {
      matchedPracticeNotes: matchedPracticeNotes.slice(0, 4).map((n) => ({
        id: n.id,
        title: n.title || n.id,
        consensusLevel: scrubString(n.consensusLevel || '', 30),
        claimabilitySignal: scrubString(n.claimabilitySignal || '', 40),
        officialRuleAlignment: scrubString(n.officialRuleAlignment || '', 40),
      })),
    } : {}),
    ...(matchedCounterMatrices.length ? {
      matchedCounterMatrices: matchedCounterMatrices.slice(0, 4).map((cm) => ({
        id: cm.id,
        matrixKind: cm.matrixKind || '',
        label: cm.label || cm.id,
        emergencyNotice: '911 / Info-Santé 811',
      })),
    } : {}),
    guidelineCount: matchedGuidelines.length,
    decisionTreeCount: matchedDecisionTrees.length,
    billingActCount: matchedBillingActs.length,
    clinicalEvidenceCount: matchedClinicalEvidence.length,
    drugReferenceCount: matchedDrugReferences.length,
    travelDestinationCount: matchedTravelDestinations.length,
    piqVaccineCount: matchedPiqVaccines.length,
    labIntervalCount: matchedLabIntervals.length,
    labRequisitionCount: matchedLabRequisitions.length,
    drugInteractionCount: matchedDrugInteractions.length,
    lactationPregnancyCount: matchedLactationPregnancy.length,
    pediatricDosingCount: matchedPediatricDosing.length,
    renalHepaticDosingCount: matchedRenalHepaticDosing.length,
    sickDayRuleCount: matchedSickDayRules.length,
    counterMatrixCount: matchedCounterMatrices.length,
    safetyAlertCount: matchedSafetyAlerts.length,
    professionalActivityCount: matchedProfessionalActivities.length,
    practiceQuestionCount: matchedPracticeQuestions.length,
    practiceNotesCount: detailedPromptPracticeNotes.length,
    catalogCount: catalogReferences.length,
    ...(allergyScreening ? { allergyScreeningStatus: allergyScreening.status, allergyAlertCount: allergyScreening.alerts.length } : {}),
    ...(Array.isArray(sourceHealthWarnings) && sourceHealthWarnings.length ? { sourceHealthWarnings } : {}),
    warning: curationWarning,
  };

  const mcpTrace = buildMcpTraceAllowlist(data, citations);
  return { promptBlock, citations, knowledgeMeta, mcpTrace };
}

const preferMcpRpcOrigins = new Map();
const dkgRagResultCache = new Map();
const topicHealthCache = new Map();
const DKG_RAG_CACHE_TTL_MS = 60_000;
const DKG_RAG_CACHE_MAX = 32;
const TOPIC_HEALTH_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function clearMcpTransportCache() {
  preferMcpRpcOrigins.clear();
  topicHealthCache.clear();
}

export function clearDkgRagCache() {
  dkgRagResultCache.clear();
}

async function fetchCachedSourceHealthWarnings(mcpOrigin, readerToken, fetchImpl) {
  // Only fetch catalog health metadata on live fetch (never add unexpected calls in single-mock unit tests).
  if (fetchImpl !== fetch || !mcpOrigin) return [];
  const cleanOrigin = String(mcpOrigin).trim().replace(/\/+$/, '');
  if (!isAllowedMcpEndpoint(cleanOrigin)) return [];
  const cached = topicHealthCache.get(cleanOrigin);
  if (cached && cached.expiresAt > Date.now()) return cached.warnings;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetchImpl(`${cleanOrigin}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(readerToken ? { authorization: `Bearer ${readerToken}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_topics', arguments: {} },
      }),
      signal: ctrl.signal,
    });
    const parsed = res?.ok ? await parseMcpToolResponse(res) : null;
    const warnings = [];
    const textBlob = parsed ? JSON.stringify(parsed).toLowerCase() : '';
    if (textBlob.includes('degraded') || textBlob.includes('blocked-403') || textBlob.includes('manual-drop') || textBlob.includes('stale')) {
      warnings.push('Some official catalog feeds report degraded/manual-drop status — confirm against the current OPQ guide and RAMQ Manuel des pharmaciens.');
    }
    topicHealthCache.set(cleanOrigin, { expiresAt: Date.now() + TOPIC_HEALTH_CACHE_TTL_MS, warnings });
    return warnings;
  } catch {
    topicHealthCache.set(cleanOrigin, { expiresAt: Date.now() + 300_000, warnings: [] });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function parseMcpToolResponse(res) {
  const raw = await res.text();
  if (!raw || !raw.trim()) return null;
  const candidates = [];
  if (raw.trimStart().startsWith('{')) {
    candidates.push(raw.trim());
  } else {
    for (const line of raw.split(/\r?\n/u)) {
      if (line.startsWith('data:')) {
        const jsonPart = line.slice(5).trim();
        if (jsonPart) candidates.push(jsonPart);
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    try {
      const rpc = JSON.parse(candidates[i]);
      if (rpc?.error || rpc?.result?.isError === true) continue;
      const textItem = Array.isArray(rpc?.result?.content)
        ? rpc.result.content.find((c) => c?.type === 'text' && typeof c.text === 'string')
        : null;
      if (!textItem) continue;
      const parsed = JSON.parse(textItem.text);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Ignore malformed SSE/JSON candidate frames.
    }
  }
  return null;
}

async function queryViaMcpRpc(mcpUrl, readerToken, payload, fetchImpl, timeoutMs) {
  if (!isAllowedMcpEndpoint(mcpUrl)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(readerToken ? { authorization: `Bearer ${readerToken}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'semantic_clinical_search',
          arguments: {
            query: payload.query || '',
            motifs: Array.isArray(payload.motifs) ? payload.motifs : [],
            category: payload.category || '',
            medications: Array.isArray(payload.medications) ? payload.medications : [],
            allergies: Array.isArray(payload.allergies) ? payload.allergies : [],
            limit: payload.limit ?? 4,
            includeCatalog: payload.includeCatalog !== false,
            language: payload.language === 'en' ? 'en' : 'fr',
          },
        },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await parseMcpToolResponse(res);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryViaMcpApi(mcpOrigin, readerToken, payload, fetchImpl, timeoutMs) {
  const cleanOrigin = String(mcpOrigin || '').trim().replace(/\/+$/, '');
  if (!isAllowedMcpEndpoint(cleanOrigin)) return null;
  if (cleanOrigin.endsWith('/mcp')) {
    const rpcData = await queryViaMcpRpc(cleanOrigin, readerToken, payload, fetchImpl, timeoutMs);
    return rpcData ? { data: rpcData, transport: 'mcp-rpc' } : null;
  }
  if (fetchImpl === fetch && (preferMcpRpcOrigins.get(cleanOrigin) || 0) > Date.now()) {
    const rpcData = await queryViaMcpRpc(`${cleanOrigin}/mcp`, readerToken, payload, fetchImpl, timeoutMs);
    if (rpcData) return { data: rpcData, transport: 'mcp-rpc' };
    preferMcpRpcOrigins.delete(cleanOrigin);
    return null;
  }
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let fallbackToRpc = false;
  try {
    const res = await fetchImpl(`${cleanOrigin}/api/clinical-search`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(readerToken ? { authorization: `Bearer ${readerToken}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (res.ok) {
      return { data: await res.json(), transport: 'mcp-api' };
    }
    if (res.status === 404 || res.status === 405) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      fallbackToRpc = true;
    } else {
      return null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (fallbackToRpc) {
    if (fetchImpl === fetch) {
      preferMcpRpcOrigins.set(cleanOrigin, Date.now() + 600_000);
    }
    const remainingMs = Math.max(250, timeoutMs - (Date.now() - startedAt));
    const rpcData = await queryViaMcpRpc(`${cleanOrigin}/mcp`, readerToken, payload, fetchImpl, remainingMs);
    return rpcData ? { data: rpcData, transport: 'mcp-rpc' } : null;
  }
  return null;
}

async function dkgSwmSparql(dkgUrl, graphId, token, sparql, fetchImpl, signal) {
  const res = await fetchImpl(`${dkgUrl}/api/query`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      sparql,
      contextGraphId: graphId,
      view: 'shared-working-memory',
    }),
    signal,
  });
  if (!res.ok) return [];
  const data = await res.json();
  const rows = data?.result?.bindings ?? data?.results?.bindings ?? [];
  return Array.isArray(rows) ? rows : [];
}

function pickProp(props, pred, language = 'fr') {
  const vals = props?.get(pred);
  if (!vals?.length) return undefined;
  const pref = language === 'en' ? 'en' : 'fr';
  const alt = pref === 'en' ? 'fr' : 'en';
  for (const raw of vals) if (bindingLang(raw) === pref) return decodeNtLiteral(raw);
  for (const raw of vals) if (!bindingLang(raw)) return decodeNtLiteral(raw);
  for (const raw of vals) if (bindingLang(raw) === alt) return decodeNtLiteral(raw);
  return decodeNtLiteral(vals[0]);
}

function buildDirectNodeMap(rows) {
  const nodes = new Map();
  for (const row of rows) {
    const s = decodeNtLiteral(row.s);
    const p = decodeNtLiteral(row.p);
    if (!s || !p) continue;
    let map = nodes.get(s);
    if (!map) { map = new Map(); nodes.set(s, map); }
    if (!map.has(p)) map.set(p, []);
    map.get(p).push(row.o);
  }
  return nodes;
}

function assembleDirectCitations(root, nodes, childUris, language = 'fr') {
  return childUris(`${PS}hasCitation`, root).map((u) => {
    const n = nodes.get(u);
    return {
      id: u.split('#citation/')[1] ? decodeURIComponent(u.split('#citation/')[1]) : undefined,
      authority: pickProp(n, `${PS}authority`, language),
      title: pickProp(n, DCTERMS_TITLE, language),
      url: pickProp(n, `${PS}sourceDocument`, language) || pickProp(n, PROV_PRIMARY, language),
    };
  }).filter((c) => isSafePublicHttpsUrl(c.url));
}

function assembleDirectProtocol(rows, baseUri, id, language = 'fr') {
  const nodes = buildDirectNodeMap(rows);
  const root = nodes.get(baseUri);
  if (!root) return null;
  const childUris = (pred, target = root) => (target?.get(pred) || []).map(decodeNtLiteral).filter(Boolean);
  const eligUri = childUris(`${PS}hasRegulatoryEligibility`)[0];
  const eligNode = eligUri ? nodes.get(eligUri) : null;
  const regulatoryEligibility = eligNode ? {
    framework: pickProp(eligNode, `${PS}framework`, language),
    activeLawSummary: pickProp(eligNode, `${PS}activeLawSummary`, language),
    physicianCommunicationRequired: pickProp(eligNode, `${PS}physicianCommunicationRequired`, language) === 'true',
    regulatoryNotes: pickProp(eligNode, `${PS}regulatoryNotes`, language),
    prerequisites: childUris(`${PS}hasPrerequisite`, eligNode).map((u) => pickProp(nodes.get(u), RDFS_LABEL, language)).filter(Boolean),
    legalExclusions: childUris(`${PS}hasLegalExclusion`, eligNode).map((u) => pickProp(nodes.get(u), RDFS_LABEL, language)).filter(Boolean),
    documentationRequired: childUris(`${PS}requiresDocumentation`, eligNode).map((u) => pickProp(nodes.get(u), RDFS_LABEL, language)).filter(Boolean),
  } : undefined;

  const decisionTree = childUris(`${PS}hasDecisionNode`).map((u) => {
    const n = nodes.get(u);
    const prioRaw = pickProp(n, `${PS}priority`, language);
    return {
      priority: prioRaw !== undefined ? Number(prioRaw) : 99,
      outcome: pickProp(n, `${PS}outcome`, language),
      label: pickProp(n, RDFS_LABEL, language),
      rationale: pickProp(n, `${PS}rationale`, language),
      conditionJson: pickProp(n, `${PS}conditionJson`, language),
    };
  }).filter((d) => d.label || d.outcome).sort((a, b) => a.priority - b.priority);

  const pl67Checklist = childUris(`${PS}hasChecklistItem`)
    .map((u) => pickProp(nodes.get(u), RDFS_LABEL, language))
    .filter(Boolean);

  const externalCatalogLinks = childUris(`${PS}hasExternalCatalogLink`).map((u) => {
    const n = nodes.get(u);
    const url = pickProp(n, `${PS}officialUrl`, language);
    return {
      id: pickProp(n, DCTERMS_ID, language),
      title: pickProp(n, DCTERMS_TITLE, language),
      authority: pickProp(n, `${PS}authority`, language),
      url: isSafePublicHttpsUrl(url) ? url : undefined,
    };
  }).filter((x) => x.title && isSafePublicHttpsUrl(x.url));

  return {
    id: pickProp(root, DCTERMS_ID, language) || id,
    uri: baseUri,
    title: pickProp(root, DCTERMS_TITLE, language) || pickProp(root, RDFS_LABEL, language),
    description: pickProp(root, DCTERMS_DESC, language),
    framework: pickProp(root, `${PS}framework`, language),
    verificationStatus: pickProp(root, `${PS}verificationStatus`, language) || 'unverified',
    curationLabel: pickProp(root, `${PS}curationLabel`, language) || CURATION_DEFAULT_LABEL,
    ...(regulatoryEligibility ? { regulatoryEligibility } : {}),
    decisionTree,
    pl67Checklist,
    externalCatalogLinks,
    redFlags: childUris(`${PS}hasRedFlag`).map((u) => {
      const n = nodes.get(u);
      return { severity: pickProp(n, `${PS}severity`, language), label: pickProp(n, RDFS_LABEL, language) };
    }).filter((x) => x.label),
    therapeuticOptions: childUris(`${PS}hasTherapeuticOption`).map((u) => {
      const n = nodes.get(u);
      return {
        line: pickProp(n, `${PS}therapyLine`, language),
        medicationInn: pickProp(n, `${PS}medicationInn`, language),
        regimen: pickProp(n, `${PS}regimen`, language),
        duration: pickProp(n, `${PS}duration`, language),
        cautions: pickProp(n, `${PS}cautions`, language),
      };
    }).filter((x) => x.medicationInn || x.regimen),
    nonPharmacologic: childUris(`${PS}hasNonPharmacologicMeasure`).map((u) => pickProp(nodes.get(u), RDFS_LABEL, language)).filter(Boolean),
    followUpPlan: childUris(`${PS}hasFollowUpMilestone`).map((u) => {
      const n = nodes.get(u);
      return {
        timeframe: pickProp(n, `${PS}timeframe`, language),
        criteria: pickProp(n, `${PS}criteria`, language),
        actionIfNotImproved: pickProp(n, `${PS}actionIfNotImproved`, language),
      };
    }).filter((x) => x.timeframe || x.criteria),
    citations: assembleDirectCitations(root, nodes, childUris, language),
  };
}

function assembleDirectDecisionTree(rows, baseUri, id, language = 'fr') {
  const nodes = buildDirectNodeMap(rows);
  const root = nodes.get(baseUri);
  if (!root) return null;
  const childUris = (pred, target = root) => (target?.get(pred) || []).map(decodeNtLiteral).filter(Boolean);

  return {
    id: pickProp(root, DCTERMS_ID, language) || id,
    uri: baseUri,
    title: pickProp(root, DCTERMS_TITLE, language) || pickProp(root, RDFS_LABEL, language),
    description: pickProp(root, DCTERMS_DESC, language),
    framework: pickProp(root, `${PS}framework`, language),
    coverageRegime: pickProp(root, `${PS}coverageRegime`, language),
    rules: (root.get(`${PS}ramqRule`) || []).map(decodeNtLiteral).filter(Boolean),
    curationLabel: pickProp(root, `${PS}curationLabel`, language) || CURATION_DEFAULT_LABEL,
    disclaimer: pickProp(root, `${PS}disclaimer`, language),
    compactSteps: childUris(`${PS}hasCompactStep`).map((u) => {
      const n = nodes.get(u);
      const prioRaw = pickProp(n, `${PS}priority`, language);
      return {
        priority: prioRaw !== undefined ? Number(prioRaw) : 99,
        label: pickProp(n, RDFS_LABEL, language),
      };
    }).filter((x) => x.label).sort((a, b) => a.priority - b.priority).map((x) => x.label),
    particularities: childUris(`${PS}hasParticularity`)
      .map((u) => pickProp(nodes.get(u), RDFS_LABEL, language))
      .filter(Boolean),
    nonCumulation: childUris(`${PS}hasNonCumulationRule`)
      .map((u) => pickProp(nodes.get(u), RDFS_LABEL, language))
      .filter(Boolean),
    nodes: childUris(`${PS}hasDecisionNode`).map((u) => {
      const n = nodes.get(u);
      const prioRaw = pickProp(n, `${PS}priority`, language);
      return {
        priority: prioRaw !== undefined ? Number(prioRaw) : 99,
        factKey: pickProp(n, `${PS}factKey`, language),
        question: pickProp(n, RDFS_LABEL, language),
        yesNext: pickProp(n, `${PS}yesNext`, language),
        noNext: pickProp(n, `${PS}noNext`, language),
        trackA: pickProp(n, `${PS}trackA`, language),
        trackB: pickProp(n, `${PS}trackB`, language),
      };
    }).filter((x) => x.question || x.factKey).sort((a, b) => a.priority - b.priority),
    citations: assembleDirectCitations(root, nodes, childUris, language),
  };
}

async function queryDirectDkgSwm(dkgApiUrl, graphId, token, payload, fetchImpl, timeoutMs) {
  const cleanUrl = String(dkgApiUrl || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/iu.test(cleanUrl)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const summaryRows = await dkgSwmSparql(
      cleanUrl,
      graphId,
      token,
      `PREFIX ps: <${PS}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?protocol ?id ?title ?description ?framework ?category ?curationLabel ?verificationStatus
WHERE {
  ?protocol a ps:ClinicalProtocol ; dcterms:identifier ?id ; dcterms:title ?title .
  OPTIONAL { ?protocol dcterms:description ?description }
  OPTIONAL { ?protocol ps:framework ?framework }
  OPTIONAL { ?protocol ps:category ?category }
  OPTIONAL { ?protocol ps:curationLabel ?curationLabel }
  OPTIONAL { ?protocol ps:verificationStatus ?verificationStatus }
} LIMIT 500`,
      fetchImpl,
      ctrl.signal,
    );
    const byId = new Map();
    const lang = payload.language === 'en' ? 'en' : 'fr';
    for (const row of summaryRows) {
      const id = decodeNtLiteral(row.id);
      const uri = decodeNtLiteral(row.protocol);
      if (!id || !uri) continue;
      let rec = byId.get(id);
      if (!rec) {
        rec = {
          id,
          uri,
          framework: decodeNtLiteral(row.framework),
          category: decodeNtLiteral(row.category),
          curationLabel: decodeNtLiteral(row.curationLabel) || CURATION_DEFAULT_LABEL,
          verificationStatus: decodeNtLiteral(row.verificationStatus) || 'unverified',
        };
        byId.set(id, rec);
      }
      const titleLang = bindingLang(row.title);
      if (!rec.title || titleLang === lang) rec.title = decodeNtLiteral(row.title);
      const descLang = bindingLang(row.description);
      if (!rec.description || descLang === lang) rec.description = decodeNtLiteral(row.description);
    }

    const terms = expandTerms([payload.query, payload.category, ...(payload.motifs || []), ...(payload.medications || [])]);
    const ranked = summaryRows.length
      ? [...byId.values()]
          .map((p) => ({
            ...p,
            score: scoreMatch([p.id, p.title, p.description, p.category].join(' '), terms),
          }))
          .filter((p) => p.score > 0)
          .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
          .slice(0, 2)
      : [];

    if (!ranked.length) {
      const treeRows = await dkgSwmSparql(
        cleanUrl,
        graphId,
        token,
        `PREFIX ps: <${PS}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?tree ?id ?title ?description ?framework ?coverageRegime ?curationLabel
WHERE {
  ?tree a ps:BillingDecisionTree ; dcterms:identifier ?id ; dcterms:title ?title .
  OPTIONAL { ?tree dcterms:description ?description }
  OPTIONAL { ?tree ps:framework ?framework }
  OPTIONAL { ?tree ps:coverageRegime ?coverageRegime }
  OPTIONAL { ?tree ps:curationLabel ?curationLabel }
} LIMIT 100`,
        fetchImpl,
        ctrl.signal,
      );

      if (treeRows.length) {
        const treeById = new Map();
        for (const row of treeRows) {
          const id = decodeNtLiteral(row.id);
          const uri = decodeNtLiteral(row.tree);
          if (!id || !uri) continue;
          let rec = treeById.get(id);
          if (!rec) {
            rec = {
              id,
              uri,
              framework: decodeNtLiteral(row.framework),
              coverageRegime: decodeNtLiteral(row.coverageRegime),
              curationLabel: decodeNtLiteral(row.curationLabel) || CURATION_DEFAULT_LABEL,
              rules: [],
              keywords: [],
            };
            treeById.set(id, rec);
          }
          const titleLang = bindingLang(row.title);
          if (!rec.title || titleLang === lang) rec.title = decodeNtLiteral(row.title);
          const descLang = bindingLang(row.description);
          if (!rec.description || descLang === lang) rec.description = decodeNtLiteral(row.description);
        }

        const byTreeUri = new Map([...treeById.values()].map((t) => [t.uri, t]));
        const ruleRows = await dkgSwmSparql(
          cleanUrl,
          graphId,
          token,
          `PREFIX ps: <${PS}>
SELECT ?tree ?rule WHERE { ?tree a ps:BillingDecisionTree ; ps:ramqRule ?rule . } LIMIT 200`,
          fetchImpl,
          ctrl.signal,
        ).catch(() => []);
        for (const r of ruleRows) {
          const rec = byTreeUri.get(decodeNtLiteral(r.tree));
          const val = decodeNtLiteral(r.rule);
          if (rec && val && !rec.rules.includes(val)) rec.rules.push(val);
        }
        const kwRows = await dkgSwmSparql(
          cleanUrl,
          graphId,
          token,
          `PREFIX ps: <${PS}>
SELECT ?tree ?keyword WHERE { ?tree a ps:BillingDecisionTree ; ps:keyword ?keyword . } LIMIT 300`,
          fetchImpl,
          ctrl.signal,
        ).catch(() => []);
        for (const k of kwRows) {
          const rec = byTreeUri.get(decodeNtLiteral(k.tree));
          const val = decodeNtLiteral(k.keyword);
          if (rec && val && !rec.keywords.includes(val)) rec.keywords.push(val);
        }

        const rankedTrees = [...treeById.values()]
          .map((t) => ({
            ...t,
            score: scoreMatch([t.id, t.title, t.description, t.coverageRegime, ...t.rules, ...t.keywords].join(' '), terms),
          }))
          .filter((t) => t.score > 0)
          .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
          .slice(0, 2);

        if (rankedTrees.length) {
          const matchedDecisionTrees = [];
          for (const item of rankedTrees) {
            if (!SAFE_PROTOCOL_ID_RE.test(item.id)) continue;
            const baseUri = `https://pharmasoins.ca/ka/decision-tree/${encodeURIComponent(item.id)}`;
            const triples = await dkgSwmSparql(
              cleanUrl,
              graphId,
              token,
              `SELECT ?s ?p ?o WHERE { ?s ?p ?o . FILTER(STR(?s) = "${baseUri}" || STRSTARTS(STR(?s), "${baseUri}#")) } LIMIT 1500`,
              fetchImpl,
              ctrl.signal,
            );
            const assembled = assembleDirectDecisionTree(triples, baseUri, item.id, lang);
            matchedDecisionTrees.push({ ...(assembled || item), score: item.score });
          }
          return {
            contextGraphId: graphId,
            matchedProtocols: [],
            matchedDecisionTrees,
            catalogReferences: [],
            warning: DKG_CURATION_WARNING,
          };
        }
      }

      const catRows = await dkgSwmSparql(
        cleanUrl,
        graphId,
        token,
        `PREFIX ps: <${PS}>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?entry ?id ?title ?authority ?url ?category ?description ?curationLabel
WHERE {
  ?entry a ps:ReferenceCatalogEntry ; dcterms:identifier ?id ; dcterms:title ?title ; ps:authority ?authority ; ps:officialUrl ?url .
  OPTIONAL { ?entry ps:category ?category }
  OPTIONAL { ?entry dcterms:description ?description }
  OPTIONAL { ?entry ps:curationLabel ?curationLabel }
} LIMIT 500`,
        fetchImpl,
        ctrl.signal,
      );
      if (!catRows.length) return null;

      const byEntry = new Map();
      for (const row of catRows) {
        const entryUri = decodeNtLiteral(row.entry);
        const url = decodeNtLiteral(row.url);
        if (!entryUri || !isSafePublicHttpsUrl(url)) continue;
        let rec = byEntry.get(entryUri);
        if (!rec) {
          rec = {
            id: decodeNtLiteral(row.id) || '',
            title: decodeNtLiteral(row.title) || '',
            authority: decodeNtLiteral(row.authority) || '',
            url: url.trim(),
            category: decodeNtLiteral(row.category) || '',
            description: decodeNtLiteral(row.description) || '',
            curationLabel: decodeNtLiteral(row.curationLabel) || CURATION_DEFAULT_LABEL,
          };
          byEntry.set(entryUri, rec);
        } else {
          const titleLang = bindingLang(row.title);
          if (titleLang === lang) rec.title = decodeNtLiteral(row.title) || rec.title;
          const descLang = bindingLang(row.description);
          if (descLang === lang) rec.description = decodeNtLiteral(row.description) || rec.description;
        }
      }
      const catalogReferences = [...byEntry.values()]
        .map((c) => ({
          ...c,
          score: scoreMatch([c.id, c.title, c.authority, c.category, c.description].join(' '), terms),
        }))
        .filter((c) => c.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 4);
      if (!catalogReferences.length) return null;
      return {
        contextGraphId: graphId,
        matchedProtocols: [],
        catalogReferences,
        warning: DKG_CURATION_WARNING,
      };
    }

    const matchedProtocols = [];
    for (const item of ranked) {
      if (!SAFE_PROTOCOL_ID_RE.test(item.id)) continue;
      const baseUri = `https://pharmasoins.ca/ka/protocol/${encodeURIComponent(item.id)}`;
      const triples = await dkgSwmSparql(
        cleanUrl,
        graphId,
        token,
        `SELECT ?s ?p ?o WHERE { ?s ?p ?o . FILTER(STR(?s) = "${baseUri}" || STRSTARTS(STR(?s), "${baseUri}#")) } LIMIT 1500`,
        fetchImpl,
        ctrl.signal,
      );
      const assembled = assembleDirectProtocol(triples, baseUri, item.id, lang);
      matchedProtocols.push({ ...(assembled || item), score: item.score });
    }

    return {
      contextGraphId: graphId,
      matchedProtocols,
      catalogReferences: [],
      warning: DKG_CURATION_WARNING,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchClinicalKnowledgeContext({
  env = null,
  scrubbed = null,
  extra = {},
  task = 'analyze',
  routineNewFile = false,
  cachedDkgContext = null,
  fetchImpl = fetch,
  timeoutMs = 8500,
} = {}) {
  if (!shouldQueryClinicalKnowledge({ task, scrubbed, routineNewFile })) return null;
  const mcpOrigin = String(env?.PHARMASOINS_MCP_ORIGIN || env?.MCP_ORIGIN || '').trim();
  const dkgApiUrl = String(env?.DKG_API_URL || '').trim();
  if (!mcpOrigin && !dkgApiUrl) return null;

  const queryPayload = buildKnowledgeQuery({ scrubbed, extra });
  if (!queryPayload.query && !queryPayload.motifs.length && !queryPayload.medications.length) {
    return null;
  }

  const rawGraphId = String(env?.PHARMASOINS_DKG_GRAPH_ID || '').trim();
  const graphId = SAFE_GRAPH_ID_RE.test(rawGraphId) && rawGraphId !== 'pharmasoins' && rawGraphId !== 'pharmasoins-curated'
    ? rawGraphId
    : DEFAULT_PHARMASOINS_DKG_GRAPH_ID;

  const queryFingerprint = knowledgeQueryFingerprint({
    language: queryPayload.language,
    query: queryPayload.baseQuery,
    motifs: queryPayload.motifs,
    medications: queryPayload.medications,
    categories: [queryPayload.category, ...(queryPayload.clinicalConcepts || [])],
    allergies: queryPayload.allergies,
  });

  const validatedClientCache = validateCachedDkgContext(cachedDkgContext, queryFingerprint);
  if (validatedClientCache) return validatedClientCache;

  const memKey = `${graphId}|${queryFingerprint}`;
  if (fetchImpl === fetch) {
    const hit = dkgRagResultCache.get(memKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        promptBlock: hit.result.promptBlock,
        citations: hit.result.citations,
        knowledgeMeta: { ...hit.result.knowledgeMeta, reusedCache: true },
        ...(hit.result.mcpTrace ? { mcpTrace: hit.result.mcpTrace } : {}),
        queryFingerprint,
      };
    }
    if (hit) dkgRagResultCache.delete(memKey);
  }

  const allergyScreening = screenAllergiesLocally({
    allergies: queryPayload.allergies,
    medications: queryPayload.medications,
    query: queryPayload.query,
    language: queryPayload.language,
  });

  const rememberAndReturn = (finalized) => {
    const out = { ...finalized, queryFingerprint };
    if (fetchImpl === fetch) {
      if (dkgRagResultCache.size >= DKG_RAG_CACHE_MAX) {
        const oldestKey = dkgRagResultCache.keys().next().value;
        if (oldestKey !== undefined) dkgRagResultCache.delete(oldestKey);
      }
      dkgRagResultCache.set(memKey, { expiresAt: Date.now() + DKG_RAG_CACHE_TTL_MS, result: out });
    }
    return out;
  };

  if (mcpOrigin) {
    const readerToken = String(env?.AIPHARM_READER_TOKEN || '').trim();
    const wirePayload = {
      query: queryPayload.query,
      motifs: queryPayload.motifs,
      category: queryPayload.category,
      medications: queryPayload.medications,
      allergies: queryPayload.allergies,
      language: queryPayload.language,
      limit: 4,
      includeCatalog: true,
    };
    const [mcpRes, sourceHealthWarnings] = await Promise.all([
      queryViaMcpApi(mcpOrigin, readerToken, wirePayload, fetchImpl, timeoutMs),
      fetchCachedSourceHealthWarnings(mcpOrigin, readerToken, fetchImpl),
    ]);
    const finalized = mcpRes?.data ? finalizeKnowledgeResult(mcpRes.data, {
      transport: mcpRes.transport,
      graphId: mcpRes.data.contextGraphId || graphId,
      language: queryPayload.language,
      allergyScreening,
      sourceHealthWarnings,
    }) : null;
    if (finalized) return rememberAndReturn(finalized);
  }

  if (dkgApiUrl) {
    const dkgToken = String(env?.DKG_API_TOKEN || env?.DKG_AUTH_TOKEN || '').trim();
    const swmData = await queryDirectDkgSwm(
      dkgApiUrl,
      graphId,
      dkgToken,
      queryPayload,
      fetchImpl,
      timeoutMs,
    );
    const finalized = swmData ? finalizeKnowledgeResult(swmData, {
      transport: 'dkg-swm',
      graphId,
      language: queryPayload.language,
      allergyScreening,
      sourceHealthWarnings: [],
    }) : null;
    if (finalized) return rememberAndReturn(finalized);
  }

  return null;
}
