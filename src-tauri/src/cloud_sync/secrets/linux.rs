//! Linux Secret Service backend for the WebDAV app password.
//!
//! The password lives in the desktop keyring, addressed by the application
//! identifier plus the cloud connection UUID. This is deliberately not a
//! file/environment fallback. The service is reached over the session D-Bus;
//! every call here is blocking and must remain on a worker thread.
//!
//! zbus 6 dropped the blocking client and the blocking proxies, so each public
//! operation hands its whole D-Bus session to one `zbus::block_on`: the
//! connection is built and used on the calling worker thread, and no D-Bus
//! future is ever polled from inside an async task or another runtime.
use super::*;
use ring::hkdf;
use std::collections::HashMap;
use std::ffi::{c_int, c_void};
use std::ptr::{self, NonNull};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::{Zeroize, Zeroizing};
use zbus::{Connection, OwnedObjectPath, OwnedVariant, Type, Variant};

const SERVICE_NAME: &str = "org.freedesktop.secrets";
const DEFAULT_COLLECTION: &str = "default";
const APPLICATION_ATTRIBUTE: &str = "application";
const SERVICE_ATTRIBUTE: &str = "service";
const CONNECTION_ATTRIBUTE: &str = "connectionId";
const LABEL_ATTRIBUTE: &str = "org.freedesktop.Secret.Item.Label";
const ATTRIBUTES_ATTRIBUTE: &str = "org.freedesktop.Secret.Item.Attributes";
const SERVICE_ATTRIBUTE_VALUE: &str = "EPUBReader-WebDAV";
const CONTENT_TYPE: &str = "text/plain";
const RETRY_AFTER: Duration = Duration::from_secs(30);
const METHOD_TIMEOUT: Duration = Duration::from_secs(3);
const DH_ALGORITHM: &str = "dh-ietf1024-sha256-aes128-cbc-pkcs7";
const DH_BYTES: usize = 128;
const AES_BYTES: usize = 16;
const MAX_PASSWORD_BYTES: usize = 2560;
type SessionKey = Zeroizing<[u8; AES_BYTES]>;

static READY: AtomicBool = AtomicBool::new(false);
static LAST_PROBE: Mutex<Option<(Instant, bool)>> = Mutex::new(None);

fn failure() -> Failure {
    Failure::new(FailureCode::CredentialUnavailable)
}

fn attributes_scoped(
    identifier: &str,
    service: &str,
    connection_id: &str,
) -> HashMap<String, String> {
    HashMap::from([
        (APPLICATION_ATTRIBUTE.to_string(), identifier.to_string()),
        (SERVICE_ATTRIBUTE.to_string(), service.to_string()),
        (CONNECTION_ATTRIBUTE.to_string(), connection_id.to_string()),
    ])
}

#[cfg_attr(not(test), allow(dead_code))]
fn attributes(identifier: &str, connection_id: &str) -> HashMap<String, String> {
    attributes_scoped(identifier, SERVICE_ATTRIBUTE_VALUE, connection_id)
}

fn label_scoped(prefix: &str, connection_id: &str) -> String {
    format!("EPUBReader {prefix} ({connection_id})")
}

#[cfg_attr(not(test), allow(dead_code))]
fn label(connection_id: &str) -> String {
    label_scoped("WebDAV", connection_id)
}

fn valid_connection_id(connection_id: &str) -> bool {
    !connection_id.is_empty()
        && connection_id.len() <= 128
        && !connection_id.chars().any(char::is_control)
}

#[derive(serde::Serialize, serde::Deserialize, Type)]
struct Secret {
    session: OwnedObjectPath,
    parameters: Vec<u8>,
    value: Vec<u8>,
    content_type: String,
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.value.zeroize();
    }
}

#[zbus::proxy(
    interface = "org.freedesktop.Secret.Service",
    default_service = "org.freedesktop.secrets",
    default_path = "/org/freedesktop/secrets"
)]
trait SecretService {
    fn open_session(
        &self,
        algorithm: &str,
        input: &Variant<'_>,
    ) -> zbus::Result<(OwnedVariant, OwnedObjectPath)>;
    fn read_alias(&self, name: &str) -> zbus::Result<OwnedObjectPath>;
}

#[zbus::proxy(
    interface = "org.freedesktop.Secret.Session",
    default_service = "org.freedesktop.secrets"
)]
trait SecretSession {
    fn close(&self) -> zbus::Result<()>;
}

#[zbus::proxy(
    interface = "org.freedesktop.Secret.Collection",
    default_service = "org.freedesktop.secrets"
)]
trait SecretCollection {
    fn create_item(
        &self,
        properties: HashMap<&str, Variant<'_>>,
        secret: Secret,
        replace: bool,
    ) -> zbus::Result<(OwnedObjectPath, OwnedObjectPath)>;
    fn delete(&self) -> zbus::Result<OwnedObjectPath>;
    fn search_items(
        &self,
        attributes: HashMap<String, String>,
    ) -> zbus::Result<Vec<OwnedObjectPath>>;
    #[zbus(property)]
    fn locked(&self) -> zbus::Result<bool>;
}

#[zbus::proxy(
    interface = "org.freedesktop.Secret.Item",
    default_service = "org.freedesktop.secrets"
)]
trait SecretItem {
    fn get_secret(&self, session: OwnedObjectPath) -> zbus::Result<Secret>;
    fn set_secret(&self, secret: Secret) -> zbus::Result<()>;
    fn delete(&self) -> zbus::Result<OwnedObjectPath>;
}

fn mark_unavailable() {
    READY.store(false, Ordering::Release);
}

async fn connect() -> Result<Connection> {
    // zbus defaults to no method deadline. A keyring that owns the bus name
    // but never replies must not wedge status/connect/upload preparation.
    zbus::connection::Builder::session()
        .method_timeout(METHOD_TIMEOUT)
        .build()
        .await
        .map_err(|_| {
            mark_unavailable();
            failure()
        })
}

async fn name_has_owner(connection: &Connection) -> bool {
    let Ok(reply) = connection
        .call_method(
            Some("org.freedesktop.DBus"),
            "/org/freedesktop/DBus",
            Some("org.freedesktop.DBus"),
            "NameHasOwner",
            &SERVICE_NAME,
        )
        .await
    else {
        return false;
    };
    matches!(reply.body().deserialize::<bool>(), Ok(true))
}

/// Resolve the default collection. `allow_activation` is true for explicit
/// credential operations and force preparation; status probes keep it false so
/// a registered-but-stopped keyring is not launched just because the UI reads
/// status. Calling `ReadAlias` itself is what lets D-Bus activate the service.
async fn default_collection(
    connection: &Connection,
    allow_activation: bool,
) -> Result<OwnedObjectPath> {
    if !allow_activation && !name_has_owner(connection).await {
        mark_unavailable();
        return Err(failure());
    }
    let service = SecretServiceProxy::new(connection)
        .await
        .map_err(|_| failure())?;
    let collection = service.read_alias(DEFAULT_COLLECTION).await.map_err(|_| {
        mark_unavailable();
        failure()
    })?;
    if collection.as_str() == "/" {
        mark_unavailable();
        return Err(failure());
    }
    READY.store(true, Ordering::Release);
    Ok(collection)
}

async fn collection_proxy(
    connection: &Connection,
    path: OwnedObjectPath,
) -> Result<SecretCollectionProxy<'_>> {
    SecretCollectionProxy::new(connection, path)
        .await
        .map_err(|_| failure())
}

async fn with_session<T>(
    connection: &Connection,
    work: impl AsyncFnOnce(&OwnedObjectPath, &SessionKey) -> Result<T>,
) -> Result<T> {
    let dh = Dh::new()?;
    let service = SecretServiceProxy::new(connection)
        .await
        .map_err(|_| failure())?;
    let (peer, path) = service
        .open_session(DH_ALGORITHM, &Variant::from(dh.public_key()))
        .await
        .map_err(|_| {
            mark_unavailable();
            failure()
        })?;
    if path.as_str() == "/" {
        mark_unavailable();
        return Err(failure());
    }
    // Even an invalid peer key or a failed operation leaves a session to close.
    let result = async {
        let peer = Vec::<u8>::try_from(peer).map_err(|_| failure())?;
        let key = dh.session_key(&peer)?;
        drop(dh);
        work(&path, &key).await
    }
    .await;
    let close = async {
        let session = SecretSessionProxy::new(connection, path).await?;
        session.close().await
    }
    .await;
    result.and_then(|value| close.map(|()| value).map_err(|_| failure()))
}

fn encrypt(session: &OwnedObjectPath, key: &SessionKey, password: &[u8]) -> Result<Secret> {
    let mut iv = [0; AES_BYTES];
    getrandom::fill(&mut iv).map_err(|_| failure())?;
    let mut value = cipher(key, &iv, password, true)?;
    Ok(Secret {
        session: session.clone(),
        parameters: iv.to_vec(),
        value: std::mem::take(&mut *value),
        content_type: CONTENT_TYPE.to_string(),
    })
}

fn decrypt(session: &OwnedObjectPath, key: &SessionKey, secret: &Secret) -> Result<Zeroizing<Vec<u8>>> {
    if secret.session != *session
        || secret.content_type != CONTENT_TYPE
        || secret.value.is_empty()
        || secret.value.len() > MAX_PASSWORD_BYTES + AES_BYTES
        || !secret.value.len().is_multiple_of(AES_BYTES)
    {
        return Err(failure());
    }
    let iv = secret.parameters.as_slice().try_into().map_err(|_| failure())?;
    let value = cipher(key, iv, &secret.value, false)?;
    if value.is_empty() || value.len() > MAX_PASSWORD_BYTES {
        return Err(failure());
    }
    Ok(value)
}

// build.rs links system libcrypto for MODP DH and AES-CBC, which ring does not
// expose. HKDF stays in ring; no handwritten cipher or extra crate is needed.
unsafe extern "C" {
    fn BN_get_rfc2409_prime_1024(out: *mut c_void) -> *mut c_void;
    fn BN_bin2bn(bytes: *const u8, len: c_int, out: *mut c_void) -> *mut c_void;
    fn BN_num_bits(bn: *const c_void) -> c_int;
    fn BN_bn2bin(bn: *const c_void, out: *mut u8) -> c_int;
    fn BN_free(bn: *mut c_void);
    fn DH_new() -> *mut c_void;
    fn DH_free(dh: *mut c_void);
    fn DH_set0_pqg(dh: *mut c_void, p: *mut c_void, q: *mut c_void, g: *mut c_void) -> c_int;
    fn DH_generate_key(dh: *mut c_void) -> c_int;
    fn DH_get0_key(dh: *const c_void, public: *mut *const c_void, private: *mut *const c_void);
    fn DH_check_pub_key(dh: *const c_void, public: *const c_void, codes: *mut c_int) -> c_int;
    fn DH_compute_key_padded(out: *mut u8, public: *const c_void, dh: *mut c_void) -> c_int;
    fn EVP_CIPHER_CTX_new() -> *mut c_void;
    fn EVP_CIPHER_CTX_free(ctx: *mut c_void);
    fn EVP_aes_128_cbc() -> *const c_void;
    fn EVP_CipherInit_ex(
        ctx: *mut c_void, cipher: *const c_void, engine: *mut c_void,
        key: *const u8, iv: *const u8, enc: c_int,
    ) -> c_int;
    fn EVP_CipherUpdate(
        ctx: *mut c_void, out: *mut u8, len: *mut c_int, input: *const u8, size: c_int,
    ) -> c_int;
    fn EVP_CipherFinal_ex(ctx: *mut c_void, out: *mut u8, len: *mut c_int) -> c_int;
}

struct Dh(NonNull<c_void>);

impl Drop for Dh {
    fn drop(&mut self) {
        // SAFETY: this owns the DH and libcrypto clears its private key on free.
        unsafe { DH_free(self.0.as_ptr()) }
    }
}

impl Dh {
    fn new() -> Result<Self> {
        // SAFETY: all three handles are owned here until DH_set0_pqg takes p and g.
        unsafe {
            let dh = Self(NonNull::new(DH_new()).ok_or_else(failure)?);
            let p = BN_get_rfc2409_prime_1024(ptr::null_mut());
            let g = BN_bin2bn([2u8].as_ptr(), 1, ptr::null_mut());
            if p.is_null() || g.is_null() || DH_set0_pqg(dh.0.as_ptr(), p, ptr::null_mut(), g) != 1 {
                BN_free(p);
                BN_free(g);
                return Err(failure());
            }
            if DH_generate_key(dh.0.as_ptr()) != 1 {
                return Err(failure());
            }
            Ok(dh)
        }
    }

    fn public_key(&self) -> Vec<u8> {
        // SAFETY: the generated public key is borrowed from self; allocate its full size.
        unsafe {
            let mut public = ptr::null();
            DH_get0_key(self.0.as_ptr(), &mut public, ptr::null_mut());
            let mut bytes = vec![0; (BN_num_bits(public) as usize).div_ceil(8)];
            BN_bn2bin(public, bytes.as_mut_ptr());
            bytes
        }
    }

    fn session_key(&self, peer: &[u8]) -> Result<SessionKey> {
        if !(1..=DH_BYTES).contains(&peer.len()) {
            return Err(failure());
        }
        let mut shared = Zeroizing::new([0; DH_BYTES]);
        // SAFETY: peer fits a c_int, shared fits the padded Group 2 result,
        // and the temporary public BIGNUM is freed on every path.
        unsafe {
            let peer = BN_bin2bn(peer.as_ptr(), peer.len() as c_int, ptr::null_mut());
            if peer.is_null() {
                return Err(failure());
            }
            let mut codes = 0;
            let ok = DH_check_pub_key(self.0.as_ptr(), peer, &mut codes) == 1
                && codes == 0
                && DH_compute_key_padded(shared.as_mut_ptr(), peer, self.0.as_ptr()) == DH_BYTES as c_int;
            BN_free(peer);
            if !ok {
                return Err(failure());
            }
        }
        struct AesKeyLen;
        impl hkdf::KeyType for AesKeyLen {
            fn len(&self) -> usize {
                AES_BYTES
            }
        }
        let mut key = Zeroizing::new([0; AES_BYTES]);
        hkdf::Salt::new(hkdf::HKDF_SHA256, &[])
            .extract(shared.as_ref())
            .expand(&[], AesKeyLen)
            .map_err(|_| failure())?
            .fill(key.as_mut())
            .map_err(|_| failure())?;
        Ok(key)
    }
}

fn cipher(
    key: &SessionKey,
    iv: &[u8; AES_BYTES],
    input: &[u8],
    encrypt: bool,
) -> Result<Zeroizing<Vec<u8>>> {
    let size = c_int::try_from(input.len()).map_err(|_| failure())?;
    let mut output = Zeroizing::new(vec![0; input.len() + 2 * AES_BYTES]);
    let mut written = 0;
    let mut tail = 0;
    // SAFETY: key and IV are exactly 16 bytes. EVP requires room for input
    // plus one block at Update and one block at Final. Free clears the context.
    let ok = unsafe {
        let ctx = NonNull::new(EVP_CIPHER_CTX_new()).ok_or_else(failure)?.as_ptr();
        let ok = EVP_CipherInit_ex(
            ctx, EVP_aes_128_cbc(), ptr::null_mut(), key.as_ptr(), iv.as_ptr(), c_int::from(encrypt),
        ) == 1
            && EVP_CipherUpdate(ctx, output.as_mut_ptr(), &mut written, input.as_ptr(), size) == 1
            && EVP_CipherFinal_ex(ctx, output.as_mut_ptr().add(written as usize), &mut tail) == 1;
        EVP_CIPHER_CTX_free(ctx);
        ok
    };
    if !ok {
        return Err(failure());
    }
    output.truncate((written + tail) as usize);
    Ok(output)
}

async fn delete_item(connection: &Connection, path: OwnedObjectPath) -> Result<()> {
    let item = SecretItemProxy::new(connection, path)
        .await
        .map_err(|_| failure())?;
    let prompt = item.delete().await.map_err(|_| failure())?;
    if prompt.as_str() == "/" {
        Ok(())
    } else {
        Err(failure())
    }
}

pub fn available() -> bool {
    READY.load(Ordering::Acquire)
}

/// Probe the service without unlocking it or causing an unlock prompt. A
/// failed probe is cached briefly; explicit commands use `prepare_force` to
/// retry immediately and may activate a registered-but-stopped service.
async fn probe(force: bool) -> bool {
    let Ok(connection) = connect().await else {
        return false;
    };
    default_collection(&connection, force).await.is_ok()
}

pub fn prepare(force: bool) -> bool {
    if READY.load(Ordering::Acquire) {
        return true;
    }
    let mut last = LAST_PROBE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !force {
        if let Some((at, false)) = last.as_ref() {
            if at.elapsed() < RETRY_AFTER {
                return false;
            }
        }
    }
    let ok = zbus::block_on(probe(force));
    *last = Some((Instant::now(), ok));
    if ok {
        READY.store(true, Ordering::Release);
    }
    ok
}

pub fn save<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    connection_id: &str,
    password: &str,
) -> Result<()> {
    save_scoped(app, SecretScope::WebDav, connection_id, password)
}

pub fn save_scoped<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    scope: SecretScope,
    connection_id: &str,
    password: &str,
) -> Result<()> {
    if password.is_empty() || password.len() > MAX_PASSWORD_BYTES || !valid_connection_id(connection_id) {
        return Err(Failure::new(FailureCode::InvalidConfig));
    }
    let identifier = &app.config().identifier;
    zbus::block_on(async {
        let save_attrs = attributes_scoped(identifier, scope.service(), connection_id);
        let connection = connect().await?;
        let path = default_collection(&connection, true).await?;
        with_session(&connection, async |session, key| {
            let collection = collection_proxy(&connection, path).await?;
            if collection.locked().await.map_err(|_| failure())? {
                return Err(failure());
            }
            let existing = collection
                .search_items(save_attrs.clone())
                .await
                .map_err(|_| failure())?;
            for extra in existing.iter().skip(1) {
                delete_item(&connection, extra.clone()).await?;
            }
            let value = encrypt(session, key, password.as_bytes())?;
            if let Some(item) = existing.first() {
                let item = SecretItemProxy::new(&connection, item.clone())
                    .await
                    .map_err(|_| failure())?;
                item.set_secret(value).await.map_err(|_| failure())?;
                return Ok(());
            }
            let mut properties: HashMap<&str, Variant<'_>> = HashMap::new();
            properties.insert(LABEL_ATTRIBUTE, Variant::from(label_scoped(scope.label(), connection_id)));
            properties.insert(ATTRIBUTES_ATTRIBUTE, Variant::from(save_attrs));
            let (_, prompt) = collection
                .create_item(properties, value, false)
                .await
                .map_err(|_| failure())?;
            if prompt.as_str() != "/" {
                return Err(failure());
            }
            Ok(())
        })
        .await
    })
}

pub fn load<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    connection_id: &str,
) -> Result<Zeroizing<String>> {
    load_scoped(app, SecretScope::WebDav, connection_id)
}

pub fn load_scoped<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    scope: SecretScope,
    connection_id: &str,
) -> Result<Zeroizing<String>> {
    if !valid_connection_id(connection_id) {
        return Err(Failure::new(FailureCode::InvalidConfig));
    }
    let identifier = &app.config().identifier;
    zbus::block_on(async {
        let attrs = attributes_scoped(identifier, scope.service(), connection_id);
        let connection = connect().await?;
        let path = default_collection(&connection, true).await?;
        with_session(&connection, async |session, key| {
            let collection = collection_proxy(&connection, path).await?;
            if collection.locked().await.map_err(|_| failure())? {
                return Err(failure());
            }
            let items = collection.search_items(attrs).await.map_err(|_| failure())?;
            let item_path = items.first().cloned().ok_or_else(failure)?;
            let item = SecretItemProxy::new(&connection, item_path)
                .await
                .map_err(|_| failure())?;
            let value = item.get_secret(session.clone()).await.map_err(|_| failure())?;
            let mut clear = decrypt(session, key, &value)?;
            std::str::from_utf8(&clear).map_err(|_| failure())?;
            let password = String::from_utf8(std::mem::take(&mut *clear)).expect("validated UTF-8");
            Ok(Zeroizing::new(password))
        })
        .await
    })
}

pub fn delete<R: tauri::Runtime>(app: &tauri::AppHandle<R>, connection_id: &str) -> Result<()> {
    delete_scoped(app, SecretScope::WebDav, connection_id)
}

pub fn delete_scoped<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    scope: SecretScope,
    connection_id: &str,
) -> Result<()> {
    if !valid_connection_id(connection_id) {
        return Err(Failure::new(FailureCode::InvalidConfig));
    }
    let identifier = &app.config().identifier;
    zbus::block_on(async {
        let attrs = attributes_scoped(identifier, scope.service(), connection_id);
        let connection = connect().await?;
        // Delete only addresses keyring items; it never opens a secret session.
        let collection_path = default_collection(&connection, true).await?;
        let collection = collection_proxy(&connection, collection_path).await?;
        if collection.locked().await.map_err(|_| failure())? {
            return Err(failure());
        }
        let items = collection
            .search_items(attrs)
            .await
            .map_err(|_| failure())?;
        for item in items {
            delete_item(&connection, item).await?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    const SESSION_PATH: &str = "/org/freedesktop/secrets/session/test";
    const SERVICE_PATH: &str = "/org/freedesktop/secrets";
    const TEST_PASSWORD: &[u8] = "an app password: é".as_bytes();

    struct TestBus(Child);

    impl Drop for TestBus {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    type FakeKey = Arc<Mutex<Option<SessionKey>>>;
    struct FakeService(FakeKey);

    #[zbus::interface(name = "org.freedesktop.Secret.Service")]
    impl FakeService {
        #[zbus(out_args("output", "result"))]
        fn open_session(&self, algorithm: &str, input: OwnedVariant) -> (OwnedVariant, OwnedObjectPath) {
            assert_eq!(algorithm, DH_ALGORITHM);
            let dh = Dh::new().unwrap();
            let peer = Vec::<u8>::try_from(input).unwrap();
            *self.0.lock().unwrap() = Some(dh.session_key(&peer).unwrap());
            (Variant::from(dh.public_key()).try_into().unwrap(), SESSION_PATH.try_into().unwrap())
        }
    }

    struct FakeSession(FakeKey, Arc<AtomicUsize>);

    #[zbus::interface(name = "org.freedesktop.Secret.Session")]
    impl FakeSession {
        fn close(&self) {
            assert!(self.0.lock().unwrap().take().is_some());
            self.1.fetch_add(1, Ordering::Relaxed);
        }
    }

    struct FakeItem(FakeKey);

    #[zbus::interface(name = "org.freedesktop.Secret.Item")]
    impl FakeItem {
        fn set_secret(&self, value: Secret) {
            let key = self.0.lock().unwrap();
            assert_ne!(value.value, TEST_PASSWORD);
            let path = SESSION_PATH.try_into().unwrap();
            assert_eq!(&**decrypt(&path, key.as_ref().unwrap(), &value).unwrap(), TEST_PASSWORD);
        }

        fn get_secret(&self, session: OwnedObjectPath) -> Secret {
            let key = self.0.lock().unwrap();
            encrypt(&session, key.as_ref().unwrap(), TEST_PASSWORD).unwrap()
        }
    }

    #[test]
    fn dh_secret_round_trip_closes_sessions_on_success_and_error() {
        // Use a private bus without changing DBUS_SESSION_BUS_ADDRESS or nesting block_on.
        let dir = tempfile::tempdir().unwrap();
        let mut bus = TestBus(Command::new("dbus-daemon")
            .args(["--session", "--nofork", "--nopidfile", "--print-address=1"])
            .arg(format!("--address=unix:path={}", dir.path().join("bus").display()))
            .stdout(Stdio::piped()).spawn().expect("dbus-daemon for Secret Service tests"));
        let mut address = String::new();
        BufReader::new(bus.0.stdout.take().unwrap()).read_line(&mut address).unwrap();
        let key = FakeKey::default();
        let closes = Arc::new(AtomicUsize::new(0));
        zbus::block_on(async {
            let builder = || zbus::connection::Builder::address(address.trim()).method_timeout(METHOD_TIMEOUT);
            let item_path = "/org/freedesktop/secrets/collection/test/item";
            let _server = builder().name(SERVICE_NAME)
                .serve_at(SERVICE_PATH, FakeService(key.clone()))
                .serve_at(SESSION_PATH, FakeSession(key.clone(), closes.clone()))
                .serve_at(item_path, FakeItem(key.clone()))
                .build().await.unwrap();
            let client = builder().build().await.unwrap();
            let item = SecretItemProxy::new(&client, item_path).await.unwrap();
            with_session(&client, async |path, key| {
                item.set_secret(encrypt(path, key, TEST_PASSWORD)?).await.unwrap();
                let value = item.get_secret(path.clone()).await.unwrap();
                assert_eq!(&**decrypt(path, key, &value)?, TEST_PASSWORD);
                Ok(())
            }).await.unwrap();
            assert_eq!(closes.load(Ordering::Relaxed), 1);
            let result = with_session(&client, async |_, _| Err::<(), _>(failure())).await;
            assert!(result.is_err());
            assert_eq!(closes.load(Ordering::Relaxed), 2);
            assert!(key.lock().unwrap().is_none());
        });
    }

    #[test]
    fn cbc_matches_nist_vector_and_rejects_bad_padding() {
        // NIST SP 800-38A F.2.1 first block (followed here by full-block padding).
        let key = Zeroizing::new([0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6, 0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c]);
        let iv = std::array::from_fn(|i| i as u8);
        let clear = [0x6b, 0xc1, 0xbe, 0xe2, 0x2e, 0x40, 0x9f, 0x96, 0xe9, 0x3d, 0x7e, 0x11, 0x73, 0x93, 0x17, 0x2a];
        let mut encrypted = cipher(&key, &iv, &clear, true).unwrap();
        assert_eq!(&encrypted[..16], &[0x76, 0x49, 0xab, 0xac, 0x81, 0x19, 0xb2, 0x46, 0xce, 0xe9, 0x8e, 0x9b, 0x12, 0xe9, 0x19, 0x7d]);
        assert_eq!(encrypted.len(), 32);
        encrypted[15] ^= 1; // flips the last padding byte from 0x10 to 0x11
        assert!(cipher(&key, &iv, &encrypted, false).is_err());
    }

    #[test]
    fn secret_matches_the_secret_service_struct_signature() {
        assert_eq!(Secret::SIGNATURE.to_string(), "(oayays)");
    }

    #[test]
    fn attributes_are_scoped_by_application_and_connection() {
        let first = attributes("dev.herenfor.epubreader", "connection-a");
        let second = attributes("dev.herenfor.epubreader", "connection-b");
        assert_eq!(first[APPLICATION_ATTRIBUTE], "dev.herenfor.epubreader");
        assert_eq!(first[SERVICE_ATTRIBUTE], SERVICE_ATTRIBUTE_VALUE);
        assert_eq!(first[CONNECTION_ATTRIBUTE], "connection-a");
        assert_ne!(first[CONNECTION_ATTRIBUTE], second[CONNECTION_ATTRIBUTE]);
        assert_eq!(first[SERVICE_ATTRIBUTE], second[SERVICE_ATTRIBUTE]);
    }

    #[test]
    fn labels_are_derived_from_the_connection_not_the_secret() {
        assert_eq!(label("connection-a"), "EPUBReader WebDAV (connection-a)");
        assert!(!label("connection-a").contains("secret"));
    }

    #[test]
    fn status_probe_does_not_activate_unowned_service() {
        let Some(connection) = zbus::block_on(async {
            let connection = connect().await.ok()?;
            (!name_has_owner(&connection).await).then_some(connection)
        }) else {
            return;
        };
        *LAST_PROBE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        assert!(!prepare(false));
        assert!(!zbus::block_on(name_has_owner(&connection)));
    }

    #[test]
    fn missing_service_or_item_is_reported_as_credential_unavailable() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let handle = app.handle();
        let failure = load(handle, "00000000-0000-4000-8000-000000000399").unwrap_err();
        assert_eq!(failure.code, FailureCode::CredentialUnavailable);
    }

    #[test]
    fn invalid_connection_ids_and_empty_passwords_are_rejected_before_dbus() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let handle = app.handle();
        assert_eq!(
            save(handle, "", "secret").unwrap_err().code,
            FailureCode::InvalidConfig
        );
        assert_eq!(
            save(handle, "connection-a", "").unwrap_err().code,
            FailureCode::InvalidConfig
        );
        assert_eq!(
            load(handle, "").unwrap_err().code,
            FailureCode::InvalidConfig
        );
        assert_eq!(
            delete(handle, "").unwrap_err().code,
            FailureCode::InvalidConfig
        );
    }
}
