/* Clutch server. One object, the Beach, runs the round that everyone shares.
   It decides which coins race, follows how far along they are, locks picks, scores them and keeps the leaderboard.
   Browsers only ever send "I pick number 3" or "call me this": every number that counts is worked out here. */

const FULL = 600e3, LOCK = 300e3, REST = 16e3, TICK = 4e3, SOCKETS_PER_IP = 25;
/* ---------- one person, one turtle. Nothing here can prove who somebody is, so each rule just makes faking slower and dearer ---------- */
const PER_HOME = 3,        // players who can pick in one round from one internet connection
  NEW_PER_HOME = 6,        // brand new players one connection can make in a day
  FRESH = 3600e3,          // a player counts as brand new for its first hour
  CROWD = 5,               // this many brand new players on the same turtle looks organised
  CLAIM_DAYS = 2;
// rented servers and VPNs. Plenty of real people use a VPN, so they can play, but one provider only gets so many turtles
// a round and its winners are held for a look. Apple's private relay (Cloudflare, Akamai, Fastly) is left out: that is ordinary iPhones
const PER_RENTED = 12, RENTED = /amazon|\baws\b|google cloud|microsoft|\bazure|digital ?ocean|linode|vultr|choopa|constant company|\bovh|hetzner|contabo|leaseweb|\bm247|datacamp|cdn77|scaleway|oracle|alibaba|tencent|hostinger|\bionos|hosting|\bvpn|\bproxy|data ?cent(er|re)|\bcolocation|quadranet|psychz|zenlayer|hostroyale|packethub|tzulo|clouvider|ipxo/i;
const SWAP = { still: 75e3, least: 45e3, fell: .55, floor: 25 }, LOW = 30, TOP = 72, BAR = { tx: 20, vol: 500, sol: .15 };
// Solana's free readers turn Cloudflare away, so progress comes from Jupiter (two addresses), backed up by what a few
// visitors' browsers read from Solana themselves. With a secret named HELIUS_KEY it reads the chain directly, and nobody's browser is asked
const JUP = ['https://datapi.jup.ag/v1/assets/search?query=', 'https://lite-api.jup.ag/tokens/v2/search?query='], SOL = 'So11111111111111111111111111111111111111112', MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BAD = /n[i1]gg|f[a4]gg|k[i1]ke|r[a4]pe|r[e3]t[a4]rd|h[i1]tl|n[a4]zi|p[o0]rn|hent|c[u]nt|puss|d[i1]ck|c[o0]ck|cum|tits|jeet|pedo|epst|s[e3]x|sh[i1]t|fuck/i;
const TAKEN = /clutch|admin|offic|support|moderat|payout|winner/i;
const cl = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), nap = ms => new Promise(r => setTimeout(r, ms));
const worth = p => Math.max(1, Math.round(100 - p));
const tick6 = s => { const t = [...String(s).toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')]; return t.length > 7 ? t.slice(0, 6).join('') + '…' : t.join('') };
const hex = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
const FIRST = 'Sandy,Salty,Sunny,Speedy,Sleepy,Lucky,Brave,Breezy,Tidal,Coral,Mellow,Rowdy,Dizzy,Golden,Stormy,Zippy'.split(','), LAST = 'Flipper,Shell,Hatchling,Paddler,Drifter,Snapper,Digger,Swimmer,Beak,Loggerhead,Surfer,Pebble'.split(',');
const nick = id => { const n = parseInt(id.slice(0, 8), 16); return FIRST[n % 16] + ' ' + LAST[(n >>> 4) % 12] + ' ' + ((n >>> 9) % 90 + 10) };
// an IPv6 home gets billions of addresses, so only the part that names the home counts
const home = ip => { if (!ip.includes(':')) return ip; const [a, b] = ip.split('::'), l = a.split(':'), r = b == null ? [] : b.split(':'); while (b != null && l.length + r.length < 8) l.push('0'); return [...l, ...r].slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') };

/* the address of a coin's bonding curve, worked out from the coin itself */
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', Q = (1n << 255n) - 19n;
const un58 = s => { let n = 0n; for (const c of s) n = n * 58n + BigInt(A58.indexOf(c)); const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n } return o };
const to58 = b => { let n = 0n, z = ''; for (const x of b) n = n * 256n + BigInt(x); let s = ''; while (n) { s = A58[Number(n % 58n)] + s; n /= 58n } for (const x of b) { if (x) break; z += '1' } return z + s };
const pw = (b, e) => { let r = 1n; b %= Q; while (e) { if (e & 1n) r = r * b % Q; b = b * b % Q; e >>= 1n } return r }, D = (Q - 121665n) * pw(121666n, Q - 2n) % Q;
const onCurve = h => { let y = 0n; for (let i = 31; i >= 0; i--) y = y * 256n + BigInt(i === 31 ? h[i] & 127 : h[i]); if (y >= Q) return false; const y2 = y * y % Q, x2 = (y2 - 1n + Q) * pw(D * y2 + 1n, Q - 2n) % Q; return x2 === 0n || pw(x2, (Q - 1n) / 2n) === 1n };
export const curveOf = async mint => { const seed = new TextEncoder().encode('bonding-curve'), tail = new TextEncoder().encode('ProgramDerivedAddress'), m = un58(mint), p = un58(PUMP); for (let bump = 255; bump > 0; bump--) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...seed, ...m, bump, ...p, ...tail]))); if (!onCurve(h)) return to58(h) } };

/* the pot wallet. The key only ever lives in the POT_KEY secret; the one thing that leaves this function is the wallet's public address */
const PK8 = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const bytes58 = (s, len) => { let n = 0n; for (const c of s) { const i = A58.indexOf(c); if (i < 0) throw 0; n = n * 58n + BigInt(i) } const o = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n } if (n) throw 0; return o };
export const potWallet = async text => {
  try {
    const t = String(text || '').trim().replace(/^["']|["']$/g, ''); if (!t) return { ok: false, why: 'empty' };
    const raw = t[0] === '[' ? Uint8Array.from(JSON.parse(t)) : t.length > 60 ? bytes58(t, 64) : bytes58(t, 32); if (raw.length !== 64) return { ok: false, why: raw.length === 32 ? 'this is an address or a short key, not a full private key' : 'wrong length' };
    const key = await crypto.subtle.importKey('pkcs8', new Uint8Array([...PK8, ...raw.slice(0, 32)]), { name: 'Ed25519' }, false, ['sign']), pub = await crypto.subtle.importKey('raw', raw.slice(32), { name: 'Ed25519' }, false, ['verify']), m = new TextEncoder().encode('clutch');
    // sign something and check it: only true if the two halves belong together
    if (!await crypto.subtle.verify('Ed25519', pub, await crypto.subtle.sign('Ed25519', key, m), m)) return { ok: false, why: 'the key does not match itself' };
    return { ok: true, address: to58(raw.slice(32)), key };
  } catch { return { ok: false, why: 'not a Solana private key' } }
};

export default {
  async fetch(req, env) {
    const u = new URL(req.url), from = req.headers.get('Origin') || '', ok = (env.ORIGINS || '').split(',').includes(from);
    const beach = env.BEACH.get(env.BEACH.idFromName('main'));
    if (u.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('This is a live connection.', { status: 426 });
      if (!ok) return new Response('Not from here.', { status: 403 });
      const h = new Headers(req.headers); h.set('x-net', encodeURIComponent(req.cf?.asOrganization || '').slice(0, 200)); h.set('x-asn', String(req.cf?.asn || '')); return beach.fetch(new Request(req, { headers: h }));
    }
    if (u.pathname === '/health') { const r = await beach.fetch(req); return new Response(r.body, { headers: { 'content-type': 'application/json', ...(ok ? { 'access-control-allow-origin': from } : {}) } }) }
    return new Response('Clutch is running. The game is at https://demonfuel14-prog.github.io/clutch/', { status: u.pathname === '/' ? 200 : 404 });
  }
};

export class Beach {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.next = null; this.bench = []; this.benchAt = 0; this.finding = false; this.thin = 0; this.err = {}; this.seen = new Map(); this.saw = new Map(); this.jupAt = 0; this.jupWait = 0; this.lastRead = 0; this.usd = 0;
    ctx.blockConcurrencyWhile(async () => {
      const q = ctx.storage.sql;
      q.exec('CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, pts INTEGER DEFAULT 0, n INTEGER DEFAULT 0, won INTEGER DEFAULT 0, streak INTEGER DEFAULT 0, best INTEGER DEFAULT 0, seen INTEGER)');
      q.exec('CREATE INDEX IF NOT EXISTS by_pts ON players(pts DESC)');
      q.exec('CREATE TABLE IF NOT EXISTS picks(round INTEGER, id TEXT, i INTEGER, p REAL, ip TEXT, won INTEGER, pts INTEGER, PRIMARY KEY(round, id))');
      q.exec('CREATE TABLE IF NOT EXISTS rounds(round INTEGER PRIMARY KEY, mint TEXT, name TEXT, mig INTEGER, at INTEGER)');
      for (const [t, c] of [['players', 'born INTEGER'], ['players', 'home TEXT'], ['players', 'dev TEXT'], ['picks', 'dev TEXT'], ['picks', 'flag TEXT'], ['picks', 'net TEXT']]) try { q.exec('ALTER TABLE ' + t + ' ADD COLUMN ' + c) } catch { }
      q.exec('CREATE INDEX IF NOT EXISTS by_home ON players(home, born)'); q.exec('CREATE INDEX IF NOT EXISTS by_dev ON players(dev)');
      q.exec('CREATE TABLE IF NOT EXISTS claims(round INTEGER, id TEXT, address TEXT, at INTEGER, state TEXT, PRIMARY KEY(round, id), UNIQUE(round, address))');
      this.s = await ctx.storage.get('s') || { round: 0, phase: 'load', end: 0, next: 0, c: [], res: null };
      this.salt = await ctx.storage.get('salt'); if (!this.salt) { this.salt = crypto.randomUUID(); await ctx.storage.put('salt', this.salt) }
    });
  }
  rows(q, ...a) { return this.ctx.storage.sql.exec(q, ...a).toArray() }
  save() { return this.ctx.storage.put('s', this.s) }
  socks() { return this.ctx.getWebSockets().filter(w => w.readyState === undefined || w.readyState === 1) }
  tell(w, m) { try { w.send(JSON.stringify(m)) } catch { } }
  all(m) { const t = JSON.stringify(m); for (const w of this.socks()) try { w.send(t) } catch { } }

  async fetch(req) {
    if (new URL(req.url).pathname === '/health') { const pot = this.env.POT_KEY ? await potWallet(this.env.POT_KEY) : null; return Response.json({ pot: pot && (pot.ok ? pot.address.slice(0, 4) + '…' + pot.address.slice(-4) : pot.why), round: this.s.round, phase: this.s.phase, coins: this.s.c.map(c => c.n + ' ' + c.t.toFixed(1)), watching: this.socks().length, lastRead: this.lastRead, source: this.src, key: !!this.env.HELIUS_KEY, held: this.held, trouble: this.err }); }
    const net = decodeURIComponent(req.headers.get('x-net') || ''), rented = RENTED.test(net) ? 1 : 0, ip = (await hex(this.salt + home(req.headers.get('CF-Connecting-IP') || '?'))).slice(0, 16), nt = rented ? (await hex(this.salt + 'net' + (req.headers.get('x-asn') || net))).slice(0, 16) : null;
    const ua = String(req.headers.get('User-Agent') || '').slice(0, 300);
    if (this.socks().filter(w => w.deserializeAttachment()?.ip === ip).length >= SOCKETS_PER_IP) return new Response('Too many tabs.', { status: 429 });
    // the beach was empty for a while: start clean instead of showing an old result
    if (this.s.phase === 'over' && Date.now() > this.s.next + 20e3) { this.s.phase = 'load'; this.s.c = []; this.s.res = null; this.findAt = 0; await this.save() }
    const pair = new WebSocketPair(), mine = pair[1]; this.ctx.acceptWebSocket(mine); mine.serializeAttachment({ ip, nt, ua: (await hex(ua)).slice(0, 12), same: /iPhone|iPad/.test(ua) ? 2 : 1 });
    this.tell(mine, this.view()); await this.wake(50);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async wake(ms) { const at = await this.ctx.storage.getAlarm(); if (at == null || at > Date.now() + ms) await this.ctx.storage.setAlarm(Date.now() + ms) }

  view() { const s = this.s; return { t: 'round', now: Date.now(), round: s.round, phase: s.phase, end: s.end, next: s.next, res: s.res, usd: this.usd, on: this.socks().length, who: this.who(), c: s.c.map(({ mint, key, n, t, p0, sol, mc, fresh, done }) => ({ mint, key, n, p: t, p0, sol, mc, fresh, done: !!done })), top: this.top() } }
  who() { const o = [0, 0, 0, 0, 0, 0]; if (this.s.phase === 'load') return o; for (const r of this.rows('SELECT i, COUNT(*) k FROM picks WHERE round=? GROUP BY i', this.s.round)) o[r.i] = r.k; return o }
  top() { return this.rows('SELECT name, pts, won, n FROM players WHERE pts>0 ORDER BY pts DESC, n ASC LIMIT 10') }
  you(id) {
    const r = this.rows('SELECT name, pts, n, won, streak, best FROM players WHERE id=?', id)[0] || { name: nick(id), pts: 0, n: 0, won: 0, streak: 0, best: 0 };
    r.rank = r.pts ? this.rows('SELECT COUNT(*) k FROM players WHERE pts>?', r.pts)[0].k + 1 : 0;
    const k = this.rows('SELECT i, p FROM picks WHERE round=? AND id=?', this.s.round, id)[0]; r.pick = k ? k.i : null; r.pickP = k ? k.p : 0; return r;
  }
  // returns why not, when this player can't be made
  player(a) { const id = a.id, now = Date.now(); if (this.rows('SELECT 1 FROM players WHERE id=?', id).length) return; if (this.rows('SELECT COUNT(*) k FROM players WHERE home=? AND born>?', a.ip, now - 864e5)[0].k >= NEW_PER_HOME) return 'Too many new players from this connection today'; let name = nick(id); for (let k = 0; this.rows('SELECT 1 FROM players WHERE name=?', name).length; k++) name = nick(id).replace(/\d+$/, '') + (100 + (parseInt(id.slice(8, 14), 16) + k * 7) % 9900); this.rows('INSERT INTO players(id,name,seen,born,home,dev) VALUES(?,?,?,?,?,?)', id, name, now, now, a.ip, a.dev) }

  async webSocketMessage(w, raw) {
    if (typeof raw !== 'string' || raw.length > 4200) return w.close(1008, 'too big');
    const a = w.deserializeAttachment() || {}, now = Date.now();
    // twenty messages in ten seconds is plenty for a person
    if (now - (a.t0 || 0) > 1e4) { a.t0 = now; a.k = 0 } if (++a.k > 20) return w.close(1008, 'slow down');
    let m; try { m = JSON.parse(raw) } catch { return } if (!m || typeof m !== 'object') return;
    if (m.t === 'hi' && this.s.phase === 'load') this.askAt = 0;
    if (m.t === 'hi') { if (typeof m.id === 'string' && /^[\w-]{20,64}$/.test(m.id)) { a.id = await hex('player' + m.id);
      // the same browser on the same connection. Clearing the page's memory doesn't change it
      a.dev = (await hex(this.salt + 'dev' + a.ip + a.ua + (typeof m.d === 'string' ? m.d.slice(0, 200) : ''))).slice(0, 16); w.serializeAttachment(a); this.tell(w, { t: 'you', ...this.you(a.id) }); if (this.s.phase === 'load') this.ask() } return }
    w.serializeAttachment(a); if (!a.id) return;
    if (m.t === 'pick') this.pick(w, a, m.i, m.round);
    else if (m.t === 'name') this.name(w, a, m.name);
    else if (m.t === 'saw' && Array.isArray(m.p) && m.round === this.s.round && m.p.length === 6) this.saw.set(a.ip, { at: Date.now(), p: m.p.map((x, i) => Array.isArray(x) && m.k?.[i] === this.s.c[i]?.key && x.slice(0, 3).every(Number.isFinite) ? [cl(x[0], 0, 100), cl(x[1], 0, 200), cl(x[2], 0, 2000), x[3] === 1] : null) });
    else if (m.t === 'claim') this.claim(w, a, m);
    else if (m.t === 'seen' && Array.isArray(m.m)) { for (const x of m.m.slice(0, 80)) if (typeof x === 'string' && MINT.test(x)) this.seen.set(x, Date.now()); while (this.seen.size > 240) this.seen.delete(this.seen.keys().next().value); if ((this.s.phase === 'load' || this.s.phase === 'over') && !this.next) { this.findAt = 0; await this.wake(20) } }
  }
  // browsers can see the busy lists that turn this server away, so a few of them are asked what is trading.
  // It is only a tip: every coin is looked up here before it can race, and ranked on numbers from here
  ask() { const now = Date.now(); if (now - (this.askAt || 0) < 15e3) return; this.askAt = now; const L = this.socks().filter(w => w.deserializeAttachment()?.id); for (let k = 0; k < 4 && L.length; k++) this.tell(L.splice(Math.random() * L.length | 0, 1)[0], { t: 'scout' }) }
  pick(w, a, i, round) {
    const s = this.s, no = why => this.tell(w, { t: 'no', why, ...this.you(a.id) });
    if (round !== s.round || s.phase !== 'pick' || Date.now() >= s.end - FULL + LOCK) return no('Picks are locked');
    if (i === null) { this.rows('DELETE FROM picks WHERE round=? AND id=?', s.round, a.id); return this.tell(w, { t: 'you', ...this.you(a.id) }) }
    const c = Number.isInteger(i) && s.c[i]; if (!c || c.done) return no('That one is gone');
    if (Date.now() - this.lastRead > 20e3) return no('Catching up with the coins');
    const others = this.rows('SELECT ip, dev FROM picks WHERE round=? AND id<>? AND (ip=? OR dev=?)', s.round, a.id, a.ip, a.dev);
    if (others.filter(o => o.dev === a.dev).length >= a.same) return no('This device already has a turtle in this race');
    if (others.length >= PER_HOME) return no('Your connection already has ' + PER_HOME + ' turtles in this race');
    if (a.nt && this.rows('SELECT COUNT(*) k FROM picks WHERE round=? AND net=? AND id<>?', s.round, a.nt, a.id)[0].k >= PER_RENTED) return no('Too many turtles from this VPN. Try without it');
    const why = this.player(a); if (why) return no(why);
    this.rows('INSERT INTO picks(round,id,i,p,ip,dev,flag,net) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(round,id) DO UPDATE SET i=excluded.i, p=excluded.p', s.round, a.id, i, c.t, a.ip, a.dev, a.nt ? 'rented' : null, a.nt);
    this.tell(w, { t: 'you', ...this.you(a.id) });
  }
  name(w, a, v) {
    v = typeof v === 'string' ? v.trim().replace(/ +/g, ' ') : ''; const no = why => this.tell(w, { t: 'badname', why }), flat = v.replace(/[^a-z0-9]/gi, '');
    if (!/^[A-Za-z0-9 _-]{3,16}$/.test(v) || flat.length < 3) return no('Use 3 to 16 letters or numbers');
    if (BAD.test(v) || BAD.test(flat) || TAKEN.test(flat)) return no('Pick a different name');
    if (this.rows('SELECT 1 FROM players WHERE name=? AND id<>?', v, a.id).length) return no('Someone has that name');
    const nope = this.player(a); if (nope) return no(nope); this.rows('UPDATE players SET name=? WHERE id=?', v, a.id); this.tell(w, { t: 'you', named: true, ...this.you(a.id) }); this.all({ t: 'top', top: this.top() });
  }
  /* where a winner wants to be paid. Off until the payout bot exists and PAYOUTS is set to on. One wallet is paid once a round */
  claim(w, a, m) {
    const no = why => this.tell(w, { t: 'claim', ok: false, why }); if (this.env.PAYOUTS !== 'on') return no('Payouts aren’t on yet');
    const k = Number.isInteger(m.round) && this.rows('SELECT won, flag FROM picks WHERE round=? AND id=?', m.round, a.id)[0], R = k && this.rows('SELECT at FROM rounds WHERE round=?', m.round)[0]; if (!k?.won || !R) return no('There’s no win to pay out here'); if (Date.now() - R.at > CLAIM_DAYS * 864e5) return no('That round is too old to claim');
    let real = false; try { real = typeof m.address === 'string' && MINT.test(m.address) && to58(un58(m.address)) === m.address } catch { } if (!real) return no('That isn’t a Solana address');
    const had = this.rows('SELECT id, address FROM claims WHERE round=? AND (id=? OR address=?)', m.round, a.id, m.address)[0]; if (had) return had.id === a.id ? no('You already claimed this round') : no('That wallet is already being paid for this round');
    this.rows('INSERT INTO claims VALUES(?,?,?,?,?)', m.round, a.id, m.address, Date.now(), k.flag ? 'hold' : 'due'); this.tell(w, { t: 'claim', ok: true, round: m.round, hold: !!k.flag });
  }
  /* after a round: a crowd of brand new players on the winner, or several winners sharing a connection, is held back for a person to look at */
  suspect(round, i) {
    const P = this.rows('SELECT k.id, k.ip, k.i, k.flag, p.born, p.n FROM picks k JOIN players p ON p.id=k.id WHERE k.round=?', round), W = P.filter(x => x.i === i), young = x => (x.born || 0) > Date.now() - FRESH && x.n < 4, Y = W.filter(young), all = P.filter(young); let k = 0;
    const mark = (x, f) => { k++; this.rows('UPDATE picks SET flag=? WHERE round=? AND id=?', x.flag ? x.flag + ',' + f : f, round, x.id); x.flag = x.flag ? x.flag + ',' + f : f };
    if (Y.length >= CROWD && Y.length * 2 > W.length && Y.length * 10 >= all.length * 6) for (const x of Y) mark(x, 'crowd');
    const by = {}; for (const x of W) (by[x.ip] ||= []).push(x); for (const g of Object.values(by)) if (g.length > 1) for (const x of g.slice(1)) mark(x, 'shared'); return k;
  }
  webSocketClose(w, code) { try { w.close(code === 1005 || code === 1006 ? 1000 : code) } catch { } }
  webSocketError() { }

  /* ---------- the clock: runs every few seconds while anyone is watching, and sleeps when nobody is ---------- */
  async alarm() {
    try { await this.turn() } catch (e) { this.err.turn = String(e?.message || e).slice(0, 160) }
    const s = this.s, on = this.socks().length, now = Date.now(); let ms = TICK;
    if (!on) { if (s.phase === 'pick' || s.phase === 'run') { if (!this.who().some(Boolean)) { s.phase = 'load'; s.c = []; this.next = null; await this.save(); return } ms = 15e3 } else return }
    else if (s.phase === 'load') ms = 1500; else if (s.phase === 'over') ms = this.next ? cl(s.next - now, 200, TICK) : 1500;
    if (s.phase === 'pick') ms = Math.min(ms, Math.max(200, s.end - FULL + LOCK - now)); if (s.phase === 'run' && s.end > now) ms = Math.min(ms, Math.max(200, s.end - now));
    await this.ctx.storage.setAlarm(now + ms);
  }
  async turn() {
    const s = this.s, now = Date.now();
    if (s.phase === 'load' || s.phase === 'over') { if (this.next && now - this.nextAt > 45e3) this.next = null; if (!this.next) { this.ask(); this.find() } if (this.next && (s.phase === 'load' || now >= s.next)) await this.begin(); return }
    await this.read(); if (s.phase === 'over') return;
    const left = s.end - Date.now();
    if (s.phase === 'pick' && left <= FULL - LOCK) { s.phase = 'run'; await this.save(); this.all({ t: 'lock' }) }
    const done = s.c.map((c, i) => [c, i]).filter(x => x[0].done).sort((a, b) => a[0].done - b[0].done)[0];
    if (this.muddle) { this.muddle = false; return this.finish(null) }
    if (done) return this.finish(done[1], true);
    if (left <= 0) { if (Date.now() - this.lastRead < 20e3) return this.finish(s.c.reduce((b, c, i) => c.t > s.c[b].t ? i : b, 0), false); if (left < -15e3) return this.finish(null); return }
    if (s.phase === 'pick' && left > FULL - LOCK + SWAP.least) { this.scout(); await this.swap() }
    this.all({ t: 'p', p: s.c.map(c => [+c.t.toFixed(2), +c.sol.toFixed(3), Math.round(c.mc * 10) / 10]), who: this.who(), on: this.socks().length, usd: this.usd, age: Date.now() - this.lastRead });
  }
  // ask a few browsers, on different connections, what Solana says right now. Their answers are used on the next turn
  look() { const by = {}; for (const w of this.socks()) { const a = w.deserializeAttachment(); if (a?.id) (by[a.ip] ||= []).push(w) } const L = Object.values(by); this.eyes = Math.min(L.length, 5); for (let k = 0; k < 5 && L.length; k++) { const g = L.splice(Math.random() * L.length | 0, 1)[0]; this.tell(g[Math.random() * g.length | 0], { t: 'look', round: this.s.round, k: this.s.c.map(c => c.key) }) } }
  told() {
    const now = Date.now(), W = [...this.saw.values()].filter(w => now - w.at < 7e3), out = {}; this.saw.clear(); if (!W.length) return null;
    this.s.c.forEach((c, i) => { const v = W.map(w => w.p[i]).filter(Boolean); if (!v.length) return; const done = v.filter(x => x[3]).length; if (done * 2 > v.length && (done > 1 || (this.eyes || 1) < 2)) { out[c.mint] = { done: true, p: 100, sol: c.sol, mc: c.mc }; return } const m = v.filter(x => !x[3]).sort((a, b) => a[0] - b[0])[(v.length - done) >> 1]; if (m) out[c.mint] = { done: false, p: Math.min(m[0], 99.9), sol: m[1], mc: m[2] } });
    return Object.keys(out).length ? out : null;
  }
  async read() {
    const s = this.s, now = Date.now(), far = now - this.jupAt; let S = null; const seen = this.told();
    if (seen && far < 11e3 && !this.env.HELIUS_KEY) S = seen;
    else { try { S = await this.curves(s.c.map(c => c.mint)); this.jupAt = Date.now(); delete this.err.read } catch (e) { this.err.read = String(e?.message || e).slice(0, 160); if (!this.env.HELIUS_KEY) S = seen } }
    if (!this.env.HELIUS_KEY) this.look(); if (!S) return;
    const gap = Date.now() - (this.lastRead || s.c[0]?.stir || 0), fin = s.c.filter(c => S[c.mint]?.done && !c.done); if (gap > 25e3 && fin.length > 1) { this.muddle = true; return }
    // two in the same look: the one that was further along got there first
    fin.sort((a, b) => b.t - a.t).forEach((c, k) => { c.done = Date.now() + k; c.t = 100 });
    for (const c of s.c) { const q = S[c.mint]; if (!q || q.done) continue; if (Math.abs(q.sol - c.sol) > .02) c.stir = Date.now(); c.sol = q.sol; c.mc = q.mc; c.t = q.p } this.lastRead = Date.now();
  }
  async begin() {
    const all = this.next, s = this.s; this.next = null; let S; try { S = await this.curves(all.map(c => c.key)) } catch (e) { this.err.read = String(e?.message || e).slice(0, 160); return }
    const good = c => { const q = S[c.key]; if (!q || q.done || q.p > TOP + 3 || q.p < c.p * .7 || q.p < 20) return false; c.p = q.p; c.sol = q.sol; c.mc = q.mc; return true }, spare = all.slice(6).filter(good), six = all.slice(0, 6).map(c => good(c) ? c : spare.shift()); if (six.some(c => !c)) return;
    const now = Date.now(); Object.assign(s, { round: s.round + 1, phase: 'pick', end: now + FULL, next: 0, res: null, c: await Promise.all(six.map(c => this.coin(c))) }); this.saw.clear(); this.lastRead = now; this.bench = []; this.benchAt = now - 34e3; await this.save(); this.all(this.view());
    this.rows('DELETE FROM picks WHERE round<?', s.round - 600);
  }
  async coin(c) { return { mint: c.mint, key: await curveOf(c.mint), n: c.n, t: c.p, p0: c.p, sol: c.sol, mc: c.mc, fresh: c.fresh, stir: Date.now(), done: 0 } }
  async finish(i, mig) {
    const s = this.s, c = s.c[i]; s.phase = 'over'; s.next = Date.now() + REST; s.res = i == null ? { dud: true } : { i, mig: !!mig }; const hit = {};
    // scores and "this round is over" are written together, so a restart can never pay the same round twice
    this.ctx.storage.transactionSync(() => {
      if (i == null) { this.rows('DELETE FROM picks WHERE round=?', s.round); return }
      this.rows('INSERT OR REPLACE INTO rounds VALUES(?,?,?,?,?)', s.round, c.mint, c.n, mig ? 1 : 0, Date.now());
      for (const k of this.rows('SELECT id, i, p FROM picks WHERE round=? AND won IS NULL', s.round)) { const won = k.i === i ? 1 : 0, pts = won ? worth(k.p) : 0; this.rows('UPDATE picks SET won=?, pts=? WHERE round=? AND id=?', won, pts, s.round, k.id); this.rows('UPDATE players SET n=n+1, won=won+?, pts=pts+?, best=MAX(best, (streak+1)*?), streak=(streak+1)*?, seen=? WHERE id=?', won, pts, won, won, Date.now(), k.id); hit[k.id] = 1 }
      this.held = this.suspect(s.round, i);
    });
    await this.save(); const top = this.top();
    for (const w of this.socks()) { const id = w.deserializeAttachment()?.id; this.tell(w, { t: 'over', now: Date.now(), next: s.next, res: s.res, p: s.c.map(c => c.t), who: this.lastWho ||= this.who(), top, you: id ? this.you(id) : null }) } this.lastWho = null; this.find();
  }

  /* ---------- a coin that dies while picks are open is swapped, unless anyone has picked it ---------- */
  async scout() { if (this.scouting || Date.now() - this.benchAt < (this.bench.length > 2 ? 55e3 : 20e3)) return; this.scouting = true; this.benchAt = Date.now(); this.ask(); try { const b = await this.six(false, true); if (b.length) this.bench = b } catch { } this.scouting = false }
  async swap() {
    const s = this.s, now = Date.now(); if (now - (this.swapAt || 0) < 8e3) return; const dead = c => c.t < SWAP.floor || c.t < c.p0 * SWAP.fell || Date.now() - c.stir > SWAP.still, free = i => !this.who()[i], i = s.c.findIndex((c, i) => dead(c) && free(i)); if (i < 0) return; this.swapAt = now;
    this.bench = this.bench.filter(b => !s.c.some(o => o.key === b.key || o.n === b.n)); if (!this.bench.length) { this.benchAt = Math.min(this.benchAt, now - 21e3); return }
    let S; try { S = await this.curves(this.bench.map(b => b.key)) } catch { return } const b = this.bench.find(b => { const q = S[b.key]; if (!q || q.done || q.p < LOW || q.p > TOP + 2 || q.p < b.p * .8) return false; b.p = q.p; b.sol = q.sol; b.mc = q.mc; return true }); if (!b) { this.bench = []; return }
    // someone may have picked it while we were looking
    if (s.phase !== 'pick' || !free(i)) return; const was = s.c[i].n; this.bench = this.bench.filter(x => x !== b); const fresh = await this.coin(b); if (s.phase !== 'pick' || !free(i)) return; s.c[i] = fresh; this.saw.clear(); await this.save(); this.all({ t: 'swap', i, was, c: { ...s.c[i], p: s.c[i].t } });
  }

  /* ---------- which coins, and how far along each one is ---------- */
  async find() { if (this.finding || this.next) return; if (Date.now() < (this.findAt || 0)) return; this.finding = true; try { this.next = await this.six(this.s.phase === 'load'); this.nextAt = Date.now(); this.fails = 0; delete this.err.find } catch (e) { this.fails = (this.fails || 0) + 1; this.findAt = Date.now() + Math.min(this.fails * 3e3, 3e4); this.err.find = String(e?.message || e).slice(0, 160) } this.finding = false }
  async curves(keys) {
    if (this.env.HELIUS_KEY && keys.length <= 6) try { const o = await this.chain(keys); if (Object.keys(o).length) { this.src = 'solana'; return o } } catch (e) { this.err.chain = String(e?.message || e).replace(/api-key=[^&\s]+/g, 'api-key=***').slice(0, 120) } this.src = 'jupiter';
    const out = {}, jobs = []; for (let i = 0; i < keys.length; i += 40) jobs.push(keys.slice(i, i + 40));
    const from = async (k, n) => { const url = JUP[n] + [...k, SOL].join(','), r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000) }); if (!r.ok) { r.body?.cancel(); throw Error('jupiter ' + (n + 1) + ' ' + r.status) } return [await r.json(), n] };
    const got = await Promise.allSettled(jobs.map(async k => {
      // whichever address turned us away last goes second for a while
      const a = Date.now() < this.jupWait ? 1 : 0; let L, n; try { [L, n] = await from(k, a) } catch (e) { if (!a) this.jupWait = Date.now() + 6e4; else this.jupWait = 0;[L, n] = await from(k, 1 - a) }
      const usd = L.find(a => a.id === SOL)?.usdPrice; if (usd > 5 && usd < 5000) this.usd = +usd.toFixed(2);
      for (const a of L) {
        if (a.id === SOL) continue; let b = a.bondingCurve;
        // the second address leaves out the progress, but on a curve the price gives it away
        if (n && typeof b !== 'number' && a.usdPrice > 0 && usd > 5) b = (1073 - Math.sqrt(30 * 1073 / (a.usdPrice / usd * 1e6))) / 7.931;
        const done = !!(a.graduatedAt || a.graduatedPool) || (!n && b >= 99.99); if (!done && !Number.isFinite(b)) continue;
        const p = done ? 100 : cl(b, 0, 99.9), left = 1073 - 7.931 * p, sol = 30 * 1073 / left - 30, t = a.stats5m || {};
        out[a.id] = { done, p, sol, mc: (30 + sol) / left * 1e3, ok: a.launchpad === 'pump.fun' && !a.isMayhem && MINT.test(a.id), sym: String(a.symbol || ''), name: String(a.name || ''), at: Date.parse(a.firstPool?.createdAt || a.createdAt) || 0, tx: (t.numBuys || 0) + (t.numSells || 0), vol: (t.buyVolume || 0) + (t.sellVolume || 0), ch: t.priceChange || 0 };
      }
    })); if (keys.length && got.every(g => g.status === 'rejected')) throw got[0].reason; return out;
  }
  async chain(mints) {
    const K = await Promise.all(mints.map(m => this.s.c.find(c => c.mint === m)?.key || curveOf(m))), out = {};
    const r = await fetch('https://mainnet.helius-rpc.com/?api-key=' + encodeURIComponent(this.env.HELIUS_KEY.trim()), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [K, { encoding: 'base64', commitment: 'confirmed' }] }), signal: AbortSignal.timeout(6000) }); if (!r.ok) { r.body?.cancel(); throw Error('solana ' + r.status) } const j = await r.json(); delete this.err.chain; if (!j.result) throw Error('solana ' + (j.error?.message || ''));
    j.result.value.forEach((v, n) => { if (!v || v.owner !== PUMP) return; const b = Uint8Array.from(atob(v.data[0]), c => c.charCodeAt(0)); if (b.length < 49) return; const d = new DataView(b.buffer), u = o => Number(d.getBigUint64(o, true)), done = b[48] === 1; out[mints[n]] = { done, p: done ? 100 : cl((1 - u(24) / 7.931e14) * 100, 0, 99.9), sol: u(32) / 1e9, mc: u(8) ? u(16) / u(8) * 1e6 : 0, ok: true } }); return out;
  }
  async six(first, bench) {
    const old = Date.now() - 240e3; for (const [k, t] of this.seen) if (t < old) this.seen.delete(k);
    const ids = [...this.seen.keys()].slice(-240); if (ids.length < 6) throw Error('waiting for tips, have ' + ids.length);
    const A = await this.curves(ids); let L = ids.filter(k => { const q = A[k]; return q && !q.done && q.ok && q.p >= 2 && q.p <= TOP && tick6(q.sym).length > 1 && !BAD.test(q.sym + ' ' + q.name) }); this.err.pool = ids.length + ' tips, ' + L.length + ' fit'; if (!L.length) throw Error('none fit'); const t0 = Date.now(); await nap(first ? 5000 : 11000); const B = await this.curves(L), now = Date.now(), span = (now - t0) / 1e3;
    L = L.map(k => { const q = B[k], a = A[k]; if (!q || q.done || q.p > TOP || q.p < 2) return null; const c = { ...q, key: k, mint: k, age: (now - q.at) / 6e4, d: (q.sol - a.sol) * 10 / span }; c.moving = Math.abs(c.d) >= BAR.sol || (c.tx >= BAR.tx && c.vol >= BAR.vol && c.ch > -40); c.heat = cl(c.d, -3, 8) * 7 + Math.min(Math.abs(c.d), 6) * 4 + Math.min(c.vol / 150, 40) + Math.min(c.tx / 12, 20) + cl(c.ch, -40, 60) * .25; return c }).filter(Boolean);
    const used = new Set(), pick = (F, n) => { const o = [], want = c => c.heat - Math.abs(c.p - 56) * .8; for (const c of L.filter(F).sort((a, b) => want(b) - want(a))) { const t = tick6(c.sym); if (used.has(t) || used.has(c.key)) continue; used.add(t); used.add(c.key); o.push(c); if (o.length === n) break } return o };
    const busy = c => c.moving, some = c => c.moving || Math.abs(c.d) >= .02 || c.tx >= 6, six = [], tidy = l => l.map(c => ({ mint: c.mint, key: c.key, n: tick6(c.sym), p: c.p, sol: c.sol, mc: c.mc, fresh: c.age <= 15 }));
    if (bench) return tidy(pick(c => c.moving && c.p >= LOW, 12));
    for (const [a, b, ok] of [[50, 62, busy], [45, 66, busy], [40, TOP, busy], [LOW, TOP, busy], [40, TOP, some], [LOW, TOP, some]]) { if (six.length < 6) six.push(...pick(c => c.p >= a && c.p <= b && ok(c), 6 - six.length)) }
    if (six.length < 6) { if (++this.thin < 3) throw Error('quiet'); six.push(...pick(c => c.p >= 20 && some(c), 6 - six.length)); if (six.length < 6) six.push(...pick(c => c.p >= 20, 6 - six.length)); if (six.length < 6) throw Error('few') } this.thin = 0;
    return tidy([...six, ...pick(c => c.p >= LOW && some(c), 6)]);
  }
}
