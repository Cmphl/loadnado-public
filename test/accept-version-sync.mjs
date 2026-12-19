// The public label, desktop package and lockfile must describe the same version.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../js/version.js';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const pkg = read('../desktop/package.json');
const lock = read('../desktop/package-lock.json');

assert.equal(APP_VERSION, `${pkg.version} Public Edition`);
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[''].version, pkg.version);
assert.equal(lock.packages[''].name, pkg.name);
assert.equal(lock.packages[''].license, pkg.license);
console.log('OK — public edition version and metadata agree');
