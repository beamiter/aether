#!/usr/bin/env python3
"""Trace a native Aether terminal from PTY output through Channel, Canvas and X11.

Run inside a private dbus-run-session and xvfb-run, or use --jwm-matrix
to start an isolated display and bus per run. Pass exact --binary,
--daemon, --jwm, --jsh and --probe paths. --probe is jterm_core's existing
terminal-key-to-pixel.py. Every display variant is explicit and applies only
to this fixture. Production configuration is unaffected.
"""
import argparse
import contextlib
import ctypes
import hashlib
import io
import json
import math
import os
from pathlib import Path
import runpy
import statistics
import sys
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def observer_mode():
    """Add a client-drawable observation around the unchanged shared observer."""
    probe = Path(os.environ['AETHER_TIMING_PIXEL_PROBE']).resolve(strict=True)
    module = runpy.run_path(str(probe))
    if sys.argv[1] != 'measure' or os.environ.get('AETHER_TIMING_WINDOW_STAGE') != '1':
        return module['main']()
    window = int(sys.argv[sys.argv.index('--window-id') + 1], 0)
    output = Path(sys.argv[sys.argv.index('--output') + 1])
    original = module['binding']
    x11 = ctypes.CDLL('libX11.so.6')
    translate = original(x11, 'XTranslateCoordinates', ctypes.c_int, ctypes.c_void_p,
                         ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,
                         ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
                         ctypes.POINTER(ctypes.c_ulong))
    image = original(x11, 'XGetImage', ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong,
                     ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint,
                     ctypes.c_ulong, ctypes.c_int)
    pixel = original(x11, 'XGetPixel', ctypes.c_ulong, ctypes.c_void_p, ctypes.c_int, ctypes.c_int)
    destroy = original(x11, 'XDestroyImage', ctypes.c_int, ctypes.c_void_p)
    injections, cost = [], []
    colors = [red << 16 | green << 8 | blue for red, green, blue in module['COLORS']]

    def intercept(library, name, restype, *arguments):
        function = original(library, name, restype, *arguments)
        if name == 'XTestFakeKeyEvent':
            def key(*args):
                if args[2]:
                    injections.append({'pressed_ns': time.perf_counter_ns(),
                                       'client_pixel_seen_ns': None,
                                       'expected': colors[(len(injections) + 1) % 2]})
                return function(*args)
            return key
        if name == 'XGetImage':
            def read(display, drawable, x, y, width, height, plane, fmt):
                result = function(display, drawable, x, y, width, height, plane, fmt)
                if injections and injections[-1]['client_pixel_seen_ns'] is None:
                    started = time.perf_counter_ns()
                    local_x, local_y, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
                    if not translate(display, drawable, window, x, y, ctypes.byref(local_x),
                                     ctypes.byref(local_y), ctypes.byref(child)):
                        raise RuntimeError('Cannot translate the root witness to its owned client')
                    frame = image(display, window, local_x.value, local_y.value, 1, 1, plane, fmt)
                    if not frame:
                        raise RuntimeError('Cannot read the owned client drawable')
                    try:
                        value = pixel(frame, 0, 0) & 0xffffff
                    finally:
                        destroy(frame)
                    if value == injections[-1]['expected']:
                        injections[-1]['client_pixel_seen_ns'] = time.perf_counter_ns()
                    cost.append(time.perf_counter_ns() - started)
                return result
            return read
        return function

    module['measure_pixels'].__globals__['binding'] = intercept
    result = module['main']()
    if output.exists():
        report = json.loads(output.read_text())
        report['client_drawable_diagnostics'] = {
            'scope': 'Additional XGetImage on the owned X11 client drawable',
            'injections': injections, 'observation_cost_ns': cost,
        }
        output.write_text(json.dumps(report, indent=2) + '\n')
    return result


def clock_samples(driver):
    rows = []
    for _ in range(12):
        before = time.perf_counter_ns()
        value = driver.execute('return performance.now()')
        after = time.perf_counter_ns()
        rows.append({'before_ns': before, 'webkit_ms': value,
                     'after_ns': after, 'rtt_ns': after - before})
    return rows


def quantiles(values):
    ordered = sorted(values)
    return {'count': len(values), 'median_ms': statistics.median(values),
            'p95_ms': ordered[math.ceil(len(ordered) * .95) - 1]}


def partition(directory, trace):
    result = json.loads((directory / 'key-to-pixel.json').read_text())
    if result['status'] != 'ok':
        raise RuntimeError('The actual pixel measurement did not pass')
    rows = trace['trace']['rows']
    colors = [row for row in rows if row['kind'] == 'canvas_color']
    count, warmup = len(result['elapsed_ns']), result['excluded_warmup']
    if len(colors) != count + warmup + 1:
        raise RuntimeError('Canvas transitions do not match the exact pixel workload')
    best = min(trace['before_clock'] + trace['after_clock'], key=lambda row: row['rtt_ns'])
    offset = (best['before_ns'] + best['after_ns']) / 2 - best['webkit_ms'] * 1e6
    # WebKit may quantize performance.now(). Keep a one millisecond allowance
    # in addition to the best calibration roundtrip's half-width.
    uncertainty = best['rtt_ns'] / 2 + 1_000_000
    diagnostics = result.get('client_drawable_diagnostics')
    clients = diagnostics['injections'][warmup:] if diagnostics else None
    if clients is not None and len(clients) != count:
        raise RuntimeError('Client drawable observations do not match the pixel samples')
    samples = []
    for index, (color, stage) in enumerate(zip(colors[-count:], result['stage_timing'])):
        expected = '#11df57' if (index + warmup + 1) % 2 == 0 else '#e52789'
        if color['color'] != expected:
            raise RuntimeError('Canvas color sequence differs from the actual witness')
        channel = max((row for row in rows if row['kind'] == 'channel' and row['has_frame']
                       and row['at_ms'] <= color['at_ms']), key=lambda row: row['at_ms'])
        canvas = color['at_ms'] * 1e6 + offset
        sample = {
            'pty_flush_to_channel_ms': (channel['at_ms'] * 1e6 + offset - stage['pty_output_flushed_ns']) / 1e6,
            'channel_to_canvas_ms': color['at_ms'] - channel['at_ms'],
            'canvas_to_root_pixel_ms': (stage['pixel_seen_ns'] - canvas) / 1e6,
        }
        if clients is not None:
            client = clients[index]['client_pixel_seen_ns']
            if client is None or not stage['key_injected_ns'] <= client <= stage['pixel_seen_ns']:
                raise RuntimeError('The native client drawable did not bind this key interval')
            sample.update(canvas_to_client_pixel_ms=(client - canvas) / 1e6,
                          client_to_root_pixel_ms=(stage['pixel_seen_ns'] - client) / 1e6)
        samples.append(sample)
    return {
        'scope': 'Runtime Channel arrival, witness-color Canvas fillRect call and X11 readback',
        'clock_offset_ns': offset, 'clock_uncertainty_bound_ms': uncertainty / 1e6,
        'clock_assumption': 'Best roundtrip midpoint plus 1ms WebKit clock quantization allowance',
        'samples': samples,
        'summary': {key: quantiles([sample[key] for sample in samples]) for key in samples[0]},
        'pixel_quantiles': {key: result[key] for key in ('median_ms', 'p95_ms', 'p99_ms')},
        'client_probe_cost': quantiles([value / 1e6 for value in diagnostics['observation_cost_ns']])
        if diagnostics else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('binary', 'daemon', 'jwm', 'jsh', 'probe', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--companion-tests', type=Path, default=HERE.parents[1] / 'jcompanion/tests')
    parser.add_argument('--samples', type=int, default=100)
    parser.add_argument('--frame-sync', choices=('on', 'off'), help='default: on')
    parser.add_argument('--compositor', choices=('on', 'off'), help='default: on')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--jwm-matrix', action='store_true',
                      help='run off/off, on/off, on/on and reverse with display verification')
    mode.add_argument('--verify-display', action='store_true',
                      help='check JWM compositor state and X11 frame advertisement before and after input')
    parser.add_argument('--webkit-compositing', choices=('default', 'disabled'), default='default')
    parser.add_argument('--client-pixel-stage', action='store_true')
    options = parser.parse_args()
    if not 1 <= options.samples <= 1000:
        parser.error('samples must be between 1 and 1000 for the bounded runtime trace')
    if options.jwm_matrix and (options.compositor or options.frame_sync):
        parser.error('--jwm-matrix controls both --compositor and --frame-sync')
    options.compositor = options.compositor or 'on'
    options.frame_sync = options.frame_sync or 'on'
    if options.compositor == 'off' and options.frame_sync != 'off':
        parser.error('frame-sync off is required when the compositor is disabled')
    for name in ('binary', 'daemon', 'jwm', 'jsh', 'probe', 'companion_tests'):
        setattr(options, name, getattr(options, name).resolve(strict=True))
    options.output = options.output.resolve()
    if options.output.exists():
        parser.error('output must be a fresh directory')
    matrix = HERE / 'jwm_input_matrix.py'
    if options.jwm_matrix:
        return runpy.run_path(str(matrix))['run_matrix'](options)
    fixture = runpy.run_path(str(HERE / 'test-x11-companion.py'))
    original_measure = fixture['exercise_input_latency']
    original_prepare = fixture['prepare_performance_wm']

    def configure_wm(jwm, directory, env):
        original_prepare(jwm, directory, env)
        env['JWM_COMPOSITOR'] = '1' if options.compositor == 'on' else '0'
        env['AETHER_TIMING_PIXEL_PROBE'] = str(options.probe)
        env['AETHER_TIMING_WINDOW_STAGE'] = '1' if options.client_pixel_stage else '0'
        if options.webkit_compositing == 'disabled':
            env['WEBKIT_DISABLE_COMPOSITING_MODE'] = '1'
        (directory / 'display-variant.json').write_text(json.dumps({
            'compositor': options.compositor, 'frame_sync': options.frame_sync,
            'webkit_compositing': options.webkit_compositing,
            'cpu_affinity': sorted(os.sched_getaffinity(0)),
        }, indent=2) + '\n')

    def instrumented(*args, **kwargs):
        driver, directory = args[0], args[6]
        if options.verify_display:
            requested = {'compositor': options.compositor, 'frame_sync': options.frame_sync}
            kwargs['display_observer'] = runpy.run_path(str(matrix))['observe'](directory, requested)
        source = HERE / 'terminal-stage-timing.js'
        (directory / source.name).write_text(source.read_text())
        installed = driver.execute(source.read_text())
        before = clock_samples(driver)
        result = original_measure(*args, **kwargs)
        after = clock_samples(driver)
        trace = driver.execute('return {installed_at_ms: __terminalTiming.installed_at_ms, overflow: __terminalTiming.overflow, count: __terminalTiming.rows.length}')
        if trace['overflow']:
            raise RuntimeError('The bounded runtime timing trace was exhausted')
        trace['rows'] = []
        for offset in range(0, trace['count'], 128):
            trace['rows'].extend(driver.execute('return __terminalTiming.rows.slice(arguments[0], arguments[0] + 128)', [offset]))
        record = {'installed': installed, 'before_clock': before, 'after_clock': after, 'trace': trace}
        (directory / 'webkit-trace.json').write_text(json.dumps(record, indent=2) + '\n')
        report = partition(directory, record)
        (directory / 'stage-partition.json').write_text(json.dumps(report, indent=2) + '\n')
        result['timing_trace'] = 'webkit-trace.json'
        return result

    fixture['run'].__globals__['prepare_performance_wm'] = configure_wm
    fixture['run'].__globals__['exercise_input_latency'] = instrumented
    args = SimpleNamespace(
        binary=options.binary, daemon=options.daemon, jwm=options.jwm, jsh=options.jsh,
        output=options.output, companion_tests=options.companion_tests,
        key_to_pixel=Path(__file__).resolve(), input_samples=options.samples, input_stage_timing=True,
        without_eva=True, saved_eva=False, without_frame_feedback=options.frame_sync == 'off',
        work_card=False, work_card_handoff=False, work_card_handoff_verify=False,
        work_card_project=False, work_card_code=False, work_card_pending_badge=False,
        peer_forge=None, compact_body=False, compact_peer_forge=None, native_animation=False,
        gdk_scale=1, gtk_ime=False, idle_sample=None, proactivity=False, work_card_layout=False,
    )
    captured = io.StringIO()
    with contextlib.redirect_stdout(captured):
        fixture['run'](args)
    (options.output / 'fixture-result.log').write_text(captured.getvalue())
    inputs = {name: {'path': str(getattr(options, name)), 'sha256': digest(getattr(options, name))}
              for name in ('binary', 'daemon', 'jwm', 'jsh', 'probe')}
    inputs['harness'] = {'path': str(Path(__file__).resolve()), 'sha256': digest(__file__)}
    inputs['trace'] = {'path': str(HERE / 'terminal-stage-timing.js'),
                       'sha256': digest(HERE / 'terminal-stage-timing.js')}
    if options.verify_display:
        for script in (matrix, HERE / 'test-x11-companion.py'):
            inputs[script.name] = {'path': str(script), 'sha256': digest(script)}
    (options.output / 'timing-inputs.json').write_text(json.dumps(inputs, indent=2) + '\n')
    report = json.loads((options.output / 'stage-partition.json').read_text())
    print(json.dumps({'passed': True, 'output': str(options.output),
                      'pixel_quantiles': report['pixel_quantiles'], 'stages': report['summary']}))
    return 0


if __name__ == '__main__':
    raise SystemExit(observer_mode() if len(sys.argv) > 1 and sys.argv[1] in ('witness', 'measure') else main())
