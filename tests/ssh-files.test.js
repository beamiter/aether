import assert from 'node:assert/strict';
import test from 'node:test';
import {projectRelative} from '../web/ssh-files.js';

test('remote path navigation accepts exact paths within the selected project', () => {
  assert.equal(projectRelative('/home/project', '/home/project/'), '');
  assert.equal(projectRelative('/home/project', '/home/project/my folder/中文/'), 'my folder/中文');
  assert.equal(projectRelative('/', '/target/'), 'target');
  for (const value of ['/home/project-other', '/home/project/../home', '/home/project//',
    '/home/project/a//b', '/home/project/.', '/home/project/a\u202eb', 'home/project/a']) {
    assert.throws(() => projectRelative('/home/project', value), /Choose/);
  }
});
