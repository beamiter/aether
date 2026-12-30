"""Control one JWM option at a time on separate, private X11 displays."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

VARIANTS = (('off', 'off'), ('on', 'off'), ('on', 'on'))
HARNESS = Path(__file__).with_name('test-x11-terminal-stage-timing.py').resolve()


def frame_advertisement(properties):
    """Only a complete root advertisement, or its explicit absence, is usable."""
    supported = re.search(r'^_NET_SUPPORTED\(ATOM\)\s*=\s*(.+)$', properties, re.M)
    if not supported:
        return None
    atoms = {name.strip() for name in supported[1].split(',')}
    pair = atoms.intersection({'_NET_WM_FRAME_DRAWN', '_NET_WM_FRAME_TIMINGS'})
    marker = re.search(r'^_JWM_FRAME_SYNC_OWNER\(WINDOW\): window id # (0x[\da-fA-F]+)$',
                       properties, re.M)
    if len(pair) == 2 and marker and int(marker[1], 16):
        return True
    if not pair and re.search(r'^_JWM_FRAME_SYNC_OWNER:\s+(not found|no such atom on any window)\.$',
                              properties, re.M):
        return False
    return None


def client_support(properties):
    """JWM requires a client protocol and a second non-zero XSync counter ID."""
    counters = re.search(r'^_NET_WM_SYNC_REQUEST_COUNTER\([^)]+\)\s*=\s*(.+)$', properties, re.M)
    if not counters or not re.search(r'^WM_PROTOCOLS\(ATOM\).*\b_NET_WM_SYNC_REQUEST\b',
                                     properties, re.M):
        return False
    values = [int(value.strip(), 0) for value in counters[1].split(',')]
    return len(values) == 2 and values[1] > 0


def snapshot(command, jwm_command, window):
    state = {'window': window, 'compositor_active': None, 'frame_feedback_advertised': None,
             'client_support': None, 'errors': {}}
    try:
        status = jwm_command('get_status')
        if not isinstance(status, dict) or type(status.get('compositor_active')) is not bool:
            raise ValueError('get_status did not return compositor_active')
        state['compositor_active'] = status['compositor_active']
        state['jwm_pid'] = status.get('pid')
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        state['errors']['get_status'] = str(error)
    for key, args, parse in (
            ('frame_feedback_advertised', ('-root', '_NET_SUPPORTED', '_JWM_FRAME_SYNC_OWNER'),
             frame_advertisement),
            ('client_support', ('-id', window, 'WM_PROTOCOLS', '_NET_WM_SYNC_REQUEST_COUNTER'),
             client_support)):
        try:
            properties = command('xprop', *args)
            state[key + '_xprop'] = properties
            state[key] = parse(properties)
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            state['errors'][key] = str(error)
    return state


def matches(requested, state):
    return (state['compositor_active'] is (requested['compositor'] == 'on')
            and state['frame_feedback_advertised'] is (requested['frame_sync'] == 'on')
            and (requested['frame_sync'] == 'off' or state['client_support'] is True))


def observe(output, requested):
    record = {'requested': requested, 'before': None, 'after': None}

    def check(phase, command, jwm_command, window):
        state = snapshot(command, jwm_command, window)
        state['matches_request'] = matches(requested, state)
        record[phase] = state
        (output / 'display-observed.json').write_text(json.dumps(record, indent=2) + '\n')
        if not state['matches_request']:
            raise RuntimeError(f'Unverified JWM display state {phase} input, see display-observed.json')

    return check


def run_matrix(options):
    """Two balanced passes. Never pool incomplete or differently configured runs."""
    root = options.output
    root.mkdir(parents=True, exist_ok=False)
    base = ['xvfb-run', '-a', '-s', '-screen 0 1600x1080x24 -nolisten tcp',
            'dbus-run-session', '--', sys.executable, '-B', str(HARNESS), '--verify-display']
    for name in ('binary', 'daemon', 'jwm', 'jsh', 'probe', 'companion_tests', 'samples',
                 'webkit_compositing'):
        base.extend(['--' + name.replace('_', '-'), str(getattr(options, name))])
    if options.client_pixel_stage:
        base.append('--client-pixel-stage')
    report = {'complete': False, 'samples_per_run': options.samples,
              'client_pixel_stage': options.client_pixel_stage,
              'webkit_compositing': options.webkit_compositing, 'runs': []}
    summary = root / 'jwm-input-matrix.json'

    def save():
        summary.write_text(json.dumps(report, indent=2) + '\n')

    for number, variants in enumerate((VARIANTS, VARIANTS[::-1]), 1):
        for compositor, sync in variants:
            path = root / f'{number}-{compositor}-{sync}'
            requested = {'compositor': compositor, 'frame_sync': sync}
            argv = base + ['--output', str(path), '--compositor', compositor, '--frame-sync', sync]
            run = {'round': number, 'requested': requested, 'directory': path.name,
                   'argv': argv, 'observed': None, 'valid': False}
            report['runs'].append(run)
            save()
            try:
                with path.with_suffix('.log').open('wb') as log:
                    child = subprocess.run(argv, stdout=log, stderr=subprocess.STDOUT,
                                           env=dict(os.environ, XDG_SESSION_ID='aether-x11-qa'))
                run['exit_code'] = child.returncode
                evidence = path / 'display-observed.json'
                if evidence.is_file():
                    run['observed'] = json.loads(evidence.read_text())
                if child.returncode:
                    raise ValueError('fixture failed, see ' + path.name + '.log')
                observed = run['observed']
                if not observed or observed['requested'] != requested or not all(
                        observed[phase] and matches(requested, observed[phase])
                        for phase in ('before', 'after')):
                    raise ValueError('missing or inconsistent display observations')
                partition = json.loads((path / 'stage-partition.json').read_text())
                if len(partition['samples']) != options.samples:
                    raise ValueError('incomplete sample count')
                controls = {
                    'inputs': json.loads((path / 'timing-inputs.json').read_text()),
                    'geometry': json.loads((path / 'result.json').read_text())['geometry'],
                    'cpu_affinity': json.loads((path / 'display-variant.json').read_text())['cpu_affinity'],
                }
                if report.setdefault('controls', controls) != controls:
                    raise ValueError('input hashes, window geometry or CPU affinity changed')
                run.update(valid=True, pixel_quantiles=partition['pixel_quantiles'])
            except (OSError, KeyError, TypeError, ValueError) as error:
                run['error'] = str(error)
            save()
    report['complete'] = all(run['valid'] for run in report['runs'])
    save()
    print(json.dumps({'complete': report['complete'], 'summary': str(summary)}))
    return 0 if report['complete'] else 1
