import assert from 'node:assert/strict';
import test from 'node:test';
import {terminalWordSpan} from '../web/terminal-word.js';

test('double-click token boundaries preserve shell arguments without grabbing prose punctuation',()=>{
  for(const value of ['src/main.rs:42:3','~/目录/文件.txt','https://example.net/path?a=1&b=2#top',
      'C:\\src\\file.rs:22','--color=auto','.gitignore','feature/new-ui','x_1','中文','Cafe\u0301','🙂','👩🏽‍💻','🇨🇳']){
    const text='before ('+value+'). after';
    for(let offset=8;offset<8+value.length;offset++){
      const range=terminalWordSpan(text,offset);
      assert.equal(text.slice(range.start,range.end),value,text);
    }
  }
  const text='目录。\n  [ok]:: ...   foo.py.';
  for(const [at,word] of [[2,'。'],[4,'  '],[6,'['],[10,'::'],[14,'...'],[20,'foo.py'],[text.length-1,'.']]){
    const range=terminalWordSpan(text,at);
    assert.equal(text.slice(range.start,range.end),word);
  }
  for(const at of [-1,3,text.length])assert.equal(terminalWordSpan(text,at),null);
});

test('word selection uses complete graphemes at every UTF-16 offset, including both sides of icons',()=>{
  const prefix='earlier/path.txt\r\n';
  for(const pieces of [
    ['⚙️','配置.toml','❤️','中文'],
    ['ℹ️','README.md','ℹ️ℹ️','目录/配置.rs'],
    ['🇨🇳','🇳🇿','文档.md'],
    ['🇨🇨','🇨','!','!\u0301','!!'],
    ['👩‍👩','👩👩','👩🏻'],
    ['1️⃣','--color=auto','#️⃣','42'],
    ['文档','🏴‍☠️','~/中文/e\u0301.rs:3','.'],
    ['❤️','❤','👩🏽‍💻','👩‍💻'],
    ['.gitignore','🏳️‍🌈','C:\\src\\file.rs:22'],
    ['❤️❤️','A','🙂🙂','...'],
  ]){
    const text=prefix+pieces.join('')+'\nmore';
    let start=prefix.length;
    for(const piece of pieces){
      const end=start+piece.length;
      for(let offset=start;offset<end;offset++){
        assert.deepEqual(terminalWordSpan(text,offset),{start,end},JSON.stringify({piece,offset}));
      }
      start=end;
    }
  }
});

test('long wrapped paths and repeated flags stay whole without selecting adjoining tokens',()=>{
  const prefix='a b c\n'.repeat(4000), path='目录/'.repeat(8000)+'文件.md';
  const flags='🇨🇳'.repeat(1000);
  const line=prefix+'⚙️'+path+flags+'🇳🇿';
  const start=prefix.length+'⚙️'.length, end=start+path.length;
  assert.deepEqual(terminalWordSpan(line,end-1),{start,end});
  assert.deepEqual(terminalWordSpan(line,end+flags.length-1),{start:end,end:end+flags.length});
  assert.deepEqual(terminalWordSpan(line,line.length-1),{start:end+flags.length,end:line.length});
});

test('repeated punctuation at the end of a long line only expands the matching glyphs',()=>{
  const path='a'.repeat(127500);
  for(const symbols of ['!!','！！','❤️❤️']){
    const text=path+symbols;
    for(const offset of [path.length,text.length-1]){
      assert.deepEqual(terminalWordSpan(text,offset),{start:path.length,end:text.length});
    }
  }
});
