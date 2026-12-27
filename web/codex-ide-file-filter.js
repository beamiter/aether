// Only ** may span directories. Retry the latest ** without enumerating
// combinations of earlier ones. The final component is always the filename.
function matchDirectories(pattern, values) {
  let i = 0, j = 0, star = -1, restart = 0;
  while (j < values.length - 1) {
    if (pattern[i] === '**') {
      star = i++;
      restart = j;
    } else if (i < pattern.length && pattern[i](values[j])) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++restart;
    } else return false;
  }
  while (pattern[i] === '**') i++;
  return i === pattern.length;
}

function namePattern(name) {
  if (!/[*?]/u.test(name)) return value => value === name;
  if (name === '*') return () => true;
  if (name.startsWith('*') && !/[*?]/u.test(name.slice(1))) {
    const suffix = name.slice(1);
    return value => value.endsWith(suffix);
  }
  // Track every possible prefix in a single bit set (at most 512 characters).
  // A literal or ? advances one position. A star can both stay and advance
  // without reading a character. Collapse adjacent stars so one skip suffices.
  const literals = new Map();
  let stars = 0n, any = 0n, end = 1n;
  for (const ch of name.replace(/\*+/gu, '*')) {
    if (ch === '*') stars |= end;
    else if (ch === '?') any |= end;
    else literals.set(ch, (literals.get(ch) ?? 0n) | end);
    end <<= 1n;
  }
  return value => {
    let active = 1n;
    for (const ch of value) {
      const stay = active & stars;
      active |= stay << 1n;
      const advance = active & (any | (literals.get(ch) ?? 0n));
      active = stay | (advance << 1n);
      if (!active) return false;
    }
    active |= (active & stars) << 1n;
    return !!(active & end);
  };
}

function pathPattern(path) {
  if (!path || path === '.' || path === '..' || /[\\:]/u.test(path)) return null;
  if (!path.includes('/')) {
    const name = namePattern(path);
    return parts => name(parts.at(-1));
  }
  // Match the filename separately. For example, vendor/** matches files
  // below vendor, without hiding a file named vendor in the project root.
  const parts = path.replace(/^\.\//u, '').split('/');
  if (parts.at(-1) === '') parts[parts.length - 1] = '**';
  if (parts.some(part => !part || part === '.' || part === '..')) return null;
  if (parts.at(-1) === '**') parts.push('*');
  const name = namePattern(parts.pop());
  const directories = parts.map(part => part === '**' ? '**' : namePattern(part));
  return values => name(values.at(-1)) && matchDirectories(directories, values);
}

const prefix = /^(?:glob|路径)[:：]/u;
const quotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['『', '』']]);

// The caller passes the trimmed, folded query after any question selector.
// Only an explicit prefix changes the ordinary substring search. A prompt or
// note can match the remaining text but must never bypass the path filter.
export function conversationFileFilter(query) {
  const start = query.match(prefix);
  if (!start) {
    const escaped = query.startsWith('\\') && prefix.test(query.slice(1));
    return {term:escaped ? query.slice(1) : query};
  }
  function invalid(error) {
    return {term:'', accepts:() => false, error};
  }
  if (query.length > 512) return invalid('Use at most 512 characters.');
  const body = query.slice(start[0].length), close = quotes.get(body[0]);
  const end = close ? body.indexOf(close, 1) : body.match(/^\S*/u)[0].length;
  if (close && (end < 0 || (end + 1 < body.length && !/\s/u.test(body[end + 1]))))
    return invalid('Quote the full list, e.g. glob:"my docs/**,!old.md".');
  const patterns = body.slice(close ? 1 : 0, end).split(/[,，、]/u);
  if (patterns.length > 16) return invalid('Use at most 16 path patterns.');
  const include = [], exclude = [];
  for (const pattern of patterns) {
    const negated = /^[!！]/u.test(pattern);
    const test = pathPattern(negated ? pattern.slice(1) : pattern);
    if (!test) return invalid('Use relative paths, e.g. glob:src/**/*.rs,!**/vendor/**.');
    (negated ? exclude : include).push(test);
  }
  return {
    term:body.slice(close ? end + 1 : end).trimStart(),
    accepts(path) {
      const parts = path.split('/');
      return (!include.length || include.some(test => test(parts))) && !exclude.some(test => test(parts));
    },
  };
}
