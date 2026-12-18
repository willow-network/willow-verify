# @willow-network/rpc

A drop-in verifying client for Willow's verifiable RPC: a viem transport and an ethers v6 provider. For every
request it fetches a proof, verifies it, and returns the standard JSON-RPC response built from the
proven data alone.

```ts
import { createPublicClient } from 'viem';
import { mainnet } from 'viem/chains';
import { willowTransport } from '@willow-network/rpc/viem';

const client = createPublicClient({ chain: mainnet, transport: willowTransport({ chainId: 1, key }) });
await client.getBalance({ address }); // verified against Ethereum's validators, or it throws
```

```ts
import { WillowProvider } from '@willow-network/rpc/ethers';
const provider = new WillowProvider({ chainId: 8453, key });
```

```ts
import { createVerifier } from '@willow-network/rpc';
const willow = createVerifier({ chainId: 1, key });
await willow.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }); // EIP-1193
```

ESM and CommonJS; Node 18 and later, evergreen browsers, and Cloudflare Workers (below). The verifiers
run off the main thread: worker threads in Node, Web Workers in browsers.

## Public API

`createVerifier(options)` returns `{ chainId, request({method, params}), close() }`.
`willowTransport(options | verifier)` is a viem `custom()` transport; viem's own retries default
to 0, so a failed verification is never asked again. `new WillowProvider(options)` extends ethers'
`JsonRpcApiProvider`, with `staticNetwork` set to the chain and batches of up to 100.

**Options:**

| Option | Default | |
| :--- | :--- | :--- |
| `chainId` | required | 1; 8453, 10, 130, 57073, 1868, 7777777, 480, 42161, 4663 (anchored on Ethereum); 42220, 196, 5000, 747474 (anchored on Ethereum by their claims; no newest block yet); 11155111, 11155420, 84532, 1301, 763373, 421614, 46630 (on Sepolia); 56 (on BNB's validators); 137 (Polygon PoS's checkpoints on Ethereum: transactions, receipts and logs, not block hashes or state) |
| `key` | `public` | the API key; the public path serves blocks, transactions, receipts, logs and fees, not state |
| `url` | `https://api.willow.tech/v1/rpc/{chainId}/{key}` | |
| `lightClientUrl` | `url` with chain 1 | Ethereum's route, for the light client |
| `minLevel` | `signed` | `signed`, `committed` or `final`: the lowest anchor a response may rest on |
| `unverifiable` | `throw` | `flag` returns a value that can't be verified, marked in `onVerification` |
| `onVerification` | none | one event per response (below) |
| `headMaxAgeMs` | Ethereum 12000, L2 2000 | how long the newest block counts before it is anchored again (Ethereum at the proposer level: until the next slot's block is due); the held head serves every request while its refresh runs, and the refresh starts ahead of time |
| `ethereumHead` | `proposer` | Ethereum's newest block: `proposer` takes it signed by its slot's proposer as soon as Willow has it, where the route serves that (below); `committee` waits for the sync committee to sign it, a slot later |
| `l2Tags` | `node` | `safe` and `finalized` on an OP Stack or Arbitrum chain: `node` leaves them the node's tags, which don't verify (`tag`); `claims` takes them from the chain's claims on Ethereum, verified (below) |
| `maxHeadAgeSec` | 600 | how old the newest block Willow anchors may be |
| `checkpoint` | the shipped one | the light client's start `{root, slot}` |
| `checkpointUrl`, `beaconApis` | Willow's `checkpoint.json`; two beacon APIs in Node | a newer start once the shipped one is 29 days old: at least one beacon API confirms it and none disagrees (one that fails or has no header for that slot is skipped). A client reads `checkpoint.json` only for the one light client its chain is anchored by, and only once that light client's shipped start is old (below each start) |
| `sepoliaCheckpoint` | the shipped one | Sepolia's light client's start `{root, slot}` (Sepolia and the testnets); `checkpoint.json`'s `sepolia` once the shipped one is 29 days old |
| `berachainStart`, `cometApis` | the shipped one; two CometBFT APIs on Berachain (browsers too: a Content-Security-Policy must allow `berachain-beacon-rpc.publicnode.com` and `rpc.berachain.com`) | Berachain's light client's start `{height, hash, time}`, a CometBFT header; `checkpoint.json`'s `berachain` once the shipped one is 6 hours old (the verifier refuses a day), when at least one CometBFT API has that header hash and none another. A client running past its start's life takes `checkpoint.json`'s newer one |
| `bnbStart` | the shipped one | BNB's light client's start `{number, hash, time}`, an epoch block; `checkpoint.json`'s `bnb` once the shipped one is a day old (the verifier refuses 7; a cold client walks every epoch since its start) |
| `storage` | localStorage, or `~/.cache/willow-rpc/` in Node | where the light client's committees are kept (verified again when read); `false` for none |
| `worker` | true (false with `verifiers`) | verify off the main thread: worker threads in Node, Web Workers in browsers; the light client on a worker of its own |
| `workers` | Node 2, browsers 1 | workers for the other verifiers, besides the light client's; each call goes to the least busy |
| `batchWindowMs` | 0 | requests made in one turn of the event loop go out as one batch; a number: those within that many ms |
| `fetch` | global fetch | every request goes through it (an anonymizing network's fetch, say); one passed in is asked for gzip, and a body it hands back still gzipped is decoded |
| `longLogRanges` | `unproven` | `eth_getLogs` over more than 8 blocks: `unproven` returns the server's `eth_getLogs` at once, marked `unverifiable` (kind `logs-range`) in its event whatever `unverifiable` says; `proven` asks for Willow's log proof and waits up to `logsTimeoutMs` |
| `verifiers` | the package's wasm builds | the verifier modules (below), injected (tests, other builds) |
| `logsTimeoutMs` | 120000 | how long `eth_getLogs` waits for Willow to prove blocks |
| `acceptQuote` | `false` | a log proof whose charge needs an accept (below): `false` passes Willow's refusal on with its quote; `true` accepts every one; a function `(quote) => boolean \| Promise<boolean>` is shown the quote and accepts when it returns true |
| `anchorWaitMs` | 36000 | how long a request waits for the anchor of a block newer than the newest one anchored (below) |

**What each method is verified by:**

| Method | Proof |
| :--- | :--- |
| `eth_getBlockByNumber`, `ByHash`, `eth_getBlockTransactionCountBy*` | `willow_getBlockProof`, cached by hash |
| `eth_blockNumber` | the anchored head, as `latest` (cached as above): `willow_getBlockAnchor ["latest"]` |
| `eth_getBalance`, `eth_getTransactionCount`, `eth_getCode`, `eth_getStorageAt`, `eth_getProof` | `willow_getStateProof`; reads of one account at one block go as one proof; code is cached by code hash |
| `eth_call`, `eth_estimateGas` (Ethereum; OP stack: Unichain, OP Mainnet, Ink, World Chain, Soneium; Arbitrum: Robinhood Chain, Arbitrum One) | `willow_getCallProof`, `willow_getEstimateGasProof`, with the call's state and block overrides: the client lays them over the proven state itself; Robinhood Chain's estimate is the search Nitro runs (`nitro-v3.12.2-estimate`). Where a route serves no call proofs for a chain (Arbitrum One's are not served everywhere yet), they are refused (-32601) and the request is unverifiable (`not-on-plan`) |
| `eth_gasPrice`, `eth_maxPriorityFeePerGas`, `eth_blobBaseFee` | one `willow_getFeeProof` at the head (formula `willow-fee-v1`); on Ethereum the client puts that proof together from the four blocks' `willow_getBlockProof`s, each fetched once, so a new head costs its own block |
| `eth_feeHistory` | `willow_getFeeHistoryProof`, in proofs of 16 blocks when rewards are asked for |
| `eth_getTransactionByHash`, `ByBlock*AndIndex`, `eth_getTransactionReceipt`, `eth_getBlockReceipts` | the shipped transaction and receipt proofs; an unknown hash is `null` |
| `eth_getLogs` | up to 8 blocks: two blocks or more go by their headers first (`willow_getFeeHistoryProof` without rewards, on chains with fee proofs), the newest anchored and the rest through parent hashes; then `willow_getBlockReceiptsProof` of only the blocks whose `logsBloom` may hold a match (a bloom has no false negatives: a block it rules out holds no match), read for their logs alone. One block, or a chain without header proofs: every block's receipts. More than 8 blocks: see `longLogRanges` (`proven`: `willow_getLogsProof`, plans with log proofs, its proof jobs waited for) |
| `debug_traceTransaction`, `debug_traceBlockByNumber`, `debug_traceBlockByHash`, `trace_block`, `trace_transaction`, `trace_replayBlockTransactions`, `trace_replayTransaction` (Ethereum, Unichain) | `willow_getTraceProof [method, params]`: the block run here over the proven parent state, every transaction checked against its receipt, the trace written by the server's own tracers (`trace-verify`) |
| `debug_traceCall`, `trace_call` (Ethereum) | `willow_getTraceProof [method, params]`: a call proof's witness at the block the client resolved; the call run here as `eth_call` runs it, under the caller's overrides, traced by the same tracers |
| `trace_filter` (Ethereum, Unichain) | `willow_getTraceProof` of `trace_block` per block (at most 16), filtered here, the range anchored from its newest block through parent hashes |
| `eth_sendRawTransaction` | none: the hash is computed here from the bytes and must be the server's |
| `willow_quoteLogsProof` | none: Willow's quote for a log proof over a range (below), a price and not chain data, returned as sent and marked `unverifiable` (kind `quote`) in its event whatever `unverifiable` says |
| `eth_newFilter`, `eth_newBlockFilter`, `eth_getFilterChanges`, `eth_getFilterLogs`, `eth_uninstallFilter` | served here over the verified methods; a block filter returns at most 2,000 blocks a poll (`BLOCK_FILTER_MAX`), oldest first, the next poll going on from there |
| `eth_chainId`, `net_version`, `net_listening`, `net_peerCount`, `web3_clientVersion`, `eth_syncing`, `eth_accounts` | served here; one `eth_chainId` at start must name the configured chain |

Every proven block is anchored, at `minLevel` or above, by one of three light clients in the anchor
module: Ethereum's (Ethereum and the L2s that settle on it), Sepolia's (Sepolia itself, as Ethereum, and the
testnets; its data on the chain's own route) and BNB's validator set (BNB Smart Chain, on its own route; its `latest` is its
newest finalized block, so it is served at any `minLevel`; a block only sealed counts as `signed` for
10 minutes). `latest` (and `pending`, or no block) is the anchored head, as Helios reads it: the
newest block the light client has seen signed, not the server's newest; `finalized` on Ethereum is
the light client's finalized block; `safe` on Ethereum is refused, as the server refuses it. The
pending nonce is the proven one, or one past this client's own last sent nonce, never a server's.

**An L2's `safe` and `finalized`.** An L2 node's `safe` and `finalized` say how far its batches
are on Ethereum, which no proof here covers, so by default (`l2Tags: "node"`) they are unverifiable
(`tag`). With `l2Tags: "claims"` they come from the chain's claims on Ethereum, the levels its
blocks are anchored at. `finalized` is the block of the newest claim valid on Ethereum: the OP
Stack dispute game registry's anchor game, Arbitrum's latest confirmed assertion
(`willow_getBlockAnchor ["final"]`, level `final`). `safe` is the block of the proposer's newest
standing claim: its newest game or assertion (`["committed"]`, level `committed`). Both are
verified as any block is, and the level is checked: a `finalized` anchored only `committed` fails
(`anchor-head`). They run well behind the node's tags: `finalized` by the dispute window and then
some (days), `safe` by the proposer's interval (an hour or more). A claim block is held for a
minute before it is asked for again, and never moves back while held. That the claim is the
newest is the server's choice; that the block is the claim's, at that level, is verified. They are
served on Base, OP Mainnet, Unichain, Ink, Soneium, Zora, World Chain, Celo, X Layer, Arbitrum One,
Robinhood Chain and their testnets. Elsewhere `l2Tags: "claims"` changes nothing: the tags stay the
node's, unverifiable (`tag`). On those chains, with `unverifiable: "flag"` too, a claim that can't be
anchored throws rather than take the node's tag, which means another block. The block must be the
claim's own (`anchorBlock`): a block below it, reached through its history, fails (`anchor-head`).

**Log proofs that need an accept.** A key whose plan is billed pays a flat price per block for a
log proof, and Willow asks before it charges a range whose unpaid blocks cost more than $10 (on
Ethereum, more than 500 blocks): `willow_getLogsProof` is refused with -32602, `data.status`
`quote`, and the quote in `data.quote` (`LogsProofQuote`: blocks proven, being proven and fresh,
the price, `amountMicros` charged, the GPU time and `estimatedSeconds`, `acceptRequired`). By
default (`acceptQuote: false`) that refusal passes on to the app. `acceptQuote: true` sends
`"acceptQuote": true` with every log proof request; a function is shown the quote and, when it
returns true, the request goes again with it, the wait for the proof (`logsTimeoutMs`) starting
then. An `eth_getLogs` filter with `acceptQuote: true` accepts for that request alone. Once
accepted, the range's re-asks while its proof jobs run carry the accept too. To price a range
first, ask `willow_quoteLogsProof` with the same filter: it queues and charges nothing. An accepted
request an account can't pay is refused as Willow sends it: an HTTP 402 (an x402 payment request)
is a `WillowRpcError` whose message carries Willow's reason ("payment required: ... this API key's
balance is ...") and whose `data` is the 402's body.

**The newest block.** The sync committee signs Ethereum block N only in slot N+1, and Willow's RPC
serves state at its own node's newest block, a slot ahead of it. With `ethereumHead: "proposer"`
(the default) the client asks for that block at the proposer level, `willow_getBlockAnchor
["latest" | n, {"proposer": true}]`: the block is signed by the validator scheduled to propose its
slot, and it extends the head the committee signed. The slot's proposer and its key are proven
under the state root of a header the committee signed (since Fulu the beacon state holds its
epoch's and the next epoch's proposers, EIP-7917), its BLS signature over the beacon block is
verified, and the block's body root binds its execution block. That is one validator's signature:
level `signed`, path `proposer`, as an L2's newest block rests on its sequencer's signature. It is
not final: a reorg can leave the block out, and a proposer who signs two blocks for one slot can
be slashed. A route that serves no proposer anchor (or one this build can't check) gets the
committee's signed head instead, and the client does not ask it again for a minute.
`ethereumHead: "committee"` never asks. A request that names a block newer than either by number
waits for its anchor: while `willow_getBlockAnchor [n]` says `waiting`, it is asked again every
`waitMs.anchor` (else the server's `retryAfterSeconds`, else 4 s) until `anchorWaitMs` (default
36 s, three slots) has passed; then the request fails as unverifiable (-32099, `anchor-waiting`).

**Cost per request.** Proofs and anchors are verified on worker threads, so a verification never
stalls the app's thread. An anchor is a few milliseconds of CPU: a sync committee's keys are
decompressed once per period, the signers' key is the committee's aggregate less the non-signers'
(as the consensus specs compute it), and a signature verified once is not verified again, so the
anchors of one slot share one pairing. Restoring kept committees costs one pairing per period
kept. State, calls and receipts at a block named by number ask for its anchor with the proof, in
parallel; a block at most 64 below the newest anchored block, on a chain with fee proofs, is
anchored instead through one proof of the headers between them (`willow_getFeeHistoryProof`
without rewards, linked by parent hashes), with no anchor of its own.

**Errors.** Every error has `code`, `message` and `data`. Decide by `data.kind`, never by the
message.

- **`WillowVerificationError`, code -32098.** A proof failed: the server lied or Willow has a
  bug. Never passed through, also under `unverifiable: "flag"`.
- **`WillowUnverifiableError`, code -32099.** A value the client can't verify, under
  `unverifiable: "throw"`. With `flag`, the server's value is returned and the event says why.
  The server has no filters: a log filter's logs fall back to the server's `eth_getLogs` over
  the same blocks, and anything else a filter can't verify (a block filter's blocks) is raised
  under either setting.
- **`WillowRpcError`**, any other code: a server refusal passed through as sent, the client's own
  refusal of bad params or options (-32602, such as a `chainId` over 32 bits), or a verified
  revert (code 3, with its data) the client computed itself.

| `data.kind` | Error | Meaning |
| :--- | :--- | :--- |
| `header`, `wrong-block`, `wrong-chain`, `transactions`, `receipts`, `withdrawals`, `uncles`, `missing`, `wrong-item`, `broken-link`, `wrong-range`, `body`, `unknown-formula`, `malformed` | -32098 | a block, fee or item proof failed (the items module's `fault`) |
| `account`, `slot`, `code`, `history`, `missing-read`, `outcome`, `estimate`, `algorithm`, `limits` | -32098 | a state, call or estimate proof failed (the state module's `kind`) |
| `logs` | -32098 | a log proof failed |
| `rejected` | -32098 | a proof failed in a verifier build without `fault` |
| `anchor-rejected`, `anchor-malformed` | -32098 | the anchor's data failed verification |
| `anchor-mismatch` | -32098 | Ethereum proves another hash for that block |
| `anchor-head` | -32098 | `latest` or `finalized` anchored by the wrong path, or an L2 claim (`l2Tags: "claims"`) below its tag's level |
| `batch` | -32098 | a batch response without, or with twice, an item asked for |
| `tx-hash` | -32098 | the server's transaction hash is not the hash of the bytes |
| `internal` | -32098 | a verifier failed to run (a trap): fail closed |
| `tag` | -32099 | `safe` or `finalized` on an L2 under `l2Tags: "node"`: the block verifies, the tag's meaning does not |
| `method` | -32099 | a value from a method with no proof (a call or overrides the verifier doesn't run, such as `movePrecompileToAddress`; `eth_call` on an L2 without call proofs; any method not above) |
| `not-on-plan` | -32099 | the proof method is not served for this key or path (-32601) |
| `logs-range`, `logs-timeout`, `logs-job-failed` | -32099 | `eth_getLogs` over more than 8 blocks: the server's logs under `longLogRanges: "unproven"` (always returned, marked `unverifiable`), or no log proof under `proven` |
| `no-verifier` | -32099 | a verifier module is missing from this build |
| `anchor-level` | -32099 | the block is anchored below `minLevel`, or an L2 `latest` above `signed` |
| `anchor-covers` | -32099 | the block's anchor covers its transactions and receipts roots, not its hash (Polygon PoS): blocks, state, calls, fees, ranges by log proof and `latest` |
| `anchor-waiting` | -32099 | the block's anchor was still waiting for the light client after `anchorWaitMs` |
| `anchor-stale-head`, `anchor-not-covered`, `anchor-declined`, `anchor-disputed`, `anchor-unreachable`, `anchor-stale-checkpoint`, `anchor-unknown-fork`, `anchor-refused` | -32099 | the block can't be anchored now; a replayed or stale head lands here, as no forged value can |

Absences and refusals pass through as they are: `null` receipts and transactions, every JSON-RPC
error (`eth_call` and `eth_estimateGas` where Willow doesn't run them are -32601), and provider errors from
`eth_sendRawTransaction`.

**Events** (`onVerification`): `{method, status, chainId, block?, level?, kind?, detail?, flags?,
unproven?, ms}`. `status` is `verified`, `local`, `absent`, `refused`, `unverifiable` (passed under
`flag`) or `failed`. `unproven` lists the fields the proofs do not cover, left out of the response
(for example Nitro's `gasUsedForL1`, a log proof's block and transaction hashes, and on Polygon PoS
every `blockHash`: its checkpoints prove a block's transactions and receipts, not its hash).

## Cloudflare Workers

Workers compile no wasm at run time and import no module by URL, so the package's own modules don't
load there (`no-verifier`). Import the wasm as modules (wrangler compiles `.wasm` imports when it
bundles) and pass them with `compiledModules`; a Worker's bundle holds only the modules it imports:

```ts
import { compiledModules, createVerifier } from '@willow-network/rpc';
import * as items from '@willow-network/rpc/wasm/items.js';
import itemsWasm from '@willow-network/rpc/wasm/items_bg.wasm';
import * as anchor from '@willow-network/rpc/wasm/anchor.js';
import anchorWasm from '@willow-network/rpc/wasm/anchor_bg.wasm';

const verifiers = compiledModules({ items: { glue: items, wasm: itemsWasm }, anchor: { glue: anchor, wasm: anchorWasm } });

export default {
  async fetch(request: Request, env: { WILLOW_KEY: string }) {
    const willow = createVerifier({ chainId: 8453, key: env.WILLOW_KEY, verifiers });
    try {
      return Response.json(await willow.request({ method: 'eth_getBlockByNumber', params: ['latest', true] }));
    } finally {
      willow.close();
    }
  },
};
```

- **Modules:** `anchor` always; `items` for blocks, transactions, receipts, fees and `eth_getLogs` over
  up to 8 blocks; `logs` (`verifier.js`) and `openvm` for log proofs (`longLogRanges: "proven"`);
  `state` for state, calls and traces. Gzipped, as Workers count a bundle: `anchor` 0.70 MB, `items`
  0.31, `verifier` 0.29, `openvm` 0.32, `state` 1.86 (the free plan's limit is 3 MB).
- **One client per request.** A client kept across a Worker's requests breaks: a promise of its still
  pending when a request ends (its refresh of the newest block, for one) can never settle in a later
  request, and every request that waits on it fails. A client kept in a Durable Object works across
  the object's requests, and verifies its light client once.
- **CPU** (measured on an Apple M2). A new client verifies its light client first: 70 to 180 ms,
  whether it bootstraps or restores from `storage`. Then each block's anchor, 13 to 50 ms, and its
  proofs: an Ethereum block of 190 to 360 transactions 70 to 165 ms in full, its receipts 95 to 170;
  a Base or Arbitrum One block 2 to 12 ms, its receipts 1 to 18. That is over the free plan's 10 ms
  per request.
- **TypeScript:** the glue has no types of its own; `declare module '@willow-network/rpc/wasm/*';`
  types it and the `.wasm` imports.

## Stellar

```ts
import { createStellarVerifier } from '@willow-network/rpc/stellar';
const stellar = createStellarVerifier({ key });
await stellar.request({ method: 'getEvents', params: { startLedger, filters } }); // verified, or it throws
```

`createStellarVerifier(options)` returns `{ request({method, params}), close() }`: stellar-rpc's
JSON-RPC methods, params by name, each result as SDF's stellar-rpc writes it (base64 XDR) and
built from proven data. It talks to `https://api.willow.tech/v1/rpc/stellar/{key}` and verifies
in the `stellar` wasm module, in the calling thread. Stellar needs a key: it has no keyless path.

**How a ledger is verified.** For each range of ledgers a response covers, the client asks
`willow_getLedgerProof {startLedger, endLedger, transactions}` for bundles of at most 64 ledgers
(16 with transaction sets), cached by ledger, and the module checks, with no ZK proof, what a Stellar light client checks:

1. **Consensus.** A quorum of the pinned Tier-1 quorum set signed SCP `EXTERNALIZE` for the slot
   after the bundle's last ledger, whose value names that ledger's hash as its previous ledger.
   The envelopes come from SDF's history archive.
2. **Header chain.** Each header hashes to its ledger's hash and names the one before it.
3. **Results.** Each ledger's `TransactionResultSet` hashes to the header's `txSetResultHash`:
   every transaction's hash, result, fee and status, in application order.
4. **Soroban events.** One `InvokeHostFunctionSuccessPreImage` per successful `InvokeHostFunction`
   hashes to the hash its result commits: its contract events and return value.
5. **Transactions** (when asked): the transaction set hashes to the header's `txSetHash`, and its
   envelopes are the results' transactions, one for one.

**Trust.** The quorum set every Tier-1 validator declares, compiled into the module: 10
organisations of 3 validators, 7 of 10 needed, each organisation counting when 2 of its 3 sign
(sha256 `040355b7…841d`, `pinnedQuorumSet()`). An anchor whose signers declare another set
reports its hash as `nextQuorumSetHash`; after checking a handoff, pass the new set as
`trustedQuorumSet` (base64 `ScpQuorumSet` XDR).

**What each method returns:**

| Method | Verified by | Left out (Stellar's header does not commit to it) |
| :--- | :--- | :--- |
| `getLatestLedger` | the newest ledger the client can anchor (option `latest`, below) | `metadataXdr` |
| `getLedgers` | a bundle per 64 ledgers of the page; `hash`, `sequence`, `ledgerCloseTime`, `headerXdr` must equal the server's | `metadataXdr` |
| `getTransaction` | its ledger's bundle with the transaction set: the transaction at `applicationOrder` must have the hash asked; `status`, `resultXdr`, `envelopeXdr`, `feeBump`, `ledger`, `createdAt` must equal the server's; a Soroban success's `events.contractEventsXdr` too, and its proven `returnValueXdr` is added | `resultMetaXdr`, `diagnosticEventsXdr`, `events.transactionEventsXdr` (fee events), a classic transaction's `events.contractEventsXdr` |
| `getTransactions` | as `getTransaction`, for every ledger the page covers: the page must be every transaction from its start to its cursor, none left out or added | as `getTransaction` |
| `getEvents` | every ledger the page covers (from its start to its cursor): every proven Soroban event matching the filters must be in the response and equal, field for field | fee events, classic operations' events (CAP-67), and any event not at a successful invocation's place: left out of the response (`dropped` in the event) |
| `getHealth`, `getNetwork`, `getVersionInfo` | passed through as the server's own description (`status: "unproven"`); `getNetwork`'s passphrase must be pubnet's | |
| `getLedgerEntries`, `simulateTransaction`, `sendTransaction` | refused (-32601): a single ledger entry can't be proven (`bucketListHash` commits to whole buckets), and the server does not serve them | |
| any other method | unverifiable (`method`) | |

Every response also passes through the server's own range (`latestLedger`, `oldestLedger` and
their close times), listed in `unproven`. With `unverifiable: "flag"`, the left-out fields and
events are kept and flagged (`unprovable`). `xdrFormat: "json"` is unverifiable.

**Completeness.** A page covers from its start (`startLedger`, or just after `pagination.cursor`)
to its returned cursor, as stellar-rpc defines it: a full page ends at its last item, otherwise at
the end of the last ledger scanned. Everything proven in that span must be in the page. The client
never verifies more than `maxScanLedgers` ledgers for one page: it asks getEvents for no more (an
`endLedger`, when the request names a `startLedger`), and cuts a longer page at a ledger's end,
moving its cursor back. Pagination stays correct: the next page starts where the verified one ends.

**The newest ledgers.** SCP messages reach the history archive once per 64-ledger checkpoint
(about every 6 minutes), and a ledger is anchored by the next slot's, so the newest ledgers,
typically 1 to 6 minutes' worth, can't be anchored yet. Then:

- `getLedgers`, `getTransactions` and `getEvents` end the page at the newest anchored ledger, its
  cursor there, and the next page picks up from it (under `flag`: the rest is kept, flagged
  `pending`). A page with nothing anchored is empty, its cursor unchanged.
- `getLatestLedger` returns the newest anchored ledger (`latest: "anchored"`, the default); the
  event's `serverLatest` and `behind` say how far it trails the server's. `latest: "tip"` returns
  the server's latest once it is anchored.
- `getTransaction` (and `latest: "tip"`) wait for the ledger's anchor, asking every `waitMs`, up to
  `anchorWaitMs`; then the value is unverifiable (`pending`).

A bundle without an anchor is never read. A NOT_FOUND transaction is unverifiable (`not-found`):
absence over the server's retention window is not provable.

**Options:**

| Option | Default | |
| :--- | :--- | :--- |
| `key` | `public` | the API key |
| `url` | `https://api.willow.tech/v1/rpc/stellar/{key}` | |
| `unverifiable` | `throw` | `flag` returns what can't be verified, marked in `onVerification` |
| `onVerification` | none | one event per response (below) |
| `latest` | `anchored` | getLatestLedger: the newest anchored ledger, or (`tip`) the server's once anchored |
| `anchorWaitMs` | 420000 (`throw`), 0 (`flag`) | how long a ledger newer than the newest anchored one is waited for |
| `waitMs` | 15000 | between asks while waiting |
| `maxScanLedgers` | 128 | most ledgers one page is verified over |
| `trustedQuorumSet` | the pinned Tier-1 set | base64 `ScpQuorumSet` XDR, after a handoff |
| `verifiers` | the package's wasm builds | `{stellar}`, injected (tests, other builds) |
| `fetch`, `batchWindowMs` | global fetch, 5 | |

**Events:** `{method, status, network: "stellar", ledger?: {sequence, hash}, anchor?, ledgers?:
{from, to}, serverLatest?, behind?, kind?, detail?, flags?, unproven?, dropped?, ms}`. `anchor`
is the newest bundle's: `{ledger, hash, quorumSetHash, nextQuorumSetHash, signedEntries,
totalEntries, signers, source}`. Errors are the same three classes as above; `data.kind`:

| `data.kind` | Error | Meaning |
| :--- | :--- | :--- |
| `ledger-proof` | -32098 | a bundle failed: SCP signatures, header chain, results, events or transaction set |
| `ledger-mismatch` | -32098 | the server's ledger (hash, close time, header) is not the proven one |
| `transaction-mismatch` | -32098 | a transaction field is not the proven one, or the transaction is not where the server says |
| `transactions` | -32098 | a getTransactions page leaves out or adds a transaction |
| `event-missing`, `event-extra`, `event-mismatch` | -32098 | a proven event matching the filters is left out; an event at a Soroban invocation's place is not proven or does not match the filters; an event differs |
| `page` | -32098 | a page out of order, outside its own cursors, or malformed |
| `wrong-network` | -32098 | getNetwork names another network |
| `internal` | -32098 | the verifier failed to run: fail closed |
| `pending` | -32099 | the ledger is not anchored yet (after `anchorWaitMs`) |
| `not-found` | -32099 | getTransaction NOT_FOUND |
| `unprovable` | flag only | a field or event the header does not commit to, kept |
| `proof-refused`, `no-verifier`, `method`, `json-format` | -32099 | no proof served, no `stellar` module, a method without proof, `xdrFormat: "json"` |

## Tests

`npm test` runs the client against a mock server built from recorded fixtures (`test/fixtures/`)
with mock
verifiers (`test/support/mock-verifiers.ts`). They verify the chain, the header against its hash
and number, the block asked for, the fee headers' links and a stand-in anchor signature for real,
and the rest by equality with the fixtures, reporting the real modules' failure kinds.

With `WILLOW_VERIFY_DIST` set to a verify page build, the real anchor module runs on the saved anchor
fixtures, and the real items module on the shipped transaction and receipt proofs.

`test/lying.test.ts` is the lying server: a proxy that applies one mutation from a table
(`test/support/mutations.ts`) to a response. It also runs against the live server:
`WILLOW_LIVE_URL=https://api.willow.tech WILLOW_KEY=… WILLOW_VERIFY_DIST=…`.

`test/quote.live.test.ts` asks the live server for a log proof's quote and its accept, with a
billed key (nothing is verified and no proof is fetched): `WILLOW_QUOTE_KEY=…` (and
`WILLOW_LIVE_URL`, default `https://api.willow.tech`). Its accept test runs only with
`WILLOW_LIVE_ACCEPT=1`, for a key whose account can't pay the range's $10.24: Willow then refuses it
for the balance and charges nothing.

`test/stellar.test.ts` runs the Stellar client against a mock stellar-rpc over a made-up chain
with a fake Stellar module (`test/support/stellar-world.ts`), lying server included.
`test/stellar.real.test.ts` runs the real module against a live endpoint, 256 ledgers and the lying
server on real data: `STELLAR_WASM_DIR=<dir with stellar.js and stellar_bg.wasm, or a page build>
STELLAR_RPC_URL=https://api.willow.tech/v1/rpc/stellar/<key>`.

`npm run build` writes `dist/esm` and `dist/cjs`. The wasm modules go in `wasm/` as
`<name>.js` and `<name>_bg.wasm` (`items`, `state`, `anchor`, `verifier`, `openvm`, `stellar`), from the verify page's build
(`web/verify/build.sh`).

## Wasm verifier APIs

The client verifies in the same wasm modules as the verify page (`web/verify/build.sh`). Their JS
APIs are typed in `src/verifiers.ts`. Every method returns JSON text with `ok`, never throws a verdict, and is
decided by `kind` (and `fault`), never by `message`.

**Items module** (`items.js`, `willow-items-verify-wasm`). `new ItemVerifier(chainId)`, then
`request(kind, target)` and `verify(response)`. Block and fee kinds:

| kind | method | `target` | `verify` → `proven` |
| :--- | :--- | :--- | :--- |
| `block` | `willow_getBlockProof` | a block: number, 32-byte hash or `latest` | `eth_getBlockByNumber(n, false)` |
| `fees` | `willow_getFeeProof` | a block | `{eth_gasPrice, eth_maxPriorityFeePerGas, eth_blobBaseFee, baseFeePerGas, nextBaseFeePerGas, blockNumber, blockHash, formula}` |
| `feeHistory` | `willow_getFeeHistoryProof` | JSON text `[blockCount, newestBlock, rewardPercentiles]` | the `eth_feeHistory` result |

- `block(full)`: the last verified block proof rendered with or without every transaction
  object, `{ok, proven, unproven}`. Senders are recovered only when it is called with `true`.
- Every failure may carry `fault` (`header`, `transactions`,
  `withdrawals`, `uncles`, `wrong-block`, `wrong-chain`, `broken-link`, `wrong-range`, `body`, …).
  `kind` is one of (`rejected`, `malformed-input`, `invalid-request`, `internal`).
- `report.block` `{number, hash, timestamp, parentHash}` is the block to anchor: the proof's block,
  H for `fees`, the newest for `feeHistory`. `parentHash` (the header's, for every kind of both
  modules) lets the client anchor a range of blocks through parent hashes instead of one anchor
  each.
- With percentiles, a `feeHistory` proof covers at most 16 blocks on chains with tips; a larger
  count is `invalid-request`.

**State module** (`state.js`, `willow-state-verify-wasm`, `zkvm/logset-guest/state-wasm`,
over the `state-verify` crate). `new StateVerifier(chainId)`:

| kind | method | `target` (JSON text of the proof method's params) | `verify` → `proven` |
| :--- | :--- | :--- | :--- |
| `state` | `willow_getStateProof` | `[address, storageKeys, block, {"code": bool}]` | `{eth_getBalance, eth_getTransactionCount, eth_getCode, eth_getStorageAt[], eth_getProof}` |
| `call` | `willow_getCallProof` | `[call, block]` | `{result}` or `{error}` |
| `estimate` | `willow_getEstimateGasProof` | `[call, block]` | `{result}` or `{error}` |
| `trace` | `willow_getTraceProof` | `[method, params]` (a trace method a proof covers) | `{result}`: the trace method's response (`trace_verify::verify_trace`); the report adds `traced` and `algorithm` (`willow-trace-v1`) |

- `request(kind, target)` → `{ok, method, params}`; `verify(response)` → `{ok, report, proven}`
  with `report.block` `{number, hash, timestamp, parentHash}`; `compare(method, response)` →
  `{ok, result: {exact, differ}}` against another server's standard response.
- Failure kinds: `invalid-request`, `malformed`, `unsupported`,
  `wrong-chain`, `header`, `wrong-block`, `limits`, `account`, `slot`, `code`, `history`,
  `missing-read`, `outcome`, `estimate`, `algorithm`, `internal`.

**Anchor module** (`anchor.js`): Ethereum's light client and the L2 anchors; `sequencer` results
carry `anchorTime`.
**Logs module** (`verifier.js`) and **OpenVM module** (`openvm.js`): log proofs.

**Stellar module** (`stellar.js`, `willow-stellar-verify-wasm`, `crates/stellar-verify-wasm`, over
`crates/stellar-rpc-verify`). Functions, no class:

- `verifyLedgerBundle(response, trustedQuorumSet?)`: a `willow_getLedgerProof` response body (or
  the bundle alone) → `{ok, verified: {network, anchor, ledgers}}`, each ledger as
  `stellar-rpc-verify`'s `verified_json` writes it (`sequence`, `hash`, `previousHash`,
  `closeTime`, `protocolVersion`, `headerXdr`, `headerHistoryXdr`, `transactionCount`,
  `transactions`, `events`) plus `invocations: [{tx, op, eventsXdr}]`, every successful
  `InvokeHostFunction`'s place and proven `ContractEvent`s. Failure kinds: `pending` (no anchor
  yet), `invalid`, `invalid-request` (the trusted set).
- `matchEvents(events, filters)` → `{ok, matches: boolean[]}`: getEvents filters, by the code the
  server filters with; `invalid-request` for filters it can't read.
- `pinnedQuorumSet()` → `{ok, xdr, hash, network, maxLedgers}`.

## License

MIT. `THIRD-PARTY-NOTICES.md` credits the MIT-licensed projects parts of the verifiers follow, with
their notices; `THIRD-PARTY-LICENSES.md` holds the licenses of the third-party code compiled into
`wasm/`.

## Patents

Willow Core, Inc. has patents pending on methods behind Willow's proofs. The MIT license covers using,
copying, changing and distributing this software. Nothing here grants a license under those patents
beyond that.
