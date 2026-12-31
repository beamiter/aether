import assert from 'node:assert/strict';
import test from 'node:test';
import {installPasteReview} from '../web/paste.js';

function review(owner) {
  const element = () => ({addEventListener() {}});
  return installPasteReview({
    panel:element(), preview:element(), escaped:element(), confirm:element(), cancel:element(),
    getEpoch:()=>owner.current, onError:assert.fail, send:assert.fail,
  });
}

const image = {
  kind:'text', text:'/tmp/jterm-codex-'+'b'.repeat(32)+'/image.png',
  image_generation:'18446744073709551615',
};

test('a native image keeps its exact generation and Return permit in the V slot', async()=>{
  const owner={current:{session:'a',epoch:1,generation:1}};
  const paste=review(owner);
  const {promise,resolve}=Promise.withResolvers();
  const consume=paste.readNative(promise);
  const permit=paste.submitPermit();
  resolve(image);
  await promise;
  assert.equal(permit(),false);
  assert.deepEqual(await consume(),image);
  assert.equal(permit(),true);
});

test('a late image and its queued Return cannot cross equal epochs or reactivation', async()=>{
  for(const reactivate of [false,true]){
    const first={session:'a',epoch:1,generation:1};
    const owner={current:first},paste=review(owner);
    const {promise,resolve}=Promise.withResolvers();
    const consume=paste.readNative(promise);
    const permit=paste.submitPermit();
    owner.current={...first,session:'b'};
    if(reactivate){
      paste.cancelReads();
      owner.current=first;
    }
    resolve(image);
    assert.equal(await consume(),null);
    assert.equal(permit(),false);
  }
});
