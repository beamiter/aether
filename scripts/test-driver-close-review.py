#!/usr/bin/env python3
"""Unit checks for fixture-owned close review approval and legacy fallback."""
import contextlib
import runpy
import subprocess
import sys
import unittest
from pathlib import Path

NATIVE=runpy.run_path(str(Path(__file__).with_name('test-two-local-webkit.py')))
Driver=NATIVE['Driver']


def state(**updates):
    return {'review':False,'target':'owned-view','disabled':False,'status':'active',
            'focused':'close','confirm':False}|updates


class FakeDriver(Driver):
    def __init__(self,states):
        self.states=list(states)
        self.actions=[]

    def execute(self,_script):
        if len(self.states)>1:
            return self.states.pop(0)
        return self.states[0]

    def click(self,selector):
        self.actions.append(('click',selector))

    def type(self,selector,text):
        self.actions.append(('type',selector,text))


class CloseReviewTests(unittest.TestCase):
    def test_legacy_binary_needs_only_its_original_close(self):
        driver=FakeDriver([state(),state(disabled=True)])
        driver.close_terminal()
        self.assertEqual(driver.actions,[('click','#close')])

    def test_fixture_modal_is_explicitly_approved_after_cancel_default(self):
        driver=FakeDriver([state(),state(review=True,focused='terminal-close-cancel',confirm=True),state(disabled=True)])
        driver.close_terminal(keyboard=True)
        self.assertEqual(driver.actions,[('type','#close','\ue007'),('type','#terminal-close-confirm','\ue007')])

    def test_preexisting_or_reassigned_review_is_never_approved(self):
        for states in [[state(review=True)],
                       [state(),state(review=True,target='other-view',focused='terminal-close-cancel',confirm=True)],
                       [state(),state(review=True,focused='terminal-close-confirm',confirm=True)]]:
            with self.subTest(states=states):
                driver=FakeDriver(states)
                with self.assertRaises(AssertionError):
                    driver.close_terminal()
                self.assertFalse(any(action[1]=='#terminal-close-confirm' for action in driver.actions))

    def test_native_refusal_is_preserved_for_callers(self):
        driver=FakeDriver([state(),state(status='Close error: target changed')])
        with self.assertRaisesRegex(AssertionError,'target changed'):
            driver.close_terminal()


class NativeClosedCleanupTests(unittest.TestCase):
    def driver(self, error=None):
        driver=Driver(0)
        driver.session='owned-session'
        driver.calls=[]
        def command(method,path):
            driver.calls.append((method,path))
            if error is not None:
                raise error
        driver.command=command
        return driver

    def test_unverified_close_never_tolerates_or_deletes_a_session(self):
        driver=self.driver(TimeoutError('stalled DELETE'))
        with self.assertRaisesRegex(AssertionError,'not verified'):
            driver.close_after_native_window_closed(lambda:False)
        self.assertEqual(driver.session,'owned-session')
        self.assertEqual(driver.calls,[])
        with self.assertRaises(TimeoutError):
            driver.close()
        self.assertEqual(driver.session,'owned-session')

    def test_verified_transport_timeout_keeps_process_group_cleanup_and_is_not_retried(self):
        driver=self.driver(TimeoutError('stalled DELETE'))
        child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'],start_new_session=True)
        with contextlib.ExitStack() as stack:
            stack.callback(NATIVE['stop_driver'],child)
            stack.callback(driver.close)
            result=driver.close_after_native_window_closed(lambda:True)
            self.assertEqual(result,{'native_window_closed':True,'delete_session_transport_error':'TimeoutError'})
            self.assertIsNone(driver.session)
        self.assertIsNotNone(child.poll())
        self.assertEqual(driver.calls,[('DELETE','')])

    def test_transport_failure_is_strict_if_native_close_is_no_longer_verified(self):
        driver=self.driver(TimeoutError('stalled DELETE'))
        states=iter([True,False])
        with self.assertRaises(TimeoutError):
            driver.close_after_native_window_closed(lambda:next(states))
        self.assertEqual(driver.session,'owned-session')

    def test_protocol_failures_and_primary_assertions_stay_failures(self):
        driver=self.driver(NATIVE['ProtocolError']('DELETE','invalid session'))
        with self.assertRaises(NATIVE['ProtocolError']):
            driver.close_after_native_window_closed(lambda:True)
        self.assertEqual(driver.session,'owned-session')
        driver=self.driver(TimeoutError('stalled DELETE'))
        with self.assertRaisesRegex(AssertionError,'product assertion'):
            with contextlib.ExitStack() as stack:
                stack.callback(driver.close)
                driver.close_after_native_window_closed(lambda:True)
                raise AssertionError('product assertion')
        self.assertEqual(driver.calls,[('DELETE','')])

    def test_successful_verified_close_keeps_normal_delete_semantics(self):
        driver=self.driver()
        self.assertEqual(driver.close_after_native_window_closed(lambda:True),{'native_window_closed':True})
        self.assertIsNone(driver.session)
        self.assertEqual(driver.calls,[('DELETE','')])


if __name__=='__main__':
    unittest.main()
