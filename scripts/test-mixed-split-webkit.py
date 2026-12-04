#!/usr/bin/env python3
"""Exercise actual mixed local/SSH split painting and exact writer selection."""
import argparse
import json
import os
import runpy
import shlex
import subprocess
from pathlib import Path

shared = runpy.run_path(str(Path(__file__).with_name('test-remote-project-webkit.py')))
native = shared['native']
wait = shared['wait']


def exercise(driver, owned, backend):
    def state():
        return driver.execute('''
          const active=document.querySelector('#active-pane canvas');
          const pixel=canvas=>Array.from(canvas.getContext('2d').getImageData(2,2,1,1).data);
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            status:document.querySelector('#status').textContent,nested:document.querySelector('#terminal-panes').dataset.nested,
            remote:document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent,
            active:pixel(active),peers:Array.from(document.querySelectorAll('[id^="preview-pane-"]')).filter(p=>!p.hidden)
              .map(p=>({label:p.querySelector('button').textContent,geometry:p.querySelector('canvas').dataset.geometry,pixel:pixel(p.querySelector('canvas'))}))};
        ''')

    def send(name, color):
        receipt=owned/(name+'.pid')
        command=(f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{color[0]};{color[1]};{color[2]}m%20s\\033[0m\\r\\n' ''; "
                 + 'printf "%s" "$$" > '+shlex.quote(str(receipt)))
        driver.type('#input',command)
        driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size>0,'PTY identity receipt '+name)
        wait(lambda:state()['writable'] and not state()['draft'],'PTY input settled')
        return native['shell_identity'](receipt)

    def remote(alias):
        driver.type('#new-ssh-tab','\ue007')
        driver.clear('#ssh-terminal-host')
        driver.type('#ssh-terminal-host',alias)
        driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and state().get('remote')==alias,'remote activation '+alias)

    driver.type('#open','\ue007')
    wait(lambda:state()['writable'],'local open')
    local=send('split-local',[10,50,90])
    remote('aether-qa')
    first=send('split-first',[100,30,50])
    remote('aether-qa-two')
    second=send('split-second',[30,100,40])
    assert len({local,first,second})==3

    driver.type('#find-terminal-tab','\ue007')
    driver.type('#terminal-tab-picker-query','local shell 1')
    wait(lambda:driver.execute("return document.querySelectorAll('#terminal-tab-picker-results button').length===1"),
         'one matching local tab in the unified picker')
    driver.type('#terminal-tab-picker-query','\ue007')
    wait(lambda:state()['writable'] and not state().get('remote'),'tab picker focuses the retained local shell')
    wait(lambda:driver.execute("return document.activeElement?.id==='ime-input'"),'picker restores keyboard focus')
    if backend=='wayland':
        runtime=owned/'runtime'
        display=next(path.name for path in runtime.glob('wayland-*') if path.is_socket())
        subprocess.run(['wtype','-M','ctrl','-k','9','-m','ctrl'],check=True,timeout=5,
                       env=dict(os.environ,XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=display))
    else:
        driver.command('POST','/actions',{'actions':[{'type':'key','id':'tab-jump','actions':[
            {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':'9'},
            {'type':'keyUp','value':'9'},{'type':'keyUp','value':'\ue009'}]}]})
        driver.command('DELETE','/actions')
    wait(lambda:state()['writable'] and state().get('remote')=='aether-qa-two','Ctrl+9 focuses the last SSH tab')
    assert all(native['birth'](pid)==birth for pid,birth in [local,first,second])

    driver.execute("document.querySelector('#split-pane-source').value='1'")
    driver.type('#split-tab-columns','\ue007')
    wait(lambda:state()['nested']=='true' and len(state()['peers'])==1,'first mixed split')
    driver.execute("const s=document.querySelector('#split-pane-source');s.value=Array.from(s.options).find(o=>o.textContent==='aether-qa').value")
    driver.type('#split-tab-rows','\ue007')
    wait(lambda:len(state()['peers'])==2,'third mixed pane')
    wait(lambda:{tuple(p['pixel']) for p in state()['peers']}=={(10,50,90,255),(100,30,50,255)},'exact local and remote passive pixels')
    driver.type('#show-session-tools','\ue007')
    driver.type('#fit-size','\ue00d')
    assert driver.execute("return document.querySelector('#fit-size').checked")
    driver.type('#show-session-tools','\ue007')
    try:
        wait(lambda:len({p.get('geometry') for p in state()['peers']})==2,'passive viewport sizes follow cross-axis topology')
    except AssertionError:
        print(json.dumps(state()),flush=True)
        print(driver.execute("return {fit:document.querySelector('#fit-size')?.checked,views:Array.from(document.querySelectorAll('[id^=preview-pane-] .viewport')).map(v=>({width:v.clientWidth,height:v.clientHeight}))}"),flush=True)
        raise

    def drag(source, target, edge=False):
        geometry=driver.execute("""
          const source=document.querySelector(arguments[0]),target=document.querySelector(arguments[1]);
          source.scrollIntoView({block:'nearest'});target.scrollIntoView({block:'nearest'});
          const a=source.getBoundingClientRect(),b=target.getBoundingClientRect();
          return {x:Math.round(a.left+a.width/2),y:Math.round(a.top+a.height/2),
            endX:Math.round(b.left+(arguments[2]?Math.min(12,b.width/10):b.width/2)),endY:Math.round(b.top+b.height/2)};
        """,[source,target,edge])
        driver.command('POST','/actions',{'actions':[{'type':'pointer','id':'mixed-drag','parameters':{'pointerType':'mouse'},'actions':[
          {'type':'pointerMove','duration':0,'x':geometry['x'],'y':geometry['y']},
          {'type':'pointerDown','button':0},
          {'type':'pointerMove','duration':350,'x':geometry['endX'],'y':geometry['endY']},
          {'type':'pointerUp','button':0}]}]})
        driver.command('DELETE','/actions')

    first_heading=driver.execute("return '#'+Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden&&b.textContent==='Focus aether-qa').id")
    drag(first_heading,'#ssh-view-tab-list')
    wait(lambda:len(state()['peers'])==1,'remote pane promotion to tab')
    first_tab=driver.execute("return '#ssh-view-tab-list [data-ssh-view=\"'+Array.from(document.querySelectorAll('#ssh-view-tab-list button')).find(b=>b.textContent==='aether-qa').dataset.sshView+'\"]'")
    driver.type(first_tab,'\ue007')
    try:
        wait(lambda:state()['writable'] and state().get('remote')=='aether-qa','select parked remote')
    except AssertionError as error:
        observed = state()
        tab = driver.execute("""
            const tab = document.querySelector(arguments[0]);
            return {present: !!tab, disabled: tab?.disabled,
                    current: tab?.getAttribute('aria-current') === 'true'};
        """, [first_tab])
        diagnostic = {"tab": tab, "writable": observed["writable"], "remote": observed.get("remote")}
        raise AssertionError(f"{error}: {json.dumps(diagnostic)}") from error
    def leaves(node):
        return [node['viewId']] if 'viewId' in node else leaves(node['first'])+leaves(node['second'])
    def dormant_checkpoint():
        dormant=driver.execute("return JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1'))?.layout")
        return dormant and dormant.get('tree') and dormant['active'] not in leaves(dormant['tree'])
    wait(dormant_checkpoint,'parked active tab leaves the previous mixed split intact in storage')
    driver.type('#ssh-view-tab-list button:last-child','\ue007')
    wait(lambda:state()['writable'] and state().get('remote')=='aether-qa-two','return to dormant split')

    drag(first_tab,'#active-pane',True)
    wait(lambda:len(state()['peers'])==2,'remote tab edge split')
    wait(lambda:{tuple(p['pixel']) for p in state()['peers']}=={(10,50,90,255),(100,30,50,255)},'passive pixels after real drag')

    forbidden=owned/'split-draft-must-not-run'
    draft='touch '+shlex.quote(str(forbidden))
    driver.type('#input',draft)
    local_button=driver.execute("return '#'+Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden&&b.textContent==='Focus Shell 1').id")
    driver.type(local_button,'\ue007')
    wait(lambda:state()['writable'] and not state().get('remote'),'select local mixed pane')
    assert state()['draft']=='' and state()['nested']=='true'
    wait(lambda:{tuple(p['pixel']) for p in state()['peers']}=={(30,100,40,255),(100,30,50,255)},'both remote passive pixels')
    driver.type('#ssh-view-tab-list button:last-child','\ue007')
    wait(lambda:state()['writable'] and state().get('remote')=='aether-qa-two','return exact remote writer')
    assert state()['draft']==draft and not forbidden.exists()
    assert all(native['birth'](pid)==birth for pid,birth in [local,first,second])
    checkpoint=driver.execute("return JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1'))?.layout")
    assert checkpoint and checkpoint.get('tree') and len(checkpoint['views'])==3,checkpoint
    removed_catalog=next(view['catalogId'] for view in checkpoint['views'] if view['id']==checkpoint['active'])
    driver.close_terminal(keyboard=True)
    wait(lambda:native['birth'](second[0])!=second[1],'closed selected remote reaped')
    wait(lambda:state()['writable'] and state().get('remote')=='aether-qa','visible remote sibling selected after close')
    assert native['birth'](first[0])==first[1] and native['birth'](local[0])==local[1]
    checkpoint=driver.execute("return JSON.parse(localStorage.getItem('aether.mixed-workspace-layout.v1'))?.layout")
    assert checkpoint and len(checkpoint['views'])==2 and all(view.get('catalogId')!=removed_catalog for view in checkpoint['views']),checkpoint
    assert not forbidden.exists()

    print(json.dumps({'case':'PRODUCT.MIXED.SPLIT.NATIVE.001','result':'passed','local':local,'first':first,'second':second,
                      'checks':['equal native epochs','exact local and remote passive pixels','cross-axis nested geometry','passive native viewport resize','real remote drag and promotion','writer selection retains PTYs','isolated draft','stable mixed topology checkpoint','selected parked tab retains dormant tree','targeted close selects surviving sibling and updates checkpoint']}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path)
    parser.add_argument('helper',type=Path)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--compositor-libraries',type=Path)
    parser.add_argument('--runner-ssh-config',action='store_true')
    args=parser.parse_args()
    shared['exercise'](args.aether.resolve(strict=True),args.helper.resolve(strict=True),args.backend,args.compositor_libraries,
                       use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:exercise(driver,owned,args.backend))
