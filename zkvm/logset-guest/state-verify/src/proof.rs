


use crate::{Failure, Kind};
use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
use alloy_trie::{proof::verify_proof, Nibbles, TrieAccount, EMPTY_ROOT_HASH, KECCAK_EMPTY};
use serde_json::{json, Value};


#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proven {
    pub address: Address,

    pub exists: bool,
    pub nonce: u64,
    pub balance: U256,
    pub storage_root: B256,
    pub code_hash: B256,

    pub slots: Vec<(B256, U256)>,
}

impl Proven {

    pub fn has_code(&self) -> bool {
        self.exists && self.code_hash != KECCAK_EMPTY
    }
}

pub fn quantity(v: &Value) -> Result<U256, String> {
    let s = v.as_str().ok_or_else(|| format!("not a quantity: {v}"))?;
    let digits = s
        .strip_prefix("0x")
        .ok_or_else(|| format!("not a quantity: {s}"))?;
    if digits.is_empty() || digits.len() > 64 {
        return Err(format!("not a quantity: {s}"));
    }
    U256::from_str_radix(digits, 16).map_err(|_| format!("not a quantity: {s}"))
}

pub fn data(v: &Value) -> Result<Bytes, String> {
    let s = v.as_str().ok_or_else(|| format!("not hex data: {v}"))?;
    let digits = s
        .strip_prefix("0x")
        .filter(|d| !d.starts_with("0x"))
        .ok_or_else(|| format!("not hex data: {s}"))?;
    // const-hex (vectorized; most of a proof's bytes are hex): it takes a second "0x", refused above.
    alloy_primitives::hex::decode(digits)
        .map(Bytes::from)
        .map_err(|_| format!("not hex data: {s}"))
}

pub fn address(v: &Value) -> Result<Address, String> {
    let b = data(v).map_err(|_| format!("not an address: {v}"))?;
    (b.len() == 20)
        .then(|| Address::from_slice(&b))
        .ok_or_else(|| format!("not an address: {v}"))
}


pub fn slot(v: &Value) -> Result<B256, String> {
    let s = v
        .as_str()
        .ok_or_else(|| format!("not a storage key: {v}"))?;
    let digits = s
        .strip_prefix("0x")
        .ok_or_else(|| format!("not a storage key: {s}"))?;
    if digits.len() > 64 {
        return Err(format!("not a storage key: {s}"));
    }
    U256::from_str_radix(if digits.is_empty() { "0" } else { digits }, 16)
        .map(B256::from)
        .map_err(|_| format!("not a storage key: {s}"))
}

fn hash(proof: &Value, key: &str) -> Result<B256, String> {
    let b = data(&proof[key]).map_err(|_| format!("no {key}"))?;
    (b.len() == 32)
        .then(|| B256::from_slice(&b))
        .ok_or_else(|| format!("{key} is not 32 bytes"))
}

fn nodes(v: &Value) -> Result<Vec<Bytes>, String> {
    v.as_array()
        .ok_or_else(|| "no proof nodes".to_string())?
        .iter()
        .map(data)
        .collect()
}

/// `nodes` (a proof's list, from the root) without the copies of nodes laid inside their parent:
/// a node whose encoding is under 32 bytes is never named by its hash but written into its parent,
/// which the walk from the root reads it from. reth lists such a node again after its parent (a
/// short leaf at the end of a deep storage trie's path: USDC's on Base); geth and
/// `verify_proof` don't, and `verify_proof` refuses the list with it. The root is named by hash
/// whatever its size, so it stays.
fn hashed(nodes: Vec<Bytes>) -> Vec<Bytes> {
    nodes
        .into_iter()
        .enumerate()
        .filter(|(i, n)| *i == 0 || n.len() >= 32)
        .map(|(_, n)| n)
        .collect()
}












pub fn check(
    state_root: B256,
    address: Address,
    slots: &[B256],
    proof: &Value,
) -> Result<Proven, Failure> {
    let bad = |m: String| Failure::new(Kind::Malformed, m);
    if self::address(&proof["address"]).ok() != Some(address) {
        return Err(Failure::new(Kind::Account, "a proof of another account"));
    }
    let nonce = quantity(&proof["nonce"]).map_err(bad)?;
    let nonce: u64 = nonce
        .try_into()
        .map_err(|_| bad("nonce is over 64 bits".into()))?;
    let balance = quantity(&proof["balance"]).map_err(bad)?;

    let storage_root = hash(proof, "storageHash").map_err(bad)?;
    let code_hash = hash(proof, "codeHash").map_err(bad)?;
    let account_proof = hashed(nodes(&proof["accountProof"]).map_err(bad)?);
    let key = Nibbles::unpack(keccak256(address));
    let account = TrieAccount {
        nonce,
        balance,
        storage_root,
        code_hash,
    };
    let exists = verify_proof(
        state_root,
        key,
        Some(alloy_rlp::encode(account)),
        &account_proof,
    )
    .is_ok();
    if !exists {
        verify_proof(state_root, key, None, &account_proof).map_err(|_| {
            Failure::new(
                Kind::Account,
                format!("the proof of account {address} does not verify"),
            )
        })?;
        if nonce != 0 || !balance.is_zero() {
            return Err(Failure::new(
                Kind::Account,
                format!("account {address} is absent but has a balance or nonce"),
            ));
        }
    }
    let root = if exists {
        storage_root
    } else {
        EMPTY_ROOT_HASH
    };
    let storage = proof["storageProof"]
        .as_array()
        .ok_or_else(|| bad("no storageProof".into()))?;
    if storage.len() != slots.len() {
        return Err(Failure::new(
            Kind::Slot,
            format!("{} storage proofs for {} slots", storage.len(), slots.len()),
        ));
    }
    let mut proven = Vec::with_capacity(slots.len());
    for (want, p) in slots.iter().zip(storage) {
        if slot(&p["key"]).map_err(bad)? != *want {
            return Err(Failure::new(Kind::Slot, "a proof of another slot"));
        }
        let value = quantity(&p["value"]).map_err(bad)?;
        let expected = (!value.is_zero()).then(|| alloy_rlp::encode(value));
        verify_proof(
            root,
            Nibbles::unpack(keccak256(want)),
            expected,
            &hashed(nodes(&p["proof"]).map_err(bad)?),
        )
        .map_err(|_| {
            Failure::new(
                Kind::Slot,
                format!("the proof of slot {want} of {address} does not verify"),
            )
        })?;
        proven.push((*want, value));
    }
    Ok(Proven {
        address,
        exists,
        nonce: if exists { nonce } else { 0 },
        balance: if exists { balance } else { U256::ZERO },
        storage_root: root,
        code_hash: if exists { code_hash } else { KECCAK_EMPTY },
        slots: proven,
    })
}













































































pub fn code_matches(account: &Proven, code: &[u8]) -> bool {
    match account.has_code() {
        true => keccak256(code) == account.code_hash,
        false => code.is_empty(),
    }
}




pub fn response(p: &Proven, given: &Value, keys: Vec<Value>) -> Value {
    let (code_hash, storage_hash) = match p.exists {
        true => (p.code_hash, p.storage_root),
        false => (KECCAK_EMPTY, EMPTY_ROOT_HASH),
    };
    let storage: Vec<Value> = p
        .slots
        .iter()
        .zip(keys)
        .zip(given["storageProof"].as_array().into_iter().flatten())
        .map(|(((_, value), key), sp)| {
            json!({"key": key, "value": format!("{value:#x}"), "proof": sp["proof"]})
        })
        .collect();
    json!({
        "address": hx(p.address.as_slice()),
        "accountProof": given["accountProof"],
        "balance": format!("{:#x}", p.balance),
        "codeHash": hx(code_hash.as_slice()),
        "nonce": format!("0x{:x}", p.nonce),
        "storageHash": hx(storage_hash.as_slice()),
        "storageProof": storage,
    })
}

pub(crate) fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}
