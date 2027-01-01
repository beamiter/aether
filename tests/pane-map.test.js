import test from 'node:test';
import assert from 'node:assert/strict';
import {installPaneMap} from '../web/pane-map.js';

function paneMap() {
  const ids = new Map(), actions = [], held = [], revealed = [];
  const node = () => ({
    dataset:{}, style:{}, append(){}, setAttribute(){},
    addEventListener(type, fn) { this['on' + type] = fn; },
    focus() { document.activeElement = this; },
    scrollIntoView() { revealed.push(this); },
    replaceChildren(...items) { this.items = items; },
    getBoundingClientRect() { return {left:0,top:80,bottom:180,right:180,width:180,height:100}; },
  });
  const win = {...node(), innerWidth:900, innerHeight:500};
  const document = {...node(), defaultView:win, createElement:node, getElementById(id) {
    if (!ids.has(id)) ids.set(id,node());
    return ids.get(id);
  }};
  const get = name => document.getElementById('pane-map' + name);
  const dialog = get('');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const pair = (first,second) => ({first,second,arrangement:'columns',share:500});
  const tree = pair(pair({epoch:1},{epoch:2}),pair({epoch:3},{epoch:4}));
  const rows = [1,2,3,4].map(key => ({key,element:node(),target:{},current:key === 2,available:key !== 3}));
  installPaneMap(document, {
    capture:() => ({tree,layout:1,active:2,group:1,rows:rows.map(row => ({...row}))}),
    holdKey:event => held.push(event.code), activate:(_,row,swap) => actions.push([row.key,swap]), restore(){},
  }).open();
  function press(key, extra = {}) {
    const event = {key,code:key,target:document.activeElement,preventDefault(){this.defaultPrevented=true;},...extra};
    dialog.onkeydown(event);
    return !!event.defaultPrevented;
  }
  function compact() { win.innerWidth = 170; win.onresize(); }
  return {dialog,get,actions,held,revealed,press,compact,current:() => document.activeElement,buttons:get('-grid').items};
}

test('pane map keeps Tab in the dialog and skips disconnected panes both ways', () => {
  const {get,buttons,press,current} = paneMap();
  for (const target of [buttons[3],get('-focus'),get('-swap'),get('-close'),buttons[0],buttons[1]]) {
    assert(press('Tab'));
    assert.equal(current(),target);
  }
  assert(press('Tab',{repeat:true}));
  assert.equal(current(),buttons[1]);
  for (const key of ['ISOLeftTab','ISO_Left_Tab','Tab']) {
    get('-focus').focus();
    assert(press(key,{shiftKey:key==='Tab'}));
    assert.equal(current(),buttons[3]);
    assert(press('Unidentified',{code:'Tab',shiftKey:true}));
    assert.equal(current(),buttons[1]);
  }
});

test('compact pane map reveals the current edge again only on a fresh navigation key', () => {
  const {buttons,press,compact,current,revealed,actions} = paneMap();
  compact();
  for (const [key,button] of [['End',buttons[3]],['Home',buttons[0]]]) {
    revealed.length = 0;
    press(key);
    assert.equal(current(),button);
    press(key,{repeat:true});
    assert.deepEqual(revealed,[]);
    press(key);
    assert.deepEqual(revealed,[button]);
  }
  assert.deepEqual(actions,[]);
});

test('pane map follows available spatial neighbors and the visible order after a resize', () => {
  const {get,buttons,actions,press,compact,current,revealed} = paneMap();
  press('ArrowRight');
  assert.equal(current(),buttons[3]);
  compact();
  assert.deepEqual(revealed,[buttons[3]]);
  press('ArrowUp');
  assert.equal(current(),buttons[1]);
  press('ArrowUp');
  assert.equal(current(),buttons[0]);
  press('ArrowUp');
  assert.equal(current(),buttons[0]);
  get('-swap').focus();
  get('-swap').onclick();
  press('ArrowDown');
  assert.equal(current(),buttons[3]);
  assert.deepEqual(actions,[]);
  assert(press('Enter'));
  assert.deepEqual(actions,[[4,true]]);
});

test('pane map keeps IME choices and modified button presses out of Swap', () => {
  const {get,buttons,actions,dialog,held,press} = paneMap();
  get('-swap').onclick();
  buttons[0].focus();
  assert(!press('Process',{code:'Digit4'}));
  assert(!press('Dead',{code:'Digit4'}));
  assert(!press('4',{code:'Digit4',keyCode:229}));
  assert(!press('Enter',{isComposing:true}));
  assert(press(' ',{code:'Space',ctrlKey:true}));
  assert(press('Enter',{altKey:true}));
  assert(press('Enter',{repeat:true}));
  assert.deepEqual(held,['Digit4','Digit4','Digit4','Enter','Space','Enter']);
  assert.deepEqual(actions,[]);
  assert(dialog.open);
  assert(press(' ',{code:'Space'}));
  assert.deepEqual(actions,[[1,true]]);
  assert(!dialog.open);
});
