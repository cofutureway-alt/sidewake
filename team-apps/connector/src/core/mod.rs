//! Runs the setup: `Core` owns one background thread, `flow` decides what happens.

mod cable;
mod code;
mod flow;
mod portal;
mod preview;

use crate::state::{Action, State};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct Core {
    state: Arc<Mutex<State>>,
    actions: Option<Sender<Action>>,
}

impl Core {
    /// Starts the background work. `changed` is called from another thread after every change.
    pub fn start(changed: impl Fn() + Send + Sync + 'static) -> Self {
        let sample = std::env::var("SIDEWAKE_PREVIEW")
            .ok()
            .filter(|_| cfg!(debug_assertions))
            .and_then(|name| preview::state(&name));
        if let Some(sample) = sample {
            return Core {
                state: Arc::new(Mutex::new(sample)),
                actions: None,
            };
        }
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        let (actions, inbox) = mpsc::channel();
        std::thread::spawn(move || {
            let publish = move |state: &State| {
                *shared.lock().unwrap_or_else(|e| e.into_inner()) = state.clone();
                changed();
            };
            let mut flow = flow::Flow::new(portal::WinHttpPortal, cable::UsbCable::new(), publish);
            loop {
                match inbox.recv_timeout(Duration::from_millis(200)) {
                    Ok(action) => flow.act(action, Instant::now()),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                flow.tick(Instant::now());
            }
        });
        Core {
            state,
            actions: Some(actions),
        }
    }

    pub fn state(&self) -> State {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn send(&self, action: Action) {
        if let Some(actions) = &self.actions {
            let _ = actions.send(action);
        }
    }
}
