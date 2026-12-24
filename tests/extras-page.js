/* eslint-env node */
'use strict';

// youtube-workspace.js in a YouTube page and twitch-experience.js in a Twitch
// page, wired as the add-on wires them, on the shared test page (page-dom.js).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeEvent, MutationObserver, h, copy, createDocument, dispatch, listen, makeClock, sharedStorage } = require('./page-dom.js');

const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');

function makeLocation(address) {
    const url = new URL(address);
    return {
        get href() { return url.href; },
        get pathname() { return url.pathname; },
        get search() { return url.search; },
        get hostname() { return url.hostname; },
        go(next) { url.href = new URL(next, url.href).href; }
    };
}

/* ---- YouTube ------------------------------------------------------------------ */

// options: url, body (elements), data (the stored record) or storage, latency,
// bodyAfter (ms until the parser reaches <body>)
async function openWorkspace(options = {}) {
    const clock = options.clock || makeClock();
    const document = createDocument(...(options.body || []));
    if (options.bodyAfter) {
        const { body } = document;
        body.remove();
        document.body = null;
        clock.setTimeout(() => { document.documentElement.appendChild(body); document.body = body; }, options.bodyAfter);
    }
    const storage = options.storage || sharedStorage({ data: options.data || { settings: {} } });
    const location = makeLocation(options.url || 'https://www.youtube.com/');
    const files = [], alerts = [], clipboard = [];
    class PageURL extends URL {}
    Object.assign(PageURL, { createObjectURL: blob => { files.push({ text: blob.text }); return 'blob:x'; }, revokeObjectURL() {} });
    const window = {};
    const context = {
        console: Object.assign({}, console, { warn() {} }),
        document, location, URL: PageURL, URLSearchParams, Date: clock.Date, MutationObserver, crypto: globalThis.crypto,
        CustomEvent: FakeEvent, Blob: class { constructor(parts) { this.text = parts.join(''); } },
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        browser: { storage: { local: storage, onChanged: storage.onChanged } },
        navigator: { clipboard: { writeText: async text => { clipboard.push(text); } } },
        alert: text => alerts.push(text), confirm: () => true,
        addEventListener: (type, fn) => listen(window, type, fn), removeEventListener() {}
    };
    context.window = context;
    vm.createContext(context);
    for (const file of ['feature-core.js', 'youtube-workspace.js']) vm.runInContext(source(file), context, { filename: file });
    await clock.advance(options.settle == null ? 1000 : options.settle);
    return {
        api: context.YTBYouTubeWorkspace, document, location, clock, storage, files, alerts, clipboard,
        collections: () => storage.store.data.ytCollections,
        byText: text => document.querySelectorAll('button').find(b => b.textContent === text),
        byLabel: label => document.querySelectorAll('button').find(b => b.getAttribute('aria-label') === label),
        async navigate(next, change) {
            location.go(next);
            if (change) change();
            dispatch(document, new FakeEvent('yt-navigate-finish'));
            await clock.advance(1000);
        }
    };
}

/* ---- Twitch ------------------------------------------------------------------- */

const ranges = pairs => ({ length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] });

// A live <video>: it plays while there is downloaded data. The test can
// freeze it, cut the download, pause it or give it an error. empty: nothing
// has been downloaded until arrive().
function liveVideo(clock, { ahead = 6, start = 100, duration = Infinity, empty = false } = {}) {
    const video = h('video');
    let base = start, since = clock.now(), playing = true, frozen = empty;
    let downloaded = start + ahead, feeding = true, feedSince = clock.now();
    const end = () => downloaded + (feeding ? (clock.now() - feedSince) / 1000 : 0);
    const time = () => Math.min(base + (playing && !frozen ? (clock.now() - since) / 1000 : 0), end());
    const settle = () => { base = time(); since = clock.now(); };
    Object.assign(video, {
        seeks: [], plays: 0, loads: 0, error: null, networkState: 2, currentSrc: 'blob:x', ended: false, seeking: false,
        play() { video.plays++; settle(); playing = true; return Promise.resolve(); },
        pause() { settle(); playing = false; },
        load() { video.loads++; },
        freeze(on) { settle(); frozen = on; },
        arrive() { empty = false; video.freeze(false); },
        stopFeed() { downloaded = end(); feeding = false; }
    });
    Object.defineProperties(video, {
        currentTime: { get: time, set(value) { video.seeks.push(+value.toFixed(2)); base = Math.min(value, end()); since = clock.now(); } },
        paused: { get: () => !playing },
        duration: { get: () => duration },
        buffered: { get: () => ranges(empty ? [] : [[Math.max(0, time() - 30), end()]]) },
        seekable: { get: () => ranges([[0, Number.isFinite(duration) ? duration : end()]]) },
        readyState: { get: () => frozen || end() - time() < 0.05 ? 2 : 4 }
    });
    return video;
}

const twitchPlayer = video => h('div', { class: 'video-player__container', 'data-a-target': 'video-player' }, video,
    h('div', { class: 'player-controls__right-control-group' }));

// As twitch.js runs it: maintenance every 2.5 s, each change of the stored
// record, each batch of mutations outside its own elements, each address.
async function openExperience(options = {}) {
    const clock = options.clock || makeClock();
    const document = createDocument(...(options.body || []));
    const storage = options.storage || sharedStorage({ data: options.data || { settings: {} } });
    const location = makeLocation(options.url || 'https://www.twitch.tv/somechannel');
    const toasts = [];
    const module = { exports: {} };
    new Function('module', 'exports', 'globalThis', 'navigator', source('twitch-experience.js'))(
        module, module.exports, { YTBFeatures: undefined }, { onLine: true });
    const window = {
        document, navigator: { clipboard: { writeText: async () => {} } }, innerWidth: 1600, innerHeight: 900,
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, addEventListener() {}, removeEventListener() {},
        FileReader: class { readAsText(file) { this.result = file.text; this.onload(); } }
    };
    const controller = module.exports.createController({
        document, window, location, console: Object.assign({}, console, { warn() {} }), now: clock.now,
        api: { storage: { local: storage, onChanged: storage.onChanged } },
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        toast: text => toasts.push(text), getVideo: options.video ? () => options.video : undefined
    });
    controller.updateState(copy(storage.store.data));
    storage.onChanged.addListener(changes => { if (changes.data) controller.updateState(changes.data.newValue); });
    clock.setInterval(() => controller.maintenance(), 2500);
    const own = '#ytbtw-chat-overlay,#ytbtw-player-experience,#ytbtw-sidebar-tools,#ytbtw-sidebar-manager';
    new MutationObserver(records => controller.processMutations(records.filter(r => !r.target.closest(own))))
        .observe(document.documentElement);
    await clock.advance(options.settle == null ? 3000 : options.settle);
    return {
        controller, document, location, clock, storage, toasts,
        byText: text => document.querySelectorAll('button').find(b => b.textContent === text)
    };
}

module.exports = { openWorkspace, openExperience, liveVideo, twitchPlayer, ranges, h, FakeEvent, dispatch, sharedStorage, makeClock };
