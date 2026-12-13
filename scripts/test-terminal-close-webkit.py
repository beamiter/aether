#!/usr/bin/env python3
"""Check Cancel-default tab close against actual local and SSH foreground jobs."""
import argparse
import json
import os
import runpy
import shlex
import signal
from pathlib import Path

shared=runpy.run_path(str(Path(__file__).with_name('test-remote-project-webkit.py')))
native=shared['native']
wait=shared['wait']


def exercise(driver,owned):
    def state():
        return driver.execute("""
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            status:document.querySelector('#status').textContent,review:document.querySelector('#terminal-close-review').open,
            focused:document.activeElement?.id,layout:localStorage.getItem('aether.mixed-workspace-layout.v1')};
        """)

    def send(command):
        driver.type('#input',command)
        driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'input receipt settled')

    def saved_layout(remote):
        # Local geometry and the kernel-observed cwd arrive asynchronously.
        # SSH tabs are only checkpointed after their catalog ID is confirmed.
        raw=state()['layout']
        if not raw:
            return None
        checkpoint=json.loads(raw)
        if remote:
            views=(checkpoint['layout'] or {}).get('views',[])
            ready=len(views)==1 and views[0]['kind']=='ssh' and views[0].get('catalogId')
        else:
            tabs=(json.loads(checkpoint['localToken']) or {}).get('tabs',[])
            ready=len(tabs)==1 and tabs[0].get('geometry') and tabs[0].get('cwd')
        return raw if ready else None

    evidence=[]
    for remote in [False,True]:
        if remote:
            driver.type('#show-ssh-connection','\ue007')
            driver.clear('#ssh-terminal-host')
            driver.type('#ssh-terminal-host','aether-qa')
            driver.type('#open-ssh','\ue007')
        else:
            driver.type('#open','\ue007')
        wait(lambda:state()['writable'],'terminal open')
        label='ssh' if remote else 'local'
        shell_file=owned/(label+'-close-shell.pid')
        send('printf "%s" "$$" > '+shlex.quote(str(shell_file)))
        wait(lambda shell_file=shell_file:shell_file.exists() and shell_file.stat().st_size>0,'shell identity')
        shell=native['shell_identity'](shell_file)
        job_file=owned/(label+'-close-job.pid')
        child='printf "%s" "$$" > '+shlex.quote(str(job_file))+'; exec sleep 600'
        send('sh -c '+shlex.quote(child))
        wait(lambda job_file=job_file:job_file.exists() and job_file.stat().st_size>0,'foreground job identity')
        job=native['shell_identity'](job_file)
        try:
            draft='touch '+shlex.quote(str(owned/(label+'-draft-forbidden')))
            driver.type('#input',draft)
            checkpoint=wait(lambda:saved_layout(remote),f'{label} layout did not settle before close')
            assert state()['draft']==draft,f'{label} draft was incomplete before close'
            driver.type('#close','\ue007')
            wait(lambda:state()['review'],'running work close review')
            assert state()['focused']=='terminal-close-cancel',state()
            driver.type('#terminal-close-cancel','\ue007')
            wait(lambda:not state()['review'],'cancelled review')
            after=state()
            assert after['draft']==draft,f'{label} cancellation changed the draft'
            assert after['layout']==checkpoint,f'{label} cancellation changed the saved layout'
            assert native['birth'](shell[0])==shell[1] and native['birth'](job[0])==job[1]
            driver.type('#close','\ue007')
            wait(lambda:state()['review'],'second exact close review')
            driver.type('#terminal-close-confirm','\ue007')
            wait(lambda shell=shell:native['birth'](shell[0])!=shell[1],'confirmed shell close')
            wait(lambda:state()['status'].startswith('Terminal closed'),'confirmed UI close')
            assert not (owned/(label+'-draft-forbidden')).exists()
            assert state()['focused']=='open',state()
            evidence.append({'backend':label,'shell':shell,'job':job,'cancel_preserved':True,
                             'confirmed_closed':True,'focused_after_close':'open'})
        finally:
            if native['birth'](job[0])==job[1]:
                os.kill(job[0],signal.SIGKILL)
    driver.command('POST','/actions',{'actions':[{'type':'key','id':'new-shell-after-close','actions':[
        {'type':'keyDown','value':'\ue007'},{'type':'keyUp','value':'\ue007'}]}]})
    wait(lambda:state()['writable'] and state()['focused']=='ime-input','Enter starts the next writable shell')
    driver.close_terminal(keyboard=True)
    print(json.dumps({'case':'PRODUCT.TERMINAL.CLOSE.WORK.NATIVE.001','result':'passed','evidence':evidence,
                      'enter_opened_next_shell':True}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path)
    parser.add_argument('helper',type=Path)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--compositor-libraries',type=Path)
    parser.add_argument('--runner-ssh-config',action='store_true')
    args=parser.parse_args()
    shared['exercise'](args.aether.resolve(strict=True),args.helper.resolve(strict=True),args.backend,args.compositor_libraries,
                       use_runner_config=args.runner_ssh_config,terminal_flow=exercise)
