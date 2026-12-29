/* The payout bot. Rules, in plain words:
   - Money that reaches the pot wallet since the last round is split: three quarters is this round's pot, a quarter goes in the jar.
   - Everyone who called the winner shares the pot by points. If the coin really migrated, the whole jar is added.
   - A winner gives an address and is paid there. One address is paid once a round. Wins not claimed in two days go back in.
   - Nothing is sent unless PAYOUTS is "on" (or "test <address>", which sends one tiny payment there, once).
   How it never pays twice: a payment is signed and written down before it is sent. It is only ever signed again once Solana has moved
   so far past it that the first one can no longer happen, and Solana has no record of it. */
import { potWallet, un58, to58, onCurve, transfer, budget, signed, feeAccounts, feeSteps, vaultsOf, readConfig, SYSTEM, WSOL } from './sol.js';

const FEE = 15000,           // set aside from each payment for Solana's own fee
  RESERVE = 3000000,         // stays in the wallet so it can always pay fees (0.003 SOL)
  LEAST = 1000000,           // smaller shares than this (0.001 SOL) can't open a brand new wallet, so they are not sent
  TEST = 1000000, CLAIM = 172800e3, PULL_EVERY = 120e3, PULL_LEAST = 5000000, BATCH = 4, TRIES = 6;
export const cut = (list, total) => { // by points, dropping shares too small to send and giving them to the rest
  let L = list.filter(x => x.pts > 0); for (;;) { const sum = L.reduce((a, x) => a + x.pts, 0); if (!L.length || !sum) return []; const S = L.map(x => ({ ...x, lamports: Math.floor(total * x.pts / sum) })), low = S.reduce((a, x) => x.lamports < a.lamports ? x : a); if (low.lamports >= LEAST) return S; L = L.filter(x => x.id !== low.id) }
};

export class Bank {
  constructor(beach) {
    this.b = beach; this.env = beach.env; this.q = (s, ...a) => beach.ctx.storage.sql.exec(s, ...a).toArray(); this.err = null; this.seen = null;
    this.q('CREATE TABLE IF NOT EXISTS wins(round INTEGER, id TEXT, lamports INTEGER, state TEXT, address TEXT, sig TEXT, raw TEXT, last INTEGER, tries INTEGER DEFAULT 0, at INTEGER, coin TEXT, PRIMARY KEY(round, id), UNIQUE(round, address))');
    this.q('CREATE TABLE IF NOT EXISTS settle(round INTEGER PRIMARY KEY, mig INTEGER, state TEXT, income INTEGER, pot INTEGER, jar INTEGER, at INTEGER)');
    this.q('CREATE TABLE IF NOT EXISTS bank(k TEXT PRIMARY KEY, v INTEGER)');
  }
  get mode() { const p = String(this.env.PAYOUTS || '').trim(); return !this.env.POT_KEY || !this.env.HELIUS_KEY ? 'off' : /^on$/i.test(p) ? 'on' : /^test\s+\S+$/i.test(p) ? 'test' : 'off' }
  get on() { return this.mode === 'on' }
  get(k) { return this.q('SELECT v FROM bank WHERE k=?', k)[0]?.v || 0 }
  set(k, v) { this.q('INSERT INTO bank VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v) }
  owed() { return this.q("SELECT COALESCE(SUM(lamports),0) s FROM wins WHERE state IN ('open','due','sending')")[0].s }
  busy() { return this.mode !== 'off' && (this.q("SELECT 1 FROM wins WHERE state IN ('due','sending') LIMIT 1").length > 0 || this.q("SELECT 1 FROM settle WHERE state='todo' LIMIT 1").length > 0 || (this.mode === 'test' && !this.q('SELECT 1 FROM wins WHERE round=0 AND address=?', this.testTo()).length)) }
  testTo() { return String(this.env.PAYOUTS).trim().split(/\s+/)[1] }
  async rpc(method, params) { const r = await fetch('https://mainnet.helius-rpc.com/?api-key=' + encodeURIComponent(this.env.HELIUS_KEY.trim()), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(8000) }); if (!r.ok) { r.body?.cancel(); throw Error('solana ' + r.status) } const j = await r.json(); if (j.error) throw Error(method + ': ' + String(j.error.message).slice(0, 140)); return j.result }
  async pot() { if (!this.wallet) { const w = await potWallet(this.env.POT_KEY); if (!w.ok) throw Error('POT_KEY: ' + w.why); this.wallet = w } return this.wallet }

  /* what has come in and not been shared out yet. Below zero means fees ate into it, which is taken off the pot, then the jar */
  split(balance) { const jar = this.get('jar'), carry = this.get('carry'), inc = balance - RESERVE - this.owed() - jar - carry; if (inc >= 0) { const side = Math.floor(inc / 4); return { income: inc, pot: carry + inc - side, jar: jar + side } } const c = Math.max(0, carry + inc); return { income: inc, pot: c, jar: Math.max(0, jar + Math.min(0, carry + inc)) } }
  view() { if (!this.on) return null; const s = this.seen == null ? { pot: this.get('carry'), jar: this.get('jar') } : this.split(this.seen + (this.waiting || 0)); return { pot: +(s.pot / 1e9).toFixed(4), jar: +(s.jar / 1e9).toFixed(4) } }
  /* what everyone can see: payments Solana has confirmed. FEED_FROM hides rounds up to that one, such as tests before launch */
  feed() {
    if (!this.on) return null; const from = Math.max(0, parseInt(this.env.FEED_FROM) || 0), o = this.q('SELECT s.jar jar, s.at at, r.name coin FROM settle s JOIN rounds r ON r.round=s.round WHERE s.mig=1 AND s.pot>0 AND s.jar>0 AND s.round>? ORDER BY s.round DESC LIMIT 1', from)[0], t = this.q("SELECT COUNT(*) n, COALESCE(SUM(lamports),0) s FROM wins WHERE state='paid' AND round>?", from)[0];
    return { opened: o ? { sol: +(o.jar / 1e9).toFixed(4), coin: o.coin, at: o.at } : null, n: t.n, sol: +((t.s - t.n * FEE) / 1e9).toFixed(4), list: this.q("SELECT p.name name, w.lamports l, w.coin coin, w.sig sig, w.at at FROM wins w LEFT JOIN players p ON p.id=w.id WHERE w.state='paid' AND w.round>? ORDER BY w.at DESC LIMIT 8", from).map(w => ({ name: w.name || 'A winner', sol: +((w.l - FEE) / 1e9).toFixed(5), coin: w.coin, sig: w.sig, at: w.at })) };
  }
  health() { const n = Object.fromEntries(this.q('SELECT state, COUNT(*) k FROM wins GROUP BY state').map(r => [r.state, r.k])); return { mode: this.mode, ...(this.view() || {}), wins: n, waiting: this.waiting || 0, trouble: this.err } }

  /* called inside the same write that ends the round */
  roundOver(round, mig) { if (this.on) this.q("INSERT OR IGNORE INTO settle(round,mig,state,at) VALUES(?,?,'todo',?)", round, mig ? 1 : 0, Date.now()) }
  mine(id) { return this.q("SELECT w.round, w.lamports, w.state, w.sig, w.coin FROM wins w WHERE w.id=? AND w.round>0 AND (w.state IN ('open','due','sending') OR w.at>?) ORDER BY w.round DESC LIMIT 5", id, Date.now() - 900e3).map(w => ({ round: w.round, sol: +((w.lamports - FEE) / 1e9).toFixed(5), state: w.state, sig: w.state === 'paid' ? w.sig : null, coin: w.coin })) }

  async claim(id, round, address) {
    if (!this.on) return 'Payouts aren’t on yet'; const w = Number.isInteger(round) && round > 0 && this.q('SELECT * FROM wins WHERE round=? AND id=?', round, id)[0]; if (!w) return 'There’s no win to pay out here'; if (w.state !== 'open') return w.state === 'void' ? 'That win is too old to claim' : 'You already claimed this one';
    let k; try { if (typeof address !== 'string' || address.length > 44) throw 0; k = un58(address); if (to58(k) !== address) throw 0 } catch { return 'That isn’t a Solana address' }
    if (!onCurve(k) || address === SYSTEM) return 'That isn’t a wallet. Use your own wallet’s address'; if (address === (await this.pot()).address) return 'That’s the pot’s own wallet';
    const taken = () => this.q('SELECT 1 FROM wins WHERE round=? AND address=?', round, address).length; if (taken()) return 'That wallet is already being paid for this round';
    let a; try { a = await this.rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }]) } catch { return 'Couldn’t reach Solana. Try again in a moment' } if (a.value && (a.value.owner !== SYSTEM || a.value.executable)) return 'That’s a token or an app, not a wallet';
    // things may have moved while we were asking
    if (taken()) return 'That wallet is already being paid for this round'; if (this.q("SELECT 1 FROM wins WHERE round=? AND id=? AND state='open'", round, id).length !== 1) return 'You already claimed this one';
    this.q("UPDATE wins SET address=?, state='due', at=? WHERE round=? AND id=? AND state='open'", address, Date.now(), round, id); await this.b.wake(50); return null;
  }

  /* one step of work. Runs on the server's clock, never two at once */
  async turn() {
    if (this.mode === 'off') return; try {
      const pot = await this.pot(); if (this.mode === 'test') { const to = this.testTo(); if (onCurve(un58(to)) && to !== pot.address) this.q("INSERT OR IGNORE INTO wins(round,id,lamports,state,address,at,coin) VALUES(0,?,?,'due',?,?,'test')", 'test ' + to, TEST + FEE, to, Date.now()); else throw Error('the test address is not a wallet') }
      await this.check(); await this.send(pot);
      if (this.on) { this.q("UPDATE wins SET state='void' WHERE state='open' AND at<?", Date.now() - CLAIM); await this.settle(pot); try { await this.pull(pot) } catch (e) { this.feeNote = String(e.message).slice(0, 120) } }
      const now = Date.now(); if (this.seen == null || now - (this.seenAt || 0) > 30e3) { this.seen = await this.balance(pot); this.seenAt = now } this.err = null;
    } catch (e) { this.err = String(e?.message || e).replace(/api-key=[^&\s]+/g, 'api-key=***').slice(0, 200) }
  }
  // never trust a reading from before the last payment we know went through
  async balance(pot) { const r = await this.rpc('getBalance', [pot.address, { commitment: 'confirmed', ...(this.get('slot') ? { minContextSlot: this.get('slot') } : {}) }]); return r.value }
  async check() {
    const L = this.q("SELECT round, id, sig, raw, last, tries FROM wins WHERE state='sending' LIMIT 100"); if (!L.length) return;
    const st = (await this.rpc('getSignatureStatuses', [L.map(w => w.sig), { searchTransactionHistory: true }])).value; let height = null;
    for (let i = 0; i < L.length; i++) {
      const w = L[i], s = st[i]; if (s) { if (s.confirmationStatus === 'processed') continue; if (s.err) this.q("UPDATE wins SET state=?, sig=NULL, raw=NULL WHERE round=? AND id=? AND state='sending' AND sig=?", w.tries >= TRIES ? 'stuck' : 'due', w.round, w.id, w.sig); else if (s.confirmationStatus === 'finalized' || s.confirmationStatus === 'confirmed') { this.q("UPDATE wins SET state='paid', raw=NULL, at=? WHERE round=? AND id=? AND state='sending' AND sig=?", Date.now(), w.round, w.id, w.sig); this.set('slot', Math.max(this.get('slot'), s.slot)); this.seen = null; this.b.paid(w.id) } continue }
      height ??= await this.rpc('getBlockHeight', [{ commitment: 'finalized' }]);
      // gone for good: too old to ever land, and Solana has never heard of it
      if (height > w.last + 60) { if (await this.rpc('getTransaction', [w.sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])) continue; this.q("UPDATE wins SET state=?, sig=NULL, raw=NULL WHERE round=? AND id=? AND state='sending' AND sig=?", w.tries >= TRIES ? 'stuck' : 'due', w.round, w.id, w.sig) } else if (w.raw) await this.push(w.raw).catch(() => { });
    }
  }
  push(raw) { return this.rpc('sendTransaction', [raw, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]) }
  async send(pot) {
    const L = this.q("SELECT round, id, lamports, address FROM wins WHERE state='due' ORDER BY at LIMIT ?", BATCH); if (!L.length) return; const b = (await this.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value; let left = await this.balance(pot) - this.q("SELECT COALESCE(SUM(lamports),0) s FROM wins WHERE state='sending'")[0].s;
    for (const w of L) {
      if (left - w.lamports < 900000) throw Error('the pot wallet is short: ' + (left / 1e9).toFixed(5) + ' SOL'); const t = await signed(pot, [...budget(1000, 5000000), transfer(pot.address, w.address, w.lamports - FEE)], b.blockhash), sim = (await this.rpc('simulateTransaction', [t.raw, { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }])).value; if (sim.err) { this.q('UPDATE wins SET tries=tries+1, state=CASE WHEN tries>=? THEN ? ELSE state END WHERE round=? AND id=?', TRIES, 'stuck', w.round, w.id); throw Error('a payment would fail: ' + JSON.stringify(sim.err).slice(0, 100)) }
      // written down first, sent second
      this.q("UPDATE wins SET state='sending', sig=?, raw=?, last=?, tries=tries+1 WHERE round=? AND id=? AND state='due'", t.sig, t.raw, b.lastValidBlockHeight, w.round, w.id); await this.b.ctx.storage.sync?.(); left -= w.lamports; await this.push(t.raw).catch(e => { this.err = String(e.message).slice(0, 100) });
    }
  }
  async settle(pot) {
    const S = this.q("SELECT round, mig FROM settle WHERE state='todo' ORDER BY round LIMIT 1")[0]; if (!S || this.q("SELECT 1 FROM wins WHERE state='sending' LIMIT 1").length) return;
    try { await this.pull(pot, true) } catch (e) { this.feeNote = String(e.message).slice(0, 120) } if (this.pulling) return; const bal = await this.balance(pot), W = this.q('SELECT id, pts FROM picks WHERE round=? AND won=1 AND pts>0', S.round), coin = this.q('SELECT name FROM rounds WHERE round=?', S.round)[0]?.name || '', got = [];
    this.b.ctx.storage.transactionSync(() => {
      if (!this.q("SELECT 1 FROM settle WHERE round=? AND state='todo'", S.round).length) return; const s = this.split(bal), all = S.mig ? s.pot + s.jar : s.pot, L = cut(W, all); let used = 0;
      for (const w of L) { this.q("INSERT INTO wins(round,id,lamports,state,at,coin) VALUES(?,?,?,'open',?,?)", S.round, w.id, w.lamports, Date.now(), coin); used += w.lamports; got.push(w.id) }
      const paid = L.length > 0; this.set('jar', paid && S.mig ? 0 : s.jar); this.set('carry', paid ? all - used : s.pot); this.q("UPDATE settle SET state='done', income=?, pot=?, jar=? WHERE round=?", s.income, used, s.jar, S.round);
    }); this.seen = bal; this.seenAt = Date.now(); this.b.settled(S.round, got);
  }
  /* bring the coin's creator fees into the pot wallet, when the coin is set up to send them here */
  async pull(pot, now) {
    const mint = String(this.env.CA || '').trim(); if (!mint) return; const t = Date.now();
    if (this.pulling) { const s = (await this.rpc('getSignatureStatuses', [[this.pulling.sig]])).value[0]; if (s) { if (!s.err && s.confirmationStatus !== 'processed') { this.set('slot', Math.max(this.get('slot'), s.slot)); this.seen = null; this.pulling = null; this.waiting = 0 } else if (s.err) this.pulling = null } else if (t - this.pulling.at > 100e3) this.pulling = null; if (this.pulling) return }
    if (t - (this.pullAt || 0) < (now ? 40e3 : PULL_EVERY)) return; this.pullAt = t; const A = await feeAccounts(mint), acc = (await this.rpc('getMultipleAccounts', [[A.curve, A.config, A.pool], { encoding: 'base64', commitment: 'confirmed' }])).value, raw = v => v && Uint8Array.from(atob(v.data[0]), c => c.charCodeAt(0)), cv = raw(acc[0]); if (!cv) throw Error('the coin was not found on Pump.fun');
    const creator = to58(cv.slice(49, 81)), quote = cv.length >= 115 ? to58(cv.slice(83, 115)) : SYSTEM, u = (b, o) => b && b.length >= o + 8 ? Number(new DataView(b.buffer).getBigUint64(o, true)) : 0; if (quote !== SYSTEM && quote !== WSOL) throw Error('the coin is not paired with SOL');
    let shared = null; if (creator === A.config) { const c = readConfig(raw(acc[1])); if (!c.active || !c.list.some(s => s.address === pot.address)) { this.feeNote = 'fee sharing does not include the pot wallet'; return } shared = c.list } else if (creator !== pot.address) { this.feeNote = 'the creator fees go to another wallet'; return } this.feeNote = null;
    const V = await vaultsOf(creator), more = (await this.rpc('getMultipleAccounts', [[V.vault, V.sideAta], { encoding: 'base64', commitment: 'confirmed' }])).value, side = raw(more[1]), pool = raw(acc[2]), curveFee = u(cv, 8 + 40 + 1 + 32 + 2 + 32 + 8 + 1 + 1), poolFee = u(pool, 8 + 1 + 2 + 32 * 6 + 8 + 32 + 2 + 16 + 8 + 1 + 1 + 8);
    const have = Math.max(0, (more[0]?.lamports || 0) - 890880) + curveFee + (side ? u(side, 64) : 0) + poolFee, part = shared ? shared.find(s => s.address === pot.address).bps / 1e4 : 1; this.waiting = Math.floor(have * part); if (this.waiting < PULL_LEAST) return;
    const steps = await feeSteps({ payer: pot.address, mint, creator, shared, graduated: !!pool }), b = (await this.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value; let last = null;
    for (const list of [steps.first, steps.second]) { if (!list.length) continue; const x = await signed(pot, [...budget(300000, 200000), ...list], b.blockhash), sim = (await this.rpc('simulateTransaction', [x.raw, { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }])).value; if (sim.err) { if (list === steps.first) { this.feeNote = 'pool fees not ready'; continue } throw Error('collecting fees would fail: ' + JSON.stringify(sim.err).slice(0, 100)) } await this.push(x.raw); last = x }
    if (last) this.pulling = { sig: last.sig, at: Date.now() };
  }
}
