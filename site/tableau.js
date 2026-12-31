import { downloadQrPng, drawHandoff, handoffFetch } from '/consultation-handoff.js?v=20261228-w5';
import { LAB_PANELS, computeDashboardMetrics, calculateAge, buildZeroPiiAiBrief, formatZeroPiiAiBriefText, buildLocalPharmacyCopy, buildPharmacistNoteCopy, inferRelevantCalculators, parseWeightInput, parseHeightInput, formatWeightDual, formatHeightDual, isValidIsoDate } from '/relay/v1/clinical-metrics.js';
import { deriveRamq } from '/relay/v1/ramq.js';
import { formatLiveRamq, formatLivePhone, attachLiveFormatter } from '/relay/v1/input-format.js?v=20261216-ios1';
import { consultationStates, needsIdentityConfirmation, renderAddenda, renderAnswers, renderPharmacistSummary, formatCompactDateTime } from '/consultation-display.js';
import { enhanceDateInput, enhanceAllDateInputs } from '/date-input.js?v=20261216-ios1';
import { attachPlacesAutocomplete, formatPlacePhone, isPharmacyPlace } from '/places-autocomplete.js';
import { BrowserOnlyAdapter, detectBrowserFileAccessInfo } from '/vault-adapters.js?v=20261230-idle15';
import { ageToFiveYearBand, scrubOutboundText, stripIdentifiersForInference } from '/relay/v1/privacy-pipeline.js';
import { callSelfHostedOpenAi, classifyEndpointUrl, clearSelfHostedApiKey, clearSelfHostedConfig, normalizeBaseUrl, readSelfHostedConfig, saveSelfHostedConfig, testSelfHostedConnection } from '/relay/v1/self-hosted-openai-provider.js';
import { isUsageTelemetryEnabled, isUsageTelemetryOptOut, queueUsageEvent, setUsageTelemetryOptOut } from '/usage-beacon.js?v=20261215-u1';
import { AI_CLIENT_TIMEOUT_MS, fetchAiWithTimeout, resolveAiApiUrl } from '/relay/v1/ai-endpoint.js';
import { formatPublicModePiiSummary, redactPublicModePii, scanPublicModePii } from '/relay/v1/pii-guard.js';
import {
  BYOK_SECRETS_SESSION_KEY,
  CQL_BYOK_DEFAULT_ENDPOINT,
  CQL_BYOK_PINNED_MODELS,
  EMAIL_CLIENT_PREFS,
  LOCAL_BYOK_DEFAULT_ENDPOINT,
  SMS_BYOK_PROVIDERS,
  buildCompactPmsShare,
  buildCqlDpaRequestDraft,
  buildCqlOwnerApprovalDraft,
  buildZeroPhiEmailDraft,
  buildZeroPhiSmsText,
  callCqlByok,
  callLocalByok,
  classifyByokEndpoint,
  clearBrowserByokKeys,
  exportEncryptedByokBundle,
  fetchCqlAccountStatus,
  fetchLocalByokModels,
  generateClinicCacheSalt,
  importEncryptedByokBundle,
  normalizeByokConfig,
  normalizeCanadianE164,
  readBrowserByokConfig,
  saveBrowserByokConfig,
  sendByokSms,
  sendTelnyxByokSms,
  testCqlByokConnection,
  testLocalByokConnection,
  validateSmsRelayUrl,
  validateTelnyxRelayUrl,
} from '/relay/v1/byok-client.js?v=20261230-ai2';
import {
  TORONTO,
  closed,
  APPROACH_LABELS,
  APPROACH_LABELS_EN,
  APPROACH_FORM_LABELS,
  APPROACH_FORM_LABELS_EN,
  URGENCY_LABELS,
  URGENCY_LABELS_EN,
  URGENCY_ORDER,
  ACT_LABELS,
  ACT_LABELS_EN,
  FOLLOWUP_OUTCOME_LABELS,
  FOLLOWUP_OUTCOME_LABELS_EN,
  CASE_STATUS_EN,
  PROGRESS_STEPS,
  CATEGORY_DEFS,
  AI_REASONING_STORAGE_KEY,
  AI_REASONING_VALUES,
  AI_RETIRED_STORAGE_PREFIXES,
  AI_MODE_MANAGED,
  AI_MODE_SELF_HOSTED,
  AI_MODE_DISABLED,
  AI_MANAGED_MODEL_LABEL,
  AI_DEEP_MODEL_LABEL,
  AI_MANAGED_PROVIDER_LABEL,
  AI_MANAGED_PROVIDER_LABEL_EN,
  AI_SELF_HOSTED_LABEL,
  AI_SELF_HOSTED_LABEL_EN,
  AI_CANADA_UNAVAILABLE_MESSAGE,
  AI_ENDPOINT_BADGE_LABELS,
  AI_ENDPOINT_BADGE_LABELS_EN,
  parsePendingClaim,
  claimHashSuffix,
  safeStorage,
  purgeLegacyAiStorage,
  aiCanadaFailureMessage,
  readAiErrorPayload,
} from '/tableau-constants.js?v=20261228-w3';
import {
  addIsoDays,
  addIsoMonths,
  weekStartMonday,
  monthGridInfo,
  formatMonthHeading,
  formatWeekHeading,
  formatStatsDuration,
} from '/tableau-schedule-utils.js?v=20261228-w3';
import { createTableauDonateBinder } from '/tableau-donate-modal.js?v=20261228-w3';

const $ = (id) => document.getElementById(id);
const pending = parsePendingClaim();
try { sessionStorage.removeItem('ps_pending_claim_ref'); } catch { /* storage blocked */ }
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

let lastPublicAiStatus = null;
let lastVaultSyncStatus = null;
let lastAiFailureMessage = '';
let activeSettingsTab = 'pharmacy';
const isDashEn = () => dashLang() === 'en';
const dashLocaleTag = () => (isDashEn() ? 'en-CA' : 'fr-CA');
const approachLabel = (value) => (isDashEn() ? (APPROACH_LABELS_EN[value] ?? 'Online') : (APPROACH_LABELS[value] ?? 'En ligne'));
const approachFormLabel = (value) => (isDashEn() ? (APPROACH_FORM_LABELS_EN[value] ?? APPROACH_FORM_LABELS_EN.web) : (APPROACH_FORM_LABELS[value] ?? APPROACH_FORM_LABELS.web));
const urgencyLabel = (value) => (isDashEn() ? (URGENCY_LABELS_EN[value] ?? 'Non-urgent') : (URGENCY_LABELS[value] ?? 'Non urgent'));
const actLabelText = (value) => (isDashEn() ? (ACT_LABELS_EN[value] ?? value ?? 'Follow-up') : (ACT_LABELS[value] ?? value ?? 'Suivi'));
const followUpOutcomeLabel = (value) => (isDashEn() ? FOLLOWUP_OUTCOME_LABELS_EN[value] : FOLLOWUP_OUTCOME_LABELS[value]);
const categoryLabel = (category) => (isDashEn() ? (CATEGORY_DEFS[category]?.en ?? 'Consultation') : (CATEGORY_DEFS[category]?.label ?? 'Consultation'));

function readAiProviderConfig() {
  if (typeof readSelfHostedConfig !== 'function') {
    return { mode: AI_MODE_MANAGED, baseUrl: '', model: '', publicHostDpaConfirmed: false, apiKey: '' };
  }
  try {
    return readSelfHostedConfig(safeStorage('localStorage'), safeStorage('sessionStorage'));
  } catch {
    return { mode: AI_MODE_MANAGED, baseUrl: '', model: '', publicHostDpaConfirmed: false, apiKey: '' };
  }
}

// Thin wrappers keep the dashboard bootable even if the static provider module is unavailable.
function normalizeEndpointUrl(rawUrl) {
  return typeof normalizeBaseUrl === 'function' ? normalizeBaseUrl(rawUrl) : String(rawUrl ?? '').trim();
}

function classifyEndpointTier(baseUrl) {
  return typeof classifyEndpointUrl === 'function' ? classifyEndpointUrl(baseUrl) : 'blocked';
}

// Ephemeral in-memory print/export patient header (never persisted, never sent to AI or network).
const ephemeralPrintHeader = { name: '', dob: '', ramq: '', stamp: '' };
let pendingPiiGuardAction = null;
let publicPiiOverrideOnce = false;

function resetEphemeralPrintHeader() {
  ephemeralPrintHeader.name = '';
  ephemeralPrintHeader.dob = '';
  ephemeralPrintHeader.ramq = '';
  ephemeralPrintHeader.stamp = '';
  for (const id of ['ephemeral-header-name', 'ephemeral-header-dob', 'ephemeral-header-ramq', 'ephemeral-header-stamp']) {
    if ($(id)) $(id).value = '';
  }
}

function getByokState() {
  if (activeVault && !activeVault.locked && typeof activeVault.getByokConfig === 'function') {
    const v = activeVault.getByokConfig();
    if (
      v?.cqlApiKey || v?.telnyxApiKey || v?.localApiKey || v?.smsApiKey || v?.smsWebhookToken
      || v?.cqlEnabled || v?.localEnabled || v?.telnyxEnabled || v?.cqlDpaSigned
      || v?.productionLawAck || v?.productionModeEnabled
      || (v?.smsProvider && v.smsProvider !== 'none')
      || v?.pharmacySenderEmail || (v?.emailClientPref && v.emailClientPref !== 'mailto') || v?.emailSignature
      || v?.cqlClinicCacheSalt
    ) {
      return normalizeByokConfig(v);
    }
  }
  return readBrowserByokConfig(safeStorage('localStorage'), safeStorage('sessionStorage'));
}

function getActiveLocalByokConfig() {
  const mode = readAiProviderConfig().mode;
  if (mode === AI_MODE_DISABLED || mode === AI_MODE_SELF_HOSTED) return null;
  const byok = getByokState();
  if (!byok.localEnabled || !byok.localEndpoint || !byok.localModel) return null;
  if (classifyByokEndpoint(byok.localEndpoint, { allowCustom: false, allowLocal: true }) !== 'local') return null;
  return byok;
}

function getActiveCqlByokConfig() {
  const mode = readAiProviderConfig().mode;
  if (mode === AI_MODE_DISABLED || mode === AI_MODE_SELF_HOSTED) return null;
  if (getActiveLocalByokConfig()) return null;
  const byok = getByokState();
  if (!byok.cqlEnabled || !byok.cqlApiKey) return null;
  return byok;
}

function getActiveSmsByokConfig() {
  const byok = getByokState();
  const provider = byok.smsProvider !== 'none'
    ? byok.smsProvider
    : (byok.telnyxEnabled ? 'telnyx' : 'none');
  if (provider === 'pingram') return byok.smsApiKey ? byok : null;
  if (provider === 'clicksend') return (byok.smsUsername && byok.smsApiKey) ? byok : null;
  if (provider === 'voipms') return (byok.smsUsername && byok.smsApiKey && byok.smsFromNumber) ? byok : null;
  if (provider === 'telnyx') {
    return ((byok.telnyxApiKey || byok.smsApiKey) && (byok.telnyxFromNumber || byok.smsFromNumber)) ? byok : null;
  }
  if (provider === 'webhook') return byok.smsWebhookUrl ? byok : null;
  return null;
}

function getActiveTelnyxByokConfig() {
  const byok = getByokState();
  if (byok.smsProvider !== 'telnyx' && !byok.telnyxEnabled) return null;
  if (!(byok.telnyxApiKey || byok.smsApiKey) || !(byok.telnyxFromNumber || byok.smsFromNumber)) return null;
  return byok;
}

const SMS_PROVIDER_LABELS = Object.freeze({
  none: { fr: 'Copier-coller', en: 'Copy & paste' },
  pingram: { fr: 'Pingram CA', en: 'Pingram CA' },
  clicksend: { fr: 'ClickSend', en: 'ClickSend' },
  voipms: { fr: 'VoIP.ms CA', en: 'VoIP.ms CA' },
  telnyx: { fr: 'Telnyx', en: 'Telnyx' },
  webhook: { fr: 'Service local', en: 'Local service' },
});

const EMAIL_PREF_LABELS = Object.freeze({
  mailto: { fr: 'Messagerie locale', en: 'Email app' },
  outlook: { fr: 'Outlook Web', en: 'Outlook Web' },
  gmail: { fr: 'Gmail', en: 'Gmail' },
  copy: { fr: 'Copier', en: 'Copy' },
});

const SMS_PROVIDER_GUIDES = Object.freeze({
  pingram: {
    calloutFr: 'Recommandé (Montréal, Canada) : aucune ligne à acheter, une seule clé d’accès. Entente directe entre votre pharmacie et Pingram.',
    calloutEn: 'Recommended (Montreal, Canada): no phone number required, just one access key. Direct agreement between your pharmacy and Pingram.',
    stepsFr: [
      'Créez le compte de votre pharmacie sur pingram.io (région Canada).',
      'Copiez votre clé d’accès dans votre compte et collez-la ci-dessous.',
      'Envoyez un SMS test vers le téléphone de la pharmacie.',
    ],
    stepsEn: [
      'Create your pharmacy account on pingram.io (Canada region).',
      'Copy your access key from your account and paste it below.',
      'Send a test SMS to the pharmacy phone.',
    ],
    linkText: 'pingram.io',
    linkHref: 'https://www.pingram.io',
    username: false,
    keyLabelFr: 'Clé d’accès Pingram (confidentielle)',
    keyLabelEn: 'Pingram access key (confidential)',
    keyPlaceholder: 'Clé d’accès Pingram',
    keyPlaceholderEn: 'Pingram access key',
    from: true,
    fromLabelFr: 'Expéditeur ou numéro (optionnel)',
    fromLabelEn: 'Sender ID or number (optional)',
    webhook: false,
  },
  clicksend: {
    calloutFr: 'Simple et prépayé : aucun numéro mensuel à acheter. Entente directe entre votre pharmacie et ClickSend.',
    calloutEn: 'Simple pay-as-you-go: no monthly number required. Direct agreement between your pharmacy and ClickSend.',
    stepsFr: [
      'Créez un compte prépayé sur clicksend.com et notez votre identifiant.',
      'Créez une clé d’accès dans les réglages de votre compte ClickSend.',
      'Entrez les deux informations ci-dessous puis testez sur le téléphone de la pharmacie.',
    ],
    stepsEn: [
      'Create a pay-as-you-go account on clicksend.com and note your username.',
      'Create an access key inside your ClickSend account settings.',
      'Enter both details below and test on the pharmacy phone.',
    ],
    linkText: 'clicksend.com',
    linkHref: 'https://www.clicksend.com',
    username: true,
    usernameLabelFr: 'Identifiant ClickSend',
    usernameLabelEn: 'ClickSend username',
    keyLabelFr: 'Clé d’accès ClickSend (confidentielle)',
    keyLabelEn: 'ClickSend access key (confidential)',
    keyPlaceholder: 'Clé d’accès ClickSend',
    keyPlaceholderEn: 'ClickSend access key',
    from: true,
    fromLabelFr: 'Numéro ou expéditeur (optionnel)',
    fromLabelEn: 'Sender number or name (optional)',
    webhook: false,
  },
  voipms: {
    calloutFr: 'Fournisseur canadien VoIP.ms : utilisez votre numéro canadien à 10 chiffres existant. Autorisez la connexion de votre pharmacie dans les réglages de votre compte VoIP.ms.',
    calloutEn: 'Canadian VoIP.ms provider: reuse your existing 10-digit Canadian number. Allow your pharmacy connection inside your VoIP.ms account settings.',
    stepsFr: [
      'Dans votre compte voip.ms, activez l’accès externe et autorisez la connexion de la pharmacie.',
      'Activez l’option SMS sur votre numéro canadien à 10 chiffres.',
      'Entrez votre courriel VoIP.ms, votre mot de passe d’accès et votre numéro ci-dessous, puis testez.',
    ],
    stepsEn: [
      'In your voip.ms account, enable external access and allow your pharmacy connection.',
      'Turn on SMS for your 10-digit Canadian number.',
      'Enter your VoIP.ms email, access password, and phone number below, then test.',
    ],
    linkText: 'voip.ms',
    linkHref: 'https://voip.ms',
    username: true,
    usernameLabelFr: 'Courriel de connexion VoIP.ms',
    usernameLabelEn: 'VoIP.ms login email',
    keyLabelFr: 'Mot de passe d’accès VoIP.ms',
    keyLabelEn: 'VoIP.ms access password',
    keyPlaceholder: 'Mot de passe d’accès',
    keyPlaceholderEn: 'Access password',
    from: true,
    fromLabelFr: 'Numéro de téléphone canadien (10 chiffres) *',
    fromLabelEn: 'Canadian phone number (10 digits) *',
    webhook: false,
  },
  webhook: {
    calloutFr: 'Connexion à un service interne installé sur cet ordinateur ou sur le serveur privé de votre pharmacie.',
    calloutEn: 'Connect to an internal service running on this computer or your pharmacy private server.',
    stepsFr: [
      'Démarrez votre service SMS interne sur cet ordinateur ou sur votre serveur privé.',
      'Indiquez son adresse et, au besoin, un mot de passe optionnel.',
      'Envoyez un SMS test (aucune donnée patient).',
    ],
    stepsEn: [
      'Start your internal SMS service on this computer or private server.',
      'Enter its address and an optional password if required.',
      'Send a test SMS (no patient data).',
    ],
    linkText: '',
    linkHref: '',
    username: false,
    keyLabelFr: '',
    keyPlaceholder: '',
    from: false,
    fromLabelFr: '',
    webhook: true,
  },
});

let selectedSmsProviderDraft = null;

function renderSmsProviderGuide(providerRaw) {
  const en = isDashEn();
  const provider = SMS_BYOK_PROVIDERS.includes(providerRaw) ? providerRaw : 'none';
  selectedSmsProviderDraft = provider;

  for (const btn of document.querySelectorAll?.('#byok-sms-provider-grid [data-sms-provider]') ?? []) {
    const active = btn.dataset.smsProvider === provider;
    btn.classList?.toggle?.('is-selected', active);
    btn.setAttribute('aria-checked', String(active));
  }
  const noneBox = $('byok-sms-none-box');
  const genericForm = $('byok-sms-generic-form');
  const telnyxCard = $('byok-telnyx-card');
  if (noneBox) noneBox.hidden = provider !== 'none';
  if (genericForm) genericForm.hidden = provider === 'none' || provider === 'telnyx';
  if (telnyxCard) telnyxCard.hidden = provider !== 'telnyx';

  const guide = SMS_PROVIDER_GUIDES[provider];
  if (!guide) return;

  const host = $('byok-sms-steps-host');
  if (host) {
    const callout = document.createElement('p');
    callout.className = 'byok-legal-callout small';
    callout.textContent = en ? guide.calloutEn : guide.calloutFr;
    if (guide.linkHref && guide.linkText) {
      callout.append(' ');
      const a = document.createElement('a');
      a.href = guide.linkHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = guide.linkText;
      callout.append(a);
    }
    const ol = document.createElement('ol');
    ol.className = 'small byok-guided-steps';
    for (const stepText of (en ? guide.stepsEn : guide.stepsFr)) {
      const li = document.createElement('li');
      li.textContent = stepText;
      ol.append(li);
    }
    host.replaceChildren(callout, ol);
  }

  if ($('byok-sms-username-wrap')) $('byok-sms-username-wrap').hidden = !guide.username;
  if ($('byok-sms-username-label') && (guide.usernameLabelFr || guide.usernameLabelEn)) {
    $('byok-sms-username-label').textContent = en ? (guide.usernameLabelEn || guide.usernameLabelFr) : guide.usernameLabelFr;
  }
  if ($('byok-sms-key-wrap')) $('byok-sms-key-wrap').hidden = provider === 'webhook';
  if ($('byok-sms-key-label') && (guide.keyLabelFr || guide.keyLabelEn)) {
    $('byok-sms-key-label').textContent = en ? (guide.keyLabelEn || guide.keyLabelFr) : guide.keyLabelFr;
  }
  if ($('byok-sms-key') && (guide.keyPlaceholder || guide.keyPlaceholderEn)) {
    $('byok-sms-key').placeholder = en ? (guide.keyPlaceholderEn || guide.keyPlaceholder) : guide.keyPlaceholder;
  }
  if ($('byok-sms-from-wrap')) $('byok-sms-from-wrap').hidden = !guide.from;
  if ($('byok-sms-from-label') && (guide.fromLabelFr || guide.fromLabelEn)) {
    $('byok-sms-from-label').textContent = en ? (guide.fromLabelEn || guide.fromLabelFr) : guide.fromLabelFr;
  }
  const externalSms = provider !== 'none' && provider !== 'webhook';
  if ($('byok-sms-dpa-wrap')) $('byok-sms-dpa-wrap').hidden = !externalSms;
  const smsSigned = !activeVault || activeVault.locked || activeVault.hasComplianceConsent?.('smsLink');
  if ($('byok-sms-compliance-gate')) $('byok-sms-compliance-gate').hidden = !externalSms || Boolean(smsSigned);
  if ($('byok-telnyx-compliance-gate')) $('byok-telnyx-compliance-gate').hidden = provider !== 'telnyx' || Boolean(smsSigned);
  if ($('byok-sms-webhook-url-wrap')) $('byok-sms-webhook-url-wrap').hidden = !guide.webhook;
  if ($('byok-sms-webhook-token-wrap')) $('byok-sms-webhook-token-wrap').hidden = !guide.webhook;
  if ($('byok-sms-csp-hint')) $('byok-sms-csp-hint').hidden = !guide.webhook;
}

let lastProductionModeActive = null;
let currentWizardStep = 1;
let wizardAiDraftChoice = null;
let activeInfoTipBtn = null;
let demoReminderTimer = null;

const DEMO_REMINDER_DISMISSED_KEY = 'pharmasoins:demo-reminder-dismissed';
const DEMO_REMINDER_SNOOZE_KEY = 'pharmasoins:demo-reminder-snooze-until';

const INFO_TIPS = Object.freeze({
  'overview-ai': {
    fr: 'Aide à structurer vos notes et résumés. En mode démo, n’inscrivez aucun nom de patient. Pour de vrais patients : désactivez l’IA externe, utilisez une IA locale ou connectez votre compte CQL Canada.',
    en: 'Helps structure notes and summaries. In demo mode, enter no patient names. For real patients: disable external AI, run local AI, or connect your own CQL Canada account.',
  },
  'overview-sms': {
    fr: 'Permet d’envoyer le lien du formulaire patient par texto. Optionnel : le copier-coller fonctionne sans rien configurer, et aucun renseignement médical n’est envoyé par texto.',
    en: 'Sends the patient form link by text message. Optional: copy and paste works with zero setup, and no medical info is ever sent by text.',
  },
  'overview-email': {
    fr: 'Ouvre un brouillon prêt à envoyer dans votre propre messagerie (Outlook, Gmail ou messagerie locale). Optionnel : aucun courriel patient ne passe par nos serveurs.',
    en: 'Opens a ready draft in your own inbox (Outlook, Gmail, or desktop email app). Optional: patient emails never pass through our servers.',
  },
  'why-local': {
    fr: 'Pharmasoins reste gratuit et libre, mais ne peut pas héberger de base centrale de dossiers patients : la Loi 25, la LRSSS et la hausse des cyberattaques exigent que chaque pharmacie garde ses dossiers sous son propre contrôle.',
    en: 'Pharmasoins stays free and open source, and cannot host a central patient database: Quebec Law 25, LRSSS, and rising cyber risks require each pharmacy to keep records under its own control.',
  },
  'qr-relay': {
    fr: 'Vos dossiers enregistrés restent toujours dans votre dossier local. Seule l’affiche QR en salle d’attente utilise par défaut un espace de réception temporaire chiffré (illisible pour nous, supprimé à la réception ou après 24 h). Cochez le mode hors ligne strict à l’étape 3 pour qu’il n’y ait aucun passage en ligne.',
    en: 'Your saved files always stay in your local folder. Only the waiting-room QR poster uses an optional temporary encrypted drop box (unreadable by us, deleted on pickup or after 24 h). Turn on strict offline mode in step 3 for zero online transit.',
  },
  'cql-what': {
    fr: 'Canada Quant Labs est une entreprise canadienne (Colombie-Britannique) qui offre un accès IA sans conservation des données. Votre pharmacie signe son entente directement avec elle — Pharmasoins ne voit jamais vos échanges.',
    en: 'Canada Quant Labs is a Canadian company (British Columbia) offering zero-retention AI access. Your pharmacy signs its agreement directly with them — Pharmasoins never sees your prompts.',
  },
  'local-ai-what': {
    fr: 'Exécute l’IA directement sur l’ordinateur de la pharmacie (Ollama ou LM Studio). Aucune donnée ne quitte le réseau local et aucune connexion Internet externe n’est requise.',
    en: 'Runs AI directly on the pharmacy computer (Ollama or LM Studio). No data leaves your local network and no external internet connection is required.',
  },
  'strict-offline': {
    fr: 'Désactive même l’espace de réception temporaire de l’affiche QR en salle d’attente : les patients vous montrent un code QR hors ligne à scanner au comptoir, pour qu’il n’y ait aucun passage sur nos serveurs.',
    en: 'Turns off even the temporary encrypted drop box for the waiting-room QR poster: patients show an offline QR code scanned at the counter, for zero transit through our servers.',
  },
  'law25-resp': {
    fr: 'La pharmacie demeure responsable de son dossier partagé local, de ses sauvegardes, de ses accès d’équipe et des ententes directes signées avec ses fournisseurs externes (ex. CQL Canada ou service SMS choisi). Pharmasoins n’est pas certifié par Santé Québec.',
    en: 'Your pharmacy remains responsible for its shared local folder, backups, team access, and direct agreements signed with external providers (e.g., CQL Canada or your chosen SMS service). Pharmasoins is not certified by Santé Québec.',
  },
  'ai-cql-privacy': {
    fr: 'Avant chaque envoi, les identifiants restent sur votre poste, l’âge est arrondi par tranches de 5 ans et un filtre automatique nettoie le texte. Révisez toujours le texte libre. Les captures d’écran ne sont pas nettoyées automatiquement.',
    en: 'Before each call, direct identifiers stay on your device, age is rounded to a 5-year band, and a client filter scrubs the text. Always review free text. Screenshots are not scrubbed automatically.',
  },
  'ai-cql-dpa': {
    fr: 'Contrat autonome à deux parties entre votre pharmacie et Canada Quant Labs Inc. (paiement à l’usage, sans abonnement mensuel obligatoire). Envoyez vos 4 informations section 04 à privacy@cql.ca : CQL retourne un PDF prêt à signer (page 5), sans portail tiers, à archiver dans votre cartable EFVP.',
    en: 'Standalone two-party contract between your pharmacy and Canada Quant Labs Inc. (pay-as-you-go, no monthly minimum). Send your 4 Section 04 items to privacy@cql.ca: CQL replies with a ready-to-sign PDF (Page 5) to archive in your EFVP binder.',
  },
  'ai-cql-pinning': {
    fr: 'Sur app.cql.ca/account/keys#bc-pinning, activez « Pin all models to CQL-owned BC hardware (fail-closed) » et désactivez les outils Web côté serveur (web_search, web_fetch, web_research) sur la clé API. Le bouton Vérifier teste d’abord GET /v1/auth/key (0 jeton) puis les en-têtes CA-BC / cql-hardware.',
    en: 'At app.cql.ca/account/keys#bc-pinning, enable "Pin all models to CQL-owned BC hardware (fail-closed)" and disable per-key web tools (web_search, web_fetch, web_research). Verify checks GET /v1/auth/key first (0 tokens) then live CA-BC / cql-hardware headers.',
  },
  'ai-cql-key': {
    fr: 'Votre clé CQL est chiffrée localement dans votre dossier pharmacie (PharmacyVault) et envoyée directement de votre navigateur à direct.api.cql.ca, jamais à Pharmasoins.',
    en: 'Your CQL key is encrypted locally in PharmacyVault and sent directly from your browser to direct.api.cql.ca, never to Pharmasoins.',
  },
  'ai-local-cors': {
    fr: 'Connexion directe du navigateur vers votre ordinateur ou serveur interne, sans passer par nos serveurs ni par Internet. Avec Ollama, définissez OLLAMA_ORIGINS=https://pharmasoins.ca puis redémarrez-le.',
    en: 'Direct browser connection to your local computer or internal server, with no transit through Pharmasoins or the internet. For Ollama, set OLLAMA_ORIGINS=https://pharmasoins.ca and restart.',
  },
});

function hideInfoTip() {
  const pop = $('info-tip-popover');
  if (pop) pop.hidden = true;
  if (activeInfoTipBtn) {
    activeInfoTipBtn.setAttribute('aria-expanded', 'false');
    activeInfoTipBtn = null;
  }
}

function toggleInfoTip(btn) {
  const pop = $('info-tip-popover');
  if (!btn || !pop) return;
  if (activeInfoTipBtn === btn && !pop.hidden) {
    hideInfoTip();
    return;
  }
  const key = btn.dataset.infoTip || '';
  const entry = INFO_TIPS[key];
  if (!entry) return;
  hideInfoTip();
  const en = isDashEn();
  pop.textContent = en ? entry.en : entry.fr;

  // Keep popover inside an open modal dialog so it renders in the top layer above ::backdrop.
  const hostDialog = btn.closest?.('dialog[open]');
  const desiredParent = hostDialog || document.body;
  if (pop.parentElement !== desiredParent) desiredParent?.appendChild?.(pop);

  pop.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  activeInfoTipBtn = btn;

  const rect = btn.getBoundingClientRect();
  const vw = globalThis.innerWidth || 1280;
  const vh = globalThis.innerHeight || 800;
  const popW = pop.offsetWidth || 300;
  const popH = pop.offsetHeight || 96;
  const left = Math.max(12, Math.min(vw - popW - 12, rect.left + (rect.width / 2) - (popW / 2)));
  const topBelow = rect.bottom + 8;
  const top = (topBelow + popH <= vh - 12) ? topBelow : Math.max(12, rect.top - popH - 8);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function hideDemoReminder() {
  if (demoReminderTimer) {
    globalThis.clearTimeout?.(demoReminderTimer);
    demoReminderTimer = null;
  }
  if ($('demo-reminder-popup')) $('demo-reminder-popup').hidden = true;
}

function scheduleDemoReminderIfNeeded() {
  const popup = $('demo-reminder-popup');
  if (!popup) return;
  if (!hasProductionPharmacyIdentity() || isProductionModeActive()) {
    hideDemoReminder();
    return;
  }
  const local = safeStorage('localStorage');
  if (local?.getItem?.(DEMO_REMINDER_DISMISSED_KEY) === '1') {
    hideDemoReminder();
    return;
  }
  const snoozeUntil = Number(local?.getItem?.(DEMO_REMINDER_SNOOZE_KEY) || 0);
  if (Number.isFinite(snoozeUntil) && Date.now() < snoozeUntil) {
    hideDemoReminder();
    return;
  }
  if (demoReminderTimer || !popup.hidden) return;
  demoReminderTimer = globalThis.setTimeout?.(() => {
    demoReminderTimer = null;
    if (hasProductionPharmacyIdentity() && !isProductionModeActive()) {
      popup.hidden = false;
    }
  }, 90_000) ?? null;
}

function setStatusTone(id, tone = '') {
  const el = $(id);
  if (!el?.classList) return;
  el.classList.remove('is-error', 'is-warn', 'is-ok');
  if (tone === 'error' || tone === 'warn' || tone === 'ok') el.classList.add(`is-${tone}`);
}

function syncWizardFooterButtons() {
  const en = isDashEn();
  const prodActive = isProductionModeActive();
  if ($('production-wizard-prev')) $('production-wizard-prev').disabled = currentWizardStep <= 1;
  if ($('production-wizard-next')) $('production-wizard-next').hidden = currentWizardStep >= 4;
  const doneBtn = $('production-wizard-done');
  if (doneBtn) {
    doneBtn.hidden = currentWizardStep < 4;
    doneBtn.className = prodActive ? 'primary compact-btn' : 'secondary compact-btn';
    doneBtn.textContent = prodActive
      ? (en ? 'Done' : 'Terminer')
      : (en ? 'Close' : 'Fermer');
  }
  if ($('production-wizard-counter')) {
    $('production-wizard-counter').textContent = en ? `Step ${currentWizardStep} / 4` : `Étape ${currentWizardStep} / 4`;
  }
}

function setWizardStep(step) {
  const clamped = Math.max(1, Math.min(4, Number(step) || 1));
  currentWizardStep = clamped;
  hideInfoTip();
  text('production-setup-status', '');
  setStatusTone('production-setup-status', '');
  for (const pane of document.querySelectorAll?.('#production-wizard-dialog .wizard-pane') ?? []) {
    pane.hidden = Number(pane.dataset.wizardStep) !== clamped;
  }
  for (const tab of document.querySelectorAll?.('#production-wizard-dialog .wizard-step-tab') ?? []) {
    const isCur = Number(tab.dataset.wizardGo) === clamped;
    tab.classList?.toggle?.('is-current', isCur);
    tab.setAttribute('aria-selected', String(isCur));
  }
  syncWizardFooterButtons();
}

function closeProductionWizard() {
  hideInfoTip();
  text('production-setup-status', '');
  setStatusTone('production-setup-status', '');
  const dlg = $('production-wizard-dialog');
  if (dlg?.open && typeof dlg.close === 'function') dlg.close();
  else if (dlg) dlg.open = false;
}

async function disconnectRemoteAndSwitchPharmacy(btnEl = null) {
  hideDemoReminder();
  stopIncomingPoll();
  if (btnEl) btnEl.disabled = true;
  try {
    if (typeof clearSelfHostedApiKey === 'function') clearSelfHostedApiKey(safeStorage('sessionStorage'));
    try { safeStorage('sessionStorage')?.removeItem?.(BYOK_SECRETS_SESSION_KEY); } catch { /* storage blocked */ }
    if (activeVault && activeVault.adapter?.kind === 'remote') {
      activeVault.stopSyncLoop();
      await activeVault._syncInFlight?.catch?.(() => null);
      await activeVault.flushPendingWrites?.().catch?.(() => null);
      activeVault.onLock = null;
      activeVault.lock('signout');
    }
    await remoteJsonFetch('/logout', { forgetDevice: true }).catch(() => null);
  } finally {
    vaultModules?.clearActiveVaultSession?.();
    location.assign('/connexion?switch=1' + claimHashSuffix(pending));
  }
}

function hasProductionSafeAi() {
  const cqlByok = getActiveCqlByokConfig();
  return readAiProviderConfig().mode === AI_MODE_DISABLED
    || Boolean(cqlByok && cqlByok.cqlDpaSigned === true)
    || Boolean(getActiveLocalByokConfig())
    || Boolean(getActiveSelfHostedConfig());
}

function getCurrentPharmacyDisplayName() {
  return String(currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || $('profile-name')?.value || '').trim();
}

function hasProductionPharmacyIdentity() {
  if (isActiveVaultTestMode()) return false;
  return Boolean(getCurrentPharmacyDisplayName());
}

function isProductionModeActive() {
  const byok = getByokState();
  return Boolean(byok.productionModeEnabled && hasProductionSafeAi() && hasProductionPharmacyIdentity());
}

function isRealPatientMode() {
  const byok = getByokState();
  return Boolean(isProductionModeActive() || byok.productionModeEnabled);
}

// Strict Zero-Intermediary Invariant: in active/real-patient mode, patient data MUST NEVER
// be transmitted to api.pharmasoins.ca (Pharmasoins public demo relay).
function isPharmasoinsHostedAiBlocked() {
  if (!isRealPatientMode()) return false;
  const resolved = resolveAiApiUrl('/api/ai/assist');
  if (resolved.startsWith('https://api.pharmasoins.ca')) return true;
  const host = String(globalThis.location?.hostname ?? '').trim().toLowerCase();
  return !(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]');
}

function hostedAiBlockedMessage() {
  return isDashEn()
    ? 'Active pharmacy mode: patient data is never sent to api.pharmasoins.ca. Connect your own CQL Canada key (direct.api.cql.ca) or Local AI in Settings.'
    : 'Mode pharmacie actif : aucune donnée patient n’est transmise à api.pharmasoins.ca. Connectez votre propre clé CQL Canada (direct.api.cql.ca) ou une IA locale dans Paramètres.';
}

function getLocalPharmacyProfileAddress() {
  const street = String($('profile-street')?.value || currentPharmacy?.street || '').trim();
  const city = String($('profile-city')?.value || currentPharmacy?.city || '').trim();
  const postal = String($('profile-postal')?.value || currentPharmacy?.postalCode || '').trim();
  const addressParts = [street, [city, postal].filter(Boolean).join(' ')].filter(Boolean);
  return addressParts.join(', ') || String(activeVault?.meta?.pharmacy?.address || '').trim();
}

function prefillCqlHelperFieldsFromProfile() {
  const byok = getByokState();
  const legalEl = $('cql-helper-legal-name');
  if (legalEl && document.activeElement !== legalEl && !legalEl.value.trim()) {
    const name = getCurrentPharmacyDisplayName();
    if (name) legalEl.value = name;
  }
  const addrEl = $('cql-helper-address');
  if (addrEl && document.activeElement !== addrEl && !addrEl.value.trim()) {
    const addr = getLocalPharmacyProfileAddress();
    if (addr) addrEl.value = addr;
  }
  const emailEl = $('cql-helper-account-email');
  if (emailEl && document.activeElement !== emailEl && !emailEl.value.trim()) {
    const email = String($('byok-email-sender')?.value || byok.pharmacySenderEmail || $('profile-email')?.value || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '').trim();
    if (email) emailEl.value = email;
  }
}

function readCqlHelperFields() {
  const byok = getByokState();
  const fallbackName = getCurrentPharmacyDisplayName();
  const fallbackAddress = getLocalPharmacyProfileAddress();
  const fallbackApplicant = String($('profile-applicant')?.value || currentPharmacy?.applicantName || '').trim();
  const fallbackEmail = String($('byok-email-sender')?.value || byok.pharmacySenderEmail || $('profile-email')?.value || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '').trim();
  return {
    legalName: String($('cql-helper-legal-name')?.value || '').trim() || fallbackName,
    registeredAddress: String($('cql-helper-address')?.value || '').trim() || fallbackAddress,
    signatoryNameTitle: String($('cql-helper-signatory')?.value || '').trim() || fallbackApplicant,
    rprpNameEmail: String($('cql-helper-rprp')?.value || '').trim() || fallbackApplicant,
    cqlAccountEmail: String($('cql-helper-account-email')?.value || '').trim() || fallbackEmail,
    pharmacyPhone: String($('profile-phone-input')?.value || currentPharmacy?.phone || activeVault?.meta?.pharmacy?.phone || '').trim(),
  };
}

function buildCurrentPharmacyCqlRequestDraft() {
  const fields = readCqlHelperFields();
  return buildCqlDpaRequestDraft({
    legalName: fields.legalName,
    registeredAddress: fields.registeredAddress,
    signatoryNameTitle: fields.signatoryNameTitle,
    rprpNameEmail: fields.rprpNameEmail,
    cqlAccountEmail: fields.cqlAccountEmail,
    pharmacyPhone: fields.pharmacyPhone,
    locale: dashLang(),
  });
}

function buildCurrentPharmacyCqlOwnerDraft() {
  const fields = readCqlHelperFields();
  return buildCqlOwnerApprovalDraft({
    legalName: fields.legalName,
    registeredAddress: fields.registeredAddress,
    signatoryNameTitle: fields.signatoryNameTitle,
    rprpNameEmail: fields.rprpNameEmail,
    cqlAccountEmail: fields.cqlAccountEmail,
    locale: dashLang(),
  });
}

function openCqlRequestDraft(statusTargetId = 'production-setup-status', mode = '') {
  const en = isDashEn();
  const byok = getByokState();
  const draft = buildCurrentPharmacyCqlRequestDraft();
  const pref = mode || byok.emailClientPref || 'mailto';
  if (pref === 'outlook') {
    globalThis.open?.(draft.outlookWebHref(), '_blank', 'noopener,noreferrer');
    setStatusTone(statusTargetId, 'ok');
    text(statusTargetId, en ? 'Pre-filled CQL request opened in Outlook Web.' : 'Demande d’entente CQL ouverte dans Outlook Web.');
  } else if (pref === 'gmail') {
    globalThis.open?.(draft.gmailHref(), '_blank', 'noopener,noreferrer');
    setStatusTone(statusTargetId, 'ok');
    text(statusTargetId, en ? 'Pre-filled CQL request opened in Gmail.' : 'Demande d’entente CQL ouverte dans Gmail.');
  } else if (pref === 'copy') {
    setStatusTone(statusTargetId, 'ok');
    void copyText(draft.fullText, statusTargetId, en ? 'Pre-filled CQL request copied.' : 'Demande d’entente CQL copiée.');
  } else {
    globalThis.location.href = draft.mailtoHref();
    setStatusTone(statusTargetId, 'ok');
    text(statusTargetId, en ? 'Pre-filled CQL request opened in your email app.' : 'Demande d’entente CQL ouverte dans votre messagerie.');
  }
}

function openCqlOwnerDraft(statusTargetId = 'byok-cql-status', mode = 'mailto') {
  const en = isDashEn();
  const draft = buildCurrentPharmacyCqlOwnerDraft();
  if (mode === 'gmail') {
    globalThis.open?.(draft.gmailHref(), '_blank', 'noopener,noreferrer');
    setStatusTone(statusTargetId, 'ok');
    text(statusTargetId, en ? 'Owner approval email opened in Gmail.' : 'Courriel au propriétaire ouvert dans Gmail.');
  } else if (mode === 'copy') {
    setStatusTone(statusTargetId, 'ok');
    void copyText(draft.fullText, statusTargetId, en ? 'Owner approval email copied.' : 'Courriel au propriétaire copié.');
  } else {
    globalThis.location.href = draft.mailtoHref();
    setStatusTone(statusTargetId, 'ok');
    text(statusTargetId, en ? 'Owner approval email opened in your email app.' : 'Courriel au propriétaire ouvert dans votre messagerie.');
  }
}

function renderWizardAiChoice(choice) {
  const valid = choice === 'off' || choice === 'cql' || choice === 'local' ? choice : '';
  wizardAiDraftChoice = valid || null;
  for (const [key, id] of [['off', 'wiz-ai-choice-off'], ['cql', 'wiz-ai-choice-cql'], ['local', 'wiz-ai-choice-local']]) {
    const active = valid === key;
    $(id)?.setAttribute('aria-checked', String(active));
    $(id)?.classList?.toggle?.('is-selected', active);
  }
  if ($('wiz-ai-off-panel')) $('wiz-ai-off-panel').hidden = valid !== 'off';
  if ($('wiz-ai-cql-panel')) $('wiz-ai-cql-panel').hidden = valid !== 'cql';
  if ($('wiz-ai-local-panel')) $('wiz-ai-local-panel').hidden = valid !== 'local';
}

function renderWizardSmsCreds(providerRaw) {
  const en = isDashEn();
  const provider = SMS_BYOK_PROVIDERS.includes(providerRaw) ? providerRaw : 'none';
  if ($('wiz-sms-none-hint')) $('wiz-sms-none-hint').hidden = provider !== 'none';
  if ($('wiz-sms-cred-wrap')) $('wiz-sms-cred-wrap').hidden = provider === 'none';
  if ($('wiz-sms-username-wrap')) $('wiz-sms-username-wrap').hidden = !(provider === 'clicksend' || provider === 'voipms');
  if ($('wiz-sms-username-label')) {
    $('wiz-sms-username-label').textContent = provider === 'voipms'
      ? (en ? 'VoIP.ms email' : 'Courriel VoIP.ms')
      : (en ? 'ClickSend username' : 'Identifiant ClickSend');
  }
  if ($('wiz-sms-from-wrap')) $('wiz-sms-from-wrap').hidden = provider === 'none';
  if ($('wiz-sms-from-label')) {
    $('wiz-sms-from-label').textContent = (provider === 'telnyx' || provider === 'voipms')
      ? (en ? 'Canadian phone number *' : 'Numéro canadien *')
      : (en ? 'Number / sender (optional)' : 'Numéro (optionnel)');
  }
  if ($('wiz-sms-key-label')) {
    $('wiz-sms-key-label').textContent = provider === 'voipms'
      ? (en ? 'VoIP.ms access password' : 'Mot de passe d’accès VoIP.ms')
      : (en ? 'Access key' : 'Clé d’accès');
  }
}

function openProductionSetupCard() {
  hideDemoReminder();
  text('production-setup-status', '');
  setStatusTone('production-setup-status', '');
  const mode = readAiProviderConfig().mode;
  const cqlByok = getActiveCqlByokConfig();
  const localCfg = getActiveSelfHostedConfig() || getActiveLocalByokConfig();
  wizardAiDraftChoice = mode === AI_MODE_DISABLED ? 'off' : (cqlByok ? 'cql' : (localCfg ? 'local' : null));
  const byok = getByokState();
  if ($('wiz-pharmacy-name')) $('wiz-pharmacy-name').value = getCurrentPharmacyDisplayName();
  if ($('wiz-cql-key')) $('wiz-cql-key').value = byok.cqlApiKey || '';
  if ($('wiz-cql-dpa-signed')) $('wiz-cql-dpa-signed').checked = byok.cqlDpaSigned === true;
  const aiCfg = readAiProviderConfig();
  if ($('wiz-local-url')) $('wiz-local-url').value = aiCfg.baseUrl || byok.localEndpoint || LOCAL_BYOK_DEFAULT_ENDPOINT;
  if ($('wiz-local-model')) $('wiz-local-model').value = aiCfg.model || byok.localModel || '';
  if ($('wiz-email-client')) $('wiz-email-client').value = byok.emailClientPref || 'mailto';
  if ($('wiz-email-sender')) $('wiz-email-sender').value = byok.pharmacySenderEmail || currentPharmacy?.email || '';
  const smsProv = byok.smsProvider || (byok.telnyxEnabled ? 'telnyx' : 'none');
  if ($('wiz-sms-provider')) $('wiz-sms-provider').value = smsProv;
  if ($('wiz-sms-username')) $('wiz-sms-username').value = byok.smsUsername || '';
  if ($('wiz-sms-key')) $('wiz-sms-key').value = smsProv === 'telnyx' ? (byok.telnyxApiKey || byok.smsApiKey || '') : (byok.smsApiKey || '');
  if ($('wiz-sms-from')) $('wiz-sms-from').value = smsProv === 'telnyx' ? (byok.telnyxFromNumber || byok.smsFromNumber || '') : (byok.smsFromNumber || '');
  renderWizardAiChoice(wizardAiDraftChoice);
  renderWizardSmsCreds(smsProv);
  syncProductionSetupUi();
  const vaultOk = hasProductionPharmacyIdentity();
  const aiOk = hasProductionSafeAi();
  const lawOk = getByokState().productionLawAck === true;
  const startStep = !vaultOk ? 1 : (!aiOk ? 2 : (!lawOk ? 4 : 1));
  setWizardStep(startStep);
  const dlg = $('production-wizard-dialog');
  if (dlg && !dlg.open) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.open = true;
  }
}

function jumpToSettingsTarget(tabName, detailsId = '', focusId = '') {
  closeProductionWizard();
  panel('settings');
  setSettingsTab(tabName);
  if (detailsId && $(detailsId)) {
    $(detailsId).open = true;
  }
  const target = (detailsId && $(detailsId)) || (focusId && $(focusId));
  target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  if (focusId) $(focusId)?.focus?.();
}

function syncProductionSetupUi() {
  const bar = $('production-setup-card');
  const en = isDashEn();
  const mode = readAiProviderConfig().mode;
  const localByok = getActiveLocalByokConfig();
  const cqlByok = getActiveCqlByokConfig();
  const selfHosted = getActiveSelfHostedConfig();
  const byok = getByokState();
  const activeSms = getActiveSmsByokConfig();

  const vaultOk = hasProductionPharmacyIdentity();
  const inTestMode = isActiveVaultTestMode();
  const aiOk = hasProductionSafeAi();
  const lawAckChecked = byok.productionLawAck === true;
  const bilateralState = activeVault && !activeVault.locked ? activeVault.getArt77Mandate?.() : null;
  const bilateralSigned = !activeVault || activeVault.locked || Boolean(bilateralState?.acceptedCurrent);
  const lawOk = lawAckChecked && bilateralSigned;
  const readyCount = [vaultOk, aiOk, lawOk].filter(Boolean).length;
  const prodActive = Boolean(byok.productionModeEnabled && vaultOk && aiOk);
  lastProductionModeActive = prodActive;

  bar?.classList?.toggle?.('is-active', prodActive);
  if ($('production-setup-title')) {
    $('production-setup-title').textContent = prodActive
      ? (en ? 'Pharmacy mode is active for real patients' : 'Mode pharmacie actif pour vos patients')
      : (en ? 'Switch to pharmacy mode (real patients) in 2 minutes' : 'Passez en mode pharmacie (patients réels) en 2 minutes');
  }
  if ($('production-wizard-open-btn')) {
    $('production-wizard-open-btn').textContent = prodActive
      ? (en ? 'Review setup' : 'Revoir l’assistant')
      : (en ? 'Launch setup →' : 'Lancer l’assistant →');
    $('production-wizard-open-btn').className = prodActive ? 'secondary compact-btn' : 'primary compact-btn';
  }
  if ($('prod-bar-print-btn')) {
    $('prod-bar-print-btn').hidden = !prodActive;
  }

  const badge = $('production-setup-badge');
  if (badge) {
    if (prodActive) {
      badge.textContent = en ? 'Pharmacy mode active' : 'Mode pharmacie actif';
      badge.className = 'production-setup-badge is-active';
    } else if (readyCount === 3) {
      badge.textContent = en ? '3 / 3 ready' : '3 / 3 prêts';
      badge.className = 'production-setup-badge is-ready';
    } else {
      badge.textContent = en ? `${readyCount} / 3 · Demo mode` : `${readyCount} / 3 · Mode démo`;
      badge.className = 'production-setup-badge is-demo';
    }
  }

  // Stepper completion indicators.
  const emailConfigured = Boolean(byok.pharmacySenderEmail) || Boolean(byok.emailClientPref && byok.emailClientPref !== 'mailto');
  const optionsConfigured = Boolean(activeSms) || emailConfigured;
  const stepDoneMap = { 1: vaultOk, 2: aiOk, 3: optionsConfigured, 4: prodActive || lawOk };
  for (const tab of document.querySelectorAll?.('#production-wizard-dialog .wizard-step-tab') ?? []) {
    const sNum = Number(tab.dataset.wizardGo);
    const done = Boolean(stepDoneMap[sNum]);
    tab.classList?.toggle?.('is-complete', done);
    const dot = tab.querySelector?.('.wizard-step-dot');
    if (dot) dot.textContent = done ? '✓' : String(sNum);
  }
  $('wizard-ready-vault')?.classList?.toggle?.('is-done', vaultOk);
  $('wizard-ready-ai')?.classList?.toggle?.('is-done', aiOk);
  $('wizard-ready-law')?.classList?.toggle?.('is-done', lawOk);
  syncWizardFooterButtons();

  // Step 1: Local folder & pharmacy identity.
  const stepVault = $('prod-step-vault');
  const stepVaultBadge = $('prod-step-vault-badge');
  const stepVaultDetail = $('prod-step-vault-detail');
  stepVault?.classList?.toggle?.('is-done', vaultOk);
  if ($('wiz-test-migrate-box')) $('wiz-test-migrate-box').hidden = !inTestMode;
  if (stepVaultBadge) {
    stepVaultBadge.textContent = vaultOk ? (en ? 'Ready' : 'Prêt') : (en ? 'Required' : 'À faire');
    stepVaultBadge.className = `production-step-pill ${vaultOk ? 'is-done' : 'is-pending'}`;
  }
  const pharmacyName = getCurrentPharmacyDisplayName();
  if ($('wiz-pharmacy-name') && document.activeElement !== $('wiz-pharmacy-name') && !$('wiz-pharmacy-name').value.trim() && pharmacyName) {
    $('wiz-pharmacy-name').value = pharmacyName;
  }
  if (stepVaultDetail) {
    if (inTestMode) {
      stepVaultDetail.textContent = en
        ? 'You are in browser test mode. Transfer your records to your pharmacy folder above (zero data loss).'
        : 'Vous êtes en mode test navigateur. Transférez vos dossiers ci-dessus vers votre dossier pharmacie (aucune perte).';
    } else if (vaultOk) {
      stepVaultDetail.textContent = en
        ? `Ready for ${pharmacyName} — files stay locally in your shared folder.`
        : `Prêt pour ${pharmacyName} — vos dossiers restent localement dans votre dossier partagé.`;
    } else {
      stepVaultDetail.textContent = en
        ? 'Enter your pharmacy name below and click Save.'
        : 'Indiquez le nom de votre pharmacie ci-dessous puis cliquez sur Enregistrer.';
    }
  }

  // Step 2: Real-patient AI posture.
  const stepAiBadge = $('prod-step-ai-badge');
  const stepAiDetail = $('prod-step-ai-detail');
  if (stepAiBadge) {
    stepAiBadge.textContent = aiOk ? (en ? 'Ready' : 'Prêt') : (en ? 'Required' : 'Requis');
    stepAiBadge.className = `production-step-pill ${aiOk ? 'is-done' : 'is-pending'}`;
  }
  if (stepAiDetail) {
    if (mode === AI_MODE_DISABLED) {
      stepAiDetail.textContent = en
        ? 'External AI is disabled — local clinical protocols run offline only.'
        : 'IA externe désactivée — protocoles cliniques locaux hors ligne seulement.';
    } else if (cqlByok && cqlByok.cqlDpaSigned) {
      stepAiDetail.textContent = en
        ? 'Direct CQL Canada pharmacy account active and agreement confirmed.'
        : 'Compte pharmacie CQL Canada actif et entente confirmée.';
    } else if (cqlByok && !cqlByok.cqlDpaSigned) {
      stepAiDetail.textContent = en
        ? 'Required: send the CQL agreement request and check confirmation below.'
        : 'Requis : envoyez la demande d’entente CQL et cochez la confirmation ci-dessous.';
    } else if (localByok) {
      stepAiDetail.textContent = en
        ? 'Local AI on this computer active — stays 100% offline.'
        : 'IA locale sur cet ordinateur active — 100 % hors ligne.';
    } else if (selfHosted) {
      stepAiDetail.textContent = en
        ? 'Private local server active — no Pharmasoins relay.'
        : 'Serveur privé local actif — aucun relais par Pharmasoins.';
    } else {
      stepAiDetail.textContent = en
        ? 'Choose an option below — everything is configured right here.'
        : 'Choisissez une option ci-dessous — tout se règle ici sans quitter l’assistant.';
    }
  }
  if ($('wiz-cql-dpa-signed') && document.activeElement !== $('wiz-cql-dpa-signed')) {
    $('wiz-cql-dpa-signed').checked = byok.cqlDpaSigned === true;
  }
  if ($('byok-cql-dpa-signed') && document.activeElement !== $('byok-cql-dpa-signed')) {
    $('byok-cql-dpa-signed').checked = byok.cqlDpaSigned === true;
  }

  // Step 4: Law 25 / LRSSS local governance acknowledgement.
  const stepLaw = $('prod-step-law');
  const stepLawBadge = $('prod-step-law-badge');
  const lawCheck = $('prod-law-ack-check');
  stepLaw?.classList?.toggle?.('is-done', lawOk);
  if (lawCheck) lawCheck.checked = lawOk;
  if (stepLawBadge) {
    stepLawBadge.textContent = lawOk ? (en ? 'Ready' : 'Prêt') : (en ? 'Required' : 'Requis');
    stepLawBadge.className = `production-step-pill ${lawOk ? 'is-done' : 'is-pending'}`;
  }

  // Step 3: Optional features summary.
  const emailPref = EMAIL_PREF_LABELS[byok.emailClientPref] || EMAIL_PREF_LABELS.mailto;
  const emailBadge = $('prod-opt-email-badge');
  if (emailBadge) {
    emailBadge.textContent = emailConfigured ? (en ? 'Configured' : 'Configuré') : (en ? 'Optional' : 'Facultatif');
    emailBadge.className = `production-step-pill ${emailConfigured ? 'is-done' : 'is-opt'}`;
  }
  if ($('prod-opt-email-status')) {
    $('prod-opt-email-status').textContent = en
      ? `${emailPref.en} ready.`
      : `${emailPref.fr} prête.`;
  }
  const smsBadge = $('prod-opt-sms-badge');
  if (smsBadge) {
    smsBadge.textContent = activeSms ? (en ? 'Configured' : 'Configuré') : (en ? 'Optional' : 'Facultatif');
    smsBadge.className = `production-step-pill ${activeSms ? 'is-done' : 'is-opt'}`;
  }
  if ($('prod-opt-sms-status')) {
    const prov = activeSms ? (activeSms.smsProvider || 'telnyx') : 'none';
    const meta = SMS_PROVIDER_LABELS[prov] || SMS_PROVIDER_LABELS.none;
    $('prod-opt-sms-status').textContent = activeSms
      ? (en ? `${meta.en} active.` : `${meta.fr} actif.`)
      : (en ? 'Copy & paste ready — no account needed.' : 'Copier-coller prêt — aucun compte requis.');
  }
  if ($('wiz-email-client') && document.activeElement !== $('wiz-email-client')) {
    $('wiz-email-client').value = byok.emailClientPref || 'mailto';
  }
  if ($('wiz-email-sender') && document.activeElement !== $('wiz-email-sender') && !$('wiz-email-sender').value.trim()) {
    $('wiz-email-sender').value = byok.pharmacySenderEmail || currentPharmacy?.email || '';
  }
  if ($('wiz-sms-provider') && document.activeElement !== $('wiz-sms-provider')) {
    renderWizardSmsCreds($('wiz-sms-provider').value);
  }

  // Step 4 bilateral signature status & activation controls.
  const wizSignBox = $('wiz-bilateral-sign-box');
  if (wizSignBox) {
    wizSignBox.classList?.toggle?.('is-signed', bilateralSigned);
    const rec = bilateralState?.record;
    if ($('wiz-bilateral-status')) {
      if (bilateralSigned && rec) {
        const dStr = String(rec.acceptedAt || '').slice(0, 10);
        const csId = rec.counterSignature?.receiptId ? ` · Reçu Pharmasoins ${rec.counterSignature.receiptId}` : '';
        text('wiz-bilateral-status', en
          ? `Bilateral agreement signed by ${rec.rprpName} on ${dStr}${csId}.`
          : `Entente bilatérale signée par ${rec.rprpName} le ${dStr}${csId}.`);
      } else {
        text('wiz-bilateral-status', en
          ? 'Bilateral agreement (Pharmacy Owner + Pharmasoins): not yet signed. Demo mode with fictional patients needs no signature, but signing is required before going live with real patients.'
          : 'Entente bilatérale (Pharmacie + Pharmasoins) : non encore signée. Le mode démo avec patients fictifs ne requiert pas de signature, mais le pharmacien propriétaire / RPRP et Pharmasoins doivent signer avant de passer aux vrais patients.');
      }
    }
    if ($('wiz-sign-compliance-btn')) {
      $('wiz-sign-compliance-btn').textContent = bilateralSigned
        ? (en ? 'Review or update signature' : 'Revoir ou mettre à jour la signature')
        : (en ? 'Sign bilateral agreement (Pharmacy + Pharmasoins)' : 'Signer l’entente bilatérale (Pharmacie + Pharmasoins)');
      $('wiz-sign-compliance-btn').className = bilateralSigned ? 'secondary compact-btn' : 'primary compact-btn';
    }
  }
  if ($('wizard-step4-title')) {
    $('wizard-step4-title').textContent = prodActive
      ? (en ? 'Pharmacy mode active' : 'Mode pharmacie actif')
      : (en ? 'Ready to activate pharmacy mode' : 'Prêt à activer le mode pharmacie');
  }
  if ($('wizard-step4-keepdata')) {
    $('wizard-step4-keepdata').textContent = prodActive
      ? (en ? 'Your setup is saved and active for your patients.' : 'Votre configuration est enregistrée et active pour vos patients.')
      : (en ? 'Records you already entered are fully preserved.' : 'Vos dossiers déjà saisis sont intégralement conservés.');
  }
  const activateBtn = $('production-activate-btn');
  const deactivateBtn = $('production-deactivate-btn');
  if (activateBtn) {
    activateBtn.disabled = !(vaultOk && aiOk && lawOk);
    activateBtn.hidden = prodActive;
  }
  if (deactivateBtn) {
    deactivateBtn.hidden = !prodActive;
  }
  syncWizardFooterButtons();
  scheduleDemoReminderIfNeeded();
}

function printProductionComplianceSheet() {
  const en = isDashEn();
  const host = $('patient-qr-print-sheet');
  if (!host) {
    globalThis.print?.();
    return;
  }
  const byok = getByokState();
  const mode = readAiProviderConfig().mode;
  const activeSms = getActiveSmsByokConfig();
  const emailPref = EMAIL_PREF_LABELS[byok.emailClientPref] || EMAIL_PREF_LABELS.mailto;
  const pharmacyName = getCurrentPharmacyDisplayName() || (en ? 'Pharmacy' : 'Pharmacie');
  const pharmacistName = String($('profile-applicant')?.value || currentPharmacy?.applicantName || '').trim();
  const aiLabel = mode === AI_MODE_DISABLED
    ? (en ? 'External AI disabled (offline local protocols)' : 'IA externe désactivée (protocoles locaux hors ligne)')
    : getActiveCqlByokConfig()
      ? (en ? 'Direct CQL Canada pharmacy account' : 'Compte pharmacie CQL Canada direct')
      : getActiveLocalByokConfig()
        ? (en ? 'Local AI on this computer (offline)' : 'IA locale sur cet ordinateur (hors ligne)')
        : getActiveSelfHostedConfig()
          ? (en ? 'Private local server' : 'Serveur privé local')
          : (en ? 'Demo mode (de-identified only — not for real patients)' : 'Mode démo (sans nom de patient — non destiné aux vrais patients)');
  const smsLabel = activeSms
    ? (SMS_PROVIDER_LABELS[activeSms.smsProvider || 'telnyx']?.[en ? 'en' : 'fr'] || activeSms.smsProvider)
    : (en ? 'Copy & paste (no account)' : 'Copier-coller (sans compte)');
  const offlineOnly = activeVault ? !activeVault.isOnlineRelayAllowed?.() : false;

  const sheet = el('article', 'patient-qr-sheet-card art77-receipt-sheet');
  sheet.append(
    el('p', 'patient-qr-sheet-brand', en ? 'Pharmasoins — Pharmacy Go-Live & Privacy Checklist' : 'Pharmasoins — Fiche de mise en service et confidentialité'),
    el('h1', 'patient-qr-sheet-title', pharmacyName),
  );
  const metaBox = el('div', 'art77-receipt-meta');
  metaBox.append(
    el('p', '', en
      ? `Status: ${isProductionModeActive() ? `Pharmacy mode active (${byok.productionModeActivatedAt || '—'})` : 'Demo mode (setup pending)'}`
      : `Statut : ${isProductionModeActive() ? `Mode pharmacie actif (${byok.productionModeActivatedAt || '—'})` : 'Mode démo (activation en attente)'}`),
    el('p', '', en ? `Pharmacist / Privacy lead: ${pharmacistName || '—'}` : `Pharmacien / responsable : ${pharmacistName || '—'}`),
    el('p', '', en ? `Local saved files: Shared pharmacy folder (encrypted locally, never on Pharmasoins servers)` : `Dossiers enregistrés : Dossier partagé de la pharmacie (chiffrés localement, jamais sur nos serveurs)`),
    el('p', '', en ? `Waiting-room QR poster: ${offlineOnly ? 'Strict offline mode (zero online relay)' : 'Temporary relay encrypted client-side for the pharmacy (deleted on pickup, max 24 h)'}` : `Affiche QR salle d’attente : ${offlineOnly ? 'Mode hors ligne strict (zéro relais en ligne)' : 'Relais temporaire chiffré sur l’appareil avant l’envoi vers la pharmacie (supprimé à la réception, max. 24 h)'}`),
    el('p', '', en ? `Clinical AI: ${aiLabel}` : `IA clinique : ${aiLabel}`),
    el('p', '', en ? `Patient SMS (optional): ${smsLabel}` : `SMS patient (facultatif) : ${smsLabel}`),
    el('p', '', en ? `Pharmacy email (optional): ${emailPref.en}` : `Courriel pharmacie (facultatif) : ${emailPref.fr}`),
  );
  const listTitle = el('h2', '', en ? 'Direct agreements & legal reminders (Quebec Law 25 / LRSSS)' : 'Ententes directes et rappels légaux (Loi 25 / LRSSS)');
  const list = el('ol', 'art77-receipt-clauses');
  const items = en
    ? [
        'Pharmasoins is free open-source software provided as-is, without warranty, and not certified by Santé Québec.',
        'Pharmasoins operates no central patient database; the pharmacy remains responsible for its local shared folder, backups, access controls, and privacy assessment.',
        'If using CQL Canada, execute a direct privacy agreement with Canada Quant Labs Inc. (privacy@cql.ca / paul@cql.ca) confirming British Columbia hosting and zero data retention.',
        'If using an optional SMS provider (Pingram CA, ClickSend, VoIP.ms, Telnyx), execute a direct agreement and never include patient names, RAMQ numbers, diagnoses, or medications in SMS messages.',
        'Clinical safety reminders: always keep emergency 911 and Info-Santé 811 guidance visible to patients.',
      ]
    : [
        'Pharmasoins est un logiciel libre gratuit fourni tel quel, sans garantie, et n’est pas certifié par Santé Québec.',
        'Pharmasoins n’exploite aucune base centrale de dossiers patients ; la pharmacie demeure responsable de son dossier partagé local, de ses sauvegardes, de ses accès et de son évaluation de confidentialité.',
        'Si vous utilisez CQL Canada, signez une entente directe avec Canada Quant Labs Inc. (privacy@cql.ca / paul@cql.ca) confirmant l’hébergement en Colombie-Britannique et l’absence de conservation.',
        'Si vous utilisez un service SMS facultatif (Pingram CA, ClickSend, VoIP.ms, Telnyx), signez une entente directe et n’incluez jamais de nom, RAMQ, diagnostic ni médicament dans un texto.',
        'Rappel de sécurité : conservez toujours les avis d’urgence 911 et Info-Santé 811 visibles pour les patients.',
      ];
  for (const item of items) list.append(el('li', '', item));
  const signLine = el('p', 'small', en ? 'Signature (Pharmacist / Privacy lead): __________________________    Date: _______________' : 'Signature (Pharmacien / responsable) : __________________________    Date : _______________');
  sheet.append(metaBox, listTitle, list, signLine);
  host.dataset.qrPrintFormat = 'letter';
  if (document.body?.dataset) document.body.dataset.qrPrintFormat = 'letter';
  host.replaceChildren(sheet);
  host.hidden = false;
  document.body?.classList?.add('print-patient-qr');
  const cleanup = () => {
    globalThis.removeEventListener?.('afterprint', cleanup);
    document.body?.classList?.remove('print-patient-qr');
    host.hidden = true;
    host.replaceChildren();
  };
  globalThis.addEventListener?.('afterprint', cleanup);
  globalThis.setTimeout?.(cleanup, 60_000);
  globalThis.print?.();
}

function syncSettingsOverviewStrip() {
  const en = isDashEn();
  const mode = readAiProviderConfig().mode;
  const localByok = getActiveLocalByokConfig();
  const cqlByok = getActiveCqlByokConfig();
  const byok = getByokState();
  const activeSms = getActiveSmsByokConfig();

  const aiTile = $('settings-tile-ai');
  const aiCard = $('settings-overview-ai');
  const aiStatus = $('settings-overview-ai-status');
  const aiTitle = $('settings-overview-ai-title');
  if (aiCard) {
    let statusLabel = en ? 'Demo mode' : 'Mode démo';
    let tileState = 'warn';
    if (mode === AI_MODE_DISABLED) {
      statusLabel = en ? 'No external AI' : 'Sans IA externe';
      tileState = 'ready';
    } else if (mode === AI_MODE_SELF_HOSTED) {
      statusLabel = en ? 'Local server' : 'Serveur local';
      tileState = 'ready';
    } else if (localByok) {
      statusLabel = en ? 'Local AI' : 'IA locale';
      tileState = 'ready';
    } else if (cqlByok && cqlByok.cqlDpaSigned) {
      statusLabel = en ? 'CQL Canada' : 'CQL Canada';
      tileState = 'ready';
    } else if (cqlByok) {
      statusLabel = en ? 'CQL (agreement req.)' : 'CQL (entente req.)';
      tileState = 'warn';
    }
    if (aiTitle) aiTitle.textContent = en ? 'Clinical AI' : 'IA clinique';
    if (aiStatus) aiStatus.textContent = statusLabel;
    if (aiTile) aiTile.dataset.status = tileState;
    aiCard.classList?.toggle?.('is-configured', tileState === 'ready');
  }

  const smsTile = $('settings-tile-sms');
  const smsCard = $('settings-overview-sms');
  const smsStatus = $('settings-overview-sms-status');
  const smsTitle = $('settings-overview-sms-title');
  if (smsCard) {
    const prov = activeSms ? (activeSms.smsProvider || 'telnyx') : 'none';
    const meta = SMS_PROVIDER_LABELS[prov] || SMS_PROVIDER_LABELS.none;
    if (smsTitle) smsTitle.textContent = 'SMS';
    if (smsStatus) smsStatus.textContent = en ? meta.en : meta.fr;
    if (smsTile) smsTile.dataset.status = activeSms ? 'ready' : 'neutral';
    smsCard.classList?.toggle?.('is-configured', Boolean(activeSms));
  }

  const emailTile = $('settings-tile-email');
  const emailCard = $('settings-overview-email');
  const emailStatus = $('settings-overview-email-status');
  const emailTitle = $('settings-overview-email-title');
  if (emailCard) {
    const prefMeta = EMAIL_PREF_LABELS[byok.emailClientPref] || EMAIL_PREF_LABELS.mailto;
    const configured = Boolean(byok.pharmacySenderEmail) || byok.emailClientPref !== 'mailto';
    if (emailTitle) emailTitle.textContent = en ? 'Email' : 'Courriel';
    if (emailStatus) emailStatus.textContent = en ? prefMeta.en : prefMeta.fr;
    if (emailTile) emailTile.dataset.status = configured ? 'ready' : 'neutral';
    emailCard.classList?.toggle?.('is-configured', configured);
  }
}

function syncWorkspaceModeBadge() {
  const en = isDashEn();
  const mode = readAiProviderConfig().mode;
  const localByok = getActiveLocalByokConfig();
  const cqlByok = getActiveCqlByokConfig();
  const activeSms = getActiveSmsByokConfig();
  const strictOffline = Boolean(activeVault?.kiosk?.offlineOnly);
  const prodActive = isProductionModeActive();
  const badge = $('workspace-mode-badge');
  const publicBanner = $('public-mode-pii-banner');
  let state = 'public';
  let label = en ? 'Demo' : 'Démo';
  const smsProviderLabel = activeSms
    ? (SMS_PROVIDER_LABELS[activeSms.smsProvider || 'telnyx']?.[en ? 'en' : 'fr'] || activeSms.smsProvider)
    : '';
  let postureDetail = '';
  if (prodActive) {
    label = en ? 'Live' : 'Actif';
    if (cqlByok) {
      state = 'byok';
      postureDetail = 'CQL Canada';
    } else if (localByok) {
      state = 'local-byok';
      postureDetail = en ? 'Local AI' : 'IA locale';
    } else if (mode === AI_MODE_SELF_HOSTED) {
      state = 'self-hosted';
      postureDetail = en ? 'Local server' : 'Serveur local';
    } else if (strictOffline) {
      state = 'offline';
      postureDetail = en ? 'Strict offline' : 'Hors ligne strict';
    } else {
      state = 'active';
      postureDetail = en ? 'No external AI' : 'Sans IA externe';
    }
  }
  if (badge) {
    badge.textContent = label;
    badge.className = `workspace-mode-badge is-${state}`;
    badge.dataset.workspaceMode = state;
    const details = [
      postureDetail,
      smsProviderLabel ? `SMS : ${smsProviderLabel}` : '',
    ].filter(Boolean).join(' · ');
    badge.title = prodActive
      ? (en
        ? `Live pharmacy mode${details ? ` (${details})` : ''} — click to review setup and agreements`
        : `Mode pharmacie actif${details ? ` (${details})` : ''} — cliquez pour revoir la configuration et les ententes`)
      : (en ? 'Demo mode — click to launch the setup assistant' : 'Mode démo — cliquez pour ouvrir l’assistant de mise en service');
  }
  if (publicBanner) {
    publicBanner.hidden = hasProductionSafeAi();
  }
  syncProductionSetupUi();
}

function hideCql503Banner() {
  if ($('cql-503-banner')) $('cql-503-banner').hidden = true;
}

function showCql503Banner(message = '') {
  const banner = $('cql-503-banner');
  if (!banner) return;
  if ($('cql-503-banner-text')) {
    $('cql-503-banner-text').textContent = message
      || 'Service IA souverain CQL temporairement indisponible — bascule en mode local. Vos notes restent intactes.';
  }
  banner.hidden = false;
}

function hidePublicPiiGuardBox() {
  pendingPiiGuardAction = null;
  if ($('public-pii-guard-box')) $('public-pii-guard-box').hidden = true;
  if ($('public-pii-guard-text')) $('public-pii-guard-text').textContent = '';
}

function checkPublicModePiiGuard(payload, { onRetry = null, onRedact = null, quiet = false } = {}) {
  if (getActiveLocalByokConfig() || getActiveCqlByokConfig() || getActiveSelfHostedConfig() || isAiDisabled()) {
    return { allowed: true, blocked: false };
  }
  if (publicPiiOverrideOnce) {
    publicPiiOverrideOnce = false;
    hidePublicPiiGuardBox();
    return { allowed: true, blocked: false, overridden: true };
  }
  const scan = scanPublicModePii(payload);
  if (!scan.blocked) {
    hidePublicPiiGuardBox();
    return { allowed: true, blocked: false };
  }
  const msg = formatPublicModePiiSummary(scan, dashLang());
  if (!quiet) {
    pendingPiiGuardAction = { onRetry, onRedact };
    if ($('public-pii-guard-text')) $('public-pii-guard-text').textContent = msg;
    if ($('public-pii-guard-box')) $('public-pii-guard-box').hidden = false;
  }
  lastAiFailureMessage = msg;
  return { allowed: false, blocked: true, scan, message: msg };
}

function cqlByokAiMeta(model, provenance = null) {
  const en = isDashEn();
  return {
    provider: 'cql-byok',
    providerLabel: en ? 'CQL Canada direct (pharmacy account)' : 'CQL Canada direct (compte pharmacie)',
    model,
    modelDisplay: `${model} (CQL Canada · ${provenance?.region || 'CA-BC'})`,
    region: provenance?.region || 'CA-BC',
    capacityClass: provenance?.capacityClass || 'cql-hardware',
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    browserDirect: true,
    cacheIsolated: true,
  };
}

async function runCqlByokJson(task, payload, { signal, maxTokens = 4096 } = {}) {
  const byok = getActiveCqlByokConfig();
  if (!byok) {
    return { ok: false, error: 'CQL_BYOK_NOT_ACTIVE', message: isDashEn() ? 'CQL pharmacy account is inactive.' : 'Compte CQL pharmacie inactif.' };
  }
  const lightTasks = new Set(['translate', 'questions', 'followup']);
  const isLight = lightTasks.has(String(task || '').toLowerCase());
  const reasoningPref = getAiReasoning();
  const useDeep = !isLight && reasoningPref === 'high';
  const model = useDeep ? CQL_BYOK_PINNED_MODELS[1] : CQL_BYOK_PINNED_MODELS[0];
  const reasoningEffort = isLight ? 'off' : (useDeep ? 'low' : (reasoningPref === 'low' ? 'off' : 'low'));
  const temperature = (task === 'translate' || task === 'followup') ? 0.0 : 0.1;
  const result = await callCqlByok({
    config: byok,
    task,
    systemInstruction: buildSelfHostedSystemInstruction(task),
    promptText: JSON.stringify(payload ?? {}),
    model,
    reasoningEffort,
    temperature,
    maxTokens,
    jsonMode: true,
    ...(signal ? { signal } : {}),
  });
  if (result.sovereignUnavailable) {
    showCql503Banner(result.message);
  } else if (result.ok) {
    hideCql503Banner();
  }
  if (!result.ok) {
    return {
      ok: false,
      status: result.status ?? 0,
      error: result.error || 'cql-byok-unavailable',
      sovereignUnavailable: result.sovereignUnavailable === true,
      message: result.message || (isDashEn() ? 'Direct CQL connection unavailable.' : 'Connexion directe CQL indisponible.'),
    };
  }
  const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data : {};
  return {
    ok: true,
    source: 'cql-byok',
    model: result.model || model,
    aiMeta: cqlByokAiMeta(result.model || model, result.provenance),
    data,
    text: typeof data.text === 'string' ? data.text : '',
  };
}

function localByokAiMeta(model) {
  const en = isDashEn();
  return {
    provider: 'local-byok',
    providerLabel: en ? 'Local AI (offline)' : 'IA locale (hors ligne)',
    model,
    modelDisplay: en ? `${model} (Local AI · offline)` : `${model} (IA locale · hors ligne)`,
    region: 'localhost',
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    browserDirect: true,
    localOffline: true,
  };
}

async function runLocalByokJson(task, payload, { signal, maxTokens = 4096 } = {}) {
  const byok = getActiveLocalByokConfig();
  if (!byok) {
    return { ok: false, error: 'LOCAL_BYOK_NOT_ACTIVE', message: isDashEn() ? 'Local AI is inactive.' : 'IA locale inactive.' };
  }
  const result = await callLocalByok({
    config: byok,
    systemInstruction: buildSelfHostedSystemInstruction(task),
    promptText: JSON.stringify(payload ?? {}),
    temperature: 0.1,
    maxTokens,
    jsonMode: true,
    ...(signal ? { signal } : {}),
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.status ?? 0,
      error: result.error || 'local-byok-unavailable',
      message: result.message || 'Appel IA Locale (localhost) indisponible.',
    };
  }
  const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data : {};
  return {
    ok: true,
    source: 'local-byok',
    model: result.model || byok.localModel,
    aiMeta: localByokAiMeta(result.model || byok.localModel),
    data,
    text: typeof data.text === 'string' ? data.text : '',
  };
}

function syncByokSettingsUi({ syncEmailInputs = true, syncSmsInputs = true } = {}) {
  const en = isDashEn();
  const byok = getByokState();
  if ($('byok-cql-enabled')) $('byok-cql-enabled').checked = byok.cqlEnabled;
  if ($('byok-cql-key') && document.activeElement !== $('byok-cql-key')) $('byok-cql-key').value = byok.cqlApiKey;
  if ($('byok-cql-custom-endpoint-toggle')) $('byok-cql-custom-endpoint-toggle').checked = byok.cqlCustomEndpointEnabled;
  const epInput = $('byok-cql-endpoint');
  if (epInput) {
    epInput.readOnly = !byok.cqlCustomEndpointEnabled;
    if (document.activeElement !== epInput) {
      epInput.value = byok.cqlCustomEndpointEnabled ? byok.cqlEndpoint : CQL_BYOK_DEFAULT_ENDPOINT;
    }
  }
  if ($('byok-cql-salt')) {
    if (!byok.cqlClinicCacheSalt) byok.cqlClinicCacheSalt = generateClinicCacheSalt();
    $('byok-cql-salt').value = byok.cqlClinicCacheSalt;
  }
  const cqlBadge = $('byok-cql-summary-badge');
  if (cqlBadge) {
    const active = Boolean(byok.cqlEnabled && byok.cqlApiKey && !byok.localEnabled);
    const needsDpa = active && !byok.cqlDpaSigned;
    cqlBadge.textContent = needsDpa
      ? (en ? 'Agreement req.' : 'Entente requise')
      : active
        ? (en ? 'Active' : 'Actif')
        : (en ? 'Demo mode' : 'Mode démo');
    cqlBadge.className = `ai-route-badge ${active && !needsDpa ? 'is-active' : 'is-standby'}`;
  }
  if ($('byok-cql-dpa-signed') && document.activeElement !== $('byok-cql-dpa-signed')) {
    $('byok-cql-dpa-signed').checked = byok.cqlDpaSigned === true;
  }
  if ($('wiz-cql-dpa-signed') && document.activeElement !== $('wiz-cql-dpa-signed')) {
    $('wiz-cql-dpa-signed').checked = byok.cqlDpaSigned === true;
  }
  if ($('byok-cql-dpa-signed') && byok.cqlDpaSigned) {
    $('byok-cql-dpa-wrap')?.classList?.remove?.('is-attention');
  }
  prefillCqlHelperFieldsFromProfile();

  if ($('byok-telnyx-enabled')) $('byok-telnyx-enabled').checked = byok.telnyxEnabled;
  if ($('byok-telnyx-dpa-ack') && document.activeElement !== $('byok-telnyx-dpa-ack')) {
    $('byok-telnyx-dpa-ack').checked = byok.smsDpaSigned === true;
  }
  if ($('byok-sms-dpa-ack') && document.activeElement !== $('byok-sms-dpa-ack')) {
    $('byok-sms-dpa-ack').checked = byok.smsDpaSigned === true;
  }
  if ($('byok-telnyx-key') && document.activeElement !== $('byok-telnyx-key')) $('byok-telnyx-key').value = byok.telnyxApiKey;
  if ($('byok-telnyx-from') && document.activeElement !== $('byok-telnyx-from')) $('byok-telnyx-from').value = byok.telnyxFromNumber;
  if ($('byok-telnyx-profile-id') && document.activeElement !== $('byok-telnyx-profile-id')) $('byok-telnyx-profile-id').value = byok.telnyxMessagingProfileId;
  if ($('byok-telnyx-relay-url') && document.activeElement !== $('byok-telnyx-relay-url')) $('byok-telnyx-relay-url').value = byok.telnyxRelayUrl;
  const telBadge = $('byok-telnyx-summary-badge');
  if (telBadge) {
    const active = Boolean(byok.smsProvider === 'telnyx' && (byok.telnyxApiKey || byok.smsApiKey) && (byok.telnyxFromNumber || byok.smsFromNumber));
    telBadge.textContent = active
      ? (en ? 'Active' : 'Actif')
      : (en ? 'Disabled' : 'Désactivé');
    telBadge.className = `ai-route-badge ${active ? 'is-active' : 'is-standby'}`;
  }

  const senderEmailFallback = byok.pharmacySenderEmail || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '';
  if (syncEmailInputs && $('byok-email-sender') && document.activeElement !== $('byok-email-sender')) {
    $('byok-email-sender').value = senderEmailFallback;
  }
  if (syncEmailInputs) {
    if ($('byok-email-client') && document.activeElement !== $('byok-email-client')) {
      $('byok-email-client').value = byok.emailClientPref || 'mailto';
    }
    if ($('byok-email-signature') && document.activeElement !== $('byok-email-signature')) {
      $('byok-email-signature').value = byok.emailSignature || '';
    }
  }
  const emailBadge = $('byok-email-summary-badge');
  if (emailBadge) {
    const prefMeta = EMAIL_PREF_LABELS[byok.emailClientPref] || EMAIL_PREF_LABELS.mailto;
    emailBadge.textContent = en ? prefMeta.en : prefMeta.fr;
    emailBadge.className = `ai-route-badge ${(byok.pharmacySenderEmail || byok.emailClientPref !== 'mailto') ? 'is-active' : 'is-standby'}`;
  }

  if (syncSmsInputs) {
    if ($('byok-sms-username') && document.activeElement !== $('byok-sms-username')) {
      $('byok-sms-username').value = byok.smsUsername || '';
    }
    if ($('byok-sms-key') && document.activeElement !== $('byok-sms-key')) {
      $('byok-sms-key').value = byok.smsProvider === 'telnyx' ? '' : (byok.smsApiKey || '');
    }
    if ($('byok-sms-from') && document.activeElement !== $('byok-sms-from')) {
      $('byok-sms-from').value = byok.smsProvider === 'telnyx' ? '' : (byok.smsFromNumber || '');
    }
    if ($('byok-sms-webhook-url') && document.activeElement !== $('byok-sms-webhook-url')) {
      $('byok-sms-webhook-url').value = byok.smsProvider === 'telnyx' ? '' : (byok.smsWebhookUrl || '');
    }
    if ($('byok-sms-webhook-token') && document.activeElement !== $('byok-sms-webhook-token')) {
      $('byok-sms-webhook-token').value = byok.smsWebhookToken || '';
    }
  }
  const activeSms = getActiveSmsByokConfig();
  const smsBadge = $('byok-sms-summary-badge');
  if (smsBadge) {
    const prov = activeSms ? activeSms.smsProvider : 'none';
    const meta = SMS_PROVIDER_LABELS[prov] || SMS_PROVIDER_LABELS.none;
    smsBadge.textContent = activeSms
      ? (en ? `Active · ${meta.en}` : `Actif · ${meta.fr}`)
      : (en ? 'Copy & paste' : 'Copier-coller');
    smsBadge.className = `ai-route-badge ${activeSms ? 'is-active' : 'is-standby'}`;
  }
  const draftToRender = selectedSmsProviderDraft ?? byok.smsProvider ?? 'none';
  renderSmsProviderGuide(draftToRender);
  syncSettingsOverviewStrip();
  syncWorkspaceModeBadge();
}

async function persistByokPatch(patch, { syncEmailInputs = true, syncSmsInputs = true } = {}) {
  const current = getByokState();
  const merged = normalizeByokConfig({ ...current, ...patch });
  if (!merged.cqlClinicCacheSalt) merged.cqlClinicCacheSalt = generateClinicCacheSalt();
  if (activeVault && !activeVault.locked && typeof activeVault.setByokConfig === 'function') {
    await activeVault.setByokConfig(merged);
  }
  saveBrowserByokConfig(merged, safeStorage('localStorage'), safeStorage('sessionStorage'));
  syncByokSettingsUi({ syncEmailInputs, syncSmsInputs });
  updateDirectLinkUi();
  return merged;
}

function getAiReasoning() {
  try {
    const stored = String(globalThis.localStorage?.getItem(AI_REASONING_STORAGE_KEY) ?? '').trim();
    return AI_REASONING_VALUES.includes(stored) ? stored : 'auto';
  } catch {
    return 'auto';
  }
}

function setAiReasoning(value) {
  const next = AI_REASONING_VALUES.includes(value) ? value : 'auto';
  try { globalThis.localStorage?.setItem(AI_REASONING_STORAGE_KEY, next); } catch { /* storage blocked */ }
  return next;
}

// Only the reasoning hint may accompany a request; credentials never leave the browser.
function getAiReasoningHeaders() {
  return { 'x-ps-ai-reasoning': getAiReasoning() };
}

function isAiDisabled() {
  return readAiProviderConfig().mode === AI_MODE_DISABLED;
}

function getActiveSelfHostedConfig() {
  const cfg = readAiProviderConfig();
  if (cfg.mode !== AI_MODE_SELF_HOSTED) return null;
  const baseUrl = normalizeEndpointUrl(cfg.baseUrl);
  const model = String(cfg.model ?? '').trim();
  if (!baseUrl || !model) return null;
  const classification = classifyEndpointTier(baseUrl);
  if (classification === 'blocked') return null;
  if (classification === 'public' && cfg.publicHostDpaConfirmed !== true) return null;
  return { ...cfg, baseUrl, model, classification };
}

function getSelectedAiMode() {
  const selfBtn = $('ai-mode-self-hosted');
  const disabledBtn = $('ai-mode-disabled');
  if ($('ai-mode-cql') || selfBtn || disabledBtn) {
    if (disabledBtn?.getAttribute('aria-checked') === 'true') return AI_MODE_DISABLED;
    return selfBtn?.getAttribute('aria-checked') === 'true' ? AI_MODE_SELF_HOSTED : AI_MODE_MANAGED;
  }
  return readAiProviderConfig().mode;
}

function setAiModeSelection(mode) {
  const isDisabled = mode === AI_MODE_DISABLED;
  const isSelfHosted = !isDisabled && mode === AI_MODE_SELF_HOSTED;
  const isManaged = !isDisabled && !isSelfHosted;
  $('ai-mode-cql')?.setAttribute('aria-checked', String(isManaged));
  $('ai-mode-self-hosted')?.setAttribute('aria-checked', String(isSelfHosted));
  $('ai-mode-disabled')?.setAttribute('aria-checked', String(isDisabled));
  if ($('ai-cql-active-panel')) $('ai-cql-active-panel').hidden = !isManaged;
  if ($('ai-self-hosted-fields')) $('ai-self-hosted-fields').hidden = !isSelfHosted;
  if ($('ai-disabled-panel')) $('ai-disabled-panel').hidden = !isDisabled;
  if ($('ai-routing-grid')) $('ai-routing-grid').hidden = !isManaged;
  if ($('ai-reasoning-field')) $('ai-reasoning-field').hidden = !isManaged;
  if ($('ai-test-btn')) $('ai-test-btn').hidden = isDisabled;
  updateSelfHostedEndpointUi();
  text('ai-settings-message', '');
}
function updateSelfHostedEndpointUi() {
  const en = isDashEn();
  const urlInput = $('ai-self-hosted-url');
  const modelInput = $('ai-self-hosted-model');
  const dpaWrap = $('ai-self-hosted-dpa-wrap');
  const dpaCheck = $('ai-self-hosted-dpa-check');
  const saveBtn = $('ai-save-btn');
  const selfSaveBtn = $('ai-self-hosted-save');
  const badge = $('ai-self-hosted-badge');
  const rawUrl = String(urlInput?.value ?? '').trim();
  const baseUrl = normalizeEndpointUrl(rawUrl);
  const tier = baseUrl ? classifyEndpointTier(baseUrl) : 'blocked';
  if (badge) {
    const map = en ? AI_ENDPOINT_BADGE_LABELS_EN : AI_ENDPOINT_BADGE_LABELS;
    badge.textContent = baseUrl ? (map[tier] ?? (en ? 'Blocked endpoint' : 'Endpoint refusé')) : (en ? 'URL required' : 'URL requise');
    badge.dataset.tier = tier;
  }
  if (dpaWrap) dpaWrap.hidden = tier !== 'public';
  if (saveBtn || selfSaveBtn) {
    const selfHostedSelected = getSelectedAiMode() === AI_MODE_SELF_HOSTED;
    const model = String(modelInput?.value ?? '').trim();
    const dpaOk = tier !== 'public' || Boolean(dpaCheck?.checked);
    const invalid = selfHostedSelected && (!baseUrl || tier === 'blocked' || !dpaOk || !model);
    for (const btn of [saveBtn, selfSaveBtn]) {
      if (!btn) continue;
      btn.disabled = invalid;
      btn.setAttribute('aria-disabled', String(invalid));
    }
  }
}

function renderAiEngineSummary(summaryEl, primaryLabel, suffixText) {
  if (!summaryEl) return;
  const strong = document.createElement('strong');
  strong.textContent = primaryLabel;
  summaryEl.replaceChildren(strong, document.createTextNode(suffixText));
}

function syncAiPrivacyPills({ selfHosted = false, disabled = false } = {}) {
  const en = isDashEn();
  const pillRegion = $('ai-pill-region');
  const pillStateless = $('ai-pill-stateless');
  const pillDepersonalized = $('ai-pill-depersonalized');
  const pillImages = $('ai-pill-images');
  if (pillRegion) {
    pillRegion.textContent = disabled
      ? (en ? 'This computer only' : 'Poste local seulement')
      : selfHosted
        ? (en ? 'Pharmacy server' : 'Serveur de la pharmacie')
        : (en ? 'Canada only (QC → BC)' : 'Canada uniquement (QC → C.-B.)');
    pillRegion.className = 'ai-privacy-pill is-safe';
  }
  if (pillStateless) {
    pillStateless.textContent = disabled
      ? (en ? 'No external AI' : 'Aucune IA externe')
      : selfHosted
        ? (en ? 'Nothing saved · No training' : 'Sans conservation · Aucun entraînement')
        : (en ? 'Nothing saved' : 'Aucune conservation');
    pillStateless.className = 'ai-privacy-pill is-safe';
  }
  if (pillDepersonalized) {
    pillDepersonalized.textContent = en ? 'Identifiers removed before sending' : 'Identifiants retirés avant envoi';
    pillDepersonalized.className = 'ai-privacy-pill is-safe';
  }
  if (pillImages) {
    pillImages.textContent = (disabled || !canAnalyzeCaptureImages())
      ? (en ? 'Photos disabled by default' : 'Photos désactivées par défaut')
      : (en ? 'Photo analysis enabled' : 'Analyse photo activée');
    pillImages.className = 'ai-privacy-pill is-neutral';
  }
}

function canAnalyzeCaptureImages() {
  return Boolean(lastPublicAiStatus?.managedVisionEnabled === true);
}

function syncCapturePrivacyUi() {
  const noteEl = $('pharm-capture-privacy-note');
  if (!noteEl) return;
  const en = isDashEn();
  if (en) {
    const suffix = canAnalyzeCaptureImages()
      ? 'Image analysis enabled (crop confirmation required).'
      : 'Server-side image analysis is disabled by default.';
    noteEl.textContent = `Screenshots are NOT automatically scrubbed — crop or mask all identifiers (name, DOB, RAMQ, address, phone). ${suffix}`;
    return;
  }
  const suffix = canAnalyzeCaptureImages()
    ? 'Analyse d’images activée (confirmation de rognage requise).'
    : 'L’analyse d’images côté serveur est désactivée par défaut.';
  noteEl.textContent = `Les captures d’écran ne sont PAS nettoyées automatiquement — rognez ou masquez tout identifiant (nom, DDN, NAM/RAMQ, adresse, téléphone). ${suffix}`;
}

const AI_SELF_HOSTED_JSON_RULES =
  'Réponds uniquement par un objet JSON valide, sans texte hors JSON ni balise Markdown, en français clinique du Québec. N’inclus aucun identifiant direct (nom, DDN exacte, NAM/RAMQ, adresse, téléphone, courriel) : ils sont déjà retirés et doivent rester sur l’appareil. Utilise la référence naturelle `patientRef` (ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) et ne mentionne jamais d’outils ou de bases de connaissances internes.';

function formatApproxAgeClient(ageBand, en = false) {
  const raw = String(ageBand ?? '').trim().replace(/\s*[-–]\s*/g, '–');
  if (!raw) return '';
  if (/^\d{1,2}–\d{1,3}$/.test(raw) || /^\d{1,2}\+$/.test(raw)) {
    return en ? `${raw} yrs` : `${raw} ans`;
  }
  return en ? raw.replace(/\bans\b/gi, 'yrs') : raw.replace(/\b(?:yrs?|years?)\b/gi, 'ans');
}

function formatNaturalPatientRefClient({ sex = '', ageBand = '', en = false, includeAge = true } = {}) {
  const sx = String(sex ?? '').trim().toLowerCase();
  const isFemale = sx === 'female' || sx === 'f' || sx === 'femme';
  const isMale = sx === 'male' || sx === 'm' || sx === 'h' || sx === 'homme';
  const ageText = includeAge ? formatApproxAgeClient(ageBand, en) : '';
  if (en) {
    const noun = isFemale ? 'Female patient' : (isMale ? 'Male patient' : 'Patient');
    return ageText ? `${noun} (${ageText})` : noun;
  }
  const noun = isFemale ? 'Patiente' : 'Patient';
  return ageText ? `${noun} (${ageText})` : noun;
}

function replaceBracketedPatientTokensClient(value, { sex = '', ageBand = '', en = false } = {}) {
  const raw = String(value ?? '');
  if (!raw) return '';
  const sx = String(sex ?? '').trim().toLowerCase();
  const isFemale = sx === 'female' || sx === 'f' || sx === 'femme';
  const headerRef = formatNaturalPatientRefClient({ sex, ageBand, en, includeAge: true });
  const capNoun = en ? 'Patient' : (isFemale ? 'Patiente' : 'Patient');
  const lowNoun = en ? 'patient' : (isFemale ? 'patiente' : 'patient');
  const TOKEN_RE = /\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi;
  let out = raw.replace(
    /^(.*?(?:—|-|:)\s*)\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\](.*)$/im,
    (_full, before, after) => {
      const hasAgeAlready = Boolean(ageBand) && /\b\d{1,2}\s*[-–]\s*\d{1,3}|\b\d{1,2}\+/.test(after);
      return `${before}${hasAgeAlready ? capNoun : headerRef}${after}`;
    },
  );
  if (!en && isFemale) {
    out = out
      .replace(/\bchez\s+le\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'chez la patiente')
      .replace(/\bdu\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'de la patiente')
      .replace(/\bau\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'à la patiente')
      .replace(/\ble\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, 'la patiente')
      .replace(/\b(?:la|de\s+la|à\s+la|chez\s+la)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi, (m) => m.replace(TOKEN_RE, 'patiente'));
  } else if (!en) {
    out = out.replace(
      /\b(le|la|du|de\s+la|au|à\s+la|chez\s+le|chez\s+la)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi,
      (_, art) => `${art} ${lowNoun}`,
    );
  } else {
    out = out.replace(
      /\b(the|for\s+the|with\s+the|to\s+the)\s+\[\s*(?:patient(?:e)?|nom(?:_patient)?|patient_name)\s*\]/gi,
      (_, art) => `${art} ${lowNoun}`,
    );
  }
  return out.replace(TOKEN_RE, capNoun);
}

function casePatientTokenCtx(caseObj) {
  const id = caseObj?.form?.identity ?? {};
  const ans = caseObj?.form?.answers ?? {};
  let ageBand = '';
  if (id.dob) {
    const yrs = calculateAge(id.dob);
    if (Number.isFinite(yrs)) ageBand = ageToFiveYearBand(yrs);
  }
  let sex = '';
  const rawSex = String(id.sex || ans.sex || '').trim().toLowerCase();
  if (rawSex.startsWith('f')) sex = 'female';
  else if (rawSex.startsWith('m') || rawSex.startsWith('h')) sex = 'male';
  if ((!ageBand || !sex) && id.ramq) {
    const derived = deriveRamq(id.ramq);
    if (derived) {
      if (!ageBand && derived.dob) {
        const yrs = calculateAge(derived.dob);
        if (Number.isFinite(yrs)) ageBand = ageToFiveYearBand(yrs);
      }
      if (!sex && derived.sex) {
        const ds = String(derived.sex).toLowerCase();
        if (ds.startsWith('f')) sex = 'female';
        else if (ds.startsWith('m') || ds.startsWith('h')) sex = 'male';
      }
    }
  }
  return { sex, ageBand, en: isDashEn() };
}

async function fetchMcpKnowledgeForByok(queryInput, { signal } = {}) {
  // Strict Zero-Intermediary & Offline Local AI Invariant:
  // NEVER send real-patient clinical queries to api.pharmasoins.ca in active pharmacy mode
  // or when strict Local AI (localhost Ollama / LM Studio) is active.
  if (isPharmasoinsHostedAiBlocked() || getActiveLocalByokConfig()) return null;
  if (typeof fetch !== 'function' || globalThis.navigator?.onLine === false) return null;
  if (typeof globalThis.location?.protocol === 'string' && !globalThis.location.protocol.startsWith('http')) return null;
  try {
    // Always run direct PII scan (never rely on checkPublicModePiiGuard which bypasses for BYOK).
    const scan = scanPublicModePii(queryInput);
    if (scan?.blocked) return null;
    const resp = await fetchAiWithTimeout('/api/ai/assist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      body: JSON.stringify({
        mode: 'knowledge',
        ...queryInput,
      }),
    }, { timeoutMs: 6000 });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

function buildSelfHostedSystemInstruction(task) {
  const en = isDashEn();
  if (task === 'analyze') {
    return en
      ? `You serve strictly as a clinical documentation assistant for a Quebec community pharmacist (no automated triage, no autonomous diagnosis; every proposal is an editable draft for pharmacist validation). ${AI_SELF_HOSTED_JSON_RULES} Prioritize safetyPriority (red flags, local allergy screening, active recalls, interactions, pregnancy/lactation, pediatrics, CrCl vs eGFR renal tiers, SADMANS) first, keep anecdotal practiceNotes strictly quarantined from official OPQ/INESSS/RAMQ rules, never invent URLs/PMIDs/DINs/lab codes/RAMQ fees, and always include 911 for red flags / critical thresholds and 811 for non-urgent monitoring (plus CAPQ 1-800-463-5060 if pediatric/poisoning). When \`dkgKnowledgeContext\` is provided, anchor \`soapDraft\` assessment and concrete treatment/monitoring plan in those Quebec protocols without inventing absent measurements. Write ALL fields in Canadian clinical English. Expected JSON schema: {"decisionRapide":{"headline":"neutral clinical title","rationale":"concise factual synthesis","attentionPoints":["..."]},"soapDraft":"structured SOAP note with S — Subjectif :, O — Objectif :, A — Analyse :, P — Plan d’intervention :","patientSummary":"plain-language draft for pharmacist review (including 811/911)","claimability":{"status":"potentially-claimable|verify-criteria|non-claimable","law":"PL 67|RAMQ|Hors entente","rule":"e.g. Règle 30","title":"short rule title","rationale":"1-2 short sentences","conditionsToVerify":["criterion 1"],"exclusions":["optional exclusion"]},"relevantCalculators":["..."],"actType":"consultation|adaptation|prolongation|minor-ailment|otc-recommendation|referral|vaccination|other","followUpSuggestion":{"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"note":"..."}}.`
      : `Tu es un assistant documentaire clinique pour un pharmacien communautaire au Québec (aucun triage automatisé, aucun diagnostic autonome ; chaque proposition est une ébauche modifiable à valider par le pharmacien). ${AI_SELF_HOSTED_JSON_RULES} Priorise safetyPriority (drapeaux rouges, allergies, rappels, interactions, grossesse/allaitement, pédiatrie, paliers rénaux ClCr vs DFGe, SADMANS) en premier, garde practiceNotes anecdotiques strictement isolées des règles officielles OPQ/INESSS/RAMQ, n’invente aucune URL/PMID/DIN/code labo/tarif RAMQ ($), et inclus toujours 911 pour tout signal d’alarme/seuil critique et 811 pour la surveillance non urgente (plus CAPQ 1-800-463-5060 si pédiatrie/intoxication). Lorsque \`dkgKnowledgeContext\` est fourni, appuie l’analyse et le plan d’intervention de \`soapDraft\` sur ces protocoles cliniques du Québec pour proposer une conduite thérapeutique et de suivi CONCRÈTE ET PRÉCISE (molécules de 1re/2e intention, posologies usuelles, ajustements rénaux/hépatiques, cibles thérapeutiques, analyses/délais de surveillance, interactions et drapeaux rouges) à valider par le pharmacien, sans jamais inventer de mesures patient absentes. Schéma attendu : {"decisionRapide":{"headline":"titre documentaire neutre","rationale":"synthèse factuelle concise","attentionPoints":["..."]},"soapDraft":"note SOAP structurée avec S — Subjectif :, O — Objectif :, A — Analyse :, P — Plan d’intervention :","patientSummary":"ébauche en langage clair à réviser par le pharmacien (incluant 811/911)","claimability":{"status":"potentially-claimable|verify-criteria|non-claimable","law":"PL 67|RAMQ|Hors entente","rule":"ex. Règle 30","title":"titre court de la règle","rationale":"1 à 2 phrases courtes expliquant la loi applicable et pourquoi l’acte est facturable, à vérifier ou non facturable","conditionsToVerify":["critère 1","critère 2"],"exclusions":["exclusion éventuelle"]},"relevantCalculators":["..."],"actType":"consultation|adaptation|prolongation|minor-ailment|otc-recommendation|referral|vaccination|other","followUpSuggestion":{"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"note":"..."}}. Aucune facturation RAMQ n’est décidée automatiquement : indique clairement le statut (potentially-claimable, verify-criteria ou non-claimable), la loi applicable (PL 67 / RAMQ) et les critères à vérifier.`;
  }
  if (task === 'translate') {
    return `Tu es un traducteur clinique. ${AI_SELF_HOSTED_JSON_RULES} Schéma attendu : {"translatedMotif":"...","subjectiveSummary":"...","translatedDynamicQa":[{"id":"...","question":"...","answer":"..."}],"translatedTexts":{"allergies":"...","intolerances":"...","onset":"...","location":"...","quality":"...","associated":"...","tried":"...","other":"...","product":"...","medsChangedDetails":"...","otcNaturalDetails":"...","smokingAmount":"...","vapingDetails":"...","alcoholDetails":"...","cannabisDetails":"...","otherPharmacyDetails":"..."}}. Conserve les dates cliniques et de voyage (départ, retour, labos, vaccins, début des symptômes), les destinations, les valeurs numériques et les unités, et ne traduis pas les noms de médicaments.`;
  }
  if (task === 'questions') {
    return en
      ? `You prepare focused intake questions for a Quebec community pharmacy. ${AI_SELF_HOSTED_JSON_RULES} Write all questions and labels strictly in the requested locale in the user JSON. Expected schema: {"questions":[{"id":"...","label":"...","type":"yesno|text","options":[{"value":"yes","label":"Yes"},{"value":"no","label":"No"}],"group":"red_flags|clinical","redFlagIf":true,"placeholder":"..."}]}. Max 6 questions, no redundancy, include relevant red flags.`
      : `Tu prépares des questions d’entrevue en pharmacie communautaire québécoise. ${AI_SELF_HOSTED_JSON_RULES} Schéma attendu : {"questions":[{"id":"...","label":"...","type":"yesno|text","options":[{"value":"yes","label":"Oui"},{"value":"no","label":"Non"}],"group":"red_flags|clinical","redFlagIf":true,"placeholder":"..."}]}. Maximum 6 questions, aucune redondance, inclus les drapeaux rouges pertinents.`;
  }
  if (task === 'followup') {
    return en
      ? `You schedule pharmacy clinical follow-ups. ${AI_SELF_HOSTED_JSON_RULES} Expected schema: {"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"actType":"suivi-clinique|ajustement|labo|vaccination|autre","note":"...","rationale":"...","items":[{"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"actType":"suivi-clinique","note":"..."}]}. If no follow-up is warranted, return {"recommended":false,"rationale":"..."}.`
      : `Tu planifies des suivis pharmaceutiques. ${AI_SELF_HOSTED_JSON_RULES} Schéma attendu : {"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"actType":"suivi-clinique|ajustement|labo|vaccination|autre","note":"...","rationale":"...","items":[{"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"actType":"suivi-clinique","note":"..."}]}. Si aucun suivi n’est justifié, renvoie {"recommended":false,"rationale":"..."}.`;
  }
  return en
    ? `You draft a Quebec pharmacy clinical consultation note (editable draft for pharmacist validation). ${AI_SELF_HOSTED_JSON_RULES} Keep anecdotal practiceNotes quarantined from official OPQ/INESSS/RAMQ rules, never invent URLs/PMIDs/DINs/lab codes/RAMQ fees, and include 911 for red flags and 811 for non-urgent monitoring. When \`dkgKnowledgeContext\` is provided, anchor the assessment and concrete treatment/monitoring plan in those Quebec protocols without inventing absent measurements. Write in Canadian clinical English. Expected schema: {"text":"complete structured clinical note","template":"soap|soapier|dap|plan-de-soins|condition-mineure|ajustement","actType":"consultation|adaptation|prolongation|minor-ailment|otc-recommendation|referral|vaccination|other","patientSummary":"plain-language summary including 811/911","finalizedNote":"finalized note if requested","rationale":"...","followUpSuggestion":{"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"note":"..."}}.`
    : `Tu rédiges la note clinique d’une consultation pharmaceutique au Québec (ébauche modifiable à valider par le pharmacien). ${AI_SELF_HOSTED_JSON_RULES} Garde practiceNotes anecdotiques isolées des règles officielles OPQ/INESSS/RAMQ, n’invente aucune URL/PMID/DIN/code labo/tarif RAMQ ($), et inclus 911 pour tout drapeau rouge et 811 pour la surveillance non urgente. Lorsque \`dkgKnowledgeContext\` est fourni, appuie l’analyse et le plan d’intervention sur ces protocoles cliniques du Québec pour proposer un plan thérapeutique et de suivi CONCRET ET PRÉCIS (molécules, posologies, ajustements rénaux/hépatiques, cibles, labos/délais de surveillance, drapeaux rouges et critères Loi 67 / RAMQ) sans inventer de mesures patient absentes. Schéma attendu : {"text":"note clinique complète et structurée","template":"soap|soapier|dap|plan-de-soins|condition-mineure|ajustement","actType":"consultation|adaptation|prolongation|minor-ailment|otc-recommendation|referral|vaccination|other","patientSummary":"résumé en langage clair","finalizedNote":"note finale si demandée","rationale":"...","followUpSuggestion":{"recommended":true,"firstDueInDays":7,"intervalDays":14,"plannedCount":1,"note":"..."}}. Signale les données manquantes plutôt que d’inventer.`;
}

function selfHostedAiMeta(model) {
  return {
    provider: AI_MODE_SELF_HOSTED,
    providerLabel: AI_SELF_HOSTED_LABEL,
    model,
    modelDisplay: model,
    stateless: true,
    noTraining: true,
    zdrGuaranteed: true,
    browserDirect: true,
  };
}

async function runSelfHostedAiJson(task, payload, { signal, maxTokens = 3072 } = {}) {
  const config = getActiveSelfHostedConfig();
  if (!config) {
    return {
      ok: false,
      error: 'self-hosted-not-configured',
      message: 'Serveur local auto-hébergé incomplet (URL, modèle ou confirmation DPA manquant).',
    };
  }
  let result;
  try {
    result = await callSelfHostedOpenAi({
      config,
      systemInstruction: buildSelfHostedSystemInstruction(task),
      promptText: JSON.stringify(payload ?? {}),
      temperature: 0.2,
      maxTokens,
      jsonMode: true,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      error: 'self-hosted-call-failed',
      message: error?.message || 'Échec de l’appel au serveur local auto-hébergé.',
    };
  }
  if (!result?.ok) {
    return {
      ok: false,
      error: result?.error || 'self-hosted-unavailable',
      status: result?.status ?? 0,
      classification: result?.classification ?? config.classification,
      message: result?.message || 'Le serveur local auto-hébergé n’a pas répondu.',
    };
  }
  const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data : {};
  const model = result.model || config.model;
  return {
    ok: true,
    source: result?.source || AI_MODE_SELF_HOSTED,
    model,
    aiMeta: selfHostedAiMeta(model),
    data,
    text: typeof data.text === 'string' ? data.text : '',
  };
}

function extractClientReportedRedFlags(caseObj) {
  const rawQa = Array.isArray(caseObj?.form?.answers?.dynamicQa)
    ? caseObj.form.answers.dynamicQa
    : (Array.isArray(caseObj?.dynamicQa) ? caseObj.dynamicQa : []);
  const out = [];
  const seen = new Set();
  for (const qa of rawQa) {
    if (!qa || typeof qa !== 'object') continue;
    const redFlagIfRaw = qa.redFlagIf !== undefined && qa.redFlagIf !== null
      ? String(qa.redFlagIf).trim().toLowerCase()
      : '';
    const isRedFlag = Boolean(
      qa.isRedFlag
      || qa.redFlag === true
      || qa.group === 'red_flags'
      || qa.redFlagIf === true
      || (redFlagIfRaw && redFlagIfRaw !== 'false' && redFlagIfRaw !== '0'),
    );
    if (!isRedFlag) continue;
    const rawAns = qa.answer;
    const ansText = typeof rawAns === 'boolean' ? (rawAns ? 'Oui' : 'Non') : String(rawAns ?? '').trim();
    if (!ansText) continue;
    const ansFold = ansText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const isYes = ['oui', 'yes', 'true', '1', 'present', 'presente'].includes(ansFold)
      || ansFold.startsWith('oui ')
      || ansFold.startsWith('yes ');
    const matchesCustomTrigger = Boolean(
      redFlagIfRaw
      && !['yes', 'oui', 'true', '1'].includes(redFlagIfRaw)
      && ansFold === redFlagIfRaw,
    );
    if (!isYes && !matchesCustomTrigger) continue;
    const qText = String(qa.question ?? qa.label ?? '').trim();
    const entry = (qText ? `${qText} (${ansText})` : ansText).slice(0, 180).trim();
    const key = entry.toLowerCase();
    if (!entry || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function normalizeClaimabilityStatus(rawStatus, rawLabel = '', rawRationale = '') {
  const s = String(rawStatus ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (s === 'potentially-claimable' || s === 'verify-criteria' || s === 'non-claimable') return s;
  const combined = `${s} ${String(rawLabel ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}`;
  if (/(?:non[- ]?claimable|non facturable|non admissible|ineligible|exclu|hors entente|0\s*\$|tarife a 0)/.test(combined)) {
    return 'non-claimable';
  }
  if (/(?:potentially[- ]?claimable|facturable|admissible|eligible|claimable|billable)/.test(combined) && !/verif|depend|critere/.test(combined)) {
    return 'potentially-claimable';
  }
  const ratFold = String(rawRationale ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/(?:non facturable|tarife a 0\s*\$|exclu de l|hors entente)/.test(ratFold)) return 'non-claimable';
  return 'verify-criteria';
}

function inferClaimabilityLawLabel(claim, status) {
  const explicit = String(claim?.law ?? '').trim();
  if (explicit) return explicit;
  const blob = [claim?.sourceRef, claim?.rule, claim?.title, claim?.rationale].filter(Boolean).join(' ');
  if (/\b(?:PL\s*67|Loi\s*67|Règle\s*(?:30|31|32|38|42))\b/i.test(blob)) return 'PL 67';
  if (/\bLoi\s*31\b/i.test(blob)) return 'Loi 31';
  if (/\bLoi\s*41\b/i.test(blob)) return 'Loi 41';
  if (/\b(?:RAMQ|RGAM|AQPP|Règle\s*10|Entente)\b/i.test(blob)) return 'RAMQ · Entente';
  return status === 'non-claimable' ? 'Hors entente' : 'PL 67 / RAMQ';
}

function normalizeClaimabilityData(rawClaim) {
  if (!rawClaim || typeof rawClaim !== 'object') return null;
  const status = normalizeClaimabilityStatus(rawClaim.status, rawClaim.statusLabel, rawClaim.rationale);
  const en = typeof isDashEn === 'function' ? isDashEn() : false;
  const shortStatusLabel = status === 'potentially-claimable'
    ? (en ? 'Billable' : 'Facturable')
    : (status === 'non-claimable'
      ? (en ? 'Not billable' : 'Non facturable')
      : (en ? 'Verify criteria' : 'Critères à vérifier'));
  const rule = String(rawClaim.rule ?? '').trim();
  const title = String(rawClaim.title ?? '').trim();
  const rationale = String(rawClaim.rationale ?? '').trim();
  if (!rule && !title && !rationale && !rawClaim.statusLabel) return null;
  const conditionsToVerify = Array.isArray(rawClaim.conditionsToVerify)
    ? rawClaim.conditionsToVerify.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];
  const exclusions = Array.isArray(rawClaim.exclusions)
    ? rawClaim.exclusions.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];
  return {
    ...rawClaim,
    status,
    statusLabel: shortStatusLabel,
    lawLabel: inferClaimabilityLawLabel(rawClaim, status),
    rule,
    title,
    rationale,
    combinableHint: String(rawClaim.combinableHint ?? '').trim(),
    conditionsToVerify,
    exclusions,
    sourceRef: String(rawClaim.sourceRef ?? '').trim(),
    disclaimer: String(rawClaim.disclaimer ?? '').trim()
      || (en
        ? 'PL 67 / RAMQ documentation aid: manual verification and claim submission by the pharmacist are required.'
        : 'Aide documentaire PL 67 / RAMQ : vérification et soumission manuelles par le pharmacien requises.'),
  };
}

function coerceSoapDraftToStringClient(raw) {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object') return '';
  if (Array.isArray(raw)) {
    return raw.map((item) => coerceSoapDraftToStringClient(item).trim()).filter(Boolean).join('\n');
  }
  const canon = {
    s: 'S — Subjectif :', subjectif: 'S — Subjectif :', subjective: 'S — Subjectif :',
    o: 'O — Objectif :', objectif: 'O — Objectif :', objective: 'O — Objectif :',
    a: 'A — Analyse :', analyse: 'A — Analyse :', assessment: 'A — Analyse :',
    p: 'P — Plan d’intervention :', plan: 'P — Plan d’intervention :',
    i: 'I — Intervention :', intervention: 'I — Intervention :',
    e: 'E — Évaluation :', evaluation: 'E — Évaluation :',
    r: 'R — Révision / Suivi :', revision: 'R — Révision / Suivi :', suivi: 'R — Révision / Suivi :',
  };
  const blocks = [];
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined || v === '') continue;
    const normKey = String(k).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
    const header = canon[normKey] || (String(k).trim().endsWith(':') ? String(k).trim() : `${String(k).trim()} :`);
    const body = Array.isArray(v)
      ? v.map((item) => {
          const line = coerceSoapDraftToStringClient(item).trim();
          return line ? (/^[-•*]/.test(line) ? line : `- ${line}`) : '';
        }).filter(Boolean).join('\n')
      : coerceSoapDraftToStringClient(v).trim();
    if (body) blocks.push(`${header}\n${body}`);
  }
  return blocks.join('\n\n');
}

function normalizeSelfHostedReply(result, caseObj = null) {
  const data = result?.data && typeof result.data === 'object' ? result.data : {};
  const {
    triage: _dropTriage,
    triageLabel: _dropTriageLabel,
    triageColor: _dropTriageColor,
    urgency: _dropUrgency,
    urgencyLevel: _dropUrgencyLevel,
    recommendedPlan: _dropRecommendedPlan,
    treatmentPlan: _dropTreatmentPlan,
    planRapide: _dropPlanRapide,
    decisionRapide: rawDecisionCandidate,
    scores: _dropScores,
    ...safeData
  } = data;
  const model = result?.model ?? '';
  const tokenCtx = typeof casePatientTokenCtx === 'function' ? casePatientTokenCtx(caseObj) : null;
  const cleanPatTokens = (v) => (typeof replaceBracketedPatientTokensClient === 'function' && tokenCtx
    ? replaceBracketedPatientTokensClient(v, tokenCtx)
    : v);
  const coercedText = coerceSoapDraftToStringClient(safeData.text);
  const coercedFinalized = coerceSoapDraftToStringClient(safeData.finalizedNote);
  const coercedSoap = coerceSoapDraftToStringClient(safeData.soapDraft);
  const coercedFinalNote = coerceSoapDraftToStringClient(safeData.finalNote);
  const rawTextValue = coercedText.trim()
    ? coercedText
    : coercedFinalized.trim()
      ? coercedFinalized
      : coercedSoap.trim()
        ? coercedSoap
        : '';
  const textValue = cleanPatTokens(rawTextValue);
  if (coercedSoap.trim()) {
    safeData.soapDraft = cleanPatTokens(coercedSoap);
  }
  if (coercedFinalized.trim()) {
    safeData.finalizedNote = cleanPatTokens(coercedFinalized);
  }
  if (coercedFinalNote.trim()) {
    safeData.finalNote = cleanPatTokens(coercedFinalNote);
  }
  const rawDecision = rawDecisionCandidate && typeof rawDecisionCandidate === 'object' && !Array.isArray(rawDecisionCandidate)
    ? rawDecisionCandidate
    : null;
  const deterministicRedFlags = extractClientReportedRedFlags(caseObj);
  const decisionRapide = (rawDecision || deterministicRedFlags.length > 0)
    ? {
        documentationOnly: true,
        triage: null,
        triageLabel: '',
        reportedRedFlags: deterministicRedFlags,
        headline: typeof rawDecision?.headline === 'string' && rawDecision.headline.trim()
          ? rawDecision.headline
          : (deterministicRedFlags.length ? 'Signaux d’alarme déclarés par le patient — vérification requise' : ''),
        rationale: typeof rawDecision?.rationale === 'string' && rawDecision.rationale.trim()
          ? rawDecision.rationale
          : (deterministicRedFlags.length
            ? `${deterministicRedFlags.length} signal(aux) d’alarme déclaré(s) par le patient. Aucun triage automatisé ; urgence : 911 · Info-Santé : 811.`
            : ''),
        attentionPoints: Array.isArray(rawDecision?.attentionPoints)
          ? rawDecision.attentionPoints.filter((pt) => typeof pt === 'string' && pt.trim())
          : [],
      }
    : undefined;
  const normalizedClaim = normalizeClaimabilityData(safeData.claimability);
  return {
    ...safeData,
    ...(normalizedClaim ? { claimability: normalizedClaim } : {}),
    ...(decisionRapide ? { decisionRapide } : {}),
    documentationOnly: true,
    triage: null,
    planRapide: [],
    patientSummaryRequiresPharmacistReview: true,
    ok: true,
    source: result?.source || AI_MODE_SELF_HOSTED,
    model,
    text: textValue,
    aiMeta: result?.aiMeta ?? selfHostedAiMeta(model),
  };
}

function takeAiFailureMessage(fallback) {
  const message = lastAiFailureMessage;
  lastAiFailureMessage = '';
  return message || fallback;
}

async function testSelfHostedFromSettings() {
  const setStatus = (message) => {
    text('ai-self-hosted-test-result', message);
    text('ai-self-hosted-status', message);
  };
  const baseUrl = normalizeEndpointUrl($('ai-self-hosted-url')?.value ?? '');
  const model = String($('ai-self-hosted-model')?.value ?? '').trim();
  const apiKey = String($('ai-self-hosted-key')?.value ?? '').trim() || readAiProviderConfig().apiKey;
  if (!baseUrl) {
    setStatus('Entrez l’URL de base de votre serveur auto-hébergé.');
    $('ai-self-hosted-url')?.focus?.();
    return;
  }
  setStatus('Test du serveur local en cours…');
  const result = await testSelfHostedConnection({ baseUrl, apiKey, model });
  const parts = [result?.message];
  if (result?.ok && Array.isArray(result.models) && result.models.length) {
    parts.push(`Modèles : ${result.models.slice(0, 6).join(', ')}${result.models.length > 6 ? '…' : ''}.`);
    if (!model && $('ai-self-hosted-model')) {
      $('ai-self-hosted-model').value = result.models[0];
      updateSelfHostedEndpointUi();
    }
  }
  if (result?.latencyMs) parts.push(`${result.latencyMs} ms.`);
  if (result?.corsHint) parts.push(result.corsHint);
  setStatus(parts.filter(Boolean).join(' '));
}

function saveAiProviderSettings() {
  const en = isDashEn();
  if ($('ai-default-template-select')) setDefaultEvalTemplate($('ai-default-template-select').value);
  setAiReasoning($('ai-reasoning-select')?.value);
  const selectedMode = getSelectedAiMode();
  if (selectedMode === AI_MODE_DISABLED) {
    saveSelfHostedConfig({
      mode: AI_MODE_DISABLED,
      baseUrl: '',
      model: '',
      apiKey: '',
      publicHostDpaConfirmed: false,
    }, safeStorage('localStorage'), safeStorage('sessionStorage'));
    syncAiSettingsUi();
    text('ai-settings-message', en
      ? 'External AI disabled — local Quebec clinical protocols only.'
      : 'IA externe désactivée — protocoles cliniques locaux seulement.');
    return;
  }
  if (selectedMode !== AI_MODE_SELF_HOSTED) {
    saveSelfHostedConfig({
      mode: AI_MODE_MANAGED,
      baseUrl: '',
      model: '',
      apiKey: '',
      publicHostDpaConfirmed: false,
    }, safeStorage('localStorage'), safeStorage('sessionStorage'));
    syncAiSettingsUi();
    text('ai-settings-message', en
      ? 'Canadian AI (CQL) and preferences saved.'
      : 'IA hébergée au Canada (CQL) et préférences enregistrées.');
    return;
  }
  const baseUrl = normalizeEndpointUrl($('ai-self-hosted-url')?.value ?? '');
  const model = String($('ai-self-hosted-model')?.value ?? '').trim();
  if (!baseUrl) {
    $('ai-self-hosted-url')?.focus?.();
    text('ai-settings-message', 'Entrez l’URL de base du serveur auto-hébergé.');
    return;
  }
  const tier = classifyEndpointTier(baseUrl);
  if (tier === 'blocked') {
    text('ai-settings-message', 'Adresse refusée : utilisez localhost, un hôte LAN en http ou un hôte public en HTTPS.');
    return;
  }
  if (tier === 'public' && !$('ai-self-hosted-dpa-check')?.checked) {
    text('ai-settings-message', 'Confirmez la DPA et l’EFVP (Loi 25) avant d’utiliser un hôte public HTTPS.');
    return;
  }
  if (!model) {
    $('ai-self-hosted-model')?.focus?.();
    text('ai-settings-message', 'Indiquez le nom du modèle utilisé (ex. llama3.2).');
    return;
  }
  const apiKey = String($('ai-self-hosted-key')?.value ?? '').trim() || readAiProviderConfig().apiKey;
  saveSelfHostedConfig({
    mode: AI_MODE_SELF_HOSTED,
    baseUrl,
    model,
    apiKey,
    publicHostDpaConfirmed: tier === 'public' && Boolean($('ai-self-hosted-dpa-check')?.checked),
  }, safeStorage('localStorage'), safeStorage('sessionStorage'));
  if (getByokState().localEnabled) {
    void persistByokPatch({ localEnabled: false });
  }
  syncAiSettingsUi();
  text('ai-settings-message', 'Serveur local auto-hébergé enregistré — la clé reste en session seulement.');
}

function syncAiSettingsUi(statusData = lastPublicAiStatus) {
  const en = isDashEn();
  const cfg = readAiProviderConfig();
  const isDisabled = cfg.mode === AI_MODE_DISABLED;
  const isSelfHosted = cfg.mode === AI_MODE_SELF_HOSTED;
  const isManaged = !isDisabled && !isSelfHosted;
  $('ai-mode-cql')?.setAttribute('aria-checked', String(isManaged));
  $('ai-mode-self-hosted')?.setAttribute('aria-checked', String(isSelfHosted));
  $('ai-mode-disabled')?.setAttribute('aria-checked', String(isDisabled));
  if ($('ai-cql-active-panel')) $('ai-cql-active-panel').hidden = !isManaged;
  if ($('ai-self-hosted-fields')) $('ai-self-hosted-fields').hidden = !isSelfHosted;
  if ($('ai-disabled-panel')) $('ai-disabled-panel').hidden = !isDisabled;
  if ($('ai-reasoning-field')) $('ai-reasoning-field').hidden = !isManaged;
  if ($('ai-test-btn')) $('ai-test-btn').hidden = isDisabled;
  const urlInput = $('ai-self-hosted-url');
  if (urlInput && urlInput.value !== cfg.baseUrl) urlInput.value = cfg.baseUrl;
  const modelInput = $('ai-self-hosted-model');
  if (modelInput && !modelInput.value.trim() && cfg.model) modelInput.value = cfg.model;
  if ($('ai-self-hosted-dpa-check')) $('ai-self-hosted-dpa-check').checked = cfg.publicHostDpaConfirmed === true;
  if ($('ai-reasoning-select')) $('ai-reasoning-select').value = getAiReasoning();
  if ($('ai-default-template-select')) $('ai-default-template-select').value = getDefaultEvalTemplate();

  const summaryEl = $('ai-active-engine-summary');
  const routingGridEl = $('ai-routing-grid');
  const primaryModelEl = $('ai-primary-model');
  const primaryBadgeEl = $('ai-primary-status-badge');
  const primaryDetailsEl = $('ai-primary-details');
  const privacyEl = $('ai-privacy-stance');
  const poolEl = $('ai-pool-status');
  if (routingGridEl) routingGridEl.hidden = !isManaged;
  if (isDisabled) {
    renderAiEngineSummary(
      summaryEl,
      en ? 'External AI disabled' : 'IA externe désactivée',
      en ? ' · Local Quebec clinical protocols offline only' : ' · Protocoles cliniques locaux hors ligne seulement',
    );
    if (privacyEl) {
      privacyEl.textContent = en
        ? 'External AI inference is disabled for this browser: zero clinical prompts are transmitted outside the workstation. Local reference protocols (OPQ / INESSS / Bill 67) remain available offline.'
        : 'L’analyse IA externe est désactivée sur ce poste : aucune donnée clinique n’est transmise hors du poste de travail. Les protocoles cliniques locaux (OPQ / INESSS / PL 67) demeurent disponibles hors ligne.';
    }
  } else if (isSelfHosted) {
    const modelLabel = String(cfg.model ?? '').trim() || (en ? 'Model not configured' : 'Modèle non configuré');
    renderAiEngineSummary(summaryEl, modelLabel, ` · ${en ? AI_SELF_HOSTED_LABEL_EN : AI_SELF_HOSTED_LABEL}`);
    if (privacyEl) {
      privacyEl.textContent = en
        ? 'Runs directly from this browser to your inference server: zero relay through Pharmasoins servers and zero third-party retention. The optional key stays in session only and clears on lock. 2-layer minimization runs before each call; always review free text. Screenshots are not automatically scrubbed.'
        : 'Exécution directe depuis ce navigateur vers votre serveur d’inférence : aucun relais par les serveurs Pharmasoins et aucune rétention par un tiers. La clé facultative reste en session seulement et est effacée au verrouillage. Une minimisation en 2 couches s’exécute avant chaque envoi ; révisez toujours le texte libre. Les captures d’écran ne sont pas nettoyées automatiquement.';
    }
  } else {
    const cqlByok = getActiveCqlByokConfig();
    if (cqlByok) {
      renderAiEngineSummary(
        summaryEl,
        en ? 'Direct CQL Canada account' : 'Compte CQL Canada direct',
        en
          ? ' · British Columbia · zero retention · zero transit via pharmasoins.ca'
          : ' · Colombie-Britannique · sans conservation · aucun transit par pharmasoins.ca',
      );
    } else {
      renderAiEngineSummary(
        summaryEl,
        en ? 'Free demo mode (Canada)' : 'Mode démo gratuit (Canada)',
        en
          ? ' · de-identified queries only · zero retention'
          : ' · requêtes sans noms seulement · aucune conservation',
      );
    }

    if (primaryModelEl) {
      renderAiEngineSummary(
        primaryModelEl,
        en ? 'CQL Canada — Daily mode' : 'CQL Canada — Mode quotidien',
        '',
      );
    }
    if (primaryBadgeEl) {
      const hasStatus = Boolean(statusData && typeof statusData === 'object');
      const primaryActive = cqlByok ? true : (hasStatus ? statusData.primaryConfigured === true : true);
      primaryBadgeEl.textContent = hasStatus || cqlByok
        ? (primaryActive ? (en ? 'Active' : 'Actif') : (en ? 'Not configured' : 'Non configuré'))
        : (en ? 'Active' : 'Actif');
      primaryBadgeEl.className = `ai-route-badge ${primaryActive ? 'is-active' : 'is-standby'}`;
    }
    if (primaryDetailsEl) {
      primaryDetailsEl.textContent = cqlByok
        ? (en
          ? 'Everyday questions, drafting, and clinical analysis · Direct from your browser to CQL Canada (British Columbia), zero retention.'
          : 'Questions, rédaction et analyse clinique au quotidien · Directement de votre navigateur à CQL Canada (Colombie-Britannique), sans conservation.')
        : (en
          ? 'Everyday questions, drafting, and clinical analysis · Free demo mode in Canada (de-identified only), nothing saved.'
          : 'Questions, rédaction et analyse clinique au quotidien · Mode démo gratuit au Canada (sans noms), rien n’est conservé.');
    }
    const deepModelEl = $('ai-deep-model');
    if (deepModelEl) {
      renderAiEngineSummary(
        deepModelEl,
        en ? 'CQL Canada — Deep analysis' : 'CQL Canada — Analyse approfondie',
        '',
      );
    }
    const deepDetailsEl = $('ai-deep-details');
    if (deepDetailsEl) {
      deepDetailsEl.textContent = en
        ? 'Used only when you choose “Deep” mode · No text saved and no web search.'
        : 'Activé uniquement lorsque vous choisissez le mode « Approfondi » · Aucune sauvegarde des textes ni recherche Web.';
    }

    if (privacyEl) {
      privacyEl.textContent = en
        ? 'Before each request, patient identifiers stay on your workstation, age is rounded to a 5-year band, and an automatic filter cleans the text — always review free text. Screenshots are not automatically scrubbed.'
        : 'Avant chaque envoi, les identifiants du patient restent sur votre poste, l’âge est arrondi par tranche de 5 ans et un filtre automatique nettoie le texte — révisez toujours le texte libre. Les captures d’écran ne sont pas nettoyées automatiquement.';
    }
  }
  syncByokSettingsUi();
  syncAiPrivacyPills({ selfHosted: isSelfHosted, disabled: isDisabled });
  syncCapturePrivacyUi();
  if (poolEl) {
    const primaryId = statusData?.primaryModel || 'Digby-Dart-1';
    const deepId = statusData?.deepModel || 'DeepSeek-V4.1-Flash-1214';
    poolEl.textContent = isDisabled
      ? (en ? 'No external AI · Local clinical protocols available offline.' : 'Aucune IA externe · Protocoles cliniques disponibles hors ligne.')
      : (isSelfHosted
        ? (en ? 'Browser-direct local endpoint · Nothing sent to Pharmasoins · Local protocols available offline.' : 'Appel direct vers votre ordinateur · Rien envoyé à Pharmasoins · Protocoles cliniques disponibles hors ligne.')
        : (en
          ? `Pinned Canadian CQL models (CA-BC, zero retention): ${primaryId} · Deep: ${deepId} · Nothing saved · No training · Local clinical protocols available offline.`
          : `Modèles épinglés CQL Canada (C.-B., sans conservation) : ${primaryId} · Approfondi : ${deepId} · Aucune conservation · Aucun entraînement · Protocoles cliniques disponibles hors ligne.`));
  }
  updateSelfHostedEndpointUi();
}

async function loadAiSettingsStatus() {
  purgeLegacyAiStorage();
  syncAiSettingsUi(lastPublicAiStatus);
  if (typeof fetch !== 'function') return;
  try {
    const resp = await fetchAiWithTimeout('/api/ai/status', { method: 'GET', cache: 'no-store' }, { timeoutMs: 15_000 });
    if (resp.ok) {
      lastPublicAiStatus = await resp.json();
      syncAiSettingsUi(lastPublicAiStatus);
    }
  } catch { /* offline fallback already displayed */ }
}
const TECH_COMPLEMENT_ITEMS = [
  { key: 'allergies', label: 'Allergies', type: 'text', detailPlaceholder: 'Précisez les allergies…', noneValue: 'Aucune allergie connue', fromForm: (f) => f?.identity?.allergies || f?.answers?.allergies || '' },
  { key: 'intolerances', label: 'Intolérances', type: 'text', detailPlaceholder: 'Précisez les intolérances…', noneValue: 'Aucune intolérance connue', fromForm: (f) => f?.identity?.intolerances || f?.answers?.intolerances || '' },
  { key: 'smoking', label: 'Tabac / vapotage', type: 'smoking', detailKey: 'smokingAmount', detailPlaceholder: 'Quantité / paquets-année', fromForm: (f) => f?.answers?.smoking || null, detailFromForm: (f) => f?.answers?.smokingAmount || '' },
  { key: 'alcohol', label: 'Alcool', type: 'yesno', detailKey: 'alcoholPerWeek', detailPlaceholder: 'Consommations / semaine', fromForm: (f) => f?.answers?.alcohol || null, detailFromForm: (f) => f?.answers?.alcoholPerWeek || '' },
  { key: 'otherPharmacy', label: 'Autre pharmacie', type: 'yesno', detailKey: 'otherPharmacyDetails', detailPlaceholder: 'Nom / médicaments externes', fromForm: (f) => f?.answers?.otherPharmacy || null, detailFromForm: (f) => f?.answers?.otherPharmacyDetails || '' },
  { key: 'medsChanged', label: 'Rx cessés / modifiés', type: 'yesno', detailKey: 'medsChangedDetails', detailPlaceholder: 'Médicaments cessés ou modifiés', fromForm: (f) => f?.answers?.medsChanged || null, detailFromForm: (f) => f?.answers?.medsChangedDetails || '' },
  { key: 'otcNatural', label: 'MVL / produits naturels', type: 'yesno', detailKey: 'otcNaturalDetails', detailPlaceholder: 'Produits utilisés', fromForm: (f) => f?.answers?.otcNatural || null, detailFromForm: (f) => f?.answers?.otcNaturalDetails || '' },
];
const DEFAULT_EVAL_TEMPLATE_STORAGE_KEY = 'pharmasoins:default-eval-template';
const VALID_EVAL_TEMPLATES = new Set(['soap', 'soapier', 'plan-de-soins', 'dap', 'condition-mineure', 'ajustement']);

function getDefaultEvalTemplate() {
  try {
    const saved = String(globalThis.localStorage?.getItem(DEFAULT_EVAL_TEMPLATE_STORAGE_KEY) ?? '').trim();
    return VALID_EVAL_TEMPLATES.has(saved) ? saved : 'soap';
  } catch {
    return 'soap';
  }
}

function setDefaultEvalTemplate(val) {
  const next = VALID_EVAL_TEMPLATES.has(val) ? val : 'soap';
  try {
    globalThis.localStorage?.setItem(DEFAULT_EVAL_TEMPLATE_STORAGE_KEY, next);
  } catch { /* storage blocked */ }
  return next;
}

const EVAL_TEMPLATE_LABELS = {
  soap: 'SOAP',
  soapier: 'SOAPIER',
  'plan-de-soins': 'Plan de soins',
  dap: 'DAP',
  'condition-mineure': 'Condition mineure',
  ajustement: 'Ajustement',
};
const INTERVENTION_ACT_LABELS = {
  consultation: 'Consultation pharmacien',
  adaptation: 'Ajustement / modification de thérapie',
  prolongation: 'Prolongation d’ordonnance',
  'minor-ailment': 'Condition mineure / prophylaxie',
  'otc-recommendation': 'Recommandation MVL',
  referral: 'Référence médicale',
  vaccination: 'Vaccination',
  other: 'Autre acte clinique',
};
const WEEK_DAYS = [
  { key: 'mon', label: 'Lundi', en: 'Monday' },
  { key: 'tue', label: 'Mardi', en: 'Tuesday' },
  { key: 'wed', label: 'Mercredi', en: 'Wednesday' },
  { key: 'thu', label: 'Jeudi', en: 'Thursday' },
  { key: 'fri', label: 'Vendredi', en: 'Friday' },
  { key: 'sat', label: 'Samedi', en: 'Saturday' },
  { key: 'sun', label: 'Dimanche', en: 'Sunday' },
];
const DEFAULT_HOURS = {
  slotMinutes: 30,
  days: {
    mon: { open: true, start: '09:00', end: '18:00' },
    tue: { open: true, start: '09:00', end: '18:00' },
    wed: { open: true, start: '09:00', end: '18:00' },
    thu: { open: true, start: '09:00', end: '18:00' },
    fri: { open: true, start: '09:00', end: '18:00' },
    sat: { open: true, start: '09:00', end: '17:00' },
    sun: { open: true, start: '10:00', end: '17:00' },
  },
};

let terms;
let selected = null;
let selectedCase = null;
let selectedCaseDefinition = null;
const caseTranslationCache = new Map();
const caseTranslationInflight = new Map();
const caseAnalysisCache = new Map();
let busy = false;
let allCases = [];
let allFollowUps = [];
let openingHours = JSON.parse(JSON.stringify(DEFAULT_HOURS));
let monthCursor = new Date();
let selectedSlotStartsAt = 0;
let caseUrgencyFilter = 'all';
let activeLabPanel = null;
let activeCollecteTab = 'general';
let techCompDraft = {};
let techCompTimer = null;
let techCompDirty = false;
let labSaveTimer = null;
let labsDirty = false;
let labSaveSeq = 0;
let bioSaveTimer = null;
let bioDirty = false;
let activeEvalTemplate = getDefaultEvalTemplate();
let lastAppliedTemplateText = '';
let pendingTemplateKey = '';
let pendingAiFollowUpItems = [];
let followupAiEditDirty = false;
let pendingQuickAiItems = [];
let caseTimerHandle = null;
let activeVault = null;
let currentPharmacy = null;
let currentPharmacyProfile = null;
let patientQrFormat = 'letter';
let qrModulesLoader = null;
let patientQrPrintCleanupTimer = null;
let settingsQrPrintCleanupTimer = null;
let casePrintCleanupTimer = null;
let lastPatientQrCache = { url: '', qr: null };
let lastSettingsQrCache = { url: '', qr: null };
let dashboardBound = false;
let vaultGateBound = false;
let vaultModules = null;
let selectedAdapter = null;
let currentKioskToken = null;
let pendingRestore = null;
let pendingSuivisImport = null;
let editingFollowUpId = '';
let actingFollowUpId = '';
let actingFollowUpOutcome = 'intervention';
let backupDirAdapter = null;
let checkpointStore = null;
let backupScheduleTimer = null;
let backupDebounceTimer = null;
let backupReminderDismissed = false;
let pendingGateRestore = null;
let remoteEnrollState = null;
let remoteVaultConfigured = null;
let vaultGateMode = 'local';
let vaultGateLockReason = '';
let scanStream = null;
let scanActive = false;
let syncRefreshQueue = Promise.resolve();
let knownCaseIds = null;
const notifiedIncomingIds = new Set();
let unreadCaseCount = 0;
let latestIncomingCaseId = '';
let incomingPollTimer = null;
let incomingToastTimer = null;
let incomingVisibilityBound = false;
const INCOMING_ALERT_PREFS_KEY = 'ps_incoming_alert_prefs';
const INITIAL_DOCUMENT_TITLE = (typeof document !== 'undefined' && document.title)
  ? document.title.replace(/^\(\d+\+?\)\s+/, '')
  : 'Pharmasoins — Tableau de la pharmacie';
let currentAiAnalysis = null;
let currentClaimabilityDetail = null;
let currentAiCaseId = '';
let currentAiRequestSeq = 0;
let caseOpenSeq = 0;
let activeCaseAbortController = null;
let toolboxCatalog = null;
let toolboxModule = null;
let toolboxActiveCategory = 'all';
const TOOLBOX_LOCAL_KEY = 'ps_local_references_v1';
const TOOLBOX_FAVORITES_KEY = 'ps_toolbox_favorites_v1';
const MAX_CAPTURE_IMAGES = 4;
let pharmImages = [];
let qrStudioTemplate = 'poster-full';
let customPosterLabel = '';
let patientDossierKey = '';
let currentPatientDossierEntry = null;
let lastRetentionPreview = null;
let directLinkChannel = 'sms';
let directLinkCapabilities = null;
let directLinkCapabilitiesLoaded = false;
let directLinkBusy = false;

let vaccModulePromise = null;
let vaccController = null;
let extraToolsModulePromise = null;
let extraToolsController = null;
let labChatModulePromise = null;
let labChatController = null;
let aiAssistantModulePromise = null;
let aiAssistantController = null;
let clinicalDocsModulePromise = null;
let clinicalDocsController = null;
let lastKnownUrgentChatCount = null;
function isActiveVaultTestMode() {
  return underlyingLocalAdapter(activeVault?.adapter)?.kind === 'browser';
}

function recordVaultUsageMilestone(metric, delta = 1) {
  if (!activeVault) return;
  void queueUsageEvent(metric, {
    vaultId: activeVault.meta?.vaultId ?? '',
    delta,
    meta: activeVault.meta ?? null,
    isTestMode: isActiveVaultTestMode(),
  });
}

async function api(action, payload) {
  if (!activeVault) return handoffFetch(action, payload);
  const priorCaseStatus = (action === 'pharmacy-state' || action === 'pharmacy-case-status')
    ? activeVault.cases?.get?.(payload?.id)?.status
    : '';
  const priorCaseDone = priorCaseStatus === 'done' || priorCaseStatus === 'completed';
  const priorFollowUpDone = action === 'pharmacy-followup-update'
    ? activeVault.followUps?.get?.(payload?.id)?.status === 'completed'
    : false;
  const reply = await activeVault.dispatch(action, payload);
  if (reply?.ok) {
    if (action === 'pharmacy-case-create' || (action === 'pharmacy-claim' && !reply.existing)) {
      recordVaultUsageMilestone('consultation_created');
    } else if (
      (action === 'pharmacy-state' || action === 'pharmacy-case-status')
      && (payload?.status === 'done' || payload?.status === 'completed')
      && !priorCaseDone
    ) {
      recordVaultUsageMilestone('consultation_completed');
    } else if (action === 'pharmacy-followup-create' || action === 'pharmacy-followup-create-by-case') {
      recordVaultUsageMilestone('followup_created');
    } else if (action === 'pharmacy-followup-update' && payload?.status === 'completed' && !priorFollowUpDone) {
      recordVaultUsageMilestone('followup_completed');
    } else if (action === 'pharmacy-vaccination-appointment-save' && !payload?.id) {
      recordVaultUsageMilestone('vaccination_recorded');
    }
  }
  return reply;
}

function getPosterPharmacyName() {
  return (customPosterLabel || currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || 'Votre pharmacie').trim();
}

function syncCustomPosterInputs() {
  const placeholder = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || 'Nom de votre pharmacie';
  for (const id of ['patient-qr-custom-name', 'settings-qr-custom-name']) {
    const inp = $(id);
    if (!inp) continue;
    inp.placeholder = placeholder;
    if (inp.value !== customPosterLabel) inp.value = customPosterLabel;
  }
}

async function ensureExtraToolsMounted() {
  if (extraToolsController) return extraToolsController;
  const host = $('tools-panel');
  if (!host || typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
    return null;
  }
  if (!extraToolsModulePromise) extraToolsModulePromise = import('/extra-tools-view.js?v=20261231-cdoc2');
  const mod = await extraToolsModulePromise;
  if (!extraToolsController && mod?.mountExtraToolsView) {
    extraToolsController = mod.mountExtraToolsView(host, {
      api,
      ...clinicalDocsSharedOptions(),
      getLinkableRecords: listClinicalDocLinkableRecords,
      getRecordContext: buildClinicalDocContextForRecord,
      onStatus: (msg) => result(msg),
    });
    globalThis.window?.pharmasoinsRefreshSiteLang?.();
  }
  return extraToolsController;
}

async function ensureVaccinationMounted() {
  if (vaccController) return vaccController;
  const host = $('vaccination-panel');
  if (!host || typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
    return null;
  }
  if (!vaccModulePromise) vaccModulePromise = import('/vaccination-view.js?v=20261231-vacc1');
  const mod = await vaccModulePromise;
  if (!vaccController && mod?.mountVaccinationView) {
    vaccController = mod.mountVaccinationView(host, {
      api,
      getRole: () => 'pharmacist',
      isVisible: () => Boolean($('vaccination-panel') && !$('vaccination-panel').hidden),
      beforeRestore: async () => {
        if (activeVault && !activeVault.locked) {
          await runAutoBackup({ reason: 'pre-restore', writeFolder: false, writeCheckpoint: true, interactive: false }).catch(() => null);
        }
      },
      afterRestore: async () => {
        if (activeVault && !activeVault.locked) {
          await renderVaultBackupUi().catch(() => null);
        }
      },
    });
    globalThis.window?.pharmasoinsRefreshSiteLang?.();
  }
  return vaccController;
}

const pad = (value) => String(value).padStart(2, '0');
const dayKey = (date) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TORONTO, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const SCHEDULE_VIEW_STORAGE_KEY = 'pharmasoins:schedule-view-v1';
const SCHEDULE_VIEW_MODES = ['month', 'week', 'day', 'list'];
function readPersistedScheduleView() {
  try {
    const raw = String(globalThis.localStorage?.getItem(SCHEDULE_VIEW_STORAGE_KEY) ?? '').trim();
    return SCHEDULE_VIEW_MODES.includes(raw) ? raw : 'list';
  } catch {
    return 'list';
  }
}
let scheduleViewMode = readPersistedScheduleView();
let schedulePrintCleanupTimer = null;
let selectedDay = dayKey(new Date());
let selectedEndDay = '';
let rangePickerCursor = new Date();
let rangePickAnchor = '';
let rangeHoverDay = '';
let sidebarRangeMode = false;

const torontoOffsetFmt = new Intl.DateTimeFormat('en-US', { timeZone: TORONTO, timeZoneName: 'longOffset' });
function torontoOffsetMsAt(ms) {
  const name = torontoOffsetFmt.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-05:00';
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  return match ? (match[1] === '-' ? -1 : 1) * ((Number(match[2]) * 60 + Number(match[3])) * 60_000) : -5 * 3_600_000;
}
function torontoEpoch(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!match) return NaN;
  const guess = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  const first = guess - torontoOffsetMsAt(guess);
  return guess - torontoOffsetMsAt(first);
}

const caseDate = (item) => new Date(item.createdAt ?? item.updatedAt);
const appointmentDate = (item) => (Number.isFinite(item.appointmentAt) ? new Date(item.appointmentAt) : null);

const dateLabel = (date) => new Intl.DateTimeFormat(dashLocaleTag(), {
  timeZone: TORONTO, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
}).format(date);
const shortDate = (date) => new Intl.DateTimeFormat(dashLocaleTag(), { timeZone: TORONTO, dateStyle: 'medium' }).format(date);
const timeLabel = (date) => new Intl.DateTimeFormat(dashLocaleTag(), { timeZone: TORONTO, hour: '2-digit', minute: '2-digit' }).format(date);
const caseStatusText = (value) => {
  if (isDashEn()) return CASE_STATUS_EN[value] ?? value;
  if (value === 'refused') return 'Refusée';
  return consultationStates[value] ?? value;
};
const statusLabel = (item) => `${caseStatusText(item.status)}${item.callback ? (isDashEn() ? ' · Callback requested' : ' · Rappel demandé') : ''}`;
const cardStatusLabel = (item) => `${item.callback ? (isDashEn() ? 'Callback requested · ' : 'Rappel demandé · ') : ''}${caseStatusText(item.status)}`;

// The page harness strips module imports and renders with plain fakes; every helper that depends on
// an imported module stays behind a typeof guard so a missing stub can never throw at render time.
const compactWhen = (value) => (typeof formatCompactDateTime === 'function' ? formatCompactDateTime(value) : '');
const ageOf = (dob) => (typeof calculateAge === 'function' ? calculateAge(dob) : null);

function el(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined && value !== null && value !== '') element.textContent = String(value);
  return element;
}

const numberOrNull = (value) => {
  const number = Number(value);
  return value === '' || value === null || value === undefined || !Number.isFinite(number) || number <= 0 ? null : number;
};

function bioWeightKg(id) {
  const node = $(id);
  const raw = node?.value ?? '';
  if (typeof parseWeightInput === 'function') {
    const parsed = parseWeightInput(raw, { preferredUnit: node?.dataset?.unitOverride || null });
    return parsed.ok && !parsed.empty ? parsed.kg : null;
  }
  return numberOrNull(raw);
}

function bioHeightCm(id) {
  const node = $(id);
  const raw = node?.value ?? '';
  if (typeof parseHeightInput === 'function') {
    const parsed = parseHeightInput(raw, { preferredUnit: node?.dataset?.unitOverride || null });
    return parsed.ok && !parsed.empty ? parsed.cm : null;
  }
  return numberOrNull(raw);
}

function syncBioRow(row) {
  const inputId = row?.dataset?.bioFor;
  const kind = row?.dataset?.bioKind;
  const node = inputId ? $(inputId) : null;
  const live = inputId ? $(`${inputId}-live`) : null;
  if (!node) return;
  const override = node.dataset?.unitOverride || null;
  const parsed = kind === 'weight'
    ? (typeof parseWeightInput === 'function' ? parseWeightInput(node.value, { preferredUnit: override }) : null)
    : (typeof parseHeightInput === 'function' ? parseHeightInput(node.value, { preferredUnit: override }) : null);
  if (!parsed) {
    if (live) live.textContent = '';
    return;
  }
  const active = parsed.empty ? (override || '') : (parsed.unit === 'ft-in' ? 'in' : (parsed.unit || ''));
  for (const pill of row.querySelectorAll('.bio-unit-pill')) {
    pill.setAttribute('aria-pressed', String(Boolean(active) && pill.dataset.bioUnit === active));
  }
  if (!live) return;
  if (parsed.empty) {
    live.textContent = '';
    live.removeAttribute('data-invalid');
    return;
  }
  if (!parsed.ok) {
    live.textContent = 'Format invalide';
    live.dataset.invalid = 'true';
    return;
  }
  live.removeAttribute('data-invalid');
  const dual = kind === 'weight'
    ? (typeof formatWeightDual === 'function' ? formatWeightDual(parsed.kg, 'fr') : `${parsed.kg} kg`)
    : (typeof formatHeightDual === 'function' ? formatHeightDual(parsed.cm, 'fr') : `${parsed.cm} cm`);
  live.textContent = dual ? `= ${dual}${parsed.autoDetected ? ' (auto)' : ''}` : '';
}

function refreshBioPreviews() {
  for (const row of document.querySelectorAll('.bio-unit-row[data-bio-for]')) syncBioRow(row);
}

function wireBioRows() {
  for (const row of document.querySelectorAll('.bio-unit-row[data-bio-for]')) {
    const input = $(row.dataset.bioFor);
    if (!input) continue;
    input.addEventListener('input', () => {
      syncBioRow(row);
      if (row.dataset.bioFor === 'tech-weight' || row.dataset.bioFor === 'tech-height') renderCalcScores(selectedCase);
    });
    for (const pill of row.querySelectorAll('.bio-unit-pill')) {
      pill.addEventListener('click', () => {
        const unit = pill.dataset.bioUnit || '';
        input.dataset.unitOverride = input.dataset.unitOverride === unit ? '' : unit;
        syncBioRow(row);
        if (row.dataset.bioFor === 'tech-weight' || row.dataset.bioFor === 'tech-height') renderCalcScores(selectedCase);
      });
    }
  }
}
const triStateOf = (value) => (value === 'yes' ? true : value === 'no' ? false : null);
const validIsoDate = (value) => (typeof isValidIsoDate === 'function'
  ? isValidIsoDate(value)
  : /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')));
const normSearch = (value) => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
const NONE_PATTERNS = /^(aucune?|aucune\s+(allergie|intolerance)\s+connue|aucun\s+connu|none|no\s+known.*|non|nil|ras|sans|s\/o|n\/?a|khong(?:\s+(?:co(?:\s+(?:di\s+ung|khong\s+dung\s+nap|bat\s+dung\s+nap))?|biet|di\s+ung))?|οχι|sin\b.*|ningun[oa]?|nessun[oa]?|无|無)$/i;
const isNoneAnswerText = (value) => NONE_PATTERNS.test(normSearch(value));
const updatedMs = (item) => {
  const time = new Date(item?.updatedAt ?? item?.createdAt ?? 0).getTime();
  return Number.isFinite(time) ? time : 0;
};
const urgencyRank = (urgency) => URGENCY_ORDER[urgency] ?? 2;

function text(id, value) {
  const node = $(id);
  if (node) node.textContent = value ?? '';
}

function result(msg, focus = false) {
  const el = $('result');
  if (!el) return;
  el.textContent = msg;
  if (focus) el.focus?.({ preventScroll: true });
}

let lastPanelCloudSyncAt = 0;

async function ensureLabChatMounted() {
  if (labChatController) return labChatController;
  const host = $('chat-panel');
  if (!host || typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
    return null;
  }
  await loadVaultModules();
  if (!labChatModulePromise) labChatModulePromise = import('/lab-chat-view.js?v=20261231-ux13');
  const mod = await labChatModulePromise;
  if (!labChatController && mod?.mountLabChatView) {
    labChatController = mod.mountLabChatView(host, {
      api,
      getVaultScope: () => ({
        vaultId: activeVault?.meta?.vaultId ?? '',
        adapterKind: activeVault?.adapter?.kind ?? 'local',
      }),
      getChatHelpers: () => ({
        computeChatUnreadSummary: vaultModules?.computeChatUnreadSummary,
        getChatStoragePrefix: vaultModules?.getChatStoragePrefix,
        getOrCreateLocalChatSessionId: vaultModules?.getOrCreateLocalChatSessionId,
        loadLocalChatReadCursors: vaultModules?.loadLocalChatReadCursors,
        saveLocalChatReadCursors: vaultModules?.saveLocalChatReadCursors,
        loadLocalChatSenders: vaultModules?.loadLocalChatSenders,
        saveLocalChatSenders: vaultModules?.saveLocalChatSenders,
      }),
      onOpenLinkedRecord: openLinkedRecordFromChat,
      onOpenStaffSelector: () => openStaffSelectorDialog(),
      onSwitchWorkspaceMode: (mode) => panel(mode === 'agenda' ? 'agenda' : 'chat'),
      onUnreadChange: updateChatBadge,
      onStatus: (msg) => result(msg),
      isVisible: () => Boolean($('chat-panel') && !$('chat-panel').hidden),
    });
  }
  return labChatController;
}

async function ensureAiAssistantMounted() {
  if (aiAssistantController) return aiAssistantController;
  const host = $('assistant-panel');
  if (!host || typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
    return null;
  }
  if (!aiAssistantModulePromise) aiAssistantModulePromise = import('/ai-assistant-view.js?v=20261231-cdoc2');
  const mod = await aiAssistantModulePromise;
  if (!aiAssistantController && mod?.mountAiAssistantView) {
    aiAssistantController = mod.mountAiAssistantView(host, {
      api,
      getByokConfig: () => getByokState(),
      getSelfHostedConfig: () => getActiveSelfHostedConfig(),
      callCqlByok,
      callLocalByok,
      callSelfHostedOpenAi,
      fetchCqlAccountStatus,
      onOpenAiSettings: () => {
        panel('settings');
        setTimeout(() => $('byok-cql-key')?.focus?.(), 60);
      },
      getVaultDirectoryHandle: () => underlyingLocalAdapter(activeVault?.adapter)?.handle ?? null,
      getVaultId: () => activeVault?.meta?.vaultId ?? 'default',
      onStatus: (msg) => result(msg),
      getActiveStaffActor: () => activeVault?.getActiveStaffActor?.() ?? null,
      onRequireStaffActor: async () => {
        if (activeVault?.getActiveStaffActor?.()?.name) return true;
        openStaffSelectorDialog();
        return false;
      },
      getVaultSnapshot: async () => {
        if (!activeVault || activeVault.locked) {
          return { cases: [], followUps: [], vaccinations: null, chat: null };
        }
        const fullCases = activeVault?.cases instanceof Map
          ? [...activeVault.cases.values()]
          : [];
        const [casesRes, fuRes, chatRes, vaxRes] = await Promise.all([
          fullCases.length ? Promise.resolve({ cases: fullCases }) : api('pharmacy-cases', {}).catch(() => null),
          api('pharmacy-followups', {}).catch(() => null),
          api('pharmacy-chat-get', {}).catch(() => null),
          api('pharmacy-vaccination-bootstrap', {}).catch(() => null),
        ]);
        return {
          cases: fullCases.length ? fullCases : (Array.isArray(casesRes?.cases) ? casesRes.cases : (Array.isArray(allCases) ? allCases : [])),
          followUps: Array.isArray(fuRes?.followUps) ? fuRes.followUps : (Array.isArray(allFollowUps) ? allFollowUps : []),
          chat: chatRes?.chat ?? null,
          vaccinations: vaxRes?.vaccination ?? vaxRes?.state ?? null,
        };
      },
      onVaultMutated: async (touchedPanels = []) => {
        if (touchedPanels.includes('schedule')) {
          await loadFollowUps();
          renderMonth();
          renderSchedule();
        }
        if (touchedPanels.includes('cases')) {
          await loadCases();
          renderPatientsPanel();
        }
        if (touchedPanels.includes('cases') || touchedPanels.includes('schedule')) {
          await refreshAttachedDocsAfterMutation();
        }
        if (touchedPanels.includes('chat')) {
          await labChatController?.refresh?.({ markReadIfVisible: false });
        }
        if (touchedPanels.includes('vaccination')) {
          await vaccController?.refresh?.();
        }
      },
      onOpenLinkedRecord: openLinkedRecordFromChat,
      onOpenClinicalDocDraft: (draft) => {
        void openClinicalDocsDialog({
          tab: draft?.tab,
          context: draft?.context,
          existingDoc: draft?.existingDoc,
        });
      },
      onOpenAiSettings: () => {
        activeSettingsTab = 'ai';
        panel('settings');
      },
    });
  }
  return aiAssistantController;
}

function sendDesktopUrgentChatNotification() {
  const prefs = loadIncomingAlertPrefs();
  if (!prefs.desktop) return false;
  if (typeof Notification !== 'function' || Notification.permission !== 'granted') return false;
  const en = isDashEn();
  const title = en ? 'Pharmasoins — Urgent team ping' : 'Pharmasoins — Demande urgente';
  const body = en
    ? 'A team member flagged an urgent request in Team chat.'
    : 'Un membre de l’équipe a signalé une demande urgente dans Clavardage.';
  try {
    const notif = new Notification(title, { body, tag: 'ps-urgent-chat', renotify: true });
    notif.onclick = () => {
      try { globalThis.focus?.(); } catch { /* ignore */ }
      try { notif.close?.(); } catch { /* ignore */ }
      panel('chat');
    };
    return true;
  } catch {
    return false;
  }
}

function updateChatBadge(summary = null) {
  const badge = $('chat-badge');
  const agendaBadge = $('agenda-badge');
  const stickyDots = $('chat-sticky-dots');
  const chatTabBtn = document.querySelector?.('button.tab[data-panel="chat"]') ?? null;
  const agendaTabBtn = document.querySelector?.('button.tab[data-panel="agenda"]') ?? null;
  if (!badge && !stickyDots && !agendaBadge) return;
  if (!activeVault || activeVault.locked) {
    if (badge) {
      badge.hidden = true;
      badge.textContent = '0';
      delete badge.dataset.urgent;
    }
    if (agendaBadge) {
      agendaBadge.hidden = true;
      agendaBadge.textContent = '0';
      delete agendaBadge.dataset.urgent;
    }
    if (stickyDots) {
      stickyDots.hidden = true;
      stickyDots.replaceChildren?.();
    }
    if (chatTabBtn) {
      const lockedChatLabel = isDashEn() ? 'Chat' : 'Clavardage';
      chatTabBtn.title = lockedChatLabel;
      chatTabBtn.setAttribute('aria-label', lockedChatLabel);
    }
    if (agendaTabBtn) agendaTabBtn.title = '';
    lastKnownUrgentChatCount = null;
    return;
  }
  let resolved = summary;
  if (!resolved && vaultModules?.computeChatUnreadSummary) {
    const scope = vaultModules.getChatStoragePrefix?.(activeVault.meta?.vaultId ?? '', activeVault.adapter?.kind ?? 'local') || '';
    const sessionId = scope ? vaultModules.getOrCreateLocalChatSessionId?.(scope) : '';
    const readCursors = scope ? vaultModules.loadLocalChatReadCursors?.(scope) : {};
    resolved = vaultModules.computeChatUnreadSummary(activeVault.chat, { sessionId, readCursors });
  }
  const count = Number(resolved?.total) || 0;
  const urgentUnread = Number(resolved?.urgentUnread) || 0;
  const openTasks = Number(resolved?.openTasks) || 0;
  const agendaTodayOpen = Number(resolved?.agendaTodayOpen) || 0;
  const agendaOverdue = Number(resolved?.agendaOverdue) || 0;
  const stickyColors = Array.isArray(resolved?.stickyColors) ? resolved.stickyColors : [];

  if (lastKnownUrgentChatCount !== null && urgentUnread > lastKnownUrgentChatCount) {
    if (isWorkstationAlertLeader()) {
      const prefs = loadIncomingAlertPrefs();
      if (prefs.sound) playIncomingChime();
      if (prefs.desktop) sendDesktopUrgentChatNotification();
    }
  }
  lastKnownUrgentChatCount = urgentUnread;

  if (badge) {
    badge.hidden = count <= 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    if (urgentUnread > 0) badge.dataset.urgent = 'true';
    else delete badge.dataset.urgent;
  }
  const agendaDueNow = agendaTodayOpen + agendaOverdue;
  if (agendaBadge) {
    agendaBadge.hidden = agendaDueNow <= 0;
    agendaBadge.textContent = agendaDueNow > 99 ? '99+' : String(agendaDueNow);
    if (agendaOverdue > 0) agendaBadge.dataset.urgent = 'true';
    else delete agendaBadge.dataset.urgent;
  }
  if (stickyDots) {
    stickyDots.replaceChildren?.();
    for (const col of stickyColors.slice(0, 4)) {
      const dot = document.createElement('span');
      dot.className = `chat-sticky-dot is-${col}`;
      stickyDots.append(dot);
    }
    stickyDots.hidden = stickyColors.length === 0;
  }

  const en = isDashEn();
  const baseChatLabel = en ? 'Chat' : 'Clavardage';
  const tipBits = [];
  if (count > 0) tipBits.push(en ? `${count} unread` : `${count} non lu(s)`);
  if (openTasks > 0) tipBits.push(en ? `${openTasks} open task(s)` : `${openTasks} tâche(s) à faire`);
  if (urgentUnread > 0) tipBits.push(en ? `${urgentUnread} urgent` : `${urgentUnread} urgent(s)`);
  const tip = tipBits.join(' · ');
  const fullChatTip = tip ? `${baseChatLabel} · ${tip}` : baseChatLabel;
  if (badge) badge.title = tip;
  if (chatTabBtn) {
    chatTabBtn.title = fullChatTip;
    chatTabBtn.setAttribute('aria-label', count > 0
      ? (en ? `${baseChatLabel} (${count} unread)` : `${baseChatLabel} (${count} non lu(s))`)
      : baseChatLabel);
  }

  const agendaTipBits = [];
  if (agendaTodayOpen > 0) agendaTipBits.push(en ? `${agendaTodayOpen} today` : `${agendaTodayOpen} aujourd’hui`);
  if (agendaOverdue > 0) agendaTipBits.push(en ? `${agendaOverdue} overdue` : `${agendaOverdue} en retard`);
  const agendaTip = agendaTipBits.join(' · ');
  if (agendaBadge) agendaBadge.title = agendaTip;
  if (agendaTabBtn) agendaTabBtn.title = agendaTip;
  syncViewTabsOverflow();
}

let viewTabsOverflowBound = false;
function syncViewTabsOverflow() {
  const nav = $('view-tabs-nav');
  const prevBtn = $('view-tabs-prev');
  const nextBtn = $('view-tabs-next');
  const scroller = $('view-tabs-scroller');
  if (!nav || !prevBtn || !nextBtn) return;
  const maxScroll = Math.max(0, nav.scrollWidth - nav.clientWidth);
  const overflowing = maxScroll > 2;
  prevBtn.hidden = !overflowing || nav.scrollLeft <= 2;
  nextBtn.hidden = !overflowing || nav.scrollLeft >= maxScroll - 2;
  scroller?.classList?.toggle?.('is-overflowing', overflowing);
}

function bindViewTabsOverflowOnce() {
  if (viewTabsOverflowBound) return;
  const nav = $('view-tabs-nav');
  const prevBtn = $('view-tabs-prev');
  const nextBtn = $('view-tabs-next');
  if (!nav || !prevBtn || !nextBtn) return;
  viewTabsOverflowBound = true;
  const step = () => Math.max(180, Math.round(nav.clientWidth * 0.65));
  prevBtn.addEventListener('click', () => {
    nav.scrollBy?.({ left: -step(), behavior: 'smooth' });
  });
  nextBtn.addEventListener('click', () => {
    nav.scrollBy?.({ left: step(), behavior: 'smooth' });
  });
  nav.addEventListener('scroll', () => syncViewTabsOverflow(), { passive: true });
  window.addEventListener?.('resize', () => syncViewTabsOverflow(), { passive: true });
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncViewTabsOverflow());
    ro.observe(nav);
  }
  requestAnimationFrame?.(() => syncViewTabsOverflow());
}

async function invokeClinicalDocAi({ tab, systemInstruction, context }) {
  if (isAiDisabled()) return null;
  const scrubbedCtx = scrubClientExtraForAi(context ?? {}, {});
  const promptText = JSON.stringify(scrubbedCtx);
  const selfHosted = getActiveSelfHostedConfig();
  if (selfHosted) {
    const res = await callSelfHostedOpenAi({
      config: selfHosted,
      systemInstruction,
      promptText,
      temperature: 0.1,
      maxTokens: 1536,
      jsonMode: true,
    });
    if (res?.ok) {
      if (res.data && typeof res.data === 'object' && Object.keys(res.data).length) return JSON.stringify(res.data);
      return res.text || res.rawText || null;
    }
    return null;
  }
  const localByok = getActiveLocalByokConfig();
  if (localByok) {
    const res = await callLocalByok({
      config: localByok,
      systemInstruction,
      promptText,
      temperature: 0.1,
      maxTokens: 1536,
      jsonMode: true,
    });
    if (res?.ok) {
      if (res.data && typeof res.data === 'object' && Object.keys(res.data).length) return JSON.stringify(res.data);
      return res.text || res.rawText || null;
    }
    return null;
  }
  const cqlByok = getActiveCqlByokConfig();
  if (cqlByok) {
    const reasoningPref = getAiReasoning();
    const model = reasoningPref === 'high' ? CQL_BYOK_PINNED_MODELS[1] : CQL_BYOK_PINNED_MODELS[0];
    const res = await callCqlByok({
      config: cqlByok,
      systemInstruction,
      promptText,
      model,
      reasoningEffort: reasoningPref === 'low' ? 'off' : 'low',
      temperature: 0.1,
      maxTokens: 1536,
      jsonMode: true,
    });
    if (res?.sovereignUnavailable) showCql503Banner(res.message);
    else if (res?.ok) hideCql503Banner();
    if (res?.ok) {
      if (res.data && typeof res.data === 'object' && Object.keys(res.data).length) return JSON.stringify(res.data);
      return res.text || res.rawText || null;
    }
    return null;
  }
  // Mode 1 (public CQL proxy via Montreal ca-montreal-1): strictly de-identified Demo mode only.
  if (isPharmasoinsHostedAiBlocked()) {
    lastAiFailureMessage = hostedAiBlockedMessage();
    return null;
  }
  const piiCheck = checkPublicModePiiGuard({ safeExtra: scrubbedCtx });
  if (!piiCheck.allowed) return null;
  if (typeof fetch !== 'function') return null;
  try {
    const resp = await fetchAiWithTimeout('/api/ai/assist', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...getAiReasoningHeaders() },
      cache: 'no-store',
      body: JSON.stringify({
        mode: 'clinical-doc',
        tab,
        locale: isDashEn() ? 'en' : 'fr',
        context: scrubbedCtx,
      }),
    }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
    if (resp.ok) {
      const reply = await resp.json().catch(() => null);
      if (reply?.data && typeof reply.data === 'object') return JSON.stringify(reply.data);
      if (typeof reply?.rawText === 'string' && reply.rawText.trim()) return reply.rawText;
    }
  } catch {
    // Graceful fallback to deterministic draft in clinical-docs-view.js
  }
  return null;
}

function clinicalDocsSharedOptions() {
  return {
    getPharmacy: () => currentPharmacy ?? activeVault?.meta?.pharmacy ?? null,
    getPharmacist: () => {
      const actor = activeVault?.currentActorMeta?.() ?? null;
      const tr = activeVault?.tools?.transferRequester ?? {};
      return {
        name: actor?.name || tr.pharmacistName || '',
        license: actor?.licenseNumber || tr.licenseNumber || '',
      };
    },
    invokeDocAi: invokeClinicalDocAi,
    onLogCommunication: async (entry) => {
      if (!activeVault || activeVault.locked || typeof activeVault.recordCommunication !== 'function') return;
      await activeVault.recordCommunication({
        caseId: entry.caseId || null,
        channel: entry.channel || 'prescriber',
        recipient: entry.recipient || 'Prescripteur',
        legalBasis: 'LRSSS art. 265 / Loi 25',
        purpose: entry.purpose || 'Communication au prescripteur',
        technicallyMinimized: false,
        notes: entry.actorName ? `Pharmacien(ne) : ${entry.actorName}` : '',
      });
    },
    onShareToTeam: async (req) => {
      if (!req || !req.recordId) return;
      const link = {
        kind: req.kind || 'doc',
        subKind: req.subKind || 'consultation',
        recordId: req.recordId,
        caseId: req.caseId || '',
        label: req.label || '',
        meta: req.meta || '',
      };
      const isAgenda = req.target === 'agenda';
      await pingTeamForRecord(link, {
        dueDate: isAgenda ? dayKey(new Date()) : '',
        text: req.defaultText || '',
        isTask: true,
      });
    },
    onAttachDoc: async (payload) => api('pharmacy-clinical-doc-attach', payload),
    onClinicalDocsChanged: async (info) => {
      if (info?.action === 'attach') await refreshAttachedDocsAfterMutation(info);
    },
  };
}

async function openClinicalDocsDialog({ tab = 'doctor', context = {}, existingDoc = null } = {}) {
  const ctrl = await ensureClinicalDocsMounted();
  if (!ctrl) return null;
  const requestedTab = tab === 'lab' ? 'lab' : (tab === 'patient' ? 'patient' : 'doctor');
  ctrl.open(context && typeof context === 'object' ? context : {}, {
    initialTab: requestedTab,
    singleMode: true,
    existingDoc: existingDoc && typeof existingDoc === 'object' ? existingDoc : null,
  });
  return ctrl;
}

async function ensureClinicalDocsMounted() {
  if (clinicalDocsController) return clinicalDocsController;
  const dialogEl = $('clinical-docs-dialog');
  if (!dialogEl || typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
    return null;
  }
  if (!clinicalDocsModulePromise) clinicalDocsModulePromise = import('/clinical-docs-view.js?v=20261231-cdoc2');
  const mod = await clinicalDocsModulePromise;
  if (!clinicalDocsController && mod?.mountClinicalDocsModal) {
    clinicalDocsController = mod.mountClinicalDocsModal(dialogEl, {
      ...clinicalDocsSharedOptions(),
      onStatus: (msg) => result(msg),
    });
  }
  return clinicalDocsController;
}

function buildClinicalDocContextFromCaseData(c) {
  if (!c) return {};
  const id = c.form?.identity ?? {};
  const answers = c.form?.answers ?? {};
  const fullName = `${id.firstName ?? ''} ${id.lastName ?? ''}`.trim()
    || id.fullName
    || c.patientName
    || '';
  const dob = id.dob || id.dateOfBirth || '';
  const ramq = id.ramq || '';
  const phone = id.phone || c.patientPhone || '';
  const medsParts = [
    answers.currentMeds,
    answers.medications,
    answers.requestedMed,
    c.clinical?.pharmacistClarification,
  ].filter(Boolean);
  const linkedNext = (c.followUps ?? []).find((f) => f && f.status === 'pending');
  return {
    source: 'consultation',
    caseId: c.id || '',
    patientName: fullName,
    patientDob: dob,
    patientRamq: ramq,
    patientPhone: phone,
    act: c.clinical?.intervention?.actType || 'consultation',
    category: c.category || c.form?.category || '',
    urgency: c.urgency || 'non-urgent',
    reason: c.reason || answers.reason || c.form?.reason || answers.mainSymptom || '',
    assessment: c.clinical?.evaluation?.assessment || '',
    patientSummary: c.clinical?.intervention?.patientSummary || '',
    note: c.clinical?.intervention?.summary || '',
    medications: medsParts.join(' · '),
    nextDueOn: linkedNext?.dueOn || '',
    nextNote: linkedNext?.note || '',
  };
}

function buildClinicalDocContextFromCase(c) {
  if (!c) return {};
  const ctx = buildClinicalDocContextFromCaseData(c);
  const liveClar = ($('pharmacist-clarification')?.value ?? c.clinical?.pharmacistClarification ?? '').trim();
  const answers = c.form?.answers ?? {};
  const medsParts = [answers.currentMeds, answers.medications, answers.requestedMed, liveClar].filter(Boolean);
  return {
    ...ctx,
    patientName: ephemeralPrintHeader.name || ctx.patientName,
    patientDob: ephemeralPrintHeader.dob || ctx.patientDob,
    patientRamq: ephemeralPrintHeader.ramq || ctx.patientRamq,
    act: $('intervention-act')?.value || ctx.act,
    assessment: ($('eval-assessment')?.value ?? '').trim() || ctx.assessment,
    patientSummary: ($('intervention-patient-summary')?.value ?? '').trim() || ctx.patientSummary,
    medications: medsParts.join(' · '),
  };
}

function buildClinicalDocContextFromFollowUpData(fu, linkedCase = null) {
  if (!fu) return {};
  const linkedIdentity = linkedCase?.form?.identity ?? {};
  const fullName = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim()
    || `${linkedIdentity.firstName ?? ''} ${linkedIdentity.lastName ?? ''}`.trim()
    || linkedCase?.patientName
    || '';
  return {
    source: 'followup',
    followupId: fu.id || '',
    caseId: fu.caseId || '',
    patientName: fullName,
    patientDob: linkedIdentity.dob || linkedIdentity.dateOfBirth || '',
    patientRamq: fu.patientRamq || linkedIdentity.ramq || '',
    patientPhone: fu.patientPhone || linkedIdentity.phone || '',
    act: fu.actType || 'suivi-clinique',
    outcome: fu.outcome || '',
    urgency: fu.urgency || 'non-urgent',
    dueOn: fu.dueOn || '',
    origNote: fu.note || '',
    note: fu.interventionNote || '',
    medications: [fu.rxNumber ? `Rx ${fu.rxNumber}` : '', fu.note || ''].filter(Boolean).join(' · '),
    nextDueOn: '',
    nextNote: '',
  };
}

function buildClinicalDocContextFromFollowUp(fu) {
  if (!fu) return {};
  const linkedCase = fu.caseId ? (activeVault?.cases?.get?.(fu.caseId) ?? null) : null;
  const ctx = buildClinicalDocContextFromFollowUpData(fu, linkedCase);
  const nextChecked = Boolean($('followup-act-add-next')?.checked);
  return {
    ...ctx,
    outcome: actingFollowUpOutcome || fu.outcome || '',
    note: ($('followup-act-note')?.value ?? '').trim() || fu.interventionNote || '',
    nextDueOn: nextChecked ? ($('followup-act-next-due')?.value ?? '').trim() : '',
    nextNote: nextChecked ? ($('followup-act-next-note')?.value ?? '').trim() : '',
  };
}

function clinicalDocKeyFromIdentity(identity = {}, fallback = '') {
  const ramq = String(identity.ramq || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (ramq.length >= 4) return `ramq:${ramq}`;
  const first = String(identity.firstName || '').trim().toLowerCase();
  const last = String(identity.lastName || '').trim().toLowerCase();
  const phone = String(identity.phone || '').replace(/\D/g, '');
  if (first && last) return `name:${first}|${last}|${phone}`;
  const full = String(identity.fullName || '').trim().toLowerCase();
  if (full) return `name:${full}|${phone}`;
  return fallback || '';
}

function clinicalDocFollowUpPatientKey(fu, linkedCaseEntry = null) {
  if (linkedCaseEntry?.patientKey) return linkedCaseEntry.patientKey;
  const ramq = String(fu?.patientRamq || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (ramq.length >= 4) return `ramq:${ramq}`;
  const first = String(fu?.patientFirstName || '').trim().toLowerCase();
  const last = String(fu?.patientLastName || '').trim().toLowerCase();
  const phone = String(fu?.patientPhone || '').replace(/\D/g, '');
  if (first && last) return `name:${first}|${last}|${phone}`;
  if (fu?.rxNumber) return `rx:${String(fu.rxNumber).trim().toLowerCase()}`;
  return '';
}

function clinicalDocPickerCases() {
  if (activeVault && !activeVault.locked && activeVault.cases?.size) {
    return [...activeVault.cases.values()];
  }
  return Array.isArray(allCases) ? allCases : [];
}

function clinicalDocPickerFollowUps() {
  if (activeVault && !activeVault.locked && activeVault.followUps?.size) {
    return [...activeVault.followUps.values()];
  }
  return Array.isArray(allFollowUps) ? allFollowUps : [];
}

function listClinicalDocLinkableRecords() {
  const en = isDashEn();
  const cases = clinicalDocPickerCases()
    .slice()
    .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
  const followUps = clinicalDocPickerFollowUps()
    .slice()
    .sort((a, b) => String(b.dueOn || '').localeCompare(String(a.dueOn || '')) || Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
  const caseEntries = new Map();
  const patientMap = new Map();
  const ensurePatientEntry = (key, seed = {}) => {
    if (!key) return null;
    let entry = patientMap.get(key);
    if (!entry) {
      entry = {
        patientKey: key,
        label: seed.label || '',
        ramq: seed.ramq || '',
        phone: seed.phone || '',
        dob: seed.dob || '',
        caseCount: 0,
        followUpCount: 0,
        searchParts: [],
      };
      patientMap.set(key, entry);
    } else {
      if ((seed.label || '').length > entry.label.length) entry.label = seed.label;
      if (!entry.ramq && seed.ramq) entry.ramq = seed.ramq;
      if (!entry.phone && seed.phone) entry.phone = seed.phone;
      if (!entry.dob && seed.dob) entry.dob = seed.dob;
    }
    return entry;
  };
  const consultations = [];
  for (const c of cases) {
    if (!c?.id) continue;
    const identity = c.form?.identity ?? {};
    const answers = c.form?.answers ?? {};
    const label = [identity.firstName, identity.lastName].filter(Boolean).join(' ')
      || identity.fullName
      || c.patientName
      || c.caseCode
      || (en ? 'Consultation' : 'Consultation');
    const reason = String(c.reason || answers.reason || c.form?.reason || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const caseCode = c.caseCode || '';
    const meta = [caseCode, reason].filter(Boolean).join(' · ').slice(0, 110);
    const patientKey = clinicalDocKeyFromIdentity(identity, c.patientLinkId ? `link:${c.patientLinkId}` : '');
    const searchText = [label, caseCode, reason, identity.ramq || c.phone || '', identity.phone || ''].filter(Boolean).join(' ');
    const entry = {
      kind: 'consultation',
      id: c.id,
      caseId: c.id,
      label,
      meta,
      searchText,
      patientKey,
      patientRamq: identity.ramq || '',
      patientPhone: identity.phone || c.phone || '',
    };
    consultations.push(entry);
    caseEntries.set(c.id, entry);
    if (patientKey) {
      const pat = ensurePatientEntry(patientKey, {
        label,
        ramq: identity.ramq || '',
        phone: identity.phone || c.phone || '',
        dob: identity.dob || identity.dateOfBirth || '',
      });
      if (pat) {
        pat.caseCount += 1;
        pat.searchParts.push(searchText);
      }
    }
  }
  const followups = [];
  for (const fu of followUps) {
    if (!fu?.id) continue;
    const linked = fu.caseId ? caseEntries.get(fu.caseId) : null;
    const label = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim()
      || (fu.patientRamq ? `RAMQ ${typeof formatLiveRamq === 'function' ? formatLiveRamq(fu.patientRamq) : fu.patientRamq}` : '')
      || (fu.rxNumber ? `Rx ${fu.rxNumber}` : (en ? 'Clinical follow-up' : 'Suivi clinique'));
    const statusLabel = fu.status === 'completed'
      ? (en ? 'Completed' : 'Terminé')
      : (fu.status === 'cancelled' ? (en ? 'Cancelled' : 'Annulé') : (en ? 'Scheduled' : 'Planifié'));
    const meta = [actLabelText(fu.actType), fu.dueOn || '', statusLabel].filter(Boolean).join(' · ').slice(0, 110);
    const patientKey = clinicalDocFollowUpPatientKey(fu, linked);
    const searchText = [label, meta, linked?.label || '', fu.patientRamq || ''].filter(Boolean).join(' ');
    followups.push({
      kind: 'followup',
      id: fu.id,
      caseId: fu.caseId || '',
      label,
      meta,
      searchText,
      patientKey,
      patientRamq: fu.patientRamq || '',
      patientPhone: fu.patientPhone || '',
      patientDob: '',
    });
    if (patientKey) {
      const pat = ensurePatientEntry(patientKey, {
        label,
        ramq: fu.patientRamq || '',
        phone: fu.patientPhone || '',
        dob: '',
      });
      if (pat) {
        pat.followUpCount += 1;
        pat.searchParts.push(searchText);
      }
    }
  }
  const patients = [...patientMap.values()]
    .map((p) => {
      const metaBits = [
        p.ramq ? `RAMQ ${typeof formatLiveRamq === 'function' ? formatLiveRamq(p.ramq) : p.ramq}` : '',
        p.phone ? `Tél. ${typeof formatLivePhone === 'function' ? formatLivePhone(p.phone) : p.phone}` : '',
        p.caseCount ? `${p.caseCount} ${en ? 'consultation(s)' : 'consultation(s)'}` : '',
        p.followUpCount ? `${p.followUpCount} ${en ? 'follow-up(s)' : 'suivi(s)'}` : '',
      ].filter(Boolean);
      return {
        kind: 'patient',
        id: p.patientKey,
        patientKey: p.patientKey,
        label: p.label || (en ? 'Patient' : 'Patient'),
        meta: metaBits.join(' · '),
        searchText: p.searchParts.join(' '),
        patientRamq: p.ramq,
        patientPhone: p.phone,
        patientDob: p.dob,
      };
    })
    .filter((p) => p.label)
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    consultations: consultations.slice(0, 100),
    followups: followups.slice(0, 100),
    patients: patients.slice(0, 80),
  };
}

async function buildClinicalDocContextForRecord(kind, id) {
  if (kind === 'followup') {
    let fu = activeVault?.followUps?.get?.(id) || allFollowUps.find((item) => item.id === id) || null;
    if (!fu) {
      try {
        const reply = await api('pharmacy-followups');
        if (reply?.ok) {
          allFollowUps = reply.followUps ?? [];
          fu = allFollowUps.find((item) => item.id === id) || null;
        }
      } catch { /* fallback below */ }
    }
    if (!fu) {
      return {
        source: 'followup', followupId: id, caseId: '', patientName: '', patientDob: '', patientRamq: '', patientPhone: '',
      };
    }
    let linkedCase = fu.caseId ? (activeVault?.cases?.get?.(fu.caseId) ?? null) : null;
    if (fu.caseId && !linkedCase?.form) {
      try {
        const reply = await api('pharmacy-case', { id: fu.caseId });
        if (reply?.ok) linkedCase = { ...(linkedCase || {}), ...reply, id: fu.caseId };
      } catch { /* ignore */ }
    }
    return buildClinicalDocContextFromFollowUpData(fu, linkedCase);
  }
  if (kind === 'patient') {
    const cases = clinicalDocPickerCases()
      .filter((c) => c?.id && clinicalDocKeyFromIdentity(c.form?.identity ?? {}, c.patientLinkId ? `link:${c.patientLinkId}` : '') === id)
      .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
    let bestCase = cases[0] || null;
    if (bestCase && !bestCase.form) {
      try {
        const reply = await api('pharmacy-case', { id: bestCase.id });
        if (reply?.ok) bestCase = { ...bestCase, ...reply, id: bestCase.id };
      } catch { /* ignore */ }
    }
    if (bestCase?.form) {
      const ctx = buildClinicalDocContextFromCaseData(bestCase);
      return { ...ctx, source: 'tools', caseId: '', followupId: '' };
    }
    const linkedFu = clinicalDocPickerFollowUps()
      .filter((f) => f?.id && clinicalDocFollowUpPatientKey(f, null) === id)
      .sort((a, b) => String(b.dueOn || '').localeCompare(String(a.dueOn || '')))[0] || null;
    if (linkedFu) {
      const caseForFu = linkedFu.caseId ? (activeVault?.cases?.get?.(linkedFu.caseId) ?? null) : null;
      const ctx = buildClinicalDocContextFromFollowUpData(linkedFu, caseForFu);
      return { ...ctx, source: 'tools', caseId: '', followupId: '' };
    }
    const fallback = listClinicalDocLinkableRecords().patients.find((p) => p.id === id);
    return {
      source: 'tools',
      patientName: fallback?.label || '',
      patientRamq: fallback?.patientRamq || '',
      patientPhone: fallback?.patientPhone || '',
      patientDob: fallback?.patientDob || '',
      reason: '',
      medications: '',
    };
  }
  let c = activeVault?.cases?.get?.(id) || null;
  if (!c) {
    const summary = allCases.find((item) => item.id === id) || null;
    if (summary?.form) c = summary;
  }
  if (!c) {
    try {
      const reply = await api('pharmacy-case', { id });
      if (reply?.ok) c = { id, ...reply };
    } catch { /* ignore */ }
  }
  if (!c) {
    return {
      source: 'consultation', caseId: id, patientName: '', patientDob: '', patientRamq: '', patientPhone: '',
    };
  }
  if (!c.form) {
    try {
      const reply = await api('pharmacy-case', { id: c.id || id });
      if (reply?.ok) c = { ...c, ...reply, id: c.id || id };
    } catch { /* ignore */ }
  }
  return buildClinicalDocContextFromCaseData(c);
}

function formatAttachedDocDate(ts) {
  const ms = Number(ts) || 0;
  if (!ms) return '';
  try { return shortDate(new Date(ms)); } catch { return ''; }
}

function attachedDocKindLabel(kind, en = isDashEn()) {
  if (kind === 'lab') return en ? 'Lab req' : 'Requête labo';
  return en ? 'MD notice' : 'Avis MD';
}

function buildAttachedDocRow(doc, { ownerKind, ownerId, ownerCaseId, tag = '', allowRemove = false, en = isDashEn() }) {
  if (!doc || !doc.id) return null;
  const row = el('div', 'attached-doc-item');
  row.dataset.docId = doc.id;
  row.dataset.docKind = doc.kind === 'lab' ? 'lab' : 'doctor';
  const badge = el('span', `attached-doc-badge is-${doc.kind === 'lab' ? 'lab' : 'doctor'}`, attachedDocKindLabel(doc.kind, en));
  row.append(badge);
  if (tag) row.append(el('span', 'attached-doc-tag small muted', tag));
  const main = el('div', 'attached-doc-main');
  main.append(el('strong', 'attached-doc-title', doc.title || (doc.kind === 'lab' ? (en ? 'Lab requisition' : 'Requête labo') : (en ? 'Doctor notice' : 'Avis médecin'))));
  if (doc.summary) main.append(el('span', 'attached-doc-summary small muted', doc.summary));
  const metaBits = [
    formatAttachedDocDate(doc.updatedAt || doc.createdAt),
    doc.createdBy ? `${en ? 'By' : 'Par'} ${doc.createdBy}${doc.createdByLicense ? ` · OPQ ${doc.createdByLicense}` : ''}` : '',
  ].filter(Boolean);
  if (metaBits.length) main.append(el('span', 'attached-doc-meta small muted', metaBits.join(' · ')));
  row.append(main);
  const actions = el('div', 'attached-doc-actions');
  const openBtn = el('button', 'secondary compact-btn attached-doc-open-btn', en ? 'Open' : 'Ouvrir');
  openBtn.type = 'button';
  openBtn.addEventListener('click', () => { void openAttachedClinicalDoc(ownerKind, ownerId, ownerCaseId, doc); });
  actions.append(openBtn);
  if (allowRemove) {
    const rmBtn = el('button', 'ghost compact-btn attached-doc-rm-btn', '×');
    rmBtn.type = 'button';
    rmBtn.title = en ? 'Remove attachment' : 'Retirer la pièce jointe';
    rmBtn.setAttribute('aria-label', rmBtn.title);
    rmBtn.addEventListener('click', () => { void removeAttachedClinicalDoc(ownerKind, ownerId, doc.id); });
    actions.append(rmBtn);
  }
  row.append(actions);
  return row;
}

function renderCaseAttachedDocs(caseObj) {
  const host = $('case-attached-docs');
  if (!host) return;
  const en = isDashEn();
  const docs = Array.isArray(caseObj?.clinical?.attachedDocs)
    ? caseObj.clinical.attachedDocs.filter((doc) => doc && doc.id)
    : [];
  host.replaceChildren();
  if (!docs.length) {
    host.hidden = true;
    return;
  }
  const head = el('div', 'attached-docs-head');
  head.append(
    el('strong', 'attached-docs-title', en ? 'Attached clinical documents' : 'Documents cliniques joints'),
    el('span', 'attached-docs-count', String(docs.length)),
  );
  const list = el('div', 'attached-docs-list');
  for (const doc of docs) {
    const row = buildAttachedDocRow(doc, {
      ownerKind: 'consultation',
      ownerId: caseObj.id,
      ownerCaseId: caseObj.id,
      allowRemove: true,
      en,
    });
    if (row) list.append(row);
  }
  host.append(head, list);
  host.hidden = false;
}

async function renderFollowUpAttachedDocs(fu) {
  const host = $('followup-attached-docs');
  if (!host) return;
  const en = isDashEn();
  const entries = [];
  const ownDocs = Array.isArray(fu?.attachedDocs) ? fu.attachedDocs.filter((doc) => doc && doc.id) : [];
  for (const doc of ownDocs) {
    entries.push({
      doc,
      ownerKind: 'followup',
      ownerId: fu.id,
      ownerCaseId: fu.caseId || '',
      tag: en ? 'This follow-up' : 'Ce suivi',
      allowRemove: true,
    });
  }
  let linkedCase = fu?.caseId ? (activeVault?.cases?.get?.(fu.caseId) ?? null) : null;
  if (fu?.caseId && !linkedCase?.form) {
    try {
      const reply = await api('pharmacy-case', { id: fu.caseId });
      if (reply?.ok) linkedCase = { ...(linkedCase || {}), ...reply, id: fu.caseId };
    } catch { /* ignore */ }
  }
  const caseDocs = Array.isArray(linkedCase?.clinical?.attachedDocs)
    ? linkedCase.clinical.attachedDocs.filter((doc) => doc && doc.id)
    : [];
  for (const doc of caseDocs) {
    entries.push({
      doc,
      ownerKind: 'consultation',
      ownerId: linkedCase.id || fu.caseId,
      ownerCaseId: linkedCase.id || fu.caseId,
      tag: en ? 'Consultation' : 'Consultation',
      allowRemove: false,
    });
  }
  const patientKey = clinicalDocFollowUpPatientKey(fu, null);
  if (patientKey) {
    const allFus = clinicalDocPickerFollowUps();
    const previous = allFus
      .filter((other) => other && other.id !== fu.id && clinicalDocFollowUpPatientKey(other, null) === patientKey)
      .sort((a, b) => String(b.dueOn || '').localeCompare(String(a.dueOn || '')) || Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
    for (const other of previous) {
      const otherDocs = Array.isArray(other.attachedDocs) ? other.attachedDocs.filter((doc) => doc && doc.id) : [];
      for (const doc of otherDocs) {
        entries.push({
          doc,
          ownerKind: 'followup',
          ownerId: other.id,
          ownerCaseId: other.caseId || '',
          tag: `${en ? 'Previous follow-up' : 'Suivi précédent'}${other.dueOn ? ` · ${other.dueOn}` : ''}`,
          allowRemove: false,
        });
      }
    }
  }
  host.replaceChildren();
  if (!entries.length) {
    host.hidden = true;
    return;
  }
  const head = el('div', 'attached-docs-head');
  head.append(
    el('strong', 'attached-docs-title', en ? 'Clinical documents on file' : 'Documents cliniques au dossier'),
    el('span', 'attached-docs-count', String(entries.length)),
  );
  const list = el('div', 'attached-docs-list');
  for (const entry of entries) {
    const row = buildAttachedDocRow(entry.doc, {
      ownerKind: entry.ownerKind,
      ownerId: entry.ownerId,
      ownerCaseId: entry.ownerCaseId,
      tag: entry.tag,
      allowRemove: entry.allowRemove,
      en,
    });
    if (row) list.append(row);
  }
  host.append(head, list);
  host.hidden = false;
}

async function openAttachedClinicalDoc(ownerKind, ownerId, caseId, doc) {
  if (!doc) return;
  const ctrl = await ensureClinicalDocsMounted();
  if (!ctrl) return;
  let ctx;
  if (ownerKind === 'followup') {
    ctx = await buildClinicalDocContextForRecord('followup', ownerId);
    if (!ctx?.caseId && caseId) ctx = { ...(ctx || {}), caseId };
  } else {
    ctx = await buildClinicalDocContextForRecord('consultation', ownerId);
  }
  if (!ctx.patientName && doc.patientName) ctx.patientName = doc.patientName;
  if (!ctx.patientRamq && doc.patientRamq) ctx.patientRamq = doc.patientRamq;
  if (!ctx.patientDob && doc.patientDob) ctx.patientDob = doc.patientDob;
  ctrl.open(ctx, {
    initialTab: doc.kind === 'lab' ? 'lab' : 'doctor',
    singleMode: true,
    existingDoc: doc,
  });
}

async function removeAttachedClinicalDoc(ownerKind, ownerId, docId) {
  if (!ownerId || !docId) return;
  const reply = await api('pharmacy-clinical-doc-remove', {
    targetKind: ownerKind,
    targetId: ownerId,
    ...(ownerKind === 'consultation' ? { caseId: ownerId } : { followupId: ownerId }),
    docId,
  });
  if (!reply?.ok) {
    result(isDashEn() ? 'Unable to remove attachment.' : 'Impossible de retirer la pièce jointe.');
    return;
  }
  await refreshAttachedDocsAfterMutation({ action: 'remove', targetKind: ownerKind, targetId: ownerId, docId });
  result(isDashEn() ? 'Attachment removed.' : 'Pièce jointe retirée.', true);
}

async function refreshAttachedDocsAfterMutation() {
  try { await loadCases(); } catch { /* ignore */ }
  try { await loadFollowUps(); } catch { /* ignore */ }
  if (selected && $('case-detail') && !$('case-detail').hidden) {
    let docs = null;
    const localCase = activeVault?.cases?.get?.(selected) ?? null;
    if (localCase) docs = Array.isArray(localCase.clinical?.attachedDocs) ? localCase.clinical.attachedDocs : [];
    if (!docs) {
      try {
        const reply = await api('pharmacy-case', { id: selected });
        if (reply?.ok) docs = Array.isArray(reply.clinical?.attachedDocs) ? reply.clinical.attachedDocs : [];
      } catch { /* ignore */ }
    }
    if (Array.isArray(docs)) {
      selectedCase = {
        ...(selectedCase || {}),
        id: selected,
        clinical: { ...((selectedCase && selectedCase.clinical) || {}), attachedDocs: docs },
      };
      renderCaseAttachedDocs(selectedCase);
    }
  }
  if (actingFollowUpId && $('followup-action-dialog')?.open) {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (fu) await renderFollowUpAttachedDocs(fu);
  }
  renderSchedule();
  listCases();
}

async function pingTeamForRecord(link, opts = {}) {
  const fuDlg = $('followup-action-dialog');
  if (fuDlg?.open) showModal(fuDlg, false);
  const targetPanel = opts?.dueDate ? 'agenda' : 'chat';
  panel(targetPanel);
  const ctrl = await ensureLabChatMounted();
  if (!ctrl) return;
  await ctrl.composeForRecord?.(link, { isTask: true, assigneeRole: 'comptoir', ...opts });
}

async function openLinkedRecordFromChat(link) {
  if (!link?.kind || !link?.recordId) return;
  const en = isDashEn();
  const docTabByKind = {
    'lab-req': 'lab',
    'avis-md': 'doctor',
    'patient-plan': 'patient',
    doc: 'doctor',
  };
  if (Object.hasOwn(docTabByKind, link.kind)) {
    const initialTab = docTabByKind[link.kind];
    if (link.subKind === 'followup') {
      if (!allFollowUps.some((f) => f.id === link.recordId)) await loadFollowUps();
      const fu = allFollowUps.find((f) => f.id === link.recordId);
      if (fu) {
        if (fu.dueOn) selectedDay = fu.dueOn;
        panel('schedule');
        renderMonth();
        renderSchedule();
        openFollowUpActionDialog(fu);
        const ctrl = await ensureClinicalDocsMounted();
        const followUpCtx = await buildClinicalDocContextForRecord('followup', fu.id);
        ctrl?.open?.(followUpCtx, { initialTab, singleMode: true });
        return;
      }
    }
    const targetCaseId = link.caseId || link.recordId;
    panel('cases');
    if (!allCases.some((c) => c.id === targetCaseId)) await loadCases();
    const found = allCases.find((c) => c.id === targetCaseId);
    if (!found) {
      result(en ? 'Linked clinical document record is no longer available.' : 'Le dossier lié au document clinique n’est plus disponible.');
      return;
    }
    await openCase(targetCaseId);
    const ctrl = await ensureClinicalDocsMounted();
    ctrl?.open?.(buildClinicalDocContextFromCase(selectedCase || found), { initialTab });
    return;
  }
  if (link.kind === 'consultation') {
    panel('cases');
    if (!allCases.some((c) => c.id === link.recordId)) await loadCases();
    const found = allCases.find((c) => c.id === link.recordId);
    if (!found) {
      result(en ? 'Linked consultation is no longer available.' : 'La consultation liée n’est plus disponible.');
      return;
    }
    await openCase(link.recordId);
    $('case-detail')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (link.kind === 'followup') {
    if (!allFollowUps.some((f) => f.id === link.recordId)) await loadFollowUps();
    const fu = allFollowUps.find((f) => f.id === link.recordId);
    if (fu) {
      if (fu.dueOn) selectedDay = fu.dueOn;
      panel('schedule');
      renderMonth();
      renderSchedule();
      if (fu.status === 'pending') openFollowUpActionDialog(fu);
      else openFollowUpEditDialog(fu);
      return;
    }
    if (link.caseId) {
      panel('cases');
      await openCase(link.caseId);
      return;
    }
    result(en ? 'Linked follow-up is no longer available.' : 'Le suivi lié n’est plus disponible.');
    return;
  }
  if (link.kind === 'vaccination') {
    panel('vaccination');
    const ctrl = await ensureVaccinationMounted();
    await ctrl?.activate?.();
    const opened = ctrl?.openRecord?.({ id: link.recordId, subKind: link.subKind || 'appointment' });
    if (!opened) {
      result(en ? 'Linked vaccination record is no longer available.' : 'Le dossier de vaccination lié n’est plus disponible.');
    }
  }
}

function panel(name, { sync = true } = {}) {
  const domPanel = name === 'agenda' ? 'chat' : name;
  for (const id of ['schedule', 'cases', 'vaccination', 'history', 'tools', 'settings', 'patients', 'chat', 'assistant']) {
    const node = $(`${id}-panel`);
    if (node) node.hidden = id !== domPanel;
  }
  for (const button of document.querySelectorAll('[data-panel]')) {
    const isActive = button.dataset.panel === name;
    button.setAttribute('aria-pressed', String(isActive));
    if (isActive && typeof button.scrollIntoView === 'function') {
      try { button.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' }); } catch { /* ignore */ }
    }
  }
  try {
    const curHash = String(window.location?.hash || '');
    if (!curHash || curHash === '#' || curHash.startsWith('#panel=')) {
      const targetHash = `#panel=${encodeURIComponent(name)}`;
      if (curHash !== targetHash && typeof window.history?.replaceState === 'function') {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
      }
    }
  } catch { /* ignore in non-browser/restricted contexts */ }
  if (name === 'cases') clearCasesBadge();
  if (sync && (name === 'cases' || name === 'schedule' || name === 'chat' || name === 'agenda') && activeVault && !activeVault.locked) {
    const isCloudAdapter = activeVault.adapter?.kind === 'hybrid' || activeVault.adapter?.kind === 'remote';
    if (!activeVault._inboxSocketOpen || isCloudAdapter) {
      const now = Date.now();
      if (now - lastPanelCloudSyncAt >= 30_000) {
        lastPanelCloudSyncAt = now;
        void activeVault.syncNow?.({ forceCloud: true });
      }
    }
  }
  if (name === 'schedule') {
    syncScheduleViewUi();
    populateSlotSelect('quick-time', $('quick-date')?.value || selectedDay, selectedSlotStartsAt);
  }
  if (name === 'settings') {
    syncSettingsAdminGate();
    if (!$('opening-hours-grid')?.children?.length) renderOpeningHours();
    void renderSettingsQrStudio();
    renderSettingsStats();
    void loadAiSettingsStatus();
    setSettingsTab(activeSettingsTab);
  }
  if (name === 'patients') {
    renderPatientsPanel();
  }
  if (name === 'tools') {
    void ensureExtraToolsMounted().then((ctrl) => {
      if ($('tools-panel') && !$('tools-panel').hidden) ctrl?.activate?.();
    });
  }
  if (name === 'chat' || name === 'agenda') {
    const targetMode = name === 'agenda' ? 'agenda' : 'chat';
    void ensureLabChatMounted().then((ctrl) => {
      if ($('chat-panel') && !$('chat-panel').hidden) void ctrl?.activate?.(targetMode);
    });
  }
  if (name === 'assistant') {
    void ensureAiAssistantMounted().then((ctrl) => {
      if ($('assistant-panel') && !$('assistant-panel').hidden) void ctrl?.activate?.();
    });
  }
  if (name === 'vaccination') {
    void ensureVaccinationMounted().then((ctrl) => {
      if ($('vaccination-panel') && !$('vaccination-panel').hidden) ctrl?.activate?.();
    });
  } else {
    vaccController?.deactivate?.();
  }
  if (typeof globalThis.scrollTo === 'function') {
    globalThis.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function setSettingsTab(name, { focus = false } = {}) {
  const normalizedName = name === 'hours' ? 'pharmacy' : name;
  const tabs = Array.from(document.querySelectorAll?.('#settings-tabs [role="tab"]') ?? []);
  const visibleTabs = tabs.filter((btn) => !btn.hidden);
  if (!visibleTabs.length) return;
  const target = visibleTabs.find((btn) => btn.dataset.settingsTab === normalizedName)
    || visibleTabs.find((btn) => btn.dataset.settingsTab === 'pharmacy')
    || visibleTabs[0];
  activeSettingsTab = target.dataset.settingsTab || 'pharmacy';
  for (const btn of tabs) {
    const isActive = btn === target;
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
    btn.classList?.toggle?.('is-active', isActive);
  }
  for (const pane of document.querySelectorAll?.('#settings-panel [role="tabpanel"]') ?? []) {
    pane.hidden = pane.dataset.settingsPane !== activeSettingsTab;
  }
  if (focus) target.focus?.();
  if (activeSettingsTab === 'pharmacy' && !$('opening-hours-grid')?.children?.length) {
    renderOpeningHours();
  } else if (activeSettingsTab === 'accueil') {
    void renderSettingsQrStudio();
  } else if (activeSettingsTab === 'ai') {
    void loadAiSettingsStatus();
  } else if (activeSettingsTab === 'stats') {
    renderSettingsStats();
  }
}

function showModal(dialog, open) {
  if (!dialog) return;
  if (open) {
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  } else {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
}

function openClaimView({ focus = 'ref' } = {}) {
  panel('cases');
  const claimPanel = $('claim-panel');
  if (claimPanel) claimPanel.hidden = false;
  if ($('claim-ref') && !$('claim-ref').value.trim()) $('claim-ref').value = pending;
  updateClaimPinVisibility();
  showModal($('claim-dialog'), true);
  const target = focus === 'pin' ? $('claim-pin') : focus === 'confirm' ? $('claim-confirm') : $('claim-ref');
  target?.focus?.({ preventScroll: true });
}

function makeUrgencyPill(urgency, isCompleted = false) {
  const pill = document.createElement('span');
  pill.className = 'urgency-pill';
  if (isCompleted) {
    pill.dataset.status = 'completed';
    pill.textContent = isDashEn() ? 'Completed' : 'Complété';
  } else if (urgency === 'urgent' || urgency === 'semi-urgent') {
    pill.dataset.urgency = urgency;
    pill.textContent = urgencyLabel(urgency);
  } else {
    pill.hidden = true;
  }
  return pill;
}

function setUrgentToggle(btnId, hiddenInputId, urgency) {
  const isUrgent = urgency === 'urgent';
  const btn = $(btnId);
  if (btn) btn.setAttribute('aria-pressed', String(isUrgent));
  if (hiddenInputId && $(hiddenInputId)) $(hiddenInputId).value = isUrgent ? 'urgent' : 'non-urgent';
}

function markTableauFieldInvalid(node, invalid) {
  if (!node) return;
  const wrap = node.closest?.('.field') ?? node.closest?.('.consent');
  if (invalid) {
    node.setAttribute?.('aria-invalid', 'true');
    wrap?.classList?.add('field-invalid');
  } else {
    node.removeAttribute?.('aria-invalid');
    wrap?.classList?.remove('field-invalid');
  }
}

function updateDetailUrgencyBadge(urgency, isCompleted = false) {
  const badge = $('case-detail-urgency-badge');
  if (!badge) return;
  if (isCompleted) {
    badge.hidden = false;
    badge.dataset.status = 'completed';
    delete badge.dataset.urgency;
    badge.textContent = isDashEn() ? 'Completed' : 'Complété';
  } else if (urgency === 'urgent' || urgency === 'semi-urgent') {
    badge.hidden = false;
    delete badge.dataset.status;
    badge.dataset.urgency = urgency;
    badge.textContent = urgencyLabel(urgency);
  } else {
    delete badge.dataset.status;
    delete badge.dataset.urgency;
    badge.textContent = '';
    badge.hidden = true;
  }
}

// ---- 1-click color-coded urgency radiogroup -------------------------------------------------
function setUrgencyGroup(groupId, urgency) {
  if (groupId === 'case-urgency-group') {
    setUrgentToggle('case-urgent-toggle', null, urgency);
    return;
  }
  const level = URGENCY_LABELS[urgency] ? urgency : 'non-urgent';
  const group = $(groupId);
  if (!group) return;
  for (const button of group.querySelectorAll?.('[data-urgency-choice]') ?? []) {
    const active = button.dataset.urgencyChoice === level;
    button.setAttribute('aria-checked', String(active));
    button.setAttribute('aria-pressed', String(active));
    if (button.classList) button.classList.toggle('is-selected', active);
  }
}

function wireUrgencyGroup(groupId, onChange) {
  const group = $(groupId);
  if (!group) return;
  for (const button of group.querySelectorAll?.('[data-urgency-choice]') ?? []) {
    button.addEventListener('click', () => {
      setUrgencyGroup(groupId, button.dataset.urgencyChoice);
      onChange?.(button.dataset.urgencyChoice);
    });
  }
}

function setStageCollapsed(sectionId, collapsed) {
  const section = $(sectionId);
  if (!section) return;
  const isCollapsed = Boolean(collapsed);
  section.classList?.toggle('is-collapsed', isCollapsed);
  const btn = section.querySelector?.(`.stage-collapse-btn[data-collapse-section="${sectionId}"]`);
  if (btn) btn.setAttribute('aria-expanded', String(!isCollapsed));
  const body = $(`${sectionId}-body`);
  if (body && 'inert' in body) body.inert = isCollapsed;
}

function focusSection(id) {
  const section = $(id);
  if (!section) return;
  if (section.classList?.contains('is-collapsed')) setStageCollapsed(id, false);
  section.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  section.focus?.({ preventScroll: true });
  section.classList?.add('section-flash');
  const timer = globalThis.setTimeout?.(() => section.classList?.remove('section-flash'), 1200);
  if (timer === undefined) section.classList?.remove('section-flash');
}

function advanceToStage(fromSectionId, toSectionId) {
  const openSeq = caseOpenSeq;
  const wasCollapsed = Boolean($(fromSectionId)?.classList?.contains('is-collapsed'));
  setStageCollapsed(fromSectionId, true);
  if (toSectionId) setStageCollapsed(toSectionId, false);
  if (!toSectionId) return;
  const reducedMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const delayMs = wasCollapsed || reducedMotion ? 0 : 230;
  const scrollTarget = () => {
    if (openSeq !== caseOpenSeq || !selected) return;
    const next = $(toSectionId);
    if (!next) return;
    next.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
    next.focus?.({ preventScroll: true });
    next.classList?.add('section-flash');
    const flashTimer = globalThis.setTimeout?.(() => next.classList?.remove('section-flash'), 1200);
    if (flashTimer === undefined) next.classList?.remove('section-flash');
  };
  if (delayMs > 0 && typeof globalThis.setTimeout === 'function') {
    globalThis.setTimeout(scrollTarget, delayMs);
  } else {
    scrollTarget();
  }
}

function weekdayKeyForDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? ''));
  if (!m) return 'mon';
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)).getUTCDay();
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][day];
}

function generateAvailableSlots(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr ?? ''))) return { open: false, slots: [] };
  const cfg = openingHours?.days?.[weekdayKeyForDate(dateStr)];
  if (!cfg?.open) return { open: false, slots: [] };
  const step = Number(openingHours?.slotMinutes || 30);
  const toMin = (hhmm) => {
    const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm ?? ''));
    return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  };
  const startMin = toMin(cfg.start);
  const endMin = toMin(cfg.end);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || step <= 0 || startMin >= endMin) {
    return { open: false, slots: [] };
  }
  const booked = new Set([
    ...allCases.filter((c) => c.status !== 'cancelled' && Number.isFinite(c.appointmentAt)).map((c) => Number(c.appointmentAt)),
    ...allFollowUps.filter((f) => f.status === 'pending' && Number.isFinite(f.appointmentAt)).map((f) => Number(f.appointmentAt)),
  ]);
  const slots = [];
  for (let min = startMin; min < endMin; min += step) {
    const ts = torontoEpoch(`${dateStr}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`);
    if (!Number.isSafeInteger(ts) || booked.has(ts)) continue;
    slots.push({ startsAt: ts, label: timeLabel(new Date(ts)) });
  }
  return { open: true, slots };
}

function populateSlotSelect(selectId, dateStr, preferred = 0) {
  const select = $(selectId);
  if (!select) return;
  const en = isDashEn();
  const { open, slots } = generateAvailableSlots(dateStr);
  const previous = select.value;
  select.replaceChildren();
  select.append(new Option(
    !open
      ? (en ? 'Pharmacy closed' : 'Pharmacie fermée')
      : (slots.length ? '—' : (en ? 'No available slots' : 'Aucun créneau disponible')),
    '',
  ));
  for (const slot of slots) {
    select.append(new Option(slot.label, String(slot.startsAt)));
  }
  const target = preferred ? String(preferred) : previous;
  if (target && [...select.options].some((o) => o.value === target)) select.value = target;
  else select.value = '';
}

function renderOpeningHours() {
  const host = $('opening-hours-grid');
  if (!host) return;
  const en = isDashEn();
  if ($('hours-slot-minutes')) $('hours-slot-minutes').value = String(openingHours.slotMinutes ?? 30);
  host.replaceChildren();
  for (const { key, label, en: enLabel } of WEEK_DAYS) {
    const cfg = openingHours.days?.[key] ?? DEFAULT_HOURS.days[key];
    const row = document.createElement('div');
    row.className = 'hours-row';
    const nameEl = document.createElement('strong');
    nameEl.textContent = en ? enLabel : label;
    const checkWrap = document.createElement('label');
    checkWrap.className = 'inline-check';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.dataset.hoursDay = key;
    check.checked = Boolean(cfg.open);
    const span = document.createElement('span');
    span.textContent = cfg.open ? (en ? 'Open' : 'Ouvert') : (en ? 'Closed' : 'Fermée');
    const startInput = document.createElement('input');
    startInput.type = 'time';
    startInput.value = cfg.start ?? '09:00';
    startInput.dataset.hoursStart = key;
    startInput.disabled = !cfg.open;
    const endInput = document.createElement('input');
    endInput.type = 'time';
    endInput.value = cfg.end ?? '18:00';
    endInput.dataset.hoursEnd = key;
    endInput.disabled = !cfg.open;
    check.addEventListener('change', () => {
      const openNow = isDashEn();
      span.textContent = check.checked ? (openNow ? 'Open' : 'Ouvert') : (openNow ? 'Closed' : 'Fermée');
      startInput.disabled = !check.checked;
      endInput.disabled = !check.checked;
    });
    checkWrap.append(check, span);
    row.append(nameEl, checkWrap, startInput, endInput);
    host.append(row);
  }
}

function parseAddressFallback(address) {
  const raw = String(address ?? '').trim();
  const match = /^([^,]+),\s*([^,]+),\s*QC\s+([A-Z]\d[A-Z]\s?\d[A-Z]\d)$/i.exec(raw);
  if (!match) return { street: raw, city: '', postalCode: '' };
  const compact = match[3].toUpperCase().replace(/\s+/g, '');
  return {
    street: match[1].trim(),
    city: match[2].trim(),
    postalCode: compact.length === 6 ? `${compact.slice(0, 3)} ${compact.slice(3)}` : match[3].trim(),
  };
}

function formatDashPhone(value) {
  const raw = String(value ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    return `1-${digits.slice(1, 4)}-${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

function populatePharmacyProfile(pharmacy) {
  if (!pharmacy) return;
  currentPharmacy = { ...(currentPharmacy ?? {}), ...pharmacy };
  currentPharmacyProfile = { ...(currentPharmacyProfile ?? {}), ...pharmacy };
  text('address', pharmacy.address || pharmacy.name || '');
  text('profile-phone', pharmacy.phone
    ? (isDashEn() ? `Phone: ${formatDashPhone(pharmacy.phone)}` : `Téléphone : ${formatDashPhone(pharmacy.phone)}`)
    : '—');
  const fallback = (!pharmacy.street || !pharmacy.city || !pharmacy.postalCode)
    ? parseAddressFallback(pharmacy.address) : {};
  if ($('profile-name')) $('profile-name').value = pharmacy.name || '';
  if ($('profile-applicant')) $('profile-applicant').value = pharmacy.applicantName || '';
  if ($('profile-street')) $('profile-street').value = pharmacy.street || fallback.street || '';
  if ($('profile-city')) $('profile-city').value = pharmacy.city || fallback.city || '';
  if ($('profile-province')) $('profile-province').value = pharmacy.province || 'QC';
  if ($('profile-postal')) $('profile-postal').value = pharmacy.postalCode || fallback.postalCode || '';
  if ($('profile-phone-input')) $('profile-phone-input').value = formatDashPhone(pharmacy.phone || '');
  if ($('profile-fax')) $('profile-fax').value = formatDashPhone(pharmacy.fax || '');
  if ($('profile-email')) $('profile-email').value = pharmacy.email || '';
  const byok = getByokState();
  if ($('byok-email-sender') && !byok.pharmacySenderEmail && document.activeElement !== $('byok-email-sender')) {
    $('byok-email-sender').value = pharmacy.email || '';
  }
  syncSettingsOverviewStrip();
}

async function loadProfile() {
  const reply = await api('pharmacy-profile');
  if (reply?.ok && reply.pharmacy) {
    populatePharmacyProfile(reply.pharmacy);
  }
}

async function settings() {
  terms = await api('pharmacy-terms');
  if (!terms.ok) return;
  if ($('callbacks')) $('callbacks').checked = terms.callbacks;
  if ($('claim-terms')) $('claim-terms').checked = terms.accepted;
  if ($('settings-terms')) $('settings-terms').checked = terms.accepted;
  for (const item of document.querySelectorAll('.terms-version')) item.textContent = terms.version;
}

async function loadHours() {
  const reply = await api('pharmacy-hours');
  if (reply?.ok && reply.openingHours) {
    openingHours = reply.openingHours;
  }
  renderOpeningHours();
  populateSlotSelect('quick-time', $('quick-date')?.value || selectedDay, selectedSlotStartsAt);
}

async function loadCases() {
  const reply = await api('pharmacy-cases');
  if (!reply.ok) {
    allCases = [];
    result('Consultations indisponibles.');
    return false;
  }
  allCases = (reply.cases ?? []).map((item) => ({ ...item }));
  const nextIds = new Set(allCases.map((item) => item.id).filter(Boolean));
  if (knownCaseIds === null) {
    for (const id of nextIds) notifiedIncomingIds.add(id);
  } else {
    const newlyArrived = allCases.filter(
      (item) => item?.id && !knownCaseIds.has(item.id) && !notifiedIncomingIds.has(item.id) && !closed.has(item.status),
    );
    if (newlyArrived.length) {
      const hiddenOrAway = (typeof document !== 'undefined' && Boolean(document.hidden))
        || !$('cases-panel')
        || $('cases-panel').hidden;
      if (hiddenOrAway) {
        unreadCaseCount += newlyArrived.length;
        updateCasesBadge();
      }
      showIncomingToast(newlyArrived[0]);
      for (const item of newlyArrived) {
        notifiedIncomingIds.add(item.id);
      }
    }
  }
  knownCaseIds = nextIds;
  return true;
}

function loadIncomingAlertPrefs() {
  try {
    const raw = globalThis.localStorage?.getItem?.(INCOMING_ALERT_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        sound: parsed?.sound !== false,
        desktop: parsed?.desktop === true,
      };
    }
  } catch { /* ignore storage restrictions */ }
  return { sound: true, desktop: false };
}

function saveIncomingAlertPrefs(prefs) {
  try {
    globalThis.localStorage?.setItem?.(INCOMING_ALERT_PREFS_KEY, JSON.stringify({
      sound: prefs?.sound !== false,
      desktop: prefs?.desktop === true,
    }));
  } catch { /* ignore storage restrictions */ }
}

function playIncomingChime() {
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof Ctor !== 'function') return;
  try {
    const ctx = new Ctor();
    const now = ctx.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.09;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.15);
    });
    setTimeout(() => { try { void ctx.close?.(); } catch { /* ignore */ } }, 500)?.unref?.();
  } catch { /* AudioContext blocked or unsupported */ }
}

function sendDesktopIncomingNotification(item = null, { isTest = false } = {}) {
  const prefs = loadIncomingAlertPrefs();
  if (!prefs.desktop && !isTest) return false;
  if (typeof Notification !== 'function' || Notification.permission !== 'granted') return false;
  const en = isDashEn();
  const title = en ? 'Pharmasoins — New request' : 'Pharmasoins — Nouvelle demande';
  const codePart = !isTest && item?.caseCode ? ` (${item.caseCode})` : '';
  const body = isTest
    ? (en ? 'Desktop alert test (no patient data shown).' : 'Test de notification de bureau (aucune donnée nominative affichée).')
    : (en
      ? `A new consultation request has arrived${codePart}. Open Consultations to review.`
      : `Une nouvelle demande de consultation est arrivée${codePart}. Ouvrez Consultations pour la traiter.`);
  try {
    const tag = isTest ? 'ps-incoming-test' : (item?.id ? `ps-case-${item.id}` : 'ps-incoming');
    const notif = new Notification(title, { body, tag, renotify: false });
    notif.onclick = () => {
      try { globalThis.focus?.(); } catch { /* ignore */ }
      try { notif.close?.(); } catch { /* ignore */ }
      panel('cases');
      if (!isTest && item?.id) void openCase(item.id);
    };
    return true;
  } catch {
    return false;
  }
}

function isWorkstationAlertLeader() {
  if (!activeVault?._tabLeader) return true;
  return Boolean(activeVault._tabLeader._leader);
}

function triggerIncomingFeedback(item = null) {
  if (!isWorkstationAlertLeader()) return;
  const prefs = loadIncomingAlertPrefs();
  if (prefs.sound) playIncomingChime();
  if (prefs.desktop) sendDesktopIncomingNotification(item);
}

function syncIncomingAlertsUi(customMessage = '') {
  const prefs = loadIncomingAlertPrefs();
  if ($('alert-sound-enabled')) $('alert-sound-enabled').checked = prefs.sound;
  if ($('alert-desktop-enabled')) {
    const granted = typeof Notification === 'function' && Notification.permission === 'granted';
    $('alert-desktop-enabled').checked = Boolean(prefs.desktop && (granted || typeof Notification !== 'function'));
  }
  const statusEl = $('alert-desktop-status');
  if (!statusEl) return;
  const en = isDashEn();
  if (customMessage) {
    statusEl.textContent = customMessage;
    return;
  }
  if (typeof Notification !== 'function') {
    statusEl.textContent = en
      ? 'Desktop notifications are unavailable in this browser. The tab title and chime remain active.'
      : 'Les notifications de bureau ne sont pas prises en charge sur ce navigateur. Le titre d’onglet et le son restent actifs.';
    return;
  }
  if (Notification.permission === 'denied') {
    statusEl.textContent = en
      ? 'Browser notification permission is blocked in site settings (no patient data would ever be shown).'
      : 'Permission bloquée dans les réglages du navigateur (aucune donnée nominative n’est jamais affichée).';
    return;
  }
  statusEl.textContent = en
    ? 'No patient-identifying information (name, RAMQ, reason) is ever shown in desktop notifications.'
    : 'Aucune donnée nominative (nom, RAMQ, motif) n’est affichée dans la notification de bureau.';
}

function baseDocumentTitle() {
  return isDashEn() ? 'Pharmacy Dashboard — Pharmasoins' : INITIAL_DOCUMENT_TITLE;
}

function updateCasesBadge() {
  const badge = $('cases-badge');
  if (badge) {
    badge.hidden = unreadCaseCount <= 0;
    badge.textContent = unreadCaseCount > 99 ? '99+' : String(unreadCaseCount);
  }
  if (typeof document !== 'undefined' && prevCasePrintTitle === null) {
    const base = baseDocumentTitle();
    const prefix = unreadCaseCount > 0 ? `(${unreadCaseCount > 99 ? '99+' : unreadCaseCount}) ` : '';
    document.title = `${prefix}${base}`;
  }
}

function clearCasesBadge() {
  unreadCaseCount = 0;
  updateCasesBadge();
  dismissIncomingToast();
}

function dismissIncomingToast() {
  if (incomingToastTimer && typeof clearTimeout === 'function') {
    clearTimeout(incomingToastTimer);
    incomingToastTimer = null;
  }
  if ($('incoming-toast')) $('incoming-toast').hidden = true;
}

function showIncomingToast(item) {
  if (item?.id && !notifiedIncomingIds.has(item.id)) {
    notifiedIncomingIds.add(item.id);
    triggerIncomingFeedback(item);
  }
  const toast = $('incoming-toast');
  if (!toast || !item) return;
  const titleEl = $('incoming-toast-title');
  const detailEl = $('incoming-toast-detail');
  const en = isDashEn();
  if (titleEl) {
    titleEl.textContent = item.patientName
      ? (en ? `New request — ${item.patientName}` : `Nouvelle demande — ${item.patientName}`)
      : (en ? 'New request received' : 'Nouvelle demande reçue');
  }
  if (detailEl) {
    detailEl.textContent = [item.reason, item.caseCode].filter(Boolean).join(' · ')
      || (en ? 'Open the Consultations tab.' : 'Consultez l’onglet Consultations.');
  }
  latestIncomingCaseId = item.id || '';
  if ($('incoming-toast-open')) $('incoming-toast-open').hidden = !latestIncomingCaseId;
  toast.hidden = false;
  if (incomingToastTimer && typeof clearTimeout === 'function') {
    clearTimeout(incomingToastTimer);
    incomingToastTimer = null;
  }
}

function handleVaultInboxReceived(item) {
  const patientName = item?.patientName
    || [item?.form?.identity?.firstName, item?.form?.identity?.lastName].filter(Boolean).join(' ')
    || item?.form?.identity?.fullName
    || '';
  const reason = item?.reason || item?.form?.answers?.reason || '';
  const code = item?.caseCode || (item?.approach === 'tablet' ? 'kiosque' : 'en ligne');
  result(item?.approach === 'tablet'
    ? `Nouvelle demande reçue depuis la tablette (${code}).`
    : `Nouvelle demande patient reçue (${code}).`);
  const alreadyNotified = Boolean(item?.id && notifiedIncomingIds.has(item.id));
  const hiddenOrAway = (typeof document !== 'undefined' && Boolean(document.hidden))
    || !$('cases-panel')
    || $('cases-panel').hidden;
  if (!alreadyNotified && hiddenOrAway) {
    unreadCaseCount += 1;
    updateCasesBadge();
  }
  showIncomingToast({ ...item, patientName, reason });
}

async function pollIncomingCases() {
  if (($('dashboard')?.hidden ?? true) || activeVault?.locked) return;
  if (typeof document?.visibilityState === 'string' && document.visibilityState === 'hidden') return;
  const prevSize = knownCaseIds ? knownCaseIds.size : 0;
  const ok = await loadCases();
  if (!ok) return;
  const changed = knownCaseIds && knownCaseIds.size !== prevSize;
  if (changed || !$('incoming-toast')?.hidden) {
    listCases();
    renderMonth();
    renderSchedule();
    renderHistory();
  }
}

function startIncomingPoll() {
  if (incomingPollTimer && typeof clearInterval === 'function') {
    clearInterval(incomingPollTimer);
    incomingPollTimer = null;
  }
  if (typeof setInterval === 'function') {
    incomingPollTimer = setInterval(() => {
      void pollIncomingCases();
    }, 10000);
  }
  if (!incomingVisibilityBound && typeof document?.addEventListener === 'function') {
    incomingVisibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void pollIncomingCases();
    });
  }
}

function stopIncomingPoll() {
  if (incomingPollTimer && typeof clearInterval === 'function') {
    clearInterval(incomingPollTimer);
    incomingPollTimer = null;
  }
  knownCaseIds = null;
  notifiedIncomingIds.clear();
  unreadCaseCount = 0;
  latestIncomingCaseId = '';
  updateCasesBadge();
  dismissIncomingToast();
}

async function loadFollowUps() {
  const reply = await api('pharmacy-followups');
  allFollowUps = reply?.ok ? (reply.followUps ?? []) : [];
}

function normalizeCategory(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'travel' || raw === 'voyage' || raw === 'sante-voyage' || raw === 'santé-voyage') return 'voyage';
  if (raw === 'new-rx' || raw === 'new-dossier' || raw === 'nouveau-dossier' || raw === 'nouveau') return 'nouveau-dossier';
  if (raw === 'vaccin' || raw === 'vaccination') return 'vaccination';
  if (raw === 'cou' || raw === 'contraception' || raw === 'contraception-urgence') return 'cou';
  return CATEGORY_DEFS[raw] ? raw : 'consultation';
}

function caseCategory(item) {
  return normalizeCategory(
    item?.category
    ?? item?.form?.answers?.category
    ?? item?.intent
    ?? (item?.kind === 'new-rx' ? 'nouveau-dossier' : ''),
  );
}

function makeCategoryPill(item) {
  const category = caseCategory(item);
  const pill = el('span', 'cat-pill', categoryLabel(category));
  pill.dataset.cat = category;
  return pill;
}

function followUpCategory(followUp) {
  const act = String(followUp?.actType ?? '').toLowerCase();
  if (act.includes('vaccin')) return 'vaccination';
  if (act.includes('voyage')) return 'voyage';
  return 'consultation';
}

function priorityLaneFor(item, kind = 'case') {
  if (kind === 'followup') {
    return item?.status === 'completed' ? 'completed' : 'followup';
  }
  if (closed.has(item?.status)) return 'completed';
  if (item?.callbackRequested || item?.callback || item?.approach === 'phone') return 'phone-callback';
  if (item?.urgency === 'urgent') return 'onsite-urgent';
  if (['web', 'counter', 'assisted', 'tablet'].includes(item?.approach)) return 'onsite-urgent';
  return 'onsite-urgent';
}

function listCases() {
  const listEl = $('case-list');
  if (!listEl) return;
  const group = $('case-group')?.value || 'open';
  const urgencySelect = $('case-urgency-filter')?.value;
  if (urgencySelect) caseUrgencyFilter = urgencySelect;
  const sort = $('case-sort')?.value || 'urgency';
  const query = normSearch($('case-search')?.value ?? '');
  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
  listEl.replaceChildren();

  let shown = allCases.filter(({ status }) => (group === 'all' ? true : closed.has(status) === (group === 'closed')));
  if (caseUrgencyFilter === 'urgent') {
    shown = shown.filter((item) => (item.urgency ?? 'non-urgent') === 'urgent');
  } else if (caseUrgencyFilter !== 'all') {
    shown = shown.filter((item) => (item.urgency ?? 'non-urgent') === caseUrgencyFilter);
  }
  if (tokens.length) {
    shown = shown.filter((item) => {
      const hay = normSearch(item.searchText || [item.patientName, item.reason, item.phone, item.caseCode, item.id].filter(Boolean).join(' '));
      return tokens.every((token) => hay.includes(token));
    });
  }
  shown = shown.slice().sort((left, right) => {
    if (sort === 'recent') return updatedMs(right) - updatedMs(left);
    if (sort === 'oldest') return updatedMs(left) - updatedMs(right);
    const byUrgency = urgencyRank(left.urgency) - urgencyRank(right.urgency);
    return byUrgency !== 0 ? byUrgency : updatedMs(right) - updatedMs(left);
  });

  const detailOpen = Boolean(selected && !$('case-detail')?.hidden);
  $('cases-panel')?.classList?.toggle('has-open-case', detailOpen);
  syncCasesListCollapsedUi();

  for (const item of shown) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'case-card-btn';
    button.dataset.caseId = item.id;
    button.dataset.urgency = closed.has(item.status) ? 'closed' : (URGENCY_LABELS[item.urgency] ? item.urgency : 'non-urgent');
    button.dataset.priorityLane = priorityLaneFor(item);
    row.dataset.priorityLane = button.dataset.priorityLane;
    const isActive = item.id === selected;
    row.classList?.toggle('is-active-row', isActive && detailOpen);
    if (isActive) {
      button.classList?.add('is-active');
      button.setAttribute('aria-current', 'true');
    }

    const head = el('span', 'case-card-head');
    head.append(el('strong', 'case-card-name', item.patientName || (isDashEn() ? 'Unnamed patient' : 'Patient sans nom')));
    head.append(makeUrgencyPill(item.urgency, item.status === 'done'));
    head.append(makeCategoryPill(item));
    if (isActive) head.append(el('span', 'case-card-open-tag', isDashEn() ? 'Open' : 'Ouvert'));
    head.append(el('span', 'case-chip', approachFormLabel(item.approach)));
    head.append(el('span', 'case-chip case-chip-status', cardStatusLabel(item)));

    const appointment = appointmentDate(item);
    const meta = [
      appointment ? `${isDashEn() ? 'Appointment' : 'Rendez-vous'} ${shortDate(appointment)} ${timeLabel(appointment)}` : null,
      compactWhen(item.updatedAt ?? item.createdAt),
    ].filter(Boolean).join(' · ');
    head.append(el('span', 'case-card-time', meta));
    button.append(head);
    if (item.reason) button.append(el('span', 'case-card-reason', item.reason));

    button.addEventListener('click', () => void openCase(item.id));
    row.append(button);
    listEl.append(row);
  }
  if (!shown.length) {
    const row = document.createElement('li');
    row.textContent = isDashEn() ? 'No consultations.' : 'Aucune consultation.';
    listEl.append(row);
  }
  if ($('patients-panel') && !$('patients-panel').hidden) renderPatientsPanel();
}

function activeScheduleRange() {
  const start = validIsoDate(selectedDay) ? selectedDay : dayKey(new Date());
  const hasEnd = validIsoDate(selectedEndDay) && selectedEndDay > start;
  return { start, end: hasEnd ? selectedEndDay : start, isRange: hasEnd };
}

function isDayInScheduleRange(isoDay) {
  if (!isoDay) return false;
  const { start, end } = activeScheduleRange();
  return isoDay >= start && isoDay <= end;
}

function scheduleRangeDayCount() {
  const { start, end } = activeScheduleRange();
  if (end === start) return 1;
  const msA = Date.parse(`${start}T12:00:00Z`);
  const msB = Date.parse(`${end}T12:00:00Z`);
  return Math.max(1, Math.round((msB - msA) / 86_400_000) + 1);
}

function formatRangeHeading(startIso, endIso, en) {
  const loc = en ? 'en-CA' : 'fr-CA';
  const dStart = new Date(`${startIso}T12:00:00`);
  const dEnd = new Date(`${endIso}T12:00:00`);
  const days = scheduleRangeDayCount();
  try {
    const shortFmt = new Intl.DateTimeFormat(loc, { timeZone: TORONTO, month: 'short', day: 'numeric' });
    const endFmt = new Intl.DateTimeFormat(loc, { timeZone: TORONTO, month: 'short', day: 'numeric', year: 'numeric' });
    return en
      ? `${shortFmt.format(dStart)} → ${endFmt.format(dEnd)} (${days} days)`
      : `${shortFmt.format(dStart)} → ${endFmt.format(dEnd)} (${days} jours)`;
  } catch {
    return `${startIso} → ${endIso} (${days} ${en ? 'days' : 'jours'})`;
  }
}

function collectScheduleCounts() {
  const counts = new Map();
  for (const item of allCases) {
    const date = appointmentDate(item);
    if (!date) continue;
    const key = dayKey(date);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const fu of allFollowUps) {
    if (fu.status !== 'pending') continue;
    const key = Number.isFinite(fu.appointmentAt) ? dayKey(new Date(fu.appointmentAt)) : fu.dueOn;
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function syncRangeToolbarUi() {
  const en = isDashEn();
  const range = activeScheduleRange();
  const pill = $('schedule-range-pill');
  const clearBtn = $('schedule-range-clear');
  if (pill) {
    pill.hidden = !range.isRange;
    if (range.isRange) {
      const days = scheduleRangeDayCount();
      pill.textContent = `→ ${range.end} (${days} ${en ? 'd' : 'j'})`;
      pill.title = en ? 'Edit selected date range' : 'Modifier la plage de dates sélectionnée';
    }
  }
  if (clearBtn) {
    clearBtn.hidden = !range.isRange;
    clearBtn.setAttribute('aria-label', en ? 'Return to single date' : 'Revenir à un seul jour');
    clearBtn.title = en ? 'Return to single date' : 'Revenir à un seul jour';
  }
  const prevBtn = $('date-prev');
  const nextBtn = $('date-next');
  if (prevBtn) prevBtn.setAttribute('aria-label', range.isRange ? (en ? 'Previous range' : 'Plage précédente') : (en ? 'Previous day' : 'Jour précédent'));
  if (nextBtn) nextBtn.setAttribute('aria-label', range.isRange ? (en ? 'Next range' : 'Plage suivante') : (en ? 'Next day' : 'Jour suivant'));

  const toggleBtn = $('month-range-toggle');
  if (toggleBtn) {
    toggleBtn.textContent = en ? 'Range' : 'Plage';
    toggleBtn.setAttribute('aria-pressed', String(sidebarRangeMode));
    toggleBtn.classList?.toggle?.('is-active', sidebarRangeMode);
    toggleBtn.title = en ? 'Select a date range in the calendar' : 'Sélectionner une plage de dates dans le calendrier';
  }
  const pop = $('schedule-range-popover');
  if (pop) {
    pop.setAttribute('aria-label', en ? 'Choose a date or date range' : 'Choisir une date ou une plage de dates');
  }
}

function closeScheduleRangePopover() {
  const pop = $('schedule-range-popover');
  rangePickAnchor = '';
  rangeHoverDay = '';
  if (pop) pop.hidden = true;
}

function updateRangePopoverPreviewClasses() {
  const pop = $('schedule-range-popover');
  if (!pop || pop.hidden) return;
  const activeHover = rangePickAnchor && validIsoDate(rangeHoverDay);
  const [pStart, pEnd] = activeHover
    ? (rangeHoverDay >= rangePickAnchor ? [rangePickAnchor, rangeHoverDay] : [rangeHoverDay, rangePickAnchor])
    : ['', ''];
  for (const btn of pop.querySelectorAll('.range-day-btn[data-day]')) {
    const key = btn.dataset.day;
    btn.classList?.toggle?.('is-range-preview', Boolean(activeHover && key >= pStart && key <= pEnd));
  }
}

function renderScheduleRangePopover() {
  const pop = $('schedule-range-popover');
  if (!pop || pop.hidden) return;
  const en = isDashEn();
  const todayKey = dayKey(new Date());
  const range = activeScheduleRange();
  const counts = collectScheduleCounts();
  const year = rangePickerCursor.getFullYear();
  const month = rangePickerCursor.getMonth();

  const presets = document.createElement('div');
  presets.className = 'range-presets';
  const makePreset = (label, onPick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary compact-btn range-preset-btn';
    b.textContent = label;
    b.addEventListener('click', onPick);
    return b;
  };
  const monthFirst = `${year}-${pad(month + 1)}-01`;
  const monthLast = `${year}-${pad(month + 1)}-${pad(new Date(year, month + 1, 0).getDate())}`;
  presets.append(
    makePreset(en ? 'Today' : 'Aujourd’hui', () => applyScheduleRange(todayKey, '')),
    makePreset(en ? 'Next 7 days' : '7 prochains j.', () => applyScheduleRange(todayKey, addIsoDays(todayKey, 6))),
    makePreset(en ? 'Next 14 days' : '14 prochains j.', () => applyScheduleRange(todayKey, addIsoDays(todayKey, 13))),
    makePreset(en ? 'Next 30 days' : '30 prochains j.', () => applyScheduleRange(todayKey, addIsoDays(todayKey, 29))),
    makePreset(en ? 'This month' : 'Ce mois', () => applyScheduleRange(monthFirst, monthLast)),
  );

  const head = document.createElement('div');
  head.className = 'range-head';
  const prevM = document.createElement('button');
  prevM.type = 'button';
  prevM.className = 'icon-button';
  prevM.textContent = '‹';
  prevM.setAttribute('aria-label', en ? 'Previous month' : 'Mois précédent');
  prevM.addEventListener('click', () => {
    rangePickerCursor = new Date(year, month - 1, 1);
    renderScheduleRangePopover();
  });
  const title = document.createElement('strong');
  title.className = 'range-head-title';
  title.textContent = new Intl.DateTimeFormat(dashLocaleTag(), { month: 'long', year: 'numeric' }).format(rangePickerCursor);
  const nextM = document.createElement('button');
  nextM.type = 'button';
  nextM.className = 'icon-button';
  nextM.textContent = '›';
  nextM.setAttribute('aria-label', en ? 'Next month' : 'Mois suivant');
  nextM.addEventListener('click', () => {
    rangePickerCursor = new Date(year, month + 1, 1);
    renderScheduleRangePopover();
  });
  head.append(prevM, title, nextM);

  const weekdays = document.createElement('div');
  weekdays.className = 'range-weekdays';
  weekdays.setAttribute('aria-hidden', 'true');
  for (const wd of (en ? ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] : ['LU', 'MA', 'ME', 'JE', 'VE', 'SA', 'DI'])) {
    const s = document.createElement('span');
    s.textContent = wd;
    weekdays.append(s);
  }

  const grid = document.createElement('div');
  grid.className = 'range-grid';
  grid.setAttribute('role', 'grid');
  const leading = (new Date(year, month, 1).getDay() + 6) % 7;
  const total = new Date(year, month + 1, 0).getDate();
  for (let i = 0; i < leading; i += 1) {
    const blank = document.createElement('span');
    blank.className = 'range-day-blank';
    grid.append(blank);
  }
  for (let day = 1; day <= total; day += 1) {
    const date = new Date(year, month, day);
    const key = dayKey(date);
    const count = counts.get(key) ?? 0;
    const isStart = key === range.start;
    const isEnd = range.isRange && key === range.end;
    const inRange = key >= range.start && key <= range.end;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.day = key;
    btn.className = 'range-day-btn'
      + (key === todayKey ? ' is-today' : '')
      + (isStart ? ' is-range-start' : '')
      + (isEnd ? ' is-range-end' : '')
      + (inRange && !isStart && !isEnd ? ' is-in-range' : '');
    btn.setAttribute('aria-pressed', String(inRange));
    btn.setAttribute('aria-label', `${dateLabel(date)}, ${count} ${en ? 'items' : 'éléments'}`);

    const num = document.createElement('span');
    num.className = 'range-day-num';
    num.textContent = String(day);
    btn.append(num);
    if (count > 0) {
      const dot = document.createElement('span');
      dot.className = 'range-day-count';
      dot.textContent = String(count);
      btn.append(dot);
    }

    btn.addEventListener('mouseenter', () => {
      if (!rangePickAnchor) return;
      rangeHoverDay = key;
      updateRangePopoverPreviewClasses();
    });
    btn.addEventListener('focus', () => {
      if (!rangePickAnchor) return;
      rangeHoverDay = key;
      updateRangePopoverPreviewClasses();
    });
    btn.addEventListener('click', (event) => {
      if (event.shiftKey && selectedDay && key !== selectedDay && !rangePickAnchor) {
        const [s, e] = key > selectedDay ? [selectedDay, key] : [key, selectedDay];
        rangePickAnchor = '';
        rangeHoverDay = '';
        applyScheduleRange(s, e, { keepPopoverOpen: false });
        return;
      }
      if (!rangePickAnchor) {
        rangePickAnchor = key;
        rangeHoverDay = key;
        applyScheduleRange(key, '', { keepPopoverOpen: true });
        return;
      }
      if (key === rangePickAnchor) {
        rangePickAnchor = '';
        rangeHoverDay = '';
        applyScheduleRange(key, '', { keepPopoverOpen: false });
        return;
      }
      const [s, e] = key > rangePickAnchor ? [rangePickAnchor, key] : [key, rangePickAnchor];
      rangePickAnchor = '';
      rangeHoverDay = '';
      applyScheduleRange(s, e, { keepPopoverOpen: false });
    });
    grid.append(btn);
  }

  const hint = document.createElement('p');
  hint.className = 'range-hint small muted';
  if (rangePickAnchor) {
    hint.textContent = en
      ? `Start: ${rangePickAnchor} — click an end date or Close.`
      : `Début : ${rangePickAnchor} — cliquez une date de fin ou Fermer.`;
  } else {
    hint.textContent = en
      ? 'Click a date, then click a second date to view a range.'
      : 'Cliquez sur une date, puis sur une 2e date pour voir une plage.';
  }

  const footer = document.createElement('div');
  footer.className = 'range-footer';
  if (range.isRange) {
    const singleBtn = document.createElement('button');
    singleBtn.type = 'button';
    singleBtn.className = 'secondary compact-btn';
    singleBtn.textContent = en ? 'Single day' : 'Un seul jour';
    singleBtn.addEventListener('click', () => applyScheduleRange(selectedDay, ''));
    footer.append(singleBtn);
  }
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'primary compact-btn';
  closeBtn.textContent = en ? 'Close' : 'Fermer';
  closeBtn.addEventListener('click', () => closeScheduleRangePopover());
  footer.append(closeBtn);

  pop.replaceChildren(presets, head, weekdays, grid, hint, footer);
  updateRangePopoverPreviewClasses();
}

function openScheduleRangePopover() {
  const pop = $('schedule-range-popover');
  if (!pop) return;
  const [y, m] = (validIsoDate(selectedDay) ? selectedDay : dayKey(new Date())).split('-').map(Number);
  if (y && m) rangePickerCursor = new Date(y, m - 1, 1);
  rangePickAnchor = '';
  rangeHoverDay = '';
  pop.hidden = false;
  renderScheduleRangePopover();
}

function applyScheduleRange(rawStart, rawEnd = '', { keepPopoverOpen = false } = {}) {
  let start = validIsoDate(rawStart) ? rawStart : dayKey(new Date());
  let end = validIsoDate(rawEnd) ? rawEnd : '';
  if (end && end < start) [start, end] = [end, start];
  selectedDay = start;
  selectedEndDay = (end && end > start) ? end : '';
  if ($('filter-all-dates')) $('filter-all-dates').checked = false;
  clearOverdueFilterOnDateNav();
  const [y, m] = selectedDay.split('-').map(Number);
  if (y && m) {
    monthCursor = new Date(y, m - 1, 1);
    rangePickerCursor = new Date(y, m - 1, 1);
  }
  if ($('staff-date')) $('staff-date').value = selectedDay;
  if ($('quick-date')) $('quick-date').value = selectedDay;
  populateSlotSelect('quick-time', selectedDay, 0);
  syncRangeToolbarUi();
  renderMonth();
  renderSchedule();
  if (keepPopoverOpen) renderScheduleRangePopover();
  else closeScheduleRangePopover();
}

function renderMonth() {
  const grid = $('month-grid');
  if (!grid) return;
  const en = isDashEn();
  const range = activeScheduleRange();
  syncRangeToolbarUi();
  const year = monthCursor.getFullYear();
  const month = monthCursor.getMonth();
  text('month-title', new Intl.DateTimeFormat(dashLocaleTag(), { month: 'long', year: 'numeric' }).format(monthCursor));
  const counts = collectScheduleCounts();
  grid.replaceChildren();
  const leading = (new Date(Date.UTC(year, month, 1, 12, 0, 0)).getUTCDay() + 6) % 7;
  const total = new Date(Date.UTC(year, month + 1, 0, 12, 0, 0)).getUTCDate();
  for (let index = 0; index < leading; index += 1) {
    const blank = document.createElement('span');
    blank.className = 'month-blank';
    grid.append(blank);
  }
  for (let day = 1; day <= total; day += 1) {
    // Use noon UTC anchor so America/Toronto and America/Halifax never drift by a day (P2-9).
    const date = new Date(Date.UTC(year, month, day, 12, 0, 0));
    const key = dayKey(date);
    const count = counts.get(key) ?? 0;
    const isStart = key === range.start;
    const isEnd = range.isRange && key === range.end;
    const inRange = key >= range.start && key <= range.end;
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'month-day'
      + (isStart || isEnd ? ' selected' : '')
      + (isStart ? ' is-range-start' : '')
      + (isEnd ? ' is-range-end' : '')
      + (inRange && !isStart && !isEnd ? ' is-in-range' : '');
    cell.setAttribute('aria-pressed', String(inRange));
    cell.dataset.day = key;
    cell.setAttribute('aria-label', `${dateLabel(date)}, ${count} ${en ? 'appointments' : 'rendez-vous'}`);
    const number = document.createElement('span');
    number.className = 'day-number';
    number.textContent = String(day);
    cell.append(number);
    if (count) {
      const badge = document.createElement('span');
      badge.className = 'day-count';
      badge.textContent = String(count);
      cell.append(badge);
    }
    cell.addEventListener('click', (event) => {
      if (event.shiftKey && selectedDay && key !== selectedDay) {
        rangePickAnchor = '';
        applyScheduleRange(selectedDay, key);
        return;
      }
      if (sidebarRangeMode) {
        if (!rangePickAnchor) {
          applyScheduleRange(key, '');
          rangePickAnchor = key;
          text('month-message', en
            ? `Start: ${key} — click an end date.`
            : `Début : ${key} — cliquez une date de fin.`);
          return;
        }
        if (key === rangePickAnchor) {
          rangePickAnchor = '';
          applyScheduleRange(key, '');
          return;
        }
        const [s, e] = key > rangePickAnchor ? [rangePickAnchor, key] : [key, rangePickAnchor];
        rangePickAnchor = '';
        sidebarRangeMode = false;
        applyScheduleRange(s, e);
        return;
      }
      rangePickAnchor = '';
      applyScheduleRange(key, '');
    });
    grid.append(cell);
  }
  const trailing = (7 - ((leading + total) % 7)) % 7;
  for (let index = 0; index < trailing; index += 1) {
    const blank = document.createElement('span');
    blank.className = 'month-blank';
    grid.append(blank);
  }
  if (!(sidebarRangeMode && rangePickAnchor)) {
    text('month-message', '');
  }
}

function followUpDayKey(fu) {
  return Number.isFinite(fu.appointmentAt) ? dayKey(new Date(fu.appointmentAt)) : (fu.dueOn ?? '');
}

function caseDayKey(item) {
  const appt = appointmentDate(item);
  return appt ? dayKey(appt) : dayKey(caseDate(item));
}

function isFollowUpOverdue(fu, todayKey = dayKey(new Date())) {
  const d = fu.dueOn || followUpDayKey(fu);
  return fu.status === 'pending' && Boolean(d) && d < todayKey;
}

function isCaseOverdue(item, todayKey = dayKey(new Date())) {
  const d = caseDayKey(item);
  return !closed.has(item.status) && Boolean(d) && d < todayKey;
}

function clearOverdueFilterOnDateNav() {
  if ($('filter-urgency')?.value === 'overdue') {
    $('filter-urgency').value = 'all';
  }
}

function setQuickDrawerOpen(open) {
  const panelEl = $('schedule-panel');
  const toggleBtn = $('schedule-quick-toggle');
  const closeBtn = $('quick-panel-close');
  const shouldOpen = Boolean(open) && scheduleViewMode !== 'list';
  panelEl?.classList?.toggle?.('is-quick-open', shouldOpen);
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(shouldOpen));
  if (closeBtn) closeBtn.hidden = scheduleViewMode === 'list';
}

function syncScheduleViewUi() {
  const panelEl = $('schedule-panel');
  if (panelEl) panelEl.dataset.scheduleView = scheduleViewMode;
  for (const mode of SCHEDULE_VIEW_MODES) {
    $(`schedule-view-${mode}`)?.setAttribute('aria-pressed', String(scheduleViewMode === mode));
  }
  const isList = scheduleViewMode === 'list';
  if ($('schedule-list')) $('schedule-list').hidden = !isList;
  if ($('schedule-calendar-view')) $('schedule-calendar-view').hidden = isList;
  if ($('schedule-quick-toggle')) {
    $('schedule-quick-toggle').hidden = isList;
    if (isList) $('schedule-quick-toggle').setAttribute('aria-expanded', 'false');
  }
  if ($('quick-panel-close')) $('quick-panel-close').hidden = isList;
  if (isList) panelEl?.classList?.remove?.('is-quick-open');
  const en = isDashEn();
  const prevBtn = $('date-prev');
  const nextBtn = $('date-next');
  if (scheduleViewMode === 'month') {
    if (prevBtn) prevBtn.setAttribute('aria-label', en ? 'Previous month' : 'Mois précédent');
    if (nextBtn) nextBtn.setAttribute('aria-label', en ? 'Next month' : 'Mois suivant');
  } else if (scheduleViewMode === 'week') {
    if (prevBtn) prevBtn.setAttribute('aria-label', en ? 'Previous week' : 'Semaine précédente');
    if (nextBtn) nextBtn.setAttribute('aria-label', en ? 'Next week' : 'Semaine suivante');
  }
}

function setScheduleViewMode(mode, { persist = true } = {}) {
  const next = SCHEDULE_VIEW_MODES.includes(mode) ? mode : 'list';
  scheduleViewMode = next;
  if (persist) {
    try { globalThis.localStorage?.setItem(SCHEDULE_VIEW_STORAGE_KEY, next); } catch { /* storage blocked */ }
  }
  if (next === 'month' && validIsoDate(selectedDay)) {
    const [y, m] = selectedDay.split('-').map(Number);
    if (y && m) monthCursor = new Date(y, m - 1, 1);
  }
  setQuickDrawerOpen(false);
  syncScheduleViewUi();
  renderSchedule();
}

function openQuickScheduleFor(dayIso, hour = null) {
  const safeDay = validIsoDate(dayIso) ? dayIso : selectedDay;
  if ($('quick-date')) $('quick-date').value = safeDay;
  populateSlotSelect('quick-time', safeDay, 0);
  if (hour !== null && $('quick-time')) {
    const hh = pad(hour);
    const match = Array.from($('quick-time').options ?? []).find((opt) => String(opt.textContent ?? '').trim().startsWith(`${hh}:`));
    if (match) $('quick-time').value = match.value;
  }
  if (scheduleViewMode !== 'list') {
    setQuickDrawerOpen(true);
  }
  ($('quick-patient-name') ?? $('quick-ramq') ?? $('quick-rx'))?.focus?.();
}

function deriveInitialsFromName(name) {
  return String(name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 3).map((p) => p[0]).join('').toUpperCase();
}

function populateScheduleProfessionalFilter() {
  const sel = $('filter-professional');
  if (!sel) return;
  const en = isDashEn();
  const prevVal = sel.value || 'all';
  const entries = new Map();
  const members = activeVault?.listStaffMembers?.() ?? [];
  for (const m of members) {
    if (m?.active === false) continue;
    const init = String(m.initials || deriveInitialsFromName(m.name)).trim().toUpperCase();
    if (!init) continue;
    const label = m.name ? `${m.name} (${init})` : init;
    entries.set(init, label);
  }
  for (const fu of allFollowUps) {
    const init = String(fu?.initials ?? '').trim().toUpperCase();
    if (init && !entries.has(init)) entries.set(init, init);
  }
  for (const item of allCases) {
    for (const rawInit of [item?.clinical?.techInitials, item?.clinical?.evalInitials]) {
      const init = String(rawInit ?? '').trim().toUpperCase();
      if (init && !entries.has(init)) entries.set(init, init);
    }
  }
  const opts = [];
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = en ? 'All' : 'Tous';
  opts.push(allOpt);
  for (const [val, label] of [...entries.entries()].sort((a, b) => a[1].localeCompare(b[1], en ? 'en-CA' : 'fr-CA'))) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    opts.push(opt);
  }
  sel.replaceChildren(...opts);
  if (prevVal === 'all' || entries.has(prevVal)) sel.value = prevVal;
  else sel.value = 'all';
}

function entryMatchesProfessional(entry, profFilter) {
  if (!profFilter || profFilter === 'all') return true;
  const target = profFilter.toUpperCase();
  if (entry.kind === 'followup') {
    return String(entry.item?.initials ?? '').trim().toUpperCase() === target;
  }
  const c = entry.item;
  const techInit = String(c?.clinical?.techInitials ?? '').trim().toUpperCase();
  const evalInit = String(c?.clinical?.evalInitials ?? '').trim().toUpperCase();
  return techInit === target || evalInit === target;
}

function entryMatchesCategory(entry, catFilter) {
  if (!catFilter || catFilter === 'all') return true;
  if (entry.kind === 'followup') {
    const act = String(entry.item?.actType ?? 'suivi-clinique').toLowerCase();
    const cat = followUpCategory(entry.item);
    return act === catFilter || cat === catFilter;
  }
  return caseCategory(entry.item) === catFilter;
}

function entryDisplayName(entry, en) {
  if (entry.kind === 'followup') {
    const fu = entry.item;
    const fullName = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim();
    return fullName || fu.patientRamq || (fu.rxNumber ? `Rx ${fu.rxNumber}` : (fu.rxRef ? `${en ? 'Ref.' : 'Réf.'} ${fu.rxRef}` : (en ? 'Clinical follow-up' : 'Suivi clinique')));
  }
  return entry.item.patientName || statusLabel(entry.item);
}

function entryDayIso(entry) {
  return entry.kind === 'followup' ? followUpDayKey(entry.item) : caseDayKey(entry.item);
}

function entryTimeText(entry) {
  if (entry.kind === 'followup') {
    return Number.isFinite(entry.item.appointmentAt) ? timeLabel(new Date(entry.item.appointmentAt)) : '';
  }
  const appt = appointmentDate(entry.item);
  return appt ? timeLabel(appt) : timeLabel(caseDate(entry.item));
}

function entryInitials(entry) {
  if (entry.kind === 'followup') return String(entry.item?.initials ?? '').trim().toUpperCase();
  return String(entry.item?.clinical?.evalInitials || entry.item?.clinical?.techInitials || '').trim().toUpperCase();
}

function entryHourSlot(entry) {
  const ts = entry.kind === 'followup'
    ? (Number.isFinite(entry.item.appointmentAt) ? entry.item.appointmentAt : NaN)
    : (appointmentDate(entry.item)?.getTime() ?? caseDate(entry.item).getTime());
  if (!Number.isFinite(ts)) return null;
  try {
    const hh = new Intl.DateTimeFormat('en-CA', { timeZone: TORONTO, hour: '2-digit', hour12: false }).format(new Date(ts));
    const num = Number(hh);
    return Number.isFinite(num) ? (num === 24 ? 0 : num) : null;
  } catch {
    return new Date(ts).getHours();
  }
}

function openScheduleEntry(entry) {
  if (entry.kind === 'followup') {
    openFollowUpActionDialog(entry.item);
  } else {
    panel('cases');
    void openCase(entry.item.id);
  }
}

function createCalendarEventButton(entry, { todayKey, en, detailed = false } = {}) {
  const isFu = entry.kind === 'followup';
  const lane = priorityLaneFor(entry.item, entry.kind);
  const overdue = isFu ? isFollowUpOverdue(entry.item, todayKey) : isCaseOverdue(entry.item, todayKey);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = detailed ? 'cal-event-card' : 'cal-event-pill';
  btn.dataset.priorityLane = lane;
  if (overdue) btn.dataset.overdue = 'true';
  const tText = entryTimeText(entry);
  const nameText = entryDisplayName(entry, en);
  const initText = entryInitials(entry);

  const head = document.createElement('span');
  head.className = detailed ? 'cal-event-card-head' : 'cal-event-pill-line';
  if (tText || detailed) {
    const timeSpan = document.createElement('span');
    timeSpan.className = 'cal-event-time';
    timeSpan.textContent = tText || (en ? 'Follow-up' : 'Suivi');
    head.append(timeSpan);
  }
  const titleSpan = document.createElement('span');
  titleSpan.className = 'cal-event-name';
  titleSpan.textContent = nameText;
  head.append(titleSpan);
  if (initText && !detailed) {
    const initBadge = document.createElement('span');
    initBadge.className = 'cal-event-init';
    initBadge.textContent = initText;
    head.append(initBadge);
  }
  btn.append(head);

  if (detailed) {
    const metaParts = [
      isFu ? actLabelText(entry.item.actType) : approachLabel(entry.item.approach),
      isFu ? (entry.item.status === 'completed' ? (en ? 'Completed' : 'Complété') : (en ? 'Follow-up' : 'Suivi')) : statusLabel(entry.item),
      initText || null,
    ].filter(Boolean);
    const meta = document.createElement('span');
    meta.className = 'cal-event-card-meta';
    meta.textContent = metaParts.join(' · ');
    btn.append(meta);
    const note = isFu ? entry.item.note : entry.item.reason;
    if (note) {
      const noteEl = document.createElement('span');
      noteEl.className = 'cal-event-card-note';
      noteEl.textContent = String(note).slice(0, 80);
      btn.append(noteEl);
    }
  }
  if (overdue) {
    btn.title = `${en ? 'Overdue · ' : 'En retard · '}${tText ? `${tText} · ` : ''}${nameText}`;
  } else {
    btn.title = `${tText ? `${tText} · ` : ''}${nameText}`;
  }
  btn.addEventListener('click', () => openScheduleEntry(entry));
  return btn;
}

function renderMonthCalendarView(host, combined, { year, month, todayKey, en }) {
  const { cells } = monthGridInfo(year, month);
  const byDay = new Map();
  for (const entry of combined) {
    const key = entryDayIso(entry);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(entry);
  }
  const weekdays = document.createElement('div');
  weekdays.className = 'cal-month-weekdays';
  weekdays.setAttribute('aria-hidden', 'true');
  for (const wd of (en ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'])) {
    weekdays.append(el('span', '', wd));
  }
  const grid = document.createElement('div');
  grid.className = 'cal-month-grid';
  grid.setAttribute('role', 'grid');
  const MAX_VISIBLE = 5;
  for (const cell of cells) {
    const cellItems = byDay.get(cell.dayIso) ?? [];
    const box = document.createElement('div');
    box.className = 'cal-month-cell'
      + (cell.inMonth ? '' : ' is-outside-month')
      + (cell.dayIso === todayKey ? ' is-today' : '')
      + (cell.dayIso === selectedDay ? ' is-selected' : '');
    box.dataset.day = cell.dayIso;

    const head = document.createElement('div');
    head.className = 'cal-cell-head';
    const dayBtn = document.createElement('button');
    dayBtn.type = 'button';
    dayBtn.className = 'cal-day-num-btn';
    dayBtn.textContent = String(cell.dayNum);
    dayBtn.setAttribute('aria-label', `${cell.dayIso}, ${cellItems.length} ${en ? 'items' : 'éléments'}`);
    dayBtn.addEventListener('click', () => {
      selectedDay = cell.dayIso;
      if ($('staff-date')) $('staff-date').value = cell.dayIso;
      setScheduleViewMode('day');
    });
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'cal-cell-add-btn';
    addBtn.textContent = '+';
    addBtn.title = en ? `Add follow-up on ${cell.dayIso}` : `Planifier un suivi le ${cell.dayIso}`;
    addBtn.setAttribute('aria-label', addBtn.title);
    addBtn.addEventListener('click', () => openQuickScheduleFor(cell.dayIso));
    head.append(dayBtn, addBtn);
    box.append(head);

    const eventsWrap = document.createElement('div');
    eventsWrap.className = 'cal-cell-events';
    for (const entry of cellItems.slice(0, MAX_VISIBLE)) {
      eventsWrap.append(createCalendarEventButton(entry, { todayKey, en }));
    }
    if (cellItems.length > MAX_VISIBLE) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'cal-more-btn';
      moreBtn.textContent = en ? `+${cellItems.length - MAX_VISIBLE} more` : `+${cellItems.length - MAX_VISIBLE} de plus`;
      moreBtn.addEventListener('click', () => {
        selectedDay = cell.dayIso;
        if ($('staff-date')) $('staff-date').value = cell.dayIso;
        setScheduleViewMode('day');
      });
      eventsWrap.append(moreBtn);
    }
    box.append(eventsWrap);
    grid.append(box);
  }
  const wrap = document.createElement('div');
  wrap.className = 'cal-month-frame';
  wrap.append(weekdays, grid);
  host.replaceChildren(wrap);
}

function renderWeekCalendarView(host, combined, { weekStartIso, todayKey, en }) {
  const byDay = new Map();
  for (const entry of combined) {
    const key = entryDayIso(entry);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(entry);
  }
  const grid = document.createElement('div');
  grid.className = 'cal-week-grid';
  const loc = en ? 'en-CA' : 'fr-CA';
  for (let i = 0; i < 7; i += 1) {
    const dayIso = addIsoDays(weekStartIso, i);
    const cellItems = byDay.get(dayIso) ?? [];
    const col = document.createElement('div');
    col.className = 'cal-week-col'
      + (dayIso === todayKey ? ' is-today' : '')
      + (dayIso === selectedDay ? ' is-selected' : '');
    col.dataset.day = dayIso;

    const head = document.createElement('div');
    head.className = 'cal-week-head';
    const dayBtn = document.createElement('button');
    dayBtn.type = 'button';
    dayBtn.className = 'cal-week-day-btn';
    let label = dayIso.slice(5);
    try {
      label = new Intl.DateTimeFormat(loc, { timeZone: TORONTO, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${dayIso}T12:00:00`));
    } catch { /* fallback */ }
    const labelSpan = el('span', 'cal-week-day-label', label);
    const countSpan = el('span', 'cal-week-day-count', String(cellItems.length));
    dayBtn.append(labelSpan, countSpan);
    dayBtn.addEventListener('click', () => {
      selectedDay = dayIso;
      if ($('staff-date')) $('staff-date').value = dayIso;
      setScheduleViewMode('day');
    });
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'cal-cell-add-btn';
    addBtn.textContent = '+';
    addBtn.title = en ? `Add follow-up on ${dayIso}` : `Planifier un suivi le ${dayIso}`;
    addBtn.setAttribute('aria-label', addBtn.title);
    addBtn.addEventListener('click', () => openQuickScheduleFor(dayIso));
    head.append(dayBtn, addBtn);
    col.append(head);

    const body = document.createElement('div');
    body.className = 'cal-week-events';
    if (!cellItems.length) {
      body.append(el('p', 'cal-week-empty muted small', '—'));
    } else {
      for (const entry of cellItems) {
        body.append(createCalendarEventButton(entry, { todayKey, en, detailed: true }));
      }
    }
    col.append(body);
    grid.append(col);
  }
  host.replaceChildren(grid);
}

function renderDayCalendarView(host, combined, { dayIso, todayKey, en }) {
  const untimed = [];
  const byHour = new Map();
  for (const entry of combined) {
    const h = entryHourSlot(entry);
    if (h === null) {
      untimed.push(entry);
      continue;
    }
    if (!byHour.has(h)) byHour.set(h, []);
    byHour.get(h).push(entry);
  }
  const wrap = document.createElement('div');
  wrap.className = 'cal-day-agenda';

  if (untimed.length) {
    const strip = document.createElement('div');
    strip.className = 'cal-day-untimed';
    strip.append(el('h3', 'cal-day-untimed-title', en ? 'Due today (no set time)' : 'À faire aujourd’hui (sans heure précise)'));
    const items = document.createElement('div');
    items.className = 'cal-day-untimed-grid';
    for (const entry of untimed) {
      items.append(createCalendarEventButton(entry, { todayKey, en, detailed: true }));
    }
    strip.append(items);
    wrap.append(strip);
  }

  let startHour = 8;
  let endHour = 20;
  try {
    const cfg = openingHours?.days?.[weekdayKeyForDate(dayIso)];
    if (cfg?.open && /^\d{2}:\d{2}$/.test(cfg.start) && /^\d{2}:\d{2}$/.test(cfg.end)) {
      const sh = Number(cfg.start.slice(0, 2));
      const eh = Number(cfg.end.slice(0, 2)) + (Number(cfg.end.slice(3, 5)) > 0 ? 1 : 0);
      if (sh < eh) {
        startHour = Math.max(6, sh);
        endHour = Math.min(23, eh);
      }
    }
  } catch { /* fallback 08-20 */ }
  for (const h of byHour.keys()) {
    if (h < startHour) startHour = h;
    if (h >= endHour) endHour = Math.min(24, h + 1);
  }

  const timeline = document.createElement('div');
  timeline.className = 'cal-day-timeline';
  for (let h = startHour; h < endHour; h += 1) {
    const slotItems = byHour.get(h) ?? [];
    const row = document.createElement('div');
    row.className = `cal-day-row${slotItems.length ? ' has-events' : ''}`;
    const label = el('span', 'cal-day-hour', `${pad(h)}:00`);
    const slotBody = document.createElement('div');
    slotBody.className = 'cal-day-slot-body';
    for (const entry of slotItems) {
      slotBody.append(createCalendarEventButton(entry, { todayKey, en, detailed: true }));
    }
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'cal-day-add-slot';
    addBtn.textContent = en ? '+ Schedule' : '+ Planifier';
    addBtn.addEventListener('click', () => openQuickScheduleFor(dayIso, h));
    slotBody.append(addBtn);
    row.append(label, slotBody);
    timeline.append(row);
  }
  wrap.append(timeline);
  host.replaceChildren(wrap);
}

let lastSchedulePrintPayload = { title: '', entries: [] };

function printScheduleSheet() {
  const host = $('schedule-print-sheet');
  if (!host) return;
  const en = isDashEn();
  const titleText = $('schedule-date-title')?.textContent || selectedDay;
  const pharmacyName = activeVault?.pharmacy?.name || 'Pharmacie';
  const page = el('article', 'schedule-print-page');
  const header = el('header', 'schedule-print-head');
  header.append(
    el('strong', 'schedule-print-brand', `${pharmacyName} — ${en ? 'Schedule' : 'Horaire'}`),
    el('span', 'schedule-print-period', titleText),
  );
  page.append(header);
  const table = document.createElement('table');
  table.className = 'schedule-print-table';
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const col of (en ? ['Date / Time', 'Patient', 'Type', 'Staff', 'Note'] : ['Date / Heure', 'Patient', 'Type', 'Initiales', 'Note'])) {
    hrow.append(el('th', '', col));
  }
  thead.append(hrow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  const rows = lastSchedulePrintPayload.entries ?? [];
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = el('td', '', en ? 'No scheduled items for this view.' : 'Aucun élément planifié pour cette vue.');
    td.colSpan = 5;
    tr.append(td);
    tbody.append(tr);
  } else {
    for (const entry of rows) {
      const tr = document.createElement('tr');
      const d = entryDayIso(entry);
      const t = entryTimeText(entry);
      const when = [d, t].filter(Boolean).join(' · ') || '—';
      const typeText = entry.kind === 'followup' ? actLabelText(entry.item.actType) : approachLabel(entry.item.approach);
      const noteText = entry.kind === 'followup' ? (entry.item.note || '') : (entry.item.reason || '');
      for (const cellVal of [when, entryDisplayName(entry, en), typeText, entryInitials(entry) || '—', noteText]) {
        tr.append(el('td', '', cellVal));
      }
      tbody.append(tr);
    }
  }
  table.append(tbody);
  page.append(table);
  host.replaceChildren(page);
  host.hidden = false;
  host.setAttribute('aria-hidden', 'false');
  document.body?.classList?.add('print-schedule-sheet');
  if (schedulePrintCleanupTimer) {
    clearTimeout(schedulePrintCleanupTimer);
    schedulePrintCleanupTimer = null;
  }
  const onAfterPrint = () => {
    globalThis.removeEventListener?.('afterprint', onAfterPrint);
    document.body?.classList?.remove('print-schedule-sheet');
    if (host) {
      host.hidden = true;
      host.setAttribute('aria-hidden', 'true');
      host.replaceChildren();
    }
  };
  globalThis.addEventListener?.('afterprint', onAfterPrint);
  schedulePrintCleanupTimer = globalThis.setTimeout?.(onAfterPrint, 1200) ?? null;
  globalThis.print?.();
}

function renderSchedule() {
  const list = $('schedule-list');
  if (!list) return;
  const todayKey = dayKey(new Date());
  const en = isDashEn();
  const range = activeScheduleRange();
  const date = new Date(`${selectedDay}T12:00:00`);
  const search = ($('queue-search')?.value ?? '').trim().toLowerCase();
  const statusFilter = $('filter-status')?.value ?? 'all';
  const approachFilter = $('filter-approach')?.value ?? 'all';
  const urgencyFilter = $('filter-urgency')?.value ?? 'all';
  const allDates = Boolean($('filter-all-dates')?.checked);
  const showMultiDay = allDates || range.isRange;

  populateScheduleProfessionalFilter();
  const profFilter = $('filter-professional')?.value ?? 'all';
  const categoryFilter = $('filter-category')?.value ?? 'all';
  syncScheduleViewUi();

  const weekStartIso = weekStartMonday(selectedDay);
  const weekEndIso = addIsoDays(weekStartIso, 6);
  const calYear = monthCursor.getFullYear();
  const calMonth = monthCursor.getMonth();
  const monthBounds = monthGridInfo(calYear, calMonth);

  const inActiveDateScope = (dayIso) => {
    if (!dayIso) return false;
    if (scheduleViewMode === 'month') return dayIso >= monthBounds.startIso && dayIso <= monthBounds.endIso;
    if (scheduleViewMode === 'week') return dayIso >= weekStartIso && dayIso <= weekEndIso;
    if (scheduleViewMode === 'day') return dayIso === selectedDay;
    return allDates || isDayInScheduleRange(dayIso);
  };

  let headingText = '';
  if (scheduleViewMode === 'month') {
    headingText = formatMonthHeading(calYear, calMonth, en);
  } else if (scheduleViewMode === 'week') {
    headingText = formatWeekHeading(weekStartIso, weekEndIso, en);
  } else if (scheduleViewMode === 'day') {
    headingText = dateLabel(date);
  } else {
    headingText = allDates
      ? (en ? 'All dates' : 'Toutes les dates')
      : range.isRange
        ? formatRangeHeading(range.start, range.end, en)
        : dateLabel(date);
  }
  text('schedule-date-title', headingText);
  syncRangeToolbarUi();
  const sortMode = $('filter-sort')?.value === 'urgency' ? 'urgency' : 'time';
  const secFilterCount = [
    approachFilter !== 'all',
    urgencyFilter !== 'all',
    profFilter !== 'all',
    categoryFilter !== 'all',
    sortMode !== 'time',
  ].filter(Boolean).length;
  const filtersBadge = $('schedule-filters-badge');
  const filtersBtn = $('schedule-filters-toggle');
  const filtersLbl = $('schedule-filters-toggle-label');
  if (filtersLbl) filtersLbl.textContent = en ? 'Filters' : 'Filtres';
  if (filtersBadge) {
    filtersBadge.textContent = String(secFilterCount);
    filtersBadge.hidden = secFilterCount === 0;
  }
  if (filtersBtn) filtersBtn.classList?.toggle?.('has-active-filters', secFilterCount > 0);

  const matchSearch = (parts) => !search || parts.filter(Boolean).join(' ').toLowerCase().includes(search);

  const caseItems = (urgencyFilter === 'followup' || urgencyFilter === 'missing-ramq') ? [] : allCases.filter((item) => {
    if (urgencyFilter === 'overdue') {
      if (!isCaseOverdue(item, todayKey)) return false;
    } else if (!inActiveDateScope(caseDayKey(item))) {
      return false;
    }
    if (statusFilter === 'pending') {
      if (closed.has(item.status)) return false;
    } else if (statusFilter !== 'all' && item.status !== statusFilter) {
      return false;
    }
    if (approachFilter !== 'all' && (item.approach ?? 'web') !== approachFilter) return false;
    if (['urgent', 'semi-urgent', 'non-urgent'].includes(urgencyFilter) && (item.urgency ?? 'non-urgent') !== urgencyFilter) return false;
    return matchSearch([item.patientName, item.phone, item.reason, item.id]);
  }).map((item) => ({
    kind: 'case',
    sortAt: appointmentDate(item)?.getTime() ?? caseDate(item).getTime(),
    item,
  }));

  const fuItems = (approachFilter !== 'all' || (statusFilter !== 'all' && statusFilter !== 'pending' && statusFilter !== 'received' && statusFilter !== 'done'))
    ? []
    : allFollowUps.filter((fu) => {
      if (fu.status === 'cancelled') return false;
      const fuDay = followUpDayKey(fu);
      if (urgencyFilter !== 'overdue' && urgencyFilter !== 'missing-ramq' && !inActiveDateScope(fuDay)) return false;
      if ((statusFilter === 'pending' || statusFilter === 'received') && fu.status !== 'pending') return false;
      if (statusFilter === 'done' && fu.status !== 'completed') return false;
      if (urgencyFilter === 'overdue' && !isFollowUpOverdue(fu, todayKey)) return false;
      if (urgencyFilter === 'missing-ramq' && !(fu.status === 'pending' && !fu.patientRamq)) return false;
      if (['urgent', 'semi-urgent', 'non-urgent'].includes(urgencyFilter) && fu.urgency !== urgencyFilter) return false;
      return matchSearch([
        fu.patientRamq, fu.patientFirstName, fu.patientLastName, fu.patientPhone,
        fu.rxNumber, fu.rxRef, fu.actType, fu.initials, fu.note, fu.dueOn,
      ]);
    }).map((fu) => ({
      kind: 'followup',
      sortAt: Number.isFinite(fu.appointmentAt) ? fu.appointmentAt : torontoEpoch(`${fu.dueOn}T09:00`),
      item: fu,
    }));

  const isFuOnlyFilter = urgencyFilter === 'followup' || urgencyFilter === 'missing-ramq';
  const filteredCases = isFuOnlyFilter ? [] : caseItems;
  const rankOf = (entry) => (entry.kind === 'followup'
    ? urgencyRank(entry.item.urgency)
    : (entry.item.status === 'done' ? 3 : urgencyRank(entry.item.urgency)));
  const combined = [...filteredCases, ...fuItems]
    .filter((entry) => entryMatchesProfessional(entry, profFilter) && entryMatchesCategory(entry, categoryFilter))
    .sort((a, b) => {
      if (sortMode === 'urgency') {
        const byUrgency = rankOf(a) - rankOf(b);
        if (byUrgency !== 0) return byUrgency;
      }
      return a.sortAt - b.sortAt;
    });

  lastSchedulePrintPayload = { title: headingText, entries: combined };

  const fuCountDay = (fu) => followUpDayKey(fu) || (fu.completedAt ? dayKey(new Date(fu.completedAt)) : '');
  const overdueCount = allFollowUps.filter((fu) => isFollowUpOverdue(fu, todayKey)).length
    + allCases.filter((item) => isCaseOverdue(item, todayKey)).length;
  const pendingCount = allFollowUps.filter((fu) => fu.status === 'pending' && inActiveDateScope(fuCountDay(fu))).length
    + allCases.filter((item) => !closed.has(item.status) && inActiveDateScope(caseDayKey(item))).length;
  const completedCount = allFollowUps.filter((fu) => fu.status === 'completed' && inActiveDateScope(fuCountDay(fu))).length
    + allCases.filter((item) => item.status === 'done' && inActiveDateScope(caseDayKey(item))).length;

  const summaryHost = $('day-summary');
  if (summaryHost) {
    summaryHost.setAttribute('aria-label', en ? 'Schedule statistics' : 'Statistiques de l’horaire');
    const overdueActive = urgencyFilter === 'overdue';
    const pendingActive = statusFilter === 'pending' && !overdueActive;
    const completedActive = statusFilter === 'done' && !overdueActive;
    const makeStatChip = ({ key, label, count, extraClass, active, title, onSelect }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `schedule-stat-chip ${extraClass}${count > 0 ? ' has-count' : ''}${active ? ' is-active' : ''}`;
      btn.dataset.scheduleStat = key;
      btn.setAttribute('aria-pressed', String(active));
      if (title) btn.title = title;
      const lbl = document.createElement('span');
      lbl.className = 'schedule-stat-label';
      lbl.textContent = label;
      const num = document.createElement('strong');
      num.className = 'schedule-stat-count';
      num.textContent = String(count);
      btn.append(lbl, num);
      btn.addEventListener('click', onSelect);
      return btn;
    };
    summaryHost.replaceChildren(
      makeStatChip({
        key: 'overdue',
        label: en ? 'Overdue' : 'En retard',
        count: overdueCount,
        extraClass: 'is-overdue',
        active: overdueActive,
        title: en ? 'Show all overdue follow-ups and consultations' : 'Voir tous les suivis et consultations en retard',
        onSelect: () => {
          if ($('filter-urgency')?.value === 'overdue') {
            $('filter-urgency').value = 'all';
          } else {
            if ($('filter-urgency')) $('filter-urgency').value = 'overdue';
            if ($('filter-status')) $('filter-status').value = 'all';
            if ($('filter-approach')) $('filter-approach').value = 'all';
            if ($('queue-search')) $('queue-search').value = '';
            if ($('filter-all-dates')) $('filter-all-dates').checked = false;
            if (scheduleViewMode !== 'list') setScheduleViewMode('list', { persist: false });
          }
          renderSchedule();
          if ($('filter-urgency')?.value === 'overdue') {
            $('schedule-list')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
          }
        },
      }),
      makeStatChip({
        key: 'pending',
        label: en ? 'Pending' : 'En attente',
        count: pendingCount,
        extraClass: 'is-pending',
        active: pendingActive,
        title: en ? `Pending (${headingText})` : `En attente (${headingText})`,
        onSelect: () => {
          if (pendingActive) {
            if ($('filter-status')) $('filter-status').value = 'all';
          } else {
            if ($('filter-status')) $('filter-status').value = 'pending';
            if ($('filter-urgency')?.value === 'overdue') $('filter-urgency').value = 'all';
          }
          renderSchedule();
        },
      }),
      makeStatChip({
        key: 'completed',
        label: en ? 'Completed' : 'Complété',
        count: completedCount,
        extraClass: 'is-completed',
        active: completedActive,
        title: en ? `Completed (${headingText})` : `Complété (${headingText})`,
        onSelect: () => {
          if (completedActive) {
            if ($('filter-status')) $('filter-status').value = 'all';
          } else {
            if ($('filter-status')) $('filter-status').value = 'done';
            if ($('filter-urgency')?.value === 'overdue') $('filter-urgency').value = 'all';
          }
          renderSchedule();
        },
      }),
    );
  }
  const calHost = $('schedule-calendar-view');
  if (scheduleViewMode !== 'list' && calHost) {
    list.replaceChildren();
    if ($('schedule-empty')) $('schedule-empty').hidden = true;
    if (scheduleViewMode === 'month') {
      renderMonthCalendarView(calHost, combined, { year: calYear, month: calMonth, todayKey, en });
    } else if (scheduleViewMode === 'week') {
      renderWeekCalendarView(calHost, combined, { weekStartIso, todayKey, en });
    } else {
      renderDayCalendarView(calHost, combined, { dayIso: selectedDay, todayKey, en });
    }
    return;
  }
  list.replaceChildren();

  for (const entry of combined) {
    const row = document.createElement('li');
    row.className = 'appointment-item';
    if (entry.kind === 'followup') {
      const fu = entry.item;
      const isOverdue = fu.status === 'pending' && Boolean(fu.dueOn) && fu.dueOn < todayKey;
      const isMissingRamq = fu.status === 'pending' && !fu.patientRamq;
      row.dataset.urgency = fu.urgency ?? 'non-urgent';
      row.dataset.priorityLane = priorityLaneFor(fu, 'followup');
      if (fu.status === 'completed') row.dataset.status = 'completed';
      const time = document.createElement('span');
      time.className = 'slot-time';
      if (Number.isFinite(fu.appointmentAt)) {
        time.textContent = (showMultiDay || urgencyFilter === 'overdue' || urgencyFilter === 'missing-ramq')
          ? `${fu.dueOn ?? ''} · ${timeLabel(new Date(fu.appointmentAt))}`
          : timeLabel(new Date(fu.appointmentAt));
      } else {
        time.textContent = fu.dueOn ?? '—';
      }
      const body = document.createElement('div');
      const title = document.createElement('strong');
      const occ = fu.plannedCount > 1 && fu.occurrenceIndex ? ` (#${fu.occurrenceIndex}/${fu.plannedCount})` : '';
      const fullName = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim();
      title.textContent = fullName || fu.patientRamq || (fu.rxNumber ? `Rx ${fu.rxNumber}` : (fu.rxRef ? `${en ? 'Ref.' : 'Réf.'} ${fu.rxRef}` : (en ? 'Clinical follow-up' : 'Suivi clinique')));
      const meta = document.createElement('div');
      meta.className = 'slot-meta';
      const outcomeText = followUpOutcomeLabel(fu.outcome);
      if (fu.status === 'completed') {
        const donePill = makeUrgencyPill(fu.urgency, true);
        if (fu.outcome && outcomeText) {
          donePill.textContent = outcomeText;
        }
        meta.append(donePill, document.createTextNode(' '));
      } else {
        meta.append(makeUrgencyPill(fu.urgency, false), document.createTextNode(' '));
      }
      const fuTypePill = el('span', 'cat-pill', `${actLabelText(fu.actType)}${occ}`);
      fuTypePill.dataset.cat = followUpCategory(fu);
      meta.append(fuTypePill, document.createTextNode(' '));
      if (isOverdue) {
        meta.append(el('span', 'followup-flag-pill is-overdue', en ? 'Overdue' : 'En retard'), document.createTextNode(' '));
      }
      if (isMissingRamq) {
        meta.append(el('span', 'followup-flag-pill is-missing-ramq', en ? 'No RAMQ' : 'Sans RAMQ'), document.createTextNode(' '));
      }
      if (fu.status !== 'completed' && fu.outcome && outcomeText) {
        meta.append(el('span', 'followup-flag-pill is-outcome', outcomeText), document.createTextNode(' '));
      }
      const attachedDocsForFu = Array.isArray(fu.attachedDocs) ? fu.attachedDocs.filter(Boolean) : [];
      if (attachedDocsForFu.length) {
        const doctorCount = attachedDocsForFu.filter((doc) => doc.kind !== 'lab').length;
        const labCount = attachedDocsForFu.filter((doc) => doc.kind === 'lab').length;
        const docBits = [
          doctorCount ? `${en ? 'MD notice' : 'Avis MD'}${doctorCount > 1 ? ` ×${doctorCount}` : ''}` : '',
          labCount ? `${en ? 'Lab' : 'Labo'}${labCount > 1 ? ` ×${labCount}` : ''}` : '',
        ].filter(Boolean);
        meta.append(el('span', 'followup-doc-pill', docBits.join(' · ')), document.createTextNode(' '));
      }
      const trailingMeta = [
        fu.patientRamq && fullName ? `RAMQ ${fu.patientRamq}` : null,
        fu.rxNumber && (fullName || fu.patientRamq) ? `Rx ${fu.rxNumber}` : null,
        fu.rxRef && (fullName || fu.patientRamq || fu.rxNumber) ? `${en ? 'Ref.' : 'Réf.'} ${fu.rxRef}` : null,
        fu.initials ? `Init. ${fu.initials}` : null,
      ].filter(Boolean).join(' · ');
      if (trailingMeta) meta.append(document.createTextNode(trailingMeta));
      body.append(title, meta);
      const appendExpandableScheduleNote = (className, noteText) => {
        const clean = String(noteText ?? '').trim();
        if (!clean) return;
        const p = el('p', className, clean);
        const lineCount = clean.split(/\r?\n/).length;
        if (clean.length > 140 || lineCount > 2) {
          p.classList.add('is-clamped');
          const wrap = el('div', 'slot-note-wrap');
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'slot-note-expand-btn';
          toggleBtn.setAttribute('aria-expanded', 'false');
          toggleBtn.textContent = en ? 'Show more ▾' : 'Voir plus ▾';
          toggleBtn.addEventListener('click', () => {
            const expanded = !p.classList.contains('is-expanded');
            p.classList.toggle('is-expanded', expanded);
            p.classList.toggle('is-clamped', !expanded);
            toggleBtn.setAttribute('aria-expanded', String(expanded));
            toggleBtn.textContent = expanded
              ? (en ? 'Show less ▴' : 'Réduire ▴')
              : (en ? 'Show more ▾' : 'Voir plus ▾');
          });
          wrap.append(p, toggleBtn);
          body.append(wrap);
        } else {
          body.append(p);
        }
      };
      if (fu.note) {
        appendExpandableScheduleNote('slot-note muted small', fu.note);
      }
      if (fu.interventionNote) {
        appendExpandableScheduleNote('slot-intervention-note small', `${en ? 'Intervention:' : 'Intervention :'} ${fu.interventionNote}`);
      }
      const actions = document.createElement('div');
      actions.className = 'schedule-row-actions';
      const makeSchedBtn = (label, extraClass, onPress) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `schedule-act-btn ${extraClass}`;
        btn.textContent = label;
        btn.addEventListener('click', onPress);
        return btn;
      };
      if (fu.status === 'pending') {
        actions.append(makeSchedBtn(en ? 'Handle' : 'Traiter', 'is-primary-subtle', () => openFollowUpActionDialog(fu)));
        if (fu.caseId) {
          actions.append(makeSchedBtn(en ? 'File' : 'Dossier', 'is-ghost', () => { panel('cases'); void openCase(fu.caseId); }));
        }
        actions.append(makeSchedBtn(en ? '+7 d' : '+7 j', 'is-ghost', async () => {
          const base = validIsoDate(fu.dueOn) ? fu.dueOn : dayKey(new Date());
          const nextDue = addIsoDays(base, 7);
          const r = await api('pharmacy-followup-update', { id: fu.id, dueOn: nextDue });
          if (r?.ok) {
            await loadFollowUps();
            renderMonth();
            renderSchedule();
            result(en ? `Follow-up rescheduled to ${nextDue}.` : `Suivi reporté au ${nextDue}.`);
          }
        }));
        actions.append(makeSchedBtn(en ? 'Edit' : 'Modifier', 'is-ghost', () => openFollowUpEditDialog(fu)));
        actions.append(makeSchedBtn(en ? 'Complete' : 'Compléter', 'is-ghost is-done-subtle', async () => {
          const r = await api('pharmacy-followup-update', { id: fu.id, status: 'completed' });
          if (r?.ok) {
            await loadFollowUps();
            renderMonth();
            renderSchedule();
            renderSettingsStats();
            result(en ? 'Follow-up completed.' : 'Suivi complété.');
          }
        }));
      } else {
        actions.append(makeSchedBtn(en ? '+ Follow-up' : '+ Nouveau suivi', 'is-primary-subtle', () => openFollowUpActionDialog(fu, { focusAddNext: true })));
        actions.append(makeSchedBtn(en ? 'Note / Follow-up' : 'Note / Suivi', 'is-ghost', () => openFollowUpActionDialog(fu)));
        if (fu.caseId) {
          actions.append(makeSchedBtn(en ? 'File' : 'Dossier', 'is-ghost', () => { panel('cases'); void openCase(fu.caseId); }));
        }
        actions.append(makeSchedBtn(en ? 'Reopen' : 'Rouvrir', 'is-ghost', async () => {
          const r = await api('pharmacy-followup-update', { id: fu.id, status: 'pending' });
          if (r?.ok) {
            await loadFollowUps();
            renderMonth();
            renderSchedule();
            renderSettingsStats();
            result(en ? 'Follow-up reopened.' : 'Suivi rouvert (en attente).');
          }
        }));
        actions.append(makeSchedBtn(en ? 'Edit' : 'Modifier', 'is-ghost', () => openFollowUpEditDialog(fu)));
      }
      row.append(time, body, actions);
      list.append(row);
      continue;
    }
    const item = entry.item;
    const isCompleted = item.status === 'done';
    const caseOverdue = isCaseOverdue(item, todayKey);
    row.dataset.urgency = item.urgency ?? 'non-urgent';
    row.dataset.priorityLane = priorityLaneFor(item);
    if (isCompleted) row.dataset.status = 'completed';
    const time = document.createElement('span');
    time.className = 'slot-time';
    const appt = appointmentDate(item);
    const shortTime = appt ? timeLabel(appt) : timeLabel(caseDate(item));
    time.textContent = (showMultiDay || urgencyFilter === 'overdue') ? `${caseDayKey(item)} · ${shortTime}` : shortTime;
    const body = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = item.patientName || statusLabel(item);
    const meta = document.createElement('div');
    meta.className = 'slot-meta';
    meta.append(makeUrgencyPill(item.urgency, isCompleted), document.createTextNode(' '));
    meta.append(makeCategoryPill(item), document.createTextNode(' '));
    if (caseOverdue) {
      meta.append(el('span', 'followup-flag-pill is-overdue', en ? 'Overdue' : 'En retard'), document.createTextNode(' '));
    }
    meta.append(document.createTextNode([
      approachLabel(item.approach),
      statusLabel(item),
      item.reason,
    ].filter(Boolean).join(' · ')));
    body.append(name, meta);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'schedule-act-btn is-ghost';
    button.textContent = en ? 'Open' : 'Ouvrir';
    button.addEventListener('click', () => {
      panel('cases');
      void openCase(item.id);
    });
    row.append(time, body, button);
    list.append(row);
  }
  if ($('schedule-empty')) {
    $('schedule-empty').hidden = combined.length > 0;
    let emptyMsg = '';
    if (!combined.length) {
      if (urgencyFilter === 'overdue') {
        emptyMsg = en ? 'No overdue follow-ups or consultations.' : 'Aucun suivi ni consultation en retard.';
      } else if (allDates) {
        emptyMsg = en ? 'No matching items.' : 'Aucun élément correspondant.';
      } else if (range.isRange) {
        emptyMsg = en ? 'No appointments or follow-ups in this date range.' : 'Aucun rendez-vous ni suivi sur cette plage de dates.';
      } else {
        emptyMsg = en ? 'No appointments on this date.' : 'Aucun rendez-vous à cette date.';
      }
    }
    $('schedule-empty').textContent = emptyMsg;
  }
}

function renderHistory() {
  const list = $('history-list');
  if (!list) return;
  const en = isDashEn();
  list.replaceChildren();
  const needle = ($('history-search')?.value ?? '').trim().toLowerCase();
  const items = allCases.filter((item) => !needle
    || [item.patientName, item.phone, item.reason, item.id].filter(Boolean).join(' ').toLowerCase().includes(needle))
    .slice().sort((left, right) => caseDate(right) - caseDate(left));
  for (const item of items) {
    const row = document.createElement('li');
    row.className = 'history-item';
    const lane = priorityLaneFor(item);
    row.dataset.priorityLane = lane;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-card-btn';
    button.dataset.priorityLane = lane;
    const isCompleted = item.status === 'done';

    const main = el('span', 'history-card-main');
    const topLine = el('span', 'history-card-top');
    topLine.append(
      el('strong', 'history-card-name', item.patientName || (en ? 'Unnamed patient' : 'Patient sans nom')),
      makeUrgencyPill(item.urgency, isCompleted),
      makeCategoryPill(item),
      el('span', 'case-chip case-chip-status', statusLabel(item)),
    );
    const metaParts = [
      (en ? APPROACH_LABELS_EN[item.approach] : APPROACH_LABELS[item.approach]) ? approachLabel(item.approach) : '',
      item.reason || '',
    ].filter(Boolean);
    main.append(topLine);
    if (metaParts.length) main.append(el('span', 'history-card-sub muted small', metaParts.join(' · ')));

    const when = el('span', 'history-card-when muted small', compactWhen(caseDate(item)));
    button.append(main, when);
    button.addEventListener('click', () => {
      panel('cases');
      void openCase(item.id);
    });
    row.append(button);
    list.append(row);
  }
  if ($('history-empty')) {
    $('history-empty').hidden = items.length > 0;
    $('history-empty').textContent = items.length ? '' : (en ? 'No consultations in history.' : 'Aucune consultation dans l’historique.');
  }
}

function renderCaseWorkflow(reply) {
  const host = $('workflow-progress-list');
  if (!host) return;
  const en = isDashEn();
  host.replaceChildren();
  const overrides = reply?.workflowSteps ?? {};
  const clinical = reply?.clinical ?? {};
  const documentationDone = Boolean(overrides.documentation || clinical.documentation?.finalNote || clinical.documentationSavedAt);
  const auto = {
    patient_form: true,
    tech_confirmed: Boolean(overrides.tech_confirmed || reply?.approach === 'assisted'),
    intervention: Boolean(overrides.intervention || overrides.pharmacist_eval || clinical.intervention?.summary || clinical.intervention?.patientSummary
      || documentationDone || (reply?.notes?.length ?? 0) > 0 || reply?.status === 'callback' || reply?.status === 'done'),
    follow_up: Boolean(overrides.follow_up || clinical.noFollowUpRequired === true || allFollowUps.some((f) => f.caseId === selected)),
    completed: reply?.status === 'done' || Boolean(overrides.completed),
  };
  const states = PROGRESS_STEPS.map((step) => ({
    ...step,
    label: en ? (step.en ?? step.label) : step.label,
    done: step.id === 'intervention'
      ? (typeof overrides.intervention === 'boolean' ? overrides.intervention : auto.intervention)
      : (typeof overrides[step.id] === 'boolean' ? overrides[step.id] : auto[step.id]),
  }));
  const firstPending = states.findIndex((step) => !step.done);
  states.forEach((step, index) => {
    const li = document.createElement('li');
    li.className = 'workflow-step';
    const state = step.done ? 'done' : (index === firstPending ? 'current' : 'pending');
    li.dataset.state = state;
    const dot = el('span', 'workflow-step-dot', step.done ? '✓' : String(index + 1));
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workflow-step-nav';
    button.setAttribute(
      'aria-label',
      `${step.label} — ${step.done ? (en ? 'Completed' : 'Terminé') : state === 'current' ? (en ? 'In progress' : 'En cours') : (en ? 'To do' : 'À faire')}`,
    );
    const label = document.createElement('span');
    label.className = 'workflow-step-label';
    label.textContent = step.label;
    if (state === 'current') {
      const sub = el('span', 'workflow-step-sub', en ? 'In progress' : 'En cours');
      label.append(sub);
    }
    button.append(label);
    button.addEventListener('click', () => focusSection(step.target));
    li.append(dot, button);
    host.append(li);
  });

  const techBadge = $('stage-done-tech');
  if (techBadge) {
    const initials = String(clinical.techInitials ?? '').trim();
    const confirmedLabel = en ? '✓ Confirmed' : '✓ Confirmé';
    techBadge.textContent = auto.tech_confirmed ? (initials ? `${confirmedLabel} (${initials})` : confirmedLabel) : '';
    techBadge.hidden = !auto.tech_confirmed;
  }
  const pharmBadge = $('stage-done-pharm');
  if (pharmBadge) {
    pharmBadge.textContent = auto.intervention ? (en ? '✓ Saved' : '✓ Enregistré') : '';
    pharmBadge.hidden = !auto.intervention;
  }
  const followUpBadge = $('stage-done-followup');
  if (followUpBadge) {
    const noFu = clinical.noFollowUpRequired === true;
    followUpBadge.textContent = auto.follow_up ? (noFu ? '✓ Aucun suivi' : '✓ Planifié') : '';
    followUpBadge.hidden = !auto.follow_up;
  }
  syncCaseCompleteButton(reply);
}

function renderCaseNotes(notes = []) {
  const host = $('case-notes-list');
  if (!host) return;
  host.replaceChildren();
  for (const n of notes) {
    const li = document.createElement('li');
    li.textContent = `${compactWhen(n.at)} — ${n.text}`;
    host.append(li);
  }
}

// ---- clinical metrics & tech validation ---------------------------------------------------
const techExpandedDetail = new Set();

function effectiveTechComplements(reply = selectedCase) {
  return { ...(reply?.clinical?.techComplements ?? {}), ...techCompDraft };
}

function setCollecteTab(tab = 'general') {
  const normalized = ['general', 'vitals', 'labs'].includes(tab) ? tab : 'general';
  activeCollecteTab = normalized;
  for (const key of ['general', 'vitals', 'labs']) {
    const btn = $(`collecte-tab-${key}`);
    const pane = $(`tech-collecte-pane-${key}`);
    const active = key === normalized;
    if (btn) btn.setAttribute('aria-selected', String(active));
    if (pane) pane.hidden = !active;
  }
}

function techCompState(item, reply = selectedCase) {
  const merged = effectiveTechComplements(reply);
  const tr = reply?.id ? (caseTranslationCache.get(caseTranslationKey(reply.id, dashLang())) ?? null) : null;
  if (item.type === 'text') {
    const raw = Object.hasOwn(merged, item.key)
      ? merged[item.key]
      : (tr?.clinicalTexts?.[item.key] || item.fromForm(reply?.form));
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) {
      if (techExpandedDetail.has(item.key)) return { value: 'yes', detail: '' };
      return { value: null, detail: '' };
    }
    if (isNoneAnswerText(trimmed)) return { value: 'no', detail: '' };
    return { value: 'yes', detail: trimmed };
  }
  const val = Object.hasOwn(merged, item.key) ? merged[item.key] : item.fromForm(reply?.form);
  const normalized = item.type === 'smoking'
    ? (['yes', 'no', 'former'].includes(val) ? val : null)
    : (val === 'yes' || val === 'no' ? val : null);
  const detail = item.detailKey
    ? String(Object.hasOwn(merged, item.detailKey)
        ? (merged[item.detailKey] ?? '')
        : (tr?.clinicalTexts?.[item.detailKey] || item.detailFromForm?.(reply?.form) || ''))
    : '';
  return { value: normalized, detail };
}

function renderTechValidationAlerts(reply = selectedCase) {
  const box = $('tech-validation-alerts');
  const idAlert = $('identity-alert');
  const missingList = $('tech-missing-list');
  if (!box || !reply) return;

  const needsId = typeof needsIdentityConfirmation === 'function' && needsIdentityConfirmation(reply.form);
  if (idAlert) idAlert.hidden = !needsId;

  const identity = reply.form?.identity ?? {};
  const clinical = reply.clinical ?? {};
  const missing = [];
  if (!validIsoDate(identity.dateOfBirth)) missing.push('Date de naissance');
  if (identity.sex !== 'female' && identity.sex !== 'male') missing.push('Sexe biologique');
  const hasW = Boolean(bioWeightKg('tech-weight') ?? clinical.techBiometrics?.weightKg ?? identity.weightKg);
  const hasH = Boolean(bioHeightCm('tech-height') ?? clinical.techBiometrics?.heightCm ?? identity.heightCm);
  if (!hasW) missing.push('Poids');
  if (!hasH) missing.push('Taille');
  for (const item of TECH_COMPLEMENT_ITEMS) {
    if (techCompState(item, reply).value === null) missing.push(item.label);
  }

  if (missingList) {
    missingList.replaceChildren();
    if (missing.length) {
      for (const label of missing) missingList.append(el('li', '', label));
    }
    missingList.hidden = missing.length === 0;
  }
  box.hidden = !needsId && missing.length === 0;
}

function syncTechBiometricsDetails(reply = selectedCase, _opts = {}) {
  const summary = $('tech-biometrics-summary');
  const status = $('tech-bio-status');
  if (!reply) return;
  const clinical = reply.clinical ?? {};
  const identity = reply.form?.identity ?? {};
  const w = bioWeightKg('tech-weight') ?? clinical.techBiometrics?.weightKg ?? identity.weightKg ?? null;
  const h = bioHeightCm('tech-height') ?? clinical.techBiometrics?.heightCm ?? identity.heightCm ?? null;
  const hasBoth = Boolean(w && h);
  if (summary) {
    summary.textContent = hasBoth
      ? `Biométrie — ${w} kg · ${h} cm`
      : 'Biométrie (Poids / Taille — à compléter)';
  }
  if (status) {
    status.textContent = hasBoth ? 'Complet' : 'À compléter';
  }
}

function syncTechComplementsDetails(reply = selectedCase, { syncOpen = false } = {}) {
  const details = $('tech-complements-details');
  const summary = $('tech-complements-summary');
  if (!details || !reply) return;
  const anyMissing = TECH_COMPLEMENT_ITEMS.some((item) => techCompState(item, reply).value === null);
  const clinical = reply.clinical ?? {};
  const identity = reply.form?.identity ?? {};
  const hasW = Boolean(bioWeightKg('tech-weight') ?? clinical.techBiometrics?.weightKg ?? identity.weightKg);
  const hasH = Boolean(bioHeightCm('tech-height') ?? clinical.techBiometrics?.heightCm ?? identity.heightCm);
  const bioMissing = !hasW || !hasH;
  if (syncOpen) {
    details.open = anyMissing || bioMissing;
  }
  if (summary) {
    summary.textContent = (anyMissing || bioMissing)
      ? 'Collecte de données (à compléter)'
      : 'Collecte de données (complet)';
  }
}

function scheduleBiometricsSave() {
  if (!selected) return;
  bioDirty = true;
  if (bioSaveTimer) globalThis.clearTimeout?.(bioSaveTimer);
  bioSaveTimer = globalThis.setTimeout?.(() => { void flushBiometricsSave(); }, 450);
}

async function flushBiometricsSave() {
  if (bioSaveTimer) { globalThis.clearTimeout?.(bioSaveTimer); bioSaveTimer = null; }
  if (!bioDirty || !selected) return true;
  bioDirty = false;
  const weight = bioWeightKg('tech-weight');
  const height = bioHeightCm('tech-height');
  const reply = await clinicalFetch({
    techBiometrics: {
      ...(weight !== null ? { weightKg: weight } : {}),
      ...(height !== null ? { heightCm: height } : {}),
    },
  }, 'tech-message', { quiet: true });
  return Boolean(reply?.ok);
}

function scheduleTechComplementsSave() {
  if (!selected) return;
  techCompDirty = true;
  text('tech-complements-status', 'Enregistrement…');
  if (techCompTimer) globalThis.clearTimeout?.(techCompTimer);
  techCompTimer = globalThis.setTimeout?.(() => { void flushTechComplements(); }, 450);
}

async function flushTechComplements() {
  if (techCompTimer) { globalThis.clearTimeout?.(techCompTimer); techCompTimer = null; }
  if (!techCompDirty || !selected) return true;
  techCompDirty = false;
  const payload = effectiveTechComplements(selectedCase);
  const reply = await clinicalFetch({ techComplements: payload }, 'tech-complements-status', { quiet: true });
  if (reply?.ok) {
    text('tech-complements-status', 'Vérifications enregistrées.');
    return true;
  }
  return false;
}

function renderTechComplements(reply = selectedCase) {
  const host = $('tech-complements-grid');
  if (!host || !reply) return;
  host.replaceChildren();
  for (const item of TECH_COMPLEMENT_ITEMS) {
    const state = techCompState(item, reply);
    const wrap = el('div', 'collecte-item');
    wrap.dataset.techCompKey = item.key;
    if (item.key === 'allergies' || item.key === 'intolerances') {
      wrap.dataset.safety = item.key;
    }
    wrap.append(el('span', '', item.label));

    const btns = el('div', 'collecte-btns');
    const choices = item.type === 'smoking'
      ? [{ val: 'yes', label: 'Oui' }, { val: 'former', label: 'Ex' }, { val: 'no', label: 'Non' }]
      : [{ val: 'yes', label: 'Oui' }, { val: 'no', label: 'Non' }];

    const detailWrap = el('div', 'collecte-detail');
    detailWrap.hidden = state.value !== 'yes';
    const detailInput = document.createElement('input');
    detailInput.type = 'text';
    detailInput.maxLength = 400;
    detailInput.placeholder = item.detailPlaceholder;
    detailInput.value = state.detail;
    detailInput.setAttribute('aria-label', `${item.label} — précision`);
    detailInput.addEventListener('input', () => {
      const targetKey = item.type === 'text' ? item.key : item.detailKey;
      techCompDraft[targetKey] = detailInput.value.trim() || null;
      if (selectedCase) selectedCase.clinical = { ...(selectedCase.clinical ?? {}), techComplements: effectiveTechComplements(selectedCase) };
      renderTechValidationAlerts(selectedCase);
      syncTechComplementsDetails(selectedCase);
      renderCalcScores(selectedCase);
      scheduleTechComplementsSave();
    });
    detailWrap.append(detailInput);

    const refreshItemButtons = (activeVal) => {
      for (const b of btns.querySelectorAll?.('button[data-val]') ?? []) {
        b.setAttribute('aria-pressed', String(b.dataset.val === activeVal));
      }
      detailWrap.hidden = activeVal !== 'yes';
    };

    for (const c of choices) {
      const btn = el('button', '', c.label);
      btn.type = 'button';
      btn.dataset.val = c.val;
      btn.setAttribute('aria-pressed', String(state.value === c.val));
      btn.addEventListener('click', () => {
        if (item.type === 'text') {
          if (c.val === 'no') {
            techExpandedDetail.delete(item.key);
            techCompDraft[item.key] = item.noneValue;
            detailInput.value = '';
          } else {
            techExpandedDetail.add(item.key);
            const currentVal = String(detailInput.value ?? '').trim();
            techCompDraft[item.key] = currentVal || '';
          }
        } else {
          techCompDraft[item.key] = c.val;
          if (c.val !== 'yes' && item.detailKey) {
            techCompDraft[item.detailKey] = null;
          }
        }
        if (selectedCase) {
          selectedCase.clinical = { ...(selectedCase.clinical ?? {}), techComplements: effectiveTechComplements(selectedCase) };
        }
        refreshItemButtons(c.val);
        renderTechValidationAlerts(selectedCase);
        syncTechComplementsDetails(selectedCase);
        renderCalcScores(selectedCase);
        scheduleTechComplementsSave();
        if (c.val === 'yes') detailInput.focus?.();
      });
      btns.append(btn);
    }

    wrap.append(btns, detailWrap);
    host.append(wrap);
  }
}

function setVitalKind(kind = 'blood-pressure') {
  const normalized = kind === 'glycemia' ? 'glycemia' : 'blood-pressure';
  if ($('vital-kind')) $('vital-kind').value = normalized;
  for (const btn of document.querySelectorAll?.('#vital-kind-group button[data-vital-kind]') ?? []) {
    const active = btn.dataset.vitalKind === normalized;
    btn.setAttribute('aria-checked', String(active));
  }
  if ($('vital-bp-fields')) $('vital-bp-fields').hidden = normalized !== 'blood-pressure';
  if ($('vital-glycemia-field')) $('vital-glycemia-field').hidden = normalized !== 'glycemia';
}

function metricsFor(reply = selectedCase) {
  if (!reply || typeof computeDashboardMetrics !== 'function') return null;
  const clinical = { ...(reply.clinical ?? {}) };
  clinical.techComplements = effectiveTechComplements(reply);
  const evaluation = { ...(clinical.evaluation ?? {}) };
  const ackNode = $('eval-frs-confirm');
  const htaNode = $('eval-treated-hta');
  const acked = ackNode ? Boolean(ackNode.checked) : (evaluation.frsModelAcknowledged === true);
  evaluation.frsModelAcknowledged = acked;
  evaluation.treatedHta = htaNode
    ? Boolean(htaNode.checked)
    : (typeof evaluation.treatedHta === 'boolean' ? evaluation.treatedHta : (acked ? false : null));
  clinical.evaluation = evaluation;
  const weight = bioWeightKg('tech-weight');
  const height = bioHeightCm('tech-height');
  if (weight !== null || height !== null) {
    clinical.techBiometrics = {
      ...(clinical.techBiometrics ?? {}),
      ...(weight !== null ? { weightKg: weight } : {}),
      ...(height !== null ? { heightCm: height } : {}),
    };
  }
  return computeDashboardMetrics({ form: reply.form ?? {}, clinical });
}

function frsMissingNote(missing = []) {
  const map = {
    'model-not-acknowledged': 'Confirmation du modèle coronarien (CHD) requise',
    'age-out-of-band': 'Âge (20–79 ans requis)',
    'age-invalid': 'Âge exact',
    'sex-required': 'Sexe',
    'cholesterol-invalid': 'Cholestérol total (mmol/L)',
    'cholesterol-date-required': 'Date du cholestérol',
    'chol-invalid': 'Chol total',
    'chol-date-required': 'Date Chol',
    'hdl-invalid': 'HDL (mmol/L)',
    'hdl-date-required': 'Date HDL',
    'sbp-invalid': 'TAs (signes vitaux)',
    'bp-date-required': 'Date TA',
    'smoking-required': 'Statut tabagique (Validation Tech / ATP)',
    'smoker-required': 'Statut tabagique (Validation Tech / ATP)',
    'hta-treatment-required': 'Statut de l’HTA : traitée / non traitée',
  };
  const labels = missing.map((code) => map[code] || code).filter(Boolean);
  return labels.length ? `Requis : ${labels.join(', ')}` : 'Données incomplètes';
}

function makeCalcCardElement(card, treatedChecked, frsAcked = false) {
  const box = el('div', 'calc-kpi-card');
  const head = el('div', 'calc-kpi-head');
  head.append(el('span', 'calc-kpi-label', card.label));
  if (card.info) {
    const wrap = el('span', 'calc-info-wrap');
    const infoBtn = el('button', 'calc-info-btn', 'i');
    infoBtn.type = 'button';
    infoBtn.setAttribute('aria-label', `Détails ${card.label} : ${card.info}`);
    const pop = el('span', 'calc-info-popover', card.info);
    pop.setAttribute('role', 'tooltip');
    wrap.append(infoBtn, pop);
    head.append(wrap);
  }
  box.append(head, el('span', 'calc-kpi-value', card.value), el('span', 'calc-kpi-note', card.short || ''));
  if (card.id === 'frs') {
    const ackWrap = document.createElement('label');
    ackWrap.className = 'frs-hta-check';
    const ackCheck = document.createElement('input');
    ackCheck.type = 'checkbox';
    ackCheck.id = 'eval-frs-confirm';
    ackCheck.checked = frsAcked === true;
    ackCheck.addEventListener('change', () => {
      if (!selectedCase) return;
      const treated = Boolean($('eval-treated-hta')?.checked);
      selectedCase.clinical = {
        ...(selectedCase.clinical ?? {}),
        evaluation: {
          ...(selectedCase.clinical?.evaluation ?? {}),
          frsModelAcknowledged: ackCheck.checked,
          treatedHta: treated,
        },
      };
      renderCalcScores(selectedCase);
      void clinicalFetch({
        calcOnly: true,
        evaluation: { frsModelAcknowledged: ackCheck.checked, treatedHta: treated },
      }, 'eval-message', { quiet: true });
    });
    ackWrap.append(ackCheck, document.createTextNode(' Modèle coronarien (CHD, non validé)'));

    const htaWrap = document.createElement('label');
    htaWrap.className = 'frs-hta-check';
    const htaCheck = document.createElement('input');
    htaCheck.type = 'checkbox';
    htaCheck.id = 'eval-treated-hta';
    htaCheck.checked = treatedChecked;
    htaCheck.addEventListener('change', () => {
      if (!selectedCase) return;
      const confirmed = Boolean($('eval-frs-confirm')?.checked);
      selectedCase.clinical = {
        ...(selectedCase.clinical ?? {}),
        evaluation: { ...(selectedCase.clinical?.evaluation ?? {}), treatedHta: htaCheck.checked },
      };
      renderCalcScores(selectedCase);
      void clinicalFetch({
        calcOnly: true,
        evaluation: { treatedHta: htaCheck.checked, frsModelAcknowledged: confirmed },
      }, 'eval-message', { quiet: true });
    });
    htaWrap.append(htaCheck, document.createTextNode(' HTA traitée'));
    box.append(ackWrap, htaWrap);
  }
  return box;
}

function renderCalcScores(reply = selectedCase) {
  const wrap = $('calc-scores-wrap');
  const host = $('calc-scores-grid');
  if (!host) return;
  const heading = $('calc-scores-heading');
  const treatedChecked = reply?.clinical?.evaluation?.treatedHta === true;
  const frsAcked = reply?.clinical?.evaluation?.frsModelAcknowledged === true;
  host.replaceChildren();
  const metrics = metricsFor(reply);
  const format = (value, unit) => (value === null || value === undefined || value === '' ? 'Non disponible' : `${value}${unit ? ` ${unit}` : ''}`);
  const egfr = metrics?.egfrCkdEpi?.value;
  const labDfge = metrics?.dfge?.value;
  const ckdStage = metrics?.ckdStage;
  const dfgParts = [];
  if (egfr !== null && egfr !== undefined) dfgParts.push(`CKD-EPI 2021${labDfge !== null && labDfge !== undefined ? ` · Labo ${labDfge}` : ''}`);
  else if (labDfge !== null && labDfge !== undefined) dfgParts.push('DFGe du laboratoire');
  else dfgParts.push('Créatinine datée requise');
  if (ckdStage) dfgParts.push(`Stade ${ckdStage}`);

  const bmi = metrics?.bmi;
  const bmiIsPediatric = bmi?.category === 'pediatric-use-percentile';
  const bmiCategory = bmiIsPediatric
    ? 'Courbe pédiatrique (< 18 ans)'
    : ({ underweight: 'Maigreur', normal: 'Normal', overweight: 'Embonpoint', obese: 'Obésité' }[bmi?.category] ?? null);
  const clcrNote = metrics?.clcrAdjusted?.value
    ? `Poids ajusté : ${metrics.clcrAdjusted.value} mL/min`
    : (metrics?.clcr?.value === null || metrics?.clcr?.value === undefined ? 'Créatinine datée, poids, sexe' : 'Estimation adulte');
  const frsCategoryLabel = { low: 'Risque faible (<10%)', intermediate: 'Risque intermédiaire (10–19%)', high: 'Risque élevé (≥20%)' }[metrics?.frs?.category] ?? null;

  const coreById = {
    bmi: {
      id: 'bmi',
      shortLabel: 'IMC',
      label: 'IMC (BMI)',
      value: format(bmi?.value, 'kg/m²'),
      available: bmi?.value !== null && bmi?.value !== undefined,
      short: bmiCategory ?? 'À compléter',
      info: bmiIsPediatric
        ? 'Courbe de croissance pédiatrique requise (< 18 ans) — seuils adultes de l’OMS non applicables.'
        : (bmiCategory ? `Catégorie : ${bmiCategory} (poids/taille²).` : 'Requis : poids et taille.'),
    },
    clcr: {
      id: 'clcr',
      shortLabel: 'ClCr',
      label: 'ClCr (Cockcroft-Gault)',
      value: format(metrics?.clcr?.value, 'mL/min'),
      available: metrics?.clcr?.value !== null && metrics?.clcr?.value !== undefined,
      short: metrics?.clcrAdjusted?.value ? `Ajustée ${metrics.clcrAdjusted.value}` : (metrics?.clcr?.value ? 'Adulte' : 'À compléter'),
      info: clcrNote,
    },
    egfr: {
      id: 'egfr',
      shortLabel: 'DFGe',
      label: 'DFG / DFGe',
      value: format(egfr ?? labDfge, 'mL/min/1,73m²'),
      available: (egfr ?? labDfge) !== null && (egfr ?? labDfge) !== undefined,
      short: ckdStage ? `Stade ${ckdStage}` : (egfr || labDfge ? 'Calculé' : 'À compléter'),
      info: dfgParts.join(' · '),
    },
    frs: {
      id: 'frs',
      shortLabel: 'FRS 10 ans (CHD)',
      label: 'FRS 10 ans (CHD)',
      value: format(metrics?.frs?.score, '%'),
      available: metrics?.frs?.score !== null && metrics?.frs?.score !== undefined,
      onlyMissingAck: metrics?.frs?.missing?.length === 1 && metrics.frs.missing[0] === 'model-not-acknowledged',
      short: frsCategoryLabel
        ? `${frsCategoryLabel} · CHD non validé`
        : (metrics?.frs?.missing?.includes('model-not-acknowledged') ? 'Confirmation requise' : 'Données manquantes'),
      info: frsCategoryLabel
        ? `Risque coronarien (CHD) Framingham 10 ans — table transcrite non validée cliniquement (ne représente pas le risque MCV total SCC) : ${frsCategoryLabel}.`
        : frsMissingNote(metrics?.frs?.missing ?? []),
    },
  };

  const weightDosingCards = [];
  const secondaryCards = [];
  if (metrics?.ibw?.value) {
    weightDosingCards.push({
      label: 'Poids idéal (Devine)',
      value: format(metrics.ibw.value, 'kg'),
      short: metrics.ibw.adjBwKg ? `Ajusté ${metrics.ibw.adjBwKg} kg` : 'Devine',
      info: metrics.ibw.adjBwKg ? `Poids ajusté : ${metrics.ibw.adjBwKg} kg` : 'Formule de Devine selon taille et sexe.',
    });
  }
  if (metrics?.bsa?.value) {
    weightDosingCards.push({ label: 'Surface corporelle', value: format(metrics.bsa.value, 'm²'), short: 'Mosteller', info: 'Surface corporelle calculée par formule de Mosteller.' });
  }
  if (metrics?.nonHdl?.value !== null && metrics?.nonHdl?.value !== undefined) {
    secondaryCards.push({
      label: 'Cholestérol non-HDL',
      value: format(metrics.nonHdl.value, 'mmol/L'),
      short: metrics.nonHdl.cholHdlRatio ? `Ratio ${metrics.nonHdl.cholHdlRatio}` : 'Calculé',
      info: metrics.nonHdl.cholHdlRatio ? `Ratio Chol/HDL : ${metrics.nonHdl.cholHdlRatio}` : 'Cholestérol total − HDL.',
    });
  }
  if (metrics?.map?.value) {
    secondaryCards.push({
      label: 'PAM',
      value: format(metrics.map.value, 'mmHg'),
      short: metrics.map.pulsePressure !== null && metrics.map.pulsePressure !== undefined ? `PP ${metrics.map.pulsePressure}` : 'TA moy.',
      info: metrics.map.pulsePressure !== null && metrics.map.pulsePressure !== undefined ? `Pression pulsée : ${metrics.map.pulsePressure} mmHg (dernière TA valide).` : 'Pression artérielle moyenne.',
    });
  }
  if (metrics?.correctedCalcium?.value) {
    secondaryCards.push({ label: 'Calcium corrigé', value: format(metrics.correctedCalcium.value, 'mmol/L'), short: 'Albumine', info: 'Calcium corrigé selon l’albumine (g/L).' });
  }
  if (metrics?.fib4?.value !== null && metrics.fib4?.value !== undefined) {
    const fibCat = { low: 'Faible (<1,30)', indeterminate: 'Indéterminé', high: 'Élevé (>2,67)' }[metrics.fib4.category] ?? '';
    secondaryCards.push({ label: 'Score FIB-4', value: String(metrics.fib4.value), short: fibCat || 'Calculé', info: 'Calculé avec âge, AST, ALT et plaquettes.' });
  }
  if (metrics?.eag?.value) {
    secondaryCards.push({ label: 'eAG', value: format(metrics.eag.value, 'mmol/L'), short: 'HbA1c', info: 'Glycémie moyenne estimée selon l’HbA1c.' });
  }
  if (metrics?.correctedSodium?.value) {
    secondaryCards.push({ label: 'Sodium corrigé', value: format(metrics.correctedSodium.value, 'mmol/L'), short: 'Katz', info: 'Formule de Katz selon glycémie.' });
  }

  const aiRelevant = Array.isArray(currentAiAnalysis?.relevantCalculators) && currentAiCaseId === selected
    ? currentAiAnalysis.relevantCalculators
    : null;
  const effectiveClinical = { ...(reply?.clinical ?? {}) };
  const weight = bioWeightKg('tech-weight');
  const height = bioHeightCm('tech-height');
  if (weight !== null || height !== null) {
    effectiveClinical.techBiometrics = {
      ...(effectiveClinical.techBiometrics ?? {}),
      ...(weight !== null ? { weightKg: weight } : {}),
      ...(height !== null ? { heightCm: height } : {}),
    };
  }
  const relevance = typeof inferRelevantCalculators === 'function'
    ? inferRelevantCalculators({ form: reply?.form ?? {}, clinical: effectiveClinical, metrics, aiRelevantCalculators: aiRelevant })
    : { visible: ['bmi', 'clcr', 'egfr', 'frs'], optional: [] };

  const visibleCoreIds = new Set(relevance.visible ?? []);
  const orderedIds = [...new Set([...(relevance.visible ?? []), ...(relevance.optional ?? [])])];
  const visibleCore = orderedIds
    .map((id) => coreById[id])
    .filter((card) => {
      if (!card) return false;
      if (card.available) return visibleCoreIds.has(card.id) || secondaryCards.length > 0 || (Array.isArray(reply?.followUps) && reply.followUps.length > 0);
      return card.id === 'frs' && visibleCoreIds.has('frs') && card.onlyMissingAck;
    });
  const includeWeightDosing = visibleCore.length > 0 || secondaryCards.length > 0;
  const visibleCards = [
    ...visibleCore,
    ...(includeWeightDosing ? weightDosingCards : []),
    ...secondaryCards,
  ];

  for (const card of visibleCards) {
    host.append(makeCalcCardElement(card, treatedChecked, frsAcked));
  }

  const hasVisible = visibleCards.length > 0;
  if (heading) heading.hidden = !hasVisible;
  host.hidden = !hasVisible;
  if (wrap) wrap.hidden = !hasVisible;
}

function buildDepersonalizedPreviewText(caseObj = selectedCase) {
  if (!caseObj) return '';
  const identity = caseObj.form?.identity ?? {};
  const liveAssessment = ($('eval-assessment')?.value ?? '').trim();
  const livePatientSummary = ($('intervention-patient-summary')?.value ?? '').trim();
  const liveAct = $('intervention-act')?.value || caseObj.clinical?.intervention?.actType || '';
  const liveClar = ($('pharmacist-clarification')?.value ?? '').trim();
  const liveWeight = bioWeightKg('tech-weight');
  const liveHeight = bioHeightCm('tech-height');
  const liveClinical = {
    ...(caseObj.clinical ?? {}),
    techComplements: effectiveTechComplements(caseObj),
    labs: currentCaseLabs(),
    ...(liveClar ? { pharmacistClarification: liveClar } : {}),
    ...(liveWeight !== null || liveHeight !== null
      ? {
          techBiometrics: {
            ...(caseObj.clinical?.techBiometrics ?? {}),
            ...(liveWeight !== null ? { weightKg: liveWeight } : {}),
            ...(liveHeight !== null ? { heightCm: liveHeight } : {}),
          },
        }
      : {}),
    evaluation: {
      ...(caseObj.clinical?.evaluation ?? {}),
      ...(liveAssessment ? { assessment: liveAssessment } : {}),
    },
    intervention: {
      ...(caseObj.clinical?.intervention ?? {}),
      ...(liveAct ? { actType: liveAct } : {}),
      ...(livePatientSummary ? { patientSummary: livePatientSummary } : {}),
    },
  };
  let baseText = '';
  if (typeof buildZeroPiiAiBrief === 'function') {
    try {
      const brief = buildZeroPiiAiBrief({
        caseCode: caseObj.caseCode,
        patientLinkId: caseObj.patientLinkId ?? null,
        form: caseObj.form ?? {},
        clinical: liveClinical,
        metrics: metricsFor(caseObj),
        followUps: caseObj.followUps ?? [],
      });
      baseText = String(brief?.text ?? '').trim();
    } catch {
      baseText = '';
    }
  }
  if (!baseText) {
    baseText = String(caseObj.aiBriefText ?? caseObj.aiBrief?.text ?? '').trim();
  }
  if (baseText) baseText = scrubClientCaseText(baseText, identity);
  const extraLines = [];
  if (liveClar) extraLines.push(`Précisions pharmacien : ${scrubClientCaseText(liveClar, identity)}`);
  if (liveAssessment) extraLines.push(`Note clinique :\n${scrubClientCaseText(liveAssessment, identity)}`);
  if (livePatientSummary) extraLines.push(`Résumé patient :\n${scrubClientCaseText(livePatientSummary, identity)}`);
  if (!baseText) return extraLines.join('\n\n');
  return extraLines.length ? `${baseText}\n\n${extraLines.join('\n\n')}` : baseText;
}

function renderMetricsPreview(reply = selectedCase) {
  renderCalcScores(reply);
  if ($('ai-brief-preview') && $('ai-preview-dialog')?.open) {
    $('ai-brief-preview').textContent = buildDepersonalizedPreviewText(reply);
  }
  if ($('email-summary-btn')) $('email-summary-btn').hidden = Boolean(activeVault) || !reply?.hasPatientEmail;
}

// ---- technician collection: vitals, labs ------------------------------------------------------
function renderVitals(vitals = []) {
  const host = $('vitals-list');
  const badge = $('collecte-vitals-count');
  if (badge) {
    badge.textContent = vitals.length ? String(vitals.length) : '';
    badge.hidden = !vitals.length;
  }
  if (!host) return;
  host.replaceChildren();
  if (!vitals.length) {
    host.append(el('li', 'muted small', 'Aucun signe vital enregistré.'));
    return;
  }
  for (const vital of vitals) {
    const li = el('li', 'vital-row');
    const parts = [vital.kind === 'glycemia' ? 'Glycémie' : 'Tension artérielle'];
    if (vital.kind === 'blood-pressure') {
      if (vital.sbp !== null && vital.sbp !== undefined) parts.push(`TA ${vital.sbp}${vital.dbp !== null && vital.dbp !== undefined ? `/${vital.dbp}` : ''} mmHg`);
      if (vital.pulse !== null && vital.pulse !== undefined) parts.push(`pouls ${vital.pulse}`);
    } else if (vital.glycemia !== null && vital.glycemia !== undefined) {
      parts.push(`${vital.glycemia} mmol/L`);
    }
    if (vital.measuredOn) parts.push(vital.measuredOn);
    if (vital.note) parts.push(vital.note);
    li.append(el('span', 'vital-text', parts.join(' · ')));
    const remove = el('button', 'secondary vital-delete', 'Retirer');
    remove.type = 'button';
    remove.addEventListener('click', () => void removeVital(vital.id));
    li.append(remove);
    host.append(li);
  }
}

function formatRefRange(low, high) {
  if (low !== null && low !== undefined && high !== null && high !== undefined) return `${low} – ${high}`;
  if (low !== null && low !== undefined) return `≥ ${low}`;
  if (high !== null && high !== undefined) return `≤ ${high}`;
  return '—';
}

function currentCaseLabs() {
  return Array.isArray(selectedCase?.clinical?.labs) ? selectedCase.clinical.labs : [];
}

function setLabSaveStatus(state, message = '') {
  const node = $('lab-save-status');
  if (!node) return;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
  node.textContent = message;
}

function updateLabPanelCounts() {
  const host = $('lab-panels');
  if (!host || typeof LAB_PANELS === 'undefined' || !Array.isArray(LAB_PANELS)) return;
  const entered = new Set(currentCaseLabs().filter((r) => r?.value !== null && r?.value !== undefined && String(r.value).trim() !== '').map((r) => r.analyte));
  for (const chip of host.querySelectorAll?.('button[data-panel]') ?? []) {
    const panelDef = LAB_PANELS.find((p) => p.id === chip.dataset.panel);
    if (!panelDef) continue;
    const count = (panelDef.labs ?? []).filter((entry) => entered.has(entry.id)).length;
    chip.textContent = count > 0 ? `${panelDef.label?.fr ?? panelDef.id} (${count})` : (panelDef.label?.fr ?? panelDef.id ?? '');
    chip.setAttribute('aria-pressed', String(activeLabPanel === panelDef.id));
  }
}

function labAnalyteLabel(analyteId) {
  const analytes = typeof LAB_PANELS !== 'undefined' && Array.isArray(LAB_PANELS)
    ? LAB_PANELS.flatMap((panel) => panel.labs ?? []) : [];
  const definition = analytes.find((entry) => entry.id === analyteId);
  return definition?.label?.fr ?? analyteId;
}

function renderLabs(labs = []) {
  const badge = $('collecte-labs-count');
  if (badge) {
    badge.textContent = labs.length ? String(labs.length) : '';
    badge.hidden = !labs.length;
  }
  const host = $('labs-list');
  if (!host) return;
  host.replaceChildren();
  if (!labs.length) {
    host.append(el('li', 'muted small', 'Aucun laboratoire enregistré.'));
    return;
  }
  for (const row of labs) {
    const li = el('li', 'vital-row lab-row');
    const name = labAnalyteLabel(row.analyte);
    const value = row.value ?? '—';
    li.append(el('span', 'vital-text', `${name} · ${value}${row.unit ? ` ${row.unit}` : ''} · ${row.collectedOn ?? '—'}`));
    const remove = el('button', 'secondary vital-delete', 'Retirer');
    remove.type = 'button';
    remove.addEventListener('click', () => void removeLab(row.id));
    li.append(remove);
    host.append(li);
  }
}

function renderLabPanels() {
  const host = $('lab-panels');
  if (!host) return;
  host.replaceChildren();
  if (typeof LAB_PANELS === 'undefined' || !Array.isArray(LAB_PANELS)) return;
  for (const panelDef of LAB_PANELS) {
    const chip = el('button', 'chip', panelDef?.label?.fr ?? panelDef?.id ?? '');
    chip.type = 'button';
    chip.dataset.panel = panelDef.id;
    chip.setAttribute('aria-pressed', String(activeLabPanel === panelDef.id));
    chip.addEventListener('click', () => {
      activeLabPanel = activeLabPanel === panelDef.id ? null : panelDef.id;
      if ($('lab-search')) $('lab-search').value = '';
      updateLabPanelCounts();
      renderLabPanelBody();
    });
    host.append(chip);
  }
  updateLabPanelCounts();
}

function scheduleLabsSave() {
  if (!selected) return;
  labsDirty = true;
  setLabSaveStatus('saving', 'Enregistrement…');
  if (labSaveTimer) globalThis.clearTimeout?.(labSaveTimer);
  labSaveTimer = globalThis.setTimeout?.(() => { void flushLabsSave(); }, 450);
}

async function flushLabsSave() {
  if (labSaveTimer) { globalThis.clearTimeout?.(labSaveTimer); labSaveTimer = null; }
  if (!labsDirty || !selected) return true;
  const seq = ++labSaveSeq;
  labsDirty = false;
  const reply = await clinicalFetch({ labs: currentCaseLabs() }, 'lab-save-status', { quiet: true, labSeq: seq });
  if (reply?.ok) {
    if (!labsDirty && seq === labSaveSeq) setLabSaveStatus('saved', 'Enregistré automatiquement');
    return true;
  }
  setLabSaveStatus('error', 'Erreur d’enregistrement');
  return false;
}

function upsertCaseLab(entry, valueRaw, collectedOnRaw, valueInput) {
  if (!selectedCase) return;
  const valTrimmed = String(valueRaw ?? '').trim();
  const num = Number(valTrimmed.replace(/,/g, '.'));
  const oor = valTrimmed !== '' && Number.isFinite(num)
    && ((entry.low !== null && entry.low !== undefined && num < entry.low)
      || (entry.high !== null && entry.high !== undefined && num > entry.high));
  valueInput?.classList?.toggle('is-out-of-range', oor);

  const toolbarDate = validIsoDate($('lab-date')?.value) ? $('lab-date').value : dayKey(new Date());
  const dateToUse = validIsoDate(collectedOnRaw) ? collectedOnRaw : toolbarDate;
  const labs = currentCaseLabs().slice();
  const idx = labs.findIndex((r) => r?.analyte === entry.id);

  if (!valTrimmed) {
    if (idx === -1) return;
    labs.splice(idx, 1);
  } else if (idx >= 0) {
    labs[idx] = {
      ...labs[idx],
      analyte: entry.id,
      value: valTrimmed,
      unit: entry.unit ?? '',
      collectedOn: dateToUse,
      referenceRange: formatRefRange(entry.low, entry.high),
      availability: 'available',
    };
  } else {
    labs.push({
      id: globalThis.crypto?.randomUUID?.() ?? `${entry.id}-${Date.now()}`,
      analyte: entry.id,
      value: valTrimmed,
      unit: entry.unit ?? '',
      collectedOn: dateToUse,
      referenceRange: formatRefRange(entry.low, entry.high),
      availability: 'available',
      source: 'manual',
    });
  }

  selectedCase.clinical = { ...(selectedCase.clinical ?? {}), labs };
  renderLabs(labs);
  updateLabPanelCounts();
  renderCalcScores(selectedCase);
  scheduleLabsSave();
}

function renderLabPanelBody() {
  const host = $('lab-panel-body');
  if (!host) return;
  host.replaceChildren();
  if (typeof LAB_PANELS === 'undefined' || !Array.isArray(LAB_PANELS)) {
    host.hidden = true;
    return;
  }
  const search = normSearch($('lab-search')?.value ?? '');
  if (!search && !activeLabPanel) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  const panels = search ? LAB_PANELS : LAB_PANELS.filter((panelDef) => panelDef.id === activeLabPanel);
  const entries = [];
  for (const panelDef of panels) {
    for (const entry of panelDef.labs ?? []) {
      if (search && !normSearch(`${entry.label?.fr ?? ''} ${entry.label?.en ?? ''} ${entry.id}`).includes(search)) continue;
      entries.push(entry);
    }
  }
  if (!entries.length) {
    host.append(el('p', 'muted small', 'Aucun analyte ne correspond à la recherche.'));
    return;
  }

  const savedByAnalyte = new Map();
  for (const row of currentCaseLabs()) {
    if (row?.analyte && !savedByAnalyte.has(row.analyte)) savedByAnalyte.set(row.analyte, row);
  }

  const table = el('table', 'lab-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['Analyte', 'Valeur', 'Unité', 'Valeurs de référence', 'Date']) headRow.append(el('th', '', label));
  head.append(headRow);
  const body = document.createElement('tbody');
  const defaultDate = validIsoDate($('lab-date')?.value) ? $('lab-date').value : dayKey(new Date());

  for (const entry of entries) {
    const existing = savedByAnalyte.get(entry.id);
    const row = document.createElement('tr');
    row.append(el('td', 'lab-analyte', entry.label?.fr ?? entry.id));

    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.inputMode = 'decimal';
    valueInput.className = 'lab-value-input';
    valueInput.value = existing?.value ?? '';
    valueInput.setAttribute('aria-label', `Valeur ${entry.label?.fr ?? entry.id}`);
    const initNum = Number(String(valueInput.value).replace(/,/g, '.'));
    if (valueInput.value && Number.isFinite(initNum) && ((entry.low !== null && initNum < entry.low) || (entry.high !== null && initNum > entry.high))) {
      valueInput.classList?.add('is-out-of-range');
    }
    const valueCell = document.createElement('td');
    valueCell.append(valueInput);

    const refLabel = formatRefRange(entry.low, entry.high);
    row.append(valueCell, el('td', 'lab-unit', entry.unit ?? ''), el('td', 'lab-ref', refLabel));

    const dateInput = document.createElement('input');
    dateInput.type = 'text';
    dateInput.inputMode = 'numeric';
    dateInput.maxLength = 10;
    dateInput.placeholder = 'AAAA-MM-JJ';
    dateInput.autocomplete = 'off';
    if (!dateInput.dataset) dateInput.dataset = {};
    dateInput.dataset.smartDate = '1';
    dateInput.dataset.labDateRow = entry.id;
    dateInput.value = validIsoDate(existing?.collectedOn) ? existing.collectedOn : defaultDate;
    dateInput.setAttribute('aria-label', `Date ${entry.label?.fr ?? entry.id}`);
    const dateCell = document.createElement('td');
    dateCell.append(dateInput);
    row.append(dateCell);
    body.append(row);

    if (typeof enhanceDateInput === 'function') enhanceDateInput(dateInput);
    valueInput.addEventListener('input', () => {
      upsertCaseLab(entry, valueInput.value, dateInput.value, valueInput);
    });
    dateInput.addEventListener('change', () => {
      if (!validIsoDate(dateInput.value)) return;
      if (String(valueInput.value ?? '').trim() !== '') {
        upsertCaseLab(entry, valueInput.value, dateInput.value, valueInput);
      }
    });
  }
  table.append(head, body);
  host.append(table);
}

async function flushPendingClinicalSaves() {
  await Promise.all([
    flushTechComplements(),
    flushBiometricsSave(),
    flushLabsSave(),
  ]);
}

async function clinicalFetch(payload, messageId = 'result', { quiet = false, labSeq = null } = {}) {
  if (!selected) {
    if (!quiet) result('Choisissez une consultation.', true);
    return null;
  }
  const id = selected;
  const reply = await api('pharmacy-case-clinical', { id, ...payload });
  if (!reply?.ok) {
    text(messageId, 'Enregistrement impossible.');
    return null;
  }
  if (selectedCase && selected === id) {
    const isLabPayload = Object.hasOwn(payload, 'labs');
    const keepLocalLabs = labsDirty || !isLabPayload || (labSeq !== null && labSeq !== labSaveSeq);
    const localLabs = currentCaseLabs();
    const localBio = selectedCase.clinical?.techBiometrics;
    const mergedClinical = { ...(reply.clinical ?? selectedCase.clinical) };
    if (keepLocalLabs) mergedClinical.labs = localLabs;
    if (techCompDirty || !Object.hasOwn(payload, 'techComplements')) {
      mergedClinical.techComplements = effectiveTechComplements(selectedCase);
    }
    if (bioDirty && localBio) mergedClinical.techBiometrics = localBio;
    selectedCase = {
      ...selectedCase,
      clinical: mergedClinical,
      workflowSteps: reply.workflowSteps ?? selectedCase.workflowSteps,
      metrics: reply.metrics ?? selectedCase.metrics,
      aiBrief: reply.aiBrief ?? selectedCase.aiBrief,
      aiBriefText: reply.aiBriefText ?? selectedCase.aiBriefText,
      dkgJsonLd: reply.dkgJsonLd ?? selectedCase.dkgJsonLd,
      localCopy: reply.localCopy ?? selectedCase.localCopy,
    };
    renderCaseWorkflow(selectedCase);
    renderMetricsPreview(selectedCase);
    renderVitals(Array.isArray(selectedCase.clinical?.vitals) ? selectedCase.clinical.vitals : []);
    renderLabs(currentCaseLabs());
    updateLabPanelCounts();
    renderTechValidationAlerts(selectedCase);
    syncTechBiometricsDetails(selectedCase, { resetOpen: false });
    await loadCases();
    listCases();
  }
  return reply;
}

async function addVital() {
  if (!selected) return result('Choisissez une consultation.', true);
  const kind = $('vital-kind')?.value === 'glycemia' ? 'glycemia' : 'blood-pressure';
  const rawDate = ($('vital-date')?.value ?? '').trim();
  if (rawDate && !validIsoDate(rawDate)) return text('tech-message', 'Date invalide (AAAA-MM-JJ).');
  const measuredOn = rawDate || dayKey(new Date());
  if ($('vital-date') && !$('vital-date').value) $('vital-date').value = measuredOn;
  const note = $('vital-note')?.value.trim() || null;
  const row = { id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()), kind, measuredOn, note };
  if (kind === 'blood-pressure') {
    row.sbp = numberOrNull($('vital-sbp')?.value);
    row.dbp = numberOrNull($('vital-dbp')?.value);
    row.pulse = numberOrNull($('vital-pulse')?.value);
    if (row.sbp === null || row.dbp === null) return text('tech-message', 'TAs et TAd sont requis.');
  } else {
    row.glycemia = numberOrNull($('vital-glycemia')?.value);
    if (row.glycemia === null) return text('tech-message', 'La glycémie est requise.');
  }
  const existing = Array.isArray(selectedCase?.clinical?.vitals) ? selectedCase.clinical.vitals : [];
  const reply = await clinicalFetch({ vitals: [...existing, row] }, 'tech-message');
  if (reply) {
    for (const id of ['vital-sbp', 'vital-dbp', 'vital-pulse', 'vital-glycemia', 'vital-note']) if ($(id)) $(id).value = '';
    text('tech-message', 'Signe vital ajouté.');
  }
}

async function removeVital(id) {
  const existing = Array.isArray(selectedCase?.clinical?.vitals) ? selectedCase.clinical.vitals : [];
  const reply = await clinicalFetch({ vitals: existing.filter((row) => row.id !== id) }, 'tech-message');
  if (reply) text('tech-message', 'Signe vital retiré.');
}

async function removeLab(id) {
  labsDirty = false;
  if (labSaveTimer) { globalThis.clearTimeout?.(labSaveTimer); labSaveTimer = null; }
  const existing = currentCaseLabs();
  const reply = await clinicalFetch({ labs: existing.filter((row) => row.id !== id) }, 'tech-message');
  if (reply) {
    renderLabPanelBody();
    updateLabPanelCounts();
    setLabSaveStatus('saved', 'Enregistré automatiquement');
    text('tech-message', 'Laboratoire retiré.');
  }
}

async function confirmTech() {
  if (!selected) return result('Choisissez une consultation.', true);
  const caseId = selected;
  const openSeq = caseOpenSeq;
  await flushPendingClinicalSaves();
  if (selected !== caseId || openSeq !== caseOpenSeq) return;
  const pendingNote = ($('case-note-input')?.value ?? '').trim();
  if (pendingNote) {
    const noteSaved = await persistCaseNote(pendingNote);
    if (selected !== caseId || openSeq !== caseOpenSeq) return;
    if (noteSaved?.ok && $('case-note-input')) $('case-note-input').value = '';
  }
  const weight = bioWeightKg('tech-weight');
  const height = bioHeightCm('tech-height');
  const payload = {
    techComplements: effectiveTechComplements(selectedCase),
    vitals: Array.isArray(selectedCase?.clinical?.vitals) ? selectedCase.clinical.vitals : [],
    labs: currentCaseLabs(),
    techBiometrics: {
      ...(weight !== null ? { weightKg: weight } : {}),
      ...(height !== null ? { heightCm: height } : {}),
    },
    confirmTech: true,
    techInitials: $('tech-initials')?.value.trim() || undefined,
  };
  const reply = await clinicalFetch(payload, 'tech-message');
  if (reply && selected === caseId && openSeq === caseOpenSeq) {
    text('tech-message', 'Validation Technicien(ne) / ATP transmise au pharmacien.');
    advanceToStage('section-tech-intake', 'section-pharmacist-eval');
    void requestAiAnalysisForSelected({ caseId, openSeq, force: true });
  }
}

// ---- pharmacist evaluation, templates, intervention, documentation ---------------------------
function updateEvalTemplateButtons(activeKey = activeEvalTemplate) {
  const sel = $('eval-template-select');
  if (sel && sel.value !== activeKey) sel.value = activeKey;
  for (const btn of document.querySelectorAll?.('#eval-template-bar button[data-eval-template]') ?? []) {
    btn.setAttribute('aria-pressed', String(btn.dataset.evalTemplate === activeKey));
  }
}

function buildEvaluationTemplate(key, reply = selectedCase) {
  const m = metricsFor(reply) ?? {};
  const form = reply?.form ?? {};
  const answers = form.answers ?? {};
  const clinical = reply?.clinical ?? {};
  const comps = effectiveTechComplements(reply);
  const tr = reply?.id ? (caseTranslationCache.get(caseTranslationKey(reply.id, dashLang())) ?? null) : null;
  const trTexts = tr?.clinicalTexts ?? {};
  const trQaById = new Map();
  if (Array.isArray(tr?.dynamicQa)) {
    tr.dynamicQa.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      if (entry.id !== undefined && entry.id !== null) trQaById.set(String(entry.id), entry);
      if (!trQaById.has(`dynamic-${idx}`)) trQaById.set(`dynamic-${idx}`, entry);
      trQaById.set(`idx:${idx}`, entry);
    });
  }
  const translatedQaLines = (Array.isArray(answers.dynamicQa) ? answers.dynamicQa : [])
    .map((qa, idx) => {
      if (!qa || typeof qa !== 'object') return '';
      const matched = (qa.id !== undefined && qa.id !== null ? trQaById.get(String(qa.id)) : null)
        ?? trQaById.get(`dynamic-${idx}`)
        ?? trQaById.get(`idx:${idx}`)
        ?? null;
      const q = String(matched?.question || qa.question || '').trim();
      const a = String(matched?.answer || qa.answer || '').trim();
      return q && a && a !== '—' ? `${q} : ${a}` : '';
    })
    .filter(Boolean)
    .slice(0, 4);
  const vitals = Array.isArray(clinical.vitals) ? clinical.vitals : [];
  const labs = currentCaseLabs();

  const agePart = m.age !== null && m.age !== undefined ? `${m.age} ans` : 'Âge N/D';
  const sexPart = form.identity?.sex === 'female' ? 'F' : form.identity?.sex === 'male' ? 'H' : '';
  const reason = tr?.motif || answers.reason || 'À préciser';
  const allergies = comps.allergies || trTexts.allergies || form.identity?.allergies || 'À vérifier';
  const intolerances = comps.intolerances || trTexts.intolerances || form.identity?.intolerances || '';
  const onsetText = trTexts.onset || answers.onset || '';
  const conditions = clinical.evaluation?.conditions || '—';
  const meds = clinical.evaluation?.meds || '—';
  const isNewFileCtx = caseCategory(reply) === 'nouveau-dossier'
    || /\b(?:nouveau dossier|ouverture de dossier|nouvelle ordonnance|nouvelle prescription|new file|new prescription|nueva receta|nuevo expediente)\b/i.test(`${reason} ${clinical.pharmacistClarification || ''}`);

  const latestBp = vitals.filter((v) => v.kind === 'blood-pressure' && v.sbp).slice(-1)[0];
  const latestGlu = vitals.filter((v) => v.kind === 'glycemia' && v.glycemia).slice(-1)[0];
  const objLines = [];
  if (m.weightKg || m.heightCm) objLines.push(`Biométrie : ${m.weightKg ? `${m.weightKg} kg` : ''}${m.heightCm ? ` · ${m.heightCm} cm` : ''}${m.bmi?.value ? ` · IMC ${m.bmi.value} kg/m²` : ''}`);
  if (latestBp) objLines.push(`TA : ${latestBp.sbp}/${latestBp.dbp} mmHg${latestBp.pulse ? ` · Pouls ${latestBp.pulse}` : ''} (${latestBp.measuredOn})`);
  if (latestGlu) objLines.push(`Glycémie capillaire : ${latestGlu.glycemia} mmol/L (${latestGlu.measuredOn})`);
  if (m.egfrCkdEpi?.value || m.clcr?.value) objLines.push(`Fonction rénale : ${m.egfrCkdEpi?.value ? `DFGe ${m.egfrCkdEpi.value} mL/min/1,73m²` : ''}${m.clcr?.value ? ` · ClCr ${m.clcr.value} mL/min` : ''}`);
  if (m.frs?.score !== null && m.frs?.score !== undefined) objLines.push(`FRS 10 ans : ${m.frs.score} % (${m.frs.category})`);
  if (labs.length) {
    objLines.push(`Labos saisis : ${labs.slice(0, 6).map((l) => `${l.analyte}=${l.value}${l.unit ? ` ${l.unit}` : ''}`).join(', ')}`);
  }
  const objText = objLines.length ? objLines.join('\n- ') : 'Signes vitaux / laboratoires pertinents : à compléter';

  if (key === 'soapier') {
    return [
      `Modèle : SOAPIER (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      'S — SUBJECTIF',
      `- Motif : ${reason} · Allergies : ${allergies}${intolerances ? ` · Intolérances : ${intolerances}` : ''}`,
      `- Évolution / symptômes : ${[onsetText, answers.course, answers.intensity].filter(Boolean).join(' · ') || 'À préciser'}`,
      '',
      'O — OBJECTIF',
      `- ${objText}`,
      '',
      'A — ANALYSE',
      `- Conditions : ${conditions}`,
      `- Médication : ${meds}`,
      '- Évaluation clinique et sécurité : ',
      '',
      'P — PLAN THÉRAPEUTIQUE',
      '- Objectifs, options thérapeutiques et justification : ',
      '',
      'I — INTERVENTION',
      '- Acte posé / ordonnance / modification / conseils transmis : ',
      '',
      'E — ÉVALUATION',
      '- Paramètres d’efficacité et d’innocuité à surveiller : ',
      '',
      'R — RÉVISION / SUIVI',
      '- Échéancier de suivi et critères de réévaluation : ',
    ].join('\n');
  }
  if (key === 'plan-de-soins') {
    return [
      `Modèle : Plan de soins pharmaceutiques (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      `Motif : ${reason} · Allergies : ${allergies}`,
      '',
      '1. PROBLÈME(S) PHARMACOTHÉRAPEUTIQUE(S) (PPL)',
      `- Conditions : ${conditions}`,
      `- Médication actuelle : ${meds}`,
      '',
      '2. OBJECTIFS THÉRAPEUTIQUES',
      '- Efficacité : ',
      '- Innocuité / adhésion : ',
      '',
      '3. DONNÉES CLINIQUES & OPTIONS',
      `- ${objText}`,
      '- Option retenue et justification : ',
      '',
      '4. PLAN D’INTERVENTION & SUIVI',
      '- Suivi prévu (efficacité / tolérance / labos) : ',
    ].join('\n');
  }
  if (key === 'dap') {
    return [
      `Modèle : DAP (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      `D — DONNÉES (Subjectives & Objectives)`,
      `- Motif : ${reason} · Allergies : ${allergies}`,
      `- ${objText}`,
      '',
      'A — ANALYSE CLINIQUE',
      `- Conditions : ${conditions}`,
      '- Évaluation efficacité, sécurité, adhésion et interactions : ',
      '',
      'P — PLAN & SUIVI',
      '- Décision / recommandation au patient ou prescripteur : ',
      '- Paramètres et date de suivi : ',
    ].join('\n');
  }
  if (key === 'condition-mineure') {
    return [
      `Modèle : Condition mineure (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      `Motif : ${reason} · Allergies : ${allergies}`,
      '',
      '1. TABLEAU CLINIQUE & DRAPEAUX ROUGES',
      `- Début / évolution : ${[onsetText, answers.course, answers.intensity].filter(Boolean).join(' · ') || 'À préciser'}`,
      '- Signaux d’alarme exclus : ',
      '',
      '2. CRITÈRES D’ADMISSIBILITÉ (PL 67)',
      '- Critères réglementaires vérifiés : ',
      '',
      '3. DÉCISION & INTERVENTION',
      '- Traitement prescrit / MVL / mesures non pharmacologiques : ',
      '',
      '4. SURVEILLANCE & RÉFÉRENCE',
      '- Signes de consultation médicale / délai de réévaluation : ',
    ].join('\n');
  }
  if (key === 'ajustement') {
    return [
      `Modèle : Ajustement de thérapie (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      `Allergies : ${allergies} · Conditions : ${conditions}`,
      '',
      '1. MÉDICAMENT VISÉ & CIBLE THÉRAPEUTIQUE',
      `- Médication actuelle : ${meds}`,
      '- Cible visée et justification : ',
      '',
      '2. DONNÉES OBJECTIVES À L’APPUI',
      `- ${objText}`,
      '',
      '3. AJUSTEMENT PROPOSÉ',
      '- Modification (dose / posologie / formulation / durée) : ',
      '',
      '4. COMMUNICATION PRESCRIPTEUR & SUIVI',
      '- Paramètres d’efficacité/innocuité et échéancier de suivi : ',
    ].join('\n');
  }
  if (isNewFileCtx) {
    return [
      `Modèle : SOAP — Nouveau dossier / nouvelle ordonnance (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
      'S — SUBJECTIF',
      `- Motif : ${reason} · Allergies : ${allergies}${intolerances ? ` · Intolérances : ${intolerances}` : ''}`,
      ...(translatedQaLines.length ? [`- Collecte patient : ${translatedQaLines.join(' ; ')}`] : []),
      ...(comps.otherPharmacyDetails || answers.otherPharmacyDetails ? [`- Pharmacie antérieure : ${trTexts.otherPharmacyDetails || comps.otherPharmacyDetails || answers.otherPharmacyDetails}`] : []),
      '',
      'O — OBJECTIF',
      `- ${objText}`,
      '',
      'A — ANALYSE',
      `- Conditions : ${conditions}`,
      `- Médication : ${meds}`,
      '- Validation globale du nouveau dossier et innocuité de la nouvelle ordonnance (DSQ, allergies, interactions) : ',
      '',
      'P — PLAN D’INTERVENTION',
      '- Création/mise à jour du dossier patient, transfert au besoin, remise de la nouvelle ordonnance et conseils patient (811/911) : ',
    ].join('\n');
  }
  return [
    `Modèle : SOAP (${agePart}${sexPart ? `, ${sexPart}` : ''})`,
    `S — SUBJECTIF`,
    `- Motif : ${reason} · Allergies : ${allergies}`,
    `- Évolution / symptômes : ${[onsetText, answers.course, answers.intensity].filter(Boolean).join(' · ') || 'À préciser'}`,
    '',
    'O — OBJECTIF',
    `- ${objText}`,
    '',
    'A — ANALYSE',
    `- Conditions : ${conditions}`,
    `- Médication : ${meds}`,
    '- Évaluation clinique et sécurité : ',
    '',
    'P — PLAN D’INTERVENTION',
    '- Intervention / conseils / suivi prévu : ',
  ].join('\n');
}

function commitEvaluationTemplate(key, mode = 'replace') {
  const area = $('eval-assessment');
  if (!area || !EVAL_TEMPLATE_LABELS[key]) return;
  const generated = buildEvaluationTemplate(key, selectedCase);
  if (mode === 'append' && area.value.trim()) {
    area.value = `${area.value.trim()}\n\n${generated}`;
  } else {
    area.value = generated;
  }
  activeEvalTemplate = key;
  lastAppliedTemplateText = generated;
  pendingTemplateKey = '';
  if ($('eval-template-confirm')) $('eval-template-confirm').hidden = true;
  updateEvalTemplateButtons(key);
  area.focus?.();
}

function applyEvaluationTemplate(key) {
  if (!EVAL_TEMPLATE_LABELS[key]) return;
  const area = $('eval-assessment');
  const current = (area?.value ?? '').trim();
  if (!current || current === lastAppliedTemplateText.trim()) {
    commitEvaluationTemplate(key, 'replace');
    return;
  }
  pendingTemplateKey = key;
  if ($('eval-template-confirm')) $('eval-template-confirm').hidden = false;
  else commitEvaluationTemplate(key, 'replace');
}

function clientKnownIdentifiers(identity = {}) {
  const id = identity && typeof identity === 'object' ? identity : {};
  const fn = typeof id.firstName === 'string' ? id.firstName.trim() : '';
  const ln = typeof id.lastName === 'string' ? id.lastName.trim() : '';
  const values = [
    id.firstName, id.lastName, id.fullName,
    fn && ln ? `${fn} ${ln}` : '',
    fn && ln ? `${ln} ${fn}` : '',
    fn && ln ? `${ln}, ${fn}` : '',
    id.prescriberName, id.clinicName,
    id.nam, id.ramq, id.dob, id.dateOfBirth,
    id.birthdate, id.phone, id.email, id.address, id.street, id.postalCode,
  ];
  return values
    .map((value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''))
    .filter((value) => value.length >= 2);
}

// Delegates to the shared privacy pipeline so the consultation UI, the relay client and the static
// module all redact the exact same literals and patterns.
function scrubClientCaseText(value, identity = {}) {
  if (typeof value !== 'string' || !value.trim()) return value ?? '';
  return scrubOutboundText(value, clientKnownIdentifiers(identity)).scrubbedText;
}

// Runs the 2-layer minimisation on a drafted outbound payload: strip identifier fields, scrub the
// remaining strings, replace the exact age with a 5-year band, and keep identifiers local only.
function finalizeOutboundAiPayload(draft, identity = {}, caseId = '') {
  const raw = {
    ...draft,
    // Identity is present only so the pipeline can learn which literals to redact; it is dropped below.
    identity: identity && typeof identity === 'object' ? { ...identity } : {},
  };
  const { sanitizedPayload, localIdentifiers, ageBand } = stripIdentifiersForInference(raw);
  const outbound = { ...sanitizedPayload };
  delete outbound.identity;
  delete outbound.ageYears;
  delete outbound.dateOfBirth;
  delete outbound.dob;
  const band = ageBand || (draft?.ageYears !== null && draft?.ageYears !== undefined
    ? ageToFiveYearBand(draft.ageYears)
    : '');
  if (band) outbound.ageBand = band;
  // Local-only identifiers never leave the device: the property is non-enumerable, so no
  // JSON.stringify, spread or logged request body can include it.
  Object.defineProperty(outbound, 'localIdentity', {
    value: { ...localIdentifiers, ...(caseId ? { caseId } : {}) },
    enumerable: false,
    configurable: true,
  });
  return outbound;
}

function scrubClientExtraForAi(extra = {}, identity = {}) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return {};
  const scrubbed = { ...extra };
  for (const key of [
    'evalNotes',
    'interventionNotes',
    'conditions',
    'meds',
    'naturalRequest',
    'rawText',
    'pharmacistClarification',
    'existingSoapNote',
    'existingPatientSummary',
    'existingNote',
    'assessment',
    'finalizedIntervention',
  ]) {
    if (typeof scrubbed[key] === 'string') scrubbed[key] = scrubClientCaseText(scrubbed[key], identity);
  }
  if (scrubbed.previousAnalysis && typeof scrubbed.previousAnalysis === 'object') {
    scrubbed.previousAnalysis = buildPreviousAnalysisPayload(scrubbed.previousAnalysis, { form: { identity } });
  }
  if (Array.isArray(scrubbed.notes)) {
    scrubbed.notes = scrubbed.notes.map((n) => (typeof n === 'string'
      ? scrubClientCaseText(n, identity)
      : (n && typeof n === 'object' ? { ...n, text: scrubClientCaseText(String(n.text ?? ''), identity) } : n)));
  }
  if (Array.isArray(scrubbed.selectedPlan)) {
    scrubbed.selectedPlan = scrubbed.selectedPlan.map((p) => (typeof p === 'string'
      ? scrubClientCaseText(p, identity)
      : (p && typeof p === 'object' ? { ...p, label: scrubClientCaseText(String(p.label ?? ''), identity) } : p)));
  }
  return scrubbed;
}

async function callZeroPiiAssist(mode, extra = {}, caseObj = selectedCase, { signal = activeCaseAbortController?.signal } = {}) {
  if (isAiDisabled()) return null;
  if (!caseObj && !Object.keys(extra).length) return null;
  const identity = caseObj?.form?.identity ?? {};
  const rawClar = ($('pharmacist-clarification')?.value ?? caseObj?.clinical?.pharmacistClarification ?? '').trim();
  const clar = scrubClientCaseText(rawClar, identity);
  const cachedEntry = (mode === 'evaluation' || mode === 'intervention') && caseObj?.id
    ? (caseAnalysisCache.get(caseObj.id) ?? null)
    : null;
  const cachedAnalysis = (mode === 'evaluation' || mode === 'intervention') && caseObj?.id
    ? (cachedEntry?.analysis ?? (currentAiCaseId === caseObj.id ? currentAiAnalysis : null))
    : null;
  const cachedContextExtra = cachedAnalysis
    ? {
        previousAnalysis: buildPreviousAnalysisPayload(cachedAnalysis, caseObj, cachedEntry?.clarificationSnapshot ?? ''),
        ...(cachedAnalysis.dkgCache ? { cachedDkgContext: cachedAnalysis.dkgCache } : {}),
      }
    : {};
  const safeExtra = scrubClientExtraForAi({ ...cachedContextExtra, ...extra }, identity);
  const reasoningHeaders = getAiReasoningHeaders();
  const croppedHeaders = safeExtra?.imagesDeidentifiedConfirmed === true
    ? { 'x-ps-images-cropped': '1' }
    : {};
  const base = caseObj ? buildZeroPiiCasePayloadForAi(caseObj, clar) : null;
  const selfHosted = getActiveSelfHostedConfig();
  const localByok = !selfHosted ? getActiveLocalByokConfig() : null;
  const cqlByok = (!selfHosted && !localByok) ? getActiveCqlByokConfig() : null;
  if (selfHosted || localByok || cqlByok) {
    const wantsMcp = ['evaluation', 'intervention', 'documentation'].includes(mode);
    const mcpKnowledge = wantsMcp
      ? await fetchMcpKnowledgeForByok({
          ...(base ?? {}),
          task: mode,
          metrics: metricsFor(caseObj),
          ...safeExtra,
        }, { signal })
      : null;
    const tokenCtx = casePatientTokenCtx(caseObj);
    const patientRef = mcpKnowledge?.patientRef || formatNaturalPatientRefClient({ ...tokenCtx, includeAge: true });
    const directPayload = {
      mode,
      patientRef,
      case: base ?? {},
      metrics: metricsFor(caseObj),
      ...safeExtra,
      ...(mcpKnowledge?.dkgKnowledgeContext ? { dkgKnowledgeContext: mcpKnowledge.dkgKnowledgeContext } : {}),
      ...(mcpKnowledge?.bill67Context ? { bill67Context: mcpKnowledge.bill67Context } : {}),
      ...(mcpKnowledge?.pl67DecisionTrees ? { pl67DecisionTrees: mcpKnowledge.pl67DecisionTrees } : {}),
    };
    const runner = selfHosted ? runSelfHostedAiJson : (localByok ? runLocalByokJson : runCqlByokJson);
    const errCode = selfHosted ? 'self-hosted-unavailable' : (localByok ? 'local-byok-unavailable' : 'cql-byok-unavailable');
    const result = await runner(mode === 'followup' ? 'followup' : 'assist', directPayload, {
      signal,
      maxTokens: mode === 'followup' ? 1536 : 3600,
    });
    if (result.ok) {
      const normalized = normalizeSelfHostedReply(result, caseObj);
      if (mcpKnowledge?.knowledgeMeta) normalized.knowledgeMeta = mcpKnowledge.knowledgeMeta;
      if (mcpKnowledge?.references?.length && (!Array.isArray(normalized.references) || !normalized.references.length)) {
        normalized.references = mcpKnowledge.references;
      }
      return normalized;
    }
    lastAiFailureMessage = result.message || '';
    return { ok: false, error: result.error || errCode, message: result.message || '' };
  }
  if (isPharmasoinsHostedAiBlocked()) {
    lastAiFailureMessage = hostedAiBlockedMessage();
    return { ok: false, error: 'hosted-ai-blocked-in-production', message: lastAiFailureMessage };
  }
  const piiCheck = checkPublicModePiiGuard({ clar, base, safeExtra });
  if (!piiCheck.allowed) {
    return { ok: false, error: 'pii-blocked', message: piiCheck.message };
  }
  if (!activeVault && selected) {
    const reply = await handoffFetch('pharmacy-ai-assist', {
      id: selected,
      mode,
      pharmacistClarification: clar,
      ...(base ? {
        locale: base.locale,
        patientLocale: base.patientLocale,
        sourceLocale: base.sourceLocale,
        motif: base.motif,
        subjectiveSummary: base.subjectiveSummary,
        notes: base.notes,
        dynamicQa: base.form?.answers?.dynamicQa,
        allergies: base.allergies,
        intolerances: base.intolerances,
      } : {}),
      metrics: metricsFor(caseObj),
      ...safeExtra,
    }, { headers: { ...reasoningHeaders, ...croppedHeaders }, ...(signal ? { signal } : {}) });
    if (reply?.ok) return reply;
  }
  if (typeof fetch !== 'function') return null;
  try {
    const resp = await fetchAiWithTimeout('/api/ai/assist', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...reasoningHeaders, ...croppedHeaders },
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      body: JSON.stringify({ ...(base ?? {}), mode, metrics: metricsFor(caseObj), ...safeExtra }),
    }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
    if (resp.ok) return await resp.json();
    const payload = await readAiErrorPayload(resp);
    const outage = aiCanadaFailureMessage(resp.status, payload);
    if (outage) lastAiFailureMessage = outage;
  } catch (err) {
    if (err?.name === 'AbortError') return null;
  }
  return null;
}

// ---- capture dropzones: paste / drag-drop / file import + AI ingestion ------------------------
function isApplePlatform() {
  const nav = globalThis.navigator ?? {};
  const platform = String(nav.userAgentData?.platform || nav.platform || '');
  const ua = String(nav.userAgent || '');
  if (/mac|iphone|ipad|ipod/i.test(platform)) return true;
  return /macintosh|mac os x/i.test(ua) && !/windows/i.test(ua);
}

function captureHintText() {
  return isApplePlatform()
    ? 'Mac : ⌘ + Maj + 4 puis Ctrl/⌘+V dans le cadre'
    : 'Windows : Win + Maj + S puis Ctrl+V dans ce cadre';
}

function syncCaptureHints() {
  const node = $('pharm-capture-hint');
  if (node) node.textContent = captureHintText();
}

function isImageFile(file) {
  return Boolean(file && (
    String(file.type ?? '').startsWith('image/')
    || /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(file.name ?? ''))
  ));
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const ReaderCtor = globalThis.FileReader;
    if (typeof ReaderCtor !== 'function') return reject(new Error('file-reader-unsupported'));
    const reader = new ReaderCtor();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('file-read-failed'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const ImageCtor = globalThis.Image;
    if (typeof ImageCtor !== 'function') return reject(new Error('image-unsupported'));
    const img = new ImageCtor();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image-invalid'));
    img.src = src;
  });
}

async function compressImageFile(file, maxSide = 1400, quality = 0.82) {
  if (!isImageFile(file)) return null;
  try {
    const dataUrl = await readFileAsDataUrl(file);
    if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
    const img = await loadImageElement(dataUrl);
    const width = Number(img.naturalWidth || img.width) || 0;
    const height = Number(img.naturalHeight || img.height) || 0;
    if (!width || !height) return null;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return dataUrl.length <= 2_000_000 ? dataUrl : null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL?.('image/jpeg', quality);
    if (encoded) return encoded;
    return dataUrl.length <= 2_000_000 ? dataUrl : null;
  } catch {
    return null;
  }
}

function captureImagesFor(_key) {
  return pharmImages;
}

function setCaptureImages(_key, images) {
  pharmImages = images;
}

function clearCaptureImages(key = 'pharm') {
  setCaptureImages(key, []);
  renderCapturePreviews(key);
}

function resetCaptureInfoPanel() {
  const panel = $('pharm-capture-info');
  const btn = $('pharm-capture-info-btn');
  if (panel) panel.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function renderCapturePreviews(key = 'pharm') {
  const host = $('pharm-capture-previews');
  if (!host) return;
  host.replaceChildren();
  const images = captureImagesFor(key);
  images.forEach((dataUrl, index) => {
    const figure = el('figure', 'capture-preview');
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = `Capture ${index + 1}`;
    const remove = el('button', 'capture-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Retirer la capture ${index + 1}`);
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      const next = captureImagesFor(key).slice();
      next.splice(index, 1);
      setCaptureImages(key, next);
      renderCapturePreviews(key);
      if (!next.length && /capture/i.test($('pharmacist-dictate-status')?.textContent ?? '')) {
        text('pharmacist-dictate-status', '');
      }
    });
    figure.append(img, remove);
    host.append(figure);
  });
  const confirm = $('pharm-capture-confirm');
  if (confirm) confirm.checked = false;
  const confirmWrap = $('pharm-capture-confirm-wrap');
  if (confirmWrap) confirmWrap.hidden = images.length === 0;
  host.hidden = images.length === 0;
}

async function addCaptureFiles(key, files) {
  const rawList = [...(files ?? [])];
  if (!rawList.length) return;
  const incoming = rawList.filter(isImageFile);
  if (!incoming.length) {
    text('pharmacist-dictate-status', 'Format non pris en charge (PNG, JPG ou WebP uniquement).');
    return;
  }
  const current = captureImagesFor(key).slice();
  const room = Math.max(0, MAX_CAPTURE_IMAGES - current.length);
  if (!room) {
    text('pharmacist-dictate-status', `Maximum ${MAX_CAPTURE_IMAGES} captures par zone.`);
    return;
  }
  let failed = 0;
  let added = 0;
  for (const file of incoming.slice(0, room)) {
    const dataUrl = await compressImageFile(file);
    if (dataUrl) {
      current.push(dataUrl);
      added += 1;
    } else {
      failed += 1;
    }
  }
  setCaptureImages(key, current.slice(0, MAX_CAPTURE_IMAGES));
  renderCapturePreviews(key);
  if (incoming.length > room) {
    text('pharmacist-dictate-status', `Maximum ${MAX_CAPTURE_IMAGES} captures par zone.`);
  } else if (failed) {
    text('pharmacist-dictate-status', 'Une capture n’a pas pu être importée.');
  } else if (added > 0) {
    text('pharmacist-dictate-status', `${current.length} capture(s) prête(s) — cochez la confirmation puis cliquez sur « Actualiser IA ».`);
  }
}

function bindCaptureDropzone({ key, dropzoneId, browseId, fileId, previewsId, hintId, infoBtnId, infoPanelId, pasteTargetIds = [] }) {
  syncCaptureHints();
  const hint = $(hintId);
  if (hint) hint.textContent = captureHintText();
  const zone = $(dropzoneId);
  const browse = $(browseId);
  const fileInput = $(fileId);
  const infoBtn = $(infoBtnId);
  const infoPanel = $(infoPanelId);
  if (previewsId) renderCapturePreviews(key);
  if (browse && fileInput && !browse.dataset.captureBound) {
    browse.dataset.captureBound = '1';
    browse.addEventListener('click', (event) => {
      event.stopPropagation();
      fileInput.click?.();
    });
  }
  if (infoBtn && infoPanel && !infoBtn.dataset.captureBound) {
    infoBtn.dataset.captureBound = '1';
    infoBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      infoPanel.hidden = !infoPanel.hidden;
      infoBtn.setAttribute('aria-expanded', String(!infoPanel.hidden));
    });
  }
  if (fileInput && !fileInput.dataset.captureBound) {
    fileInput.dataset.captureBound = '1';
    fileInput.addEventListener('change', () => {
      const picked = Array.from(fileInput.files ?? []);
      fileInput.value = '';
      void addCaptureFiles(key, picked);
    });
  }
  if (zone && !zone.dataset.captureBound) {
    zone.dataset.captureBound = '1';
    zone.addEventListener('click', (event) => {
      if (event.target?.closest?.('button, input, label, .capture-info-panel, .capture-previews, .capture-crop-confirm-wrap')) return;
      fileInput?.click?.();
    });
    zone.addEventListener('dragover', (event) => {
      event.preventDefault?.();
      zone.classList?.add('is-dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList?.remove('is-dragover'));
    zone.addEventListener('drop', (event) => {
      event.preventDefault?.();
      zone.classList?.remove('is-dragover');
      void addCaptureFiles(key, event.dataTransfer?.files);
    });
  }
  for (const id of pasteTargetIds) {
    const node = $(id);
    if (!node || node.dataset?.capturePasteBound) continue;
    node.dataset.capturePasteBound = '1';
    node.addEventListener('paste', (event) => {
      const items = [...(event.clipboardData?.items ?? [])];
      const files = items
        .filter((item) => String(item?.type ?? '').startsWith('image/'))
        .map((item) => item.getAsFile?.())
        .filter(Boolean);
      if (!files.length) return;
      event.preventDefault?.();
      void addCaptureFiles(key, files);
    });
  }
}

function bindAllCaptureZones() {
  bindCaptureDropzone({
    key: 'pharm',
    dropzoneId: 'pharm-capture-dropzone',
    browseId: 'pharm-capture-browse',
    fileId: 'pharm-capture-file',
    previewsId: 'pharm-capture-previews',
    hintId: 'pharm-capture-hint',
    infoBtnId: 'pharm-capture-info-btn',
    infoPanelId: 'pharm-capture-info',
    pasteTargetIds: ['pharm-capture-dropzone', 'pharmacist-clarification'],
  });
  syncCapturePrivacyUi();
}

function toFiniteNumber(value) {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeVitalRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawSbp = toFiniteNumber(raw.sbp);
  const rawDbp = toFiniteNumber(raw.dbp);
  const rawPulse = toFiniteNumber(raw.pulse);
  const sbp = rawSbp !== null ? Math.round(rawSbp) : null;
  const dbp = rawDbp !== null ? Math.round(rawDbp) : null;
  const pulse = rawPulse !== null ? Math.round(rawPulse) : null;
  const glycemia = toFiniteNumber(raw.glycemia ?? raw.glucose);
  const kind = raw.kind === 'glycemia' || (glycemia !== null && sbp === null && dbp === null && pulse === null) ? 'glycemia' : 'blood-pressure';
  if (kind === 'blood-pressure' && sbp === null && dbp === null && pulse === null) return null;
  if (kind === 'glycemia' && glycemia === null) return null;
  return {
    id: raw.id || globalThis.crypto?.randomUUID?.() || `vital-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    kind,
    measuredOn: raw.measuredOn || raw.date || dayKey(new Date()),
    ...(sbp !== null ? { sbp } : {}),
    ...(dbp !== null ? { dbp } : {}),
    ...(pulse !== null ? { pulse } : {}),
    ...(glycemia !== null ? { glycemia } : {}),
    ...(raw.note ? { note: String(raw.note).slice(0, 500) } : {}),
  };
}

function normalizeLabRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const analyte = String(raw.analyte ?? raw.name ?? raw.id ?? '').trim();
  const value = raw.value ?? raw.result ?? '';
  if (!analyte || String(value).trim() === '') return null;
  return {
    id: raw.id || globalThis.crypto?.randomUUID?.() || `lab-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    analyte,
    value,
    unit: raw.unit ?? '',
    collectedOn: raw.collectedOn || raw.date || dayKey(new Date()),
  };
}

function normalizeBiometrics(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const weightKg = toFiniteNumber(raw.weightKg ?? raw.weight ?? raw.poids);
  const heightCm = toFiniteNumber(raw.heightCm ?? raw.height ?? raw.taille);
  if (weightKg === null && heightCm === null) return null;
  return {
    ...(weightKg !== null ? { weightKg } : {}),
    ...(heightCm !== null ? { heightCm } : {}),
  };
}

function sameVitalRow(left, right) {
  return left.kind === right.kind
    && left.measuredOn === right.measuredOn
    && (left.sbp ?? null) === (right.sbp ?? null)
    && (left.dbp ?? null) === (right.dbp ?? null)
    && (left.pulse ?? null) === (right.pulse ?? null)
    && (left.glycemia ?? null) === (right.glycemia ?? null)
    && normSearch(left.note ?? '') === normSearch(right.note ?? '');
}

function sameLabRow(left, right) {
  return normSearch(left.analyte ?? '') === normSearch(right.analyte ?? '')
    && String(left.value ?? '') === String(right.value ?? '')
    && (left.collectedOn ?? '') === (right.collectedOn ?? '');
}

function buildAiClinicalPatch(reply) {
  if (!reply || !selectedCase) return null;
  const clinical = selectedCase.clinical ?? {};
  const patch = {};
  const vitals = Array.isArray(clinical.vitals) ? clinical.vitals.slice() : [];
  let vitalsChanged = false;
  for (const raw of Array.isArray(reply.extractedVitals) ? reply.extractedVitals : []) {
    const row = normalizeVitalRow(raw);
    if (row && !vitals.some((existing) => sameVitalRow(existing, row))) {
      vitals.push(row);
      vitalsChanged = true;
    }
  }
  if (vitalsChanged) patch.vitals = vitals;
  const labs = Array.isArray(clinical.labs) ? clinical.labs.slice() : [];
  let labsChanged = false;
  for (const raw of Array.isArray(reply.extractedLabs) ? reply.extractedLabs : []) {
    const row = normalizeLabRow(raw);
    if (!row) continue;
    const idx = labs.findIndex((existing) => normSearch(existing.analyte ?? '') === normSearch(row.analyte ?? '')
      && (existing.collectedOn ?? '') === (row.collectedOn ?? ''));
    if (idx >= 0) {
      const existing = labs[idx];
      const diffVal = String(existing.value ?? '') !== String(row.value ?? '');
      const diffUnit = Boolean(row.unit) && normSearch(existing.unit ?? '') !== normSearch(row.unit ?? '');
      if (diffVal || diffUnit) {
        labs[idx] = {
          ...existing,
          value: row.value,
          unit: row.unit || existing.unit || '',
          availability: 'available',
        };
        labsChanged = true;
      }
    } else {
      labs.push(row);
      labsChanged = true;
    }
  }
  if (labsChanged) patch.labs = labs;
  const bio = normalizeBiometrics(reply.extractedBiometrics);
  if (bio) patch.techBiometrics = { ...(clinical.techBiometrics ?? {}), ...bio };
  return Object.keys(patch).length ? patch : null;
}

function formatEvaluationDraft(reply) {
  if (!reply || reply.ok === false) return '';
  const direct = String(reply.text ?? reply.assessment ?? '').trim();
  if (direct) return direct;
  const sections = reply.sections && typeof reply.sections === 'object' ? reply.sections : null;
  if (!sections) return '';
  const labels = { s: 'S', o: 'O', a: 'A', p: 'P' };
  const lines = [];
  for (const [key, label] of Object.entries(labels)) {
    const value = sections[key] ?? sections[label] ?? sections[label.toLowerCase()];
    if (!value) continue;
    lines.push(`${label} — ${Array.isArray(value) ? value.filter(Boolean).join(' ; ') : String(value)}`);
  }
  if (sections.plan && !sections.p) lines.push(`P — ${sections.plan}`);
  if (sections.objective && !sections.o) lines.push(`O — ${sections.objective}`);
  if (sections.subjective && !sections.s) lines.push(`S — ${sections.subjective}`);
  if (sections.assessment && !sections.a) lines.push(`A — ${sections.assessment}`);
  return lines.join('\n');
}

async function applyAiExtractedClinical(reply, messageId = 'tech-message', caseId = selected, openSeq = caseOpenSeq) {
  if (caseId && (selected !== caseId || openSeq !== caseOpenSeq)) return false;
  const patch = buildAiClinicalPatch(reply);
  if (!patch) {
    renderVitals(Array.isArray(selectedCase?.clinical?.vitals) ? selectedCase.clinical.vitals : []);
    renderLabs(Array.isArray(selectedCase?.clinical?.labs) ? selectedCase.clinical.labs : []);
    renderCalcScores(selectedCase);
    return false;
  }
  await clinicalFetch(patch, messageId, { quiet: true });
  if (caseId && (selected !== caseId || openSeq !== caseOpenSeq)) return false;
  const bio = patch.techBiometrics;
  if (bio) {
    if (bio.weightKg !== undefined && $('tech-weight')) {
      $('tech-weight').value = String(bio.weightKg);
      delete $('tech-weight').dataset.unitOverride;
    }
    if (bio.heightCm !== undefined && $('tech-height')) {
      $('tech-height').value = String(bio.heightCm);
      delete $('tech-height').dataset.unitOverride;
    }
    if (selectedCase) {
      selectedCase.clinical = {
        ...(selectedCase.clinical ?? {}),
        techBiometrics: { ...(selectedCase.clinical?.techBiometrics ?? {}), ...bio },
      };
    }
    refreshBioPreviews();
    syncTechBiometricsDetails(selectedCase);
    syncTechComplementsDetails(selectedCase);
    renderTechValidationAlerts(selectedCase);
  }
  renderVitals(Array.isArray(selectedCase?.clinical?.vitals) ? selectedCase.clinical.vitals : []);
  renderLabs(Array.isArray(selectedCase?.clinical?.labs) ? selectedCase.clinical.labs : []);
  renderCalcScores(selectedCase);
  renderMetricsPreview(selectedCase);
  return true;
}

async function persistCaseNote(note) {
  if (!selected || !String(note ?? '').trim()) return null;
  const caseId = selected;
  const openSeq = caseOpenSeq;
  const reply = await api('pharmacy-case-meta', { id: caseId, note });
  if (reply?.ok && selected === caseId && openSeq === caseOpenSeq) {
    const notes = reply.notes ?? selectedCase?.notes ?? [];
    if (selectedCase) selectedCase = { ...selectedCase, notes };
    renderCaseNotes(notes);
  }
  return reply;
}

async function ingestCaseData() {
  if (!selected || !selectedCase) return result('Choisissez une consultation.', true);
  const note = $('case-note-input')?.value.trim() ?? '';
  const statusId = $('tech-ingest-status') ? 'tech-ingest-status' : 'tech-message';
  if (!note) return text(statusId, 'Ajoutez du texte avant d’envoyer.');
  const caseId = selected;
  const openSeq = caseOpenSeq;
  const saved = await persistCaseNote(note);
  if (selected !== caseId || openSeq !== caseOpenSeq) return;
  if (saved?.ok) {
    if ($('case-note-input')) $('case-note-input').value = '';
    renderTechValidationAlerts(selectedCase);
    syncTechComplementsDetails(selectedCase);
    renderCalcScores(selectedCase);
    renderMetricsPreview(selectedCase);
    text(statusId, 'Note enregistrée.');
  } else {
    text(statusId, 'Enregistrement impossible.');
  }
}

async function saveEvaluation() {
  await flushPendingClinicalSaves();
  const existingEval = selectedCase?.clinical?.evaluation ?? {};
  const frsConfirmed = $('eval-frs-confirm')
    ? Boolean($('eval-frs-confirm').checked)
    : (existingEval.frsModelAcknowledged === true);
  const treatedHtaVal = $('eval-treated-hta')
    ? Boolean($('eval-treated-hta').checked)
    : (typeof existingEval.treatedHta === 'boolean' ? existingEval.treatedHta : null);
  const reply = await clinicalFetch({
    evaluation: {
      treatedHta: treatedHtaVal,
      frsModelAcknowledged: frsConfirmed,
      template: activeEvalTemplate || null,
      assessment: $('eval-assessment')?.value ?? '',
      pharmInitials: $('eval-pharm-initials')?.value.trim() || null,
    },
    ...(($('pharmacist-clarification') ? { pharmacistClarification: $('pharmacist-clarification').value ?? '' } : {})),
  }, 'eval-message');
  if (reply) text('eval-message', 'Évaluation enregistrée.');
}

async function saveIntervention() {
  await flushPendingClinicalSaves();
  const caseId = selected;
  const actType = $('intervention-act')?.value || 'consultation';
  const clar = $('pharmacist-clarification')?.value ?? '';
  const existingEval = selectedCase?.clinical?.evaluation ?? {};
  const frsConfirmed = $('eval-frs-confirm')
    ? Boolean($('eval-frs-confirm').checked)
    : (existingEval.frsModelAcknowledged === true);
  const treatedHtaVal = $('eval-treated-hta')
    ? Boolean($('eval-treated-hta').checked)
    : (typeof existingEval.treatedHta === 'boolean' ? existingEval.treatedHta : null);
  const reply = await clinicalFetch({
    evaluation: {
      treatedHta: treatedHtaVal,
      frsModelAcknowledged: frsConfirmed,
      template: activeEvalTemplate || null,
      assessment: $('eval-assessment')?.value ?? '',
      pharmInitials: $('eval-pharm-initials')?.value.trim() || null,
    },
    intervention: {
      actType,
      summary: selectedCase?.clinical?.intervention?.summary ?? '',
      patientSummary: $('intervention-patient-summary')?.value ?? '',
    },
    ...(clar ? { pharmacistClarification: clar } : {}),
    workflowSteps: { pharmacist_eval: true, intervention: true },
  }, 'intervention-message');
  if (!reply) return;
  text('intervention-message', 'Intervention et évaluation enregistrées.');
  if (!reply.workflowSteps?.pharmacist_eval) {
    await api('pharmacy-case-meta', { id: caseId, step: 'pharmacist_eval', done: true });
  }
  if (!reply.workflowSteps?.intervention) {
    await api('pharmacy-case-meta', { id: caseId, step: 'intervention', done: true });
  }
  if (selectedCase && selected === caseId) {
    selectedCase = {
      ...selectedCase,
      clinical: {
        ...(selectedCase.clinical ?? {}),
        intervention: {
          ...(selectedCase.clinical?.intervention ?? {}),
          actType,
          summary: selectedCase?.clinical?.intervention?.summary ?? '',
          patientSummary: $('intervention-patient-summary')?.value ?? '',
        },
      },
      workflowSteps: { ...(selectedCase.workflowSteps ?? {}), pharmacist_eval: true, intervention: true },
    };
  }
  renderCaseWorkflow(selectedCase);
  syncPatientSummaryBadge(selectedCase);
  if ($('ai-brief-preview')) {
    $('ai-brief-preview').textContent = reply.aiBriefText ?? selectedCase?.aiBriefText ?? '';
  }
  await loadCases();
  listCases();
  renderPatientsPanel();
  advanceToStage('section-pharmacist-eval', 'section-followups');
}

async function validateNewDossier() {
  if (!selected || !selectedCase) return result('Choisissez une consultation.', true);
  await flushPendingClinicalSaves();
  const caseId = selected;
  const existingEval = selectedCase.clinical?.evaluation ?? {};
  const assessment = $('eval-assessment')?.value.trim()
    || 'Révision globale du nouveau dossier effectuée — aucune intervention pharmacologique requise.';
  const pharmInitials = $('eval-pharm-initials')?.value.trim() || null;
  const patientSummary = $('intervention-patient-summary')?.value.trim()
    || 'Votre dossier pharmaceutique a été révisé et validé par le pharmacien.';
  const reply = await clinicalFetch({
    evaluation: {
      ...existingEval,
      assessment,
      pharmInitials,
      template: activeEvalTemplate || existingEval.template || null,
    },
    intervention: {
      actType: 'consultation',
      summary: 'Ouverture et validation globale du nouveau dossier complétées.',
      patientSummary,
    },
    workflowSteps: { pharmacist_eval: true, intervention: true },
  }, 'intervention-message');
  if (!reply) return;
  if ($('eval-assessment')) $('eval-assessment').value = assessment;
  if ($('intervention-patient-summary')) $('intervention-patient-summary').value = patientSummary;
  if (selectedCase && selected === caseId) {
    selectedCase = {
      ...selectedCase,
      clinical: {
        ...(selectedCase.clinical ?? {}),
        intervention: {
          ...(selectedCase.clinical?.intervention ?? {}),
          actType: 'consultation',
          summary: 'Ouverture et validation globale du nouveau dossier complétées.',
          patientSummary,
        },
      },
      workflowSteps: { ...(selectedCase.workflowSteps ?? {}), pharmacist_eval: true, intervention: true },
    };
  }
  renderCaseWorkflow(selectedCase);
  syncPatientSummaryBadge(selectedCase);
  await loadCases();
  listCases();
  renderPatientsPanel();
  text('intervention-message', 'Nouveau dossier validé — aucune intervention pharmacologique requise.');
  result('Nouveau dossier validé.', true);
  setStageCollapsed('section-pharmacist-eval', true);
  askCompleteConsultation();
}

// ---- follow-ups, patient history --------------------------------------------------------------
function renderFollowUps(followUps = []) {
  const host = $('case-followups-list');
  if (!host) return;
  const en = isDashEn();
  host.replaceChildren();
  if (!followUps.length) {
    host.append(el('li', 'muted small', en ? 'No follow-ups linked to this consultation.' : 'Aucun suivi lié à ce dossier.'));
    return;
  }
  for (const followUp of followUps) {
    const li = el('li', 'followup-row');
    const head = el('div', 'followup-head');
    const occurrence = followUp.plannedCount > 1 && followUp.occurrenceIndex
      ? ` (#${followUp.occurrenceIndex}/${followUp.plannedCount})` : '';
    head.append(el('strong', '', `${actLabelText(followUp.actType)}${occurrence}`));
    const outcomeText = followUpOutcomeLabel(followUp.outcome);
    if (followUp.outcome && outcomeText) {
      head.append(el('span', 'followup-flag-pill is-outcome', outcomeText));
    }
    const statusText = followUp.status === 'completed'
      ? (en ? 'Completed' : 'Terminé')
      : followUp.status === 'cancelled'
        ? (en ? 'Cancelled' : 'Annulé')
        : (en ? 'Scheduled' : 'Planifié');
    const status = el('span', 'followup-status-badge', statusText);
    status.dataset.status = followUp.status ?? 'pending';
    head.append(status);
    const meta = [
      followUp.dueOn ? `${en ? 'Due' : 'Prévu'} ${followUp.dueOn}` : null,
      Number.isFinite(followUp.appointmentAt) ? compactWhen(followUp.appointmentAt) : null,
      followUp.rxNumber ? `Rx ${followUp.rxNumber}` : null,
      followUp.rxRef ? `${en ? 'Ref.' : 'Réf.'} ${followUp.rxRef}` : null,
      followUp.note ?? null,
    ].filter(Boolean).join(' · ');
    li.append(head, el('p', 'muted small', meta));
    if (followUp.interventionNote) {
      li.append(el('p', 'slot-intervention-note small', `${en ? 'Intervention:' : 'Intervention :'} ${followUp.interventionNote}`));
    }
    if (followUp.status !== 'cancelled') {
      const rowActions = el('div', 'followup-row-actions');
      const treatBtn = document.createElement('button');
      treatBtn.type = 'button';
      treatBtn.className = 'schedule-act-btn is-primary-subtle';
      treatBtn.textContent = followUp.status === 'completed'
        ? (en ? 'Note / Follow-up' : 'Note / Suivi')
        : (en ? 'Handle' : 'Traiter');
      treatBtn.addEventListener('click', () => openFollowUpActionDialog(followUp));
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'schedule-act-btn is-ghost';
      editBtn.textContent = en ? 'Edit' : 'Modifier';
      editBtn.addEventListener('click', () => openFollowUpEditDialog(followUp));
      rowActions.append(treatBtn);
      if (followUp.status === 'completed') {
        const reopenBtn = document.createElement('button');
        reopenBtn.type = 'button';
        reopenBtn.className = 'schedule-act-btn is-ghost';
        reopenBtn.textContent = en ? 'Reopen' : 'Rouvrir';
        reopenBtn.addEventListener('click', async () => {
          const r = await api('pharmacy-followup-update', { id: followUp.id, status: 'pending' });
          if (r?.ok) {
            await refreshAll();
            result(en ? 'Follow-up reopened.' : 'Suivi rouvert (en attente).');
          }
        });
        rowActions.append(reopenBtn);
      }
      rowActions.append(editBtn);
      li.append(rowActions);
    }
    host.append(li);
  }
}

function renderPatientHistory(reply) {
  const linkLabel = reply?.patientLinkId || 'Non associé';
  text('case-patient-link', linkLabel);
  text('rail-patient-link-badge', `(${reply?.patientLinkId || '—'})`);
  const history = Array.isArray(reply?.patientHistory) ? reply.patientHistory : [];
  const list = $('patient-history-list');
  if (list) {
    list.replaceChildren();
    for (const item of history) {
      const li = document.createElement('li');
      const button = el('button', 'secondary', `${item.caseCode ?? 'Dossier'} · ${compactWhen(item.updatedAt ?? item.createdAt)}${item.reason ? ` · ${item.reason}` : ''}`);
      button.type = 'button';
      button.addEventListener('click', () => {
        showModal($('patient-link-dialog'), false);
        panel('cases');
        void openCase(item.id);
      });
      li.append(button);
      list.append(li);
    }
    if (!history.length) list.append(el('li', 'muted small', 'Aucune autre consultation liée à ce patient.'));
  }
  if ($('patient-link-search')) $('patient-link-search').value = '';
  renderPatientLinkResults();
}

// ---- patients index & fast patient linking ---------------------------------------------------
function patientKeyFor(item) {
  const identity = item?.form?.identity ?? {};
  if (item?.patientLinkId) return `link:${item.patientLinkId}`;
  const phone = String(identity.phone ?? item?.phone ?? '').replace(/\D/g, '');
  if (phone.length >= 7) return `phone:${phone}`;
  const ramq = String(identity.ramq ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (ramq.length >= 8) return `ramq:${ramq}`;
  const name = normSearch(item?.patientName ?? `${identity.firstName ?? ''} ${identity.lastName ?? ''}`);
  if (name) return `name:${name}`;
  return `case:${item?.id ?? Math.random()}`;
}

function patientEntries() {
  const map = new Map();
  for (const item of allCases) {
    const key = patientKeyFor(item);
    const identity = item?.form?.identity ?? {};
    const name = [identity.firstName, identity.lastName].filter(Boolean).join(' ')
      || item?.patientName || (item?.caseCode ?? 'Patient');
    const phone = String(identity.phone ?? item?.phone ?? '').trim();
    const ramq = String(identity.ramq ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!map.has(key)) {
      map.set(key, { key, name, phone, ramq, patientLinkId: item?.patientLinkId ?? '', cases: [] });
    }
    const entry = map.get(key);
    entry.cases.push(item);
    if (!entry.phone && phone) entry.phone = phone;
    if (!entry.ramq && ramq) entry.ramq = ramq;
    if (updatedMs(item) >= updatedMs(entry.cases[0])) {
      entry.name = name;
      entry.latest = item;
    }
  }
  return [...map.values()].map((entry) => {
    entry.cases.sort((a, b) => updatedMs(b) - updatedMs(a));
    entry.latest = entry.cases[0] ?? entry.latest;
    entry.category = caseCategory(entry.latest);
    return entry;
  }).sort((a, b) => updatedMs(b.latest) - updatedMs(a.latest));
}

function criteriaForPatientEntry(entry) {
  if (!entry) return {};
  return {
    caseIds: Array.isArray(entry.cases) ? entry.cases.map((c) => c.id).filter(Boolean) : [],
    patientLinkId: entry.patientLinkId || '',
    ramq: entry.ramq || '',
    phone: entry.phone || '',
    name: entry.name || '',
  };
}

function renderPatientDossierDrawer(entry) {
  const drawer = $('patient-dossier-drawer');
  if (!drawer) return;
  if (!entry) {
    currentPatientDossierEntry = null;
    drawer.hidden = true;
    text('patient-dossier-title', 'Dossier patient');
    text('patient-dossier-meta', '');
    text('patient-dossier-rights-status', '');
    $('patient-dossier-cases')?.replaceChildren?.();
    return;
  }
  currentPatientDossierEntry = entry;
  text('patient-dossier-title', entry.name || 'Patient');
  text('patient-dossier-meta', [entry.phone, entry.ramq, entry.patientLinkId].filter(Boolean).join(' · '));
  let list = $('patient-dossier-cases');
  if (!list) {
    list = el('ul', 'list patient-dossier-list');
    list.id = 'patient-dossier-cases';
    drawer.append(list);
  }
  list.replaceChildren();
  const en = dashLang() === 'en';
  for (const item of entry.cases) {
    const li = document.createElement('li');
    const held = Boolean(activeVault?.isCaseOnLegalHold?.(item.id));
    li.append(el('span', 'small', `${compactWhen(item.updatedAt ?? item.createdAt)} · ${item.caseCode ?? 'Dossier'} · ${caseStatusText(item.status)}`));
    const rowActions = el('div', 'patient-dossier-row-actions');
    const holdBtn = el(
      'button',
      `secondary compact-btn legal-hold-btn${held ? ' is-held' : ''}`,
      held ? (en ? 'Legal hold active' : 'Gel légal actif') : (en ? 'Legal hold' : 'Gel légal'),
    );
    holdBtn.type = 'button';
    holdBtn.setAttribute('aria-pressed', held ? 'true' : 'false');
    holdBtn.addEventListener('click', async () => {
      if (!activeVault || activeVault.locked) return;
      try {
        const res = await activeVault.setCaseLegalHold(item.id, !held, 'Conservation demandée depuis le dossier patient');
        text(
          'patient-dossier-rights-status',
          res.held
            ? (en ? `Legal hold enabled for ${item.caseCode || item.id}.` : `Gel légal activé sur ${item.caseCode || item.id} (protégé contre la purge).`)
            : (en ? `Legal hold removed from ${item.caseCode || item.id}.` : `Gel légal retiré de ${item.caseCode || item.id}.`),
        );
        renderPatientDossierDrawer(entry);
        renderVaultStaffAndAuditUi();
      } catch {
        text('patient-dossier-rights-status', en ? 'Unable to update legal hold.' : 'Impossible de modifier le gel légal.');
      }
    });
    const open = el('button', 'secondary compact-btn', en ? 'Open' : 'Ouvrir');
    open.type = 'button';
    open.addEventListener('click', () => { panel('cases'); void openCase(item.id); });
    rowActions.append(holdBtn, open);
    li.append(rowActions);
    list.append(li);
  }
  drawer.hidden = false;
}

function renderPatientsPanel() {
  const host = $('patients-list');
  if (!host) return;
  const en = isDashEn();
  const needle = normSearch($('patients-search')?.value ?? '');
  const category = $('patients-category-filter')?.value ?? 'all';
  const entries = patientEntries().filter((entry) => {
    if (category !== 'all' && entry.category !== category) return false;
    if (!needle) return true;
    const hay = normSearch([
      entry.name, entry.phone, entry.phone.replace(/\D/g, ''), entry.ramq,
      entry.patientLinkId, ...entry.cases.map((item) => `${item.caseCode ?? ''} ${item.reason ?? ''}`),
    ].filter(Boolean).join(' '));
    return hay.includes(needle);
  });
  host.replaceChildren();
  for (const entry of entries) {
    const row = document.createElement('li');
    const button = el('button', 'case-card-btn patient-card-btn');
    button.type = 'button';
    const head = el('span', 'case-card-head');
    head.append(el('strong', 'case-card-name', entry.name || (en ? 'Unnamed patient' : 'Patient sans nom')));
    head.append(makeCategoryPill(entry.latest));
    head.append(el('span', 'case-chip', `${entry.cases.length} consultation(s)`));
    button.append(head);
    button.append(el('span', 'case-card-reason', [entry.phone, entry.ramq, entry.patientLinkId].filter(Boolean).join(' · ') || '—'));
    button.addEventListener('click', () => {
      patientDossierKey = patientDossierKey === entry.key ? '' : entry.key;
      renderPatientDossierDrawer(patientDossierKey ? entry : null);
    });
    row.append(button);
    host.append(row);
  }
  if (patientDossierKey) {
    const current = entries.find((entry) => entry.key === patientDossierKey);
    if (current) renderPatientDossierDrawer(current);
    else if ($('patient-dossier-drawer')) $('patient-dossier-drawer').hidden = true;
  }
  text('patients-count', en
    ? `${entries.length} patient${entries.length === 1 ? '' : 's'}`
    : `${entries.length} patient${entries.length > 1 ? 's' : ''}`);
  const hasFilter = Boolean(needle || category !== 'all');
  const emptyMsg = entries.length
    ? ''
    : (hasFilter
      ? (en ? 'No patient matches the search.' : 'Aucun patient ne correspond à la recherche.')
      : (en ? 'No patients yet.' : 'Aucun patient.'));
  text('patients-empty', emptyMsg);
  if ($('patients-empty')) $('patients-empty').hidden = entries.length > 0;
}

function renderPatientLinkResults() {
  const host = $('patient-link-results');
  if (!host) return;
  const needle = normSearch($('patient-link-search')?.value ?? '');
  if (!needle) {
    host.replaceChildren();
    host.hidden = true;
    return;
  }
  const results = allCases
    .filter((item) => item.id !== selected)
    .filter((item) => {
      const identity = item?.form?.identity ?? {};
      const hay = normSearch([
        item.patientName, identity.firstName, identity.lastName, item.phone, identity.phone,
        item.caseCode, item.patientLinkId, item.reason,
      ].filter(Boolean).join(' '));
      return hay.includes(needle);
    })
    .slice(0, 8);
  host.replaceChildren();
  for (const item of results) {
    const li = document.createElement('li');
    li.setAttribute('role', 'none');
    const button = el('button', 'secondary patient-link-result', [
      item.patientName || item.caseCode || 'Dossier',
      item.caseCode,
      item.reason,
    ].filter(Boolean).join(' · '));
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    button.dataset.caseId = item.id;
    button.addEventListener('click', async () => {
      if (!selected) return;
      const id = selected;
      const reply = await api('pharmacy-case-patient-link', { id, targetCaseId: item.id });
      if (!reply?.ok) return result('Association impossible.', true);
      if ($('patient-link-search')) $('patient-link-search').value = '';
      host.replaceChildren();
      host.hidden = true;
      await refreshAll();
      await openCase(id);
      result('Dossier associé.', true);
    });
    li.append(button);
    host.append(li);
  }
  if (!results.length) host.append(el('li', 'muted small', 'Aucun dossier correspondant.'));
  host.hidden = false;
}

async function addCaseFollowUp() {
  if (!selected || !selectedCase) return result('Choisissez une consultation.', true);
  const { firstName, lastName, phone, ramq } = caseFollowUpIdentity();
  const alertBox = $('case-fu-missing-alert');
  if (!ensureFollowUpIdentity()) {
    if (alertBox) { alertBox.textContent = 'Identité ou téléphone/RAMQ manquant au dossier.'; alertBox.hidden = false; }
    const manual = $('case-fu-manual-details');
    if (manual) manual.open = true;
    return text('case-fu-message', 'Identité du patient incomplète.');
  }
  const dateInput = $('case-fu-date');
  const firstDueOn = dateInput?.value?.trim() ?? '';
  if (!firstDueOn || !validIsoDate(firstDueOn)) {
    markTableauFieldInvalid(dateInput, true);
    const manual = $('case-fu-manual-details');
    if (manual) manual.open = true;
    if (alertBox) { alertBox.textContent = 'Indiquez une première date valide (AAAA-MM-JJ) en rouge.'; alertBox.hidden = false; }
    dateInput?.focus?.();
    return text('case-fu-message', 'Choisissez la date du suivi.');
  }
  markTableauFieldInvalid(dateInput, false);
  if (alertBox) alertBox.hidden = true;
  const payload = {
    id: selected,
    caseId: selected,
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
    ...(phone ? { phone } : {}),
    ...(ramq ? { ramq } : {}),
    actType: $('case-fu-act')?.value || 'suivi-clinique',
    urgency: selectedCase.urgency === 'urgent' ? 'urgent' : 'non-urgent',
    firstDueOn,
    intervalDays: Number($('case-fu-interval')?.value || 14),
    plannedCount: Number($('case-fu-count')?.value || 1),
    note: $('case-fu-note')?.value.trim() || undefined,
  };
  const firstAt = torontoEpoch(`${firstDueOn}T09:00`);
  if (Number.isFinite(firstAt)) payload.appointmentAt = firstAt;
  let reply = await api('pharmacy-followup-create-by-case', payload);
  if (!reply?.ok) reply = await api('pharmacy-followup-create', payload);
  if (!reply?.ok) return text('case-fu-message', 'Planification impossible.');
  if ($('case-fu-note')) $('case-fu-note').value = '';
  await loadFollowUps();
  const id = selected;
  await openCase(id, { preserveScroll: true });
  text('case-fu-message', 'Suivi planifié.');
  askCompleteConsultation();
}

function caseFollowUpIdentity(reply = selectedCase) {
  const identity = reply?.form?.identity ?? {};
  const firstName = identity.firstName?.trim() || identity.fullName?.split(/\s+/)[0] || '';
  const lastName = identity.lastName?.trim() || identity.fullName?.split(/\s+/).slice(1).join(' ') || '';
  const phone = identity.phone?.trim() ?? '';
  const ramq = String(identity.ramq ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return { firstName, lastName, phone, ramq };
}

function ensureFollowUpIdentity(reply = selectedCase) {
  const { firstName, lastName, phone, ramq } = caseFollowUpIdentity(reply);
  return Boolean(phone) || ramq.length >= 4 || Boolean(firstName && lastName);
}

function normalizeFollowUpAiItems(reply) {
  const raw = Array.isArray(reply?.items) ? reply.items.filter(Boolean) : [];
  const toItem = (item) => ({
    firstDueInDays: Number.isFinite(Number(item?.firstDueInDays)) ? Number(item.firstDueInDays) : 7,
    intervalDays: Number.isFinite(Number(item?.intervalDays)) ? Number(item.intervalDays) : 14,
    plannedCount: Number.isFinite(Number(item?.plannedCount)) ? Number(item.plannedCount) : 1,
    actType: item?.actType || reply?.actType || 'suivi-clinique',
    note: String(item?.note ?? reply?.note ?? '').trim(),
  });
  if (raw.length) return raw.map(toItem);
  if (reply?.recommended !== false && (reply?.firstDueInDays !== undefined || reply?.intervalDays !== undefined || reply?.plannedCount !== undefined)) {
    return [toItem(reply)];
  }
  return [];
}

function followUpItemLabel(item) {
  const days = Math.max(0, Number(item?.firstDueInDays) || 0);
  const interval = Math.max(1, Number(item?.intervalDays) || 14);
  const count = Math.max(1, Number(item?.plannedCount) || 1);
  if (isDashEn()) {
    const schedule = count > 1 ? `then every ${interval} d · ${count} repeats` : 'single occurrence';
    return `Follow-up in ${days} d — ${schedule}${item?.note ? ` · ${item.note}` : ''}`;
  }
  const schedule = count > 1 ? `puis tous les ${interval} j · ${count} reprises` : `une seule fois`;
  return `Suivi dans ${days} j — ${schedule}${item?.note ? ` · ${item.note}` : ''}`;
}

function renderFollowUpAiItems(items, hostId = 'followup-ai-items') {
  const host = $(hostId);
  if (!host) return;
  host.replaceChildren();
  for (const item of Array.isArray(items) ? items : []) {
    host.append(el('li', '', followUpItemLabel(item)));
  }
  host.hidden = !items?.length;
}

async function createCaseFollowUpItems(items, messageId = 'case-fu-message') {
  if (!selected || !Array.isArray(items) || !items.length) return false;
  const { firstName, lastName, phone, ramq } = caseFollowUpIdentity();
  const initials = $('eval-pharm-initials')?.value.trim() || undefined;
  for (const item of items) {
    const plannedCount = Math.min(12, Math.max(1, Number(item?.plannedCount) || 1));
    const intervalDays = Math.min(365, Math.max(1, Number(item?.intervalDays) || 14));
    const firstDueOn = validIsoDate(item?.firstDueOn)
      ? item.firstDueOn
      : addIsoDays(dayKey(new Date()), Math.max(0, Number(item?.firstDueInDays) || 0));
    const reply = await api('pharmacy-followup-create', {
      caseId: selected,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(phone ? { phone } : {}),
      ...(ramq ? { ramq } : {}),
      firstDueOn,
      intervalDays,
      plannedCount,
      actType: item?.actType || 'suivi-clinique',
      note: item?.note || undefined,
      initials,
      urgency: selectedCase?.urgency === 'urgent' ? 'urgent' : 'non-urgent',
    });
    if (!reply?.ok) {
      text(messageId, 'Planification impossible.');
      return false;
    }
  }
  return true;
}

function localFollowUpPlanFromText(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  let intervalDays = 14;
  const months = /(\d+)\s*mois/i.exec(raw);
  const weeks = /(\d+)\s*semaines?/i.exec(raw);
  const days = /(\d+)\s*jours?/i.exec(raw);
  if (months) intervalDays = Math.min(365, Math.max(1, Number(months[1]) * 30));
  else if (weeks) intervalDays = Math.min(365, Math.max(1, Number(weeks[1]) * 7));
  else if (days) intervalDays = Math.min(365, Math.max(1, Number(days[1])));
  let plannedCount = 1;
  const repeat = /(\d+)\s*(?:reprises?|fois)/i.exec(raw);
  if (repeat) plannedCount = Math.min(12, Math.max(1, Number(repeat[1])));
  const firstDue = /dans\s+(\d+)\s*(jours?|semaines?|mois)/i.exec(raw);
  let firstDueInDays = 0;
  if (firstDue) {
    const amount = Number(firstDue[1]);
    const unit = firstDue[2].toLowerCase();
    firstDueInDays = unit.startsWith('mois') ? amount * 30 : unit.startsWith('semaine') ? amount * 7 : amount;
  }
  return [{
    firstDueInDays,
    intervalDays,
    plannedCount,
    actType: 'suivi-clinique',
    note: raw,
  }];
}

function splitFullName(raw) {
  const clean = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!clean) return { firstName: '', lastName: '' };
  const idx = clean.indexOf(' ');
  if (idx === -1) return { firstName: clean, lastName: '' };
  return { firstName: clean.slice(0, idx).trim(), lastName: clean.slice(idx + 1).trim() };
}

function quickFollowUpIdentity() {
  const { firstName, lastName } = splitFullName($('quick-patient-name')?.value ?? '');
  const phone = $('quick-phone')?.value.trim() ?? '';
  const ramq = ($('quick-ramq')?.value.trim() ?? '').replace(/\s+/g, '').toUpperCase();
  const rxNumber = $('quick-rx')?.value.trim() ?? '';
  return { firstName, lastName, phone, ramq, rxNumber };
}

function quickIdentityReady() {
  const { firstName, lastName, phone, ramq, rxNumber } = quickFollowUpIdentity();
  return ramq.length >= 4 || rxNumber.length >= 1 || Boolean(firstName && lastName && phone);
}

function countPendingFollowUpSiblings(fu) {
  if (!fu) return 0;
  const rxKey = String(fu.rxNumber ?? '').trim().toLowerCase();
  let count = 0;
  for (const sib of allFollowUps) {
    if (sib.id === fu.id || sib.status !== 'pending') continue;
    const sameSeries = Boolean(fu.legacySeriesId && sib.legacySeriesId === fu.legacySeriesId);
    const sameRxWithoutRamq = Boolean(rxKey && String(sib.rxNumber ?? '').trim().toLowerCase() === rxKey && !sib.patientRamq);
    if (sameSeries || sameRxWithoutRamq) count += 1;
  }
  return count;
}

function openFollowUpEditDialog(fu) {
  const dialog = $('followup-edit-dialog');
  if (!dialog || !fu) return;
  editingFollowUpId = fu.id;
  const ramqVal = fu.patientRamq ? (typeof formatLiveRamq === 'function' ? formatLiveRamq(fu.patientRamq) : fu.patientRamq) : '';
  const phoneVal = fu.patientPhone ? (typeof formatLivePhone === 'function' ? formatLivePhone(fu.patientPhone) : fu.patientPhone) : '';
  if ($('followup-edit-ramq')) $('followup-edit-ramq').value = ramqVal;
  if ($('followup-edit-rx')) $('followup-edit-rx').value = fu.rxNumber ?? '';
  if ($('followup-edit-rx-ref')) $('followup-edit-rx-ref').value = fu.rxRef ?? '';
  if ($('followup-edit-initials')) $('followup-edit-initials').value = fu.initials ?? '';
  if ($('followup-edit-first-name')) $('followup-edit-first-name').value = fu.patientFirstName ?? '';
  if ($('followup-edit-last-name')) $('followup-edit-last-name').value = fu.patientLastName ?? '';
  if ($('followup-edit-phone')) $('followup-edit-phone').value = phoneVal;
  if ($('followup-edit-due')) $('followup-edit-due').value = fu.dueOn ?? dayKey(new Date());
  if ($('followup-edit-urgency')) $('followup-edit-urgency').value = URGENCY_LABELS[fu.urgency] ? fu.urgency : 'non-urgent';
  if ($('followup-edit-act')) {
    const actSel = $('followup-edit-act');
    for (const stale of actSel.querySelectorAll('option[data-dynamic-act="1"]')) {
      stale.remove();
    }
    const rawAct = String(fu.actType ?? '').trim();
    if (rawAct && !Object.hasOwn(ACT_LABELS, rawAct)) {
      const opt = document.createElement('option');
      opt.value = rawAct;
      opt.textContent = rawAct;
      opt.dataset.dynamicAct = '1';
      actSel.append(opt);
      actSel.value = rawAct;
    } else {
      actSel.value = Object.hasOwn(ACT_LABELS, rawAct) ? rawAct : 'suivi-clinique';
    }
  }
  if ($('followup-edit-note')) $('followup-edit-note').value = fu.note ?? '';
  const siblings = countPendingFollowUpSiblings(fu);
  if ($('followup-edit-series-row')) $('followup-edit-series-row').hidden = siblings === 0;
  if ($('followup-edit-apply-series')) $('followup-edit-apply-series').checked = siblings > 0;
  if ($('followup-edit-series-label')) {
    $('followup-edit-series-label').textContent = siblings > 0
      ? `Appliquer RAMQ et identité aux ${siblings} autre(s) suivi(s) en attente de ce Rx`
      : '';
  }
  if ($('followup-edit-complete')) $('followup-edit-complete').hidden = fu.status === 'completed';
  if ($('followup-edit-reopen')) $('followup-edit-reopen').hidden = fu.status === 'pending';
  if ($('followup-edit-cancel-fu')) $('followup-edit-cancel-fu').hidden = fu.status === 'cancelled';
  text('followup-edit-message', '');
  showModal(dialog, true);
  ($('followup-edit-ramq') ?? $('followup-edit-rx'))?.focus?.({ preventScroll: true });
}

function setFollowUpActionOutcome(outcome) {
  const valid = Object.hasOwn(FOLLOWUP_OUTCOME_LABELS, outcome) ? outcome : 'intervention';
  actingFollowUpOutcome = valid;
  for (const btn of document.querySelectorAll?.('#followup-act-outcomes button[data-outcome]') ?? []) {
    btn.setAttribute('aria-pressed', String(btn.dataset.outcome === valid));
  }
}

function buildFollowUpErpNote(fu, outcomeKey, noteText, initials) {
  const en = isDashEn();
  const { patientHistory } = collectDeidentifiedPatientHistoryForFollowUp(fu);
  const patientRef = formatNaturalPatientRefClient({
    sex: patientHistory?.sex,
    ageBand: patientHistory?.ageBand,
    en,
    includeAge: true,
  });
  const actLabel = ACT_LABELS[fu?.actType] ?? fu?.actType ?? 'Suivi clinique';
  const outLabel = FOLLOWUP_OUTCOME_LABELS[outcomeKey] ?? FOLLOWUP_OUTCOME_LABELS.intervention;
  const rxBits = [fu?.rxNumber ? `Rx ${fu.rxNumber}` : '', fu?.rxRef ? `Réf. ${fu.rxRef}` : ''].filter(Boolean).join(' · ');
  const cleanedNote = replaceBracketedPatientTokensClient(noteText, {
    sex: patientHistory?.sex,
    ageBand: patientHistory?.ageBand,
    en,
  });
  return [
    `SUIVI CLINIQUE PHARMACIE — ${patientRef} · ${dayKey(new Date())}`,
    `Acte : ${actLabel}${rxBits ? ` · ${rxBits}` : ''}`,
    `Résultat : ${outLabel}`,
    cleanedNote ? `Intervention / évolution :\n${cleanedNote}` : 'Intervention / évolution : Évaluation et conseils effectués au dossier.',
    initials ? `Initiales : ${initials}` : '',
  ].filter(Boolean).join('\n');
}

function scrubFollowUpTextForAi(value, bannedTokens = [], maxLen = 20_000) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const firstPass = scrubOutboundText(raw, bannedTokens)?.scrubbedText ?? '';
  const secondPass = firstPass ? redactPublicModePii(firstPass) : '';
  return String(secondPass || firstPass).trim().slice(0, maxLen);
}

function collectDeidentifiedPatientHistoryForFollowUp(fu) {
  const normRamq = (val) => String(val ?? '').replace(/\s+/g, '').toUpperCase();
  const fuRamq = normRamq(fu?.patientRamq);
  const fuRx = String(fu?.rxNumber ?? '').trim().toUpperCase();
  const vaultCases = activeVault?.cases && typeof activeVault.cases.values === 'function'
    ? [...activeVault.cases.values()]
    : [];
  const casePool = vaultCases.length ? vaultCases : (Array.isArray(allCases) ? allCases : []);
  const linkedCase = fu?.caseId ? casePool.find((c) => c && c.id === fu.caseId) : null;
  const linkId = linkedCase?.patientLinkId || '';

  const matchedCases = casePool
    .filter((c) => {
      if (!c) return false;
      if (fu?.caseId && c.id === fu.caseId) return true;
      if (linkId && c.patientLinkId && c.patientLinkId === linkId) return true;
      const cRamq = normRamq(c.form?.identity?.ramq ?? c.patientRamq);
      if (fuRamq && cRamq && cRamq === fuRamq) return true;
      const cRx = String(c.form?.identity?.rxNumber ?? c.rxNumber ?? '').trim().toUpperCase();
      if (fuRx && cRx && cRx === fuRx) return true;
      return false;
    })
    .sort((a, b) => (Number(b.updatedAt ?? b.createdAt ?? 0)) - (Number(a.updatedAt ?? a.createdAt ?? 0)))
    .slice(0, 5);

  const matchedFollowUps = (Array.isArray(allFollowUps) ? allFollowUps : [])
    .filter((item) => {
      if (!item || item.id === fu?.id) return false;
      if (fu?.caseId && item.caseId && item.caseId === fu.caseId) return true;
      const iRamq = normRamq(item.patientRamq);
      if (fuRamq && iRamq && iRamq === fuRamq) return true;
      const iRx = String(item.rxNumber ?? '').trim().toUpperCase();
      if (fuRx && iRx && iRx === fuRx) return true;
      return false;
    })
    .sort((a, b) => String(b.dueOn ?? '').localeCompare(String(a.dueOn ?? '')))
    .slice(0, 6);

  const bannedSet = new Set();
  const addBanned = (val) => {
    const s = String(val ?? '').trim();
    if (s.length >= 3) bannedSet.add(s);
    for (const part of s.split(/[\s,;/()-]+/)) {
      if (part.length >= 3) bannedSet.add(part);
    }
  };
  addBanned(fu?.patientFirstName);
  addBanned(fu?.patientLastName);
  addBanned(fu?.patientPhone);
  addBanned(fu?.patientRamq);
  addBanned(fu?.rxNumber);
  addBanned(fu?.rxRef);
  for (const c of matchedCases) {
    const id = c.form?.identity ?? {};
    addBanned(id.firstName);
    addBanned(id.lastName);
    addBanned(id.fullName);
    addBanned(id.phone);
    addBanned(id.ramq);
    addBanned(id.dob);
    addBanned(id.address);
    addBanned(c.patientName);
  }
  const bannedTokens = [...bannedSet];

  let ageBand = '';
  let sex = '';
  const allergiesSet = new Set();
  const intolerancesSet = new Set();
  const conditionsSet = new Set();
  const medsSet = new Set();
  const labsOut = [];
  const vitalsOut = [];

  for (const c of matchedCases) {
    const id = c.form?.identity ?? {};
    const ans = c.form?.answers ?? {};
    const clin = c.clinical ?? {};
    if (!ageBand && id.dob) {
      const years = calculateAge(id.dob);
      if (Number.isFinite(years)) ageBand = ageToFiveYearBand(years);
    }
    if (!sex && (id.sex || ans.sex)) {
      const rawSex = String(id.sex || ans.sex).toLowerCase();
      if (rawSex.startsWith('f')) sex = 'female';
      else if (rawSex.startsWith('m') || rawSex.startsWith('h')) sex = 'male';
    }
    if ((!ageBand || !sex) && id.ramq) {
      const derived = deriveRamq(id.ramq);
      if (derived) {
        if (!ageBand && derived.dob) {
          const years = calculateAge(derived.dob);
          if (Number.isFinite(years)) ageBand = ageToFiveYearBand(years);
        }
        if (!sex && derived.sex) {
          const ds = String(derived.sex).toLowerCase();
          if (ds.startsWith('f')) sex = 'female';
          else if (ds.startsWith('m') || ds.startsWith('h')) sex = 'male';
        }
      }
    }
    for (const a of [ans.allergies, clin.allergies].filter(Boolean)) {
      const clean = scrubFollowUpTextForAi(a, bannedTokens, 200);
      if (clean) allergiesSet.add(clean);
    }
    for (const i of [ans.intolerances, clin.intolerances].filter(Boolean)) {
      const clean = scrubFollowUpTextForAi(i, bannedTokens, 200);
      if (clean) intolerancesSet.add(clean);
    }
    for (const cond of [ans.conditions, clin.evaluation?.conditions, clin.conditions].filter(Boolean)) {
      const list = Array.isArray(cond) ? cond : String(cond).split(/[,;\n]+/);
      for (const item of list) {
        const clean = scrubFollowUpTextForAi(item, bannedTokens, 100);
        if (clean) conditionsSet.add(clean);
      }
    }
    for (const med of [ans.currentMeds, ans.medications, ans.requestedMed, clin.evaluation?.meds].filter(Boolean)) {
      const list = Array.isArray(med) ? med : String(med).split(/[,;\n]+/);
      for (const item of list) {
        const clean = scrubFollowUpTextForAi(item, bannedTokens, 120);
        if (clean) medsSet.add(clean);
      }
    }
    if (Array.isArray(clin.labs)) {
      for (const lab of clin.labs.slice(-6)) {
        const line = scrubFollowUpTextForAi(
          `${lab.name || lab.key || ''} ${lab.value ?? ''} ${lab.unit || ''}${lab.date ? ` (${lab.date})` : ''}`.trim(),
          bannedTokens,
          100,
        );
        if (line && labsOut.length < 10) labsOut.push(line);
      }
    }
    if (Array.isArray(clin.vitals)) {
      for (const v of clin.vitals.slice(-4)) {
        const parts = [
          v.sbp ? `TA ${v.sbp}/${v.dbp ?? '?'}` : '',
          v.pulse ? `FC ${v.pulse}` : '',
          v.glucose ? `Glycémie ${v.glucose}` : '',
          v.measuredOn ? `(${v.measuredOn})` : '',
        ].filter(Boolean).join(' ');
        const line = scrubFollowUpTextForAi(parts, bannedTokens, 100);
        if (line && vitalsOut.length < 6) vitalsOut.push(line);
      }
    }
  }

  if ((!ageBand || !sex) && fu?.patientRamq) {
    const derived = deriveRamq(fu.patientRamq);
    if (derived) {
      if (!ageBand && derived.dob) {
        const years = calculateAge(derived.dob);
        if (Number.isFinite(years)) ageBand = ageToFiveYearBand(years);
      }
      if (!sex && derived.sex) {
        const ds = String(derived.sex).toLowerCase();
        if (ds.startsWith('f')) sex = 'female';
        else if (ds.startsWith('m') || ds.startsWith('h')) sex = 'male';
      }
    }
  }

  const priorConsultations = matchedCases.map((c) => {
    const ans = c.form?.answers ?? {};
    const clin = c.clinical ?? {};
    const dateIso = c.createdAt ? dayKey(new Date(c.createdAt)) : '';
    const reason = scrubFollowUpTextForAi(ans.reason ?? c.reason ?? '', bannedTokens, 180);
    const summaryRaw = clin.evaluation?.assessment || clin.intervention?.summary || clin.documentation?.finalNote || '';
    const summary = scrubFollowUpTextForAi(summaryRaw, bannedTokens, 420);
    return { date: dateIso, reason, summary };
  }).filter((x) => x.reason || x.summary);

  const priorFollowUps = matchedFollowUps.map((item) => ({
    date: item.dueOn || '',
    act: ACT_LABELS[item.actType] ?? item.actType ?? '',
    outcome: FOLLOWUP_OUTCOME_LABELS[item.outcome] ?? '',
    note: scrubFollowUpTextForAi(item.interventionNote || item.note || '', bannedTokens, 320),
  })).filter((x) => x.note || x.outcome);

  return {
    bannedTokens,
    historyCount: priorConsultations.length + priorFollowUps.length,
    patientHistory: {
      ageBand,
      sex,
      allergies: [...allergiesSet].slice(0, 4).join('; '),
      intolerances: [...intolerancesSet].slice(0, 3).join('; '),
      conditions: [...conditionsSet].slice(0, 8),
      medications: [...medsSet].slice(0, 12),
      labs: labsOut,
      vitals: vitalsOut,
      priorConsultations,
      priorFollowUps,
    },
  };
}

const UNVERIFIED_TRACE_MARKER_RE = /\[(?:NON VÉRIFIÉ — HORS TRACE|UNVERIFIED — NOT IN MCP TRACE)\]/gi;

function syncUnverifiedReviewBanner(bannerId, noteText, groundingValidation = null) {
  const banner = $(bannerId);
  if (!banner) return 0;
  const textMatches = String(noteText ?? '').match(UNVERIFIED_TRACE_MARKER_RE) || [];
  const metaCount = Number(groundingValidation?.unverifiedCount) || 0;
  const count = Math.max(textMatches.length, metaCount);
  if (count === 0) {
    banner.hidden = true;
    banner.textContent = '';
    return 0;
  }
  const en = isDashEn();
  banner.textContent = en
    ? `⚠️ ${count} unverified code/reference marker(s) ([UNVERIFIED — NOT IN MCP TRACE]) detected — manually verify against official OPQ/INESSS/RAMQ sources before sharing or exporting.`
    : `⚠️ ${count} code(s) ou référence(s) marqué(s) [NON VÉRIFIÉ — HORS TRACE] — vérifiez manuellement aux sources officielles (OPQ / INESSS / RAMQ) avant de remettre ou exporter.`;
  banner.hidden = false;
  return count;
}

function renderFollowUpAiRefs(refs = []) {
  const host = $('followup-act-ai-refs');
  if (!host) return;
  const list = Array.isArray(refs) ? refs.filter((r) => r && r.title) : [];
  if (!list.length) {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  const en = isDashEn();
  const nodes = [el('span', 'small muted', en ? 'Clinical references:' : 'Références :')];
  for (const ref of list.slice(0, 5)) {
    const label = ref.source ? `${ref.title} · ${ref.source}` : ref.title;
    if (ref.url && /^https?:\/\//i.test(ref.url)) {
      const a = document.createElement('a');
      a.className = 'followup-ai-ref-chip';
      a.href = ref.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = label;
      nodes.push(a);
    } else {
      nodes.push(el('span', 'followup-ai-ref-chip', label));
    }
  }
  host.replaceChildren(...nodes);
  host.hidden = false;
}

async function generateFollowUpSoapWithAi() {
  const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
  if (!fu) return;
  const en = isDashEn();
  const rawInput = ($('followup-act-raw-notes')?.value ?? '').trim();
  const existingSoap = ($('followup-act-note')?.value ?? '').trim();
  const origNote = String(fu.note ?? '').trim();
  if (!rawInput && !existingSoap && !origNote) {
    text('followup-act-ai-status', en
      ? 'Write brief intervention notes on the left first.'
      : 'Écrivez d’abord vos notes d’intervention à gauche.');
    $('followup-act-raw-notes')?.focus?.();
    return;
  }
  if (isAiDisabled()) {
    text('followup-act-ai-status', en
      ? 'AI is disabled in Settings.'
      : 'L’IA est désactivée dans Paramètres.');
    return;
  }

  const btn = $('followup-act-ai-soap-btn');
  const prevLabel = btn?.textContent || '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = en ? 'Generating…' : 'Génération…';
  }
  text('followup-act-ai-status', en
    ? 'Checking clinical protocols and generating SOAP…'
    : 'Consultation des protocoles cliniques et génération SOAP…');
  renderFollowUpAiRefs([]);

  try {
    const { bannedTokens, patientHistory } = collectDeidentifiedPatientHistoryForFollowUp(fu);
    const template = $('followup-act-template')?.value || 'soap';
    const actLabel = (en ? ACT_LABELS_EN[fu.actType] : ACT_LABELS[fu.actType]) ?? fu.actType ?? (en ? 'Clinical follow-up' : 'Suivi clinique');
    const outcomeLabel = (en ? FOLLOWUP_OUTCOME_LABELS_EN[actingFollowUpOutcome] : FOLLOWUP_OUTCOME_LABELS[actingFollowUpOutcome]) ?? actingFollowUpOutcome;
    const nextDueOn = $('followup-act-add-next')?.checked ? ($('followup-act-next-due')?.value ?? '').trim() : '';
    const safeRawNotes = scrubFollowUpTextForAi(rawInput || existingSoap, bannedTokens, 20_000);
    const safeOrigNote = scrubFollowUpTextForAi(origNote, bannedTokens, 4000);
    const safeExistingSoap = rawInput && existingSoap ? scrubFollowUpTextForAi(existingSoap, bannedTokens, 20_000) : '';

    const patientRef = formatNaturalPatientRefClient({
      sex: patientHistory?.sex,
      ageBand: patientHistory?.ageBand,
      en,
      includeAge: true,
    });
    const payload = {
      mode: 'followup-soap',
      locale: en ? 'en' : 'fr',
      template,
      patientRef,
      rawNotes: safeRawNotes,
      existingSoap: safeExistingSoap,
      followUp: {
        actType: fu.actType || 'suivi-clinique',
        actLabel,
        outcome: actingFollowUpOutcome,
        outcomeLabel,
        dueOn: fu.dueOn || dayKey(new Date()),
        origNote: safeOrigNote,
        nextDueOn,
      },
      patientHistory,
    };

    const directSystemPrompt = en
      ? `You are a Quebec clinical pharmacist documentation assistant (documentationOnly=true). Convert the pharmacist's raw follow-up notes, de-identified patient history, and \`dkgKnowledgeContext\` into a concise, actionable, structured ${template.toUpperCase()} note in English. Use natural \`patientRef\` wording (e.g., "Female patient (55–59 yrs)" or "Patient", NEVER bracketed "[Patient]") and never include direct identifiers. When \`dkgKnowledgeContext\` is provided, ground the assessment and concrete treatment/titration/monitoring plan (exact drug options, dosing/renal-hepatic adjustments, therapeutic targets, specific lab/follow-up intervals, interactions, red flags, and Bill 67 / RAMQ documentation criteria) in those Quebec clinical protocols as an editable draft for pharmacist validation, without naming internal tools or inventing absent patient measurements. Reply in strict JSON: { "soapNote": string }.`
      : `Tu es un assistant de documentation clinique pour pharmacien au Québec (documentationOnly=true). Transforme les notes brutes de suivi, l’historique dépersonnalisé et \`dkgKnowledgeContext\` en note clinique ${template.toUpperCase()} structurée, concrète et prête à copier-coller en français québécois. Utilise la formulation naturelle \`patientRef\` (ex. « Patiente (55–59 ans) » ou « Patient », JAMAIS « [Patient] » entre crochets) sans aucun identifiant direct. Lorsque \`dkgKnowledgeContext\` est fourni, appuie l’analyse et un PLAN DE TRAITEMENT / SUIVI CONCRET ET PRÉCIS (molécules, posologies, ajustements rénaux/hépatiques, cibles thérapeutiques, analyses/délais de surveillance, interactions, drapeaux rouges et critères Loi 67 / RAMQ) sur ces protocoles cliniques du Québec à titre d’ébauche modifiable par le pharmacien, sans mentionner d’outils internes ni inventer de mesures patient absentes. Réponds en JSON strict : { "soapNote": string }.`;

    let soapNote = '';
    let refs = [];
    let modelBadge = '';
    let groundingValidation = null;

    const selfCfg = getActiveSelfHostedConfig();
    const localByok = !selfCfg ? getActiveLocalByokConfig() : null;
    const cqlByok = (!selfCfg && !localByok) ? getActiveCqlByokConfig() : null;

    if (selfCfg || localByok || cqlByok) {
      const mcpKnowledge = await fetchMcpKnowledgeForByok({
        locale: en ? 'en' : 'fr',
        task: 'followup-soap',
        reason: [actLabel, safeOrigNote, safeRawNotes.slice(0, 500)].filter(Boolean).join(' · ').slice(0, 600),
        allergies: patientHistory.allergies,
        intolerances: patientHistory.intolerances,
        medications: (patientHistory.medications || []).join(', '),
        conditions: (patientHistory.conditions || []).join(', '),
        pharmacistClarification: safeRawNotes.slice(0, 1200),
        ageBand: patientHistory.ageBand,
        sex: patientHistory.sex,
      });
      const directPayload = {
        ...payload,
        ...(mcpKnowledge?.dkgKnowledgeContext ? { dkgKnowledgeContext: mcpKnowledge.dkgKnowledgeContext } : {}),
        ...(mcpKnowledge?.bill67Context ? { bill67Context: mcpKnowledge.bill67Context } : {}),
      };
      if (Array.isArray(mcpKnowledge?.references) && mcpKnowledge.references.length) {
        refs = mcpKnowledge.references;
      }
      if (selfCfg) {
        const res = await callSelfHostedOpenAi({
          config: selfCfg,
          systemInstruction: directSystemPrompt,
          promptText: JSON.stringify(directPayload),
          temperature: 0.15,
          maxTokens: 2800,
        });
        if (res?.ok) {
          soapNote = String(res.data?.soapNote || res.text || '').trim();
          modelBadge = `${selfCfg.model || 'Local'} · ${en ? 'Local server' : 'Serveur local'}`;
        }
      } else if (localByok) {
        const res = await callLocalByok({
          config: localByok,
          systemInstruction: directSystemPrompt,
          promptText: JSON.stringify(directPayload),
          temperature: 0.15,
          maxTokens: 2800,
          jsonMode: true,
        });
        if (res?.ok) {
          soapNote = coerceSoapDraftToStringClient(res.data?.soapNote ?? res.text ?? '').trim();
          modelBadge = `${localByok.localModel || 'Local'} · ${en ? 'Local AI' : 'IA locale'}`;
        }
      } else if (cqlByok) {
        const reasoningPref = getAiReasoning();
        const model = reasoningPref === 'high' ? CQL_BYOK_PINNED_MODELS[1] : CQL_BYOK_PINNED_MODELS[0];
        const res = await callCqlByok({
          config: cqlByok,
          task: 'followup-soap',
          systemInstruction: directSystemPrompt,
          promptText: JSON.stringify(directPayload),
          model,
          reasoningEffort: reasoningPref === 'low' ? 'off' : 'low',
          temperature: 0.15,
          maxTokens: 2800,
          jsonMode: true,
        });
        if (res?.sovereignUnavailable) showCql503Banner(res.message);
        else if (res?.ok) hideCql503Banner();
        if (res?.ok) {
          soapNote = coerceSoapDraftToStringClient(res.data?.soapNote ?? res.text ?? '').trim();
          modelBadge = `${res.model || model} · CQL Canada`;
        }
      }
    } else {
      if (isPharmasoinsHostedAiBlocked()) {
        text('followup-act-ai-status', hostedAiBlockedMessage());
        return;
      }
      // Scan only clinical free-text fields (exclude ISO schedule metadata dueOn/nextDueOn/date).
      const piiCheck = checkPublicModePiiGuard({
        rawNotes: safeRawNotes,
        existingSoap: safeExistingSoap,
        origNote: safeOrigNote,
        allergies: patientHistory.allergies,
        intolerances: patientHistory.intolerances,
        conditions: patientHistory.conditions,
        medications: patientHistory.medications,
        labs: patientHistory.labs,
        vitals: patientHistory.vitals,
        priorNotes: [
          ...patientHistory.priorConsultations.map((c) => `${c.reason} ${c.summary}`.trim()),
          ...patientHistory.priorFollowUps.map((f) => f.note),
        ],
      });
      if (!piiCheck.allowed) {
        text('followup-act-ai-status', piiCheck.message || (en ? 'Remove direct patient identifiers before using AI.' : 'Retirez les identifiants directs avant l’envoi à l’IA.'));
        return;
      }
      const resp = await fetchAiWithTimeout('/api/ai/assist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...getAiReasoningHeaders() },
        cache: 'no-store',
        body: JSON.stringify(payload),
      }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
      const reply = await resp.json().catch(() => null);
      if (reply?.soapNote) {
        soapNote = String(reply.soapNote).trim();
        refs = Array.isArray(reply.references) ? reply.references : [];
        groundingValidation = reply.groundingValidation ?? null;
        const modelName = reply.model || 'Digby-Dart-1';
        modelBadge = reply.source === 'protocol-local'
          ? (en ? 'Offline local draft (AI unavailable)' : 'Ébauche locale (IA indisponible)')
          : `${modelName} · CQL Canada`;
      }
    }

    if (!soapNote) {
      text('followup-act-ai-status', en
        ? 'AI unavailable right now — you can edit your note directly on the right.'
        : 'IA indisponible — vous pouvez rédiger directement à droite.');
      return;
    }

    soapNote = replaceBracketedPatientTokensClient(soapNote, {
      sex: patientHistory?.sex,
      ageBand: patientHistory?.ageBand,
      en,
    });
    const outArea = $('followup-act-note');
    if (outArea) {
      outArea.value = soapNote;
      outArea.focus?.({ preventScroll: true });
    }
    syncUnverifiedReviewBanner('followup-unverified-banner', soapNote, groundingValidation);
    renderFollowUpAiRefs(refs);
    text('followup-act-ai-status', modelBadge || (en ? 'SOAP generated' : 'SOAP généré'));
  } catch {
    text('followup-act-ai-status', en
      ? 'AI request timed out — local notes preserved.'
      : 'Délai dépassé — vos notes locales sont conservées.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevLabel || (en ? 'Generate SOAP (AI)' : 'Générer SOAP (IA)');
    }
  }
}

function syncFollowUpSaveButtonLabel() {
  const saveBtn = $('followup-act-save');
  if (!saveBtn) return;
  const en = isDashEn();
  const addNext = Boolean($('followup-act-add-next')?.checked);
  saveBtn.textContent = addNext
    ? (en ? 'Save & schedule follow-up' : 'Enregistrer & planifier le suivi')
    : (en ? 'Save' : 'Enregistrer');
}

function openFollowUpActionDialog(fu, { focusAddNext = false } = {}) {
  const dialog = $('followup-action-dialog');
  if (!dialog || !fu) return;
  actingFollowUpId = fu.id;
  const en = isDashEn();
  const fullName = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim();
  const titleLabel = fullName
    || (fu.patientRamq ? (typeof formatLiveRamq === 'function' ? formatLiveRamq(fu.patientRamq) : fu.patientRamq) : '')
    || (fu.rxNumber ? `Rx ${fu.rxNumber}` : (fu.rxRef ? `Réf. ${fu.rxRef}` : 'Suivi clinique'));
  text('followup-act-patient', titleLabel);
  const ramqDisp = fu.patientRamq && fullName
    ? `RAMQ ${typeof formatLiveRamq === 'function' ? formatLiveRamq(fu.patientRamq) : fu.patientRamq}`
    : '';
  const phoneDisp = fu.patientPhone
    ? `Tél. ${typeof formatLivePhone === 'function' ? formatLivePhone(fu.patientPhone) : fu.patientPhone}`
    : '';
  const metaParts = [
    ACT_LABELS[fu.actType] ?? fu.actType,
    fu.dueOn ? `Échéance ${fu.dueOn}` : null,
    ramqDisp || null,
    phoneDisp || null,
    fu.rxNumber ? `Rx ${fu.rxNumber}` : null,
    fu.rxRef ? `Réf. ${fu.rxRef}` : null,
  ].filter(Boolean);
  text('followup-act-meta', metaParts.join(' · '));
  const origNoteEl = $('followup-act-orig-note');
  if (origNoteEl) {
    origNoteEl.textContent = fu.note ? `Note prévue : ${fu.note}` : '';
    origNoteEl.hidden = !fu.note;
  }
  const openCaseBtn = $('followup-act-open-case');
  if (openCaseBtn) {
    openCaseBtn.textContent = fu.caseId
      ? (en ? 'Open linked file' : 'Ouvrir le dossier lié')
      : (en ? 'Open as consultation' : 'Ouvrir en consultation');
  }
  const fuAttachedHost = $('followup-attached-docs');
  if (fuAttachedHost) {
    fuAttachedHost.replaceChildren();
    fuAttachedHost.hidden = true;
  }
  void renderFollowUpAttachedDocs(fu);
  setFollowUpActionOutcome(fu.outcome || 'intervention');
  if ($('followup-act-raw-notes')) $('followup-act-raw-notes').value = '';
  if ($('followup-act-note')) $('followup-act-note').value = fu.interventionNote ?? '';
  syncUnverifiedReviewBanner('followup-unverified-banner', fu.interventionNote ?? '');
  const defaultTpl = $('ai-default-template-select')?.value || 'soap';
  if ($('followup-act-template')) $('followup-act-template').value = defaultTpl;
  text('followup-act-ai-status', '');
  renderFollowUpAiRefs([]);
  const histPill = $('followup-act-history-pill');
  if (histPill) {
    const { historyCount, patientHistory } = collectDeidentifiedPatientHistoryForFollowUp(fu);
    if (historyCount > 0) {
      histPill.hidden = false;
      histPill.textContent = en
        ? `History: ${historyCount} record${historyCount > 1 ? 's' : ''}`
        : `Historique : ${historyCount} dossier${historyCount > 1 ? 's' : ''}`;
      const tipParts = [
        patientHistory.ageBand || null,
        patientHistory.medications.length ? `${patientHistory.medications.length} méd.` : null,
        patientHistory.labs.length ? `${patientHistory.labs.length} labo(s)` : null,
        patientHistory.priorConsultations.length ? `${patientHistory.priorConsultations.length} consultation(s)` : null,
        patientHistory.priorFollowUps.length ? `${patientHistory.priorFollowUps.length} suivi(s)` : null,
      ].filter(Boolean);
      histPill.title = en
        ? `De-identified patient context sent to AI: ${tipParts.join(' · ')}`
        : `Contexte clinique dépersonnalisé inclus pour l’IA : ${tipParts.join(' · ')}`;
    } else {
      histPill.hidden = true;
      histPill.textContent = '';
    }
  }
  if ($('followup-act-initials')) $('followup-act-initials').value = fu.initials ?? '';
  const shouldOpenNext = Boolean(focusAddNext);
  if ($('followup-act-add-next')) $('followup-act-add-next').checked = shouldOpenNext;
  if ($('followup-act-next-box')) $('followup-act-next-box').hidden = !shouldOpenNext;
  syncFollowUpSaveButtonLabel();
  if ($('followup-act-next-due')) {
    const defaultDays = Number(fu.intervalDays) > 0 && Number(fu.intervalDays) <= 90 ? Number(fu.intervalDays) : 14;
    $('followup-act-next-due').value = addIsoDays(dayKey(new Date()), defaultDays);
  }
  if ($('followup-act-next-act')) {
    const actSel = $('followup-act-next-act');
    actSel.value = Object.hasOwn(ACT_LABELS, fu.actType) ? fu.actType : 'suivi-clinique';
  }
  if ($('followup-act-next-urgency')) {
    $('followup-act-next-urgency').value = URGENCY_LABELS[fu.urgency] ? fu.urgency : 'non-urgent';
  }
  if ($('followup-act-next-count')) $('followup-act-next-count').value = '1';
  if ($('followup-act-next-interval')) {
    $('followup-act-next-interval').value = String(Number(fu.intervalDays) > 0 ? Number(fu.intervalDays) : 14);
  }
  if ($('followup-act-next-note')) $('followup-act-next-note').value = '';
  if ($('followup-act-complete')) $('followup-act-complete').hidden = fu.status === 'completed';
  if ($('followup-act-reopen')) $('followup-act-reopen').hidden = fu.status === 'pending';
  if ($('followup-act-postpone')) $('followup-act-postpone').hidden = fu.status !== 'pending';
  if ($('followup-act-cancel')) $('followup-act-cancel').hidden = fu.status === 'cancelled';
  text('followup-act-message', '');
  showModal(dialog, true);
  if (shouldOpenNext) {
    $('followup-act-next-box')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    $('followup-act-next-due')?.focus?.({ preventScroll: true });
  } else {
    ($('followup-act-raw-notes') ?? $('followup-act-note'))?.focus?.({ preventScroll: true });
  }
}

async function promoteFollowUpToConsultation(fu) {
  if (!fu) return null;
  if (fu.caseId) {
    showModal($('followup-action-dialog'), false);
    panel('cases');
    await openCase(fu.caseId);
    return fu.caseId;
  }
  const actLabel = ACT_LABELS[fu.actType] ?? fu.actType ?? 'Suivi clinique';
  const noteDraft = ($('followup-act-note')?.value ?? '').trim() || fu.interventionNote || '';
  const reasonParts = [actLabel];
  if (fu.rxNumber) reasonParts.push(`Rx ${fu.rxNumber}`);
  if (fu.note) reasonParts.push(fu.note);
  const reply = await api('pharmacy-case-create', {
    fromFollowUpId: fu.id,
    ...(fu.patientFirstName ? { firstName: fu.patientFirstName } : {}),
    ...(fu.patientLastName ? { lastName: fu.patientLastName } : {}),
    ...(fu.patientPhone ? { phone: fu.patientPhone } : {}),
    ...(fu.patientRamq ? { ramq: fu.patientRamq } : {}),
    ...(fu.rxNumber ? { rxNumber: fu.rxNumber } : {}),
    ...(fu.rxRef ? { rxRef: fu.rxRef } : {}),
    urgency: URGENCY_LABELS[fu.urgency] ? fu.urgency : 'non-urgent',
    approach: 'phone',
    reason: reasonParts.join(' · ').slice(0, 900),
    ...(noteDraft ? { note: noteDraft } : {}),
  });
  if (!reply?.ok || !reply.id) {
    text('followup-act-message', 'Impossible d’ouvrir une consultation pour ce suivi (identifiant insuffisant).');
    return null;
  }
  actingFollowUpId = '';
  showModal($('followup-action-dialog'), false);
  await refreshAll();
  panel('cases');
  await openCase(reply.id);
  result('Consultation créée et liée au suivi.', true);
  return reply.id;
}

function renderQuickAiItems(items) {
  const host = $('quick-ai-items');
  if (!host) return;
  host.replaceChildren();
  for (const item of Array.isArray(items) ? items : []) {
    host.append(el('li', '', followUpItemLabel(item)));
  }
  host.hidden = !items?.length;
}

async function requestQuickAiFollowUpPlan(noteText) {
  if (isAiDisabled()) return localFollowUpPlanFromText(noteText);
  const selfHosted = getActiveSelfHostedConfig();
  if (selfHosted) {
    const result = await runSelfHostedAiJson('followup', { mode: 'followup', naturalRequest: noteText }, { maxTokens: 1536 });
    if (result.ok) {
      const items = normalizeFollowUpAiItems(normalizeSelfHostedReply(result, selectedCase));
      return items.length ? items : localFollowUpPlanFromText(noteText);
    }
    lastAiFailureMessage = result.message || '';
  }
  const localByok = !selfHosted ? getActiveLocalByokConfig() : null;
  if (localByok) {
    const result = await runLocalByokJson('followup', { mode: 'followup', naturalRequest: noteText }, { maxTokens: 1536 });
    if (result.ok) {
      const items = normalizeFollowUpAiItems(normalizeSelfHostedReply(result, selectedCase));
      return items.length ? items : localFollowUpPlanFromText(noteText);
    }
    lastAiFailureMessage = result.message || '';
    return localFollowUpPlanFromText(noteText);
  }
  const cqlByok = !selfHosted ? getActiveCqlByokConfig() : null;
  if (cqlByok) {
    const result = await runCqlByokJson('followup', { mode: 'followup', naturalRequest: noteText }, { maxTokens: 1536 });
    if (result.ok) {
      const items = normalizeFollowUpAiItems(normalizeSelfHostedReply(result, selectedCase));
      return items.length ? items : localFollowUpPlanFromText(noteText);
    }
    lastAiFailureMessage = result.message || '';
    return localFollowUpPlanFromText(noteText);
  }
  let reply = null;
  if (!selfHosted && !cqlByok && !isPharmasoinsHostedAiBlocked() && typeof fetch === 'function') {
    const piiSafeNote = redactPublicModePii(noteText);
    try {
      const resp = await fetchAiWithTimeout('/api/ai/assist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...getAiReasoningHeaders() },
        cache: 'no-store',
        body: JSON.stringify({ mode: 'followup', naturalRequest: piiSafeNote }),
      }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
      if (resp.ok) reply = await resp.json();
    } catch { /* offline fallback below */ }
  }
  const items = normalizeFollowUpAiItems(reply);
  return items.length ? items : localFollowUpPlanFromText(noteText);
}

async function createQuickFollowUpItems(items) {
  if (!Array.isArray(items) || !items.length) return false;
  const { firstName, lastName, phone, ramq } = quickFollowUpIdentity();
  const urgency = $('quick-urgency')?.value === 'urgent' ? 'urgent' : 'non-urgent';
  const rawTime = $('quick-time')?.value;
  for (const item of items) {
    const plannedCount = Math.min(12, Math.max(1, Number(item?.plannedCount) || 1));
    const intervalDays = Math.min(365, Math.max(1, Number(item?.intervalDays) || 14));
    const firstDueOn = addIsoDays(dayKey(new Date()), Math.max(0, Number(item?.firstDueInDays) || 0));
    const reply = await api('pharmacy-followup-create', {
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(phone ? { phone } : {}),
      ...(ramq ? { ramq } : {}),
      rxNumber: $('quick-rx')?.value.trim() || undefined,
      actType: item?.actType || 'suivi-clinique',
      urgency,
      firstDueOn,
      intervalDays,
      plannedCount,
      note: item?.note || $('quick-notes')?.value.trim() || undefined,
      appointmentAt: rawTime ? Number(rawTime) : null,
    });
    if (!reply?.ok) return false;
  }
  return true;
}

function askCompleteConsultation() {
  if (!selected || !selectedCase) return;
  if (selectedCase.status === 'done' || selectedCase.status === 'completed') return;
  const dialog = $('complete-confirm-dialog');
  if (!dialog) return;
  const en = dashLang() === 'en';
  text('complete-confirm-title', en ? 'Mark consultation completed?' : 'Terminer la consultation ?');
  text($('complete-confirm-body') ? 'complete-confirm-body' : 'complete-confirm-message', en
    ? 'The consultation will be marked as completed. You can always review it in history.'
    : 'La consultation sera marquée comme complétée. Vous pourrez toujours la consulter dans l’historique.');
  showModal(dialog, true);
  $('complete-confirm-ok')?.focus?.({ preventScroll: true });
}

async function completeSelectedConsultation() {
  if (!selected) return;
  const id = selected;
  await flushPendingClinicalSaves();
  if (selected !== id) return;
  const existingEval = selectedCase?.clinical?.evaluation ?? {};
  const existingInt = selectedCase?.clinical?.intervention ?? {};
  const assessment = $('eval-assessment')?.value ?? '';
  const patientSummary = $('intervention-patient-summary')?.value ?? '';
  const pharmInitials = $('eval-pharm-initials')?.value.trim() || null;
  const unsavedAssessment = assessment.trim() && assessment !== (existingEval.assessment ?? '');
  const unsavedSummary = patientSummary.trim() && patientSummary !== (existingInt.patientSummary ?? '');
  if (unsavedAssessment || unsavedSummary) {
    const frsConfirmed = $('eval-frs-confirm')
      ? Boolean($('eval-frs-confirm').checked)
      : (existingEval.frsModelAcknowledged === true);
    const treatedHtaVal = $('eval-treated-hta')
      ? Boolean($('eval-treated-hta').checked)
      : (typeof existingEval.treatedHta === 'boolean' ? existingEval.treatedHta : null);
    const clar = $('pharmacist-clarification')?.value ?? '';
    await clinicalFetch({
      evaluation: {
        treatedHta: treatedHtaVal,
        frsModelAcknowledged: frsConfirmed,
        template: activeEvalTemplate || null,
        assessment,
        pharmInitials,
      },
      intervention: {
        actType: $('intervention-act')?.value || 'consultation',
        summary: existingInt.summary ?? '',
        patientSummary,
      },
      ...(clar ? { pharmacistClarification: clar } : {}),
      workflowSteps: { pharmacist_eval: true, intervention: true },
    }, 'intervention-message', { quiet: true });
    if (selected !== id) return;
  }
  let reply = null;
  try {
    reply = await api('pharmacy-state', { id, status: 'done' });
  } catch {
    reply = null;
  }
  if (!reply?.ok) {
    result('Impossible de terminer cette consultation.', true);
    return;
  }
  if (selectedCase && selected === id) {
    selectedCase = { ...selectedCase, status: 'done', completedAt: Date.now(), updatedAt: Date.now() };
  }
  stopCaseTimer();
  showModal($('complete-confirm-dialog'), false);
  await refreshAll();
  renderPatientsPanel();
  if (selected === id) await openCase(id);
  result('Consultation terminée.', true);
}

function askDeleteConsultation() {
  if (!selected || !selectedCase) return;
  const dialog = $('delete-case-confirm-dialog');
  if (!dialog) return;
  const en = dashLang() === 'en';
  const linkedCount = (selectedCase.followUps ?? []).length;
  text('delete-case-confirm-title', en ? 'Permanently delete this consultation?' : 'Supprimer définitivement la consultation ?');
  text(
    'delete-case-confirm-body',
    en
      ? `This action cannot be undone. The consultation, notes, clinical data${linkedCount > 0 ? ` and ${linkedCount} linked follow-up(s)` : ' and linked follow-ups'} will be permanently deleted.`
      : `Cette action est irréversible. La consultation, ses notes, ses données cliniques${linkedCount > 0 ? ` et les ${linkedCount} suivi(s) lié(s)` : ' et les suivis liés'} seront supprimés définitivement.`,
  );
  if ($('delete-case-confirm-cancel')) $('delete-case-confirm-cancel').textContent = en ? 'Cancel' : 'Annuler';
  if ($('delete-case-confirm-ok')) $('delete-case-confirm-ok').textContent = en ? 'Delete permanently' : 'Supprimer définitivement';
  showModal(dialog, true);
  $('delete-case-confirm-cancel')?.focus?.({ preventScroll: true });
}

async function deleteSelectedConsultation() {
  if (!selected) return;
  const id = selected;
  const en = dashLang() === 'en';
  if (labSaveTimer) { globalThis.clearTimeout?.(labSaveTimer); labSaveTimer = null; }
  if (techCompTimer) { globalThis.clearTimeout?.(techCompTimer); techCompTimer = null; }
  if (bioSaveTimer) { globalThis.clearTimeout?.(bioSaveTimer); bioSaveTimer = null; }
  labsDirty = false;
  techCompDirty = false;
  bioDirty = false;

  const confirmBtn = $('delete-case-confirm-ok');
  if (confirmBtn) confirmBtn.disabled = true;
  let reply = null;
  try {
    reply = await api('pharmacy-case-delete', { id });
  } catch {
    reply = null;
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
  showModal($('delete-case-confirm-dialog'), false);
  if (!reply?.ok) {
    if (reply?.code === 'case-legal-hold') {
      return result(en ? 'This consultation is under a legal hold. Remove the hold before deleting.' : 'Ce dossier est sous gel légal (conservation obligatoire). Retirez le gel avant de le supprimer.', true);
    }
    return result(en ? 'Unable to delete this consultation.' : 'Impossible de supprimer cette consultation.', true);
  }
  caseTranslationCache.delete(caseTranslationKey(id, 'fr'));
  caseTranslationCache.delete(caseTranslationKey(id, 'en'));
  caseAnalysisCache.delete(id);
  allCases = allCases.filter((c) => c.id !== id);
  allFollowUps = allFollowUps.filter((f) => f.caseId !== id);
  if (knownCaseIds) knownCaseIds.delete(id);
  await closeCaseDetail();
  await refreshAll();
  renderPatientsPanel();
  result(en ? 'Consultation permanently deleted.' : 'Consultation supprimée définitivement.', true);
}

async function copyText(value, messageId, done) {
  if (!value) return text(messageId, 'Rien à copier.');
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(value);
    } else {
      const area = document.createElement('textarea');
      area.value = value;
      document.body?.append?.(area);
      area.select?.();
      document.execCommand?.('copy');
      area.remove?.();
    }
    text(messageId, done);
  } catch {
    text(messageId, 'Copie impossible.');
  }
}

const DASH_LANG_STORAGE_KEY = 'pharmasoins:lang';
const CASE_TRANSLATION_TEXT_KEYS = [
  'allergies', 'intolerances', 'onset', 'location', 'quality', 'associated', 'tried', 'other', 'product',
  'medsChangedDetails', 'otcNaturalDetails',
  'smokingAmount', 'vapingDetails', 'alcoholDetails', 'cannabisDetails', 'otherPharmacyDetails',
];

function normalizeDashLang(value) {
  return String(value ?? '').trim().toLowerCase() === 'en' ? 'en' : 'fr';
}

function dashLang() {
  try {
    const live = globalThis.window?.pharmasoinsSiteLang?.get?.() ?? globalThis.pharmasoinsSiteLang?.get?.();
    if (live === 'en' || live === 'fr') return live;
  } catch { /* storage blocked */ }
  try {
    const attr = globalThis.document?.documentElement?.dataset?.siteLang;
    if (attr === 'en' || attr === 'fr') return attr;
  } catch { /* ignore */ }
  try {
    const stored = globalThis.localStorage?.getItem(DASH_LANG_STORAGE_KEY);
    if (stored === 'en' || stored === 'fr') return stored;
  } catch { /* storage blocked */ }
  return 'fr';
}

function normalizeCaseLocale(value, fallback = 'fr') {
  const raw = String(value ?? '').trim().replace(/_/g, '-');
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (lower === 'fr' || lower.startsWith('fr-')) return 'fr';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh-hans' || lower.startsWith('zh-hans-')) return 'zh-Hans';
  if (lower === 'zh-hant' || lower.startsWith('zh-hant-')) return 'zh-Hant';
  const base = lower.split('-')[0];
  if (base === 'vi' || base === 'es' || base === 'el' || base === 'it') return base;
  return raw.slice(0, 24);
}

function caseSourceLocale(caseData) {
  const answers = caseData?.form?.answers ?? {};
  return normalizeCaseLocale(answers.locale || caseData?.form?.locale || caseData?.locale || 'fr');
}

function caseTranslationKey(caseId, lang) {
  return `${caseId}|${normalizeDashLang(lang)}`;
}

function renderCaseSummary(caseData, definition, lang, translated = null) {
  const host = $('case-answers');
  if (!host || !caseData) return;
  const locale = normalizeDashLang(lang);
  const identity = caseData.form?.identity ?? {};
  if (typeof renderPharmacistSummary === 'function') {
    renderPharmacistSummary(host, caseData.form ?? {}, definition ?? {}, {
      caseCode: caseData.caseCode,
      age: ageOf(identity.dateOfBirth),
      locale,
      ...(translated ? { translated } : {}),
    });
  } else if (typeof renderAnswers === 'function') {
    renderAnswers(host, caseData.form ?? {}, definition ?? {}, { locale });
  }
}

function renderCaseAddenda(caseData, lang) {
  const locale = normalizeDashLang(lang);
  const addenda = Array.isArray(caseData?.addenda) ? caseData.addenda : [];
  const host = $('case-addenda');
  if (host && typeof renderAddenda === 'function') {
    renderAddenda(host, addenda, locale, locale === 'en' ? 'Added' : 'Ajout du');
  }
  if ($('case-addenda-block')) $('case-addenda-block').hidden = !addenda.length;
}

function buildCaseTranslationPayload(caseData, sourceLocale, targetLocale) {
  const answers = caseData?.form?.answers ?? {};
  const identity = caseData?.form?.identity ?? {};
  const complements = caseData?.clinical?.techComplements ?? {};
  const pick = (value) => (typeof value === 'string' ? scrubClientCaseText(value.trim(), identity) : '');
  const dynamicQa = (Array.isArray(answers.dynamicQa) ? answers.dynamicQa : [])
    .map((qa, index) => {
      if (!qa || typeof qa !== 'object') return null;
      const question = pick(qa.question);
      const answer = pick(qa.answer);
      if (!question && !answer) return null;
      return { id: qa.id ?? `dynamic-${index}`, question, answer };
    })
    .filter(Boolean);
  const sourceTexts = {
    allergies: complements.allergies || identity.allergies,
    intolerances: complements.intolerances || identity.intolerances,
    onset: answers.onset,
    location: answers.location,
    quality: answers.quality,
    associated: answers.associated,
    tried: answers.tried,
    other: answers.other,
    product: answers.product,
    medsChangedDetails: answers.medsChangedDetails,
    otcNaturalDetails: answers.otcNaturalDetails,
    smokingAmount: complements.smokingAmount || answers.smokingAmount,
    vapingDetails: complements.vapingDetails || answers.vapingDetails,
    alcoholDetails: complements.alcoholDetails || answers.alcoholDetails,
    cannabisDetails: complements.cannabisDetails || answers.cannabisDetails,
    otherPharmacyDetails: complements.otherPharmacyDetails || answers.otherPharmacyDetails,
  };
  const clinicalTexts = {};
  for (const key of CASE_TRANSLATION_TEXT_KEYS) {
    const value = pick(sourceTexts[key]);
    if (value) clinicalTexts[key] = value;
  }
  return {
    mode: 'translate-summary',
    includeSubjectiveSummary: true,
    sourceLocale: normalizeCaseLocale(sourceLocale ?? caseSourceLocale(caseData)),
    targetLocale: normalizeDashLang(targetLocale),
    motif: pick(answers.reason),
    dynamicQa,
    clinicalTexts,
  };
}

function normalizeCaseTranslation(response, payload) {
  if (!response || typeof response !== 'object' || response.ok === false) return null;
  const candidate = [response.translation, response.translated, response.result, response].find((value) => (
    value && typeof value === 'object' && !Array.isArray(value)
      && (value.clinicalTexts || value.dynamicQa || typeof value.motif === 'string' || typeof value.subjectiveSummary === 'string')
  ));
  if (!candidate) return null;

  const rawTexts = candidate.clinicalTexts;
  const clinicalTexts = {};
  if (rawTexts && typeof rawTexts === 'object' && !Array.isArray(rawTexts)) {
    for (const key of CASE_TRANSLATION_TEXT_KEYS) {
      const value = rawTexts[key];
      if (typeof value === 'string' && value.trim()) clinicalTexts[key] = value;
    }
  } else if (Array.isArray(rawTexts)) {
    rawTexts.slice(0, CASE_TRANSLATION_TEXT_KEYS.length).forEach((value, index) => {
      if (typeof value === 'string' && value.trim()) clinicalTexts[CASE_TRANSLATION_TEXT_KEYS[index]] = value;
    });
  }

  const sourceQa = Array.isArray(payload?.dynamicQa) ? payload.dynamicQa : [];
  const dynamicQa = Array.isArray(candidate.dynamicQa)
    ? candidate.dynamicQa.map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const fallback = sourceQa[index] ?? {};
      const question = typeof item.question === 'string' ? item.question : '';
      const answer = typeof item.answer === 'string' ? item.answer : '';
      if (!question && !answer) return null;
      return { id: item.id ?? fallback.id ?? `dynamic-${index}`, question, answer };
    }).filter(Boolean)
    : [];
  const motif = typeof candidate.motif === 'string' ? candidate.motif : '';
  const subjectiveSummary = typeof candidate.subjectiveSummary === 'string' ? candidate.subjectiveSummary.trim() : '';

  if (!subjectiveSummary && !motif && !dynamicQa.length && !Object.keys(clinicalTexts).length) return null;
  return {
    sourceLocale: normalizeCaseLocale(candidate.sourceLocale ?? payload?.sourceLocale ?? ''),
    targetLocale: normalizeDashLang(candidate.targetLocale ?? payload?.targetLocale),
    motif,
    subjectiveSummary,
    dynamicQa,
    clinicalTexts,
  };
}

const TRANSLATION_SOURCE_LABELS = {
  vi: 'Vietnamien',
  en: 'Anglais',
  fr: 'Français',
  es: 'Espagnol',
  el: 'Grec',
  it: 'Italien',
  'zh-Hans': 'Chinois simplifié',
  'zh-Hant': 'Chinois traditionnel',
  ar: 'Arabe',
};

function translationLanguageLabel(locale) {
  return TRANSLATION_SOURCE_LABELS[locale] || String(locale || 'patient').toUpperCase();
}

async function fetchCaseTranslation(payload, signal = activeCaseAbortController?.signal) {
  if (isAiDisabled()) return null;
  const selfHosted = getActiveSelfHostedConfig();
  if (selfHosted) {
    const result = await runSelfHostedAiJson('translate', payload ?? {}, { signal, maxTokens: 2048 });
    if (!result.ok) {
      lastAiFailureMessage = result.message || '';
      return null;
    }
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    return normalizeCaseTranslation({
      sourceLocale: payload?.sourceLocale,
      targetLocale: payload?.targetLocale,
      motif: typeof data.translatedMotif === 'string' ? data.translatedMotif : '',
      subjectiveSummary: typeof data.subjectiveSummary === 'string' ? data.subjectiveSummary : '',
      dynamicQa: data.translatedDynamicQa,
      clinicalTexts: data.translatedTexts,
    }, payload);
  }
  const localByok = getActiveLocalByokConfig();
  if (localByok) {
    const result = await runLocalByokJson('translate', payload ?? {}, { signal, maxTokens: 2048 });
    if (!result.ok) {
      lastAiFailureMessage = result.message || '';
      return null;
    }
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    return normalizeCaseTranslation({
      sourceLocale: payload?.sourceLocale,
      targetLocale: payload?.targetLocale,
      motif: typeof data.translatedMotif === 'string' ? data.translatedMotif : '',
      subjectiveSummary: typeof data.subjectiveSummary === 'string' ? data.subjectiveSummary : '',
      dynamicQa: data.translatedDynamicQa,
      clinicalTexts: data.translatedTexts,
    }, payload);
  }
  const cqlByok = getActiveCqlByokConfig();
  if (cqlByok) {
    const result = await runCqlByokJson('translate', payload ?? {}, { signal, maxTokens: 2048 });
    if (!result.ok) {
      lastAiFailureMessage = result.message || '';
      return null;
    }
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    return normalizeCaseTranslation({
      sourceLocale: payload?.sourceLocale,
      targetLocale: payload?.targetLocale,
      motif: typeof data.translatedMotif === 'string' ? data.translatedMotif : '',
      subjectiveSummary: typeof data.subjectiveSummary === 'string' ? data.subjectiveSummary : '',
      dynamicQa: data.translatedDynamicQa,
      clinicalTexts: data.translatedTexts,
    }, payload);
  }
  if (isPharmasoinsHostedAiBlocked()) {
    lastAiFailureMessage = hostedAiBlockedMessage();
    return null;
  }
  const piiCheck = checkPublicModePiiGuard(payload, { quiet: true });
  if (!piiCheck.allowed) return null;
  let response = null;
  const reasoningHeaders = getAiReasoningHeaders();
  try {
    if (typeof fetch === 'function') {
      const reply = await fetchAiWithTimeout('/api/ai/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...reasoningHeaders },
        cache: 'no-store',
        ...(signal ? { signal } : {}),
        body: JSON.stringify(payload),
      }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
      if (reply?.ok) response = await reply.json();
      else {
        const errorPayload = await readAiErrorPayload(reply);
        const outage = aiCanadaFailureMessage(reply?.status, errorPayload);
        if (outage) lastAiFailureMessage = outage;
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') return null;
    response = null;
  }
  if ((!response || response.ok === false) && typeof handoffFetch === 'function' && !signal?.aborted) {
    try { response = await handoffFetch('ai-translate', payload, { headers: reasoningHeaders, ...(signal ? { signal } : {}) }); } catch { response = null; }
  }
  return normalizeCaseTranslation(response, payload);
}

// Async, zero-PII translation of the immutable clinical summary only. Identifiers, photos and
// addenda are never part of the payload; the caller re-renders only if the case and language still match.
async function ensureCaseTranslation(caseId = selected, lang = dashLang(), openSeq = caseOpenSeq) {
  const targetLang = normalizeDashLang(lang);
  if (!caseId || selected !== caseId || openSeq !== caseOpenSeq || !selectedCase || !selectedCaseDefinition) return null;
  const sourceLocale = caseSourceLocale(selectedCase);
  const payload = buildCaseTranslationPayload(selectedCase, sourceLocale, targetLang);
  const hasClinicalContent = Boolean(payload.motif || payload.dynamicQa.length || Object.keys(payload.clinicalTexts).length);
  if (!hasClinicalContent) return null;

  const key = caseTranslationKey(caseId, targetLang);
  let translation = caseTranslationCache.get(key) ?? null;
  if (!translation) {
    const banner = $('case-translation-banner');
    const targetName = targetLang === 'en' ? 'Anglais' : 'Français';
    if (banner) {
      text('case-translation-banner-text', sourceLocale === targetLang
        ? 'Synthèse du questionnaire en cours…'
        : `Traduction et synthèse du formulaire (${translationLanguageLabel(sourceLocale)} → ${targetName}) en cours…`);
      banner.hidden = false;
    }
    try {
      let pending = caseTranslationInflight.get(key);
      if (!pending) {
        const signal = activeCaseAbortController?.signal;
        pending = fetchCaseTranslation(payload, signal)
          .then((result) => {
            if (result) caseTranslationCache.set(key, result);
            return result;
          })
          .catch(() => null);
        caseTranslationInflight.set(key, pending);
        pending.finally(() => {
          if (caseTranslationInflight.get(key) === pending) caseTranslationInflight.delete(key);
        });
      }
      translation = await pending;
    } finally {
      if (selected === caseId && openSeq === caseOpenSeq && $('case-translation-banner')) {
        $('case-translation-banner').hidden = true;
        text('case-translation-banner-text', '');
      }
    }
  }
  if (!translation) return null;
  if (selected !== caseId || openSeq !== caseOpenSeq || dashLang() !== targetLang || !selectedCase || !selectedCaseDefinition) return translation;
  renderCaseSummary(selectedCase, selectedCaseDefinition, targetLang, translation);
  renderCaseAddenda(selectedCase, targetLang);
  renderTechComplements(selectedCase);
  syncTechComplementsDetails(selectedCase, {
    syncOpen: !($('tech-complements-details')?.contains?.(document.activeElement)),
  });
  renderTechValidationAlerts(selectedCase);
  return translation;
}

const PASSWORDLESS_REMINDER_DISMISSED_PREFIX = 'pharmasoins:passwordless-reminder-dismissed:v1:';
let passwordlessReminderSessionDismissedKey = null;

function passwordlessReminderVaultKey(meta = activeVault?.meta) {
  return String(meta?.vaultId ?? '').trim() || 'default';
}

function isPasswordlessReminderDismissed(meta = activeVault?.meta) {
  try {
    return safeStorage('localStorage')?.getItem(`${PASSWORDLESS_REMINDER_DISMISSED_PREFIX}${passwordlessReminderVaultKey(meta)}`) === '1';
  } catch {
    return false;
  }
}

function setPasswordlessReminderDismissed(meta = activeVault?.meta, dismissed = true) {
  const key = `${PASSWORDLESS_REMINDER_DISMISSED_PREFIX}${passwordlessReminderVaultKey(meta)}`;
  try {
    const store = safeStorage('localStorage');
    if (!store) return;
    if (dismissed) store.setItem(key, '1');
    else store.removeItem(key);
  } catch { /* storage blocked */ }
}

function syncPasswordlessReminder() {
  const passwordlessVault = Boolean(activeVault && (activeVault.crypto?.isVaultPasswordless?.(activeVault.meta) ?? activeVault.meta?.accessMode === 'direct'));
  const vaultKey = passwordlessReminderVaultKey(activeVault?.meta);
  const dismissed = passwordlessReminderSessionDismissedKey === vaultKey || isPasswordlessReminderDismissed(activeVault?.meta);
  if (!$('vault-passwordless-reminder')) return;
  $('vault-passwordless-reminder').hidden = !passwordlessVault || dismissed;
  const en = dashLang() === 'en';
  if (passwordlessVault && $('vault-passwordless-reminder-text')) {
    $('vault-passwordless-reminder-text').textContent = en
      ? 'This folder opens without a team password. Add a team password in Settings → Shared folder & backups to protect backups and any shared or synced folder.'
      : 'Ce dossier s’ouvre sans mot de passe d’équipe. Ajoutez un mot de passe d’équipe dans Paramètres → Dossier & sauvegardes pour protéger les sauvegardes et tout dossier partagé ou synchronisé.';
  }
  if ($('vault-passwordless-reminder-never')) {
    $('vault-passwordless-reminder-never').textContent = en ? 'Don’t show again' : 'Ne plus afficher';
  }
  if ($('vault-passwordless-reminder-dismiss')) {
    $('vault-passwordless-reminder-dismiss').textContent = en ? 'Dismiss' : 'Fermer';
  }
}

function handleDashboardLangChange(event) {
  const lang = normalizeDashLang(event?.detail?.lang ?? dashLang());
  syncPasswordlessReminder();
  updateCasesBadge();
  updateChatBadge();
  globalThis.queueMicrotask?.(updateChatBadge);
  syncIncomingAlertsUi();
  if (currentPharmacy) populatePharmacyProfile(currentPharmacy);
  if (activeVault) updateVaultSyncUi(lastVaultSyncStatus);
  renderMonth();
  renderSchedule();
  if (!$('schedule-range-popover')?.hidden) renderScheduleRangePopover();
  populateSlotSelect('quick-time', $('quick-date')?.value || selectedDay, selectedSlotStartsAt);
  renderOpeningHours();
  listCases();
  renderHistory();
  renderSettingsStats();
  renderPatientsPanel();
  syncAiSettingsUi(lastPublicAiStatus);
  renderArt77MandateUi();
  updateDirectLinkUi();
  syncWorkspaceModeBadge();
  syncActiveStaffTopbar();
  text('production-setup-status', '');
  setStatusTone('production-setup-status', '');
  if (activeVault && !activeVault.locked) {
    void renderVaultBackupUi();
    void renderRemoteVaultUi();
  }
  if ($('patient-qr-dialog')?.open) applyPatientQrFormat(patientQrFormat);
  if ($('toolbox-dialog')?.open) {
    renderToolboxAuthorities();
    renderToolboxQuickTopics();
    renderToolboxCategories();
    renderToolboxResults();
  }
  if ($('settings-qr-studio')?.children?.length) void renderSettingsQrStudio();
  if (!selected || !selectedCase) return;
  const caseId = selected;
  text('case-approach-label', [
    approachFormLabel(selectedCase.approach),
    caseStatusText(selectedCase.status),
    compactWhen(selectedCase.updatedAt ?? selectedCase.createdAt),
    selectedCase.caseCode,
  ].filter(Boolean).join(' · '));
  updateDetailUrgencyBadge(selectedCase.urgency ?? 'non-urgent', selectedCase.status === 'done');
  renderCaseWorkflow(selectedCase);
  renderFollowUps(selectedCase.followUps ?? []);
  renderPatientHistory(selectedCase);
  void (async () => {
    try {
      const reply = await api(`config?lang=${lang}`);
      if (selected !== caseId || dashLang() !== lang) return;
      if (reply?.ok && reply.definition) selectedCaseDefinition = reply.definition;
    } catch { /* keep the previous definition */ }
    if (selected !== caseId || dashLang() !== lang || !selectedCase || !selectedCaseDefinition) return;
    const translated = caseTranslationCache.get(caseTranslationKey(caseId, lang)) ?? null;
    renderCaseSummary(selectedCase, selectedCaseDefinition, lang, translated);
    renderCaseAddenda(selectedCase, lang);
    void ensureCaseTranslation(caseId, lang);
  })();
}

function syncCaseRefuseButton() {
  const button = $('case-refuse-btn');
  if (!button) return;
  button.hidden = !selected || !selectedCase || selectedCase.status === 'refused';
}

function syncCaseCompleteButton(reply = selectedCase) {
  const bar = $('case-complete-bar');
  const button = $('case-complete-btn');
  if (!bar || !button) return;
  const en = isDashEn();
  button.textContent = en ? 'Complete consultation' : 'Terminer la consultation';
  const ready = Boolean(
    selected
    && reply
    && !TERMINAL_CASE_STATUSES.has(reply.status)
    && ((reply.followUps ?? []).some((f) => f.status !== 'cancelled')
      || reply.clinical?.noFollowUpRequired === true
      || reply.workflowSteps?.follow_up === true),
  );
  bar.hidden = !ready;
}

const CASES_LIST_COLLAPSED_KEY = 'ps_cases_list_collapsed_v1';
let casesListCollapsed = (() => {
  try {
    return globalThis.localStorage?.getItem(CASES_LIST_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
})();

function syncCasesFilterBadgeUi() {
  const groupVal = $('case-group')?.value || 'open';
  const urgVal = $('case-urgency-filter')?.value || 'all';
  const sortVal = $('case-sort')?.value || 'urgency';
  const hasCustom = groupVal !== 'open' || urgVal !== 'all' || sortVal !== 'urgency';
  const dot = $('case-filter-active-dot');
  if (dot) dot.hidden = !hasCustom;
  const resetBtn = $('case-filter-reset-btn');
  if (resetBtn) resetBtn.hidden = !hasCustom;
  const toggleBtn = $('case-filter-toggle-btn');
  if (toggleBtn) toggleBtn.dataset.hasActiveFilters = hasCustom ? 'true' : 'false';
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-group]') ?? []) {
    btn.setAttribute('aria-pressed', String(btn.dataset.caseGroup === groupVal));
  }
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-urgency]') ?? []) {
    btn.setAttribute('aria-pressed', String(btn.dataset.caseUrgency === urgVal));
  }
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-sort]') ?? []) {
    btn.setAttribute('aria-pressed', String(btn.dataset.caseSort === sortVal));
  }
}

function setCasesFilterPopoverOpen(open) {
  const pop = $('case-filter-popover');
  const btn = $('case-filter-toggle-btn');
  const next = Boolean(open);
  if (pop) pop.hidden = !next;
  if (btn) btn.setAttribute('aria-expanded', String(next));
}

function syncCasesListCollapsedUi() {
  const panelEl = $('cases-panel');
  const expandBtn = $('case-list-toggle-btn');
  const collapseBtn = $('case-list-collapse-btn');
  const hasOpenCase = Boolean(selected && !$('case-detail')?.hidden);
  const collapsed = Boolean(casesListCollapsed && hasOpenCase);
  panelEl?.classList?.toggle('is-list-collapsed', collapsed);
  const en = isDashEn();
  const hideLabel = en ? 'Hide list' : 'Masquer la liste';
  const showLabel = en ? 'Show list' : 'Afficher la liste';
  if (collapseBtn) {
    collapseBtn.hidden = !hasOpenCase || collapsed;
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.setAttribute('aria-label', hideLabel);
    collapseBtn.title = hideLabel;
  }
  if (expandBtn) {
    expandBtn.hidden = !hasOpenCase || !collapsed;
    expandBtn.setAttribute('aria-expanded', String(!collapsed));
    expandBtn.setAttribute('aria-label', showLabel);
    expandBtn.title = showLabel;
  }
  const filterBtn = $('case-filter-toggle-btn');
  if (filterBtn) {
    const filterLabel = en ? 'Filter and sort' : 'Filtrer et trier';
    filterBtn.setAttribute('aria-label', filterLabel);
    filterBtn.title = filterLabel;
  }
  if (collapsed) setCasesFilterPopoverOpen(false);
}

function setCasesListCollapsed(collapsed, { persist = true } = {}) {
  casesListCollapsed = Boolean(collapsed);
  if (persist) {
    try { globalThis.localStorage?.setItem(CASES_LIST_COLLAPSED_KEY, casesListCollapsed ? '1' : '0'); } catch { /* ignore */ }
  }
  syncCasesListCollapsedUi();
}

function toggleCasesListCollapsed() {
  setCasesListCollapsed(!casesListCollapsed, { persist: true });
}

function setCaseDetailMinimized(minimized) {
  const detail = $('case-detail');
  const identity = $('case-detail-identity');
  const icon = $('case-detail-collapse-icon');
  if (detail) detail.classList?.toggle('is-minimized', Boolean(minimized));
  if (identity) identity.setAttribute('aria-expanded', String(!minimized));
  if (icon) icon.textContent = minimized ? '▸' : '▾';
}

function toggleCaseDetailMinimized() {
  const detail = $('case-detail');
  if (!detail) return;
  setCaseDetailMinimized(!detail.classList?.contains('is-minimized'));
}

const TERMINAL_CASE_STATUSES = new Set(['done', 'completed', 'cancelled', 'refused', 'unreachable']);

function formatCaseElapsed(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}j ${pad(hours)}:${pad(minutes)}`;
  if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

function stopCaseTimer() {
  if (caseTimerHandle !== null) {
    globalThis.clearInterval?.(caseTimerHandle);
    caseTimerHandle = null;
  }
}

function renderCaseElapsed(reply, active) {
  const badge = $('case-elapsed-timer');
  if (!badge) return;
  const start = new Date(reply?.createdAt ?? 0).getTime();
  if (!Number.isFinite(start) || start <= 0) {
    badge.textContent = '00:00';
    badge.dataset.stopped = 'true';
    return;
  }
  const endRaw = active
    ? Date.now()
    : new Date(reply?.completedAt ?? reply?.clinical?.completedAt ?? reply?.updatedAt ?? Date.now()).getTime();
  const end = Number.isFinite(endRaw) ? endRaw : Date.now();
  badge.textContent = formatCaseElapsed(end - start);
  badge.dataset.stopped = String(!active);
}

function startCaseTimer(reply = selectedCase) {
  stopCaseTimer();
  const badge = $('case-elapsed-timer');
  if (!badge) return;
  if (!reply?.createdAt) {
    badge.textContent = '00:00';
    badge.dataset.stopped = 'true';
    return;
  }
  const active = !TERMINAL_CASE_STATUSES.has(reply.status);
  renderCaseElapsed(reply, active);
  if (!active) return;
  caseTimerHandle = globalThis.setInterval?.(() => renderCaseElapsed(reply, true), 1000) ?? null;
}

let aiPanelLoadingTimer = null;
let aiPanelLoadingStartedAt = 0;

function stopAiPanelLoading() {
  if (aiPanelLoadingTimer) {
    globalThis.clearInterval?.(aiPanelLoadingTimer);
    aiPanelLoadingTimer = null;
  }
  aiPanelLoadingStartedAt = 0;
  if ($('ai-analysis-loading')) $('ai-analysis-loading').hidden = true;
}

function startAiPanelLoading() {
  stopAiPanelLoading();
  const host = $('ai-analysis-loading');
  if (!host) return;
  aiPanelLoadingStartedAt = Date.now();
  const update = () => {
    const secs = Math.max(0, Math.floor((Date.now() - aiPanelLoadingStartedAt) / 1000));
    const step = secs < 1.2
      ? 'Minimisation locale des identifiants…'
      : secs < 2.8
        ? 'Consultation des protocoles cliniques du Québec…'
        : 'Synthèse clinique en cours (CQL Canada)…';
    text('ai-loading-step', step);
    text('ai-loading-timer', `${secs} s`);
  };
  update();
  host.hidden = false;
  aiPanelLoadingTimer = globalThis.setInterval?.(update, 500) ?? null;
}

function startInlineAiSpinner(statusId, baseLabel) {
  const elNode = $(statusId);
  const startedAt = Date.now();
  elNode?.classList?.add('is-ai-loading');
  const tick = () => {
    const secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    text(statusId, secs > 0 ? `${baseLabel} (${secs} s)` : baseLabel);
  };
  tick();
  const timer = globalThis.setInterval?.(tick, 1000) ?? null;
  return () => {
    if (timer) globalThis.clearInterval?.(timer);
    elNode?.classList?.remove('is-ai-loading');
  };
}

function abortActiveCaseRequests() {
  stopAiPanelLoading();
  if (activeCaseAbortController) {
    try { activeCaseAbortController.abort(); } catch { /* ignore */ }
    activeCaseAbortController = null;
  }
}

function resetCaseAiAndTransientUi({ clearCaptures = true } = {}) {
  currentAiRequestSeq += 1;
  abortActiveCaseRequests();
  currentAiAnalysis = null;
  currentAiCaseId = '';
  pendingAiFollowUpItems = [];
  followupAiEditDirty = false;

  if ($('case-translation-banner')) $('case-translation-banner').hidden = true;
  text('case-translation-banner-text', '');

  if ($('ai-decision-card')) $('ai-decision-card').hidden = true;
  if ($('ai-source-badge')) {
    $('ai-source-badge').textContent = '';
    $('ai-source-badge').hidden = true;
  }
  text('ai-decision-headline', '');
  text('ai-decision-rationale', '');
  text('ai-panel-status', '');
  if ($('ai-redflags-box')) $('ai-redflags-box').hidden = true;
  $('ai-redflags-list')?.replaceChildren?.();
  if ($('ai-attention-box')) $('ai-attention-box').hidden = true;
  $('ai-attention-list')?.replaceChildren?.();
  if ($('ai-scores-box')) {
    $('ai-scores-box').replaceChildren?.();
    $('ai-scores-box').hidden = true;
  }

  currentClaimabilityDetail = null;
  showModal($('claimability-detail-dialog'), false);
  if ($('ai-claimability-box')) {
    $('ai-claimability-box').hidden = true;
    delete $('ai-claimability-box').dataset.claimStatus;
  }
  if ($('ai-claimability-status-pill')) {
    $('ai-claimability-status-pill').textContent = '';
    delete $('ai-claimability-status-pill').dataset.claimStatus;
  }
  if ($('ai-claimability-law-pill')) {
    $('ai-claimability-law-pill').textContent = '';
    $('ai-claimability-law-pill').hidden = true;
  }
  text('ai-claimability-rule', '');
  text('ai-claimability-rationale', '');

  $('ai-references-list')?.replaceChildren?.();
  if ($('ai-references-empty')) $('ai-references-empty').hidden = false;

  if ($('calc-scores-wrap')) $('calc-scores-wrap').hidden = true;
  $('calc-scores-grid')?.replaceChildren?.();
  $('calc-frs-controls')?.remove?.();

  if ($('followup-ai-box')) $('followup-ai-box').hidden = false;
  text('followup-ai-rationale', '');
  $('followup-ai-items')?.replaceChildren?.();
  if ($('followup-ai-items')) $('followup-ai-items').hidden = true;
  if ($('followup-ai-edit-wrap')) $('followup-ai-edit-wrap').hidden = true;
  if ($('followup-ai-edit-input')) $('followup-ai-edit-input').value = '';
  if ($('followup-ai-edit-btn')) $('followup-ai-edit-btn').setAttribute('aria-expanded', 'false');
  if ($('followup-ai-apply-btn')) {
    $('followup-ai-apply-btn').hidden = false;
    $('followup-ai-apply-btn').disabled = false;
  }

  if ($('patient-summary-sync-badge')) {
    $('patient-summary-sync-badge').hidden = true;
    $('patient-summary-sync-badge').textContent = '';
    delete $('patient-summary-sync-badge').dataset.syncState;
  }

  if ($('case-note-input')) $('case-note-input').value = '';
  text('tech-ingest-status', '');
  for (const id of ['vital-sbp', 'vital-dbp', 'vital-pulse', 'vital-glycemia', 'vital-note']) {
    if ($(id)) $(id).value = '';
  }
  if ($('case-fu-note')) $('case-fu-note').value = '';
  if ($('case-fu-date')) $('case-fu-date').value = '';
  if ($('case-fu-interval')) $('case-fu-interval').value = '14';
  if ($('case-fu-count')) $('case-fu-count').value = '1';
  if ($('case-fu-act')) $('case-fu-act').value = 'suivi-clinique';
  if ($('case-fu-manual-details')) $('case-fu-manual-details').open = false;
  text('ai-brief-preview', '');
  text('ai-preview-copy-status', '');

  for (const btnId of [
    'pharmacist-reanalyze-btn', 'eval-ai-generate-btn',
    'intervention-ai-draft-btn', 'followup-ai-apply-btn',
  ]) {
    if ($(btnId)) $(btnId).disabled = false;
  }
  if (clearCaptures) {
    clearCaptureImages('pharm');
  }
  resetCaptureInfoPanel();
}

function syncPatientSummaryBadge(reply = selectedCase) {
  const badge = $('patient-summary-sync-badge');
  if (!badge) return;
  if (!reply) {
    badge.hidden = true;
    badge.textContent = '';
    delete badge.dataset.syncState;
    return;
  }
  const savedText = String(reply.clinical?.intervention?.patientSummary ?? '').trim();
  const draftText = String($('intervention-patient-summary')?.value ?? '').trim();
  const canTrack = Boolean(reply.hasPublicStatus || reply.publicStatus?.key);
  if (!draftText && !savedText) {
    badge.hidden = true;
    badge.textContent = '';
    delete badge.dataset.syncState;
    return;
  }
  if (draftText && draftText !== savedText) {
    badge.dataset.syncState = 'pending';
    badge.textContent = 'Modifications non enregistrées — cliquez sur « Enregistrer » pour les publier sur le code QR / le suivi du patient.';
  } else if (savedText) {
    badge.dataset.syncState = canTrack ? 'published' : 'saved';
    badge.textContent = canTrack
      ? 'Associé et synchronisé sur la page QR / suivi du patient.'
      : 'Enregistré au dossier (disponible sur la remise / suivi en ligne).';
  }
  badge.hidden = false;
}

function applyMergedFollowUpSuggestion(suggestion, caseId = selected) {
  if (!caseId || selected !== caseId || !suggestion || typeof suggestion !== 'object') return;
  const items = normalizeFollowUpAiItems(suggestion);
  pendingAiFollowUpItems = items;
  const first = items[0] ?? null;
  if ($('case-fu-act') && (first?.actType || suggestion.actType)) {
    $('case-fu-act').value = first?.actType || suggestion.actType;
  }
  if ($('case-fu-date')) {
    const dueIn = first?.firstDueInDays ?? suggestion.firstDueInDays ?? 7;
    $('case-fu-date').value = addIsoDays(dayKey(new Date()), dueIn);
    markTableauFieldInvalid($('case-fu-date'), false);
  }
  if ($('case-fu-interval')) $('case-fu-interval').value = String(first?.intervalDays ?? suggestion.intervalDays ?? 14);
  if ($('case-fu-count')) $('case-fu-count').value = String(first?.plannedCount ?? suggestion.plannedCount ?? 1);
  if ($('case-fu-note') && (first?.note || suggestion.note)) {
    $('case-fu-note').value = first?.note || suggestion.note;
  }
  const naturalSummary = items
    .map((item) => String(item?.note ?? '').trim())
    .filter(Boolean)
    .join('; ')
    || String(suggestion.note ?? suggestion.rationale ?? '').trim();
  if ($('followup-ai-edit-input')) {
    $('followup-ai-edit-input').value = naturalSummary;
  }
  if ($('followup-ai-edit-wrap')) $('followup-ai-edit-wrap').hidden = true;
  if ($('followup-ai-edit-btn')) $('followup-ai-edit-btn').setAttribute('aria-expanded', 'false');
  followupAiEditDirty = false;
  renderFollowUpAiItems(items);
  if ($('followup-ai-box')) $('followup-ai-box').hidden = false;
  text('followup-ai-rationale', `${suggestion.recommended ? 'Suivi recommandé' : 'Suivi conditionnel'} : ${suggestion.rationale || ''}`);
  if ($('followup-ai-apply-btn')) $('followup-ai-apply-btn').hidden = false;
}

function caseAnalysisFingerprint(caseObj, tr = null) {
  if (!caseObj?.id) return '';
  const clin = caseObj.clinical ?? {};
  const clarification = ($('pharmacist-clarification')?.value ?? clin.pharmacistClarification ?? '').trim();
  return JSON.stringify([
    caseObj.id,
    caseObj.status ?? '',
    tr?.motif || caseObj.form?.answers?.reason || '',
    tr?.subjectiveSummary || '',
    tr?.clinicalTexts?.allergies || clin.techComplements?.allergies || caseObj.form?.identity?.allergies || '',
    tr?.clinicalTexts?.intolerances || clin.techComplements?.intolerances || caseObj.form?.identity?.intolerances || '',
    clarification,
    clin.techBiometrics?.weightKg ?? caseObj.form?.identity?.weightKg ?? '',
    clin.techBiometrics?.heightCm ?? caseObj.form?.identity?.heightCm ?? '',
    clin.techComplements ?? null,
    Array.isArray(clin.vitals) ? clin.vitals.length : 0,
    Array.isArray(clin.labs) ? clin.labs.length : 0,
    Array.isArray(caseObj.notes) ? caseObj.notes.length : 0,
  ]);
}

async function closeCaseDetail() {
  caseOpenSeq += 1;
  stopCaseTimer();
  resetCaseAiAndTransientUi({ clearCaptures: true });
  await flushPendingClinicalSaves();
  selected = null;
  selectedCase = null;
  selectedCaseDefinition = null;
  syncCaseRefuseButton();
  setCaseDetailMinimized(false);
  techCompDraft = {};
  techExpandedDetail.clear();
  activeEvalTemplate = getDefaultEvalTemplate();
  lastAppliedTemplateText = '';
  pendingTemplateKey = '';
  followupAiEditDirty = false;
  if ($('new-dossier-validate-btn')) $('new-dossier-validate-btn').hidden = true;
  if ($('case-detail')) $('case-detail').hidden = true;
  if ($('eval-template-confirm')) $('eval-template-confirm').hidden = true;
  $('case-answers')?.replaceChildren();
  $('cases-panel')?.classList?.remove('has-open-case');
  listCases();
}

async function openCase(id, { preserveScroll = false } = {}) {
  if (isStaffSelectionMandatory()) {
    openStaffSelectorDialog();
    return;
  }
  const openSeq = ++caseOpenSeq;
  const switchingCase = selected !== id;
  const keepView = Boolean(preserveScroll && !switchingCase);
  const prevWinY = keepView ? (globalThis.scrollY ?? 0) : 0;
  const prevDetailTop = keepView ? ($('case-detail')?.scrollTop ?? 0) : 0;
  stopCaseTimer();
  abortActiveCaseRequests();
  if (selected && selected !== id) {
    await flushPendingClinicalSaves();
    if (openSeq !== caseOpenSeq) return;
  }
  selected = id;
  if (unreadCaseCount > 0 && (!$('cases-panel') || !$('cases-panel').hidden)) clearCasesBadge();
  if (switchingCase) {
    selectedCase = null;
    selectedCaseDefinition = null;
  }
  if (!keepView) {
    resetEphemeralPrintHeader();
    hidePublicPiiGuardBox();
    resetCaseAiAndTransientUi({ clearCaptures: switchingCase });
  }
  activeCaseAbortController = typeof globalThis.AbortController === 'function'
    ? new globalThis.AbortController()
    : null;
  if (!keepView) {
    techCompDraft = {};
    techExpandedDetail.clear();
  }
  labsDirty = false;
  techCompDirty = false;
  bioDirty = false;
  if (labSaveTimer) { globalThis.clearTimeout?.(labSaveTimer); labSaveTimer = null; }
  if (techCompTimer) { globalThis.clearTimeout?.(techCompTimer); techCompTimer = null; }
  if (bioSaveTimer) { globalThis.clearTimeout?.(bioSaveTimer); bioSaveTimer = null; }
  if (!keepView) {
    if ($('case-detail')) $('case-detail').hidden = true;
    $('case-answers')?.replaceChildren();
  }
  const reply = await api('pharmacy-case', { id });
  if (selected !== id || openSeq !== caseOpenSeq) return;
  if (!reply.ok) {
    selected = null;
    selectedCase = null;
    selectedCaseDefinition = null;
    resetCaseAiAndTransientUi({ clearCaptures: true });
    syncCaseRefuseButton();
    syncCaseCompleteButton(null);
    stopCaseTimer();
    if ($('new-dossier-validate-btn')) $('new-dossier-validate-btn').hidden = true;
    if ($('case-detail')) $('case-detail').hidden = true;
    $('cases-panel')?.classList?.remove('has-open-case');
    listCases();
    return result('Cette consultation est indisponible.');
  }
  const configLang = dashLang();
  const details = await api(`config?lang=${configLang}`);
  if (selected !== id || openSeq !== caseOpenSeq || !details.ok) return;
  selectedCase = { ...reply, id };
  syncCaseRefuseButton();
  if (switchingCase && activeVault && !activeVault.locked && typeof activeVault.recordAccess === 'function') {
    void activeVault.recordAccess('case.view', id, reply.caseCode || '').catch(() => {});
  }
  setCaseDetailMinimized(false);
  if ($('new-dossier-validate-btn')) {
    $('new-dossier-validate-btn').hidden = caseCategory(reply) !== 'nouveau-dossier';
  }
  startCaseTimer(reply);
  if (!keepView) pendingAiFollowUpItems = [];
  let definition = details.definition;
  let lang = dashLang();
  if (lang !== configLang) {
    const refreshed = await api(`config?lang=${lang}`);
    if (selected !== id || openSeq !== caseOpenSeq) return;
    if (refreshed.ok) definition = refreshed.definition;
    lang = dashLang();
  }
  selectedCaseDefinition = definition;
  const identity = reply.form?.identity ?? {};
  const clinical = reply.clinical ?? {};
  const patientLabel = [identity.firstName, identity.lastName].filter(Boolean).join(' ')
    || reply.patientName
    || (identity.ramq && typeof formatLiveRamq === 'function' ? formatLiveRamq(identity.ramq) : identity.ramq)
    || 'Dossier';

  text('case-detail-title', patientLabel);
  updateDetailUrgencyBadge(reply.urgency ?? 'non-urgent', reply.status === 'done');

  if ($('case-answers')) {
    renderCaseSummary(reply, definition, lang, caseTranslationCache.get(caseTranslationKey(id, lang)) ?? null);
  }
  renderCaseAddenda(reply, lang);
  setUrgencyGroup('case-urgency-group', reply.urgency ?? 'non-urgent');
  text('case-approach-label', [
    approachFormLabel(reply.approach),
    caseStatusText(reply.status),
    compactWhen(reply.updatedAt ?? reply.createdAt),
    reply.caseCode,
  ].filter(Boolean).join(' · '));
  renderCaseWorkflow(reply);
  renderCaseNotes(reply.notes ?? []);
  renderCaseAttachedDocs(reply);

  // 1. Collecte de données (Tech / ATP)
  if ($('tech-weight')) { $('tech-weight').value = clinical.techBiometrics?.weightKg ?? identity.weightKg ?? ''; delete $('tech-weight').dataset.unitOverride; }
  if ($('tech-height')) { $('tech-height').value = clinical.techBiometrics?.heightCm ?? identity.heightCm ?? ''; delete $('tech-height').dataset.unitOverride; }
  refreshBioPreviews();
  syncTechBiometricsDetails(reply);
  renderTechComplements(reply);
  renderTechValidationAlerts(reply);
  syncTechComplementsDetails(reply, { syncOpen: !keepView });
  if (!keepView) setCollecteTab('general');
  text('tech-complements-status', '');
  if ($('tech-initials')) $('tech-initials').value = clinical.techInitials ?? '';
  setVitalKind('blood-pressure');
  const today = dayKey(new Date());
  if ($('vital-date') && !$('vital-date').value) $('vital-date').value = today;
  if ($('lab-date')) $('lab-date').value = today;
  if ($('lab-search')) $('lab-search').value = '';
  if (!keepView) activeLabPanel = null;
  if ($('case-fu-missing-alert')) $('case-fu-missing-alert').hidden = true;
  markTableauFieldInvalid($('case-fu-date'), false);
  setLabSaveStatus('', '');
  renderVitals(Array.isArray(clinical.vitals) ? clinical.vitals : []);
  renderLabs(Array.isArray(clinical.labs) ? clinical.labs : []);
  renderLabPanels();
  renderLabPanelBody();
  text('tech-message', '');

  // 2. Intervention pharmacien
  const evaluation = clinical.evaluation ?? {};
  activeEvalTemplate = (evaluation.template && VALID_EVAL_TEMPLATES.has(evaluation.template))
    ? evaluation.template
    : getDefaultEvalTemplate();
  lastAppliedTemplateText = '';
  pendingTemplateKey = '';
  if ($('eval-template-confirm')) $('eval-template-confirm').hidden = true;
  updateEvalTemplateButtons(activeEvalTemplate);
  if ($('eval-assessment')) $('eval-assessment').value = evaluation.assessment ?? '';
  if ($('eval-pharm-initials')) $('eval-pharm-initials').value = evaluation.pharmInitials ?? '';
  text('eval-message', '');

  const intervention = clinical.intervention ?? {};
  const actVal = intervention.actType && INTERVENTION_ACT_LABELS[intervention.actType] ? intervention.actType : 'consultation';
  if ($('intervention-act')) $('intervention-act').value = actVal;
  if ($('intervention-patient-summary')) $('intervention-patient-summary').value = intervention.patientSummary ?? '';
  syncPatientSummaryBadge(reply);
  text('intervention-message', '');

  // 3. Suivis + historique patient
  renderFollowUps(reply.followUps ?? []);
  if (!keepView) {
    text('case-fu-message', '');
    followupAiEditDirty = false;
    if ($('followup-ai-box')) $('followup-ai-box').hidden = false;
    if ($('followup-ai-edit-wrap')) $('followup-ai-edit-wrap').hidden = true;
    if ($('followup-ai-edit-input')) $('followup-ai-edit-input').value = '';
    if ($('followup-ai-edit-btn')) $('followup-ai-edit-btn').setAttribute('aria-expanded', 'false');
    if ($('followup-ai-apply-btn')) $('followup-ai-apply-btn').hidden = false;
    text('followup-ai-rationale', 'La recommandation de suivi s’affichera après l’analyse clinique (ou cliquez sur ✎ pour saisir un suivi).');
  }
  renderPatientHistory(reply);
  renderMetricsPreview(reply);

  if ($('pharmacist-clarification')) $('pharmacist-clarification').value = clinical.pharmacistClarification ?? '';
  text('pharmacist-dictate-status', '');

  if (!keepView) {
    for (const sid of ['section-patient-form', 'section-tech-intake', 'section-pharmacist-eval', 'section-followups']) {
      setStageCollapsed(sid, false);
    }
  } else {
    setStageCollapsed('section-followups', false);
  }
  if ($('case-detail')) {
    $('case-detail').hidden = false;
    if (typeof $('case-detail').scrollTop === 'number') {
      $('case-detail').scrollTop = keepView ? prevDetailTop : 0;
    }
  }
  $('cases-panel')?.classList?.add('has-open-case');
  listCases();
  if (typeof globalThis.scrollTo === 'function') {
    globalThis.scrollTo({ top: keepView ? prevWinY : 0, behavior: 'auto' });
  }

  const isTerminal = TERMINAL_CASE_STATUSES.has(reply.status);
  const sourceLang = caseSourceLocale(reply);
  if (sourceLang !== normalizeDashLang(lang) && !caseTranslationCache.has(caseTranslationKey(id, lang)) && $('ai-panel-status')) {
    text('ai-panel-status', 'Traduction du formulaire avant analyse clinique…');
  }
  const translated = await ensureCaseTranslation(id, lang, openSeq);
  if (selected !== id || openSeq !== caseOpenSeq) return;

  const techConfirmed = Boolean(selectedCase?.workflowSteps?.tech_confirmed || selectedCase?.clinical?.techConfirmedAt);
  const fp = caseAnalysisFingerprint(selectedCase, translated);
  const cached = caseAnalysisCache.get(id);
  if (cached && cached.caseId === id && cached.fingerprint === fp) {
    renderAiAnalysis(cached.analysis, id);
    applyAnalysisClinicalDrafts(cached.analysis, id, { isReanalyze: false });
  } else if (!isTerminal && (techConfirmed || Boolean(selectedCase?.clinical?.evaluation?.assessment))) {
    void requestAiAnalysisForSelected({ caseId: id, openSeq, translated });
  } else if (!isTerminal) {
    text('ai-panel-status', 'En attente de validation Tech / ATP — la suggestion clinique se générera automatiquement à la confirmation (ou cliquez sur « Régénérer »).');
  } else {
    text('ai-panel-status', 'Dossier terminé — cliquez sur « Actualiser IA » si besoin.');
  }
  if (keepView) {
    if ($('case-detail') && typeof $('case-detail').scrollTop === 'number') $('case-detail').scrollTop = prevDetailTop;
    if (typeof globalThis.scrollTo === 'function') globalThis.scrollTo({ top: prevWinY, behavior: 'auto' });
  }
}

function buildZeroPiiCasePayloadForAi(caseObj, clarification = '', translation = null) {
  const form = caseObj?.form ?? {};
  const answers = form.answers ?? {};
  const identity = form.identity ?? {};
  const clinical = caseObj?.clinical ?? {};
  const tr = translation ?? (caseObj?.id ? (caseTranslationCache.get(caseTranslationKey(caseObj.id, dashLang())) ?? null) : null);
  const trTexts = tr?.clinicalTexts ?? {};
  const trQaById = new Map();
  const trQaList = Array.isArray(tr?.dynamicQa) ? tr.dynamicQa : [];
  trQaList.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.id !== undefined && entry.id !== null) trQaById.set(String(entry.id), entry);
    if (!trQaById.has(`dynamic-${idx}`)) trQaById.set(`dynamic-${idx}`, entry);
    trQaById.set(`idx:${idx}`, entry);
  });
  const ageRaw = typeof calculateAge === 'function' ? calculateAge(identity.dateOfBirth) : null;
  const ageYears = Number.isInteger(ageRaw) && ageRaw >= 0 && ageRaw <= 120 ? ageRaw : null;
  const { photoAttachment: _omitPhoto, ...rawAnswers } = answers;
  const safeAnswers = {};
  for (const [k, v] of Object.entries(rawAnswers)) {
    if (typeof v === 'string') {
      const overlay = k === 'reason' ? (tr?.motif || v) : (trTexts[k] || v);
      safeAnswers[k] = scrubClientCaseText(overlay, identity);
    } else if (k === 'dynamicQa' && Array.isArray(v)) {
      safeAnswers.dynamicQa = v.map((qa, idx) => {
        if (!qa || typeof qa !== 'object') return qa;
        const matched = (qa.id !== undefined && qa.id !== null ? trQaById.get(String(qa.id)) : null)
          ?? trQaById.get(`dynamic-${idx}`)
          ?? trQaById.get(`idx:${idx}`)
          ?? null;
        const q = matched?.question || qa.question;
        const a = matched?.answer || qa.answer;
        return {
          ...qa,
          question: typeof q === 'string' ? scrubClientCaseText(q, identity) : q,
          answer: typeof a === 'string' ? scrubClientCaseText(a, identity) : a,
        };
      });
    } else {
      safeAnswers[k] = v;
    }
  }
  const safeLabs = (Array.isArray(clinical.labs) ? clinical.labs : []).map((l) => (l && typeof l === 'object'
    ? {
        ...l,
        name: typeof l.name === 'string' ? scrubClientCaseText(l.name, identity) : l.name,
        analyte: typeof l.analyte === 'string' ? scrubClientCaseText(l.analyte, identity) : l.analyte,
        value: typeof l.value === 'string' ? scrubClientCaseText(l.value, identity) : l.value,
      }
    : l));
  const rawComplements = clinical.techComplements && typeof clinical.techComplements === 'object' ? clinical.techComplements : null;
  const translatedComplementKeys = [
    'allergies', 'intolerances', 'smokingAmount', 'vapingDetails',
    'alcoholDetails', 'cannabisDetails', 'otherPharmacyDetails',
  ];
  let safeTechComplements = null;
  if (rawComplements || translatedComplementKeys.some((key) => Boolean(trTexts[key]))) {
    safeTechComplements = { ...(rawComplements ?? {}) };
    for (const key of translatedComplementKeys) {
      const val = safeTechComplements[key] || trTexts[key];
      if (typeof val === 'string' && val.trim()) safeTechComplements[key] = scrubClientCaseText(val, identity);
    }
    for (const [k, v] of Object.entries(safeTechComplements)) {
      if (typeof v === 'string' && !translatedComplementKeys.includes(k)) {
        safeTechComplements[k] = scrubClientCaseText(v, identity);
      }
    }
  }
  const resolvedLocale = normalizeDashLang(tr?.targetLocale ?? dashLang());
  const patientLocale = caseSourceLocale(caseObj);
  const scrubbedNotes = (Array.isArray(caseObj?.notes) ? caseObj.notes : [])
    .slice(-8)
    .map((n) => scrubClientCaseText(String(typeof n === 'string' ? n : (n?.text ?? '')), identity))
    .filter(Boolean);
  const draft = {
    locale: resolvedLocale,
    patientLocale,
    sourceLocale: patientLocale,
    category: answers.category || 'consultation',
    motif: scrubClientCaseText(tr?.motif || answers.reason || '', identity),
    subjectiveSummary: scrubClientCaseText(tr?.subjectiveSummary || '', identity),
    notes: scrubbedNotes,
    ageYears,
    sex: identity.sex || '',
    weightKg: clinical.techBiometrics?.weightKg ?? identity.weightKg ?? null,
    heightCm: clinical.techBiometrics?.heightCm ?? identity.heightCm ?? null,
    pregnant: scrubClientCaseText(clinical.techComplements?.pregnant ?? identity.pregnant ?? '', identity),
    breastfeeding: scrubClientCaseText(clinical.techComplements?.breastfeeding ?? identity.breastfeeding ?? '', identity),
    allergies: scrubClientCaseText(clinical.techComplements?.allergies || trTexts.allergies || identity.allergies || '', identity),
    intolerances: scrubClientCaseText(clinical.techComplements?.intolerances || trTexts.intolerances || identity.intolerances || '', identity),
    form: {
      locale: patientLocale,
      intent: form.intent ?? null,
      answers: safeAnswers,
    },
    clinical: {
      techBiometrics: clinical.techBiometrics ?? null,
      techComplements: safeTechComplements,
      vitals: Array.isArray(clinical.vitals) ? clinical.vitals : [],
      labs: safeLabs,
      evaluation: clinical.evaluation
        ? {
            conditions: scrubClientCaseText(clinical.evaluation.conditions ?? '', identity),
            meds: scrubClientCaseText(clinical.evaluation.meds ?? '', identity),
          }
        : null,
    },
    pharmacistClarification: scrubClientCaseText(clarification, identity),
  };
  return finalizeOutboundAiPayload(draft, identity, caseObj?.id);
}

function renderAiAnalysis(analysis, caseId = selected) {
  const targetCaseId = caseId || '';
  if (!targetCaseId || selected !== targetCaseId) return;
  currentAiAnalysis = analysis;
  currentAiCaseId = targetCaseId;

  const decision = analysis?.decisionRapide ?? {};
  const aiMeta = analysis?.aiMeta;
  const isLocalFallback = analysis?.source === 'protocol-local' || !aiMeta;
  if ($('ai-source-badge')) {
    const sourceBadge = $('ai-source-badge');
    if (isLocalFallback) {
      sourceBadge.textContent = '';
      sourceBadge.title = '';
      sourceBadge.hidden = true;
    } else {
      const rawMod = String(aiMeta?.modelDisplay || AI_MANAGED_MODEL_LABEL);
      const rawProv = String(aiMeta?.providerLabel || AI_MANAGED_PROVIDER_LABEL);
      const shortMod = rawMod.replace(/\s*\([^)]*\)\s*/g, '').trim() || rawMod;
      const shortProv = /cql/i.test(rawProv)
        ? 'CQL Canada'
        : (/ollama|lm studio|local/i.test(rawProv) ? (isDashEn() ? 'Local AI' : 'IA locale') : rawProv.replace(/\s*\([^)]*\)\s*/g, '').trim());
      sourceBadge.textContent = shortProv ? `${shortMod} · ${shortProv}` : shortMod;
      sourceBadge.title = `${rawMod} · ${rawProv}`;
      sourceBadge.hidden = false;
    }
  }
  if (isLocalFallback && aiMeta?.lastFailureCode === 'timeout') {
    text('ai-panel-status', 'Délai IA dépassé — cliquez sur « Actualiser IA ».');
  }
  text('ai-decision-headline', decision.headline || '');
  text('ai-decision-rationale', decision.rationale || '');

  const renderScannableBullet = (raw) => {
    const li = document.createElement('li');
    const txt = String(raw ?? '').trim();
    const match = /^([^:—–-]{2,42}?)\s*([:—–-])\s+(.+)$/.exec(txt);
    if (match) {
      li.append(el('strong', 'ai-item-lead', `${match[1].trim()}${match[2] === ':' ? ' :' : ` ${match[2]}`}`), document.createTextNode(` ${match[3].trim()}`));
    } else {
      li.textContent = txt;
    }
    return li;
  };

  const redFlagsList = $('ai-redflags-list');
  const decisionFlags = Array.isArray(decision.reportedRedFlags) ? decision.reportedRedFlags.filter(Boolean) : [];
  const deterministicFlags = selectedCase && selectedCase.id === targetCaseId
    ? extractClientReportedRedFlags(selectedCase)
    : [];
  const redFlags = decisionFlags.length ? decisionFlags : deterministicFlags;
  if (redFlagsList) {
    redFlagsList.replaceChildren(...redFlags.map(renderScannableBullet));
  }
  if ($('ai-redflags-box')) $('ai-redflags-box').hidden = redFlags.length === 0;

  const redFlagSet = new Set(redFlags.map((x) => String(x).trim().toLowerCase()));
  const attentionList = $('ai-attention-list');
  const attentionPts = Array.isArray(decision.attentionPoints)
    ? decision.attentionPoints.filter((pt) => pt && !redFlagSet.has(String(pt).trim().toLowerCase()))
    : [];
  if (attentionList) {
    attentionList.replaceChildren(...attentionPts.map(renderScannableBullet));
  }
  if ($('ai-attention-box')) $('ai-attention-box').hidden = attentionPts.length === 0;

  const scoresBox = $('ai-scores-box');
  const scores = Array.isArray(decision.scores) ? decision.scores : [];
  if (scoresBox) {
    scoresBox.replaceChildren();
    for (const sc of scores) {
      const scoreTitle = sc?.name || sc?.label;
      if (!scoreTitle) continue;
      const chip = el('div', 'ai-score-chip');
      const scoreVal = sc.score !== undefined && sc.max !== undefined
        ? ` : ${sc.score}/${sc.max}`
        : (sc.value !== undefined && sc.value !== '' ? ` : ${sc.value}` : '');
      chip.append(el('strong', '', `${scoreTitle}${scoreVal}`));
      if (sc.interpretation) chip.append(el('span', 'small muted', sc.interpretation));
      scoresBox.append(chip);
    }
    scoresBox.hidden = scoresBox.children.length === 0;
  }
  if ($('ai-decision-card')) $('ai-decision-card').hidden = false;

  const claimBox = $('ai-claimability-box');
  const claim = normalizeClaimabilityData(analysis?.claimability ?? null);
  currentClaimabilityDetail = claim;
  if (claimBox && claim) {
    const claimStatus = claim.status;
    claimBox.dataset.claimStatus = claimStatus;
    const pill = $('ai-claimability-status-pill');
    if (pill) {
      pill.dataset.claimStatus = claimStatus;
      pill.textContent = claim.statusLabel;
    }
    const lawPill = $('ai-claimability-law-pill');
    if (lawPill) {
      lawPill.textContent = claim.lawLabel || '';
      lawPill.hidden = !claim.lawLabel;
    }
    text('ai-claimability-rule', [claim.rule, claim.title].filter(Boolean).join(' — '));
    text('ai-claimability-rationale', claim.rationale || claim.conditionsToVerify?.[0] || '');
    claimBox.hidden = false;
  } else if (claimBox) {
    delete claimBox.dataset.claimStatus;
    claimBox.hidden = true;
  }

  const refs = Array.isArray(analysis?.references) ? analysis.references : [];
  renderAiReferencesList(refs);
  const openSeqSnapshot = caseOpenSeq;
  if (!refs.some((r) => r?.title && typeof r?.url === 'string' && r.url.startsWith('https://')) && selectedCase && selectedCase.id === targetCaseId) {
    void pickClientCatalogReferences(selectedCase, analysis).then((matched) => {
      if (!matched.length || selected !== targetCaseId || caseOpenSeq !== openSeqSnapshot) return;
      if (analysis && typeof analysis === 'object') analysis.references = matched;
      renderAiReferencesList(matched);
    }).catch(() => {});
  }
  renderCalcScores(selectedCase);
}

function renderAiReferencesList(refs = []) {
  const refsList = $('ai-references-list');
  if (refsList) {
    refsList.replaceChildren();
    for (const ref of Array.isArray(refs) ? refs : []) {
      if (!ref?.title || typeof ref.url !== 'string' || !ref.url.startsWith('https://')) continue;
      const li = document.createElement('li');
      const link = el('a', 'ai-ref-chip');
      link.href = ref.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (ref.whyRelevant) link.title = ref.whyRelevant;
      link.append(el('span', 'ai-ref-chip-title', ref.title));
      if (ref.authority) link.append(el('span', 'ai-ref-chip-auth', ref.authority));
      li.append(link);
      refsList.append(li);
    }
  }
  if ($('ai-references-empty')) $('ai-references-empty').hidden = Boolean(refsList?.children?.length);
}

function openClaimabilityDetailDialog(claim = currentClaimabilityDetail) {
  const dialog = $('claimability-detail-dialog');
  if (!dialog || !claim) return;
  const pill = $('claimability-detail-status-pill');
  if (pill) {
    pill.dataset.claimStatus = claim.status;
    pill.textContent = claim.statusLabel;
  }
  const lawPill = $('claimability-detail-law-pill');
  if (lawPill) {
    lawPill.textContent = claim.lawLabel || '';
    lawPill.hidden = !claim.lawLabel;
  }
  text('claimability-detail-rule', [claim.rule, claim.title].filter(Boolean).join(' — '));
  text('claimability-detail-rationale', claim.rationale || '');
  const combEl = $('claimability-detail-combinable');
  if (combEl) {
    combEl.textContent = claim.combinableHint || '';
    combEl.hidden = !claim.combinableHint;
  }
  const condWrap = $('claimability-detail-conditions-wrap');
  const condList = $('claimability-detail-conditions');
  if (condList && condWrap) {
    condList.replaceChildren(...(claim.conditionsToVerify || []).map((c) => el('li', '', c)));
    condWrap.hidden = condList.children.length === 0;
  }
  const exclWrap = $('claimability-detail-exclusions-wrap');
  const exclList = $('claimability-detail-exclusions');
  if (exclList && exclWrap) {
    exclList.replaceChildren(...(claim.exclusions || []).map((x) => el('li', '', x)));
    exclWrap.hidden = exclList.children.length === 0;
  }
  const srcEl = $('claimability-detail-source');
  if (srcEl) {
    srcEl.textContent = claim.sourceRef || '';
    srcEl.hidden = !claim.sourceRef;
  }
  text('claimability-detail-disclaimer', claim.disclaimer || '');
  showModal(dialog, true);
}

async function pickClientCatalogReferences(caseObj, analysis = null, maxRefs = 4) {
  if (!caseObj || typeof caseObj !== 'object') return [];
  const answers = caseObj.form?.answers ?? {};
  const category = String(answers.category || caseObj.category || '').toLowerCase();
  const reason = String(answers.reason || caseObj.reason || '').trim();
  const clarification = String($('pharmacist-clarification')?.value ?? caseObj.clinical?.pharmacistClarification ?? '').trim();
  const headline = String(analysis?.decisionRapide?.headline ?? '').trim();
  const rationale = String(analysis?.decisionRapide?.rationale ?? '').trim();
  const claimTitle = String(analysis?.claimability?.title ?? '').trim();
  const isRoutineNewFile = category === 'nouveau-dossier' && !reason && !clarification && !headline;
  if (isRoutineNewFile) return [];

  const loaded = await ensureToolboxLoaded().catch(() => false);
  if (!loaded || !toolboxModule?.searchReferences || !toolboxCatalog) return [];

  const categoryFallbackTerms = {
    voyage: ['voyage', 'paludisme', 'diarrhee'],
    vaccination: ['vaccination', 'piq'],
    cou: ['contraception', 'urgence'],
    'nouveau-dossier': ['opq', 'ramq'],
  };
  const candidateQueries = [
    reason,
    headline,
    clarification,
    claimTitle,
    rationale,
    ...(categoryFallbackTerms[category] || []),
  ]
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 3);

  const picked = [];
  const seenUrls = new Set();
  const addRef = (ref) => {
    if (!ref?.title || typeof ref.url !== 'string' || !ref.url.startsWith('https://')) return;
    if (seenUrls.has(ref.url) || picked.length >= maxRefs) return;
    seenUrls.add(ref.url);
    picked.push({
      id: ref.id || '',
      title: ref.title,
      url: ref.url,
      authority: ref.authority || '',
      whyRelevant: ref.summary || '',
    });
  };

  for (const rawQuery of candidateQueries) {
    if (picked.length >= maxRefs) break;
    const direct = toolboxModule.searchReferences(toolboxCatalog, { query: rawQuery });
    for (const r of direct.slice(0, 2)) addRef(r);
    if (picked.length >= maxRefs) break;
    // Also probe meaningful clinical keywords extracted from longer sentences
    const words = rawQuery
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !['avec', 'pour', 'dans', 'sans', 'plus', 'chez', 'patient', 'patiente', 'consultation', 'evaluation', 'suivi', 'pharmacien', 'pharmacie', 'clinique', 'traitement', 'symptomes', 'symptome', 'demande', 'dossier', 'nouveau', 'actuel', 'depuis', 'jours', 'semaines', 'mois'].includes(w));
    for (const w of words.slice(0, 6)) {
      if (picked.length >= maxRefs) break;
      const matches = toolboxModule.searchReferences(toolboxCatalog, { query: w });
      if (matches.length > 0 && matches.length <= 28) addRef(matches[0]);
    }
  }

  // Fallback to authoritative Quebec clinical references if no specific clinical keyword matched
  if (picked.length === 0) {
    for (const q of ['inesss', 'opq', 'ramq']) {
      const matches = toolboxModule.searchReferences(toolboxCatalog, { query: q });
      if (matches.length) addRef(matches[0]);
      if (picked.length >= 3) break;
    }
  }
  return picked;
}

function buildPreviousAnalysisPayload(analysis, caseObj = selectedCase, clarificationSnapshot = '') {
  if (!analysis || typeof analysis !== 'object') return null;
  const identity = caseObj?.form?.identity ?? {};
  const scrub = (v) => (typeof v === 'string' ? scrubClientCaseText(v, identity) : '');
  const decision = analysis.decisionRapide && typeof analysis.decisionRapide === 'object' ? analysis.decisionRapide : null;
  const claim = analysis.claimability && typeof analysis.claimability === 'object' ? analysis.claimability : null;
  const rawAttention = decision ? decision.attentionPoints : analysis.attentionPoints;
  const snapshot = clarificationSnapshot || analysis.clarificationSnapshot || '';
  const out = {
    headline: scrub(decision?.headline ?? analysis.headline ?? ''),
    rationale: scrub(decision?.rationale ?? analysis.rationale ?? ''),
    attentionPoints: (Array.isArray(rawAttention) ? rawAttention : []).slice(0, 3).map(scrub).filter(Boolean),
    claimabilityRule: scrub(claim?.rule ?? analysis.claimabilityRule ?? ''),
    claimabilityStatus: String(claim?.status ?? analysis.claimabilityStatus ?? '').trim(),
    planLabels: [],
    clarificationSnapshot: scrub(snapshot),
  };
  if (!out.headline && !out.rationale && !out.claimabilityRule) return null;
  return out;
}

function applyAnalysisClinicalDrafts(analysis, caseId = selected, { isReanalyze = false } = {}) {
  if (!analysis || !caseId || selected !== caseId) return;
  const soapEl = $('eval-assessment');
  const summaryEl = $('intervention-patient-summary');
  const actEl = $('intervention-act');
  const tokenCtx = casePatientTokenCtx(selectedCase);
  const rawSoapText = typeof analysis.soapDraft === 'string'
    ? analysis.soapDraft.trim()
    : formatEvaluationDraft(analysis.soapDraft).trim();
  const soapText = replaceBracketedPatientTokensClient(rawSoapText, tokenCtx);
  const summaryText = String(analysis.patientSummary ?? '').trim();
  const tpl = analysis.template || analysis.soapDraft?.template;

  if (isReanalyze) {
    if (soapEl && soapText) {
      soapEl.value = soapText;
      syncUnverifiedReviewBanner('eval-unverified-banner', soapText, analysis.groundingValidation);
      if (tpl) {
        activeEvalTemplate = tpl;
        updateEvalTemplateButtons(activeEvalTemplate);
      }
    }
    if (summaryEl && summaryText) {
      summaryEl.value = summaryText;
      syncPatientSummaryBadge(selectedCase);
    }
    if (actEl && analysis.actType && INTERVENTION_ACT_LABELS[analysis.actType]) {
      actEl.value = analysis.actType;
    }
    if (analysis.followUpSuggestion) {
      applyMergedFollowUpSuggestion(analysis.followUpSuggestion, caseId);
    }
    return;
  }

  if (soapEl && !soapEl.value.trim() && soapText) {
    soapEl.value = soapText;
    syncUnverifiedReviewBanner('eval-unverified-banner', soapText, analysis.groundingValidation);
    if (tpl) {
      activeEvalTemplate = tpl;
      updateEvalTemplateButtons(activeEvalTemplate);
    }
  } else if (soapEl) {
    syncUnverifiedReviewBanner('eval-unverified-banner', soapEl.value, analysis.groundingValidation);
  }
  if (summaryEl && !summaryEl.value.trim() && summaryText) {
    summaryEl.value = summaryText;
    syncPatientSummaryBadge(selectedCase);
  }
  if (actEl && analysis.actType && INTERVENTION_ACT_LABELS[analysis.actType] && !selectedCase?.clinical?.intervention?.actType) {
    actEl.value = analysis.actType;
  }
  if (analysis.followUpSuggestion && !(selectedCase?.followUps?.length) && !pendingAiFollowUpItems?.length) {
    applyMergedFollowUpSuggestion(analysis.followUpSuggestion, caseId);
  }
}

async function requestAiAnalysisForSelected({ caseId = selected, openSeq = caseOpenSeq, translated = null, force = false, isReanalyze = false } = {}) {
  if (!selected || !selectedCase || !$('ai-clinical-panel')) return;
  if (caseId !== selected || openSeq !== caseOpenSeq) return;
  const targetCase = selectedCase;
  const tr = translated ?? (targetCase?.id ? (caseTranslationCache.get(caseTranslationKey(targetCase.id, dashLang())) ?? null) : null);
  const fp = caseAnalysisFingerprint(targetCase, tr);
  const prevCached = caseAnalysisCache.get(caseId) ?? null;
  if (!force && prevCached && prevCached.caseId === caseId && prevCached.fingerprint === fp) {
    renderAiAnalysis(prevCached.analysis, caseId);
    applyAnalysisClinicalDrafts(prevCached.analysis, caseId, { isReanalyze: false });
    return;
  }
  const seq = ++currentAiRequestSeq;
  const signal = activeCaseAbortController?.signal;
  const identity = targetCase?.form?.identity ?? {};
  const clarification = ($('pharmacist-clarification')?.value ?? targetCase.clinical?.pharmacistClarification ?? '').trim();
  const safeClarification = scrubClientCaseText(clarification, identity);
  const existingSoapRaw = ($('eval-assessment')?.value ?? targetCase.clinical?.evaluation?.assessment ?? '').trim();
  const existingSummaryRaw = ($('intervention-patient-summary')?.value ?? targetCase.clinical?.intervention?.patientSummary ?? '').trim();
  const prevAnalysis = prevCached?.analysis ?? (currentAiCaseId === caseId ? currentAiAnalysis : null);
  const incrementalFields = (prevAnalysis || isReanalyze)
    ? {
        ...(prevAnalysis
          ? { previousAnalysis: buildPreviousAnalysisPayload(prevAnalysis, targetCase, prevCached?.clarificationSnapshot ?? '') }
          : {}),
        ...(existingSoapRaw ? { existingSoapNote: scrubClientCaseText(existingSoapRaw, identity) } : {}),
        ...(existingSummaryRaw ? { existingPatientSummary: scrubClientCaseText(existingSummaryRaw, identity) } : {}),
        ...(prevAnalysis?.dkgCache ? { cachedDkgContext: prevAnalysis.dkgCache } : {}),
      }
    : {};
  const images = pharmImages.slice();
  if (isAiDisabled()) {
    text('ai-panel-status', isDashEn()
      ? 'External AI is disabled — using offline local Quebec clinical protocols only.'
      : 'IA externe désactivée — utilisation des protocoles cliniques locaux hors ligne seulement.');
    return;
  }
  const selfHosted = getActiveSelfHostedConfig();
  if (images.length > 0) {
    if (selfHosted) {
      text('ai-panel-status', 'L’analyse de captures n’est pas prise en charge avec un serveur local auto-hébergé. Retirez les captures ou désactivez l’IA externe.');
      return;
    }
    if (!canAnalyzeCaptureImages()) {
      text('ai-panel-status', 'L’analyse d’images côté serveur est désactivée par défaut. Retirez les captures ou utilisez les protocoles locaux du Québec.');
      return;
    }
    if (!$('pharm-capture-confirm')?.checked) {
      $('pharm-capture-confirm')?.focus?.();
      text('ai-panel-status', 'Cochez la case confirmant que les identifiants du patient ont été rognés ou masqués sur chaque capture.');
      return;
    }
  }
  if ($('pharmacist-reanalyze-btn')) $('pharmacist-reanalyze-btn').disabled = true;
  text('ai-panel-status', '');
  startAiPanelLoading();

  let reply = null;
  const reasoningHeaders = getAiReasoningHeaders();
  const croppedHeaders = images.length > 0 ? { 'x-ps-images-cropped': '1' } : {};
  const requestExtras = {
    template: activeEvalTemplate || getDefaultEvalTemplate(),
    metrics: metricsFor(targetCase),
    ...incrementalFields,
    ...(images.length ? { images, imagesDeidentifiedConfirmed: true } : {}),
  };
  const basePayload = buildZeroPiiCasePayloadForAi(targetCase, clarification, tr);
  const localByok = !selfHosted ? getActiveLocalByokConfig() : null;
  const cqlByok = !selfHosted && !localByok ? getActiveCqlByokConfig() : null;
  if (!selfHosted && !localByok && !cqlByok) {
    const piiCheck = checkPublicModePiiGuard({ clarification, basePayload }, {
      onRetry: () => { void requestAiAnalysisForSelected({ caseId, openSeq, translated: tr, force: true, isReanalyze }); },
      onRedact: () => {
        const clarEl = $('pharmacist-clarification');
        if (clarEl && clarEl.value) clarEl.value = redactPublicModePii(clarEl.value);
      },
    });
    if (!piiCheck.allowed) {
      if (seq === currentAiRequestSeq) {
        stopAiPanelLoading();
        if ($('pharmacist-reanalyze-btn')) $('pharmacist-reanalyze-btn').disabled = false;
      }
      text('ai-panel-status', piiCheck.message);
      return;
    }
  }
  try {
    if (selfHosted || localByok || cqlByok) {
      const mcpKnowledge = await fetchMcpKnowledgeForByok({
        ...basePayload,
        task: 'analyze',
        metrics: requestExtras.metrics,
      }, { signal });
      const tokenCtx = casePatientTokenCtx(targetCase);
      const directPayload = {
        ...basePayload,
        ...requestExtras,
        patientRef: mcpKnowledge?.patientRef || formatNaturalPatientRefClient({ ...tokenCtx, includeAge: true }),
        ...(mcpKnowledge?.dkgKnowledgeContext ? { dkgKnowledgeContext: mcpKnowledge.dkgKnowledgeContext } : {}),
        ...(mcpKnowledge?.bill67Context ? { bill67Context: mcpKnowledge.bill67Context } : {}),
        ...(mcpKnowledge?.pl67DecisionTrees ? { pl67DecisionTrees: mcpKnowledge.pl67DecisionTrees } : {}),
      };
      const runner = selfHosted ? runSelfHostedAiJson : (localByok ? runLocalByokJson : runCqlByokJson);
      const result = await runner('analyze', directPayload, { signal, maxTokens: 4096 });
      if (result.ok) {
        reply = normalizeSelfHostedReply(result, targetCase);
        if (mcpKnowledge?.knowledgeMeta) reply.knowledgeMeta = mcpKnowledge.knowledgeMeta;
        if (!Array.isArray(reply.references) || !reply.references.length) {
          reply.references = (Array.isArray(mcpKnowledge?.references) && mcpKnowledge.references.length)
            ? mcpKnowledge.references
            : await pickClientCatalogReferences(targetCase, reply);
        }
      } else lastAiFailureMessage = result.message || '';
    } else if (!activeVault) {
      reply = await handoffFetch('pharmacy-ai-analyze', {
        id: caseId,
        pharmacistClarification: safeClarification,
        locale: basePayload.locale,
        patientLocale: basePayload.patientLocale,
        sourceLocale: basePayload.sourceLocale,
        motif: basePayload.motif,
        subjectiveSummary: basePayload.subjectiveSummary,
        notes: basePayload.notes,
        dynamicQa: basePayload.form?.answers?.dynamicQa,
        allergies: basePayload.allergies,
        intolerances: basePayload.intolerances,
        ...requestExtras,
      }, { headers: { ...reasoningHeaders, ...croppedHeaders }, ...(signal ? { signal } : {}) });
    }
    if (!selfHosted && !localByok && !cqlByok && (!reply || !reply.ok) && typeof fetch === 'function' && !signal?.aborted) {
      if (isPharmasoinsHostedAiBlocked()) {
        lastAiFailureMessage = hostedAiBlockedMessage();
      } else {
        const resp = await fetchAiWithTimeout('/api/ai/analyze', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...reasoningHeaders, ...croppedHeaders },
          cache: 'no-store',
          ...(signal ? { signal } : {}),
          body: JSON.stringify({
            ...basePayload,
            ...requestExtras,
          }),
        }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
        if (resp.ok) reply = await resp.json();
        else {
          const errorPayload = await readAiErrorPayload(resp);
          const outage = aiCanadaFailureMessage(resp.status, errorPayload);
          if (outage) lastAiFailureMessage = outage;
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    reply = null;
  } finally {
    if (seq === currentAiRequestSeq) {
      stopAiPanelLoading();
      if ($('pharmacist-reanalyze-btn')) $('pharmacist-reanalyze-btn').disabled = false;
    }
  }
  if (selected !== caseId || seq !== currentAiRequestSeq || openSeq !== caseOpenSeq) return;
  if (!reply?.ok) {
    text('ai-panel-status', takeAiFailureMessage('Analyse clinique indisponible pour ce dossier.'));
    return;
  }
  text('ai-panel-status', '');
  await applyAiExtractedClinical(reply, 'ai-panel-status', caseId, openSeq);
  if (selected !== caseId || seq !== currentAiRequestSeq || openSeq !== caseOpenSeq) return;
  if (images.length && !reply.visionBlocked) {
    clearCaptureImages('pharm');
    if (/capture/i.test($('pharmacist-dictate-status')?.textContent ?? '')) {
      text('pharmacist-dictate-status', '');
    }
  } else if (reply.visionBlocked) {
    text('ai-panel-status', 'L’analyse d’images côté serveur est désactivée par défaut. Confirmez le rognage des identifiants du patient ou utilisez les protocoles locaux du Québec.');
  }
  const finalFp = caseAnalysisFingerprint(selectedCase, tr);
  caseAnalysisCache.set(caseId, {
    caseId,
    fingerprint: finalFp,
    analysis: reply,
    clarificationSnapshot: clarification,
  });
  renderAiAnalysis(reply, caseId);
  applyAnalysisClinicalDrafts(reply, caseId, { isReanalyze });
  if (activeVault && !activeVault.locked && reply.source && reply.source !== 'protocol-local' && typeof activeVault.recordCommunication === 'function') {
    const recipientLabel = selfHosted
      ? `Serveur IA auto-hébergé (${selfHosted.baseUrl || 'local'})`
      : (reply.aiMeta?.providerLabel || 'IA clinique Canada (texte techniquement minimisé)');
    const legalBasis = selfHosted
      ? 'Traitement interne pharmacie (serveur local auto-hébergé)'
      : (reply.aiMeta?.strictMontreal === false
        ? 'Mandat de service (art. 77 & 78 LRSSS / art. 17 & 18.3 Loi 25)'
        : 'Mandat de service (art. 77 LRSSS / art. 18.3 Loi 25)');
    void activeVault.recordCommunication({
      caseId,
      caseCode: selectedCase?.caseCode ?? null,
      channel: selfHosted ? 'ai-self-hosted' : 'ai-clinical',
      recipient: recipientLabel,
      legalBasis,
      purpose: 'Rédaction documentaire assistée (minimisation technique — non anonymisé)',
      technicallyMinimized: true,
      payloadMinimization: 'technical-minimization-not-anonymized',
    }).then(() => renderVaultStaffAndAuditUi()).catch(() => {});
  }
}

function readLocalToolboxRefs() {
  try {
    const raw = globalThis.localStorage?.getItem(TOOLBOX_LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalToolboxRefs(items) {
  try {
    globalThis.localStorage?.setItem(TOOLBOX_LOCAL_KEY, JSON.stringify(items));
  } catch { /* storage blocked */ }
}

function readToolboxFavorites() {
  try {
    const raw = globalThis.localStorage?.getItem(TOOLBOX_FAVORITES_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeToolboxFavorites(set) {
  try {
    globalThis.localStorage?.setItem(TOOLBOX_FAVORITES_KEY, JSON.stringify([...set]));
  } catch { /* storage blocked */ }
}

let toolboxShowAll = false;

const TOOLBOX_QUICK_TOPICS = [
  { query: 'interactions', fr: 'Interactions', en: 'Interactions' },
  { query: 'Paxlovid', fr: 'Paxlovid', en: 'Paxlovid' },
  { query: 'PL 67', fr: 'PL 67', en: 'Bill 67' },
  { query: 'pénurie', fr: 'Pénuries', en: 'Shortages' },
  { query: 'vaccination', fr: 'Vaccination / PIQ', en: 'Vaccination / PIQ' },
  { query: 'grossesse allaitement', fr: 'Grossesse / Allaitement', en: 'Pregnancy / Lactation' },
  { query: 'pédiatrie', fr: 'Pédiatrie', en: 'Pediatrics' },
  { query: 'ClCr', fr: 'Rénal / ClCr', en: 'Renal / CrCl' },
  { query: 'écraser', fr: 'Écraser / Couper', en: 'Crush / Split' },
  { query: 'anticoagulation', fr: 'Anticoag', en: 'Anticoag' },
  { query: 'inhalateurs', fr: 'Inhalateurs', en: 'Inhalers' },
  { query: 'QT', fr: 'QTc', en: 'QTc' },
  { query: 'opioïdes', fr: 'Opioïdes / MME', en: 'Opioids / MME' },
  { query: 'calculateur', fr: 'Calculateurs', en: 'Calculators' },
];

function toggleToolboxFavorite(key) {
  if (!key) return;
  const favorites = readToolboxFavorites();
  if (favorites.has(key)) favorites.delete(key);
  else favorites.add(key);
  writeToolboxFavorites(favorites);
  renderToolboxCategories();
  renderToolboxResults();
}

async function ensureToolboxLoaded() {
  if (!toolboxModule) toolboxModule = await import('/relay/v1/references-catalog.js?v=20261226-tb1');
  if (!toolboxCatalog && typeof fetch === 'function') {
    const resp = await fetch('/references-catalog.json?v=20261226-tb1', { cache: 'no-store' });
    if (resp.ok) toolboxCatalog = await resp.json();
  }
  return Boolean(toolboxModule && toolboxCatalog);
}

function renderToolboxQuickTopics() {
  const host = $('toolbox-quick-topics');
  if (!host) return;
  const en = isDashEn();
  const currentQ = ($('toolbox-search')?.value ?? '').trim().toLowerCase();
  host.replaceChildren();
  for (const topic of TOOLBOX_QUICK_TOPICS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = currentQ === topic.query.toLowerCase();
    btn.className = `chip toolbox-topic-chip${isActive ? ' is-active' : ''}`;
    btn.setAttribute('aria-pressed', String(isActive));
    btn.textContent = en ? topic.en : topic.fr;
    btn.addEventListener('click', () => {
      const input = $('toolbox-search');
      if (!input) return;
      input.value = isActive ? '' : topic.query;
      toolboxActiveCategory = 'all';
      toolboxShowAll = false;
      renderToolboxQuickTopics();
      renderToolboxCategories();
      renderToolboxResults();
    });
    host.append(btn);
  }
}

function renderToolboxAuthorities() {
  const sel = $('toolbox-authority-filter');
  if (!sel || !toolboxCatalog) return;
  const en = isDashEn();
  const prev = sel.value || 'all';
  const counts = new Map();
  for (const ref of toolboxCatalog.references || []) {
    const auth = String(ref?.authority ?? '').trim();
    if (!auth) continue;
    counts.set(auth, (counts.get(auth) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr'));
  sel.replaceChildren();
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = en ? 'All sources' : 'Toutes les sources';
  sel.append(allOpt);
  for (const [auth, count] of sorted) {
    const opt = document.createElement('option');
    opt.value = auth;
    opt.textContent = `${auth} (${count})`;
    sel.append(opt);
  }
  sel.value = counts.has(prev) ? prev : 'all';
}

function renderToolboxCategories() {
  const host = $('toolbox-categories');
  if (!host || !toolboxModule) return;
  const en = isDashEn();
  const localRaw = readLocalToolboxRefs();
  const mergedList = toolboxCatalog ? toolboxModule.mergeLocalReferences(toolboxCatalog, localRaw) : [];
  const favorites = readToolboxFavorites();
  const vRefs = vaultToolboxRefs();
  const countsByCat = new Map();
  let localCount = vRefs.length;
  let favCount = vRefs.filter((r) => favorites.has(`vault:${r.id}`)).length;
  for (const item of mergedList) {
    if (item.sourceScope === 'local') localCount += 1;
    if (favorites.has(toolboxEntryKey(item))) favCount += 1;
    countsByCat.set(item.category, (countsByCat.get(item.category) || 0) + 1);
  }
  host.replaceChildren();
  const categories = [
    { id: 'all', label: en ? 'All' : 'Toutes', count: mergedList.length + vRefs.length },
    { id: 'favorites', label: en ? 'Favorites' : 'Favoris', count: favCount },
    ...(Array.isArray(toolboxCatalog?.categories)
      ? toolboxCatalog.categories.map((cat) => ({
          id: cat.id,
          label: (en ? (cat.label?.en || cat.label?.fr) : (cat.label?.fr || cat.label?.en)) || cat.id,
          count: countsByCat.get(cat.id) || 0,
        }))
      : []),
    { id: 'local', label: en ? 'Your references' : 'Vos références', count: localCount },
  ];
  for (const cat of categories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip template-chip toolbox-cat-chip';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(toolboxActiveCategory === cat.id));
    btn.append(
      document.createTextNode(cat.label || cat.id),
      el('span', 'toolbox-cat-count', String(cat.count)),
    );
    btn.addEventListener('click', () => {
      toolboxActiveCategory = cat.id;
      toolboxShowAll = false;
      renderToolboxCategories();
      renderToolboxResults();
    });
    host.append(btn);
  }
}

function toolboxEntryKey(entry) {
  return String(entry?.id || entry?.url || '');
}

function vaultToolboxRefs() {
  const refs = activeVault?.tools?.references;
  return Array.isArray(refs) ? refs : [];
}

function dataUrlToObjectUrl(dataUrl) {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl ?? ''));
  if (!match) return null;
  const mime = match[1] || 'application/octet-stream';
  const isBase64 = Boolean(match[2]);
  try {
    let bytes;
    if (isBase64) {
      const bin = atob(match[3]);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
}

async function openVaultReference(ref) {
  if (!ref?.id) return;
  text('toolbox-custom-status', 'Ouverture du fichier…');
  try {
    const reply = await api('pharmacy-reference-file', { id: ref.id });
    if (!reply?.ok || !reply.dataUrl) {
      text('toolbox-custom-status', 'Fichier introuvable dans le dossier local.');
      return;
    }
    const url = dataUrlToObjectUrl(reply.dataUrl);
    if (!url) {
      text('toolbox-custom-status', 'Format de fichier illisible.');
      return;
    }
    globalThis.open?.(url, '_blank', 'noopener');
    globalThis.setTimeout?.(() => URL.revokeObjectURL(url), 60_000);
    text('toolbox-custom-status', '');
  } catch {
    text('toolbox-custom-status', 'Ouverture impossible.');
  }
}

async function removeVaultReference(ref) {
  if (!ref?.id) return;
  const reply = await api('pharmacy-reference-remove', { id: ref.id });
  if (!reply?.ok) {
    text('toolbox-custom-status', 'Suppression impossible.');
    return;
  }
  renderToolboxResults();
  text('toolbox-custom-status', 'Référence retirée du dossier synchronisé.');
}

function renderToolboxCard(entry, { favorites, en, isGatedAccess }) {
  const li = document.createElement('li');
  li.className = 'toolbox-item';
  const top = el('div', 'toolbox-item-head');
  const key = toolboxEntryKey(entry);
  const star = document.createElement('button');
  star.type = 'button';
  star.className = `ghost compact-btn toolbox-star${favorites.has(key) ? ' is-favorite' : ''}`;
  star.textContent = favorites.has(key) ? '★' : '☆';
  star.title = favorites.has(key)
    ? (en ? 'Remove from favorites' : 'Retirer des favoris')
    : (en ? 'Add to favorites' : 'Ajouter aux favoris');
  star.setAttribute('aria-label', `${star.title} : ${entry.title}`);
  star.setAttribute('aria-pressed', String(favorites.has(key)));
  star.addEventListener('click', () => toggleToolboxFavorite(key));
  top.append(star);

  if (typeof entry.url === 'string' && entry.url.startsWith('https://')) {
    const a = document.createElement('a');
    a.className = 'toolbox-item-link';
    a.href = entry.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = entry.title;
    if (entry.isPdf) {
      a.append(' ', el('span', 'toolbox-pdf-pill', 'PDF'));
    }
    a.append(el('span', 'toolbox-ext-arrow', ' ↗'));
    top.append(a);
  } else {
    top.append(el('strong', 'toolbox-item-link', entry.title));
  }
  li.append(top);

  if (entry.summary) {
    li.append(el('p', 'small muted toolbox-item-summary', entry.summary));
  }

  const foot = el('div', 'toolbox-item-foot');
  const badges = el('div', 'toolbox-item-badges');
  if (entry.authority) badges.append(el('span', 'section-role-badge toolbox-auth-badge', entry.authority));
  if (isGatedAccess(entry)) {
    badges.append(el('span', 'section-role-badge toolbox-access-badge is-gated', en ? 'Free account' : 'Compte requis'));
  } else {
    badges.append(el('span', 'section-role-badge toolbox-access-badge is-open', en ? 'Open' : 'Libre'));
  }
  const visibleTags = (Array.isArray(entry.tags) ? entry.tags : [])
    .filter((t) => t && t.toLowerCase() !== String(entry.authority ?? '').toLowerCase() && t.length <= 26)
    .slice(0, 3);
  for (const tag of visibleTags) {
    const tagBtn = document.createElement('button');
    tagBtn.type = 'button';
    tagBtn.className = 'toolbox-tag-chip';
    tagBtn.textContent = tag;
    tagBtn.title = en ? `Filter by ${tag}` : `Filtrer par « ${tag} »`;
    tagBtn.addEventListener('click', () => {
      if ($('toolbox-search')) $('toolbox-search').value = tag;
      toolboxActiveCategory = 'all';
      toolboxShowAll = false;
      renderToolboxQuickTopics();
      renderToolboxCategories();
      renderToolboxResults();
    });
    badges.append(tagBtn);
  }
  foot.append(badges);

  if (entry.sourceScope === 'local') {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost compact-btn';
    del.textContent = en ? 'Delete' : 'Supprimer';
    del.addEventListener('click', () => {
      const remaining = readLocalToolboxRefs().filter((item) => item?.url !== entry.url);
      writeLocalToolboxRefs(remaining);
      renderToolboxCategories();
      renderToolboxResults();
    });
    foot.append(del);
  }
  li.append(foot);
  return li;
}

function renderToolboxResults() {
  const list = $('toolbox-results');
  if (!list || !toolboxModule || !toolboxCatalog) return;
  const localRaw = readLocalToolboxRefs();
  const mergedList = toolboxModule.mergeLocalReferences(toolboxCatalog, localRaw);
  const favorites = readToolboxFavorites();
  const query = ($('toolbox-search')?.value ?? '').trim();
  const rawAccess = $('toolbox-access-filter')?.value || 'all';
  const rawAuthority = $('toolbox-authority-filter')?.value || 'all';
  const authority = rawAuthority === 'all' ? null : rawAuthority;
  const accessType = rawAccess === 'all'
    ? null
    : (rawAccess === 'open' ? 'public' : (rawAccess === 'restricted' ? 'free-account-required' : rawAccess));

  if ($('toolbox-search-clear')) $('toolbox-search-clear').hidden = !query;
  const hasAnyFilter = Boolean(query || authority || accessType || toolboxActiveCategory !== 'all');
  if ($('toolbox-reset-filters')) $('toolbox-reset-filters').hidden = !hasAnyFilter;

  let matches;
  if (toolboxActiveCategory === 'local') {
    matches = toolboxModule.searchReferences({ references: mergedList.filter((e) => e.sourceScope === 'local') }, { query, accessType, authority });
  } else if (toolboxActiveCategory === 'favorites') {
    matches = toolboxModule.searchReferences({
      references: mergedList.filter((e) => favorites.has(toolboxEntryKey(e))),
    }, { query, accessType, authority });
  } else {
    matches = toolboxModule.searchReferences({ references: mergedList }, {
      query,
      category: toolboxActiveCategory === 'all' ? null : toolboxActiveCategory,
      accessType,
      authority,
    });
  }

  // Pharmacy-owned files stored in the encrypted sync folder (not just URL bookmarks).
  const vaultRefs = vaultToolboxRefs().filter((ref) => {
    if (authority) return false;
    if (toolboxActiveCategory === 'favorites') return favorites.has(`vault:${ref.id}`);
    if (!['all', 'local'].includes(toolboxActiveCategory)) return false;
    if (!query) return true;
    const hay = `${ref.title ?? ''} ${ref.authority ?? ''} ${ref.summary ?? ''}`.toLowerCase();
    return hay.includes(query.toLowerCase());
  });

  const en = isDashEn();
  const totalRefs = matches.length + vaultRefs.length;
  text('toolbox-count', en
    ? `${totalRefs} reference${totalRefs > 1 ? 's' : ''}`
    : `${totalRefs} référence${totalRefs > 1 ? 's' : ''}`);
  list.replaceChildren();
  const showAllWrap = $('toolbox-show-all-wrap');
  const showAllBtn = $('toolbox-show-all-btn');
  if (showAllWrap) showAllWrap.hidden = true;

  if (!matches.length && !vaultRefs.length) {
    list.append(el('li', 'muted small toolbox-empty-state', en ? 'No reference found for this filter.' : 'Aucune référence trouvée pour ce filtre.'));
    return;
  }
  const isGatedAccess = (e) => e?.accessType === 'free-account-required' || e?.accessType === 'restricted';

  // When searching, keep relevance order (with favorites boosted slightly? Keep exact search relevance first!).
  // When browsing without query, place favorites and open-access tools first.
  const orderedMatches = query
    ? matches
    : [...matches].sort((a, b) => {
        const favDiff = Number(favorites.has(toolboxEntryKey(b))) - Number(favorites.has(toolboxEntryKey(a)));
        if (favDiff !== 0) return favDiff;
        return Number(isGatedAccess(a)) - Number(isGatedAccess(b));
      });

  const INITIAL_LIMIT = 60;
  const shouldGroupByCategory = toolboxActiveCategory === 'all' && !query && !authority && !accessType;

  if (shouldGroupByCategory) {
    const catById = new Map((toolboxCatalog.categories || []).map((c) => [c.id, c]));
    const groups = new Map();
    for (const item of orderedMatches) {
      const gid = item.sourceScope === 'local' ? 'local' : (item.category || 'references-rapides');
      if (!groups.has(gid)) groups.set(gid, []);
      groups.get(gid).push(item);
    }
    const order = [
      'local',
      'info-medicaments',
      'outils-cliniques',
      'lignes-directrices',
      'populations-particulieres',
      'pratique-qc',
      'references-rapides',
      'algorithmes',
    ];
    let rendered = 0;
    const limit = toolboxShowAll ? Infinity : INITIAL_LIMIT;
    for (const gid of order) {
      const items = groups.get(gid);
      if (!items || !items.length) continue;
      if (rendered >= limit) break;
      const cat = catById.get(gid);
      const headingLabel = gid === 'local'
        ? (en ? 'Your references' : 'Vos références')
        : ((en ? (cat?.label?.en || cat?.label?.fr) : (cat?.label?.fr || cat?.label?.en)) || gid);
      const headerLi = document.createElement('li');
      headerLi.className = 'toolbox-group-heading';
      headerLi.append(
        el('span', '', headingLabel),
        el('span', 'toolbox-group-count', String(items.length)),
      );
      list.append(headerLi);
      for (const entry of items) {
        if (rendered >= limit) break;
        list.append(renderToolboxCard(entry, { favorites, en, isGatedAccess }));
        rendered += 1;
      }
    }
    if (!toolboxShowAll && orderedMatches.length > rendered && showAllWrap && showAllBtn) {
      const remaining = orderedMatches.length - rendered;
      showAllBtn.textContent = en
        ? `Show all remaining references (+${remaining})`
        : `Afficher toutes les références (+${remaining})`;
      showAllWrap.hidden = false;
    }
  } else {
    const visible = toolboxShowAll ? orderedMatches : orderedMatches.slice(0, INITIAL_LIMIT);
    for (const entry of visible) {
      list.append(renderToolboxCard(entry, { favorites, en, isGatedAccess }));
    }
    if (!toolboxShowAll && orderedMatches.length > INITIAL_LIMIT && showAllWrap && showAllBtn) {
      const remaining = orderedMatches.length - INITIAL_LIMIT;
      showAllBtn.textContent = en
        ? `Show all remaining references (+${remaining})`
        : `Afficher toutes les références (+${remaining})`;
      showAllWrap.hidden = false;
    }
  }

  for (const ref of vaultRefs.slice(0, 60)) {
    const li = document.createElement('li');
    li.className = 'toolbox-item';
    const top = el('div', 'toolbox-item-head');
    const key = `vault:${ref.id}`;
    const star = document.createElement('button');
    star.type = 'button';
    star.className = `ghost compact-btn toolbox-star${favorites.has(key) ? ' is-favorite' : ''}`;
    star.textContent = favorites.has(key) ? '★' : '☆';
    star.title = favorites.has(key)
      ? (en ? 'Remove from favorites' : 'Retirer des favoris')
      : (en ? 'Add to favorites' : 'Ajouter aux favoris');
    star.setAttribute('aria-label', `${star.title} : ${ref.title || ref.fileName || ''}`);
    star.setAttribute('aria-pressed', String(favorites.has(key)));
    star.addEventListener('click', () => toggleToolboxFavorite(key));
    top.append(star, el('strong', 'toolbox-item-link', ref.title || ref.fileName || (en ? 'Reference' : 'Référence')));
    li.append(top);
    if (ref.summary) li.append(el('p', 'small muted toolbox-item-summary', ref.summary));
    const foot = el('div', 'toolbox-item-foot');
    const badges = el('div', 'toolbox-item-badges');
    badges.append(el('span', 'section-role-badge toolbox-auth-badge', ref.authority || (en ? 'Local folder' : 'Dossier local')));
    badges.append(el('span', 'section-role-badge toolbox-access-badge is-open', en ? 'Synced file' : 'Fichier synchronisé'));
    foot.append(badges);
    const acts = el('div', 'toolbox-item-actions');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'ghost compact-btn';
    open.textContent = en ? 'Open' : 'Ouvrir';
    open.addEventListener('click', () => openVaultReference(ref));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost compact-btn';
    del.textContent = en ? 'Delete' : 'Supprimer';
    del.addEventListener('click', () => removeVaultReference(ref));
    acts.append(open, del);
    foot.append(acts);
    li.append(foot);
    list.append(li);
  }
}

async function openToolboxDialog() {
  const en = isDashEn();
  toolboxShowAll = false;
  showModal($('toolbox-dialog'), true);
  text('toolbox-count', en ? 'Loading catalog…' : 'Chargement du catalogue…');
  try {
    const ok = await ensureToolboxLoaded();
    if (!ok) {
      text('toolbox-count', en ? 'Clinical catalog unavailable.' : 'Catalogue clinique indisponible.');
      return;
    }
    renderToolboxAuthorities();
    renderToolboxQuickTopics();
    renderToolboxCategories();
    renderToolboxResults();
    $('toolbox-search')?.focus?.();
  } catch {
    text('toolbox-count', en ? 'Clinical catalog unavailable.' : 'Catalogue clinique indisponible.');
  }
}

async function saveSettings(accept, callbacks) {
  if (!terms?.ok) return false;
  const reply = await api('pharmacy-settings', { callbacks, ...(accept ? { accept: terms.hash } : {}) });
  if (reply.ok) await settings();
  return reply.ok;
}

function onClick(id, work) {
  const node = $(id);
  if (!node) return;
  node.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    node.disabled = true;
    result('');
    try { await work(); } finally { busy = false; node.disabled = false; }
  });
}

function setupSplitter() {
  const splitter = $('splitter');
  const layoutEl = document.querySelector?.('.dashboard-wrap .schedule-layout');
  const quickEl = $('quick-panel');
  const calEl = $('month-calendar');
  if (!splitter || !layoutEl) return;

  const MIN_CAL = 160;
  const MAX_CAL = 380;
  const DEFAULT_CAL = 215;
  const MIN_QUICK = 180;
  let currentCal = DEFAULT_CAL;
  let anchorTotal = null;

  const isStacked = () => (
    typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1180px)')?.matches
  );

  const getViewportBudget = () => (
    typeof window !== 'undefined' && window.innerHeight > 0
      ? Math.round(window.innerHeight - 126)
      : 0
  );

  const measureBaseTotal = () => {
    const qh = quickEl?.getBoundingClientRect?.().height ?? 0;
    const ch = calEl?.getBoundingClientRect?.().height ?? 0;
    if (!(qh > 0 && ch > 0)) return 0;
    const raw = Math.round(qh + Math.max(ch, DEFAULT_CAL));
    const vp = getViewportBudget();
    return vp > 0 ? Math.min(raw, vp) : raw;
  };

  const clampCal = (value, totalOverride = null) => {
    const vp = getViewportBudget();
    const rawBudget = totalOverride ?? anchorTotal ?? measureBaseTotal();
    const budget = vp > 0 && rawBudget > 0 ? Math.min(rawBudget, vp) : rawBudget;
    const dynamicMax = budget > 0
      ? Math.max(MIN_CAL, Math.min(MAX_CAL, Math.round(budget - MIN_QUICK)))
      : MAX_CAL;
    return Math.max(MIN_CAL, Math.min(dynamicMax, Math.round(value)));
  };

  const resetSplit = () => {
    anchorTotal = null;
    layoutEl.style.removeProperty('--schedule-calendar-height');
    layoutEl.style.removeProperty('--schedule-quick-max-height');
    splitter.setAttribute('aria-valuenow', String(DEFAULT_CAL));
  };

  const setCalendarHeight = (value, { totalOverride = null } = {}) => {
    if (isStacked()) {
      resetSplit();
      return;
    }
    const vp = getViewportBudget();
    const rawTotal = totalOverride ?? anchorTotal ?? measureBaseTotal();
    const baseTotal = vp > 0 && rawTotal > 0 ? Math.min(rawTotal, vp) : rawTotal;
    const height = clampCal(value, baseTotal || null);
    currentCal = height;
    layoutEl.style.setProperty('--schedule-calendar-height', `${height}px`);
    if (height > DEFAULT_CAL && baseTotal > 0) {
      anchorTotal = baseTotal;
      layoutEl.style.setProperty('--schedule-quick-max-height', `${Math.max(MIN_QUICK, Math.round(baseTotal - height))}px`);
    } else {
      anchorTotal = null;
      layoutEl.style.removeProperty('--schedule-quick-max-height');
    }
    splitter.setAttribute('aria-valuenow', String(height));
    const maxNow = clampCal(MAX_CAL, baseTotal || null);
    splitter.setAttribute('aria-valuemax', String(maxNow));
  };

  let drag = null;
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (isStacked()) return;
    const qh = quickEl?.getBoundingClientRect?.().height ?? 0;
    const ch = calEl?.getBoundingClientRect?.().height;
    const measured = Number.isFinite(ch) && ch > 0 ? ch : currentCal;
    const total = anchorTotal ?? (qh > 0 ? Math.round(qh + Math.max(measured, DEFAULT_CAL)) : 0);
    drag = {
      y: event.clientY,
      height: measured,
      total,
    };
    splitter.setPointerCapture?.(event.pointerId);
    splitter.focus?.({ preventScroll: true });
    event.preventDefault();
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!drag) return;
    setCalendarHeight(drag.height + drag.y - event.clientY, { totalOverride: drag.total || null });
  });
  for (const evType of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    splitter.addEventListener(evType, () => { drag = null; });
  }
  splitter.addEventListener('keydown', (event) => {
    const current = Number(splitter.getAttribute('aria-valuenow')) || currentCal;
    const step = 16;
    const map = {
      ArrowUp: current + step,
      ArrowDown: current - step,
      Home: MIN_CAL,
      End: MAX_CAL,
    };
    if (map[event.key] === undefined) return;
    event.preventDefault();
    setCalendarHeight(map[event.key]);
  });
  globalThis.addEventListener?.('resize', () => {
    if (isStacked()) {
      resetSplit();
    } else {
      anchorTotal = null;
      setCalendarHeight(currentCal);
    }
  });
}

async function refreshAll() {
  await Promise.all([loadCases(), loadFollowUps()]);
  listCases();
  renderMonth();
  renderSchedule();
  renderHistory();
  populateSlotSelect('quick-time', $('quick-date')?.value || selectedDay, selectedSlotStartsAt);
  renderSettingsStats();
  if (activeVault) {
    renderVaultStorageMeta();
    updateChatBadge();
  }
}

function isEditingInsideCaseDetail() {
  const detail = $('case-detail');
  if (!detail || detail.hidden) return false;
  const active = document.activeElement;
  if (!active || !detail.contains?.(active)) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function swapClaimCase(value) {
  return String(value).replace(/[A-Za-z]/g, (ch) => (ch <= 'Z' ? ch.toLowerCase() : ch.toUpperCase()));
}

function extractClaimRefInput(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (typeof vaultModules?.extractQrPayload === 'function') {
    const extracted = vaultModules.extractQrPayload(value);
    if (extracted) return extracted;
  }
  if (/^PS(?:Q1|V1):[A-Za-z0-9_-]+$/.test(value)) return value;
  if (/^[a-f0-9]{64}$/.test(value)) return value;
  const fromParams = (rawQuery) => {
    const clean = String(rawQuery ?? '').replace(/^[?#]/, '');
    if (!clean) return '';
    const params = new URLSearchParams(clean);
    const q = (params.get('q') ?? '').trim();
    if (/^PSQ1:[A-Za-z0-9_-]+$/.test(q)) return q;
    const v = (params.get('v') ?? '').trim();
    if (/^PSV1:[A-Za-z0-9_-]+$/.test(v)) return v;
    const r = (params.get('r') ?? '').trim();
    if (/^[a-f0-9]{64}$/.test(r)) return r;
    return '';
  };
  if (value.startsWith('#') || value.startsWith('q=') || value.startsWith('v=') || value.startsWith('r=')) {
    const found = fromParams(value);
    if (found) return found;
  }
  try {
    const parsed = new URL(value);
    const found = fromParams(parsed.hash) || fromParams(parsed.search);
    if (found) return found;
  } catch { /* ignore non-URL */ }
  const directToken = value.match(/(?:^|[^A-Za-z0-9_-])(PS(?:Q1|V1))(?::|%3[Aa]|[Éé])([A-Za-z0-9_-]{16,})(?=$|[\s&#/é])/);
  if (directToken) return `${directToken[1]}:${directToken[2]}`;
  const capsToken = value.match(/(?:^|[^A-Za-z0-9_-])(ps(?:q1|v1))(?::|%3[Aa]|[Éé])([A-Za-z0-9_-]{16,})(?=$|[\s&#/é])/);
  if (capsToken) return `${capsToken[1].toUpperCase()}:${swapClaimCase(capsToken[2])}`;
  const relayMatch = value.match(/(?:^|[^A-Za-z0-9_-])(?:r|case|R|CASE)=([a-fA-F0-9]{64})(?=$|[\s&#])/);
  if (relayMatch) return relayMatch[1].toLowerCase();
  if (/^[A-F0-9]{64}$/.test(value)) return value.toLowerCase();
  return '';
}

function isPinQrInput(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return false;
  if (/^PSQ1:/.test(raw)) return true;
  return extractClaimRefInput(raw).startsWith('PSQ1:');
}

function updateClaimPinVisibility() {
  const pinField = $('claim-pin-field');
  if (!pinField) return;
  const val = ($('claim-ref')?.value ?? '').trim();
  pinField.hidden = !isPinQrInput(val);
}

function stopClaimScanner() {
  scanActive = false;
  if (scanStream) {
    for (const track of scanStream.getTracks?.() ?? []) track.stop?.();
    scanStream = null;
  }
  const video = $('claim-scanner-video');
  if (video && 'srcObject' in video) video.srcObject = null;
  if ($('claim-scanner-box')) $('claim-scanner-box').hidden = true;
}

function renderVaultStorageMeta(status = null) {
  if (!activeVault) return;
  const en = isDashEn();
  const s = status ?? {
    revision: activeVault.revision,
    cases: activeVault.cases.size,
    followUps: activeVault.followUps.size,
    lastSyncedAt: activeVault.lastSyncedAt,
    adapterLabel: activeVault.adapter?.label,
    remoteState: activeVault.adapter?.remoteState,
  };
  const when = s.lastSyncedAt ? timeLabel(new Date(s.lastSyncedAt)) : '—';
  const rState = s.remoteState ?? activeVault.adapter?.remoteState;
  const remoteSuffix = en
    ? (rState === 'offline'
      ? ' · Remote offline'
      : (rState === 'unauthorized' ? ' · Remote access revoked' : (rState === 'synced' ? ' · Remote synced' : '')))
    : (rState === 'offline'
      ? ' · Distant hors ligne'
      : (rState === 'unauthorized' ? ' · Accès à distance révoqué' : (rState === 'synced' ? ' · Distant synchronisé' : '')));
  const rawAdapterLabel = s.adapterLabel ?? activeVault.adapter?.label ?? (en ? 'Folder' : 'Dossier');
  const displayAdapterLabel = (en && rawAdapterLabel === 'Ce navigateur (IndexedDB local)')
    ? 'This browser (local IndexedDB)'
    : rawAdapterLabel;
  text('vault-storage-meta', en
    ? `${displayAdapterLabel} · Revision ${s.revision ?? 0} · ${s.cases ?? 0} consultation(s) · ${s.followUps ?? 0} follow-up(s) · Last sync ${when}${remoteSuffix}`
    : `${displayAdapterLabel} · Révision ${s.revision ?? 0} · ${s.cases ?? 0} consultation(s) · ${s.followUps ?? 0} suivi(s) · Dernière synchro ${when}${remoteSuffix}`);
}

let syncPillDelayTimer = null;

function updateVaultSyncUi(status) {
  lastVaultSyncStatus = status ?? lastVaultSyncStatus;
  const pill = $('vault-sync-pill');
  const syncText = $('vault-sync-text');
  const refreshBtn = $('vault-sync-refresh');
  const syncing = status?.state === 'syncing';
  const setRefreshSpinning = (spinning) => {
    if (!refreshBtn) return;
    refreshBtn.classList?.toggle?.('is-spinning', spinning);
    if (spinning) refreshBtn.setAttribute('aria-busy', 'true');
    else refreshBtn.removeAttribute('aria-busy');
  };
  setRefreshSpinning(syncing);
  if (!pill || !syncText) return;
  const en = isDashEn();
  if (syncPillDelayTimer) {
    globalThis.clearTimeout?.(syncPillDelayTimer);
    syncPillDelayTimer = null;
  }
  if (syncing) {
    const isCurrentlySynced = Boolean(pill.classList?.contains('is-synced'));
    if (isCurrentlySynced || status?.background) {
      syncPillDelayTimer = globalThis.setTimeout?.(() => {
        syncPillDelayTimer = null;
        const p = $('vault-sync-pill');
        const t = $('vault-sync-text');
        if (!p || !t) return;
        p.classList?.remove('is-synced', 'is-syncing', 'is-offline');
        p.classList?.add('is-syncing');
        t.textContent = isDashEn() ? 'Syncing…' : 'Synchronisation…';
      }, 500) ?? null;
    } else {
      pill.classList?.remove('is-synced', 'is-syncing', 'is-offline');
      pill.classList?.add('is-syncing');
      syncText.textContent = en ? 'Syncing…' : 'Synchronisation…';
    }
    renderVaultStorageMeta(status);
    return;
  }
  pill.classList?.remove('is-synced', 'is-syncing', 'is-offline');
  if (status?.state === 'offline' || status?.state === 'error') {
    pill.classList?.add('is-offline');
    syncText.textContent = en ? 'Sync paused' : 'Synchronisation interrompue';
  } else {
    pill.classList?.add('is-synced');
    syncText.textContent = en ? 'Synced' : 'Synchronisé';
  }
  renderVaultStorageMeta(status);
}

function downloadBackupFile(content, fileName, mimeType = 'application/json;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body?.append?.(anchor);
  anchor.click?.();
  anchor.remove?.();
  globalThis.setTimeout?.(() => URL.revokeObjectURL(url), 10_000);
}

const STAFF_ROLE_LABELS = Object.freeze({
  pharmacist: 'Pharmacien(ne)',
  atp: 'ATP / Technicien(ne)',
  intern: 'Interne / Stagiaire',
  resident: 'Résident(e)',
  student: 'Étudiant(e)',
  admin: 'Administration',
});

let pendingStaffDialogId = '';
let editingStaffId = '';
let pendingStaffDialogMode = 'select';

function clearStaffDialogCreateInputs() {
  for (const id of [
    'vault-staff-dialog-name',
    'vault-staff-dialog-initials',
    'vault-staff-dialog-license',
    'vault-staff-dialog-new-pin',
    'vault-staff-dialog-new-pin-confirm',
  ]) {
    if ($(id)) $(id).value = '';
  }
  if ($('vault-staff-dialog-role')) $('vault-staff-dialog-role').value = 'pharmacist';
}

function setStaffDialogMode(mode, members = []) {
  pendingStaffDialogMode = mode === 'create' ? 'create' : 'select';
  text('vault-staff-dialog-status', '');
  const isCreate = pendingStaffDialogMode === 'create';
  if ($('vault-staff-select-view')) $('vault-staff-select-view').hidden = isCreate;
  if ($('vault-staff-create-bar')) $('vault-staff-create-bar').hidden = isCreate;
  if ($('vault-staff-select-confirm')) $('vault-staff-select-confirm').hidden = isCreate;
  if ($('vault-staff-create-view')) $('vault-staff-create-view').hidden = !isCreate;
  if ($('vault-staff-create-confirm')) $('vault-staff-create-confirm').hidden = !isCreate;
  if ($('vault-staff-create-back')) $('vault-staff-create-back').hidden = !isCreate || members.length === 0;
  if (isCreate) {
    clearStaffDialogCreateInputs();
    $('vault-staff-dialog-name')?.focus?.();
  } else {
    updateStaffDialogPinVisibility(members);
    const selectedMember = members.find((m) => m.id === pendingStaffDialogId) ?? null;
    if (selectedMember?.hasPin) $('vault-staff-pin-input')?.focus?.();
  }
}

function isStaffSelectionMandatory() {
  return Boolean(activeVault && !activeVault.locked && activeVault.requiresStaffSelection?.());
}

function isCurrentUserSettingsAdmin() {
  if (!activeVault || activeVault.locked) return true;
  if (typeof activeVault.isCurrentActorAdmin !== 'function') return true;
  return activeVault.isCurrentActorAdmin();
}

function syncSettingsAdminGate() {
  const gate = $('settings-admin-gate');
  const content = $('settings-admin-content');
  if (!gate || !content) return;
  const isVault = Boolean(activeVault && !activeVault.locked);
  const allowed = !isVault || isCurrentUserSettingsAdmin();
  gate.hidden = allowed;
  content.hidden = !allowed;
  if ($('settings-save-footer')) {
    $('settings-save-footer').hidden = isVault || !allowed;
  }
  const whoEl = $('settings-admin-gate-who');
  if (whoEl && !allowed) {
    const en = isDashEn();
    const actor = activeVault?.currentActorMeta?.();
    whoEl.textContent = actor?.name
      ? (en ? `Signed in as: ${actor.name} (standard account)` : `Connecté en tant que : ${actor.name} (compte standard)`)
      : (en ? 'No administrator account signed in.' : 'Aucun compte administrateur connecté.');
  }
}

function closeStaffAccountMenu() {
  const menu = $('staff-account-menu');
  const btn = $('vault-active-staff-btn');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function syncActiveStaffTopbar() {
  const btn = $('vault-active-staff-btn');
  const menu = $('staff-account-menu');
  const switchItem = $('staff-menu-switch-user');
  const divider = $('staff-menu-divider');
  if (!btn) {
    syncSettingsAdminGate();
    return;
  }
  const hasVault = Boolean(activeVault && !activeVault.locked);
  const dashboardOpen = Boolean($('dashboard') && !$('dashboard').hidden);
  const show = hasVault || (!activeVault && dashboardOpen);
  btn.hidden = !show;
  if (!show) {
    closeStaffAccountMenu();
    syncSettingsAdminGate();
    return;
  }
  const en = isDashEn();
  const actor = hasVault ? activeVault.currentActorMeta?.() : null;
  btn.classList?.add?.('staff-user-chip');
  btn.replaceChildren();
  const avatar = document.createElement('span');
  avatar.className = actor ? 'staff-avatar' : 'staff-avatar is-empty';
  avatar.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'staff-user-name';
  const caret = document.createElement('span');
  caret.className = 'staff-user-caret';
  caret.setAttribute('aria-hidden', 'true');
  caret.textContent = '▾';
  if (actor) {
    const fallbackInit = String(actor.name || '')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0] || '')
      .join('')
      .toUpperCase() || '?';
    avatar.textContent = (actor.initials || fallbackInit).slice(0, 3);
    label.textContent = actor.name;
    const tip = en ? `Account menu (${actor.name})` : `Menu du compte (${actor.name})`;
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
  } else if (hasVault) {
    avatar.textContent = '•';
    label.textContent = en ? 'Select user' : 'Choisir un utilisateur';
    const tip = en ? 'User menu — select user or sign out' : 'Menu utilisateur — s’identifier ou se déconnecter';
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
  } else {
    avatar.textContent = 'Rx';
    label.textContent = currentPharmacy?.name || (en ? 'Pharmacy' : 'Pharmacie');
    const tip = en ? 'Pharmacy session menu' : 'Menu de session de la pharmacie';
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
  }
  btn.append(avatar, label, caret);
  if (switchItem) {
    switchItem.hidden = !hasVault;
    switchItem.textContent = actor
      ? (en ? 'Switch user' : 'Changer d’utilisateur')
      : (en ? 'Select user' : 'Choisir un utilisateur');
  }
  if (divider) divider.hidden = !hasVault;
  if (menu && menu.hidden) btn.setAttribute('aria-expanded', 'false');
  labChatController?.syncStaffActor?.(actor ?? null);
  syncSettingsAdminGate();
}

function updateStaffDialogPinVisibility(members) {
  const wrap = $('vault-staff-pin-wrap');
  const input = $('vault-staff-pin-input');
  const selectedMember = members.find((m) => m.id === pendingStaffDialogId) ?? null;
  const needsPin = Boolean(selectedMember?.hasPin);
  if (wrap) wrap.hidden = !needsPin;
  if (input && !needsPin) input.value = '';
}

function openStaffSelectorDialog(preselectId = '', { mode = '' } = {}) {
  const dlg = $('vault-staff-dialog');
  if (!dlg || !activeVault || activeVault.locked) return;
  const members = activeVault.listStaffMembers?.() ?? [];
  const listHost = $('vault-staff-select-list');
  text('vault-staff-dialog-status', '');
  if ($('vault-staff-pin-input')) $('vault-staff-pin-input').value = '';
  const activeActor = activeVault.currentActorMeta?.();
  pendingStaffDialogId = (preselectId && members.some((m) => m.id === preselectId))
    ? preselectId
    : (activeActor?.id && members.some((m) => m.id === activeActor.id) ? activeActor.id : (members[0]?.id || ''));

  if (listHost) {
    const en = isDashEn();
    const roleEn = {
      pharmacist: 'Pharmacist',
      atp: 'Technician / ATP',
      intern: 'Intern / Trainee',
      resident: 'Resident',
      student: 'Student',
      admin: 'Administration',
    };
    if (!members.length) {
      const emptyNote = el('p', 'small muted', en
        ? 'No team member configured yet. Create your profile below.'
        : 'Aucun membre configuré pour l’instant. Créez votre profil ci-dessous.');
      listHost.replaceChildren(emptyNote);
    } else {
      const buttons = members.map((member) => {
        const optionBtn = document.createElement('button');
        optionBtn.type = 'button';
        optionBtn.className = 'staff-select-option';
        optionBtn.setAttribute('role', 'radio');
        optionBtn.dataset.staffId = member.id;
        optionBtn.setAttribute('aria-checked', member.id === pendingStaffDialogId ? 'true' : 'false');
        const title = el('strong', '', member.initials ? `${member.name} (${member.initials})` : member.name);
        const roleLabel = en ? (roleEn[member.role] || member.role) : (STAFF_ROLE_LABELS[member.role] || member.role);
        const metaParts = [roleLabel];
        if (member.isAdmin) metaParts.push('Admin');
        if (member.licenseNumber) metaParts.push(`OPQ ${member.licenseNumber}`);
        if (member.hasPin) metaParts.push(en ? 'PIN required' : 'NIP requis');
        const metaSpan = el('span', 'small muted', metaParts.join(' · '));
        optionBtn.append(title, metaSpan);
        optionBtn.addEventListener('click', () => {
          pendingStaffDialogId = member.id;
          for (const sib of listHost.querySelectorAll('.staff-select-option')) {
            sib.setAttribute('aria-checked', sib.dataset.staffId === pendingStaffDialogId ? 'true' : 'false');
          }
          text('vault-staff-dialog-status', '');
          updateStaffDialogPinVisibility(members);
          if (member.hasPin) $('vault-staff-pin-input')?.focus?.();
        });
        return optionBtn;
      });
      listHost.replaceChildren(...buttons);
    }
  }
  const resolvedMode = mode === 'create' || members.length === 0 ? 'create' : 'select';
  setStaffDialogMode(resolvedMode, members);
  const mandatory = isStaffSelectionMandatory();
  dlg.dataset.mandatory = mandatory ? 'true' : 'false';
  if ($('vault-staff-dialog-close')) $('vault-staff-dialog-close').hidden = mandatory;
  if ($('vault-staff-dialog-lock')) $('vault-staff-dialog-lock').hidden = !mandatory;
  if ($('vault-staff-select-confirm')) $('vault-staff-select-confirm').disabled = members.length === 0;
  try {
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', 'open');
    }
  } catch {
    dlg.setAttribute('open', 'open');
  }
}

function renderArt77MandateUi() {
  const statusBox = $('ai-art77-status-box');
  if (!activeVault || activeVault.locked || typeof activeVault.getArt77Mandate !== 'function') {
    if (statusBox) statusBox.hidden = true;
    return;
  }
  const en = isDashEn();
  const state = activeVault.getArt77Mandate();
  const record = state.record;
  const isLive = Boolean(activeVault.isLivePatientMode?.());
  const hasRelay = Boolean(activeVault.hasComplianceConsent?.('zeroKnowledgeRelay'));
  const hasSms = Boolean(activeVault.hasComplianceConsent?.('smsLink'));
  if ($('posters-compliance-gate')) $('posters-compliance-gate').hidden = !isLive || hasRelay;
  if ($('settings-qr-compliance-gate')) $('settings-qr-compliance-gate').hidden = !isLive || hasRelay;
  if ($('vault-remote-compliance-gate')) $('vault-remote-compliance-gate').hidden = hasRelay;
  const curSmsDraft = selectedSmsProviderDraft || getByokState().smsProvider || 'none';
  if ($('byok-sms-compliance-gate')) {
    $('byok-sms-compliance-gate').hidden = hasSms || curSmsDraft === 'none' || curSmsDraft === 'webhook' || curSmsDraft === 'telnyx';
  }
  if ($('byok-telnyx-compliance-gate')) {
    $('byok-telnyx-compliance-gate').hidden = hasSms || curSmsDraft !== 'telnyx';
  }
  if (statusBox) {
    statusBox.hidden = false;
    statusBox.classList?.toggle?.('is-accepted', state.acceptedCurrent);
  }
  if ($('ai-art77-status-text')) {
    if (state.acceptedCurrent && record) {
      const dateStr = String(record.acceptedAt || '').slice(0, 10);
      const receiptPart = record.counterSignature?.receiptId ? ` · Reçu ${record.counterSignature.receiptId}` : '';
      text('ai-art77-status-text', en
        ? `Bilateral compliance agreement (v. ${record.version}) signed by ${record.rprpName} on ${dateStr}${receiptPart}.`
        : `Entente bilatérale de conformité (v. ${record.version}) signée par ${record.rprpName} le ${dateStr}${receiptPart}.`);
    } else if (record?.status === 'revoked') {
      const revDate = String(record.revokedAt || '').slice(0, 10);
      text('ai-art77-status-text', en
        ? `Compliance agreement revoked on ${revDate} — online QR relay, remote access and external providers are locked until re-signed.`
        : `Entente de conformité révoquée le ${revDate} — le relais QR en ligne, l’accès à distance et les comptes externes sont verrouillés.`);
    } else {
      text('ai-art77-status-text', en
        ? 'Bilateral compliance agreement: not yet signed. Demo mode (fictional patients) stays open to try; sign before going live with real patients, enabling remote access, or connecting external AI/SMS.'
        : 'Entente bilatérale de conformité : non encore signée. Le mode démo (patients fictifs) reste libre d’essai ; signez avant de passer aux vrais patients, d’activer l’accès à distance ou de connecter l’IA / SMS externes.');
    }
  }
  if ($('ai-art77-print-shortcut')) $('ai-art77-print-shortcut').hidden = !state.acceptedCurrent;

  if ($('vault-art77-status-summary')) {
    if (state.acceptedCurrent && record) {
      const dateStr = String(record.acceptedAt || '').slice(0, 10);
      const neqPart = record.neq ? ` · NEQ ${record.neq}` : '';
      const csPart = record.counterSignature?.receiptId
        ? (en ? ` · Pharmasoins countersigned (${record.counterSignature.receiptId})` : ` · Contresignée par Pharmasoins (${record.counterSignature.receiptId})`)
        : '';
      text('vault-art77-status-summary', en
        ? `Signed (v. ${record.version}) on ${dateStr} by ${record.rprpName}${record.rprpTitle ? ` (${record.rprpTitle})` : ''}${neqPart}${csPart}.`
        : `Signée (v. ${record.version}) le ${dateStr} par ${record.rprpName}${record.rprpTitle ? ` (${record.rprpTitle})` : ''}${neqPart}${csPart}.`);
    } else if (record?.status === 'revoked') {
      const revDate = String(record.revokedAt || '').slice(0, 10);
      const accDate = String(record.acceptedAt || '').slice(0, 10);
      text('vault-art77-status-summary', en
        ? `Revoked on ${revDate} (${record.revokeReason || 'manual revocation'}). Initial record from ${accDate} kept in the audit log.`
        : `Révoquée le ${revDate} (${record.revokeReason || 'révocation manuelle'}). Signature initiale du ${accDate} conservée au journal d’audit.`);
    } else {
      text('vault-art77-status-summary', en
        ? 'Status: Unsigned. Demo mode (fictional patients) and strict local/offline mode remain freely usable; bilateral signature (Pharmacy Owner + Pharmasoins) is required when going live with real patients, enabling remote access, or connecting external AI/SMS.'
        : 'Statut : Non signée. Le mode démo (patients fictifs) et le mode local hors ligne demeurent libres d’essai ; la signature bilatérale (Propriétaire / RPRP + Pharmasoins) est requise pour passer aux vrais patients, activer l’accès à distance ou connecter l’IA / SMS externes.');
    }
  }

  if ($('vault-art77-countersign-text')) {
    const cs = record?.counterSignature;
    if (state.acceptedCurrent && cs?.receiptId) {
      const csDate = String(cs.countersignedAt || '').slice(0, 19).replace('T', ' ');
      text('vault-art77-countersign-text', en
        ? `Countersigned by ${cs.countersignedBy} (${cs.countersignerContact}) on ${csDate} UTC · Receipt ${cs.receiptId} · ${cs.jurisdiction}.`
        : `Contresignée par ${cs.countersignedBy} (${cs.countersignerContact}) le ${csDate} UTC · Reçu serveur ${cs.receiptId} · ${cs.jurisdiction}.`);
    } else {
      text('vault-art77-countersign-text', en
        ? 'Pharmasoins (pharmasoins.ca) — Privacy Officer (RPRP) · confidentialite@pharmasoins.ca · Quebec hosting (Montréal · ca-montreal-1). A timestamped HMAC-SHA256 server receipt is issued upon signing (Quebec LCCJTI ss. 39–40 / C.C.Q. art. 2827).'
        : 'Pharmasoins (pharmasoins.ca) — Responsable de la protection des renseignements personnels (RPRP) · confidentialite@pharmasoins.ca · Hébergement Québec (Montréal · ca-montreal-1). Un reçu serveur horodaté et scellé par HMAC-SHA256 est émis à la signature (LCCJTI art. 39–40 / C.c.Q. art. 2827).');
    }
  }

  const details = $('vault-art77-mandate-details');
  const editingInside = Boolean(details && document.activeElement && details.contains(document.activeElement));
  if (record && !editingInside) {
    if ($('vault-art77-rprp-name')) $('vault-art77-rprp-name').value = record.rprpName || '';
    if ($('vault-art77-rprp-title')) $('vault-art77-rprp-title').value = record.rprpTitle || 'Pharmacien propriétaire / RPRP';
    if ($('vault-art77-rprp-email')) $('vault-art77-rprp-email').value = record.rprpEmail || '';
    if ($('vault-art77-neq')) $('vault-art77-neq').value = record.neq || '';
    if ($('vault-art77-scope-ai')) $('vault-art77-scope-ai').checked = Boolean(record.scopes?.hostedAi);
    if ($('vault-art77-scope-sms')) $('vault-art77-scope-sms').checked = Boolean(record.scopes?.smsLink);
    if ($('vault-art77-scope-relay')) $('vault-art77-scope-relay').checked = Boolean(record.scopes?.zeroKnowledgeRelay);
  }
  if ($('vault-art77-print-btn')) $('vault-art77-print-btn').hidden = !record;
  if ($('vault-art77-export-json')) $('vault-art77-export-json').hidden = !record;
  if ($('vault-art77-revoke-btn')) $('vault-art77-revoke-btn').hidden = record?.status !== 'accepted';
  if ($('vault-art77-accept-btn')) {
    $('vault-art77-accept-btn').textContent = state.acceptedCurrent
      ? (en ? 'Update bilateral signature' : 'Mettre à jour la signature bilatérale')
      : (en ? 'Sign electronically (Pharmacy + Pharmasoins)' : 'Signer électroniquement (Pharmacie + Pharmasoins)');
  }
}

let pendingComplianceSignCallback = null;

function openComplianceSignDialog({ requiredScope = 'zeroKnowledgeRelay', reason = '', onSigned = null } = {}) {
  if (!activeVault || activeVault.locked) return false;
  const en = isDashEn();
  if (!isCurrentUserSettingsAdmin()) {
    openStaffSelectorDialog();
    text('vault-staff-dialog-status', en
      ? 'Administrator account required to sign the pharmacy compliance agreement.'
      : 'Un compte administrateur (pharmacien propriétaire / RPRP) est requis pour signer l’entente de conformité.');
    return false;
  }
  pendingComplianceSignCallback = typeof onSigned === 'function' ? onSigned : null;
  const state = activeVault.getArt77Mandate?.();
  const record = state?.record ?? null;
  const actor = activeVault.currentActorMeta?.();
  if ($('compliance-sign-pharmacy')) {
    $('compliance-sign-pharmacy').value = record?.pharmacyName || activeVault.profile?.name || activeVault.meta?.pharmacy?.name || '';
  }
  if ($('compliance-sign-rprp-name')) {
    $('compliance-sign-rprp-name').value = record?.rprpName || actor?.name || '';
  }
  if ($('compliance-sign-rprp-title')) {
    $('compliance-sign-rprp-title').value = record?.rprpTitle || 'Pharmacien propriétaire / RPRP';
  }
  if ($('compliance-sign-rprp-email')) {
    $('compliance-sign-rprp-email').value = record?.rprpEmail || activeVault.profile?.email || activeVault.meta?.pharmacy?.email || '';
  }
  if ($('compliance-sign-neq')) {
    $('compliance-sign-neq').value = record?.neq || '';
  }
  if ($('compliance-sign-scope-relay')) {
    $('compliance-sign-scope-relay').checked = record ? (Boolean(record.scopes?.zeroKnowledgeRelay) || requiredScope === 'zeroKnowledgeRelay') : true;
  }
  if ($('compliance-sign-scope-ai')) {
    $('compliance-sign-scope-ai').checked = record ? (Boolean(record.scopes?.hostedAi) || requiredScope === 'hostedAi') : true;
  }
  if ($('compliance-sign-scope-sms')) {
    $('compliance-sign-scope-sms').checked = record ? (Boolean(record.scopes?.smsLink) || requiredScope === 'smsLink') : true;
  }
  if ($('compliance-sign-ack-terms')) $('compliance-sign-ack-terms').checked = false;
  if ($('compliance-sign-ack-rprp')) $('compliance-sign-ack-rprp').checked = false;
  if (reason && $('compliance-sign-reason')) {
    $('compliance-sign-reason').textContent = reason;
  }
  text('compliance-sign-status', '');
  showModal($('compliance-sign-dialog'), true);
  $('compliance-sign-rprp-name')?.focus?.();
  return true;
}

async function signComplianceBilateral({
  pharmacyName = '',
  rprpName = '',
  rprpTitle = '',
  rprpEmail = '',
  neq = '',
  scopes = { hostedAi: true, smsLink: true, zeroKnowledgeRelay: true },
} = {}) {
  if (!activeVault || activeVault.locked) throw new Error('vault-locked');
  if (!isCurrentUserSettingsAdmin()) throw new Error('admin-required');
  const cleanPharmacy = String(pharmacyName ?? '').trim() || activeVault.profile?.name || activeVault.meta?.pharmacy?.name || '';
  const cleanRprp = String(rprpName ?? '').trim();
  const cleanTitle = String(rprpTitle ?? '').trim() || 'Pharmacien propriétaire / RPRP';
  const cleanEmail = String(rprpEmail ?? '').trim();
  const cleanNeq = String(neq ?? '').trim();
  const cleanScopes = {
    hostedAi: Boolean(scopes?.hostedAi),
    smsLink: Boolean(scopes?.smsLink),
    zeroKnowledgeRelay: Boolean(scopes?.zeroKnowledgeRelay),
  };
  let counterSignature = null;
  if (typeof vaultModules?.RemoteCloudAdapter?.signCompliance === 'function'
      && typeof globalThis.location?.protocol === 'string'
      && globalThis.location.protocol.startsWith('http')) {
    const state = activeVault.getArt77Mandate();
    const res = await vaultModules.RemoteCloudAdapter.signCompliance({
      vaultId: activeVault.meta?.vaultId ?? '',
      version: state.currentVersion,
      sha256: state.currentSha256,
      termsVersion: state.termsVersion,
      accepted: true,
      declaredAuthority: true,
      pharmacyName: cleanPharmacy,
      rprpName: cleanRprp,
      rprpTitle: cleanTitle,
      rprpEmail: cleanEmail,
      neq: cleanNeq,
      scopes: cleanScopes,
      acceptedAt: new Date().toISOString(),
    }).catch(() => null);
    if (res?.ok && res.receipt) {
      counterSignature = res.receipt;
    }
  }
  const updated = await activeVault.acceptArt77Mandate({
    pharmacyName: cleanPharmacy,
    rprpName: cleanRprp,
    rprpTitle: cleanTitle,
    rprpEmail: cleanEmail,
    neq: cleanNeq,
    scopes: cleanScopes,
    counterSignature,
  });
  renderVaultStaffAndAuditUi();
  void renderRemoteVaultUi();
  void renderSettingsQrStudio();
  void renderKioskSettings();
  syncByokSettingsUi();
  syncProductionSetupUi();
  syncWorkspaceModeBadge();
  if (activeVault.isOnlineRelayAllowed?.()) {
    void activeVault.syncNow({ forceCloud: true, publicInboxOnly: true }).catch(() => null);
  }
  return updated;
}

function renderVaultStaffAndAuditUi() {
  if (!activeVault || activeVault.locked) return;
  syncActiveStaffTopbar();
  renderArt77MandateUi();
  const auditCount = Array.isArray(activeVault.auditLog) ? activeVault.auditLog.length : 0;
  const comms = Array.isArray(activeVault.communicationsLog) ? activeVault.communicationsLog : [];
  text('vault-audit-summary', `${auditCount} événement(s) tracé(s) dans le journal d’audit local.`);
  text('vault-comm-summary', `${comms.length} communication(s) externe(s) inscrite(s) au registre (art. 265 LRSSS).`);

  const staffHost = $('vault-staff-list');
  if (staffHost) {
    const en = isDashEn();
    const roleLabels = en
      ? {
          pharmacist: 'Pharmacist',
          atp: 'Technician / ATP',
          intern: 'Intern / Trainee',
          resident: 'Resident',
          student: 'Student',
          admin: 'Administrator',
        }
      : STAFF_ROLE_LABELS;
    const members = activeVault.listStaffMembers?.() ?? [];
    const activeActor = activeVault.currentActorMeta?.();
    const adminCount = members.filter((m) => m.isAdmin).length;
    if (editingStaffId && !members.some((m) => m.id === editingStaffId)) {
      editingStaffId = '';
    }
    const addAdminCheck = $('vault-staff-is-admin');
    if (addAdminCheck && members.length === 0) {
      addAdminCheck.checked = true;
    }
    if (!members.length) {
      staffHost.replaceChildren(el('p', 'small muted', en
        ? 'No user configured yet. The first account added below automatically receives Administrator privileges.'
        : 'Aucun utilisateur configuré pour l’instant. Le premier compte ajouté ci-dessous reçoit automatiquement le rôle Administrateur.'));
    } else {
      const rows = members.map((member) => {
        const isLastAdmin = Boolean(member.isAdmin && adminCount <= 1);
        const row = el('div', 'staff-roster-row');
        row.dataset.staffId = member.id;
        const topRow = el('div', 'staff-roster-top');
        const infoWrap = el('div', 'staff-roster-info');
        const nameLine = el('div', 'staff-roster-name-line');
        const label = `${member.name}${member.initials ? ` (${member.initials})` : ''}`;
        nameLine.append(el('strong', '', label));
        if (member.isAdmin) {
          nameLine.append(el('span', 'staff-admin-badge', 'Admin'));
        }
        const metaParts = [roleLabels[member.role] || member.role];
        if (member.licenseNumber) metaParts.push(`OPQ ${member.licenseNumber}`);
        if (member.hasPin) metaParts.push(en ? 'Local PIN active' : 'NIP local actif');
        infoWrap.append(nameLine, el('span', 'small muted', metaParts.join(' · ')));

        const actionsWrap = el('div', 'staff-roster-actions');
        if (activeActor?.id === member.id) {
          actionsWrap.append(el('span', 'section-role-badge', en ? 'Active' : 'Actif'));
        } else {
          const actBtn = document.createElement('button');
          actBtn.type = 'button';
          actBtn.className = 'secondary compact-btn';
          actBtn.textContent = en ? 'Activate' : 'Activer';
          actBtn.addEventListener('click', async () => {
            if (member.hasPin) {
              openStaffSelectorDialog(member.id);
              return;
            }
            try {
              await activeVault.selectStaffMember(member.id);
              renderVaultStaffAndAuditUi();
              text('vault-staff-status', en ? `Active user: ${member.name}.` : `Utilisateur actif : ${member.name}.`);
            } catch {
              text('vault-staff-status', en ? 'Unable to select this user.' : 'Impossible de sélectionner cet utilisateur.');
            }
          });
          actionsWrap.append(actBtn);
        }

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'ghost compact-btn staff-edit-btn';
        editBtn.textContent = editingStaffId === member.id ? (en ? 'Close' : 'Fermer') : (en ? 'Edit' : 'Modifier');
        editBtn.addEventListener('click', () => {
          editingStaffId = editingStaffId === member.id ? '' : member.id;
          renderVaultStaffAndAuditUi();
        });
        actionsWrap.append(editBtn);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'ghost compact-btn staff-remove-btn';
        removeBtn.textContent = en ? 'Remove' : 'Retirer';
        if (isLastAdmin) {
          removeBtn.disabled = true;
          removeBtn.title = en ? 'Cannot remove the last active administrator.' : 'Impossible de retirer le dernier administrateur actif.';
        }
        removeBtn.addEventListener('click', async () => {
          try {
            await activeVault.deactivateStaffMember(member.id);
            if (editingStaffId === member.id) editingStaffId = '';
            renderVaultStaffAndAuditUi();
            text('vault-staff-status', en ? `${member.name} removed from active users.` : `${member.name} retiré(e) de la liste active.`);
            if (isStaffSelectionMandatory()) openStaffSelectorDialog();
          } catch (err) {
            text('vault-staff-status', err?.message === 'staff-last-admin'
              ? (en ? 'Cannot remove the last active administrator.' : 'Impossible de retirer le dernier administrateur actif.')
              : (en ? 'Unable to remove this user.' : 'Impossible de retirer ce membre.'));
          }
        });
        actionsWrap.append(removeBtn);
        topRow.append(infoWrap, actionsWrap);
        row.append(topRow);

        if (editingStaffId === member.id) {
          const form = el('div', 'staff-edit-form');
          const grid = el('div', 'two-columns');

          const mkField = (lblText, inputEl) => {
            const lbl = document.createElement('label');
            lbl.className = 'field';
            lbl.append(el('span', '', lblText), inputEl);
            return lbl;
          };

          const nameIn = document.createElement('input');
          nameIn.type = 'text';
          nameIn.className = 'staff-edit-name';
          nameIn.maxLength = 120;
          nameIn.value = member.name || '';

          const roleSel = document.createElement('select');
          roleSel.className = 'staff-edit-role';
          for (const [val, lbl] of Object.entries(roleLabels)) {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = lbl;
            opt.selected = member.role === val;
            roleSel.append(opt);
          }

          const initIn = document.createElement('input');
          initIn.type = 'text';
          initIn.className = 'staff-edit-initials';
          initIn.maxLength = 12;
          initIn.value = member.initials || '';

          const licIn = document.createElement('input');
          licIn.type = 'text';
          licIn.className = 'staff-edit-license';
          licIn.maxLength = 40;
          licIn.value = member.licenseNumber || '';

          const pinIn = document.createElement('input');
          pinIn.type = 'password';
          pinIn.className = 'staff-edit-pin';
          pinIn.inputMode = 'numeric';
          pinIn.maxLength = 32;
          pinIn.autocomplete = 'new-password';
          pinIn.placeholder = en ? 'Leave blank to keep current PIN' : 'Laisser vide pour conserver le NIP';

          const adminWrap = document.createElement('label');
          adminWrap.className = 'inline-check staff-admin-check-field';
          const adminBox = document.createElement('input');
          adminBox.type = 'checkbox';
          adminBox.className = 'staff-edit-is-admin';
          adminBox.checked = Boolean(member.isAdmin);
          if (isLastAdmin) {
            adminBox.disabled = true;
            adminWrap.title = en ? 'At least one administrator is required.' : 'Au moins un administrateur actif est requis.';
          }
          adminWrap.append(adminBox, el('span', '', en ? 'Administrator (Settings access)' : 'Administrateur (accès aux Paramètres)'));

          roleSel.addEventListener('change', () => {
            if (roleSel.value === 'admin') adminBox.checked = true;
          });

          grid.append(
            mkField(en ? 'Full name *' : 'Nom complet *', nameIn),
            mkField(en ? 'Role' : 'Rôle', roleSel),
            mkField(en ? 'Initials' : 'Initiales', initIn),
            mkField(en ? 'OPQ license # (optional)' : 'N° permis OPQ (facultatif)', licIn),
            mkField(en ? 'New PIN (4+ chars, optional)' : 'Nouveau NIP (4+ car., facultatif)', pinIn),
            adminWrap,
          );
          form.append(grid);

          let clearPinBox = null;
          if (member.hasPin) {
            const clearWrap = document.createElement('label');
            clearWrap.className = 'inline-check small';
            clearPinBox = document.createElement('input');
            clearPinBox.type = 'checkbox';
            clearPinBox.className = 'staff-edit-clear-pin';
            clearWrap.append(clearPinBox, el('span', '', en ? 'Remove existing PIN' : 'Supprimer le NIP actuel'));
            form.append(clearWrap);
          }

          const editActions = el('div', 'actions');
          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'primary compact-btn staff-edit-save';
          saveBtn.textContent = en ? 'Save changes' : 'Enregistrer';
          saveBtn.addEventListener('click', async () => {
            const nextName = nameIn.value.trim();
            if (!nextName) {
              text('vault-staff-status', en ? 'Enter the user’s full name.' : 'Indiquez le nom complet de l’utilisateur.');
              nameIn.focus();
              return;
            }
            const nextPin = pinIn.value.trim();
            if (nextPin && nextPin.length < 4) {
              text('vault-staff-status', en ? 'Local PIN must be at least 4 characters.' : 'Le NIP local doit contenir au moins 4 caractères.');
              pinIn.focus();
              return;
            }
            try {
              await activeVault.upsertStaffMember({
                id: member.id,
                name: nextName,
                role: roleSel.value,
                initials: initIn.value.trim(),
                licenseNumber: licIn.value.trim(),
                isAdmin: roleSel.value === 'admin' ? true : adminBox.checked,
                pin: nextPin || null,
                clearPin: Boolean(clearPinBox?.checked && !nextPin),
              });
              editingStaffId = '';
              renderVaultStaffAndAuditUi();
              void labChatController?.refresh?.({ markReadIfVisible: false });
              text('vault-staff-status', en ? `Updated ${nextName}.` : `${nextName} mis(e) à jour.`);
            } catch (err) {
              if (err?.message === 'staff-last-admin') {
                text('vault-staff-status', en ? 'At least one active administrator is required.' : 'Au moins un administrateur actif est requis.');
              } else if (err?.message === 'staff-pin-too-short') {
                text('vault-staff-status', en ? 'Local PIN must be at least 4 characters.' : 'Le NIP local doit contenir au moins 4 caractères.');
              } else {
                text('vault-staff-status', en ? 'Unable to update this user.' : 'Impossible de modifier cet utilisateur.');
              }
            }
          });

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'ghost compact-btn staff-edit-cancel';
          cancelBtn.textContent = en ? 'Cancel' : 'Annuler';
          cancelBtn.addEventListener('click', () => {
            editingStaffId = '';
            renderVaultStaffAndAuditUi();
          });
          editActions.append(saveBtn, cancelBtn);
          form.append(editActions);
          row.append(form);
        }

        return row;
      });
      staffHost.replaceChildren(...rows);
    }
  }

  const commHost = $('vault-comm-list');
  if (commHost) {
    const recent = comms.slice(-15).reverse();
    if (!recent.length) {
      commHost.replaceChildren(el('li', 'small muted', 'Aucune communication externe enregistrée pour l’instant.'));
    } else {
      const items = recent.map((entry) => {
        const li = el('li', 'comm-register-row');
        const when = entry.ts ? compactWhen(new Date(entry.ts).toISOString()) : '—';
        const minLabel = entry.payloadMinimization === 'technical-minimization-not-anonymized'
          ? 'minimisation technique — non anonymisé'
          : entry.payloadMinimization === 'encrypted-local-backup'
            ? 'sauvegarde locale chiffrée'
            : 'nominatif / complet';
        const summary = `${when} · [${entry.channel}] → ${entry.recipient}${entry.legalBasis ? ` · ${entry.legalBasis}` : ''}${entry.actorName ? ` · Par : ${entry.actorName}` : ''} (${minLabel})`;
        li.append(el('span', 'small', summary));
        return li;
      });
      commHost.replaceChildren(...items);
    }
  }

  const checklist = activeVault.getComplianceChecklist?.();
  if (checklist) {
    if ($('vault-check-efvp')) $('vault-check-efvp').checked = Boolean(checklist.efvpCompleted);
    if ($('vault-check-pst')) $('vault-check-pst').checked = Boolean(checklist.pstRegisterReady);
    if ($('vault-check-staff')) $('vault-check-staff').checked = Boolean(checklist.staffTrained);
    if ($('vault-check-backup')) $('vault-check-backup').checked = Boolean(checklist.backupTested);
    text('vault-adoption-checklist-progress', `${checklist.completedCount} / ${checklist.totalCount} étapes`);
  }

  const rightsRequests = activeVault.listRightsRequests?.() ?? [];
  const openRightsCount = rightsRequests.filter((req) => req.status === 'open').length;
  text('vault-rights-summary', `${openRightsCount} demande(s) ouverte(s) · ${rightsRequests.length} au total · délai légal 30 jours.`);
  if ($('vault-rights-date') && !$('vault-rights-date').value) {
    $('vault-rights-date').value = dayKey(new Date());
  }
  const rightsHost = $('vault-rights-list');
  if (rightsHost) {
    if (!rightsRequests.length) {
      rightsHost.replaceChildren(el('li', 'small muted', 'Aucune demande d’accès, de portabilité ou de rectification enregistrée.'));
    } else {
      const typeLabels = {
        access: 'Accès',
        portability: 'Portabilité',
        rectification: 'Rectification',
        deletion: 'Destruction',
      };
      const statusLabels = {
        open: 'Ouverte',
        fulfilled: 'Traitée',
        refused: 'Refusée',
      };
      const todayIso = dayKey(new Date());
      const rows = rightsRequests.map((req) => {
        const overdue = req.status === 'open' && req.dueAt < todayIso;
        const row = el('li', `rights-request-row${overdue ? ' is-overdue' : ''}`);
        const meta = el('div', 'rights-request-meta');
        const heading = `${req.patientLabel} · ${typeLabels[req.type] || req.type} (${statusLabels[req.status] || req.status})`;
        const dueNote = req.status === 'open'
          ? `Reçue le ${req.requestedAt} · Échéance +30 j : ${req.dueAt}${overdue ? ' (EN RETARD)' : ''}`
          : `Reçue le ${req.requestedAt} · Clôturée le ${String(req.resolvedAt || '').slice(0, 10)}`;
        const extras = [dueNote, req.identityVerified ? 'Identité vérifiée' : 'Identité à vérifier', req.notes].filter(Boolean).join(' · ');
        meta.append(el('strong', 'small', heading), el('span', 'small muted', extras));

        const actions = el('div', 'rights-request-actions');
        if (req.status === 'open') {
          const fulfillBtn = el('button', 'secondary compact-btn', 'Marquer traitée');
          fulfillBtn.type = 'button';
          fulfillBtn.addEventListener('click', async () => {
            try {
              await activeVault.updateRightsRequestStatus(req.id, {
                status: 'fulfilled',
                resolutionNote: 'Réponse transmise au patient',
                identityVerified: true,
              });
              renderVaultStaffAndAuditUi();
              text('vault-rights-status', `Demande ${req.id} marquée traitée.`);
            } catch {
              text('vault-rights-status', 'Impossible de mettre à jour cette demande.');
            }
          });
          const refuseBtn = el('button', 'ghost compact-btn', 'Refuser');
          refuseBtn.type = 'button';
          refuseBtn.addEventListener('click', async () => {
            try {
              await activeVault.updateRightsRequestStatus(req.id, {
                status: 'refused',
                resolutionNote: 'Refus documenté conformément à la loi',
              });
              renderVaultStaffAndAuditUi();
              text('vault-rights-status', `Demande ${req.id} marquée refusée.`);
            } catch {
              text('vault-rights-status', 'Impossible de mettre à jour cette demande.');
            }
          });
          actions.append(fulfillBtn, refuseBtn);
        }
        row.append(meta, actions);
        return row;
      });
      rightsHost.replaceChildren(...rows);
    }
  }

  const retention = activeVault.getRetentionPolicy?.();
  if (retention) {
    const retentionSelect = $('vault-retention-days');
    const editingRetention = Boolean(retentionSelect && document.activeElement === retentionSelect);
    if (retentionSelect && !editingRetention) {
      retentionSelect.value = String(retention.closedCaseRetentionDays || 730);
    }
    if ($('vault-retention-cert-export')) {
      $('vault-retention-cert-export').hidden = !retention.purgeHistory?.length;
    }
    const historyHost = $('vault-retention-history-list');
    if (historyHost) {
      if (!retention.purgeHistory?.length) {
        historyHost.replaceChildren(el('li', 'small muted', 'Aucune purge exécutée dans ce dossier.'));
      } else {
        const items = retention.purgeHistory.slice(-10).reverse().map((cert) => {
          const li = el('li', 'comm-register-row');
          const summary = `${compactWhen(cert.executedAt)} · Certificat ${cert.id} · ${cert.purgedCaseCount} dossier(s) clos purgé(s) (≥ ${cert.retentionDays} j) · ${cert.reason}`;
          li.append(el('span', 'small', summary));
          return li;
        });
        historyHost.replaceChildren(...items);
      }
    }
  }
}

function formatBackupSummaryText(summary) {
  const h = summary?.header ?? {};
  const casesCount = h.counts?.cases ?? summary?.state?.cases?.length ?? 0;
  const followUpsCount = h.counts?.followUps ?? summary?.state?.followUps?.length ?? 0;
  const formatLabel = h.version === 2 ? 'Format pharmacie v2' : 'Format portable v1';
  return `Sauvegarde vérifiée (SHA-256 · ${formatLabel}) · ${h.pharmacy?.name ?? 'Pharmacie'} · ${casesCount} consultation(s) · ${followUpsCount} suivi(s) · Créée le ${compactWhen(h.exportedAt)}`;
}

async function ensureCheckpointStore() {
  const mods = await loadVaultModules();
  if (!checkpointStore && mods?.LocalCheckpointStore) {
    checkpointStore = new mods.LocalCheckpointStore();
  }
  return checkpointStore;
}

function currentBackupPrefs() {
  if (!activeVault?.meta?.vaultId || !vaultModules?.readBackupPrefs) {
    return { schedule: 'daily', maxFiles: 30, checkpointsMax: 15, remindAfterDays: 7, lastAutoBackupAt: null, lastManualExportAt: null, lastCheckpointAt: null, lastAutoError: null };
  }
  return vaultModules.readBackupPrefs(activeVault.meta.vaultId);
}

function saveBackupPrefs(patch) {
  if (!activeVault?.meta?.vaultId || !vaultModules?.writeBackupPrefs) return currentBackupPrefs();
  return vaultModules.writeBackupPrefs(activeVault.meta.vaultId, patch);
}

function backupIntervalMs(schedule) {
  if (schedule === 'hourly') return 3600_000;
  if (schedule === 'daily') return 86_400_000;
  return 0;
}

const BACKUP_REASON_LABELS = {
  auto: 'Automatique',
  'on-change': 'Auto (modification)',
  'on-lock': 'Auto (verrouillage)',
  'pre-restore': 'Avant restauration',
  manual: 'Manuel',
};

async function renderVaultBackupUi() {
  if (!activeVault || activeVault.locked || !vaultModules) return;
  const prefs = currentBackupPrefs();
  if ($('vault-backup-schedule')) $('vault-backup-schedule').value = prefs.schedule;
  if ($('vault-backup-retention')) $('vault-backup-retention').value = String(prefs.maxFiles);
  if ($('vault-backup-remind-days')) $('vault-backup-remind-days').value = String(prefs.remindAfterDays);
  const isRemoteSession = activeVault.adapter?.kind === 'remote';
  if ($('vault-remote-switch-pharmacy')) $('vault-remote-switch-pharmacy').hidden = !isRemoteSession;
  if ($('vault-idle-timeout')) {
    const idleMs = idleTimeoutForMeta(activeVault.meta, { isRemote: isRemoteSession });
    $('vault-idle-timeout').value = String(idleMs);
  }
  const localKind = underlyingLocalAdapter(activeVault.adapter)?.kind;
  if ($('vault-migrate-folder')) {
    $('vault-migrate-folder').disabled = localKind === 'remote' || !vaultModules.hasDirectoryPickerSupport?.();
  }
  if ($('vault-backup-pick-dir')) $('vault-backup-pick-dir').disabled = !vaultModules.hasDirectoryPickerSupport?.();

  let folderPerm = null;
  if (backupDirAdapter) {
    folderPerm = await backupDirAdapter.checkPermission({ prompt: false }).catch(() => 'prompt');
  }
  syncVaultPasswordModeUi();
  syncUsageTelemetryUi();
  renderVaultStaffAndAuditUi();
  renderCloudFolderWarning();
  void renderRemoteVaultUi();
  if ($('vault-backup-reconnect-dir')) {
    $('vault-backup-reconnect-dir').hidden = !backupDirAdapter || folderPerm === 'granted';
  }
  if ($('vault-backup-clear-dir')) {
    $('vault-backup-clear-dir').hidden = !backupDirAdapter;
  }

  const en = isDashEn();
  const fmtStamp = (ts) => (ts ? compactWhen(new Date(ts).toISOString()) : (en ? 'none' : 'aucune'));
  const folderStatus = !backupDirAdapter
    ? (en ? 'No automatic backup folder configured' : 'Aucun dossier automatique configuré')
    : (folderPerm === 'granted'
      ? (en ? `Auto folder: ${backupDirAdapter.label}` : `Dossier auto : ${backupDirAdapter.label}`)
      : (en ? `Folder needs permission: ${backupDirAdapter.label}` : `Dossier à réautoriser : ${backupDirAdapter.label}`));
  text('vault-backup-health', en
    ? `${folderStatus} · Last auto: ${fmtStamp(prefs.lastAutoBackupAt)} · Last downloaded file: ${fmtStamp(prefs.lastManualExportAt)}`
    : `${folderStatus} · Dernière auto : ${fmtStamp(prefs.lastAutoBackupAt)} · Dernier fichier téléchargé : ${fmtStamp(prefs.lastManualExportAt)}`);

  const store = await ensureCheckpointStore();
  const checkpoints = store ? await store.listCheckpoints(activeVault.meta.vaultId).catch(() => []) : [];
  text('vault-checkpoints-status', en
    ? `${checkpoints.length} encrypted checkpoint(s) stored in this browser (latest: ${fmtStamp(prefs.lastCheckpointAt)}).`
    : `${checkpoints.length} point(s) de reprise chiffré(s) conservé(s) dans ce navigateur (dernier : ${fmtStamp(prefs.lastCheckpointAt)}).`);

  const cpWrap = $('vault-checkpoints-wrap');
  const cpList = $('vault-checkpoints-list');
  if (cpWrap && cpList) {
    cpList.replaceChildren();
    cpWrap.hidden = checkpoints.length === 0;
    for (const cp of checkpoints.slice(0, 8)) {
      const row = el('div', 'vault-backup-item');
      const metaBox = el('div', 'vault-backup-item-meta');
      const label = BACKUP_REASON_LABELS[cp.reason] ?? 'Point de reprise';
      metaBox.append(
        el('strong', '', `${label} · ${compactWhen(cp.exportedAt)}`),
        el('span', '', `${cp.counts?.cases ?? 0} consultation(s) · ${cp.counts?.followUps ?? 0} suivi(s) · Rév. ${cp.revision ?? 0}`),
      );
      const btn = el('button', 'secondary small-button', 'Prévisualiser');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        void loadBackupTextForPreview(JSON.stringify(cp.backup), '', 'Point de reprise sélectionné.', row);
      });
      row.append(metaBox, btn);
      cpList.append(row);
    }
  }

  const fbWrap = $('vault-folder-backups-wrap');
  const fbList = $('vault-folder-backups-list');
  if (fbWrap && fbList) {
    fbList.replaceChildren();
    if (backupDirAdapter && folderPerm === 'granted') {
      const files = await backupDirAdapter.listBackupFiles().catch(() => []);
      fbWrap.hidden = files.length === 0;
      for (const fileInfo of files.slice(0, 8)) {
        const row = el('div', 'vault-backup-item');
        const metaBox = el('div', 'vault-backup-item-meta');
        const when = fileInfo.lastModified ? compactWhen(new Date(fileInfo.lastModified).toISOString()) : '—';
        metaBox.append(el('strong', '', fileInfo.name), el('span', '', `Modifié le ${when}`));
        const btn = el('button', 'secondary small-button', 'Prévisualiser');
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          try {
            const obj = await backupDirAdapter.readBackupFile(fileInfo.name);
            if (!obj) {
              if ($('vault-restore-details')) $('vault-restore-details').open = true;
              if ($('vault-restore-summary')) {
                $('vault-restore-summary').dataset.state = 'error';
                $('vault-restore-summary').textContent = 'Fichier de sauvegarde introuvable.';
                $('vault-restore-summary').hidden = false;
                $('vault-restore-summary').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
              }
              return text('vault-settings-message', 'Fichier introuvable.');
            }
            await loadBackupTextForPreview(JSON.stringify(obj), '', `Sauvegarde ${fileInfo.name} prête à restaurer.`, row);
          } catch {
            if ($('vault-restore-details')) $('vault-restore-details').open = true;
            if ($('vault-restore-summary')) {
              $('vault-restore-summary').dataset.state = 'error';
              $('vault-restore-summary').textContent = 'Impossible de lire cette sauvegarde du dossier.';
              $('vault-restore-summary').hidden = false;
              $('vault-restore-summary').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
            }
            text('vault-settings-message', 'Impossible de lire cette sauvegarde du dossier.');
          }
        });
        row.append(metaBox, btn);
        fbList.append(row);
      }
    } else {
      fbWrap.hidden = true;
    }
  }

  const reminderEl = $('vault-backup-reminder');
  if (reminderEl) {
    const remindDays = prefs.remindAfterDays ?? 7;
    const lastExternal = Math.max(prefs.lastAutoBackupAt ?? 0, prefs.lastManualExportAt ?? 0);
    const createdMs = activeVault.meta?.createdAt ? Date.parse(activeVault.meta.createdAt) : 0;
    const overdueExternal = remindDays > 0 && activeVault.cases.size > 0 && (
      (lastExternal > 0 && (Date.now() - lastExternal) >= remindDays * 86_400_000)
      || (!lastExternal && createdMs > 0 && (Date.now() - createdMs) >= remindDays * 86_400_000)
    );
    const needsPerm = Boolean(backupDirAdapter && folderPerm && folderPerm !== 'granted' && activeVault.cases.size > 0);
    const shouldShow = !backupReminderDismissed && remindDays > 0 && (overdueExternal || needsPerm);
    reminderEl.hidden = !shouldShow;
    if (shouldShow) {
      const en = isDashEn();
      text('vault-backup-reminder-text', needsPerm
        ? (en
          ? `Automatic backup folder (${backupDirAdapter.label}) needs reauthorization.`
          : `Le dossier de sauvegarde (${backupDirAdapter.label}) demande une réautorisation.`)
        : (lastExternal
          ? (en
            ? `No external backup since ${compactWhen(new Date(lastExternal).toISOString())}.`
            : `Aucune sauvegarde externe depuis le ${compactWhen(new Date(lastExternal).toISOString())}.`)
          : (en
            ? 'Remember to back up your files: no external copy saved yet.'
            : 'Pensez à sauvegarder vos dossiers : aucune copie externe enregistrée.')));
    }
  }
}

async function loadBackupTextForPreview(fileText, pass = '', okMessage = '', triggerRow = null) {
  if (!activeVault) return false;
  for (const rowNode of document.querySelectorAll?.('#vault-storage-section .vault-backup-item.is-selected') ?? []) {
    rowNode.classList?.remove?.('is-selected');
  }
  if (triggerRow) triggerRow.classList?.add?.('is-selected');
  if ($('vault-restore-details')) $('vault-restore-details').open = true;
  const sumEl = $('vault-restore-summary');
  if (sumEl) {
    sumEl.dataset.state = 'loading';
    sumEl.textContent = 'Vérification du point de reprise…';
    sumEl.hidden = false;
    sumEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }
  try {
    const summary = await activeVault.previewBackup(fileText, pass);
    pendingRestore = { fileText, pass };
    if ($('vault-restore-details')) $('vault-restore-details').open = true;
    if (sumEl) {
      sumEl.dataset.state = 'ready';
      sumEl.textContent = `${formatBackupSummaryText(summary)} Cliquez sur « Restaurer cette sauvegarde » pour revenir à cet état.`;
      sumEl.hidden = false;
    }
    if ($('vault-restore-confirm')) {
      $('vault-restore-confirm').hidden = false;
      $('vault-restore-confirm').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    text('vault-settings-message', okMessage);
    return true;
  } catch {
    pendingRestore = null;
    if ($('vault-restore-details')) $('vault-restore-details').open = true;
    if ($('vault-restore-confirm')) $('vault-restore-confirm').hidden = true;
    if (sumEl) {
      sumEl.dataset.state = 'error';
      sumEl.textContent = 'Impossible d’ouvrir ce point de reprise (sauvegarde invalide ou mot de passe requis).';
      sumEl.hidden = false;
      sumEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    text('vault-settings-message', 'Sauvegarde invalide ou phrase secrète incorrecte.');
    return false;
  }
}

async function runAutoBackup({ reason = 'auto', writeFolder = true, writeCheckpoint = true, interactive = false } = {}) {
  if (!activeVault || activeVault.locked || !vaultModules) return { ok: false };
  const prefs = currentBackupPrefs();
  const { backup, fileName } = await activeVault.exportQuickBackup();
  const now = Date.now();
  const patch = {};
  if (writeCheckpoint) {
    const store = await ensureCheckpointStore();
    if (store) {
      await store.saveCheckpoint(activeVault.meta.vaultId, backup, {
        reason,
        maxCheckpoints: prefs.checkpointsMax,
      });
      patch.lastCheckpointAt = now;
    }
  }
  let folderWritten = false;
  let permissionNeeded = false;
  if (writeFolder && backupDirAdapter) {
    const perm = await backupDirAdapter.checkPermission({ prompt: interactive }).catch(() => 'denied');
    if (perm === 'granted') {
      const autoName = fileName.replace('pharmasoins-sauvegarde-', 'pharmasoins-auto-');
      await backupDirAdapter.writeBackupFile(autoName, backup);
      await backupDirAdapter.pruneBackups(prefs.maxFiles);
      patch.lastAutoBackupAt = now;
      patch.lastAutoError = null;
      folderWritten = true;
    } else {
      patch.lastAutoError = 'permission-needed';
      permissionNeeded = true;
    }
  }
  saveBackupPrefs(patch);
  await renderVaultBackupUi();
  return { ok: true, folderWritten, permissionNeeded, fileName };
}

async function maybeRunScheduledBackup() {
  if (!activeVault || activeVault.locked) return;
  const prefs = currentBackupPrefs();
  const interval = backupIntervalMs(prefs.schedule);
  if (!interval) return;
  const last = prefs.lastAutoBackupAt ?? 0;
  if ((Date.now() - last) < interval) return;
  await runAutoBackup({ reason: 'auto', writeFolder: Boolean(backupDirAdapter), writeCheckpoint: true, interactive: false }).catch(() => null);
}

function handleVaultMutation() {
  if (!activeVault || activeVault.locked) return;
  if (backupDebounceTimer) globalThis.clearTimeout?.(backupDebounceTimer);
  const prefs = currentBackupPrefs();
  if (prefs.schedule === 'on-change') {
    backupDebounceTimer = globalThis.setTimeout?.(() => {
      backupDebounceTimer = null;
      void runAutoBackup({ reason: 'on-change', writeFolder: Boolean(backupDirAdapter), writeCheckpoint: true, interactive: false });
    }, 25_000);
    return;
  }
  const sinceCp = Date.now() - (prefs.lastCheckpointAt ?? 0);
  if (sinceCp >= 10 * 60_000) {
    backupDebounceTimer = globalThis.setTimeout?.(() => {
      backupDebounceTimer = null;
      void runAutoBackup({ reason: 'auto', writeFolder: false, writeCheckpoint: true, interactive: false });
    }, 5_000);
  }
}

async function initBackupSubsystem() {
  if (!activeVault || activeVault.locked) return;
  const mods = await loadVaultModules();
  backupReminderDismissed = false;
  await ensureCheckpointStore();
  const savedBackupHandle = await mods.loadSavedDirectoryHandle?.('backup').catch(() => null);
  backupDirAdapter = savedBackupHandle && mods.BackupDirectoryAdapter
    ? new mods.BackupDirectoryAdapter(savedBackupHandle)
    : null;
  await renderVaultBackupUi();
  if (backupScheduleTimer) globalThis.clearInterval?.(backupScheduleTimer);
  backupScheduleTimer = globalThis.setInterval?.(() => {
    void maybeRunScheduledBackup();
  }, 5 * 60_000);
  globalThis.setTimeout?.(() => {
    void maybeRunScheduledBackup();
  }, 3_000);
}

function stopBackupSubsystem() {
  if (backupScheduleTimer) {
    globalThis.clearInterval?.(backupScheduleTimer);
    backupScheduleTimer = null;
  }
  if (backupDebounceTimer) {
    globalThis.clearTimeout?.(backupDebounceTimer);
    backupDebounceTimer = null;
  }
  backupDirAdapter = null;
  if ($('vault-backup-reminder')) $('vault-backup-reminder').hidden = true;
}

function handleVaultChange(event) {
  syncRefreshQueue = syncRefreshQueue.catch(() => null).then(async () => {
    if (!activeVault || activeVault.locked) return;
    await refreshAll();
    if (selected && !isEditingInsideCaseDetail() && !labsDirty && !techCompDirty && !bioDirty && !document.querySelector?.('dialog[open]')) {
      await openCase(selected);
    }
    if (event?.reason === 'restore' && !event?.local) {
      await settings();
      await loadHours();
      await renderKioskSettings();
      text('vault-settings-message', 'Dossier local mis à jour après restauration.');
    }
    if ($('vaccination-panel') && !$('vaccination-panel').hidden) {
      void vaccController?.refresh?.();
    }
    updateChatBadge();
    void labChatController?.refresh?.({ markReadIfVisible: true });
  });
}

async function renderKioskPairing() {
  if (!activeVault || !vaultModules?.qrMatrixAuto) return;
  const kiosk = activeVault.kiosk ?? {};
  const box = $('kiosk-pairing-box');
  if (!box) return;
  if (!kiosk.enabled) {
    box.hidden = true;
    return;
  }
  if (kiosk.mode === 'lan' && !currentKioskToken) {
    box.hidden = true;
    text('kiosk-message', 'Cliquez sur « Enregistrer et générer le jumelage » ou « Régénérer le jeton kiosque » pour afficher le code QR.');
    return;
  }
  const url = activeVault.buildKioskPairingUrl({
    origin: location.origin,
    mode: kiosk.mode,
    lanUrl: kiosk.lanUrl || (activeVault.adapter?.kind === 'lan' ? location.origin : ''),
    pairingToken: currentKioskToken || '',
  });
  const canvas = $('kiosk-pairing-qr');
  if (canvas) {
    const matrix = vaultModules.qrMatrixAuto(url).rows;
    drawHandoff(canvas, matrix, { withLogo: false });
  }
  const link = $('kiosk-pairing-link');
  if (link) {
    link.href = url;
    link.textContent = url;
  }
  if ($('kiosk-lan-command-hint')) $('kiosk-lan-command-hint').hidden = kiosk.mode !== 'lan';
  if ($('kiosk-lan-command')) {
    $('kiosk-lan-command').hidden = kiosk.mode !== 'lan';
    $('kiosk-lan-command').textContent = 'npm run vault:server -- --https --dir "<dossier-partage>"';
  }
  box.hidden = false;
}

const QR_FORMAT_HINTS = {
  letter: 'Format lettre (8,5 × 11 po).',
  label: 'Format étiquette compact.',
  receipt: 'Format reçu (80 mm).',
};
const QR_FORMAT_HINTS_EN = {
  letter: 'Letter format (8.5 × 11 in).',
  label: 'Compact label format.',
  receipt: 'Receipt format (80 mm).',
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgNode(tag, attrs = {}) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null && val !== '') node.setAttribute(key, String(val));
  }
  return node;
}

function buildQrSvgElement(rows, { withLogo = false, className = '', ariaLabel = '' } = {}) {
  const size = Array.isArray(rows) ? rows.length : 0;
  const quiet = 4;
  const total = size + quiet * 2;
  const svg = svgNode('svg', {
    viewBox: `0 0 ${total} ${total}`,
    class: className,
    role: 'img',
    focusable: 'false',
    'shape-rendering': 'crispEdges',
    ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
  });
  svg.append(svgNode('rect', { x: 0, y: 0, width: total, height: total, fill: '#ffffff' }));
  const segments = [];
  for (let y = 0; y < size; y += 1) {
    const row = rows[y] ?? '';
    let x = 0;
    while (x < row.length) {
      if (row[x] !== '1') {
        x += 1;
        continue;
      }
      const x0 = x;
      while (x < row.length && row[x] === '1') x += 1;
      segments.push(`M${x0 + quiet} ${y + quiet}h${x - x0}v1h-${x - x0}z`);
    }
  }
  if (segments.length) {
    svg.append(svgNode('path', { d: segments.join(''), fill: '#000000' }));
  }
  if (withLogo && size > 0 && size <= 65) {
    const badgeSize = Math.max(5, Number((size * 0.19).toFixed(2)));
    const pad = Number((badgeSize * 0.18).toFixed(2));
    const bx = Number(((total - badgeSize) / 2).toFixed(2));
    const by = bx;
    const g = svgNode('g', { 'shape-rendering': 'geometricPrecision' });
    g.append(
      svgNode('rect', {
        x: (bx - pad).toFixed(2),
        y: (by - pad).toFixed(2),
        width: (badgeSize + pad * 2).toFixed(2),
        height: (badgeSize + pad * 2).toFixed(2),
        rx: (badgeSize * 0.26).toFixed(2),
        fill: '#ffffff',
      }),
      svgNode('rect', {
        x: bx.toFixed(2),
        y: by.toFixed(2),
        width: badgeSize.toFixed(2),
        height: badgeSize.toFixed(2),
        rx: (badgeSize * 0.24).toFixed(2),
        fill: '#086b65',
      }),
      svgNode('rect', {
        x: (bx + badgeSize * 0.055).toFixed(2),
        y: (by + badgeSize * 0.055).toFixed(2),
        width: (badgeSize * 0.89).toFixed(2),
        height: (badgeSize * 0.89).toFixed(2),
        rx: Math.max(0.4, badgeSize * 0.2).toFixed(2),
        fill: 'none',
        stroke: '#ffffff',
        'stroke-opacity': '0.34',
        'stroke-width': Math.max(0.2, badgeSize * 0.025).toFixed(2),
      }),
      svgNode('path', {
        d: `M${(bx + badgeSize * 0.62).toFixed(2)} ${(by + badgeSize * 0.36).toFixed(2)}C${(bx + badgeSize * 0.67).toFixed(2)} ${(by + badgeSize * 0.17).toFixed(2)} ${(bx + badgeSize * 0.84).toFixed(2)} ${(by + badgeSize * 0.15).toFixed(2)} ${(bx + badgeSize * 0.84).toFixed(2)} ${(by + badgeSize * 0.15).toFixed(2)}C${(bx + badgeSize * 0.86).toFixed(2)} ${(by + badgeSize * 0.31).toFixed(2)} ${(bx + badgeSize * 0.75).toFixed(2)} ${(by + badgeSize * 0.4).toFixed(2)} ${(bx + badgeSize * 0.62).toFixed(2)} ${(by + badgeSize * 0.36).toFixed(2)}M${(bx + badgeSize * 0.63).toFixed(2)} ${(by + badgeSize * 0.36).toFixed(2)}L${(bx + badgeSize * 0.72).toFixed(2)} ${(by + badgeSize * 0.27).toFixed(2)}`,
        fill: 'none',
        stroke: '#ffffff',
        'stroke-opacity': '0.92',
        'stroke-width': Math.max(0.25, badgeSize * 0.055).toFixed(2),
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
    const bar = badgeSize * 0.15;
    const arm = badgeSize * 0.27;
    const cx = total / 2;
    const cy = total / 2;
    g.append(
      svgNode('rect', {
        x: (cx - arm).toFixed(2),
        y: (cy - bar / 2).toFixed(2),
        width: (arm * 2).toFixed(2),
        height: bar.toFixed(2),
        rx: (bar / 2).toFixed(2),
        fill: '#ffffff',
      }),
      svgNode('rect', {
        x: (cx - bar / 2).toFixed(2),
        y: (cy - arm).toFixed(2),
        width: bar.toFixed(2),
        height: (arm * 2).toFixed(2),
        rx: (bar / 2).toFixed(2),
        fill: '#ffffff',
      }),
    );
    svg.append(g);
  }
  return svg;
}

function computeQrMatrixSync(url, cache) {
  if (!url) return null;
  if (cache?.url === url && Array.isArray(cache.qr?.rows) && cache.qr.rows.length) {
    return cache.qr;
  }
  const matrixFn = typeof vaultModules?.qrMatrixH === 'function'
    ? vaultModules.qrMatrixH
    : typeof vaultModules?.qrMatrixAuto === 'function'
      ? vaultModules.qrMatrixAuto
      : null;
  if (!matrixFn) return null;
  const qr = matrixFn(url);
  if (cache && Array.isArray(qr?.rows) && qr.rows.length) {
    cache.url = url;
    cache.qr = qr;
  }
  return qr;
}

async function resolveQrMatrix(url, cache) {
  const syncQr = computeQrMatrixSync(url, cache);
  if (syncQr) return syncQr;
  const matrixFn = await loadQrMatrixH();
  if (!matrixFn || !url) return null;
  const qr = matrixFn(url);
  if (cache && Array.isArray(qr?.rows) && qr.rows.length) {
    cache.url = url;
    cache.qr = qr;
  }
  return qr;
}

async function loadQrModules() {
  if (!qrModulesLoader) {
    qrModulesLoader = import('/relay/v1/qr.js').catch(() => null);
  }
  return await qrModulesLoader;
}

async function loadQrMatrixAuto() {
  if (vaultModules?.qrMatrixAuto) return vaultModules.qrMatrixAuto;
  const mod = await loadQrModules();
  return typeof mod?.qrMatrixAuto === 'function' ? mod.qrMatrixAuto : null;
}

async function loadQrMatrixH() {
  if (typeof vaultModules?.qrMatrixH === 'function') return vaultModules.qrMatrixH;
  const mod = await loadQrModules();
  if (typeof mod?.qrMatrixH === 'function') return mod.qrMatrixH;
  return typeof mod?.qrMatrixAuto === 'function' ? mod.qrMatrixAuto : null;
}

function patientQrUrl() {
  const origin = String(location.origin || '').replace(/\/+$/, '');
  if (activeVault) return activeVault.buildWaitingRoomUrl({ origin });
  return `${origin}/formulaire${currentPharmacy?.id ? `?pharmacy=${encodeURIComponent(currentPharmacy.id)}` : ''}`;
}

function patientQrPharmacyMeta() {
  const fullUrl = patientQrUrl();
  const pharmacyName = getPosterPharmacyName();
  const rawPhone = currentPharmacy?.phone || activeVault?.meta?.pharmacy?.phone || '';
  const phone = rawPhone && rawPhone !== '—' ? rawPhone : '';
  const hostPath = location.host ? `${location.host}/formulaire` : '/formulaire';
  const footerBrand = !location.host || location.host.includes('pharmasoins.ca')
    ? (hostPath.startsWith('pharmasoins.ca') ? hostPath : 'pharmasoins.ca')
    : `${hostPath} · pharmasoins.ca`;
  return { pharmacyName, phone, hostPath, footerBrand, fullUrl };
}

function syncPatientQrPrintSheet(qrOverride = null) {
  const printHost = $('patient-qr-print-sheet');
  if (!printHost) return;
  const { pharmacyName, phone, footerBrand, fullUrl } = patientQrPharmacyMeta();
  const qr = qrOverride || computeQrMatrixSync(fullUrl, lastPatientQrCache);
  let qrEl = null;
  if (Array.isArray(qr?.rows) && qr.rows.length) {
    qrEl = buildQrSvgElement(qr.rows, {
      withLogo: qr.ecl !== 'L',
      className: 'patient-qr-print-img',
      ariaLabel: 'Code QR du formulaire patient',
    });
  } else {
    const canvas = $('patient-qr-canvas');
    const dataUrl = typeof canvas?.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
    const img = document.createElement('img');
    img.className = 'patient-qr-print-img';
    img.alt = 'Code QR du formulaire patient';
    if (dataUrl) img.src = dataUrl;
    qrEl = img;
  }

  if (patientQrFormat === 'letter') {
    const header = el('div', 'qr-print-text');
    header.append(el('p', 'qr-sheet-pharmacy', pharmacyName));
    if (phone) header.append(el('p', 'qr-sheet-phone', phone));
    header.append(el('h2', 'qr-sheet-heading', 'Scannez pour remplir le formulaire de consultation'));
    const steps = el('ol', 'qr-sheet-steps');
    for (const stepText of [
      'Ouvrez l’appareil photo de votre téléphone.',
      'Scannez ce code QR pour ouvrir le formulaire sécurisé.',
      'Remplissez vos renseignements, puis présentez le code ou votre nom au comptoir.',
    ]) {
      steps.append(el('li', '', stepText));
    }
    const footer = el('div', 'qr-print-text');
    footer.append(
      steps,
      el('p', 'qr-sheet-url', footerBrand),
      el('p', 'qr-sheet-emergency', 'Urgence : 911 · Info-Santé : 811, option 1'),
    );
    printHost.replaceChildren(header, qrEl, footer);
    return;
  }

  const copy = el('div', 'qr-print-text');
  copy.append(el('p', 'qr-sheet-pharmacy', pharmacyName));
  if (phone) copy.append(el('p', 'qr-sheet-phone', phone));
  copy.append(
    el('p', 'qr-sheet-compact-note', 'Scannez avec votre téléphone pour accéder au formulaire patient.'),
    el('p', 'qr-sheet-url', footerBrand),
    el('p', 'qr-sheet-emergency', 'Urgence : 911 · Info-Santé : 811'),
  );
  printHost.replaceChildren(qrEl, copy);
}

function applyPatientQrFormat(format) {
  patientQrFormat = ['letter', 'label', 'receipt'].includes(format) ? format : 'letter';
  for (const btn of document.querySelectorAll?.('#qr-format-group button[data-qr-format]') ?? []) {
    btn.setAttribute('aria-checked', String(btn.dataset.qrFormat === patientQrFormat));
  }
  const sheet = $('patient-qr-sheet');
  if (sheet) sheet.dataset.printFormat = patientQrFormat;
  text('patient-qr-format-hint', (isDashEn() ? QR_FORMAT_HINTS_EN : QR_FORMAT_HINTS)[patientQrFormat]);
  syncPatientQrPrintSheet();
}

function clearPatientQrPrint() {
  if (patientQrPrintCleanupTimer) {
    clearTimeout(patientQrPrintCleanupTimer);
    patientQrPrintCleanupTimer = null;
  }
  document.body?.classList?.remove('print-patient-qr');
  if (document.body?.dataset) delete document.body.dataset.qrPrintFormat;
  const printHost = $('patient-qr-print-sheet');
  if (printHost) {
    printHost.hidden = true;
    printHost.setAttribute('aria-hidden', 'true');
  }
}

function printPatientQrSheet() {
  const { fullUrl } = patientQrPharmacyMeta();
  const finishPrint = (qr) => {
    syncPatientQrPrintSheet(qr);
    clearPatientQrPrint();
    const printHost = $('patient-qr-print-sheet');
    if (printHost) {
      printHost.hidden = false;
      printHost.removeAttribute('aria-hidden');
    }
    if (document.body?.dataset) document.body.dataset.qrPrintFormat = patientQrFormat;
    document.body?.classList?.add('print-patient-qr');
    const onAfterPrint = () => {
      globalThis.removeEventListener?.('afterprint', onAfterPrint);
      clearPatientQrPrint();
    };
    globalThis.addEventListener?.('afterprint', onAfterPrint);
    patientQrPrintCleanupTimer = setTimeout(onAfterPrint, 60_000);
    globalThis.print?.();
  };
  const syncQr = computeQrMatrixSync(fullUrl, lastPatientQrCache);
  if (syncQr) {
    finishPrint(syncQr);
    return;
  }
  void resolveQrMatrix(fullUrl, lastPatientQrCache).then(finishPrint);
}

let prevCasePrintTitle = null;

function clearCasePrint() {
  if (casePrintCleanupTimer) {
    clearTimeout(casePrintCleanupTimer);
    casePrintCleanupTimer = null;
  }
  document.body?.classList?.remove('print-case-sheet');
  if (prevCasePrintTitle !== null) {
    document.title = prevCasePrintTitle;
    prevCasePrintTitle = null;
    updateCasesBadge();
  }
  const printHost = $('case-print-sheet');
  if (printHost) {
    printHost.hidden = true;
    printHost.setAttribute('aria-hidden', 'true');
  }
}

function renderCasePrintSheet(caseObj = selectedCase) {
  const host = $('case-print-sheet');
  if (!host || !caseObj) return;
  host.replaceChildren();

  const page = el('article', 'case-print-page');
  const ph = currentPharmacyProfile ?? currentPharmacy ?? activeVault?.meta?.pharmacy ?? null;
  const identity = caseObj.form?.identity ?? {};
  const answers = caseObj.form?.answers ?? {};
  const clinical = caseObj.clinical ?? {};
  const comps = effectiveTechComplements(caseObj);
  const tr = caseObj.id ? (caseTranslationCache.get(caseTranslationKey(caseObj.id, dashLang())) ?? null) : null;
  const trTexts = tr?.clinicalTexts ?? {};
  const m = metricsFor(caseObj) ?? {};

  // 1. Pharmacy Header
  const header = el('header', 'case-print-header');
  const phBox = el('div', 'case-print-pharmacy');
  phBox.append(el('strong', 'case-print-pharmacy-name', ph?.name || 'Pharmacie'));
  const phAddr = [ph?.street, ph?.city, ph?.province, ph?.postalCode].filter(Boolean).join(', ') || ph?.address || '';
  if (phAddr) phBox.append(el('span', 'case-print-pharmacy-meta', phAddr));
  const phContact = [
    ph?.phone ? `Tél. ${formatDashPhone(ph.phone)}` : '',
    ph?.fax ? `Téléc. ${formatDashPhone(ph.fax)}` : '',
  ].filter(Boolean).join(' · ');
  if (phContact) phBox.append(el('span', 'case-print-pharmacy-meta', phContact));

  const docMeta = el('div', 'case-print-doc-meta');
  docMeta.append(
    el('strong', '', `Consultation ${caseObj.caseCode || ''}`.trim()),
    el('span', '', `Date : ${compactWhen(Date.now()) || dayKey(new Date())}`),
  );
  const pharmInitials = ($('eval-pharm-initials')?.value ?? clinical.evaluation?.pharmInitials ?? '').trim();
  if (pharmInitials) docMeta.append(el('span', '', `Pharmacien : ${pharmInitials}`));
  header.append(phBox, docMeta);
  page.append(header);

  // 2. Patient Identification Bar
  const idBar = el('section', 'case-print-id-bar');
  const patientName = ephemeralPrintHeader.name
    || [identity.firstName, identity.lastName].filter(Boolean).join(' ').trim()
    || String(identity.fullName ?? caseObj.patientName ?? '').trim() || 'Patient';
  const dob = ephemeralPrintHeader.dob || String(identity.dateOfBirth ?? '').trim();
  const age = ageOf(dob);
  const sexMap = { female: 'Féminin', f: 'Féminin', male: 'Masculin', m: 'Masculin', other: 'Autre' };
  const sexLabel = sexMap[String(identity.sex ?? '').toLowerCase()] || '';
  const phone = identity.phone ? formatDashPhone(identity.phone) : '';
  const ramqRaw = ephemeralPrintHeader.ramq || identity.ramq || '';
  const ramq = ramqRaw ? (typeof formatLiveRamq === 'function' ? formatLiveRamq(ramqRaw) : ramqRaw) : '';
  const allergies = comps.allergies || trTexts.allergies || identity.allergies || 'Non précisé';
  const intolerances = comps.intolerances || trTexts.intolerances || identity.intolerances || '';

  const addIdCell = (label, value, extraClass = '') => {
    if (!value) return;
    const cell = el('div', extraClass ? `case-print-id-cell ${extraClass}` : 'case-print-id-cell');
    cell.append(el('span', 'case-print-label', label), el('span', 'case-print-value', value));
    idBar.append(cell);
  };
  addIdCell('Patient', patientName);
  addIdCell('DDN / Âge', [dob, Number.isFinite(age) ? `${age} ans` : ''].filter(Boolean).join(' · '));
  addIdCell('Sexe', sexLabel);
  addIdCell('Téléphone', phone);
  addIdCell('RAMQ', ramq);
  if (ephemeralPrintHeader.stamp) addIdCell('Cachet pharmacie', ephemeralPrintHeader.stamp);
  addIdCell('Allergies', allergies, 'is-alert');
  if (intolerances) addIdCell('Intolérances', intolerances);
  page.append(idBar);

  // 3. Subjective Summary
  const subjSection = el('section', 'case-print-section');
  subjSection.append(el('h2', 'case-print-section-title', 'Subjectif — Motif & synthèse clinique'));
  const motif = tr?.motif || answers.reason || 'Non précisé';
  subjSection.append(el('p', 'case-print-motif', `Motif : ${motif}`));
  const subjText = String(tr?.subjectiveSummary || '').trim()
    || [
      trTexts.onset || answers.onset ? `Début : ${trTexts.onset || answers.onset}` : '',
      answers.course ? `Évolution : ${answers.course}` : '',
      answers.intensity !== undefined && answers.intensity !== '' ? `Intensité : ${answers.intensity}/10` : '',
      trTexts.associated || answers.associated ? `Associés : ${trTexts.associated || answers.associated}` : '',
      trTexts.tried || answers.tried ? `Essayé : ${trTexts.tried || answers.tried}` : '',
    ].filter(Boolean).join(' · ');
  if (subjText) subjSection.append(el('p', 'case-print-body', subjText));
  page.append(subjSection);

  // 4. Objective Data (only non-empty blocks)
  const objBlocks = [];
  const weight = bioWeightKg('tech-weight') ?? m.weightKg ?? clinical.techBiometrics?.weightKg ?? identity.weightKg;
  const height = bioHeightCm('tech-height') ?? m.heightCm ?? clinical.techBiometrics?.heightCm ?? identity.heightCm;
  const bioParts = [
    weight ? `Poids ${weight} kg` : '',
    height ? `Taille ${height} cm` : '',
    m.bmi?.value ? `IMC ${m.bmi.value} kg/m²` : '',
  ].filter(Boolean);
  if (bioParts.length) objBlocks.push({ label: 'Biométrie', text: bioParts.join(' · ') });

  const vitals = Array.isArray(clinical.vitals) ? clinical.vitals : [];
  if (vitals.length) {
    const vitalsText = vitals.slice(-6).map((v) => {
      if (v.kind === 'glycemia') return `Glycémie ${v.glycemia} mmol/L${v.measuredOn ? ` (${v.measuredOn})` : ''}`;
      return `TA ${v.sbp}/${v.dbp} mmHg${v.pulse ? ` · Pouls ${v.pulse}` : ''}${v.measuredOn ? ` (${v.measuredOn})` : ''}`;
    }).join(' ; ');
    objBlocks.push({ label: 'Signes vitaux', text: vitalsText });
  }

  const labs = currentCaseLabs();
  if (labs.length) {
    const labsText = labs.slice(0, 12).map((l) => `${labAnalyteLabel(l.analyte)} : ${l.value}${l.unit ? ` ${l.unit}` : ''}${l.collectedOn ? ` (${l.collectedOn})` : ''}`).join(' ; ');
    objBlocks.push({ label: 'Laboratoires', text: labsText });
  }

  const scoreParts = [
    m.egfrCkdEpi?.value ? `DFGe ${m.egfrCkdEpi.value} mL/min/1,73m²` : '',
    m.clcr?.value ? `ClCr ${m.clcr.value} mL/min` : '',
    m.frs?.score !== null && m.frs?.score !== undefined ? `FRS 10 ans ${m.frs.score} %` : '',
  ].filter(Boolean);
  if (scoreParts.length) objBlocks.push({ label: 'Calculs cliniques', text: scoreParts.join(' · ') });

  const notes = Array.isArray(caseObj.notes) ? caseObj.notes : [];
  if (notes.length) {
    const notesText = notes.slice(-6).map((n) => `${n.at ? `${compactWhen(n.at)} — ` : ''}${n.text || n}`).join('\n');
    objBlocks.push({ label: 'Notes Tech / ATP', text: notesText });
  }

  if (objBlocks.length) {
    const objSection = el('section', 'case-print-section');
    objSection.append(el('h2', 'case-print-section-title', 'Données objectives'));
    const objList = el('div', 'case-print-obj-list');
    for (const blk of objBlocks) {
      const row = el('div', 'case-print-obj-row');
      row.append(el('strong', 'case-print-obj-label', `${blk.label} : `), el('span', 'case-print-obj-val', blk.text));
      objList.append(row);
    }
    objSection.append(objList);
    page.append(objSection);
  }

  // 5. Clinical Treatment Plan
  const planSection = el('section', 'case-print-section');
  const tplTitle = EVAL_TEMPLATE_LABELS[activeEvalTemplate] || 'Note clinique';
  planSection.append(el('h2', 'case-print-section-title', `Plan clinique (${tplTitle})`));
  const assessment = ($('eval-assessment')?.value ?? clinical.evaluation?.assessment ?? '').trim();
  planSection.append(el('div', 'case-print-plan-body', assessment || 'Aucune note clinique saisie.'));
  if (pharmInitials) {
    planSection.append(el('p', 'case-print-initials', `Initiales du pharmacien : ${pharmInitials}`));
  }
  page.append(planSection);

  // 6. Patient Summary Callout
  const patientSummary = ($('intervention-patient-summary')?.value ?? clinical.intervention?.patientSummary ?? '').trim();
  if (patientSummary) {
    const callout = el('section', 'case-print-callout');
    callout.append(
      el('h2', 'case-print-section-title', 'Résumé simplifié pour le patient'),
      el('p', 'case-print-body', patientSummary),
    );
    page.append(callout);
  }

  // 7. Follow-Ups
  const followUps = Array.isArray(caseObj.followUps) ? caseObj.followUps : [];
  if (followUps.length || clinical.noFollowUpRequired === true) {
    const fuSection = el('section', 'case-print-section');
    fuSection.append(el('h2', 'case-print-section-title', 'Suivi'));
    if (followUps.length) {
      const fuList = el('ul', 'case-print-fu-list');
      for (const fu of followUps) {
        const line = [
          ACT_LABELS[fu.actType] ?? fu.actType ?? 'Suivi clinique',
          fu.dueOn ? `Prévu ${fu.dueOn}` : '',
          fu.note ?? '',
        ].filter(Boolean).join(' · ');
        fuList.append(el('li', '', line));
      }
      fuSection.append(fuList);
    } else {
      fuSection.append(el('p', 'case-print-body', 'Aucun suivi requis'));
    }
    page.append(fuSection);
  }

  // 8. Footer
  const footer = el('footer', 'case-print-footer');
  footer.append(el('span', '', 'Document clinique Pharmasoins · Révisez et classez au dossier patient.'));
  page.append(footer);

  host.append(page);
}

function printCaseSummary({ asPdf = false } = {}) {
  if (!selectedCase) return;
  clearCasePrint();
  renderCasePrintSheet(selectedCase);
  const printHost = $('case-print-sheet');
  if (printHost) {
    printHost.hidden = false;
    printHost.removeAttribute('aria-hidden');
  }
  document.body?.classList?.add('print-case-sheet');
  prevCasePrintTitle = document.title;
  const codeSlug = String(selectedCase.caseCode || 'consultation').replace(/[^A-Za-z0-9_-]+/g, '-');
  document.title = `Pharmasoins-${codeSlug}-${dayKey(new Date())}`;
  if (asPdf) {
    text('intervention-message', 'Dans la fenêtre d’impression, choisissez « Enregistrer en PDF » comme destination.');
  }
  const onAfterPrint = () => {
    globalThis.removeEventListener?.('afterprint', onAfterPrint);
    clearCasePrint();
  };
  globalThis.addEventListener?.('afterprint', onAfterPrint);
  casePrintCleanupTimer = globalThis.setTimeout?.(onAfterPrint, 1200) ?? null;
  globalThis.print?.();
}

function patientShortShareUrl({ locale = 'fr' } = {}) {
  const origin = String(location.origin || '').replace(/\/+$/, '');
  if (!activeVault && currentPharmacy?.id && /^[a-zA-Z0-9_-]{3,80}$/.test(currentPharmacy.id)) {
    return `${origin}/p/${encodeURIComponent(currentPharmacy.id)}${locale === 'en' ? '?l=en' : ''}`;
  }
  if (activeVault) return activeVault.buildWaitingRoomUrl({ origin, compact: true });
  return `${origin}/formulaire${locale === 'en' ? '?lang=en' : ''}`;
}

function updateDirectLinkUi() {
  const en = isDashEn();
  const isSms = directLinkChannel === 'sms';
  const smsBtn = $('direct-link-tab-sms');
  const emailBtn = $('direct-link-tab-email');
  const smsByok = getActiveSmsByokConfig();
  const byok = getByokState();
  if (smsBtn) {
    smsBtn.setAttribute('aria-checked', String(isSms));
    smsBtn.classList?.toggle?.('is-selected', isSms);
  }
  if (emailBtn) {
    emailBtn.setAttribute('aria-checked', String(!isSms));
    emailBtn.classList?.toggle?.('is-selected', !isSms);
  }
  const input = $('direct-link-dest');
  if (input) {
    input.type = isSms ? 'tel' : 'email';
    input.inputMode = isSms ? 'tel' : 'email';
    input.placeholder = isSms ? '514-555-0199' : (en ? 'patient@example.ca' : 'patient@exemple.ca');
    input.setAttribute('aria-label', isSms
      ? (en ? 'Patient mobile phone number' : 'Numéro de cellulaire du patient')
      : (en ? 'Patient email address' : 'Adresse courriel du patient'));
  }
  const cap = directLinkCapabilities;
  const channelCap = cap?.ok ? (isSms ? cap.sms : cap.email) : null;
  const serverChannelDisabled = (!isSms || !smsByok) && cap?.ok && channelCap && !channelCap.ready && channelCap.reason === 'self-hosted-only';
  const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
  const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
  const senderEmail = byok.pharmacySenderEmail || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '';
  const qrUrl = patientQrUrl();
  const compactUrl = patientShortShareUrl({ locale });
  const origin = String(location.origin || '').replace(/\/+$/, '');
  const shortFallbackUrl = (!activeVault && currentPharmacy?.id && /^[a-zA-Z0-9_-]{3,80}$/.test(currentPharmacy.id))
    ? `${origin}/p/${encodeURIComponent(currentPharmacy.id)}${locale === 'en' ? '?l=en' : ''}`
    : `${origin}/formulaire${locale === 'en' ? '?lang=en' : ''}`;
  const pmsShare = buildCompactPmsShare({ url: compactUrl, shortFallbackUrl, pharmacyName, locale });
  const smsMsg = buildZeroPhiSmsText({ url: compactUrl, pharmacyName, locale });
  const emailDraft = buildZeroPhiEmailDraft({
    url: qrUrl,
    pharmacyName,
    senderEmail,
    signature: byok.emailSignature,
    locale,
  });
  if ($('direct-link-copy-short-url-btn')) {
    $('direct-link-copy-short-url-btn').hidden = pmsShare.singleSmsSegment;
  }
  if ($('direct-link-sms-uri')) {
    const rawDest = isSms ? String($('direct-link-dest')?.value ?? '').replace(/[^\d+]/g, '') : '';
    $('direct-link-sms-uri').href = `sms:${rawDest}?&body=${encodeURIComponent(smsMsg)}`;
  }
  const rawEmail = !isSms ? String($('direct-link-dest')?.value ?? '').trim() : '';
  if ($('direct-link-mailto-btn')) {
    $('direct-link-mailto-btn').href = emailDraft.mailtoHref(rawEmail);
  }
  if ($('direct-link-outlook-btn')) {
    $('direct-link-outlook-btn').href = emailDraft.outlookWebHref(rawEmail);
  }
  if ($('direct-link-gmail-btn')) {
    $('direct-link-gmail-btn').href = emailDraft.gmailHref(rawEmail);
  }
  const openEmailBtn = $('direct-link-open-email-btn');
  if (openEmailBtn) {
    const pref = byok.emailClientPref || 'mailto';
    if (pref === 'outlook') {
      openEmailBtn.href = emailDraft.outlookWebHref(rawEmail);
      openEmailBtn.target = '_blank';
      openEmailBtn.rel = 'noopener noreferrer';
      openEmailBtn.textContent = en ? 'Open Outlook Web' : 'Ouvrir Outlook Web';
    } else if (pref === 'gmail') {
      openEmailBtn.href = emailDraft.gmailHref(rawEmail);
      openEmailBtn.target = '_blank';
      openEmailBtn.rel = 'noopener noreferrer';
      openEmailBtn.textContent = en ? 'Open Gmail' : 'Ouvrir Gmail';
    } else if (pref === 'copy') {
      openEmailBtn.href = '#';
      openEmailBtn.removeAttribute('target');
      openEmailBtn.removeAttribute('rel');
      openEmailBtn.textContent = en ? 'Copy email draft' : 'Copier le brouillon de courriel';
    } else {
      openEmailBtn.href = emailDraft.mailtoHref(rawEmail);
      openEmailBtn.removeAttribute('target');
      openEmailBtn.removeAttribute('rel');
      openEmailBtn.textContent = en ? 'Open my email' : 'Ouvrir mon courriel';
    }
  }
  const senderNote = $('direct-link-sender-note');
  if (senderNote) {
    if (senderEmail) {
      senderNote.textContent = en
        ? `Configured email: ${senderEmail}`
        : `Messagerie configurée : ${senderEmail}`;
      senderNote.hidden = false;
    } else {
      senderNote.hidden = true;
    }
  }
  const serverSmsReady = Boolean(cap?.ok && cap.sms?.ready);
  const serverEmailReady = Boolean(cap?.ok && cap.email?.ready);
  const anyDirectReady = Boolean(smsByok || serverSmsReady || serverEmailReady);
  const currentChannelReady = (isSms && Boolean(smsByok)) || Boolean(channelCap?.ready);
  const probeFinished = directLinkCapabilitiesLoaded || Boolean(cap?.ok);
  const controlsWrap = $('direct-link-send-controls-wrap');
  const smsFallbackBox = $('direct-link-sms-fallback');
  const statusPill = $('direct-link-channel-status');
  if (controlsWrap) {
    // Only show integrated send controls when configured & ready (or before initial capability probe finishes on local servers).
    const hideControls = Boolean(probeFinished && !anyDirectReady);
    controlsWrap.hidden = hideControls;
  }
  if (smsFallbackBox) {
    smsFallbackBox.hidden = !(probeFinished && !currentChannelReady);
  }
  const sendBtn = $('direct-link-send-btn');
  if (sendBtn) {
    sendBtn.textContent = en
      ? (isSms ? 'Send by SMS' : 'Send by email')
      : (isSms ? 'Envoyer par SMS' : 'Envoyer par courriel');
    sendBtn.hidden = Boolean(probeFinished && !currentChannelReady);
    sendBtn.disabled = directLinkBusy || !currentChannelReady;
  }
  const demoNotice = $('direct-link-demo-notice');
  const isServerDemoMode = Boolean(!(isSms && smsByok) && cap?.ok && channelCap?.mode === 'demo');
  if (demoNotice) {
    demoNotice.hidden = !isServerDemoMode;
    if (isServerDemoMode) {
      demoNotice.textContent = en
        ? 'Demo mode only — send this generic link strictly to your own test phone or email, never to a real patient.'
        : 'Mode démonstration uniquement — envoyez ce lien générique seulement à votre propre téléphone ou courriel d’essai, jamais à un vrai patient.';
    }
  }
  if (isSms && smsByok) {
    const provMeta = SMS_PROVIDER_LABELS[smsByok.smsProvider || 'telnyx'] || SMS_PROVIDER_LABELS.telnyx;
    text('direct-link-channel-status', en ? `Configured · ${provMeta.en}` : `Configuré · ${provMeta.fr}`);
    if (statusPill) statusPill.className = 'direct-link-status-pill is-ready';
    return;
  }
  if (!probeFinished) {
    text('direct-link-channel-status', en ? 'Checking…' : 'Vérification…');
    if (statusPill) statusPill.className = 'direct-link-status-pill';
    return;
  }
  if (cap?.ok && channelCap?.mode === 'live') {
    text('direct-link-channel-status', en ? 'Ready' : 'Prêt');
    if (statusPill) statusPill.className = 'direct-link-status-pill is-ready';
  } else if (cap?.ok && channelCap?.mode === 'demo') {
    text('direct-link-channel-status', en ? 'Demo mode (self-test only)' : 'Mode démo (essai seulement)');
    if (statusPill) statusPill.className = 'direct-link-status-pill is-ready';
  } else if (cap?.ok && channelCap?.mode === 'simulated') {
    text('direct-link-channel-status', en ? 'Local simulation mode' : 'Mode simulation local');
    if (statusPill) statusPill.className = 'direct-link-status-pill is-ready';
  } else {
    text('direct-link-channel-status', en ? 'Not set up' : 'Non configuré');
    if (statusPill) statusPill.className = 'direct-link-status-pill is-off';
  }
}

function setDirectLinkChannel(channel, { clearInput = false } = {}) {
  directLinkChannel = channel === 'email' ? 'email' : 'sms';
  if (clearInput && $('direct-link-dest')) $('direct-link-dest').value = '';
  text('direct-link-status', '');
  updateDirectLinkUi();
}

async function directLinkAuthHeaders({ force = false } = {}) {
  if (!activeVault?.publicInboxClient || typeof activeVault.publicInboxClient.ensureSession !== 'function') return {};
  if (typeof activeVault.isOnlineRelayAllowed === 'function' && !activeVault.isOnlineRelayAllowed()) return {};
  try {
    const token = await activeVault.publicInboxClient.ensureSession({
      ...(typeof activeVault.publicInboxAuthOpts === 'function'
        ? activeVault.publicInboxAuthOpts()
        : {
            vaultId: activeVault.meta?.vaultId,
            publicJwk: activeVault.meta?.inboxIdentity?.publicJwk,
            privateJwk: activeVault.inboxPrivateJwk,
            crypto: activeVault.crypto,
          }),
      force,
    });
    return token ? { 'x-ps-inbox-token': token } : {};
  } catch {
    return {};
  }
}

async function refreshDirectLinkStatus() {
  try {
    let reply = null;
    if (activeVault) {
      const headers = await directLinkAuthHeaders();
      const res = await fetch('/api/direct-link', { method: 'GET', cache: 'no-store', headers });
      reply = res.ok ? await res.json().catch(() => null) : null;
    } else {
      reply = await api('pharmacy-direct-link-status');
    }
    directLinkCapabilities = reply?.ok ? reply : null;
  } catch {
    directLinkCapabilities = null;
  } finally {
    directLinkCapabilitiesLoaded = true;
  }
  const cap = directLinkCapabilities;
  if (cap?.ok) {
    const currentReady = directLinkChannel === 'sms' ? cap.sms?.ready : cap.email?.ready;
    const otherChannel = directLinkChannel === 'sms' ? 'email' : 'sms';
    const otherReady = otherChannel === 'sms' ? cap.sms?.ready : cap.email?.ready;
    if (currentReady === false && otherReady === true) {
      directLinkChannel = otherChannel;
    }
  }
  updateDirectLinkUi();
}

async function sendDirectLink() {
  if (directLinkBusy) return;
  const raw = ($('direct-link-dest')?.value ?? '').trim();
  const isSms = directLinkChannel === 'sms';
  if (isSms) {
    const digits = raw.replace(/\D/g, '');
    if (/[^\d\s().+-]/.test(raw) || digits.length < 10 || digits.length > 11 || (digits.length === 11 && !digits.startsWith('1'))) {
      text('direct-link-status', 'Entrez un numéro de 10 chiffres valide (ex. 514-555-0199).');
      $('direct-link-dest')?.focus?.();
      return;
    }
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw)) {
    text('direct-link-status', 'Entrez une adresse courriel valide.');
    $('direct-link-dest')?.focus?.();
    return;
  }

  directLinkBusy = true;
  updateDirectLinkUi();
  text('direct-link-status', isSms ? 'Envoi du SMS en cours…' : 'Envoi du courriel en cours…');
  try {
    const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
    const smsByok = isSms ? getActiveSmsByokConfig() : null;
    if (isSms && smsByok) {
      const shareUrl = patientShortShareUrl({ locale });
      const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
      const smsRes = await sendByokSms({
        config: smsByok,
        to: raw,
        url: shareUrl,
        pharmacyName,
        locale,
        piiScanner: scanPublicModePii,
      });
      if (smsRes.ok) {
        if ($('direct-link-dest')) $('direct-link-dest').value = '';
        text('direct-link-status', 'Lien envoyé directement par SMS (sans passer par pharmasoins.ca).');
      } else {
        text('direct-link-status', smsRes.message || 'Échec de l’envoi SMS direct.');
      }
      return;
    }
    let reply = null;
    if (activeVault) {
      const baseUrl = patientQrUrl();
      const u = new URL(baseUrl, location.origin);
      if (locale === 'en') u.searchParams.set('lang', 'en');
      if (isSms && u.toString().length > 512 && u.hash.startsWith('#')) {
        const hp = new URLSearchParams(u.hash.slice(1));
        const pn = hp.get('pn');
        if (pn && pn.length > 40) {
          hp.set('pn', pn.slice(0, 40).trim());
          u.hash = hp.toString();
        }
      }
      const sendUrl = u.toString();
      const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
      const postDirectLink = async (forceRefresh = false) => {
        const headers = { 'content-type': 'application/json', ...(await directLinkAuthHeaders({ force: forceRefresh })) };
        const res = await fetch('/api/direct-link', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            channel: directLinkChannel,
            destination: raw,
            locale,
            url: sendUrl,
            pharmacyName,
          }),
        });
        return res.json().catch(() => null);
      };
      reply = await postDirectLink(false);
      if (!reply?.ok && reply?.code === 'direct-link-auth-required') {
        reply = await postDirectLink(true);
      }
    } else {
      reply = await api('pharmacy-send-direct-link', {
        channel: directLinkChannel,
        destination: raw,
        locale,
        origin: location.origin,
      });
    }
    if (reply?.ok) {
      if ($('direct-link-dest')) $('direct-link-dest').value = '';
      const simNote = reply.simulated
        ? ' (mode simulation local)'
        : (reply.demoOnly ? ' (mode démo — essai seulement)' : '');
      text('direct-link-status', isSms
        ? `Lien envoyé par SMS${simNote}.`
        : `Lien envoyé par courriel${simNote}.`);
      return;
    }
    const code = reply?.code ?? '';
    if (code === 'recipient-rate-limited' || code === 'pharmacy-rate-limited') {
      const wait = reply?.retryAfterSec ? ` (${reply.retryAfterSec} s)` : '';
      text('direct-link-status', `Limite d’envoi atteinte — veuillez patienter${wait} avant un nouvel envoi.`);
    } else if (code === 'sms-unavailable' || code === 'email-unavailable') {
      text('direct-link-status', 'Service non configuré pour le moment — utilisez « Copier le lien » ci-dessous.');
    } else if (code === 'direct-link-auth-required') {
      text('direct-link-status', 'Session d’envoi expirée — cliquez sur « Actualiser », puis réessayez.');
    } else if (code === 'url-invalid') {
      text('direct-link-status', 'Lien trop long ou invalide — utilisez « Copier le lien » ci-dessous.');
    } else if (code === 'phone-invalid') {
      text('direct-link-status', 'Numéro de téléphone invalide.');
    } else if (code === 'email-invalid') {
      text('direct-link-status', 'Adresse courriel invalide.');
    } else {
      const detail = reply?.detailCode ? ` (code ${reply.detailCode})` : '';
      text('direct-link-status', `Impossible d’envoyer le lien direct pour le moment${detail}.`);
    }
  } catch {
    text('direct-link-status', 'Impossible d’envoyer le lien direct pour le moment.');
  } finally {
    directLinkBusy = false;
    updateDirectLinkUi();
  }
}

async function openPatientQrDialog({ focusDirectLink = false } = {}) {
  syncCustomPosterInputs();
  const { pharmacyName, phone, footerBrand, fullUrl } = patientQrPharmacyMeta();
  text('patient-qr-pharmacy-name', pharmacyName);
  text('patient-qr-pharmacy-phone', phone);
  text('patient-qr-url-caption', footerBrand);
  const link = $('patient-qr-link');
  if (link) {
    link.href = fullUrl;
    link.textContent = fullUrl;
  }
  const matrixFn = await loadQrMatrixH();
  const canvas = $('patient-qr-canvas');
  if (matrixFn) {
    const qr = matrixFn(fullUrl);
    if (Array.isArray(qr?.rows) && qr.rows.length) {
      lastPatientQrCache = { url: fullUrl, qr };
    }
    if (canvas && typeof drawHandoff === 'function') {
      drawHandoff(canvas, qr.rows, { withLogo: qr.ecl !== 'L' });
    }
  }
  applyPatientQrFormat(patientQrFormat);
  text('patient-qr-message', '');
  text('direct-link-status', '');
  directLinkCapabilities = null;
  updateDirectLinkUi();
  void refreshDirectLinkStatus();
  showModal($('patient-qr-dialog'), true);
  if (focusDirectLink && !$('direct-link-send-controls-wrap')?.hidden) {
    $('direct-link-dest')?.focus?.({ preventScroll: true });
  }
}

const QR_STUDIO_TEMPLATES = [
  { id: 'poster-full', fr: 'Affiche complète', en: 'Full poster' },
  { id: 'counter-stand', fr: 'Chevalet comptoir', en: 'Counter stand' },
  { id: 'bilingual-poster', fr: 'Affiche bilingue', en: 'Bilingual poster' },
  { id: 'label', fr: 'Étiquette', en: 'Label' },
  { id: 'receipt', fr: 'Reçu', en: 'Receipt' },
];

function qrStudioCopy(template) {
  const en = dashLang() === 'en';
  const { pharmacyName, phone, footerBrand, fullUrl } = patientQrPharmacyMeta();
  const common = {
    pharmacyName,
    phone,
    url: footerBrand,
    fullUrl,
    subtitle: '',
    privacy: en ? 'Confidential · Encrypted client-side for your pharmacy' : 'Confidentiel · Chiffré sur l’appareil avant l’envoi',
    scanCue: en ? 'Scan with your camera' : 'Scannez avec l’appareil photo',
    foldGuide: en ? '✂ — Fold here · counter stand front —' : '✂ — Plier ici · face avant du chevalet —',
    emergency: en ? 'Emergency: 911 · Info-Santé: 811, option 1' : 'Urgence : 911 · Info-Santé : 811, option 1',
  };
  if (template === 'counter-stand') {
    return {
      ...common,
      title: en ? 'Consultation form' : 'Formulaire de consultation',
      lines: en
        ? ['Open your phone camera.', 'Scan the QR code opposite.', 'Submit your request to the counter.']
        : ['Ouvrez l’appareil photo du téléphone.', 'Scannez le code QR ci-contre.', 'Envoyez votre demande au comptoir.'],
    };
  }
  if (template === 'bilingual-poster') {
    const frSteps = [
      'Ouvrez l’appareil photo de votre téléphone.',
      'Scannez ce code QR pour ouvrir le formulaire sécurisé.',
      'Remplissez votre demande avant d’aller au comptoir.',
    ];
    const enSteps = [
      'Open your phone camera.',
      'Scan this QR code to open the secure form.',
      'Complete your request before heading to the counter.',
    ];
    return {
      ...common,
      title: 'Consultation en ligne',
      subtitle: 'Online consultation',
      scanCue: 'Scannez avec votre téléphone · Scan with your phone',
      privacy: 'Confidentiel · Encrypted client-side for your pharmacy',
      emergency: 'Urgence / Emergency : 911 · Info-Santé : 811',
      frSteps,
      enSteps,
      lines: [...frSteps, ...enSteps],
    };
  }
  if (template === 'label') {
    return {
      ...common,
      title: en ? 'Online consultation' : 'Consultation en ligne',
      lines: [en ? 'Scan with your phone to access the secure patient form.' : 'Scannez avec votre téléphone pour accéder au formulaire sécurisé.'],
    };
  }
  if (template === 'receipt') {
    return {
      ...common,
      title: en ? 'Patient consultation form' : 'Formulaire patient en ligne',
      lines: [
        en ? 'Scan this QR code with your phone to fill out the secure form.' : 'Scannez ce code QR avec votre téléphone pour remplir le formulaire sécurisé.',
        common.emergency,
      ],
    };
  }
  return {
    ...common,
    title: en ? 'Fill out your consultation form online' : 'Remplissez votre demande de consultation en ligne',
    lines: en
      ? ['Open your phone camera.', 'Scan this QR code to open the secure form.', 'Complete your request before heading to the counter.']
      : ['Ouvrez l’appareil photo de votre téléphone.', 'Scannez ce code QR pour ouvrir le formulaire sécurisé.', 'Remplissez votre demande avant de vous présenter au comptoir.'],
  };
}

function renderSettingsStats() {
  const openCases = allCases.filter((item) => !closed.has(item.status));
  const doneCases = allCases.filter((item) => item.status === 'done' || item.status === 'completed');
  const urgentCases = allCases.filter((item) => item.urgency === 'urgent' && !closed.has(item.status));
  const pendingFollowUps = allFollowUps.filter((item) => item.status === 'pending');
  text('stat-cases-open', String(openCases.length));
  text('stat-cases-done', String(doneCases.length));
  text('stat-cases-urgent', String(urgentCases.length));
  text('stat-followups-count', String(pendingFollowUps.length));

  const durations = allCases.map((item) => {
    const start = new Date(item?.createdAt ?? 0).getTime();
    if (!Number.isFinite(start) || start <= 0) return null;
    const endRaw = item?.completedAt ?? item?.clinical?.completedAt ?? item?.updatedAt;
    const end = new Date(endRaw ?? 0).getTime();
    if (!Number.isFinite(end) || end < start) return null;
    return end - start;
  }).filter((value) => value !== null);
  const average = durations.length
    ? durations.reduce((sum, value) => sum + value, 0) / durations.length
    : NaN;
  text('stat-avg-duration', durations.length ? formatStatsDuration(average) : '—');

  const breakdown = $('stat-categories-breakdown');
  if (breakdown) {
    const counts = { consultation: 0, 'nouveau-dossier': 0, voyage: 0, cou: 0 };
    for (const item of allCases) {
      const category = caseCategory(item);
      if (Object.hasOwn(counts, category)) counts[category] += 1;
    }
    breakdown.replaceChildren();
    for (const [key, label] of (isDashEn() ? [
      ['consultation', 'Consultation'],
      ['nouveau-dossier', 'New file'],
      ['voyage', 'Travel health'],
      ['cou', 'EC'],
    ] : [
      ['consultation', 'Consultation'],
      ['nouveau-dossier', 'Nouveau dossier'],
      ['voyage', 'Santé voyage'],
      ['cou', 'COU'],
    ])) {
      const row = el('li', 'stat-category-row');
      row.append(el('span', 'stat-category-label', `${label} : `), el('strong', 'stat-category-count', String(counts[key])));
      breakdown.append(row);
    }
  }
}

function setQrStudioTemplate(template) {
  qrStudioTemplate = QR_STUDIO_TEMPLATES.some((item) => item.id === template) ? template : 'poster-full';
  for (const button of document.querySelectorAll?.('#settings-qr-studio button[data-qr-template]') ?? []) {
    const active = button.dataset.qrTemplate === qrStudioTemplate;
    const tpl = QR_STUDIO_TEMPLATES.find((item) => item.id === button.dataset.qrTemplate);
    if (tpl && button.classList?.contains('qr-studio-template-btn')) {
      button.textContent = en ? tpl.en : tpl.fr;
    }
    button.setAttribute?.('aria-checked', String(active));
    button.classList?.toggle?.('is-selected', active);
  }
  if ($('settings-qr-sheet')) $('settings-qr-sheet').dataset.qrTemplate = qrStudioTemplate;
  void renderSettingsQrStudio();
}

async function renderSettingsQrStudio() {
  const studio = $('settings-qr-studio');
  if (!studio) return;
  const en = dashLang() === 'en';
  if ($('settings-qr-compliance-gate')) {
    const showLiveGate = Boolean(
      activeVault
      && activeVault.isLivePatientMode?.()
      && !activeVault.hasComplianceConsent?.('zeroKnowledgeRelay'),
    );
    $('settings-qr-compliance-gate').hidden = !showLiveGate;
  }
  const qrMsgId = $('settings-qr-message') ? 'settings-qr-message' : 'settings-qr-studio-message';
  let canvas = $('settings-qr-canvas') || $('settings-qr-preview');
  if (!canvas) {
    const toolbar = el('div', 'qr-studio-toolbar');
    toolbar.setAttribute('role', 'radiogroup');
    for (const template of QR_STUDIO_TEMPLATES) {
      const button = el('button', 'chip qr-studio-template-btn', en ? template.en : template.fr);
      button.type = 'button';
      button.dataset.qrTemplate = template.id;
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(template.id === qrStudioTemplate));
      toolbar.append(button);
    }
    canvas = document.createElement('canvas');
    canvas.id = 'settings-qr-canvas';
    canvas.className = 'handoff-qr qr-studio-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', en ? 'Patient form QR code' : 'Code QR du formulaire patient');
    const status = el('p', 'status small', '');
    status.id = qrMsgId;
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const actions = el('div', 'actions qr-studio-actions');
    for (const [id, label] of [
      ['settings-qr-print', en ? 'Print' : 'Imprimer'],
      ['settings-qr-download', en ? 'Download PNG' : 'Télécharger PNG'],
      ['settings-qr-copy', en ? 'Copy link' : 'Copier le lien'],
    ]) {
      if ($(id)) continue;
      const button = el('button', 'secondary compact-btn', label);
      button.type = 'button';
      button.id = id;
      actions.append(button);
    }
    studio.append(toolbar, canvas, actions, status);
  }
  if (canvas) {
    canvas.setAttribute('aria-label', en ? 'Patient form QR code' : 'Code QR du formulaire patient');
  }
  for (const [id, label] of [
    ['settings-qr-print', en ? 'Print' : 'Imprimer'],
    ['settings-qr-download', en ? 'Download PNG' : 'Télécharger PNG'],
    ['settings-qr-copy', en ? 'Copy link' : 'Copier le lien'],
  ]) {
    if ($(id)) $(id).textContent = label;
  }
  for (const button of document.querySelectorAll?.('#settings-qr-studio button[data-qr-template]') ?? []) {
    const active = button.dataset.qrTemplate === qrStudioTemplate;
    const tpl = QR_STUDIO_TEMPLATES.find((item) => item.id === button.dataset.qrTemplate);
    if (tpl && button.classList?.contains('qr-studio-template-btn')) {
      button.textContent = en ? tpl.en : tpl.fr;
    }
    button.setAttribute?.('aria-checked', String(active));
    button.classList?.toggle?.('is-selected', active);
    if (button.dataset.qrStudioBound) continue;
    button.dataset.qrStudioBound = '1';
    button.addEventListener('click', () => setQrStudioTemplate(button.dataset.qrTemplate));
  }
  if ($('settings-qr-print') && !$('settings-qr-print').dataset.qrStudioBound) {
    $('settings-qr-print').dataset.qrStudioBound = '1';
    $('settings-qr-print').addEventListener('click', printSettingsQrStudio);
  }
  if ($('settings-qr-download') && !$('settings-qr-download').dataset.qrStudioBound) {
    $('settings-qr-download').dataset.qrStudioBound = '1';
    $('settings-qr-download').addEventListener('click', () => {
      const dlCopy = qrStudioCopy(qrStudioTemplate);
      const dlSteps = qrStudioTemplate === 'bilingual-poster'
        ? [...(dlCopy.frSteps ?? []).slice(0, 1), ...(dlCopy.enSteps ?? []).slice(0, 1)]
        : dlCopy.lines;
      const cached = lastSettingsQrCache.url === dlCopy.fullUrl ? lastSettingsQrCache.qr : null;
      downloadQrPng($('settings-qr-canvas') || $('settings-qr-preview'), `pharmasoins-qr-${qrStudioTemplate}.png`, {
        pharmacyName: dlCopy.pharmacyName,
        phone: dlCopy.phone,
        title: dlCopy.title,
        steps: dlSteps,
        emergency: dlCopy.emergency,
        locale: dashLang(),
        ...(cached?.rows?.length ? { matrix: cached.rows, withLogo: cached.ecl !== 'L' } : {}),
      });
      text(qrMsgId, en ? 'QR code downloaded.' : 'Code QR téléchargé.');
    });
  }
  if ($('settings-qr-copy') && !$('settings-qr-copy').dataset.qrStudioBound) {
    $('settings-qr-copy').dataset.qrStudioBound = '1';
    $('settings-qr-copy').addEventListener('click', () => {
      void copyText(patientQrUrl(), qrMsgId, en ? 'Patient link copied.' : 'Lien patient copié.');
    });
  }
  const copy = qrStudioCopy(qrStudioTemplate);
  syncCustomPosterInputs();
  if ($('settings-qr-pharmacy')) $('settings-qr-pharmacy').textContent = copy.pharmacyName;
  if ($('settings-qr-phone')) {
    $('settings-qr-phone').textContent = copy.phone;
    $('settings-qr-phone').hidden = !copy.phone;
  }
  if ($('settings-qr-sheet')) $('settings-qr-sheet').dataset.qrTemplate = qrStudioTemplate;
  if ($('settings-qr-fold-guide')) {
    $('settings-qr-fold-guide').textContent = copy.foldGuide;
    $('settings-qr-fold-guide').hidden = qrStudioTemplate !== 'counter-stand';
  }
  if ($('settings-qr-scan-cue')) $('settings-qr-scan-cue').textContent = copy.scanCue;
  if ($('settings-qr-headline')) $('settings-qr-headline').textContent = copy.title;
  if ($('settings-qr-subheadline')) {
    $('settings-qr-subheadline').textContent = copy.subtitle || '';
    $('settings-qr-subheadline').hidden = !copy.subtitle;
  }
  const stepsList = $('settings-qr-steps');
  const biCols = $('settings-qr-bilingual-cols');
  if (qrStudioTemplate === 'bilingual-poster' && biCols) {
    if (stepsList) stepsList.hidden = true;
    const buildLangCol = (badgeLabel, items) => {
      const col = el('div', 'settings-qr-lang-col');
      col.append(el('p', 'settings-qr-lang-badge', badgeLabel));
      const ol = el('ol', 'settings-qr-steps');
      for (const itemText of items) ol.append(el('li', '', itemText));
      col.append(ol);
      return col;
    };
    biCols.replaceChildren(
      buildLangCol('FRANÇAIS', copy.frSteps ?? []),
      buildLangCol('ENGLISH', copy.enSteps ?? []),
    );
    biCols.hidden = false;
  } else {
    if (biCols) {
      biCols.hidden = true;
      biCols.replaceChildren();
    }
    if (stepsList) {
      stepsList.hidden = false;
      stepsList.replaceChildren();
      for (const line of copy.lines) {
        const li = document.createElement('li');
        li.textContent = line;
        stepsList.append(li);
      }
    }
  }
  if ($('settings-qr-url')) $('settings-qr-url').textContent = copy.url;
  if ($('settings-qr-emergency')) $('settings-qr-emergency').textContent = copy.emergency;
  const directLink = $('settings-qr-direct-link');
  if (directLink) {
    directLink.href = copy.fullUrl;
    directLink.textContent = copy.fullUrl;
  }
  const qr = await resolveQrMatrix(copy.fullUrl, lastSettingsQrCache);
  if (qr && canvas && typeof drawHandoff === 'function') {
    drawHandoff(canvas, qr.rows, { withLogo: qr.ecl !== 'L' });
  }
  const label = $('settings-qr-studio-template-label');
  if (label) {
    const template = QR_STUDIO_TEMPLATES.find((item) => item.id === qrStudioTemplate);
    label.textContent = template ? (en ? template.en : template.fr) : '';
  }
}

function clearSettingsQrPrint() {
  if (settingsQrPrintCleanupTimer) {
    clearTimeout(settingsQrPrintCleanupTimer);
    settingsQrPrintCleanupTimer = null;
  }
  document.body?.classList?.remove('print-settings-qr', 'print-qr-studio');
  if (document.body?.dataset) delete document.body.dataset.settingsQrTemplate;
  const printHost = $('settings-qr-print-sheet');
  if (printHost) {
    printHost.hidden = true;
    printHost.setAttribute('aria-hidden', 'true');
    printHost.replaceChildren();
  }
}

function buildSettingsPrintSteps(lines, { compact = false } = {}) {
  const list = el('ol', compact ? 'settings-qr-print-steps is-compact' : 'settings-qr-print-steps');
  lines.forEach((line, idx) => {
    const li = document.createElement('li');
    const num = el('span', 'settings-qr-step-num', String(idx + 1));
    num.setAttribute('aria-hidden', 'true');
    const txt = el('span', 'settings-qr-step-text', line);
    li.append(num, txt);
    list.append(li);
  });
  return list;
}

function printSettingsQrStudio() {
  const en = dashLang() === 'en';
  const qrMsgId = $('settings-qr-message') ? 'settings-qr-message' : 'settings-qr-studio-message';
  const copy = qrStudioCopy(qrStudioTemplate);
  const finishPrint = (qr) => {
    const printHost = $('settings-qr-print-sheet');
    if (!Array.isArray(qr?.rows) || !qr.rows.length || !printHost) {
      text(qrMsgId, en ? 'QR code unavailable.' : 'Code QR indisponible.');
      return;
    }
    clearSettingsQrPrint();
    const svgQr = buildQrSvgElement(qr.rows, {
      withLogo: qr.ecl !== 'L',
      className: 'settings-qr-print-img',
      ariaLabel: en ? 'Patient form QR code' : 'Code QR du formulaire patient',
    });
    const makeHeader = () => {
      const hdr = el('header', 'settings-qr-print-header');
      hdr.append(el('p', 'settings-qr-print-pharmacy', copy.pharmacyName));
      if (copy.phone) hdr.append(el('p', 'settings-qr-print-phone', copy.phone));
      return hdr;
    };
    const makeFooter = ({ includePrivacy = true, includeEmergency = true } = {}) => {
      const ftr = el('footer', 'settings-qr-print-footer');
      if (includePrivacy && copy.privacy) ftr.append(el('p', 'settings-qr-print-privacy', copy.privacy));
      ftr.append(el('p', 'settings-qr-print-url', copy.url));
      if (includeEmergency && copy.emergency) ftr.append(el('p', 'settings-qr-print-emergency', copy.emergency));
      return ftr;
    };

    const nodes = [];
    if (qrStudioTemplate === 'counter-stand') {
      nodes.push(el('p', 'settings-qr-print-fold-guide', copy.foldGuide));
      const card = el('div', 'settings-qr-print-stand-card');
      card.append(el('div', 'settings-qr-print-accent'));
      const grid = el('div', 'settings-qr-print-stand-grid');
      const qrCol = el('div', 'settings-qr-print-qr-frame');
      qrCol.append(svgQr);
      const copyCol = el('div', 'settings-qr-print-stand-copy');
      copyCol.append(
        makeHeader(),
        el('h1', 'settings-qr-print-title', copy.title),
        buildSettingsPrintSteps(copy.lines, { compact: true }),
        makeFooter({ includePrivacy: false, includeEmergency: true }),
      );
      grid.append(qrCol, copyCol);
      card.append(grid);
      nodes.push(card);
    } else if (qrStudioTemplate === 'bilingual-poster') {
      const card = el('div', 'settings-qr-print-card');
      card.append(el('div', 'settings-qr-print-accent'));
      const inner = el('div', 'settings-qr-print-card-inner');
      inner.append(
        makeHeader(),
        el('h1', 'settings-qr-print-title', copy.title),
        el('p', 'settings-qr-print-subtitle', copy.subtitle),
      );
      const qrFrame = el('div', 'settings-qr-print-qr-frame');
      qrFrame.append(svgQr, el('p', 'settings-qr-print-cue', copy.scanCue));
      const biGrid = el('div', 'settings-qr-print-bilingual');
      const makeCol = (badge, steps) => {
        const col = el('div', 'settings-qr-print-lang-col');
        col.append(el('p', 'settings-qr-print-lang-badge', badge), buildSettingsPrintSteps(steps, { compact: true }));
        return col;
      };
      biGrid.append(makeCol('FRANÇAIS', copy.frSteps ?? []), makeCol('ENGLISH', copy.enSteps ?? []));
      inner.append(qrFrame, biGrid, makeFooter());
      card.append(inner);
      nodes.push(card);
    } else if (qrStudioTemplate === 'label') {
      const grid = el('div', 'settings-qr-print-label-grid');
      const qrWrap = el('div', 'settings-qr-print-label-qr');
      qrWrap.append(svgQr);
      const copyCol = el('div', 'settings-qr-print-label-copy');
      copyCol.append(
        el('p', 'settings-qr-print-pharmacy', copy.pharmacyName),
        el('h1', 'settings-qr-print-title', copy.title),
      );
      for (const line of copy.lines) copyCol.append(el('p', 'settings-qr-print-line', line));
      if (copy.phone) copyCol.append(el('p', 'settings-qr-print-phone', copy.phone));
      copyCol.append(el('p', 'settings-qr-print-url', copy.url));
      grid.append(qrWrap, copyCol);
      nodes.push(grid);
    } else if (qrStudioTemplate === 'receipt') {
      const receipt = el('div', 'settings-qr-print-receipt');
      receipt.append(el('p', 'settings-qr-print-pharmacy', copy.pharmacyName));
      if (copy.phone) receipt.append(el('p', 'settings-qr-print-phone', copy.phone));
      receipt.append(el('h1', 'settings-qr-print-title', copy.title), svgQr);
      for (const line of copy.lines) receipt.append(el('p', 'settings-qr-print-line', line));
      receipt.append(el('p', 'settings-qr-print-url', copy.url));
      nodes.push(receipt);
    } else {
      const card = el('div', 'settings-qr-print-card');
      card.append(el('div', 'settings-qr-print-accent'));
      const inner = el('div', 'settings-qr-print-card-inner');
      const qrFrame = el('div', 'settings-qr-print-qr-frame');
      qrFrame.append(svgQr, el('p', 'settings-qr-print-cue', copy.scanCue));
      inner.append(
        makeHeader(),
        el('h1', 'settings-qr-print-title', copy.title),
        qrFrame,
        buildSettingsPrintSteps(copy.lines),
        makeFooter(),
      );
      card.append(inner);
      nodes.push(card);
    }

    printHost.dataset.qrTemplate = qrStudioTemplate;
    printHost.replaceChildren(...nodes);
    printHost.hidden = false;
    printHost.removeAttribute('aria-hidden');
    if (document.body?.dataset) document.body.dataset.settingsQrTemplate = qrStudioTemplate;
    document.body?.classList?.add('print-settings-qr');
    const cleanup = () => {
      globalThis.removeEventListener?.('afterprint', cleanup);
      clearSettingsQrPrint();
    };
    globalThis.addEventListener?.('afterprint', cleanup);
    settingsQrPrintCleanupTimer = globalThis.setTimeout?.(cleanup, 60_000);
    globalThis.print?.();
  };

  const syncQr = computeQrMatrixSync(copy.fullUrl, lastSettingsQrCache);
  if (syncQr) {
    finishPrint(syncQr);
    return;
  }
  void resolveQrMatrix(copy.fullUrl, lastSettingsQrCache).then(finishPrint);
}

async function renderKioskSettings() {
  if (!activeVault) return;
  const kiosk = activeVault.kiosk ?? {};
  if ($('kiosk-enabled')) $('kiosk-enabled').checked = Boolean(kiosk.enabled);
  if ($('kiosk-offline-only')) $('kiosk-offline-only').checked = Boolean(kiosk.offlineOnly);
  const mode = ['lan', 'folder', 'qr'].includes(kiosk.mode) ? kiosk.mode : 'lan';
  if ($('kiosk-transport')) $('kiosk-transport').value = mode;
  if ($('kiosk-lan-url')) {
    $('kiosk-lan-url').value = kiosk.lanUrl || (activeVault.adapter?.kind === 'lan' ? location.origin : '');
  }
  if ($('kiosk-lan-field')) $('kiosk-lan-field').hidden = mode !== 'lan';
  const kioskBadge = $('vault-kiosk-summary-badge');
  if (kioskBadge) {
    const en = isDashEn();
    kioskBadge.textContent = kiosk.enabled ? (en ? 'Active' : 'Actif') : (en ? 'Disabled' : 'Désactivé');
    kioskBadge.className = `ai-route-badge ${kiosk.enabled ? 'is-active' : 'is-standby'}`;
  }
  await renderKioskPairing();
  void renderSettingsQrStudio();
  syncWorkspaceModeBadge();
}

async function saveKioskConfig(rotateToken = false) {
  if (!activeVault) return;
  const enabled = Boolean($('kiosk-enabled')?.checked);
  const prevOffline = Boolean(activeVault.kiosk?.offlineOnly);
  let offlineOnly = Boolean($('kiosk-offline-only')?.checked);
  if (prevOffline && !offlineOnly && activeVault.isLivePatientMode?.() && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('zeroKnowledgeRelay')) {
    offlineOnly = true;
    if ($('kiosk-offline-only')) $('kiosk-offline-only').checked = true;
    openComplianceSignDialog({
      requiredScope: 'zeroKnowledgeRelay',
      reason: isDashEn()
        ? 'Sign the bilateral Law 25 / LRSSS art. 77 agreement before switching from strict offline QR to the online encrypted relay.'
        : 'Signez l’entente bilatérale de conformité (Loi 25 / art. 77) avant de désactiver le mode hors ligne strict et d’activer le relais QR en ligne.',
    });
    return text('kiosk-message', isDashEn()
      ? 'Bilateral compliance agreement required before enabling the online QR relay.'
      : 'Signature bilatérale de conformité requise avant d’activer le relais QR en ligne.');
  }
  const mode = $('kiosk-transport')?.value || 'lan';
  const lanUrl = $('kiosk-lan-url')?.value.trim() || (mode === 'lan' && activeVault.adapter?.kind === 'lan' ? location.origin : '');
  if (mode === 'lan' && lanUrl && !/^https?:\/\//i.test(lanUrl)) {
    return text('kiosk-message', 'Indiquez une URL locale valide commençant par https:// ou http://.');
  }
  const res = await activeVault.configureKiosk({
    enabled,
    mode,
    lanUrl,
    offlineOnly,
    rotateToken: rotateToken || (mode === 'lan' && !currentKioskToken),
  });
  if (res?.pairingToken) currentKioskToken = res.pairingToken;
  const kioskBadge = $('vault-kiosk-summary-badge');
  if (kioskBadge) {
    const en = isDashEn();
    kioskBadge.textContent = enabled ? (en ? 'Active' : 'Actif') : (en ? 'Disabled' : 'Désactivé');
    kioskBadge.className = `ai-route-badge ${enabled ? 'is-active' : 'is-standby'}`;
  }
  await renderKioskPairing();
  syncUsageTelemetryUi();
  void renderSettingsQrStudio();
  syncWorkspaceModeBadge();
  text('kiosk-message', enabled
    ? (rotateToken ? 'Nouveau jeton kiosque généré. Scannez de nouveau le code QR sur vos tablettes.' : 'Mode tablette enregistré.')
    : (offlineOnly ? 'Mode hors ligne strict enregistré.' : 'Mode tablette désactivé.'));
}

function createPublicInboxClient(mods) {
  if (typeof globalThis.location?.protocol === 'string'
      && globalThis.location.protocol.startsWith('http')
      && typeof mods?.PublicInboxClient === 'function') {
    return new mods.PublicInboxClient();
  }
  return null;
}

async function loadVaultModules() {
  if (!vaultModules) {
    const [adapters, engine, qr, crypto] = await Promise.all([
      import('/vault-adapters.js?v=20261230-idle15'),
      import('/pharmacy-vault.js?v=20261230-gif1'),
      import('/relay/v1/qr.js'),
      import('/relay/v1/vault-crypto.js'),
    ]);
    vaultModules = { ...adapters, ...engine, ...qr, ...crypto };
  }
  return vaultModules;
}

const REMOTE_DEFAULT_IDLE_MS = 15 * 60_000;
const REMOTE_MAX_IDLE_MS = 60 * 60_000;
let lastRemoteSessionsCheckAt = 0;

function underlyingLocalAdapter(adapter) {
  return adapter?.kind === 'hybrid' ? adapter.localAdapter : adapter;
}

function idleTimeoutForMeta(meta, { isRemote = false } = {}) {
  const saved = Number(vaultModules?.readIdlePrefs?.(meta?.vaultId)?.idleTimeoutMs ?? 0);
  if (isRemote) {
    return saved > 0 ? Math.min(saved, REMOTE_MAX_IDLE_MS) : REMOTE_DEFAULT_IDLE_MS;
  }
  return Number.isFinite(saved) && saved >= 0 ? saved : 0;
}

function syncUsageTelemetryUi() {
  const box = $('vault-usage-telemetry-opt-in');
  if (!box) return;
  const strictOffline = Boolean(activeVault?.kiosk?.offlineOnly);
  const optedOut = isUsageTelemetryOptOut();
  box.disabled = strictOffline;
  box.checked = !strictOffline && !optedOut;
  text('vault-usage-telemetry-note', strictOffline
    ? 'Mode hors ligne strict actif : aucun compteur anonyme n’est transmis.'
    : (optedOut
      ? 'Compteurs anonymes désactivés sur ce navigateur.'
      : 'Aucune donnée patient, aucun nom, aucune adresse IP et aucun texte libre n’est transmis. Automatiquement désactivé si le mode hors ligne strict est activé.'));
}

async function persistFolderMetaFromVault(vault) {
  const local = underlyingLocalAdapter(vault?.adapter);
  if (local?.kind !== 'directory' || !vaultModules?.saveDirectoryMeta) return;
  await vaultModules.saveDirectoryMeta({
    folderName: local.handle?.name || '',
    pharmacyName: vault.meta?.pharmacy?.name || '',
    accessMode: vault.meta?.accessMode || 'direct',
    remoteEnabled: Boolean(vault.meta?.remoteSync?.enabled),
    remoteEmail: vault.meta?.remoteSync?.email || '',
    vaultId: vault.meta?.vaultId || '',
  }, 'vault').catch(() => null);
}

function renderCloudFolderWarning() {
  const warnEl = $('vault-cloud-folder-warning');
  if (!warnEl) return;
  const local = underlyingLocalAdapter(activeVault?.adapter);
  const show = Boolean(
    activeVault
    && activeVault.meta?.accessMode === 'direct'
    && local?.kind === 'directory'
    && vaultModules?.detectCloudSyncedFolderName?.(local.handle?.name),
  );
  warnEl.hidden = !show;
}

function printRecoveryKeySheet(pharmacyName, recoveryKey) {
  if (!recoveryKey) return;
  const host = $('patient-qr-print-sheet');
  if (!host) {
    globalThis.print?.();
    return;
  }
  const sheet = el('article', 'patient-qr-sheet-card');
  const brand = el('p', 'patient-qr-sheet-brand', 'Pharmasoins — Fiche de secours');
  const title = el('h1', 'patient-qr-sheet-title', pharmacyName || 'Pharmacie');
  const lead = el('p', 'patient-qr-sheet-desc', 'Conservez cette clé en lieu sûr. Elle permet de déchiffrer votre dossier et vos sauvegardes en dernier recours si le mot de passe d’équipe est oublié.');
  const code = el('p', 'patient-qr-sheet-pin recovery-code', recoveryKey);
  sheet.append(brand, title, lead, code);
  host.dataset.qrPrintFormat = 'letter';
  if (document.body?.dataset) document.body.dataset.qrPrintFormat = 'letter';
  host.replaceChildren(sheet);
  host.hidden = false;
  document.body?.classList?.add('print-patient-qr');
  const cleanup = () => {
    globalThis.removeEventListener?.('afterprint', cleanup);
    document.body?.classList?.remove('print-patient-qr');
    host.hidden = true;
    host.replaceChildren();
  };
  globalThis.addEventListener?.('afterprint', cleanup);
  globalThis.setTimeout?.(cleanup, 60_000);
  globalThis.print?.();
}

function printArt77MandateReceipt(vault) {
  const state = vault?.getArt77Mandate?.();
  const record = state?.record;
  if (!record) return;
  const host = $('patient-qr-print-sheet');
  if (!host) {
    globalThis.print?.();
    return;
  }
  const sheet = el('article', 'patient-qr-sheet-card art77-receipt-sheet');
  const brand = el('p', 'patient-qr-sheet-brand', 'Pharmasoins — Entente bilatérale de conformité (Loi 25 / LRSSS art. 77 / LCCJTI)');
  const title = el('h1', 'patient-qr-sheet-title', record.pharmacyName || vault?.meta?.pharmacy?.name || 'Pharmacie');
  const cs = record.counterSignature || null;
  const statusLine = record.status === 'revoked'
    ? `Statut : RÉVOQUÉE le ${record.revokedAt || '—'} (signature initiale : ${record.acceptedAt || '—'})`
    : cs?.receiptId
      ? `Statut : SIGNÉE BILATÉRALEMENT le ${record.acceptedAt || '—'} · Reçu serveur Pharmasoins : ${cs.receiptId} (${cs.countersignedAt || '—'})`
      : `Statut : SIGNÉE ÉLECTRONIQUEMENT le ${record.acceptedAt || '—'} (contresignature électronique permanente Pharmasoins)`;
  const scopeLabels = [
    record.scopes?.zeroKnowledgeRelay ? 'Relais QR en ligne zéro-connaissance (≤ 24 h) et accès à distance chiffré sur pharmasoins.ca (Montréal · ca-montreal-1)' : '',
    record.scopes?.hostedAi ? 'IA souveraine CQL Canada directe (direct.api.cql.ca, Colombie-Britannique, sans conservation) ou serveur auto-hébergé' : '',
    record.scopes?.smsLink ? 'SMS externe strictement sans donnée patient (ou copie / code QR local)' : '',
  ].filter(Boolean);
  const metaBox = el('div', 'art77-receipt-meta');
  metaBox.append(
    el('p', '', statusLine),
    el('p', '', `Version canonique : ${record.version} · Conditions : ${record.termsVersion || '2026-12-04-v1'} · URL : https://pharmasoins.ca/contrat-art77`),
    el('p', 'art77-fingerprint', `Empreinte SHA-256 : ${record.sha256}`),
    el('p', '', `Services autorisés : ${scopeLabels.length ? scopeLabels.join(' ; ') : 'Aucun'}`),
    el('p', '', 'Base légale : Signature électronique bilatérale conforme à la LCCJTI (RLRQ, c. C-1.1, art. 39–40) et au C.c.Q. (art. 2827).'),
  );
  const sigGrid = el('div', 'art77-receipt-signatures');
  const party1 = el('div', 'art77-receipt-sig-card');
  party1.append(
    el('h3', '', 'Partie 1 — Pharmacie (Propriétaire / RPRP)'),
    el('p', '', `Pharmacie : ${record.pharmacyName || vault?.meta?.pharmacy?.name || '—'}`),
    el('p', '', `Signataire : ${record.rprpName}${record.rprpTitle ? ` — ${record.rprpTitle}` : ''}`),
    el('p', '', `Courriel : ${record.rprpEmail || '—'} · NEQ : ${record.neq || 'Non précisé'}`),
    el('p', '', `Adresse : ${vault?.profile?.address || vault?.meta?.pharmacy?.address || '—'}`),
    el('p', '', `Horodatage : ${record.acceptedAt || '—'}`),
    el('p', '', `Traçabilité : ${record.actorName ? `${record.actorName} (${record.actorRole || ''}${record.actorLicense ? ` · OPQ ${record.actorLicense}` : ''})` : 'Création initiale'} · appareil ${record.deviceId || vault?.deviceId || '—'}`),
  );
  const party2 = el('div', 'art77-receipt-sig-card');
  party2.append(
    el('h3', '', 'Partie 2 — Pharmasoins (Contresignature)'),
    el('p', '', `Opérateur : ${cs?.countersignedBy || 'Pharmasoins (pharmasoins.ca)'}`),
    el('p', '', `Rôle : ${cs?.countersignerRole || 'Responsable de la protection des renseignements personnels (RPRP) — Pharmacien'}`),
    el('p', '', `Contact : ${cs?.countersignerContact || 'confidentialite@pharmasoins.ca'}`),
    el('p', '', `Juridiction : ${cs?.jurisdiction || 'Québec (Montréal · ca-montreal-1)'}`),
    el('p', '', `Reçu serveur : ${cs?.receiptId || 'Contresignature permanente canonique (mode hors ligne)'}`),
    el('p', '', `Contresigné le : ${cs?.countersignedAt || record.acceptedAt || '—'}`),
    ...(cs?.serverSignature ? [el('p', 'art77-fingerprint', `Sceau HMAC-SHA256 : ${cs.serverSignature.slice(0, 32)}…`)] : []),
  );
  sigGrid.append(party1, party2);
  const clausesHeading = el('h2', '', 'Clauses applicables (v. ' + record.version + ')');
  const clausesList = el('ol', 'art77-receipt-clauses');
  const canonicalLines = String(vaultModules?.ART77_MANDATE_CANONICAL_TEXT || '').split('\n').slice(2);
  for (const line of canonicalLines) {
    clausesList.append(el('li', '', line.replace(/^\d+\.\s*/, '')));
  }
  sheet.append(brand, title, metaBox, sigGrid, clausesHeading, clausesList);
  host.dataset.qrPrintFormat = 'letter';
  if (document.body?.dataset) document.body.dataset.qrPrintFormat = 'letter';
  host.replaceChildren(sheet);
  host.hidden = false;
  document.body?.classList?.add('print-patient-qr');
  const cleanup = () => {
    globalThis.removeEventListener?.('afterprint', cleanup);
    document.body?.classList?.remove('print-patient-qr');
    host.hidden = true;
    host.replaceChildren();
  };
  globalThis.addEventListener?.('afterprint', cleanup);
  globalThis.setTimeout?.(cleanup, 60_000);
  globalThis.print?.();
}

function printPatientAccessSheet(bundle) {
  if (!bundle) return;
  const host = $('patient-qr-print-sheet');
  if (!host) {
    globalThis.print?.();
    return;
  }
  const sheet = el('article', 'patient-qr-sheet-card art77-receipt-sheet');
  const brand = el('p', 'patient-qr-sheet-brand', 'Pharmasoins — Copie d’accès au dossier patient (art. 27 Loi 25 / art. 17 LRSSS)');
  const title = el('h1', 'patient-qr-sheet-title', bundle.patient?.name || 'Dossier patient');
  const metaBox = el('div', 'art77-receipt-meta');
  metaBox.append(
    el('p', '', `Pharmacie : ${bundle.pharmacy?.name || '—'}${bundle.pharmacy?.address ? ` · ${bundle.pharmacy.address}` : ''}${bundle.pharmacy?.phone ? ` · Tél. ${bundle.pharmacy.phone}` : ''}`),
    el('p', '', `Patient : ${bundle.patient?.name || '—'}${bundle.patient?.phone ? ` · Tél. ${bundle.patient.phone}` : ''}${bundle.patient?.ramq ? ` · RAMQ ${bundle.patient.ramq}` : ''}${bundle.patient?.patientLinkId ? ` · Réf. ${bundle.patient.patientLinkId}` : ''}`),
    el('p', '', `Date d’exportation : ${compactWhen(bundle.exportedAt)} · ${bundle.counts?.cases ?? 0} consultation(s) · ${bundle.counts?.followUps ?? 0} suivi(s) · ${(bundle.counts?.vaccinationAppointments ?? 0) + (bundle.counts?.vaccinationInterests ?? 0)} entrée(s) vaccination`),
    el('p', '', bundle.legalNotice || ''),
  );
  const casesTitle = el('h2', '', 'Consultations et interventions consignées');
  const casesList = el('ol', 'art77-receipt-clauses');
  for (const item of bundle.cases ?? []) {
    const reason = item.form?.answers?.reason || '';
    const noteCount = Array.isArray(item.notes) ? item.notes.length : 0;
    const summary = item.clinical?.intervention?.patientSummary ? ` — Résumé remis : ${String(item.clinical.intervention.patientSummary).slice(0, 260)}` : '';
    casesList.append(el('li', '', `${compactWhen(item.updatedAt || item.createdAt)} · ${item.caseCode || item.id} (${caseStatusText(item.status)})${reason ? ` · Motif : ${reason}` : ''} · ${noteCount} note(s)${summary}`));
  }
  if (!bundle.cases?.length) {
    casesList.append(el('li', '', 'Aucune consultation enregistrée dans ce dossier.'));
  }
  sheet.append(brand, title, metaBox, casesTitle, casesList);
  if (bundle.followUps?.length) {
    const fuTitle = el('h2', '', 'Suivis cliniques');
    const fuList = el('ol', 'art77-receipt-clauses');
    for (const fu of bundle.followUps) {
      fuList.append(el('li', '', `${fu.dueOn || '—'} · ${fu.actType || 'Suivi'} · ${fu.status || ''}${fu.note ? ` · ${fu.note}` : ''}`));
    }
    sheet.append(fuTitle, fuList);
  }
  host.dataset.qrPrintFormat = 'letter';
  if (document.body?.dataset) document.body.dataset.qrPrintFormat = 'letter';
  host.replaceChildren(sheet);
  host.hidden = false;
  document.body?.classList?.add('print-patient-qr');
  const cleanup = () => {
    globalThis.removeEventListener?.('afterprint', cleanup);
    document.body?.classList?.remove('print-patient-qr');
    host.hidden = true;
    host.replaceChildren();
  };
  globalThis.addEventListener?.('afterprint', cleanup);
  globalThis.setTimeout?.(cleanup, 60_000);
  globalThis.print?.();
}

async function remoteJsonFetch(subPath, body = undefined, { method = 'POST', syncToken = '' } = {}) {
  const res = await fetch(`/api/remote-vault${subPath}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      ...(syncToken ? { 'x-ps-remote-sync': syncToken } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

function remoteConnectUrl() {
  try {
    return new URL('/connexion', globalThis.location?.origin || 'https://pharmasoins.ca').toString();
  } catch {
    return 'https://pharmasoins.ca/connexion';
  }
}

async function renderRemoteConnectQr() {
  const urlStr = remoteConnectUrl();
  if ($('vault-remote-connect-url')) $('vault-remote-connect-url').textContent = urlStr;
  const qrHost = $('vault-remote-qr-host');
  if (!qrHost || qrHost.dataset.qrUrl === urlStr) return;
  const qr = await resolveQrMatrix(urlStr, lastSettingsQrCache).catch(() => null);
  if (!qr?.rows) return;
  qrHost.dataset.qrUrl = urlStr;
  qrHost.replaceChildren(buildQrSvgElement(qr.rows, {
    ariaLabel: 'Code QR pour ouvrir l’accès à distance sur /connexion',
  }));
}

async function renderRemoteVaultUi({ forceSessions = false } = {}) {
  if (!activeVault || !vaultModules) return;
  const details = $('vault-remote-details');
  if (!details) return;
  if (remoteVaultConfigured === null && vaultModules.RemoteCloudAdapter) {
    const st = await vaultModules.RemoteCloudAdapter.status().catch(() => null);
    remoteVaultConfigured = Boolean(st?.configured);
  }
  const enabled = Boolean(activeVault.meta?.remoteSync?.enabled);
  const isRemoteSession = activeVault.adapter?.kind === 'remote';
  if ($('vault-remote-switch-pharmacy')) $('vault-remote-switch-pharmacy').hidden = !isRemoteSession;
  const enrollPanel = $('vault-remote-enroll-panel');
  const activePanel = $('vault-remote-active-panel');
  const quickSummary = $('vault-remote-quick-summary');
  const jumpBtn = $('vault-remote-jump-btn');
  const en = isDashEn();
  if (!remoteVaultConfigured) {
    text('vault-remote-status', en
      ? 'Remote sync relay is not enabled on this deployment.'
      : 'Le relais de synchronisation à distance n’est pas activé sur cet hébergement.');
    if (quickSummary) quickSummary.textContent = en
      ? 'Remote relay not configured on this deployment.'
      : 'Relais à distance non configuré sur cet hébergement.';
    if (jumpBtn) jumpBtn.disabled = true;
    if (enrollPanel) enrollPanel.hidden = true;
    if (activePanel) activePanel.hidden = true;
    return;
  }
  if (jumpBtn) {
    jumpBtn.disabled = false;
    jumpBtn.textContent = enabled
      ? (en ? 'Manage remote access' : 'Gérer l’accès à distance')
      : (en ? 'Enable remote access' : 'Activer l’accès à distance');
  }
  if (enabled) {
    text('vault-remote-status', isRemoteSession
      ? (en
        ? 'Connected remotely — edits are encrypted in your browser and synced with the pharmacy folder (email 2FA + 15-min auto-lock).'
        : 'Connecté à distance — modifications chiffrées et synchronisées avec le dossier de la pharmacie (2FA par courriel + verrouillage auto 15 min).')
      : (en
        ? 'Remote access enabled — your workstations and remote sessions stay synced with email 2FA verification.'
        : 'Accès à distance activé — vos postes de travail et vos connexions à distance restent synchronisés avec validation 2FA par courriel.'));
    if (enrollPanel) enrollPanel.hidden = true;
    if (activePanel) activePanel.hidden = false;
    text('vault-remote-linked-email', en
      ? `Linked email: ${activeVault.meta.remoteSync?.email || 'configured'}`
      : `Courriel associé : ${activeVault.meta.remoteSync?.email || 'configuré'}`);
    const stateLabel = isRemoteSession
      ? (en ? 'Active remote session (/connexion)' : 'Session à distance active (/connexion)')
      : (activeVault.adapter?.remoteState === 'offline'
        ? (en ? 'Remote server temporarily offline (local work active)' : 'Serveur à distance temporairement hors ligne (travail local actif)')
        : (activeVault.adapter?.remoteState === 'unauthorized'
          ? (en ? 'Remote token revoked — regenerate or re-enable' : 'Jeton à distance révoqué — régénérez ou réactivez')
          : (en ? 'Encrypted mirror active' : 'Miroir chiffré actif')));
    text('vault-remote-mirror-status', stateLabel);
    void renderRemoteConnectQr();

    const nowMs = Date.now();
    if (forceSessions || (nowMs - lastRemoteSessionsCheckAt) >= 20_000) {
      lastRemoteSessionsCheckAt = nowMs;
      const syncToken = await Promise.resolve(activeVault.getRemoteSyncToken?.()).catch(() => '');
      const sessRes = await remoteJsonFetch('/sessions', undefined, { method: 'GET', syncToken }).catch(() => null);
      if (sessRes?.ok && sessRes.data) {
        const sCount = Number(sessRes.data.activeSessions ?? 0);
        const dCount = Number(sessRes.data.trustedDevices ?? 0);
        const sessMsg = en
          ? `Active remote sessions: ${sCount} · Trusted browsers: ${dCount} · Email 2FA required on every new device`
          : `Sessions distantes actives : ${sCount} · Navigateurs approuvés : ${dCount} · 2FA par courriel exigée sur tout nouvel appareil`;
        text('vault-remote-sessions-status', sessMsg);
        if (quickSummary) {
          quickSummary.textContent = en
            ? `Enabled (${activeVault.meta.remoteSync?.email || 'configured'}) · ${sCount} active session(s) · 2FA active`
            : `Activé (${activeVault.meta.remoteSync?.email || 'configuré'}) · ${sCount} session(s) active(s) · 2FA activée`;
        }
      } else {
        text('vault-remote-sessions-status', en
          ? 'Email 2FA enabled on every new device · 15-min remote auto-lock'
          : '2FA par courriel activée sur chaque nouvel appareil · Verrouillage auto 15 min à distance');
        if (quickSummary) {
          quickSummary.textContent = en
            ? `Enabled (${activeVault.meta.remoteSync?.email || 'configured'}) · Email 2FA active`
            : `Activé (${activeVault.meta.remoteSync?.email || 'configuré'}) · 2FA par courriel active`;
        }
      }
    }
    return;
  }
  text('vault-remote-status', en
    ? 'Optional: sign in from a device outside the pharmacy via /connexion (email + password + 2FA code).'
    : 'Optionnel : connectez-vous depuis un appareil hors de la pharmacie via /connexion (courriel + mot de passe + code 2FA).');
  if (quickSummary) {
    quickSummary.textContent = en
      ? 'Disabled — enable in 1 minute to sign in from home or a tablet.'
      : 'Désactivé — activez en 1 minute pour vous connecter depuis la maison ou une tablette.';
  }
  if (activePanel) activePanel.hidden = true;
  if (enrollPanel) enrollPanel.hidden = false;
  const hasRelayConsent = Boolean(activeVault.hasComplianceConsent?.('zeroKnowledgeRelay'));
  if ($('vault-remote-compliance-gate')) $('vault-remote-compliance-gate').hidden = hasRelayConsent;
  if ($('vault-remote-start')) $('vault-remote-start').disabled = !hasRelayConsent;
  if ($('vault-remote-email') && !$('vault-remote-email').value && activeVault.meta?.pharmacy?.email) {
    $('vault-remote-email').value = activeVault.meta.pharmacy.email;
  }
}

async function maybeAttachHybridMirror(vault) {
  if (!vault || vault.locked || !vaultModules) return;
  vault.setIdleTimeoutMs?.(idleTimeoutForMeta(vault.meta, { isRemote: vault.adapter?.kind === 'remote' }));
  await persistFolderMetaFromVault(vault);
  if (vault.adapter?.kind === 'remote' || !vault.meta?.remoteSync?.enabled) return;
  const syncToken = await vault.getRemoteSyncToken?.().catch(() => '');
  if (!syncToken) return;
  if (remoteVaultConfigured === null) {
    const st = await vaultModules.RemoteCloudAdapter?.status?.().catch(() => null);
    remoteVaultConfigured = Boolean(st?.configured);
  }
  if (!remoteVaultConfigured) return;
  const remoteAdapter = new vaultModules.RemoteCloudAdapter({ syncToken });
  const localAdapter = underlyingLocalAdapter(vault.adapter);
  vault.adapter = new vaultModules.HybridMirrorAdapter({
    localAdapter,
    remoteAdapter,
    onRemoteStatus: () => {
      renderVaultStorageMeta();
      void renderRemoteVaultUi();
    },
  });
}

function syncVaultPasswordModeUi() {
  if (!activeVault) return;
  const isDirect = activeVault.meta?.accessMode === 'direct';
  const remoteOn = Boolean(activeVault.meta?.remoteSync?.enabled);
  text('vault-pw-mode-status', isDirect
    ? 'Mode actuel : ouverture directe sans mot de passe sur ce dossier local partagé. Ajoutez un mot de passe ci-dessous à tout moment si désiré.'
    : (remoteOn
      ? 'Mode actuel : protégé par mot de passe d’équipe (requis tant que l’accès à distance est activé).'
      : 'Mode actuel : protégé par mot de passe d’équipe. Vous pouvez modifier le mot de passe ou passer à l’ouverture directe sur votre dossier privé.'));
  if ($('vault-pw-current-field')) $('vault-pw-current-field').hidden = isDirect;
  if ($('vault-pw-disable-btn')) {
    $('vault-pw-disable-btn').hidden = isDirect;
    $('vault-pw-disable-btn').disabled = remoteOn;
  }
  if ($('vault-pw-change')) {
    $('vault-pw-change').textContent = isDirect ? 'Activer un mot de passe d’équipe' : 'Mettre à jour le mot de passe';
  }
}

function syncVaultGateModeCopy() {
  const en = dashLang() === 'en';
  const gate = $('vault-gate');
  if (gate?.dataset) gate.dataset.gateMode = vaultGateMode;
  text('vault-opening-text', en ? 'Opening your pharmacy…' : 'Ouverture de votre pharmacie…');

  const eyebrow = document.querySelector('#vault-gate-header .eyebrow');
  const lead = document.querySelector('#vault-gate-header .vault-gate-lead');
  const unlockHeading = document.querySelector('#vault-unlock-form h3');

  if (vaultGateMode === 'remote') {
    if (eyebrow) eyebrow.textContent = en ? 'Remote access · Active session' : 'Accès à distance · Session active';
    text('vault-gate-title', en ? 'Open your pharmacy' : 'Ouvrir votre pharmacie');
    if (lead) {
      lead.textContent = en
        ? 'Your remote session is active. Enter your team password to open your pharmacy.'
        : 'Votre connexion à distance est active. Entrez le mot de passe d’équipe pour ouvrir votre pharmacie.';
    }
    if (unlockHeading) unlockHeading.textContent = en ? 'Open pharmacy' : 'Ouvrir la pharmacie';
    text('vault-unlock-hint', en
      ? 'Enter your pharmacy’s team password.'
      : 'Entrez le mot de passe d’équipe de votre pharmacie.');
    text('vault-unlock-submit', en ? 'Open pharmacy' : 'Ouvrir la pharmacie');
    text('vault-remote-gate-signout', en ? 'Sign out' : 'Se déconnecter');
    text('vault-remote-gate-switch', en ? 'Switch pharmacy (forget this device)' : 'Changer de pharmacie (oublier cet appareil)');
  } else if (vaultGateMode === 'remote-locked') {
    if (eyebrow) eyebrow.textContent = en ? 'Remote access' : 'Accès à distance';
    text('vault-gate-title', en ? 'Remote session locked' : 'Session à distance verrouillée');
    if (lead) {
      lead.textContent = vaultGateLockReason === 'idle-timeout'
        ? (en
          ? 'Your remote session locked automatically after a period of inactivity.'
          : 'Votre session à distance a été verrouillée automatiquement après une période d’inactivité.')
        : (en
          ? 'Your remote session has been locked. Sign in again to open your pharmacy.'
          : 'Votre session à distance a été verrouillée. Reconnectez-vous pour ouvrir votre pharmacie.');
    }
    text('vault-remote-reconnect-link', en ? 'Sign in remotely' : 'Se reconnecter à distance');
    text('vault-remote-locked-switch', en ? 'Switch pharmacy (forget this device)' : 'Changer de pharmacie (oublier cet appareil)');
  } else {
    if (eyebrow) eyebrow.textContent = en ? 'Pharmacy space · No web account' : 'Espace pharmacie · Sans compte web';
    text('vault-gate-title', en ? 'Open your pharmacy folder' : 'Ouvrir le dossier de votre pharmacie');
    if (lead) {
      lead.textContent = en
        ? 'Select the shared folder on your pharmacy server to access consultations and follow-ups.'
        : 'Sélectionnez le dossier partagé sur le serveur de votre pharmacie pour accéder à vos consultations et suivis.';
    }
    if (unlockHeading) unlockHeading.textContent = en ? 'Open dashboard' : 'Ouvrir le tableau de bord';
    text('vault-unlock-hint', en
      ? 'Enter the team password configured in Settings for this folder.'
      : 'Entrez le mot de passe d’équipe configuré dans Paramètres pour ce dossier.');
    text('vault-unlock-submit', en ? 'Open dashboard' : 'Ouvrir le tableau de bord');
    text('vault-local-gate-back', en ? 'Switch pharmacy' : 'Changer de pharmacie');
  }
}

function setVaultGateMode(mode = 'local', { lockReason = '' } = {}) {
  vaultGateMode = mode === 'remote' || mode === 'remote-locked' ? mode : 'local';
  vaultGateLockReason = vaultGateMode === 'remote-locked' ? String(lockReason || '') : '';
  const isLocal = vaultGateMode === 'local';
  const isRemoteUnlock = vaultGateMode === 'remote';
  const isRemoteLocked = vaultGateMode === 'remote-locked';

  if ($('vault-mode-grid')) $('vault-mode-grid').hidden = !isLocal;
  if ($('vault-test-mode-details')) $('vault-test-mode-details').hidden = !isLocal;
  if ($('vault-remote-locked-actions')) $('vault-remote-locked-actions').hidden = !isRemoteLocked;
  if ($('vault-local-gate-back')) $('vault-local-gate-back').hidden = !isLocal;
  if ($('vault-remote-gate-signout')) $('vault-remote-gate-signout').hidden = !isRemoteUnlock;
  if ($('vault-remote-gate-switch')) $('vault-remote-gate-switch').hidden = !isRemoteUnlock;
  if (!isLocal) {
    if ($('vault-gate-restore-panel')) $('vault-gate-restore-panel').hidden = true;
    if ($('vault-backend-badge')) $('vault-backend-badge').hidden = true;
  }
  if (isRemoteLocked && $('vault-auth-panel')) {
    $('vault-auth-panel').hidden = true;
  }
  syncVaultGateModeCopy();
}

async function prepareAdapter(adapter, { autoOpenDirect = true } = {}) {
  selectedAdapter = adapter;
  const isRemoteAdapter = adapter?.kind === 'remote';
  setVaultGateMode(isRemoteAdapter ? 'remote' : 'local');
  text('vault-gate-message', '');
  if ($('vault-backend-badge')) {
    $('vault-backend-badge').textContent = isRemoteAdapter ? '' : adapter.label;
    $('vault-backend-badge').hidden = isRemoteAdapter;
  }
  if ($('vault-gate-restore-panel')) $('vault-gate-restore-panel').hidden = true;
  if ($('vault-auth-panel')) $('vault-auth-panel').hidden = false;
  if ($('vault-recovery-panel')) $('vault-recovery-panel').hidden = true;
  if ($('vault-recovery-key')) $('vault-recovery-key').textContent = '';
  const meta = await adapter.readMeta();
  if (meta) {
    if (meta.accessMode === 'direct' && autoOpenDirect && vaultModules?.PharmacyVault) {
      try {
        text('vault-gate-message', 'Ouverture du tableau de bord…');
        const vault = await vaultModules.PharmacyVault.unlock({
          adapter,
          secret: '',
          idleTimeoutMs: idleTimeoutForMeta(meta),
          publicInboxClient: createPublicInboxClient(vaultModules),
          onStatus: updateVaultSyncUi,
          onChange: handleVaultChange,
          onInboxReceived: handleVaultInboxReceived,
          onLock: (reason) => { void handleVaultLock(reason); },
          onMutation: () => handleVaultMutation(),
        });
        await maybeAttachHybridMirror(vault);
        activeVault = vault;
        vaultModules.setActiveVaultSession?.({
          mode: adapterModeFor(adapter),
          secret: '',
          direct: true,
          pharmacyName: vault.meta?.pharmacy?.name ?? '',
          idleTimeoutMs: idleTimeoutForMeta(vault.meta),
        });
        text('vault-gate-message', '');
        activeVault.startSyncLoop(3000);
        await launchDashboard(activeVault.meta.pharmacy);
        return;
      } catch {
        text('vault-gate-message', '');
      }
    }
    const isDirect = meta.accessMode === 'direct';
    if ($('vault-create-form')) $('vault-create-form').hidden = true;
    if ($('vault-unlock-form')) {
      $('vault-unlock-form').hidden = false;
      $('vault-unlock-form').dataset.direct = isDirect ? '1' : '0';
    }
    text('vault-unlock-pharmacy', `${meta.pharmacy?.name ?? ''}${meta.pharmacy?.address ? ` · ${meta.pharmacy.address}` : ''}`);
    if ($('vault-unlock-secret-field')) $('vault-unlock-secret-field').hidden = isDirect;
    if ($('vault-unlock-secret')) {
      $('vault-unlock-secret').value = '';
      $('vault-unlock-secret').required = !isDirect;
    }
    if (isDirect) $('vault-unlock-submit')?.focus?.();
    else $('vault-unlock-secret')?.focus?.();
  } else {
    if ($('vault-unlock-form')) {
      $('vault-unlock-form').hidden = true;
      delete $('vault-unlock-form').dataset.direct;
    }
    if ($('vault-create-form')) $('vault-create-form').hidden = false;
    $('vault-create-name')?.focus?.();
  }
}

function adapterModeFor(adapter) {
  const local = underlyingLocalAdapter(adapter);
  if (local?.kind === 'directory') return 'folder';
  if (local?.kind === 'lan') return 'lan';
  if (local?.kind === 'remote') return 'remote';
  return 'folder';
}

function clearSensitiveDashboardDom() {
  if (typeof clearSelfHostedApiKey === 'function') clearSelfHostedApiKey(safeStorage('sessionStorage'));
  if ($('ai-self-hosted-key')) $('ai-self-hosted-key').value = '';
  try { safeStorage('sessionStorage')?.removeItem?.(BYOK_SECRETS_SESSION_KEY); } catch { /* storage blocked */ }
  if ($('byok-cql-key')) $('byok-cql-key').value = '';
  if ($('byok-local-key')) $('byok-local-key').value = '';
  if ($('byok-telnyx-key')) $('byok-telnyx-key').value = '';
  for (const id of ['byok-export-passphrase', 'byok-export-passphrase-confirm', 'byok-import-passphrase']) {
    if ($(id)) $(id).value = '';
  }
  if ($('byok-export-panel')) $('byok-export-panel').hidden = true;
  if ($('byok-import-panel')) $('byok-import-panel').hidden = true;
  resetEphemeralPrintHeader();
  hidePublicPiiGuardBox();
  hideCql503Banner();
  clearCasePrint();
  for (const id of [
    'claim-dialog', 'settings-qr-dialog', 'patient-link-dialog', 'ai-preview-dialog', 'claimability-detail-dialog',
    'assisted-dialog', 'patient-qr-dialog', 'toolbox-dialog', 'complete-confirm-dialog', 'delete-case-confirm-dialog', 'followup-edit-dialog', 'followup-action-dialog', 'tableau-donate-dialog',
  ]) {
    showModal($(id), false);
  }
  editingFollowUpId = '';
  actingFollowUpId = '';
  pendingSuivisImport = null;
  if ($('suivis-import-file')) $('suivis-import-file').value = '';
  if ($('suivis-import-summary')) {
    $('suivis-import-summary').hidden = true;
    $('suivis-import-summary').textContent = '';
    delete $('suivis-import-summary').dataset.state;
  }
  if ($('suivis-import-confirm')) $('suivis-import-confirm').hidden = true;
  $('assisted-form')?.reset?.();
  $('quick-form')?.reset?.();
  clearCaptureImages('pharm');
  resetCaptureInfoPanel();
  if ($('case-detail')) {
    $('case-detail').hidden = true;
    for (const field of $('case-detail').querySelectorAll?.('input, textarea') ?? []) {
      if (field.type === 'checkbox' || field.type === 'radio') field.checked = false;
      else if (field.type !== 'hidden') field.value = '';
    }
  }
  text('case-detail-title', '');
  caseOpenSeq += 1;
  resetCaseAiAndTransientUi({ clearCaptures: false });
  for (const id of ['ai-decision-card', 'ai-claimability-box', 'assisted-ai-wrap', 'patient-dossier-drawer', 'case-complete-bar']) {
    if ($(id)) $(id).hidden = true;
  }
  if ($('ai-references-empty')) $('ai-references-empty').hidden = false;
  for (const id of [
    'case-answers', 'case-list', 'schedule-list', 'history-list',
    'assisted-ai-list', 'vitals-list', 'labs-list', 'case-notes-list', 'case-followups-list',
    'ai-references-list', 'ai-redflags-list', 'ai-attention-list', 'ai-claimability-conditions',
    'ai-facts-list', 'ai-reasoning-list', 'ai-missing-list', 'calc-scores-grid',
    'followup-ai-items', 'patient-history-list',
    'patients-list', 'patient-dossier-cases', 'quick-ai-items', 'case-print-sheet',
    'vault-staff-list', 'vault-comm-list', 'vault-staff-select-list',
    'vault-rights-list', 'vault-retention-history-list',
  ]) {
    $(id)?.replaceChildren?.();
  }
  currentPatientDossierEntry = null;
  lastRetentionPreview = null;
  text('patient-dossier-title', 'Dossier patient');
  text('patient-dossier-meta', '');
  text('patient-dossier-rights-status', '');
  text('vault-settings-message', '');
  text('vault-art77-message', '');
  text('vault-rights-status', '');
  text('vault-retention-status', '');
  if ($('vault-retention-preview-summary')) {
    $('vault-retention-preview-summary').hidden = true;
    $('vault-retention-preview-summary').textContent = '';
  }
  if ($('vault-retention-confirm-wrap')) $('vault-retention-confirm-wrap').hidden = true;
  if ($('vault-retention-confirm-ack')) $('vault-retention-confirm-ack').checked = false;
  if ($('vault-retention-execute-btn')) $('vault-retention-execute-btn').disabled = true;
  if ($('ai-art77-status-box')) $('ai-art77-status-box').hidden = true;
  if ($('vault-recovery-art77-box')) $('vault-recovery-art77-box').hidden = true;
  if ($('vault-art77-ack')) $('vault-art77-ack').checked = false;
  for (const id of [
    'vault-art77-rprp-name', 'vault-art77-rprp-email', 'vault-art77-neq', 'vault-rights-patient', 'vault-rights-notes',
    'vault-staff-pin-input', 'vault-staff-dialog-name', 'vault-staff-dialog-initials', 'vault-staff-dialog-license',
    'vault-staff-dialog-new-pin', 'vault-staff-dialog-new-pin-confirm',
  ]) {
    if ($(id)) $(id).value = '';
  }
  if ($('vault-staff-dialog-role')) $('vault-staff-dialog-role').value = 'pharmacist';
  if ($('vault-settings-recovery-box')) $('vault-settings-recovery-box').hidden = true;
  if ($('vault-settings-recovery-key')) $('vault-settings-recovery-key').textContent = '';
  if ($('vault-cloud-folder-warning')) $('vault-cloud-folder-warning').hidden = true;
  if ($('vault-remote-verify-box')) $('vault-remote-verify-box').hidden = true;
}

async function handleVaultLock(reason = 'manual') {
  const prevAdapter = underlyingLocalAdapter(activeVault?.adapter ?? selectedAdapter);
  if (prevAdapter?.kind === 'remote') {
    void remoteJsonFetch('/logout', {}).catch(() => null);
  }
  vaultModules?.clearActiveVaultSession?.();
  remoteEnrollState = null;
  lastRemoteSessionsCheckAt = 0;
  stopIncomingPoll();
  stopClaimScanner();
  stopCaseTimer();
  clearSensitiveDashboardDom();
  caseAnalysisCache.clear();
  currentAiAnalysis = null;
  currentAiCaseId = '';
  currentAiRequestSeq += 1;
  customPosterLabel = '';
  syncCustomPosterInputs();
  vaccController?.reset?.();
  extraToolsController?.reset?.();
  labChatController?.reset?.();
  aiAssistantController?.reset?.();
  if ($('chat-badge')) {
    $('chat-badge').hidden = true;
    $('chat-badge').textContent = '0';
  }
  stopBackupSubsystem();
  activeVault = null;
  currentKioskToken = null;
  pendingRestore = null;
  pendingSuivisImport = null;
  editingFollowUpId = '';
  actingFollowUpId = '';
  pendingGateRestore = null;
  allCases = [];
  allFollowUps = [];
  selected = null;
  selectedCase = null;
  selectedCaseDefinition = null;
  pendingAiFollowUpItems = [];
  pendingQuickAiItems = [];
  setCaseDetailMinimized(false);
  if (syncPillDelayTimer) {
    globalThis.clearTimeout?.(syncPillDelayTimer);
    syncPillDelayTimer = null;
  }
  if ($('vault-restore-summary')) $('vault-restore-summary').hidden = true;
  if ($('vault-restore-confirm')) $('vault-restore-confirm').hidden = true;
  if ($('dashboard')) $('dashboard').hidden = true;
  const settingsTopBtn = document.querySelector?.('.dashboard-title-row button[data-panel="settings"]');
  if (settingsTopBtn) settingsTopBtn.hidden = true;
  if ($('workspace-mode-badge')) $('workspace-mode-badge').hidden = true;
  if ($('vault-sync-pill')) $('vault-sync-pill').hidden = true;
  if ($('vault-sync-refresh')) $('vault-sync-refresh').hidden = true;
  if ($('signout')) $('signout').hidden = true;
  closeStaffAccountMenu();
  if ($('vault-active-staff-btn')) $('vault-active-staff-btn').hidden = true;
  const staffDlg = $('vault-staff-dialog');
  if (staffDlg?.open) {
    try { staffDlg.close?.(); } catch { staffDlg.removeAttribute('open'); }
  }
  if ($('vault-lock')) $('vault-lock').hidden = true;
  if ($('vault-opening-card')) $('vault-opening-card').hidden = true;
  if ($('vault-gate')) $('vault-gate').hidden = false;
  if ($('vault-test-mode-banner')) $('vault-test-mode-banner').hidden = true;
  if (prevAdapter?.kind === 'remote') {
    setVaultGateMode('remote-locked', { lockReason: reason });
    if ($('vault-remote-reconnect-link')) {
      $('vault-remote-reconnect-link').href = '/connexion' + claimHashSuffix(pending);
    }
    text('vault-gate-message', '');
    return;
  }
  setVaultGateMode('local');
  if (reason === 'disconnect') {
    selectedAdapter = null;
    if ($('vault-auth-panel')) $('vault-auth-panel').hidden = true;
    if ($('vault-unlock-form')) $('vault-unlock-form').hidden = true;
    if ($('vault-create-form')) $('vault-create-form').hidden = true;
    if ($('vault-reconnect-form')) $('vault-reconnect-form').hidden = true;
    if ($('vault-pick-dir')) {
      $('vault-pick-dir').textContent = isDashEn() ? 'Open my pharmacy folder' : 'Ouvrir le dossier de ma pharmacie';
      $('vault-pick-dir').classList?.add?.('primary');
      $('vault-pick-dir').classList?.remove?.('secondary');
    }
    if ($('vault-gate-remote-link') && remoteVaultConfigured !== null) {
      $('vault-gate-remote-link').hidden = !remoteVaultConfigured;
    }
    if ($('vault-gate-remote-setup-hint') && remoteVaultConfigured !== null) {
      $('vault-gate-remote-setup-hint').hidden = !remoteVaultConfigured;
    }
    text('vault-gate-message', isDashEn()
      ? 'Disconnected. Choose another pharmacy folder or sign in remotely.'
      : 'Déconnecté. Choisissez un autre dossier pharmacie ou connectez-vous à distance.');
    return;
  }
  if (prevAdapter) {
    try { await prepareAdapter(prevAdapter, { autoOpenDirect: false }); } catch { /* stay on gate */ }
  }
  if ($('vault-gate-remote-link') && remoteVaultConfigured !== null) {
    $('vault-gate-remote-link').hidden = !remoteVaultConfigured;
  }
  if ($('vault-gate-remote-setup-hint') && remoteVaultConfigured !== null) {
    $('vault-gate-remote-setup-hint').hidden = !remoteVaultConfigured;
  }
  text('vault-gate-message', reason === 'idle-timeout'
    ? 'Session verrouillée automatiquement après inactivité.'
    : 'Espace pharmacie verrouillé.');
}

async function initVaultGate() {
  if ($('closed')) $('closed').hidden = true;
  if ($('signin-link')) $('signin-link').hidden = true;
  if ($('vault-gate')) $('vault-gate').hidden = true;

  const url = new URL(location.href);
  const pickedFromEntry = url.searchParams.get('picked') === '1';
  const preGrantedHandle = globalThis.__psPreGrantedVaultHandle || null;
  const preGrantedPicked = Boolean(globalThis.__psPreGrantedVaultPicked);
  delete globalThis.__psPreGrantedVaultHandle;
  delete globalThis.__psPreGrantedVaultPicked;

  const mods = await loadVaultModules();
  const {
    SharedDirectoryAdapter, LanVaultAdapter, RemoteCloudAdapter, PharmacyVault,
    hasDirectoryPickerSupport, loadSavedDirectoryHandle, saveDirectoryHandle, saveDirectoryMeta, inspectAndOpenBackup,
  } = mods;

  const refreshGateCheckpoints = async () => {
    const wrap = $('vault-gate-checkpoints-wrap');
    const list = $('vault-gate-checkpoints-list');
    if (!wrap || !list) return;
    const store = await ensureCheckpointStore();
    const all = store ? await store.listCheckpoints().catch(() => []) : [];
    list.replaceChildren();
    wrap.hidden = all.length === 0;
    for (const cp of all.slice(0, 6)) {
      const row = el('div', 'vault-backup-item');
      const metaBox = el('div', 'vault-backup-item-meta');
      metaBox.append(
        el('strong', '', `${cp.backup?.pharmacy?.name ?? 'Pharmacie'} · ${compactWhen(cp.exportedAt)}`),
        el('span', '', `${BACKUP_REASON_LABELS[cp.reason] ?? 'Point de reprise'} · ${cp.counts?.cases ?? 0} consultation(s) · ${cp.counts?.followUps ?? 0} suivi(s)`),
      );
      const btn = el('button', 'secondary small-button', 'Sélectionner');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        pendingGateRestore = { fileText: JSON.stringify(cp.backup), secret: '' };
        if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').hidden = true;
        if ($('vault-gate-restore-summary')) {
          $('vault-gate-restore-summary').textContent = 'Point de reprise sélectionné. Entrez votre phrase secrète (ou clé PS-…) puis cliquez sur « Vérifier la sauvegarde ».';
          $('vault-gate-restore-summary').hidden = false;
        }
        $('vault-gate-restore-secret')?.focus?.();
      });
      row.append(metaBox, btn);
      list.append(row);
    }
  };

  let browserAccessInfo = null;
  const browserFileAccessSupported = hasDirectoryPickerSupport();
  const renderBrowserFileAccessGuide = () => {
    if (browserFileAccessSupported) return;
    const guide = $('vault-browser-guide');
    const guideText = $('vault-browser-guide-text');
    const copyBtn = $('vault-copy-brave-flag');
    if (!guide || !guideText) return;
    const isBrave = Boolean(browserAccessInfo?.isBrave);
    let message = isBrave
      ? 'Vous utilisez Brave : le sélecteur de dossier est désactivé par défaut dans Brave. Ouvrez brave://flags/#file-system-access-api, sélectionnez « Enabled », puis redémarrez Brave — ou ouvrez Pharmasoins dans Chrome, Edge ou Brave (accès aux dossiers locaux activé).'
      : 'Pour ouvrir le dossier partagé sur le serveur de votre pharmacie, utilisez Chrome, Edge ou Brave (avec l’option d’accès aux dossiers locaux activée).';
    if (remoteVaultConfigured) {
      message += ' Si votre pharmacie a activé l’accès à distance, cliquez sur « Se connecter à distance ».';
    }
    guideText.textContent = message;
    if (copyBtn) copyBtn.hidden = !isBrave;
    guide.hidden = false;
  };

  if (!vaultGateBound) {
    vaultGateBound = true;
    const applyVaultCreatePlace = ({ address, place, formatted, source }) => {
      if (!address) return;
      if ($('vault-create-address')) {
        $('vault-create-address').value = formatted || [address.street, address.city, 'QC', address.postalCode].filter(Boolean).join(', ');
      }
      const pharmMatch = isPharmacyPlace(place, address);
      const pName = String(place?.name ?? '').trim();
      if ($('vault-create-name') && (pharmMatch || source === 'name') && pName && (pharmMatch || pName !== address.street)) {
        $('vault-create-name').value = pName;
      }
      const pPhone = formatPlacePhone(place);
      if ($('vault-create-phone') && (pharmMatch || source === 'name') && pPhone) {
        $('vault-create-phone').value = pPhone;
      }
      const hintEl = $('vault-create-places-hint');
      if (hintEl) {
        hintEl.textContent = pharmMatch && pPhone
          ? 'Nom, téléphone et adresse préremplis — modifiez librement si une information est inexacte.'
          : pharmMatch
            ? 'Nom et adresse préremplis — vérifiez ou ajoutez le téléphone au besoin.'
            : 'Adresse préremplie — complétez le nom et le téléphone de la pharmacie.';
        hintEl.hidden = false;
      }
    };
    attachPlacesAutocomplete({
      input: $('vault-create-name'),
      listEl: $('vault-create-name-suggestions'),
      mode: 'pharmacy',
      langFn: () => dashLang(),
      onSelect: (pick) => applyVaultCreatePlace({ ...pick, source: 'name' }),
    });
    attachPlacesAutocomplete({
      input: $('vault-create-address'),
      listEl: $('vault-create-address-suggestions'),
      mode: 'pharmacy',
      langFn: () => dashLang(),
      onSelect: (pick) => applyVaultCreatePlace({ ...pick, source: 'address' }),
    });

    if (!browserFileAccessSupported) {
      if ($('vault-pick-dir')) $('vault-pick-dir').disabled = true;
      const folderTargetOpt = $('vault-gate-restore-target')?.querySelector('option[value="folder"]');
      if (folderTargetOpt) folderTargetOpt.disabled = true;
      void (async () => {
        try {
          browserAccessInfo = await detectBrowserFileAccessInfo();
        } catch {
          browserAccessInfo = null;
        }
        renderBrowserFileAccessGuide();
      })();
    }
    $('vault-copy-brave-flag')?.addEventListener('click', async () => {
      try {
        await globalThis.navigator?.clipboard?.writeText?.('brave://flags/#file-system-access-api');
        text('vault-gate-message', 'Lien brave://flags copié.');
      } catch {
        text('vault-gate-message', 'Recopiez manuellement brave://flags/#file-system-access-api.');
      }
    });
    $('vault-try-test-mode')?.addEventListener('click', async () => {
      try {
        void queueUsageEvent('test_mode_started', { isTestMode: true });
        await prepareAdapter(new BrowserOnlyAdapter('test-sandbox'));
      } catch {
        text('vault-gate-message', 'Impossible d’ouvrir le mode test dans ce navigateur.');
      }
    });

    $('vault-gate-restore-open')?.addEventListener('click', () => {
      pendingGateRestore = null;
      if ($('vault-auth-panel')) $('vault-auth-panel').hidden = true;
      if ($('vault-gate-restore-panel')) $('vault-gate-restore-panel').hidden = false;
      if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').hidden = true;
      if ($('vault-gate-restore-summary')) $('vault-gate-restore-summary').hidden = true;
      if ($('vault-gate-restore-file')) $('vault-gate-restore-file').value = '';
      if ($('vault-gate-restore-secret')) $('vault-gate-restore-secret').value = '';
      if ($('vault-gate-restore-newpass')) $('vault-gate-restore-newpass').value = '';
      text('vault-gate-message', '');
      void refreshGateCheckpoints();
    });
    $('vault-gate-restore-cancel')?.addEventListener('click', () => {
      pendingGateRestore = null;
      if ($('vault-gate-restore-panel')) $('vault-gate-restore-panel').hidden = true;
      if (selectedAdapter && $('vault-auth-panel')) $('vault-auth-panel').hidden = false;
    });
    $('vault-gate-restore-preview')?.addEventListener('click', async () => {
      const file = $('vault-gate-restore-file')?.files?.[0];
      const secret = $('vault-gate-restore-secret')?.value ?? '';
      let fileText = '';
      if (file) {
        fileText = await file.text();
      } else if (pendingGateRestore?.fileText) {
        fileText = pendingGateRestore.fileText;
      } else {
        return text('vault-gate-message', 'Sélectionnez un fichier .psbackup.enc ou un point de reprise.');
      }
      if (!secret) return text('vault-gate-message', 'Entrez la phrase secrète ou la clé de récupération (PS-…).');
      text('vault-gate-message', 'Vérification de la sauvegarde…');
      try {
        const summary = await inspectAndOpenBackup(JSON.parse(fileText), secret);
        pendingGateRestore = { fileText, secret };
        if ($('vault-gate-restore-summary')) {
          $('vault-gate-restore-summary').textContent = formatBackupSummaryText(summary);
          $('vault-gate-restore-summary').hidden = false;
        }
        if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').hidden = false;
        text('vault-gate-message', '');
      } catch {
        pendingGateRestore = null;
        if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').hidden = true;
        if ($('vault-gate-restore-summary')) $('vault-gate-restore-summary').hidden = true;
        text('vault-gate-message', 'Sauvegarde invalide ou phrase secrète / clé incorrecte.');
      }
    });
    $('vault-gate-restore-confirm')?.addEventListener('click', async () => {
      if (!pendingGateRestore) return;
      const target = $('vault-gate-restore-target')?.value || 'folder';
      const newPass = ($('vault-gate-restore-newpass')?.value ?? '').trim();
      if (newPass && newPass.length < 12) {
        return text('vault-gate-message', 'La nouvelle phrase secrète doit compter au moins 12 caractères.');
      }
      let targetAdapter;
      if (target === 'lan') {
        targetAdapter = new LanVaultAdapter();
      } else {
        try {
          const handle = await globalThis.showDirectoryPicker({ id: 'pharmasoins-vault', mode: 'readwrite' });
          await saveDirectoryHandle(handle, 'vault');
          targetAdapter = new SharedDirectoryAdapter(handle);
        } catch (err) {
          if (err?.name !== 'AbortError') text('vault-gate-message', 'Impossible d’ouvrir le dossier sélectionné.');
          return;
        }
      }
      if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').disabled = true;
      text('vault-gate-message', 'Restauration des dossiers…');
      try {
        const { vault, recoveryKey } = await PharmacyVault.bootstrapFromBackup({
          adapter: targetAdapter,
          jsonText: pendingGateRestore.fileText,
          secret: pendingGateRestore.secret,
          newPassphrase: newPass,
          idleTimeoutMs: 0,
          publicInboxClient: createPublicInboxClient(mods),
          onStatus: updateVaultSyncUi,
          onChange: handleVaultChange,
          onInboxReceived: handleVaultInboxReceived,
          onLock: (reason) => { void handleVaultLock(reason); },
          onMutation: () => handleVaultMutation(),
        });
        await maybeAttachHybridMirror(vault);
        activeVault = vault;
        const usedSecret = newPass || pendingGateRestore?.secret || '';
        const isRestoredDirect = vault.meta?.accessMode === 'direct' || vault.unlockedWith === 'direct';
        pendingGateRestore = null;
        selectedAdapter = targetAdapter;
        if (usedSecret || isRestoredDirect) {
          mods.setActiveVaultSession?.({
            mode: adapterModeFor(targetAdapter),
            secret: isRestoredDirect ? '' : usedSecret,
            direct: isRestoredDirect,
            pharmacyName: vault.meta?.pharmacy?.name ?? '',
            idleTimeoutMs: idleTimeoutForMeta(vault.meta),
          });
        }
        if ($('vault-gate-restore-file')) $('vault-gate-restore-file').value = '';
        if ($('vault-gate-restore-secret')) $('vault-gate-restore-secret').value = '';
        if ($('vault-gate-restore-newpass')) $('vault-gate-restore-newpass').value = '';
        if ($('vault-gate-restore-panel')) $('vault-gate-restore-panel').hidden = true;
        text('vault-gate-message', '');
        if (recoveryKey && !isRestoredDirect) {
          if ($('vault-auth-panel')) $('vault-auth-panel').hidden = false;
          if ($('vault-create-form')) $('vault-create-form').hidden = true;
          if ($('vault-unlock-form')) $('vault-unlock-form').hidden = true;
          if ($('vault-recovery-key')) $('vault-recovery-key').textContent = recoveryKey;
          if ($('vault-recovery-ack')) $('vault-recovery-ack').checked = false;
          if ($('vault-recovery-continue')) $('vault-recovery-continue').disabled = true;
          if ($('vault-recovery-panel')) $('vault-recovery-panel').hidden = false;
          return;
        }
        activeVault.startSyncLoop(3000);
        await launchDashboard(activeVault.meta.pharmacy);
      } catch {
        text('vault-gate-message', 'Impossible de restaurer cette sauvegarde vers la destination choisie.');
      } finally {
        if ($('vault-gate-restore-confirm')) $('vault-gate-restore-confirm').disabled = false;
      }
    });

    $('vault-pick-dir')?.addEventListener('click', async () => {
      try {
        const handle = await globalThis.showDirectoryPicker({ id: 'pharmasoins-vault', mode: 'readwrite' });
        await saveDirectoryHandle(handle, 'vault');
        await saveDirectoryMeta({ folderName: handle.name || 'Pharmasoins' }, 'vault').catch(() => null);
        await prepareAdapter(new SharedDirectoryAdapter(handle));
      } catch (err) {
        if (err?.name !== 'AbortError') text('vault-gate-message', 'Impossible d’ouvrir le dossier sélectionné.');
      }
    });
    $('vault-use-lan')?.addEventListener('click', () => {
      void prepareAdapter(new LanVaultAdapter());
    });
    $('vault-test-mode-switch')?.addEventListener('click', () => {
      void migrateTestVaultToSharedFolder('vault-settings-message');
    });
    $('vault-recovery-copy')?.addEventListener('click', () => {
      void copyText($('vault-recovery-key')?.textContent ?? '', 'vault-gate-message', 'Clé de récupération copiée.');
    });
    $('vault-recovery-print')?.addEventListener('click', () => {
      printRecoveryKeySheet(activeVault?.meta?.pharmacy?.name ?? '', $('vault-recovery-key')?.textContent ?? '');
    });
    $('vault-recovery-art77-print')?.addEventListener('click', () => {
      if (activeVault) printArt77MandateReceipt(activeVault);
    });
    $('vault-recovery-art77-export')?.addEventListener('click', () => {
      if (!activeVault) return;
      const file = `pharmasoins-mandat-art77-${dayKey(new Date())}.json`;
      downloadBackupFile(activeVault.exportArt77MandateJson(), file, 'application/json;charset=utf-8');
      text('vault-gate-message', `Preuve JSON du mandat enregistrée (${file}).`);
    });
    $('vault-recovery-ack')?.addEventListener('change', () => {
      if ($('vault-recovery-continue')) $('vault-recovery-continue').disabled = !$('vault-recovery-ack')?.checked;
    });
    $('vault-recovery-continue')?.addEventListener('click', async () => {
      if (!activeVault) return;
      if ($('vault-recovery-key')) $('vault-recovery-key').textContent = '';
      if ($('vault-recovery-art77-box')) $('vault-recovery-art77-box').hidden = true;
      if ($('vault-recovery-panel')) $('vault-recovery-panel').hidden = true;
      activeVault.startSyncLoop(3000);
      await launchDashboard(activeVault.meta.pharmacy);
    });
    const createAccessMode = () => ($('vault-create-mode-direct')?.checked ? 'direct' : 'passphrase');
    const syncCreatePasswordFields = () => {
      const mode = createAccessMode();
      const usePw = mode === 'passphrase';
      if ($('vault-create-password-fields')) $('vault-create-password-fields').hidden = !usePw;
      if ($('vault-create-passphrase')) $('vault-create-passphrase').required = usePw;
      if ($('vault-create-confirm')) $('vault-create-confirm').required = usePw;
      if ($('vault-direct-open-warning')) $('vault-direct-open-warning').hidden = usePw;
      const acked = Boolean($('vault-direct-open-ack')?.checked);
      if ($('vault-create-submit')) $('vault-create-submit').disabled = !usePw && !acked;
      const en = dashLang() === 'en';
      if ($('vault-create-access-legend')) {
        $('vault-create-access-legend').textContent = en ? 'Folder protection' : 'Protection du dossier';
      }
      if ($('vault-create-mode-password-text')) {
        $('vault-create-mode-password-text').textContent = en
          ? 'Team password (recommended)'
          : 'Mot de passe d’équipe (recommandé)';
      }
      if ($('vault-create-mode-direct-text')) {
        $('vault-create-mode-direct-text').textContent = en
          ? 'Direct open without password'
          : 'Ouverture directe sans mot de passe';
      }
      if ($('vault-direct-open-warning-text')) {
        $('vault-direct-open-warning-text').textContent = en
          ? 'Without a team password, patient records are protected only by OS folder permissions on this workstation. Watch out for unlocked PCs, backups, and cloud sync tools (e.g., OneDrive, Dropbox, Google Drive).'
          : 'Sans mot de passe d’équipe, les dossiers patients sont protégés uniquement par les droits d’accès du dossier sur ce poste. Attention aux postes non verrouillés, copies de sauvegarde et synchronisations infonuagiques (ex. OneDrive, Dropbox, Google Drive).';
      }
      if ($('vault-direct-open-ack-text')) {
        $('vault-direct-open-ack-text').textContent = en
          ? 'I understand this risk and confirm this folder is protected by pharmacy OS permissions and excluded from unauthorized cloud sync.'
          : 'Je comprends ce risque et je confirme que ce dossier est protégé par les droits d’accès de la pharmacie et exclu des synchronisations infonuagiques non autorisées.';
      }
    };
    syncCreatePasswordFields();
    for (const id of ['vault-create-mode-password', 'vault-create-mode-direct', 'vault-direct-open-ack']) {
      $(id)?.addEventListener('change', syncCreatePasswordFields);
    }
    const syncCreateArt77Fields = () => {
      const checked = Boolean($('vault-create-art77-accept')?.checked);
      if ($('vault-create-art77-rprp-wrap')) $('vault-create-art77-rprp-wrap').hidden = !checked;
      if ($('vault-create-rprp-name')) $('vault-create-rprp-name').required = checked;
    };
    syncCreateArt77Fields();
    $('vault-create-art77-accept')?.addEventListener('change', syncCreateArt77Fields);
    globalThis.addEventListener?.('pharmasoins:langchange', syncCreatePasswordFields);
    globalThis.addEventListener?.('pharmasoins:langchange', syncVaultGateModeCopy);
    $('vault-remote-gate-signout')?.addEventListener('click', async () => {
      const btn = $('vault-remote-gate-signout');
      if (btn) btn.disabled = true;
      try {
        await remoteJsonFetch('/logout', {}).catch(() => null);
      } finally {
        mods.clearActiveVaultSession?.();
        location.assign('/connexion' + claimHashSuffix(pending));
      }
    });
    $('vault-local-gate-back')?.addEventListener('click', async () => {
      selectedAdapter = null;
      await vaultModules?.clearSavedDirectoryHandle?.('vault').catch?.(() => null);
      await vaultModules?.clearSavedDirectoryMeta?.('vault').catch?.(() => null);
      vaultModules?.clearActiveVaultSession?.();
      if ($('vault-auth-panel')) $('vault-auth-panel').hidden = true;
      if ($('vault-unlock-form')) $('vault-unlock-form').hidden = true;
      if ($('vault-create-form')) $('vault-create-form').hidden = true;
      if ($('vault-reconnect-form')) $('vault-reconnect-form').hidden = true;
      if ($('vault-pick-dir')) {
        $('vault-pick-dir').textContent = isDashEn() ? 'Open my pharmacy folder' : 'Ouvrir le dossier de ma pharmacie';
        $('vault-pick-dir').classList?.add?.('primary');
        $('vault-pick-dir').classList?.remove?.('secondary');
      }
      text('vault-gate-message', isDashEn()
        ? 'Disconnected. Choose another pharmacy folder or sign in remotely.'
        : 'Déconnecté. Choisissez un autre dossier pharmacie ou connectez-vous à distance.');
    });
    $('vault-remote-gate-switch')?.addEventListener('click', () => {
      void disconnectRemoteAndSwitchPharmacy($('vault-remote-gate-switch'));
    });
    $('vault-remote-locked-switch')?.addEventListener('click', () => {
      void disconnectRemoteAndSwitchPharmacy($('vault-remote-locked-switch'));
    });

    $('vault-create-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!selectedAdapter) return;
      const name = $('vault-create-name')?.value.trim() ?? '';
      const phone = $('vault-create-phone')?.value.trim() ?? '';
      const address = $('vault-create-address')?.value.trim() ?? '';
      const accessMode = createAccessMode();
      const usePw = accessMode === 'passphrase';
      const passphrase = usePw ? ($('vault-create-passphrase')?.value ?? '') : '';
      const confirm = usePw ? ($('vault-create-confirm')?.value ?? '') : '';
      const acceptArt77 = Boolean($('vault-create-art77-accept')?.checked);
      const art77RprpName = acceptArt77 ? ($('vault-create-rprp-name')?.value.trim() ?? '') : '';
      if (!name) return text('vault-gate-message', 'Le nom de la pharmacie est requis.');
      if (acceptArt77 && !art77RprpName) {
        return text(
          'vault-gate-message',
          dashLang() === 'en'
            ? 'Enter the signing RPRP / pharmacist name to record the RPRP attestation.'
            : 'Indiquez le nom du RPRP / pharmacien signataire pour consigner l’attestation RPRP.',
        );
      }
      if (!usePw && !$('vault-direct-open-ack')?.checked) {
        return text(
          'vault-gate-message',
          dashLang() === 'en'
            ? 'Confirm the direct-open risk before continuing.'
            : 'Confirmez le risque de l’ouverture directe avant de continuer.',
        );
      }
      if (usePw && passphrase.length < 12) return text('vault-gate-message', 'Le mot de passe d’équipe doit compter au moins 12 caractères.');
      if (usePw && passphrase !== confirm) return text('vault-gate-message', 'Les mots de passe ne correspondent pas.');
      if ($('vault-create-submit')) $('vault-create-submit').disabled = true;
      text('vault-gate-message', 'Création de l’espace pharmacie…');
      try {
        const { vault, recoveryKey } = await PharmacyVault.create({
          adapter: selectedAdapter,
          pharmacy: { name, phone, address },
          passphrase,
          accessMode,
          acknowledgeDirectOpenRisk: !usePw,
          idleTimeoutMs: 0,
          publicInboxClient: createPublicInboxClient(mods),
          art77Mandate: acceptArt77
            ? {
                pharmacyName: name,
                rprpName: art77RprpName,
                scopes: { hostedAi: true, smsLink: true, zeroKnowledgeRelay: true },
              }
            : null,
          onStatus: updateVaultSyncUi,
          onChange: handleVaultChange,
          onInboxReceived: handleVaultInboxReceived,
          onLock: (reason) => { void handleVaultLock(reason); },
          onMutation: () => handleVaultMutation(),
        });
        await persistFolderMetaFromVault(vault);
        if (acceptArt77 && typeof mods?.RemoteCloudAdapter?.signCompliance === 'function') {
          const att = vault.buildComplianceAttestationPayload?.();
          if (att) {
            void mods.RemoteCloudAdapter.signCompliance(att)
              .then((res) => (res?.ok && res.receipt ? vault.attachArt77CounterSignature(res.receipt) : null))
              .catch(() => null);
          }
        }
        activeVault = vault;
        recordVaultUsageMilestone(isActiveVaultTestMode() ? 'test_mode_started' : 'vault_created');
        mods.setActiveVaultSession?.({
          mode: adapterModeFor(selectedAdapter),
          secret: passphrase,
          direct: !usePw,
          pharmacyName: name,
          idleTimeoutMs: 0,
        });
        if ($('vault-create-passphrase')) $('vault-create-passphrase').value = '';
        if ($('vault-create-confirm')) $('vault-create-confirm').value = '';
        if ($('vault-create-art77-accept')) $('vault-create-art77-accept').checked = false;
        if ($('vault-create-rprp-name')) $('vault-create-rprp-name').value = '';
        syncCreateArt77Fields();
        if ($('vault-create-form')) $('vault-create-form').hidden = true;
        text('vault-gate-message', '');
        if (!usePw) {
          activeVault.startSyncLoop(3000);
          await launchDashboard(activeVault.meta.pharmacy);
          return;
        }
        if ($('vault-recovery-key')) $('vault-recovery-key').textContent = recoveryKey;
        if ($('vault-recovery-ack')) $('vault-recovery-ack').checked = false;
        if ($('vault-recovery-continue')) $('vault-recovery-continue').disabled = true;
        if ($('vault-recovery-art77-box')) {
          $('vault-recovery-art77-box').hidden = !activeVault.getArt77Mandate?.()?.acceptedCurrent;
        }
        if ($('vault-recovery-panel')) $('vault-recovery-panel').hidden = false;
      } catch {
        text('vault-gate-message', 'Impossible de créer l’espace pharmacie.');
      } finally {
        if ($('vault-create-submit')) $('vault-create-submit').disabled = false;
      }
    });
    $('vault-unlock-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!selectedAdapter) return;
      const isRemoteAdapter = selectedAdapter.kind === 'remote';
      const isDirect = $('vault-unlock-form')?.dataset?.direct === '1';
      const secret = isDirect ? '' : ($('vault-unlock-secret')?.value ?? '');
      if (!isDirect && !secret) return text('vault-gate-message', 'Entrez le mot de passe de la pharmacie.');
      if ($('vault-unlock-submit')) $('vault-unlock-submit').disabled = true;
      text('vault-gate-message', isRemoteAdapter ? 'Ouverture de votre pharmacie…' : 'Ouverture du tableau de bord…');
      try {
        const reconnected = await selectedAdapter.reconnect();
        if (!reconnected) {
          if (isRemoteAdapter) {
            setVaultGateMode('remote-locked');
            if ($('vault-remote-reconnect-link')) {
              $('vault-remote-reconnect-link').href = '/connexion' + claimHashSuffix(pending);
            }
            text('vault-gate-message', dashLang() === 'en'
              ? 'Your remote session has expired. Sign in again.'
              : 'Votre session à distance a expiré. Reconnectez-vous.');
            return;
          }
          throw new Error('adapter-unavailable');
        }
        const vault = await PharmacyVault.unlock({
          adapter: selectedAdapter,
          secret,
          idleTimeoutMs: isRemoteAdapter ? idleTimeoutForMeta(null, { isRemote: true }) : 0,
          publicInboxClient: createPublicInboxClient(mods),
          onStatus: updateVaultSyncUi,
          onChange: handleVaultChange,
          onInboxReceived: handleVaultInboxReceived,
          onLock: (reason) => { void handleVaultLock(reason); },
          onMutation: () => handleVaultMutation(),
        });
        await maybeAttachHybridMirror(vault);
        activeVault = vault;
        mods.setActiveVaultSession?.({
          mode: adapterModeFor(selectedAdapter),
          secret,
          direct: vault.meta?.accessMode === 'direct',
          pharmacyName: vault.meta?.pharmacy?.name ?? '',
          idleTimeoutMs: idleTimeoutForMeta(vault.meta, { isRemote: isRemoteAdapter }),
        });
        if ($('vault-unlock-secret')) $('vault-unlock-secret').value = '';
        text('vault-gate-message', '');
        activeVault.startSyncLoop(3000);
        await launchDashboard(activeVault.meta.pharmacy);
      } catch {
        text('vault-gate-message', 'Mot de passe de la pharmacie invalide.');
      } finally {
        if ($('vault-unlock-submit')) $('vault-unlock-submit').disabled = false;
      }
    });
  }

  const tryAutoUnlockSession = async (sessionObj) => {
    if (!sessionObj || (!sessionObj.direct && !sessionObj.secret)) return false;
    let sessionAdapter = null;
    if (sessionObj.mode === 'lan') {
      const lan = await LanVaultAdapter.detect().catch(() => null);
      if (lan?.available) sessionAdapter = new LanVaultAdapter();
    } else if (sessionObj.mode === 'folder') {
      const saved = preGrantedHandle || await loadSavedDirectoryHandle('vault').catch(() => null);
      if (saved && typeof saved.queryPermission === 'function' && (await saved.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt')) === 'granted') {
        sessionAdapter = new SharedDirectoryAdapter(saved);
      }
    } else if (sessionObj.mode === 'remote') {
      const st = await RemoteCloudAdapter?.status?.().catch(() => null);
      if (st?.configured && st?.authenticated) {
        sessionAdapter = new RemoteCloudAdapter();
      }
    }
    if (!sessionAdapter) return false;
    try {
      const isRemoteSess = sessionAdapter.kind === 'remote';
      const initialIdleMs = idleTimeoutForMeta(null, { isRemote: isRemoteSess });
      const vault = await PharmacyVault.unlock({
        adapter: sessionAdapter,
        secret: sessionObj.secret || '',
        idleTimeoutMs: Number.isFinite(sessionObj.idleTimeoutMs) && sessionObj.idleTimeoutMs > 0
          ? (isRemoteSess ? Math.min(sessionObj.idleTimeoutMs, REMOTE_MAX_IDLE_MS) : sessionObj.idleTimeoutMs)
          : (isRemoteSess ? initialIdleMs : 0),
        publicInboxClient: createPublicInboxClient(mods),
        onStatus: updateVaultSyncUi,
        onChange: handleVaultChange,
        onInboxReceived: handleVaultInboxReceived,
        onLock: (reason) => { void handleVaultLock(reason); },
        onMutation: () => handleVaultMutation(),
      });
      await maybeAttachHybridMirror(vault);
      selectedAdapter = sessionAdapter;
      activeVault = vault;
      mods.setActiveVaultSession?.({
        mode: adapterModeFor(sessionAdapter),
        secret: sessionObj.secret || '',
        direct: vault.meta?.accessMode === 'direct',
        pharmacyName: vault.meta?.pharmacy?.name ?? '',
        idleTimeoutMs: idleTimeoutForMeta(vault.meta, { isRemote: isRemoteSess }),
      });
      activeVault.startSyncLoop(3000);
      await launchDashboard(activeVault.meta.pharmacy);
      return true;
    } catch {
      return false;
    }
  };

  let handoff = null;
  let activeSess = null;
  try { handoff = mods.takeVaultHandoffSession?.() ?? null; } catch { /* session handoff optional */ }
  try { activeSess = mods.peekActiveVaultSession?.() ?? null; } catch { /* active session optional */ }
  if (handoff || activeSess) {
    syncVaultGateModeCopy();
    if ($('vault-opening-card')) $('vault-opening-card').hidden = false;
  }
  try {
    if (handoff && await tryAutoUnlockSession(handoff)) return;
  } catch { /* session handoff optional */ }
  try {
    if (activeSess && await tryAutoUnlockSession(activeSess)) return;
  } catch { /* active session optional */ }

  let remoteStatus = null;
  try {
    remoteStatus = await RemoteCloudAdapter?.status?.().catch(() => null);
    remoteVaultConfigured = Boolean(remoteStatus?.configured);
  } catch { /* remote check optional */ }

  if ($('vault-opening-card')) $('vault-opening-card').hidden = true;
  if (remoteStatus?.configured && remoteStatus?.authenticated) {
    setVaultGateMode('remote');
    if ($('vault-gate')) $('vault-gate').hidden = false;
    try {
      await prepareAdapter(new RemoteCloudAdapter(), { autoOpenDirect: false });
    } catch {
      setVaultGateMode('remote-locked');
      if ($('vault-remote-reconnect-link')) {
        $('vault-remote-reconnect-link').href = '/connexion' + claimHashSuffix(pending);
      }
    }
    return;
  }

  setVaultGateMode('local');
  if ($('vault-gate')) $('vault-gate').hidden = false;
  if ($('vault-gate-remote-link')) {
    $('vault-gate-remote-link').hidden = !remoteVaultConfigured;
    if (pending) $('vault-gate-remote-link').href = '/connexion' + claimHashSuffix(pending);
  }
  if ($('vault-gate-remote-setup-hint')) {
    $('vault-gate-remote-setup-hint').hidden = !remoteVaultConfigured;
  }
  renderBrowserFileAccessGuide();

  let preparedInitial = false;
  try {
    const [loadedHandle, savedMeta] = await Promise.all([
      preGrantedHandle ? Promise.resolve(preGrantedHandle) : loadSavedDirectoryHandle('vault'),
      mods.loadSavedDirectoryMeta?.('vault').catch(() => null),
    ]);
    const savedHandle = loadedHandle;
    const effectivePicked = pickedFromEntry || preGrantedPicked;
    if (savedHandle) {
      const perm = typeof savedHandle.queryPermission === 'function'
        ? await savedHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt')
        : 'prompt';
      if (perm === 'granted') {
        const adapter = new SharedDirectoryAdapter(savedHandle);
        const meta = await adapter.readMeta().catch(() => null);
        if (meta || effectivePicked) {
          if (pickedFromEntry) {
            url.searchParams.delete('picked');
            history.replaceState(null, '', url.pathname + url.search + url.hash);
          }
          await prepareAdapter(adapter);
          preparedInitial = true;
        }
      } else if ($('vault-reconnect-form') && $('vault-reconnect-dir')) {
        const displayLabel = savedMeta?.pharmacyName || savedHandle.name || 'dossier local partagé';
        text('vault-reconnect-label', savedMeta?.pharmacyName && savedHandle.name
          ? `${savedMeta.pharmacyName} (${savedHandle.name})`
          : displayLabel);
        $('vault-reconnect-dir').textContent = `Rouvrir : ${displayLabel}`;
        if ($('vault-reconnect-secret-field')) {
          $('vault-reconnect-secret-field').hidden = savedMeta?.accessMode !== 'passphrase';
        }
        $('vault-reconnect-form').hidden = false;
        if ($('vault-pick-dir')) {
          $('vault-pick-dir').textContent = 'Choisir un autre dossier local partagé';
          $('vault-pick-dir').classList?.add?.('secondary');
          $('vault-pick-dir').classList?.remove?.('primary');
        }
        $('vault-reconnect-form').onsubmit = async (event) => {
          event.preventDefault();
          text('vault-gate-message', '');
          try {
            const adapter = new SharedDirectoryAdapter(savedHandle);
            const ok = await adapter.reconnect();
            if (!ok) return text('vault-gate-message', 'Autorisation du dossier refusée.');
            const activeSess = mods.peekActiveVaultSession?.();
            if (activeSess?.mode === 'folder' && (activeSess.secret || activeSess.direct)) {
              if (await tryAutoUnlockSession({ ...activeSess, mode: 'folder' })) return;
            }
            const meta = await adapter.readMeta().catch(() => null);
            if (!meta) {
              $('vault-reconnect-form').hidden = true;
              await prepareAdapter(adapter);
              return;
            }
            if (meta.accessMode === 'direct') {
              $('vault-reconnect-form').hidden = true;
              await prepareAdapter(adapter);
              return;
            }
            const secret = $('vault-reconnect-secret')?.value ?? '';
            if (!secret) {
              if ($('vault-reconnect-secret-field')) $('vault-reconnect-secret-field').hidden = false;
              $('vault-reconnect-secret')?.focus?.();
              return text('vault-gate-message', 'Entrez le mot de passe d’équipe pour ouvrir ce dossier.');
            }
            if ($('vault-reconnect-dir')) $('vault-reconnect-dir').disabled = true;
            text('vault-gate-message', 'Ouverture du tableau de bord…');
            try {
              const vault = await PharmacyVault.unlock({
                adapter,
                secret,
                idleTimeoutMs: idleTimeoutForMeta(meta),
                publicInboxClient: createPublicInboxClient(mods),
                onStatus: updateVaultSyncUi,
                onChange: handleVaultChange,
                onInboxReceived: handleVaultInboxReceived,
                onLock: (reason) => { void handleVaultLock(reason); },
                onMutation: () => handleVaultMutation(),
              });
              await maybeAttachHybridMirror(vault);
              selectedAdapter = adapter;
              activeVault = vault;
              mods.setActiveVaultSession?.({
                mode: 'folder',
                secret,
                direct: false,
                pharmacyName: vault.meta?.pharmacy?.name ?? '',
                idleTimeoutMs: idleTimeoutForMeta(vault.meta),
              });
              if ($('vault-reconnect-secret')) $('vault-reconnect-secret').value = '';
              text('vault-gate-message', '');
              activeVault.startSyncLoop(3000);
              await launchDashboard(activeVault.meta.pharmacy);
            } catch {
              if ($('vault-reconnect-secret-field')) $('vault-reconnect-secret-field').hidden = false;
              $('vault-reconnect-secret')?.focus?.();
              text('vault-gate-message', 'Mot de passe de la pharmacie invalide.');
            } finally {
              if ($('vault-reconnect-dir')) $('vault-reconnect-dir').disabled = false;
            }
          } catch {
            text('vault-gate-message', 'Impossible de rouvrir ce dossier local partagé.');
          }
        };
      }
    }
  } catch { /* IndexedDB handle store optional */ }

  try {
    const lan = await LanVaultAdapter.detect();
    if (lan.available) {
      if ($('vault-use-lan')) $('vault-use-lan').hidden = false;
      const lanOpt = $('vault-gate-restore-target')?.querySelector('option[value="lan"]');
      if (lanOpt) lanOpt.hidden = false;
      await prepareAdapter(new LanVaultAdapter());
      preparedInitial = true;
    }
  } catch { /* LAN server not running */ }

  if (!preparedInitial && mods.BrowserOnlyAdapter) {
    try {
      const legacyAdapter = new mods.BrowserOnlyAdapter();
      const legacyMeta = await legacyAdapter.readMeta().catch(() => null);
      if (legacyMeta && $('vault-legacy-browser-notice')) {
        $('vault-legacy-browser-notice').hidden = false;
      }
    } catch { /* ignore */ }
  }
}

async function migrateTestVaultToSharedFolder(statusTargetId = 'production-setup-status') {
  const en = isDashEn();
  const report = (msg) => {
    text(statusTargetId, msg);
    if (statusTargetId !== 'production-setup-status') result(msg, true);
  };
  if (!activeVault || activeVault.locked) {
    report(en ? 'Open your workspace before transferring records.' : 'Ouvrez d’abord votre espace avant de transférer les dossiers.');
    return false;
  }
  if (!isActiveVaultTestMode()) return true;
  const mods = await loadVaultModules();
  if (!mods.hasDirectoryPickerSupport?.()) {
    report(en
      ? 'Use Chrome, Edge, or Brave on a pharmacy workstation to link a shared folder. Your current test records stay safe in this browser.'
      : 'Utilisez Chrome, Edge ou Brave sur un poste de la pharmacie pour relier un dossier partagé. Vos dossiers actuels demeurent en sécurité dans ce navigateur.');
    return false;
  }
  try {
    const handle = await globalThis.showDirectoryPicker({ id: 'pharmasoins-vault', mode: 'readwrite' });
    const nextLocal = new mods.SharedDirectoryAdapter(handle);
    const existingMeta = await nextLocal.readMeta().catch(() => null);
    if (existingMeta) {
      report(en
        ? 'This folder already contains Pharmasoins records. Choose an empty folder to transfer your existing data without loss.'
        : 'Ce dossier contient déjà des dossiers Pharmasoins. Choisissez un dossier vide pour transférer vos dossiers actuels sans aucune perte.');
      return false;
    }
    const cCount = activeVault.cases?.size ?? 0;
    const pCount = typeof activeVault.listPatients === 'function' ? activeVault.listPatients().length : 0;
    await activeVault.migrateToAdapter(nextLocal);
    await mods.saveDirectoryHandle(handle, 'vault');
    selectedAdapter = nextLocal;
    await persistFolderMetaFromVault(activeVault);
    if ($('vault-test-mode-banner')) $('vault-test-mode-banner').hidden = true;
    renderVaultStorageMeta();
    renderCloudFolderWarning();
    await renderVaultBackupUi();
    syncProductionSetupUi();
    report(en
      ? `Shared folder connected (${nextLocal.label}) — ${cCount} consultation(s) and ${pCount} patient(s) transferred with zero loss.`
      : `Dossier partagé connecté (${nextLocal.label}) — vos ${cCount} consultation(s) et ${pCount} patient(s) ont été transférés sans aucune perte.`);
    return true;
  } catch (err) {
    if (err?.name !== 'AbortError') {
      report(en ? 'Could not transfer records to this folder.' : 'Impossible de transférer les dossiers vers ce dossier.');
    }
    return false;
  }
}

async function saveWizardPharmacyName() {
  const en = isDashEn();
  const name = String($('wiz-pharmacy-name')?.value ?? '').trim();
  if (!name) {
    text('production-setup-status', en ? 'Enter your pharmacy name first.' : 'Indiquez d’abord le nom de votre pharmacie.');
    $('wiz-pharmacy-name')?.focus?.();
    return false;
  }
  if (activeVault && !activeVault.locked) {
    const nextProfile = { ...(activeVault.profile || {}), name };
    await activeVault.appendEvent('profile.set', null, { profile: nextProfile });
    await activeVault.adapter?.writeMeta?.(activeVault.meta).catch(() => null);
    populatePharmacyProfile({ id: activeVault.meta.vaultId, ...nextProfile });
  } else {
    currentPharmacy = { ...(currentPharmacy ?? {}), name };
    currentPharmacyProfile = { ...(currentPharmacyProfile ?? {}), name };
    populatePharmacyProfile(currentPharmacy);
  }
  syncCustomPosterInputs();
  extraToolsController?.refresh?.();
  syncProductionSetupUi();
  text('production-setup-status', en ? `Pharmacy name saved: ${name}.` : `Nom de la pharmacie enregistré : ${name}.`);
  return true;
}

function bindDashboardOnce() {
  if (dashboardBound) return;
  dashboardBound = true;

  if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(document);
  setupSplitter();
  wireBioRows();
  bindAllCaptureZones();
  document.addEventListener?.('pointerdown', () => activeVault?.touchActivity?.());
  document.addEventListener?.('keydown', () => activeVault?.touchActivity?.());
  globalThis.addEventListener?.('pharmasoins:langchange', (event) => handleDashboardLangChange(event));
  $('vault-passwordless-reminder-dismiss')?.addEventListener('click', () => {
    passwordlessReminderSessionDismissedKey = passwordlessReminderVaultKey(activeVault?.meta);
    if ($('vault-passwordless-reminder')) $('vault-passwordless-reminder').hidden = true;
  });
  $('vault-passwordless-reminder-never')?.addEventListener('click', () => {
    setPasswordlessReminderDismissed(activeVault?.meta, true);
    passwordlessReminderSessionDismissedKey = passwordlessReminderVaultKey(activeVault?.meta);
    if ($('vault-passwordless-reminder')) $('vault-passwordless-reminder').hidden = true;
  });

  for (const button of document.querySelectorAll('[data-panel]')) {
    button.addEventListener('click', () => {
      if (button.dataset.panel === 'claim') openClaimView();
      else panel(button.dataset.panel);
    });
  }
  $('case-search')?.addEventListener('input', listCases);
  $('case-group')?.addEventListener('change', () => {
    syncCasesFilterBadgeUi();
    void closeCaseDetail();
  });
  $('case-sort')?.addEventListener('change', () => {
    syncCasesFilterBadgeUi();
    listCases();
  });
  $('case-urgency-filter')?.addEventListener('change', () => {
    caseUrgencyFilter = $('case-urgency-filter').value || 'all';
    syncCasesFilterBadgeUi();
    listCases();
  });
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-group]') ?? []) {
    btn.addEventListener('click', () => {
      const val = btn.dataset.caseGroup || 'open';
      if ($('case-group')) $('case-group').value = val;
      syncCasesFilterBadgeUi();
      void closeCaseDetail();
    });
  }
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-urgency]') ?? []) {
    btn.addEventListener('click', () => {
      const val = btn.dataset.caseUrgency || 'all';
      if ($('case-urgency-filter')) $('case-urgency-filter').value = val;
      caseUrgencyFilter = val;
      syncCasesFilterBadgeUi();
      listCases();
    });
  }
  for (const btn of document.querySelectorAll?.('#case-filter-popover [data-case-sort]') ?? []) {
    btn.addEventListener('click', () => {
      const val = btn.dataset.caseSort || 'urgency';
      if ($('case-sort')) $('case-sort').value = val;
      syncCasesFilterBadgeUi();
      listCases();
    });
  }
  $('case-filter-toggle-btn')?.addEventListener('click', (event) => {
    event.stopPropagation();
    const pop = $('case-filter-popover');
    setCasesFilterPopoverOpen(Boolean(pop?.hidden));
  });
  $('case-filter-done-btn')?.addEventListener('click', () => setCasesFilterPopoverOpen(false));
  $('case-filter-reset-btn')?.addEventListener('click', () => {
    const groupChanged = $('case-group') && $('case-group').value !== 'open';
    if ($('case-group')) $('case-group').value = 'open';
    if ($('case-urgency-filter')) $('case-urgency-filter').value = 'all';
    if ($('case-sort')) $('case-sort').value = 'urgency';
    caseUrgencyFilter = 'all';
    syncCasesFilterBadgeUi();
    if (groupChanged) void closeCaseDetail();
    else listCases();
  });
  document.addEventListener('click', (event) => {
    const pop = $('case-filter-popover');
    if (!pop || pop.hidden) return;
    const btn = $('case-filter-toggle-btn');
    if (pop.contains(event.target) || btn?.contains?.(event.target)) return;
    setCasesFilterPopoverOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('case-filter-popover') && !$('case-filter-popover').hidden) {
      setCasesFilterPopoverOpen(false);
      $('case-filter-toggle-btn')?.focus?.();
    }
  });
  syncCasesFilterBadgeUi();
  $('case-list-toggle-btn')?.addEventListener('click', toggleCasesListCollapsed);
  $('case-list-collapse-btn')?.addEventListener('click', toggleCasesListCollapsed);
  syncCasesListCollapsedUi();
  $('case-detail-identity')?.addEventListener('click', toggleCaseDetailMinimized);
  $('case-detail-identity')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleCaseDetailMinimized();
    }
  });
  $('cases-claim-open')?.addEventListener('click', () => openClaimView());
  $('schedule-claim-open')?.addEventListener('click', () => openClaimView());
  $('global-claim-open')?.addEventListener('click', () => openClaimView());
  $('global-qr-open')?.addEventListener('click', () => {
    void openPatientQrDialog({ focusDirectLink: true });
  });
  $('patient-qr-open-studio')?.addEventListener('click', () => {
    showModal($('patient-qr-dialog'), false);
    $('settings-qr-open')?.click?.();
  });
  $('rail-toolbox-btn')?.addEventListener('click', () => { void openToolboxDialog(); });
  $('rail-patient-link-btn')?.addEventListener('click', () => {
    if (selectedCase) renderPatientHistory(selectedCase);
    if ($('patient-link-details')) $('patient-link-details').open = true;
    showModal($('patient-link-dialog'), true);
    $('patient-link-search')?.focus?.();
  });
  $('patient-link-close')?.addEventListener('click', () => showModal($('patient-link-dialog'), false));
  $('rail-scroll-top-btn')?.addEventListener('click', () => {
    if (typeof globalThis.scrollTo === 'function') globalThis.scrollTo({ top: 0, behavior: 'smooth' });
    if ($('case-detail')) $('case-detail').scrollTop = 0;
    $('case-detail')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  });
  $('rail-delete-case-btn')?.addEventListener('click', () => askDeleteConsultation());
  $('delete-case-confirm-cancel')?.addEventListener('click', () => showModal($('delete-case-confirm-dialog'), false));
  $('delete-case-confirm-ok')?.addEventListener('click', () => void deleteSelectedConsultation());
  $('case-refuse-btn')?.addEventListener('click', async () => {
    if (!selected || !selectedCase) return;
    const en = dashLang() === 'en';
    const prompt = en
      ? 'Mark this consultation as declined? It will move to closed cases.'
      : 'Marquer cette consultation comme refusée ? Elle sera déplacée dans les dossiers fermés.';
    if (typeof globalThis.confirm === 'function' && !globalThis.confirm(prompt)) return;
    const id = selected;
    const reply = await api('pharmacy-state', { id, status: 'refused' });
    if (!reply?.ok) return result(en ? 'Unable to decline this consultation.' : 'Impossible de refuser cette consultation.', true);
    await refreshAll();
    const group = $('case-group')?.value ?? 'open';
    if (group === 'open') {
      await closeCaseDetail();
    } else {
      await openCase(id);
    }
    result(en ? 'Consultation marked as declined.' : 'Consultation refusée.', true);
  });

  setUrgentToggle('case-urgent-toggle', null, 'non-urgent');
  $('case-urgent-toggle')?.addEventListener('click', async () => {
    if (!selected) return;
    const id = selected;
    const isPressed = $('case-urgent-toggle')?.getAttribute('aria-pressed') === 'true';
    const urgency = isPressed ? 'non-urgent' : 'urgent';
    setUrgentToggle('case-urgent-toggle', null, urgency);
    updateDetailUrgencyBadge(urgency, selectedCase?.status === 'done');
    const r = await api('pharmacy-case-meta', { id, urgency });
    if (r?.ok) {
      if (selectedCase && selected === id) selectedCase = { ...selectedCase, urgency };
      await refreshAll();
      result('Priorité mise à jour.');
    }
  });

  for (const mode of SCHEDULE_VIEW_MODES) {
    $(`schedule-view-${mode}`)?.addEventListener('click', () => setScheduleViewMode(mode));
  }
  $('schedule-quick-toggle')?.addEventListener('click', () => {
    const isOpen = $('schedule-panel')?.classList?.contains('is-quick-open');
    setQuickDrawerOpen(!isOpen);
    if (!isOpen) ($('quick-patient-name') ?? $('quick-ramq') ?? $('quick-rx'))?.focus?.();
  });
  $('quick-panel-close')?.addEventListener('click', () => setQuickDrawerOpen(false));
  $('schedule-print-btn')?.addEventListener('click', () => printScheduleSheet());
  document.addEventListener?.('keydown', (event) => {
    if (event.key === 'Escape' && $('schedule-panel')?.classList?.contains('is-quick-open')) {
      setQuickDrawerOpen(false);
    }
  });

  $('date-prev')?.addEventListener('click', () => {
    if (scheduleViewMode === 'month') {
      const next = addIsoMonths(`${monthCursor.getFullYear()}-${pad(monthCursor.getMonth() + 1)}-01`, -1);
      applyScheduleRange(next, '');
      return;
    }
    if (scheduleViewMode === 'week') {
      applyScheduleRange(addIsoDays(selectedDay, -7), '');
      return;
    }
    const { start, end, isRange } = activeScheduleRange();
    const step = isRange ? scheduleRangeDayCount() : 1;
    applyScheduleRange(addIsoDays(start, -step), isRange ? addIsoDays(end, -step) : '');
  });
  $('date-next')?.addEventListener('click', () => {
    if (scheduleViewMode === 'month') {
      const next = addIsoMonths(`${monthCursor.getFullYear()}-${pad(monthCursor.getMonth() + 1)}-01`, 1);
      applyScheduleRange(next, '');
      return;
    }
    if (scheduleViewMode === 'week') {
      applyScheduleRange(addIsoDays(selectedDay, 7), '');
      return;
    }
    const { start, end, isRange } = activeScheduleRange();
    const step = isRange ? scheduleRangeDayCount() : 1;
    applyScheduleRange(addIsoDays(start, step), isRange ? addIsoDays(end, step) : '');
  });
  $('date-today')?.addEventListener('click', () => {
    applyScheduleRange(dayKey(new Date()), '');
  });
  $('staff-date')?.addEventListener('change', () => {
    const val = $('staff-date').value;
    if (!validIsoDate(val)) return;
    applyScheduleRange(val, '');
  });
  $('staff-date')?.addEventListener('pharmasoins:datepicker-open', () => {
    if ($('schedule-range-popover')?.hidden) openScheduleRangePopover();
    else closeScheduleRangePopover();
  });
  $('schedule-range-pill')?.addEventListener('click', () => {
    if ($('schedule-range-popover')?.hidden) openScheduleRangePopover();
    else closeScheduleRangePopover();
  });
  $('schedule-range-clear')?.addEventListener('click', () => {
    applyScheduleRange(selectedDay, '');
  });
  $('month-range-toggle')?.addEventListener('click', () => {
    sidebarRangeMode = !sidebarRangeMode;
    rangePickAnchor = '';
    syncRangeToolbarUi();
    if (!sidebarRangeMode) text('month-message', '');
  });
  document.addEventListener?.('mousedown', (event) => {
    const pop = $('schedule-range-popover');
    if (!pop || pop.hidden) return;
    if (pop.contains(event.target) || event.target.closest?.('.date-nav')) return;
    closeScheduleRangePopover();
  });
  document.addEventListener?.('keydown', (event) => {
    if (event.key === 'Escape' && !$('schedule-range-popover')?.hidden) {
      closeScheduleRangePopover();
    }
  });
  $('month-prev')?.addEventListener('click', () => {
    monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1);
    renderMonth();
  });
  $('month-next')?.addEventListener('click', () => {
    monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1);
    renderMonth();
  });

  for (const id of ['queue-search', 'filter-status', 'filter-approach', 'filter-urgency', 'filter-professional', 'filter-category', 'filter-all-dates', 'filter-sort']) {
    $(id)?.addEventListener(id === 'queue-search' ? 'input' : 'change', renderSchedule);
  }
  $('schedule-filters-toggle')?.addEventListener('click', () => {
    const panel = $('schedule-secondary-filters');
    const btn = $('schedule-filters-toggle');
    if (!panel || !btn) return;
    const nextOpen = panel.hidden;
    panel.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', String(nextOpen));
  });
  $('history-search')?.addEventListener('input', renderHistory);

  // Code QR patient imprimable + envoi direct SMS / Courriel
  $('qr-print-open')?.addEventListener('click', () => {
    void openPatientQrDialog({ focusDirectLink: true });
  });
  $('direct-link-tab-sms')?.addEventListener('click', () => {
    setDirectLinkChannel('sms', { clearInput: directLinkChannel !== 'sms' });
    $('direct-link-dest')?.focus?.();
  });
  $('direct-link-tab-email')?.addEventListener('click', () => {
    setDirectLinkChannel('email', { clearInput: directLinkChannel !== 'email' });
    $('direct-link-dest')?.focus?.();
  });
  $('direct-link-dest')?.addEventListener('input', (event) => {
    if (directLinkChannel === 'sms') {
      const formatted = formatLivePhone(event.target.value);
      if (event.target.value !== formatted) event.target.value = formatted;
    }
    updateDirectLinkUi();
  });
  $('direct-link-lang')?.addEventListener('change', () => updateDirectLinkUi());
  $('direct-link-dest')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault?.();
    void sendDirectLink();
  });
  $('direct-link-send-btn')?.addEventListener('click', () => {
    void sendDirectLink();
  });
  $('direct-link-open-settings-btn')?.addEventListener('click', () => {
    showModal($('patient-qr-dialog'), false);
    panel('settings');
    setSettingsTab('accueil');
    $('byok-sms-card')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  });
  $('patient-qr-close')?.addEventListener('click', () => showModal($('patient-qr-dialog'), false));
  $('patient-qr-cancel')?.addEventListener('click', () => showModal($('patient-qr-dialog'), false));
  for (const btn of document.querySelectorAll?.('#qr-format-group button[data-qr-format]') ?? []) {
    btn.addEventListener('click', () => {
      applyPatientQrFormat(btn.dataset.qrFormat);
      text('patient-qr-message', '');
    });
  }
  $('patient-qr-download')?.addEventListener('click', () => {
    downloadQrPng($('patient-qr-canvas'), `pharmasoins-qr-patient-${patientQrFormat}.png`, {
      pharmacyName: getPosterPharmacyName(),
      locale: dashLang(),
    });
    text('patient-qr-message', 'Code QR téléchargé.');
  });
  for (const inputId of ['patient-qr-custom-name', 'settings-qr-custom-name']) {
    $(inputId)?.addEventListener('input', (event) => {
      customPosterLabel = String(event.target?.value ?? '');
      for (const otherId of ['patient-qr-custom-name', 'settings-qr-custom-name']) {
        if (otherId !== inputId && $(otherId) && $(otherId).value !== customPosterLabel) {
          $(otherId).value = customPosterLabel;
        }
      }
      const labelName = getPosterPharmacyName();
      text('patient-qr-pharmacy-name', labelName);
      if ($('settings-qr-pharmacy')) $('settings-qr-pharmacy').textContent = labelName;
      syncPatientQrPrintSheet();
    });
    $(inputId)?.addEventListener('blur', async () => {
      customPosterLabel = customPosterLabel.trim();
      syncCustomPosterInputs();
      const labelName = getPosterPharmacyName();
      text('patient-qr-pharmacy-name', labelName);
      if ($('settings-qr-pharmacy')) $('settings-qr-pharmacy').textContent = labelName;
      syncPatientQrPrintSheet();
      if (activeVault && !activeVault.locked) {
        await api('pharmacy-tools-save', { posterLabel: customPosterLabel }).catch(() => null);
      }
    });
  }
  $('patient-qr-copy')?.addEventListener('click', () => {
    void copyText($('patient-qr-link')?.href ?? patientQrUrl(), 'patient-qr-message', 'Lien patient copié.');
  });
  $('direct-link-copy-pms-btn')?.addEventListener('click', () => {
    const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
    const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
    const pmsShare = buildCompactPmsShare({ url: patientShortShareUrl({ locale }), pharmacyName, locale });
    void copyText(pmsShare.text, 'direct-link-status', isDashEn() ? 'Message copied.' : 'Message copié.');
  });
  $('direct-link-copy-short-url-btn')?.addEventListener('click', () => {
    const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
    const origin = String(location.origin || '').replace(/\/+$/, '');
    const shortUrl = (!activeVault && currentPharmacy?.id && /^[a-zA-Z0-9_-]{3,80}$/.test(currentPharmacy.id))
      ? `${origin}/p/${encodeURIComponent(currentPharmacy.id)}${locale === 'en' ? '?l=en' : ''}`
      : `${origin}/formulaire${locale === 'en' ? '?lang=en' : ''}`;
    const pmsShare = buildCompactPmsShare({ url: shortUrl, shortFallbackUrl: shortUrl, pharmacyName: currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '', locale });
    void copyText(pmsShare.shortFallbackText, 'direct-link-status', isDashEn() ? 'Short link copied.' : 'Lien court copié.');
  });
  $('direct-link-copy-sms-btn')?.addEventListener('click', () => {
    const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
    const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
    const smsMsg = buildZeroPhiSmsText({ url: patientShortShareUrl({ locale }), pharmacyName, locale });
    void copyText(smsMsg, 'direct-link-status', isDashEn() ? 'Message copied.' : 'Message copié.');
  });
  $('direct-link-open-email-btn')?.addEventListener('click', (event) => {
    const byok = getByokState();
    if (byok.emailClientPref === 'copy') {
      event.preventDefault?.();
      const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
      const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
      const senderEmail = byok.pharmacySenderEmail || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '';
      const draft = buildZeroPhiEmailDraft({ url: patientQrUrl(), pharmacyName, senderEmail, signature: byok.emailSignature, locale });
      void copyText(draft.fullText, 'direct-link-status', isDashEn() ? 'Email copied.' : 'Courriel copié.');
    }
  });
  $('direct-link-copy-email-btn')?.addEventListener('click', () => {
    const locale = $('direct-link-lang')?.value === 'en' ? 'en' : 'fr';
    const byok = getByokState();
    const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
    const senderEmail = byok.pharmacySenderEmail || currentPharmacy?.email || activeVault?.meta?.pharmacy?.email || '';
    const draft = buildZeroPhiEmailDraft({ url: patientQrUrl(), pharmacyName, senderEmail, signature: byok.emailSignature, locale });
    void copyText(draft.fullText, 'direct-link-status', isDashEn() ? 'Email copied.' : 'Courriel copié.');
  });
  $('direct-link-copy-url-btn')?.addEventListener('click', () => {
    void copyText(patientQrUrl(), 'direct-link-status', 'Lien direct copié.');
  });
  $('patient-qr-print')?.addEventListener('click', () => {
    printPatientQrSheet();
  });
  $('incoming-toast-dismiss')?.addEventListener('click', () => {
    if ($('cases-panel') && !$('cases-panel').hidden) clearCasesBadge();
    else dismissIncomingToast();
  });
  $('incoming-toast-open')?.addEventListener('click', () => {
    const targetId = latestIncomingCaseId;
    dismissIncomingToast();
    panel('cases');
    if (targetId) void openCase(targetId);
  });

  // Mode assisté (RAMQ + téléphone en priorité, questions ciblées IA zéro PII, suppression étape 4)
  let assistedAiQuestions = [];
  let assistedAiAnswers = {};
  let assistedAiSeq = 0;
  let assistedAiTimer = null;

  const assistedValOf = (key) => {
    const item = document.querySelector(`#assisted-triage-grid [data-triage-key="${key}"], #assisted-lifestyle-grid [data-triage-key="${key}"]`);
    if (!item || item.hidden) return undefined;
    return item.querySelector('button[aria-pressed="true"]')?.dataset?.val;
  };
  const syncAssistedCollecteItem = (item, selectedVal, { focusDetail = false } = {}) => {
    if (!item) return;
    for (const sibling of item.querySelectorAll('button[data-val]') ?? []) {
      sibling.setAttribute('aria-pressed', String(sibling.dataset.val === selectedVal));
    }
    const detailWrap = item.querySelector('.collecte-detail');
    if (!detailWrap) return;
    const open = selectedVal === 'yes';
    detailWrap.hidden = !open;
    const detailInput = detailWrap.querySelector('input');
    if (!open && detailInput) detailInput.value = '';
    else if (open && focusDetail) detailInput?.focus?.();
  };
  const syncAssistedReproductiveVisibility = () => {
    const isMale = $('assisted-sex')?.value === 'male';
    for (const key of ['pregnant', 'breastfeeding']) {
      const item = document.querySelector(`#assisted-triage-grid [data-triage-key="${key}"]`);
      if (!item) continue;
      item.hidden = isMale;
      if (isMale) syncAssistedCollecteItem(item, '');
    }
  };
  const syncAssistedProductFollowUp = () => {
    const hasProduct = Boolean($('assisted-product')?.value.trim());
    if ($('assisted-product-rec-wrap')) $('assisted-product-rec-wrap').hidden = !hasProduct;
    if (!hasProduct && $('assisted-product-rec')) $('assisted-product-rec').value = '';
  };
  const syncAssistedIdentityMode = () => {
    const noRamq = Boolean($('assisted-no-ramq')?.checked);
    if ($('assisted-fallback-identity')) $('assisted-fallback-identity').hidden = !noRamq;
    if ($('assisted-dob-wrap') && noRamq) $('assisted-dob-wrap').hidden = false;
    if ($('assisted-ramq')) {
      $('assisted-ramq').disabled = noRamq;
      if (noRamq) {
        $('assisted-ramq').value = '';
        markTableauFieldInvalid($('assisted-ramq'), false);
        if ($('assisted-ramq-century')) $('assisted-ramq-century').hidden = true;
        if ($('assisted-ramq-hint')) {
          $('assisted-ramq-hint').textContent = '';
          $('assisted-ramq-hint').hidden = true;
        }
      }
    }
  };
  const syncAssistedSexPills = (val) => {
    const chosen = String(val ?? '').trim();
    if ($('assisted-sex') && $('assisted-sex').value !== chosen) $('assisted-sex').value = chosen;
    for (const pill of document.querySelectorAll('#assisted-sex-pills button[data-assisted-sex]') ?? []) {
      pill.setAttribute('aria-pressed', String(pill.dataset.assistedSex === chosen));
    }
  };
  const applyAssistedRamq = () => {
    const centuryBox = $('assisted-ramq-century');
    const choices = $('assisted-ramq-century-choices');
    if (centuryBox) centuryBox.hidden = true;
    choices?.replaceChildren?.();
    if ($('assisted-ramq-hint')) {
      $('assisted-ramq-hint').textContent = '';
      $('assisted-ramq-hint').hidden = true;
    }
    if (typeof deriveRamq !== 'function') return;
    const raw = ($('assisted-ramq')?.value ?? '').trim();
    if (raw.replace(/[^A-Za-z0-9]/g, '').length < 12) return;
    const derived = deriveRamq(raw);
    if (!derived?.ok) {
      if ($('assisted-dob-wrap')) $('assisted-dob-wrap').hidden = false;
      if ($('assisted-ramq-hint')) {
        $('assisted-ramq-hint').textContent = 'Date de naissance non déduite de la RAMQ — veuillez la saisir ci-dessous.';
        $('assisted-ramq-hint').hidden = false;
      }
      return;
    }
    if (derived.sex && !$('assisted-sex')?.value) {
      syncAssistedSexPills(derived.sex);
      syncAssistedReproductiveVisibility();
    }
    if (derived.dob) {
      if ($('assisted-dob')) $('assisted-dob').value = derived.dob;
      if ($('assisted-dob-wrap')) $('assisted-dob-wrap').hidden = false;
      return;
    }
    if (derived.centuryCandidates?.length && centuryBox && choices) {
      if ($('assisted-dob-wrap')) $('assisted-dob-wrap').hidden = false;
      text('assisted-ramq-century-text', `${derived.formatted} — Choisissez la date de naissance :`);
      for (const candidate of derived.centuryCandidates) {
        const btn = el('button', 'secondary', candidate);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if ($('assisted-dob')) $('assisted-dob').value = candidate;
          centuryBox.hidden = true;
        });
        choices.append(btn);
      }
      centuryBox.hidden = false;
    }
  };
  const setAssistedIntentPill = (intentVal) => {
    const chosen = intentVal || 'consultation';
    if ($('assisted-intent')) $('assisted-intent').value = chosen;
    for (const pill of document.querySelectorAll('#assisted-intent-pills button[data-assisted-intent]') ?? []) {
      pill.setAttribute('aria-checked', String(pill.dataset.assistedIntent === chosen));
    }
  };
  const assistedAiCategory = (intentVal) => {
    if (['consultation', 'voyage', 'cou', 'vaccination', 'nouveau-dossier'].includes(intentVal)) return intentVal;
    return 'consultation';
  };
  const renderAssistedAiQuestions = () => {
    const wrap = $('assisted-ai-wrap');
    const list = $('assisted-ai-list');
    if (!wrap || !list) return;
    list.replaceChildren();
    if (!assistedAiQuestions.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const q of assistedAiQuestions.slice(0, 6)) {
      const row = el('div', 'assisted-ai-q');
      const label = el('label', '', q.label || q.question || '');
      if (q.group === 'red_flags' || q.redFlagIf) {
        label.append(el('span', 'assisted-ai-redflag', 'Signal d’alarme'));
      }
      row.append(label);
      if (q.type === 'text' || (!q.options?.length && q.type !== 'yesno')) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.maxLength = 300;
        inp.placeholder = q.placeholder || 'Réponse…';
        inp.value = String(assistedAiAnswers[q.id] ?? '');
        inp.addEventListener('input', () => {
          assistedAiAnswers[q.id] = inp.value;
        });
        row.append(inp);
      } else {
        const opts = q.options?.length ? q.options : [
          { value: 'yes', label: 'Oui' },
          { value: 'no', label: 'Non' },
          { value: 'unknown', label: 'Inconnu' },
        ];
        const btns = el('div', 'assisted-ai-btns');
        for (const opt of opts) {
          const btn = el('button', '', opt.label);
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(assistedAiAnswers[q.id] === opt.label || assistedAiAnswers[q.id] === opt.value));
          btn.addEventListener('click', () => {
            assistedAiAnswers[q.id] = opt.label;
            for (const sib of btns.querySelectorAll('button')) {
              sib.setAttribute('aria-pressed', String(sib === btn));
            }
          });
          btns.append(btn);
        }
        row.append(btns);
      }
      list.append(row);
    }
  };
  const cancelAssistedAiQuestions = () => {
    if (assistedAiTimer) {
      globalThis.clearTimeout?.(assistedAiTimer);
      assistedAiTimer = null;
    }
    assistedAiSeq += 1;
  };
  const loadAssistedAiQuestions = async () => {
    const assistedDlg = $('assisted-dialog');
    if (assistedDlg && !assistedDlg.open && !assistedDlg.hasAttribute?.('open')) return;
    if (isAiDisabled()) {
      if ($('assisted-ai-wrap')) $('assisted-ai-wrap').hidden = true;
      text('assisted-ai-status', '');
      return;
    }
    if (typeof fetch !== 'function' && typeof handoffFetch !== 'function') return;
    const motif = ($('assisted-reason')?.value ?? '').trim();
    const intent = $('assisted-intent')?.value || 'consultation';
    const category = assistedAiCategory(intent);
    const seq = ++assistedAiSeq;
    if (!motif && intent === 'consultation') {
      if ($('assisted-ai-wrap')) $('assisted-ai-wrap').hidden = true;
      return;
    }
    const assistedIdentity = {
      firstName: $('assisted-first-name')?.value ?? '',
      lastName: $('assisted-last-name')?.value ?? '',
      phone: $('assisted-phone')?.value ?? '',
      ramq: $('assisted-ramq')?.value ?? '',
      dateOfBirth: $('assisted-dob')?.value ?? '',
      email: $('assisted-email')?.value ?? '',
      address: $('assisted-address')?.value ?? '',
      postalCode: $('assisted-postal')?.value ?? '',
    };
    const scrubbedMotif = scrubClientCaseText(motif, assistedIdentity);
    if ($('assisted-ai-wrap')) $('assisted-ai-wrap').hidden = false;
    text('assisted-ai-status', 'Préparation des questions ciblées sans données personnelles…');
    let res = null;
    const selfHosted = getActiveSelfHostedConfig();
    const localByok = !selfHosted ? getActiveLocalByokConfig() : null;
    const cqlByok = !selfHosted && !localByok ? getActiveCqlByokConfig() : null;
    const reasoningHeaders = getAiReasoningHeaders();
    const qLocale = dashLang() === 'en' ? 'en' : 'fr';
    try {
      if (selfHosted) {
        const result = await runSelfHostedAiJson('questions', { locale: qLocale, category, motif: scrubbedMotif }, { maxTokens: 1536 });
        if (result.ok) {
          const data = result.data && typeof result.data === 'object' ? result.data : {};
          res = { ok: true, questions: Array.isArray(data.questions) ? data.questions : [] };
        } else {
          lastAiFailureMessage = result.message || '';
        }
      } else if (localByok) {
        const result = await runLocalByokJson('questions', { locale: qLocale, category, motif: scrubbedMotif }, { maxTokens: 1536 });
        if (result.ok) {
          const data = result.data && typeof result.data === 'object' ? result.data : {};
          res = { ok: true, questions: Array.isArray(data.questions) ? data.questions : [] };
        } else {
          lastAiFailureMessage = result.message || '';
        }
      } else if (cqlByok) {
        const result = await runCqlByokJson('questions', { locale: qLocale, category, motif: scrubbedMotif }, { maxTokens: 1536 });
        if (result.ok) {
          const data = result.data && typeof result.data === 'object' ? result.data : {};
          res = { ok: true, questions: Array.isArray(data.questions) ? data.questions : [] };
        } else {
          lastAiFailureMessage = result.message || '';
        }
      } else if (isPharmasoinsHostedAiBlocked()) {
        lastAiFailureMessage = hostedAiBlockedMessage();
      } else {
        const safePublicMotif = redactPublicModePii(scrubbedMotif);
        if (typeof fetch === 'function') {
          const resp = await fetchAiWithTimeout('/api/ai/questions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...reasoningHeaders },
            cache: 'no-store',
            body: JSON.stringify({ locale: qLocale, category, motif: safePublicMotif }),
          }, { timeoutMs: AI_CLIENT_TIMEOUT_MS });
          if (resp.ok) res = await resp.json();
          else {
            const errorPayload = await readAiErrorPayload(resp);
            const outage = aiCanadaFailureMessage(resp.status, errorPayload);
            if (outage) lastAiFailureMessage = outage;
          }
        }
        if ((!res || !res.ok) && typeof handoffFetch === 'function') {
          res = await handoffFetch('ai-questions', { locale: 'fr', category, motif: safePublicMotif }, { headers: reasoningHeaders });
        }
      }
    } catch { res = null; }
    if (seq !== assistedAiSeq) return;
    if (res?.ok && Array.isArray(res.questions) && res.questions.length) {
      assistedAiQuestions = res.questions;
      text('assisted-ai-status', res.topicLabel ? `Volet clinique : ${res.topicLabel}` : '');
      renderAssistedAiQuestions();
    } else {
      text('assisted-ai-status', takeAiFailureMessage('Impossible de générer les questions IA pour le moment. Réessayez ou poursuivez la saisie manuellement.'));
    }
  };

  if (typeof attachLiveFormatter === 'function') {
    attachLiveFormatter($('assisted-ramq'), formatLiveRamq, {
      onFormatted: () => {
        markTableauFieldInvalid($('assisted-ramq'), false);
        applyAssistedRamq();
      },
    });
    attachLiveFormatter($('assisted-phone'), formatLivePhone, {
      onFormatted: () => markTableauFieldInvalid($('assisted-phone'), false),
    });
    attachLiveFormatter($('quick-ramq'), formatLiveRamq, {
      onFormatted: () => {
        markTableauFieldInvalid($('quick-ramq'), false);
        markTableauFieldInvalid($('quick-rx'), false);
      },
    });
    attachLiveFormatter($('quick-phone'), formatLivePhone, {
      onFormatted: () => markTableauFieldInvalid($('quick-phone'), false),
    });
    attachLiveFormatter($('followup-edit-ramq'), formatLiveRamq);
    attachLiveFormatter($('followup-edit-phone'), formatLivePhone);
  } else {
    $('assisted-ramq')?.addEventListener('input', applyAssistedRamq);
  }
  $('quick-rx')?.addEventListener('input', () => {
    markTableauFieldInvalid($('quick-rx'), false);
    markTableauFieldInvalid($('quick-ramq'), false);
  });

  attachPlacesAutocomplete({
    input: $('assisted-address'),
    listEl: $('assisted-places-suggestions'),
    mode: 'address',
    langFn: () => dashLang(),
    handoffFetch: () => (!activeVault && typeof handoffFetch === 'function' ? handoffFetch : null),
    onSelect: ({ address }) => {
      if (!address) return;
      if ($('assisted-address')) {
        $('assisted-address').value = [address.street, address.city].filter(Boolean).join(', ');
      }
      if (address.postalCode && $('assisted-postal')) {
        $('assisted-postal').value = address.postalCode;
      }
    },
  });

  $('assisted-open')?.addEventListener('click', () => {
    for (const id of [
      'assisted-first-name', 'assisted-last-name', 'assisted-phone', 'assisted-email',
      'assisted-ramq', 'assisted-dob', 'assisted-postal', 'assisted-address',
      'assisted-height', 'assisted-weight', 'assisted-reason', 'assisted-product',
      'assisted-product-rec', 'assisted-location', 'assisted-quality',
      'assisted-intensity', 'assisted-onset-circumstances', 'assisted-aggravating',
      'assisted-relieving', 'assisted-associated', 'assisted-labs', 'assisted-tried',
      'assisted-other', 'assisted-note',
    ]) {
      if ($(id)) {
        $(id).value = '';
        delete $(id).dataset.unitOverride;
        markTableauFieldInvalid($(id), false);
      }
    }
    markTableauFieldInvalid($('assisted-consent'), false);
    if ($('assisted-missing-alert')) $('assisted-missing-alert').hidden = true;
    refreshBioPreviews();
    for (const id of ['assisted-sex', 'assisted-for-self', 'assisted-course']) {
      if ($(id)) $(id).value = '';
    }
    syncAssistedSexPills('');
    if ($('assisted-ramq-hint')) {
      $('assisted-ramq-hint').textContent = '';
      $('assisted-ramq-hint').hidden = true;
    }
    if ($('assisted-no-ramq')) $('assisted-no-ramq').checked = false;
    if ($('assisted-dob-wrap')) $('assisted-dob-wrap').hidden = true;
    syncAssistedIdentityMode();
    setAssistedIntentPill('consultation');
    assistedAiQuestions = [];
    assistedAiAnswers = {};
    if ($('assisted-ai-wrap')) $('assisted-ai-wrap').hidden = true;
    $('assisted-ai-list')?.replaceChildren?.();
    setUrgentToggle('assisted-urgent-toggle', 'assisted-urgency', 'non-urgent');
    if ($('assisted-consent')) $('assisted-consent').checked = false;
    if ($('assisted-symptoms-details')) $('assisted-symptoms-details').open = false;
    if ($('assisted-extra-id-details')) $('assisted-extra-id-details').open = false;
    if ($('assisted-ramq-century')) $('assisted-ramq-century').hidden = true;
    $('assisted-ramq-century-choices')?.replaceChildren?.();
    for (const item of document.querySelectorAll('#assisted-triage-grid .collecte-item, #assisted-lifestyle-grid .collecte-item')) {
      syncAssistedCollecteItem(item, '');
    }
    syncAssistedReproductiveVisibility();
    syncAssistedProductFollowUp();
    text('assisted-message', '');
    showModal($('assisted-dialog'), true);
    $('assisted-ramq')?.focus?.();
  });
  $('assisted-no-ramq')?.addEventListener('change', syncAssistedIdentityMode);
  $('assisted-sex')?.addEventListener('change', () => {
    syncAssistedSexPills($('assisted-sex')?.value ?? '');
    syncAssistedReproductiveVisibility();
  });
  for (const pill of document.querySelectorAll('#assisted-sex-pills button[data-assisted-sex]') ?? []) {
    pill.addEventListener('click', () => {
      const next = $('assisted-sex')?.value === pill.dataset.assistedSex ? '' : pill.dataset.assistedSex;
      syncAssistedSexPills(next);
      syncAssistedReproductiveVisibility();
    });
  }
  for (const pill of document.querySelectorAll('#assisted-intent-pills button[data-assisted-intent]') ?? []) {
    pill.addEventListener('click', () => {
      setAssistedIntentPill(pill.dataset.assistedIntent);
      if (['cou', 'consultation', 'nouveau-dossier', 'voyage'].includes(pill.dataset.assistedIntent) && $('assisted-symptoms-details')) {
        $('assisted-symptoms-details').open = false;
      }
      void loadAssistedAiQuestions();
    });
  }
  $('assisted-urgent-toggle')?.addEventListener('click', () => {
    const active = $('assisted-urgent-toggle')?.getAttribute('aria-pressed') === 'true';
    setUrgentToggle('assisted-urgent-toggle', 'assisted-urgency', active ? 'non-urgent' : 'urgent');
  });
  $('quick-urgent-toggle')?.addEventListener('click', () => {
    const active = $('quick-urgent-toggle')?.getAttribute('aria-pressed') === 'true';
    setUrgentToggle('quick-urgent-toggle', 'quick-urgency', active ? 'non-urgent' : 'urgent');
  });
  $('assisted-ai-refresh')?.addEventListener('click', () => void loadAssistedAiQuestions());
  $('assisted-reason')?.addEventListener('input', () => {
    markTableauFieldInvalid($('assisted-reason'), false);
    if (assistedAiTimer) globalThis.clearTimeout?.(assistedAiTimer);
    assistedAiTimer = globalThis.setTimeout?.(() => {
      assistedAiTimer = null;
      void loadAssistedAiQuestions();
    }, 450);
  });
  for (const id of ['assisted-first-name', 'assisted-last-name', 'assisted-dob', 'assisted-consent']) {
    $(id)?.addEventListener(id === 'assisted-consent' ? 'change' : 'input', () => markTableauFieldInvalid($(id), false));
  }
  $('assisted-product')?.addEventListener('input', syncAssistedProductFollowUp);
  $('assisted-close')?.addEventListener('click', () => {
    cancelAssistedAiQuestions();
    showModal($('assisted-dialog'), false);
  });
  $('assisted-cancel')?.addEventListener('click', () => {
    cancelAssistedAiQuestions();
    showModal($('assisted-dialog'), false);
  });
  $('assisted-none-all')?.addEventListener('click', () => {
    for (const item of document.querySelectorAll('#assisted-triage-grid .collecte-item, #assisted-lifestyle-grid .collecte-item')) {
      if (item.hidden) continue;
      syncAssistedCollecteItem(item, 'no');
    }
  });
  for (const btn of document.querySelectorAll('#assisted-triage-grid button[data-val], #assisted-lifestyle-grid button[data-val]')) {
    btn.addEventListener('click', () => {
      syncAssistedCollecteItem(btn.closest('.collecte-item'), btn.dataset.val, { focusDetail: btn.dataset.val === 'yes' });
    });
  }
  onClick('assisted-submit', async () => {
    const noRamq = Boolean($('assisted-no-ramq')?.checked);
    const ramqRaw = ($('assisted-ramq')?.value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const firstName = $('assisted-first-name')?.value.trim() ?? '';
    const lastName = $('assisted-last-name')?.value.trim() ?? '';
    const phone = $('assisted-phone')?.value.trim() ?? '';
    const sex = $('assisted-sex')?.value ?? '';
    const dob = ($('assisted-dob')?.value ?? '').trim();
    const reason = $('assisted-reason')?.value.trim() ?? '';

    const invalidNodes = [];
    if (!noRamq && ramqRaw.length < 12) {
      markTableauFieldInvalid($('assisted-ramq'), true);
      invalidNodes.push($('assisted-ramq'));
    } else {
      markTableauFieldInvalid($('assisted-ramq'), false);
    }
    if (noRamq) {
      for (const node of [$('assisted-first-name'), $('assisted-last-name')]) {
        if (!node?.value?.trim()) { markTableauFieldInvalid(node, true); invalidNodes.push(node); }
        else markTableauFieldInvalid(node, false);
      }
      if (!validIsoDate(dob)) {
        markTableauFieldInvalid($('assisted-dob'), true);
        invalidNodes.push($('assisted-dob'));
      } else {
        markTableauFieldInvalid($('assisted-dob'), false);
      }
    } else if (dob && !validIsoDate(dob)) {
      markTableauFieldInvalid($('assisted-dob'), true);
      invalidNodes.push($('assisted-dob'));
    } else {
      markTableauFieldInvalid($('assisted-dob'), false);
    }
    if (!phone || phone.replace(/\D/g, '').length < 7) {
      markTableauFieldInvalid($('assisted-phone'), true);
      invalidNodes.push($('assisted-phone'));
    } else {
      markTableauFieldInvalid($('assisted-phone'), false);
    }
    if (!reason) {
      markTableauFieldInvalid($('assisted-reason'), true);
      invalidNodes.push($('assisted-reason'));
    } else {
      markTableauFieldInvalid($('assisted-reason'), false);
    }
    if (!$('assisted-consent')?.checked) {
      markTableauFieldInvalid($('assisted-consent'), true);
      invalidNodes.push($('assisted-consent'));
    } else {
      markTableauFieldInvalid($('assisted-consent'), false);
    }

    const alertBox = $('assisted-missing-alert');
    if (invalidNodes.length) {
      if (alertBox) {
        alertBox.textContent = `Veuillez compléter les ${invalidNodes.length} champ(s) obligatoire(s) en rouge.`;
        alertBox.hidden = false;
      }
      invalidNodes[0]?.focus?.();
      return text('assisted-message', 'Veuillez compléter les champs obligatoires surlignés en rouge.');
    }
    if (alertBox) alertBox.hidden = true;

    const pregnant = assistedValOf('pregnant');
    const dueDate = ($('assisted-due-date')?.value ?? '').trim();
    if (pregnant === 'yes' && dueDate && !validIsoDate(dueDate)) {
      markTableauFieldInvalid($('assisted-due-date'), true);
      return text('assisted-message', 'Date d’accouchement prévue invalide (AAAA-MM-JJ).');
    }

    const answers = {};
    for (const [id, key] of [
      ['assisted-for-self', 'forSelf'],
      ['assisted-product', 'product'],
      ['assisted-product-rec', 'productRecommendedBy'],
      ['assisted-course', 'course'],
      ['assisted-location', 'location'],
      ['assisted-quality', 'quality'],
      ['assisted-onset-circumstances', 'onsetCircumstances'],
      ['assisted-aggravating', 'aggravating'],
      ['assisted-relieving', 'relieving'],
      ['assisted-associated', 'associated'],
      ['assisted-labs', 'labs'],
      ['assisted-tried', 'tried'],
      ['assisted-other', 'other'],
      ['assisted-smoking-amount', 'smokingAmount'],
      ['assisted-alcohol-per-week', 'alcoholPerWeek'],
      ['assisted-other-pharmacy-details', 'otherPharmacyDetails'],
      ['assisted-meds-changed-details', 'medsChangedDetails'],
      ['assisted-otc-natural-details', 'otcNaturalDetails'],
    ]) {
      const value = $(id)?.value?.trim();
      if (value) answers[key] = value;
    }
    const intensityRaw = ($('assisted-intensity')?.value ?? '').trim();
    if (intensityRaw !== '') {
      const intensity = Number(intensityRaw);
      if (Number.isInteger(intensity) && intensity >= 0 && intensity <= 10) answers.intensity = intensity;
    }
    for (const key of ['alreadyConsulted', 'familyDoctorAware', 'smoking', 'alcohol', 'otherPharmacy', 'medsChanged', 'otcNatural']) {
      const value = assistedValOf(key);
      if (value) answers[key] = value;
    }
    const dynamicQa = assistedAiQuestions
      .map((q) => ({
        id: q.id,
        question: q.label || q.question,
        answer: assistedAiAnswers[q.id] ?? '',
        isRedFlag: q.group === 'red_flags' || Boolean(q.redFlagIf),
      }))
      .filter((item) => item.question && item.answer);
    if (dynamicQa.length) answers.dynamicQa = dynamicQa;

    const allergyState = assistedValOf('allergies');
    const allergyDetail = $('assisted-allergies-detail')?.value.trim() ?? '';
    const allergies = allergyState === 'no' ? 'Aucune allergie connue'
      : allergyState === 'yes' ? (allergyDetail || 'Allergie(s) à préciser') : undefined;
    const intoleranceState = assistedValOf('intolerances');
    const intoleranceDetail = $('assisted-intolerances-detail')?.value.trim() ?? '';
    const intolerances = intoleranceState === 'no' ? 'Aucune intolérance connue'
      : intoleranceState === 'yes' ? (intoleranceDetail || 'Intolérance(s) à préciser') : undefined;

    const assistedIntent = $('assisted-intent')?.value || 'consultation';
    answers.category = assistedAiCategory(assistedIntent);
    cancelAssistedAiQuestions();
    const reply = await api('pharmacy-case-create', {
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      phone,
      ...(sex ? { sex } : {}),
      ...(validIsoDate(dob) ? { dateOfBirth: dob } : {}),
      reason,
      email: $('assisted-email')?.value.trim() || undefined,
      ramq: (!noRamq && ramqRaw) ? ramqRaw : undefined,
      address: $('assisted-address')?.value.trim() || undefined,
      postalCode: $('assisted-postal')?.value.trim() || undefined,
      heightCm: bioHeightCm('assisted-height') ?? undefined,
      weightKg: bioWeightKg('assisted-weight') ?? undefined,
      intent: assistedIntent,
      approach: 'assisted',
      urgency: $('assisted-urgency')?.value === 'urgent' ? 'urgent' : 'non-urgent',
      allergies,
      intolerances,
      pregnant,
      dueDate: pregnant === 'yes' && dueDate ? dueDate : undefined,
      breastfeeding: assistedValOf('breastfeeding'),
      answers,
      note: $('assisted-note')?.value.trim() || undefined,
    });
    if (!reply?.ok) return text('assisted-message', 'Enregistrement impossible.');
    showModal($('assisted-dialog'), false);
    await refreshAll();
    panel('cases');
    await openCase(reply.id);
    result('Consultation enregistrée dans Consultations.', true);
  });

  // Nouveau suivi (sidebar)
  const resetQuickFollowUpForm = () => {
    for (const id of ['quick-ramq', 'quick-rx', 'quick-patient-name', 'quick-phone', 'quick-notes', 'quick-ai-note']) {
      if ($(id)) $(id).value = '';
    }
    for (const id of ['quick-ramq', 'quick-rx', 'quick-patient-name', 'quick-phone', 'quick-date']) {
      markTableauFieldInvalid($(id), false);
    }
    setUrgentToggle('quick-urgent-toggle', 'quick-urgency', 'non-urgent');
    renderQuickAiItems([]);
    selectedSlotStartsAt = 0;
  };
  $('quick-date')?.addEventListener('change', () => {
    const val = ($('quick-date').value ?? '').trim();
    markTableauFieldInvalid($('quick-date'), false);
    if (val && !validIsoDate(val)) return;
    selectedSlotStartsAt = 0;
    populateSlotSelect('quick-time', val || selectedDay, 0);
  });
  $('quick-ai-fill-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    const btn = $('quick-ai-fill-btn');
    const noteText = $('quick-ai-note')?.value.trim() ?? '';
    if (!noteText) {
      return text('quick-message', en ? 'Describe the desired follow-up for AI.' : 'Décrivez le suivi souhaité pour l’IA.');
    }
    if (btn) btn.disabled = true;
    text('quick-message', en ? 'Generating follow-up…' : 'Génération du suivi…');
    try {
      const items = await requestQuickAiFollowUpPlan(noteText);
      if (!items.length) {
        return text('quick-message', en ? 'No follow-up generated — clarify your request.' : 'Aucun suivi généré — précisez la demande.');
      }
      renderQuickAiItems(items);
      const first = items[0];
      if ($('quick-date')) $('quick-date').value = addIsoDays(dayKey(new Date()), first.firstDueInDays || 0);
      if ($('quick-notes') && first.note) $('quick-notes').value = first.note;
      if (quickIdentityReady()) {
        const saved = await createQuickFollowUpItems(items);
        if (!saved) return text('quick-message', en ? 'Unable to schedule follow-up.' : 'Planification impossible.');
        pendingQuickAiItems = [];
        resetQuickFollowUpForm();
        await refreshAll();
        text('quick-message', en ? 'Follow-up(s) generated and scheduled.' : 'Suivi(s) généré(s) et planifié(s) dans l’horaire.');
      } else {
        pendingQuickAiItems = items;
        ($('quick-rx') ?? $('quick-ramq'))?.focus?.();
        text('quick-message', en
          ? 'AI follow-up ready — enter an Rx # or RAMQ then click Schedule follow-up.'
          : 'Suivi généré par l’IA — entrez un numéro Rx # ou une RAMQ puis cliquez sur Planifier.');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  onClick('quick-save', async () => {
    const en = isDashEn();
    const { firstName, lastName, phone, ramq, rxNumber } = quickFollowUpIdentity();
    if (!quickIdentityReady()) {
      const missingLastOnly = Boolean(firstName && !lastName && ramq.length < 4 && !rxNumber);
      markTableauFieldInvalid($('quick-ramq'), !missingLastOnly);
      markTableauFieldInvalid($('quick-rx'), !missingLastOnly);
      markTableauFieldInvalid($('quick-patient-name'), missingLastOnly);
      markTableauFieldInvalid($('quick-phone'), Boolean(firstName && lastName) && !phone);
      if (missingLastOnly) {
        $('quick-patient-name')?.focus?.();
        return text('quick-message', en ? 'Enter first and last name (or an Rx # / RAMQ).' : 'Entrez le prénom et le nom (ou un numéro Rx # / RAMQ).');
      }
      ($('quick-rx') ?? $('quick-ramq'))?.focus?.();
      return text('quick-message', en ? 'Enter an Rx # or RAMQ (or full name + phone).' : 'Entrez un numéro Rx # ou une RAMQ (ou nom complet + téléphone).');
    }
    for (const id of ['quick-ramq', 'quick-rx', 'quick-patient-name', 'quick-phone']) {
      markTableauFieldInvalid($(id), false);
    }
    if (pendingQuickAiItems.length) {
      const items = pendingQuickAiItems.slice();
      const saved = await createQuickFollowUpItems(items);
      if (!saved) return text('quick-message', en ? 'Unable to schedule follow-up.' : 'Planification impossible.');
      pendingQuickAiItems = [];
      resetQuickFollowUpForm();
      await refreshAll();
      text('quick-message', en ? `Follow-up(s) scheduled — ${items.length} AI item(s).` : `Suivi(s) planifié(s) — ${items.length} item(s) IA.`);
      return;
    }
    const day = $('quick-date')?.value || selectedDay;
    if (!validIsoDate(day)) {
      markTableauFieldInvalid($('quick-date'), true);
      $('quick-date')?.focus?.();
      return text('quick-message', en ? 'Invalid date (YYYY-MM-DD).' : 'Date invalide (AAAA-MM-JJ).');
    }
    markTableauFieldInvalid($('quick-date'), false);
    const rawTime = $('quick-time')?.value;
    const reply = await api('pharmacy-followup-create', {
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(phone ? { phone } : {}),
      ...(ramq ? { ramq } : {}),
      rxNumber: $('quick-rx')?.value.trim() || undefined,
      actType: $('quick-act-type')?.value || 'suivi-clinique',
      urgency: $('quick-urgency')?.value === 'urgent' ? 'urgent' : 'non-urgent',
      firstDueOn: day,
      intervalDays: 14,
      plannedCount: 1,
      note: $('quick-notes')?.value.trim() || undefined,
      appointmentAt: rawTime ? Number(rawTime) : null,
    });
    if (!reply?.ok) return text('quick-message', en ? 'Unable to schedule follow-up.' : 'Planification impossible.');
    resetQuickFollowUpForm();
    selectedDay = day;
    const [sy, sm] = day.split('-').map(Number);
    if (sy && sm) monthCursor = new Date(sy, sm - 1, 1);
    if ($('staff-date')) $('staff-date').value = day;
    if (scheduleViewMode !== 'list') setQuickDrawerOpen(false);
    await refreshAll();
    text('quick-message', en ? 'Follow-up(s) scheduled.' : 'Suivi(s) planifié(s).');
    if (scheduleViewMode !== 'list') result(en ? 'Follow-up scheduled.' : 'Suivi planifié.', true);
  });

  const resetSuivisImportUi = () => {
    pendingSuivisImport = null;
    if ($('suivis-import-confirm')) $('suivis-import-confirm').hidden = true;
    const sum = $('suivis-import-summary');
    if (sum) {
      sum.hidden = true;
      sum.textContent = '';
      delete sum.dataset.state;
    }
  };
  $('suivis-import-file')?.addEventListener('change', resetSuivisImportUi);
  $('suivis-import-pending-only')?.addEventListener('change', resetSuivisImportUi);
  onClick('suivis-import-preview', async () => {
    if (!activeVault) return;
    const file = $('suivis-import-file')?.files?.[0];
    const sum = $('suivis-import-summary');
    if (!file) {
      if (sum) {
        sum.dataset.state = 'error';
        sum.textContent = 'Sélectionnez un fichier JSON ou CSV exporté depuis Réclamacie.';
        sum.hidden = false;
      }
      return;
    }
    const fileText = await file.text();
    const pendingOnly = Boolean($('suivis-import-pending-only')?.checked);
    const reply = await api('pharmacy-followups-import-legacy', {
      text: fileText,
      fileName: file.name,
      pendingOnly,
      preview: true,
    });
    if (!reply?.ok) {
      pendingSuivisImport = null;
      if ($('suivis-import-confirm')) $('suivis-import-confirm').hidden = true;
      if (sum) {
        sum.dataset.state = 'error';
        sum.textContent = reply?.message || 'Impossible de lire ce fichier de suivis cliniques.';
        sum.hidden = false;
      }
      return;
    }
    const parts = [
      `${reply.sourceEntries} dossier(s) lu(s)`,
      `${reply.toImport} suivi(s) à importer (${reply.pendingToImport} en attente, ${reply.completedToImport} complété(s))`,
    ];
    if (reply.missingRamqPending > 0) parts.push(`${reply.missingRamqPending} en attente sans RAMQ (identifiés par Rx)`);
    if (reply.duplicateCount > 0) parts.push(`${reply.duplicateCount} doublon(s) ignoré(s)`);
    if (reply.filteredCompleted > 0) parts.push(`${reply.filteredCompleted} complété(s) filtré(s)`);
    if (reply.skippedInvalid > 0) parts.push(`${reply.skippedInvalid} entrée(s) vide(s) ignorée(s)`);
    if (sum) {
      sum.dataset.state = reply.toImport > 0 ? 'ready' : 'error';
      sum.textContent = reply.toImport > 0
        ? parts.join(' · ')
        : `Aucun nouveau suivi à importer (${parts.join(' · ')}).`;
      sum.hidden = false;
    }
    if (reply.toImport > 0) {
      pendingSuivisImport = { text: fileText, fileName: file.name, pendingOnly };
      if ($('suivis-import-confirm')) $('suivis-import-confirm').hidden = false;
    } else {
      pendingSuivisImport = null;
      if ($('suivis-import-confirm')) $('suivis-import-confirm').hidden = true;
    }
  });
  onClick('suivis-import-confirm', async () => {
    if (!activeVault || !pendingSuivisImport) return;
    await runAutoBackup({ reason: 'pre-import-suivis', writeFolder: false, writeCheckpoint: true, interactive: false }).catch(() => null);
    const reply = await api('pharmacy-followups-import-legacy', { ...pendingSuivisImport, confirm: true });
    if (!reply?.ok) {
      const errMsg = reply?.message || 'Impossible d’importer les suivis.';
      const sum = $('suivis-import-summary');
      if (sum) {
        sum.dataset.state = 'error';
        sum.textContent = errMsg;
        sum.hidden = false;
      }
      return text('vault-settings-message', errMsg);
    }
    resetSuivisImportUi();
    if ($('suivis-import-file')) $('suivis-import-file').value = '';
    await refreshAll();
    const summaryMsg = `Import terminé : ${reply.imported} suivi(s) ajouté(s) (${reply.pendingImported} en attente, ${reply.completedImported} complété(s), ${reply.duplicateCount} doublon(s) ignoré(s)).`;
    const sum = $('suivis-import-summary');
    if (sum) {
      sum.dataset.state = 'ready';
      sum.textContent = summaryMsg;
      sum.hidden = false;
    }
    text('vault-settings-message', summaryMsg);
    result(summaryMsg, true);
  });

  const closeFollowUpEditDialog = () => {
    editingFollowUpId = '';
    showModal($('followup-edit-dialog'), false);
  };
  onClick('followup-edit-close', closeFollowUpEditDialog);
  onClick('followup-edit-close-btn', closeFollowUpEditDialog);
  onClick('followup-edit-plus7', () => {
    const dueInput = $('followup-edit-due');
    if (!dueInput) return;
    const base = validIsoDate(dueInput.value.trim()) ? dueInput.value.trim() : dayKey(new Date());
    dueInput.value = addIsoDays(base, 7);
    markTableauFieldInvalid(dueInput, false);
  });
  onClick('followup-edit-save', async () => {
    if (!editingFollowUpId) return;
    const dueOn = ($('followup-edit-due')?.value ?? '').trim();
    if (!validIsoDate(dueOn)) {
      markTableauFieldInvalid($('followup-edit-due'), true);
      $('followup-edit-due')?.focus?.();
      return text('followup-edit-message', 'Date d’échéance invalide (AAAA-MM-JJ).');
    }
    markTableauFieldInvalid($('followup-edit-due'), false);
    const ramq = ($('followup-edit-ramq')?.value ?? '').replace(/\s+/g, '').toUpperCase();
    const firstName = ($('followup-edit-first-name')?.value ?? '').trim();
    const lastName = ($('followup-edit-last-name')?.value ?? '').trim();
    const phone = ($('followup-edit-phone')?.value ?? '').trim();
    const rxNumber = ($('followup-edit-rx')?.value ?? '').trim();
    const rxRef = ($('followup-edit-rx-ref')?.value ?? '').trim();
    if (ramq.length < 4 && !rxNumber && !rxRef && !(firstName && lastName && phone)) {
      return text('followup-edit-message', 'Indiquez au moins une RAMQ, un Rx #, un Rx Réf # ou l’identité complète.');
    }
    const applyIdentityToSeries = Boolean(
      !$('followup-edit-series-row')?.hidden && $('followup-edit-apply-series')?.checked,
    );
    const reply = await api('pharmacy-followup-update', {
      id: editingFollowUpId,
      ramq,
      firstName,
      lastName,
      phone,
      rxNumber,
      rxRef,
      dueOn,
      urgency: $('followup-edit-urgency')?.value || 'non-urgent',
      actType: $('followup-edit-act')?.value || 'suivi-clinique',
      initials: ($('followup-edit-initials')?.value ?? '').trim(),
      note: ($('followup-edit-note')?.value ?? '').trim(),
      applyIdentityToSeries,
    });
    if (!reply?.ok) return text('followup-edit-message', 'Enregistrement impossible.');
    const siblings = Number(reply.updatedSiblings ?? 0);
    closeFollowUpEditDialog();
    await refreshAll();
    result(siblings > 0
      ? `Suivi mis à jour (identité appliquée à ${siblings} autre(s) suivi(s) en attente).`
      : 'Suivi mis à jour.', true);
  });
  onClick('followup-edit-complete', async () => {
    if (!editingFollowUpId) return;
    const reply = await api('pharmacy-followup-update', { id: editingFollowUpId, status: 'completed' });
    if (!reply?.ok) return text('followup-edit-message', 'Action impossible.');
    closeFollowUpEditDialog();
    await refreshAll();
    result('Suivi complété.', true);
  });
  onClick('followup-edit-reopen', async () => {
    if (!editingFollowUpId) return;
    const reply = await api('pharmacy-followup-update', { id: editingFollowUpId, status: 'pending' });
    if (!reply?.ok) return text('followup-edit-message', 'Action impossible.');
    closeFollowUpEditDialog();
    await refreshAll();
    result(isDashEn() ? 'Follow-up reopened.' : 'Suivi rouvert (en attente).', true);
  });
  onClick('followup-edit-cancel-fu', async () => {
    if (!editingFollowUpId) return;
    const reply = await api('pharmacy-followup-update', { id: editingFollowUpId, status: 'cancelled' });
    if (!reply?.ok) return text('followup-edit-message', 'Action impossible.');
    closeFollowUpEditDialog();
    await refreshAll();
    result('Suivi annulé.', true);
  });

  const closeFollowUpActionDialog = () => {
    actingFollowUpId = '';
    const attachedHost = $('followup-attached-docs');
    if (attachedHost) {
      attachedHost.replaceChildren();
      attachedHost.hidden = true;
    }
    showModal($('followup-action-dialog'), false);
  };
  onClick('followup-act-close', closeFollowUpActionDialog);
  onClick('followup-act-close-btn', closeFollowUpActionDialog);
  for (const btn of document.querySelectorAll?.('#followup-act-outcomes button[data-outcome]') ?? []) {
    btn.addEventListener('click', () => setFollowUpActionOutcome(btn.dataset.outcome));
  }
  $('followup-act-add-next')?.addEventListener('change', () => {
    if ($('followup-act-next-box')) $('followup-act-next-box').hidden = !$('followup-act-add-next')?.checked;
    syncFollowUpSaveButtonLabel();
  });
  for (const btn of document.querySelectorAll?.('#followup-act-next-box button[data-delay-days]') ?? []) {
    btn.addEventListener('click', () => {
      const days = Math.max(1, Number(btn.dataset.delayDays) || 7);
      if ($('followup-act-next-due')) {
        $('followup-act-next-due').value = addIsoDays(dayKey(new Date()), days);
        markTableauFieldInvalid($('followup-act-next-due'), false);
      }
    });
  }
  onClick('followup-act-soap-tpl', () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    const noteArea = $('followup-act-note');
    if (!noteArea) return;
    const actLabel = ACT_LABELS[fu?.actType] ?? fu?.actType ?? 'Suivi clinique';
    const snippet = [
      `S — Évolution patient (${actLabel}${fu?.rxNumber ? ` · Rx ${fu.rxNumber}` : ''}) : `,
      'O — Paramètres / observance vérifiés (DSQ) : ',
      'A — Évaluation clinique : ',
      'P — Intervention / conseils et prochain suivi : ',
    ].join('\n');
    noteArea.value = noteArea.value.trim() ? `${noteArea.value.trim()}\n\n${snippet}` : snippet;
    noteArea.focus?.();
  });
  onClick('followup-act-ai-soap-btn', () => { void generateFollowUpSoapWithAi(); });
  onClick('followup-act-copy-erp', () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    const noteText = ($('followup-act-note')?.value ?? '').trim() || ($('followup-act-raw-notes')?.value ?? '').trim();
    const erp = buildFollowUpErpNote(
      fu,
      actingFollowUpOutcome,
      noteText,
      ($('followup-act-initials')?.value ?? '').trim().toUpperCase(),
    );
    void copyText(erp, 'followup-act-message', isDashEn() ? 'Note copied (no identifiers).' : 'Note copiée (sans identifiants).');
  });
  const openFollowUpClinicalDoc = async (initialTab) => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    const ctrl = await ensureClinicalDocsMounted();
    if (!ctrl) return;
    const ctx = await buildClinicalDocContextForRecord('followup', fu.id);
    ctrl.open(ctx, { initialTab, singleMode: true });
  };
  onClick('followup-act-doctor-btn', () => { void openFollowUpClinicalDoc('doctor'); });
  onClick('followup-act-lab-btn', () => { void openFollowUpClinicalDoc('lab'); });
  onClick('followup-act-plan-btn', () => { void openFollowUpClinicalDoc('patient'); });
  onClick('followup-act-ping-btn', async () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    const label = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim()
      || (fu.rxNumber ? `Rx ${fu.rxNumber}` : 'Suivi clinique');
    await pingTeamForRecord({
      kind: 'followup',
      recordId: fu.id,
      caseId: fu.caseId || '',
      label,
      meta: [ACT_LABELS[fu.actType] ?? fu.actType, fu.dueOn].filter(Boolean).join(' · '),
    });
  });
  onClick('followup-act-agenda-btn', async () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    const label = `${fu.patientFirstName ?? ''} ${fu.patientLastName ?? ''}`.trim()
      || (fu.rxNumber ? `Rx ${fu.rxNumber}` : 'Suivi clinique');
    await pingTeamForRecord({
      kind: 'followup',
      recordId: fu.id,
      caseId: fu.caseId || '',
      label,
      meta: [ACT_LABELS[fu.actType] ?? fu.actType, fu.dueOn].filter(Boolean).join(' · '),
    }, { dueDate: dayKey(new Date()) });
  });
  onClick('followup-act-open-case', async () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    await promoteFollowUpToConsultation(fu);
  });

  const submitFollowUpAction = async ({ nextStatus = null } = {}) => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    const interventionNote = ($('followup-act-note')?.value ?? '').trim() || ($('followup-act-raw-notes')?.value ?? '').trim();
    const initials = ($('followup-act-initials')?.value ?? '').trim().toUpperCase();
    const addNext = Boolean($('followup-act-add-next')?.checked);
    let nextDue = '';
    if (addNext) {
      nextDue = ($('followup-act-next-due')?.value ?? '').trim();
      if (!validIsoDate(nextDue)) {
        markTableauFieldInvalid($('followup-act-next-due'), true);
        $('followup-act-next-due')?.focus?.();
        return text('followup-act-message', 'Prochaine échéance invalide (AAAA-MM-JJ).');
      }
      markTableauFieldInvalid($('followup-act-next-due'), false);
    }
    const patch = {
      id: fu.id,
      outcome: actingFollowUpOutcome,
      interventionNote,
      ...(initials ? { initials } : {}),
      ...(nextStatus ? { status: nextStatus } : {}),
    };
    const reply = await api('pharmacy-followup-update', patch);
    if (!reply?.ok) return text('followup-act-message', 'Enregistrement impossible.');

    let createdNext = 0;
    if (addNext) {
      const plannedCount = Math.min(6, Math.max(1, Number($('followup-act-next-count')?.value) || 1));
      const intervalDays = Math.min(365, Math.max(1, Number($('followup-act-next-interval')?.value) || 14));
      const nextNote = ($('followup-act-next-note')?.value ?? '').trim() || fu.note || undefined;
      const nextPayload = {
        ...(fu.patientFirstName ? { firstName: fu.patientFirstName } : {}),
        ...(fu.patientLastName ? { lastName: fu.patientLastName } : {}),
        ...(fu.patientPhone ? { phone: fu.patientPhone } : {}),
        ...(fu.patientRamq ? { ramq: fu.patientRamq } : {}),
        ...(fu.rxNumber
          ? { rxNumber: fu.rxNumber }
          : (!fu.patientRamq && !(fu.patientFirstName && fu.patientLastName && fu.patientPhone) && fu.rxRef
              ? { rxNumber: fu.rxRef }
              : {})),
        ...(fu.rxRef ? { rxRef: fu.rxRef } : {}),
        ...(fu.caseId ? { caseId: fu.caseId } : {}),
        actType: $('followup-act-next-act')?.value || fu.actType || 'suivi-clinique',
        urgency: URGENCY_LABELS[$('followup-act-next-urgency')?.value] ? $('followup-act-next-urgency').value : 'non-urgent',
        firstDueOn: nextDue,
        plannedCount,
        intervalDays,
        ...(initials ? { initials } : {}),
        ...(nextNote ? { note: nextNote } : {}),
      };
      const createReply = await api('pharmacy-followup-create', nextPayload);
      if (!createReply?.ok) {
        await refreshAll();
        return text('followup-act-message', 'Suivi enregistré, mais la planification suivante a échoué (identifiant requis).');
      }
      createdNext = Array.isArray(createReply.followUps) ? createReply.followUps.length : plannedCount;
    }

    closeFollowUpActionDialog();
    await refreshAll();
    const baseMsg = nextStatus === 'completed' ? 'Suivi documenté et complété.' : 'Intervention enregistrée.';
    result(createdNext > 0 ? `${baseMsg} (+${createdNext} suivi(s) planifié(s)).` : baseMsg, true);
  };
  onClick('followup-act-save', () => submitFollowUpAction());
  onClick('followup-act-complete', () => submitFollowUpAction({ nextStatus: 'completed' }));
  onClick('followup-act-reopen', async () => {
    if (!actingFollowUpId) return;
    const reply = await api('pharmacy-followup-update', { id: actingFollowUpId, status: 'pending' });
    if (!reply?.ok) return text('followup-act-message', 'Action impossible.');
    closeFollowUpActionDialog();
    await refreshAll();
    result(isDashEn() ? 'Follow-up reopened.' : 'Suivi rouvert (en attente).', true);
  });
  onClick('followup-act-postpone', async () => {
    const fu = allFollowUps.find((item) => item.id === actingFollowUpId);
    if (!fu) return;
    const base = validIsoDate(fu.dueOn) ? fu.dueOn : dayKey(new Date());
    const nextDue = addIsoDays(base, 7);
    const interventionNote = ($('followup-act-note')?.value ?? '').trim() || ($('followup-act-raw-notes')?.value ?? '').trim();
    const reply = await api('pharmacy-followup-update', {
      id: fu.id,
      dueOn: nextDue,
      outcome: actingFollowUpOutcome,
      interventionNote,
    });
    if (!reply?.ok) return text('followup-act-message', 'Report impossible.');
    closeFollowUpActionDialog();
    await refreshAll();
    result(`Suivi reporté au ${nextDue}.`, true);
  });
  onClick('followup-act-cancel', async () => {
    if (!actingFollowUpId) return;
    const reply = await api('pharmacy-followup-update', {
      id: actingFollowUpId,
      status: 'cancelled',
      outcome: actingFollowUpOutcome,
      interventionNote: ($('followup-act-note')?.value ?? '').trim(),
    });
    if (!reply?.ok) return text('followup-act-message', 'Action impossible.');
    closeFollowUpActionDialog();
    await refreshAll();
    result('Suivi annulé.', true);
  });

  // Claim panel (relay ref + offline PIN QR + vault QR + USB barcode wedge + camera scanner)
  const handleClaimRefEnter = (rawValue) => {
    const clean = extractClaimRefInput(rawValue);
    if (!clean) {
      if (String(rawValue ?? '').trim()) text('claim-status', 'Format de code QR invalide.');
      return;
    }
    if ($('claim-ref')) $('claim-ref').value = clean;
    updateClaimPinVisibility();
    if (clean.startsWith('PSQ1:')) {
      if ($('claim-pin')?.value.trim()) {
        if ($('claim-terms')?.checked) {
          $('claim-confirm')?.click?.();
        } else {
          $('claim-terms')?.focus?.({ preventScroll: true });
          text('claim-status', 'Code QR reconnu. Cochez les conditions puis confirmez.');
        }
      } else {
        $('claim-pin')?.focus?.({ preventScroll: true });
        text('claim-status', 'Code QR reconnu. Entrez le code d’accès du patient puis appuyez sur Entrée.');
      }
      return;
    }
    if ($('claim-terms')?.checked) {
      $('claim-confirm')?.click?.();
    } else {
      $('claim-terms')?.focus?.({ preventScroll: true });
      text('claim-status', 'Code QR reconnu. Cochez les conditions puis confirmez.');
    }
  };
  $('claim-ref')?.addEventListener('input', updateClaimPinVisibility);
  $('claim-ref')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault?.();
    handleClaimRefEnter($('claim-ref')?.value ?? '');
  });
  $('claim-pin')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault?.();
    $('claim-confirm')?.click?.();
  });
  let wedgeBuffer = '';
  let wedgeLastAt = 0;
  const isWedgeTargetBlocked = (target) => {
    const active = target || document.activeElement;
    const tag = String(active?.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) return true;
    for (const dlg of document.querySelectorAll?.('dialog[open]') ?? []) {
      if (dlg.id !== 'claim-dialog') return true;
    }
    return false;
  };
  document.addEventListener?.('keydown', (event) => {
    const dash = $('dashboard');
    if (!dash || dash.hidden) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isWedgeTargetBlocked(event.target)) {
      wedgeBuffer = '';
      return;
    }
    const now = Date.now();
    if (now - wedgeLastAt > 250) wedgeBuffer = '';
    wedgeLastAt = now;
    if (event.key === 'Enter' || event.key === 'Tab') {
      const captured = wedgeBuffer.trim();
      wedgeBuffer = '';
      if (captured.length < 24) return;
      const extracted = extractClaimRefInput(captured);
      if (!extracted) return;
      event.preventDefault?.();
      openClaimView({ focus: extracted.startsWith('PSQ1:') ? 'pin' : 'confirm' });
      if ($('claim-ref')) $('claim-ref').value = extracted;
      updateClaimPinVisibility();
      if (extracted.startsWith('PSQ1:') && $('claim-pin')) $('claim-pin').value = '';
      handleClaimRefEnter(extracted);
      return;
    }
    if (typeof event.key === 'string' && event.key.length === 1) {
      if (wedgeBuffer.length < 4096) wedgeBuffer += event.key;
    }
  });
  $('claim-close')?.addEventListener('click', () => {
    showModal($('claim-dialog'), false);
    stopClaimScanner();
  });
  $('claim-dialog')?.addEventListener('close', stopClaimScanner);
  if (typeof globalThis.BarcodeDetector === 'function' && globalThis.navigator?.mediaDevices?.getUserMedia && $('claim-scan-btn')) {
    $('claim-scan-btn').hidden = false;
    $('claim-scan-btn').addEventListener('click', async () => {
      stopClaimScanner();
      text('claim-status', '');
      try {
        scanStream = await globalThis.navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const video = $('claim-scanner-video');
        if (video) video.srcObject = scanStream;
        if ($('claim-scanner-box')) $('claim-scanner-box').hidden = false;
        const detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] });
        scanActive = true;
        const tick = async () => {
          if (!scanActive || !video) return;
          try {
            if (video.readyState >= 2) {
              const found = await detector.detect(video);
              const raw = found?.[0]?.rawValue?.trim();
              if (raw) {
                if ($('claim-ref')) $('claim-ref').value = raw;
                updateClaimPinVisibility();
                stopClaimScanner();
                text('claim-status', 'Code QR lu. Vérifiez le code d’accès si requis puis confirmez.');
                return;
              }
            }
          } catch { /* ignore transient frame read errors */ }
          if (scanActive) globalThis.setTimeout?.(tick, 250);
        };
        globalThis.setTimeout?.(tick, 250);
      } catch {
        stopClaimScanner();
        text('claim-status', 'Impossible d’accéder à la caméra.');
      }
    });
    $('claim-scan-stop')?.addEventListener('click', stopClaimScanner);
  }

  onClick('claim-confirm', async () => {
    if (!terms?.ok) return result('Conditions indisponibles.');
    if (!$('claim-terms')?.checked) return result('Acceptez les conditions de participation.');
    if (!terms.accepted && !await saveSettings(true, terms.callbacks)) return result('Conditions indisponibles.');
    const rawRef = $('claim-ref')?.value.trim() ?? '';
    const ref = extractClaimRefInput(rawRef) || rawRef;
    const pin = $('claim-pin')?.value.trim() ?? '';
    const reply = await api('pharmacy-claim', { ref, ...(pin ? { pin } : {}), confirm: true });
    if (reply?.ok !== true) {
      const code = reply?.code;
      const customMsg = {
        'pin-required': 'Entrez le code d’accès du patient fourni avec le code QR hors ligne.',
        'pin-qr-decrypt-failed': 'Code d’accès invalide ou code QR corrompu.',
        'vault-qr-wrong-pharmacy': 'Ce code QR est destiné à une autre pharmacie.',
        'qr-format-invalid': 'Format de code QR invalide.',
        'pin-qr-expired': 'Ce code QR a expiré (validité 7 jours). Demandez au patient de préparer une nouvelle demande.',
        'vault-qr-expired': 'Ce code QR a expiré (validité 7 jours). Demandez au patient de préparer une nouvelle demande.',
      }[code];
      if (customMsg) {
        text('claim-status', customMsg);
        return result(customMsg, true);
      }
      const unavailable = ['intake-unavailable', 'relay-unavailable', 'relay-binding-missing'].includes(code);
      const refused = reply?.ok === false && typeof code === 'string' && !unavailable;
      const msg = refused ? 'Cette demande ne peut pas être ajoutée.' : 'Impossible de confirmer l’ajout. Réessayez.';
      text('claim-status', msg);
      return result(msg);
    }
    if ($('claim-ref')) $('claim-ref').value = '';
    if ($('claim-pin')) $('claim-pin').value = '';
    updateClaimPinVisibility();
    text('claim-status', '');
    stopClaimScanner();
    showModal($('claim-dialog'), false);
    history.replaceState(null, '', location.pathname);
    if ($('case-group')) $('case-group').value = 'open';
    panel('cases');
    await refreshAll();
    await openCase(reply.id);
    result('Demande ajoutée.', true);
  });

  const applyProfilePlace = ({ address, place, source }) => {
    if (!address) return;
    if ($('profile-street') && address.street) $('profile-street').value = address.street;
    if ($('profile-city') && address.city) $('profile-city').value = address.city;
    if ($('profile-province') && address.province) $('profile-province').value = address.province;
    if ($('profile-postal') && address.postalCode) $('profile-postal').value = address.postalCode;
    const pharmMatch = isPharmacyPlace(place, address);
    const pName = String(place?.name ?? '').trim();
    if ($('profile-name') && (pharmMatch || source === 'name') && pName && (pharmMatch || pName !== address.street)) {
      $('profile-name').value = pName;
    }
    const pPhone = formatPlacePhone(place);
    if ($('profile-phone-input') && (pharmMatch || source === 'name') && pPhone) {
      $('profile-phone-input').value = formatDashPhone(pPhone);
    }
  };
  attachPlacesAutocomplete({
    input: $('profile-name'),
    listEl: $('profile-name-suggestions'),
    mode: 'pharmacy',
    langFn: () => dashLang(),
    handoffFetch: () => (!activeVault && typeof handoffFetch === 'function' ? handoffFetch : null),
    onSelect: (pick) => applyProfilePlace({ ...pick, source: 'name' }),
  });
  attachPlacesAutocomplete({
    input: $('profile-street'),
    listEl: $('profile-street-suggestions'),
    mode: 'pharmacy',
    langFn: () => dashLang(),
    handoffFetch: () => (!activeVault && typeof handoffFetch === 'function' ? handoffFetch : null),
    onSelect: (pick) => applyProfilePlace({ ...pick, source: 'street' }),
  });

  for (const id of ['profile-phone-input', 'profile-fax']) {
    const field = $(id);
    field?.addEventListener('blur', () => {
      const next = formatDashPhone(field.value);
      if (next !== field.value) field.value = next;
    });
  }

  onClick('profile-save', async () => {
    text('profile-message', '');
    const payload = {
      name: $('profile-name')?.value.trim() ?? '',
      applicantName: $('profile-applicant')?.value.trim() ?? '',
      street: $('profile-street')?.value.trim() ?? '',
      city: $('profile-city')?.value.trim() ?? '',
      province: $('profile-province')?.value || 'QC',
      postalCode: $('profile-postal')?.value.trim() ?? '',
      phone: $('profile-phone-input')?.value.trim() ?? '',
      fax: $('profile-fax')?.value.trim() ?? '',
      email: $('profile-email')?.value.trim() ?? '',
    };
    const reply = await api('pharmacy-profile', payload);
    if (!reply?.ok) {
      const errMap = {
        'phone-in-use': 'Ce numéro de téléphone est déjà associé à un autre compte.',
        'email-in-use': 'Ce courriel est déjà associé à un autre compte.',
        'request-invalid': 'Vérifiez le nom, l’adresse complète (QC, code postal A1A 1A1), le téléphone et le courriel.',
      };
      return text('profile-message', errMap[reply?.code] ?? 'Impossible d’enregistrer les informations.');
    }
    const previousEmail = String(currentPharmacy?.email ?? '').trim();
    populatePharmacyProfile(reply.pharmacy);
    const savedEmail = String(reply.pharmacy?.email ?? '').trim();
    const curByok = getByokState();
    if (savedEmail && (!curByok.pharmacySenderEmail || curByok.pharmacySenderEmail === previousEmail)) {
      await persistByokPatch({ pharmacySenderEmail: savedEmail });
    }
    syncCustomPosterInputs();
    extraToolsController?.refresh?.();
    syncProductionSetupUi();
    text('profile-message', 'Informations de la pharmacie enregistrées.');
    result('Informations de la pharmacie enregistrées.', true);
  });

  onClick('save-settings', async () => {
    const saved = await saveSettings($('settings-terms')?.checked, $('callbacks')?.checked);
    result(saved ? 'Paramètres enregistrés.' : 'Acceptez les conditions de participation.', true);
  });

  onClick('hours-save', async () => {
    const en = isDashEn();
    const days = {};
    for (const { key } of WEEK_DAYS) {
      const open = Boolean(document.querySelector(`[data-hours-day="${key}"]`)?.checked);
      const start = document.querySelector(`[data-hours-start="${key}"]`)?.value || '09:00';
      const end = document.querySelector(`[data-hours-end="${key}"]`)?.value || '18:00';
      if (open && start >= end) {
        return text('hours-message', en ? 'Closing time must be after opening time.' : 'L’heure de fermeture doit être postérieure à l’heure d’ouverture.');
      }
      days[key] = { open, start, end };
    }
    const slotMinutes = Number($('hours-slot-minutes')?.value || 30);
    const reply = await api('pharmacy-hours', { openingHours: { slotMinutes, days } });
    if (!reply?.ok) return text('hours-message', en ? 'Unable to save opening hours.' : 'Impossible d’enregistrer les heures.');
    openingHours = reply.openingHours;
    renderOpeningHours();
    renderSchedule();
    populateSlotSelect('quick-time', $('quick-date')?.value || selectedDay, selectedSlotStartsAt);
    text('hours-message', en ? 'Opening hours saved.' : 'Heures d’ouverture enregistrées.');
  });

  // Vault storage, backups, restore, passphrase & kiosk settings
  const lockWithOptionalBackup = async (reason) => {
    if (!activeVault) return;
    if (currentBackupPrefs().schedule === 'on-lock') {
      await runAutoBackup({ reason: 'on-lock', writeFolder: Boolean(backupDirAdapter), writeCheckpoint: true, interactive: false }).catch(() => null);
    }
    activeVault.lock(reason);
  };
  $('vault-lock')?.addEventListener('click', () => { void lockWithOptionalBackup('manual'); });
  $('vault-sync-refresh')?.addEventListener('click', async () => {
    const btn = $('vault-sync-refresh');
    if (!activeVault || btn?.disabled) return;
    if (btn) {
      btn.disabled = true;
      btn.classList?.add('is-spinning');
      btn.setAttribute('aria-busy', 'true');
    }
    try {
      await activeVault.syncNow({ forceCloud: true, forceFullMirror: true });
      await refreshAll();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.classList?.remove('is-spinning');
        btn.removeAttribute('aria-busy');
      }
    }
  });
  onClick('vault-sync-now', async () => {
    if (!activeVault) return;
    await activeVault.syncNow({ forceCloud: true, forceFullMirror: true });
    await refreshAll();
    text('vault-settings-message', 'Synchronisation terminée.');
  });
  onClick('vault-compact-now', async () => {
    if (!activeVault) return;
    await activeVault.compactNow();
    renderVaultStorageMeta();
    text('vault-settings-message', 'Instantané chiffré compressé.');
  });
  onClick('vault-migrate-folder', async () => {
    if (!activeVault) return;
    if (underlyingLocalAdapter(activeVault.adapter)?.kind === 'remote') {
      return text('vault-settings-message', 'Cette action s’effectue depuis un poste de la pharmacie : Chrome, Edge ou Brave (accès aux dossiers locaux activé).');
    }
    const mods = await loadVaultModules();
    if (!mods.hasDirectoryPickerSupport?.()) {
      return text('vault-settings-message', 'Utilisez Chrome, Edge ou Brave (accès aux dossiers locaux activé) pour relier un dossier partagé.');
    }
    try {
      const handle = await globalThis.showDirectoryPicker({ id: 'pharmasoins-vault', mode: 'readwrite' });
      await mods.saveDirectoryHandle(handle, 'vault');
      const nextLocal = new mods.SharedDirectoryAdapter(handle);
      if (activeVault.adapter?.kind === 'hybrid') {
        await nextLocal.writeMeta(activeVault.meta);
        const snap = activeVault.exportPlainState();
        const sealedSnap = await activeVault.crypto.sealSnapshot(activeVault.vmk, activeVault.meta.vaultId, snap);
        await nextLocal.writeLatestSnapshot(sealedSnap);
        activeVault.adapter = new mods.HybridMirrorAdapter({
          localAdapter: nextLocal,
          remoteAdapter: activeVault.adapter.remoteAdapter,
          onRemoteStatus: () => {
            renderVaultStorageMeta();
            void renderRemoteVaultUi();
          },
        });
      } else {
        await activeVault.migrateToAdapter(nextLocal);
      }
      selectedAdapter = nextLocal;
      await persistFolderMetaFromVault(activeVault);
      renderVaultStorageMeta();
      renderCloudFolderWarning();
      await renderVaultBackupUi();
      text('vault-settings-message', `Dossier local partagé relié : ${nextLocal.label}.`);
    } catch (err) {
      if (err?.name !== 'AbortError') text('vault-settings-message', 'Impossible de migrer vers ce dossier.');
    }
  });
  onClick('vault-backup-pick-dir', async () => {
    if (!activeVault) return;
    const mods = await loadVaultModules();
    if (!mods.hasDirectoryPickerSupport?.()) {
      return text('vault-settings-message', 'Utilisez Chrome, Edge ou Brave (accès aux dossiers locaux activé) pour choisir un dossier automatique.');
    }
    try {
      const handle = await globalThis.showDirectoryPicker({ id: 'pharmasoins-backup', mode: 'readwrite' });
      await mods.saveDirectoryHandle(handle, 'backup');
      backupDirAdapter = new mods.BackupDirectoryAdapter(handle);
      const res = await runAutoBackup({ reason: 'manual', writeFolder: true, writeCheckpoint: true, interactive: true });
      text('vault-settings-message', res.folderWritten
        ? `Dossier de sauvegarde connecté (${backupDirAdapter.label}) et première sauvegarde enregistrée.`
        : `Dossier connecté (${backupDirAdapter.label}).`);
    } catch (err) {
      if (err?.name !== 'AbortError') text('vault-settings-message', 'Impossible d’ouvrir le dossier de sauvegarde.');
    }
  });
  onClick('vault-backup-reconnect-dir', async () => {
    if (!activeVault || !backupDirAdapter) return;
    const ok = await backupDirAdapter.reconnect();
    if (!ok) return text('vault-settings-message', 'Autorisation du dossier refusée.');
    await runAutoBackup({ reason: 'manual', writeFolder: true, writeCheckpoint: false, interactive: true });
    text('vault-settings-message', 'Dossier de sauvegarde réautorisé et sauvegardé.');
  });
  onClick('vault-backup-clear-dir', async () => {
    const mods = await loadVaultModules();
    await mods.clearSavedDirectoryHandle?.('backup').catch(() => null);
    backupDirAdapter = null;
    await renderVaultBackupUi();
    text('vault-settings-message', 'Dossier de sauvegarde automatique déconnecté.');
  });
  onClick('vault-backup-run-now', async () => {
    if (!activeVault) return;
    text('vault-settings-message', 'Sauvegarde en cours…');
    try {
      const res = await runAutoBackup({ reason: 'manual', writeFolder: Boolean(backupDirAdapter), writeCheckpoint: true, interactive: true });
      text('vault-settings-message', res.folderWritten
        ? 'Sauvegarde enregistrée dans le dossier automatique et en point de reprise local.'
        : 'Point de reprise chiffré enregistré dans ce navigateur.');
    } catch {
      text('vault-settings-message', 'Impossible d’exécuter la sauvegarde.');
    }
  });
  onClick('vault-checkpoint-now', async () => {
    if (!activeVault) return;
    await runAutoBackup({ reason: 'manual', writeFolder: false, writeCheckpoint: true, interactive: false });
    text('vault-settings-message', 'Point de reprise enregistré dans ce navigateur.');
  });
  $('vault-backup-schedule')?.addEventListener('change', () => {
    saveBackupPrefs({ schedule: $('vault-backup-schedule').value });
    text('vault-settings-message', 'Fréquence de sauvegarde enregistrée.');
  });
  $('vault-backup-retention')?.addEventListener('change', () => {
    saveBackupPrefs({ maxFiles: Number($('vault-backup-retention').value || 30) });
    text('vault-settings-message', 'Rétention des sauvegardes enregistrée.');
  });
  $('vault-backup-remind-days')?.addEventListener('change', async () => {
    saveBackupPrefs({ remindAfterDays: Number($('vault-backup-remind-days').value || 0) });
    await renderVaultBackupUi();
    text('vault-settings-message', 'Rappel de sauvegarde mis à jour.');
  });
  const triggerQuickDownload = async () => {
    if (!activeVault) return;
    text('vault-settings-message', 'Génération de la sauvegarde rapide…');
    try {
      const { json, fileName } = await activeVault.exportQuickBackup();
      downloadBackupFile(json, fileName);
      recordVaultUsageMilestone('backup_exported');
      if (typeof activeVault.recordCommunication === 'function') {
        void activeVault.recordCommunication({
          channel: 'export-backup',
          recipient: 'Export local pharmacien (.psbackup.enc)',
          legalBasis: 'Sauvegarde chiffrée locale',
          purpose: fileName,
          technicallyMinimized: false,
          payloadMinimization: 'encrypted-local-backup',
        }).then(() => renderVaultStaffAndAuditUi()).catch(() => {});
      }
      saveBackupPrefs({ lastManualExportAt: Date.now() });
      await renderVaultBackupUi();
      text('vault-settings-message', `Sauvegarde rapide téléchargée (${fileName}).`);
    } catch {
      text('vault-settings-message', 'Impossible de générer la sauvegarde rapide.');
    }
  };
  onClick('vault-quick-export', triggerQuickDownload);
  onClick('vault-reminder-export', triggerQuickDownload);
  onClick('vault-reminder-settings', () => {
    panel('settings');
    setSettingsTab('storage');
    if ($('vault-backup-reconnect-dir') && !$('vault-backup-reconnect-dir').hidden && $('vault-autobackup-details')) {
      $('vault-autobackup-details').open = true;
    }
  });
  onClick('vault-reminder-dismiss', () => {
    backupReminderDismissed = true;
    if ($('vault-backup-reminder')) $('vault-backup-reminder').hidden = true;
  });
  onClick('vault-reminder-never', () => {
    backupReminderDismissed = true;
    saveBackupPrefs({ remindAfterDays: 0 });
    if ($('vault-backup-remind-days')) $('vault-backup-remind-days').value = '0';
    if ($('vault-backup-reminder')) $('vault-backup-reminder').hidden = true;
  });
  onClick('vault-export-backup', async () => {
    if (!activeVault) return;
    const pass = $('vault-export-passphrase')?.value ?? '';
    if (pass.length < 12) {
      return text('vault-settings-message', 'La phrase secrète de sauvegarde doit comporter au moins 12 caractères.');
    }
    text('vault-settings-message', 'Génération de la sauvegarde chiffrée…');
    try {
      const jsonText = await activeVault.exportBackup(pass);
      const exportFileName = `pharmasoins-backup-${dayKey(new Date())}.psbackup.enc`;
      downloadBackupFile(jsonText, exportFileName);
      recordVaultUsageMilestone('backup_exported');
      if (typeof activeVault.recordCommunication === 'function') {
        void activeVault.recordCommunication({
          channel: 'export-backup',
          recipient: 'Export local pharmacien (.psbackup.enc)',
          legalBasis: 'Sauvegarde chiffrée locale',
          purpose: exportFileName,
          technicallyMinimized: false,
          payloadMinimization: 'encrypted-local-backup',
        }).then(() => renderVaultStaffAndAuditUi()).catch(() => {});
      }
      if ($('vault-export-passphrase')) $('vault-export-passphrase').value = '';
      saveBackupPrefs({ lastManualExportAt: Date.now() });
      await renderVaultBackupUi();
      text('vault-settings-message', 'Sauvegarde chiffrée téléchargée.');
    } catch {
      text('vault-settings-message', 'Impossible de générer la sauvegarde.');
    }
  });
  onClick('vault-restore-preview', async () => {
    if (!activeVault) return;
    const file = $('vault-restore-file')?.files?.[0];
    const pass = $('vault-restore-passphrase')?.value ?? '';
    if (!file) return text('vault-settings-message', 'Sélectionnez un fichier .psbackup.enc ou choisissez un point de reprise ci-dessus.');
    const fileText = await file.text();
    let parsed = null;
    try { parsed = JSON.parse(fileText); } catch { parsed = null; }
    if (!pass && parsed?.version !== 2) {
      return text('vault-settings-message', 'Entrez la phrase secrète de la sauvegarde.');
    }
    await loadBackupTextForPreview(fileText, pass, '');
  });
  onClick('vault-restore-confirm', async () => {
    if (!activeVault || !pendingRestore) return;
    try {
      const mode = $('vault-restore-mode')?.value === 'merge' ? 'merge' : 'replace';
      await runAutoBackup({ reason: 'pre-restore', writeFolder: false, writeCheckpoint: true, interactive: false }).catch(() => null);
      const res = await activeVault.restoreBackup(pendingRestore.fileText, pendingRestore.pass, { mode });
      pendingRestore = null;
      if ($('vault-restore-file')) $('vault-restore-file').value = '';
      if ($('vault-restore-passphrase')) $('vault-restore-passphrase').value = '';
      if ($('vault-restore-summary')) $('vault-restore-summary').hidden = true;
      if ($('vault-restore-confirm')) $('vault-restore-confirm').hidden = true;
      if (selected) {
        selected = null;
        selectedCase = null;
        if ($('case-detail')) $('case-detail').hidden = true;
      }
      await refreshAll();
      await settings();
      await loadHours();
      await renderKioskSettings();
      await renderVaultBackupUi();
      if ($('vaccination-panel') && !$('vaccination-panel').hidden) {
        void vaccController?.refresh?.();
      }
      text('vault-settings-message', `Restauration terminée (${res.mode === 'merge' ? 'fusion' : 'remplacement'} · ${res.cases} dossier(s), révision ${res.revision}). Un point de reprise a été conservé.`);
    } catch {
      text('vault-settings-message', 'Impossible de restaurer cette sauvegarde.');
    }
  });
  onClick('vault-cloud-pw-cta', () => {
    if ($('vault-password-details')) $('vault-password-details').open = true;
    $('vault-pw-next')?.focus?.();
  });
  $('vault-idle-timeout')?.addEventListener('change', () => {
    if (!activeVault) return;
    const isRemote = activeVault.adapter?.kind === 'remote';
    const rawMs = Number($('vault-idle-timeout').value || 0);
    const ms = isRemote ? (rawMs > 0 ? Math.min(rawMs, REMOTE_MAX_IDLE_MS) : REMOTE_DEFAULT_IDLE_MS) : rawMs;
    const saved = vaultModules?.writeIdlePrefs?.(activeVault.meta?.vaultId, { idleTimeoutMs: ms }) ?? { idleTimeoutMs: ms };
    const effectiveMs = idleTimeoutForMeta(activeVault.meta, { isRemote });
    if ($('vault-idle-timeout')) $('vault-idle-timeout').value = String(effectiveMs);
    activeVault.setIdleTimeoutMs?.(effectiveMs);
    const activeSess = vaultModules?.peekActiveVaultSession?.();
    if (activeSess) {
      vaultModules?.setActiveVaultSession?.({ ...activeSess, idleTimeoutMs: effectiveMs });
    }
    text('vault-settings-message', isRemote && rawMs === 0
      ? 'Session à distance : le verrouillage automatique reste actif (15 min minimum).'
      : (isRemote && rawMs > REMOTE_MAX_IDLE_MS
        ? 'Session à distance : verrouillage automatique plafonné à 60 min.'
        : (saved.idleTimeoutMs > 0
          ? 'Verrouillage automatique après inactivité mis à jour.'
          : 'Verrouillage automatique après inactivité désactivé.')));
  });
  $('vault-usage-telemetry-opt-in')?.addEventListener('change', () => {
    if (!activeVault || activeVault.kiosk?.offlineOnly) return;
    const enabled = Boolean($('vault-usage-telemetry-opt-in')?.checked);
    setUsageTelemetryOptOut(!enabled);
    syncUsageTelemetryUi();
    text('vault-settings-message', enabled
      ? 'Compteurs d’usage anonymes activés (aucune donnée patient).'
      : 'Compteurs d’usage anonymes désactivés sur ce navigateur.');
  });
  onClick('vault-active-staff-btn', () => {
    const menu = $('staff-account-menu');
    const btn = $('vault-active-staff-btn');
    if (!menu || !btn) {
      openStaffSelectorDialog();
      return;
    }
    const willOpen = Boolean(menu.hidden);
    menu.hidden = !willOpen;
    btn.setAttribute('aria-expanded', String(willOpen));
  });
  onClick('staff-menu-switch-user', () => {
    closeStaffAccountMenu();
    openStaffSelectorDialog();
  });
  document.addEventListener?.('click', (ev) => {
    const menu = $('staff-account-menu');
    const wrap = $('staff-menu-wrap');
    if (!menu || menu.hidden || !wrap) return;
    if (!wrap.contains?.(ev.target)) closeStaffAccountMenu();
  });
  document.addEventListener?.('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const menu = $('staff-account-menu');
    if (menu && !menu.hidden) {
      closeStaffAccountMenu();
      $('vault-active-staff-btn')?.focus?.();
    }
  });
  onClick('vault-staff-switch-btn', () => {
    openStaffSelectorDialog();
  });
  onClick('settings-admin-login-btn', () => {
    openStaffSelectorDialog();
  });
  $('vault-staff-role')?.addEventListener('change', () => {
    if ($('vault-staff-role')?.value === 'admin' && $('vault-staff-is-admin')) {
      $('vault-staff-is-admin').checked = true;
    }
  });
  $('vault-staff-dialog')?.addEventListener('cancel', (ev) => {
    if (!isStaffSelectionMandatory()) return;
    ev.preventDefault();
    text('vault-staff-dialog-status', 'Identification obligatoire — sélectionnez votre nom ou verrouillez le dossier.');
  });
  $('vault-staff-dialog')?.addEventListener('close', () => {
    if (!isStaffSelectionMandatory()) return;
    queueMicrotask(() => {
      if (isStaffSelectionMandatory() && !$('vault-staff-dialog')?.open) {
        openStaffSelectorDialog(pendingStaffDialogId, { mode: pendingStaffDialogMode });
      }
    });
  });
  onClick('vault-staff-dialog-lock', () => {
    if (activeVault && !activeVault.locked) activeVault.lock('staff-cancelled');
  });
  onClick('vault-staff-dialog-close', () => {
    if (isStaffSelectionMandatory()) {
      text('vault-staff-dialog-status', 'Identification obligatoire — sélectionnez votre nom ou verrouillez le dossier.');
      return;
    }
    const dlg = $('vault-staff-dialog');
    if (dlg) {
      try { dlg.close?.(); } catch { dlg.removeAttribute('open'); }
    }
  });
  onClick('vault-staff-create-toggle', () => {
    setStaffDialogMode('create', activeVault?.listStaffMembers?.() ?? []);
  });
  onClick('vault-staff-create-back', () => {
    setStaffDialogMode('select', activeVault?.listStaffMembers?.() ?? []);
  });
  onClick('vault-staff-create-confirm', async () => {
    if (!activeVault) return;
    const name = $('vault-staff-dialog-name')?.value?.trim() ?? '';
    const role = $('vault-staff-dialog-role')?.value ?? 'pharmacist';
    const initials = $('vault-staff-dialog-initials')?.value?.trim() ?? '';
    const licenseNumber = $('vault-staff-dialog-license')?.value?.trim() ?? '';
    const pin = String($('vault-staff-dialog-new-pin')?.value ?? '').trim();
    const pinConfirm = String($('vault-staff-dialog-new-pin-confirm')?.value ?? '').trim();
    if (!name) {
      text('vault-staff-dialog-status', 'Indiquez votre nom complet.');
      $('vault-staff-dialog-name')?.focus?.();
      return;
    }
    if (pin && pin.length < 4) {
      text('vault-staff-dialog-status', 'Le NIP personnel doit contenir au moins 4 caractères.');
      $('vault-staff-dialog-new-pin')?.focus?.();
      return;
    }
    if (pin !== pinConfirm) {
      text('vault-staff-dialog-status', 'Les deux NIP ne correspondent pas.');
      $('vault-staff-dialog-new-pin-confirm')?.focus?.();
      return;
    }
    const wasMandatory = isStaffSelectionMandatory();
    try {
      const member = await activeVault.upsertStaffMember({
        name,
        role,
        initials,
        licenseNumber,
        pin: pin || null,
      });
      const selectedActor = await activeVault.selectStaffMember(member.id, { pin });
      clearStaffDialogCreateInputs();
      const dlg = $('vault-staff-dialog');
      if (dlg) {
        try { dlg.close?.(); } catch { dlg.removeAttribute('open'); }
      }
      renderVaultStaffAndAuditUi();
      labChatController?.syncStaffActor?.(selectedActor);
      text('vault-staff-status', `Utilisateur créé et activé : ${selectedActor?.name ?? member.name}.`);
      if (wasMandatory) void refreshAll();
    } catch (err) {
      text('vault-staff-dialog-status', err?.message === 'staff-pin-too-short'
        ? 'Le NIP personnel doit contenir au moins 4 caractères.'
        : 'Impossible de créer cet utilisateur.');
    }
  });
  $('vault-staff-pin-input')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      $('vault-staff-select-confirm')?.click?.();
    }
  });
  for (const id of ['vault-staff-dialog-name', 'vault-staff-dialog-initials', 'vault-staff-dialog-license', 'vault-staff-dialog-new-pin', 'vault-staff-dialog-new-pin-confirm']) {
    $(id)?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        $('vault-staff-create-confirm')?.click?.();
      }
    });
  }
  onClick('vault-staff-select-confirm', async () => {
    if (!activeVault || !pendingStaffDialogId) return;
    const pin = $('vault-staff-pin-input')?.value ?? '';
    const wasMandatory = isStaffSelectionMandatory();
    try {
      const selectedActor = await activeVault.selectStaffMember(pendingStaffDialogId, { pin });
      const dlg = $('vault-staff-dialog');
      if (dlg) {
        try { dlg.close?.(); } catch { dlg.removeAttribute('open'); }
      }
      renderVaultStaffAndAuditUi();
      labChatController?.syncStaffActor?.(selectedActor);
      text('vault-staff-status', `Utilisateur actif : ${selectedActor?.name ?? ''}.`);
      if (wasMandatory) void refreshAll();
    } catch (err) {
      text('vault-staff-dialog-status', err?.message === 'staff-pin-invalid'
        ? 'NIP invalide — vérifiez vos chiffres.'
        : 'Impossible de valider cet utilisateur.');
    }
  });
  onClick('vault-staff-add-btn', async () => {
    if (!activeVault) return;
    const en = isDashEn();
    const name = $('vault-staff-name')?.value?.trim() ?? '';
    const role = $('vault-staff-role')?.value ?? 'pharmacist';
    const initials = $('vault-staff-initials')?.value?.trim() ?? '';
    const licenseNumber = $('vault-staff-license')?.value?.trim() ?? '';
    const pin = $('vault-staff-pin')?.value ?? '';
    const isAdmin = role === 'admin' ? true : Boolean($('vault-staff-is-admin')?.checked);
    if (!name) return text('vault-staff-status', en ? 'Enter the user’s full name.' : 'Indiquez le nom complet du membre.');
    try {
      const member = await activeVault.upsertStaffMember({
        name,
        role,
        initials,
        licenseNumber,
        pin: pin || null,
        isAdmin,
      });
      if ($('vault-staff-name')) $('vault-staff-name').value = '';
      if ($('vault-staff-initials')) $('vault-staff-initials').value = '';
      if ($('vault-staff-license')) $('vault-staff-license').value = '';
      if ($('vault-staff-pin')) $('vault-staff-pin').value = '';
      if ($('vault-staff-is-admin')) $('vault-staff-is-admin').checked = false;
      renderVaultStaffAndAuditUi();
      void labChatController?.refresh?.({ markReadIfVisible: false });
      text('vault-staff-status', en
        ? `${member.name} added${member.isAdmin ? ' (Administrator)' : ''}.`
        : `${member.name} ajouté(e) au dossier${member.isAdmin ? ' (Administrateur)' : ''}.`);
      if (isStaffSelectionMandatory()) openStaffSelectorDialog(member.id);
    } catch (err) {
      text('vault-staff-status', err?.message === 'staff-pin-too-short'
        ? (en ? 'Local PIN must be at least 4 characters.' : 'Le NIP local doit contenir au moins 4 caractères.')
        : (en ? 'Unable to add this user.' : 'Impossible d’ajouter ce membre.'));
    }
  });
  onClick('vault-export-audit-csv', () => {
    if (!activeVault) return;
    const file = `pharmasoins-audit-${dayKey(new Date())}.csv`;
    downloadBackupFile(activeVault.exportAuditLogCsv(), file, 'text/csv;charset=utf-8');
    text('vault-comm-status', `Journal d’audit exporté (${file}).`);
  });
  onClick('vault-export-audit-json', () => {
    if (!activeVault) return;
    const file = `pharmasoins-audit-${dayKey(new Date())}.json`;
    downloadBackupFile(activeVault.exportAuditLogJson(), file, 'application/json;charset=utf-8');
    text('vault-comm-status', `Journal d’audit exporté (${file}).`);
  });
  onClick('vault-export-comm-csv', () => {
    if (!activeVault) return;
    const file = `pharmasoins-registre-art265-${dayKey(new Date())}.csv`;
    downloadBackupFile(activeVault.exportCommunicationsRegisterCsv(), file, 'text/csv;charset=utf-8');
    text('vault-comm-status', `Registre art. 265 exporté (${file}).`);
  });
  onClick('vault-export-comm-json', () => {
    if (!activeVault) return;
    const file = `pharmasoins-registre-art265-${dayKey(new Date())}.json`;
    downloadBackupFile(activeVault.exportCommunicationsRegisterJson(), file, 'application/json;charset=utf-8');
    text('vault-comm-status', `Registre art. 265 exporté (${file}).`);
  });
  onClick('vault-comm-add-btn', async () => {
    if (!activeVault) return;
    const channel = $('vault-comm-channel')?.value ?? 'other';
    const recipient = $('vault-comm-recipient')?.value?.trim() ?? '';
    const legalBasis = $('vault-comm-basis')?.value?.trim() ?? '';
    const purpose = $('vault-comm-purpose')?.value?.trim() ?? '';
    if (!recipient) return text('vault-comm-status', 'Indiquez le destinataire de la communication.');
    try {
      await activeVault.recordCommunication({
        caseId: selected || null,
        caseCode: selectedCase?.caseCode ?? null,
        channel,
        recipient,
        legalBasis,
        purpose,
        technicallyMinimized: false,
        payloadMinimization: 'nominative-full',
      });
      if ($('vault-comm-recipient')) $('vault-comm-recipient').value = '';
      if ($('vault-comm-purpose')) $('vault-comm-purpose').value = '';
      renderVaultStaffAndAuditUi();
      text('vault-comm-status', 'Communication consignée au registre (art. 265 LRSSS).');
    } catch {
      text('vault-comm-status', 'Impossible d’enregistrer cette communication.');
    }
  });
  onClick('ai-art77-manage-btn', () => {
    setSettingsTab('storage');
    const details = $('vault-art77-mandate-details');
    if (details) {
      details.open = true;
      details.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  });
  onClick('ai-art77-print-shortcut', () => {
    if (activeVault) printArt77MandateReceipt(activeVault);
  });
  onClick('wiz-sign-compliance-btn', () => {
    openComplianceSignDialog({
      requiredScope: 'zeroKnowledgeRelay',
      onSigned: () => {
        syncProductionSetupUi();
      },
    });
  });
  onClick('vault-art77-open-modal-btn', () => {
    openComplianceSignDialog({ requiredScope: 'zeroKnowledgeRelay' });
  });
  onClick('posters-sign-compliance-btn', () => {
    openComplianceSignDialog({ requiredScope: 'zeroKnowledgeRelay' });
  });
  onClick('settings-qr-sign-compliance-btn', () => {
    openComplianceSignDialog({
      requiredScope: 'zeroKnowledgeRelay',
      onSigned: () => { void renderSettingsQrStudio(); },
    });
  });
  onClick('vault-remote-sign-compliance-btn', () => {
    openComplianceSignDialog({
      requiredScope: 'zeroKnowledgeRelay',
      onSigned: () => { void renderRemoteVaultUi(); },
    });
  });
  onClick('byok-sms-sign-compliance-btn', () => {
    openComplianceSignDialog({
      requiredScope: 'smsLink',
      onSigned: () => { renderSmsProviderGuide(selectedSmsProviderDraft || getByokState().smsProvider || 'none'); },
    });
  });
  onClick('byok-telnyx-sign-compliance-btn', () => {
    openComplianceSignDialog({
      requiredScope: 'smsLink',
      onSigned: () => { renderSmsProviderGuide('telnyx'); },
    });
  });
  onClick('compliance-sign-close', () => {
    pendingComplianceSignCallback = null;
    showModal($('compliance-sign-dialog'), false);
  });
  onClick('compliance-sign-cancel', () => {
    pendingComplianceSignCallback = null;
    showModal($('compliance-sign-dialog'), false);
  });
  onClick('compliance-sign-submit', async () => {
    if (!activeVault) return;
    const en = isDashEn();
    const pharmacyName = $('compliance-sign-pharmacy')?.value?.trim() ?? '';
    const rprpName = $('compliance-sign-rprp-name')?.value?.trim() ?? '';
    const rprpTitle = $('compliance-sign-rprp-title')?.value?.trim() ?? '';
    const rprpEmail = $('compliance-sign-rprp-email')?.value?.trim() ?? '';
    const neq = $('compliance-sign-neq')?.value?.trim() ?? '';
    const scopes = {
      zeroKnowledgeRelay: Boolean($('compliance-sign-scope-relay')?.checked),
      hostedAi: Boolean($('compliance-sign-scope-ai')?.checked),
      smsLink: Boolean($('compliance-sign-scope-sms')?.checked),
    };
    if (!$('compliance-sign-ack-terms')?.checked || !$('compliance-sign-ack-rprp')?.checked) {
      return text('compliance-sign-status', en
        ? 'Check both compliance confirmations before signing.'
        : 'Cochez les deux confirmations de conformité avant de signer électroniquement.');
    }
    if ($('compliance-sign-submit')) $('compliance-sign-submit').disabled = true;
    text('compliance-sign-status', en ? 'Recording bilateral signature…' : 'Enregistrement de la signature bilatérale…');
    try {
      const updated = await signComplianceBilateral({ pharmacyName, rprpName, rprpTitle, rprpEmail, neq, scopes });
      const receiptPart = updated.record?.counterSignature?.receiptId
        ? ` (reçu ${updated.record.counterSignature.receiptId})`
        : '';
      text('vault-art77-message', en
        ? `Bilateral agreement (v. ${updated.currentVersion}) signed and logged${receiptPart}.`
        : `Entente bilatérale (v. ${updated.currentVersion}) signée et consignée au journal d’audit${receiptPart}.`);
      showModal($('compliance-sign-dialog'), false);
      const cb = pendingComplianceSignCallback;
      pendingComplianceSignCallback = null;
      if (typeof cb === 'function') cb(updated);
    } catch (err) {
      const msgMap = {
        'admin-required': 'Seul un administrateur (pharmacien propriétaire / RPRP) peut signer cette entente.',
        'mandate-rprp-required': 'Indiquez le nom complet du pharmacien propriétaire / RPRP signataire.',
        'mandate-email-invalid': 'Le courriel du RPRP saisi est invalide.',
        'mandate-neq-invalid': 'Le NEQ doit contenir exactement 10 chiffres.',
        'mandate-scope-required': 'Sélectionnez au moins un service couvert.',
      };
      text('compliance-sign-status', msgMap[err?.message] || 'Impossible d’enregistrer la signature bilatérale.');
    } finally {
      if ($('compliance-sign-submit')) $('compliance-sign-submit').disabled = false;
    }
  });
  onClick('vault-art77-accept-btn', async () => {
    if (!activeVault) return;
    const rprpName = $('vault-art77-rprp-name')?.value?.trim() ?? '';
    const rprpTitle = $('vault-art77-rprp-title')?.value?.trim() ?? '';
    const rprpEmail = $('vault-art77-rprp-email')?.value?.trim() ?? '';
    const neq = $('vault-art77-neq')?.value?.trim() ?? '';
    const scopes = {
      hostedAi: Boolean($('vault-art77-scope-ai')?.checked),
      smsLink: Boolean($('vault-art77-scope-sms')?.checked),
      zeroKnowledgeRelay: Boolean($('vault-art77-scope-relay')?.checked),
    };
    if (!$('vault-art77-ack')?.checked) {
      return text('vault-art77-message', 'Cochez la confirmation d’autorité et de lecture de l’entente avant de signer.');
    }
    if ($('vault-art77-accept-btn')) $('vault-art77-accept-btn').disabled = true;
    try {
      const updated = await signComplianceBilateral({ rprpName, rprpTitle, rprpEmail, neq, scopes });
      if ($('vault-art77-ack')) $('vault-art77-ack').checked = false;
      const receiptPart = updated.record?.counterSignature?.receiptId
        ? ` · Reçu serveur ${updated.record.counterSignature.receiptId}`
        : '';
      text('vault-art77-message', `Entente bilatérale (v. ${updated.currentVersion}) signée et consignée au journal d’audit${receiptPart}.`);
    } catch (err) {
      const msgMap = {
        'admin-required': 'Seul un administrateur (pharmacien propriétaire / RPRP) peut signer cette entente.',
        'mandate-rprp-required': 'Indiquez le nom du RPRP / pharmacien signataire.',
        'mandate-email-invalid': 'Le courriel du RPRP saisi est invalide.',
        'mandate-neq-invalid': 'Le NEQ doit contenir exactement 10 chiffres.',
        'mandate-scope-required': 'Sélectionnez au moins un service couvert.',
      };
      text('vault-art77-message', msgMap[err?.message] || 'Impossible d’enregistrer l’acceptation de l’entente.');
    } finally {
      if ($('vault-art77-accept-btn')) $('vault-art77-accept-btn').disabled = false;
    }
  });
  onClick('vault-art77-print-btn', () => {
    if (activeVault) printArt77MandateReceipt(activeVault);
  });
  onClick('vault-art77-export-json', () => {
    if (!activeVault) return;
    const file = `pharmasoins-mandat-art77-${dayKey(new Date())}.json`;
    downloadBackupFile(activeVault.exportArt77MandateJson(), file, 'application/json;charset=utf-8');
    text('vault-art77-message', `Preuve JSON exportée (${file}).`);
  });
  onClick('vault-art77-revoke-btn', async () => {
    if (!activeVault) return;
    try {
      await activeVault.revokeArt77Mandate({ reason: 'Révocation depuis Paramètres' });
      if ($('vault-art77-ack')) $('vault-art77-ack').checked = false;
      renderVaultStaffAndAuditUi();
      void renderRemoteVaultUi();
      void renderSettingsQrStudio();
      syncByokSettingsUi();
      syncProductionSetupUi();
      text('vault-art77-message', 'Entente révoquée — le relais QR en ligne en mode réel, l’accès à distance et les comptes externes sont verrouillés ; les archives antérieures demeurent au journal d’audit.');
    } catch {
      text('vault-art77-message', 'Impossible de révoquer cette entente.');
    }
  });
  for (const [elId, field] of [
    ['vault-check-efvp', 'efvpCompleted'],
    ['vault-check-pst', 'pstRegisterReady'],
    ['vault-check-staff', 'staffTrained'],
    ['vault-check-backup', 'backupTested'],
  ]) {
    $(elId)?.addEventListener('change', async () => {
      if (!activeVault) return;
      try {
        await activeVault.updateComplianceChecklist({ [field]: Boolean($(elId)?.checked) });
        renderVaultStaffAndAuditUi();
      } catch {
        text('vault-art77-message', 'Impossible de sauvegarder la liste d’adoption.');
      }
    });
  }
  onClick('vault-rights-export-csv', () => {
    if (!activeVault) return;
    const file = `pharmasoins-demandes-droits-${dayKey(new Date())}.csv`;
    downloadBackupFile(activeVault.exportRightsRequestsCsv(), file, 'text/csv;charset=utf-8');
    text('vault-rights-status', `Registre des demandes exporté (${file}).`);
  });
  onClick('vault-rights-export-json', () => {
    if (!activeVault) return;
    const file = `pharmasoins-demandes-droits-${dayKey(new Date())}.json`;
    downloadBackupFile(activeVault.exportRightsRequestsJson(), file, 'application/json;charset=utf-8');
    text('vault-rights-status', `Registre des demandes exporté (${file}).`);
  });
  onClick('vault-rights-add-btn', async () => {
    if (!activeVault) return;
    const patientLabel = $('vault-rights-patient')?.value?.trim() ?? '';
    const type = $('vault-rights-type')?.value ?? 'access';
    const requestedAt = $('vault-rights-date')?.value?.trim() || dayKey(new Date());
    const identityVerified = Boolean($('vault-rights-id-verified')?.checked);
    const notes = $('vault-rights-notes')?.value?.trim() ?? '';
    const patientKey = $('vault-rights-patient')?.dataset?.patientKey ?? '';
    if (!patientLabel) return text('vault-rights-status', 'Indiquez le nom du patient ou du demandeur.');
    try {
      const created = await activeVault.recordRightsRequest({
        patientLabel,
        patientKey,
        type,
        requestedAt,
        identityVerified,
        notes,
      });
      if ($('vault-rights-patient')) {
        $('vault-rights-patient').value = '';
        delete $('vault-rights-patient').dataset.patientKey;
      }
      if ($('vault-rights-notes')) $('vault-rights-notes').value = '';
      if ($('vault-rights-id-verified')) $('vault-rights-id-verified').checked = false;
      renderVaultStaffAndAuditUi();
      text('vault-rights-status', `Demande ${created.id} enregistrée (échéance 30 jours : ${created.dueAt}).`);
    } catch {
      text('vault-rights-status', 'Impossible d’enregistrer cette demande (vérifiez la date et les champs).');
    }
  });
  onClick('vault-retention-save-btn', async () => {
    if (!activeVault) return;
    const days = Number($('vault-retention-days')?.value ?? 730);
    try {
      await activeVault.setRetentionPolicy({ closedCaseRetentionDays: days });
      lastRetentionPreview = null;
      if ($('vault-retention-preview-summary')) $('vault-retention-preview-summary').hidden = true;
      if ($('vault-retention-confirm-wrap')) $('vault-retention-confirm-wrap').hidden = true;
      text('vault-retention-status', `Politique enregistrée : purge des dossiers clos inactifs depuis ${days} jours.`);
    } catch {
      text('vault-retention-status', 'Délai de rétention invalide (30 à 3650 jours).');
    }
  });
  onClick('vault-retention-preview-btn', () => {
    if (!activeVault) return;
    const days = Number($('vault-retention-days')?.value ?? 730);
    try {
      const preview = activeVault.previewRetentionPurge({ retentionDays: days });
      lastRetentionPreview = preview;
      const codes = preview.eligibleCases.map((c) => c.caseCode || c.id).slice(0, 12).join(', ');
      const extraCodes = preview.eligibleCount > 12 ? ` (+${preview.eligibleCount - 12})` : '';
      const summary = preview.eligibleCount > 0
        ? `Simulation (${preview.retentionDays} j) : ${preview.eligibleCount} dossier(s) clos admissible(s) [${codes}${extraCodes}] · ${preview.skippedLegalHold} ignoré(s) (gel légal) · ${preview.skippedPendingFollowUp} ignoré(s) (suivi en attente).`
        : `Simulation (${preview.retentionDays} j) : 0 dossier clos admissible à la purge (${preview.skippedLegalHold} sous gel légal · ${preview.skippedPendingFollowUp} avec suivi en attente).`;
      if ($('vault-retention-preview-summary')) {
        $('vault-retention-preview-summary').textContent = summary;
        $('vault-retention-preview-summary').hidden = false;
      }
      if ($('vault-retention-confirm-ack')) $('vault-retention-confirm-ack').checked = false;
      if ($('vault-retention-execute-btn')) $('vault-retention-execute-btn').disabled = true;
      if ($('vault-retention-confirm-wrap')) {
        $('vault-retention-confirm-wrap').hidden = preview.eligibleCount === 0;
      }
      text('vault-retention-status', '');
    } catch {
      text('vault-retention-status', 'Impossible de calculer l’aperçu.');
    }
  });
  $('vault-retention-confirm-ack')?.addEventListener('change', () => {
    if ($('vault-retention-execute-btn')) {
      $('vault-retention-execute-btn').disabled = !$('vault-retention-confirm-ack')?.checked;
    }
  });
  onClick('vault-retention-execute-btn', async () => {
    if (!activeVault || !$('vault-retention-confirm-ack')?.checked) return;
    const days = lastRetentionPreview?.retentionDays ?? Number($('vault-retention-days')?.value ?? 730);
    const reason = $('vault-retention-reason')?.value?.trim() ?? '';
    try {
      const res = await activeVault.executeRetentionPurge({
        retentionDays: days,
        confirm: true,
        reason,
      });
      lastRetentionPreview = null;
      if ($('vault-retention-confirm-wrap')) $('vault-retention-confirm-wrap').hidden = true;
      if ($('vault-retention-confirm-ack')) $('vault-retention-confirm-ack').checked = false;
      if ($('vault-retention-execute-btn')) $('vault-retention-execute-btn').disabled = true;
      if ($('vault-retention-preview-summary')) $('vault-retention-preview-summary').hidden = true;
      await refreshAll();
      renderPatientsPanel();
      renderVaultStaffAndAuditUi();
      text(
        'vault-retention-status',
        res.purgedCount > 0
          ? `Purge effectuée (${res.purgedCount} dossier(s), certificat ${res.certificate?.id ?? ''}). Pensez à remplacer vos anciennes sauvegardes .psbackup.enc.`
          : 'Aucun dossier admissible à purger.',
      );
    } catch {
      text('vault-retention-status', 'Impossible d’exécuter la purge.');
    }
  });
  onClick('vault-retention-cert-export', () => {
    if (!activeVault) return;
    const file = `pharmasoins-certificat-destruction-${dayKey(new Date())}.json`;
    downloadBackupFile(activeVault.exportDestructionCertificateJson(), file, 'application/json;charset=utf-8');
    text('vault-retention-status', `Certificat de destruction exporté (${file}).`);
  });
  onClick('vault-settings-recovery-copy', () => {
    void copyText($('vault-settings-recovery-key')?.textContent ?? '', 'vault-settings-message', 'Clé de secours copiée.');
  });
  onClick('vault-settings-recovery-print', () => {
    printRecoveryKeySheet(activeVault?.meta?.pharmacy?.name ?? '', $('vault-settings-recovery-key')?.textContent ?? '');
  });
  onClick('vault-settings-recovery-dismiss', () => {
    if ($('vault-settings-recovery-key')) $('vault-settings-recovery-key').textContent = '';
    if ($('vault-settings-recovery-box')) $('vault-settings-recovery-box').hidden = true;
  });

  onClick('vault-pw-change', async () => {
    if (!activeVault) return;
    const isDirect = activeVault.meta?.accessMode === 'direct';
    const current = isDirect ? '' : ($('vault-pw-current')?.value ?? '');
    const next = $('vault-pw-next')?.value ?? '';
    if ((!isDirect && !current) || next.length < 12) {
      return text('vault-settings-message', 'Indiquez le mot de passe actuel (si actif) et un nouveau mot de passe d’au moins 12 caractères.');
    }
    try {
      let currentClientAuthKey = '';
      let remoteSyncToken = '';
      const remoteEmail = activeVault.meta?.remoteSync?.enabled ? activeVault.meta.remoteSync.email : '';
      if (remoteEmail && !isDirect) {
        const paramsRes = await remoteJsonFetch('/auth-params', { email: remoteEmail });
        if (!paramsRes.ok || !paramsRes.data?.authSalt) {
          return text('vault-settings-message', 'Impossible de communiquer avec le relais distant pour changer le mot de passe.');
        }
        currentClientAuthKey = await activeVault.crypto.deriveRemoteAuthKey({
          email: remoteEmail,
          passphrase: current,
          authSalt: paramsRes.data.authSalt,
        });
        remoteSyncToken = await activeVault.getRemoteSyncToken();
      }
      if (isDirect) {
        const res = await activeVault.setPasswordProtection({ enabled: true, currentSecret: '', newPassphrase: next, rotateRecovery: true });
        if (res?.recoveryKey && $('vault-settings-recovery-box') && $('vault-settings-recovery-key')) {
          $('vault-settings-recovery-key').textContent = res.recoveryKey;
          $('vault-settings-recovery-box').hidden = false;
        }
      } else {
        await activeVault.changePassphrase(current, next);
      }
      let remoteRevokedNotice = false;
      if (remoteEmail && currentClientAuthKey) {
        const newAuthSalt = activeVault.crypto.generateRemoteAuthSalt();
        const newClientAuthKey = await activeVault.crypto.deriveRemoteAuthKey({
          email: remoteEmail,
          passphrase: next,
          authSalt: newAuthSalt,
        });
        const pwRes = await remoteJsonFetch('/password', {
          currentClientAuthKey,
          newAuthSalt,
          newClientAuthKey,
          meta: activeVault.meta,
          notifyEmail: remoteEmail,
          locale: dashLang(),
        }, { syncToken: remoteSyncToken });
        remoteRevokedNotice = Boolean(pwRes?.ok);
      }
      vaultModules?.setActiveVaultSession?.({
        mode: adapterModeFor(activeVault.adapter),
        secret: next,
        direct: false,
        pharmacyName: activeVault.meta?.pharmacy?.name ?? '',
        idleTimeoutMs: idleTimeoutForMeta(activeVault.meta, { isRemote: activeVault.adapter?.kind === 'remote' }),
      });
      await persistFolderMetaFromVault(activeVault);
      if ($('vault-pw-current')) $('vault-pw-current').value = '';
      if ($('vault-pw-next')) $('vault-pw-next').value = '';
      syncVaultPasswordModeUi();
      setPasswordlessReminderDismissed(activeVault?.meta, false);
      passwordlessReminderSessionDismissedKey = null;
      syncPasswordlessReminder();
      renderCloudFolderWarning();
      if (remoteRevokedNotice) await renderRemoteVaultUi({ forceSessions: true });
      text('vault-settings-message', remoteRevokedNotice
        ? 'Mot de passe mis à jour. Les autres sessions distantes et navigateurs approuvés ont été déconnectés.'
        : 'Mot de passe de la pharmacie mis à jour.');
    } catch {
      text('vault-settings-message', 'Mot de passe actuel invalide.');
    }
  });
  onClick('vault-pw-disable-btn', async () => {
    if (!activeVault || activeVault.meta?.accessMode === 'direct') return;
    if (activeVault.meta?.remoteSync?.enabled) {
      return text('vault-settings-message', 'Désactivez d’abord l’accès à distance avant de retirer le mot de passe d’équipe.');
    }
    const current = $('vault-pw-current')?.value ?? '';
    if (!current) {
      $('vault-pw-current')?.focus?.();
      return text('vault-settings-message', 'Entrez le mot de passe actuel (ou votre clé PS-…) pour retirer la protection par mot de passe.');
    }
    try {
      await activeVault.setPasswordProtection({ enabled: false, currentSecret: current });
      vaultModules?.setActiveVaultSession?.({
        mode: adapterModeFor(activeVault.adapter),
        secret: '',
        direct: true,
        pharmacyName: activeVault.meta?.pharmacy?.name ?? '',
        idleTimeoutMs: idleTimeoutForMeta(activeVault.meta),
      });
      await persistFolderMetaFromVault(activeVault);
      if ($('vault-pw-current')) $('vault-pw-current').value = '';
      if ($('vault-pw-next')) $('vault-pw-next').value = '';
      syncVaultPasswordModeUi();
      syncPasswordlessReminder();
      renderCloudFolderWarning();
      text('vault-settings-message', 'Protection par mot de passe retirée : ce dossier s’ouvrira directement.');
    } catch {
      text('vault-settings-message', 'Mot de passe actuel (ou clé PS-…) invalide.');
    }
  });

  onClick('vault-remote-start', async () => {
    if (!activeVault) return;
    if (!activeVault.hasComplianceConsent?.('zeroKnowledgeRelay')) {
      openComplianceSignDialog({
        requiredScope: 'zeroKnowledgeRelay',
        onSigned: () => { void renderRemoteVaultUi(); },
      });
      return text('vault-settings-message', 'Signez d’abord l’entente bilatérale de conformité (Loi 25 / art. 77) avant d’activer l’accès à distance.');
    }
    let cleanEmail = '';
    try {
      cleanEmail = activeVault.crypto.normalizeRemoteEmail($('vault-remote-email')?.value ?? '');
    } catch {
      return text('vault-settings-message', 'Indiquez une adresse courriel valide.');
    }
    const pw = $('vault-remote-password')?.value ?? '';
    if (pw.length < 12) {
      return text('vault-settings-message', 'Entrez un mot de passe d’équipe d’au moins 12 caractères.');
    }
    if (activeVault.meta?.accessMode === 'passphrase') {
      try {
        await activeVault.crypto.unlockVaultMeta(activeVault.meta, pw);
      } catch {
        return text('vault-settings-message', 'Le mot de passe entré ne correspond pas au mot de passe d’équipe actuel de ce dossier.');
      }
    }
    if ($('vault-remote-start')) $('vault-remote-start').disabled = true;
    text('vault-settings-message', 'Envoi du code de vérification…');
    try {
      const res = await remoteJsonFetch('/enroll/start', {
        email: cleanEmail,
        vaultId: activeVault.meta.vaultId,
        pharmacyName: activeVault.meta?.pharmacy?.name ?? '',
        locale: dashLang(),
      }, { syncToken: await Promise.resolve(activeVault.getRemoteSyncToken?.()).catch(() => '') });
      if (!res.ok) {
        const msgMap = {
          'email-in-use': 'Ce courriel est déjà utilisé par un autre dossier de pharmacie.',
          'wait-before-resend': 'Patientez quelques minutes avant de demander un autre code.',
          'email-unavailable': 'L’envoi de courriel n’est pas configuré sur ce serveur.',
        };
        return text('vault-settings-message', msgMap[res.data?.code] ?? 'Impossible d’envoyer le code de vérification.');
      }
      remoteEnrollState = { email: cleanEmail, password: pw };
      if ($('vault-remote-verify-box')) $('vault-remote-verify-box').hidden = false;
      if ($('vault-remote-code')) $('vault-remote-code').value = '';
      if ($('vault-remote-dev-code')) {
        if (res.data?.devCode) {
          $('vault-remote-dev-code').textContent = `Mode local : code de vérification ${res.data.devCode}`;
          $('vault-remote-dev-code').hidden = false;
        } else {
          $('vault-remote-dev-code').textContent = '';
          $('vault-remote-dev-code').hidden = true;
        }
      }
      $('vault-remote-code')?.focus?.();
      text('vault-settings-message', res.data?.devCode
        ? 'Code généré en mode local. Entrez le code à 6 chiffres pour confirmer.'
        : `Code de vérification envoyé à ${cleanEmail}.`);
    } finally {
      if ($('vault-remote-start')) $('vault-remote-start').disabled = false;
    }
  });

  onClick('vault-remote-confirm', async () => {
    if (!activeVault || !remoteEnrollState) return;
    const code = ($('vault-remote-code')?.value ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      return text('vault-settings-message', 'Entrez le code à 6 chiffres.');
    }
    if ($('vault-remote-confirm')) $('vault-remote-confirm').disabled = true;
    text('vault-settings-message', 'Activation du chiffrement à distance…');
    try {
      const { email, password } = remoteEnrollState;
      let rotatedRecoveryKey = '';
      if (activeVault.meta?.accessMode === 'direct') {
        const pwRes = await activeVault.setPasswordProtection({
          enabled: true,
          currentSecret: '',
          newPassphrase: password,
          rotateRecovery: true,
        });
        rotatedRecoveryKey = pwRes?.recoveryKey ?? '';
      }
      const authSalt = activeVault.crypto.generateRemoteAuthSalt();
      const clientAuthKey = await activeVault.crypto.deriveRemoteAuthKey({ email, passphrase: password, authSalt });
      const complianceAttestation = activeVault.buildComplianceAttestationPayload?.();
      if (!complianceAttestation || !activeVault.hasComplianceConsent?.('zeroKnowledgeRelay')) {
        openComplianceSignDialog({ requiredScope: 'zeroKnowledgeRelay' });
        return text('vault-settings-message', 'Signez d’abord l’entente bilatérale de conformité (Loi 25 / art. 77).');
      }
      const res = await remoteJsonFetch('/enroll/complete', {
        email,
        code,
        vaultId: activeVault.meta.vaultId,
        authSalt,
        clientAuthKey,
        meta: activeVault.meta,
        complianceAttestation,
      }, { syncToken: await Promise.resolve(activeVault.getRemoteSyncToken?.()).catch(() => '') });
      if (!res.ok || !res.data?.syncToken) {
        return text('vault-settings-message', res.data?.code === 'code-invalid'
          ? 'Code de vérification invalide ou expiré.'
          : res.data?.code === 'compliance-agreement-required'
            ? 'Signature bilatérale de conformité requise par le serveur avant l’activation.'
            : 'Impossible d’activer l’accès à distance.');
      }
      if (res.data?.complianceReceipt) {
        await activeVault.attachArt77CounterSignature(res.data.complianceReceipt).catch(() => null);
      }
      await activeVault.configureRemoteSync({ enabled: true, email, syncToken: res.data.syncToken });
      await maybeAttachHybridMirror(activeVault);
      await activeVault.adapter.writeMeta(activeVault.meta);
      await activeVault.compactNow({ quiet: true });
      await activeVault.syncNow();
      vaultModules?.setActiveVaultSession?.({
        mode: adapterModeFor(activeVault.adapter),
        secret: password,
        direct: false,
        pharmacyName: activeVault.meta?.pharmacy?.name ?? '',
        idleTimeoutMs: idleTimeoutForMeta(activeVault.meta),
      });
      remoteEnrollState = null;
      if ($('vault-remote-password')) $('vault-remote-password').value = '';
      if ($('vault-remote-code')) $('vault-remote-code').value = '';
      if ($('vault-remote-verify-box')) $('vault-remote-verify-box').hidden = true;
      if (rotatedRecoveryKey && $('vault-settings-recovery-box') && $('vault-settings-recovery-key')) {
        $('vault-settings-recovery-key').textContent = rotatedRecoveryKey;
        $('vault-settings-recovery-box').hidden = false;
      }
      syncVaultPasswordModeUi();
      renderCloudFolderWarning();
      renderVaultStorageMeta();
      await renderRemoteVaultUi({ forceSessions: true });
      text('vault-settings-message', 'Accès à distance chiffré activé. Vos appareils peuvent se connecter sur /connexion.');
    } catch {
      text('vault-settings-message', 'Impossible d’activer l’accès à distance.');
    } finally {
      if ($('vault-remote-confirm')) $('vault-remote-confirm').disabled = false;
    }
  });

  onClick('vault-remote-jump-btn', () => {
    const details = $('vault-remote-details');
    if (details) {
      details.open = true;
      details.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    if (activeVault?.meta?.remoteSync?.enabled) {
      $('vault-remote-copy-link')?.focus?.();
    } else {
      $('vault-remote-email')?.focus?.();
    }
  });

  onClick('vault-remote-copy-link', () => {
    void copyText(remoteConnectUrl(), 'vault-settings-message', 'Lien de connexion à distance (/connexion) copié.');
  });

  onClick('vault-remote-revoke-sessions', async () => {
    if (!activeVault || !activeVault.meta?.remoteSync?.enabled) return;
    const syncToken = await Promise.resolve(activeVault.getRemoteSyncToken?.()).catch(() => '');
    const res = await remoteJsonFetch('/sessions/revoke-all', {
      includeCurrent: false,
      notifyEmail: activeVault.meta.remoteSync?.email || '',
      locale: dashLang(),
    }, { syncToken });
    if (!res.ok) {
      return text('vault-settings-message', 'Impossible de déconnecter les appareils distants pour le moment.');
    }
    await renderRemoteVaultUi({ forceSessions: true });
    text('vault-settings-message', 'Tous les autres appareils distants et navigateurs approuvés ont été déconnectés.');
  });

  onClick('vault-remote-sync-now', async () => {
    if (!activeVault) return;
    await activeVault.syncNow({ forceCloud: true, forceFullMirror: true });
    await refreshAll();
    await renderRemoteVaultUi({ forceSessions: true });
    text('vault-settings-message', 'Synchronisation distante terminée.');
  });

  onClick('vault-remote-rotate-token', async () => {
    if (!activeVault || !activeVault.meta?.remoteSync?.enabled) return;
    const activeSess = vaultModules?.peekActiveVaultSession?.();
    const secret = activeSess?.secret || '';
    if (!secret) {
      return text('vault-settings-message', 'Déverrouillez d’abord avec le mot de passe d’équipe pour régénérer le jeton.');
    }
    try {
      const email = activeVault.meta.remoteSync.email;
      const syncToken = await activeVault.getRemoteSyncToken();
      const paramsRes = await remoteJsonFetch('/auth-params', { email });
      if (!paramsRes.ok || !paramsRes.data?.authSalt) {
        return text('vault-settings-message', 'Serveur distant inaccessible.');
      }
      const currentClientAuthKey = await activeVault.crypto.deriveRemoteAuthKey({
        email,
        passphrase: secret,
        authSalt: paramsRes.data.authSalt,
      });
      const res = await remoteJsonFetch('/rotate-sync-token', { currentClientAuthKey }, { syncToken });
      if (!res.ok || !res.data?.syncToken) {
        return text('vault-settings-message', 'Impossible de régénérer le jeton.');
      }
      await activeVault.configureRemoteSync({ enabled: true, email, syncToken: res.data.syncToken });
      if (activeVault.adapter?.kind === 'hybrid') {
        activeVault.adapter.remoteAdapter.syncToken = res.data.syncToken;
        await activeVault.adapter.remoteAdapter.writeMeta(activeVault.meta);
      }
      await renderRemoteVaultUi({ forceSessions: true });
      text('vault-settings-message', 'Jeton de synchronisation régénéré et sessions distantes révoquées.');
    } catch {
      text('vault-settings-message', 'Impossible de régénérer le jeton.');
    }
  });

  onClick('vault-remote-disable', async () => {
    if (!activeVault || !activeVault.meta?.remoteSync?.enabled) return;
    const remoteEmail = activeVault.meta.remoteSync?.email || '';
    const syncToken = await activeVault.getRemoteSyncToken();
    const wasRemoteSession = activeVault.adapter?.kind === 'remote';
    activeVault.stopSyncLoop();
    await activeVault._syncInFlight?.catch?.(() => null);
    await activeVault.flushPendingWrites?.().catch?.(() => null);
    const delRes = await remoteJsonFetch('/account', { notifyEmail: remoteEmail, locale: dashLang() }, { method: 'DELETE', syncToken });
    if (!delRes.ok) {
      if (!activeVault.locked) activeVault.startSyncLoop(3000);
      return text('vault-settings-message', 'Impossible de supprimer la copie distante pour le moment.');
    }
    if (wasRemoteSession) {
      vaultModules?.clearActiveVaultSession?.();
      activeVault.onLock = null;
      activeVault.lock('signout');
      location.assign('/connexion');
      return;
    }
    const localAdapter = underlyingLocalAdapter(activeVault.adapter);
    activeVault.adapter = localAdapter;
    await activeVault.configureRemoteSync({ enabled: false });
    await persistFolderMetaFromVault(activeVault);
    activeVault.startSyncLoop(3000);
    syncVaultPasswordModeUi();
    renderCloudFolderWarning();
    renderVaultStorageMeta();
    await renderRemoteVaultUi({ forceSessions: true });
    text('vault-settings-message', 'Accès à distance désactivé et copie distante supprimée.');
  });
  $('kiosk-transport')?.addEventListener('change', () => {
    if ($('kiosk-lan-field')) $('kiosk-lan-field').hidden = $('kiosk-transport').value !== 'lan';
  });
  onClick('kiosk-save', () => saveKioskConfig(false));
  onClick('kiosk-rotate-token', () => saveKioskConfig(true));
  $('kiosk-copy-link')?.addEventListener('click', () => {
    void copyText($('kiosk-pairing-link')?.href ?? '', 'kiosk-message', 'Lien tablette copié.');
  });
  $('alert-sound-enabled')?.addEventListener('change', () => {
    const prefs = loadIncomingAlertPrefs();
    prefs.sound = Boolean($('alert-sound-enabled')?.checked);
    saveIncomingAlertPrefs(prefs);
  });
  $('alert-desktop-enabled')?.addEventListener('change', async () => {
    const prefs = loadIncomingAlertPrefs();
    const want = Boolean($('alert-desktop-enabled')?.checked);
    if (!want) {
      prefs.desktop = false;
      saveIncomingAlertPrefs(prefs);
      syncIncomingAlertsUi();
      return;
    }
    if (typeof Notification !== 'function') {
      prefs.desktop = false;
      saveIncomingAlertPrefs(prefs);
      syncIncomingAlertsUi();
      return;
    }
    let perm = Notification.permission;
    if (perm === 'default' && typeof Notification.requestPermission === 'function') {
      try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; }
    }
    prefs.desktop = perm === 'granted';
    saveIncomingAlertPrefs(prefs);
    syncIncomingAlertsUi();
  });
  onClick('alert-test-btn', () => {
    const prefs = loadIncomingAlertPrefs();
    if (prefs.sound) playIncomingChime();
    const en = isDashEn();
    if (prefs.desktop && sendDesktopIncomingNotification(null, { isTest: true })) {
      syncIncomingAlertsUi(en ? 'Test alert sent.' : 'Alerte test envoyée.');
    } else if (prefs.sound) {
      syncIncomingAlertsUi(en ? 'Sound test played.' : 'Son de test joué.');
    } else {
      syncIncomingAlertsUi(en ? 'Enable sound or desktop alerts to test.' : 'Activez le son ou la notification de bureau pour tester.');
    }
  });

  onClick('save-case-note', async () => {
    await ingestCaseData();
  });

  // Technician collection, pharmacist evaluation, intervention and follow-ups.
  onClick('vital-add', addVital);
  onClick('tech-confirm-btn', confirmTech);
  onClick('eval-save-btn', saveEvaluation);
  onClick('intervention-save-btn', saveIntervention);
  onClick('new-dossier-validate-btn', validateNewDossier);
  onClick('case-fu-add', addCaseFollowUp);
  onClick('no-followup-btn', async () => {
    const reply = await clinicalFetch({ noFollowUpRequired: true }, 'case-fu-message');
    if (reply) {
      text('case-fu-message', 'Aucun suivi requis.');
      askCompleteConsultation();
    }
  });
  onClick('case-complete-btn', () => {
    void completeSelectedConsultation();
  });
  $('complete-confirm-ok')?.addEventListener('click', () => void completeSelectedConsultation());
  $('complete-confirm-keep')?.addEventListener('click', () => showModal($('complete-confirm-dialog'), false));
  const pmsFormatSelect = $('pms-copy-format');
  const PMS_FORMAT_KEY = 'pharmasoins.pmsCopyFormat.v1';
  if (pmsFormatSelect) {
    try {
      const savedFormat = globalThis.localStorage?.getItem(PMS_FORMAT_KEY);
      if (savedFormat && ['standard', 'compact-pms', 'soap-only'].includes(savedFormat)) {
        pmsFormatSelect.value = savedFormat;
      }
    } catch {}
    pmsFormatSelect.addEventListener('change', () => {
      try { globalThis.localStorage?.setItem(PMS_FORMAT_KEY, pmsFormatSelect.value); } catch {}
    });
  }
  onClick('copy-local-btn', () => {
    const copyFormat = pmsFormatSelect?.value || 'standard';
    const liveAssessment = ($('eval-assessment')?.value ?? '').trim();
    const livePatientSummary = ($('intervention-patient-summary')?.value ?? '').trim();
    const liveAct = $('intervention-act')?.value || selectedCase?.clinical?.intervention?.actType || '';
    const liveInitials = ($('eval-pharm-initials')?.value ?? '').trim();
    const liveClarification = ($('pharmacist-clarification')?.value ?? '').trim();
    const liveClinical = {
      ...(selectedCase?.clinical ?? {}),
      ...(liveClarification ? { pharmacistClarification: liveClarification } : {}),
      evaluation: {
        ...(selectedCase?.clinical?.evaluation ?? {}),
        ...(liveAssessment ? { assessment: liveAssessment } : {}),
        ...(liveInitials ? { pharmInitials: liveInitials } : {}),
      },
      intervention: {
        ...(selectedCase?.clinical?.intervention ?? {}),
        ...(liveAct ? { actType: liveAct } : {}),
        ...(livePatientSummary ? { patientSummary: livePatientSummary } : {}),
      },
    };
    const copiedBase = typeof buildPharmacistNoteCopy === 'function' && selectedCase
      ? buildPharmacistNoteCopy({
          caseCode: selectedCase.caseCode,
          form: selectedCase.form ?? {},
          clinical: liveClinical,
          metrics: metricsFor(selectedCase),
          notes: selectedCase.notes ?? [],
          followUps: selectedCase.followUps ?? [],
          format: copyFormat,
        })
      : (selectedCase?.localCopy ?? '');
    const headerLines = copyFormat === 'soap-only'
      ? []
      : [
          ephemeralPrintHeader.name ? `Patient (local) : ${ephemeralPrintHeader.name}` : '',
          ephemeralPrintHeader.dob ? `DDN (local) : ${ephemeralPrintHeader.dob}` : '',
          ephemeralPrintHeader.ramq ? `NAM/RAMQ (local) : ${ephemeralPrintHeader.ramq}` : '',
          ephemeralPrintHeader.stamp ? `Cachet pharmacie : ${ephemeralPrintHeader.stamp}` : '',
        ].filter(Boolean);
    const copied = headerLines.length ? `${headerLines.join('\n')}\n\n${copiedBase}` : copiedBase;
    const statusMsg = copyFormat === 'compact-pms'
      ? 'Note clinique copiée (format compact — prêt à coller dans votre logiciel).'
      : (copyFormat === 'soap-only' ? 'Note SOAP copiée.' : 'Note clinique copiée.');
    return copyText(copied, 'intervention-message', statusMsg);
  });
  const openCaseClinicalDoc = async (initialTab) => {
    if (!selectedCase) return;
    const ctrl = await ensureClinicalDocsMounted();
    if (!ctrl) return;
    ctrl.open(buildClinicalDocContextFromCase(selectedCase), { initialTab, singleMode: true });
  };
  onClick('intervention-lab-req-btn', () => { void openCaseClinicalDoc('lab'); });
  onClick('intervention-doctor-notice-btn', () => { void openCaseClinicalDoc('doctor'); });
  onClick('case-patient-plan-btn', () => { void openCaseClinicalDoc('patient'); });
  onClick('ai-refs-toolbox-btn', () => { void openToolboxDialog(); });
  onClick('ai-claimability-detail-btn', () => { openClaimabilityDetailDialog(); });
  onClick('claimability-detail-close', () => showModal($('claimability-detail-dialog'), false));
  onClick('claimability-detail-ok', () => showModal($('claimability-detail-dialog'), false));
  $('claimability-detail-dialog')?.addEventListener('click', (event) => {
    if (event.target === $('claimability-detail-dialog')) showModal($('claimability-detail-dialog'), false);
  });
  $('case-more-actions')?.addEventListener('click', (event) => {
    if (event.target?.closest?.('button')) {
      const det = $('case-more-actions');
      if (det) det.open = false;
    }
  });
  onClick('case-ping-team-btn', async () => {
    if (!selectedCase) return;
    const id = selectedCase.form?.identity ?? {};
    const label = `${id.firstName ?? ''} ${id.lastName ?? ''}`.trim() || selectedCase.caseCode || 'Consultation';
    await pingTeamForRecord({
      kind: 'consultation',
      recordId: selectedCase.id,
      caseId: selectedCase.id,
      label,
      meta: selectedCase.caseCode || selectedCase.reason || '',
    });
  });
  onClick('case-agenda-link-btn', async () => {
    if (!selectedCase) return;
    const id = selectedCase.form?.identity ?? {};
    const label = `${id.firstName ?? ''} ${id.lastName ?? ''}`.trim() || selectedCase.caseCode || 'Consultation';
    await pingTeamForRecord({
      kind: 'consultation',
      recordId: selectedCase.id,
      caseId: selectedCase.id,
      label,
      meta: selectedCase.caseCode || selectedCase.reason || '',
    }, { dueDate: dayKey(new Date()) });
  });
  $('eval-assessment')?.addEventListener('input', () => {
    syncUnverifiedReviewBanner('eval-unverified-banner', $('eval-assessment')?.value ?? '');
  });
  $('followup-act-note')?.addEventListener('input', () => {
    syncUnverifiedReviewBanner('followup-unverified-banner', $('followup-act-note')?.value ?? '');
  });
  onClick('copy-patient-summary-btn', () => {
    const summary = ($('intervention-patient-summary')?.value ?? '').trim();
    if (!summary) return text('intervention-message', 'Aucun résumé patient à copier.');
    if (UNVERIFIED_TRACE_MARKER_RE.test(summary)) {
      UNVERIFIED_TRACE_MARKER_RE.lastIndex = 0;
      return text(
        'intervention-message',
        isDashEn()
          ? 'Copy blocked: verify and remove [UNVERIFIED — NOT IN MCP TRACE] markers before sharing with the patient.'
          : 'Copie bloquée : vérifiez et retirez les mentions [NON VÉRIFIÉ — HORS TRACE] avant de remettre au patient.',
      );
    }
    return copyText(summary, 'intervention-message', 'Résumé patient copié.');
  });
  onClick('copy-ai-btn', () => copyText(
    selectedCase?.aiBriefText ?? selectedCase?.aiBrief?.text ?? buildDepersonalizedPreviewText(selectedCase),
    'intervention-message',
    'Résumé clinique copié.',
  ));
  for (const collapseBtn of document.querySelectorAll?.('.stage-collapse-btn[data-collapse-section]') ?? []) {
    collapseBtn.addEventListener('click', () => {
      const targetId = collapseBtn.dataset.collapseSection;
      const section = $(targetId);
      if (!section) return;
      const nextCollapsed = !section.classList?.contains('is-collapsed');
      setStageCollapsed(targetId, nextCollapsed);
      if (!nextCollapsed) {
        section.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }
  onClick('email-summary-btn', async () => {
    if (!selected) return;
    const reply = await api('pharmacy-case-email-summary', { id: selected, origin: location.origin });
    text('intervention-message', reply?.ok ? 'Lien du résumé envoyé au patient.' : 'Envoi impossible.');
  });
  onClick('patient-split-btn', async () => {
    if (!selected) return;
    const id = selected;
    const reply = await api('pharmacy-case-patient-link', { id, split: true });
    if (reply?.ok) {
      await refreshAll();
      await openCase(id);
      renderPatientsPanel();
      result('Dossier dissocié.', true);
    }
  });
  $('patient-link-search')?.addEventListener('input', renderPatientLinkResults);
  $('patients-search')?.addEventListener('input', renderPatientsPanel);
  $('patients-category-filter')?.addEventListener('change', renderPatientsPanel);
  $('patient-dossier-close')?.addEventListener('click', () => {
    patientDossierKey = '';
    renderPatientDossierDrawer(null);
  });
  onClick('patient-dossier-export-json', async () => {
    if (!activeVault || !currentPatientDossierEntry) return;
    const en = dashLang() === 'en';
    try {
      const { json, bundle } = await activeVault.exportPatientPortabilityJson(
        criteriaForPatientEntry(currentPatientDossierEntry),
        { recipient: `${currentPatientDossierEntry.name || 'Patient'} (portabilité Loi 25 / LRSSS)` },
      );
      const file = `pharmasoins-dossier-patient-${dayKey(new Date())}.json`;
      downloadBackupFile(json, file, 'application/json;charset=utf-8');
      renderVaultStaffAndAuditUi();
      text(
        'patient-dossier-rights-status',
        en
          ? `Exported ${bundle.counts.cases} consultation(s) to ${file} and logged in audit + s. 265 register.`
          : `Dossier exporté (${file} · ${bundle.counts.cases} consultation(s)) et consigné au journal d’audit et au registre art. 265.`,
      );
    } catch {
      text('patient-dossier-rights-status', en ? 'Unable to export patient record.' : 'Impossible d’exporter ce dossier patient.');
    }
  });
  onClick('patient-dossier-print-access', async () => {
    if (!activeVault || !currentPatientDossierEntry) return;
    const en = dashLang() === 'en';
    try {
      const { bundle } = await activeVault.recordPatientAccessPrint(
        criteriaForPatientEntry(currentPatientDossierEntry),
        { recipient: `${currentPatientDossierEntry.name || 'Patient'} (copie imprimée d’accès)` },
      );
      renderVaultStaffAndAuditUi();
      printPatientAccessSheet(bundle);
      text(
        'patient-dossier-rights-status',
        en
          ? `Printable patient copy prepared (${bundle.counts.cases} consultation(s)) and logged.`
          : `Copie d’accès préparée pour impression (${bundle.counts.cases} consultation(s)) et consignée aux registres.`,
      );
    } catch {
      text('patient-dossier-rights-status', en ? 'Unable to print patient copy.' : 'Impossible de préparer la copie d’accès.');
    }
  });
  onClick('patient-dossier-new-rights-req', () => {
    if (!currentPatientDossierEntry) return;
    setSettingsTab('storage');
    const details = $('vault-rights-requests-details');
    if (details) {
      details.open = true;
      details.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
    if ($('vault-rights-patient')) {
      $('vault-rights-patient').value = currentPatientDossierEntry.name || '';
      $('vault-rights-patient').dataset.patientKey = currentPatientDossierEntry.key || '';
      $('vault-rights-patient').focus?.();
    }
    if ($('vault-rights-date') && !$('vault-rights-date').value) {
      $('vault-rights-date').value = dayKey(new Date());
    }
  });
  $('lab-search')?.addEventListener('input', renderLabPanelBody);
  $('lab-date')?.addEventListener('change', () => {
    const nextDate = ($('lab-date')?.value ?? '').trim();
    if (!validIsoDate(nextDate)) return;
    for (const rowDate of document.querySelectorAll?.('#lab-panel-body input[data-lab-date-row]') ?? []) {
      rowDate.value = nextDate;
      delete rowDate.dataset?.dateInvalid;
      rowDate.removeAttribute?.('aria-invalid');
    }
    const existing = currentCaseLabs();
    if (existing.length && selectedCase) {
      selectedCase.clinical = {
        ...(selectedCase.clinical ?? {}),
        labs: existing.map((item) => ({ ...item, collectedOn: nextDate })),
      };
      renderLabs(currentCaseLabs());
      renderCalcScores(selectedCase);
      scheduleLabsSave();
    }
  });

  for (const btn of document.querySelectorAll?.('#vital-kind-group button[data-vital-kind]') ?? []) {
    btn.addEventListener('click', () => setVitalKind(btn.dataset.vitalKind));
  }

  for (const id of ['tech-weight', 'tech-height']) {
    $(id)?.addEventListener('input', () => {
      syncTechBiometricsDetails(selectedCase, { resetOpen: false });
      syncTechComplementsDetails(selectedCase);
      renderTechValidationAlerts(selectedCase);
      renderCalcScores(selectedCase);
    });
    $(id)?.addEventListener('change', () => {
      syncTechBiometricsDetails(selectedCase, { resetOpen: false });
      syncTechComplementsDetails(selectedCase);
      renderTechValidationAlerts(selectedCase);
      renderCalcScores(selectedCase);
      scheduleBiometricsSave();
    });
  }
  $('tech-collecte-tabs')?.addEventListener('click', (event) => {
    const tab = event.target?.closest?.('[role="tab"][data-collecte-tab]');
    if (!tab) return;
    setCollecteTab(tab.dataset.collecteTab);
  });
  $('intervention-patient-summary')?.addEventListener('input', () => {
    syncPatientSummaryBadge(selectedCase);
  });

  $('eval-template-select')?.addEventListener('change', (event) => {
    applyEvaluationTemplate(event.target.value);
  });
  for (const btn of document.querySelectorAll?.('#eval-template-bar button[data-eval-template]') ?? []) {
    btn.addEventListener('click', () => applyEvaluationTemplate(btn.dataset.evalTemplate));
  }
  $('eval-tpl-replace')?.addEventListener('click', () => commitEvaluationTemplate(pendingTemplateKey, 'replace'));
  $('eval-tpl-append')?.addEventListener('click', () => commitEvaluationTemplate(pendingTemplateKey, 'append'));
  $('eval-tpl-cancel')?.addEventListener('click', () => {
    pendingTemplateKey = '';
    if ($('eval-template-confirm')) $('eval-template-confirm').hidden = true;
    updateEvalTemplateButtons(activeEvalTemplate);
  });
  $('print-case-btn')?.addEventListener('click', () => printCaseSummary({ asPdf: false }));
  $('export-case-pdf-btn')?.addEventListener('click', () => printCaseSummary({ asPdf: true }));
  $('ai-preview-btn')?.addEventListener('click', () => {
    if (!selectedCase) return;
    if ($('ai-brief-preview')) {
      $('ai-brief-preview').textContent = buildDepersonalizedPreviewText(selectedCase);
    }
    text('ai-preview-copy-status', '');
    showModal($('ai-preview-dialog'), true);
    $('ai-preview-close-btn')?.focus?.({ preventScroll: true });
  });
  $('ai-preview-copy-btn')?.addEventListener('click', () => {
    void copyText($('ai-brief-preview')?.textContent ?? '', 'ai-preview-copy-status', 'Aperçu copié.');
  });
  $('ai-preview-close-btn')?.addEventListener('click', () => showModal($('ai-preview-dialog'), false));
  $('ai-preview-dialog')?.addEventListener('click', (event) => {
    if (event.target === $('ai-preview-dialog')) showModal($('ai-preview-dialog'), false);
  });

  $('ai-analysis-cancel-btn')?.addEventListener('click', () => {
    currentAiRequestSeq += 1;
    abortActiveCaseRequests();
    if ($('pharmacist-reanalyze-btn')) $('pharmacist-reanalyze-btn').disabled = false;
    text('ai-panel-status', 'Analyse annulée.');
  });
  $('eval-ai-generate-btn')?.addEventListener('click', async () => {
    if (!selected || !selectedCase) return;
    const caseId = selected;
    const openSeq = caseOpenSeq;
    const btn = $('eval-ai-generate-btn');
    if (btn) btn.disabled = true;
    const stopSpinner = startInlineAiSpinner('eval-message', 'Rédaction clinique en cours…');
    try {
      const targetLang = dashLang();
      if (!caseTranslationCache.has(caseTranslationKey(caseId, targetLang))) {
        await ensureCaseTranslation(caseId, targetLang, openSeq);
        if (selected !== caseId || openSeq !== caseOpenSeq) return;
      }
      const reply = await callZeroPiiAssist('evaluation', {
        template: activeEvalTemplate || getDefaultEvalTemplate(),
        evalNotes: $('eval-assessment')?.value ?? '',
        assessment: $('eval-assessment')?.value ?? '',
        selectedPlan: [],
      }, selectedCase, { signal: activeCaseAbortController?.signal });
      if (selected !== caseId || openSeq !== caseOpenSeq) return;
      const draft = formatEvaluationDraft(reply);
      if (reply?.ok && draft && $('eval-assessment')) {
        $('eval-assessment').value = draft;
        activeEvalTemplate = reply.template || activeEvalTemplate || getDefaultEvalTemplate();
        updateEvalTemplateButtons(activeEvalTemplate);
        if (reply.actType && INTERVENTION_ACT_LABELS[reply.actType] && $('intervention-act')) {
          $('intervention-act').value = reply.actType;
        }
        if ($('intervention-patient-summary') && reply.patientSummary) {
          $('intervention-patient-summary').value = reply.patientSummary;
          syncPatientSummaryBadge(selectedCase);
        }
        if (reply.followUpSuggestion) {
          applyMergedFollowUpSuggestion(reply.followUpSuggestion, caseId);
        }
        text('eval-message', 'Ébauche générée avec résumé patient — révisez avant d’enregistrer.');
      } else {
        text('eval-message', takeAiFailureMessage('Impossible de générer l’ébauche IA.'));
      }
    } finally {
      stopSpinner();
      if (btn && (!selected || selected === caseId)) btn.disabled = false;
    }
  });
  $('intervention-ai-draft-btn')?.addEventListener('click', async () => {
    if (!selected || !selectedCase) return;
    const caseId = selected;
    const openSeq = caseOpenSeq;
    const btn = $('intervention-ai-draft-btn');
    if (btn) btn.disabled = true;
    const stopSpinner = startInlineAiSpinner('intervention-message', 'Rédaction du résumé patient…');
    try {
      const targetLang = dashLang();
      if (!caseTranslationCache.has(caseTranslationKey(caseId, targetLang))) {
        await ensureCaseTranslation(caseId, targetLang, openSeq);
        if (selected !== caseId || openSeq !== caseOpenSeq) return;
      }
      const assessment = $('eval-assessment')?.value ?? '';
      const reply = await callZeroPiiAssist('intervention', {
        template: activeEvalTemplate || getDefaultEvalTemplate(),
        assessment,
        evalNotes: assessment,
        interventionNotes: selectedCase?.clinical?.intervention?.summary ?? '',
        existingPatientSummary: $('intervention-patient-summary')?.value ?? '',
        ...(assessment.trim() ? { finalNoteExisting: assessment } : {}),
        selectedPlan: [],
      }, selectedCase, { signal: activeCaseAbortController?.signal });
      if (selected !== caseId || openSeq !== caseOpenSeq) return;
      if (reply?.ok) {
        const actVal = reply.actType && INTERVENTION_ACT_LABELS[reply.actType] ? reply.actType : 'consultation';
        if ($('intervention-act')) $('intervention-act').value = actVal;
        const finalized = String(reply.finalizedNote ?? '').trim();
        if (!assessment.trim() && finalized && $('eval-assessment')) {
          $('eval-assessment').value = finalized;
          text('eval-message', 'Note finalisée par IA — révisez avant d’enregistrer.');
        }
        if ($('intervention-patient-summary') && reply.patientSummary) {
          $('intervention-patient-summary').value = reply.patientSummary;
          syncPatientSummaryBadge(selectedCase);
        }
        if (reply.followUpSuggestion) {
          applyMergedFollowUpSuggestion(reply.followUpSuggestion, caseId);
        }
        text('intervention-message', 'Résumé patient et acte suggérés.');
      } else {
        text('intervention-message', takeAiFailureMessage('Impossible de générer le résumé patient.'));
      }
    } finally {
      stopSpinner();
      if (btn && (!selected || selected === caseId)) btn.disabled = false;
    }
  });
  $('followup-ai-edit-btn')?.addEventListener('click', () => {
    const wrap = $('followup-ai-edit-wrap');
    const btn = $('followup-ai-edit-btn');
    if (!wrap) return;
    const nextOpen = wrap.hidden;
    wrap.hidden = !nextOpen;
    btn?.setAttribute('aria-expanded', String(nextOpen));
    if (nextOpen) $('followup-ai-edit-input')?.focus?.({ preventScroll: true });
  });
  $('followup-ai-edit-input')?.addEventListener('input', () => {
    followupAiEditDirty = true;
  });
  $('followup-ai-apply-btn')?.addEventListener('click', async () => {
    if (!selected || !selectedCase) return;
    const caseId = selected;
    const openSeq = caseOpenSeq;
    if (!ensureFollowUpIdentity(selectedCase)) {
      const manual = $('case-fu-manual-details');
      if (manual) manual.open = true;
      const alertBox = $('case-fu-missing-alert');
      if (alertBox) {
        alertBox.textContent = 'Identité ou téléphone/RAMQ manquant au dossier pour planifier le suivi.';
        alertBox.hidden = false;
      }
      text('case-fu-message', 'Complétez l’identité du patient avant de planifier.');
      $('case-fu-date')?.focus?.();
      return;
    }
    const btn = $('followup-ai-apply-btn');
    if (btn) btn.disabled = true;
    try {
      if (followupAiEditDirty || !pendingAiFollowUpItems.length) {
        text('case-fu-message', 'Planification du suivi (IA)…');
        const naturalRequest = $('followup-ai-edit-input')?.value.trim() || '';
        const reply = await callZeroPiiAssist('followup', {
          naturalRequest,
          assessment: $('eval-assessment')?.value ?? '',
          evalNotes: $('eval-assessment')?.value ?? '',
          interventionNotes: selectedCase?.clinical?.intervention?.summary ?? '',
          finalizedIntervention: $('eval-assessment')?.value || selectedCase?.clinical?.intervention?.summary || '',
          patientSummary: $('intervention-patient-summary')?.value ?? '',
        }, selectedCase, { signal: activeCaseAbortController?.signal });
        if (selected !== caseId || openSeq !== caseOpenSeq) return;
        let items = reply?.ok ? normalizeFollowUpAiItems(reply) : [];
        if (!items.length && naturalRequest && !reply?.ok) {
          items = localFollowUpPlanFromText(naturalRequest);
        }
        if (items.length) {
          const created = await createCaseFollowUpItems(items, 'case-fu-message');
          if (!created || selected !== caseId || openSeq !== caseOpenSeq) return;
          pendingAiFollowUpItems = [];
          followupAiEditDirty = false;
          await refreshAll();
          if (selected !== caseId || openSeq !== caseOpenSeq) return;
          await openCase(caseId, { preserveScroll: true });
          if (selected !== caseId) return;
          renderFollowUpAiItems(items);
          if ($('followup-ai-box')) $('followup-ai-box').hidden = false;
          if ($('followup-ai-edit-wrap')) $('followup-ai-edit-wrap').hidden = true;
          if ($('followup-ai-edit-btn')) $('followup-ai-edit-btn').setAttribute('aria-expanded', 'false');
          text('followup-ai-rationale', `${reply?.rationale || 'Suivi planifié par IA.'}`);
          text('case-fu-message', 'Suivi(s) enregistré(s) dans l’horaire.');
          result('Suivi(s) enregistré(s) dans l’horaire.', true);
          return;
        }
        if (reply?.ok && reply.recommended === false) {
          const saved = await clinicalFetch({ noFollowUpRequired: true }, 'case-fu-message');
          if (selected !== caseId || openSeq !== caseOpenSeq) return;
          if (saved) {
            text('case-fu-message', 'Aucun suivi requis.');
            askCompleteConsultation();
          }
          return;
        }
        text('case-fu-message', reply?.ok ? 'Aucun suivi n’a pu être généré.' : takeAiFailureMessage('Génération IA indisponible — utilisez la planification manuelle.'));
        return;
      }

      const items = pendingAiFollowUpItems.slice();
      const created = await createCaseFollowUpItems(items, 'case-fu-message');
      if (!created || selected !== caseId || openSeq !== caseOpenSeq) return;
      pendingAiFollowUpItems = [];
      followupAiEditDirty = false;
      await refreshAll();
      if (selected !== caseId || openSeq !== caseOpenSeq) return;
      await openCase(caseId, { preserveScroll: true });
      if (selected !== caseId) return;
      renderFollowUpAiItems(items);
      if ($('followup-ai-box')) $('followup-ai-box').hidden = false;
      if ($('followup-ai-edit-wrap')) $('followup-ai-edit-wrap').hidden = true;
      if ($('followup-ai-edit-btn')) $('followup-ai-edit-btn').setAttribute('aria-expanded', 'false');
      text('case-fu-message', 'Suivi(s) enregistré(s) dans l’horaire.');
      result('Suivi(s) enregistré(s) dans l’horaire.', true);
    } finally {
      if (btn && (!selected || selected === caseId)) btn.disabled = false;
    }
  });
  $('case-fu-date')?.addEventListener('input', () => {
    markTableauFieldInvalid($('case-fu-date'), false);
    if ($('case-fu-missing-alert')) $('case-fu-missing-alert').hidden = true;
  });
  $('pharmacist-reanalyze-btn')?.addEventListener('click', async () => {
    if (!selected) return;
    const caseId = selected;
    const openSeq = caseOpenSeq;
    const clar = ($('pharmacist-clarification')?.value ?? '').trim();
    await clinicalFetch({ pharmacistClarification: clar }, 'pharmacist-dictate-status', { quiet: true });
    if (selected !== caseId || openSeq !== caseOpenSeq) return;
    await requestAiAnalysisForSelected({ caseId, openSeq, force: true, isReanalyze: true });
  });

  $('settings-qr-open')?.addEventListener('click', () => {
    showModal($('settings-qr-dialog'), true);
    void renderSettingsQrStudio();
  });
  $('settings-qr-close')?.addEventListener('click', () => showModal($('settings-qr-dialog'), false));

  $('toolbox-open')?.addEventListener('click', () => {
    void openToolboxDialog();
  });
  $('toolbox-close')?.addEventListener('click', () => showModal($('toolbox-dialog'), false));
  $('toolbox-search')?.addEventListener('input', () => {
    toolboxShowAll = false;
    renderToolboxQuickTopics();
    renderToolboxResults();
  });
  $('toolbox-search-clear')?.addEventListener('click', () => {
    if ($('toolbox-search')) $('toolbox-search').value = '';
    toolboxShowAll = false;
    renderToolboxQuickTopics();
    renderToolboxResults();
    $('toolbox-search')?.focus?.();
  });
  $('toolbox-authority-filter')?.addEventListener('change', () => {
    toolboxShowAll = false;
    renderToolboxResults();
  });
  $('toolbox-access-filter')?.addEventListener('change', () => {
    toolboxShowAll = false;
    renderToolboxResults();
  });
  $('toolbox-reset-filters')?.addEventListener('click', () => {
    if ($('toolbox-search')) $('toolbox-search').value = '';
    if ($('toolbox-authority-filter')) $('toolbox-authority-filter').value = 'all';
    if ($('toolbox-access-filter')) $('toolbox-access-filter').value = 'all';
    toolboxActiveCategory = 'all';
    toolboxShowAll = false;
    renderToolboxQuickTopics();
    renderToolboxCategories();
    renderToolboxResults();
  });
  $('toolbox-jump-add')?.addEventListener('click', () => {
    const det = $('toolbox-add-details');
    if (det) {
      det.open = true;
      det.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    $('toolbox-custom-title')?.focus?.();
  });
  $('toolbox-show-all-btn')?.addEventListener('click', () => {
    toolboxShowAll = true;
    renderToolboxResults();
  });
  $('toolbox-custom-add-btn')?.addEventListener('click', async () => {
    await ensureToolboxLoaded();
    if (!toolboxModule) return;
    const candidate = {
      title: ($('toolbox-custom-title')?.value ?? '').trim(),
      authority: ($('toolbox-custom-authority')?.value ?? '').trim(),
      url: ($('toolbox-custom-url')?.value ?? '').trim(),
      summary: ($('toolbox-custom-summary')?.value ?? '').trim(),
    };
    const check = toolboxModule.validateLocalReferenceEntry(candidate);
    if (!check.ok) {
      text('toolbox-custom-status', 'Titre, organisme et lien https:// valides sans renseignement personnel requis.');
      return;
    }
    const entry = {
      title: candidate.title,
      authority: candidate.authority || 'Pharmacie locale',
      url: candidate.url,
      ...(candidate.summary ? { summary: candidate.summary, tags: [candidate.summary] } : {}),
    };
    const existing = readLocalToolboxRefs().filter((item) => item?.url !== entry.url);
    existing.unshift(entry);
    writeLocalToolboxRefs(existing);
    if ($('toolbox-custom-title')) $('toolbox-custom-title').value = '';
    if ($('toolbox-custom-authority')) $('toolbox-custom-authority').value = '';
    if ($('toolbox-custom-url')) $('toolbox-custom-url').value = '';
    if ($('toolbox-custom-summary')) $('toolbox-custom-summary').value = '';
    if ($('toolbox-search')) $('toolbox-search').value = '';
    if ($('toolbox-access-filter')) $('toolbox-access-filter').value = 'all';
    toolboxActiveCategory = 'local';
    renderToolboxCategories();
    renderToolboxResults();
    text('toolbox-custom-status', 'Référence ajoutée localement dans « Vos références ».');
  });
  $('toolbox-custom-upload-btn')?.addEventListener('click', async () => {
    const input = $('toolbox-custom-file');
    const file = input?.files?.[0] ?? null;
    if (!file) {
      text('toolbox-upload-status', 'Choisissez un fichier à téléverser.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      text('toolbox-upload-status', 'Fichier trop volumineux (max 5 Mo).');
      return;
    }
    if (!activeVault) {
      text('toolbox-upload-status', 'Le téléversement exige un dossier local synchronisé (Paramètres → Dossier local).');
      return;
    }
    const title = ($('toolbox-custom-title')?.value ?? '').trim() || file.name;
    text('toolbox-upload-status', 'Chiffrement et ajout au dossier synchronisé…');
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const reply = await api('pharmacy-reference-add', {
        title,
        authority: ($('toolbox-custom-authority')?.value ?? '').trim(),
        summary: ($('toolbox-custom-summary')?.value ?? '').trim(),
        fileName: file.name,
        mimeType: file.type,
        dataUrl,
      });
      if (!reply?.ok) {
        text('toolbox-upload-status', reply?.code === 'reference-quota' ? 'Limite de références atteinte.' : 'Téléversement impossible.');
        return;
      }
      if (input) input.value = '';
      if ($('toolbox-custom-title')) $('toolbox-custom-title').value = '';
      if ($('toolbox-custom-authority')) $('toolbox-custom-authority').value = '';
      if ($('toolbox-custom-summary')) $('toolbox-custom-summary').value = '';
      if ($('toolbox-search')) $('toolbox-search').value = '';
      if ($('toolbox-access-filter')) $('toolbox-access-filter').value = 'all';
      toolboxActiveCategory = 'local';
      renderToolboxCategories();
      renderToolboxResults();
      text('toolbox-upload-status', 'Fichier ajouté au dossier synchronisé.');
    } catch {
      text('toolbox-upload-status', 'Téléversement impossible.');
    }
  });

  $('workspace-mode-badge')?.addEventListener('click', () => openProductionSetupCard());
  $('public-mode-setup-btn')?.addEventListener('click', () => openProductionSetupCard());
  $('wiz-migrate-test-btn')?.addEventListener('click', () => {
    void migrateTestVaultToSharedFolder('production-setup-status');
  });
  $('wiz-pharmacy-save-btn')?.addEventListener('click', () => {
    void saveWizardPharmacyName();
  });
  $('wiz-pharmacy-name')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveWizardPharmacyName();
    }
  });
  $('wiz-ai-choice-off')?.addEventListener('click', () => {
    saveSelfHostedConfig({
      mode: AI_MODE_DISABLED,
      baseUrl: '',
      model: '',
      apiKey: '',
      publicHostDpaConfirmed: false,
    }, safeStorage('localStorage'), safeStorage('sessionStorage'));
    renderWizardAiChoice('off');
    syncAiSettingsUi();
    text('production-setup-status', isDashEn()
      ? 'External AI disabled — local clinical protocols offline only.'
      : 'IA externe désactivée — protocoles cliniques locaux hors ligne seulement.');
  });
  $('wiz-ai-choice-cql')?.addEventListener('click', () => {
    renderWizardAiChoice('cql');
    text('production-setup-status', '');
  });
  $('wiz-ai-choice-local')?.addEventListener('click', () => {
    renderWizardAiChoice('local');
    text('production-setup-status', '');
  });
  $('prod-cql-draft-email-btn')?.addEventListener('click', () => openCqlRequestDraft('production-setup-status'));
  $('prod-cql-copy-req-btn')?.addEventListener('click', () => {
    const draft = buildCurrentPharmacyCqlRequestDraft();
    void copyText(draft.fullText, 'production-setup-status', isDashEn() ? 'Pre-filled CQL request copied.' : 'Demande d’entente CQL copiée.');
  });
  $('wiz-cql-dpa-signed')?.addEventListener('change', async (event) => {
    const signed = Boolean(event.target?.checked);
    await persistByokPatch({ cqlDpaSigned: signed });
    text('production-setup-status', signed
      ? (isDashEn() ? 'CQL agreement confirmation saved.' : 'Confirmation de l’entente CQL enregistrée.')
      : '');
  });
  $('wiz-cql-test-btn')?.addEventListener('click', async () => {
    const cfg = normalizeByokConfig({
      cqlEnabled: true,
      cqlDpaSigned: Boolean($('wiz-cql-dpa-signed')?.checked),
      cqlApiKey: String($('wiz-cql-key')?.value ?? '').trim(),
      cqlEndpoint: CQL_BYOK_DEFAULT_ENDPOINT,
      cqlClinicCacheSalt: getByokState().cqlClinicCacheSalt || generateClinicCacheSalt(),
    });
    text('production-setup-status', isDashEn() ? 'Testing CQL Canada connection…' : 'Vérification de la connexion CQL Canada…');
    const res = await testCqlByokConnection(cfg);
    if (res.sovereignUnavailable) showCql503Banner(res.messageFr);
    else if (res.ok) hideCql503Banner();
    setStatusTone('production-setup-status', res.tone || (res.ok ? 'ok' : 'error'));
    text('production-setup-status', isDashEn() ? (res.messageEn || res.messageFr) : res.messageFr);
  });
  $('wiz-cql-save-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    if (activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('hostedAi')) {
      setStatusTone('production-setup-status', 'error');
      openComplianceSignDialog({ requiredScope: 'hostedAi', onSigned: () => syncProductionSetupUi() });
      return text('production-setup-status', en
        ? 'Sign the bilateral pharmacy compliance agreement before activating direct CQL Canada AI.'
        : 'Signez d’abord l’entente bilatérale de conformité avant d’activer votre compte CQL Canada.');
    }
    const dpaSigned = Boolean($('wiz-cql-dpa-signed')?.checked);
    const key = String($('wiz-cql-key')?.value ?? '').trim();
    if (!dpaSigned) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en
        ? 'Send the agreement request to CQL Canada and check the confirmation box first (step 1).'
        : 'Envoyez d’abord la demande d’entente à CQL Canada et cochez la confirmation de signature (étape 1).');
    }
    if (!key) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'Enter your CQL access key first.' : 'Entrez votre clé d’accès CQL avant d’enregistrer.');
    }
    saveSelfHostedConfig({ mode: AI_MODE_MANAGED, baseUrl: '', model: '', apiKey: '', publicHostDpaConfirmed: false }, safeStorage('localStorage'), safeStorage('sessionStorage'));
    await persistByokPatch({ cqlEnabled: true, localEnabled: false, cqlApiKey: key, cqlDpaSigned: true, cqlEndpoint: CQL_BYOK_DEFAULT_ENDPOINT });
    syncAiSettingsUi();
    setStatusTone('production-setup-status', 'ok');
    text('production-setup-status', en ? 'CQL Canada account saved and ready.' : 'Compte CQL Canada enregistré et prêt.');
  });
  $('wiz-local-detect-btn')?.addEventListener('click', async () => {
    const endpoint = String($('wiz-local-url')?.value ?? '').trim() || LOCAL_BYOK_DEFAULT_ENDPOINT;
    text('production-setup-status', isDashEn() ? 'Detecting local models…' : 'Détection des modèles locaux…');
    const res = await fetchLocalByokModels(endpoint, {});
    if (!res.ok) return text('production-setup-status', res.message);
    const list = $('wiz-local-models-list');
    if (list) list.replaceChildren(...res.models.map((id) => { const o = document.createElement('option'); o.value = id; return o; }));
    if (res.models.length && $('wiz-local-model') && !$('wiz-local-model').value.trim()) $('wiz-local-model').value = res.models[0];
    text('production-setup-status', res.models.length
      ? `${res.models.length} modèle(s) détecté(s) : ${res.models.slice(0, 5).join(', ')}.`
      : 'Serveur joignable, aucun modèle retourné.');
  });
  $('wiz-local-test-btn')?.addEventListener('click', async () => {
    const cfg = normalizeByokConfig({
      localEnabled: true,
      localEndpoint: String($('wiz-local-url')?.value ?? '').trim() || LOCAL_BYOK_DEFAULT_ENDPOINT,
      localModel: String($('wiz-local-model')?.value ?? '').trim(),
    });
    text('production-setup-status', isDashEn() ? 'Testing local AI…' : 'Test de l’IA locale…');
    const res = await testLocalByokConnection(cfg);
    if (res.ok && res.model && $('wiz-local-model') && !$('wiz-local-model').value.trim()) $('wiz-local-model').value = res.model;
    text('production-setup-status', res.messageFr);
  });
  $('wiz-local-save-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    const baseUrl = normalizeEndpointUrl(String($('wiz-local-url')?.value ?? '').trim() || LOCAL_BYOK_DEFAULT_ENDPOINT);
    const model = String($('wiz-local-model')?.value ?? '').trim();
    if (classifyEndpointTier(baseUrl) !== 'local' && classifyEndpointTier(baseUrl) !== 'lan') {
      return text('production-setup-status', en ? 'Enter a valid local address (http://localhost:11434/v1).' : 'Entrez une adresse locale valide (ex. http://localhost:11434/v1).');
    }
    if (!model) {
      return text('production-setup-status', en ? 'Enter a local model name (e.g. llama3.2).' : 'Indiquez un nom de modèle local (ex. llama3.2).');
    }
    saveSelfHostedConfig({ mode: AI_MODE_SELF_HOSTED, baseUrl, model, apiKey: '', publicHostDpaConfirmed: false }, safeStorage('localStorage'), safeStorage('sessionStorage'));
    await persistByokPatch({ localEnabled: false, cqlEnabled: false });
    syncAiSettingsUi();
    text('production-setup-status', en ? `Local AI saved (${model}).` : `IA locale enregistrée (${model}).`);
  });
  $('wiz-email-client')?.addEventListener('change', async (event) => {
    const prefRaw = String(event.target?.value ?? 'mailto').trim().toLowerCase();
    await persistByokPatch({ emailClientPref: EMAIL_CLIENT_PREFS.includes(prefRaw) ? prefRaw : 'mailto' });
  });
  $('wiz-email-sender')?.addEventListener('change', async (event) => {
    const senderRaw = String(event.target?.value ?? '').trim();
    if (senderRaw && !/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]{2,}$/.test(senderRaw)) {
      return text('production-setup-status', isDashEn() ? 'Invalid email address.' : 'Adresse courriel invalide.');
    }
    await persistByokPatch({ pharmacySenderEmail: senderRaw });
    text('production-setup-status', isDashEn() ? 'Pharmacy email saved.' : 'Courriel de la pharmacie enregistré.');
  });
  $('wiz-sms-provider')?.addEventListener('change', async (event) => {
    const next = String(event.target?.value ?? 'none');
    renderWizardSmsCreds(next);
    if (next === 'none') {
      selectedSmsProviderDraft = 'none';
      await persistByokPatch({ smsProvider: 'none', telnyxEnabled: false });
      text('production-setup-status', isDashEn() ? 'Copy & paste SMS active.' : 'Mode SMS copier-coller actif.');
    }
  });
  $('wiz-sms-save-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    const provider = String($('wiz-sms-provider')?.value ?? 'none');
    const smsUsername = String($('wiz-sms-username')?.value ?? '').trim();
    const smsApiKey = String($('wiz-sms-key')?.value ?? '').trim();
    const rawFrom = String($('wiz-sms-from')?.value ?? '').trim();
    const normalizedFrom = rawFrom ? (normalizeCanadianE164(rawFrom) || rawFrom) : '';
    if (provider === 'pingram' && !smsApiKey) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'Pingram access key required.' : 'Clé d’accès Pingram requise.');
    }
    if (provider === 'clicksend' && (!smsUsername || !smsApiKey)) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'ClickSend username and key required.' : 'Identifiant et clé ClickSend requis.');
    }
    if (provider === 'voipms' && (!smsUsername || !smsApiKey || !normalizedFrom)) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'VoIP.ms email, password and number required.' : 'Courriel, mot de passe et numéro VoIP.ms requis.');
    }
    if (provider === 'telnyx' && (!smsApiKey || !normalizedFrom)) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'Telnyx key and Canadian number required.' : 'Clé Telnyx et numéro canadien requis.');
    }
    if ((provider === 'telnyx' || provider === 'voipms') && !normalizeCanadianE164(rawFrom)) {
      setStatusTone('production-setup-status', 'error');
      return text('production-setup-status', en ? 'Invalid Canadian phone number (e.g. +15145550199).' : 'Numéro canadien invalide (ex. +15145550199).');
    }
    if (provider !== 'none' && activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('smsLink')) {
      setStatusTone('production-setup-status', 'error');
      openComplianceSignDialog({ requiredScope: 'smsLink', onSigned: () => syncProductionSetupUi() });
      return text('production-setup-status', en
        ? 'Sign the bilateral compliance agreement (with SMS scope) before enabling an external SMS provider.'
        : 'Signez d’abord l’entente bilatérale de conformité (avec la portée SMS) avant d’activer un fournisseur SMS externe.');
    }
    selectedSmsProviderDraft = provider;
    await persistByokPatch({
      smsProvider: provider,
      telnyxEnabled: provider === 'telnyx',
      smsUsername,
      smsApiKey,
      smsFromNumber: normalizedFrom,
      ...(provider === 'telnyx' ? { telnyxApiKey: smsApiKey, telnyxFromNumber: normalizedFrom } : {}),
    });
    if ($('wiz-sms-from') && normalizedFrom) $('wiz-sms-from').value = normalizedFrom;
    setStatusTone('production-setup-status', 'ok');
    text('production-setup-status', en ? 'SMS settings saved locally.' : 'Réglages SMS enregistrés localement.');
  });
  $('cql-owner-copy-btn')?.addEventListener('click', () => openCqlOwnerDraft('byok-cql-status', 'copy'));
  $('cql-owner-gmail-btn')?.addEventListener('click', () => openCqlOwnerDraft('byok-cql-status', 'gmail'));
  $('cql-owner-mailto-btn')?.addEventListener('click', () => openCqlOwnerDraft('byok-cql-status', 'mailto'));
  $('byok-cql-copy-btn')?.addEventListener('click', () => openCqlRequestDraft('byok-cql-status', 'copy'));
  $('cql-dpa-gmail-btn')?.addEventListener('click', () => openCqlRequestDraft('byok-cql-status', 'gmail'));
  $('byok-cql-prefill-btn')?.addEventListener('click', () => openCqlRequestDraft('byok-cql-status', 'mailto'));
  $('byok-cql-dpa-signed')?.addEventListener('change', async (event) => {
    const signed = Boolean(event.target?.checked);
    await persistByokPatch({ cqlDpaSigned: signed });
    if (signed) $('byok-cql-dpa-wrap')?.classList?.remove?.('is-attention');
  });
  $('prod-law-ack-check')?.addEventListener('change', async (event) => {
    const checked = Boolean(event.target?.checked);
    try {
      await persistByokPatch({ productionLawAck: checked });
      text('production-setup-status', checked
        ? (isDashEn() ? 'Confirmation saved.' : 'Confirmation enregistrée.')
        : '');
    } catch {
      if (event.target) event.target.checked = !checked;
      text('production-setup-status', isDashEn()
        ? 'Could not save confirmation. Unlock your folder or try again.'
        : 'Impossible d’enregistrer cette confirmation. Vérifiez que votre dossier est ouvert et réessayez.');
    }
  });
  $('production-activate-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    if (activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('any')) {
      openComplianceSignDialog({ requiredScope: 'zeroKnowledgeRelay', onSigned: () => syncProductionSetupUi() });
      return text('production-setup-status', en
        ? 'Sign the bilateral compliance agreement (Pharmacy Owner + Pharmasoins) before activating pharmacy mode for real patients.'
        : 'Signez l’entente bilatérale de conformité (Pharmacie + Pharmasoins) avant d’activer le mode pharmacie pour de vrais patients.');
    }
    if (!hasProductionPharmacyIdentity() || !hasProductionSafeAi() || !getByokState().productionLawAck) {
      return text('production-setup-status', en
        ? 'Complete the 3 required steps above before activating pharmacy mode.'
        : 'Complétez les 3 étapes requises ci-dessus avant d’activer le mode pharmacie.');
    }
    await persistByokPatch({
      productionModeEnabled: true,
      productionModeActivatedAt: new Date().toISOString(),
      productionLawAck: true,
    });
    renderArt77MandateUi();
    void renderSettingsQrStudio();
    hideDemoReminder();
    closeProductionWizard();
    text('production-setup-status', en
      ? 'Pharmacy mode activated for real patients.'
      : 'Mode pharmacie activé pour les vrais patients.');
  });
  $('production-deactivate-btn')?.addEventListener('click', async () => {
    await persistByokPatch({ productionModeEnabled: false });
    renderArt77MandateUi();
    void renderSettingsQrStudio();
    text('production-setup-status', isDashEn()
      ? 'Returned to demo mode (de-identified queries only).'
      : 'Retour en mode démo (requêtes sans noms seulement).');
  });
  $('prod-print-pack-btn')?.addEventListener('click', () => printProductionComplianceSheet());
  $('prod-bar-print-btn')?.addEventListener('click', () => printProductionComplianceSheet());
  $('production-wizard-open-btn')?.addEventListener('click', () => openProductionSetupCard());
  $('production-wizard-close')?.addEventListener('click', () => closeProductionWizard());
  $('production-wizard-prev')?.addEventListener('click', () => setWizardStep(currentWizardStep - 1));
  $('production-wizard-next')?.addEventListener('click', () => setWizardStep(currentWizardStep + 1));
  $('production-wizard-done')?.addEventListener('click', () => closeProductionWizard());
  for (const tab of document.querySelectorAll?.('#production-wizard-dialog .wizard-step-tab') ?? []) {
    tab.addEventListener('click', () => setWizardStep(Number(tab.dataset.wizardGo)));
  }
  $('production-wizard-dialog')?.addEventListener('close', () => hideInfoTip());

  // Gentle non-blocking demo reminder popup controls.
  $('demo-reminder-open-btn')?.addEventListener('click', () => openProductionSetupCard());
  $('demo-reminder-close-btn')?.addEventListener('click', () => hideDemoReminder());
  $('demo-reminder-later-btn')?.addEventListener('click', () => {
    try { safeStorage('localStorage')?.setItem?.(DEMO_REMINDER_SNOOZE_KEY, String(Date.now() + 24 * 60 * 60_000)); } catch { /* ignore */ }
    hideDemoReminder();
  });
  $('demo-reminder-never-btn')?.addEventListener('click', () => {
    try { safeStorage('localStorage')?.setItem?.(DEMO_REMINDER_DISMISSED_KEY, '1'); } catch { /* ignore */ }
    hideDemoReminder();
  });

  // Reusable (i) info-tip popover handlers (click, outside click, Escape).
  document.addEventListener?.('click', (event) => {
    const tipBtn = event.target?.closest?.('.info-tip-btn[data-info-tip]');
    if (tipBtn) {
      event.preventDefault();
      event.stopPropagation();
      toggleInfoTip(tipBtn);
      return;
    }
    if (!event.target?.closest?.('#info-tip-popover')) {
      hideInfoTip();
    }
  });
  document.addEventListener?.('keydown', (event) => {
    if (event.key === 'Escape') {
      hideInfoTip();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const tipBtn = event.target?.closest?.('.info-tip-btn[data-info-tip][role="button"]');
      if (tipBtn) {
        event.preventDefault();
        event.stopPropagation();
        toggleInfoTip(tipBtn);
      }
    }
  });

  $('ai-open-settings-btn')?.addEventListener('click', () => {
    panel('settings');
    setSettingsTab('ai');
  });

  $('settings-tabs')?.addEventListener('click', (event) => {
    const tab = event.target?.closest?.('[role="tab"][data-settings-tab]');
    if (!tab || tab.hidden) return;
    setSettingsTab(tab.dataset.settingsTab);
  });

  $('settings-tabs')?.addEventListener('keydown', (event) => {
    const visibleTabs = Array.from(document.querySelectorAll?.('#settings-tabs [role="tab"]') ?? [])
      .filter((btn) => !btn.hidden);
    if (!visibleTabs.length) return;
    const current = event.target?.closest?.('[role="tab"][data-settings-tab]');
    const idx = visibleTabs.indexOf(current);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % visibleTabs.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = visibleTabs.length - 1;
    if (nextIdx < 0) return;
    event.preventDefault();
    setSettingsTab(visibleTabs[nextIdx].dataset.settingsTab, { focus: true });
  });

  $('ai-mode-cql')?.addEventListener('click', () => setAiModeSelection(AI_MODE_MANAGED));
  $('ai-mode-self-hosted')?.addEventListener('click', () => setAiModeSelection(AI_MODE_SELF_HOSTED));
  $('ai-mode-disabled')?.addEventListener('click', () => setAiModeSelection(AI_MODE_DISABLED));
  $('ai-self-hosted-url')?.addEventListener('input', () => updateSelfHostedEndpointUi());
  $('ai-self-hosted-model')?.addEventListener('input', () => updateSelfHostedEndpointUi());
  $('ai-self-hosted-dpa-check')?.addEventListener('change', () => updateSelfHostedEndpointUi());
  $('ai-self-hosted-test-btn')?.addEventListener('click', () => {
    void testSelfHostedFromSettings();
  });
  $('ai-default-template-select')?.addEventListener('change', () => {
    const next = setDefaultEvalTemplate($('ai-default-template-select').value);
    text('ai-settings-message', `Style de note clinique par défaut enregistré : ${EVAL_TEMPLATE_LABELS[next] ?? next}.`);
  });
  $('ai-reasoning-select')?.addEventListener('change', () => {
    setAiReasoning($('ai-reasoning-select')?.value);
  });
  $('ai-save-btn')?.addEventListener('click', () => saveAiProviderSettings());
  $('ai-self-hosted-save')?.addEventListener('click', () => saveAiProviderSettings());
  $('ai-reset-btn')?.addEventListener('click', () => {
    clearSelfHostedConfig(safeStorage('localStorage'), safeStorage('sessionStorage'));
    setDefaultEvalTemplate('soap');
    setAiReasoning('auto');
    for (const id of ['ai-self-hosted-url', 'ai-self-hosted-model', 'ai-self-hosted-key']) {
      if ($(id)) $(id).value = '';
    }
    if ($('ai-self-hosted-dpa-check')) $('ai-self-hosted-dpa-check').checked = false;
    if ($('ai-self-hosted-test-result')) $('ai-self-hosted-test-result').textContent = '';
    if ($('ai-self-hosted-status')) $('ai-self-hosted-status').textContent = '';
    syncAiSettingsUi();
    text('ai-settings-message', isDashEn()
      ? 'Settings reset to Canadian AI (CQL Canada, processed in Montreal → British Columbia).'
      : 'Configuration réinitialisée à l’IA canadienne (CQL Canada, Montréal → Colombie-Britannique).');
  });
  $('ai-test-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    if (getSelectedAiMode() === AI_MODE_DISABLED) {
      return text('ai-settings-message', en
        ? 'External AI disabled — local clinical protocols available offline without network calls.'
        : 'IA externe désactivée — protocoles cliniques locaux disponibles hors ligne sans appel réseau.');
    }
    text('ai-settings-message', en ? 'Testing AI connection…' : 'Test de connexion IA en cours…');
    if (getSelectedAiMode() === AI_MODE_SELF_HOSTED) {
      await testSelfHostedFromSettings();
      return text('ai-settings-message', 'Test du serveur local exécuté depuis ce navigateur.');
    }
    if (getActiveLocalByokConfig()) {
      const res = await testLocalByokConnection(getActiveLocalByokConfig());
      text('byok-local-status', res.messageFr);
      return text('ai-settings-message', res.messageFr);
    }
    if (getActiveCqlByokConfig()) {
      const res = await testCqlByokConnection(getActiveCqlByokConfig());
      if (res.sovereignUnavailable) showCql503Banner(res.messageFr);
      else if (res.ok) hideCql503Banner();
      const msg = en ? (res.messageEn || res.messageFr) : res.messageFr;
      setStatusTone('byok-cql-status', res.tone || (res.ok ? 'ok' : 'error'));
      text('byok-cql-status', msg);
      return text('ai-settings-message', msg);
    }
    try {
      const resp = await fetchAiWithTimeout('/api/ai/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...getAiReasoningHeaders() },
        cache: 'no-store',
        body: '{}',
      }, { timeoutMs: 15_000 });
      const res = await resp.json().catch(() => null);
      if (resp.ok && res?.ok) {
        const label = res.aiMeta?.modelDisplay || AI_MANAGED_MODEL_LABEL;
        return text('ai-settings-message', `Connexion réussie (${label}${res.latencyMs ? ` · ${res.latencyMs} ms` : ''}).`);
      }
      const outage = aiCanadaFailureMessage(resp.status, res);
      return text('ai-settings-message', outage || (isDashEn()
        ? `Test failed (${res?.code || 'ai-unavailable'}). Check your CQL Canada configuration (direct.api.cql.ca).`
        : `Test échoué (${res?.code || 'ai-unavailable'}). Vérifiez la configuration CQL Canada (direct.api.cql.ca).`));
    } catch {
      return text('ai-settings-message', 'Service IA inaccessible depuis ce poste.');
    }
  });

  // Local ephemeral print header fields (memory only — never sent to AI or persisted).
  for (const [id, key] of [
    ['ephemeral-header-name', 'name'],
    ['ephemeral-header-dob', 'dob'],
    ['ephemeral-header-ramq', 'ramq'],
    ['ephemeral-header-stamp', 'stamp'],
  ]) {
    $(id)?.addEventListener('input', (event) => {
      ephemeralPrintHeader[key] = String(event.target?.value ?? '').trim();
    });
  }
  globalThis.addEventListener?.('pagehide', () => resetEphemeralPrintHeader());

  // Global #cql-503-banner dismiss control.
  $('cql-503-banner-dismiss')?.addEventListener('click', () => hideCql503Banner());

  // Public Mode PII Guard controls (P1-3: no false-positive override bypass on hosted public AI).
  $('public-pii-redact-btn')?.addEventListener('click', () => {
    const action = pendingPiiGuardAction;
    if (typeof action?.onRedact === 'function') action.onRedact();
    hidePublicPiiGuardBox();
    if (typeof action?.onRetry === 'function') action.onRetry();
  });
  $('public-pii-cancel-btn')?.addEventListener('click', () => hidePublicPiiGuardBox());

  // BYOK settings bindings (CQL direct + Telnyx optional + clear local keys).
  $('byok-cql-custom-endpoint-toggle')?.addEventListener('change', (event) => {
    const custom = Boolean(event.target?.checked);
    const ep = $('byok-cql-endpoint');
    if (ep) {
      ep.readOnly = !custom;
      if (!custom) ep.value = CQL_BYOK_DEFAULT_ENDPOINT;
    }
  });
  $('byok-cql-salt-regen')?.addEventListener('click', async () => {
    const salt = generateClinicCacheSalt();
    if ($('byok-cql-salt')) $('byok-cql-salt').value = salt;
    await persistByokPatch({ cqlClinicCacheSalt: salt });
    text('byok-cql-status', 'Nouveau code d’isolation privé généré et enregistré.');
  });
  $('byok-cql-save-btn')?.addEventListener('click', async () => {
    const custom = Boolean($('byok-cql-custom-endpoint-toggle')?.checked);
    const endpoint = custom
      ? String($('byok-cql-endpoint')?.value ?? '').trim()
      : CQL_BYOK_DEFAULT_ENDPOINT;
    const enabled = Boolean($('byok-cql-enabled')?.checked);
    const dpaSigned = Boolean($('byok-cql-dpa-signed')?.checked);
    const key = String($('byok-cql-key')?.value ?? '').trim();
    const tier = classifyByokEndpoint(endpoint, { allowCustom: custom });
    if (tier === 'blocked' || tier === 'custom-locked') {
      setStatusTone('byok-cql-status', 'error');
      return text('byok-cql-status', isDashEn()
        ? 'Endpoint refused: use the default CQL endpoint or enable “Use another address”.'
        : 'Adresse refusée : utilisez l’adresse CQL par défaut ou activez « Utiliser une autre adresse ».');
    }
    if (enabled && activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('hostedAi')) {
      setStatusTone('byok-cql-status', 'error');
      openComplianceSignDialog({ requiredScope: 'hostedAi' });
      return text('byok-cql-status', isDashEn()
        ? 'Sign the pharmacy bilateral compliance agreement (Law 25 / art. 77) before enabling direct CQL Canada AI.'
        : 'Signez d’abord l’entente bilatérale de conformité de la pharmacie (Loi 25 / art. 77) avant d’activer l’IA directe CQL Canada.');
    }
    if (enabled && !dpaSigned) {
      $('byok-cql-dpa-wrap')?.classList?.add?.('is-attention');
      $('byok-cql-dpa-signed')?.focus?.();
      setStatusTone('byok-cql-status', 'error');
      return text('byok-cql-status', isDashEn()
        ? 'Send the agreement request to CQL Canada and check the signature confirmation (Step 1) before enabling for real patients.'
        : 'Envoyez d’abord la demande d’entente à CQL Canada et cochez la confirmation de signature (Étape 1) avant d’activer pour de vrais patients.');
    }
    if (enabled && !key) {
      setStatusTone('byok-cql-status', 'error');
      return text('byok-cql-status', isDashEn()
        ? 'Enter your CQL access key before enabling your account.'
        : 'Entrez votre clé d’accès CQL avant d’activer votre compte.');
    }
    await persistByokPatch({
      cqlEnabled: enabled,
      cqlDpaSigned: dpaSigned,
      ...(enabled ? { localEnabled: false } : {}),
      cqlApiKey: key,
      cqlCustomEndpointEnabled: custom,
      cqlEndpoint: endpoint,
      cqlClinicCacheSalt: String($('byok-cql-salt')?.value ?? '').trim() || generateClinicCacheSalt(),
    });
    setStatusTone('byok-cql-status', 'ok');
    text('byok-cql-status', enabled
      ? (isDashEn() ? 'CQL key saved locally — requests go directly to CQL Canada.' : 'Clé CQL enregistrée localement — les échanges vont directement à CQL Canada.')
      : (isDashEn() ? 'CQL settings saved (demo mode active).' : 'Réglages CQL enregistrés (mode démo actif).'));
  });
  $('byok-cql-test-btn')?.addEventListener('click', async () => {
    const en = isDashEn();
    const custom = Boolean($('byok-cql-custom-endpoint-toggle')?.checked);
    const cfg = normalizeByokConfig({
      cqlEnabled: true,
      cqlApiKey: String($('byok-cql-key')?.value ?? '').trim(),
      cqlCustomEndpointEnabled: custom,
      cqlEndpoint: custom ? String($('byok-cql-endpoint')?.value ?? '').trim() : CQL_BYOK_DEFAULT_ENDPOINT,
      cqlClinicCacheSalt: String($('byok-cql-salt')?.value ?? '').trim() || generateClinicCacheSalt(),
    });
    setStatusTone('byok-cql-status', '');
    text('byok-cql-status', en ? 'Checking direct Canadian CQL (BC) connection…' : 'Vérification de la connexion Canada (C.-B.) en cours…');
    const res = await testCqlByokConnection(cfg);
    if (res.sovereignUnavailable) showCql503Banner(res.messageFr);
    else if (res.ok) hideCql503Banner();
    setStatusTone('byok-cql-status', res.tone || (res.ok ? 'ok' : 'error'));
    text('byok-cql-status', en ? (res.messageEn || res.messageFr) : res.messageFr);
  });
  $('byok-local-fetch-models-btn')?.addEventListener('click', async () => {
    const endpoint = String($('ai-self-hosted-url')?.value ?? '').trim() || LOCAL_BYOK_DEFAULT_ENDPOINT;
    const apiKey = String($('ai-self-hosted-key')?.value ?? '').trim();
    text('ai-self-hosted-test-result', isDashEn() ? 'Detecting local models…' : 'Détection des modèles locaux…');
    const res = await fetchLocalByokModels(endpoint, { apiKey });
    if (!res.ok) return text('ai-self-hosted-test-result', res.message);
    const list = $('byok-local-models-list');
    if (list) {
      list.replaceChildren(...res.models.map((id) => {
        const opt = document.createElement('option');
        opt.value = id;
        return opt;
      }));
    }
    if (res.models.length && $('ai-self-hosted-model') && !$('ai-self-hosted-model').value.trim()) {
      $('ai-self-hosted-model').value = res.models[0];
    }
    updateSelfHostedEndpointUi();
    const en = isDashEn();
    text('ai-self-hosted-test-result', res.models.length
      ? (en
        ? `${res.models.length} model(s) detected: ${res.models.slice(0, 6).join(', ')}${res.models.length > 6 ? '…' : ''}.`
        : `${res.models.length} modèle(s) détecté(s) : ${res.models.slice(0, 6).join(', ')}${res.models.length > 6 ? '…' : ''}.`)
      : (en
        ? 'Local server reachable, but no models returned.'
        : 'Serveur local joignable, mais aucun modèle retourné.'));
  });
  // Settings overview strip navigation chips.
  let overviewHighlightTimer = null;
  for (const chip of document.querySelectorAll?.('#settings-overview-strip [data-overview-tab]') ?? []) {
    chip.addEventListener('click', () => {
      const tab = chip.dataset.overviewTab || 'pharmacy';
      const targetId = chip.dataset.overviewTarget || '';
      setSettingsTab(tab);
      if (targetId) {
        const node = $(targetId);
        if (node) {
          for (const prev of document.querySelectorAll?.('.is-overview-highlight') ?? []) {
            prev.classList?.remove?.('is-overview-highlight');
          }
          node.classList?.add?.('is-overview-highlight');
          if (overviewHighlightTimer) clearTimeout(overviewHighlightTimer);
          overviewHighlightTimer = setTimeout(() => {
            node.classList?.remove?.('is-overview-highlight');
          }, 1800);
          node.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  }

  // Pharmacy own-email sharing preferences (zero server transit).
  $('byok-email-save-btn')?.addEventListener('click', async () => {
    const senderRaw = String($('byok-email-sender')?.value ?? '').trim();
    if (senderRaw && !/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]{2,}$/.test(senderRaw)) {
      return text('byok-email-status', 'Adresse courriel invalide.');
    }
    const prefRaw = String($('byok-email-client')?.value ?? 'mailto').trim().toLowerCase();
    const emailClientPref = EMAIL_CLIENT_PREFS.includes(prefRaw) ? prefRaw : 'mailto';
    const emailSignature = String($('byok-email-signature')?.value ?? '').trim().slice(0, 140);
    await persistByokPatch({ pharmacySenderEmail: senderRaw, emailClientPref, emailSignature });
    if (senderRaw && $('profile-email') && !$('profile-email').value.trim()) {
      $('profile-email').value = senderRaw;
    }
    text('byok-email-status', 'Préférences courriel enregistrées localement (aucun passage par pharmasoins.ca).');
  });
  $('byok-email-preview-btn')?.addEventListener('click', () => {
    const pref = String($('byok-email-client')?.value ?? 'mailto').trim().toLowerCase();
    const senderEmail = String($('byok-email-sender')?.value ?? '').trim();
    const signature = String($('byok-email-signature')?.value ?? '').trim();
    const pharmacyName = currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '';
    const draft = buildZeroPhiEmailDraft({
      url: patientQrUrl(),
      pharmacyName,
      senderEmail,
      signature,
      locale: dashLang(),
    });
    if (pref === 'outlook') {
      globalThis.open?.(draft.outlookWebHref(''), '_blank', 'noopener,noreferrer');
      text('byok-email-status', 'Brouillon ouvert dans Outlook Web (aucune donnée patient).');
    } else if (pref === 'gmail') {
      globalThis.open?.(draft.gmailHref(''), '_blank', 'noopener,noreferrer');
      text('byok-email-status', 'Brouillon ouvert dans Gmail (aucune donnée patient).');
    } else if (pref === 'copy') {
      void copyText(draft.fullText, 'byok-email-status', 'Modèle de courriel copié.');
    } else {
      location.assign(draft.mailtoHref(''));
      text('byok-email-status', 'Brouillon ouvert dans votre messagerie par défaut.');
    }
  });

  // Multi-provider SMS BYOK selector (manual PMS, Pingram CA, ClickSend, VoIP.ms, Telnyx, local webhook).
  $('byok-sms-open-qr-btn')?.addEventListener('click', () => $('settings-qr-open')?.click?.());
  for (const btn of document.querySelectorAll?.('#byok-sms-provider-grid [data-sms-provider]') ?? []) {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.smsProvider || 'none';
      text('byok-sms-status', '');
      renderSmsProviderGuide(next);
      if (next === 'none') {
        await persistByokPatch({ smsProvider: 'none', telnyxEnabled: false }, { syncEmailInputs: false, syncSmsInputs: false });
        text('byok-sms-status', 'Mode copier-coller actif — utilisez « Copier le message court » dans Partager / Code QR.');
      }
    });
  }
  $('byok-sms-save-btn')?.addEventListener('click', async () => {
    const provider = selectedSmsProviderDraft || 'none';
    const smsUsername = String($('byok-sms-username')?.value ?? '').trim();
    const smsApiKey = String($('byok-sms-key')?.value ?? '').trim();
    const smsFromNumber = String($('byok-sms-from')?.value ?? '').trim();
    const smsWebhookUrl = String($('byok-sms-webhook-url')?.value ?? '').trim();
    const smsWebhookToken = String($('byok-sms-webhook-token')?.value ?? '').trim();

    if (provider === 'pingram' && !smsApiKey) {
      return text('byok-sms-status', 'Clé d’accès Pingram requise.');
    }
    if (provider === 'clicksend' && (!smsUsername || !smsApiKey)) {
      return text('byok-sms-status', 'Identifiant et clé d’accès ClickSend requis.');
    }
    if (provider === 'voipms' && (!smsUsername || !smsApiKey || !smsFromNumber)) {
      return text('byok-sms-status', 'Courriel VoIP.ms, mot de passe d’accès et numéro canadien à 10 chiffres requis.');
    }
    if (provider === 'webhook') {
      const check = validateSmsRelayUrl(smsWebhookUrl);
      if (!smsWebhookUrl || !check.ok) {
        return text('byok-sms-status', 'Adresse du service local invalide.');
      }
    }
    if (provider !== 'none' && provider !== 'webhook') {
      if (activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('smsLink')) {
        openComplianceSignDialog({ requiredScope: 'smsLink' });
        return text('byok-sms-status', 'Signez d’abord l’entente bilatérale de conformité (Loi 25 / art. 77) avec la portée SMS.');
      }
      if (!$('byok-sms-dpa-ack')?.checked) {
        $('byok-sms-dpa-wrap')?.classList?.add?.('is-attention');
        $('byok-sms-dpa-ack')?.focus?.();
        return text('byok-sms-status', 'Cochez la confirmation d’entente de confidentialité et d’envoi SMS sans donnée patient avant d’enregistrer.');
      }
      $('byok-sms-dpa-wrap')?.classList?.remove?.('is-attention');
    }
    await persistByokPatch({
      smsProvider: provider,
      smsDpaSigned: provider !== 'none' && provider !== 'webhook' ? Boolean($('byok-sms-dpa-ack')?.checked) : false,
      telnyxEnabled: false,
      smsUsername,
      smsApiKey,
      smsFromNumber,
      smsWebhookUrl,
      smsWebhookToken,
    });
    const meta = SMS_PROVIDER_LABELS[provider] || SMS_PROVIDER_LABELS.none;
    text('byok-sms-status', `${meta.fr} enregistré localement — envoi direct actif.`);
  });
  $('byok-sms-test-btn')?.addEventListener('click', async () => {
    const provider = selectedSmsProviderDraft || getByokState().smsProvider || 'none';
    const dest = String($('byok-sms-test-dest')?.value ?? '').trim();
    const cfg = normalizeByokConfig({
      smsProvider: provider,
      smsUsername: String($('byok-sms-username')?.value ?? '').trim(),
      smsApiKey: String($('byok-sms-key')?.value ?? '').trim(),
      smsFromNumber: String($('byok-sms-from')?.value ?? '').trim(),
      smsWebhookUrl: String($('byok-sms-webhook-url')?.value ?? '').trim(),
      smsWebhookToken: String($('byok-sms-webhook-token')?.value ?? '').trim(),
    });
    text('byok-sms-status', 'Envoi du SMS test générique (aucune donnée patient)…');
    const res = await sendByokSms({
      config: cfg,
      to: dest,
      url: 'https://pharmasoins.ca/formulaire',
      pharmacyName: currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '',
      locale: dashLang(),
      piiScanner: scanPublicModePii,
    });
    text('byok-sms-status', res.ok
      ? `SMS test envoyé (${res.endpoint}).`
      : res.message);
  });

  $('byok-telnyx-save-btn')?.addEventListener('click', async () => {
    const relayUrl = String($('byok-telnyx-relay-url')?.value ?? '').trim();
    const relayCheck = validateTelnyxRelayUrl(relayUrl);
    if (!relayCheck.ok) {
      return text('byok-telnyx-status', 'URL de relais invalide (HTTPS requis; api.pharmasoins.ca est interdit).');
    }
    const enabled = Boolean($('byok-telnyx-enabled')?.checked);
    const key = String($('byok-telnyx-key')?.value ?? '').trim();
    const from = String($('byok-telnyx-from')?.value ?? '').trim();
    if (enabled && activeVault && !activeVault.locked && activeVault.hasComplianceConsent && !activeVault.hasComplianceConsent('smsLink')) {
      openComplianceSignDialog({ requiredScope: 'smsLink' });
      return text('byok-telnyx-status', 'Signez d’abord l’entente bilatérale de conformité (Loi 25 / art. 77) avec la portée SMS.');
    }
    if (enabled && !$('byok-telnyx-dpa-ack')?.checked) {
      $('byok-telnyx-dpa-wrap')?.classList?.add?.('is-attention');
      $('byok-telnyx-dpa-ack')?.focus?.();
      return text('byok-telnyx-status', 'Cochez la confirmation DPA Telnyx / résidence Canada / zéro donnée patient avant d’activer.');
    }
    $('byok-telnyx-dpa-wrap')?.classList?.remove?.('is-attention');
    if (enabled && (!key || !from)) {
      return text('byok-telnyx-status', 'Clé d’accès Telnyx et numéro canadien requis.');
    }
    await persistByokPatch({
      smsProvider: enabled ? 'telnyx' : 'none',
      smsDpaSigned: enabled ? Boolean($('byok-telnyx-dpa-ack')?.checked) : false,
      telnyxEnabled: enabled,
      telnyxApiKey: key,
      telnyxFromNumber: from,
      smsApiKey: enabled ? key : '',
      smsFromNumber: enabled ? from : '',
      telnyxMessagingProfileId: String($('byok-telnyx-profile-id')?.value ?? '').trim(),
      telnyxRelayUrl: relayCheck.url,
      smsWebhookUrl: enabled ? relayCheck.url : '',
    });
    selectedSmsProviderDraft = enabled ? 'telnyx' : 'none';
    text('byok-telnyx-status', enabled
      ? 'Telnyx enregistré localement — envoi direct actif.'
      : 'Réglages Telnyx enregistrés (désactivé).');
  });
  $('byok-telnyx-test-btn')?.addEventListener('click', async () => {
    const dest = String($('byok-telnyx-test-dest')?.value ?? '').trim();
    const cfg = normalizeByokConfig({
      telnyxEnabled: true,
      telnyxApiKey: String($('byok-telnyx-key')?.value ?? '').trim(),
      telnyxFromNumber: String($('byok-telnyx-from')?.value ?? '').trim(),
      telnyxMessagingProfileId: String($('byok-telnyx-profile-id')?.value ?? '').trim(),
      telnyxRelayUrl: String($('byok-telnyx-relay-url')?.value ?? '').trim(),
    });
    text('byok-telnyx-status', 'Envoi du SMS test générique (aucune donnée patient)…');
    const res = await sendTelnyxByokSms({
      config: cfg,
      to: dest,
      url: 'https://pharmasoins.ca/formulaire',
      pharmacyName: currentPharmacy?.name || activeVault?.meta?.pharmacy?.name || '',
      locale: dashLang(),
      piiScanner: scanPublicModePii,
    });
    text('byok-telnyx-status', res.ok
      ? `SMS test envoyé (${res.endpoint === 'custom-relay' ? 'relais personnel' : 'Telnyx direct'}).`
      : res.message);
  });
  let pendingByokImportText = '';
  const clearByokTransferPanels = () => {
    pendingByokImportText = '';
    for (const id of ['byok-export-passphrase', 'byok-export-passphrase-confirm', 'byok-import-passphrase']) {
      if ($(id)) $(id).value = '';
    }
    if ($('byok-export-panel')) $('byok-export-panel').hidden = true;
    if ($('byok-import-panel')) $('byok-import-panel').hidden = true;
    if ($('byok-import-file')) $('byok-import-file').value = '';
  };
  $('byok-export-btn')?.addEventListener('click', () => {
    clearByokTransferPanels();
    if ($('byok-export-panel')) $('byok-export-panel').hidden = false;
    $('byok-export-passphrase')?.focus?.();
  });
  $('byok-export-cancel-btn')?.addEventListener('click', () => clearByokTransferPanels());
  $('byok-export-confirm-btn')?.addEventListener('click', async () => {
    const pass = $('byok-export-passphrase')?.value ?? '';
    const confirm = $('byok-export-passphrase-confirm')?.value ?? '';
    if (pass.trim().length < 8) {
      return text('byok-global-message', 'Choisissez une phrase secrète d’au moins 8 caractères.');
    }
    if (pass !== confirm) {
      return text('byok-global-message', 'Les deux phrases secrètes ne correspondent pas.');
    }
    try {
      const bundle = activeVault && !activeVault.locked && typeof activeVault.exportEncryptedByokConfig === 'function'
        ? await activeVault.exportEncryptedByokConfig(pass)
        : await exportEncryptedByokBundle(getByokState(), pass);
      const filename = `pharmasoins-byok-config-${dayKey(new Date())}.pharmasoins`;
      downloadBackupFile(JSON.stringify(bundle, null, 2), filename, 'application/json;charset=utf-8');
      clearByokTransferPanels();
      text('byok-global-message', `Réglages exportés dans un fichier protégé (${filename}).`);
    } catch {
      text('byok-global-message', 'Impossible d’exporter vos réglages.');
    }
  });
  $('byok-import-btn')?.addEventListener('click', () => {
    clearByokTransferPanels();
    $('byok-import-file')?.click?.();
  });
  $('byok-import-file')?.addEventListener('change', async (event) => {
    const file = event.target?.files?.[0];
    if (!file) return;
    pendingByokImportText = await file.text().catch(() => '');
    if (!pendingByokImportText) return text('byok-global-message', 'Fichier .pharmasoins illisible ou vide.');
    text('byok-import-filename', `Fichier sélectionné : ${file.name}`);
    if ($('byok-import-panel')) $('byok-import-panel').hidden = false;
    $('byok-import-passphrase')?.focus?.();
  });
  $('byok-import-cancel-btn')?.addEventListener('click', () => clearByokTransferPanels());
  $('byok-import-confirm-btn')?.addEventListener('click', async () => {
    const pass = $('byok-import-passphrase')?.value ?? '';
    if (!pass.trim()) return text('byok-global-message', 'Entrez la phrase secrète de déchiffrement.');
    if (!pendingByokImportText) return text('byok-global-message', 'Aucun fichier .pharmasoins sélectionné.');
    try {
      const imported = activeVault && !activeVault.locked && typeof activeVault.importEncryptedByokConfig === 'function'
        ? await activeVault.importEncryptedByokConfig(pendingByokImportText, pass)
        : await importEncryptedByokBundle(pendingByokImportText, pass);
      saveBrowserByokConfig(imported, safeStorage('localStorage'), safeStorage('sessionStorage'));
      clearByokTransferPanels();
      syncByokSettingsUi();
      updateDirectLinkUi();
      text('byok-global-message', 'Réglages importés dans votre dossier local.');
    } catch (err) {
      const msg = err?.message === 'BYOK_BUNDLE_INVALID'
        ? 'Format de fichier .pharmasoins invalide.'
        : 'Phrase secrète incorrecte ou fichier altéré.';
      text('byok-global-message', msg);
    }
  });
  $('byok-clear-keys-btn')?.addEventListener('click', async () => {
    clearByokTransferPanels();
    if (activeVault && !activeVault.locked && typeof activeVault.clearByokKeys === 'function') {
      await activeVault.clearByokKeys();
    }
    clearBrowserByokKeys(safeStorage('localStorage'), safeStorage('sessionStorage'));
    for (const id of ['byok-cql-key', 'byok-local-key', 'byok-local-model', 'byok-sms-key', 'byok-sms-username', 'byok-sms-from', 'byok-sms-webhook-url', 'byok-sms-webhook-token', 'byok-telnyx-key', 'byok-telnyx-from', 'byok-telnyx-profile-id', 'byok-telnyx-relay-url']) {
      if ($(id)) $(id).value = '';
    }
    selectedSmsProviderDraft = 'none';
    if ($('byok-local-endpoint')) $('byok-local-endpoint').value = LOCAL_BYOK_DEFAULT_ENDPOINT;
    if ($('byok-cql-enabled')) $('byok-cql-enabled').checked = false;
    if ($('byok-local-enabled')) $('byok-local-enabled').checked = false;
    if ($('byok-telnyx-enabled')) $('byok-telnyx-enabled').checked = false;
    if ($('byok-cql-custom-endpoint-toggle')) $('byok-cql-custom-endpoint-toggle').checked = false;
    if ($('byok-cql-endpoint')) {
      $('byok-cql-endpoint').value = CQL_BYOK_DEFAULT_ENDPOINT;
      $('byok-cql-endpoint').readOnly = true;
    }
    syncByokSettingsUi();
    updateDirectLinkUi();
    text('byok-global-message', 'Toutes les clés locales ont été effacées. Retour au mode public.');
  });

  onClick('vault-remote-switch-pharmacy', () => {
    void disconnectRemoteAndSwitchPharmacy($('vault-remote-switch-pharmacy'));
  });

  onClick('signout', async () => {
    closeStaffAccountMenu();
    hideDemoReminder();
    stopIncomingPoll();
    if (typeof clearSelfHostedApiKey === 'function') clearSelfHostedApiKey(safeStorage('sessionStorage'));
    if ($('ai-self-hosted-key')) $('ai-self-hosted-key').value = '';
    try { safeStorage('sessionStorage')?.removeItem?.(BYOK_SECRETS_SESSION_KEY); } catch { /* storage blocked */ }
    if ($('byok-cql-key')) $('byok-cql-key').value = '';
    if ($('byok-local-key')) $('byok-local-key').value = '';
    if ($('byok-sms-key')) $('byok-sms-key').value = '';
    if ($('byok-sms-webhook-token')) $('byok-sms-webhook-token').value = '';
    if ($('byok-telnyx-key')) $('byok-telnyx-key').value = '';
    customPosterLabel = '';
    syncCustomPosterInputs();
    vaccController?.reset?.();
    extraToolsController?.reset?.();
    labChatController?.reset?.();
    if ($('chat-badge')) {
      $('chat-badge').hidden = true;
      $('chat-badge').textContent = '0';
    }
    if (activeVault) {
      if (activeVault.adapter?.kind === 'remote') {
        activeVault.stopSyncLoop();
        await activeVault._syncInFlight?.catch?.(() => null);
        await activeVault.flushPendingWrites?.().catch?.(() => null);
        await remoteJsonFetch('/logout', {}).catch(() => null);
        vaultModules?.clearActiveVaultSession?.();
        activeVault.onLock = null;
        activeVault.lock('signout');
        location.assign('/connexion');
        return;
      }
      if (currentBackupPrefs().schedule === 'on-lock') {
        await runAutoBackup({ reason: 'on-lock', writeFolder: Boolean(backupDirAdapter), writeCheckpoint: true, interactive: false }).catch(() => null);
      }
      await vaultModules?.clearSavedDirectoryHandle?.('vault').catch?.(() => null);
      await vaultModules?.clearSavedDirectoryMeta?.('vault').catch?.(() => null);
      vaultModules?.clearActiveVaultSession?.();
      activeVault.lock('disconnect');
      return;
    }
    vaultModules?.clearActiveVaultSession?.();
    clearSensitiveDashboardDom();
    if ((await api('pharmacy-signout', {})).ok) location.assign('/connexion');
  });
}

async function launchDashboard(pharmacy) {
  currentPharmacy = pharmacy ?? null;
  currentPharmacyProfile = pharmacy ? { ...pharmacy } : currentPharmacyProfile;
  bindDashboardOnce();
  if ($('closed')) $('closed').hidden = true;
  if ($('signin-link')) $('signin-link').hidden = true;
  if ($('vault-opening-card')) $('vault-opening-card').hidden = true;
  if ($('vault-gate')) $('vault-gate').hidden = true;

  const isVault = Boolean(activeVault);
  const isRemoteVault = isVault && activeVault.adapter?.kind === 'remote';
  const settingsTopBtn = document.querySelector?.('.dashboard-title-row button[data-panel="settings"]');
  if (settingsTopBtn) settingsTopBtn.hidden = false;
  if ($('workspace-mode-badge')) $('workspace-mode-badge').hidden = false;
  if ($('vault-sync-pill')) $('vault-sync-pill').hidden = !isVault;
  if ($('vault-sync-refresh')) $('vault-sync-refresh').hidden = !isVault;
  if ($('vault-lock')) $('vault-lock').hidden = !isVault || isRemoteVault || isActiveVaultTestMode();
  if ($('vault-test-mode-banner')) $('vault-test-mode-banner').hidden = activeVault?.adapter?.kind !== 'browser';
  syncPasswordlessReminder();
  if ($('settings-tab-storage')) $('settings-tab-storage').hidden = !isVault;
  if ($('settings-tab-users')) $('settings-tab-users').hidden = !isVault;
  if ($('settings-tab-import')) $('settings-tab-import').hidden = !isVault;
  if ($('vault-storage-section')) $('vault-storage-section').hidden = !isVault;
  if ($('vault-import-section')) $('vault-import-section').hidden = !isVault;
  if ($('vault-kiosk-section')) $('vault-kiosk-section').hidden = !isVault;
  if ($('settings-save-footer')) $('settings-save-footer').hidden = isVault;
  syncSettingsAdminGate();
  syncIncomingAlertsUi();
  if ($('signout')) $('signout').hidden = false;
  setSettingsTab(activeSettingsTab);

  populatePharmacyProfile(pharmacy);
  renderOpeningHours();
  if ($('claim-ref')) $('claim-ref').value = pending;
  updateClaimPinVisibility();
  if ($('staff-date')) $('staff-date').value = selectedDay;
  if ($('quick-date')) $('quick-date').value = selectedDay;

  await Promise.all([settings(), loadProfile(), loadHours(), loadCases(), loadFollowUps()]);
  renderMonth();
  renderSchedule();
  renderHistory();
  listCases();
  if (isVault) {
    recordVaultUsageMilestone(isActiveVaultTestMode() ? 'test_mode_started' : 'vault_opened');
    customPosterLabel = String(activeVault.tools?.posterLabel ?? '').trim();
    syncCustomPosterInputs();
    updateVaultSyncUi({
      state: activeVault.syncState,
      lastSyncedAt: activeVault.lastSyncedAt,
      revision: activeVault.revision,
      cases: activeVault.cases.size,
      followUps: activeVault.followUps.size,
      adapterLabel: activeVault.adapter?.label,
    });
    await renderKioskSettings();
    await initBackupSubsystem();
    renderVaultStaffAndAuditUi();
    updateChatBadge();
    if (activeVault.requiresStaffSelection?.()) {
      openStaffSelectorDialog();
    }
  }
  if ($('dashboard')) $('dashboard').hidden = false;
  syncActiveStaffTopbar();
  bindViewTabsOverflowOnce();
  syncViewTabsOverflow();
  void loadAiSettingsStatus();
  if (pending) {
    openClaimView({ focus: isPinQrInput(pending) ? 'pin' : 'confirm' });
  } else {
    panel('schedule', { sync: false });
  }
  void renderSettingsQrStudio();
  startIncomingPoll();
}

const bindTableauDonateModal = createTableauDonateBinder({ $, text, dashLang, showModal });

async function init() {
  bindTableauDonateModal();
  purgeLegacyAiStorage();
  const signup = document.querySelector('#signin-link a');
  if (pending && signup) signup.href += claimHashSuffix(pending);
  let skipCloudSelfCheck = false;
  if (typeof fetch === 'function' && typeof globalThis.location?.protocol === 'string' && globalThis.location.protocol.startsWith('http')) {
    try {
      const cfgResp = await fetch('/relay/v1/client-config', { method: 'GET', cache: 'no-store' });
      if (cfgResp.ok) {
        const cfg = await cfgResp.json().catch(() => null);
        if (cfg?.localFirst === true) skipCloudSelfCheck = true;
      }
    } catch { /* fall back to standard check */ }
  }
  const reply = skipCloudSelfCheck ? { ok: false, localFirst: true } : await handoffFetch('pharmacy-self');
  if (!reply.ok) {
    if (typeof globalThis.location?.protocol !== 'string' || !globalThis.location.protocol.startsWith('http')) {
      if ($('closed')) $('closed').hidden = false;
      if ($('signin-link')) $('signin-link').hidden = false;
      return;
    }
    await initVaultGate();
    return;
  }
  await launchDashboard(reply.pharmacy);
}

void init();
