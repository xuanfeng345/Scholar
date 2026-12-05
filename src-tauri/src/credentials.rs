//! Credentials are encrypted for the current Windows user, never returned to JS.
use crate::store::Result;

#[cfg(windows)]
fn crypt(input: &[u8], protect: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| "凭据过长")?,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    let ok = unsafe {
        if protect {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 {
        return Err("Windows 凭据保护失败；请在当前 Windows 账户重新保存 API 密钥".into());
    }
    let bytes =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as *mut _);
    }
    Ok(bytes)
}
#[cfg(not(windows))]
fn crypt(_input: &[u8], _protect: bool) -> Result<Vec<u8>> {
    Err("当前构建仅支持 Windows 安全凭据存储".into())
}
pub fn protect(secret: &str) -> Result<String> {
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(crypt(secret.as_bytes(), true)?))
}
pub fn reveal(encrypted: &str) -> Result<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encrypted)
        .map_err(|_| "凭据格式无效")?;
    String::from_utf8(crypt(&bytes, false)?).map_err(|_| "凭据解密失败".into())
}
#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn windows_round_trip_without_plaintext_storage() {
        let encrypted = super::protect("scholar-test-only-secret").unwrap();
        assert!(!encrypted.contains("scholar-test-only-secret"));
        assert_eq!(
            super::reveal(&encrypted).unwrap(),
            "scholar-test-only-secret"
        );
        assert!(super::reveal("invalid").is_err());
    }
}
