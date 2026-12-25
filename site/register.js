import { handoffFetch } from '/consultation-handoff.js?v=20261225-ux15';
import { attachPlacesAutocomplete, formatPlacePhone, isPharmacyPlace } from '/places-autocomplete.js';

const $ = (id) => document.getElementById(id);

function safeHref(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('//')) return '';
  if (/^\/(?!\/)/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch { /* invalid URL */ }
  return '';
}
const form = $('register-form');
const error = $('register-error');

function passwordRuleMessage() {
  return vaultMode
    ? 'Le mot de passe doit contenir au moins 12 caractères, dont une majuscule, un chiffre et un symbole.'
    : 'Le mot de passe doit contenir au moins 8 caractères, dont une majuscule, un chiffre et un symbole.';
}

function passwordProblem(password) {
  const minLen = vaultMode ? 12 : 8;
  if (typeof password !== 'string' || password.length < minLen) return 'password-too-short';
  if (password.length > 128) return 'password-too-long';
  if (!/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) return 'password-requirements';
  return null;
}

const nameInput = $('r-name');
const nameSuggestions = $('r-name-suggestions');
const addressInput = $('r-address');
const addressSuggestions = $('r-address-suggestions');
let selectedAddress = null;
let selectedAddressValue = '';

function currentLang() {
  return document.documentElement.lang?.startsWith('en') ? 'en' : 'fr';
}

function applySelectedPharmacyPlace({ address, place, formatted, item, source }) {
  if (!address) return;
  const street = String(address.street ?? '').trim();
  const city = String(address.city ?? '').trim();
  const postalCode = String(address.postalCode ?? '').trim();
  if (!street || !city) return;
  const resolved = formatted || `${street}, ${city}, QC ${postalCode}`.replace(/\s+/g, ' ').trim();
  if (addressInput) addressInput.value = resolved;
  selectedAddressValue = resolved;
  selectedAddress = { street, city, postalCode, placeId: item?.placeId };
  const pharmMatch = isPharmacyPlace(place, address);
  const placeName = String(place?.name ?? '').trim();
  if (nameInput && (pharmMatch || source === 'name') && placeName && (pharmMatch || placeName !== street)) {
    nameInput.value = placeName;
  }
  const phoneField = $('r-phone');
  const placePhone = formatPlacePhone(place);
  if (phoneField && (pharmMatch || source === 'name') && placePhone) {
    phoneField.value = placePhone;
  }
}

function initAddressAutocomplete() {
  const hf = () => (vaultMode ? null : handoffFetch);
  if (addressInput && addressSuggestions) {
    attachPlacesAutocomplete({
      input: addressInput,
      listEl: addressSuggestions,
      mode: 'pharmacy',
      langFn: currentLang,
      handoffFetch: hf,
      onInputChange: (val) => {
        if (String(val ?? '').trim() !== selectedAddressValue) {
          selectedAddressValue = '';
          selectedAddress = null;
        }
      },
      onSelect: (pick) => applySelectedPharmacyPlace({ ...pick, source: 'address' }),
    });
  }
  if (nameInput && nameSuggestions) {
    attachPlacesAutocomplete({
      input: nameInput,
      listEl: nameSuggestions,
      mode: 'pharmacy',
      langFn: currentLang,
      handoffFetch: hf,
      onSelect: (pick) => applySelectedPharmacyPlace({ ...pick, source: 'name' }),
    });
  }
}

function collectPharmacyFields() {
  const address = ($('r-address')?.value ?? '').trim();
  const phone = ($('r-phone')?.value ?? '').trim();
  const fax = ($('r-fax')?.value ?? '').trim();
  const structured = address && selectedAddress && address === selectedAddressValue ? selectedAddress : null;
  return { address, phone, fax, structured };
}

initAddressAutocomplete();

function parseInitialHash() {
  try {
    const h = new URLSearchParams(String(location.hash ?? '').replace(/^#/, ''));
    const confirm = /^[a-f0-9]{64}$/.test(h.get('confirm') ?? '') ? h.get('confirm') : null;
    const q = (h.get('q') ?? '').trim();
    const v = (h.get('v') ?? '').trim();
    const r = (h.get('r') ?? '').trim();
    const fromHash = q.startsWith('PSQ1:') ? q
      : v.startsWith('PSV1:') ? v
      : /^[a-f0-9]{64}$/.test(r) ? r : null;
    if (fromHash) return { confirm, pending: fromHash };
    try {
      const stored = String(sessionStorage.getItem('ps_pending_claim_ref') ?? '').trim();
      const valid = stored.startsWith('PSQ1:') || stored.startsWith('PSV1:') || /^[a-f0-9]{64}$/.test(stored) ? stored : null;
      return { confirm, pending: valid };
    } catch {
      return { confirm, pending: null };
    }
  } catch {
    return { confirm: null, pending: null };
  }
}

function claimHashSuffix(claim) {
  if (!claim) return '';
  if (claim.startsWith('PSQ1:')) return '#q=' + encodeURIComponent(claim);
  if (claim.startsWith('PSV1:')) return '#v=' + encodeURIComponent(claim);
  if (/^[a-f0-9]{64}$/.test(claim)) return '#r=' + claim;
  return '';
}

const initialHash = parseInitialHash();
const pendingRef = initialHash.pending;
const pendingSuffix = claimHashSuffix(pendingRef);
let pendingConfirmToken = initialHash.confirm;
let lastSignupPayload = null;
let vaultMode = false;

if (pendingRef) {
  if ($('register-pending')) $('register-pending').hidden = false;
  if ($('register-manual')) $('register-manual').hidden = false;
  if ($('manual-preview')) {
    $('manual-preview').href = '/remise' + pendingSuffix;
    $('manual-preview').hidden = false;
  }
  for (const link of document.querySelectorAll('a[href="/connexion"]')) link.href = '/connexion' + pendingSuffix;
  try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* storage blocked */ }
}
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

function fail(message) {
  error.textContent = message;
  error.hidden = false;
}
function show(node, visible = true) { if (node) node.hidden = !visible; }
function showForm() {
  show($('register-form'));
  show($('register-email-sent'), false);
  show($('register-success'), false);
}

function showEmailSent(result, email) {
  show($('register-form'), false);
  show($('register-email-sent'));
  show($('register-success'), false);
  if ($('email-sent-desc')) {
    $('email-sent-desc').textContent = `Un courriel de confirmation a été envoyé à ${email}. Cliquez sur le lien reçu pour activer votre compte et ouvrir le tableau de bord.`;
  }
  if ($('resend-confirm-status')) $('resend-confirm-status').textContent = '';
  const safeDevUrl = safeHref(result?.devConfirmUrl);
  const hasDev = Boolean(result?.simulated && safeDevUrl);
  show($('email-sent-local'), hasDev);
  const devLink = $('dev-confirm-link');
  if (devLink) {
    devLink.hidden = !hasDev;
    if (hasDev) devLink.href = safeDevUrl;
    else devLink.removeAttribute('href');
  }
}

function success(recoveryKey = '') {
  show($('register-form'), false);
  show($('register-email-sent'), false);
  show($('register-success'));
  $('success-status').textContent = vaultMode
    ? 'L’espace sécurisé de votre pharmacie est prêt. Notez la clé de secours ci-dessous avant d’ouvrir le tableau de bord.'
    : 'Votre compte pharmacie est actif.';
  if (vaultMode && recoveryKey) {
    if ($('register-dashboard-link')) $('register-dashboard-link').hidden = true;
    if ($('register-recovery-box')) $('register-recovery-box').hidden = false;
    if ($('register-recovery-key')) $('register-recovery-key').textContent = recoveryKey;
    if ($('register-recovery-ack')) $('register-recovery-ack').checked = false;
    if ($('register-open-dashboard')) {
      $('register-open-dashboard').hidden = false;
      $('register-open-dashboard').disabled = true;
    }
    $('register-recovery-key')?.focus?.();
    return;
  }
  if ($('register-recovery-box')) $('register-recovery-box').hidden = true;
  if ($('register-open-dashboard')) $('register-open-dashboard').hidden = true;
  if ($('register-dashboard-link')) $('register-dashboard-link').hidden = false;
  if (pendingRef) {
    location.assign('/tableau' + pendingSuffix);
    return;
  }
  $('success-title')?.focus?.();
}

async function confirmTokenFlow(token) {
  if (!token) return false;
  if ($('register-verifying')) {
    $('register-verifying').textContent = 'Confirmation de votre courriel en cours…';
    $('register-verifying').hidden = false;
  }
  const result = await handoffFetch('pharmacy-confirm-email', { token });
  if ($('register-verifying')) $('register-verifying').hidden = true;
  if (result.ok) {
    if (pendingRef) {
      try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* ignore */ }
    }
    location.assign('/tableau' + pendingSuffix);
    return true;
  }
  showForm();
  fail('Lien de confirmation invalide ou expiré. Inscrivez-vous de nouveau pour recevoir un nouveau lien.');
  return false;
}

async function startVaultSignup({ email, password, name, address = '', phone = '', fax = '', termsVersion }) {
  error.hidden = true;
  if ($('register-verifying')) {
    $('register-verifying').textContent = 'Création de l’espace sécurisé de votre pharmacie…';
    $('register-verifying').hidden = false;
  }
  $('register-submit').disabled = true;
  try {
    const [{ detectVaultState, setVaultHandoffSession, setActiveVaultSession, stashPendingClaimRef }, { PharmacyVault }] = await Promise.all([
      import('/vault-adapters.js?v=20261225-oracle1'),
      import('/pharmacy-vault.js?v=20261225-oracle1'),
    ]);
    const state = await detectVaultState();
    const existingMeta = await state.adapter.readMeta();
    if (existingMeta) {
      fail('Un dossier local partagé existe déjà sur ce poste. Connectez-vous pour continuer.');
      $('register-signin')?.focus();
      return;
    }
    const { vault, recoveryKey } = await PharmacyVault.create({
      adapter: state.adapter,
      pharmacy: {
        name: name || 'Ma pharmacie',
        address,
        phone,
        ...(fax ? { fax } : {}),
        email,
        termsVersion,
      },
      passphrase: password,
    });
    await vault.dispatch('pharmacy-settings', { accept: true, callbacks: false });
    vault.lock('handoff');
    const sessionInfo = {
      mode: state.mode,
      secret: password,
      pharmacyName: name || 'Ma pharmacie',
    };
    setVaultHandoffSession(sessionInfo);
    setActiveVaultSession(sessionInfo);
    if (pendingRef) stashPendingClaimRef(pendingRef);
    success(recoveryKey);
  } catch (err) {
    if (err?.message === 'vault-passphrase-too-short' || err?.message === 'passphrase-too-short') {
      fail('Le mot de passe de la pharmacie doit contenir au moins 12 caractères.');
    } else {
      fail('Impossible de créer l’espace de la pharmacie.');
    }
  } finally {
    if ($('register-verifying')) $('register-verifying').hidden = true;
    $('register-submit').disabled = false;
  }
}

async function submitEmailSignup(payload) {
  error.hidden = true;
  if ($('register-verifying')) {
    $('register-verifying').textContent = 'Envoi du courriel de confirmation…';
    $('register-verifying').hidden = false;
  }
  $('register-submit').disabled = true;
  const result = await handoffFetch('pharmacy-signup-email', payload);
  if ($('register-verifying')) $('register-verifying').hidden = true;
  $('register-submit').disabled = false;
  if (result.ok && result.pendingConfirmation) {
    showEmailSent(result, payload.email);
    return;
  }
  if (result.code === 'email-in-use') {
    fail('Ce courriel est déjà utilisé par un compte pharmacie. Connectez-vous.');
    $('register-signin')?.focus();
    return;
  }
  if (result.code === 'wait-before-resend') { fail('Patientez quelques secondes avant de renvoyer un courriel.'); return; }
  if (result.code === 'email-invalid') { fail('Indiquez une adresse courriel valide.'); return; }
  if (result.code === 'password-requirements' || result.code === 'password-too-short') { fail(passwordRuleMessage()); return; }
  if (result.code === 'password-too-long') { fail('Utilisez au plus 128 caractères.'); return; }
  if (result.code === 'password-too-simple') { fail('Ce mot de passe est trop simple.'); return; }
  if (result.code === 'phone-in-use') { fail('Ce numéro de téléphone est déjà associé à un autre compte.'); return; }
  fail('Impossible de créer le compte pour le moment. Réessayez.');
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.hidden = true;
  const password = $('r-password').value;
  if (password && passwordProblem(password)) {
    fail(passwordRuleMessage());
    $('r-password')?.focus();
    return;
  }
  if (!form.reportValidity()) return;
  if (password !== $('r-password-confirm').value) return fail('Les mots de passe ne correspondent pas.');
  if (!$('r-terms').checked) return fail('Vous devez accepter les conditions de participation.');
  const email = $('r-email').value.trim();
  const pharmacyName = ($('r-name')?.value ?? '').trim() || 'Ma pharmacie';
  const termsVersion = $('terms-version')?.textContent?.trim() || '';
  const { address, phone, fax, structured } = collectPharmacyFields();
  if (vaultMode) {
    await startVaultSignup({ email, password, name: pharmacyName, address, phone, fax, termsVersion });
    return;
  }
  lastSignupPayload = {
    email,
    password,
    pharmacyName,
    termsVersion,
    authority: true,
    origin: location.origin,
    ...(pendingRef ? { pendingRef } : {}),
    locale: document.documentElement.lang?.startsWith('en') ? 'en' : 'fr',
    ...(address ? { address } : {}),
    ...(structured ? {
      street: structured.street,
      city: structured.city,
      postalCode: structured.postalCode,
      ...(structured.placeId ? { placeId: structured.placeId } : {}),
    } : {}),
    ...(phone ? { phone } : {}),
    ...(fax ? { fax } : {}),
  };
  await submitEmailSignup(lastSignupPayload);
});

$('resend-confirm-email')?.addEventListener('click', async () => {
  if (!lastSignupPayload) return;
  $('resend-confirm-email').disabled = true;
  const result = await handoffFetch('pharmacy-signup-email', lastSignupPayload);
  $('resend-confirm-email').disabled = false;
  if (result.ok && result.pendingConfirmation) {
    showEmailSent(result, lastSignupPayload.email);
    if ($('resend-confirm-status')) $('resend-confirm-status').textContent = 'Nouveau courriel de confirmation envoyé.';
  } else if (result.code === 'wait-before-resend') {
    if ($('resend-confirm-status')) $('resend-confirm-status').textContent = 'Patientez quelques secondes avant de demander un autre courriel.';
  } else {
    if ($('resend-confirm-status')) $('resend-confirm-status').textContent = 'Impossible de renvoyer le courriel.';
  }
});

$('dev-confirm-link')?.addEventListener('click', async (event) => {
  const href = $('dev-confirm-link')?.getAttribute('href') || '';
  const m = /#confirm=([a-f0-9]{64})/.exec(href);
  if (!m) return;
  event.preventDefault();
  await confirmTokenFlow(m[1]);
});

$('register-signin')?.addEventListener('click', () => {
  if (pendingRef) { try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* storage blocked */ } }
});
$('register-recovery-copy')?.addEventListener('click', async () => {
  const key = $('register-recovery-key')?.textContent ?? '';
  if (!key) return;
  try {
    await navigator.clipboard.writeText(key);
    if ($('success-status')) $('success-status').textContent = 'Clé de récupération copiée.';
  } catch { /* ignore */ }
});
$('register-recovery-ack')?.addEventListener('change', () => {
  if ($('register-open-dashboard')) $('register-open-dashboard').disabled = !$('register-recovery-ack')?.checked;
});
$('register-open-dashboard')?.addEventListener('click', () => {
  if ($('register-recovery-key')) $('register-recovery-key').textContent = '';
  if (pendingRef) {
    try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* storage blocked */ }
  }
  location.assign('/tableau' + pendingSuffix);
});

globalThis.addEventListener?.('hashchange', () => {
  const next = parseInitialHash();
  if (next.confirm && !vaultMode) void confirmTokenFlow(next.confirm);
});

async function checkWorkerRelay() {
  try {
    const cc = await fetch('/relay/v1/client-config', { cache: 'no-store' });
    if (!cc.ok) return { hasWorkerRelay: false, localFirst: false };
    const json = await cc.json().catch(() => null);
    if (json?.localFirst === true && json?.pharmacyIntake !== true) {
      return { hasWorkerRelay: false, localFirst: true };
    }
    return {
      hasWorkerRelay: Boolean(json && (json.ok === true || typeof json.pharmacyIntake === 'boolean')),
      localFirst: false,
    };
  } catch {
    return { hasWorkerRelay: false, localFirst: false };
  }
}

async function init() {
  fetch('/relay/v1/terms', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .then((response) => (response.ok ? response.json() : null))
    .then((answer) => {
      const el = $('terms-version');
      const nextVersion = typeof answer?.terms?.version === 'string' ? answer.terms.version.trim() : '';
      const currentVersion = (el?.textContent ?? '').trim();
      if (el && nextVersion && !nextVersion.includes('draft') && (!currentVersion || nextVersion >= currentVersion)) {
        el.textContent = nextVersion;
      }
    })
    .catch(() => { /* the form still validates locally */ });
  const { hasWorkerRelay, localFirst } = await checkWorkerRelay();
  const config = localFirst
    ? { ok: false, localFirst: true }
    : await handoffFetch('pharmacy-config');
  if (config.ok) {
    if (pendingConfirmToken) {
      const tok = pendingConfirmToken;
      pendingConfirmToken = null;
      await confirmTokenFlow(tok);
      return;
    }
    showForm();
    return;
  }
  if (!String(location?.protocol ?? '').startsWith('http') || (!config.localFirst && hasWorkerRelay)) {
    show($('register-closed'));
    return;
  }
  try {
    const { detectVaultState, stashPendingClaimRef } = await import('/vault-adapters.js?v=20261225-oracle1');
    await detectVaultState({ includeMeta: false });
    vaultMode = true;
    if (pendingRef) stashPendingClaimRef(pendingRef);
    show($('register-form'), false);
    if ($('register-no-account-banner')) $('register-no-account-banner').hidden = false;
    if ($('register-direct-tableau')) $('register-direct-tableau').href = '/tableau' + pendingSuffix;
    for (const link of document.querySelectorAll('a[href^="/connexion"]')) {
      link.href = '/connexion' + pendingSuffix;
    }
  } catch {
    show($('register-closed'));
  }
}
void init();
