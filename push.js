// Apple Push Notification service (APNs) sender. Token-based auth (.p8 key), HTTP/2, no dependencies.
// Configured with environment variables; without them push is simply off:
//   APNS_KEY_P8     contents of the AuthKey_XXXX.p8 (a key with "Apple Push Notifications service" enabled)
//   APNS_KEY_ID     the key's 10-character id
//   APNS_TEAM_ID    your Apple developer team id
//   APNS_BUNDLE_ID  the app's bundle id (same as IOS_BUNDLE_ID)
import http2 from 'node:http2';
import crypto from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');

export function createApns(env = process.env, { host = {} } = {}) {
  const key = (env.APNS_KEY_P8 || '').replace(/\\n/g, '\n').trim();
  const keyId = (env.APNS_KEY_ID || '').trim(), teamId = (env.APNS_TEAM_ID || '').trim(), topic = (env.APNS_BUNDLE_ID || '').trim();
  const configured = !!(key && keyId && teamId && topic);
  let jwt = null, jwtAt = 0;
  const sessions = new Map();

  function token() {
    if (jwt && Date.now() - jwtAt < 45 * 60_000) return jwt; // Apple wants a fresh token between 20 and 60 minutes
    const head = b64u(JSON.stringify({ alg: 'ES256', kid: keyId }));
    const claims = b64u(JSON.stringify({ iss: teamId, iat: Math.floor(Date.now() / 1000) }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
    jwt = `${head}.${claims}.${b64u(sig)}`; jwtAt = Date.now();
    return jwt;
  }
  function session(origin) {
    let s = sessions.get(origin);
    if (s && !s.closed && !s.destroyed) return s;
    s = http2.connect(origin);
    s.on('error', () => sessions.delete(origin));
    s.on('close', () => sessions.delete(origin));
    s.setTimeout(60_000, () => s.close());
    sessions.set(origin, s);
    return s;
  }
  // Resolves { ok, status, reason }. reason "BadDeviceToken"/"Unregistered"/"DeviceTokenNotForTopic" means drop the token.
  function send(deviceToken, payload, { sandbox = false } = {}) {
    if (!configured) return Promise.resolve({ ok: false, status: 0, reason: 'not-configured' });
    const origin = host.origin || (sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
    return new Promise((resolve) => {
      let done = false; const fin = (r) => { if (!done) { done = true; resolve(r); } };
      try {
        const req = session(origin).request({
          ':method': 'POST', ':path': `/3/device/${deviceToken}`, authorization: `bearer ${token()}`,
          'apns-topic': topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'content-type': 'application/json',
        });
        let status = 0, data = '';
        req.setTimeout(15_000, () => { req.close(); fin({ ok: false, status: 0, reason: 'timeout' }); });
        req.on('response', (h) => { status = h[':status']; });
        req.on('data', (d) => { data += d; });
        req.on('end', () => { let reason = ''; try { reason = JSON.parse(data).reason || ''; } catch {} fin({ ok: status === 200, status, reason }); });
        req.on('error', (e) => fin({ ok: false, status: 0, reason: e.code || 'error' }));
        req.end(JSON.stringify(payload));
      } catch (e) { fin({ ok: false, status: 0, reason: e.code || 'error' }); }
    });
  }
  const dead = (r) => r.status === 410 || ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(r.reason);
  return { configured, send, dead };
}
