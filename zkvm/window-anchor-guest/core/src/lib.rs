








































































pub mod blob;
pub mod error;
pub mod fork_schedule;
pub mod gindex;
pub mod header;











pub use blob::{decode_blob, BidTarget, Witness, BLOB_MAGIC, BLOB_MAGIC_BID};
pub use error::Error;
pub use fork_schedule::{
    fork_at, payload_field_count, payload_tree_depth, ForkVersion, Schedule, CAPELLA_SLOT,
    DENEB_SLOT, ELECTRA_SLOT, FULU_SLOT, GLOAS_SLOT, MAINNET, SEPOLIA, SLOTS_PER_HISTORICAL_ROOT,
};
pub use gindex::{
    depth_for_gindex, state_to_block_root_gindex, PathKind, BID_PARENT_HASH_TO_BLOCK_ROOT_GINDEX,
    BLOCK_STATE_ROOT_GINDEX, PAYLOAD_TO_BLOCK_ROOT_GINDEX,
};

use beacon_cl_core::fork::{branch_root, verify_branch};
use beacon_cl_core::ssz::{merkleize, Bytes32};
use fork_schedule::{PAYLOAD_BLOCK_HASH_POSITION, PAYLOAD_BLOCK_NUMBER_POSITION};





pub const ANCHOR_KIND: u64 = 0x4101;







const _: () = assert!(
    depth_for_gindex(BLOCK_STATE_ROOT_GINDEX) == 3,
    "Witness::branch_state_root is [Bytes32; 3]; gindex 11 no longer implies depth 3"
);
const _: () = assert!(
    depth_for_gindex(PAYLOAD_TO_BLOCK_ROOT_GINDEX) == 7,
    "Witness::branch_payload is [Bytes32; 7]; gindex 201 no longer implies depth 7"
);
const _: () = assert!(
    depth_for_gindex(BID_PARENT_HASH_TO_BLOCK_ROOT_GINDEX) == 14,
    "BidTarget::branch is [Bytes32; 14]; the bid gindex no longer implies depth 14"
);


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Statement {

    pub kind: u64,

    pub anchor_beacon_root: Bytes32,

    pub el_block_number: u64,

    pub el_block_hash: Bytes32,

    pub anchor_slot: u64,


    pub target_slot: u64,
}
















































pub fn run(blob: &[u8]) -> Result<Statement, Error> {
    run_on(&MAINNET, blob)
}



pub fn run_on(schedule: &Schedule, blob: &[u8]) -> Result<Statement, Error> {
    let w = decode_blob(blob)?;


    let fork_anchor = schedule.fork_at(w.anchor_slot)?;
    let fork_target = schedule.fork_at(w.target_slot)?;


    let (target_block_root, number_leaf, el_block_hash) = match &w.bid {
        None => payload_target(&w, fork_target)?,
        Some(bid) => bid_target(&w, bid, fork_target)?,
    };



    let gindex =
        state_to_block_root_gindex(schedule, fork_anchor, w.path, w.anchor_slot, w.target_slot)?;
    let expected_siblings = depth_for_gindex(gindex);
    if w.siblings.len() != expected_siblings {
        return Err(Error::SiblingCountMismatch {
            gindex,
            expected: expected_siblings,
            got: w.siblings.len(),
        });
    }
    if !verify_branch(
        &target_block_root,
        &w.siblings,
        gindex,
        &w.anchor_state_root,
    ) {
        return Err(Error::BlockRootBranchInvalid { gindex });
    }



    let anchor_beacon_root = branch_root(
        &w.anchor_state_root,
        &w.branch_state_root,
        BLOCK_STATE_ROOT_GINDEX,
    )
    .ok_or(Error::SiblingCountMismatch {
        gindex: BLOCK_STATE_ROOT_GINDEX,
        expected: depth_for_gindex(BLOCK_STATE_ROOT_GINDEX),
        got: w.branch_state_root.len(),
    })?;


    if number_leaf[8..] != [0u8; 24] {
        return Err(Error::BlockNumberLeafNotCanonical);
    }
    let mut n = [0u8; 8];
    n.copy_from_slice(&number_leaf[..8]);
    let el_block_number = u64::from_le_bytes(n);

    Ok(Statement {
        kind: ANCHOR_KIND,
        anchor_beacon_root,
        el_block_number,
        el_block_hash,
        anchor_slot: w.anchor_slot,
        target_slot: w.target_slot,
    })
}



fn payload_target(
    w: &Witness,
    fork_target: ForkVersion,
) -> Result<(Bytes32, Bytes32, Bytes32), Error> {
    if fork_target == ForkVersion::Gloas {
        return Err(Error::TargetShapeForkMismatch {
            target_slot: w.target_slot,
        });
    }



    let expected_leaves = payload_field_count(fork_target);
    if w.payload_leaves.len() != expected_leaves {
        return Err(Error::PayloadLeafCountMismatch {
            expected: expected_leaves,
            got: w.payload_leaves.len(),
        });
    }
    let payload_root = merkleize(&w.payload_leaves, payload_tree_depth(fork_target));


    let target_block_root = branch_root(
        &payload_root,
        &w.branch_payload,
        PAYLOAD_TO_BLOCK_ROOT_GINDEX,
    )
    .ok_or(Error::SiblingCountMismatch {
        gindex: PAYLOAD_TO_BLOCK_ROOT_GINDEX,
        expected: depth_for_gindex(PAYLOAD_TO_BLOCK_ROOT_GINDEX),
        got: w.branch_payload.len(),
    })?;


    Ok((
        target_block_root,
        w.payload_leaves[PAYLOAD_BLOCK_NUMBER_POSITION],
        w.payload_leaves[PAYLOAD_BLOCK_HASH_POSITION],
    ))
}




fn bid_target(
    w: &Witness,
    bid: &BidTarget,
    fork_target: ForkVersion,
) -> Result<(Bytes32, Bytes32, Bytes32), Error> {
    if fork_target != ForkVersion::Gloas {
        return Err(Error::TargetShapeForkMismatch {
            target_slot: w.target_slot,
        });
    }
    let target_block_root = branch_root(
        &bid.parent_block_hash,
        &bid.branch,
        BID_PARENT_HASH_TO_BLOCK_ROOT_GINDEX,
    )
    .ok_or(Error::BidBranchInvalid)?;
    if header::keccak256(&bid.header) != bid.parent_block_hash {
        return Err(Error::HeaderNotParentBlock);
    }
    let number = header::header_number(&bid.header)?;
    Ok((
        target_block_root,
        beacon_cl_core::ssz::uint64_leaf(number),
        bid.parent_block_hash,
    ))
}
