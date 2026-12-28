/* eslint-env node */
'use strict';

// A Twitch tab for tests that need the whole script: the real start-up, a
// storage.local that several tabs share, and a clock the test moves by hand.
// (twitch.test.js loads single functions; this one runs init() and the passes.)

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { NodeFilter, h, createDocument } = require('./mini-dom.js');
const { fakeAudio } = require('./fake-audio.js');

const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

// Chromium: page-twitch.js works in the page's own world, asked by messages,
// and the service worker fetches. Here the messages arrive at once, or with
// `slowMessages` when the clock moves on.
const PAGE_SCRIPT = fs.existsSync(path.join(__dirname, '..', 'src', 'page-twitch.js')) && source('page-twitch.js');
async function workerFetch(fetch, url) {
    try {
        const answer = await fetch(url);
        return answer.ok ? { ok: true, data: await answer.json() } : { ok: false, status: answer.status, error: 'HTTP ' + answer.status };
    } catch (error) { return { ok: false, error: error.message }; }
}

// storage.local as every tab sees it: a write reaches all of them.
function sharedStorage(initial) {
    const store = copy(initial || {});
    const listeners = new Set();
    return {
        read: () => copy(store),
        failing: 0,             // how many of the next reads fail
        refusing: 0,            // how many of the next writes fail
        writes: [],
        onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
        async get(keys) {
            if (this.failing > 0) { this.failing--; throw new Error('storage is not ready'); }
            return Object.fromEntries([].concat(keys).filter(k => k in store).map(k => [k, copy(store[k])]));
        },
        async set(items) {
            if (this.refusing > 0) { this.refusing--; throw new Error('the disk is full'); }
            this.writes.push(Object.keys(items));
            const changes = {};
            for (const [key, value] of Object.entries(items)) {
                changes[key] = { oldValue: store[key], newValue: copy(value) };
                store[key] = copy(value);
            }
            for (const fn of [...listeners]) fn(copy(changes), 'local');
        }
    };
}

const HOOK = `
    self.__TW__ = {
        INSTANCE_ID, init, runAll, apply(data) { state = normalize(data); rebuildDerived(); },
        configure(input) {
            settings = Object.assign({}, DEFAULT_SETTINGS, input);
            state.settings = Object.assign({}, settings);
        },
        // A setting changed in this tab, as the player's own controls do it.
        change(input) { Object.assign(settings, input); Object.assign(state.settings, input); },
        blocks: () => [...blockedLogins, ...blockedCatSlugs, ...blockedCatNames],
        setEmotes(entries) { emoteMap = new Map(entries); },
        emotes: () => [...emoteMap.keys()].sort().join(),
        emoteRoundRuns: () => emoteFetchInFlight,
        compileMatcherList, scanCards, ensureChatEngine, onChatMutations, chatLineText, chatFilterProcess,
        emoteProcess, maybeFetchEmotes, ensureUptime, ensureWheelListener, onPlayerWheel, onShareClick, recordClipIntent, persist, channelFromTarget, chatDraft,
        applyPlaybackProfile, updateBoostUI
    };
`;

function loadTwitch(options = {}) {
    const document = options.document || createDocument(...(options.body || []));
    document.hidden = false;
    const storage = options.storage || sharedStorage(options.stored);
    const clock = options.clock || { now: 1700000000000 };
    const host = options.host || 'www.twitch.tv';
    const at = pathname => ({ hostname: host, pathname, search: '', hash: '', origin: 'https://' + host, href: 'https://' + host + pathname });
    const location = at(options.pathname || '/somechannel');
    const sent = [];
    const timers = new Map();
    const intervals = new Map();
    let timerId = 0;
    const audio = fakeAudio();
    const fetch = options.fetch || (() => new Promise(() => {}));
    const messageListeners = new Set();
    const context = {
        console: options.console || console, URL, URLSearchParams, NodeFilter, document, location,
        browser: {
            extension: { inIncognitoContext: !!options.incognito },
            runtime: {
                id: 'enhancer@test', onMessage: { addListener() {} }, getURL: p => p,
                sendMessage: async message => {
                    if (message.action === 'ytb-fetch-json') return workerFetch(fetch, message.url);
                    sent.push(message);
                    return options.answer && options.answer(message);
                }
            },
            storage: {
                local: { get: keys => storage.get(keys), set: items => storage.set(items) },
                onChanged: storage.onChanged
            }
        },
        fetch,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        Event: class { constructor(type) { this.type = type; } },
        getComputedStyle: element => ({ overflowY: element.overflowY || 'visible', position: 'relative' }),
        MutationObserver: class { observe() {} disconnect() {} },
        localStorage: options.localStorage || { getItem: () => null, setItem() {}, removeItem() {} },
        Date: class extends Date { static now() { return clock.now; } },
        setTimeout(fn, ms) { timers.set(++timerId, { fn, at: clock.now + (ms || 0) }); return timerId; },
        clearTimeout(id) { timers.delete(id); },
        setInterval(fn, ms) { intervals.set(++timerId, { fn, ms, at: clock.now + ms }); return timerId; },
        clearInterval(id) { intervals.delete(id); },
        requestAnimationFrame(fn) { fn(); },
        addEventListener(type, fn) { if (type === 'message') messageListeners.add(fn); },
        removeEventListener(type, fn) { messageListeners.delete(fn); },
        postMessage(data) {
            const deliver = () => { for (const fn of [...messageListeners]) fn({ source: pageWindow, data }); };
            if (options.slowMessages) timers.set(++timerId, { fn: deliver, at: clock.now });
            else deliver();
        },
        dispatchEvent() { return true; },
        innerWidth: 1280, innerHeight: 720,
        navigator: { platform: options.platform || 'Win32', clipboard: { writeText: async () => {} } },
        AudioContext: audio.AudioContext
    };
    context.window = context;
    context.self = context;
    // The page's own world, for what has to change something there.
    if (options.WebSocket) Object.assign(context, { WebSocket: options.WebSocket, wrappedJSObject: context, exportFunction: fn => fn });
    vm.createContext(context);
    const pageWindow = vm.runInContext('window', context);
    if (PAGE_SCRIPT) vm.runInContext(PAGE_SCRIPT, context, { filename: 'page-twitch.js' });
    const files = ['feature-core.js', 'player-audio.js', ...(options.experience ? ['twitch-experience.js'] : [])];
    for (const file of files) vm.runInContext(source(file), context, { filename: file });
    const end = /    init\(\);\r?\n\}\)\(\);\s*$/;
    const code = source('twitch.js');
    if (!end.test(code)) throw new Error('twitch.js no longer ends with init()');
    vm.runInContext(code.replace(end, () => HOOK + '})();'), context, { filename: 'twitch.js' });

    // Runs what is due, in order of time.
    function advance(ms) {
        const until = clock.now + ms;
        for (;;) {
            const due = [...[...timers].map(([id, t]) => [t.at, id, timers]), ...[...intervals].map(([id, t]) => [t.at, id, intervals])]
                .filter(([when]) => when <= until).sort((a, b) => a[0] - b[0])[0];
            if (!due) break;
            const [when, id, list] = due;
            const timer = list.get(id);
            clock.now = Math.max(clock.now, when);
            if (list === timers) timers.delete(id);
            else timer.at += timer.ms;
            timer.fn();
        }
        clock.now = until;
    }

    return Object.assign(context.__TW__, {
        document, storage, clock, sent, audio, advance,
        goTo: pathname => Object.assign(location, at(pathname)),
        toast() { const el = document.getElementById('ytbtw-toast'); return el ? el.textContent : ''; },
        clearToast() { const el = document.getElementById('ytbtw-toast'); if (el) el.textContent = ''; }
    });
}

// The same, started the way the browser starts it.
async function openTwitch(options) {
    const tab = loadTwitch(options);
    await tab.init();
    await flush();
    return tab;
}

module.exports = { h, createDocument, flush, sharedStorage, loadTwitch, openTwitch };
