#!/usr/bin/env python3
"""Real jsh completed-command search: occurrences, Rust regex, Unicode and scopes."""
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
    evidence={'case':'PRODUCT.COMMAND.BLOCK.SEARCH.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256,'checks':[]}
    selectors={'case':'#command-block-match-case','regex':'#command-block-regex','word':'#command-block-whole-word','scope':'#command-block-scope',
               'failed':'#command-block-search-failed','bookmarked':'#command-block-search-bookmarked'}
    expected_options=dict(case=False,regex=False,word=False,scope='all',failed=False,bookmarked=False)
    def state():
        return driver.execute('''
          const active=document.activeElement;
          const selected=active?.tagName==='TEXTAREA'?active.value.slice(active.selectionStart,active.selectionEnd):document.getSelection()?.toString()??'';
          return {writable:!document.querySelector('#input').disabled,draft:document.querySelector('#input').value,ready:!document.querySelector('#workflows').disabled,
          status:document.querySelector('#command-block-search-status').textContent,
          submission:JSON.parse(document.documentElement.dataset.fixtureSearchSubmit||'null'),
          hits:Array.from(document.querySelectorAll('#command-block-matches li > button:first-child'),b=>b.textContent),
          previous:!document.querySelector('#command-block-match-previous').disabled,next:!document.querySelector('#command-block-match-next').disabled,
          selected,start:active?.selectionStart??null,end:active?.selectionEnd??null,
          cards:Array.from(document.querySelectorAll('#command-block-list details'),c=>({sequence:c.dataset.sequence,revision:c.dataset.revision,command:c.querySelector('code').textContent,output:c.querySelector('textarea')?.value??null}))};
        ''')
    def wayland_keys(*keys):
        runtime=owned/'runtime';display=next(p.name for p in runtime.glob('wayland-*') if p.is_socket())
        subprocess.run(['wtype',*keys],check=True,timeout=5,
            env=dict(os.environ,XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=display))
    def recall(older):
        if args.backend=='wayland':
            # The WebKitGTK Wayland driver reports Alt+arrow as Unidentified.
            wayland_keys('-M','alt','-k','Up' if older else 'Down','-m','alt')
        else:
            driver.type('#command-block-query','\ue00a'+('\ue013' if older else '\ue015')+'\ue000')
    def open_search():
        driver.execute("document.querySelector('#ime-input').focus()")
        if args.backend=='wayland':
            wayland_keys('-M','ctrl','-M','shift','-k','g','-m','shift','-m','ctrl')
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'block-search-opener','actions':[
                {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':'\ue008'},{'type':'keyDown','value':'g'},
                {'type':'keyUp','value':'g'},{'type':'keyUp','value':'\ue008'},{'type':'keyUp','value':'\ue009'}]}]})
            driver.command('DELETE','/actions')
        wait(lambda:driver.execute("return !document.querySelector('#command-block-panel').hidden&&!document.querySelector('#command-block-search').hidden&&document.activeElement.id==='command-block-query'"),'trusted Block Search shortcut')
    def checkpoint():
        files=list((owned/'data').rglob('completed-command-panes/*.json'))
        return json.loads(files[0].read_text()) if len(files)==1 else None
    def ready():wait(lambda:state()['writable'] and state()['ready'],'trusted integrated prompt')
    def send(command):
        ready();before=checkpoint();cursor=before['history']['next_sequence'] if before else 0
        driver.type('#input',command);driver.type('#send','\ue007')
        wait(lambda:state()['writable'] and not state()['draft'],'input admitted')
        wait(lambda:checkpoint() and checkpoint()['history']['next_sequence']>cursor,'completed command committed');ready()
    def toggle(name,enabled):
        selector=selectors[name]
        def checked():return driver.execute("return document.querySelector(arguments[0]).checked",[selector])
        # Selecting output scrolls the cards, and option changes reflow the
        # search panel. Send Space directly to the native checkbox.
        assert checked()==expected_options[name] and enabled!=expected_options[name],name
        driver.type(selector,'\ue00d')
        wait(lambda:checked()==enabled,f'{args.backend} search option {name}={enabled}')
        change=driver.execute("return JSON.parse(document.documentElement.dataset.fixtureSearchChange||'null')")
        assert change==dict(trusted=True,selector=selector,checked=enabled),change
        expected_options[name]=enabled
    def scope(value):
        # Native select-element keys preserve the real input/change path.
        driver.type(selectors['scope'],'\ue011')
        options=driver.execute("return Array.from(document.querySelector(arguments[0]).options,o=>o.value)",[selectors['scope']]);assert value in options,options
        for _ in range(options.index(value)):driver.type(selectors['scope'],'\ue015')
        driver.type(selectors['scope'],'\ue007')
        wait(lambda:driver.execute("return document.querySelector(arguments[0]).value",[selectors['scope']])==value,'scope choice')
        expected_options['scope']=value
    def search(query,count=None,error=False):
        # WebDriver Clear can leave the previous hits visible. Use the app's
        # clear-query action (not Reset), and submit while focus is in the field.
        driver.type('#command-block-query-clear','\ue007')
        driver.type('#command-block-query',query+'\ue007')
        def completed():
            row=state()
            if not row['submission'] or not row['status'] or row['status'].endswith('…'):return None
            return row
        row=wait(completed,'completed search '+query)
        receipt=row['submission']
        assert receipt==dict(trusted=True,query=query,options=expected_options),receipt
        evidence.setdefault('searches',[]).append(dict(**receipt,count=len(row['hits']),status=row['status']))
        if error:
            assert not row['hits'] and not row['previous'] and not row['next']
            assert any(word in row['status'].lower() for word in ['regex','regular expression','pattern']),row['status']
            return row
        total='1 match' if count==1 else f'{count} matches' if count else 'No matches'
        assert len(row['hits'])==count and row['status'].startswith(total+' in retained commands or captured output.'),evidence['searches'][-1]
        if count:
            driver.click('#command-block-matches li > button:first-child')
            wait(lambda:bool(state()['selected']),'precise selected result')
        return state()
    try:
        driver.execute("""
          const selectors=arguments[0],root=document.documentElement;
          const query=document.querySelector('#command-block-query');
          query.addEventListener('input',()=>delete root.dataset.fixtureSearchSubmit);
          query.form.addEventListener('change',event=>{
            if(event.target.type==='checkbox')root.dataset.fixtureSearchChange=JSON.stringify({
              trusted:event.isTrusted,selector:'#'+event.target.id,checked:event.target.checked
            });
          },true);
          query.form.addEventListener('submit',event=>{
            const options={};
            for(const [name,selector] of Object.entries(selectors)){
              const control=document.querySelector(selector);
              options[name]=name==='scope'?control.value:control.checked;
            }
            root.dataset.fixtureSearchSubmit=JSON.stringify({trusted:event.isTrusted,query:query.value,options});
          },true);
          const original=window.fetch.bind(window);window.fetch=(url,options)=>{
            const result=original(url,options);
            if(!String(url).endsWith('/local_command_blocks'))return result;
            return result.then(response=>response.clone().json().then(value=>{
              if(value.owner){const e=document.documentElement;e.dataset.fixtureBlockOwners=JSON.stringify([...(JSON.parse(e.dataset.fixtureBlockOwners||'[]')),value.owner]);}
              return response;
            },()=>response));
          };
        """,[selectors])
        driver.type('#open-integrated','\ue007');ready()
        pid=owned/'block-search.pid';tty=owned/'block-search.tty';cwd=owned/'block-search.cwd'
        send('printf "%s" "$$" > '+shlex.quote(str(pid))+'; tty > '+shlex.quote(str(tty))+'; pwd -P > '+shlex.quote(str(cwd)))
        identity=native['shell_identity'](pid);terminal=tty.read_text().strip();directory=cwd.read_text().strip()
        output='Needle needle NEEDLE\ncafé café_foo _café café2\n遠隔 遠隔_word word_word word\n'
        command='printf '+shlex.quote(output.replace('\n','\\n'))
        send(command);send('true COMMAND_ONLY_SENTINEL');send('false')
        open_search();driver.type('#command-block-refresh','\ue007')
        wait(lambda:any(c['command']==command for c in state()['cards']),'real output card loaded')
        cards=state()['cards'];scope('output')
        result=search('needle',3);assert result['selected']=='Needle',result
        offsets=[(result['start'],result['end'])]
        for expected in ['needle','NEEDLE']:
            driver.click('#command-block-match-next');wait(lambda expected=expected:state()['selected']==expected,'next repeated occurrence')
            offsets.append((state()['start'],state()['end']))
        assert len(set(offsets))==3 and not state()['next'];driver.click('#command-block-match-previous');wait(lambda:state()['selected']=='needle','previous occurrence')
        assert driver.execute("""
          const rows=Array.from(document.querySelectorAll('#command-block-matches li'));
          return rows.length===3 && rows.every((row,i)=>row.children.length===2 &&
            row.children[1].getAttribute('aria-label')?.endsWith('Line 1 · Column '+(1+7*i)) &&
            [...row.children].every(button=>button.tabIndex===(i===1?0:-1)));
        """),'bookmarks need distinct locations and only the active result pair should be in the Tab order'
        evidence['checks'].append('three_same_card_occurrences_default_case_insensitive_precise_ranges')
        toggle('case',True);assert search('needle',1)['selected']=='needle';toggle('case',False)
        toggle('regex',True);assert search('(?P<word>n[e]+dle)',3)['selected']=='Needle'
        invalid=search('[',error=True);evidence['invalid_status']=invalid['status']
        assert search('(?P<word>caf[é])',4)['selected']=='café';toggle('regex',False)
        toggle('word',True);assert search('café',1)['selected']=='café';assert search('遠隔',1)['selected']=='遠隔';assert search('word',1)['selected']=='word'
        toggle('word',False);assert len(search('café',4)['hits'])==4
        evidence['checks'].append('case_toggle_Rust_named_regex_invalid_stale_hits_Unicode_underscore_boundaries')
        search('COMMAND_ONLY_SENTINEL',0);scope('command');assert search('COMMAND_ONLY_SENTINEL',1)['selected']=='COMMAND_ONLY_SENTINEL'
        scope('output');search('COMMAND_ONLY_SENTINEL',0)
        assert native['birth'](identity[0])==identity[1]
        assert str(Path(f'/proc/{identity[0]}/fd/0').readlink())==terminal
        assert str(Path(f'/proc/{identity[0]}/cwd').readlink())==directory
        assert state()['cards']==cards,'search changed immutable completed records'
        scope('output');search('needle',3)
        sequence=next(c['sequence'] for c in state()['cards'] if c['command']==command)
        bookmark='#command-block-list details[data-sequence='+json.dumps(sequence)+'] .command-block-bookmark'
        driver.click('#command-block-matches > li:first-child > button:nth-child(2)')
        wait(lambda:driver.execute("return document.querySelector(arguments[0]).closest('details').dataset.bookmarked==='true'",[bookmark]),'bookmark native receipt')
        toggle('bookmarked',True);assert len(search('needle',3)['hits'])==3
        scope('command');search('COMMAND_ONLY_SENTINEL',0)
        toggle('bookmarked',False);toggle('failed',True)
        assert search('false',1)['selected']=='false';search('COMMAND_ONLY_SENTINEL',0)
        toggle('failed',False)
        evidence['checks'].append('bookmarked_only_native_metadata_and_failed_command_filter')
        scope('output');toggle('case',True);search('needle',1)
        driver.type('#command-block-query','\ue00c')
        wait(lambda:driver.execute("return document.querySelector('#command-block-panel').hidden"),'Escape closes Block Search')
        open_search()
        def intent():return driver.execute("return {query:document.querySelector('#command-block-query').value,case:document.querySelector('#command-block-match-case').checked,scope:document.querySelector('#command-block-scope').value}")
        wanted={'query':'needle','case':True,'scope':'output'};assert intent()==wanted,intent()
        driver.click('#command-block-refresh');wait(lambda:len(state()['hits'])==1,'refresh preserved exact search')
        assert intent()==wanted,intent()
        toggle('case',False);scope('command')
        draft={'query':'unsent 草稿','case':False,'scope':'command'}
        driver.clear('#command-block-query');driver.type('#command-block-query',draft['query'])
        # GTK may still be committing the last character. Wait for the live
        # scan without submitting the draft to the recall history.
        wait(lambda:intent()==draft and state()['status'].startswith('No matches ') and
             driver.execute("return document.activeElement.id==='command-block-query'"),'committed search draft')
        recall(True)
        wait(lambda:intent()==wanted and len(state()['hits'])==1,'Alt+Up restored the submitted search and options')
        recall(False)
        wait(lambda:intent()==draft,'Alt+Down restored the draft')
        evidence['checks'].append('Alt_arrows_recall_exact_options_keep_unsubmitted_draft')
        driver.click('#command-block-search-reset');wait(lambda:len(state()['hits'])>=4,'empty-query completed-command browse')
        assert intent()=={'query':'','case':False,'scope':'all'},intent()
        evidence['checks'].append('Escape_reopen_refresh_preserve_intent_explicit_reset_browses')
        assert native['birth'](identity[0])==identity[1] and str(Path(f'/proc/{identity[0]}/cwd').readlink())==directory
        owners=wait(lambda:driver.execute("return JSON.parse(document.documentElement.dataset.fixtureBlockOwners||'[]')"),'authoritative block snapshot owner')
        driver.type('#command-block-refresh','\ue007')
        wait(lambda:len(driver.execute("return JSON.parse(document.documentElement.dataset.fixtureBlockOwners||'[]')"))>len(owners),'final authoritative snapshot')
        owners=driver.execute("return JSON.parse(document.documentElement.dataset.fixtureBlockOwners||'[]')")
        assert all(value==owners[0] for value in owners),owners
        evidence['owner']=owners[0]
        evidence.update(shell_identity=identity,shell_tty=terminal,shell_cwd=directory,occurrence_offsets=offsets,result='passed')
        driver.close_terminal()
    except Exception:
        try:evidence['state']=state();evidence['persisted_checkpoint']=checkpoint()
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        args.output.mkdir(parents=True,exist_ok=True);(args.output/'failure.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n');print(json.dumps(evidence,ensure_ascii=False),flush=True)


def run_test(flow,description):
    parser=argparse.ArgumentParser(description=description);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--jsh',type=Path,required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);args.jsh=args.jsh.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256 and os.access(args.jsh,os.X_OK)
    with tempfile.TemporaryDirectory(prefix='aether-block-search-jsh-') as temporary:
        bin_dir=Path(temporary);(bin_dir/'jsh').symlink_to(args.jsh);previous={key:os.environ.get(key) for key in ['PATH','JSH_EXECUTION_JOURNAL']}
        os.environ['PATH']=str(bin_dir)+':'+os.environ.get('PATH','/usr/bin:/bin');os.environ['JSH_EXECUTION_JOURNAL']='1'
        try:shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,terminal_flow=lambda driver,owned:flow(driver,owned,args))
        finally:
            for key,value in previous.items():
                if value is None:os.environ.pop(key,None)
                else:os.environ[key]=value
    assert BASE['digest'](args.aether)==args.sha256


if __name__=='__main__':
    run_test(exercise,__doc__)
