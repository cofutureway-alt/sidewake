/* What Sidewake changes in the AltKeeper source. Each `find` must match exactly once, so a new
   upstream version cannot be patched halfway. */

// Our own files, and where they go in the source tree.
export const additions = [
  { from: 'vault.rs', to: 'src/vault.rs' },
  { from: 'team_apps.rs', to: 'src/web/team_apps.rs' },
  { from: 'account.rs', to: 'src/account.rs' },
];

const changes = [];
const edit = (file, find, put) => changes.push({ file, find, put });
const after = (file, find, more) => edit(file, find, find + more);

// The vault needs these directly; both are already in the lock file, so --locked still works.
after('Cargo.toml', 'url = "2.5.8"\n', 'ring = "0.17.14"\nrootcause = "0.12.1"\n');
edit(
  'Cargo.lock',
  ' "reqwest",\n "rpassword",\n',
  ' "reqwest",\n "ring",\n "rootcause",\n "rpassword",\n',
);

after('src/main.rs', 'mod renewal_wait;\n', 'mod vault;\nmod account;\n');
// A server that uses a remote Anisette must be able to leave the local one off.
edit(
  'src/main.rs',
  '            tokio::spawn(anisette_server::serve_default(dir.clone()));\n',
  `            if env::var("NO_LOCAL_ANISETTE").as_deref() != Some("1") {
                tokio::spawn(anisette_server::serve_default(dir.clone()));
            }
`,
);

// Secrets are encrypted at rest.
edit(
  'src/apple.rs',
  'util::{callbacks::MaxCertsCallbackBox, fs_storage::FsStorage},',
  'util::callbacks::MaxCertsCallbackBox,',
);
after('src/apple.rs', 'use crate::phone::dbg;\n', 'use crate::vault::Storage as FsStorage;\n');
edit(
  'src/apple.rs',
  'let raw = std::fs::read_to_string(dir.join(ACCOUNT_FILE)).map_err(|_| {',
  'let raw = crate::vault::read(&dir.join(ACCOUNT_FILE), b"account").map_err(|_| {',
);
edit(
  'src/apple.rs',
  'let acc: Account = serde_json::from_str(&raw).map_err(dbg)?;',
  'let acc: Account = serde_json::from_slice(&raw).map_err(dbg)?;',
);
edit(
  'src/apple.rs',
  'crate::fsperm::write_private(&path, &data).map_err(dbg)\n',
  'crate::vault::write(&path, &data, b"account")\n',
);
edit(
  'src/apple.rs',
  `let raw = std::fs::read_to_string(dir.join(ACCOUNT_FILE)).ok()?;
    serde_json::from_str(&raw).ok()`,
  `let raw = crate::vault::read(&dir.join(ACCOUNT_FILE), b"account").ok()?;
    serde_json::from_slice(&raw).ok()`,
);
// Signing state belongs to the device's folder, not to wherever the program was started.
after('src/apple.rs', 'pub async fn sign_ipa(\n', '    dir: &Path,\n');
edit(
  'src/apple.rs',
  'let storage_path = Path::new(STATE_DIR).join("sideload");',
  'let storage_path = dir.join(STATE_DIR).join("sideload");',
);

edit(
  'src/phone.rs',
  `let mut pf = RpPairingFile::read_from_file(pairing_path)
        .await
        .map_err(dbg)?;`,
  `let mut pf = RpPairingFile::from_bytes(&crate::vault::read(Path::new(pairing_path), b"pairing")?)
        .map_err(dbg)?;`,
);
// Without an expected UDID, pairing must not pick one of several phones by chance.
after(
  'src/phone.rs',
  `            .map_err(|_| "Timed out looking for USB devices.".to_string())?
            .map_err(dbg)?;
`,
  `        if expected_udid.is_empty()
            && devs
                .iter()
                .filter(|d| d.connection_type == Connection::Usb)
                .count()
                > 1
        {
            return Err("More than one iPhone is connected. Disconnect the other phones before pairing.".to_string());
        }
`,
);

// The portal's API, and the phone facts it reads from a check.
after(
  'src/web.rs',
  'use crate::{apple, devices, phone, profile, PAIRING_FILE};\n',
  'mod team_apps;\n',
);
after(
  'src/web.rs',
  '    renewal_wait: crate::renewal_wait::Control,\n',
  '    operation: Mutex<Option<team_apps::Operation>>,\n',
);
after(
  'src/web.rs',
  'struct Snapshot {\n',
  `    udid: Option<String>,
    ios_version: Option<String>,
    installed_bundles: Vec<String>,
`,
);
after(
  'src/web.rs',
  '        .route("/api/devices/select", post(select_device))\n',
  `        .route("/api/team/profile", post(team_apps::ensure_profile))
        .route("/api/team/health", get(team_apps::health))
`,
);
edit(
  'src/web.rs',
  `        renewal_wait: crate::renewal_wait::Control::default(),
    });
    tokio::spawn(auto_renew_loop`,
  `        renewal_wait: crate::renewal_wait::Control::default(),
        operation: Mutex::new(team_apps::load_operation(&dir)),
    });
    tokio::spawn(auto_renew_loop`,
);
after(
  'src/web.rs',
  'fn profile_router(app: Arc<App>) -> Router {\n    Router::new()\n',
  '        .merge(team_apps::routes())\n',
);
edit(
  'src/web.rs',
  `        let profiles = crate::phone_profiles(&mut link).await?;
        Ok::<_, String>((addr, profiles))
`,
  `        let (_, udid, ios_version) = link.device_identity().await?;
        let profiles = crate::phone_profiles(&mut link).await?;
        let mut installed: Vec<String> = link.installed_app_ids().await?.into_iter().collect();
        installed.sort();
        Ok::<_, String>((addr, profiles, udid, ios_version, installed))
`,
);
edit(
  'src/web.rs',
  '        Ok(Ok((addr, profiles))) => {\n',
  `        Ok(Ok((addr, profiles, udid, ios_version, installed))) => {
            g.snapshot.udid = Some(udid);
            g.snapshot.ios_version = Some(ios_version);
            g.snapshot.installed_bundles = installed;
`,
);
// A failed check must not leave the previous list of installed apps behind.
after(
  'src/web.rs',
  '        Ok(Err(e)) => {\n            g.snapshot.apps.clear();\n',
  '            g.snapshot.installed_bundles.clear();\n',
);
after(
  'src/web.rs',
  '        Err(_) => {\n            g.snapshot.apps.clear();\n',
  '            g.snapshot.installed_bundles.clear();\n',
);
after('src/web.rs', 'let signed_app = apple::sign_ipa(\n', '        &app.dir,\n');
// The upstream tests build `App` by hand.
edit(
  'src/web.rs',
  `            renewal_wait: crate::renewal_wait::Control::default(),
        })
    }
`,
  `            renewal_wait: crate::renewal_wait::Control::default(),
            operation: Mutex::new(None),
        })
    }
`,
);
for (const test of [
  'async fn waiting_auto_renewal_is_visible_and_cancelable_from_state_api',
  'fn state_does_not_hold_ui_lock_while_waiting_for_schedule',
]) {
  after(
    'src/web.rs',
    `${test}() {
        let app = Arc::new(App {
`,
    '            operation: Mutex::new(None),\n',
  );
}

// A static C runtime already has these symbols; naming the shared one as well does not link.
edit(
  'vendor/omnisette/src/store_services_core/posix_windows.rs',
  '#[link(name = "ucrt")]\n',
  '#[cfg_attr(not(target_feature = "crt-static"), link(name = "ucrt"))]\n',
);

export default changes;
