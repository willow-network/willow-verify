
















use crate::error::Error;
pub use beacon_cl_core::fork::ForkVersion;




pub const CAPELLA_SLOT: u64 = 6_209_536;

pub const DENEB_SLOT: u64 = 8_626_176;


pub const ELECTRA_SLOT: u64 = 11_649_024;

pub const FULU_SLOT: u64 = 13_164_544;



pub const GLOAS_SLOT: u64 = beacon_cl_core::fork::MAINNET_GLOAS_SLOT;



#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub capella: u64,
    pub deneb: u64,
    pub electra: u64,
    pub fulu: u64,
    pub gloas: u64,
}

pub const MAINNET: Schedule = Schedule {
    capella: CAPELLA_SLOT,
    deneb: DENEB_SLOT,
    electra: ELECTRA_SLOT,
    fulu: FULU_SLOT,
    gloas: GLOAS_SLOT,
};


pub const SEPOLIA: Schedule = Schedule {
    capella: 1_818_624,
    deneb: 4_243_456,
    electra: 7_118_848,
    fulu: 8_724_480,
    gloas: 11_296_768,
};

impl Schedule {

    pub fn fork_at(&self, slot: u64) -> Result<ForkVersion, Error> {
        if slot >= self.gloas {
            Ok(ForkVersion::Gloas)
        } else if slot >= self.fulu {
            Ok(ForkVersion::Fulu)
        } else if slot >= self.electra {
            Ok(ForkVersion::Electra)
        } else if slot >= self.deneb {
            Ok(ForkVersion::Deneb)
        } else if slot >= self.capella {
            Ok(ForkVersion::Capella)
        } else {
            Err(Error::PreCapellaSlot { slot })
        }
    }
}

const _: () = assert!(
    SEPOLIA.capella.is_multiple_of(SLOTS_PER_HISTORICAL_ROOT),
    "Sepolia's Capella slot is not a period boundary; the historical chunk arithmetic breaks"
);



pub const SLOTS_PER_HISTORICAL_ROOT: u64 = 8192;



pub const BLOCK_ROOTS_TREE_DEPTH: usize = SLOTS_PER_HISTORICAL_ROOT.trailing_zeros() as usize;



pub const HISTORICAL_ROOTS_LIMIT_DEPTH: usize = 24;






const _: () = assert!(
    CAPELLA_SLOT.is_multiple_of(SLOTS_PER_HISTORICAL_ROOT),
    "CAPELLA_SLOT is no longer a multiple of SLOTS_PER_HISTORICAL_ROOT; \
     `chunk = (slot - CAPELLA_SLOT)/8192` and `idx = slot % 8192` no longer \
     describe the same period. Rework state_to_block_root_gindex."
);
const _: () = assert!(
    CAPELLA_SLOT < DENEB_SLOT
        && DENEB_SLOT < ELECTRA_SLOT
        && ELECTRA_SLOT < FULU_SLOT
        && FULU_SLOT < GLOAS_SLOT,
    "the fork schedule is not monotonic; `fork_at`'s descending ladder is wrong"
);





pub const CAPELLA_PAYLOAD_FIELDS: usize = 15;




pub const DENEB_PAYLOAD_FIELDS: usize = 17;



pub const PAYLOAD_BLOCK_NUMBER_POSITION: usize = 6;




pub const PAYLOAD_BLOCK_HASH_POSITION: usize = 12;

const _: () = assert!(
    PAYLOAD_BLOCK_NUMBER_POSITION < CAPELLA_PAYLOAD_FIELDS
        && PAYLOAD_BLOCK_HASH_POSITION < CAPELLA_PAYLOAD_FIELDS,
    "block_number/block_hash must exist in the SMALLEST payload shape too, \
     otherwise the Capella path indexes past its leaf list"
);



pub fn fork_at(slot: u64) -> Result<ForkVersion, Error> {
    MAINNET.fork_at(slot)
}





pub const fn payload_field_count(fork: ForkVersion) -> usize {
    match fork {
        ForkVersion::Capella => CAPELLA_PAYLOAD_FIELDS,
        ForkVersion::Deneb => DENEB_PAYLOAD_FIELDS,
        ForkVersion::Electra => DENEB_PAYLOAD_FIELDS,
        ForkVersion::Fulu => DENEB_PAYLOAD_FIELDS,
        ForkVersion::Gloas => 0,
    }
}





pub const fn payload_tree_depth(fork: ForkVersion) -> usize {
    payload_field_count(fork)
        .next_power_of_two()
        .trailing_zeros() as usize
}











