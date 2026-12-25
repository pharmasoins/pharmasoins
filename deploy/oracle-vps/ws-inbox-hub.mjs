// Sovereign in-process RFC 6455 WebSocket hub for Pharmasoins on Oracle VPS (ca-montreal-1).
// Replaces Cloudflare Durable Objects (`PublicInboxHub`) with zero external dependencies,
// sub-millisecond in-memory delivery, HMAC-SHA256 ticket auth, and per-mailbox / per-IP DoS caps.

import crypto from 'node:crypto';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAILBOX_RE = /^pub-[a-f0-9]{32}$/;
const TICKET_RE = /^(\d{13})\.([a-f0-9]{16})\.([a-f0-9]{64})$/;
const MAX_FRAME_PAYLOAD = 4096; // Clients only send 4-byte "ping" frames.
const MAX_MAILBOX_SOCKETS = 16;
const MAX_IP_SOCKETS = 32;
const MAX_TOTAL_SOCKETS = 4000;

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function hmacSha256Hex(secret, message) {
  return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeCloseFrame(code = 1000, reason = '') {
  const safeCode = Number.isInteger(code) && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000;
  const reasonBuf = Buffer.from(String(reason || '').slice(0, 100), 'utf8');
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(safeCode, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(0x8, payload);
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
  } catch { /* ignore */ }
  try { socket.destroy(); } catch { /* ignore */ }
}

class WsClientConnection {
  constructor(socket, { mailboxId, ip, onClose }) {
    this.socket = socket;
    this.mailboxId = mailboxId;
    this.ip = ip;
    this.closed = false;
    this.connectedAt = Date.now();
    this.lastActivityAt = this.connectedAt;
    this._buf = Buffer.alloc(0);
    this._onClose = onClose;

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', () => this._cleanup());
    socket.on('close', () => this._cleanup());
    socket.on('end', () => this._cleanup());
  }

  sendText(text) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeWsFrame(0x1, Buffer.from(String(text), 'utf8')));
      return true;
    } catch {
      this.close(1011, 'send-failed');
      return false;
    }
  }

  sendPong(payload = Buffer.alloc(0)) {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeWsFrame(0xa, payload));
    } catch {
      this._cleanup();
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.socket.destroyed) {
        this.socket.end(encodeCloseFrame(code, reason));
      }
    } catch { /* ignore */ }
    this._onClose?.(this);
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.destroy(); } catch { /* ignore */ }
    this._onClose?.(this);
  }

  _onData(chunk) {
    this.lastActivityAt = Date.now();
    if (this._buf.length + chunk.length > MAX_FRAME_PAYLOAD * 2) {
      this.close(1009, 'message-too-big');
      return;
    }
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;

    while (this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      // RFC 6455 requires all client-to-server frames to be masked.
      if (!masked) {
        this.close(1002, 'mask-required');
        return;
      }
      if (payloadLen === 126) {
        if (this._buf.length < 4) return;
        payloadLen = this._buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        this.close(1009, 'frame-too-large');
        return;
      }
      if (payloadLen > MAX_FRAME_PAYLOAD) {
        this.close(1009, 'frame-too-large');
        return;
      }
      const frameLen = offset + 4 + payloadLen;
      if (this._buf.length < frameLen) return;

      const maskKey = this._buf.subarray(offset, offset + 4);
      const rawPayload = this._buf.subarray(offset + 4, frameLen);
      this._buf = this._buf.subarray(frameLen);

      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = rawPayload[i] ^ maskKey[i & 3];
      }

      if (opcode === 0x8) {
        // Close frame
        this.close(1000, 'client-close');
        return;
      }
      if (opcode === 0x9) {
        // Ping control frame
        this.sendPong(unmasked);
        continue;
      }
      if (opcode === 0xa) {
        // Pong control frame
        continue;
      }
      if (opcode === 0x1 && fin) {
        const msg = unmasked.toString('utf8');
        if (msg === 'ping') {
          this.sendText('pong');
        }
      }
    }
  }
}

export class SovereignInboxWsHub {
  constructor({
    notifyToken = '',
    allowedOrigins = new Set(['https://pharmasoins.ca', 'https://www.pharmasoins.ca']),
    allowDevLocalhost = false,
    maxMailboxSockets = MAX_MAILBOX_SOCKETS,
    maxIpSockets = MAX_IP_SOCKETS,
    maxTotalSockets = MAX_TOTAL_SOCKETS,
  } = {}) {
    this.notifyToken = String(notifyToken || '').trim();
    this.allowedOrigins = allowedOrigins;
    this.allowDevLocalhost = allowDevLocalhost;
    this.maxMailboxSockets = maxMailboxSockets;
    this.maxIpSockets = maxIpSockets;
    this.maxTotalSockets = maxTotalSockets;
    this._byMailbox = new Map();
    this._byIp = new Map();
    this._total = 0;
  }

  _originAllowed(origin) {
    if (!origin) return true;
    const clean = String(origin).trim().replace(/\/+$/, '');
    if (this.allowedOrigins.has(clean)) return true;
    if (this.allowDevLocalhost) {
      try {
        const u = new URL(clean);
        if ((u.protocol === 'http:' || u.protocol === 'https:')
          && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1')) {
          return true;
        }
      } catch { /* reject */ }
    }
    return false;
  }

  _verifyTicket(mailboxId, protocolHeader) {
    if (this.notifyToken.length < 32) return false;
    const protocols = String(protocolHeader || '').split(',').map((s) => s.trim());
    const ticket = protocols.find((part) => TICKET_RE.test(part));
    if (!ticket) return false;
    const match = TICKET_RE.exec(ticket);
    if (!match) return false;
    const exp = Number(match[1]);
    const nonce = match[2];
    const presentedSig = match[3];
    const now = Date.now();
    if (!Number.isFinite(exp) || exp <= now || exp > now + 120_000) return false;
    const expectedSig = hmacSha256Hex(this.notifyToken, `ws-ticket|${mailboxId}|${exp}|${nonce}`);
    return constantTimeHexEqual(presentedSig, expectedSig);
  }

  _removeConn(conn) {
    const mSet = this._byMailbox.get(conn.mailboxId);
    if (mSet) {
      mSet.delete(conn);
      if (mSet.size === 0) this._byMailbox.delete(conn.mailboxId);
    }
    const iSet = this._byIp.get(conn.ip);
    if (iSet) {
      iSet.delete(conn);
      if (iSet.size === 0) this._byIp.delete(conn.ip);
    }
    this._total = Math.max(0, this._total - 1);
  }

  handleUpgrade(req, socket, head, { clientIp = 'unknown' } = {}) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }
    if (url.pathname.replace(/\/+$/, '') !== '/relay/v1/public-inbox/socket') {
      return rejectUpgrade(socket, 404, 'Not Found');
    }
    if (!this._originAllowed(req.headers.origin)) {
      return rejectUpgrade(socket, 403, 'Forbidden');
    }
    const mailboxId = String(url.searchParams.get('mailboxId') || '');
    if (!MAILBOX_RE.test(mailboxId)) {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }
    if (!this._verifyTicket(mailboxId, req.headers['sec-websocket-protocol'])) {
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }
    const wsKey = String(req.headers['sec-websocket-key'] || '').trim();
    if (!wsKey || req.headers['sec-websocket-version'] !== '13') {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }

    if (this._total >= this.maxTotalSockets) {
      return rejectUpgrade(socket, 503, 'Service Unavailable');
    }
    const ipSet = this._byIp.get(clientIp);
    if (ipSet && ipSet.size >= this.maxIpSockets) {
      return rejectUpgrade(socket, 429, 'Too Many Requests');
    }

    let mbSet = this._byMailbox.get(mailboxId);
    if (!mbSet) {
      mbSet = new Set();
      this._byMailbox.set(mailboxId, mbSet);
    }
    while (mbSet.size >= this.maxMailboxSockets) {
      const oldest = mbSet.values().next().value;
      if (!oldest) break;
      oldest.close(1000, 'replaced');
    }

    const accept = crypto.createHash('sha1').update(`${wsKey}${WS_MAGIC_GUID}`, 'utf8').digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n`
      + 'Sec-WebSocket-Protocol: ps-inbox\r\n\r\n',
    );

    const conn = new WsClientConnection(socket, {
      mailboxId,
      ip: clientIp,
      onClose: (c) => this._removeConn(c),
    });
    mbSet.add(conn);
    let nextIpSet = this._byIp.get(clientIp);
    if (!nextIpSet) {
      nextIpSet = new Set();
      this._byIp.set(clientIp, nextIpSet);
    }
    nextIpSet.add(conn);
    this._total += 1;

    if (head && head.length > 0) {
      conn._onData(head);
    }
    return conn;
  }

  /** Instant in-process push to every active socket subscribed to this mailbox. */
  notify(mailboxId, type = 'inbox', submissionId = null) {
    const mbSet = this._byMailbox.get(String(mailboxId || ''));
    if (!mbSet || mbSet.size === 0) return 0;
    const safeType = type === 'status' ? 'status' : (type === 'vault' ? 'vault' : 'inbox');
    const payload = JSON.stringify({
      type: safeType,
      submissionId: typeof submissionId === 'string' ? submissionId : null,
    });
    let delivered = 0;
    for (const conn of [...mbSet]) {
      if (conn.sendText(payload)) delivered += 1;
    }
    return delivered;
  }

  /**
   * Drop-in `env.RELAY` service binding shim for `remote-vault-core.mjs` so `notifyPublicInbox`
   * delivers in-process in <0.1 ms with zero Cloudflare Worker HTTP hop.
   */
  asRelayBinding() {
    const hub = this;
    return {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.replace(/\/+$/, '') === '/relay/v1/public-inbox/notify' && request.method === 'POST') {
          const presented = String(request.headers.get('x-ps-notify-token') || '');
          if (hub.notifyToken.length < 32 || !constantTimeHexEqual(presented, hub.notifyToken)) {
            return Response.json({ ok: false, code: 'notify-unauthorized' }, { status: 401 });
          }
          const body = await request.json().catch(() => null);
          const mailboxId = String(body?.mailboxId || '');
          if (!MAILBOX_RE.test(mailboxId)) {
            return Response.json({ ok: false, code: 'mailbox-invalid' }, { status: 400 });
          }
          const delivered = hub.notify(mailboxId, body?.type, body?.submissionId);
          return Response.json({ ok: true, delivered }, { status: 200 });
        }
        return Response.json({ ok: false, code: 'not-found' }, { status: 404 });
      },
    };
  }

  stats() {
    return {
      totalSockets: this._total,
      activeMailboxes: this._byMailbox.size,
      activeIps: this._byIp.size,
    };
  }

  closeAll() {
    for (const set of [...this._byMailbox.values()]) {
      for (const conn of [...set]) conn.close(1001, 'server-shutdown');
    }
    this._byMailbox.clear();
    this._byIp.clear();
    this._total = 0;
  }
}
