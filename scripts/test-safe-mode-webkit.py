#!/usr/bin/env python3
"""Verify isolated safe-mode config, storage, shell environment and real PTY."""
import argparse
import contextlib
import ctypes
import json
import os
import runpy
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

native=runpy.run_path(str(Path(__file__).with_name('test-two-local-webkit.py')))
wait=native['wait_for']


def run(binary):
    assert os.environ.get('DISPLAY') and os.environ.get('XAUTHORITY'),'Run under private authenticated Xvfb'
    with tempfile.TemporaryDirectory(prefix='aether-safe-mode-native-') as temporary,contextlib.ExitStack() as cleanup:
        root=Path(temporary)
        env=os.environ|{'TAURI_WEBVIEW_AUTOMATION':'true','GDK_BACKEND':'x11','LIBGL_ALWAYS_SOFTWARE':'1'}
        for name,leaf in [('HOME','home'),('XDG_CONFIG_HOME','config'),('XDG_CACHE_HOME','cache'),('XDG_DATA_HOME','data'),('XDG_STATE_HOME','state'),('XDG_RUNTIME_DIR','runtime')]:
            path=root/leaf
            path.mkdir(mode=0o700)
            env[name]=str(path)
        config=root/'config/aether/keybindings.toml'
        config.parent.mkdir(mode=0o700)
        config.write_text('broken = [')
        appearance=config.parent/'appearance.json'
        appearance.write_text(json.dumps({'theme':'aether-default','preferences':{'font_family':'serif','font_size':30,'local_shell':'/bin/false','scrollback_rows':0}}))
        appearance.chmod(0o600)
        original_appearance=appearance.read_bytes()
        forbidden=root/'startup-must-not-run'
        rc=root/'home/untrusted-startup'
        rc.write_text('touch '+shlex.quote(str(forbidden))+'\n')
        env.update(ENV=str(rc),BASH_ENV=str(rc),ZDOTDIR=str(rc.parent),AETHER_CONFIG=str(config))
        project=root/'project'
        project.mkdir()
        with socket.socket() as slot:
            slot.bind(('127.0.0.1',0))
            port=slot.getsockname()[1]
        log=cleanup.enter_context((root/'webdriver.log').open('wb'))
        process=subprocess.Popen(['WebKitWebDriver','--host=127.0.0.1',f'--port={port}'],env=env,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
        cleanup.callback(native['stop_driver'],process)
        driver=native['Driver'](port)
        def ready():
            try:
                return driver.request('GET','/status',timeout=1).get('ready')
            except OSError:
                return False
        wait(ready,'private WebDriver')
        def launch(args):
            result=driver.request('POST','/session',{'capabilities':{'alwaysMatch':{'webkitgtk:browserOptions':{'binary':str(binary),'args':args}},'firstMatch':[{}]}},timeout=30)
            driver.session=result['sessionId']
            wait(lambda:driver.execute("return document.readyState==='complete'&&!!globalThis.__TAURI__?.core?.invoke"),'native page')
        launch([])
        driver.execute("localStorage.setItem('safe-original-sentinel','original');localStorage.setItem('aether.local-shell-layout',JSON.stringify({version:1,count:2,active:0}));")
        driver.close()
        launch(['--safe-mode','-d',str(project)])
        cleanup.callback(driver.close)
        wait(lambda:driver.execute("return !document.querySelector('#input').disabled"),'safe-mode plain shell')
        assert driver.execute("return localStorage.getItem('safe-original-sentinel')") is None
        assert driver.execute("return document.querySelector('#restore-local-layout').hidden")
        settings=driver.execute("return __TAURI__.core.invoke('read_shortcut_settings')")
        assert not settings['diagnostics'] and settings['path']!=str(config),settings
        defaults=driver.execute("return __TAURI__.core.invoke('read_appearance')")
        assert defaults['preferences']=={'font_family':'monospace','font_size':18,'local_shell':None,'scrollback_rows':1024},defaults
        assert appearance.read_bytes()==original_appearance
        receipt=root/'safe-environment.json'
        code="import os,json;open("+repr(str(receipt))+",'w').write(json.dumps({'cwd':os.getcwd(),'env':{k:os.environ.get(k) for k in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','ENV','BASH_ENV','ZDOTDIR','AETHER_CONFIG']}}))"
        driver.type('#input','/usr/bin/python3 -c '+shlex.quote(code))
        driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size>0,'actual safe PTY environment')
        report=json.loads(receipt.read_text())
        safe_root=Path(report['env']['HOME']).parent
        assert safe_root.name.startswith('aether-safe-') and report['cwd']==str(project),report
        for name in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME']:
            assert Path(report['env'][name]).parent==safe_root,report
        assert report['env']['ENV'] in [None,'/dev/null'],report
        assert all(report['env'][name] is None for name in ['BASH_ENV','ZDOTDIR','AETHER_CONFIG']),report
        assert config.read_text()=='broken = [' and not forbidden.exists()
        driver.close_terminal(keyboard=True)
        window=subprocess.check_output(['xdotool','search','--onlyvisible','--name','^Aether · Safe mode$'],env=env,text=True).split()
        assert len(window)==1
        class Data(ctypes.Union):
            _fields_=[('longs',ctypes.c_long*5)]
        class Client(ctypes.Structure):
            _fields_=[('type',ctypes.c_int),('serial',ctypes.c_ulong),('send_event',ctypes.c_int),
                      ('display',ctypes.c_void_p),('window',ctypes.c_ulong),('message_type',ctypes.c_ulong),('format',ctypes.c_int),('data',Data)]
        class Event(ctypes.Union):
            _fields_=[('client',Client),('pad',ctypes.c_long*24)]
        xlib=ctypes.CDLL('libX11.so.6')
        xlib.XOpenDisplay.argtypes=[ctypes.c_char_p]
        xlib.XOpenDisplay.restype=ctypes.c_void_p
        xlib.XInternAtom.argtypes=[ctypes.c_void_p,ctypes.c_char_p,ctypes.c_int]
        xlib.XInternAtom.restype=ctypes.c_ulong
        xlib.XSendEvent.argtypes=[ctypes.c_void_p,ctypes.c_ulong,ctypes.c_int,ctypes.c_long,ctypes.POINTER(Event)]
        xlib.XSync.argtypes=[ctypes.c_void_p,ctypes.c_int]
        xlib.XCloseDisplay.argtypes=[ctypes.c_void_p]
        display=xlib.XOpenDisplay(env['DISPLAY'].encode())
        assert display
        try:
            event=Event()
            event.client.type=33
            event.client.display=display
            event.client.window=int(window[0])
            event.client.message_type=xlib.XInternAtom(display,b'WM_PROTOCOLS',0)
            event.client.format=32
            event.client.data.longs[0]=xlib.XInternAtom(display,b'WM_DELETE_WINDOW',0)
            assert xlib.XSendEvent(display,int(window[0]),0,0,ctypes.byref(event))
            xlib.XSync(display,0)
        finally:
            xlib.XCloseDisplay(display)
        wait(lambda:not safe_root.exists(),'private safe-mode state cleanup')
        with contextlib.suppress(Exception):
            driver.close()
        launch([])
        assert driver.execute("return localStorage.getItem('safe-original-sentinel')")=='original'
        assert config.read_text()=='broken = [' and not forbidden.exists()
        print(json.dumps({'case':'PRODUCT.CLI.SAFE.MODE.NATIVE.001','result':'passed','checks':['fresh plain PTY','original cwd retained','native config defaults','WebKit localStorage isolated','user startup env scrubbed','real config unchanged','private state removed on exit','normal storage preserved']}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path)
    run(parser.parse_args().binary.resolve(strict=True))
