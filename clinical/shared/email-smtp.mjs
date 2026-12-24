// Minimal zero-dependency generic SMTP adapter (server-side only; SELF_HOSTED_MODE=true required).
// Uses lazy dynamic imports for node:net / node:tls so static/Workers bundlers stay clean.
// Enforces header-injection protection and zero-PHI message content before connecting.
import { validateZeroPhiSmsContent } from './sms/index.mjs';

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const CRLF_RE = /[\r\n]/;

function clean(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function extractAddr(raw) {
  const s = clean(raw);
  const bracket = /<([^<>]+)>/.exec(s);
  return clean(bracket ? bracket[1] : s);
}

function safeFromHeader(raw) {
  const s = clean(raw);
  if (!s || CRLF_RE.test(s)) return '';
  const addr = extractAddr(s);
  if (!EMAIL_RE.test(addr)) return '';
  return s;
}

export function isSelfHostedMode(env) {
  return String(env?.SELF_HOSTED_MODE ?? '').trim().toLowerCase() === 'true';
}

export function smtpConfigured(env) {
  const host = clean(env?.SMTP_HOST);
  const from = safeFromHeader(env?.SMTP_FROM);
  return Boolean(host && !CRLF_RE.test(host) && from);
}

export function smtpSelfHostedReady(env) {
  return isSelfHostedMode(env) && smtpConfigured(env);
}

export function smtpConfigReason(env) {
  if (!isSelfHostedMode(env)) return 'self-hosted-only';
  return smtpConfigured(env) ? null : 'missing-configuration';
}

function readSmtpConfig(env) {
  const secure = String(env?.SMTP_SECURE ?? '').trim().toLowerCase() === 'true';
  const rawPort = Number(env?.SMTP_PORT);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
    ? rawPort
    : (secure ? 465 : 587);
  return {
    host: clean(env?.SMTP_HOST),
    port,
    secure,
    user: clean(env?.SMTP_USER),
    pass: typeof env?.SMTP_PASS === 'string' ? env.SMTP_PASS : '',
    fromHeader: safeFromHeader(env?.SMTP_FROM),
    fromAddr: extractAddr(env?.SMTP_FROM),
  };
}

function dotStuff(text) {
  return String(text ?? '').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function buildMimeMessage({ fromHeader, toAddr, subject, text, html }) {
  const headers = [
    `From: ${fromHeader}`,
    `To: <${toAddr}>`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];
  if (html) {
    const boundary = `ps-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    return [
      ...headers,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      dotStuff(text),
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      dotStuff(html),
      `--${boundary}--`,
      '',
    ].join('\r\n');
  }
  headers.push('Content-Type: text/plain; charset=utf-8');
  headers.push('Content-Transfer-Encoding: 8bit');
  return [...headers, '', dotStuff(text), ''].join('\r\n');
}

function createLineReader(socket, timeoutMs) {
  let buffer = '';
  const queue = [];
  let pending = null;
  let closed = false;
  let timer = null;

  const fail = (err) => {
    if (pending) {
      const p = pending;
      pending = null;
      if (timer) clearTimeout(timer);
      p.reject(err);
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (pending) {
        const p = pending;
        pending = null;
        if (timer) clearTimeout(timer);
        p.resolve(line);
      } else {
        queue.push(line);
      }
    }
  });
  socket.on('error', (err) => fail(err));
  socket.on('close', () => {
    closed = true;
    fail(new Error('smtp-socket-closed'));
  });

  const nextLine = () => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.reject(new Error('smtp-socket-closed'));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      timer = setTimeout(() => fail(new Error('smtp-timeout')), timeoutMs);
    });
  };

  return {
    async readResponse() {
      const lines = [];
      let code = 0;
      for (let i = 0; i < 40; i += 1) {
        const line = await nextLine();
        lines.push(line);
        const m = /^(\d{3})([ -])/.exec(line);
        if (m) {
          code = Number(m[1]);
          if (m[2] === ' ') break;
        }
      }
      return { code, lines };
    },
  };
}

function writeCmd(socket, data) {
  return new Promise((resolve, reject) => {
    socket.write(data, 'utf8', (err) => (err ? reject(err) : resolve()));
  });
}

async function openSocket({ host, port, secure, connectImpl, upgradeTlsImpl, timeoutMs }) {
  if (typeof connectImpl === 'function') {
    const socket = await connectImpl({ host, port, secure, timeoutMs });
    return { socket, upgradeTls: upgradeTlsImpl || null };
  }
  const netModName = ['node', 'net'].join(':');
  const tlsModName = ['node', 'tls'].join(':');
  const net = await import(netModName);
  const tls = await import(tlsModName);
  const socket = await new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(new Error('smtp-timeout')); reject(new Error('smtp-timeout')); }, timeoutMs);
    s.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(t); resolve(s); });
    s.once('error', (err) => { clearTimeout(t); reject(err); });
  });
  const upgradeTls = (rawSocket) => new Promise((resolve, reject) => {
    const upgraded = tls.connect({ socket: rawSocket, servername: host });
    const t = setTimeout(() => { upgraded.destroy(new Error('smtp-timeout')); reject(new Error('smtp-timeout')); }, timeoutMs);
    upgraded.once('secureConnect', () => { clearTimeout(t); resolve(upgraded); });
    upgraded.once('error', (err) => { clearTimeout(t); reject(err); });
  });
  return { socket, upgradeTls };
}

export async function sendSmtpEmail(env, {
  to, subject, text, html = '',
} = {}, {
  connectImpl = null,
  upgradeTlsImpl = null,
  timeoutMs = 15_000,
} = {}) {
  const toAddr = clean(to);
  const cleanSubject = clean(subject);
  const cleanText = String(text ?? '').trim();
  if (!toAddr || CRLF_RE.test(toAddr) || !EMAIL_RE.test(toAddr)) {
    return { ok: false, code: 'email-invalid' };
  }
  if (!cleanSubject || CRLF_RE.test(cleanSubject) || !cleanText) {
    return { ok: false, code: 'email-invalid' };
  }
  const guard = validateZeroPhiSmsContent(`${cleanSubject}\n${cleanText}`);
  if (!guard.ok) {
    return { ok: false, code: 'email-phi-blocked', reasons: guard.reasons };
  }

  const simulated = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
  if (!isSelfHostedMode(env) && !simulated) {
    return { ok: false, code: 'email-unavailable', reason: 'self-hosted-only' };
  }
  if (!smtpConfigured(env)) {
    if (simulated) {
      return { ok: true, simulated: true, provider: 'smtp', subject: cleanSubject };
    }
    return { ok: false, code: 'email-unavailable', reason: 'missing-configuration' };
  }

  const cfg = readSmtpConfig(env);
  let socket = null;
  try {
    const conn = await openSocket({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      connectImpl,
      upgradeTlsImpl,
      timeoutMs,
    });
    socket = conn.socket;
    let reader = createLineReader(socket, timeoutMs);
    const greet = await reader.readResponse();
    if (greet.code !== 220) return { ok: false, code: 'email-failed' };

    await writeCmd(socket, 'EHLO pharmasoins.local\r\n');
    let ehlo = await reader.readResponse();
    if (ehlo.code !== 250) return { ok: false, code: 'email-failed' };

    if (!cfg.secure && ehlo.lines.some((l) => /STARTTLS/i.test(l)) && typeof conn.upgradeTls === 'function') {
      await writeCmd(socket, 'STARTTLS\r\n');
      const stls = await reader.readResponse();
      if (stls.code !== 220) return { ok: false, code: 'email-failed' };
      socket = await conn.upgradeTls(socket);
      reader = createLineReader(socket, timeoutMs);
      await writeCmd(socket, 'EHLO pharmasoins.local\r\n');
      ehlo = await reader.readResponse();
      if (ehlo.code !== 250) return { ok: false, code: 'email-failed' };
    }

    if (cfg.user) {
      const token = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass}`, 'utf8').toString('base64');
      await writeCmd(socket, `AUTH PLAIN ${token}\r\n`);
      const auth = await reader.readResponse();
      if (auth.code !== 235) return { ok: false, code: 'email-failed' };
    }

    await writeCmd(socket, `MAIL FROM:<${cfg.fromAddr}>\r\n`);
    if ((await reader.readResponse()).code !== 250) return { ok: false, code: 'email-failed' };

    await writeCmd(socket, `RCPT TO:<${toAddr}>\r\n`);
    const rcpt = await reader.readResponse();
    if (rcpt.code !== 250 && rcpt.code !== 251) return { ok: false, code: 'email-failed' };

    await writeCmd(socket, 'DATA\r\n');
    if ((await reader.readResponse()).code !== 354) return { ok: false, code: 'email-failed' };

    const mime = buildMimeMessage({
      fromHeader: cfg.fromHeader,
      toAddr,
      subject: cleanSubject,
      text: cleanText,
      html: clean(html),
    });
    await writeCmd(socket, `${mime}.\r\n`);
    if ((await reader.readResponse()).code !== 250) return { ok: false, code: 'email-failed' };

    await writeCmd(socket, 'QUIT\r\n').catch?.(() => {});
    return { ok: true, simulated: false, provider: 'smtp' };
  } catch {
    return { ok: false, code: 'email-failed' };
  } finally {
    try { socket?.end?.(); } catch { /* ignore */ }
    try { socket?.destroy?.(); } catch { /* ignore */ }
  }
}
