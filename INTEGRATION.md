# Nexus API integration

Add these to your own site or app:

- **OTP**: a 6-digit code sent by email (sign-up, sign-in, confirming an action).
- **TOTP**: codes from an authenticator app such as Google Authenticator (two-step sign-in).
- **Passkeys** (coming soon): sign-in with a fingerprint, a face or a device PIN.

Your users need no account on Nexus.

## 1. Before you start

1. Sign in at <https://customer.nexus-api.dev> and create an API key.
2. Keep the key on your server, in an environment variable:

```bash
export NEXUS_KEY="your key"
```

**Never put the key in a web page or a mobile app.** The path is always:

```
your page  →  your server  →  Nexus API (https://hub.nexus-api.dev)
```

## 2. The package (Node.js)

`@nexusapidev/sdk` has no dependencies and needs Node 18 or newer. It is an ES module.

```bash
npm install @nexusapidev/sdk
```

```js
import { init } from '@nexusapidev/sdk';

const nexus = init(process.env.NEXUS_KEY);
```

`init(apiKey, options)`:

| Option | Default | Meaning |
|---|---|---|
| `baseUrl` | `https://hub.nexus-api.dev` | Where the calls go |
| `timeout` | `15000` | Milliseconds to wait for an answer |
| `fetch` | the built-in `fetch` | Your own `fetch`, for example in tests |

| Method | Answer | Price in requests |
|---|---|---|
| `nexus.otp.send(email, { app, allowDisposable })` | `{ id, expiresIn }` | 4 |
| `nexus.otp.verify(id, code)` | `{ verified, attemptsLeft }` | free |
| `nexus.totp.setup(account, { app })` | `{ id, secret, uri, qr }` | 1 |
| `nexus.totp.verify(id, code)` | `{ verified }` | free |
| `nexus.totp.remove(id)` | | free |

## 3. Email codes (OTP)

1. The person types their email. Your server calls `send` and keeps the `id` in their session.
2. The person types the code. Your server calls `verify` with that `id`.
3. Let them in only if `verified` is `true`.

```js
// Express; req.session needs a session middleware such as express-session
// npm install express-rate-limit
import { rateLimit } from 'express-rate-limit';

// every send is paid from your balance: limit one visitor, per quarter hour and per day
const sendLimit = [
  rateLimit({ windowMs: 15 * 60_000, limit: 5 }),
  rateLimit({ windowMs: 24 * 60 * 60_000, limit: 20 }),
];
const checkLimit = rateLimit({ windowMs: 60_000, limit: 10 });

app.use(express.json()); // req.body

app.post('/login/code', sendLimit, async (req, res) => {
  const { id } = await nexus.otp.send(req.body.email, { app: 'My Shop' });
  req.session.otp = { id, email: req.body.email };
  res.sendStatus(204);
});

app.post('/login/check', checkLimit, async (req, res) => {
  if (!req.session.otp) return res.status(400).json({ message: 'Ask for a code first' });
  const { verified, attemptsLeft } = await nexus.otp.verify(req.session.otp.id, req.body.code);
  if (!verified) return res.json({ verified, attemptsLeft });
  const user = await db.users.findOrCreate(req.session.otp.email); // yours
  // a new session after a sign-in
  req.session.regenerate((error) => {
    if (error) return res.sendStatus(500);
    req.session.user = { id: user.id, name: user.email };
    req.session.signedInAt = Date.now();
    res.json({ verified });
  });
});
```

**Protect your own "send" endpoint.** It is open to anyone who finds it, and each call costs you requests: a script
with many addresses can use up your balance. Limit it for one visitor (as above), and on a public form add a CAPTCHA
such as Cloudflare Turnstile: a limit by address alone does not stop many addresses. These limits are counted in memory,
so with several instances or serverless use a shared store. Behind a proxy, set `trust proxy` to the number of proxies,
for example `app.set('trust proxy', 1)`, never to `true`: a visitor could then fake their address.

- A code works once, for 10 minutes and 5 tries. When `attemptsLeft` is 0, send a new code.
- `app` is the name shown in the letter: 2 to 30 letters, numbers, spaces, `-` or `_`. It cannot name Nexus.
- Temporary (disposable) addresses are refused unless you pass `allowDisposable: true`.
- **Your own letter:** write it under "Your own email" on the OTP page of your cabinet. Once saved it is sent instead of ours, and `app` is not used. Your code stays the same.

## 4. Authenticator apps (TOTP)

Keep the session on your server (a session store), not in a cookie: the answer of `setup` holds a picture and is too
big for a cookie, and it holds the secret.

Keep two fields for each person: `totpId` and `totpOn`.

Your server:

```js
// auth: your own check that the person is signed in; req.session and db are yours
app.post('/2fa/setup', auth, async (req, res) => {
  if (req.user.totpOn) return res.status(400).json({ message: 'Already on' });
  // kept until it is confirmed: a reload shows the same QR code and costs nothing
  req.session.made ??= await nexus.totp.setup(req.user.email, { app: 'My Shop' });
  const { qr, secret, design } = req.session.made;
  res.json({ qr, secret, design });
});

// the id stays on the server, it never comes from the browser
app.post('/2fa/confirm', auth, async (req, res) => {
  const { made } = req.session;
  if (!made) return res.status(400).json({ message: 'Start again' });
  const { verified } = await nexus.totp.verify(made.id, req.body.code);
  if (verified) {
    await db.users.update(req.user.id, { totpId: made.id, totpOn: true });
    delete req.session.made;
  }
  res.json({ verified });
});
```

Your page, shown only while `totpOn` is false. The script draws the window; it talks to your server only, so the key never reaches the page:

```html
<!-- the whole block: only while totpOn is false, because once connected setup refuses -->
<div id="totp"></div>
<script src="https://nexus-api.dev/js/totp.js"></script>
<script>
  NexusTotp.mount('#totp', {
    setup: '/2fa/setup',
    confirm: '/2fa/confirm',
    headers: {}, // your CSRF token, if your server asks for one
    onDone: () => location.reload(), // the page comes back without the window
  });
</script>
```

- To give the window your colour and texts, set them under "Your own design" on the TOTP page of your Nexus account. Once saved, `setup` returns them as `design`.
- You can also draw your own page from `qr` (`<img src={qr}>`) and `secret`. Do not save the secret.
- Each `setup` makes a new QR code.
- At each sign-in, after the password, ask for the current code and call `verify` before you sign the person in. A right code works once.
- To turn it off, ask for a code, call `nexus.totp.remove(id)` and clear both fields.
- Give your users a few one-time recovery codes of your own, for a lost phone, and keep only their hashes.

## 5. Passkeys (coming soon)

Passkeys are not switched on yet: until they are, these calls answer 404.

A person signs in once your usual way, adds a passkey, and next time signs in with it. Your server needs one address:

```js
// npm install @nexusapidev/sdk express express-session
app.set('trust proxy', 1); // behind one proxy: for the limit of calls and the Secure cookie
app.use(express.json());
// in production keep sessions in a store, not in memory
app.use(session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false, cookie: { secure: 'auto', sameSite: 'lax' } }));

app.post('/passkey', nexus.passkey.handler({ origin: 'https://example.com' }));
```

In your own sign-in (password or email code), on every way of signing in, start a new session and set the person
and the time. On sign-out call `req.session.destroy()`.

```js
req.session.regenerate((error) => {
  if (error) return next(error);
  req.session.user = { id: user.id, name: user.email }; // an id never given to another person
  req.session.signedInAt = Date.now(); // a number
  res.sendStatus(204);
});
```

The page, both where people sign in and in the settings of a signed-in person:

```html
<div id="passkey"></div>
<script src="https://nexus-api.dev/js/passkey.js"></script>
<script>
  NexusPasskey.mount('#passkey', { url: '/passkey', onDone: () => location.reload() });
</script>
```

A signed-in person is offered to add a passkey; 10 minutes after `signedInAt` they are asked to sign in again.
A visitor who is not signed in is offered to sign in. After a
passkey sign-in the handler starts a new session with `req.session.user = { id }`: look up the rest by that id.

| Option | When to change it |
|---|---|
| `rpId` | Passkeys should work on several subdomains: give the parent domain. A passkey stays with it |
| `getUser(req)` | The signed-in person is not in `req.session.user`. It returns `{ id, name }` or nothing |
| `signIn(req, userId)` | You start your session another way. Make it a new session |
| `canAdd(req, user)` | You decide differently who may add a passkey now |
| `limit` | 20 calls a minute from one address, counted in this process. `0` if you limit it yourself |

With passport, give both `getUser` and `signIn`, and set `req.session.signedInAt` inside your own `req.login` callback
(passport starts a new session there):

```js
nexus.passkey.handler({
  origin: 'https://example.com',
  getUser: (req) => req.user && { id: req.user.id, name: req.user.email },
  signIn: async (req, userId) => {
    const user = await db.users.find(userId); // yours
    await new Promise((done, fail) => req.login(user, (error) => (error ? fail(error) : done())));
    req.session.signedInAt = Date.now();
  },
});
```

- Set `trust proxy` to the number of proxies in front of you, or all visitors count as one address.
- A test key works on `http://localhost` only. Saving a passkey costs 1 request, signing in is free.
- Keep a second way in: a device can be lost. `nexus.passkey.list(userId, { rpId })` and `remove(id, { rpId })` manage them.
  **Before `remove`, check that the id is in the list of the signed-in person:** Nexus knows your key, not who is asking.
  Remove them all when you delete a person.
- **Choose the domain once.** Passkeys belong to `rpId`: on another domain none of them works, and they cannot be moved.
  If you may use several subdomains later, give the parent domain as `rpId` from the start.
- Calls that sign people in (`login/options`, `login/verify`) have a limit of their own, 600 a minute for your account. They do not
  use up the 60 a minute of your other calls.
- A very old security key that cannot keep a passkey is refused when it is added.
- Tell people by email when a passkey is added or removed, and ask them to sign in again before both.

## 6. Errors

A refused call throws `NexusError` with `message` and `status`. **A wrong code is not an error:** look at `verified`.

```js
import { NexusError } from '@nexusapidev/sdk';

try {
  await nexus.otp.send(email);
} catch (e) {
  // e.message says which limit it is; e.retryAfter is the seconds to wait, when known
  if (e instanceof NexusError && e.status === 429) return res.status(429).json({ message: 'Wait and try again' });
  throw e;
}
```

| Status | Meaning |
|---|---|
| 0 | No answer (network or timeout) |
| 400 | A field is missing or not allowed, or the address cannot get mail |
| 401 | The key is missing or wrong |
| 402 | Not enough requests left |
| 403 | The key is switched off or not allowed here, or the account is suspended |
| 404 | No such authenticator or passkey, or the service is not available |
| 409 | This passkey is already saved |
| 410 | The passkey window was open for more than 5 minutes, or its answer was used already. Start again |
| 429 | Too many calls. Wait and try again |

Status 0 on `otp.send` means no answer came: the code may still have been sent and paid for. Without the `id` it
cannot be checked, and a new code for the same address can be sent after 2 minutes.

With Express 4, catch errors in `async` handlers yourself; Express 5 passes them to your error handler.

## 7. Testing and limits

Make a **test key** (New key, Kind: Test). It is free up to 50 calls a day that would be paid, works from the one IP
address you give it, sends codes to the one email you give it, and connects one authenticator phone. It checks 5
right codes a day for the email, and 5 for the authenticator (remove it and set up again).

| Limit | Value |
|---|---|
| Calls with one key | 60 a minute |
| Calls from one IP address, with any keys | 120 a minute |
| Codes to one address | 1 in 2 minutes and 5 an hour (counted for all accounts together), 10 a day from your account |
| Codes from one account | 200 a day |
| Tries on one code | 5 |
| Tries on one authenticator | 5 a minute, 30 an hour, 100 a day |

## 8. Without the package

Any language can call the API: `POST`, JSON, and the key in the `x-nexus-key` header.

| Path | Body |
|---|---|
| `/nexus/otp/send` | `{ "to": "anna@example.com", "app": "My Shop" }` |
| `/nexus/otp/verify` | `{ "id": "…", "code": "123456" }` |
| `/nexus/totp/setup` | `{ "account": "anna@example.com", "app": "My Shop" }` |
| `/nexus/totp/verify` | `{ "id": "…", "code": "123456" }` |
| `/nexus/totp/remove` | `{ "id": "…" }` |

```bash
curl -X POST https://hub.nexus-api.dev/nexus/otp/send \
  -H "x-nexus-key: $NEXUS_KEY" \
  -H "content-type: application/json" \
  -d '{"to":"anna@example.com","app":"My Shop"}'
```

A refused call answers `{ "statusCode": 401, "message": "…" }`.
