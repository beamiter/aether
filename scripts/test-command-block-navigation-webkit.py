#!/usr/bin/env python3
"""Real completed-card, failed and bookmarked navigation without PTY execution."""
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


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.COMMAND.BLOCK.NAVIGATION.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    def state():
        return driver.execute('''return {writable:!document.querySelector('#input').disabled,ready:!document.querySelector('#workflows').disabled,
        draft:document.querySelector('#input').value,hidden:document.querySelector('#command-block-panel').hidden,
        cards:Array.from(document.querySelectorAll('#command-block-list details'),c=>({sequence:c.dataset.sequence,revision:c.dataset.revision,
          command:c.querySelector('code').textContent,current:c.dataset.current==='true',bookmarked:c.dataset.bookmarked==='true'})),
        options:Array.from(document.querySelectorAll('#command-record-export-options input'),b=>({checked:b.checked,disabled:b.disabled})),
        status:document.querySelector('#command-block-status').textContent};''')
    def checkpoints():
        return {p.stem:json.loads(p.read_text()) for p in (owned/'data').rglob('completed-command-panes/*.json')}
    def ready():wait(lambda:state()['writable'] and state()['ready'],'trusted real jsh prompt')
    def send(command):
        ready();before={key:value['history']['next_sequence'] for key,value in checkpoints().items()}
        driver.type('#input',command);driver.type('#send','\ue007');wait(lambda:state()['writable'] and not state()['draft'],'input admitted')
        wait(lambda:any(value['history']['next_sequence']>before.get(key,0) for key,value in checkpoints().items()),'real completed command');ready()
    def refresh():
        if state()['hidden']:driver.type('#command-block-toggle','\ue007')
        driver.type('#command-block-refresh','\ue007')
        wait(lambda:bool(state()['cards']),'native completed-card snapshot')
    def selected():return next((c['sequence'] for c in state()['cards'] if c['current']),None)
    def select(sequence):
        selector='#command-block-list details[data-sequence='+json.dumps(sequence)+']'
        # WebDriver's center click on the whole summary can hit its Bookmark button.
        command=selector+' > summary > code.command-block-command'
        driver.click(command)
        wait(lambda:selected()==sequence,'selected exact completed card '+sequence)
        if not driver.execute("return document.querySelector(arguments[0]).open",[selector]):driver.click(command)
        wait(lambda:driver.execute("return document.querySelector(arguments[0]).open",[selector]),'selected card opened')
    def navigate(control,sequence):
        wait(lambda:not driver.execute("return document.querySelector(arguments[0]).disabled",['#command-block-'+control]),'navigation control enabled '+control)
        driver.click('#command-block-'+control);wait(lambda:selected()==sequence,'navigation '+control+' to '+sequence)
    def bookmark(sequence,desired):
        card=next(c for c in state()['cards'] if c['sequence']==sequence)
        if card['bookmarked']!=desired:
            if not driver.execute("return document.querySelector(arguments[0]).open",['#command-block-list details[data-sequence='+json.dumps(sequence)+']']):
                select(sequence)
            driver.click('#command-block-list details[data-sequence='+json.dumps(sequence)+'] .command-block-bookmark')
        wait(lambda:next(c for c in state()['cards'] if c['sequence']==sequence)['bookmarked']==desired,'native bookmark receipt')
    def chord(character,target='#ime-input'):
        driver.execute("document.querySelector(arguments[0]).focus()",[target])
        if args.backend=='wayland':
            runtime=owned/'runtime';display=next(p.name for p in runtime.glob('wayland-*') if p.is_socket())
            subprocess.run(['wtype','-M','ctrl','-k',{',':'comma','.':'period','a':'a'}[character],'-m','ctrl'],check=True,timeout=5,
                env=dict(os.environ,XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=display))
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'bookmark-navigation','actions':[
                {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':character},{'type':'keyUp','value':character},{'type':'keyUp','value':'\ue009'}]}]})
            driver.command('DELETE','/actions')
    def identity(name):
        pid=owned/(name+'.pid');tty=owned/(name+'.tty');cwd=owned/(name+'.cwd')
        send('printf "%s" "$$" > '+shlex.quote(str(pid))+'; tty > '+shlex.quote(str(tty))+'; pwd -P > '+shlex.quote(str(cwd)))
        pair=native['shell_identity'](pid);assert pair[1] is not None
        return {'pid':pair[0],'birth':pair[1],'tty':tty.read_text().strip(),'cwd':cwd.read_text().strip()}
    def unchanged(value):
        assert native['birth'](value['pid'])==value['birth']
        assert str(Path(f"/proc/{value['pid']}/fd/0").readlink())==value['tty']
        assert str(Path(f"/proc/{value['pid']}/cwd").readlink())==value['cwd']
    try:
        # Observational clones record accepted exact native attachments only.
        driver.execute('''const original=window.fetch.bind(window);window.fetch=(url,options)=>{
          const result=original(url,options);if(!String(url).endsWith('/local_command_blocks'))return result;
          return result.then(response=>response.clone().json().then(value=>{if(value.owner){const e=document.documentElement;
            e.dataset.fixtureNavigationOwners=JSON.stringify([...(JSON.parse(e.dataset.fixtureNavigationOwners||'[]')),value.owner]);}return response;},()=>response));};''')
        driver.type('#open-integrated','\ue007');ready();first=identity('first')
        epoch=driver.execute("return document.querySelector('#local-tab-list [aria-current=true]').dataset.epoch")
        commands=["printf 'NAV_ONE\\n'","sh -c 'printf NAV_FAIL_TWO; exit 3'","printf 'NAV_THREE\\n'",
                  "sh -c 'printf NAV_FAIL_FOUR; exit 4'","printf 'NAV_FIVE\\n'","printf 'NAV_SIX\\n'; seq 1 80"]
        for command in commands:send(command)
        refresh();wait(lambda:len(state()['cards'])==7,'seven exact real completed cards')
        cards=state()['cards'];sequences=[c['sequence'] for c in cards];assert sequences==['7','6','5','4','3','2','1'],sequences
        draft='touch '+shlex.quote(str(owned/'NAVIGATION_MUST_NOT_EXECUTE'));driver.type('#input',draft)
        before=checkpoints();select('7');navigate('previous','6');navigate('next','7')
        navigate('previous-failed','5');navigate('previous-failed','3');navigate('next-failed','5')
        select('7')
        output='#command-block-list details[data-sequence="7"] textarea'
        wait(lambda:driver.execute("const e=document.querySelector(arguments[0]);return e.scrollHeight>e.clientHeight",[output]),'long current output scrolls')
        navigate('bottom','7');wait(lambda:driver.execute("const e=document.querySelector(arguments[0]);return e.scrollTop>0&&Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop)<3",[output]),'bottom of current block')
        navigate('top','7');wait(lambda:driver.execute("return document.querySelector(arguments[0]).scrollTop===0",[output]),'top of same current block')
        driver.execute('''document.addEventListener('keydown',event=>{
          if(event.ctrlKey&&event.key.toLowerCase()==='a')document.documentElement.dataset.fixtureOutputSelect=JSON.stringify({
            trusted:event.isTrusted,prevented:event.defaultPrevented,target:event.target.tagName});
        });''')
        chord('a',output)
        output_key=wait(lambda:driver.execute("return JSON.parse(document.documentElement.dataset.fixtureOutputSelect||'null')"),'native output key reached the text control')
        assert output_key=={'trusted':True,'prevented':False,'target':'TEXTAREA'},output_key
        output_selected=driver.execute("const e=document.querySelector(arguments[0]);return e.selectionStart===0&&e.selectionEnd===e.value.length",[output])
        if args.backend=='x11':assert output_selected
        assert not any(option['checked'] for option in state()['options'])
        bookmark('2',True);bookmark('6',True);select('7')
        for expected in ['6','2','6']:
            chord(',');wait(lambda expected=expected:selected()==expected,'older bookmark wrap')
        chord('.');wait(lambda:selected()=='2','newer bookmark wrap');chord('.');wait(lambda:selected()=='6','newer bookmark next')
        bookmark('6',False);chord(',');wait(lambda:selected()=='2','unbookmark changes exact navigation candidates')
        chord(',');wait(lambda:selected()=='2','single-bookmark stable wrap')
        driver.click('#command-block-select-all');wait(lambda:len(state()['options'])==7 and all(o['checked'] for o in state()['options']),'select all exact retained command records')
        assert state()['draft']==draft and not (owned/'NAVIGATION_MUST_NOT_EXECUTE').exists()
        assert {k:v['history']['next_sequence'] for k,v in checkpoints().items()}=={k:v['history']['next_sequence'] for k,v in before.items()}
        unchanged(first)
        navigation_owners=driver.execute("return JSON.parse(document.documentElement.dataset.fixtureNavigationOwners||'[]')")
        assert navigation_owners and all(value==navigation_owners[0] for value in navigation_owners),navigation_owners
        # Another real PTY starts at the same numeric sequence: bookmark authority must remain pane-local.
        driver.type('#new-jsh-tab','\ue007');ready();second=identity('second');send("printf 'OTHER_PANE_ONLY\\n'")
        refresh();wait(lambda:len(state()['cards'])==2 and any('OTHER_PANE_ONLY' in c['command'] for c in state()['cards']),'second owner cards')
        assert not any(c['bookmarked'] for c in state()['cards'])
        select('2');chord(',');assert selected()=='2' and not any(c['bookmarked'] for c in state()['cards'])
        second_cards=state()['cards'];unchanged(first);unchanged(second)
        driver.type('#local-tab-list [data-epoch='+json.dumps(epoch)+']','\ue007');ready();refresh()
        wait(lambda:len(state()['cards'])==7 and any(c['command']==commands[-1] for c in state()['cards']),'original owner cards restored')
        assert state()['draft']==draft
        assert next(c for c in state()['cards'] if c['sequence']=='2')['bookmarked']
        assert not next(c for c in state()['cards'] if c['sequence']=='6')['bookmarked']
        select('7');chord(',');wait(lambda:selected()=='2','original pane bookmark restored')
        unchanged(first);unchanged(second);assert not (owned/'NAVIGATION_MUST_NOT_EXECUTE').exists()
        owners=driver.execute("return JSON.parse(document.documentElement.dataset.fixtureNavigationOwners||'[]')")
        unique={(owner['session'],owner['epoch']) for owner in owners};assert len(unique)==2,owners
        evidence.update(first=first,second=second,owners=owners,cards=cards,second_cards=second_cards,
          bookmark_wrap=True,failed_navigation=True,pane_isolation=True,unsent_draft_preserved=True,
          output_select_key_passed_through=True,output_text_selected=output_selected,result='passed')
        driver.clear('#input');driver.close_terminal();driver.close_terminal()
    except Exception:
        try:evidence.update(state=state(),checkpoints=checkpoints())
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        args.output.mkdir(parents=True,exist_ok=True);(args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--jsh',type=Path,required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);args.jsh=args.jsh.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256 and os.access(args.jsh,os.X_OK)
    with tempfile.TemporaryDirectory(prefix='aether-block-navigation-jsh-') as temporary:
        bin_dir=Path(temporary);(bin_dir/'jsh').symlink_to(args.jsh);previous={key:os.environ.get(key) for key in ['PATH','JSH_EXECUTION_JOURNAL']}
        os.environ['PATH']=str(bin_dir)+':'+os.environ.get('PATH','/usr/bin:/bin');os.environ['JSH_EXECUTION_JOURNAL']='1'
        try:shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:exercise(driver,owned,args))
        finally:
            for key,value in previous.items():
                if value is None:os.environ.pop(key,None)
                else:os.environ[key]=value
    assert BASE['digest'](args.aether)==args.sha256
