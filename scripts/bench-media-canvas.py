#!/usr/bin/env python3
"""Compare the same retained Channel clip in two copies of the desktop Canvas.

Use --baseline DIR pointing at an earlier web/ tree. This measures an already
decoded frame, including drawing and a synchronous pixel readback. It is not
a measure of PTY, native IPC, video decode, compositor or monitor latency.
"""
import argparse
import json
from pathlib import Path
import shutil
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1] / "web"

PREPARE = """async () => {
  const {decodeLocalChannelEvent,acceptChannelPayload} = await import('/frames-v4.js');
  const {paint, clearPaint, repaintMedia} = await import('/frames.js');
  const canvas=document.querySelector('canvas');
  const g=canvas.getContext('2d',{willReadFrequently:true});
  const image={id:'1',width:320,height:180,columns:54,rows:15};
  const bytes=image.width*image.height*4;
  const stamp={version:9,session:'test',epoch:'1',revision:'1',layout:'1',screen:'primary',
    resource_generation:'1',cursor_row:0,cursor_col:0,cursor_shape:'beam',cursor_visible:false,
    pending_wrap:false};
  const cell={text:'a',width:1,style:0,foreground:'#ffffff',background:'#332211'};
  const row={wrapped:false,cells:Array(96).fill(cell)};
  const rows=Array.from({length:24},(_,y)=>y>=15?row:
    {...row,image_slices:[{id:'1',column:8,slice:y}]});
  function admit(metadata,pixels) {
    const frame={kind:'snapshot',stamp,cols:96,rows,images:[{...image,...metadata}]};
    const event={kind:'update',frame,frame_bytes:JSON.stringify(frame).length,image_bytes:pixels.length};
    const json=new TextEncoder().encode(JSON.stringify(event));
    const buffer=new ArrayBuffer(pixels.length+json.length+8);
    const array=new Uint8Array(buffer);
    array.set(pixels);
    array.set(json,pixels.length);
    const footer=new DataView(buffer,buffer.byteLength-8);
    footer.setUint32(0,json.length,true);
    footer.setUint32(4,0x3152544a,true);
    return acceptChannelPayload(null,decodeLocalChannelEvent(buffer),{session:'test',epoch:1,frameVersion:9});
  }
  const clip=new Uint8Array(2*bytes);
  new Uint32Array(clip.buffer).fill(0xff0000ff,0,bytes/4).fill(0xffff0000,bytes/4);
  const frame=admit({timeline:{durations_ms:[30,30],plays:0}},clip);
  const clock=performance.now.bind(performance);
  const draw=frame=>paint(canvas,frame,1,undefined,{ownedOpaqueContext:true});
  const pixel=()=>[...g.getImageData(100,3,1,1).data];
  let now=0;
  window.run=n=>{
    const times=[];
    performance.now=()=>now;
    draw(frame);
    for(let i=0;i<n;i++){
      now+=30;
      const start=clock();
      draw(frame);
      const p=pixel();
      times.push(clock()-start);
      if(p[(now/30)%2 ? 2 : 0]!==255)throw Error('stale pixel '+p);
    }
    clearPaint(canvas);
    delete performance.now;
    return times;
  };
  window.digest=async()=>{
    performance.now=()=>now;
    draw(frame);
    const hashes=[];
    for(let i=0;i<2;i++) {
      now+=30;
      draw(frame);
      const snapshot=g.getImageData(0,0,canvas.width,canvas.height);
      hashes.push(crypto.subtle.digest('SHA-256',snapshot.data));
    }
    clearPaint(canvas);
    delete performance.now;
    return (await Promise.all(hashes)).map(a=>Array.from(new Uint8Array(a)));
  };
  window.testStream=async useWebCodecs=>{
    const {createInlineStreams,streamSample}=await import('/inline-streams.js');
    const stream=admit({stream:true},new Uint8Array(bytes));
    const resource=stream.images[1];
    const videoFrame=globalThis.VideoFrame;
    if (!useWebCodecs) globalThis.VideoFrame=undefined;
    const buffers=[], pixels=[], direct=[];
    let complete;
    const done=new Promise(r=>complete=r);
    const player=createInlineStreams({
      visible:()=>true,
      request:async(owner,id,previous)=>{
        const index=buffers.length;
        if(previous!==(index?'1':null))throw Error('stale index');
        const buffer=new ArrayBuffer(bytes+16);
        new Uint8Array(buffer).set(clip.subarray(index*bytes,(index+1)*bytes));
        const header=new DataView(buffer,bytes);
        header.setBigUint64(0,BigInt(index+1),true);
        header.setUint32(8,index?0xffffffff:10000,true);
        header.setUint32(12,0x3156544a,true);
        buffers.push(buffer);
        return buffer;
      },
      redraw:()=>{
        repaintMedia(canvas);
        pixels.push(pixel());
        direct.push(!!streamSample(resource).video);
        if(pixels.length===2)complete();
      },
    });
    draw(stream);
    player.update({},stream);
    await Promise.race([done,new Promise((_,fail)=>setTimeout(()=>fail(Error('stalled stream')),5000))]);
    player.clear();
    clearPaint(canvas);
    globalThis.VideoFrame=videoFrame;
    return {pixels,direct,transferred:buffers.map(b=>!b.byteLength)};
  };
}"""


def make_page(browser, web):
    def local_files(route):
        name = urlparse(route.request.url).path
        if name == "/":
            route.fulfill(content_type="text/html", body="<canvas></canvas>",
                          headers={"cross-origin-opener-policy": "same-origin",
                                   "cross-origin-embedder-policy": "require-corp"})
        elif name.endswith(".js") and name == "/" + Path(name).name:
            route.fulfill(content_type="text/javascript", path=web / name[1:])
        else:
            route.abort()

    page = browser.new_page()
    page.route("https://aether.test/**", local_files)
    page.goto("https://aether.test/")
    page.evaluate(PREPARE)
    return page


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--rounds", type=int, default=6)
    parser.add_argument("--iterations", type=int, default=40)
    args = parser.parse_args()
    if min(args.rounds, args.iterations) < 1:
        parser.error("rounds and iterations must be positive")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        pages = {"current": make_page(browser, WEB)}
        if args.baseline:
            pages["baseline"] = make_page(browser, args.baseline.resolve())
        times = {name: [] for name in pages}
        report = {"chromium": browser.version, "iterations": args.rounds*args.iterations,
                  "grid": "96x24", "clip": "320x180 RGBA", "warmup": 20}
        digests = []
        for page in pages.values():
            digests.append(page.evaluate("digest()"))
            page.evaluate("run(20)")
        assert digests[0] == digests[-1], "Canvas pixels changed"
        for i in range(args.rounds):
            for name in list(pages)[::(-1 if i % 2 else 1)]:
                times[name].extend(pages[name].evaluate("n=>run(n)", args.iterations))
        for name, values in times.items():
            values.sort()
            report[name] = {"median_ms": round(values[len(values)//2], 4),
                            "p95_ms": round(values[int(len(values)*.95)], 4)}
        for mode in (True, False):
            result = pages["current"].evaluate("mode=>testStream(mode)", mode)
            assert result["pixels"] == [[255, 0, 0, 255], [0, 0, 255, 255]], result
            assert result["direct"] == [mode]*2, result
            assert result["transferred"] == [mode]*2, result
            report["video_frame" if mode else "image_data"] = result
        if args.baseline:
            report["pixel_parity"] = True
        print(json.dumps(report, indent=2))
        browser.close()


if __name__ == "__main__":
    main()
