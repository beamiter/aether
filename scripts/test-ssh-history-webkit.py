#!/usr/bin/env python3
"""Real retained SSH history, Unicode search, projection, copy and view isolation."""
import argparse
import json
import os
import runpy
import shlex
import subprocess
from pathlib import Path

shared=runpy.run_path(str(Path(__file__).with_name('test-remote-project-webkit.py')))
native=shared['native']
wait=shared['wait']
NEEDLE='遠隔 🐍 café e\u0301'


def exercise(driver,owned,backend,legacy_navigation=False):
    def state():
        return driver.execute('''
          const output=document.querySelector('#history-output');
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,
            remote:document.querySelector('#ssh-view-tab-list [aria-current]')?.textContent,
            text:output.value,selected:output.value.slice(output.selectionStart,output.selectionEnd),
            context:output.value.slice(Math.max(0,output.selectionStart-6),output.selectionStart),
            find:document.querySelector('#history-find-status').textContent,
            label:document.querySelector('#history-label').textContent,
            search:!document.querySelector('#history-find-form').hidden,
            status:document.querySelector('#status').textContent};
        ''')

    def send(command):
        driver.type('#input',command)
        driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'SSH input receipt')

    def identity(name):
        receipt=owned/(name+'.pid')
        send('printf "%s" "$$" > '+shlex.quote(str(receipt)))
        wait(lambda:receipt.exists() and receipt.stat().st_size>0,'PTY identity '+name)
        return native['shell_identity'](receipt)

    def remote(alias):
        driver.type('#new-ssh-tab','\ue007')
        driver.clear('#ssh-terminal-host')
        driver.type('#ssh-terminal-host',alias)
        driver.type('#open-ssh','\ue007')
        wait(lambda:state()['writable'] and state().get('remote')==alias,'remote '+alias)

    supplementary_entries = []
    def search(query):
        wait(lambda:state()['search'],'negotiated SSH history v1 capability')
        driver.clear('#history-find-query')
        if any(ord(character) > 0xffff for character in query):
            # WebKitGTK SendKeys can abort/hang on supplementary scalars.
            # Keep the exact query and use a real native editable control route.
            if backend == 'wayland':
                window, ipc = shared['wayland_folder_window']('Aether', env)
                outer, client = window['rect'], window['window_rect']
                x = outer['x'] + client['x'] + client['width'] // 2
                y = outer['y'] + client['y'] + client['height'] // 2
                for action in [f'seat seat0 cursor set {x} {y}', 'seat seat0 cursor press button1', 'seat seat0 cursor release button1']:
                    subprocess.run(['swaymsg', '-s', str(ipc), action], env=env,
                                   stdout=subprocess.DEVNULL, check=True, timeout=4)
                driver.execute("document.querySelector('#history-find-query').focus()")
                subprocess.run(['wtype', '--', query], env=env, check=True, timeout=5)
            else:
                subprocess.run(['xclip', '-selection', 'clipboard', '-in'], input=query.encode('utf-8'), env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=3)
                driver.type('#history-find-query','\ue009v\ue000')
            wait(lambda:driver.execute("return document.querySelector('#history-find-query').value")==query,
                 'exact supplementary Unicode query entered natively')
            supplementary_entries.append(True)
        else:
            driver.type('#history-find-query',query)
            if driver.execute("return document.querySelector('#history-find-query').value")!=query:
                driver.execute("const input=document.querySelector('#history-find-query');input.value=arguments[0];input.dispatchEvent(new Event('input',{bubbles:true}))",[query])
        assert driver.execute("return document.querySelector('#history-find-query').value")==query
        driver.type('#history-find','\ue007')

    def select_remote(alias):
        selector=driver.execute("return '#ssh-view-tab-list [data-ssh-view=\"'+Array.from(document.querySelectorAll('#ssh-view-tab-list button')).find(b=>b.textContent===arguments[0]).dataset.sshView+'\"]'",[alias])
        driver.type(selector,'\ue007')
        wait(lambda:state()['writable'] and state().get('remote')==alias,'reactivate exact SSH view')

    env=os.environ.copy()
    if backend=='wayland':
        env['XDG_RUNTIME_DIR']=str(owned/'runtime')
        env['WAYLAND_DISPLAY']=next(p.name for p in (owned/'runtime').glob('wayland-*') if p.is_socket())
        clipboard_command=['wl-paste','--no-newline']
    else:
        clipboard_command=['xclip','-selection','clipboard','-o']
    def clipboard():
        result=subprocess.run(clipboard_command,env=env,capture_output=True,timeout=3,check=False)
        return result.stdout if result.returncode==0 else None

    driver.type('#open','\ue007')
    wait(lambda:state()['writable'],'local shell')
    local=identity('history-local')
    remote('aether-qa')
    first=identity('history-first')
    done=owned/'ssh-history-generated'
    producer=("import sys; n="+ascii(NEEDLE)+"; "
              "[sys.stdout.write((('\\x1b[48;2;17;33;49m'+('older ' if i==3500 else 'newer ')+n+'\\x1b[0m') if i in (3500,3900) else 'remote-row-%04d'%i)+'\\r\\n') for i in range(4200)]; "
              "sys.stdout.flush(); open("+repr(str(done))+",'w').write('ready')")
    send('stty -echo; /usr/bin/python3 -c '+shlex.quote(producer))
    wait(done.exists,'real SSH archive output')
    driver.type('#history-refresh','\ue007')
    wait(lambda:'remote-row-' in state()['text'],'projected SSH archive page')
    newest=state()['text']
    label=state()['label']
    driver.type('#history-older','\ue007')
    wait(lambda:state()['label']!=label,'older archived SSH page')
    assert state()['text']!=newest
    driver.type('#history-newer','\ue007')
    wait(lambda:state()['text']==newest,'newer archived SSH page')
    driver.type('#history-first','\ue007')
    wait(lambda:'remote-row-0000' in state()['text'] and 'archived rows 1–' in state()['label'],
         'first retained SSH archive page')
    driver.type('#history-latest','\ue007')
    wait(lambda:state()['text']==newest and driver.execute("""
        const view=document.querySelector('#history-viewport');
        return document.activeElement===view&&Math.abs(view.scrollHeight-view.clientHeight-view.scrollTop)<=1;
    """),'latest SSH archive row and restored focus')
    row=next(i for i,line in enumerate(state()['text'].splitlines()) if line.startswith('remote-row-'))
    driver.execute("const v=document.querySelector('#history-viewport');v.scrollIntoView({block:'center'});v.scrollTop=Math.max(0,(arguments[0]-1)*24)",[row])
    def selection_points():
        return driver.execute("""
          const c=document.querySelector('#history-canvas'),r=c.getBoundingClientRect(),row=arguments[0]-Number(c.dataset.firstRow);
          const top={x:Math.floor(r.left+6),y:Math.floor(r.top+row*24+12)};
          const end={x:top.x+5*12,y:top.y};
          return [top,end].every(p=>document.elementFromPoint(p.x,p.y)===c)?{top,end}:null;
        """,[row])
    points=wait(selection_points,'ordinary SSH projection selection endpoints')
    driver.command('POST','/actions',{'actions':[{'type':'pointer','id':'ssh-history-selection','parameters':{'pointerType':'mouse'},'actions':[
      {'type':'pointerMove','origin':'viewport','duration':0,**points['top']},{'type':'pointerDown','button':0},
      {'type':'pointerMove','origin':'viewport','duration':160,**points['end']},{'type':'pointerUp','button':0}]}]})
    driver.command('DELETE','/actions')
    wait(lambda:state()['selected']=='remote','ordinary projected archive selection')
    driver.type('#history-copy','\ue007')
    wait(lambda:clipboard()==b'remote','native verified ordinary non-search projection copy')
    # Count completed native search RPCs without logging any archive text.
    driver.execute("""
        const callbacks=window.__TAURI_INTERNALS__.callbacks, register=callbacks.set;
        const samples=window.sshHistorySamples=[];
        callbacks.set=function(id,handler) {
            return register.call(this,id,reply=>{
                if(['more','match','page_match','end'].includes(reply?.kind))
                    samples.push([reply.kind,reply.page_id,reply.position]);
                return handler(reply);
            });
        };
    """)
    try:
        # A lone oldest-row hit and a miss both traverse 4,200 numbered rows.
        sparse_requests=[]
        for query,match in [('remote-row-0000',True),('remote-row-absent',False)]:
            search(query)
            if match:
                wait(lambda:state()['selected']==query,'oldest sparse SSH match')
            else:
                wait(lambda:'No matches' in state()['find'],'sparse SSH miss')
            kinds=driver.execute('return window.sshHistorySamples.splice(0).map(row=>row[0]);')
            assert kinds[-1]==('match' if match else 'end') and all(k=='more' for k in kinds[:-1]),kinds
            sparse_requests.append(len(kinds))
        # Verify both the helper and retaining host can relay page receipts.
        search('remote-row-')
        wait(lambda:state()['selected']=='remote-row-','dense SSH match')
        for action,position in [('older',2),('newer',1)]:
            driver.type('#history-find-'+action,'\ue007')
            wait(lambda:f'Match {position} of ' in state()['find'],'dense SSH match '+action)
        samples=driver.execute('return window.sshHistorySamples')
        page=samples[0][1]
        if legacy_navigation:
            assert samples==[['match',None,1],['match',None,2],['match',None,1]],samples
            assert driver.execute("""
                return ['oldest','newest','whole-word'].every(
                  key=>document.querySelector('#history-find-'+key).disabled);
            """)
        else:
            assert page and samples==[['match',page,1],['page_match',page,2],['page_match',page,1]],samples
    finally:
        driver.execute('delete window.__TAURI_INTERNALS__.callbacks.set; delete window.sshHistorySamples;')
    driver.type('#history-find-regex','\ue00d')
    driver.type('#history-find-case','\ue00d')
    search('(?m)^OLD.*café e\u0301')
    try:
        wait(lambda:state()['selected']=='older '+NEEDLE,'case-insensitive regex over ANSI-colored retained SSH row')
    except AssertionError:
        print(json.dumps({'regex_state':state(),'controls':driver.execute("return {regex:document.querySelector('#history-find-regex').checked,matchCase:document.querySelector('#history-find-case').checked,query:document.querySelector('#history-find-query').value}")},ensure_ascii=False),flush=True)
        raise
    driver.type('#history-find-context','\ue007')
    wait(lambda:(view:=state())['selected']=='older '+NEEDLE and 'remote-row-3499' in view['text']
         and 'remote-row-3501' in view['text'],'surrounding rows at the original SSH match')
    driver.type('#history-copy','\ue007')
    wait(lambda:clipboard()==('older '+NEEDLE).encode(),'verified copy from a reflowed SSH result')
    driver.type('#history-find-regex','\ue00d')
    driver.type('#history-find-case','\ue00d')

    if not legacy_navigation:
        assert driver.execute("return !document.querySelector('#history-find-whole-word').disabled")
        driver.type('#history-find-whole-word','\ue00d')
        search('隔')
        wait(lambda:'No matches' in state()['find'],'a partial CJK word must not be a whole-word hit')
        whole='café e\u0301'
        search(whole)
        wait(lambda:state()['selected']==whole,'Unicode whole words including combining marks')
        driver.type('#history-copy','\ue007')
        wait(lambda:clipboard()==whole.encode(),'verified original whole-word UTF-8 bytes')
        driver.type('#history-find-whole-word','\ue00d')
    search(NEEDLE)
    try:
        wait(lambda:state()['selected']==NEEDLE and state()['context']=='newer ','latest Unicode SSH match')
    except AssertionError:
        value=state();value.pop('text',None)
        print(json.dumps({'literal_state':value,'controls':driver.execute("return {regex:document.querySelector('#history-find-regex').checked,matchCase:document.querySelector('#history-find-case').checked,query:document.querySelector('#history-find-query').value}")},ensure_ascii=False),flush=True)
        for filename in ['terminal-one.log','terminal-two.log','driver.log']:
            path=owned/filename
            if path.exists():
                print(filename+': '+path.read_text(errors='replace')[-4000:],flush=True)
        raise
    driver.type('#history-find-older','\ue007')
    wait(lambda:state()['selected']==NEEDLE and state()['context']=='older ','older Unicode match across archive pages')
    wait(lambda:driver.execute("return !document.querySelector('#history-find-newer').disabled"),'newer match action readiness')
    driver.type('#history-find-newer','\ue007')
    try:
        wait(lambda:state()['selected']==NEEDLE and state()['context']=='newer ','newer Unicode match')
    except AssertionError:
        value=state();value.pop('text',None)
        print(json.dumps({'newer_state':value,'controls':driver.execute("return {older:document.querySelector('#history-find-older').disabled,newer:document.querySelector('#history-find-newer').disabled,find:document.querySelector('#history-find').disabled}")},ensure_ascii=False),flush=True)
        raise
    def painted():
        return driver.execute('''
          const canvas=document.querySelector('#history-canvas');
          if(document.querySelector('#history-viewport').hidden||!canvas.width||!canvas.height)return false;
          const pixels=canvas.getContext('2d').getImageData(0,0,Math.min(canvas.width,320),Math.min(canvas.height,4096)).data;
          let count=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]===17&&pixels[i+1]===33&&pixels[i+2]===49&&pixels[i+3]===255)count++;
          return count>12;
        ''')
    wait(painted,'actual native SSH projected archive pixels')
    if not legacy_navigation:
        for action,position,context in [('oldest',2,'older '),('newest',1,'newer ')]:
            driver.type('#history-find-'+action,'\ue007')
            wait(lambda:(view:=state())['context']==context and view['selected']==NEEDLE and
                 f'Match {position} of 2.' in view['find'],'exact SSH jump '+action)
            wait(painted,'painted SSH jump '+action)
    driver.type('#history-copy','\ue007')
    wait(lambda:clipboard()==NEEDLE.encode(),'verified Unicode SSH archive copy to OS clipboard')
    driver.type('#history-back-live','\ue007')
    forbidden=owned/'history-draft-must-not-run'
    draft='touch '+shlex.quote(str(forbidden))
    driver.type('#input',draft)
    remote('aether-qa-two')
    second=identity('history-second')
    send("printf 'SECOND_ONLY\\r\\n'")
    driver.type('#history-refresh','\ue007')
    search(NEEDLE)
    wait(lambda:'No matches' in state()['find'],'SSH archive isolation from equal numeric epoch')
    if not legacy_navigation:
        def visible(marker):
            driver.type('#copy-visible','\ue007')
            return marker in state()['text']

        send("stty -echo; printf '\\033[3J\\033[2J\\033[HEDGE_%s\\r\\n' EMPTY")
        wait(lambda:visible('EDGE_EMPTY'),'empty archive marker on second SSH screen')
        driver.type('#history-first','\ue007')
        wait(lambda:'no archived rows' in state()['label'] and not state()['text'],'empty second SSH archive')
        command="for i in range(10560): print('edge-row-%05d'%i)"
        send('/usr/bin/python3 -c '+shlex.quote(command))
        wait(lambda:visible('edge-row-10559'),'last SSH marker before eviction check')
        driver.type('#history-first','\ue007')
        wait(lambda:'archived rows 1–' in state()['label'] and ' of 10000 ' in state()['label'],
             'bounded 10,000-row archive after SSH rollover')
        beginning=state()['text'].splitlines()[0]
        assert beginning.startswith('edge-row-') and 0<int(beginning[9:])<10560-10000, beginning

        def cross_window(down):
            def visible_row():
                return driver.execute(r"""
                    const grid=document.getElementById('history-viewport');
                    const rows=document.getElementById('history-output').value.split('\n');
                    const height=parseFloat(document.documentElement.style.getPropertyValue('--terminal-cell-height'))||24;
                    const index=Math.floor(grid.scrollTop/height);
                    return {text:rows[index],stride:Math.floor(grid.clientHeight/height)-1,
                      focused:document.activeElement===grid};
                """)

            driver.execute("""
                const grid=document.getElementById('history-viewport');
                grid.scrollTop=arguments[0]?grid.scrollHeight:0;
            """,[down])
            before=visible_row()
            assert before['focused'] and before['stride']>0 and before['text'].startswith('edge-row-'),before
            expected=int(before['text'][9:])+(1 if down else -1)*before['stride']
            driver.keys('\ue00f' if down else '\ue00e')
            driver.command('DELETE','/actions')
            wait(lambda:(view:=visible_row())['focused'] and view['text']==f'edge-row-{expected:05}',
                 'Page Down crossed the first SSH window' if down else 'Page Up crossed the last SSH window')

        cross_window(True)
        driver.type('#history-latest','\ue007')
        wait(lambda:'–10000 of 10000 ' in state()['label'],'newest page after SSH rollover')
        ending=state()['text'].splitlines()[-1]
        assert ending.startswith('edge-row-') and int(ending[9:])==int(beginning[9:])+9999, (beginning,ending)
        cross_window(False)
    driver.type('#history-back-live','\ue007')
    driver.type('#return-to-local-view','\ue007')
    wait(lambda:state()['writable'] and not state().get('remote'),'return to local view')
    assert state()['draft']==''
    select_remote('aether-qa')
    assert state()['draft']==draft and not forbidden.exists()
    driver.type('#history-refresh','\ue007')
    search(NEEDLE)
    wait(lambda:state()['selected']==NEEDLE,'retained SSH history after park/reactivate/local switch')
    driver.type('#history-copy','\ue007')
    wait(lambda:clipboard()==NEEDLE.encode(),'verified copy after SSH owner rotation')
    assert len({local,first,second})==3
    assert all(native['birth'](pid)==birth for pid,birth in [local,first,second])
    assert not forbidden.exists()
    assert supplementary_entries, 'supplementary query path was not exercised'
    checks=['negotiated exact helper history v1','4200 real PTY rows','older/newer projected pages',
            'ordinary non-search projected selection copy','case-insensitive ANSI-row regex','verified copy in context',
            'Unicode search across archive pages','actual archive canvas pixels','verified OS clipboard',
            'equal remote epoch isolation','park/reactivate/local switch preserves PTYs and draft']
    if legacy_navigation:
        checks.append('full responses and unavailable controls with an older helper or owner')
    else:
        checks.extend(['same-page SSH receipts','Unicode whole words and combining marks','oldest/newest jumps and exact total',
                       'empty archive and exact retained endpoints after 10560 rows on a second SSH PTY',
                       'Page Down and Page Up cross both retained SSH archive window edges'])
    print(json.dumps({'sparse_search_requests':sparse_requests,'supplementary_query_native_entries':len(supplementary_entries),
                      'case':'PRODUCT.SSH.HISTORY.NATIVE.001','result':'passed','backend':backend,
                      'local':local,'first':first,'second':second,'checks':checks}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aether',type=Path)
    parser.add_argument('helper',type=Path)
    parser.add_argument('--backend',choices=['x11','wayland'],default='x11')
    parser.add_argument('--compositor-libraries',type=Path)
    parser.add_argument('--runner-ssh-config',action='store_true')
    parser.add_argument('--legacy-navigation',action='store_true',
                        help='expect projected history v1 without history navigation at the relay or owner')
    args=parser.parse_args()
    shared['exercise'](args.aether.resolve(strict=True),args.helper.resolve(strict=True),args.backend,args.compositor_libraries,
                       use_runner_config=args.runner_ssh_config,
                       terminal_flow=lambda driver,owned:exercise(driver,owned,args.backend,args.legacy_navigation))
