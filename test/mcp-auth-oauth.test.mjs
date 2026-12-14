import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuthStore } from '../mcp-auth-store.mjs';
import { resolvePublicBaseUrl } from '../mcp-oauth.mjs';
import { createSubmissionsStore } from '../mcp-submissions.mjs';
import { createApp } from '../server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pharmasoins-mcp-auth-'));
}

async function startServer({ publicRead = false, authStorePath, submissionsPath }) {
  const app = createApp({
    publicRead,
    readerToken: 'env-reader-secret',
    ownerToken: 'env-owner-secret',
    authStorePath,
    submissionsPath,
    oauthSecret: 'test-oauth-hmac-secret',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

async function stopServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

async function rpc(base, token, method, params = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await res.text();
  const dataLine = raw.split(/\r?\n/).find((l) => l.startsWith('data:'));
  let parsed = null;
  try {
    parsed = JSON.parse(dataLine ? dataLine.slice(5) : raw);
  } catch {
    parsed = { raw };
  }
  return { status: res.status, headers: res.headers, parsed };
}

test('OAuth 2.1 + PKCE + DCR + one-time invite flow, live role updates, pause/resume/revoke, and token redemption', async () => {
  const dir = makeTempDir();
  const authStorePath = path.join(dir, 'mcp-auth.json');
  const submissionsPath = path.join(dir, 'mcp-submissions.json');
  const store = createAuthStore({ storePath: authStorePath });
  const { server, base } = await startServer({ publicRead: false, authStorePath, submissionsPath });

  try {
    // 1. Unauthenticated /mcp fails closed with RFC 9728 WWW-Authenticate header
    const unauth = await rpc(base, null, 'tools/list');
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get('www-authenticate') || '';
    assert.match(wwwAuth, /Bearer resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);

    // 2. Metadata discovery endpoints
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prm.resource, `${base}/mcp`);
    assert.deepEqual(prm.authorization_servers, [base]);

    const prmMcp = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(prmMcp.resource, `${base}/mcp`);

    const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asm.authorization_endpoint, `${base}/oauth/authorize`);
    assert.equal(asm.token_endpoint, `${base}/oauth/token`);
    assert.equal(asm.registration_endpoint, `${base}/oauth/register`);
    assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);
    assert.ok(asm.token_endpoint_auth_methods_supported.includes('client_secret_post'));
    assert.ok(asm.token_endpoint_auth_methods_supported.includes('client_secret_basic'));
    assert.equal(asm.authorization_response_iss_parameter_supported, true);

    // 3. DCR rejects unsafe redirect URIs and accepts HTTPS / loopback
    const badDcr = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Bad', redirect_uris: ['javascript:alert(1)'] }),
    });
    assert.equal(badDcr.status, 400);

    const dcrRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT Connector',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    });
    assert.equal(dcrRes.status, 201);
    const client = await dcrRes.json();
    assert.ok(client.client_id.startsWith('cli_'));

    // 4. Issue single-use invite and authorize with PKCE S256
    const { invite, code: inviteCode } = store.createInvite({ label: 'dr-alice', role: 'reader', expiresIn: '24h' });
    const verifier = 'a'.repeat(50);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'xyz-state');

    // Rejects plain PKCE
    const badPkceUrl = new URL(authUrl);
    badPkceUrl.searchParams.set('code_challenge_method', 'plain');
    assert.equal((await fetch(badPkceUrl)).status, 400);

    const authPageRes = await fetch(authUrl);
    assert.equal(authPageRes.status, 200);
    assert.equal(authPageRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(authPageRes.headers.get('cache-control'), 'no-store');
    const authCsp = authPageRes.headers.get('content-security-policy') || '';
    assert.match(authCsp, /^default-src 'none';/);
    assert.doesNotMatch(authCsp, /script-src/i);
    assert.doesNotMatch(authCsp, /form-action/i);

    // /oauth/access still enforces form-action 'self'
    const accessPageRes = await fetch(`${base}/oauth/access`);
    assert.equal(accessPageRes.status, 200);
    assert.match(accessPageRes.headers.get('content-security-policy') || '', /form-action 'self'/);
    const cookie = (authPageRes.headers.get('set-cookie') || '').split(';')[0];
    assert.match(cookie, /^ps_oauth_csrf=/);
    const html = await authPageRes.text();
    assert.doesNotMatch(html, /<script/i);
    const flowToken = html.match(/name="flow_token" value="([^"]+)"/)?.[1];
    assert.ok(flowToken);

    // Invalid invite code returns 400 and does not burn real invite
    const badSubmit = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ flow_token: flowToken, invite_code: 'PHS-INV-WRONG-0000-0000' }),
      redirect: 'manual',
    });
    assert.equal(badSubmit.status, 400);

    // Valid invite code burns invite and returns 302 redirect with auth code
    const okSubmit = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ flow_token: flowToken, invite_code: inviteCode.toLowerCase() }),
      redirect: 'manual',
    });
    assert.equal(okSubmit.status, 302);
    const redirected = new URL(okSubmit.headers.get('location'));
    assert.equal(redirected.origin, 'https://chatgpt.com');
    assert.equal(redirected.searchParams.get('state'), 'xyz-state');
    assert.equal(redirected.searchParams.get('iss'), base);
    const authCode = redirected.searchParams.get('code');
    assert.ok(authCode);

    // Reusing the burned invite fails
    const reuseInvite = await fetch(`${base}/oauth/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ inviteCode }),
    });
    assert.equal(reuseInvite.status, 400);

    // 5. Wrong PKCE verifier fails; valid verifier yields access + refresh token
    const badTokenRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: 'b'.repeat(50),
      }),
    });
    assert.equal(badTokenRes.status, 400);

    const tokenRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokJson = await tokenRes.json();
    assert.ok(tokJson.access_token.startsWith('phs_oat_'));
    assert.ok(tokJson.refresh_token.startsWith('phs_ort_'));
    assert.equal(tokJson.scope, 'mcp:read');

    // Reader token sees exact 30 read tools (0 write tools)
    const readerTools = await rpc(base, tokJson.access_token, 'tools/list');
    assert.equal(readerTools.status, 200);
    const toolNames = readerTools.parsed.result.tools.map((t) => t.name);
    assert.equal(toolNames.length, 30);
    assert.equal(toolNames.includes('submit_practice_note_draft'), false);

    // 6. Hot-reload on-the-fly permission upgrade WITHOUT server restart
    const invDetails = store.inspectRecord(invite.id);
    const grantId = invDetails.linkedGrants[0].id;
    store.setGrantRole(grantId, 'contributor');

    const upgradedTools = await rpc(base, tokJson.access_token, 'tools/list');
    assert.equal(upgradedTools.status, 200);
    const upgradedNames = upgradedTools.parsed.result.tools.map((t) => t.name);
    assert.ok(upgradedNames.includes('submit_practice_note_draft'));
    assert.ok(upgradedNames.includes('submit_contribution_proposal'));
    assert.ok(upgradedNames.includes('my_submissions'));
    assert.equal(upgradedNames.includes('stage_source'), false);
    assert.equal(upgradedNames.includes('review_submission'), false);

    // Pause -> 401 immediately; Resume -> 200 immediately
    store.pauseGrant(grantId);
    assert.equal((await rpc(base, tokJson.access_token, 'tools/list')).status, 401);
    store.resumeGrant(grantId);
    assert.equal((await rpc(base, tokJson.access_token, 'tools/list')).status, 200);

    // Refresh token rotation picks up updated role scope and invalidates old refresh token
    const refreshRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: tokJson.refresh_token,
        client_id: client.client_id,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const rotated = await refreshRes.json();
    assert.equal(rotated.scope, 'mcp:read mcp:contribute');
    assert.notEqual(rotated.refresh_token, tokJson.refresh_token);

    const oldRefresh = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: tokJson.refresh_token }),
    });
    assert.equal(oldRefresh.status, 400);

    // Replay of authCode triggers OAuth 2.1 revocation of active tokens for grant+client
    const replayRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
      }),
    });
    assert.equal(replayRes.status, 400);
    assert.equal((await rpc(base, rotated.access_token, 'tools/list')).status, 401);

    // 7. Personal token redemption + env AIPHARM_READER_TOKEN backwards compat
    const { code: cliInvite } = store.createInvite({ label: 'gemini-cli', role: 'reader' });
    const redeemRes = await fetch(`${base}/oauth/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ inviteCode: cliInvite }),
    });
    assert.equal(redeemRes.status, 201);
    const redeemed = await redeemRes.json();
    assert.ok(redeemed.token.startsWith('phs_tok_'));
    assert.equal((await rpc(base, redeemed.token, 'tools/call', { name: 'graph_info', arguments: {} })).status, 200);
    assert.equal((await rpc(base, 'env-reader-secret', 'tools/call', { name: 'graph_info', arguments: {} })).status, 200);

    // 8. Verify no plaintext secret exists inside mcp-auth.json on disk
    const rawDisk = fs.readFileSync(authStorePath, 'utf8');
    assert.equal(rawDisk.includes(inviteCode), false);
    assert.equal(rawDisk.includes(cliInvite), false);
    assert.equal(rawDisk.includes(redeemed.token), false);
    assert.equal(rawDisk.includes(tokJson.access_token), false);
  } finally {
    await stopServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePublicBaseUrl ignores non-loopback IP Host headers and preserves canonical publicUrl', () => {
  const allowedHosts = ['127.0.0.1', '172.18.0.1', 'pharmasoins.ca', 'mcp.pharmasoins.ca'];
  const opts = { publicUrl: 'https://pharmasoins.ca', allowedHosts };

  assert.equal(
    resolvePublicBaseUrl({ headers: { host: '172.18.0.1:27133' } }, opts),
    'https://pharmasoins.ca',
  );
  assert.equal(
    resolvePublicBaseUrl({ headers: { host: '127.0.0.1:27133' } }, opts),
    'http://127.0.0.1:27133',
  );
  assert.equal(
    resolvePublicBaseUrl({ headers: { host: 'mcp.pharmasoins.ca' } }, opts),
    'https://mcp.pharmasoins.ca',
  );
  assert.equal(
    resolvePublicBaseUrl({
      headers: {
        host: 'mcp.pharmasoins.ca',
        'x-pharmasoins-forwarded-origin': 'https://pharmasoins.ca',
      },
    }, opts),
    'https://pharmasoins.ca',
  );
});

test('contributor staging queue enforces zero-PHI/consent rules and keeps writes isolated until owner curates', async () => {
  const dir = makeTempDir();
  const authStorePath = path.join(dir, 'mcp-auth.json');
  const submissionsPath = path.join(dir, 'mcp-submissions.json');
  const store = createAuthStore({ storePath: authStorePath });
  const subStore = createSubmissionsStore({ storePath: submissionsPath });
  const { server, base } = await startServer({ publicRead: false, authStorePath, submissionsPath });

  try {
    const c1 = store.createPersonalToken({ label: 'contrib-one', role: 'contributor' });
    const c2 = store.createPersonalToken({ label: 'contrib-two', role: 'contributor' });

    // PHI rejected fail-closed
    const phiAttempt = await rpc(base, c1.token, 'tools/call', {
      name: 'submit_practice_note_draft',
      arguments: {
        title: 'Cas clinique test',
        scenario: 'Patient Jean Tremblay RAMQ ABCD12345678 avec infection urinaire.',
        practicalTakeaway: 'Toujours vérifier la fonction rénale avant nitrofurantoïne.',
        consent: true,
        noPatientData: true,
      },
    });
    assert.equal(phiAttempt.parsed.result?.isError, true);

    // Facebook URL rejected fail-closed
    const socialAttempt = await rpc(base, c1.token, 'tools/call', {
      name: 'submit_practice_note_draft',
      arguments: {
        title: 'Discussion RAMQ règle 38',
        scenario: 'Voir discussion sur https://facebook.com/groups/pharmaciens pour détail complet.',
        practicalTakeaway: 'Documenter la chronologie de cessation avant amorce préventive.',
        consent: true,
        noPatientData: true,
      },
    });
    assert.equal(socialAttempt.parsed.result?.isError, true);
    assert.equal(subStore.getQueueCounts().total, 0);

    // Clean de-identified submission succeeds -> pending-curation, sharedToSwm: false
    const cleanSubmit = await rpc(base, c1.token, 'tools/call', {
      name: 'submit_practice_note_draft',
      arguments: {
        topic: 'claimability-cumulation',
        title: 'Règle 38 cessation suivie d’une amorce préventive',
        scenario: 'Patiente présentant une intolérance à un contraceptif oral combiné avant transition vers progestatif seul.',
        practicalTakeaway: 'Lorsque la cessation est effectuée en premier pour effet indésirable puis l’amorce ensuite, les pairs rapportent les deux actes.',
        billingRules: ['Règle 38', 'Règle 31'],
        consent: true,
        noPatientData: true,
      },
    });
    assert.notEqual(cleanSubmit.parsed.result?.isError, true);
    const receipt = JSON.parse(cleanSubmit.parsed.result.content[0].text);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.status, 'pending-curation');
    assert.equal(receipt.sharedToSwm, false);

    // Contributor 1 sees own submission; Contributor 2 does NOT see Contributor 1's submission
    const mine1 = JSON.parse((await rpc(base, c1.token, 'tools/call', { name: 'my_submissions', arguments: {} })).parsed.result.content[0].text);
    assert.equal(mine1.total, 1);
    const mine2 = JSON.parse((await rpc(base, c2.token, 'tools/call', { name: 'my_submissions', arguments: {} })).parsed.result.content[0].text);
    assert.equal(mine2.total, 0);

    // Contributor cannot call owner curator tools
    const forbiddenReview = await rpc(base, c1.token, 'tools/call', {
      name: 'review_submission',
      arguments: { submissionId: receipt.submissionId, decision: 'approve' },
    });
    assert.ok(forbiddenReview.parsed.error || forbiddenReview.parsed.result?.isError);

    // Owner lists pending queue and approves it
    const pendingRes = JSON.parse((await rpc(base, 'env-owner-secret', 'tools/call', {
      name: 'list_pending_submissions',
      arguments: { status: 'pending-curation' },
    })).parsed.result.content[0].text);
    assert.equal(pendingRes.total, 1);
    assert.equal(pendingRes.submissions[0].id, receipt.submissionId);

    const approveRes = JSON.parse((await rpc(base, 'env-owner-secret', 'tools/call', {
      name: 'review_submission',
      arguments: { submissionId: receipt.submissionId, decision: 'approve', curatorNote: 'Verified against LAM/RGAM' },
    })).parsed.result.content[0].text);
    assert.equal(approveRes.status, 'approved');
    assert.equal(approveRes.review.curatorNote, 'Verified against LAM/RGAM');
  } finally {
    await stopServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePublicBaseUrl ignores non-loopback IP Host headers and preserves canonical publicUrl', () => {
  const allowedHosts = ['127.0.0.1', '172.18.0.1', 'pharmasoins.ca', 'mcp.pharmasoins.ca'];
  const opts = { publicUrl: 'https://pharmasoins.ca', allowedHosts };

  assert.equal(
    resolvePublicBaseUrl({ headers: { host: '172.18.0.1:27133' } }, opts),
    'https://pharmasoins.ca',
  );
  assert.equal(
    resolvePublicBaseUrl({ headers: { host: '127.0.0.1:27133' } }, opts),
    'http://127.0.0.1:27133',
  );
  assert.equal(
    resolvePublicBaseUrl({ headers: { host: 'mcp.pharmasoins.ca' } }, opts),
    'https://mcp.pharmasoins.ca',
  );
  assert.equal(
    resolvePublicBaseUrl({
      headers: {
        host: 'mcp.pharmasoins.ca',
        'x-pharmasoins-forwarded-origin': 'https://pharmasoins.ca',
      },
    }, opts),
    'https://pharmasoins.ca',
  );
});

test('admin role unlocks all 36 read, contributor staging, and curator/owner tools live without server restart', async () => {
  const dir = makeTempDir();
  const authStorePath = path.join(dir, 'mcp-auth.json');
  const submissionsPath = path.join(dir, 'mcp-submissions.json');
  const store = createAuthStore({ storePath: authStorePath });
  const { server, base } = await startServer({ publicRead: false, authStorePath, submissionsPath });

  try {
    const adminTok = store.createPersonalToken({ label: 'workstation-admin', role: 'reader' });
    const before = await rpc(base, adminTok.token, 'tools/list');
    assert.equal(before.status, 200);
    assert.equal(before.parsed.result.tools.length, 30);

    // Upgrade live to admin
    store.setGrantRole(adminTok.grant.id, 'admin');

    const after = await rpc(base, adminTok.token, 'tools/list');
    assert.equal(after.status, 200);
    const toolNames = after.parsed.result.tools.map((t) => t.name);
    assert.equal(toolNames.length, 36);
    for (const expected of [
      'stage_source',
      'list_pending_submissions',
      'review_submission',
      'submit_practice_note_draft',
      'submit_contribution_proposal',
      'my_submissions',
    ]) {
      assert.ok(toolNames.includes(expected), `missing tool: ${expected}`);
    }

    const info = JSON.parse((await rpc(base, adminTok.token, 'tools/call', { name: 'graph_info', arguments: {} })).parsed.result.content[0].text);
    assert.equal(info.role, 'admin');
    assert.equal(info.access, 'admin-curator');

    // Admin can stage a de-identified draft and approve it (reviewer defaults to grant label)
    const draft = JSON.parse((await rpc(base, adminTok.token, 'tools/call', {
      name: 'submit_practice_note_draft',
      arguments: {
        topic: 'documentation',
        title: 'Note test admin',
        scenario: 'Scénario clinique dépersonnalisé soumis par rôle admin.',
        practicalTakeaway: 'Validation explicite au dossier avant réclamation RAMQ.',
        consent: true,
        noPatientData: true,
      },
    })).parsed.result.content[0].text);
    assert.equal(draft.ok, true);
    assert.equal(draft.status, 'pending-curation');

    const approved = JSON.parse((await rpc(base, adminTok.token, 'tools/call', {
      name: 'review_submission',
      arguments: { submissionId: draft.submissionId, decision: 'approve', curatorNote: 'Admin verified' },
    })).parsed.result.content[0].text);
    assert.equal(approved.status, 'approved');
    assert.equal(approved.review.reviewer, 'workstation-admin');
    assert.equal(approved.review.curatorNote, 'Admin verified');

    // Bearer header parsing tolerates copied whitespace and duplicate Bearer prefix, rejects multi-arg/empty
    for (const headerVal of [`Bearer  ${adminTok.token}  `, `Bearer Bearer ${adminTok.token}`]) {
      const okRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: headerVal,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      assert.equal(okRes.status, 200);
    }
    for (const badHeader of [`Bearer ${adminTok.token} extra`, 'Bearer   ']) {
      const badRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: badHeader,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
      });
      assert.equal(badRes.status, 401);
    }

    // OAuth /oauth/authorize also accepts an active personal phs_tok_... token (with optional Bearer prefix/spaces)
    const dcrRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'T3 Code Admin',
        redirect_uris: ['http://127.0.0.1:43210/callback'],
      }),
    });
    assert.equal(dcrRes.status, 201);
    const adminClient = await dcrRes.json();
    const verifier = 'v'.repeat(50);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', adminClient.client_id);
    authUrl.searchParams.set('redirect_uri', 'http://127.0.0.1:43210/callback');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'adm-state');

    const getAuth = await fetch(authUrl);
    assert.equal(getAuth.status, 200);
    const csrfCookie = (getAuth.headers.get('set-cookie') || '').split(';')[0];
    const authHtml = await getAuth.text();
    const flowTok = authHtml.match(/name="flow_token" value="([^"]+)"/)?.[1];
    assert.ok(flowTok);

    // Invalid personal token returns 400
    const badTokAuth = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie },
      body: new URLSearchParams({ flow_token: flowTok, invite_code: 'phs_tok_not_valid_123' }),
      redirect: 'manual',
    });
    assert.equal(badTokAuth.status, 400);

    // Valid admin personal token authorizes PKCE code and yields 34-tool admin OAuth access token
    const okTokAuth = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie },
      body: new URLSearchParams({ flow_token: flowTok, invite_code: `  Bearer ${adminTok.token}  ` }),
      redirect: 'manual',
    });
    assert.equal(okTokAuth.status, 302);
    const oauthCode = new URL(okTokAuth.headers.get('location')).searchParams.get('code');
    assert.ok(oauthCode);

    const oauthTokRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: oauthCode,
        client_id: adminClient.client_id,
        redirect_uri: 'http://127.0.0.1:43210/callback',
        code_verifier: verifier,
      }),
    });
    assert.equal(oauthTokRes.status, 200);
    const oauthTok = await oauthTokRes.json();
    assert.equal(oauthTok.scope, 'mcp:read mcp:contribute mcp:admin');
    const oauthInfo = JSON.parse((await rpc(base, oauthTok.access_token, 'tools/call', { name: 'graph_info', arguments: {} })).parsed.result.content[0].text);
    assert.equal(oauthInfo.role, 'admin');
    assert.equal(oauthInfo.access, 'admin-curator');
    assert.equal(oauthInfo.tools.length, 36);
  } finally {
    await stopServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('confidential OAuth clients (client_secret_post and client_secret_basic) issue hashed secrets and enforce client authentication', async () => {
  const dir = makeTempDir();
  const authStorePath = path.join(dir, 'mcp-auth.json');
  const submissionsPath = path.join(dir, 'mcp-submissions.json');
  const store = createAuthStore({ storePath: authStorePath });
  const { server, base } = await startServer({ publicRead: false, authStorePath, submissionsPath });

  try {
    // 1. Register Google-style client_secret_post client
    const postRedirect = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test';
    const dcrPostRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Google',
        redirect_uris: [postRedirect],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    });
    assert.equal(dcrPostRes.status, 201);
    const postClient = await dcrPostRes.json();
    assert.ok(postClient.client_id.startsWith('cli_'));
    assert.ok(postClient.client_secret.startsWith('phs_cs_'));
    assert.equal(postClient.client_secret_expires_at, 0);
    assert.equal(postClient.token_endpoint_auth_method, 'client_secret_post');

    // Verify client_secret is hashed, never plaintext, on disk
    const rawDisk = fs.readFileSync(authStorePath, 'utf8');
    assert.equal(rawDisk.includes(postClient.client_secret), false);

    // 2. Authorize with one-time contributor invite
    const { code: inviteCode } = store.createInvite({ label: 'google-contrib', role: 'contributor' });
    const verifier = 'g'.repeat(50);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', postClient.client_id);
    authUrl.searchParams.set('redirect_uri', postRedirect);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'g-state');

    const getAuth = await fetch(authUrl);
    assert.equal(getAuth.status, 200);
    assert.doesNotMatch(getAuth.headers.get('content-security-policy') || '', /form-action/i);
    const csrfCookie = (getAuth.headers.get('set-cookie') || '').split(';')[0];
    const html = await getAuth.text();
    const flowToken = html.match(/name="flow_token" value="([^"]+)"/)?.[1];
    assert.ok(flowToken);

    const postAuth = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie },
      body: new URLSearchParams({ flow_token: flowToken, invite_code: inviteCode }),
      redirect: 'manual',
    });
    assert.equal(postAuth.status, 302);
    const loc = new URL(postAuth.headers.get('location'));
    assert.equal(loc.searchParams.get('iss'), base);
    const authCode = loc.searchParams.get('code');
    assert.ok(authCode);

    // 3. Missing or wrong client_secret returns 401 invalid_client WITHOUT burning authCode
    for (const secretAttempt of [undefined, 'phs_cs_wrong_secret']) {
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: postClient.client_id,
        redirect_uri: postRedirect,
        code_verifier: verifier,
      });
      if (secretAttempt !== undefined) form.set('client_secret', secretAttempt);
      const badTok = await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
      });
      assert.equal(badTok.status, 401);
      const errJson = await badTok.json();
      assert.equal(errJson.error, 'invalid_client');
    }

    // 4. Valid client_secret_post succeeds (200) and refresh enforces client_secret too
    const okTok = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: postClient.client_id,
        client_secret: postClient.client_secret,
        redirect_uri: postRedirect,
        code_verifier: verifier,
      }),
    });
    assert.equal(okTok.status, 200);
    const tokJson = await okTok.json();
    assert.equal(tokJson.scope, 'mcp:read mcp:contribute');

    const badRefresh = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokJson.refresh_token,
        client_id: postClient.client_id,
        client_secret: 'wrong',
      }),
    });
    assert.equal(badRefresh.status, 401);

    const okRefresh = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokJson.refresh_token,
        client_id: postClient.client_id,
        client_secret: postClient.client_secret,
      }),
    });
    assert.equal(okRefresh.status, 200);
    const refreshed = await okRefresh.json();
    assert.equal((await rpc(base, refreshed.access_token, 'tools/call', { name: 'graph_info', arguments: {} })).status, 200);

    // 5. Register client_secret_basic client and test Authorization: Basic header on token & refresh
    const dcrBasicRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Basic Client',
        redirect_uris: ['https://example.org/cb'],
        token_endpoint_auth_method: 'client_secret_basic',
      }),
    });
    assert.equal(dcrBasicRes.status, 201);
    const basicClient = await dcrBasicRes.json();
    assert.ok(basicClient.client_secret.startsWith('phs_cs_'));
    assert.equal(basicClient.client_secret_expires_at, 0);

    const { code: basicInvite } = store.createInvite({ label: 'basic-reader', role: 'reader' });
    const verifier2 = 'b'.repeat(50);
    const challenge2 = createHash('sha256').update(verifier2).digest('base64url');
    const getAuth2 = await fetch(
      `${base}/oauth/authorize?response_type=code&client_id=${basicClient.client_id}&redirect_uri=${encodeURIComponent('https://example.org/cb')}&code_challenge=${challenge2}&code_challenge_method=S256&state=s2`,
    );
    const csrf2 = (getAuth2.headers.get('set-cookie') || '').split(';')[0];
    const flow2 = (await getAuth2.text()).match(/name="flow_token" value="([^"]+)"/)?.[1];
    const postAuth2 = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf2 },
      body: new URLSearchParams({ flow_token: flow2, invite_code: basicInvite }),
      redirect: 'manual',
    });
    const code2 = new URL(postAuth2.headers.get('location')).searchParams.get('code');

    const basicHeader = `Basic ${Buffer.from(`${encodeURIComponent(basicClient.client_id)}:${encodeURIComponent(basicClient.client_secret)}`).toString('base64')}`;
    const basicTokRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code2,
        redirect_uri: 'https://example.org/cb',
        code_verifier: verifier2,
      }),
    });
    assert.equal(basicTokRes.status, 200);
    const basicTok = await basicTokRes.json();

    const basicRefRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: basicTok.refresh_token,
      }),
    });
    assert.equal(basicRefRes.status, 200);
  } finally {
    await stopServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multi-use invites seal codes securely on disk, reveal while uses remain, wipe on exhaustion/revocation, and handle legacy hash-only records', () => {
  const dir = makeTempDir();
  const authStorePath = path.join(dir, 'mcp-auth.json');
  const store = createAuthStore({ storePath: authStorePath });

  try {
    // 1. Mint multi-use invite (maxUses: 3)
    const { invite, code: inviteCode } = store.createInvite({
      label: 'clinic-team',
      role: 'reader',
      maxUses: 3,
      expiresIn: '7d',
      tags: ['wave1'],
    });
    assert.equal(invite.remainingUses, 3);
    assert.equal(invite.canReveal, true);
    assert.equal('codeSealed' in invite, false);

    // Key file exists and plaintext invite code is never written to mcp-auth.json
    assert.equal(fs.existsSync(`${authStorePath}.key`), true);
    const rawDiskInitial = fs.readFileSync(authStorePath, 'utf8');
    assert.equal(rawDiskInitial.includes(inviteCode), false);

    // listRecords & inspectRecord must never leak codeSealed
    const listedInitial = store.listRecords({ type: 'invites' });
    assert.equal(listedInitial.invites.length, 1);
    assert.equal(listedInitial.invites[0].remainingUses, 3);
    assert.equal(listedInitial.invites[0].canReveal, true);
    assert.equal('codeSealed' in listedInitial.invites[0], false);

    const inspectedInitial = store.inspectRecord(invite.id);
    assert.equal(inspectedInitial.record.remainingUses, 3);
    assert.equal(inspectedInitial.record.canReveal, true);
    assert.equal('codeSealed' in inspectedInitial.record, false);

    // 2. revealInviteCode returns exact code + records invite.reveal audit entry
    const revealed0 = store.revealInviteCode(invite.id);
    assert.equal(revealed0.code, inviteCode);
    assert.equal(revealed0.remainingUses, 3);
    assert.equal(revealed0.invite.uses, 0);
    assert.equal('codeSealed' in revealed0.invite, false);
    assert.ok(store.getAuditLog({ limit: 10 }).some((e) => e.action === 'invite.reveal' && e.targetId === invite.id));

    // 3. Redeem once (1/3): invite remains active and revealable with 2 uses left
    const r1 = store.redeemInvite({ code: inviteCode, mode: 'personal' });
    assert.equal(r1.ok, true);
    assert.equal(r1.invite.uses, 1);
    assert.equal(r1.invite.remainingUses, 2);
    assert.equal(r1.invite.canReveal, true);

    const revealed1 = store.revealInviteCode(invite.id);
    assert.equal(revealed1.code, inviteCode);
    assert.equal(revealed1.remainingUses, 2);
    assert.equal(revealed1.invite.uses, 1);

    // Redeem second time using the revealed code (2/3)
    const r2 = store.redeemInvite({ code: revealed1.code, mode: 'personal' });
    assert.equal(r2.ok, true);
    assert.equal(r2.invite.uses, 2);
    assert.equal(r2.invite.remainingUses, 1);

    // 4. Redeem third time (3/3): codeSealed wiped on disk and revealInviteCode refuses
    const r3 = store.redeemInvite({ code: inviteCode, mode: 'personal' });
    assert.equal(r3.ok, true);
    assert.equal(r3.invite.uses, 3);
    assert.equal(r3.invite.remainingUses, 0);
    assert.equal(r3.invite.canReveal, false);

    const diskExhausted = JSON.parse(fs.readFileSync(authStorePath, 'utf8'));
    const rawExhaustedInv = diskExhausted.invites.find((i) => i.id === invite.id);
    assert.equal(rawExhaustedInv.codeSealed, null);
    assert.throws(() => store.revealInviteCode(invite.id), /no uses left \(3\/3\)/);

    // 5. Revoking an active invite wipes codeSealed and blocks revealInviteCode
    const toRevoke = store.createInvite({ label: 'temp-revoke', role: 'reader', maxUses: 2 });
    assert.equal(store.revealInviteCode(toRevoke.invite.id).code, toRevoke.code);
    const revoked = store.revokeTarget(toRevoke.invite.id, { reason: 'done' });
    assert.equal(revoked.record.canReveal, false);
    assert.equal(revoked.record.remainingUses, 0);
    const diskRevoked = JSON.parse(fs.readFileSync(authStorePath, 'utf8'));
    assert.equal(diskRevoked.invites.find((i) => i.id === toRevoke.invite.id).codeSealed, null);
    assert.throws(() => store.revealInviteCode(toRevoke.invite.id), /revoked and has no remaining uses/);

    // 6. Legacy hash-only invite (simulated by removing codeSealed after 1/4 redemption)
    const legacy = store.createInvite({ label: 'legacy-clinic', role: 'contributor', maxUses: 4, tags: ['legacy'] });
    assert.equal(store.redeemInvite({ code: legacy.code, mode: 'personal' }).ok, true);
    const diskLegacy = JSON.parse(fs.readFileSync(authStorePath, 'utf8'));
    const rawLegacyInv = diskLegacy.invites.find((i) => i.id === legacy.invite.id);
    delete rawLegacyInv.codeSealed;
    fs.writeFileSync(authStorePath, `${JSON.stringify(diskLegacy, null, 2)}\n`, 'utf8');

    assert.throws(
      () => store.revealInviteCode(legacy.invite.id),
      new RegExp(`3/4 use\\(s\\) left.*rotate ${legacy.invite.id}`),
    );

    const listMix = store.listRevealableInvites();
    const legacyEntry = listMix.items.find((x) => x.invite.id === legacy.invite.id);
    assert.ok(legacyEntry);
    assert.equal(legacyEntry.recoverable, false);
    assert.equal(legacyEntry.code, null);
    assert.equal(legacyEntry.remainingUses, 3);
    assert.equal(legacyEntry.reason, 'legacy-hash-only');

    // Rotating the partially-used legacy invite preserves uses=1/4 and seals the new code
    const rotatedLegacy = store.rotateGrantToken(legacy.invite.id);
    assert.equal(rotatedLegacy.kind, 'invite');
    assert.equal(rotatedLegacy.invite.uses, 1);
    assert.equal(rotatedLegacy.invite.maxUses, 4);
    assert.equal(rotatedLegacy.invite.remainingUses, 3);
    assert.equal(rotatedLegacy.invite.canReveal, true);
    assert.notEqual(rotatedLegacy.code, legacy.code);

    const revealedAfterRotate = store.revealInviteCode(legacy.invite.id);
    assert.equal(revealedAfterRotate.code, rotatedLegacy.code);
    assert.equal(revealedAfterRotate.remainingUses, 3);
    assert.equal(store.redeemInvite({ code: revealedAfterRotate.code, mode: 'personal' }).ok, true);
    assert.equal(store.revealInviteCode(legacy.invite.id).remainingUses, 2);

    // 7. Personal token passed to revealInviteCode throws a clear error
    const personal = store.createPersonalToken({ label: 'direct-bot', role: 'reader' });
    assert.throws(
      () => store.revealInviteCode(personal.grant.id),
      /one-way hashed personal or OAuth token.*rotate/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
