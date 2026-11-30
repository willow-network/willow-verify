# Changes

## 0.4.1

- **Robinhood Chain calls with 16 to 32 KB of data verify.** Nitro prices a call's L1 data by the
  length of Google's brotli output at quality 1, for a stand-in transaction (the call's data and
  about 125 bytes more). For stand-ins of 16,385 to 32,768 bytes the brotli crate the state module
  linked gave other lengths, so the module refused those `eth_call` and `eth_estimateGas` requests
  ("its L1 data's size after brotli ... isn't reproduced here"). It now links `vendor/brotli`,
  brotli 8.0.2 with the one change that makes its quality-1 output Google's, and those calls verify
  to Nitro's result. Calls of other sizes are priced as before.
- **OP-stack deposit receipts:** a Jovian deposit receipt's `blobGasUsed` is `0x0` on Unichain,
  Unichain Sepolia, Soneium, Swellchain, Ink, Ink Sepolia and OP Sepolia, as those chains' own RPCs
  report it (a deposit has no DA footprint). On the other OP-stack chains it's the footprint of the
  deposit's bytes, as before.
- **Starting point:** ships Ethereum's checkpoint at slot 15,728,640 (2026-11-25, the same
  bootstrap at two beacon APIs); it serves until 2026-12-24, then checkpoint.json's.

## 0.4.0

Speed: verifying now adds a few milliseconds to most requests, and nothing verified waits on the
app's thread.

- **Anchors cost a few milliseconds, not ~285 ms.** A sync committee's keys are decompressed once
  per period instead of on every anchor; the signers' key is the committee's aggregate less the
  non-signers' keys, as the consensus specs' own `process_sync_aggregate` computes it; and a
  signature verified once is not verified again, so every anchor of one slot shares one pairing.
- **Off the main thread in Node too.** `worker` now defaults to true in Node (worker threads) as
  in browsers. The light client runs on a worker of its own; the other verifiers on `workers`
  more (default 2 in Node, 1 in browsers), each call to the least busy.
- **Ethereum's newest block at once** (`ethereumHead`, default `proposer`). Where the route serves
  it, `latest` and a block named by number newer than the committee's signed head are anchored by
  the BLS signature of the slot's proposer, its index and key proven under a state root the sync
  committee signed (EIP-7917's proposer lookahead), the block extending the signed head. Level
  `signed`, path `proposer`: one validator's signature, as an L2's newest block by its sequencer;
  not final. Other routes: the committee's signed head, as before.
- **The held head serves while it refreshes.** A refresh starts ahead of the head's due time;
  requests wait for one only when a newer block is due and no check is under way or just done. A
  route's refusal of an anchor (a forwarder full for a moment) is not a verdict: the held head
  serves while it is young, and a block's anchor is asked again once.
  `eth_blockNumber` uses the held head like every other method (it re-anchored on every call).
- **State, calls and receipts at a block named by number** ask for its anchor in parallel with
  the proof (one round trip, not two). A block at most 64 below the newest anchored block, on a
  chain with fee proofs, is anchored through one proof of the headers between them instead, with
  no anchor of its own (Willow's anchor of a recent L2 block took 0.3-2.3 s to build, and often
  answered `waiting` on Robinhood Chain).
- **eth_getLogs over 2-8 blocks** reads the blocks' headers first and fetches the receipts of
  only the blocks whose `logsBloom` may hold a match; receipts are read for their logs alone (no
  sender recovered). Over 8 blocks: `longLogRanges` (default `unproven`) returns the server's
  `eth_getLogs` at once, marked `unverifiable` (`logs-range`) in its event; `proven` waits for
  Willow's log proof as before.
- **eth_gasPrice on Ethereum** puts its fee proof together from the four blocks' block proofs,
  each fetched once: a new head costs its own block, not four.
- **eth_getBlockReceipts** no longer renders every transaction object it does not return.
- **Cold start:** a light client's kept committees are restored only for the chain in use, in a
  few hundred milliseconds; `checkpoint.json` is read only for the light client the chain uses.
- **Starting point:** ships Ethereum's checkpoint at slot 15,695,872 (2026-11-20, the same root at
  two beacon APIs and Willow's checkpoint.json); it serves until 2026-12-19, then checkpoint.json's.
- **Batching:** `batchWindowMs` defaults to 0: requests made in one turn of the event loop share a
  batch (it added ~4 ms to every request at 5).
