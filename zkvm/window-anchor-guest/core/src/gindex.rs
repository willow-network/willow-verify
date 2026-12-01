








































use crate::error::Error;
use crate::fork_schedule::{
    ForkVersion, Schedule, BLOCK_ROOTS_TREE_DEPTH, HISTORICAL_ROOTS_LIMIT_DEPTH,
    SLOTS_PER_HISTORICAL_ROOT,
};
use beacon_cl_core::fork::state_position_gindex;
use beacon_cl_core::ssz::{compose_gindex, progressive_field_gindex};





pub const BLOCK_ROOTS_POSITION: usize = 5;




pub const HISTORICAL_SUMMARIES_POSITION: usize = 27;



pub const BLOCK_SUMMARY_ROOT_POSITION: u64 = 0;







pub const BLOCK_STATE_ROOT_GINDEX: u64 = 11;











pub const PAYLOAD_TO_BLOCK_ROOT_GINDEX: u64 = 201;


pub const BODY_SIGNED_BID_POSITION: u64 = 10;




pub const BID_PARENT_HASH_TO_BODY_ROOT_GINDEX: u64 = compose_gindex(
    compose_gindex(progressive_field_gindex(BODY_SIGNED_BID_POSITION), 2),
    progressive_field_gindex(0),
);


pub const BID_PARENT_HASH_TO_BLOCK_ROOT_GINDEX: u64 =
    compose_gindex(12, BID_PARENT_HASH_TO_BODY_ROOT_GINDEX);

const _: () = assert!(
    BID_PARENT_HASH_TO_BODY_ROOT_GINDEX == 2856,
    "not the light-client spec's EXECUTION_BLOCK_HASH_GINDEX_GLOAS"
);


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathKind {

    Recent,

    Historical,
}

impl PathKind {









    pub const fn from_u8(b: u8) -> Result<Self, Error> {
        match b {
            0 => Ok(PathKind::Recent),
            1 => Ok(PathKind::Historical),
            got => Err(Error::BadPathKind { got }),
        }
    }
}




pub use beacon_cl_core::fork::depth_for_gindex;








pub fn state_to_block_root_gindex(
    schedule: &Schedule,
    fork: ForkVersion,
    path: PathKind,
    anchor_slot: u64,
    target_slot: u64,
) -> Result<u64, Error> {
    match path {
        PathKind::Recent => {
            if target_slot >= anchor_slot {
                return Err(Error::TargetNotBeforeAnchor {
                    anchor_slot,
                    target_slot,
                });
            }

            if anchor_slot - target_slot > SLOTS_PER_HISTORICAL_ROOT {
                return Err(Error::TargetOutsideRecentRange {
                    anchor_slot,
                    target_slot,
                });
            }
            let g = state_position_gindex(fork, BLOCK_ROOTS_POSITION);
            Ok((g << BLOCK_ROOTS_TREE_DEPTH) | (target_slot % SLOTS_PER_HISTORICAL_ROOT))
        }
        PathKind::Historical => {


            if target_slot < schedule.capella {
                return Err(Error::PreCapellaSlot { slot: target_slot });
            }
            let chunk = (target_slot - schedule.capella) / SLOTS_PER_HISTORICAL_ROOT;
            let idx = target_slot % SLOTS_PER_HISTORICAL_ROOT;
            if chunk >= 1u64 << HISTORICAL_ROOTS_LIMIT_DEPTH {
                return Err(Error::HistoricalChunkOutOfRange { chunk });
            }


            let mut g = state_position_gindex(fork, HISTORICAL_SUMMARIES_POSITION);

            g *= 2;

            g = (g << HISTORICAL_ROOTS_LIMIT_DEPTH) | chunk;

            g = g * 2 + BLOCK_SUMMARY_ROOT_POSITION;

            Ok((g << BLOCK_ROOTS_TREE_DEPTH) | idx)
        }
    }
}




















