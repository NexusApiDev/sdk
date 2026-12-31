export class NexusError extends Error {
  /**
   * `status` is the HTTP status of the answer, or 0 when there was no answer.
   * `retryAfter` is the seconds to wait, when the answer says it (the limit of calls a minute does).
   */
  constructor(message, status, options) {
    super(message, options);
    this.name = 'NexusError';
    this.status = status;
    if (options?.retryAfter !== undefined) this.retryAfter = options.retryAfter;
  }
}

/**
 * const nexus = init(process.env.NEXUS_KEY);
 * Use it on your server only: a key in a page or an app can be read by anybody.
 */
export function init(apiKey, { baseUrl = 'https://hub.nexus-api.dev', timeout = 15000, fetch = globalThis.fetch } = {}) {
  if (typeof apiKey !== 'string' || !apiKey) throw new TypeError('init needs your API key');

  async function post(path, body) {
    let res;
    let data;
    try {
      res = await fetch(`${baseUrl}/nexus/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-nexus-key': apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
        // the key must not follow a redirect to another address
        redirect: 'error',
      });
      data = await res.json().catch(() => null);
    } catch (cause) {
      throw new NexusError('Nexus API did not answer', 0, { cause });
    }
    if (!res.ok || !data) {
      // the server says the wait in a header, not in the body
      const retryAfter = Number(res.headers?.get('retry-after')) || undefined;
      throw new NexusError(data?.message ?? `Nexus API answered ${res.status}`, res.status, { retryAfter });
    }
    return data;
  }

  const nexus = {
    otp: {
      /** Emails a 6-digit code. Resolves to { id, expiresIn }. */
      send: (to, { app, allowDisposable } = {}) => post('otp/send', { to, app, allowDisposable }),
      /** Resolves to { verified, attemptsLeft }. A wrong code is an answer, not an error. */
      verify: (id, code) => post('otp/verify', { id, code }),
    },
    totp: {
      /** Resolves to { id, secret, uri, qr }. Show `qr` in an <img>; keep only `id`. */
      setup: (account, { app } = {}) => post('totp/setup', { account, app }),
      /** Resolves to { verified }. A right code works once. */
      verify: (id, code) => post('totp/verify', { id, code }),
      remove: (id) => post('totp/remove', { id }),
    },
    passkey: {
      /** For a person you have signed in. Resolves to { session, options }: give `options` to the browser. */
      registerOptions: (user, { origin, rpId, name }) => post('passkey/register/options', { user, origin, rpId, name: name || undefined }),
      /** What the browser returned. Resolves to { verified, user, id }. This is the call that is paid. */
      register: (session, response) => post('passkey/register/verify', { session, response }),
      /** Resolves to { session, options }. Without `user` the device offers the passkeys it has. */
      loginOptions: ({ origin, rpId, user }) => post('passkey/login/options', { origin, rpId, user }),
      /** Resolves to { verified, user, id }. Sign the person in only if `verified`. */
      login: (session, response) => post('passkey/login/verify', { session, response }),
      list: (user, { rpId }) => post('passkey/list', { user, rpId }),
      remove: (id, { rpId }) => post('passkey/remove', { rpId, id }),
      /** One address of your server for both adding a passkey and signing in: see `passkeyHandler`. */
      handler: (options) => passkeyHandler(nexus.passkey, options),
    },
  };
  return nexus;
}

const sessionUser = (req) => req.session.user;

const justSignedIn = (req) => Date.now() - req.session.signedInAt < 10 * 60_000;

// a new session, as after a password: an id planted before the sign-in is worth nothing
const newSession = (req, id) => new Promise((done, fail) => req.session.regenerate((error) => {
  if (error) return fail(error);
  req.session.user = { id };
  req.session.signedInAt = Date.now();
  done();
}));

/** Counts in this process only: enough to stop one address, not many. */
function limiter(limit) {
  let seen = new Map();
  let until = 0;
  return (address) => {
    if (!limit) return false;
    if (Date.now() > until) [seen, until] = [new Map(), Date.now() + 60_000];
    seen.set(address, (seen.get(address) ?? 0) + 1);
    return seen.get(address) > limit;
  };
}

// what the visitor can act on; anything else is about your key or balance and stays on the server
const FOR_VISITOR = [400, 404, 409, 410, 429];

/**
 * app.post('/passkey', nexus.passkey.handler({ origin: 'https://example.com' }));
 *
 * For Express or anything like it, with express.json() and express-session before it.
 * When a person signs in by your own password or code, start a new session (req.session.regenerate) and set both:
 *   req.session.user = { id, name };  req.session.signedInAt = Date.now();
 * Do it on every way of signing in, and destroy the session on sign-out.
 *
 * Change only what differs on your site:
 *   rpId                 the domain the passkeys belong to; the host of `origin` if not given
 *   getUser(req)         { id, name } of the signed-in person, or nothing
 *   signIn(req, userId)  starts a new session; `userId` is a string
 *   canAdd(req, user)    may this person add a passkey now; by default within 10 minutes of signing in
 *   limit                calls a minute from one address (req.ip), 20 by default; 0 if you limit it yourself.
 *                        Behind a proxy set Express "trust proxy", or all visitors count as one.
 */
function passkeyHandler(passkey, { origin, rpId, getUser = sessionUser, signIn = newSession, canAdd = justSignedIn, limit = 20 } = {}) {
  if (!origin || [getUser, signIn, canAdd].some((f) => typeof f !== 'function')) {
    throw new TypeError('handler needs "origin"; "getUser", "signIn" and "canAdd" are functions');
  }
  const { origin: own, hostname } = new URL(origin);
  rpId ??= hostname;
  const tooMany = limiter(limit);
  return async (req, res, next) => {
    try {
      if (tooMany(req.ip)) {
        res.set?.('retry-after', '60');
        return res.status(429).json({ message: 'Too many tries. Wait a minute' });
      }
      // a form on another site cannot send this type without the browser asking you first
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return res.status(415).json({ message: 'Send JSON' });
      if (req.headers.origin && req.headers.origin !== own) return res.status(403).json({ message: 'Wrong origin' });
      if (!req.session) throw new Error('nexus.passkey.handler needs a session, for example express-session');
      const { body } = req;
      if (!body) throw new Error('nexus.passkey.handler needs express.json()');
      const found = (await getUser(req)) || null;
      // without an id of their own, different people would share one passkey identity
      if (found && (found.id === undefined || found.id === null || found.id === '')) throw new Error('getUser must return { id, name }');
      const user = found && { id: String(found.id), name: found.name };
      const refuseAdd = () => res.status(403).json({ kind: 'add', message: 'Sign in again to add a passkey' });

      if (!body.id) {
        const kind = body.kind === 'add' || body.kind === 'signin' ? body.kind : user ? 'add' : 'signin';
        if (kind === 'add' && !user) return res.status(401).json({ message: 'Sign in first' });
        if (kind === 'add' && !(await canAdd(req, found))) return refuseAdd();
        const { session, options, design } = kind === 'add'
          ? await passkey.registerOptions(user.id, { origin: own, rpId, name: user.name })
          : await passkey.loginOptions({ origin: own, rpId });
        // one place for each kind: an "add" window does not undo a "sign in" window of the same visitor
        req.session.passkey = { ...req.session.passkey, [kind]: { session, ...(kind === 'add' && { user: user.id }) } };
        return res.json({ kind, options, design });
      }

      // only a new passkey carries an attestation
      const kind = body.response?.attestationObject ? 'add' : 'signin';
      const started = req.session.passkey?.[kind];
      if (!started) return res.status(410).json({ message: 'Start again' });
      req.session.passkey = { ...req.session.passkey, [kind]: undefined }; // an answer works once
      if (kind === 'add') {
        // the person who started adding must still be the one signed in, and still allowed to
        if (!user || user.id !== started.user) return res.status(401).json({ message: 'Sign in first' });
        if (!(await canAdd(req, found))) return refuseAdd();
        const { verified } = await passkey.register(started.session, body);
        return res.json({ verified });
      }
      const result = await passkey.login(started.session, body);
      if (result.verified) await signIn(req, result.user);
      return res.json({ verified: result.verified });
    } catch (e) {
      if (e instanceof NexusError && FOR_VISITOR.includes(e.status)) {
        if (e.retryAfter) res.set?.('retry-after', String(e.retryAfter));
        return res.status(e.status).json({ message: e.message });
      }
      // wrapped: an error handler must not pass the status or the words of your key's trouble to the visitor
      if (next) return next(new Error('Passkey request failed', { cause: e }));
      return res.status(500).json({ message: 'This did not work. Try again' });
    }
  };
}
