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
    navCareGuides: 'Care guides',
    navTech: 'Technical tools',
    navDocs: 'Documents',
    navFaq: 'FAQ',
    navDonate: 'Donate',
    footerAbout: 'About',
    footerPrivacy: 'Privacy',
    footerTerms: 'Terms',
    footerGithub: 'GitHub',
    footerFacebook: 'Facebook',
    footerDonate: 'Donate',
    footerFeedback: 'Feedback',
    footerRprpTitle: 'Privacy Officer (RPRP) — Pharmacist',
    footerRprpHub: 'Compliance hub',
    footerRprpLaw25: 'Law 25 — pharmacy adoption checklist',
    footerRprpEfvp: 'EFVP — vendor checklist',
    footerRprpIncident: 'Privacy incident & rights guide',
    compNavHub: 'Compliance hub',
    compNavLaw25: 'Law 25 adoption',
    compNavEfvp: 'EFVP & vendors',
    compNavIncidents: 'Incidents & rights',
    compNavArt77: 'No-intermediary (s. 77)',
    compNavTerms: 'Terms',
    compPrintBtn: 'Print / Save as PDF',
    compOwnerSheetBtn: 'Owner summary (1 page)',
    compPrivacyPolicyBtn: 'Privacy policy',
    compGithubSource: 'Markdown source (GitHub)',
    compTocTitle: 'On this page',
    a11yTextLarge: 'Increase text size',
    a11yTextNormal: 'Normal text size',
  },
  landing: {
    pageTitle: 'Pharmacy care, adapted to your needs | Pharmasoins',
    pageDescription: 'Pharmasoins is a free, open-source platform built in Quebec by a community pharmacist to simplify pharmacy consultations.',
    homeAria: 'Pharmasoins, home',
    navAria: 'Main navigation',
    heroPill: 'Prepare your visit without an account',
    heroTitleTop: 'Pharmacy care, ',
    heroTitleAccent: 'adapted to your needs.',
    heroLede: 'Explain your symptoms calmly on your phone before coming to the counter, then show your QR code to the pharmacist — a free, open-source Quebec platform in 8 languages.',
    entrancesAria: 'Choose your workspace',
    patientTag: 'Form',
    patientTitle: 'Patient',
    patientDesc: 'Skip explaining personal symptoms out loud in line. Answer a few simple questions in 2 minutes and get your QR code for the counter.',
    patientCta: 'Prepare my consultation',
    proTag: 'Dashboard',
    proTitle: 'Pharmacist',
    proDesc: 'Receive patient requests, document your consultations, chat with your team, plan the agenda, fill out your lab requisitions, and browse 67 Quebec protocols and 176 references in your shared local folder.',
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
    pl67Pro1: 'Structured requests, secure chat, team agenda, and a 176-reference toolbox together in your dashboard.',
    pl67Pro2: 'Records and history encrypted locally at the pharmacy, with easy backups and restore.',
    pl67Pro3: '67 Quebec clinical protocols, OPTiLAB lab requisitions, prescriber notices, and prescription transfers, with an optional AI assistant.',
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
    pillar4Desc: 'No patient health data on our servers: records and backups stay encrypted under your pharmacy’s control.',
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
    lede: 'Fill out the form in a few minutes on your phone. Then show your QR code at the counter.',
    ctaPrimary: 'Fill out the form',
    ctaRequests: 'My requests',
    safetyLead: 'Emergency: ',
    safetyMid: '. Non-urgent situation: Info-Santé ',
    safetyEnd: ', option 1.',
    step1: 'Fill out the form.',
    step1Desc: 'About 2 minutes, in your language. No account or password.',
    step2: 'Show your QR code at the pharmacy.',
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
    fine: 'Even if your pharmacy does not use Pharmasoins yet, show your QR code: they can read your request on site or open their free workspace.',
  },
  professionnel: {
    pageTitle: 'Pharmacy space | Pharmasoins',
    eyebrow: 'Pharmacist',
    title: 'Pharmacy space',
    lede: 'Receive consultation requests from your patients, document vaccinations, chat with your team, and manage follow-ups directly inside a shared folder on your pharmacy workstations.',
    openWorkspace: 'Create or open my pharmacy folder',
    demoMode: 'Demo mode',
    remoteSignIn: 'Remote sign-in',
    signIn: 'Unlock workspace',
    register: 'Create a pharmacy workspace',
    teamSpace: 'Team space',
    accessNote: 'Free, no account, no installation, and zero patient data on our servers.',
    trustChecks: [
      'Free',
      'No account',
      'No installation',
      'Local patient data',
      'Open source',
      'No commercial affiliation',
    ],
    step1Title: 'Start in 10 seconds',
    step1Desc: 'Create a new shared folder on your pharmacy server, then allow editing files in that folder.',
    ladderHeading: 'Start at your own pace',
    ownerSheetLink: 'Print 1-page owner summary',
    level1Tag: 'Level 1 — 2 minutes, $0, no agreement',
    level1Title: 'Ready right away, no external AI',
    level1Desc: 'Secure local folder, consultation request QR poster, 150+ reference clinical toolbox, follow-up, consultation and vaccination management, secure team chat, agenda, prescription transfer, prescriber notice, and lab requisition.',
    level2Tag: 'Level 2 — Optional, AI on real files',
    level2Title: 'Canadian AI account or local AI',
    level2Desc: 'Integrate AI into your pharmacist workspace with a CQL Canada account or connect offline local AI (Ollama, LM Studio). Add an SMS account or connect your email to send consultation links to your patients.',
    level2DescPrefix: 'Integrate AI into your pharmacist workspace with a ',
    level2DescLinkLabel: 'CQL Canada',
    level2DescSuffix: ' account or connect offline local AI (Ollama, LM Studio). Add an SMS account or connect your email to send consultation links to your patients.',
    techDetailsSummary: 'Technical details (RPRP / IT)',
    techDetailsPrefix: 'Local AES-256-GCM encryption in the browser (PBKDF2-SHA-256, 600,000 iterations), encrypted local backups, free GNU GPLv3 open-source software provided AS-IS, not certified by Santé Québec. In direct connection mode, requests go straight from the workstation to your provider (zero patient file transit through our servers). ',
    techDetailsLink: 'Read the RPRP & zero-intermediary guide',
    step2Title: 'Share the QR code',
    step2Desc: 'Print the poster and display it at the counter.',
    step3Title: 'Receive, document, and schedule',
    step3Prefix: 'Prepare your clinical interventions locally, securely, and efficiently (',
    step3LinkLabel: 'privacy',
    step3Suffix: ').',
    ramqNote: 'The pharmacist separately records clinical judgment, authorized activities to verify, coverage criteria, and administrative follow-up. Pharmasoins calculates no fees and transmits no claims to the Régie de l’assurance maladie du Québec (RAMQ).',
    ramqNoteLine1: 'The pharmacist separately records clinical judgment, authorized activities to verify, coverage criteria, and administrative follow-up.',
    ramqNoteLine2: 'Pharmasoins calculates no fees and transmits no claims to the Régie de l’assurance maladie du Québec (RAMQ).',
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
    shot2Lead: 'Six-step clinical file',
    shot2Rest: ' — Review structured patient answers and track case progress from intake to closure.',
    shot3Alt: 'Vaccination clinic panel with schedule, recorded lots, and daily appointments',
    shot3Lead: 'Vaccination & group tracking',
    shot3Rest: ' — Manage daily appointments, vaccine lots, and pre-immunization screening at a glance.',
    benefitsHeading: 'Why use Pharmasoins in your pharmacy?',
    b1Title: 'Toolbox',
    b1Desc: 'INESSS, OPQ, PIQ, and RAMQ references with instant search across a 150+ reference toolbox, including 67 Quebec clinical protocols.',
    b2Title: 'Secure chat and team agenda',
    b2Desc: 'Chat in a locally encrypted channel on your pharmacy server, plan the team agenda, and create tasks with direct links to files and follow-ups.',
    b3Title: 'Lab requisitions, prescriber notices, and transfers',
    b3Desc: 'Fill out OPTiLAB requisitions in 1 click by clinical condition or AI suggestion, print or fax prescriber notices, and manage prescription transfers.',
    b4Title: 'Optional AI assistant',
    b4Desc: 'AI assistant on the Pharmasoins clinical graph with CQL Canada (about $0.002 per consultation, no commercial affiliation with cql.ca) or offline local AI (Ollama, LM Studio).',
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
    commFacebookLabel: 'Follow on Facebook',
    commIssuesBtn: 'Suggest an improvement →',
    commEmailPrefix: 'Prefer email? Reach us at',
    commEmailSuffix: '(no patient data).',
    ctaTitle: 'Ready to start in 2 minutes?',
    ctaDesc: 'Free, no account or installer: create or open your shared folder on your pharmacy server.',
    proTrustTitle: 'Why create your pharmacy space?',
    proTrust1Title: 'Files stay on site:',
    proTrust1Desc: ' encrypted locally with your team password, never stored on Pharmasoins.ca.',
    proTrust2Title: 'Zero installation:',
    proTrust2Desc: ' runs directly in Chrome, Edge, or Brave with no web account.',
    proTrust3Title: 'Free and open:',
    proTrust3Desc: ' no subscription; your pharmacy AI or SMS account stays optional.',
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
      tools: 'Other tools',
      settings: 'Settings',
      chat: 'Chat',
      agenda: 'Agenda',
      assistant: 'AI Assistant',
      assistantShort: 'AI',
    },
    settingsTabs: {
      pharmacy: 'Pharmacy',
      hours: 'Schedule',
      accueil: 'Welcome & Sharing',
      ai: 'Clinical AI',
      storage: 'Folder & backups',
      users: 'Users',
      import: 'Import',
      stats: 'Statistics',
    },
    signOut: 'Sign out',
    switchUser: 'Switch user',
    toolboxOpen: 'Toolbox',
    lock: 'Lock',
    lockTitle: 'Lock workstation',
    refreshBtn: 'Refresh',
    tabsPrev: 'Previous tabs',
    tabsNext: 'Next tabs',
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
    a5: 'Open the Patient space or scan the QR code displayed at your pharmacy and fill out the form step by step on your phone or computer. With your pharmacy’s QR code, your request is encrypted directly in your browser for that pharmacy’s public key and delivered automatically to its dashboard (with a PSV1: backup QR code if disconnected or in strict offline mode). Without a target pharmacy, the form generates an offline encrypted QR code (PSQ1:) and its hybrid access code (2 words + 5 Base32 characters, valid 7 days) to present at the counter — that code is never drawn onto downloaded PNG images. On public pharmasoins.ca, hosted receipt email is disabled; on private self-hosted deployments, reminder emails strictly accept opaque server-relayed links (#case= or #r=), never offline encrypted QR payloads (#q= or #v=).',
    q6: 'My pharmacy does not use Pharmasoins yet — can I still show them my QR code?',
    a6: 'Yes. Even if your pharmacy does not yet have a Pharmasoins account, they can read your request right on screen by entering your hybrid access code, or create their shared local encrypted folder for free in a few minutes to track follow-ups.',
    q7: 'Do I need to create an account or remember a password?',
    a7: 'No. Patients never create an account or password. The form generates an encrypted QR code and a hybrid access code (2 words + 5 Base32 characters, valid 7 days) directly in your browser; that code is never drawn onto downloaded PNG images.',
    q8: 'Where are my answers and drafts stored?',
    a8: 'Your answers stay on your device first (a temporary RAMQ-free draft up to 7 days and your local receipt in “My requests”). When using a pharmacy’s waiting-room QR online, an envelope encrypted in your browser for that pharmacy’s public key passes temporarily through an ephemeral 24-hour zero-knowledge drop box and is deleted as soon as the pharmacy pulls it into its local folder. Zero plaintext clinical data or central patient database is kept on Pharmasoins servers. Demonstration mode writes nothing to browser storage.',
    hPharmacies: 'Pharmacists and pharmacy teams',
    q9: 'How can my pharmacy activate its dashboard and receive requests?',
    a9: 'Open the Pharmacy space and choose a secure shared folder on your pharmacy’s local network, encrypted with AES-256-GCM and a team password by default (no web account registration or installer needed). You can try Test mode first to explore safely. Once open, print your waiting-room QR poster or share a short message (copy-paste into your pharmacy software, or open a draft in your own email): completed forms arrive automatically encrypted on your dashboard, and you can also scan backup QR codes via “Scan patient QR” or enter a request in assisted mode.',
    q10: 'Do we need to install special software on Windows workstations at the pharmacy?',
    a10: 'No. Nothing needs to be installed: pharmacy workstations open the pharmacy’s shared folder directly in Chrome, Edge, or Brave (with File System Access enabled). If your pharmacy has enabled remote access, workstations can also connect remotely. Real patient records stay in the pharmacy’s shared folder, never in browser-only storage.',
    q11: 'How are Law 67 and OPQ, INESSS, and RAMQ sources handled?',
    a11: 'The worksheet separates the pharmacist’s clinical decision, authorized activities (including expanded scope under Law 67), coverage criteria, and claim status. Displayed reference excerpts are not automated clinical validation, and Pharmasoins never submits claims to RAMQ.',
    q12: 'Can I edit my pharmacy’s contact details and opening hours?',
    a12: 'Yes. In the Settings tab of the pharmacy dashboard, you can update your pharmacy’s contact details and opening hours (shown on posters and transfer forms), choose your preferred email client, and optionally connect your own Canadian AI or direct SMS account.',
    q12b: 'How do I easily back up and restore our pharmacy’s history?',
    a12b: 'Under Settings → Shared folder & backups, you can enable automatic backups to a folder of your choice (local drive, OneDrive, NAS, Google Drive) on your preferred schedule, or manually download a .psbackup.enc file. Restore lets you preview the encrypted file contents and then merge or replace records — including directly from the lock screen on a new computer.',
    q12c: 'Which clinical and team tools are included free in the dashboard?',
    a12c: 'The dashboard brings together free of charge 67 Quebec clinical protocols, a 176-reference clinical toolbox, secure team chat, the team agenda, OPTiLAB lab requisitions (filled in 1 click by clinical condition or AI suggestion, print or PDF), prescriber notices ready to fax or save as PDF, prescription transfers, the vaccination clinic, and patient follow-ups.',
    q12d: 'Is Pharmasoins affiliated with CQL Canada (cql.ca), and how much does the optional AI cost?',
    a12d: 'No. Pharmasoins has no commercial affiliation, partnership, sponsorship, or commission with CQL Canada (cql.ca / Canada Quant Labs Inc.). CQL is offered only as a very affordable sovereign Canadian provider (about $0.002 per consultation, pay-as-you-go; current rates and offers at https://cql.ca), with zero data retention, British Columbia hardware pinning, and a direct path for the Law 25 / LRSSS s. 77 agreement suited to real patient files. Offline local AI (Ollama, LM Studio) or working without external AI remains available at all times.',
    hVaccination: 'Vaccination and clinical follow-ups',
    q13: 'How is vaccination organized in the pharmacy dashboard?',
    a13: 'Vaccination has its own dedicated tab in the pharmacy dashboard alongside Schedule, Consultations, Patients, History, the team agenda, Other tools (OPTiLAB lab requisitions, prescriber notices, prescription transfers), secure chat, the optional AI assistant, and the 176-reference toolbox, keeping vaccination clearly separate from other clinical follow-ups.',
    q14: 'Do displayed coverage criteria guarantee reimbursement?',
    a14: 'No. Actual coverage for a service, vaccine, or prescription always depends on the pharmacist’s complete clinical review at the counter and verification with RAMQ or your private insurer.',
    hPrivacy: 'Privacy, security, and cookies',
    q15: 'How is my information protected under Quebec’s Law 25?',
    a15: 'Pharmasoins works local-first on your pharmacy workstations: records, follow-ups, and vaccinations stay encrypted in your own shared folder (or internal server), with no central patient database and no readable copy on our servers. The website and its technical endpoints (ephemeral encrypted relay, optional encrypted remote access, and MCP endpoint) are hosted directly in Montreal, Quebec (TLS 1.3, with no Cloudflare proxy). Browser voice dictation is disabled. For waiting-room QR intake, a temporary encrypted relay box (max 24 h, deleted upon pickup) delivers the request without Pharmasoins being able to read it, with an offline backup QR code. For clinical AI, two modes are available: (1) free public mode, strictly for de-identified questions (no names, RAMQ numbers, birth dates, or phone numbers — a client filter blocks identifiers before sending and Canadian processing saves nothing); and (2) your own direct account in Settings — CQL Canada (hosted in British Columbia, nothing saved, direct agreement with CQL) or a local AI on your computer (Ollama or LM Studio, 100% offline). Shared hosted SMS is disabled on pharmasoins.ca: use copy-paste, your own email client, or your own direct SMS service. Because CQL processing runs in British Columbia (outside Quebec), a Law 25 / LRSSS assessment and direct provider agreement apply for real patient files. AI remains a drafting aid only: no automated triage, no treatment plans, and no dosing calculators (emergency: 911 · Info-Santé: 811). Read our privacy policy for full technical details.',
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

function makeExtLink(href, label) {
  const a = makeLink(href, label);
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noopener noreferrer');
  return a;
}

function makeCode(text) {
  return Object.assign(document.createElement('code'), { textContent: text });
}

function makeStrong(text) {
  return Object.assign(document.createElement('strong'), { textContent: text });
}

function makeEm(text) {
  return Object.assign(document.createElement('em'), { textContent: text });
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
    ['header nav a[href="/patient"], header nav a[href="/patient.html"]', s.navPatient],
    ['header nav a[href="/professionnel"], header nav a[href="/professionnel.html"]', s.navPharmacist],
    ['header nav a[href="/documents"], header nav a[href="/documents.html"]', s.navDocs],
    ['header nav a[href="/faq"], header nav a[href="/faq.html"]', s.navFaq],
    ['header nav a[href="/don"], header nav a[href="/don.html"]', s.navDonate],
    ['header nav a[href^="/commentaires"]', s.footerFeedback],
    ['header nav a[href="/inscription"]', SITE_PAGE_EN.connexion.register],
    ['header nav a[href="/connexion"]', SITE_PAGE_EN.professionnel.signIn],
    ['footer a[href="/"]', s.navHome],
    ['footer a[href="/#a-propos"]', s.footerAbout],
    ['footer a[href="/documents"], footer a[href="/documents.html"]', s.navDocs],
    ['footer a[href="/faq"], footer a[href="/faq.html"]', s.navFaq],
    ['footer a[href="/documents#confidentialite"], footer a[href="/documents.html#confidentialite"]', s.footerPrivacy],
    ['footer a[href="#confidentialite"]', s.footerPrivacy],
    ['footer a[href="/conditions"], footer a[href="/conditions.html"]', s.footerTerms],
    ['footer a[href="/professionnel"], footer a[href="/professionnel.html"]', s.navPharmacist],
    ['footer a[href="https://github.com/pharmasoins/pharmasoins"]', s.footerGithub],
    ['footer a[href^="/don"]', s.footerDonate],
    ['footer a[href^="/commentaires"]', s.footerFeedback],
  ]) {
    for (const el of document.querySelectorAll(sel)) setText(el, val, lang);
  }
  for (const el of document.querySelectorAll('footer [data-i18n^="footerRprp"], [data-i18n^="comp"]')) {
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
  const accessStatusEl = document.getElementById('pharmacy-access-status');
  const trustSpans = document.querySelectorAll('#pharmacy-access-summary li span');
  if (trustSpans.length && Array.isArray(c.trustChecks)) {
    trustSpans.forEach((span, idx) => {
      if (c.trustChecks[idx]) setText(span, c.trustChecks[idx], lang);
    });
  }
  if (isRemoteSession) {
    if (document.getElementById('open-workspace-link')) document.getElementById('open-workspace-link').textContent = openLabel;
    if (document.getElementById('pro-cta-open-link')) document.getElementById('pro-cta-open-link').textContent = openLabel;
    if (accessStatusEl) {
      accessStatusEl.textContent = accessLabel;
      accessStatusEl.hidden = false;
    } else if (!trustSpans.length && document.getElementById('pharmacy-access-summary')) {
      document.getElementById('pharmacy-access-summary').textContent = accessLabel;
    }
  } else {
    setText(document.getElementById('open-workspace-link'), c.openWorkspace, lang);
    setText(document.getElementById('pro-cta-open-link'), c.openWorkspace, lang);
    if (!trustSpans.length) {
      setText(document.getElementById('pharmacy-access-summary'), c.accessNote, lang);
    }
  }
  setText(document.getElementById('pro-demo-mode-link'), c.demoMode, lang);
  setText(document.getElementById('pro-remote-signin-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pro-cta-remote-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pro-ladder-heading'), c.ladderHeading, lang);
  setText(document.getElementById('pro-owner-sheet-link'), c.ownerSheetLink, lang);
  setText(document.getElementById('pro-level-1-tag'), c.level1Tag, lang);
  setText(document.getElementById('pro-level-1-title'), c.level1Title, lang);
  setText(document.getElementById('pro-level-1-desc'), c.level1Desc, lang);
  setText(document.getElementById('pro-level-2-tag'), c.level2Tag, lang);
  setText(document.getElementById('pro-level-2-title'), c.level2Title, lang);
  setRichNodes(document.getElementById('pro-level-2-desc'), () => {
    const cqlLink = Object.assign(makeLink('https://cql.ca', c.level2DescLinkLabel), {
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    return [
      document.createTextNode(c.level2DescPrefix),
      cqlLink,
      document.createTextNode(c.level2DescSuffix),
    ];
  }, lang);
  setText(document.getElementById('pro-tech-details-summary'), c.techDetailsSummary, lang);
  setRichNodes(document.getElementById('pro-tech-details-body'), () => [
    document.createTextNode(c.techDetailsPrefix),
    makeLink('/contrat-art77', c.techDetailsLink),
    document.createTextNode('.'),
  ], lang);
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
      makeLink('/documents#confidentialite', c.step3LinkLabel),
      document.createTextNode(c.step3Suffix),
    ], lang);
  }
  const ramqNote = document.getElementById('espace-ramq-note');
  if (ramqNote) {
    setRichNodes(ramqNote, () => [
      Object.assign(document.createElement('span'), { textContent: c.ramqNoteLine1 }),
      document.createTextNode(' '),
      Object.assign(document.createElement('span'), { textContent: c.ramqNoteLine2 }),
    ], lang);
  }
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
  setText(document.getElementById('communaute-facebook-label'), c.commFacebookLabel, lang);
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
  setText(document.getElementById('connexion-trusted-device-text'), 'This browser is remembered (30 days) for a previous pharmacy. You can forget it to sign in to another pharmacy.', lang);
  setText(document.getElementById('connexion-forget-device-btn'), 'Forget this device & switch pharmacy', lang);
  setRichNodes(document.getElementById('connexion-local-tip'), () => {
    const strong = document.createElement('strong');
    strong.textContent = 'At the pharmacy:';
    const link = makeLink('/tableau', 'Dashboard');
    const em = document.createElement('em');
    em.textContent = 'Settings → Shared folder & backups';
    return [strong, document.createTextNode(' open your shared folder directly from the '), link, document.createTextNode(', with no web sign-in. This page is only for remote access (enabled under '), em, document.createTextNode(').')];
  }, lang);
  const setupSteps = document.querySelectorAll('#remote-setup-steps li');
  if (setupSteps[0]) {
    setRichNodes(setupSteps[0], () => [document.createTextNode('Open your pharmacy’s shared folder in '), makeLink('/tableau', 'Dashboard'), document.createTextNode(' on a pharmacy workstation.')], lang);
  }
  if (setupSteps[1]) {
    setRichNodes(setupSteps[1], () => {
      const strong = document.createElement('strong');
      strong.textContent = 'Settings → Shared folder & backups → Remote access';
      return [document.createTextNode('Go to '), strong, document.createTextNode('.')];
    }, lang);
  }
  setText(setupSteps[2], 'Enter your login email and confirm with the 6-digit code received (12+ character team password required).', lang);
  setText(document.getElementById('reset-request-title'), 'Reset password', lang);
  setText(document.getElementById('reset-vault-note'), 'If your records are saved on this workstation or in a local folder shared across pharmacy computers, unlock the dashboard with your recovery key (PS-…) only as a last resort if your password is forgotten.', lang);
  setText(document.querySelector('label[for="reset-identifier"]'), 'Phone number or email', lang);
  setText(document.getElementById('reset-request-submit'), 'Send link by email', lang);
  setText(document.getElementById('reset-confirm-title'), 'New password', lang);
  setText(document.querySelector('label[for="reset-new-password"]'), 'New password *', lang);
  setText(document.querySelector('label[for="reset-new-password-confirm"]'), 'Confirm new password *', lang);
  setText(document.getElementById('reset-confirm-submit'), 'Save new password', lang);
  setText(document.querySelector('#reset-confirm-form .hint'), 'At least 8 characters, including an uppercase letter, a number, and a symbol.', lang);
  setText(document.querySelector('#vault-test-mode-details summary'), 'Test mode only (no data saved on the pharmacy server)', lang);
  setRichNodes(document.querySelector('#vault-test-mode-details p'), () => {
    const strong = document.createElement('strong');
    strong.textContent = 'do not use this mode for real patient records';
    return [document.createTextNode('To explore the interface only — '), strong, document.createTextNode('. Test data stays temporarily in this browser and is NOT saved on your pharmacy server.')];
  }, lang);
}

function applyInscriptionPage(lang) {
  const c = SITE_PAGE_EN.inscription;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('register-title'), c.title, lang);
  setText(document.getElementById('register-pending'), c.pending, lang);
  setText(document.getElementById('register-closed'), c.closed, lang);
  setText(document.getElementById('register-verifying'), 'Processing…', lang);
  setText(document.querySelector('#register-no-account-banner h2'), 'Why create your pharmacy space?', lang);
  const noAcctItems = document.querySelectorAll('#register-no-account-banner li');
  if (noAcctItems[0]) setRichNodes(noAcctItems[0], () => makeStrongLead('Records stored in the pharmacy shared folder', ' — consultations and follow-ups stay with you, with no patient data on Pharmasoins.ca.'), lang);
  if (noAcctItems[1]) setRichNodes(noAcctItems[1], () => makeStrongLead('Ready in 10 seconds', ' — no web sign-up or mandatory password: simply choose your pharmacy shared folder.'), lang);
  if (noAcctItems[2]) setRichNodes(noAcctItems[2], () => makeStrongLead('100% free and open source', ' — no credit card, no subscription, GNU GPLv3 license.'), lang);
  setText(document.getElementById('register-direct-tableau'), 'Open my pharmacy folder', lang);
  setText(document.querySelector('#register-no-account-banner a[href="/professionnel"]'), 'View Pharmacy space', lang);
  setText(document.querySelector('#register-trust-banner h2'), 'How does your pharmacy space work?', lang);
  const trustItems = document.querySelectorAll('#register-trust-banner li');
  if (trustItems[0]) setRichNodes(trustItems[0], () => makeStrongLead('Local shared folder on pharmacy workstations', ' — consultations and follow-ups stay with you (on this computer or a shared network / OneDrive folder), encrypted with your password. No patient data is stored on Pharmasoins.ca.'), lang);
  if (trustItems[1]) setRichNodes(trustItems[1], () => makeStrongLead('Simple 3-step setup', ' — (1) create access below with your email and password, (2) save the recovery key shown next (last resort only), (3) sign in and link your local shared folder under Settings to use multiple workstations.'), lang);
  if (trustItems[2]) setRichNodes(trustItems[2], () => makeStrongLead('100% free and open source', ' — no credit card, no subscription, no data collected or resold (GNU GPLv3 license).'), lang);
  setText(document.querySelector('#register-form legend'), 'Pharmacy local shared folder', lang);
  setText(document.getElementById('register-fieldset-hint'), 'Fields marked * are required. You can complete contact details, opening hours, and link a shared folder in Settings.', lang);
  setText(document.querySelector('label[for="r-email"]'), 'Email *', lang);
  setText(document.querySelector('label[for="r-password"]'), 'Password *', lang);
  setText(document.getElementById('register-password-hint'), 'At least 8 characters, including an uppercase letter, a number, and a symbol.', lang);
  setText(document.querySelector('label[for="r-password-confirm"]'), 'Confirm password *', lang);
  setText(document.querySelector('label[for="r-name"]'), 'Pharmacy name', lang);
  setText(document.querySelector('label[for="r-address"]'), 'Address', lang);
  setText(document.querySelector('label[for="r-phone"]'), 'Phone', lang);
  setText(document.querySelector('label[for="r-fax"]'), 'Fax', lang);
  setPlaceholder(document.getElementById('r-name'), 'e.g. Community Pharmacy, Main St…', lang);
  setPlaceholder(document.getElementById('r-address'), 'Start typing the address or pharmacy name…', lang);
  setPlaceholder(document.getElementById('r-phone'), 'e.g. 514 555-0199', lang);
  setPlaceholder(document.getElementById('r-fax'), 'e.g. 514 555-0198', lang);
  setRichNodes(document.querySelector('#r-terms')?.closest('label')?.querySelector('span'), () => {
    const a = Object.assign(makeLink('/conditions', 'participation terms'), { target: '_blank', rel: 'noopener noreferrer' });
    return [document.createTextNode('I have read and accept the '), a, document.createTextNode(' and confirm I am authorized to register this pharmacy.')];
  }, lang);
  setText(document.getElementById('register-submit'), 'Create my account', lang);
  setText(document.getElementById('register-signin'), 'Already have an account — Sign in', lang);
  setText(document.getElementById('email-sent-title'), 'Check your email', lang);
  setText(document.getElementById('resend-confirm-email'), 'Resend email', lang);
  setText(document.getElementById('email-sent-signin'), 'Sign in', lang);
  setText(document.getElementById('success-title'), 'Your pharmacy is registered.', lang);
  setText(document.getElementById('register-recovery-copy'), 'Copy key', lang);
  setText(document.getElementById('register-open-dashboard'), 'Open dashboard', lang);
  setText(document.getElementById('register-dashboard-link'), 'Open dashboard', lang);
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

  const settingsTopBtn = document.querySelector('button[data-panel="settings"]');
  if (settingsTopBtn) {
    setAttr(settingsTopBtn, 'aria-label', c.tabs.settings, lang);
    setAttr(settingsTopBtn, 'title', c.tabs.settings, lang);
  }
  const chatUtilBtn = document.querySelector('button[data-panel="chat"]');
  if (chatUtilBtn) {
    setAttr(chatUtilBtn, 'aria-label', c.tabs.chat, lang);
    setAttr(chatUtilBtn, 'title', c.tabs.chat, lang);
  }
  const assistantUtilBtn = document.querySelector('button[data-panel="assistant"]');
  if (assistantUtilBtn) {
    setText(assistantUtilBtn.querySelector('.assistant-pill-label'), c.tabs.assistantShort, lang);
    setAttr(assistantUtilBtn, 'aria-label', c.tabs.assistant, lang);
    setAttr(assistantUtilBtn, 'title', c.tabs.assistant, lang);
  }
  const toolboxBtn = byId('toolbox-open');
  if (toolboxBtn) {
    setAttr(toolboxBtn, 'aria-label', c.toolboxOpen, lang);
    setAttr(toolboxBtn, 'title', c.toolboxOpen, lang);
  }
  const refreshBtn = byId('vault-sync-refresh');
  if (refreshBtn) {
    setAttr(refreshBtn, 'aria-label', c.refreshBtn, lang);
    setAttr(refreshBtn, 'title', c.refreshBtn, lang);
  }
  const tabsPrevBtn = byId('view-tabs-prev');
  if (tabsPrevBtn) {
    setAttr(tabsPrevBtn, 'aria-label', c.tabsPrev, lang);
    setAttr(tabsPrevBtn, 'title', c.tabsPrev, lang);
  }
  const tabsNextBtn = byId('view-tabs-next');
  if (tabsNextBtn) {
    setAttr(tabsNextBtn, 'aria-label', c.tabsNext, lang);
    setAttr(tabsNextBtn, 'title', c.tabsNext, lang);
  }
  const lockBtn = byId('vault-lock');
  if (lockBtn) {
    setText(lockBtn.querySelector('.lock-btn-label'), c.lock, lang);
    setAttr(lockBtn, 'aria-label', c.lockTitle, lang);
    setAttr(lockBtn, 'title', c.lockTitle, lang);
  }
  setAttr(byId('patient-dossier-copy-btn'), 'title', 'Copy the full patient summary to paste into the AI Assistant or elsewhere', lang);
  setAttr(byId('patient-dossier-save-btn'), 'title', 'Download the full patient summary as a text file (.txt)', lang);
  setAttr(byId('patient-dossier-print'), 'title', 'Print the patient access sheet', lang);
  setAttr(byId('patient-dossier-rights-actions'), 'aria-label', 'Patient record actions', lang);

  for (const [id, val] of [
    ['staff-menu-switch-user', c.switchUser],
    ['signout', c.signOut],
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
    ['vault-reminder-settings', 'Configure'],
    ['vault-reminder-dismiss', 'Later'],
    ['vault-reminder-never', 'Don’t show again'],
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
    ['ai-panel-title', 'AI summary'],
    ['ai-doc-badge', 'Drafting aid'],
    ['calc-scores-heading', 'Relevant clinical calculations'],
    ['eval-template-prefix', 'Template'],
    ['eval-ai-generate-btn', 'Note (AI)'],
    ['eval-tpl-replace', 'Replace'],
    ['eval-tpl-append', 'Append'],
    ['eval-tpl-cancel', 'Cancel'],
    ['pharmacist-dictate-btn', 'Dictate'],
    ['pharmacist-reanalyze-btn', 'Refresh AI'],
    ['pharm-capture-browse', 'Upload image'],
    ['intervention-ai-draft-btn', 'Refine (AI)'],
    ['copy-patient-summary-btn', 'Copy plain text'],
    ['case-patient-plan-btn', 'Patient plan PDF / Customize'],
    ['patient-plan-section-label', 'Patient Action Plan'],
    ['ai-ref-label', 'Clinical references'],
    ['ai-refs-toolbox-btn', 'Toolbox'],
    ['ai-references-empty', 'Relevant clinical references will appear here.'],
    ['claimability-detail-title', 'Billing criteria'],
    ['claimability-detail-conditions-heading', 'Criteria to verify at the counter'],
    ['claimability-detail-exclusions-heading', 'Exclusions and limits'],
    ['claimability-detail-ok', 'Close'],
    ['pharm-ai-judgment-disclaimer', 'AI is a documentation aid and does not replace the pharmacist’s professional judgment.'],
    ['case-more-actions-summary', 'More exports ▾'],
    ['intervention-lab-req-btn', 'Lab requisition'],
    ['intervention-doctor-notice-btn', 'Doctor notice'],
    ['case-ping-team-btn', 'Team'],
    ['followup-act-doctor-btn', 'Doctor notice'],
    ['followup-act-lab-btn', 'Lab requisition'],
    ['followup-act-plan-btn', 'Patient plan'],
    ['followup-act-ping-btn', 'Team'],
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
    ['patient-dossier-eyebrow', 'Patient record'],
    ['patient-dossier-copy-btn', 'Copy'],
    ['patient-dossier-save-btn', 'Save'],
    ['patient-dossier-print', 'Print'],
    ['patient-compliance-menu-summary', 'Law 25 compliance ▾'],
    ['patient-dossier-export-json', 'Export JSON (Law 25 portability)'],
    ['patient-dossier-export-json-note', 'Exports the full record as structured JSON for an access or portability request (Law 25 s. 27).'],
    ['patient-dossier-access-request', 'Log access request (30-day tracking)'],
    ['patient-dossier-access-request-note', 'Logs the request and tracks the 30-day legal deadline in the requests register.'],
    ['pharmacy-profile-title', 'Pharmacy information'],
    ['profile-save', 'Save information'],
    ['save-settings', 'Save preferences'],
    ['opening-hours-title', 'Pharmacy opening hours'],
    ['hours-save', 'Save opening hours'],
    ['settings-posters-title', 'Posters & QR code'],
    ['settings-qr-open', 'Pharmacy posters'],
    ['vault-kiosk-title', 'Tablet / kiosk mode (optional)'],
    ['kiosk-save', 'Save & generate pairing'],
    ['kiosk-rotate-token', 'Regenerate kiosk token'],
    ['kiosk-copy-link', 'Copy tablet link'],
    ['incoming-alerts-title', 'New request alerts'],
    ['alert-test-btn', 'Test alert'],
    ['settings-ai-title', 'Clinical artificial intelligence'],
    ['settings-header-sub', 'Pharmacy setup, opening hours, clinical AI, and local compliance'],
    ['hours-slot-label', 'Slots'],
    ['ai-mode-cql-title', 'AI hosted in Canada'],
    ['ai-mode-cql-desc', 'Free demo mode (no names) or your pharmacy CQL account'],
    ['ai-mode-self-hosted-title', 'AI on this computer / server'],
    ['ai-mode-self-hosted-desc', 'Ollama or LM Studio, 100% offline from this browser'],
    ['ai-mode-disabled-title', 'No external AI'],
    ['ai-mode-disabled-desc', 'Local clinical protocols offline only'],
    ['ai-reasoning-hint', 'In Adaptive mode, simple questions get a fast answer and complex cases receive deeper analysis in Canada, with nothing saved.'],
    ['ai-efvp-note-text', 'Compliance note (Law 25 / LRSSS): Pharmasoins is free open-source software provided without warranty and is not certified by Santé Québec. Demo mode accepts no identifying details; for real patient files, use your own account (CQL Canada or your chosen SMS service).'],
    ['ai-efvp-privacy-link', 'Privacy policy'],
    ['ai-efvp-art77-link', 'Compliance guide'],
    ['byok-cql-heading', 'Your pharmacy CQL account'],
    ['byok-cql-dpa-note', 'One email to privacy@cql.ca returns the ready-to-sign PDF (Page 5) directly from CQL.'],
    ['cql-helper-privacy-badge', 'This info stays in your browser and is never sent to Pharmasoins.'],
    ['cql-helper-legal-label', 'Pharmacy legal name'],
    ['cql-helper-address-label', 'Official address'],
    ['cql-helper-signatory-label', 'Authorized signatory'],
    ['cql-helper-rprp-label', 'Privacy officer (RPRP)'],
    ['cql-helper-account-email-label', 'CQL account email'],
    ['cql-owner-email-title', 'Email A: Owner approval'],
    ['cql-owner-copy-btn', 'Copy'],
    ['cql-owner-gmail-btn', 'Gmail'],
    ['cql-owner-mailto-btn', 'Local mail app'],
    ['cql-dpa-email-title', 'Email B: Request PDF from CQL'],
    ['byok-cql-copy-btn', 'Copy'],
    ['cql-dpa-gmail-btn', 'Gmail'],
    ['byok-cql-owner-sheet-link', 'Owner summary'],
    ['byok-cql-dpa-label', 'Direct agreement signed with CQL and archived in our EFVP binder.'],
    ['byok-cql-bc-pinning-link', 'Open BC pinning on CQL'],
    ['wiz-cql-bc-pinning-link', 'Open BC pinning'],
    ['byok-local-fetch-models-btn', 'Detect'],
    ['ai-step1-title', 'Choose your AI mode'],
    ['ai-step3-title', 'Clinical preferences'],
    ['settings-sharing-title', 'Pharmacy SMS & Email'],
    ['byok-email-title', 'Pharmacy email'],
    ['byok-email-save-btn', 'Save email'],
    ['byok-email-preview-btn', 'Test in my mail client'],
    ['byok-sms-title', 'Patient SMS'],
    ['byok-sms-save-btn', 'Save SMS service'],
    ['byok-sms-test-btn', 'Send test SMS'],
    ['byok-sms-open-qr-btn', 'Open Share / QR code'],
    ['profile-email-sharing-hint', 'Also used as your sender reference in Welcome & Sharing (never sent to Pharmasoins servers).'],
    ['public-mode-pii-banner-text', 'Demo mode: do not enter any name, RAMQ number, date of birth, or phone number.'],
    ['public-mode-setup-btn', 'Enable for real patients'],
    ['vault-remote-gate-switch', 'Switch pharmacy (forget this device)'],
    ['vault-remote-locked-switch', 'Switch pharmacy (forget this device)'],
    ['vault-remote-switch-pharmacy', 'Disconnect this device (switch pharmacy)'],
    ['production-setup-title', 'Switch to pharmacy mode (real patients) in 2 minutes'],
    ['production-wizard-open-btn', 'Launch setup →'],
    ['prod-bar-print-btn', 'PDF sheet'],
    ['production-wizard-eyebrow', 'Guided setup'],
    ['production-wizard-heading', 'Go-live setup assistant'],
    ['wizard-tab-label-1', 'Your pharmacy'],
    ['wizard-tab-label-2', 'Clinical AI'],
    ['wizard-tab-label-3', 'Email & SMS'],
    ['wizard-tab-label-4', 'Activate'],
    ['wizard-step1-title', 'Your pharmacy and local records'],
    ['wizard-step1-lead', 'Your records stay encrypted in your local folder. No consultation already entered will be lost.'],
    ['wiz-migrate-test-btn', 'Transfer to a pharmacy folder'],
    ['wiz-pharmacy-name-label', 'Pharmacy name'],
    ['wiz-pharmacy-save-btn', 'Save'],
    ['wizard-step2-title', 'Choose your AI for real patients'],
    ['wiz-svg-canada-sub', 'Zero retention'],
    ['wizard-ai-opt-off-title', 'No external AI'],
    ['wiz-ai-opt-off-pill', '1 click'],
    ['wizard-ai-opt-off-desc', 'Local protocols offline.'],
    ['wizard-ai-opt-cql-title', 'CQL Canada'],
    ['wizard-ai-opt-cql-desc', 'Direct Canadian account (agreement required).'],
    ['wizard-ai-opt-local-title', 'Local AI'],
    ['wizard-ai-opt-local-desc', 'On this computer (Ollama / LM Studio).'],
    ['wiz-cql-dpa-label', 'I have received and signed the direct agreement with CQL Canada.'],
    ['wiz-cql-key-label', 'CQL key'],
    ['wiz-cql-test-btn', 'Test'],
    ['wiz-cql-save-btn', 'Save'],
    ['wiz-local-url-label', 'Local address'],
    ['wiz-local-model-label', 'Model'],
    ['wiz-local-detect-btn', 'Detect'],
    ['wiz-local-test-btn', 'Test'],
    ['wiz-local-save-btn', 'Save'],
    ['wizard-step3-title', 'SMS & Email (optional)'],
    ['wizard-step3-lead', 'These options do not block activation. Edit them here or later.'],
    ['wiz-email-client-label', 'Email app'],
    ['wiz-email-sender-label', 'Address (optional)'],
    ['wiz-sms-provider-label', 'Method'],
    ['wiz-sms-none-hint', 'Copy & paste ready with no setup.'],
    ['wiz-sms-from-label', 'Number (optional)'],
    ['wiz-sms-save-btn', 'Save SMS'],
    ['wizard-step4-title', 'Ready to activate pharmacy mode'],
    ['wizard-step4-keepdata', 'Records you already entered are fully preserved.'],
    ['wizard-ready-vault', 'Local folder & pharmacy name'],
    ['wizard-ready-ai', 'AI mode suited for real patients'],
    ['wizard-ready-law', 'Local responsibility confirmed'],
    ['production-wizard-prev', '← Back'],
    ['production-wizard-next', 'Next →'],
    ['production-wizard-done', 'Done'],
    ['demo-reminder-title', 'Still in demo mode'],
    ['demo-reminder-text', 'Take 2 minutes to activate pharmacy mode before working with real patients.'],
    ['demo-reminder-open-btn', 'Launch setup'],
    ['demo-reminder-later-btn', 'Later'],
    ['demo-reminder-never-btn', 'Don’t remind again'],
    ['prod-cql-draft-email-btn', 'Send request to CQL'],
    ['prod-cql-copy-req-btn', 'Copy'],
    ['byok-cql-prefill-btn', 'Open in email app'],
    ['prod-step-law-title', 'Confirmation (Law 25 / LRSSS)'],
    ['prod-law-ack-text', 'I understand that Pharmasoins is free open-source software provided without warranty, not certified by Santé Québec, and that our pharmacy keeps its files locally and signs direct agreements with external providers.'],
    ['prod-guide-link', 'Compliance guide'],
    ['prod-privacy-link', 'Privacy policy'],
    ['prod-opt-email-title', 'Pharmacy email'],
    ['prod-opt-email-badge', 'Optional'],
    ['prod-opt-sms-title', 'Patient SMS'],
    ['prod-opt-sms-badge', 'Optional'],
    ['production-dpa-summary', 'Direct links to privacy agreements and templates to complete'],
    ['prod-dpa-cql-label', 'CQL Canada:'],
    ['prod-dpa-sms-label', 'SMS providers:'],
    ['prod-dpa-tpl-label', 'Pharmasoins templates:'],
    ['production-activate-btn', 'Activate pharmacy mode (real patients)'],
    ['production-deactivate-btn', 'Return to demo mode'],
    ['prod-print-pack-btn', 'Print go-live checklist (PDF)'],
    ['cql-503-banner-text', 'Canadian CQL capacity temporarily unavailable — switched to local mode. Your notes remain intact.'],
    ['byok-clear-keys-btn', 'Clear all local keys'],
    ['byok-export-btn', 'Export your settings (.pharmasoins)'],
    ['byok-import-btn', 'Import settings (.pharmasoins)'],
    ['direct-link-zero-setup-title', 'Quick sharing'],
    ['direct-link-zero-setup-badge', 'Ready'],
    ['direct-link-copy-pms-btn', 'Copy SMS'],
    ['direct-link-copy-sms-btn', 'Copy SMS text'],
    ['direct-link-sms-uri', 'SMS app'],
    ['direct-link-copy-short-url-btn', 'Short link'],
    ['direct-link-open-email-btn', 'Open my email'],
    ['direct-link-copy-email-btn', 'Copy email'],
    ['direct-link-mailto-btn', 'Email app'],
    ['direct-link-copy-url-btn', 'Copy link'],
    ['direct-link-more-summary', 'More options (Outlook, Gmail, SMS app)'],
    ['direct-link-open-settings-btn', 'Configure in Settings →'],
    ['ai-self-hosted-test-btn', 'Test local server'],
    ['ai-self-hosted-save', 'Save local server'],
    ['ai-test-btn', 'Test engine'],
    ['ai-save-btn', 'Save preferences'],
    ['ai-reset-btn', 'Reset to default'],
    ['vault-storage-title', 'Shared folder & backups'],
    ['vault-sync-now', 'Sync now'],
    ['vault-compact-now', 'Optimize folder'],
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
    ['direct-link-send-title', 'Automatic sending (SMS / Email)'],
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
    ['toolbox-modal-title', 'Clinical Toolbox'],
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
      ['#vault-gate-title', 'Create or open your pharmacy folder'],
      ['#vault-gate-header .vault-gate-lead', 'Create a new shared folder (or choose an existing folder) on your pharmacy server, then allow file editing: every workstation opening this folder stays automatically synced.'],
      ['#vault-gate-demo-btn', 'Demo mode (in this browser)'],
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
    ['#followup-ai-box .followup-ai-head strong', 'Recommended follow-up'],
    ['#case-fu-manual-details summary', 'Manual scheduling (date / interval)'],
    ['#patients-panel .patients-head-title p', 'Indexed directory of patient records and consultations.'],
    ['#patient-dossier-detail h4', 'Consultations & follow-ups'],
    ['#vault-recovery-art77-print', 'Print compliance attestation (PDF)'],
    ['#vault-recovery-art77-export', 'Save proof (JSON)'],
    ['#history-panel h2', 'History'],
    ['#history-panel .dashboard-topbar p', 'All consultations and follow-ups for this pharmacy.'],
    ['#settings-panel .settings-header h2', 'Settings'],
    ['#pharmacy-profile-section .settings-card-eyebrow', 'Identification'],
    ['#pharmacy-profile-intro', 'These details appear automatically on your QR posters, transfer forms, and email drafts.'],
    ['#settings-save-footer h3', 'Intake preferences'],
    ['#opening-hours-section .settings-card-eyebrow', 'Availability'],
    ['#settings-posters-card .settings-card-eyebrow', 'Patient reception'],
    ['#settings-posters-card .settings-posters-copy p', 'Patients scan this QR code: their forms are encrypted in their browser with your pharmacy key and arrive automatically on your dashboard, with an offline backup QR code.'],
    ['#vault-kiosk-details .settings-accordion-body > p.muted', 'Lets patients complete the form on a counter tablet with direct delivery or a dedicated QR code for your pharmacy.'],
    ['#incoming-alerts-section .settings-card-eyebrow', 'Workstation notifications'],
    ['#settings-ai-section .settings-card-eyebrow', 'Engine & privacy'],
    ['#ai-primary-card .ai-route-eyebrow', 'Primary engine (fast & adaptive)'],
    ['#ai-primary-details', 'Everyday questions, drafting, and clinical analysis · Processed in Canada, with nothing saved.'],
    ['#ai-deep-card .ai-route-eyebrow', 'Deep mode (on demand)'],
    ['#ai-deep-status-badge', 'Optional'],
    ['#ai-deep-details', 'Used only when you choose “Deep” mode · No text saved and no web search.'],
    ['#ai-engine-details > summary', 'Technical details and data protection'],
    ['#ai-art77-manage-btn', 'Record or manage attestation'],
    ['#ai-art77-print-shortcut', 'Print signed attestation'],
    ['#vault-storage-section .settings-card-eyebrow', 'Local storage'],
    ['.vault-subcard-sync h4', 'Sync & shared folder'],
    ['.vault-quick-export-card h4', 'Quick backup'],
    ['#production-dpa-details a[href="https://app.cql.ca"]', 'CQL portal'],
    ['#production-dpa-details a[href="https://cql.ca/privacy.html"]', 'Privacy'],
    ['#production-dpa-details a[href="https://cql.ca/terms.html"]', 'Terms'],
    ['#production-dpa-details a[href="https://www.pingram.io/privacy"]', 'Pingram Canada'],
    ['#production-dpa-details a[href="https://www.clicksend.com/ca/legal/privacy-policy/"]', 'ClickSend'],
    ['#production-dpa-details a[href="https://voip.ms/privacy-policy"]', 'VoIP.ms Canada'],
    ['#production-dpa-details a[href="https://telnyx.com/legal/data-processing-addendum"]', 'Telnyx agreement'],
    ['#production-dpa-details a[href="https://telnyx.com/data-privacy"]', 'Telnyx privacy'],
    ['#production-dpa-details a[href="https://telnyx.com/legal/technical-organizational-security-practices"]', 'Telnyx security'],
    ['#production-dpa-details a[href="/contrat-art77.html"]', 'Compliance guide'],
    ['#production-dpa-details a[href*="efvp-art106-art78-modele.md"]', 'Privacy assessment template'],
    ['#production-dpa-details a[href*="registre-pst-art107-modele.md"]', 'Internal register template'],
    ['#production-dpa-details a[href*="adoption-loi25-pharmacie.md"]', 'Quebec adoption sheet'],
    ['#vault-art77-mandate-details .settings-accordion-title', 'Governance guide (direct account & self-hosting)'],
    ['#vault-art77-mandate-details .settings-accordion-hint', 'Internal record and printable attestation — no s. 77 mandate signed with pharmasoins.ca'],
    ['#vault-art77-accept-btn', 'Record internal attestation'],
    ['#vault-art77-print-btn', 'Print attestation (PDF)'],
    ['#vault-art77-export-json', 'Export proof (JSON)'],
    ['#vault-art77-revoke-btn', 'Revoke attestation'],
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
    ['#vault-remote-details .settings-accordion-hint', 'View and sync records outside the pharmacy (encrypted in your browser)'],
    ['#vault-remote-crypto-hint', 'Browser-side encryption: your consultations stay encrypted with your pharmacy key before upload, and your password is never sent in plaintext to the server.'],
    ['#vault-remote-quick-summary', 'Off — enable in 1 minute to sign in from outside the pharmacy.'],
    ['#vault-audit-register-details .settings-accordion-title', 'Audit log & external communications register (LRSSS s. 265)'],
    ['#vault-audit-register-details .settings-accordion-hint', 'Complete, untruncated log of local record access and external disclosures'],
    ['#vault-import-suivis-details .settings-accordion-title', 'Import clinical follow-ups (Réclamacie)'],
    ['#vault-import-suivis-details .settings-accordion-hint', 'Encrypted local import — duplicates skipped automatically'],
    ['#vault-import-suivis-details p', 'Import your previous follow-up exports from Réclamacie (.json or .csv). Data is converted and protected locally on your pharmacy folder.'],
    ['#vault-import-section .settings-card-eyebrow', 'Local migration'],
    ['#settings-stats-section .settings-card-eyebrow', 'Clinical activity'],
    ['#case-filter-popover [data-case-group="open"]', 'Open'],
    ['#case-filter-popover [data-case-group="closed"]', 'Closed'],
    ['#case-filter-popover [data-case-group="all"]', 'All'],
    ['#case-filter-popover [data-case-urgency="all"]', 'All'],
    ['#case-filter-popover [data-case-urgency="urgent"]', 'Urgent'],
    ['#case-filter-popover [data-case-sort="urgency"]', 'Urgency'],
    ['#case-filter-popover [data-case-sort="recent"]', 'Newest'],
    ['#case-filter-popover [data-case-sort="oldest"]', 'Oldest'],
    ['#case-filter-reset-btn', 'Reset'],
    ['#case-filter-done-btn', 'Close'],
    ['#followup-edit-reopen', 'Reopen follow-up'],
    ['#followup-act-reopen', 'Reopen follow-up'],
    ['#followup-act-ai-soap-btn', 'Generate SOAP (AI)'],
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
    ['kiosk-lan-url', 'Internal network server address'],
    ['ai-self-hosted-url', 'Local server address'],
    ['ai-self-hosted-model', 'Model name'],
    ['ai-self-hosted-key', 'Optional access key (cleared on lock)'],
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
    ['case-search', 'Search…'],
    ['patients-search', 'Name, phone, RAMQ, PAT-… dossier'],
    ['history-search', 'Name, phone, RAMQ, reason…'],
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
    ['ai-self-hosted-dpa-check', 'I confirm a privacy agreement and Law 25 assessment cover this external server.'],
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
      ext('/contrat-art77.html', 'No-intermediary compliance guide (direct account & self-hosting)'),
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
    const ext = makeExtLink('/contrat-art77', 'Bilateral compliance agreement (Law 25 / LRSSS s. 77, v. 2026-12-29-v3)');
    const terms = makeExtLink('/conditions', 'Participation terms');
    return [
      document.createTextNode('Sign now the '),
      ext,
      document.createTextNode(' and the '),
      terms,
      document.createTextNode(' (Pharmacy + Pharmasoins). Optional — demo mode with fictional patients remains usable without signature; the signature will be requested before switching to pharmacy mode (real patients), enabling remote access, or connecting external AI / SMS.'),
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
    auto: 'Adaptive (recommended — fast routine, deep when complex)',
    low: 'Fast (lowest latency)',
    high: 'Deep (extended clinical analysis)',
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

  // Remaining EN translations for vault gate, banners, Settings tabs, Sharing/QR dialog, and Toolbox dialog.
  setRichNodes(qs('#vault-test-mode-details p'), () => [
    document.createTextNode('To explore the interface only — '),
    ...makeStrongLead('do not use this mode for real patient records', '. Test data stays temporarily in this browser and is NOT saved on your pharmacy server.'),
  ], lang);
  setRichNodes(byId('vault-gate-remote-setup-hint'), () => [
    document.createTextNode('To enable remote access, first open your local folder on a pharmacy workstation, then go to '),
    ...makeStrongLead('Settings → Shared folder & backups', '.'),
  ], lang);
  setText(qs('#vault-legacy-browser-notice p'), 'Previous data saved in this browser was detected. Choose your local shared folder to move it there.', lang);
  setText(qs('#vault-gate-restore-panel > p.muted'), 'Useful on a new computer or after replacing a workstation. Decrypt with the pharmacy password or recovery key (PS-…).', lang);
  setText(qs('#vault-gate-checkpoints-wrap > p strong'), 'Checkpoints found in this browser:', lang);
  setText(qs('label[for="vault-gate-restore-file"]'), 'Backup file (.psbackup.enc)', lang);
  setText(qs('label[for="vault-gate-restore-secret"]'), 'Password or recovery key (PS-…)', lang);
  setText(qs('label[for="vault-gate-restore-target"]'), 'Destination for restored records', lang);
  setText(qs('label[for="vault-gate-restore-newpass"]'), 'New password for this folder (12+ chars, optional)', lang);
  setSelectOptions(byId('vault-gate-restore-target'), {
    folder: 'Pharmacy shared folder (Chrome / Edge / Brave)',
    lan: 'Local pharmacy server (internal network)',
  }, lang);
  setText(qs('#vault-recovery-panel > p'), 'This key unlocks your records and backups if the pharmacy password is forgotten. It is shown only once.', lang);
  setText(qs('#vault-recovery-art77-box > p'), 'Compliance attestation saved: keep a copy for your pharmacy records (or print/export anytime in Settings).', lang);
  setText(qs('#vault-unlock-form .vault-recovery-disclosure summary'), 'Forgot password? Use your recovery key (PS-…)', lang);
  setText(qs('#vault-unlock-form .vault-recovery-disclosure p'), 'As a last resort, enter your recovery key (PS-…) above to unlock this folder or change the password in Settings.', lang);
  setRichNodes(qs('#vault-test-mode-banner p'), () => [
    ...makeStrongLead('Test mode only', ' — Data stays temporarily in this browser and is '),
    ...makeStrongLead('NOT', ' saved on your pharmacy server.'),
  ], lang);

  setSelectOptions(byId('filter-category'), {
    all: 'All',
    consultation: 'Consultation',
    'suivi-clinique': 'Clinical follow-up',
    voyage: 'Travel',
    cou: 'Emergency contraception',
    'nouveau-dossier': 'New file',
    vaccination: 'Vaccination',
    ajustement: 'Adjustment',
    labo: 'Laboratory',
  }, lang);

  // Settings: Accueil & Partage (pharmacy email + SMS options).
  setText(qs('#settings-sharing-card .settings-card-eyebrow'), 'Patient sending', lang);
  setText(byId('settings-sharing-sub'), 'Share the form link with your own email, your pharmacy software, or a direct SMS service linked to your account — zero patient data passes through pharmasoins.ca.', lang);
  setText(qs('#byok-email-card > p.hint'), 'Links open directly in your own email app (Outlook Web, Gmail, or computer email): Pharmasoins never sends or stores patient email addresses.', lang);
  const emailLabelSpans = document.querySelectorAll('#byok-email-card label.field > span');
  setText(emailLabelSpans[0], 'Pharmacy email', lang);
  setText(emailLabelSpans[1], 'Preferred email app for opening links', lang);
  setText(emailLabelSpans[2], 'Short signature (optional — no patient data)', lang);
  setSelectOptions(byId('byok-email-client'), {
    mailto: 'Computer email app (Outlook / Apple Mail)',
    outlook: 'Outlook on the Web (Microsoft 365)',
    gmail: 'Gmail',
    copy: 'Copy text only (any other email app)',
  }, lang);
  setText(qs('#byok-sms-card > p.hint'), 'Pick the simplest option for your team. No patient name, RAMQ number, diagnosis, or medication may be sent by SMS.', lang);
  const smsCardCopy = {
    none: ['Copy & paste', 'No setup', '1-click copy for your pharmacy software'],
    pingram: ['Pingram (Canada)', 'Recommended', 'Hosted in Montreal · 1 key, no phone number required'],
    clicksend: ['ClickSend', 'Simple', 'Pay-as-you-go · no monthly phone number'],
    voipms: ['VoIP.ms (Canada)', 'Canadian', 'Uses your existing 10-digit VoIP.ms number'],
    telnyx: ['Telnyx', 'Advanced', 'With your own dedicated Canadian number'],
    webhook: ['Local service', 'Local', 'Connect to your own server or internal computer'],
  };
  for (const [prov, [title, pill, desc]] of Object.entries(smsCardCopy)) {
    const card = qs(`#byok-sms-provider-grid [data-sms-provider="${prov}"]`);
    if (!card) continue;
    setText(card.querySelector('strong'), title, lang);
    setText(card.querySelector('.byok-provider-pill'), pill, lang);
    setText(card.querySelector('.muted'), desc, lang);
  }
  setRichNodes(qs('#byok-sms-none-box p'), () => [
    ...makeStrongLead('No setup required:', ' open '),
    Object.assign(document.createElement('em'), { textContent: 'Posters / Share' }),
    document.createTextNode(' and click '),
    ...makeStrongLead('Copy short message', ' to paste directly into your pharmacy software.'),
  ], lang);
  setText(qs('#byok-sms-webhook-url-wrap span'), 'Local service address', lang);
  setText(qs('#byok-sms-webhook-token-wrap span'), 'Password or token (optional)', lang);
  setText(byId('byok-sms-csp-hint'), 'For your security, only local services on this computer are allowed from pharmasoins.ca. A custom external server requires self-hosting the site.', lang);
  setText(qs('#byok-sms-generic-form .byok-test-sms-row label.field span'), 'Pharmacy test phone number (no patient data)', lang);
  setText(qs('#byok-telnyx-card .byok-subpanel-head strong'), 'Telnyx (dedicated Canadian number)', lang);
  setRichNodes(qs('#byok-telnyx-card .byok-legal-callout'), () => makeStrongLead('Privacy note:', ' direct agreement between your pharmacy and Telnyx. Select Canada for data location before sending and never include medical information in an SMS.'), lang);
  const telnyxSteps = document.querySelectorAll('#byok-telnyx-card .byok-guided-steps li');
  setText(telnyxSteps[0], 'Create your account at portal.telnyx.com and choose Canada as the data location.', lang);
  setText(telnyxSteps[1], 'Buy a Canadian phone number and create an access key in your account.', lang);
  setText(telnyxSteps[2], 'Paste the key and number below, then send a test SMS to the pharmacy.', lang);
  setText(qs('#byok-telnyx-enabled')?.closest('label')?.querySelector('span'), 'Enable direct SMS sending with our Telnyx account', lang);
  const telnyxFieldSpans = document.querySelectorAll('#byok-telnyx-card > .two-columns label.field > span');
  setText(telnyxFieldSpans[0], 'Telnyx access key', lang);
  setText(telnyxFieldSpans[1], 'Canadian sender number (e.g. +1 514 555-0199)', lang);
  setText(qs('#byok-telnyx-card .byok-advanced-details summary'), 'Advanced options and Telnyx privacy documents', lang);
  const telnyxAdvSpans = document.querySelectorAll('#byok-telnyx-card .byok-advanced-body label.field > span');
  setText(telnyxAdvSpans[0], 'Messaging profile ID (optional)', lang);
  setText(telnyxAdvSpans[1], 'Personal relay address (optional)', lang);
  setText(qs('#byok-telnyx-card .byok-test-sms-row label.field span'), 'Pharmacy test phone number (no patient data)', lang);
  setText(byId('byok-telnyx-test-btn'), 'Send test SMS', lang);
  setText(byId('byok-telnyx-save-btn'), 'Save Telnyx', lang);

  // Settings: IA clinique (CQL + Local AI + Offline + Transfer settings).
  setText(qs('#ai-engine-details summary'), 'How your data is protected', lang);
  setRichNodes(byId('byok-cql-dpa-title'), () => [Object.assign(document.createElement('strong'), { textContent: 'Step 1 — CQL & Agreement Helper (Law 25 / LRSSS)' })], lang);
  setRichNodes(byId('byok-cql-key-title'), () => [Object.assign(document.createElement('strong'), { textContent: 'Step 2 — Pharmacy CQL access key & Canada check' })], lang);
  setRichNodes(byId('wiz-test-migrate-note'), () => makeStrongLead('Test mode detected:', ' your current records will transfer automatically to your pharmacy folder with zero data loss.'), lang);
  setRichNodes(byId('wiz-ai-off-confirm'), () => makeStrongLead('Ready:', ' no external AI. Your local clinical protocols remain available offline.'), lang);
  setRichNodes(byId('wiz-cql-step1-title'), () => [Object.assign(document.createElement('strong'), { textContent: '1. Mandatory direct agreement (Law 25 / LRSSS)' })], lang);
  setRichNodes(byId('wiz-cql-step2-title'), () => [Object.assign(document.createElement('strong'), { textContent: '2. CQL access key' })], lang);
  setRichNodes(byId('ai-disabled-summary-text'), () => makeStrongLead('External AI disabled:', ' local clinical protocols and calculators run 100% offline on this computer, with nothing sent online.'), lang);
  setSelectOptions(byId('wiz-email-client'), {
    mailto: 'Computer email app',
    outlook: 'Outlook on the Web',
    gmail: 'Gmail',
    copy: 'Copy text',
  }, lang);
  setSelectOptions(byId('wiz-sms-provider'), {
    none: 'Copy & paste (no account)',
    pingram: 'Pingram (Canada)',
    clicksend: 'ClickSend',
    voipms: 'VoIP.ms (Canada)',
    telnyx: 'Telnyx',
  }, lang);
  setText(qs('#byok-cql-enabled')?.closest('label')?.querySelector('span'), 'Use the pharmacy CQL account for AI requests', lang);
  setText(qs('#byok-cql-key')?.closest('label')?.querySelector('span'), 'CQL access key (confidential — never sent to Pharmasoins)', lang);
  setText(byId('byok-cql-save-btn'), 'Save CQL key', lang);
  setText(byId('byok-cql-test-btn'), 'Verify Canada (BC) connection', lang);
  setText(qs('#byok-cql-card .byok-advanced-details summary'), 'Advanced technical options and CQL links', lang);
  setText(qs('#byok-cql-endpoint')?.closest('label')?.querySelector('span'), 'CQL server address', lang);
  setText(qs('#byok-cql-custom-endpoint-toggle')?.closest('label')?.querySelector('span'), 'Use another address (self-hosting)', lang);
  setText(qs('#byok-cql-salt')?.closest('label')?.querySelector('span'), 'Private pharmacy isolation tag', lang);
  setText(qs('#byok-cql-card .byok-inline-btn-wrap > span'), 'Separates your pharmacy temporary memory from others, with zero personal data.', lang);
  setText(byId('byok-cql-salt-regen'), 'Generate a new tag', lang);
  setSelectOptions(byId('ai-reasoning-select'), {
    auto: 'Adaptive (recommended — fast routine, deep when complex)',
    low: 'Fast (lowest latency)',
    high: 'Deep (extended clinical analysis)',
  }, lang);
  setSelectOptions(byId('ai-default-template-select'), {
    soap: 'SOAP (default — Subjective, Objective, Assessment, Plan)',
    soapier: 'SOAPIER (Subjective, Objective, Assessment, Plan, Intervention, Evaluation, Revision)',
    dap: 'DAP (Data, Assessment, Plan)',
    'plan-de-soins': 'Pharmaceutical care plan (PSP / OPQ)',
    'condition-mineure': 'Minor ailment (Bill 31 / Bill 67)',
    ajustement: 'Therapeutic adjustment',
  }, lang);
  setText(qs('#byok-transfer-details .settings-accordion-title'), 'Copy settings to another workstation (.pharmasoins) or clear keys', lang);
  setText(qs('#byok-transfer-details .ai-route-badge'), 'Advanced', lang);
  setText(qs('#byok-transfer-box > p.small'), 'To apply the same setup on multiple workstations: export your access settings (AI, SMS, and email) into a password-protected file (.pharmasoins).', lang);
  setText(byId('byok-export-confirm-btn'), 'Download .pharmasoins', lang);
  setText(byId('byok-export-cancel-btn'), 'Cancel', lang);
  setText(byId('byok-import-confirm-btn'), 'Unlock and import', lang);
  setText(byId('byok-import-cancel-btn'), 'Cancel', lang);
  const expPassSpans = document.querySelectorAll('#byok-export-panel label.field > span');
  setText(expPassSpans[0], 'File password (8+ characters)', lang);
  setText(expPassSpans[1], 'Confirm password', lang);
  setText(qs('#byok-import-panel label.field > span'), 'File password', lang);

  // Settings: Admin gate + Users tab + Dossier & sauvegardes.
  setText(byId('settings-admin-gate-title'), 'Administrator access required', lang);
  setText(byId('settings-admin-gate-text'), 'Pharmacy settings (pharmacy profile, AI keys, SMS, email, users, and backups) are reserved for administrator accounts.', lang);
  setText(byId('settings-admin-login-btn'), 'Sign in as administrator', lang);
  setText(byId('vault-users-title'), 'Users and roles', lang);
  setText(byId('vault-users-intro'), 'The first account created automatically receives Administrator privileges. Only administrators can change pharmacy settings and manage users.', lang);
  setText(byId('vault-staff-add-title'), 'Add a user', lang);
  setText(qs('#vault-staff-is-admin')?.closest('label')?.querySelector('span'), 'Administrator (Settings access)', lang);
  setText(qs('#vault-remote-quick-card h4'), 'Remote access', lang);
  setText(byId('vault-remote-jump-btn'), 'Configure remote access', lang);
  setRichNodes(qs('#vault-cloud-folder-warning p'), () => makeStrongLead('Synced folder without password:', ' this folder appears synced to cloud storage (OneDrive / Google Drive / Dropbox / iCloud). Enable a team password below to protect the folder.'), lang);
  setSelectOptions(byId('vault-backup-schedule'), {
    off: 'Disabled (manual only)',
    'on-change': 'On every change (30 s)',
    hourly: 'Every hour',
    daily: 'Once a day (recommended)',
    'on-lock': 'When locking the dashboard',
  }, lang);
  setSelectOptions(byId('vault-backup-retention'), {
    '10': 'Last 10 backups',
    '30': 'Last 30 backups',
    '60': 'Last 60 backups',
    '90': 'Last 90 backups',
  }, lang);
  setSelectOptions(byId('vault-backup-remind-days'), {
    '0': 'No reminder',
    '3': 'After 3 days',
    '7': 'After 7 days',
    '14': 'After 14 days',
    '30': 'After 30 days',
  }, lang);
  setSelectOptions(byId('vault-restore-mode'), {
    replace: 'Replace current records (full restore)',
    merge: 'Merge with current records (zero loss)',
  }, lang);
  setSelectOptions(byId('vault-idle-timeout'), {
    '0': 'Disabled (entire session — default)',
    '900000': '15 minutes (recommended on shared PCs)',
    '1800000': '30 minutes',
    '3600000': '1 hour',
    '14400000': '4 hours',
    '43200000': '12 hours (full shift)',
  }, lang);
  setText(qs('#vault-staff-name')?.closest('label')?.querySelector('span'), 'Full name *', lang);
  setText(qs('#vault-staff-role')?.closest('label')?.querySelector('span'), 'Role', lang);
  setText(qs('#vault-staff-initials')?.closest('label')?.querySelector('span'), 'Initials', lang);
  setText(qs('#vault-staff-license')?.closest('label')?.querySelector('span'), 'OPQ license # (optional)', lang);
  setText(qs('#vault-staff-pin')?.closest('label')?.querySelector('span'), 'Local PIN (4+ digits, optional)', lang);
  setText(byId('vault-staff-add-btn'), 'Add user', lang);
  setText(byId('vault-staff-switch-btn'), 'Switch active user', lang);
  setText(byId('vault-export-audit-csv'), 'Export audit (CSV)', lang);
  setText(byId('vault-export-audit-json'), 'Export audit (JSON)', lang);
  setText(byId('vault-export-comm-csv'), 'Export s. 265 register (CSV)', lang);
  setText(byId('vault-export-comm-json'), 'Export s. 265 register (JSON)', lang);
  setText(qs('#vault-comm-channel')?.closest('label')?.querySelector('span'), 'Communication channel', lang);
  setText(qs('#vault-comm-recipient')?.closest('label')?.querySelector('span'), 'Recipient *', lang);
  setText(qs('#vault-comm-basis')?.closest('label')?.querySelector('span'), 'Legal basis / consent', lang);
  setText(qs('#vault-comm-purpose')?.closest('label')?.querySelector('span'), 'Purpose / subject', lang);
  setText(byId('vault-comm-add-btn'), 'Record in register', lang);
  setText(qs('#vault-art77-rprp-name')?.closest('label')?.querySelector('span'), 'RPRP / signing pharmacist name *', lang);
  setText(qs('#vault-art77-rprp-title')?.closest('label')?.querySelector('span'), 'Title / role', lang);
  setText(qs('#vault-art77-rprp-email')?.closest('label')?.querySelector('span'), 'RPRP email (optional)', lang);
  setText(qs('#vault-art77-neq')?.closest('label')?.querySelector('span'), 'Pharmacy NEQ (10 digits, optional)', lang);
  setText(qs('#vault-art77-mandate-details .art77-scope-row legend'), 'Compliance architecture recorded by the pharmacy', lang);
  setText(qs('#vault-remote-connect-card strong'), 'Connect another device', lang);
  setText(byId('vault-remote-copy-link'), 'Copy /connexion link', lang);
  setText(byId('vault-remote-revoke-sessions'), 'Sign out all remote devices', lang);
  setSelectOptions(byId('vault-staff-role'), {
    pharmacist: 'Pharmacist',
    atp: 'Technician / ATP',
    intern: 'Intern / Trainee',
    resident: 'Resident',
    student: 'Student',
    admin: 'Administration',
  }, lang);
  setSelectOptions(byId('vault-comm-channel'), {
    'fax-transfer': 'Fax / pharmacy transfer',
    'patient-summary': 'Patient handout (print / link)',
    'prescriber-consult': 'Prescriber / clinic communication',
    'export-dossier': 'Manual file export',
    other: 'Other external communication',
  }, lang);
  setSelectOptions(byId('vault-rights-type'), {
    access: 'Right of access to file',
    portability: 'Portability (structured JSON)',
    rectification: 'Rectification / correction',
    deletion: 'Deletion / de-indexing',
  }, lang);
  setSelectOptions(byId('vault-retention-days'), {
    '30': '30 days (test / short-term)',
    '365': '1 year (365 days)',
    '730': '2 years — OPQ minimum (730 days)',
    '1825': '5 years (1,825 days)',
    '3650': '10 years (3,650 days)',
  }, lang);
  setText(qs('#vault-privacy-telemetry-details .settings-accordion-title'), 'Anonymous usage statistics (zero patient data)', lang);
  setText(qs('#vault-privacy-telemetry-details .settings-accordion-hint'), 'General counters with no personal details or pharmacy name', lang);
  setText(qs('#vault-usage-telemetry-opt-in')?.closest('label')?.querySelector('span'), 'Share only anonymous aggregate counters (files created, consultations resolved, follow-ups, and vaccinations)', lang);
  setText(byId('vault-usage-telemetry-note'), 'No patient data, names, IP addresses, or free text are ever sent. Automatically disabled when strict offline mode is on.', lang);

  // Share / QR dialog (#patient-qr-dialog) and Settings QR studio (#settings-qr-studio).
  setText(qs('#settings-qr-studio > p.muted'), 'Choose a format, check the preview, then print or download the poster.', lang);
  const studioTplCopy = {
    'poster-full': ['Full poster', '8.5 × 11 in · waiting room'],
    'counter-stand': ['Counter stand', '8.5 × 11 in folded · reception'],
    'bilingual-poster': ['Bilingual poster', '8.5 × 11 in · FR / EN'],
    label: ['Label', 'Compact format · Rx bag'],
    receipt: ['Receipt', '80 mm · thermal'],
  };
  for (const [key, [title, sub]] of Object.entries(studioTplCopy)) {
    const btn = qs(`#settings-qr-templates [data-settings-qr-template="${key}"]`);
    if (!btn) continue;
    setText(btn.querySelector('strong'), title, lang);
    setText(btn.querySelector('span'), sub, lang);
  }
  setText(qs('#patient-qr-dialog > p.muted'), 'Share the link or print the QR code to receive encrypted patient forms directly on your dashboard.', lang);
  setText(byId('patient-qr-open-studio'), 'Other poster formats (5)', lang);
  const qrFmtBtns = document.querySelectorAll('#qr-format-group .qr-format-btn');
  [['Standard paper', '8.5 × 11 in'], ['Pharmacy label', 'Compact format'], ['Rx receipt', '80 mm']].forEach(([t, s], i) => {
    if (!qrFmtBtns[i]) return;
    setText(qrFmtBtns[i].querySelector('strong'), t, lang);
    setText(qrFmtBtns[i].querySelector('span'), s, lang);
  });
  setText(qs('label[for="patient-qr-custom-name"]'), 'Name shown on poster (editable)', lang);
  setPlaceholder(byId('patient-qr-custom-name'), 'Your pharmacy name', lang);
  setText(byId('patient-qr-headline'), 'Scan to fill out the consultation form', lang);
  const qrSteps = document.querySelectorAll('#patient-qr-steps li');
  setText(qrSteps[0], 'Open your phone camera.', lang);
  setText(qrSteps[1], 'Scan this QR code to open the secure form.', lang);
  setText(qrSteps[2], 'Fill in your details: your request is encrypted in your browser for this pharmacy and sent automatically to its dashboard, with a backup QR code for the counter if needed.', lang);
  setText(byId('patient-qr-compact-note'), 'Scan with your phone to open the patient form.', lang);
  setText(qs('#patient-qr-sheet .qr-sheet-emergency'), 'Emergency: 911 · Info-Santé: 811, option 1', lang);
  setText(byId('direct-link-tab-sms'), 'SMS', lang);
  setText(byId('direct-link-tab-email'), 'Email', lang);
  setText(byId('direct-link-fallback-text'), 'No automatic sending service is configured for your pharmacy yet. Use Quick sharing above or connect your SMS provider.', lang);
  setLeadingTextNode(qs('#patient-qr-dialog .qr-direct-link-row'), 'Direct link:', lang);
  setText(byId('patient-qr-print'), 'Print', lang);
  setText(byId('patient-qr-download'), 'Download PNG', lang);
  setText(byId('patient-qr-copy'), 'Copy link', lang);

  // Toolbox dialog (#toolbox-dialog).
  setText(byId('toolbox-modal-title'), 'Clinical Toolbox', lang);
  setText(qs('#toolbox-dialog .toolbox-subtitle'), 'Official clinical references, calculators, and your pharmacy local bookmarks. External links open official sources directly.', lang);
  setText(qs('label[for="toolbox-search"]'), 'Search a protocol, drug, tool, or source', lang);
  setPlaceholder(byId('toolbox-search'), 'e.g. Paxlovid, interactions, QT, CrCl, shortage, pregnancy, strep…', lang);
  setText(qs('label[for="toolbox-authority-filter"]'), 'Source', lang);
  setText(qs('label[for="toolbox-access-filter"]'), 'Access', lang);
  setSelectOptions(byId('toolbox-access-filter'), {
    all: 'All',
    public: 'Open access',
    'free-account-required': 'Free / professional account',
  }, lang);
  setText(byId('toolbox-reset-filters'), 'Reset filters', lang);
  setText(byId('toolbox-jump-add'), '+ Add bookmark', lang);
  setText(qs('#toolbox-add-details summary'), 'Add a local bookmark to “Your references”', lang);
  setText(qs('label[for="toolbox-custom-title"]'), 'Title *', lang);
  setText(qs('label[for="toolbox-custom-authority"]'), 'Source / Organization *', lang);
  setText(qs('label[for="toolbox-custom-url"]'), 'HTTPS link *', lang);
  setText(qs('label[for="toolbox-custom-summary"]'), 'Short note', lang);
  setText(byId('toolbox-custom-add-btn'), 'Save to Your references', lang);
  setText(qs('label[for="toolbox-custom-file"]'), 'Upload a file (PDF, image, or text)', lang);
  setText(byId('toolbox-custom-upload-btn'), 'Upload to synced folder', lang);

  // Wizard & Staff selector dialog EN parity (P1-6).
  setText(byId('wiz-svg-canada-sub'), 'Zero retention', lang);
  setText(byId('wiz-ai-opt-off-pill'), '1 click', lang);
  setText(byId('prod-opt-email-badge'), 'Optional', lang);
  setText(byId('prod-opt-sms-badge'), 'Optional', lang);
  setText(byId('prod-law-ack-text'), 'I understand that Pharmasoins is free open-source software provided without warranty, not certified by Santé Québec, and that the pharmacy keeps its records locally and signs its own agreements directly with external providers.', lang);
  setText(byId('prod-guide-link'), 'Compliance guide', lang);
  setText(byId('prod-privacy-link'), 'Privacy policy', lang);
  setText(byId('production-dpa-summary'), 'Direct links to privacy agreements and templates to complete', lang);
  setText(byId('prod-dpa-cql-label'), 'CQL Canada:', lang);
  setText(byId('prod-dpa-sms-label'), 'SMS providers:', lang);
  setText(byId('prod-dpa-tpl-label'), 'Pharmasoins templates:', lang);
  setAttr(byId('prod-step-ai'), 'aria-label', 'AI choice', lang);
  setAttr(qs('#production-wizard-dialog [data-info-tip="why-local"]'), 'aria-label', 'Why does everything stay local?', lang);
  setAttr(qs('#production-wizard-dialog [data-info-tip="cql-what"]'), 'aria-label', 'What is CQL Canada?', lang);
  setAttr(qs('#production-wizard-dialog [data-info-tip="local-ai-what"]'), 'aria-label', 'What is local AI?', lang);
  setAttr(qs('#production-wizard-dialog [data-info-tip="law25-resp"]'), 'aria-label', 'Summary of legal responsibilities', lang);
  setAttr(byId('production-wizard-close'), 'aria-label', 'Close setup assistant', lang);

  setText(byId('vault-staff-dialog-title'), 'Active user identification', lang);
  setText(byId('vault-staff-dialog-subtitle'), 'Select your name or create a new profile before viewing or editing a patient record.', lang);
  setText(byId('vault-staff-create-toggle'), '+ Create a new user', lang);
  setText(qs('label[for="vault-staff-pin-input"]'), 'Personal PIN', lang);
  setPlaceholder(byId('vault-staff-pin-input'), 'Enter your PIN', lang);
  setAttr(byId('vault-staff-select-list'), 'aria-label', 'Team members', lang);
  const staffCreateSpans = document.querySelectorAll('#vault-staff-create-view label.field > span');
  setText(staffCreateSpans[0], 'Full name *', lang);
  setText(staffCreateSpans[1], 'Role', lang);
  setText(staffCreateSpans[2], 'Initials', lang);
  setText(staffCreateSpans[3], 'OPQ license # (optional)', lang);
  setText(staffCreateSpans[4], 'Personal PIN (4+ digits, optional)', lang);
  setText(staffCreateSpans[5], 'Confirm PIN', lang);
  setPlaceholder(byId('vault-staff-dialog-name'), 'e.g. Marie-Claude Tremblay', lang);
  setPlaceholder(byId('vault-staff-dialog-license'), 'e.g. 214567', lang);
  setPlaceholder(byId('vault-staff-dialog-new-pin'), 'Leave blank for no PIN', lang);
  setPlaceholder(byId('vault-staff-dialog-new-pin-confirm'), 'Re-enter PIN if set', lang);
  setSelectOptions(byId('vault-staff-dialog-role'), {
    pharmacist: 'Pharmacist',
    atp: 'Technician / ATP',
    intern: 'Intern / Trainee',
    resident: 'Resident',
    student: 'Student',
    admin: 'Administration',
  }, lang);
  setText(byId('vault-staff-dialog-lock'), 'Lock folder', lang);
  setText(byId('vault-staff-dialog-close'), 'Close', lang);
  setText(byId('vault-staff-create-back'), 'Back to list', lang);
  setText(byId('vault-staff-create-confirm'), 'Create and activate', lang);
  setText(byId('vault-staff-select-confirm'), 'Confirm user', lang);

  if (byId('tools-panel-title')) {
    setText(byId('tools-panel-title'), 'Other tools', lang);
    for (const [id, val] of [
      ['tools-tab-transfer', 'Transfer'],
      ['tools-tab-doctor', 'Doctor notice'],
      ['tools-tab-lab', 'Blood work'],
      ['tools-tab-dispill', 'Blister calendar (Dispill)'],
      ['tools-tab-timesheet', 'Team schedule'],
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

  if (isLocalGate) {
    const pickDirBtn = byId('vault-pick-dir');
    if (pickDirBtn) {
      const FR_DEFAULT = 'Créer ou choisir le dossier de ma pharmacie';
      const EN_DEFAULT = 'Create or choose my pharmacy folder';
      const currentLabel = pickDirBtn.textContent.trim();
      if (currentLabel === FR_DEFAULT || currentLabel === EN_DEFAULT) {
        setText(pickDirBtn, EN_DEFAULT, lang);
      }
    }
  }

  const cqlIndependenceLink = () => Object.assign(makeLink('https://cql.ca', 'cql.ca'), {
    target: '_blank',
    rel: 'noopener noreferrer',
  });
  setRichNodes(byId('compliance-sign-cql-independence'), () => [
    Object.assign(document.createElement('strong'), { textContent: 'Independence (CQL Canada):' }),
    document.createTextNode(' Pharmasoins has no commercial affiliation or commission with '),
    cqlIndependenceLink(),
    document.createTextNode('. CQL is offered only as an affordable Canadian provider (~$0.002/consultation), with zero data retention and a direct Law 25 / LRSSS agreement pathway suited to health records; you can use offline local AI (Ollama / LM Studio) or work without AI at any time.'),
  ], lang);
  setRichNodes(byId('vault-art77-cql-independence'), () => [
    Object.assign(document.createElement('strong'), { textContent: 'Independence (CQL Canada):' }),
    document.createTextNode(' no commercial affiliation or commission with '),
    cqlIndependenceLink(),
    document.createTextNode(' (~$0.002/consultation, zero data retention in Canada, direct Law 25 / LRSSS agreement; local AI or no-AI mode always available).'),
  ], lang);
  setRichNodes(byId('byok-cql-independence-note'), () => [
    document.createTextNode('Pharmasoins has no commercial affiliation or commission with '),
    cqlIndependenceLink(),
    document.createTextNode(' (suggested for its Canadian zero-retention hosting, direct Law 25 / LRSSS agreement, and cost of about $0.002/consultation).'),
  ], lang);
}

function applyDocumentsPage(lang) {
  setDocTitle('Documents | Pharmasoins', lang);
  setAttr(document.querySelector('meta[name="description"]'), 'content', 'Prepare your consultation, understand our references, and review Pharmasoins privacy rules.', lang);
  setText(document.querySelector('.comment-intro .eyebrow'), 'Documents', lang);
  setText(document.getElementById('title'), 'Prepare your consultation. Understand your references.', lang);
  setText(document.querySelector('.comment-intro .home-lede'), 'Pharmasoins helps patients prepare a consultation request in their browser and gives Quebec pharmacies a local encrypted dashboard with verifiable references. Free, open source, and no patient account required.', lang);
  setAttr(document.querySelector('.doc-cards'), 'aria-label', 'Choose a path', lang);
  const docCards = document.querySelectorAll('.doc-cards .doc-card');
  const cardData = [
    ['For patients', 'Fill out the form', 'No account needed. Your answers stay in your browser until the QR code is scanned at the counter.'],
    ['For pharmacists', 'Open the dashboard', 'No web account or cookies. Open your local shared folder, receive requests, and manage follow-ups locally.'],
    ['References & sources', 'View sources', 'Consulted sources, coverage, and clinical limits.'],
  ];
  cardData.forEach(([ey, title, desc], i) => {
    const c = docCards[i];
    if (!c) return;
    setText(c.querySelector('.eyebrow'), ey, lang);
    setText(c.querySelector('strong'), title, lang);
    const spans = c.querySelectorAll('span');
    if (spans[1]) setText(spans[1], desc, lang);
  });
  const formCard = document.querySelector('.doc-cards a[href^="/formulaire"]');
  setAttr(formCard, 'href', '/formulaire?lang=en', lang);

  const setSec = (id, ey, h2) => {
    const sec = document.getElementById(id);
    if (!sec) return;
    setText(sec.querySelector('.eyebrow'), ey, lang);
    setText(sec.querySelector('h2'), h2, lang);
  };
  setSec('pour-qui', 'Audiences', 'Who is this project for?');
  const pourQuiItems = document.querySelectorAll('#pour-qui li');
  if (pourQuiItems[0]) setRichNodes(pourQuiItems[0], () => makeStrongLead('Patients', ': prepare a structured request in one of 8 languages, with no account and no personal data uploaded to our servers.'), lang);
  if (pourQuiItems[1]) setRichNodes(pourQuiItems[1], () => makeStrongLead('Pharmacists & teams', ': receive these requests in French at the counter, keep all history and follow-ups encrypted locally, and consult sourced references.'), lang);
  if (pourQuiItems[2]) setRichNodes(pourQuiItems[2], () => makeStrongLead('Authorized AI tools', ': query the public read-only reference base using general non-identifying terms.'), lang);

  setSec('questions', 'Goals', 'What the platform organizes');
  const qItems = document.querySelectorAll('#questions li');
  if (qItems[0]) setRichNodes(qItems[0], () => makeStrongLead('Friction-free preparation with privacy', ': encrypted forms on the patient’s device (QR code and email link without clinical data) instead of a central database.'), lang);
  if (qItems[1]) setRichNodes(qItems[1], () => makeStrongLead('Full pharmacy control', ': each pharmacy stores its encrypted history on its browser, shared folder, or local server, with automatic backups and fast restore.'), lang);
  if (qItems[2]) setRichNodes(qItems[2], () => makeStrongLead('Quebec legal framework', ': references from Bills 31, 41, and 67 as well as the Quebec Immunization Protocol (PIQ), distinguishing historical texts from current rules.'), lang);
  if (qItems[3]) setRichNodes(qItems[3], () => makeStrongLead('Separating clinical judgment and billing', ': scope of practice, service date, eligibility, and RAMQ rules remain separate pharmacist decisions.'), lang);
  setText(document.querySelector('#questions .audience-body > p'), 'References remain partial. An absent result neither proves an act is permitted nor proves it is prohibited.', lang);

  setSec('fonctionnement', 'How it works', 'Sources verified before sharing');
  const fItems = document.querySelectorAll('#fonctionnement li');
  if (fItems[0]) setRichNodes(fItems[0], () => makeStrongLead('Private document collection. ', 'Official public documents (INESSS, OPQ, Health Canada, Quebec statutes) are indexed separately, never mixed with patient records.'), lang);
  if (fItems[1]) setRichNodes(fItems[1], () => makeStrongLead('Automated checks before publication. ', 'Structure, exact quotes, provenance, privacy, and duplicates are checked before any excerpt enters public memory. Uncertain content stays offline.'), lang);
  if (fItems[2]) setRichNodes(fItems[2], () => makeStrongLead('Clear read-only reference boundary. ', 'Public Pharmasoins reference summaries are compiled via automated multi-stage QA and require pharmacist verification at point of care. Any individual human review is separate and tied to the exact version.'), lang);
  if (fItems[3]) setRichNodes(fItems[3], () => makeStrongLead('Clinical review at the counter. ', 'Before any patient decision, the pharmacist verifies clinical applicability against official sources. Pharmasoins detects no billable acts and submits no RAMQ claims.'), lang);
  setText(document.querySelector('#fonctionnement .audience-body > p'), 'Direct clinical exchanges with a patient outside the preparatory form remain the responsibility of the pharmacy and its authorized systems.', lang);

  setSec('sources', 'References', 'Local references and their limits');
  const sH3 = document.querySelectorAll('#sources h3');
  setText(sH3[0], 'Selected excerpts & indexed public sources', lang);
  setText(sH3[1], 'Tracked regulatory targets', lang);
  setText(sH3[2], 'External reference resources only', lang);
  const sPs = document.querySelectorAll('#sources .audience-body > p');
  setText(sPs[0], 'Indexing covers only selected excerpts, not the complete publications of these organizations. Automated curation never replaces human verification or reading the current official document.', lang);
  setText(sPs[1], 'Linking to an external resource implies no affiliation, endorsement, or automatic reuse rights.', lang);
  const srcLists = document.querySelectorAll('#sources ul.sources');
  if (srcLists[0]) {
    const lis = srcLists[0].querySelectorAll('li');
    if (lis[0]) setRichNodes(lis[0], () => [Object.assign(makeLink('https://www.opq.org/', 'Ordre des pharmaciens du Québec (OPQ)'), { target: '_blank', rel: 'noopener noreferrer' }), document.createTextNode(' — selected public guide and standard excerpts accessible read-only via the reference tool.')], lang);
    if (lis[1]) setRichNodes(lis[1], () => [Object.assign(makeLink('https://www.inesss.qc.ca/', 'INESSS'), { target: '_blank', rel: 'noopener noreferrer' }), document.createTextNode(' — selected excerpts of national medical protocols and optimal-use guides under the organization’s reuse terms.')], lang);
  }
  if (srcLists[1]) {
    const lis = srcLists[1].querySelectorAll('li');
    if (lis[0]) setRichNodes(lis[0], () => [Object.assign(makeLink('https://msss.gouv.qc.ca/professionnels/vaccination/protocole-d-immunisation-du-quebec-piq', 'Protocole d’immunisation du Québec (PIQ)'), { target: '_blank', rel: 'noopener noreferrer' }), document.createTextNode(' — targeted references only; always consult the full MSSS PIQ before administering a vaccine.')], lang);
    if (lis[1]) setRichNodes(lis[1], () => [document.createTextNode('Bills 31, 41, and 67: '), makeLink('https://www.assnat.qc.ca/fr/travaux-parlementaires/projets-loi/projet-loi-31-42-1.html', 'Bill 31'), document.createTextNode(', '), makeLink('https://www.assnat.qc.ca/fr/travaux-parlementaires/projets-loi/projet-loi-41-39-2.html', 'Bill 41'), document.createTextNode(', and '), makeLink('https://www.assnat.qc.ca/fr/travaux-parlementaires/projets-loi/projet-loi-67-43-1.html', 'Bill 67'), document.createTextNode('. These links document parliamentary texts; consult the current '), makeLink('https://www.legisquebec.gouv.qc.ca/fr/document/lc/P-10', 'Pharmacy Act'), document.createTextNode(' on LégisQuébec.')], lang);
    if (lis[2]) setRichNodes(lis[2], () => [makeLink('https://www.ramq.gouv.qc.ca/fr/professionnels/pharmacien-pharmacienne/manuel-pharmaciens', 'RAMQ'), document.createTextNode(' — external reference for the pharmacists’ manual; always verify billing rules directly with RAMQ.')], lang);
  }
  if (srcLists[2]) {
    const lis = srcLists[2].querySelectorAll('li');
    setText(lis[0], 'Institut national de santé publique du Québec (INSPQ) — external resource, not integrated.', lang);
    if (lis[1]) setRichNodes(lis[1], () => [makeLink('https://www.apesquebec.org/', 'A.P.E.S.'), document.createTextNode(' — external resource, not integrated.')], lang);
    if (lis[2]) setRichNodes(lis[2], () => [makeLink('https://rushgq.org/', 'RUSHGQ'), document.createTextNode(' — external resource, not integrated.')], lang);
    setText(lis[3], 'Health Canada — public Drug Product Database (DIN/DPD under open license) and official safety alerts.', lang);
    if (lis[4]) setRichNodes(lis[4], () => [makeLink('https://pubmed.ncbi.nlm.nih.gov/', 'PubMed'), document.createTextNode(' — external scientific literature index; does not issue Quebec guidelines.')], lang);
  }

  setSec('collaboration', 'Collaboration', 'Free, collaborative, and open source');
  const colPs = document.querySelectorAll('#collaboration .audience-body p');
  setText(colPs[0], 'Patient tools, the pharmacy dashboard, and references are free. Project source code is published under the GNU GPLv3 license. That license covers the Pharmasoins software and does not automatically apply to third-party documents or excerpts, whose copyright and terms remain applicable.', lang);
  if (colPs[1]) setRichNodes(colPs[1], () => [document.createTextNode('Support is voluntary and strictly non-clinical: card contributions fund hosting, maintenance, and continuous software improvement only. Donations grant no clinical priority, do not influence references, and involve no patient data. See '), makeLink('/don.html', 'Donate'), document.createTextNode('.')], lang);

  setSec('confidentialite', 'Privacy & rights', 'How your data is protected');
  const privH3 = document.querySelectorAll('#confidentialite h3');
  [
    '1. Privacy Officer (RPRP) and contact',
    '2. Local-first architecture and zero central patient database',
    '3. Patient form data and QR encryption',
    '4. Patient browser storage and optional receipt email',
    '5. Pharmacy local shared folder and backups',
    '6. Pharmacy account and local access',
    '7. Incidents, technical providers, and hosting',
    '8. Cookies, local storage, and usage counters',
    '9. Your rights, Law 25, and legal scope',
    '10. AI assistance (technical minimization and safeguards)',
    '11. Compliance status and clinical notice',
    '12. Standalone form, pharmacy poster, and tablet modes',
    '13. Voluntary donations and open source',
  ].forEach((t, i) => setText(privH3[i], t, lang));
  const privPs = document.querySelectorAll('#confidentialite .audience-body > p');
  const privEnParagraphs = [
    () => [document.createTextNode('Pharmasoins is an independent, free, donation-supported project. The lead pharmacist acts as '), ...makeStrongLead('Privacy Officer (RPRP) — Pharmacist', '. For general or privacy inquiries: '), makeLink('mailto:confidentialite@pharmasoins.ca', 'confidentialite@pharmasoins.ca'), document.createTextNode('. Never email patient health information, personal data, or clinical attachments.')],
    () => [document.createTextNode('On pharmasoins.ca, no central patient database is enabled. In offline standalone mode, answers stay in your browser until the QR code is scanned at the counter. When scanning a pharmacy poster QR code (#mode=qr&patient=1), your browser encrypts the file locally for that pharmacy’s ECDH P-256 public key (AES-256-GCM) and posts only unreadable ciphertext into an ephemeral zero-knowledge queue (max 24 h), deleted as soon as the pharmacy dashboard retrieves it (unless strict offline QR-only mode or a local LAN server is enabled). Received records, follow-ups, and vaccinations remain solely in the pharmacy’s local encrypted shared folder.')],
    () => [document.createTextNode('Depending on fields filled in: name, phone or email, RAMQ health insurance number, date of birth, reason, and clinical answers. On completion, data is compressed and encrypted in your browser with AES-256-GCM (PSQ1: protected by your hybrid 2-word + 5-character Base32 access code, ~47 bits, PBKDF2 600,000 iterations, valid 7 days, or PSV1: sealed via ECDH P-256 + HKDF-SHA256 + AES-256-GCM to the chosen pharmacy’s public key, with offline backup QR). Neither the access code nor any secret appears in the QR URL or downloaded PNG images.')],
    () => [document.createTextNode('On your device, a temporary draft (ps_consultation_draft_v1) stores answers for up to 7 days without saving your RAMQ number or access code, and local receipts stay available (pharmasoins.handoffs.v1) until cleared. On public pharmasoins.ca, hosted receipt email (/api/email-receipt) is disabled by default (self-hosted private deployments with SELF_HOSTED_MODE=true only); when enabled on a private server for a relayed request (#case= or #r= link), it receives only the destination address, generic reference code, and opaque link — never offline QR payloads (#q=/#v=), access codes, or plaintext answers.')],
    () => [document.createTextNode('The pharmacy creates its shared folder locally with a team password (PBKDF2-SHA256, 600,000 iterations) and an offline recovery key (PS-…). Records, assessments, follow-ups, and vaccinations are encrypted with AES-256-GCM in the pharmacy’s chosen local storage (network/cloud shared folder such as OneDrive or NAS, or LAN server, with optional zero-knowledge remote mirror) and auto-lock after inactivity. Browser-only storage (IndexedDB) is for testing only and is unsuitable for real patient records. Pharmacies manage their own automatic or manual backups (.psbackup.enc) and restores.')],
    () => [document.createTextNode('Sign-up and sign-in on pharmasoins.ca create or unlock your pharmacy’s local encrypted shared folder: your passphrase and encryption keys never leave your workstation. The dashboard keeps contact details and opening hours locally to display schedules and generate waiting-room QR posters. No automated calls or texts are sent in local mode.')],
    () => [document.createTextNode('The static site and public services are hosted directly in Montreal, Quebec (ca-montreal-1, TLS 1.3) with no ad tracking or central clinical database. The ephemeral poster relay queue (max 24 h TTL, deleted on receipt) and optional zero-knowledge remote mirror (off by default) stored locally in Montreal hold only browser-encrypted ciphertext with zero decryption keys. On public pharmasoins.ca, shared hosted transactional email and SMS are disabled (SELF_HOSTED_MODE=false): pharmacies use zero-setup sharing (short message copied into pharmacy software or draft in their own email client), their own direct browser SMS account (receiving only the recipient phone, pharmacy name, and generic form URL — zero clinical details), or a self-hosted private server (SELF_HOSTED_MODE=true). Each pharmacy remains responsible for incidents involving its local records; infrastructure incidents are assessed and communicated promptly.')],
    () => [document.createTextNode('Pharmasoins uses no advertising cookies, third-party trackers, or commercial analytics, so no consent banner is shown. Only essential browser storage is kept (language, theme, RAMQ-free draft, local receipts, and encrypted pharmacy folder data — plus strictly necessary HttpOnly; Secure; SameSite=Strict session cookies when optional remote access or private self-hosted relay is used). Anonymous one-way-hashed aggregate usage counters without patient data or personal identifiers may run unless strict offline mode or opt-out in Settings is enabled. You can clear site data anytime in your browser.')],
    () => [document.createTextNode('Exercise access, rectification, or deletion rights directly in your browser (patient) or with the pharmacy holding your local record, or contact the Privacy Officer above regarding the public site, request an EFVP, or lodge a complaint with the Commission d’accès à l’information du Québec. Each pharmacy acts independently for its patient files. LRSSS applicability rests with the using healthcare organization; PIPEDA, HIPAA, or GDPR confer no automatic certification.')],
    () => [document.createTextNode('Optional AI assistance supports two drafting steps: preparing targeted questions from the patient form reason (scrubbed client-side before calling api.pharmasoins.ca/api/ai/questions), and translating or structuring general clinical points into French for the pharmacist. Browser voice dictation is disabled. Optional AI can also query the Pharmasoins clinical context graph and help with clinical documentation (SOAP notes, lab requisition suggestions, prescriber notices), while remaining strictly a drafting aid. Pharmasoins has no affiliation, partnership, or commission with CQL Canada (cql.ca), suggested only for its Canadian zero-data-retention infrastructure, its direct health data agreement pathway (DPA), and its low pay-as-you-go cost (~$0.002/consultation; current rates at cql.ca). Two technical minimization layers run before inference: (1) local identifier separation (name, RAMQ, DOB converted to a 5-year band, contact details, and address stay on-device); and (2) an outbound firewall filtering structured identifiers and heuristic names. Technical minimization is not legal anonymization under Law 25 or LRSSS: pharmacists must review free text before sending. In Mode 1 (public reference), a client-side PII filter blocks direct identifiers and inference runs via Montreal, QC (ca-montreal-1, api.pharmasoins.ca) to CQL Canada direct (direct.api.cql.ca/v1, British Columbia, Digby-Dart-1 / DeepSeek-V4.1-Flash-1214 — zero retention, zero content logging, no web tools, zero training). For real patient files (Mode 2 — direct connection), the pharmacy contracts directly with CQL Canada (privacy@cql.ca) and uses its own key directly from the browser to direct.api.cql.ca/v1 (asserting X-CQL-Serving-Region: CA-BC and X-CQL-Capacity-Class: cql-hardware), or runs a local model on its own computer (Ollama or LM Studio with OLLAMA_ORIGINS=https://pharmasoins.ca). Local clinical protocols remain usable offline. CQL processing in BC requires a documented Law 25 s. 17 / LRSSS s. 78 EFVP and direct CQL agreement before real-patient use. Screenshots are not automatically scrubbed (EXIF stripped client-side; vision disabled by default). AI is strictly a drafting aid — no automated triage, treatment plans, dosing calculations, or diagnoses. Emergency: 911 · Info-Santé: 811.')],
    () => [document.createTextNode('Pharmasoins is free open-source software (GNU GPLv3) provided “as is” without warranty. It does not claim Law 25, LRSSS, or Santé Québec PST/TGV certification, Quebec-only hosting, or immunity on compromised devices, and the volunteer maintainer is neither a clinical custodian nor an LRSSS s. 77 intermediary. TLS and encryption at rest do not replace workstation security. No real patient records are stored on pharmasoins.ca servers: only an ephemeral zero-knowledge relay drop box (deleted on receipt, max 24 h, optional) serves pharmacy posters, and active pharmacies keep records strictly in their own local folder. Built-in examples are synthetic, and the site gives no personalized clinical advice. Last updated: December 2026.')],
    () => [document.createTextNode('Scanning a pharmacy QR poster encrypts the request directly to that pharmacy’s ECDH P-256 public key and delivers it via the ephemeral zero-knowledge box (deleted upon pickup, with offline PSV1: backup QR). Standalone mode without a target pharmacy (PSQ1:) stays encrypted offline with its hybrid 2-word + 5-character Base32 access code, or uses local kiosk mode (shared folder or LAN server). No readable plaintext copy transits pharmasoins.ca.')],
    () => [document.createTextNode('The '), makeLink('/don.html', 'Donate'), document.createTextNode(' page redirects to Stripe Hosted Checkout without loading advertising or third-party Stripe scripts on this site. Voluntary payments are never linked to patient files or clinical accounts.')],
  ];
  privEnParagraphs.forEach((builder, i) => {
    if (privPs[i]) setRichNodes(privPs[i], builder, lang);
  });
  const privLinks = document.querySelectorAll('#confidentialite ul.sources li');
  [
    ['/conformite', 'Compliance hub (overview, responsibility matrix & 4-step pathway)'],
    ['/conformite-loi25', 'Law 25 / LRSSS pharmacy adoption checklist (printable)'],
    ['/conformite-efvp', 'Vendor & EFVP checklist (outside-Quebec analysis)'],
    ['/conformite-incidents', 'Privacy incident response & 30-day rights guide'],
    ['/contrat-art77', 'Bilateral compliance agreement (s. 77 LRSSS / Law 25 / LCCJTI) and direct provider contracts'],
    ['/fiche-proprietaire', '1-page pharmacy owner summary (printable)'],
  ].forEach(([href, label], i) => {
    if (privLinks[i]) setRichNodes(privLinks[i], () => [makeLink(href, label)], lang);
  });
  const docFooterPrivacy = document.querySelector('footer a[href="#confidentialite"]');
  setText(docFooterPrivacy, 'Privacy & rights', lang);
  setText(document.querySelector('footer a[href="/professionnel.html"]'), 'Pharmacy space', lang);
}

function applyConditionsPage(lang) {
  const c = SITE_PAGE_EN.conditions;
  const s = SITE_PAGE_EN.shared;
  setDocTitle(c.pageTitle, lang);
  for (const el of document.querySelectorAll('.compliance-subnav [data-i18n], .compliance-actions [data-i18n], .compliance-toc [data-i18n]')) {
    const key = el.dataset.i18n;
    if (key && Object.hasOwn(s, key)) setText(el, s[key], lang);
  }
  setText(document.getElementById('terms-title'), c.title, lang);
  setText(document.querySelector('.compliance-lede'), 'Transparent framework for Quebec community pharmacies: technical nature of the free software, limits of encryption, clinical autonomy, and mandatory rules of the Civil Code of Quebec.', lang);
  const metaItems = document.querySelectorAll('.compliance-meta .compliance-meta-item');
  if (metaItems[0]) {
    setRichNodes(metaItems[0], () => [
      document.createTextNode('Effective version: '),
      makeCode('2026-12-04-v1'),
    ], lang);
  }
  if (metaItems[1]) setText(metaItems[1], 'Status: Active', lang);
  if (metaItems[2]) {
    setRichNodes(metaItems[2], () => [
      document.createTextNode('Contact: '),
      makeLink('mailto:confidentialite@pharmasoins.ca', 'confidentialite@pharmasoins.ca'),
    ], lang);
  }
  const tocLinks = document.querySelectorAll('.compliance-toc ol li a');
  [
    'In short',
    '1. Nature and limits',
    '2. Receipt and review',
    '3. Encryption and trust',
    '4. Privacy and roles',
    '5. Responsibilities',
    '6. Mandatory law',
    '7. Acceptance',
  ].forEach((t, i) => setText(tocLinks[i], t, lang));

  setText(document.getElementById('terms-brief-title'), 'In short — plain-language summary', lang);
  const briefItems = document.querySelectorAll('#en-bref li');
  if (briefItems[0]) {
    setRichNodes(briefItems[0], () => [
      makeStrong('Free, non-urgent technical tool:'),
      document.createTextNode(' Pharmasoins helps prepare and document consultations, but makes no diagnosis, guarantees no delay, and replaces neither the pharmacist’s judgment nor '),
      makeStrong('911 / Info-Santé 811'),
      document.createTextNode('.'),
    ], lang);
  }
  if (briefItems[1]) {
    setRichNodes(briefItems[1], () => [
      makeStrong('Local records and no-intermediary model:'),
      document.createTextNode(' no central patient database exists on '),
      makeCode('pharmasoins.ca'),
      document.createTextNode('; the pharmacy keeps control of its local records and contracts directly with its external providers (see the '),
      makeLink('/contrat-art77', 'Bilateral compliance agreement (v. 2026-12-29-v3)'),
      document.createTextNode(').'),
    ], lang);
  }
  if (briefItems[2]) {
    setRichNodes(briefItems[2], () => [
      makeStrong('Compliance with mandatory Quebec law:'),
      document.createTextNode(' no clause limits liability that the Civil Code of Quebec prohibits excluding (including bodily injury or gross negligence).'),
    ], lang);
  }

  const sectionHeads = {
    'nature-heading': '1. Nature and limits of the service',
    'receipt-heading': '2. Local receipt and clinical review',
    'encryption-heading': '3. Encryption and trust',
    'privacy-heading': '4. Privacy and roles',
    'responsibilities-heading': '5. Pharmacy responsibilities',
    'mandatory-heading': '6. Mandatory law',
    'acceptance-heading': '7. Acceptance',
  };
  for (const [id, text] of Object.entries(sectionHeads)) setText(document.getElementById(id), text, lang);

  const setDirectParagraphs = (selector, texts) => {
    const pEls = document.querySelectorAll(selector);
    texts.forEach((txt, i) => setText(pEls[i], txt, lang));
  };

  setDirectParagraphs('#nature > p', [
    'Pharmasoins is a technical locating and transmission service. It does not provide care, does not make a diagnosis, and replaces neither a pharmacist’s judgment nor the pharmacy’s professional obligations. The service is complementary and non-urgent. It offers no guaranteed transmission, response, or intake delay, and no continuous availability is promised (no SLA).',
    'The pharmacy maintains a phone process or another independent channel for patients who cannot or do not want to use the service.',
    'Pharmasoins is free, non-profit, open-source Quebec software licensed under GNU GPLv3, provided “as is” (AS-IS) without warranty. The volunteer maintainer of pharmasoins.ca operates no central patient-record database, holds no pharmacy decryption keys, and acts neither as a clinical record custodian nor as a mandated service provider under LRSSS s. 77 or Law 25 s. 18.3. The platform collects no data for commercial purposes and sells or resells no data.',
  ]);
  setDirectParagraphs('#receipt > p', [
    'A patient-generated QR code or a “sent” notice on a counter tablet does not on its own prove that a pharmacist has already opened or read the request. Receipt at the counter, technical verification, assignment to a pharmacist, and clinical decision remain distinct steps.',
    'No central patient database is kept on pharmasoins.ca: patient answers stay in their browser (AES-256-GCM encryption in a PSQ1: or PSV1: QR code). Once added at the counter, the consultation belongs solely to the pharmacy’s local encrypted shared folder, under its responsibility and retention policy.',
    'If a technical difficulty or outage occurs, the patient is invited to call the pharmacy directly.',
  ]);
  setDirectParagraphs('#encryption > p', [
    'Encrypted QR forms, counter tablets, and the pharmacy’s local shared folder use AES-256-GCM encryption whose keys (600,000-iteration PBKDF2 passphrase, offline recovery key, or hybrid 2-word + 5-character Base32 access code) remain on the patient’s or pharmacy’s side.',
    'In a self-hosted relay deployment, request and response envelopes are encrypted between the browser and the pharmacy connector, yet the platform distributes the public JavaScript code and does not guarantee end-to-end encryption of the whole service: a compromised central host could technically substitute a public key or alter served code. Encryption also does not protect against a compromised pharmacy workstation, compromised browser, or human routing error.',
  ]);

  const privacyPs = document.querySelectorAll('#privacy > p');
  if (privacyPs[0]) setText(privacyPs[0], 'The pharmacy remains responsible for its local patient records, its backups (automatic or manual), and its clinical decisions. The platform hosts no central database of patient records, passwords, or local sessions for the pharmacy’s shared folder.', lang);
  if (privacyPs[1]) setText(privacyPs[1], 'AI assistance can support some steps of the journey: for patients, by generating targeted clinical questions while filling out the form (after local client-side filtering); for pharmacy teams, by helping document, structure, and translate clinical summaries into the dashboard language. Browser voice dictation is disabled. Technical filters strip direct identifiers (full name, RAMQ number, date of birth replaced by a 5-year band, phone, email, address) before sending; however, this technical minimization is not legal anonymization under Law 25 or LRSSS, and pharmacists must verify free text before any external inference. Public de-identified inference routes through a direct Quebec relay in Montreal to CQL Canada (British Columbia, zero data retention, no content logging to disk, no external web tools, and no training). In real pharmacy mode, the pharmacy connects its own CQL Canada account directly or a self-hosted local server; this out-of-Quebec processing requires an EFVP compliant with Law 25 s. 17 / LRSSS s. 78 and a direct agreement with the provider (CQL: privacy@cql.ca). When external AI is disabled or unavailable, local clinical protocols remain usable offline. AI acts only as a documentation aid — no automated triage, treatment plan, dosing calculation, or diagnosis is produced, and the pharmacist retains full clinical responsibility. Emergency: 911 · Info-Santé: 811.', lang);
  if (privacyPs[2]) setText(privacyPs[2], 'The pharmacy’s local encrypted shared folder — encrypted, simple to set up, and controlled by the pharmacy — stores no patient health data on the platform’s central servers.', lang);
  if (privacyPs[3]) {
    setRichNodes(privacyPs[3], () => [
      document.createTextNode('Registration details and operational metadata are processed by the platform and its hosting providers. Privacy questions must be addressed to '),
      makeLink('mailto:confidentialite@pharmasoins.ca', 'confidentialite@pharmasoins.ca'),
      document.createTextNode('; never send personal health information or personal information about a patient by email.'),
    ], lang);
  }
  if (privacyPs[4]) {
    setRichNodes(privacyPs[4], () => [
      makeStrong('Pharmasoins is no-intermediary open-source software:'),
      document.createTextNode(' the volunteer maintainer of pharmasoins.ca does not sign a supplier mandate under LRSSS s. 77 / Law 25 s. 18.3, and shared hosted SMS is disabled on the public site. For real patient records, the pharmacy contracts directly with its own providers (sovereign CQL Canada AI, chosen SMS service, or local server) and documents its privacy impact assessment (EFVP) and internal registers — see the '),
      makeLink('/contrat-art77', 'Bilateral compliance agreement (v. 2026-12-29-v3)'),
      document.createTextNode('.'),
    ], lang);
  }
  if (privacyPs[5]) {
    setRichNodes(privacyPs[5], () => [
      makeStrong('Independence and no commission:'),
      document.createTextNode(' Pharmasoins has no commercial affiliation and receives no commission from CQL Canada ('),
      makeExtLink('https://cql.ca', 'cql.ca'),
      document.createTextNode(') or from any external SMS provider. CQL is suggested only as an affordable sovereign Canadian option (zero data retention) (~$0.002/consultation) offering direct Law 25 / LRSSS s. 77 agreements; offline local AI or no-AI mode remains always available.'),
    ], lang);
  }

  setDirectParagraphs('#responsibilities > p', [
    'The pharmacy confirms that the person accepting is authorized to bind it and that the information provided is accurate. It maintains its professional obligations, retention rules, identity verification, incident procedures, and fallback channels.',
    'The pharmacy must not use the service for emergency situations. Emergencies belong to 911; non-urgent advice may use Info-Santé 811 or the pharmacy.',
    'The pharmacist retains full clinical autonomy. They may decline a consultation, particularly when it falls outside their scope of practice, raises a clinical risk, or the information provided is insufficient. When a request is declined, the patient is informed and invited to consult another pharmacy.',
  ]);
  setDirectParagraphs('#mandatory > p', [
    'No clause aims to exclude or limit liability that applicable law prohibits excluding or limiting, particularly in cases of bodily or moral injury, intentional fault, or gross negligence, nor to deprive a person of a mandatory right. Articles 1437, 1474, 1475, and 1476 of the Civil Code of Quebec, and any other applicable rule, govern these terms.',
  ]);
  setDirectParagraphs('#acceptance > p', [
    'In a private self-hosted relay deployment, acceptance must be an explicit, unchecked-by-default action tied to the exact version and fingerprint presented, and timestamped by the server. Prior acceptances are never inferred, reconstructed, or replaced by a new version. An existing pharmacy without acceptance remains without acceptance. On the default local public instance of pharmasoins.ca, no central web account is stored on the server: the pharmacy confirms activation and archives its acknowledgements directly in its own local folder.',
  ]);

  const techDetails = document.querySelector('#privacy details.tech-appendix');
  if (techDetails) {
    setText(techDetails.querySelector('summary'), 'Technical appendix — relay and pinned models', lang);
    setRichNodes(techDetails.querySelector('p'), () => [
      document.createTextNode('Montreal public relay: '),
      makeCode('ca-montreal-1'),
      document.createTextNode(' ('),
      makeCode('api.pharmasoins.ca'),
      document.createTextNode(') to '),
      makeCode('direct.api.cql.ca/v1'),
      document.createTextNode(' ('),
      makeCode('Digby-Dart-1'),
      document.createTextNode(' / '),
      makeEm('Deep'),
      document.createTextNode(' mode '),
      makeCode('DeepSeek-V4.1-Flash-1214'),
      document.createTextNode(', zero data retention).'),
    ], lang);
  }

  const pagerDirs = document.querySelectorAll('.compliance-pager .compliance-pager-dir');
  const pagerTitles = document.querySelectorAll('.compliance-pager .compliance-pager-title');
  setText(pagerDirs[0], '← Previous step', lang);
  setText(pagerTitles[0], 'No-intermediary guide (s. 77)', lang);
  setText(pagerDirs[1], 'Ready to try →', lang);
  setText(pagerTitles[1], 'Open the dashboard', lang);
}

function applyArt77Page(lang) {
  const s = SITE_PAGE_EN.shared;
  const addNodes = (parent, nodes) => {
    for (const node of nodes) {
      parent.appendChild(typeof node === 'string' ? document.createTextNode(node) : node);
    }
    return parent;
  };
  setDocTitle('Bilateral compliance agreement (s. 77 LRSSS / Law 25 / LCCJTI) — Pharmasoins', lang);
  for (const el of document.querySelectorAll('.compliance-subnav [data-i18n], .compliance-actions [data-i18n], .compliance-toc [data-i18n]')) {
    const key = el.dataset.i18n;
    if (key && Object.hasOwn(s, key)) setText(el, s[key], lang);
  }
  setText(document.querySelector('.compliance-actions a[href="/tableau"]'), 'Set up your keys in Settings', lang);
  setText(document.getElementById('art77-title'), 'Bilateral compliance agreement (s. 77 LRSSS / Law 25 / LCCJTI)', lang);
  setText(document.querySelector('.compliance-lede'), 'Bilateral electronic signature required between the owner pharmacist / RPRP and Pharmasoins before enabling zero-knowledge hosted services on pharmasoins.ca (Montreal · ca-montreal-1) or direct external connections (CQL Canada / SMS), with a strict offline local mode available with no server transit.', lang);
  const metaItems = document.querySelectorAll('.compliance-meta .compliance-meta-item');
  if (metaItems[0]) {
    setRichNodes(metaItems[0], () => [
      document.createTextNode('Canonical version: '),
      Object.assign(makeCode('2026-12-29-v3'), { id: 'art77-version' }),
    ], lang);
  }
  if (metaItems[1]) setText(metaItems[1], 'Status: Bilateral signature mandatory before activation (LCCJTI ss. 39–40)', lang);
  if (metaItems[2]) {
    setRichNodes(metaItems[2], () => [
      document.createTextNode('SHA-256: '),
      Object.assign(makeCode('ecfe9710d85c7c10624bd7c13542f519bdae31312de444e4ad9d7740df51d11a'), { id: 'art77-sha256' }),
    ], lang);
  }
  const tocLinks = document.querySelectorAll('.compliance-toc ol li a');
  [
    '1. No-intermediary model',
    '2. Direct two-party contracts',
    '3. RPRP responsibilities',
    '4. Local key security',
    '5. PST notices and emergencies',
  ].forEach((t, i) => setText(tocLinks[i], t, lang));

  setText(document.getElementById('art77-scope-heading'), '1. Mandatory prior acceptance and zero-knowledge services in Quebec', lang);
  const s1Ps = document.querySelectorAll('#art77-scope > p');
  if (s1Ps[0]) {
    setRichNodes(s1Ps[0], () => [
      makeStrong('Pharmasoins is free open-source software (GNU GPLv3) provided “as is” (AS-IS) without warranty.'),
      document.createTextNode(' RPRP contact: '),
      makeLink('mailto:confidentialite@pharmasoins.ca', 'confidentialite@pharmasoins.ca'),
      document.createTextNode('.'),
    ], lang);
  }
  if (s1Ps[1]) {
    setRichNodes(s1Ps[1], () => [
      document.createTextNode('To comply with the Quebec framework ('),
      makeStrong('Law 25 s. 18.3'),
      document.createTextNode(', '),
      makeStrong('LRSSS s. 77'),
      document.createTextNode(', '),
      makeStrong('LCCJTI ss. 39–40'),
      document.createTextNode(', and '),
      makeStrong('C.c.Q. art. 2827'),
      document.createTextNode('), '),
      makeStrong('all services that transmit encrypted envelopes through pharmasoins.ca as well as external provider accounts remain locked'),
      document.createTextNode(' until the owner pharmacist / RPRP and Pharmasoins have electronically signed this agreement in '),
      makeEm('Settings'),
      document.createTextNode(':'),
    ], lang);
  }
  const s1Lis = document.querySelectorAll('#art77-scope > ul > li');
  if (s1Lis[0]) {
    setRichNodes(s1Lis[0], () => [
      makeStrong('Strict offline local mode (always available without signature):'),
      document.createTextNode(' encrypted local pharmacy folder, offline QR code ('),
      makeCode('PSV1:'),
      document.createTextNode(' scanned at the counter, zero server transit), local protocols, clinical follow-up, local AI (Ollama / LM Studio), and sharing by copy-paste or computer messaging.'),
    ], lang);
  }
  if (s1Lis[1]) {
    setRichNodes(s1Lis[1], () => [
      addNodes(document.createElement('strong'), [
        'Zero-knowledge services hosted in Quebec (',
        makeCode('pharmasoins.ca'),
        ' · Montreal ',
        makeCode('ca-montreal-1'),
        ' — unlocked after bilateral signature):',
      ]),
      document.createTextNode(' ephemeral online QR relay ('),
      makeCode('public-inbox'),
      document.createTextNode(', encrypted client-side via ECDH P-256 / AES-256-GCM, deleted on receipt or at latest after 24 h) and optional encrypted remote access ('),
      makeCode('Remote sign-in'),
      document.createTextNode('). Pharmasoins undertakes to keep hosting in Quebec, hold no decryption keys, log no personal health information, and promptly notify any privacy incident via '),
      makeLink('mailto:confidentialite@pharmasoins.ca', 'confidentialite@pharmasoins.ca'),
      document.createTextNode('. On signature, the Montreal server issues and archives a '),
      makeStrong('timestamped bilateral countersignature receipt sealed with HMAC-SHA256'),
      document.createTextNode('.'),
    ], lang);
  }
  if (s1Lis[2]) {
    setRichNodes(s1Lis[2], () => [
      makeStrong('Public Reference mode (de-identified demo):'),
      document.createTextNode(' strictly for synthetic tests with no direct identifiers (client firewall blocking RAMQ/NAM, phone, email, postal code, name, date of birth).'),
    ], lang);
  }
  if (s1Lis[3]) {
    setRichNodes(s1Lis[3], () => [
      makeStrong('Direct connection mode (Bring Your Own Key) & full self-hosting:'),
      document.createTextNode(' for sovereign AI (CQL Canada) or external SMS (no PHI), the pharmacy contracts directly with its own providers after signature, or deploys the GNU GPLv3 source code on its own infrastructure.'),
    ], lang);
  }

  setText(document.getElementById('art77-direct-heading'), '2. Direct two-party contracts (Pharmacy ↔ Provider)', lang);
  const s2Ps = document.querySelectorAll('#art77-direct-contracts > p');
  if (s2Ps[0]) setText(s2Ps[0], 'In direct-connection or self-hosted mode, the pharmacy enters into its data processing agreements (DPA / LRSSS s. 77 mandate and Law 25 s. 18.3) directly with each provider it chooses:', lang);
  const s2Lis = document.querySelectorAll('#art77-direct-contracts > ul > li');
  if (s2Lis[0]) {
    setRichNodes(s2Lis[0], () => {
      const steps = document.createElement('ol');
      const addStep = (nodes) => steps.appendChild(addNodes(document.createElement('li'), nodes));
      addStep([
        'Open the pharmacy’s CQL account at ',
        makeExtLink('https://app.cql.ca/account/keys#bc-pinning', 'app.cql.ca/account/keys#bc-pinning'),
        ', enable in one click ',
        makeStrong('Pin all models to CQL-owned BC hardware (fail-closed)'),
        ' and disable server-side web tools (',
        makeCode('web_search'),
        ', ',
        makeCode('web_fetch'),
        ', ',
        makeCode('web_research'),
        ') on the pharmacy API key.',
      ]);
      addStep([
        'Write to ',
        makeLink('mailto:privacy@cql.ca', 'privacy@cql.ca'),
        ' (exact subject: ',
        makeCode('Law 25 / LRSSS art. 77 DPA — [Pharmacy legal name]'),
        ') or use the local helper in ',
        makeEm('Settings → Clinical AI'),
        ' with the 4 Section 04 items (exact REQ legal name, official address, authorized signatory with title, RPRP with name and email) and the CQL account email to receive the pre-filled PDF ready to sign and have the BC pinning confirmed (',
        makeCode('sovereign_models'),
        ').',
      ]);
      addStep([
        'In a single reply, CQL sends the PDF ready to sign (no third-party portal): the owner pharmacist reviews and signs page 5, returns the PDF by email to ',
        makeLink('mailto:privacy@cql.ca', 'privacy@cql.ca'),
        ' for countersignature, then archives the countersigned copy and the EFVP pack in their private RPRP binder (never on Pharmasoins).',
      ]);
      addStep([
        'Paste your key in ',
        makeEm('Settings → Clinical AI'),
        ' then click on ',
        makeStrong('Verify connection'),
        ' to validate ',
        makeCode('GET /v1/auth/key'),
        ' (',
        makeCode('sovereign_models'),
        ', 0 token) and the ',
        makeCode('CA-BC'),
        ' / ',
        makeCode('cql-hardware'),
        ' headers.',
      ]);
      return [
        makeStrong('Sovereign Canadian AI — Canada Quant Labs Inc. (CQL):'),
        document.createTextNode(' portal '),
        makeExtLink('https://app.cql.ca/account/keys#bc-pinning', 'app.cql.ca/account/keys#bc-pinning'),
        document.createTextNode(' · privacy policy '),
        makeExtLink('https://cql.ca/privacy.html', 'cql.ca/privacy.html'),
        document.createTextNode(' · Law 25 EFVP/DPA pack via '),
        makeLink('mailto:privacy@cql.ca', 'privacy@cql.ca'),
        document.createTextNode(' / '),
        makeLink('mailto:paul@cql.ca', 'paul@cql.ca'),
        document.createTextNode('. Standalone two-party contract between the pharmacy and CQL (British Columbia law with a mandatory-law saving clause preserving Law 25, LRSSS, and LCCJTI electronic signature, with no Pharmasoins involvement).'),
        steps,
      ];
    }, lang);
  }
  if (s2Lis[1]) {
    setRichNodes(s2Lis[1], () => [
      makeStrong('Local AI (optional, 100% offline):'),
      document.createTextNode(' Ollama or LM Studio on the pharmacy’s computer or internal server — no external transmission and no processing outside Quebec.'),
    ], lang);
  }
  if (s2Lis[2]) {
    setRichNodes(s2Lis[2], () => [
      makeStrong('Optional SMS messaging (generic links with zero health information only):'),
      document.createTextNode(' copy-paste with no account, or direct browser connection to the provider chosen by the pharmacy: '),
      makeStrong('Pingram Canada'),
      document.createTextNode(' ('),
      makeExtLink('https://www.pingram.io/privacy', 'privacy'),
      document.createTextNode('), '),
      makeStrong('ClickSend'),
      document.createTextNode(' ('),
      makeExtLink('https://www.clicksend.com/ca/legal/privacy-policy/', 'privacy'),
      document.createTextNode('), '),
      makeStrong('VoIP.ms Canada'),
      document.createTextNode(' ('),
      makeExtLink('https://voip.ms/privacy-policy', 'privacy'),
      document.createTextNode('), or '),
      makeStrong('Telnyx LLC'),
      document.createTextNode(' ('),
      makeExtLink('https://telnyx.com/legal/data-processing-addendum', 'Telnyx DPA'),
      document.createTextNode(' · '),
      makeExtLink('https://telnyx.com/data-privacy', 'Privacy & Canada data location'),
      document.createTextNode(' · '),
      makeExtLink('https://telnyx.com/legal/technical-organizational-security-practices', 'Security measures'),
      document.createTextNode('). Choose a Canadian provider or the '),
      makeStrong('Canada'),
      document.createTextNode(' location and '),
      makeStrong('never'),
      document.createTextNode(' send a diagnosis, medication, or RAMQ number by SMS (generic links only).'),
    ], lang);
  }
  const cqlCalloutBox = document.getElementById('art77-cql-independence');
  if (cqlCalloutBox) setAttr(cqlCalloutBox, 'aria-label', 'Independence and no affiliation with CQL Canada', lang);
  const cqlCallout = document.querySelector('#art77-cql-independence p');
  if (cqlCallout) {
    setRichNodes(cqlCallout, () => [
      makeStrong('Independence and no affiliation with CQL Canada (cql.ca):'),
      document.createTextNode(' Pharmasoins has no commercial affiliation, partnership, or sponsorship and receives no commission from Canada Quant Labs Inc. ('),
      makeCode('cql.ca'),
      document.createTextNode('). CQL is suggested only as a practical option because it offers sovereign hosting in Canada (British Columbia, hardware pinning with fail-closed), zero data retention, a Law 25 / LRSSS s. 77 direct agreement pathway suited to health settings handling real patient records, and very low pay-as-you-go cost (about $0.002 per consultation; current rates and offers at '),
      makeExtLink('https://cql.ca', 'cql.ca'),
      document.createTextNode('). Every pharmacy remains entirely free to use offline local AI (Ollama, LM Studio) or to work without external AI.'),
    ], lang);
  }

  setText(document.getElementById('art77-rprp-heading'), '3. Pharmacy RPRP responsibilities (EFVP, registers, and validation)', lang);
  const s3Ps = document.querySelectorAll('#art77-rprp > p');
  if (s3Ps[0]) setText(s3Ps[0], 'The using pharmacy remains solely responsible for:', lang);
  const s3Lis = document.querySelectorAll('#art77-rprp > ul > li');
  if (s3Lis[0]) setText(s3Lis[0], 'Entering into and archiving its own DPA agreements / s. 77 mandates directly with its providers (CQL, Telnyx, local host);', lang);
  if (s3Lis[1]) {
    setRichNodes(s3Lis[1], () => [
      document.createTextNode('Documenting its '),
      makeStrong('EFVP (LRSSS ss. 106 and 78 / Law 25 s. 17)'),
      document.createTextNode(' on '),
      makeLink('/conformite-efvp', '/conformite-efvp'),
      document.createTextNode(', particularly for any inference performed in British Columbia (outside Quebec) or any SMS sent through a US provider;'),
    ], lang);
  }
  if (s3Lis[2]) {
    setRichNodes(s3Lis[2], () => [
      document.createTextNode('Maintaining its '),
      makeStrong('PST governance register (LRSSS s. 107)'),
      document.createTextNode(', its '),
      makeStrong('external communications register (LRSSS s. 265)'),
      document.createTextNode(' and its privacy incident register ('),
      makeLink('/conformite-incidents', '/conformite-incidents'),
      document.createTextNode(');'),
    ], lang);
  }
  if (s3Lis[3]) setText(s3Lis[3], 'Reviewing free text and retaining full clinical responsibility for every note, assessment, or follow-up.', lang);

  setText(document.getElementById('art77-security-heading'), '4. Local security and direct-connection key encryption', lang);
  const s4Lis = document.querySelectorAll('#art77-security > ul > li');
  if (s4Lis[0]) {
    setRichNodes(s4Lis[0], () => [
      document.createTextNode('Client-side encryption (AES-256-GCM + PBKDF2-SHA-256, 600,000 iterations) in '),
      makeCode('PharmacyVault'),
      document.createTextNode(' for clinical records and direct-connection keys stored locally.'),
    ], lang);
  }
  if (s4Lis[1]) {
    setRichNodes(s4Lis[1], () => [
      document.createTextNode('CQL prefix-cache isolation via a random 128-bit cryptographic salt ('),
      makeCode('prompt_cache_key'),
      document.createTextNode(') unique to each pharmacy — never derived from name, phone number, or patient data.'),
    ], lang);
  }
  if (s4Lis[2]) {
    setRichNodes(s4Lis[2], () => [
      document.createTextNode('No '),
      makeCode('cqlApiKey'),
      document.createTextNode(' or '),
      makeCode('telnyxApiKey'),
      document.createTextNode(' keys are ever sent to '),
      makeCode('api.pharmasoins.ca'),
      document.createTextNode('; a '),
      makeStrong('Clear local keys'),
      document.createTextNode(' button is available anytime in Settings.'),
    ], lang);
  }

  setText(document.getElementById('art77-warnings-heading'), '5. Regulatory and clinical warnings (PST/TGV and emergencies)', lang);
  const s5Ps = document.querySelectorAll('#art77-warnings > p');
  if (s5Ps[0]) {
    setRichNodes(s5Ps[0], () => [
      makeStrong('Pharmasoins is not PST/TGV certified by Santé Québec'),
      document.createTextNode(' and is not approved as a validated clinical tool. AI assistance produces only a documentary summary for the pharmacist: no diagnosis, no automated clinical triage, no treatment plan, and no dosing calculation is issued, and the pharmacist retains full clinical responsibility.'),
    ], lang);
  }
  if (s5Ps[1]) {
    setRichNodes(s5Ps[1], () => [
      makeStrong('In a medical emergency: call 911. For any non-urgent situation, Info-Santé 811 remains available at all times.'),
    ], lang);
  }
  const techDetails = document.querySelector('#art77-warnings details.tech-appendix');
  if (techDetails) {
    setText(techDetails.querySelector('summary'), 'Technical appendix — CQL verification settings and product status', lang);
    setRichNodes(techDetails.querySelector('p'), () => [
      document.createTextNode('Direct CQL endpoint: '),
      makeCode('https://direct.api.cql.ca/v1'),
      document.createTextNode(' ('),
      makeCode('sovereign_models'),
      document.createTextNode(', pinned models '),
      makeCode('Digby-Dart-1'),
      document.createTextNode(' and '),
      makeCode('DeepSeek-V4.1-Flash-1214'),
      document.createTextNode(', 0-day zero data retention, verified headers '),
      makeCode('X-CQL-Serving-Region: CA-BC'),
      document.createTextNode(' and '),
      makeCode('X-CQL-Capacity-Class: cql-hardware'),
      document.createTextNode('). Technical approval flag: '),
      makeCode('realPatientReady: false'),
      document.createTextNode('.'),
    ], lang);
  }

  const pagerDirs = document.querySelectorAll('.compliance-pager .compliance-pager-dir');
  const pagerTitles = document.querySelectorAll('.compliance-pager .compliance-pager-title');
  setText(pagerDirs[0], '← Previous step', lang);
  setText(pagerTitles[0], 'Privacy incidents and rights', lang);
  setText(pagerDirs[1], 'Next step (5 / 5) →', lang);
  setText(pagerTitles[1], 'Participation terms', lang);
}

function applyNotFoundPage(lang) {
  setDocTitle('Page not found | Pharmasoins', lang);
  setText(document.querySelector('main .eyebrow'), 'Error 404', lang);
  setText(document.getElementById('title'), 'Page not found.', lang);
  setText(document.querySelector('main .home-lede'), 'The requested page does not exist or has been moved.', lang);
  setText(document.querySelector('main .cta-row a.button'), 'Back to home', lang);
  setText(document.querySelector('main .cta-row a.text-link'), 'Patient space', lang);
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

function applyOwnerSheetPage(lang) {
  setDocTitle('1-page owner summary | Pharmasoins', lang);
  setText(document.getElementById('owner-sheet-back-link'), '← Back to pharmacy space', lang);
  setText(document.getElementById('owner-sheet-print-btn'), 'Print or save as PDF (1 page)', lang);
  setText(document.getElementById('owner-sheet-kicker'), 'Owner summary · 1 page', lang);
  setText(document.getElementById('owner-sheet-title'), 'Pharmasoins in your pharmacy: 5 key questions', lang);
  setText(document.getElementById('owner-sheet-subtitle'), 'Free, open tool for patient intake (8-language QR code): 67 Quebec clinical protocols, 176-reference toolbox, team chat, agenda, lab requisitions, prescriber notices, prescription transfer, vaccination, and follow-ups.', lang);
  setText(document.getElementById('owner-q1-title'), '1. Where do patient files go?', lang);
  setText(document.getElementById('owner-q1-body'), 'Strictly inside a local folder on your pharmacy workstations or internal network, protected by your team password. No patient file is ever hosted or stored on Pharmasoins servers.', lang);
  setText(document.getElementById('owner-q2-title'), '2. How much does it cost?', lang);
  setRichNodes(document.getElementById('owner-q2-body'), () => [
    Object.assign(document.createElement('strong'), { textContent: '$0 for Pharmasoins' }),
    document.createTextNode(': free open-source software, no subscription, no credit card, and no contract. The optional Canadian AI ('),
    Object.assign(document.createElement('strong'), { textContent: 'CQL Canada' }),
    document.createTextNode(') is added on a pay-as-you-go basis, at about $0.002 per consultation, paid directly by the pharmacy (current rates and offers at '),
    Object.assign(makeLink('https://cql.ca', 'cql.ca'), { target: '_blank', rel: 'noopener noreferrer' }),
    document.createTextNode('). Pharmasoins has no commercial affiliation or commission with cql.ca (Canada Quant Labs Inc.): CQL is suggested only as a sovereign, affordable Canadian health option (zero data retention, British Columbia hardware pinning, direct Law 25 / LRSSS s. 77 agreement).'),
  ], lang);
  setText(document.getElementById('owner-q3-title'), '3. Who do we sign an agreement with?', lang);
  setRichNodes(document.getElementById('owner-q3-body'), () => [
    Object.assign(document.createElement('strong'), { textContent: 'Level 1 (no external AI): no agreement required.' }),
    document.createTextNode(' Everything works locally right away. '),
    Object.assign(document.createElement('strong'), { textContent: 'Level 2 (optional, AI on real files):' }),
    document.createTextNode(' the pharmacy signs a direct two-party Law 25 / LRSSS s. 77 agreement with '),
    Object.assign(document.createElement('strong'), { textContent: 'Canada Quant Labs Inc. (CQL)' }),
    document.createTextNode(' via '),
    makeLink('mailto:privacy@cql.ca', 'privacy@cql.ca'),
    document.createTextNode(' for direct Canadian processing (British Columbia, no data retained), with no Pharmasoins intermediary. A 100% local offline AI option on your own workstation is also available.'),
  ], lang);
  setText(document.getElementById('owner-q4-title'), '4. What is needed to get started?', lang);
  setRichNodes(document.getElementById('owner-q4-body'), () => [
    Object.assign(document.createElement('strong'), { textContent: 'Level 1 (2 minutes):' }),
    document.createTextNode(' open a local folder on your pharmacy workstation from '),
    makeLink('https://pharmasoins.ca/professionnel', 'pharmasoins.ca/professionnel'),
    document.createTextNode(' and print the counter QR poster. '),
    Object.assign(document.createElement('strong'), { textContent: 'Level 2 (optional, 1 click + 1 email):' }),
    document.createTextNode(' open the pharmacy account at '),
    makeLink('https://app.cql.ca/account/keys#bc-pinning', 'app.cql.ca/account/keys#bc-pinning', { external: true }),
    document.createTextNode(' to enable self-serve BC hardware pinning (and disable per-key web tools), send the pharmacy’s 4 Section 04 items (REQ legal name, registered address, authorized signatory, and RPRP) to privacy@cql.ca via the local helper in Settings → Clinical AI, sign Page 5 of the pre-filled PDF received in one reply (then archive the countersigned copy in your EFVP binder), paste your key, and verify the connection in one click.'),
  ], lang);
  setText(document.getElementById('owner-q5-title'), '5. What are our responsibilities?', lang);
  setRichNodes(document.getElementById('owner-q5-body'), () => [
    document.createTextNode('The pharmacist retains full responsibility for clinical judgment, reviewing every note, and pharmacy privacy governance (with its RPRP, including filing its direct CQL agreement if AI is enabled). Pharmasoins is free open-source software provided as-is, is not certified by Santé Québec, and never replaces clinical evaluation or emergency services ('),
    Object.assign(document.createElement('strong'), { textContent: '911' }),
    document.createTextNode(' or '),
    Object.assign(document.createElement('strong'), { textContent: 'Info-Santé 811' }),
    document.createTextNode(').'),
  ], lang);
  setText(document.getElementById('owner-sheet-legal-line'), 'Informational summary for the pharmacy owner and privacy officer / RPRP (not legal advice). Medical emergency: 911 · Nurse advice: Info-Santé 811.', lang);
}

function applyCompliancePage(lang) {
  if (document.getElementById('comp-hub-title')) {
    setDocTitle('Compliance hub (Law 25 & LRSSS) | Pharmasoins', lang);
    setText(document.getElementById('comp-hub-title'), 'Quebec legal compliance: Law 25, LRSSS & Bill 67', lang);
    setText(document.getElementById('comp-hub-lede'), 'Everything a pharmacy owner, privacy officer (RPRP), developer, or legal counsel needs to evaluate Pharmasoins transparently, understand shared responsibilities, and deploy it lawfully. The authoritative French text appears below.', lang);
  } else if (document.getElementById('comp-law25-title')) {
    setDocTitle('Law 25 & LRSSS pharmacy adoption checklist | Pharmasoins', lang);
    setText(document.getElementById('comp-law25-title'), 'Pre-deployment checklist — Law 25 & LRSSS', lang);
    setText(document.getElementById('comp-law25-lede'), 'Printable checklist for the pharmacy privacy officer (RPRP) before using Pharmasoins with real patients. Tick verified controls on screen and save as PDF for your private governance binder. Authoritative French text below.', lang);
  } else if (document.getElementById('comp-efvp-title')) {
    setDocTitle('EFVP & vendor checklist (Law 25) | Pharmasoins', lang);
    setText(document.getElementById('comp-efvp-title'), 'EFVP & complete vendor matrix (Law 25 / LRSSS)', lang);
    setText(document.getElementById('comp-efvp-lede'), 'Up-to-date inventory of every active component and vendor in the codebase (2026-12-28), outside-Quebec transfer assessment (Law 25 s. 17 / LRSSS s. 78), and risk register. Authoritative French text below.', lang);
  } else if (document.getElementById('comp-inc-title')) {
    setDocTitle('Confidentiality incidents & privacy rights | Pharmasoins', lang);
    setText(document.getElementById('comp-inc-title'), 'Confidentiality incidents & 30-day privacy rights (Law 25 / LRSSS)', lang);
    setText(document.getElementById('comp-inc-lede'), '4-step operational playbook for confidentiality incidents (CAI links, 5-year register retention) and 30-day access, correction, and portability procedure. Authoritative French text below.', lang);
  }
}

export function applySitePageLanguage(lang) {
  if (typeof document === 'undefined') return;
  const active = lang === 'en' ? 'en' : 'fr';
  applySharedChrome(active);
  if (document.body?.classList.contains('landing-page')) {
    applyLanding(active);
  } else if (document.body?.classList.contains('owner-sheet-page')) {
    applyOwnerSheetPage(active);
  } else if (document.body?.classList.contains('compliance-page') && !document.getElementById('terms-title') && !document.getElementById('art77-title')) {
    applyCompliancePage(active);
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
  } else if (document.getElementById('art77-title')) {
    applyArt77Page(active);
  } else if (document.getElementById('confidentialite') && document.getElementById('pour-qui')) {
    applyDocumentsPage(active);
  } else if (document.body?.classList.contains('not-found')) {
    applyNotFoundPage(active);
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
