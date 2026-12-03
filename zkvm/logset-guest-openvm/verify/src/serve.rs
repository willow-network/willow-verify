











use crate::pinned::{self, Kind};
use crate::OvmCheck;
use logset_query::ProofCheck;
use std::io::{self, BufRead, Write};


pub fn ready_line() -> Result<String, String> {
    let keys = Kind::ALL
        .iter()
        .map(|k| pinned::key(*k).map(hex::encode))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(format!("ready {}", keys.join(" ")))
}


pub fn answer(check: &mut OvmCheck, line: &str) -> String {
    match request(line).and_then(|(key, pv, proof)| check.check(&key, &proof, &pv)) {
        Ok(()) => "ok".into(),
        Err(e) => format!("fail {}", e.replace(['\n', '\r'], " ")),
    }
}

fn request(line: &str) -> Result<([u8; 32], Vec<u8>, Vec<u8>), String> {
    let mut f = line.split_ascii_whitespace();
    let (Some(key), Some(pv), Some(proof), None) = (f.next(), f.next(), f.next(), f.next()) else {
        return Err("request is not `<key> <public values> <proof>`".into());
    };
    let key: [u8; 32] = hex::decode(key)
        .ok()
        .and_then(|k| k.try_into().ok())
        .ok_or("program key is not 32 hex bytes")?;
    let pv = hex::decode(pv).map_err(|e| format!("public values: {e}"))?;
    let proof = hex::decode(proof).map_err(|e| format!("proof: {e}"))?;
    Ok((key, pv, proof))
}


pub fn run(input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let ready = ready_line().and_then(|r| pinned::check().map(|c| (r, c)));
    let (ready, mut check) = match ready {
        Ok(x) => x,
        Err(e) => {
            writeln!(output, "error {}", e.replace(['\n', '\r'], " "))?;
            output.flush()?;
            return Err(io::Error::other(e));
        }
    };
    writeln!(output, "{ready}")?;
    output.flush()?;
    for line in input.lines() {
        let line = line?;
        writeln!(output, "{}", answer(&mut check, &line))?;
        output.flush()?;
    }
    Ok(())
}
































