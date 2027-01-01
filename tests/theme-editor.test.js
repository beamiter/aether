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
    addEventListener(key,handler){
      const previous=this.events[key];
      this.events[key]=previous?(...args)=>{previous(...args);return handler(...args);}:handler;
    },
    setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];},
    toggleAttribute(key,value){this[key]=value;},
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},
    showModal(){this.open=true;},close(){this.open=false;},
    focus(){document.activeElement=this;this.events.focus?.();},
    select(){this.selected=true;},
    scrollIntoView(){this.revealed=true;},
    edit(value){this.value=value;this.events.input();},
  });
  const document={...node(),body:node(),createElement:node,querySelector(selector){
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

test('text and cursor contrast use the draft background and never block an exact low-contrast copy',async()=>{
  const preview={...palette,foreground:[119,119,119],background:[255,255,255]};
  const saves=[],h=fixture(async draft=>{saves.push(draft);return {name:draft.name,preview};});
  const [fg,bg,cursor]=h.get('primary').children.map(row=>row.children[2]);
  const readout=h.get('contrast');
  h.get('name').edit('Smoke');
  bg.edit('fff');
  assert.equal(readout.textContent,'Text —\nCursor —');
  assert.equal(h.get('save').disabled,true);
  bg.edit('ffffff');fg.edit('000000');cursor.edit('000000');
  assert.equal(readout.textContent,'Text 21.00:1\nCursor 21.00:1');
  assert.equal(readout['data-low'],false);
  fg.edit('ef0000'); // 4.4966… rounds to 4.50 but misses the target.
  assert.match(readout.textContent,/Text Below 4\.5:1/);
  assert.equal(readout['data-low'],true);
  fg.edit('767676');
  assert.equal(readout['data-low'],false);
  fg.edit('777777');cursor.edit('ffffff');
  assert.equal(readout.textContent,'Text 4.48:1 · Below 4.5:1\nCursor 1.00:1 · Below 3:1');
  assert.equal(h.get('save').disabled,false);
  assert.deepEqual(saves,[]);
  await h.submit();
  assert.deepEqual(saves[0].colors.slice(0,3),['#777777','#FFFFFF','#FFFFFF']);
  assert.deepEqual(h.created,[{name:'Smoke',preview}]);
});

test('numbered ANSI swatches keep one tab stop, reveal the exact color and follow background edits',()=>{
  const h=fixture(()=>assert.fail('editing must not save'));
  const tiles=h.get('swatches').children,buttons=tiles.map(tile=>tile.children[0]);
  assert.equal(buttons.length,16);
  const stops=()=>buttons.filter(button=>button.tabIndex===0).map(button=>button.textContent);
  const key=(key,extra={})=>{
    let prevented=false;
    h.document.activeElement.events.keydown({key,...extra,preventDefault(){prevented=true;}});
    return prevented;
  };
  buttons[0].focus();
  assert.deepEqual(stops(),['0']);
  assert.equal(key('End',{isComposing:true}),false);
  assert.equal(key('ArrowDown',{altKey:true}),false);
  assert.ok(key('ArrowDown'));assert.ok(key('ArrowRight'));
  assert.deepEqual(stops(),['9']);
  key('ArrowUp');key('ArrowLeft');
  assert.equal(h.document.activeElement,buttons[0]);
  key('End');
  const last=buttons[15],row=h.get('ansi').children[15],input=row.children[2];
  assert.equal(last.type,'button');
  assert.equal(last['aria-controls'],input.id);
  assert.match(last['aria-label'],/ANSI 15 · Color 18 · #0F78F0/);
  last.events.click();
  assert.equal(h.document.activeElement,input);
  assert.ok(input.selected&&row.revealed);
  input.edit('000000');
  assert.equal(tiles[15].style.color,'white');
  h.get('primary').children[1].children[1].edit('#ffffff');
  assert.match(last.title,/#000000 · 21\.00:1/);
  input.edit('ffffff');
  assert.equal(tiles[15].style.color,'black');
  assert.match(last.title,/#FFFFFF · 1\.00:1 · Below 4\.5:1/);
  assert.equal(h.get('swatches').children,tiles);
  assert.deepEqual(stops(),['15']);
  last.focus();key('Home');
  assert.deepEqual(stops(),['0']);
});

test('a single restore recovers incomplete hex without losing other edits or the theme name',()=>{
  const h=fixture(()=>assert.fail('restore must not save'));
  h.get('name').edit('Ocean');
  const [,picker,input,restore]=h.get('ansi').children[6].children;
  assert.equal(restore.type,'button');
  assert.equal(restore.hidden,true);
  assert.match(restore['aria-label'],/Color 9.*#0678F0/);
  input.edit('0678f0');
  assert.equal(restore.hidden,true);
  picker.edit('#113355');
  assert.equal(restore.hidden,false);
  input.edit('bad');
  const bg=h.get('primary').children[1].children[2];
  bg.edit('334455');
  assert.equal(h.get('sample').style.backgroundColor,'rgb(51 68 85)');
  assert.equal(h.get('sample').style['--sample-prompt'],'rgb(17 51 85)');
  assert.equal(h.get('save').disabled,true);
  restore.events.click();
  assert.equal(h.document.activeElement,input);
  assert.equal(input.value,'#0678F0');
  assert.equal(input['aria-invalid'],undefined);
  assert.equal(picker.value,'#0678f0');
  assert.equal(restore.hidden,true);
  assert.equal(h.get('sample').style['--sample-prompt'],'rgb(6 120 240)');
  assert.equal(bg.value,'334455');
  assert.equal(h.get('name').value,'Ocean');
  assert.equal(h.get('save').disabled,false);
});

test('holding Enter across a swatch or restore focus change cannot implicitly save the theme',async()=>{
  const saves=[],h=fixture(async draft=>{saves.push(draft);return {name:draft.name,preview:palette};});
  const [,,input,restore]=h.get('ansi').children[0].children;
  h.get('name').edit('Sky');
  const blocked=(extra={})=>{
    let prevented=false;
    h.get('form').events.keydown({target:h.document.activeElement,key:'Enter',...extra,
      preventDefault(){prevented=true;}});
    return prevented;
  };
  for(const button of [h.get('swatches').children[0].children[0],restore]){
    if(button===restore)input.edit('ABCDEF');
    button.focus();
    assert.equal(blocked(),false);
    button.events.click();
    assert.equal(h.document.activeElement,input);
    assert.equal(h.get('save').disabled,false);
    assert.ok(blocked({repeat:true}));
  }
  for(const extra of [{key:'ArrowDown'},{isComposing:true},{keyCode:229}]){
    assert.equal(blocked({repeat:true,...extra}),false);
  }
  assert.deepEqual(saves,[]);
  assert.equal(blocked(),false);
  await h.submit();
  assert.equal(saves.length,1);
  assert.equal(h.get('').open,false);
});

test('only an exact native receipt previews the copy, with one save in flight and retryable edits',async()=>{
  const saves=[],h=fixture(draft=>new Promise((resolve,reject)=>saves.push({draft,resolve,reject})));
  h.get('name').edit('Sky');
  const input=h.get('ansi').children[15].children[2];
  input.edit('22cdef');
  const pending=h.submit();
  assert.equal(h.get('cancel').disabled,true);
  const restore=h.get('ansi').children[15].children[3],swatch=h.get('swatches').children[15].children[0];
  assert.equal(restore.disabled,true);
  assert.equal(swatch.disabled,true);
  restore.events.click();
  assert.equal(input.value,'22cdef');
  assert.equal(saves[0].draft.colors[18],'#22CDEF');
  assert.equal(saves[0].draft.base,'light');
  await h.submit();assert.equal(saves.length,1);
  saves[0].resolve({name:'Sky',preview:palette});await pending;
  assert.equal(h.created.length,0);assert.equal(h.get('').open,true);
  assert.equal(restore.disabled,false);
  assert.equal(swatch.disabled,false);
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

const row=(h,i)=>i<3?h.get('primary').children[i]:h.get('ansi').children[i-3];
function shortcut(h,target,key,extra={}){
  let blocked=false;
  h.get('form').events.keydown({key,target,ctrlKey:true,preventDefault(){blocked=true;},...extra});
  return blocked;
}

test('undo and redo group a hex edit, picker drag, restore and palette reset without editing the name',()=>{
  const h=fixture(()=>assert.fail('history cannot save'));
  const undo=h.get('undo'),redo=h.get('redo'),name=h.get('name');
  const [,picker,bg,restore]=row(h,1).children;
  const [,last,ansi]=row(h,18).children;
  assert.ok(undo.disabled&&redo.disabled);
  name.edit('Test');
  for(const value of ['', 'a', 'ab', 'abc','abcd','abcde','abcdef'])bg.edit(value);
  bg.events.blur();
  last.edit('#123456');last.edit('#222222');last.edit('#333333');last.events.change();
  assert.ok(shortcut(h,ansi,'z'));
  assert.equal(ansi.value,'#0F78F0');
  assert.equal(bg.value,'#ABCDEF');
  assert.ok(shortcut(h,bg,'z'));
  assert.equal(bg.value,'#15212D');
  assert.equal(picker.value,'#15212d');
  assert.equal(h.get('sample').style.backgroundColor,'rgb(21 33 45)');
  assert.ok(undo.disabled);
  assert.ok(shortcut(h,bg,'Z',{shiftKey:true}));
  assert.ok(shortcut(h,bg,'y'));
  assert.equal(ansi.value,'#333333');
  assert.equal(h.get('swatches').children[15].style.backgroundColor,'#333333');
  assert.ok(redo.disabled);
  restore.events.click();
  assert.equal(bg.value,'#15212D');
  undo.events.click();
  assert.equal(bg.value,'#ABCDEF');
  h.get('reset').events.click();
  assert.equal(ansi.value,'#0F78F0');
  assert.ok(redo.disabled);
  undo.events.click();
  assert.equal(ansi.value,'#333333');
  assert.equal(bg.value,'#ABCDEF');
  assert.equal(shortcut(h,name,'z'),false);
  assert.equal(shortcut(h,bg,'z',{altKey:true}),false);
  assert.equal(name.value,'Test');
  bg.edit('#FF0000');
  assert.ok(redo.disabled);
});

test('palette history restores invalid hex with its own last valid preview and is isolated by open',()=>{
  const h=fixture(()=>assert.fail('editing cannot save'));
  const undo=h.get('undo'),redo=h.get('redo');
  const [,picker,bg]=row(h,1).children;
  h.get('name').edit('Sky');
  bg.edit('aabbcc');bg.edit('#cc');
  h.get('reset').events.click();
  assert.equal(h.get('save').disabled,false);
  undo.events.click();
  assert.equal(bg.value,'#cc');
  assert.equal(picker.value,'#aabbcc');
  assert.equal(h.get('contrast').textContent,'Text —\nCursor —');
  assert.equal(h.get('sample').style.backgroundColor,'rgb(170 187 204)');
  assert.ok(h.get('save').disabled);
  undo.events.click();
  assert.equal(bg.value,'#AABBCC');
  assert.equal(h.get('save').disabled,false);
  redo.events.click();assert.ok(h.get('save').disabled);
  h.get('cancel').events.click();h.editor.open('dark',palette,labels);
  assert.ok(undo.disabled&&redo.disabled);
  bg.edit('#FFFFFF');
  assert.equal(row(h,1).children[2].value,'#15212D');
  assert.ok(undo.disabled&&redo.disabled);
});

test('name and color preedit cannot save early or update the committed palette',async()=>{
  const saves=[],h=fixture(async draft=>{saves.push(draft);return {name:draft.name,preview:palette};});
  const bg=row(h,1).children[2],name=h.get('name');
  name.edit('Sky');
  name.events.compositionstart();
  name.edit('kong');
  assert.ok(h.get('save').disabled);
  name.events.compositionend({data:''});
  name.edit('空');
  await h.submit();assert.deepEqual(saves,[]);
  name.events.keyup({key:'Enter'});
  assert.equal(h.get('save').disabled,false);
  bg.events.compositionstart();
  bg.edit('#ffffff');
  assert.equal(h.get('sample').style.backgroundColor,'rgb(21 33 45)');
  assert.ok(h.get('save').disabled&&h.get('reset').disabled);
  assert.equal(shortcut(h,bg,'z',{isComposing:true}),false);
  await h.submit();assert.deepEqual(saves,[]);
  bg.edit('#15212D');bg.events.compositionend({data:'x'});
  assert.equal(h.get('save').disabled,false);
  await h.submit();assert.equal(saves.length,1);
  assert.equal(saves[0].name,'空');
});

test('an IME confirmation cannot submit a theme or close the editor on Escape',async()=>{
  const h=fixture(()=>assert.fail('unexpected save')),name=h.get('name');
  name.edit('雪');
  name.selectionStart=name.selectionEnd=1;
  name.events.compositionstart();
  name.value='雪hua';name.events.input({isComposing:true,data:'hua'});
  let blocked=false;
  h.get('save').events.pointerdown({preventDefault(){blocked=true;}});
  assert.ok(blocked);
  blocked=false;
  h.get('').events.cancel({preventDefault(){blocked=true;}});
  assert.ok(blocked);
  for(const code of ['Enter','NumpadEnter']){
    blocked=false;
    h.get('form').events.keydown({key:'Process',keyCode:229,code,isComposing:true,
      preventDefault(){blocked=true;}});
    assert.equal(blocked,false);
    name.value='雪花';name.events.input({isComposing:true,data:'花'});
    name.events.compositionend({data:'花'});
    assert.equal(h.get('save').disabled,false);
    const enter=()=>h.get('form').events.keydown({key:'Enter',code,preventDefault(){blocked=true;}});
    enter();
    assert.equal(blocked,true);
    h.document.events.keyup({code});
    blocked=false;enter();
    assert.equal(blocked,false);
    h.document.events.keyup({code});
  }
});

test('a late candidate or focus change keeps uncommitted text out of the saved copy',async()=>{
  const h=fixture(()=>assert.fail('unexpected save')),name=h.get('name');
  name.edit('雪…花');
  name.selectionStart=name.selectionEnd=1;
  name.events.compositionstart();
  name.value='雪hu…花';name.events.input({isComposing:true,data:'hu'});
  name.value='雪hua…花';
  name.events.input({isComposing:false,inputType:'insertCompositionText',data:'hua'});
  assert.equal(h.get('save').disabled,true);
  name.events.compositionend({data:'花'});
  assert.ok(h.get('save').disabled);
  name.events.blur();name.events.keyup({key:'Enter'});
  await h.submit();
  assert.ok(h.get('save').disabled);
  name.edit('雪花…花');
  assert.equal(h.get('save').disabled,false);
  name.value='雪花…花ni';name.events.input({isComposing:true,data:'ni'});
  name.events.blur();name.events.keyup({key:'Tab'});
  assert.ok(h.get('save').disabled);
  name.edit('雪花…花你');
  assert.equal(h.get('save').disabled,false);
  name.events.compositionstart();name.edit('雪hua');
  name.events.blur();name.events.keyup({key:'Tab'});
  assert.ok(h.get('save').disabled);
  name.events.input({inputType:'insertFromComposition'});
  assert.equal(h.get('save').disabled,false);
});

test('an empty composition end keeps incomplete color edits out of the undo history',()=>{
  const h=fixture(()=>assert.fail('unexpected save')),bg=row(h,1).children[2];
  h.get('name').edit('Sky');
  bg.selectionStart=0;bg.selectionEnd=7;
  bg.events.compositionstart();
  bg.value='abcdef';bg.events.input({isComposing:true,data:'abcdef'});
  bg.events.compositionend({data:''});
  bg.events.keyup({key:'Enter'});
  assert.ok(h.get('save').disabled&&h.get('undo').disabled);
  assert.equal(h.get('sample').style.backgroundColor,'rgb(21 33 45)');
  bg.edit('77ffaa');
  assert.equal(h.get('save').disabled,false);
  assert.equal(h.get('sample').style.backgroundColor,'rgb(119 255 170)');
  h.get('undo').events.click();
  assert.equal(bg.value,'#15212D');
});

test('an interrupted composition accepts a late final value, Cancel, or a fresh color pick',()=>{
  const h=fixture(()=>assert.fail('unexpected save')),name=h.get('name');
  name.edit('初雪');name.selectionStart=name.selectionEnd=2;
  const interrupt=(field,value)=>{
    field.events.compositionstart();
    field.value=value;field.events.input({isComposing:true,data:value});
    field.events.compositionend({data:''});
    field.events.keyup({key:'Enter'});
    assert.equal(h.get('save').disabled,true);
  };
  interrupt(name,'初雪hua');
  h.get('').events.cancel({preventDefault(){assert.fail('the composition already ended');}});
  name.value='初雪花';name.events.compositionend({data:'花'});
  assert.equal(h.get('save').disabled,false);
  const [,picker,bg,restore]=row(h,1).children;
  interrupt(bg,'abcdef');
  picker.edit('#001122');
  assert.equal(bg.value,'#001122');
  assert.equal(h.get('save').disabled,false);
  interrupt(bg,'123456');
  restore.events.click();
  assert.equal(bg.value,'#15212D');
  assert.equal(h.get('save').disabled,false);
});

test('tracked Enter survives GTK modifier release until the matching physical key comes up',()=>{
  const h=fixture(()=>assert.fail('unexpected save'));
  const swatch=h.get('swatches').children[0].children[0];
  const input=row(h,3).children[2];
  h.get('name').edit('Sky');
  const press=(target,shiftKey=false)=>shortcut(h,target,'Enter',{code:'Enter',repeat:false,ctrlKey:false,shiftKey});
  assert.equal(press(swatch,true),false);
  swatch.events.click();
  h.document.events.keyup({key:'Shift',code:'ShiftLeft'});
  assert.ok(press(input));
  h.document.events.keyup({key:'Enter',code:'NumpadEnter'});
  assert.ok(press(input));
  h.document.events.keyup({key:'Enter',code:'Enter'});
  assert.equal(press(input),false);
});

test('a failed save preserves palette history and in-flight controls cannot rewrite it',async()=>{
  let fail;
  const h=fixture(()=>new Promise((_,reject)=>{fail=reject;}));
  const bg=row(h,1).children[2];
  h.get('name').edit('Sky');bg.edit('445566');bg.focus();
  const saving=h.submit();
  h.document.activeElement=h.document.body; // browsers blur a disabled control
  assert.ok(h.get('undo').disabled&&h.get('redo').disabled);
  h.get('undo').events.click();assert.equal(bg.value,'445566');
  fail(Error('already exists'));await saving;
  assert.match(h.get('status').textContent,/already exists/);
  assert.equal(h.document.activeElement,bg);
  assert.equal(h.get('undo').disabled,false);
  h.get('undo').events.click();
  assert.equal(bg.value,'#15212D');
});

test('dragging back through the original color cannot overwrite an earlier undo step',()=>{
  const h=fixture(()=>assert.fail('editing cannot save'));
  const bg=row(h,1).children[2],picker=row(h,18).children[1];
  bg.edit('222222');
  picker.edit('#333333');picker.edit('#0f78f0');picker.edit('#444444');picker.events.change();
  h.get('undo').events.click();
  assert.equal(bg.value,'#222222');
  assert.equal(picker.value,'#0f78f0');
  const undo=h.get('undo'),redo=h.get('redo');
  undo.focus();undo.events.click();
  assert.equal(bg.value,'#15212D');
  assert.equal(h.document.activeElement,redo);
  redo.events.click();redo.events.click();
  assert.equal(h.document.activeElement,undo);
});

test('only the most recent 64 color steps are kept and the original remains available through reset',()=>{
  const h=fixture(()=>assert.fail('editing cannot save'));
  const bg=row(h,1).children[2];
  for(let i=1;i<=65;i++)bg.edit(i.toString(16).padStart(6,'0'));
  for(let i=0;i<64;i++)h.get('undo').events.click();
  assert.ok(h.get('undo').disabled);
  assert.equal(bg.value,'#000001');
  h.get('reset').events.click();
  assert.equal(bg.value,'#15212D');
});
