#!/usr/bin/env python3
"""Native eight-pane nested terminal split, persistence and close oracle."""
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
                      ["web/app.js", "web/local-layout.js", "web/pane-map.js", "web/pane-geometry.js",
                       "scripts/test-two-local-webkit.py", "scripts/test-nested-panes-webkit.py"]}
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

        identities = []
        epochs = []

        def identity(index):
            pidfile = owned / f"pane-{index}.pid"
            driver.type("#input", "printf '%s' \"$$\" > " + shlex.quote(str(pidfile)) + "; printf '\\nNESTED_" + str(index) + "\\n'")
            driver.click("#send")
            wait(lambda: pidfile.is_file() and pidfile.read_text().strip(), "pane identity not written")
            pid, birth = F["shell_identity"](pidfile)
            tty = str(Path(f"/proc/{pid}/fd/0").readlink())
            require(birth and tty.startswith("/dev/pts/"), "pane lacks a live PTY")
            identities.append({"pid": pid, "birth": birth, "tty": tty})
            wait(lambda: state()["writable"] and not state()["draft"], "pane input not settled")

        def nested():
            return driver.execute("""const root=document.querySelector('#terminal-panes');
            const panes=Array.from(root.querySelectorAll(':scope > section:not([hidden])'));
            return {enabled:root.dataset.nested==='true',
              leaves:panes.map(p=>{const r=p.getBoundingClientRect();return {id:p.id,x:r.x,y:r.y,width:r.width,height:r.height,
                painted:p.id==='active-pane'||!!p.querySelector('canvas').dataset.geometry};}),
              saved:JSON.parse(localStorage.getItem('aether.local-shell-layout.v5')||'null')?.layout};""")

        def arrange(preset):
            selector = "#pane-layout-" + preset
            driver.element_path(selector)
            wait(lambda: driver.execute("return document.querySelector(arguments[0]).matches(':enabled')", [selector]),
                 f"{preset} layout unavailable")
            driver.click(selector)
            wait(lambda: driver.execute("return !document.querySelector('#pane-menu').open && !document.querySelector('#split-local').disabled"),
                 f"{preset} layout did not finish")
            def painted_layout():
                view = nested()
                leaves = view["leaves"]
                if view["enabled"] and len(leaves) == 8 and all(p["painted"] for p in leaves):
                    return view

            view = wait(painted_layout, f"{preset} observers did not paint")
            current = state()
            require(current["writable"] and current["current_tab"] == epochs[-1] and
                    current["draft"] == "UNSENT_NESTED_DRAFT", f"{preset} changed the active input")
            require(all(F["birth"](item["pid"]) == item["birth"] for item in identities),
                    f"{preset} restarted a PTY")
            return view

        def pane_map(expected, shortcut=False):
            if not shortcut:
                driver.click("#pane-map-open")
            elif args.backend == "wayland":
                subprocess.run(["wtype", "-s", "100", "-M", "ctrl", "-M", "alt", "-k", "m",
                                "-m", "alt", "-m", "ctrl"], env=env, check=True, timeout=5)
            else:
                driver.keys("\ue009", "\ue00a", "m")
            wait(lambda: driver.execute("return document.querySelector('#pane-map').open"), "pane map did not open")
            info = driver.execute("""
                const rows = Array.from(document.querySelectorAll('#pane-map-grid button'));
                const index = rows.findIndex(row => row.matches('[aria-current=true]'));
                const active = document.getElementById('active-pane').getBoundingClientRect();
                const badge = rows[index]?.getBoundingClientRect();
                return {count:rows.length, current:index+1, aligned:!!badge &&
                    ['top','left','height','width'].every(key => Math.abs(badge[key]-active[key]) < 1)};
            """)
            require(info == {"count": 8, "current": expected, "aligned": True}, f"incorrect pane map {info}")

        def pick(number, swap=False):
            if swap:
                driver.click("#pane-map-swap")
                driver.click(f"#pane-map-grid button:nth-child({number})")
            elif args.backend == "wayland":
                subprocess.run(["wtype", "-s", "100", "-k", str(number)], env=env, check=True, timeout=5)
            else:
                driver.keys(str(number))
            wait(lambda: driver.execute("return !document.querySelector('#pane-map').open && !document.querySelector('#split-local').disabled"),
                 "pane choice did not settle")

        try:
            wait(lambda: F["opened_page"](driver), "native page not loaded")
            driver.command("POST", "/window/rect", {"width": 1380, "height": 1000})
            driver.click("#open")
            wait(lambda: state()["writable"], "first shell not writable")
            epochs.append(state()["current_tab"])
            identity(1)
            plan=[(0,"columns"),(0,"rows"),(1,"rows"),(0,"columns"),(2,"columns"),(1,"columns"),(3,"columns")]
            for index,(target,arrangement) in enumerate(plan,2):
                F["click_tab"](driver,epochs[target],three_pane=True,phase=f"nested-split-{index}-target")
                wait(lambda: state()["current_tab"]==epochs[target] and state()["writable"], "split target not active")
                trigger="keyboard" if index==3 else "button"
                split_step={
                    "expected_panes":index,"target":epochs[target],
                    "arrangement":arrangement,"trigger":trigger,
                }
                (output/"last-split.json").write_text(json.dumps(split_step,indent=2)+"\n")
                if index == 3 and args.backend == "wayland":
                    # Use the compositor's keyboard for the modifier chord.
                    subprocess.run(["wtype", "-s", "100", "-M", "ctrl", "-M", "shift", "-k", "d",
                                    "-m", "shift", "-m", "ctrl"], env=env, check=True, timeout=5)
                elif index==3:
                    chord=["\ue009","\ue008","D"]
                    actions=[{"type":"keyDown","value":key} for key in chord]
                    actions.extend({"type":"keyUp","value":key} for key in reversed(chord))
                    driver.command("POST","/actions",{"actions":[{"type":"key","id":"nested-split","actions":actions}]})
                else:
                    selector="#split-focused-"+arrangement
                    # Reveal the toolbar before WebDriver scrolls a control
                    # to the viewport edge underneath the sticky app header.
                    driver.execute("document.body.scrollTop = 0;")
                    driver.element_path(selector)
                    wait(lambda: driver.execute("return !document.querySelector(arguments[0]).disabled;", [selector]),
                         f"split button not enabled for pane {index}")
                    split_step["button_enabled"]=True
                    driver.click_hit_receipt(selector, f"nested-split-{index}-before")
                    driver.execute("""const button=document.querySelector(arguments[0]);
                    window.nestedSplitActivation=null;
                    button.addEventListener('click',event=>{
                        window.nestedSplitActivation={trusted:event.isTrusted,control:button.id};
                    },{once:true});""", [selector])
                    driver.click(selector,trace_hit=True)
                    split_step["activation"]=driver.execute("return window.nestedSplitActivation;")
                    (output/"last-split.json").write_text(json.dumps(split_step,indent=2)+"\n")
                    require(split_step["activation"]=={"trusted":True,"control":selector[1:]},
                            f"split button did not receive a trusted activation for pane {index}")
                wait(lambda: len(state()["tabs"])==index and state()["writable"], f"{trigger} split did not create pane {index}")
                epochs.append(state()["current_tab"])
                identity(index)
                wait(lambda: nested()["enabled"] and len(nested()["leaves"])==index and all(leaf["painted"] for leaf in nested()["leaves"]), "not all nested panes painted")
            require(len({item["pid"] for item in identities})==8 and len({item["tty"] for item in identities})==8, "nested panes reused PTYs")
            geometry=nested()
            for index,left in enumerate(geometry["leaves"]):
                require(left["width"]>30 and left["height"]>30, "nested pane is not usable")
                for right in geometry["leaves"][index+1:]:
                    overlap_x=min(left["x"]+left["width"],right["x"]+right["width"])-max(left["x"],right["x"])
                    overlap_y=min(left["y"]+left["height"],right["y"]+right["height"])-max(left["y"],right["y"])
                    require(overlap_x<1 or overlap_y<1, "nested rectangles overlap")
            require(geometry["saved"] and geometry["saved"].get("tree"), "nested layout not persisted")
            driver.type("#input", "UNSENT_NESTED_DRAFT")
            driver.click("#maximize-active-pane")
            driver.click("#maximize-active-pane")
            require(state()["draft"]=="UNSENT_NESTED_DRAFT", "zoom lost draft")
            for preset, axis, extent in [("main_left", "x", "width"), ("main_top", "y", "height")]:
                panes = arrange(preset)["leaves"]
                active = next(p for p in panes if p["id"] == "active-pane")
                origin = min(p[axis] for p in panes)
                size = max(p[axis] + p[extent] for p in panes) - origin
                require(active[axis] == origin and abs(active[extent] / size - .6) < .01,
                        f"{preset} did not give the active pane 60%")
                require(arrange("previous")["saved"]["tree"] == geometry["saved"]["tree"],
                        f"Previous did not restore the original splits after {preset}")
            for preset, axis, extent in [("columns", "x", "width"), ("rows", "y", "height")]:
                panes = arrange(preset)["leaves"]
                sizes = [p[extent] for p in panes]
                require(len({p[axis] for p in panes}) == 8 and max(sizes) - min(sizes) < 2,
                        f"{preset} did not divide the workspace evenly")
            geometry = arrange("grid")
            grid = geometry["leaves"]
            rows = sorted({p["y"] for p in grid})
            require([len({p["x"] for p in grid if p["y"] == y}) for y in rows] == [3, 3, 2],
                    "eight-pane grid did not form three balanced rows")
            pane_map(8)
            pick(1, swap=True)
            require(state()["current_tab"] == epochs[-1] and state()["draft"] == "UNSENT_NESTED_DRAFT",
                    "pane swap changed the writer or draft")
            pane_map(1, shortcut=True)
            pick(8, swap=True)
            require(nested()["saved"]["tree"] == geometry["saved"]["tree"], "second swap changed the grid")
            pane_map(8)
            pick(1)
            wait(lambda: state()["current_tab"] == epochs[0] and state()["writable"], "wrong pane selected")
            pane_map(1)
            pick(8)
            wait(lambda: state()["current_tab"] == epochs[-1] and state()["writable"], "could not return to original pane")
            require(state()["draft"] == "UNSENT_NESTED_DRAFT", "number selection lost the draft")
            driver.clear("#input")
            driver.click("#split-focused-rows")
            wait(lambda: "Eight panes" in state()["status"], "eight-pane limit not explained")
            require(all(F["birth"](item["pid"])==item["birth"] for item in identities), "split or zoom restarted a PTY")
            before_restore=list(identities)
            driver.close()
            for item in before_restore:
                wait(lambda: F["birth"](item["pid"])!=item["birth"], "restart left an old PTY alive")
            driver.open(binary)
            wait(lambda: F["opened_page"](driver) and state()["restore_layout"], "saved nested restore action missing")
            require(not state()["tabs"] and not state()["writable"], "restart launched shells without restore action")
            driver.click("#restore-local-layout")
            wait(lambda: len(state()["tabs"])==8 and state()["writable"] and "Opened 8 fresh shells" in state()["status"], "eight-pane restore not completed")
            wait(lambda: nested()["enabled"] and len(nested()["leaves"])==8 and all(leaf["painted"] for leaf in nested()["leaves"]), "restored observers did not paint")
            require(nested()["saved"]["tree"]==geometry["saved"]["tree"], "restore changed nested topology")
            epochs=state()["tabs"]
            identities=[]
            for index,number in enumerate(epochs,1):
                F["click_tab"](driver,number,three_pane=True,phase=f"nested-restored-{index}")
                wait(lambda: state()["current_tab"]==number and state()["writable"], "restored pane unavailable")
                identity(index+8)
            require(not {item["pid"] for item in before_restore}&{item["pid"] for item in identities}, "restore reused an old child")
            for number,item in reversed(list(zip(epochs,identities))):
                if state()["current_tab"]!=number:
                    F["click_tab"](driver,number,three_pane=True,phase=f"nested-close-{number}")
                    wait(lambda: state()["current_tab"]==number and state()["writable"], "pane could not activate for close")
                driver.close_terminal()
                wait(lambda: F["birth"](item["pid"])!=item["birth"], "closed nested child not reaped")
                remaining=sum(F["birth"](other["pid"])==other["birth"] for other in identities)
                if remaining>=2:
                    wait(lambda: len(nested()["leaves"])==remaining, "close did not collapse one split")
            result={"case_id":"PRODUCT.NESTED_PANES.NATIVE.001","result":"passed","backend":args.backend,
                    "binary_sha256":args.sha256,"eight_distinct_live_ptys":True,"all_observers_painted":True,
                    "normal_ui_recursive_splits":True,"explicit_restart_restores_eight_fresh_ptys":True,"zoom_preserves_draft":True,"nested_layout_saved":True,
                    "layout_presets_preserve_draft_and_ptys":True,"previous_restores_original_tree":True,"grid_restored_after_restart":True,
                    "map_matches_visible_panes":True,"targeted_swap_preserves_writer":True,"number_selection_restores_draft":True,
                    "immediate_split_close_and_all_children_reaped":True,"before_restore":before_restore,"identities":identities,"geometry":geometry}
            (output/"result.json").write_text(json.dumps(result,indent=2)+"\n")
            print(json.dumps(result),flush=True)
        except BaseException:
            with contextlib.suppress(Exception):
                (output/"failure-nested.json").write_text(json.dumps(nested(),indent=2)+"\n")
            (output/"failure-state.json").write_text(json.dumps(last_state,indent=2)+"\n")
            raise
    require(digest(binary) == args.sha256, "native executable changed")
    require(all(digest(HERE.parent / name) == value for name, value in before_sources.items()), "source changed during native test")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--backend", choices=["x11", "wayland"], default="x11")
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
