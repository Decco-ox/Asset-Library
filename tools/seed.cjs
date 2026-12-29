'use strict';
// Build a new catalogue through the application's normal import and verification pipeline.
const assert = require('node:assert/strict');
const { Library } = require('../src/core/library.cjs');
const { fs, path, hash, resolveChecked, stamp, inside } = require('../src/core/files.cjs');
const { discover } = require('../src/core/resolver.cjs');
const project = path.resolve(__dirname, '..');
const sample = path.join(project, 'samples', 'hart-house');
const approved = Object.freeze({
  'HartHouse.blend': '5303adbb48e63872ff7e96baf85792c7d139835357e02e52f6e98eb1a99ac447',
  'HartHouse.fbx': '3478b997d2176826db22cf70c1ac0e25edfc5ea2af8add0a181459a2dd7c1f2a',
  'preview.glb': '1919492ea12ee4fb79a68b3132d9ebc2fe857bd1043cd147188e15b9d8ce80c3',
  'thumbnail.png': '575bc292f26fe2d2eb2152f6dcca7d6a57e7733380b57c4d8fbb69c8c9ea8df3'
});

function checkSample() {
  resolveChecked(sample, 'dir');
  assert.deepEqual(fs.readdirSync(sample).sort(), Object.keys(approved).sort(), 'Unexpected sample contents');
  for (const [name, expected] of Object.entries(approved)) {
    const file = resolveChecked(path.join(sample, name), 'file');
    assert(fs.statSync(file).size < 20000000, 'Unexpected sample size');
    assert.equal(hash(fs.readFileSync(file)), expected, 'Sample changed: ' + name);
  }
}

async function seed(destination) {
  assert(destination && path.isAbsolute(destination), 'Supply the full path of a new library');
  const root = path.resolve(destination);
  assert(!inside(project, root), 'The sample library belongs outside the source tree');
  resolveChecked(path.dirname(root), 'dir');
  assert(!fs.existsSync(root), 'Refusing to open or replace an existing library');
  checkSample();
  const preview = await discover(path.join(sample, 'preview.glb'));
  assert(preview.info.playable && preview.info.validation?.errors === 0 && preview.files.length === 1);
  const aux = Object.entries({ 'preview.glb': 'preview', 'thumbnail.png': 'thumb' }).map(([name, role]) => {
    const src = path.join(sample, name);
    return { src, role, rel: '_derived/' + name, ...stamp(src) };
  });
  Library.init(root);
  const lib = new Library(root);
  try {
    const native = await lib.ingest(path.join(sample, 'HartHouse.blend'), {
      name: 'Hart House', label: 'Blender scene', folder: 'c0', aux,
      metadata: { tags: 'architecture, timber frame, sample',
        notes: 'Explore the timber-framed hall in the 3D preview. History includes an FBX exchange version. The native Blender scene retains the lights and cameras.' }
    });
    assert.equal(native.state, 'complete');
    const exchange = await lib.ingest(path.join(sample, 'HartHouse.fbx'), {
      asset: native.id, base: native.rev, label: 'FBX exchange', makeCurrent: false, aux
    });
    const detail = lib.detail(native.id);
    assert.equal(detail.asset.current, native.rev);
    assert.equal(detail.history.length, 2);
    assert.equal(lib.revision(native.id, exchange.rev).base, native.rev);
    for (const revision of [native.rev, exchange.rev]) {
      const members = lib.members(revision);
      assert.deepEqual(members.map(m => m.role).sort(), ['entry', 'preview', 'thumb']);
      for (const member of members) assert.equal(member.hash, approved[path.basename(member.rel)]);
    }
    const { counts } = lib.overview();
    assert.equal(counts.total, 1);
    assert.equal(counts.archived, 0);
    assert.equal(counts.revisions, 2);
    const audit = await lib.audit();
    assert.equal(audit.count + audit.unreferenced, 0);
    assert.equal(audit.files, 6); // Four payloads and two sealed manifests.
    return { name: 'Hart House', id: native.id, counts, verified: audit.files };
  } finally {
    await lib.queue;
    lib.close();
  }
}

module.exports = { seed, approved, checkSample };
if (require.main === module) {
  seed(process.argv[2]).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
