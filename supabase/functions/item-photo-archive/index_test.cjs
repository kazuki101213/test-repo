const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('../../../node_modules/typescript');
const source = fs.readFileSync(__dirname + '/index.ts', 'utf8').replace('if (import.meta.main) Deno.serve(handler);', '');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled)(() => ({ createClient: () => null }), loaded, loaded.exports);
const { archiveBatch } = loaded.exports;

const rows = [
  { id: 'a', item_id: 'i1', storage_path: '1/a.jpg', drive_file_id: 'da', serial: '1', size_bytes: 100 },
  { id: 'b', item_id: 'i1', storage_path: '1/b.jpg', drive_file_id: 'db', serial: '1', size_bytes: 200 },
  { id: 'c', item_id: 'i2', storage_path: '2/c.jpg', drive_file_id: 'dc', serial: '2', size_bytes: 300 },
  { id: 'd', item_id: 'i3', storage_path: '3/d.jpg', drive_file_id: 'dd', serial: '3', size_bytes: 400 },
  { id: 'e', item_id: 'i4', storage_path: '4/e.jpg', drive_file_id: 'de', serial: '4', size_bytes: 500 },
];
function deps(log) {
  return {
    candidates: async () => rows,
    driveFile: async id => id === 'dc' ? { exists: false, size: null } : id === 'dd' ? { exists: true, size: 1 } : { exists: true, size: null },
    mark: async id => { log.push('mark:' + id); return id !== 'b'; },
    unmark: async id => { log.push('unmark:' + id); },
    remove: async path => { log.push('remove:' + path); return path !== '4/e.jpg'; },
  };
}

test('A dry run lists photos per serial and changes nothing', async () => {
  const log = [];
  const result = await archiveBatch(deps(log), 100, true);
  assert.deepEqual(log, []);
  assert.equal(result.archived, 0);
  assert.equal(result.bytes, 1500);
  assert.deepEqual(result.items, [{ serial: '1', photos: 2, bytes: 300 }, { serial: '2', photos: 1, bytes: 300 }, { serial: '3', photos: 1, bytes: 400 }, { serial: '4', photos: 1, bytes: 500 }]);
});

test('A photo leaves Storage only when its Google Drive copy is confirmed, and failures are undone', async () => {
  const log = [];
  const result = await archiveBatch(deps(log), 100, false);
  // a: archived. b: conditions changed (not marked). c: missing in Drive. d: Drive size differs. e: removal failed → unmarked.
  assert.deepEqual(log, ['mark:a', 'remove:1/a.jpg', 'mark:b', 'mark:e', 'remove:4/e.jpg', 'unmark:e']);
  assert.equal(result.archived, 1);
  assert.equal(result.bytes, 100);
  assert.equal(result.skipped, 3);
  assert.equal(result.failed, 1);
});
