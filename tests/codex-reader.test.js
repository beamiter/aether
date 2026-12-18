import test from 'node:test';
import assert from 'node:assert/strict';
import {codexSections, codexReferences, gridText, installCodexReader} from '../web/codex-reader.js';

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
 addEventListener(name,fn){this.handlers[name]=fn;}
 setAttribute(k,v){this.attributes[k]=v;}
 focus(){this.focused=true;}
 click(){return this.handlers.click?.();}
}
function setup(){
 const root=new Node(),toggle=new Node('button'),body=new Node(),note=new Node(),refresh=new Node('button');
 root.hidden=true;
 root.querySelector=s=>({'.codex-reader-toggle':toggle,'.codex-reader-body':body,'.codex-reader-note':note,'.codex-reader-refresh':refresh}[s]);
 const doc={querySelector:selector=>selector==='#active-pane'?{dataset:{}}:root,createElement:tag=>new Node(tag),hidden:false};
 let owner={session:'a',epoch:1,generation:1},frame={screen:'primary',revision:'1',rows:[]};
 const offers=[];
 const reader=installCodexReader(doc,{getOwner:()=>owner,getFrame:()=>frame,fetchHistory:async()=>{throw Error('fixture no history');},
  offerReference:(...args)=>{offers.push(args);return false;},focus(){doc.focusReturned=true;}});
 const update=text=>{frame={...frame,revision:String(Number(frame.revision)+1),rows:text.split('\n').map(line=>[...line].map(text=>({text,width:1,style:0})))};reader.update(owner,true);};
 return {root,toggle,body,note,refresh,reader,offers,doc,update,setOwner:v=>owner=v,setFrame:v=>frame=v};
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
