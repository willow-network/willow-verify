import { isNoVerifier, lightClientOf, SEPOLIA, type Backend } from './backend.js';
import { WillowUnverifiableError, WillowVerificationError } from './errors.js';
import { isHash, toNumber, toQuantity, ZERO_HASH } from './hex.js';
import type { Reply } from './http.js';
import { Lru } from './lru.js';
import { LIGHT_CLIENT_KEY, type KeyValueStorage } from './storage.js';
import type { AnchorFailure, AnchorVerified, LightClientName } from './verifiers.js';

export type Level = 'signed' | 'committed' | 'final';
const RANK: Record<Level, number> = { signed: 0, committed: 1, final: 2 };
export const atLeast = (l: Level, min: Level): boolean => RANK[l] >= RANK[min];

/** A block hash anchored on Ethereum, as the client keeps it. */
export interface Anchored {
  chainId: number;
  number: number;
  hash: string;
  level: Level;
  path: string;
  /** The signed head's (Ethereum) or signed block's (L2 sequencer) timestamp, seconds. */
  time?: number;
  /** When the anchor stops counting (ms); Infinity for final ones. */
  expires: number;
  /** `roots`: the block's transactions and receipts roots are anchored, not its hash or parent (Polygon's checkpoints). */
  covers?: 'roots';
}

export interface AnchorsOptions {
  backend: Backend;
  /** JSON-RPC on chain `chainId`'s route (1: the light client's). */
  rpc: (chainId: number, method: string, params: unknown[]) => Promise<Reply>;
  storage: KeyValueStorage | null;
  /** What a light client's bootstrap is asked for: Ethereum's checkpoint root, Sepolia's, or BNB's or Berachain's start hash. */
  checkpointRoot: (lightClient?: LightClientName) => Promise<string>;
  /** Berachain's start height, asked for with its hash (its API reads headers by height). */
  startHeight?: (lightClient: LightClientName) => Promise<number | undefined>;
  /**
   * A light client other than Ethereum's whose start aged out (`stale-checkpoint`): give it a newer
   * start if there is one (checkpoint.json's), and say whether it got one. Berachain's verifier takes
   * a start for a day, so a client running longer needs this to keep anchoring.
   */
  refreshStart?: (lightClient: LightClientName) => Promise<boolean>;
  minLevel: Level;
  headMaxAgeMs: (chainId: number) => number;
  /** How old the newest block may be. */
  maxHeadAgeSec: number;
  nowMs: () => number;
  /** Waits before asking again for a block newer than the signed head (default: the server's `retryAfterSeconds`, else 4000). */
  waitingMs?: number;
  /** How long a block newer than the signed head is waited for, in all (default 36000); then it is unverifiable (`anchor-waiting`). */
  anchorWaitMs?: number;
  /**
   * Ethereum's newest block: `proposer` (default) takes it signed by its slot's proposer as soon as
   * Willow has it, where Willow serves that; `committee` waits for the sync committee to sign it.
   */
  ethereumHead?: 'proposer' | 'committee';
}

/** Light-client updates asked for at once (one per period; anchor-verify lc.rs `MAX_UPDATES`; BNB: one per epoch, bnb.rs). */
const UPDATES_PER_ASK = 16;
const BNB_UPDATES_PER_ASK = 64;
/** BNB's signed level: one validator's seal, counted at most 10 minutes (anchor-verify bnb.rs). */
const BNB_SIGNED_SECS = 600;
/** Where each light client's kept data goes: Ethereum's at the key it always had. */
const keyOf = (lc?: LightClientName) => (lc ? `${LIGHT_CLIENT_KEY}:${lc}` : LIGHT_CLIENT_KEY);
/** Chains anchored on their own sync committee (anchor paths head/history), Ethereum and Sepolia: a signed head, a finalized block. */
export const L1_CHAINS = new Set([1, SEPOLIA]);
/** A held head: the newest block, Ethereum's finalized one, or an L2's newest final or standing claim's (l2Tags `claims`). */
export type HeadKind = 'latest' | 'finalized' | 'safe';
/** The chains with claims on Ethereum Willow serves (`["final"]`, `["committed"]`): the OP Stack chains settled by dispute games, and the Arbitrum chains (anchor-verify `OP_CHAINS`, `NITRO_CHAINS`). */
export const CLAIM_CHAINS = new Set([8453, 10, 130, 57073, 1868, 7777777, 480, 42220, 196, 11155420, 84532, 1301, 763373, 42161, 4663, 421614, 46630]);
/** Whether a head of `chainId` is an L2's claim level, asked for as `["final"]` or `["committed"]`. */
const claimed = (chainId: number, which: HeadKind): boolean => which !== 'latest' && CLAIM_CHAINS.has(chainId);
/** Chains whose newest block is final, not signed (BNB's `latest` is its newest finalized block). */
const LATEST_IS_FINAL = new Set([56, 80094]);
/** Catch-up rounds per anchor, as the page's confirmOnEthereum. */
const CATCH_UP_ROUNDS = 3;
const WAITING_MS = 4000;
const ANCHOR_WAIT_MS = 36_000;
const ETHEREUM_SIGNED_SECS = 600;
const L2_SIGNED_SECS = 3 * 3600;
/** After an Ethereum block's slot starts, when its successor is due: the next slot, plus a block's usual arrival. */
const NEXT_BLOCK_MS = 13_500;
/** How long before a head is due its refresh starts, from a request (Ethereum's newest block by its proposer). */
const PROPOSER_LEAD_MS = 1_000;
/** Once a newer block is due, a check that found none stands this long. */
const DUE_RECHECK_MS = 250;
/** After a server sent no proposer anchor (or one that can't be checked here), how long the light client's head is used instead. */
const PROPOSER_OFF_MS = 60_000;
/** How long an L2's newest claimed block (`finalized`, `safe` with l2Tags `claims`) is held before it is asked for again. */
const CLAIM_RECHECK_MS = 60_000;
/** A refused anchor (a route's own refusal, such as a forwarder full for a moment) is asked again once, this much later. */
const REFUSED_RETRY_MS = 150;

/** The anchor's failure as the client's error: a verdict, or why the block can't be anchored. */
export function anchorFailure(r: AnchorFailure, method?: string): Error {
  // The anchor module is the verify page's: its texts speak of "this page" (its starting point, checkpoint, what it knows).
  const message = String(r.message ?? '')
    .replace(/\bthis page's\b/g, "the light client's")
    .replace(/\bthis page follows\b/g, 'the light client follows')
    .replace(/\bthis page\b/g, 'this verifier');
  if (r.kind === 'rejected') return new WillowVerificationError('anchor-rejected', message, method);
  if (r.kind === 'malformed-input') return new WillowVerificationError('anchor-malformed', message, method);
  if (r.kind === 'internal') return new WillowVerificationError('internal', message, method);
  return new WillowUnverifiableError(`anchor-${r.kind}`, message, method);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An ask of the proposer level that the route refused, or a proposer anchor this light client could not check: `cause`. */
class ProposerUnusable extends Error {
  constructor(readonly inner: unknown) {
    super('no usable proposer anchor');
  }
}

const isProposerAnswer = (reply: Reply) => (reply.value.result as { proof?: { kind?: unknown } } | null)?.proof?.kind === 'proposer';

/** The anchor module failing to run: missing is unverifiable, anything else (a trap) fails closed. */
function ran<T>(p: Promise<T>, method?: string): Promise<T> {
  return p.catch((e) => {
    if (e instanceof WillowVerificationError || e instanceof WillowUnverifiableError) throw e;
    const m = e instanceof Error ? e.message : String(e);
    throw isNoVerifier(e) ? new WillowUnverifiableError('no-verifier', m, method) : new WillowVerificationError('internal', m, method);
  });
}

/**
 * One light client anchors every chain. Heads per chain from `willow_getBlockAnchor
 * ["latest"]` (and `["finalized"]` on Ethereum), specific blocks from `[n]`, each verified in the
 * anchor module and kept until its level expires.
 */
export class Anchors {
  private restored = new Map<string, Promise<void>>();
  // What each light client last kept (by keyOf): it changes only when that client catches up.
  private kept = new Map<string, string>();
  // One verify (and its catch-up) at a time: catch-up resets and advances the one light client.
  private lock: Promise<unknown> = Promise.resolve();
  private cache = new Lru<Anchored>(8192);
  private byNumber = new Lru<string>(8192);
  private heads = new Map<string, { value: Anchored; at: number; checked: number }>();
  private inflight = new Map<string, Promise<Anchored>>();
  private proposerOffUntil = 0;
  private proposerSeenAt = -Infinity;

  constructor(private readonly o: AnchorsOptions) {}

  private nowSec = () => Math.floor(this.o.nowMs() / 1000);

  /** The light client `lc` kept from an earlier run, restored once, when a chain it anchors is first verified. */
  private restore(lc: LightClientName | undefined): Promise<void> {
    const k = keyOf(lc);
    let p = this.restored.get(k);
    if (!p) {
      p = (async () => {
        try {
          await this.o.checkpointRoot(lc);
        } catch (e) {
          // No start chosen yet (checkpoint.json or a beacon API failed): this request stops here; a later one restores.
          this.restored.delete(k);
          throw e;
        }
        const saved = await Promise.resolve(this.o.storage?.get(k)).catch(() => null);
        // Kept data is verified again from the start; a failure only means starting over.
        if (saved) await this.o.backend.anchorRestore(saved, this.nowSec(), lc).catch(() => undefined);
      })();
      this.restored.set(k, p);
    }
    return p;
  }

  /**
   * The light client's bootstrap: Ethereum's on chain 1's route, another's on the verified chain's
   * own route (where Willow serves that light client's data).
   */
  private async bootstrap(chainId: number, lc: LightClientName | undefined, method?: string): Promise<AnchorFailure | null> {
    const root = await this.o.checkpointRoot(lc);
    const height = lc === 'berachain' ? await this.o.startHeight?.(lc) : undefined;
    const reply = await this.o.rpc(lc ? chainId : 1, 'willow_lightClientBootstrap', height === undefined ? [root] : [root, height]);
    if (reply.value.error) throw this.refused(reply, 'willow_lightClientBootstrap', method);
    const r = await ran(this.o.backend.anchorBootstrap(reply.text, this.nowSec(), lc), method);
    // Another light client's start too old to bootstrap from: returned, so verify can take a newer one.
    if (!r.ok && r.kind === 'stale-checkpoint' && lc) return r as AnchorFailure;
    if (!r.ok) throw anchorFailure(r as AnchorFailure, method);
    return null;
  }

  private async updates(chainId: number, lc: LightClientName | undefined, from: number, count: number, method?: string): Promise<void> {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(count) || from < 0 || count < 1) {
      throw new WillowVerificationError('internal', `the light client asked for periods ${from} (${count})`, method);
    }
    // Berachain's `from` is its followed height and `count` how far the block is past it: one ask.
    for (let left = count; left > 0; ) {
      const k = lc === 'berachain' ? left : Math.min(left, lc === 'bnb' ? BNB_UPDATES_PER_ASK : UPDATES_PER_ASK);
      const reply = await this.o.rpc(lc ? chainId : 1, 'willow_lightClientUpdates', [from, k]);
      if (reply.value.error) throw this.refused(reply, 'willow_lightClientUpdates', method);
      const r = await ran(this.o.backend.anchorUpdates(reply.text, lc), method);
      if (!r.ok) throw anchorFailure(r as AnchorFailure, method);
      if (r.period == null) throw new WillowUnverifiableError('anchor-unreachable', `Willow sent no light-client update for period ${from}`, method);
      from += k;
      left -= k;
    }
  }

  private refused(reply: Reply, what: string, method?: string): Error {
    const e = reply.value.error!;
    return new WillowUnverifiableError('anchor-refused', `${what}: ${String(e.message ?? '')} (${String(e.code)})`, method);
  }

  /** `Anchor.verify` of a `willow_getBlockAnchor` response body, fetching light-client data as it asks. */
  verify(chainId: number, number: number, hash: string, body: string, method?: string): Promise<AnchorVerified> {
    const run = async (): Promise<AnchorVerified> => {
      await ran(this.restore(lightClientOf(chainId)), method);
      let caughtUp = false;
      let refreshed = false;
      const key = keyOf(lightClientOf(chainId));
      // Once per request: a light client other than Ethereum's whose start aged out takes a newer one, then bootstraps from it.
      const refresh = async (lc: LightClientName | undefined): Promise<boolean> => {
        if (refreshed || !lc || !this.o.refreshStart) return false;
        refreshed = true;
        if (!(await this.o.refreshStart(lc).catch(() => false))) return false;
        this.kept.delete(key);
        return true;
      };
      for (let round = 0; ; round++) {
        const wantSaved = !!this.o.storage && (caughtUp || !this.kept.has(key));
        const { result: r, saved } = await ran(this.o.backend.anchorVerify(chainId, number, hash, body, this.nowSec(), wantSaved), method);
        if (r.ok) {
          if (saved && saved !== 'null' && saved !== this.kept.get(key)) {
            this.kept.set(key, saved);
            void Promise.resolve(this.o.storage?.set(key, saved)).catch(() => undefined);
          }
          return r;
        }
        // A refresh is not a catch-up round.
        if (r.kind === 'stale-checkpoint' && (await refresh(r.lightClient ?? lightClientOf(chainId)))) {
          round--;
          continue;
        }
        if (r.kind !== 'need-bootstrap' && r.kind !== 'need-updates') throw anchorFailure(r, method);
        if (round >= CATCH_UP_ROUNDS) {
          throw new WillowUnverifiableError('anchor-unreachable', "Willow's light-client data did not reach the validators who signed this block", method);
        }
        const lc = r.lightClient;
        if (r.kind === 'need-bootstrap') {
          const stale = await this.bootstrap(chainId, lc, method);
          if (stale) {
            if (!(await refresh(lc))) throw anchorFailure(stale, method);
            round--;
            continue;
          }
        } else await this.updates(chainId, lc, r.from as number, r.count as number, method);
        caughtUp = true;
      }
    };
    const p = this.lock.then(run, run);
    this.lock = p.catch(() => undefined);
    return p;
  }

  /**
   * A `willow_getBlockAnchor` response. A block newer than the signed head (the server says
   * `waiting`: the light client signs block N only in slot N+1) is asked for again until
   * `anchorWaitMs` has passed, then it is unverifiable (`anchor-waiting`, -32099).
   */
  async body(chainId: number, param: string, method?: string, proposer = false): Promise<Reply> {
    const started = Date.now();
    for (;;) {
      const reply = await this.o.rpc(chainId, 'willow_getBlockAnchor', proposer ? [param, { proposer: true }] : [param]);
      const e = reply.value.error;
      if (!e) return reply;
      const data = e.data && typeof e.data === 'object' ? (e.data as { status?: unknown; retryAfterSeconds?: unknown }) : null;
      if (data?.status !== 'waiting') return reply;
      const bound = this.o.anchorWaitMs ?? ANCHOR_WAIT_MS;
      const left = bound - (Date.now() - started);
      if (left <= 0) {
        throw new WillowUnverifiableError('anchor-waiting', `block ${param} of chain ${chainId} was not anchored within ${bound} ms: ${String(e.message ?? '')}`, method);
      }
      const after = Number(data.retryAfterSeconds);
      const every = this.o.waitingMs ?? (after > 0 && after <= 60 ? after * 1000 : WAITING_MS);
      await sleep(Math.min(every, left));
    }
  }

  private expiry(chainId: number, r: AnchorVerified): number {
    const now = this.o.nowMs();
    if (r.level === 'final') return Infinity;
    if (r.level === 'committed') return now + this.o.headMaxAgeMs(chainId);
    if (L1_CHAINS.has(chainId)) return r.headTime !== undefined ? (r.headTime + ETHEREUM_SIGNED_SECS) * 1000 : now + this.o.headMaxAgeMs(chainId);
    if (r.path === 'parlia') return r.anchorTime !== undefined ? (r.anchorTime + BNB_SIGNED_SECS) * 1000 : now + this.o.headMaxAgeMs(chainId);
    return r.anchorTime !== undefined ? (r.anchorTime + L2_SIGNED_SECS) * 1000 : now + this.o.headMaxAgeMs(chainId);
  }

  private keep(a: Anchored): void {
    this.cache.set(`${a.chainId}:${a.number}:${a.hash.toLowerCase()}`, a);
    this.byNumber.set(`${a.chainId}:${a.number}`, a.hash.toLowerCase());
  }

  /** The anchored hash of block `number`, when an anchor of it still counts (the head's included). */
  hashOf(chainId: number, number: number): string | undefined {
    const h = this.heads.get(`${chainId}:latest`)?.value;
    const now = this.o.nowMs();
    if (h && h.number === number && h.expires > now) return h.hash;
    const hash = this.byNumber.get(`${chainId}:${number}`);
    const a = hash ? this.cache.get(`${chainId}:${number}:${hash}`) : undefined;
    // A hash under roots alone is not anchored: a request does not go out by it.
    return a && a.expires > now && a.covers !== 'roots' ? a.hash : undefined;
  }

  /** The newest block held for `chainId`, while it counts. */
  held(chainId: number): Anchored | undefined {
    const h = this.heads.get(`${chainId}:latest`)?.value;
    return h && h.expires > this.o.nowMs() ? h : undefined;
  }

  /** The newest block, at least block `number` where the route has it: the held head, else a refresh. */
  async headAtLeast(chainId: number, number: number, method?: string): Promise<Anchored> {
    const h = this.held(chainId);
    if (h && h.number >= number) return h;
    const tag = L1_CHAINS.has(chainId) && this.o.minLevel !== 'signed' ? 'finalized' : 'latest';
    return this.refreshHead(chainId, 'latest', tag, method, false);
  }

  /** Whether block `number` has an anchor that still counts (any hash): no anchor need be fetched ahead. */
  known(chainId: number, number: number): boolean {
    const h = this.heads.get(`${chainId}:latest`);
    if (h && h.value.number === number) return true;
    const hash = this.byNumber.get(`${chainId}:${number}`);
    const a = hash ? this.cache.get(`${chainId}:${number}:${hash}`) : undefined;
    return !!a && a.expires > this.o.nowMs();
  }

  /** Whether Ethereum's newest block is asked for signed by its proposer (where Willow serves it). */
  private proposerOn(chainId: number): boolean {
    return chainId === 1 && this.o.ethereumHead !== 'committee' && this.o.nowMs() >= this.proposerOffUntil;
  }

  /**
   * When held head `h` is due for a newer one: on a route that serves Ethereum's newest block by
   * its proposer, as the next slot's block arrives; an L2's claim, a minute after it was fetched;
   * otherwise `headMaxAgeMs` after it was fetched.
   */
  private due(chainId: number, which: HeadKind, h: { value: Anchored; at: number }): number {
    if (claimed(chainId, which)) return h.at + CLAIM_RECHECK_MS;
    const timed = which === 'latest' && this.proposerOn(chainId) && this.o.nowMs() - this.proposerSeenAt < PROPOSER_OFF_MS && h.value.time !== undefined;
    return timed ? h.value.time! * 1000 + NEXT_BLOCK_MS : h.at + this.o.headMaxAgeMs(chainId);
  }

  /**
   * The newest block (`latest`), or on Ethereum the finalized one, anchored at `minLevel` or above;
   * on an L2, `finalized` and `safe` are the blocks of its newest final and standing claims on
   * Ethereum (`["final"]`, `["committed"]`), asked for only with l2Tags `claims`.
   * A held head that still counts serves every request while its refresh runs: the refresh starts
   * ahead of the head's due time, from a request, and a request waits for one only when a newer
   * block is due and no check for it is under way or just done.
   */
  head(chainId: number, which: HeadKind, method?: string): Promise<Anchored> {
    // Ethereum's (and Sepolia's) newest block at "final" is its finalized one; an L2 has no tag
    // for a newer block above "signed".
    const tag = claimed(chainId, which) ? (which === 'finalized' ? 'final' : 'committed') : which === 'latest' && L1_CHAINS.has(chainId) && this.o.minLevel !== 'signed' ? 'finalized' : which;
    if (which === 'latest' && !L1_CHAINS.has(chainId) && !LATEST_IS_FINAL.has(chainId) && this.o.minLevel !== 'signed') {
      return Promise.reject(new WillowUnverifiableError('anchor-level', `chain ${chainId} has no newest block anchored at ${this.o.minLevel}; name a block`, method));
    }
    const key = `${chainId}:${which}`;
    const h = this.heads.get(key);
    const now = this.o.nowMs();
    if (h && h.value.expires > now) {
      const due = this.due(chainId, which, h);
      const lead = claimed(chainId, which) ? CLAIM_RECHECK_MS / 2 : due === h.at + this.o.headMaxAgeMs(chainId) ? this.o.headMaxAgeMs(chainId) / 2 : PROPOSER_LEAD_MS;
      if (now < due) {
        if (now >= due - lead) void this.refreshHead(chainId, which, tag, method, true);
        return Promise.resolve(h.value);
      }
      // A slot with no block: checks slow down once the next one is well past due.
      const recheck = now - due < 6000 ? DUE_RECHECK_MS : 4 * DUE_RECHECK_MS;
      if (this.inflight.has(key) || now - h.checked < recheck) {
        void this.refreshHead(chainId, which, tag, method, true);
        return Promise.resolve(h.value);
      }
    }
    return this.refreshHead(chainId, which, tag, method, false);
  }

  /** One refresh of a head at a time; a background one starts only past the recheck interval, and its failure is dropped. */
  private refreshHead(chainId: number, which: HeadKind, tag: string, method: string | undefined, background: boolean): Promise<Anchored> {
    const key = `${chainId}:${which}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const h = this.heads.get(key);
    if (background && h && this.o.nowMs() - h.checked < DUE_RECHECK_MS) return Promise.resolve(h.value);
    const p = this.fetchHeadPatiently(chainId, which, tag, method).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    if (background) p.catch(() => undefined);
    return p;
  }

  /**
   * A refusal of the newest block's anchor is no verdict: the held head while it is young
   * (three times `headMaxAgeMs`), else one more ask.
   */
  private async fetchHeadPatiently(chainId: number, which: HeadKind, tag: string, method?: string): Promise<Anchored> {
    try {
      return await this.fetchHead(chainId, which, tag, method);
    } catch (e) {
      if (!(e instanceof WillowUnverifiableError) || e.data.kind !== 'anchor-refused') throw e;
      const h = this.heads.get(`${chainId}:${which}`);
      const now = this.o.nowMs();
      if (h && h.value.expires > now && now - h.at < 3 * this.o.headMaxAgeMs(chainId)) {
        h.checked = now;
        return h.value;
      }
      await sleep(REFUSED_RETRY_MS);
      return this.fetchHead(chainId, which, tag, method);
    }
  }

  /**
   * `willow_getBlockAnchor [n]`, on Ethereum asked of the proposer level for a block newer than
   * the held head (the server goes on to its signed head when it has no proposer anchor).
   */
  blockBody(chainId: number, number: number, method?: string): Promise<Reply & { proposer?: boolean }> {
    const held = this.heads.get(`${chainId}:latest`)?.value.number ?? -1;
    const proposer = this.proposerOn(chainId) && number > held;
    return this.body(chainId, toQuantity(number), method, proposer).then((r) => (proposer ? { ...r, proposer } : r));
  }

  /** The route served no proposer anchor, or one this light client can't check: its signed head for a while. */
  private proposerOff(): void {
    this.proposerOffUntil = this.o.nowMs() + PROPOSER_OFF_MS;
  }

  private async fetchHead(chainId: number, which: HeadKind, tag: string, method?: string): Promise<Anchored> {
    const proposer = tag === 'latest' && this.proposerOn(chainId);
    try {
      return await this.fetchHeadAs(chainId, which, tag, method, proposer);
    } catch (e) {
      // No proposer anchor here, or none this light client can check yet: its signed head instead.
      if (!(e instanceof ProposerUnusable)) throw e;
      this.proposerOff();
      return this.fetchHeadAs(chainId, which, tag, method, false);
    }
  }

  private async fetchHeadAs(chainId: number, which: HeadKind, tag: string, method: string | undefined, proposer: boolean): Promise<Anchored> {
    const reply = await this.body(chainId, tag, method, proposer);
    if (reply.value.error) {
      const e = this.refused(reply, `willow_getBlockAnchor ["${tag}"]`, method);
      throw proposer ? new ProposerUnusable(e) : e;
    }
    const n = toNumber((reply.value.result as { blockNumber?: unknown } | null)?.blockNumber);
    if (n === null) throw new WillowVerificationError('anchor-malformed', `the anchor for "${tag}" names no block number`, method);
    const r = await this.verify(chainId, n, ZERO_HASH, reply.text, method).catch((e) => {
      throw e instanceof WillowUnverifiableError && isProposerAnswer(reply) ? new ProposerUnusable(e) : e;
    });
    if (r.covers === 'roots') throw new WillowUnverifiableError('anchor-covers', `the newest block of chain ${chainId} Willow anchored is proven by its transactions and receipts roots, not its hash`, method);
    let time: number | undefined;
    if (L1_CHAINS.has(chainId)) {
      // Ethereum's newest block is the signed head itself, or a block its proposer signed on it.
      if (tag === 'latest' && r.path !== 'head' && r.path !== 'proposer') {
        throw new WillowVerificationError('anchor-head', `"latest" was anchored by path ${r.path}, not the signed head`, method);
      }
      // Never asked for (ethereumHead "committee"): the proposer level does not stand for the committee's.
      if (r.path === 'proposer' && !proposer) {
        throw new WillowUnverifiableError('anchor-level', 'the newest block came at the proposer level, which ethereumHead "committee" does not take', method);
      }
      // "finalized" is the light client's finalized block, at level final.
      if (tag === 'finalized' && (r.level !== 'final' || r.finalized !== n)) {
        throw new WillowVerificationError('anchor-head', `"finalized" named block ${n}, but the light client's finalized block is ${String(r.finalized)}`, method);
      }
      time = r.headTime;
    } else if (claimed(chainId, which)) {
      // A claim's block is as old as the claim (days for a final one): its level, not its age, is checked.
      const want: Level = tag === 'final' ? 'final' : 'committed';
      if (!atLeast(r.level, want)) throw new WillowVerificationError('anchor-head', `"${tag}" named block ${n}, anchored ${r.level}`, method);
      // The claim's own block, not one below it reached through its history.
      if (r.anchorBlock !== n) throw new WillowVerificationError('anchor-head', `"${tag}" named block ${n}, but its claim is block ${String(r.anchorBlock)}`, method);
    } else {
      // An L2's newest block is the newest its sequencer signed, aged by its own timestamp;
      // BNB's and Berachain's are their newest finalized blocks, aged the same way.
      time = r.path === 'sequencer' || r.path === 'parlia' || r.path === 'cometbft' ? r.anchorTime : undefined;
    }
    if (!claimed(chainId, which)) {
      if (time === undefined) throw new WillowUnverifiableError('anchor-stale-head', `the anchor for "${tag}" on chain ${chainId} gives no time to bound its age`, method);
      const age = this.nowSec() - time;
      if (age > this.o.maxHeadAgeSec) throw new WillowUnverifiableError('anchor-stale-head', `the newest block Willow anchored on chain ${chainId} is ${age} s old`, method);
    }
    if (!atLeast(r.level, this.o.minLevel)) throw new WillowUnverifiableError('anchor-level', `the newest block is ${r.level}, below ${this.o.minLevel}`, method);
    let value: Anchored = { chainId, number: n, hash: String(r.hash).toLowerCase(), level: r.level, path: r.path, time, expires: this.expiry(chainId, r) };
    this.keep(value);
    // A standing claim's block is held as the head until it is asked for again.
    if (claimed(chainId, which) && r.level !== 'final') value = { ...value, expires: this.o.nowMs() + CLAIM_RECHECK_MS };
    const now = this.o.nowMs();
    if (r.path === 'proposer') this.proposerSeenAt = now;
    // The newest block never moves back (a route's signed head behind the proposer level).
    const held = this.heads.get(`${chainId}:${which}`);
    if (held && held.value.expires > now && held.value.number > value.number) {
      held.at = held.checked = now;
      return held.value;
    }
    this.heads.set(`${chainId}:${which}`, { value, at: now, checked: now });
    return value;
  }

  /**
   * Block `number` with `hash`, anchored at `minLevel` or above: the cached head or anchor, else
   * `willow_getBlockAnchor [n]` (`prefetched` when it was asked for with the proof).
   */
  block(chainId: number, number: number, hash: string, prefetched?: Promise<Reply>, method?: string): Promise<Anchored> {
    const h = hash.toLowerCase();
    const now = this.o.nowMs();
    const key = `${chainId}:${number}:${h}`;
    const head = this.heads.get(`${chainId}:latest`)?.value;
    if (head && head.number === number && head.hash === h && head.expires > now) return Promise.resolve(head);
    const c = this.cache.get(key);
    if (c && c.expires > now) return Promise.resolve(c);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.fetchBlock(chainId, number, h, prefetched, method).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async fetchBlock(chainId: number, number: number, hash: string, prefetched: Promise<Reply & { proposer?: boolean }> | undefined, method?: string): Promise<Anchored> {
    let retried = false;
    for (let attempt = 0; ; attempt++) {
      let reply: Reply & { proposer?: boolean } = attempt === 0 && prefetched ? await prefetched : await this.blockBody(chainId, number, method);
      // Asked of the proposer level where it is not served: asked again without.
      if (reply.value.error && reply.proposer) {
        this.proposerOff();
        reply = await this.body(chainId, toQuantity(number), method);
      }
      // A route's own refusal is asked again once.
      if (reply.value.error && !retried) {
        retried = true;
        await sleep(REFUSED_RETRY_MS);
        reply = await this.blockBody(chainId, number, method);
      }
      if (reply.value.error) throw this.refused(reply, `willow_getBlockAnchor [${number}]`, method);
      let r: AnchorVerified;
      try {
        r = await this.verify(chainId, number, hash, reply.text, method);
      } catch (e) {
        // A proposer anchor this light client can't check yet: the block asked for again, of the signed head.
        if (attempt === 0 && e instanceof WillowUnverifiableError && isProposerAnswer(reply)) {
          this.proposerOff();
          continue;
        }
        // A stale signed head: refresh this chain's head, and ask once more.
        if (attempt === 0 && e instanceof WillowUnverifiableError && e.data.kind === 'anchor-stale-head') {
          this.heads.delete(`${chainId}:latest`);
          continue;
        }
        throw e;
      }
      const roots = r.covers === 'roots';
      if (roots ? r.rootsMatch !== true : !r.matches) {
        const detail = roots ? `the roots of block ${number} of chain ${chainId} on Ethereum are header ${r.headerHash}'s, not ${hash}'s` : `block ${number} of chain ${chainId} is ${r.hash} on Ethereum, not ${hash}`;
        throw new WillowVerificationError('anchor-mismatch', detail, method);
      }
      if (!atLeast(r.level, this.o.minLevel)) throw new WillowUnverifiableError('anchor-level', `block ${number} is ${r.level}, below ${this.o.minLevel}`, method);
      const a: Anchored = { chainId, number, hash, level: r.level, path: r.path, time: r.anchorTime ?? r.headTime, expires: this.expiry(chainId, r), ...(roots ? { covers: 'roots' as const } : {}) };
      this.keep(a);
      return a;
    }
  }

  /** A verified block's parent is in the same anchored history: its hash counts at the child's level (not under roots alone). */
  parent(child: Anchored, parentHash: string): void {
    if (child.covers === 'roots' || child.number === 0 || !isHash(parentHash)) return;
    const c = this.cache.get(`${child.chainId}:${child.number - 1}:${parentHash.toLowerCase()}`);
    if (c && c.expires >= child.expires) return;
    this.keep({ ...child, number: child.number - 1, hash: parentHash.toLowerCase() });
  }
}
