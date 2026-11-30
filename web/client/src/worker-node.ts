// Node's worker entry (platform.ts spawnNodeWorker): the wasm verifiers on a worker thread.
import { parentPort } from 'node:worker_threads';
import { InlineBackend } from './backend.js';
import { packageModules } from './wasm.js';
import { serveBackend } from './worker-rpc.js';

if (parentPort) serveBackend(parentPort as any, (checkpoint) => new InlineBackend(packageModules(), checkpoint));
