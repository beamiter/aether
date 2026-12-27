#!/usr/bin/env python3
"""Exercise a checkout collision, live tab navigation and read-only Git review in private Xvfb."""
import argparse
import contextlib
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import tempfile
import time

native = runpy.run_path(str(Path(__file__).with_name("test-two-local-webkit.py")))
wait = native["wait_for"]


def run(binary, output):
    with tempfile.TemporaryDirectory(prefix="aether-git-", ignore_cleanup_errors=True) as temp, contextlib.ExitStack() as stack:
        root = Path(temp)
        env = {key: os.environ[key] for key in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "PATH") if key in os.environ}
        env.update(LC_ALL="C.UTF-8", GDK_BACKEND="x11", LIBGL_ALWAYS_SOFTWARE="1",
                   TAURI_WEBVIEW_AUTOMATION="true", AETHER_STARTUP="block", AETHER_AGENT_WORKSPACE="0")
        for key in ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]:
            folder = root / key
            folder.mkdir(mode=0o700)
            env[key] = str(folder)
        home = Path(env["HOME"])
        repo = home / "projects" / "example"
        repo.mkdir(parents=True)
        (home / ".sudo_as_admin_successful").touch()

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=repo, env=env)

        git("init", "-q", "-b", "main")
        (repo / "tracked.txt").write_text("original\n")
        git("add", ".")
        commit = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"]
        git(*commit)
        source = repo / "tools" / "benchmark_velocity.py"
        source.parent.mkdir()
        source.write_text("def evaluate(samples):\n    speed = sum(samples)\n    return speed\n")
        git("add", ".")
        git(*commit)
        git("checkout", "-qb", "research/velocity80", "HEAD~1")
        source.parent.mkdir(exist_ok=True)
        source.write_text("def evaluate(samples):\n    if not samples:\n        return 0\n    speed = sum(samples) / len(samples)\n    return speed\n")
        index = repo / ".git" / "index"
        original_index, original_file = index.read_bytes(), source.read_bytes()
        with socket.socket() as slot:
            slot.bind(("127.0.0.1", 0))
            port = slot.getsockname()[1]
        server = subprocess.Popen(["WebKitWebDriver", "--host=127.0.0.1", f"--port={port}"],
                                  start_new_session=True, cwd=repo, env=env)
        stack.callback(native["stop_driver"], server)
        driver = native["Driver"](port)

        def ready():
            try:
                return driver.request("GET", "/status", timeout=1).get("ready")
            except OSError:
                return False

        wait(ready, "WebDriver start")
        driver.open(binary, automatic=True)
        stack.callback(driver.close)
        click = driver.click

        def check(condition):
            return wait(lambda: driver.execute("return " + condition), condition)

        def resize(width, height):
            driver.command("POST", "/window/rect", {"width": width, "height": height})
            time.sleep(0.35)

        def stable_center(selector):
            # A fresh prompt or a resize can move the toolbar after the
            # new tab has already accepted input. Wait for two consistent
            # hit tests before sending a single click.
            previous = None

            def ready():
                nonlocal previous
                point = driver.execute("""
                    const button = document.querySelector(arguments[0]);
                    if (!button || button.disabled) return null;
                    const rect = button.getBoundingClientRect();
                    const x = Math.floor(rect.x + rect.width/2), y = Math.floor(rect.y + rect.height/2);
                    return button.contains(document.elementFromPoint(x,y)) ? [x,y] : null;
                """, [selector])
                stable = point == previous
                previous = point
                return point if stable else None

            return wait(ready, f"stable click target {selector}")

        def window():
            return subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "^Aether$"], text=True).splitlines()[-1]

        def shot(name):
            if output:
                output.mkdir(parents=True, exist_ok=True)
                # The DOM may have advanced several actions beyond the last
                # presented frame on a busy software compositor.
                driver.command("POST", "/execute/async", {
                    "script": "const done=arguments[0]; requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))",
                    "args": [],
                })
                time.sleep(0.35)
                subprocess.run(["import", "-window", window(), str(output / (name + ".png"))], check=True)

        resize(1580, 920)
        check("!document.querySelector('.terminal-tabs-bar, #tabs-enabled') && document.querySelector('#terminal-sidebar #workspace-group-tabs')")
        click("#terminal-shell-mode")
        driver.type("#ime-input", "cd ~/projects/example\ue007")
        check("document.querySelector('#git-changes-open span').textContent==='research/velocity80'")
        check("document.querySelector('#workspace-group-tab-list button').textContent === 'jsh: ~/projects/example'")
        driver.type("#ime-input", "git diff\ue007")
        check("!document.querySelector('#git-empty-hint').hidden")
        shot("hint")
        click("#git-empty-hint")
        check("!document.querySelector('#git-baseline').hidden")
        check("document.querySelector('#git-filename').textContent==='tools/benchmark_velocity.py'")
        check("document.querySelectorAll('#git-patch .add').length===5")
        check("document.querySelector('#git-context-control').hidden")
        shot("new-file")
        click("#git-baseline")
        check("document.querySelectorAll('#git-patch .add').length===3 && document.querySelectorAll('#git-patch .remove').length===1")
        check("!document.querySelector('#git-context-control').hidden && document.querySelector('#git-context').value==='3'")
        click('#git-context option[value="0"]')
        check("document.querySelector('#git-baseline').getAttribute('aria-pressed')==='true' && "
              "document.querySelectorAll('#git-patch .add').length===3 && !document.querySelector('#git-patch .context')")
        click('#git-context option[value="3"]')
        check("document.querySelectorAll('#git-patch .context').length===2")
        shot("comparison")
        # Two new guard lines precede the modified expression. Match the
        # expression, then switch layouts without losing the search cursor.
        click("#git-find-toggle")
        driver.type("#git-find-query", "len(samples)")
        check("document.querySelector('#git-find-count').textContent==='1/1'")
        driver.keys("\ue036")  # F6
        check("document.querySelector('#git-split').getAttribute('aria-pressed')==='true' && "
              "document.activeElement.id==='git-find-query' && document.querySelector('#git-find-count').textContent==='1/1'")
        check("""(()=> {
            const old = document.querySelector('#git-patch .remove').getBoundingClientRect();
            const next = document.querySelector('#git-patch .add[data-new="4"]').getBoundingClientRect();
            return old.right <= next.left + 1 && Math.abs(old.top - next.top) < 1 &&
              (!window.Highlight || !CSS.highlights || Array.from(CSS.highlights.get('aether-git-edit') || [])
                .some(range => range.toString() === ' / len(samples)'));
        })()""")
        shot("side-by-side")
        click("#git-find-close")
        click("#git-split")
        check("document.querySelector('#git-patch').dataset.split==='false' && "
              "document.querySelectorAll('#git-patch .context').length===2")
        click("#git-wrap")
        check("document.querySelector('#git-patch').dataset.wrap==='false'")
        click("#git-wrap")
        resize(680, 580)
        check("document.body.scrollWidth<=innerWidth")
        shot("compact")
        click("#git-dismiss")
        check("document.activeElement.id==='ime-input'")
        assert original_file == source.read_bytes() and original_index == index.read_bytes()
        click("#terminal-block-mode")
        check("!!document.querySelector('.command-block-git button')")
        click(".command-block-git button")
        check("document.querySelector('#git-changes').open && !document.querySelector('#git-baseline').hidden")
        click("#git-dismiss")
        click("#terminal-shell-mode")
        (repo / "tracked.txt").write_text("staged\n" + "line\n" * 24 + "previous\n")
        git("add", "tracked.txt")
        (repo / "tracked.txt").write_text("working copy\n" + "line\n" * 24 + "latest\n")
        resize(1580, 920)
        click("#git-changes-open")
        check("document.querySelectorAll('#git-files button').length===3")
        check("document.querySelector('#git-patch .add span')?.textContent==='+working copy'")
        click("#git-next")
        check("document.querySelector('#git-position').textContent==='2 / 2'")
        click("#git-previous")
        check("document.querySelector('#git-position').textContent==='1 / 2'")
        ctrl, enter = "\ue009", "\ue007"
        driver.keys(ctrl, "g")
        check("document.activeElement.id==='git-jump-query' && document.querySelectorAll('#git-jump-list [role=option]').length===2")
        driver.keys("\ue015")  # Down
        check("document.querySelector('#git-jump-count').textContent==='2 / 2'")
        check("""(() => {
            const d = document.querySelector('#git-jump'), box = d.getBoundingClientRect();
            return box.height < 420 && d.scrollWidth <= d.clientWidth &&
                d.contains(document.elementFromPoint(box.left + 12, box.top + 12));
        })()""")
        shot("jump")
        driver.keys(enter)
        check("document.activeElement.id==='git-patch' && document.querySelector('#git-position').textContent==='2 / 2'")
        for query, selector in [("-26", ".remove[data-old='26']"), ("26", ".add[data-new='26']"),
                                ("WORKING COPY", ".add[data-new='1']"), ("#2", ".hunk[data-current]")]:
            driver.keys(ctrl, "g")
            check("document.activeElement.id==='git-jump-query'")
            driver.type("#git-jump-query", query)
            driver.keys(enter)
            check(f"""!document.querySelector('#git-jump').open && !!document.querySelector("#git-patch {selector}[data-jump]")""")
        click("#git-jump-toggle")
        driver.type("#git-jump-query", "15")
        driver.keys(enter)
        check("document.querySelector('#git-jump').open && !document.querySelector('#git-jump-list [role=option]')")
        driver.keys("\ue00c")  # Escape
        check("document.querySelector('#git-changes').open && !!document.querySelector('#git-patch .hunk[data-jump]')")
        # Typing a missing address does not probe Git. Loading the
        # suggested radius is explicit and reuses the current status ID.
        driver.keys(ctrl, "g")
        driver.type("#git-jump-query", "15")
        check("!document.querySelector('#git-jump-expand').hidden && "
              "document.querySelector('#git-jump-expand').textContent.includes('±30') && "
              "document.querySelector('#git-context').value==='3'")
        shot("expand")
        click("#git-jump-expand")
        check("""document.querySelector('#git-context').value==='30' &&
            document.querySelectorAll('#git-patch .context').length===24 &&
            !!document.querySelector('#git-patch .context[data-jump][data-new="15"]') &&
            document.activeElement.id==='git-patch'""")
        shot("context")
        click('#git-context option[value="0"]')
        check("document.querySelectorAll('#git-patch .hunk').length===2 && !document.querySelector('#git-patch .context')")
        click("#git-find-toggle")
        driver.type("#git-find-query", "WORKING COPY")
        check("document.querySelector('#git-find-count').textContent==='1/1'")
        click('#git-context option[value="10"]')
        check("document.querySelectorAll('#git-patch .context').length===20 && "
              "document.querySelector('#git-find-count').textContent==='1/1'")
        click('#git-find-scope option[value="remove"]')
        check("document.querySelector('#git-find-count').textContent==='0/0'")
        click("#git-find-close")
        check("document.querySelector('#git-patch .add span')?.textContent==='+working copy'")
        driver.type("#git-filter", "TXT track")
        check("document.querySelector('#git-matches').textContent==='2 / 3'")
        click('#git-kind option[value="staged"]')
        check("document.querySelectorAll('#git-files button').length===1 && !document.querySelector('#git-files [aria-current]')")
        check("document.querySelector('#git-patch .add span')?.textContent==='+working copy'")
        click("#git-files [data-kind=staged]")
        check("document.querySelector('#git-patch .add span')?.textContent==='+staged'")
        check("document.querySelector('#git-files [aria-current]')?.dataset.kind==='staged'")
        shot("staged")

        # Exercise the same path in two change groups and a file list longer
        # than the viewport. Only an explicit Enter may replace the preview.

        def filter_paths(value):
            driver.keys(ctrl, "f")
            check("document.activeElement.id==='git-filter'")
            driver.type("#git-filter", value)

        click('#git-kind option[value=""]')
        filter_paths("is:unstaged status:M ext:txt")
        check("document.querySelector('#git-matches').textContent==='1 / 3' && "
              "document.querySelector('#git-files button').dataset.kind==='unstaged' && "
              "document.querySelector('#git-patch .add span')?.textContent==='+staged'")
        filter_paths("-status:M,invalid")
        driver.keys(enter)
        check("document.querySelector('#git-filter').getAttribute('aria-invalid')==='true' && "
              "!document.querySelector('#git-files button') && "
              "document.querySelector('#git-patch .add span')?.textContent==='+staged'")

        client = repo / "src" / "Client A"
        client.mkdir(parents=True)
        for number in range(48):
            (client / f"module-{number:02}.ts").write_text(f"export const value = {number};\n")
        (client / "module.d.ts").write_text("type Declared = string;\n")
        sibling = client.with_name("Client AB")
        sibling.mkdir()
        (sibling / "foreign.ts").write_text("export {};\n")
        index_before = index.read_bytes()
        filter_paths('dir:"src/Client A" ext:ts -ext:d.ts is:untracked')
        driver.keys("\ue035")  # F5 retains the filter and reloads the snapshot.
        check("document.querySelector('#git-matches').textContent==='48 / 53' && "
              "document.querySelector('#git-patch .add span')?.textContent==='+working copy'")
        driver.keys("\ue00f")  # Page Down
        check("document.activeElement.matches('#git-files button') && "
              "document.activeElement !== document.querySelector('#git-files button') && "
              "document.activeElement !== document.querySelector('#git-files button:last-child')")
        driver.keys(ctrl, "\ue010")  # End
        check("document.activeElement.title==='src/Client A/module-47.ts' && "
              "document.querySelector('#git-patch .add span')?.textContent==='+working copy'")
        driver.keys(enter)
        check("document.querySelector('#git-filename').textContent==='src/Client A/module-47.ts' && "
              "document.querySelector('#git-patch .add span')?.textContent==='+export const value = 47;'")
        assert index.read_bytes() == index_before and source.read_bytes() == original_file
        click("#git-dismiss")
        for count in range(2, 6):
            stable_center("#new-local-tab")
            click("#new-local-tab")
            check(f"document.querySelector('#workspace-group-tab-list').childElementCount==={count} && !document.querySelector('#input').disabled")
        check("document.querySelectorAll('#workspace-group-tab-list button[data-directory]').length===5")
        check("new Set([...document.querySelectorAll('#workspace-group-tab-list button')].map(b=>b.textContent)).size===5")
        check("document.querySelector('#workspace-group-tab-list button:last-child').textContent==='jsh: ~/projects/example · 5'")
        click("#workspace-group-tab-list button:first-child")
        check("document.querySelector('#workspace-group-tab-list button:first-child').hasAttribute('aria-current')")
        check("!document.querySelector('#git-changes-open').hidden")
        shot("tabs")
        resize(740, 620)
        shot("narrow-tabs")
        click("#tab-list-open")
        driver.type("#terminal-tab-picker-query", "example")
        check("document.querySelectorAll('#terminal-tab-picker-results button').length>0")
        click("#terminal-tab-picker-close")
        click("#terminal-close-tab")
        check("document.querySelector('#workspace-group-tab-list').childElementCount===4")
        check("!document.querySelector('#input').disabled")
        click("#workspace-group-private-title")
        check("!document.querySelector('#workspace-group-tab-list [aria-current]').hasAttribute('data-directory') && document.querySelector('#git-changes-open').hidden")
        resize(1480, 840)
        if driver.execute("return document.querySelector('#pane-menu').open"):
            click("#pane-menu > summary")
        active = driver.execute("return document.querySelector('#workspace-group-tab-list [aria-current]').dataset.groupId")
        target = "#workspace-group-tab-list button:not([aria-current])"
        # WebKitWebDriver maps a middle release to a primary click on X11.
        # Send a real button-2 pair inside the isolated display instead.
        x, y = stable_center(target)
        background = driver.execute("return document.querySelector(arguments[0]).dataset.groupId", [target])
        subprocess.run(["xdotool", "mousemove", "--window", window(), str(x), str(y)], check=True)
        check(f"document.querySelector('{target}').matches(':hover:enabled')")
        subprocess.run(["xdotool", "click", "2"], check=True)
        check("document.querySelector('#workspace-group-tab-list').childElementCount===3")
        assert driver.execute("""
            return !Array.from(document.querySelectorAll('#workspace-group-tab-list button'))
              .some(button => button.dataset.groupId === arguments[0]);
        """, [background])
        assert driver.execute("return document.querySelector('#workspace-group-tab-list [aria-current]').dataset.groupId") == active
        print("Git review, keyboard input, tab picker, active and background close, privacy checks passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not shutil.which("jsh"):
        parser.error("jsh required on PATH")
    run(args.binary.resolve(), args.output)
