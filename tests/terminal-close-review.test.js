import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalCloseReview} from '../web/terminal-close-review.js';
function harness(){
 const nodes=new Map();let focused=null;
 const node=id=>{if(!nodes.has(id))nodes.set(id,{open:false,textContent:'',handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();},focus(){focused=id;}});return nodes.get(id);};
 let owner={session:'one',epoch:1,generation:1};
 const review=installTerminalCloseReview({querySelector:node},{isCurrent:target=>target===owner});
 return {review,node,owner,focused:()=>focused,replace(){owner={...owner,generation:2};}};
}
test('running work defaults to Cancel and cancellation preserves target state',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});
 assert.equal(h.focused(),'#terminal-close-cancel');assert(h.node('#terminal-close-review').open);
 h.node('#terminal-close-cancel').handlers.click();assert.equal(await pending,false);
 assert.deepEqual(h.owner,{session:'one',epoch:1,generation:1});
});
test('confirmation belongs only to the exact still-current attachment',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});h.replace();
 h.node('#terminal-close-confirm').handlers.click();assert.equal(await pending,false);
 const valid=harness(),approved=valid.review.request(valid.owner,{running:true});
 valid.node('#terminal-close-confirm').handlers.click();assert.equal(await approved,true);
});
test('attachment replacement and Escape retire pending authorization',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});h.replace();h.review.refresh();assert.equal(await pending,false);
 const second=harness(),escape=second.review.request(second.owner,{running:null});let prevented=false;
 second.node('#terminal-close-review').handlers.cancel({preventDefault(){prevented=true;}});
 assert.equal(await escape,false);assert(prevented);
});
