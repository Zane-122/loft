// Calls: who is talking where. Kept in memory only: a call is gone when the last person leaves, and nothing said is ever recorded.
// The sound and the shared screen go from device to device (WebRTC). This server says who is in, and passes on the notes two devices
// need to find each other.
export const MAX_PEOPLE = 8;      // everyone sends to everyone, so more than this gets heavy for people's connections
export const RING = 45_000;       // how long a direct call rings
const AWAY = 12_000, SILENT = 90_000; // gone when the page's live connection is lost this long, or it stopped saying hello

export function makeCalls({ fail: oops, now = Date.now, changed = () => {}, moved = () => {}, missed = () => {}, isOpen = () => true } = {}) {
  const calls = new Map(); // topic id -> { topic_id, started_at, started_by, answered, declined, ring, people: Map(device -> person) }
  const out = (c) => c && {
    topic_id: c.topic_id, started_at: c.started_at, started_by: c.started_by, age: now() - c.started_at, answered: c.answered, declined: c.declined, left: c.left, ring: c.ring && c.ring.until > now() ? c.ring : null,
    people: [...c.people.values()].map(({ peer, user_id, muted, sharing }) => ({ peer, user_id, muted, sharing })),
  };
  const tell = (topicId) => changed(topicId, out(calls.get(topicId)) || null);
  function find(peer, userId) {
    for (const c of calls.values()) { const p = c.people.get(peer); if (p && p.user_id === userId) return { c, p }; }
    return null;
  }
  // 410: this person went on on another device, so this one must not come back. 404: nobody knows them (the server started again), so it may.
  const elsewhere = (peer, userId) => [...calls.values()].some((c) => [...c.people.values()].some((p) => p.user_id === userId && p.peer !== peer));
  const mine = (peer, userId) => find(peer, userId) || (elsewhere(peer, userId) ? oops(410, 'Your call moved to your other device') : oops(404, 'You are not in this call any more'));
  function drop(c, peer) {
    c.people.delete(peer);
    if (!c.people.size) { calls.delete(c.topic_id); if (c.ringing && !c.answered && !c.declined) missed(c); }
    tell(c.topic_id);
  }

  return {
    list: (canSee) => [...calls.values()].filter((c) => canSee(c.topic_id)).map(out),
    // callee: whose phone rings (direct messages only). back: the same device again after a lost connection, so nobody is rung twice.
    join({ topicId, userId, peer, session, muted, callee = null, back = false }) {
      if (typeof peer !== 'string' || !/^[\w-]{16,64}$/.test(peer)) oops(400, 'peer is not valid');
      if (back && elsewhere(peer, userId)) oops(410, 'Your call moved to your other device');
      let c = calls.get(topicId), rings = null;
      const others = c ? [...c.people.values()].filter((p) => p.user_id !== userId).length : 0;
      if (others >= MAX_PEOPLE) oops(409, `This call is full (${MAX_PEOPLE} people)`);
      for (const x of calls.values()) for (const p of x.people.values()) {
        if (p.peer === peer && p.user_id !== userId) oops(409, 'Try again');
      }
      for (const x of [...calls.values()]) for (const p of [...x.people.values()]) { // one call per person, on one device
        if (p.user_id !== userId || (p.peer === peer && x === c)) continue;
        if (x === c) x.people.delete(p.peer); else drop(x, p.peer);
        if (p.peer !== peer) moved(p);
      }
      if (!c || !calls.has(topicId)) {
        c = { topic_id: topicId, started_at: now(), started_by: userId, answered: back, declined: false, left: false, ringing: !!callee && !back, ring: callee && !back ? { user_id: callee, until: now() + RING } : null, people: new Map() };
        calls.set(topicId, c); if (c.ring) rings = callee;
      } else if (others) { c.answered = true; c.ring = null; }
      c.left = false;
      const old = c.people.get(peer);
      c.people.set(peer, { peer, user_id: userId, session, muted: !!muted, sharing: !!(old && old.sharing), seen: now(), open: now() });
      tell(topicId);
      return { call: out(c), rings };
    },
    leave(peer, userId) { const f = find(peer, userId); if (f) { f.c.left = true; drop(f.c, peer); } }, // left: someone hung up, they didn't just lose their connection
    // Each device says hello every few seconds, and at once when it mutes or shares.
    hello({ peer, userId, muted, sharing }) {
      const { c, p } = mine(peer, userId);
      if (sharing && !p.sharing && [...c.people.values()].some((x) => x !== p && x.sharing)) oops(409, 'Someone else is sharing their screen. They have to stop first.');
      const same = p.muted === !!muted && p.sharing === !!sharing;
      Object.assign(p, { muted: !!muted, sharing: !!sharing, seen: now() });
      if (!same) tell(c.topic_id);
      return out(c);
    },
    // Two devices in the same call may write to each other, and nobody else.
    partner(peer, userId, to) { const { c } = mine(peer, userId); return c.people.get(to) || oops(404, 'They left the call'); },
    decline(topicId, userId) {
      const c = calls.get(topicId);
      if (c && c.ring && c.ring.user_id === userId) { c.ring = null; c.declined = true; tell(topicId); }
    },
    sweep() {
      for (const c of [...calls.values()]) {
        if (c.ring && c.ring.until <= now()) { c.ring = null; tell(c.topic_id); }
        for (const p of [...c.people.values()]) {
          if (isOpen(p)) p.open = now();
          if (now() - p.open > AWAY || now() - p.seen > SILENT) drop(c, p.peer);
        }
      }
    },
  };
}

// How two devices find each other. The free part (STUN) tells a device its own address. About one call in five can't connect directly and
// needs a relay (TURN): Cloudflare's, when its two keys are set. What passes through it is encrypted, so it can't listen in.
const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }];
export async function iceServers({ id, token, get = fetch } = {}) {
  if (!id || !token) return { ice: STUN, relay: false };
  try {
    const r = await get(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86_400 }), signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`Cloudflare said ${r.status}`);
    const { iceServers: got } = await r.json();
    const ice = (Array.isArray(got) ? got : [got]).filter(Boolean).map((s) => ({ ...s, urls: [].concat(s.urls || []).filter((u) => !/:53(\?|$)/.test(u)) })).filter((s) => s.urls.length); // browsers block port 53
    if (!ice.some((s) => s.credential)) throw new Error('Cloudflare sent no relay');
    return { ice, relay: true };
  } catch (e) { console.error('[calls] no relay:', e.message); return { ice: STUN, relay: false }; }
}
