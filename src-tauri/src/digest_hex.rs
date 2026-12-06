//! Lowercase hex encoding for hash digests.
//!
//! `sha2` 0.11 returns `hybrid_array::Array` from `Digest::finalize`, and
//! `sha2` 0.10's `GenericArray` `LowerHex` impl did not carry over, so
//! `format!("{:x}", hasher.finalize())` no longer compiles. Book identity,
//! archive and model checksums, and certificate fingerprints must keep the
//! same lowercase, two-characters-per-byte form on every platform, so they all
//! go through this one encoder instead of a per-module copy.

/// Lowercase hex of `bytes`, two characters per byte.
pub(crate) fn encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::encode;
    use sha2::Digest;

    #[test]
    fn hex_is_lowercase_and_padded() {
        assert_eq!(encode(&[0x00, 0x0f, 0xa0, 0xff]), "000fa0ff");
        assert_eq!(encode(&[]), "");
        // sha2 0.11 output is an `Array`; deref coercion must reach `&[u8]`.
        let digest = sha2::Sha256::digest(b"abc");
        assert_eq!(
            encode(&digest),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
