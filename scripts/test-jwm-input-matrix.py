#!/usr/bin/env python3
"""Exercise the input-matrix controls without launching a desktop or an app."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import jwm_input_matrix as matrix

ROOT = '_NET_SUPPORTED(ATOM) = _NET_ACTIVE_WINDOW'
OFF = ROOT + '\n_JWM_FRAME_SYNC_OWNER:  no such atom on any window.'
ON = (ROOT + ', _NET_WM_FRAME_DRAWN, _NET_WM_FRAME_TIMINGS\n'
      '_JWM_FRAME_SYNC_OWNER(WINDOW): window id # 0x220001')
CLIENT = ('WM_PROTOCOLS(ATOM): protocols  WM_DELETE_WINDOW, _NET_WM_SYNC_REQUEST\n'
          '_NET_WM_SYNC_REQUEST_COUNTER(CARDINAL) = 123, 456')


class DisplayTests(unittest.TestCase):
    def test_frame_protocol_requires_consistent_root_evidence(self):
        self.assertIs(matrix.frame_advertisement(ON), True)
        self.assertIs(matrix.frame_advertisement(OFF), False)
        self.assertIs(matrix.frame_advertisement(ROOT + '\n_JWM_FRAME_SYNC_OWNER:  not found.'), False)
        for value in ('', ROOT, ON.replace('_NET_WM_FRAME_DRAWN', '_NET_WM_FRAME_DRAWN_EXTRA'),
                      ON.replace('0x220001', '0x0'), OFF.replace(ROOT, '_NET_SUPPORTED:  not found.')):
            self.assertIsNone(matrix.frame_advertisement(value))

    def test_client_needs_protocol_and_extended_counter(self):
        self.assertTrue(matrix.client_support(CLIENT))
        for value in ('', CLIENT.splitlines()[1], CLIENT.replace(', 456', ''),
                      CLIENT.replace('456', '0'), CLIENT + ', 789'):
            self.assertFalse(matrix.client_support(value))

    def test_missing_ipc_is_not_compositor_off(self):
        request = {'compositor': 'off', 'frame_sync': 'off'}
        for status in (None, {}, {'compositor_active': 0}, {'compositor_active': True}):
            state = matrix.snapshot(lambda *cmd: OFF if '-root' in cmd else CLIENT,
                                    lambda name: status, '123')
            self.assertIs(state['frame_feedback_advertised'], False)
            self.assertFalse(matrix.matches(request, state))

    def test_lost_advertisement_keeps_both_snapshots(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            check = matrix.observe(root, {'compositor': 'on', 'frame_sync': 'on'})
            for phase, props in [('before', ON), ('after', OFF)]:
                with (self.assertRaises(RuntimeError) if phase == 'after' else contextlib.nullcontext()):
                    check(phase, lambda *cmd: props if '-root' in cmd else CLIENT,
                          lambda name: {'compositor_active': True}, '123')
            record = json.loads((root / 'display-observed.json').read_text())
            self.assertTrue(record['before']['matches_request'])
            self.assertFalse(record['after']['matches_request'])


class MatrixTests(unittest.TestCase):
    def run_fixture(self, problem=None):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'results'
            options = SimpleNamespace(output=output, samples=1, client_pixel_stage=True,
                                      webkit_compositing='default', companion_tests=temp,
                                      binary='app', daemon='daemon', jwm='jwm', jsh='jsh', probe='probe')

            def fake_run(argv, **kwargs):
                path = Path(argv[argv.index('--output') + 1])
                path.mkdir()
                issue = problem if path.name == '1-on-off' else None
                if issue == 'startup':
                    return subprocess.CompletedProcess(argv, 1)
                requested = {'compositor': argv[argv.index('--compositor') + 1],
                             'frame_sync': argv[argv.index('--frame-sync') + 1]}
                state = dict(compositor_active=requested['compositor'] == 'on',
                             frame_feedback_advertised=requested['frame_sync'] == 'on',
                             client_support=True)

                def write(name, **value):
                    (path / name).write_text(json.dumps(value))

                if issue != 'missing':
                    write('display-observed.json', requested=requested, before=state, after=state)
                write('timing-inputs.json', jwm='changed' if issue == 'inputs' else 'same')
                write('result.json', geometry=[1440, 960])
                write('display-variant.json', cpu_affinity=[1, 2])
                write('stage-partition.json', samples=[{}], pixel_quantiles={'p95_ms': 1})
                return subprocess.CompletedProcess(argv, 0)

            with patch.object(subprocess, 'run', side_effect=fake_run), contextlib.redirect_stdout(io.StringIO()):
                code = matrix.run_matrix(options)
            return code, json.loads((output / 'jwm-input-matrix.json').read_text())

    def test_balanced_order_with_identical_probes(self):
        code, result = self.run_fixture()
        self.assertEqual(code, 0)
        self.assertTrue(result['complete'])
        runs = result['runs']
        self.assertEqual([run['directory'] for run in runs],
                         ['1-off-off', '1-on-off', '1-on-on', '2-on-on', '2-on-off', '2-off-off'])
        for run in runs:
            self.assertIn('--client-pixel-stage', run['argv'])
            self.assertIn('--verify-display', run['argv'])

    def test_failed_missing_and_different_runs_are_excluded(self):
        for problem in ('startup', 'missing', 'inputs'):
            with self.subTest(problem=problem):
                code, result = self.run_fixture(problem)
                self.assertNotEqual(code, 0)
                self.assertFalse(result['complete'])
                self.assertEqual(len(result['runs']), 6)
                rejected = result['runs'][1]
                self.assertFalse(rejected['valid'])
                self.assertIn('error', rejected)
                self.assertNotIn('pixel_quantiles', rejected)


if __name__ == '__main__':
    unittest.main()
