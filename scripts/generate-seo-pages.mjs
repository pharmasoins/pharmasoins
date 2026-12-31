// Programmatic bilingual (fr-CA / en-CA) static SEO page generator for Cloudflare Pages.
// Generates law-abiding, OPQ-respecting public educational guides from clean-room condition
// protocols (omitting prescription dosing tables from public consumer pages), static /en/ core
// mirrors with reciprocal hreflang, and a complete multilingual sitemap.xml inside dist/.
import fs from 'node:fs';
import path from 'node:path';

export const SITE_ORIGIN = 'https://pharmasoins.ca';
export const SEO_LASTMOD = '2026-12-30';

const STYLES_URL = '/styles.css?v=20261228-w6';
const THEME_URL = '/theme.js?v=20261225-audit1';

export const CORE_BILINGUAL_PAIRS = Object.freeze([
  { id: 'home', fr: '/', en: '/en/' },
  { id: 'patient', fr: '/patient', en: '/en/patient' },
  { id: 'pharmacist', fr: '/professionnel', en: '/en/pharmacist' },
  { id: 'documents', fr: '/documents', en: '/en/documents' },
  { id: 'faq', fr: '/faq', en: '/en/faq' },
]);

export const CORE_FR_ONLY_ROUTES = Object.freeze([
  '/don',
  '/commentaires',
  '/formulaire',
  '/conformite',
  '/conformite-loi25',
  '/conformite-efvp',
  '/conformite-incidents',
]);

const CATEGORY_GROUPS = Object.freeze([
  {
    key: 'pl67',
    frameworks: new Set(['PL67']),
    fr: {
      title: 'Nouvelles activités — Loi 67 (en vigueur)',
      desc: 'Conditions courantes et évaluations élargies encadrées par le projet de loi 67 et l’Ordre des pharmaciens du Québec.',
      badge: 'Loi 67',
    },
    en: {
      title: 'Expanded Pharmacy Acts — Bill 67 (In Force)',
      desc: 'Common conditions and expanded clinical assessments governed by Quebec Bill 67 and the Ordre des pharmaciens du Québec (OPQ).',
      badge: 'Bill 67',
    },
  },
  {
    key: 'pl41-pl31',
    frameworks: new Set(['PL41', 'PL31']),
    fr: {
      title: 'Conditions mineures, prévention et santé voyage (Lois 41 et 31)',
      desc: 'Situations fréquentes au comptoir : infections urinaires simples, contraception d’urgence, allergies, peau, zona et voyages.',
      badge: 'Lois 41 / 31',
    },
    en: {
      title: 'Minor Ailments, Prevention & Travel Health (Bills 41 & 31)',
      desc: 'Everyday pharmacy visits: uncomplicated UTIs, emergency contraception, allergies, skin conditions, shingles, and travel care.',
      badge: 'Bills 41 / 31',
    },
  },
  {
    key: 'chronic',
    frameworks: new Set(['chronic-adjustment']),
    fr: {
      title: 'Suivi et ajustement des maladies chroniques',
      desc: 'Préparation aux suivis de pression artérielle, diabète, asthme, MPOC, anticoagulothérapie et autres conditions chroniques.',
      badge: 'Suivi chronique',
    },
    en: {
      title: 'Chronic Condition Follow-Up & Adjustments',
      desc: 'Preparing for pharmacist follow-ups on blood pressure, diabetes, asthma, COPD, anticoagulation, and other chronic conditions.',
      badge: 'Chronic care',
    },
  },
]);

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeJsonLd(obj) {
  return JSON.stringify(obj, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function cleanConditionSlug(id) {
  return String(id || '')
    .replace(/^(?:pl67|pl41|pl31|chronic)-/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function stripTitleFrameworkTag(title) {
  return String(title || '')
    .replace(/\s*\((?:PL\s*\d+(?:\s*\/\s*PL\s*\d+)?|Bill\s*\d+(?:\s*\/\s*Bill\s*\d+)?)\)\s*$/i, '')
    .trim();
}

function clampText(text, maxLen) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = (lastSpace > Math.floor(maxLen * 0.6) ? cut.slice(0, lastSpace) : cut).replace(/[,:;—–-]+$/, '');
  return `${trimmed}…`;
}

function buildPageTitle(shortTitle, lang) {
  const suffix = lang === 'en' ? ' | Pharmasoins QC' : ' | Pharmasoins';
  const mid = lang === 'en' ? ' — Quebec Pharmacy' : ' en pharmacie au Québec';
  if ((shortTitle + mid + suffix).length <= 64) return `${shortTitle}${mid}${suffix}`;
  const altMid = lang === 'en' ? ' (Quebec)' : ' (Québec)';
  if ((shortTitle + altMid + suffix).length <= 64) return `${shortTitle}${altMid}${suffix}`;
  return `${clampText(shortTitle, 64 - suffix.length)}${suffix}`;
}

function buildConditionDescription(protocol, shortTitle, lang) {
  const base = lang === 'en'
    ? `${shortTitle} at a Quebec pharmacy: Bill 67 pharmacist scope, 911 warning signs, medical exclusions, and how to prepare your visit free in 8 languages.`
    : `${shortTitle} en pharmacie au Québec : rôle du pharmacien (Loi 67), signes d’urgence 911, exclusions médicales et préparation gratuite en 8 langues.`;
  if (base.length >= 120 && base.length <= 160) return base;
  if (base.length < 120) {
    const ext = lang === 'en'
      ? `${base} Free open-source guide with official OPQ and INESSS links.`
      : `${base} Guide gratuit avec sources officielles OPQ et INESSS.`;
    return clampText(ext, 158);
  }
  const compact = lang === 'en'
    ? `${clampText(shortTitle, 48)} at a Quebec pharmacy: pharmacist scope, 911 red flags, exclusions & free 8-language visit prep.`
    : `${clampText(shortTitle, 48)} en pharmacie (Québec) : rôle du pharmacien, urgences 911, exclusions et préparation gratuite.`;
  return clampText(compact, 158);
}

function groupForFramework(framework) {
  return CATEGORY_GROUPS.find((g) => g.frameworks.has(framework)) || CATEGORY_GROUPS[1];
}

export function loadConditionProtocols(root) {
  const dir = path.join(root, 'protocols', 'conditions');
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.includes('template'))
    .sort();
  const seenSlugs = new Set();
  const items = [];
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const slug = cleanConditionSlug(raw.id || file.replace(/\.json$/, ''));
    if (!slug || seenSlugs.has(slug)) {
      throw new Error(`Duplicate or empty SEO condition slug "${slug}" from ${file}`);
    }
    seenSlugs.add(slug);
    items.push({
      file,
      slug,
      frPath: `/soins/${slug}`,
      enPath: `/en/care/${slug}`,
      group: groupForFramework(raw.framework),
      data: raw,
    });
  }
  return items;
}

function renderHreflangLinks(frPath, enPath) {
  const frUrl = `${SITE_ORIGIN}${frPath}`;
  const enUrl = `${SITE_ORIGIN}${enPath}`;
  return [
    `  <link rel="alternate" hreflang="fr-CA" href="${escHtml(frUrl)}">`,
    `  <link rel="alternate" hreflang="en-CA" href="${escHtml(enUrl)}">`,
    `  <link rel="alternate" hreflang="x-default" href="${escHtml(frUrl)}">`,
  ].join('\n');
}

function renderHead({ lang, title, description, canonicalPath, frPath, enPath, jsonLd }) {
  const canonicalUrl = `${SITE_ORIGIN}${canonicalPath}`;
  const ogLocale = lang === 'en' ? 'en_CA' : 'fr_CA';
  const ogAltLocale = lang === 'en' ? 'fr_CA' : 'en_CA';
  const ogImageAlt = lang === 'en'
    ? 'Pharmasoins: pharmacy care adapted to your needs in Quebec'
    : 'Pharmasoins : la pharmacie, adaptée à vos besoins';
  return `<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.svg?v=20261204-logo" type="image/svg+xml">
  <meta name="theme-color" content="#f6f9fc" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0B141B" media="(prefers-color-scheme: dark)">
  <title>${escHtml(title)}</title>
  <meta name="description" content="${escHtml(description)}">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <link rel="canonical" href="${escHtml(canonicalUrl)}">
${renderHreflangLinks(frPath, enPath)}
  <link rel="manifest" href="/manifest.webmanifest">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Pharmasoins">
  <meta property="og:locale" content="${ogLocale}">
  <meta property="og:locale:alternate" content="${ogAltLocale}">
  <meta property="og:title" content="${escHtml(title)}">
  <meta property="og:description" content="${escHtml(description)}">
  <meta property="og:url" content="${escHtml(canonicalUrl)}">
  <meta property="og:image" content="${SITE_ORIGIN}/og-image.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escHtml(ogImageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escHtml(title)}">
  <meta name="twitter:description" content="${escHtml(description)}">
  <meta name="twitter:image" content="${SITE_ORIGIN}/og-image.png">
  <meta name="twitter:image:alt" content="${escHtml(ogImageAlt)}">
  <link rel="alternate" type="text/plain" href="/llms.txt" title="${lang === 'en' ? 'Instructions for AI tools' : 'Instructions pour les agents'}">
  <script type="application/ld+json">
${safeJsonLd(jsonLd)}
  </script>
  <link rel="stylesheet" href="${STYLES_URL}">
  <script src="${THEME_URL}"></script>
</head>`;
}

function renderHeader({ lang, currentNav, alternateHref }) {
  const isEn = lang === 'en';
  const navItems = isEn
    ? [
        { key: 'patient', href: '/en/patient', label: 'Patient' },
        { key: 'pharmacist', href: '/en/pharmacist', label: 'Pharmacist' },
        { key: 'care', href: '/en/care', label: 'Care guides' },
        { key: 'documents', href: '/en/documents', label: 'Documents' },
        { key: 'faq', href: '/en/faq', label: 'FAQ' },
        { key: 'don', href: '/don?lang=en', label: 'Donate' },
      ]
    : [
        { key: 'patient', href: '/patient', label: 'Patient' },
        { key: 'pharmacist', href: '/professionnel', label: 'Pharmacien' },
        { key: 'care', href: '/soins', label: 'Guides de soins' },
        { key: 'documents', href: '/documents', label: 'Documents' },
        { key: 'faq', href: '/faq', label: 'FAQ' },
        { key: 'don', href: '/don', label: 'Don' },
      ];
  const homeHref = isEn ? '/en/' : '/';
  const brandSub = isEn ? 'Pharmacy · Quebec' : 'Pharmacie · Québec';
  const navAria = isEn ? 'Main navigation' : 'Navigation principale';
  const switchLabel = isEn ? 'Passer en français' : 'Switch to English';
  const switchHreflang = isEn ? 'fr-CA' : 'en-CA';
  const darkLabel = isEn ? 'Switch to dark mode' : 'Passer au mode sombre';
  const lightLabel = isEn ? 'Switch to light mode' : 'Passer au mode clair';

  const linksHtml = navItems
    .map((item) => `<a href="${item.href}"${item.key === currentNav ? ' aria-current="page"' : ''}>${escHtml(item.label)}</a>`)
    .join('');

  const langSwitchHtml = isEn
    ? `<a class="site-lang-toggle" href="${escHtml(alternateHref)}" hreflang="${switchHreflang}" lang="${switchHreflang}" aria-label="${escHtml(switchLabel)}" title="${escHtml(switchLabel)}"><span data-lang-opt="fr">FR</span><span class="site-lang-sep" aria-hidden="true">/</span><span data-lang-opt="en" class="is-active">EN</span></a>`
    : `<a class="site-lang-toggle" href="${escHtml(alternateHref)}" hreflang="${switchHreflang}" lang="${switchHreflang}" aria-label="${escHtml(switchLabel)}" title="${escHtml(switchLabel)}"><span data-lang-opt="fr" class="is-active">FR</span><span class="site-lang-sep" aria-hidden="true">/</span><span data-lang-opt="en">EN</span></a>`;

  return `  <a class="skip" href="#main">${isEn ? 'Skip to content' : 'Aller au contenu'}</a>
  <header class="bar">
    <a class="mark" href="${homeHref}"><span class="home-cross" aria-hidden="true">+</span><span>Pharmasoins<small>${brandSub}</small></span></a>
    <nav aria-label="${navAria}">${linksHtml}</nav>
    <div class="bar-utils">${langSwitchHtml}<button type="button" id="theme-toggle" class="theme-toggle" aria-label="${darkLabel}" title="${darkLabel}" aria-pressed="false" data-label-dark="${darkLabel}" data-label-light="${lightLabel}"><svg class="icon-moon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><svg class="icon-sun" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg></button></div>
  </header>`;
}

function renderFooter(lang) {
  if (lang === 'en') {
    return `    <footer class="footer"><span class="footer-brand">Pharmasoins <span>· Quebec</span></span><a href="/en/">Home</a><a href="/en/patient">Patient</a><a href="/en/pharmacist">Pharmacist</a><a href="/en/care">Care guides</a><a href="/en/documents">Documents</a><a href="/en/faq">FAQ</a><a href="/don?lang=en">Donate</a><a href="/commentaires?lang=en">Feedback</a><a href="/en/documents#privacy">Privacy</a><a href="/conditions">Terms</a><a href="https://github.com/pharmasoins/pharmasoins" target="_blank" rel="noopener noreferrer">GitHub</a><a href="https://www.facebook.com/profile.php?id=61597707914292" target="_blank" rel="noopener noreferrer">Facebook</a><span><strong>Privacy Officer (RPRP) — Pharmacist</strong> · <!--email_off--><a href="mailto:confidentialite@pharmasoins.ca">confidentialite@pharmasoins.ca</a><!--/email_off--> · Emergency: <a href="tel:911">911</a> · Info-Santé: <a href="tel:811">811</a> · GNU GPLv3</span></footer>`;
  }
  return `    <footer class="footer"><span class="footer-brand">Pharmasoins <span>· Québec</span></span><a href="/">Accueil</a><a href="/patient">Patient</a><a href="/professionnel">Pharmacien</a><a href="/soins">Guides de soins</a><a href="/documents">Documents</a><a href="/faq">FAQ</a><a href="/don">Don</a><a href="/commentaires">Commentaires</a><a href="/documents#confidentialite">Confidentialité</a><a href="/conditions">Conditions</a><a href="https://github.com/pharmasoins/pharmasoins" target="_blank" rel="noopener noreferrer">GitHub</a><a href="https://www.facebook.com/profile.php?id=61597707914292" target="_blank" rel="noopener noreferrer">Facebook</a><span><strong>Responsable de la protection des renseignements personnels (RPRP) — Pharmacien</strong> · <!--email_off--><a href="mailto:confidentialite@pharmasoins.ca">confidentialite@pharmasoins.ca</a><!--/email_off--> · Urgence : <a href="tel:911">911</a> · Info-Santé : <a href="tel:811">811</a> · Licence GNU GPLv3</span></footer>`;
}

function renderConditionGuideHtml(item, allItems, lang) {
  const isEn = lang === 'en';
  const p = item.data;
  const rawTitle = p.title?.[lang] || p.title?.fr || item.slug;
  const shortTitle = stripTitleFrameworkTag(rawTitle);
  const title = buildPageTitle(shortTitle, lang);
  const description = buildConditionDescription(p, shortTitle, lang);
  const canonicalPath = isEn ? item.enPath : item.frPath;
  const alternateHref = isEn ? item.frPath : item.enPath;
  const hubPath = isEn ? '/en/care' : '/soins';
  const homePath = isEn ? '/en/' : '/';
  const formHref = isEn ? '/formulaire?lang=en' : '/formulaire?lang=fr';
  const proHref = isEn ? '/en/pharmacist' : '/professionnel';
  const groupInfo = item.group[lang];
  const curationLabelPublic = isEn
    ? 'Source-backed clinical reference (automated multi-stage QA) — pharmacist verification required at point of care'
    : 'Référentiel clinique sourcé (assurance qualité automatisée) — vérification par un pharmacien requise au moment de l’intervention';
  const reviewedAt = p.provenance?.lastReviewedAt || p.effectiveDate || SEO_LASTMOD;

  const prerequisites = (p.regulatoryEligibility?.prerequisites || [])
    .map((x) => x.label?.[lang] || x.label?.fr)
    .filter(Boolean);
  const exclusions = (p.regulatoryEligibility?.legalExclusions || [])
    .map((x) => x.label?.[lang] || x.label?.fr)
    .filter(Boolean);
  const prepQuestions = (p.intakeQuestions || [])
    .map((q) => q.label?.[lang] || q.label?.fr)
    .filter(Boolean)
    .slice(0, 8);
  const nonPharm = (p.nonPharmacologic || [])
    .map((n) => n.label?.[lang] || n.label?.fr)
    .filter(Boolean);
  const followUps = (p.followUpPlan || [])
    .map((f) => ({
      timeframe: f.timeframe?.[lang] || f.timeframe?.fr || '',
      criteria: f.criteria?.[lang] || f.criteria?.fr || '',
      action: f.actionIfNotImproved?.[lang] || f.actionIfNotImproved?.fr || '',
    }))
    .filter((f) => f.timeframe || f.criteria);
  const citations = (p.citations || []).filter((c) => c.title && c.url);
  const related = allItems
    .filter((other) => other.slug !== item.slug && other.group.key === item.group.key)
    .slice(0, 6);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'MedicalWebPage',
        '@id': `${SITE_ORIGIN}${canonicalPath}#webpage`,
        url: `${SITE_ORIGIN}${canonicalPath}`,
        name: title,
        inLanguage: isEn ? 'en-CA' : 'fr-CA',
        description,
        dateModified: reviewedAt,
        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        about: {
          '@type': 'MedicalCondition',
          name: shortTitle,
        },
        audience: {
          '@type': 'MedicalAudience',
          audienceType: isEn ? 'Patients and Quebec community pharmacists' : 'Patients et pharmaciens communautaires du Québec',
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: isEn ? 'Home' : 'Accueil', item: `${SITE_ORIGIN}${homePath}` },
          { '@type': 'ListItem', position: 2, name: isEn ? 'Care guides' : 'Guides de soins', item: `${SITE_ORIGIN}${hubPath}` },
          { '@type': 'ListItem', position: 3, name: shortTitle, item: `${SITE_ORIGIN}${canonicalPath}` },
        ],
      },
    ],
  };

  const emergencyText = p.emergencyRouting?.emergencyGuidance?.[lang] || p.emergencyRouting?.emergencyGuidance?.fr || '';
  const infoSanteText = p.emergencyRouting?.infoSanteGuidance?.[lang] || p.emergencyRouting?.infoSanteGuidance?.fr || '';
  const lawSummary = p.regulatoryEligibility?.activeLawSummary?.[lang] || p.regulatoryEligibility?.activeLawSummary?.fr || '';
  const summaryText = p.summary?.[lang] || p.summary?.fr || '';

  return `<!doctype html>
<html lang="${isEn ? 'en-CA' : 'fr-CA'}">
${renderHead({ lang, title, description, canonicalPath, frPath: item.frPath, enPath: item.enPath, jsonLd })}
<body class="home care-page">
${renderHeader({ lang, currentNav: 'care', alternateHref })}
  <main id="main" class="home-main care-main" tabindex="-1">
    <nav class="care-breadcrumb" aria-label="${isEn ? 'Breadcrumb' : 'Fil d’Ariane'}">
      <a href="${homePath}">${isEn ? 'Home' : 'Accueil'}</a>
      <span aria-hidden="true">/</span>
      <a href="${hubPath}">${isEn ? 'Pharmacy care guides' : 'Guides de soins en pharmacie'}</a>
      <span aria-hidden="true">/</span>
      <span aria-current="page">${escHtml(shortTitle)}</span>
    </nav>

    <section class="care-hero" aria-labelledby="title">
      <p class="eyebrow"><span class="care-badge">${escHtml(groupInfo.badge)}</span> · ${isEn ? 'Quebec Pharmacy Reference Guide' : 'Guide informatif · Pharmacie au Québec'}</p>
      <h1 id="title">${escHtml(shortTitle)}</h1>
      <p class="home-lede">${escHtml(summaryText)}</p>
      <div class="cta-row">
        <a class="button" href="${formHref}">${isEn ? 'Prepare my consultation (2 min, free)' : 'Préparer ma consultation (2 min, gratuit)'}</a>
        <a class="button secondary" href="${proHref}">${isEn ? 'Pharmacist workspace' : 'Espace pharmacien'}</a>
      </div>
      <aside class="care-safety-box" role="note" aria-label="${isEn ? 'Emergency and clinical limits' : 'Urgence et limites cliniques'}">
        <p><strong>${isEn ? 'Emergency: call' : 'Urgence : composez le'} <a href="tel:911">911</a>.</strong> ${isEn ? 'Non-urgent health questions: call Info-Santé' : 'Situation non urgente : Info-Santé'} <a href="tel:811">811</a>${isEn ? ', option 1.' : ', option 1.'}</p>
        ${emergencyText ? `<p>${escHtml(emergencyText)}</p>` : ''}
        ${infoSanteText ? `<p class="care-muted">${escHtml(infoSanteText)}</p>` : ''}
      </aside>
      <p class="care-provenance-note"><strong>${isEn ? 'Information notice:' : 'Avis important :'}</strong> ${isEn
        ? 'This public page is for general preparation and educational orientation only. It does not provide individualized medical advice, diagnosis, or prescription dosing, and does not guarantee RAMQ or private insurance coverage. '
        : 'Cette page publique sert uniquement à informer et à préparer votre visite. Elle ne fournit aucun conseil clinique personnalisé, aucun diagnostic ni aucune posologie, et ne garantit aucun remboursement RAMQ ou privé. '}${escHtml(curationLabelPublic)} · ${isEn ? 'Updated:' : 'Révision documentaire :'} ${escHtml(reviewedAt)}.</p>
    </section>

    <section class="care-section" aria-labelledby="scope-heading">
      <h2 id="scope-heading">${isEn ? 'What a Quebec pharmacist can evaluate' : 'Ce que votre pharmacien peut évaluer au Québec'}</h2>
      <p>${escHtml(lawSummary)}</p>
      <p class="care-muted">${isEn
        ? 'Service availability can vary by pharmacy depending on team training and clinical capacity. Your pharmacist always makes the final clinical decision at the counter.'
        : 'La disponibilité d’un service peut varier d’une pharmacie à l’autre selon la formation et l’organisation de l’équipe. Le pharmacien conserve toujours son jugement clinique au comptoir.'}</p>
      <div class="care-two-col">
        <article class="care-card">
          <h3>${isEn ? 'General criteria checked at the counter' : 'Critères généraux vérifiés au comptoir'}</h3>
          <ul>
            ${prerequisites.map((txt) => `<li>${escHtml(txt)}</li>`).join('\n            ')}
          </ul>
        </article>
        <article class="care-card care-card-warn">
          <h3>${isEn ? 'Situations requiring a physician or NP' : 'Situations nécessitant un médecin ou une IPS'}</h3>
          <ul>
            ${exclusions.map((txt) => `<li>${escHtml(txt)}</li>`).join('\n            ')}
          </ul>
        </article>
      </div>
    </section>

    <section class="care-section" aria-labelledby="prep-heading">
      <h2 id="prep-heading">${isEn ? 'How to prepare for your pharmacy visit' : 'Comment préparer votre visite à la pharmacie'}</h2>
      <p>${isEn
        ? 'Having these details ready — or filling out our encrypted 8-language QR pre-intake form before walking up to the counter — saves time and keeps personal details private.'
        : 'Avoir ces renseignements sous la main — ou remplir le formulaire QR chiffré en 8 langues avant d’arriver au comptoir — facilite l’évaluation et protège votre discrétion.'}</p>
      <ul class="care-checklist">
        ${prepQuestions.map((q) => `<li>${escHtml(q)}</li>`).join('\n        ')}
      </ul>
    </section>

    ${(nonPharm.length || followUps.length) ? `<section class="care-section" aria-labelledby="support-heading">
      <h2 id="support-heading">${isEn ? 'General supportive measures & typical follow-up' : 'Mesures générales de soutien et suivi habituel'}</h2>
      <div class="care-two-col">
        ${nonPharm.length ? `<article class="care-card">
          <h3>${isEn ? 'General non-medication habits' : 'Mesures générales non pharmacologiques'}</h3>
          <ul>
            ${nonPharm.map((txt) => `<li>${escHtml(txt)}</li>`).join('\n            ')}
          </ul>
        </article>` : ''}
        ${followUps.length ? `<article class="care-card">
          <h3>${isEn ? 'When to reassess or seek further care' : 'Repères de suivi et quand reconsulter'}</h3>
          <ul>
            ${followUps.map((f) => `<li><strong>${escHtml(f.timeframe)} :</strong> ${escHtml(f.criteria)}${f.action ? ` ${escHtml(f.action)}` : ''}</li>`).join('\n            ')}
          </ul>
        </article>` : ''}
      </div>
    </section>` : ''}

    <section class="care-section" aria-labelledby="sources-heading">
      <h2 id="sources-heading">${isEn ? 'Official Quebec & Canadian references' : 'Sources officielles à consulter'}</h2>
      <ul class="care-sources">
        ${citations.map((c) => `<li><a href="${escHtml(c.url)}" target="_blank" rel="noopener noreferrer">${escHtml(c.authority ? `${c.authority} — ${c.title}` : c.title)}</a>${c.publishedDate ? ` <span class="care-muted">(${escHtml(c.publishedDate)})</span>` : ''}</li>`).join('\n        ')}
      </ul>
      <p class="fine">${isEn
        ? 'External links are provided for reference only and do not imply affiliation, endorsement, or automated clinical validation. Always consult the official up-to-date publication and your pharmacist.'
        : 'Les liens vers des organismes officiels sont fournis à titre de référence seulement et n’impliquent ni affiliation, ni approbation, ni validation clinique automatique. Consultez toujours les textes officiels à jour et votre pharmacien.'}</p>
    </section>

    ${related.length ? `<section class="care-section" aria-labelledby="related-heading">
      <h2 id="related-heading">${isEn ? 'Related Quebec pharmacy care guides' : 'Autres guides de soins en pharmacie au Québec'}</h2>
      <ul class="care-related-grid">
        ${related.map((r) => `<li><a href="${escHtml(isEn ? r.enPath : r.frPath)}">${escHtml(stripTitleFrameworkTag(r.data.title?.[lang] || r.data.title?.fr))}</a></li>`).join('\n        ')}
      </ul>
      <p class="care-all-link"><a class="text-link" href="${hubPath}">${isEn ? `Browse all ${allItems.length} Quebec pharmacy care guides →` : `Voir les ${allItems.length} guides de soins en pharmacie →`}</a></p>
    </section>` : ''}

    <div class="landing-cta-band">
      <div>
        <h3>${isEn ? 'Ready to prepare your pharmacy consultation?' : 'Prêt à préparer votre visite en pharmacie ?'}</h3>
        <p>${isEn ? 'Answer in 2 minutes on your phone in 8 languages — free, private, no account required.' : 'Répondez en 2 minutes sur votre téléphone en 8 langues — gratuit, confidentiel et sans compte.'}</p>
      </div>
      <div class="landing-cta-actions">
        <a class="button" href="${formHref}">${isEn ? 'Fill out the form' : 'Remplir le formulaire'}</a>
        <a class="button secondary" href="${proHref}">${isEn ? 'Pharmacy space' : 'Espace pharmacien'}</a>
      </div>
    </div>
  </main>
${renderFooter(lang)}
</body>
</html>
`;
}

function renderCareHubHtml(allItems, lang) {
  const isEn = lang === 'en';
  const title = isEn
    ? 'Quebec Pharmacy Care Guides — Bill 67 & Conditions | Pharmasoins'
    : 'Guides de soins en pharmacie au Québec (Loi 67) | Pharmasoins';
  const description = isEn
    ? `Browse ${allItems.length} free Quebec pharmacy guides covering Bill 67 acts, minor ailments, travel health, and chronic care: 911 warning signs, exclusions, and visit prep.`
    : `Parcourez ${allItems.length} guides gratuits sur les soins en pharmacie au Québec (Loi 67, conditions mineures, maladies chroniques) : urgences 911, critères et préparation.`;
  const canonicalPath = isEn ? '/en/care' : '/soins';
  const alternateHref = isEn ? '/soins' : '/en/care';
  const homePath = isEn ? '/en/' : '/';
  const formHref = isEn ? '/formulaire?lang=en' : '/formulaire?lang=fr';
  const proHref = isEn ? '/en/pharmacist' : '/professionnel';

  const grouped = CATEGORY_GROUPS.map((g) => ({
    group: g,
    items: allItems.filter((item) => item.group.key === g.key),
  }));

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${SITE_ORIGIN}${canonicalPath}#webpage`,
        url: `${SITE_ORIGIN}${canonicalPath}`,
        name: title,
        inLanguage: isEn ? 'en-CA' : 'fr-CA',
        description,
        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: allItems.length,
          itemListElement: allItems.map((item, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            name: stripTitleFrameworkTag(item.data.title?.[lang] || item.data.title?.fr),
            url: `${SITE_ORIGIN}${isEn ? item.enPath : item.frPath}`,
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: isEn ? 'Home' : 'Accueil', item: `${SITE_ORIGIN}${homePath}` },
          { '@type': 'ListItem', position: 2, name: isEn ? 'Care guides' : 'Guides de soins', item: `${SITE_ORIGIN}${canonicalPath}` },
        ],
      },
    ],
  };

  return `<!doctype html>
<html lang="${isEn ? 'en-CA' : 'fr-CA'}">
${renderHead({ lang, title, description, canonicalPath, frPath: '/soins', enPath: '/en/care', jsonLd })}
<body class="home care-page">
${renderHeader({ lang, currentNav: 'care', alternateHref })}
  <main id="main" class="home-main care-main" tabindex="-1">
    <section class="care-hero" aria-labelledby="title">
      <p class="eyebrow">${isEn ? 'Quebec Community Pharmacy · Bill 67, 41 & 31' : 'Pharmacie communautaire · Québec · Lois 67, 41 et 31'}</p>
      <h1 id="title">${isEn ? 'Pharmacy care guides for Quebec' : 'Guides de soins en pharmacie au Québec'}</h1>
      <p class="home-lede">${isEn
        ? 'Understand when a community pharmacist can evaluate common conditions or chronic follow-ups in Quebec, what warning signs require 911 or a doctor, and how to prepare your visit in 2 minutes.'
        : 'Découvrez les situations courantes et suivis chroniques qu’un pharmacien peut évaluer au Québec, les signes qui nécessitent le 911 ou un médecin, et comment préparer votre visite en 2 minutes.'}</p>
      <div class="cta-row">
        <a class="button" href="${formHref}">${isEn ? 'Prepare my consultation' : 'Préparer ma consultation'}</a>
        <a class="button secondary" href="${proHref}">${isEn ? 'Pharmacist space' : 'Espace pharmacien'}</a>
      </div>
      <aside class="care-safety-box" role="note">
        <p><strong>${isEn ? 'Emergency:' : 'Urgence :'} <a href="tel:911">911</a></strong> · ${isEn ? 'Non-urgent situation: Info-Santé' : 'Situation non urgente : Info-Santé'} <a href="tel:811">811</a>${isEn ? ', option 1. Source-backed educational reference (automated multi-stage QA) — pharmacist verification required at point of care; does not replace clinical assessment by a pharmacist or physician.' : ', option 1. Référentiel informatif sourcé (assurance qualité automatisée) — vérification par un pharmacien requise au moment de l’intervention; ne remplace pas l’évaluation d’un pharmacien ou d’un médecin.'}</p>
      </aside>
      <nav class="faq-nav" aria-label="${isEn ? 'Care guide categories' : 'Catégories de guides'}">
        ${grouped.map(({ group, items }) => `<a class="faq-chip" href="#cat-${group.key}">${escHtml(group[lang].badge)} (${items.length})</a>`).join('\n        ')}
      </nav>
    </section>

    ${grouped.map(({ group, items }) => `<section class="care-section" id="cat-${group.key}" aria-labelledby="h-${group.key}">
      <h2 id="h-${group.key}">${escHtml(group[lang].title)}</h2>
      <p class="care-muted">${escHtml(group[lang].desc)}</p>
      <div class="care-hub-grid">
        ${items.map((item) => {
          const shortTitle = stripTitleFrameworkTag(item.data.title?.[lang] || item.data.title?.fr);
          const blurb = clampText(item.data.summary?.[lang] || item.data.summary?.fr, 130);
          return `<a class="care-hub-card" href="${escHtml(isEn ? item.enPath : item.frPath)}"><strong>${escHtml(shortTitle)}</strong><span>${escHtml(blurb)}</span></a>`;
        }).join('\n        ')}
      </div>
    </section>`).join('\n\n    ')}
  </main>
${renderFooter(lang)}
</body>
</html>
`;
}

function renderEnCorePages(allItems) {
  const featured = allItems.filter((i) => [
    'pharyngite-streptocoque',
    'infection-urinaire-femme',
    'contraception-orale-urgence',
    'sinusite-bacterienne-aigue',
    'zona',
    'hypertension-arterielle',
  ].includes(i.slug));

  const homeTitle = 'Pharmasoins — Free Quebec Pharmacy Consultation Tool (Bill 67)';
  const homeDesc = 'Free, open-source Quebec platform to prepare pharmacy consultations via encrypted QR code in 8 languages and support community pharmacists under Bill 67.';
  const enHome = `<!doctype html>
<html lang="en-CA">
${renderHead({
    lang: 'en',
    title: homeTitle,
    description: homeDesc,
    canonicalPath: '/en/',
    frPath: '/',
    enPath: '/en/',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          '@id': `${SITE_ORIGIN}/#organization`,
          name: 'Pharmasoins',
          url: `${SITE_ORIGIN}/`,
          logo: { '@type': 'ImageObject', url: `${SITE_ORIGIN}/favicon.svg` },
          sameAs: [
            'https://github.com/pharmasoins/pharmasoins',
            'https://www.facebook.com/profile.php?id=61597707914292',
          ],
          areaServed: { '@type': 'AdministrativeArea', name: 'Quebec' },
        },
        {
          '@type': 'WebSite',
          '@id': `${SITE_ORIGIN}/en/#website`,
          name: 'Pharmasoins',
          url: `${SITE_ORIGIN}/en/`,
          inLanguage: 'en-CA',
          description: homeDesc,
          publisher: { '@id': `${SITE_ORIGIN}/#organization` },
        },
        {
          '@type': 'SoftwareApplication',
          name: 'Pharmasoins',
          url: `${SITE_ORIGIN}/en/`,
          applicationCategory: 'HealthApplication',
          operatingSystem: 'Web',
          isAccessibleForFree: true,
          license: 'https://www.gnu.org/licenses/gpl-3.0.html',
          inLanguage: ['fr-CA', 'en-CA', 'es', 'vi', 'zh-Hans', 'zh-Hant', 'el', 'it'],
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'CAD' },
        },
      ],
    },
  })}
<body class="home landing-page">
${renderHeader({ lang: 'en', currentNav: 'home', alternateHref: '/' })}
  <main id="main" class="home-main" tabindex="-1">
    <section class="home-hero landing-hero" aria-labelledby="title">
      <p class="hero-pill"><span class="hero-dot" aria-hidden="true"></span><span>Prepare your visit · No account required</span></p>
      <h1 id="title">Pharmacy care,<br><span>adapted to your needs.</span></h1>
      <p class="home-lede">Explain your symptoms calmly on your phone before coming to the counter, then show your encrypted QR code to your pharmacist — a free, open-source Quebec platform in 8 languages.</p>
      <nav class="entrances" aria-label="Choose your workspace">
        <a id="patient" href="/en/patient">
          <span class="entrance-head"><span class="entrance-tag">Form</span></span>
          <strong>Patient</strong>
          <span class="entrance-desc">Skip explaining personal symptoms out loud in line. Answer a few simple questions in 2 minutes and get your QR code for the counter.</span>
          <span class="entrance-cta">Prepare my consultation →</span>
        </a>
        <a id="professionnel" href="/en/pharmacist">
          <span class="entrance-head"><span class="entrance-tag teal">Dashboard</span></span>
          <strong>Pharmacist</strong>
          <span class="entrance-desc">Receive structured symptoms, allergies, and history in French, document clinical notes, and keep records encrypted locally on your pharmacy workstations.</span>
          <span class="entrance-cta">Open pharmacy space →</span>
        </a>
      </nav>
      <ul class="trust-strip" aria-label="Platform principles">
        <li>100% free</li>
        <li>8 languages</li>
        <li>Built in Quebec</li>
        <li>No accounts or ad cookies</li>
      </ul>
    </section>

    <section class="landing-section" aria-labelledby="en-guides-heading">
      <div class="section-head">
        <p class="eyebrow">Bill 67 · Quebec Pharmacy Care</p>
        <h2 id="en-guides-heading">Common conditions &amp; pharmacy care guides</h2>
        <p>Learn what Quebec community pharmacists can evaluate, warning signs requiring 911 or a physician, and how to prepare your visit.</p>
      </div>
      <div class="care-hub-grid">
        ${featured.map((item) => `<a class="care-hub-card" href="${escHtml(item.enPath)}"><strong>${escHtml(stripTitleFrameworkTag(item.data.title?.en || item.data.title?.fr))}</strong><span>${escHtml(clampText(item.data.summary?.en || item.data.summary?.fr, 115))}</span></a>`).join('\n        ')}
      </div>
      <p class="care-all-link"><a class="text-link" href="/en/care">Explore all ${allItems.length} Quebec pharmacy care guides →</a></p>
    </section>

  </main>
${renderFooter('en')}
</body>
</html>
`;

  const patientTitle = 'Prepare Your Quebec Pharmacy Consultation | Pharmasoins';
  const patientDesc = 'Prepare your pharmacy visit in Quebec in 2 minutes (common symptoms, emergency contraception, travel health) in 8 languages with an encrypted QR code.';
  const enPatient = `<!doctype html>
<html lang="en-CA">
${renderHead({
    lang: 'en',
    title: patientTitle,
    description: patientDesc,
    canonicalPath: '/en/patient',
    frPath: '/patient',
    enPath: '/en/patient',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${SITE_ORIGIN}/en/patient#webpage`,
          url: `${SITE_ORIGIN}/en/patient`,
          name: patientTitle,
          inLanguage: 'en-CA',
          description: patientDesc,
          isPartOf: { '@id': `${SITE_ORIGIN}/en/#website` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_ORIGIN}/en/` },
            { '@type': 'ListItem', position: 2, name: 'Patient', item: `${SITE_ORIGIN}/en/patient` },
          ],
        },
        {
          '@type': 'HowTo',
          name: 'How to prepare your pharmacy consultation in Quebec with Pharmasoins',
          description: patientDesc,
          inLanguage: 'en-CA',
          totalTime: 'PT2M',
          step: [
            { '@type': 'HowToStep', position: 1, name: 'Fill out the form', text: 'Describe symptoms, allergies, and medications in 2 minutes in your own language without creating an account.', url: `${SITE_ORIGIN}/formulaire?lang=en` },
            { '@type': 'HowToStep', position: 2, name: 'Show your QR code at the counter', text: 'Your answers stay encrypted on your phone until the pharmacy scans your barcode.' },
            { '@type': 'HowToStep', position: 3, name: 'Your pharmacist reviews your request', text: 'Your pharmacist sees your structured summary translated into French to assist you faster.' },
          ],
        },
      ],
    },
  })}
<body class="home patient-page">
${renderHeader({ lang: 'en', currentNav: 'patient', alternateHref: '/patient' })}
  <main id="main" class="home-main" tabindex="-1">
    <section class="home-hero" aria-labelledby="title">
      <div class="home-intro">
        <div>
          <p class="eyebrow">Patient</p>
          <h1 id="title">Prepare your consultation.</h1>
          <p class="home-lede">Fill out the form in a few minutes on your phone. Then show your encrypted barcode at the pharmacy counter.</p>
          <p class="cta-row"><a class="button" href="/formulaire?lang=en">Fill out the form</a> <a class="text-link" href="/demandes?lang=en">My requests</a></p>
          <p class="safety" role="note">Emergency: <a href="tel:911">911</a>. Non-urgent situation: Info-Santé <a href="tel:811">811</a>, option 1.</p>
        </div>
      </div>
    </section>
    <section class="page-body" aria-label="How it works">
      <ol class="flow-steps">
        <li class="flow-step"><span class="step-badge">1</span><h2>Fill out the form</h2><p>About 2 minutes in 8 languages (English, French, Spanish, Vietnamese, Chinese, Greek, Italian). No account or password.</p></li>
        <li class="flow-step"><span class="step-badge">2</span><h2>Show your QR code</h2><p>Your answers stay encrypted on your device until presented at the counter — no central patient database on our servers.</p></li>
        <li class="flow-step"><span class="step-badge">3</span><h2>Meet your pharmacist</h2><p>Your pharmacist reviews your structured summary, assesses your situation, and recommends next steps.</p></li>
      </ol>
      <p class="care-all-link"><a class="text-link" href="/en/care">Read Quebec Bill 67 &amp; minor ailment care guides →</a></p>
    </section>
  </main>
${renderFooter('en')}
</body>
</html>
`;

  const proTitle = 'Pharmacist Space — Bill 67 Local Dashboard | Pharmasoins';
  const proDesc = 'Free open-source dashboard for Quebec pharmacies: 67 clinical protocols, 176 references, secure team chat, OPTiLAB lab requisitions, and optional AI.';
  const enPharmacist = `<!doctype html>
<html lang="en-CA">
${renderHead({
    lang: 'en',
    title: proTitle,
    description: proDesc,
    canonicalPath: '/en/pharmacist',
    frPath: '/professionnel',
    enPath: '/en/pharmacist',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${SITE_ORIGIN}/en/pharmacist#webpage`,
          url: `${SITE_ORIGIN}/en/pharmacist`,
          name: proTitle,
          inLanguage: 'en-CA',
          description: proDesc,
          isPartOf: { '@id': `${SITE_ORIGIN}/en/#website` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_ORIGIN}/en/` },
            { '@type': 'ListItem', position: 2, name: 'Pharmacist space', item: `${SITE_ORIGIN}/en/pharmacist` },
          ],
        },
        {
          '@type': 'SoftwareApplication',
          name: 'Pharmasoins — Pharmacist Space',
          url: `${SITE_ORIGIN}/en/pharmacist`,
          applicationCategory: 'HealthApplication',
          operatingSystem: 'Web (Chrome, Edge, Brave)',
          isAccessibleForFree: true,
          license: 'https://www.gnu.org/licenses/gpl-3.0.html',
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'CAD' },
          screenshot: [
            `${SITE_ORIGIN}/img/dashboard-queue.png`,
            `${SITE_ORIGIN}/img/dashboard-dossier.png`,
            `${SITE_ORIGIN}/img/dashboard-vaccination.png`,
          ],
          featureList: [
            '8-language patient consultation requests translated into French',
            '67 Quebec clinical protocols and a 176-reference clinical toolbox (INESSS, OPQ, PIQ, RAMQ)',
            'Secure team chat and team agenda',
            'OPTiLAB lab requisitions filled in 1 click by clinical condition or AI suggestion, prescriber notices, and prescription transfers',
            'Vaccination clinic, follow-ups, and local encrypted shared folder',
            'Optional AI Assistant on the Pharmasoins clinical graph with CQL Canada (about $0.002 per consultation, no commercial affiliation) or offline local AI (Ollama, LM Studio)',
          ],
        },
      ],
    },
  })}
<body class="home">
${renderHeader({ lang: 'en', currentNav: 'pharmacist', alternateHref: '/professionnel' })}
  <main id="main" class="home-main pro-page-main" tabindex="-1">
    <section class="home-hero pro-hero" aria-labelledby="title">
      <div class="home-intro pro-hero-split">
        <div class="pro-hero-copy">
          <p class="eyebrow">Pharmacist</p>
          <h1 id="title">Pharmacy space</h1>
          <p class="home-lede">Receive consultation requests from your patients, document vaccinations, chat with your team, and manage follow-ups directly in a shared folder on your pharmacy workstations.</p>
          <p class="cta-row"><a class="button" href="/tableau">Create or open my pharmacy folder</a> <a class="button secondary" href="/tableau?demo=1">Demo mode</a></p>
          <p id="pro-first-timer-hint" class="fine">First visit? Create a new shared folder (e.g. “Pharmasoins”) on your pharmacy server, select it, then allow file editing.</p>
          <p class="fine">Free, no account, no installation, and zero patient data on our servers.</p>
        </div>
      </div>
    </section>
    <section class="page-body" aria-label="How to start at the pharmacy" id="espace">
      <div class="flow-steps">
        <article class="flow-step"><span class="step-badge">1</span><h2>Start in 10 seconds</h2><p>Create a new shared folder on your pharmacy server, then allow data editing in that folder.</p></article>
        <article class="flow-step"><span class="step-badge">2</span><h2>Share the QR code</h2><p>Print the poster and display it at the counter.</p></article>
        <article class="flow-step"><span class="step-badge">3</span><h2>Receive, document, and schedule</h2><p>Prepare your clinical interventions locally, securely, and efficiently (<a href="/en/documents#privacy">privacy</a>).</p></article>
      </div>
    </section>
    <section class="page-body" aria-labelledby="avantages-heading" id="avantages-pharmacie">
      <h2 id="avantages-heading">Why use Pharmasoins in your pharmacy?</h2>
      <div class="pro-benefit-grid">
        <article class="pro-benefit-card">
          <h3>Clinical toolbox (176 references) and 67 Quebec protocols</h3>
          <p>INESSS, OPQ, PIQ and RAMQ references, clinical calculators and instant search in a 176-reference toolbox, with 67 Quebec clinical protocols.</p>
        </article>
        <article class="pro-benefit-card">
          <h3>Secure team chat and team agenda</h3>
          <p>Chat encrypted locally on your pharmacy server, schedule shared team tasks, and link directly to records and follow-ups.</p>
        </article>
        <article class="pro-benefit-card">
          <h3>Lab requisitions, prescriber notices and transfers</h3>
          <p>Fill OPTiLAB lab requisitions in 1 click from a clinical condition or an AI suggestion, print or fax prescriber notices (avis médical), and manage prescription transfers.</p>
        </article>
        <article class="pro-benefit-card">
          <h3>Optional AI Assistant and free local folder</h3>
          <p>Shared folder on your pharmacy server, free, with no account or installation. Optional AI Assistant on the Pharmasoins clinical graph with CQL Canada (about $0.002 per consultation, no commercial affiliation with cql.ca) or offline local AI (Ollama, LM Studio).</p>
        </article>
      </div>
    </section>
    <section class="page-body" aria-labelledby="pro-ladder-heading">
      <div class="pro-ladder-band" aria-labelledby="pro-ladder-heading">
        <h2 id="pro-ladder-heading">Start at your own pace</h2>
        <div class="pro-ladder-grid">
          <article class="pro-ladder-level">
            <p class="pro-level-tag">Level 1: 2 minutes, $0, no agreement</p>
            <h3>Ready right away, no external AI</h3>
            <p>Secure local folder, QR poster for consultation requests, clinical toolbox with more than 150 references, follow-ups, consultations and vaccination, secure team chat, agenda, prescription transfer, prescriber notices and lab requisitions.</p>
          </article>
          <article class="pro-ladder-level">
            <p class="pro-level-tag">Level 2: optional, AI on real records</p>
            <h3>Canadian AI account or local AI</h3>
            <p>Add AI to your pharmacist workspace with a <a href="https://cql.ca" target="_blank" rel="noopener noreferrer">CQL Canada</a> account or connect an offline local AI (Ollama, LM Studio). Add an SMS account or connect your email to send consultation links to your patients.</p>
            <p class="pro-level-link"><a class="text-link" href="/fiche-proprietaire">Print the 1-page owner summary</a></p>
          </article>
        </div>
      </div>
      <p id="espace-ramq-note" class="fine pro-ramq-note"><span>The pharmacist separately records clinical judgment, professional activities to verify, coverage criteria, and administrative follow-up.</span><span>Pharmasoins calculates no fees and transmits no request to the Régie de l’assurance maladie du Québec (RAMQ).</span></p>
    </section>
  </main>
${renderFooter('en')}
</body>
</html>
`;

  const docsTitle = 'Documents, References & Privacy | Pharmasoins Quebec';
  const docsDesc = 'Understand Pharmasoins local-first encryption, Quebec clinical references (OPQ, INESSS, PIQ, Bill 67), Law 25 governance templates, and clinical limits.';
  const enDocuments = `<!doctype html>
<html lang="en-CA">
${renderHead({
    lang: 'en',
    title: docsTitle,
    description: docsDesc,
    canonicalPath: '/en/documents',
    frPath: '/documents',
    enPath: '/en/documents',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${SITE_ORIGIN}/en/documents#webpage`,
          url: `${SITE_ORIGIN}/en/documents`,
          name: docsTitle,
          inLanguage: 'en-CA',
          description: docsDesc,
          isPartOf: { '@id': `${SITE_ORIGIN}/en/#website` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_ORIGIN}/en/` },
            { '@type': 'ListItem', position: 2, name: 'Documents & Privacy', item: `${SITE_ORIGIN}/en/documents` },
          ],
        },
      ],
    },
  })}
<body class="home comment">
${renderHeader({ lang: 'en', currentNav: 'documents', alternateHref: '/documents' })}
  <main id="main" class="home-main comment-main" tabindex="-1">
    <section class="comment-intro" aria-labelledby="title">
      <p class="eyebrow">Documents &amp; Governance</p>
      <h1 id="title">Prepare consultations. Verify references. Keep data local.</h1>
      <p class="home-lede">Pharmasoins is a free, open-source (GNU GPLv3) local-first Quebec pharmacy tool with zero central patient database and verifiable official references.</p>
    </section>
    <section id="references" class="audience" aria-labelledby="ref-title">
      <div class="audience-heading"><p class="eyebrow">References</p><h2 id="ref-title">Quebec sources &amp; provenance limits</h2></div>
      <div class="audience-body">
        <p>Structured summaries cite official public authorities — including the <a href="https://www.opq.org/">OPQ</a>, <a href="https://www.inesss.qc.ca/">INESSS</a>, <a href="https://msss.gouv.qc.ca/professionnels/vaccination/protocole-d-immunisation-du-quebec-piq">PIQ</a>, Health Canada DPD, and <a href="https://www.ramq.gouv.qc.ca/fr/professionnels/pharmacien-pharmacienne/manuel-pharmaciens">RAMQ</a>. Summaries are compiled as a source-backed clinical reference via automated multi-stage QA, and pharmacist verification is required at point of care. External links do not imply affiliation or endorsement, and Pharmasoins never submits RAMQ claims.</p>
      </div>
    </section>
    <section id="privacy" class="audience" aria-labelledby="priv-title">
      <div class="audience-heading"><p class="eyebrow">Privacy</p><h2 id="priv-title">Local-first architecture &amp; Law 25 / LRSSS</h2></div>
      <div class="audience-body">
        <p><strong>Privacy Officer (RPRP) — Pharmacist:</strong> <!--email_off--><a href="mailto:confidentialite@pharmasoins.ca">confidentialite@pharmasoins.ca</a><!--/email_off-->. Never send patient health information by email.</p>
        <p>Pharmasoins maintains <strong>no central patient database</strong>. Pharmacy records stay encrypted (AES-256-GCM, PBKDF2-SHA-256 600,000 iterations) in the pharmacy’s local shared folder under keys held exclusively by the pharmacy. Pharmasoins does not claim Law 25 or LRSSS certification; each pharmacy completes its own privacy assessment using our open governance templates:</p>
        <ul class="sources">
          <li><a href="/conformite">Compliance Hub (Law 25, LRSSS &amp; Bill 67 overview)</a></li>
          <li><a href="/conformite-loi25">Law 25 / LRSSS Pharmacy Adoption Checklist (printable)</a></li>
          <li><a href="/conformite-efvp">Vendor &amp; EFVP Checklist (outside-Quebec analysis)</a></li>
          <li><a href="/conformite-incidents">Confidentiality Incident Response &amp; 30-Day Rights Guide</a></li>
          <li><a href="/documents#confidentialite">Full French privacy notice (authoritative text)</a></li>
        </ul>
      </div>
    </section>
  </main>
${renderFooter('en')}
</body>
</html>
`;

  const faqItems = [
    ['What is Pharmasoins?', 'Pharmasoins is a free, open-source platform built for community pharmacies in Quebec. It helps patients prepare consultation requests in 8 languages before coming to the counter, and gives pharmacy teams a local encrypted dashboard with no desktop installer required.'],
    ['Does Pharmasoins replace my pharmacist’s assessment or medical care?', 'No. Pharmasoins only organizes your answers to support the conversation with your pharmacist. Clinical assessment, authorized services, coverage verification, and billing always remain with the pharmacist and the pharmacy’s certified software.'],
    ['Which languages are supported?', 'Public pages and the pharmacy dashboard support French and English. The patient intake form works in 8 languages (French, English, Vietnamese, Simplified and Traditional Chinese, Spanish, Greek, and Italian) and translates answers into French for your pharmacist.'],
    ['What should I do in a medical emergency?', 'In an emergency, call 911 immediately or go to the nearest emergency department. For non-urgent health needs in Quebec, call Info-Santé at 811.'],
    ['Do patients need to create an account or password?', 'No. Patients never create an account. Your form generates an encrypted QR code directly in your browser, valid 7 days offline with a hybrid access code (2 words + 5 Base32 characters), or delivered via an ephemeral 24-hour encrypted drop box when scanning a pharmacy waiting-room poster.'],
    ['How does a Quebec pharmacy start using Pharmasoins?', 'Open the Pharmacy space in Chrome, Edge, or Brave and choose a local shared folder on your pharmacy network protected by an AES-256-GCM team password by default (no web sign-up or desktop installer required). You can try Demo mode first, print your QR poster, and copy clean SOAP notes into Ubik, RxPro, PrioRx, Assyst Rx, or Kroll with zero PMS connectors.'],
    ['Which clinical and team tools are included free in the dashboard?', 'The dashboard includes 67 Quebec clinical protocols, a 176-reference clinical toolbox, secure local team chat (Clavardage) and team agenda, OPTiLAB lab requisitions (1-click condition auto-fill or AI suggestion, print/PDF), prescriber notices (Avis médical ready to fax/PDF), prescription transfers, vaccination clinic, and patient follow-ups.'],
    ['Is Pharmasoins affiliated with CQL Canada (cql.ca), and how much does the optional AI cost?', 'No. Pharmasoins has zero commercial affiliation, partnership, sponsorship, or commission with CQL Canada (cql.ca / Canada Quant Labs Inc.). CQL is suggested solely as a very cost-efficient sovereign Canadian provider (about $0.002 per consultation, pay-as-you-go; current tariffs and offers on https://cql.ca), with zero data retention, BC hardware pinning, and a direct Law 25 / LRSSS art. 77 DPA workflow suitable for real patient records. Local offline AI (Ollama, LM Studio) or using the dashboard without external AI always remains available.'],
    ['How is information protected under Quebec’s Law 25?', 'Pharmasoins keeps zero central patient database on its servers. Clinical records, follow-ups, and vaccination logs stay encrypted locally inside the pharmacy’s own shared folder. For real patient files, each pharmacy remains responsible for its Law 25 / LRSSS assessment and uses either offline mode, local AI (Ollama/LM Studio), or its own direct Canadian AI provider agreement.'],
    ['Do you use advertising or tracking cookies?', 'No. Pharmasoins uses zero advertising cookies and zero commercial third-party trackers.'],
  ];
  const faqTitle = 'Pharmasoins FAQ — Quebec Pharmacy, Bill 67 & Law 25';
  const faqDesc = 'Frequently asked questions about Pharmasoins: encrypted patient QR requests in 8 languages, local encrypted pharmacy dashboard, Bill 67, and Law 25 privacy.';
  const enFaq = `<!doctype html>
<html lang="en-CA">
${renderHead({
    lang: 'en',
    title: faqTitle,
    description: faqDesc,
    canonicalPath: '/en/faq',
    frPath: '/faq',
    enPath: '/en/faq',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${SITE_ORIGIN}/en/faq#webpage`,
          url: `${SITE_ORIGIN}/en/faq`,
          name: faqTitle,
          inLanguage: 'en-CA',
          description: faqDesc,
          isPartOf: { '@id': `${SITE_ORIGIN}/en/#website` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_ORIGIN}/en/` },
            { '@type': 'ListItem', position: 2, name: 'FAQ', item: `${SITE_ORIGIN}/en/faq` },
          ],
        },
        {
          '@type': 'FAQPage',
          inLanguage: 'en-CA',
          mainEntity: faqItems.map(([q, a]) => ({
            '@type': 'Question',
            name: q,
            acceptedAnswer: { '@type': 'Answer', text: a },
          })),
        },
      ],
    },
  })}
<body class="home faq-page">
${renderHeader({ lang: 'en', currentNav: 'faq', alternateHref: '/faq' })}
  <main id="main" class="home-main faq-main" tabindex="-1">
    <section class="faq-hero" aria-labelledby="title">
      <p class="eyebrow">Help and compliance</p>
      <h1 id="title">Frequently asked questions</h1>
      <p class="home-lede">Clear answers about encrypted QR consultation requests, the local pharmacy dashboard, Quebec Bill 67, Law 25 privacy, and zero ad tracking.</p>
    </section>
    <section class="faq-section" aria-labelledby="faq-en-heading">
      <h2 id="faq-en-heading">Key questions</h2>
      <div class="faq-list">
        ${faqItems.map(([q, a], idx) => `<details class="faq-item"${idx === 0 ? ' open' : ''}>
          <summary>${escHtml(q)}</summary>
          <div class="faq-answer"><p>${escHtml(a)}</p></div>
        </details>`).join('\n        ')}
      </div>
      <p class="care-all-link"><a class="text-link" href="/faq">View full 20-question FAQ in French →</a></p>
    </section>
  </main>
${renderFooter('en')}
</body>
</html>
`;

  return [
    { outFile: 'en/index.html', urlPath: '/en/', html: enHome },
    { outFile: 'en/patient.html', urlPath: '/en/patient', html: enPatient },
    { outFile: 'en/pharmacist.html', urlPath: '/en/pharmacist', html: enPharmacist },
    { outFile: 'en/documents.html', urlPath: '/en/documents', html: enDocuments },
    { outFile: 'en/faq.html', urlPath: '/en/faq', html: enFaq },
  ];
}

function buildSitemapXml(conditions) {
  const entries = [];
  const pushPair = (frPath, enPath, lastmod = SEO_LASTMOD) => {
    const frUrl = `${SITE_ORIGIN}${frPath}`;
    const enUrl = `${SITE_ORIGIN}${enPath}`;
    for (const loc of [frUrl, enUrl]) {
      entries.push(`  <url>
    <loc>${escHtml(loc)}</loc>
    <lastmod>${lastmod}</lastmod>
    <xhtml:link rel="alternate" hreflang="fr-CA" href="${escHtml(frUrl)}" />
    <xhtml:link rel="alternate" hreflang="en-CA" href="${escHtml(enUrl)}" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${escHtml(frUrl)}" />
  </url>`);
    }
  };

  for (const pair of CORE_BILINGUAL_PAIRS) {
    pushPair(pair.fr, pair.en);
  }
  for (const frPath of CORE_FR_ONLY_ROUTES) {
    entries.push(`  <url>
    <loc>${escHtml(`${SITE_ORIGIN}${frPath}`)}</loc>
    <lastmod>${SEO_LASTMOD}</lastmod>
  </url>`);
  }
  pushPair('/soins', '/en/care');
  for (const item of conditions) {
    const lastmod = item.data?.provenance?.lastReviewedAt || item.data?.effectiveDate || SEO_LASTMOD;
    pushPair(item.frPath, item.enPath, lastmod);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.join('\n')}
</urlset>
`;
}

export function generateSeoPages({ root, outDir }) {
  const conditions = loadConditionProtocols(root);
  const writeFile = (relPath, content) => {
    const target = path.join(outDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  };

  writeFile('soins.html', renderCareHubHtml(conditions, 'fr'));
  writeFile('en/care.html', renderCareHubHtml(conditions, 'en'));

  for (const item of conditions) {
    writeFile(`soins/${item.slug}.html`, renderConditionGuideHtml(item, conditions, 'fr'));
    writeFile(`en/care/${item.slug}.html`, renderConditionGuideHtml(item, conditions, 'en'));
  }

  const enCorePages = renderEnCorePages(conditions);
  for (const page of enCorePages) {
    writeFile(page.outFile, page.html);
  }

  const sitemapXml = buildSitemapXml(conditions);
  writeFile('sitemap.xml', sitemapXml);

  return {
    conditionsCount: conditions.length,
    enCoreCount: enCorePages.length,
    totalIndexableUrls: (CORE_BILINGUAL_PAIRS.length * 2) + CORE_FR_ONLY_ROUTES.length + 2 + (conditions.length * 2),
    publicSeoPaths: [
      '/soins',
      '/soins/*',
      '/en/',
      '/en/*',
    ],
  };
}
