import type { AnchorStart, Backend } from './backend.js';

/** Either end of a worker: a Web Worker, its global scope, or a MessagePort (Node's too). */
export interface Port {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener?(type: 'message' | 'error', listener: (e: any) => void): void;
  on?(type: 'message' | 'error' | 'exit', listener: (data: any) => void): void;
  start?(): void;
  terminate?(): void;
  close?(): void;
  /** Node: whether a call under way keeps the process running (it does; an idle worker does not). */
  ref?(): void;
  unref?(): void;
}

type Op = Exclude<keyof Backend, 'close'>;
interface Call {
  id: number;
  op: Op | 'init';
  args: unknown[];
}
type Done = { id: number; ok: true; value: unknown } | { id: number; ok: false; message: string; name?: string };

function listen(port: Port, f: (data: any) => void): void {
  if (port.addEventListener) {
    port.addEventListener('message', (e) => f(e.data));
    port.start?.();
  } else if (port.on) port.on('message', f);
  else throw new Error('not a message port');
}

/**
 * The worker's side: runs each call on `make`'s backend, one at a time, in order (the light client
 * is one object), as web/verify/worker.js does. The checkpoint comes in an `init` call before the
 * first anchor call; only the light client needs it.
 */
export function serveBackend(port: Port, make: (checkpoint: () => Promise<AnchorStart>) => Backend): void {
  let checkpoint: AnchorStart | null = null;
  const backend = make(async () => {
    if (!checkpoint) throw new Error('the worker was not given its checkpoint');
    return checkpoint;
  });
  let queue = Promise.resolve();
  listen(port, (m: Call) => {
    queue = queue.then(async () => {
      let out: Done;
      try {
        if (m.op === 'init') {
          checkpoint ??= m.args[0] as AnchorStart;
          out = { id: m.id, ok: true, value: null };
        } else {
          const value = await (backend[m.op] as (...a: unknown[]) => Promise<unknown>)(...m.args);
          out = { id: m.id, ok: true, value };
        }
      } catch (e) {
        out = { id: m.id, ok: false, message: e instanceof Error ? e.message : String(e), name: e instanceof Error ? e.name : undefined };
      }
      port.postMessage(out);
    });
  });
}

/** The client's side of a worker running {@link serveBackend}. */
export class WorkerBackend implements Backend {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>();
  private ready: Promise<unknown> | null = null;
  /** Why the worker stopped (an error or its exit): every call under way, and every later one, fails with it. */
  dead: Error | null = null;

  constructor(
    private readonly port: Port,
    private readonly checkpoint: () => Promise<AnchorStart>,
  ) {
    listen(port, (d: Done) => {
      const w = this.waiting.get(d.id);
      if (!w) return;
      this.waiting.delete(d.id);
      if (!this.waiting.size) port.unref?.();
      if (d.ok) w.resolve(d.value);
      else {
        const e = new Error(d.message);
        if (d.name) e.name = d.name;
        w.reject(e);
      }
    });
    const stop = (why: unknown) => {
      this.dead ??= new Error(`the verifier worker stopped: ${why instanceof Error ? why.message : String(why)}`);
      for (const w of this.waiting.values()) w.reject(this.dead);
      this.waiting.clear();
      // A browser worker lives on after an uncaught error: it is done with here, and replaced.
      port.terminate?.();
    };
    port.on?.('error', stop);
    port.on?.('exit', (code: unknown) => stop(`exit ${String(code)}`));
    port.addEventListener?.('error', (e: any) => stop(e?.message ?? 'error'));
    port.unref?.();
  }

  /** Calls under way. */
  get pending(): number {
    return this.waiting.size;
  }

  private post(op: Call['op'], args: unknown[], transfer: Transferable[] = []): Promise<any> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      if (this.waiting.size === 1) this.port.ref?.();
      this.port.postMessage({ id, op, args } satisfies Call, transfer);
    });
  }

  private call(op: Op, args: unknown[], transfer?: Transferable[]): Promise<any> {
    if (!op.startsWith('anchor')) return this.post(op, args, transfer);
    if (!this.ready) {
      const r = this.checkpoint().then((cp) => this.post('init', [cp]));
      this.ready = r;
      r.catch(() => {
        if (this.ready === r) this.ready = null;
      });
    }
    return this.ready.then(() => this.post(op, args, transfer));
  }

  itemRequest(...a: Parameters<Backend['itemRequest']>) {
    return this.call('itemRequest', a);
  }
  itemVerify(...a: Parameters<Backend['itemVerify']>) {
    return this.call('itemVerify', a);
  }
  stateRequest(...a: Parameters<Backend['stateRequest']>) {
    return this.call('stateRequest', a);
  }
  stateVerify(...a: Parameters<Backend['stateVerify']>) {
    return this.call('stateVerify', a);
  }
  anchorRestore(...a: Parameters<Backend['anchorRestore']>) {
    return this.call('anchorRestore', a);
  }
  anchorBootstrap(...a: Parameters<Backend['anchorBootstrap']>) {
    return this.call('anchorBootstrap', a);
  }
  anchorUpdates(...a: Parameters<Backend['anchorUpdates']>) {
    return this.call('anchorUpdates', a);
  }
  anchorStart(...a: Parameters<Backend['anchorStart']>) {
    return this.call('anchorStart', a);
  }
  anchorVerify(...a: Parameters<Backend['anchorVerify']>) {
    return this.call('anchorVerify', a);
  }
  // Proof bytes move to the worker (transferred, not copied), as the page does.
  logsVerify(...a: Parameters<Backend['logsVerify']>) {
    return this.call('logsVerify', a, [...new Set(Object.values(a[3]).map((b) => b.buffer as ArrayBuffer))]);
  }

  close(): void {
    for (const w of this.waiting.values()) w.reject(new Error('the verifier worker was closed'));
    this.waiting.clear();
    this.port.terminate?.();
    this.port.close?.();
  }
}

/**
 * The verifiers on worker threads: the light client on its own worker (every anchor call, in
 * order), the stateless verifiers on `size` others, each call to the least busy. A worker that
 * can't be started (no worker threads here) leaves its calls to `inline`; one that stops is
 * started again for the next call.
 */
export class PooledBackend implements Backend {
  private anchorSlot: Promise<Backend> | null = null;
  private slots: (Promise<Backend> | null)[];
  private made: (Backend | null)[];
  private inlineBackend: Backend | null = null;
  private closed = false;

  constructor(
    private readonly spawn: () => Promise<Port>,
    private readonly checkpoint: () => Promise<AnchorStart>,
    size: number,
    private readonly inline: () => Backend,
  ) {
    this.slots = Array.from({ length: Math.max(1, size) }, () => null);
    this.made = this.slots.map(() => null);
  }

  private fallback(): Backend {
    this.inlineBackend ??= this.inline();
    return this.inlineBackend;
  }

  private start(): Promise<Backend> {
    return this.spawn().then(
      (port) => (this.closed ? (port.terminate?.(), this.fallback()) : new WorkerBackend(port, this.checkpoint)),
      () => this.fallback(),
    );
  }

  private alive(b: Backend): boolean {
    return !(b instanceof WorkerBackend) || !b.dead;
  }

  private anchorWorker(): Promise<Backend> {
    const p = this.anchorSlot;
    if (p) {
      return p.then((b) => {
        if (this.alive(b)) return b;
        if (this.anchorSlot === p) this.anchorSlot = null;
        return this.anchorWorker();
      });
    }
    this.anchorSlot = this.start();
    return this.anchorSlot;
  }

  private worker(): Promise<Backend> {
    let best = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const b = this.made[i];
      if (!this.slots[i] || (b && !this.alive(b))) {
        const p = this.start();
        this.slots[i] = p;
        this.made[i] = null;
        p.then((x) => {
          if (this.slots[i] === p) this.made[i] = x;
        });
        return p;
      }
      const load = b instanceof WorkerBackend ? b.pending : b ? 0 : Infinity;
      const bestLoad = best < 0 ? Infinity : this.made[best] instanceof WorkerBackend ? (this.made[best] as WorkerBackend).pending : 0;
      if (best < 0 || load < bestLoad) best = i;
    }
    return this.slots[best]!;
  }

  itemRequest(...a: Parameters<Backend['itemRequest']>) {
    return this.worker().then((b) => b.itemRequest(...a));
  }
  itemVerify(...a: Parameters<Backend['itemVerify']>) {
    return this.worker().then((b) => b.itemVerify(...a));
  }
  stateRequest(...a: Parameters<Backend['stateRequest']>) {
    return this.worker().then((b) => b.stateRequest(...a));
  }
  stateVerify(...a: Parameters<Backend['stateVerify']>) {
    return this.worker().then((b) => b.stateVerify(...a));
  }
  logsVerify(...a: Parameters<Backend['logsVerify']>) {
    return this.worker().then((b) => b.logsVerify(...a));
  }
  anchorRestore(...a: Parameters<Backend['anchorRestore']>) {
    return this.anchorWorker().then((b) => b.anchorRestore(...a));
  }
  anchorBootstrap(...a: Parameters<Backend['anchorBootstrap']>) {
    return this.anchorWorker().then((b) => b.anchorBootstrap(...a));
  }
  anchorUpdates(...a: Parameters<Backend['anchorUpdates']>) {
    return this.anchorWorker().then((b) => b.anchorUpdates(...a));
  }
  anchorStart(...a: Parameters<Backend['anchorStart']>) {
    return this.anchorWorker().then((b) => b.anchorStart(...a));
  }
  anchorVerify(...a: Parameters<Backend['anchorVerify']>) {
    return this.anchorWorker().then((b) => b.anchorVerify(...a));
  }

  close(): void {
    this.closed = true;
    for (const p of [this.anchorSlot, ...this.slots]) p?.then((b) => b.close(), () => undefined);
    this.inlineBackend?.close();
  }
}
