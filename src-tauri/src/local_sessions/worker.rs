//! One bounded worker for local PTY drainage and active frame publication.
use super::LocalSessions;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, TryLockError, Weak,
    },
    thread::{self, Thread},
    time::Duration,
};
use tauri_terminal_frame_bridge::live::LiveBridge;

pub(super) const TICK: Duration = Duration::from_millis(25);
const LOCK_RETRY: Duration = Duration::from_millis(1);

pub(super) struct LocalWorker(Thread);

impl LocalWorker {
    pub(super) fn start(owner: Weak<Mutex<LocalSessions>>) -> Result<Self, String> {
        let worker = thread::Builder::new()
            .name("aether-local-terminal".into())
            .spawn(move || loop {
                // Do not keep the app owner alive across a sleep, nor queue
                // for the lock behind a foreground IPC operation.
                let (wait, delivery) = {
                    let Some(owner) = owner.upgrade() else { break };
                    let result = match owner.try_lock() {
                        Ok(mut local) => local.pump(),
                        Err(TryLockError::WouldBlock) => (Some(LOCK_RETRY), None),
                        Err(TryLockError::Poisoned(_)) => break,
                    };
                    result
                };
                if let Some(delivery) = delivery {
                    delivery.send();
                }
                match wait {
                    // Continuous PTY wakes can skip a park. Give waiting IPC
                    // commands a chance to take the mutex between drain batches.
                    Some(delay) if delay.is_zero() => thread::sleep(LOCK_RETRY),
                    Some(delay) => thread::park_timeout(delay),
                    None => thread::park(),
                }
            })
            .map_err(|_| "local terminal worker unavailable".to_owned())?;
        Ok(Self(worker.thread().clone()))
    }

    pub(super) fn wake(&self) {
        self.0.unpark();
    }

    pub(super) fn thread(&self) -> Thread {
        self.0.clone()
    }

    pub(super) fn watch(&self, bridge: &LiveBridge) -> Result<Arc<AtomicBool>, String> {
        let thread = self.0.clone();
        let pending = Arc::new(AtomicBool::new(false));
        let mark = pending.clone();
        bridge.notify_on_output(move || {
            mark.store(true, Ordering::Relaxed);
            thread.unpark();
        })?;
        Ok(pending)
    }
}

impl Drop for LocalWorker {
    fn drop(&mut self) {
        // A parked thread must see its Weak owner disappear without waiting
        // for another IPC call or retaining any PTY lifecycle authority.
        self.wake();
    }
}
