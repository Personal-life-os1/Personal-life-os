//! Key handling and authenticated encryption.
//!
//! A random 256-bit master key encrypts everything. It is never stored in the clear. `vault.json`
//! holds two sealed copies of it:
//!   * one opened by the user's password together with a device secret kept in the operating
//!     system's credential store, so a stolen disk cannot be attacked by guessing a short PIN;
//!   * one opened by the recovery code shown once at setup, which works on any computer.
use crate::util::*;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;

/// Operating-system credential store.
pub trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> R<Option<String>>;
    fn set(&self, name: &str, value: &str) -> R<()>;
    fn delete(&self, name: &str) -> R<()>;
}

#[derive(Clone, Copy, Serialize, Deserialize, Debug)]
pub struct Kdf {
    pub mem_kib: u32,
    pub passes: u32,
}
impl Default for Kdf {
    fn default() -> Self {
        Kdf { mem_kib: 65536, passes: 3 }
    }
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    OsRng.fill_bytes(&mut b);
    b
}
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
pub fn sha256_hex(b: &[u8]) -> String {
    hex(&Sha256::digest(b))
}
pub fn b64(b: &[u8]) -> String {
    B64.encode(b)
}
pub fn unb64(s: &str) -> R<Vec<u8>> {
    B64.decode(s).map_err(|_| e("INVALID_DATA"))
}
/// Separate key for each purpose.
pub fn subkey(master: &Key, purpose: &str) -> Key {
    let mut h = Sha256::new();
    h.update(b"personal-life-os/v1/");
    h.update(purpose.as_bytes());
    h.update([0]);
    h.update(master.as_slice());
    Zeroizing::new(h.finalize().into())
}
pub fn key_id(master: &Key) -> String {
    hex(&subkey(master, "id")[..8])
}

fn stretch(secret: &str, salt: &[u8], k: Kdf, extra: &[u8]) -> R<Key> {
    let p = argon2::Params::new(k.mem_kib, k.passes, 1, Some(32)).map_err(|x| ed("CRYPTO", x))?;
    let mut out = Zeroizing::new([0u8; 32]);
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, p)
        .hash_password_into(secret.as_bytes(), salt, out.as_mut_slice())
        .map_err(|x| ed("CRYPTO", x))?;
    let mut h = Sha256::new();
    h.update(out.as_slice());
    h.update(extra);
    Ok(Zeroizing::new(h.finalize().into()))
}

pub(crate) fn seal(key: &Key, data: &[u8]) -> R<String> {
    let n: [u8; 24] = random();
    let ct = XChaCha20Poly1305::new(key.as_slice().into())
        .encrypt(XNonce::from_slice(&n), data)
        .map_err(|_| e("CRYPTO"))?;
    Ok(b64(&[n.as_slice(), &ct].concat()))
}
pub(crate) fn unseal(key: &Key, s: &str) -> R<Vec<u8>> {
    let b = unb64(s)?;
    if b.len() < 40 {
        return Err(e("CRYPTO"));
    }
    XChaCha20Poly1305::new(key.as_slice().into())
        .decrypt(XNonce::from_slice(&b[..24]), &b[24..])
        .map_err(|_| e("CRYPTO"))
}

/// For a live connection, where both sides count the messages themselves.
pub(crate) fn seal_with(key: &Key, nonce: &[u8; 24], data: &[u8]) -> R<Vec<u8>> {
    XChaCha20Poly1305::new(key.as_slice().into()).encrypt(XNonce::from_slice(nonce), data).map_err(|_| e("CRYPTO"))
}
pub(crate) fn open_with(key: &Key, nonce: &[u8; 24], data: &[u8]) -> R<Vec<u8>> {
    XChaCha20Poly1305::new(key.as_slice().into()).decrypt(XNonce::from_slice(nonce), data).map_err(|_| e("CRYPTO"))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Vault {
    pub version: u32,
    pub key_id: String,
    pub kdf: Kdf,
    pub pw_salt: String,
    pub pw_wrap: String,
    pub rc_salt: String,
    pub rc_wrap: String,
    #[serde(default)]
    pub fails: u32,
    #[serde(default)]
    pub wait_until: i64,
}

const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/// 160 random bits as eight groups of four unambiguous characters.
pub fn new_recovery_code() -> String {
    let b: [u8; 32] = random();
    let s: Vec<char> = b.iter().map(|x| ALPHABET[(x & 31) as usize] as char).collect();
    s.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}
fn clean_code(s: &str) -> String {
    s.to_uppercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

impl Vault {
    pub fn create(master: &Key, password: &str, device: &[u8], recovery: &str, kdf: Kdf) -> R<Vault> {
        let rs: [u8; 16] = random();
        let mut v = Vault {
            version: 1,
            key_id: key_id(master),
            kdf,
            pw_salt: String::new(),
            pw_wrap: String::new(),
            rc_salt: b64(&rs),
            rc_wrap: seal(&stretch(&clean_code(recovery), &rs, kdf, b"recovery")?, master.as_slice())?,
            fails: 0,
            wait_until: 0,
        };
        v.set_password(master, password, device)?;
        Ok(v)
    }
    pub fn set_password(&mut self, master: &Key, password: &str, device: &[u8]) -> R<()> {
        if password.chars().count() < 6 {
            return Err(e("PASSWORD_SHORT"));
        }
        let s: [u8; 16] = random();
        self.pw_salt = b64(&s);
        self.pw_wrap = seal(&stretch(password, &s, self.kdf, device)?, master.as_slice())?;
        Ok(())
    }
    pub fn open_password(&self, password: &str, device: &[u8]) -> R<Key> {
        let k = stretch(password, &unb64(&self.pw_salt)?, self.kdf, device)?;
        to_key(unseal(&k, &self.pw_wrap).map_err(|_| e("WRONG_PASSWORD"))?)
    }
    pub fn open_recovery(&self, code: &str) -> R<Key> {
        let k = stretch(&clean_code(code), &unb64(&self.rc_salt)?, self.kdf, b"recovery")?;
        to_key(unseal(&k, &self.rc_wrap).map_err(|_| e("WRONG_RECOVERY_CODE"))?)
    }
}
fn to_key(v: Vec<u8>) -> R<Key> {
    let v = Zeroizing::new(v);
    let a: [u8; 32] = v.as_slice().try_into().map_err(|_| e("CRYPTO"))?;
    Ok(Zeroizing::new(a))
}

const CHUNK: usize = 65536;
fn nonce(prefix: &[u8; 19], n: u32, last: bool) -> XNonce {
    let mut b = [0u8; 24];
    b[..19].copy_from_slice(prefix);
    b[19..23].copy_from_slice(&n.to_be_bytes());
    b[23] = last as u8;
    *XNonce::from_slice(&b)
}
fn ioerr(m: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, m.to_string())
}

/// Streaming authenticated encryption. Chunks are numbered and the last one is marked, so
/// reordering, altering or cutting the file short is always detected.
pub struct EncWriter<W: Write> {
    w: W,
    c: XChaCha20Poly1305,
    prefix: [u8; 19],
    n: u32,
    aad: Vec<u8>,
    buf: Vec<u8>,
}
impl<W: Write> EncWriter<W> {
    pub fn new(mut w: W, key: &Key, aad: &[u8]) -> R<Self> {
        let prefix: [u8; 19] = random();
        w.write_all(&prefix)?;
        Ok(EncWriter { w, c: XChaCha20Poly1305::new(key.as_slice().into()), prefix, n: 0, aad: aad.into(), buf: vec![] })
    }
    fn chunk(&mut self, data: &[u8], last: bool) -> io::Result<()> {
        let ct = self
            .c
            .encrypt(&nonce(&self.prefix, self.n, last), Payload { msg: data, aad: &self.aad })
            .map_err(|_| ioerr("encrypt"))?;
        self.n = self.n.checked_add(1).ok_or_else(|| ioerr("too large"))?;
        self.w.write_all(&ct)
    }
    pub fn finish(mut self) -> R<W> {
        let b = std::mem::take(&mut self.buf);
        self.chunk(&b, true)?;
        self.w.flush()?;
        Ok(self.w)
    }
}
impl<W: Write> Write for EncWriter<W> {
    fn write(&mut self, d: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(d);
        while self.buf.len() > CHUNK {
            let rest = self.buf.split_off(CHUNK);
            let full = std::mem::replace(&mut self.buf, rest);
            self.chunk(&full, false)?;
        }
        Ok(d.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct DecReader<Rd: Read> {
    r: Rd,
    c: XChaCha20Poly1305,
    prefix: [u8; 19],
    n: u32,
    aad: Vec<u8>,
    ahead: Vec<u8>,
    out: Vec<u8>,
    pos: usize,
    done: bool,
}
fn read_full(r: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut b = Vec::with_capacity(CHUNK + 16);
    r.take((CHUNK + 16) as u64).read_to_end(&mut b)?;
    Ok(b)
}
impl<Rd: Read> DecReader<Rd> {
    pub fn new(mut r: Rd, key: &Key, aad: &[u8]) -> R<Self> {
        let mut prefix = [0u8; 19];
        r.read_exact(&mut prefix)?;
        let ahead = read_full(&mut r)?;
        Ok(DecReader { r, c: XChaCha20Poly1305::new(key.as_slice().into()), prefix, n: 0, aad: aad.into(), ahead, out: vec![], pos: 0, done: false })
    }
}
impl<Rd: Read> Read for DecReader<Rd> {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        while self.pos == self.out.len() {
            if self.done {
                return Ok(0);
            }
            let next = read_full(&mut self.r)?;
            let cur = std::mem::replace(&mut self.ahead, next);
            let last = self.ahead.is_empty();
            self.out = self
                .c
                .decrypt(&nonce(&self.prefix, self.n, last), Payload { msg: &cur, aad: &self.aad })
                .map_err(|_| ioerr("damaged or altered file"))?;
            self.pos = 0;
            self.n += 1;
            self.done = last;
        }
        let k = b.len().min(self.out.len() - self.pos);
        b[..k].copy_from_slice(&self.out[self.pos..self.pos + k]);
        self.pos += k;
        Ok(k)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn roundtrip(n: usize) {
        let k: Key = Zeroizing::new(random());
        let data: Vec<u8> = (0..n).map(|i| (i * 7) as u8).collect();
        let mut w = EncWriter::new(vec![], &k, b"h").unwrap();
        w.write_all(&data).unwrap();
        let ct = w.finish().unwrap();
        let mut out = vec![];
        DecReader::new(&ct[..], &k, b"h").unwrap().read_to_end(&mut out).unwrap();
        assert_eq!(out, data);
        // wrong header, flipped bit, truncation at a chunk boundary
        assert!(DecReader::new(&ct[..], &k, b"x").unwrap().read_to_end(&mut vec![]).is_err());
        let mut bad = ct.clone();
        let m = bad.len() / 2 + 10;
        bad[m] ^= 1;
        assert!(DecReader::new(&bad[..], &k, b"h").unwrap().read_to_end(&mut vec![]).is_err());
        if ct.len() > 19 + CHUNK + 16 {
            assert!(DecReader::new(&ct[..19 + CHUNK + 16], &k, b"h").unwrap().read_to_end(&mut vec![]).is_err());
        }
    }
    #[test]
    fn stream_roundtrip_and_tamper() {
        for n in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, CHUNK * 3 + 5] {
            roundtrip(n);
        }
    }
}
