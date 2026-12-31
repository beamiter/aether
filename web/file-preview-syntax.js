// Inert, zero-dependency syntax tokenizer and document outline extractor for local source preview.
// Produces plain text spans with token classes; never interprets HTML or scripts.

const KEYWORDS = {
  rust: new Set(['as','async','await','break','const','continue','crate','dyn','else','enum','extern','false','fn','for','if','impl','in','let','loop','match','mod','move','mut','pub','ref','return','self','Self','static','struct','super','trait','true','type','unsafe','use','where','while']),
  js: new Set(['as','async','await','break','case','catch','class','const','continue','debugger','default','delete','do','else','enum','export','extends','false','finally','for','from','function','get','if','implements','import','in','instanceof','interface','let','new','null','of','package','private','protected','public','readonly','return','set','static','super','switch','this','throw','true','try','type','typeof','undefined','var','void','while','with','yield']),
  python: new Set(['and','as','assert','async','await','break','class','continue','def','del','elif','else','except','False','finally','for','from','global','if','import','in','is','lambda','None','nonlocal','not','or','pass','raise','return','True','try','while','with','yield','match','case']),
  c: new Set(['auto','bool','break','case','catch','char','class','const','constexpr','continue','default','delete','do','double','else','enum','explicit','extern','false','float','for','friend','goto','if','inline','int','long','mutable','namespace','new','noexcept','nullptr','operator','private','protected','public','register','return','short','signed','sizeof','static','struct','switch','template','this','throw','true','try','typedef','typename','union','unsigned','using','virtual','void','volatile','while']),
  go: new Set(['break','case','chan','const','continue','default','defer','else','fallthrough','false','for','func','go','goto','if','import','interface','iota','map','nil','package','range','return','select','struct','switch','true','type','var']),
  java: new Set(['abstract','assert','boolean','break','byte','case','catch','char','class','const','continue','default','do','double','else','enum','extends','false','final','finally','float','for','if','implements','import','instanceof','int','interface','long','native','new','null','package','private','protected','public','record','return','sealed','short','static','strictfp','super','switch','synchronized','this','throw','throws','transient','true','try','var','void','volatile','while','yield']),
  kotlin: new Set(['abstract','actual','annotation','as','break','by','catch','class','companion','const','constructor','continue','crossinline','data','do','else','enum','expect','external','false','final','finally','for','fun','if','import','in','infix','init','inline','inner','interface','internal','is','lateinit','noinline','null','object','open','operator','out','override','package','private','protected','public','reified','return','sealed','super','suspend','tailrec','this','throw','true','try','typealias','val','var','vararg','when','where','while']),
  ruby: new Set(['alias','and','begin','break','case','class','def','defined?','do','else','elsif','end','ensure','false','for','if','in','module','next','nil','not','or','redo','rescue','retry','return','self','super','then','true','undef','unless','until','when','while','yield','require','require_relative','include','extend','attr_reader','attr_writer','attr_accessor']),
  swift: new Set(['actor','any','as','associatedtype','async','await','break','case','catch','class','continue','default','defer','deinit','do','else','enum','extension','fallthrough','false','fileprivate','for','func','guard','if','import','in','init','inout','internal','is','let','mutating','nil','nonmutating','open','operator','override','private','protocol','public','repeat','rethrows','return','self','Self','some','static','struct','subscript','super','switch','throw','throws','true','try','typealias','var','where','while']),
  lua: new Set(['and','break','do','else','elseif','end','false','for','function','goto','if','in','local','nil','not','or','repeat','return','then','true','until','while']),
  zig: new Set(['addrspace','align','allowzero','and','anyframe','anytype','asm','async','await','break','callconv','catch','comptime','const','continue','defer','else','enum','errdefer','error','export','extern','false','fn','for','if','inline','linksection','noalias','noinline','nosuspend','null','opaque','or','orelse','packed','pub','resume','return','struct','suspend','switch','test','threadlocal','true','try','undefined','union','unreachable','var','volatile','while']),
  shell: new Set(['case','do','done','elif','else','esac','export','fi','for','function','if','in','local','readonly','return','select','then','until','while','true','false','set','unset','shift','source','eval','exec','trap']),
  sql: new Set(['select','from','where','insert','into','values','update','set','delete','create','table','drop','alter','index','join','left','right','inner','outer','on','as','and','or','not','null','is','in','order','by','group','having','limit','offset','distinct','union','all','case','when','then','else','end','primary','key','foreign','references','default','true','false','with','returning','exists','between','like','ilike','desc','asc']),
  proto: new Set(['syntax','edition','package','import','public','weak','option','message','enum','service','rpc','returns','stream','oneof','map','reserved','extensions','extend','repeated','optional','required','to','max','true','false']),
  graphql: new Set(['query','mutation','subscription','fragment','on','type','interface','union','enum','input','scalar','extend','implements','directive','schema','repeatable','true','false','null']),
};

const EXT_LANG = {
  rs: { id: 'rust', label: 'Rust', lineComment: '//', blockComment: ['/*', '*/'], nestedBlock: true },
  js: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  mjs: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  cjs: { id: 'js', label: 'JavaScript', lineComment: '//', blockComment: ['/*', '*/'] },
  jsx: { id: 'js', label: 'JSX', lineComment: '//', blockComment: ['/*', '*/'] },
  ts: { id: 'js', label: 'TypeScript', lineComment: '//', blockComment: ['/*', '*/'] },
  mts: { id: 'js', label: 'TypeScript', lineComment: '//', blockComment: ['/*', '*/'] },
  cts: { id: 'js', label: 'TypeScript', lineComment: '//', blockComment: ['/*', '*/'] },
  tsx: { id: 'js', label: 'TSX', lineComment: '//', blockComment: ['/*', '*/'] },
  py: { id: 'python', label: 'Python', lineComment: '#', blockComment: null },
  pyi: { id: 'python', label: 'Python', lineComment: '#', blockComment: null },
  c: { id: 'c', label: 'C', lineComment: '//', blockComment: ['/*', '*/'] },
  h: { id: 'c', label: 'C/C++ Header', lineComment: '//', blockComment: ['/*', '*/'] },
  cpp: { id: 'c', label: 'C++', lineComment: '//', blockComment: ['/*', '*/'] },
  cc: { id: 'c', label: 'C++', lineComment: '//', blockComment: ['/*', '*/'] },
  cxx: { id: 'c', label: 'C++', lineComment: '//', blockComment: ['/*', '*/'] },
  hpp: { id: 'c', label: 'C++ Header', lineComment: '//', blockComment: ['/*', '*/'] },
  hh: { id: 'c', label: 'C++ Header', lineComment: '//', blockComment: ['/*', '*/'] },
  go: { id: 'go', label: 'Go', lineComment: '//', blockComment: ['/*', '*/'] },
  java: { id: 'java', label: 'Java', lineComment: '//', blockComment: ['/*', '*/'] },
  kt: { id: 'kotlin', label: 'Kotlin', lineComment: '//', blockComment: ['/*', '*/'], nestedBlock: true },
  kts: { id: 'kotlin', label: 'Kotlin', lineComment: '//', blockComment: ['/*', '*/'], nestedBlock: true },
  rb: { id: 'ruby', label: 'Ruby', lineComment: '#', blockComment: null },
  swift: { id: 'swift', label: 'Swift', lineComment: '//', blockComment: ['/*', '*/'], nestedBlock: true },
  lua: { id: 'lua', label: 'Lua', lineComment: '--', blockComment: ['--[[', ']]'] },
  zig: { id: 'zig', label: 'Zig', lineComment: '//', blockComment: null },
  sh: { id: 'shell', label: 'Shell', lineComment: '#', blockComment: null },
  bash: { id: 'shell', label: 'Bash', lineComment: '#', blockComment: null },
  zsh: { id: 'shell', label: 'Zsh', lineComment: '#', blockComment: null },
  fish: { id: 'shell', label: 'Fish', lineComment: '#', blockComment: null },
  nix: { id: 'shell', label: 'Nix', lineComment: '#', blockComment: ['/*', '*/'] },
  json: { id: 'json', label: 'JSON', lineComment: null, blockComment: null },
  jsonc: { id: 'json', label: 'JSONC', lineComment: '//', blockComment: ['/*', '*/'] },
  toml: { id: 'toml', label: 'TOML', lineComment: '#', blockComment: null },
  yml: { id: 'yaml', label: 'YAML', lineComment: '#', blockComment: null },
  yaml: { id: 'yaml', label: 'YAML', lineComment: '#', blockComment: null },
  ini: { id: 'toml', label: 'INI', lineComment: ';', blockComment: null },
  conf: { id: 'toml', label: 'Config', lineComment: '#', blockComment: null },
  cfg: { id: 'toml', label: 'Config', lineComment: '#', blockComment: null },
  css: { id: 'css', label: 'CSS', lineComment: null, blockComment: ['/*', '*/'] },
  scss: { id: 'css', label: 'SCSS', lineComment: '//', blockComment: ['/*', '*/'] },
  less: { id: 'css', label: 'LESS', lineComment: '//', blockComment: ['/*', '*/'] },
  html: { id: 'markup', label: 'HTML', lineComment: null, blockComment: ['<!--', '-->'] },
  htm: { id: 'markup', label: 'HTML', lineComment: null, blockComment: ['<!--', '-->'] },
  xml: { id: 'markup', label: 'XML', lineComment: null, blockComment: ['<!--', '-->'] },
  svg: { id: 'markup', label: 'SVG', lineComment: null, blockComment: ['<!--', '-->'] },
  md: { id: 'markdown', label: 'Markdown', lineComment: null, blockComment: null },
  markdown: { id: 'markdown', label: 'Markdown', lineComment: null, blockComment: null },
  mdx: { id: 'markdown', label: 'MDX', lineComment: null, blockComment: null },
  sql: { id: 'sql', label: 'SQL', lineComment: '--', blockComment: ['/*', '*/'] },
  diff: { id: 'diff', label: 'Diff', lineComment: null, blockComment: null },
  patch: { id: 'diff', label: 'Patch', lineComment: null, blockComment: null },
  proto: { id: 'proto', label: 'Protobuf', lineComment: '//', blockComment: ['/*', '*/'] },
  graphql: { id: 'graphql', label: 'GraphQL', lineComment: '#', blockComment: null },
  gql: { id: 'graphql', label: 'GraphQL', lineComment: '#', blockComment: null },
  csv: { id: 'plain', label: 'CSV', lineComment: null, blockComment: null },
  tsv: { id: 'plain', label: 'TSV', lineComment: null, blockComment: null },
  log: { id: 'plain', label: 'Log', lineComment: null, blockComment: null },
  txt: { id: 'plain', label: 'Plain Text', lineComment: null, blockComment: null },
};

const FENCE_ALIASES = {
  rust: EXT_LANG.rs,
  javascript: EXT_LANG.js,
  typescript: EXT_LANG.ts,
  python: EXT_LANG.py,
  golang: EXT_LANG.go,
  shell: EXT_LANG.sh,
  shellscript: EXT_LANG.sh,
  console: EXT_LANG.sh,
  dockerfile: EXT_LANG.sh,
  makefile: EXT_LANG.sh,
  'c++': EXT_LANG.cpp,
  cxx: EXT_LANG.cpp,
  kotlin: EXT_LANG.kt,
  ruby: EXT_LANG.rb,
  markdown: EXT_LANG.md,
  protobuf: EXT_LANG.proto,
};

export function stripLocationSuffix(path) {
  return String(path || '').replace(/(?::[0-9]+){1,2}$/, '');
}

export function isMarkdownPath(path) {
  const clean = stripLocationSuffix(path);
  return /\.(?:md|markdown|mdx)$/i.test(clean);
}

export function detectLanguageByFence(info) {
  const tag = String(info || '').trim().split(/[\s{,]/, 1)[0].toLowerCase();
  if (!tag) return null;
  if (Object.hasOwn(EXT_LANG, tag)) return EXT_LANG[tag];
  return Object.hasOwn(FENCE_ALIASES, tag) ? FENCE_ALIASES[tag] : null;
}

export function detectLanguage(path) {
  if (!path) return { id: 'plain', label: 'Plain Text', lineComment: null, blockComment: null };
  const clean = stripLocationSuffix(path);
  const base = clean.split('/').pop() || clean;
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
    if (Object.hasOwn(EXT_LANG, ext)) return EXT_LANG[ext];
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

function isLineLeadIndent(text, i) {
  let k = i - 1;
  while (k >= 0 && (text[k] === ' ' || text[k] === '\t')) k--;
  return k < 0 || text[k] === '\n';
}

function canStartJsRegex(text, i) {
  let k = i - 1;
  while (k >= 0 && (text[k] === ' ' || text[k] === '\t')) k--;
  if (k < 0) return true;
  const prev = text[k];
  if ('([{=,:;!?&|+-*%^~\n'.includes(prev)) return true;
  if (isIdentPart(prev)) {
    let s = k;
    while (s > 0 && isIdentPart(text[s - 1])) s--;
    const word = text.slice(s, k + 1);
    return word === 'return' || word === 'case' || word === 'throw' || word === 'typeof' || word === 'void' || word === 'in' || word === 'of';
  }
  return false;
}

function scanRustRawString(text, i) {
  let k = i;
  if (text[k] === 'b') k++;
  if (text[k] !== 'r') return -1;
  k++;
  let hashes = 0;
  while (k < text.length && text[k] === '#') { hashes++; k++; }
  if (text[k] !== '"') return -1;
  const close = '"' + '#'.repeat(hashes);
  const end = text.indexOf(close, k + 1);
  return end === -1 ? text.length : end + close.length;
}

// WebKit can stall wrapping a single line with tens of thousands of spans.
// Collapse dense runs after lexing, keeping multiline tokens and the syntax
// of surrounding lines intact. Search overlays use the original UTF-16 offsets.
const MAX_INLINE_TOKENS = 4096;
export function tokenizeSource(text, lang) {
  const tokens = sourceTokens(text, lang);
  if (tokens.length <= MAX_INLINE_TOKENS) return tokens;
  // Most large files contain many ordinary lines. Reuse the token list
  // until a dense run actually needs to be collapsed.
  let bounded = null, offset = 0;
  for (let i = 0; i < tokens.length;) {
    const start = i, from = offset;
    while (i < tokens.length && !tokens[i].text.includes('\n')) offset += tokens[i++].text.length;
    if (i - start > MAX_INLINE_TOKENS) {
      bounded ??= tokens.slice(0, start);
      bounded.push({kind: null, text: text.slice(from, offset)});
    } else if (bounded) {
      for (let j = start; j < i; j++) bounded.push(tokens[j]);
    }
    if (i < tokens.length) {
      const multiline = tokens[i++];
      bounded?.push(multiline);
      offset += multiline.text.length;
    }
  }
  return bounded ?? tokens;
}

// The outline and source view must agree on both edges of a fenced block.
function markdownFence(line) {
  const match = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
  return match && {char: match[1][0], length: match[1].length, info: line.slice(match[0].length).trim()};
}

function closesFence(open, candidate) {
  return candidate && !candidate.info && candidate.char === open.char && candidate.length >= open.length;
}

function markdownTokens(text) {
  const tokens = [];
  let fence = null, bodyStart = 0;
  function codeUntil(end) {
    if (end === bodyStart) return;
    const body = text.slice(bodyStart, end);
    const lang = detectLanguageByFence(fence.info);
    if (!lang || lang.id === 'markdown' || lang.id === 'plain') {
      tokens.push({kind: 'string', text: body});
      return;
    }
    // Scan the full body once. A comment or string can extend across lines,
    // but no unfinished construct can escape its closing Markdown fence.
    // The outer tokenizer applies the dense-line bound to the whole document.
    appendCodeTokens(body, lang, tokens);
  }

  for (let start = 0, next; start < text.length; start = next) {
    const lf = text.indexOf('\n', start);
    next = lf < 0 ? text.length : lf + 1;
    let end = lf < 0 ? next : lf;
    if (end > start && text[end - 1] === '\r') end--;
    if (fence && text[start] !== fence.char && text[start] !== ' ') continue;
    const line = text.slice(start, end);
    const marker = markdownFence(line);
    if (fence) {
      if (!closesFence(fence, marker)) continue;
      codeUntil(start);
      fence = null;
      tokens.push({kind: 'meta', text: line});
    } else if (marker) {
      fence = marker;
      bodyStart = next;
      tokens.push({kind: 'meta', text: line});
    } else if (line) {
      if (/^ {0,3}#{1,6}[ \t]/.test(line)) {
        tokens.push({kind: 'keyword', text: line});
      } else if (/^ {0,3}>/.test(line)) {
        tokens.push({kind: 'comment', text: line});
      } else if (/^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)) {
        tokens.push({kind: 'meta', text: line});
      } else {
        const list = /^ {0,3}(?:[-+*][ \t]+\[[ xX]\][ \t]+|(?:[-+*]|\d+[.)])[ \t]+)/.exec(line);
        if (list) tokens.push({kind: 'number', text: list[0]});
        const rest = list ? line.slice(list[0].length) : line;
        if (rest) tokens.push({kind: null, text: rest});
      }
    }
    if (end < next) tokens.push({kind: null, text: text.slice(end, next)});
  }
  if (fence) codeUntil(text.length);
  return tokens;
}

// Tokenize source into [{kind, text}] preserving every character verbatim.
function sourceTokens(text, lang) {
  if (!text || !lang || lang.id === 'plain') {
    return [{ kind: null, text }];
  }
  // Cap tokenizing work on huge snapshots for instant UI responsiveness.
  if (text.length > 300_000) {
    return [{ kind: null, text }];
  }
  if (lang.id === 'markdown') return markdownTokens(text);
  const tokens = [];
  appendCodeTokens(text, lang, tokens);
  return tokens;
}

function appendCodeTokens(text, lang, tokens) {
  if (lang.id === 'diff') {
    for (const part of text.split(/(\n)/)) {
      if (part === '\n' || part === '') {
        if (part) tokens.push({ kind: null, text: part });
      } else if (part.startsWith('+++') || part.startsWith('---') || part.startsWith('diff ') || part.startsWith('index ')) {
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
    return;
  }

  // Never merge the first code span into a preceding Markdown token.
  const start = tokens.length;
  const push = (kind, slice) => {
    if (!slice) return;
    const prev = tokens.length > start ? tokens[tokens.length - 1] : null;
    if (prev && prev.kind === kind) prev.text += slice;
    else tokens.push({ kind, text: slice });
  };
  if (lang.id === 'markup') return tokenizeMarkup(text, push);
  const kw = KEYWORDS[lang.id] || null;
  const lineComment = lang.lineComment;
  const blockStart = lang.blockComment?.[0] || null;
  const blockEnd = lang.blockComment?.[1] || null;
  const nestedBlock = !!lang.nestedBlock;
  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];

    // Block comment (before line comment so Lua --[[ wins over --)
    if (blockStart && text.startsWith(blockStart, i)) {
      let end = i + blockStart.length;
      if (nestedBlock) {
        let depth = 1;
        while (end < n && depth > 0) {
          if (text.startsWith(blockStart, end)) { depth++; end += blockStart.length; }
          else if (text.startsWith(blockEnd, end)) { depth--; end += blockEnd.length; }
          else end++;
        }
      } else {
        const close = text.indexOf(blockEnd, end);
        end = close === -1 ? n : close + blockEnd.length;
      }
      push('comment', text.slice(i, end));
      i = end;
      continue;
    }

    // Line comment (TOML/INI also allow # comments)
    if ((lineComment && text.startsWith(lineComment, i)) || (lang.id === 'toml' && ch === '#')) {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      push('comment', text.slice(i, end));
      i = end;
      continue;
    }

    // JS/TS regex literal (avoid confusing /pattern/ with // comments)
    if (lang.id === 'js' && ch === '/' && text[i + 1] !== '/' && text[i + 1] !== '*' && canStartJsRegex(text, i)) {
      let end = i + 1;
      let inClass = false;
      let closed = false;
      while (end < n && text[end] !== '\n') {
        const c = text[end];
        if (c === '\\') { end += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { end++; closed = true; break; }
        end++;
      }
      if (closed) {
        while (end < n && /[a-z]/i.test(text[end])) end++;
        push('string', text.slice(i, end));
        i = end;
        continue;
      }
    }

    // TOML / INI section headers [section]
    if (lang.id === 'toml' && ch === '[' && isLineLeadIndent(text, i)) {
      const nl = text.indexOf('\n', i);
      const end = text.indexOf(']', i);
      if (end !== -1 && (nl === -1 || end < nl)) {
        const doubleClose = text[end + 1] === ']' ? end + 2 : end + 1;
        push('meta', text.slice(i, doubleClose));
        i = doubleClose;
        continue;
      }
    }

    // Attributes / decorators / preprocessor (supports indented C preprocessor & Rust/Python/Java/Kotlin/Swift attrs)
    if ((lang.id === 'rust' && ch === '#' && (text[i + 1] === '[' || (text[i + 1] === '!' && text[i + 2] === '['))) ||
        ((lang.id === 'python' || lang.id === 'java' || lang.id === 'kotlin' || lang.id === 'swift') && ch === '@' && isLineLeadIndent(text, i)) ||
        (lang.id === 'c' && ch === '#' && isLineLeadIndent(text, i))) {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      push('meta', text.slice(i, end));
      i = end;
      continue;
    }

    // Rust raw strings r"..." / r#"..."# / br#"..."#
    if (lang.id === 'rust' && (ch === 'r' || (ch === 'b' && text[i + 1] === 'r'))) {
      const end = scanRustRawString(text, i);
      if (end !== -1) {
        push('string', text.slice(i, end));
        i = end;
        continue;
      }
    }

    // Python triple-quoted strings ("""...""" or '''...''')
    if (lang.id === 'python' && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const triple = text.slice(i, i + 3);
      let end = i + 3;
      while (end < n) {
        if (text[end] === '\\') { end += 2; continue; }
        if (text.startsWith(triple, end)) { end += 3; break; }
        end++;
      }
      push('string', text.slice(i, Math.min(end, n)));
      i = Math.min(end, n);
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || ((lang.id === 'js' || lang.id === 'go' || lang.id === 'shell') && ch === '`')) {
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
        if (c === '\\' && quote !== '`') {
          end += 2;
          continue;
        }
        if (c === '\\' && lang.id === 'js' && quote === '`') {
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

    // CSS custom properties (--var-name)
    if (lang.id === 'css' && ch === '-' && text[i + 1] === '-' && i + 2 < n && isIdentPart(text[i + 2])) {
      let end = i + 2;
      while (end < n && (isIdentPart(text[end]) || text[end] === '-')) end++;
      push('meta', text.slice(i, end));
      i = end;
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
}

function tokenizeMarkup(text, push) {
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
    if (text[i] === '<' && i + 1 < n && /[A-Za-z/!?]/.test(text[i + 1])) {
      // Quote-aware scan for closing '>' so '>' inside attribute strings does not end the tag early.
      let end = i + 1;
      let quote = null;
      while (end < n) {
        const c = text[end];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          break;
        }
        end++;
      }
      if (end >= n) {
        push(null, text.slice(i));
        break;
      }
      const tagText = text.slice(i, end + 1);
      let j = 0;
      const m = tagText.length;
      const nameMatch = /^<\/?[!?]?[A-Za-z0-9:_-]+/.exec(tagText);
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
    let next = text.indexOf('<', i + 1);
    if (next === -1) next = n;
    push(null, text.slice(i, next));
    i = next;
  }
}

const MAX_OUTLINE_ITEMS = 160;

// Reading and Outline use the same source line and label. Strip closing
// hashes separately so a long run of interior spaces is only scanned once.
export function markdownHeading(line) {
  const heading = /^ {0,3}(#{1,6})[ \t]+([^\n]+)$/.exec(line);
  if (!heading) return null;
  const label = heading[2].trim().replace(/[ \t]#+$/, '').trimEnd();
  return {level: heading[1].length, label};
}

// Extract headings (Markdown) or top-level symbols/sections (code/config) with 1-based line numbers.
export function extractOutline(text, lang) {
  if (!text || !lang) return [];
  const lines = text.split(/\r?\n/);
  const items = [];
  if (lang.id === 'markdown') {
    let fence = null;
    for (let i = 0; i < lines.length && items.length < MAX_OUTLINE_ITEMS; i++) {
      const line = lines[i];
      const marker = markdownFence(line);
      if (fence) {
        if (closesFence(fence, marker)) fence = null;
      } else if (marker) {
        fence = marker;
      } else {
        const heading = markdownHeading(line);
        if (heading) items.push({line: i + 1, ...heading, kind: 'heading'});
      }
    }
    return items;
  }
  for (let i = 0; i < lines.length && items.length < MAX_OUTLINE_ITEMS; i++) {
    const line = lines[i];
    if (!line || line.length > 320) continue;
    let m = null;
    if (lang.id === 'rust') {
      m = /^\s{0,4}(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(fn|struct|enum|trait|impl|mod|type)\s+([A-Za-z_][A-Za-z0-9_<>:]*)/.exec(line);
      if (m) items.push({ line: i + 1, level: line.startsWith(' ') || line.startsWith('\t') ? 2 : 1, label: `${m[1]} ${m[2]}`, kind: m[1] });
    } else if (lang.id === 'js') {
      m = /^\s{0,4}(?:export\s+(?:default\s+)?)?(?:async\s+)?(function|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line)
        || /^\s{0,4}(?:export\s+)?(const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.exec(line);
      if (m) items.push({ line: i + 1, level: line.startsWith(' ') || line.startsWith('\t') ? 2 : 1, label: `${m[1]} ${m[2]}`, kind: m[1] });
    } else if (lang.id === 'python') {
      m = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m && m[1].length <= 4) items.push({ line: i + 1, level: m[1].length > 0 ? 2 : 1, label: `${m[2]} ${m[3]}`, kind: m[2] });
    } else if (lang.id === 'go') {
      m = /^(func|type)\s+(?:\([^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) items.push({ line: i + 1, level: 1, label: `${m[1]} ${m[2]}`, kind: m[1] });
    } else if (lang.id === 'c' || lang.id === 'java' || lang.id === 'kotlin' || lang.id === 'swift' || lang.id === 'zig' || lang.id === 'ruby') {
      m = /^\s{0,4}(?:pub\s+|public\s+|private\s+|protected\s+|internal\s+|static\s+|final\s+|open\s+|data\s+|sealed\s+|async\s+)*(class|struct|enum|interface|protocol|record|module|def|fun|func|fn)\s+([A-Za-z_][A-Za-z0-9_?!]*)/.exec(line);
      if (m) items.push({ line: i + 1, level: line.startsWith(' ') || line.startsWith('\t') ? 2 : 1, label: `${m[1]} ${m[2]}`, kind: m[1] });
    } else if (lang.id === 'toml') {
      m = /^\s*(\[\[?[^\]\n]+\]\]?)\s*$/.exec(line);
      if (m) items.push({ line: i + 1, level: m[1].startsWith('[[') ? 2 : 1, label: m[1], kind: 'section' });
    } else if (lang.id === 'yaml') {
      m = /^([A-Za-z0-9_.-]+):(?:\s|$)/.exec(line);
      if (m) items.push({ line: i + 1, level: 1, label: m[1], kind: 'key' });
    } else if (lang.id === 'shell') {
      m = /^(?:function\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*\(\s*\)\s*\{?/.exec(line);
      if (m) items.push({ line: i + 1, level: 1, label: `${m[1]}()`, kind: 'fn' });
    } else if (lang.id === 'proto') {
      m = /^\s{0,4}(message|enum|service|rpc)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) items.push({ line: i + 1, level: m[1] === 'rpc' ? 2 : 1, label: `${m[1]} ${m[2]}`, kind: m[1] });
    }
  }
  return items;
}

export function renderHighlightedSource(document, container, text, lang, hits = [], activeMatch = -1, precomputedTokens = null) {
  if (!container?.replaceChildren) return;
  const tokens = precomputedTokens || tokenizeSource(text, lang);
  // Build flat DOM nodes with hit overlays when search hits exist.
  const nodes = [];
  const fragments = [];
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
      // A single match can cross several syntax tokens.
      (fragments[hi] ??= []).push(mark);
      nodes.push(mark);
      cursor = matchEnd;
    }
  }
  // Even a 128 KiB file can have 131072 tokens. Bound argument counts
  // while still swapping the entire highlighted layer in a single update.
  const batch = 16384;
  if (nodes.length <= batch) container.replaceChildren(...nodes);
  else {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < nodes.length; i += batch) fragment.append(...nodes.slice(i, i + batch));
    container.replaceChildren(fragment);
  }
  return next => {
    if (next === activeMatch) return;
    for (const mark of fragments[activeMatch] ?? []) mark.className = 'preview-hit';
    for (const mark of fragments[next] ?? []) mark.className = 'preview-hit preview-hit-active';
    activeMatch = next;
  };
}
