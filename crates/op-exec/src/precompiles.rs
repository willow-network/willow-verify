




use op_revm::precompiles::{bls12_381, karst, OpPrecompiles};
use op_revm::OpSpecId;
use revm::context::Cfg;
use revm::context_interface::ContextTr;
use revm::handler::{EthPrecompiles, PrecompileProvider};
use revm::interpreter::{CallInputs, InterpreterResult};
use revm::precompile::{
    bn254, eth_precompile_fn, EthPrecompileResult, Precompile, PrecompileHalt, PrecompileId,
    Precompiles,
};
use revm::primitives::hardfork::SpecId;
use revm::primitives::{Address, OnceLock};


pub const KARST_PAIRING_MAX_INPUT_SIZE: usize = 57_600;

fn run_pair_karst(input: &[u8], gas_limit: u64) -> EthPrecompileResult {
    if input.len() > KARST_PAIRING_MAX_INPUT_SIZE {
        return Err(PrecompileHalt::Bn254PairLength);
    }
    bn254::run_pair(
        input,
        bn254::pair::ISTANBUL_PAIR_PER_POINT,
        bn254::pair::ISTANBUL_PAIR_BASE,
        gas_limit,
    )
}

eth_precompile_fn!(karst_pair, run_pair_karst);


fn karst_set() -> &'static Precompiles {
    static SET: OnceLock<Precompiles> = OnceLock::new();
    SET.get_or_init(|| {
        let mut set = karst().clone();
        let mut pairing = Precompiles::default();
        pairing.extend([op_revm::precompiles::bn254_pair::JOVIAN]);
        set.difference(&pairing);
        set.extend([Precompile::new(
            PrecompileId::Bn254Pairing,
            bn254::pair::ADDRESS,
            karst_pair,
        )]);
        set
    })
}


pub const LAGOON_G1_MSM_MAX_INPUT_SIZE: usize = 130_720;
pub const LAGOON_G2_MSM_MAX_INPUT_SIZE: usize = 130_752;
pub const LAGOON_PAIRING_MAX_INPUT_SIZE: usize = 130_560;

fn too_long(what: &str) -> PrecompileHalt {
    PrecompileHalt::Other(
        format!(
            "{what} input length too long for OP Stack input size limitation after the Lagoon Hardfork"
        )
        .into(),
    )
}

fn run_g1_msm_lagoon(input: &[u8], gas_limit: u64) -> EthPrecompileResult {
    if input.len() > LAGOON_G1_MSM_MAX_INPUT_SIZE {
        return Err(too_long("G1MSM"));
    }
    bls12_381::run_g1_msm_jovian(input, gas_limit)
}

fn run_g2_msm_lagoon(input: &[u8], gas_limit: u64) -> EthPrecompileResult {
    if input.len() > LAGOON_G2_MSM_MAX_INPUT_SIZE {
        return Err(too_long("G2MSM"));
    }
    bls12_381::run_g2_msm_jovian(input, gas_limit)
}

fn run_pair_lagoon(input: &[u8], gas_limit: u64) -> EthPrecompileResult {
    if input.len() > LAGOON_PAIRING_MAX_INPUT_SIZE {
        return Err(too_long("Pairing"));
    }
    bls12_381::run_pair_jovian(input, gas_limit)
}

eth_precompile_fn!(lagoon_g1_msm, run_g1_msm_lagoon);
eth_precompile_fn!(lagoon_g2_msm, run_g2_msm_lagoon);
eth_precompile_fn!(lagoon_pair, run_pair_lagoon);


fn lagoon_set() -> &'static Precompiles {
    use revm::precompile::bls12_381_const::{G1_MSM_ADDRESS, G2_MSM_ADDRESS, PAIRING_ADDRESS};
    static SET: OnceLock<Precompiles> = OnceLock::new();
    SET.get_or_init(|| {
        let mut set = karst_set().clone();
        let mut bls = Precompiles::default();
        bls.extend([
            bls12_381::JOVIAN_G1_MSM,
            bls12_381::JOVIAN_G2_MSM,
            bls12_381::JOVIAN_PAIRING,
        ]);
        set.difference(&bls);
        set.extend([
            Precompile::new(PrecompileId::Bls12G1Msm, G1_MSM_ADDRESS, lagoon_g1_msm),
            Precompile::new(PrecompileId::Bls12G2Msm, G2_MSM_ADDRESS, lagoon_g2_msm),
            Precompile::new(PrecompileId::Bls12Pairing, PAIRING_ADDRESS, lagoon_pair),
        ]);
        set
    })
}



#[derive(Clone, Debug)]
pub struct OpPrecompileSet {
    inner: EthPrecompiles,
    spec: OpSpecId,
    lagoon: bool,
}

impl OpPrecompileSet {
    pub fn new(spec: OpSpecId) -> Self {
        Self::with_lagoon(spec, false)
    }


    pub fn with_lagoon(spec: OpSpecId, lagoon: bool) -> Self {
        let precompiles = match spec {
            OpSpecId::KARST if lagoon => lagoon_set(),
            OpSpecId::KARST | OpSpecId::INTEROP => karst_set(),
            s => OpPrecompiles::new_with_spec(s).precompiles(),
        };
        Self {
            inner: EthPrecompiles {
                precompiles,
                spec: SpecId::default(),
            },
            spec,
            lagoon,
        }
    }


    fn respec(&mut self, spec: OpSpecId) -> bool {
        if spec == self.spec {
            return false;
        }
        *self = Self::with_lagoon(spec, self.lagoon);
        true
    }


    pub fn holds(&self, address: &Address) -> bool {
        self.inner.contains(address)
    }
}

impl<CTX> PrecompileProvider<CTX> for OpPrecompileSet
where
    CTX: ContextTr<Cfg: Cfg<Spec = OpSpecId>>,
{
    type Output = InterpreterResult;

    fn set_spec(&mut self, spec: OpSpecId) -> bool {
        self.respec(spec)
    }

    fn run(
        &mut self,
        context: &mut CTX,
        inputs: &CallInputs,
    ) -> Result<Option<InterpreterResult>, String> {
        self.inner.run(context, inputs)
    }

    fn warm_addresses(&self) -> Box<impl Iterator<Item = Address>> {
        self.inner.warm_addresses()
    }

    fn contains(&self, address: &Address) -> bool {
        self.inner.contains(address)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn karst_caps_the_pairing_and_keeps_the_rest() {
        let capped = OpPrecompileSet::new(OpSpecId::KARST);
        let jovian = OpPrecompileSet::new(OpSpecId::JOVIAN);
        let pair = |s: &OpPrecompileSet, n: usize| {
            let p = s.inner.precompiles.get(&bn254::pair::ADDRESS).unwrap();
            p.execute(&vec![0u8; n], u64::MAX, 0).unwrap()
        };

        assert!(pair(&capped, 57_600).halt_reason().is_none());
        assert!(pair(&capped, 57_792).halt_reason().is_some());
        assert!(pair(&jovian, 57_792).halt_reason().is_none());
        assert_eq!(
            capped.inner.precompiles.addresses().count(),
            karst().addresses().count()
        );
        for a in karst().addresses() {
            assert!(capped.holds(a), "{a}");
        }
    }



    #[test]
    fn lagoon_caps_the_bls12_381_msms_and_pairing() {
        use revm::precompile::bls12_381_const::{G1_MSM_ADDRESS, G2_MSM_ADDRESS, PAIRING_ADDRESS};
        let lagoon = OpPrecompileSet::with_lagoon(OpSpecId::KARST, true);
        let karst_ = OpPrecompileSet::new(OpSpecId::KARST);
        let too_long = |s: &OpPrecompileSet, a: &Address, n: usize| {
            let p = s.inner.precompiles.get(a).unwrap();
            let r = p.execute(&vec![0u8; n], u64::MAX, 0);
            format!("{r:?}").contains("Lagoon")
        };
        for (a, cap, pair) in [
            (G1_MSM_ADDRESS, LAGOON_G1_MSM_MAX_INPUT_SIZE, 160),
            (G2_MSM_ADDRESS, LAGOON_G2_MSM_MAX_INPUT_SIZE, 288),
            (PAIRING_ADDRESS, LAGOON_PAIRING_MAX_INPUT_SIZE, 384),
        ] {
            assert_eq!(cap % pair, 0, "{a}");
            assert!(
                too_long(&lagoon, &a, cap + pair),
                "{a}: one pair over Lagoon's cap"
            );
            assert!(!too_long(&lagoon, &a, cap), "{a}: at Lagoon's cap");
            assert!(
                !too_long(&karst_, &a, cap + pair),
                "{a}: Karst's cap is higher"
            );
        }

        assert_eq!(
            lagoon.inner.precompiles.addresses().count(),
            karst_.inner.precompiles.addresses().count()
        );
        let p = lagoon.inner.precompiles.get(&bn254::pair::ADDRESS).unwrap();
        assert!(p
            .execute(&vec![0u8; 57_792], u64::MAX, 0)
            .unwrap()
            .halt_reason()
            .is_some());

        let mut s = OpPrecompileSet::with_lagoon(OpSpecId::JOVIAN, true);
        assert!(s.respec(OpSpecId::KARST));
        assert!(too_long(
            &s,
            &G1_MSM_ADDRESS,
            LAGOON_G1_MSM_MAX_INPUT_SIZE + 160
        ));
    }
}
