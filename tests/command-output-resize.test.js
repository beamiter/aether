import test from 'node:test';
import assert from 'node:assert/strict';
import {outputPosition,restoreOutputPosition} from '../web/command-output-lines.js';
import {watchOutputResize} from '../web/command-output-resize.js';

// Fixed-width synthetic layout. The WebKit test covers real styled and
// plain output while splitting a pair of shells with differently wide rows.
function layout(){
  const mirrors=new Set();
  let probes=0,resize;
  const card={dataset:{sequence:'3',revision:'a'.repeat(64)}};
  const list={clientHeight:80,scrollHeight:80,scrollTop:0,getBoundingClientRect:()=>({top:0})};
  const field={clientHeight:20,scrollTop:15,clientWidth:8,offsetWidth:8,scrollHeight:40,
    dataset:{copyRegion:'output'},closest:()=>card,
    value:'one\n'+'x'.repeat(24)+'\ntwo',
    getBoundingClientRect:()=>({top:15-list.scrollTop,bottom:35-list.scrollTop,width:field.clientWidth})};
  const document={
    defaultView:{
      ResizeObserver:class {constructor(callback){resize=callback;} observe(target){assert.equal(target,list);}},
      getComputedStyle:()=>({lineHeight:'10px',paddingTop:'0',paddingBottom:'0'}),
    },
    body:{append:node=>mirrors.add(node)},
    createElement:()=>({
      style:{},setAttribute(){},getBoundingClientRect:()=>({top:0,left:0}),
      attachShadow(){return {append:node=>{node.width=parseInt(this.style.width,10);}};},
      remove(){mirrors.delete(this);},
    }),
    createTextNode:data=>({data}),
    createRange(){
      let text,at,width;
      return {
        setStart(node,index){text=node.data;width=node.width;at=index;},
        setEnd(){},
        getClientRects(){
          probes++;
          assert.doesNotMatch(text[at],/[\udc00-\udfff]/u);
          const lines=text.slice(0,at).split('\n'),last=lines.pop();
          const row=lines.reduce((n,line)=>n+Math.max(1,Math.ceil([...line].length/width)),0)+
            Math.floor([...last].length/width);
          return [{top:row*10,left:0,right:1,height:10,width:1}];
        },
      };
    },
  };
  function width(size,height){
    field.clientWidth=field.offsetWidth=size;
    field.scrollHeight=height;
    resize?.();
  }
  return {field,document,list,mirrors,width,probes:()=>probes};
}

test('a wrapped output restores the old source row and fractional offset without retaining a mirror',()=>{
  const h=layout(),{field,document}=h;
  field.value='one\n'+('🐍'.repeat(24))+'\ntwo';
  field.scrollHeight=50;
  field.scrollTop=25;
  const saved=outputPosition(document,field);
  restoreOutputPosition(document,field,saved);
  assert.equal(field.scrollTop,25);
  assert.equal(h.probes(),0);
  h.width(4,80);
  restoreOutputPosition(document,field,saved);
  assert.equal(field.scrollTop,35);
  assert.equal(h.mirrors.size,0);
  assert.ok(h.probes()>0&&h.probes()<10);
  h.width(32,30);field.clientHeight=10;
  restoreOutputPosition(document,field,saved);
  assert.equal(field.scrollTop,15);
  assert.equal(h.mirrors.size,0);
});

test('successive width changes retain the same character inside a soft wrap until manual movement',()=>{
  const h=layout(),{field,document}=h;
  field.scrollHeight=50;field.scrollTop=25;
  for(let i=0;i<5;i++){
    const wide=outputPosition(document,field);
    h.width(5,70);restoreOutputPosition(document,field,wide);
    assert.equal(field.scrollTop,25);
    const narrow=outputPosition(document,field);
    h.width(8,50);restoreOutputPosition(document,field,narrow);
    assert.equal(field.scrollTop,25);
  }
  field.scrollTop=12;
  const manual=outputPosition(document,field);
  assert.equal(manual.source,undefined);
  h.width(5,70);restoreOutputPosition(document,field,manual);
  assert.equal(field.scrollTop,12);
});

test('resize coalesces repeated divider changes and releases the pending position when the user scrolls',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const reason of ['settle','manual','hide','retire','end']){
    const h=layout(),{field,document,list}=h;
    let active=field;
    const view=watchOutputResize(document,list,()=>active);
    field.scrollHeight=50;
    field.scrollTop=reason==='end'?30:25;
    view.scroll(field);
    h.width(6,60);
    t.mock.timers.tick(60);
    h.width(4,80);
    t.mock.timers.tick(60);
    assert.equal(h.probes(),0);
    if(reason==='manual'){field.scrollTop=43;view.scroll(field);}
    if(reason==='hide')active=null;
    if(reason==='retire')view.clear();
    t.mock.timers.tick(30);
    assert.equal(field.scrollTop,{settle:35,manual:43,hide:25,retire:25,end:60}[reason],reason);
    assert.equal(h.mirrors.size,0);
    if(reason!=='settle')assert.equal(h.probes(),0);
  }
});

test('a live output and outer list follow a narrower pane unless the user moves the list',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const manual of [true,false]){
    const h=layout(),{field,document,list}=h;
    const view=watchOutputResize(document,list,()=>field);
    field.scrollTop=20;
    view.scroll(field);
    list.scrollHeight=130;
    h.width(4,80);
    if(manual){list.scrollTop=10;view.scroll(list);}
    t.mock.timers.tick(100);
    assert.equal(field.scrollTop,manual?20:60);
    assert.equal(list.scrollTop,manual?10:130);
    assert.equal(h.probes(),0);
  }
});
