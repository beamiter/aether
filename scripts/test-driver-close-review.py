#!/usr/bin/env python3
"""Unit checks for fixture-owned close review approval and legacy fallback."""
import runpy
import unittest
from pathlib import Path

Driver=runpy.run_path(str(Path(__file__).with_name('test-two-local-webkit.py')))['Driver']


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


if __name__=='__main__':
    unittest.main()
