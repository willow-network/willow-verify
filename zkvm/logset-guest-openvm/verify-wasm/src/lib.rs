





use logset_query::ProofCheck;
use serde_json::json;
use wasm_bindgen::prelude::*;
use willow_logs_verify_openvm::{
    pinned::{self, Kind},
    OvmCheck,
};


#[wasm_bindgen]
pub struct OpenVmVerifier {
    check: Result<OvmCheck, String>,
}

impl Default for OpenVmVerifier {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl OpenVmVerifier {
    #[wasm_bindgen(constructor)]
    pub fn new() -> OpenVmVerifier {
        OpenVmVerifier {
            check: pinned::check(),
        }
    }




    pub fn keys(&self) -> String {
        let keys = || -> Result<serde_json::Value, String> {
            self.check.as_ref().map_err(Clone::clone)?;
            let k = |kind| pinned::key(kind).map(hex::encode);
            Ok(
                json!({"ok": true, "leaf": k(Kind::Leaf)?, "l1": k(Kind::L1)?}),
            )
        };
        keys()
            .unwrap_or_else(|e| json!({"ok": false, "message": e}))
            .to_string()
    }



    pub fn check(&mut self, key: &[u8], proof: &[u8], public_values: &[u8]) -> Option<String> {
        let check = match &mut self.check {
            Ok(c) => c,
            Err(e) => return Some(format!("the pinned OpenVM keys did not load: {e}")),
        };
        let Ok(key) = <[u8; 32]>::try_from(key) else {
            return Some("a program key is 32 bytes".into());
        };
        check.check(&key, proof, public_values).err()
    }
}












































