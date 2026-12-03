# Changes

## 0.4.3

- **Log proofs from Lagoon need 0.4.3.** With OP's Lagoon upgrade, Willow's log proofs move to the
  OpenVM 2.1.0 programs (key entry 2 on Willow's verifier contracts): on Ethereum from block
  26,831,552, and on Base, OP Mainnet, Unichain, Ink, Arbitrum One and Robinhood Chain for blocks
  from 2027-01-11 16:00:01 UTC. 0.4.3 verifies proofs under the 2.1.0 programs' keys and keeps
  verifying those made under the 2.0.2 programs. 0.4.2 and earlier trust only the 2.0.2 keys, so
  they refuse every log proof made after the move.
- **Struct logs' `returnData`** (`enableReturnData`): a step where the last call returned nothing
  (or none has returned yet) carries no `returnData`, as geth and reth write it. 0.4.2 wrote `0x`.
- **Starting point:** ships Ethereum's checkpoint at slot 15,769,600 (2026-11-30, the same
  bootstrap at two beacon APIs).

## 0.4.2

- **OP Mainnet, Unichain and Ink after Upgrade 22.** Their `committed` and `final` anchors read the
  dispute game registry each chain's OptimismPortal names at the time, so games of the shared
  factory Upgrade 22 moves them to verify; a game still in the old registry counts as `final` only
  if it resolved before the move. OP's ZK dispute game (type 10) is accepted beside type 9.
- **Proposers pinned:** OP Mainnet's `0xc27b…5bE0` (its games since about 2026-11-18 were declined
  at `committed`; Upgrade 22 makes it Unichain's too) and Soneium's `0x49Cc…9B37` (its games since
  the rotation of 2026-11-19 were declined at `committed`). The old proposers stay pinned for the
  games they made.
- **OP-stack Lagoon blocks:** a block's post-execution transaction (type `0x7D`) and its receipt
  are checked against the block's roots, and calls after Lagoon run with its BLS12-381 gas caps.
- **Robinhood Chain calls at ArbOS 51** (blocks 0 to 64,714) run as Nitro runs them.
- **Ethereum's Gloas fork:** the light client, anchors and proposer-level heads read Gloas's
  formats (checked on Sepolia). They take effect with mainnet's fork epoch, set in a later release.
- **Parity `vmTrace` as erigon writes it.** In `trace_call`, `trace_replayTransaction` and
  `trace_replayBlockTransactions` with `vmTrace`, an op's `used` is now the gas left after it, `mem`
  appears only where the op wrote memory, and a halted op has `ex: null`. The proof format is
  unchanged (`willow-trace-v1`); 0.4.1 renders the previous `vmTrace` from it (`used` before the op,
  `mem` on every op).
- **Struct logs' `returnData`** (`enableReturnData`): a step carries the data the last call
  returned, as geth and reth write it, and `0x` where nothing has returned yet. 0.4.1 put the
  call's final return data on every step. Every other trace is unchanged.
- **Ethereum traces need 0.4.2.** Willow's servers now run the same EVM (revm 43) and prove the
  state a block reads. 0.4.1 also reads every account and slot a transaction's access list names
  before it runs, so it refuses (`missing-read`) the traces of a block whose access lists name
  state that no transaction reads.
- **Ethereum's Amsterdam (Glamsterdam) rules** for `eth_call`, `eth_estimateGas` and traces from
  mainnet's activation, set with its Gloas epoch; checked against Sepolia, on Amsterdam since
  2026-10-06.
- **Starting point:** ships Ethereum's checkpoint at slot 15,753,216 (2026-11-28, the same
  bootstrap at two beacon APIs).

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
