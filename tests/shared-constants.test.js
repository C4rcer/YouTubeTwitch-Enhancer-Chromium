/* eslint-env node */
'use strict';

// The content scripts keep their own copies of a few shared values (they run without
// common.js): these checks fail when a copy drifts from the source.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../src/feature-core.js');

const src = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const files = fs.readdirSync(path.join(__dirname, '..', 'src')).filter(name => name.endsWith('.js'));

function defaultsOf(code) {
    const start = code.indexOf('const DEFAULT_SETTINGS = {');
    const end = code.indexOf('\n    };', start);
    assert.ok(start > 0 && end > start);
    return vm.runInNewContext('(' + code.slice(code.indexOf('{', start), end + 6) + ')');
}

test('every copy of the storage key and the keyword limit is the shared one', () => {
    for (const name of files) {
        for (const [, value] of src(name).matchAll(/const STORAGE_KEY = '([^']*)'/g)) assert.equal(value, F.STORAGE_KEY, name);
        for (const [, value] of src(name).matchAll(/const MAX_KEYWORD = (\d+);/g)) assert.equal(Number(value), F.MAX_KEYWORD, name);
    }
});

test('the defaults of content.js and twitch.js are those of common.js', () => {
    const common = defaultsOf(src('common.js'));
    for (const name of ['content.js', 'twitch.js']) {
        for (const [key, value] of Object.entries(defaultsOf(src(name)))) {
            assert.ok(key in common, name + ': ' + key + ' is missing in common.js');
            assert.deepEqual(value, common[key], name + ': ' + key);
        }
    }
});
