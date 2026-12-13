#!/usr/bin/env python3
"""Real jsh completed-card clear/undo and same-cursor durable checkpoint smoke."""
import argparse
import hashlib
import json
import os
import runpy
import shlex
import tempfile
from pathlib import Path

shared=runpy.run_path(str(Path(__file__).with_name('test-remote-project-webkit.py')))
native=shared['native']
wait=shared['wait']

def digest(path):
    with path.open('rb') as stream:
        value=hashlib.sha256()
        for chunk in iter(lambda:stream.read(1024*1024),b''):value.update(chunk)
        return value.hexdigest()

def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.COMPLETED.CLEAR.UNDO.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    def state():
        return driver.execute('''
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            status:document.querySelector('#status').textContent,blockStatus:document.querySelector('#command-block-status').textContent,
            panelHidden:document.querySelector('#command-block-panel').hidden,
            ready:!document.querySelector('#workflows').disabled,history:document.querySelector('#history-output').value,
            clearEnabled:!document.querySelector('#command-block-clear').disabled,
            undoEnabled:!document.querySelector('#command-block-undo-clear').hidden&&!document.querySelector('#command-block-undo-clear').disabled,
            cards:Array.from(document.querySelectorAll('#command-block-list details'),card=>({sequence:card.dataset.sequence,
              revision:card.dataset.revision,command:card.querySelector('code').textContent,output:card.querySelector('textarea')?.value??null}))};
        ''')
    def ready():
        wait(lambda:state()['writable'] and state()['ready'],'trusted jsh prompt')
    def send(command):
        ready()
        before=checkpoint()
        before_cursor=before['history']['next_sequence'] if before else 0
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'command input receipt')
        wait(lambda:checkpoint() and checkpoint()['history']['next_sequence']>before_cursor,'new completion committed')
        ready()
    def refresh():
        if state()['panelHidden']:driver.type('#command-block-toggle','\ue007')
        driver.type('#command-block-refresh','\ue007')
    def checkpoint():
        paths=list((owned/'data').rglob('completed-command-panes/*.json'))
        if len(paths)!=1:return None
        value=json.loads(paths[0].read_text())
        return {'path':str(paths[0]),'pane':paths[0].stem,**value}
    def history():
        if not driver.execute("return document.querySelector('#terminal-history').open;"):
            driver.type('#show-history','\ue007')
        driver.type('#history-refresh','\ue007')
        wait(lambda:'Snapshot' in driver.execute("return document.querySelector('#history-label').textContent;"),'history snapshot')
        return state()['history']
    def visible():
        driver.type('#copy-visible','\ue007')
        return state()['history']
    try:
        driver.type('#open-integrated','\ue007');ready()
        pid_file=owned/'clear-shell.pid';tty_file=owned/'clear-shell.tty'
        identity_command='printf "%s" "$$" > '+shlex.quote(str(pid_file))+'; tty > '+shlex.quote(str(tty_file))
        send(identity_command)
        wait(lambda:pid_file.exists() and pid_file.stat().st_size>0,'actual shell identity')
        identity=native['shell_identity'](pid_file);tty=tty_file.read_text()
        first="printf 'CLEAR_FIRST\\n'; seq 1 80"
        send(first);refresh()
        wait(lambda:any(card['command']==first for card in state()['cards']),'completed first card')
        before=state()['cards'];assert len(before)>=2
        wait(checkpoint,'durable completed checkpoint')
        wait(lambda:checkpoint()['history']['next_sequence']==max(int(card['sequence']) for card in before)+1,'same initial cursor')
        saved=checkpoint()
        archive_before=history();assert 'CLEAR_FIRST' in archive_before
        screen_before=visible();assert '❯' in screen_before
        driver.type('#command-block-clear','\ue007')
        wait(lambda:not state()['cards'] and state()['undoEnabled'],'clear visible completed cards')
        cleared=checkpoint();assert cleared['history']['records']==[]
        assert cleared['history']['next_sequence']==saved['history']['next_sequence'],(saved,cleared)
        assert cleared['history']['visibility_revision']>0 and cleared['version']==3
        assert native['birth'](identity[0])==identity[1] and tty_file.read_text()==tty
        assert visible()==screen_before,'clear changed live PTY text/prompt'
        assert history()==archive_before,'clear changed retained scrollback'
        refresh();wait(lambda:not state()['cards'] and state()['undoEnabled'],'old cards remained suppressed on refresh')
        newer="printf 'CLEAR_NEWER\\n'"
        send(newer);refresh()
        wait(lambda:any(card['command']==newer for card in state()['cards']),'new completion after clear')
        assert not any(card['command']==first for card in state()['cards'])
        wait(lambda:checkpoint()['history']['next_sequence']==max(int(card['sequence']) for card in state()['cards'])+1,'new completion persisted')
        before_undo=checkpoint()
        screen_before_undo=visible();archive_before_undo=history()
        driver.type('#command-block-undo-clear','\ue007')
        wait(lambda:any(card['command']==first for card in state()['cards']) and any(card['command']==newer for card in state()['cards']),'merge undo with new completion')
        restored=state()['cards'];assert len(restored)<=64 and len({card['sequence'] for card in restored})==len(restored)
        assert [int(card['sequence']) for card in restored]==sorted((int(card['sequence']) for card in restored),reverse=True)
        for original in before:assert original in restored,'undo mutated completed output identity/revision'
        undone=checkpoint();assert undone['history']['next_sequence']==before_undo['history']['next_sequence']
        assert len(undone['history']['records'])<=8
        assert undone['history']['visibility_revision']>before_undo['history']['visibility_revision'] and not state()['undoEnabled']
        assert native['birth'](identity[0])==identity[1] and tty_file.read_text()==tty
        assert visible()==screen_before_undo,'undo changed live PTY text/prompt'
        assert history()==archive_before_undo,'undo changed retained scrollback'
        evidence.update(shell_identity=identity,shell_tty=tty.strip(),before_cards=before,restored_cards=restored,
                        clear_preserved_live_prompt_scrollback=True,undo_preserved_live_prompt_scrollback=True,
                        cleared_cursor=cleared['history']['next_sequence'],undo_cursor=undone['history']['next_sequence'])
        if not args.no_restart:
            driver.type('#command-block-clear','\ue007')
            wait(lambda:not state()['cards'] and state()['undoEnabled'],'second durable clear')
            final=checkpoint();assert final['history']['records']==[]
            driver.close();wait(lambda:native['birth'](identity[0])!=identity[1],'original shell stopped on application shutdown')
            driver.open(args.aether);wait(lambda:native['opened_page'](driver),'restarted embedded page')
            wait(lambda:not driver.execute("return document.querySelector('#restore-local-layout').disabled;"),'explicit saved-layout restore')
            driver.type('#restore-local-layout','\ue007');ready();refresh()
            wait(lambda:state()['blockStatus'].startswith('Waiting for a completed command'),'restored empty command-card snapshot')
            assert not state()['cards'] and not state()['undoEnabled'],'cleared cards replayed after restart'
            restarted=checkpoint();assert restarted['history']['next_sequence']==final['history']['next_sequence']
            assert restarted['history']['visibility_revision']==final['history']['visibility_revision']
            evidence['persisted_clear_survived_fresh_pty_restart']=True
        driver.close_terminal()
        evidence['result']='passed';args.output.mkdir(parents=True,exist_ok=True)
        (args.output/'result.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps(evidence,ensure_ascii=False),flush=True)
    except Exception:
        args.output.mkdir(parents=True,exist_ok=True)
        try:evidence['state']=state();evidence['checkpoint']=checkpoint()
        except (OSError,RuntimeError,ValueError) as diagnostic:
            evidence['diagnostic_error']=str(diagnostic)
        (args.output/'failure.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--jsh',type=Path,required=True)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--compositor-libraries',type=Path)
    parser.add_argument('--runner-ssh-config',action='store_true');parser.add_argument('--no-restart',action='store_true')
    args=parser.parse_args();args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);args.jsh=args.jsh.resolve(strict=True)
    assert digest(args.aether)==args.sha256 and os.access(args.jsh,os.X_OK)
    with tempfile.TemporaryDirectory(prefix='aether-clear-jsh-') as temporary:
        bin_dir=Path(temporary);(bin_dir/'jsh').symlink_to(args.jsh)
        previous={key:os.environ.get(key) for key in ['PATH','JSH_EXECUTION_JOURNAL']}
        os.environ['PATH']=str(bin_dir)+':'+os.environ.get('PATH','/usr/bin:/bin')
        os.environ['JSH_EXECUTION_JOURNAL']='1'
        try:
            shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,
                use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:exercise(driver,owned,args))
        finally:
            for key,value in previous.items():
                if value is None:os.environ.pop(key,None)
                else:os.environ[key]=value
    assert digest(args.aether)==args.sha256,'frozen artifact changed'
