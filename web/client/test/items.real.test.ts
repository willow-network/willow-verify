// Transactions, receipts, block receipts and eth_getLogs by receipts with
// the REAL items module (a verify page build, WILLOW_VERIFY_DIST) on the shipped proofs
// in web/verify/test/items; anchors are the mock's (no recorded anchors exist for these blocks).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, toQuantity } from '../src/hex.js';
import { decode } from '../src/rlp.js';
import { fixture } from './support/world.js';
import { flip } from './support/lying-proxy.js';
import { mockModules, realModule, VERIFY_DIST } from './support/mock-verifiers.js';
import { harness, type Harness } from './support/setup.js';
import { ITEMS, json, World } from './support/world.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const METHOD: Record<string, string> = { transaction: 'eth_getTransactionByHash', receipt: 'eth_getTransactionReceipt', blockReceipts: 'eth_getBlockReceipts' };

/** Every proven field equals the server's own standard response; what is left out is listed as unproven. */
function provenSubset(proven: unknown, standard: unknown, path = ''): string[] {
  if (proven === null || typeof proven !== 'object') return JSON.stringify(proven)?.toLowerCase() === JSON.stringify(standard)?.toLowerCase() ? [] : [path];
  const bad: string[] = [];
  for (const [k, v] of Object.entries(proven as Record<string, unknown>)) bad.push(...provenSubset(v, (standard as Record<string, unknown>)?.[k], `${path}.${k}`));
  return bad;
}

async function realItems() {
  const { ItemVerifier } = await realModule('items');
  return { ItemVerifier };
}

describe.skipIf(!VERIFY_DIST)('the real items module', () => {
  for (const file of readdirSync(ITEMS).filter((f) => f.endsWith('.json')).sort()) {
    const c = json(join(ITEMS, file));
    // A receipt named by <block>:<index> has no standard method to come from.
    it.skipIf(c.kind === 'receipt' && c.target.includes(':'))(file, async () => {
      const w = new World();
      w.addItem(c);
      h = await harness({ chainId: c.chainId, world: w, verifiers: { ...mockModules(w), items: realItems } });
      const out = await h.client.request({ method: METHOD[c.kind], params: [c.target] });
      expect(provenSubset(out, c.answers[0].result)).toEqual([]);
      const e = h.events.at(-1)!;
      expect(e.status).toBe('verified');
      expect(e.block!.hash).toBe(c.block.hash.toLowerCase());
      expect(e.level).toBe('final');
    });
  }

  it('eth_getLogs over one block goes by its block-receipts proof, filtered by address', async () => {
    const c = json(join(ITEMS, 'uni-block.json'));
    const w = new World();
    w.addItem(c);
    const n = parseInt(c.block.number, 16);
    w.head(130, { number: n, hash: c.block.hash.toLowerCase() });
    h = await harness({ chainId: 130, world: w, verifiers: { ...mockModules(w), items: realItems } });
    const all = c.answers[0].result.flatMap((r: any) => r.logs);
    const address = all[0].address;
    const logs = (await h.client.request({ method: 'eth_getLogs', params: [{ fromBlock: toQuantity(n), toBlock: 'latest', address }] })) as any[];
    expect(logs).toEqual(all.filter((l: any) => l.address.toLowerCase() === address.toLowerCase()));
    expect(logs.length).toBeGreaterThan(0);
    const byHash = (await h.client.request({ method: 'eth_getLogs', params: [{ blockHash: c.block.hash }] })) as any[];
    expect(byHash).toEqual(all);
  });

  it('a tampered receipt proof fails verification', async () => {
    const c = json(join(ITEMS, 'eth-receipt.json'));
    const w = new World();
    w.addItem(c);
    const e = [...w.proofs.values()][0];
    const it0 = e.result.receiptProofs[e.result.receiptProofs.length - 1];
    it0.proof[0] = flip(it0.proof[0], 40);
    h = await harness({ chainId: 1, world: w, verifiers: { ...mockModules(w), items: realItems } });
    // From W5's build every failure carries W1's fault (I6), so the kind is what failed.
    await expect(h.client.request({ method: 'eth_getTransactionReceipt', params: [c.target] })).rejects.toMatchObject({ code: -32098, data: { kind: 'receipts' } });
  });

  it('an unknown transaction hash is null, as the standard method returns', async () => {
    const w = new World();
    w.head(1, { number: 1, hash: `0x${'aa'.repeat(32)}` });
    h = await harness({ chainId: 1, world: w, verifiers: { ...mockModules(w), items: realItems } });
    expect(await h.client.request({ method: 'eth_getTransactionReceipt', params: [`0x${'12'.repeat(32)}`] })).toBeNull();
    expect(await h.client.request({ method: 'eth_getTransactionByHash', params: [`0x${'12'.repeat(32)}`] })).toBeNull();
    expect(h.events.map((x) => x.status)).toEqual(['absent', 'absent']);
  });

  it('eth_getLogs over several blocks reads their headers first and asks for the receipts of only the blocks whose bloom may match', async () => {
    const f = fixture('fees/ethereum-26391511-16.history.json');
    const r = f.result;
    const count = 8;
    const headers: string[] = r.headers.slice(-count);
    const w = new World();
    const newest = parseInt(r.blockNumber, 16);
    // The headers alone: the fee-history proof without rewards, as the server sends it.
    w.addProof([toQuantity(count), toQuantity(newest), []], { chainId: 1, kind: 'feeHistory', method: 'willow_getFeeHistoryProof', result: { ...r, headers, bodies: undefined }, proven: null, report: null });
    w.head(1, { number: newest, hash: r.blockHash.toLowerCase() });
    h = await harness({ chainId: 1, world: w, verifiers: { ...mockModules(w), items: realItems } });
    const address = `0x${'5a'.repeat(20)}`;
    const topic = `0x${'c3'.repeat(32)}`;
    // The bloom test, written here again: three 11-bit indices of the value's keccak.
    const inBloom = (bloom: Uint8Array, v: string) => {
      const k = keccak_256(hexToBytes(v));
      return [0, 2, 4].every((i) => {
        const bit = ((k[i] << 8) | k[i + 1]) & 0x7ff;
        return (bloom[255 - (bit >> 3)] & (1 << (bit & 7))) !== 0;
      });
    };
    const kept = headers
      .map((x) => ({ hash: bytesToHex(keccak_256(hexToBytes(x))), bloom: decode(hexToBytes(x)) as Uint8Array[] }))
      .filter((x) => inBloom(x.bloom[6], address) && inBloom(x.bloom[6], topic))
      .map((x) => x.hash);
    const ask = h.client.request({ method: 'eth_getLogs', params: [{ fromBlock: toQuantity(newest - count + 1), toBlock: 'latest', address, topics: [topic] }] });
    if (kept.length) await expect(ask).rejects.toBeDefined();
    else expect(await ask).toEqual([]);
    const items = w.log.flatMap((x) => x.items);
    expect(items.filter((i) => i.method === 'willow_getFeeHistoryProof')).toHaveLength(1);
    expect(items.filter((i) => i.method === 'willow_getBlockReceiptsProof').map((i) => String((i.params as unknown[])[0]).toLowerCase()).sort()).toEqual(kept.sort());
    // The newest is anchored, the rest by their parent hashes: one anchor at most.
    expect(items.filter((i) => i.method === 'willow_getBlockAnchor').length).toBeLessThanOrEqual(1);
  });

  it('a block a few below the newest is anchored through one headers proof, with no anchor of its own', async () => {
    const f = fixture('fees/ethereum-26391511-16.history.json');
    const r = f.result;
    const fees = fixture('fees/ethereum-26391511.fee.json');
    const w = new World();
    w.addFees(fees);
    const newest = parseInt(r.blockNumber, 16);
    w.addProof([toQuantity(4), toQuantity(newest), []], { chainId: 1, kind: 'feeHistory', method: 'willow_getFeeHistoryProof', result: { ...r, headers: r.headers.slice(-4), bodies: undefined }, proven: null, report: null });
    w.head(1, { number: newest, hash: r.blockHash.toLowerCase() });
    h = await harness({ chainId: 1, world: w, verifiers: { ...mockModules(w), items: realItems } });
    await h.client.request({ method: 'eth_blockNumber' });
    w.log.length = 0;
    const back = fees.result.bodies[0];
    const b = (await h.client.request({ method: 'eth_getBlockByNumber', params: [back.blockNumber, false] })) as any;
    expect(b.hash).toBe(back.blockHash.toLowerCase());
    const items = w.log.flatMap((x) => x.items);
    expect(items.filter((i) => i.method === 'willow_getFeeHistoryProof').map((i) => i.params)).toEqual([[toQuantity(4), toQuantity(newest), []]]);
    expect(items.some((i) => i.method === 'willow_getBlockAnchor')).toBe(false);
    expect(h.events.at(-1)).toMatchObject({ status: 'verified', level: 'signed' });
  });
});
