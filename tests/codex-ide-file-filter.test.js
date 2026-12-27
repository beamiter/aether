import test from 'node:test';
import assert from 'node:assert/strict';
import {conversationFileFilter} from '../web/codex-ide-file-filter.js';

test('file patterns distinguish root paths, basenames, directory boundaries and excluded trees', () => {
  const files = ['lib.rs', 'src/lib.rs', 'src/ui/lib.rs', 'other/src/lib.rs', 'src/ui/vendor/lib.rs',
    'src/vendor.rs', 'vendor', 'vendor/lib.rs', 'src/文档.md', 'src/new/.hidden.rs'];
  const find = query => files.filter(conversationFileFilter('glob:' + query).accepts);
  assert.deepEqual(find('./*.rs'), ['lib.rs']);
  assert.deepEqual(find('src/*.rs'), ['src/lib.rs', 'src/vendor.rs']);
  assert.deepEqual(find('src/**/lib.rs'), ['src/lib.rs', 'src/ui/lib.rs', 'src/ui/vendor/lib.rs']);
  assert.deepEqual(find('!**/vendor/**'), files.filter(path => !path.includes('vendor/')));
  assert.deepEqual(find('src/'), files.filter(path => path.startsWith('src/')));
  assert.deepEqual(find('!src/ui/**,*.rs,*.md,!**/vendor/**'),
    ['lib.rs', 'src/lib.rs', 'other/src/lib.rs', 'src/vendor.rs', 'src/文档.md', 'src/new/.hidden.rs']);
  assert.deepEqual(find('**/src/**/ui/*'), ['src/ui/lib.rs']);
  assert.deepEqual(find('**/src/**/lib.rs'), ['src/lib.rs', 'src/ui/lib.rs', 'other/src/lib.rs', 'src/ui/vendor/lib.rs']);
});

test('wildcards count Unicode code points, respect punctuation and retry a repeated prefix', () => {
  const paths = ['[a].js', 'a.js', '🦊.js', '👀👀.js', '📂  abc/测试  示例.js', 'b/c/ab/d/ac/c/ab/x/ac/汉字.js'];
  const find = query => paths.filter(conversationFileFilter(query).accepts);
  assert.deepEqual(find('glob:[a].js'), ['[a].js']);
  assert.deepEqual(find('路径：?.js，！a.js'), ['🦊.js']);
  assert.deepEqual(find('glob:**/c/a?/**/a?/**/??.js'), [paths[5]]);
  assert.deepEqual(find('路径：「📂  */测试  *.js、*👀.js」 说明'), [paths[3], paths[4]]);
  assert.deepEqual(find('glob:*a*b*c*xyz'), []);
  const long = conversationFileFilter('glob:***' + '?'.repeat(95) + '***a?c***');
  assert(long.accepts('🦊'.repeat(95) + 'abc'));
  assert(!long.accepts('🦊'.repeat(94) + 'abc'));
  assert(long.accepts('🦊'.repeat(95) + 'aacabcde'));
  assert(!conversationFileFilter('glob:' + '*a'.repeat(200) + 'b').accepts('a'.repeat(4000)));
});

test('plain searches stay literal and a glob accepts an optional phrase', () => {
  for (const term of ['?', '*', 'x*.rs', 'a glob:*.js', 'glob', 'globbed:foo']) {
    assert.deepEqual(conversationFileFilter(term), {term});
  }
  assert.deepEqual(conversationFileFilter('\\glob:*.js'), {term:'glob:*.js'});
  assert.equal(conversationFileFilter('glob:*.rs   log  in').term, 'log  in');
  assert.equal(conversationFileFilter('路径：“my docs/**”   核对').term, '核对');
});

test('incomplete, absolute, or excess patterns do not turn exclusions into a broad match', () => {
  for (const query of ['', '!', 'a,', 'a,,b', '../a', 'a,!./../bad', 'a,!/root', 'a,!bad//path',
    '!a\\b', 'a,!.', 'a,!..', 'a,!x:8', '"a', '「a」extra', '""', Array(17).fill('!b').join(','), 'a'.repeat(508)]) {
    const result = conversationFileFilter('glob:' + query);
    assert(result.error, query);
    assert(!result.accepts('a'), query);
  }
});
