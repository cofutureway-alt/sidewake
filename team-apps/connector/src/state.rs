//! What the window shows. `core` changes it, `ui` draws it, and neither knows the other.

/// The part of the setup the person is in. The order is the order of the steps.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    /// Waiting for the code from the portal.
    #[default]
    Code,
    /// Waiting for a phone on the cable, then pairing with it.
    Cable,
    /// Bringing the phone onto the network: the VPN profile, or the same Wi-Fi.
    Network,
    /// The server connects to the phone once.
    Check,
    /// The phone is connected.
    Ready,
}

/// What the cable shows right now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Cable {
    /// Windows has no Apple device service, so no phone can be seen.
    NoAppleDevices,
    #[default]
    NoPhone,
    SeveralPhones,
    Locked,
    NotTrusted,
    /// Older than iOS 17.
    TooOld(String),
    /// Pairing is running.
    Pairing,
    /// The pairing file is on its way to the portal.
    Sending,
}

/// One value of the VPN profile, with the name AmneziaWG shows for it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Setting {
    pub group: String,
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Network {
    /// False when the server finds the phone on the same Wi-Fi.
    pub vpn: bool,
    pub connected: bool,
    pub tunnel: String,
    /// QR code of the profile: rows of modules, true is dark, no quiet zone.
    pub qr: Vec<Vec<bool>>,
    pub settings: Vec<Setting>,
    /// Text of the .conf file.
    pub profile: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub step: Step,
    /// Name of the iPhone in the portal, empty before a code was accepted.
    pub device: String,
    /// Host of the portal, for example `apps.example.com`.
    pub host: String,
    pub cable: Cable,
    pub network: Network,
    /// The connection check is running.
    pub checking: bool,
    /// An Apple account is already signed in for this phone.
    pub account_ready: bool,
    /// One sentence about what went wrong and what to do, or nothing.
    pub problem: Option<String>,
    /// The portal did not answer the last request. Shown quietly, retried by itself.
    pub offline: bool,
    /// Where the browser goes on.
    pub setup_url: String,
}

/// What the person can ask for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Text from the clipboard or from the command line. A wrong code sets `problem`.
    UseCode(String),
    /// Try the step again after a problem.
    Retry,
    /// Forget this phone and wait for another code.
    StartOver,
}
