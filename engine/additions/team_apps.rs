//! Versioned internal API. Every side effect has a durable correlation receipt.
//! It is deliberately behind the engine PIN and never exposed by the reverse proxy.
use super::*;
use base64::Engine as _;

const RECEIPT: &str = "state/team-operation.json";
pub(super) async fn health() -> Json<Value> {
    Json(json!({"product":"Sidewake","contract_version":2,
        "engine_version":env!("CARGO_PKG_VERSION"),"vault_configured":crate::vault::configured()}))
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Operation {
    id: String,
    kind: String,
    status: String,
    ok: Option<bool>,
    started_at: u64,
    finished_at: Option<u64>,
}

pub(super) fn load_operation(dir: &Path) -> Option<Operation> {
    let raw = std::fs::read(dir.join(RECEIPT)).ok()?;
    let mut operation: Operation = serde_json::from_slice(&raw).ok()?;
    if operation.status == "running" {
        operation.status = "interrupted".into();
        operation.ok = None;
    }
    Some(operation)
}

pub(super) fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/team/state", get(managed_state))
        .route("/api/team/account", get(managed_account))
        .route("/api/team/pairing", post(import_pairing).layer(DefaultBodyLimit::max(1500 * 1024)))
        .route("/api/team/check", post(managed_check))
        .route("/api/team/login", post(managed_login))
        .route("/api/team/renew", post(managed_renew))
        .route("/api/team/revoke", post(revoke))
        .route("/api/team/install", post(managed_install).layer(DefaultBodyLimit::max(MAX_IPA_BYTES + 1024 * 1024)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct EnsureProfile { id: String, name: String }

pub(super) async fn ensure_profile(
    State(manager): State<Arc<DeviceManager>>, Json(body): Json<EnsureProfile>,
) -> (StatusCode, Json<Value>) {
    if !body.id.starts_with("device-") || body.id.len() > 80
        || !body.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || body.name.trim().is_empty() || body.name.chars().count() > 40
        || body.name.chars().any(char::is_control) {
        return json_err(StatusCode::BAD_REQUEST, "Invalid managed profile.");
    }
    let mut registered = manager.devices.write().await;
    if registered.iter().any(|device| device.id == body.id) {
        return (StatusCode::OK, Json(json!({"id":body.id,"contract_version":2})));
    }
    let device = devices::Device { id:body.id, name:body.name.trim().into() };
    let dir = device.directory(&manager.root);
    if let Err(error) = std::fs::create_dir_all(&dir).and_then(|_| crate::fsperm::restrict_dir(&dir)) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, &format!("Cannot create profile: {error}"));
    }
    registered.push(device.clone());
    if let Err(error) = devices::save(&manager.root, &registered) {
        registered.pop();
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, &error);
    }
    let runtime = create_device_runtime(&manager.root, device.clone(), None);
    manager.profiles.write().await.insert(device.id.clone(), runtime);
    (StatusCode::CREATED, Json(json!({"id":device.id,"contract_version":2})))
}

async fn managed_state(State(app): State<Arc<App>>) -> Json<Value> {
    let g = app.lock().clone();
    let account = apple::read_account(&app.dir);
    let operation = app.operation.lock().unwrap_or_else(|e|e.into_inner()).clone();
    let asking = app.tfa.asking.load(Ordering::SeqCst);
    Json(json!({
        "product":"Sidewake", "contract_version":2,
        "engine_version":env!("CARGO_PKG_VERSION"), "device_profile_id":app.device_id,
        "vault_configured":crate::vault::configured(),
        "busy":ANY_PROFILE_BUSY.load(Ordering::SeqCst),
        "pairing_present":app.dir.join(PAIRING_FILE).is_file(),
        "operation":operation,
        "account":{"present":account.is_some(),"apple_id":account.as_ref().map(|a| &a.apple_id),
            "ready":account.as_ref().is_some_and(|a|!a.password.is_empty() && a.team_id.is_some()),
            "team_id":account.as_ref().and_then(|a|a.team_id.clone())},
        "login":{"phase":if asking {"needs_code"} else {g.login.phase},
            "code_error":if asking {app.tfa.last_error.lock().ok().and_then(|e|e.clone())} else {None}},
        "phone":{"reachable":g.snapshot.reachable,"checked_at":g.snapshot.checked_at,
            "checking":g.snapshot.checking,"udid":g.snapshot.udid,"ios_version":g.snapshot.ios_version,
            "address":g.snapshot.address,"error":g.snapshot.error},
        "apps":g.snapshot.apps.iter().map(|a|json!({"bundle":a.bundle,"label":a.label,"expires":a.expires,"days":a.days,
            "members":a.members.iter().map(|m|json!({"bundle":m.bundle,"label":m.label,"expires":m.expires,"days":m.days})).collect::<Vec<_>>()})).collect::<Vec<_>>(),
        "installed_bundles":g.snapshot.installed_bundles,
        "job":{"running":g.job.running,"kind":g.job.kind,"ok":g.job.ok,
            "waiting_for_phone":app.renewal_wait.is_waiting(),"lines":g.job.lines},
    }))
}

/// Overview of the profile's Apple account: team, App IDs with quotas and
/// development certificates. The Apple session is not `Send`: all the work
/// runs on a dedicated thread, like the other operations.
async fn managed_account(State(app): State<Arc<App>>) -> (StatusCode, Json<Value>) {
    let Some(_guard) = try_busy(&app) else { return json_err(StatusCode::CONFLICT, BUSY_MSG) };
    let dir = app.dir.clone();
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<Value, String>>();
    let spawned = std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(move || {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("runtime");
                rt.block_on(crate::account::account_overview(&dir))
            }));
            let _ = tx.send(outcome.unwrap_or_else(|_| {
                Err("Internal error: the Apple account overview was interrupted.".into())
            }));
        });
    match (spawned, rx.await) {
        (Ok(_), Ok(Ok(value))) => (StatusCode::OK, Json(value)),
        (Ok(_), Ok(Err(message))) => json_err(StatusCode::BAD_GATEWAY, &message),
        _ => json_err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot run the Apple account overview."),
    }
}

fn begin(app: &Arc<App>, id: &str, kind: &str) -> Result<BusyGuard, (StatusCode, Json<Value>)> {    if id.len() != 36 || uuid::Uuid::parse_str(id).is_err() {
        return Err(json_err(StatusCode::BAD_REQUEST, "A UUID operation ID is required."));
    }
    let guard = try_busy(app).ok_or_else(||json_err(StatusCode::CONFLICT, BUSY_MSG))?;
    let mut saved = app.operation.lock().unwrap_or_else(|e|e.into_inner());
    if saved.as_ref().is_some_and(|o|o.id == id) {
        return Err(json_err(StatusCode::CONFLICT, "Operation already exists. Read its receipt; do not replay it."));
    }
    let operation = Operation { id:id.into(),kind:kind.into(),status:"running".into(),ok:None,
        started_at:now(),finished_at:None };
    let bytes = serde_json::to_vec(&operation).unwrap();
    let receipt = app.dir.join(RECEIPT);
    if let Some(parent) = receipt.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return Err(json_err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot create receipt directory."));
        }
    }
    if crate::fsperm::write_private(&receipt, &bytes).is_err() {
        return Err(json_err(StatusCode::INTERNAL_SERVER_ERROR, "Cannot persist operation receipt."));
    }
    *saved = Some(operation);
    Ok(guard)
}

fn finish(app: &App, ok: bool) {
    let mut saved = app.operation.lock().unwrap_or_else(|e|e.into_inner());
    if let Some(operation) = saved.as_mut() {
        operation.status = "completed".into();
        operation.ok = Some(ok);
        operation.finished_at = Some(now());
        // Receipts contain no secrets. Keep them readable across restarts without the vault.
        if let Ok(bytes) = serde_json::to_vec(operation) {
            if crate::fsperm::write_private(&app.dir.join(RECEIPT), &bytes).is_err() {
                operation.status = "interrupted".into();
                operation.ok = None;
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairingImport { pairing_base64:String, addresses:Vec<String> }

async fn import_pairing(State(app):State<Arc<App>>, Json(body):Json<PairingImport>) -> (StatusCode,Json<Value>) {
    if !crate::vault::configured() { return json_err(StatusCode::SERVICE_UNAVAILABLE,"Configure engine vault encryption first."); }
    let Some(_guard) = try_busy(&app) else {return json_err(StatusCode::CONFLICT,BUSY_MSG)};
    if let Err(error) = phone::validate_addresses(&body.addresses) {return json_err(StatusCode::BAD_REQUEST,&error)};
    let bytes = match base64::engine::general_purpose::STANDARD.decode(body.pairing_base64) {
        Ok(bytes) if bytes.len() <= 1024*1024 => bytes,
        _ => return json_err(StatusCode::BAD_REQUEST,"Invalid pairing envelope."),
    };
    if idevice::remote_pairing::RpPairingFile::from_bytes(&bytes).is_err() {
        return json_err(StatusCode::BAD_REQUEST,"Invalid remote pairing file.");
    }
    if let Err(error) = crate::vault::write(&app.dir.join(PAIRING_FILE), &bytes, b"pairing") {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR,&error);
    }
    if let Err(error) = phone::save_addresses_in(&app.dir,&body.addresses) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR,&error);
    }
    app.lock().snapshot = Snapshot::default();
    json_ok()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OperationReq { operation_id:String }

async fn managed_check(State(app):State<Arc<App>>, Json(body):Json<OperationReq>) -> (StatusCode,Json<Value>) {
    let guard = match begin(&app,&body.operation_id,"check") {Ok(g)=>g,Err(e)=>return e};
    app.lock().snapshot.checking = true;
    spawn_job(guard,|app|async move {
        run_check(app.clone()).await;
        let ok = app.lock().snapshot.reachable == Some(true);
        finish(&app,ok);
    });
    json_job_accepted("check")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManagedLogin { operation_id:String, apple_id:String, password:String }

async fn managed_login(State(app):State<Arc<App>>, Json(body):Json<ManagedLogin>) -> (StatusCode,Json<Value>) {
    if !crate::vault::configured() {return json_err(StatusCode::SERVICE_UNAVAILABLE,"Configure engine vault encryption first.")}
    let id = body.apple_id.trim().to_lowercase();
    if id.is_empty() || id.len()>200 || body.password.is_empty() || body.password.len()>200 {
        return json_err(StatusCode::BAD_REQUEST,"Enter Apple ID and password.");
    }
    let guard = match begin(&app,&body.operation_id,"login") {Ok(g)=>g,Err(e)=>return e};
    app.lock().login = LoginView { phase:"working",message:String::new() };
    *app.tfa.last_error.lock().unwrap_or_else(|e|e.into_inner()) = None;
    spawn_job(guard,move|app|async move {
        run_login(app.clone(),id,body.password,true).await;
        let ok = app.lock().login.phase == "done";
        finish(&app,ok);
    });
    json_job_accepted("login")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManagedRenew { operation_id:String, bundle:String }

async fn managed_renew(State(app):State<Arc<App>>, Json(body):Json<ManagedRenew>) -> (StatusCode,Json<Value>) {
    if body.bundle.is_empty() || body.bundle.len()>255 || !body.bundle.bytes().all(|b|b.is_ascii_alphanumeric() || b==b'.' || b==b'-') {
        return json_err(StatusCode::BAD_REQUEST,"Invalid installed bundle.");
    }
    let guard = match begin(&app,&body.operation_id,"renew") {Ok(g)=>g,Err(e)=>return e};
    if !apple::read_account(&app.dir).is_some_and(|a|!a.password.is_empty() && a.team_id.is_some()) {
        finish(&app,false);
        return json_err(StatusCode::BAD_REQUEST,"Apple sign-in is required.");
    }
    app.renewal_wait.reset();
    app.lock().job = JobView {kind:"renew_one".into(),running:true,lines:Vec::new(),ok:None};
    spawn_job(guard,move|app|async move {
        run_renew(app.clone(),true,Some(body.bundle),false,3,false).await;
        let ok = app.lock().job.ok == Some(true);
        finish(&app,ok);
    });
    json_job_accepted("renew")
}

async fn managed_install(State(app):State<Arc<App>>, headers:HeaderMap, mut multipart:Multipart) -> (StatusCode,Json<Value>) {
    let id = headers.get("x-sidewake-operation").or_else(|| headers.get("x-etsawaa-operation")).and_then(|v|v.to_str().ok()).unwrap_or("");
    // "none" signs only the main app (one App ID); anything else keeps every extension.
    let keep_extensions: Option<Vec<String>> = match headers.get("x-sidewake-extensions").or_else(|| headers.get("x-etsawaa-extensions")).and_then(|v|v.to_str().ok()) {
        Some("none") => Some(Vec::new()),
        _ => None,
    };
    let guard = match begin(&app,id,"install") {Ok(g)=>g,Err(e)=>return e};
    if !apple::read_account(&app.dir).is_some_and(|a|!a.password.is_empty() && a.team_id.is_some()) {
        finish(&app,false);
        return json_err(StatusCode::BAD_REQUEST,"Apple sign-in is required.");
    }
    let uploaded = match receive_ipa(&mut multipart,&app.dir).await {
        Ok(file)=>file,Err((status,message))=>{finish(&app,false);return json_err(status,&message)}
    };
    app.lock().job = JobView {kind:"install".into(),running:true,lines:Vec::new(),ok:None};
    spawn_job(guard,move|app|async move {
        run_install(app.clone(),uploaded,keep_extensions,None,false,false).await;
        let ok = app.lock().job.ok == Some(true);
        finish(&app,ok);
    });
    json_job_accepted("install")
}

async fn revoke(State(app):State<Arc<App>>) -> (StatusCode,Json<Value>) {
    let Some(_guard)=try_busy(&app) else{return json_err(StatusCode::CONFLICT,BUSY_MSG)};
    for file in [PAIRING_FILE,"account.json"] {
        match std::fs::remove_file(app.dir.join(file)) {
            Ok(())=>{},Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},
            Err(_)=>return json_err(StatusCode::INTERNAL_SERVER_ERROR,"Cannot revoke profile secrets."),
        }
    }
    let mut config = load_auto_renew(&app.dir);
    config.enabled = false;
    if let Err(error) = save_auto_renew(&app.dir,&config) {return json_err(StatusCode::INTERNAL_SERVER_ERROR,&error)};
    *app.auto_renew.lock().unwrap_or_else(|e|e.into_inner()) = config;
    app.lock().snapshot = Snapshot::default();
    json_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn running_receipt_is_never_assumed_successful_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("state")).unwrap();
        let operation = Operation {id:uuid::Uuid::nil().to_string(),kind:"install".into(),status:"running".into(),
            ok:None,started_at:1,finished_at:None};
        std::fs::write(dir.path().join(RECEIPT),serde_json::to_vec(&operation).unwrap()).unwrap();
        let loaded = load_operation(dir.path()).unwrap();
        assert_eq!(loaded.status,"interrupted"); assert_eq!(loaded.ok,None);
    }
    #[tokio::test]
    async fn explicit_profile_creation_is_idempotent_and_preserves_default_selection() {
        let root = tempfile::tempdir().unwrap();
        let registered = devices::load(root.path()).unwrap();
        let runtimes = registered.iter().map(|device|(device.id.clone(),create_device_runtime(root.path(),device.clone(),None))).collect();
        let manager = Arc::new(DeviceManager {root:root.path().to_path_buf(),pin:None,
            profiles:tokio::sync::RwLock::new(runtimes),devices:tokio::sync::RwLock::new(registered),active_id:Mutex::new("default".into())});
        let id = "device-00000000-0000-4000-8000-000000000000";
        let request = || EnsureProfile {id:id.into(),name:"Employee iPhone".into()};
        assert_eq!(ensure_profile(State(manager.clone()),Json(request())).await.0,StatusCode::CREATED);
        assert_eq!(ensure_profile(State(manager.clone()),Json(request())).await.0,StatusCode::OK);
        assert_eq!(manager.devices.read().await.len(),2);
        assert_eq!(*manager.active_id.lock().unwrap(),"default");
        let invalid = EnsureProfile {id:"device-../escape".into(),name:"Invalid".into()};
        assert_eq!(ensure_profile(State(manager),Json(invalid)).await.0,StatusCode::BAD_REQUEST);
    }
}
