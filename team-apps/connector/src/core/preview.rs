//! Sample states for working on the interface (debug builds with `SIDEWAKE_PREVIEW` only).

use crate::state::{Cable, Network, Setting, State, Step};

pub fn state(name: &str) -> Option<State> {
    let mut s = State {
        device: "Sample iPhone".into(),
        host: "apps.example.com".into(),
        setup_url: "https://apps.example.com/devices/sample".into(),
        ..State::default()
    };
    match name {
        "code" => s = State::default(),
        "code-problem" => {
            s = State {
                problem: Some(
                    "That is not a code from the portal. Copy it again and paste it here.".into(),
                ),
                ..State::default()
            }
        }
        "no-apple-devices" => cable(&mut s, Cable::NoAppleDevices),
        "no-phone" => cable(&mut s, Cable::NoPhone),
        "locked" => cable(&mut s, Cable::Locked),
        "trust" => cable(&mut s, Cable::NotTrusted),
        "pairing" => cable(&mut s, Cable::Pairing),
        "vpn" => {
            s.step = Step::Network;
            s.network = vpn(false);
        }
        "wifi" => s.step = Step::Network,
        "check" => {
            s.step = Step::Check;
            s.network = vpn(true);
            s.checking = true;
        }
        "check-problem" => {
            s.step = Step::Check;
            s.network = vpn(true);
            s.problem =
                Some("The server could not reach Sample iPhone. Unlock it and try again.".into());
        }
        "ready" => {
            s.step = Step::Ready;
            s.network = vpn(true);
            s.account_ready = true;
        }
        _ => return None,
    }
    Some(s)
}

fn cable(s: &mut State, c: Cable) {
    s.step = Step::Cable;
    s.cable = c;
}

fn vpn(connected: bool) -> Network {
    let setting = |group: &str, name: &str, value: &str| Setting {
        group: group.into(),
        name: name.into(),
        value: value.into(),
    };
    let settings = vec![
        setting("Interface", "Private key", "SAMPLE-NOT-A-KEY"),
        setting("Interface", "Addresses", "192.0.2.10/32"),
        setting("Peer", "Public key", "SAMPLE-NOT-A-KEY"),
        setting("Peer", "Endpoint", "192.0.2.1:51820"),
        setting("Peer", "Allowed IPs", "192.0.2.0/24"),
    ];
    Network {
        vpn: true,
        connected,
        tunnel: "Sidewake".into(),
        qr: sample_qr(),
        settings,
        profile: "# Sample only\n[Interface]\nPrivateKey = SAMPLE-NOT-A-KEY\nAddress = 192.0.2.10/32\n\n[Peer]\nPublicKey = SAMPLE-NOT-A-KEY\nEndpoint = 192.0.2.1:51820\nAllowedIPs = 192.0.2.0/24\n".into(),
    }
}

/// A 45x45 pattern that looks like a QR code and says nothing.
fn sample_qr() -> Vec<Vec<bool>> {
    const N: usize = 45;
    let finder = |x: usize, y: usize| {
        let ring = x.abs_diff(3).max(y.abs_diff(3));
        ring != 2 && ring != 4
    };
    (0..N)
        .map(|y| {
            (0..N)
                .map(|x| match (x, y) {
                    (0..=7, 0..=7) => x < 7 && y < 7 && finder(x, y),
                    (37.., 0..=7) => x > 37 && y < 7 && finder(x - 38, y),
                    (0..=7, 37..) => x < 7 && y > 37 && finder(x, y - 38),
                    _ => (x * 7 + y * 13 + x * y) % 5 < 2,
                })
                .collect()
        })
        .collect()
}
