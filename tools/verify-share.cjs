'use strict';
// Offline check for this specific release. Deliberately fails on unreviewed changes.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const manifest = 'SHA256SUMS';
const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' });
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const fail = message => { throw new Error(message); };

function read(rel) {
  if (!/^[a-zA-Z0-9_. -]+(\/[a-zA-Z0-9_. -]+)*$/.test(rel)) fail('Unsafe file name');
  let file = root;
  for (const part of rel.split('/')) {
    if (part === '.' || part === '..' || part.toLowerCase() === '.git') fail('Unexpected path component');
    file = path.join(file, part);
    if (fs.lstatSync(file).isSymbolicLink()) fail('Linked path: ' + rel);
  }
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 20000000) fail('Unexpected file type or size: ' + rel);
  return fs.readFileSync(file);
}
function listFiles(dir = '') {
  const paths = [];
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (!dir && item.name === '.git' && item.isDirectory()) continue;
    const rel = dir ? dir + '/' + item.name : item.name;
    if (item.isDirectory()) paths.push(...listFiles(rel));
    else if (item.isFile()) paths.push(rel);
    else fail('Unexpected link or special file: ' + rel);
  }
  return paths;
}
function stagedBlobs() {
  const top = git('rev-parse', '--show-toplevel').trim();
  if (path.relative(root, top)) fail('Run from a separate repository rooted at this folder');
  const entries = new Map();
  for (const line of git('ls-files', '--stage', '-z').split('\0').filter(Boolean)) {
    const match = /^100644 ([0-9a-f]{40}|[0-9a-f]{64}) 0\t(.+)$/.exec(line);
    if (!match || entries.has(match[2])) fail('Unexpected mode, duplicate or unmerged staged path');
    entries.set(match[2], match[1]);
  }
  return entries;
}
function main() {
  const staged = process.argv[2] === '--staged';
  if (process.argv.length !== (staged ? 3 : 2)) fail('Usage: node tools/verify-share.cjs [--staged]');
  const manifestBytes = read(manifest);
  const files = new Map([[manifest, sha(manifestBytes)]]);
  for (const line of manifestBytes.toString('utf8').trimEnd().split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!m || files.has(m[2])) fail('Invalid or duplicate manifest entry');
    files.set(m[2], m[1]);
  }
  const index = staged ? stagedBlobs() : null;
  const actual = staged ? [...index.keys()] : listFiles();
  for (const rel of actual) if (!files.has(rel)) fail('Unexpected file: ' + rel);
  if (actual.length !== files.size) fail('Files are missing. Compare against the release list.');
  const samples = [...files.keys()].filter(s => s.startsWith('samples/')).sort();
  assert.deepEqual(samples, ['HartHouse.blend', 'HartHouse.fbx', 'preview.glb', 'thumbnail.png']
    .map(f => 'samples/hart-house/' + f).sort(), 'Sample list differs');
  for (const [rel, expected] of files) {
    const data = read(rel);
    if (sha(data) !== expected) fail('File differs from release: ' + rel);
    if (staged) {
      const oid = index.get(rel);
      const id = crypto.createHash(oid.length === 40 ? 'sha1' : 'sha256')
        .update('blob ' + data.length + '\0').update(data).digest('hex');
      if (id !== oid) fail('Staged contents differ: ' + rel);
    }
  }
  console.log('Verified ' + files.size + ' files in the ' + (staged ? 'Git index' : 'release folder') +
    '. One sample: Hart House. No upload performed.');
}
try { main(); } catch (error) {
  console.error('Share check failed. ' + error.message);
  process.exitCode = 1;
}
