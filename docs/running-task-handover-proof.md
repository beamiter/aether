# Running native task handover

`scripts/test-running-task-handover.py` starts a task through Forge's actual GTK
composer and **Start Codex** control, then opens that same running task through
Aether's actual WebKit controls. Both GUI processes remain alive. Closing
Forge's Tasks panel releases its view; Aether explicitly opens the task again
and obtains a fresh control generation. Reopening Forge must refuse control.

The existing local Codex app-server fixture supplies a pending approval. Aether
explicitly declines it, sends one consented follow-up, and finishes the session.
The proof checks the original task, incarnation, runtime epoch, provider thread
and provider PID, one provider start, and one follow-up. It exercises the running
native task path on one local Workspace host.

## Inputs and execution

Use clean, frozen family checkouts and retained binaries. All paths are explicit;
the scripts do not build, update refs, or use the caller's display. A new private
Xvfb, JWM, bus, HOME, provider profile, repository and worktree are created. The
existing user systemd bus is used only for the fixture provider's supervised
scope. The provider is local and uses synthetic authentication; no paid model
requests are made.

The usual native fixture dependencies are required: Python 3.11+, Node.js,
Xvfb, JWM, GTK AT-SPI, WebKitWebDriver, xdotool, ImageMagick and strace. The source
root must contain `aether`, `forge`, `jterm_core` and `jcompanion` at the commits
declared by the candidate manifest.

```sh
python3 scripts/test-running-task-handover.py \
  --candidate "$CANDIDATE/candidate.json" \
  --artifacts "$ARTIFACTS/exact-gates.json" \
  --source-root "$CANDIDATE/source" \
  --shell "$FIXTURES/jsh" --shell-sha256 "$JSH_SHA256" \
  --wm "$FIXTURES/jwm" --wm-sha256 "$JWM_SHA256" \
  --output "$EVIDENCE/new-handover"

python3 scripts/validate-running-task-handover.py \
  --evidence "$EVIDENCE/new-handover" \
  --candidate "$CANDIDATE/candidate.json" \
  --artifacts "$ARTIFACTS/exact-gates.json"
```

The candidate manifest uses `repositories.<name>.commit` and
`repositories.<name>.locks.<relative-path>.sha256`. The artifact manifest uses
the family exact-gates format:

- `builds.forge` and `builds.aether`: `path`, `sha256`, `build_path`,
  `build_json`, `build_json_sha256`, and a production-build `receipt` whose
  `source_revision` and `core_revision` match the candidate.
- `services.jterm-sessiond` and `services.jcompaniond`: `path`, `sha256`,
  `build_path`, `build_json`, `build_sha256`, and `commit`.

The harness verifies these hashes, source commits, locks and actual Cargo
artifacts before opening a display. Both GUI artifacts must have
`eva-handoff-recovery`. `--systemd-runtime` can select the existing user service
bus directory; it defaults to `/run/user/<uid>`.

## Independent evidence

`report.json` contains observed process identities and native snapshots. Screenshots,
GTK action receipts, fixture provider logs and independent read-only Workspace
requests/replies are archived. `inputs/` retains the candidate, artifact metadata,
Cargo logs and the exact driver. Binaries remain at their supplied retained paths.

The driver never submits a mutable Workspace command. The existing read-only
observer permits only catalog and inspection requests. Mutations use native GTK
activation and WebDriver element input; JavaScript reads state or scrolls controls
into view and never invokes Tauri commands.

The independent validator reassembles successful Workspace socket syscalls,
including strace's unfinished/resumed calls. Socket inode pairs correlate every
request and reply with kernel `SO_PEERCRED`. It requires the real Forge Start,
acknowledged source detach, fresh Aether lease, both live-owner refusals, and the
single Aether follow-up. All mutable requests must originate from the two exact
GUI PIDs. Missing credentials, incomplete frames, duplicate JSON fields or foreign
mutations fail validation. The old-view check is Forge's actual reattach refusal;
the harness does not inject a stale control token.

Both commands return zero only on success. The driver writes failure diagnostics
and retires only its own private processes, including an identified fixture
provider if the test fails. `validation.json` is written only after independent
validation succeeds. A successful driver report alone does not replace that check.

## Forge to browser and back to desktop Aether

The browser handoff starts in the same Forge composer and waits for the
Provider's pending approval. Chrome first checks the existing controller
conflict. After Forge's process exits, Chrome pairs with the pinned runtime,
declines that approval and sends one follow-up after confirmation. Closing
the browser releases control before the native Aether receiver opens the
same task and displays the response.

Use the GUI candidate and artifact manifest for the frozen desktop binaries.
Pass the standalone Workspace host with browser native relay support and
the Aether checkout that serves the browser assets separately. The driver
records those inputs separately and starts the standalone host before Forge.
Google Chrome runs with a private headless profile.

```sh
python3 scripts/test-running-task-browser-handover.py \
  --candidate "$GUI_CANDIDATE/candidate.json" \
  --artifacts "$GUI_ARTIFACTS/exact-gates.json" \
  --source-root "$GUI_CANDIDATE/source" \
  --shell "$FIXTURES/jsh" --shell-sha256 "$JSH_SHA256" \
  --wm "$FIXTURES/jwm" --wm-sha256 "$JWM_SHA256" \
  --sessiond "$BROWSER_SESSIOND" --browser-root "$BROWSER_AETHER" \
  --output "$EVIDENCE/new-browser-handover"

python3 scripts/validate-browser-native-gui-handover.py \
  --evidence "$EVIDENCE/new-browser-handover/report.json" \
  --wire "$EVIDENCE/new-browser-handover/workspace-wire.strace" \
  --forge-sha256 "$FORGE_SHA256" --receiver-sha256 "$AETHER_SHA256" \
  --relay-sha256 "$BROWSER_SESSIOND_SHA256" \
  --output "$EVIDENCE/new-browser-handover/wire-validation.json"
```

The independent check binds Forge's launch, the browser relay's decline and
follow-up, and the desktop receiver's attachment to kernel peer PIDs. It
also checks the task and worktree identity, revision used for each browser
mutation, three fresh control generations, the original Provider thread and
one Provider launch.
