//! The state machine. It is driven by `act` and `tick` and takes the time from its caller.

use super::cable::{Cable, PairError, Seen};
use super::code::{self, wipe, Session};
use super::portal::{Follow, Portal, PortalError};
use crate::state::{self, Action, State, Step};
use std::time::{Duration, Instant};

const FOLLOW_EVERY: Duration = Duration::from_secs(2);
const FOLLOW_WHEN_READY: Duration = Duration::from_secs(10);
const LOOK_EVERY: Duration = Duration::from_secs(1);

const EXPIRED: &str = "This code has expired. Copy a new code from the portal and paste it here.";
const REFUSED: &str =
    "The portal did not accept this code. Copy a new code from the portal and paste it here.";

/// A pairing file waiting for the portal. It only ever lives in memory.
struct Pairing(Vec<u8>);

impl Drop for Pairing {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

pub struct Flow<P, C, F> {
    portal: P,
    cable: C,
    publish: F,
    published: State,
    state: State,
    session: Option<Session>,
    pairing: Option<Pairing>,
    next_follow: Option<Instant>,
    next_look: Option<Instant>,
    /// A check has to be asked for.
    want_check: bool,
    /// Answers in a row that knew nothing about the check we started.
    idle_checks: u8,
    /// Looks in a row at a phone that did not answer.
    silent_looks: u8,
    /// Pairing or sending failed; nothing happens until `Retry` or another phone.
    held: bool,
}

fn due(at: Option<Instant>, now: Instant) -> bool {
    at.is_none_or(|at| now >= at)
}

impl<P: Portal, C: Cable, F: FnMut(&State)> Flow<P, C, F> {
    pub fn new(portal: P, cable: C, publish: F) -> Self {
        Flow {
            portal,
            cable,
            publish,
            published: State::default(),
            state: State::default(),
            session: None,
            pairing: None,
            next_follow: None,
            next_look: None,
            want_check: false,
            idle_checks: 0,
            silent_looks: 0,
            held: false,
        }
    }

    pub fn act(&mut self, action: Action, now: Instant) {
        match action {
            Action::UseCode(text) => {
                let parsed = code::parse(&text);
                wipe(&mut text.into_bytes());
                match parsed {
                    Ok(session) => {
                        self.forget();
                        self.state.host = session.authority();
                        self.session = Some(session);
                    }
                    Err(e) => self.state.problem = Some(e.to_string()),
                }
            }
            Action::Retry => {
                self.state.problem = None;
                self.held = false;
                self.silent_looks = 0;
                self.cable.reset();
                if self.state.step == Step::Check {
                    self.ask_check();
                }
                self.next_follow = Some(now);
                self.next_look = Some(now);
            }
            Action::StartOver => self.forget(),
        }
        self.publish();
    }

    pub fn tick(&mut self, now: Instant) {
        if self.session.is_some() && due(self.next_follow, now) {
            self.follow(now);
            self.publish();
        }
        if self.session.is_some() {
            match self.state.step {
                Step::Cable if due(self.next_look, now) => {
                    self.next_look = Some(now + LOOK_EVERY);
                    self.cable_step(now);
                }
                Step::Check if self.want_check => self.check(now),
                _ => {}
            }
        }
        self.publish();
    }

    fn publish(&mut self) {
        if self.state != self.published {
            self.published = self.state.clone();
            (self.publish)(&self.state);
        }
    }

    /// Back to the beginning, with nothing left of the session.
    fn forget(&mut self) {
        self.state = State::default();
        self.session = None;
        self.pairing = None;
        self.next_follow = None;
        self.next_look = None;
        self.want_check = false;
        self.idle_checks = 0;
        self.silent_looks = 0;
        self.held = false;
        self.cable.reset();
    }

    fn name(&self) -> String {
        if self.state.device.is_empty() {
            "your iPhone".into()
        } else {
            self.state.device.clone()
        }
    }

    /// The session cannot be used any more.
    fn end(&mut self, message: &str) {
        if self.state.step == Step::Ready {
            // The phone is connected; there is just nothing left to watch.
            self.session = None;
            self.state.offline = false;
        } else {
            self.forget();
            self.state.problem = Some(message.into());
        }
    }

    fn follow(&mut self, now: Instant) {
        let Some(session) = &self.session else { return };
        let answer = self.portal.follow(session);
        self.next_follow = Some(
            now + if self.state.step == Step::Ready {
                FOLLOW_WHEN_READY
            } else {
                FOLLOW_EVERY
            },
        );
        match answer {
            Ok(follow) => self.apply(follow),
            Err(PortalError::Ended) => self.end(EXPIRED),
            Err(PortalError::Token) => self.end(REFUSED),
            Err(PortalError::Refused(_)) if self.state.step == Step::Code => self.end(
                "The portal does not know this code. Copy a new code from the portal and paste it here.",
            ),
            Err(_) => self.state.offline = true,
        }
    }

    fn apply(&mut self, follow: Follow) {
        let paired = follow.paired;
        self.take(follow.device, follow.account_ready, &follow.setup_path);
        let network = follow.network;
        self.state.network = state::Network {
            vpn: network.mode == "vpn",
            connected: network.connected,
            tunnel: network.tunnel.unwrap_or_default(),
            qr: network
                .qr
                .unwrap_or_default()
                .iter()
                .map(|row| row.chars().map(|c| c == '1').collect())
                .collect(),
            settings: network
                .settings
                .into_iter()
                .map(|s| state::Setting {
                    group: s.group,
                    name: s.name,
                    value: s.value,
                })
                .collect(),
            profile: network.profile.unwrap_or_default(),
        };

        if self.state.step == Step::Code {
            self.state.problem = None;
            self.state.step = if paired { Step::Network } else { Step::Cable };
        } else if self.state.step == Step::Cable && paired {
            self.paired();
        }
        if self.state.step == Step::Network && self.state.network.connected {
            self.state.step = Step::Check;
            self.state.problem = None;
            self.ask_check();
        } else if self.state.step == Step::Check && !self.want_check {
            self.apply_check(&follow.check.status, follow.check.message);
        }
    }

    fn take(&mut self, device: String, account_ready: bool, setup_path: &str) {
        self.state.offline = false;
        self.state.device = device;
        self.state.account_ready = account_ready;
        // Only a path on the portal itself, never another host.
        let safe = setup_path.starts_with('/')
            && !setup_path.starts_with("//")
            && !setup_path.contains('\\')
            && !setup_path.chars().any(|c| c.is_control() || c == ' ');
        self.state.setup_url = match &self.session {
            Some(s) if safe => format!("{}{setup_path}", s.origin()),
            _ => String::new(),
        };
    }

    fn apply_check(&mut self, status: &str, message: String) {
        match status {
            "done" => {
                self.state.step = Step::Ready;
                self.state.checking = false;
                self.state.problem = None;
            }
            "running" => {
                self.state.checking = true;
                self.state.problem = None;
                self.idle_checks = 0;
            }
            "failed" => {
                self.state.checking = false;
                self.state.problem = Some(if message.is_empty() {
                    format!(
                        "The server could not reach {}. Unlock it and choose Retry.",
                        self.name()
                    )
                } else {
                    message
                });
            }
            _ if self.state.checking => {
                self.idle_checks += 1;
                if self.idle_checks >= 3 {
                    self.state.checking = false;
                    self.state.problem = Some("The check did not finish. Choose Retry.".into());
                }
            }
            _ => {}
        }
        // Without a connection and without anything to report, show how to connect again.
        if self.state.step == Step::Check
            && !self.state.network.connected
            && !self.state.checking
            && self.state.problem.is_none()
        {
            self.state.step = Step::Network;
        }
    }

    fn ask_check(&mut self) {
        self.want_check = true;
        self.idle_checks = 0;
        self.state.checking = true;
    }

    fn check(&mut self, now: Instant) {
        // After a failed request, wait for the next follow before asking again.
        if self.state.offline {
            return;
        }
        let Some(session) = &self.session else { return };
        match self.portal.check(session) {
            Ok(()) => {
                self.want_check = false;
                self.next_follow = Some(now + FOLLOW_EVERY);
            }
            Err(PortalError::Ended) => self.end(EXPIRED),
            Err(PortalError::Token) => self.end(REFUSED),
            Err(PortalError::Offline) => self.state.offline = true,
            Err(PortalError::Refused(message)) => {
                self.want_check = false;
                self.state.checking = false;
                self.state.problem = Some(message.unwrap_or_else(|| {
                    "The portal could not start the check. Choose Retry.".into()
                }));
            }
        }
    }

    fn paired(&mut self) {
        self.pairing = None;
        self.held = false;
        self.state.problem = None;
        self.state.cable = state::Cable::default();
        self.state.step = Step::Network;
    }

    fn cable_step(&mut self, now: Instant) {
        if self.pairing.is_some() {
            if !self.held && !self.state.offline {
                self.upload(now);
            }
            return;
        }
        let seen = self.cable.look();
        if seen != Seen::Silent {
            self.silent_looks = 0;
        }
        if matches!(seen, Seen::NoPhone | Seen::NoAppleDevices) {
            self.held = false;
            self.state.problem = None;
        }
        if self.held {
            return;
        }
        let name = self.name();
        self.state.cable = match seen {
            Seen::NoAppleDevices => state::Cable::NoAppleDevices,
            Seen::NoPhone => state::Cable::NoPhone,
            Seen::SeveralPhones => state::Cable::SeveralPhones,
            Seen::Locked => state::Cable::Locked,
            Seen::NotTrusted => state::Cable::NotTrusted,
            Seen::TooOld(version) => state::Cable::TooOld(version),
            Seen::Denied => {
                self.state.problem = Some(format!(
                    "{name} did not trust this computer. Unplug it, plug it in again and tap Trust."
                ));
                state::Cable::NotTrusted
            }
            Seen::Silent => {
                self.silent_looks = self.silent_looks.saturating_add(1);
                if self.silent_looks >= 5 {
                    self.state.problem = Some(format!(
                        "This computer cannot talk to {name}. Unlock it, then unplug it and plug it in again."
                    ));
                }
                return;
            }
            Seen::Ready => return self.pair(now),
        };
        if !matches!(
            self.state.cable,
            state::Cable::NotTrusted | state::Cable::Locked
        ) {
            self.state.problem = None;
        }
    }

    fn pair(&mut self, now: Instant) {
        self.state.problem = None;
        self.state.cable = state::Cable::Pairing;
        self.publish();
        match self.cable.pair() {
            Ok(file) => {
                self.pairing = Some(Pairing(file));
                self.upload(now);
            }
            // The next look shows what happened.
            Err(PairError::Changed(seen)) => {
                self.state.cable = match seen {
                    Seen::Locked => state::Cable::Locked,
                    Seen::NoPhone => state::Cable::NoPhone,
                    _ => state::Cable::NotTrusted,
                }
            }
            Err(PairError::Failed) => {
                self.held = true;
                self.state.problem = Some(format!(
                    "Pairing with {} did not finish. Keep it unlocked and connected, then choose Retry.",
                    self.name()
                ));
            }
        }
    }

    fn upload(&mut self, now: Instant) {
        self.state.cable = state::Cable::Sending;
        self.publish();
        let (Some(session), Some(pairing)) = (&self.session, &self.pairing) else {
            return;
        };
        match self.portal.upload(session, &pairing.0) {
            Ok(()) => {
                self.paired();
                self.state.offline = false;
                self.next_follow = Some(now);
            }
            Err(PortalError::Ended) => self.end(EXPIRED),
            Err(PortalError::Token) => self.end(REFUSED),
            // Kept in memory and sent again once the portal answers.
            Err(PortalError::Offline) => self.state.offline = true,
            Err(PortalError::Refused(message)) => {
                self.held = true;
                self.state.problem = Some(message.unwrap_or_else(|| {
                    "The portal did not accept the pairing. Choose Retry.".into()
                }));
            }
        }
    }
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
