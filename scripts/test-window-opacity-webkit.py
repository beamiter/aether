#!/usr/bin/env python3
"""Native GTK opacity readback, real compositor pixels, shortcuts and persistence."""
import argparse
import json
import os
import runpy
import subprocess
import time
from pathlib import Path

HERE=Path(__file__).resolve().parent
BASE=runpy.run_path(str(HERE/'test-workspace-group-actions-webkit.py'))
shared=BASE['shared'];native=BASE['native'];wait=BASE['wait']


def stable_frame(capture,region,name):
    """Settle each background independently, before comparing different colors."""
    previous=None
    stable_since=None
    identical=0
    def settled():
        nonlocal previous,stable_since,identical
        image=capture()
        pixels=region(image).tobytes()
        now=time.monotonic()
        if pixels==previous:
            identical+=1
            if identical>=4 and now-stable_since>=.4:
                return image
        else:
            stable_since=now
            identical=1
        previous=pixels
        return None
    return wait(settled,f'{name} did not keep four compositor samples identical for 400 ms',timeout=5)


def exercise(driver,owned,args):
    evidence={'case':'PRODUCT.WINDOW.OPACITY.NATIVE.001','backend':args.backend,'binary_sha256':args.sha256}
    def read():
        result=driver.command('POST','/execute/async',{'script':"const done=arguments[arguments.length-1];window.__TAURI__.core.invoke('read_appearance',{}).then(done,e=>done({error:String(e)}));",'args':[]})
        assert 'error' not in result,result
        return result
    def requested(value):return abs(read()['opacity']-value)<.001
    def applied(value):
        status=read()['opacity_status']
        return abs(status['native_opacity']-value)<.006
    def slider_step(key,percent):
        # Persistence can precede GTK application and WebKit's save receipt.
        # Each Right key starts from the value rendered by the previous step.
        step=evidence['slider_step']={'target_percent':percent}
        driver.type('#window-opacity',key)
        def settled():
            control=driver.execute("""
                const dialog=document.querySelector('#appearance');
                return {open:dialog.open, pending:document.querySelector('#appearance-apply').disabled,
                        percent:document.querySelector('#window-opacity').valueAsNumber,
                        label:document.querySelector('#window-opacity-value').textContent,
                        animating:dialog.getAnimations({subtree:true}).some(a=>a.playState==='running')};
            """)
            step['control']=control
            if (not control['open'] or control['pending'] or control['animating'] or
                    control['percent']!=percent or control['label']!=f'{percent:g}%'):
                return False
            snapshot=read()
            return (abs(snapshot['opacity']-percent/100)<.001 and
                    abs(snapshot['opacity_status']['native_opacity']-percent/100)<.006)
        wait(settled,f'opacity {percent:g}% did not settle in WebKit, storage and GTK')
        del evidence['slider_step']
    def slider(percent):
        # Standard native WebDriver range-control keyboard events, no JS state injection.
        steps=round((percent-5)/2.5)
        assert steps>=0 and 5+steps*2.5==percent
        slider_step('\ue011',5)
        for index in range(1,steps+1):
            slider_step('\ue014',5+index*2.5)
    def shortcut(key):
        driver.execute("document.querySelector('#ime-input').focus()")
        if args.backend=='wayland':
            subprocess.run(['wtype','-M','ctrl','-M','alt','-k',{'=':'equal','-':'minus'}[key],'-m','alt','-m','ctrl'],env=env,check=True,timeout=5)
        else:
            driver.command('POST','/actions',{'actions':[{'type':'key','id':'opacity-shortcut','actions':[
                {'type':'keyDown','value':'\ue009'},{'type':'keyDown','value':'\ue00a'},{'type':'keyDown','value':key},
                {'type':'keyUp','value':key},{'type':'keyUp','value':'\ue00a'},{'type':'keyUp','value':'\ue009'}]}]})
            driver.command('DELETE','/actions')
    env=dict(os.environ)
    if args.backend=='wayland':
        runtime=owned/'runtime';env.update(XDG_RUNTIME_DIR=str(runtime),WAYLAND_DISPLAY=next(p.name for p in runtime.glob('wayland-*') if p.is_socket()))
        env['SWAYSOCK']=str(next(runtime.glob('sway-ipc.*.sock')))
    try:
        driver.type('#appearance-open','\ue007')
        wait(lambda:driver.execute("""
            return document.querySelector('#appearance').open && !document.querySelector('#appearance-apply').disabled;
        """),'native opacity preference ready')
        initial=read();assert initial['opacity']==1 and applied(1),initial
        assert initial['opacity_status']['backend']==args.backend,initial
        if not initial['opacity_status']['supported']:
            assert initial['opacity_status']['message'].strip(),'unsupported native backend requires actionable explanation'
            assert driver.execute("return document.querySelector('#window-opacity').disabled"),'unsupported native control must be disabled'
            driver.type('#appearance-close','\ue007');shortcut('-');assert requested(1) and applied(1)
            evidence.update(result='passed',compositor_limitation=initial['opacity_status']['message'],native=initial,unsupported_control_disabled=True)
            args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True);return
        slider(50);half=read();evidence['half']=half
        if half['opacity_status']['supported']:
            from PIL import Image, ImageChops
            if args.backend=='x11':
                import ctypes
                xlib=ctypes.CDLL('libX11.so.6')
                pointer=ctypes.c_void_p;word=ctypes.c_ulong;integer=ctypes.c_int
                xlib.XOpenDisplay.argtypes=[ctypes.c_char_p];xlib.XOpenDisplay.restype=pointer
                xlib.XDefaultRootWindow.argtypes=[pointer];xlib.XDefaultRootWindow.restype=word
                xlib.XCreateSimpleWindow.argtypes=[pointer,word,integer,integer,ctypes.c_uint,ctypes.c_uint,ctypes.c_uint,word,word];xlib.XCreateSimpleWindow.restype=word
                for method in ['XMapWindow','XLowerWindow','XClearWindow','XDestroyWindow']:
                    getattr(xlib,method).argtypes=[pointer,word]
                xlib.XSetWindowBackground.argtypes=[pointer,word,word];xlib.XSync.argtypes=[pointer,integer]
                xlib.XCloseDisplay.argtypes=[pointer]
                display=xlib.XOpenDisplay(None);assert display
                backing=xlib.XCreateSimpleWindow(display,xlib.XDefaultRootWindow(display),0,0,4096,4096,0,0,0)
                xlib.XMapWindow(display,backing);xlib.XLowerWindow(display,backing);xlib.XSync(display,0)
            if args.backend=='x11':
                rect=driver.command('GET','/window/rect');evidence['window_rect']=rect
            def central(image):
                # Restrict to central WebView content, excluding compositor borders/background.
                width,height=image.size
                box=(width//4,height//4,3*width//4,3*height//4)
                if args.backend=='x11':
                    x,y,w,h=[int(rect[key]) for key in ['x','y','width','height']]
                    box=(max(0,x+w//4),max(0,y+h//4),min(width,x+3*w//4),min(height,y+3*h//4))
                assert box[2]>box[0] and box[3]>box[1],box
                return image.crop(box)
            def screenshot(name,color):
                path=args.output/(name+'.png')
                if args.backend=='wayland':
                    subprocess.run(['swaymsg','output','*','bg',color,'solid_color'],env=env,check=True,capture_output=True,timeout=5)
                    subprocess.run(['swaymsg','-t','get_outputs'],env=env,check=True,capture_output=True,timeout=5)
                    time.sleep(.25)  # Allow asynchronously launched swaybg to map and paint.
                    command=['grim',str(path)]
                else:
                    xlib.XSetWindowBackground(display,backing,int(color[1:],16));xlib.XClearWindow(display,backing);xlib.XLowerWindow(display,backing);xlib.XSync(display,0)
                    time.sleep(.25)  # Wait for the external X compositing manager to repaint.
                    command=['import','-window','root',str(path)]
                def capture():
                    subprocess.run(command,env=env,check=True,timeout=5)
                    with Image.open(path) as image:
                        return image.convert('RGB')
                return stable_frame(capture,central,name)
            args.output.mkdir(parents=True,exist_ok=True)
            magenta=screenshot('half-magenta','#ff00ff');green=screenshot('half-green','#00ff00')
            slider(100)
            opaque_magenta=screenshot('opaque-magenta','#ff00ff');opaque_green=screenshot('opaque-green','#00ff00')
            assert magenta.size==green.size==opaque_magenta.size==opaque_green.size,'screen size changed during opacity sampling'
            half_difference=central(ImageChops.difference(magenta,green))
            opaque_difference=central(ImageChops.difference(opaque_magenta,opaque_green))
            changed=sum(any(channel>20 for channel in pixel) for pixel in half_difference.getdata())
            opaque_changed=sum(any(channel>20 for channel in pixel) for pixel in opaque_difference.getdata())
            evidence['compositor']={'central_pixels':half_difference.width*half_difference.height,'half_changed':changed,'opaque_changed':opaque_changed}
            assert changed>half_difference.width*half_difference.height*.8,evidence['compositor']
            assert opaque_changed<opaque_difference.width*opaque_difference.height*.01,evidence['compositor']
            if args.backend=='x11':xlib.XDestroyWindow(display,backing);xlib.XCloseDisplay(display)
            slider(50)
        else:
            evidence['compositor_limitation']=half['opacity_status']['message']
            if args.backend=='x11' and not half['opacity_status']['supported']:
                assert not half['opacity_status']['applied'],'unsupported compositor must not claim visible alpha support'
        driver.type('#appearance-close','\ue007');shortcut('=');wait(lambda:requested(.525) and applied(.525),'increase shortcut')
        shortcut('-');wait(lambda:requested(.5) and applied(.5),'decrease shortcut')
        driver.close();driver.open(args.aether);wait(lambda:native['opened_page'](driver),'fresh process startup')
        wait(lambda:requested(.5) and applied(.5),'opacity persisted and applied at real process restart')
        evidence.update(restarted=read(),shortcuts=True,result='passed')
    except Exception:
        args.output.mkdir(parents=True,exist_ok=True)
        try:evidence['native']=read()
        except (OSError,RuntimeError,ValueError) as error:evidence['diagnostic_error']=str(error)
        (args.output/'failure.json').write_text(json.dumps(evidence,indent=2)+'\n');raise
    args.output.mkdir(parents=True,exist_ok=True);(args.output/'result.json').write_text(json.dumps(evidence,indent=2)+'\n');print(json.dumps(evidence),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('aether',type=Path);parser.add_argument('helper',type=Path)
    parser.add_argument('--sha256',required=True);parser.add_argument('--backend',choices=['x11','wayland'],default='x11');parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--compositor-libraries',type=Path);parser.add_argument('--runner-ssh-config',action='store_true');args=parser.parse_args()
    args.aether=args.aether.resolve(strict=True);args.helper=args.helper.resolve(strict=True);assert BASE['digest'](args.aether)==args.sha256
    shared['exercise'](args.aether,args.helper,args.backend,args.compositor_libraries,use_runner_config=args.runner_ssh_config,
        terminal_flow=lambda driver,owned:exercise(driver,owned,args),accessibility=args.backend=='wayland')
    assert BASE['digest'](args.aether)==args.sha256
