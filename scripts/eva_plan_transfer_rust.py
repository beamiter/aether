"""Native Ember and Frost controls for receipt-preserving plan transfer."""

import hashlib
import json
from pathlib import Path
import shutil
import time

from native_eva_graphical_api import wire_frames
from rust_ui import RustCreationUI, editor_point, phrase_boxes, unique_box


def high_contrast(image):
    from PIL import ImageOps

    return ImageOps.invert(ImageOps.grayscale(image)).point(lambda value: 0 if value < 150 else 255)


class RustPlanUI(RustCreationUI):
    def open_work_card(self):
        self.session.focus(self.instance)
        # The resident character's status line can also read "Eva".
        # Apply the toolbar bounds before requiring a single rendered target.
        self._scan()
        boxes = [box for box in phrase_boxes(self._tsv, "Eva")
                 if box[0] > self._width * .6 and box[3] < 80]
        toolbar_box = unique_box(boxes, self._width, self._height)
        assert toolbar_box, "The owned Ember toolbar did not expose Eva"
        left, top, right, bottom = toolbar_box
        self._click_point((round((left + right) / 2), round((top + bottom) / 2)), "open_eva_toolbar")

    def activate(self, label):
        self._click_label(label, "plan-transfer-" + label.replace(" ", "-"), scroll=True)
        # Expanded egui groups animate their height. Let the next control's
        # position settle after the click before locating it in a new frame.
        time.sleep(.2)

    def enter(self, label, value, *, placeholder=False):
        action = "plan-field-" + label.replace(" ", "-")
        if placeholder:
            self._click_label(label, action, scroll=True)
        else:
            self._editor(label, action)
        self.type_checked(label, value)

    def type_checked(self, label, value):
        self._keys("ctrl+a")
        self._type(value)
        assert self._copied_text() == value, f"Actual {label} text differs"

    def enter_transfer_code(self, code):
        label = "Plan transfer code"
        self._locate("Create plan transfer code", whole_line=True, scroll=True)
        # egui renders the text twice, as the label and the empty field's hint.
        # Target the lower matched line only when both belong to the same row pair.
        for attempt in range(8):
            self._scan(psm=11 if attempt % 2 == 0 else 6)
            boxes = sorted(phrase_boxes(self._tsv, label, whole_line=True), key=lambda box: box[1])
            if len(boxes) == 2:
                above, field = boxes
                if abs(field[0] - above[0]) < 15 and 12 < field[1] - above[1] < 38:
                    left, top, right, bottom = field
                    self._click_point((round((left + right) / 2), round((top + bottom) / 2)),
                                      "plan-transfer-code-field")
                    self.type_checked(label, code)
                    return
            time.sleep(.2)
        raise RuntimeError("Ember did not show the transfer code label and its input hint")

    def enter_project(self, project):
        left, top, right, _ = self._locate("Settings", scroll=True)
        self._scroll_point = (round((left + right) / 2), round(top + 120))
        self.activate("Continue in another window")
        self.enter("Shared project ID", project, placeholder=True)
        self.activate("Use project scope")

    def finish_project(self):
        self.activate("Continue in another window")

    def review_plan(self):
        self.activate("Choose a plan")
        self.activate("Build the reviewed fixture")
        self.activate("Review plan")
        self.activate("Reviewed graph and execution evidence")
        self._locate("verify ready", scroll=True)


class FrostPlanUI(RustPlanUI):
    def open_work_card(self):
        from PIL import Image

        self.session.focus(self.instance)
        self._scan()
        crop = self.directory / "eva-toolbar.png"
        with Image.open(self.directory / "current.png") as source:
            toolbar = high_contrast(source.crop((0, 0, source.width, 80)))
            toolbar.resize((source.width * 4, 320)).save(crop)
        result = self.session.command(
            self.ocr, str(crop), "stdout", "--psm", "11", "-c", "tessedit_create_tsv=1", timeout=12
        )
        (self.directory / "eva-toolbar.tsv").write_text(result.stdout)
        boxes = [box for box in phrase_boxes(result.stdout, "Eva", scale=4)
                 if box[0] > self._width * .6 and box[3] < 80]
        toolbar_box = unique_box(boxes, self._width, self._height)
        assert toolbar_box, "The owned Frost toolbar did not expose Eva"
        left, top, right, bottom = toolbar_box
        self._click_point((round((left + right) / 2), round((top + bottom) / 2)), "open_eva_toolbar")

    def _scan(self, *, psm=11, deadline=None, task_pane=False):
        from PIL import Image

        if task_pane:
            return super()._scan(psm=psm, deadline=deadline, task_pane=True)
        # Keep Frost's contrast pass within the caller's capture budget.
        scan_deadline = time.monotonic() + 27
        if deadline is not None:
            scan_deadline = min(scan_deadline, deadline)
        self._assert_live()
        current = self.directory / "current.png"
        processed = self.directory / "current-ocr.png"
        capture_timeout = min(15, scan_deadline - time.monotonic())
        if capture_timeout <= 0:
            raise TimeoutError("Frost OCR budget expired before a fresh capture")
        self.session.command(
            "import", "-window", str(self.window), str(current), timeout=capture_timeout
        )
        with Image.open(current) as source:
            self._width, self._height = source.size
            high_contrast(source).resize((source.width * 2, source.height * 2)).save(processed)
        ocr_timeout = min(12, scan_deadline - time.monotonic())
        if ocr_timeout <= 0:
            raise TimeoutError("Frost OCR budget expired before recognition")
        result = self.session.command(
            self.ocr, str(processed), "stdout", "--psm", str(psm), "-c", "tessedit_create_tsv=1", timeout=ocr_timeout
        )
        self._tsv = result.stdout
        (self.directory / "current.tsv").write_text(self._tsv)
        self._scan_number += 1
        self._last_ocr_psm = psm
        self._scroll_point = (self._width - 10, self._height // 2)

    def _locate(self, label, *, whole_line=False, scroll=False, timeout=25, task_pane=False):
        if task_pane:
            return super()._locate(label, whole_line=whole_line, scroll=scroll, timeout=timeout, task_pane=True)
        initial = super()._locate(label, whole_line=whole_line, scroll=scroll, timeout=timeout)
        if not scroll:
            return initial
        # Iced can continue moving after the last wheel event. Wait for the
        # rendered control to occupy the same place in consecutive captures.
        psm = self._last_ocr_psm
        time.sleep(1)
        previous = None
        for _ in range(8):
            self._scan(psm=psm)
            boxes = phrase_boxes(self._tsv, label, whole_line=whole_line)
            current = unique_box(boxes, self._width, self._height)
            if current and previous and max(abs(a - b) for a, b in zip(previous, current)) <= 1:
                return current
            previous = current
            time.sleep(.25)
        raise RuntimeError("The rendered Frost control did not settle: " + label)

    def wheel_down(self, point, steps):
        self.session.command(
            "xdotool", "mousemove", "--window", str(self.window), *map(str, point),
            "click", "--repeat", str(steps), "--delay", "50", "5",
        )

    def _editor(self, label, action, *, above=False):
        for _ in range(5):
            box = self._locate(label, whole_line=True, scroll=True)
            if box[3] <= min(self._height * .5, 540):
                return self._click_point(editor_point(box, self._width, self._height, above=above), action)
            self.wheel_down(self._scroll_point, 2)
            time.sleep(1)
        raise RuntimeError("The Frost editor row remained clipped: " + label)

    def enter_project(self, project):
        self.enter("Plan project ID", project)
        self.activate("Assign named project")

    def enter_transfer_code(self, code):
        from PIL import Image

        label = "Plan transfer code"
        for _ in range(5):
            left, _, _, bottom = self._locate("Close plan transfer", whole_line=True, scroll=True)
            if bottom <= min(self._height * .45, 435):
                break
            self.wheel_down(self._scroll_point, 3)
            time.sleep(.75)
        else:
            raise RuntimeError("The Frost transfer controls remained clipped")
        x, y = max(0, round(left) - 20), round(bottom)
        crop = self.directory / "frost-claim-input.png"
        # Focus the OCR pass on the opened transfer section. Other fields and
        # the terminal background can obscure this small label in a full frame.
        with Image.open(self.directory / "current.png") as source:
            section = high_contrast(source.crop((x, y, min(x + 340, source.width), min(y + 330, source.height))))
            section.resize((section.width * 4, section.height * 4)).save(crop)
        result = self.session.command(
            self.ocr, str(crop), "stdout", "--psm", "11", "-c", "tessedit_create_tsv=1", timeout=12
        )
        (self.directory / "frost-claim-input.tsv").write_text(result.stdout)
        matches = phrase_boxes(result.stdout, label, scale=4, whole_line=True)
        box = unique_box(matches, self._width - x, self._height - y)
        assert box, "The opened Frost transfer section did not expose the code label"
        point = (round(x + box[0] + 80), round(y + box[3] + 17))
        self._click_point(point, "frost-plan-transfer-code-field")
        self.type_checked(label, code)

    def finish_project(self):
        # Frost's project field is always in the card, with no separate panel.
        pass

    def review_plan(self):
        self._editor("Saved plan", "frost-plan-picker-open")
        self.activate("Build the reviewed fixture")
        self.activate("Review plan")
        left, _, _, bottom = self._locate("Plan review", scroll=True)
        self.screenshot("frost-completed-proof")
        # The proof and graph occupy their own scrollable in the work card.
        point = (round(left + 110), round(bottom + 56))
        for _ in range(25):
            self._scan()
            if phrase_boxes(self._tsv, "Depends on build") and phrase_boxes(self._tsv, "verify ready"):
                return
            self.wheel_down(point, 3)
            time.sleep(.35)
        raise RuntimeError("No visible ready dependency in the Frost review scroller")


def prepare_rust_receiver(session, project, app, output, wait):
    prepared_apps = getattr(session, "_rust_creation_prepared_apps", None)
    if prepared_apps is None:
        assert getattr(session, "_rust_creation_prepared", None) == app
    else:
        assert app in prepared_apps
    width, height = (1740, 1140) if app == "frost" else (1480, 1020)

    def place(_index, name, window):
        session.command("xdotool", "windowsize", window, str(width), str(height))
        session.command("xdotool", "windowmove", window, "0", "0")
        session.focus(name)

    session.launch_host(1, instance="plan-receiver", place_window=place)
    ui_kind = FrostPlanUI if app == "frost" else RustPlanUI
    ui = ui_kind(session, app, instance="plan-receiver")
    if app == "frost":
        repo = session.root / "receiver-repository"
        repo.mkdir(mode=0o700)
        ui.run_failed_command(repo, profile=session.root / "profile")
        ui.wait_failed_fact(session.root / "profile")
    ui.open_work_card()
    ui.enter_project(project)

    def observed_project():
        wire = (output / "coordinator-ipc.strace").read_text(errors="replace").splitlines()
        for _, _, frame in wire_frames(wire):
            event = frame.get("metadata", frame)
            context = event.get("context", {})
            if (event.get("type") == "context_observed" and context.get("project_id") == project
                    and context.get("host_id", "").startswith(app + "-")):
                return context
        return None

    context = wait("receiver project observed by the coordinator", observed_project)
    ui.finish_project()
    ui.activate("Project plans")
    ui.activate("Transfer plan control")
    ui.activate("Copy receiver address" if app == "frost" else "Copy plan receiver address")

    def copied_address():
        result = session.command(ui.xclip, "-selection", "clipboard", "-out", check=False)
        if result.returncode == 0:
            try:
                if json.loads(result.stdout) == context:
                    return result.stdout
            except ValueError:
                pass
        return None

    address = wait("exact native clipboard receiver address", copied_address)

    def claim(offer):
        ui.enter_transfer_code(offer)
        ui.activate("Claim plan")
        ui.activate("Refresh plans")

    def review(_task_id):
        try:
            ui.review_plan()
            ui.screenshot(f"{app}-transferred-plan")
        finally:
            shutil.copytree(ui.directory, output / f"{app}-ui-evidence")

    source = Path(__file__).resolve()
    return address, claim, review, {
        "input": f"actual WebKit and {app} XTEST controls",
        "receiver_helper": {"path": str(source), "sha256": hashlib.sha256(source.read_bytes()).hexdigest()},
    }
