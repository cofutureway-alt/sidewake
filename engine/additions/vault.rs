//! Authenticated at-rest encryption for managed engine credentials and pairing.
use std::path::Path;
use ring::{aead, rand::{SecureRandom, SystemRandom}};

// On-disk envelope header of encrypted secrets. It keeps the earlier brand name on purpose:
// changing a byte would make files written by existing installations unreadable.
const MAGIC: &[u8] = b"ETSAWAA1";

fn key() -> Result<Option<aead::LessSafeKey>, String> {
    let Some(value) = crate::env::var("VAULT_KEY") else { return Ok(None); };
    let raw = hex::decode(value).map_err(|_| "ALTKEEPER_VAULT_KEY must be 64 hex characters")?;
    let unbound = aead::UnboundKey::new(&aead::AES_256_GCM, &raw)
        .map_err(|_| "ALTKEEPER_VAULT_KEY must contain 32 bytes")?;
    Ok(Some(aead::LessSafeKey::new(unbound)))
}

pub fn configured() -> bool { key().is_ok_and(|value|value.is_some()) }

pub fn encode(data: &[u8], context: &[u8]) -> Result<Vec<u8>, String> {
    let Some(key) = key()? else { return Ok(data.to_vec()); };
    let mut nonce = [0u8; 12];
    SystemRandom::new().fill(&mut nonce).map_err(|_| "Random generator failed")?;
    let mut ciphertext = data.to_vec();
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::from(context), &mut ciphertext)
        .map_err(|_| "Secret encryption failed")?;
    let mut output = MAGIC.to_vec();
    output.extend_from_slice(&nonce);
    output.extend_from_slice(&ciphertext);
    Ok(output)
}

pub fn decode(data: &[u8], context: &[u8]) -> Result<Vec<u8>, String> {
    if !data.starts_with(MAGIC) { return Ok(data.to_vec()); }
    if data.len() < MAGIC.len() + 12 + 16 { return Err("Invalid secret envelope".into()); }
    let key = key()?.ok_or("ALTKEEPER_VAULT_KEY is required to read this secret")?;
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&data[MAGIC.len()..MAGIC.len()+12]);
    let mut bytes = data[MAGIC.len()+12..].to_vec();
    let plaintext = key.open_in_place(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::from(context), &mut bytes)
        .map_err(|_| "Secret authentication failed")?;
    Ok(plaintext.to_vec())
}

pub fn read(path: &Path, context: &[u8]) -> Result<Vec<u8>, String> {
    let raw = std::fs::read(path).map_err(crate::phone::dbg)?;
    let data = decode(&raw, context)?;
    if configured() && !raw.starts_with(MAGIC) { write(path, &data, context)?; }
    Ok(data)
}

pub struct Storage { root: std::path::PathBuf }
impl Storage {
    pub fn new(root: std::path::PathBuf) -> Self { Self { root } }
    fn path(&self, key: &str) -> Result<std::path::PathBuf, rootcause::Report> {
        if key.is_empty() || Path::new(key).components().any(|c|!matches!(c,std::path::Component::Normal(_))) {
            return Err(rootcause::report!("Invalid storage key"));
        }
        Ok(self.root.join(key))
    }
}
impl isideload::util::storage::SideloadingStorage for Storage {
    fn store_data(&self, key:&str, value:&[u8]) -> Result<(),rootcause::Report> {
        Ok(write(&self.path(key)?,value,b"engine-storage").map_err(|e|rootcause::report!(e))?)
    }
    fn retrieve_data(&self, key:&str) -> Result<Option<Vec<u8>>,rootcause::Report> {
        let path=self.path(key)?;
        if !path.exists() {return Ok(None)};
        Ok(read(&path,b"engine-storage").map(Some).map_err(|e|rootcause::report!(e))?)
    }
    fn store(&self,key:&str,value:&str)->Result<(),rootcause::Report> {self.store_data(key,value.as_bytes())}
    fn retrieve(&self,key:&str)->Result<Option<String>,rootcause::Report> {
        Ok(self.retrieve_data(key)?.map(|v|String::from_utf8(v).map_err(|e|rootcause::report!(e))).transpose()?)
    }
}

pub fn write(path: &Path, data: &[u8], context: &[u8]) -> Result<(), String> {
    let bytes = encode(data, context)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(crate::phone::dbg)?;
        crate::fsperm::restrict_dir(parent).map_err(crate::phone::dbg)?;
    }
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    crate::fsperm::write_private(&temp, &bytes).map_err(crate::phone::dbg)?;
    std::fs::rename(&temp, path).map_err(crate::phone::dbg)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn corrupt_envelopes_are_rejected_and_legacy_data_is_readable() {
        assert!(decode(MAGIC, b"account").is_err());
        assert_eq!(decode(b"legacy", b"account").unwrap(), b"legacy");
    }
}
