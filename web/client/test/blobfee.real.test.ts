// The next block's blob base fee (eth_feeHistory's last baseFeePerBlobGas, and eth_blobBaseFee on the OP Stack) through
// the REAL items module, on recorded proofs (test/fixtures/blobfee/), against the public nodes' answers at the same blocks.
// OP Stack headers keep excessBlobGas 0, so 0.4.5's module gave 1 for every OP Stack block. From Jovian, blobGasUsed holds
// the block's DA footprint, and the nodes price the next block's blobs from it with Prague's blob parameters: EIP-4844's
// excess before the chain's Osaka (Karst on OP and Ink, Azul on Base), EIP-7918's from it. Ethereum's is unchanged.
// Blocks still in Willow's store come as its public path served them; blocks around each fork as one-header fee-history
// proofs built from the node's own block (its hash checked). Anchors are the mock's.
// The module: a verify page build's (WILLOW_VERIFY_DIST), else the package's own wasm/ (a release tree); with neither,
// these tests skip.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { mockModules, realModule, VERIFY_DIST } from './support/mock-verifiers.js';
import { harness, headAt, type Harness } from './support/setup.js';
import { FIXTURES, header, json, World } from './support/world.js';

const OWN = join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm');

async function itemsModule(): Promise<any | null> {
  if (VERIFY_DIST) return realModule('items');
  if (!existsSync(join(OWN, 'items.js')) || !existsSync(join(OWN, 'items_bg.wasm'))) return null;
  const m = await import(pathToFileURL(join(OWN, 'items.js')).href);
  m.initSync({ module: readFileSync(join(OWN, 'items_bg.wasm')) });
  return m;
}
const items = await itemsModule();

const DIR = join(FIXTURES, 'blobfee');
const cases = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((file) => ({ file, ...json(join(DIR, file)) }));
const histories = cases.filter((c) => c.request.method === 'willow_getFeeHistoryProof');
const fees = cases.filter((c) => c.request.method === 'willow_getFeeProof');
const nodeNext = (f: any): string => f.node.eth_feeHistory.baseFeePerBlobGas.at(-1);

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

/** A client whose head is the case's block, at that block's time. */
async function at(f: any): Promise<Harness> {
  const w = new World();
  if (f.request.method === 'willow_getFeeProof') w.addFees(f);
  else w.addFeeHistory(f);
  const top = header(f.result.headers[f.result.headers.length - 1]);
  w.nowSec = top.timestamp + 3;
  headAt(w, f.chainId, { number: top.number, hash: f.result.blockHash.toLowerCase() });
  h = await harness({ chainId: f.chainId, world: w, verifiers: { ...mockModules(w), items: async () => ({ ItemVerifier: items.ItemVerifier }) } });
  return h;
}

describe('the recorded cases', () => {
  it('cover the OP Stack over 1, each fork on both sides, and Ethereum', () => {
    const next = (chainId: number, n: number) => cases.find((c) => c.chainId === chainId && parseInt(c.result.blockNumber, 16) === n && c.request.method === 'willow_getFeeHistoryProof');
    // OP: Jovian's first footprint; Karst 552 s before (EIP-4844's excess: 2) and 318 s after (EIP-7918's: 1).
    expect(nodeNext(next(10, 144_546_213))).toBe('0x2');
    expect(nodeNext(next(10, 153_963_536))).toBe('0x2');
    expect(nodeNext(next(10, 153_963_971))).toBe('0x1');
    // Ink: Karst 23 s before and 35 s after. Base: Azul, the block before and the first block.
    expect(nodeNext(next(57073, 50_027_967))).toBe('0x2');
    expect(nodeNext(next(57073, 50_028_025))).toBe('0x1');
    expect(nodeNext(next(8453, 46_600_926))).toBe('0x2');
    expect(nodeNext(next(8453, 46_600_927))).toBe('0x1');
    for (const c of cases) expect(c.node.endpoints.length).toBe(2);
    expect(cases.filter((c) => c.chainId === 10 && BigInt(nodeNext(c)) > 2n).length).toBeGreaterThanOrEqual(3);
    expect(cases.some((c) => c.chainId === 1)).toBe(true);
  });
});

describe.skipIf(!items)('the next blob fee through the real items module equals the nodes', () => {
  for (const f of histories) {
    it(`eth_feeHistory ${f.file}: ${f.note}`, async () => {
      const { client, events } = await at(f);
      const out = (await client.request({ method: 'eth_feeHistory', params: f.request.params })) as Record<string, unknown>;
      expect(out.baseFeePerBlobGas).toEqual(f.node.eth_feeHistory.baseFeePerBlobGas);
      expect(out.baseFeePerGas).toEqual(f.node.eth_feeHistory.baseFeePerGas);
      expect(out.oldestBlock).toBe(f.node.eth_feeHistory.oldestBlock);
      expect(events.at(-1)!.status).toBe('verified');
    });
  }

  for (const f of fees) {
    it(`eth_blobBaseFee ${f.file}: ${f.note}`, async () => {
      const { client, events } = await at(f);
      expect(await client.request({ method: 'eth_blobBaseFee' })).toBe(nodeNext(f));
      expect(events.at(-1)!.status).toBe('verified');
    });
  }
});
