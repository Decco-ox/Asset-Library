'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { seed, approved } = require('../tools/seed.cjs');
const { Library } = require('../src/core/library.cjs');
const { hash, legacyLocations } = require('../src/core/files.cjs');

test('Hart House is a single asset with two exportable revisions in a new, separate library', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-library-sample-'));
  t.diagnostic('Disposable test folder: ' + parent);
  const root = path.join(parent, 'Library');
  const { id, verified } = await seed(root);
  assert.equal(verified, 6);
  const marker = fs.readFileSync(path.join(root, 'library.json'));
  await assert.rejects(seed(root), /existing library/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'library.json')), marker);
  await assert.rejects(seed(path.resolve(__dirname, '..', 'Library')), /outside the source tree/);

  let lib = new Library(root);
  t.after(() => lib.close());
  const { rows, total } = lib.browse({ query: 'Hart House' });
  assert.equal(total, 1);
  assert.equal(rows[0].name, 'Hart House');
  assert.equal(rows[0].id, id);
  assert.equal(rows[0].ext, 'blend');
  assert.equal(rows[0].versions, 2);
  assert(rows[0].thumb && rows[0].canPreview);
  const { history } = lib.detail(id);
  assert.deepEqual(history.map(r => r.ext), ['fbx', 'blend']);
  assert.equal(history[0].base, history[1].id);
  for (const rev of history) {
    const entry = lib.revision(id, rev.id);
    assert.equal(entry.info.meshes, 171);
    assert.equal(entry.info.materials, 28);
    assert.equal(lib.detail(id, rev.id).edges.length, 0);
    const result = await lib.exportPackage(id, rev.id, parent);
    assert.equal(hash(fs.readFileSync(result.file)), approved[rev.entry]);
    assert.deepEqual(fs.readdirSync(path.dirname(result.file)), [rev.entry]);
  }
  const edit = value => lib.edit({ id, generation: lib.asset(id).generation, action: 'archive', value });
  edit(true);
  lib.close();
  lib = new Library(root);
  assert.equal(lib.browse().total, 0);
  assert.equal(lib.browse({ scope: 'archived' }).total, 1);
  edit(false);
  assert.equal(lib.browse().total, 1);
  assert.equal(lib.overview().counts.archived, 0);
  assert.deepEqual(lib.detail(id).history, history);
  const check = await lib.audit();
  assert.equal(check.count + check.unreferenced, 0);
});

test('Legacy application guards cover every drive letter', { skip: process.platform !== 'win32' }, () => {
  const entries = legacyLocations(process.cwd());
  assert.equal(new Set(entries).size, 26);
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') assert(entries.includes(letter + ':\\Asset Library'));
});
