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
    focus(){document.activeElement=this;this.events.focus?.();},
    select(){this.selected=true;},
    scrollIntoView(){this.revealed=true;},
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
