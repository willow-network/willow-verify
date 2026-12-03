













pub mod pinned;
#[cfg(feature = "verifier")]
pub mod serve;

#[cfg(feature = "verifier")]
use logset_query::{openvm_body, ProofCheck};
#[cfg(feature = "verifier")]
use openvm_stark_backend::{keygen::types::MultiStarkVerifyingKey, p3_field::PrimeField32};
#[cfg(feature = "verifier")]
use openvm_stark_sdk::config::baby_bear_poseidon2::BabyBearPoseidon2Config;
#[cfg(feature = "verifier")]
use openvm_verify_stark_host::{
    verify_vm_stark_proof_decoded,
    vk::{VerificationBaseline, VmStarkVerifyingKey},
    VmStarkProof,
};
#[cfg(feature = "verifier")]
use sha2::{Digest, Sha256};


#[cfg(feature = "verifier")]
pub type AggVk = MultiStarkVerifyingKey<BabyBearPoseidon2Config>;




#[cfg(feature = "verifier")]
pub fn program_key(baseline: &VerificationBaseline) -> [u8; 32] {
    let mut key = [0u8; 32];
    for (i, limb) in baseline.app_exe_commit().iter().enumerate() {
        key[4 * i..4 * i + 4].copy_from_slice(&limb.as_canonical_u32().to_be_bytes());
    }
    key
}

#[cfg(feature = "verifier")]

#[derive(Default)]
pub struct OvmCheck {
    programs: Vec<([u8; 32], VmStarkVerifyingKey)>,
}

#[cfg(feature = "verifier")]
impl OvmCheck {

    pub fn new(agg_vk: &AggVk, baselines: impl IntoIterator<Item = VerificationBaseline>) -> Self {
        let programs = baselines
            .into_iter()
            .map(|baseline| {
                let key = program_key(&baseline);
                let vk = VmStarkVerifyingKey {
                    mvk: agg_vk.clone(),
                    baseline,
                };
                (key, vk)
            })
            .collect();
        Self { programs }
    }



    pub fn extend(
        &mut self,
        agg_vk: &AggVk,
        baselines: impl IntoIterator<Item = VerificationBaseline>,
    ) {
        self.programs.extend(Self::new(agg_vk, baselines).programs);
    }


    pub fn keys(&self) -> Vec<[u8; 32]> {
        self.programs.iter().map(|(k, _)| *k).collect()
    }
}

#[cfg(feature = "verifier")]
impl ProofCheck for OvmCheck {
    fn check(&mut self, vkey: &[u8; 32], proof: &[u8], public_values: &[u8]) -> Result<(), String> {
        let body = openvm_body(proof).ok_or("not an OpenVM proof")?;
        let (_, vk) = self
            .programs
            .iter()
            .find(|(k, _)| k == vkey)
            .ok_or_else(|| format!("no OpenVM program with key 0x{}", hex::encode(vkey)))?;


        let proof = VmStarkProof::decode_compressed_using_vk(&vk.mvk, &vk.baseline, body)
            .map_err(|e| format!("proof bytes: {e}"))?;


        verify_vm_stark_proof_decoded(vk, &proof).map_err(|e| format!("{e:?}"))?;


        let user = &proof.user_pvs_proof.public_values;
        let mut got = Vec::with_capacity(user.len());
        for f in user {
            let v = f.as_canonical_u32();
            if v > 0xff {
                return Err(format!("public value {v} is not a byte"));
            }
            got.push(v as u8);
        }
        if got.as_slice() != Sha256::digest(public_values).as_slice() {
            return Err("proof is for other public values".into());
        }
        Ok(())
    }
}


























































