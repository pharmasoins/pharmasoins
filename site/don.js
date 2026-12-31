// Support & contribute page controller for `/don` (synced with site-wide FR/EN toggle).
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
    missionTitle: 'Pourquoi soutenir le projet ?',
    missionVisionLead: 'Pharmasoins.ca vise à devenir la ',
    missionVisionStrong: '« Linux Foundation » des soins pharmaceutiques',
    missionVisionTail: ' : une infrastructure open source neutre, qui n’appartient à aucune bannière ni à aucun fabricant, construite collectivement au service de toute la profession et de la population.',
    missionCollective: 'Plutôt que de dupliquer des outils propriétaires fermés, nous mutualisons l’effort clinique et technique pour offrir un bien commun numérique durable, gratuit et adoptable partout — autant en pharmacie indépendante que dans l’ensemble des bannières.',
    missionSupport: 'Concevoir, héberger et maintenir la plateforme entraîne des coûts continus (serveurs canadiens, inférence IA, maintenance). Vos dons permettent de faire évoluer l’outil et de le garder totalement indépendant.',
    missionDirectLead: 'Pour toute question sur le soutien financier ou collectif : ',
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
    contribTitle: 'Autres façons de contribuer',
    contribLead: 'Le financement n’est pas la seule façon d’aider : Pharmasoins avance grâce à la contribution collective des pharmaciens, développeurs et chercheurs.',
    contrib1Title: 'Cerveau clinique et graphe de contexte',
    contrib1Body: 'Enrichissez notre graphe de contexte avec des algorithmes décisionnels, des protocoles cliniques et des repères pratiques (ex. PL 67) afin de bâtir un « cerveau » clinique plus rigoureux pour l’assistant IA.',
    contrib1Cta: 'Proposer du contenu clinique →',
    contrib2Title: 'Code et développement open source',
    contrib2Body: 'Participez directement au développement sur GitHub : correction de bogues, nouvelles fonctionnalités, amélioration de l’interface ou révision de code. Tous les contributeurs sont crédités publiquement.',
    contrib2Cta: 'Contribuer sur GitHub →',
    contrib3Title: 'Retours terrain, formation et recherche',
    contrib3Body: 'Signalez un bogue, proposez une amélioration, présentez Pharmasoins librement dans vos formations (UFC, webinaires, conférences, cours universitaires) ou menez des projets de recherche indépendants sur son impact clinique.',
    contrib3Cta: 'Partager un commentaire →',
    charterTitle: 'Charte d’indépendance et de neutralité',
    charter1Title: 'Dans l’application clinique',
    charter1B1: 'Aucune publicité, aucun logo commercial et aucune exclusivité dans l’interface de travail.',
    charter1B2: 'Indépendance clinique totale : aucun droit de regard commercial sur les protocoles.',
    charter1B3: 'Aucun accès aux données d’utilisation ni aux dossiers patients.',
    charter2Title: 'Gouvernance et transparence',
    charter2B1: 'Contributeurs cliniques et techniques identifiés publiquement (modèle GitHub).',
    charter2B2: 'Transparence financière sur les coûts d’infrastructure et le bilan.',
    charter2B3: 'Soutien collectif neutre ouvert à tout l’écosystème (individus, associations, fondations, industrie), sans exclusivité.',
    charter3Title: 'Neutralité et rayonnement libre',
    charter3B1: 'Indépendant de toutes les bannières et de l’industrie, adoptable dans tout milieu de pratique.',
    charter3B2: 'Libre d’être présenté dans les formations UFC, webinaires, conférences et milieux universitaires, sans co-branding de l’application.',
    charter3B3: 'Ouvert aux projets académiques indépendants évaluant l’impact sur la pratique (PL 67).',
    noteTitle: 'À propos des dons et contact',
    noteBody: 'Les dons sont entièrement volontaires. Comme pharmasoins.ca est un projet communautaire indépendant et non un organisme de bienfaisance enregistré, aucun reçu d’impôt officiel n’est délivré. La plateforme reste gratuite et identique pour tous.',
    noteThanksLead: 'Merci de faire avancer la profession et la collaboration en santé. Questions ou suggestions : ',
    noteThanksMid: ' — Soutien ou dons : ',
    noteThanksTail: '.',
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
    missionTitle: 'Why support the project?',
    missionVisionLead: 'Pharmasoins.ca aims to be the ',
    missionVisionStrong: '"Linux Foundation" of pharmaceutical care',
    missionVisionTail: ': a neutral, open-source infrastructure that belongs to no pharmacy banner or manufacturer, built collectively to serve the entire profession and the public.',
    missionCollective: 'Rather than duplicating closed proprietary tools, we pool clinical and technical effort to build a lasting digital public good that is free and usable everywhere—across independent pharmacies and all banners alike.',
    missionSupport: 'Designing, hosting, and maintaining the platform involves ongoing costs (Canadian infrastructure, AI inference, maintenance). Your donations keep the platform evolving and fully independent.',
    missionDirectLead: 'For questions about financial or collective support: ',
    missionDirectTail: '.',
    missionGithubLink: 'View source code on GitHub (GNU GPLv3 license)',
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
    contribTitle: 'Other ways to contribute',
    contribLead: 'Funding is only one way to help: Pharmasoins grows through the collective contributions of pharmacists, developers, and researchers.',
    contrib1Title: 'Clinical knowledge & context graph',
    contrib1Body: 'Contribute clinical algorithms, decision trees, protocols, and practice frameworks (e.g., Bill 67) to our context graph to build a stronger clinical "brain" for the AI assistant.',
    contrib1Cta: 'Contribute clinical knowledge →',
    contrib2Title: 'Code & open-source development',
    contrib2Body: 'Contribute directly on GitHub: bug fixes, new features, UI improvements, or code reviews. All technical and clinical contributors are publicly credited.',
    contrib2Cta: 'Contribute on GitHub →',
    contrib3Title: 'Feedback, education & research',
    contrib3Body: 'Report bugs, suggest workflow improvements, freely showcase Pharmasoins in continuing education (CE, webinars, conferences, university courses), or run independent academic studies measuring its clinical impact.',
    contrib3Cta: 'Share feedback →',
    charterTitle: 'Charter of independence & neutrality',
    charter1Title: 'Inside the clinical app',
    charter1B1: 'No advertising, no commercial logos, and no exclusivity in the clinical workspace.',
    charter1B2: 'Full clinical independence: zero commercial say over clinical protocols.',
    charter1B3: 'Zero access to usage data or patient records.',
    charter2Title: 'Governance & transparency',
    charter2B1: 'Clinical and technical contributors publicly credited (GitHub model).',
    charter2B2: 'Financial transparency on infrastructure costs and balance.',
    charter2B3: 'Neutral collective support open to the entire ecosystem (individuals, associations, foundations, industry), without exclusivity.',
    charter3Title: 'Neutrality & open sharing',
    charter3B1: 'Independent of all pharmacy banners and industry, usable in any practice setting.',
    charter3B2: 'Free to present in CE sessions, webinars, conferences, and universities, without app co-branding.',
    charter3B3: 'Open to independent academic research evaluating real-world practice impact (Bill 67).',
    noteTitle: 'About donations & contact',
    noteBody: 'Donations are entirely voluntary. Because pharmasoins.ca is an independent community project rather than a registered charity, no official tax receipt is issued. The platform remains free and identical for everyone.',
    noteThanksLead: 'Thank you for helping advance pharmacy practice and healthcare collaboration. Questions or suggestions: ',
    noteThanksMid: ' — Support or donations: ',
    noteThanksTail: '.',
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
