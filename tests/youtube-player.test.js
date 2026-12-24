/* eslint-env node */
'use strict';

// The watch page's player through the real start-up: wheel, playback
// profiles, ads, SponsorBlock, dislike counts, speed and quality.

const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeAudio } = require('./fake-audio.js');
const { dispatch, FakeEvent } = require('./page-dom.js');
const { h, loadBackground, lockup, makeClock, makeVideo, openYouTube, watchPlayer } = require('./youtube-page.js');

const A = 'AAAAAAAAAAA', B = 'BBBBBBBBBBB';
const url = id => 'https://www.youtube.com/watch?v=' + id;

// A watch page 1.5 s after its start. options: settings, data, sendMessage,
// background, clock, watched, incognito, video (its start values), ad (a preroll
// is on), extend (more calls of YouTube's player), body (more of the page).
async function watch(options = {}) {
    const video = makeVideo(options.video);
    const player = Object.assign(watchPlayer(video, options.player), options.extend);
    const captions = h('button', { class: 'ytp-subtitles-button', 'aria-pressed': 'false' });
    captions.addEventListener('click', () =>
        captions.setAttribute('aria-pressed', String(captions.getAttribute('aria-pressed') !== 'true')));
    player.querySelector('.ytp-right-controls').appendChild(captions);
    if (options.ad) player.classList.add('ad-showing');
    const page = await openYouTube({
        url: url(A), clock: options.clock, background: options.background, sendMessage: options.sendMessage,
        incognito: options.incognito, watched: options.watched, AudioContext: fakeAudio().AudioContext, body: [player, ...(options.body || [])],
        data: Object.assign({}, options.data, { settings: Object.assign({}, options.settings) })
    });
    await page.clock.advance(1500);
    const { document, clock } = page;
    const at = seconds => { video.seeks.length = 0; video.playTo(seconds); return video.seeks.slice(); };
    return Object.assign(page, {
        video, player, captions, at,
        captionsOn: () => captions.getAttribute('aria-pressed') === 'true',
        key: (code, key, target) => page.fire(target || document.body, 'keydown', { code, key }),
        wheel: (init, target) => page.fire(target || video, 'wheel', Object.assign({ deltaX: 0, deltaY: 0, deltaMode: 0 }, init)),
        markers: () => document.querySelectorAll('.ytb-sb-marker').map(m => m.style.left + '+' + m.style.width),
        // The player keeps its <video>: the ad's media, then the film's again.
        async ad(on, own = {}) {
            player.classList[on ? 'add' : 'remove']('ad-showing');
            video.loadMedia((on ? 'blob:ad' : 'blob:film') + clock.now(), { duration: on ? 15 : 600 });
            if (own.rate) { await clock.advance(50); video.playbackRate = own.rate; }
            await clock.advance(6000);
        },
        async next(id, own = {}) {
            await page.navigate(url(id), async () => {
                Object.assign(player.api.data, { video_id: id, title: id, isLive: !!own.live });
                if (own.before) own.before();
                if (!own.late) video.loadMedia('blob:' + id, { duration: own.duration || 600 });
                if (own.gap) await clock.advance(own.gap);      // the media is there before YouTube is done
            });
            if (own.late) { await clock.advance(own.late); video.loadMedia('blob:' + id, { duration: own.duration || 600 }); }
            if (own.rate) video.playbackRate = own.rate;
            await clock.advance(1500);
        }
    });
}

const STUDY = {
    playbackProfiles: [{ id: 'study', name: 'Study', sites: ['youtube'], speed: 1.5, captions: 'on' },
        { id: 'fast', name: 'Fast', sites: ['youtube'], speed: 2 }],
    activePlaybackProfiles: { youtube: 'study', twitch: 'default' }
};

/* ---- the wheel over the player --------------------------------------------------- */

test('a touchpad moves the volume in steps, not to an end at the first touch', async () => {
    const page = await watch({ player: { volume: 50 } });
    for (let i = 0; i < 40; i++) { page.wheel({ deltaY: -12 }); await page.clock.advance(16); }
    assert.equal(page.player.api.volume, 90, '480 px are eight steps');

    const boosted = await watch();
    for (let i = 0; i < 10; i++) { boosted.wheel({ deltaY: -12 }); await boosted.clock.advance(16); }
    assert.equal(boosted.settings.volumeBoost, 1.1, '120 px are two steps into the boost');
});

test('one wheel notch is one step, in lines or in pixels', async () => {
    for (const notch of [{ deltaMode: 1, deltaY: 3 }, { deltaMode: 1, deltaY: 6 }, { deltaMode: 0, deltaY: 120 }, { deltaMode: 2, deltaY: 1 }]) {
        const page = await watch({ player: { volume: 50 } });
        page.wheel(notch);
        assert.equal(page.player.api.volume, 45, JSON.stringify(notch));
    }
});

test('a wheel set to one or two lines a notch works too, however slowly it is turned', async () => {
    const wheel = { speedUp: 'WheelUp', speedDown: 'WheelDown' };
    for (const [lines, notches] of [[1, 3], [2, 2]]) {
        const page = await watch({ player: { volume: 50 } });
        const shortcut = await watch({ data: { inputBindings: { youtube: { enabled: true, keyboard: {}, mouse: {}, wheel } } } });
        for (let i = 0; i < notches; i++) {
            assert.equal(page.player.api.volume, 50);
            assert.equal(shortcut.video.playbackRate, 1);
            for (const tab of [page, shortcut]) { tab.wheel({ deltaMode: 1, deltaY: -lines }); await tab.clock.advance(1000); }
        }
        assert.equal(page.player.api.volume, 55, lines + ' line(s)');
        assert.ok(shortcut.video.playbackRate > 1, lines + ' line(s)');
    }
});

test('the wheel leaves the page what is the page\'s: zoom, sideways, menus', async () => {
    const page = await watch({ player: { volume: 50 }, settings: { sbEnabled: true }, sendMessage: async () => [] });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    const cases = {
        'Ctrl and wheel': [{ deltaY: -120, ctrlKey: true }],
        'sideways': [{ deltaX: 40 }],
        'YouTube\'s settings menu': [{ deltaY: 120 }, page.player.settingsMenu.querySelector('.ytp-menuitem')],
        'the SponsorBlock panel': [{ deltaY: 120 }, page.document.getElementById('ytb-sb-panel')]
    };
    for (const [name, [init, target]] of Object.entries(cases)) {
        assert.equal(page.wheel(init, target).defaultPrevented, false, name);
        assert.equal(page.player.api.volume, 50, name);
    }
});

test('a wheel shortcut follows the same rules: steps, zoom, menus', async () => {
    const wheel = { speedUp: 'WheelUp', speedDown: 'WheelDown' };
    const page = await watch({ data: { inputBindings: { youtube: { enabled: true, keyboard: {}, mouse: {}, wheel } } } });
    const speed = () => page.video.playbackRate;
    const turn = async (init, target) => {
        const event = page.wheel(init, target);
        await page.clock.advance(20);
        return event.defaultPrevented;
    };
    for (let i = 0; i < 4; i++) assert.equal(await turn({ deltaY: -12 }), true, 'the page does not scroll');
    assert.equal(speed(), 1, '48 px of a touchpad are not a notch yet');
    await turn({ deltaY: -12 });
    const one = speed();
    assert.ok(one > 1);
    await turn({ deltaY: 120 });
    assert.equal(speed(), 1, 'one notch of a wheel is one step');

    assert.equal(await turn({ deltaY: -120, ctrlKey: true }), false);
    assert.equal(await turn({ deltaY: -120 }, page.player.settingsMenu.querySelector('.ytp-menuitem')), false);
    assert.equal(speed(), 1);
    assert.equal(page.player.api.volume, 100, 'the volume is not what this wheel changes');
});

test('Firefox gives lines only to a page that asks for the unit first', async () => {
    const page = await watch({ player: { volume: 50 } });
    let unit = '';
    // FakeEvent copies plain values: put the getters on the event itself.
    dispatch(page.video, Object.defineProperties(new FakeEvent('wheel'), Object.getOwnPropertyDescriptors({
        get deltaY() { unit = unit || 'px'; return unit === 'px' ? 48 : 3; },
        get deltaMode() { unit = unit || 'line'; return unit === 'px' ? 0 : 1; }
    })));
    assert.equal(page.player.api.volume, 45, 'a notch of 48 px alone would be less than a step');
});

test('turning a muted player down keeps it muted, whatever boost is saved', async () => {
    const page = await watch({ settings: { volumeBoost: 3 } });
    page.player.mute();
    page.wheel({ deltaMode: 1, deltaY: 3 });
    assert.equal(page.player.api.muted, true);
});

test('volume steps without a boost are not saved', async () => {
    const page = await watch({ player: { volume: 50 } });
    const before = page.storage.writes.length;
    for (let i = 0; i < 5; i++) { page.wheel({ deltaMode: 1, deltaY: 3 }); await page.clock.advance(1000); }
    assert.equal(page.player.api.volume, 25);
    assert.equal(page.storage.writes.length, before);
});

/* ---- profiles, ads and previews ------------------------------------------------------ */

test('a hover preview does not bring back what the user has just changed', async () => {
    const preview = makeVideo({ readyState: 0, currentSrc: '', rect: { left: 1300, top: 300, right: 1700, bottom: 520, width: 400, height: 220 } });
    const page = await watch({ data: STUDY, body: [h('ytd-video-preview', {}, preview)] });
    assert.deepEqual([page.video.playbackRate, page.captionsOn()], [1.5, true]);
    page.key('BracketRight', ']');
    page.captions.click();
    preview.readyState = 4;
    preview.loadMedia('blob:preview');
    await page.clock.advance(3000);
    assert.deepEqual([page.video.playbackRate, page.captionsOn()], [1.75, false]);
    assert.equal(preview.playbackRate, 1, 'and the preview itself plays as YouTube plays it');
});

test('an ad break ends with the speed and captions it started with', async () => {
    const page = await watch({ data: STUDY });
    page.key('BracketRight', ']');
    page.captions.click();
    await page.clock.advance(2000);
    await page.ad(true);
    assert.equal(page.video.playbackRate, 1, 'the ad plays as it is');
    await page.ad(false);
    assert.deepEqual([page.video.playbackRate, page.captionsOn()], [1.75, false]);

    await page.ad(true);
    await page.ad(false, { rate: 1.5 });      // YouTube's own memory of the speed
    assert.equal(page.video.playbackRate, 1.75, 'YouTube putting its own speed back is not a choice of the user');

    await page.next(B, { late: 300 });
    assert.deepEqual([page.video.playbackRate, page.captionsOn()], [1.5, true], 'the next video starts with the profile');
});

test('an ad break brings back a speed set without a profile, and the default speed only once', async () => {
    const page = await watch();
    for (let i = 0; i < 4; i++) page.key('BracketRight', ']');
    await page.clock.advance(2000);
    await page.ad(true);
    await page.ad(false);
    assert.equal(page.video.playbackRate, 2);

    const usual = await watch({ settings: { ytSpeedDefault: 1.5 } });
    assert.equal(usual.video.playbackRate, 1.5);
    usual.key('Backslash', '\\');
    await usual.clock.advance(2000);
    await usual.ad(true);
    await usual.ad(false);
    assert.equal(usual.video.playbackRate, 1, 'back to 1x by hand stays 1x');
});

test('a video that opens with an ad gets its profile after the ad', async () => {
    const page = await watch({ data: STUDY, ad: true, video: { duration: 15 } });
    await page.ad(false);
    assert.deepEqual([page.video.playbackRate, page.captionsOn()], [1.5, true]);
    await page.next(B, { before: () => page.player.classList.add('ad-showing'), duration: 15 });
    await page.ad(false);
    assert.equal(page.video.playbackRate, 1.5);
});

test('browsing with the miniplayer changes nothing on it', async () => {
    const page = await watch({ data: STUDY, settings: { volumeBoost: 2 } });
    page.key('BracketRight', ']');
    page.captions.click();
    page.player.mute();
    await page.clock.advance(2000);
    for (const path of ['', 'feed/subscriptions', 'feed/history']) {
        await page.navigate('https://www.youtube.com/' + path);
        await page.clock.advance(2000);
    }
    assert.deepEqual([page.video.playbackRate, page.captionsOn(), page.player.api.muted], [1.75, false, true]);
});

test('another profile picked in the popup applies at once', async () => {
    const page = await watch({ data: STUDY });
    await page.change(data => { data.activePlaybackProfiles.youtube = 'fast'; });
    await page.clock.advance(1000);
    assert.equal(page.video.playbackRate, 2);
});

test('applying a profile stores nothing', async () => {
    const page = await watch({ data: STUDY });
    await page.next(B);
    await page.clock.advance(5000);
    assert.equal(page.video.playbackRate, 1.5);
    assert.deepEqual(page.storage.writes, []);
});

test('an ad break does not bring back the speed of an earlier visit to the video', async () => {
    const page = await watch({ settings: { ytSpeedDefault: 1.5 } });
    page.key('Backslash', '\\');
    await page.clock.advance(2000);
    assert.equal(page.video.playbackRate, 1);
    await page.next(B);
    await page.next(A);
    await page.clock.advance(5000);
    assert.equal(page.video.playbackRate, 1.5);
    await page.ad(true);
    await page.ad(false);
    assert.equal(page.video.playbackRate, 1.5);
});

test('muting survives an ad break with a saved boost', async () => {
    const page = await watch({ settings: { volumeBoost: 2 } });
    page.player.mute();
    await page.ad(true);
    await page.ad(false);
    assert.equal(page.player.api.muted, true);
});

test('the quality of a profile wins over "Auto max quality"', async () => {
    const quality = { now: 'auto' };
    const page = await watch({
        settings: { maxQuality: true },
        data: {
            playbackProfiles: [{ id: 'save', name: 'Data saver', sites: ['youtube'], quality: '720' }],
            activePlaybackProfiles: { youtube: 'save', twitch: 'default' }
        },
        extend: {
            getAvailableQualityLevels: () => ['hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'auto'],
            getPreferredQuality: () => quality.now, getPlayerState: () => 1,
            setPlaybackQualityRange(level) { quality.now = level; }, setPlaybackQuality(level) { quality.now = level; }
        }
    });
    await page.clock.advance(30000);
    assert.equal(quality.now, 'hd720');
    quality.now = 'auto';
    await page.next(B);
    await page.clock.advance(30000);
    assert.equal(quality.now, 'hd720', 'on the next video as well');
    await page.change(data => { data.activePlaybackProfiles.youtube = 'default'; });
    await page.clock.advance(30000);
    assert.equal(quality.now, 'hd2160', 'without the profile the best one again');
});

/* ---- speed per channel --------------------------------------------------------------------- */

const ownerLine = handle => h('ytd-video-owner-renderer', {}, h('a', { href: '/@' + handle }, handle));

test('a channel can be remembered at 1x when the default speed is another', async () => {
    const page = await watch({ settings: { ytSpeedPerChannel: true, ytSpeedDefault: 1.5 }, body: [ownerLine('alpha')] });
    page.key('Backslash', '\\');
    await page.clock.advance(2000);
    await page.next(B);
    await page.clock.advance(5000);
    assert.equal(page.video.playbackRate, 1);
    page.key('BracketRight', ']');
    page.key('BracketRight', ']');
    await page.clock.advance(2000);
    assert.equal(Object.keys(page.stored().ytChannelSpeeds || {}).length, 0, 'the default itself needs no entry');
});

// Two channels in turn: `to(id, handle)` opens a video of the channel.
async function twoChannels(options) {
    const line = h('ytd-watch-metadata', {}, h('ytd-video-owner-renderer', {}, h('ytd-channel-name', {}, h('a', { href: '/@alpha' }, 'alpha'))));
    const page = await watch(Object.assign({ body: [line] }, options));
    await page.clock.advance(5000);
    return Object.assign(page, {
        async to(id, handle, own) {
            await page.next(id, Object.assign({
                before: () => line.querySelector('ytd-channel-name').replaceChildren(h('a', { href: '/@' + handle }, handle))
            }, own));
            await page.clock.advance(15000);
            return page.video.playbackRate;
        }
    });
}

test('one channel\'s remembered speed does not stay on for the next channel', async () => {
    for (const late of [0, 300]) {
        const page = await twoChannels({ settings: { ytSpeedPerChannel: true }, data: { ytChannelSpeeds: { '@alpha': 2 } } });
        assert.equal(page.video.playbackRate, 2);
        assert.equal(await page.to(B, 'beta', { late }), 1);
        assert.equal(await page.to(A, 'alpha', { late }), 2);
    }
});

test('the speed of a channel\'s profile ends with the channel', async () => {
    const page = await twoChannels({ data: {
        playbackProfiles: [{ id: 'study', name: 'Study', sites: ['youtube'], speed: 1.5 }],
        channelPlaybackProfiles: { youtube: { 'handle:alpha': 'study' }, twitch: {} }
    } });
    assert.equal(page.video.playbackRate, 1.5);
    assert.equal(await page.to(B, 'beta'), 1);
    assert.equal(await page.to(A, 'alpha'), 1.5);
    page.key('BracketRight', ']');
    assert.equal(await page.to(B, 'beta'), 1, 'YouTube still has the 1.5x of the profile');
    // A live stream gets no speed from here, and keeps none either.
    await page.to(A, 'alpha');
    await page.to(B, 'beta', { live: true });
    assert.equal(page.video.playbackRate, 1);
});

test('a speed YouTube cannot take leaves it the profile\'s, which ends with the channel', async () => {
    const page = await twoChannels({ data: {
        inputBindings: { youtube: { enabled: false } },         // the older shortcuts go through YouTube's player
        playbackProfiles: [{ id: 'fast', name: 'Fast', sites: ['youtube'], speed: 2 }],
        channelPlaybackProfiles: { youtube: { 'handle:alpha': 'fast' }, twitch: {} }
    } });
    page.key('BracketRight', ']');
    assert.deepEqual([page.video.playbackRate, page.player.api.rate], [2.25, 2]);
    assert.equal(await page.to(B, 'beta'), 1);
});

test('a live stream does not keep the speed of a profile that is on for every video', async () => {
    // YouTube says it is done 40 to 370 ms after the media is there (measured
    // live 2026-12-23), and the profile is applied 120 ms after the media.
    for (const gap of [40, 180, 340]) {
        const page = await watch({ data: STUDY });
        assert.equal(page.video.playbackRate, 1.5);
        await page.next(B, { live: true, gap });
        await page.clock.advance(15000);
        assert.equal(page.video.playbackRate, 1, gap + ' ms');
        // Behind the live edge a stream can play faster: the user's choice.
        page.player.setPlaybackRate(1.25);
        await page.ad(true);
        await page.ad(false);
        assert.equal(page.video.playbackRate, 1.25);
        await page.next(A, { gap });
        assert.equal(page.video.playbackRate, 1.5);
    }
});

test('switched off, the add-on leaves YouTube\'s player no speed for the next videos', async () => {
    const press = (code, key) => page => page.key(code, key);
    for (const [what, act, here, next] of [
        ['as it was set', () => {}, 1, 1],
        ['after the key ]', press('BracketRight', ']'), 1.75, 1],
        ['after the key \\', press('Backslash', '\\'), 1, 1],
        ['during an ad', page => page.ad(true), 1, 1],
        ['with a speed from YouTube\'s menu', page => page.player.setPlaybackRate(2), 2, 2]
    ]) {
        const page = await watch({ settings: { ytSpeedDefault: 1.5 } });
        await page.clock.advance(3000);
        assert.equal(page.player.getPlaybackRate(), 1.5);
        await act(page);
        await page.clock.advance(1500);
        await page.change(data => { data.settings.enabled = false; });
        await page.clock.advance(1500);
        assert.equal(page.video.playbackRate, here, what + ', this video');
        if (what === 'during an ad') await page.ad(false);
        await page.clock.advance(12000);
        await page.next(B);
        await page.clock.advance(12000);
        assert.equal(page.video.playbackRate, next, what + ', the next one');
    }
});

test('the default speed does not stay on for a channel remembered at 1x', async () => {
    const page = await twoChannels({ settings: { ytSpeedPerChannel: true, ytSpeedDefault: 1.5 }, data: { ytChannelSpeeds: { '@beta': 1 } } });
    assert.equal(page.video.playbackRate, 1.5);
    assert.equal(await page.to(B, 'beta'), 1);
});

test('a speed the user chose in YouTube\'s own menu stays on, as without the add-on', async () => {
    const plain = await twoChannels();
    plain.player.setPlaybackRate(1.75);
    assert.equal(await plain.to(B, 'beta'), 1.75);
    const page = await twoChannels({ settings: { ytSpeedPerChannel: true }, data: { ytChannelSpeeds: { '@alpha': 2 } } });
    page.player.setPlaybackRate(1.75);
    assert.equal(await page.to(B, 'beta'), 1.75);
    // The older shortcuts go through YouTube's player as well.
    const shortcutsOff = { inputBindings: { youtube: { enabled: false } } };
    const older = await twoChannels({ data: shortcutsOff });
    older.key('BracketRight', ']');
    assert.equal(older.player.api.rate, 1.25);
    assert.equal(await older.to(B, 'beta'), 1.25);
    // Remembered for the channel, it is the channel's.
    const kept = await twoChannels({ settings: { ytSpeedPerChannel: true }, data: shortcutsOff });
    kept.key('BracketRight', ']');
    assert.equal(await kept.to(B, 'beta'), 1);
    assert.equal(await kept.to(A, 'alpha'), 1.25);
});

/* ---- SponsorBlock ----------------------------------------------------------------------------- */

const SEGMENTS = {
    [A]: [{ category: 'sponsor', start: 5, end: 25, uuid: 'a1' }, { category: 'sponsor', start: 120, end: 180, uuid: 'a2' }],
    [B]: [{ category: 'sponsor', start: 300, end: 360, uuid: 'b1' }]
};
const segmentsOf = async msg => msg.action === 'ytb-sb-segments' ? structuredClone(SEGMENTS[msg.videoId] || [])
    : msg.action === 'ytb-sb-vote' ? { ok: true } : null;
const sponsor = options => watch(Object.assign({ sendMessage: segmentsOf }, options,
    { settings: Object.assign({ sbEnabled: true }, options && options.settings) }));

test('an ad has no segments: nothing is skipped in it, and nothing is drawn', async () => {
    const page = await sponsor({ ad: true, video: { duration: 15, currentTime: 1 } });
    assert.deepEqual(page.markers(), []);
    assert.deepEqual(page.at(6), []);
    await page.ad(false);
    await page.clock.advance(10000);
    assert.deepEqual(page.markers().map(m => m.replace(/\d+\.\d+/g, n => (+n).toFixed(2))), ['0.83%+3.33%', '20%+10%']);
    assert.deepEqual(page.at(6).map(Math.floor), [25], 'and in the video it is skipped');
});

test('the bar is drawn again when the length of the next video is known', async () => {
    const page = await sponsor();
    await page.next(B, { late: 300, duration: 1200 });
    await page.clock.advance(15000);
    assert.deepEqual(page.markers(), ['25%+5%']);
});

test('a segment cannot start or end in an ad, and a loop leaves the ad alone', async () => {
    const page = await sponsor({ ad: true, video: { duration: 15, currentTime: 4 } });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.document.querySelector('#ytb-sb-panel .ytb-sbp-primary').click();
    assert.match(page.toast(), /Wait for the ad/);

    const looped = await watch();
    const loop = looped.document.querySelector('.ytb-loop-btn');
    looped.at(100); loop.click();
    looped.at(130); loop.click();
    assert.deepEqual(looped.at(131), [100]);
    looped.player.classList.add('ad-showing');
    looped.video.loadMedia('blob:ad', { duration: 15 });
    assert.deepEqual(looped.at(0.5), []);
});

test('a loop that ends with the video still loops', async () => {
    const page = await watch();
    const loop = page.document.querySelector('.ytb-loop-btn');
    page.at(590); loop.click();
    page.at(600); loop.click();
    assert.deepEqual(page.at(599.8), [590]);
});

test('"Unskip" holds when something else is saved, here or in another tab', async () => {
    const page = await sponsor();
    assert.equal(page.at(6).length, 1);
    page.document.querySelector('.ytb-sbn-unskip').click();
    await page.clock.advance(1000);
    assert.deepEqual(page.at(7), []);
    await page.change(data => { data.settings.hideMixes = true; });
    await page.clock.advance(1000);
    assert.deepEqual(page.at(8), []);
});

test('a segment reported as wrong is not skipped again, and its notice ends with the video', async () => {
    const page = await sponsor();
    page.at(6);
    page.document.querySelector('.ytb-sbn-report').click();
    await page.clock.advance(2000);
    page.at(4);
    assert.deepEqual(page.at(6), []);

    const other = await sponsor();
    other.at(6);
    const notice = other.document.getElementById('ytb-sb-notice');
    assert.equal(notice.classList.contains('ytb-show'), true);
    await other.next(B);
    assert.equal(notice.classList.contains('ytb-show'), false);
});

// The real background script with a server that can be made to fail.
function lookupServer(clock) {
    const server = {
        mode: 'ok', asked: [],
        fetch: (address, init) => {
            server.asked.push({ address, limited: !!(init && init.signal) });
            if (server.mode === 'fail') return Promise.reject(new TypeError('NetworkError'));
            if (server.mode === 'hang') return new Promise(() => {});
            const all = [A, B, 'cardVideo01'].map(videoID => ({
                videoID, segments: [{ category: 'sponsor', actionType: 'skip', segment: [5, 25], UUID: 'u' + videoID, votes: 1, locked: 0 }]
            }));
            return Promise.resolve({ ok: true, status: 200, json: async () => all });
        }
    };
    server.background = loadBackground({ clock, fetch: server.fetch });
    return server;
}
const card = () => h('ytd-rich-item-renderer', {}, h('ytd-thumbnail', {}, h('a', { id: 'thumbnail', href: '/watch?v=cardVideo01' })));

test('a lookup that failed is made again a minute later, for the video and for the cards', async () => {
    const clock = makeClock();
    const server = lookupServer(clock);
    server.mode = 'fail';
    const page = await watch({ clock, background: server.background, body: [card()], settings: { sbEnabled: true, sbThumbnailBadges: true } });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    assert.match(page.document.getElementById('ytb-sb-panel').textContent, /can't be reached/);
    const failed = server.asked.length;
    await clock.advance(30000);
    assert.equal(server.asked.length, failed, 'not before the pause is over');
    server.mode = 'ok';
    await clock.advance(120000);
    assert.equal(page.at(6).length, 1, 'the segments are there');
    assert.ok(page.document.querySelector('.ytb-sb-badge'), 'and so is the badge on the card');
});

test('a lookup that never ends holds up neither the next video nor a slot', async () => {
    const clock = makeClock();
    const server = lookupServer(clock);
    server.mode = 'hang';
    const page = await watch({ clock, background: server.background, settings: { sbEnabled: true } });
    server.mode = 'ok';
    await page.next(B);
    await clock.advance(5000);
    assert.equal(page.at(6).length, 1);
    assert.ok(server.asked.every(request => request.limited), 'every lookup has a time limit');
});

test('segments that arrive late are not those of the video that plays by then', async () => {
    let answer;
    const page = await sponsor({
        sendMessage: msg => msg.videoId === A && msg.action === 'ytb-sb-segments'
            ? new Promise(resolve => { answer = resolve; }) : Promise.resolve([])
    });
    await page.next(B);
    answer(structuredClone(SEGMENTS[A]));
    await page.clock.advance(5000);
    assert.deepEqual(page.markers(), []);
    assert.deepEqual(page.at(6), []);
});

test('segments that arrive while the video is left are there when it is opened again', async () => {
    let answer, lookups = 0;
    const page = await sponsor({
        sendMessage: msg => {
            if (msg.action !== 'ytb-sb-segments') return Promise.resolve(null);
            lookups++;
            return new Promise(resolve => { answer = resolve; });
        }
    });
    await page.navigate('https://www.youtube.com/');
    answer(structuredClone(SEGMENTS[A]));
    await page.clock.advance(5000);
    await page.navigate(url(A));
    await page.clock.advance(5000);
    assert.equal(page.at(6).length, 1, 'skipped');
    assert.equal(lookups, 1, 'and not asked for again');
});

test('the whitelist button takes off what it shows, also an entry with a cut handle from 4.8.17', async () => {
    const owner = h('ytd-video-owner-renderer', {}, h('ytd-channel-name', {},
        h('a', { id: 'text', href: '/@' + encodeURIComponent('Björn-Kanal') }, 'Björns Kanal')));
    const page = await watch({
        settings: { sbEnabled: true }, sendMessage: async () => [], body: [owner],
        data: { sbWhitelist: [{ name: 'Björns Kanal', handle: 'Bj', channelId: '' }] }
    });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    const button = () => page.document.querySelectorAll('#ytb-sb-panel button').find(b => /Whitelist/.test(b.textContent));
    assert.match(button().textContent, /Whitelisted/);
    page.fire(button(), 'click');
    await page.clock.advance(1000);
    assert.deepEqual(page.stored().sbWhitelist, []);
    assert.doesNotMatch(button().textContent, /Whitelisted/);
});

/* ---- watched, comments, idle prompt, counts --------------------------------------------------------- */

test('an ad that plays to its end does not mark the video as watched', async () => {
    const watched = new Set();
    const page = await watch({ ad: true, watched, video: { duration: 15, currentTime: 1 } });
    page.at(14);
    assert.equal(watched.has(A), false);
    await page.ad(false);
    page.at(590);
    assert.equal(watched.has(A), true);
});

test('a private window remembers neither the video watched nor a speed for its channel', async () => {
    for (const incognito of [false, true]) {
        const watched = new Set();
        const page = await watch({ incognito, watched, settings: { ytSpeedPerChannel: true }, body: [ownerLine('alpha')] });
        page.at(590);
        assert.equal(watched.has(A), !incognito);
        page.key('BracketRight', ']');
        await page.clock.advance(2000);
        assert.equal(Object.keys(page.stored().ytChannelSpeeds || {}).length, incognito ? 0 : 1);
        assert.notEqual(page.video.playbackRate, 1, 'the key itself works');
    }
});

test('a playlist keeps its own title, a single video gets the community\'s', async () => {
    const list = lockup(A, {
        title: 'Holiday films, all 40 parts', list: 'PL123', rows: [[['View full playlist', '/playlist?list=PL123']]]
    });
    const single = lockup('cardVideo01', { title: 'YOU WONT BELIEVE THIS' });
    const page = await openYouTube({
        body: [list, single],
        data: { settings: { sbEnabled: true, sbThumbnailBadges: true, deArrowTitles: true } },
        sendMessage: async msg => msg.action === 'ytb-de-branding' ? { title: 'Community title', thumbTime: null }
            : msg.action === 'ytb-sb-segments' ? [{ category: 'sponsor', start: 1, end: 9, uuid: 'x' }] : null
    });
    await page.clock.advance(15000);
    assert.match(single.textContent, /Community title/);
    assert.match(list.textContent, /Holiday films, all 40 parts/);
    assert.equal(list.querySelector('.ytb-sb-badge'), null);
});

test('the idle prompt is answered in a background tab, and behind an older closed one', async () => {
    const prompt = text => h('yt-confirm-dialog-renderer', {}, text,
        h('yt-button-renderer', { id: 'confirm-button' }, h('button', {}, 'Yes')));
    for (const [name, inBackground, older] of [['in front', false, false], ['background', true, false], ['older one', false, true]]) {
        const box = h('ytd-popup-container', {});
        const page = await watch({ settings: { ytNoPauseDialog: true }, body: [box] });
        page.document.hidden = inBackground;
        if (older) { const old = prompt('Discard comment?'); old.rendered = false; box.appendChild(old); }
        const asked = prompt('Video paused. Continue watching?');
        box.appendChild(asked);
        page.video.pause();
        await page.clock.advance(30000);
        assert.ok(asked.querySelector('button').clicks > 0, name);
    }
});

test('the dislike count belongs to its video, and goes when it is switched off', async () => {
    const button = h('button', { 'aria-pressed': 'false', 'aria-label': 'Dislike this video' });
    const bar = h('ytd-watch-metadata', {}, h('segmented-like-dislike-button-view-model', {}, h('dislike-button-view-model', {}, button)));
    let known = true;
    const page = await watch({
        body: [bar], settings: { rydEnabled: true },
        sendMessage: async msg => msg.action === 'ytb-ryd-votes' && known ? { likes: 5000, dislikes: 226 } : null
    });
    assert.equal(button.textContent, '226');
    known = false;
    await page.next(B);
    await page.clock.advance(5000);
    assert.equal(button.textContent, '', 'B has no count yet');
    assert.equal(button.hasAttribute('title'), false);

    known = true;
    await page.next(A);
    await page.clock.advance(5000);
    assert.equal(button.textContent, '226');
    assert.equal(button.style.getPropertyValue('width'), 'auto', 'an icon alone is too narrow for a number');
    await page.change(data => { data.settings.rydEnabled = false; });
    for (const el of [button, button.parentElement]) assert.equal(el.style.getPropertyValue('width'), '', el.localName);
    assert.equal(button.style.getPropertyValue('padding-right'), '');
    assert.equal(button.classList.contains('ytb-ryd-btn'), false);
    await page.clock.advance(1000);
    assert.equal(button.textContent, '');
});

test('a screen reader can name every control the add-on puts on the page, and hears its messages', async () => {
    const segment = { uuid: 'u1', category: 'sponsor', start: 30, end: 60 };
    const page = await watch({
        settings: { sbEnabled: true, showBoostSlider: true, ytTheaterFill: true }, data: STUDY,
        sendMessage: async msg => msg.action === 'ytb-sb-segments' ? [segment] : []
    });
    page.at(31);                                    // skipped: its notice shows
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.fire(page.document.querySelectorAll('.ytb-sbp-primary').find(b => /starts now/.test(b.textContent)), 'click');
    page.fire(page.document.querySelectorAll('.ytb-sbp-primary').find(b => /ends now/.test(b.textContent)), 'click');
    const own = page.document.querySelectorAll('button, input, select, [role="button"]')
        .filter(el => el.closest('[class*="ytb-"], [id^="ytb-"]'));
    for (const known of ['.ytb-sbn-close', '.ytb-sbp-x', '#ytb-sb-panel select']) {
        assert.ok(own.includes(page.document.querySelector(known)), known + ' is on the page');
    }
    // A symbol as the text is the name, whatever the tooltip says.
    const words = text => /\p{L}{2}/u.test(text || '');
    for (const el of own) {
        const text = el.localName === 'button' ? el.textContent.trim() : '';
        assert.ok(words(el.getAttribute('aria-label')) || words(text) || (!text && words(el.title)), el.className + ' ' + el.id + ' ' + text);
    }
    page.key('BracketRight', ']');
    await page.clock.advance(100);
    const said = page.document.querySelectorAll('[role="status"]').map(el => el.textContent).filter(Boolean);
    assert.ok(said.some(text => /1\.75/.test(text)), said.join(' | '));
});

test('the SponsorBlock panel keeps the keyboard where it was, and lets the mouse go', async () => {
    for (const keyboard of [true, false]) {
        const page = await watch({ settings: { sbEnabled: true }, sendMessage: async () => [] });
        const { document } = page;
        const button = document.querySelector('.ytb-sb-btn');
        const press = el => {
            el.focus();
            el.focusVisible = keyboard;
            page.fire(el, 'click');
        };
        const primary = () => document.querySelector('.ytb-sbp-draft .ytb-sbp-primary');
        press(button);
        assert.equal(button.getAttribute('aria-expanded'), 'true');
        press(primary());
        assert.match(primary().textContent, /ends now/);
        assert.equal(document.activeElement === primary(), keyboard, 'the next step');
        const later = () => document.querySelectorAll('.ytb-sbp-time button')[1];
        press(later());
        assert.equal(document.activeElement === later(), keyboard, 'the same button again');
        page.fire(document.getElementById('ytb-sb-panel'), 'keydown', { key: 'Escape' });
        assert.equal(document.getElementById('ytb-sb-panel'), null);
        assert.equal(document.activeElement, button);
        assert.equal(button.getAttribute('aria-expanded'), 'false');
    }
});

test('counts never read "1000K"', async () => {
    const { formatCount } = await openYouTube();
    for (const [count, text] of Object.entries({
        0: '0', 999: '999', 1000: '1K', 1949: '1.9K', 999949: '999.9K', 999950: '1M', 999949999: '999.9M', 999950000: '1B'
    })) assert.equal(formatCount(Number(count)), text);
});

test('switched off, nothing of the add-on stays in the player or answers a key', async () => {
    const page = await sponsor({
        settings: { ytSpeedDefault: 1.5 }
    });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.at(6);
    await page.change(data => { data.settings.enabled = false; });
    await page.clock.advance(1000);
    for (const id of ['ytb-sb-markers', 'ytb-sb-panel', 'ytb-sb-notice']) assert.equal(page.document.getElementById(id), null, id);
    const before = page.video.playbackRate;
    assert.equal(page.key('BracketRight', ']').defaultPrevented, false);
    assert.equal(page.video.playbackRate, before);
    await page.next(B);
    assert.equal(page.video.playbackRate, 1, 'the next video plays as YouTube plays it');
    await page.change(data => { data.settings.enabled = true; });
    await page.clock.advance(3000);
    assert.equal(page.video.playbackRate, 1.5, 'switched on, the default speed counts for this video too');

    const off = await watch({ data: STUDY, settings: { enabled: false } });
    assert.equal(off.video.playbackRate, 1);
    await off.change(data => { data.settings.enabled = true; });
    await off.clock.advance(1000);
    assert.equal(off.video.playbackRate, 1.5, 'switched on, the profile applies');
});

test('after a drag of the boost slider the keyboard is the page\'s again', async () => {
    const page = await watch();
    const slider = page.document.querySelector('#ytb-boost-slider input');
    slider.focus();
    page.fire(slider, 'change');
    assert.equal(page.document.activeElement, page.document.body);
    slider.focusVisible = true;                 // reached with the Tab key
    slider.focus();
    page.fire(slider, 'change');
    assert.equal(page.document.activeElement, slider);
});

/* ---- the original audio --------------------------------------------------------- */

// Tracks as the player lists them (0e3GPea1Tyg, 2026-12-23): ".4" is the
// original, ".3" a dub, "und" what it says before the video's sound is loaded.
const track = id => ({ getLanguageInfo: () => ({ getId: () => id }) });
const ORIGINAL = track('en-US.4'), GERMAN = track('de.3'), FRENCH = track('fr.3'), UNKNOWN = track('und');

function audioTracks(tracks = [GERMAN, FRENCH, ORIGINAL], now = GERMAN) {
    const sound = { tracks, now, state: 1, picks: 0 };
    return Object.assign(sound, {
        extend: {
            getAvailableAudioTracks: () => sound.tracks, getAudioTrack: () => sound.now, getPlayerState: () => sound.state,
            setAudioTrack(choice) { sound.picks++; sound.now = choice; return true; }
        }
    });
}

test('a dubbed video plays in its original language, and a track picked by hand stays', async () => {
    const sound = audioTracks();
    const page = await watch({ extend: sound.extend, settings: { ytOriginalAudio: true } });
    assert.equal(sound.now, ORIGINAL);
    assert.equal(sound.picks, 1);

    sound.now = FRENCH;
    page.runAll();
    await page.ad(true);
    await page.ad(false);
    await page.clock.advance(11000);
    assert.equal(sound.now, FRENCH);

    // The next video starts with a dub again: YouTube remembers nothing.
    await page.next(B, { before: () => { sound.now = GERMAN; } });
    assert.equal(sound.now, ORIGINAL);
});

test('an ad in front does not lose the original audio', async () => {
    const sound = audioTracks([], UNKNOWN);
    sound.state = -1;
    const page = await watch({ extend: sound.extend, ad: true, settings: { ytOriginalAudio: true } });
    // YouTube loads the video behind the ad.
    Object.assign(sound, { tracks: [GERMAN, FRENCH, ORIGINAL] });
    page.runAll();
    assert.equal(sound.picks, 0, 'a choice made now would be lost');
    sound.now = GERMAN;
    page.runAll();
    assert.equal(sound.now, ORIGINAL);
    // Should YouTube choose again at the start of the video, so does this.
    sound.now = GERMAN;
    sound.state = 1;
    await page.ad(false);
    assert.equal(sound.now, ORIGINAL);
});

test('the audio is left alone without the setting, without a dub, and without a known original', async () => {
    const off = audioTracks();
    await watch({ extend: off.extend });
    assert.equal(off.now, GERMAN);
    for (const sound of [audioTracks([], UNKNOWN), audioTracks([GERMAN, FRENCH]), audioTracks(undefined, ORIGINAL)]) {
        const page = await watch({ extend: sound.extend, settings: { ytOriginalAudio: true } });
        await page.clock.advance(11000);
        assert.equal(sound.picks, 0);
        assert.deepEqual(page.warnings, []);
    }
    // The address changes before the player does: these are the last video's tracks.
    const late = audioTracks();
    const page = await watch({ extend: late.extend, player: { data: { video_id: B } }, settings: { ytOriginalAudio: true } });
    assert.equal(late.picks, 0);
    page.player.api.data.video_id = A;
    page.video.fire('loadedmetadata');
    assert.equal(late.now, ORIGINAL);
});

test('a retired copy no longer touches the audio', async () => {
    const sound = audioTracks([GERMAN, FRENCH, ORIGINAL], ORIGINAL);
    const page = await watch({ extend: sound.extend, settings: { ytOriginalAudio: true } });
    page.emit('ytb-instance-takeover');
    page.player.api.data.video_id = B;
    page.setUrl(url(B));
    sound.now = GERMAN;
    page.video.fire('loadedmetadata');
    assert.equal(sound.picks, 0);
});

test('a channel rule holds for its collaborations, whichever way it names the channel', async () => {
    const LTT = { name: 'Linus Tech Tips', handle: 'LinusTechTips', id: 'UCXuqSBlHAE6Xw-yeJA0Tunw' };
    for (const key of ['handle:linustechtips', 'id:' + LTT.id.toLowerCase(), '@linustechtips']) {
        const page = await watch({
            data: Object.assign({}, STUDY, {
                activePlaybackProfiles: { youtube: 'default', twitch: 'default' }, channelPlaybackProfiles: { youtube: { [key]: 'fast' } }
            }),
            // The owner line of a collaboration links nobody.
            body: [h('ytd-watch-metadata', {}, h('yt-attributed-string', { id: 'attributed-channel-name' }, 'Linus Tech Tips and KSI'))]
        });
        assert.equal(page.video.playbackRate, 1, key);
        await page.next(B, { before: () => { page.player.api.owner = LTT; } });
        assert.equal(page.video.playbackRate, 2, key);
    }
});

/* ---- shortcuts and profiles on the right player ------------------------------------------ */

const bound = (type, gestures) => ({ inputBindings: { youtube: Object.assign({ enabled: true, keyboard: {}, mouse: {}, wheel: {} }, { [type]: gestures }) } });

test('a shortcut and a profile mean the player, not a hover preview that comes before it', async () => {
    const page = await watch({ data: Object.assign(bound('keyboard', { speedUp: 'KeyU' }), STUDY) });
    const preview = makeVideo({ rect: { left: 0, top: 0, right: 360, bottom: 200, width: 360, height: 200 } });
    page.document.body.insertBefore(h('ytd-video-preview', {}, h('div', { id: 'inline-preview-player' }, preview)), page.document.body.firstChild);
    page.key('KeyU', 'u');
    assert.deepEqual([page.video.playbackRate, preview.playbackRate], [1.75, 1]);
    await page.next(B);
    assert.deepEqual([page.video.playbackRate, preview.playbackRate], [1.5, 1]);
});

test('a short gets the profile too, while the watch page\'s player waits behind it', async () => {
    const page = await watch({ data: STUDY });
    const short = makeVideo({ readyState: 0 });
    await page.navigate('https://www.youtube.com/shorts/' + B, () => {
        page.video.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        page.document.body.appendChild(h('ytd-shorts', {}, h('div', { id: 'shorts-player' }, short)));
    });
    await page.clock.advance(1500);
    short.loadMedia('blob:short', { duration: 30 });
    await page.clock.advance(1500);
    assert.equal(short.playbackRate, 1.5);
});

test('a wheel shortcut that is switched off leaves the wheel to the volume', async () => {
    const page = await watch({ player: { volume: 50 }, settings: { ytSpeedHotkeys: false }, data: bound('wheel', { speedUp: 'WheelUp', speedDown: 'WheelDown' }) });
    for (let i = 0; i < 5; i++) { page.wheel({ deltaY: -12 }); await page.clock.advance(16); }
    assert.deepEqual([page.player.api.volume, page.video.playbackRate], [55, 1]);
});

test('a wheel shortcut asks for the unit before the distance, and forgets a touch that was no notch', async () => {
    const page = await watch({ data: bound('wheel', { speedUp: 'WheelUp' }) });
    let unit = '';
    dispatch(page.video, Object.defineProperties(new FakeEvent('wheel'), Object.getOwnPropertyDescriptors({
        get deltaY() { unit = unit || 'px'; return unit === 'px' ? -48 : -3; },
        get deltaMode() { unit = unit || 'line'; return unit === 'px' ? 0 : 1; }
    })));
    const { playbackRate } = page.video;
    assert.ok(playbackRate > 1, 'Firefox answers in lines to a page that asks');
    for (let i = 0; i < 3; i++) { page.wheel({ deltaY: -40 }); await page.clock.advance(1000); }
    assert.equal(page.video.playbackRate, playbackRate);
});

/* ---- ads ------------------------------------------------------------------------------------ */

test('an ad, however short, does not undo what was changed by hand: quality, captions, compressor', async () => {
    for (const speed of [1.5, null]) {
        const quality = [];
        const page = await watch({
            settings: { ytCompressorButton: true },
            extend: { getAvailableQualityLevels: () => ['hd1080', 'hd720', 'large'], setPlaybackQualityRange: level => quality.push(level), setPlaybackQuality() {} },
            data: {
                playbackProfiles: [{ id: 'all', name: 'All', sites: ['youtube'], speed, quality: '720', captions: 'on', compressor: 'on' }],
                activePlaybackProfiles: { youtube: 'all', twitch: 'default' }
            }
        });
        const compressor = page.document.querySelector('.ytb-comp-btn'), rate = speed || 1;
        const state = () => [quality[quality.length - 1], page.captionsOn(), compressor.getAttribute('aria-pressed'), page.video.playbackRate].join();
        assert.equal(state(), 'hd720,true,true,' + rate);
        quality.push('large');                  // picked in YouTube's own menu
        page.captions.click();
        compressor.click();
        await page.clock.advance(2000);
        await page.ad(true);
        await page.ad(false);
        assert.equal(state(), 'large,false,false,' + rate, 'only the speed was lost to the ad');
        page.player.classList.add('ad-showing');
        page.video.loadMedia('blob:short ad', { duration: 15 });
        await page.clock.advance(50);           // skipped before the profile looked again
        await page.ad(false);
        assert.equal(state(), 'large,false,false,' + rate, 'a short ad');
        await page.next(B);
        assert.equal(state(), 'hd720,true,true,' + rate, 'the next video starts with the profile');
    }
});

test('a speed YouTube sets just before or after a load is not taken for the user\'s', async () => {
    const page = await watch();
    for (let i = 0; i < 4; i++) page.key('BracketRight', ']');
    await page.clock.advance(2000);
    page.video.playbackRate = 1;                // on its way into the ad
    await page.clock.advance(100);
    await page.ad(true);
    await page.ad(false);
    assert.equal(page.video.playbackRate, 2);

    await page.ad(true);
    page.player.classList.remove('ad-showing');
    page.video.loadMedia('blob:film again', { duration: 600 });
    await page.clock.advance(800);
    page.video.playbackRate = 1;                // and once more on its way out of it
    await page.clock.advance(5000);
    await page.ad(true);
    await page.ad(false);
    assert.equal(page.video.playbackRate, 2);
});

test('a block meant for the next video does not hit the channel before it while the player is still there', async () => {
    const page = await watch({ body: [ownerLine('alpha')] });
    page.player.api.owner = { id: 'UCalpha', handle: 'alpha', name: 'alpha' };
    await page.navigate(url(B), () => page.document.querySelector('ytd-video-owner-renderer').replaceChildren(h('a', { href: '/@beta' }, 'beta')));
    page.fire(page.video, 'contextmenu');
    page.menu('ytb-block-channel');
    await page.clock.advance(1000);
    assert.deepEqual(page.stored().blockedChannels.map(channel => channel.handle), ['beta']);
});

test('the mute shortcut goes through YouTube\'s own button, so that its icon and its "m" stay in step', async () => {
    const data = { inputBindings: { youtube: { enabled: true, keyboard: { mute: 'KeyU' }, mouse: {}, wheel: {} } } };
    const page = await watch({ data });
    const { player, video } = page;
    const button = h('button', { class: 'ytp-mute-button' });
    button.addEventListener('click', () => player.api.muted ? player.unMute() : player.mute());
    player.querySelector('.ytp-volume-area').appendChild(button);
    const press = async () => { page.key('KeyU', 'u'); await page.clock.advance(50); return [video.muted, player.api.muted]; };
    assert.deepEqual(await press(), [true, true]);
    assert.deepEqual(await press(), [false, false]);

    button.remove();        // the mobile site has none
    assert.deepEqual(await press(), [true, false]);
    assert.deepEqual(await press(), [false, false]);
});
