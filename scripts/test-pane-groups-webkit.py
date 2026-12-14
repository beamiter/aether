#!/usr/bin/env python3
"""Actual independent mixed/local pane groups, remembered focus, ratios and restore."""
import argparse
import hashlib
import json
import runpy
import shlex
from pathlib import Path

HERE=Path(__file__).resolve().parent
shared=runpy.run_path(str(HERE/'test-remote-project-webkit.py'))
window_fixture=runpy.run_path(str(HERE/'test-window-close-webkit.py'))
native=shared['native']
wait=shared['wait']
COLORS={'local1':[12,36,72,255],'ssh':[96,24,48,255],
        'local2':[24,96,48,255],'local3':[64,48,96,255],'parked':[104,72,16,255]}

def digest(path):
    result=hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):result.update(chunk)
    return result.hexdigest()

def restored_groups_ready(snapshot,marked_group):
    # Counts appear while restoreWorkspace is still populating temporary groups.
    # The saved metadata is committed only after the remote receipts/refocus.
    return (len(snapshot['groups'])==3 and len(snapshot['locals'])==4 and len(snapshot['remotes'])==1
            and any(group['id']==marked_group and 'Release panes' in group['text'] and '★' in group['text']
                    for group in snapshot['groups']))


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.PANE.GROUPS.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    identities={}
    terminals={}
    def state():
        return driver.execute('''
          const geometry=['--pane-x','--pane-y','--pane-width','--pane-height'];
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            status:document.querySelector('#status').textContent,health:document.querySelector('#health').textContent,
            groups:Array.from(document.querySelectorAll('#workspace-group-tab-list button[data-group-id]'),button=>({
              id:button.dataset.groupId,key:button.dataset.paneKey,current:button.getAttribute('aria-current')==='true',text:button.textContent})),
            locals:Array.from(document.querySelectorAll('#local-tab-list button[data-epoch]'),button=>({
              epoch:button.dataset.epoch,current:button.getAttribute('aria-current')==='true',text:button.textContent})),
            remotes:Array.from(document.querySelectorAll('#ssh-view-tab-list button[data-ssh-view]'),button=>({
              id:button.dataset.sshView,current:button.getAttribute('aria-current')==='true',text:button.textContent})),
            panes:Array.from(document.querySelectorAll('#active-pane,#peer-pane,section[id^="preview-pane-"]'))
              .filter(pane=>!pane.hidden&&pane.getClientRects().length).map(pane=>({id:pane.id,active:pane.id==='active-pane',
                label:pane.querySelector('button')?.textContent,
                geometry:geometry.map(name=>pane.style.getPropertyValue(name)),
                pixel:Array.from(pane.querySelector('canvas').getContext('2d').getImageData(2,2,1,1).data)}))};
        ''')
    def saved():
        return driver.execute("return JSON.parse(localStorage.getItem('aether.workspace-tab-groups.v2')||'null')?.layout??null;")
    def group():
        return next((item for item in state()['groups'] if item['current']),{'id':None,'key':None})
    def group_record(identity):
        checkpoint=saved()
        return next((item for item in checkpoint['groups'] if item['id']==identity),None) if checkpoint else None
    def assert_alive():
        assert all(native['birth'](pid)==birth for pid,birth in identities.values()),identities
    def geometry():
        return sorted(pane['geometry'] for pane in state()['panes'])
    def painted(names):
        return sorted(pane['pixel'] for pane in state()['panes'])==sorted(COLORS[name] for name in names)
    def send(name,color):
        wait(lambda:state()['writable'],'selected pane is writable')
        receipt=owned/(name+'.pid');tty=owned/(name+'.tty')
        red,green,blue=color[:3]
        command=(f"stty -echo; printf '\\033[2J\\033[H\\033[48;2;{red};{green};{blue}m%20s\\033[0m\\r\\n' ''; "
                 +'printf "%s" "$$" > '+shlex.quote(str(receipt))+'; tty > '+shlex.quote(str(tty)))
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size>0 and tty.exists() and tty.stat().st_size>0,'exact shell identity '+name)
        wait(lambda:state()['writable'] and not state()['draft'],'settled input '+name)
        identity=native['shell_identity'](receipt);assert identity[1] is not None
        terminals[name]=tty.read_text().strip()
        assert str(Path(f'/proc/{identity[0]}/fd/0').readlink())==terminals[name]
        return identity
    def new_local(name,color):
        driver.type('#open' if not state()['locals'] and not state()['remotes'] else '#new-local-tab','\ue007')
        wait(lambda:state()['writable'] and any(item['current'] for item in state()['locals']),'new local pane')
        epoch=next(item['epoch'] for item in state()['locals'] if item['current'])
        identities[name]=send(name,color)
        return epoch
    def choose(identity,names,writable=True):
        selector='#workspace-group-tab-list button[data-group-id='+json.dumps(identity)+']'
        driver.type(selector,'\ue007')
        wait(lambda:any(item['current'] and item['id']==identity for item in state()['groups']),'primary group selection')
        wait(lambda:len(state()['panes'])==len(names),'only selected group panes are visible')
        if writable:wait(lambda:state()['writable'],'selected group writer ready')
        wait(lambda:painted(names),'selected group exact retained pixels')
        assert_alive()
    def focus(label,writable=True):
        current=next(pane for pane in state()['panes'] if pane['active'])
        if current['label']!=label:
            selector=driver.execute('''
              const button=Array.from(document.querySelectorAll('#focus-peer-pane,[id^="focus-preview-pane-"]'))
                .find(item=>!item.closest('section').hidden&&item.textContent===`Focus ${arguments[0]}`);
              return button?'#'+button.id:null;
            ''',[label])
            assert selector,{'wanted':label,'state':state()}
            driver.type(selector,'\ue007')
        wait(lambda:next(pane for pane in state()['panes'] if pane['active'])['label']==label,'exact split member focus')
        if writable:wait(lambda:state()['writable'],'focused member writer')
    def palette(label):
        driver.type('#command-palette-open','\ue007');driver.clear('#command-palette-query');driver.type('#command-palette-query',label)
        wait(lambda:driver.execute("return Array.from(document.querySelectorAll('#command-palette-results button')).filter(button=>button.getAttribute('aria-disabled')!=='true').length===1;"),'one available pane command')
        driver.type('#command-palette-query','\ue007')
        wait(lambda:not driver.execute("return document.querySelector('#command-palette').open;"),'pane command completed')
    def resize_group(axis,steps):
        active=next(pane for pane in state()['panes'] if pane['active'])
        index=0 if axis=='columns' else 1
        first=float(active['geometry'][index].rstrip('%') or '0')==0
        direction=('right' if first else 'left') if axis=='columns' else ('down' if first else 'up')
        for _ in range(steps):palette('Resize pane '+direction)
        wait(lambda:group_record(group()['id']) and group_record(group()['id'])['tree'].get('share')!=500,'non-default group ratio persisted')
    def drag_top(source,target):
        point=driver.execute('''
          const source=document.querySelector(arguments[0]),target=document.querySelector(arguments[1]);
          source.scrollIntoView({block:'center'});
          const a=source.getBoundingClientRect(),b=target.getBoundingClientRect();
          const point={x:Math.round(a.left+a.width/2),y:Math.round(a.top+a.height/2),
            endX:Math.round(b.left+b.width/2),endY:Math.round(b.top+Math.min(12,b.height/10))};
          return {...point,width:innerWidth,height:innerHeight,
            sourceHit:document.elementFromPoint(point.x,point.y)?.outerHTML?.slice(0,300),
            targetHit:document.elementFromPoint(point.endX,point.endY)?.outerHTML?.slice(0,300),
            sourceVisible:source.contains(document.elementFromPoint(point.x,point.y)),
            sourceDisabled:source.disabled,sourceKey:source.dataset.paneDragSource,sourceKind:source.dataset.paneDragKind};
        ''',[source,target])
        evidence['drag']=point
        print(json.dumps({'drag':point}),flush=True)
        assert point['sourceVisible'],point
        assert 0<=point['x']<point['width'] and 0<=point['endX']<point['width'] and 0<=point['y']<point['height'] and 0<=point['endY']<point['height'],point
        driver.command('POST','/actions',{'actions':[{'type':'pointer','id':'group-drag','parameters':{'pointerType':'mouse'},'actions':[
            {'type':'pointerMove','duration':0,'x':point['x'],'y':point['y']},{'type':'pointerDown','button':0},{'type':'pause','duration':50},
            {'type':'pointerMove','duration':350,'x':point['endX'],'y':point['endY']},{'type':'pause','duration':100},{'type':'pointerUp','button':0}]}]})
        driver.command('DELETE','/actions')
    def shutdown(controls,locals_to_stop):
        named,request,respond=controls
        window=wait(lambda:named('Aether'),'owned native application window')
        request(window)
        dialog=wait(lambda:named('Close Aether'),'native local-work close confirmation')
        respond(dialog,True)
        wait(lambda:named('Aether') is None,'native application closed')
        wait(lambda:all(native['birth'](pid)!=birth for pid,birth in locals_to_stop),'old local PTYs ended')
        driver.close()
    try:
        driver.command('POST','/window/rect',{'width':1380,'height':1000})
        local1=new_local('local1',COLORS['local1'])
        driver.type('#new-ssh-tab','\ue007');driver.clear('#ssh-terminal-host');driver.type('#ssh-terminal-host','aether-qa');driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and any(item['current'] for item in state()['remotes']),'new SSH pane')
        identities['ssh']=send('ssh',COLORS['ssh'])
        assert driver.execute("const s=document.querySelector('#split-pane-source');s.value=arguments[0];return s.value===arguments[0];",[local1])
        driver.type('#split-tab-columns','\ue007')
        wait(lambda:len(state()['panes'])==2 and len(state()['groups'])==1,'mixed pair is one primary group')
        wait(lambda:painted(['local1','ssh']),'mixed group pixels')
        resize_group('columns',3);group_a=group()['id'];a_geometry=geometry()
        draft_a='touch '+shlex.quote(str(owned/'group-a-draft-forbidden'));driver.type('#input',draft_a)
        focus('Shell '+local1)
        local2=new_local('local2',COLORS['local2'])
        local3=new_local('local3',COLORS['local3'])
        drag_top('#workspace-group-tab-list button[data-pane-key='+json.dumps(local2)+']','#active-pane')
        wait(lambda:len(state()['panes'])==2 and len(state()['groups'])==2,'tab drag creates independent second group')
        wait(lambda:painted(['local2','local3']),'second group pixels')
        resize_group('rows',2);group_b=group()['id'];b_geometry=geometry()
        focus('Shell '+local2);b_active=group()['key']
        driver.type('#workspace-group-rename-open','\ue007')
        driver.type('#workspace-group-rename input[name="title"]','Release panes')
        driver.type('#workspace-group-rename-save','\ue007')
        driver.type('#workspace-group-mark','\ue007')
        draft_b='touch '+shlex.quote(str(owned/'group-b-draft-forbidden'));driver.type('#input',draft_b)
        local4=new_local('parked',COLORS['parked']);group_c=group()['id']
        wait(lambda:len(state()['groups'])==3 and len(state()['panes'])==1,'parked third group stays independent')
        assert len(state()['locals'])==4 and len(state()['remotes'])==1
        assert len(set(identities.values()))==5
        choose(group_a,['local1','ssh']);assert group()['key']==local1 and state()['draft']=='';assert geometry()==a_geometry
        focus('Shell '+local1);assert send('local1-again',COLORS['local1'])==identities['local1']
        assert terminals['local1-again']==terminals['local1']
        focus('aether-qa');assert state()['draft']==draft_a;a_active=group()['key']
        choose(group_b,['local2','local3']);assert state()['draft']==draft_b
        assert group()['key']==b_active and geometry()==b_geometry
        driver.clear('#input');assert send('local2-again',COLORS['local2'])==identities['local2']
        assert terminals['local2-again']==terminals['local2']
        driver.type('#input',draft_b)
        choose(group_c,['parked']);assert group()['key']==local4 and len(state()['panes'])==1
        choose(group_a,['local1','ssh']);assert group()['key']==a_active and state()['draft']==draft_a
        checkpoint=wait(saved,'authority-free group checkpoint');assert len(checkpoint['groups'])==3 and len(checkpoint['views'])==5
        expected_groups=json.loads(json.dumps(checkpoint['groups']))
        assert {group['id'] for group in expected_groups}=={group_a,group_b,group_c}
        assert next(group['metadata'] for group in expected_groups if group['id']==group_b)=={'title':'Release panes','marked':True}
        assert group_record(group_a)['tree']['share']!=500 and group_record(group_b)['tree']['share']!=500
        assert all(not (owned/name).exists() for name in ['group-a-draft-forbidden','group-b-draft-forbidden'])
        evidence.update(before=identities.copy(),terminals=terminals.copy(),groups=expected_groups,group_ids=[group_a,group_b,group_c],
            active_leaf_keys=[a_active,b_active,local4],group_geometry=[a_geometry,b_geometry])
        if not args.no_restart:
            local_before=[identities[name] for name in ['local1','local2','local3','parked']]
            with window_fixture['window_controls'](owned,args.backend) as controls:
                shutdown(controls,local_before)
                assert native['birth'](identities['ssh'][0])==identities['ssh'][1]
                driver.open(args.aether);wait(lambda:native['opened_page'](driver),'fresh native page')
                assert not state()['groups'] and not state()['locals'] and not state()['remotes'] and not state()['writable']
                assert saved()['groups']==expected_groups
                driver.type('#restore-local-layout','\ue007')
                wait(lambda:restored_groups_ready(state(),group_b),'explicit complete group restore with saved title and mark')
                assert any(group['id']==group_b and 'Release panes' in group['text'] and '★' in group['text'] for group in state()['groups'])
                wait(lambda:group()['id']==group_a and len(state()['panes'])==2,'remembered mixed group restored')
                assert not state()['writable'] and state()['draft']==''
                assert geometry()==a_geometry
                wait(lambda:any(pane['active'] and pane['pixel']==COLORS['ssh'] for pane in state()['panes']),'same surviving SSH read-only pixels')
                assert native['birth'](identities['ssh'][0])==identities['ssh'][1]
                assert str(Path(f"/proc/{identities['ssh'][0]}/fd/0").readlink())==terminals['ssh']
                restored_ssh_label=state()['remotes'][0]['text']
                after={}
                for group_id,labels in [(group_a,[('local1','Shell '+local1)]),(group_b,[('local2','Shell '+local2),('local3','Shell '+local3)]),(group_c,[('parked','Shell '+local4)])]:
                    driver.type('#workspace-group-tab-list button[data-group-id='+json.dumps(group_id)+']','\ue007')
                    wait(lambda group_id=group_id:group()['id']==group_id,'restore group activation')
                    for name,label in labels:
                        focus(label);after[name]=send('restored-'+name,COLORS[name])
                        assert after[name]!=identities[name] and state()['draft']==''
                    if group_id==group_b:focus('Shell '+local2)
                assert len(set(after.values()))==4
                driver.type('#workspace-group-tab-list button[data-group-id='+json.dumps(group_a)+']','\ue007')
                wait(lambda:group()['id']==group_a,'return restored mixed group')
                focus(restored_ssh_label,writable=False);assert not state()['writable'] and state()['draft']==''
                assert native['birth'](identities['ssh'][0])==identities['ssh'][1]
                assert saved()['groups']==expected_groups
                assert all(not (owned/name).exists() for name in ['group-a-draft-forbidden','group-b-draft-forbidden'])
                driver.close_terminal();wait(lambda:native['birth'](identities['ssh'][0])!=identities['ssh'][1],'fixture SSH PTY explicitly closed')
                shutdown(controls,list(after.values()))
                evidence.update(after=after,explicit_restore=True,surviving_ssh_read_only=True,no_draft_replay=True)
        else:
            driver.close_terminal();wait(lambda:native['birth'](identities['ssh'][0])!=identities['ssh'][1],'fixture SSH close')
            with window_fixture['window_controls'](owned,args.backend) as controls:
                shutdown(controls,[identities[name] for name in ['local1','local2','local3','parked']])
        evidence['result']='passed';args.output.mkdir(parents=True,exist_ok=True)
        (args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)
    except Exception:
        args.output.mkdir(parents=True,exist_ok=True)
        try:evidence.update(state=state(),checkpoint=saved())
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        (args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n')
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--compositor-libraries',type=Path)
    parser.add_argument('--runner-ssh-config',action='store_true');parser.add_argument('--no-restart',action='store_true')
    args=parser.parse_args();args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True)
    assert digest(args.aether)==args.sha256
    shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,
        use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:exercise(driver,owned,args),
        accessibility=args.backend=='wayland')
    assert digest(args.aether)==args.sha256
