export function validateRunningCommand({surface,running}) {
  if (surface !== 'running' || typeof running?.token !== 'string' || !/^[a-f0-9]{64}$/.test(running.token) ||
      typeof running.program !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(running.program) ||
      !Number.isSafeInteger(running.started_at_ms) || running.started_at_ms <= 0) {
    throw new Error('invalid local foreground status');
  }
}

export function runningTime(start,now) {
  const total = Math.floor(Math.max(0,now-start)/1000);
  const two = n => String(n).padStart(2,'0');
  return (total >= 3600 ? Math.floor(total/3600)+':' : '') +
    two(Math.floor(total/60)%60)+':'+two(total%60);
}

export function installRunningCommand(document,{getOwner,canSend,focusTerminal,revealCursor,interrupt,announce}) {
  const get = id => document.querySelector('#running-'+id);
  const bar=get('command'), program=get('name'), clock=get('time'), stop=get('stop'), live=get('live');
  let active, gesture, timer;

  function tick() {
    if (!active) return;
    const value = runningTime(active.start,Date.now());
    if (clock.textContent !== value) clock.textContent = value;
  }
  function syncState(running) {
    if (!bar.dataset) return;
    const state = !running ? '' : active?.sent ? 'sent' : active?.pending ? 'stopping' : active ? 'active' : 'generic';
    if (state) {
      if (bar.dataset.state !== state) bar.dataset.state = state;
    } else if (bar.dataset.state !== undefined) {
      delete bar.dataset.state;
    }
  }
  function controls() {
    const hidden = !active || !interrupt;
    if (stop.hidden !== hidden) stop.hidden = hidden;
    const label = active?.sent ? 'Ctrl+C sent' : 'Stop';
    if (stop.textContent !== label) stop.textContent = label;
    const disabled = hidden || !!active.pending || !!active.sent || !canSend();
    if (stop.disabled !== disabled) stop.disabled = disabled;
    syncState(!bar.hidden);
  }

  // A click can finish after the next job has already replaced this one.
  // Never redirect a pointer or keyboard gesture to the replacement.
  stop.addEventListener('pointerdown',() => {gesture = active;});
  stop.addEventListener('pointercancel',() => {gesture = null;});
  stop.addEventListener('keydown',event => {
    if (!['Enter',' '].includes(event.key)) return;
    if (event.repeat || event.isComposing || event.keyCode === 229) event.preventDefault();
    else gesture = active;
  });
  stop.addEventListener('click',async () => {
    const selected = gesture === undefined ? active : gesture;
    gesture = undefined;
    if (!selected || selected !== active || selected.owner !== getOwner() || stop.hidden ||
        stop.disabled || selected.pending || selected.sent || !canSend()) return;
    selected.pending = true;
    if (document.activeElement === stop) focusTerminal();
    controls();
    try {
      selected.sent = await interrupt(selected.owner,selected.token) === true;
      if (selected === active && selected.owner === getOwner()) {
        announce(selected.sent ? 'Ctrl+C sent to ' + program.textContent + '.' : 'The job changed or the terminal is busy. Ctrl+C was not sent.');
      }
    } catch (error) {
      if (selected === active && selected.owner === getOwner()) announce(String(error?.message ?? error));
    } finally {
      selected.pending = false;
      if (selected === active) controls();
    }
  });
  live.addEventListener('click',() => {
    if (!bar.hidden) {revealCursor();focusTerminal();}
  });

  function update(owner,chat) {
    const running = !!owner && chat?.surface === 'running';
    if (bar.hidden === running) bar.hidden = !running;
    const job = running && chat.running;
    if (active && (owner !== active.owner || active.token !== job?.token)) {
      clearInterval(timer);
      active = null;
      program.textContent = clock.textContent = '';
      if (program.title) program.title = '';
    }
    if (job && !active) {
      active = {owner,token:job.token,start:job.started_at_ms};
      program.textContent = job.program;
      if (program.title !== job.program) program.title = job.program;
      tick();
      timer = setInterval(tick,1000);
    }
    controls();
  }
  return {update};
}
