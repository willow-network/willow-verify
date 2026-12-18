// Cloudflare Workers: the package's wasm can't be found or compiled at run time there, so the modules come
// compiled (compiledModules); a module that can't be loaded is unverifiable, never a failed verification.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compiledModules } from '../src/wasm.js';
import { mockModules } from './support/mock-verifiers.js';
import { blockOf, fullWorld, harness, headAt, type Harness } from './support/setup.js';

// workerd's bundled modules have no import.meta.url to find the package's wasm by.
vi.mock('../src/platform.js', async (orig) => ({
  ...(await orig<typeof import('../src/platform.js')>()),
  packageBase: () => {
    throw new TypeError('Invalid URL string.');
  },
}));

// The smallest valid wasm module (the header alone).
const EMPTY_WASM = new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));

let h: Harness | null = null;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = null;
});

describe('Cloudflare Workers', () => {
  it("without verifiers, where the package's wasm can't be located, a request is unverifiable (no-verifier), not failed", async () => {
    h = await harness({ chainId: 8453, options: { verifiers: undefined, worker: false } });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    await expect(h.client.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })).rejects.toMatchObject({ code: -32099, data: { kind: 'no-verifier' } });
  });

  it('in workerd, the no-verifier error says to pass compiledModules', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    h = await harness({ chainId: 8453, options: { verifiers: undefined, worker: false } });
    headAt(h.world, 8453, blockOf('base-56049971.json'));
    await expect(h.client.request({ method: 'eth_blockNumber' })).rejects.toMatchObject({ code: -32099, data: { kind: 'no-verifier', detail: expect.stringContaining('compiledModules') } });
  });

  it('compiledModules instantiates each module from the compiled module given (once per client), and verifies through it', async () => {
    const world = fullWorld();
    const mocks = mockModules(world);
    const inits: unknown[] = [];
    const glue = (exports: object) => ({ ...exports, default: async () => undefined, initSync: (i: { module: unknown }) => void inits.push(i.module) });
    const verifiers = compiledModules({
      items: { glue: glue(await mocks.items!()), wasm: EMPTY_WASM },
      anchor: async () => ({ glue: glue(await mocks.anchor!()), wasm: EMPTY_WASM }),
    });
    h = await harness({ chainId: 8453, world, verifiers });
    const head = blockOf('base-56049971.json');
    headAt(h.world, 8453, head);
    const b: any = await h.client.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
    expect(b.hash).toBe(head.hash);
    await h.client.request({ method: 'eth_getBlockByHash', params: [head.hash, true] });
    expect(inits).toEqual([EMPTY_WASM, EMPTY_WASM]);
    expect(h.events.map((e) => e.status)).toEqual(['verified', 'verified']);
    // A module left out (state) is unverifiable.
    await expect(h.client.request({ method: 'eth_getBalance', params: [`0x${'11'.repeat(20)}`, 'latest'] })).rejects.toMatchObject({ code: -32099, data: { kind: 'no-verifier' } });
  });

  it('a compiled module whose loading failed is loaded again on the next use', async () => {
    let calls = 0;
    const verifiers = compiledModules({
      items: async () => {
        if (++calls === 1) throw new Error('not yet');
        return { glue: { default: async () => undefined, initSync: () => undefined, ItemVerifier: class {} } as any, wasm: EMPTY_WASM };
      },
    });
    await expect(verifiers.items!()).rejects.toThrow('not yet');
    expect(await verifiers.items!()).toHaveProperty('ItemVerifier');
    expect(calls).toBe(2);
  });
});
