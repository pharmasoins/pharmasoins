// Bilingual feedback controller for `/commentaires` (synced with site-wide FR/EN toggle).
import { scrubOutboundText } from '/relay/v1/privacy-pipeline.js';

export const FEEDBACK_LIMITS = Object.freeze({
  titleMin: 3,
  titleMax: 140,
  messageMin: 10,
  messageMax: 3000,
  replyEmailMax: 254,
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const BLOCKED_PII_MARKERS = Object.freeze([
  ['[REDACTED_NAM]', 'ramq'],
  ['[REDACTED_PHONE]', 'phone'],
  ['[REDACTED_EMAIL]', 'email'],
  ['[REDACTED_POSTAL]', 'postal'],
  ['[REDACTED_ADDRESS]', 'address'],
]);

export const FEEDBACK_COPY = Object.freeze({
  fr: {
    htmlLang: 'fr-CA',
    pageTitle: 'Commentaires et suggestions | Pharmasoins',
    pageDescription: 'Transmettez vos commentaires, bogues ou suggestions pour améliorer Pharmasoins. Formulaire simple et bilingue pour patients et pharmaciens du Québec.',
    skip: 'Aller au contenu',
    brandSub: 'Pharmacie · Québec',
    navAria: 'Navigation principale',
    navHome: 'Accueil',
    navPatient: 'Patient',
    navPharmacist: 'Pharmacien',
    navDocs: 'Documents',
    navFaq: 'FAQ',
    navDonate: 'Don',
    footerAbout: 'À propos',
    footerPrivacy: 'Confidentialité',
    footerTerms: 'Conditions',
    footerFeedback: 'Commentaires',
    footerRprpTitle: 'Responsable de la protection des renseignements personnels (RPRP) — Pharmacien',
    footerRprpHub: 'Centre de conformité',
    footerRprpLaw25: 'Loi 25 — adoption pharmacie',
    footerRprpEfvp: 'EFVP — liste fournisseurs',
    footerRprpIncident: 'Guide — incidents de confidentialité',
    eyebrow: 'Amélioration continue',
    heroTitle: 'Commentaires et suggestions',
    heroLead: 'Aidez-nous à améliorer Pharmasoins pour les patients et les équipes en pharmacie. Aucun compte requis.',
    safetyTitle: 'Avis important — urgence et confidentialité',
    safetyUrgentLead: 'Urgence médicale : composez le ',
    safetyUrgentMid: '. Situation non urgente ou avis infirmier : Info-Santé ',
    safetyUrgentTail: '. Ce formulaire ne traite aucune demande de soins.',
    privacyWarn: 'N’inscrivez jamais de nom de patient, numéro RAMQ, ordonnance, numéro de téléphone ou question médicale personnelle dans ce formulaire.',
    successTitle: 'Merci pour votre commentaire !',
    successBody: 'Votre message a bien été transmis à l’équipe Pharmasoins.',
    successRefLabel: 'Référence : ',
    successAnotherBtn: 'Envoyer un autre commentaire',
    formTitle: 'Partager un commentaire',
    roleLabel: 'Vous utilisez Pharmasoins comme',
    rolePatient: 'Patient',
    rolePharmacist: 'Pharmacien / équipe',
    roleOther: 'Autre',
    categoryLabel: 'Type de commentaire',
    catEnhancement: 'Proposer une amélioration',
    catBug: 'Signaler un bogue',
    catClinicalWorkflow: 'Règle clinique / flux de travail',
    catUxCopy: 'Texte / interface / accessibilité',
    catQuestion: 'Question générale',
    catOther: 'Autre',
    areaLabel: 'Section concernée',
    areaFormulaire: 'Formulaire patient',
    areaTableau: 'Tableau de bord pharmacie',
    areaVaccination: 'Vaccination / santé voyage',
    areaOutils: 'Outils et références',
    areaSitePublic: 'Site public / FAQ',
    areaAutre: 'Autre',
    titleLabel: 'Résumé court',
    titlePlaceholder: 'Ex. Bouton difficile à lire sur mobile',
    messageLabel: 'Détails de votre commentaire',
    messagePlaceholder: 'Décrivez votre suggestion, le comportement attendu ou les étapes pour reproduire le problème (sans aucune donnée patient).',
    emailLabel: 'Courriel de suivi (facultatif)',
    emailPlaceholder: 'nom@exemple.ca',
    emailHint: 'Uniquement si vous souhaitez une réponse. Laissez vide pour envoyer de façon anonyme.',
    privacyCheck: 'Je confirme que ce commentaire ne contient aucun renseignement personnel de patient (nom, RAMQ, téléphone, adresse ou dossier clinique).',
    submitBtn: 'Envoyer mon commentaire',
    submittingBtn: 'Envoi en cours…',
    altTitle: 'Autres façons de nous joindre',
    altLead: 'Pour une question générale ou une suggestion par courriel, écrivez à ',
    altTail: '.',
    piiLabels: {
      ramq: 'numéro RAMQ',
      phone: 'numéro de téléphone',
      email: 'adresse courriel dans le texte',
      postal: 'code postal',
      address: 'adresse civique',
    },
    errTitle: `Entrez un résumé court (entre ${FEEDBACK_LIMITS.titleMin} et ${FEEDBACK_LIMITS.titleMax} caractères).`,
    errMessage: `Entrez votre message (entre ${FEEDBACK_LIMITS.messageMin} et ${FEEDBACK_LIMITS.messageMax} caractères).`,
    errEmail: 'Adresse courriel invalide.',
    errPrivacy: 'Cochez la confirmation de confidentialité avant d’envoyer.',
    errPii: (types) => `Envoi bloqué par sécurité : votre message semble contenir des renseignements personnels (${types}). Retirez ces informations et réessayez (utilisez le champ courriel facultatif si vous souhaitez une réponse).`,
    errRateLimit: 'Trop d’envois récents. Veuillez réessayer dans quelques minutes.',
    errUnavailable: 'Le service de commentaires par formulaire est temporairement indisponible. Vous pouvez nous écrire à contact@pharmasoins.ca.',
    errGeneric: 'Impossible d’envoyer votre commentaire pour le moment. Réessayez dans quelques instants.',
  },
  en: {
    htmlLang: 'en',
    pageTitle: 'Feedback & Suggestions | Pharmasoins',
    pageDescription: 'Share feedback, bugs, or feature ideas to help improve Pharmasoins. Simple bilingual form for Quebec patients and pharmacy teams.',
    skip: 'Skip to content',
    brandSub: 'Pharmacy · Quebec',
    navAria: 'Main navigation',
    navHome: 'Home',
    navPatient: 'Patient',
    navPharmacist: 'Pharmacist',
    navDocs: 'Documents',
    navFaq: 'FAQ',
    navDonate: 'Donate',
    footerAbout: 'About',
    footerPrivacy: 'Privacy',
    footerTerms: 'Terms',
    footerFeedback: 'Feedback',
    footerRprpTitle: 'Privacy Officer (RPRP) — Pharmacist',
    footerRprpHub: 'Compliance hub',
    footerRprpLaw25: 'Law 25 — pharmacy adoption sheet',
    footerRprpEfvp: 'EFVP checklist',
    footerRprpIncident: 'Incident response guide',
    eyebrow: 'Continuous improvement',
    heroTitle: 'Feedback & suggestions',
    heroLead: 'Help improve Pharmasoins for patients and pharmacy teams. No account required.',
    safetyTitle: 'Important notice — emergencies & privacy',
    safetyUrgentLead: 'Medical emergency: call ',
    safetyUrgentMid: '. Non-urgent care or nurse advice: Info-Santé ',
    safetyUrgentTail: '. This form is not for clinical requests.',
    privacyWarn: 'Never include patient names, RAMQ numbers, prescriptions, phone numbers, or personal health questions in this form.',
    successTitle: 'Thank you for your feedback!',
    successBody: 'Your comment has been sent to the Pharmasoins team.',
    successRefLabel: 'Reference: ',
    successAnotherBtn: 'Send another comment',
    formTitle: 'Share feedback',
    roleLabel: 'You use Pharmasoins as a',
    rolePatient: 'Patient',
    rolePharmacist: 'Pharmacist / staff',
    roleOther: 'Other',
    categoryLabel: 'Feedback type',
    catEnhancement: 'Suggest an improvement',
    catBug: 'Report a bug',
    catClinicalWorkflow: 'Clinical rule / workflow',
    catUxCopy: 'Wording / UI / accessibility',
    catQuestion: 'General question',
    catOther: 'Other',
    areaLabel: 'Relevant section',
    areaFormulaire: 'Patient intake form',
    areaTableau: 'Pharmacy dashboard',
    areaVaccination: 'Vaccination / travel health',
    areaOutils: 'Tools & references',
    areaSitePublic: 'Public site / FAQ',
    areaAutre: 'Other',
    titleLabel: 'Short summary',
    titlePlaceholder: 'e.g., Button is hard to tap on mobile',
    messageLabel: 'Feedback details',
    messagePlaceholder: 'Describe your suggestion, expected behaviour, or steps to reproduce the issue (with zero patient data).',
    emailLabel: 'Follow-up email (optional)',
    emailPlaceholder: 'name@example.com',
    emailHint: 'Only if you would like a reply. Leave blank to submit anonymously.',
    privacyCheck: 'I confirm this comment contains no patient personal information (name, RAMQ, phone, address, or clinical chart).',
    submitBtn: 'Send feedback',
    submittingBtn: 'Sending…',
    altTitle: 'Other ways to reach us',
    altLead: 'For general questions or suggestions by email, write to ',
    altTail: '.',
    piiLabels: {
      ramq: 'RAMQ number',
      phone: 'phone number',
      email: 'email address in text',
      postal: 'postal code',
      address: 'street address',
    },
    errTitle: `Please enter a short summary (${FEEDBACK_LIMITS.titleMin} to ${FEEDBACK_LIMITS.titleMax} characters).`,
    errMessage: `Please enter details (${FEEDBACK_LIMITS.messageMin} to ${FEEDBACK_LIMITS.messageMax} characters).`,
    errEmail: 'Please enter a valid email address.',
    errPrivacy: 'Please check the privacy confirmation before sending.',
    errPii: (types) => `Submission blocked for safety: your text appears to contain personal information (${types}). Please remove it and try again (use the optional email field if you want a reply).`,
    errRateLimit: 'Too many recent submissions. Please try again in a few minutes.',
    errUnavailable: 'The feedback form is temporarily unavailable. You can email us at contact@pharmasoins.ca.',
    errGeneric: 'Could not send your feedback right now. Please try again shortly.',
  },
});

export function detectClientPii(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const { scrubbedText } = scrubOutboundText(text, []);
  const found = [];
  for (const [marker, label] of BLOCKED_PII_MARKERS) {
    if (scrubbedText.includes(marker)) found.push(label);
  }
  return found;
}

export function resolveInitialContext(search = '') {
  const params = new URLSearchParams(search);
  const rawRole = (params.get('role') || '').trim().toLowerCase();
  const role = rawRole === 'pharmacist' || rawRole === 'patient' || rawRole === 'other'
    ? rawRole
    : 'patient';

  const rawFrom = (params.get('from') || '').trim().toLowerCase().replace(/^\/+/, '');
  const areaMap = {
    tableau: 'tableau',
    formulaire: 'formulaire',
    remise: 'formulaire',
    demandes: 'formulaire',
    vaccination: 'vaccination',
    outils: 'outils',
    patient: 'site-public',
    professionnel: 'site-public',
    faq: 'site-public',
    documents: 'site-public',
    don: 'site-public',
    index: 'site-public',
  };
  const area = areaMap[rawFrom] || (role === 'pharmacist' ? 'tableau' : 'formulaire');
  const sourcePath = rawFrom && /^[a-z0-9/_-]{1,60}$/.test(rawFrom) ? `/${rawFrom}` : '/commentaires';
  return { role, area, sourcePath };
}

function formatPiiList(types, copy) {
  return types.map((t) => copy.piiLabels[t] || t).join(', ');
}

function initFeedbackPage() {
  const form = document.getElementById('feedback-form');
  if (!form) return;

  const roleButtons = [...document.querySelectorAll('.feedback-role-btn')];
  const categorySelect = document.getElementById('fb-category');
  const areaSelect = document.getElementById('fb-area');
  const titleInput = document.getElementById('fb-title');
  const messageInput = document.getElementById('fb-message');
  const charCount = document.getElementById('fb-message-count');
  const replyEmailInput = document.getElementById('fb-reply-email');
  const companyUrlInput = document.getElementById('fb-company-url');
  const privacyCheck = document.getElementById('fb-privacy-confirm');
  const errorEl = document.getElementById('fb-error');
  const submitBtn = document.getElementById('fb-submit');
  const formSection = document.getElementById('fb-form-section');
  const successCard = document.getElementById('fb-success-card');
  const successIdEl = document.getElementById('fb-success-id');
  const resetBtn = document.getElementById('fb-reset-btn');

  let locale = window.pharmasoinsSiteLang?.get?.() === 'en' ? 'en' : 'fr';
  const initial = resolveInitialContext(window.location.search);
  let selectedRole = initial.role;
  const sourcePath = initial.sourcePath;
  if (areaSelect) areaSelect.value = initial.area;

  const copyFor = () => FEEDBACK_COPY[locale === 'en' ? 'en' : 'fr'];

  function showError(msg) {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.hidden = !msg;
  }

  function syncRoleButtons() {
    for (const btn of roleButtons) {
      const active = btn.dataset.role === selectedRole;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function syncCharCount() {
    if (!charCount || !messageInput) return;
    charCount.textContent = `${messageInput.value.length} / ${FEEDBACK_LIMITS.messageMax}`;
  }

  function applyLocale(nextLocale) {
    locale = nextLocale === 'en' ? 'en' : 'fr';
    const copy = copyFor();

    document.documentElement.lang = copy.htmlLang;
    document.title = copy.pageTitle;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', copy.pageDescription);

    for (const node of document.querySelectorAll('[data-i18n]')) {
      const key = node.dataset.i18n;
      if (Object.hasOwn(copy, key) && typeof copy[key] === 'string') {
        node.textContent = copy[key];
      }
    }
    for (const node of document.querySelectorAll('[data-i18n-aria-label]')) {
      const key = node.dataset.i18nAriaLabel;
      if (Object.hasOwn(copy, key)) node.setAttribute('aria-label', copy[key]);
    }

    if (titleInput) titleInput.placeholder = copy.titlePlaceholder;
    if (messageInput) messageInput.placeholder = copy.messagePlaceholder;
    if (replyEmailInput) replyEmailInput.placeholder = copy.emailPlaceholder;
    if (submitBtn && !submitBtn.disabled) submitBtn.textContent = copy.submitBtn;

    syncRoleButtons();
    syncCharCount();
  }

  window.addEventListener('pharmasoins:langchange', (event) => {
    applyLocale(event?.detail?.lang === 'en' ? 'en' : 'fr');
  });

  for (const btn of roleButtons) {
    btn.addEventListener('click', () => {
      const r = btn.dataset.role;
      if (r === 'patient' || r === 'pharmacist' || r === 'other') {
        selectedRole = r;
        syncRoleButtons();
      }
      showError('');
    });
  }

  for (const el of [categorySelect, areaSelect, titleInput, messageInput, replyEmailInput, privacyCheck]) {
    if (!el) continue;
    el.addEventListener('input', () => {
      showError('');
      if (el === messageInput) syncCharCount();
    });
    el.addEventListener('change', () => showError(''));
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      form.reset();
      if (areaSelect) areaSelect.value = initial.area;
      selectedRole = initial.role;
      syncRoleButtons();
      syncCharCount();
      showError('');
      if (successCard) successCard.hidden = true;
      if (formSection) formSection.hidden = false;
      titleInput?.focus();
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const copy = copyFor();
    showError('');

    const title = (titleInput?.value || '').trim();
    const message = (messageInput?.value || '').trim();
    const replyEmail = (replyEmailInput?.value || '').trim();
    const category = categorySelect?.value || 'enhancement';
    const area = areaSelect?.value || 'formulaire';
    const privacyConfirmed = Boolean(privacyCheck?.checked);
    const companyUrl = (companyUrlInput?.value || '').trim();

    if (title.length < FEEDBACK_LIMITS.titleMin || title.length > FEEDBACK_LIMITS.titleMax) {
      showError(copy.errTitle);
      titleInput?.focus();
      return;
    }
    if (message.length < FEEDBACK_LIMITS.messageMin || message.length > FEEDBACK_LIMITS.messageMax) {
      showError(copy.errMessage);
      messageInput?.focus();
      return;
    }
    if (replyEmail && (replyEmail.length > FEEDBACK_LIMITS.replyEmailMax || !EMAIL_RE.test(replyEmail))) {
      showError(copy.errEmail);
      replyEmailInput?.focus();
      return;
    }
    if (!privacyConfirmed) {
      showError(copy.errPrivacy);
      privacyCheck?.focus();
      return;
    }

    const piiFound = [...new Set([...detectClientPii(title), ...detectClientPii(message)])];
    if (piiFound.length > 0) {
      showError(copy.errPii(formatPiiList(piiFound, copy)));
      messageInput?.focus();
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = copy.submittingBtn;
    }

    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          role: selectedRole,
          category,
          area,
          title,
          message,
          locale,
          sourcePath,
          replyEmail: replyEmail || '',
          privacyConfirmed: true,
          companyUrl,
        }),
      });
      const data = await res.json().catch(() => null);

      if (res.ok && data?.ok) {
        if (successIdEl) successIdEl.textContent = data.feedbackId || 'fb-received';
        if (formSection) formSection.hidden = true;
        if (successCard) successCard.hidden = false;
        successCard?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        return;
      }

      if (data?.code === 'pii-detected') {
        const types = Array.isArray(data.piiTypes) && data.piiTypes.length > 0
          ? formatPiiList(data.piiTypes, copy)
          : copy.piiLabels.ramq;
        showError(copy.errPii(types));
      } else if (res.status === 429 || data?.code === 'rate-limited') {
        showError(copy.errRateLimit);
      } else if (data?.code === 'feedback-unavailable' || data?.code === 'rate-limit-backend-required') {
        showError(copy.errUnavailable);
      } else if (data?.code === 'invalid-title') {
        showError(copy.errTitle);
      } else if (data?.code === 'invalid-message') {
        showError(copy.errMessage);
      } else if (data?.code === 'invalid-reply-email') {
        showError(copy.errEmail);
      } else if (data?.code === 'privacy-confirmation-required') {
        showError(copy.errPrivacy);
      } else {
        showError(copy.errGeneric);
      }
    } catch {
      showError(copy.errGeneric);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = copy.submitBtn;
      }
    }
  });

  applyLocale(locale);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initFeedbackPage);
  else initFeedbackPage();
}
