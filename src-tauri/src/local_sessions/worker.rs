//! One bounded worker for local PTY drainage and active frame publication.
use super::LocalSessions;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex, TryLockError, Weak,
    },
    thread::{self, Thread},
    time::Duration,
};
use tauri_terminal_frame_bridge::live::LiveBridge;

pub(super) const TICK: Duration = Duration::from_millis(25);
const LOCK_RETRY_FAST: Duration = Duration::from_micros(150);
const CONTENTION_YIELDS: u8 = 4;

static IPC_WAITERS: AtomicUsize = AtomicUsize::new(0);

/// Tracks foreground IPC threads currently waiting on the `LocalSessions` mutex
/// so the worker steps aside when contended and drains without sleeping otherwise.
pub(super) struct IpcWaiterGuard;

impl IpcWaiterGuard {
    pub(super) fn enter() -> Self {
        IPC_WAITERS.fetch_add(1, Ordering::Relaxed);
        Self
    }
}

impl Drop for IpcWaiterGuard {
    fn drop(&mut self) {
        IPC_WAITERS.fetch_sub(1, Ordering::Relaxed);
    }
}

// Give an already waiting key or ACK one turn before *each* lock attempt.
// A pending PTY wake can return immediately from park_timeout. Sleep once,
// without retaining the owner, then try even if more IPC calls have arrived.
fn phase_owner<T>(
    owner: &Weak<T>,
    waiters: &AtomicUsize,
    pause: impl FnOnce(Duration),
) -> Option<Arc<T>> {
    if waiters.load(Ordering::Relaxed) != 0 {
        pause(LOCK_RETRY_FAST);
    }
    owner.upgrade()
}

pub(super) struct LocalWorker(Thread);

impl LocalWorker {
    pub(super) fn start(owner: Weak<Mutex<LocalSessions>>) -> Result<Self, String> {
        let worker = thread::Builder::new()
            .name("aether-local-terminal".into())
            .spawn(move || {
                let mut contended: u8 = 0;
                let next_phase = || phase_owner(&owner, &IPC_WAITERS, thread::sleep);
                loop {
                    // Do not keep the app owner alive across a sleep, nor queue
                    // for the lock behind a foreground IPC operation.
                    // Phase 1: keep lock hold minimal and deliver frames before
                    // background journaling/notifications/history bookkeeping.
                    let (mut wait, delivery, ran_delivery) = {
                        let Some(owner) = next_phase() else { break };
                        let result = match owner.try_lock() {
                            Ok(mut local) => {
                                contended = 0;
                                let (wait, delivery) = local.pump_delivery();
                                (wait, delivery, true)
                            }
                            Err(TryLockError::WouldBlock) => {
                                if contended < CONTENTION_YIELDS {
                                    contended += 1;
                                    thread::yield_now();
                                    continue;
                                }
                                contended = 0;
                                (Some(LOCK_RETRY_FAST), None, false)
                            }
                            Err(TryLockError::Poisoned(_)) => break,
                        };
                        result
                    };
                    if let Some(delivery) = delivery {
                        delivery.send();
                    }
                    // Phase 2: run bookkeeping off the critical delivery path
                    // without blocking foreground IPC callers waiting on the mutex.
                    if ran_delivery {
                        let Some(owner) = next_phase() else { break };
                        let bookkeeping_wait = match owner.try_lock() {
                            Ok(mut local) => local.pump_bookkeeping(),
                            Err(TryLockError::WouldBlock) => Some(TICK),
                            Err(TryLockError::Poisoned(_)) => break,
                        };
                        wait = wait.into_iter().chain(bookkeeping_wait).min();
                    }
                    match wait {
                        Some(delay) if delay.is_zero() => {}
                        Some(delay) => thread::park_timeout(delay),
                        None => thread::park(),
                    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreground_can_enter_between_worker_phases_without_starving_the_worker() {
        let local = Arc::new(Mutex::new(Vec::new()));
        let owner = Arc::downgrade(&local);
        let waiters = AtomicUsize::new(0);
        let delivery = phase_owner(&owner, &waiters, |_| panic!("idle worker paused")).unwrap();
        delivery.try_lock().unwrap().push("frame");
        drop(delivery);

        waiters.store(2, Ordering::Relaxed);
        let bookkeeping = phase_owner(&owner, &waiters, |delay| {
            assert_eq!(delay, LOCK_RETRY_FAST);
            local.try_lock().unwrap().push("key");
            // Another waiter remains. The worker still gets a lock attempt.
            waiters.fetch_sub(1, Ordering::Relaxed);
        })
        .unwrap();
        bookkeeping.try_lock().unwrap().push("bookkeeping");
        assert_eq!(*local.lock().unwrap(), ["frame", "key", "bookkeeping"]);
    }

    #[test]
    fn shutdown_during_foreground_handoff_does_not_keep_the_registry_alive() {
        let local = Arc::new(Mutex::new(()));
        let owner = Arc::downgrade(&local);
        let waiters = AtomicUsize::new(1);
        assert!(phase_owner(&owner, &waiters, |_| drop(local)).is_none());
    }
}
