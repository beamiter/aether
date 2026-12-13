#!/usr/bin/env python3
"""Exercise reviewed plan drafting through real Aether WebKit and a private coordinator."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
from types import SimpleNamespace

from eva_fixture import prepare_eva_fixture


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('binary', 'daemon', 'jsh', 'core-source', 'coordinator-source', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--wm', type=Path, required=True,
        help='JWM X11 compositor with native presentation feedback')
    args = parser.parse_args()
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(args.coordinator_source / 'tests'))
    from cognition_contracts import decision, envelope
    from native_windows import NativeSession
    from native_eva_attention import workspace_call
    sys.path.insert(0, str(args.core_source / 'tests/terminal-family/eva-draft/creation'))
    from aether_ui import AetherCreationUI, configure_session
    import runpy
    support = runpy.run_path(str(args.core_source / 'tests/terminal-family/eva-draft/native.py'))
    wait_for = support['wait_for']

    session = support['private_session_type'](NativeSession, __import__('native_windows').edit_setting)(SimpleNamespace(host=[('aether', args.binary)], daemon=args.daemon,
        wm=args.wm, shell=args.jsh, renderer='cairo', compositor='xrender', screen='1600x1200',
        frame_sync=True, task_canvas=False, performance_run=True,
        aether_fixtures=Path(__file__).with_name('test-two-local-webkit.py')))
    report = dict(passed=False, scope=__doc__, binaries=session.binary_hashes)
    try:
        configure_session(session, 'aether')
        tasks = [dict(id='inspect', role='research', description='Inspect the scoped build evidence', dependencies=[]),
                 dict(id='verify', role='testing', description='Verify the reviewed change', dependencies=['inspect'])]
        response = json.dumps(dict(tasks=tasks), separators=(',', ':'))
        profile = session.root / 'profile'
        profile.mkdir(mode=0o700)
        config = profile / 'provider.json'
        config.write_text(json.dumps(dict(enabled=True, provider='openai_responses',
            endpoint='https://api.openai.com/v1/responses', model='gpt-6.1-sol', structured_outputs=True,
            max_output_tokens=1024, timeout_ms=5000, max_requests_per_session=2,
            decision='v2', reasoning_effort='low', daily_budget_usd=.10)))
        config.chmod(0o600)
        (profile / 'provider-fixture-responses.json').write_text(json.dumps([dict(status=200,
            delay_ms=0, body=envelope(decision(mode='reply', utterance=response, gesture=None,
                attention_ref=None, evidence_refs=[], proposal=None, explanation='Draft for explicit review.')))]))
        session.env.update(EVA_COMPANION_FIXTURE_TRANSPORT='1', GTK_IM_MODULE='simple')
        session.env['EVA_COMPANION_DESKTOP_EXE'] = str(session.binaries['jwm'])
        request_log = profile / 'provider-fixture-requests.jsonl'
        session.start_display()
        report['display'] = support['wm_environment_receipt'](session, args.output)
        session.daemon = session.launch('daemon', [str(session.binaries['jcompaniond']), str(profile)])
        wait_for('coordinator socket', (session.root / 'eva.sock').is_socket)
        prepare_eva_fixture(session, wait_for)
        session.launch_host(0, instance='original')
        ui = AetherCreationUI(session, 'aether', instance='original')
        driver = session.aether_driver
        def text(selector):
            return driver.execute('return document.querySelector(arguments[0]).textContent', [selector])
        def section(selector):
            if not driver.execute('return document.querySelector(arguments[0]).open', [selector]):
                driver.click(selector + ' > summary')
        def requests():
            return [json.loads(line) for line in request_log.read_text().splitlines()] if request_log.exists() else []
        def form():
            return driver.execute("""return Array.from(document.querySelectorAll('#eva-plan-draft fieldset'), row => ({
              id:row.querySelector('[name=plan-task-id]').value,
              role:row.querySelector('[name=plan-task-role]').value,
              description:row.querySelector('[name=plan-task-goal]').value,
              dependencies:row.querySelector('[name=plan-task-dependencies]').value.split(',').map(s=>s.trim()).filter(Boolean)
            }))""")
        repository = session.root / 'plan-repository'
        repository.mkdir(mode=0o700)
        session.command('git', 'init', '--quiet', str(repository))
        session.command('git', '-C', str(repository), '-c', 'user.name=Fixture', '-c',
            'user.email=fixture@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'fixture')
        section('#agent-workspace'); section('#workspace-native')
        wait_for('native composer', lambda: not driver.execute("return document.querySelector('#native-repository').disabled"))
        driver.type('#native-repository', str(repository)); driver.type('#native-title', 'Plan draft source')
        driver.type('#native-goal', 'Provide a saved local Mission source')
        driver.click('#native-save-draft')
        wait_for('saved source task', lambda: 'Task draft saved' in text('#native-status'))
        section('#workspace-mission')
        wait_for('Mission creation enabled', lambda: not driver.execute("return document.querySelector('#mission-new').disabled"))
        driver.execute("document.querySelector('#mission-title').scrollIntoView({block:'center'})")
        driver.type('#mission-title', 'Plan drafting GUI fixture')
        driver.type('#mission-goal', 'Review the dependency graph before saving it')
        driver.type('#mission-repository', 'fixture/plan-draft')
        driver.click('#mission-new')
        wait_for('saved Mission', lambda: text('#mission-selected-title') == 'Plan drafting GUI fixture')
        state = session.root / 'workspace-state'
        mission_id = driver.execute("return document.querySelector('#mission-select').value")
        mission = workspace_call(state, {'ReadMission': {'id': mission_id}})['Mission']['mission']
        before_native = workspace_call(state, {'InspectNative': {'id': mission['repositories'][0]['tasks'][0]['conversation']}})['Native']['snapshot']
        ui.open_work_card(); section('#eva-details')
        driver.click('#eva-project-list')
        wait_for('project choice', lambda: driver.execute("return document.querySelector('#eva-project-choices').options.length === 2"))
        driver.type('#eva-project-choices', '\ue010'); driver.click('#eva-project-bind')
        wait_for('Mission bound to Eva', lambda: 'Project · Plan drafting GUI fixture' in text('#eva-sources'))
        section('#eva-plans')
        wait_for('plan catalog refresh', lambda: not driver.execute("return document.querySelector('#eva-plans-refresh').disabled"))
        driver.click('#eva-plans-refresh')
        wait_for('empty coordinator catalog', lambda: 'No saved plans' in text('#eva-plans-status'))
        assert driver.execute("return document.querySelector('#eva-plans-list').options.length") == 0
        section('#eva-plan-author')
        driver.type('#eva-plan-draft [name=plan-task-id]', 'manual')
        driver.type('#eva-plan-draft [name=plan-task-goal]', 'Keep this unsaved manual task')
        manual = form()
        plans = profile / 'plans.json'
        operations = profile / 'operations.json'
        before_plans = plans.read_bytes() if plans.exists() else None
        before_operations = operations.read_bytes() if operations.exists() else None
        assert requests() == []
        driver.type('#eva-plan-eva-goal', 'Inspect and verify this scoped feature')
        driver.click('#eva-plan-eva-request')
        wait_for('one drafting request', lambda: len(requests()) == 1)
        wait_for('typed draft preview', lambda: 'Dependency draft ready for review.' in text('#eva-plan-eva-status'))
        preview = text('#eva-plan-eva-preview')
        assert all(value in preview for value in ('inspect', 'verify', 'Depends on inspect'))
        assert form() == manual, 'A model reply changed unsaved task rows before Load'
        assert (plans.read_bytes() if plans.exists() else None) == before_plans
        assert (operations.read_bytes() if operations.exists() else None) == before_operations
        assert driver.execute("return document.querySelector('#eva-plans-list').options.length") == 0
        session.command('import', '-window', 'root', str(args.output / 'before-load.png'))
        driver.click('#eva-plan-eva-load')
        wait_for('draft rows loaded', lambda: len(form()) == 3)
        loaded = form()
        assert loaded[0] == manual[0] and loaded[1:] == tasks
        assert len(requests()) == 1
        assert (plans.read_bytes() if plans.exists() else None) == before_plans
        assert (operations.read_bytes() if operations.exists() else None) == before_operations
        driver.click('#eva-plan-save')
        wait_for('plan save confirmed', lambda: 'Plan saved' in text('#eva-plans-status'))
        wait_for('one saved coordinator catalog row', lambda: driver.execute("return document.querySelector('#eva-plans-list').options.length === 1"))
        assert len(requests()) == 1
        assert (operations.read_bytes() if operations.exists() else None) == before_operations
        after_native = workspace_call(state, {'InspectNative': {'id': before_native['id']}})['Native']['snapshot']
        assert after_native['task']['status'] == before_native['task']['status'] == 'created'
        assert after_native['task']['id'] == before_native['task']['id']
        session.command('import', '-window', 'root', str(args.output / 'after-save.png'))
        report.update(passed=True, provider='simulated-offline', provider_requests=1,
            plans_before_save=0, plans_after_save=1, manual_rows_preserved=True,
            explicit_load=True, explicit_save=True, operations_unchanged=True,
            source_task_status='created', loaded_tasks=loaded, preview_sha256=hashlib.sha256(preview.encode()).hexdigest(),
            mission_id=mission_id, mission_revision=mission['revision'])
    except Exception as error:
        report['error'] = repr(error)
        if session.aether_driver:
            try:
                report['diagnostic'] = session.aether_driver.execute("""return Object.fromEntries(
                  ['eva-status','eva-sources','eva-plans-status','eva-plan-eva-status','eva-plan-author-status'].map(id => [id,document.getElementById(id)?.textContent]));""")
            except Exception:
                pass
        raise
    finally:
        if 'ui' in locals():
            shutil.copytree(ui.directory, args.output / 'native-ui')
        session.close()
        (args.output / 'report.json').write_text(json.dumps(report, indent=2) + '\n')

if __name__ == '__main__':
    main()
