







































































#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReceiptGate {

    pub deposits: bool,


    pub nitro: bool,


    pub fee_currency: bool,


    pub pol: bool,


    pub post_exec: bool,
}





















pub const DEPOSIT_TX_TYPE: u8 = 0x7E;




pub const NITRO_TX_TYPES: [u8; 6] = [0x64, 0x65, 0x66, 0x68, 0x69, 0x6A];


pub const FEE_CURRENCY_TX_TYPE: u8 = 0x7B;



pub const POST_EXEC_TX_TYPE: u8 = 0x7D;

pub const POST_EXEC_VERSION: u8 = 1;





pub fn lagoon_time(chain_id: u64) -> Option<u64> {
    match chain_id {
        OP_MAINNET | UNICHAIN | INK | 1868 => Some(1_799_683_201),
        11_155_420 | 1301 | 763_373 => Some(1_796_918_401),
        _ => None,
    }
}




pub fn post_exec_allowed(chain_id: u64) -> bool {
    lagoon_time(chain_id).is_some()
}



pub const OP_STACK_CHAIN_IDS: [u64; 4] = [8453, 10, 130, 57073];


pub const NITRO_CHAIN_IDS: [u64; 2] = [42161, 4663];






pub const SERVED_OP_STACK_CHAIN_IDS: [u64; 16] = [
    1868, 7_777_777, 480, 11_155_420, 84_532, 1301, 763_373, CELO, X_LAYER, KATANA, OPBNB, MEGAETH,
    MANTLE, SWELLCHAIN, MODE, FRAXTAL,
];

pub const SWELLCHAIN: u64 = 1923;

pub const MODE: u64 = 34_443;

pub const FRAXTAL: u64 = 252;



pub const MEGAETH: u64 = 4_326;



pub const MANTLE: u64 = 5_000;


pub const SERVED_NITRO_CHAIN_IDS: [u64; 5] = [421_614, 46_630, APECHAIN, PLUME, XAI];

pub const PLUME: u64 = 98_866;

pub const XAI: u64 = 660_279;

pub const X_LAYER: u64 = 196;

pub const APECHAIN: u64 = 33_139;


pub const MONAD: u64 = 143;

pub const MONAD_TESTNET: u64 = 10_143;








pub const SONIC: u64 = 146;

pub const KATANA: u64 = 747_474;


pub const OPBNB: u64 = 204;


pub const BERACHAIN: u64 = 80_094;

pub const POL_CHAIN_IDS: [u64; 1] = [BERACHAIN];

pub const CELO: u64 = 42_220;




pub const POLYGON: u64 = 137;

pub const STATE_SYNC_TX_TYPE: u8 = 0x7F;

pub const STATE_SYNC_CHAIN_IDS: [u64; 1] = [POLYGON];

pub const FEE_CURRENCY_CHAIN_IDS: [u64; 1] = [CELO];



pub fn receipt_gate(chain_id: u64) -> ReceiptGate {
    ReceiptGate {
        deposits: OP_STACK_CHAIN_IDS.contains(&chain_id)
            || SERVED_OP_STACK_CHAIN_IDS.contains(&chain_id),
        nitro: NITRO_CHAIN_IDS.contains(&chain_id) || SERVED_NITRO_CHAIN_IDS.contains(&chain_id),
        fee_currency: FEE_CURRENCY_CHAIN_IDS.contains(&chain_id),
        pol: POL_CHAIN_IDS.contains(&chain_id),
        post_exec: post_exec_allowed(chain_id),
    }
}

















































































































pub const OP_MAINNET: u64 = 10;
pub const UNICHAIN: u64 = 130;



pub const INK: u64 = 57073;











































































































































































































