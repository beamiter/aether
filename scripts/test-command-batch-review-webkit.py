#!/usr/bin/env python3
"""Real selected-command batch review, exact clipboard and nonexecuting live-prompt insertion."""
import argparse
import json
import os
import runpy
import shlex
import subprocess
import tempfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
BASE=runpy.run_path(str(HERE/'test-clear-command-blocks-webkit.py'))
shared=BASE['shared'];native=BASE['native'];wait=BASE['wait']
PREFIX='#command-block-batch-review'


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.COMMAND.BATCH.REVIEW.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities=[];env=dict(os.environ)
    if args.backend=='wayland':
        runtime=owned/'runtime';env.update(XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=next(p.name for p in runtime.glob('wayland-*') if p.is_socket()))
    def clipboard():
        command=['wl-paste','--no-newline'] if args.backend=='wayland' else ['xclip','-selection','clipboard','-o']
        value=subprocess.run(command,env=env,capture_output=True,timeout=3,check=False)
        evidence['last_clipboard']={'returncode':value.returncode,'stdout_hex':value.stdout.hex(),'stderr':value.stderr.decode(errors='replace')}
        return value.stdout if value.returncode==0 else None
    def poison():
        command=['wl-copy','--type','text/plain;charset=utf-8'] if args.backend=='wayland' else ['xclip','-selection','clipboard','-i']
        subprocess.run(command,input=b'BATCH_REVIEW_UNRELATED_CLIPBOARD',env=env,check=True,timeout=3)
        wait(lambda:clipboard()==b'BATCH_REVIEW_UNRELATED_CLIPBOARD','private native clipboard sentinel')
    def commit(receipt):
        return driver.command('POST','/execute/async',{'script':
            "const done=arguments[arguments.length-1];window.__TAURI__.core.invoke('insert_local_command_batch',arguments[0]).then(value=>done({ok:value}),error=>done({error:String(error)}));",
            'args':[{'owner':receipt['owner'],'ticket':receipt['ticket']}]})
    def interrupt():
        driver.execute("document.querySelector('#ime-input').focus()")
        if args.backend=='wayland':
            subprocess.run(['wtype','-M','ctrl','-k','c','-m','ctrl'],env=env,check=True,timeout=5)
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'batch-draft-cancel','actions':[
                {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':'c'},{'type':'keyUp','value':'c'},{'type':'keyUp','value':'\ue009'}]}]})
            driver.command('DELETE','/actions')
    def latest_receipt():return driver.execute("return JSON.parse(document.documentElement.dataset.fixtureBatchReceipts||'[]').at(-1)?.response")
    def copy_review():
        if args.backend=='wayland':
            driver.execute("document.querySelector('#command-block-batch-review-copy').focus()")
            subprocess.run(['wtype','-k','space'],env=env,check=True,timeout=5)
        else:driver.click(PREFIX+'-copy')
    def state():
        return driver.execute('''return {writable:!document.querySelector('#input').disabled,ready:!document.querySelector('#workflows').disabled,
          draft:document.querySelector('#input').value,open:document.querySelector('#command-block-batch-review').open,
          text:document.querySelector('#command-block-batch-review-commands').value,status:document.querySelector('#command-block-batch-review-status').textContent,
          blockStatus:document.querySelector('#command-block-status').textContent,focused:document.activeElement?.id,insertDisabled:document.querySelector('#command-block-batch-review-insert').disabled,
          cards:Array.from(document.querySelectorAll('#command-block-list details'),c=>({sequence:c.dataset.sequence,revision:c.dataset.revision,command:c.querySelector('code').textContent}))};''')
    def checkpoints():return {p.stem:json.loads(p.read_text()) for p in (owned/'data').rglob('completed-command-panes/*.json')}
    def cursors():return {key:value['history']['next_sequence'] for key,value in checkpoints().items()}
    def ready():wait(lambda:state()['writable'] and state()['ready'],'trusted real jsh prompt')
    def send(command):
        ready();before=cursors();driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'input admitted')
        wait(lambda:any(value>before.get(key,0) for key,value in cursors().items()),'real completed record');ready()
    def identity(name):
        path=owned/(name+'.pid');tty=owned/(name+'.tty');cwd=owned/(name+'.cwd')
        send('printf "%s" "$$" > '+shlex.quote(str(path))+'; tty > '+shlex.quote(str(tty))+'; pwd -P > '+shlex.quote(str(cwd)))
        pid,birth=native['shell_identity'](path);value={'pid':pid,'birth':birth,'tty':tty.read_text().strip(),'cwd':cwd.read_text().strip()};identities.append(value);return value
    def unchanged():
        for value in identities:
            assert native['birth'](value['pid'])==value['birth']
            assert str(Path(f"/proc/{value['pid']}/fd/0").readlink())==value['tty']
            assert str(Path(f"/proc/{value['pid']}/cwd").readlink())==value['cwd']
    def refresh():
        def refresh_ready():
            return driver.execute("""
                const button = document.querySelector('#command-block-refresh');
                return !button.disabled && button.getClientRects().length > 0;
            """)
        if driver.execute("return document.querySelector('#command-block-panel').hidden"):
            driver.type('#command-block-toggle','\ue007')
        wait(refresh_ready,'completed command refresh enabled')
        driver.type('#command-block-refresh','\ue007')
        wait(lambda:refresh_ready() and bool(state()['cards']),'completed source cards')
    def choose(command):
        sequence=next(c['sequence'] for c in state()['cards'] if c['command']==command)
        index=driver.execute("return Array.from(document.querySelectorAll('#command-record-export-options label')).findIndex(l=>l.textContent.startsWith('#'+arguments[0]+' ·'))",[sequence]);assert index>=0
        driver.click('#command-record-export-options label:nth-child('+str(index+1)+') input')
    def review(expected):
        wait(lambda:not driver.execute("return document.querySelector('#command-record-batch-review').disabled"),'review selected commands enabled')
        driver.click('#command-record-batch-review');wait(lambda:state()['open'] and state()['text']==expected,'complete chronological native batch review')
        assert state()['focused']=='command-block-batch-review-close',state()
        if not state()['draft']:wait(lambda:not state()['insertDisabled'],'native prompt insertion available')
    try:
        driver.execute("""
          const original=window.fetch.bind(window);window.fetch=(url,options)=>{
            const result=original(url,options);if(!String(url).endsWith('/prepare_local_command_batch'))return result;
            return result.then(response=>response.clone().json().then(value=>{
              const e=document.documentElement,rows=JSON.parse(e.dataset.fixtureBatchReceipts||'[]');
              let request;try{request=JSON.parse(options.body)}catch{}
              rows.push({request,response:value});e.dataset.fixtureBatchReceipts=JSON.stringify(rows.slice(-12));return response;
            },()=>response));};
        """)
        driver.type('#open-integrated','\ue007');ready();first=identity('first')
        epoch=driver.execute("return document.querySelector('#local-tab-list [aria-current=true]').dataset.epoch")
        proof_a=owned/'executed-a';proof_c=owned/'executed-c'
        command_a="printf 'A\\n' >> "+shlex.quote(str(proof_a));command_c="printf 'Café 雪\\n' >> "+shlex.quote(str(proof_c))
        send(command_a);send("printf 'UNSELECTED_MIDDLE\\n'");send(command_c);refresh()
        choose(command_c);choose(command_a);expected=command_a+'\n'+command_c
        before=cursors();review(expected);poison()
        # Enter must not activate even the focused explicit Insert button.
        driver.type(PREFIX+'-insert','\ue007')
        assert state()['open'] and state()['draft']=='' and cursors()==before,state()
        assert clipboard()==b'BATCH_REVIEW_UNRELATED_CLIPBOARD'
        driver.type(PREFIX+'-close','\ue00c');wait(lambda:not state()['open'],'Escape dismisses review')
        assert state()['draft']=='' and cursors()==before
        review(expected);copy_review();wait(lambda:clipboard()==expected.encode(),'exact native clipboard batch bytes')
        assert state()['draft']=='' and cursors()==before
        driver.click(PREFIX+'-close')
        existing='UNSENT_EXISTING_DRAFT';driver.type('#input',existing);review(expected)
        if not state()['insertDisabled']:driver.click(PREFIX+'-insert')
        assert state()['draft']==existing and cursors()==before,'review overwrote an unrelated draft'
        driver.click(PREFIX+'-close');driver.clear('#input');review(expected)
        copy_review();wait(lambda:clipboard()==expected.encode(),'copy remains compatible with the same insertion ticket')
        driver.click(PREFIX+'-insert')
        wait(lambda:'inserted' in (state()['status']+' '+state()['blockStatus']).lower(),'native real-editor insertion receipt')
        assert state()['draft']=='' and cursors()==before
        assert proof_a.read_text()=='A\n' and proof_c.read_text()=='Café 雪\n','insertion executed selected commands'
        if state()['open']:driver.click(PREFIX+'-close')
        editor_witness=owned/'edited-live-prompt'
        driver.type('#ime-input','; printf EDITED > '+shlex.quote(str(editor_witness)))
        assert cursors()==before and not editor_witness.exists()
        # Only this explicit test Enter may execute the reviewed editable command(s).
        driver.type('#ime-input','\ue007')
        wait(lambda:editor_witness.exists() and editor_witness.read_text()=='EDITED','suffix proves real editable jsh insertion')
        ready();wait(lambda:cursors()!=before,'explicit test Enter completed')
        assert proof_a.read_text()=='A\nA\n'
        assert proof_c.read_text()=='Café 雪\n'
        unchanged();before=cursors()
        # The same OSC prompt generation with a newly typed real editor draft is also stale.
        review(expected);edited_receipt=latest_receipt();driver.click(PREFIX+'-close')
        driver.type('#ime-input','BATCH_LIVE_DRAFT_MUST_NOT_RUN')
        def typed_editor_visible():
            driver.type('#copy-visible','\ue007')
            return 'BATCH_LIVE_DRAFT_MUST_NOT_RUN' in driver.execute("return document.querySelector('#history-output').value")
        wait(typed_editor_visible,'real typed editor text observed after native input lease changed')
        # Snapshot visible text opens the history drawer above command tools.
        driver.click('#history-back-live')
        wait(lambda:not driver.execute("return document.querySelector('#terminal-history').open"),'dismiss history snapshot')
        edited_result=commit(edited_receipt)
        assert edited_result.get('ok',{}).get('inserted') is False,edited_result
        assert cursors()==before and state()['draft']=='';unchanged()
        interrupt();send('true');before=cursors()
        evidence['live_editor_draft_refusal']=edited_result
        # A fresh second real PTY must never receive this pane's selected batch.
        review(expected)
        stale=latest_receipt()
        assert stale and stale['text']==expected and stale['insertMode']=='first',stale
        driver.type(PREFIX+'-close','\ue00c');wait(lambda:not state()['open'],'close before switching owner')
        driver.type('#new-jsh-tab','\ue007');ready();second=identity('second');send("printf 'SECOND_PANE_ONLY\\n'");refresh()
        assert all(c['command'] not in [command_a,command_c] for c in state()['cards'])
        assert state()['draft']=='' and not state()['open'];unchanged()
        after_switch=cursors()
        stale_result=commit(stale)
        assert stale_result.get('ok',{}).get('inserted') is False,stale_result
        assert cursors()==after_switch and state()['draft']=='';unchanged()
        evidence['stale_receipt_result']=stale_result
        driver.type('#local-tab-list [data-epoch='+json.dumps(epoch)+']','\ue007');ready();refresh()
        assert state()['draft']=='' and not state()['open']
        assert proof_a.read_text()=='A\nA\n' and proof_c.read_text()=='Café 雪\n';unchanged()
        evidence.update(first=first,second=second,expected=expected,clipboard_hex=expected.encode().hex(),
          chronological=True,enter_escape_no_insert=True,explicit_editable_live_prompt=True,insert_mode='first',no_overwrite=True,pane_isolation=True,result='passed')
        driver.close_terminal();driver.close_terminal()
    except Exception:
        try:evidence.update(state=state(),checkpoints=checkpoints());clipboard()
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        args.output.mkdir(parents=True,exist_ok=True);(args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--jsh',type=Path,required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);args.jsh=args.jsh.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256 and os.access(args.jsh,os.X_OK)
    with tempfile.TemporaryDirectory(prefix='aether-command-batch-jsh-') as temporary:
        bin_dir=Path(temporary);(bin_dir/'jsh').symlink_to(args.jsh);previous={key:os.environ.get(key) for key in ['PATH','JSH_EXECUTION_JOURNAL']}
        os.environ['PATH']=str(bin_dir)+':'+os.environ.get('PATH','/usr/bin:/bin');os.environ['JSH_EXECUTION_JOURNAL']='1'
        try:shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:exercise(driver,owned,args))
        finally:
            for key,value in previous.items():
                if value is None:os.environ.pop(key,None)
                else:os.environ[key]=value
    assert BASE['digest'](args.aether)==args.sha256
