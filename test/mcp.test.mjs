import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.AIPHARM_READER_TOKEN = "test-reader-token";
process.env.AIPHARM_GRAPH_ID = "aipharmagent";
process.env.DKG_API_TOKEN = "node-token";

const { createApp } = await import("../server.mjs");

function appServer() {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function toolText(response) {
  const raw = await response.text();
  const dataLine = raw.split(/\n/).find((line) => line.startsWith("data:"));
  const payload = JSON.parse(dataLine ? dataLine.slice(5) : raw);
  return payload.result?.content?.[0]?.text || JSON.stringify(payload);
}

test("reader can read graph_info and cannot write or skip the token", async () => {
  const server = await appServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const bogus = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer wrong-token", "content-type": "application/json" }, body: "{}" });
    assert.equal(bogus.status, 401);

    const pubInfoRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "graph_info", arguments: {} } }),
    });
    assert.equal(pubInfoRes.status, 200);
    const pubInfo = JSON.parse(await toolText(pubInfoRes));
    assert.equal(pubInfo.access, "public-reader");
    assert.equal(pubInfo.contextGraphId, "pharmasoins");
    assert.equal(pubInfo.legacyArchiveContextGraphId, "aipharmagent");
    assert.match(pubInfo.dkgContextGraphId, /pharmasoins$/);

    process.env.AIPHARM_PUBLIC_READ = "false";
    const denied = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(denied.status, 401);
    delete process.env.AIPHARM_PUBLIC_READ;

    const calls = [];
    const original = global.fetch;
    global.fetch = async (url, opts) => {
      const target = String(url);
      if (!target.includes("/api/query")) return original(url, opts);
      calls.push({ url: target, body: opts?.body });
      if (target.includes("trac-marketing")) return new Response("no", { status: 404 });
      return new Response(JSON.stringify({ head: { vars: ["o"] }, results: { bindings: [] } }), { status: 200 });
    };
    try {
      const ok = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer test-reader-token", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "graph_info", arguments: {} } }),
      });
      assert.equal(ok.status, 200);
      const info = JSON.parse(await toolText(ok));
      assert.equal(info.contextGraphId, "pharmasoins");
      assert.equal(info.legacyArchiveContextGraphId, "aipharmagent");
      assert.equal(info.access, "reader");

      const evidenceResponse = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer test-reader-token", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_evidence", arguments: { term: "pharm" } } }),
      });
      const evidence = JSON.parse(await toolText(evidenceResponse));
      assert.equal(evidence.view, "shared-working-memory");
      assert.deepEqual(evidence.evidence, []);
      assert.match(evidence.warning, /automatically curated; not human verified/);
      assert.match(evidence.warning, /pharmacist.*at use time/i);
      // One query per SWM schema; every call is shared memory, never a draft view.
      assert.equal(calls.length, 2);
      assert.equal(JSON.parse(calls[0].body).view, "shared-working-memory");
      assert.equal(JSON.parse(calls[1].body).view, "shared-working-memory");
      calls.length = 0;

      const bad = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer test-reader-token", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 2, method: "tools/call",
          params: { name: "search_graph", arguments: { sparql: "SELECT ?s ?p ?o WHERE { GRAPH <trac-marketing> { ?s ?p ?o } } LIMIT 5" } },
        }),
      });
      const badBody = await toolText(bad);
      assert.match(badBody, /pharmacy triple|error/i);
      assert.equal(calls.length, 0);

      const write = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer test-reader-token", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "write_working_memory", arguments: {} } }),
      });
      const writeBody = await toolText(write);
      assert.match(writeBody, /error|not found|unknown/i);
    } finally {
      global.fetch = original;
    }
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("dry-run curate shares only the reviewed fixture", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, ["scripts/curate.mjs", "--dry-run", "--slug", "demo-pass"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, AIPHARM_INBOX: path.resolve(import.meta.dirname, "../fixtures/inbox-pass") },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.contextGraphId, "aipharmagent");
  assert.equal(summary.share.length, 1);
  const { readFile } = await import("node:fs/promises");
  const { reviewedAssetName } = await import("../scripts/curate.mjs");
  const payload = JSON.parse(await readFile(path.resolve(import.meta.dirname, "../fixtures/inbox-pass/demo-pass/demo-pass.jsonld"), "utf8"));
  assert.equal(summary.share[0].slug, reviewedAssetName(payload));
  assert.notEqual(summary.share[0].slug, "demo-pass");
});

test("dry-run stage names aipharmagent and does not share", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "aipharm-"));
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(dir, "note.jsonld"), JSON.stringify({
    "@graph": [{
      "@id": "https://aipharmagent.com/ka/note/doc",
      "@type": "pharm:ClinicalDocument",
      name: "Note",
      sourceQuote: "texte",
      needsHumanReview: true,
      reviewStatus: "human_review",
    }],
  }));
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, ["scripts/stage.mjs", "--dry-run", dir], {
    cwd: path.resolve(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.contextGraphId, "aipharmagent");
  assert.equal(summary.share, false);
  assert.equal(summary.files, 1);
});

// ---- Streamable HTTP E2E over a real spawned server process ----
async function freePort() {
  const { createServer } = await import("node:net");
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function rpc(base, token, body) {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await toolText(response) };
}

test("owner and reader tool surfaces, get_evidence, 401 and capacity over Streamable HTTP", async () => {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:http");
  const root = path.resolve(import.meta.dirname, "..");
  // A local stub answers every SWM query with no bindings: this test proves transport/auth/limit
  // behaviour, not retrieval content (that is evidence.test.mjs).
  const stub = createServer((req, res) => {
    let size = 0;
    req.on("data", (chunk) => { size += chunk.length; if (size > 1_000_000) req.destroy(); });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { bindings: [] } }));
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const stubUrl = `http://127.0.0.1:${stub.address().port}`;
  const port = await freePort();
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env, AIPHARM_MCP_PORT: String(port), AIPHARM_MCP_HOST: "127.0.0.1",
      AIPHARM_READER_TOKEN: "e2e-reader-token", AIPHARM_OWNER_TOKEN: "e2e-owner-token",
      AIPHARM_ALLOWED_HOSTS: "127.0.0.1", DKG_API_URL: stubUrl, DKG_API_TOKEN: "node-token",
    },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const health = await fetch(`${base}/health`);
        if (health.ok) break;
      } catch { /* not listening yet */ }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const bogus = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer bad-token", "content-type": "application/json" }, body: "{}" });
    assert.equal(bogus.status, 401);

    const pubListRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list", params: {} }),
    });
    assert.equal(pubListRes.status, 200);
    const pubTools = JSON.parse(await toolText(pubListRes)).result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(pubTools, ["get_billing_act", "get_clinical_evidence", "get_decision_tree", "get_document", "get_evidence", "get_guideline", "get_practice_question", "get_professional_activity", "get_protocol", "graph_info", "list_billing_acts", "list_clinical_evidence", "list_decision_trees", "list_guidelines", "list_practice_questions", "list_professional_activities", "list_topics", "lookup_billing_code", "lookup_counter_matrix", "lookup_drug_interaction", "lookup_drug_reference", "lookup_lab_interval", "lookup_lab_requisition", "lookup_lactation_pregnancy", "lookup_pediatric_dosing", "lookup_piq_vaccine", "lookup_practice_notes", "lookup_renal_hepatic_dosing", "lookup_safety_alerts", "lookup_travel_destination", "search_catalog", "search_evidence", "search_graph", "search_products", "search_protocols", "semantic_clinical_search"]);

    const list = (token) => rpc(base, token, { jsonrpc: "2.0", id: 10, method: "tools/list", params: {} });
    const readerTools = JSON.parse((await list("e2e-reader-token")).text).result.tools.map((tool) => tool.name).sort();
    for (const name of ["get_billing_act", "get_clinical_evidence", "get_decision_tree", "get_document", "get_evidence", "get_guideline", "get_practice_question", "get_professional_activity", "get_protocol", "graph_info", "list_billing_acts", "list_clinical_evidence", "list_decision_trees", "list_guidelines", "list_practice_questions", "list_professional_activities", "list_topics", "lookup_billing_code", "lookup_counter_matrix", "lookup_drug_interaction", "lookup_drug_reference", "lookup_lab_interval", "lookup_lab_requisition", "lookup_lactation_pregnancy", "lookup_pediatric_dosing", "lookup_piq_vaccine", "lookup_practice_notes", "lookup_renal_hepatic_dosing", "lookup_safety_alerts", "lookup_travel_destination", "search_catalog", "search_evidence", "search_graph", "search_products", "search_protocols", "semantic_clinical_search"]) assert.ok(readerTools.includes(name), name);
    assert.equal(readerTools.includes("stage_source"), false, "a reader can never stage a source");

    const ownerTools = JSON.parse((await list("e2e-owner-token")).text).result.tools.map((tool) => tool.name);
    assert.ok(ownerTools.includes("stage_source"), "the owner token exposes stage_source");

    // A reader cannot even call the owner tool by name: the tool is not registered for that session.
    const deniedStage = await rpc(base, "e2e-reader-token", {
      jsonrpc: "2.0", id: 9, method: "tools/call",
      params: { name: "stage_source", arguments: { text: "synthetic", noPatientData: true } },
    });
    assert.match(deniedStage.text, /not found|unknown|error/i);

    const info = JSON.parse((await rpc(base, "e2e-reader-token", { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "graph_info", arguments: {} } })).text);
    assert.equal(info.contextGraphId, "pharmasoins");
    assert.equal(info.legacyArchiveContextGraphId, "aipharmagent");
    assert.equal(info.view, "shared-working-memory");

    const evidence = JSON.parse((await rpc(base, "e2e-reader-token", {
      jsonrpc: "2.0", id: 12, method: "tools/call",
      params: { name: "get_evidence", arguments: { id: "https://aipharmagent.org/claim/pl67-2024-c31-presentation/c08" } },
    })).text);
    assert.equal(evidence.view, "shared-working-memory");
    assert.equal(evidence.evidence, null, "nothing is invented when SWM has no match");
    assert.match(evidence.warning, /automatically curated; not human verified/);

    const search = JSON.parse((await rpc(base, "e2e-reader-token", {
      jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "search_evidence", arguments: { term: "Loi 67" } },
    })).text);
    assert.deepEqual(search.evidence, []);

    // 60 read calls per token per 60s: the 61st is refused with a bounded capacity error.
    const sparql = 'SELECT ?o WHERE { <https://aipharmagent.org/doc/p10-consolide-2026-10-15> <http://www.w3.org/2000/01/rdf-schema#label> ?o } LIMIT 1';
    let refused = null;
    for (let index = 0; index < 62 && !refused; index++) {
      const out = await rpc(base, "e2e-reader-token", { jsonrpc: "2.0", id: 100 + index, method: "tools/call", params: { name: "search_graph", arguments: { sparql } } });
      if (/capacity/i.test(out.text)) refused = out.text;
    }
    assert.ok(refused, "the read cap is enforced");
    assert.match(refused, /retry later/);
  } finally {
    child.kill("SIGKILL");
    await new Promise((resolve) => stub.close(resolve));
  }
});

test("POST /mcp rejects malformed JSON and oversized payloads with bounded JSON errors and no stack traces", async () => {
  const server = await appServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const malformed = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: '{"broken":',
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get("content-type") || "", /^application\/json/);
    const malformedText = await malformed.text();
    assert.doesNotMatch(malformedText, /SyntaxError|node_modules|body-parser|<pre>/i);
    const malformedJson = JSON.parse(malformedText);
    assert.equal(malformedJson.jsonrpc, "2.0");
    assert.equal(malformedJson.error?.code, -32700);
    assert.equal(malformedJson.id, null);

    const oversized = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ pad: "a".repeat(110 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.match(oversized.headers.get("content-type") || "", /^application\/json/);
    const oversizedText = await oversized.text();
    assert.doesNotMatch(oversizedText, /PayloadTooLargeError|node_modules|<pre>/i);
    const oversizedJson = JSON.parse(oversizedText);
    assert.equal(oversizedJson.jsonrpc, "2.0");
    assert.equal(oversizedJson.error?.code, -32700);
    assert.equal(oversizedJson.id, null);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("/api/clinical-search and /api/protocols enforce Zod bounds, JSON errors, and curation warnings", async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes("/api/query")) return originalFetch(url, opts);
    return new Response(JSON.stringify({ result: { bindings: [] } }), { status: 200 });
  };
  const server = await appServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const malformed = await fetch(`${base}/api/clinical-search`, {
      method: "POST",
      headers: { authorization: "Bearer test-reader-token", "content-type": "application/json" },
      body: '{"query":',
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get("content-type") || "", /^application\/json/);
    const malformedJson = await malformed.json();
    assert.equal(malformedJson.error, "Invalid JSON");

    const badSearch = await fetch(`${base}/api/clinical-search`, {
      method: "POST",
      headers: { authorization: "Bearer test-reader-token", "content-type": "application/json" },
      body: JSON.stringify({ query: "x".repeat(650) }),
    });
    assert.equal(badSearch.status, 400);
    assert.equal((await badSearch.json()).error, "Invalid request parameters");

    const badProtos = await fetch(`${base}/api/protocols?limit=999`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(badProtos.status, 400);

    const okProtos = await fetch(`${base}/api/protocols?limit=10`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(okProtos.status, 200);
    const okJson = await okProtos.json();
    assert.match(okJson.warning, /automatically curated; not human verified/);

    const okProtos100 = await fetch(`${base}/api/protocols?limit=100`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(okProtos100.status, 200);

    const okProtosSearch = await fetch(`${base}/api/protocols?q=clinique&limit=100&offset=50`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(okProtosSearch.status, 200);
  } finally {
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("pharmasoins-graph functions, /api/clinical-search happy path, and pharmacy-mcp outbound PII & stateless single-init work", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const {
    clearPharmasoinsGraphCache,
    listPharmasoinsProtocols,
    searchProtocols,
    getProtocol,
    searchClinicalKnowledge,
  } = await import("../pharmasoins-graph.mjs");
  const {
    assertNoOutboundPiiText,
    createPharmacyMcpServer,
  } = await import("../scripts/pharmacy-mcp.mjs");

  const protoUri = "https://pharmasoins.ca/ka/protocol/pl67-pharyngite-streptocoque";
  const mockBindings = [
    { s: { value: protoUri }, p: { value: "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" }, o: { value: "https://pharmasoins.ca/ontology#ClinicalProtocol" } },
    { s: { value: protoUri }, p: { value: "http://purl.org/dc/terms/identifier" }, o: { value: "pl67-pharyngite-streptocoque" } },
    { s: { value: protoUri }, p: { value: "http://purl.org/dc/terms/title" }, o: { value: "Pharyngite streptococcique", "xml:lang": "fr" } },
    { s: { value: protoUri }, p: { value: "http://purl.org/dc/terms/description" }, o: { value: "Évaluation INESSS en pharmacie", "xml:lang": "fr" } },
    { s: { value: protoUri }, p: { value: "https://pharmasoins.ca/ontology#framework" }, o: { value: "PL67" } },
    { s: { value: protoUri }, p: { value: "https://pharmasoins.ca/ontology#category" }, o: { value: "minor-ailment-pl67" } },
    { s: { value: protoUri }, p: { value: "https://pharmasoins.ca/ontology#curationLabel" }, o: { value: "automatically curated; not human verified" } },
    { s: { value: protoUri }, p: { value: "https://pharmasoins.ca/ontology#humanVerification" }, o: { value: "unverified" } },
    { s: { value: `${protoUri}#cit-1` }, p: { value: "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" }, o: { value: "https://pharmasoins.ca/ontology#PrimaryCitation" } },
    { s: { value: `${protoUri}#cit-1` }, p: { value: "https://pharmasoins.ca/ontology#officialUrl" }, o: { value: "https://www.inesss.qc.ca/doc" } },
    { s: { value: `${protoUri}#cit-1` }, p: { value: "http://purl.org/dc/terms/title" }, o: { value: "Guide INESSS pharyngite", "xml:lang": "fr" } },
  ];
  const indexRows = [
    {
      protocol: { value: protoUri },
      id: { value: "pl67-pharyngite-streptocoque" },
      title: { value: "Pharyngite streptococcique", "xml:lang": "fr" },
      description: { value: "Évaluation INESSS en pharmacie", "xml:lang": "fr" },
      framework: { value: "PL67" },
      category: { value: "minor-ailment-pl67" },
      verificationStatus: { value: "community-proposed" },
      curationLabel: { value: "automatically curated; not human verified" },
      humanVerification: { value: "unverified" },
    },
  ];
  const mockSparql = (sparql) => {
    if (String(sparql).includes("SELECT ?protocol ?id ?title")) return indexRows;
    if (String(sparql).includes("SELECT ?s ?p ?o")) return mockBindings;
    return [];
  };
  const mockRequest = async (_method, _path, body) => ({ result: { bindings: mockSparql(body?.sparql) } });

  const listed = await listPharmasoinsProtocols({ limit: 5, request: mockRequest });
  assert.equal(listed.protocols.length, 1);
  assert.equal(listed.protocols[0].id, "pl67-pharyngite-streptocoque");
  assert.match(listed.warning, /automatically curated; not human verified/);

  const searched = await searchProtocols({ query: "pharyngite", request: mockRequest });
  assert.equal(searched.protocols.length, 1);

  const fetchedProto = await getProtocol("pl67-pharyngite-streptocoque", { request: mockRequest });
  assert.equal(fetchedProto.protocol.id, "pl67-pharyngite-streptocoque");

  const sem = await searchClinicalKnowledge({ query: "pharyngite", includeCatalog: false, request: mockRequest });
  assert.ok(sem.matchedProtocols.length >= 1);
  assert.match(sem.warning, /automatically curated; not human verified/);

  // Outbound text PII guard catches RAMQ, phone, and email while allowing PubMed IDs like PMID 32118725.
  assert.doesNotThrow(() => assertNoOutboundPiiText({ query: "biotine PMID 32118725" }, "test"));
  assert.throws(() => assertNoOutboundPiiText({ query: "ABCD 1234 5678" }, "test"), /pii-text-refused/);
  assert.throws(() => assertNoOutboundPiiText({ note: "Appeler 514-555-0199" }, "test"), /pii-text-refused/);
  assert.throws(() => assertNoOutboundPiiText({ query: "patient@example.com" }, "test"), /pii-text-refused/);

  // Stateless Streamable HTTP evidence bridge initializes only once across repeated calls without mcp-session-id.
  const rpcMethods = [];
  const bridgeServer = createPharmacyMcpServer({
    origin: "http://127.0.0.1:8795",
    evidenceUrl: "https://mcp.example.invalid/mcp",
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      rpcMethods.push(body.method);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: { content: [{ type: "text", text: "{}" }] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const client = new Client({ name: "mcp-wave3a-test", version: "1.0.0" });
  const [cTransport, sTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([bridgeServer.connect(sTransport), client.connect(cTransport)]);
  try {
    const blocked = await client.callTool({ name: "search_protocols", arguments: { query: "ABCD 1234 5678" } });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content?.[0]?.text || "", /pii-text-refused/i);
    assert.equal(rpcMethods.length, 0);
    await client.callTool({ name: "search_protocols", arguments: { query: "pharyngite PMID 32118725" } });
    await client.callTool({ name: "semantic_clinical_search", arguments: { query: "pharyngite" } });
    assert.deepEqual(rpcMethods, ["initialize", "notifications/initialized", "tools/call", "tools/call"]);
  } finally {
    await Promise.allSettled([client.close(), bridgeServer.close()]);
  }

  // Happy path HTTP POST /api/clinical-search.
  clearPharmasoinsGraphCache();
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes("/api/query")) return originalFetch(url, opts);
    const parsed = JSON.parse(opts?.body || "{}");
    return new Response(JSON.stringify({ result: { bindings: mockSparql(parsed.sparql) } }), { status: 200 });
  };
  const httpServer = await appServer();
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  try {
    const okSearch = await fetch(`${base}/api/clinical-search`, {
      method: "POST",
      headers: { authorization: "Bearer test-reader-token", "content-type": "application/json" },
      body: JSON.stringify({ query: "pharyngite", includeCatalog: false }),
    });
    assert.equal(okSearch.status, 200);
    const okSearchJson = await okSearch.json();
    assert.equal(okSearchJson.matchedProtocols[0]?.id, "pl67-pharyngite-streptocoque");
    assert.match(okSearchJson.warning, /automatically curated; not human verified/);
  } finally {
    clearPharmasoinsGraphCache();
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
  }
});

test("searchPharmasoinsProducts and listPharmasoinsTopics enforce PHI guards and query pharmasoins SWM", async () => {
  const { searchPharmasoinsProducts, listPharmasoinsTopics, clearPharmasoinsGraphCache: resetCache } = await import("../pharmasoins-graph.mjs");
  resetCache();
  await assert.rejects(
    () => searchPharmasoinsProducts({ term: "NAM: ABCD12345678" }, ),
    /Patient-identifying/i,
  );
  await assert.rejects(
    () => searchPharmasoinsProducts({}),
    /Provide at least one/,
  );

  const calls = [];
  const fakeRequest = async (_method, _endpoint, body) => {
    calls.push(body);
    if (body.sparql.includes("ps:ProductMetadata")) {
      return {
        result: {
          bindings: [
            {
              product: "https://pharmasoins.ca/ka/dpd/12345",
              drugCode: "12345",
              din: "02240123",
              brandName: "AMOXIL",
              activeIngredients: "AMOXICILLIN TRIHYDRATE",
              dosageForm: "CAPSULE",
              route: "ORAL",
              companyName: "SYNTHETIC PHARMA",
              productStatus: "MARKETED",
              sourceDocument: "https://health-products.canada.ca/dpd-bdpp/info?lang=eng&code=12345",
              inn: "amoxicilline",
            },
          ],
        },
      };
    }
    if (body.sparql.includes("GROUP BY ?type")) {
      return {
        result: {
          bindings: [
            { type: "https://pharmasoins.ca/ontology#ClinicalProtocol", count: "55" },
            { type: "https://pharmasoins.ca/ontology#ProductMetadata", count: "160" },
          ],
        },
      };
    }
    if (body.sparql.includes("?protocol a ps:ClinicalProtocol")) {
      return {
        result: {
          bindings: [
            {
              protocol: "https://pharmasoins.ca/ka/protocol/pl67-pharyngite-streptocoque",
              id: "pl67-pharyngite-streptocoque",
              title: "Pharyngite a streptocoque@fr",
              framework: "PL67",
              category: "pl67-minor-ailment",
              verificationStatus: "unverified",
            },
          ],
        },
      };
    }
    return { result: { bindings: [] } };
  };

  const dpdResult = await searchPharmasoinsProducts({ term: "amoxicillin", request: fakeRequest });
  assert.equal(dpdResult.contextGraphId, "0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins");
  assert.equal(dpdResult.count, 1);
  assert.equal(dpdResult.items[0].din, "02240123");
  assert.deepEqual(dpdResult.items[0].matchedInns, ["amoxicilline"]);

  const topicsResult = await listPharmasoinsTopics({ request: fakeRequest });
  assert.equal(topicsResult.totalProtocols, 1);
  assert.equal(topicsResult.entityCounts.ClinicalProtocol, 55);
  assert.equal(topicsResult.entityCounts.ProductMetadata, 160);
  assert.equal(topicsResult.frameworks.PL67, 1);
  assert.ok(calls.every((c) => c.view === "shared-working-memory"));
  resetCache();
});

test("searchProtocols, search_protocols MCP tool, and GET /api/protocols paginate cleanly up to limit=100 with offset", async () => {
  const { searchProtocols, clearPharmasoinsGraphCache } = await import("../pharmasoins-graph.mjs");
  clearPharmasoinsGraphCache();

  const indexRows = Array.from({ length: 60 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const id = `pl41-proto-${num}`;
    return {
      protocol: { value: `https://pharmasoins.ca/ka/protocol/${id}` },
      id: { value: id },
      title: { value: `Protocole clinique ${num}`, "xml:lang": "fr" },
      description: { value: `Description clinique ${num}`, "xml:lang": "fr" },
      framework: { value: "PL41" },
      category: { value: "minor-ailment-pl41-pl31" },
      verificationStatus: { value: "community-proposed" },
      curationLabel: { value: "automatically curated; not human verified" },
      humanVerification: { value: "unverified" },
    };
  });
  const mockSparql = (sparql) => (String(sparql).includes("SELECT ?protocol ?id ?title") ? indexRows : []);
  const mockRequest = async (_method, _path, body) => ({ result: { bindings: mockSparql(body?.sparql) } });

  const all100 = await searchProtocols({ query: "clinique", limit: 100, request: mockRequest });
  assert.equal(all100.total, 60);
  assert.equal(all100.limit, 100);
  assert.equal(all100.offset, 0);
  assert.equal(all100.protocols.length, 60, "limit=100 must not truncate at 50");

  const page2 = await searchProtocols({ query: "clinique", limit: 15, offset: 50, request: mockRequest });
  assert.equal(page2.total, 60);
  assert.equal(page2.limit, 15);
  assert.equal(page2.offset, 50);
  assert.deepEqual(
    page2.protocols.map((p) => p.id),
    all100.protocols.slice(50, 60).map((p) => p.id),
  );

  const clamped = await searchProtocols({ query: "clinique", limit: 250, offset: -10, request: mockRequest });
  assert.equal(clamped.limit, 100);
  assert.equal(clamped.offset, 0);

  const highOffset = await searchProtocols({ query: "clinique", limit: 10, offset: 999, request: mockRequest });
  assert.equal(highOffset.offset, 500);
  assert.equal(highOffset.protocols.length, 0);

  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes("/api/query")) return originalFetch(url, opts);
    const body = JSON.parse(opts?.body || "{}");
    return new Response(JSON.stringify({ result: { bindings: mockSparql(body.sparql) } }), { status: 200 });
  };
  const server = await appServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const list100 = await fetch(`${base}/api/protocols?limit=100`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(list100.status, 200);
    const list100Json = await list100.json();
    assert.equal(list100Json.total, 60);
    assert.equal(list100Json.protocols.length, 60);

    const search100 = await fetch(`${base}/api/protocols?q=clinique&limit=100`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(search100.status, 200);
    const search100Json = await search100.json();
    assert.equal(search100Json.total, 60);
    assert.equal(search100Json.limit, 100);
    assert.equal(search100Json.offset, 0);
    assert.equal(search100Json.protocols.length, 60);

    const searchPaged = await fetch(`${base}/api/protocols?q=clinique&limit=100&offset=50`, {
      headers: { authorization: "Bearer test-reader-token" },
    });
    assert.equal(searchPaged.status, 200);
    const searchPagedJson = await searchPaged.json();
    assert.equal(searchPagedJson.total, 60);
    assert.equal(searchPagedJson.limit, 100);
    assert.equal(searchPagedJson.offset, 50);
    assert.equal(searchPagedJson.protocols.length, 10);
    assert.deepEqual(
      searchPagedJson.protocols.map((p) => p.id),
      search100Json.protocols.slice(50, 60).map((p) => p.id),
    );

    const mcpRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        authorization: "Bearer test-reader-token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: { name: "search_protocols", arguments: { query: "clinique", limit: 100, offset: 50 } },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpJson = JSON.parse(await toolText(mcpRes));
    assert.equal(mcpJson.total, 60);
    assert.equal(mcpJson.limit, 100);
    assert.equal(mcpJson.offset, 50);
    assert.equal(mcpJson.protocols.length, 10);
  } finally {
    clearPharmasoinsGraphCache();
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("Security Wave 1 (M17/M18): server.mjs sanitizes DKG/API errors and gates x-pharmasoins-client-ip on MCP_PROXY_SECRET", async () => {
  const { clearPharmasoinsGraphCache } = await import("../pharmasoins-graph.mjs");
  const prevSecret = process.env.AIPHARM_MCP_PROXY_SECRET;
  process.env.AIPHARM_MCP_PROXY_SECRET = "proxy-secret-wave1";
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes("/api/query")) return originalFetch(url, opts);
    return new Response("SQLITE_SECRET_PATH /srv/private/dkg error", { status: 500 });
  };
  const server = await appServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const apiErrRes = await fetch(`${base}/api/clinical-search`, {
      method: "POST",
      headers: { authorization: "Bearer test-reader-token", "content-type": "application/json" },
      body: JSON.stringify({ query: "pharyngite", includeCatalog: false }),
    });
    assert.equal(apiErrRes.status, 503);
    const apiErrText = await apiErrRes.text();
    assert.doesNotMatch(apiErrText, /\/srv\/private|SQLITE_SECRET_PATH|DKG 500/);
    assert.equal(JSON.parse(apiErrText).error, "Clinical knowledge search temporarily unavailable");

    // Spoofed x-pharmasoins-client-ip without matching secret falls back to trusted cf-connecting-ip / socket IP,
    // so varying spoofed x-pharmasoins-client-ip cannot bypass the 60/min public limit.
    let seen429 = false;
    for (let i = 0; i < 65; i += 1) {
      const r = await fetch(`${base}/api/protocols?limit=5`, {
        headers: {
          "cf-connecting-ip": "2001:db8:0:1::" + (i + 1).toString(16),
          "x-pharmasoins-client-ip": `203.0.113.${(i % 200) + 1}`,
        },
      });
      if (r.status === 429) {
        seen429 = true;
        break;
      }
    }
    assert.equal(seen429, true, "unauthenticated x-pharmasoins-client-ip and /64 IPv6 rotation must share the same /64 bucket");
  } finally {
    if (prevSecret === undefined) delete process.env.AIPHARM_MCP_PROXY_SECRET;
    else process.env.AIPHARM_MCP_PROXY_SECRET = prevSecret;
    clearPharmasoinsGraphCache();
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
