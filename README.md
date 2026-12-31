# @nexusapidev/sdk

One-time codes by email (OTP) and authenticator app codes (TOTP) with [Nexus API](https://nexus-api.dev).
Plain JavaScript, no dependencies, Node 18 or newer.

**Server only.** Keep the key in an environment variable and never put it in a page or an app.

```bash
npm install @nexusapidev/sdk
```

```js
import { init } from '@nexusapidev/sdk';

const nexus = init(process.env.NEXUS_KEY);
```

## One-time codes by email

```js
const { id } = await nexus.otp.send('anna@example.com', { app: 'My Shop' }); // save id in the session
const { verified, attemptsLeft } = await nexus.otp.verify(id, req.body.code);
```

A code works once, for 10 minutes and 5 tries. Sending is paid, checking is free.

Limit your own "send" endpoint for each visitor: it is open to anyone, and every send is paid from your balance.

## Authenticator apps

```js
const { id, qr, secret } = await nexus.totp.setup('anna@example.com', { app: 'My Shop' });
// show the window (see INTEGRATION.md) or <img src={qr}>; save only id with the person
const { verified } = await nexus.totp.verify(id, req.body.code);
await nexus.totp.remove(id);
```

Setup is paid, checking and removing are free.

## Passkeys

Sign-in with a fingerprint, a face or a device PIN, on your own domain. The page uses
`<script src="https://nexus-api.dev/js/passkey.js"></script>`; your server passes the answers to Nexus.

The short way, for Express or anything like it, is one address of your server:

```js
app.use(express.json()); // and express-session before this route
app.post('/passkey', nexus.passkey.handler({ origin: 'https://example.com' }));
```

In your own sign-in (password or code) start a new session (`req.session.regenerate`), then set
`req.session.user = { id, name }` and `req.session.signedInAt = Date.now()`; destroy the session on sign-out.
A passkey can be added for 10 minutes after that. With passport see `INTEGRATION.md`.

If your site keeps these elsewhere, say how: `getUser(req)`, `signIn(req, userId)` (start a new session; `userId` is a
string), `canAdd(req, user)`. `rpId` is the host of `origin` unless given: a passkey stays with it. The address takes
20 calls a minute from one visitor (`limit`, in this process only); behind a proxy set Express `trust proxy`.

```js
// in the page
NexusPasskey.mount('#passkey', { url: '/passkey' });
```

A signed-in person is offered to add a passkey, a visitor who is not signed in to sign in. Pass `kind: 'add'` or `'signin'` to `mount`
to say it yourself.

Or call the steps yourself:

```js
const place = { origin: 'https://app.example.com', rpId: 'example.com' };

// add a passkey: only for a person who is already signed in
const { session, options } = await nexus.passkey.registerOptions(user.id, { ...place, name: user.email });
// page, with what the browser has built in (no library):
//   const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
//   const response = (await navigator.credentials.create({ publicKey })).toJSON();
const made = await nexus.passkey.register(session, response);

// sign in
const start = await nexus.passkey.loginOptions(place);
// page:
//   const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.options);
//   const response = (await navigator.credentials.get({ publicKey })).toJSON();
// Send all of toJSON(): an answer without `rawId`, `type` or `response.userHandle` may be refused.
const { verified, user } = await nexus.passkey.login(start.session, response);
```

Use an id that is never given to another person, not the email. A test key works on `http://localhost` only.
Saving a passkey is paid, signing in is free. Keep `session` on your server, tied to the visitor who started it.
Passkeys belong to `rpId`: on another domain none of them works. Before `remove`, check that the passkey is in the `list` of the signed-in person.

## Errors

A refused call throws `NexusError` with `message` and `status` (0 when there was no answer), and `retryAfter` in seconds when the answer says it.
A wrong code is not an error: look at `verified`.

```js
import { NexusError } from '@nexusapidev/sdk';

try {
  await nexus.otp.send(email);
} catch (e) {
  if (e instanceof NexusError && e.status === 429) return res.status(429).send('Wait and try again');
  throw e;
}
```
