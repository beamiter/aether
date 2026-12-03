// Inert, zero-dependency syntax tokenizer for local source preview.
// Produces plain text spans with token classes; never interprets HTML or scripts.

const KEYWORDS = {
  rust: new Set(['as','async','await','break','const','continue','crate','dyn','else','enum','extern','false','fn','for','if','impl','in','let','loop','match','mod','move','mut','pub','ref','return','self','Self','static','struct','super','trait','true','type','unsafe','use','where','while']),
  js: new Set(['as','async','await','break','case','catch','class','const','continue','debugger','default','delete','do','else','enum','export','extends','false','finally','for','from','function','get','if','implements','import','in','instanceof','interface','let','new','null','of','package','private','protected','public','readonly','return','set','static','super','switch','this','throw','true','try','type','typeof','undefined','var','void','while','with','yield']),
  python: new Set(['and','as','assert','async','await','break','class','continue','def','del','elif','else','except','False','finally','for','from','global','if','import','in','is','lambda','None','nonlocal','not','or','pass','raise','return','True','try','while','with','yield','match','case']),
  c: new Set(['auto','bool','break','case','catch','char','class','const','constexpr','continue','default','delete','do','double','else','enum','explicit','extern','false','float','for','friend','goto','if','inline','int','long','mutable','namespace','new','noexcept','nullptr','operator','private','protected','public','register','return','short','signed','sizeof','static','struct','switch','template','this','throw','true','try','typedef','typename','union','unsigned','using','virtual','void','volatile','while']),
  go: new Set(['break','case','chan','const','continue','default','defer','else','fallthrough','false','for','func','go','goto','if','import','interface','iota','map','nil','package','range','return','select','struct','switch','true','type','var']),
  shell: new Set(['case','do','done','elif','else','esac','export','fi','for','function','if','in','local','readonly','return','select','then','until','while','true','false']),
  sql: new Set(['select','from','where','insert','into','values','update','set','delete','create','table','drop','alter','index','join','left','right','inner','outer','on','as','and','or','not','null','is','in','order','by','group','having','limit','offset','distinct','union','all','case','when','then','else','end','primary','key','foreign','references','default','true','false']),
};

const EXT_LANG = {
  rs: { id: 'rust', label: 'Rust', lineComment: '//', blockComment: ['/*', '*/'] },
  js: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  mjs: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  cjs: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  jsx: { id: 'js', label: 'JSX', lineComment: '//', blockComment: ['/*', '*/'] },
  ts: { id: 'js', label: 'TypeScript', lineComment: '//', blockComment: ['/*', '*/'] },
  tsx: { id: 'js', label: 'TSX', lineComment: '//', blockComment: ['/*', '*/'] },
  py: { id: 'python', label: 'Python', lineComment: '#', blockComment: null },
  c: { id: 'c', label: 'C', lineComment: '//', blockComment: ['/*', '*/'] },
  h: { id: 'c', label: 'C/C++ Header', lineComment: '//', blockComment: ['/*', '*/'] },
  cpp: { id: 'c', label: 'C++', lineComment: '//', blockComment: ['/*', '*/'] },
  cc: { id: 'c', label: 'C++', lineComment: '//', blockComment: ['/*', '*/'] },
  hpp: { id: 'c', label: 'C++ Header', lineComment: '//', blockComment: ['/*', '*/'] },
  go: { id: 'go', label: 'Go', lineComment: '//', blockComment: ['/*', '*/'] },
  sh: { id: 'shell', label: 'Shell', lineComment: '#', blockComment: null },
  bash: { id: 'shell', label: 'Bash', lineComment: '#', blockComment: null },
  zsh: { id: 'shell', label: 'Zsh', lineComment: '#', blockComment: null },
  json: { id: 'json', label: 'JSON', lineComment: null, blockComment: null },
  toml: { id: 'toml', label: 'TOML', lineComment: '#', blockComment: null },
  yml: { id: 'yaml', label: 'YAML', lineComment: '#', blockComment: null },
  yaml: { id: 'yaml', label: 'YAML', lineComment: '#', blockComment: null },
  css: { id: 'css', label: 'CSS', lineComment: null, blockComment: ['/*', '*/'] },
  scss: { id: 'css', label: 'SCSS', lineComment: '//', blockComment: ['/*', '*/'] },
  html: { id: 'markup', label: 'HTML', lineComment: null, blockComment: ['<!--', '-->'] },
  htm: { id: 'markup', label: 'HTML', lineComment: null, blockComment: ['<!--', '-->'] },
  xml: { id: 'markup', label: 'XML', lineComment: null, blockComment: ['<!--', '-->'] },
  svg: { id: 'markup', label: 'SVG', lineComment: null, blockComment: ['<!--', '-->'] },
  md: { id: 'markdown', label: 'Markdown', lineComment: null, blockComment: null },
  markdown: { id: 'markdown', label: 'Markdown', lineComment: null, blockComment: null },
  sql: { id: 'sql', label: 'SQL', lineComment: '--', blockComment: ['/*', '*/'] },
  diff: { id: 'diff', label: 'Diff', lineComment: null, blockComment: null },
  patch: { id: 'diff', label: 'Patch', lineComment: null, blockComment: null },
  txt: { id: 'plain', label: 'Plain Text', lineComment: null, blockComment: null },
};

export function detectLanguage(path) {
  if (!path) return { id: 'plain', label: 'Plain Text', lineComment: null, blockComment: null };
  const base = path.split('/').pop() || path;
  const lower = base.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) {
    return { id: 'shell', label: 'Dockerfile', lineComment: '#', blockComment: null };
  }
  if (lower === 'makefile' || lower === 'gnumakefile') {
    return { id: 'shell', label: 'Makefile', lineComment: '#', blockComment: null };
  }
  const dot = base.lastIndexOf('.');
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1).toLowerCase();
    if (EXT_LANG[ext]) return EXT_LANG[ext];
    return { id: 'plain', label: ext.toUpperCase(), lineComment: null, blockComment: null };
  }
  return { id: 'plain', label: 'Plain Text', lineComment: null, blockComment: null };
}

export function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch) {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

// Tokenize source into [{kind, text}] preserving every character verbatim.
export function tokenizeSource(text, lang) {
  if (!text || !lang || lang.id === 'plain') {
    return [{ kind: null, text }];
  }
  // Cap tokenizing work on huge snapshots for instant UI responsiveness.
  if (text.length > 300_000) {
    return [{ kind: null, text }];
  }
  if (lang.id === 'diff') {
    const tokens = [];
    for (const part of text.split(/(\n)/)) {
      if (part === '\n' || part === '') {
        if (part) tokens.push({ kind: null, text: part });
      } else if (part.startsWith('+++') || part.startsWith('---')) {
        tokens.push({ kind: 'meta', text: part });
      } else if (part.startsWith('@@')) {
        tokens.push({ kind: 'type', text: part });
      } else if (part.startsWith('+')) {
        tokens.push({ kind: 'string', text: part });
      } else if (part.startsWith('-')) {
        tokens.push({ kind: 'deleted', text: part });
      } else {
        tokens.push({ kind: null, text: part });
      }
    }
    return tokens;
  }
  if (lang.id === 'markdown') {
    const tokens = [];
    let inFence = false;
    for (const part of text.split(/(\n)/)) {
      if (part === '\n') {
        tokens.push({ kind: null, text: part });
      } else if (!part) {
        continue;
      } else if (/^\s*(?:```|~~~)/.test(part)) {
        inFence = !inFence;
        tokens.push({ kind: 'meta', text: part });
      } else if (inFence) {
        tokens.push({ kind: 'string', text: part });
      } else if (/^\s{0,3}#{1,6}\s/.test(part)) {
        tokens.push({ kind: 'keyword', text: part });
      } else if (/^\s{0,3}>/.test(part)) {
        tokens.push({ kind: 'comment', text: part });
      } else if (/^\s{0,3}(?:[-+*]|\d+\.)\s/.test(part)) {
        const m = /^(\s{0,3}(?:[-+*]|\d+\.)\s)(.*)$/.exec(part);
        tokens.push({ kind: 'number', text: m[1] });
        if (m[2]) tokens.push({ kind: null, text: m[2] });
      } else {
        tokens.push({ kind: null, text: part });
      }
    }
    return tokens;
  }
  if (lang.id === 'markup') {
    return tokenizeMarkup(text);
  }

  const tokens = [];
  const push = (kind, slice) => {
    if (!slice) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += slice;
    else tokens.push({ kind, text: slice });
  };
  const kw = KEYWORDS[lang.id] || null;
  const lineComment = lang.lineComment;
  const blockStart = lang.blockComment?.[0] || null;
  const blockEnd = lang.blockComment?.[1] || null;
  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];

    // Line comment
    if (lineComment && text.startsWith(lineComment, i)) {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      push('comment', text.slice(i, end));
      i = end;
      continue;
    }

    // Block comment
    if (blockStart && text.startsWith(blockStart, i)) {
      let end = text.indexOf(blockEnd, i + blockStart.length);
      end = end === -1 ? n : end + blockEnd.length;
      push('comment', text.slice(i, end));
      i = end;
      continue;
    }

    // TOML section headers [section]
    if (lang.id === 'toml' && ch === '[' && (i === 0 || text[i - 1] === '\n')) {
      let end = text.indexOf(']', i);
      if (end !== -1 && text.indexOf('\n', i) > end || (end !== -1 && text.indexOf('\n', i) === -1)) {
        push('meta', text.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }

    // Attributes / decorators / preprocessor
    if ((lang.id === 'rust' && ch === '#' && (text[i + 1] === '[' || (text[i + 1] === '!' && text[i + 2] === '['))) ||
        (lang.id === 'python' && ch === '@' && (i === 0 || text[i - 1] === '\n' || text[i - 1] === ' ' || text[i - 1] === '\t')) ||
        (lang.id === 'c' && ch === '#' && (i === 0 || text[i - 1] === '\n'))) {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      push('meta', text.slice(i, end));
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || (lang.id === 'js' && ch === '`')) {
      // Rust lifetime like 'a vs char literal 'x'
      if (lang.id === 'rust' && ch === "'") {
        if (i + 1 < n && isIdentStart(text[i + 1]) && text[i + 2] !== "'") {
          let end = i + 2;
          while (end < n && isIdentPart(text[end])) end++;
          push('type', text.slice(i, end));
          i = end;
          continue;
        }
      }
      const quote = ch;
      let end = i + 1;
      while (end < n) {
        const c = text[end];
        if (c === '\\') {
          end += 2;
          continue;
        }
        if (c === quote) {
          end++;
          break;
        }
        if (c === '\n' && quote !== '`') break;
        end++;
      }
      const slice = text.slice(i, Math.min(end, n));
      // JSON key detection: string followed by optional whitespace and ':'
      if (lang.id === 'json' && quote === '"') {
        let k = end;
        while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
        push(text[k] === ':' ? 'meta' : 'string', slice);
      } else {
        push('string', slice);
      }
      i = Math.min(end, n);
      continue;
    }

    // Numbers
    if (isDigit(ch) && (i === 0 || !isIdentPart(text[i - 1]))) {
      let end = i + 1;
      while (end < n && /[0-9a-fA-FxXoObB._eE+-]/.test(text[end])) {
        if ((text[end] === '+' || text[end] === '-') && text[end - 1] !== 'e' && text[end - 1] !== 'E') break;
        end++;
      }
      push('number', text.slice(i, end));
      i = end;
      continue;
    }

    // Identifiers / keywords / keys
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < n && (isIdentPart(text[end]) || ((lang.id === 'css' || lang.id === 'yaml' || lang.id === 'toml') && text[end] === '-'))) {
        end++;
      }
      const word = text.slice(i, end);
      let kind = null;
      if (lang.id === 'json') {
        if (word === 'true' || word === 'false' || word === 'null') kind = 'number';
      } else if (lang.id === 'yaml' || lang.id === 'toml') {
        let k = end;
        while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
        if (text[k] === ':' || (lang.id === 'toml' && text[k] === '=')) kind = 'meta';
        else if (word === 'true' || word === 'false' || word === 'null' || word === 'none') kind = 'number';
      } else if (lang.id === 'css') {
        let k = end;
        while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
        if (text[k] === ':') kind = 'type';
      } else if (kw) {
        const lookup = lang.id === 'sql' ? word.toLowerCase() : word;
        if (kw.has(lookup)) {
          kind = 'keyword';
        } else if (lang.id === 'rust' && text[end] === '!') {
          end++;
          kind = 'meta';
        } else if (word[0] >= 'A' && word[0] <= 'Z' && /[a-z]/.test(word)) {
          kind = 'type';
        }
      }
      push(kind, text.slice(i, end));
      i = end;
      continue;
    }

    push(null, ch);
    i++;
  }
  return tokens;
}

function tokenizeMarkup(text) {
  const tokens = [];
  const push = (kind, slice) => {
    if (!slice) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += slice;
    else tokens.push({ kind, text: slice });
  };
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (text.startsWith('<!--', i)) {
      let end = text.indexOf('-->', i + 4);
      end = end === -1 ? n : end + 3;
      push('comment', text.slice(i, end));
      i = end;
      continue;
    }
    if (text[i] === '<') {
      let end = text.indexOf('>', i + 1);
      if (end === -1) {
        push(null, text.slice(i));
        break;
      }
      const tagText = text.slice(i, end + 1);
      // Highlight tag name, attributes, and string values inside the tag.
      let j = 0;
      const m = tagText.length;
      const nameMatch = /^<\/?[A-Za-z0-9:_-]+/.exec(tagText);
      if (nameMatch) {
        push('keyword', nameMatch[0]);
        j = nameMatch[0].length;
      }
      while (j < m) {
        const c = tagText[j];
        if (c === '"' || c === "'") {
          let q = j + 1;
          while (q < m && tagText[q] !== c) q++;
          q = Math.min(q + 1, m);
          push('string', tagText.slice(j, q));
          j = q;
        } else if (isIdentStart(c)) {
          let k = j + 1;
          while (k < m && (isIdentPart(tagText[k]) || tagText[k] === '-' || tagText[k] === ':')) k++;
          push('type', tagText.slice(j, k));
          j = k;
        } else {
          push(c === '>' || c === '/' ? 'keyword' : null, c);
          j++;
        }
      }
      i = end + 1;
      continue;
    }
    let next = text.indexOf('<', i);
    if (next === -1) next = n;
    push(null, text.slice(i, next));
    i = next;
  }
  return tokens;
}

export function renderHighlightedSource(document, container, text, lang, hits = [], activeMatch = -1) {
  if (!container?.replaceChildren) return;
  const tokens = tokenizeSource(text, lang);
  // Build flat DOM nodes with hit overlays when search hits exist.
  const nodes = [];
  let offset = 0;
  let hitIndex = 0;
  for (const token of tokens) {
    const start = offset;
    const end = start + token.text.length;
    offset = end;
    while (hitIndex < hits.length && hits[hitIndex].end <= start) hitIndex++;
    if (hitIndex >= hits.length || hits[hitIndex].start >= end) {
      if (token.kind) {
        const span = document.createElement('span');
        span.className = `tok-${token.kind}`;
        span.textContent = token.text;
        nodes.push(span);
      } else {
        nodes.push(token.text);
      }
      continue;
    }
    let cursor = start;
    let hi = hitIndex;
    while (cursor < end) {
      while (hi < hits.length && hits[hi].end <= cursor) hi++;
      const hit = hi < hits.length ? hits[hi] : null;
      if (!hit || hit.start >= end) {
        const chunk = text.slice(cursor, end);
        if (token.kind) {
          const span = document.createElement('span');
          span.className = `tok-${token.kind}`;
          span.textContent = chunk;
          nodes.push(span);
        } else {
          nodes.push(chunk);
        }
        break;
      }
      if (hit.start > cursor) {
        const chunk = text.slice(cursor, hit.start);
        if (token.kind) {
          const span = document.createElement('span');
          span.className = `tok-${token.kind}`;
          span.textContent = chunk;
          nodes.push(span);
        } else {
          nodes.push(chunk);
        }
        cursor = hit.start;
      }
      const matchEnd = Math.min(end, hit.end);
      const mark = document.createElement('span');
      mark.className = hi === activeMatch ? 'preview-hit preview-hit-active' : 'preview-hit';
      mark.textContent = text.slice(cursor, matchEnd);
      nodes.push(mark);
      cursor = matchEnd;
    }
  }
  container.replaceChildren(...nodes);
}
