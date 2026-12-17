#!/usr/bin/env python3
"""Verify isolated safe-mode config, storage, shell environment and real PTY."""
import argparse
import contextlib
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


@contextlib.contextmanager
def retain_failure(output, state):
    """Retain bounded lifecycle metadata, never profile or terminal contents."""
    try:
        yield
    except Exception as error:
        try:
            if output is not None:
                report = {"case": "PRODUCT.CLI.SAFE.MODE.NATIVE.001", "result": "failed",
                          "error_type": type(error).__name__, "phase": state.get("phase", "startup")}
                safe_root = state.get("safe_root")
                report["private_root_observed"] = safe_root is not None
                if safe_root is not None:
                    report["private_root_exists"] = safe_root.exists()
                    # Fixed directory labels only; do not retain paths, filenames,
                    # environment values, WebKit storage, or application log text.
                    report["private_directories"] = {
                        leaf: (safe_root / leaf).is_dir() for leaf in
                        ("home", "config", "cache", "data", "state", "system-config")}
                identity = state.get("application_identity")
                if identity:
                    pid, stamp = identity
                    report["application"] = {"pid": pid, "start_time": stamp,
                                             "original_process_alive": native["birth"](pid) == stamp}
                log = state.get("driver_log")
                if log is not None and log.exists():
                    report["driver_log_bytes"] = log.stat().st_size
                output.mkdir(mode=0o700, parents=True, exist_ok=True)
                target = output / "failure.json"
                with target.open("x") as retained:
                    os.chmod(target, 0o600)
                    retained.write(json.dumps(report, indent=2) + "\n")
                print(json.dumps({"case": report["case"], "diagnostics_retained": True}), flush=True)
        except Exception:
            # Diagnostics must never replace the original failing assertion.
            print(json.dumps({"case": "PRODUCT.CLI.SAFE.MODE.NATIVE.001",
                              "diagnostics_retained": False}), flush=True)
        raise


def run(binary, output=None):
    assert os.environ.get('DISPLAY') and os.environ.get('XAUTHORITY'),'Run under private authenticated Xvfb'
    state = {}
    with tempfile.TemporaryDirectory(prefix='aether-safe-mode-native-') as temporary,contextlib.ExitStack() as cleanup,retain_failure(output, state):
        root=Path(temporary)
        state['driver_log'] = root / 'webdriver.log'
        env=os.environ|{'TAURI_WEBVIEW_AUTOMATION':'true','GDK_BACKEND':'x11','LIBGL_ALWAYS_SOFTWARE':'1',
                        'AETHER_STARTUP':'welcome','AETHER_AGENT_WORKSPACE':'0'}
        for name,leaf in [('HOME','home'),('XDG_CONFIG_HOME','config'),('XDG_CACHE_HOME','cache'),('XDG_DATA_HOME','data'),('XDG_STATE_HOME','state'),('XDG_RUNTIME_DIR','runtime')]:
            path=root/leaf
            path.mkdir(mode=0o700)
            env[name]=str(path)
        config=root/'config/aether/keybindings.toml'
        config.parent.mkdir(mode=0o700)
        config.write_text('broken = [')
        hosts = config.parent / 'remote-hosts.toml'
        hosts.write_text('[[remote_hosts]]\nhost = "safe-mode.invalid"\n')
        original_hosts = hosts.read_bytes()
        appearance=config.parent/'appearance.json'
        appearance.write_text(json.dumps({'theme':'aether-default','preferences':{'font_family':'serif',
            'font_size':30,'local_shell':'/bin/false','scrollback_rows':0}}))
        appearance.chmod(0o600)
        original_appearance=appearance.read_bytes()
        workbench=config.parent/'workbench.json'
        workbench.write_text(json.dumps({'vim_workbench':True,'organism':{'enabled':True,'motion':'full','care':True}}))
        workbench.chmod(0o600)
        original_workbench=workbench.read_bytes()
        forbidden=root/'startup-must-not-run'
        rc=root/'home/untrusted-startup'
        rc.write_text('touch '+shlex.quote(str(forbidden))+'\n')
        env.update(ENV=str(rc),BASH_ENV=str(rc),ZDOTDIR=str(rc.parent),AETHER_CONFIG=str(config),
                   EVA_COMPANION_MODE="shared",EVA_COMPANION_SOCKET=str(root/'isolated-eva.sock'))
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
        state["phase"] = "normal-startup"
        launch([])
        wait(lambda:driver.execute("return !document.querySelector('#eva-open').hidden"),'explicit Shared Eva launcher')
        driver.execute("localStorage.setItem('safe-original-sentinel','original');localStorage.setItem('aether.local-shell-layout',JSON.stringify({version:1,count:2,active:0}));")
        driver.close()
        state['phase'] = 'safe-startup'
        launch(['--safe-mode','-d',str(project)])
        cleanup.callback(driver.close)
        wait(lambda:driver.execute("return !document.querySelector('#input').disabled"),'safe-mode plain shell')
        assert driver.execute("return document.querySelector('#agent-enabled').disabled && document.querySelector('#workspace-library').hidden")
        assert driver.execute("""
            return ['settings-hosts','ssh-hosts-open','files-hosts-open','shell-agent-open']
                .every(id=>document.getElementById(id).disabled)
        """)
        assert driver.execute("""
            return __TAURI__.core.invoke('remote_hosts', {action:{operation:'list'}})
                .then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert driver.execute("""
            return document.querySelector('#settings-ai').disabled &&
                __TAURI__.core.invoke('edit_ai_settings')
                    .then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert driver.execute("""
            return __TAURI__.core.invoke('shell_agent', {
                owner:{session:'a'.repeat(32),epoch:1,generation:1},action:{kind:'open'}
            }).then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert driver.execute("""
            return __TAURI__.core.invoke('review_local_rerun', {
                owner:{session:'a'.repeat(32),epoch:1,generation:1},
                selection:{sequence:'1',revision:'a'.repeat(64)}
            }).then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert driver.execute("""
            return __TAURI__.core.invoke('configure_command_corrections', {enabled:true,share:true})
                .then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert driver.execute("""
            return __TAURI__.core.invoke('review_command_correction', {
                owner:{session:'a'.repeat(32),epoch:1,generation:1},
                id:'87dea754-7433-48a5-9c44-bcaf5137a207',draft:'echo safe'
            }).then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert hosts.read_bytes() == original_hosts
        assert driver.execute("return localStorage.getItem('safe-original-sentinel')") is None
        assert driver.execute("return document.querySelector('#restore-local-layout').hidden")
        settings=driver.execute("return __TAURI__.core.invoke('read_shortcut_settings')")
        assert not settings['diagnostics'] and settings['path']!=str(config),settings
        defaults=driver.execute("return __TAURI__.core.invoke('read_appearance')")
        assert defaults['organism_available'] is False
        assert defaults['eva_startup']=='safe_mode'
        assert driver.execute("""
            return __TAURI__.core.invoke('eva_work_card',{action:{operation:'snapshot'}})
                .then(view=>!view.available && document.querySelector('#eva-open').hidden)
        """)
        assert defaults['editable_colors']==[]
        assert driver.execute("""
            return __TAURI__.core.invoke('create_terminal_theme', {
                draft:{name:'Forbidden',base:'light',colors:Array(19).fill('#336699')}
            }).then(()=>false, error=>String(error).includes('disabled in safe mode'))
        """)
        assert defaults['preferences']=={'font_family':'monospace','font_size':18,
            'local_shell':None,'scrollback_rows':1024,'vim_workbench':False,'shared_eva':False,
            'organism':{'enabled':False,'expanded':True,'motion':'automatic','care':False}},defaults['preferences']
        assert appearance.read_bytes()==original_appearance and workbench.read_bytes()==original_workbench
        receipt=root/'safe-environment.json'
        code="import os,json;open("+repr(str(receipt))+",'w').write(json.dumps({'cwd':os.getcwd(),'env':{k:os.environ.get(k) for k in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','ENV','BASH_ENV','ZDOTDIR','AETHER_CONFIG']}}))"
        driver.type('#input','/usr/bin/python3 -c '+shlex.quote(code))
        driver.type('#send','\ue007')
        wait(lambda:receipt.exists() and receipt.stat().st_size>0,'actual safe PTY environment')
        report=json.loads(receipt.read_text())
        safe_root=Path(report['env']['HOME']).parent
        state['safe_root'] = safe_root
        assert safe_root.name.startswith('aether-safe-') and report['cwd']==str(project),report
        for name in ['HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME']:
            assert Path(report['env'][name]).parent==safe_root,report
        assert report['env']['ENV'] in [None,'/dev/null'],report
        assert all(report['env'][name] is None for name in ['BASH_ENV','ZDOTDIR','AETHER_CONFIG']),report
        assert config.read_text()=='broken = [' and not forbidden.exists()
        state['phase'] = 'terminal-close'
        driver.close_terminal(keyboard=True)
        window=subprocess.check_output(['xdotool','search','--onlyvisible','--name','^Aether · Safe mode$'],env=env,text=True).split()
        assert len(window)==1
        application_pid = int(subprocess.check_output(
            ['xdotool', 'getwindowpid', window[0]], env=env, text=True).strip())
        state['application_identity'] = (application_pid, native['birth'](application_pid))
        assert state['application_identity'][1] is not None
        native['request_window_close'](window[0], env)
        state['phase'] = 'private-state-cleanup'
        wait(lambda:not safe_root.exists(),'private safe-mode state cleanup')
        with contextlib.suppress(Exception):
            driver.close()
        state['phase'] = 'normal-reopen'
        launch([])
        assert driver.execute("return localStorage.getItem('safe-original-sentinel')")=='original'
        assert config.read_text()=='broken = [' and not forbidden.exists()
        print(json.dumps({'case':'PRODUCT.CLI.SAFE.MODE.NATIVE.001','result':'passed','checks':[
            'fresh plain PTY','original cwd retained','native config defaults','saved hosts disabled',
            'Shell Agent disabled','command replay and corrections disabled','local and launcher-enabled Shared Eva disabled',
            'interactive Vim off','AI preferences disabled','theme editor disabled','WebKit localStorage isolated','user startup env scrubbed','real config unchanged',
            'private state removed on exit','normal storage preserved']}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path)
    parser.add_argument('--output', type=Path, help='failure-only lifecycle metadata directory')
    args = parser.parse_args()
    run(args.binary.resolve(strict=True), args.output)
