import test from 'node:test';
import assert from 'node:assert/strict';
process.env.AIPHARM_READER_TOKEN = 'test-reader';
process.env.AIPHARM_OWNER_TOKEN = 'test-owner';
const { createApp, sameToken } = await import('../server.mjs');

test('empty tokens never authenticate and duplicated role tokens fail closed', async () => {
  assert.equal(sameToken('', ''), false);
  assert.equal(sameToken('test-reader', ''), false);
  const oldOwner = process.env.AIPHARM_OWNER_TOKEN;
  try {
    process.env.AIPHARM_OWNER_TOKEN = process.env.AIPHARM_READER_TOKEN;
    const duplicate = await import('../server.mjs?duplicate-role-test');
    assert.throws(() => duplicate.createApp(), /tokens must be different/);
    process.env.AIPHARM_OWNER_TOKEN = '';
    const readerOnly = await import('../server.mjs?reader-only-test');
    assert.doesNotThrow(() => readerOnly.createApp());
  } finally { process.env.AIPHARM_OWNER_TOKEN = oldOwner; }
});

test('owner staging tool is invisible and inaccessible to reader', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const call = async (token, method, params) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const raw = await res.text();
    return JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) || raw);
  };
  try {
    const reader = await call('test-reader', 'tools/list', {});
    assert.deepEqual(reader.result.tools.map(t => t.name).sort(), ['get_billing_act', 'get_clinical_evidence', 'get_decision_tree', 'get_document', 'get_evidence', 'get_guideline', 'get_practice_question', 'get_professional_activity', 'get_protocol', 'graph_info', 'list_billing_acts', 'list_clinical_evidence', 'list_decision_trees', 'list_guidelines', 'list_practice_questions', 'list_professional_activities', 'list_topics', 'lookup_billing_code', 'lookup_counter_matrix', 'lookup_drug_interaction', 'lookup_drug_reference', 'lookup_lab_interval', 'lookup_lab_requisition', 'lookup_lactation_pregnancy', 'lookup_pediatric_dosing', 'lookup_piq_vaccine', 'lookup_practice_notes', 'lookup_renal_hepatic_dosing', 'lookup_safety_alerts', 'lookup_travel_destination', 'search_catalog', 'search_evidence', 'search_graph', 'search_products', 'search_protocols', 'semantic_clinical_search']);
    const owner = await call('test-owner', 'tools/list', {});
    assert.ok(owner.result.tools.some(t => t.name === 'stage_source'));
    const denied = await call('test-reader', 'tools/call', { name: 'stage_source', arguments: { text: 'source', noPatientData: true } });
    assert.ok(denied.error || denied.result?.isError);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
