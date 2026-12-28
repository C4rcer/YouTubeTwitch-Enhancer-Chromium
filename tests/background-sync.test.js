/* eslint-env node */
'use strict';

// The block-list mirror in storage.sync, seen from several devices. Each has
// its own storage.local, its own replica of storage.sync and its own clock.
// The cloud does what the browser's sync does with a replica: it compares key
// by key, and where both sides changed a key the incoming value wins.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const SOURCE = ['feature-core.js', 'common.js', 'background.js']
    .map(name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8')).join('\n');
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let made = 0;

class Device {
    constructor(data) {
        this.local = structuredClone({ data });
        this.sync = {};
        this.mirror = {};               // the server's state at this device's last sync
        this.now = 1700000000000;
        this.syncWrites = 0;
        this.failing = 0;
        this.uuid = (0xa0000000 + made++).toString(16);
        this.start();
    }

    // A browser start, or a service worker that wakes up: new page, same stores.
    start() {
        const dev = this;
        this.timers = new Map();
        this.listeners = [];
        let timerId = 0;
        const area = name => ({
            async get(keys) {
                const store = dev[name];
                return structuredClone(Object.fromEntries([].concat(keys)
                    .filter(key => key in store).map(key => [key, store[key]])));
            },
            async set(items) {
                const next = Object.assign({}, dev[name], structuredClone(items));
                if (name === 'sync') {
                    dev.syncWrites++;
                    if (dev.failing > 0) { dev.failing--; throw new Error('offline'); }
                    let total = 0;
                    for (const [key, value] of Object.entries(next)) {
                        const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
                        assert.ok(bytes <= 8192, key + ' is over the per-item quota');
                        total += bytes;
                    }
                    if (total > 102400) throw new Error('QuotaExceededError');
                }
                const changes = Object.fromEntries(Object.keys(items)
                    .map(key => [key, { oldValue: dev[name][key], newValue: next[key] }]));
                dev[name] = next;
                dev.fire(changes, name);
            },
            async remove(keys) {
                const changes = {};
                for (const key of [].concat(keys)) {
                    if (!(key in dev[name])) continue;
                    changes[key] = { oldValue: dev[name][key] };
                    delete dev[name][key];
                }
                dev.fire(changes, name);
            }
        });
        const listener = { addListener() {} };
        const context = {
            console, URL, URLSearchParams, TextEncoder, structuredClone, Blob: global.Blob, crypto: { randomUUID: () => dev.uuid },
            Date: class extends Date { static now() { return dev.now; } },
            setTimeout(fn, ms) { dev.timers.set(++timerId, { fn, at: dev.now + (ms || 0) }); return timerId; },
            clearTimeout(id) { dev.timers.delete(id); },
            fetch: async () => { throw new Error('offline'); },
            browser: {
                runtime: {
                    onInstalled: listener, onStartup: listener, onMessage: listener,
                    getManifest: () => ({ version: 'test' }), getURL: p => p, openOptionsPage() {}
                },
                contextMenus: { removeAll(done) { if (done) done(); }, create() {}, onClicked: listener },
                tabs: { create: async () => ({}), remove: async () => {}, sendMessage: async () => {} },
                storage: {
                    local: area('local'), sync: area('sync'),
                    onChanged: { addListener: fn => dev.listeners.push(fn) }
                }
            }
        };
        context.chrome = context.browser;
        context.globalThis = context;
        vm.createContext(context);
        vm.runInContext(SOURCE, context);
        this.YTB = context.YTB;
    }

    fire(changes, area) { for (const fn of this.listeners.slice()) fn(structuredClone(changes), area); }

    async advance(ms) {
        const end = this.now + ms;
        for (;;) {
            await flush();
            const due = [...this.timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            this.now = Math.max(this.now, due[1].at);
            this.timers.delete(due[0]);
            due[1].fn();
        }
        this.now = end;
        await flush();
    }

    get data() { return this.YTB.normalize(this.local.data); }

    // What a tab or the settings page does. `asleep`: the write itself starts
    // the background, as it does with a service worker.
    async edit(change, asleep) {
        const oldValue = structuredClone(this.local.data);
        const newValue = structuredClone(this.data);
        change(newValue);
        delete newValue.recentActions;          // kept in keys of their own
        delete newValue.hiddenVideoMetadata;
        this.local.data = structuredClone(newValue);
        if (asleep) this.start();
        this.fire({ data: { oldValue, newValue } }, 'local');
        await flush();
    }

    channels() { return this.data.blockedChannels.map(c => c.name).sort().join(); }
}

class Cloud {
    constructor() { this.server = null; }

    async exchange(dev) {
        const server = this.server || {};
        const result = {};
        for (const key of new Set([...Object.keys(dev.sync), ...Object.keys(server), ...Object.keys(dev.mirror)])) {
            const changedThere = !!this.server && !same(server[key], dev.mirror[key]);
            const value = changedThere ? server[key] : dev.sync[key];
            if (value !== undefined) result[key] = value;
        }
        const changes = {};
        for (const key of new Set([...Object.keys(dev.sync), ...Object.keys(result)])) {
            if (!same(dev.sync[key], result[key])) changes[key] = { oldValue: dev.sync[key], newValue: result[key] };
        }
        dev.sync = structuredClone(result);
        dev.mirror = structuredClone(result);
        this.server = structuredClone(result);
        if (Object.keys(changes).length) dev.fire(changes, 'sync');
        await flush();
    }
}

const channel = name => ({ name, handle: name.toLowerCase(), channelId: '', addedAt: 1 });
const block = (...names) => data => { data.blockedChannels.push(...names.map(channel)); };
const unblock = name => data => { data.blockedChannels = data.blockedChannels.filter(c => c.name !== name); };
const lists = (names, on = true) => ({ settings: { syncBlockLists: on }, blockedChannels: names.map(channel) });
const ids = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + String(i).padStart(10, '0'));

async function settle(cloud, ...devices) {
    for (let i = 0; i < 6; i++) {
        for (const dev of devices) { await cloud.exchange(dev); await dev.advance(5000); }
    }
}

async function pair(first, second) {
    const cloud = new Cloud();
    const a = new Device(first), b = new Device(second);
    await a.advance(5000);
    await b.advance(5000);
    await settle(cloud, a, b);
    return { cloud, a, b };
}

test('switching sync on at both devices before the browser has synced joins their lists', async () => {
    const cloud = new Cloud();
    const a = new Device(lists(['A1', 'A2'], false)), b = new Device(lists(['B1', 'B2'], false));
    for (const dev of [a, b]) {
        await dev.advance(1000);
        await dev.edit(data => { data.settings.syncBlockLists = true; });
        await dev.advance(5000);
    }
    await settle(cloud, a, b);
    assert.equal(a.channels(), 'A1,A2,B1,B2');
    assert.equal(b.channels(), 'A1,A2,B1,B2', 'the second device used to lose its own list');
});

test('changes made on two devices between two syncs all survive, removals included', async () => {
    const { cloud, a, b } = await pair(lists(['Base', 'Old']), lists(['Base', 'Old']));
    await a.edit(data => { block('OnA')(data); unblock('Old')(data); });
    await a.advance(5000);
    await cloud.exchange(a);
    await b.edit(block('OnB1', 'OnB2'));
    await b.advance(5000);
    await settle(cloud, b, a);
    assert.equal(a.channels(), 'Base,OnA,OnB1,OnB2');
    assert.equal(b.channels(), 'Base,OnA,OnB1,OnB2');
});

test('a removal reaches the other device and does not come back at the next start', async () => {
    const { cloud, a, b } = await pair(lists(['Base']), lists(['Base']));
    await a.edit(block('X'));
    await a.advance(5000);
    await settle(cloud, a, b);
    await b.edit(unblock('X'));
    await b.advance(5000);
    await settle(cloud, b, a);
    b.start();
    await b.advance(5000);
    await settle(cloud, b, a);
    assert.equal(a.channels(), 'Base');
    assert.equal(b.channels(), 'Base');
});

test('an undo within two seconds, or a browser closed right after a removal, is not undone by sync', async () => {
    const a = new Device(lists(['Base']));
    await a.advance(5000);
    await a.edit(block('X'));
    await a.advance(1500);
    await a.edit(unblock('X'));
    await a.advance(5000);
    a.start();
    await a.advance(5000);
    assert.equal(a.channels(), 'Base');

    const b = new Device(lists(['Base', 'X']));
    await b.advance(5000);
    await b.edit(unblock('X'));
    await b.advance(1000);          // closed before the push
    b.start();
    await b.advance(5000);
    assert.equal(b.channels(), 'Base');
});

test('a removal that wakes a sleeping service worker is kept', async () => {
    const a = new Device(lists(['Base', 'X']));
    await a.advance(5000);
    await a.edit(unblock('X'), true);
    await a.advance(5000);
    a.start();
    await a.advance(5000);
    assert.equal(a.channels(), 'Base');
});

test('a failed push is caught up at the next start', async () => {
    const a = new Device(lists(['Base']));
    await a.advance(5000);
    a.failing = 1;
    await a.edit(block('X'));
    await a.advance(5000);
    assert.equal(a.local.ytbSyncStatus.ok, false);
    a.start();
    await a.advance(5000);
    assert.match(a.sync.ytbSyncChunk0, /"name":"X"/);
    assert.equal(a.local.ytbSyncStatus.ok, true);
});

test('lists over the sync quota keep working on this device', async () => {
    const a = new Device(Object.assign(lists(['Base', 'Unwanted']), { hiddenVideoIds: ids('v', 5500) }));
    await a.advance(5000);
    await a.edit(data => { data.hiddenVideoIds = ids('v', 7000); });
    await a.advance(5000);
    await a.edit(data => { unblock('Unwanted')(data); data.hiddenVideoIds.shift(); });
    await a.advance(5000);
    a.start();
    await a.advance(5000);
    assert.equal(a.channels(), 'Base', 'removals used to return at every start');
    assert.equal(a.data.hiddenVideoIds.length, 6999);
    assert.equal(a.local.ytbSyncStatus.ok, false, 'and the settings page says that sync failed');
});

test('collections and favourites beyond what sync carries stay on the device that has them', async () => {
    const collection = k => ({
        id: 'c' + k, name: 'Collection ' + k,
        channels: Array.from({ length: 200 }, (_, i) => ({ name: k + '-' + i, handle: 'c' + k + 'x' + i }))
    });
    const { cloud, a, b } = await pair(
        Object.assign(lists([]), {
            ytCollections: [collection(0), collection(1)],
            twitchSidebar: { favorites: ids('f', 200), groups: [] }
        }), lists([]));
    await b.edit(data => {
        block('One')(data);
        data.ytCollections[0].channels.push({ key: 'handle:new', handle: 'new', name: 'New' });
    });
    await b.advance(5000);
    await settle(cloud, b, a);
    assert.equal(a.data.ytCollections.reduce((n, c) => n + c.channels.length, 0), 401);
    assert.equal(a.data.twitchSidebar.favorites.length, 200);
    assert.equal(a.channels(), 'One');
});

test('a device on an older version, which sends fewer lists, empties none here', async () => {
    const cloud = new Cloud();
    const a = new Device(Object.assign(lists(['Base']), {
        ytCommentKeywords: ['spoiler'],
        ytCollections: [{ id: 'c1', name: 'News', channels: [{ handle: 'bbc' }] }]
    }));
    await a.advance(5000);
    await cloud.exchange(a);
    cloud.server = {
        ytbSyncMeta: { chunks: 1, updatedAt: 5 },
        ytbSyncChunk0: JSON.stringify({ blockedChannels: [channel('Base'), channel('FromOld')], blockedKeywords: [] })
    };
    await cloud.exchange(a);
    await a.advance(5000);
    assert.equal(a.channels(), 'Base,FromOld');
    assert.deepEqual([...a.data.ytCommentKeywords], ['spoiler']);
    assert.equal(a.data.ytCollections.length, 1);
});

// 4.8.17 cuts its lists after 8,000 bytes, and a quote takes two of them.
function oldChunks(text) {
    const parts = [''];
    let bytes = 0;
    for (const c of text) {
        const size = c === '"' ? 2 : 1;
        if (bytes + size > 8000) { parts.push(''); bytes = 0; }
        parts[parts.length - 1] += c;
        bytes += size;
    }
    return parts;
}

// A computer still on 4.8.17: it takes over what the server holds, and rewrites only the
// chunks that changed. `change` gets and returns its lists.
function oldComputerWrites(cloud, change) {
    const { ytbSyncMeta: meta } = cloud.server;
    const parts = Array.from({ length: meta.chunks }, (_, i) => cloud.server['ytbSyncChunk' + i]);
    const lists = JSON.parse(parts.join(''));
    change(lists);
    const chunks = oldChunks(JSON.stringify(lists));
    cloud.server = structuredClone(cloud.server);
    cloud.server.ytbSyncMeta = { chunks: chunks.length, updatedAt: meta.updatedAt + 1 };
    chunks.forEach((text, i) => { cloud.server['ytbSyncChunk' + i] = text; });
}

test('what is removed on a computer that still has 4.8.17 stays removed', async () => {
    const { cloud, a, b } = await pair(lists(['Base', 'Gone']), lists(['Base']));
    oldComputerWrites(cloud, () => {});     // every browser start of 4.8.17 writes
    await settle(cloud, a, b);
    await a.edit(block('OnlyHere'));        // not at the server yet
    await a.advance(5000);
    oldComputerWrites(cloud, old => { old.blockedChannels = old.blockedChannels.filter(c => c.name !== 'Gone'); });
    await settle(cloud, a, b);
    assert.equal(a.channels(), 'Base,OnlyHere');
    assert.equal(b.channels(), 'Base,OnlyHere');
});

test('half a write of an older version beside half of a newer one is put right, and the computers do not block each other', async () => {
    const start = () => Object.assign(lists(['Base']), { hiddenVideoIds: ids('v', 1500) });
    const { cloud, a, b } = await pair(start(), start());
    oldComputerWrites(cloud, () => {});
    await settle(cloud, a, b);
    const { ytbSyncChunk0: first } = cloud.server;
    oldComputerWrites(cloud, old => { old.hiddenVideoIds.push('fromTheOld'); });
    assert.equal(cloud.server.ytbSyncChunk0, first, 'only the last chunk is another');
    await cloud.exchange(b);                // b has seen it, a not yet
    await a.edit(block('OnA'));
    await a.advance(5000);
    await b.edit(block('OnB'));
    await b.advance(5000);
    for (let round = 0; round < 6; round++) {
        await cloud.exchange(a);
        await a.advance(5 * 60000);
        await cloud.exchange(b);
        await b.advance(5 * 60000);
    }
    assert.equal(a.channels(), 'Base,OnA,OnB');
    assert.equal(b.channels(), 'Base,OnA,OnB');
    const written = a.syncWrites + b.syncWrites;
    await settle(cloud, a, b);
    assert.equal(a.syncWrites + b.syncWrites, written, 'and nobody goes on writing');
});

test('a write that stays torn because its computer is off is replaced after an hour', async () => {
    const { cloud, a, b } = await pair(lists(['Base']), lists(['Base']));
    await b.edit(block('OnB'));
    await b.advance(5000);
    await cloud.exchange(b);
    cloud.server = Object.assign(structuredClone(cloud.server), { ytbSyncChunk0: '{"half":' });
    await a.edit(block('OnA'));
    await cloud.exchange(a);
    await a.advance(50 * 60000);
    const before = a.syncWrites;
    a.start();                              // a restart does not begin the hour anew
    await a.advance(5 * 60000);
    assert.equal(a.syncWrites, before, 'b is given the time to write again');
    await a.advance(6 * 60000);
    assert.equal(a.syncWrites, before + 1);
    await cloud.exchange(a);
    await settle(cloud, a, b);
    assert.equal(a.channels(), 'Base,OnA,OnB');
    assert.equal(b.channels(), 'Base,OnA,OnB');
});

test('order and names changed on one device arrive on the other', async () => {
    const { cloud, a, b } = await pair(
        Object.assign(lists([]), {
            ytCollections: [{ id: 'c1', name: 'One', channels: [] }, { id: 'c2', name: 'Two', channels: [] }],
            twitchSidebar: { favorites: [], groups: [{ id: 'g1', name: 'G', channels: ['abc'] }] }
        }), lists([]));
    await a.edit(data => {
        data.ytCollections.reverse();
        data.ytCollections[0].name = 'Two!';
        data.twitchSidebar.groups[0].collapsed = true;
    });
    await a.advance(5000);
    await settle(cloud, a, b);
    for (const dev of [a, b]) {
        assert.deepEqual([...dev.data.ytCollections].map(c => c.name), ['Two!', 'One']);
        assert.equal(dev.data.twitchSidebar.groups[0].collapsed, true);
    }
});

test('sync goes quiet once the lists agree', async () => {
    const undated = { name: 'Undated', handle: 'undated', channelId: '' };   // saved by an old version
    const first = lists(['A1']);
    first.blockedChannels.push(undated);
    const { cloud, a, b } = await pair(first, lists(['B1']));
    await settle(cloud, a, b);
    const before = a.syncWrites + b.syncWrites;
    for (let i = 0; i < 10; i++) {
        await a.edit(data => { data.settings.volumeBoost = 1 + i / 10; });
        a.start();
        await a.advance(5000);
        await settle(cloud, a, b);
    }
    assert.equal(a.syncWrites + b.syncWrites, before, 'other settings and restarts send nothing');
    assert.equal(b.channels(), 'A1,B1,Undated');
});

test('switching sync off drops the second copy of the lists', async () => {
    const a = new Device(lists(['Base']));
    await a.advance(5000);
    assert.ok(a.local.ytbSyncBase);
    await a.edit(data => { data.settings.syncBlockLists = false; });
    await a.advance(5000);
    assert.equal('ytbSyncBase' in a.local, false);
    await a.edit(unblock('Base'));
    await a.advance(5000);
    assert.equal('ytbSyncBase' in a.local, false, 'and an edit with sync off does not bring it back');
});

test('switching sync off empties the account, and what is removed meanwhile stays removed', async () => {
    const cloud = new Cloud();
    const a = new Device(lists(['Base', 'Old']));
    await a.advance(5000);
    await settle(cloud, a);
    assert.match(JSON.stringify(cloud.server), /Old/);
    await a.edit(data => { data.settings.syncBlockLists = false; });
    await settle(cloud, a);
    assert.deepEqual(cloud.server, {});
    assert.equal(a.channels(), 'Base,Old', 'the lists here stay');
    await a.edit(unblock('Old'));
    await a.edit(data => { data.settings.syncBlockLists = true; });
    await settle(cloud, a);
    assert.equal(a.channels(), 'Base');
});

test('switching sync off on one computer loses the others nothing', async () => {
    const { cloud, a, b } = await pair(lists(['Base', 'Old']), lists(['Base', 'Old']));
    const away = new Device(lists(['Base', 'Old']));
    await away.advance(5000);
    await settle(cloud, a, b, away);
    await a.edit(data => { data.settings.syncBlockLists = false; });
    await settle(cloud, a, b);
    await b.edit(data => { unblock('Old')(data); block('New')(data); });
    await b.advance(5000);
    await settle(cloud, b, a);
    await settle(cloud, away, b, a);
    assert.deepEqual([a, b, away].map(dev => dev.channels()), ['Base,Old', 'Base,New', 'Base,New']);
    assert.match(JSON.stringify(cloud.server), /New/);
});

test('a short write and a long one that cross leave no mixture behind', async () => {
    const long = Array.from({ length: 60 }, (_, i) => 'Long' + i + 'x'.repeat(300));
    const { cloud, a, b } = await pair(lists(['Base']), lists(['Base']));
    await b.edit(block(...long));               // several chunks
    await b.advance(5000);
    await a.edit(block('Short'));               // one chunk, and first at the server
    await a.advance(5000);
    await cloud.exchange(a);
    await cloud.exchange(b);                    // loses, but its spare chunks must not stay
    await a.edit(block(...long.slice(0, 20)));  // now a needs such a chunk itself
    await a.advance(5000);
    await settle(cloud, a, b);
    assert.equal(a.channels(), b.channels());
    assert.equal(a.data.blockedChannels.length, 62);
    const written = a.syncWrites + b.syncWrites;
    await settle(cloud, a, b);
    assert.equal(a.syncWrites + b.syncWrites, written, 'and nobody goes on writing');
});

// long: characters per name, so that the lists take several chunks.
for (const [runs, long] of [[25, 0], [12, 400]]) test('random edits, restarts and failures on three devices lose nothing' + (long ? ', long lists too' : ''), async () => {
    // Every entry is added once, so whatever was never removed must be on every
    // device at the end. A removal can still lose against edits that crossed
    // it on another device: then the entry stays, everywhere alike.
    for (let seed = 1; seed <= runs; seed++) {
        let state = seed;
        const random = () => {
            state = (state + 0x6D2B79F5) >>> 0;
            let t = Math.imul(state ^ (state >>> 15), state | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = list => list[Math.floor(random() * list.length)];
        const cloud = new Cloud();
        const devices = [0, 1, 2].map(() => new Device(lists(['Base1', 'Base2'])));
        await settle(cloud, ...devices);
        const wanted = new Set(['Base1', 'Base2']);
        const gone = new Set();
        for (let step = 0; step < 40; step++) {
            const dev = pick(devices), x = random();
            if (x < 0.35) {
                const name = 'E' + step + 'x'.repeat(long);
                wanted.add(name);
                await dev.edit(block(name));
            } else if (x < 0.5) {
                const name = pick(dev.data.blockedChannels.map(c => c.name)) || '';
                gone.add(name);
                await dev.edit(unblock(name));
            } else if (x < 0.56) dev.failing = 1;
            else if (x < 0.64) dev.start();
            else if (x < 0.8) await dev.advance(Math.floor(random() * 6000));
            else await cloud.exchange(dev);
        }
        for (const dev of devices) { dev.failing = 0; dev.start(); await dev.advance(5000); }
        await settle(cloud, ...devices);
        const kept = new Set(devices[0].data.blockedChannels.map(c => c.name));
        assert.deepEqual([...wanted].filter(name => !gone.has(name) && !kept.has(name)), [], 'lost, seed ' + seed);
        for (const dev of devices) assert.equal(dev.channels(), devices[0].channels(), 'seed ' + seed);
        const written = devices.map(dev => dev.syncWrites).join();
        await settle(cloud, ...devices);
        assert.equal(devices.map(dev => dev.syncWrites).join(), written, 'still writing, seed ' + seed);
    }
});

// Every list the mirror carries, with one entry of each kind.
const everyList = name => {
    const login = { login: name.toLowerCase(), name };
    return {
        blockedChannels: [channel(name)], twitchBlockedChannels: [login],
        twitchBlockedCategories: [{ name, slug: name.toLowerCase() }],
        twitchSidebar: { favorites: [login], groups: [] },
        ...Object.fromEntries(['hiddenVideoIds', 'blockedKeywords', 'twitchBlockedKeywords', 'twitchBlockedTags', 'twitchHighlightKeywords',
            'twitchChatBlockKeywords', 'twitchChatBlockUsers', 'ytCommentKeywords'].map(field => [field, [name.toLowerCase().padEnd(11, '0')]]))
    };
};
const flatLists = data => Object.keys(everyList('X')).map(field => [field, field === 'twitchSidebar' ? data[field].favorites : data[field]]);

test('what is removed here stays removed when the other device has changed something else meanwhile', async () => {
    const start = () => Object.assign({ settings: { syncBlockLists: true } }, everyList('Old'));
    const { cloud, a, b } = await pair(start(), start());
    for (const [field, list] of flatLists(b.data)) assert.equal(list.length, 1, field + ' is one of the lists');
    await a.edit(block('OnA'));
    await a.advance(5000);
    await cloud.exchange(a);                // at the server before b has said anything
    await b.edit(data => {
        for (const [, list] of flatLists(data)) list.length = 0;
    });
    await b.advance(5000);
    await settle(cloud, b, a);
    for (const dev of [a, b]) {
        assert.equal(dev.channels(), 'OnA');
        assert.deepEqual(flatLists(dev.data).filter(([field, list]) => field !== 'blockedChannels' && list.length).map(([field]) => field), []);
    }
});

test('groups removed, renamed or added here survive a change from the other device', async () => {
    const group = (id, member) => ({ id, name: id, channels: [member] });
    const collections = (...names) => names.map(id => group(id, { handle: 'in' + id.toLowerCase(), name: id }));
    const sidebar = (...names) => ({ favorites: [], groups: names.map(id => group(id, { login: 'in_' + id.toLowerCase(), name: id })) });
    const start = () => Object.assign(lists(['Base']), { ytCollections: collections('Gone', 'Old', 'Kept'), twitchSidebar: sidebar('Gone', 'Old', 'Kept') });
    const { cloud, a, b } = await pair(start(), start());
    await a.edit(data => {
        block('OnA')(data);
        data.ytCollections[1].channels.push({ handle: 'froma', name: 'FromA' });
    });
    await a.advance(5000);
    await cloud.exchange(a);
    await b.edit(data => {
        for (const [groups, more] of [[data.ytCollections, collections('Added')], [data.twitchSidebar.groups, sidebar('Added').groups]]) {
            groups.push(...more);
            groups[1].name = 'New name';
            groups.shift();
        }
    });
    await b.advance(5000);
    await settle(cloud, b, a);
    for (const dev of [a, b]) {
        assert.equal(dev.channels(), 'Base,OnA');
        const { ytCollections, twitchSidebar } = dev.data;
        assert.equal(ytCollections.map(c => c.name + ':' + c.channels.map(x => x.handle)).join(' '), 'New name:inold,froma Kept:inkept Added:inadded');
        assert.equal(twitchSidebar.groups.map(c => c.name + ':' + c.channels.map(x => x.login)).join(' '), 'New name:in_old Kept:in_kept Added:in_added');
    }
});

test('where two devices write at once the server keeps one whole write, never half of each', async () => {
    const start = () => Object.assign(lists(['Base']), { hiddenVideoIds: ids('v', 1500) });
    const { cloud, a, b } = await pair(start(), start());
    await a.edit(data => { data.hiddenVideoIds.push('fromAfromA1'); });     // alone it would touch the last chunk only
    await b.edit(block('OnB'));                                             // and this one all of them
    await a.advance(5000);
    await b.advance(5000);
    await cloud.exchange(a);
    const { sync: whole } = a;
    assert.ok(whole.ytbSyncMeta.chunks > 1);
    await cloud.exchange(b);
    assert.deepEqual(cloud.server, whole);
    await settle(cloud, a, b);
    for (const dev of [a, b]) {
        assert.equal(dev.channels(), 'Base,OnB');
        assert.equal(dev.data.hiddenVideoIds.length, 1501);
    }
});

test('a computer whose version does not know a list yet empties it nowhere', async () => {
    const start = () => Object.assign(lists(['Base']), { ytCommentKeywords: ['spoiler'], ytCollections: [{ id: 'c1', name: 'News', channels: [{ handle: 'bbc' }] }] });
    const { cloud, a, b } = await pair(start(), start());
    await a.edit(block('OnA'));
    await a.advance(5000);
    await settle(cloud, a, b);              // b knows what it has in common with others
    oldComputerWrites(cloud, old => {
        delete old.ytCommentKeywords;
        delete old.ytCollections;
        old.blockedChannels.push(channel('FromOld'));
    });
    for (const on of [[b], [b, a]]) {       // a is switched off at first
        await settle(cloud, ...on);
        for (const dev of on) {
            assert.equal(dev.channels(), 'Base,FromOld,OnA');
            assert.deepEqual([...dev.data.ytCommentKeywords], ['spoiler']);
            assert.equal(dev.data.ytCollections.length, 1);
        }
    }
});

test('a device with sync switched off takes nothing in and sends nothing, whatever arrives', async () => {
    const { cloud, a, b } = await pair(lists(['OnA']), lists(['OnB'], false));
    assert.equal(b.channels(), 'OnB', 'never switched on');
    assert.equal(b.syncWrites, 0);

    await b.edit(data => { data.settings.syncBlockLists = true; });
    await settle(cloud, b, a);
    assert.equal(b.channels(), 'OnA,OnB');
    await b.edit(data => { data.settings.syncBlockLists = false; });
    await b.advance(5000);
    const { syncWrites } = b;
    await a.edit(block('Later'));
    await b.edit(block('OnlyHere'));
    await settle(cloud, a, b);
    assert.equal(b.channels(), 'OnA,OnB,OnlyHere', 'switched off again');
    assert.equal(a.channels(), 'Later,OnA,OnB');
    assert.equal(b.syncWrites, syncWrites);
});

test('a save that changes no list starts no pass, and two saves at once make one write', async () => {
    const a = new Device(lists(['Base'], false));
    await a.advance(5000);
    const off = structuredClone(a.local.data), on = lists(['Base']);
    a.local.data = structuredClone(on);
    for (let i = 0; i < 2; i++) a.fire({ data: { oldValue: off, newValue: on } }, 'local');
    await a.advance(5000);
    assert.equal(a.syncWrites, 1, 'the second pass begins after the first and finds nothing to do');
    await a.edit(data => { data.settings.volumeBoost = 2; });
    assert.equal(a.timers.size, 0, 'each step of the volume wheel is a save');
    await a.edit(block('X'));
    assert.equal(a.timers.size, 1);
});

test('part of a write of 4.8.17 beside part of a newer one is not taken for its lists', async () => {
    const videos = ids('v', 1500);
    const start = () => Object.assign(lists(['Base']), { hiddenVideoIds: videos.slice() });
    const { cloud, a, b } = await pair(start(), start());
    const atServer = () => {
        const { ytbSyncMeta: meta } = cloud.server;
        const parts = Array.from({ length: meta.chunks }, (_, i) => cloud.server['ytbSyncChunk' + i]);
        try { return meta.check == null && JSON.parse(parts.join('')).hiddenVideoIds; } catch (e) { return null; }
    };
    let mixtures = 0;
    for (let i = 0; i < 24; i++) {
        oldComputerWrites(cloud, () => {});     // whole, and everybody takes it in
        await settle(cloud, a, b);
        // Between two syncs both change something. Of the old one only ytbSyncMeta and the
        // last chunk are new, and the others are a's by then: a few videos are missing where
        // the two meet, and if the cuts fit it is valid JSON all the same.
        oldComputerWrites(cloud, old => { old.hiddenVideoIds.push('fromTheOld' + i); });
        await a.edit(block('x'.repeat(i % 16 + 1) + i));
        await a.advance(5000);
        await cloud.exchange(a);
        const seen = new Set(atServer() || []);
        if (seen.size && videos.some(id => !seen.has(id))) mixtures++;
        // 4.8.17 cannot tell: it takes that for the lists, and later writes it back.
        if (seen.size && i % 2) {
            await a.advance(5000);
            oldComputerWrites(cloud, old => { old.hiddenVideoIds.push('later' + i); });
        }
        await settle(cloud, a, b);
    }
    assert.ok(mixtures >= 4, 'the case came up: ' + mixtures);
    for (const dev of [a, b]) {
        const has = new Set(dev.data.hiddenVideoIds);
        assert.deepEqual(videos.filter(id => !has.has(id)), [], 'hidden long before, and gone');
        assert.equal(dev.data.blockedChannels.length, 25);
    }
});

test('every write replaces every key, wherever the lists are cut', async () => {
    const start = () => Object.assign(lists(['Base']), { hiddenVideoIds: ids('v', 1500) });
    const { cloud, a, b } = await pair(start(), start());
    await settle(cloud, a, b);
    for (let i = 0; i < 40; i++) {
        const before = structuredClone(a.sync);
        await a.edit(data => { data.hiddenVideoIds.push('new' + i); });
        await a.advance(5000);
        assert.deepEqual(Object.keys(before).filter(key => same(before[key], a.sync[key])), [], 'write ' + i);
    }
});
