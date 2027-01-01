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

function chatControls(){
  const nodes=new Map();
  return id=>{
    if(!nodes.has(id))nodes.set(id,{dataset:{},handlers:{},attrs:{},append(){},
      addEventListener(type,fn,capture){
        const prior=this.handlers[type];
        if(!prior)this.handlers[type]=fn;
        else if(capture)this.handlers[type]=event=>{fn(event);return prior(event);};
        else this.handlers[type]=event=>{prior(event);return fn(event);};
      },
      setAttribute(name,value){this.attrs[name]=value;},getAttribute(name){return this.attrs[name];}});
    return nodes.get(id);
  };
}

test('a Send pointer press belongs to its original owner and prompt without blocking assistive clicks',()=>{
  const get=chatControls(),sent=[];
  let owner={session:'first'};
  const chat=installTerminalChat({querySelector:get},{getOwner:()=>owner,integrated:()=>true,canSend:()=>true,
    blocks:{setChatPresentation(){}},revealCursor(){},onModeChange(){},focusTerminal(){},
    sendEnter(prompt){sent.push(prompt);}});
  const show=prompt=>chat.showStatus({chat:{surface:'prompt',prompt,newest_completed:null}},owner);
  chat.updateOwner();chat.switchMode('unified');show('1');
  const send=get('#terminal-chat-send');
  send.handlers.pointerdown();
  show('2');send.handlers.click({detail:1});
  send.handlers.pointerdown();
  owner={session:'second'};chat.updateOwner();chat.switchMode('unified');show('2');
  send.handlers.click({detail:1});
  chat.setPasteReading(true);show('2');
  assert.equal(send.disabled,true);
  send.handlers.pointerdown();
  chat.setPasteReading(false);
  assert.equal(send.disabled,false);
  send.handlers.click({detail:1});
  assert.deepEqual(sent,[]);
  send.handlers.pointerdown();show('3');
  send.handlers.click({detail:0});
  assert.deepEqual(sent,['3']);
});

test('mode, Send, Live and Stop keep their Enter out of the restored terminal until release',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  for(const code of ['Enter','NumpadEnter']){
    const get=chatControls(),hooks={},owner={session:'jsh'},terminal={},sent=[],stopped=[];
    const running={program:'task',started_at_ms:Date.now(),token:'a'.repeat(64)};
    const document={querySelector:get,defaultView:{addEventListener(type,fn){hooks[type]=fn;}}};
    const chat=installTerminalChat(document,{getOwner:()=>owner,integrated:()=>true,canSend:()=>true,
      blocks:{setChatPresentation(){}},revealCursor(){},onModeChange(){},focusTerminal(){document.activeElement=terminal;},
      interrupt(target,token){stopped.push([target,token]);return true;},announce(){},
      sendEnter(prompt,receipt){sent.push(prompt);receipt(true);}});
    chat.updateOwner();
    chat.showStatus({chat:{surface:'prompt',prompt:'3',newest_completed:null}},owner);
    const down=(target,extra={})=>{
      const event={target,key:'Enter',code,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},...extra};
      hooks.keydown?.(event);
      if(!event.defaultPrevented)target.handlers?.keydown?.(event);
      return !!event.defaultPrevented;
    };
    for(const name of ['terminal-block-mode','terminal-shell-mode','terminal-chat-toggle','terminal-unified-mode',
      'terminal-chat-send','running-live','running-stop']){
      if(name==='running-live')chat.showStatus({chat:{surface:'running',running,prompt:null,newest_completed:null}},owner);
      const button=document.activeElement=get('#'+name);
      assert(!down(button,{key:'Process',isComposing:true,keyCode:229}));
      assert(down(button,{repeat:false}));
      hooks.keyup({key:'Enter',code});
      if(name==='running-stop'){
        assert(down(button,{isComposing:true,shiftKey:true}));
        hooks.keyup({key:'Shift',code:'ShiftLeft'});
        assert(down(button,{repeat:false}));
        hooks.keyup({key:'Enter',code});
      }
      assert(!down(button,{shiftKey:true}));
      await button.handlers.click();
      assert.equal(document.activeElement,terminal);
      assert(down(terminal,{shiftKey:true,repeat:true}));
      assert(!down(terminal,{code:code==='Enter'?'NumpadEnter':'Enter',repeat:true}));
      hooks.keyup({key:'Shift',code:'ShiftLeft'});
      assert(down(terminal,{repeat:false}));
      hooks.keyup({key:'Enter',code});
      assert(!down(terminal));assert(!down(terminal,{repeat:true}));
    }
    assert.deepEqual(sent,['3']);
    assert.deepEqual(stopped,[[owner,running.token]]);
    const button=get('#terminal-unified-mode');
    assert(!down(button,{key:'Process',isComposing:true,keyCode:229}));
    assert(down(get('#terminal-shell-mode'),{repeat:false}));
    hooks.blur();
    assert(!down(terminal,{repeat:true}));
    assert(!down(button,{key:' ',code:'Space'}));
  }
});
