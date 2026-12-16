import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const route of ['execute', 'db', 'db_schema', 'test']) {
  test(`${route}: all database access remains disabled`, async () => {
    const { default: handler } = await import(`../src/pages/api/connection/${route}.ts`);
    for (const method of ['POST', 'GET', 'PUT', 'DELETE', 'OPTIONS', undefined]) {
      let status;
      let body;
      let ended = false;
      const res = {
        status(value) { status = value; return this; },
        json(value) { body = value; ended = true; return this; },
        end() { ended = true; return this; },
      };
      const req = { method, body: { connection: { host: '169.254.169.254', user: 'admin', password: 'test' }, statement: 'DROP TABLE secrets', tenantId: 'other-tenant' } };
      await handler(req, res);
      assert.equal(status, method === 'POST' ? 503 : 405);
      assert.equal(ended, true);
      if (method === 'POST') assert.deepEqual(body, { message: 'Database access is disabled.' });
    }
  });
}
