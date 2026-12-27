//! Process-local budget for tests that exercise real PTY children.
use super::{LocalSessions, MAX_LOCAL_SHELLS};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

// Each real desktop can retain eight PTYs. They all share the runtime's
// 32-slot reaper in this test process. Budget per desktop rather than per
// pane so tests can always open a second tab without a circular wait.
#[must_use]
pub(crate) struct PtyFixture;
const FIXTURE_LIMIT: usize = 32 / MAX_LOCAL_SHELLS;
static DESKTOPS: Mutex<usize> = Mutex::new(0);
static AVAILABLE: Condvar = Condvar::new();
pub(crate) fn desktop() -> (PtyFixture, Arc<Mutex<LocalSessions>>) {
    (reserve(), Arc::new(Mutex::new(LocalSessions::default())))
}

// Take the permit on the test thread before starting any worker. A mock
// Tauri app may retain its managed state after the test has finished.
pub(crate) fn reserve() -> PtyFixture {
    let active = DESKTOPS.lock().unwrap();
    let (mut active, _) = AVAILABLE
        .wait_timeout_while(active, Duration::from_secs(30), |count| {
            *count >= FIXTURE_LIMIT
        })
        .unwrap();
    if *active >= FIXTURE_LIMIT {
        drop(active);
        panic!("PTY fixture budget timed out");
    }
    *active += 1;
    PtyFixture
}
impl Drop for PtyFixture {
    fn drop(&mut self) {
        *DESKTOPS.lock().unwrap() -= 1;
        AVAILABLE.notify_one();
    }
}
