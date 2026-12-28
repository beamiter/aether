import test from 'node:test';
import assert from 'node:assert/strict';
import {directoryCopyAction} from '../web/directory-copy.js';
import {paletteMatches} from '../web/terminal-shell.js';

function fixture() {
  const initial={epoch:4,session:'a'.repeat(32),generation:2};
  let owner=initial,reply;
  const calls=[],messages=[];
  const action=directoryCopyAction({getOwner:()=>owner,announce:text=>messages.push(text),
    invoke:async(name,args)=>{calls.push({name,args});if(name==='local_shell_working_directories')return reply;}});
  return {action,calls,messages,initial,setOwner(value){owner=value;},setReply(value){reply=value;}};
}
test('copy directory reads the active local identity only on activation and preserves the exact path',async()=>{
  const f=fixture();f.setReply([{epoch:4,session:f.initial.session,cwd:'/work/中文 folder'}]);
  assert.equal(f.action.enabled(),true);assert.deepEqual(f.calls,[]);
  await f.action.run();
  assert.deepEqual(f.calls[0],{name:'local_shell_working_directories',args:{owner:f.initial,tabs:[{epoch:4,session:f.initial.session}]}});
  assert.deepEqual(f.calls[1],{name:'copy_terminal_text',args:{text:'/work/中文 folder'}});
  assert.deepEqual(f.messages,['Current directory copied.']);
});
test('unavailable or changed sources never replace the clipboard',async()=>{
  const f=fixture();f.setOwner(null);assert.equal(f.action.enabled(),false);await f.action.run();assert.deepEqual(f.calls,[]);
  for(const row of [null,{epoch:5,session:f.initial.session,cwd:'/work'},
    {epoch:4,session:'b'.repeat(32),cwd:'/work'},{epoch:4,session:f.initial.session,cwd:null},
    {epoch:4,session:f.initial.session,cwd:'/work/fake\ncommand'},
    {epoch:4,session:f.initial.session,cwd:'/work/\u202emixed'},
    {epoch:4,session:f.initial.session,cwd:'relative'}]){
    f.setOwner(f.initial);f.setReply(row?[row]:null);await f.action.run();
  }
  assert.equal(f.calls.some(call=>call.name==='copy_terminal_text'),false);
  let resolve;
  f.setReply(new Promise(done=>resolve=done));f.setOwner(f.initial);
  const pending=f.action.run();assert.equal(f.action.enabled(),false);
  await f.action.run();f.setOwner({...f.initial,generation:3});
  resolve([{epoch:4,session:f.initial.session,cwd:'/work'}]);await pending;
  assert.equal(f.calls.some(call=>call.name==='copy_terminal_text'),false);
});
test('productivity actions are discoverable by Chinese names without added keybindings',()=>{
  const actions=[{id:'edit:copy_directory',label:'Copy current directory'},
    {id:'wallpaper:toggle',label:'Toggle workspace wallpaper'},{id:'wallpaper:next',label:'Next wallpaper'},
    {id:'wallpaper:previous',label:'Previous wallpaper'},
    {id:'wallpaper:motion',label:'Toggle wallpaper animation'}];
  for(const [term,id] of [['复制当前目录','edit:copy_directory'],['复制工作目录','edit:copy_directory'],
    ['切换壁纸','wallpaper:toggle'],['下一张壁纸','wallpaper:next'],['上一张壁纸','wallpaper:previous'],
    ['切换壁纸动画','wallpaper:motion'],['壁纸动画','wallpaper:motion']]){
    assert.equal(paletteMatches(term,actions,()=>[])[0].id,id);
  }
});
