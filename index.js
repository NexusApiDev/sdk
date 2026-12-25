export class NexusError extends Error {
  /** `status` is the HTTP status of the answer, or 0 when there was no answer. */
  constructor(message, status, options) {
    super(message, options);
    this.name = 'NexusError';
    this.status = status;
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
    if (!res.ok || !data) throw new NexusError(data?.message ?? `Nexus API answered ${res.status}`, res.status);
    return data;
  }

  return {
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
  };
}
