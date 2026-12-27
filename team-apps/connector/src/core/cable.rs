//! The phone on the cable, through Apple's device service (usbmuxd on Windows).

use idevice::{
    lockdown::LockdownClient,
    provider::IdeviceProvider,
    remote_pairing::{RemotePairingLockdownService, RpPairingFile},
    usbmuxd::{Connection, UsbmuxdAddr, UsbmuxdConnection, UsbmuxdDevice},
    IdeviceError, IdeviceService,
};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::runtime::Runtime;
use tokio::time::timeout;

/// The name the engine uses; the pairing file is made for it.
const HOST_NAME: &str = "AltKeeper";
const SHORT: Duration = Duration::from_secs(5);
/// How long one attempt waits for the person to answer the Trust question.
const TRUST_WAIT: Duration = Duration::from_secs(600);

/// What one look at the cable found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Seen {
    NoAppleDevices,
    NoPhone,
    SeveralPhones,
    Locked,
    NotTrusted,
    /// The phone is there and does not answer.
    Silent,
    /// The person tapped "Don't Trust".
    Denied,
    TooOld(String),
    /// Ready to pair.
    Ready,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PairError {
    /// The cable changed under us.
    Changed(Seen),
    Failed,
}

pub trait Cable {
    fn look(&mut self) -> Seen;
    /// Pairs with the phone of the last `Ready` and returns the pairing file.
    fn pair(&mut self) -> Result<Vec<u8>, PairError>;
    /// Forgets an earlier refusal and stops waiting.
    fn reset(&mut self);
}

#[derive(Debug, PartialEq, Eq)]
enum Fault {
    Locked,
    NotTrusted,
    Pending,
    Denied,
    Other,
}

fn classify(error: &IdeviceError) -> Fault {
    match error {
        IdeviceError::PasswordProtected | IdeviceError::DeviceLocked => Fault::Locked,
        IdeviceError::PairingDialogResponsePending => Fault::Pending,
        IdeviceError::UserDeniedPairing => Fault::Denied,
        IdeviceError::InvalidHostID => Fault::NotTrusted,
        // Errors this version of `idevice` has no name for arrive as text.
        IdeviceError::UnknownErrorType(text) => {
            let has = |part: &str| text.contains(part);
            if has("PasswordProtected") || has("EscrowLocked") || has("DeviceLocked") {
                Fault::Locked
            } else if has("InvalidPairRecord") || has("MissingPairRecord") {
                Fault::NotTrusted
            } else {
                Fault::Other
            }
        }
        _ => Fault::Other,
    }
}

/// Remote pairing needs iOS 17. An unreadable version is left for pairing to judge.
fn too_old(version: &str) -> bool {
    matches!(version.split('.').next().and_then(|v| v.parse::<u32>().ok()), Some(v) if v < 17)
}

fn count(phones: usize) -> Option<Seen> {
    match phones {
        0 => Some(Seen::NoPhone),
        1 => None,
        _ => Some(Seen::SeveralPhones),
    }
}

/// The Trust question, asked on its own thread so the window keeps following the cable.
struct Trust {
    udid: String,
    seen: Arc<Mutex<Option<Seen>>>,
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}

impl Drop for Trust {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub struct UsbCable {
    runtime: Option<Runtime>,
    phone: Option<UsbmuxdDevice>,
    trust: Option<Trust>,
    denied: Option<String>,
}

fn runtime() -> Option<Runtime> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()
}

async fn within<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, IdeviceError>>,
) -> Result<T, IdeviceError> {
    timeout(limit, work)
        .await
        .unwrap_or(Err(IdeviceError::Timeout))
}

async fn usbmuxd() -> Result<UsbmuxdConnection, IdeviceError> {
    within(SHORT, UsbmuxdAddr::default().connect(1)).await
}

fn provider(phone: &UsbmuxdDevice) -> impl IdeviceProvider {
    phone.to_provider(UsbmuxdAddr::default(), "sidewake")
}

enum Look {
    Seen(Seen),
    /// No pair record the phone accepts.
    NeedsTrust,
}

async fn examine(phone: &UsbmuxdDevice) -> Look {
    let failed = |e: IdeviceError| match classify(&e) {
        Fault::Locked => Look::Seen(Seen::Locked),
        Fault::Denied => Look::Seen(Seen::Denied),
        Fault::NotTrusted | Fault::Pending => Look::NeedsTrust,
        Fault::Other => Look::Seen(Seen::Silent),
    };
    let provider = provider(phone);
    let mut lockdown = match within(SHORT, LockdownClient::connect(&provider)).await {
        Ok(l) => l,
        Err(e) => return failed(e),
    };
    if let Ok(value) = within(SHORT, lockdown.get_value(Some("ProductVersion"), None)).await {
        if let Some(version) = value.as_string().filter(|v| too_old(v)) {
            return Look::Seen(Seen::TooOld(version.to_owned()));
        }
    }
    let Ok(record) = within(SHORT, provider.get_pairing_file()).await else {
        return Look::NeedsTrust;
    };
    if let Err(e) = within(SHORT, lockdown.start_session(&record)).await {
        return failed(e);
    }
    let service = RemotePairingLockdownService::service_name();
    match within(SHORT, lockdown.start_service(service)).await {
        Ok(_) => Look::Seen(Seen::Ready),
        Err(e) => failed(e),
    }
}

/// Asks the phone to trust this computer and waits for the answer.
async fn ask_trust(phone: UsbmuxdDevice, seen: &Mutex<Option<Seen>>, stop: &AtomicBool) {
    let report = |s: Seen| *seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
    let provider = provider(&phone);
    let Ok(mut lockdown) = within(SHORT, LockdownClient::connect(&provider)).await else {
        return;
    };
    let Ok(mut mux) = usbmuxd().await else { return };
    let Ok(buid) = within(SHORT, mux.get_buid()).await else {
        return;
    };
    let host_id = uuid::Uuid::new_v4().to_string().to_uppercase();
    let started = std::time::Instant::now();
    while !stop.load(Ordering::Relaxed) && started.elapsed() < TRUST_WAIT {
        let attempt = lockdown.pair_once(host_id.clone(), buid.clone(), None);
        match within(Duration::from_secs(30), attempt).await {
            Ok(mut record) => {
                record.udid = Some(phone.udid.clone());
                if let Ok(bytes) = record.serialize() {
                    // Apple's service keeps the record, as it does for its own programs.
                    let _ = within(SHORT, mux.save_pair_record(&phone.udid, bytes)).await;
                }
                return;
            }
            Err(e) => match classify(&e) {
                Fault::Locked => report(Seen::Locked),
                Fault::Pending => report(Seen::NotTrusted),
                Fault::Denied => return report(Seen::Denied),
                Fault::NotTrusted | Fault::Other => return,
            },
        }
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
}

impl UsbCable {
    pub fn new() -> Self {
        UsbCable {
            runtime: runtime(),
            phone: None,
            trust: None,
            denied: None,
        }
    }

    fn trust(&mut self, phone: &UsbmuxdDevice) -> Seen {
        if self.denied.as_deref() == Some(&phone.udid) {
            return Seen::Denied;
        }
        if let Some(trust) = self.trust.as_ref().filter(|t| t.udid == phone.udid) {
            let seen = trust.seen.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if !trust.thread.is_finished() {
                return seen.unwrap_or(Seen::NotTrusted);
            }
            self.trust = None;
            if seen == Some(Seen::Denied) {
                self.denied = Some(phone.udid.clone());
                return Seen::Denied;
            }
            // Finished without an answer: the next look starts again.
            return seen.unwrap_or(Seen::NotTrusted);
        }
        let seen = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let (phone, seen_there, stop_there) = (phone.clone(), seen.clone(), stop.clone());
        let udid = phone.udid.clone();
        let thread = std::thread::spawn(move || {
            if let Some(runtime) = runtime() {
                runtime.block_on(ask_trust(phone, &seen_there, &stop_there));
            }
        });
        self.trust = Some(Trust {
            udid,
            seen,
            stop,
            thread,
        });
        Seen::NotTrusted
    }
}

impl Cable for UsbCable {
    fn look(&mut self) -> Seen {
        self.phone = None;
        let Some(runtime) = self.runtime.take() else {
            return Seen::NoAppleDevices;
        };
        let devices = runtime.block_on(async {
            let mut mux = usbmuxd().await?;
            within(SHORT, mux.get_devices()).await
        });
        let seen = match devices {
            Err(_) => Seen::NoAppleDevices,
            Ok(mut devices) => {
                devices.retain(|d| d.connection_type == Connection::Usb);
                devices.sort_by(|a, b| a.udid.cmp(&b.udid));
                devices.dedup_by(|a, b| a.udid == b.udid);
                match count(devices.len()) {
                    Some(seen) => seen,
                    None => {
                        let phone = devices.remove(0);
                        match runtime.block_on(examine(&phone)) {
                            Look::Seen(seen) => {
                                if seen == Seen::Ready {
                                    self.trust = None;
                                    self.phone = Some(phone);
                                }
                                seen
                            }
                            Look::NeedsTrust => self.trust(&phone),
                        }
                    }
                }
            }
        };
        if matches!(
            seen,
            Seen::NoPhone | Seen::SeveralPhones | Seen::NoAppleDevices
        ) {
            self.reset();
        }
        self.runtime = Some(runtime);
        seen
    }

    fn pair(&mut self) -> Result<Vec<u8>, PairError> {
        let (Some(runtime), Some(phone)) = (self.runtime.as_ref(), self.phone.as_ref()) else {
            return Err(PairError::Changed(Seen::NoPhone));
        };
        let provider = provider(phone);
        let work = async {
            let service = RemotePairingLockdownService::connect(&provider).await?;
            let mut client = service.into_client(HOST_NAME)?;
            let mut file = RpPairingFile::generate(HOST_NAME);
            // A trusted cable shows no question, so this PIN is never used.
            client
                .connect(&mut file, || async { "000000".to_string() })
                .await?;
            Ok(file.to_bytes())
        };
        runtime
            .block_on(within(Duration::from_secs(30), work))
            .map_err(|e| match classify(&e) {
                Fault::Locked => PairError::Changed(Seen::Locked),
                Fault::NotTrusted | Fault::Pending => PairError::Changed(Seen::NotTrusted),
                Fault::Denied => PairError::Changed(Seen::Denied),
                Fault::Other => PairError::Failed,
            })
    }

    fn reset(&mut self) {
        self.trust = None;
        self.denied = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_locked_from_not_trusted() {
        use IdeviceError as E;
        assert_eq!(classify(&E::PasswordProtected), Fault::Locked);
        assert_eq!(classify(&E::DeviceLocked), Fault::Locked);
        assert_eq!(classify(&E::PairingDialogResponsePending), Fault::Pending);
        assert_eq!(classify(&E::UserDeniedPairing), Fault::Denied);
        assert_eq!(classify(&E::InvalidHostID), Fault::NotTrusted);
        let unknown = |t: &str| E::UnknownErrorType(t.into());
        assert_eq!(classify(&unknown("EscrowLocked")), Fault::Locked);
        assert_eq!(classify(&unknown("MissingPairRecord")), Fault::NotTrusted);
        assert_eq!(classify(&unknown("Surprise")), Fault::Other);
        assert_eq!(classify(&E::Timeout), Fault::Other);
    }

    #[test]
    fn knows_versions_and_counts() {
        assert!(too_old("16.7.12") && too_old("12.5"));
        assert!(!too_old("17.0") && !too_old("27.1") && !too_old("?"));
        assert_eq!(count(0), Some(Seen::NoPhone));
        assert_eq!(count(1), None);
        assert_eq!(count(3), Some(Seen::SeveralPhones));
    }
}
