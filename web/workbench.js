import {installWorkbenchLayout, setPixelVariable} from './workbench-layout.js';
import {installWorkspaceNavigation} from './workspace-navigation.js';
import {installChatDock} from './chat-dock.js';
import {installWallpapers} from './wallpaper.js';
import {installTerminalFilter} from './terminal-filter.js';
import {createHeldKeys, holdReviewKey} from './shortcut-settings.js';
import {setTerminalPaper} from './frames.js';

const tools = {
  'agent-workspace':'CLI sessions', 'workspace-api':'API conversations', 'workspace-native':'Native tasks',
  'workspace-mission':'Missions', 'workspace-queue':'Task queue', 'project-working-set':'Project working set',
  'workspace-tools':'Search evidence', 'ssh-files':'Files', 'ssh-workspace':'Remote Workspace',
  'local-file-tools':'Local file preview', 'vim9-workbench':'Vim9 Workbench', 'local-notebook':'Notebook',
  all:'Workspace tools',
};
const rail = {
  'rail-files':'ssh-files', 'rail-vim':'vim9-workbench', 'rail-notebook':'local-notebook',
  'workspace-chat-open':'workspace-api',
};

export function interfaceSize(value) {
  return /^1[1-9]$/.test(value) ? Number(value) : 13;
}

export function installWelcomeThemes(document, {read, write}) {
  const heroes = [...document.querySelectorAll('.welcome-hero')];
  if (!heroes.length) return;
  const wallpaper = document.getElementById('workspace-wallpaper');
  const scene = document.getElementById('welcome-decoration').content;
  const picker = document.getElementById('welcome-theme-picker').content;
  const surfaces = [...heroes, wallpaper];
  for (const hero of heroes) hero.prepend(picker.cloneNode(true));
  const refresh = installWallpapers(document, surfaces, scene);
  const pickers = document.querySelectorAll('details.welcome-themes');
  const buttons = heroes.flatMap(hero => [...hero.querySelectorAll('.welcome-themes button')]);
  const settings = document.getElementById('workspace-theme');
  const toggles = document.querySelectorAll('.keep-wallpaper');
  const motionToggles = document.querySelectorAll('.animate-wallpaper');
  // Restrict transparency to the actual live grids. In-place history, cursor
  // glyphs, previews of saved sessions and image canvases retain their own paper.
  const grids = document.querySelectorAll('#terminal-panes > section > .viewport > canvas, #active-pane .terminal-surface > canvas[tabindex]');
  const key = 'aether.welcome-theme', keepKey = 'aether.workspace-wallpaper', motionKey = 'aether.wallpaper-animation';
  let motion = read(motionKey) !== '0';
  function setMotion(enabled) {
    motion = enabled;
    for (const toggle of motionToggles) toggle.checked = enabled;
    refresh.setMotion(enabled);
  }
  setMotion(motion);
  let paper, selected, candidate, previewing = false, composing = false;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; }, true);
  function valid(theme) {
    return buttons.some(button => button.dataset.theme === theme) ? theme : 'winter';
  }
  function paint(theme) {
    for (const surface of surfaces) surface.dataset.theme = theme;
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.theme === selected));
      button.setAttribute('data-preview', String(previewing && button.dataset.theme === theme));
    }
    refresh();
  }
  function restore() {
    if (!previewing) return;
    previewing = false;
    candidate = selected;
    paint(selected);
  }
  function preview(theme) {
    if (previewing && candidate === theme) return;
    previewing = true;
    candidate = valid(theme);
    paint(candidate);
  }
  function select(theme, save = false) {
    selected = candidate = valid(theme);
    previewing = false;
    settings.value = selected;
    for (const picker of pickers) {
      const label = settings.selectedOptions[0].textContent;
      picker.querySelector('.theme-label').textContent = label;
      picker.querySelector('summary').setAttribute('aria-label', 'Wallpaper · ' + label);
      if (picker.contains(document.activeElement)) picker.querySelector('summary').focus({preventScroll:true});
      picker.open = false;
    }
    paint(selected);
    if (save) write(key, selected);
  }
  const held = createHeldKeys();
  const menus = [...pickers].map(picker => {
    const summary = picker.querySelector('summary');
    const choices = [...picker.querySelectorAll('button')];
    summary.addEventListener('mousedown', event => event.preventDefault());
    picker.addEventListener('toggle', () => { if (!picker.open) restore(); });
    picker.addEventListener('pointerleave', () => {
      // A keyboard choice still owns the preview after the mouse leaves.
      const focused = document.activeElement;
      if (picker.open && choices.includes(focused)) preview(focused.dataset.theme);
      else restore();
    });
    function dismiss() {
      picker.open = false;
      restore();
    }
    function outside(event) {
      if (picker.open && !picker.contains(event.target)) dismiss();
    }
    document.addEventListener('pointerdown', outside, {passive:true, capture:true});
    document.addEventListener('focusin', outside, true);
    return {picker,summary,choices,dismiss};
  });
  document.addEventListener('keyup', held.release, true);
  document.defaultView?.addEventListener('blur', held.clear);
  document.addEventListener('keydown', event => {
    const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    const menu = menus.find(({picker,dismiss}) => {
      if (!picker.open) return false;
      // Starting a PTY can hide an open details element without closing it.
      if (picker.getClientRects?.().length === 0 || picker.closest?.('[inert]')) {
        dismiss();
        return false;
      }
      return true;
    });
    // Pointer activation leaves focus in the shell. Allow repeated arrows
    // only while the menu can still receive them.
    if (held.blocks(event, event.repeat && !menu)) return consume();
    if (!menu || event.defaultPrevented || document.querySelector?.('dialog:modal')) return;
    if (composing || event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      held.holdComposition(event);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const {picker,summary,choices,dismiss} = menu;
    if (event.key === 'Escape' || event.key === 'Enter') {
      consume();
      if (event.repeat) return;
      held.hold(event);
      if (event.key === 'Enter') select(candidate, true);
      else {
        if (picker.contains(document.activeElement)) summary.focus({preventScroll:true});
        dismiss();
      }
      return;
    }
    const index = Math.max(0, choices.findIndex(button => button.dataset.theme === candidate));
    // The computed grid also accounts for the compact three-column layout.
    const columns = document.defaultView?.getComputedStyle
      ? document.defaultView.getComputedStyle(picker.querySelector('.theme-menu')).gridTemplateColumns.split(' ').length : 4;
    const delta = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key];
    let next;
    if (delta !== undefined) next = (index + delta + choices.length) % choices.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = choices.length - 1;
    else return;
    consume();
    if (!event.repeat) held.hold(event, {allowRepeat:true});
    preview(choices[next].dataset.theme);
    if (picker.contains(document.activeElement)) choices[next].focus({preventScroll:true});
    choices[next].scrollIntoView?.({block:'nearest'});
  }, true);
  function keep(enabled) {
    wallpaper.hidden = !enabled;
    for (const toggle of toggles) toggle.checked = enabled;
    for (const grid of grids) setTerminalPaper(grid, enabled ? paper : undefined);
  }
  select(read(key));
  wallpaper.hidden = read(keepKey) === '0';
  setWallpaperPalette();
  settings.addEventListener('change', () => select(settings.value, true));
  for (const toggle of toggles) {
    toggle.addEventListener('change', () => {
      keep(toggle.checked);
      write(keepKey, toggle.checked ? '1' : '0');
    });
  }
  for (const toggle of motionToggles) {
    toggle.addEventListener('change', () => {
      setMotion(toggle.checked);
      write(motionKey, motion ? '1' : '0');
    });
  }
  for (const button of buttons) {
    // Keep the live PTY/IME focused on pointer activation. Keyboard users
    // can still tab through the group and activate buttons normally.
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('pointerenter', () => preview(button.dataset.theme));
    button.addEventListener('focus', () => preview(button.dataset.theme));
    button.addEventListener('click', () => select(button.dataset.theme, true));
  }
  function setWallpaperPalette([r,g,b] = [17,24,32]) {
    // Bright terminal palettes need less darkening behind colored text.
    wallpaper.dataset.light = String(.213*r + .715*g + .072*b > 135);
    paper = (r << 16) | (g << 8) | b;
    keep(!wallpaper.hidden);
  }
  // Occupancy is based on the terminal palette even with wallpaper off.
  setWallpaperPalette.terminalPaper = () => paper;
  setWallpaperPalette.toggleWallpaper = () => {
    restore();
    keep(wallpaper.hidden);
    write(keepKey, wallpaper.hidden ? '0' : '1');
    return !wallpaper.hidden;
  };
  setWallpaperPalette.wallpaperState = () => ({theme:selected, visible:!wallpaper.hidden});
  setWallpaperPalette.setWallpaperVisible = visible => {
    restore();
    keep(visible === true);
    write(keepKey, wallpaper.hidden ? '0' : '1');
    return !wallpaper.hidden;
  };
  setWallpaperPalette.selectWallpaper = theme => {
    // Unknown commands must not silently select the default scene.
    if (!buttons.some(button => button.dataset.theme === theme)) return null;
    select(theme, true);
    keep(true);
    write(keepKey, '1');
    return theme;
  };
  setWallpaperPalette.toggleWallpaperMotion = () => {
    setMotion(!motion);
    write(motionKey, motion ? '1' : '0');
    return motion;
  };
  setWallpaperPalette.cycleWallpaper = step => {
    const themes = [...new Set(buttons.map(button => button.dataset.theme))];
    if (!themes.length) return;
    const index = Math.max(0, themes.indexOf(selected));
    const theme = themes[(index + step % themes.length + themes.length) % themes.length];
    select(theme, true);
    keep(true);
    write(keepKey, '1');
    return theme;
  };
  return setWallpaperPalette;
}

export function installWorkbench(document, options) {
  const {invoke,read,write,requestFit,focusTerminal,showHistory,toolPanelFocus,launch,changeDefault,zoom,composing,onWelcomePreference} = options;
  const get = id => document.getElementById(id);
  const win = document.defaultView;
  const panel = get('terminal-tools'), group = get('agent-workspace'), heading = get('center-heading');
  const terminal = get('terminal-panel'), tab = get('terminal-tab');
  const workspace = document.querySelector('.terminal-workbench');
  const main = panel.querySelector('.panel-content');
  const content = get('terminal-content');
  const toolbar = document.querySelector('.terminal-toolbar');
  const size = get('ui-font-size'), info = get('workspace-preferences-status');
  function setSize(value,save) {
    const pixels = interfaceSize(value);
    size.value = String(pixels);
    setPixelVariable(document.documentElement,'--ui-font-size',pixels);
    if (save) {
      write('aether.ui-font-size',String(pixels));
      info.textContent = 'Interface size saved. Terminal font size is unchanged.';
      requestFit();
    }
  }
  // The first width measurement should already use the saved interface font.
  setSize(read('aether.ui-font-size'),false);
  terminal.dataset.workbench = 'true';
  function focusWorkspace() {
    if (document.querySelector('dialog:modal')) return;
    if (panel.dataset.center && panel.open) heading.focus({preventScroll:true});
    else if (dock.visible() && layout.chatOverlay()) dock.focus();
    else focusTerminal();
  }
  const layout = installWorkbenchLayout(document,{...options,focusTerminal:focusWorkspace});
  const dock = installChatDock(document,{...options,layout,closeCenter,focusWorkspace,
    showCenter:() => showTool('workspace-api'),newChat:() => navigation.open('Api'),
    refresh:() => {dock.refresh();navigation.markActive();position();}});
  const navigation = installWorkspaceNavigation(document,{invoke,showTool,read,write,chatVisible:dock.visible});
  const menus = [...document.querySelectorAll('.sidebar-menu')];

  function exitRemote() {
    if (terminal.hidden) tab.click();
    layout.layout();
  }
  function position() {
    if (terminal.hidden) return;
    const rect = workspace.getBoundingClientRect();
    // Read both measurements before invalidating inherited panel styles.
    const toolbarHeight = toolbar.offsetHeight;
    const top = rect.top;
    for (const [name,n] of Object.entries({left:rect.left, top, width:rect.width, height:rect.bottom-top})) {
      setPixelVariable(panel,'--center-'+name,n);
      setPixelVariable(content,'--center-'+name,n);
    }
    setPixelVariable(content,'--toolbar-height',toolbarHeight);
  }

  function display(id) {
    for (const key of Object.keys(tools)) {
      if (key !== 'all') get(key).classList.toggle('center-section',key === id);
    }
    const nested = id && id !== 'all' && id !== group.id && group.contains(get(id));
    group.classList.toggle('center-group',!!nested);
    if (id) panel.dataset.center = id;
    else delete panel.dataset.center;
    get('chat-pin').hidden = id !== 'workspace-api';
    panel.dispatchEvent?.(new Event('aether-center-change'));
    for (const [key,value] of Object.entries(rail)) {
      get(key).setAttribute('aria-pressed',String(value === id));
    }
    dock.refresh();
    tab.classList.toggle('terminal-selected',!id);
    for (const selector of ['.terminal-toolbar','#workflow-picker','#terminal-panes']) {
      document.querySelector(selector).inert = !!id;
    }
    navigation.markActive();
  }

  function showTool(id) {
    if (!Object.hasOwn(tools,id) || (id !== 'all' && get(id).hidden)) return null;
    exitRemote();
    if (id === 'workspace-api' && dock.preferred()) return dock.show();
    if (id !== 'workspace-api') dock.dismissOverlay();
    layout.dismissDrawer();
    layout.hideOverlay();
    toolPanelFocus.remember(panel);
    display(id);
    panel.open = true;
    if (id !== 'all') {
      const section = get(id);
      if (group.contains(section)) group.open = true;
      section.open = true;
      if (section === group) group.dispatchEvent(new Event('aether-cli-visible'));
    }
    heading.textContent = tools[id];
    get('center-all').hidden = id === 'all';
    position();
    main.scrollTop = 0;
    win.scrollTo(0,0);
    heading.focus({preventScroll:true});
    return heading;
  }

  function closeCenter(restore = true) {
    if (!panel.dataset.center) return;
    display(null);
    if (restore) toolPanelFocus.close(panel);
    else panel.open = false;
  }

  function toggleChat() {
    if (dock.visible()) { dock.hide(); return; }
    if (panel.dataset.center === 'workspace-api') { closeCenter(); return; }
    if (showTool('workspace-api')) dock.focus();
  }

  const observer = new win.ResizeObserver(position);
  new win.MutationObserver(() => {
    dock.refresh();
    navigation.markActive();
  }).observe(terminal,{attributeFilter:['hidden','open']});
  observer.observe(workspace);
  observer.observe(toolbar);
  win.addEventListener('resize',position);
  panel.addEventListener('toggle',() => {
    if (!panel.open && panel.dataset.center) display(null);
  });
  get('center-back').addEventListener('click',() => closeCenter());
  get('center-all').addEventListener('click',() => showTool('all'));
  // A rail toggle or Back can return focus to the PTY on the first Enter.
  for (const button of [tab,get('terminal-sidebar-toggle'),get('center-back'),...Object.keys(rail).map(get)]) {
    button?.addEventListener('keydown',event => {
      if (event.key === 'Enter') holdReviewKey(event,options.holdKey);
    });
  }
  panel.addEventListener('keydown',event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !composing() &&
        !event.isComposing && event.keyCode !== 229 &&
        !event.target.closest('input, textarea, select, [contenteditable], canvas, dialog')) {
      event.preventDefault();
      if (event.repeat || !panel.dataset.center) return;
      options.holdKey?.(event);
      closeCenter();
    }
  });
  document.addEventListener('aether-open-tool',event => showTool(event.detail));
  for (const [button,id] of Object.entries(rail)) get(button).addEventListener('click',() => {
    if (id === 'workspace-api') toggleChat();
    else if (panel.dataset.center === id) closeCenter();
    else if (showTool(id) && id === 'ssh-files') options.openFiles?.();
  });
  get('rail-search').addEventListener('click',() => { exitRemote(); closeCenter(false); dock.dismissOverlay(); showHistory(true); });
  // Dismiss a tool before a terminal click reaches its own controller, so that
  // a focus request cannot be lost behind an inert PTY or land in the wrong tab.
  document.addEventListener('click',event => {
    const target = event.target.closest?.('button');
    if (!target || target.disabled) return;
    if (target.closest('#terminal-modes,#sidebar-terminals,#ssh-view-tabs,#open,#restore-local-layout,#save-recovered-layout,#new-local-tab,#terminal-close-tab,#sidebar-recipes') ||
        target === tab || target.id === 'remote-tab') {
      closeCenter(false);
      dock.dismissOverlay();
      layout.dismissDrawer();
      layout.hideOverlay();
      if (target.closest('#terminal-modes')) exitRemote();
      if (target === tab) win.requestAnimationFrame(() => {
        if (!terminal.hidden && !panel.dataset.center &&
            (document.activeElement === target || document.activeElement === document.body)) focusTerminal();
      });
    }
  },true);

  function closeMenus() {
    for (const menu of menus) menu.open = false;
  }
  for (const menu of menus) {
    menu.addEventListener('toggle',() => {
      if (!menu.open) return;
      for (const other of menus) if (other !== menu) other.open = false;
      for (const button of menu.querySelectorAll('[data-new]')) {
        const action = button.dataset.new;
        if (action === 'hosts') button.disabled = get('settings-hosts').disabled;
        else if (action === 'ssh') button.disabled = get('new-ssh-tab').disabled;
        else if (action === 'api' || action === 'task') button.disabled = group.hidden;
        else {
          const issue = options.tabLaunchIssue(action);
          button.disabled = !!issue;
          button.title = issue ?? '';
        }
      }
    });
    menu.addEventListener('keydown',event => {
      if (!menu.open || event.isComposing || event.keyCode === 229) return;
      const buttons = [...menu.querySelectorAll('button:enabled')];
      const index = buttons.indexOf(event.target);
      if (event.key === 'Escape') {
        event.preventDefault(); menu.open = false; menu.querySelector('summary').focus();
      } else if (['ArrowDown','ArrowUp'].includes(event.key) && buttons.length) {
        event.preventDefault();
        const i = event.key === 'ArrowDown' ? index+1 : index < 0 ? buttons.length-1 : index-1;
        buttons[(i+buttons.length)%buttons.length].focus();
      }
    });
  }
  document.addEventListener('pointerdown',event => {
    if (!event.target.closest?.('.sidebar-menu')) closeMenus();
  });
  document.addEventListener('focusin',event => {
    if (!event.target?.closest?.('.sidebar-menu')) closeMenus();
  });
  for (const button of document.querySelectorAll('[data-tool],[data-new]')) {
    button.addEventListener('click',() => {
      closeMenus();
      if (button.dataset.tool) { showTool(button.dataset.tool); return; }
      const type = button.dataset.new;
      if (type === 'hosts') {
        get('workspace-new').querySelector('summary').focus();
        get('settings-hosts').click();
        return;
      }
      if (type === 'api' || type === 'task') {
        void navigation.open(type === 'api' ? 'Api' : 'Task');
        return;
      }
      closeCenter(false);
      layout.dismissDrawer();
      if (type === 'ssh') get('new-ssh-tab').click();
      else launch(type);
    });
  }

  function leaveSidebar() {
    if (!layout.dismissDrawer()) focusWorkspace();
  }
  const focusFilter = installTerminalFilter(document, {
    findPanes(query) {
      closeCenter(false);
      dock.dismissOverlay();
      layout.dismissDrawer();
      options.findPanes(query);
    },
    leave:leaveSidebar,
  });

  const startup = get('startup-view');
  const setWallpaperPalette = installWelcomeThemes(document, options);
  const welcomePref = get('welcome-on-startup');
  const welcomeToggles = [welcomePref, get('welcome-default-toggle'), get('startup-welcome-default-toggle')].filter(Boolean);
  const storedStartup = read('aether.startup');
  startup.value = ['auto','block','unified','chat','terminal','welcome'].includes(storedStartup) ? storedStartup : 'auto';
  const storedWelcome = read('aether.welcome-on-startup');
  let welcomeEnabled = storedStartup === 'welcome' ? true : storedWelcome !== '0';
  function syncWelcomeToggles(enabled) {
    welcomeEnabled = Boolean(enabled);
    for (const toggle of welcomeToggles) toggle.checked = welcomeEnabled;
  }
  syncWelcomeToggles(welcomeEnabled);
  for (const toggle of welcomeToggles) {
    toggle.addEventListener('change', () => {
      const enabled = Boolean(toggle.checked);
      syncWelcomeToggles(enabled);
      write('aether.welcome-on-startup', enabled ? '1' : '0');
      if (!enabled && startup.value === 'welcome') {
        startup.value = 'auto';
        write('aether.startup', 'auto');
        changeDefault('auto');
      }
      onWelcomePreference?.(enabled);
      if (info) info.textContent = enabled
        ? 'Welcome page will show when launching the app.'
        : 'Welcome page disabled on future app launches.';
    });
  }
  const tabView=get('new-tab-view'), savedTab=read('aether.new-tab-view');
  tabView.value=['terminal','block','unified','chat'].includes(savedTab)?savedTab:'inherit';
  tabView.addEventListener('change',() => {
    write('aether.new-tab-view',tabView.value);
    const actual=changeDefault(startup.value,tabView.value);
    info.textContent=actual==='terminal' && ['block','unified','chat'].includes(tabView.value)
      ? 'New tabs will use Shell for this launch. To use this preference, start Aether normally with jsh available.'
      : 'Applies to Ctrl+Shift+T and the + button. Open terminals keep their current view.';
  });
  startup.addEventListener('change',() => {
    write('aether.startup',startup.value);
    if (startup.value === 'welcome' && !welcomeEnabled) {
      syncWelcomeToggles(true);
      write('aether.welcome-on-startup', '1');
      onWelcomePreference?.(true);
    }
    changeDefault(startup.value);
    info.textContent = 'Applies on restart. Saved layouts are kept.';
  });
  size.addEventListener('change',() => setSize(Math.max(11,Math.min(19,Math.round(Number(size.value)||13))),true));
  // Blurring the size field resizes the dialog. Keep Save under the
  // pointer until the native click is delivered, including on WebKit.
  const saveSettings = get('terminal-preferences-apply');
  saveSettings.addEventListener('pointerdown',event => {
    if (event.button === 0 && document.activeElement === size && !composing()) event.preventDefault();
  });
  saveSettings.addEventListener('click',event => {
    if (!event.defaultPrevented && document.activeElement === size && !composing()) saveSettings.focus();
  });
  get('ui-zoom-reset').addEventListener('click',event => {
    setSize(13,true);
    event.currentTarget.scrollIntoView({block:'nearest'});
  });
  function toggleTabs(){
    const section = get('sidebar-terminals');
    const show = !section.open || get('terminal-sidebar').hidden;
    if(show)layout.show(true);
    section.open = show;
    if(show) section.scrollIntoView({block:'nearest'});
    else leaveSidebar();
  }
  // Keep the unsaved form open behind each child. WebKit doesn't always
  // focus a clicked button, so establish where the native dialog returns.
  for (const [link,destination] of [['clipboard','terminal-clipboard-open'],['notifications','notification-settings-open'],
    ['shortcuts','shortcut-settings-open']]) {
    const source = get('settings-'+link);
    source.addEventListener('click',() => {
      source.focus({preventScroll:true});
      get(destination).click();
    });
  }
  // Shortcuts and Remote hosts already guard their own review keys.
  for (const id of ['appearance','terminal-clipboard-settings','notification-settings']) {
    get(id).addEventListener('keydown',event => holdReviewKey(event,options.holdKey));
  }
  // An application with terminal mouse tracking gets first refusal. The
  // element's own wheel handler will already have consumed that event.
  let wheel = 0, lastWheel = 0, previousScope;
  document.addEventListener('wheel',event => {
    if (event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        composing() || !Number.isFinite(event.deltaY) || !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.cancelable) return;
    const terminalFont = !!event.target.closest('#terminal-panes');
    if (!terminalFont && !event.target.closest('#terminal-sidebar, #workspace-nav, #app-header, #terminal-tools, #session-tools, #api-dock, .terminal-toolbar')) return;
    event.preventDefault();
    if (event.timeStamp-lastWheel > 240 || previousScope !== terminalFont ||
        Math.sign(wheel) !== Math.sign(event.deltaY)) wheel = 0;
    lastWheel = event.timeStamp;
    previousScope = terminalFont;
    wheel += event.deltaMode ? event.deltaY*48 : event.deltaY;
    if (Math.abs(wheel) < 40) return;
    const step = -Math.sign(wheel);
    wheel = 0;
    if (terminalFont) zoom(step);
    else setSize(Math.max(11,Math.min(19,Number(size.value)+step)),true);
  },{passive:false});

  // After a renderer reload, history can open before WebKit delivers the
  // first ResizeObserver callback. Seed the fixed panels' bounds now.
  position();
  return {start(allowed, navigationOptions) {
      navigation.start(allowed, navigationOptions);
      dock.restore(allowed && !!invoke && read('aether.agent-workspace') !== '0');
    }, showTool, closeCenter, toggleChat, setWallpaperPalette,
    toggleWallpaper:()=>setWallpaperPalette?.toggleWallpaper(),
    wallpaperState:()=>setWallpaperPalette?.wallpaperState(),
    setWallpaperVisible:visible=>setWallpaperPalette?.setWallpaperVisible(visible),
    selectWallpaper:theme=>setWallpaperPalette?.selectWallpaper(theme),
    toggleWallpaperMotion:()=>setWallpaperPalette?.toggleWallpaperMotion(),
    cycleWallpaper:step=>setWallpaperPalette?.cycleWallpaper(step), layout:layout.layout,
    setAlternateScreen:layout.setAlternateScreen,
    dismissDrawer:layout.dismissDrawer,
    hideOverlay(){layout.hideOverlay();dock.dismissOverlay();},
    toggleTabs,
    filterTabs() {
      exitRemote();
      layout.show(true);
      get('sidebar-terminals').open = true;
      focusFilter();
    },
    search:(query,options) => {exitRemote(); layout.show(true); navigation.find(query,options);},
    newApi:() => navigation.open('Api'), newTask:() => navigation.open('Task'),
    askBlock:target => navigation.open('Api',null,target)};
}
