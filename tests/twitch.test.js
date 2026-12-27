/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { NodeFilter, h, createDocument } = require('./mini-dom');
const { fakeAudio } = require('./fake-audio');

const AUDIO_PATH = path.join(__dirname, '..', 'src', 'player-audio.js');
const TWITCH_PATH = path.join(__dirname, '..', 'src', 'twitch.js');

// Loads twitch.js without init(): no storage load, observers or intervals.
// Time is manual: advance() moves Date.now() and runs due timers.
function loadTwitch(options = {}) {
    const document = createDocument(...(options.body || []));
    document.hidden = options.hidden !== false;
    const sent = [];
    const saved = [];
    const clock = { now: 1700000000000 };
    const timers = new Map();
    let timerId = 0;
    const context = {
        console,
        URL,
        URLSearchParams,
        NodeFilter,
        document,
        location: {
            hostname: 'www.twitch.tv',
            pathname: options.pathname || '/drops/inventory',
            hash: '#ytbtw-autoclaim',
            search: '',
            href: 'https://www.twitch.tv' + (options.pathname || '/drops/inventory') + '#ytbtw-autoclaim'
        },
        browser: {
            runtime: {
                onMessage: { addListener() {} },
                // Chromium relays emote lookups through the background service
                // worker (ytb-fetch-json); answer them the way it does.
                sendMessage: async message => {
                    if (message && message.action === 'ytb-fetch-json') {
                        const r = await context.fetch(message.url);
                        return r.ok ? { ok: true, data: await r.json() } : { ok: false, error: 'HTTP ' + r.status };
                    }
                    sent.push(message);
                },
                getURL: p => 'moz-extension://test/' + p
            },
            storage: {
                local: { get: async () => ({}), set: async items => { saved.push(items); } },
                onChanged: { addListener() {}, removeListener() {} }
            }
        },
        fetch: options.fetch || (() => new Promise(() => {})),
        CustomEvent: class CustomEvent {
            constructor(type, init) { this.type = type; this.detail = init && init.detail; }
        },
        Event: class Event {
            constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); }
        },
        // Only what the wheel handler asks of it.
        getComputedStyle: element => ({ overflowY: element.overflowY || 'visible' }),
        MutationObserver: class MutationObserver { observe() {} disconnect() {} },
        Date: class FakeDate extends Date {
            static now() { return clock.now; }
        },
        setTimeout(fn, ms) {
            timers.set(++timerId, { fn, at: clock.now + (ms || 0) });
            return timerId;
        },
        clearTimeout(id) { timers.delete(id); },
        setInterval: () => 0,
        clearInterval() {},
        requestAnimationFrame() {},
        // Page-world bridges (page-twitch.js) talk over window messages.
        addEventListener() {},
        removeEventListener() {},
        postMessage() {}
    };
    context.window = context;
    context.self = context;
    // Loaded before twitch.js, as in the manifest.
    context.YTBFeatures = require('../src/feature-core.js');
    if (options.AudioContext) context.AudioContext = options.AudioContext;

    let source = fs.readFileSync(TWITCH_PATH, 'utf8');
    const hook = `
    self.__YTBTW_TEST__ = {
        isDropClaimLabel,
        claimInventoryHere,
        autoClaimDrops,
        autoClaim,
        maybeFetchEmotes,
        categoryFromTarget,
        ensureBoostGraph,
        setVolumeBoost,
        updateBoostUI,
        setTwCompressor,
        ensureWheelListener,
        onPlayerWheel,
        applyPlaybackProfile,
        runAll: () => runAll(false),
        retire: retireInstance,
        // What a settings change from storage does.
        applySettings(input) { state.settings = Object.assign({}, DEFAULT_SETTINGS, input); rebuildDerived(); },
        getSettings() { return settings; },
        // 4.8.15 and earlier had no instance id here.
        instanceId: typeof INSTANCE_ID === 'undefined' ? '' : INSTANCE_ID,
        configure(input) { settings = Object.assign({}, DEFAULT_SETTINGS, input); },
        // What init() does for a tab opened at #ytbtw-autoclaim.
        armInventoryClose() { inventoryArmedAt = Date.now(); },
        setChat(container) { chatContainer = container; },
        emotes() { return emoteMap; },
        emoteRound() { return { inFlight: emoteFetchInFlight, loaded: emoteGlobalsLoaded }; }
    };
`;
    const marker = /    init\(\);\r?\n\}\)\(\);\s*$/;
    assert.match(source, marker, 'twitch test hook marker must stay stable');
    source = source.replace(marker, hook + '})();');
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(AUDIO_PATH, 'utf8'), context, { filename: AUDIO_PATH });
    vm.runInContext(source, context, { filename: TWITCH_PATH });

    function advance(ms) {
        const until = clock.now + ms;
        for (;;) {
            const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            timers.delete(due[0]);
            clock.now = Math.max(clock.now, due[1].at);
            due[1].fn();
        }
        clock.now = until;
    }

    return Object.assign(context.__YTBTW_TEST__, { document, sent, saved, advance });
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('drop claim labels cover Twitch UI languages and fail closed', () => {
    const tw = loadTwitch();
    for (const label of ['Claim Now', 'Claim', ' Claim\n  Now ', 'Jetzt abholen',
        'Reclamar ahora', '今すぐ入手', 'Kiváltás most!', 'Şimdi Al']) {
        assert.equal(tw.isDropClaimLabel(label), true, label);
    }
    // "Connect" sits beside "Claim Now" in the same reward component; bare
    // "Abholen"/"Riscatta" are also Twitch's "Redeem"/"Claim" elsewhere.
    for (const label of ['Connect', 'Verknüpfen', 'Abholen', 'Riscatta', 'Claimed',
        'Claim the previous reward to start earning progress toward this one', '']) {
        assert.equal(tw.isDropClaimLabel(label), false, label);
    }
});

test('the inventory pass clicks claim controls in main only', () => {
    const claim = h('button', {}, h('div', { 'data-a-target': 'tw-core-button-label-text' }, 'Jetzt abholen'));
    const connect = h('button', {}, 'Verknüpfen');
    const disabled = h('button', { disabled: true }, 'Jetzt abholen');
    const popoverLink = h('a', { href: '/drops/inventory' }, 'Claim');
    const outside = h('button', {}, 'Claim Now');
    const tw = loadTwitch({
        body: [h('nav', {}, outside), h('main', {}, claim, connect, disabled, popoverLink)]
    });

    assert.equal(tw.claimInventoryHere(), 1);
    assert.equal(claim.clicks, 1);
    assert.equal(connect.clicks + disabled.clicks + popoverLink.clicks + outside.clicks, 0);
});

test('an auto-claim tab waits for the inventory to render before closing', () => {
    const main = h('main', {});
    const tw = loadTwitch({ body: [main] });
    tw.configure({});
    tw.armInventoryClose();

    // The first passes run before Twitch has rendered the inventory.
    tw.autoClaimDrops();
    tw.advance(2500); tw.autoClaimDrops();
    tw.advance(2500); tw.autoClaimDrops();
    tw.advance(2500); tw.autoClaimDrops();
    assert.deepEqual(tw.sent, [], 'no close before anything could be claimed');

    const claim = h('button', {}, 'Claim Now');
    main.appendChild(claim);
    tw.advance(2500); tw.autoClaimDrops();
    assert.equal(claim.clicks, 1);
    claim.remove();   // Twitch swaps the button out once the claim lands

    tw.advance(2500); tw.autoClaimDrops();
    assert.deepEqual(tw.sent, [], 'the claim request gets time to go out');
    tw.advance(4000); tw.autoClaimDrops();
    assert.deepEqual(tw.sent.map(m => m.action), ['ytbtw-close-self']);
    tw.advance(10000); tw.autoClaimDrops();
    assert.equal(tw.sent.length, 1, 'asks to close once');
});

test('an auto-claim tab with nothing to claim gives up, unless the user is on it', () => {
    const idle = loadTwitch({ body: [h('main', {})] });
    idle.configure({});
    idle.armInventoryClose();
    for (let t = 0; t < 27500; t += 2500) { idle.autoClaimDrops(); idle.advance(2500); }
    idle.autoClaimDrops();
    assert.deepEqual(idle.sent, [], 'still waiting at 27.5 s');
    idle.advance(2500); idle.autoClaimDrops();
    assert.deepEqual(idle.sent.map(m => m.action), ['ytbtw-close-self']);

    const watched = loadTwitch({ body: [h('main', {})], hidden: false });
    watched.configure({});
    watched.armInventoryClose();
    watched.advance(31000); watched.autoClaimDrops();
    assert.deepEqual(watched.sent, [], 'a tab the user switched to stays open');
});

// The channel-points bonus as the live summary renders it (2026-11-07).
function pointsSummary() {
    const icon = h('div', { class: 'claimable-bonus__icon' });
    const button = h('button', { 'aria-label': 'Claim Bonus' }, icon);
    const summary = h('div', { 'data-test-selector': 'community-points-summary' }, button);
    return { summary, button, icon };
}

function loadChannel(summary) {
    const tw = loadTwitch({ body: [summary], pathname: '/opie420247', hidden: false });
    tw.configure({});
    tw.toastText = () => {
        const el = tw.document.getElementById('ytbtw-toast');
        return el ? el.textContent : '';
    };
    return tw;
}

test('channel points: a disabled claim button is never clicked or reported', () => {
    // The grey chest found live: Twitch's earlier claim never settled.
    const { summary, button } = pointsSummary();
    button.disabled = true;
    const tw = loadChannel(summary);
    for (let t = 0; t < 60000; t += 2500) { tw.autoClaim(); tw.advance(2500); }
    assert.equal(button.clicks, 0);
    assert.equal(tw.toastText(), '');
});

test('channel points: "Claimed" waits for Twitch to remove the bonus', () => {
    const { summary, button } = pointsSummary();
    const tw = loadChannel(summary);
    tw.autoClaim();
    assert.equal(button.clicks, 1);
    assert.equal(tw.toastText(), '', 'nothing is claimed yet when the click goes out');

    button.disabled = true;   // Twitch's request is in flight
    tw.advance(250);
    assert.equal(tw.toastText(), '');
    button.disabled = false;  // settled; the bonus slides out
    tw.advance(250);
    assert.equal(tw.toastText(), '');
    button.remove();
    tw.advance(250);
    assert.equal(tw.toastText(), 'Claimed channel points +bonus');
});

test('channel points: a claim Twitch rejects is not reported as claimed', () => {
    const { summary, button, icon } = pointsSummary();
    const tw = loadChannel(summary);
    tw.autoClaim();
    button.disabled = true;
    tw.advance(250);
    button.disabled = false;  // red error state: the icon loses its class
    icon.classList.remove('claimable-bonus__icon');
    tw.advance(250);
    tw.autoClaim();
    assert.equal(button.clicks, 1, 'the error state is not clicked again');
    tw.advance(2000);
    button.remove();          // Twitch drops the bonus 2 s after an error
    tw.advance(250);
    assert.equal(tw.toastText(), 'Twitch couldn’t claim the channel points bonus');
});

test('channel points: a claim that never settles is reported once, not retried', () => {
    const { summary, button } = pointsSummary();
    const tw = loadChannel(summary);
    tw.autoClaim();
    button.disabled = true;   // "failed integrity check" and no way to answer it
    for (let t = 0; t < 30000; t += 2500) { tw.advance(2500); tw.autoClaim(); }
    assert.equal(tw.toastText(), 'Twitch hasn’t confirmed the channel points claim');
    tw.document.getElementById('ytbtw-toast').textContent = '';
    for (let t = 0; t < 60000; t += 2500) { tw.advance(2500); tw.autoClaim(); }
    assert.equal(button.clicks, 1);
    assert.equal(tw.toastText(), '', 'the stuck notice is shown once');
});

// Markup shapes below mirror the live pages (2026-11-01).
function sideNavCard(login, category) {
    return h('div', { class: 'side-nav-card' },
        h('a', { 'data-test-selector': 'followed-channel', href: '/' + login },
            h('div', { 'data-a-target': 'side-nav-card-metadata' },
                h('p', { 'data-a-target': 'side-nav-title', title: login }, login),
                h('p', { title: category }, category))));
}

test('a right-click anywhere on a Browse category card means that category', () => {
    const boxArt = h('img', { alt: 'Just Chatting cover image' });
    const irlPill = h('button', { 'data-a-target': 'IRL', 'aria-label': 'Tag, IRL' }, 'IRL');
    const padding = h('div', {});
    const tw = loadTwitch({
        pathname: '/directory',
        body: [h('div', { class: 'tw-tower' },
            h('div', {},
                h('a', { 'data-a-target': 'tw-box-art-card-link', href: '/directory/category/just-chatting' }, boxArt),
                h('h2', { title: 'Just Chatting' }, h('a', { href: '/directory/category/just-chatting' }, 'Just Chatting')),
                h('a', { href: '/directory/category/just-chatting' }, '269K viewers'),
                padding, irlPill))]
    });
    for (const target of [boxArt, irlPill, padding]) {
        assert.deepEqual({ ...tw.categoryFromTarget(target) }, { slug: 'just-chatting', name: 'Just Chatting' });
    }
});

test('a home shelf category card is named by its title, not its whole text', () => {
    const viewers = h('p', {}, '266K live viewers');
    const tw = loadTwitch({
        pathname: '/',
        body: [h('a', { href: '/directory/category/just-chatting' },
            h('p', { title: 'Just Chatting' }, 'Just Chatting'),
            h('span', { title: 'IRL' }, 'IRL'),
            viewers)]
    });
    assert.deepEqual({ ...tw.categoryFromTarget(viewers) }, { slug: 'just-chatting', name: 'Just Chatting' });
});

test('stream cards and the featured carousel resolve to their own category', () => {
    const thumb = h('img', {});
    const video = h('video', {});
    const tw = loadTwitch({
        pathname: '/',
        body: [
            h('div', { 'data-a-target': 'front-page-carousel' },
                video, h('a', { href: '/anniesatv' }, 'anniesatv'),
                h('a', { href: '/directory/category/aion-2' }, 'AION 2')),
            h('article', {},
                h('a', { 'data-a-target': 'preview-card-image-link', href: '/jantuneee' }, thumb),
                h('a', { 'data-a-target': 'preview-card-game-link', href: '/directory/category/wardogs' }, 'WARDOGS'),
                h('a', { href: '/directory/all/tags/PUBG' }, 'PUBG'))
        ]
    });
    assert.deepEqual({ ...tw.categoryFromTarget(thumb) }, { slug: 'wardogs', name: 'WARDOGS' });
    assert.deepEqual({ ...tw.categoryFromTarget(video) }, { slug: 'aion-2', name: 'AION 2' });
});

test('a sidebar card never falls through to the watched stream category', () => {
    const streamGame = h('a', { 'data-a-target': 'stream-game-link', href: '/directory/category/hunt-showdown' },
        h('span', {}, 'Hunt: Showdown 1896'));
    const other = sideNavCard('someone', 'Just Chatting');
    const same = sideNavCard('arskanator', 'Hunt: Showdown 1896');
    const tw = loadTwitch({ pathname: '/arskanator', body: [h('nav', {}, other, same), h('main', {}, streamGame)] });

    // Only a name: matched against a category link on the page when there is one.
    assert.deepEqual({ ...tw.categoryFromTarget(same.querySelector('p[title="Hunt: Showdown 1896"]')) },
        { slug: 'hunt-showdown', name: 'Hunt: Showdown 1896' });
    assert.deepEqual({ ...tw.categoryFromTarget(other.querySelector('p[title="Just Chatting"]')) },
        { slug: '', name: 'Just Chatting' }, 'unresolved, not hunt-showdown');
    // A right-click elsewhere on the channel page still means the stream's category.
    assert.equal(tw.categoryFromTarget(h('div', {})).slug, 'hunt-showdown');
});

test('collection shelves and pages are reported as collections, not categories', () => {
    const heading = h('a', { href: '/directory/collection/just-chatting-irl-streams' }, 'Just Chatting & IRL');
    const showAll = h('a', { href: '/directory/collection/just-chatting-irl-streams' }, 'Show all');
    const home = loadTwitch({ pathname: '/', body: [h('h2', {}, heading), showAll] });
    assert.deepEqual({ ...home.categoryFromTarget(heading) }, { slug: '', collection: true });
    assert.deepEqual({ ...home.categoryFromTarget(showAll) }, { slug: '', collection: true });

    const page = loadTwitch({ pathname: '/directory/collection/just-chatting-irl-streams', body: [h('main', {})] });
    assert.deepEqual({ ...page.categoryFromTarget(h('div', {})) }, { slug: '', collection: true });
});

test('a container naming more than one category resolves to none', () => {
    const blank = h('div', {});
    const tw = loadTwitch({
        pathname: '/directory',
        body: [h('div', { class: 'tw-tower' }, h('div', {},
            h('a', { href: '/directory/category/rust' }, 'Rust'),
            h('a', { href: '/directory/category/irl' }, 'IRL'),
            blank))]
    });
    assert.equal(tw.categoryFromTarget(blank), null);
});

test('a hung emote provider holds back neither the others nor the round', async () => {
    let resolve7tv;
    const fetch = url => {
        // Accepts the connection and never answers.
        if (url.includes('frankerfacez')) return new Promise(() => {});
        if (url === 'https://api.betterttv.net/3/cached/emotes/global') {
            return Promise.resolve({ ok: true, json: async () => [{ id: 'b1', code: 'catJAM' }] });
        }
        if (url === 'https://7tv.io/v3/emote-sets/global') {
            return new Promise(resolve => {
                resolve7tv = () => resolve({
                    ok: true,
                    json: async () => ({ emotes: [{ name: 'KEKW', data: { host: { url: '//cdn.7tv.app/emote/k1' } } }] })
                });
            });
        }
        return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    };
    const text = h('span', { 'data-a-target': 'chat-message-text' }, 'catJAM hello KEKW');
    const container = h('div', { class: 'chat-scrollable-area__message-container' },
        h('div', { class: 'chat-line__message' }, text));
    const tw = loadTwitch({ pathname: '/somechannel', body: [container], fetch });
    tw.configure({ twEmotes: true });   // off by default on Chromium
    tw.setChat(container);

    tw.maybeFetchEmotes();
    await flush();
    assert.equal(tw.emotes().has('catJAM'), true, 'BTTV is published while FFZ hangs');
    assert.deepEqual(text.querySelectorAll('img.ytbtw-emote').map(img => img.alt), ['catJAM']);

    resolve7tv();
    await flush();
    assert.deepEqual(text.querySelectorAll('img.ytbtw-emote').map(img => img.alt), ['catJAM', 'KEKW'],
        'a later provider still renders into an already-rewritten message');
    assert.equal(text.textContent, ' hello ');
    assert.equal(tw.emoteRound().inFlight, true, 'FFZ is still pending');

    tw.advance(8000);
    await flush();
    assert.equal(tw.emoteRound().inFlight, false,
        'the timeout ends the round instead of waiting on FFZ forever');
    assert.equal(tw.emoteRound().loaded, true);
});

// A channel page at full volume, with the boost slider already in the player.
function boostPage(mark, saved) {
    const video = Object.assign(h('video', mark.attrs || {}), { volume: 1, muted: false }, mark.props);
    const input = h('input', { type: 'range' });
    const label = h('span', { class: 'ytbtw-boost-label' });
    const wrap = h('div', { id: 'ytbtw-boost' }, input, label);
    const audio = fakeAudio();
    const tw = loadTwitch({
        pathname: '/somechannel',
        body: [h('div', { class: 'video-player__container' }, video), wrap],
        AudioContext: audio.AudioContext
    });
    tw.configure(saved || {});
    wrap.dataset.ytbtwOwner = tw.instanceId;
    const toast = () => {
        const el = tw.document.getElementById('ytbtw-toast');
        return el ? el.textContent : '';
    };
    const container = video.parentElement;
    const fire = (type, target) => tw.document.dispatchEvent({ type, target: target || video });
    // Twitch changes the volume: the element first, then its event.
    const twitchSets = props => {
        Object.assign(tw.document.querySelector('video'), props);
        fire('volumechange');
        tw.updateBoostUI();
    };
    return {
        tw, video, container, wrap, input, label, toast, audio, fire, twitchSets, routed: audio.routed,
        heard: v => audio.level(v || video)
    };
}

// Firefox routes an element a second time without complaint, and both graphs
// then play it in full (measured on Firefox 147, 2026-11-27). The cases are
// what the element looks like once something else has it.
const ROUTED_ELSEWHERE = [
    ['another add-on, the site or a copy from before 4.8.16', { props: { mozAudioCaptured: true } },
        'something else already processes', 'off'],
    ['Forte', { props: { mozAudioCaptured: true }, attrs: { 'data-forte-wired': 'k3x9' } },
        'Forte already handles', 'off'],
    ['an updated-away copy of this add-on',
        { props: { mozAudioCaptured: true }, attrs: { 'data-ytb-boost-wired': 'previous-copy' } },
        'needs a page reload', 'reload']
];

test('a saved Twitch boost and compressor are on when the stream starts, not at the first click', () => {
    const page = boostPage({}, { twVolumeBoost: 2, twCompressorOn: true });
    page.fire('playing');
    assert.equal(page.heard(), 2);
    assert.equal(page.audio.compressed(page.video), true);
    page.fire('pointerdown', page.container);
    assert.equal(page.heard(), 2);
    assert.equal(page.routed.length, 1);
});

test('a saved Twitch boost outlives a muted start and a player that starts at 50%', () => {
    // Seen live 2026-12-23, signed out: Twitch builds the player at 100%, puts
    // its own level on it, then mutes it at 0 while the browser blocks sound.
    const page = boostPage({}, { twVolumeBoost: 2 });
    page.twitchSets({ volume: 0.5 });
    page.twitchSets({ volume: 0.5, muted: true });
    page.twitchSets({ volume: 0, muted: true });
    page.fire('playing');
    assert.equal(page.tw.getSettings().twVolumeBoost, 2, 'it was deleted on every page load');
    assert.equal(page.tw.saved.length, 0);
    assert.equal(page.wrap.classList.contains('ytbtw-hide'), true, 'no slider below 100%');

    page.twitchSets({ volume: 0.5, muted: false });
    assert.equal(page.heard(), 1, 'the boost rests while Twitch is below 100%');
    page.twitchSets({ volume: 1 });
    assert.equal(page.heard(), 2, 'Twitch is back at 100% by itself');
    assert.equal(page.label.textContent, '200%');
});

test('turning Twitch down by hand still switches the boost off', async () => {
    for (const how of ['slider', 'ArrowDown', 'ArrowLeft', 'PageDown', 'Home']) {
        const page = boostPage({}, { twVolumeBoost: 2 });
        const slider = Object.assign(h('input', { 'data-a-target': 'player-volume-slider' }), { type: 'range' });
        page.container.parentElement.append(h('div', {}, h('div', { class: 'cell' }, slider)));
        page.fire('playing');
        assert.equal(page.heard(), 2);

        if (how === 'slider') page.fire('pointerdown', slider);
        else page.tw.document.dispatchEvent({ type: 'keydown', key: how, target: slider });
        page.twitchSets({ volume: 0.9 });
        page.fire('pointerup');
        await flush();
        assert.equal(page.tw.getSettings().twVolumeBoost, 1, how);
        assert.equal(page.tw.saved.at(-1).data.settings.twVolumeBoost, 1, how);
        page.twitchSets({ volume: 1 });
        assert.equal(page.heard(), 1, 'and it does not come back at 100%');
    }
});

test('a hand on the volume of a resting boost takes the boost away instead of jumping to it', () => {
    const page = boostPage({}, { twVolumeBoost: 3 });
    page.fire('playing');
    page.twitchSets({ volume: 0.5 });
    assert.equal(page.tw.getSettings().twVolumeBoost, 3);
    page.tw.document.dispatchEvent({ type: 'keydown', key: 'ArrowUp', target: page.container });
    page.twitchSets({ volume: 1 });
    assert.equal(page.heard(), 1, 'from 50% to 100%, not to 300%');
    assert.equal(page.tw.getSettings().twVolumeBoost, 1);
});

test('with the Twitch features switched off, turning Twitch down leaves the saved boost alone', () => {
    const page = boostPage({}, { twVolumeBoost: 3, twEnabled: false });
    page.fire('playing');
    page.tw.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: page.container });
    page.twitchSets({ volume: 0.6 });
    assert.equal(page.tw.getSettings().twVolumeBoost, 3);
    assert.equal(page.tw.saved.length, 0);
});

test('scrolling the page with the keys is not a hand on the volume', () => {
    for (const volume of [0.5, 1]) {
        const page = boostPage({}, { twVolumeBoost: 2 });
        page.fire('playing');
        page.twitchSets({ volume });
        for (const key of ['ArrowDown', 'PageDown', 'End', 'ArrowUp']) {
            page.tw.document.dispatchEvent({ type: 'keydown', key, target: page.tw.document.body });
            page.tw.updateBoostUI();        // the regular pass, and any other event
            assert.equal(page.tw.getSettings().twVolumeBoost, 2, key + ' at ' + volume);
        }
        page.tw.advance(2000);
        page.twitchSets({ volume: 1 });
        assert.equal(page.heard(), 2);
    }
});

test('typing in chat with the arrow keys is not a hand on the volume', () => {
    const page = boostPage({}, { twVolumeBoost: 2 });
    page.fire('playing');
    const chat = Object.assign(h('div'), { isContentEditable: true });
    page.tw.document.dispatchEvent({ type: 'keydown', key: 'ArrowUp', target: chat });
    page.twitchSets({ volume: 0.5 });
    assert.equal(page.tw.getSettings().twVolumeBoost, 2);
});

test('a new channel\'s player gets the boost and the compressor too', () => {
    const page = boostPage({}, { twVolumeBoost: 2, twCompressorOn: true });
    page.fire('playing');
    const next = Object.assign(h('video'), { volume: 1, muted: false });
    page.video.remove();
    page.container.append(next);
    page.fire('playing', next);
    assert.equal(page.heard(next), 2, 'Twitch builds a new <video> when the channel changes');
    assert.equal(page.audio.compressed(next), true);
    assert.equal(page.audio.contexts.length, 1);
});

test('a boost changed in another Twitch tab changes the sound here, not only the label', () => {
    const page = boostPage({}, { twVolumeBoost: 2 });
    page.fire('playing');
    page.tw.configure({ twVolumeBoost: 3 });
    page.tw.runAll();
    assert.equal(page.heard(), 3);
});

test('a channel profile\'s boost ends with its channel and is never saved', () => {
    const page = boostPage({ props: { volume: 0.5 } });
    page.fire('playing');
    page.tw.applyPlaybackProfile({ site: 'twitch', volumeBoost: 2 });
    assert.equal(page.heard(), 2, 'on top of any level of Twitch\'s own');
    page.tw.runAll();
    assert.equal(page.heard(), 2, 'the regular pass leaves it alone');

    page.tw.applyPlaybackProfile({ site: 'twitch', volumeBoost: null });
    assert.equal(page.heard(), 1, 'the next channel has no profile boost');
    assert.equal(page.tw.getSettings().twVolumeBoost, 1);
    assert.equal(page.tw.saved.length, 0);
});

test('with Twitch features switched off no boost starts, and a running one ends', () => {
    const off = boostPage({}, { twEnabled: false, twVolumeBoost: 2, twCompressorOn: true });
    off.fire('playing');
    off.fire('pointerdown', off.container);
    assert.equal(off.routed.length, 0);

    const page = boostPage({}, { twVolumeBoost: 2, twCompressorOn: true });
    page.fire('playing');
    page.tw.getSettings().twEnabled = false;
    page.tw.runAll();
    assert.equal(page.heard(), 1);
    assert.equal(page.audio.compressed(page.video), false);
    assert.equal(page.tw.document.getElementById('ytbtw-boost'), null, 'its slider goes too');
});

test('a volume shortcut steps an active Twitch boost and saves it once', async () => {
    const page = boostPage({}, { twVolumeBoost: 1.1 });
    page.fire('playing');
    const step = by => {
        const detail = { site: 'twitch', step: by, percent: null };
        page.tw.document.dispatchEvent({ type: 'ytb-volume-step', detail });
        return detail.percent;
    };
    assert.equal(step(-5), 105);
    assert.equal(step(-5), 100);
    assert.equal(page.heard(), 1);
    assert.equal(step(-5), null, 'without a boost the step is Twitch\'s own');
    page.tw.advance(500);
    await flush();
    assert.equal(page.tw.saved.length, 1);
    assert.equal(page.tw.saved[0].data.settings.twVolumeBoost, 1);
});

test('the Twitch volume boost routes a free player once and marks it', () => {
    const page = boostPage({});
    page.tw.setVolumeBoost(2, false);
    page.tw.setVolumeBoost(2.5, false);
    assert.equal(page.routed.length, 1);
    assert.equal(page.heard(), 2.5);
    assert.ok(page.video.dataset.ytbBoostWired, 'the marker Forte looks for, as on YouTube');
    assert.equal(page.video.dataset.ytbBoostWired, page.tw.instanceId);
    assert.equal(page.toast(), '');

    page.tw.updateBoostUI();
    assert.equal(page.wrap.classList.contains('ytbtw-blocked'), false);
    assert.equal(page.input.disabled, false);
    assert.equal(page.label.textContent, '250%');
});

for (const [who, mark, says, shows] of ROUTED_ELSEWHERE) {
    test('the Twitch volume boost leaves a player alone that ' + who + ' already routed', () => {
        const page = boostPage(mark);

        page.tw.setVolumeBoost(2, false);
        assert.equal(page.routed.length, 0, 'a second route would play the sound twice');
        assert.equal(page.tw.getSettings().twVolumeBoost, 1, 'nothing is boosted');
        assert.ok(page.toast().startsWith('Volume boost ') && page.toast().includes(says), page.toast());

        assert.equal(page.tw.setTwCompressor(true, false), false, 'the compressor needs the same route');
        assert.equal(page.routed.length, 0);
        assert.equal(page.tw.getSettings().twCompressorOn, false);
        assert.ok(page.toast().startsWith('Compressor ') && page.toast().includes(says), page.toast());

        page.tw.updateBoostUI();
        assert.equal(page.wrap.classList.contains('ytbtw-blocked'), true);
        assert.equal(page.input.disabled, true);
        assert.equal(page.label.textContent, shows);
        assert.ok(page.wrap.title.length > 40 && !/shown while volume/.test(page.wrap.title), page.wrap.title);
    });
}

test('a browser that refuses the second route on Twitch is asked once, and nothing is boosted', () => {
    const page = boostPage({ props: { sourceTaken: true } });

    page.tw.setVolumeBoost(2, false);
    assert.equal(page.routed.length, 1, 'nothing on the element told beforehand');
    assert.equal(page.tw.getSettings().twVolumeBoost, 1);
    assert.ok(page.toast().includes('something else already processes'), page.toast());

    assert.equal(page.tw.setTwCompressor(true, false), false);
    page.tw.setVolumeBoost(2, false);
    assert.equal(page.tw.ensureBoostGraph(), false);
    assert.equal(page.routed.length, 1, 'not tried again');
    assert.equal(page.tw.getSettings().twCompressorOn, false);

    page.tw.updateBoostUI();
    assert.equal(page.input.disabled, true);
    assert.equal(page.label.textContent, 'off');
});

test('a saved Twitch boost stays saved on a player it cannot be used on', () => {
    const page = boostPage({ props: { mozAudioCaptured: true } }, { twVolumeBoost: 2, twCompressorOn: true });

    assert.equal(page.tw.ensureBoostGraph(), false, 'the first click does not route it either');
    page.tw.updateBoostUI();
    assert.equal(page.routed.length, 0);
    assert.equal(page.label.textContent, 'off');
    assert.equal(page.wrap.classList.contains('ytbtw-boosting'), false, 'not shown as boosting at 200%');
    assert.equal(page.tw.getSettings().twVolumeBoost, 2, 'kept for the players where it works');

    // Twitch swapped in a new, free video element: the saved boost applies again.
    page.video.mozAudioCaptured = false;
    page.tw.updateBoostUI();
    assert.equal(page.input.disabled, false);
    assert.equal(page.label.textContent, '200%');
    assert.equal(page.tw.ensureBoostGraph(), true);
    assert.equal(page.routed.length, 1);
});

// A channel page as Twitch builds it (seen live 2026-11-27): the player element
// with its type, inside the frame that turns into the mini player, and the
// volume slider in the controls. The slider stands in for Twitch: an input
// event on it sets the element's volume and unmutes, as Twitch's handler does.
function wheelPage(options = {}) {
    const video = Object.assign(h('video'),
        { volume: options.volume === undefined ? 0.5 : options.volume, muted: !!options.muted }, options.videoProps);
    const slider = h('input', { type: 'range', 'data-a-target': 'player-volume-slider' });
    slider.value = String(video.muted ? 0 : video.volume);
    const sliderEvents = [];
    slider.dispatchEvent = event => {
        sliderEvents.push(event.type + ':' + slider.value);
        if (event.type === 'input' && options.twitchListens !== false) {
            video.volume = parseFloat(slider.value);
            if (video.volume > 0) video.muted = false;
        }
        return true;
    };
    const surface = h('div', { class: 'video-player__overlay' });
    const menu = h('div', { role: 'menu' }, h('button', {}, '1080p60'));
    const chatOverlay = h('section', { id: 'ytbtw-chat-overlay' }, h('div', { class: 'chat-line' }, 'hello'));
    const scroller = Object.assign(h('div', { class: 'panel' }, h('p', {}, 'long text')),
        { scrollHeight: 400, clientHeight: 120, overflowY: 'auto' });
    const player = h('div', {
        class: 'video-player', 'data-a-target': 'video-player', 'data-a-player-type': options.type || 'site'
    }, h('div', { class: 'video-player__container' }, video), surface, menu, chatOverlay, scroller,
    options.slider === false ? null : h('div', { class: 'player-controls' }, h('div', {}, slider)));
    const frame = h('div', { class: 'persistent-player', 'data-a-player-state': options.state || '' }, player);
    const audio = fakeAudio();
    const tw = loadTwitch({ pathname: '/somechannel', body: [frame], AudioContext: audio.AudioContext });
    tw.configure(options.saved || {});
    tw.ensureWheelListener();
    // One notch of a mouse wheel in Firefox: three lines.
    const wheel = (direction, more) => {
        const event = Object.assign({
            deltaY: direction === 'up' ? -3 : 3, deltaMode: 1, ctrlKey: false, target: surface,
            prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}
        }, more);
        tw.onPlayerWheel(event);
        return event;
    };
    const shown = () => {
        const el = tw.document.getElementById('ytbtw-vol-overlay');
        return el ? el.textContent : '';
    };
    const toast = () => {
        const el = tw.document.getElementById('ytbtw-toast');
        return el ? el.textContent : '';
    };
    return {
        tw, video, slider, sliderEvents, player, surface, menu, chatOverlay, scroller, wheel, shown, toast,
        routed: audio.routed, heard: () => audio.level(video)
    };
}

test('a wheel step over the Twitch player moves Twitch\'s own volume slider', () => {
    const page = wheelPage({ volume: 0.5 });

    const up = page.wheel('up');
    assert.equal(up.prevented, true, 'the page does not scroll as well');
    assert.deepEqual(page.sliderEvents, ['input:0.55', 'change:0.55'], 'through the slider, so Twitch shows and saves it');
    assert.equal(page.video.volume, 0.55);
    assert.equal(page.shown(), '🔊 55%');
    assert.equal(page.player.querySelector('#ytbtw-vol-overlay').dataset.ytbtwOwner, page.tw.instanceId);

    page.wheel('down');
    page.wheel('down');
    assert.equal(page.video.volume, 0.45);
    assert.equal(page.shown(), '🔊 45%');
    assert.equal(page.routed.length, 0, 'below 100% the sound is never routed');
    assert.equal(page.tw.saved.length, 0, 'Twitch keeps its own volume');
});

test('the wheel carries on past 100% into the boost, and back down through it', async () => {
    const page = wheelPage({ volume: 0.95 });

    page.wheel('up');
    assert.equal(page.video.volume, 1);
    assert.equal(page.tw.getSettings().twVolumeBoost, 1);
    page.sliderEvents.length = 0;

    page.wheel('up');
    page.wheel('up');
    assert.equal(page.tw.getSettings().twVolumeBoost, 1.1);
    assert.equal(page.routed.length, 1);
    assert.equal(page.heard(), 1.1);
    assert.deepEqual(page.sliderEvents, [], 'Twitch\'s slider stays at its 100%');
    assert.equal(page.shown(), '🔊 110%');

    // A burst of steps is saved once, when it has stopped.
    assert.equal(page.tw.saved.length, 0);
    page.tw.advance(600);
    await flush();
    assert.equal(page.tw.saved.length, 1);
    assert.equal(page.tw.saved[0].data.settings.twVolumeBoost, 1.1);

    page.wheel('down');
    page.wheel('down');
    assert.equal(page.tw.getSettings().twVolumeBoost, 1);
    assert.equal(page.heard(), 1);
    assert.equal(page.video.volume, 1);
    assert.equal(page.shown(), '🔊 100%');

    page.wheel('down');
    assert.equal(page.video.volume, 0.95);
    assert.deepEqual(page.sliderEvents, ['input:0.95', 'change:0.95']);
});

test('the wheel unmutes a muted Twitch player through Twitch, and can turn it down to nothing', () => {
    const page = wheelPage({ volume: 0, muted: true });

    page.wheel('down');
    assert.deepEqual(page.sliderEvents, [], 'already silent');
    assert.equal(page.shown(), '🔇 0%');

    page.wheel('up');
    assert.deepEqual(page.sliderEvents, ['input:0.05', 'change:0.05']);
    assert.equal(page.video.muted, false);
    assert.equal(page.video.volume, 0.05);
    assert.equal(page.shown(), '🔊 5%');

    page.wheel('down');
    assert.equal(page.video.volume, 0);
    assert.equal(page.shown(), '🔇 0%');
});

test('the wheel falls back to the element when Twitch has no slider or does not react to it', () => {
    const bare = wheelPage({ volume: 0.5, slider: false });
    assert.equal(bare.wheel('up').prevented, true);
    assert.equal(bare.video.volume, 0.55);

    const deaf = wheelPage({ volume: 0.5, muted: true, twitchListens: false });
    deaf.wheel('up');
    assert.deepEqual(deaf.sliderEvents, ['input:0.05', 'change:0.05'], 'Twitch is asked first');
    assert.equal(deaf.video.muted, false);
    assert.equal(deaf.video.volume, 0.05);
});

test('the front-page player and the mini player keep the page scrolling', () => {
    for (const where of [{ type: 'frontpage' }, { type: 'site_mini' }, { state: 'mini' }]) {
        const page = wheelPage(Object.assign({ volume: 0.5 }, where));
        const event = page.wheel('up');
        assert.equal(event.prevented, false, JSON.stringify(where));
        assert.equal(page.video.volume, 0.5);
        assert.deepEqual(page.sliderEvents, []);
        assert.equal(page.shown(), '');
    }
    // Twitch turns the same player element into the mini player and back.
    const page = wheelPage({ volume: 0.5 });
    page.player.setAttribute('data-a-player-type', 'site_mini');
    assert.equal(page.wheel('up').prevented, false);
    page.player.setAttribute('data-a-player-type', 'site');
    assert.equal(page.wheel('up').prevented, true);
    assert.equal(page.video.volume, 0.55);
});

test('menus and panels inside the Twitch player keep their own scrolling', () => {
    const page = wheelPage({ volume: 0.5 });
    for (const target of [page.menu.children[0], page.chatOverlay.children[0], page.scroller.children[0]]) {
        const event = page.wheel('up', { target });
        assert.equal(event.prevented, false, target.textContent);
    }
    assert.equal(page.video.volume, 0.5);
    assert.equal(page.wheel('up', { target: page.slider }).prevented, true, 'over the volume slider it is still volume');
    assert.equal(page.video.volume, 0.55);
});

test('the scroll volume setting, the master switch and Ctrl+wheel leave the wheel to the page', () => {
    for (const saved of [{ twWheelVolume: false }, { twEnabled: false }]) {
        const page = wheelPage({ volume: 0.5, saved });
        assert.equal(page.wheel('up').prevented, false, JSON.stringify(saved));
        assert.equal(page.video.volume, 0.5);
    }
    const page = wheelPage({ volume: 0.5 });
    assert.equal(page.wheel('up', { ctrlKey: true }).prevented, false, 'Ctrl+wheel zooms the page');
    assert.equal(page.video.volume, 0.5);

    // Switched off while the page is open: the next pass takes it off again.
    assert.equal(page.wheel('up').prevented, true);
    page.tw.configure({ twWheelVolume: false });
    page.tw.ensureWheelListener();
    assert.equal(page.wheel('up').prevented, false);
    assert.equal(page.video.volume, 0.55);
});

test('on a player something else routes, the wheel stops at 100% and says why once', () => {
    const page = wheelPage({ volume: 0.95, videoProps: { mozAudioCaptured: true }, saved: { twVolumeBoost: 2 } });

    page.wheel('up');
    assert.equal(page.video.volume, 1);
    assert.equal(page.toast(), '');

    page.wheel('up');
    assert.ok(page.toast().startsWith('Volume boost ') && page.toast().includes('something else already processes'), page.toast());
    assert.equal(page.shown(), '🔊 100%');
    assert.equal(page.routed.length, 0, 'a second route would play the sound twice');
    assert.equal(page.tw.getSettings().twVolumeBoost, 2, 'the saved boost is kept for players where it works');

    page.tw.document.getElementById('ytbtw-toast').textContent = '';
    page.wheel('up');
    assert.equal(page.toast(), '', 'the wheel fires in bursts');

    page.wheel('down');
    assert.equal(page.video.volume, 0.95);
});

test('a touchpad\'s small scrolls add up to one volume step', () => {
    const page = wheelPage({ volume: 0.5 });
    const pixels = deltaY => page.wheel('up', { deltaY, deltaMode: 0 });

    assert.equal(pixels(-20).prevented, true, 'the page stays put while they add up');
    pixels(-20);
    assert.equal(page.video.volume, 0.5);
    pixels(-20);
    assert.equal(page.video.volume, 0.55);

    // A change of direction starts over, and so does a pause.
    pixels(-40);
    pixels(40);
    assert.equal(page.video.volume, 0.55);
    pixels(20);
    assert.equal(page.video.volume, 0.5);
    pixels(40);
    page.tw.advance(1000);
    pixels(40);
    assert.equal(page.video.volume, 0.5);

    // One notch of a mouse wheel where the browser reports pixels.
    pixels(-100);
    assert.equal(page.video.volume, 0.55);
});

test('a copy that has been replaced lets go of the wheel and takes its level display away', () => {
    const page = wheelPage({ volume: 0.5 });
    page.wheel('up');
    assert.ok(page.tw.document.getElementById('ytbtw-vol-overlay'));

    page.tw.retire();
    assert.equal(page.tw.document.getElementById('ytbtw-vol-overlay'), null);
    assert.equal(page.wheel('up').prevented, false);
    assert.equal(page.video.volume, 0.55);
});

test('the emote picker button takes its own width out of the chat input', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'twitch.css'), 'utf8');
    const button = css.match(/#ytbtw-picker-btn \{[^}]*?\bwidth: (\d+)px;[^}]*\}/);
    const room = css.match(
        /\.chat-input__textarea:has\(#ytbtw-picker-btn\) \.chat-wysiwyg-input__editor \{\s*max-width: calc\(100% - (\d+)px\);\s*\}/);
    assert.ok(button, 'the button has a fixed width');
    assert.ok(room, 'the editor leaves room for it');
    assert.equal(room[1], button[1], 'Twitch pads the text for its own buttons only');
    assert.match(button[0], /box-sizing: border-box;/);
});

test('extension overlays let the mouse through only when scroll volume is told to reach through them', () => {
    const tw = loadTwitch({ pathname: '/somechannel' });
    const style = () => tw.document.getElementById('ytbtw-ext-passthrough');

    tw.applySettings({});
    assert.equal(style(), null, 'off by default: the overlays stay clickable');

    tw.applySettings({ twWheelOverExtensions: true });
    assert.equal(style().textContent,
        '.extensions-video-overlay-size-container iframe { pointer-events: none !important; }',
        'the overlay frame only, not the docked extensions');

    for (const off of [{ twWheelVolume: false }, { twEnabled: false }]) {
        tw.applySettings(Object.assign({ twWheelOverExtensions: true }, off));
        assert.equal(style(), null, JSON.stringify(off));
    }
});

test('a resting boost stays while Twitch is moved below 100%: another tab may be using it', () => {
    for (const how of ['slider', 'ArrowUp']) {
        const page = boostPage({}, { twVolumeBoost: 2 });
        const slider = Object.assign(h('input', { 'data-a-target': 'player-volume-slider' }), { type: 'range' });
        page.container.parentElement.append(h('div', {}, h('div', { class: 'cell' }, slider)));
        page.fire('playing');
        page.twitchSets({ volume: 0.5 });
        for (const volume of [0.6, 0.4]) {
            if (how === 'slider') page.fire('pointerdown', slider);
            else page.tw.document.dispatchEvent({ type: 'keydown', key: how, target: slider });
            page.twitchSets({ volume });
            page.fire('pointerup');
            assert.equal(page.tw.getSettings().twVolumeBoost, 2, how + ' to ' + volume);
        }
    }
});

test('the level Twitch puts on a new player is not a hand on the volume, whatever key was pressed', () => {
    const page = boostPage({ props: { currentTime: 0 } }, { twVolumeBoost: 2 });
    page.fire('playing');
    page.tw.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: page.tw.document.body });
    page.twitchSets({ volume: 0.5 });
    assert.equal(page.tw.getSettings().twVolumeBoost, 2);
    page.video.currentTime = 3;
    page.twitchSets({ volume: 1 });
    page.tw.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: page.container });
    page.twitchSets({ volume: 0.9 });
    assert.equal(page.tw.getSettings().twVolumeBoost, 1, 'and while it plays the key counts');
});
