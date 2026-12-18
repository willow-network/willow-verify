// Quotes and accepts for log proofs against Willow's live RPC (WILLOW_LIVE_URL, default
// https://api.willow.tech), skipped without WILLOW_QUOTE_KEY: a key whose plan has log proofs and
// is billed, so a range costing more than $10 needs an accept. Nothing here is verified (no proof is fetched): a quote is a
// price, and every request below is refused before a proof is sent.
//
// The accept itself (the last test) runs only with WILLOW_LIVE_ACCEPT=1, and is meant for a key
// whose account can't pay the range ($10.24): Willow then refuses the request for its balance,
// past the quote, and charges nothing. With an account that can pay, it would be charged and
// the range's unproven blocks proven.
import { describe, expect, it } from 'vitest';
import { createVerifier, type LogsProofQuote, type VerificationEvent } from '../src/client.js';

const KEY = process.env.WILLOW_QUOTE_KEY;
const LIVE = (process.env.WILLOW_LIVE_URL ?? 'https://api.willow.tech').replace(/\/$/, '');
// 512 Ethereum blocks at $0.02: $10.24, over the $10 that needs an accept; at most 256 of them
// unproven (one request may queue no more), so Willow quotes the range rather than refuse its size.
// The beacon deposit contract: few logs, well under a proof's 10,000 records.
const FILTER = { fromBlock: '0x1959f40', toBlock: '0x195a13f', address: '0x00000000219ab540356cBB839Cbe05303d7705Fa' };
const FROM = 26_582_848;
const TO = 26_583_359;

function client(o: { acceptQuote?: boolean | ((q: LogsProofQuote) => boolean | Promise<boolean>) } = {}) {
  const events: VerificationEvent[] = [];
  const c = createVerifier({
    chainId: 1,
    url: `${LIVE}/v1/rpc/1/${encodeURIComponent(KEY!)}`,
    longLogRanges: 'proven',
    worker: false,
    storage: false,
    onVerification: (e) => events.push(e),
    ...o,
  });
  return { c, events };
}

function isQuote(q: unknown): asserts q is LogsProofQuote {
  const x = q as LogsProofQuote;
  expect(x).toMatchObject({ chainId: 1, fromBlock: FROM, toBlock: TO, blocks: TO - FROM + 1 });
  for (const k of ['provenBlocks', 'pendingBlocks', 'freshBlocks', 'proveBlocks', 'gpuSeconds', 'estimatedSeconds'] as const) expect(Number.isInteger(x[k])).toBe(true);
  expect(x.provenBlocks + x.pendingBlocks + x.freshBlocks).toBe(x.blocks);
  expect(x.priceMicrosPerBlock).toBeGreaterThan(0);
  expect(typeof x.acceptRequired).toBe('boolean');
}

describe.skipIf(!KEY)('log proof quotes on the live RPC', () => {
  it("willow_quoteLogsProof returns Willow's quote, marked unverifiable (quote)", async () => {
    const { c, events } = client();
    try {
      const q = await c.request({ method: 'willow_quoteLogsProof', params: [FILTER] });
      isQuote(q);
      expect(q.amountMicros).toBeGreaterThan(10_000_000);
      expect(events.at(-1)).toMatchObject({ method: 'willow_quoteLogsProof', status: 'unverifiable', kind: 'quote' });
    } finally {
      c.close();
    }
  });

  it('a range over $10 is refused with its quote; a function that declines sees that quote and nothing is queued', async () => {
    const shown: LogsProofQuote[] = [];
    const { c, events } = client({ acceptQuote: (q) => (shown.push(q), false) });
    try {
      const e = await c.request({ method: 'eth_getLogs', params: [FILTER] }).then(
        () => null,
        (x) => x,
      );
      expect(e).toMatchObject({ code: -32602, data: { status: 'quote' } });
      isQuote(e.data.quote);
      expect(e.data.quote.acceptRequired).toBe(true);
      expect(shown).toEqual([e.data.quote]);
      expect(events.at(-1)).toMatchObject({ method: 'eth_getLogs', status: 'refused' });
      // Still a quote, not a job: nothing was queued for the declined range.
      const q = await c.request({ method: 'willow_quoteLogsProof', params: [FILTER] });
      isQuote(q);
      expect(q.pendingBlocks).toBe(e.data.quote.pendingBlocks);
    } finally {
      c.close();
    }
  });

  it.skipIf(process.env.WILLOW_LIVE_ACCEPT !== '1')('with acceptQuote, Willow takes the request past the quote', async () => {
    const { c } = client({ acceptQuote: true });
    try {
      const e = await c.request({ method: 'eth_getLogs', params: [FILTER] }).then(
        () => null,
        (x) => x,
      );
      // An account that can't pay $10.24 is refused for its balance, an x402 payment request
      // (HTTP 402: "payment required: ... this API key's balance is ..."); never with the quote again.
      expect(e).not.toBeNull();
      expect(e.data?.status).not.toBe('quote');
      expect(String(e.message)).toMatch(/HTTP 402: payment required: the proofs of blocks 26582848-26583359 cost \$10\.24, and this API key's balance is/);
      expect(e.data).toMatchObject({ x402Version: expect.any(Number), accepts: expect.any(Array) });
    } finally {
      c.close();
    }
  });
});
