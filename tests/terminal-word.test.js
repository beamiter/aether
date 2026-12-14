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
