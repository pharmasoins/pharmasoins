// Pure, zero-dependency clinical outbound documents module for Pharmasoins:
// 1. Avis / Communication au prescripteur (doctor fax / letter)
// 2. Requête d'analyses de laboratoire (Quebec hospital/OPTiLAB-style standard requisition)
// 3. Plan d'action patient (Consultations & Suivis — plain language PDF + copy)
// Safe for Node, Cloudflare Worker, and browser runtimes. Zero DOM, zero network calls.

export const LAB_DEPARTMENTS = Object.freeze([
  { id: 'biochimie', labelFr: 'Biochimie / Rénal', labelEn: 'Biochemistry / Renal' },
  { id: 'metabolique', labelFr: 'Métabolique / Endocrinien', labelEn: 'Metabolic / Endocrine' },
  { id: 'hepatique', labelFr: 'Bilan hépatique', labelEn: 'Liver Panel' },
  { id: 'hematologie', labelFr: 'Hématologie / Coagulation', labelEn: 'Hematology / Coagulation' },
  { id: 'tdm', labelFr: 'Dosages thérapeutiques (TDM)', labelEn: 'Therapeutic Drug Monitoring' },
  { id: 'urine_micro', labelFr: 'Urine & Microbiologie', labelEn: 'Urine & Microbiology' },
]);

export const LAB_TESTS = Object.freeze([
  // Biochimie / Rénal
  { id: 'CREAT', dept: 'biochimie', code: 'CREAT', labelFr: 'Créatinine + DFGe', labelEn: 'Creatinine + eGFR', tube: 'Barricor' },
  { id: 'IONO', dept: 'biochimie', code: 'NA/K/CL', labelFr: 'Électrolytes (Na, K, Cl)', labelEn: 'Electrolytes (Na, K, Cl)', tube: 'Barricor' },
  { id: 'UREE', dept: 'biochimie', code: 'UREE', labelFr: 'Urée', labelEn: 'Urea (BUN)', tube: 'Barricor' },
  { id: 'CA_ALB', dept: 'biochimie', code: 'CA/ALB', labelFr: 'Calcium + Albumine', labelEn: 'Calcium + Albumin', tube: 'Barricor' },
  { id: 'MG', dept: 'biochimie', code: 'MG', labelFr: 'Magnésium', labelEn: 'Magnesium', tube: 'Barricor' },
  { id: 'PO4', dept: 'biochimie', code: 'PO4', labelFr: 'Phosphore', labelEn: 'Phosphate', tube: 'Barricor' },
  { id: 'AU', dept: 'biochimie', code: 'AU', labelFr: 'Acide urique', labelEn: 'Uric acid', tube: 'Barricor' },
  // Métabolique / Endocrinien
  { id: 'GLUJ', dept: 'metabolique', code: 'GLUJ', labelFr: 'Glycémie à jeun', labelEn: 'Fasting glucose', tube: 'Barricor', fasting: true },
  { id: 'HBA1C', dept: 'metabolique', code: 'HBA1C', labelFr: 'HbA1c', labelEn: 'HbA1c', tube: 'EDTA (lavande)' },
  { id: 'LIPID', dept: 'metabolique', code: 'LIPID', labelFr: 'Bilan lipidique (CT, HDL, LDL, TG)', labelEn: 'Lipid panel (TC, HDL, LDL, TG)', tube: 'Barricor' },
  { id: 'TSH', dept: 'metabolique', code: 'TSH', labelFr: 'TSH', labelEn: 'TSH', tube: 'Barricor' },
  { id: 'T4L', dept: 'metabolique', code: 'T4L', labelFr: 'T4 libre', labelEn: 'Free T4', tube: 'Barricor' },
  // Bilan hépatique
  { id: 'ALT', dept: 'hepatique', code: 'ALT', labelFr: 'ALT', labelEn: 'ALT', tube: 'Barricor' },
  { id: 'AST', dept: 'hepatique', code: 'AST', labelFr: 'AST', labelEn: 'AST', tube: 'Barricor' },
  { id: 'ALP', dept: 'hepatique', code: 'ALP', labelFr: 'Phosphatase alcaline (ALP)', labelEn: 'Alkaline phosphatase (ALP)', tube: 'Barricor' },
  { id: 'GGT', dept: 'hepatique', code: 'GGT', labelFr: 'GGT', labelEn: 'GGT', tube: 'Barricor' },
  { id: 'BILI', dept: 'hepatique', code: 'BILI', labelFr: 'Bilirubine totale', labelEn: 'Total bilirubin', tube: 'Barricor' },
  // Hématologie / Coagulation
  { id: 'FSC', dept: 'hematologie', code: 'FSC', labelFr: 'FSC (Formule sanguine complète)', labelEn: 'CBC (Complete blood count)', tube: 'EDTA (lavande)' },
  { id: 'RETIC', dept: 'hematologie', code: 'RETIC', labelFr: 'Réticulocytes', labelEn: 'Reticulocytes', tube: 'EDTA (lavande)' },
  { id: 'FERR', dept: 'hematologie', code: 'FERR', labelFr: 'Ferritine', labelEn: 'Ferritin', tube: 'Barricor' },
  { id: 'FER', dept: 'hematologie', code: 'FER/TIBC', labelFr: 'Fer sérique + TIBC / sat.', labelEn: 'Serum iron + TIBC / TSAT', tube: 'Barricor', fasting: true },
  { id: 'B12', dept: 'hematologie', code: 'B12', labelFr: 'Vitamine B12', labelEn: 'Vitamin B12', tube: 'Barricor' },
  { id: 'FOL', dept: 'hematologie', code: 'FOL', labelFr: 'Folates sériques', labelEn: 'Serum folate', tube: 'Barricor' },
  { id: 'INR', dept: 'hematologie', code: 'INR/TP', labelFr: 'INR / Temps de prothrombine', labelEn: 'INR / PT', tube: 'Citrate (bleu)' },
  { id: 'TCA', dept: 'hematologie', code: 'TCA', labelFr: 'TCA (PTT)', labelEn: 'aPTT', tube: 'Citrate (bleu)' },
  // Dosages thérapeutiques (TDM)
  { id: 'LITH', dept: 'tdm', code: 'LITH', labelFr: 'Lithium (12 h post-dose)', labelEn: 'Lithium (12h post-dose)', tube: 'Sérum (rouge)', trough: true },
  { id: 'DIGOX', dept: 'tdm', code: 'DIGOX', labelFr: 'Digoxine (≥ 6–8 h post-dose)', labelEn: 'Digoxin (≥ 6–8h post-dose)', tube: 'Barricor', trough: true },
  { id: 'VALP', dept: 'tdm', code: 'VALP', labelFr: 'Acide valproïque (creux)', labelEn: 'Valproic acid (trough)', tube: 'Barricor', trough: true },
  { id: 'CARB', dept: 'tdm', code: 'CARB', labelFr: 'Carbamazépine (creux)', labelEn: 'Carbamazepine (trough)', tube: 'Barricor', trough: true },
  { id: 'PHEN', dept: 'tdm', code: 'PHEN', labelFr: 'Phénytoïne (creux + albumine)', labelEn: 'Phenytoin (trough + albumin)', tube: 'Barricor', trough: true },
  { id: 'TACRO', dept: 'tdm', code: 'TACRO', labelFr: 'Tacrolimus / Cyclosporine (creux)', labelEn: 'Tacrolimus / Cyclosporine (trough)', tube: 'EDTA (lavande)', trough: true },
  // Urine & Microbiologie
  { id: 'SMU', dept: 'urine_micro', code: 'SMU', labelFr: 'Analyse d’urine + microscopie', labelEn: 'Urinalysis + microscopy', tube: 'Pot urine stérile' },
  { id: 'CURI', dept: 'urine_micro', code: 'CURI', labelFr: 'Culture d’urine + antibiogramme', labelEn: 'Urine culture & sensitivity', tube: 'Tube acide borique' },
  { id: 'RAC', dept: 'urine_micro', code: 'MALU/RAC', labelFr: 'Ratio albumine/créatinine urinaire (RAC)', labelEn: 'Urine albumin/creatinine ratio (uACR)', tube: 'Pot urine' },
  { id: 'GORGE', dept: 'urine_micro', code: 'GORGE', labelFr: 'Culture de gorge (Strep A)', labelEn: 'Throat culture (Strep A)', tube: 'Écouvillon ESwab' },
  { id: 'HPYLO', dept: 'urine_micro', code: 'HPYLO', labelFr: 'Antigène H. pylori (selles)', labelEn: 'H. pylori stool antigen', tube: 'Pot selles stérile' },
  { id: 'ITSS', dept: 'urine_micro', code: 'COBAS', labelFr: 'TAAN ITSS (Chlamydia / Gonorrhée)', labelEn: 'STI NAAT (Chlamydia / Gonorrhea)', tube: 'Tube Cobas PCR' },
  { id: 'CMYCO', dept: 'urine_micro', code: 'CMYCO', labelFr: 'Culture mycologique (ongles / peau)', labelEn: 'Fungal culture (nail / skin)', tube: 'Contenant stérile' },
]);

export const LAB_TEST_MAP = new Map(LAB_TESTS.map((t) => [t.id, t]));

export const LAB_QUICK_PANELS = Object.freeze([
  {
    id: 'hta-renal',
    labelFr: 'HTA / Rénal',
    labelEn: 'HTN / Renal',
    tests: ['CREAT', 'IONO'],
    indicationFr: 'Suivi fonction rénale et électrolytes (HTA / IECA / ARA / diurétique).',
    indicationEn: 'Renal function and electrolyte monitoring (HTN / ACEi / ARB / diuretic).',
    matchRe: /\b(hta|hypertension|pression|tension|ramipril|perindopril|lisinopril|enalapril|losartan|valsartan|irbesartan|candesartan|telmisartan|olmesartan|ieca|iec\b|ara\b|hctz|hydrochlorothiazide|indapamide|chlorthalidone|furosemide|lasix|spironolactone|diuretique|amlodipine|renal|creatinine|dfge|potassium|kaliemie)\b/i,
  },
  {
    id: 'diabete',
    labelFr: 'Diabète T2',
    labelEn: 'Type 2 Diabetes',
    tests: ['HBA1C', 'CREAT', 'RAC'],
    indicationFr: 'Suivi glycémique et protection rénale (diabète de type 2).',
    indicationEn: 'Glycemic and renal monitoring (type 2 diabetes).',
    matchRe: /\b(diabete|diabetes|hba1c|a1c|glycemie|metformine|metformin|empagliflozine|dapagliflozine|canagliflozine|jardiance|forxiga|sglt2|semaglutide|ozempic|rybelsus|tirzepatide|mounjaro|liraglutide|glp-?1|gliclazide|insuline|insulin|sitagliptine|linagliptine)\b/i,
  },
  {
    id: 'lipides-foie',
    labelFr: 'Lipides / Foie',
    labelEn: 'Lipids / Liver',
    tests: ['LIPID', 'ALT'],
    indicationFr: 'Suivi bilan lipidique et tolérance hépatique (statine / hypolipémiant).',
    indicationEn: 'Lipid profile and hepatic safety monitoring (statin / lipid therapy).',
    matchRe: /\b(statine|statin|atorvastatine|rosuvastatine|simvastatine|pravastatine|ezetimibe|fenofibrate|dyslipidemie|cholesterol|ldl|triglycerides|lipid|lipides)\b/i,
  },
  {
    id: 'thyroide',
    labelFr: 'Thyroïde',
    labelEn: 'Thyroid',
    tests: ['TSH'],
    indicationFr: 'Contrôle de la TSH après ajustement ou suivi de lévothyroxine.',
    indicationEn: 'TSH check following levothyroxine initiation, adjustment, or annual follow-up.',
    matchRe: /\b(tsh|thyroide|hypothyroidie|hyperthyroidie|levothyroxine|synthroid|eltroxin|methimazole|tapazole)\b/i,
  },
  {
    id: 'anticoag-inr',
    labelFr: 'INR (Warfarine)',
    labelEn: 'INR (Warfarin)',
    tests: ['INR'],
    indicationFr: 'Contrôle INR sous warfarine (ajustement ou interaction).',
    indicationEn: 'INR monitoring on warfarin (dose titration or interaction check).',
    matchRe: /\b(inr|warfarine|warfarin|coumadin)\b/i,
  },
  {
    id: 'anticoag-aod',
    labelFr: 'AOD (Rénal / FSC)',
    labelEn: 'DOAC (Renal / CBC)',
    tests: ['CREAT', 'FSC', 'ALT'],
    indicationFr: 'Suivi annuel fonction rénale et FSC sous anticoagulant oral direct (AOD).',
    indicationEn: 'Periodic renal function and CBC monitoring on DOAC therapy.',
    matchRe: /\b(aod|doac|apixaban|eliquis|rivaroxaban|xarelto|edoxaban|lixiana|dabigatran|pradaxa)\b/i,
  },
  {
    id: 'anemie-b12',
    labelFr: 'Anémie / Fer / B12',
    labelEn: 'Anemia / Iron / B12',
    tests: ['FSC', 'FERR', 'B12'],
    indicationFr: 'Suivi hématologique, réserves martiales (ferritine) et vitamine B12.',
    indicationEn: 'Hematologic, ferritin, and vitamin B12 follow-up.',
    matchRe: /\b(anemie|anemia|ferritine|ferritin|fer\b|b12|vitamine b12|hemoglobine|folate|palafer|feramax)\b/i,
  },
  {
    id: 'lithium',
    labelFr: 'Lithium (TDM)',
    labelEn: 'Lithium (TDM)',
    tests: ['LITH', 'CREAT', 'TSH', 'CA_ALB'],
    trough: true,
    indicationFr: 'Dosage lithium (12 h post-dose) et surveillance rénale/thyroïdienne.',
    indicationEn: 'Lithium level (12h post-dose) with renal and thyroid monitoring.',
    matchRe: /\b(lithium|carbolith|lithane)\b/i,
  },
  {
    id: 'tdm-general',
    labelFr: 'Digoxine / Antiépil.',
    labelEn: 'Digoxin / Anticonvulsant',
    tests: ['DIGOX', 'CREAT', 'IONO'],
    trough: true,
    indicationFr: 'Dosage thérapeutique (creux) et bilan électrolytique / rénal.',
    indicationEn: 'Therapeutic drug level (trough) with renal and electrolyte panel.',
    matchRe: /\b(digoxine|digoxin|lanoxin|valproate|valproique|epival|depakene|carbamazepine|tegretol|phenytoine|dilantin)\b/i,
  },
  {
    id: 'itu-urine',
    labelFr: 'Urine / ITU',
    labelEn: 'Urine / UTI',
    tests: ['SMU', 'CURI'],
    indicationFr: 'Analyse et culture d’urine avec antibiogramme (infection urinaire).',
    indicationEn: 'Urinalysis and urine culture with sensitivity (UTI evaluation).',
    matchRe: /\b(itu|uti|urinaire|cystite|dysurie|pyelonephrite|nitrofurantoine|macrobid|fosfomycine|monurol|trimethoprime|bactrim)\b/i,
  },
  {
    id: 'goutte',
    labelFr: 'Goutte',
    labelEn: 'Gout',
    tests: ['AU', 'CREAT'],
    indicationFr: 'Suivi acide urique sérique et fonction rénale (traitement hypo-uricémiant).',
    indicationEn: 'Serum uric acid and renal monitoring (urate-lowering therapy).',
    matchRe: /\b(goutte|gout|allopurinol|febuxostat|uloric|colchicine|acide urique|uricemie)\b/i,
  },
  {
    id: 'haute-vigilance',
    labelFr: 'MTX / Amiodarone',
    labelEn: 'MTX / Amiodarone',
    tests: ['FSC', 'CREAT', 'ALT', 'AST', 'TSH'],
    indicationFr: 'Surveillance hématologique, rénale, hépatique et/ou thyroïdienne (médicament à haute vigilance).',
    indicationEn: 'Hematologic, renal, hepatic, and/or thyroid safety monitoring (high-alert medication).',
    matchRe: /\b(methotrexate|mtx|amiodarone|cordarone|azathioprine|leflunomide|terbinafine|lamisil|isotretinoine|accutane)\b/i,
  },
  {
    id: 'strep-gorge',
    labelFr: 'Gorge (Strep A)',
    labelEn: 'Throat (Strep A)',
    tests: ['GORGE'],
    indicationFr: 'Culture de gorge pour dépistage streptocoque bêta-hémolytique du groupe A.',
    indicationEn: 'Throat culture for Group A Streptococcus.',
    matchRe: /\b(strep|streptocoque|pharyngite|amygdalite|mal de gorge|centor|mcisaac)\b/i,
  },
]);

export const DOCTOR_NOTICE_TYPES = Object.freeze([
  { id: 'prolongation', labelFr: 'Prolongation', labelEn: 'Extension', headingFr: 'Avis de prolongation d’ordonnance', headingEn: 'Prescription Extension Notice' },
  { id: 'ajustement', labelFr: 'Ajustement', labelEn: 'Adjustment', headingFr: 'Avis d’ajustement de thérapie', headingEn: 'Therapy Adjustment Notice' },
  { id: 'initiation', labelFr: 'Initiation', labelEn: 'Initiation', headingFr: 'Avis d’initiation de traitement', headingEn: 'Treatment Initiation Notice' },
  { id: 'substitution', labelFr: 'Substitution', labelEn: 'Substitution', headingFr: 'Avis de substitution médicamenteuse', headingEn: 'Medication Substitution Notice' },
  { id: 'opinion', labelFr: 'Opinion', labelEn: 'Opinion', headingFr: 'Opinion pharmaceutique', headingEn: 'Pharmaceutical Opinion' },
  { id: 'reference', labelFr: 'Référence', labelEn: 'Referral', headingFr: 'Référence médicale', headingEn: 'Medical Referral' },
]);

function fold(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function cleanLine(str, max = 240) {
  return String(str ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanBlock(str, max = 3000) {
  return String(str ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

/**
 * Deterministic, zero-slop lab requisition auto-selector from a Consultation and/or Suivi context.
 */
export function suggestLabRequisitionFromContext(ctx = {}, locale = 'fr') {
  const en = locale === 'en';
  const corpus = [
    ctx.act,
    ctx.category,
    ctx.reason,
    ctx.note,
    ctx.origNote,
    ctx.assessment,
    ctx.medications,
    ctx.patientSummary,
    ctx.nextNote,
  ].filter(Boolean).join(' \n ');
  const folded = fold(corpus);

  const selected = new Set();
  const matchedPanels = [];
  const indications = [];
  let fasting = false;
  let trough = false;
  let urgent = ctx.urgency === 'urgent';

  for (const panel of LAB_QUICK_PANELS) {
    if (panel.matchRe.test(folded)) {
      matchedPanels.push(panel.id);
      for (const id of panel.tests) {
        if (LAB_TEST_MAP.has(id)) selected.add(id);
      }
      if (panel.trough) trough = true;
      indications.push(en ? panel.indicationEn : panel.indicationFr);
    }
  }

  // Fine-grained single-drug/test refinements so TDM & specific labs are razor-sharp.
  if (/\b(valproate|valproique|epival|depakene)\b/i.test(folded)) {
    selected.delete('DIGOX');
    selected.add('VALP');
    selected.add('ALT');
    selected.add('FSC');
    trough = true;
  }
  if (/\b(carbamazepine|tegretol)\b/i.test(folded)) {
    selected.delete('DIGOX');
    selected.add('CARB');
    selected.add('IONO');
    selected.add('FSC');
    trough = true;
  }
  if (/\b(phenytoine|dilantin)\b/i.test(folded)) {
    selected.delete('DIGOX');
    selected.add('PHEN');
    selected.add('CA_ALB');
    trough = true;
  }
  if (/\b(tacrolimus|cyclosporine|prograf|neoral)\b/i.test(folded)) {
    selected.add('TACRO');
    selected.add('CREAT');
    selected.add('IONO');
    trough = true;
  }
  if (/\b(metformine|metformin)\b/i.test(folded) && /\b(b12|neuropathie|long terme|carence)\b/i.test(folded)) {
    selected.add('B12');
  }
  if (/\b(terbinafine|lamisil|onychomycose)\b/i.test(folded)) {
    selected.add('CMYCO');
    selected.add('ALT');
    selected.delete('TSH');
  }
  if (/\b(itss|chlamydia|gonorrhee|prep|ppe)\b/i.test(folded)) {
    selected.add('ITSS');
  }
  if (/\b(h\.?\s*pylori|pylori)\b/i.test(folded)) {
    selected.add('HPYLO');
  }
  if (/\b(a jeun|fasting|glycemie a jeun)\b/i.test(folded)) {
    fasting = true;
    selected.add('GLUJ');
  }
  if (/\b(creux|trough|avant dose|12\s*h)\b/i.test(folded)) {
    trough = true;
  }
  if (/\b(creatinine|dfge|renal|rein)\b/i.test(folded)) selected.add('CREAT');
  if (/\b(potassium|sodium|electrolyte|iono)\b/i.test(folded)) selected.add('IONO');
  if (/\b(hba1c|a1c)\b/i.test(folded)) selected.add('HBA1C');
  if (/\b(fsc|cbc|hemoglobine|plaquettes)\b/i.test(folded)) selected.add('FSC');
  if (/\b(alt|ast|foie|hepatique|bilan hepatique)\b/i.test(folded)) {
    selected.add('ALT');
    selected.add('AST');
  }
  if (/\b(ggt)\b/i.test(folded)) selected.add('GGT');
  if (/\b(t4\s*libre|t4l|free t4)\b/i.test(folded)) selected.add('T4L');
  if (/\b(calcium|calcemie)\b/i.test(folded)) selected.add('CA_ALB');
  if (/\b(magnesium|hypomagnesemie)\b/i.test(folded)) selected.add('MG');

  // If this is explicitly a lab follow-up with generic wording and no match yet, default to Creatinine + Electrolytes.
  if (selected.size === 0 && (ctx.act === 'labo' || /\b(labo|prise de sang|bilan sanguin|analyses?)\b/i.test(folded))) {
    selected.add('CREAT');
    selected.add('IONO');
    indications.push(en
      ? 'Follow-up laboratory monitoring requested by the pharmacist.'
      : 'Suivi d’analyses de laboratoire demandé par le pharmacien.');
  }

  for (const id of selected) {
    const def = LAB_TEST_MAP.get(id);
    if (def?.fasting) fasting = true;
    if (def?.trough) trough = true;
  }

  const rawReason = cleanLine(ctx.note || ctx.origNote || ctx.reason || '', 180);
  const indication = indications.length
    ? indications.slice(0, 2).join(' ')
    : (rawReason || (en ? 'Clinical follow-up monitoring.' : 'Suivi clinique et surveillance thérapeutique.'));

  return {
    testIds: [...selected],
    matchedPanels,
    fasting,
    trough,
    urgent,
    indication,
    otherTests: '',
  };
}

/**
 * Safely parse an AI JSON lab suggestion, strictly whitelisting test IDs against LAB_TEST_MAP.
 */
export function parseAiLabSuggestion(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      obj = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const testIds = Array.isArray(obj.testIds)
    ? [...new Set(obj.testIds.map((x) => String(x || '').trim().toUpperCase()).filter((id) => LAB_TEST_MAP.has(id)))]
    : [];
  return {
    testIds,
    fasting: Boolean(obj.fasting),
    trough: Boolean(obj.trough),
    urgent: Boolean(obj.urgent),
    indication: cleanLine(obj.indication || '', 260),
    otherTests: cleanLine(obj.otherTests || '', 200),
  };
}

function inferDoctorNoticeType(ctx = {}) {
  const txt = fold([ctx.act, ctx.outcome, ctx.assessment, ctx.note, ctx.reason].filter(Boolean).join(' '));
  if (ctx.outcome === 'referred' || /\b(reference|referer|orienter|urgence|evaluer par le medecin|avis medical)\b/.test(txt)) {
    return 'reference';
  }
  if (/\b(prolongation|prolonger|renouvellement temporaire)\b/.test(txt)) return 'prolongation';
  if (/\b(substitution|rupture|penurie|remplacer par)\b/.test(txt)) return 'substitution';
  if (/\b(ajustement|ajuster|titration|augmenter|diminuer|modifier la dose)\b/.test(txt) || ctx.act === 'ajustement' || ctx.outcome === 'adjusted') {
    return 'ajustement';
  }
  if (/\b(initiation|initier|amorcer|prescrire|prescription)\b/.test(txt)) return 'initiation';
  return 'opinion';
}

/**
 * Build a concise, direct, professional doctor communication draft from Consultation or Suivi.
 */
export function buildDoctorCommunicationDraft(ctx = {}, locale = 'fr') {
  const en = locale === 'en';
  const noticeType = inferDoctorNoticeType(ctx);
  const subject = cleanLine(
    ctx.subject
      || ctx.reason
      || ctx.origNote
      || (ctx.act === 'ajustement' ? (en ? 'Therapy adjustment' : 'Ajustement thérapeutique')
        : ctx.act === 'labo' ? (en ? 'Laboratory follow-up' : 'Suivi d’analyses de laboratoire')
        : (en ? 'Clinical pharmacy follow-up' : 'Suivi clinique en pharmacie')),
    160,
  );

  const lines = [];
  const clinicalSource = cleanBlock(ctx.assessment || ctx.note || ctx.origNote || '', 1200);
  if (clinicalSource) {
    // Keep concise clinical facts; strip verbose headings if pasted from SOAP.
    const compactLines = clinicalSource
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^[-=]{3,}$/.test(l))
      .slice(0, 8);
    lines.push(...compactLines);
  } else {
    lines.push(en
      ? `• Reason / context: ${subject}`
      : `• Motif / contexte : ${subject}`);
    if (ctx.medications) {
      lines.push(en
        ? `• Relevant medication(s): ${cleanLine(ctx.medications, 180)}`
        : `• Médicament(s) concerné(s) : ${cleanLine(ctx.medications, 180)}`);
    }
    lines.push(en
      ? '• Clinical action / recommendation: [to specify]'
      : '• Conduite / recommandation : [à préciser]');
  }

  const followUp = cleanLine(
    ctx.nextDueOn
      ? (en
        ? `Planned pharmacy follow-up on ${ctx.nextDueOn}${ctx.nextNote ? ` (${ctx.nextNote})` : ''}.`
        : `Suivi prévu en pharmacie le ${ctx.nextDueOn}${ctx.nextNote ? ` (${ctx.nextNote})` : ''}.`)
      : (en
        ? 'Follow-up scheduled at the pharmacy; please notify us of any changes.'
        : 'Suivi assuré en pharmacie; merci de nous aviser de toute modification.'),
    240,
  );

  return {
    noticeType,
    prescriberName: cleanLine(ctx.prescriberName || '', 120),
    prescriberFax: cleanLine(ctx.prescriberFax || '', 40),
    prescriberClinic: cleanLine(ctx.prescriberClinic || '', 140),
    subject,
    body: lines.join('\n'),
    followUp,
    includeReplyBox: noticeType === 'opinion' || noticeType === 'reference' || noticeType === 'substitution',
    logToArt265: true,
  };
}

/**
 * Format doctor communication as clean plain text (fax / LGP / secure message).
 */
export function formatDoctorPlainText(doc = {}, meta = {}, locale = 'fr') {
  const en = locale === 'en';
  const typeDef = DOCTOR_NOTICE_TYPES.find((t) => t.id === doc.noticeType) || DOCTOR_NOTICE_TYPES[4];
  const heading = en ? typeDef.headingEn : typeDef.headingFr;
  const dateStr = meta.date || new Date().toISOString().slice(0, 10);
  const out = [];
  out.push(heading.toUpperCase());
  out.push(`${en ? 'Date' : 'Date'} : ${dateStr}`);
  if (meta.pharmacyName) {
    out.push(`${en ? 'From' : 'De'} : ${meta.pharmacyName}${meta.pharmacyPhone ? ` · Tél. ${meta.pharmacyPhone}` : ''}${meta.pharmacyFax ? ` · Téléc. ${meta.pharmacyFax}` : ''}`);
  }
  if (doc.prescriberName || doc.prescriberClinic || doc.prescriberFax) {
    out.push(`${en ? 'To' : 'À'} : ${[doc.prescriberName, doc.prescriberClinic, doc.prescriberFax ? `Téléc. ${doc.prescriberFax}` : ''].filter(Boolean).join(' — ')}`);
  }
  const patBits = [
    meta.patientName,
    meta.patientDob ? `${en ? 'DOB' : 'DDN'} : ${meta.patientDob}` : '',
    meta.patientRamq ? `NAM : ${meta.patientRamq}` : '',
  ].filter(Boolean);
  if (patBits.length) out.push(`${en ? 'Patient' : 'Patient(e)'} : ${patBits.join(' · ')}`);
  if (doc.subject) out.push(`${en ? 'Re' : 'Objet'} : ${doc.subject}`);
  out.push('');
  out.push(cleanBlock(doc.body || ''));
  if (doc.followUp) {
    out.push('');
    out.push(`${en ? 'Follow-up' : 'Suivi'} : ${cleanLine(doc.followUp, 300)}`);
  }
  if (doc.includeReplyBox) {
    out.push('');
    out.push(en
      ? 'Prescriber reply: [ ] Approved   [ ] Modified   [ ] Declined — Signature / Date: ___________________'
      : 'Réponse du prescripteur : [ ] Approuvé   [ ] Modifié   [ ] Refusé — Signature / Date : ___________________');
  }
  const sig = [meta.pharmacistName, meta.pharmacistLicense ? `OPQ #${meta.pharmacistLicense}` : ''].filter(Boolean).join(' · ');
  if (sig) {
    out.push('');
    out.push(`${en ? 'Pharmacist' : 'Pharmacien(ne)'} : ${sig}`);
  }
  return out.join('\n').trim();
}

/**
 * Build a concise, plain-language Patient Action Plan from either a Consultation OR a Suivi.
 */
export function buildPatientActionPlanDraft(ctx = {}, locale = 'fr') {
  const en = locale === 'en';
  const existingSummary = cleanBlock(ctx.patientSummary || '', 1200);
  const clinicalNote = cleanBlock(ctx.note || ctx.assessment || ctx.origNote || '', 800);
  const title = cleanLine(
    ctx.reason || ctx.origNote || (en ? 'Your pharmacy care plan' : 'Votre plan d’action'),
    120,
  );

  const summary = existingSummary
    || (clinicalNote
      ? clinicalNote.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 4).join('\n')
      : (en
        ? 'Continue your treatment as discussed with your pharmacist.'
        : 'Poursuivez votre traitement selon les consignes discutées avec votre pharmacien.'));

  const howToTake = cleanBlock(
    ctx.howToTake
      || (en
        ? '• Follow the dose and schedule written on your pharmacy label.\n• Do not stop or change your dose without checking with your pharmacist.'
        : '• Suivez la dose et l’horaire inscrits sur l’étiquette de votre médicament.\n• N’arrêtez pas et ne modifiez pas votre dose sans en parler à votre pharmacien.'),
    600,
  );

  const whatToExpect = cleanBlock(
    ctx.whatToExpect
      || (en
        ? 'Contact the pharmacy if your symptoms do not improve as expected or if side effects bother you.'
        : 'Appelez la pharmacie si vos symptômes ne s’améliorent pas comme prévu ou si des effets indésirables vous incommodent.'),
    500,
  );

  const redFlags = cleanBlock(
    ctx.redFlags
      || (en
        ? 'Call 911 or go to the ER immediately for chest pain, trouble breathing, severe swelling, confusion, or fainting. Non-urgent questions: Info-Santé 811.'
        : 'Appelez le 911 ou rendez-vous à l’urgence en cas de douleur thoracique, difficulté à respirer, enflure importante, confusion ou malaise grave. Questions non urgentes : Info-Santé 811.'),
    500,
  );

  const nextFollowUp = cleanLine(
    ctx.nextDueOn
      ? (en
        ? `Next pharmacy follow-up: ${ctx.nextDueOn}${ctx.nextNote ? ` — ${ctx.nextNote}` : ''}`
        : `Prochain suivi avec la pharmacie : ${ctx.nextDueOn}${ctx.nextNote ? ` — ${ctx.nextNote}` : ''}`)
      : (en
        ? 'Call your pharmacy anytime if you have questions.'
        : 'Communiquez avec votre pharmacie en tout temps si vous avez des questions.'),
    240,
  );

  return {
    title,
    summary,
    howToTake,
    whatToExpect,
    redFlags,
    nextFollowUp,
  };
}

/**
 * Format Patient Action Plan as crisp plain text (SMS / email / handout copy).
 */
export function formatPatientActionPlainText(plan = {}, meta = {}, locale = 'fr') {
  const en = locale === 'en';
  const out = [];
  out.push(en ? 'PHARMACY ACTION PLAN' : 'PLAN D’ACTION — PHARMACIE');
  if (meta.pharmacyName) {
    out.push(`${meta.pharmacyName}${meta.pharmacyPhone ? ` · ${meta.pharmacyPhone}` : ''}`);
  }
  if (meta.date) out.push(`${en ? 'Date' : 'Date'} : ${meta.date}`);
  if (plan.title) out.push(`${en ? 'Topic' : 'Sujet'} : ${cleanLine(plan.title, 140)}`);
  out.push('');
  if (plan.summary) {
    out.push(en ? '1. What we decided today' : '1. Votre plan aujourd’hui');
    out.push(cleanBlock(plan.summary));
    out.push('');
  }
  if (plan.howToTake) {
    out.push(en ? '2. How to take your treatment' : '2. Comment suivre votre traitement');
    out.push(cleanBlock(plan.howToTake));
    out.push('');
  }
  if (plan.whatToExpect) {
    out.push(en ? '3. What to expect' : '3. À quoi vous attendre');
    out.push(cleanBlock(plan.whatToExpect));
    out.push('');
  }
  if (plan.redFlags) {
    out.push(en ? '4. When to seek urgent help' : '4. Signaux d’alarme');
    out.push(cleanBlock(plan.redFlags));
    out.push('');
  }
  if (plan.nextFollowUp) {
    out.push(`${en ? 'Next follow-up' : 'Prochain suivi'} : ${cleanLine(plan.nextFollowUp, 240)}`);
  }
  out.push(en ? 'Emergency: 911 · Non-urgent: Info-Santé 811' : 'Urgence : 911 · Situation non urgente : Info-Santé 811');
  return out.join('\n').trim();
}

/**
 * Strict, concise, zero-slop system instructions for optional de-identified AI refinement.
 */
export function buildClinicalDocAiInstruction(tab, locale = 'fr') {
  const en = locale === 'en';
  if (tab === 'lab') {
    const validIds = LAB_TESTS.map((t) => `${t.id} (${en ? t.labelEn : t.labelFr})`).join(', ');
    return en
      ? `You are a Quebec clinical pharmacist assistant. Based ONLY on the de-identified follow-up/consultation context, pick the exact required laboratory tests. Reply with STRICT JSON only: {"testIds":["..."],"fasting":false,"trough":false,"urgent":false,"indication":"max 1 concise sentence","otherTests":""}. Allowed testIds ONLY: ${validIds}. Pick ONLY clinically justified tests (typically 1-5). No extra text, no markdown, no patient identifiers.`
      : `Tu es un assistant documentaire pour pharmacien communautaire au Québec. À partir UNIQUEMENT du contexte dépersonnalisé du suivi/consultation, sélectionne les analyses de laboratoire pertinentes. Réponds STRICTEMENT en JSON valide sans texte autour : {"testIds":["..."],"fasting":false,"trough":false,"urgent":false,"indication":"1 phrase clinique concise max","otherTests":""}. Codes testIds autorisés UNIQUEMENT : ${validIds}. Ne coche que les analyses réellement justifiées (généralement 1 à 5). Zéro remplissage, zéro donnée nominative.`;
  }
  if (tab === 'doctor') {
    return en
      ? 'You are a Quebec clinical pharmacist drafting a concise fax/letter to a physician. Return STRICT JSON only: {"subject":"short subject","body":"max 4-5 crisp clinical bullet points using •","followUp":"1 short sentence"}. Direct, professional, collegial, zero fluff, zero greetings/sign-off, zero patient identifiers.'
      : 'Tu es un pharmacien communautaire au Québec qui rédige un avis concis par télécopieur à un médecin. Réponds STRICTEMENT en JSON valide : {"subject":"objet court","body":"max 4 à 5 puces cliniques directes avec •","followUp":"1 phrase courte"}. Ton professionnel, direct, factuel, zéro formule de politesse, zéro remplissage, zéro donnée nominative.';
  }
  return en
    ? 'You are a Quebec pharmacist writing a plain-language Patient Action Plan (grade 6 reading level). Return STRICT JSON only: {"summary":"2-3 short plain sentences","howToTake":"2-3 short bullets with •","whatToExpect":"1-2 short sentences","redFlags":"specific warning signs + 911 / Info-Santé 811"}. Warm, crystal clear, zero jargon, zero patient identifiers.'
    : 'Tu es un pharmacien communautaire au Québec qui rédige un plan d’action simple pour un patient (langage clair, sans jargon). Réponds STRICTEMENT en JSON valide : {"summary":"2 à 3 phrases simples","howToTake":"2 à 3 puces courtes avec •","whatToExpect":"1 à 2 phrases simples","redFlags":"signaux d’alarme précis + 911 / Info-Santé 811"}. Clair, rassurant, concis, zéro donnée nominative.';
}
