// Privacy-first usage statistics controller for `/statistiques` (bilingual FR/EN).
// Builds all DOM and SVG nodes strictly with createElement, createElementNS, and textContent
// so strict Trusted Types CSP holds without unsafe HTML sinks.
const FOUNDER_TOKEN_KEY = 'ps_usage_stats_founder_token';
const SVG_NS = 'http://www.w3.org/2000/svg';

export const STATS_COPY = Object.freeze({
  fr: {
    htmlLang: 'fr-CA',
    pageTitle: 'Statistiques d’usage — Pharmasoins',
    pageDescription: 'Indicateurs agrégés et anonymes d’utilisation de pharmasoins.ca : aucune donnée patient, double hachage et seuils de confidentialité.',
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
    footerRprpLaw25: 'Loi 25 — adoption pharmacie',
    footerRprpEfvp: 'EFVP — liste fournisseurs',
    footerRprpIncident: 'Guide — incidents de confidentialité',
    pillChecking: 'Vérification de la confidentialité…',
    pillPrivate: 'Accès restreint — mode privé par défaut',
    pillFounder: 'Accès administrateur · Vue complète',
    pillPublicPreview: 'Aperçu public · Seuil de confidentialité k ≥ 3',
    pillPublicLive: 'Statistiques publiques · Aucune donnée patient',
    heroTitle: 'Statistiques d’usage',
    heroLead: 'Indicateurs agrégés et non identifiants de pharmasoins.ca, conçus sans donnée patient ni suivi individuel.',
    loadingBanner: 'Chargement des indicateurs agrégés…',
    dashboardAria: 'Indicateurs agrégés',
    viewSwitchAria: 'Mode d’affichage',
    viewFounder: 'Vue administrateur',
    viewPublicPreview: 'Aperçu public (k ≥ 3)',
    refreshBtn: 'Actualiser',
    exportBtn: 'Exporter JSON',
    lockBtn: 'Verrouiller',
    privateTitle: 'Tableau public en préparation — accès réservé',
    privateBody: 'L’affichage public des statistiques est actuellement désactivé par défaut sur ce déploiement. L’ouverture au grand public peut être activée à tout moment au moyen d’une seule variable d’environnement, tout en maintenant les seuils de confidentialité.',
    tokenLabel: 'Jeton administrateur de lecture',
    tokenHint: 'Conservé uniquement dans sessionStorage pour cet onglet et effacé lors du verrouillage.',
    unlockBtn: 'Consulter les statistiques',
    unlocking: 'Déverrouillage…',
    cliHintLead: 'Aucun jeton web n’est encore configuré sur Cloudflare Pages. Pour consulter vos statistiques dès maintenant ou activer l’accès web :',
    cliHintOpen: '— Ouvre le tableau de bord local dans votre navigateur',
    cliHintReport: '— Affiche le résumé dans le terminal',
    cliHintToken: '— Configure le jeton administrateur pour cette page',
    errUnauthorized: 'Jeton invalide ou non reconnu.',
    errRateLimited: 'Trop de tentatives. Veuillez réessayer dans quelques minutes.',
    errLoadFailed: 'Impossible de charger les statistiques pour le moment. Réessayez dans un instant.',
    badgeFounderPublicOn: 'Mode administrateur · Page publique ACTIVE',
    badgeFounderPublicOff: 'Mode administrateur · Page publique DÉSACTIVÉE',
    badgePublicPreview: 'Aperçu public (seuil k ≥ 3 appliqué)',
    badgePublicLive: 'Tableau public · Aucune donnée patient',
    updatedPrefix: 'Mise à jour : ',
    cohortNoticeAll: (min) => `Par confidentialité, les totaux et données journalières restent masqués (—) tant que moins de ${min} espaces distincts ont été utilisés.`,
    cohortNoticePartial: (days, min) => `${days} journée(s) ou sous-totaux comptant moins de ${min} pharmacies actives sont masqués (< ${min}) afin d’éviter toute réidentification indirecte.`,
    cohortNotice30dOnly: (min) => `Le compteur de pharmacies actives sur 30 jours (< ${min}) est masqué pour protéger la confidentialité des petits groupes.`,
    chartTitle: 'Tendance sur 14 jours (UTC)',
    chartEmpty: 'Aucune donnée temporelle disponible pour le graphique pour le moment.',
    chartSuppressed: 'Graphique masqué tant que le seuil minimal de confidentialité n’est pas atteint.',
    chartAria: 'Graphique de tendance sur 14 jours',
    legendCreated: 'Consultations créées',
    legendCompleted: 'Consultations terminées',
    legendThirdPublic: 'Formulaires patients (QR)',
    legendThirdFounder: 'Dossiers actifs',
    tableTitle: 'Détail quotidien (UTC)',
    tableSubFounder: (d) => `${d.enrollments} enrôlements à distance · ${d.logins} connexions · ${d.receipts} reçus courriel · ${d.backups} sauvegardes`,
    tableSubPublic: (d) => `Agrégats quotidiens sur les 14 derniers jours (fenêtre de ${d.windowDays} jours)`,
    colDay: 'Jour (UTC)',
    colPharmacies: 'Pharmacies actives',
    colConsCreated: 'Consultations créées',
    colConsDone: 'Terminées',
    colFollowups: 'Suivis faits',
    colVacc: 'Vaccinations',
    colQr: 'Formulaires QR',
    colAi: 'Usages IA',
    emptyDaily: 'Aucune donnée quotidienne enregistrée pour le moment.',
    suppressedCell: (min) => `Masqué pour confidentialité (seuil k ≥ ${min})`,
    adminSummary: 'Accès administrateur (vue opérationnelle complète)',
    privacyTitle: 'Confidentialité, Loi 25 et méthodologie',
    privBulletZeroPhi: 'Aucune donnée clinique ni renseignement personnel : aucun nom, numéro RAMQ, téléphone, courriel, adresse IP ou narratif patient n’est envoyé ou conservé dans ces compteurs.',
    privBulletDoubleHash: 'Double hachage sans clé réversible : les identifiants techniques de dossier sont hachés côté poste puis hachés à nouveau côté serveur uniquement pour compter des pharmaciens distincts sans pouvoir remonter à une pharmacie.',
    privBulletThreshold: 'Protection des petits groupes (k ≥ 3) : en mode public, les journées ou cohortes comptant moins de 3 pharmacies distinctes sont masquées afin d’éviter toute réidentification indirecte.',
    privBulletOptOut: 'Exclusions automatiques : les postes en mode hors ligne strict ou ayant désactivé l’envoi d’indicateurs anonymes dans les réglages ne transmettent rien.',
    privBulletHonestyLead: 'Transparence réglementaire : pharmasoins.ca ne se déclare pas certifié Loi 25 ni LRSSS. Consultez ',
    privBulletDocsLink: 'la politique de confidentialité',
    privBulletHonestyMid: ' ou écrivez à ',
    privBulletHonestyTail: '.',
  },
  en: {
    htmlLang: 'en',
    pageTitle: 'Usage Statistics — Pharmasoins',
    pageDescription: 'Aggregate, non-identifying usage metrics for pharmasoins.ca: zero patient data, double hashing, and privacy thresholds.',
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
    footerRprpLaw25: 'Law 25 — pharmacy adoption sheet',
    footerRprpEfvp: 'EFVP checklist',
    footerRprpIncident: 'Incident response guide',
    pillChecking: 'Checking privacy status…',
    pillPrivate: 'Restricted access — private by default',
    pillFounder: 'Admin access · Full operational view',
    pillPublicPreview: 'Public preview · k ≥ 3 privacy threshold',
    pillPublicLive: 'Public statistics · Zero patient data',
    heroTitle: 'Usage Statistics',
    heroLead: 'Aggregate, non-identifying indicators for pharmasoins.ca, built with zero patient data and no individual tracking.',
    loadingBanner: 'Loading aggregate metrics…',
    dashboardAria: 'Aggregate usage metrics',
    viewSwitchAria: 'Display mode',
    viewFounder: 'Admin view',
    viewPublicPreview: 'Public preview (k ≥ 3)',
    refreshBtn: 'Refresh',
    exportBtn: 'Export JSON',
    lockBtn: 'Lock',
    privateTitle: 'Public dashboard staged — restricted access',
    privateBody: 'Public visibility is disabled by default on this deployment. Opening this page to everyone requires toggling a single environment variable while keeping confidentiality thresholds active.',
    tokenLabel: 'Administrator read token',
    tokenHint: 'Stored only in sessionStorage for this browser tab and cleared when locked.',
    unlockBtn: 'View statistics',
    unlocking: 'Unlocking…',
    cliHintLead: 'No web read token is configured on Cloudflare Pages yet. To inspect analytics right now or enable web access:',
    cliHintOpen: '— Opens the local HTML dashboard in your browser',
    cliHintReport: '— Prints the summary in your terminal',
    cliHintToken: '— Provisions a founder read token for this web page',
    errUnauthorized: 'Invalid or unrecognized token.',
    errRateLimited: 'Too many attempts. Please try again in a few minutes.',
    errLoadFailed: 'Unable to load statistics right now. Please try again shortly.',
    badgeFounderPublicOn: 'Admin mode · Public page ENABLED',
    badgeFounderPublicOff: 'Admin mode · Public page DISABLED',
    badgePublicPreview: 'Public preview (k ≥ 3 threshold applied)',
    badgePublicLive: 'Public dashboard · Zero patient data',
    updatedPrefix: 'Updated: ',
    cohortNoticeAll: (min) => `For confidentiality, totals and daily figures stay hidden (—) until at least ${min} distinct workspaces have recorded activity.`,
    cohortNoticePartial: (days, min) => `${days} daily row(s) or active counts with fewer than ${min} active pharmacies are masked (< ${min}) to prevent indirect identification.`,
    cohortNotice30dOnly: (min) => `The 30-day active pharmacy count (< ${min}) is masked to protect small-cohort confidentiality.`,
    chartTitle: '14-Day Trend (UTC)',
    chartEmpty: 'No time-series data available for the chart yet.',
    chartSuppressed: 'Chart hidden until the minimum confidentiality cohort is reached.',
    chartAria: '14-day usage trend chart',
    legendCreated: 'Consultations created',
    legendCompleted: 'Consultations completed',
    legendThirdPublic: 'Patient QR forms',
    legendThirdFounder: 'Active folders',
    tableTitle: 'Daily UTC Breakdown',
    tableSubFounder: (d) => `${d.enrollments} remote enrolls · ${d.logins} remote logins · ${d.receipts} email receipts · ${d.backups} backups`,
    tableSubPublic: (d) => `Daily aggregates over the last 14 days (${d.windowDays}-day lookback window)`,
    colDay: 'Day (UTC)',
    colPharmacies: 'Active Pharmacies',
    colConsCreated: 'Consultations Created',
    colConsDone: 'Completed',
    colFollowups: 'Follow-ups Done',
    colVacc: 'Vaccinations',
    colQr: 'QR Forms',
    colAi: 'AI Uses',
    emptyDaily: 'No daily activity recorded yet.',
    suppressedCell: (min) => `Masked for confidentiality (k ≥ ${min} threshold)`,
    adminSummary: 'Administrator access (full operational view)',
    privacyTitle: 'Privacy, Law 25, and Methodology',
    privBulletZeroPhi: 'Zero clinical data or personal identifiers: no patient names, RAMQ numbers, phone numbers, emails, IP addresses, or clinical narratives are sent or stored.',
    privBulletDoubleHash: 'Irreversible double hashing: local workspace identifiers are hashed on-device and re-hashed server-side solely to count distinct pharmacies without identifying anyone.',
    privBulletThreshold: 'Small-cohort protection (k ≥ 3): in public mode, days or cohorts with fewer than 3 distinct pharmacies are suppressed to prevent indirect re-identification.',
    privBulletOptOut: 'Automatic opt-out: workstations in strict offline mode or with anonymous telemetry turned off in Settings send nothing.',
    privBulletHonestyLead: 'Regulatory honesty: pharmasoins.ca does not claim Law 25 or LRSSS certification. Read the ',
    privBulletDocsLink: 'privacy policy',
    privBulletHonestyMid: ' or write to ',
    privBulletHonestyTail: '.',
  },
});

export function formatStatsNumber(value, locale = 'fr') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  const loc = locale === 'en' ? 'en-CA' : 'fr-CA';
  try {
    return new Intl.NumberFormat(loc).format(Math.trunc(Number(value)));
  } catch {
    return String(Math.trunc(Number(value)));
  }
}

export function formatQuebecTimestamp(isoString, locale = 'fr') {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  const loc = locale === 'en' ? 'en-CA' : 'fr-CA';
  try {
    const formatted = new Intl.DateTimeFormat(loc, {
      timeZone: 'America/Toronto',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
    return locale === 'en' ? `${formatted} (Quebec time)` : `${formatted} (heure du Québec)`;
  } catch {
    return date.toISOString();
  }
}

function svgEl(doc, tag, attrs = {}) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function buildTrendChartSvg(dailyRows, { doc = document, thirdKey = 'patientSubmissions', ariaLabel = '14-day trend' } = {}) {
  const rows = [...(Array.isArray(dailyRows) ? dailyRows : [])]
    .filter((r) => r && !r.suppressed)
    .reverse();

  if (rows.length === 0) return null;

  const width = 720;
  const height = 210;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxVal = Math.max(
    1,
    ...rows.flatMap((r) => [
      Number(r.consultationsCreated) || 0,
      Number(r.consultationsCompleted) || 0,
      Number(r[thirdKey]) || 0,
    ]),
  );

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': ariaLabel,
    class: 'stats-chart-svg',
  });

  for (let i = 0; i <= 4; i += 1) {
    const yVal = Math.round((maxVal * (4 - i)) / 4);
    const y = padT + (plotH * i) / 4;
    svg.appendChild(svgEl(doc, 'line', {
      x1: padL,
      y1: y.toFixed(1),
      x2: width - padR,
      y2: y.toFixed(1),
      class: 'stats-chart-grid',
    }));
    const txt = svgEl(doc, 'text', {
      x: padL - 8,
      y: (y + 4).toFixed(1),
      'text-anchor': 'end',
      class: 'stats-chart-label',
    });
    txt.textContent = String(yVal);
    svg.appendChild(txt);
  }

  const coords = (idx, val) => {
    const x = rows.length === 1 ? padL + plotW / 2 : padL + (idx * plotW) / (rows.length - 1);
    const y = padT + plotH - ((Number(val) || 0) / maxVal) * plotH;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  };

  const seriesDefs = [
    { key: 'consultationsCreated', lineClass: 'stats-line-created', dotClass: 'stats-point-created' },
    { key: 'consultationsCompleted', lineClass: 'stats-line-completed', dotClass: 'stats-point-completed' },
    { key: thirdKey, lineClass: 'stats-line-third', dotClass: 'stats-point-third' },
  ];

  for (const s of seriesDefs) {
    const pts = rows.map((r, idx) => coords(idx, r[s.key]));
    if (pts.length > 1) {
      svg.appendChild(svgEl(doc, 'polyline', {
        fill: 'none',
        points: pts.map((p) => p.join(',')).join(' '),
        class: `stats-chart-line ${s.lineClass}`,
      }));
    }
    for (const [cx, cy] of pts) {
      svg.appendChild(svgEl(doc, 'circle', {
        cx,
        cy,
        r: 3.5,
        class: `stats-chart-point ${s.dotClass}`,
      }));
    }
  }

  const labelStep = Math.max(1, Math.ceil(rows.length / 7));
  rows.forEach((r, idx) => {
    if (idx !== 0 && idx !== rows.length - 1 && idx % labelStep !== 0) return;
    const [x] = coords(idx, 0);
    const lbl = svgEl(doc, 'text', {
      x,
      y: height - 8,
      'text-anchor': 'middle',
      class: 'stats-chart-label',
    });
    lbl.textContent = String(r.day || '').slice(5);
    svg.appendChild(lbl);
  });

  return svg;
}

function readStoredToken() {
  try {
    return String(window.sessionStorage.getItem(FOUNDER_TOKEN_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

function writeStoredToken(token) {
  try {
    if (token) window.sessionStorage.setItem(FOUNDER_TOKEN_KEY, token);
    else window.sessionStorage.removeItem(FOUNDER_TOKEN_KEY);
  } catch {
    // Ignore storage errors under restricted browsing contexts.
  }
}

function detectInitialLocale() {
  try {
    const paramLang = new URLSearchParams(window.location.search).get('lang');
    if (paramLang === 'en' || paramLang === 'fr') return paramLang;
    const siteLang = window.pharmasoinsSiteLang?.get?.();
    if (siteLang === 'en' || siteLang === 'fr') return siteLang;
  } catch {
    // Ignore storage errors.
  }
  return 'fr';
}

function buildFounderCards(summary, locale) {
  const f = summary?.folders ?? {};
  const p = summary?.pharmacies ?? {};
  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};
  const c = summary?.consultations ?? {};
  const tr = summary?.trials ?? {};
  const aiAll = Number(t.aiAnalyses || 0) + Number(t.aiAssists || 0) + Number(t.aiQuestions || 0) + Number(t.aiTranslations || 0);
  const directAll = Number(t.directLinksSms || 0) + Number(t.directLinksEmail || 0);
  const fmt = (v) => formatStatsNumber(v, locale);
  if (locale === 'en') {
    return [
      { label: 'Pharmasoins folders created', value: fmt(f.createdAllTime), sub: `+${fmt(f.created30d)} last 30d` },
      { label: 'Active folders (30d)', value: fmt(f.active30d), sub: `${fmt(f.activeToday)} today · ${fmt(f.activeAllTime)} all-time` },
      { label: 'Active pharmacies (30d)', value: `${fmt(p.active30d)} / ${fmt(p.allTime)}`, sub: `${fmt(p.active7d)} 7d · ${fmt(p.cloudMirrorAccounts)} sync accts` },
      { label: 'Consultations created', value: fmt(c.createdAllTime), sub: `+${fmt(c.createdWindow)} last 30d` },
      { label: 'Consultations completed', value: fmt(c.completedAllTime), sub: `Completion rate: ${fmt(c.resolutionRateAllTimePct)}%` },
      { label: 'Follow-ups completed', value: fmt(t.followupsCompleted), sub: `${fmt(t.followupsCreated)} created (${fmt(w.followupsCompleted)} 30d)` },
      { label: 'Vaccinations recorded', value: fmt(t.vaccinationsRecorded), sub: `+${fmt(w.vaccinationsRecorded)} last 30d` },
      { label: 'Patient QR forms', value: fmt(t.patientSubmissions), sub: `${fmt(directAll)} direct links · ${fmt(t.shortLinksOpened)} opened` },
      { label: 'AI clinical uses', value: fmt(aiAll), sub: `${fmt(t.aiAnalyses)} analyses · ${fmt(t.aiAssists)} assists · ${fmt(t.aiQuestions)} Qs` },
      { label: 'Test-mode trials', value: fmt(tr.startedAllTime), sub: `${fmt(tr.distinctSessions30d)} distinct 30d sessions` },
      { label: 'Active remote sessions', value: fmt(p.activeRemoteSessionsNow), sub: `${fmt(p.trustedRemoteDevicesNow)} trusted · ${fmt(p.remoteLogins)} logins` },
      { label: 'Backups & feedback', value: fmt(t.backupsExported), sub: `${fmt(t.feedbackSubmitted)} feedback · ${fmt(t.emailReceipts)} receipts` },
    ];
  }
  return [
    { label: 'Dossiers Pharmasoins créés', value: fmt(f.createdAllTime), sub: `+${fmt(f.created30d)} sur 30 jours` },
    { label: 'Dossiers actifs (30 j)', value: fmt(f.active30d), sub: `${fmt(f.activeToday)} aujourd’hui · ${fmt(f.activeAllTime)} au total` },
    { label: 'Pharmacies actives (30 j)', value: `${fmt(p.active30d)} / ${fmt(p.allTime)}`, sub: `${fmt(p.active7d)} sur 7 j · ${fmt(p.cloudMirrorAccounts)} comptes synchro` },
    { label: 'Consultations créées', value: fmt(c.createdAllTime), sub: `+${fmt(c.createdWindow)} sur 30 jours` },
    { label: 'Consultations terminées', value: fmt(c.completedAllTime), sub: `Taux de résolution : ${fmt(c.resolutionRateAllTimePct)}%` },
    { label: 'Suivis complétés', value: fmt(t.followupsCompleted), sub: `${fmt(t.followupsCreated)} créés (${fmt(w.followupsCompleted)} sur 30 j)` },
    { label: 'Vaccinations enregistrées', value: fmt(t.vaccinationsRecorded), sub: `+${fmt(w.vaccinationsRecorded)} sur 30 jours` },
    { label: 'Formulaires patients (QR)', value: fmt(t.patientSubmissions), sub: `${fmt(directAll)} liens directs · ${fmt(t.shortLinksOpened)} ouverts` },
    { label: 'Assistance IA', value: fmt(aiAll), sub: `${fmt(t.aiAnalyses)} analyses · ${fmt(t.aiAssists)} aides · ${fmt(t.aiQuestions)} questions` },
    { label: 'Essais en mode démo', value: fmt(tr.startedAllTime), sub: `${fmt(tr.distinctSessions30d)} sessions distinctes sur 30 j` },
    { label: 'Sessions à distance actives', value: fmt(p.activeRemoteSessionsNow), sub: `${fmt(p.trustedRemoteDevicesNow)} appareils de confiance · ${fmt(p.remoteLogins)} connexions` },
    { label: 'Sauvegardes et commentaires', value: fmt(t.backupsExported), sub: `${fmt(t.feedbackSubmitted)} avis · ${fmt(t.emailReceipts)} reçus` },
  ];
}

function buildPublicCards(stats, locale) {
  const a = stats?.adoption ?? {};
  const t = stats?.totals ?? {};
  const w = stats?.last30d ?? {};
  const minCohort = stats?.privacy?.minCohort ?? 3;
  const fmt = (v) => formatStatsNumber(v, locale);
  const active30dText = a.pharmaciesActive30dSuppressed
    ? `< ${minCohort}`
    : fmt(a.pharmaciesActive30d);
  const rateText = t.consultationCompletionRatePct === null || t.consultationCompletionRatePct === undefined
    ? '—'
    : `${fmt(t.consultationCompletionRatePct)}%`;

  if (locale === 'en') {
    return [
      { label: 'Pharmasoins folders created', value: fmt(a.foldersCreatedTotal), sub: w.foldersCreated === null ? 'Protected (k-anonymity)' : `+${fmt(w.foldersCreated)} last 30d` },
      { label: 'Active pharmacies (30d)', value: active30dText, sub: `All-time cumulative: ${fmt(a.pharmaciesAllTime)}` },
      { label: 'Consultations created', value: fmt(t.consultationsCreated), sub: w.consultationsCreated === null ? 'Protected (k-anonymity)' : `+${fmt(w.consultationsCreated)} last 30d` },
      { label: 'Consultations completed', value: fmt(t.consultationsCompleted), sub: `Completion rate: ${rateText}` },
      { label: 'Follow-ups completed', value: fmt(t.followupsCompleted), sub: w.followupsCompleted === null ? 'Protected (k-anonymity)' : `+${fmt(w.followupsCompleted)} last 30d` },
      { label: 'Vaccinations recorded', value: fmt(t.vaccinationsRecorded), sub: w.vaccinationsRecorded === null ? 'Protected (k-anonymity)' : `+${fmt(w.vaccinationsRecorded)} last 30d` },
      { label: 'Patient QR submissions', value: fmt(t.patientSubmissions), sub: `${fmt(t.directLinks)} direct links sent` },
      { label: 'AI clinical assists & analyses', value: fmt(t.aiTotalUses), sub: `${fmt(t.backupsExported)} encrypted backups exported` },
    ];
  }
  return [
    { label: 'Dossiers Pharmasoins créés', value: fmt(a.foldersCreatedTotal), sub: w.foldersCreated === null ? 'Masqué (confidentialité)' : `+${fmt(w.foldersCreated)} sur 30 jours` },
    { label: 'Pharmacies actives (30 j)', value: active30dText, sub: `Total cumulatif : ${fmt(a.pharmaciesAllTime)}` },
    { label: 'Consultations créées', value: fmt(t.consultationsCreated), sub: w.consultationsCreated === null ? 'Masqué (confidentialité)' : `+${fmt(w.consultationsCreated)} sur 30 jours` },
    { label: 'Consultations terminées', value: fmt(t.consultationsCompleted), sub: `Taux de complétion : ${rateText}` },
    { label: 'Suivis complétés', value: fmt(t.followupsCompleted), sub: w.followupsCompleted === null ? 'Masqué (confidentialité)' : `+${fmt(w.followupsCompleted)} sur 30 jours` },
    { label: 'Vaccinations enregistrées', value: fmt(t.vaccinationsRecorded), sub: w.vaccinationsRecorded === null ? 'Masqué (confidentialité)' : `+${fmt(w.vaccinationsRecorded)} sur 30 jours` },
    { label: 'Formulaires patients transmis', value: fmt(t.patientSubmissions), sub: `${fmt(t.directLinks)} liens directs envoyés` },
    { label: 'Usages d’assistance IA', value: fmt(t.aiTotalUses), sub: `${fmt(t.backupsExported)} sauvegardes chiffrées exportées` },
  ];
}

if (typeof document !== 'undefined') {
  const initStatsPage = () => {
    let locale = detectInitialLocale();
    const state = {
      loading: true,
      mode: 'private',
      isPublic: false,
      founderAuthConfigured: false,
      summary: null,
      publicStats: null,
      activeView: 'public',
      lastError: '',
      authError: '',
    };

    const $ = (id) => document.getElementById(id);
    const pillText = $('stats-pill-text');
    const loadingBanner = $('stats-loading');
    const loadErrorEl = $('stats-load-error');
    const privateCard = $('stats-private-card');
    const founderForm = $('stats-founder-form');
    const tokenInput = $('stats-founder-token');
    const authErrorEl = $('stats-auth-error');
    const unlockBtn = $('stats-unlock-btn');
    const cliHintEl = $('stats-cli-hint');

    const dashboardEl = $('stats-dashboard');
    const publicFlagEl = $('stats-public-flag');
    const updatedAtEl = $('stats-updated-at');
    const viewSwitchEl = $('stats-view-switch');
    const modeFounderBtn = $('stats-mode-founder');
    const modePreviewBtn = $('stats-mode-public-preview');
    const refreshBtn = $('stats-refresh-btn');
    const exportBtn = $('stats-export-btn');
    const lockBtn = $('stats-lock-btn');

    const cohortNoticeEl = $('stats-cohort-notice');
    const cohortNoticeText = $('stats-cohort-notice-text');
    const kpiGridEl = $('stats-kpi-grid');
    const legendThirdText = $('stats-legend-third-text');
    const chartMountEl = $('stats-chart-mount');
    const tableSubEl = $('stats-table-subtitle');
    const dailyBodyEl = $('stats-daily-body');

    const adminDisclosureEl = $('stats-admin-disclosure');
    const publicFounderForm = $('stats-public-founder-form');
    const publicTokenInput = $('stats-public-founder-token');
    const publicAuthErrorEl = $('stats-public-auth-error');
    const publicUnlockBtn = $('stats-public-unlock-btn');

    const copyFor = () => STATS_COPY[locale] || STATS_COPY.fr;

    function renderAll() {
      const copy = copyFor();

      if (loadingBanner) loadingBanner.hidden = !state.loading;
      if (loadErrorEl) {
        loadErrorEl.hidden = !state.lastError;
        loadErrorEl.textContent = state.lastError || '';
      }

      const showDashboard = !state.loading && (state.mode === 'founder' || state.mode === 'public');
      if (dashboardEl) dashboardEl.hidden = !showDashboard;
      if (privateCard) privateCard.hidden = state.loading || showDashboard;

      if (!showDashboard) {
        if (pillText) pillText.textContent = state.loading ? copy.pillChecking : copy.pillPrivate;
        if (founderForm) founderForm.hidden = !state.founderAuthConfigured;
        if (cliHintEl) cliHintEl.hidden = state.founderAuthConfigured;
        if (authErrorEl) {
          authErrorEl.hidden = !state.authError;
          authErrorEl.textContent = state.authError || '';
        }
        return;
      }

      const isFounderView = state.mode === 'founder' && state.activeView === 'founder' && Boolean(state.summary);
      const statsObj = state.publicStats;

      if (pillText) {
        if (isFounderView) pillText.textContent = copy.pillFounder;
        else if (state.mode === 'founder') pillText.textContent = copy.pillPublicPreview;
        else pillText.textContent = copy.pillPublicLive;
      }

      if (publicFlagEl) {
        if (isFounderView) {
          publicFlagEl.textContent = state.isPublic ? copy.badgeFounderPublicOn : copy.badgeFounderPublicOff;
          publicFlagEl.className = `stats-mode-badge ${state.isPublic ? 'is-public' : 'is-founder'}`;
        } else if (state.mode === 'founder') {
          publicFlagEl.textContent = copy.badgePublicPreview;
          publicFlagEl.className = 'stats-mode-badge is-preview';
        } else {
          publicFlagEl.textContent = copy.badgePublicLive;
          publicFlagEl.className = 'stats-mode-badge is-public';
        }
      }

      const updatedIso = isFounderView ? state.summary?.updatedAt : statsObj?.updatedAt;
      if (updatedAtEl) {
        updatedAtEl.textContent = `${copy.updatedPrefix}${formatQuebecTimestamp(updatedIso, locale)}`;
      }

      if (viewSwitchEl) viewSwitchEl.hidden = state.mode !== 'founder';
      if (modeFounderBtn) {
        modeFounderBtn.classList.toggle('is-active', isFounderView);
        modeFounderBtn.setAttribute('aria-pressed', isFounderView ? 'true' : 'false');
      }
      if (modePreviewBtn) {
        modePreviewBtn.classList.toggle('is-active', !isFounderView);
        modePreviewBtn.setAttribute('aria-pressed', !isFounderView ? 'true' : 'false');
      }
      if (lockBtn) lockBtn.hidden = state.mode !== 'founder';

      if (adminDisclosureEl) {
        adminDisclosureEl.hidden = !(state.mode === 'public' && state.founderAuthConfigured);
      }
      if (publicAuthErrorEl) {
        publicAuthErrorEl.hidden = !state.authError;
        publicAuthErrorEl.textContent = state.authError || '';
      }

      // Confidentiality cohort banner (public / preview views)
      if (cohortNoticeEl && cohortNoticeText) {
        if (!isFounderView && statsObj?.privacy) {
          const { cohortSuppressed, suppressedDays, minCohort = 3, minDailyPharmacies = 3 } = statsObj.privacy;
          if (cohortSuppressed) {
            cohortNoticeText.textContent = copy.cohortNoticeAll(minCohort);
            cohortNoticeEl.hidden = false;
          } else if (suppressedDays > 0) {
            cohortNoticeText.textContent = copy.cohortNoticePartial(suppressedDays, minDailyPharmacies);
            cohortNoticeEl.hidden = false;
          } else if (statsObj?.adoption?.pharmaciesActive30dSuppressed) {
            cohortNoticeText.textContent = copy.cohortNotice30dOnly(minCohort);
            cohortNoticeEl.hidden = false;
          } else {
            cohortNoticeEl.hidden = true;
          }
        } else {
          cohortNoticeEl.hidden = true;
        }
      }

      // KPI cards (pure DOM via createElement + textContent)
      if (kpiGridEl) {
        const cards = isFounderView
          ? buildFounderCards(state.summary, locale)
          : buildPublicCards(statsObj, locale);
        const nodes = cards.map((card) => {
          const article = document.createElement('article');
          article.className = 'stats-kpi-card';
          const lbl = document.createElement('p');
          lbl.className = 'stats-kpi-label';
          lbl.textContent = card.label;
          const val = document.createElement('p');
          val.className = 'stats-kpi-value';
          val.textContent = card.value;
          const sub = document.createElement('p');
          sub.className = 'stats-kpi-sub';
          sub.textContent = card.sub;
          article.append(lbl, val, sub);
          return article;
        });
        kpiGridEl.replaceChildren(...nodes);
      }

      // 14-day trend SVG chart
      const thirdKey = isFounderView ? 'foldersActive' : 'patientSubmissions';
      if (legendThirdText) {
        legendThirdText.textContent = isFounderView ? copy.legendThirdFounder : copy.legendThirdPublic;
      }
      const dailySource = isFounderView ? (state.summary?.daily ?? []) : (statsObj?.daily ?? []);
      if (chartMountEl) {
        const svg = buildTrendChartSvg(dailySource, {
          doc: document,
          thirdKey,
          ariaLabel: copy.chartAria,
        });
        if (svg) {
          chartMountEl.replaceChildren(svg);
        } else {
          const msg = document.createElement('p');
          msg.className = 'stats-chart-empty';
          msg.textContent = (!isFounderView && statsObj?.privacy?.cohortSuppressed)
            ? copy.chartSuppressed
            : copy.chartEmpty;
          chartMountEl.replaceChildren(msg);
        }
      }

      // Daily table subtitle & rows
      if (tableSubEl) {
        if (isFounderView) {
          const t = state.summary?.totals ?? {};
          tableSubEl.textContent = copy.tableSubFounder({
            enrollments: formatStatsNumber(t.remoteEnrollments, locale),
            logins: formatStatsNumber(t.remoteLogins, locale),
            receipts: formatStatsNumber(t.emailReceipts, locale),
            backups: formatStatsNumber(t.backupsExported, locale),
          });
        } else {
          tableSubEl.textContent = copy.tableSubPublic({
            windowDays: formatStatsNumber(statsObj?.windowDays || 30, locale),
          });
        }
      }

      if (dailyBodyEl) {
        const rows = Array.isArray(dailySource) ? dailySource.slice(0, 14) : [];
        if (rows.length === 0) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 8;
          td.className = 'stats-empty-cell';
          td.textContent = copy.emptyDaily;
          tr.appendChild(td);
          dailyBodyEl.replaceChildren(tr);
        } else {
          const minDaily = statsObj?.privacy?.minDailyPharmacies ?? 3;
          const trs = rows.map((row) => {
            const tr = document.createElement('tr');
            const dayCell = document.createElement('td');
            dayCell.textContent = String(row?.day ?? '');
            tr.appendChild(dayCell);

            if (!isFounderView && row?.suppressed) {
              tr.className = 'stats-row-suppressed';
              const pharmCell = document.createElement('td');
              pharmCell.textContent = statsObj?.privacy?.cohortSuppressed ? '—' : `< ${minDaily}`;
              const maskedCell = document.createElement('td');
              maskedCell.colSpan = 6;
              maskedCell.className = 'stats-suppressed-cell';
              maskedCell.textContent = copy.suppressedCell(minDaily);
              tr.append(pharmCell, maskedCell);
              return tr;
            }

            const cells = [
              formatStatsNumber(row?.pharmaciesActive, locale),
              formatStatsNumber(row?.consultationsCreated, locale),
              formatStatsNumber(row?.consultationsCompleted, locale),
              formatStatsNumber(row?.followupsCompleted, locale),
              formatStatsNumber(row?.vaccinationsRecorded, locale),
              formatStatsNumber(row?.patientSubmissions, locale),
              formatStatsNumber(row?.aiTotal, locale),
            ];
            for (const val of cells) {
              const td = document.createElement('td');
              td.textContent = val;
              tr.appendChild(td);
            }
            return tr;
          });
          dailyBodyEl.replaceChildren(...trs);
        }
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

      renderAll();
    }

    async function loadStats({ presentedToken = '' } = {}) {
      const token = String(presentedToken || readStoredToken()).trim();
      const isUnlockAttempt = Boolean(presentedToken);
      if (!isUnlockAttempt) {
        state.loading = true;
        state.lastError = '';
      }
      state.authError = '';
      renderAll();

      const headers = { accept: 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;

      try {
        const res = await fetch('/api/usage/public', { method: 'GET', headers, cache: 'no-store' });
        const data = await res.json().catch(() => null);

        if (res.status === 401) {
          writeStoredToken('');
          state.authError = copyFor().errUnauthorized;
          state.loading = false;
          if (state.mode === 'founder') {
            state.mode = state.isPublic ? 'public' : 'private';
            state.summary = null;
          }
          renderAll();
          return;
        }
        if (res.status === 429) {
          state.authError = copyFor().errRateLimited;
          state.loading = false;
          renderAll();
          return;
        }
        if (!res.ok || !data?.ok) {
          state.lastError = copyFor().errLoadFailed;
          state.loading = false;
          renderAll();
          return;
        }

        state.loading = false;
        state.isPublic = Boolean(data.public);
        state.founderAuthConfigured = Boolean(data.founderAuthConfigured);

        if (data.mode === 'founder' && data.summary) {
          if (token) writeStoredToken(token);
          state.mode = 'founder';
          state.summary = data.summary;
          state.publicStats = data.publicPreview ?? null;
          state.activeView = state.activeView === 'public' && isUnlockAttempt ? 'founder' : (state.activeView || 'founder');
          if (!isUnlockAttempt && state.mode === 'founder' && state.activeView !== 'public') {
            state.activeView = 'founder';
          }
          if (tokenInput) tokenInput.value = '';
          if (publicTokenInput) publicTokenInput.value = '';
          if (adminDisclosureEl) adminDisclosureEl.open = false;
        } else if (data.mode === 'public' && data.stats) {
          state.mode = 'public';
          state.summary = null;
          state.publicStats = data.stats;
          state.activeView = 'public';
        } else {
          state.mode = 'private';
          state.summary = null;
          state.publicStats = null;
        }
        renderAll();
      } catch {
        state.loading = false;
        state.lastError = copyFor().errLoadFailed;
        renderAll();
      }
    }

    async function handleUnlockSubmit(event, inputEl, btnEl) {
      event.preventDefault();
      const val = String(inputEl?.value ?? '').trim();
      if (!val) return;
      const copy = copyFor();
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = copy.unlocking;
      }
      state.activeView = 'founder';
      await loadStats({ presentedToken: val });
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = copyFor().unlockBtn;
      }
    }

    founderForm?.addEventListener('submit', (e) => handleUnlockSubmit(e, tokenInput, unlockBtn));
    publicFounderForm?.addEventListener('submit', (e) => handleUnlockSubmit(e, publicTokenInput, publicUnlockBtn));

    modeFounderBtn?.addEventListener('click', () => {
      if (state.mode !== 'founder') return;
      state.activeView = 'founder';
      renderAll();
    });

    modePreviewBtn?.addEventListener('click', () => {
      if (state.mode !== 'founder') return;
      state.activeView = 'public';
      renderAll();
    });

    refreshBtn?.addEventListener('click', () => {
      void loadStats();
    });

    lockBtn?.addEventListener('click', () => {
      writeStoredToken('');
      state.summary = null;
      state.activeView = 'public';
      state.authError = '';
      void loadStats();
    });

    exportBtn?.addEventListener('click', () => {
      const payload = (state.mode === 'founder' && state.activeView === 'founder')
        ? state.summary
        : state.publicStats;
      if (!payload) return;
      const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = 'pharmasoins-usage-stats.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 2000);
    });

    window.addEventListener('pharmasoins:langchange', (event) => {
      applyLocale(event?.detail?.lang === 'en' ? 'en' : 'fr');
    });

    applyLocale(locale);
    void loadStats();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStatsPage);
  else initStatsPage();
}
