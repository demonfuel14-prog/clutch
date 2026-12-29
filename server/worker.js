/* Clutch server. One object, the Beach, runs the round that everyone shares.
   It decides which coins race, reads them from Solana, locks picks, scores them and keeps the leaderboard.
   Browsers only ever send "I pick number 3" or "call me this": every number that counts is worked out here. */

const FULL = 600e3, LOCK = 300e3, REST = 16e3, TICK = 4e3, PER_IP = 4, SOCKETS_PER_IP = 25;
const SWAP = { still: 75e3, least: 45e3, fell: .55, floor: 25 }, LOW = 30, TOP = 72, BAR = { tx: 20, vol: 500, sol: .15 };
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana/', DS = 'https://api.dexscreener.com/latest/dex/search?q=';
const LOOKS = ['pumpfun', 'pump SOL', 'sol pump new', 'SOL pumpfun', 'the pumpfun', 'AI pumpfun', 'dog pumpfun', 'cat pumpfun', 'pepe pumpfun', 'elon pumpfun', 'war pumpfun', '2027 pumpfun'];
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

export default {
  async fetch(req, env) {
    const u = new URL(req.url), from = req.headers.get('Origin') || '', ok = (env.ORIGINS || '').split(',').includes(from);
    const beach = env.BEACH.get(env.BEACH.idFromName('main'));
    if (u.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('This is a live connection.', { status: 426 });
      if (!ok) return new Response('Not from here.', { status: 403 });
      return beach.fetch(req);
    }
    if (u.pathname === '/health') return beach.fetch(req);
    if (u.pathname === '/probe') {
      const J = { 'content-type': 'application/json' }, gems = async b => { const r = await fetch('https://datapi.jup.ag/v1/pools/gems', { method: 'POST', headers: J, body: JSON.stringify(b) }); return r.ok ? r.json() : { bad: r.status } };
      const g = await gems({ aboutToGraduate: { timeframe: '5m' }, recent: { timeframe: '5m' }, graduated: { timeframe: '5m' } }), h = await gems({ aboutToGraduate: { timeframe: '5m', filters: { launchpads: ['pump.fun'], minBondingCurve: 30, maxBondingCurve: 72 } } }), f = await gems({ recent: { timeframe: '5m', filters: { launchpads: ['pump.fun'], minBondingCurve: 30, maxBondingCurve: 72 } } });
      const sum = x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.pools ? { n: v.pools.length, curve: v.pools.map(p => Math.round(p.bondingCurve)).join(' '), dex: [...new Set(v.pools.map(p => p.dex + '/' + p.type))].join() } : v]));
      const mid = (h.aboutToGraduate?.pools || g.aboutToGraduate?.pools || []).filter(p => p.dex === 'pump.fun').slice(0, 6), ids = mid.map(p => p.baseAsset.id);
      const t = [], one = async url => { const a = Date.now(), r = await fetch(url), x = await r.text(); return [r.status, Date.now() - a, x] };
      for (let k = 0; k < 6; k++) { const a = await one('https://lite-api.jup.ag/tokens/v2/search?query=' + ids.join(',')), b = await one('https://datapi.jup.ag/v1/assets/search?query=' + ids.join(',')); const lite = x => { try { return JSON.parse(x).map(q => [q.symbol, q.bondingCurve, q.graduatedPool, q.updatedAt]) } catch { return x.slice(0, 100) } }; t.push([new Date().toISOString(), a[0], a[1], lite(a[2]), b[0], b[1], lite(b[2])]); await new Promise(r => setTimeout(r, 1500)) }
      const pf = ids[0] ? await one('https://frontend-api-v3.pump.fun/coins/' + ids[0]) : 0;
      return Response.json({ all: sum(g), about: sum(h), rec: sum(f), sample: mid[0], ids, t, pf: pf && [pf[0], pf[1], pf[2].slice(0, 1800)] });
    }
    return new Response('Clutch is running. The game is at https://demonfuel14-prog.github.io/clutch/', { status: u.pathname === '/' ? 200 : 404 });
  }
};

export class Beach {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.next = null; this.bench = []; this.benchAt = 0; this.finding = false; this.thin = 0; this.err = {}; this.rpc = 0; this.lastRead = 0; this.usd = 0;
    ctx.blockConcurrencyWhile(async () => {
      const q = ctx.storage.sql;
      q.exec('CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, pts INTEGER DEFAULT 0, n INTEGER DEFAULT 0, won INTEGER DEFAULT 0, streak INTEGER DEFAULT 0, best INTEGER DEFAULT 0, seen INTEGER)');
      q.exec('CREATE INDEX IF NOT EXISTS by_pts ON players(pts DESC)');
      q.exec('CREATE TABLE IF NOT EXISTS picks(round INTEGER, id TEXT, i INTEGER, p REAL, ip TEXT, won INTEGER, pts INTEGER, PRIMARY KEY(round, id))');
      q.exec('CREATE TABLE IF NOT EXISTS rounds(round INTEGER PRIMARY KEY, mint TEXT, name TEXT, mig INTEGER, at INTEGER)');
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
    if (new URL(req.url).pathname === '/health') return Response.json({ round: this.s.round, phase: this.s.phase, coins: this.s.c.map(c => c.n + ' ' + c.t.toFixed(1)), watching: this.socks().length, lastRead: this.lastRead, trouble: this.err });
    const ip = (await hex(this.salt + home(req.headers.get('CF-Connecting-IP') || '?'))).slice(0, 16);
    if (this.socks().filter(w => w.deserializeAttachment()?.ip === ip).length >= SOCKETS_PER_IP) return new Response('Too many tabs.', { status: 429 });
    const pair = new WebSocketPair(), mine = pair[1]; this.ctx.acceptWebSocket(mine); mine.serializeAttachment({ ip });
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
  player(id) { if (this.rows('SELECT 1 FROM players WHERE id=?', id).length) return; let name = nick(id); for (let k = 0; this.rows('SELECT 1 FROM players WHERE name=?', name).length; k++) name = nick(id).replace(/\d+$/, '') + (100 + (parseInt(id.slice(8, 14), 16) + k * 7) % 9900); this.rows('INSERT INTO players(id,name,seen) VALUES(?,?,?)', id, name, Date.now()) }

  async webSocketMessage(w, raw) {
    if (typeof raw !== 'string' || raw.length > 300) return w.close(1008, 'too big');
    const a = w.deserializeAttachment() || {}, now = Date.now();
    // twenty messages in ten seconds is plenty for a person
    if (now - (a.t0 || 0) > 1e4) { a.t0 = now; a.k = 0 } if (++a.k > 20) return w.close(1008, 'slow down');
    let m; try { m = JSON.parse(raw) } catch { return } if (!m || typeof m !== 'object') return;
    if (m.t === 'hi') { if (typeof m.id === 'string' && /^[\w-]{20,64}$/.test(m.id)) { a.id = await hex('player' + m.id); w.serializeAttachment(a); this.tell(w, { t: 'you', ...this.you(a.id) }) } return }
    w.serializeAttachment(a); if (!a.id) return;
    if (m.t === 'pick') this.pick(w, a, m.i, m.round);
    else if (m.t === 'name') this.name(w, a, m.name);
  }
  pick(w, a, i, round) {
    const s = this.s, no = why => this.tell(w, { t: 'no', why, ...this.you(a.id) });
    if (round !== s.round || s.phase !== 'pick' || Date.now() >= s.end - FULL + LOCK) return no('Picks are locked');
    if (i === null) { this.rows('DELETE FROM picks WHERE round=? AND id=?', s.round, a.id); return this.tell(w, { t: 'you', ...this.you(a.id) }) }
    const c = Number.isInteger(i) && s.c[i]; if (!c || c.done) return no('That one is gone');
    if (Date.now() - this.lastRead > 20e3) return no('Reconnecting to Solana');
    if (this.rows('SELECT COUNT(*) k FROM picks WHERE round=? AND ip=? AND id<>?', s.round, a.ip, a.id)[0].k >= PER_IP) return no('Too many picks from this connection');
    this.player(a.id);
    this.rows('INSERT INTO picks(round,id,i,p,ip) VALUES(?,?,?,?,?) ON CONFLICT(round,id) DO UPDATE SET i=excluded.i, p=excluded.p', s.round, a.id, i, c.t, a.ip);
    this.tell(w, { t: 'you', ...this.you(a.id) });
  }
  name(w, a, v) {
    v = typeof v === 'string' ? v.trim().replace(/ +/g, ' ') : ''; const no = why => this.tell(w, { t: 'badname', why }), flat = v.replace(/[^a-z0-9]/gi, '');
    if (!/^[A-Za-z0-9 _-]{3,16}$/.test(v) || flat.length < 3) return no('Use 3 to 16 letters or numbers');
    if (BAD.test(v) || BAD.test(flat) || TAKEN.test(flat)) return no('Pick a different name');
    if (this.rows('SELECT 1 FROM players WHERE name=? AND id<>?', v, a.id).length) return no('Someone has that name');
    this.player(a.id); this.rows('UPDATE players SET name=? WHERE id=?', v, a.id); this.tell(w, { t: 'you', named: true, ...this.you(a.id) }); this.all({ t: 'top', top: this.top() });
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
    if (s.phase === 'load' || s.phase === 'over') { if (this.next && now - this.nextAt > 45e3) this.next = null; if (!this.next) this.find(); if (this.next && (s.phase === 'load' || now >= s.next)) await this.begin(); return }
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
  async read() {
    const s = this.s; let S; try { S = await this.curves(s.c.map(c => c.key)); delete this.err.solana } catch (e) { this.err.solana = String(e?.message || e).slice(0, 160); return }
    const gap = Date.now() - (this.lastRead || s.c[0]?.stir || 0), fin = s.c.filter(c => S[c.key]?.done && !c.done); if (gap > 25e3 && fin.length > 1) { this.muddle = true; return }
    // two in the same look: the one that was further along got there first
    fin.sort((a, b) => b.t - a.t).forEach((c, k) => { c.done = Date.now() + k; c.t = 100 });
    for (const c of s.c) { const q = S[c.key]; if (!q || q.done) continue; if (Math.abs(q.sol - c.sol) > .02) c.stir = Date.now(); c.sol = q.sol; c.mc = q.mc; c.t = q.p } this.lastRead = Date.now();
  }
  async begin() {
    const all = this.next, s = this.s; this.next = null; let S; try { S = await this.curves(all.map(c => c.key)) } catch (e) { this.err.solana = String(e?.message || e).slice(0, 160); return }
    const good = c => { const q = S[c.key]; if (!q || q.done || q.p > TOP + 3 || q.p < c.p * .7 || q.p < 20) return false; c.p = q.p; c.sol = q.sol; c.mc = q.mc; return true }, spare = all.slice(6).filter(good), six = all.slice(0, 6).map(c => good(c) ? c : spare.shift()); if (six.some(c => !c)) return;
    const now = Date.now(); Object.assign(s, { round: s.round + 1, phase: 'pick', end: now + FULL, next: 0, res: null, c: six.map(c => this.coin(c)) }); this.lastRead = now; this.bench = []; this.benchAt = now - 34e3; await this.save(); this.all(this.view());
    this.rows('DELETE FROM picks WHERE round<?', s.round - 300);
  }
  coin(c) { return { mint: c.mint, key: c.key, n: c.n, t: c.p, p0: c.p, sol: c.sol, mc: c.mc, fresh: c.fresh, stir: Date.now(), done: 0 } }
  async finish(i, mig) {
    const s = this.s, c = s.c[i]; s.phase = 'over'; s.next = Date.now() + REST; s.res = i == null ? { dud: true } : { i, mig: !!mig }; const hit = {};
    // scores and "this round is over" are written together, so a restart can never pay the same round twice
    this.ctx.storage.transactionSync(() => {
      if (i == null) { this.rows('DELETE FROM picks WHERE round=?', s.round); return }
      this.rows('INSERT OR REPLACE INTO rounds VALUES(?,?,?,?,?)', s.round, c.mint, c.n, mig ? 1 : 0, Date.now());
      for (const k of this.rows('SELECT id, i, p FROM picks WHERE round=? AND won IS NULL', s.round)) { const won = k.i === i ? 1 : 0, pts = won ? worth(k.p) : 0; this.rows('UPDATE picks SET won=?, pts=? WHERE round=? AND id=?', won, pts, s.round, k.id); this.rows('UPDATE players SET n=n+1, won=won+?, pts=pts+?, best=MAX(best, (streak+1)*?), streak=(streak+1)*?, seen=? WHERE id=?', won, pts, won, won, Date.now(), k.id); hit[k.id] = 1 }
    });
    await this.save(); const top = this.top();
    for (const w of this.socks()) { const id = w.deserializeAttachment()?.id; this.tell(w, { t: 'over', now: Date.now(), next: s.next, res: s.res, p: s.c.map(c => c.t), who: this.lastWho ||= this.who(), top, you: id ? this.you(id) : null }) } this.lastWho = null; this.find();
  }

  /* ---------- a coin that dies while picks are open is swapped, unless anyone has picked it ---------- */
  async scout() { if (this.scouting || Date.now() - this.benchAt < (this.bench.length > 2 ? 55e3 : 20e3)) return; this.scouting = true; this.benchAt = Date.now(); try { const b = await this.six(false, true); if (b.length) this.bench = b } catch { } this.scouting = false }
  async swap() {
    const s = this.s, now = Date.now(); if (now - (this.swapAt || 0) < 8e3) return; const dead = c => c.t < SWAP.floor || c.t < c.p0 * SWAP.fell || Date.now() - c.stir > SWAP.still, free = i => !this.who()[i], i = s.c.findIndex((c, i) => dead(c) && free(i)); if (i < 0) return; this.swapAt = now;
    this.bench = this.bench.filter(b => !s.c.some(o => o.key === b.key || o.n === b.n)); if (!this.bench.length) { this.benchAt = Math.min(this.benchAt, now - 21e3); return }
    let S; try { S = await this.curves(this.bench.map(b => b.key)) } catch { return } const b = this.bench.find(b => { const q = S[b.key]; if (!q || q.done || q.p < LOW || q.p > TOP + 2 || q.p < b.p * .8) return false; b.p = q.p; b.sol = q.sol; b.mc = q.mc; return true }); if (!b) { this.bench = []; return }
    // someone may have picked it while we were looking
    if (s.phase !== 'pick' || !free(i)) return; const was = s.c[i].n; this.bench = this.bench.filter(x => x !== b); s.c[i] = this.coin(b); await this.save(); this.all({ t: 'swap', i, was, c: { ...s.c[i], p: s.c[i].t } });
  }

  /* ---------- which coins, and how far along each one is ---------- */
  async find() { if (this.finding || this.next) return; if (Date.now() < (this.findAt || 0)) return; this.finding = true; try { this.next = await this.six(this.s.phase === 'load'); this.nextAt = Date.now(); this.fails = 0; delete this.err.find } catch (e) { this.fails = (this.fails || 0) + 1; this.findAt = Date.now() + Math.min(this.fails * 3e3, 3e4); this.err.find = String(e?.message || e).slice(0, 160) } this.finding = false }
  async curves(keys) {
    const list = [...(this.env.RPC_URL ? [this.env.RPC_URL] : []), ...RPCS], out = {}, job = []; for (let i = 0; i < keys.length; i += 10) job.push(keys.slice(i, i + 10));
    const one = async (k, url) => {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [k, { encoding: 'base64', commitment: 'confirmed' }] }), signal: AbortSignal.timeout(7000) }); if (!r.ok) { r.body?.cancel(); throw Error('rpc ' + r.status) } const j = await r.json(); if (!j.result) throw Error(j.error?.message || 'rpc');
      j.result.value.forEach((v, n) => { if (!v) return; const b = Uint8Array.from(atob(v.data[0]), c => c.charCodeAt(0)); if (b.length < 49) return; const d = new DataView(b.buffer), u = o => Number(d.getBigUint64(o, true)), sol = u(32) / 1e9, vt = u(8), done = b[48] === 1; out[k[n]] = { done, sol, mc: vt ? u(16) / vt * 1e6 : 0, p: done ? 100 : cl((1 - u(24) / 7.931e14) * 100, 0, 99.9), ok: u(40) === 1e15 && Math.abs(u(16) / 1e9 - 30 - sol) < 1.5 } })
    };
    let why; for (let t = 0; t < list.length; t++) { const url = list[(this.rpc + t) % list.length]; let left = job, bad = []; for (let i = 0; i < left.length; i += 5) { const g = await Promise.allSettled(left.slice(i, i + 5).map(k => one(k, url))); g.forEach((x, n) => { if (x.status === 'rejected') { bad.push(left[i + n]); why = x.reason } }); if (g.every(x => x.status === 'rejected')) break } if (bad.length < job.length) return out; this.rpc = (this.rpc + 1) % list.length; break }
    throw why || Error('rpc');
  }
  async six(first, bench) {
    const pool = {}, put = (k, o) => { const q = pool[k]; if (!q || o.tx > q.tx || o.vol > q.vol) pool[k] = { ...q, ...o } }, get = async u => { const r = await fetch(u, { headers: { accept: 'application/json', 'user-agent': 'clutch-game' }, signal: AbortSignal.timeout(8000) }); if (!r.ok) { r.body?.cancel(); throw Error(new URL(u).hostname + ' ' + r.status) } return r.json() };
    const gt = async u => { for (const p of (await get(GT + u)).data || []) { const a = p.attributes, m = /^(.*) \/ SOL$/.exec(a.name || ''); if (!m || p.relationships.dex.data.id !== 'pump-fun') continue; const t = a.transactions?.m5 || {}; put(a.address, { key: a.address, mint: p.relationships.base_token.data.id.slice(7), sym: m[1], at: Date.parse(a.pool_created_at), tx: (t.buys || 0) + (t.sells || 0), vol: +a.volume_usd?.m5 || 0, ch: +a.price_change_percentage?.m5 || 0 }) } };
    const ds = async q => { for (const p of (await get(DS + encodeURIComponent(q))).pairs || []) { if (p.dexId !== 'pumpfun' || p.quoteToken?.symbol !== 'SOL') continue; const n = +p.priceUsd / +p.priceNative; if (n > 5 && n < 5000) this.usd = +n.toFixed(2); const t = p.txns?.m5 || {}; put(p.pairAddress, { key: p.pairAddress, mint: p.baseToken.address, sym: p.baseToken.symbol, name: p.baseToken.name, at: p.pairCreatedAt || 0, tx: (t.buys || 0) + (t.sells || 0), vol: p.volume?.m5 || 0, ch: p.priceChange?.m5 || 0 }) } };
    const got = await Promise.allSettled([...LOOKS.map(ds), ...['dexes/pump-fun/pools?page=1', 'dexes/pump-fun/pools?page=2', 'dexes/pump-fun/pools?page=3', 'new_pools?page=1'].map(gt)]), lost = got.filter(g => g.status === 'rejected').map(g => String(g.reason?.message || g.reason)); if (lost.length) this.err.lists = lost.length + ' of ' + got.length + ' failed: ' + [...new Set(lost)].join(', ').slice(0, 120); else delete this.err.lists; if (lost.length === got.length) throw Error(lost[0]);
    let L = Object.values(pool).filter(c => tick6(c.sym).length > 1 && !BAD.test(c.sym + ' ' + (c.name || ''))); L.sort((a, b) => b.tx - a.tx || b.at - a.at); L = L.slice(0, 120);
    const A = await this.curves(L.map(c => c.key)); L = L.filter(c => { const q = A[c.key]; return q && !q.done && q.ok && q.p >= 2 && q.p <= TOP }); const t0 = Date.now(); await nap(first ? 5000 : 11000); const B = await this.curves(L.map(c => c.key)), now = Date.now(), span = (now - t0) / 1e3;
    L = L.filter(c => { const q = B[c.key], a = A[c.key]; if (!q || q.done || q.p > TOP || q.p < 2) return false; Object.assign(c, { p: q.p, sol: q.sol, mc: q.mc, age: (now - c.at) / 6e4, d: (q.sol - a.sol) * 10 / span }); c.moving = Math.abs(c.d) >= BAR.sol || (c.tx >= BAR.tx && c.vol >= BAR.vol && c.ch > -40); c.heat = cl(c.d, -3, 8) * 7 + Math.min(Math.abs(c.d), 6) * 4 + Math.min(c.vol / 150, 40) + Math.min(c.tx / 12, 20) + cl(c.ch, -40, 60) * .25; return true });
    const used = new Set(), pick = (F, n) => { const o = [], want = c => c.heat - Math.abs(c.p - 56) * .8; for (const c of L.filter(F).sort((a, b) => want(b) - want(a))) { const t = tick6(c.sym); if (used.has(t) || used.has(c.key)) continue; used.add(t); used.add(c.key); o.push(c); if (o.length === n) break } return o };
    const busy = c => c.moving, some = c => c.moving || Math.abs(c.d) >= .02 || c.tx >= 6, six = [], tidy = l => l.map(c => ({ mint: c.mint, key: c.key, n: tick6(c.sym), p: c.p, sol: c.sol, mc: c.mc, fresh: c.age <= 15 }));
    if (bench) return tidy(pick(c => c.moving && c.p >= LOW, 12));
    for (const [a, b, ok] of [[50, 62, busy], [45, 66, busy], [40, TOP, busy], [LOW, TOP, busy], [40, TOP, some], [LOW, TOP, some]]) { if (six.length < 6) six.push(...pick(c => c.p >= a && c.p <= b && ok(c), 6 - six.length)) }
    if (six.length < 6) { if (++this.thin < 3) throw Error('quiet'); six.push(...pick(c => c.p >= 20 && some(c), 6 - six.length)); if (six.length < 6) six.push(...pick(c => c.p >= 20, 6 - six.length)); if (six.length < 6) throw Error('few') } this.thin = 0;
    return tidy([...six, ...pick(c => c.p >= LOW && some(c), 6)]);
  }
}
