import {excerptParts, label, PAGE} from './codex-ide-results.js';
import {setLabel} from './codex-ide-render.js';
import {focusListItem} from './list-page.js';

function occurrence(data, at) {
  return at === data.message ? data.index - data.hits[at].offset : 0;
}

function confirmed(row) {
  return row.id > 0 && row.itemType !== 'unconfirmedInput';
}

// The picker and clipboard use the same bounded excerpts as the results.
// Never read pending text, additional blocks, draft or project metadata.
export function partAt(data, at) {
  const {row, question} = data.hits[at], {matches} = row;
  const ordinal = occurrence(data, at);
  const part = {at, matches, question, ordinal};
  if (confirmed(row)) {
    const position = matches.count > 1 ? ' · ' + (ordinal + 1) + '/' + matches.count : '';
    part.title = (question ? '#' + question + ' · ' : '') + label(row) + position;
    part.body = excerptParts(matches, ordinal);
  }
  return part;
}

export function samePart(data, part) {
  const hit = data.hits[part.at];
  return hit?.row.matches === part.matches && confirmed(hit.row) === !!part.title &&
    hit.question === part.question &&
    occurrence(data, part.at) === part.ordinal;
}

// Keep only the displayed page and the checked messages. Revisit a page by
// result position only while its selected identities and ordinals still match.
export function installExcerptChoices(document, get, source, {limit, change, warn}) {
  const picker = get('excerpts-choices'), list = get('excerpts-list'), range = get('excerpts-range');
  const earlier = get('excerpts-earlier'), later = get('excerpts-later'), clear = get('excerpts-clear');
  const only = get('excerpts-only'), batch = get('excerpts-batch'), select = get('excerpts-select');
  const removeHint = get('excerpts-remove');
  const extendHint = get('excerpts-extend'), choose = get('excerpts-choose');
  let chosen = new Map(), span = null;
  let page = [], count = 0, start = 0, resume = 0, review = null;
  let pausedAt = null;

  function ordered() {
    return [...chosen.values()].sort((a, b) => a.at - b.at);
  }
  function controls() {
    clear.disabled = only.disabled = picker.hidden || !chosen.size;
    setLabel(choose, pausedAt === null ? 'Choose' : 'Choose (' + chosen.size + ')');
    only.setAttribute('aria-pressed', String(!!review));
    batch.hidden = !!review;
    removeHint.hidden = !review;
    extendHint.hidden = !!review;
    list.setAttribute('aria-label', review ? 'Selected messages' : 'Matching messages');
    const eligible = page.filter(row => !row.input.disabled);
    const checked = eligible.filter(row => chosen.has(row.part.at)).length;
    select.disabled = !!review || !eligible.length;
    select.checked = !!checked && checked === eligible.length;
    select.indeterminate = !!checked && checked < eligible.length;
  }
  function publish(position) {
    const parts = ordered();
    if (review) {
      // A removal shifts the following message into the same slot. At the
      // last message step back, or return to the original page if empty.
      review = parts.length ? parts : null;
      showPage(review ? Math.min(position, parts.length - 1) : resume);
    } else controls();
    change(parts);
  }
  function pagePosition() {
    // WebKit may update activeElement before the roving tab stop catches up.
    const active = page.findIndex(row => row.input === document.activeElement);
    return start + (active < 0 ? Math.max(0, page.findIndex(row => row.input.tabIndex === 0)) : active);
  }
  function activate(input) {
    for (const row of page) row.input.tabIndex = row.input === input ? 0 : -1;
  }
  // Keep the independent checks from before this gesture. Shrinking a
  // range restores those checks, even if they lie between the endpoints.
  function extend(from, at) {
    const data = source(), anchor = span?.anchor ?? from;
    const before = span?.before ?? chosen;
    const next = new Map(before);
    for (let i = Math.min(anchor, at); i <= Math.max(anchor, at); i++) {
      if (next.has(i) || !confirmed(data.hits[i].row)) continue;
      if (next.size === limit) {
        warn('Over ' + limit + ' messages. Range unchanged.');
        return;
      }
      next.set(i, chosen.get(i) ?? partAt(data, i));
    }
    span = {anchor, before};
    chosen = next;
    if (at < start || at >= start + page.length) showPage(at);
    else {
      for (const row of page) row.input.checked = chosen.has(row.part.at);
      page[at - start].input.focus();
    }
    publish();
  }
  function rowFor(part) {
    const label = document.createElement('label'), input = document.createElement('input');
    const title = document.createElement('small'), body = document.createElement('bdi');
    input.type = 'checkbox';
    input.checked = chosen.has(part.at);
    input.disabled = !part.title;
    title.textContent = part.title || 'Unconfirmed';
    if (part.body) {
      const [before, match, after] = part.body, mark = document.createElement('mark');
      mark.textContent = match;
      body.append(before, mark, after);
    } else body.textContent = 'Omitted';
    label.append(input, title, body);
    const row = {part, input, label};
    input.addEventListener('focus', () => activate(input));
    // A label's forwarded click need not carry the original modifiers.
    // Handle its text here, but let the checkbox finish native activation.
    const extending = event => span && event.shiftKey && !event.defaultPrevented &&
      !event.altKey && !event.ctrlKey && !event.metaKey;
    label.addEventListener('click', event => {
      if (event.target === input || !extending(event) || input.disabled || !page.includes(row)) return;
      event.preventDefault();
      extend(part.at, part.at);
    });
    let shiftClick = false;
    input.addEventListener('click', event => { shiftClick = !!extending(event); });
    input.addEventListener('change', () => {
      // Retired inputs must not act on the corresponding slot of a new page.
      if (input.disabled || !page.includes(row)) return;
      if (shiftClick && span) {
        shiftClick = false;
        input.checked = chosen.has(part.at);
        extend(part.at, part.at);
        return;
      }
      if (!input.checked) chosen.delete(part.at);
      else if (chosen.size >= limit) {
        input.checked = false;
        warn('Limit reached. Uncheck a message to select another.');
        return;
      } else chosen.set(part.at, part);
      // Some browsers toggle a checkbox from a label without focusing it.
      if (!review) activate(input);
      span = input.checked && !review ? {anchor:part.at, before:chosen} : null;
      publish(start + page.indexOf(row));
    });
    return row;
  }
  function showPage(at) {
    const data = source(), total = review ? review.length : count;
    start = Math.floor(at / PAGE) * PAGE;
    const end = Math.min(start + PAGE, total);
    earlier.disabled = !start;
    later.disabled = end === total;
    setLabel(range, (start + 1) + '–' + end + ' of ' + total + (review ? ' selected' : ''));
    page = Array.from({length:end - start}, (_, i) =>
      rowFor(review ? review[start + i] : partAt(data, start + i)));
    controls();
    list.replaceChildren(...page.map(row => row.label));
    list.scrollTop = 0;
    const current = page[at - start];
    const target = current?.input.disabled ? page.find(row => !row.input.disabled) : current;
    activate(target?.input);
    (target?.input ?? choose).focus();
  }
  function move(step) {
    if (picker.hidden || (step < 0 ? earlier : later).disabled) return;
    showPage(start + step * PAGE);
  }
  earlier.addEventListener('click', () => move(-1));
  later.addEventListener('click', () => move(1));
  select.addEventListener('change', () => {
    if (picker.hidden || select.disabled) return;
    const eligible = page.filter(row => !row.input.disabled);
    const additions = eligible.filter(row => !chosen.has(row.part.at));
    if (select.checked && chosen.size + additions.length > limit) {
      controls();
      warn('Over ' + limit + ' messages. Page unchanged. Select fewer messages.');
      return;
    }
    span = null;
    for (const {part, input} of eligible) {
      input.checked = select.checked;
      if (input.checked) chosen.set(part.at, part);
      else chosen.delete(part.at);
    }
    publish();
  });
  only.addEventListener('click', () => {
    if (picker.hidden || only.disabled) return;
    span = null;
    if (!review) resume = pagePosition();
    review = review ? null : ordered();
    showPage(review ? 0 : resume);
  });
  clear.addEventListener('click', () => {
    if (picker.hidden || clear.disabled) return;
    span = null;
    chosen.clear();
    for (const row of page) row.input.checked = false;
    publish();
    choose.focus({preventScroll:true});
  });
  list.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey ||
        event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const inputs = page.map(row => row.input).filter(input => !input.disabled);
    const i = inputs.indexOf(event.target);
    if (i < 0) return;
    const {key} = event;
    if (event.shiftKey) {
      if (review || (key !== 'ArrowUp' && key !== 'ArrowDown')) return;
      event.preventDefault();
      const step = key === 'ArrowUp' ? -1 : 1;
      const from = start + page.findIndex(row => row.input === event.target);
      const {hits} = source();
      for (let at = from + step; at >= 0 && at < count; at += step) {
        if (confirmed(hits[at].row)) return extend(from, at);
      }
    } else if (key === 'PageUp' || key === 'PageDown') {
      event.preventDefault();
      move(key === 'PageUp' ? -1 : 1);
    } else if (['Home','End','ArrowUp','ArrowDown'].includes(key)) {
      event.preventDefault();
      const next = key === 'Home' ? 0 : key === 'End' ? inputs.length - 1 :
        i + (key === 'ArrowDown' ? 1 : -1);
      focusListItem(event, inputs[next]);
    }
  });
  function hide() {
    picker.hidden = true;
    page = [];
    controls();
    list.replaceChildren();
    setLabel(range, '');
  }
  function close() {
    pausedAt = null;
    span = null;
    chosen.clear();
    review = null;
    hide();
  }
  return {
    open(data) {
      const at = pausedAt ?? data.message;
      pausedAt = null;
      picker.hidden = false;
      count = data.hits.length;
      showPage(at);
      return ordered();
    },
    // Retire the DOM while comparing scopes. In Selected only, this
    // position belongs to the filtered list, not the original results.
    pause() {
      if (!chosen.size) return close();
      pausedAt = pagePosition();
      hide();
    },
    close,
    unchanged(data) {
      if (picker.hidden && !chosen.size) return true;
      if (count !== data.hits.length) return false;
      // The active preview checks its own parts. Suspended choices
      // must still refer to the same confirmed messages and matches.
      if (picker.hidden) {
        for (const part of chosen.values()) if (!samePart(data, part)) return false;
      }
      return page.every(row => samePart(data, row.part));
    }
  };
}
