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
    statsAria: 'Pharmasoins by the numbers',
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
      claim: 'Add a consultation request',
      history: 'History',
      settings: 'Settings',
    },
    signOut: 'Sign out',
    scheduleEyebrow: 'Appointments · Consultations',
    scheduleTitle: 'Schedule',
    claimHeading: 'Add a consultation request',
    qrPrintOpen: 'QR code / Send link',
    assistedOpen: 'Assisted mode',
    today: 'Today',
    searchLabel: 'Search',
    allDatesLabel: 'All dates',
    statusLabel: 'Status',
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
    a15: 'Pharmasoins applies privacy by design and data minimization with a local-first architecture: pharmacy records remain encrypted locally in the pharmacy’s own shared folder or LAN server (or an optional zero-knowledge encrypted mirror), under keys the pharmacy holds, with zero central patient database or plaintext copies on our servers. For pharmacy waiting-room QR intake, only an ephemeral 24-hour zero-knowledge ciphertext drop box (ECDH P-256 + AES-256-GCM, deleted immediately upon pharmacy receipt) enables automatic counter delivery, with offline PSV1:/PSQ1: fallback. Some AI assistance features send pre-scrubbed text: structured identifiers and known patterns are removed, but pharmacists must still check free-text fields for undetected personal names. Those AI requests may be processed outside Quebec/Canada by disclosed providers, as required by Law 25 (s. 17). Screenshots are not automatically scrubbed beyond EXIF metadata: image vision requires the pharmacy’s own API key (BYOK) plus confirmation that identifiers (name, DOB, RAMQ/NAM, address, phone) were cropped or masked. Review our privacy policy for full details on our practices, providers, and your rights.',
    btnPrivacyPolicy: 'Read the privacy policy',
    q16: 'Do you use tracking or advertising cookies?',
    a16: 'No. Pharmasoins uses no advertising cookies, third-party trackers, or web analytics tools, so no cookie consent banner is shown. Your browser only stores what is strictly needed locally on your device: language, theme, a temporary RAMQ-free form draft, and for pharmacies, their shared local encrypted folder (plus strictly necessary session cookies only when running a private self-hosted relay). You can clear site data anytime in your browser.',
    btnCookieDetails: 'View details in the privacy policy',
    q17: 'How can I contact the Pharmasoins team?',
    a17Prefix: 'For questions about the platform, privacy protection, or partnering with your pharmacy, write to',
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
    ['header nav a[href="/inscription"]', SITE_PAGE_EN.connexion.register],
    ['header nav a[href="/connexion"]', SITE_PAGE_EN.professionnel.signIn],
    ['footer a[href="/"]', s.navHome],
    ['footer a[href="/#a-propos"]', s.footerAbout],
    ['footer a[href="/documents.html"]', s.navDocs],
    ['footer a[href="/faq.html"]', s.navFaq],
    ['footer a[href="/documents.html#confidentialite"]', s.footerPrivacy],
    ['footer a[href="#confidentialite"]', s.footerPrivacy],
    ['footer a[href="/conditions.html"]', s.footerTerms],
    ['footer a[href^="https://github.com/pharmasoins/"]', s.footerGithub],
    ['footer a[href^="/don"]', s.footerDonate],
  ]) {
    for (const el of document.querySelectorAll(sel)) setText(el, val, lang);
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
  renderLandingStats(lang);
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
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  setText(document.getElementById('open-workspace-link'), c.openWorkspace, lang);
  setText(document.getElementById('pro-cta-open-link'), c.openWorkspace, lang);
  setText(document.getElementById('pro-remote-signin-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pro-cta-remote-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pharmacy-access-summary'), c.accessNote, lang);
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
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main h1'), c.title, lang);
  setText(document.getElementById('closed'), c.closed, lang);
  setText(document.querySelector('#signin-link a'), c.signIn, lang);
  for (const btn of document.querySelectorAll('.view-tabs .tab')) {
    const key = btn.dataset.panel;
    if (!key || !c.tabs[key]) continue;
    const badge = btn.querySelector('.tab-badge');
    if (badge) {
      const firstText = [...btn.childNodes].find((n) => n.nodeType === 3);
      if (firstText) {
        if (!frTextCache.has(btn)) frTextCache.set(btn, firstText.nodeValue.trim());
        firstText.nodeValue = `${lang === 'en' ? c.tabs[key] : frTextCache.get(btn)} `;
      }
    } else {
      setText(btn, c.tabs[key], lang);
    }
  }
  setText(document.getElementById('signout'), c.signOut, lang);
  setText(document.querySelector('#schedule-panel .eyebrow'), c.scheduleEyebrow, lang);
  setText(document.getElementById('schedule-title'), c.scheduleTitle, lang);
  setText(document.getElementById('claim-heading'), c.claimHeading, lang);
  setText(document.getElementById('qr-print-open'), c.qrPrintOpen, lang);
  setText(document.getElementById('assisted-open'), c.assistedOpen, lang);
  setText(document.getElementById('date-today'), c.today, lang);
  setText(document.querySelector('label[for="queue-search"]'), c.searchLabel, lang);
  setText(document.querySelector('label[for="filter-status"]'), c.statusLabel, lang);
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

let cachedUsageSnapshot = null;
let usageSnapshotRequested = false;

export function buildLandingStatCards(snapshot = null, lang = 'fr') {
  const isEn = lang === 'en';
  const fmt = new Intl.NumberFormat(isEn ? 'en-CA' : 'fr-CA');
  const cleanCount = (val) => (Number.isSafeInteger(val) && val > 0 ? val : 0);
  const active30d = cleanCount(snapshot?.pharmaciesActive30d);
  const allTime = cleanCount(snapshot?.pharmaciesAllTime);
  const livePharmacies = active30d >= 1 ? active30d : allTime;
  const liveSubmissions = cleanCount(snapshot?.patientSubmissionsTotal);

  const protocolsCard = {
    value: fmt.format(56),
    label: isEn ? 'Clinical protocols' : 'Protocoles cliniques',
    sub: isEn ? 'Bills 31 · 41 · 67' : 'Lois 31 · 41 · 67',
    live: false,
  };
  const languagesCard = {
    value: fmt.format(8),
    label: isEn ? 'Patient languages' : 'Langues patient',
    sub: 'FR · EN · VI · ES · EL · IT · ZH',
    live: false,
  };
  const zeroServerCard = {
    value: fmt.format(0),
    label: isEn ? 'Files on our servers' : 'Dossier sur nos serveurs',
    sub: isEn ? 'AES-256 local encryption' : 'Chiffrement local AES-256',
    live: false,
  };
  const freeCard = {
    value: isEn ? '100%' : '100 %',
    label: isEn ? 'Free & open source' : 'Gratuit et open source',
    sub: isEn ? 'GNU GPLv3 · Quebec' : 'Licence GNU GPLv3 · Québec',
    live: false,
  };
  const pharmacyCard = {
    value: fmt.format(livePharmacies),
    label: isEn
      ? (livePharmacies === 1 ? 'Active pharmacy' : 'Active pharmacies')
      : (livePharmacies === 1 ? 'Pharmacie active' : 'Pharmacies actives'),
    sub: active30d >= 1
      ? (isEn ? 'Last 30 days' : '30 derniers jours')
      : (isEn ? 'Connected workspaces' : 'Espaces connectés'),
    live: true,
  };
  const submissionsCard = {
    value: fmt.format(liveSubmissions),
    label: isEn
      ? (liveSubmissions === 1 ? 'QR form prepared' : 'QR forms prepared')
      : (liveSubmissions === 1 ? 'Demande préparée' : 'Demandes préparées'),
    sub: isEn ? 'Encrypted to the counter' : 'Transmises par code QR',
    live: true,
  };

  let cards;
  if (livePharmacies >= 1 && liveSubmissions >= 1) {
    cards = [pharmacyCard, submissionsCard, protocolsCard, languagesCard];
  } else if (livePharmacies >= 1) {
    cards = [pharmacyCard, protocolsCard, languagesCard, zeroServerCard];
  } else if (liveSubmissions >= 1) {
    cards = [submissionsCard, protocolsCard, languagesCard, zeroServerCard];
  } else {
    cards = [protocolsCard, languagesCard, zeroServerCard, freeCard];
  }

  let note = null;
  if (livePharmacies >= 1 || liveSubmissions >= 1) {
    const updatedRaw = typeof snapshot?.updatedAt === 'string' ? snapshot.updatedAt : '';
    const parsedDate = updatedRaw ? new Date(updatedRaw) : new Date(NaN);
    if (!Number.isNaN(parsedDate.getTime())) {
      const formatted = new Intl.DateTimeFormat(isEn ? 'en-CA' : 'fr-CA', {
        dateStyle: 'medium',
        timeZone: 'America/Toronto',
      }).format(parsedDate);
      note = isEn
        ? `Updated ${formatted} · Privacy-preserving aggregate counts (zero patient data)`
        : `Mise à jour : ${formatted} · Compteurs agrégés sans aucune donnée patient`;
    } else {
      note = isEn
        ? 'Privacy-preserving aggregate counts · Zero patient data'
        : 'Compteurs agrégés confidentiels · Aucune donnée patient';
    }
  }
  return { cards, note };
}

function renderLandingStats(lang) {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('landing-stats');
  if (!host) return;
  const { cards, note } = buildLandingStatCards(cachedUsageSnapshot, lang);
  for (let i = 0; i < cards.length; i += 1) {
    const slot = host.querySelector(`[data-stat-slot="${i}"]`);
    if (!slot) continue;
    const card = cards[i];
    const valueEl = slot.querySelector('.landing-stat-value');
    const labelEl = slot.querySelector('.landing-stat-label');
    const subEl = slot.querySelector('.landing-stat-sub');
    if (valueEl) {
      valueEl.textContent = card.value;
      valueEl.classList.toggle('is-live', Boolean(card.live));
    }
    if (labelEl) labelEl.textContent = card.label;
    if (subEl) subEl.textContent = card.sub;
  }
  const noteEl = document.getElementById('landing-stats-note');
  if (noteEl) {
    noteEl.textContent = note || '';
    noteEl.hidden = !note;
  }
}

async function loadLandingUsageSnapshot() {
  if (usageSnapshotRequested || typeof fetch !== 'function') return;
  usageSnapshotRequested = true;
  try {
    const res = await fetch('/usage-snapshot.json', { headers: { accept: 'application/json' } });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    cachedUsageSnapshot = data;
    const active = window.pharmasoinsSiteLang?.get?.() === 'en' ? 'en' : 'fr';
    renderLandingStats(active);
  } catch {
    // Silent fallback: static verified facts remain visible with zero console errors.
  }
}

if (typeof document !== 'undefined') {
  const initSiteLang = () => {
    const initial = window.pharmasoinsSiteLang?.get?.() || 'fr';
    if (initial === 'en') applySitePageLanguage('en');
    if (document.body?.classList.contains('landing-page')) {
      void loadLandingUsageSnapshot();
    }
  };
  window.addEventListener('pharmasoins:langchange', (event) => {
    applySitePageLanguage(event?.detail?.lang === 'en' ? 'en' : 'fr');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSiteLang);
  else initSiteLang();
}
