export const consultationStates = {
  received: 'Reçue par la pharmacie',
  callback: 'Rappel planifié',
  done: 'Terminée',
  cancelled: 'Annulée',
  unreachable: 'Pharmacie non joignable',
  refused: 'Refusée par la pharmacie',
};

const TORONTO_ZONE = 'America/Toronto';
const PHOTO_LABELS = {
  fr: 'Photo jointe',
  en: 'Attached photo',
  vi: 'Ảnh đính kèm',
  es: 'Foto adjunta',
  el: 'Συνημμένη φωτογραφία',
  it: 'Foto allegata',
  'zh-Hans': '附图',
  'zh-Hant': '附圖',
};
const SEX_LABELS = {
  fr: { female: 'Féminin', f: 'Féminin', male: 'Masculin', m: 'Masculin', other: 'Autre' },
  en: { female: 'Female', f: 'Female', male: 'Male', m: 'Male', other: 'Other' },
};

const CATEGORY_LABELS = {
  consultation: { fr: 'Consultation', en: 'Consultation' },
  voyage: { fr: 'Santé voyage', en: 'Travel health' },
  vaccination: { fr: 'Vaccination', en: 'Vaccination' },
  cou: { fr: 'Contraception orale d’urgence', en: 'Emergency oral contraception' },
  'nouveau-dossier': { fr: 'Nouveau dossier', en: 'New patient file' },
};
const localeKey = (locale) => (locale === 'en' ? 'en' : 'fr');
const categoryLabel = (value, locale) => CATEGORY_LABELS[value]?.[localeKey(locale)] ?? '';

export function needsIdentityConfirmation(form) {
  return !form?.identity?.address;
}

/**
 * Compact, unambiguous staff timestamp: `YYYY-MM-DD HHhMM` in America/Toronto (24-hour clock, no
 * seconds). Returns an empty string for anything that is not a usable date.
 */
export function formatCompactDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TORONTO_ZONE, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}h${parts.minute}`;
}

export function renderAddenda(host, addenda = [], locale = 'fr', prefix = 'Ajout du') {
  host.replaceChildren();
  for (const item of addenda) {
    const entry = document.createElement('li');
    const when = document.createElement('strong');
    when.textContent = prefix + ' ' + new Intl.DateTimeFormat(locale, {
      day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
    }).format(new Date(item.createdAt));
    const text = document.createElement('p');
    text.textContent = item.text;
    entry.append(when, text);
    host.append(entry);
  }
  return addenda.length;
}

// Patient-side identity masking for the reopenable /remise tracking view. Each digit is replaced by
// one bullet so the original formatting (spaces, dashes, parentheses) stays legible.
function maskPhoneDigits(value) {
  const raw = String(value ?? '');
  const total = (raw.match(/\d/g) ?? []).length;
  if (total <= 2) return raw.replace(/\d/g, '•');
  let seen = 0;
  let out = '';
  for (const char of raw) {
    if (/\d/.test(char)) {
      seen += 1;
      out += seen <= total - 2 ? '•' : char;
    } else {
      out += char;
    }
  }
  return out;
}

// Mask every word to its first character, e.g. "Jean Tremblay" -> "J•••• T••••".
function maskNameWords(value) {
  return String(value ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.slice(0, 1) + '••••')
    .join(' ');
}

const MASKED_NAME_FIELDS = new Set(['firstName', 'lastName', 'fullName']);

export function renderAnswers(host, form, definition, options = {}) {
  host.replaceChildren();
  const maskIdentity = options.maskIdentity === true;
  const show = (label, answer, fieldId) => {
    // Date of birth is never displayed on the patient tracking view.
    if (maskIdentity && fieldId === 'dateOfBirth') return;
    const term = document.createElement('dt');
    const value = document.createElement('dd');
    term.textContent = label;
    let display = answer;
    if (typeof answer === 'string' && /^[A-Z]{4}\d{8}$/.test(answer)) {
      display = options.maskRamq ? `${answer.slice(0, 4)} •••• ${answer.slice(-4)}`
        : `${answer.slice(0, 4)} ${answer.slice(4, 8)} ${answer.slice(8)}`;
    } else if (fieldId === 'dateOfBirth' && typeof answer === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(answer)) {
      const date = new Date(`${answer}T00:00:00Z`);
      display = Number.isFinite(date.getTime())
        ? new Intl.DateTimeFormat(options.locale ?? 'fr-CA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date)
        : answer;
    } else if (maskIdentity && fieldId === 'phone' && typeof answer === 'string') {
      display = maskPhoneDigits(answer);
    } else if (maskIdentity && MASKED_NAME_FIELDS.has(fieldId) && typeof answer === 'string') {
      display = maskNameWords(answer);
    }
    value.textContent = display;
    host.append(term, value);
  };
  // Legacy cases may still carry an internal PL67 intent code, so the wider list stays renderable.
  const category = categoryLabel(form.answers?.category, options.locale);
  if (category) {
    show(options.locale === 'en' ? 'Clinical category' : 'Catégorie clinique', category);
  }
  const intentValues = definition.intent.allValues ?? definition.intent.values;
  const intent = intentValues.find((option) => option.value === form.intent);
  if (intent) show(definition.intent.label, intent.label);
  for (const [fields, answers] of [[definition.identity, form.identity], [definition.questions, form.answers]]) {
    for (const field of fields) {
      const answer = answers[field.id];
      if (answer !== undefined) show(field.label, field.values?.find((option) => option.value === answer)?.label ?? answer, field.id);
    }
  }
  if (Array.isArray(form.answers?.dynamicQa)) {
    for (const qa of form.answers.dynamicQa) {
      if (!qa?.question || !qa?.answer) continue;
      const flag = qa.isRedFlag && /^(oui|yes)\b/i.test(String(qa.answer)) ? (options.locale === 'en' ? ' [Red flag]' : ' [Drapeau rouge]') : '';
      show(qa.question, `${qa.answer}${flag}`);
    }
  }
  const photo = form.answers?.photoAttachment;
  if (options.includePhoto !== false && photo && typeof photo.dataUrl === 'string'
      && /^data:image\/(?:jpeg|png|webp);base64,/i.test(photo.dataUrl)) {
    const photoLabel = PHOTO_LABELS[options.locale] ?? PHOTO_LABELS.fr;
    const term = document.createElement('dt');
    term.textContent = photoLabel;
    const value = document.createElement('dd');
    const img = document.createElement('img');
    img.className = 'answer-photo';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = photoLabel;
    img.src = photo.dataUrl;
    const link = document.createElement('a');
    link.className = 'answer-photo-link';
    link.href = photo.dataUrl;
    link.download = 'photo-jointe.jpg';
    link.textContent = options.locale === 'en' ? 'Download photo' : 'Télécharger la photo';
    value.append(img, link);
    host.append(term, value);
  }
  // Legacy cases stored one name field. Show it once instead of a silent blank when no split name exists.
  const identity = form.identity ?? {};
  if (identity.fullName && !identity.firstName && !identity.lastName) {
    show(definition.fullNameLabel ?? definition.privateLabels?.fullName ?? (options.locale === 'en' ? 'Full name' : 'Nom complet'), identity.fullName, 'fullName');
  }
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined && value !== null && value !== '') element.textContent = String(value);
  return element;
}

const isFilled = (value) => value !== undefined && value !== null && String(value).trim() !== '';
const normalizeDisplayWord = (value) => String(value ?? '')
  .normalize('NFKD')
  .replace(/\p{M}/gu, '')
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .trim();
// Negative answers collected across every patient locale (fr, en, vi, es, el, it, zh-Hans, zh-Hant).
// Keys are normalized below so accented and unaccented spellings both match.
const NONE_EXACT = new Set([
  'aucun', 'aucune', 'aucune connue', 'aucun connu', 'aucune allergie', 'aucune allergie connue',
  'aucune intolerance', 'aucune intolerance connue', 'aucune allergie rapportee', 'aucune intolerance rapportee',
  'none', 'no', 'non', 'no known intolerance', 'no known allergy', 'no known allergies',
  'n/a', 'na', 'ras', 'rien',
  'khong', 'không', 'khong co', 'không có', 'khong biet', 'không biết', 'khong di ung', 'không dị ứng', 'οχι', 'όχι', '无', '無',
  'sin intolerancia conocida', 'ninguna', 'καμια γνωστη δυσανεξια', 'κανενα',
  'nessuna intolleranza nota', 'nessuna', '无已知不耐受', '無已知不耐受',
].map(normalizeDisplayWord));
const hasFinding = (value) => {
  if (!isFilled(value)) return false;
  const norm = normalizeDisplayWord(value);
  if (NONE_EXACT.has(norm)) return false;
  if (/^(?:aucune?|aucun|none|non|no(?: known)?|khong(?:\s+(?:co(?:\s+(?:di\s+ung|khong\s+dung\s+nap|bat\s+dung\s+nap))?|biet|di\s+ung))?|οχι|sin|nessuna|无|無)(?:\s+(?:allergie|allergies|intolerance|intolerances|reaction|allergy|intolleranza|conocida|connue|known|nota|rapportee|declaree))*\s*$/i.test(norm)) {
    return false;
  }
  return true;
};

function groupedRamq(value) {
  const raw = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  if (!raw) return '';
  return raw.length === 12 ? `${raw.slice(0, 4)} ${raw.slice(4, 8)} ${raw.slice(8)}` : raw;
}

function longDate(value, locale = 'fr') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''))) return '';
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : 'fr-CA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}

function ageFromDob(dob) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob ?? ''));
  if (!match) return null;
  const today = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TORONTO_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  let age = Number(today.year) - Number(match[1]);
  if (Number(today.month) < Number(match[2])
    || (Number(today.month) === Number(match[2]) && Number(today.day) < Number(match[3]))) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

const sexLabel = (value, locale = 'fr') => SEX_LABELS[localeKey(locale)][String(value ?? '').toLowerCase()] ?? '';

const SUMMARY_FIELD_LABELS_EN = {
  location: 'Location',
  quality: 'Characteristics',
  onsetCircumstances: 'Onset circumstances',
  aggravating: 'Aggravating factors',
  relieving: 'Relieving factors',
  associated: 'Associated symptoms',
  product: 'Product in question',
  productRecommendedBy: 'Recommended by',
  tried: 'Measures tried',
  labs: 'Tests / lab results',
  other: 'Other information',
  reason: 'Reason',
  onset: 'Onset',
  course: 'Course',
  intensity: 'Intensity',
  alreadyConsulted: 'Already consulted',
  familyDoctorAware: 'Doctor informed',
  smoking: 'Smoking',
  alcohol: 'Alcohol',
  otherPharmacy: 'Other pharmacy',
  medsChanged: 'Stopped/changed Rx',
  otcNatural: 'OTC / natural',
};

const SUMMARY_ENUM_LABELS_EN = {
  yes: 'Yes', no: 'No', unknown: 'Unknown', former: 'Former',
  sudden: 'Sudden', progressive: 'Progressive', self: 'Myself', other: 'Someone else',
};

const TRANSLATED_CLINICAL_KEYS = [
  'allergies', 'intolerances', 'onset', 'location', 'quality', 'associated', 'tried', 'other', 'product',
  'smokingAmount', 'vapingDetails', 'alcoholDetails', 'cannabisDetails', 'otherPharmacyDetails',
];
const SOURCE_LANGUAGE_LABELS = {
  fr: {
    vi: 'Vietnamien', en: 'Anglais', es: 'Espagnol', el: 'Grec',
    it: 'Italien', 'zh-Hans': 'Chinois simplifié', 'zh-Hant': 'Chinois traditionnel', ar: 'Arabe',
  },
  en: {
    vi: 'Vietnamese', en: 'English', fr: 'French', es: 'Spanish', el: 'Greek',
    it: 'Italian', 'zh-Hans': 'Simplified Chinese', 'zh-Hant': 'Traditional Chinese', ar: 'Arabic',
  },
};

const EN_INTENT_LABELS = {
  cou: 'Emergency oral contraception',
  vaccination: 'Vaccination',
  consultation: 'General consultation',
  'chronic-followup': 'Clinical follow-up',
  symptoms: 'Symptoms',
  renewal: 'Prescription renewal',
  prevention: 'Prevention',
  other: 'Other',
};

function summaryCopy(locale) {
  const en = locale === 'en';
  return {
    en,
    readOnly: en ? 'Original form · Read-only' : 'Formulaire original · Lecture seule',
    ageUnit: en ? 'yrs' : 'ans',
    metaRamq: 'RAMQ :',
    metaDob: en ? 'DOB :' : 'DDN :',
    metaPhone: en ? 'Tel :' : 'Tél :',
    metaEmail: en ? 'Email :' : 'Courriel :',
    metaAddress: en ? 'Address :' : 'Adresse :',
    metaBody: en ? 'Height / Weight :' : 'Taille / Poids :',
    metaBmi: en ? 'BMI :' : 'IMC :',
    bmi: {
      underweight: en ? 'underweight' : 'maigreur',
      normal: 'normal',
      overweight: en ? 'overweight' : 'embonpoint',
      obese: en ? 'obesity' : 'obésité',
    },
    allergies: 'Allergies',
    intolerances: en ? 'Intolerances' : 'Intolérances',
    pregnancy: en ? 'Pregnancy' : 'Grossesse',
    breastfeeding: en ? 'Breastfeeding' : 'Allaitement',
    smoking: en ? 'Smoking' : 'Tabac',
    alcohol: en ? 'Alcohol' : 'Alcool',
    otherPharmacy: en ? 'Other pharmacy' : 'Autre pharmacie',
    medsChanged: en ? 'Stopped/changed Rx' : 'Rx cessés/modifiés',
    otcNatural: en ? 'OTC / natural' : 'MVL / naturels',
    notSpecified: en ? 'Not specified' : 'Non précisé',
    yes: en ? 'Yes' : 'Oui',
    edd: en ? 'EDD' : 'DPA',
    mainReason: en ? 'Reason' : 'Motif principal',
    subjectiveHeading: en ? 'Clinical summary (Subjective)' : 'Résumé clinique (Subjectif)',
    questionnaireDetails: (count) => (en
      ? `Questionnaire details (${count} ${count === 1 ? 'answer' : 'answers'})`
      : `Détails du questionnaire (${count} ${count === 1 ? 'réponse' : 'réponses'})`),
    redFlagCountPill: (count) => (en
      ? `${count} red flag${count > 1 ? 's' : ''}`
      : `${count} drapeau${count > 1 ? 's' : ''} rouge${count > 1 ? 's' : ''}`),
    dictation: en ? 'Voice dictation entry' : 'Saisie par dictée vocale',
    forWhom: en ? 'For' : 'Pour',
    forSelf: en ? 'myself' : 'moi',
    forOther: en ? 'someone else' : 'une autre personne',
    onset: en ? 'Onset' : 'Début',
    course: en ? 'Course' : 'Évolution',
    intensity: en ? 'Intensity' : 'Intensité',
    alreadyConsulted: en ? 'Already consulted' : 'Déjà consulté',
    doctorAware: en ? 'Doctor informed' : 'Médecin informé',
    targetedQuestions: en ? 'Targeted questions' : 'Questions ciblées',
    redFlag: en ? 'Red flag' : 'Drapeau rouge',
    photoAttached: en ? 'Photo attached by the patient (never sent to the AI)' : 'Photo jointe par le patient (jamais envoyée à l’IA)',
    photoAlt: en ? 'Clinical photo submitted by the patient' : 'Photo clinique transmise par le patient',
    enlargePhoto: en ? 'Enlarge photo' : 'Agrandir la photo',
    photoTitle: en ? 'Photo attached by the patient' : 'Photo jointe par le patient',
    close: en ? 'Close' : 'Fermer',
    photoFullAlt: en ? 'Full-size clinical photo' : 'Photo clinique en grand format',
    photoNote: en ? 'Image stored locally and encrypted — never sent to an external AI service.' : 'Image stockée localement et chiffrée — jamais transmise à un service d’IA externe.',
    translatedBadge: (source) => {
      const label = source ? ((SOURCE_LANGUAGE_LABELS[en ? 'en' : 'fr'] ?? {})[source] || source) : '';
      return label
        ? (en ? `Translated from: ${label}` : `Traduit du ${label.toLowerCase()}`)
        : (en ? 'Automatic translation' : 'Traduction automatique');
    },
    originalText: en ? 'Original text' : 'Texte original',
    originalReason: en ? 'Original reason' : 'Motif original',
    originalFields: {
      allergies: 'Allergies',
      intolerances: en ? 'Intolerances' : 'Intolérances',
      onset: en ? 'Onset' : 'Début',
      location: en ? 'Location' : 'Localisation',
      quality: en ? 'Characteristics' : 'Caractéristiques',
      associated: en ? 'Associated symptoms' : 'Symptômes associés',
      tried: en ? 'Measures tried' : 'Mesures essayées',
      other: en ? 'Other information' : 'Autres informations',
      product: en ? 'Product in question' : 'Produit concerné',
      smokingAmount: en ? 'Smoking details' : 'Tabac (précision)',
      vapingDetails: en ? 'Vaping details' : 'Vapotage (précision)',
      alcoholDetails: en ? 'Alcohol details' : 'Alcool (précision)',
      cannabisDetails: en ? 'Cannabis details' : 'Cannabis (précision)',
      otherPharmacyDetails: en ? 'Other pharmacy details' : 'Autre pharmacie (précision)',
    },
  };
}

function isInformativeSubjectiveAnswer(value) {
  if (!isFilled(value)) return false;
  const raw = String(value).trim();
  if (raw === '—' || raw === '-') return false;
  const norm = normalizeDisplayWord(raw);
  if (!norm || norm === 'inconnu' || norm === 'inconnue' || norm === 'unknown') return false;
  return hasFinding(raw);
}

export function buildFallbackSubjectiveSummary(answers = {}, copy = summaryCopy('fr'), dynamicQa = [], translatedFor = () => '', locale = 'fr', translatedMotif = '') {
  const en = localeKey(locale) === 'en';
  const trGet = typeof translatedFor === 'function' ? translatedFor : (() => '');
  const endSentence = (text) => {
    const s = String(text ?? '').trim();
    if (!s) return '';
    return /[.!?]$/.test(s) ? s : `${s}.`;
  };
  const reason = String(translatedMotif || trGet('reason') || answers?.reason || '').trim();
  const onset = String(trGet('onset') || answers?.onset || '').trim();
  const courseMap = en
    ? { sudden: 'sudden onset', progressive: 'progressive onset' }
    : { sudden: 'début subit', progressive: 'évolution progressive' };
  const course = courseMap[answers?.course] ?? (isFilled(answers?.course) ? String(answers.course).trim() : '');
  const intensity = isFilled(answers?.intensity) && Number.isFinite(Number(answers.intensity))
    ? (en ? `intensity ${answers.intensity}/10` : `intensité ${answers.intensity}/10`)
    : '';
  const timingParts = [onset, course, intensity].filter(Boolean);
  const forOtherSuffix = answers?.forSelf === 'other'
    ? (en ? ' (for someone else)' : ' (pour une autre personne)')
    : '';

  const sentences = [];
  if (reason) {
    const timingSuffix = timingParts.length ? ` (${timingParts.join(', ')})` : '';
    sentences.push(endSentence(`${en ? 'Reason' : 'Motif'} : ${reason}${forOtherSuffix}${timingSuffix}`));
  } else if (timingParts.length) {
    sentences.push(endSentence(`${en ? 'Presentation' : 'Présentation'} : ${timingParts.join(', ')}${forOtherSuffix}`));
  }

  const featureDefs = en
    ? [
        ['location', 'location'], ['quality', 'characteristics'], ['associated', 'associated symptoms'],
        ['aggravating', 'aggravating factors'], ['relieving', 'relieving factors'],
        ['onsetCircumstances', 'circumstances'], ['product', 'product'],
      ]
    : [
        ['location', 'localisation'], ['quality', 'caractéristiques'], ['associated', 'symptômes associés'],
        ['aggravating', 'facteurs aggravants'], ['relieving', 'facteurs calmants'],
        ['onsetCircumstances', 'circonstances'], ['product', 'produit'],
      ];
  const featureParts = [];
  for (const [id, label] of featureDefs) {
    const rawVal = trGet(id) || answers?.[id];
    const textVal = Array.isArray(rawVal) ? rawVal.filter(Boolean).join(', ') : String(rawVal ?? '').trim();
    if (!isInformativeSubjectiveAnswer(textVal)) continue;
    featureParts.push(`${label} : ${textVal}`);
    if (featureParts.length >= 4) break;
  }
  if (featureParts.length) {
    sentences.push(endSentence(`${en ? 'Reported features' : 'Éléments rapportés'} : ${featureParts.join(' ; ')}`));
  }

  const qaHighlights = [];
  for (const qa of Array.isArray(dynamicQa) ? dynamicQa : []) {
    if (!qa?.question) continue;
    const qText = String(qa.question).replace(/[?\s]+$/g, '').trim();
    const aText = String(qa.answer ?? '').trim();
    if (!qText || !isInformativeSubjectiveAnswer(aText)) continue;
    const isYesOnly = /^(?:oui|yes)$/i.test(aText);
    const formatted = isYesOnly ? `${qText} (${aText})` : `${qText} : ${aText}`;
    qaHighlights.push(qa.isRedFlag && /^(oui|yes)\b/i.test(aText) ? `⚠ ${formatted}` : formatted);
    if (qaHighlights.length >= 3) break;
  }
  if (qaHighlights.length) {
    sentences.push(endSentence(`${en ? 'Key screening findings' : 'Éléments pertinents au questionnaire'} : ${qaHighlights.join(' ; ')}`));
  }

  const extraParts = [];
  const triedVal = String(trGet('tried') || answers?.tried || '').trim();
  if (isInformativeSubjectiveAnswer(triedVal)) {
    extraParts.push(`${en ? 'Measures tried' : 'Mesures essayées'} : ${triedVal}`);
  }
  if (isInformativeSubjectiveAnswer(answers?.labs)) {
    extraParts.push(`${en ? 'Tests' : 'Analyses'} : ${String(answers.labs).trim()}`);
  }
  if (answers?.alreadyConsulted === 'yes') {
    extraParts.push(en ? 'already consulted' : 'déjà consulté');
  }
  if (answers?.familyDoctorAware === 'yes') {
    extraParts.push(en ? 'doctor informed' : 'médecin informé');
  }
  const otherVal = String(trGet('other') || answers?.other || '').trim();
  if (!extraParts.length && isInformativeSubjectiveAnswer(otherVal)) {
    extraParts.push(otherVal);
  }
  if (extraParts.length && sentences.length < 4) {
    sentences.push(endSentence(extraParts.slice(0, 3).join(' · ')));
  }

  return sentences.slice(0, 4).join(' ') || (copy?.notSpecified ?? (en ? 'Not specified' : 'Non précisé'));
}

/**
 * Clinical-grade, scannable summary of the immutable patient form for the pharmacist workspace.
 *
 * Built exclusively with safe DOM APIs (never innerHTML): the patient's free text is displayed as
 * text, so a stored answer can never inject markup into the staff page. Returns the identity facts it
 * resolved so the caller can reuse them.
 */
export function renderPharmacistSummary(host, form = {}, definition = {}, extra = {}) {
  host.replaceChildren();
  const identity = form?.identity ?? {};
  const answers = form?.answers ?? {};
  const translation = extra?.translated && typeof extra.translated === 'object' && !Array.isArray(extra.translated)
    ? extra.translated : null;
  const locale = localeKey(extra?.locale ?? translation?.targetLocale);
  const copy = summaryCopy(locale);
  const questions = Array.isArray(definition?.questions) ? definition.questions : [];
  const questionFor = (id) => questions.find((field) => field.id === id) ?? null;
  const labelFor = (id, fallback) => {
    if (copy.en && SUMMARY_FIELD_LABELS_EN[id]) return SUMMARY_FIELD_LABELS_EN[id];
    return questionFor(id)?.label ?? fallback ?? id;
  };
  const answerLabel = (id, value) => {
    if (copy.en && Object.prototype.hasOwnProperty.call(SUMMARY_ENUM_LABELS_EN, String(value ?? ''))) {
      return SUMMARY_ENUM_LABELS_EN[String(value ?? '')];
    }
    return questionFor(id)?.values?.find((option) => option.value === value)?.label ?? String(value ?? '');
  };

  // Translation layer: translated text becomes the primary reading when it adds information,
  // while the patient's verbatim wording stays one click away in `details.translation-original`.
  const translatedClinical = translation?.clinicalTexts && typeof translation.clinicalTexts === 'object'
    && !Array.isArray(translation.clinicalTexts) ? translation.clinicalTexts : {};
  const translatedDynamic = new Map();
  if (Array.isArray(translation?.dynamicQa)) {
    for (const qa of translation.dynamicQa) {
      if (!qa || typeof qa !== 'object') continue;
      const id = qa.id ?? qa.question;
      if (id !== undefined && id !== null) translatedDynamic.set(String(id), qa);
    }
  }
  const pickTranslated = (value, original) => {
    if (!isFilled(value)) return '';
    const text = String(value);
    return text.trim() === String(original ?? '').trim() ? '' : text;
  };
  const translatedFor = (key) => pickTranslated(translatedClinical[key], answers[key]);
  const translatedMotif = pickTranslated(translation?.motif, answers.reason);
  const translatedAllergies = pickTranslated(translatedClinical.allergies, identity.allergies);
  const translatedIntolerances = pickTranslated(translatedClinical.intolerances, identity.intolerances);
  const displayedAllergies = translatedAllergies || identity.allergies;
  const displayedIntolerances = translatedIntolerances || identity.intolerances;
  const dynamicQa = Array.isArray(answers.dynamicQa) ? answers.dynamicQa : [];
  const sourceBaseLocale = String(translation?.sourceLocale ?? '').trim().toLowerCase().split('-')[0];
  const isSameLanguage = Boolean(sourceBaseLocale && sourceBaseLocale === locale);
  const translationInUse = !isSameLanguage && Boolean(translatedMotif || translatedAllergies || translatedIntolerances
    || TRANSLATED_CLINICAL_KEYS
      .filter((key) => key !== 'allergies' && key !== 'intolerances')
      .some((key) => translatedFor(key))
    || dynamicQa.some((qa) => {
      const item = qa?.id !== undefined && qa?.id !== null ? translatedDynamic.get(String(qa.id)) : null;
      return Boolean(item && (pickTranslated(item.question, qa.question) || pickTranslated(item.answer, qa.answer)));
    }));

  const intentValues = definition?.intent?.allValues ?? definition?.intent?.values ?? [];
  const intentRaw = form?.intent ?? form?.reportedIntent ?? null;
  const extraIntents = {
    cou: categoryLabel('cou', locale),
    vaccination: 'Vaccination',
    consultation: locale === 'en' ? 'General consultation' : 'Consultation générale',
    'chronic-followup': locale === 'en' ? 'Clinical follow-up' : 'Suivi clinique',
  };
  const intent = Array.isArray(intentValues) ? intentValues.find((option) => option.value === intentRaw) : null;
  const intentLabelText = locale === 'en'
    ? (EN_INTENT_LABELS[intentRaw] ?? extraIntents[intentRaw] ?? String(intentRaw ?? ''))
    : (intent?.label || extraIntents[intentRaw] || '');
  const name = [identity.firstName, identity.lastName].filter(Boolean).join(' ').trim()
    || String(identity.fullName ?? '').trim() || groupedRamq(identity.ramq) || 'Patient';
  const dob = identity.dateOfBirth ?? '';
  const age = Number.isFinite(extra?.age) ? extra.age
    : typeof extra?.calculateAge === 'function' ? extra.calculateAge(dob) : ageFromDob(dob);
  const weight = Number(identity.weightKg);
  const height = Number(identity.heightCm);
  const hasWeight = Number.isFinite(weight) && weight > 0;
  const hasHeight = Number.isFinite(height) && height > 0;
  const bmi = hasWeight && hasHeight ? Math.round((weight / ((height / 100) ** 2)) * 10) / 10 : null;
  const bmiCategory = bmi === null ? ''
    : bmi < 18.5 ? copy.bmi.underweight : bmi < 25 ? copy.bmi.normal : bmi < 30 ? copy.bmi.overweight : copy.bmi.obese;

  // ---- 1. Header strip -------------------------------------------------------------------------
  const card = node('section', 'summary-patient-card');
  const head = node('div', 'summary-patient-head');
  head.append(node('h3', 'summary-patient-name', name));
  if (Number.isFinite(age)) head.append(node('span', 'summary-badge summary-badge-age', `${age} ${copy.ageUnit}`));
  const sex = sexLabel(identity.sex, locale);
  if (sex) head.append(node('span', 'summary-badge summary-badge-sex', sex));
  const categoryText = categoryLabel(answers.category, locale);
  if (categoryText) head.append(node('span', 'summary-type-pill', categoryText));
  if (intentLabelText && intentLabelText !== categoryText) head.append(node('span', 'summary-type-pill', intentLabelText));
  if (isFilled(extra?.caseCode)) head.append(node('span', 'summary-case-code', extra.caseCode));
  head.append(node('span', 'summary-readonly', copy.readOnly));
  if (translationInUse) {
    const source = isFilled(translation?.sourceLocale) ? String(translation.sourceLocale).slice(0, 24) : '';
    head.append(node('span', 'summary-translation-badge', copy.translatedBadge(source)));
  }
  card.append(head);

  const meta = node('div', 'summary-meta');
  const addMeta = (label, value) => {
    if (!isFilled(value)) return;
    const item = node('span', 'summary-meta-item');
    item.append(node('b', 'summary-meta-label', label), node('span', 'summary-meta-value', value));
    meta.append(item);
  };
  addMeta(copy.metaRamq, groupedRamq(identity.ramq));
  addMeta(copy.metaDob, longDate(dob, locale));
  addMeta(copy.metaPhone, identity.phone);
  addMeta(copy.metaEmail, identity.email);
  addMeta(copy.metaAddress, [identity.address, identity.postalCode].filter(Boolean).join(', '));
  addMeta(copy.metaBody, [hasHeight ? `${height} cm` : null, hasWeight ? `${weight} kg` : null].filter(Boolean).join(' / '));
  if (bmi !== null) addMeta(copy.metaBmi, `${bmi} kg/m² (${bmiCategory})`);
  if (meta.children.length) card.append(meta);
  host.append(card);

  // ---- 2. Safety & habits strip ---------------------------------------------------------------
  const strip = node('div', 'summary-alerts-strip');
  const addChip = (alert, label, value) => {
    const chip = node('span', 'safety-chip');
    chip.dataset.alert = alert;
    chip.append(node('b', 'safety-chip-label', label), node('span', 'safety-chip-value', value));
    strip.append(chip);
  };
  addChip(
    hasFinding(displayedAllergies) ? 'high' : (isFilled(displayedAllergies) ? 'ok' : 'missing'),
    copy.allergies,
    isFilled(displayedAllergies) ? String(displayedAllergies) : copy.notSpecified,
  );
  addChip(
    hasFinding(displayedIntolerances) ? 'warn' : (isFilled(displayedIntolerances) ? 'ok' : 'missing'),
    copy.intolerances,
    isFilled(displayedIntolerances) ? String(displayedIntolerances) : copy.notSpecified,
  );
  if (identity.pregnant === 'yes') {
    addChip('high', copy.pregnancy, `${copy.yes}${isFilled(identity.dueDate) ? ` · ${copy.edd} ${longDate(identity.dueDate, locale) || identity.dueDate}` : ''}`);
  }
  if (identity.breastfeeding === 'yes') addChip('warn', copy.breastfeeding, copy.yes);
  const withDetail = (id, detailId, base) => {
    const value = isFilled(base) ? answerLabel(id, base) : copy.notSpecified;
    const translatedDetail = translatedFor(detailId);
    const detailValue = translatedDetail || answers[detailId];
    return isFilled(detailValue) ? `${value} · ${detailValue}` : value;
  };
  const habitAlert = (val) => (!isFilled(val) ? 'missing' : (val === 'yes' ? 'warn' : 'ok'));
  addChip(habitAlert(answers.smoking), copy.smoking, withDetail('smoking', 'smokingAmount', answers.smoking));
  addChip(habitAlert(answers.alcohol), copy.alcohol, withDetail('alcohol', 'alcoholPerWeek', answers.alcohol));
  addChip(habitAlert(answers.otherPharmacy), copy.otherPharmacy, withDetail('otherPharmacy', 'otherPharmacyDetails', answers.otherPharmacy));
  addChip(habitAlert(answers.medsChanged), copy.medsChanged, withDetail('medsChanged', 'medsChangedDetails', answers.medsChanged));
  addChip(habitAlert(answers.otcNatural), copy.otcNatural, withDetail('otcNatural', 'otcNaturalDetails', answers.otcNatural));
  host.append(strip);

  // ---- 3. Reason & clinical history ------------------------------------------------------------
  const hma = node('section', 'summary-hma-card');
  const reasonBox = node('div', 'summary-hma-reason');
  const reasonText = translatedMotif || (isFilled(answers.reason) ? String(answers.reason) : copy.notSpecified);
  reasonBox.append(node('span', 'summary-hma-label', copy.mainReason), node('p', 'summary-hma-text', reasonText));
  if (answers.dictationUsed) {
    reasonBox.append(node('span', 'summary-readonly', copy.dictation));
  }
  hma.append(reasonBox);

  const metaChips = node('div', 'summary-hma-meta');
  const addMetaChip = (label, value) => {
    if (!isFilled(value)) return;
    const chip = node('span', 'summary-meta-chip');
    chip.append(node('b', 'summary-meta-label', `${label} :`), node('span', 'summary-meta-value', value));
    metaChips.append(chip);
  };
  if (answers.forSelf === 'self') addMetaChip(copy.forWhom, copy.forSelf);
  else if (answers.forSelf === 'other') addMetaChip(copy.forWhom, copy.forOther);
  addMetaChip(copy.onset, translatedFor('onset') || answers.onset);
  if (isFilled(answers.course)) addMetaChip(copy.course, answerLabel('course', answers.course));
  if (isFilled(answers.intensity) && Number.isFinite(Number(answers.intensity))) addMetaChip(copy.intensity, `${answers.intensity}/10`);
  if (isFilled(answers.alreadyConsulted)) addMetaChip(copy.alreadyConsulted, answerLabel('alreadyConsulted', answers.alreadyConsulted));
  if (isFilled(answers.familyDoctorAware)) addMetaChip(copy.doctorAware, answerLabel('familyDoctorAware', answers.familyDoctorAware));
  if (metaChips.children.length) hma.append(metaChips);

  const grid = node('div', 'summary-qa-grid');
  for (const id of ['location', 'quality', 'onsetCircumstances', 'aggravating', 'relieving', 'associated',
    'product', 'productRecommendedBy', 'tried', 'labs', 'other']) {
    const value = translatedFor(id) || answers[id];
    if (!isFilled(value)) continue;
    const item = node('div', 'summary-qa-item');
    item.append(node('span', 'summary-qa-key', labelFor(id)), node('span', 'summary-qa-value', Array.isArray(value) ? value.join(', ') : String(value)));
    grid.append(item);
  }

  const resolvedDynamicQa = [];
  const positiveRedFlags = [];
  let dynWrap = null;
  let dynCount = 0;
  if (dynamicQa.length) {
    dynWrap = node('div', 'summary-dynamic-qa');
    dynWrap.append(node('p', 'summary-hma-label', copy.targetedQuestions));
    const dynGrid = node('div', 'summary-qa-grid');
    for (const qa of dynamicQa) {
      if (!qa?.question) continue;
      const translatedQa = qa?.id !== undefined && qa?.id !== null ? translatedDynamic.get(String(qa.id)) : null;
      const questionText = pickTranslated(translatedQa?.question, qa.question) || qa.question;
      const answerStr = pickTranslated(translatedQa?.answer, qa.answer) || String(qa.answer ?? '—');
      const flagged = Boolean(qa.isRedFlag) && /^(oui|yes)\b/i.test(answerStr);
      resolvedDynamicQa.push({ ...qa, question: questionText, answer: answerStr });
      if (flagged) positiveRedFlags.push({ question: questionText, answer: answerStr });
      const item = node('div', flagged ? 'summary-qa-item is-redflag' : 'summary-qa-item');
      item.append(node('span', 'summary-qa-key', questionText));
      const valNode = node('span', 'summary-qa-value', answerStr);
      if (flagged) {
        valNode.append(' ', node('span', 'summary-redflag-badge', copy.redFlag));
      }
      item.append(valNode);
      dynGrid.append(item);
    }
    dynCount = dynGrid.children.length;
    if (dynCount) dynWrap.append(dynGrid);
    else dynWrap = null;
  }

  const aiSubjectiveSummary = typeof translation?.subjectiveSummary === 'string' ? translation.subjectiveSummary.trim() : '';
  const subjectiveText = aiSubjectiveSummary
    || buildFallbackSubjectiveSummary(answers, copy, resolvedDynamicQa, translatedFor, locale, translatedMotif);
  const subjectiveCard = node('section', 'summary-subjective-card');
  subjectiveCard.append(
    node('h5', 'summary-subjective-heading', copy.subjectiveHeading),
    node('p', 'summary-subjective-text', subjectiveText),
  );
  if (positiveRedFlags.length) {
    const flagStrip = node('div', 'summary-subjective-redflags');
    for (const flag of positiveRedFlags) {
      flagStrip.append(node('span', 'summary-redflag-pill', `⚠ ${flag.question} : ${flag.answer}`));
    }
    subjectiveCard.append(flagStrip);
  }
  hma.append(subjectiveCard);

  const totalQaAnswers = grid.children.length + dynCount;
  if (totalQaAnswers > 0) {
    const qaDetails = document.createElement('details');
    qaDetails.className = 'summary-qa-details';
    qaDetails.open = false;
    const qaSummary = document.createElement('summary');
    qaSummary.append(node('span', 'summary-qa-details-title', copy.questionnaireDetails(totalQaAnswers)));
    if (positiveRedFlags.length) {
      qaSummary.append(' ', node('span', 'summary-redflag-badge', copy.redFlagCountPill(positiveRedFlags.length)));
    }
    qaDetails.append(qaSummary);
    if (grid.children.length) qaDetails.append(grid);
    if (dynWrap) qaDetails.append(dynWrap);
    hma.append(qaDetails);
  }

  const photoUrl = answers.photoAttachment?.dataUrl;
  if (typeof photoUrl === 'string' && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]{16,220000}$/.test(photoUrl)) {
    const photoCard = node('div', 'summary-photo-card');
    photoCard.append(node('p', 'summary-hma-label', copy.photoAttached));
    const row = node('div', 'summary-photo-row');
    const thumb = document.createElement('img');
    thumb.className = 'summary-photo-thumb';
    thumb.src = photoUrl;
    thumb.alt = copy.photoAlt;
    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'secondary';
    zoomBtn.textContent = copy.enlargePhoto;
    zoomBtn.addEventListener('click', () => {
      if (typeof document?.createElement !== 'function' || !document.body) return;
      let dlg = document.getElementById('summary-photo-modal');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'summary-photo-modal';
        dlg.className = 'qr-modal summary-photo-modal';
        const head = node('div', 'qr-modal-head');
        head.append(node('h3', '', copy.photoTitle));
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'secondary';
        closeBtn.textContent = copy.close;
        closeBtn.addEventListener('click', () => {
          if (typeof dlg.close === 'function') dlg.close();
          else dlg.removeAttribute('open');
        });
        head.append(closeBtn);
        const fullImg = document.createElement('img');
        fullImg.id = 'summary-photo-full';
        fullImg.className = 'summary-photo-full';
        fullImg.alt = copy.photoFullAlt;
        const note = node('p', 'small muted', copy.photoNote);
        dlg.append(head, fullImg, note);
        document.body.append(dlg);
      }
      const fullImg = document.getElementById('summary-photo-full');
      if (fullImg) fullImg.src = photoUrl;
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
    row.append(thumb, zoomBtn);
    photoCard.append(row);
    hma.append(photoCard);
  }

  // Verbatim patient wording stays available to the clinician, escaped through textContent only.
  if (translationInUse) {
    const details = document.createElement('details');
    details.className = 'translation-original';
    const detailsSummary = document.createElement('summary');
    detailsSummary.textContent = copy.originalText;
    details.append(detailsSummary);
    const body = node('div', 'translation-original-body');
    const addOriginal = (label, value) => {
      if (!isFilled(value)) return;
      const item = node('div', 'translation-original-row');
      item.append(node('span', 'translation-original-label', label), node('span', 'translation-original-value', String(value)));
      body.append(item);
    };
    addOriginal(copy.originalReason, answers.reason);
    for (const qa of dynamicQa) {
      if (!qa?.question) continue;
      addOriginal(qa.question, qa.answer ?? '');
    }
    for (const key of TRANSLATED_CLINICAL_KEYS) addOriginal(copy.originalFields[key] ?? key, answers[key]);
    addOriginal(copy.originalFields.allergies, identity.allergies);
    addOriginal(copy.originalFields.intolerances, identity.intolerances);
    if (body.children.length) {
      details.append(body);
      hma.append(details);
    }
  }

  host.append(hma);

  return { name, age, bmi, intent: intentLabelText || intent?.label || null };
}
