/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { fakeQualityPlayer, replayNavigationReset } = require('./quality-fixture');
const { tileData } = require('./youtube-page.js');

// Runs the MAIN-world helper against a fake page; send() is content.js's
// postMessage of one request.
function loadPageQuality(player) {
    const listeners = [];
    const posted = [];
    const documentListeners = {};
    const context = {
        console,
        Date,
        JSON,
        location: { origin: 'https://www.youtube.com' },
        CustomEvent: class CustomEvent {
            constructor(type, init) { this.type = type; this.detail = init && init.detail; }
        },
        document: {
            getElementById: id => (id === 'movie_player' ? player : null),
            addEventListener(type, fn) { (documentListeners[type] ||= []).push(fn); },
            removeEventListener(type, fn) {
                documentListeners[type] = (documentListeners[type] || []).filter(item => item !== fn);
            },
            dispatchEvent(event) {
                (documentListeners[event.type] || []).slice().forEach(fn => fn(event));
                return true;
            }
        },
        addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
        postMessage(message) { posted.push(message); }
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'page-quality.js'), 'utf8'), context);
    // The helper only trusts messages from its own window, which inside the
    // context is the global proxy, not `context` itself.
    const pageWindow = vm.runInContext('window', context);
    const send = data => listeners.forEach(fn => fn({ source: pageWindow, data }));
    return { send, posted, document: context.document, CustomEvent: context.CustomEvent };
}

test('the MAIN-world helper keeps max quality through the post-navigation reset', () => {
    const player = fakeQualityPlayer();
    const page = loadPageQuality(player);
    let vid = 'previousVid';
    replayNavigationReset(player, next => { vid = next; },
        () => page.send({ type: 'ytb-max-quality', vid }));
    assert.equal(page.posted.length, 0, 'nothing to answer: content.js asks every pass');
});

test('the MAIN-world helper waits until the player is on the requested video', () => {
    const player = fakeQualityPlayer();
    const page = loadPageQuality(player);
    player.preferred = 'large';
    page.send({ type: 'ytb-max-quality', vid: 'nextVideo01' });
    assert.equal(player.sets, 0, "the previous video's streams are not this video's");
    player.vid = 'nextVideo01';
    page.send({ type: 'ytb-max-quality', vid: 'nextVideo01' });
    assert.equal(player.preferred, 'hd2160');
});

test('the MAIN-world helper answers a live query before dispatchEvent returns', () => {
    // As seen 2026-11-09 on a live stream: getVideoData() says isLive while
    // #movie_player no longer carries a "ytp-live" class.
    const player = { getVideoData: () => ({ video_id: 'liveStream1', isLive: true }) };
    const page = loadPageQuality(player);
    // content.js's side of the exchange.
    const ask = () => {
        let reply = null;
        const onReply = event => { reply = event.detail; };
        page.document.addEventListener('ytb-live-data', onReply);
        page.document.dispatchEvent(new page.CustomEvent('ytb-live-query'));
        page.document.removeEventListener('ytb-live-data', onReply);
        return reply;
    };
    assert.deepEqual(JSON.parse(ask()), { videoId: 'liveStream1', isLive: true });
    assert.equal(typeof ask(), 'string', 'the answer crosses worlds as a string');

    player.getVideoData = () => ({ video_id: 'normalVid01', isLive: false });
    assert.deepEqual(JSON.parse(ask()), { videoId: 'normalVid01', isLive: false });

    player.getVideoData = () => { throw new Error('player API changed'); };
    assert.equal(ask(), null, 'no answer: content.js falls back to the DOM');
    delete player.getVideoData;
    assert.equal(ask(), null);
    assert.equal(page.posted.length, 0, 'no window messages are involved');
});

test('the MAIN-world helper reads and sets the player volume before dispatchEvent returns', () => {
    // Live 2026-11 on NU75uz0b8EU: the slider says 100 while loudness
    // normalization holds the element at 0.497.
    let volume = 100, muted = true;
    const player = {
        getVolume: () => volume,
        setVolume(value) { volume = value; },
        isMuted: () => muted,
        unMute() { muted = false; }
    };
    const page = loadPageQuality(player);
    const ask = (type, detail) => {
        let reply = null;
        const onReply = event => { reply = event.detail; };
        page.document.addEventListener('ytb-volume-data', onReply);
        page.document.dispatchEvent(new page.CustomEvent(type, { detail }));
        page.document.removeEventListener('ytb-volume-data', onReply);
        return reply;
    };
    assert.deepEqual(JSON.parse(ask('ytb-volume-query')), { volume: 100 });
    assert.deepEqual(JSON.parse(ask('ytb-volume-set', '95')), { volume: 95 });
    assert.equal(muted, false, 'a level above 0 unmutes');
    assert.equal(ask('ytb-volume-set', '150'), null, 'out of range: untouched, no answer');
    assert.equal(ask('ytb-volume-set', 95), null, 'only a string crosses worlds');
    assert.equal(volume, 95);
    delete player.getVolume;
    assert.equal(ask('ytb-volume-query'), null, 'no API: content.js falls back to the DOM');
});

// content.js's side of a question about a tile or the player.
function askPage(page, what, target) {
    let reply = null;
    const onReply = event => { reply = event.detail; };
    page.document.addEventListener('ytb-' + what + '-data', onReply);
    page.document.dispatchEvent(Object.assign(new page.CustomEvent('ytb-' + what + '-query'), { target }));
    page.document.removeEventListener('ytb-' + what + '-data', onReply);
    return reply && JSON.parse(reply);
}

test('the MAIN-world helper hands over whose video a tile is, and no more', () => {
    const page = loadPageQuality(null);
    const people = [{ name: 'A', handle: 'a', id: 'UCaaaa' }, { name: 'B', handle: 'b', id: 'UCbbbb' }];
    const tile = (more, inner) => Object.assign({ querySelector: () => inner || null }, more);
    const lockup = tileData('lockup', people, 'BADGE_MEMBERS_ONLY');
    const wanted = { metadata: lockup.metadata };
    // Suggestions, whose plain `data` is an empty object; cells of a grid; an
    // outer element that knows nothing about the tile in it.
    assert.deepEqual(askPage(page, 'tile', tile({ rawProps: { data: () => lockup }, data: {} })), wanted);
    assert.deepEqual(askPage(page, 'tile', tile({ rawProps: { data: () => tileData('cell', people, 'BADGE_MEMBERS_ONLY') } })), wanted);
    assert.deepEqual(askPage(page, 'tile', tile({}, tile({ rawProps: { data: () => lockup } }))), wanted);
    const search = tileData('search', people, 'BADGE_STYLE_TYPE_MEMBERS_ONLY');
    assert.deepEqual(askPage(page, 'tile', tile({ data: Object.assign({ videoId: 'x', thumbnail: {} }, search) })), search);
    for (const nothing of [{}, { data: {} }, { data: 'text' }, { rawProps: { data() { throw new Error('changed'); } } }]) {
        assert.equal(askPage(page, 'tile', tile(nothing)), null);
    }
});

test('the MAIN-world helper says whose video the player is on', () => {
    const response = {
        videoDetails: { videoId: 'v1', channelId: 'UCaaaa', author: 'A', shortDescription: 'long' },
        microformat: { playerMicroformatRenderer: { ownerProfileUrl: 'http://www.youtube.com/@a', description: {} } }
    };
    const player = { getPlayerResponse: () => response };
    const page = loadPageQuality(player);
    assert.deepEqual(askPage(page, 'owner'), {
        videoDetails: { videoId: 'v1', channelId: 'UCaaaa', author: 'A' },
        microformat: { playerMicroformatRenderer: { ownerProfileUrl: 'http://www.youtube.com/@a' } }
    });
    delete response.microformat;
    assert.equal(askPage(page, 'owner').videoDetails.channelId, 'UCaaaa');
    player.getPlayerResponse = () => null;
    assert.equal(askPage(page, 'owner'), null);
    assert.equal(askPage(loadPageQuality(null), 'owner'), null);
});

test('the MAIN-world helper plays the original sound, and leaves a track picked by hand', () => {
    const track = id => ({ getLanguageInfo: () => ({ getId: () => id }) });
    const [german, french, original, unknown] = ['de.3', 'fr.3', 'en.4', 'und'].map(track);
    let ad = true, vid = 'videoA', state = -1, now = unknown, tracks = [german, french, original];
    const page = loadPageQuality({
        classList: { contains: name => name === 'ad-showing' && ad },
        getVideoData: () => ({ video_id: vid }), getPlayerState: () => state,
        getAvailableAudioTracks: () => tracks, getAudioTrack: () => now, setAudioTrack(choice) { now = choice; }
    });
    const ask = id => { page.send({ type: 'ytb-original-audio', vid: id }); return now; };
    assert.equal(ask('videoA') === unknown, true, 'behind an ad: a choice made now would be lost');
    now = german;
    assert.equal(ask('videoA') === original, true);
    now = german;
    [ad, state] = [false, 1];
    assert.equal(ask('videoA') === original, true, 'once more when the video itself starts');
    now = french;
    assert.equal(ask('videoA') === french, true, 'picked by hand');
    assert.equal(ask('videoB') === french, true, 'the player is still on the last video');
    vid = 'videoB';
    now = german;
    assert.equal(ask('videoB') === original, true);
    vid = 'videoC';
    [tracks, now] = [[german, french], german];
    assert.equal(ask('videoC') === german, true, 'no original among them');
});

test('the MAIN-world helper takes back a speed only while the player still has it', () => {
    const video = { playbackRate: 1 };
    let own = 1;
    const page = loadPageQuality({
        querySelector: () => video, getPlaybackRate: () => own,
        setPlaybackRate(rate) { own = video.playbackRate = rate; }
    });
    const send = (rate, was) => { page.send({ type: 'ytb-set-rate', rate, was }); return [own, video.playbackRate]; };
    assert.deepEqual(send(1.5), [1.5, 1.5]);
    assert.deepEqual(send(1, 2), [1.5, 1.5], 'another speed was chosen since');
    assert.deepEqual(send(1, 1.5), [1, 1]);
    send(1.5);
    video.playbackRate = 1.75;                  // by key: the player does not know it
    assert.deepEqual(send(1, 1.5), [1, 1.75], 'this video keeps it, the next one plays at 1x');
});
