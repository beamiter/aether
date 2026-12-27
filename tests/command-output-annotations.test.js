import assert from 'node:assert/strict';
import test from 'node:test';
import {annotatedOutput,decodeOutputAnnotations} from '../web/command-output-annotations.js';
import {openBlockHit} from '../web/command-block-search.js';

const span=(start,end)=>({bytes:{start,end},colors:[0,0,0],flags:1});
const link=(start,end)=>({bytes:{start,end},target:'https://example.test/中文'});

test('style and link cursors agree with UTF-8 boundaries and reject every partial character',()=>{
  const text='a文🧪e\u0301\nאב',encoder=new TextEncoder();
  const boundaries=new Map([[0,0]]);
  let units=0;
  for(const char of text){
    units+=char.length;
    boundaries.set(encoder.encode(text.slice(0,units)).length,units);
  }
  const bytes=encoder.encode(text).length;
  for(let start=0;start<bytes;start++)for(let end=start+1;end<=bytes;end++){
    const decode=()=>decodeOutputAnnotations(text,{spans:[span(start,end)],links:[link(start,end)]});
    if(!boundaries.has(start)||!boundaries.has(end)){
      assert.throws(decode,/annotation range/);
      continue;
    }
    const {spans,links}=decode();
    for(const item of [...spans,...links]){
      assert.deepEqual([item.start,item.end],[boundaries.get(start),boundaries.get(end)]);
      assert.deepEqual(item.bytes,{start,end});
    }
  }
  for(const spans of [[span(1,4),span(0,1)],[span(0,4),span(1,8)],[span(0,bytes+1)],[span(-1,1)]]){
    assert.throws(()=>decodeOutputAnnotations(text,{spans,links:[]}),/annotation range/);
  }
});

test('a search can select the last Unicode match across overlapping styles and links in 256 KiB',()=>{
  const text='🧪文\n'.repeat(32768),end=262144;
  const annotations={
    spans:[span(0,4),span(end-8,end-1)],
    links:[link(4,7),link(end-4,end)],
  };
  const nodes=[];
  let selected;
  const document={
    createElement:tag=>tag==='pre'?
      {append(node){nodes.push(node);},get textContent(){return nodes.map(n=>n.textContent).join('');}}:{style:{}},
    createTextNode:textContent=>({textContent}),
    createTreeWalker:()=>{
      let start=0,index=0;
      return {nextNode(){
        if(index===nodes.length)return null;
        const node={start,length:nodes[index++].textContent.length};
        start+=node.length;
        return node;
      }};
    },
    createRange:()=>({setStart(node,offset){this.start=node.start+offset;},setEnd(node,offset){this.end=node.start+offset;}}),
    getSelection:()=>({removeAllRanges(){},addRange(range){selected=range;}}),
  };
  const pre=annotatedOutput(document,text,annotations);
  assert.equal(pre.textContent,text);
  assert.equal(nodes.at(-2).textContent,'文');
  assert.equal(nodes.at(-2).style.fontWeight,'bold');
  assert.equal(nodes.at(-2).title,annotations.links[1].target);
  const card={querySelector:key=>key==='textarea'?null:pre};
  const hit={surface:'output',text:'🧪文',start:text.length-4,end:text.length-1};
  assert.equal(openBlockHit(document,card,hit,{focus:false,scroll:false}),pre);
  assert.deepEqual([selected.start,selected.end],[hit.start,hit.end]);
  assert.equal(pre.textContent.slice(selected.start,selected.end),hit.text);
});
