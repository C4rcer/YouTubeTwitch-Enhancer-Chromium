/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');

// Loads the background page the way the manifest does (feature-core, common,
// background) against fake browser APIs. Nothing fires onInstalled/onStartup
// unless a test does, which is what a re-enabled add-on sees.
function loadBackground(options = {}) {
    const local = Object.assign({ data: options.data }, options.local);
    const syncStore = Object.assign({}, options.sync);
    const syncWrites = [];
    const session = options.session || {};
    const menus = { removeAll: 0, created: [] };
    const listeners = { installed: [], startup: [], message: [] };
    const context = {
        console,
        URL,
        URLSearchParams,
        TextEncoder,
        AbortSignal,
        Blob: global.Blob,
        crypto: globalThis.crypto,
        setTimeout: () => 0,
        clearTimeout() {},
        fetch: options.fetch || (async () => { throw new Error('offline'); }),
        browser: {
            runtime: {
                onInstalled: { addListener: fn => listeners.installed.push(fn) },
                onStartup: { addListener: fn => listeners.startup.push(fn) },
                onMessage: { addListener: fn => listeners.message.push(fn) },
                getManifest: () => ({ version: 'test' }),
                getURL: p => 'moz-extension://test/' + p,
                openOptionsPage() {}
            },
            contextMenus: {
                removeAll(callback) {
                    menus.removeAll++;
                    menus.created = [];
                    if (callback) callback();
                },
                create(item) { menus.created.push(item.id); },
                onClicked: { addListener() {} }
            },
            tabs: Object.assign({ create: async () => ({}), remove: async () => {}, sendMessage: async () => {} }, options.tabs),
            storage: {
                session: {
                    get: async keys => Object.fromEntries([].concat(keys).filter(key => key in session).map(key => [key, session[key]])),
                    set: async items => { Object.assign(session, structuredClone(items)); }
                },
                local: {
                    async get(keys) {
                        const list = typeof keys === 'string' ? [keys] : keys;
                        return Object.fromEntries(list.map(key => [key, structuredClone(local[key])]));
                    },
                    async set(value) { Object.assign(local, structuredClone(value)); },
                    async remove(keys) { [].concat(keys).forEach(key => delete local[key]); }
                },
                sync: {
                    async get(keys) {
                        const list = typeof keys === 'string' ? [keys] : keys;
                        return Object.fromEntries(list.map(key => [key, syncStore[key]]));
                    },
                    async set(items) {
                        syncWrites.push(items);
                        Object.assign(syncStore, items);
                    },
                    async remove(keys) { [].concat(keys).forEach(key => delete syncStore[key]); }
                },
                onChanged: { addListener() {} }
            }
        }
    };
    context.chrome = context.browser;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(read('feature-core.js') + '\n' + read('common.js') + '\n' + read('background.js'), context);
    // Chromium's service worker answers through sendResponse (returning
    // true); a returned promise is accepted too, and most messages get no answer.
    const message = (msg, sender) => new Promise(resolve => {
        const result = listeners.message[0](msg, sender || {}, resolve);
        if (result && typeof result.then === 'function') result.then(resolve);
        else if (result !== true) resolve(result);
    });
    return { menus, listeners, syncWrites, message, local, session, syncStore };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('context menus exist as soon as the background page starts', () => {
    const bg = loadBackground();
    assert.equal(bg.menus.removeAll, 1);
    assert.ok(bg.menus.created.includes('ytb-block-channel'));
    assert.ok(bg.menus.created.includes('ytbtw-block-category'));
    assert.equal(bg.listeners.startup.length, 0, 'no second build on browser startup');
    bg.listeners.installed.forEach(fn => fn({ reason: 'update', previousVersion: '4.8.5' }));
    assert.equal(bg.menus.removeAll, 1, 'an update does not rebuild them twice');
});

test('DeArrow uses only the top-ranked submission, like DeArrow itself', async () => {
    const branding = {
        votedOriginal: {
            titles: [
                { title: 'Original title', original: true, votes: 4, locked: false },
                { title: 'Lower-ranked replacement', original: false, votes: 1, locked: false }
            ],
            thumbnails: [
                { timestamp: null, original: true, votes: 3, locked: false },
                { timestamp: 42, original: false, votes: 0, locked: false }
            ]
        },
        replaced: {
            titles: [{ title: 'Community >iPhone title', original: false, votes: 2, locked: false }],
            thumbnails: [{ timestamp: 12.5, original: false, votes: 0, locked: false }]
        },
        downvoted: {
            titles: [{ title: 'Downvoted', original: false, votes: -1, locked: false }],
            thumbnails: [{ timestamp: 3, original: false, votes: -2, locked: false }]
        },
        lockedDown: {
            titles: [{ title: 'Locked by a VIP', original: false, votes: -3, locked: true }],
            thumbnails: []
        }
    };
    const bg = loadBackground({
        fetch: async () => ({ ok: true, status: 200, json: async () => branding })
    });

    const votedOriginal = await bg.message({ action: 'ytb-de-branding', videoId: 'votedOriginal' });
    assert.equal(votedOriginal.title, null, 'the original title won the vote, so it stays');
    assert.equal(votedOriginal.thumbTime, null);

    const replaced = await bg.message({ action: 'ytb-de-branding', videoId: 'replaced' });
    assert.equal(replaced.title, 'Community iPhone title');
    assert.equal(replaced.thumbTime, 12.5);

    const downvoted = await bg.message({ action: 'ytb-de-branding', videoId: 'downvoted' });
    assert.equal(downvoted.title, null);
    assert.equal(downvoted.thumbTime, null);

    const lockedDown = await bg.message({ action: 'ytb-de-branding', videoId: 'lockedDown' });
    assert.equal(lockedDown.title, 'Locked by a VIP', 'a locked title wins regardless of votes');
});

// Firefox's per-item measure: key length + UTF-8 bytes of the JSON value.
const itemBytes = (key, value) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));

test('sync chunks stay inside the per-item quota for non-Latin lists', async () => {
    const channels = Array.from({ length: 300 }, (_, i) => ({
        name: 'ゲーム実況チャンネル「最強の" ' + i + '」🎮 公式アーカイブとライブ配信の記録',
        handle: 'gamech' + i,
        channelId: 'UC' + String(i).padStart(22, '0'),
        addedAt: 1700000000000
    }));
    const bg = loadBackground({
        data: {
            settings: { syncBlockLists: true },
            blockedChannels: channels,
            blockedKeywords: ['"quoted" \\ backslash', 'ключевое слово', '关键词']
        }
    });
    await flush();
    await flush();

    const write = bg.syncWrites.find(items => items.ytbSyncMeta);
    assert.ok(write, 'the startup merge pushed to sync');
    const keys = Object.keys(write).filter(key => key.startsWith('ytbSyncChunk')).slice(0, write.ytbSyncMeta.chunks);
    assert.ok(keys.length > 5);
    let joined = '';
    keys.forEach((key, i) => {
        const chunk = write['ytbSyncChunk' + i];
        assert.ok(itemBytes(key, chunk) <= 8192, key + ' is ' + itemBytes(key, chunk) + ' bytes');
        assert.ok(!/[\ud800-\udbff]$/.test(chunk), key + ' ends inside a surrogate pair');
        joined += chunk;
    });
    const lists = JSON.parse(joined);
    assert.equal(lists.blockedChannels.length, 300);
    assert.equal(lists.blockedChannels[7].name, channels[7].name);
});

test('startup moves old in-record copies into their own keys', async () => {
    const bg = loadBackground({
        data: {
            settings: {},
            hiddenVideoIds: ['legacyVid01'],
            hiddenVideoMetadata: { legacyVid01: { title: 'Legacy title', addedAt: 1 } },
            recentActions: [{ id: 'old', type: 'settings-change', label: 'Old', at: 1 }]
        },
        local: {
            ytbRecentActions: [{ id: 'new', type: 'settings-change', label: 'New', at: 2 }]
        }
    });
    await flush();
    await flush();

    assert.equal('hiddenVideoMetadata' in bg.local.data, false);
    assert.equal('recentActions' in bg.local.data, false);
    assert.deepEqual(bg.local.data.hiddenVideoIds, ['legacyVid01'], 'the rest of the record stays');
    assert.equal(bg.local.ytbHiddenVideoMeta.legacyVid01.title, 'Legacy title');
    assert.deepEqual(bg.local.ytbRecentActions.map(action => action.id), ['new', 'old'],
        'merged with entries already in the key');
});

test('sync rewrites of data add no empty placeholders back', async () => {
    const bg = loadBackground({
        data: { settings: { syncBlockLists: true }, blockedKeywords: ['local'] },
        sync: {
            ytbSyncMeta: { chunks: 1, updatedAt: 1 },
            ytbSyncChunk0: JSON.stringify({ blockedKeywords: ['remote'] })
        }
    });
    await flush();
    await flush();

    assert.deepEqual([...bg.local.data.blockedKeywords].sort(), ['local', 'remote']);
    assert.equal('recentActions' in bg.local.data, false);
    assert.equal('hiddenVideoMetadata' in bg.local.data, false);
});

test('the drops tab opens beside the stream, whichever window is in front', async () => {
    const inventory = { url: 'https://www.twitch.tv/drops/inventory#ytbtw-autoclaim', active: false };
    for (const [closed, expected] of [[false, Object.assign({ windowId: 12 }, inventory)], [true, inventory]]) {
        const opened = [];
        const { message } = loadBackground({ tabs: { create: async tab => {
            if (closed && 'windowId' in tab) throw new Error('No window with id 12');
            opened.push(structuredClone(tab));
        } } });
        message({ action: 'ytbtw-claim-drops' }, { tab: { id: 3, windowId: 12 } });
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(opened, [expected]);
    }
});

test('a worker restart does not open a second drops tab within the minute', async () => {
    const opened = [], session = {};
    const tabs = { create: async tab => { opened.push(tab.url); } };
    await loadBackground({ tabs, session }).message({ action: 'ytbtw-claim-drops' }, {});
    await new Promise(resolve => setImmediate(resolve));
    await loadBackground({ tabs, session }).message({ action: 'ytbtw-claim-drops' }, {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(opened.length, 1);
});

test('lookups leave nothing in the browser\'s disk cache and send no cookies', async () => {
    const asked = [];
    const { message } = loadBackground({ fetch: async (url, init) => {
        asked.push({ url, cache: init.cache, credentials: init.credentials });
        return { ok: true, status: 200, json: async () => ({}) };
    } });
    await message({ action: 'ytb-sb-segments', videoId: 'dQw4w9WgXcQ' });
    await message({ action: 'ytb-de-branding', videoId: 'dQw4w9WgXcQ' });
    await message({ action: 'ytb-ryd-votes', videoId: 'dQw4w9WgXcQ' });
    assert.equal(asked.length, 3);
    for (const { url, cache, credentials } of asked) {
        assert.equal(cache, 'no-store', url);
        assert.equal(credentials, 'omit', url);
        if (!url.includes('returnyoutubedislike')) assert.ok(!url.includes('dQw4w9WgXcQ'), 'only the start of its hash');
    }
    assert.match(asked[0].url, /\/skipSegments\/[0-9a-f]{5}\?/);
    assert.match(asked[1].url, /\/branding\/[0-9a-f]{4}$/);
});

test('what a private window passes between its tabs stays in memory', async () => {
    const { message, local, session } = loadBackground();
    const before = JSON.stringify(local);
    assert.deepEqual({ ...await message({ action: 'ytbtw-session', keys: [], items: { twLastClip: { url: 'x', at: 1 } } }) }, {});
    assert.deepEqual({ ...await message({ action: 'ytbtw-session', keys: 'twLastClip' }) }, { twLastClip: { url: 'x', at: 1 } });
    assert.deepEqual(session, { twLastClip: { url: 'x', at: 1 } });
    assert.equal(JSON.stringify(local), before);
});

test('an update drops the diagnostics record older versions kept writing', async () => {
    const { listeners, local } = loadBackground({ local: { ytbDiagnostics: { site: 'youtube' } } });
    listeners.installed[0]({ reason: 'update', previousVersion: '4.8.17' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal('ytbDiagnostics' in local, false);
});
