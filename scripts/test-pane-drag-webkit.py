#!/usr/bin/env python3
"""Native pointer drag split and pane-to-tab promotion oracle."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import runpy
import shlex
import socket
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
F = runpy.run_path(str(HERE / "test-two-local-webkit.py"))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def run(args):
    binary = args.binary.absolute()
    require(binary.is_file() and not binary.is_symlink() and os.access(binary, os.X_OK), "regular executable required")
    require(digest(binary) == args.sha256, "unexpected native executable")
    before_sources = {name: digest(HERE.parent / name) for name in
                      ["web/app.js", "web/local-layout.js", "scripts/test-two-local-webkit.py", "scripts/test-pane-drag-webkit.py"]}
    output = args.output.absolute()
    output.mkdir(parents=True, exist_ok=False)
    last_state = None
    with tempfile.TemporaryDirectory(prefix="aether-layout-", ignore_cleanup_errors=True) as temporary, contextlib.ExitStack() as cleanup:
        owned = Path(temporary)
        env = {key: os.environ[key] for key in ["PATH", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"] if key in os.environ}
        env.update(GDK_BACKEND=args.backend, LC_ALL="C.UTF-8", LIBGL_ALWAYS_SOFTWARE="1", AETHER_AGENT_WORKSPACE="0", AETHER_STARTUP="welcome", TAURI_WEBVIEW_AUTOMATION="true")
        for key in ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]:
            folder = owned / key
            folder.mkdir(mode=0o700)
            env[key] = str(folder)

        def spawn(command, name, environment=env):
            log = cleanup.enter_context((output / name).open("wb"))
            process = subprocess.Popen(command, cwd=owned, env=environment, stdin=subprocess.DEVNULL,
                                       stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(F["stop_driver"], process)
            return process

        if args.backend == "wayland":
            env.pop("DISPLAY", None)
            env.pop("XAUTHORITY", None)
            config = owned / "sway.conf"
            config.write_text("xwayland disable\noutput * resolution 1440x1100\nseat seat0 fallback true\n")
            compositor = spawn(["sway", "--unsupported-gpu", "-c", str(config)], "sway.log",
                               dict(env, WLR_BACKENDS="headless", WLR_RENDERER="pixman", WLR_LIBINPUT_NO_DEVICES="1"))

            def display():
                require(compositor.poll() is None, "private compositor exited")
                return next((p.name for p in Path(env["XDG_RUNTIME_DIR"]).glob("wayland-*") if p.is_socket()), None)

            env["WAYLAND_DISPLAY"] = F["wait_for"](display, "private Wayland display did not listen")
            spawn(["wtype", "-s", "600000", "-k", "F24"], "seat.log")
        else:
            require(env.get("DISPLAY") and env.get("XAUTHORITY"), "run with authenticated private Xvfb")
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        web = spawn(["WebKitWebDriver", "--host=127.0.0.1", f"--port={port}"], "webdriver.log")
        driver = F["Driver"](port)

        def ready():
            require(web.poll() is None, "WebKitWebDriver exited")
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        F["wait_for"](ready, "WebDriver did not listen")
        driver.open(binary)
        cleanup.callback(driver.close)

        def state():
            nonlocal last_state
            last_state = driver.execute(F["READ"])
            return last_state

        def wait(predicate, label):
            return F["wait_for"](predicate, label, timeout=20)

        def snapshot():
            driver.click("#copy-visible")
            return state()["dump"]

        identities=[]

        def identity(label):
            pidfile=owned/(label+".pid")
            driver.type("#input","printf '%s' \"$$\" > "+shlex.quote(str(pidfile))+"; printf '\\nDRAG_"+label+"\\n'")
            driver.click("#send")
            wait(lambda: pidfile.is_file() and pidfile.read_text().strip(),"shell identity not written")
            pid,birth=F["shell_identity"](pidfile)
            identities.append({"pid":pid,"birth":birth,"tty":str(Path(f"/proc/{pid}/fd/0").readlink())})
            wait(lambda: state()["writable"] and not state()["draft"],"shell input not settled")

        def layout():
            return driver.execute("""const p=document.querySelector('#terminal-panes');
            return {nested:p.dataset.nested==='true',visible:Array.from(p.querySelectorAll(':scope > section:not([hidden])'),s=>s.id),
              tree:JSON.parse(localStorage.getItem('aether.local-shell-layout.v5')||'null')?.layout?.tree||null};""")

        def split_tree(arrangement, first, second):
            # The DOM renders before the observer sync finishes and commits
            # the layout. Take the baseline from the same settled snapshot.
            current = layout()
            tree = current["tree"]
            return (current["nested"] and len(current["visible"]) == 2 and tree
                    and tree.get("arrangement") == arrangement
                    and tree["first"].get("epoch") == first
                    and tree["second"].get("epoch") == second and tree)

        def drag(source,target,edge):
            driver.execute("document.body.scrollTop=0;document.documentElement.scrollTop=0;window.scrollTo(0,0);")
            # A saved split can precede the passive observer's first frame.
            # Sample both endpoints together and check the actual hit target.
            def endpoints():
                return driver.execute("const [src,dst]="+json.dumps([source,target])+""".map(s=>document.querySelector(s));
                    if(!src || !dst || src.disabled || !src.dataset.paneDragSource)return null;
                    if(src.matches('.focus-preview-pane') &&
                       !src.closest('section')?.querySelector('canvas')?.dataset.geometry)return null;
                    const rect=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height}};
                    const a=rect(src),b=rect(dst);
                    const hit=document.elementFromPoint(Math.round(a.x+a.width/2),Math.round(a.y+a.height/2));
                    if(!src.contains(hit)||!a.width||!a.height||!b.width||!b.height)return null;
                    return {source:a,target:b,viewport:{width:innerWidth,height:innerHeight}};
                """)
            geometry=wait(endpoints,"drag source not ready: "+source)
            start,end,viewport=geometry["source"],geometry["target"],geometry["viewport"]
            (output/"last-gesture.json").write_text(json.dumps({**geometry,"from":source,"to":target,"edge":edge},indent=2)+"\n")
            x=start["x"]+start["width"]/2;y=start["y"]+start["height"]/2
            tx=end["x"]+end["width"]*(.04 if edge=='left' else .96 if edge=='right' else .5)
            ty=end["y"]+end["height"]*(.04 if edge=='top' else .96 if edge=='bottom' else .5)
            if edge in ['left','right']:
                ty=max(end["y"]+8,min(ty,viewport["height"]-12))
            # Let WebKit establish pointer capture while still inside the
            # source. A single coalesced move can otherwise leave the heading
            # before the application sees the drag threshold being crossed.
            lead=round(x)+(10 if tx>=x else -10)
            actions=[{"type":"pointerMove","origin":"viewport","duration":0,"x":round(x),"y":round(y)},
                     {"type":"pause","duration":50},
                     {"type":"pointerDown","button":0},{"type":"pause","duration":50},
                     {"type":"pointerMove","origin":"viewport","duration":80,"x":lead,"y":round(y)},
                     {"type":"pointerMove","origin":"viewport","duration":300,"x":round(tx),"y":round(ty)},
                     {"type":"pause","duration":100},{"type":"pointerUp","button":0}]
            driver.command("POST","/actions",{"actions":[{"type":"pointer","id":"pane-drag","parameters":{"pointerType":"mouse"},"actions":actions}]})

        try:
            wait(lambda:F["opened_page"](driver),"native page not loaded")
            driver.command("POST","/window/rect",{"width":1380,"height":1000})
            driver.click("#open");wait(lambda:state()["writable"],"first shell unavailable")
            first=state()["current_tab"];identity("FIRST")
            driver.type("#input","UNSENT_FIRST_DRAFT")
            driver.click("#new-local-tab");wait(lambda:state()["writable"] and len(state()["tabs"])==2,"second shell unavailable")
            second=state()["current_tab"];identity("SECOND")
            driver.type("#input","UNSENT_SECOND_DRAFT")
            driver.click("#local-tabs > summary")
            first_tab=f'#local-tab-list button[data-epoch="{first}"]'
            drag(first_tab,"#active-pane","left")
            initial=wait(lambda:split_tree("columns",1,2),"tab edge drag did not split")
            require(state()["current_tab"]==second and state()["draft"]=="UNSENT_SECOND_DRAFT","drag changed the active PTY or draft")
            drag(first_tab,"#active-pane","center")
            require(layout()["tree"]==initial,"center drop mutated topology")
            drag(first_tab,"#app-header","center")
            require(layout()["tree"]==initial,"drop away from pane edges mutated topology")
            drag(first_tab,"#active-pane","top")
            wait(lambda:split_tree("rows",1,2),"top edge did not relocate retained pane")
            drag(first_tab,"#active-pane","bottom")
            wait(lambda:split_tree("rows",2,1),"bottom edge did not relocate retained pane")
            F["click_tab"](driver,first)
            wait(lambda:state()["current_tab"]==first and state()["writable"],"retained shell not selectable")
            require(state()["draft"]=="UNSENT_FIRST_DRAFT","edge drag lost parked draft")
            drag("#active-pane-heading","#local-tab-list","center")
            wait(lambda:not layout()["nested"] and state()["current_tab"]==second and state()["writable"],"active heading did not promote to tab")
            require(state()["draft"]=="UNSENT_SECOND_DRAFT" and state()["tabs"]==[first,second],"promotion changed roster or sibling draft")
            drag(first_tab,"#active-pane","right")
            wait(lambda:split_tree("columns",2,1),"parked tab could not rejoin split")
            drag("#focus-preview-pane-1","#local-tab-list","center")
            wait(lambda:not layout()["nested"] and state()["current_tab"]==second,"passive heading promotion changed writer")
            require(all(F["birth"](item["pid"])==item["birth"] for item in identities),"drag restarted a retained PTY")
            require(len({item["tty"] for item in identities})==2,"fixture lacks independent PTYs")
            for number,item in [(second,identities[1]),(first,identities[0])]:
                if state()["current_tab"]!=number:F["click_tab"](driver,number)
                wait(lambda:state()["current_tab"]==number and state()["writable"],"retained shell unavailable for close")
                driver.clear("#input");driver.close_terminal()
                wait(lambda:F["birth"](item["pid"])!=item["birth"],"closed dragged child not reaped")
            result={"case_id":"PRODUCT.PANE_DRAG.NATIVE.001","result":"passed","backend":args.backend,
                    "binary_sha256":args.sha256,"trusted_pointer_four_edge_split":True,"center_and_drop_away_cancelled":True,
                    "active_and_passive_heading_promotion":True,"pty_identity_and_both_drafts_preserved":True,
                    "all_owned_children_reaped":True,"identities":identities}
        except BaseException:
            with contextlib.suppress(Exception):state()
            with contextlib.suppress(Exception):(output/"failure-layout.json").write_text(json.dumps(layout(),indent=2)+"\n")
            (output/"failure-state.json").write_text(json.dumps(last_state,indent=2)+"\n")
            raise
    require(digest(binary) == args.sha256, "native executable changed")
    require(all(digest(HERE.parent / name) == value for name, value in before_sources.items()), "source changed during native test")
    (output/"result.json").write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result),flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
