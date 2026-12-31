import test from 'node:test';
import assert from 'node:assert/strict';
import {installPreviewOutline} from '../web/file-preview-outline.js';

function fixture(){
 let focused,line=null;
 const jumps=[],held=[];
 const node=()=>({
  handlers:{},children:[],hidden:false,clientHeight:55,
  addEventListener(type,fn){this.handlers[type]=fn;},
  setAttribute(key,value){this[key]=value;},
  append(...children){this.children.push(...children);},
  replaceChildren(...children){
   this.children=children;
   children.forEach((child,index)=>{child.offsetTop=25*index;});
  },
  focus(){focused=this;},
  scrollIntoView(){this.revealed=true;},
  closest(){return this;},
 });
 const list=node(),toggle=node();
 const doc={querySelector:id=>id==='#preview-outline'?list:toggle,createElement:node};
 const outline=installPreviewOutline(doc,{
  getLine:()=>line,jump:l=>{line=l;jumps.push(l);},
  hold:e=>held.push(e.key),composing:e=>e.isComposing,
 });
 outline.reset(Array.from({length:160},(_,i)=>({level:2,label:'Field '+i,line:i*3+3})));
 function key(name,options={}){
  const event={key:name,currentTarget:list,preventDefault(){this.defaultPrevented=true;},...options};
  list.handlers.keydown(event);
  return !!event.defaultPrevented;
 }
 return {list,toggle,outline,jumps,held,key,setLine:n=>{line=n;},focused:()=>focused};
}

test('the outline uses the current heading and one Tab stop for up to 160 entries',()=>{
 const h=fixture();
 h.setLine(11);h.toggle.handlers.click();
 const rows=h.list.children;
 assert.equal(rows.length,160);
 assert.equal(h.toggle['aria-expanded'],'true');
 assert.equal(h.focused(),rows[2]);
 assert.equal(h.key('Tab'),false);
 assert(h.key('PageDown'));assert.equal(h.focused(),rows[4]);
 assert(h.key('ArrowUp'));assert.equal(h.focused(),rows[3]);
 assert(h.key('End'));assert.equal(h.focused(),rows.at(-1));
 assert(h.focused().revealed);
 assert.deepEqual(rows.filter(row=>row.tabIndex===0),[rows.at(-1)]);
 assert.deepEqual(h.jumps,[]);
 h.list.handlers.click({target:{closest:()=>rows.at(-1)}});
 assert.deepEqual(h.jumps,[480]);
 assert(h.list.hidden);
 assert.equal(h.toggle['aria-expanded'],'false');
 h.setLine(1);h.toggle.handlers.click();
 assert.equal(h.focused(),h.list.children[0]);
});

test('Escape dismisses only the outline and a replaced document retires its buttons',()=>{
 const h=fixture();h.toggle.handlers.click();
 const stale=h.list.children[2];
 assert.equal(h.key('End',{ctrlKey:true}),false);
 assert.equal(h.key('Escape',{isComposing:true}),false);
 assert(h.key('Enter',{repeat:true}));
 assert.equal(h.list.hidden,false);
 assert(h.key('Escape'));
 assert.deepEqual(h.held,['Escape']);
 assert.equal(h.focused(),h.toggle);
 h.outline.reset([{line:8,label:'new heading',level:1}]);
 h.toggle.handlers.click();
 h.list.handlers.click({target:stale});
 assert.deepEqual(h.jumps,[]);
 assert.equal(h.list.children[0]['aria-label'],'new heading, line 8');
 h.outline.reset([]);
 assert(h.toggle.hidden&&h.list.hidden);
 assert.equal(h.list.children.length,0);
});
