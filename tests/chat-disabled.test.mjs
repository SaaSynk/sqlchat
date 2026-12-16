import assert from 'node:assert/strict';
import { test } from 'node:test';
import handler from '../src/pages/api/chat.ts';

test('chat refuses POST requests before parsing the body or contacting upstream', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    assert.fail('Disabled chat must not make outbound requests');
  });

  for (const headers of [
    {},
    { 'x-openai-endpoint': 'https://upstream.example.invalid' },
    { 'x-openai-key': 'test-client-key' },
    {
      'x-openai-endpoint': 'https://upstream.example.invalid',
      'x-openai-key': 'test-client-key',
      authorization: 'Bearer test-session-token',
    },
  ]) {
    const request = new Request('https://evaluation.example.invalid/api/chat', {
      method: 'POST',
      headers,
      body: 'invalid JSON',
    });
    const response = await handler(request);

    assert.equal(response.status, 503);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), {
      error: { message: 'Chat access is disabled during the FRU evaluation.' },
    });
    assert.equal(request.bodyUsed, false);
  }

  assert.equal(fetch.mock.callCount(), 0);
});

test('chat rejects unsupported methods without contacting upstream', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    assert.fail('Disabled chat must not make outbound requests');
  });

  for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const request = new Request('https://evaluation.example.invalid/api/chat', { method });
    const response = await handler(request);

    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'POST');
    assert.equal(await response.text(), '');
  }

  assert.equal(fetch.mock.callCount(), 0);
});
