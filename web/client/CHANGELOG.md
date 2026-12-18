# Changes

## 0.4.6

- **The OP Stack's next blob fee.** OP Stack headers keep `excessBlobGas` at 0, so 0.4.5 gave the
  next block's blob base fee as 1 on every OP Stack chain: the last `baseFeePerBlobGas` of
  `eth_feeHistory`, and `eth_blobBaseFee`, which on the OP Stack is that next block's price. Since
  Jovian, `blobGasUsed` holds the block's DA footprint, and OP Stack nodes price the next block's
  blobs from it with Prague's blob parameters (target 6, max 9, update fraction 5,007,716):
  EIP-4844's excess before the chain's Osaka fork (Karst on OP Mainnet, Unichain and Ink; Azul on
  Base), EIP-7918's from it. The `items` module now does the same, so the fees it verifies equal the
  nodes'. On OP Mainnet the next block's price is over 1 whenever a block's footprint is over about
  10.4M blob gas (2 to 11 wei in the blocks checked). Ethereum's is unchanged. Only `wasm/items*`
  changed; the other modules are 0.4.5's.

## 0.4.5

- **Log proofs that need an accept.** A billed key's log proof whose unpaid blocks cost more than
  $10 (on Ethereum, more than 500 blocks) is refused by Willow with its quote until the request
  carries `"acceptQuote": true`, and 0.4.4 never sent it, so such a range could not be proven
  through the client. The new `acceptQuote` option is `false` (the refusal passes on, -32602 with
  `data.status` `quote` and `data.quote`, as before), `true` (every log proof request accepts), or a
  function shown the quote that accepts by returning true; an `eth_getLogs` filter with
  `acceptQuote: true` accepts for that request alone. Once accepted, the re-asks while the range's
  proof jobs run carry the accept too.
- **`willow_quoteLogsProof`** returns Willow's quote for a range (`LogsProofQuote`: blocks proven,
  being proven and fresh, price, amount, GPU time, estimated wait), marked `unverifiable` (kind
  `quote`) in its event: a price, not chain data. 0.4.4 raised it as unverifiable (`method`) unless
  `unverifiable` was `flag`.
- **HTTP 402.** A request Willow refuses with an x402 payment request (an accepted log proof an
  account can't pay) carries Willow's reason in the error's message ("... responded HTTP 402:
  payment required: ... this API key's balance is $2.00") and the 402's body as its `data`; 0.4.4
  said only "responded HTTP 402". A request sent on its own (a log proof's parts) that got an HTTP
  error with a JSON body other than a JSON-RPC answer failed as a verification failure (`batch`,
  -32098); it is now that HTTP error (-32603), as in a batch.
- **Starting point:** ships Ethereum's checkpoint at slot 15,851,520 (2026-12-12, the same
  bootstrap at two beacon APIs). 0.4.4's (slot 15,769,600) is too old for its verifier from
  2026-12-29; a client then reads Willow's `checkpoint.json` for a newer one.

## 0.4.4

- **An L2's `safe` and `finalized`, verified (opt-in).** `l2Tags: "claims"` takes `finalized` on an
  OP Stack or Arbitrum chain as the block of its newest claim valid on Ethereum (the dispute game
  registry's anchor game, the Rollup's latest confirmed assertion; level `final`) and `safe` as
  that of its proposer's newest standing claim (level `committed`), both verified, from
  `willow_getBlockAnchor ["final"]` and `["committed"]` (README, "An L2's `safe` and
  `finalized`"). They run behind the node's tags: days for `finalized`, an hour or more for `safe`.
  The default, `l2Tags: "node"`, is unchanged: the tags are unverifiable (`tag`), as they stay on
  chains without claims on Ethereum (BNB, Berachain, Polygon PoS, Mantle) under `"claims"`. A
  server without these answers refuses them (`anchor-refused`).
- **Cloudflare Workers.** Workers compile no wasm at run time, so the package's own modules can't load
  there. `compiledModules` takes modules the platform compiled ahead (`import wasm from
  '@willow-network/rpc/wasm/items_bg.wasm'`), and `package.json` now exports `./wasm/*` so they can be
  imported by name (README, "Cloudflare Workers"). Where the package's modules can't be located, a
  request is now unverifiable (`no-verifier`, -32099); in Workers 0.4.3 failed it as `internal`
  (-32098, "Invalid URL string."), as if Willow's response had failed verification.
- **Log proofs that run past `toBlock`.** Willow proves logs in windows (on Base, 128 blocks), and a
  log proof may end at its window's last block, past the range asked for; the log verifier keeps only
  the range's logs and links every block to the last. 0.4.3 failed such a proof as `wrong-range`
  (-32098). The client now anchors the proof's last block, as the verify page does, and fails only a
  proof that ends before `toBlock`.
- **A `fetch` passed in asks for gzip.** An anonymizing network's fetch (tor-js, Nym) sends no
  `Accept-Encoding` of its own, so Willow's proofs came back uncompressed, 3 to 4 times larger (a block
  proof: 138,933 bytes against 34,040 gzipped). The client now asks for gzip through such a fetch, and
  decodes a body that comes back still gzipped (`content-encoding: gzip`, first bytes `1f 8b`, as
  tor-js returns it); a body the fetch already decoded passes as it came. The platform's own fetch is
  left as it was: a browser sets the header itself, and Node's asks for `br` too.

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
