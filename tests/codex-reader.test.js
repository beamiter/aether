import test from 'node:test';
import assert from 'node:assert/strict';
import {codexSections, codexReferences, gridText, installCodexReader} from '../web/codex-reader.js';
import {CHANNEL_RENDITION_VERSION} from '../web/frames-v4.js';

test('Codex tool groups collapse together and preserve prose, prompt and approval boundaries', () => {
 const input='› Explain this code\n\n• Explored\n  └ Read src/main.rs\n\n• Ran cat README.md\n  └ hello\n• Edited src/main.rs\n  + changed\n• Called tool.exec\n  └ done\n\nHere is the explanation.\nWould you like to run this command?\n  [y/n]\n';
 const sections=codexSections(input);
 assert.equal(sections.filter(s=>s.kind==='activity').length,1);
 assert.equal(sections.find(s=>s.kind==='activity').count,4);
 assert.ok(sections[0].text.includes('› Explain'));
 assert.ok(sections.at(-1).text.includes('Here is the explanation.'));
 assert.ok(sections.at(-1).text.includes('[y/n]'));
 assert.equal(sections.map(s=>s.text).join('\n'),input);
});
test('fenced examples and ordinary bullets remain literal terminal text', () => {
 const text='Example:\n```sh\n• Ran dangerous example\n```\n• A normal answer\n  paragraph\n• Ran echo ok\n  └ ok';
 const result=codexSections(text);
 assert.equal(result.filter(s=>s.kind==='activity').length,1);
 assert.ok(result[0].text.includes('• Ran dangerous example'));
 assert.ok(result[0].text.includes('• A normal answer'));
});
test('file and markdown image references retain their real offsets and reject traversal', () => {
 const text='![result](./images/chart.png)\n[code](src/main.rs:12)\n../secret.txt /etc/passwd.txt .git/config.json https://host.test/a.png';
 const refs=codexReferences(text);
 assert.ok(refs.some(r=>r.path==='./images/chart.png'));
 assert.ok(refs.some(r=>r.path==='src/main.rs'));
 assert.ok(refs.every(r=>text.slice(r.at,r.at+r.path.length)===r.path));
 assert.ok(!refs.some(r=>r.path.includes('secret')||r.path.includes('passwd')||r.path.includes('config')));
});
test('grid text preserves wraps, wide cells, and hides concealed terminal content', () => {
 const cell=(text,width=1,style=0)=>({text,width,style});
 const frame={rows:[[cell('你',2),cell('',0),cell('x')],[cell('secret',1,256),cell('done')]],row_wrapped:[true,false]};
 assert.equal(gridText(frame),'你xdone\n');
});

class Node {
 constructor(tag='div'){this.tag=tag;this.children=[];this.handlers={};this.hidden=false;this.ownerDocument={};this.scrollHeight=100;this.clientHeight=100;this.scrollTop=0;this.attributes={};}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this.children=children;}
 get lastElementChild(){return this.children.at(-1);}
 removeChild(node){this.children.splice(this.children.indexOf(node),1);}
 addEventListener(name,fn){this.handlers[name]=fn;}
 setAttribute(k,v){this.attributes[k]=v;}
 focus(){this.focused=true;}
 click(){return this.handlers.click?.();}
}
const frameRows=text=>text.split('\n').map(line=>[...line].map(text=>({text,width:1,style:0})));
function setup(fetchHistory=async()=>{throw Error('fixture no history');}){
 const root=new Node(),toggle=new Node('button'),body=new Node(),note=new Node(),refresh=new Node('button');
 root.hidden=true;
 root.querySelector=s=>({'.codex-reader-toggle':toggle,'.codex-reader-body':body,'.codex-reader-note':note,'.codex-reader-refresh':refresh}[s]);
 const pane=new Node();pane.dataset={};
 const doc={querySelector:selector=>selector==='#active-pane'?pane:root,createElement:tag=>new Node(tag),hidden:false};
 let owner={session:'a',epoch:1,generation:1},frame={screen:'primary',revision:'1',rows:[]};
 const offers=[];
 const reader=installCodexReader(doc,{getOwner:()=>owner,getFrame:()=>frame,fetchHistory,
  offerReference:(...args)=>{offers.push(args);return false;},focus(){doc.focusReturned=true;}});
 const update=text=>{frame={...frame,revision:String(Number(frame.revision)+1),rows:frameRows(text)};reader.update(owner,true);};
 return {root,pane,toggle,body,note,refresh,reader,offers,doc,update,setOwner:v=>owner=v,setFrame:v=>frame=v};
}
const settle=()=>new Promise(r=>setImmediate(r));
test('live integration creates closed details with safe text and previews require the current owner',async()=>{
 const h=setup();h.update('• Explored\n  └ Read src/main.rs\nAnswer <img src=x onerror=bad>\n![plot](images/plot.png)');
 await h.refresh.click();await settle();
 assert.equal(h.root.hidden,false);
 const details=h.body.children.find(n=>n.tag==='details');
 assert.equal(details.open,false);
 assert.ok(details.children.some(n=>n.tag==='pre'&&n.textContent.includes('src/main.rs')));
 const preview=details.children.find(n=>n.tag==='button');
 preview.click();assert.equal(h.offers.length,1);
 assert.ok(h.note.textContent.includes('Choose the local folder'));
 assert.ok(h.body.children.some(n=>n.tag==='pre'&&n.textContent.includes('<img')));
 h.toggle.click();assert.equal(h.body.hidden,true);assert.equal(h.doc.focusReturned,true);
 h.toggle.click();assert.equal(h.body.hidden,false);
 h.setOwner({session:'other',epoch:2,generation:2});preview.click();assert.equal(h.offers.length,1);
 h.reader.reset();assert.equal(h.root.hidden,true);
});
test('an image-only response offers the existing preview, and alternate screen retires the reader',async()=>{
 const h=setup();h.update('![plot](images/plot.png)');
 await h.refresh.click();await settle();
 assert.equal(h.root.hidden,false);assert.ok(h.body.children.some(n=>n.tag==='button'));
 h.setFrame({screen:'alternate'});h.reader.update({session:'a'},true);
 assert.equal(h.root.hidden,true);
});
test('no known activity or attachment leaves the plain CLI view alone',async()=>{
 const h=setup();h.update('Waiting for user input.\nApprove this command?\n[y/n]');
 await h.refresh.click();await settle();
 assert.equal(h.root.hidden,true);h.reader.reset();
});

test('approval and selection questions yield the reading area to the real terminal',async()=>{
 const h=setup();h.update('• Ran echo hello\n  └ hello\nAnswer');
 await h.refresh.click();await settle();assert.equal(h.root.hidden,false);
 h.update('• Ran echo hello\n  └ hello\n• Would you like to explore more files?');
 await h.refresh.click();await settle();assert.equal(h.root.hidden,false);
 h.update('Would you like to run this command?\n  [y/n]');
 assert.equal(h.root.hidden,true);
});
test('codexReferences ignores non-file dotted identifiers like console.log and v1.0',()=>{
 const refs=codexReferences('Check console.log, entry.text, v1.0, and src/app.js or docs/readme.md');
 assert.deepEqual(refs.map(r=>r.path),['src/app.js','docs/readme.md']);
});

test('Chinese tool headings share a counted group without taking the next question or prose',()=>{
 const text=['• 已浏览','  └ 读取 src/目录.rs','    搜索 入口','• 已运行 echo 你好','  └ 你好',
  '◦ 正在运行：cargo test','● 已编辑 src/目录.rs (+1 -2)','  42 + 修改','• 已调用 tool.read',
  '  › 请继续','  保留缩进','• 已运行时应检查状态','• Read this first','• Created a new branch','• Ran into an error'].join('\n');
 const sections=codexSections(text);
 assert.equal(sections.map(s=>s.text).join('\n'),text);
 assert.equal(sections.length,2);
 assert.equal(sections[0].count,5);
 assert.equal(sections[0].summary,'1 exploration · 2 commands · 1 edit · 1 tool call');
 assert.equal(sections[1].kind,'text');assert.ok(sections[1].text.startsWith('  › 请继续'));
});
test('indented answers, unknown bullets and mixed fenced examples stay visible',()=>{
 const text=['• Ran ls','  └ output','  Here is the explanation.', '• ~~~~text',
  '• Ran in example','~~~','• Read a.rs','~~~~','• ```sh','• Ran false','```',
  '• Ran pwd','  • The answer','  › 1. Yes, proceed (y)'].join('\n');
 const sections=codexSections(text);
 assert.equal(sections.map(s=>s.text).join('\n'),text);
 assert.deepEqual(sections.filter(s=>s.kind==='activity').map(s=>s.text),['• Ran ls\n  └ output','• Ran pwd']);
});
test('soft wraps keep word boundaries and the bounded grid keeps the newest complete characters',()=>{
 const lines=frameRows('Would you like \nto run this command?');
 assert.equal(gridText({rows:lines,row_wrapped:[true,false]}),'Would you like to run this command?\n');
 const wrapped={rows:frameRows('读 \n中文　'),cols:2,row_wrapped:[true,false]};
 assert.equal(gridText({...wrapped,wrap_margins:['synthetic_gap']}),'读中文　\n');
 assert.equal(gridText({...wrapped,wrap_margins:['written_space']}),'读 中文　\n');
 assert.equal(gridText({...wrapped,wrap_copy_ends:[1]}),'读中文　\n');
 const cluster='a'+'\u0301'.repeat(30);
 const row=Array.from({length:240},()=>({text:cluster,width:1,style:0}));
 const rows=[...Array(24).fill(row),...frameRows('• 已运行 echo ok\n  └ 完成')];
 const text=gridText({rows});
 assert(text.length<=160000);assert(text.endsWith('• 已运行 echo ok\n  └ 完成\n'));
 const cut=codexSections('prefix😊'+'x'.repeat(159998))[0].text;
 assert(!/[\uD800-\uDFFF]/u.test(cut));
});
test('the full live grid yields to slash commands, approvals and selection menus, then resumes',async()=>{
 const h=setup();
 const intro='• Ran ls\n  └ main.rs\n';
 for(const prompt of ['  /model    choose a model\n  /ide      include selection\n› /','❯ /model  choose\n❯ /mod',
    '› /model  choose what model and reasoning effort to use\n› /mo',
    'Select Model and Effort','  › 1. Example','  enter select · esc back','  reverse-i-search: 朔',
    '   › 2. Continue','Select an option','  Enter to confirm','是否允许执行？',
    'Would you like to run the following command?\n'+'  echo preview\n'.repeat(27)]){
  h.update(intro+'› /model\n› Ask Codex to do anything');h.refresh.click();await settle();
  assert.equal(h.pane.dataset.codexReader,'summary');
  h.update(intro+prompt);
  assert.equal(h.root.hidden,true,prompt);
  assert.equal(h.pane.dataset.codexReader,undefined);
  assert.equal(h.body.children.length,0);
  h.toggle.click();assert.equal(h.pane.dataset.codexReader,undefined);
 }
 assert.equal(h.offers.length,0);assert(!h.doc.focusReturned);
});
test('Esc restores the summary with the same slash or mention query still in the composer',async()=>{
 const h=setup(async owner=>history(owner,'Check src/main.rs',false));
 const cases=[
  ['› /model         choose what model\n  /ide           include current selection','› /'],
  ['› /model  choose what model and reasoning effort to use','› /mo'],
  ['› /permis… choose\n           what','› /perm'],
  ['› /approve  approve one retry','› /approve'],
  ['  enter/tab insert · esc close · ↑/↓ select · ←/→ filter','› @'],
  ['  enter/tab in…','› @Docs'],
  ['› OpenAI Docs  Codex and ChatG…  Skill','› @Docs'],
  ['› main.rs  src/                  File','› check @main'],
  ['› src      ./                    Dir','› @src'],
  ['  no matches','› @unknown'],
 ];
 for(const [choices,composer] of cases){
  h.update(choices+'\n\n'+composer);
  h.refresh.click();await settle();
  assert(h.root.hidden,choices);
  h.update(composer);h.refresh.click();await settle();
  assert.equal(h.pane.dataset.codexReader,'summary',composer);
 }
 // The narrow footer may soft-wrap directly into the composer row.
 h.setFrame({screen:'primary',revision:'50',row_wrapped:[true,false]});
 h.update('  enter/tab in…\n› @exam');h.refresh.click();await settle();
 assert(h.root.hidden);
 assert.equal(h.offers.length,0);assert(!h.doc.focusReturned);
 h.reader.reset();
});
test('closing a live picker respects original-terminal mode until attachment changes',async()=>{
 const h=setup();
 const show=async()=>{h.update('• Ran ls\n  └ main.rs');h.refresh.click();await settle();};
 await show();h.toggle.click();assert(h.body.hidden);
 h.update('  reverse-i-search:');assert(h.root.hidden);
 await show();assert(!h.root.hidden);assert(h.body.hidden);assert.equal(h.pane.dataset.codexReader,undefined);
 h.setOwner({session:'b',epoch:2,generation:4});await show();
 assert(!h.body.hidden);assert.equal(h.pane.dataset.codexReader,'summary');
 h.reader.reset();
});
test('streaming retains earlier elements and actual disclosure state, including repeated headings',async()=>{
 const h=setup();
 const show=async text=>{h.update(text);h.refresh.click();await settle();};
 const history='• Ran ls\n  └ one\nAnswer\n• Ran ls\n  └ two';
 await show(history);
 const [first,answer,second]=h.body.children;
 second.open=true;
 await show(history+'\nNew text');
 assert.equal(h.body.children[0],first);assert.equal(h.body.children[1],answer);
 assert.equal(h.body.children[2].open,true);
 await show(history+' more\nNew text');
 assert.equal(h.body.children[0].open,false);assert.equal(h.body.children[2].open,true);
 h.setOwner({session:'b',epoch:1,generation:2});await show(history);
 assert.equal(h.body.children[2].open,false);
 h.reader.reset();
});
function history(owner,text,wrapped=true){
 const cells=Array.from(text,text=>({text,width:1,style:0,foreground:'#abcdef',background:'#123456'}));
 return JSON.stringify({version:CHANNEL_RENDITION_VERSION,owner,revision:'7',cols:cells.length,total_rows:1,
  offset:0,text,rows:[{source:{row:'4',column:0},text_offset_runs:[[cells.length,1]],paint:{wrapped,cells}}]});
}
test('a soft wrap at the boundary between projected history and the grid stays one logical activity',async()=>{
 const h=setup(async owner=>history(owner,'• 已运'));
 h.update('行 ls\n  └ done\nAnswer');h.refresh.click();await settle();
 assert.equal(h.body.children[0].tag,'details');
 assert.equal(h.body.children[0].children[1].textContent,'• 已运行 ls\n  └ done');
 h.reader.reset();
});
test('a late successful page or failed history request cannot hide a newer interactive screen',async()=>{
 for(const terminal of ['› /model  choose a model\n› /mod','  enter/tab insert · esc close\n› @',
   'Would you like to run the following command?','› 1. Yes, proceed (y)']){
  for(const success of [false,true]){
   let finish;
   const h=setup(owner=>new Promise((resolve,reject)=>{finish=()=>success?resolve(history(owner,'• Ran ls',false)):reject(Error('late'));}));
   h.update('• Ran ls\n  └ stale.rs');h.refresh.click();
   h.setFrame({screen:'primary',revision:'9',rows:frameRows('• Ran pwd\n'+terminal)});
   finish();await settle();
   assert(h.root.hidden);assert.equal(h.body.children.length,0);
   assert.equal(h.pane.dataset.codexReader,undefined);
  }
 }
});
test('attachment changes do not wait on a previous history load and stale references are inert',async()=>{
 const pending=[];
 const h=setup(owner=>new Promise((resolve,reject)=>pending.push({owner,resolve,reject})));
 h.update('• Ran ls\n  └ before.rs');h.refresh.click();
 h.setOwner({session:'b',epoch:2,generation:3});h.update('• Ran ls\n  └ current.rs');h.refresh.click();
 assert.equal(pending.length,2);
 pending[0].reject(Error('closed'));await settle();
 assert(h.root.hidden);assert(h.refresh.disabled);
 pending[1].reject(Error('offline'));await settle();
 assert(!h.root.hidden);assert(!h.refresh.disabled);
 const old=h.body.children[0].children.find(n=>n.tag==='button');
 assert.equal(old.textContent,'Preview current.rs');
 h.update('Plain output');h.refresh.click();
 pending[2].reject(Error('offline'));await settle();
 old.click();assert.equal(h.offers.length,0);assert.equal(h.body.children.length,0);
 h.reader.reset();
});
