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

## Authenticator apps

```js
const { id, qr, secret } = await nexus.totp.setup('anna@example.com', { app: 'My Shop' });
// show the window (see INTEGRATION.md) or <img src={qr}>; save only id with the person
const { verified } = await nexus.totp.verify(id, req.body.code);
await nexus.totp.remove(id);
```

Setup is paid, checking and removing are free.

## Errors

A refused call throws `NexusError` with `message` and `status` (0 when there was no answer).
A wrong code is not an error: look at `verified`.

```js
import { NexusError } from '@nexusapidev/sdk';

try {
  await nexus.otp.send(email);
} catch (e) {
  if (e instanceof NexusError && e.status === 429) return res.status(429).send('Wait a minute');
  throw e;
}
```
