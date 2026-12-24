import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLES_DIR = path.join(ROOT, 'docs', 'examples', 'mcp');
const GUIDE_PATH = path.join(ROOT, 'docs', 'mcp-ai-harnesses.md');
const MCP_URL = 'https://pharmasoins.ca/mcp';

const EXPECTED_READ_TOOLS = [
  'graph_info',
  'list_topics',
  'search_evidence',
  'get_evidence',
  'search_catalog',
  'get_document',
  'search_products',
  'search_graph',
  'search_protocols',
  'get_protocol',
  'list_guidelines',
  'get_guideline',
  'list_billing_acts',
  'get_billing_act',
  'lookup_billing_code',
  'list_professional_activities',
  'get_professional_activity',
  'list_practice_questions',
  'get_practice_question',
  'list_clinical_evidence',
  'get_clinical_evidence',
  'lookup_drug_reference',
  'lookup_travel_destination',
  'lookup_piq_vaccine',
  'lookup_lab_interval',
  'lookup_lab_requisition',
  'lookup_drug_interaction',
  'lookup_lactation_pregnancy',
  'lookup_pediatric_dosing',
  'lookup_renal_hepatic_dosing',
  'lookup_safety_alerts',
  'lookup_practice_notes',
  'list_decision_trees',
  'get_decision_tree',
  'semantic_clinical_search',
];

const SECRET_PATTERN = /(Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}|ghu_[A-Za-z0-9]{16,})/;

function readJson(filename) {
  const raw = fs.readFileSync(path.join(EXAMPLES_DIR, filename), 'utf8');
  assert.equal(SECRET_PATTERN.test(raw), false, `${filename} must not contain secrets or tokens`);
  return JSON.parse(raw);
}

test('all MCP example JSON files match their target client config shapes without secrets', () => {
  const claudeDesktop = readJson('claude-desktop.json');
  assert.equal(claudeDesktop.mcpServers?.pharmasoins?.command, 'npx');
  assert.deepEqual(claudeDesktop.mcpServers?.pharmasoins?.args, ['-y', 'mcp-remote', MCP_URL]);
  assert.equal(claudeDesktop.mcpServers?.pharmasoins?.url, undefined);

  const claudeCode = readJson('claude-code.json');
  assert.equal(claudeCode.mcpServers?.pharmasoins?.type, 'http');
  assert.equal(claudeCode.mcpServers?.pharmasoins?.url, MCP_URL);

  const opencode = readJson('opencode.json');
  assert.equal(opencode.mcp?.pharmasoins?.type, 'remote');
  assert.equal(opencode.mcp?.pharmasoins?.url, MCP_URL);
  assert.equal(opencode.mcp?.pharmasoins?.enabled, true);

  const cursor = readJson('cursor.json');
  assert.equal(cursor.mcpServers?.pharmasoins?.url, MCP_URL);
  assert.equal(cursor.mcpServers?.pharmasoins?.type, undefined);

  const spec = readJson('generic-streamable-http.json');
  assert.equal(spec.url, MCP_URL);
  assert.equal(spec.expectedContextGraphId, 'pharmasoins');
  assert.equal(spec.readOnly, true);
  assert.match(spec._note || '', /pseudoconfig/i);
});

test('docs/mcp-ai-harnesses.md documents all 35 tools, fork env vars, rate limits, and embeds no secrets', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');
  assert.equal(SECRET_PATTERN.test(guide), false, 'MCP guide must not contain real tokens or secrets');
  assert.ok(guide.includes(MCP_URL));
  assert.ok(guide.includes('pharmasoins'));
  assert.ok(guide.includes('legacyArchiveContextGraphId'));
  assert.ok(guide.includes('aipharmagent'));
  assert.ok(guide.includes('pharmasoinsContextGraphId'));
  assert.ok(guide.includes('AIPHARM_MCP_HOST=127.0.0.1'));
  assert.ok(guide.includes('60 reads/min'));
  for (const tool of EXPECTED_READ_TOOLS) {
    assert.ok(guide.includes(tool), `Missing MCP tool documentation for ${tool}`);
  }
});
