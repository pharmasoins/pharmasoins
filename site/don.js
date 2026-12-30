// Donation page controller for `/don` (synced with site-wide FR/EN toggle).
export const DONATION_CONFIG = Object.freeze({
  contactEmail: 'contact@pharmasoins.ca',
  presetAmountsCad: [5, 10, 25, 50],
  defaultAmountCad: 10,
  defaultFrequency: 'monthly',
  minAmountCad: 1,
  maxAmountCad: 10000,
});

export const DON_COPY = Object.freeze({
  fr: {
    htmlLang: 'fr-CA',
    pageTitle: 'Soutenir pharmasoins.ca | Pharmasoins',
    pageDescription: 'Soutenez pharmasoins.ca, plateforme québécoise gratuite, à but non lucratif et open source (licence GNU GPLv3) pour la pharmacie.',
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
    eyebrow: 'Soutien communautaire',
    heroTitle: 'Soutenir pharmasoins.ca',
    heroLead: 'Pharmasoins.ca restera toujours gratuit, à but non lucratif et open source (licence GNU GPLv3).',
    missionTitle: 'Pourquoi soutenir le projet?',
    missionValues: 'Ce projet est volontairement gratuit et open source parce que je crois profondément à l’accès universel aux soins de santé, à la liberté de choisir ses fournisseurs sans dépendance imposée, à la collaboration entre pharmaciens et autres professionnels de la santé, et à l’avancement du rôle de notre profession.',
    missionSupport: 'Concevoir, héberger et maintenir la plateforme demande du temps et entraîne des coûts continus. Vos dons permettent de faire évoluer le site, de corriger les bogues et d’ajouter de nouvelles fonctionnalités demandées par les utilisateurs.',
    missionDirectLead: 'Pour toute question liée au soutien ou pour contribuer directement par courriel : ',
    missionDirectTail: '.',
    missionGithubLink: 'Voir le code source sur GitHub (licence GNU GPLv3)',
    methodsAria: 'Modes de contribution',
    stripeTitle: 'Carte, Apple Pay ou Google Pay',
    freqAria: 'Fréquence de contribution',
    freqMonthly: 'Don mensuel',
    freqOnce: 'Don unique',
    presetsAria: 'Montants prédéfinis en CAD',
    presetLabel: (amount) => `${amount} $`,
    customLabel: 'Autre montant (CAD)',
    amountSuffixMonthly: 'CAD / mois',
    amountSuffixOnce: 'CAD',
    monthlyCancelNote: 'Modifiable ou annulable en tout temps à partir de votre reçu par courriel.',
    submitLabel: (amount, frequency) => {
      const formatted = formatShortCad(amount, 'fr');
      return frequency === 'monthly' ? `Donner ${formatted} / mois` : `Donner ${formatted}`;
    },
    submitting: 'Redirection…',
    errAmount: `Montant invalide : entre ${DONATION_CONFIG.minAmountCad},00 $ et ${DONATION_CONFIG.maxAmountCad} $ CAD.`,
    errUnavailable: `Le paiement par carte n’est pas activé pour le moment. Écrivez-nous à ${DONATION_CONFIG.contactEmail}.`,
    errTier: (amounts) => `Montants mensuels disponibles : ${amounts.map((n) => `${n} $`).join(', ')}.`,
    errGeneric: 'Impossible d’ouvrir le paiement pour le moment. Réessayez dans quelques instants.',
    bannerSuccess: 'Merci beaucoup pour votre don et votre soutien à pharmasoins.ca ! Un reçu vous sera envoyé par courriel.',
    bannerCanceled: 'Paiement annulé — aucun montant débité.',
    thanksTitle: 'Merci',
    thanksBody: 'Merci d’utiliser pharmasoins.ca et de contribuer à faire avancer la profession de pharmacien et la collaboration en santé.',
    thanksContactLead: 'Des questions ou des suggestions ? Écrivez-nous à ',
    thanksContactTail: '.',
    noteTitle: 'À propos des dons',
    noteBody: 'Les dons sont entièrement volontaires. Comme pharmasoins.ca est un projet communautaire indépendant et non un organisme de bienfaisance enregistré, aucun reçu d’impôt officiel n’est délivré. La plateforme reste gratuite et identique pour tous.',
  },
  en: {
    htmlLang: 'en',
    pageTitle: 'Support pharmasoins.ca | Pharmasoins',
    pageDescription: 'Support pharmasoins.ca, a free, non-profit, open-source (GNU GPLv3) pharmacy platform built in Quebec.',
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
    eyebrow: 'Community support',
    heroTitle: 'Support pharmasoins.ca',
    heroLead: 'Pharmasoins.ca will always remain free, non-profit, and open source (GNU GPLv3).',
    missionTitle: 'Why support this project?',
    missionValues: 'This project is purposely free and open source because I truly believe in universal access to healthcare, no vendor lock-in, collaboration between pharmacists and other healthcare professionals, and expanding the scope of our profession.',
    missionSupport: 'Building, hosting, and maintaining the platform takes ongoing time and incurs real costs. Your donations help keep the site running while supporting continuous improvements, bug fixes, and new features requested by users.',
    missionDirectLead: 'For any support question or direct contribution by email: ',
    missionDirectTail: '.',
    missionGithubLink: 'View source code on GitHub (GNU GPLv3)',
    methodsAria: 'Donation methods',
    stripeTitle: 'Card, Apple Pay, or Google Pay',
    freqAria: 'Donation frequency',
    freqMonthly: 'Monthly donation',
    freqOnce: 'One-time donation',
    presetsAria: 'Preset CAD amounts',
    presetLabel: (amount) => `$${amount}`,
    customLabel: 'Other amount (CAD)',
    amountSuffixMonthly: 'CAD / mo',
    amountSuffixOnce: 'CAD',
    monthlyCancelNote: 'Modify or cancel anytime from your email receipt.',
    submitLabel: (amount, frequency) => {
      const formatted = formatShortCad(amount, 'en');
      return frequency === 'monthly' ? `Donate ${formatted} / mo` : `Donate ${formatted}`;
    },
    submitting: 'Redirecting…',
    errAmount: `Invalid amount: enter $${DONATION_CONFIG.minAmountCad}.00–$${DONATION_CONFIG.maxAmountCad} CAD.`,
    errUnavailable: `Card checkout is not enabled here yet. Write to us at ${DONATION_CONFIG.contactEmail}.`,
    errTier: (amounts) => `Available monthly amounts: ${amounts.map((n) => `$${n}`).join(', ')}.`,
    errGeneric: 'Unable to start checkout right now. Please try again in a moment.',
    bannerSuccess: 'Thank you so much for your donation and support for pharmasoins.ca! A receipt will be sent by email.',
    bannerCanceled: 'Checkout canceled — no charge was made.',
    thanksTitle: 'Thank you',
    thanksBody: 'Thank you for using pharmasoins.ca and for helping move the pharmacy profession and healthcare collaboration forward.',
    thanksContactLead: 'Have a question or a suggestion? Write to us at ',
    thanksContactTail: '.',
    noteTitle: 'About donations',
    noteBody: 'All donations are completely voluntary. Because pharmasoins.ca is an independent community project rather than a registered charity, official tax receipts cannot be issued. The platform remains free and identical for everyone.',
  },
});

export function formatShortCad(amount, locale) {
  const rounded = Math.round(Number(amount) * 100) / 100;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  return locale === 'en' ? `$${formatted}` : `${formatted.replace('.', ',')} $`;
}

export function formatCad(amount, locale) {
  return `${formatShortCad(amount, locale)} CAD`;
}

export function validateClientAmount(rawValue) {
  const num = typeof rawValue === 'number' ? rawValue : Number(String(rawValue ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(num) || num < DONATION_CONFIG.minAmountCad || num > DONATION_CONFIG.maxAmountCad) {
    return null;
  }
  const cents = Math.round(num * 100);
  if (Math.abs(num * 100 - cents) > 1e-6 || cents < 100) return null;
  return cents / 100;
}

export function isTrustedStripeRedirect(url) {
  return typeof url === 'string' && /^https:\/\/(?:checkout|buy|donate)\.stripe\.com\//.test(url);
}

function detectInitialLocale() {
  try {
    const paramLang = new URLSearchParams(window.location.search).get('lang');
    if (paramLang === 'en' || paramLang === 'fr') return paramLang;
    const siteLang = window.pharmasoinsSiteLang?.get?.();
    if (siteLang === 'en' || siteLang === 'fr') return siteLang;
  } catch { /* ignore storage errors */ }
  return 'fr';
}

if (typeof document !== 'undefined') {
  const initDonPage = () => {
    let locale = detectInitialLocale();
    let frequency = DONATION_CONFIG.defaultFrequency;
    let selectedAmount = DONATION_CONFIG.defaultAmountCad;

    const $ = (id) => document.getElementById(id);
    const customInput = $('don-custom-amount');
    const submitBtn = $('don-stripe-submit');
    const errorEl = $('don-stripe-error');
    const monthlyNote = $('don-monthly-note');
    const amountSuffix = $('don-amount-suffix');
    const statusBanner = $('don-status-banner');
    const presetButtons = [...document.querySelectorAll('.don-preset-btn')];
    const freqButtons = [...document.querySelectorAll('.don-freq-btn')];

    const copyFor = () => DON_COPY[locale] || DON_COPY.fr;

    function renderStatusBanner() {
      if (!statusBanner) return;
      const status = new URLSearchParams(window.location.search).get('status');
      const copy = copyFor();
      if (status === 'success') {
        statusBanner.textContent = copy.bannerSuccess;
        statusBanner.className = 'don-status-banner is-success';
        statusBanner.hidden = false;
      } else if (status === 'canceled') {
        statusBanner.textContent = copy.bannerCanceled;
        statusBanner.className = 'don-status-banner is-canceled';
        statusBanner.hidden = false;
      } else {
        statusBanner.hidden = true;
      }
    }

    function syncAmountUi() {
      const copy = copyFor();
      const valid = validateClientAmount(customInput ? customInput.value : selectedAmount);
      const displayAmount = valid ?? selectedAmount;

      for (const btn of presetButtons) {
        const amt = Number(btn.dataset.amount);
        btn.textContent = copy.presetLabel(amt);
        const active = valid === amt;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      for (const btn of freqButtons) {
        const active = btn.dataset.frequency === frequency;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      if (monthlyNote) monthlyNote.hidden = frequency !== 'monthly';
      if (amountSuffix) amountSuffix.textContent = frequency === 'monthly' ? copy.amountSuffixMonthly : copy.amountSuffixOnce;
      if (submitBtn && !submitBtn.disabled) {
        submitBtn.textContent = copy.submitLabel(displayAmount, frequency);
      }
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

      renderStatusBanner();
      syncAmountUi();
    }

    window.addEventListener('pharmasoins:langchange', (event) => {
      applyLocale(event?.detail?.lang === 'en' ? 'en' : 'fr');
    });

    for (const btn of freqButtons) {
      btn.addEventListener('click', () => {
        frequency = btn.dataset.frequency === 'monthly' ? 'monthly' : 'one_time';
        if (errorEl) errorEl.hidden = true;
        syncAmountUi();
      });
    }

    for (const btn of presetButtons) {
      btn.addEventListener('click', () => {
        const amt = Number(btn.dataset.amount);
        selectedAmount = amt;
        if (customInput) customInput.value = String(amt);
        if (errorEl) errorEl.hidden = true;
        syncAmountUi();
      });
    }

    if (customInput) {
      customInput.addEventListener('input', () => {
        const parsed = validateClientAmount(customInput.value);
        if (parsed !== null) selectedAmount = parsed;
        if (errorEl) errorEl.hidden = true;
        syncAmountUi();
      });
      customInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitBtn?.click();
        }
      });
    }

    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        const copy = copyFor();
        const amount = validateClientAmount(customInput ? customInput.value : selectedAmount);
        if (amount === null) {
          if (errorEl) {
            errorEl.textContent = copy.errAmount;
            errorEl.hidden = false;
          }
          customInput?.focus();
          return;
        }
        if (errorEl) errorEl.hidden = true;
        submitBtn.disabled = true;
        submitBtn.textContent = copy.submitting;
        try {
          const response = await fetch('/api/donate/checkout', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ amount, frequency, locale }),
          });
          const data = await response.json().catch(() => null);
          if (response.ok && data?.ok && isTrustedStripeRedirect(data.url)) {
            window.location.assign(data.url);
            return;
          }
          if (data?.code === 'stripe-not-configured') {
            if (errorEl) {
              errorEl.textContent = copy.errUnavailable;
              errorEl.hidden = false;
            }
          } else if (data?.code === 'monthly-tier-unavailable' && Array.isArray(data.availableAmounts)) {
            if (errorEl) {
              errorEl.textContent = copy.errTier(data.availableAmounts);
              errorEl.hidden = false;
            }
          } else if (data?.code === 'invalid-amount') {
            if (errorEl) {
              errorEl.textContent = copy.errAmount;
              errorEl.hidden = false;
            }
          } else if (errorEl) {
            errorEl.textContent = copy.errGeneric;
            errorEl.hidden = false;
          }
        } catch {
          if (errorEl) {
            errorEl.textContent = copy.errGeneric;
            errorEl.hidden = false;
          }
        } finally {
          submitBtn.disabled = false;
          syncAmountUi();
        }
      });
    }

    applyLocale(locale);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDonPage);
  else initDonPage();
}
