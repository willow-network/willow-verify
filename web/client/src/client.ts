import { Anchors, atLeast, CLAIM_CHAINS, L1_CHAINS, type Anchored, type Level } from './anchor.js';
import { InlineBackend, isNoVerifier, lightClientOf, type AnchorStart, type Backend } from './backend.js';
import { BEACON_APIS, BERA_COMET_APIS, chooseCheckpoint, chooseStarts, SHIPPED_CHECKPOINT, type BeraStart, type BnbStart, type Checkpoint } from './checkpoint.js';
import { WillowRpcError, WillowUnverifiableError, WillowVerificationError } from './errors.js';
import { hexToBytes, inBloom, isAddress, isHash, keccakHex, sameHex, slotKey, toNumber, toQuantity } from './hex.js';
import { Batcher, gzipFetch, MAX_BATCH, type Reply } from './http.js';
import { Lru } from './lru.js';
import { spawnNodeWorker, spawnWorker } from './platform.js';
import { defaultStorage, isNode, type KeyValueStorage } from './storage.js';
import { decodeSent } from './tx.js';
import type {
  CallProven,
  FeeHistoryProven,
  FeesProven,
  ItemKind,
  ItemVerified,
  LightClientName,
  LogsVerified,
  Requested,
  StateKind,
  StateProven,
  StateVerified,
  TraceProven,
  VerifierModules,
} from './verifiers.js';
import { packageModules } from './wasm.js';
import { PooledBackend } from './worker-rpc.js';

export type { Level } from './anchor.js';

export interface WillowOptions {
  /**
   * The chain this client verifies: Ethereum (1); anchored on Ethereum, Base (8453), OP Mainnet
   * (10), Unichain (130), Ink (57073), Soneium (1868), Zora (7777777), World Chain (480), Arbitrum
   * One (42161), Robinhood Chain (4663), and by their claims alone (no newest block yet) Celo
   * (42220), X Layer (196), Mantle (5000), Katana (747474); anchored on Sepolia, OP Sepolia
   * (11155420), Base Sepolia (84532), Unichain Sepolia (1301), Ink Sepolia (763373), Arbitrum
   * Sepolia (421614), Robinhood Chain testnet (46630); anchored on its own validators, Sepolia
   * (11155111) and BNB Smart Chain (56); anchored through the chain it settles on, opBNB (204) on
   * BNB Smart Chain and ApeChain (33139) on Arbitrum One.
   */
  chainId: number;
  /** API key; without one, the public path, which serves blocks, transactions, receipts and logs but no state. */
  key?: string;
  /** The RPC URL; default `https://api.willow.tech/v1/rpc/{chainId}/{key}`. */
  url?: string;
  /** Ethereum's route, for the light client; default `url` with chain 1. */
  lightClientUrl?: string;
  /** The lowest anchor level a response may rest on; default `signed`. */
  minLevel?: Level;
  /** A value that can't be verified: `throw` (default) raises WillowUnverifiableError; `flag` returns the server's with an event, except in a filter: a log filter's logs fall back to the server's eth_getLogs over the same blocks, anything else (a block filter's blocks) raises. */
  unverifiable?: 'throw' | 'flag';
  /** Called once per response: what was verified, at which block and level, or why not. */
  onVerification?: (event: VerificationEvent) => void;
  /** How long the newest block counts before it is anchored again; default Ethereum 12000, L2 2000. */
  headMaxAgeMs?: number;
  /** How old the newest block Willow anchors may be, in seconds; default 600. */
  maxHeadAgeSec?: number;
  /** The light client's starting point, in place of the shipped one. */
  checkpoint?: Checkpoint;
  /** Where a newer checkpoint is read once the shipped one is too old. */
  checkpointUrl?: string;
  /** Sepolia's light client's starting point (the testnets), in place of the shipped one. */
  sepoliaCheckpoint?: Checkpoint;
  /** BNB's light client's starting point, an epoch block, in place of the shipped one. */
  bnbStart?: BnbStart;
  /** Berachain's light client's starting point, a CometBFT header, in place of the shipped one. */
  berachainStart?: BeraStart;
  /** CometBFT APIs that must confirm checkpoint.json's Berachain start; default two on Berachain (80094), in browsers too; false: none. */
  cometApis?: string[] | false;
  /** Beacon APIs that must confirm a fetched checkpoint; default two in Node, none in browsers. */
  beaconApis?: string[] | false;
  /** Where the light client's committees are kept; default localStorage, or ~/.cache/willow-rpc in Node; false: nowhere. */
  storage?: KeyValueStorage | false;
  /**
   * Verify off the main thread: Web Workers in browsers, worker threads in Node; default true
   * (false when `verifiers` are passed in). The light client runs on a worker of its own.
   */
  worker?: boolean;
  /** Workers for the other verifiers, besides the light client's; default 2 in Node, 1 in browsers. */
  workers?: number;
  /**
   * Requests made in one turn of the event loop go out as one batch; with a number, those within
   * that many ms. Default 0 (the same turn).
   */
  batchWindowMs?: number;
  /**
   * Ethereum's newest block: `proposer` (default) takes it as soon as Willow has it, verified by
   * its proposer's signature over a head the sync committee signed (level `signed`, like an L2's
   * newest block by its sequencer), where the route serves that; `committee` waits for the sync
   * committee's signature (it signs block N in slot N+1).
   */
  ethereumHead?: 'proposer' | 'committee';
  /**
   * eth_getLogs over more than 8 blocks (ranges proven by Willow's log proofs, which can take
   * minutes for recent blocks): `unproven` (default) returns the server's eth_getLogs at once,
   * marked `unverifiable` with kind `logs-range` in its event, whatever `unverifiable` says;
   * `proven` asks for Willow's log proof and waits up to `logsTimeoutMs`.
   */
  longLogRanges?: 'unproven' | 'proven';
  /**
   * `safe` and `finalized` on an OP Stack or Arbitrum chain: `node` (default) leaves them the
   * node's tags, which can't be verified (kind `tag`); `claims` takes `finalized` as the block of
   * the chain's newest claim valid on Ethereum (level `final`) and `safe` as that of its proposer's
   * newest standing claim (level `committed`), both verified. Claims run behind the node's tags:
   * hours for `safe`, days for `finalized`. A claim that can't be anchored throws, also with flag.
   */
  l2Tags?: 'node' | 'claims';
  /** The verifier modules; default the package's own wasm builds. */
  verifiers?: VerifierModules;
  /** Every request goes through it; default the global fetch. One passed in is asked for gzip, and a body it returns still gzipped is decoded. */
  fetch?: typeof fetch;
  /** How long eth_getLogs may wait for Willow to prove blocks; default 120000. */
  logsTimeoutMs?: number;
  /**
   * A log proof whose charge needs an accept (a key whose plan is billed: a range whose unpaid
   * blocks cost more than $10): `false` (default) passes Willow's refusal on (-32602, `data.status`
   * `quote`, `data.quote` the quote); `true` sends `acceptQuote` with every log proof request; a
   * function is shown the quote, and when it returns true the request is sent again with
   * `acceptQuote`, its wait for the proof starting then. An `eth_getLogs` filter with
   * `acceptQuote: true` accepts for that request alone.
   */
  acceptQuote?: boolean | ((quote: LogsProofQuote) => boolean | Promise<boolean>);
  /** The clock, in ms (tests). */
  now?: () => number;
  /** Waits between asks for a block newer than the signed head (default 4000, or the server's `retryAfterSeconds`) and between proof-job polls. */
  waitMs?: { anchor?: number; jobs?: number };
  /**
   * How long a request waits for the anchor of a block newer than the newest one anchored; default
   * 36000 (three Ethereum slots: the light client signs block N in slot N+1, and Willow's RPC
   * serves state at the tip, a slot ahead of it). Past it the request is unverifiable
   * (`anchor-waiting`, -32099).
   */
  anchorWaitMs?: number;
}

/**
 * Willow's quote for a log proof over a range (`willow_quoteLogsProof`, and `data.quote` of a
 * refusal that needs an accept): a price and an estimate, not chain data, so nothing here is
 * verified. Amounts are in micro-dollars.
 */
export interface LogsProofQuote {
  chainId: number;
  fromBlock: number;
  toBlock: number;
  blocks: number;
  /** Proven already. */
  provenBlocks: number;
  /** Being proven by open jobs. */
  pendingBlocks: number;
  /** No proof and no open job yet. */
  freshBlocks: number;
  /** What the new jobs would prove: the fresh blocks' whole windows. */
  proveBlocks: number;
  /** The range runs into a window the chain has not finished: its last block. */
  waitingFor?: number;
  priceMicrosPerBlock: number | null;
  /** What the request is charged: every block of the range at the price, less those paid for already. */
  amountMicros: number | null;
  /** Blocks of the range the key's account has paid for already (when Willow's billing says). */
  paidBlocks?: number;
  freshAmountMicros: number | null;
  gpuSecondsPerBlock: number;
  gpuSeconds: number;
  /** Until every block of the range has a proof. */
  estimatedSeconds: number;
  /** A proof request for the range needs `acceptQuote`. */
  acceptRequired: boolean;
  /** Why a proof request for the range would be refused now. */
  unavailable?: string;
}

export interface VerificationEvent {
  method: string;
  /**
   * `verified`: built from verified proofs. `local`: served by the client itself. `absent`: a
   * null or not-found passed through. `refused`: a server error passed through. `unverifiable`:
   * passed with `flags` (under `unverifiable: "flag"`). `failed`: an error was raised.
   */
  status: 'verified' | 'local' | 'absent' | 'refused' | 'unverifiable' | 'failed';
  chainId: number;
  /** The block the response was verified at (the newest, when several). */
  block?: { number: number; hash: string };
  /** The lowest anchor level the response rests on. */
  level?: Level;
  /** Why it is unverifiable or failed (the first reason), and all reasons. */
  kind?: string;
  detail?: string;
  flags?: { kind: string; detail?: string }[];
  /** Fields the proofs do not cover, left out of the response. */
  unproven?: string[];
  ms: number;
}

export interface WillowVerifier {
  readonly chainId: number;
  /** EIP-1193 `request`: the standard JSON-RPC result, verified; or throws. */
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  close(): void;
}

export const VERSION = '0.4.6';
const ORIGIN = 'https://api.willow.tech';
const RPC_PATH = /^(.*\/rpc\/)(\d+)(\/.*)?$/;
/** eth_getLogs over at most this many blocks goes by block-receipts proofs. */
export const LOGS_BY_RECEIPTS = 8;
const FEE_HISTORY_MAX = 1024;
/** Blocks per fee-history proof with rewards (blockproof's `MAX_HISTORY_WITH_REWARDS`). */
export const FEE_HISTORY_WITH_REWARDS = 16;
const EMPTY_CODE_HASH = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470';
const NOT_FOUND_TX = 'not found in this store: transaction ';
const FILTER_IDLE_MS = 5 * 60 * 1000;
/** How long a failed choice of the light clients' starts stands before a request tries again. */
const START_RETRY_MS = 10_000;
/** How often a light client whose start aged out asks for a newer one (checkpoint.json). */
const REFRESH_RETRY_MS = 60_000;
/** The most blocks one `eth_getFilterChanges` on a block filter returns, oldest first; the next poll goes on from there. */
export const BLOCK_FILTER_MAX = 2000;
/** The filter methods served here, from the verified methods; the server knows none of their ids. */
const LOCAL_FILTERS = new Set(['eth_newFilter', 'eth_newBlockFilter', 'eth_getFilterChanges', 'eth_getFilterLogs', 'eth_uninstallFilter']);
const NITRO = new Set([42161, 4663, 421614, 46630, 33139]);
/** Chains whose headers come as one proof (the fee-history proof without rewards: chains with fee rules). */
const HEADER_CHAINS = new Set([1, 10, 8453, 130, 57073, 42161, 4663]);
/** The most blocks below the newest a block is anchored through the headers between them, not by an anchor of its own. */
export const HEADER_HOPS = 64;
const PROOF_DOWNLOADS = 4;
/** The chains whose traces are proven (trace-verify): Ethereum and Unichain. */
const TRACED = new Set([1, 130]);
/** The chains whose calls' traces are proven (debug_traceCall, trace_call): Ethereum. */
const CALL_TRACED = new Set([1]);
/** The trace methods that name a block, and those that name a transaction, each proven by `willow_getTraceProof`. */
const BLOCK_TRACES = new Set(['debug_traceBlockByNumber', 'debug_traceBlockByHash', 'trace_block', 'trace_replayBlockTransactions']);
const TX_TRACES = new Set(['debug_traceTransaction', 'trace_transaction', 'trace_replayTransaction']);
/** The most blocks one trace_filter spans (the server's `trace_filter_max_blocks` default). */
export const TRACE_FILTER_BLOCKS = 16;

/** What a proof needs its block's anchor to cover: the hash (and with it the whole header), or its transactions and receipts roots alone. */
type Needs = 'hash' | 'roots';

/** Where an item's block hash sits in it: left out when its block is anchored by roots alone. */
const BLOCK_HASH_LEAVES: Record<string, string[]> = {
  transaction: ['blockHash'],
  receipt: ['blockHash', 'logs[].blockHash'],
  blockReceipts: ['[].blockHash', '[].logs[].blockHash'],
  receipts: ['[].blockHash', '[].logs[].blockHash'],
};

/** `v` without its `blockHash` fields, at any depth (a receipt's logs carry their own). */
function withoutBlockHash(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutBlockHash);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => k !== 'blockHash').map(([k, x]) => [k, withoutBlockHash(x)]));
}

/** The app's request, as the client tracks it for its event. */
class Call {
  readonly started = Date.now();
  status: VerificationEvent['status'] = 'verified';
  block?: { number: number; hash: string };
  level?: Level;
  flags: { kind: string; detail?: string }[] = [];
  unproven = new Set<string>();
  /** The error thrown is the client's own verified outcome (a revert), not a refusal. */
  provenError = false;
  /** For a filter served here, the server request whose value `flag` may return instead. */
  standIn?: { method: string; params: unknown[] };
  constructor(
    readonly method: string,
    readonly params: unknown[],
    readonly raw: unknown,
  ) {}

  anchored(a: Anchored): void {
    if (!this.block || a.number >= this.block.number) this.block = { number: a.number, hash: a.hash };
    if (!this.level || !atLeast(a.level, this.level)) this.level = a.level;
  }

  flag(kind: string, detail?: string): void {
    this.flags.push({ kind, detail });
    this.status = 'unverifiable';
  }

  leaves(fields: string[] | undefined): void {
    for (const f of fields ?? []) this.unproven.add(f);
  }

  /** The server request standing for this one under `flag`: the request itself, a filter's eth_getLogs, or none. */
  serverRequest(): { method: string; params: unknown[] } | null {
    if (this.standIn) return this.standIn;
    if (LOCAL_FILTERS.has(this.method)) return null;
    return { method: this.method, params: this.raw === undefined ? [] : (this.raw as unknown[]) };
  }
}

/** A value from the server's standard method, returned under `unverifiable: "flag"`. */
class Fallback {
  constructor(readonly value: unknown) {}
}

/** The client's own outcomes, passed on unchanged through any wrapping. */
const isOutcome = (e: unknown) => e instanceof WillowRpcError || e instanceof WillowVerificationError || e instanceof WillowUnverifiableError || e instanceof Fallback;

interface Resolved {
  number?: number;
  hash?: string;
}

interface BlockEntry {
  text: string;
  proven: Record<string, unknown>;
  full?: unknown;
  unproven: string[];
  fullUnproven?: string[];
  number: number;
  hash: string;
}

type StateRead = { error: { code?: unknown; message?: unknown; data?: unknown } } | { proven: StateProven; v: StateVerified; keys: string[] };

interface StateGroup {
  address: string;
  at: Resolved;
  keys: Map<string, string>;
  code: boolean;
  method: string;
  waiters: { resolve: (r: StateRead) => void; reject: (e: unknown) => void }[];
}

interface Filter {
  kind: 'logs' | 'blocks';
  filter?: Record<string, unknown>;
  next: number;
  touched: number;
}

const withChain = (url: string, id: number): string | null => {
  try {
    const u = new URL(url);
    const m = RPC_PATH.exec(u.pathname);
    if (!m) return null;
    u.pathname = `${m[1]}${id}${m[3] ?? '/'}`;
    return u.toString();
  } catch {
    return null;
  }
};

const isTag = (x: unknown) => x === undefined || x === null || x === 'latest' || x === 'pending';
const emptyObject = (x: unknown) => x === undefined || x === null || (typeof x === 'object' && !Array.isArray(x) && Object.keys(x as object).length === 0);

/** A filter's address list, lowercased (empty: any). */
function addressList(x: unknown): Set<string> {
  const list = x === undefined || x === null ? [] : Array.isArray(x) ? x : [x];
  return new Set(list.filter((a): a is string => typeof a === 'string').map((a) => a.toLowerCase()));
}

/**
 * `trace_filter`'s traces of the blocks' `trace_block` results, as the log RPC filters them
 * (trace-verify's `answer::filtered`, alloy's `TraceFilterMatcher`): matched by mode, `after`
 * skipped, at most `count`.
 */
export function traceFiltered(filter: Record<string, unknown>, blocks: unknown[]): unknown[] {
  const fromSet = addressList(filter.fromAddress);
  const toSet = addressList(filter.toAddress);
  const any = (s: Set<string>, a: unknown) => s.size === 0 || (typeof a === 'string' && s.has(a.toLowerCase()));
  const union = filter.mode !== 'intersection';
  const all = blocks.flatMap((b) => (Array.isArray(b) ? b : [])).filter((t: any) => {
    const a = t?.action ?? {};
    let from: boolean;
    let to: boolean;
    switch (t?.type) {
      case 'call':
        [from, to] = [any(fromSet, a.from), any(toSet, a.to)];
        break;
      case 'create':
        from = any(fromSet, a.from);
        to = t.result && typeof t.result.address === 'string' ? any(toSet, t.result.address) : toSet.size === 0;
        break;
      case 'suicide':
        [from, to] = [any(fromSet, a.address), any(toSet, a.refundAddress)];
        break;
      case 'reward':
        [from, to] = [fromSet.size === 0, any(toSet, a.author)];
        break;
      default:
        return false;
    }
    if (!union) return from && to;
    if (fromSet.size === 0) return to;
    if (toSet.size === 0) return from;
    return from || to;
  });
  const after = toNumber(filter.after);
  const count = toNumber(filter.count);
  let out = all;
  if (after !== null) {
    if (after >= out.length) return [];
    out = out.slice(after);
  }
  if (count !== null) out = out.slice(0, count);
  return out;
}

/**
 * Whether a block whose `logsBloom` is `bloomHex` may hold a log `filter` matches: false only when
 * the bloom proves it holds none (a bloom has no false negatives). An entry that can't be read
 * keeps the block.
 */
export function bloomMayMatch(bloomHex: string, filter: Record<string, unknown>): boolean {
  let bloom: Uint8Array;
  try {
    bloom = hexToBytes(bloomHex);
  } catch {
    return true;
  }
  if (bloom.length !== 256) return true;
  const any = (list: unknown[]) => {
    const vals = list.filter((x): x is string => typeof x === 'string');
    if (vals.length !== list.length || !vals.length) return true;
    return vals.some((v) => {
      try {
        return inBloom(bloom, hexToBytes(v));
      } catch {
        return true;
      }
    });
  };
  const a = filter.address;
  if (a !== undefined && a !== null && !any(Array.isArray(a) ? a : [a])) return false;
  const topics = filter.topics;
  if (Array.isArray(topics)) {
    for (const t of topics) {
      if (t === null || t === undefined) continue;
      if (!any(Array.isArray(t) ? t : [t])) return false;
    }
  }
  return true;
}

function matches(log: any, filter: Record<string, unknown>): boolean {
  const a = filter.address;
  if (a !== undefined && a !== null) {
    const list = Array.isArray(a) ? a : [a];
    if (list.length && !list.some((x) => sameHex(x, log.address))) return false;
  }
  const topics = filter.topics;
  if (Array.isArray(topics)) {
    if (topics.length > (log.topics?.length ?? 0)) return false;
    for (let i = 0; i < topics.length; i++) {
      const want = topics[i];
      if (want === null || want === undefined) continue;
      const any = Array.isArray(want) ? want : [want];
      if (any.length && !any.some((t) => t === null || sameHex(t, log.topics[i]))) return false;
    }
  }
  return true;
}

class Client implements WillowVerifier {
  readonly chainId: number;
  private readonly url: string;
  private readonly lcUrl: string;
  private readonly batcher: Batcher;
  private readonly backend: Backend;
  private readonly anchors: Anchors;
  private readonly flagMode: boolean;
  private readonly now: () => number;
  private checkpoint: Promise<AnchorStart> | null = null;
  private checkpointFailedAt: number | null = null;
  /** Starts taken after the first choice, when a light client's start aged out (refreshStart). */
  private newerStarts: Pick<AnchorStart, 'sepolia' | 'bnb' | 'berachain'> = {};
  private startRefreshedAt = new Map<LightClientName, number>();
  private chainCheck: Promise<void> | null = null;
  private memo = new Map<string, Promise<unknown>>();
  private results = new Lru<unknown>(1024, 16 << 20);
  private blocks = new Lru<BlockEntry>(256, 64 << 20);
  private codes = new Lru<string>(512, 16 << 20);
  private codeOf = new Lru<string>(4096);
  private sent = new Map<string, bigint>();
  private stateQueue = new Map<string, StateGroup>();
  private filters = new Map<string, Filter>();
  private filterIds = 0;
  /** The verifier modules lack the client's log kinds, or the route serves no headers proof: the older paths. */
  private oldLogKinds = false;
  private noHeadersUntil = 0;
  /** Blocks being anchored through the headers to the newest block (viaHeaders). */
  private chaining = new Map<number, Promise<boolean>>();
  /** Ethereum's block proofs kept for fee proofs, by hash, and the hashes by number. */
  private feeBlocks = new Lru<{ header: string; blockHash: string }>(8, 32 << 20);
  private feeByNumber = new Lru<string>(16);

  constructor(private readonly o: WillowOptions) {
    // The verifiers take a chain id as a u32: a larger one would be verified as another chain.
    if (!Number.isSafeInteger(o.chainId) || o.chainId <= 0 || o.chainId > 0xffffffff) throw new WillowRpcError(-32602, 'chainId must be a positive integer of at most 32 bits');
    if (o.minLevel && !['signed', 'committed', 'final'].includes(o.minLevel)) throw new Error('minLevel is signed, committed or final');
    if (o.ethereumHead && !['proposer', 'committee'].includes(o.ethereumHead)) throw new Error('ethereumHead is proposer or committee');
    if (o.longLogRanges && !['unproven', 'proven'].includes(o.longLogRanges)) throw new Error('longLogRanges is unproven or proven');
    if (o.l2Tags && !['node', 'claims'].includes(o.l2Tags)) throw new Error('l2Tags is node or claims');
    if (o.unverifiable && !['throw', 'flag'].includes(o.unverifiable)) throw new Error('unverifiable is throw or flag');
    if (o.acceptQuote !== undefined && typeof o.acceptQuote !== 'boolean' && typeof o.acceptQuote !== 'function') throw new Error('acceptQuote is true, false or a function');
    this.chainId = o.chainId;
    this.flagMode = o.unverifiable === 'flag';
    this.now = o.now ?? Date.now;
    this.url = o.url ?? `${ORIGIN}/v1/rpc/${o.chainId}/${encodeURIComponent(o.key ?? 'public')}`;
    const lc = o.lightClientUrl ?? (o.chainId === 1 ? this.url : withChain(this.url, 1));
    if (!lc) throw new Error('lightClientUrl is needed: url does not name a chain as /rpc/{chainId}/');
    this.lcUrl = lc;
    // A fetch passed in may not ask for gzip; the platform's own does (or its browser does for it).
    const fetchImpl = o.fetch ? gzipFetch(o.fetch) : globalThis.fetch.bind(globalThis);
    this.batcher = new Batcher({ fetch: fetchImpl, windowMs: o.batchWindowMs ?? 0, maxBatch: MAX_BATCH });
    const nowSec = () => Math.floor(this.now() / 1000);
    // Only a Berachain client uses Berachain's start: no other asks the CometBFT APIs. Browsers ask them too (both send
    // CORS headers): Berachain's start lasts a day, so checkpoint.json's is the one nearly every client starts from.
    const cometApis = lightClientOf(o.chainId) !== 'berachain' ? false : (o.cometApis ?? BERA_COMET_APIS);
    // The one light client this chain is anchored by: only its start is ever read from checkpoint.json.
    const ownLc = lightClientOf(o.chainId);
    const need = ownLc ? [ownLc] : [];
    // The starts, chosen once; a failure stands for START_RETRY_MS (or until the clock goes back), then the next ask tries again.
    const checkpoint = () => {
      const since = this.checkpointFailedAt === null ? null : this.now() - this.checkpointFailedAt;
      if (since !== null && (since >= START_RETRY_MS || since < 0)) this.checkpoint = null;
      if (!this.checkpoint) {
        const p = Promise.all([
          // Ethereum's checkpoint matters only to a chain Ethereum's light client anchors; another's keeps the shipped one, unread.
          ownLc
            ? Promise.resolve(o.checkpoint ?? SHIPPED_CHECKPOINT)
            : chooseCheckpoint({
                checkpoint: o.checkpoint,
                checkpointUrl: o.checkpointUrl,
                beaconApis: o.beaconApis ?? (isNode() ? BEACON_APIS : false),
                fetch: fetchImpl,
                nowSec,
              }),
          chooseStarts({ sepolia: o.sepoliaCheckpoint, bnb: o.bnbStart, berachain: o.berachainStart, checkpointUrl: o.checkpointUrl, cometApis, need, fetch: fetchImpl, nowSec }),
        ]).then(([c, starts]) => ({ ...c, ...starts }));
        this.checkpoint = p;
        this.checkpointFailedAt = null;
        p.catch(() => {
          if (this.checkpoint === p) this.checkpointFailedAt = this.now();
        });
      }
      return this.checkpoint;
    };
    // The starts in use: the first choice, with any newer one a light client took since.
    const current = async (): Promise<AnchorStart> => ({ ...(await checkpoint()), ...this.newerStarts });
    // A light client whose start aged out (Berachain's verifier takes one for a day) takes checkpoint.json's newer
    // one, asked at most once per REFRESH_RETRY_MS; Ethereum's checkpoint is not changed here.
    const refreshStart = async (lc: LightClientName): Promise<boolean> => {
      const t = this.now();
      const last = this.startRefreshedAt.get(lc);
      if (last !== undefined && t - last >= 0 && t - last < REFRESH_RETRY_MS) return false;
      this.startRefreshedAt.set(lc, t);
      const cur = await current();
      const fresh = await chooseStarts({ sepolia: o.sepoliaCheckpoint, bnb: o.bnbStart, berachain: o.berachainStart, checkpointUrl: o.checkpointUrl, cometApis, after: cur, need: [lc], fetch: fetchImpl, nowSec });
      let start: unknown;
      if (lc === 'sepolia' && fresh.sepolia.slot > (cur.sepolia?.slot ?? -1)) start = fresh.sepolia;
      else if (lc === 'bnb' && fresh.bnb.number > (cur.bnb?.number ?? -1)) start = { number: fresh.bnb.number, hash: fresh.bnb.hash };
      else if (lc === 'berachain' && fresh.berachain.height > (cur.berachain?.height ?? -1)) start = { height: fresh.berachain.height, hash: fresh.berachain.hash };
      else return false;
      const r = await this.backend.anchorStart(lc, JSON.stringify(start));
      if (!r.ok) return false;
      this.newerStarts = { ...this.newerStarts, [lc]: fresh[lc] };
      return true;
    };
    const worker = o.worker ?? (!o.verifiers && (isNode() || typeof Worker !== 'undefined'));
    if (worker && o.verifiers) throw new Error('verifiers are injected into this thread: pass worker: false');
    const inline = () => new InlineBackend(o.verifiers ?? packageModules(), current);
    const spawn = isNode() ? spawnNodeWorker : async () => spawnWorker() as any;
    this.backend = worker ? new PooledBackend(spawn, current, o.workers ?? (isNode() ? 2 : 1), inline) : inline();
    const storage = o.storage === false ? null : (o.storage ?? defaultStorage());
    this.anchors = new Anchors({
      backend: this.backend,
      rpc: (chainId, method, params) => this.batcher.call(chainId === 1 ? this.lcUrl : chainId === this.chainId ? this.url : withChain(this.url, chainId)!, method, params),
      storage,
      checkpointRoot: async (lc) => {
        const c = await current();
        return lc === 'sepolia' ? c.sepolia!.root : lc === 'bnb' ? c.bnb!.hash : lc === 'berachain' ? c.berachain!.hash : c.root;
      },
      startHeight: async (lc) => (lc === 'berachain' ? (await current()).berachain?.height : undefined),
      refreshStart,
      minLevel: o.minLevel ?? 'signed',
      headMaxAgeMs: (c) => o.headMaxAgeMs ?? (L1_CHAINS.has(c) ? 12_000 : 2_000),
      maxHeadAgeSec: o.maxHeadAgeSec ?? 600,
      nowMs: this.now,
      waitingMs: o.waitMs?.anchor,
      anchorWaitMs: o.anchorWaitMs,
      ethereumHead: o.ethereumHead,
    });
  }

  async request(args: { method: string; params?: unknown }): Promise<unknown> {
    const method = args?.method;
    if (typeof method !== 'string') throw new WillowRpcError(-32600, 'a request names its method');
    const params = Array.isArray(args.params) ? args.params : [];
    const call = new Call(method, params, args.params);
    const checked = this.chainChecked();
    checked.catch(() => undefined);
    try {
      let value: unknown;
      try {
        value = await this.dispatch(call);
      } catch (e) {
        if (!(e instanceof Fallback)) throw e;
        value = e.value;
      }
      await checked;
      if (value === null && call.status === 'verified' && !call.block) call.status = 'absent';
      this.emit(call);
      return value;
    } catch (e) {
      if (e instanceof WillowVerificationError || e instanceof WillowUnverifiableError) {
        call.status = 'failed';
        call.flags.unshift({ kind: e.data.kind, detail: e.data.detail });
      } else if (call.status === 'verified' && !call.provenError) call.status = 'refused';
      this.emit(call);
      throw e;
    }
  }

  close(): void {
    this.backend.close();
  }

  private emit(call: Call): void {
    if (!this.o.onVerification) return;
    const e: VerificationEvent = { method: call.method, status: call.status, chainId: this.chainId, ms: Date.now() - call.started };
    if (call.block) e.block = call.block;
    if (call.level) e.level = call.level;
    if (call.flags.length) {
      e.kind = call.flags[0].kind;
      e.detail = call.flags[0].detail;
      e.flags = call.flags;
    }
    if (call.unproven.size) e.unproven = [...call.unproven].sort();
    try {
      this.o.onVerification(e);
    } catch {}
  }

  /** One eth_chainId at start: a wrong endpoint fails every request. */
  private chainChecked(): Promise<void> {
    if (!this.chainCheck) {
      const p = (async () => {
        const r = await this.batcher.call(this.url, 'eth_chainId', []);
        if (r.value.error) throw this.rpcError(r.value.error);
        if (toNumber(r.value.result) !== this.chainId) {
          throw new WillowVerificationError('wrong-chain', `the endpoint serves chain ${String(r.value.result)}, not ${this.chainId}`);
        }
      })();
      this.chainCheck = p;
      p.catch((e) => {
        if (!(e instanceof WillowVerificationError) && this.chainCheck === p) this.chainCheck = null;
      });
    }
    return this.chainCheck;
  }

  private dispatch(call: Call): Promise<unknown> {
    const p = call.params;
    switch (call.method) {
      case 'eth_chainId':
        call.status = 'local';
        return Promise.resolve(toQuantity(this.chainId));
      case 'net_version':
        call.status = 'local';
        return Promise.resolve(String(this.chainId));
      case 'net_listening':
        call.status = 'local';
        return Promise.resolve(true);
      case 'net_peerCount':
        call.status = 'local';
        return Promise.resolve('0x0');
      case 'web3_clientVersion':
        call.status = 'local';
        return Promise.resolve(`willow-rpc/${VERSION}`);
      case 'eth_syncing':
        call.status = 'local';
        return Promise.resolve(false);
      case 'eth_accounts':
        call.status = 'local';
        return Promise.resolve([]);
      case 'eth_blockNumber':
        return this.head(call).then((h) => toQuantity(h.number!));
      case 'eth_getBlockByNumber':
        return this.resolve(call, p[0]).then((at) => this.getBlock(call, at, p[1] === true));
      case 'eth_getBlockByHash':
        return this.getBlock(call, { hash: this.hashParam(p[0]) }, p[1] === true);
      case 'eth_getBlockTransactionCountByNumber':
        return this.resolve(call, p[0]).then((at) => this.txCount(call, at));
      case 'eth_getBlockTransactionCountByHash':
        return this.txCount(call, { hash: this.hashParam(p[0]) });
      case 'eth_getBalance':
      case 'eth_getTransactionCount':
      case 'eth_getCode':
      case 'eth_getStorageAt':
        return this.state(call);
      case 'eth_getProof':
        return this.getProof(call);
      case 'eth_call':
        return this.evm(call, 'call');
      case 'eth_estimateGas':
        return this.evm(call, 'estimate');
      case 'eth_gasPrice':
      case 'eth_maxPriorityFeePerGas':
      case 'eth_blobBaseFee':
        return this.fees(call);
      case 'eth_feeHistory':
        return this.feeHistory(call);
      case 'eth_sendRawTransaction':
        return this.send(call);
      case 'eth_getTransactionByHash':
        return this.item(call, 'transaction', this.hashParam(p[0]), true);
      case 'eth_getTransactionReceipt':
        return this.item(call, 'receipt', this.hashParam(p[0]), true);
      case 'eth_getTransactionByBlockHashAndIndex':
        return this.item(call, 'transaction', `${this.hashParam(p[0])}:${this.indexParam(p[1])}`, false);
      case 'eth_getTransactionByBlockNumberAndIndex':
        return this.resolve(call, p[0]).then((at) => this.item(call, 'transaction', `${this.target(at)}:${this.indexParam(p[1])}`, false, at));
      case 'eth_getBlockReceipts':
        return this.resolve(call, p[0]).then((at) => this.item(call, 'receipts', this.target(at), false, at));
      case 'eth_getLogs':
        return this.getLogs(call, p[0]);
      case 'willow_quoteLogsProof':
        return this.quote(call);
      case 'debug_traceTransaction':
      case 'trace_transaction':
      case 'trace_replayTransaction':
      case 'debug_traceBlockByNumber':
      case 'debug_traceBlockByHash':
      case 'trace_block':
      case 'trace_replayBlockTransactions':
        return this.trace(call);
      case 'trace_filter':
        return this.traceFilter(call);
      case 'debug_traceCall':
      case 'trace_call':
        return this.callTrace(call);
      case 'eth_newFilter':
      case 'eth_newBlockFilter':
      case 'eth_getFilterChanges':
      case 'eth_getFilterLogs':
      case 'eth_uninstallFilter':
        return this.filter(call);
      default:
        return this.forward(call);
    }
  }

  // ---------- errors and the unverifiable policy ----------

  private rpcError(e: { code?: unknown; message?: unknown; data?: unknown }): WillowRpcError {
    return new WillowRpcError(Number(e.code) || -32603, String(e.message ?? ''), e.data);
  }

  /** A value that can't be verified: throw, or (flag) return the server's standard response, marked. */
  private async policy(call: Call, kind: string, detail: string, fallback: () => Promise<unknown>): Promise<never> {
    if (!this.flagMode || !call.serverRequest()) throw new WillowUnverifiableError(kind, detail, call.method);
    const v = await fallback();
    call.flag(kind, detail);
    throw new Fallback(v);
  }

  /** The app's own request, sent as it is (for a log filter, its eth_getLogs). */
  private async standard(call: Call): Promise<unknown> {
    const req = call.serverRequest();
    if (!req) throw new WillowRpcError(-32603, `${call.method} has no server request`);
    const r = await this.batcher.call(this.url, req.method, req.params);
    if (r.value.error) throw this.rpcError(r.value.error);
    return r.value.result;
  }

  /** A method with no proof: its errors pass through; a value is unverifiable. */
  private async forward(call: Call): Promise<unknown> {
    const r = await this.batcher.call(this.url, call.method, call.raw === undefined ? [] : (call.raw as unknown[]));
    if (r.value.error) {
      call.status = 'refused';
      throw this.rpcError(r.value.error);
    }
    return this.policy(call, 'method', `${call.method} has no proof`, async () => r.value.result);
  }

  /** A proof method's refusal: not served for this key or path (-32601) is unverifiable; the rest pass through. */
  private async refused(call: Call, e: { code?: unknown; message?: unknown; data?: unknown }): Promise<never> {
    if (Number(e.code) === -32601) return this.policy(call, 'not-on-plan', String(e.message ?? ''), () => this.standard(call));
    call.status = 'refused';
    throw this.rpcError(e);
  }

  private async noVerifier(call: Call, e: unknown): Promise<never> {
    return this.policy(call, 'no-verifier', e instanceof Error ? e.message : String(e), () => this.standard(call));
  }

  /** A verifier's own failure to run: a missing module is unverifiable, anything else (a trap) fails closed. */
  private verifierCall<T>(call: Call, p: Promise<T>): Promise<T> {
    return p.catch((e) => {
      if (isOutcome(e)) throw e;
      if (isNoVerifier(e)) return this.noVerifier(call, e);
      throw new WillowVerificationError('internal', e instanceof Error ? e.message : String(e), call.method);
    });
  }

  // ---------- blocks and anchors ----------

  private hashParam(x: unknown): string {
    if (!isHash(x)) throw new WillowRpcError(-32602, `expected a 32-byte hash, not ${JSON.stringify(x)?.slice(0, 80)}`);
    return x.toLowerCase();
  }

  private indexParam(x: unknown): string {
    const n = toNumber(x);
    if (n === null) throw new WillowRpcError(-32602, `expected a transaction index, not ${JSON.stringify(x)?.slice(0, 80)}`);
    return toQuantity(n);
  }

  private target(at: Resolved): string {
    return at.hash ?? toQuantity(at.number!);
  }

  private blockParam(at: Resolved): unknown {
    return at.hash ? { blockHash: at.hash } : toQuantity(at.number!);
  }

  /** The chain's newest anchored block; under `flag`, the server's number when it can't be anchored. */
  private async head(call: Call): Promise<Resolved> {
    try {
      const h = await this.anchors.head(this.chainId, 'latest', call.method);
      call.anchored(h);
      return { number: h.number, hash: h.hash };
    } catch (e) {
      if (!(e instanceof WillowUnverifiableError) || !this.flagMode) throw e;
      const r = await this.batcher.call(this.url, 'eth_blockNumber', []);
      if (r.value.error) throw this.rpcError(r.value.error);
      const n = toNumber(r.value.result);
      if (n === null) throw new WillowRpcError(-32603, 'eth_blockNumber returned no number');
      call.flag(e.data.kind, e.data.detail);
      return { number: n };
    }
  }

  /** A block parameter → the block the proofs must name. */
  private async resolve(call: Call, b: unknown): Promise<Resolved> {
    if (isTag(b)) return this.head(call);
    if (b === 'earliest') return { number: 0 };
    if (b === 'finalized' || b === 'safe') {
      if (L1_CHAINS.has(this.chainId)) {
        if (b === 'safe') throw new WillowRpcError(-32000, 'not found in this store: the "safe" block tag');
        const f = await this.anchors.head(this.chainId, 'finalized', call.method);
        call.anchored(f);
        return { number: f.number, hash: f.hash };
      }
      // l2Tags "claims": the blocks of the chain's newest final and standing claims on Ethereum.
      const claims = this.o.l2Tags === 'claims';
      if (claims && CLAIM_CHAINS.has(this.chainId)) {
        const c = await this.anchors.head(this.chainId, b, call.method);
        call.anchored(c);
        return { number: c.number, hash: c.hash };
      }
      // An L2's tags: the block's contents verify, the tag's meaning does not.
      const why = claims ? ' (l2Tags "claims" covers OP Stack and Arbitrum chains)' : '';
      if (!this.flagMode) throw new WillowUnverifiableError('tag', `"${b}" on chain ${this.chainId} can't be verified${why}`, call.method);
      const r = await this.batcher.call(this.url, 'eth_getBlockByNumber', [b, false]);
      if (r.value.error) throw this.rpcError(r.value.error);
      const n = toNumber((r.value.result as { number?: unknown } | null)?.number);
      if (n === null) throw new WillowRpcError(-32000, `not found in this store: the "${b}" block tag`);
      call.flag('tag', `"${b}" resolved by the server to block ${n}`);
      return { number: n };
    }
    if (isHash(b)) return { hash: b.toLowerCase() };
    if (b && typeof b === 'object') {
      const o = b as { blockHash?: unknown; blockNumber?: unknown };
      if (o.blockHash !== undefined && o.blockNumber === undefined) return { hash: this.hashParam(o.blockHash) };
      if (o.blockNumber !== undefined && o.blockHash === undefined) return this.resolve(call, o.blockNumber);
    }
    const n = toNumber(b);
    if (n === null || typeof b !== 'string') throw new WillowRpcError(-32602, `bad block number ${JSON.stringify(b)?.slice(0, 80)}`);
    // A number already anchored goes out by its hash, so no other block can take its place.
    const hash = this.anchors.hashOf(this.chainId, n);
    return hash ? { number: n, hash } : { number: n };
  }

  /**
   * Anchors a verified block; under `flag`, a block that can't be anchored is marked and kept. An
   * anchor of the roots alone counts only for a proof that `needs` no more.
   */
  private async anchor(call: Call, number: number, hash: string, prefetched?: Promise<Reply>, needs: Needs = 'hash'): Promise<Anchored | null> {
    try {
      // Through the headers to the newest block, when that was asked for with the proof.
      await this.chaining.get(number);
      const a = await this.anchors.block(this.chainId, number, hash, prefetched, call.method);
      if (a.covers === 'roots' && needs === 'hash') {
        throw new WillowUnverifiableError('anchor-covers', `block ${number} of chain ${this.chainId} is anchored by its transactions and receipts roots, not its hash: ${call.method} needs more of its header`, call.method);
      }
      call.anchored(a);
      return a;
    } catch (e) {
      if (!(e instanceof WillowUnverifiableError) || !this.flagMode) throw e;
      call.flag(e.data.kind, e.data.detail);
      call.block ??= { number, hash };
      return null;
    }
  }

  /** The anchor of block `n` asked for with its proof, when it is neither the head nor anchored. */
  private prefetch(at: Resolved): Promise<Reply> | undefined {
    if (at.hash || at.number === undefined || this.anchors.known(this.chainId, at.number)) return undefined;
    if (this.viaHeaders(at.number)) return undefined;
    const p = this.anchors.blockBody(this.chainId, at.number);
    p.catch(() => undefined);
    return p;
  }

  /**
   * Block `n`, at most HEADER_HOPS below the newest anchored block, anchored through the headers
   * from it to the newest (one headers proof, verified, linked by parent hashes): no anchor of its
   * own. Resolves whether `n` is anchored now; a failure leaves it to its own anchor.
   */
  private viaHeaders(n: number): Promise<boolean> | undefined {
    if (!HEADER_CHAINS.has(this.chainId) || this.now() < this.noHeadersUntil) return undefined;
    const held = this.anchors.held(this.chainId);
    if (held && held.number - n > HEADER_HOPS) return undefined;
    let p = this.chaining.get(n);
    if (p) return p;
    p = (async () => {
      const head = await this.anchors.headAtLeast(this.chainId, n);
      if (head.number < n || head.number - n > HEADER_HOPS || head.covers === 'roots') return false;
      if (head.number === n) return true;
      const target = JSON.stringify([toQuantity(head.number - n + 1), toQuantity(head.number)]);
      const req = await this.backend.itemRequest(this.chainId, 'headers', target);
      if (!req.ok) return false;
      const reply = await this.batcher.call(this.url, req.method, req.params);
      if (reply.value.error) {
        this.noHeadersUntil = this.now() + 5 * 60_000;
        return false;
      }
      const v = await this.backend.itemVerify(this.chainId, 'headers', target, reply.text);
      if (!v.ok) return false;
      const hs = v.proven as { number: string; hash: string; parentHash: string }[];
      const last = hs[hs.length - 1];
      if (!Array.isArray(hs) || toNumber(hs[0]?.number) !== n || toNumber(last?.number) !== head.number || !sameHex(last.hash, head.hash)) return false;
      for (let i = hs.length - 1; i > 0; i--) this.anchors.parent({ ...head, number: head.number - (hs.length - 1 - i), hash: hs[i].hash.toLowerCase() }, hs[i].parentHash);
      return this.anchors.known(this.chainId, n);
    })().catch(() => false);
    this.chaining.set(n, p);
    // Kept a minute, so requests at the block meanwhile wait for the same headers; the timer never keeps Node running.
    const forget = () => (setTimeout(() => this.chaining.get(n) === p && this.chaining.delete(n), 60_000) as { unref?: () => void }).unref?.();
    p.then(forget, forget);
    return p;
  }

  /** A prefetched anchor of block `at`, for a proof that named block `number`: only the block it was asked for. */
  private prefetchedFor(at: Resolved, prefetched: Promise<Reply> | undefined, number: number): Promise<Reply> | undefined {
    return prefetched && at.number === number ? prefetched : undefined;
  }

  private async itemRequest(call: Call, kind: ItemKind, target: string): Promise<Requested> {
    const r = await this.verifierCall(call, this.backend.itemRequest(this.chainId, kind, target));
    if (r.ok) return r;
    if (r.kind === 'invalid-request') throw new WillowRpcError(-32602, r.message);
    throw new WillowVerificationError('internal', r.message, call.method);
  }

  private async verifyItem(call: Call, kind: ItemKind, target: string, reply: Reply, full = false) {
    const r = await this.verifierCall(call, this.backend.itemVerify(this.chainId, kind, target, reply.text, full));
    if (!r.ok) {
      if (r.kind === 'internal' || r.kind === 'invalid-request') throw new WillowVerificationError('internal', r.message, call.method);
      throw new WillowVerificationError(r.fault ?? (r.kind === 'malformed-input' ? 'malformed' : 'rejected'), r.message, call.method);
    }
    call.leaves(r.report.unproven);
    return r;
  }

  /** A proof by an items kind, requested, fetched and verified (not anchored); a refusal comes back as `error`. */
  private async fetchItem(call: Call, kind: ItemKind, target: string): Promise<{ error: NonNullable<Reply['value']['error']> } | { v: ItemVerified }> {
    const req = await this.itemRequest(call, kind, target);
    const reply = await this.batcher.call(this.url, req.method, req.params);
    if (reply.value.error) return { error: reply.value.error };
    return { v: await this.verifyItem(call, kind, target, reply) };
  }

  private async proveItem(call: Call, kind: ItemKind, target: string): Promise<ItemVerified> {
    const r = await this.fetchItem(call, kind, target);
    if ('error' in r) return this.refused(call, r.error);
    return r.v;
  }

  private async blockReply(call: Call, at: Resolved): Promise<Reply> {
    const req = await this.itemRequest(call, 'block', this.target(at));
    return this.batcher.call(this.url, req.method, req.params);
  }

  /**
   * Block `at`, verified and anchored (cached by hash), its parent's hash anchored with it.
   * `reply`: its proof, already asked for; `prefetch: false`: no anchor asked for ahead.
   */
  private async block(call: Call, at: Resolved, full: boolean, opts: { reply?: Promise<Reply>; prefetch?: boolean; needs?: Needs } = {}): Promise<BlockEntry | null> {
    let entry = at.hash ? this.blocks.get(at.hash) : undefined;
    if (!entry) {
      let prefetched: Promise<Reply> | undefined;
      let replied: Promise<Reply>;
      if (opts.reply) {
        prefetched = opts.prefetch === false ? undefined : this.prefetch(at);
        replied = opts.reply;
      } else {
        const req = await this.itemRequest(call, 'block', this.target(at));
        // The anchor and the proof asked for in one turn, so they share a batch however slow the
        // verifier was to write the request.
        prefetched = opts.prefetch === false ? undefined : this.prefetch(at);
        replied = this.batcher.call(this.url, req.method, req.params);
      }
      const reply = await replied;
      if (reply.value.error) return this.refused(call, reply.value.error);
      // A number past the server's newest block: `null`, as the standard method's (an absence).
      if (reply.value.result === null && !at.hash) {
        call.status = 'absent';
        return null;
      }
      const v = await this.verifyItem(call, 'block', this.target(at), reply, full);
      const b = v.report.block;
      entry = {
        text: reply.text,
        proven: v.proven as Record<string, unknown>,
        full: v.rendered?.proven,
        unproven: v.report.unproven ?? [],
        fullUnproven: v.rendered?.unproven,
        number: toNumber(b.number)!,
        hash: b.hash.toLowerCase(),
      };
      const a = await this.anchor(call, entry.number, entry.hash, prefetched, opts.needs);
      if (a) {
        this.anchors.parent(a, String(b.parentHash ?? entry.proven.parentHash ?? ''));
        this.blocks.set(entry.hash, entry, reply.text.length);
      }
    } else {
      const a = await this.anchor(call, entry.number, entry.hash, undefined, opts.needs);
      call.leaves(entry.unproven);
      if (a) this.anchors.parent(a, String(entry.proven.parentHash ?? ''));
    }
    if (full && entry.full === undefined) {
      const v = await this.verifyItem(call, 'block', entry.hash, { text: entry.text, value: {} }, true);
      entry.full = v.rendered?.proven;
      entry.fullUnproven = v.rendered?.unproven;
    }
    if (full) call.leaves(entry.fullUnproven);
    return entry;
  }

  private async getBlock(call: Call, at: Resolved, full: boolean): Promise<unknown> {
    const e = await this.block(call, at, full);
    if (!e) return null;
    // A copy: what the app does with it can't change the verified block kept here.
    return structuredClone(full ? e.full : e.proven);
  }

  private async txCount(call: Call, at: Resolved): Promise<string | null> {
    // The count is the transactions root's: an anchor of the roots covers it.
    const e = await this.block(call, at, false, { needs: 'roots' });
    if (!e) return null;
    const txs = e.proven.transactions;
    if (!Array.isArray(txs)) throw new WillowVerificationError('malformed', 'the proven block has no transaction list', call.method);
    return toQuantity(txs.length);
  }

  // ---------- state ----------

  /** Reads of one account at one block within a tick become one willow_getStateProof. */
  private stateRead(call: Call, address: string, at: Resolved, key?: string, code = false): Promise<StateRead> {
    const k = `${address.toLowerCase()}@${at.hash ?? `n${at.number}`}`;
    let g = this.stateQueue.get(k);
    if (!g) {
      g = { address, at, keys: new Map(), code: false, method: call.method, waiters: [] };
      this.stateQueue.set(k, g);
      setTimeout(() => this.flushState(k), 0);
    }
    if (key !== undefined) {
      const norm = slotKey(key);
      if (!g.keys.has(norm)) g.keys.set(norm, key);
    }
    g.code ||= code;
    const group = g;
    return new Promise((resolve, reject) => group.waiters.push({ resolve, reject }));
  }

  private flushState(k: string): void {
    const g = this.stateQueue.get(k);
    if (!g) return;
    this.stateQueue.delete(k);
    const keys = [...g.keys.values()];
    this.proveState(g.method, g.address, g.at, keys, g.code).then(
      (r) => g.waiters.forEach((w) => w.resolve(r)),
      (e) => g.waiters.forEach((w) => w.reject(e)),
    );
  }

  private async proveState(method: string, address: string, at: Resolved, keys: string[], code: boolean): Promise<StateRead> {
    const target = JSON.stringify([address, keys, this.blockParam(at), { code }]);
    const req = await this.backend.stateRequest(this.chainId, 'state', target);
    if (!req.ok) {
      if (req.kind === 'invalid-request') throw new WillowRpcError(-32602, req.message);
      throw new WillowVerificationError(req.kind, req.message, method);
    }
    const reply = await this.batcher.call(this.url, req.method, req.params);
    if (reply.value.error) return { error: reply.value.error };
    const v = await this.backend.stateVerify(this.chainId, 'state', target, reply.text);
    if (!v.ok) throw new WillowVerificationError(v.kind === 'invalid-request' ? 'internal' : v.kind, v.message, method);
    const proven = v.proven as StateProven;
    if (proven.eth_getCode !== null && proven.eth_getCode !== undefined) {
      const h = proven.eth_getProof.codeHash.toLowerCase();
      this.codes.set(h, proven.eth_getCode, proven.eth_getCode.length);
      this.codeOf.set(address.toLowerCase(), h);
    }
    return { proven, v, keys: keys.map(slotKey) };
  }

  /** A state read's outcome for one app request: refused, or verified and anchored. */
  private async stateOf(call: Call, read: Promise<StateRead>, at?: Resolved, prefetched?: Promise<Reply>): Promise<{ proven: StateProven; keys: string[] }> {
    // A merged proof's failure is each request's, by its own method.
    const r = await this.verifierCall(call, read).catch((e) => {
      throw e instanceof WillowVerificationError && e.data.method !== call.method ? new WillowVerificationError(e.data.kind, e.data.detail, call.method) : e;
    });
    if ('error' in r) return this.refused(call, r.error);
    const n = toNumber(r.v.report.block.number)!;
    await this.anchor(call, n, r.v.report.block.hash, at ? this.prefetchedFor(at, prefetched, n) : undefined);
    return { proven: r.proven, keys: r.keys };
  }

  private async state(call: Call): Promise<unknown> {
    const [address, a1, a2] = call.params;
    if (!isAddress(address)) throw new WillowRpcError(-32602, `expected an address, not ${JSON.stringify(address)?.slice(0, 80)}`);
    const blockArg = call.method === 'eth_getStorageAt' ? a2 : a1;
    let slot: string | undefined;
    if (call.method === 'eth_getStorageAt') {
      try {
        slot = slotKey(a1 as string);
      } catch {
        throw new WillowRpcError(-32602, `bad storage slot ${JSON.stringify(a1)?.slice(0, 80)}`);
      }
    }
    const at = await this.resolve(call, blockArg);
    // The block's anchor asked for with the proof, not after it.
    const pre = this.prefetch(at);
    switch (call.method) {
      case 'eth_getBalance':
        return (await this.stateOf(call, this.stateRead(call, address, at), at, pre)).proven.eth_getBalance;
      case 'eth_getTransactionCount': {
        const nonce = (await this.stateOf(call, this.stateRead(call, address, at), at, pre)).proven.eth_getTransactionCount;
        if (blockArg !== 'pending') return nonce;
        // The pending nonce is never the server's: the proven one, or past this client's own sends.
        const own = this.sent.get(address.toLowerCase());
        return own !== undefined && own + 1n > BigInt(nonce) ? toQuantity(own + 1n) : nonce;
      }
      case 'eth_getCode': {
        const hash = this.codeOf.get(address.toLowerCase());
        const cached = hash ? this.codes.get(hash) : undefined;
        const { proven: p } = await this.stateOf(call, this.stateRead(call, address, at, undefined, cached === undefined), at, pre);
        const codeHash = p.eth_getProof.codeHash.toLowerCase();
        if (codeHash === EMPTY_CODE_HASH) return '0x';
        if (p.eth_getCode) return p.eth_getCode;
        // Code by code hash, verified against it when it was sent.
        const kept = this.codes.get(codeHash);
        if (kept !== undefined && keccakHex(hexToBytes(kept)) === codeHash) return kept;
        const again = (await this.stateOf(call, this.stateRead(call, address, at, undefined, true))).proven;
        if (!again.eth_getCode) throw new WillowVerificationError('code', `the code of ${address} was asked for and not proven`, call.method);
        return again.eth_getCode;
      }
      default: {
        const { proven, keys } = await this.stateOf(call, this.stateRead(call, address, at, a1 as string), at, pre);
        const i = keys.indexOf(slot!);
        const value = proven.eth_getStorageAt[i];
        if (i < 0 || typeof value !== 'string') throw new WillowVerificationError('slot', `slot ${String(a1)} is not in the proof`, call.method);
        return value;
      }
    }
  }

  private async getProof(call: Call): Promise<unknown> {
    const [address, keys, b] = call.params;
    if (!isAddress(address) || !Array.isArray(keys) || !keys.every((k) => typeof k === 'string' && /^0x[0-9a-fA-F]{0,64}$/.test(k))) {
      throw new WillowRpcError(-32602, 'expected an address and a list of storage keys');
    }
    const at = await this.resolve(call, b);
    const pre = this.prefetch(at);
    return structuredClone((await this.stateOf(call, this.proveState(call.method, address, at, keys as string[], false), at, pre)).proven.eth_getProof);
  }

  // ---------- calls and estimates ----------

  private async evm(call: Call, kind: StateKind): Promise<unknown> {
    const [tx, b, ...rest] = call.params;
    if (!tx || typeof tx !== 'object' || Array.isArray(tx)) throw new WillowRpcError(-32602, 'expected a call object');
    const at = await this.resolve(call, b);
    const pre = this.prefetch(at);
    // The caller's state and block overrides go with the proof request and are laid over its
    // witness here: they are the caller's own, never proven. The verifier refuses a chain, a call or
    // overrides it doesn't run (`unsupported`): those are the server's response, by the rules for
    // methods without a proof.
    while (rest.length && emptyObject(rest[rest.length - 1])) rest.pop();
    const target = JSON.stringify([tx, this.blockParam(at), ...rest.map((o) => o ?? null)]);
    const run = async () => {
      const req = await this.verifierCall(call, this.backend.stateRequest(this.chainId, kind, target));
      if (!req.ok) {
        if (req.kind === 'unsupported') return { forward: true as const };
        if (req.kind === 'invalid-request') throw new WillowRpcError(-32602, req.message);
        throw new WillowVerificationError(req.kind, req.message, call.method);
      }
      const reply = await this.batcher.call(this.url, req.method, req.params);
      if (reply.value.error) return { error: reply.value.error };
      const v = await this.verifierCall(call, this.backend.stateVerify(this.chainId, kind, target, reply.text));
      if (!v.ok) throw new WillowVerificationError(v.kind === 'invalid-request' ? 'internal' : v.kind, v.message, call.method);
      return { v };
    };
    const r = await (at.hash ? this.once(`${kind}:${at.hash}:${target}`, run) : run());
    if ('forward' in r) return this.forward(call);
    if ('error' in r) return this.refused(call, r.error!);
    const n = toNumber(r.v.report.block.number)!;
    await this.anchor(call, n, r.v.report.block.hash, this.prefetchedFor(at, pre, n));
    const out = r.v.proven as CallProven;
    if ('result' in out) return out.result;
    // A revert, halt or failed search, verified: the error the standard method sends.
    call.provenError = true;
    throw new WillowRpcError(out.error.code, out.error.message, out.error.data);
  }

  /** `run` once per key, for results fixed by a block hash; a failure or a refusal (`error`) is not kept. */
  private once<T extends object>(key: string, run: () => Promise<T>): Promise<T> {
    if (this.results.has(key)) return Promise.resolve(this.results.get(key) as T);
    const going = this.memo.get(key);
    if (going) return going as Promise<T>;
    const p = run().then((v) => {
      if (!('error' in v)) this.results.set(key, v, 1024);
      return v;
    });
    this.memo.set(key, p);
    const clear = () => this.memo.delete(key);
    p.then(clear, clear);
    return p;
  }

  // ---------- traces (willow_getTraceProof) ----------

  /**
   * A trace method's response, from the client's own run of the block (trace-verify): the block a
   * block trace names goes out by the hash the client resolved it to; the block a transaction's
   * trace is in is the one the proof names, anchored. A tracer or chain a proof does not cover is
   * the server's response, by the rules for methods without a proof.
   */
  private async trace(call: Call): Promise<unknown> {
    const v = await this.provenTrace(call, call.method, call.params);
    if (v === null) return this.forward(call);
    await this.anchor(call, toNumber(v.report.block.number)!, v.report.block.hash);
    return (v.proven as TraceProven).result;
  }

  /**
   * A call's trace (`debug_traceCall`, `trace_call`), from the client's own run of the call over
   * the state the proof proves at the block the client resolved (a call proof's witness, the
   * caller's overrides laid over it here and never sent): the call runs as `eth_call` runs it,
   * traced. Calls' traces are proven on Ethereum; elsewhere, and for what a proof does not cover,
   * the server's response by the rules for methods without a proof.
   */
  private async callTrace(call: Call): Promise<unknown> {
    if (!CALL_TRACED.has(this.chainId)) return this.forward(call);
    const p = [...call.params];
    if (!p[0] || typeof p[0] !== 'object' || Array.isArray(p[0])) throw new WillowRpcError(-32602, 'expected a call object');
    const i = call.method === 'debug_traceCall' ? 1 : 2;
    const at = await this.resolve(call, p[i]);
    for (let k = p.length; k < i; k++) p[k] = null;
    p[i] = this.blockParam(at);
    const v = await this.provenTrace(call, call.method, p, at);
    if (v === null) return this.forward(call);
    await this.anchor(call, toNumber(v.report.block.number)!, v.report.block.hash);
    return (v.proven as TraceProven).result;
  }

  /** `method(params)`'s trace proof, verified (not anchored); `null` when no proof covers it. */
  private async provenTrace(call: Call, method: string, params: unknown[], resolved?: Resolved): Promise<StateVerified | null> {
    if (!TRACED.has(this.chainId)) return null;
    const p = [...params];
    let at: Resolved | undefined = resolved;
    if (BLOCK_TRACES.has(method)) {
      at = method === 'debug_traceBlockByHash' ? { hash: this.hashParam(p[0]) } : await this.resolve(call, p[0]);
      p[0] = method === 'debug_traceBlockByHash' ? at.hash : this.blockParam(at);
    } else if (TX_TRACES.has(method)) {
      p[0] = this.hashParam(p[0]);
    }
    const target = JSON.stringify([method, p]);
    const run = async () => {
      const req = await this.verifierCall(call, this.backend.stateRequest(this.chainId, 'trace', target));
      if (!req.ok) {
        if (req.kind === 'unsupported') return { forward: true as const };
        if (req.kind === 'invalid-request') throw new WillowRpcError(-32602, req.message);
        throw new WillowVerificationError(req.kind, req.message, call.method);
      }
      const reply = await this.batcher.call(this.url, req.method, req.params);
      if (reply.value.error) return { error: reply.value.error };
      const v = await this.verifierCall(call, this.backend.stateVerify(this.chainId, 'trace', target, reply.text));
      if (!v.ok) throw new WillowVerificationError(v.kind === 'invalid-request' ? 'internal' : v.kind, v.message, call.method);
      return { v };
    };
    const r = await (at?.hash ? this.once(`trace:${target}`, run) : run());
    if ('forward' in r) return null;
    if ('error' in r) return this.refused(call, r.error!);
    return r.v;
  }

  /**
   * `trace_filter`, from each block's `trace_block` proof (one batch), filtered here as the server
   * filters (alloy's `TraceFilterMatcher`); the blocks linked by their proven parent hashes, so
   * anchoring the newest anchors them all.
   */
  private async traceFilter(call: Call): Promise<unknown> {
    if (!TRACED.has(this.chainId)) return this.forward(call);
    const f = call.params[0];
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new WillowRpcError(-32602, 'expected a trace filter object');
    const filter = f as Record<string, unknown>;
    const from = await this.resolve(call, filter.fromBlock ?? 'earliest');
    const to = await this.resolve(call, filter.toBlock ?? 'latest');
    if (from.number === undefined || to.number === undefined) throw new WillowRpcError(-32602, 'fromBlock and toBlock are numbers or tags');
    if (from.number > to.number) throw new WillowRpcError(-32602, 'invalid parameters: fromBlock cannot be greater than toBlock');
    if (to.number - from.number >= TRACE_FILTER_BLOCKS) {
      throw new WillowRpcError(-32602, `Block range too large; currently limited to ${TRACE_FILTER_BLOCKS} blocks`);
    }
    const blocks: Resolved[] = [];
    for (let n = from.number; n <= to.number; n++) blocks.push(n === to.number && to.hash ? to : n === from.number && from.hash ? from : { number: n });
    const top = blocks.length - 1;
    const prefetched = this.prefetch(blocks[top]);
    const verified = await Promise.all(blocks.map((at) => this.provenTrace(call, 'trace_block', [at.hash ? at.hash : toQuantity(at.number!)])));
    if (verified.some((v) => v === null)) return this.forward(call);
    const named = verified.map((v) => ({ number: toNumber(v!.report.block.number)!, hash: v!.report.block.hash.toLowerCase(), parentHash: v!.report.block.parentHash }));
    const linked = named.every((b, i) => i === top || (named[i + 1].number === b.number + 1 && typeof named[i + 1].parentHash === 'string' && named[i + 1].parentHash!.toLowerCase() === b.hash));
    if (linked) {
      const a = await this.anchor(call, named[top].number, named[top].hash, prefetched);
      for (let i = top; a && i > 0; i--) this.anchors.parent({ ...a, number: named[i].number, hash: named[i].hash }, named[i].parentHash!);
    } else {
      await Promise.all(named.map((b, i) => this.anchor(call, b.number, b.hash, i === top ? prefetched : this.prefetch({ number: b.number }))));
    }
    return traceFiltered(filter, verified.map((v) => (v!.proven as TraceProven).result));
  }

  // ---------- fees ----------

  private async fees(call: Call): Promise<unknown> {
    const at = await this.head(call);
    const target = this.target(at);
    // eth_gasPrice and eth_maxPriorityFeePerGas at one head share one proof; each call handles a refusal itself.
    const proof = () => (this.chainId === 1 && at.hash && at.number !== undefined ? this.composedFees(call, at) : this.fetchItem(call, 'fees', target));
    const r = await (at.hash ? this.once(`fees:${at.hash}`, proof) : proof());
    if ('error' in r) return this.refused(call, r.error);
    const v = r.v;
    call.leaves(v.report.unproven);
    await this.anchor(call, toNumber(v.report.block.number)!, v.report.block.hash);
    const f = v.proven as FeesProven;
    if (f.formula !== 'willow-fee-v1') throw new WillowVerificationError('unknown-formula', `formula ${String(f.formula)}`, call.method);
    if (call.method === 'eth_gasPrice') return f.eth_gasPrice;
    if (call.method === 'eth_maxPriorityFeePerGas') return f.eth_maxPriorityFeePerGas;
    if (f.eth_blobBaseFee === null || f.eth_blobBaseFee === undefined) {
      throw new WillowRpcError(-32601, `the method eth_blobBaseFee is not available on chain ${this.chainId}: its blocks carry no blob gas`);
    }
    return f.eth_blobBaseFee;
  }

  /**
   * Ethereum's fee proof at head `at` (its block and the three before it, in full), put together
   * here from the blocks' own proofs: each block is fetched once, so a new head costs one block, not
   * four. The verifier checks it as the server's; where that fails (a block kept from before a
   * reorg), the server's fee proof.
   */
  private async composedFees(call: Call, at: Resolved): Promise<Awaited<ReturnType<Client['fetchItem']>>> {
    const n = at.number!;
    const want = [n - 3, n - 2, n - 1, n];
    const got = await Promise.all(want.map((k) => this.feeBody(call, k === n ? at.hash : this.feeByNumber.get(String(k)), k)));
    const bodies = got.filter((b): b is { header: string; blockHash: string } => b !== null);
    if (bodies.length !== want.length) return this.fetchItem(call, 'fees', this.target(at));
    const result = { chainId: '0x1', formula: 'willow-fee-v1', blockNumber: toQuantity(n), blockHash: at.hash, headers: bodies.map((b) => b.header), bodies };
    try {
      return { v: await this.verifyItem(call, 'fees', this.target(at), { text: JSON.stringify({ jsonrpc: '2.0', id: 1, result }), value: {} }) };
    } catch (e) {
      if (!(e instanceof WillowVerificationError)) throw e;
      for (const k of want.slice(0, 3)) this.feeByNumber.delete(String(k));
      return this.fetchItem(call, 'fees', this.target(at));
    }
  }

  /** Block `number`'s proof (`willow_getBlockProof`), by its hash when known, kept for the next heads' fee proofs; null on a refusal. */
  private async feeBody(call: Call, hash: string | undefined, number: number): Promise<{ header: string; blockHash: string } | null> {
    const kept = hash ? (this.feeBlocks.get(hash) ?? this.blockProofOf(hash)) : undefined;
    if (kept) return kept;
    const req = await this.itemRequest(call, 'block', hash ?? toQuantity(number));
    const reply = await this.batcher.call(this.url, req.method, req.params);
    const b = reply.value.result as { header?: unknown; blockHash?: unknown } | null;
    if (reply.value.error || !b || typeof b.header !== 'string' || typeof b.blockHash !== 'string') return null;
    const h = b.blockHash.toLowerCase();
    this.feeBlocks.set(h, b as { header: string; blockHash: string }, reply.text.length);
    this.feeByNumber.set(String(number), h);
    return b as { header: string; blockHash: string };
  }

  /** A block proof already verified for another request (eth_getBlockByNumber), by hash. */
  private blockProofOf(hash: string): { header: string; blockHash: string } | undefined {
    const e = this.blocks.get(hash);
    if (!e) return undefined;
    try {
      const b = (JSON.parse(e.text) as { result?: { header?: unknown; blockHash?: unknown } }).result;
      return b && typeof b.header === 'string' && typeof b.blockHash === 'string' ? (b as { header: string; blockHash: string }) : undefined;
    } catch {
      return undefined;
    }
  }

  private async feeHistory(call: Call): Promise<unknown> {
    const [countArg, newestArg, pctArg] = call.params;
    const count0 = toNumber(countArg);
    if (count0 === null) throw new WillowRpcError(-32602, 'bad blockCount');
    const percentiles = pctArg === undefined || pctArg === null ? [] : pctArg;
    if (!Array.isArray(percentiles) || !percentiles.every((x) => typeof x === 'number')) throw new WillowRpcError(-32602, 'bad rewardPercentiles');
    if (count0 === 0) {
      call.status = 'local';
      return { oldestBlock: '0x0', baseFeePerGas: [], gasUsedRatio: [] };
    }
    const at = await this.resolve(call, newestArg);
    if (at.number === undefined) throw new WillowRpcError(-32602, 'eth_feeHistory names its newest block by number or tag');
    const newest = at.number;
    const count = Math.min(count0, FEE_HISTORY_MAX, newest + 1);
    // Nitro's rewards are zeros with no bodies, so only the other chains' proofs stop at 16 blocks.
    const step = percentiles.length && !NITRO.has(this.chainId) ? FEE_HISTORY_WITH_REWARDS : count;
    const chunks: { newest: number; count: number }[] = [];
    for (let n = newest, left = count; left > 0; n -= step, left -= step) chunks.push({ newest: n, count: Math.min(step, left) });
    const parts = await Promise.all(
      chunks.map(async (c) => {
        const target = JSON.stringify([toQuantity(c.count), toQuantity(c.newest), percentiles]);
        const pre = this.prefetch({ number: c.newest });
        const v = await this.proveItem(call, 'feeHistory', target);
        const n = toNumber(v.report.block.number)!;
        await this.anchor(call, n, v.report.block.hash, n === c.newest ? pre : undefined);
        const h = v.proven as FeeHistoryProven;
        if (toNumber(h.oldestBlock) !== c.newest - c.count + 1 || toNumber(v.report.block.number) !== c.newest) {
          throw new WillowVerificationError('wrong-range', `a fee-history proof for blocks ${c.newest - c.count + 1}-${c.newest} covers ${h.oldestBlock}-${v.report.block.number}`, call.method);
        }
        return h;
      }),
    );
    // Oldest first; each part's last base fee is the next part's first.
    parts.reverse();
    const out: Record<string, unknown> = { oldestBlock: parts[0].oldestBlock };
    const join = <T>(f: (p: FeeHistoryProven) => T[] | undefined, nextOne: boolean): T[] | undefined => {
      if (parts.some((p) => f(p) === undefined)) return undefined;
      return parts.flatMap((p, i) => (nextOne && i < parts.length - 1 ? f(p)!.slice(0, -1) : f(p)!));
    };
    const reward = join((p) => p.reward, false);
    if (reward) out.reward = reward;
    out.baseFeePerGas = join((p) => p.baseFeePerGas, true);
    out.gasUsedRatio = join((p) => p.gasUsedRatio, false);
    const blobFee = join((p) => p.baseFeePerBlobGas, true);
    if (blobFee) out.baseFeePerBlobGas = blobFee;
    const blobRatio = join((p) => p.blobGasUsedRatio, false);
    if (blobRatio) out.blobGasUsedRatio = blobRatio;
    return out;
  }

  // ---------- transactions ----------

  private async send(call: Call): Promise<string> {
    const raw = call.params[0];
    let bytes: Uint8Array;
    try {
      bytes = hexToBytes(raw as string);
    } catch {
      throw new WillowRpcError(-32602, "expected a signed transaction's bytes");
    }
    let hash: string;
    let sender: { from: string | null; nonce: bigint; chainId: bigint | null } | null = null;
    try {
      const t = decodeSent(bytes);
      hash = t.hash;
      sender = t;
    } catch {
      // A type this client does not decode: its hash is still that of its bytes (the server's sent_hash).
      if (bytes[0] === 3) throw new WillowRpcError(-32602, 'a blob transaction this client cannot decode');
      hash = keccakHex(bytes);
    }
    const r = await this.batcher.call(this.url, 'eth_sendRawTransaction', [raw]);
    if (r.value.error) {
      // Broadcast can't be proven; the provider's error passes through, marked.
      call.flag('provider-error', String(r.value.error.message ?? ''));
      throw this.rpcError(r.value.error);
    }
    if (!sameHex(r.value.result, hash)) throw new WillowVerificationError('tx-hash', `the server says ${String(r.value.result)}, the bytes hash to ${hash}`, call.method);
    if (sender?.from && (sender.chainId === null || sender.chainId === BigInt(this.chainId))) {
      const k = sender.from.toLowerCase();
      const had = this.sent.get(k);
      if (had === undefined || sender.nonce > had) this.sent.set(k, sender.nonce);
    }
    call.status = 'local';
    return hash;
  }

  private async item(call: Call, kind: ItemKind, target: string, nullWhenMissing: boolean, at?: Resolved): Promise<unknown> {
    const pre = at ? this.prefetch(at) : undefined;
    let req: Requested;
    try {
      req = await this.itemRequest(call, kind, target);
    } catch (e) {
      // A verifier build without the client's own kinds: the standard one.
      if (kind !== 'receipts' || !(e instanceof WillowVerificationError) || e.data.kind !== 'internal') throw e;
      kind = 'blockReceipts';
      req = await this.itemRequest(call, kind, target);
    }
    const reply = await this.batcher.call(this.url, req.method, req.params);
    const e = reply.value.error;
    if (e) {
      // An unknown transaction is an absence, as the standard methods return null for it.
      if (nullWhenMissing && Number(e.code) === -32000 && String(e.message ?? '').startsWith(NOT_FOUND_TX)) {
        call.status = 'absent';
        return null;
      }
      return this.refused(call, e);
    }
    if (reply.value.result === null) {
      call.status = 'absent';
      return null;
    }
    const v = await this.verifyItem(call, kind, target, reply);
    // Transactions and receipts are the roots': an anchor of the roots covers all but the block hash.
    const n = toNumber(v.report.block.number)!;
    const a = await this.anchor(call, n, v.report.block.hash, at ? this.prefetchedFor(at, pre, n) : undefined, 'roots');
    if (a?.covers !== 'roots') return v.proven;
    call.leaves(BLOCK_HASH_LEAVES[kind]);
    return withoutBlockHash(v.proven);
  }

  // ---------- logs ----------

  private async getLogs(call: Call, f: unknown): Promise<unknown[]> {
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new WillowRpcError(-32602, 'expected a filter object');
    const filter = f as Record<string, unknown>;
    if (filter.blockHash !== undefined) {
      if (filter.fromBlock !== undefined || filter.toBlock !== undefined) throw new WillowRpcError(-32602, 'blockHash cannot be combined with fromBlock/toBlock');
      return this.logsByReceipts(call, filter, [{ hash: this.hashParam(filter.blockHash) }]);
    }
    const from = await this.resolve(call, filter.fromBlock ?? 'latest');
    const to = await this.resolve(call, filter.toBlock ?? 'latest');
    if (from.number === undefined || to.number === undefined) throw new WillowRpcError(-32602, 'fromBlock and toBlock are numbers or tags');
    return this.logsRange(call, filter, from, to);
  }

  private async logsRange(call: Call, filter: Record<string, unknown>, from: Resolved, to: Resolved): Promise<unknown[]> {
    if (from.number! > to.number!) throw new WillowRpcError(-32000, 'invalid block range params');
    const count = to.number! - from.number! + 1;
    if (count <= LOGS_BY_RECEIPTS) {
      const blocks: Resolved[] = [];
      for (let n = from.number!; n <= to.number!; n++) blocks.push(n === to.number && to.hash ? to : n === from.number && from.hash ? from : { number: n });
      return this.logsByReceipts(call, filter, blocks);
    }
    if (this.o.longLogRanges !== 'proven') return this.unprovenLogs(call, filter, from.number!, to.number!);
    return this.logsByProof(call, filter, from.number!, to.number!);
  }

  /** A range over 8 blocks under `longLogRanges: "unproven"`: the server's eth_getLogs over the same blocks, marked. */
  private async unprovenLogs(call: Call, filter: Record<string, unknown>, from: number, to: number): Promise<unknown[]> {
    const f: Record<string, unknown> = { fromBlock: toQuantity(from), toBlock: toQuantity(to), ...Client.logFilter(filter) };
    const r = await this.batcher.call(this.url, 'eth_getLogs', [f]);
    if (r.value.error) {
      call.status = 'refused';
      throw this.rpcError(r.value.error);
    }
    if (!Array.isArray(r.value.result)) throw new WillowRpcError(-32603, 'eth_getLogs returned no list');
    call.flag('logs-range', `${to - from + 1} blocks, over ${LOGS_BY_RECEIPTS}: the server's logs, unproven (longLogRanges: "proven" waits for Willow's log proof)`);
    return r.value.result;
  }

  /** A filter's address and topics alone, as the proofs are read with them. */
  private static logFilter(filter: Record<string, unknown>): Record<string, unknown> {
    const f: Record<string, unknown> = {};
    if (filter.address !== undefined && filter.address !== null) f.address = filter.address;
    if (filter.topics !== undefined && filter.topics !== null) f.topics = filter.topics;
    return f;
  }

  /**
   * Block `target`'s logs `f` matches, from its block-receipts proof read for its logs alone (no
   * transaction decoded); a verifier build without that kind reads the receipts.
   */
  private async blockLogs(call: Call, target: string, f: Record<string, unknown>): Promise<{ logs: unknown[]; v: ItemVerified }> {
    if (!this.oldLogKinds) {
      const t = JSON.stringify([target, f]);
      try {
        const v = await this.proveItem(call, 'blockLogs', t);
        if (!Array.isArray(v.proven)) throw new WillowVerificationError('malformed', 'the proven logs are not a list', call.method);
        return { logs: (v.proven as unknown[]).filter((l) => matches(l, f)), v };
      } catch (e) {
        if (!(e instanceof WillowVerificationError) || e.data.kind !== 'internal') throw e;
        this.oldLogKinds = true;
      }
    }
    const v = await this.proveItem(call, 'blockReceipts', target);
    if (!Array.isArray(v.proven)) throw new WillowVerificationError('malformed', 'the proven receipts are not a list', call.method);
    return { logs: (v.proven as { logs?: unknown[] }[]).flatMap((r) => r?.logs ?? []).filter((l) => matches(l, f)), v };
  }

  /**
   * Logs of consecutive blocks from their block-receipts proofs, asked for at once. When each
   * block's proven parent hash is the block below it, anchoring the newest anchors them all;
   * otherwise (a verifier without `parentHash`) each is anchored, at once. Two blocks or more go
   * by their headers first (`logsByBlooms`) where those are served.
   */
  private async logsByReceipts(call: Call, filter: Record<string, unknown>, blocks: Resolved[]): Promise<unknown[]> {
    const f = Client.logFilter(filter);
    if (blocks.length >= 2 && blocks.every((b) => b.number !== undefined)) {
      const byBlooms = await this.logsByBlooms(call, f, blocks);
      if (byBlooms) return byBlooms;
    }
    const top = blocks.length - 1;
    const prefetched = this.prefetch(blocks[top]);
    const results = await Promise.all(blocks.map((at) => this.blockLogs(call, this.target(at), f)));
    const verified = results.map((r) => r.v);
    const named = verified.map((v) => ({ number: toNumber(v.report.block.number)!, hash: v.report.block.hash.toLowerCase(), parentHash: v.report.block.parentHash }));
    const linked = named.every((b, i) => i === top || (named[i + 1].number === b.number + 1 && typeof named[i + 1].parentHash === 'string' && named[i + 1].parentHash!.toLowerCase() === b.hash));
    const each = () => Promise.all(named.map((b, i) => this.anchor(call, b.number, b.hash, i === top ? prefetched : this.prefetch({ number: b.number }), 'roots')));
    let anchored: (Anchored | null)[];
    if (linked) {
      const a = await this.anchor(call, named[top].number, named[top].hash, prefetched, 'roots');
      // Roots alone prove no parent: each block is anchored by its own checkpoint.
      if (a?.covers === 'roots') anchored = await each();
      else {
        for (let i = top; a && i > 0; i--) this.anchors.parent({ ...a, number: named[i].number, hash: named[i].hash }, named[i].parentHash!);
        anchored = [a];
      }
    } else {
      anchored = await each();
    }
    const logs = results.flatMap((r) => r.logs);
    if (!anchored.some((a) => a?.covers === 'roots')) return logs;
    call.leaves(['[].blockHash']);
    return logs.map(withoutBlockHash);
  }

  /**
   * Logs of consecutive blocks by their headers first: one proof of the linked headers (the
   * fee-history proof without rewards), the newest anchored and so all of them, then the receipts
   * of only the blocks whose `logsBloom` may hold a match; a block the bloom rules out holds none.
   * `null` where the headers are not served (a chain without fee rules, a key without them), or
   * anchored by their roots alone: the receipts of every block then.
   */
  private async logsByBlooms(call: Call, f: Record<string, unknown>, blocks: Resolved[]): Promise<unknown[] | null> {
    if (this.now() < this.noHeadersUntil) return null;
    const top = blocks[blocks.length - 1];
    const prefetched = this.prefetch(top);
    let r: Awaited<ReturnType<Client['fetchItem']>>;
    try {
      r = await this.fetchItem(call, 'headers', JSON.stringify([toQuantity(blocks.length), toQuantity(top.number!)]));
    } catch (e) {
      if (!(e instanceof WillowVerificationError) || e.data.kind !== 'internal') throw e;
      this.noHeadersUntil = Infinity;
      return null;
    }
    // Not served on this route or plan: the receipts of every block, for a while.
    if ('error' in r) {
      this.noHeadersUntil = this.now() + 5 * 60_000;
      return null;
    }
    const hs = r.v.proven as { number: string; hash: string; parentHash: string; logsBloom: string }[];
    if (!Array.isArray(hs) || hs.length !== blocks.length || hs.some((h, i) => toNumber(h?.number) !== blocks[i].number || (blocks[i].hash && !sameHex(blocks[i].hash, h.hash)))) {
      throw new WillowVerificationError('wrong-range', `the headers proven are not blocks ${blocks[0].number}-${top.number}`, call.method);
    }
    const newest = hs[hs.length - 1];
    const a = await this.anchor(call, top.number!, newest.hash.toLowerCase(), prefetched);
    if (a?.covers === 'roots') return null;
    for (let i = hs.length - 1; a && i > 0; i--) this.anchors.parent({ ...a, number: blocks[i].number!, hash: hs[i].hash.toLowerCase() }, hs[i].parentHash);
    const kept = hs.filter((h) => bloomMayMatch(h.logsBloom, f));
    const results = await Promise.all(kept.map((h) => this.blockLogs(call, h.hash.toLowerCase(), f)));
    return results.flatMap((x) => x.logs);
  }

  private async logsByProof(call: Call, filter: Record<string, unknown>, from: number, to: number): Promise<unknown[]> {
    const f: Record<string, unknown> = { fromBlock: toQuantity(from), toBlock: toQuantity(to) };
    if (filter.address !== undefined) f.address = filter.address;
    if (filter.topics !== undefined) f.topics = filter.topics;
    const timeout = this.o.logsTimeoutMs ?? 120_000;
    let deadline = this.now() + timeout;
    // Accepted: sent with every ask of this range, the re-asks while its jobs run too.
    let accepted = filter.acceptQuote === true || this.o.acceptQuote === true;
    let reply: Reply;
    for (;;) {
      reply = await this.batcher.call(this.url, 'willow_getLogsProof', accepted ? [f, { acceptQuote: true }] : [f]);
      const e = reply.value.error;
      if (!e) break;
      const d = e.data as { status?: unknown; jobIds?: unknown; jobId?: unknown; retryAfterSeconds?: unknown; quote?: unknown } | undefined;
      const status = d && typeof d === 'object' ? d.status : undefined;
      const accept = this.o.acceptQuote;
      if (Number(e.code) === -32602 && status === 'quote' && !accepted && typeof accept === 'function' && d!.quote && typeof d!.quote === 'object') {
        if (await accept(d!.quote as LogsProofQuote)) {
          accepted = true;
          deadline = this.now() + timeout;
          continue;
        }
      }
      if (Number(e.code) === -32000 && (status === 'queued' || status === 'running' || status === 'waiting')) {
        if (this.now() >= deadline) return this.policy(call, 'logs-timeout', `Willow had not proven blocks ${from}-${to} in time`, () => this.standard(call));
        const ids = Array.isArray(d!.jobIds) ? d!.jobIds.filter((x): x is string => typeof x === 'string') : typeof d!.jobId === 'string' ? [d!.jobId] : [];
        await this.waitForJobs(call, ids, toNumber(d!.retryAfterSeconds), deadline);
        continue;
      }
      if (Number(e.code) === -32601 || Number(e.code) === -32005) {
        return this.policy(call, 'logs-range', `${to - from + 1} blocks without a log proof: ${String(e.message ?? '')}`, () => this.standard(call));
      }
      call.status = 'refused';
      throw this.rpcError(e);
    }
    const proof = reply.value.result as { parts?: { proof?: unknown }[] } | null;
    if (!proof || !Array.isArray(proof.parts)) throw new WillowVerificationError('malformed', 'willow_getLogsProof sent no parts', call.method);
    const ids = [...new Set(proof.parts.map((p) => p?.proof).filter((x): x is string => typeof x === 'string'))];
    const proofs: Record<string, Uint8Array> = {};
    for (let i = 0; i < ids.length; i += PROOF_DOWNLOADS) {
      await Promise.all(
        ids.slice(i, i + PROOF_DOWNLOADS).map(async (id) => {
          const r = await this.batcher.single(this.url, 'willow_getProof', [id]);
          if (r.value.error) return this.refused(call, r.value.error);
          try {
            proofs[id] = hexToBytes((r.value.result as { proof: string }).proof);
          } catch {
            throw new WillowVerificationError('malformed', `willow_getProof sent no proof bytes for ${id}`, call.method);
          }
        }),
      );
    }
    const v = (await this.verifierCall(call, this.backend.logsVerify(this.chainId, reply.text, JSON.stringify(f), proofs))) as LogsVerified | { ok: false; kind: string; message: string };
    if (!v.ok) {
      if (v.kind === 'invalid-filter') throw new WillowRpcError(-32602, v.message);
      throw new WillowVerificationError(v.kind === 'rejected' ? 'logs' : v.kind === 'malformed-input' ? 'malformed' : 'internal', v.message, call.method);
    }
    // A proof may run past `to` to its window's end (the verifier keeps only the range's logs); its last block is anchored.
    const last = v.report.lastProvenBlock;
    const lastNumber = toNumber(last.number);
    if (lastNumber === null || lastNumber < to) throw new WillowVerificationError('wrong-range', `the log proof ends at block ${last.number}, before ${to}`, call.method);
    await this.anchor(call, lastNumber, last.hash);
    call.leaves(['[].blockHash', '[].transactionHash']);
    return v.logs;
  }

  /**
   * `willow_quoteLogsProof`: Willow's price and time for a log proof over a range, returned as
   * sent. It is a quote, not chain data, so nothing in it is verified: its event is `unverifiable`
   * (kind `quote`) whatever `unverifiable` says; a refusal passes through.
   */
  private async quote(call: Call): Promise<unknown> {
    const r = await this.batcher.call(this.url, call.method, call.raw === undefined ? [] : (call.raw as unknown[]));
    if (r.value.error) {
      call.status = 'refused';
      throw this.rpcError(r.value.error);
    }
    call.flag('quote', "Willow's quote for a log proof: a price, not chain data");
    return r.value.result;
  }

  private async waitForJobs(call: Call, ids: string[], retryAfter: number | null, deadline: number): Promise<void> {
    const every = this.o.waitMs?.jobs ?? Math.min(Math.max(retryAfter ?? 15, 2), 15) * 1000;
    const reaskAt = this.now() + 60_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, every));
      if (!ids.length || this.now() >= reaskAt || this.now() >= deadline) return;
      const jobs = await Promise.all(ids.map((id) => this.batcher.call(this.url, 'willow_getProofJob', [id]).catch(() => null)));
      const status = jobs.map((j) => (j && !j.value.error ? (j.value.result as { status?: unknown } | null)?.status : undefined));
      if (status.includes('failed')) return this.policy(call, 'logs-job-failed', `Willow's proof job ${ids[status.indexOf('failed')]} failed`, () => this.standard(call));
      if (status.every((s) => s === 'done')) return;
    }
  }

  // ---------- local filters ----------

  private async filter(call: Call): Promise<unknown> {
    const now = this.now();
    for (const [id, f] of this.filters) if (now - f.touched > FILTER_IDLE_MS) this.filters.delete(id);
    const [arg] = call.params;
    if (call.method === 'eth_newFilter' || call.method === 'eth_newBlockFilter') {
      if (call.method === 'eth_newFilter' && (!arg || typeof arg !== 'object')) throw new WillowRpcError(-32602, 'expected a filter object');
      const head = await this.head(call);
      const id = toQuantity(BigInt(++this.filterIds) * 0x10000n + BigInt(Math.floor(Math.random() * 0x10000)));
      this.filters.set(id, { kind: call.method === 'eth_newFilter' ? 'logs' : 'blocks', filter: arg as Record<string, unknown>, next: head.number! + 1, touched: now });
      return id;
    }
    const f = typeof arg === 'string' ? this.filters.get(arg) : undefined;
    if (call.method === 'eth_uninstallFilter') {
      call.status = 'local';
      return typeof arg === 'string' && this.filters.delete(arg);
    }
    if (!f) throw new WillowRpcError(-32000, 'filter not found');
    f.touched = now;
    if (call.method === 'eth_getFilterLogs') {
      if (f.kind !== 'logs') throw new WillowRpcError(-32000, 'filter not found');
      call.standIn = { method: 'eth_getLogs', params: [f.filter] };
      return this.getLogs(call, f.filter);
    }
    const head = await this.head(call);
    const top = head.number!;
    if (top < f.next) return [];
    if (f.kind === 'blocks') {
      // At most BLOCK_FILTER_MAX blocks a poll, oldest first; the next poll goes on from there.
      const last = Math.min(top, f.next + BLOCK_FILTER_MAX - 1);
      const at = (n: number): Resolved => (n === top && head.hash ? head : { number: n });
      // Every proof asked for at once (one batch); verified newest first, so each block's parent
      // hash anchors the one below it without an anchor of its own.
      const replies = new Map<number, Promise<Reply>>();
      for (let n = last; n >= f.next; n--) {
        const p = this.blockReply(call, at(n));
        p.catch(() => undefined);
        replies.set(n, p);
      }
      const out: string[] = [];
      for (let n = last; n >= f.next; n--) {
        const b = await this.block(call, at(n), false, { reply: replies.get(n), prefetch: false });
        if (!b) throw new WillowVerificationError('missing', `block ${n} of the range is absent`, call.method);
        out.unshift(b.hash);
      }
      f.next = last + 1;
      return out;
    }
    const filter = f.filter ?? {};
    const lo = Math.max(f.next, typeof filter.fromBlock === 'string' && toNumber(filter.fromBlock) !== null ? toNumber(filter.fromBlock)! : 0);
    const hi = typeof filter.toBlock === 'string' && toNumber(filter.toBlock) !== null ? Math.min(top, toNumber(filter.toBlock)!) : top;
    let logs: unknown[] = [];
    if (lo <= hi) {
      const range: Record<string, unknown> = { fromBlock: toQuantity(lo), toBlock: toQuantity(hi) };
      if (filter.address !== undefined) range.address = filter.address;
      if (filter.topics !== undefined) range.topics = filter.topics;
      call.standIn = { method: 'eth_getLogs', params: [range] };
      try {
        logs = await this.logsRange(call, filter, { number: lo }, hi === top ? head : { number: hi });
      } catch (e) {
        // The server's logs, flagged (`flag`): this range is served, so the filter moves on.
        if (e instanceof Fallback) f.next = top + 1;
        throw e;
      }
    }
    // Only once the logs are in: a failed poll is asked again from the same block.
    f.next = top + 1;
    return logs;
  }
}

/** The verifying client: `request` as EIP-1193, every response verified. */
export function createVerifier(options: WillowOptions): WillowVerifier {
  return new Client(options);
}
