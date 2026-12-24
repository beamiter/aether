"""Exercise the Linux PTY, binary Channel, headless Canvas and SDL disk output.

Requires Python Playwright, Chromium, a color emoji font, and ffmpeg, ffprobe
and ffplay in /usr/bin. All audio goes to temporary PCM files.
"""
import argparse
import base64
import io
import json
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import urlparse
import wave

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
FILES = ("colors.gif", "colors.png", "colors.webp", "colors.webm", "colors.ivf",
         "colors.mp4", "colors.h264", "colors-av1.webm", "colors-av1.ivf", "hd.mp4", "tone.wav")


def tone():
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, 48000, 0, "NONE", ""))
        wav.writeframes(b"".join(struct.pack("<h", int(6000 * math.sin(math.tau * 440 * i / 48000)))
                                 for i in range(12000)))
    return data.getvalue()


def local_files(route):
    name = urlparse(route.request.url).path
    if name == "/":
        route.fulfill(content_type="text/html", body="<canvas></canvas>")
    elif name.endswith(".js") and name == "/" + Path(name).name:
        route.fulfill(content_type="text/javascript", path=WEB / name[1:])
    else:
        route.abort()


def build_runner():
    args = ["cargo", "build", "--locked", "--message-format=json-render-diagnostics",
            "--manifest-path", "bridge/Cargo.toml", "--example", "media_frame"]
    build = subprocess.check_output(args, cwd=ROOT, text=True)
    return next(m["executable"] for m in map(json.loads, build.splitlines())
                if m.get("executable") and m["target"]["name"] == "media_frame")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path, help="Reuse a compiled media_frame example")
    parser.add_argument("fixtures", nargs="*", help="Fixture names (defaults to the complete suite)")
    options = parser.parse_args()
    env = dict(os.environ, JTERM_MEDIA_AUDIO="1", SDL_AUDIODRIVER="disk")
    runner = options.runner.resolve(strict=True) if options.runner else build_runner()
    with tempfile.TemporaryDirectory(dir=ROOT) as directory, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.route("https://aether.test/**", local_files)
        page.goto("https://aether.test/")
        page.evaluate("""async () => {
            const {acceptChannelPayload, decodeLocalChannelEvent} = await import('/frames-v4.js');
            const {paint, clearPaint} = await import('/frames.js');
            const canvas = document.querySelector('canvas');
            const ctx = canvas.getContext('2d', {willReadFrequently:true});
            window.pixel = () => [...ctx.getImageData(12,36,1,1).data];
            window.show = encoded => {
                clearPaint(canvas);
                const raw = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
                const packet = decodeLocalChannelEvent(raw.buffer);
                const {session, epoch, version} = packet.frame.stamp;
                const frame = acceptChannelPayload(null,packet,{session,epoch:Number(epoch),frameVersion:version});
                paint(canvas,frame,1);
                const emoji = ctx.getImageData(0,0,24,24).data;
                let chromatic = 0;
                for (let i=0;i<emoji.length;i+=4) {
                    const r=emoji[i], g=emoji[i+1], b=emoji[i+2];
                    if (Math.max(r,g,b)-Math.min(r,g,b)>60) chromatic++;
                }
                return {pixel:pixel(), chromatic, cluster:frame.rows[0][0].text,
                    width:frame.rows[0][0].width, after:frame.rows[0][2].text,
                    count:Object.values(frame.images)[0].timeline?.ends.length ?? 1};
            };
        }""")
        for fixture in options.fixtures or FILES:
            if fixture not in FILES:
                raise ValueError(f"Unknown fixture {fixture!r}")
            audio = Path(directory) / (fixture + ".pcm")
            env["SDL_DISKAUDIOFILE"] = str(audio)
            packet = subprocess.check_output([runner, fixture], cwd=ROOT, env=env,
                                             input=tone() if fixture == "tone.wav" else None)
            if fixture in ("colors.mp4", "colors-av1.webm", "tone.wav"):
                pcm = [left for left, _ in struct.iter_unpack("<hh", audio.read_bytes())]
                # SDL may pad or trim partial buffers. Measure the pitch from
                # rising zero crossings and exclude outliers at buffer edges.
                crossings = [i for i, (a, b) in enumerate(zip(pcm, pcm[1:])) if a <= 0 < b]
                expected = 110 if fixture == "tone.wav" else 440
                assert expected * .8 <= len(crossings) <= expected * 1.1 and max(pcm) > 1000
                periods = sorted(b - a for a, b in zip(crossings, crossings[1:]))
                trim = len(periods) // 20
                steady = periods[trim:-trim]
                pitch = 48000 * len(steady) / sum(steady)
                assert abs(pitch - 440) < 3, (fixture, pitch)
                print(f"{fixture} played {len(crossings)} cycles at {pitch:.2f} Hz.")
            result = page.evaluate("encoded => show(encoded)", base64.b64encode(packet).decode())
            assert result["cluster"] == "👩🏽‍💻" and result["after"] == "界" and result["width"] == 2, result
            assert result["chromatic"] > 20, result
            if fixture == "tone.wav":
                r, g, b, a = result["pixel"]
                assert result["count"] == 1 and g > 170 and b > 130 and r < 100 and a == 255, result
                print(f"{fixture} waveform passed.")
                continue
            assert result["count"] >= 2, result
            assert result["pixel"][0] > 200 and result["pixel"][2] < 50, result
            # No further output or paint call. The WebView timer must advance.
            page.wait_for_function("() => pixel()[2] > 200 && pixel()[0] < 50", timeout=5000)
            print(f"{fixture} passed. {result['count']} frames, {result['chromatic']} color emoji pixels.")
        browser.close()


if __name__ == "__main__":
    main()
