use super::*;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

const CODE: &str = r#"{"url":"https://apps.example.com","sessionId":"01234567-89ab-cdef-0123-456789abcdef","token":"0123456789abcdef0123456789abcdef0123456789abcdef"}"#;

#[derive(Default)]
struct World {
    follow: Follow,
    follow_error: Option<fn() -> PortalError>,
    upload_errors: VecDeque<PortalError>,
    uploaded: Vec<Vec<u8>>,
    checks: u32,
    follows: u32,
    seen: Option<Seen>,
    pair_fails: bool,
    pairs: u32,
}

#[derive(Clone, Default)]
struct Fake(Rc<RefCell<World>>);

impl Portal for Fake {
    fn follow(&self, _: &Session) -> Result<Follow, PortalError> {
        let mut w = self.0.borrow_mut();
        w.follows += 1;
        match w.follow_error {
            Some(error) => Err(error()),
            None => Ok(w.follow.clone()),
        }
    }
    fn upload(&self, _: &Session, pairing: &[u8]) -> Result<(), PortalError> {
        let mut w = self.0.borrow_mut();
        if let Some(e) = w.upload_errors.pop_front() {
            return Err(e);
        }
        w.uploaded.push(pairing.to_vec());
        w.follow.paired = true;
        Ok(())
    }
    fn check(&self, _: &Session) -> Result<(), PortalError> {
        let mut w = self.0.borrow_mut();
        w.checks += 1;
        w.follow.check.status = "running".into();
        Ok(())
    }
}

impl Cable for Fake {
    fn look(&mut self) -> Seen {
        self.0.borrow().seen.clone().unwrap_or(Seen::NoPhone)
    }
    fn pair(&mut self) -> Result<Vec<u8>, PairError> {
        let mut w = self.0.borrow_mut();
        w.pairs += 1;
        if w.pair_fails {
            Err(PairError::Failed)
        } else {
            Ok(b"sample".to_vec())
        }
    }
    fn reset(&mut self) {}
}

type Published = Rc<RefCell<Vec<State>>>;

type OnChange = Box<dyn FnMut(&State)>;

struct Test {
    flow: Flow<Fake, Fake, OnChange>,
    world: Fake,
    published: Published,
    now: Instant,
}

impl Test {
    fn new() -> Self {
        let world = Fake::default();
        {
            let mut w = world.0.borrow_mut();
            w.follow.device = "Sample iPhone".into();
            w.follow.network.mode = "vpn".into();
            w.follow.network.qr = Some(vec!["10".into(), "01".into()]);
            w.follow.setup_path = "/devices/1".into();
        }
        let published = Published::default();
        let log = published.clone();
        let publish: Box<dyn FnMut(&State)> =
            Box::new(move |s: &State| log.borrow_mut().push(s.clone()));
        Test {
            flow: Flow::new(world.clone(), world.clone(), publish),
            world,
            published,
            now: Instant::now(),
        }
    }

    fn started() -> Self {
        let mut t = Self::new();
        t.act(Action::UseCode(CODE.into()));
        t.tick();
        t
    }

    fn act(&mut self, action: Action) {
        self.flow.act(action, self.now);
    }

    /// Lets two seconds pass, long enough for every timer but the slow one.
    fn tick(&mut self) {
        self.flow.tick(self.now);
        self.now += Duration::from_secs(2);
    }

    fn world(&self) -> std::cell::RefMut<'_, World> {
        self.world.0.borrow_mut()
    }

    fn state(&self) -> State {
        let last = self.published.borrow().last().cloned().unwrap_or_default();
        assert_eq!(last, self.flow.state, "every change is published");
        last
    }
}

#[test]
fn goes_from_code_to_ready() {
    let mut t = Test::started();
    let s = t.state();
    assert_eq!((s.step, s.cable), (Step::Cable, state::Cable::NoPhone));
    assert_eq!(s.host, "apps.example.com");
    assert_eq!(s.setup_url, "https://apps.example.com/devices/1");
    assert_eq!(s.network.qr, vec![vec![true, false], vec![false, true]]);

    t.world().seen = Some(Seen::Locked);
    t.tick();
    assert_eq!(t.state().cable, state::Cable::Locked);

    t.world().seen = Some(Seen::Ready);
    t.tick();
    assert_eq!(t.state().step, Step::Network);
    assert_eq!(t.world().uploaded, vec![b"sample".to_vec()]);
    let cables: Vec<_> = t
        .published
        .borrow()
        .iter()
        .map(|s| s.cable.clone())
        .collect();
    assert!(cables.contains(&state::Cable::Pairing) && cables.contains(&state::Cable::Sending));

    t.world().follow.network.connected = true;
    t.tick();
    let s = t.state();
    assert_eq!((s.step, s.checking), (Step::Check, true));
    assert_eq!(t.world().checks, 1);

    t.world().follow.check.status = "done".into();
    t.tick();
    let s = t.state();
    assert_eq!((s.step, s.checking), (Step::Ready, false));

    // A lost connection shows, without leaving Ready, and the portal is asked less often.
    t.world().follow.network.connected = false;
    let before = t.world().follows;
    for _ in 0..10 {
        t.tick();
    }
    let s = t.state();
    assert_eq!((s.step, s.network.connected), (Step::Ready, false));
    assert!(t.world().follows - before <= 3);

    t.world().follow_error = Some(|| PortalError::Ended);
    for _ in 0..10 {
        t.tick();
    }
    assert_eq!(t.state().step, Step::Ready);
}

#[test]
fn reports_only_real_changes() {
    let mut t = Test::started();
    t.tick();
    let count = t.published.borrow().len();
    for _ in 0..5 {
        t.tick();
    }
    assert_eq!(t.published.borrow().len(), count);
}

#[test]
fn skips_the_cable_when_already_paired() {
    let mut t = Test::new();
    t.world().follow.paired = true;
    t.act(Action::UseCode(CODE.into()));
    t.tick();
    assert_eq!(t.state().step, Step::Network);
    assert_eq!(t.world().pairs, 0);
}

#[test]
fn a_failed_check_waits_for_retry() {
    let mut t = Test::new();
    t.world().follow.paired = true;
    t.world().follow.network.connected = true;
    t.act(Action::UseCode(CODE.into()));
    t.tick();
    assert_eq!(t.state().step, Step::Check);
    {
        let mut w = t.world();
        w.follow.check.status = "failed".into();
        w.follow.check.message = "Sample iPhone did not answer. Unlock it.".into();
    }
    t.tick();
    t.tick();
    let s = t.state();
    assert_eq!(
        s.problem.as_deref(),
        Some("Sample iPhone did not answer. Unlock it.")
    );
    assert!(!s.checking);
    assert_eq!(t.world().checks, 1);

    t.act(Action::Retry);
    t.tick();
    assert_eq!(t.world().checks, 2);
    assert!(t.state().checking && t.state().problem.is_none());
}

#[test]
fn keeps_the_pairing_while_the_portal_is_away() {
    let mut t = Test::started();
    t.world().upload_errors.push_back(PortalError::Offline);
    t.world().seen = Some(Seen::Ready);
    t.tick();
    let s = t.state();
    assert!(s.offline && s.problem.is_none());
    assert_eq!((s.step, s.cable), (Step::Cable, state::Cable::Sending));

    t.world().seen = None;
    t.tick();
    assert_eq!(t.state().step, Step::Network);
    assert!(!t.state().offline);
    let w = t.world();
    assert_eq!((w.pairs, w.uploaded.len()), (1, 1));
}

#[test]
fn holds_after_a_failure() {
    let mut t = Test::started();
    t.world().pair_fails = true;
    t.world().seen = Some(Seen::Ready);
    for _ in 0..4 {
        t.tick();
    }
    assert_eq!(t.world().pairs, 1);
    assert!(t.state().problem.unwrap().contains("Sample iPhone"));

    t.world().pair_fails = false;
    t.world()
        .upload_errors
        .push_back(PortalError::Refused(Some("That file is not right.".into())));
    t.act(Action::Retry);
    t.tick();
    t.tick();
    assert_eq!(
        t.state().problem.as_deref(),
        Some("That file is not right.")
    );

    t.act(Action::Retry);
    t.tick();
    assert_eq!(t.state().step, Step::Network);
}

#[test]
fn an_ended_session_goes_back_to_the_code() {
    for error in [|| PortalError::Ended, || PortalError::Token] {
        let mut t = Test::started();
        t.world().follow_error = Some(error);
        t.tick();
        let s = t.state();
        assert_eq!(s.step, Step::Code);
        assert!(s.problem.unwrap().contains("new code"));
        assert!(s.device.is_empty() && s.setup_url.is_empty());
        assert!(t.flow.session.is_none());
    }
}

#[test]
fn offline_is_retried_and_cleared() {
    let mut t = Test::new();
    t.world().follow_error = Some(|| PortalError::Offline);
    t.act(Action::UseCode(CODE.into()));
    t.tick();
    t.tick();
    assert!(t.state().offline);
    assert_eq!(t.state().step, Step::Code);
    t.world().follow_error = None;
    t.tick();
    assert!(!t.state().offline);
    assert_eq!(t.state().step, Step::Cable);
}

#[test]
fn wrong_code_and_start_over() {
    let mut t = Test::new();
    t.act(Action::UseCode("nonsense".into()));
    t.tick();
    assert!(t.state().problem.is_some());
    assert_eq!(t.world().follows, 0);
    t.act(Action::UseCode(CODE.into()));
    t.tick();
    t.act(Action::StartOver);
    t.tick();
    assert_eq!(t.state(), State::default());
    assert!(t.flow.session.is_none());
}

#[test]
fn ignores_a_setup_path_that_leaves_the_portal() {
    for path in [
        "//evil.example.com",
        "https://evil.example.com",
        "/\\evil",
        "",
    ] {
        let mut t = Test::new();
        t.world().follow.setup_path = path.into();
        t.act(Action::UseCode(CODE.into()));
        t.tick();
        assert_eq!(t.state().setup_url, "", "{path}");
    }
}

#[test]
fn says_what_to_do_when_the_phone_refuses() {
    let mut t = Test::started();
    t.world().seen = Some(Seen::Denied);
    t.tick();
    assert!(t.state().problem.unwrap().contains("tap Trust"));
    t.world().seen = Some(Seen::NoPhone);
    t.tick();
    assert_eq!(t.state().problem, None);
}
