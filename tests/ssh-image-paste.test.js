import assert from 'node:assert/strict';
import test from 'node:test';
import {installPasteReview} from '../web/paste.js';

function review(owner,onError=assert.fail) {
  const element = () => ({addEventListener() {}});
  return installPasteReview({
    panel:element(), preview:element(), escaped:element(), confirm:element(), cancel:element(),
    getEpoch:()=>owner.current, onError, send:assert.fail,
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
  const {finishImage,...value}=await consume();
  assert.deepEqual(value,image);
  const during=paste.submitPermit();
  assert.equal(permit(),false);
  finishImage(true);
  assert.equal(permit(),true);
  assert.equal(during(),true);
  assert.equal(paste.submitPermit(),null);
});

test('a PTY refusal retires the queued Return without poisoning the next paste',async()=>{
  const errors=[],paste=review({current:{}},message=>errors.push(message));
  const consume=paste.readNative(Promise.resolve(image));
  const before=paste.submitPermit();
  const {finishImage}=await consume();
  const during=paste.submitPermit();
  finishImage(false);
  assert.equal(before(),false);
  assert.equal(during(),false);
  assert.match(errors[0],/screen changed/);
  assert.equal(paste.submitPermit(),null);
  const next=paste.readNative(Promise.resolve(image));
  const permit=paste.submitPermit();
  (await next()).finishImage(true);
  assert.equal(permit(),true);
  assert.equal(before(),false);
});

test('a missing receipt or late acknowledgement after cancellation cannot release Return',async()=>{
  const paste=review({current:{}});
  for(const cancel of [false,true]){
    const consume=paste.readNative(Promise.resolve(image));
    const {finishImage}=await consume();
    const permit=paste.submitPermit();
    if(cancel){
      paste.cancelReads();
      finishImage(true);
    }else assert.throws(()=>finishImage(null),/Missing image paste receipt/);
    assert.equal(permit(),false);
  }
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
