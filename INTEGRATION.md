# Nexus API integration

Add two things to your own site or app:

- **OTP**: a 6-digit code sent by email (sign-up, sign-in, confirming an action).
- **TOTP**: codes from an authenticator app such as Google Authenticator (two-step sign-in).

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
app.post('/login/code', async (req, res) => {
  const { id } = await nexus.otp.send(req.body.email, { app: 'My Shop' });
  req.session.otp = { id, email: req.body.email };
  res.sendStatus(204);
});

app.post('/login/check', async (req, res) => {
  if (!req.session.otp) return res.status(400).json({ message: 'Ask for a code first' });
  const { verified, attemptsLeft } = await nexus.otp.verify(req.session.otp.id, req.body.code);
  if (verified) req.session.user = req.session.otp.email;
  res.json({ verified, attemptsLeft });
});
```

- A code works once, for 10 minutes and 5 tries. When `attemptsLeft` is 0, send a new code.
- `app` is the name shown in the letter: 2 to 30 letters, numbers, spaces, `-` or `_`. It cannot name Nexus.
- Temporary (disposable) addresses are refused unless you pass `allowDisposable: true`.
- **Your own letter:** write it under "Your own email" on the OTP page of your cabinet. After review it is sent instead of ours, and `app` is not used. Your code stays the same.

## 4. Authenticator apps (TOTP)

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

- To give the window your colour and texts, set them under "Your own design" on the TOTP page of your Nexus account. After review `setup` returns them as `design`.
- You can also draw your own page from `qr` (`<img src={qr}>`) and `secret`. Do not save the secret.
- Each `setup` makes a new QR code.
- At each sign-in, after the password, ask for the current code and call `verify` before you sign the person in. A right code works once.
- To turn it off, ask for a code, call `nexus.totp.remove(id)` and clear both fields.
- Give your users a few one-time recovery codes of your own, for a lost phone, and keep only their hashes.

## 5. Errors

A refused call throws `NexusError` with `message` and `status`. **A wrong code is not an error:** look at `verified`.

```js
import { NexusError } from '@nexusapidev/sdk';

try {
  await nexus.otp.send(email);
} catch (e) {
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
| 404 | No such authenticator, or the service is not available |
| 429 | Too many calls. Wait and try again |

With Express 4, catch errors in `async` handlers yourself; Express 5 passes them to your error handler.

## 6. Without the package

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
