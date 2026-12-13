// Public/patient theme & FR/EN site language bootstrap. Loaded synchronously from each public
// page head so preferences apply before first paint. Display preference only, stored locally in
// this browser (`pharmasoins:theme`, `pharmasoins:lang`, `ps_text_scale`). No inline script; page CSP is unchanged.
(function publicThemeAndLang() {
  var THEME_KEY = 'pharmasoins:theme';
  var LANG_KEY = 'pharmasoins:lang';
  var INTAKE_LANG_KEY = 'aipharmagent.intake.lang';
  var TEXT_SCALE_KEY = 'ps_text_scale';
  var ALLOWED_THEMES = { light: true, dark: true };
  var ALLOWED_LANGS = { fr: true, en: true };
  var currentTheme = 'light';
  var currentLang = 'fr';
  var currentTextScale = 'normal';
  var cachedFrText = new WeakMap();
  var cachedFrAttr = new WeakMap();

  try {
    var storedTheme = window.localStorage.getItem(THEME_KEY);
    if (storedTheme && ALLOWED_THEMES[storedTheme]) currentTheme = storedTheme;
  } catch (error) {
    // Blocked storage keeps the light default; the page must still render.
  }

  try {
    var storedTextScale = window.localStorage.getItem(TEXT_SCALE_KEY);
    if (storedTextScale === 'large') currentTextScale = 'large';
  } catch (error) {
    // Blocked storage keeps the normal text scale.
  }
  if (currentTextScale === 'large') document.documentElement.dataset.textScale = 'large';

  try {
    var urlLang = new URLSearchParams(window.location.search).get('lang');
    var hasIntakeSelect = false;
    try { hasIntakeSelect = window.location.pathname.indexOf('/formulaire') === 0; } catch (e) {}
    if (!hasIntakeSelect && (urlLang === 'fr' || urlLang === 'en')) {
      currentLang = urlLang;
    } else {
      var storedLang = window.localStorage.getItem(LANG_KEY);
      if (storedLang && ALLOWED_LANGS[storedLang]) currentLang = storedLang;
    }
  } catch (error) {
    // Blocked storage keeps the French default.
  }

  function syncThemeButton(btn) {
    if (!btn) return;
    if (document.getElementById('site-lang-toggle')) {
      if (currentLang === 'en') {
        btn.dataset.labelDark = 'Switch to dark mode';
        btn.dataset.labelLight = 'Switch to light mode';
      } else {
        btn.dataset.labelDark = 'Passer au mode sombre';
        btn.dataset.labelLight = 'Passer au mode clair';
      }
    }
    var isDark = currentTheme === 'dark';
    var labelDark = btn.dataset.labelDark || 'Passer au mode sombre';
    var labelLight = btn.dataset.labelLight || 'Passer au mode clair';
    var label = isDark ? labelLight : labelDark;
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }

  function syncTextScaleButton(btn) {
    if (!btn) return;
    var isEn = currentLang === 'en' || document.documentElement.lang === 'en';
    var labelLarge = isEn ? 'Increase text size' : 'Agrandir le texte';
    var labelNormal = isEn ? 'Normal text size' : 'Taille de texte normale';
    btn.dataset.labelLarge = labelLarge;
    btn.dataset.labelNormal = labelNormal;
    var isLarge = currentTextScale === 'large';
    var label = isLarge ? labelNormal : labelLarge;
    btn.setAttribute('aria-pressed', isLarge ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }

  function syncLangButton(btn) {
    if (!btn) return;
    var isEn = currentLang === 'en';
    var label = isEn ? 'Passer en français' : 'Switch to English';
    btn.setAttribute('aria-pressed', isEn ? 'true' : 'false');
    // WCAG 2.5.3: the accessible name must contain the visible text (FR / EN).
    btn.setAttribute('aria-label', 'FR / EN, ' + label);
    btn.setAttribute('title', label);
    var frSpan = btn.querySelector('[data-lang-opt="fr"]');
    var enSpan = btn.querySelector('[data-lang-opt="en"]');
    if (frSpan) frSpan.classList.toggle('is-active', !isEn);
    if (enSpan) enSpan.classList.toggle('is-active', isEn);
  }

  function setTextWithCache(el, enText, lang) {
    if (!el) return;
    if (!cachedFrText.has(el)) cachedFrText.set(el, el.textContent);
    el.textContent = lang === 'en' ? enText : cachedFrText.get(el);
  }

  function setAttrWithCache(el, attr, enValue, lang) {
    if (!el) return;
    var map = cachedFrAttr.get(el);
    if (!map) {
      map = {};
      cachedFrAttr.set(el, map);
    }
    if (!Object.prototype.hasOwnProperty.call(map, attr)) map[attr] = el.getAttribute(attr);
    var nextVal = lang === 'en' ? enValue : map[attr];
    if (nextVal !== null && nextVal !== undefined) el.setAttribute(attr, nextVal);
  }

  function applyDocumentsFallback(lang) {
    if (!document.body || !document.body.classList.contains('comment') || !document.getElementById('confidentialite')) return;
    if (!cachedFrText.has(document)) cachedFrText.set(document, document.title);
    document.title = lang === 'en' ? 'Documents | Pharmasoins' : cachedFrText.get(document);
    var pairs = [
      ['a.skip', 'Skip to content'],
      ['.mark small', 'Pharmacy · Quebec'],
      ['header nav a[href="/"]', 'Home'],
      ['header nav a[href="/patient.html"]', 'Patient'],
      ['header nav a[href="/professionnel.html"]', 'Pharmacist'],
      ['header nav a[href="/documents.html"]', 'Documents'],
      ['header nav a[href="/don.html"]', 'Donate'],
      ['#title', 'Prepare a consultation. Understand your references.'],
      ['.comment-intro .home-lede', 'Pharmasoins helps patients prepare a consultation request and gives Quebec pharmacists verifiable references. Free. No account for patients.'],
      ['.doc-cards a[href^="/formulaire"] .eyebrow', 'For patients'],
      ['.doc-cards a[href^="/formulaire"] strong', 'Fill out the form'],
      ['.doc-cards a[href^="/formulaire"] span:last-child', 'No account required. Your pharmacist reviews your answers when you present your code.'],
      ['.doc-cards a[href="/tableau"] .eyebrow', 'For pharmacists'],
      ['.doc-cards a[href="/tableau"] strong', 'Open dashboard'],
      ['.doc-cards a[href="/tableau"] span:last-child', 'Receive and track patient requests.'],
      ['.doc-cards a[href="#sources"] .eyebrow', 'References & sources'],
      ['.doc-cards a[href="#sources"] strong', 'View sources'],
      ['.doc-cards a[href="#sources"] span:last-child', 'Published excerpts, collection targets, and limits.'],
      ['#pour-qui .eyebrow', 'Audiences'],
      ['#pour-qui-title', 'Who is this project for?'],
      ['#questions .eyebrow', 'Questions'],
      ['#questions-title', 'What the project aims to document better'],
      ['#fonctionnement .eyebrow', 'How it works'],
      ['#fonctionnement-title', 'Verified sources before sharing'],
      ['#sources .eyebrow', 'References'],
      ['#sources-title', 'Local references, with clear limits'],
      ['#collaboration .eyebrow', 'Collaboration'],
      ['#collaboration-title', 'Free, collaborative, and built to be open'],
      ['#confidentialite .eyebrow', 'Privacy & terms'],
      ['#confidentialite-title', 'What is collected, by whom, and what is not'],
      ['footer a[href="/"]', 'Home'],
      ['footer a[href="/#a-propos"]', 'About'],
      ['footer a[href="#confidentialite"]', 'Privacy & rights'],
      ['footer a[href="/conditions.html"]', 'Terms'],
      ['footer a[href="/professionnel.html"]', 'Pharmacist space'],
      ['footer a[href^="/don"]', 'Donate'],
      ['footer a[href^="/commentaires"]', 'Feedback'],
      ['footer [data-i18n="footerRprpTitle"]', 'Privacy Officer (RPRP) — Pharmacist'],
      ['footer a[href$="adoption-loi25-pharmacie.md"]', 'Law 25 — pharmacy adoption sheet'],
      ['footer a[href$="vendor-efvp-checklist.md"]', 'EFVP checklist'],
      ['footer a[href$="incident-response.md"]', 'Incident response guide'],
    ];
    for (var i = 0; i < pairs.length; i += 1) {
      setTextWithCache(document.querySelector(pairs[i][0]), pairs[i][1], lang);
    }
    setTextWithCache(document.querySelector('header nav a[href="/faq.html"]'), 'FAQ', lang);
    setTextWithCache(document.querySelector('footer a[href="/faq.html"]'), 'FAQ', lang);
    var formCard = document.querySelector('.doc-cards a[href^="/formulaire"]');
    if (formCard) setAttrWithCache(formCard, 'href', '/formulaire?lang=en', lang);
  }

  var COOKIE_KEY = 'pharmasoins:cookie-consent';

  function isDemoPage() {
    try {
      return window.location.pathname.indexOf('/patient-demo') === 0;
    } catch (error) {
      return false;
    }
  }

  function clearLegacyCookieConsent() {
    if (isDemoPage()) return;
    try {
      if (window.localStorage.getItem(COOKIE_KEY) !== null) {
        window.localStorage.removeItem(COOKIE_KEY);
      }
    } catch (error) { /* ignore */ }
  }

  function applyTheme(value) {
    currentTheme = ALLOWED_THEMES[value] ? value : 'light';
    document.documentElement.dataset.theme = currentTheme;
    syncThemeButton(document.getElementById('theme-toggle'));
  }

  function applyTextScale(value, opts) {
    var persist = Boolean(opts && opts.persist);
    currentTextScale = value === 'large' ? 'large' : 'normal';
    if (currentTextScale === 'large') document.documentElement.dataset.textScale = 'large';
    else delete document.documentElement.dataset.textScale;
    if (persist) {
      try { window.localStorage.setItem(TEXT_SCALE_KEY, currentTextScale); } catch (error) { /* display only */ }
    }
    syncTextScaleButton(document.getElementById('a11y-text-toggle'));
    return currentTextScale;
  }

  function applyLang(value, opts) {
    var persist = Boolean(opts && opts.persist);
    currentLang = value === 'en' ? 'en' : 'fr';
    document.documentElement.dataset.siteLang = currentLang;
    if (document.getElementById('site-lang-toggle')) {
      document.documentElement.lang = currentLang === 'en' ? 'en' : 'fr-CA';
    }
    if (persist) {
      try {
        window.localStorage.setItem(LANG_KEY, currentLang);
        window.localStorage.setItem(INTAKE_LANG_KEY, currentLang);
      } catch (error) { /* display only */ }
    }
    syncLangButton(document.getElementById('site-lang-toggle'));
    syncThemeButton(document.getElementById('theme-toggle'));
    syncTextScaleButton(document.getElementById('a11y-text-toggle'));
    applyDocumentsFallback(currentLang);
    try {
      window.dispatchEvent(new CustomEvent('pharmasoins:langchange', { detail: { lang: currentLang } }));
    } catch (error) { /* ignore in constrained contexts */ }
    return currentLang;
  }

  window.pharmasoinsSiteLang = {
    get: function getLang() { return currentLang; },
    set: function setLang(next, opts) { return applyLang(next, opts); },
    toggle: function toggleLang() { return applyLang(currentLang === 'en' ? 'fr' : 'en', { persist: true }); },
  };

  window.pharmasoinsTextScale = {
    get: function getTextScale() { return currentTextScale; },
    set: function setTextScale(next, opts) { return applyTextScale(next, opts); },
    toggle: function toggleTextScale() { return applyTextScale(currentTextScale === 'large' ? 'normal' : 'large', { persist: true }); },
  };

  applyTheme(currentTheme);
  document.documentElement.dataset.siteLang = currentLang;

  function init() {
    var themeBtn = document.getElementById('theme-toggle');
    if (themeBtn) {
      syncThemeButton(themeBtn);
      if (!themeBtn.dataset.psThemeBound) {
        themeBtn.dataset.psThemeBound = '1';
        themeBtn.addEventListener('click', function onThemeToggle() {
          applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
          try { window.localStorage.setItem(THEME_KEY, currentTheme); } catch (error) { /* display only */ }
        });
      }
    }
    var langBtn = document.getElementById('site-lang-toggle');
    if (langBtn) {
      syncLangButton(langBtn);
      if (!langBtn.dataset.psThemeBound) {
        langBtn.dataset.psThemeBound = '1';
        langBtn.addEventListener('click', function onSiteLangToggle() {
          window.pharmasoinsSiteLang.toggle();
        });
      }
    }
    var textScaleBtn = document.getElementById('a11y-text-toggle');
    if (textScaleBtn) {
      syncTextScaleButton(textScaleBtn);
      if (!textScaleBtn.dataset.psThemeBound) {
        textScaleBtn.dataset.psThemeBound = '1';
        textScaleBtn.addEventListener('click', function onTextScaleToggle() {
          window.pharmasoinsTextScale.toggle();
        });
      }
    }
    clearLegacyCookieConsent();
    if (currentLang === 'en' && document.getElementById('site-lang-toggle')) {
      applyLang('en', { persist: false });
    }
  }

  window.pharmasoinsThemeRebind = init;

  function resyncTextScaleButton() {
    syncTextScaleButton(document.getElementById('a11y-text-toggle'));
  }

  window.addEventListener('pharmasoins:langchange', resyncTextScaleButton);
  window.addEventListener('pharmasoins:sitelang', resyncTextScaleButton);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}());
