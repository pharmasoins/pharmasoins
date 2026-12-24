// Shared FR / EN language translator for public Pharmasoins pages (except the 8-language
// patient intake/followup pages). Reads and responds to `window.pharmasoinsSiteLang` from theme.js.
const frTextCache = new WeakMap();
const frAttrCache = new WeakMap();
const frNodesCache = new WeakMap();

export const SITE_PAGE_EN = Object.freeze({
  shared: {
    skip: 'Skip to content',
    brandSub: 'Pharmacy · Quebec',
    navHome: 'Home',
    navPatient: 'Patient',
    navPharmacist: 'Pharmacist',
    navTech: 'Technical tools',
    navDocs: 'Documents',
    navFaq: 'FAQ',
    navDonate: 'Donate',
    footerAbout: 'About',
    footerPrivacy: 'Privacy',
    footerTerms: 'Terms',
    footerGithub: 'GitHub',
    footerDonate: 'Donate',
    footerFeedback: 'Feedback',
    footerRprpTitle: 'Privacy Officer (RPRP) — Pharmacist',
    footerRprpLaw25: 'Law 25 — pharmacy adoption sheet',
    footerRprpEfvp: 'EFVP checklist',
    footerRprpIncident: 'Incident response guide',
    a11yTextLarge: 'Increase text size',
    a11yTextNormal: 'Normal text size',
  },
  landing: {
    pageTitle: 'Pharmacy care, adapted to your needs | Pharmasoins',
    pageDescription: 'Pharmasoins is a free, open-source platform built in Quebec by a community pharmacist to simplify pharmacy consultations.',
    homeAria: 'Pharmasoins, home',
    navAria: 'Main navigation',
    heroPill: 'Prepare your visit · No account required',
    heroTitleTop: 'Pharmacy care,',
    heroTitleAccent: 'adapted to your needs.',
    heroLede: 'Explain your symptoms calmly on your phone before coming to the counter, then show your QR code to the pharmacist — a free, open-source Quebec platform in 8 languages.',
    entrancesAria: 'Choose your workspace',
    patientTag: 'Form',
    patientTitle: 'Patient',
    patientDesc: 'Skip explaining personal symptoms out loud in line. Answer a few simple questions in 2 minutes and get your QR code for the counter.',
    patientCta: 'Prepare my consultation',
    proTag: 'Dashboard',
    proTitle: 'Pharmacist',
    proDesc: 'Receive structured symptoms, allergies, and medication history, document interventions, and plan follow-ups locally on your devices.',
    proCta: 'Open pharmacy space',
    trustAria: 'Platform principles',
    trust1: '100% free',
    trust2: 'In 8 languages',
    trust3: 'Built in Quebec',
    trust4: 'No accounts or cookies',
    howEyebrow: 'In 2 minutes',
    howTitle: 'How Pharmasoins works',
    howLede: 'From your phone to the pharmacy counter in three clear steps.',
    step1Title: 'Prepare your request',
    step1Desc: 'Answer in a few minutes in your own language, without creating an account. Your answers stay on your phone until the counter.',
    step2Title: 'Show your QR code',
    step2Desc: 'An encrypted QR code sends your form to your chosen pharmacy without storing a patient file on our servers.',
    step3Title: 'Your pharmacist gets straight to helping you',
    step3Desc: 'Your pharmacist already has your symptoms, allergies, and medications in view to assess your needs faster and plan follow-ups.',
    pl67Eyebrow: 'Everyday examples',
    pl67Title: 'Why prepare your visit with Pharmasoins?',
    pl67Lede: 'Less waiting and more privacy for patients at the counter, and clear information from minute one for your pharmacist.',
    pl67PatientTitle: 'When to use it as a patient',
    pl67PatientLead: 'Helpful whenever you want to explain your situation calmly before stepping up to the counter:',
    pl67Patient1: 'Common symptoms (sore throat, urinary infection, red eyes, skin rash, or allergies).',
    pl67Patient2: 'Confidential needs like emergency oral contraception, completed calmly in 8 languages.',
    pl67Patient3: 'Travel preparation or opening a new file: your answers stay on your device, with no account needed.',
    pl67PatientLink: 'Explore patient workflow',
    pl67ProTitle: 'What it improves for your pharmacy',
    pl67ProLead: 'Start every call or consultation with the essentials already gathered while keeping full clinical judgment.',
    pl67Pro1: 'Structured requests, team notes, and follow-up callbacks together in your dashboard.',
    pl67Pro2: 'Records and history encrypted locally at the pharmacy, with easy backups and restore.',
    pl67Pro3: 'Verifiable OPQ, INESSS, and RAMQ references for Bill 67 care with zero per-case fees.',
    pl67ProLink: 'Explore pharmacy space',
    aboutEyebrow: 'About',
    aboutTitle: 'Free, open source, and built here',
    aboutLede: 'Modern, transparent tools created in Quebec by a pharmacist so every team keeps full control of its data.',
    pillar1Title: '100% free',
    pillar1Desc: 'No hidden fees or subscriptions for patients or pharmacies.',
    pillar2Title: 'Open source (GNU GPLv3)',
    pillar2Desc: 'Transparent GNU GPLv3 code, auditable and open to the public on GitHub.',
    pillar3Title: 'Built by a community pharmacist',
    pillar3Desc: 'Designed for Quebec community pharmacies and activities governed by Bills 31, 41, and 67.',
    pillar4Title: 'Local-first & automatic backups',
    pillar4Desc: 'No central patient database: your pharmacy stores records locally, encrypted with AES-256-GCM, and backs them up effortlessly.',
    ctaBandTitle: 'Ready to get started?',
    ctaBandDesc: 'Prepare a consultation request in your browser or set up your pharmacy’s local encrypted workspace.',
    ctaBandPatient: 'Patient space',
    ctaBandPro: 'Pharmacy space',
    footerAboutText: 'Free, open-source platform designed in Quebec by a pharmacist.',
    footerColPlatform: 'Platform',
    footerHow: 'How it works',
    footerColInfo: 'Information',
    footerAboutLink: 'About',
    footerColCommunity: 'Community',
    footerContact: 'Contact',
    footerDonateLink: 'Donate',
    footerLegal: 'GNU GPLv3 License · Emergency: 911 · Info-Santé: 811',
  },
  patient: {
    pageTitle: 'Prepare your consultation | Pharmasoins',
    eyebrow: 'Patient',
    title: 'Prepare your consultation.',
    lede: 'Fill out the form in a few minutes on your phone. Then show your barcode at the counter.',
    ctaPrimary: 'Fill out the form',
    ctaRequests: 'My requests',
    safetyLead: 'Emergency: ',
    safetyMid: '. Non-urgent situation: Info-Santé ',
    safetyEnd: ', option 1.',
    step1: 'Fill out the form.',
    step1Desc: 'About 2 minutes, in your language. No account or password.',
    step2: 'Show your barcode at the pharmacy.',
    step2Desc: 'Your answers stay on your phone until the counter.',
    step3: 'Your pharmacist reviews and answers your request.',
    step3Desc: 'Your pharmacist already sees your symptoms, allergies, and medications.',
    examplesHeading: 'When should you use this form?',
    ex1Title: 'Common symptom',
    ex1Desc: 'Sore throat, cough, urinary infection, red eyes, skin, allergy, or pain.',
    ex2Title: 'Private request',
    ex2Desc: 'Emergency contraception or a personal topic to write about calmly.',
    ex3Title: 'Travel health',
    ex3Desc: 'Destination, dates, and vaccines to check before your trip.',
    ex4Title: 'New pharmacy file',
    ex4Desc: 'Transfer your file or summarize your medications and allergies.',
    fine: 'Even if your pharmacy does not use Pharmasoins yet, show your barcode: they can read your request on site or open their free workspace.',
  },
  professionnel: {
    pageTitle: 'Pharmacy space | Pharmasoins',
    eyebrow: 'Pharmacist',
    title: 'Pharmacy space',
    lede: 'Start in 10 seconds: open your pharmacy’s folder, receive requests from your patients, and plan your follow-ups.',
    openWorkspace: 'Open my pharmacy folder',
    remoteSignIn: 'Remote sign-in',
    signIn: 'Unlock workspace',
    register: 'Create a pharmacy workspace',
    teamSpace: 'Team space',
    accessNote: 'No web account, no installation, and no patient data on our servers.',
    step1Title: 'Start in 10 seconds',
    step1Desc: 'Create a folder on your pharmacy server with no web sign-up and no software to install.',
    step2Title: 'Receive requests in your dashboard',
    step2Desc: 'Patients fill in their symptoms and allergies in their language (8 languages). Scan their QR code: everything appears already structured in French.',
    step3Title: 'Document and schedule follow-ups with ease',
    step3Prefix: 'S/O/A/P clinical notes, reminders, and vaccination in one place — your records stay with you (',
    step3LinkLabel: 'privacy',
    step3Suffix: ').',
    ramqNote: 'The pharmacist separately records clinical judgment, authorized activities to verify, coverage criteria, and administrative follow-up. Pharmasoins calculates no fees and transmits no claims to the Régie de l’assurance maladie du Québec (RAMQ).',
    previewHeading: 'Inside the pharmacy dashboard',
    previewLede: 'Click a screen to enlarge it to full size.',
    zoomLabel: 'Enlarge ⤢',
    lightboxClose: 'Close ×',
    lightboxPrev: '← Previous',
    lightboxNext: 'Next →',
    shot1Alt: 'Active consultation queue sorted by urgency inside the pharmacy dashboard',
    shot1Lead: 'Active queue & triage',
    shot1Rest: ' — See incoming requests, prioritize urgent cases, and filter by status or appointment.',
    shot2Alt: 'Structured patient dossier with targeted answers and six-step progress rail',
    shot2Lead: 'Six-step clinical dossier',
    shot2Rest: ' — Review structured patient answers and track case progress from intake to closure.',
    shot3Alt: 'Vaccination clinic panel with schedule, recorded lots, and daily appointments',
    shot3Lead: 'Vaccination & group tracking',
    shot3Rest: ' — Manage daily appointments, vaccine lots, and pre-immunization screening at a glance.',
    benefitsHeading: 'Why use Pharmasoins in your pharmacy?',
    b1Title: 'Everything is ready before you talk to the patient',
    b1Desc: 'Symptoms, onset, allergies, and history are already collected and translated into French before you step in.',
    b2Title: 'Simple teamwork between technicians and pharmacists',
    b2Desc: 'The technician prepares the file at the counter; the pharmacist assesses, decides, and writes the note in the same shared dashboard.',
    b3Title: 'Your records stay on your pharmacy server',
    b3Desc: 'Consultations, follow-ups, and vaccination stay in your local folder with automatic backups and easy restore.',
    b4Title: 'Free, no account, nothing to install',
    b4Desc: 'No subscription, no tracking cookies, and nothing to install: simply open the shared folder from your workstations.',
    commEyebrow: 'Open project · Co-designed with pharmacists',
    commHeading: 'Share your feedback or contribute directly on GitHub',
    commLede: 'Pharmasoins is built with and for community pharmacy teams. Any pharmacist or pharmacy staff member is welcome to share feedback, suggest clinical or UI/UX improvements, or even submit changes directly on the Pharmasoins GitHub repository.',
    comm1Title: 'Share field feedback',
    comm1Desc: 'Flag any counter friction, wording to clarify, or workflow to streamline for your team.',
    comm2Title: 'Suggest improvements',
    comm2Desc: 'Propose new clinical note templates, targeted questions, follow-up tools, or Quebec references.',
    comm3Title: 'Submit changes on GitHub',
    comm3Desc: 'Browse the public source code, open an issue, or submit a pull request directly.',
    commGithubLabel: 'View project on GitHub',
    commIssuesBtn: 'Suggest an improvement →',
    commEmailPrefix: 'Prefer email? Reach us at',
    commEmailSuffix: '(no patient data).',
    ctaTitle: 'Ready to start in 10 seconds?',
    ctaDesc: 'No web account or mandatory password — simply choose your pharmacy’s folder.',
    proTrustTitle: 'Why create your pharmacy space?',
    proTrust1Title: 'Records stored in the pharmacy shared folder',
    proTrust1Desc: ' — consultations and follow-ups stay on your workstations, with no patient data on Pharmasoins.ca.',
    proTrust2Title: 'Ready in 10 seconds',
    proTrust2Desc: ' — no web sign-up or mandatory password: simply choose your pharmacy shared folder.',
    proTrust3Title: '100% free and open source',
    proTrust3Desc: ' — no credit card, no subscription, GNU GPLv3 license.',
  },
  agent: {
    pageTitle: 'Reference access for AI tools | Pharmasoins',
    eyebrow: 'Technical tools',
    title: 'Reference access for AI tools',
    lede: 'Tools can consult Quebec pharmacy references for free. The owner provides access privately. Zero patient data.',
    techHeading: 'For technical teams',
    copyBtn: 'Copy prompt',
    instructionsLink: 'Instructions for your agent',
    promptSummary: 'Read connection instructions',
    aiEyebrow: 'Pharmacy space',
    aiTitle: 'Pharmacy workspace AI compatibility (zero identifying data)',
  },
  connexion: {
    pageTitle: 'Sign in — Pharmasoins',
    eyebrow: 'Professional space',
    title: 'Pharmacy sign-in',
    remoteTitle: 'Remote access — Pharmacy',
    pending: 'A consultation request is waiting for you. It will be ready to add to your pharmacy once signed in.',
    closed: 'Online pharmacy sign-in is not open yet.',
    phoneLabel: 'Phone number or email',
    remoteEmailLabel: 'Remote access email',
    passwordLabel: 'Password',
    submit: 'Sign in',
    register: 'Register my pharmacy',
    forgot: 'Forgot password?',
    resetTableauLink: 'Open dashboard (PS-… recovery key)',
    resetCancel: 'Back to sign in',
    mfaTitle: 'Two-step verification',
    mfaLead: 'Enter the 6-digit code sent to your remote access email (valid for 15 minutes).',
    mfaCodeLabel: '6-digit verification code *',
    mfaTrustLabel: 'Trust this browser for 30 days (personal device only)',
    mfaSubmit: 'Verify and open',
    mfaResend: 'Resend code',
    mfaBack: 'Back',
    remoteSetupTitle: 'First time? How to enable remote access',
    remoteSetupHint: '1-minute setup from a pharmacy workstation',
    remoteSetupAlt: 'Each new unrecognized browser requires a 6-digit email code and locks automatically after 15 min of inactivity.',
  },
  inscription: {
    pageTitle: 'Register my pharmacy — Pharmasoins',
    eyebrow: 'Professional space',
    title: 'Register my pharmacy',
    pending: 'A consultation request is waiting for you. It will be ready to add to your pharmacy once verification completes.',
    closed: 'Online pharmacy registration is not open yet.',
  },
  tableau: {
    pageTitle: 'Pharmacy dashboard — Pharmasoins',
    title: 'Pharmacy dashboard',
    closed: 'Sign in to access the dashboard.',
    signIn: 'Sign in',
    tabs: {
      schedule: 'Schedule',
      cases: 'Consultations',
      vaccination: 'Vaccination',
      patients: 'Patients',
      claim: 'Add a consultation request',
      history: 'History',
      tools: 'More tools',
      settings: 'Settings',
    },
    settingsTabs: {
      pharmacy: 'Pharmacy',
      hours: 'Schedule',
      accueil: 'Welcome & Sharing',
      ai: 'Clinical AI',
      storage: 'Folder & backups',
      import: 'Import',
      stats: 'Statistics',
    },
    signOut: 'Sign out',
    toolboxOpen: 'Toolbox',
    lock: 'Lock',
    refreshBtn: 'Refresh',
    refreshTitle: 'Refresh requests now',
    scheduleTitle: 'Schedule',
    claimHeading: 'Add a consultation request',
    qrPrintOpen: 'QR code / Send link',
    scanPatientQr: 'Scan patient QR',
    assistedOpen: 'Assisted mode',
    today: 'Today',
    searchLabel: 'Search',
    allDatesLabel: 'All dates',
    statusLabel: 'Status',
    weekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
    filterStatus: {
      all: 'All',
      pending: 'To do',
      received: 'Pending',
      callback: 'Scheduled',
      done: 'Completed',
      cancelled: 'Cancelled',
    },
    filterApproach: {
      all: 'All',
      counter: 'Counter',
      phone: 'Phone',
      assisted: 'Assisted',
      tablet: 'Tablet',
      web: 'Online',
    },
    filterUrgency: {
      all: 'All',
      urgent: 'Urgent only',
      followup: 'Follow-ups only',
      overdue: 'Overdue',
      'missing-ramq': 'Follow-ups without RAMQ',
    },
    filterSort: {
      time: 'Time',
      urgency: 'Urgency',
    },
    priorityLanes: {
      'onsite-urgent': 'Walk-in / Urgent',
      'phone-callback': 'Phone callback',
      followup: 'Scheduled follow-up',
      completed: 'Completed',
    },
    quickTitle: 'New follow-up',
    quickNameLabel: 'Full name',
    quickNamePlaceholder: 'First Last',
    quickAiLabel: 'Free-text follow-up (AI)',
    quickAiPlaceholder: 'e.g. BP follow-up monthly x2 and blood test in 8 weeks',
    quickAiBtn: 'Generate & schedule (AI)',
    quickSaveBtn: 'Schedule follow-up',
  },
  conditions: {
    pageTitle: 'Pharmacy participation terms — Pharmasoins',
    navRegister: 'Register a pharmacy',
    navConsult: 'Request a consultation',
    title: 'Pharmacy participation terms',
  },
  faq: {
    pageTitle: 'Frequently asked questions (FAQ) | Pharmasoins',
    pageDescription: 'Frequently asked questions about Pharmasoins: encrypted patient QR requests, shared local pharmacy folder, automatic backups, Law 67, Law 25, and privacy.',
    navAria: 'FAQ categories',
    eyebrow: 'Help and compliance',
    title: 'Frequently asked questions',
    lede: 'Clear answers about QR code requests, the local pharmacy dashboard, Quebec laws (Law 67, Law 25), encrypted backups, security, and zero ad tracking.',
    chipGeneral: 'General',
    chipPatients: 'Patients',
    chipPharmacies: 'Pharmacists & teams',
    chipVaccination: 'Vaccination & follow-ups',
    chipPrivacy: 'Privacy & cookies',
    hGeneral: 'General',
    q1: 'What is Pharmasoins?',
    a1: 'Pharmasoins is a free, open-source platform built for community pharmacies in Quebec. It helps patients prepare structured consultation requests before coming to the counter, and gives pharmacy teams a local encrypted dashboard with no desktop installer required.',
    q2: 'Does Pharmasoins replace my pharmacist’s assessment or medical care?',
    a2: 'No. Pharmasoins only organizes your answers to support the conversation with your pharmacist. Clinical assessment, the decision to provide an authorized service, coverage verification, and billing always remain with the pharmacist and the pharmacy’s official software.',
    q3: 'Which languages are supported?',
    a3: 'Public pages and the pharmacy dashboard include an FR / EN toggle in the header to switch between French and English. The patient request form works in 8 languages (French, English, Vietnamese, Simplified and Traditional Chinese, Spanish, Greek, and Italian) and automatically translates answers into French for your pharmacist.',
    q4: 'What should I do in a medical emergency?',
    a4: 'In an emergency, call 911 immediately or go to the nearest emergency department. For non-urgent health needs, you can also call Info-Santé at 811.',
    hPatients: 'Patients',
    q5: 'How do I prepare or show my request with Pharmasoins?',
    a5: 'Open the Patient space or scan the QR code displayed at your pharmacy and fill out the form step by step on your phone or computer. With your pharmacy’s QR code, your end-to-end encrypted request is delivered automatically to the pharmacy’s dashboard (with a backup offline PSV1: QR if disconnected or in strict offline mode). Without a target pharmacy, the form generates an offline encrypted QR code (PSQ1:) and a 12-character random access code (valid 7 days) to present at the counter — that code is never drawn onto downloaded PNG images. Reminder emails strictly accept opaque server-relayed links (#case= or #r=), never offline encrypted QR payloads (#q= or #v=).',
    q6: 'My pharmacy does not use Pharmasoins yet — can I still show them my QR code?',
    a6: 'Yes. Even if your pharmacy does not yet have a Pharmasoins workspace, they can read your request right on screen by entering your 12-character access code, or create their shared local encrypted folder for free in a few minutes to track follow-ups.',
    q7: 'Do I need to create an account or remember a password?',
    a7: 'No. Patients never create an account or password. The form generates an encrypted QR code and a 12-character random access code (valid 7 days) directly in your browser; that code is never drawn onto downloaded PNG images.',
    q8: 'Where are my answers and drafts stored?',
    a8: 'Your answers stay on your device first (a temporary RAMQ-free draft up to 7 days and your local receipt in “My requests”). When using a pharmacy’s waiting-room QR online, an end-to-end encrypted envelope (readable only by that pharmacy) passes temporarily through an ephemeral 24-hour zero-knowledge drop box and is deleted as soon as the pharmacy pulls it into its local folder. Zero plaintext clinical data or central patient database is kept on Pharmasoins servers. Demonstration mode writes nothing to browser storage.',
    hPharmacies: 'Pharmacists and pharmacy teams',
    q9: 'How can my pharmacy activate its dashboard and receive requests?',
    a9: 'Open the Pharmacy space and choose the shared folder on your pharmacy server directly — there is no web account registration and no passphrase. If your pharmacy has enabled remote access, sign in remotely instead. You can then print or share your patient QR code: completed forms arrive automatically (end-to-end encrypted) in your dashboard, and you can also scan backup QR codes via “Scan patient QR” or enter a request directly at the counter in assisted mode.',
    q10: 'Do we need to install special software on Windows workstations at the pharmacy?',
    a10: 'No. Nothing needs to be installed: pharmacy workstations open the pharmacy’s shared folder directly in Chrome, Edge, or Brave (with File System Access enabled). If your pharmacy has enabled remote access, workstations can also connect remotely. Real patient records stay in the pharmacy’s shared folder, never in browser-only storage.',
    q11: 'How are Law 67 and OPQ, INESSS, and RAMQ sources handled?',
    a11: 'The worksheet separates the pharmacist’s clinical decision, authorized activities (including expanded scope under Law 67), coverage criteria, and claim status. Displayed reference excerpts are not automated clinical validation, and Pharmasoins never submits claims to RAMQ.',
    q12: 'Can I edit my pharmacy’s contact details and opening hours?',
    a12: 'Yes. In the Settings tab of the pharmacy dashboard, you can update your pharmacy’s contact details and opening hours.',
    q12b: 'How do I easily back up and restore our pharmacy’s history?',
    a12b: 'Under Settings → Shared folder & backups, you can enable automatic backups to a folder of your choice (local drive, OneDrive, NAS, Google Drive) on your preferred schedule, or manually download a .psbackup.enc file. Restore lets you preview the encrypted file contents and then merge or replace records — including directly from the lock screen on a new computer.',
    hVaccination: 'Vaccination and clinical follow-ups',
    q13: 'How is vaccination organized in the pharmacy dashboard?',
    a13: 'Vaccination has its own dedicated tab in the pharmacy dashboard alongside Schedule, Consultations, and Add a request, keeping vaccination distinct from general clinical follow-ups.',
    q14: 'Do displayed coverage criteria guarantee reimbursement?',
    a14: 'No. Actual coverage for a service, vaccine, or prescription always depends on the pharmacist’s complete clinical review at the counter and verification with RAMQ or your private insurer.',
    hPrivacy: 'Privacy, security, and cookies',
    q15: 'How is my information protected under Quebec’s Law 25?',
    a15: 'Pharmasoins applies privacy by design and technical data minimization with a local-first architecture: pharmacy records remain encrypted locally in the pharmacy’s own shared folder or LAN server (or an optional zero-knowledge encrypted mirror) under their own keys, with an untruncated named access log and external disclosure register (LRSSS s. 265), no central patient database, and no plaintext copy on our servers. Browser voice dictation is completely disabled. For waiting-room QR intake, only an ephemeral zero-knowledge relay queue (ECDH P-256 + AES-256-GCM, deleted upon pharmacy receipt, max 24 h) enables automatic counter delivery, with offline PSV1:/PSQ1: QR support. Before any AI call (including adaptive form questions), client-side scrubbing and two technical minimization layers reduce direct identifiers before inference; however, technical minimization is not legal anonymization under Law 25 or the LRSSS, and pharmacists must still verify free-text fields before sending. Sovereign Canadian inference routes directly from a Montreal, QC proxy (ca-montreal-1, api.pharmasoins.ca DNS-Only, zero Cloudflare proxy) to CQL’s direct non-Cloudflare endpoint in British Columbia (direct.api.cql.ca/v1, Digby-Dart-1 / Deep mode DeepSeek-V4.1-Flash-1214, ZDR — zero data retention, zero content logging, no external web tools, and zero training). When external AI is disabled or unavailable, local clinical protocols remain usable offline. Because inference runs in British Columbia outside Québec, a documented Law 25 s. 17 / LRSSS s. 78 EFVP and CQL DPA (privacy@cql.ca) apply before real-patient use unless the pharmacy uses a browser-only self-hosted local server (Ollama, vLLM, llama.cpp) or offline mode; AI remains strictly a documentation aid — with no automated triage, no AI treatment plans, and no dosing calculators (emergency: 911 · Info-Santé: 811). Review our privacy policy for full details.',
    btnPrivacyPolicy: 'Read the privacy policy',
    q16: 'Do you use tracking or advertising cookies?',
    a16: 'No. Pharmasoins uses no advertising cookies or commercial third-party trackers, so no ad-tracking banner is shown. Only first-party anonymous aggregate technical counters without patient data or personal identifiers may run, unless your pharmacy enables strict offline mode or opts out in Settings. Your browser only stores what is strictly needed locally on your device: language, theme, technical counter preference, a temporary RAMQ-free form draft, and for pharmacies, their shared local encrypted folder (plus strictly necessary session cookies when using optional remote access or a private relay). You can clear site data anytime in your browser.',
    btnCookieDetails: 'View details in the privacy policy',
    q17: 'How can I contact the Pharmasoins team?',
    a17Prefix: 'For questions about the platform or partnering with your pharmacy, write to',
    a17Privacy: 'For privacy and personal-information questions (RPRP), write to',
    ctaTitle: 'Ready to use Pharmasoins?',
    ctaBody: 'Prepare a patient request or set up your pharmacy’s shared local folder in minutes.',
    ctaPatient: 'Patient space',
    ctaPharmacy: 'Pharmacy space',
  },
});

function setText(el, enText, lang) {
  if (!el || enText === undefined) return;
  if (!frTextCache.has(el)) frTextCache.set(el, el.textContent);
  el.textContent = lang === 'en' ? enText : frTextCache.get(el);
}

function setAttr(el, attr, enVal, lang) {
  if (!el || enVal === undefined) return;
  let map = frAttrCache.get(el);
  if (!map) {
    map = {};
    frAttrCache.set(el, map);
  }
  if (!Object.hasOwn(map, attr)) map[attr] = el.getAttribute(attr);
  const target = lang === 'en' ? enVal : map[attr];
  if (target !== null && target !== undefined) el.setAttribute(attr, target);
}

function setPlaceholder(el, enVal, lang) {
  setAttr(el, 'placeholder', enVal, lang);
}

function setCheckLabelText(inputEl, enText, lang) {
  const label = inputEl?.closest?.('label');
  if (!label || enText === undefined) return;
  const targetNode = Array.from(label.childNodes).find((n) => n.nodeType === 3 && n.nodeValue.trim());
  if (!targetNode) return;
  if (!frTextCache.has(label)) frTextCache.set(label, targetNode.nodeValue);
  targetNode.nodeValue = lang === 'en' ? ` ${enText}` : frTextCache.get(label);
}

function setLeadingTextNode(el, enText, lang, suffix = ' ') {
  if (!el || enText === undefined) return;
  const firstText = [...el.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
  if (!firstText) return;
  if (!frTextCache.has(el)) frTextCache.set(el, firstText.nodeValue.trim());
  firstText.nodeValue = `${lang === 'en' ? enText : frTextCache.get(el)}${suffix}`;
}

function setSelectOptions(selectEl, map, lang) {
  if (!selectEl || !map) return;
  for (const opt of selectEl.options ?? []) {
    if (Object.hasOwn(map, opt.value)) setText(opt, map[opt.value], lang);
  }
}

function setRichNodes(el, buildEnNodes, lang) {
  if (!el || typeof buildEnNodes !== 'function') return;
  if (!frNodesCache.has(el)) {
    frNodesCache.set(el, Array.from(el.childNodes, (n) => n.cloneNode(true)));
  }
  const nodes = lang === 'en'
    ? buildEnNodes()
    : frNodesCache.get(el).map((n) => n.cloneNode(true));
  el.replaceChildren(...nodes);
}

function makeLink(href, label) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  return a;
}

function makeStrongLead(strongText, restText) {
  const strong = document.createElement('strong');
  strong.textContent = strongText;
  return [strong, document.createTextNode(restText)];
}

function setDocTitle(enTitle, lang) {
  if (!enTitle) return;
  if (!frTextCache.has(document)) frTextCache.set(document, document.title);
  document.title = lang === 'en' ? enTitle : frTextCache.get(document);
}

function applySharedChrome(lang) {
  const s = SITE_PAGE_EN.shared;
  setText(document.querySelector('a.skip'), s.skip, lang);
  setText(document.querySelector('.mark small, .brand small'), s.brandSub, lang);
  for (const [sel, val] of [
    ['header nav a[href="/"]', s.navHome],
    ['header nav a[href="/patient.html"]', s.navPatient],
    ['header nav a[href="/professionnel.html"]', s.navPharmacist],
    ['header nav a[href="/documents.html"]', s.navDocs],
    ['header nav a[href="/faq.html"]', s.navFaq],
    ['header nav a[href="/don.html"]', s.navDonate],
    ['header nav a[href^="/commentaires"]', s.footerFeedback],
    ['header nav a[href="/inscription"]', SITE_PAGE_EN.connexion.register],
    ['header nav a[href="/connexion"]', SITE_PAGE_EN.professionnel.signIn],
    ['footer a[href="/"]', s.navHome],
    ['footer a[href="/#a-propos"]', s.footerAbout],
    ['footer a[href="/documents.html"]', s.navDocs],
    ['footer a[href="/faq.html"]', s.navFaq],
    ['footer a[href="/documents.html#confidentialite"]', s.footerPrivacy],
    ['footer a[href="#confidentialite"]', s.footerPrivacy],
    ['footer a[href="/conditions.html"]', s.footerTerms],
    ['footer a[href="https://github.com/pharmasoins/pharmasoins"]', s.footerGithub],
    ['footer a[href^="/don"]', s.footerDonate],
    ['footer a[href^="/commentaires"]', s.footerFeedback],
  ]) {
    for (const el of document.querySelectorAll(sel)) setText(el, val, lang);
  }
  for (const el of document.querySelectorAll('footer [data-i18n^="footerRprp"]')) {
    const key = el.dataset.i18n;
    if (Object.hasOwn(s, key)) setText(el, s[key], lang);
  }
  const a11yToggle = document.getElementById('a11y-text-toggle');
  if (a11yToggle) {
    setAttr(a11yToggle, 'data-label-large', s.a11yTextLarge, lang);
    setAttr(a11yToggle, 'data-label-normal', s.a11yTextNormal, lang);
  }
}

function applyLanding(lang) {
  const c = SITE_PAGE_EN.landing;
  setDocTitle(c.pageTitle, lang);
  setAttr(document.querySelector('meta[name="description"]'), 'content', c.pageDescription, lang);
  setAttr(document.querySelector('header.bar nav'), 'aria-label', c.navAria, lang);

  const titleEl = document.getElementById('title');
  if (titleEl) {
    if (!frTextCache.has(titleEl)) frTextCache.set(titleEl, titleEl.firstChild?.textContent || '');
    if (titleEl.firstChild && titleEl.firstChild.nodeType === 3) {
      titleEl.firstChild.textContent = lang === 'en' ? c.heroTitleTop : frTextCache.get(titleEl);
    }
    const accent = titleEl.querySelector('span');
    if (accent) setText(accent, c.heroTitleAccent, lang);
  }

  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.dataset.i18n;
    const val = Object.hasOwn(c, key) ? c[key] : (Object.hasOwn(SITE_PAGE_EN.shared, key) ? SITE_PAGE_EN.shared[key] : undefined);
    if (val !== undefined) setText(node, val, lang);
  }
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) {
    const key = node.dataset.i18nAriaLabel;
    if (Object.hasOwn(c, key)) setAttr(node, 'aria-label', c[key], lang);
  }

  setText(document.querySelector('#patient strong'), c.patientTitle, lang);
  setText(document.querySelector('#professionnel strong'), c.proTitle, lang);
  setText(document.querySelector('.footer-about p'), c.footerAboutText, lang);
  setText(document.getElementById('footer-donate-link'), c.footerDonateLink, lang);
  setAttr(document.getElementById('footer-donate-link'), 'href', '/don?lang=en', lang);
}

function applyPatientPage(lang) {
  const c = SITE_PAGE_EN.patient;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  const formCta = document.querySelector('.cta-row a.button');
  setText(formCta, c.ctaPrimary, lang);
  setAttr(formCta, 'href', '/formulaire?lang=en', lang);
  const reqLink = document.querySelector('.cta-row a.text-link');
  setText(reqLink, c.ctaRequests, lang);
  setAttr(reqLink, 'href', '/demandes?lang=en', lang);
  setRichNodes(document.querySelector('.safety'), () => [
    document.createTextNode(c.safetyLead),
    makeLink('tel:911', '911'),
    document.createTextNode(c.safetyMid),
    makeLink('tel:811', '811'),
    document.createTextNode(c.safetyEnd),
  ], lang);
  const stepTitles = document.querySelectorAll('.flow-steps .flow-step h2');
  [c.step1, c.step2, c.step3].forEach((txt, i) => setText(stepTitles[i], txt, lang));
  const stepDescs = document.querySelectorAll('.flow-steps .flow-step .flow-step-desc');
  [c.step1Desc, c.step2Desc, c.step3Desc].forEach((txt, i) => setText(stepDescs[i], txt, lang));
  setText(document.getElementById('patient-examples-title'), c.examplesHeading, lang);
  const exampleCards = document.querySelectorAll('#exemples-patient .patient-example-card');
  const exampleData = [
    [c.ex1Title, c.ex1Desc],
    [c.ex2Title, c.ex2Desc],
    [c.ex3Title, c.ex3Desc],
    [c.ex4Title, c.ex4Desc],
  ];
  exampleData.forEach(([title, desc], i) => {
    if (!exampleCards[i]) return;
    setText(exampleCards[i].querySelector('strong'), title, lang);
    setText(exampleCards[i].querySelector('span'), desc, lang);
  });
  setText(document.querySelector('.page-body .fine'), c.fine, lang);
}

function applyProfessionnelPage(lang) {
  const c = SITE_PAGE_EN.professionnel;
  const isRemoteSession = document.body?.dataset?.remoteSession === '1';
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  const openLabel = isRemoteSession
    ? (lang === 'en' ? 'Open my pharmacy' : 'Ouvrir ma pharmacie')
    : c.openWorkspace;
  const accessLabel = isRemoteSession
    ? (lang === 'en' ? 'Remote connection active — open your pharmacy directly.' : 'Connexion à distance active — ouvrez directement votre pharmacie.')
    : c.accessNote;
  if (isRemoteSession) {
    if (document.getElementById('open-workspace-link')) document.getElementById('open-workspace-link').textContent = openLabel;
    if (document.getElementById('pro-cta-open-link')) document.getElementById('pro-cta-open-link').textContent = openLabel;
    if (document.getElementById('pharmacy-access-summary')) document.getElementById('pharmacy-access-summary').textContent = accessLabel;
  } else {
    setText(document.getElementById('open-workspace-link'), c.openWorkspace, lang);
    setText(document.getElementById('pro-cta-open-link'), c.openWorkspace, lang);
    setText(document.getElementById('pharmacy-access-summary'), c.accessNote, lang);
  }
  setText(document.getElementById('pro-remote-signin-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pro-cta-remote-link'), c.remoteSignIn, lang);
  const cards = document.querySelectorAll('#espace .flow-step');
  if (cards[0]) {
    setText(cards[0].querySelector('h2'), c.step1Title, lang);
    setText(cards[0].querySelector('p'), c.step1Desc, lang);
  }
  if (cards[1]) {
    setText(cards[1].querySelector('h2'), c.step2Title, lang);
    setText(cards[1].querySelector('p'), c.step2Desc, lang);
  }
  if (cards[2]) {
    setText(cards[2].querySelector('h2'), c.step3Title, lang);
    setRichNodes(cards[2].querySelector('p'), () => [
      document.createTextNode(c.step3Prefix),
      makeLink('/documents.html#confidentialite', c.step3LinkLabel),
      document.createTextNode(c.step3Suffix),
    ], lang);
  }
  setText(document.getElementById('espace-ramq-note'), c.ramqNote, lang);
  setText(document.getElementById('apercu-heading'), c.previewHeading, lang);
  setText(document.querySelector('#apercu-tableau .pro-section-lede'), c.previewLede, lang);
  for (const zoom of document.querySelectorAll('#apercu-tableau .pro-shot-zoom')) {
    setText(zoom, c.zoomLabel, lang);
  }
  setText(document.getElementById('pro-lightbox-close'), c.lightboxClose, lang);
  setText(document.getElementById('pro-lightbox-prev'), c.lightboxPrev, lang);
  setText(document.getElementById('pro-lightbox-next'), c.lightboxNext, lang);
  const shots = document.querySelectorAll('#apercu-tableau .pro-shot');
  const shotData = [
    [c.shot1Alt, c.shot1Lead, c.shot1Rest],
    [c.shot2Alt, c.shot2Lead, c.shot2Rest],
    [c.shot3Alt, c.shot3Lead, c.shot3Rest],
  ];
  shotData.forEach(([alt, lead, rest], i) => {
    const card = shots[i];
    if (!card) return;
    const img = card.querySelector('img');
    if (img) {
      if (!img.dataset.frAlt) img.dataset.frAlt = img.getAttribute('alt') || '';
      img.setAttribute('alt', lang === 'en' ? alt : img.dataset.frAlt);
    }
    setRichNodes(card.querySelector('figcaption'), () => makeStrongLead(lead, rest), lang);
  });
  setText(document.getElementById('avantages-heading'), c.benefitsHeading, lang);
  const benefitCards = document.querySelectorAll('#avantages-pharmacie .pro-benefit-card');
  const benefitData = [
    [c.b1Title, c.b1Desc],
    [c.b2Title, c.b2Desc],
    [c.b3Title, c.b3Desc],
    [c.b4Title, c.b4Desc],
  ];
  benefitData.forEach(([title, desc], i) => {
    if (!benefitCards[i]) return;
    setText(benefitCards[i].querySelector('h3'), title, lang);
    setText(benefitCards[i].querySelector('p'), desc, lang);
  });
  setText(document.getElementById('communaute-eyebrow'), c.commEyebrow, lang);
  setText(document.getElementById('communaute-heading'), c.commHeading, lang);
  setText(document.getElementById('communaute-lede'), c.commLede, lang);
  setText(document.getElementById('comm-1-h'), c.comm1Title, lang);
  setText(document.getElementById('comm-1-p'), c.comm1Desc, lang);
  setText(document.getElementById('comm-2-h'), c.comm2Title, lang);
  setText(document.getElementById('comm-2-p'), c.comm2Desc, lang);
  setText(document.getElementById('comm-3-h'), c.comm3Title, lang);
  setText(document.getElementById('comm-3-p'), c.comm3Desc, lang);
  setText(document.getElementById('communaute-github-label'), c.commGithubLabel, lang);
  setText(document.getElementById('communaute-issues-btn'), c.commIssuesBtn, lang);
  setText(document.getElementById('communaute-email-prefix'), c.commEmailPrefix, lang);
  setText(document.getElementById('communaute-email-suffix'), c.commEmailSuffix, lang);
  setText(document.getElementById('pro-cta-heading'), c.ctaTitle, lang);
  setText(document.querySelector('.pro-cta-band p'), c.ctaDesc, lang);
  setText(document.getElementById('pro-trust-title'), c.proTrustTitle, lang);
  const proTrustItems = document.querySelectorAll('#pro-trust-banner li');
  const proTrustData = [
    [c.proTrust1Title, c.proTrust1Desc],
    [c.proTrust2Title, c.proTrust2Desc],
    [c.proTrust3Title, c.proTrust3Desc],
  ];
  proTrustData.forEach(([title, desc], i) => {
    if (!proTrustItems[i]) return;
    setRichNodes(proTrustItems[i], () => makeStrongLead(title, desc), lang);
  });
}

function applyAgentPage(lang) {
  const c = SITE_PAGE_EN.agent;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  setText(document.getElementById('equipes-techniques'), c.techHeading, lang);
  setText(document.getElementById('copy'), c.copyBtn, lang);
  setText(document.querySelector('.agent-actions a[href="/llms.txt"]'), c.instructionsLink, lang);
  setText(document.getElementById('prompt-label'), c.promptSummary, lang);
  setText(document.querySelector('#ia-pharmacie .eyebrow'), c.aiEyebrow, lang);
  setText(document.getElementById('ia-pharmacie-title'), c.aiTitle, lang);
}

function applyConnexionPage(lang) {
  const c = SITE_PAGE_EN.connexion;
  const isRemote = document.body?.dataset?.remoteAuth === '1';
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), isRemote ? c.remoteTitle : c.title, lang);
  setText(document.getElementById('connexion-pending'), c.pending, lang);
  setText(document.getElementById('connexion-closed'), c.closed, lang);
  setText(document.querySelector('label[for="login-phone"]'), isRemote ? c.remoteEmailLabel : c.phoneLabel, lang);
  setText(document.querySelector('label[for="login-password"]'), c.passwordLabel, lang);
  setText(document.getElementById('login-submit'), c.submit, lang);
  setText(document.querySelector('#connexion-form .actions a[href^="/inscription"]'), c.register, lang);
  setText(document.getElementById('forgot-password-toggle'), c.forgot, lang);
  setText(document.getElementById('reset-vault-tableau-link'), c.resetTableauLink, lang);
  setText(document.getElementById('reset-request-cancel'), c.resetCancel, lang);
  setText(document.getElementById('remote-mfa-title'), c.mfaTitle, lang);
  setText(document.getElementById('remote-mfa-lead'), c.mfaLead, lang);
  setText(document.getElementById('remote-mfa-code-label'), c.mfaCodeLabel, lang);
  setText(document.getElementById('remote-mfa-trust-label'), c.mfaTrustLabel, lang);
  setText(document.getElementById('remote-mfa-submit'), c.mfaSubmit, lang);
  setText(document.getElementById('remote-mfa-resend'), c.mfaResend, lang);
  setText(document.getElementById('remote-mfa-back'), c.mfaBack, lang);
  setText(document.getElementById('remote-setup-title'), c.remoteSetupTitle, lang);
  setText(document.getElementById('remote-setup-hint'), c.remoteSetupHint, lang);
  setText(document.getElementById('remote-setup-alt'), c.remoteSetupAlt, lang);
}

function applyInscriptionPage(lang) {
  const c = SITE_PAGE_EN.inscription;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('register-title'), c.title, lang);
  setText(document.getElementById('register-pending'), c.pending, lang);
  setText(document.getElementById('register-closed'), c.closed, lang);
}

function applyTableauPage(lang) {
  const c = SITE_PAGE_EN.tableau;
  const byId = (id) => document.getElementById(id);
  const qs = (sel) => document.querySelector(sel);
  const gateMode = byId('vault-gate')?.dataset?.gateMode || 'local';
  const isLocalGate = gateMode === 'local';

  setDocTitle(c.pageTitle, lang);
  setText(qs('main h1'), c.title, lang);
  setText(byId('closed'), c.closed, lang);
  setText(qs('#signin-link a'), c.signIn, lang);
  for (const btn of document.querySelectorAll('.view-tabs .tab')) {
    const key = btn.dataset.panel;
    if (!key || !c.tabs[key]) continue;
    if (btn.querySelector('.tab-badge')) setLeadingTextNode(btn, c.tabs[key], lang);
    else setText(btn, c.tabs[key], lang);
  }

  for (const [id, val] of [
    ['toolbox-open', c.toolboxOpen],
    ['vault-lock', c.lock],
    ['signout', c.signOut],
    ['vault-sync-refresh', c.refreshBtn],
    ['vault-pick-dir', 'Open my pharmacy folder'],
    ['vault-reconnect-dir', 'Reopen my shared local folder'],
    ['vault-copy-brave-flag', 'Copy brave://flags/#file-system-access-api'],
    ['vault-gate-remote-link', 'Sign in remotely'],
    ['vault-gate-restore-open', 'Restore a backup (.psbackup.enc)'],
    ['vault-use-lan', 'Local pharmacy server (internal network)'],
    ['vault-gate-restore-preview', 'Verify backup'],
    ['vault-gate-restore-confirm', 'Restore and open dashboard'],
    ['vault-gate-restore-cancel', 'Cancel'],
    ['vault-create-submit', 'Create and open dashboard'],
    ['vault-recovery-copy', 'Copy key'],
    ['vault-recovery-print', 'Print recovery sheet'],
    ['vault-recovery-continue', 'Open dashboard'],
    ...(isLocalGate ? [['vault-unlock-submit', 'Open dashboard']] : []),
    ['vault-try-test-mode', 'Open in test mode (this browser only)'],
    ['vault-test-mode-switch', 'Connect my pharmacy folder'],
    ['vault-reminder-export', 'Back up now'],
    ['vault-reminder-settings', 'Configure backups'],
    ['vault-reminder-dismiss', 'Later'],
    ['incoming-toast-title', 'New request received'],
    ['incoming-toast-open', 'Open'],
    ['schedule-title', c.scheduleTitle],
    ['date-today', c.today],
    ['schedule-view-month', 'Month'],
    ['schedule-view-week', 'Week'],
    ['schedule-view-day', 'Day'],
    ['schedule-view-list', 'List'],
    ['schedule-quick-toggle', '+ New follow-up'],
    ['schedule-print-btn', 'Print'],
    ['qr-print-open', c.qrPrintOpen],
    ['schedule-claim-open', c.scanPatientQr],
    ['assisted-open', c.assistedOpen],
    ['quick-title', c.quickTitle],
    ['quick-urgent-toggle', 'Urgent'],
    ['quick-ai-fill-btn', c.quickAiBtn],
    ['quick-save', c.quickSaveBtn],
    ['cases-claim-open', '+ Add a consultation request'],
    ['case-urgent-toggle', 'Urgent'],
    ['case-refuse-btn', 'Decline'],
    ['section-patient-form-title', 'Patient form'],
    ['case-addenda-title', 'Dated addenda'],
    ['section-tech-intake-title', 'Data collection · Tech / PTA'],
    ['identity-alert', 'Identity to confirm (no address)'],
    ['tech-complements-summary', 'Data collection (to complete)'],
    ['collecte-tab-general', 'General data'],
    ['tech-biometrics-summary', 'Biometrics (Weight / Height)'],
    ['vital-add', 'Add'],
    ['save-case-note', 'Add'],
    ['tech-confirm-btn', 'Confirm Tech / PTA'],
    ['section-pharmacist-eval-title', 'Pharmacist intervention'],
    ['ai-panel-title', 'AI suggestion (pharmacist)'],
    ['ai-analyze-btn', 'Regenerate'],
    ['calc-scores-heading', 'Relevant clinical calculations'],
    ['eval-ai-generate-btn', 'Generate note + summary (AI)'],
    ['eval-tpl-replace', 'Replace'],
    ['eval-tpl-append', 'Append'],
    ['eval-tpl-cancel', 'Cancel'],
    ['pharmacist-dictate-btn', 'Dictate'],
    ['pharmacist-reanalyze-btn', 'Refresh AI'],
    ['pharm-capture-browse', 'Upload image'],
    ['intervention-ai-draft-btn', 'Refine summary (AI)'],
    ['copy-patient-summary-btn', 'Copy summary'],
    ['new-dossier-validate-btn', 'Validate without intervention'],
    ['intervention-save-btn', 'Save'],
    ['copy-local-btn', 'Copy note'],
    ['copy-ai-btn', 'Copy (anonymous)'],
    ['print-case-btn', 'Print'],
    ['export-case-pdf-btn', 'Save as PDF'],
    ['ai-preview-btn', 'De-identified preview'],
    ['email-summary-btn', 'Patient email'],
    ['ai-open-settings-btn', 'AI settings'],
    ['section-followups-title', 'Follow-up'],
    ['followup-ai-apply-btn', 'Schedule follow-up (AI)'],
    ['no-followup-btn', 'No follow-up'],
    ['case-complete-btn', 'Complete consultation'],
    ['case-fu-add', 'Schedule linked follow-up'],
    ['progress-title', 'Progress'],
    ['rail-toolbox-btn', 'Toolbox & references'],
    ['rail-scroll-top-btn', '↑ Top'],
    ['patients-panel-title', 'Patients'],
    ['patient-dossier-close', 'Close'],
    ['pharmacy-profile-title', 'Pharmacy information'],
    ['profile-save', 'Save information'],
    ['save-settings', 'Save preferences'],
    ['opening-hours-title', 'Pharmacy opening hours'],
    ['hours-save', 'Save opening hours'],
    ['settings-posters-title', 'Posters & QR code'],
    ['settings-qr-open', 'Pharmacy posters'],
    ['vault-kiosk-title', 'Tablet / kiosk mode'],
    ['kiosk-save', 'Save & generate pairing'],
    ['kiosk-rotate-token', 'Regenerate kiosk token'],
    ['kiosk-copy-link', 'Copy tablet link'],
    ['incoming-alerts-title', 'New request alerts'],
    ['alert-test-btn', 'Test alert'],
    ['settings-ai-title', 'Clinical artificial intelligence'],
    ['settings-header-sub', 'Pharmacy setup, opening hours, clinical AI, and local compliance'],
    ['ai-mode-cql-title', 'Sovereign Canadian AI (ZDR)'],
    ['ai-mode-cql-desc', 'CQL direct via Montreal proxy (ca-montreal-1)'],
    ['ai-mode-self-hosted-title', 'Self-hosted local server'],
    ['ai-mode-self-hosted-desc', 'Ollama / vLLM / llama.cpp from this browser'],
    ['ai-mode-disabled-title', 'External AI disabled'],
    ['ai-mode-disabled-desc', 'Local clinical protocols offline only'],
    ['ai-reasoning-hint', 'In Adaptive mode, routine tasks run quickly on Digby-Dart-1 while complex cases use deeper reasoning on CQL Canada (ZDR).'],
    ['ai-efvp-note-text', 'Law 25 / LRSSS compliance: Pharmasoins is open-source software provided AS-IS and is not certified under Law 25, LRSSS, or PST/TGV. Public mode accepts de-identified queries only; for real patient charts, configure your own BYOK keys to contract directly with Canada Quant Labs Inc. (BC, ZDR) or your chosen SMS gateway.'],
    ['ai-efvp-privacy-link', 'Privacy policy'],
    ['ai-efvp-art77-link', 'RPRP guide (BYOK)'],
    ['settings-byok-title', 'Direct pharmacy connection (BYOK — optional)'],
    ['settings-byok-subtitle', 'For real patient charts: your keys stay encrypted locally in your folder/browser and requests go straight to your provider — never through api.pharmasoins.ca.'],
    ['ai-step1-title', 'Choose your AI mode'],
    ['ai-step3-title', 'Clinical preferences'],
    ['settings-sharing-title', 'Pharmacy SMS & Email (zero intermediary)'],
    ['byok-email-title', 'Pharmacy email (zero server transit)'],
    ['byok-email-save-btn', 'Save email'],
    ['byok-email-preview-btn', 'Test in my mail client'],
    ['byok-sms-title', 'Patient SMS (manual PMS or multi-provider BYOK)'],
    ['byok-sms-save-btn', 'Save SMS gateway'],
    ['byok-sms-test-btn', 'Send test SMS'],
    ['byok-sms-open-qr-btn', 'Open Share / QR code'],
    ['profile-email-sharing-hint', 'Also used as your sender reference in Welcome & Sharing (never sent to Pharmasoins servers).'],
    ['public-mode-pii-banner-text', 'De-identified public reference mode: do not enter any name, RAMQ number, date of birth, or phone number. For real patient charts, configure your own BYOK keys in Settings.'],
    ['cql-503-banner-text', 'Sovereign CQL capacity temporarily unavailable — switched to local mode. Your notes remain intact.'],
    ['byok-clear-keys-btn', 'Clear local keys'],
    ['byok-export-btn', 'Export BYOK config (.pharmasoins)'],
    ['byok-import-btn', 'Import config (.pharmasoins)'],
    ['direct-link-zero-setup-title', 'Quick sharing with zero setup (zero server transit)'],
    ['direct-link-copy-pms-btn', 'Copy for PMS (Ubik / PrioRx / RxPro)'],
    ['direct-link-copy-sms-btn', 'Copy SMS'],
    ['direct-link-sms-uri', 'SMS app'],
    ['direct-link-copy-short-url-btn', 'Short link (QR at counter)'],
    ['direct-link-open-email-btn', 'Open my email'],
    ['direct-link-copy-email-btn', 'Copy email'],
    ['direct-link-mailto-btn', 'mailto:'],
    ['direct-link-copy-url-btn', 'Copy link'],
    ['ai-self-hosted-test-btn', 'Test local server'],
    ['ai-self-hosted-save', 'Save local server'],
    ['ai-test-btn', 'Test engine'],
    ['ai-save-btn', 'Save AI settings'],
    ['ai-reset-btn', 'Reset to default'],
    ['vault-storage-title', 'Shared folder & backups'],
    ['vault-sync-now', 'Sync now'],
    ['vault-compact-now', 'Compact snapshot'],
    ['vault-migrate-folder', 'Link another shared folder'],
    ['vault-backup-run-now', 'Back up now'],
    ['vault-quick-export', 'Download backup (.psbackup.enc)'],
    ['vault-cloud-pw-cta', 'Enable a password'],
    ['vault-backup-pick-dir', 'Choose backup folder'],
    ['vault-backup-reconnect-dir', 'Reauthorize folder'],
    ['vault-backup-clear-dir', 'Disconnect folder'],
    ['vault-checkpoint-now', 'Create checkpoint'],
    ['vault-export-backup', 'Download with separate passphrase'],
    ['vault-restore-preview', 'Verify backup'],
    ['vault-restore-confirm', 'Restore this backup'],
    ['vault-pw-change', 'Update password'],
    ['vault-pw-disable-btn', 'Remove password'],
    ['vault-remote-start', 'Send verification code'],
    ['vault-remote-confirm', 'Confirm and enable remote access'],
    ['vault-remote-sync-now', 'Sync with server'],
    ['vault-remote-rotate-token', 'Regenerate sync token'],
    ['vault-remote-disable', 'Disable remote access'],
    ['vault-import-title', 'Import from Réclamacie'],
    ['suivis-import-preview', 'Analyze file'],
    ['suivis-import-confirm', 'Import to schedule'],
    ['settings-stats-title', 'Pharmacy statistics'],
    ['claim-heading', c.claimHeading],
    ['claim-confirm', 'Add to my pharmacy'],
    ['claim-scan-btn', 'Scan with camera'],
    ['claim-scan-stop', 'Stop camera'],
    ['settings-qr-studio-title', 'Printable waiting-room QR code'],
    ['patient-qr-title', 'QR code — Patient form'],
    ['patient-qr-cancel', 'Close'],
    ['direct-link-send-title', 'Send direct link to patient'],
    ['assisted-modal-title', 'Assisted mode'],
    ['followup-edit-title', 'Edit follow-up'],
    ['followup-edit-save', 'Save'],
    ['followup-edit-complete', 'Mark completed'],
    ['followup-edit-cancel-fu', 'Cancel this follow-up'],
    ['followup-edit-close-btn', 'Close'],
    ['followup-act-title', 'Handle follow-up'],
    ['followup-act-soap-tpl', 'SOAP template'],
    ['followup-act-copy-erp', 'Copy note'],
    ['followup-act-complete', 'Save & complete'],
    ['followup-act-save', 'Save'],
    ['followup-act-postpone', 'Postpone +7 d'],
    ['followup-act-cancel', 'Cancel this follow-up'],
    ['followup-act-close-btn', 'Close'],
    ['ai-preview-dialog-title', 'De-identified preview'],
    ['ai-preview-copy-btn', 'Copy preview'],
    ['toolbox-modal-title', 'Clinical toolbox (Quebec)'],
  ]) {
    setText(byId(id), val, lang);
  }

  for (const [id, val] of [
    ['collecte-tab-vitals', 'Vital signs'],
    ['collecte-tab-labs', 'Labs'],
    ['rail-patient-link-btn', 'File & history'],
  ]) {
    setLeadingTextNode(byId(id), val, lang);
  }

  for (const [sel, val] of [
    ...(isLocalGate ? [
      ['#vault-gate-header .eyebrow', 'Pharmacy space · No web account'],
      ['#vault-gate-title', 'Open your pharmacy folder'],
      ['#vault-gate-header .vault-gate-lead', 'Select the shared folder on your pharmacy server to access consultations and follow-ups.'],
    ] : []),
    ['.vault-mode-card-primary .vault-mode-badge', 'Recommended'],
    ['.vault-mode-card-primary .vault-mode-card-head strong', 'Pharmacy workstations'],
    ['.vault-mode-card-primary .vault-mode-desc', 'Share and sync records in real time across workstations with no installation.'],
    ['#vault-reconnect-tip', 'Chrome / Edge / Brave tip: choose “Allow on every visit” when prompted so this workstation reopens directly.'],
    ['.vault-mode-card-secondary .vault-mode-card-head strong', 'Remote access & recovery'],
    ['.vault-mode-card-secondary .vault-mode-desc', 'Sign in remotely if your pharmacy enabled it, or restore a backup.'],
    ['#vault-create-form h3', 'Create pharmacy space'],
    ['#vault-create-form .hint', 'Type your pharmacy name or address to pre-fill name, phone, and address (all fields stay editable).'],
    ...(isLocalGate ? [
      ['#vault-unlock-form h3', 'Open dashboard'],
      ['#vault-unlock-hint', 'Enter the team password configured in Settings for this folder.'],
    ] : []),
    ['#vault-test-mode-details summary', 'Test mode only (no data saved on the pharmacy server)'],
    ['#vault-gate-restore-panel h3', 'Restore records from a backup (.psbackup.enc)'],
    ['#vault-recovery-panel h3', 'Recovery key (store securely)'],
    ['#cases-panel .cases-title-row h2', 'Consultations'],
    ['#section-patient-form .section-role-badge', 'Read-only'],
    ['#section-tech-intake .section-role-badge', 'Tech / PTA'],
    ['#section-pharmacist-eval .section-role-badge', 'Pharmacist'],
    ['#section-followups .section-role-badge', 'Follow-up'],
    ['#tech-ingest-block h5', 'Add data'],
    ['#ai-attention-box h6', 'Key points'],
    ['#ai-explainer-details summary span:first-child', 'AI reasoning'],
    ['#followup-ai-box .followup-ai-head strong', 'Recommended follow-up'],
    ['#case-fu-manual-details summary', 'Manual scheduling (date / interval)'],
    ['#patients-panel .patients-head-title p', 'Indexed directory of patient records and consultations.'],
    ['#patient-dossier-drawer h4', 'Consultations & follow-ups'],
    ['#patient-dossier-export-json', 'Export dossier (JSON — Law 25)'],
    ['#patient-dossier-print-access', 'Print patient access copy (PDF)'],
    ['#patient-dossier-new-rights-req', 'Log request (30 days)'],
    ['#vault-recovery-art77-print', 'Print s. 77 mandate (PDF)'],
    ['#vault-recovery-art77-export', 'Save proof (JSON)'],
    ['#history-panel h2', 'History'],
    ['#history-panel .dashboard-topbar p', 'All consultations and follow-ups for this pharmacy.'],
    ['#settings-panel .settings-header h2', 'Settings'],
    ['#pharmacy-profile-section .settings-card-eyebrow', 'Identification'],
    ['#settings-save-footer h3', 'Intake preferences'],
    ['#opening-hours-section .settings-card-eyebrow', 'Availability'],
    ['#opening-hours-section > p.muted', 'Automatically defines available time slots for appointments.'],
    ['#settings-posters-card .settings-card-eyebrow', 'Patient reception'],
    ['#settings-posters-card .settings-posters-copy p', 'Patients scan this QR code: their forms arrive automatically (end-to-end encrypted) on your dashboard, with an offline backup QR code.'],
    ['#vault-kiosk-section .settings-card-eyebrow', 'Counter & waiting room'],
    ['#vault-kiosk-section > p.muted', 'Lets patients complete the form at the counter with direct delivery or a dedicated QR code for your pharmacy.'],
    ['#incoming-alerts-section .settings-card-eyebrow', 'Workstation notifications'],
    ['#settings-ai-section .settings-card-eyebrow', 'Engine & privacy'],
    ['#ai-primary-card .ai-route-eyebrow', 'Primary engine (fast & adaptive)'],
    ['#ai-primary-details', 'Questions, drafting, and routine or complex clinical analysis · Montreal proxy (ca-montreal-1, DNS-Only) → CQL direct.api.cql.ca (British Columbia).'],
    ['#ai-deep-card .ai-route-eyebrow', 'Deep mode (on demand)'],
    ['#ai-deep-status-badge', 'Optional'],
    ['#ai-deep-details', 'Activated only when “Deep” reasoning effort is selected · ZDR, zero payload logging, no external web tools.'],
    ['#ai-art77-manage-btn', 'Accept or manage s. 77 mandate'],
    ['#ai-art77-print-shortcut', 'Print signed certificate'],
    ['#vault-storage-section .settings-card-eyebrow', 'Local storage'],
    ['.vault-subcard-sync h4', 'Sync & shared folder'],
    ['.vault-quick-export-card h4', 'Quick backup'],
    ['#vault-art77-mandate-details .settings-accordion-title', 'Written supplier mandate (s. 77 LRSSS / s. 18.3 Law 25)'],
    ['#vault-art77-mandate-details .settings-accordion-hint', 'One-click electronic acceptance and printable certificate for hosted services'],
    ['#vault-art77-accept-btn', 'Accept and sign electronically'],
    ['#vault-art77-print-btn', 'Print certificate (PDF)'],
    ['#vault-art77-export-json', 'Export proof (JSON)'],
    ['#vault-art77-revoke-btn', 'Revoke mandate'],
    ['#vault-adoption-checklist-box .vault-checklist-head strong', 'Pharmacy adoption checklist (Law 25 / LRSSS)'],
    ['#vault-rights-requests-details .settings-accordion-title', 'Access, portability & rectification requests (30 days)'],
    ['#vault-rights-requests-details .settings-accordion-hint', 'Structured register of patient rights requests (Law 25 / LRSSS — +30 d due date)'],
    ['#vault-rights-export-csv', 'Export requests (CSV)'],
    ['#vault-rights-export-json', 'Export requests (JSON)'],
    ['#vault-rights-add-btn', 'Log request (+30 d due date)'],
    ['#vault-retention-details .settings-accordion-title', 'Retention, legal hold & secure purge (OPQ >= 2 yrs)'],
    ['#vault-retention-details .settings-accordion-hint', 'Inactivity retention policy, deletion holds, and destruction certificate'],
    ['#vault-retention-save-btn', 'Save retention period'],
    ['#vault-retention-preview-btn', 'Preview eligible closed records (dry run)'],
    ['#vault-retention-cert-export', 'Export destruction certificate (JSON)'],
    ['#vault-retention-execute-btn', 'Permanently purge eligible closed records'],
    ['#vault-autobackup-details .settings-accordion-title', 'Automatic backups & checkpoints'],
    ['#vault-autobackup-details .settings-accordion-hint', 'Backup folder, frequency, retention, and reminder'],
    ['#vault-export-passphrase-details .settings-accordion-title', 'Export with separate passphrase'],
    ['#vault-export-passphrase-details .settings-accordion-hint', 'Protect a .psbackup.enc file with a dedicated password'],
    ['#vault-restore-details .settings-accordion-title', 'Restore a backup or checkpoint'],
    ['#vault-restore-details .settings-accordion-hint', 'A local checkpoint is created before each restore'],
    ['#vault-password-details .settings-accordion-title', 'Team password & auto-lock'],
    ['#vault-password-details .settings-accordion-hint', 'Opening password and inactivity timeout'],
    ['#vault-remote-details .settings-accordion-title', 'Remote access (email + password)'],
    ['#vault-remote-details .settings-accordion-hint', 'View and sync records outside the pharmacy (end-to-end encrypted)'],
    ['#vault-import-suivis-details .settings-accordion-title', 'Import clinical follow-ups (Réclamacie JSON / CSV)'],
    ['#vault-import-suivis-details .settings-accordion-hint', 'Encrypted local import — duplicates skipped automatically'],
    ['#vault-import-section .settings-card-eyebrow', 'Local migration'],
    ['#settings-stats-section .settings-card-eyebrow', 'Clinical activity'],
    ['#claim-dialog .dashboard-topbar h2', 'Add request'],
    ['#settings-qr-dialog .dashboard-topbar h2', 'Posters & QR code'],
  ]) {
    setText(qs(sel), val, lang);
  }

  for (const [forId, val] of [
    ['vault-reconnect-secret', 'Team password'],
    ['vault-create-name', 'Pharmacy name *'],
    ['vault-create-phone', 'Phone'],
    ['vault-create-address', 'Address'],
    ['vault-create-passphrase', 'Team password (12+ chars) *'],
    ['vault-create-confirm', 'Confirm password *'],
    ['vault-unlock-secret', 'Pharmacy password'],
    ['queue-search', c.searchLabel],
    ['filter-status', c.statusLabel],
    ['filter-approach', 'Approach'],
    ['filter-urgency', 'Priority / Type'],
    ['filter-professional', 'Professional'],
    ['filter-category', 'Category'],
    ['filter-sort', 'Sort by'],
    ['quick-patient-name', c.quickNameLabel],
    ['quick-phone', 'Phone'],
    ['quick-ai-note', c.quickAiLabel],
    ['quick-date', 'Date'],
    ['quick-time', 'Available time'],
    ['quick-notes', 'Note'],
    ['case-search', c.searchLabel],
    ['case-group', 'Filter'],
    ['case-urgency-filter', 'Priority'],
    ['case-sort', 'Sort by'],
    ['tech-weight', 'Weight (kg or lb)'],
    ['tech-height', 'Height (cm, ft/in, or in)'],
    ['vital-sbp', 'SBP (mmHg)'],
    ['vital-dbp', 'DBP (mmHg)'],
    ['vital-pulse', 'Pulse'],
    ['vital-glycemia', 'Glucose (mmol/L)'],
    ['lab-search', 'Search'],
    ['lab-date', 'Test date'],
    ['case-note-input', 'Results (DSQ, labs, vitals) or clinical note'],
    ['tech-initials', 'Tech / PTA initials'],
    ['eval-assessment', 'Clinical note'],
    ['pharmacist-clarification', 'Clinical details (DSQ, exam)'],
    ['intervention-patient-summary', 'Simplified patient summary'],
    ['eval-pharm-initials', 'Initials'],
    ['case-fu-date', 'First date'],
    ['case-fu-interval', 'Interval (days)'],
    ['case-fu-count', 'Follow-ups count'],
    ['case-fu-note', 'Note'],
    ['patients-search', c.searchLabel],
    ['patients-category-filter', 'Category'],
    ['history-search', c.searchLabel],
    ['profile-name', 'Pharmacy name *'],
    ['profile-applicant', 'Pharmacist / lead name'],
    ['profile-street', 'Street *'],
    ['profile-city', 'City *'],
    ['profile-province', 'Province *'],
    ['profile-postal', 'Postal code *'],
    ['profile-phone-input', 'Primary phone *'],
    ['profile-fax', 'Fax'],
    ['profile-email', 'Primary email'],
    ['hours-slot-minutes', 'Time slot window'],
    ['kiosk-transport', 'Tablet link mode'],
    ['kiosk-lan-url', 'Local server URL (LAN)'],
    ['ai-self-hosted-url', 'Base URL (OpenAI /v1 compatible)'],
    ['ai-self-hosted-model', 'Model name'],
    ['ai-self-hosted-key', 'Optional API key (session only)'],
    ['ai-reasoning-select', 'Reasoning effort'],
    ['ai-default-template-select', 'Default clinical note style'],
    ['vault-backup-schedule', 'Automatic frequency'],
    ['vault-backup-retention', 'Folder retention'],
    ['vault-backup-remind-days', 'External copy reminder'],
    ['vault-export-passphrase', 'Separate passphrase (12+ chars)'],
    ['vault-restore-file', 'Backup file'],
    ['vault-restore-passphrase', 'Password or PS-… key'],
    ['vault-restore-mode', 'Restore mode'],
    ['vault-idle-timeout', 'Auto-lock after inactivity'],
    ['vault-pw-current', 'Current password (or PS-… key)'],
    ['vault-pw-next', 'New password (12+ chars)'],
    ['vault-remote-email', 'Remote login email *'],
    ['vault-remote-password', 'Team password (12+ chars) *'],
    ['vault-remote-code', '6-digit verification code'],
    ['suivis-import-file', 'Réclamacie export file (.json or .csv)'],
    ['claim-ref', 'Request code or QR content'],
    ['claim-pin', 'Patient access code (offline QR)'],
  ]) {
    setText(qs(`label[for="${forId}"]`), val, lang);
  }

  for (const [id, val] of [
    ['vault-reconnect-secret', 'Password configured for this folder'],
    ['staff-date', 'YYYY-MM-DD'],
    ['queue-search', 'Patient, RAMQ, reason, Rx…'],
    ['quick-patient-name', c.quickNamePlaceholder],
    ['quick-ai-note', c.quickAiPlaceholder],
    ['quick-date', 'YYYY-MM-DD'],
    ['case-search', 'Name, reason, symptom, product, RAMQ…'],
    ['patients-search', 'Name, phone, RAMQ, PAT-… dossier'],
    ['ai-self-hosted-key', 'Optional — cleared on lock'],
    ['claim-ref', '64-char code, PSQ1:… or PSV1:…'],
  ]) {
    setPlaceholder(byId(id), val, lang);
  }

  for (const [id, val] of [
    ['filter-all-dates', c.allDatesLabel],
    ['callbacks', 'Accept callback requests'],
    ['kiosk-enabled', 'Enable tablet / kiosk mode'],
    ['kiosk-offline-only', 'Strict offline mode (no online encrypted relay — counter QR scan only)'],
    ['alert-sound-enabled', 'Play a subtle chime when a new request arrives'],
    ['alert-desktop-enabled', 'Desktop notification (even when Pharmasoins is in the background)'],
    ['ai-self-hosted-dpa-check', 'I confirm a Data Processing Agreement (DPA) and Law 25 EFVP cover this public HTTPS host.'],
    ['suivis-import-pending-only', 'Import pending follow-ups only (skip completed)'],
    ['vault-recovery-ack', 'I have noted or printed this recovery key.'],
    ['pharm-capture-confirm', 'I confirm patient identifiers (name, DOB, RAMQ, address, phone) were cropped or masked on these screenshots.'],
  ]) {
    setCheckLabelText(byId(id), val, lang);
  }

  setRichNodes(qs('#settings-terms')?.closest?.('label')?.querySelector('span'), () => {
    const link = makeLink('/conditions', 'participation terms');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return [document.createTextNode('I accept the '), link, document.createTextNode('.')];
  }, lang);

  setRichNodes(byId('vault-create-law25-notice'), () => {
    const lead = document.createElement('strong');
    lead.textContent = 'Before using with real patients (Law 25 / LRSSS):';
    const ext = (href, label) => Object.assign(makeLink(href, label), { target: '_blank', rel: 'noopener noreferrer' });
    return [
      lead,
      document.createTextNode(' review the '),
      ext('/contrat-art77.html', 'written supplier mandate (s. 77)'),
      document.createTextNode(', '),
      ext('https://github.com/pharmasoins/pharmasoins/blob/main/docs/adoption-loi25-pharmacie.md', 'Before using Pharmasoins'),
      document.createTextNode(', the '),
      ext('https://github.com/pharmasoins/pharmasoins/blob/main/docs/vendor-efvp-checklist.md', 'vendor EFVP inventory'),
      document.createTextNode(' and the '),
      ext('https://github.com/pharmasoins/pharmasoins/blob/main/docs/incident-response.md', 'incident response guide'),
      document.createTextNode('.'),
    ];
  }, lang);
  setRichNodes(byId('vault-create-art77-label'), () => {
    const ext = Object.assign(makeLink('/contrat-art77.html', 'written s. 77 LRSSS / s. 18.3 Law 25 mandate (v. 2026-12-23-v1)'), {
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    return [
      document.createTextNode('Accept now the '),
      ext,
      document.createTextNode(' for optional pharmasoins.ca hosted services (CQL Canada AI via Montreal proxy, SMS QR link, <= 24 h relay). Optional — you can also sign, print, or save it later in Settings (not needed if self-hosted).'),
    ];
  }, lang);
  setText(qs('label[for="vault-create-rprp-name"]'), 'Signing RPRP / pharmacist name and title *', lang);

  setSelectOptions(byId('filter-status'), c.filterStatus, lang);
  setSelectOptions(byId('filter-approach'), c.filterApproach, lang);
  setSelectOptions(byId('filter-urgency'), c.filterUrgency, lang);
  setSelectOptions(byId('filter-sort'), c.filterSort, lang);
  setSelectOptions(byId('case-group'), { open: 'Open', closed: 'Closed', all: 'All' }, lang);
  setSelectOptions(byId('case-urgency-filter'), { all: 'All', urgent: 'Urgent' }, lang);
  setSelectOptions(byId('case-sort'), { urgency: 'Urgency', recent: 'Most recent', oldest: 'Oldest' }, lang);
  setSelectOptions(byId('patients-category-filter'), {
    all: 'All',
    consultation: 'Consultation',
    voyage: 'Travel health',
    cou: 'EC',
    'nouveau-dossier': 'New file',
    vaccination: 'Vaccination',
  }, lang);
  setSelectOptions(byId('ai-reasoning-select'), {
    auto: 'Adaptive — Digby-Dart-1 (recommended: fast routine, deep complex)',
    low: 'Fast — Digby-Dart-1 (lowest latency)',
    high: 'Deep — DeepSeek-V4.1-Flash-1214 (extended clinical analysis)',
  }, lang);
  setSelectOptions(byId('vault-backup-schedule'), {
    off: 'Disabled (manual only)',
    'on-change': 'On every change (30 s)',
    hourly: 'Every hour',
    daily: 'Once per day (recommended)',
    'on-lock': 'When dashboard locks',
  }, lang);
  setSelectOptions(byId('vault-backup-retention'), {
    10: 'Last 10 backups',
    30: 'Last 30 backups',
    60: 'Last 60 backups',
    90: 'Last 90 backups',
  }, lang);
  setSelectOptions(byId('vault-backup-remind-days'), {
    0: 'No reminder',
    3: 'After 3 days',
    7: 'After 7 days',
    14: 'After 14 days',
    30: 'After 30 days',
  }, lang);
  setSelectOptions(byId('vault-restore-mode'), {
    replace: 'Replace current records (full restore)',
    merge: 'Merge with current records (lossless)',
  }, lang);
  setSelectOptions(byId('vault-idle-timeout'), {
    0: 'Disabled (entire session — default)',
    900000: '15 minutes (recommended on shared PC)',
    1800000: '30 minutes',
    3600000: '1 hour',
    14400000: '4 hours',
    43200000: '12 hours (full shift)',
  }, lang);

  for (const [lane, label] of Object.entries(c.priorityLanes)) {
    for (const pill of document.querySelectorAll(`.priority-legend-pill[data-priority-lane="${lane}"]`)) {
      setText(pill, label, lang);
    }
  }
  const weekdays = document.querySelectorAll('#month-calendar .month-weekdays span');
  c.weekdays.forEach((day, idx) => setText(weekdays[idx], day, lang));

  setAttr(byId('vault-sync-refresh'), 'title', c.refreshTitle, lang);
  setAttr(byId('date-prev'), 'aria-label', 'Previous day', lang);
  setAttr(byId('date-next'), 'aria-label', 'Next day', lang);
  setAttr(byId('staff-date'), 'aria-label', 'Selected date', lang);
  setAttr(byId('splitter'), 'aria-label', 'Resize New follow-up and calendar', lang);
  setAttr(byId('month-prev'), 'aria-label', 'Previous month', lang);
  setAttr(byId('month-next'), 'aria-label', 'Next month', lang);

  for (const btn of document.querySelectorAll('#settings-tabs [data-settings-tab]')) {
    const key = btn.dataset.settingsTab;
    if (key && c.settingsTabs[key]) setText(btn, c.settingsTabs[key], lang);
  }
  const statLabels = [
    'Open consultations',
    'Completed',
    'Urgent requests',
    'Scheduled follow-ups',
    'Average time',
    'Breakdown by category',
  ];
  document.querySelectorAll('#settings-pane-stats .stat-kpi-label').forEach((node, idx) => {
    setText(node, statLabels[idx], lang);
  });

  if (byId('vacc-btnStats')) {
    const vaccFocusBtn = byId('vacc-btnFocus');
    if (vaccFocusBtn) {
      const expanded = vaccFocusBtn.getAttribute('aria-pressed') === 'true';
      vaccFocusBtn.textContent = lang === 'en'
        ? (expanded ? 'Minimize' : 'Expand')
        : (expanded ? 'Réduire' : 'Agrandir');
      vaccFocusBtn.title = lang === 'en'
        ? (expanded ? 'Exit vaccination focus mode' : 'Expand vaccination workspace')
        : (expanded ? 'Réduire l’espace vaccination' : 'Agrandir l’espace vaccination');
    }
    for (const [sel, val] of [
      ['#vaccination-panel .vacc-subbar-title h2', 'Vaccination clinic'],
      ['#vaccination-panel .vacc-schedule-heading .eyebrow', 'APPOINTMENTS'],
      ['#vacc-btnStats', 'Statistics'],
      ['#vacc-btnSettings', 'Settings & backup'],
      ['#vacc-btnShortcutInterests', 'Waitlist'],
      ['#vacc-btnShortcutNew', '+ Appointment'],
      ['#vacc-btnShortcutTop', '↑ Top'],
      ['#vacc-btnNew', '+ New appointment'],
      ['#vacc-btnToday', 'Today'],
      ['#vacc-globalSearchTitle', 'All dates'],
      ['label[for="vacc-search"]', c.searchLabel],
    ]) {
      setText(qs(sel), val, lang);
    }
    setLeadingTextNode(byId('vacc-btnOpenInterests'), 'Waitlist', lang);
    setCheckLabelText(byId('vacc-searchAllDates'), c.allDatesLabel, lang);
    setPlaceholder(byId('vacc-search'), 'Name, phone or RAMQ', lang);
    for (const [selectId, labelText, opts] of [
      ['vacc-statusFilter', 'Status', { '': 'All statuses' }],
      ['vacc-vaccineFilter', 'Vaccine', { '': 'All vaccines', grippe: 'Flu', pneumonie: 'Pneumonia', zona: 'Shingles', zona_missing_second: 'Shingles (missing 2nd dose)', vrs: 'RSV · mRESVIA', other: 'Other' }],
      ['vacc-ageFilter', 'Age', { '': 'All' }],
    ]) {
      const selEl = byId(selectId);
      setText(selEl?.closest?.('label')?.querySelector('span'), labelText, lang);
      setSelectOptions(selEl, opts, lang);
    }
  }

  if (byId('tools-panel-title')) {
    setText(byId('tools-panel-title'), 'More tools', lang);
    setText(qs('#tools-panel .tools-header-bar p.muted'), 'Transfer form, clinical calculators, blister-pack calendar, and schedule — stored locally in your pharmacy folder.', lang);
    setText(byId('tools-open-toolbox-btn'), 'Toolbox & references', lang);
    for (const [id, val] of [
      ['tools-tab-transfer', 'Transfer form'],
      ['tools-tab-calculator', 'Clinical calculator'],
      ['tools-tab-dispill', 'Blister-pack calendar (Dispill)'],
      ['tools-tab-timesheet', 'Schedule'],
      ['tools-transfer-save-requester', 'Save local details'],
      ['tools-transfer-pharmacist-save', '+ Save'],
      ['tools-transfer-pharmacist-remove', 'Remove'],
      ['tools-transfer-reset', 'Reset'],
      ['tools-transfer-print', 'Print'],
      ['tools-timesheet-preset-new', '+ New preset'],
      ['tools-timesheet-preset-duplicate', 'Duplicate'],
      ['tools-timesheet-preset-delete', 'Delete'],
      ['tools-timesheet-save', 'Save to local folder'],
      ['tools-timesheet-skip', 'Continue to grid'],
      ['tools-timesheet-generate', 'Generate schedule (2 weeks)'],
      ['tools-timesheet-copy-w1', 'Copy Wk 1 → Wk 2'],
      ['tools-timesheet-save-shifts', 'Save default shifts'],
      ['tools-timesheet-clear-shifts', 'Clear shifts'],
      ['tools-timesheet-edit-config', 'Edit configuration'],
      ['tools-timesheet-print', 'Print'],
    ]) {
      setText(byId(id), val, lang);
    }
    setText(qs('label[for="tools-transfer-pharmacist-select"]'), 'Saved pharmacist', lang);
    setText(qs('label[for="tools-transfer-pharmacist"]'), 'Duty pharmacist', lang);
  }
}

function applyConditionsPage(lang) {
  const c = SITE_PAGE_EN.conditions;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('header nav a[href="/inscription"]'), c.navRegister, lang);
  const consultLink = document.querySelector('header nav a[href^="/formulaire"]');
  setText(consultLink, c.navConsult, lang);
  setAttr(consultLink, 'href', '/formulaire?lang=en', lang);
  setText(document.getElementById('terms-title'), c.title, lang);
}

function applyFaqPage(lang) {
  const c = SITE_PAGE_EN.faq;
  setDocTitle(c.pageTitle, lang);
  setAttr(document.querySelector('meta[name="description"]'), 'content', c.pageDescription, lang);
  setAttr(document.querySelector('[data-faq-nav]'), 'aria-label', c.navAria, lang);
  for (const node of document.querySelectorAll('[data-faq]')) {
    const key = node.dataset.faq;
    if (key && Object.hasOwn(c, key)) setText(node, c[key], lang);
  }
}

export function applySitePageLanguage(lang) {
  if (typeof document === 'undefined') return;
  const active = lang === 'en' ? 'en' : 'fr';
  applySharedChrome(active);
  if (document.body?.classList.contains('landing-page')) {
    applyLanding(active);
  } else if (document.body?.classList.contains('faq-page')) {
    applyFaqPage(active);
  } else if (document.body?.classList.contains('patient-page')) {
    applyPatientPage(active);
  } else if ((document.getElementById('open-workspace-link') || document.getElementById('register-link')) && (document.getElementById('apercu-tableau') || document.getElementById('espace'))) {
    applyProfessionnelPage(active);
  } else if (document.getElementById('equipes-techniques') && document.getElementById('ia-pharmacie')) {
    applyAgentPage(active);
  } else if (document.getElementById('connexion-form')) {
    applyConnexionPage(active);
  } else if (document.getElementById('register-form')) {
    applyInscriptionPage(active);
  } else if (document.body?.classList.contains('consultation-dashboard')) {
    applyTableauPage(active);
  } else if (document.getElementById('terms-title')) {
    applyConditionsPage(active);
  }
}

if (typeof document !== 'undefined') {
  if (typeof window !== 'undefined') {
    window.pharmasoinsRefreshSiteLang = () => applySitePageLanguage(window.pharmasoinsSiteLang?.get?.() || 'fr');
  }
  const initSiteLang = () => {
    const initial = window.pharmasoinsSiteLang?.get?.() || 'fr';
    if (initial === 'en') applySitePageLanguage('en');
  };
  window.addEventListener('pharmasoins:langchange', (event) => {
    applySitePageLanguage(event?.detail?.lang === 'en' ? 'en' : 'fr');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSiteLang);
  else initSiteLang();
}
