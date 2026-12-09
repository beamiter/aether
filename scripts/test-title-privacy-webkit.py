#!/usr/bin/env python3
"""Native mixed-group title privacy: chrome, search, confirmation, restart and reveal."""
import argparse
import json
import os
import runpy
import shlex
import subprocess
from pathlib import Path

HERE=Path(__file__).resolve().parent
BASE=runpy.run_path(str(HERE/'test-workspace-group-actions-webkit.py'))
shared=BASE['shared'];native=BASE['native'];wait=BASE['wait']
SECRETS=['CONFIDENTIAL-GROUP-雪','CONFIDENTIAL-LOCAL-雪','aether-qa']


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.TITLE.PRIVACY.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities=[]
    def state():
        return driver.execute(r'''return {writable:!document.querySelector('#input').disabled,
        private:document.querySelector('#workspace-group-private-title')?.getAttribute('aria-pressed'),
        groups:Array.from(document.querySelectorAll('#workspace-group-tab-list [data-group-id]'),b=>({id:b.dataset.groupId,current:b.getAttribute('aria-current')==='true',text:b.textContent})),
        chrome:Array.from(document.querySelectorAll('#workspace-group-tabs,#local-tabs,#ssh-view-tabs,#active-pane-heading,[id^=focus-preview-pane-],#split-pane-source,#terminal-tab-picker,#terminal-close-review,#status,#local-tab-status,#ssh-terminal-status')).filter(e=>e.getClientRects().length).map(e=>e.innerText+' '+(e.title||'')+' '+(e.getAttribute('aria-label')||'')+' '+Array.from(e.querySelectorAll('[title],[aria-label]'),b=>(b.title||'')+' '+(b.getAttribute('aria-label')||'')).join(' ')).join('\n'),
        picker:Array.from(document.querySelectorAll('#terminal-tab-picker-results button'),b=>b.textContent),
        review:document.querySelector('#terminal-close-review').open};''')
    def checkpoint():return driver.execute("return JSON.parse(localStorage.getItem('aether.workspace-tab-groups.v2')).layout")
    def receipt(name):
        path=owned/(name+'.pid');driver.type('#input','stty -echo; printf "%s" "$$" > '+shlex.quote(str(path)));driver.type('#send','\ue007')
        wait(lambda:path.exists() and path.stat().st_size,'kernel shell identity');value=native['shell_identity'](path);identities.append(value);return value
    def clean():
        actual=state()['chrome']
        assert all(secret not in actual for secret in SECRETS),actual
    def select(group):
        driver.type('#workspace-group-tab-list [data-group-id='+json.dumps(group)+']','\ue007')
        wait(lambda:any(g['id']==group and g['current'] for g in state()['groups']),'group selected')
    def search(query,expected):
        driver.click('#find-terminal-tab');wait(lambda:driver.execute("return document.querySelector('#terminal-tab-picker').open"),'picker open');driver.clear('#terminal-tab-picker-query');driver.type('#terminal-tab-picker-query',query)
        wait(lambda:bool(state()['picker'])==expected,'privacy-aware picker query '+query);clean()
        driver.click('#terminal-tab-picker-close');wait(lambda:not driver.execute("return document.querySelector('#terminal-tab-picker').open"),'picker closed')
    def parked_privacy_menu(group, *, tab_away=False):
        driver.execute("document.querySelector('#workspace-group-tab-list [data-group-id='+JSON.stringify(arguments[0])+']').focus()",[group])
        if args.backend=='wayland':
            runtime=owned/'runtime';display=next(p.name for p in runtime.glob('wayland-*') if p.is_socket())
            subprocess.run(['wtype','-M','shift','-k','F10','-m','shift'],env=dict(os.environ,XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=display),check=True,timeout=5)
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'privacy-menu','actions':[
                {'type':'keyDown','value':'\ue008'},{'type':'keyDown','value':'\ue03a'},
                {'type':'keyUp','value':'\ue03a'},{'type':'keyUp','value':'\ue008'}]}]})
        wait(lambda:driver.execute("return !document.querySelector('#workspace-tab-title-menu').hidden"),'parked tab context menu')
        if tab_away:
            driver.type('#workspace-tab-title-menu-toggle','\ue004')
            wait(lambda:driver.execute('''const menu=document.querySelector('#workspace-tab-title-menu');
                return menu.hidden && document.activeElement!==document.body && !menu.contains(document.activeElement);'''),
                'Tab moves focus away and dismisses the parked tab context menu')
            return
        driver.click('#workspace-tab-title-menu-toggle')
    try:
        driver.type('#open','\ue007');wait(lambda:state()['writable'],'local shell');receipt('local')
        epoch=driver.execute("return document.querySelector('#local-tab-list [aria-current=true]').dataset.epoch")
        driver.type('#local-tab-rename-open','\ue007');driver.type('#local-tab-rename [name=title]',SECRETS[1]);driver.type('#local-tab-rename button[type=submit]','\ue007')
        driver.type('#new-ssh-tab','\ue007');driver.clear('#ssh-terminal-host');driver.type('#ssh-terminal-host',SECRETS[2]);driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'],'SSH shell');remote=receipt('remote')
        assert driver.execute("const s=document.querySelector('#split-pane-source');s.value=arguments[0];return s.value===arguments[0]",[epoch])
        driver.type('#split-tab-columns','\ue007')
        driver.type('#workspace-group-rename-open','\ue007');driver.type('#workspace-group-rename [name=title]',SECRETS[0]);driver.type('#workspace-group-rename-save','\ue007')
        group=next(g['id'] for g in state()['groups'] if g['current'])
        driver.type('#workspace-group-private-title','\ue007');wait(lambda:state()['private']=='true','direct privacy control');clean()
        wait(lambda:next(g for g in checkpoint()['groups'] if g['id']==group).get('metadata',{}).get('privateTitle') is True,'privacy persisted')
        # Rename must not expose the stored title while privacy is enabled.
        rename_available=driver.execute("const b=document.querySelector('#workspace-group-rename-open');return !b.disabled&&b.getClientRects().length>0")
        if rename_available:
            driver.type('#workspace-group-rename-open','\ue007')
            assert driver.execute("return document.querySelector('#workspace-group-rename [name=title]').value")!=SECRETS[0]
            driver.type('#workspace-group-rename-cancel','\ue007')
        else:
            assert driver.execute("return document.querySelector('#workspace-group-rename').hidden")
        # Park the private mixed group behind an independent local group.
        local_button=driver.execute("return '#'+Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden).id")
        driver.type(local_button,'\ue007');wait(lambda:state()['writable'],'local member writer')
        driver.type('#new-local-tab','\ue007');wait(lambda:state()['writable'],'independent group');receipt('parked-survivor');clean()
        survivor=next(g['id'] for g in state()['groups'] if g['current'])
        parked_privacy_menu(group,tab_away=True);clean()
        assert next(g['id'] for g in state()['groups'] if g['current'])==survivor
        parked_privacy_menu(group)
        wait(lambda:SECRETS[0] in state()['chrome'],'parked tab explicit reveal')
        assert next(g['id'] for g in state()['groups'] if g['current'])==survivor
        parked_privacy_menu(group);clean()
        assert next(g['id'] for g in state()['groups'] if g['current'])==survivor
        for secret in SECRETS:search(secret,False)
        search('Private',True)
        select(group);clean()
        driver.type('#workspace-group-close','\ue007');wait(lambda:state()['review'],'private group close review');clean()
        driver.type('#terminal-close-cancel','\ue007');wait(lambda:not state()['review'],'private close Cancel')
        assert all(native['birth'](pid)==birth for pid,birth in identities)
        before=checkpoint();evidence['before_restart']=before
        with BASE['window_fixture']['window_controls'](owned,args.backend) as controls:
            named,request,respond=controls;request(wait(lambda:named('Aether'),'native window'))
            respond(wait(lambda:named('Close Aether'),'native close review'),True)
            wait(lambda:named('Aether') is None,'native process closed');driver.close()
            assert native['birth'](remote[0])==remote[1]
            driver.open(args.aether);wait(lambda:native['opened_page'](driver),'fresh native page')
            assert checkpoint()['groups']==before['groups']
            driver.type('#restore-local-layout','\ue007');wait(lambda:len(state()['groups'])==2 and any(g['id']==group for g in state()['groups']),'explicit complete group restore');clean()
            select(group);wait(lambda:state()['private']=='true','restored privacy');clean()
            driver.type('#workspace-group-private-title','\ue007');wait(lambda:state()['private']=='false','explicit reveal')
            wait(lambda:SECRETS[0] in state()['chrome'] and SECRETS[2] in state()['chrome'],'original titles and alias restored')
            evidence.update(restart=True,reveal=True,parked_redaction=True,parked_context_without_activation=True,context_tab_away_dismissed=True,picker_no_secret_match=True,confirmation_redacted=True)
            # Close remote explicitly, then retire remaining local fixture processes.
            remote_heading=driver.execute("const b=Array.from(document.querySelectorAll('[id^=focus-preview-pane-]')).find(b=>!b.closest('section').hidden&&(b.textContent.includes('aether-qa')||b.textContent.includes('SSH')));return b?'#'+b.id:null")
            if remote_heading:driver.type(remote_heading,'\ue007')
            wait(lambda:driver.execute("return !!document.querySelector('#ssh-view-tab-list [aria-current=true]')"),'restored remote selected for cleanup')
            driver.close_terminal();wait(lambda:native['birth'](remote[0])!=remote[1],'owned remote closed')
            request(wait(lambda:named('Aether'),'native window cleanup'))
            outcome=wait(lambda:named('Close Aether') or (named('Aether') is None and 'closed'),'native cleanup result')
            if outcome!='closed':respond(outcome,True)
            wait(lambda:named('Aether') is None,'cleanup complete')
            evidence['webdriver_cleanup']=driver.close_after_native_window_closed(lambda:named('Aether') is None)
        evidence['result']='passed'
    except Exception:
        try:evidence.update(state=state(),checkpoint=checkpoint())
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        args.output.mkdir(parents=True,exist_ok=True)
        (args.output/'failure.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(evidence,ensure_ascii=False),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256
    shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,
        terminal_flow=lambda driver,owned:exercise(driver,owned,args),accessibility=args.backend=='wayland')
    assert BASE['digest'](args.aether)==args.sha256
