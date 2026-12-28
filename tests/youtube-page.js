/* eslint-env node */
'use strict';

// A YouTube tab for tests that need the whole script: the real sources with
// their real start-up. The document has events but no mutation observer: a
// test that changes the page calls runAll() itself.
// (content-filter.test.js loads single functions; this one runs init().)

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeEvent, h, copy, createDocument, dispatch, makeClock, sharedStorage } = require('./page-dom.js');

const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');

/* ---- the player ----------------------------------------------------------------- */

// A <video> that raises the events a browser raises when it is changed.
function makeVideo(props = {}) {
    const video = h('video', { class: 'video-stream html5-main-video' });
    const now = Object.assign({ currentTime: 0, volume: 1, muted: false, playbackRate: 1 },
        Object.fromEntries(['currentTime', 'volume', 'muted', 'playbackRate'].filter(k => k in props).map(k => [k, props[k]])));
    const fire = type => dispatch(video, new FakeEvent(type, { bubbles: false }));
    Object.assign(video, {
        seeks: [], rates: [], duration: 600, paused: false, readyState: 4, videoWidth: 1920, videoHeight: 1080,
        currentSrc: 'blob:main', rect: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 }
    });
    for (const key of ['duration', 'paused', 'readyState', 'currentSrc', 'rect', 'mozAudioCaptured']) if (key in props) video[key] = props[key];
    Object.assign(video, {
        fire,
        getBoundingClientRect: () => video.rect,
        play() { video.paused = false; fire('play'); return Promise.resolve(); },
        pause() { video.paused = true; },
        playTo(seconds) { now.currentTime = seconds; fire('timeupdate'); },
        // A new source in the same element: an ad, or the next video.
        siteRate: () => 1,          // what the site's player puts on the next media
        loadMedia(src, extra = {}) {
            video.currentSrc = src;
            const ready = video.readyState || 4;
            video.readyState = 0;
            fire('emptied');
            const rate = video.siteRate();
            if (now.playbackRate !== rate) { now.playbackRate = rate; fire('ratechange'); }
            now.currentTime = 0;
            Object.assign(video, extra);
            video.readyState = ready;
            fire('durationchange');
            fire('loadedmetadata');
        }
    });
    const property = (key, event, record) => Object.defineProperty(video, key, {
        get: () => now[key],
        set(value) {
            if (record) record.push(value);
            if (now[key] === value) return;
            now[key] = value;
            if (event) fire(event);
        }
    });
    property('currentTime', null, video.seeks);
    property('volume', 'volumechange');
    property('muted', 'volumechange');
    property('playbackRate', 'ratechange', video.rates);
    return video;
}

// #movie_player with the calls of YouTube's player API, and its controls.
function watchPlayer(video, opts = {}) {
    const api = {
        volume: opts.volume == null ? 100 : opts.volume,
        muted: !!opts.muted,
        rate: 1,
        data: Object.assign({ video_id: 'AAAAAAAAAAA', isLive: false, title: 'Some video' }, opts.data),
        calls: []
    };
    const settingsMenu = h('div', { class: 'ytp-popup ytp-settings-menu' },
        h('div', { class: 'ytp-panel-menu' }, h('div', { class: 'ytp-menuitem' }, 'Auto-translate')));
    const player = h('div', { id: 'movie_player', class: 'html5-video-player' },
        h('div', { class: 'html5-video-container' }, video),
        h('div', { class: 'ytp-chrome-bottom' }, h('div', { class: 'ytp-progress-bar' }),
            h('div', { class: 'ytp-left-controls' },
                h('div', { class: 'ytp-volume-area' }, h('div', { class: 'ytp-volume-panel' }))),
            h('div', { class: 'ytp-right-controls' })),
        settingsMenu);
    video.muted = api.muted;
    // YouTube's player takes its own speed along to the next video, and an ad
    // plays at 1x (live 2026-12-23).
    video.siteRate = () => player.classList.contains('ad-showing') ? 1 : api.rate;
    return Object.assign(player, {
        api, settingsMenu,
        getVolume: () => api.volume,
        setVolume(value) {
            api.calls.push('setVolume(' + value + ')');
            api.volume = value;
            video.volume = value / 100;
            video.fire('volumechange');
        },
        isMuted: () => api.muted,
        mute() { api.calls.push('mute()'); api.muted = true; video.muted = true; },
        unMute() { api.calls.push('unMute()'); api.muted = false; video.muted = false; },
        getVideoData: () => api.data,
        // Set api.owner to have the player know whose video it is.
        getPlayerResponse: () => ({
            videoDetails: { videoId: api.data.video_id, channelId: (api.owner || {}).id, author: (api.owner || {}).name },
            microformat: { playerMicroformatRenderer: { ownerProfileUrl: 'http://www.youtube.com/@' + (api.owner || {}).handle } }
        }),
        setPlaybackRate(value) { api.calls.push('setPlaybackRate(' + value + ')'); api.rate = value; video.playbackRate = value; },
        getPlaybackRate: () => video.siteRate(),        // 1 during an ad, whatever the film had
        getBoundingClientRect: () => video.rect
    });
}

/* ---- background ---------------------------------------------------------------------- */

// The real background script; `message` is what a tab's sendMessage reaches.
function loadBackground(options = {}) {
    const clock = options.clock || makeClock();
    const storage = options.storage || sharedStorage();
    const onMessage = [];
    const noEvent = { addListener() {} };
    const context = {
        console, URL, URLSearchParams, TextEncoder, Blob: global.Blob, crypto: globalThis.crypto,
        AbortController, AbortSignal, Date: clock.Date,
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        fetch: options.fetch || (async () => { throw new Error('offline'); }),
        browser: {
            runtime: {
                onInstalled: noEvent, onStartup: noEvent, onMessage: { addListener: fn => onMessage.push(fn) },
                getManifest: () => ({ version: 'test' }), getURL: p => p, openOptionsPage() {}
            },
            contextMenus: { removeAll(done) { if (done) done(); }, create() {}, onClicked: noEvent },
            tabs: Object.assign({ create: async () => ({}), remove: async () => {}, sendMessage: async () => {} }, options.tabs),
            storage: {
                local: { get: keys => storage.get(keys), set: items => storage.set(items), remove: async () => {} },
                sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
                onChanged: noEvent
            }
        }
    };
    context.chrome = context.browser;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(['feature-core.js', 'common.js', 'background.js'].map(source).join('\n'), context);
    return {
        clock,
        message: (msg, sender = {}) => new Promise((resolve, reject) => {
            // Firefox answers with a promise, Chromium through sendResponse.
            const answer = onMessage[0](msg, sender, resolve);
            if (answer && typeof answer.then === 'function') answer.then(resolve, reject);
            else if (answer !== true) resolve(answer);
        })
    };
}

/* ---- the page ---------------------------------------------------------------------- */

const HOOK = `
    self.__YT__ = {
        INSTANCE_ID, runAll, persist, saveOnly, rebuildDerived, refreshMutatedComments, formatCount,
        filterTiles: tiles => processTiles(new Set(tiles), true),
        legacy: processLegacyMutationFilters,
        get state() { return state; }, get settings() { return settings; }
    };
`;

// options: url, body (elements), data (the stored record), storage (instead of
// data, to share it), background (from loadBackground), sendMessage, watched,
// localStorage, AudioContext, clock, incognito, orphaned (updated underneath)
async function openYouTube(options = {}) {
    const clock = options.clock || (options.background && options.background.clock) || makeClock();
    const storage = options.storage || sharedStorage({ data: options.data || {} });
    const document = options.document || createDocument(...(options.body || []));
    document.title = options.title || 'Some video - YouTube';
    const start = new URL(options.url || 'https://www.youtube.com/');
    const replaced = [];
    const location = { hostname: start.hostname, origin: start.origin, reload() {}, replace: url => replaced.push(url) };
    const setUrl = url => {
        const next = new URL(url, location.origin);
        Object.assign(location, { pathname: next.pathname, search: next.search, href: next.href });
    };
    setUrl(start.href);
    const watched = options.watched || new Set();
    const credited = [], totals = [];
    const page = options.localStorage || {};
    const warnings = [];
    const windowListeners = {};
    const messages = [];
    const context = {
        console: Object.assign({}, console, {
            warn: (...args) => warnings.push(args.map(a => (a && a.stack) || String(a)).join(' '))
        }),
        document, location, URL, URLSearchParams, Date: clock.Date,
        browser: {
            extension: { inIncognitoContext: !!options.incognito },
            runtime: {
                id: options.orphaned ? undefined : 'enhancer@test',
                getManifest: () => ({ version: 'test' }), onMessage: { addListener: fn => messages.push(fn) },
                sendMessage: options.background ? msg => options.background.message(msg) : options.sendMessage || (async () => null)
            },
            storage: {
                local: { get: keys => storage.get(keys), set: items => storage.set(items) },
                onChanged: storage.onChanged
            }
        },
        Event: FakeEvent, CustomEvent: FakeEvent, KeyboardEvent: FakeEvent,
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        requestAnimationFrame: fn => clock.setTimeout(fn, 16),
        MutationObserver: class { observe() {} disconnect() {} },
        getComputedStyle: el => ({ position: 'static', overflowY: el.style.overflowY || 'visible' }),
        localStorage: {
            getItem: key => key in page ? page[key] : null,
            setItem(key, value) { page[key] = String(value); },
            removeItem(key) { delete page[key]; }
        },
        confirm: () => true, postMessage() {},
        YTBWatchedDB: {
            whenReady: () => options.neverReady ? new Promise(() => {}) : Promise.resolve(), revision: () => watched.size, count: () => watched.size,
            isWatched: id => watched.has(id),
            markWatched(id) { watched.add(id); return true; },
            remove(id) { watched.delete(id); },
            recordChannelVideo: (info, id) => credited.push((info.handle || info.name) + ':' + id),
            recordChannelHidden() {}, removeHidden() {}, getChannelStats: () => null,
            setChannelTotal: (info, total) => totals.push(total)
        },
        AudioContext: options.AudioContext, innerWidth: 1600, innerHeight: 900,
        addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
        removeEventListener() {}
    };
    context.window = context;
    context.self = context;
    vm.createContext(context);
    for (const file of ['feature-core.js', 'player-audio.js', 'player-controls.js']) {
        vm.runInContext(source(file), context, { filename: file });
    }
    const end = /    init\(\);\r?\n\}\)\(\);\s*$/;
    const code = source('content.js');
    if (!end.test(code)) throw new Error('content.js no longer ends with init()');
    vm.runInContext(code.replace(end, () => HOOK + '    init();\n})();\n'), context, { filename: 'content.js' });
    await clock.advance(200);

    const event = (type, init) => new FakeEvent(type, Object.assign({ isTrusted: true }, init));
    return Object.assign(context.__YT__, {
        document, clock, storage, watched, credited, totals, replaced, warnings, setUrl,
        page: () => context.__YT__,
        // What the background script sends when the browser's right-click menu is used.
        menu: action => messages.forEach(fn => fn({ action })),
        stored: () => storage.store.data,
        fire: (target, type, init) => dispatch(target, event(type, init)),
        emit: (type, detail) => dispatch(document, event(type, { detail })),
        toast() { const el = document.getElementById('ytb-toast'); return el ? el.textContent : ''; },
        change(edit) { const next = copy(storage.store.data); edit(next); return storage.set({ data: next }); },
        // In-page navigation as YouTube does it: the address first.
        async navigate(url, meanwhile) {
            dispatch(document, event('yt-navigate-start'));
            setUrl(url);
            if (meanwhile) await meanwhile();
            dispatch(document, event('yt-navigate-finish'));
            await clock.flush();
        }
    });
}

/* ---- tiles as YouTube builds them (verified live 2026-12-23) --------------------------- */

// rows: metadata rows, each a list of texts; a text is a string or
// [text, address] for a link. list: the playlist or Mix the tile opens.
function lockup(id, { title = 'Ordinary upload', rows = [], list = '', progress, tag = 'yt-lockup-view-model' } = {}) {
    const href = '/watch?v=' + id + (list ? '&list=' + list + (list.startsWith('RD') ? '&start_radio=1' : '') : '');
    const cls = 'ytContentMetadataViewModelMetadata';
    const bar = progress == null ? null : h('yt-thumbnail-overlay-progress-bar-view-model', {},
        h('div', { class: 'ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment' }));
    if (bar) bar.querySelector('div').style.width = progress + '%';
    return h(tag, {},
        h('a', { href, class: 'ytLockupViewModelContentImage' }, ...(bar ? [bar] : [])),
        h('yt-lockup-metadata-view-model', { class: 'ytLockupMetadataViewModelHost' },
            h('h3', { class: 'ytLockupMetadataViewModelHeadingReset', title },
                h('a', { class: 'ytLockupMetadataViewModelTitle', href }, title)),
            h('yt-content-metadata-view-model', {}, ...rows.map(row => h('div', { class: cls + 'Row' },
                ...row.map(text => h('span', { class: cls + 'Text' }, Array.isArray(text)
                    ? h('a', { href: text[1] }, text[0]) : text)))))),
        h('button', { 'aria-label': 'More actions' }));
}

/* ---- the data YouTube keeps behind a tile (read live 2026-12-23) ------------------------ */

const onTap = command => ({ rendererContext: { commandContext: { onTap: { innertubeCommand: command } } } });
const channelList = people => ({
    listViewModel: {
        listItems: people.map(p => ({
            listItemViewModel: Object.assign({
                title: { content: p.name },
                subtitle: { content: '\u200e' + (p.handle ? '\u2068@' + p.handle + '\u2069 \u2022 ' : '') + '\u206823.7M subscribers\u2069' }
            }, onTap({ browseEndpoint: { browseId: p.id } }))
        }))
    }
});
const command = (people, mobile) => {
    if (people.length < 2) return people[0] && { browseEndpoint: { browseId: people[0].id, canonicalBaseUrl: '/@' + encodeURIComponent(people[0].handle) } };
    return mobile
        ? { showSheetCommand: { panelLoadingStrategy: { inlineContent: { sheetViewModel: { content: channelList(people) } } } } }
        : { showDialogCommand: { panelLoadingStrategy: { inlineContent: { dialogViewModel: { customContent: channelList(people) } } } } };
};

// kind: 'lockup' (suggestions), 'cell' (grids), 'search' or 'mobile'.
// people: { name, handle, id }, the uploader first.
function tileData(kind, people, badgeStyle) {
    if (kind === 'lockup' || kind === 'cell') {
        const image = people.length > 1 ? 'avatarStackViewModel' : 'decoratedAvatarViewModel';
        const model = {
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            metadata: {
                lockupMetadataViewModel: {
                    image: people.length ? { [image]: onTap(command(people)) } : {},
                    metadata: {
                        contentMetadataViewModel: {
                            metadataRows: [
                                { metadataParts: [{ text: { content: people.length ? people[0].name : '742K' } }] },
                                Object.assign({ metadataParts: [{ text: { content: '1 day ago' } }] },
                                    badgeStyle && { badges: [{ badgeViewModel: { badgeStyle } }] })
                            ]
                        }
                    }
                }
            }
        };
        return kind === 'cell' ? { content: { lockupViewModel: model } } : model;
    }
    const name = people[0].name + (people.length > 1 ? ' and ' + (people.length - 1) + ' more' : '');
    return Object.assign(
        { [kind === 'mobile' ? 'shortBylineText' : 'longBylineText']: { runs: [{ text: name, navigationEndpoint: command(people, kind === 'mobile') }] } },
        badgeStyle && { badges: [{ metadataBadgeRenderer: { style: badgeStyle } }] });
}

// The element with its data where YouTube has it: a function on the newer
// kinds, whose own `data` is an empty object, a plain property on the others.
function withData(element, kind, people, badgeStyle) {
    const data = tileData(kind, people, badgeStyle);
    return Object.assign(element, kind === 'lockup' || kind === 'cell' ? { rawProps: { data: () => data }, data: {} } : { data });
}

module.exports = {
    tileData, withData,
    h, makeClock, makeVideo, watchPlayer, sharedStorage, loadBackground, openYouTube, lockup, FakeEvent
};
