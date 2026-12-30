import { handoffFetch } from '/consultation-handoff.js?v=20261228-w5';

const $ = (id) => document.getElementById(id);

function parsePendingClaimFromLocation() {
  try {
    const h = new URLSearchParams(String(location.hash ?? '').replace(/^#/, ''));
    const q = (h.get('q') ?? '').trim();
    if (q.startsWith('PSQ1:')) return q;
    const v = (h.get('v') ?? '').trim();
    if (v.startsWith('PSV1:')) return v;
    const r = (h.get('r') ?? '').trim();
    if (/^[a-f0-9]{64}$/.test(r)) return r;
  } catch { /* ignore */ }
  try {
    const stored = String(sessionStorage.getItem('ps_pending_claim_ref') ?? '').trim();
    if (stored.startsWith('PSQ1:') || stored.startsWith('PSV1:') || /^[a-f0-9]{64}$/.test(stored)) return stored;
  } catch { /* storage blocked */ }
  return null;
}

function claimHashSuffix(claim) {
  if (!claim) return '';
  if (claim.startsWith('PSQ1:')) return '#q=' + encodeURIComponent(claim);
  if (claim.startsWith('PSV1:')) return '#v=' + encodeURIComponent(claim);
  if (/^[a-f0-9]{64}$/.test(claim)) return '#r=' + claim;
  return '';
}

function parseResetTokenFromLocation() {
  try {
    const h = new URLSearchParams(String(location.hash ?? '').replace(/^#/, ''));
    const token = (h.get('reset') ?? '').trim();
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

const pendingRef = parsePendingClaimFromLocation();
const resetToken = parseResetTokenFromLocation();
const pendingSuffix = claimHashSuffix(pendingRef);
const switchPharmacy = new URLSearchParams(location.search).get('switch') === '1';
if (pendingRef) {
  try { sessionStorage.setItem('ps_pending_claim_ref', pendingRef); } catch { /* storage blocked */ }
}
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
if (pendingRef) {
  $('connexion-pending').hidden = false;
  // The signup path must not drop the pending claim when storage is unavailable.
  for (const link of document.querySelectorAll('a[href="/inscription"]')) link.href = '/inscription' + pendingSuffix;
}
let fixtures = false;
let vaultMode = false;
let remoteMode = false;
let activeResetToken = resetToken;
let pendingRemoteMfa = null;

const REMOTE_DEFAULT_IDLE_MS = 15 * 60_000;
const REMOTE_MAX_IDLE_MS = 60 * 60_000;

function normalizePhoneDigits(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits;
}

async function submitVaultSignin(error) {
  $('login-password').required = true;
  if (!$('connexion-form').reportValidity()) return;
  $('login-submit').disabled = true;
  try {
    const [{ detectVaultState, SharedDirectoryAdapter, setVaultHandoffSession, setActiveVaultSession, stashPendingClaimRef }, { PharmacyVault }] = await Promise.all([
      import('/vault-adapters.js?v=20261230-idle15'),
      import('/pharmacy-vault.js?v=20261228-w6'),
    ]);
    const state = await detectVaultState();
    let targetAdapter = state.adapter;
    let targetMode = state.mode;
    let meta = state.meta ?? (await targetAdapter.readMeta().catch(() => null));

    if (state.mode !== 'lan' && state.savedFolderHandle) {
      try {
        const folderAdapter = new SharedDirectoryAdapter(state.savedFolderHandle);
        const granted = await folderAdapter.reconnect();
        if (granted) {
          const folderMeta = await folderAdapter.readMeta().catch(() => null);
          if (folderMeta) {
            targetAdapter = folderAdapter;
            targetMode = 'folder';
            meta = folderMeta;
          }
        }
      } catch { /* fall back to detected adapter */ }
    }

    if (!meta) {
      error.textContent = 'Aucun dossier local partagé n’est encore configuré sur ce poste. Inscrivez votre pharmacie ou ouvrez votre dossier local partagé dans le tableau de bord.';
      error.hidden = false;
      $('login-error').focus?.();
      return;
    }
    const typedId = $('login-phone').value.trim();
    const pharm = meta.pharmacy ?? {};
    const expectedPhone = normalizePhoneDigits(pharm.phone);
    const expectedEmail = String(pharm.email ?? '').trim().toLowerCase();
    const typedPhone = normalizePhoneDigits(typedId);
    const typedEmail = typedId.toLowerCase();
    const hasIdentifiers = Boolean(expectedPhone || expectedEmail);
    const matchesId = !hasIdentifiers
      || (expectedPhone && typedPhone && typedPhone === expectedPhone)
      || (expectedEmail && typedEmail && typedEmail === expectedEmail);
    if (!matchesId) {
      error.textContent = 'Identifiant ou mot de passe incorrect.';
      error.hidden = false;
      $('login-error').focus?.();
      return;
    }
    const secret = $('login-password').value;
    const vault = await PharmacyVault.unlock({ adapter: targetAdapter, secret });
    vault.lock('handoff');
    const sessionInfo = { mode: targetMode, secret, pharmacyName: pharm.name ?? '' };
    setVaultHandoffSession(sessionInfo);
    setActiveVaultSession(sessionInfo);
    if (pendingRef) stashPendingClaimRef(pendingRef);
    location.assign('/tableau' + pendingSuffix);
  } catch {
    error.textContent = 'Identifiant ou mot de passe incorrect.';
    error.hidden = false;
    $('login-error').focus?.();
  } finally {
    $('login-submit').disabled = false;
  }
}

async function finishRemoteUnlock({
  secret,
  RemoteCloudAdapter,
  unlockVaultMeta,
  readIdlePrefs,
  setVaultHandoffSession,
  setActiveVaultSession,
  stashPendingClaimRef,
}) {
  const adapter = new RemoteCloudAdapter();
  const meta = await adapter.readMeta();
  if (!meta) throw new Error('vault-not-initialized');
  await unlockVaultMeta(meta, secret);
  const savedIdle = Number(readIdlePrefs(meta.vaultId).idleTimeoutMs ?? 0);
  const idleTimeoutMs = savedIdle > 0 ? Math.min(savedIdle, REMOTE_MAX_IDLE_MS) : REMOTE_DEFAULT_IDLE_MS;
  const pharmacyName = meta.pharmacy?.name ?? '';
  const sessionInfo = { mode: 'remote', secret, direct: false, pharmacyName, idleTimeoutMs };
  setVaultHandoffSession(sessionInfo);
  setActiveVaultSession(sessionInfo);
  if (pendingRef) stashPendingClaimRef(pendingRef);
  location.assign('/tableau' + pendingSuffix);
}

function showRemoteMfaForm(loginData) {
  if ($('connexion-form')) $('connexion-form').hidden = true;
  if ($('reset-request-panel')) $('reset-request-panel').hidden = true;
  if ($('reset-confirm-form')) $('reset-confirm-form').hidden = true;
  if ($('remote-mfa-form')) $('remote-mfa-form').hidden = false;
  if ($('remote-mfa-error')) {
    $('remote-mfa-error').textContent = '';
    $('remote-mfa-error').hidden = true;
  }
  if ($('remote-mfa-status')) $('remote-mfa-status').textContent = '';
  if ($('remote-mfa-code')) $('remote-mfa-code').value = '';
  if ($('remote-mfa-trust-device')) $('remote-mfa-trust-device').checked = false;
  if ($('remote-mfa-dev-code')) {
    if (loginData?.devCode) {
      const isEn = document.documentElement?.lang?.startsWith('en');
      $('remote-mfa-dev-code').textContent = isEn
        ? `Local mode: verification code ${loginData.devCode}`
        : `Mode local : code de vérification ${loginData.devCode}`;
      $('remote-mfa-dev-code').hidden = false;
    } else {
      $('remote-mfa-dev-code').textContent = '';
      $('remote-mfa-dev-code').hidden = true;
    }
  }
  $('remote-mfa-code')?.focus?.();
}

async function submitRemoteSignin(error) {
  $('login-password').required = true;
  if (!$('connexion-form').reportValidity()) return;
  $('login-submit').disabled = true;
  const isEn = Boolean(document.documentElement?.lang?.startsWith('en'));
  try {
    const [{ normalizeRemoteEmail, deriveRemoteAuthKey, unlockVaultMeta }, {
      RemoteCloudAdapter, setVaultHandoffSession, setActiveVaultSession, stashPendingClaimRef, readIdlePrefs,
    }] = await Promise.all([
      import('/relay/v1/vault-crypto.js'),
      import('/vault-adapters.js?v=20261230-idle15'),
    ]);
    let email = '';
    try {
      email = normalizeRemoteEmail($('login-phone').value);
    } catch {
      error.textContent = isEn ? 'Enter a valid email address.' : 'Indiquez une adresse courriel valide.';
      error.hidden = false;
      $('login-phone')?.focus?.();
      return;
    }
    const secret = $('login-password').value;
    const paramsRes = await fetch('/api/remote-vault/auth-params', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const paramsData = await paramsRes.json().catch(() => null);
    if (!paramsRes.ok || !paramsData?.authSalt) {
      if (paramsRes.status === 429 || paramsData?.code === 'rate-limited') {
        error.textContent = isEn
          ? 'Too many requests — wait a few seconds and try again.'
          : 'Trop de requêtes — patientez quelques secondes avant de réessayer.';
      } else {
        error.textContent = isEn ? 'Remote sign-in service is unavailable.' : 'Service de connexion à distance indisponible.';
      }
      error.hidden = false;
      return;
    }
    const clientAuthKey = await deriveRemoteAuthKey({
      email,
      passphrase: secret,
      authSalt: paramsData.authSalt,
    });
    const loginRes = await fetch('/api/remote-vault/login', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, clientAuthKey, locale: isEn ? 'en' : 'fr' }),
    });
    const loginData = await loginRes.json().catch(() => null);
    if (!loginRes.ok || !loginData?.ok) {
      const msgMap = isEn
        ? {
            'signin-locked': 'Too many attempts. Wait a few minutes before trying again.',
            'wait-before-resend': 'Wait a few minutes before requesting another verification code.',
            'email-unavailable': 'Verification email sending is currently unavailable.',
          }
        : {
            'signin-locked': 'Trop de tentatives. Attendez quelques minutes avant de réessayer.',
            'wait-before-resend': 'Patientez quelques minutes avant de demander un nouveau code de vérification.',
            'email-unavailable': 'L’envoi du code par courriel n’est pas disponible actuellement.',
          };
      error.textContent = msgMap[loginData?.code]
        ?? (isEn ? 'Incorrect email or password.' : 'Courriel ou mot de passe incorrect.');
      error.hidden = false;
      $('login-error').focus?.();
      return;
    }

    if (loginData.mfaRequired) {
      pendingRemoteMfa = {
        email,
        secret,
        clientAuthKey,
        challengeId: String(loginData.challengeId ?? ''),
      };
      if ($('login-password')) $('login-password').value = '';
      showRemoteMfaForm(loginData);
      return;
    }

    await finishRemoteUnlock({
      secret,
      RemoteCloudAdapter,
      unlockVaultMeta,
      readIdlePrefs,
      setVaultHandoffSession,
      setActiveVaultSession,
      stashPendingClaimRef,
    });
  } catch {
    error.textContent = isEn ? 'Incorrect email or password.' : 'Courriel ou mot de passe incorrect.';
    error.hidden = false;
    $('login-error').focus?.();
  } finally {
    $('login-submit').disabled = false;
  }
}

$('connexion-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('login-error');
  error.hidden = true;
  if (remoteMode) {
    await submitRemoteSignin(error);
    return;
  }
  if (vaultMode) {
    await submitVaultSignin(error);
    return;
  }
  const bypass = fixtures && $('login-phone').value.replace(/\D/g, '') === '5141111111';
  $('login-password').required = !bypass;
  if (!$('connexion-form').reportValidity()) return;
  $('login-submit').disabled = true;
  const result = await handoffFetch('pharmacy-signin', {
    phone: $('login-phone').value.trim(), password: $('login-password').value,
  });
  $('login-submit').disabled = false;
  if (result.ok) {
    // The dashboard reads and scrubs the validated fragment; keep it when storage was blocked in this browser.
    location.assign('/tableau' + pendingSuffix);
    return;
  }
  error.textContent = result.code === 'signin-locked'
    ? 'Trop de tentatives. Attendez quelques minutes avant de réessayer.'
    : 'Numéro ou mot de passe incorrect.';
  error.hidden = false;
  $('login-error').focus?.();
});

function showSigninForm() {
  if ($('connexion-form')) $('connexion-form').hidden = false;
  if ($('remote-mfa-form')) $('remote-mfa-form').hidden = true;
  if ($('reset-request-panel')) $('reset-request-panel').hidden = true;
  if ($('reset-confirm-form')) $('reset-confirm-form').hidden = true;
}

$('remote-mfa-form')?.addEventListener?.('submit', async (event) => {
  event.preventDefault();
  if (!pendingRemoteMfa) return showSigninForm();
  const isEn = Boolean(document.documentElement?.lang?.startsWith('en'));
  const errEl = $('remote-mfa-error');
  const statusEl = $('remote-mfa-status');
  if (errEl) errEl.hidden = true;
  if (statusEl) statusEl.textContent = '';

  const code = String($('remote-mfa-code')?.value ?? '').trim();
  if (!/^\d{6}$/.test(code)) {
    if (errEl) {
      errEl.textContent = isEn ? 'Enter the 6-digit verification code.' : 'Entrez le code de vérification à 6 chiffres.';
      errEl.hidden = false;
    }
    $('remote-mfa-code')?.focus?.();
    return;
  }

  if ($('remote-mfa-submit')) $('remote-mfa-submit').disabled = true;
  try {
    const res = await fetch('/api/remote-vault/login/verify', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: pendingRemoteMfa.email,
        challengeId: pendingRemoteMfa.challengeId,
        code,
        trustDevice: Boolean($('remote-mfa-trust-device')?.checked),
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      const msgMap = isEn
        ? {
            'code-expired': 'Code expired. Click "Resend code".',
            'code-locked': 'Too many invalid codes. Click "Resend code".',
            'rate-limited': 'Too many attempts. Wait a moment before trying again.',
          }
        : {
            'code-expired': 'Code expiré. Cliquez sur « Renvoyer le code ».',
            'code-locked': 'Trop de codes invalides. Cliquez sur « Renvoyer le code ».',
            'rate-limited': 'Trop de tentatives. Patientez un instant.',
          };
      if (errEl) {
        errEl.textContent = msgMap[data?.code] ?? (isEn ? 'Invalid verification code.' : 'Code de vérification invalide.');
        errEl.hidden = false;
      }
      $('remote-mfa-code')?.focus?.();
      return;
    }

    const secret = pendingRemoteMfa.secret;
    pendingRemoteMfa = null;
    if ($('remote-mfa-code')) $('remote-mfa-code').value = '';
    const [{ unlockVaultMeta }, { RemoteCloudAdapter, setVaultHandoffSession, setActiveVaultSession, stashPendingClaimRef, readIdlePrefs }] = await Promise.all([
      import('/relay/v1/vault-crypto.js'),
      import('/vault-adapters.js?v=20261230-idle15'),
    ]);
    await finishRemoteUnlock({
      secret,
      RemoteCloudAdapter,
      unlockVaultMeta,
      readIdlePrefs,
      setVaultHandoffSession,
      setActiveVaultSession,
      stashPendingClaimRef,
    });
  } catch {
    if (errEl) {
      errEl.textContent = isEn ? 'Unable to open your pharmacy workspace.' : 'Impossible d’ouvrir le tableau de bord.';
      errEl.hidden = false;
    }
  } finally {
    if ($('remote-mfa-submit')) $('remote-mfa-submit').disabled = false;
  }
});

$('remote-mfa-resend')?.addEventListener?.('click', async () => {
  if (!pendingRemoteMfa) return;
  const isEn = Boolean(document.documentElement?.lang?.startsWith('en'));
  const errEl = $('remote-mfa-error');
  const statusEl = $('remote-mfa-status');
  if (errEl) errEl.hidden = true;
  if ($('remote-mfa-resend')) $('remote-mfa-resend').disabled = true;
  try {
    const res = await fetch('/api/remote-vault/login', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: pendingRemoteMfa.email,
        clientAuthKey: pendingRemoteMfa.clientAuthKey,
        locale: isEn ? 'en' : 'fr',
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.challengeId) {
      if (errEl) {
        errEl.textContent = data?.code === 'wait-before-resend'
          ? (isEn ? 'Wait a few minutes before requesting another code.' : 'Patientez quelques minutes avant de demander un autre code.')
          : (isEn ? 'Unable to send a new code right now.' : 'Impossible d’envoyer un nouveau code pour le moment.');
        errEl.hidden = false;
      }
      return;
    }
    pendingRemoteMfa.challengeId = String(data.challengeId);
    if ($('remote-mfa-dev-code')) {
      if (data.devCode) {
        $('remote-mfa-dev-code').textContent = isEn
          ? `Local mode: verification code ${data.devCode}`
          : `Mode local : code de vérification ${data.devCode}`;
        $('remote-mfa-dev-code').hidden = false;
      } else {
        $('remote-mfa-dev-code').hidden = true;
      }
    }
    if (statusEl) {
      statusEl.textContent = isEn ? 'A new verification code has been sent.' : 'Un nouveau code de vérification vient d’être envoyé.';
    }
    $('remote-mfa-code')?.focus?.();
  } finally {
    if ($('remote-mfa-resend')) $('remote-mfa-resend').disabled = false;
  }
});

$('remote-mfa-back')?.addEventListener?.('click', () => {
  pendingRemoteMfa = null;
  if ($('remote-mfa-code')) $('remote-mfa-code').value = '';
  if ($('remote-mfa-dev-code')) $('remote-mfa-dev-code').hidden = true;
  if ($('remote-mfa-error')) $('remote-mfa-error').hidden = true;
  if ($('remote-mfa-status')) $('remote-mfa-status').textContent = '';
  showSigninForm();
  $('login-password')?.focus?.();
});

function showResetRequest() {
  const localOrRemote = vaultMode || remoteMode;
  if ($('connexion-form')) $('connexion-form').hidden = true;
  if ($('reset-confirm-form')) $('reset-confirm-form').hidden = true;
  if ($('reset-request-panel')) $('reset-request-panel').hidden = false;
  if ($('reset-vault-note')) $('reset-vault-note').hidden = !localOrRemote;
  if ($('reset-request-form')) $('reset-request-form').hidden = localOrRemote;
  if ($('reset-vault-tableau-link')) {
    $('reset-vault-tableau-link').hidden = !localOrRemote;
    $('reset-vault-tableau-link').href = '/tableau' + pendingSuffix;
  }
  if ($('reset-request-status')) $('reset-request-status').textContent = '';
  if (localOrRemote) {
    $('reset-vault-tableau-link')?.focus?.();
  } else if ($('reset-identifier')) {
    if (!$('reset-identifier').value && $('login-phone')?.value) $('reset-identifier').value = $('login-phone').value.trim();
    $('reset-identifier').focus?.();
  }
}

function showResetConfirm() {
  if ($('connexion-form')) $('connexion-form').hidden = true;
  if ($('reset-request-panel')) $('reset-request-panel').hidden = true;
  if ($('reset-confirm-form')) $('reset-confirm-form').hidden = false;
  if ($('reset-confirm-error')) $('reset-confirm-error').hidden = true;
  if ($('reset-confirm-status')) $('reset-confirm-status').textContent = '';
  $('reset-new-password')?.focus?.();
}

$('forgot-password-toggle')?.addEventListener?.('click', showResetRequest);
$('reset-request-cancel')?.addEventListener?.('click', () => {
  showSigninForm();
  $('login-phone')?.focus?.();
});

$('reset-request-form')?.addEventListener?.('submit', async (event) => {
  event.preventDefault();
  const identifier = $('reset-identifier')?.value.trim() ?? '';
  const status = $('reset-request-status');
  if (!identifier) {
    if (status) status.textContent = 'Indiquez votre numéro de téléphone ou courriel.';
    $('reset-identifier')?.focus?.();
    return;
  }
  if ($('reset-request-submit')) $('reset-request-submit').disabled = true;
  const reply = await handoffFetch('pharmacy-password-reset-request', {
    identifier,
    origin: location.origin,
    locale: document.documentElement?.lang === 'en' ? 'en' : 'fr',
  });
  if ($('reset-request-submit')) $('reset-request-submit').disabled = false;
  if (!status) return;
  if (reply?.ok) {
    status.textContent = 'Si un courriel est associé à ce compte pharmacie, un lien de réinitialisation vient d’être envoyé par contact@pharmasoins.ca.';
  } else {
    status.textContent = reply?.code === 'email-unavailable'
      ? 'L’envoi de courriel n’est pas activé actuellement.'
      : 'Impossible d’envoyer le lien pour le moment. Réessayez.';
  }
});

$('reset-confirm-form')?.addEventListener?.('submit', async (event) => {
  event.preventDefault();
  const errEl = $('reset-confirm-error');
  const status = $('reset-confirm-status');
  if (errEl) errEl.hidden = true;
  const password = $('reset-new-password')?.value ?? '';
  const confirm = $('reset-new-password-confirm')?.value ?? '';
  const failReset = (msg) => {
    if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
    else if (status) status.textContent = msg;
  };
  if (password.length < 8) return failReset('Utilisez au moins 8 caractères.');
  if (password.length > 128) return failReset('Utilisez au plus 128 caractères.');
  if (!/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) {
    return failReset('Le mot de passe doit inclure au moins une majuscule, un chiffre et un symbole.');
  }
  if (password !== confirm) return failReset('Les mots de passe ne correspondent pas.');
  if (!activeResetToken) return failReset('Lien de réinitialisation invalide.');
  if ($('reset-confirm-submit')) $('reset-confirm-submit').disabled = true;
  const reply = await handoffFetch('pharmacy-password-reset-confirm', { token: activeResetToken, password });
  if ($('reset-confirm-submit')) $('reset-confirm-submit').disabled = false;
  if (reply?.ok) {
    activeResetToken = null;
    if ($('reset-new-password')) $('reset-new-password').value = '';
    if ($('reset-new-password-confirm')) $('reset-new-password-confirm').value = '';
    if ($('login-password')) $('login-password').value = '';
    showSigninForm();
    if ($('login-status')) $('login-status').textContent = 'Mot de passe mis à jour. Connectez-vous avec votre nouveau mot de passe.';
    $('login-phone')?.focus?.();
    return;
  }
  if (reply?.code === 'password-too-simple') return failReset('Ce mot de passe est trop simple.');
  if (reply?.code === 'password-requirements') {
    return failReset('Le mot de passe doit contenir au moins 8 caractères, dont une majuscule, un chiffre et un symbole.');
  }
  if (reply?.code === 'password-too-short') return failReset('Utilisez au moins 8 caractères.');
  if (reply?.code === 'password-too-long') return failReset('Utilisez au plus 128 caractères.');
  failReset('Ce lien est invalide ou expiré. Demandez un nouveau lien.');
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
  const { hasWorkerRelay, localFirst } = await checkWorkerRelay();
  const config = localFirst
    ? { ok: false, localFirst: true }
    : await handoffFetch('pharmacy-config');
  if (config.ok) {
    fixtures = config.fixtures === true;
    if ($('connexion-vault-hint')) $('connexion-vault-hint').hidden = true;
    if (activeResetToken) showResetConfirm();
    else showSigninForm();
    return;
  }
  if (!String(location?.protocol ?? '').startsWith('http') || (!config.localFirst && hasWorkerRelay)) {
    $('connexion-closed').hidden = false;
    return;
  }
  for (const link of document.querySelectorAll('a[href^="/inscription"]')) link.hidden = true;
  try {
    const { detectVaultState, RemoteCloudAdapter, stashPendingClaimRef, clearActiveVaultSession, takeVaultHandoffSession } = await import('/vault-adapters.js?v=20261230-idle15');
    const [remoteStatus, state] = await Promise.all([
      RemoteCloudAdapter.status(),
      detectVaultState(),
    ]);
    if (remoteStatus?.configured) {
      const isEn = Boolean(document.documentElement?.lang?.startsWith('en'));
      if (switchPharmacy) {
        await fetch('/api/remote-vault/logout', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ forgetDevice: true }),
        }).catch(() => null);
        try { clearActiveVaultSession?.(); } catch { /* optional */ }
        try { takeVaultHandoffSession?.(); } catch { /* optional */ }
        try {
          const cleanUrl = new URL(location.href);
          cleanUrl.searchParams.delete('switch');
          history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        } catch { /* ignore */ }
        if ($('connexion-trusted-device-banner')) $('connexion-trusted-device-banner').hidden = true;
        if ($('login-status')) {
          $('login-status').textContent = isEn
            ? 'Remote session signed out and this browser was forgotten — sign in to another pharmacy.'
            : 'Session distante fermée et appareil oublié — connectez-vous à une autre pharmacie.';
        }
      } else {
        if (remoteStatus.authenticated === true) {
          if (pendingRef) stashPendingClaimRef(pendingRef);
          location.replace('/tableau' + pendingSuffix);
          return;
        }
        if (state.hasMeta && state.meta?.accessMode === 'direct') {
          if (pendingRef) stashPendingClaimRef(pendingRef);
          location.replace('/tableau' + pendingSuffix);
          return;
        }
        if (remoteStatus.trustedDevice === true && $('connexion-trusted-device-banner')) {
          $('connexion-trusted-device-banner').hidden = false;
        }
      }
      document.body.dataset.remoteAuth = '1';
      remoteMode = true;
      vaultMode = false;
      if ($('title')) $('title').textContent = isEn ? 'Remote access — Pharmacy' : 'Accès à distance — Pharmacie';
      const phoneLabel = document.querySelector('label[for="login-phone"]');
      if (phoneLabel) phoneLabel.textContent = isEn ? 'Remote access email' : 'Courriel de connexion à distance';
      if ($('login-phone')) {
        $('login-phone').type = 'email';
        $('login-phone').inputMode = 'email';
        $('login-phone').autocomplete = 'email';
      }
      if ($('connexion-vault-hint')) $('connexion-vault-hint').hidden = true;
      if ($('connexion-remote-lab-hint')) {
        const hint = $('connexion-remote-lab-hint');
        hint.replaceChildren();
        hint.append(isEn ? 'On a pharmacy workstation? ' : 'Sur un poste de la pharmacie ? ');
        const link = document.createElement('a');
        link.href = '/tableau' + pendingSuffix;
        link.textContent = isEn ? 'Open shared local folder →' : 'Ouvrir le dossier local partagé →';
        hint.append(link);
        hint.hidden = false;
      }
      if ($('connexion-remote-setup-guide')) {
        $('connexion-remote-setup-guide').hidden = false;
      }
      showSigninForm();
      return;
    }
    vaultMode = true;
    if (!state.hasMeta || state.meta?.accessMode === 'direct') {
      if (pendingRef) stashPendingClaimRef(pendingRef);
      location.replace('/tableau' + pendingSuffix);
      return;
    }
    if ($('connexion-vault-hint')) {
      const hint = $('connexion-vault-hint');
      hint.replaceChildren();
      if (state.savedFolderHandle && state.mode !== 'lan') {
        const folderLabel = state.savedFolderHandle.name || 'Pharmasoins';
        hint.textContent = `Dossier local partagé (${folderLabel}) protégé par mot de passe. Entrez votre mot de passe ou `;
      } else {
        hint.textContent = 'Votre dossier local partagé est protégé par mot de passe. Entrez votre mot de passe ou ';
      }
      const link = document.createElement('a');
      link.href = '/tableau' + pendingSuffix;
      link.textContent = 'ouvrez directement depuis le sélecteur de dossier →';
      hint.append(link);
      hint.hidden = false;
    }
    showSigninForm();
  } catch {
    $('connexion-closed').hidden = false;
  }
}
$('connexion-forget-device-btn')?.addEventListener?.('click', async () => {
  const btn = $('connexion-forget-device-btn');
  const isEn = Boolean(document.documentElement?.lang?.startsWith('en'));
  if (btn) btn.disabled = true;
  try {
    await fetch('/api/remote-vault/logout', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ forgetDevice: true }),
    }).catch(() => null);
    if ($('connexion-trusted-device-banner')) $('connexion-trusted-device-banner').hidden = true;
    if ($('login-phone')) $('login-phone').value = '';
    if ($('login-password')) $('login-password').value = '';
    if ($('login-status')) {
      $('login-status').textContent = isEn
        ? 'This browser has been forgotten — sign in to another pharmacy.'
        : 'Cet appareil a été oublié — connectez-vous à une autre pharmacie.';
    }
    $('login-phone')?.focus?.();
  } finally {
    if (btn) btn.disabled = false;
  }
});

void init();
