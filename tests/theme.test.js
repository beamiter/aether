import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyTheme,contrast,readable,renderThemePreview,themeProperties} from '../web/theme.js';

const ansi=Array.from({length:16},(_,i)=>[200+i,190+i,180+i]);
const light={
  ui:{window_bg:[250,250,250],panel_bg:[240,240,240],text:[20,20,20],border:[185,185,185],text_disabled:[143,143,143]},
  terminal:{foreground:[0,0,0],background:[255,255,255],ansi_colors:ansi},
  tabbar:{active_border:[100,200,255]},
};
const rgb=value=>value.match(/\d+/g).map(Number);

test('light controls, labels, code and status text stay legible without rewriting any ANSI colors',()=>{
  const original=structuredClone(light);
  const tokens=themeProperties(light);
  assert.equal(tokens['color-scheme'],'light');
  for(const name of ['--ui-text','--muted','--accent','--success','--warning','--failure','--code-meta','--code-type']){
    const text=rgb(tokens[name]);
    for(const surface of [light.ui.window_bg,light.ui.panel_bg,light.terminal.background]){
      assert.ok(contrast(text,surface)>=4.5,name);
    }
  }
  assert.ok(contrast(rgb(tokens['--accent']),rgb(tokens['--accent-ink']))>=4.5);
  assert.deepEqual(light,original);
  assert.equal(contrast([0,0,0],[255,255,255]),21);
  assert.deepEqual(readable([177,210,222],[[6,7,8]]),[177,210,222]);
});

test('settings update foreground and surface together and keep the sample cursor visible',()=>{
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  const dialog=css.match(/#appearance\s*\{([^}]+)\}/)?.[1];
  assert.match(dialog,/color:\s*var\(--ui-text\)/);
  const properties=css.match(/#appearance\s+:is\(button,\s*input,\s*select\)\s*\{[^}]*transition-property:\s*([^;]+);/)?.[1];
  assert.deepEqual(properties?.split(/,\s*/),['border-color','box-shadow','transform']);
  const reduced=css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduced,/#appearance,\s*#appearance \*\s*\{[^}]*transition-duration:\s*0s\s*!important/);
  const sample=css.match(/#appearance-sample,\s*#theme-editor-sample\s*\{([^}]+)\}/)?.[1];
  assert.match(sample,/white-space:\s*normal;/);
  assert.match(sample,/overflow-wrap:\s*anywhere;/);
  const wrapping=css.match(/#appearance-sample\s*\{([^}]+)\}/)?.[1];
  assert.match(wrapping,/text-wrap:\s*balance;/);
});

test('opposite terminal and panel tones stay distinct and a bad theme cannot partially replace the last one',()=>{
  const props=new Map(),style={setProperty:(name,value)=>props.set(name,value),removeProperty:name=>props.delete(name)};
  applyTheme(style,{...light,terminal:{...light.terminal,background:[5,9,10]}});
  assert.equal(props.get('--terminal-canvas-bg'),'rgb(5 9 10)');
  assert.equal(props.get('--terminal-bg'),'rgb(250 250 250)');
  const prior=new Map(props);
  assert.throws(()=>applyTheme(style,{ui:{...light.ui,panel_bg:[0,0,300]}}),/invalid/);
  assert.deepEqual(props,prior);
  applyTheme(style,null);
  assert.equal(props.size,0);
});

test('the preview shows the resolved terminal colors, swatches and contrast without applying them',()=>{
  const nodes=new Map();
  const createElement=()=>({style:{setProperty(key,value){this[key]=value;}},replaceChildren(...nodes){this.children=nodes;}});
  const get=id=>{if(!nodes.has(id))nodes.set(id,createElement());return nodes.get(id);};
  const document={querySelector:get,createElement};
  const palette={foreground:[131,131,131],background:[140,140,140],cursor:[8,9,10],ansi};
  renderThemePreview(document,palette,false);
  assert.equal(get('#appearance-sample').style['--sample-cursor'],'rgb(8 9 10)');
  assert.equal(get('#appearance-swatches').children.length,16);
  assert.match(get('#appearance-contrast').textContent,/Preview.*Low contrast/);
  renderThemePreview(document,{...palette,foreground:[0,0,0],background:[255,255,255]},true);
  assert.equal(get('#appearance-contrast').textContent,'Applied · 21.0:1');
  renderThemePreview(document,{...palette,ansi:ansi.slice(0,15)},false);
  assert.equal(get('#appearance-preview').hidden,true);
});

test('transcript text, selection and all ANSI colors follow the terminal independently of the chrome',()=>{
  const values=new Map();
  const style={setProperty:(key,value)=>values.set(key,value),removeProperty:key=>values.delete(key)};
  applyTheme(style,{...light,terminal:{...light.terminal,foreground:[225,230,240],
    background:[17,24,32],selection:[20,90,180,85]}});
  assert.equal(values.get('--terminal-fg'),'rgb(225 230 240)');
  assert.equal(values.get('--terminal-selection'),'rgb(20 90 180 / 0.3333333333333333)');
  assert.equal(values.get('--terminal-canvas-bg'),'rgb(17 24 32)');
  for(const [i,color] of ansi.entries())assert.equal(values.get('--terminal-ansi-'+i),'rgb('+color.join(' ')+')');
  applyTheme(style,null);
  assert.equal(values.size,0);
});
