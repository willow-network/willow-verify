







pub mod block;
mod memguard;
pub mod precompiles;

use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
pub use alloy_rpc_types_eth::{state::StateOverride, BlockOverrides};
use op_revm::{DefaultOp, OpBuilder, OpHaltReason, OpSpecId, OpTransaction, OpTransactionError};
use revm::context::result::{EVMError, ExecutionResult, HaltReason, InvalidTransaction, Output};
use revm::context::{BlockEnv, CfgEnv, Context, TxEnv};
use revm::context_interface::block::BlobExcessGasAndPrice;
use revm::context_interface::transaction::{AccessList, AccessListItem};
use revm::database::CacheDB;
use revm::database_interface::DBErrorMarker;
use revm::primitives::{AddressMap, TxKind};
use revm::state::{Account as EvmAccount, AccountInfo, AccountStatus, Bytecode, EvmStorageSlot};
use revm::{Database, DatabaseCommit, DatabaseRef, ExecuteEvm};


pub const UNICHAIN: u64 = 130;

pub const OP_MAINNET: u64 = 10;

pub const INK: u64 = 57073;

pub const WORLD_CHAIN: u64 = 480;

pub const SONEIUM: u64 = 1868;

pub const GAS_CAP: u64 = 50_000_000;



#[derive(Debug)]
pub struct Chain {
    pub id: u64,
    pub name: &'static str,

    forks: &'static [(u64, OpSpecId)],

    lagoon: Option<u64>,


    next: Option<(&'static str, u64)>,
}


const KARST: u64 = 1_783_526_401;
const LAGOON: Option<u64> = Some(1_799_683_201);


pub const CHAINS: [Chain; 5] = [

    Chain {
        id: UNICHAIN,
        name: "Unichain",
        forks: &[
            (1_730_748_359, OpSpecId::GRANITE),
            (1_736_445_601, OpSpecId::HOLOCENE),
            (1_746_806_401, OpSpecId::ISTHMUS),
            (1_764_691_201, OpSpecId::JOVIAN),
            (KARST, OpSpecId::KARST),
        ],
        lagoon: LAGOON,
        next: None,
    },

    Chain {
        id: OP_MAINNET,
        name: "OP Mainnet",
        forks: &[
            (1_686_068_903, OpSpecId::REGOLITH),
            (1_704_992_401, OpSpecId::CANYON),
            (1_710_374_401, OpSpecId::ECOTONE),
            (1_720_627_201, OpSpecId::FJORD),
            (1_726_070_401, OpSpecId::GRANITE),
            (1_736_445_601, OpSpecId::HOLOCENE),
            (1_746_806_401, OpSpecId::ISTHMUS),
            (1_764_691_201, OpSpecId::JOVIAN),
            (KARST, OpSpecId::KARST),
        ],
        lagoon: LAGOON,
        next: None,
    },

    Chain {
        id: INK,
        name: "Ink",
        forks: &[
            (1_733_498_411, OpSpecId::GRANITE),
            (1_742_396_400, OpSpecId::HOLOCENE),
            (1_746_806_401, OpSpecId::ISTHMUS),
            (1_764_691_201, OpSpecId::JOVIAN),
            (KARST, OpSpecId::KARST),
        ],
        lagoon: LAGOON,
        next: None,
    },

    Chain {
        id: WORLD_CHAIN,
        name: "World Chain",
        forks: &[
            (1_719_335_639, OpSpecId::ECOTONE),
            (1_721_826_000, OpSpecId::FJORD),
            (1_727_780_400, OpSpecId::GRANITE),
            (1_738_238_400, OpSpecId::HOLOCENE),
            (1_764_072_000, OpSpecId::ISTHMUS),
            (1_777_593_600, OpSpecId::JOVIAN),
            (1_789_992_000, OpSpecId::KARST),
        ],
        lagoon: None,
        next: None,
    },

    Chain {
        id: SONEIUM,
        name: "Soneium",
        forks: &[
            (1_733_134_751, OpSpecId::GRANITE),
            (1_738_573_200, OpSpecId::HOLOCENE),
            (1_746_806_401, OpSpecId::ISTHMUS),
            (1_764_691_201, OpSpecId::JOVIAN),
            (KARST, OpSpecId::KARST),
        ],
        lagoon: LAGOON,
        next: None,
    },
];


pub fn chain(id: u64) -> Option<&'static Chain> {
    CHAINS.iter().find(|c| c.id == id)
}

impl Chain {

    pub fn spec(&self, timestamp: u64) -> Result<OpSpecId, String> {
        if let Some((fork, at)) = self.next.filter(|(_, at)| timestamp >= *at) {
            return Err(format!(
                "{}'s {fork} rules (from time {at}) are not run here yet",
                self.name
            ));
        }
        self.forks
            .iter()
            .rev()
            .find(|(at, _)| timestamp >= *at)
            .map(|f| f.1)
            .ok_or_else(|| {
                format!(
                    "{}'s blocks before its Bedrock genesis are not run here",
                    self.name
                )
            })
    }
}



pub fn lagoon(chain_id: u64, timestamp: u64) -> bool {
    chain(chain_id).is_some_and(|c| c.lagoon.is_some_and(|t| timestamp >= t))
}



pub fn spec(chain_id: u64, timestamp: u64) -> Result<OpSpecId, String> {
    chain(chain_id)
        .ok_or_else(|| format!("chain {chain_id}'s calls are not run on the OP stack here"))?
        .spec(timestamp)
}





























#[derive(Clone, Debug, Default, PartialEq)]
pub struct Account {
    pub balance: U256,
    pub nonce: u64,
    pub code_hash: B256,

    pub code: Option<Bytes>,
}



pub trait State {
    fn basic(&self, address: Address) -> Option<Account>;
    fn storage(&self, address: Address, slot: U256) -> U256;
    fn code(&self, hash: B256) -> Option<Bytes>;
    fn block_hash(&self, number: u64) -> Option<B256>;
}


#[derive(Clone, Debug)]
pub struct Block {
    pub chain_id: u64,
    pub number: u64,
    pub timestamp: u64,
    pub gas_limit: u64,
    pub base_fee: u64,
    pub mix_hash: B256,
    pub beneficiary: Address,
}


#[derive(Clone, Debug, Default)]
pub struct Call {
    pub from: Address,
    pub to: Option<Address>,
    pub gas: Option<u64>,
    pub gas_price: Option<u128>,
    pub max_fee_per_gas: Option<u128>,
    pub max_priority_fee_per_gas: Option<u128>,
    pub value: U256,
    pub data: Bytes,
    pub access_list: Vec<(Address, Vec<B256>)>,
}

impl Call {

    fn price(&self, base_fee: u64) -> u128 {
        if let Some(p) = self.gas_price {
            return p;
        }
        match (self.max_fee_per_gas, self.max_priority_fee_per_gas) {
            (None, None) => 0,
            (cap, tip) => cap
                .unwrap_or(u128::MAX)
                .min(u128::from(base_fee).saturating_add(tip.unwrap_or(0))),
        }
    }
}


#[derive(Debug, PartialEq)]
pub enum Outcome {
    Returned(Bytes),
    Reverted(Bytes),

    Halted(String),

    Invalid(String),

    NoBlockHash(u64),

    Refused(String),

    Internal(String),
}


#[derive(Debug)]
pub(crate) enum Unreadable {
    BlockHash(u64),
    Code(B256),
}

impl std::fmt::Display for Unreadable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BlockHash(n) => write!(f, "the hash of block {n}"),
            Self::Code(h) => write!(f, "code {h}"),
        }
    }
}
impl std::error::Error for Unreadable {}
impl DBErrorMarker for Unreadable {}


pub(crate) struct Db<'a>(pub(crate) &'a dyn State);

impl std::fmt::Debug for Db<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Db")
    }
}

impl DatabaseRef for Db<'_> {
    type Error = Unreadable;

    fn basic_ref(&self, address: Address) -> Result<Option<AccountInfo>, Unreadable> {
        Ok(self.0.basic(address).map(|a| AccountInfo {
            balance: a.balance,
            nonce: a.nonce,
            code_hash: a.code_hash,
            account_id: None,
            code: a.code.map(Bytecode::new_raw),
        }))
    }

    fn code_by_hash_ref(&self, code_hash: B256) -> Result<Bytecode, Unreadable> {
        self.0
            .code(code_hash)
            .map(Bytecode::new_raw)
            .ok_or(Unreadable::Code(code_hash))
    }

    fn storage_ref(&self, address: Address, index: U256) -> Result<U256, Unreadable> {
        Ok(self.0.storage(address, index))
    }

    fn block_hash_ref(&self, number: u64) -> Result<B256, Unreadable> {
        self.0
            .block_hash(number)
            .ok_or(Unreadable::BlockHash(number))
    }
}




fn routable(m: &str, instead: &str) -> String {
    let lower = m.to_lowercase();
    match ["limit", "rate", "not supported", "unsupported"]
        .iter()
        .any(|w| lower.contains(w))
    {
        true => instead.to_string(),
        false => m.to_string(),
    }
}


fn halted(reason: &OpHaltReason) -> String {
    let base = match reason {
        OpHaltReason::Base(h) => h,
        OpHaltReason::FailedDeposit => return "failed deposit".into(),
    };
    match base {
        HaltReason::OutOfGas(_) => "out of gas".into(),
        HaltReason::OpcodeNotFound | HaltReason::InvalidFEOpcode | HaltReason::NotActivated => {
            "invalid opcode".into()
        }
        HaltReason::InvalidJump => "invalid jump destination".into(),
        HaltReason::StackUnderflow => "stack underflow".into(),
        HaltReason::StackOverflow => "stack overflow (1024 entries)".into(),
        HaltReason::OutOfOffset => "return data out of bounds".into(),
        HaltReason::CreateCollision => "contract address collision".into(),
        HaltReason::PrecompileError | HaltReason::PrecompileErrorWithContext(_) => {
            "precompile failed".into()
        }
        HaltReason::NonceOverflow => "nonce uint64 overflow".into(),
        HaltReason::CreateContractSizeLimit => "max code size exceeded".into(),
        HaltReason::CreateContractStartingWithEF => "invalid code: must not begin with 0xef".into(),
        HaltReason::CreateInitCodeSizeLimit => "max initcode size exceeded".into(),
        HaltReason::CallTooDeep => "max call depth exceeded".into(),
        HaltReason::OutOfFunds => "insufficient balance for transfer".into(),
        other => routable(&format!("{other:?}"), "the call halted"),
    }
}


fn invalid(e: &InvalidTransaction) -> String {
    use InvalidTransaction as I;
    let m = match e {
        I::CallGasCostMoreThanGasLimit {
            initial_gas,
            gas_limit,
        } => format!("intrinsic gas too low: have {gas_limit}, want {initial_gas}"),
        I::GasFloorMoreThanGasLimit {
            gas_floor,
            gas_limit,
        } => {
            format!("insufficient gas for floor data gas cost: have {gas_limit}, want {gas_floor}")
        }
        I::LackOfFundForMaxFee { fee, balance } => {
            return format!("insufficient funds for gas * price + value: have {balance} want {fee}")
        }
        I::PriorityFeeGreaterThanMaxFee => {
            "max priority fee per gas higher than max fee per gas".into()
        }
        I::GasPriceLessThanBasefee => "max fee per gas less than block base fee".into(),
        I::CreateInitCodeSizeLimit => "max initcode size exceeded".into(),
        other => routable(
            &other.to_string(),
            "the transaction can't run at this block",
        ),
    };
    format!("invalid transaction: {m}")
}



#[derive(Clone, Copy, Debug)]
pub struct Overrides<'a> {
    pub state: &'a StateOverride,
    pub block: &'a BlockOverrides,

    pub blob_base_fee: Option<U256>,
}


pub fn call(state: &dyn State, block: &Block, call: &Call, overrides: Overrides<'_>) -> Outcome {
    measured(state, block, call, overrides).outcome
}





#[derive(Debug, PartialEq)]
pub struct Measured {
    pub outcome: Outcome,
    pub used: u64,
    pub peak: u64,
    pub out_of_gas: bool,
    pub intrinsic: bool,
}


struct Ready<'a> {
    spec: OpSpecId,
    cfg: CfgEnv<OpSpecId>,
    block_env: BlockEnv,
    db: CacheDB<Db<'a>>,
    tx: OpTransaction<TxEnv>,
}


fn ready<'a>(
    state: &'a dyn State,
    block: &Block,
    call: &Call,
    overrides: Overrides<'_>,
) -> Result<Ready<'a>, Outcome> {
    let spec = match spec(block.chain_id, block.timestamp) {
        Ok(spec) => spec,
        Err(why) => return Err(Outcome::Refused(why)),
    };
    let mut cfg = CfgEnv::new()
        .with_chain_id(block.chain_id)
        .with_spec_and_mainnet_gas_params(spec);
    cfg.disable_nonce_check = true;
    cfg.disable_eip3607 = true;
    cfg.disable_block_gas_limit = true;
    cfg.disable_base_fee = true;

    cfg.disable_fee_charge = true;
    cfg.tx_gas_limit_cap = Some(u64::MAX);
    let mut block_env = BlockEnv {
        number: U256::from(block.number),
        beneficiary: block.beneficiary,
        timestamp: U256::from(block.timestamp),
        gas_limit: block.gas_limit,
        basefee: block.base_fee,
        difficulty: U256::ZERO,
        prevrandao: Some(block.mix_hash),

        blob_excess_gas_and_price: Some(BlobExcessGasAndPrice {
            excess_blob_gas: 0,
            blob_gasprice: 1,
        }),
        slot_num: 0,
    };
    let mut db = CacheDB::new(Db(state));
    apply_block(
        overrides.block,
        overrides.blob_base_fee,
        &mut db,
        &mut block_env,
    );
    for (address, o) in overrides.state {
        if let Err(e) = apply_account(*address, o, &mut db) {
            return Err(Outcome::Internal(e));
        }
    }
    let price = call.price(block_env.basefee);
    if price == 0 {
        block_env.basefee = 0;
    }
    let eip1559 = call.max_fee_per_gas.is_some() || call.max_priority_fee_per_gas.is_some();
    if call
        .max_fee_per_gas
        .is_some_and(|cap| block_env.basefee > 0 && cap < u128::from(block_env.basefee))
    {
        return Err(Outcome::Invalid(invalid(
            &InvalidTransaction::GasPriceLessThanBasefee,
        )));
    }
    let gas_price = match eip1559 {
        true => call
            .max_fee_per_gas
            .unwrap_or(match call.max_priority_fee_per_gas {
                Some(_) => u128::MAX,
                None => 0,
            }),
        false => call.gas_price.unwrap_or(0),
    };
    let mut gas_limit = call.gas.unwrap_or(GAS_CAP).min(GAS_CAP);

    if call.gas.is_none() && gas_price > 0 {
        let balance = revm::Database::basic(&mut db, call.from)
            .ok()
            .flatten()
            .map_or(U256::ZERO, |a| a.balance);
        let Some(left) = balance.checked_sub(call.value) else {
            return Err(Outcome::Invalid(invalid(
                &InvalidTransaction::LackOfFundForMaxFee {
                    fee: Box::new(call.value),
                    balance: Box::new(balance),
                },
            )));
        };
        let allowance: u64 = (left / U256::from(gas_price)).saturating_to();
        gas_limit = gas_limit.min(allowance).min(block_env.gas_limit);
    }
    let base = TxEnv {
        tx_type: match (eip1559, call.access_list.is_empty()) {
            (true, _) => 2,
            (false, false) => 1,
            (false, true) => 0,
        },
        caller: call.from,
        gas_limit,
        gas_price,
        gas_priority_fee: eip1559.then(|| call.max_priority_fee_per_gas.unwrap_or(0)),
        kind: call.to.map_or(TxKind::Create, TxKind::Call),
        value: call.value,
        data: call.data.clone(),
        chain_id: Some(block.chain_id),
        access_list: AccessList(
            call.access_list
                .iter()
                .map(|(address, keys)| AccessListItem {
                    address: *address,
                    storage_keys: keys.clone(),
                })
                .collect(),
        ),
        ..Default::default()
    };
    let tx = OpTransaction {
        base,
        enveloped_tx: Some(Bytes::new()),
        deposit: Default::default(),
    };
    Ok(Ready {
        spec,
        cfg,
        block_env,
        db,
        tx,
    })
}


pub fn measured(
    state: &dyn State,
    block: &Block,
    call: &Call,
    overrides: Overrides<'_>,
) -> Measured {
    let Ready {
        spec,
        cfg,
        block_env,
        db,
        tx,
    } = match ready(state, block, call, overrides) {
        Ok(r) => r,
        Err(outcome) => return not_run(outcome),
    };
    let mut evm = Context::op()
        .with_db(db)
        .with_block(block_env)
        .with_cfg(cfg)
        .build_op()
        .with_precompiles(precompiles::OpPrecompileSet::with_lagoon(
            spec,
            lagoon(block.chain_id, block.timestamp),
        ));
    memguard::guard(&mut evm.0.instruction);
    match evm.transact(tx) {
        Ok(r) => {
            let gas = r.result.gas();
            let (used, peak) = (
                gas.tx_gas_used(),
                gas.total_gas_spent().max(gas.floor_gas()),
            );
            let out_of_gas = matches!(&r.result, ExecutionResult::Halt {
                reason: OpHaltReason::Base(HaltReason::OutOfGas(e)), ..
            } if *e != revm::context::result::OutOfGasError::InvalidOperand);
            Measured {
                outcome: outcome_of(r.result),
                used,
                peak,
                out_of_gas,
                intrinsic: false,
            }
        }
        Err(e) => not_run_for(e),
    }
}


fn outcome_of(r: ExecutionResult<OpHaltReason>) -> Outcome {
    match r {
        ExecutionResult::Success { output, .. } => Outcome::Returned(match output {
            Output::Call(b) | Output::Create(b, _) => b,
        }),
        ExecutionResult::Revert { output, .. } => Outcome::Reverted(output),
        ExecutionResult::Halt { reason, .. } => Outcome::Halted(halted(&reason)),
    }
}


fn not_run_for(e: EVMError<Unreadable, OpTransactionError>) -> Measured {
    match e {
        EVMError::Database(Unreadable::BlockHash(n)) => not_run(Outcome::NoBlockHash(n)),
        EVMError::Database(e) => not_run(Outcome::Internal(e.to_string())),
        EVMError::Transaction(OpTransactionError::Base(e)) => Measured {
            intrinsic: matches!(e, InvalidTransaction::CallGasCostMoreThanGasLimit { .. }),
            ..not_run(Outcome::Invalid(invalid(&e)))
        },
        e => not_run(Outcome::Internal(e.to_string())),
    }
}


fn not_run(outcome: Outcome) -> Measured {
    Measured {
        outcome,
        used: 0,
        peak: 0,
        out_of_gas: false,
        intrinsic: false,
    }
}































































fn apply_block(
    o: &BlockOverrides,
    blob_base_fee: Option<U256>,
    db: &mut CacheDB<Db<'_>>,
    env: &mut BlockEnv,
) {
    for (n, h) in o.block_hash.iter().flatten() {
        db.cache.block_hashes.insert(U256::from(*n), *h);
    }
    if let Some(n) = o.number {
        env.number = n;
    }
    if let Some(d) = o.difficulty {
        env.difficulty = d;
    }
    if let Some(t) = o.time {
        env.timestamp = U256::from(t);
    }
    if let Some(g) = o.gas_limit {
        env.gas_limit = g;
    }
    if let Some(c) = o.coinbase {
        env.beneficiary = c;
    }
    if let Some(r) = o.random {
        env.prevrandao = Some(r);
    }
    if let Some(b) = o.base_fee {
        env.basefee = b.saturating_to();
    }
    if let Some(b) = blob_base_fee {
        env.blob_excess_gas_and_price = Some(BlobExcessGasAndPrice {
            excess_blob_gas: 0,
            blob_gasprice: b.saturating_to(),
        });
    }
}



fn apply_account(
    address: Address,
    o: &alloy_rpc_types_eth::state::AccountOverride,
    db: &mut CacheDB<Db<'_>>,
) -> Result<(), String> {
    let mut info = db
        .basic(address)
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if let Some(nonce) = o.nonce {
        info.nonce = nonce;
    }
    if let Some(code) = &o.code {
        info.code_hash = keccak256(code);
        info.code = Some(Bytecode::new_raw_checked(code.clone()).map_err(|e| e.to_string())?);
    }
    if let Some(balance) = o.balance {
        info.balance = balance;
    }
    let mut account = EvmAccount {
        info: info.clone(),
        original_info: Box::new(info),
        status: AccountStatus::Touched,
        storage: Default::default(),
        transaction_id: 0,
    };
    let slots = match (&o.state, &o.state_diff) {
        (Some(_), Some(_)) => {
            return Err(format!(
                "Both 'state' and 'stateDiff' fields are set for account {address}"
            ))
        }
        (None, None) => None,

        (Some(state), None) => {
            db.commit(AddressMap::from_iter([(
                address,
                EvmAccount {
                    status: AccountStatus::SelfDestructed | AccountStatus::Touched,
                    ..Default::default()
                },
            )]));
            account.mark_created();
            Some(state)
        }
        (None, Some(diff)) => {
            if account.info.is_empty() && !diff.is_empty() {
                account.mark_created();
            }
            Some(diff)
        }
    };
    for (slot, value) in slots.into_iter().flatten() {
        account.storage.insert(
            (*slot).into(),
            EvmStorageSlot {

                original_value: (!*value).into(),
                present_value: (*value).into(),
                is_cold: false,
                transaction_id: 0,
            },
        );
    }
    db.commit(AddressMap::from_iter([(address, account)]));
    Ok(())
}





























































































































































































































































































































