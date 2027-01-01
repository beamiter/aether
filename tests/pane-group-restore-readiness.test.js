import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {decodeWorkspaceTree} from '../web/workspace-persistence.js';

const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const start = app.indexOf('async function restoreWorkspace(checkpoint){');
assert.ok(start >= 0);
const restoreSource = app.slice(start, app.indexOf('\n}\n', start) + 3);
const savedLocal = index => 'abcd'[index].repeat(32);
const savedSsh = 'e'.repeat(32);
const fixture = fileURLToPath(new URL('../scripts/test-pane-groups-webkit.py', import.meta.url));
const pythonMissing = spawnSync('python3', ['--version']).error?.code === 'ENOENT';
const options = {timeout: 2000, skip: pythonMissing && 'Native WebKit fixture requires Python 3'};
function ready(snapshot) {
  // Execute the fixture's actual pure predicate without importing its native
  // SSH/WebDriver setup or maintaining a second copy of the readiness rule.
  return JSON.parse(execFileSync('python3', ['-c', `
import ast,json,sys
from pathlib import Path
file=sys.argv[1]
node=next(n for n in ast.parse(Path(file).read_text()).body if isinstance(n,ast.FunctionDef) and n.name=='restored_groups_ready')
namespace={}
exec(compile(ast.Module(body=[node],type_ignores=[]),file,'exec'),namespace)
print(json.dumps(namespace[node.name](json.load(sys.stdin),'group-b')))
`, fixture], {input: JSON.stringify(snapshot), encoding: 'utf8'}));
}
const oldReady = state => state.groups.length === 3 && state.locals.length === 4 && state.remotes.length === 1;
async function restoreAtRemoteReceipt({dropMetadata = false} = {}) {
  let receiptEntered, finishReceipt;
  const entered = new Promise(resolve => {receiptEntered = resolve;});
  const confirmed = new Promise(resolve => {finishReceipt = resolve;});
  const restoreLayout = {disabled: false};
  const context = {
    document: {activeElement: restoreLayout}, restoreLayout, owner: null, localTabEpochs: new Set(),
    mixedRestoreInProgress: null, protectSavedLayout: false, restoringPrivateTitles: false,
    workspaceLocalIds: new Map(), sshTabsById: new Map(), localStream: null, status: {textContent: ''},
    groups: [], activeKey: null, recorded: false,
    rememberSshView(id, destination, attachment) {
      const record = {id, destination, attachment, button: {textContent: ''}};
      context.sshTabsById.set(id, record); return record;
    },
    async restoreLocalSavedLayout() {
      for (const key of [11, 12, 13, 14]) context.localTabEpochs.add(key);
      context.groups = ['temporary-a', 'temporary-b', 'temporary-c'].map(id => ({id, metadata: {}}));
      return true;
    },
    orderedLocalTabs: () => [...context.localTabEpochs],
    async parkCurrentTerminalView() {},
    async invoke(command, {action}) {
      assert.equal(command, 'ssh_terminal'); assert.equal(action.operation, 'restore_view');
      return {view_id: savedSsh, destination: 'Fixture SSH', response: {owner: {}}};
    },
    acceptOwner: value => value,
    async showManagedSsh(response) {
      assert.equal(response.input_allowed, false);
      context.owner = {}; context.activeKey = `remote:${savedSsh}`;
      // Actual showManagedSsh paints its restored read-only view before
      // awaiting confirmSnapshot. Hold that native receipt boundary.
      receiptEntered(); await confirmed;
    },
    removeSshView: id => context.sshTabsById.delete(id),
    workspacePaneKeys: {remote: id => `remote:${id}`, view: () => null},
    activePaneKey: () => context.activeKey,
    async focusLocalView(key) {context.activeKey = key;},
    decodeWorkspaceTree: null,
    paneGroups: {
      restore(group) {
        if (context.groups[0]?.id.startsWith('temporary-')) context.groups = [];
        context.groups.push({...group, metadata: dropMetadata ? {} : group.metadata});
      },
    },
    showPaneGroup() {}, renderSplit() {}, renderLocalTabs() {}, renderSavedLayout() {},
    recordLocalLayout() {context.recorded = true;},
  };
  const checkpoint = {
    version: 2, local: {tabs: [0, 1, 2, 3].map(index => ({shell: 'jsh', presentation: 'chat',
      paneId: savedLocal(index), cwd: '/tmp/fixture', geometry: {rows: 24, cols: 80}})), active: 0, split: false, panes: []},
    activeGroup: 'group-a',
    views: [0, 1, 2, 3].map(localIndex => ({id: savedLocal(localIndex), kind: 'local', localIndex}))
      .concat({id: savedSsh, kind: 'ssh', catalogId: 'f'.repeat(32)}),
    groups: [
      {id: 'group-a', active: savedSsh, metadata: {}, tree: {arrangement: 'columns', share: 350,
        first: {viewId: savedLocal(0)}, second: {viewId: savedSsh}}},
      {id: 'group-b', active: savedLocal(1), metadata: {title: 'Release panes', marked: true},
        tree: {arrangement: 'rows', share: 600, first: {viewId: savedLocal(1)}, second: {viewId: savedLocal(2)}}},
      {id: 'group-c', active: savedLocal(3), metadata: {}, tree: {viewId: savedLocal(3)}},
    ],
  };
  context.decodeWorkspaceTree = decodeWorkspaceTree;
  const restore = vm.runInNewContext(`(${restoreSource})`, context);
  const completed = restore(checkpoint);
  await entered;
  const snapshot = () => ({
    groups: context.groups.map(group => ({id: group.id,
      text: `${group.metadata.title ?? 'Temporary pane group'}${group.metadata.marked ? ' ★' : ''}`})),
    locals: [...context.localTabEpochs], remotes: [...context.sshTabsById.keys()],
  });
  return {context, snapshot, completed, finishReceipt};
}

test('actual restoreWorkspace exposes complete counts before committing saved group metadata', options, async () => {
  const run = await restoreAtRemoteReceipt();
  assert.equal(oldReady(run.snapshot()), true, 'the former fixture can advance before the restored SSH snapshot is confirmed');
  assert.equal(ready(run.snapshot()), false, 'the exact marked group has not been restored yet');
  assert.equal(run.context.recorded, false);
  assert.equal(run.context.mixedRestoreInProgress.focusSource, run.context.restoreLayout);
  run.finishReceipt(); await run.completed;
  assert.equal(ready(run.snapshot()), true);
  assert.equal(run.context.protectSavedLayout, false);
  assert.equal(run.context.mixedRestoreInProgress, null);
  assert.equal(run.context.status.textContent, 'Restored saved workspace. SSH terminals are read only.');
});

test('permanent metadata loss still fails the same fixture readiness requirement', options, async () => {
  const run = await restoreAtRemoteReceipt({dropMetadata: true});
  run.finishReceipt(); await run.completed;
  assert.equal(oldReady(run.snapshot()), true);
  assert.equal(ready(run.snapshot()), false);
});
