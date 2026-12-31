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

test('a refusal carries the seconds to wait, when the answer says them', async () => {
  // as the server answers: the wait is in a header
  const fetch = async () => new Response(JSON.stringify({ statusCode: 429, message: 'Too many requests' }), { status: 429, headers: { 'retry-after': '12' } });
  await assert.rejects(init('k', { fetch }).otp.verify('otp_1', '123456'), { status: 429, retryAfter: 12 });
});

const added = { id: 'c1', response: { attestationObject: 'x' } };

/** The handler against a Nexus that only notes what it is asked. */
function passkeyServer({ answer } = {}) {
  const asked = [];
  const fetch = async (url, { body }) => {
    const path = url.split('/nexus/passkey/')[1];
    asked.push([path, JSON.parse(body)]);
    if (answer) return answer(path);
    return new Response(JSON.stringify(path.endsWith('options') ? { session: 's1', options: {} } : { verified: true, user: 'u1', id: 'c1' }), { status: 200 });
  };
  const signedIn = [];
  const handle = init('k', { fetch }).passkey.handler({
    origin: 'https://a.example.com', rpId: 'example.com', getUser: (req) => req.user, signIn: (req, user) => signedIn.push(user),
    canAdd: (req) => req.fresh !== false,
  });
  const call = async (req) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(body) { out.body = body; } };
    await handle({ headers: { 'content-type': 'application/json' }, session: {}, body: {}, ...req }, res);
    return out;
  };
  return { asked, signedIn, call };
}

test('one passkey address adds for a signed-in person and signs in anyone else', async () => {
  const { asked, signedIn, call } = passkeyServer();
  const user = { id: 'u1', name: 'anna@example.com' };

  const session = {};
  assert.equal((await call({ user, session })).body.kind, 'add');
  assert.deepEqual(asked.at(-1), ['register/options', { user: 'u1', origin: 'https://a.example.com', rpId: 'example.com', name: 'anna@example.com' }]);
  assert.deepEqual((await call({ user, session, body: added })).body, { verified: true });
  assert.equal(asked.at(-1)[0], 'register/verify');
  assert.equal((await call({ user, session, body: added })).status, 410);
  assert.deepEqual(signedIn, []);

  const visitor = {};
  assert.equal((await call({ session: visitor })).body.kind, 'signin');
  await call({ session: visitor, body: { id: 'c1' } });
  assert.deepEqual(signedIn, ['u1']);

  assert.equal((await call({ user, body: { kind: 'signin' } })).body.kind, 'signin');
  assert.equal((await call({ body: { kind: 'add' } })).status, 401);
});

test('the passkey address refuses a changed person, a form post, and keeps your own troubles from the visitor', async () => {
  const { asked, call } = passkeyServer();
  const session = {};
  await call({ user: { id: 'u1' }, session });
  assert.equal((await call({ user: { id: 'u2' }, session, body: added })).status, 401);
  assert.equal(asked.length, 1);
  assert.equal((await call({ headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: { id: 'c1' } })).status, 415);

  const poor = passkeyServer({ answer: () => new Response(JSON.stringify({ message: 'Not enough requests' }), { status: 402 }) });
  assert.deepEqual(await poor.call({}), { status: 500, body: { message: 'This did not work. Try again' } });
  assert.throws(() => init('k').passkey.handler({}), TypeError);
});

test('adding needs a fresh sign-in, another origin is refused, and a key trouble is not passed on', async () => {
  const { asked, call } = passkeyServer();
  const user = { id: 7 };
  assert.deepEqual(await call({ user, fresh: false }), { status: 403, body: { kind: 'add', message: 'Sign in again to add a passkey' } });
  assert.equal((await call({ headers: { 'content-type': 'application/json', origin: 'https://evil.example' } })).status, 403);
  assert.equal(asked.length, 0);
  // a number as an id, and a sign-in window opened in the same session after the add window
  const session = {};
  await call({ user, session });
  await call({ user, session, body: { kind: 'signin' } });
  assert.equal((await call({ user, session, body: added })).status, 200);
  assert.equal(asked.at(-1)[0], 'register/verify');

  const poor = init('k', { fetch: async () => new Response(JSON.stringify({ message: 'Bad key' }), { status: 401 }) })
    .passkey.handler({ origin: 'https://a.example.com', rpId: 'example.com', getUser: () => null, signIn() {}, canAdd: () => true });
  let passed;
  await poor({ headers: { 'content-type': 'application/json' }, session: {}, body: {} }, {}, (e) => { passed = e; });
  assert.equal(passed.status, undefined);
  assert.equal(passed.cause.status, 401);
});

test('with only "origin": the session holds the person, a passkey starts a new session, one address is limited', async () => {
  const asked = [];
  const fetch = async (url, { body }) => {
    asked.push(JSON.parse(body));
    return new Response(JSON.stringify(url.endsWith('options') ? { session: 's1', options: {} } : { verified: true, user: 'u1' }));
  };
  const handle = init('k', { fetch }).passkey.handler({ origin: 'https://shop.example.com', limit: 6 });
  const session = { regenerate(done) { for (const key of ['user', 'passkey', 'signedInAt', 'planted']) delete this[key]; done(); } };
  const call = async (body = {}) => {
    const out = { status: 200 };
    await handle({ ip: '1.2.3.4', headers: { 'content-type': 'application/json' }, session, body }, { status(s) { out.status = s; return this; }, json(b) { out.body = b; } });
    return out;
  };

  session.planted = true;
  assert.equal((await call()).body.kind, 'signin');
  assert.deepEqual(asked.at(-1), { origin: 'https://shop.example.com', rpId: 'shop.example.com' });
  assert.equal((await call({ id: 'c1' })).body.verified, true);
  assert.equal(session.planted, undefined);
  assert.equal(session.user.id, 'u1');
  assert.equal((await call()).body.kind, 'add');
  session.signedInAt -= 11 * 60_000;
  assert.equal((await call()).status, 403);
  delete session.signedInAt;
  assert.equal((await call()).status, 403);
  await call();
  assert.equal((await call()).status, 429);
});

test('a person without an id is an error, and a slash after "origin" does no harm', async () => {
  const asked = [];
  const fetch = async (url, { body }) => { asked.push(JSON.parse(body)); return new Response('{"session":"s","options":{}}'); };
  const handler = init('k', { fetch }).passkey.handler({ origin: 'https://example.com/' });
  const call = async (session) => {
    let error;
    await handler({ headers: { 'content-type': 'application/json' }, session, body: {} }, { json() {} }, (e) => { error = e; });
    return error;
  };
  for (const user of ['anna@example.com', { _id: 'x' }, { id: '' }]) {
    assert.match((await call({ user, signedInAt: Date.now() })).cause.message, /getUser must return/);
  }
  assert.equal(asked.length, 0);
  await call({});
  assert.equal(asked[0].origin, 'https://example.com');
});

test('a person without a name can add a passkey', async () => {
  for (const name of [null, undefined, '']) {
    const { asked, call } = passkeyServer();
    await call({ user: { id: 'u1', name } });
    assert.deepEqual(asked, [['register/options', { user: 'u1', origin: 'https://a.example.com', rpId: 'example.com' }]]);
  }
});
