import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTemplateExecutor } from '../../src/fru-query/template-executor.cjs';

const catalog = [{ id: 'unit', datasetId: 'scores', sql: 'SELECT * FROM scores WHERE unit = $1', params: ['string'], disclosure: { classification: 'synthetic', columns: ['score'] } }];
const input = () => ({ token: 'token', templateId: 'unit', params: ['unit-a'] });

test('missing, sparse, accessor or invalid parameters never reach authorization or database', async () => {
  let calls = 0;
  const run = createTemplateExecutor({ catalog, resolveTenant: async () => 'tenant-a', authorize: async () => { calls++; }, execute: async () => { calls++; } });
  const sparse = Array(1);
  const getter = [];
  Object.defineProperty(getter, '0', { get() { throw Error('must not run'); }, enumerable: true });
  for (const params of [sparse, getter, [null], ['x'.repeat(1025)]]) assert.deepEqual(await run({ ...input(), params }), { kind: 'denied' });
  assert.equal(calls, 0);
});

test('tenant, template, request digest, and agent task binding must match before execution', async () => {
  for (const change of [{ tenantId: 'tenant-b' }, { datasetId: 'other' }, { templateId: 'other' }, { requestDigest: '0'.repeat(64) }, { taskRef: 'other' }]) {
    let executed = false;
    const run = createTemplateExecutor({ catalog, resolveTenant: async () => 'tenant-a', authorize: async (binding, execute) => execute({ ...binding, taskRef: null, ...change }, new AbortController().signal), execute: async () => { executed = true; } });
    assert.deepEqual(await run(input()), { kind: 'denied' });
    assert.equal(executed, false);
  }
});

test('parameters are snapshotted before asynchronous tenant resolution', async () => {
  let release;
  let observed;
  const gate = new Promise(resolve => { release = resolve; });
  const run = createTemplateExecutor({ catalog, resolveTenant: async () => { await gate; return 'tenant-a'; }, authorize: async (binding, execute) => execute({ ...binding, taskRef: null }, new AbortController().signal), execute: async query => { observed = query.params; return [{ score: 1, test_data: true }]; } });
  const request = input();
  const pending = run(request);
  request.params[0] = 'other';
  release();
  assert.deepEqual(await pending, [{ score: 1 }]);
  assert.deepEqual(observed, ['unit-a']);
});

test('authorization denial and aborted execution never execute SQL', async () => {
  for (const authorize of [async () => ({ kind: 'denied' }), async (binding, execute) => { const c = new AbortController(); c.abort(); return execute({ ...binding, taskRef: null }, c.signal); }]) {
    let executed = false;
    const run = createTemplateExecutor({ catalog, resolveTenant: async () => 'tenant-a', authorize, execute: async () => { executed = true; } });
    assert.deepEqual(await run(input()), { kind: 'denied' });
    assert.equal(executed, false);
  }
});
