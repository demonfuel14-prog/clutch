/* Just enough Solana to read a curve, build a payment and sign it. No libraries, so there is nothing here that could be swapped out from under us */
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', Q = (1n << 255n) - 19n, enc = new TextEncoder();
export const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', FEES = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', SYSTEM = '11111111111111111111111111111111', WSOL = 'So11111111111111111111111111111111111111112', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', BUDGET = 'ComputeBudget111111111111111111111111111111';
const big = (s, len) => { let n = 0n; for (const c of s) { const i = A58.indexOf(c); if (i < 0) throw Error('not base58'); n = n * 58n + BigInt(i) } const o = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n } if (n) throw Error('too long'); return o };
export const un58 = s => big(s, 32);
export const to58 = b => { let n = 0n, z = ''; for (const x of b) n = n * 256n + BigInt(x); let s = ''; while (n) { s = A58[Number(n % 58n)] + s; n /= 58n } for (const x of b) { if (x) break; z += '1' } return z + s };
const pw = (b, e) => { let r = 1n; b %= Q; while (e) { if (e & 1n) r = r * b % Q; b = b * b % Q; e >>= 1n } return r }, D = (Q - 121665n) * pw(121666n, Q - 2n) % Q;
/* a wallet's address is a point on the curve; an address owned by a program is not */
export const onCurve = h => { let y = 0n; for (let i = 31; i >= 0; i--) y = y * 256n + BigInt(i === 31 ? h[i] & 127 : h[i]); if (y >= Q) return false; const y2 = y * y % Q, x2 = (y2 - 1n + Q) * pw(D * y2 + 1n, Q - 2n) % Q; return x2 === 0n || pw(x2, (Q - 1n) / 2n) === 1n };
const found = new Map();
export const pda = async (seeds, program) => { const S = seeds.map(s => typeof s === 'string' ? enc.encode(s) : s), k = program + S.map(s => s.join()).join('|'); if (found.has(k)) return found.get(k); const p = un58(program), tail = enc.encode('ProgramDerivedAddress'); for (let bump = 255; bump > 0; bump--) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...S.flatMap(s => [...s]), bump, ...p, ...tail]))); if (!onCurve(h)) { const a = to58(h); if (found.size > 400) found.clear(); found.set(k, a); return a } } };
export const curveOf = mint => pda(['bonding-curve', un58(mint)], PUMP);
export const ataOf = (owner, mint) => pda([un58(owner), un58(TOKEN), un58(mint)], ATA);

/* the pot wallet. The key only ever lives in the POT_KEY secret; it is never logged, stored or sent */
const PK8 = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
export const potWallet = async text => {
  try {
    const t = String(text || '').trim().replace(/^["']|["']$/g, ''); if (!t) return { ok: false, why: 'empty' };
    const raw = t[0] === '[' ? Uint8Array.from(JSON.parse(t)) : t.length > 60 ? big(t, 64) : big(t, 32); if (raw.length !== 64) return { ok: false, why: raw.length === 32 ? 'this is an address or a short key, not a full private key' : 'wrong length' };
    const key = await crypto.subtle.importKey('pkcs8', new Uint8Array([...PK8, ...raw.slice(0, 32)]), { name: 'Ed25519' }, false, ['sign']), pub = await crypto.subtle.importKey('raw', raw.slice(32), { name: 'Ed25519' }, false, ['verify']), m = enc.encode('clutch');
    // sign something and check it: only true if the two halves belong together
    if (!await crypto.subtle.verify('Ed25519', pub, await crypto.subtle.sign('Ed25519', key, m), m)) return { ok: false, why: 'the key does not match itself' };
    return { ok: true, address: to58(raw.slice(32)), key };
  } catch { return { ok: false, why: 'not a Solana private key' } }
};

/* ---------- transactions ---------- */
const u64 = n => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b }, u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b };
const short = n => { const o = []; do { let x = n & 127; n >>= 7; if (n) x |= 128; o.push(x) } while (n); return o };
const W = (k, s = 0) => ({ k, w: 1, s }), R = k => ({ k, w: 0, s: 0 });
export const transfer = (from, to, lamports) => ({ p: SYSTEM, a: [W(from, 1), W(to)], d: [...u32(2), ...u64(lamports)] });
export const budget = (units, price) => [{ p: BUDGET, a: [], d: [2, ...u32(units)] }, { p: BUDGET, a: [], d: [3, ...u64(price)] }];
export const message = (payer, list, blockhash) => {
  const m = new Map([[payer, { w: 1, s: 1 }]]); for (const i of list) { for (const a of i.a) { const h = m.get(a.k) || { w: 0, s: 0 }; m.set(a.k, { w: h.w | a.w, s: h.s | a.s }) } if (!m.has(i.p)) m.set(i.p, { w: 0, s: 0 }) }
  const K = [...m].map(([k, f], n) => ({ k, ...f, n })).sort((a, b) => b.s - a.s || b.w - a.w || a.n - b.n), at = Object.fromEntries(K.map((x, i) => [x.k, i])), n = f => K.filter(f).length;
  return new Uint8Array([n(x => x.s), n(x => x.s && !x.w), n(x => !x.s && !x.w), ...short(K.length), ...K.flatMap(x => [...un58(x.k)]), ...un58(blockhash), ...short(list.length), ...list.flatMap(i => [at[i.p], ...short(i.a.length), ...i.a.map(a => at[a.k]), ...short(i.d.length), ...i.d])]);
};
export const b64 = b => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s) };
export const signed = async (pot, list, blockhash) => { const m = message(pot.address, list, blockhash), sig = new Uint8Array(await crypto.subtle.sign('Ed25519', pot.key, m)), raw = new Uint8Array([1, ...sig, ...m]); if (raw.length > 1232) throw Error('transaction too big'); return { sig: to58(sig), raw: b64(raw) } };

/* ---------- pulling in the coin's creator fees ----------
   From Pump.fun's own docs (pump-fun/pump-public-docs): sweep what trades left on the curve, then pay it out. Anyone may call these,
   and the money can only go to the wallets the coin's creator set */
const D8 = { sweep: [32, 246, 191, 52, 8, 201, 73, 186], share: [255, 203, 19, 79, 244, 68, 8, 159, 0], collect: [207, 17, 138, 242, 4, 34, 19, 56], toPump: [1, 33, 78, 185, 33, 67, 44, 92] };
export const feeAccounts = async mint => { const m = un58(mint), curve = await curveOf(mint), config = await pda(['sharing-config', m], FEES), auth = await pda(['pool-authority', m], PUMP), pool = await pda(['pool', new Uint8Array(2), un58(auth), m, un58(WSOL)], AMM); return { curve, config, pool } };
export const readConfig = b => { const n = new DataView(b.buffer, b.byteOffset).getUint32(8 + 3 + 64 + 1, true); let o = 8 + 3 + 64 + 1 + 4; const list = []; for (let i = 0; i < Math.min(n, 10); i++, o += 34) list.push({ address: to58(b.slice(o, o + 32)), bps: b[o + 32] | b[o + 33] << 8 }); return { active: b[10] === 1, list } };
export const vaultsOf = async creator => { const c = un58(creator), vault = await pda(['creator-vault', c], PUMP), side = await pda(['creator_vault', c], AMM); return { vault, side, sideAta: await ataOf(side, WSOL) } };
export const feeSteps = async ({ payer, mint, creator, shared, graduated }) => {
  const { curve, config, pool } = await feeAccounts(mint), { vault, side, sideAta } = await vaultsOf(creator), ev = await pda(['__event_authority'], PUMP), ev2 = await pda(['__event_authority'], AMM), vaultAta = await ataOf(vault, WSOL), P = W(payer, 1), first = [], second = [];
  if (graduated) first.push({ p: AMM, d: D8.sweep, a: [P, R(await pda(['global_config'], AMM)), W(pool), R(WSOL), R(TOKEN), W(await ataOf(pool, WSOL)), R(side), W(sideAta), R(SYSTEM), R(ATA), R(ev2), R(AMM)] }, { p: AMM, d: D8.toPump, a: [P, R(WSOL), R(TOKEN), R(SYSTEM), R(ATA), R(creator), W(side), W(sideAta), W(vault), W(vaultAta), R(ev2), R(AMM)] });
  second.push({ p: PUMP, d: D8.sweep, a: [P, R(await pda(['global'], PUMP)), R(mint), R(WSOL), R(TOKEN), R(ATA), R(SYSTEM), W(curve), W(await ataOf(curve, WSOL)), W(vault), W(vaultAta), R(ev), R(PUMP)] });
  if (shared) second.push({ p: PUMP, d: D8.share, a: [P, R(mint), R(curve), R(config), W(vault), R(SYSTEM), R(ev), R(PUMP), W(vaultAta), R(WSOL), R(TOKEN), R(ATA), ...shared.map(s => W(s.address))] });
  else second.push({ p: PUMP, d: D8.collect, a: [W(creator, creator === payer ? 1 : 0), W(await ataOf(creator, WSOL)), W(vault), W(vaultAta), R(WSOL), R(TOKEN), R(ATA), R(SYSTEM), R(ev), R(PUMP)] });
  return { first, second };
};
