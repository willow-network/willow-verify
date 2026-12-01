



use crate::error::Error;
use beacon_cl_core::ssz::Bytes32;
use tiny_keccak::{Hasher, Keccak};



const NUMBER_POSITION: usize = 8;

pub fn keccak256(bytes: &[u8]) -> Bytes32 {
    let mut out = [0u8; 32];
    let mut k = Keccak::v256();
    k.update(bytes);
    k.finalize(&mut out);
    out
}



fn prefix(b: &[u8], list: bool) -> Result<(usize, usize), Error> {
    let first = *b.first().ok_or(Error::HeaderMalformed)?;
    let (short, long) = if list { (0xc0, 0xf7) } else { (0x80, 0xb7) };
    if !list && first < 0x80 {
        return Ok((0, 1));
    }
    if list != (first >= 0xc0) {
        return Err(Error::HeaderMalformed);
    }
    if first <= long {
        let len = (first - short) as usize;

        if !list && len == 1 && b.get(1).is_some_and(|&x| x < 0x80) {
            return Err(Error::HeaderMalformed);
        }
        return Ok((1, len));
    }
    let n = (first - long) as usize;
    let bytes = b.get(1..1 + n).ok_or(Error::HeaderMalformed)?;
    if n > 4 || bytes[0] == 0 {
        return Err(Error::HeaderMalformed);
    }
    let len = bytes.iter().fold(0usize, |a, &x| (a << 8) | x as usize);
    if len <= 55 {
        return Err(Error::HeaderMalformed);
    }
    Ok((1 + n, len))
}


pub fn header_number(rlp: &[u8]) -> Result<u64, Error> {
    let (h, len) = prefix(rlp, true)?;
    if h + len != rlp.len() {
        return Err(Error::HeaderMalformed);
    }
    let mut at = h;
    for i in 0..=NUMBER_POSITION {
        let rest = rlp.get(at..).ok_or(Error::HeaderMalformed)?;
        let (ph, pl) = prefix(rest, false)?;
        let item = rest.get(ph..ph + pl).ok_or(Error::HeaderMalformed)?;
        if i == NUMBER_POSITION {
            if item.len() > 8 || item.first() == Some(&0) {
                return Err(Error::HeaderMalformed);
            }
            return Ok(item.iter().fold(0u64, |a, &x| (a << 8) | x as u64));
        }
        at += ph + pl;
    }
    Err(Error::HeaderMalformed)
}































































