import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installThemeEditor} from '../web/theme-editor.js';

const palette={
  foreground:[216,232,248],background:[21,33,45],cursor:[255,255,255],
  ansi:Array.from({length:16},(_,i)=>[i,120,240]),
};
const labels=Array.from({length:19},(_,i)=>'Color '+i);

function fixture(save){
  const elements=new Map(),created=[];
  const node=()=>({
    value:'',events:{},children:[],style:{setProperty(key,value){this[key]=value;}},
    addEventListener(key,handler){this.events[key]=handler;},
    setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];},
    toggleAttribute(key,value){this[key]=value;},
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},
    showModal(){this.open=true;},close(){this.open=false;},
    focus(){document.activeElement=this;},
    edit(value){this.value=value;this.events.input();},
  });
  const document={createElement:node,querySelector(selector){
    if(!elements.has(selector))elements.set(selector,node());
    return elements.get(selector);
  }};
  const get=id=>document.querySelector('#theme-editor'+(id?'-'+id:''));
  const editor=installThemeEditor(document,{save,created:value=>created.push(value)});
  editor.open('light',palette,labels);
  return {editor,get,created,document,submit:()=>get('form').events.submit({preventDefault(){}})};
}

test('customization resets the 19 colors without mutating the source or saving on cancel',()=>{
  const source=structuredClone(palette),h=fixture(()=>assert.fail('unexpected save'));
  assert.equal(h.document.activeElement,h.get('name'));
  assert.equal(h.get('save').disabled,true);
  h.get('name').edit('Slate');
  const [,picker,input]=h.get('primary').children[1].children;
  assert.equal(h.get('ansi').children.length,16);
  assert.equal(input.value,'#15212D');
  picker.edit('#112233');
  assert.equal(input.value,'#112233');
  assert.equal(h.get('sample').style.backgroundColor,'rgb(17 34 51)');
  input.edit('#ab1');assert.equal(input['aria-invalid'],'true');assert.equal(h.get('save').disabled,true);
  input.edit('ffffff');input.events.blur();
  assert.equal(input.value,'#FFFFFF');assert.equal(picker.value,'#ffffff');
  h.get('reset').events.click();
  assert.equal(input.value,'#15212D');assert.equal(h.get('save').disabled,false);
  h.get('name').edit('雪'.repeat(54));assert.equal(h.get('save').disabled,true);
  h.get('cancel').events.click();
  assert.equal(h.get('').open,false);
  assert.deepEqual(palette,source);
  assert.deepEqual(h.created,[]);
});

test('only an exact native receipt previews the copy, with one save in flight and retryable edits',async()=>{
  const saves=[],h=fixture(draft=>new Promise((resolve,reject)=>saves.push({draft,resolve,reject})));
  h.get('name').edit('Sky');
  const input=h.get('ansi').children[15].children[2];
  input.edit('22cdef');
  const pending=h.submit();
  assert.equal(h.get('cancel').disabled,true);
  assert.equal(saves[0].draft.colors[18],'#22CDEF');
  assert.equal(saves[0].draft.base,'light');
  await h.submit();assert.equal(saves.length,1);
  saves[0].resolve({name:'Sky',preview:palette});await pending;
  assert.equal(h.created.length,0);assert.equal(h.get('').open,true);
  assert.match(h.get('status').textContent,/confirm/);
  const retry=h.submit();saves[1].reject(Error('already exists'));await retry;
  assert.equal(input.value,'22cdef');assert.equal(h.get('cancel').disabled,false);
  h.get('name').edit('Sky 2');
  const preview=structuredClone(palette);
  preview.ansi[15]=[34,205,239];
  const third=h.submit();saves[2].resolve({name:'Sky 2',preview});await third;
  assert.deepEqual(h.created,[{name:'Sky 2',preview}]);
  assert.equal(h.get('').open,false);
});
