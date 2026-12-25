// Local-first privacy pipeline shared by the consultation UI, the relay browser client and the
// static /relay/v1/*.js copies. It is pure ESM with no Node built-ins and no relative imports so the
// exact same file can run in Cloudflare Workers, Node.js and browsers.
//
// The pipeline has two halves:
//   1. Outbound scrubbing — remove direct identifiers from any text sent to an inference provider.
//   2. Local rehydration — keep the identifiers client-side and optionally rebuild a local note header.

export const LOCAL_IDENTIFIER_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'fullName',
  'nam',
  'ramq',
  'dob',
  'dateOfBirth',
  'birthdate',
  'phone',
  'email',
  'address',
  'street',
  'postalCode',
  'prescriberName',
  'clinicName',
]);

const LOCAL_IDENTIFIER_FIELD_SET = new Set(LOCAL_IDENTIFIER_FIELDS);

// Generic place words that must never become a redaction token on their own: they appear in nearly
// every Quebec address and pharmacy note, so scrubbing them would destroy clinical context.
const STOP_WORDS = new Set([
  'rue',
  'avenue',
  'ave',
  'boulevard',
  'boul',
  'chemin',
  'rang',
  'route',
  'place',
  'montreal',
  'quebec',
  'laval',
  'longueuil',
  'gatineau',
  'sherbrooke',
  'canada',
  'saint',
  'sainte',
]);

// Common 2-letter French/English function words and clinical abbreviations that must never be
// redacted as standalone text tokens unless explicitly preceded by a person title/label.
const SHORT_TOKEN_STOP_WORDS = new Set([
  'le', 'la', 'de', 'du', 'au', 'en', 'un', 'ou', 'si', 'se', 'ne', 'ce', 'me', 'te', 'je', 'tu',
  'il', 'on', 'ni', 'et', 'ca', 'va', 'vu', 'eu', 'lu', 'su', 'pu', 'nu', 'an', 'ma', 'sa', 'ta',
  'os', 'ph', 'rx', 'mg', 'ml', 'kg', 'lb', 'po', 'iv', 'im', 'sc', 'id', 'qd', 'hs', 'pr', 'fc',
  'fr', 'di', 'jr', 'dr', 'mr', 'ms', 'my', 'no', 'go', 'do', 'so', 'to', 'in', 'of', 'at', 'by',
  'or', 'as', 'is', 'it', 'be', 'if', 'up', 'we', 'he', 'us', 'ok', 'qi', 'ie', 'eg', 'na', 'cl',
]);

// Clinical terms, medical eponyms, places, calendar words, and medications that must not be
// mistaken for person names by the contextual free-text pass.
const CLINICAL_NON_NAME_WORDS = new Set([
  ...STOP_WORDS,
  'allee', 'cote', 'montee', 'street', 'road', 'drive', 'st', 'ste',
  'trois-rivieres', 'saguenay', 'levis', 'terrebonne', 'brossard', 'repentigny', 'calgary',
  'ottawa', 'toronto', 'hopital', 'chsld', 'clsc', 'clinique', 'pharmacie', 'centre', 'service',
  'urgence', 'patient', 'patiente', 'medecin', 'docteur', 'docteure', 'pharmacien', 'pharmacienne',
  'infirmier', 'infirmiere', 'dossier', 'consultation', 'suivi', 'evaluation', 'intervention',
  'traitement', 'ordonnance', 'prescription', 'renouvellement', 'posologie', 'dose', 'dosage',
  'comprime', 'comprimes', 'capsule', 'sirop', 'creme', 'onguent', 'gouttes', 'inhalateur',
  'symptome', 'symptomes', 'douleur', 'fievre', 'toux', 'nausee', 'nausees', 'vomissement',
  'diarrhee', 'asthme', 'diabete', 'hypertension', 'migraine', 'anxiete', 'depression',
  'allergie', 'allergies', 'intolerance', 'infection', 'otite', 'sinusite', 'pharyngite',
  'pneumonie', 'bronchite', 'grossesse', 'allaitement', 'pediatrie', 'adulte', 'enfant', 'bebe',
  'maladie', 'syndrome', 'trouble', 'signe', 'reflexe', 'test', 'score', 'echelle', 'critere',
  'criteres', 'indice', 'bilan', 'vaccin', 'vaccins', 'vaccination', 'loi', 'regle', 'guide',
  'protocole', 'note', 'notes', 'alerte', 'raison', 'motif', 'histoire', 'objectif', 'plan',
  'crohn', 'parkinson', 'alzheimer', 'raynaud', 'cushing', 'addison', 'hashimoto', 'graves',
  'meniere', 'sjogren', 'kawasaki', 'lyme', 'bell', 'wells', 'centor', 'braden', 'coombs',
  'guillain', 'barre', 'apgar', 'glasgow', 'becker', 'hodgkin', 'justine', 'maisonneuve',
  'rosemont', 'lemoyne', 'sacre-coeur', 'victoria', 'royal', 'general', 'jewish',
  'tylenol', 'advil', 'motrin', 'benadryl', 'gravol', 'ozempic', 'synthroid', 'amoxicilline',
  'azithromycine', 'clavulin', 'irbesartan', 'metformine', 'warfarine', 'coumadin', 'eliquis',
  'xarelto', 'lipitor', 'crestor', 'januvia', 'ventolin', 'flovent', 'symbicort', 'acetaminophene',
  'ibuprofene', 'clarithromycine', 'cefadroxil', 'prednisone', 'dexamethasone', 'morphine',
  'hydromorphone', 'oxycodone', 'pharmasoins', 'aipharmagent', 'clinixio', 'inesss', 'opq',
  'ramq', 'dsq', 'info-sante', 'sante', 'info', 'projet', 'reglement',
  'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche',
  'janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre',
  'octobre', 'novembre', 'decembre',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december',
  'bonjour', 'merci', 'salut', 'oui', 'non', 'demain', 'hier', 'matin', 'soir', 'nuit',
]);

// High-frequency Quebec/Canadian given names used only to gate Pass 3 (Given + Surname pairs).
const COMMON_GIVEN_NAMES = new Set([
  'jean', 'marie', 'pierre', 'michel', 'andre', 'claude', 'jacques', 'denis', 'daniel', 'alain',
  'richard', 'robert', 'marc', 'luc', 'paul', 'yves', 'mario', 'martin', 'patrick', 'stephane',
  'eric', 'francois', 'christian', 'sylvain', 'benoit', 'david', 'kevin', 'alexandre', 'nicolas',
  'maxime', 'samuel', 'guillaume', 'vincent', 'thomas', 'antoine', 'gabriel', 'felix', 'leo',
  'nathan', 'olivier', 'mathieu', 'simon', 'jonathan', 'sebastien', 'philippe', 'dominique',
  'julien', 'charles', 'louis', 'henri', 'bernard', 'gilles', 'guy', 'serge', 'roger', 'rene',
  'raymond', 'gerard', 'marcel', 'normand', 'real', 'gaetan', 'yvon', 'ghislain', 'rejean',
  'nathalie', 'sylvie', 'chantal', 'nancy', 'julie', 'sophie', 'isabelle', 'martine', 'johanne',
  'manon', 'line', 'lyne', 'france', 'diane', 'louise', 'nicole', 'monique', 'francine', 'helene',
  'suzanne', 'carole', 'celine', 'brigitte', 'josee', 'genevieve', 'caroline', 'catherine',
  'melanie', 'stephanie', 'annie', 'karine', 'valerie', 'amelie', 'camille', 'chloe', 'emma',
  'lea', 'alice', 'sarah', 'jessica', 'audrey', 'claudia', 'nadia', 'sonia', 'veronique',
  'myriam', 'emilie', 'noemie', 'anne', 'claire', 'elise', 'laurie', 'maude', 'jade', 'zoe',
  'mia', 'charlotte', 'olivia', 'florence', 'rosalie', 'beatrice', 'john', 'michael', 'james',
  'william', 'mary', 'patricia', 'jennifer', 'linda', 'elizabeth', 'susan', 'karen', 'lisa',
  'mark', 'steven', 'andrew', 'brian', 'george', 'edward', 'alex', 'sam', 'ben', 'tom', 'max',
  'dan', 'kim', 'ian', 'amy', 'eva', 'eve', 'ana', 'anh', 'minh', 'linh', 'tuan', 'nhi',
  'mohamed', 'ali', 'ahmed', 'fatima', 'karim', 'youssef', 'amina', 'jose', 'maria', 'carlos',
  'juan', 'luis', 'marc-antoine', 'jean-francois', 'jean-luc', 'jean-pierre', 'marie-eve',
  'marie-claire', 'marie-pier', 'marie-soleil', 'anne-marie',
  'ginette', 'oceane', 'yvon', 'rejean', 'real', 'ghislaine', 'jocelyne', 'francine', 'micheline',
  'nicole', 'monique', 'denise', 'louise', 'johanne', 'lyne', 'guylaine', 'chantal', 'manon',
  'sylvain', 'stephane', 'gaetan', 'normand', 'gilles', 'serge', 'yves', 'guy', 'jacques',
  'roger', 'fernand', 'gerard', 'raymond', 'marcel', 'roland', 'maurice', 'armand', 'leo', 'noah',
  'liam', 'emma', 'olivia', 'chloe', 'zoe', 'clara', 'alice', 'florence', 'rosalie', 'beatrice',
  'charlotte', 'elodie', 'laurence', 'marianne', 'camille', 'raphael', 'nathan', 'gabriel',
  'felix', 'thomas', 'edouard', 'arnaud', 'samuel', 'william', 'xavier', 'emile', 'victor',
]);

const COMMON_QC_SURNAMES = new Set([
  'tremblay', 'gagnon', 'roy', 'cote', 'bouchard', 'gauthier', 'morin', 'lavoie', 'fortin',
  'gagne', 'ouellet', 'pelletier', 'belanger', 'levesque', 'bergeron', 'leblanc', 'paquette',
  'girard', 'simard', 'boucher', 'caron', 'beaulieu', 'cloutier', 'dube', 'poirier', 'fournier',
  'lapointe', 'leclerc', 'lefebvre', 'poulin', 'thibault', 'st-pierre', 'nadeau', 'martin',
  'landry', 'martel', 'bedard', 'grenier', 'lessard', 'bernier', 'richard', 'michaud', 'hebert',
  'desjardins', 'couture', 'turcotte', 'lachance', 'parent', 'blais', 'gosselin', 'savard',
  'proulx', 'beaudoin', 'demers', 'perreault', 'boudreau', 'lemieux', 'cyr', 'perron', 'dufour',
  'dion', 'mercier', 'dupont', 'boisvert', 'langlois', 'menard', 'therrien', 'bilodeau', 'plante',
  'blanchette', 'dubois', 'champagne', 'paradis', 'fortier', 'arsenault', 'dupuis', 'gaudreault',
  'hamel', 'houle', 'villeneuve', 'rousseau', 'gravel', 'theriault', 'berube', 'charbonneau',
  'giroux', 'raymond', 'vachon', 'gilbert', 'audet', 'laporte', 'beauchamp', 'seguin', 'charron',
  'legault', 'deschamps', 'smith', 'brown', 'johnson', 'jones', 'williams', 'miller', 'wilson',
  'taylor', 'nguyen', 'tran', 'pham', 'patel', 'singh', 'chen', 'wang', 'zhang',
]);

// Lowercase base letter -> every common French accented variant. The `i` flag covers uppercase.
const ACCENT_VARIANTS = {
  a: 'aàâäáãå',
  c: 'cç',
  e: 'eéèêë',
  i: 'iíìîï',
  o: 'oóòôöõ',
  u: 'uúùûü',
  n: 'nñ',
  y: 'yýÿ',
};

const QUOTE_VARIANTS = "'’‘`";

// Hard identifier patterns, applied in this exact order after the known-identifier pass. Each match
// increments redactionCount so callers can audit how much was removed.
const PATTERN_RULES = [
  // Quebec NAM (RAMQ): accepts spaces, dots, hyphens, slashes, or 2-digit splits (TREJ.5803.1412, TREJ 58 03 14 12).
  [/(?<![A-Z0-9])[A-Z]{4}(?:[\s.\-\u2010-\u2015/]?\d{2}){4}(?!\d)/gi, '[REDACTED_NAM]'],
  // Canadian SIN / NAS (labeled)
  [/\b(?:nas|sin|ass\.?\s*soc\.?)\s*[:=#-]?\s*\d{3}[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{3}\b/gi, '[REDACTED_SIN]'],
  // Email (including accented Quebec letters & obfuscated "(at)" / "[at]")
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, '[REDACTED_EMAIL]'],
  [/[\p{L}\p{N}._%+-]+\s*(?:\(|\[)\s*(?:at|arobase|chez)\s*(?:\)|\])\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, '[REDACTED_EMAIL]'],
  // Phone: 10-digit with spaces, hyphens, en/em dashes, slashes, dots, or 2-digit splits (514 555 01 99, 514/555-0199)
  [/(?<!\d)(?:\+?1[\s.\-\u2010-\u2015/]?)?\(?\d{3}\)?[\s.\-\u2010-\u2015/]?\d{3}[\s.\-\u2010-\u2015/]?\d{2}[\s.\-\u2010-\u2015/]?\d{2}(?!\d)/g, '[REDACTED_PHONE]'],
  // Labeled 7-digit local phone (cell: 555-0199, tél. 555 0199)
  [/(\b(?:t[eé]l(?:[eé]phone)?|cell(?:ulaire)?|mobile|appeler|rappeler|joindre|phone|call)\b[^.\n]{0,16}?)\b\d{3}[\s.\-\u2010-\u2015/]\d{4}\b/giu, '$1[REDACTED_PHONE]'],
  // Canadian postal code (space, hyphen, dot)
  [/\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][\s.\-\u2010-\u2015]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi, '[REDACTED_POSTAL]'],
  // Numeric dates (YYYY-MM-DD, DD/MM/YYYY, DD.MM.YYYY)
  [/\b(?:19|20)\d{2}[-/.\u2010-\u2015](?:0?[1-9]|1[0-2])[-/.\u2010-\u2015](?:0?[1-9]|[12]\d|3[01])\b/g, '[REDACTED_DATE]'],
  [/\b(?:0?[1-9]|[12]\d|3[01])[-/.\u2010-\u2015](?:0?[1-9]|1[0-2])[-/.\u2010-\u2015](?:19|20)\d{2}\b/g, '[REDACTED_DATE]'],
  // Labeled DOB with 2-digit or 4-digit year (DDN 14-03-58, DOB: 03/14/58)
  [/\b(?:ddn|dob|date\s+de\s+naissance|n[eé]e?\s+le|born(?:\s+on)?)\b(?:\s*[:=])?\s*\d{1,2}[-/.\u2010-\u2015]\d{1,2}[-/.\u2010-\u2015](?:(?:19|20)?\d{2})\b/giu, '[REDACTED_DATE]'],
  // Textual French/English DOBs (incl. "1er mars 2019", "date de naissance : 14 mars 1958", "born March 14, 1958")
  [
    /\b(?:n[eé]e?|ddn|dob|born|date\s+de\s+naissance)\b(?:\s*(?::|le|on))?\s+\d{1,2}(?:er|e|st|nd|rd|th)?\s+(?:janv?\.?|janvier|f[eé]vr?\.?|f[eé]vrier|mars|avr\.?|avril|mai|juin|juil\.?|juillet|ao[uû]t|sept\.?|septembre|oct\.?|octobre|nov\.?|novembre|d[eé]c\.?|d[eé]cembre|jan\.?|january|feb\.?|february|mar\.?|march|apr\.?|april|may|jun\.?|june|jul\.?|july|aug\.?|august|sep\.?|september|oct\.?|october|nov\.?|november|dec\.?|december)\s+(?:19|20)?\d{2}\b/giu,
    '[REDACTED_DATE]',
  ],
  [
    /\b(?:n[eé]e?|ddn|dob|born|date\s+de\s+naissance)\b(?:\s*(?::|le|on))?\s+(?:janv?\.?|janvier|f[eé]vr?\.?|f[eé]vrier|mars|avr\.?|avril|mai|juin|juil\.?|juillet|ao[uû]t|sept\.?|septembre|oct\.?|octobre|nov\.?|novembre|d[eé]c\.?|d[eé]cembre|jan\.?|january|feb\.?|february|mar\.?|march|apr\.?|april|may|jun\.?|june|jul\.?|july|aug\.?|august|sep\.?|september|oct\.?|october|nov\.?|november|dec\.?|december)\s+\d{1,2}(?:er|st|nd|rd|th)?,?\s+(?:19|20)?\d{2}\b/giu,
    '[REDACTED_DATE]',
  ],
  // French street address (incl. OQLF comma "123, rue des Érables")
  [
    /(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s*,?\s+(?:rue|avenue|ave\.?|av\.?|boul\.?|boulevard|chemin|ch\.?|rang|route|place|all[eé]e|c[oô]te|mont[eé]e|impasse|terrasse|croissant|carr[eé])\s+[\p{L}\p{N}'’.-]+(?:\s+[\p{L}\p{N}'’.-]+){0,4}(?![\p{L}\p{N}])/giu,
    '[REDACTED_ADDRESS]',
  ],
  // English street address ("123 Maple Street", "4500 Sherbrooke St.")
  [
    /(?<![\p{L}\p{N}])\d{1,5}(?:\s*-\s*\d{1,5})?\s+(?:[\p{L}\p{N}'’.-]+\s+){1,3}(?:street|st\.?|avenue|ave\.?|boulevard|blvd\.?|road|rd\.?|drive|dr\.?|lane|ln\.?|court|ct\.?|crescent|cres\.?|way|place|pl\.?)(?![\p{L}\p{N}])/giu,
    '[REDACTED_ADDRESS]',
  ],
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Accent-insensitive comparison key: "Hélène" and "helene" fold to the same value.
function foldLoose(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Builds a literal token pattern that also matches French accent and quote variants, wrapped in
// Unicode-aware boundaries so "Anne" does not match inside "Annemarie".
function buildIdentifierPattern(identifier) {
  let body = '';
  for (const char of String(identifier).normalize('NFC')) {
    if (/\s/.test(char)) {
      body += '\\s+';
      continue;
    }
    const lower = char.toLowerCase();
    const base = foldLoose(lower);
    if (QUOTE_VARIANTS.includes(lower) || QUOTE_VARIANTS.includes(base)) {
      body += "['’‘`]";
      continue;
    }
    if (base === 'œ') {
      body += '(?:œ|oe)';
      continue;
    }
    if (base === 'æ') {
      body += '(?:æ|ae)';
      continue;
    }
    const variants = ACCENT_VARIANTS[base];
    if (variants && variants.length > 1) {
      body += `[${variants}]`;
      continue;
    }
    body += escapeRegExp(char);
  }
  return `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
}

function replaceAndCount(text, regex, replacement) {
  let count = 0;
  const scrubbedText = text.replace(regex, (...args) => {
    count += 1;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  return { scrubbedText, count };
}

function twoCharVariantsPattern(twoChar) {
  const chars = [...String(twoChar).normalize('NFC')];
  if (chars.length !== 2) return null;
  const charClass = (ch, upperCase) => {
    const base = foldLoose(ch);
    const variants = ACCENT_VARIANTS[base] || base;
    const mapped = [...variants]
      .map((c) => (upperCase ? c.toLocaleUpperCase('fr-CA') : c.toLocaleLowerCase('fr-CA')))
      .join('');
    return `[${escapeRegExp(mapped)}]`;
  };
  const titleBody = `${charClass(chars[0], true)}${charClass(chars[1], false)}`;
  const upperBody = `${charClass(chars[0], true)}${charClass(chars[1], true)}`;
  return `(?:${titleBody}|${upperBody})`;
}

const TITLE_PREFIX_PART = '(?:Dre?\\.?|Docteure?|Monsieur|Madame|M\\.|Mme\\.?|Mlle\\.?|Mr\\.?|Mrs\\.?|Ms\\.?)';
const STRONG_INTRO_RE = /(?<![\p{L}\p{N}])(?:[Jj]e\s+m['’]appelle|[Ss]['’]appelle|[Mm]on\s+nom\s+est|[Mm]y\s+name\s+is|[Aa]u\s+nom\s+de|[Nn]om\s+complet\s*:|[Nn]om\s+du\s+patient\s*:|[Nn]om\s+de\s+la\s+patiente\s*:|[Pp]rescripteur\s*:|[Mm][eé]decin\s+(?:de\s+famille|traitant)\s*:|[Pp]rescrit\s+par|[Rr][eé]f[eé]r[eé]\s+par|[Ss]uivi\s+par)\s+/gu;
const REL_OR_LABEL_RE = /(?<![\p{L}\p{N}])(?:[Mm]on\s+fils|[Mm]a\s+fille|[Mm]on\s+conjoint|[Mm]a\s+conjointe|[Mm]on\s+mari|[Mm]a\s+femme|[Mm]a\s+m[eè]re|[Mm]on\s+p[eè]re|[Mm]on\s+[eé]poux|[Mm]on\s+[eé]pouse|[Pp]atiente?\s*:)\s+/gu;
const PLACE_PREFIX_BEFORE_RE = /(?:saint|sainte|st|ste|rue|avenue|boulevard|chemin|hopital|chsld|clsc)\s*$/i;
const TITLE_NAME_RE = /(?<![\p{L}\p{N}])(Dre?\.?|Docteure?|Monsieur|Madame|M\.|Mme\.?|Mlle\.?|Mr\.?|Mrs\.?|Ms\.?)(\s+)(?=[A-ZÀ-ÖØ-Þ])/gu;
const SINGLE_TITLE_TOKEN_RE = /^(?:[A-ZÀ-ÖØ-Þ]['’][A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’]+|Mc[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’]+|[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’]+)$/;
const ALL_CAPS_NAME_TOKEN_RE = /^[A-ZÀ-ÖØ-Þ]{3,}$/;
const INITIALS_TOKEN_RE = /^(?:[A-ZÀ-ÖØ-Þ]\.?\s*-\s*)?[A-ZÀ-ÖØ-Þ]\.$/;
const PARTICLE_RE = /^(?:d['’]|de\s+la\s+|de\s+|du\s+|des\s+)/i;

function isPlausibleNameToken(rawToken, { allowTwoLetterCommon = false, allowInitials = false, allowAllCaps = false } = {}) {
  const tok = String(rawToken ?? '').trim();
  if (!tok || tok.length < 2 || tok.includes('[') || tok.includes(']')) return false;
  if (allowInitials && INITIALS_TOKEN_RE.test(tok)) return true;
  if (tok.includes('-')) {
    const parts = tok.split('-').filter(Boolean);
    if (parts.length < 2) return false;
    for (const part of parts) {
      if (!SINGLE_TITLE_TOKEN_RE.test(part) && !(allowAllCaps && ALL_CAPS_NAME_TOKEN_RE.test(part))) return false;
      const pf = foldLoose(part);
      if (CLINICAL_NON_NAME_WORDS.has(pf) || STOP_WORDS.has(pf)) return false;
    }
    return true;
  }
  const matchesShape = SINGLE_TITLE_TOKEN_RE.test(tok) || (allowAllCaps && ALL_CAPS_NAME_TOKEN_RE.test(tok));
  if (!matchesShape) return false;
  const folded = foldLoose(tok);
  if (CLINICAL_NON_NAME_WORDS.has(folded)) return false;
  if (!allowTwoLetterCommon && tok.length === 2 && SHORT_TOKEN_STOP_WORDS.has(folded)) return false;
  return true;
}

// Consumes 1..3 consecutive capitalized plausible name tokens starting at `tail`.
function consumeLeadingNameSpan(tail, { maxTokens = 3, allowTwoLetterFirst = false, allowInitialsFirst = false, allowAllCaps = false } = {}) {
  let cursor = 0;
  let tokenCount = 0;
  const tokens = [];

  while (tokenCount < maxTokens) {
    let partPrefixLen = 0;
    const sub = tail.slice(cursor);
    if (tokenCount > 0) {
      const spaceMatch = /^\s+/.exec(sub);
      if (!spaceMatch) break;
      const afterSpace = sub.slice(spaceMatch[0].length);
      const particleMatch = PARTICLE_RE.exec(afterSpace);
      if (particleMatch) {
        partPrefixLen = spaceMatch[0].length + particleMatch[0].length;
      } else {
        partPrefixLen = spaceMatch[0].length;
      }
    }
    const tokenSlice = tail.slice(cursor + partPrefixLen);
    const wordMatch = /^((?:[A-ZÀ-ÖØ-Þ]\.?\s*-\s*[A-ZÀ-ÖØ-Þ]\.)|(?:[A-ZÀ-ÖØ-Þ]['’][A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’-]+)|(?:[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]+))(?![\p{L}\p{N}_])/u.exec(tokenSlice);
    if (!wordMatch) break;
    const candidate = wordMatch[1].replace(/\.+$/, (dots) => (INITIALS_TOKEN_RE.test(wordMatch[1]) ? dots : ''));
    const valid = isPlausibleNameToken(candidate, {
      allowTwoLetterCommon: tokenCount > 0 || allowTwoLetterFirst,
      allowInitials: tokenCount === 0 && allowInitialsFirst,
      allowAllCaps,
    });
    if (!valid) break;
    tokens.push(candidate);
    cursor += partPrefixLen + candidate.length;
    tokenCount += 1;
  }

  if (!tokens.length) return null;
  if (tokens.length === 1 && INITIALS_TOKEN_RE.test(tokens[0])) return null;
  return { length: cursor, tokens };
}

function replaceAtSpans(text, regex, consumer) {
  let out = '';
  let lastIndex = 0;
  let redactions = 0;
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    if (start < lastIndex) continue;
    const afterStart = start + match[0].length;
    const span = consumer(text.slice(afterStart), match, text.slice(0, start));
    if (!span) continue;
    out += text.slice(lastIndex, afterStart) + '[REDACTED_NAME]';
    lastIndex = afterStart + span.length;
    redactions += 1;
    regex.lastIndex = lastIndex;
  }
  out += text.slice(lastIndex);
  return { scrubbedText: out, count: redactions };
}

/**
 * Contextual free-text person-name filter: catches unlisted clinician/patient/relative names
 * (titles, self-introductions, relationship labels, and given+surname pairs) while preserving
 * clinical acronyms, drugs, eponyms, and hospitals.
 */
export function scrubFreeTextNames(text) {
  if (!text || typeof text !== 'string') {
    return { scrubbedText: '', redactionCount: 0 };
  }

  let current = text;
  let redactionCount = 0;

  // Pass 1: Honorific/title + name (Dr, Dre, M., Mme, Mlle, Mr, Mrs, Ms...) — accepts ALL-CAPS surnames too.
  const pass1 = replaceAtSpans(current, TITLE_NAME_RE, (tail) =>
    consumeLeadingNameSpan(tail, { maxTokens: 3, allowTwoLetterFirst: true, allowInitialsFirst: true, allowAllCaps: true }),
  );
  current = pass1.scrubbedText;
  redactionCount += pass1.count;

  // Pass 2a: Explicit self-intro / named-role phrases
  const pass2a = replaceAtSpans(current, STRONG_INTRO_RE, (tail) =>
    consumeLeadingNameSpan(tail, { maxTokens: 3, allowTwoLetterFirst: true, allowInitialsFirst: true, allowAllCaps: true }),
  );
  current = pass2a.scrubbedText;
  redactionCount += pass2a.count;

  // Pass 2b: Relationship / patient labels (accept any plausible capitalized non-clinical name after family cue)
  const pass2b = replaceAtSpans(current, REL_OR_LABEL_RE, (tail, match) => {
    const span = consumeLeadingNameSpan(tail, { maxTokens: 3, allowTwoLetterFirst: false, allowInitialsFirst: false, allowAllCaps: true });
    if (!span) return null;
    if (span.tokens.length >= 2) return span;
    const firstFolded = foldLoose(span.tokens[0]);
    if (COMMON_GIVEN_NAMES.has(firstFolded) || COMMON_QC_SURNAMES.has(firstFolded)) return span;
    const prefixFolded = foldLoose(match[0]);
    if (/(?:fils|fille|conjoint|mari|femme|mere|pere|epoux|epouse)/.test(prefixFolded) && !STOP_WORDS.has(firstFolded)) {
      return span;
    }
    return null;
  });
  current = pass2b.scrubbedText;
  redactionCount += pass2b.count;

  // Pass 3: Standalone Given-Name + Surname pair (gated on COMMON_GIVEN_NAMES or COMMON_QC_SURNAMES)
  const pairRe = /(?<![\p{L}\p{N}_])([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’-]+(?:\s+))([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]+)(?![\p{L}\p{N}_])/gu;
  let out3 = '';
  let last3 = 0;
  let m3;
  while ((m3 = pairRe.exec(current)) !== null) {
    const start = m3.index;
    const before = current.slice(Math.max(0, start - 24), start);
    if (PLACE_PREFIX_BEFORE_RE.test(foldLoose(before))) continue;
    const firstTok = m3[1].trim();
    const secondTok = m3[2].trim();
    const firstFolded = foldLoose(firstTok);
    const firstBase = firstFolded.split('-')[0];
    const secondFolded = foldLoose(secondTok);
    const secondBase = secondFolded.split('-')[0];
    const knownFirst = COMMON_GIVEN_NAMES.has(firstFolded) || COMMON_GIVEN_NAMES.has(firstBase);
    const knownSurname = COMMON_QC_SURNAMES.has(secondFolded) || COMMON_QC_SURNAMES.has(secondBase);
    if (!knownFirst && !knownSurname) continue;
    if (STOP_WORDS.has(firstFolded) || STOP_WORDS.has(secondFolded)) continue;
    if (!isPlausibleNameToken(firstTok) || !isPlausibleNameToken(secondTok, { allowTwoLetterCommon: true, allowAllCaps: true })) continue;
    out3 += current.slice(last3, start) + '[REDACTED_NAME]';
    last3 = start + m3[0].length;
    redactionCount += 1;
    pairRe.lastIndex = last3;
  }
  out3 += current.slice(last3);

  return { scrubbedText: out3, redactionCount };
}

/**
 * Turns a DOB (ISO YYYY-MM-DD) or an age (0-120) into a coarse 5-year band.
 * Returns '' for empty or invalid input.
 */
export function ageToFiveYearBand(dobOrAge) {
  let age = null;

  if (typeof dobOrAge === 'number') {
    if (Number.isFinite(dobOrAge)) age = Math.trunc(dobOrAge);
  } else if (typeof dobOrAge === 'string') {
    const value = dobOrAge.trim();
    if (!value) return '';
    if (/^\d{1,3}$/.test(value)) {
      age = Number(value);
    } else {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (!match) return '';
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const date = new Date(Date.UTC(year, month - 1, day));
      if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      ) {
        return '';
      }
      const now = new Date();
      age =
        now.getUTCFullYear() -
        year -
        (now.getUTCMonth() + 1 < month ||
        (now.getUTCMonth() + 1 === month && now.getUTCDate() < day)
          ? 1
          : 0);
    }
  } else if (dobOrAge instanceof Date && !Number.isNaN(dobOrAge.getTime())) {
    return ageToFiveYearBand(dobOrAge.toISOString().slice(0, 10));
  }

  if (!Number.isInteger(age) || age < 0 || age > 120) return '';
  if (age >= 85) return '85+ ans';
  const low = Math.floor(age / 5) * 5;
  return `${low}-${low + 4} ans`;
}

/**
 * Removes direct identifiers from text destined for an inference provider.
 * @returns {{ scrubbedText: string, redactionCount: number }}
 */
export function scrubOutboundText(text, knownIdentifiers = []) {
  if (!text || typeof text !== 'string') {
    return { scrubbedText: '', redactionCount: 0 };
  }

  // Normalize NFKC + non-breaking spaces so visually identical Unicode tricks cannot bypass regexes (P1-3).
  let scrubbedText = text.normalize('NFKC').replace(/[\u00A0\u2007\u202F]/g, ' ');
  let redactionCount = 0;

  const candidates = Array.isArray(knownIdentifiers)
    ? knownIdentifiers
    : typeof knownIdentifiers === 'string'
      ? [knownIdentifiers]
      : [];

  const seen = new Set();
  const literals = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed.length < 2) continue;
    const folded = foldLoose(trimmed);
    if (STOP_WORDS.has(folded) || seen.has(folded)) continue;
    seen.add(folded);
    literals.push(trimmed);
  }
  // Longest first so "Marie-Claire Tremblay" / "Li Ma" are removed before "Marie" / "Li".
  literals.sort((left, right) => right.length - left.length);

  for (const literal of literals) {
    const folded = foldLoose(literal);
    if (literal.length === 2) {
      const body2 = twoCharVariantsPattern(literal);
      if (!body2) continue;
      if (SHORT_TOKEN_STOP_WORDS.has(folded)) {
        const titledRe = new RegExp(`((?<![\\p{L}\\p{N}])${TITLE_PREFIX_PART}\\s*:?\\s+|(?<![\\p{L}\\p{N}])(?:Patient|Patiente|Nom|Pr[eé]nom)\\s*:?\\s+)${body2}(?![\\p{L}\\p{N}])`, 'gu');
        const replaced = replaceAndCount(scrubbedText, titledRe, '$1[REDACTED]');
        scrubbedText = replaced.scrubbedText;
        redactionCount += replaced.count;
      } else {
        const strictRe = new RegExp(`(?<![\\p{L}\\p{N}])${body2}(?![\\p{L}\\p{N}])`, 'gu');
        const replaced = replaceAndCount(scrubbedText, strictRe, '[REDACTED]');
        scrubbedText = replaced.scrubbedText;
        redactionCount += replaced.count;
      }
      continue;
    }
    const regex = new RegExp(buildIdentifierPattern(literal), 'giu');
    const replaced = replaceAndCount(scrubbedText, regex, '[REDACTED]');
    scrubbedText = replaced.scrubbedText;
    redactionCount += replaced.count;
  }

  for (const [pattern, replacement] of PATTERN_RULES) {
    const replaced = replaceAndCount(scrubbedText, new RegExp(pattern.source, pattern.flags), replacement);
    scrubbedText = replaced.scrubbedText;
    redactionCount += replaced.count;
  }

  const freeText = scrubFreeTextNames(scrubbedText);
  scrubbedText = freeText.scrubbedText;
  redactionCount += freeText.count ?? freeText.redactionCount;

  return { scrubbedText, redactionCount };
}

function collectLocalIdentifiers(state) {
  const sources = [state, state?.identity, state?.form?.identity].filter(isPlainObject);
  const localIdentifiers = {};
  for (const source of sources) {
    for (const field of LOCAL_IDENTIFIER_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(localIdentifiers, field)) continue;
      const raw = source[field];
      if (typeof raw !== 'string' && typeof raw !== 'number') continue;
      const value = String(raw).trim();
      if (value) localIdentifiers[field] = value;
    }
  }
  return localIdentifiers;
}

const NAME_TOKEN_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'fullName',
  'prescriberName',
  'clinicName',
]);

function buildKnownIdentifiers(localIdentifiers) {
  const seen = new Set();
  const knownIdentifiers = [];
  const add = (value) => {
    const trimmed = String(value ?? '').trim();
    if (trimmed.length < 2) return;
    const folded = foldLoose(trimmed);
    if (!folded || seen.has(folded)) return;
    seen.add(folded);
    knownIdentifiers.push(trimmed);
  };

  // Every full identifier value is scrubbed as one literal, plus composite first+last pairs.
  for (const value of Object.values(localIdentifiers)) add(value);
  const fn = String(localIdentifiers.firstName ?? '').trim();
  const ln = String(localIdentifiers.lastName ?? '').trim();
  if (fn && ln) {
    add(`${fn} ${ln}`);
    add(`${ln} ${fn}`);
    add(`${ln}, ${fn}`);
  }
  // Only names are split into tokens; splitting phone/RAMQ/postal values would redact digits that
  // legitimately appear in clinical values.
  for (const field of NAME_TOKEN_FIELDS) {
    const value = localIdentifiers[field];
    if (!value) continue;
    for (const token of String(value).split(/[\s-]+/)) add(token);
  }
  return knownIdentifiers;
}

function sanitizeValue(value, knownIdentifiers) {
  if (typeof value === 'string') {
    return scrubOutboundText(value, knownIdentifiers).scrubbedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, knownIdentifiers));
  }
  if (value instanceof Date) {
    return scrubOutboundText(value.toISOString(), knownIdentifiers).scrubbedText;
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (LOCAL_IDENTIFIER_FIELD_SET.has(key)) continue;
      out[key] = sanitizeValue(item, knownIdentifiers);
    }
    return out;
  }
  return value;
}

/**
 * Deep-clones a consultation state, strips every local identifier field and scrubs the remaining
 * strings. The returned payload is safe to send to an inference provider; identifiers stay local.
 */
export function stripIdentifiersForInference(state = {}) {
  const source = isPlainObject(state) ? state : {};
  const localIdentifiers = collectLocalIdentifiers(source);
  const ageBand = ageToFiveYearBand(
    localIdentifiers.dob ||
      localIdentifiers.dateOfBirth ||
      localIdentifiers.birthdate ||
      source.ageYears,
  );
  const knownIdentifiers = buildKnownIdentifiers(localIdentifiers);
  const sanitizedPayload = sanitizeValue(source, knownIdentifiers);

  if (ageBand && isPlainObject(sanitizedPayload)) {
    sanitizedPayload.ageBand = ageBand;
  }

  return { sanitizedPayload, localIdentifiers, knownIdentifiers, ageBand };
}

function cleanHeaderValue(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Client-only helper: rebuilds a readable local note header from identifiers that never left the
 * device. Returns the untouched note when no header field is available.
 */
export function rehydrateLocalNote(noteText, localIdentifiers = {}) {
  const identifiers = isPlainObject(localIdentifiers) ? localIdentifiers : {};
  const value = (field) => cleanHeaderValue(identifiers[field]);

  const patient =
    value('fullName') ||
    [value('firstName'), value('lastName')].filter(Boolean).join(' ');
  const dob = value('dob') || value('dateOfBirth') || value('birthdate');
  const nam = value('nam') || value('ramq');
  const phone = value('phone');
  const prescriber = value('prescriberName');
  const clinic = value('clinicName');

  const lines = [];
  if (patient) lines.push(`Patient: ${patient}`);
  if (dob) lines.push(`DDN: ${dob}`);
  if (nam) lines.push(`NAM: ${nam}`);
  if (phone) lines.push(`Téléphone: ${phone}`);
  if (prescriber) lines.push(`Prescripteur: ${prescriber}`);
  if (clinic) lines.push(`Clinique: ${clinic}`);

  if (lines.length === 0) return String(noteText ?? '');

  const note = String(noteText ?? '').trim();
  return note ? `${lines.join('\n')}\n\n${note}` : lines.join('\n');
}
