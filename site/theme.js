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

  var urlLangWasExplicit = false;
  try {
    var urlLang = new URLSearchParams(window.location.search).get('lang');
    var hasIntakeSelect = false;
    try { hasIntakeSelect = window.location.pathname.indexOf('/formulaire') === 0; } catch (e) {}
    if (!hasIntakeSelect && (urlLang === 'fr' || urlLang === 'en')) {
      currentLang = urlLang;
      urlLangWasExplicit = true;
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
    var labelLarge = isEn ? 'A+ Increase text size' : 'A+ Agrandir le texte';
    var labelNormal = isEn ? 'A+ Normal text size' : 'A+ Taille de texte normale';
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

  function purgeExpiredPatientStorage() {
    if (isDemoPage()) return;
    var now = Date.now();
    var ttl = 7 * 24 * 60 * 60 * 1000;
    try {
      var rawDraft = window.localStorage.getItem('ps_consultation_draft_v1');
      if (rawDraft) {
        var parsedDraft = JSON.parse(rawDraft);
        if (!parsedDraft || typeof parsedDraft.savedAt !== 'number' || (now - parsedDraft.savedAt) > ttl) {
          window.localStorage.removeItem('ps_consultation_draft_v1');
        }
      }
    } catch (error) { /* ignore */ }
    try {
      var rawHandoffs = window.localStorage.getItem('pharmasoins.handoffs.v1');
      if (rawHandoffs) {
        var parsedList = JSON.parse(rawHandoffs);
        if (Array.isArray(parsedList)) {
          var fresh = parsedList.filter(function keepFresh(entry) {
            var ts = Number((entry && (entry.updatedAt || entry.createdAt)) || 0);
            return Number.isFinite(ts) && ts > 0 && (now - ts) <= ttl;
          });
          if (fresh.length === 0) window.localStorage.removeItem('pharmasoins.handoffs.v1');
          else if (fresh.length !== parsedList.length) window.localStorage.setItem('pharmasoins.handoffs.v1', JSON.stringify(fresh));
        }
      }
    } catch (error) { /* ignore */ }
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
    purgeExpiredPatientStorage();
    if (currentLang === 'en' && document.getElementById('site-lang-toggle')) {
      applyLang('en', { persist: urlLangWasExplicit });
    } else if (urlLangWasExplicit && currentLang === 'fr') {
      try {
        window.localStorage.setItem(LANG_KEY, 'fr');
        window.localStorage.setItem(INTAKE_LANG_KEY, 'fr');
      } catch (error) { /* ignore */ }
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
