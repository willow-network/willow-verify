





use bls12_381::hash_to_curve::{ExpandMsgXmd, HashToCurve};
use bls12_381::{
    multi_miller_loop, G1Affine, G1Projective, G2Affine, G2Prepared, G2Projective, Gt,
};
use sha2::{Digest, Sha256};
use std::sync::{Mutex, OnceLock};


const DST: &[u8] = b"BLS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_POP_";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlsFailure {
    InvalidPublicKey(usize),

    InvalidAggregateKey,
    InvalidSignature,
    AggregateIsIdentity,
    VerificationFailed,
}


pub fn public_key(pk: &[u8; 48]) -> Option<G1Affine> {
    Option::<G1Affine>::from(G1Affine::from_compressed(pk)).filter(|p| !bool::from(p.is_identity()))
}


pub fn aggregate_verify_points(
    keys: &[G1Affine],
    signature: &[u8; 96],
    message: &[u8; 32],
) -> Result<(), BlsFailure> {
    aggregate_verify_with(keys, signature, message, DST)
}


pub fn aggregate_verify_with(
    keys: &[G1Affine],
    signature: &[u8; 96],
    message: &[u8],
    dst: &[u8],
) -> Result<(), BlsFailure> {
    let agg = G1Affine::from(
        keys.iter()
            .fold(G1Projective::identity(), |a, k| a + G1Projective::from(k)),
    );
    if keys.is_empty() || bool::from(agg.is_identity()) {
        return Err(BlsFailure::AggregateIsIdentity);
    }
    verify_one(&agg, signature, message, dst)
}


const VERIFIED_KEPT: usize = 256;




pub struct CommitteeCache {
    aggregate: OnceLock<Option<G1Affine>>,
    keys: Box<[OnceLock<Option<G1Affine>>]>,
    verified: Mutex<Vec<([u8; 32], usize)>>,
}

impl CommitteeCache {
    pub fn new(size: usize) -> Self {
        CommitteeCache {
            aggregate: OnceLock::new(),
            keys: (0..size).map(|_| OnceLock::new()).collect(),
            verified: Mutex::new(Vec::new()),
        }
    }
}


fn verified_key(bits: &[u8], signature: &[u8; 96], signing_root: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(signing_root);
    h.update(signature);
    h.update(bits);
    h.finalize().into()
}







pub fn committee_verify(
    cache: &CommitteeCache,
    pubkeys: &[[u8; 48]],
    aggregate: &[u8; 48],
    bits: &[u8],
    signature: &[u8; 96],
    signing_root: &[u8; 32],
) -> Result<usize, BlsFailure> {
    let n = pubkeys.len();
    if cache.keys.len() != n || bits.len() * 8 < n {
        return Err(BlsFailure::AggregateIsIdentity);
    }
    let signed = |i: usize| bits[i / 8] & (1 << (i % 8)) != 0;
    let count = (0..n).filter(|&i| signed(i)).count();
    let key = verified_key(bits, signature, signing_root);
    if let Some(&(_, c)) = cache
        .verified
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|(k, _)| *k == key)
    {
        return Ok(c);
    }
    let point = |i: usize| -> Result<G1Affine, BlsFailure> {
        cache.keys[i]
            .get_or_init(|| Option::from(G1Affine::from_compressed(&pubkeys[i])))
            .ok_or(BlsFailure::InvalidPublicKey(i))
    };
    let agg = if count * 2 > n {
        let total = cache
            .aggregate
            .get_or_init(|| Option::from(G1Affine::from_compressed(aggregate)))
            .ok_or(BlsFailure::InvalidAggregateKey)?;
        let mut a = G1Projective::from(total);
        for i in (0..n).filter(|&i| !signed(i)) {
            a -= G1Projective::from(point(i)?);
        }
        a
    } else {
        let mut a = G1Projective::identity();
        for i in (0..n).filter(|&i| signed(i)) {
            a += G1Projective::from(point(i)?);
        }
        a
    };
    let agg = G1Affine::from(agg);
    if count == 0 || bool::from(agg.is_identity()) {
        return Err(BlsFailure::AggregateIsIdentity);
    }
    verify_one(&agg, signature, signing_root, DST)?;
    let mut kept = cache.verified.lock().unwrap_or_else(|e| e.into_inner());
    if kept.len() >= VERIFIED_KEPT {
        kept.remove(0);
    }
    kept.push((key, count));
    Ok(count)
}


pub fn verify_one(
    key: &G1Affine,
    signature: &[u8; 96],
    message: &[u8],
    dst: &[u8],
) -> Result<(), BlsFailure> {
    let sig = Option::<G2Affine>::from(G2Affine::from_compressed(signature))
        .ok_or(BlsFailure::InvalidSignature)?;
    let msg = G2Affine::from(
        <G2Projective as HashToCurve<ExpandMsgXmd<sha2::Sha256>>>::hash_to_curve(message, dst),
    );
    let neg_g1 = G1Affine::from(-G1Projective::generator());
    let ok = multi_miller_loop(&[
        (&neg_g1, &G2Prepared::from(sig)),
        (key, &G2Prepared::from(msg)),
    ])
    .final_exponentiation()
        == Gt::identity();
    ok.then_some(()).ok_or(BlsFailure::VerificationFailed)
}


pub const ETH2_DST: &[u8] = DST;

#[cfg(test)]
mod tests {
    use super::*;
    use bls12_381::Scalar;

    fn committee() -> (Vec<Scalar>, Vec<[u8; 48]>, [u8; 48]) {
        let sks: Vec<Scalar> = (1..=512u64).map(Scalar::from).collect();
        let pks: Vec<[u8; 48]> = sks
            .iter()
            .map(|s| G1Affine::from(G1Projective::generator() * s).to_compressed())
            .collect();
        let total = sks.iter().fold(Scalar::zero(), |a, s| a + s);
        let agg = G1Affine::from(G1Projective::generator() * total).to_compressed();
        (sks, pks, agg)
    }

    fn sign(sks: &[Scalar], bits: &[u8; 64], msg: &[u8; 32]) -> [u8; 96] {
        let sk = (0..512)
            .filter(|&i| bits[i / 8] & (1 << (i % 8)) != 0)
            .fold(Scalar::zero(), |a, i| a + sks[i]);
        let h = <G2Projective as HashToCurve<ExpandMsgXmd<sha2::Sha256>>>::hash_to_curve(msg, DST);
        G2Affine::from(h * sk).to_compressed()
    }

    fn bits_without(missing: &[usize]) -> [u8; 64] {
        let mut b = [0xffu8; 64];
        for &i in missing {
            b[i / 8] &= !(1 << (i % 8));
        }
        b
    }

    #[test]
    fn the_aggregate_less_the_non_signers_verifies_as_the_signers_keys_do() {
        let (sks, pks, agg) = committee();
        let msg = [7u8; 32];
        let bits = bits_without(&[3, 100, 511]);
        let sig = sign(&sks, &bits, &msg);
        let cache = CommitteeCache::new(512);
        assert_eq!(committee_verify(&cache, &pks, &agg, &bits, &sig, &msg), Ok(509));

        assert_eq!(committee_verify(&cache, &pks, &agg, &bits, &sig, &msg), Ok(509));

        let all = sign(&sks, &[0xff; 64], &msg);
        assert_eq!(
            committee_verify(&cache, &pks, &agg, &bits, &all, &msg),
            Err(BlsFailure::VerificationFailed)
        );

        assert_eq!(
            committee_verify(&cache, &pks, &agg, &bits, &sig, &[8u8; 32]),
            Err(BlsFailure::VerificationFailed)
        );
        let fewer = bits_without(&[3, 100, 511, 7]);
        assert_eq!(
            committee_verify(&cache, &pks, &agg, &fewer, &sig, &msg),
            Err(BlsFailure::VerificationFailed)
        );
    }

    #[test]
    fn half_or_fewer_signing_sums_the_signers_keys() {
        let (sks, pks, agg) = committee();
        let msg = [9u8; 32];
        let mut bits = [0u8; 64];
        bits[..12].fill(0xff);
        let sig = sign(&sks, &bits, &msg);
        let cache = CommitteeCache::new(512);
        assert_eq!(committee_verify(&cache, &pks, &agg, &bits, &sig, &msg), Ok(96));

        assert_eq!(
            committee_verify(&CommitteeCache::new(512), &pks, &[0u8; 48], &bits, &sig, &msg),
            Ok(96)
        );
    }

    #[test]
    fn a_bad_key_or_aggregate_is_refused_where_it_is_read() {
        let (sks, pks, agg) = committee();
        let msg = [5u8; 32];
        let bits = bits_without(&[10]);
        let sig = sign(&sks, &bits, &msg);
        let mut bad = pks.clone();
        bad[10] = [0xffu8; 48];
        assert_eq!(
            committee_verify(&CommitteeCache::new(512), &bad, &agg, &bits, &sig, &msg),
            Err(BlsFailure::InvalidPublicKey(10))
        );
        assert_eq!(
            committee_verify(&CommitteeCache::new(512), &pks, &[0xffu8; 48], &bits, &sig, &msg),
            Err(BlsFailure::InvalidAggregateKey)
        );

        let wrong_sum = pks[2];
        assert_eq!(
            committee_verify(&CommitteeCache::new(512), &pks, &wrong_sum, &bits, &sig, &msg),
            Err(BlsFailure::VerificationFailed)
        );
    }
}
