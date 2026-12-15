// Auditable Pharmasoins impact & operating-cost vs. donations formula engine.
// Uses concise, vendor-neutral descriptions and zero `node:*` imports so Workers/Pages bundles cleanly.
import { GIT_ACTIVITY_SNAPSHOT } from './git-activity-snapshot.mjs';

export const DEFAULT_ECONOMICS_CONFIG = Object.freeze({
  projectStartDate: '2026-11-07',
  usdToCad: 1.4,
  devAiMonthlyPreTaxCad: 100.0,
  qcTaxRate: 0.14975,
  serverHostMonthlyCad: 20.0,
  webInfraMonthlyUsd: 5.0,
  smsBaseMonthlyUsd: 1.0,
  smsPerMessageUsd: 0.0085,
  clinicalAiPerCallCad: 0.04,
  domainAnnualCad: 18.0,
  directoryMonthlyCad: 0.0,
  transactionalEmailMonthlyCad: 0.0,
  otherMonthlyCad: 0.0,
  otherLabelFr: 'Autres frais d’exploitation',
  otherLabelEn: 'Other operating expenses',
  personalTimeHourlyCad: 75.0,
  personalTimeExtraHours: 0.0,
  manualDonationsCad: 0.0,
  manualDonationsCount: 0,
});

function nonNegInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0);
}

function round1(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function readNumFirst(env, keys, fallback, { min = 0, max = 1_000_000 } = {}) {
  for (const key of keys) {
    const raw = env?.[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const n = Number(String(raw).trim());
    if (Number.isFinite(n) && n >= min && n <= max) return n;
  }
  return fallback;
}

function readStr(env, key, fallback) {
  const raw = env?.[key];
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim();
  return clean ? clean.slice(0, 120) : fallback;
}

export function resolveEconomicsConfig(env = {}) {
  const startRaw = readStr(env, 'PROJECT_START_DATE', DEFAULT_ECONOMICS_CONFIG.projectStartDate);
  const projectStartDate = /^\d{4}-\d{2}-\d{2}$/.test(startRaw) && !Number.isNaN(Date.parse(`${startRaw}T00:00:00Z`))
    ? startRaw
    : DEFAULT_ECONOMICS_CONFIG.projectStartDate;

  return {
    projectStartDate,
    usdToCad: readNumFirst(env, ['COST_USD_TO_CAD'], DEFAULT_ECONOMICS_CONFIG.usdToCad, { min: 0.5, max: 5 }),
    devAiMonthlyPreTaxCad: readNumFirst(env, ['COST_DEV_AI_MONTHLY_CAD'], DEFAULT_ECONOMICS_CONFIG.devAiMonthlyPreTaxCad),
    qcTaxRate: readNumFirst(env, ['COST_QC_TAX_RATE'], DEFAULT_ECONOMICS_CONFIG.qcTaxRate, { min: 0, max: 0.5 }),
    serverHostMonthlyCad: readNumFirst(env, ['COST_SERVER_HOST_MONTHLY_CAD'], DEFAULT_ECONOMICS_CONFIG.serverHostMonthlyCad),
    webInfraMonthlyUsd: readNumFirst(
      env,
      ['COST_WEB_INFRA_MONTHLY_USD', 'COST_CLOUDFLARE_MONTHLY_USD'],
      DEFAULT_ECONOMICS_CONFIG.webInfraMonthlyUsd,
    ),
    smsBaseMonthlyUsd: readNumFirst(
      env,
      ['COST_SMS_BASE_MONTHLY_USD', 'COST_TELNYX_BASE_MONTHLY_USD'],
      DEFAULT_ECONOMICS_CONFIG.smsBaseMonthlyUsd,
    ),
    smsPerMessageUsd: readNumFirst(
      env,
      ['COST_SMS_PER_MSG_USD', 'COST_TELNYX_PER_SMS_USD'],
      DEFAULT_ECONOMICS_CONFIG.smsPerMessageUsd,
    ),
    clinicalAiPerCallCad: readNumFirst(env, ['COST_CLINICAL_AI_PER_CALL_CAD'], DEFAULT_ECONOMICS_CONFIG.clinicalAiPerCallCad),
    domainAnnualCad: readNumFirst(env, ['COST_DOMAIN_ANNUAL_CAD'], DEFAULT_ECONOMICS_CONFIG.domainAnnualCad),
    directoryMonthlyCad: readNumFirst(
      env,
      ['COST_DIRECTORY_MONTHLY_CAD', 'COST_PLACES_MONTHLY_CAD'],
      DEFAULT_ECONOMICS_CONFIG.directoryMonthlyCad,
    ),
    transactionalEmailMonthlyCad: readNumFirst(env, ['COST_EMAIL_MONTHLY_CAD'], DEFAULT_ECONOMICS_CONFIG.transactionalEmailMonthlyCad),
    otherMonthlyCad: readNumFirst(env, ['COST_OTHER_MONTHLY_CAD'], DEFAULT_ECONOMICS_CONFIG.otherMonthlyCad),
    otherLabelFr: readStr(env, 'COST_OTHER_LABEL_FR', DEFAULT_ECONOMICS_CONFIG.otherLabelFr),
    otherLabelEn: readStr(env, 'COST_OTHER_LABEL_EN', DEFAULT_ECONOMICS_CONFIG.otherLabelEn),
    personalTimeHourlyCad: readNumFirst(env, ['PERSONAL_TIME_HOURLY_CAD'], DEFAULT_ECONOMICS_CONFIG.personalTimeHourlyCad),
    personalTimeExtraHours: readNumFirst(env, ['PERSONAL_TIME_EXTRA_HOURS'], DEFAULT_ECONOMICS_CONFIG.personalTimeExtraHours),
    manualDonationsCad: readNumFirst(env, ['MANUAL_DONATIONS_CAD'], DEFAULT_ECONOMICS_CONFIG.manualDonationsCad),
    manualDonationsCount: Math.trunc(readNumFirst(env, ['MANUAL_DONATIONS_COUNT'], DEFAULT_ECONOMICS_CONFIG.manualDonationsCount)),
  };
}

export function computeClinicalImpact(summary = {}, { cohortSuppressed = false } = {}) {
  const assumptions = Object.freeze({
    patientSubmissionMin: 4.0,
    consultationCompletedMin: 5.0,
    followupCompletedMin: 2.0,
    vaccinationRecordedMin: 3.0,
    aiUseMin: 1.5,
  });

  if (cohortSuppressed) {
    return {
      suppressed: true,
      pharmaciesReachedAllTime: null,
      pharmaciesActive30d: null,
      foldersCreatedTotal: null,
      consultationsCreated: null,
      consultationsCompleted: null,
      followupsCompleted: null,
      vaccinationsRecorded: null,
      patientSubmissions: null,
      directLinks: null,
      aiTotalUses: null,
      totalClinicalActions: null,
      estimatedMinutesSaved: null,
      estimatedHoursSaved: null,
      assumptions,
    };
  }

  const p = summary?.pharmacies ?? {};
  const f = summary?.folders ?? {};
  const t = summary?.totals ?? {};

  const pharmaciesReachedAllTime = nonNegInt(p.allTime);
  const pharmaciesActive30d = nonNegInt(p.active30d);
  const foldersCreatedTotal = nonNegInt(f.createdAllTime);
  const consultationsCreated = nonNegInt(t.consultationsCreated);
  const consultationsCompleted = nonNegInt(t.consultationsCompleted);
  const followupsCompleted = nonNegInt(t.followupsCompleted);
  const vaccinationsRecorded = nonNegInt(t.vaccinationsRecorded);
  const patientSubmissions = nonNegInt(t.patientSubmissions);
  const directLinks = nonNegInt(t.directLinksSms) + nonNegInt(t.directLinksEmail);
  const aiTotalUses = nonNegInt(t.aiAnalyses)
    + nonNegInt(t.aiAssists)
    + nonNegInt(t.aiQuestions)
    + nonNegInt(t.aiTranslations);

  const totalClinicalActions = patientSubmissions
    + Math.max(consultationsCreated, consultationsCompleted)
    + followupsCompleted
    + vaccinationsRecorded
    + directLinks
    + aiTotalUses;

  const estimatedMinutesSaved = round1(
    patientSubmissions * assumptions.patientSubmissionMin
    + consultationsCompleted * assumptions.consultationCompletedMin
    + followupsCompleted * assumptions.followupCompletedMin
    + vaccinationsRecorded * assumptions.vaccinationRecordedMin
    + aiTotalUses * assumptions.aiUseMin,
  );

  return {
    suppressed: false,
    pharmaciesReachedAllTime,
    pharmaciesActive30d,
    foldersCreatedTotal,
    consultationsCreated,
    consultationsCompleted,
    followupsCompleted,
    vaccinationsRecorded,
    patientSubmissions,
    directLinks,
    aiTotalUses,
    totalClinicalActions,
    estimatedMinutesSaved,
    estimatedHoursSaved: round1(estimatedMinutesSaved / 60),
    assumptions,
  };
}

export function buildTransparencyEconomics({
  summary = {},
  stripeDonations = {},
  env = {},
  gitActivity = GIT_ACTIVITY_SNAPSHOT,
  now = Date.now(),
  publicMode = false,
} = {}) {
  const cfg = resolveEconomicsConfig(env);
  const tsNow = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  const startMs = Date.parse(`${cfg.projectStartDate}T00:00:00Z`);
  const daysActive = Math.max(1, Math.round((tsNow - startMs) / 86_400_000));
  const monthsActive = round2(Math.max(1, daysActive / 30.4375));

  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};
  const smsTotal = nonNegInt(t.directLinksSms);
  const sms30d = nonNegInt(w.directLinksSms);
  const aiTotal = nonNegInt(t.aiAnalyses)
    + nonNegInt(t.aiAssists)
    + nonNegInt(t.aiQuestions)
    + nonNegInt(t.aiTranslations);
  const ai30d = nonNegInt(w.aiAnalyses)
    + nonNegInt(w.aiAssists)
    + nonNegInt(w.aiQuestions)
    + nonNegInt(w.aiTranslations);

  const devAiMonthly = round2(cfg.devAiMonthlyPreTaxCad * (1 + cfg.qcTaxRate));
  const serverHostMonthly = round2(cfg.serverHostMonthlyCad);
  const webInfraMonthly = round2(cfg.webInfraMonthlyUsd * cfg.usdToCad);
  const smsBaseMonthly = cfg.smsBaseMonthlyUsd * cfg.usdToCad;
  const smsPerMsgCad = cfg.smsPerMessageUsd * cfg.usdToCad;
  const smsMonthly = round2(smsBaseMonthly + sms30d * smsPerMsgCad);
  const smsCumulative = round2(smsBaseMonthly * monthsActive + smsTotal * smsPerMsgCad);
  const clinicalAiMonthly = round2(ai30d * cfg.clinicalAiPerCallCad);
  const clinicalAiCumulative = round2(aiTotal * cfg.clinicalAiPerCallCad);
  const domainMonthly = round2(cfg.domainAnnualCad / 12);
  const domainCumulative = round2(
    cfg.domainAnnualCad > 0 ? Math.max(cfg.domainAnnualCad, domainMonthly * monthsActive) : 0,
  );
  const directoryMonthly = round2(cfg.directoryMonthlyCad);
  const emailMonthly = round2(cfg.transactionalEmailMonthlyCad);
  const processingFeesCad = round2(Math.max(0, Number(stripeDonations?.stripeFeesCad) || 0));

  const costItems = [
    {
      id: 'dev_ai_tools',
      category: 'direct',
      labelFr: 'Outils IA de développement et maintenance',
      labelEn: 'AI development & maintenance tools',
      formulaFr: `${cfg.devAiMonthlyPreTaxCad.toFixed(2)} $ CAD/mois + taxes (${devAiMonthly.toFixed(2)} $/mois)`,
      formulaEn: `$${cfg.devAiMonthlyPreTaxCad.toFixed(2)} CAD/mo + tax ($${devAiMonthly.toFixed(2)}/mo)`,
      monthlyCad: devAiMonthly,
      cumulativeCad: round2(devAiMonthly * monthsActive),
    },
    {
      id: 'server_host',
      category: 'direct',
      labelFr: 'Hébergement serveur pharmasoins.ca',
      labelEn: 'pharmasoins.ca server hosting',
      formulaFr: `${serverHostMonthly.toFixed(2)} $ CAD/mois × ${monthsActive} mois`,
      formulaEn: `$${serverHostMonthly.toFixed(2)} CAD/mo × ${monthsActive} mo`,
      monthlyCad: serverHostMonthly,
      cumulativeCad: round2(serverHostMonthly * monthsActive),
    },
    {
      id: 'web_infra',
      category: 'direct',
      labelFr: 'Infrastructure Web infonuagique et base de données',
      labelEn: 'Cloud web infrastructure & database',
      formulaFr: `${cfg.webInfraMonthlyUsd.toFixed(2)} $ USD/mois (× ${cfg.usdToCad.toFixed(2)} CAD)`,
      formulaEn: `$${cfg.webInfraMonthlyUsd.toFixed(2)} USD/mo (× ${cfg.usdToCad.toFixed(2)} CAD)`,
      monthlyCad: webInfraMonthly,
      cumulativeCad: round2(webInfraMonthly * monthsActive),
    },
    {
      id: 'sms_delivery',
      category: 'direct',
      labelFr: 'Service d’envoi de textos (SMS)',
      labelEn: 'SMS delivery service',
      formulaFr: `${cfg.smsBaseMonthlyUsd.toFixed(2)} $ USD/mois + ${smsTotal} SMS à l’usage`,
      formulaEn: `$${cfg.smsBaseMonthlyUsd.toFixed(2)} USD/mo + ${smsTotal} pay-per-use SMS`,
      monthlyCad: smsMonthly,
      cumulativeCad: smsCumulative,
      liveUsageCount: smsTotal,
    },
    {
      id: 'clinical_ai_canada',
      category: 'direct',
      labelFr: 'IA clinique au Canada (règles de confidentialité du Québec)',
      labelEn: 'Canadian clinical AI (Quebec confidentiality rules)',
      formulaFr: `${aiTotal} appels à l’usage × ${cfg.clinicalAiPerCallCad.toFixed(2)} $ CAD`,
      formulaEn: `${aiTotal} pay-per-use calls × $${cfg.clinicalAiPerCallCad.toFixed(2)} CAD`,
      monthlyCad: clinicalAiMonthly,
      cumulativeCad: clinicalAiCumulative,
      liveUsageCount: aiTotal,
    },
    {
      id: 'domain_ca',
      category: 'direct',
      labelFr: 'Nom de domaine pharmasoins.ca (.ca)',
      labelEn: 'pharmasoins.ca (.ca) domain name',
      formulaFr: `${cfg.domainAnnualCad.toFixed(2)} $ CAD/an (payé d’avance)`,
      formulaEn: `$${cfg.domainAnnualCad.toFixed(2)} CAD/yr (paid upfront)`,
      monthlyCad: domainMonthly,
      cumulativeCad: domainCumulative,
    },
    {
      id: 'directory_lookup',
      category: 'direct',
      labelFr: 'Service d’annuaire et d’adresses',
      labelEn: 'Directory & address lookup service',
      formulaFr: directoryMonthly === 0 ? 'Palier gratuit (0 $ hors dépassement)' : `${directoryMonthly.toFixed(2)} $ CAD/mois`,
      formulaEn: directoryMonthly === 0 ? 'Free tier ($0 unless exceeded)' : `$${directoryMonthly.toFixed(2)} CAD/mo`,
      monthlyCad: directoryMonthly,
      cumulativeCad: round2(directoryMonthly * monthsActive),
    },
    {
      id: 'transactional_email',
      category: 'direct',
      labelFr: 'Service de courriels transactionnels',
      labelEn: 'Transactional email service',
      formulaFr: emailMonthly === 0 ? 'Palier gratuit (0 $ hors dépassement)' : `${emailMonthly.toFixed(2)} $ CAD/mois`,
      formulaEn: emailMonthly === 0 ? 'Free tier ($0 unless exceeded)' : `$${emailMonthly.toFixed(2)} CAD/mo`,
      monthlyCad: emailMonthly,
      cumulativeCad: round2(emailMonthly * monthsActive),
    },
    {
      id: 'payment_processing',
      category: 'direct',
      labelFr: 'Frais de traitement des dons en ligne',
      labelEn: 'Online donation processing fees',
      formulaFr: 'Frais réels retenus sur les dons reçus',
      formulaEn: 'Actual processing fees deducted on donations',
      monthlyCad: round2(processingFeesCad / monthsActive),
      cumulativeCad: processingFeesCad,
    },
  ];

  if (cfg.otherMonthlyCad > 0) {
    const otherMonthly = round2(cfg.otherMonthlyCad);
    costItems.push({
      id: 'other_ops',
      category: 'direct',
      labelFr: cfg.otherLabelFr,
      labelEn: cfg.otherLabelEn,
      formulaFr: `${otherMonthly.toFixed(2)} $ CAD/mois × ${monthsActive} mois`,
      formulaEn: `$${otherMonthly.toFixed(2)} CAD/mo × ${monthsActive} mo`,
      monthlyCad: otherMonthly,
      cumulativeCad: round2(otherMonthly * monthsActive),
    });
  }

  const directMonthly = round2(costItems.reduce((sum, item) => sum + item.monthlyCad, 0));
  const directCumulative = round2(costItems.reduce((sum, item) => sum + item.cumulativeCad, 0));

  const git = gitActivity && typeof gitActivity === 'object' ? gitActivity : GIT_ACTIVITY_SNAPSHOT;
  const gitHours = Math.max(0, Number(git.estimatedHours) || 0);
  const totalVolunteerHours = round1(gitHours + cfg.personalTimeExtraHours);
  const volunteerValueCad = round2(totalVolunteerHours * cfg.personalTimeHourlyCad);

  const volunteerTime = {
    commits: nonNegInt(git.commits),
    activeDays: nonNegInt(git.activeDays),
    codingSessions: nonNegInt(git.codingSessions),
    estimatedHours: totalVolunteerHours,
    extraHours: round1(cfg.personalTimeExtraHours),
    hourlyRateCad: round2(cfg.personalTimeHourlyCad),
    estimatedValueCad: volunteerValueCad,
    firstCommit: git.firstCommit ?? cfg.projectStartDate,
    lastCommit: git.lastCommit ?? null,
    methodology: git.methodology ?? { sessionGapMinutes: 120, preCommitRampMinutes: 25, minSessionMinutes: 30 },
  };

  const stripeGross = Number(stripeDonations?.grossCad) || 0;
  const stripeNet = Number(stripeDonations?.netCad) || 0;
  const stripeRefunds = Number(stripeDonations?.refundsCad) || 0;
  const stripeCount = nonNegInt(stripeDonations?.donationCount);

  const grossCad = round2(stripeGross + cfg.manualDonationsCad);
  const netCad = round2(stripeNet + cfg.manualDonationsCad);
  const rawDonationCount = stripeCount + cfg.manualDonationsCount;
  const donationCountSuppressed = Boolean(publicMode && rawDonationCount > 0 && rawDonationCount < 3);
  const donationCount = donationCountSuppressed ? null : rawDonationCount;

  const coverageDirectPct = directCumulative > 0
    ? round1(Math.min(999, (netCad / directCumulative) * 100))
    : 0;
  const netBalanceDirectCad = round2(netCad - directCumulative);
  const founderOutOfPocketCad = round2(Math.max(0, directCumulative - netCad));

  return {
    currency: 'CAD',
    usdToCad: cfg.usdToCad,
    period: {
      startDate: cfg.projectStartDate,
      daysActive,
      monthsActive,
    },
    costItems,
    directCosts: {
      monthlyRunRateCad: directMonthly,
      cumulativeCad: directCumulative,
    },
    volunteerTime,
    totalEconomicCostCad: round2(directCumulative + volunteerValueCad),
    donations: {
      stripeStatus: String(stripeDonations?.status ?? 'unconfigured'),
      grossCad,
      stripeFeesCad: processingFeesCad,
      refundsCad: round2(stripeRefunds),
      manualCad: round2(cfg.manualDonationsCad),
      netCad,
      donationCount,
      donationCountSuppressed,
      last30dNetCad: round2(Number(stripeDonations?.last30dNetCad) || 0),
      coverageDirectPct,
      netBalanceDirectCad,
      founderOutOfPocketCad,
    },
  };
}
