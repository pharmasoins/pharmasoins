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

export function inferDoctorNoticeType(ctx = {}) {
  const txt = fold([ctx.act, ctx.outcome, ctx.category, ctx.assessment, ctx.note, ctx.origNote, ctx.reason, ctx.medications].filter(Boolean).join(' '));
  if (ctx.outcome === 'referred' || /\b(reference|referer|orienter|consultation medicale|evaluer par le medecin|avis medical|drapeau rouge|signal d'alarme|echec therapeutique|examen physique|refer to physician|medical evaluation)\b/.test(txt)) {
    return 'reference';
  }
  if (/\b(prolongation|prolonger|depannage|renouvellement temporaire|ordonnance echue|en attente de rendez-vous|prescription extension|extend prescription)\b/.test(txt)) {
    return 'prolongation';
  }
  if (/\b(substitution|substituer|rupture|penurie|backorder|non disponible|remplacer par|remplace par|equivalent therapeutique|shortage)\b/.test(txt)) {
    return 'substitution';
  }
  if (
    ctx.act === 'ajustement'
    || ctx.outcome === 'adjusted'
    || /\b(ajustement|ajuster|titration|titrer|hausse|baisse|augmenter|diminuer|modifier la dose|modifier la posologie|cible non atteinte|therapy adjustment|dose adjustment)\b/.test(txt)
    || /\d+\s*(mg|mcg|ug|ml|ui)\s*(?:->|→|a|vers)\s*\d+\s*(mg|mcg|ug|ml|ui)/i.test(txt)
  ) {
    return 'ajustement';
  }
  if (/\b(initiation|initier|amorcer|prescrit|prescription|condition mineure|cystite|infection urinaire|zona|conjonctivite|rhinite allergique|acne|dermatite|candidose|vaginite|contraception|prophylaxie|lyme|voyageur|cessation tabagique|initiated|prescribed)\b/.test(txt)) {
    return 'initiation';
  }
  return 'opinion';
}

const NON_PHARMACO_OR_PATIENT_FLUFF_RE = /\b(mesures?\s+non\s+pharmacologiques?|mesures?\s+de\s+confort|conseils?\s+au\s+patient|explique\s+au\s+patient|informe\s+le\s+patient|remis\s+au\s+patient|hydratation|boire\s+beaucoup|boire\s+suffisamment|compresse|gargarisme|bain\s+de\s+siege|vetements?\s+amples?|hygiene\s+de\s+vie|bonnes?\s+habitudes|repos\s+recommande|info-?sante|composez?\s+le\s+911|appeler?\s+le\s+911|\b811\b|\b911\b|si\s+les\s+symptomes?\s+s'aggravent|consulter\s+a\s+l'urgence|comfort\s+measures?|non-?pharmacolog|stay\s+hydrated|warm\s+compress|patient\s+counseling|call\s+911)\b/i;

const SOAP_HEADER_LINE_RE = /^\s*(?:#+\s*)?(?:\*\*)?(?:(?:[SOAPIERD]\s*[:\-–—]\s*)+(?:(?:subjectif|objectif|analyse|[eé]valuation|plan(?:\s+d['’]intervention|\s+de\s+soins)?|intervention|donn[eé]es?|suivi|r[eé]sultat|subjective|objective|assessment|recommendations?|follow-?up)\s*[:\-–—]?\s*)?|(?:subjectif|objectif|analyse|[eé]valuation|plan(?:\s+d['’]intervention|\s+de\s+soins)?|intervention|donn[eé]es?|suivi|raison|motif|conseils?\s+au\s+patient|mesures?\s+non\s+pharmacologiques?|mesures?\s+de\s+confort|drapeaux?\s+rouges?|signaux?\s+d['’]alarme|subjective|objective|assessment|recommendations?|follow-?up)\s*[:\-–—]\s*)(?:\*\*)?\s*/i;

const DROP_WHOLE_SECTION_RE = /^\s*(?:#+\s*)?(?:\*\*)?(?:conseils?\s+au\s+patient|mesures?\s+non\s+pharmacologiques?|mesures?\s+de\s+confort|drapeaux?\s+rouges?|signaux?\s+d['’]alarme|education\s+du\s+patient|patient\s+counseling|non-?pharmacolog|comfort\s+measures?)\s*[:\-–—]?/i;

/**
 * Extract strictly peer-to-peer clinical facts from raw notes (strips SOAP tags & comfort/non-pharmaco fluff).
 */
export function extractDoctorClinicalFacts(rawText = '') {
  const cleaned = cleanBlock(rawText, 2400);
  if (!cleaned) return '';
  const kept = [];
  let skippingSection = false;
  for (const rawLine of cleaned.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^[-=_*]{3,}$/.test(trimmed)) continue;
    if (DROP_WHOLE_SECTION_RE.test(fold(trimmed))) {
      skippingSection = true;
      continue;
    }
    if (SOAP_HEADER_LINE_RE.test(fold(trimmed))) {
      skippingSection = false;
    }
    if (skippingSection) continue;

    // Strip leading SOAP prefix & bullet symbols
    let line = trimmed
      .replace(/^[\s•▪▸◦\-*]+\s*/, '')
      .replace(SOAP_HEADER_LINE_RE, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .trim();
    if (!line) continue;

    // Split into sentences and drop any comfort / non-pharmacological / patient-coaching sentences
    const sentences = line.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    const clinicalSentences = sentences.filter((s) => !NON_PHARMACO_OR_PATIENT_FLUFF_RE.test(fold(s)));
    if (!clinicalSentences.length) continue;
    let joined = clinicalSentences.join(' ');
    if (!/[.!?]$/.test(joined)) joined += '.';
    kept.push(joined);
  }
  // Deduplicate identical sentences and keep concise (max ~700 chars)
  const uniq = [];
  const seen = new Set();
  for (const s of kept) {
    const key = fold(s);
    if (!seen.has(key)) {
      seen.add(key);
      uniq.push(s);
    }
  }
  return cleanLine(uniq.join(' '), 720);
}

/**
 * Build a concise, peer-to-peer, notice-type-specific physician paragraph (NEVER SOAP, NEVER comfort measures).
 */
export function buildDoctorCommunicationDraft(ctx = {}, locale = 'fr', { overrideNoticeType = '' } = {}) {
  const en = locale === 'en';
  const validTypes = new Set(DOCTOR_NOTICE_TYPES.map((t) => t.id));
  const noticeType = validTypes.has(overrideNoticeType) ? overrideNoticeType : inferDoctorNoticeType(ctx);

  const rawFacts = extractDoctorClinicalFacts(ctx.assessment || ctx.note || ctx.origNote || '');
  const medsClean = cleanLine(ctx.medications || '', 160);
  const reasonClean = cleanLine(ctx.reason || ctx.origNote || '', 140);
  const factBlock = rawFacts || [reasonClean, medsClean ? (en ? `Medication(s): ${medsClean}` : `Médication concernée : ${medsClean}`) : ''].filter(Boolean).join('. ');

  const defaultSubjectByType = en
    ? {
        prolongation: 'Prescription extension notice',
        ajustement: 'Therapy adjustment notice',
        initiation: 'Treatment initiation notice',
        substitution: 'Therapeutic substitution notice',
        opinion: 'Pharmaceutical opinion',
        reference: 'Medical referral',
      }
    : {
        prolongation: 'Avis de prolongation d’ordonnance',
        ajustement: 'Avis d’ajustement thérapeutique',
        initiation: 'Avis d’initiation de traitement',
        substitution: 'Avis de substitution médicamenteuse',
        opinion: 'Opinion pharmaceutique',
        reference: 'Référence pour évaluation médicale',
      };

  const subject = cleanLine(
    ctx.subject
      || (reasonClean ? `${defaultSubjectByType[noticeType]} — ${reasonClean}` : defaultSubjectByType[noticeType]),
    160,
  );

  const buildParagraph = () => {
    const core = factBlock ? (/[.!?]$/.test(factBlock) ? factBlock : `${factBlock}.`) : '';
    if (en) {
      switch (noticeType) {
        case 'prolongation':
          return core
            ? `For your records, I have extended the patient’s prescription to prevent therapy interruption pending medical reassessment. ${core} The patient has been advised to arrange a medical follow-up.`
            : 'For your records, I have extended the patient’s current prescription [medication, dose, duration] to prevent therapy interruption pending your medical reassessment.';
        case 'ajustement':
          return core
            ? `For your records, I have adjusted the patient’s pharmacotherapy toward the established clinical target. ${core} Clinical efficacy and tolerability will be reassessed at follow-up.`
            : 'For your records, I have adjusted [medication] from [previous dose] to [new dose] based on [clinical/lab parameter]. Efficacy and tolerability will be monitored.';
        case 'initiation':
          return core
            ? `Following clinical evaluation at the pharmacy, I initiated targeted pharmacotherapy for this patient. ${core} No major drug interaction or contraindication was identified on the medication profile.`
            : 'Following clinical evaluation at the pharmacy, I initiated [medication, dose, duration] for [indication]. No contraindication or major interaction was identified.';
        case 'substitution':
          return core
            ? `Due to a supply shortage / product unavailability, I substituted the prescribed medication with a therapeutically equivalent option. ${core}`
            : 'Due to a supply shortage, I substituted [prescribed medication] with [equivalent medication, dose]. Please let us know if you prefer an alternative.';
        case 'reference':
          return core
            ? `I am referring this patient for medical evaluation following assessment at the pharmacy. ${core} Thank you for assessing and determining the appropriate medical management.`
            : 'I am referring this patient for medical evaluation due to [relevant findings / red flags]. Thank you for assessing and guiding next steps.';
        default:
          return core
            ? `I would like to bring a clinical observation regarding this patient’s current therapy to your attention. ${core} I submit this pharmaceutical opinion for your consideration and would appreciate your decision below.`
            : 'I would like to bring [clinical issue / interaction / intolerance] regarding [medication] to your attention, and suggest [proposed option]. Please indicate your decision below.';
      }
    }
    switch (noticeType) {
      case 'prolongation':
        return core
          ? `Pour votre information, j’ai prolongé l’ordonnance afin d’éviter toute interruption de traitement en attente de la réévaluation médicale. ${core} Le patient a été avisé de planifier son suivi médical.`
          : 'Pour votre information, j’ai prolongé [médicament, posologie, durée] afin d’éviter une interruption de traitement en attente de votre réévaluation médicale.';
      case 'ajustement':
        return core
          ? `Pour votre information, j’ai procédé à un ajustement thérapeutique selon la cible clinique établie. ${core} L’efficacité et la tolérance seront réévaluées au suivi.`
          : 'Pour votre information, j’ai ajusté [médicament] de [ancienne dose] à [nouvelle dose] selon [paramètre clinique ou labo]. L’efficacité et la tolérance seront réévaluées au suivi.';
      case 'initiation':
        return core
          ? `Pour votre information, à la suite d’une évaluation clinique en pharmacie, j’ai initié le traitement suivant : ${core} Aucune contre-indication ni interaction majeure n’a été relevée au profil pharmacologique.`
          : 'Pour votre information, à la suite d’une évaluation clinique en pharmacie, j’ai initié [médicament, posologie, durée] pour [indication]. Aucune contre-indication ni interaction majeure relevée au profil.';
      case 'substitution':
        return core
          ? `Pour votre information, en raison d’une rupture d’approvisionnement ou d’une indisponibilité, j’ai substitué le médicament prescrit par une alternative thérapeutique équivalente. ${core}`
          : 'Pour votre information, en raison d’une rupture d’approvisionnement, j’ai substitué [médicament prescrit] par [alternative équivalente, posologie]. Merci de nous aviser si vous souhaitez une autre conduite.';
      case 'reference':
        return core
          ? `Je vous réfère ce patient pour évaluation médicale à la suite d’une consultation en pharmacie. ${core} Merci d’assurer l’évaluation clinique et la conduite appropriée.`
          : 'Je vous réfère ce patient pour évaluation médicale en raison de [constats cliniques / drapeaux rouges]. Merci d’assurer l’investigation et la conduite appropriée.';
      default:
        return core
          ? `J’aimerais porter à votre attention une observation clinique concernant la thérapie actuelle. ${core} Je vous soumets cette opinion pharmaceutique pour évaluation; merci de nous indiquer votre conduite ci-dessous.`
          : 'J’aimerais porter à votre attention [problème pharmacothérapeutique / interaction / intolérance] concernant [médicament] et vous soumettre la recommandation suivante : [option proposée]. Merci de nous transmettre votre conduite ci-dessous.';
    }
  };

  const defaultFollowUp = noticeType === 'reference'
    ? (en ? 'Awaiting medical assessment; pharmacy available for any prescription update.' : 'En attente de votre évaluation médicale; pharmacie disponible pour toute modification.')
    : noticeType === 'opinion'
      ? (en ? 'Awaiting your reply to proceed with the proposed change.' : 'En attente de votre réponse afin d’appliquer la conduite retenue.')
      : (en ? 'Follow-up scheduled at the pharmacy; please notify us of any change.' : 'Suivi assuré en pharmacie; merci de nous aviser de toute modification.');

  const followUp = cleanLine(
    ctx.nextDueOn
      ? (en
        ? `Planned pharmacy follow-up on ${ctx.nextDueOn}${ctx.nextNote ? ` (${ctx.nextNote})` : ''}.`
        : `Suivi prévu en pharmacie le ${ctx.nextDueOn}${ctx.nextNote ? ` (${ctx.nextNote})` : ''}.`)
      : defaultFollowUp,
    240,
  );

  return {
    noticeType,
    prescriberName: cleanLine(ctx.prescriberName || '', 120),
    prescriberFax: cleanLine(ctx.prescriberFax || '', 40),
    prescriberClinic: cleanLine(ctx.prescriberClinic || '', 140),
    subject,
    body: buildParagraph(),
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
      ? 'You are a Quebec clinical pharmacist writing a brief peer-to-peer physician fax/letter matching the given noticeType (prolongation, ajustement, initiation, substitution, opinion, reference). Return STRICT JSON only: {"subject":"short subject","body":"ONE concise prose paragraph (3-5 sentences max)","followUp":"1 short sentence"}. NEVER use SOAP headers (S/O/A/P), bullet points, greetings, sign-offs, or patient comfort / non-pharmacological advice. Direct medical facts and pharmacotherapy action only, zero patient identifiers.'
      : 'Tu es un pharmacien communautaire au Québec qui rédige un bref avis par télécopieur à un médecin adapté au champ noticeType (prolongation, ajustement, initiation, substitution, opinion, reference). Réponds STRICTEMENT en JSON valide : {"subject":"objet court","body":"UN SEUL paragraphe de prose directe (3 à 5 phrases max)","followUp":"1 phrase courte"}. JAMAIS de format SOAP (S/O/A/P), JAMAIS de puces, JAMAIS de mesures de confort ou non pharmacologiques, JAMAIS de formules de politesse ni de données nominatives. Uniquement les faits cliniques pertinents et la conduite pharmacothérapeutique.';
  }
  return en
    ? 'You are a Quebec pharmacist writing a plain-language Patient Action Plan (grade 6 reading level). Return STRICT JSON only: {"summary":"2-3 short plain sentences","howToTake":"2-3 short bullets with •","whatToExpect":"1-2 short sentences","redFlags":"specific warning signs + 911 / Info-Santé 811"}. Warm, crystal clear, zero jargon, zero patient identifiers.'
    : 'Tu es un pharmacien communautaire au Québec qui rédige un plan d’action simple pour un patient (langage clair, sans jargon). Réponds STRICTEMENT en JSON valide : {"summary":"2 à 3 phrases simples","howToTake":"2 à 3 puces courtes avec •","whatToExpect":"1 à 2 phrases simples","redFlags":"signaux d’alarme précis + 911 / Info-Santé 811"}. Clair, rassurant, concis, zéro donnée nominative.';
}
