#!/usr/bin/env python3
"""Drive a real Linux PTY and the live Aether browser renderer through EOF.

Build first with cargo build --locked --manifest-path bridge/Cargo.toml --example stream_frame.
Uses Chromium via Python Playwright. The PTY runs the shared H.264 or AV1 sender muted.
"""
import argparse
import base64
import json
from pathlib import Path
import runpy
import shutil
import struct
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
local_files = runpy.run_path(str(ROOT / "scripts/test-media-canvas.py"))["local_files"]

PREPARE = """async () => {
  const {decodeLocalChannelEvent,acceptChannelPayload} = await import('/frames-v4.js');
  const {paint,repaintMedia} = await import('/frames.js');
  const {createInlineStreams,streamSample} = await import('/inline-streams.js');
  const {streamCodecs} = await import('/stream-video.js');
  const canvas=document.querySelector('canvas');
  const g=canvas.getContext('2d',{willReadFrequently:true});
  const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer;
  window.playStream=async ({initial,compressed})=>{
    const packet=decodeLocalChannelEvent(bytes(initial));
    const {session,epoch,version}=packet.frame.stamp;
    const owner={session,epoch:Number(epoch),frameVersion:version};
    const frame=acceptChannelPayload(null,packet,owner);
    const image=Object.values(frame.images)[0];
    if(!image?.stream)throw Error('missing stream');
    const changes=[], observed=[];
    let finished, media, responseBytes=0, fragments=0;
    const done=new Promise(resolve=>finished=resolve);
    const player=createInlineStreams({
      visible:()=>true, codecs:compressed ? streamCodecs() : 0,
      request:async(o,id,previous,codecs=0)=>{
        const response=bytes(await pull((previous??'0')+','+codecs));
        const header=new DataView(response,response.byteLength-16);
        const fragment=header.getUint32(12,true)===0x314d544a;
        if(fragment!==compressed)throw Error('unexpected transport');
        if(fragment && response.byteLength>16)fragments++;
        responseBytes+=response.byteLength;
        if(!fragment && header.getUint32(8,true)===0xffffffff)setTimeout(finished,0);
        return response;
      },
      redraw:()=>{
        repaintMedia(canvas);
        const sample=streamSample(image);
        if (compressed && !media) {
          media=sample.video;
          if (!(media instanceof HTMLVideoElement)) throw Error('missing MSE player');
          media.addEventListener('ended',()=>setTimeout(finished,100),{once:true});
        }
        const [r,gc,b]=g.getImageData(20,20,1,1).data;
        const color = r>180 && b<70 ? 'red' : b>180 && r<70 ? 'blue' : 'invalid';
        if(changes.at(-1)!==color)changes.push(color);
        observed.push(Number(sample.index));
      },
    });
    paint(canvas,frame,1,undefined,{ownedOpaqueContext:true});
    player.update(owner,frame);
    await Promise.race([done,new Promise((_,fail)=>setTimeout(()=>fail(Error('no stream EOF')),90000))]);
    const direct=!!streamSample(image)?.video;
    player.clear();
    if (media?.hasAttribute('src')) throw Error('retained MSE url');
    return {changes,observed,direct,responseBytes,fragments};
  };
}"""


def read_packet(process):
    size, = struct.unpack("<I", process.stdout.read(4))
    if not 16 <= size <= 1 << 20:
        raise ValueError(f"unexpected reply size {size}")
    data = process.stdout.read(size)
    if len(data) != size:
        raise EOFError("partial stream reply")
    return base64.b64encode(data).decode()


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--runner", type=Path, default=ROOT / "bridge/target/debug/examples/stream_frame")
    args.add_argument("--seconds", type=int, choices=range(3, 61), metavar="N", default=34)
    args.add_argument("--compressed", action="store_true", help="require MSE and fragmented MP4 over IPC")
    args.add_argument("--av1", action="store_true")
    options = args.parse_args()
    runner = options.runner.resolve(strict=True)
    with tempfile.TemporaryDirectory() as root, sync_playwright() as playwright:
        clip = Path(root) / "stream.mp4"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        f"color=red:s={'128x72' if options.av1 else '96x54'}:r=12,drawbox=c=blue:t=fill:enable='mod(trunc(t),2)'",
                        "-t", str(options.seconds), "-threads", "1", "-c:v", "libx264",
                        "-preset", "ultrafast", str(clip)], check=True)
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.route("https://aether.test/**", local_files)
        page.goto("https://aether.test/")
        page.evaluate(PREPARE)
        with subprocess.Popen([runner, clip, *(["--av1"] if options.av1 else [])], cwd=ROOT, stdout=subprocess.PIPE, stdin=subprocess.PIPE) as process:
            def pull(previous):
                process.stdin.write((previous+"\n").encode())
                process.stdin.flush()
                return read_packet(process)

            try:
                page.expose_function("pull", pull)
                result = page.evaluate("packet=>playStream(packet)", dict(
                    initial=read_packet(process), compressed=options.compressed))
            finally:
                process.stdin.close()
                process.wait(timeout=15)
            assert process.returncode == 0
        browser.close()
        expected = ["blue" if s % 2 else "red" for s in range(options.seconds)]
        assert result["changes"] == expected, result
        indices = result["observed"]
        assert indices == sorted(set(indices)) and indices[-1] == options.seconds*12, result
        print(json.dumps(dict(seconds=options.seconds, transitions=len(expected)-1,
                              last_index=indices[-1], presented=len(indices),
                              codec="av1" if options.av1 else "h264",
                              response_bytes=result["responseBytes"],
                              fragments=result["fragments"],
                              media_source=options.compressed,
                              direct_video_frame=result["direct"] and not options.compressed), indent=2))


if __name__ == "__main__":
    main()
