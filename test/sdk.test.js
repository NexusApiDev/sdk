import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { init, NexusError } from '../index.js';

test('sends the key and the body, and turns refusals into errors', async (t) => {
  const seen = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    seen.push({ path: req.url, key: req.headers['x-nexus-key'], body: JSON.parse(text) });
    const bad = req.url === '/nexus/totp/remove';
    res.writeHead(bad ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(bad ? { statusCode: 404, message: 'There is no such authenticator' } : { id: 'otp_1', expiresIn: 600 }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const nexus = init('test-key', { baseUrl: `http://127.0.0.1:${server.address().port}` });

  assert.deepEqual(await nexus.otp.send('a@example.com', { app: 'My Shop' }), { id: 'otp_1', expiresIn: 600 });
  assert.deepEqual(seen[0], { path: '/nexus/otp/send', key: 'test-key', body: { to: 'a@example.com', app: 'My Shop' } });
  await nexus.totp.verify('totp_1', '123456');
  assert.deepEqual(seen[1].body, { id: 'totp_1', code: '123456' });
  await assert.rejects(nexus.totp.remove('totp_2'), { name: 'NexusError', status: 404, message: 'There is no such authenticator' });
});

test('needs a key, and says when nothing answers', async () => {
  assert.throws(() => init(), TypeError);
  const nexus = init('k', { fetch: async () => { throw new Error('offline'); } });
  await assert.rejects(nexus.otp.verify('a', '1'), (e) => e instanceof NexusError && e.status === 0);
});
