import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptWorkspaceClosePreparation,acceptWorkspaceCloseResult,installTerminalCloseReview} from '../web/terminal-close-review.js';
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

test('workspace close receipts distinguish local and SSH targets with the same attachment coordinates',()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:2};
 const local={kind:'local',owner},ssh={kind:'ssh',view_id:'first-route',owner};
 const refreshed={kind:'local',owner:{...owner,generation:3}};
 const work=target=>({owner:target.owner,description:'An owned job is running.',requires_confirmation:true});
 const prepared={token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets:[refreshed,ssh],work:[work(refreshed),work(ssh)],requires_confirmation:true};
 assert.equal(acceptWorkspaceClosePreparation(prepared,[local,ssh],null),prepared);
 assert.throws(()=>acceptWorkspaceClosePreparation(prepared,[local,ssh],owner),/changed/);
 assert.throws(()=>acceptWorkspaceClosePreparation({...prepared,targets:[refreshed,{...ssh,view_id:'another-route'}]},[local,ssh],null),/changed/);
 const result={closed:[ssh],failures:[{target:refreshed,error:'Local process changed.'}],cleanup_pending:[],
  warnings:[{target:ssh,error:'Saved SSH record needs cleanup.'}]};
 assert.equal(acceptWorkspaceCloseResult(result,prepared.targets),result);
 assert.throws(()=>acceptWorkspaceCloseResult({...result,closed:[local]},prepared.targets),/exact/);
 assert.throws(()=>acceptWorkspaceCloseResult({...result,warnings:[{target:refreshed,error:'Wrong target.'}]},prepared.targets),/exact/);
});
