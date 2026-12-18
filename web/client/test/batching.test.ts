// Batching and coalescing: calls within batchWindowMs go out as one JSON-RPC
// batch of at most 100, identical calls share one item, and a batch response must hold every item.
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Batcher, gzipFetch, splitArray } from '../src/http.js';
import { blockOf, harness, headAt, type Harness } from './support/setup.js';
import { fixture } from './support/world.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const ETH = blockOf('ethereum-26391511.json');

describe('the client', () => {
  it('a block, a balance and the gas price at latest: one batch for the head, one for the proofs (the fee proof from the blocks)', async () => {
    // Batching, on the mocks: the account is rebased onto the block (World.rebase), which only the
    // mock state verifier takes, and a real module's first load can outlast the 2 ms batch window.
    h = await harness({ chainId: 1, mocks: { items: 'mock', state: 'mock' } });
    const w = h.world;
    headAt(w, 1, ETH);
    w.addState(w.rebase(fixture('state/eoa.json'), fixture('block/ethereum-26391511.json')));
    const eoa = fixture('state/eoa.json').request.params[0];
    await Promise.all([
      h.client.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }),
      h.client.request({ method: 'eth_getBalance', params: [eoa, 'latest'] }),
      h.client.request({ method: 'eth_gasPrice' }),
    ]);
    const batches = w.log.map((r) => r.items.map((i) => i.method).sort());
    // Ethereum's fee proof is put together from the head's block proof (shared with the block's) and the three before it.
    expect(batches).toEqual([
      ['eth_chainId', 'willow_getBlockAnchor'],
      ['willow_getBlockProof', 'willow_getBlockProof', 'willow_getBlockProof', 'willow_getBlockProof', 'willow_getStateProof'],
    ]);
  });

  it('identical calls in flight share one item', async () => {
    h = await harness({ chainId: 8453 });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    await h.client.request({ method: 'eth_blockNumber' });
    h.world.log.length = 0;
    await Promise.all(Array.from({ length: 5 }, () => h!.client.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })));
    expect(h.world.log.flatMap((r) => r.items)).toHaveLength(1);
  });

  it('more than 100 items go out as several batches of at most 100', async () => {
    h = await harness({ chainId: 8453 });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    await h.client.request({ method: 'eth_blockNumber' });
    h.world.log.length = 0;
    const hashes = Array.from({ length: 130 }, (_, i) => `0x${i.toString(16).padStart(64, '0')}`);
    const out = await Promise.all(hashes.map((x) => h!.client.request({ method: 'eth_getTransactionReceipt', params: [x] })));
    expect(out.every((x) => x === null)).toBe(true);
    // Sent 100 first, then 30; the server may take the smaller request in first (the full suite's
    // load made it 2 runs in 8): what is checked is the batches, not their order of arrival.
    expect(h.world.log.map((r) => r.items.length).sort((a, b) => b - a)).toEqual([100, 30]);
  });

  it('eth_blockNumber called in a burst refreshes the head once', async () => {
    h = await harness({ chainId: 8453 });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    await Promise.all(Array.from({ length: 4 }, () => h!.client.request({ method: 'eth_blockNumber' })));
    expect(h.world.log.flatMap((r) => r.items).filter((i) => i.method === 'willow_getBlockAnchor')).toHaveLength(1);
  });
});

describe('the batcher', () => {
  const reply = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

  it('splits a batch response into each item exactly as sent', () => {
    expect(splitArray(' [ {"a":"x,]}"} , [1,[2]], "s\\"" , 3 ] ')).toEqual(['{"a":"x,]}"}', '[1,[2]]', '"s\\""', '3']);
    expect(splitArray('[]')).toEqual([]);
    expect(splitArray('{"error":1}')).toBeNull();
    expect(splitArray('[1,2')).toBeNull();
  });

  it('an item missing from the batch response fails verification (kind batch); the others resolve', async () => {
    const b = new Batcher({ fetch: reply([{ jsonrpc: '2.0', id: 1, result: '0x1' }]) as any, windowMs: 1 });
    const [one, two] = await Promise.allSettled([b.call('http://x/v1/rpc/1/k', 'a', []), b.call('http://x/v1/rpc/1/k', 'b', [])]);
    expect(one).toMatchObject({ status: 'fulfilled', value: { value: { result: '0x1' } } });
    expect(two).toMatchObject({ status: 'rejected', reason: { code: -32098, data: { kind: 'batch' } } });
  });

  it('an item twice in the batch response fails verification', async () => {
    const b = new Batcher({ fetch: reply([{ jsonrpc: '2.0', id: 1, result: '0x1' }, { jsonrpc: '2.0', id: 1, result: '0x2' }]) as any, windowMs: 1 });
    await expect(b.call('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32098, data: { kind: 'batch' } });
  });

  it('a whole-request error reaches every item as the server sent it', async () => {
    const b = new Batcher({ fetch: reply({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'invalid API key' } }) as any, windowMs: 1 });
    await expect(b.call('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32001, message: 'invalid API key' });
  });

  it("an HTTP 402 (x402) carries Willow's reason and its body; another status, the status alone", async () => {
    const body = { x402Version: 1, error: "payment required: the proofs of blocks 10-521 cost $10.24, and this API key's balance is $2.00", accepts: [{ scheme: 'exact', network: 'base' }] };
    const status = (s: number, text: string) => async () => new Response(text, { status: s, headers: { 'content-type': 'application/json' } });
    const b = new Batcher({ fetch: status(402, JSON.stringify(body)) as any, windowMs: 1 });
    await expect(b.call('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32603, message: `x responded HTTP 402: ${body.error}`, data: body });
    await expect(b.single('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32603, message: `x responded HTTP 402: ${body.error}`, data: body });
    const other = new Batcher({ fetch: status(502, 'bad gateway') as any, windowMs: 1 });
    await expect(other.call('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32603, message: 'x responded HTTP 502' });
    const plain = new Batcher({ fetch: status(402, 'Payment Required') as any, windowMs: 1 });
    await expect(plain.call('http://x/v1/rpc/1/k', 'a', [])).rejects.toMatchObject({ code: -32603, message: 'x responded HTTP 402' });
  });

  it('HTTP 429 is asked again after its Retry-After', async () => {
    let n = 0;
    const f = async () => (n++ === 0 ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : new Response(JSON.stringify([{ jsonrpc: '2.0', id: 1, result: 'ok' }])));
    const b = new Batcher({ fetch: f as any, windowMs: 1 });
    await expect(b.call('http://x/v1/rpc/1/k', 'a', [])).resolves.toMatchObject({ value: { result: 'ok' } });
    expect(n).toBe(2);
  });
});

describe('a fetch passed in, asked for gzip', () => {
  const BODY = JSON.stringify([{ jsonrpc: '2.0', id: 1, result: 'x'.repeat(4096) }]);
  /** A fetch answering `body` with `headers`; the headers it was asked with go to `asked`. */
  const answering = (body: Uint8Array | string, headers: Record<string, string>, asked: Headers[] = []) =>
    (async (_url: unknown, init?: RequestInit) => {
      asked.push(new Headers(init?.headers));
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json', ...headers } });
    }) as typeof fetch;
  const call = (f: typeof fetch) => new Batcher({ fetch: gzipFetch(f), windowMs: 1 }).call('http://x/v1/rpc/1/k', 'a', []);

  it('a body still gzipped (as tor-js returns it) is decoded, and gzip was asked for', async () => {
    const asked: Headers[] = [];
    const r = await call(answering(gzipSync(BODY), { 'content-encoding': 'gzip' }, asked));
    expect(r.value.result).toBe('x'.repeat(4096));
    expect(asked[0].get('accept-encoding')).toBe('gzip');
    expect(asked[0].get('content-type')).toBe('application/json');
  });

  it('a body the fetch already decoded (a browser, Nym, Node) is not decoded again', async () => {
    const res = await gzipFetch(answering(BODY, { 'content-encoding': 'gzip' }))('http://x', { method: 'POST' });
    expect(await res.text()).toBe(BODY);
    expect(res.headers.get('content-encoding')).toBeNull();
  });

  it('a body with no content-encoding is passed through untouched', async () => {
    const plain = new Response(BODY, { status: 200 });
    expect(await gzipFetch((async () => plain) as typeof fetch)('http://x')).toBe(plain);
    expect(await plain.text()).toBe(BODY);
  });

  it('a content-encoding other than gzip is passed through untouched, even over bytes that start 1f 8b', async () => {
    const bytes = gzipSync(BODY);
    const br = new Response(bytes, { status: 200, headers: { 'content-encoding': 'br' } });
    const res = await gzipFetch((async () => br) as typeof fetch)('http://x');
    expect(res).toBe(br);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(bytes));
  });

  it("the caller's own accept-encoding is kept", async () => {
    const asked: Headers[] = [];
    await gzipFetch(answering(BODY, {}, asked))('http://x', { headers: { 'Accept-Encoding': 'identity' } });
    expect(asked[0].get('accept-encoding')).toBe('identity');
  });

  it("without DecompressionStream, Node's zlib decodes it", async () => {
    vi.stubGlobal('DecompressionStream', undefined);
    try {
      const res = await gzipFetch(answering(gzipSync(BODY), { 'content-encoding': 'gzip' }))('http://x');
      expect(await res.text()).toBe(BODY);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a client with its own fetch asks for gzip on every request and verifies the gzipped proofs', async () => {
    const asked: string[] = [];
    // tor-js: sends what it is asked to, and hands back a gzipped body undecoded.
    const torLike = (async (url: string, init?: RequestInit) => {
      const ae = new Headers(init?.headers).get('accept-encoding') ?? '';
      asked.push(ae);
      const res = await fetch(url, init);
      const text = await res.text();
      return ae.includes('gzip')
        ? new Response(gzipSync(text), { status: res.status, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } })
        : new Response(text, { status: res.status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    h = await harness({ chainId: 8453, options: { fetch: torLike } });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    const block = (await h.client.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { hash: string };
    expect(block.hash).toBe(blockOf('base-56049971.json').hash);
    expect(h.events.at(-1)).toMatchObject({ method: 'eth_getBlockByNumber', status: 'verified' });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((x) => x === 'gzip')).toBe(true);
  });
});
