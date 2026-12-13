"""Opt-in native proof for a saved Eva task's explicit launch and verification."""
import contextlib
import json
import os
from pathlib import Path
import shlex
import signal
import tempfile


def prepare(root, env, launch, workspace_host, fixtures, cleanup, spawn):
    runtime = Path('/run/user') / str(os.getuid())
    bus = runtime / 'bus'
    if not bus.is_socket():
        raise RuntimeError('The native task fixture needs a real user systemd bus')
    state = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix='aether-eva-task-')))
    env['JTERM_WORKSPACE_STATE_DIR'] = str(state)
    repository, baseline = fixtures['prepare_native_task'](root, env, launch)
    host = spawn('native-task-host', workspace_host, '--jterm-session-host', environment={
        **env, 'XDG_RUNTIME_DIR': str(runtime), 'DBUS_SESSION_BUS_ADDRESS': f'unix:path={bus}',
    })
    socket = state / 'run' / 'host.sock'

    def command(kind, values):
        return fixtures['workspace_command'](socket, kind, values)

    def ready():
        if host.poll() is not None:
            raise RuntimeError('The private native Workspace host exited')
        return socket.is_socket() and 'Ok' in command('NativeCatalog', {'after': None, 'limit': 1})

    starts = root / 'native-provider-starts'

    def stop_fixture_provider():
        if not starts.is_file():
            return
        executable = os.fsencode(launch / 'native-codex-fixture.py')
        for line in starts.read_text().splitlines():
            with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                pid = json.loads(line)['pid']
                descriptor = os.pidfd_open(pid)
                try:
                    if executable in Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0'):
                        signal.pidfd_send_signal(descriptor, signal.SIGTERM)
                finally:
                    os.close(descriptor)

    cleanup.callback(stop_fixture_provider)
    fixtures['wait_for'](ready, 'The private native Workspace host did not bind')
    counter = root / 'native-verification-count'
    recipe = (
        f"printf 'run\\n' >> {shlex.quote(str(counter))} && "
        "grep -q 'edited inside the native fixture worktree' tracked.txt && "
        "printf 'AETHER_EVA_VERIFICATION_PASSED\\n'"
    )
    return repository, baseline, command, recipe


def exercise(driver, wait_for, root, profile, saved_record, fixture, restart_gui=None):
    repository, baseline, command, recipe = fixture
    starts = root / 'native-provider-starts'
    verification_count = root / 'native-verification-count'
    operation = saved_record['op']['operation_id']
    bound = saved_record['binding']

    def catalog():
        return command('NativeCatalog', {'after': None, 'limit': 16})['Ok']['NativeCatalog']['entries']

    def read_operation():
        ledger = json.loads((profile / 'operations.json').read_text())
        record, = (record for record in ledger['records'] if record['op']['operation_id'] == operation)
        assert record['binding']['created'] == bound['created']
        assert record['binding']['host_id'] == bound['host_id']
        return record['op']

    def enabled(selector):
        return driver.execute('return !document.querySelector(arguments[0]).disabled;', [selector])

    def text(selector):
        return driver.execute('return document.querySelector(arguments[0]).textContent;', [selector])

    initial_catalog = catalog()
    entry, = [entry for entry in initial_catalog if entry['task_id'] == bound['created']]
    task = entry['id']

    def snapshot():
        return command('InspectNative', {'id': task})['Ok']['Native']['snapshot']

    before = snapshot()
    origin = before['task']['eva_handoff']
    assert origin['operation_id'] == operation and origin['origin_host_id'] == bound['host_id']
    assert before['task']['id'] == bound['created'] and before['task']['base_commit'] == baseline
    assert before['saved_draft'] and not before['live'] and not before['preparing']
    assert not starts.exists() and not verification_count.exists()
    assert read_operation()['receipt'] is None

    restarted = {}
    if restart_gui is not None:
        restarted = restart_gui()
        wait_for(lambda: driver.execute("return !document.querySelector('#workspace-native').hidden"),
                 'The reopened native window did not expose saved tasks')
        for panel in ('#agent-workspace', '#workspace-native'):
            if not driver.execute('return document.querySelector(arguments[0]).open;', [panel]):
                driver.click(panel + ' > summary')
        driver.click('#native-refresh')
        wait_for(lambda: enabled('#native-open'), 'The reopened GUI did not discover the saved draft')
        assert driver.execute("return document.querySelector('#native-select').value") == task
        driver.click('#native-open')
        wait_for(lambda: text('#native-status').startswith('Task draft saved'),
                 'The new GUI did not open the exact saved draft')
        reopened = snapshot()
        assert reopened['id'] == before['id'] and reopened['incarnation'] == before['incarnation']
        assert reopened['task']['eva_handoff'] == origin and reopened['saved_draft']
        assert not reopened['ownership_locked'] and not starts.exists()
        assert read_operation()['receipt'] is None
        restarted['saved_draft_reopened_by_new_gui'] = True

    if driver.execute("return document.querySelector('#terminal-tools').dataset.center === 'workspace-native'"):
        driver.click('#center-all')
    driver.click('#workspace-queue > summary')
    wait_for(lambda: enabled('#queue-save'), 'The queue did not open for the bound draft')
    driver.click('#queue-save')
    wait_for(lambda: enabled('#queue-confirm'), 'The exact queued draft was not ready')
    assert not enabled('#queue-launch') and not starts.exists()
    driver.click('#queue-confirm')
    wait_for(lambda: enabled('#queue-launch'), 'The queue did not register explicit launch consent')
    driver.click('#queue-launch')
    wait_for(lambda: 'printf fixture-only' in text('#native-approvals'),
             'The local provider did not return its fixture approval', timeout=20)
    active = snapshot()
    assert active['id'] == before['id'] and active['incarnation'] == before['incarnation']
    assert active['task']['eva_handoff'] == origin and active['live'] and not active['saved_draft']
    worktree = Path(active['task']['worktree_path'])
    launch_receipt, = map(json.loads, starts.read_text().splitlines())
    assert Path(launch_receipt['cwd']) == worktree and '-codex-' in launch_receipt['cgroup']
    assert not verification_count.exists() and read_operation()['receipt'] is None

    driver.click('#native-approvals button')
    wait_for(lambda: enabled('#native-finish') and 'Decline observed' in text('#native-output'),
             'The native provider did not get the explicit decline')
    driver.click('#native-finish')
    wait_for(lambda: enabled('#native-inspect') and enabled('#native-verify'),
             'Explicit Finish did not release the task for verification')
    assert text('#native-verification-command') == recipe and not verification_count.exists()
    driver.click('#native-verify')
    wait_for(lambda: text('#native-verification-status') == 'Passed'
             and 'AETHER_EVA_VERIFICATION_PASSED' in text('#native-verification-output'),
             'The owned local verification PTY did not pass')
    assert verification_count.read_text().splitlines() == ['run']
    assert read_operation()['receipt'] is None, 'Verification alone cannot complete the original operation'
    driver.click('#native-inspect')
    wait_for(lambda: enabled('#native-accept-verified'), 'Current verification was not eligible for acceptance')
    driver.click('#native-accept-verified')
    wait_for(lambda: text('#native-lifecycle') == 'Completed', 'The verified task was not accepted')

    def completed():
        report = read_operation()
        return report if report['state'] == 'succeeded' and report['receipt'] else None

    op = wait_for(completed, 'The original operation did not receive the verified native task result')
    assert op['receipt'] == {'executor': bound['host_id'], 'reference': bound['created'], 'verified': True}
    after = snapshot()
    verification = after['validation']
    check = verification['evidence']
    assert after['incarnation'] == before['incarnation'] and after['task']['eva_handoff'] == origin
    assert check['cwd'] == str(worktree) and check['shell'] == '/bin/sh' and check['command'] == recipe
    assert check['unchanged_after_run'] and (repository / 'tracked.txt').read_text() == 'original native fixture baseline\n'
    assert len(catalog()) == len(initial_catalog) and len(starts.read_text().splitlines()) == 1
    return {**restarted, 'native_task_draft_bound': True, 'explicit_launch_verified': True,
            'explicit_verification_and_acceptance': True, 'original_operation_verified': True,
            'task_started': True, 'operation_id': operation, 'task_id': bound['created'],
            'task_incarnation': after['incarnation'], 'verification_run_id': verification['run_id'],
            'receipt': op['receipt']}
