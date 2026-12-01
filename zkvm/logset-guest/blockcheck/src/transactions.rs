











use crate::receipts::{POST_EXEC_TX_TYPE, POST_EXEC_VERSION, STATE_SYNC_TX_TYPE};






use anyhow::{ensure, Context, Result};



pub use crate::nitro::{
    ARB_CONTRACT, ARB_DEPOSIT, ARB_INTERNAL, ARB_RETRY, ARB_SUBMIT_RETRYABLE, ARB_UNSIGNED,
};















































































































































































pub type PostExecPayload = (u64, Vec<(u64, u64)>);




pub fn post_exec_payload(value: &[u8]) -> Result<PostExecPayload> {
    use crate::receipts::{rlp_item, rlp_list_items};
    let u64_of = |b: &[u8], what: &str| -> Result<u64> {
        ensure!(
            b.len() <= 8 && b.first() != Some(&0),
            "a post-exec {what} is not a canonical u64"
        );
        Ok(b.iter().fold(0u64, |a, x| a << 8 | u64::from(*x)))
    };
    ensure!(
        value.first() == Some(&POST_EXEC_TX_TYPE),
        "not a 0x7D transaction"
    );
    let (payload, total, is_list) = rlp_item(&value[1..])?;
    ensure!(
        is_list && total == value.len() - 1,
        "malformed 0x7D transaction"
    );
    let f = rlp_list_items(payload)?;
    ensure!(
        f.len() == 3 && !f[0].1 && !f[1].1 && f[2].1,
        "a post-exec payload is not [version, blockNumber, entries]"
    );
    let version = u64_of(f[0].0, "version")?;
    ensure!(
        version == u64::from(POST_EXEC_VERSION),
        "post-exec payload version {version}, not {POST_EXEC_VERSION}"
    );
    let number = u64_of(f[1].0, "block number")?;
    let mut entries: Vec<(u64, u64)> = Vec::new();
    for (e, is_list) in rlp_list_items(f[2].0)? {
        let g = rlp_list_items(e)?;
        ensure!(
            is_list && g.len() == 2 && g.iter().all(|(_, l)| !l),
            "a post-exec entry is not [index, gasRefund]"
        );
        let (index, refund) = (u64_of(g[0].0, "index")?, u64_of(g[1].0, "gas refund")?);
        ensure!(refund > 0, "a post-exec entry refunds nothing");
        ensure!(
            entries.last().is_none_or(|(prev, _)| index > *prev),
            "post-exec entry indices are not strictly increasing"
        );
        entries.push((index, refund));
    }
    ensure!(!entries.is_empty(), "a post-exec payload with no entries");
    Ok((number, entries))
}



















































pub type StateSyncRecord = (u64, [u8; 20], Vec<u8>, [u8; 32]);




pub fn state_sync_records(value: &[u8]) -> Result<Vec<StateSyncRecord>> {
    use crate::receipts::{rlp_item, rlp_list_items};
    ensure!(
        value.first() == Some(&STATE_SYNC_TX_TYPE),
        "not a 0x7F transaction"
    );
    let (payload, total, is_list) = rlp_item(&value[1..])?;
    ensure!(
        is_list && total == value.len() - 1,
        "malformed 0x7F transaction"
    );
    let mut out = Vec::new();
    for (r, is_list) in rlp_list_items(payload)? {
        ensure!(is_list, "a state-sync record is not a list");
        let f = rlp_list_items(r)?;
        ensure!(
            f.len() == 4 && f.iter().all(|(_, l)| !l),
            "a state-sync record of {} fields",
            f.len()
        );
        ensure!(
            f[0].0.len() <= 8 && f[0].0.first() != Some(&0),
            "a state-sync id is not a canonical u64"
        );
        let id = f[0].0.iter().fold(0u64, |a, x| a << 8 | u64::from(*x));
        out.push((
            id,
            f[1].0
                .try_into()
                .context("a state-sync contract is not 20 bytes")?,
            f[2].0.to_vec(),
            f[3].0
                .try_into()
                .context("a state-sync L1 hash is not 32 bytes")?,
        ));
    }
    Ok(out)
}





























































































































































































































































































































































































































































































































