













use crate::bls::{public_key, verify_one, ETH2_DST};
use crate::lc::{self, branch, dec, field, fixed, Finality, Header, LcHeader, LightClient};
use crate::{Failure, Kind};
use anchor_core::header::{compute_domain, compute_signing_root};
use anchor_core::schedule::{fork_at_slot, fork_version_bytes};
use beacon_cl_core::fork::{depth_for_gindex, state_position_gindex, verify_branch, ForkVersion};
use beacon_cl_core::ssz::{compose_gindex, merkleize, progressive_chunk_gindex, Bytes32};
use serde_json::Value;


pub const DOMAIN_BEACON_PROPOSER: [u8; 4] = [0; 4];
pub const SLOTS_PER_EPOCH: u64 = 32;


pub const LOOKAHEAD_GINDEX: u64 = 64 + 37;
pub const LOOKAHEAD_LEN: u64 = 64;
const LOOKAHEAD_CHUNKS: usize = 16;

pub const VALIDATORS_GINDEX: u64 = 64 + 11;
const REGISTRY_DEPTH: u32 = 40;

pub const MAX_BETWEEN: usize = 32;

fn rejected(message: impl Into<String>) -> Failure {
    Failure::new(Kind::Rejected, message)
}

fn bad(message: impl Into<String>) -> Failure {
    Failure::new(Kind::MalformedInput, message)
}



pub fn pubkey_gindex(index: u64) -> Option<u64> {
    (index < 1 << REGISTRY_DEPTH)
        .then(|| (((VALIDATORS_GINDEX * 2) << REGISTRY_DEPTH) | index) << 3)
}



pub fn lookahead_gindex(fork: ForkVersion) -> Option<u64> {
    match fork {
        ForkVersion::Capella | ForkVersion::Deneb | ForkVersion::Electra => None,
        ForkVersion::Fulu => Some(LOOKAHEAD_GINDEX),
        ForkVersion::Gloas => Some(state_position_gindex(fork, 37)),
    }
}



pub fn pubkey_gindex_at(fork: ForkVersion, index: u64) -> Option<u64> {
    if fork != ForkVersion::Gloas {
        return pubkey_gindex(index);
    }

    (index < 1 << 32).then(|| {
        let data = state_position_gindex(fork, 11) * 2;
        compose_gindex(data, progressive_chunk_gindex(index)) << 3
    })
}


pub fn pubkey_root(pk: &[u8; 48]) -> Bytes32 {
    let mut a = [0u8; 32];
    let mut b = [0u8; 32];
    a.copy_from_slice(&pk[..32]);
    b[..16].copy_from_slice(&pk[32..]);
    merkleize(&[a, b], 1)
}


#[derive(Clone, Copy, Debug)]
pub struct Proposed {
    pub header: LcHeader,
    pub proposer: u64,

    pub reference_slot: u64,
}














pub fn confirm_proposed(
    lc: &LightClient,
    f: &Finality,
    proof: &Value,
    now: u64,
) -> Result<Proposed, Failure> {
    if lc.net != lc::Network::Mainnet {
        return Err(Failure::new(
            Kind::Unreachable,
            "the proposer level is checked on Ethereum only",
        ));
    }
    let block = LcHeader::parse(lc.net, field(proof, "block")?)?;
    let slot = block.beacon.slot;
    let fork =
        fork_at_slot(slot).ok_or_else(|| rejected(format!("slot {slot} is before Capella")))?;
    if lookahead_gindex(fork).is_none() {
        return Err(Failure::new(
            Kind::Unreachable,
            format!("slot {slot}'s proposer is not in its beacon state before Fulu"),
        ));
    }
    let head = f.attested.beacon;
    if slot <= head.slot {
        return Err(rejected(format!(
            "the proposed block's slot {slot} is not after the signed head's {}",
            head.slot
        )));
    }

    let mut parent = head;
    if let Some(list) = proof.get("between") {
        let list = list
            .as_array()
            .filter(|l| l.len() <= MAX_BETWEEN)
            .ok_or_else(|| bad(format!("between is not a list of at most {MAX_BETWEEN}")))?;
        for h in list {
            let h = Header::parse(h)?;
            if h.parent_root != parent.root() || h.slot <= parent.slot {
                return Err(rejected(format!(
                    "the beacon block of slot {} is not a child of slot {}'s",
                    h.slot, parent.slot
                )));
            }
            parent = h;
        }
    }
    if block.beacon.parent_root != parent.root() || slot <= parent.slot {
        return Err(rejected(format!(
            "the proposed block of slot {slot} does not extend the signed head (slot {})",
            head.slot
        )));
    }

    let reference: Header = match proof.get("reference") {
        None | Some(Value::Null) => head,
        Some(r) => lc.finality(field(r, "update")?, now)?.attested.beacon,
    };
    let reference_fork = fork_at_slot(reference.slot);
    let (Some(lookahead_g), false) = (
        reference_fork.and_then(lookahead_gindex),
        reference.slot > slot,
    ) else {
        return Err(rejected(format!(
            "the reference state (slot {}) cannot name slot {slot}'s proposer",
            reference.slot
        )));
    };
    let reference_fork = reference_fork.expect("a lookahead gindex implies a fork");
    let start = reference.slot / SLOTS_PER_EPOCH * SLOTS_PER_EPOCH;
    let at = slot - start;
    if at >= LOOKAHEAD_LEN {
        return Err(Failure::new(
            Kind::NotCovered,
            format!(
                "the reference state (slot {}) names proposers only to slot {}",
                reference.slot,
                start + LOOKAHEAD_LEN - 1
            ),
        ));
    }
    let la = field(proof, "lookahead")?;
    let chunks = branch(la, "chunks", LOOKAHEAD_CHUNKS)?;
    let la_branch = branch(la, "branch", depth_for_gindex(lookahead_g))?;
    if !verify_branch(
        &merkleize(&chunks, 4),
        &la_branch,
        lookahead_g,
        &reference.state_root,
    ) {
        return Err(rejected(
            "the proposer lookahead is not under the reference state root",
        ));
    }
    let chunk = &chunks[(at / 4) as usize];
    let off = (at % 4) as usize * 8;
    let proposer = u64::from_le_bytes(chunk[off..off + 8].try_into().unwrap());
    if block.beacon.proposer_index != proposer {
        return Err(rejected(format!(
            "the block of slot {slot} names proposer {}, but the slot's proposer is {proposer}",
            block.beacon.proposer_index
        )));
    }
    let v = field(proof, "validator")?;
    if dec(v, "index")? != proposer {
        return Err(rejected("the key proven is not the proposer's"));
    }
    let pubkey: [u8; 48] = fixed(v, "pubkey")?;
    let g = pubkey_gindex_at(reference_fork, proposer)
        .ok_or_else(|| rejected("a validator index past the registry"))?;
    let key_branch = branch(v, "branch", depth_for_gindex(g))?;
    if !verify_branch(&pubkey_root(&pubkey), &key_branch, g, &reference.state_root) {
        return Err(rejected(format!(
            "validator {proposer}'s key is not under the reference state root"
        )));
    }
    let key = public_key(&pubkey)
        .ok_or_else(|| rejected(format!("validator {proposer}'s key is not a valid key")))?;
    let signature: [u8; 96] = fixed(proof, "signature")?;
    let domain = compute_domain(
        DOMAIN_BEACON_PROPOSER,
        fork_version_bytes(fork),
        &lc::GENESIS_VALIDATORS_ROOT,
    );
    let signing_root = compute_signing_root(&block.beacon.root(), &domain);
    verify_one(&key, &signature, &signing_root, ETH2_DST).map_err(|_| {
        rejected(format!(
            "validator {proposer}'s signature over the block of slot {slot} does not verify"
        ))
    })?;
    Ok(Proposed {
        header: block,
        proposer,
        reference_slot: reference.slot,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lc::{execution_root, Execution};
    use beacon_cl_core::fork::branch_root;
    use bls12_381::hash_to_curve::{ExpandMsgXmd, HashToCurve};
    use bls12_381::{G1Affine, G1Projective, G2Affine, G2Projective, Scalar};
    use serde_json::json;


    const SLOT: u64 = 13_500_000;
    const IDX: u64 = 777_777;

    fn node(i: u64) -> Bytes32 {
        let mut b = [0u8; 32];
        b[..8].copy_from_slice(&i.wrapping_mul(0x9e37_79b9_7f4a_7c15).to_le_bytes());
        b[31] = 0xa5;
        b
    }

    fn hx(b: &[u8]) -> String {
        format!("0x{}", hex::encode(b))
    }

    fn header_json(h: &Header) -> Value {
        json!({"slot": h.slot.to_string(), "proposer_index": h.proposer_index.to_string(),
            "parent_root": hx(&h.parent_root), "state_root": hx(&h.state_root), "body_root": hx(&h.body_root)})
    }

    fn exec_json(number: u64, timestamp: u64) -> Value {
        json!({"parent_hash": hx(&node(1)), "fee_recipient": hx(&[3u8; 20]), "state_root": hx(&node(2)),
            "receipts_root": hx(&node(3)), "logs_bloom": hx(&[0u8; 256]), "prev_randao": hx(&node(4)),
            "block_number": number.to_string(), "gas_limit": "60000000", "gas_used": "1000",
            "timestamp": timestamp.to_string(), "extra_data": "0x", "base_fee_per_gas": "7",
            "block_hash": hx(&node(number)), "transactions_root": hx(&node(5)),
            "withdrawals_root": hx(&node(6)), "blob_gas_used": "0", "excess_blob_gas": "0"})
    }


    fn tree_branch(leaves: &[Bytes32], mut i: usize) -> Vec<Bytes32> {
        let mut layer = leaves.to_vec();
        let mut out = Vec::new();
        while layer.len() > 1 {
            out.push(layer[i ^ 1]);
            layer = layer
                .chunks(2)
                .map(|p| merkleize(&[p[0], p[1]], 1))
                .collect();
            i /= 2;
        }
        out
    }

    struct Fixture {
        lc: LightClient,
        f: Finality,
        proof: Value,
        block: Header,
        sk: Scalar,
    }

    fn sign(sk: &Scalar, h: &Header) -> String {
        let domain = compute_domain(
            DOMAIN_BEACON_PROPOSER,
            [6, 0, 0, 0],
            &lc::GENESIS_VALIDATORS_ROOT,
        );
        let root = compute_signing_root(&h.root(), &domain);
        let m = <G2Projective as HashToCurve<ExpandMsgXmd<sha2::Sha256>>>::hash_to_curve(
            root, ETH2_DST,
        );
        hx(&G2Affine::from(m * sk).to_compressed())
    }

    fn fixture() -> Fixture {
        let sk = Scalar::from(0x1234_5678_9abc_u64);
        let pk = G1Affine::from(G1Projective::generator() * sk).to_compressed();

        let la: Vec<u64> = (0..64u64)
            .map(|i| if i == 1 || i == 2 { IDX } else { 1000 + i })
            .collect();
        let chunks: Vec<Bytes32> = la
            .chunks(4)
            .map(|c| {
                let mut b = [0u8; 32];
                for (k, x) in c.iter().enumerate() {
                    b[k * 8..k * 8 + 8].copy_from_slice(&x.to_le_bytes());
                }
                b
            })
            .collect();

        let local = ((2u64 << 40) | IDX) << 3;
        let sibs: Vec<Bytes32> = (0..44).map(|i| node(100 + i)).collect();
        let validators = branch_root(&pubkey_root(&pk), &sibs, local).unwrap();
        let mut leaves: Vec<Bytes32> = (0..64).map(|i| node(200 + i)).collect();
        leaves[11] = validators;
        leaves[37] = merkleize(&chunks, 4);
        let state_root = merkleize(&leaves, 6);
        let mut key_branch = sibs.clone();
        key_branch.extend(tree_branch(&leaves, 11));
        let head = Header {
            slot: SLOT,
            proposer_index: 5,
            parent_root: node(7),
            state_root,
            body_root: node(8),
        };
        let ex = exec_json(24_000_001, 1_800_000_012);
        let (ex_root, _) = execution_root(ForkVersion::Fulu, &ex).unwrap();
        let ex_sibs: Vec<Bytes32> = (0..4).map(|i| node(300 + i)).collect();
        let body_root = branch_root(&ex_root, &ex_sibs, 25).unwrap();
        let block = Header {
            slot: SLOT + 1,
            proposer_index: IDX,
            parent_root: head.root(),
            state_root: node(9),
            body_root,
        };
        let (_, head_exec) =
            execution_root(ForkVersion::Fulu, &exec_json(24_000_000, 1_800_000_000)).unwrap();
        let exec: Execution = head_exec;
        let f = Finality {
            attested: LcHeader {
                beacon: head,
                execution: exec,
            },
            finalized: LcHeader {
                beacon: Header {
                    slot: SLOT - 64,
                    ..head
                },
                execution: exec,
            },
            signers: 500,
            period: SLOT / 8192,
        };
        let proof = json!({
            "kind": "proposer",
            "block": {"beacon": header_json(&block), "execution": ex,
                "execution_branch": ex_sibs.iter().map(|n| hx(n)).collect::<Vec<_>>()},
            "signature": sign(&sk, &block),
            "between": [],
            "lookahead": {"chunks": chunks.iter().map(|n| hx(n)).collect::<Vec<_>>(),
                "branch": tree_branch(&leaves, 37).iter().map(|n| hx(n)).collect::<Vec<_>>()},
            "validator": {"index": IDX.to_string(), "pubkey": hx(&pk),
                "branch": key_branch.iter().map(|n| hx(n)).collect::<Vec<_>>()},
        });
        Fixture {
            lc: LightClient::new([0; 32], 0),
            f,
            proof,
            block,
            sk,
        }
    }

    fn kind(f: &Fixture, proof: &Value) -> Option<Kind> {
        confirm_proposed(&f.lc, &f.f, proof, 1_800_000_020)
            .err()
            .map(|e| e.kind)
    }

    #[test]
    fn the_slots_proposer_signing_a_child_of_the_signed_head_is_confirmed() {
        let fx = fixture();
        let p = confirm_proposed(&fx.lc, &fx.f, &fx.proof, 1_800_000_020).unwrap();
        assert_eq!(p.proposer, IDX);
        assert_eq!(p.header.execution.number, 24_000_001);
        assert_eq!(p.header.execution.hash, node(24_000_001));
        assert_eq!(p.reference_slot, SLOT);
    }

    #[test]
    fn every_tampered_part_is_rejected() {
        let fx = fixture();
        let flip = |s: &str| {
            let mut b = hex::decode(&s[2..]).unwrap();
            b[5] ^= 1;
            hx(&b)
        };
        let mut cases: Vec<(&str, Value)> = Vec::new();
        let mut p = fx.proof.clone();
        p["signature"] = json!(flip(p["signature"].as_str().unwrap()));
        cases.push(("signature", p));

        let mut p = fx.proof.clone();
        p["signature"] = json!(sign(&(fx.sk + Scalar::one()), &fx.block));
        cases.push(("another signer", p));
        let mut p = fx.proof.clone();
        p["block"]["beacon"]["proposer_index"] = json!((IDX + 1).to_string());
        cases.push(("proposer index", p));
        let mut p = fx.proof.clone();
        p["block"]["beacon"]["parent_root"] = json!(hx(&node(42)));
        cases.push(("parent", p));
        let mut p = fx.proof.clone();
        p["block"]["execution"]["block_number"] = json!("24000002");
        cases.push(("execution block", p));
        let mut p = fx.proof.clone();
        let c = p["lookahead"]["chunks"][0].as_str().unwrap().to_string();
        p["lookahead"]["chunks"][0] = json!(flip(&c));
        cases.push(("lookahead", p));
        let mut p = fx.proof.clone();
        let c = p["lookahead"]["branch"][5].as_str().unwrap().to_string();
        p["lookahead"]["branch"][5] = json!(flip(&c));
        cases.push(("lookahead branch", p));
        let mut p = fx.proof.clone();
        p["validator"]["index"] = json!((IDX + 1).to_string());
        cases.push(("validator index", p));
        let mut p = fx.proof.clone();
        p["validator"]["pubkey"] = json!(hx(&G1Affine::from(
            G1Projective::generator() * Scalar::from(3u64)
        )
        .to_compressed()));
        cases.push(("another key", p));
        let mut p = fx.proof.clone();
        let c = p["validator"]["branch"][20].as_str().unwrap().to_string();
        p["validator"]["branch"][20] = json!(flip(&c));
        cases.push(("key branch", p));
        let mut p = fx.proof.clone();
        p["validator"]["branch"].as_array_mut().unwrap().pop();
        cases.push(("short key branch", p));
        for (what, p) in cases {
            assert_eq!(kind(&fx, &p), Some(Kind::Rejected), "{what}");
        }
    }

    #[test]
    fn a_block_not_after_the_signed_head_or_past_the_lookahead_is_refused() {
        let mut fx = fixture();
        let block = Header {
            slot: SLOT + 64,
            ..fx.block
        };
        let mut p = fx.proof.clone();
        p["block"]["beacon"] = header_json(&block);
        p["signature"] = json!(sign(&fx.sk, &block));
        assert_eq!(kind(&fx, &p), Some(Kind::NotCovered));
        fx.f.attested.beacon.slot = SLOT + 1;
        assert_eq!(kind(&fx, &fx.proof.clone()), Some(Kind::Rejected));
    }

    #[test]
    fn a_block_two_after_the_signed_head_needs_the_one_between() {
        let fx = fixture();
        let mid = Header {
            slot: SLOT + 1,
            proposer_index: 9,
            parent_root: fx.f.attested.beacon.root(),
            state_root: node(50),
            body_root: node(51),
        };
        let block = Header {
            slot: SLOT + 2,
            parent_root: mid.root(),
            ..fx.block
        };
        let mut p = fx.proof.clone();
        p["block"]["beacon"] = header_json(&block);
        p["signature"] = json!(sign(&fx.sk, &block));
        p["between"] = json!([header_json(&mid)]);
        let ok = confirm_proposed(&fx.lc, &fx.f, &p, 1_800_000_020).unwrap();
        assert_eq!(ok.header.beacon.slot, SLOT + 2);
        p["between"] = json!([]);
        assert_eq!(kind(&fx, &p), Some(Kind::Rejected));
        let skipped = Header {
            slot: SLOT + 3,
            ..mid
        };
        p["between"] = json!([header_json(&skipped)]);
        assert_eq!(kind(&fx, &p), Some(Kind::Rejected));
    }

    #[test]
    fn only_ethereum_takes_the_proposer_level() {
        let mut fx = fixture();
        fx.lc = LightClient::on(lc::Network::Sepolia, [0; 32], 0);
        assert_eq!(kind(&fx, &fx.proof.clone()), Some(Kind::Unreachable));
    }












































}
