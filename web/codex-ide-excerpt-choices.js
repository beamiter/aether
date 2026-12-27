import {excerptParts, label, PAGE} from './codex-ide-results.js';
import {setLabel} from './codex-ide-render.js';

function occurrence(data, at) {
  return at === data.message ? data.index - data.hits[at].offset : 0;
}

// The picker and clipboard use the same bounded excerpts as the results.
// Never read pending text, additional blocks, draft or project metadata.
export function partAt(data, at) {
  const {row, question} = data.hits[at], {matches} = row;
  const ordinal = occurrence(data, at);
  const part = {at, matches, question, ordinal};
  if (row.id > 0 && row.itemType !== 'unconfirmedInput') {
    const position = matches.count > 1 ? ' · ' + (ordinal + 1) + '/' + matches.count : '';
    part.title = (question ? '#' + question + ' · ' : '') + label(row) + position;
    part.body = excerptParts(matches, ordinal);
  }
  return part;
}

export function samePart(data, part) {
  const hit = data.hits[part.at];
  return hit?.row.matches === part.matches && hit.question === part.question &&
    occurrence(data, part.at) === part.ordinal;
}

// Keep only the displayed page and the checked messages. Revisit a page by
// result position only while its selected identities and ordinals still match.
export function installExcerptChoices(document, get, source, {limit, change, warn}) {
  const picker = get('excerpts-choices'), list = get('excerpts-list'), range = get('excerpts-range');
  const earlier = get('excerpts-earlier'), later = get('excerpts-later'), clear = get('excerpts-clear');
  const chosen = new Map();
  let page = [], count = 0, start = 0;

  function publish() {
    clear.disabled = !chosen.size;
    change([...chosen.values()].sort((a, b) => a.at - b.at));
  }
  function activate(input) {
    for (const row of page) row.input.tabIndex = row.input === input ? 0 : -1;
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
    input.addEventListener('change', () => {
      // Retired inputs must not act on the corresponding slot of a new page.
      if (input.disabled || !page.includes(row)) return;
      if (!input.checked) chosen.delete(part.at);
      else if (chosen.size >= limit) {
        input.checked = false;
        warn('Limit reached. Uncheck a message to select another.');
        return;
      } else chosen.set(part.at, part);
      publish();
    });
    return row;
  }
  function showPage(data, at) {
    count = data.hits.length;
    start = Math.floor(at / PAGE) * PAGE;
    const end = Math.min(start + PAGE, count);
    earlier.disabled = !start;
    later.disabled = end === count;
    setLabel(range, (start + 1) + '–' + end + ' of ' + count);
    page = Array.from({length:end - start}, (_, i) => rowFor(partAt(data, start + i)));
    list.replaceChildren(...page.map(row => row.label));
    list.scrollTop = 0;
    const target = page.find(row => row.part.at === at && !row.input.disabled) ||
      page.find(row => !row.input.disabled);
    activate(target?.input);
    (target?.input ?? get('excerpts-choose')).focus();
  }
  function move(step) {
    if (picker.hidden || (step < 0 ? earlier : later).disabled) return;
    showPage(source(), start + step * PAGE);
  }
  earlier.addEventListener('click', () => move(-1));
  later.addEventListener('click', () => move(1));
  clear.addEventListener('click', () => {
    if (picker.hidden || clear.disabled) return;
    chosen.clear();
    for (const row of page) row.input.checked = false;
    publish();
    get('excerpts-choose').focus({preventScroll:true});
  });
  list.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const inputs = page.map(row => row.input).filter(input => !input.disabled);
    const i = inputs.indexOf(event.target);
    if (i < 0) return;
    const {key} = event;
    if (key === 'PageUp' || key === 'PageDown') {
      event.preventDefault();
      move(key === 'PageUp' ? -1 : 1);
    } else if (['Home','End','ArrowUp','ArrowDown'].includes(key)) {
      event.preventDefault();
      inputs[key === 'Home' ? 0 : key === 'End' ? inputs.length - 1 :
        i + (key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  });
  return {
    open(data) {
      picker.hidden = false;
      showPage(data, data.message);
    },
    close() {
      picker.hidden = true;
      clear.disabled = true;
      chosen.clear();
      page = [];
      list.replaceChildren();
      setLabel(range, '');
    },
    unchanged(data) {
      return count === data.hits.length && page.every(row => samePart(data, row.part));
    }
  };
}
