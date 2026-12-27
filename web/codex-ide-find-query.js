import {compileLiteral} from './file-preview-source.js';
import {parseQuestionQuery} from './codex-ide-navigation.js';

// Match the kinds advertised by the loaded entries. Never infer commands
// from formatted text: a grouped activity can contain several kinds of tool.
const types = new Map();
function type(names, test) {
  for (const name of names) types.set(name, test);
}
type(['question', 'user', '问题', '提问'], row => row.kind === 'user' && row.id > 0);
type(['reply', 'assistant', '回复'], row => row.kind === 'assistant');
type(['plan', '计划'], row => row.kind === 'assistant' && row.itemType === 'plan');
type(['activity', '活动'], row => row.kind === 'activity');
type(['command', '命令'], row => row.kind === 'activity' && row.itemType === 'commandExecution');
type(['change', 'changes', '变更'], row => row.kind === 'activity' && row.itemType === 'fileChange');
type(['group', '分组'], row => row.kind === 'activity' && row.itemType === 'activityGroup');
type(['notice', '通知'], row => row.kind === 'notice' || row.kind === 'status');

const quotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['『', '』']]);
const field = /^(-?)(in|类型|has|含)[:：]/iu;

// Only consume explicit leading filters. Keep the rest as a single literal
// phrase, including spaces and anything resembling another operator.
export function conversationQuery(value, {matchCase, wholeWord} = {}) {
  if (value.length > 512) return {error:'Query too long'};
  const {bounds, needle} = parseQuestionQuery(value);
  const kinds = [], phrases = [];
  let text = needle, anchor = null;
  for (;;) {
    const prefix = text.match(field);
    if (!prefix) break;
    if (kinds.length + phrases.length >= 16) return {error:'Max 16 filters'};
    const [, negative, name] = prefix;
    const rest = text.slice(prefix[0].length);
    const close = quotes.get(rest[0]);
    const end = close ? rest.indexOf(close, 1) : rest.match(/^\S*/u)[0].length;
    if (close && (end < 0 || (end + 1 < rest.length && !/\s/u.test(rest[end + 1]))))
      return {error:'Check quotes'};
    const term = rest.slice(close ? 1 : 0, end);
    if (!term.trim()) return {error:'Enter a value'};
    text = rest.slice(close ? end + 1 : end).trimStart();
    if (name === '类型' || name.toLowerCase() === 'in') {
      const choices = term.toLowerCase().split(/[,，、]/u).map(key => types.get(key.trim()));
      if (choices.includes(undefined)) return {error:'Unknown type'};
      kinds.push(row => choices.some(test => test(row)) !== !!negative);
    } else {
      const {pattern} = compileLiteral(term, {matchCase, wholeWord, global:false});
      phrases.push(blocks => blocks.some(block => pattern.test(block)) !== !!negative);
      if (!negative && !anchor) anchor = pattern;
    }
  }
  if (text.startsWith('\\') && field.test(text.slice(1))) text = text.slice(1);
  // Without a trailing phrase, visit one anchor per message. Prefer the
  // first required phrase so deep command output is actually brought into view.
  const literal = text ? compileLiteral(text, {matchCase, wholeWord}) : {pattern:anchor ?? /\S{1,24}/u};
  return {bounds, kinds, phrases, ...literal};
}
