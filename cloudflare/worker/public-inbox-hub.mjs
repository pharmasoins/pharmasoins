// One hibernating Durable Object per public-inbox mailbox. It holds only WebSocket attachments and
// sends a one-way notification when a new submission (or a patient status) is written. There is no
// in-memory queue: the relay/KV blob remains the authority and a reconnect can replay from storage.
//
// Cloudflare hibernation keeps connected sockets attached without duration billing while idle. The
// Worker route authenticates the pharmacy session before forwarding an upgrade to this object.
const MAX_MAILBOX_SOCKETS = 16;

export class PublicInboxHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    if (typeof ctx?.setWebSocketAutoResponse === 'function'
        && typeof WebSocketRequestResponsePair === 'function') {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/notify' && request.method === 'POST') {
      let body = null;
      try { body = await request.json(); } catch { body = null; }
      const type = body?.type === 'status' ? 'status' : 'inbox';
      const submissionId = typeof body?.submissionId === 'string' ? body.submissionId : null;
      const message = JSON.stringify({ type, submissionId });
      let delivered = 0;
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.send(message);
          delivered += 1;
        } catch {
          try { socket.close(1011, 'send-failed'); } catch { /* already gone */ }
        }
      }
      return new Response(JSON.stringify({ ok: true, delivered }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    }

    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(JSON.stringify({ ok: false, code: 'upgrade-required' }), {
        status: 426,
        headers: { 'content-type': 'application/json' },
      });
    }
    const existing = this.ctx.getWebSockets();
    while (existing.length >= MAX_MAILBOX_SOCKETS) {
      const oldest = existing.shift();
      try { oldest?.close(1000, 'replaced'); } catch { /* already gone */ }
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    try {
      pair[1].serializeAttachment({
        mailboxId: request.headers.get('x-ps-mailbox-id') || '',
        connectedAt: Date.now(),
      });
    } catch {
      // Optional metadata; hibernation works without an attachment.
    }
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
      headers: { 'sec-websocket-protocol': 'ps-inbox' },
    });
  }

  async webSocketMessage(socket, message) {
    if (message === 'ping') {
      try { socket.send('pong'); } catch { /* socket closed */ }
    }
  }

  async webSocketClose(socket, code, reason) {
    const safeCode = (Number.isInteger(code) && (code === 1000 || (code >= 3000 && code <= 4999))) ? code : 1000;
    try { socket.close(safeCode, typeof reason === 'string' ? reason.slice(0, 120) : ''); } catch { /* already closed */ }
  }

  async webSocketError(socket) {
    try { socket.close(1011, 'ws-error'); } catch { /* already closed */ }
  }
}
