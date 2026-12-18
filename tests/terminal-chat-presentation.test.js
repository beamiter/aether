import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalChat} from '../web/terminal-chat.js';

test('streaming status updates preserve transcript layout until presentation inputs change',()=>{
  const elements=new Map();
  const get=id=>{
    if(!elements.has(id))elements.set(id,{dataset:{},hidden:false,attributes:{},textContent:'',
      addEventListener(){},append(){},getAttribute(name){return this.attributes[name];},
      setAttribute(name,value){this.attributes[name]=value;}});
    return elements.get(id);
  };
  let owner={session:'a'},canSend=true;
  const calls=[];let restored=0;
  const chat=installTerminalChat({querySelector:get},{getOwner:()=>owner,
    blocks:{setChatPresentation(...args){calls.push(args);},restorePosition(){restored++;}},canSend:()=>canSend,
    focusTerminal(){},revealCursor(){},onModeChange(){},integrated:()=>true});
  chat.updateOwner();chat.switchMode('block');
  const status={chat:{surface:'running',prompt:null,newest_completed:'1'}};
  chat.showStatus(status,owner);calls.length=0;
  for(let n=0;n<1000;n++)chat.showStatus({...status,unsupported:n},owner);
  assert.equal(calls.length,0,'output-only updates do not re-enter block layout/navigation');
  chat.showStatus({chat:{...status.chat,newest_completed:'2'}},owner);
  assert.equal(calls.length,1,'new completed commands still refresh the transcript');
  chat.showStatus({chat:{surface:'prompt',prompt:'3',newest_completed:'2'}},owner);
  assert.equal(calls.length,1,'matching transcript structure does not need another layout pass');
  assert.equal(restored,1,'prompt transitions preserve reading-position restoration');
  canSend=false;
  chat.showStatus({chat:{surface:'prompt',prompt:'3',newest_completed:'2'}},owner);
  assert.equal(get('#terminal-chat-send').disabled,true,'input availability remains live');
  assert.equal(calls.length,1);
  owner={session:'b'};chat.updateOwner();
  assert.equal(calls.length,2,'a new owner always updates presentation');
});
