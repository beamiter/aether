import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';

const shiftedCommands = new Map([
  ['p','find'],['g','goto'],['f','search'],['b','build'],['s','save_all'],['o','open'],
  ['pageup','previous_buffer'],['pagedown','next_buffer'],['w','close_buffer']
]);

// Match only the IDE's explicit chords. Vim keeps Ctrl+P, Ctrl+G, Ctrl+O,
// Ctrl+W and all ordinary editing keys, including in its terminal fallback.
export function vimShortcut(event,mode='',workbench=null) {
  if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.metaKey||
      event.getModifierState?.('AltGraph')||event.key==='Process'||event.key==='Dead')return null;
  const key=event.key.toLowerCase();
  if(event.ctrlKey&&!event.altKey){
    if(!event.shiftKey)return key==='s'?'save':null;
    return shiftedCommands.get(key)??null;
  }
  if(event.ctrlKey)return null;
  if(event.altKey&&!event.shiftKey)return key==='arrowleft'?'back':key==='arrowright'?'forward':null;
  if(event.altKey)return null;
  if(key==='f8'){
    // Terminal job/normal mode always owns these keys. Outside the terminal,
    // a collapsed project panel yields each advertised SimpleTerminal mapping.
    if(mode==='t'||mode?.startsWith('nt'))return null;
    if(event.shiftKey?workbench?.terminal_new:workbench?.terminal_toggle)return null;
    return event.shiftKey?'previous_problem':'next_problem';
  }
  return key==='f5'&&!event.shiftKey?'run':null;
}

export function installProjectTools(document, command, focusVim) {
  const root = document.getElementById('vim9-project'), el = key => document.getElementById('vproject-' + key);
  const query = el('query'), status = el('status'), choices = el('choices'), peek = el('peek');
  const buffers=el('buffers'),search=el('search-query'),build=el('build-command');
  // The combobox owns keyboard focus and announces its active option.
  // Scrollable lists can otherwise acquire an extra tab stop in Chromium.
  choices.tabIndex=-1;
  let entry = null, folder = '', activity = null, intent = 0, scanning = null, sending = false;
  let items=[],selected=-1,shortcutPicker=false;
  let source=null, quick=[], sections=[];
  let pendingQuery=null, queryMenu=false, quickDraft=null, directMenu=null;
  const quickSource=()=>activity?.value.workbench?.quick_query?source:null;
  const extendedQuery=()=>activity?.value.workbench?.extended_query===true;
  const filePicker=()=>!!quickSource()&&activity.value.workbench.file_picker===true;
  const vocabulary=()=>`${extendedQuery()}:${filePicker()}`;
  const fileHint=query.placeholder;
  const hasQuickfix=()=>!!quickSource()&&extendedQuery()&&activity.value.workbench.quickfix_results===true;

  function describeSection() {
    const filter=query.value.trim().toLowerCase();
    if(filter)root.dataset.filtered='';else delete root.dataset.filtered;
    const prefix=filter.replace(/^>\s*/, '>').split(/\s+/,1)[0];
    const current=prefix==='>simplestatusbar'?'>simpleline':prefix;
    const detail=el('detail');
    const prefixes=quickSource()&&!filter;
    const extra=prefixes&&extendedQuery();
    if(extra)detail.dataset.queries='';
    else delete detail.dataset.queries;
    detail.title=detail.textContent=prefixes?
      '@ symbols · # workspace symbols · ! text · = problems · ~ windows · % buffers · ^ TODOs · , edits · ; tasks · * related files'+
      (prefixes&&filePicker()?' · [ File overview · [test tests · [git changes · [symbol symbols · [error diagnostics':'')+
      (extra?" · ] Compare ref · $ Commits · + Search changes · & Quickfix · ' Recent files · ? Key bindings":''):'';
    for(const {button,section} of sections){
      const selected=current===section.query;
      button.setAttribute('aria-pressed',String(selected));
      if(selected)detail.title=detail.textContent=section.summary;
    }
  }

  function describeSimple() {
    const snapshot=activity;
    const workbench=source && snapshot?.value.workbench;
    query.placeholder=filePicker()?'file:line, >command, @symbol or [file overview':hasQuickfix()?'file:line, >command, @symbol, %buffer, =problem or &quickfix':
      quickSource()?'file:line, >command, @symbol, %buffer or =problem':fileHint;
    el('tests').hidden=workbench?.tests!==true;
    el('quickfix').hidden=!hasQuickfix();
    el('simple').hidden=!workbench;
    el('context').title=el('context').textContent=workbench?.status??'';
    sections=(workbench?.sections??[]).map(section=>{
      const button=document.createElement('button');
      button.type='button';
      button.textContent=section.title;
      button.title=section.summary;
      button.addEventListener('click',()=>{
        if(!sending&&source&&snapshot===activity)showField('find',section.query+' ');
      });
      return {button,section};
    });
    el('sections').hidden=!sections.length;
    el('sections').replaceChildren(...sections.map(row=>row.button));
    describeSection();
    describeQuick();
  }

  function describeQuick() {
    const snapshot=activity, token=source;
    const actions=token?snapshot?.value.workbench?.quick:[];
    quick=(actions??[]).map((action,index)=>{
      const button=document.createElement('button');
      button.type='button';
      button.textContent=action.label;
      if(action.unavailable)button.title=action.unavailable;
      button.addEventListener('click',async()=>{
        if(sending||action.unavailable||snapshot!==activity||token!==source)return;
        const job={kind:'workbench',revision:snapshot.revision,source:token,index};
        if(await send('job',{job},'Sent to Vim.'))leaveTools();
      });
      return {button,action};
    });
    el('quick').replaceChildren(...quick.map(row=>row.button));
    controls();
  }

  function setPicker(enabled) {
    shortcutPicker = enabled;
    if(enabled) root.dataset.picker = '';
    else delete root.dataset.picker;
    el('expand').hidden = !enabled;
  }

  function retireMenu() {
    ++intent; clearTimeout(scanning); scanning = null; choices.replaceChildren();
    delete choices.dataset.matches;
    pendingQuery=null;queryMenu=false;directMenu=null;
    peek.replaceChildren();peek.hidden=true;
    items=[]; selected=-1;
    query.setAttribute('aria-expanded','false');
    query.removeAttribute('aria-activedescendant');
  }
  function controls() {
    el('parent').disabled = !entry || !folder || sending;
    el('palette').disabled = sending || !source || !activity?.value.workbench;
    el('tests').disabled=sending||el('tests').hidden;
    el('quickfix').disabled=sending||el('quickfix').hidden;
    for(const {button,action} of quick)button.disabled = sending || !!action.unavailable;
    for(const {button} of sections)button.disabled = sending;
    const jobs = activity?.value;
    el('stop-search').disabled = sending || !jobs?.search.running;
    el('stop-build').disabled = sending || !jobs?.build.running;
    el('prev').disabled = el('next').disabled = sending || !jobs?.quickfix.count;
    el('build').querySelector('button').disabled = sending || !!jobs?.build.running;
    el('save-build').disabled=el('build').querySelector('button').disabled||!build.value.trim();
    el('search').querySelector('button').disabled = sending || !!jobs?.search.running;
    for (const id of ['save-all','find','back','forward','reopen','close-buffer'])el(id).disabled=!entry||sending;
  }
  function describe() {
    const data = activity?.value;
    el('root').textContent = data ? [data.root, folder].filter(Boolean).join('/') : '';
    const snapshot=activity;
    buffers.hidden=!data?.buffers?.length;
    buffers.replaceChildren(...(data?.buffers??[]).map((buffer,index)=>{
      const tab=document.createElement('button');
      tab.type='button';
      tab.textContent=(buffer.modified?'● ':'')+(buffer.name.split('/').pop()||'[No name]');
      tab.title=buffer.name||'[No name]';
      if(buffer.current)tab.setAttribute('aria-current','page');
      tab.addEventListener('click',()=>{
        if(activity!==snapshot)return;
        if(buffer.current)focusVim();
        else void runJob({kind:'buffer',index,revision:snapshot.revision},true);
      });
      return tab;
    }));
    if(data?.buffers_truncated){
      const more=document.createElement('span');more.textContent='Additional buffers in Vim';buffers.append(more);
    }
    if (!data) {
      el('jobs').textContent = el('output').textContent = '';
      el('diagnostics').replaceChildren();
      controls(); return;
    }
    const {search, build, quickfix, diagnostics} = data;
    const summaries = [];
    if (build.command) {
      const result = build.running ? 'running' : build.cancelled ? 'stopped' : 'exit ' + build.exit_code;
      summaries.push('Build ' + result + (build.truncated ? ' · earlier output omitted' : ''));
    }
    if (search.query) {
      const result = search.running ? 'searching' : search.cancelled ? 'stopped' :
        search.exit_code > 1 || search.exit_code < 0 ? 'exit ' + search.exit_code : search.count + ' matches';
      const options=search.options??{};
      const scope=[options.case,options.regex?'regex':'literal',options.whole_word?'whole word':'',options.glob].filter(Boolean);
      summaries.push(search.query + ' · ' + result+' · '+scope.join(', ')+(search.truncated?' · some matches omitted':''));
      if (search.errors.length) summaries.push(search.errors.join('\n'));
    }
    if (quickfix.count) summaries.push(quickfix.title + ' · ' + quickfix.index + '/' + quickfix.count);
    el('jobs').textContent = summaries.join(' · ');
    el('output').textContent = build.output.join('\n');
    el('diagnostics').replaceChildren(...diagnostics.map((diagnostic,index) => {
      const item = document.createElement('li');
      const button=document.createElement('button');
      button.type='button';
      button.disabled=!diagnostic.filename||!diagnostic.line;
      button.textContent = diagnostic.filename + ':' + diagnostic.line + ':' + diagnostic.column + ' · ' + diagnostic.text;
      button.addEventListener('click',()=>{
        if(activity===snapshot)void runJob({kind:'problem',revision:snapshot.revision,index},true);
      });
      item.append(button);
      return item;
    }));
    if (data.diagnostics_truncated) {
      const note = document.createElement('li'); note.textContent = 'Additional diagnostics omitted.'; el('diagnostics').append(note);
    }
    controls();
  }
  async function send(name, fields, done) {
    if (sending || !entry) return;
    const target = entry;
    sending = true; controls();
    try {
      const response = await command(name, {entryId: target, ...fields});
      if (entry !== target) return;
      if (response.kind !== 'accepted') throw Error('Unexpected Vim command receipt.');
      status.textContent = done;
      return true;
    } catch (error) { if (entry === target) {
      status.textContent = String(error?.message ?? error);
      if(!root.open)document.getElementById('vim9-error').textContent=status.textContent;
    } }
    finally { if (entry === target) { sending = false; controls(); } }
  }

  async function runJob(job,focus=false){
    const target=entry;
    if(await send('job',{job},'Sent to Vim.')&&entry===target&&focus)focusVim();
  }
  function destination(index,key) {
    if(!items.length)return -1;
    if(key==='Home')return items.findIndex(item=>!item.disabled);
    if(key==='End')return items.findLastIndex(item=>!item.disabled);
    const step=key==='PageDown'||key==='ArrowDown'?1:-1;
    if(key.startsWith('Page')){
      // An expired selection remains the origin until the user moves away.
      const available=items.filter((item,i)=>i===index||!item.disabled);
      const start=available.indexOf(items[index]);
      const target=pageIndex(available,start,step,choices.clientHeight,item=>item);
      return items.indexOf(available[target]);
    }
    let next=index+step;
    while(items[next]?.disabled)next+=step;
    return items[next]?next:index;
  }
  function highlight(index,scroll=true) {
    const button=items[index];
    if(scroll)query.scrollIntoView({block:'nearest'});
    if(!button||button.disabled)return;
    if(index===selected){
      if(scroll)button.scrollIntoView({block:'nearest'});
      return;
    }
    items[selected]?.setAttribute('aria-selected','false');
    selected=index;
    button.setAttribute('aria-selected','true');
    query.setAttribute('aria-activedescendant',button.id);
    const preview=directMenu?.previews.get(button);
    const actions=(directMenu?.actions.get(button)??[]).filter(row=>!row.button.disabled);
    peek.hidden=(!preview||!!preview.disabled)&&!actions.length;
    peek.replaceChildren(...(preview&&!preview.disabled?[preview]:[]),...actions.map(row=>row.button));
    if(scroll)button.scrollIntoView({block:'nearest'});
  }
  function expireMatches(expired) {
    if(!directMenu||expired?.menu!==directMenu.id)return;
    for(const key of expired.keys){
      const preview=directMenu.previewKeys.get(key);
      if(preview){
        preview.disabled=true;
        if(preview===directMenu.previews.get(items[selected]))peek.hidden=true;
        continue;
      }
      const button=directMenu.buttons.get(key);
      if(!button||button.disabled)continue;
      // Keep the active descendant in place. Enter must never silently
      // choose a neighbour when a buffer, diagnostic or quickfix item changes.
      button.disabled=true;
      button.textContent='Unavailable · '+button.textContent;
      button.title='This target changed. Edit your query to refresh.';
      if(button===items[selected])peek.hidden=true;
      if(query.value.startsWith('&')&&button===items[selected]){
        status.textContent='This quickfix entry changed. Edit your query or choose Open Vim picker.';
      }
    }
  }
  function visibleControl(){
    const node=document.activeElement;
    if(!root.contains(node))return null;
    const field=node.getBoundingClientRect(),panel=root.getBoundingClientRect();
    if(field.bottom<=Math.max(0,panel.top)||field.top>=panel.bottom||field.top>=globalThis.innerHeight)return null;
    return node;
  }
  function draft(){return {filter:query.value,moves:[]};}
  async function lookup(refresh = false, typed = draft()) {
    if(input.composing||typed.filter!==query.value)return;
    retireMenu();
    if (!entry || !root.open) return;
    const target = entry, ticket = intent, filter = query.value, token=quickSource();
    // Closing a menu or losing the provider must not reinterpret the same
    // confirmed input as a file on the next Enter. Editing starts a new draft.
    const extended=vocabulary();
    if(quickDraft?.filter===filter&&(!token||quickDraft.extended!==extended)){
      status.textContent='Simple queries are unavailable. Edit the query or use ./ for a filename.';
      return;
    }
    // HTML maxlength counts UTF-16 code units. Match Vim's scalar limit
    // without silently cutting off a paste or a supplementary character.
    if(filter.length>512||[...filter].length>256){
      status.textContent='Use up to 256 characters, including the prefix.';
      return;
    }
    describeSection();
    status.textContent = '';
    pendingQuery=typed;
    try {
      const result = await command('lookup', {entryId: entry, folder, query: filter, refresh,...(token?{quickSource:token}:{})});
      if (ticket !== intent || entry !== target || query.value !== filter || !root.open) return;
      if (result.kind !== 'choices' || !result.value.id || !Array.isArray(result.value.entries)) throw Error('Invalid Vim project choices.');
      const page = result.value;
      queryMenu=!!page.quick_query;
      if(queryMenu)quickDraft={filter,extended};
      if(queryMenu&&(!token||token!==quickSource())){sourceChanged();return;}
      if (page.scanning) {
        status.textContent = 'Reading project files…'; scanning = setTimeout(() => void lookup(false,typed), 180); return;
      }
      pendingQuery=null;
      const matches=queryMenu&&page.entries.some(item=>item.direct);
      if(matches){
        choices.dataset.matches='';
        directMenu={id:page.id,buttons:new Map(),previews:new Map(),previewKeys:new Map(),actions:new Map()};
      }
      // A late list can push Search, Build or a newly tabbed-to control out
      // of view. Follow only the control the user could still see.
      const focus=visibleControl();
      choices.replaceChildren(...page.entries.map((item,index) => {
        const button = document.createElement('button');
        button.id='vproject-choice-'+index;
        button.tabIndex=-1;
        button.setAttribute('role','option');button.setAttribute('aria-selected','false');
        button.type = 'button';
        button.textContent = matches&&!item.direct ? 'Open Vim picker · '+item.title : item.title;
        button.disabled = !!item.unavailable;
        if(item.direct)directMenu?.buttons.set(item.key,button);
        if (item.unavailable) button.title = item.unavailable;
        else items.push(button);
        const choose=async key=>{
          if (ticket !== intent || sending || entry !== target||!root.open||query.value!==filter||button.disabled) return;
          if (item.directory) { folder = item.key; query.value=''; describe(); query.focus();void lookup(); return; }
          const closeAfter=shortcutPicker;
          retireMenu();
          const current=intent;
          if(await send('choose', {menu:page.id,key},'Sent to Vim.')&&entry===target&&current===intent){
            if(closeAfter)root.open=false;
            focusVim();
          }
        };
        button.addEventListener('click',()=>choose(item.key));
        if(item.direct&&!button.disabled&&item.preview){
          const preview=document.createElement('button');
          preview.type='button';
          preview.textContent='Preview · Ctrl+Enter';
          preview.title='Preview source and actions in JVide';
          preview.addEventListener('click',()=>{
            if(items[selected]===button&&!peek.hidden&&!preview.disabled)return choose(item.preview);
          });
          directMenu.previews.set(button,preview);
          directMenu.previewKeys.set(item.preview,preview);
        }
        if(item.direct&&!button.disabled){
          const actions=(item.actions??[]).map(action=>{
            const control=document.createElement('button');
            control.type='button';
            control.textContent=action.label+' · Ctrl+'+action.shortcut.toUpperCase();
            control.addEventListener('click',()=>{
              if(items[selected]===button&&!peek.hidden&&!control.disabled)return choose(action.key);
            });
            directMenu.previewKeys.set(action.key,control);
            return {button:control,shortcut:action.shortcut};
          });
          directMenu.actions.set(button,actions);
        }
        return button;
      }));
      choices.scrollTop=0;
      query.setAttribute('aria-expanded',String(!!page.entries.length));
      // Page height and enabled targets are known only after rendering.
      // Replay this draft's navigation once, without activating any row.
      highlight(typed.moves.reduce(destination,0),focus===query);
      if(focus&&focus!==query)focus.scrollIntoView({block:'nearest'});
      const quickfixHint=hasQuickfix()&&filter.startsWith('&')?
        (filter.trim()==='&'?'Type to filter quickfix entries. Enter opens the Vim picker.':
          'No local matches. Press Enter to search the full list in Vim.'):'';
      status.textContent = matches ? '↑/↓ to select · Enter to open · Last row opens the full Vim picker.' :
        queryMenu ? (page.entries[0]?.unavailable || quickfixHint || 'Enter opens the picker in Vim. Use ./ for a literal filename.') :
        page.truncated ? 'Showing a limited list. Narrow the file or command query.' :
        (page.entries.length ? '' : 'No matching project entries.');
      controls();
      // An early Enter can open a lone prefilled picker. Never let it
      // choose an unseen target, even if only one button is enabled.
      if(typed.preview){
        if(matches&&!peek.hidden)directMenu?.previews.get(items[selected])?.click();
      }else if(queryMenu&&typed.confirm&&!matches&&page.entries.length===1)items[0]?.click();
    } catch (error) { if (ticket === intent) {
      if(token)quickDraft={filter,extended};
      pendingQuery=null;status.textContent = String(error?.message ?? error);
    } }
  }
  function sourceChanged(){
    retireMenu();
    status.textContent='Vim’s source changed. Press Enter to refresh the list.';
  }
  function showField(name,prefix='') {
    if(!entry)return;
    input.reset();
    const opening=!root.open;
    if(opening)root.open=true;
    setPicker(name==='find'||name==='goto');
    const field=shortcutPicker?query:name==='search'?search:build;
    if(shortcutPicker){
      retireMenu();
      quickDraft=null;
      query.value=name==='goto'?':':prefix;
      describeSection();
      if(!opening)void lookup();
    }else if(pendingQuery||queryMenu||sending)retireMenu();
    field.focus();
    if(name==='goto'||prefix)query.setSelectionRange(query.value.length,query.value.length);
    else field.select();
    field.scrollIntoView({block:'nearest'});
  }
  function runBuild(save=false){
    if(sending||activity?.value.build.running)return;
    if(!build.value.trim()||!root.open||shortcutPicker){showField('build');return;}
    return runJob({kind:save?'save_and_build':'build',command:build.value});
  }
  function shortcut(name){
    if(!entry||sending)return;
    if(['find','goto','build','search'].includes(name))showField(name);
    else if(name==='run'){
      const field=build.getBoundingClientRect(),panel=root.getBoundingClientRect();
      if(!root.open || shortcutPicker || !field.height || field.top<Math.max(0,panel.top) ||
          field.bottom>panel.bottom || field.bottom>globalThis.innerHeight)showField('build');
      else void runBuild();
    }
    else void runJob({kind:name},true);
  }
  function leaveTools(){
    input.reset();retireMenu();root.open=false;setPicker(false);focusVim();
  }
  document.getElementById('vim9-input').addEventListener('focus',()=>{
    if(shortcutPicker&&root.open)root.open=false;
  });
  root.addEventListener('toggle', () => {
    // Opening <details> queues its toggle event. A quick Enter may have
    // already started the lookup by the time the event reaches us.
    if (!root.open){input.reset();setPicker(false);retireMenu();}
    else if(!pendingQuery&&!queryMenu&&!sending&&!choices.children.length)void lookup();
  });
  root.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||input.composing||event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    event.preventDefault();event.stopPropagation();
    if(!event.repeat)leaveTools();
  });
  function scheduleLookup(){
    // A second input event can follow the same committed IME text.
    if(pendingQuery?.filter===query.value)return;
    if(quickDraft?.filter!==query.value)quickDraft=null;
    retireMenu();status.textContent='';
    if(entry&&root.open){
      const typed=pendingQuery=draft();
      if(quickSource()&&!quickDraft)quickDraft={filter:query.value,extended:vocabulary()};
      scanning=setTimeout(()=>void lookup(false,typed),140);
    }
  }
  const input=bindFilterInput(query,scheduleLookup,retireMenu);
  query.addEventListener('blur',()=>{
    if(pendingQuery){pendingQuery.confirm=false;pendingQuery.preview=false;}
  });
  query.addEventListener('keydown',event=>{
    if(input.composing||event.defaultPrevented||event.isComposing||event.keyCode===229||
        event.altKey||event.metaKey||event.shiftKey||event.getModifierState?.('AltGraph'))return;
    const key=event.key;
    const selectedAction=event.ctrlKey&&key.length===1&&!peek.hidden?
      directMenu?.actions.get(items[selected])?.find(row=>row.shortcut===key.toLowerCase()&&!row.button.disabled):null;
    if(selectedAction){
      event.preventDefault();
      if(!event.repeat&&!sending)selectedAction.button.click();
      return;
    }
    if(key==='Enter'&&event.ctrlKey){
      event.preventDefault();
      if(event.repeat||sending)return;
      if(!peek.hidden)directMenu?.previews.get(items[selected])?.click();
      else if(pendingQuery&&filePicker()&&['[','@'].includes(query.value[0])){
        // Queue only a read-only preview on this draft, never an ordinary
        // activation, a file open or a test run. Blur and editing retire it.
        pendingQuery.preview=true;
        pendingQuery.confirm=false;
        if(scanning!==null)void lookup(false,pendingQuery);
      }
      return;
    }
    if(key==='Enter'&&!event.ctrlKey){
      event.preventDefault();
      if(event.repeat||sending)return;
      if(selected>=0)items[selected].click();
      else if(pendingQuery){
        pendingQuery.confirm=true;
        if(scanning!==null)void lookup(false,pendingQuery);
      }
      else void lookup();
      return;
    }
    let move=key;
    if(event.ctrlKey){
      if(key.toLowerCase()==='n')move='ArrowDown';
      else if(key.toLowerCase()==='p')move='ArrowUp';
      else if(key!=='Home'&&key!=='End')return;
    }else if(!['ArrowUp','ArrowDown','PageUp','PageDown'].includes(key))return;
    event.preventDefault();
    if(pendingQuery){
      // Moving after an early Enter must not retarget a queued preview.
      pendingQuery.confirm=pendingQuery.preview=false;
      const {moves}=pendingQuery;
      if(move==='Home'||move==='End')moves.length=0;
      if(moves.length<256)moves.push(move);
      return;
    }
    highlight(destination(selected,move));
  });
  build.addEventListener('input',controls);
  el('palette').addEventListener('click',()=>{
    if(source&&!sending&&activity?.value.workbench)showField('find','>simple ');
  });
  el('tests').addEventListener('click',()=>{
    if(source&&!sending&&activity?.value.workbench?.tests)showField('find','>tests ');
  });
  el('quickfix').addEventListener('click',()=>{
    if(!sending&&hasQuickfix())showField('find','&');
  });
  el('return').addEventListener('click',leaveTools);
  el('expand').addEventListener('click',()=>showField('search'));
  for(const [id,kind] of [['find','find'],['save-all','save_all'],['back','back'],['forward','forward'],
      ['reopen','reopen_buffer'],['close-buffer','close_buffer']]){
    el(id).addEventListener('click',()=>shortcut(kind));
  }
  el('lookup').addEventListener('submit', e => { e.preventDefault(); void lookup(); });
  el('parent').addEventListener('click', () => { input.reset();folder = folder.split('/').slice(0,-1).join('/'); query.value = ''; describe(); void lookup(); });
  el('refresh').addEventListener('click', () => { input.reset();folder = query.value = ''; describe(); void lookup(true); });
  el('search').addEventListener('submit', e => {
    e.preventDefault();
    if(activity?.value.search.running)return;
    void runJob({kind:'search',query:search.value,case:el('case').value,regex:el('regex').checked,
      whole_word:el('word').checked,glob:el('glob').value});
  });
  el('build').addEventListener('submit', e => { e.preventDefault(); void runBuild(); });
  el('save-build').addEventListener('click',()=>void runBuild(true));
  for (const [key, kind] of [['prev','previous_problem'], ['next','next_problem'], ['stop-search','cancel_search'], ['stop-build','cancel_build']]) {
    el(key).addEventListener('click', () => send('job', {job:{kind}}, 'Sent to Vim.'));
  }
  return {
    revision: () => entry ? activity?.revision ?? 0 : null,
    binding: (event,mode) => vimShortcut(event,mode,!root.open&&source?activity?.value.workbench:null),
    shortcut,
    update(view) {
      const target = view?.connected && view.ptyLive ? view.entryId : null;
      const previousSource=source, previousActivity=activity, previousQuick=quickSource();
      source=target?view.workbenchSource??null:null;
      if (target !== entry) {
        input.reset();
        retireMenu(); folder = query.value = ''; sending = false; entry = target; activity = null;setPicker(false);
        quickDraft=null;
        el('search-query').value = el('build-command').value = status.textContent = '';
        el('case').value='smart';el('glob').value='';el('regex').checked=el('word').checked=false;
        root.hidden = !entry;
        if (!entry) root.open = false;
        describe();
      }
      if (entry && view.activity && (!activity || view.activity.revision > activity.revision)) {
        const previous=activity?.value;
        activity = view.activity; describe();
        const {search,build}=activity.value;
        const done=(job,old,key)=>job[key]&&!job.running&&(old?.running||old?.[key]!==job[key]);
        if(root.open&&el('search').contains?.(document.activeElement)&&done(search,previous?.search,'query')){
          const first=el('diagnostics').querySelector('button');
          (first??el('jobs')).scrollIntoView({block:'nearest'});
        }else if(root.open&&el('build').contains?.(document.activeElement)&&done(build,previous?.build,'command')){
          el('jobs').scrollIntoView({block:'nearest'});
        }
      }
      if(root.open&&!sending&&(
        (previousSource&&source!==previousSource&&query.value.trimStart().startsWith('>'))||
        (previousQuick!==quickSource()&&(pendingQuery||queryMenu))
      )){
        sourceChanged();
      }
      if(previousActivity!==activity||!!previousSource!==!!source)describeSimple();
      else if(source!==previousSource)describeQuick();
      expireMatches(view?.expiredChoices);
      if (entry) {
        root.dataset.line = String(view.line);
        root.dataset.byteColumn = String(view.byteColumn);
        root.dataset.windowCount = String(view.windowCount);
      } else { delete root.dataset.line; delete root.dataset.byteColumn; delete root.dataset.windowCount; }
    }
  };
}
