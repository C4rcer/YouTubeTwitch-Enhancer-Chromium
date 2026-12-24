/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { create } = require('../src/player-audio.js');
const { fakeAudio } = require('./fake-audio');

// A page with one player. `policy` is what Firefox's getAutoplayPolicy says
// per kind; `policy: null` is a browser without it (Chrome, Edge, Opera).
function makePage(options = {}) {
    const listeners = {};
    const timers = [];
    const policy = options.policy === undefined
        ? { audiocontext: 'allowed', mediaelement: 'allowed' } : options.policy;
    const navigator = { userActivation: { hasBeenActive: false } };
    if (policy) navigator.getAutoplayPolicy = kind => policy[kind];
    const document = {
        hidden: !!options.hidden,
        addEventListener(type, fn, capture) {
            assert.equal(capture, true, 'media events do not bubble: only a capturing listener sees them');
            (listeners[type] ||= []).push(fn);
        },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(x => x !== fn); }
    };
    const audio = fakeAudio({ state: options.state || 'suspended' });
    const window = {
        document, navigator, location: { origin: 'https://www.twitch.tv' }, AudioContext: 'AudioContext' in options ? options.AudioContext : audio.AudioContext,
        setTimeout(fn) { timers.push(fn); return timers.length; },
        clearTimeout(id) { timers[id - 1] = null; }
    };
    const player = props => Object.assign({
        dataset: {}, readyState: 4, paused: true, muted: false, volume: 1, mozAudioCaptured: false
    }, props);
    const page = {
        audio, document, navigator, policy, player, timers,
        want: Object.assign({ gain: 1, compressor: false, hold: false }, options.want),
        video: player(options.video),
        changes: 0,
        listening: () => Object.values(listeners).reduce((sum, list) => sum + list.length, 0),
        fire: type => (listeners[type] || []).slice().forEach(fn => fn({ type })),
        // What the page does when a video starts, in the browser's order.
        play() { page.video.paused = false; page.fire('playing'); },
        show() { document.hidden = false; page.fire('visibilitychange'); },
        heard: () => audio.level(page.video)
    };
    page.sound = create({
        owner: options.owner || 'this-copy',
        window,
        video: () => page.video,
        gain: () => page.want.gain,
        compressor: () => page.want.compressor,
        hold: () => page.want.hold,
        changed: () => { page.changes++; }
    });
    return page;
}

const EVERY_EVENT = ['loadedmetadata', 'loadeddata', 'playing', 'volumechange',
    'visibilitychange', 'pointerdown', 'pointerup', 'keydown'];

test('without a boost or the compressor nothing touches the sound', () => {
    const page = makePage();
    page.play();
    EVERY_EVENT.forEach(page.fire);
    page.sound.start();
    assert.equal(page.audio.contexts.length, 0);
    assert.equal(page.heard(), 1);
});

test('a file of another site keeps its own sound: Web Audio would make it silent', () => {
    const clip = 'https://d1ndex63qxojbr.cloudfront.net/nauth/8/clip.mp4';
    for (const [currentSrc, crossOrigin, heard, why] of [
        ['blob:https://www.twitch.tv/ab8', null, 2, ''],
        [clip, null, 1, 'foreign'],
        [clip, 'anonymous', 2, ''],
        ['', null, 2, '']
    ]) for (const want of [{ gain: 2 }, { gain: 2, compressor: true }]) {
        const page = makePage({ want, video: { currentSrc, crossOrigin } });
        page.play();
        page.audio.settle();
        EVERY_EVENT.forEach(page.fire);
        page.audio.settle();
        assert.equal(page.sound.blockedBy(page.video), why, currentSrc);
        assert.equal(page.sound.take(), !why, 'the slider learns it');
        assert.equal(page.heard(), heard, currentSrc);
    }
});

test('a saved boost is on from the start in a tab opened in the background', () => {
    const page = makePage({ hidden: true, want: { gain: 2, compressor: true } });
    page.sound.start();
    page.fire('loadeddata');
    assert.equal(page.audio.contexts.length, 0, 'a tab nobody looks at opens no audio stream');

    page.show();                    // the user clicks the tab, not the page
    assert.equal(page.audio.routed.length, 0, 'never through a context that is not running yet');
    assert.equal(page.heard(), 1);
    page.audio.settle();
    assert.equal(page.heard(), 2, 'boosted before the first click');
    assert.equal(page.audio.compressed(page.video), true);

    page.play();
    page.fire('pointerdown');
    assert.equal(page.heard(), 2, 'no jump at the click');
    assert.equal(page.audio.routed.length, 1);
    assert.equal(page.video.dataset.ytbBoostWired, 'this-copy', 'the marker other add-ons look for');
    assert.equal(page.changes, 1, 'the slider hears about it once');
});

test('a player is never sent through a context that does not start', () => {
    const page = makePage({ want: { gain: 2 } });
    page.play();
    for (let i = 0; i < 3; i++) EVERY_EVENT.forEach(page.fire);
    page.sound.start();
    assert.equal(page.audio.contexts.length, 1);
    assert.equal(page.audio.routed.length, 0);
    assert.equal(page.heard(), 1, 'quieter than wanted, but heard');
});

test('where Firefox blocks Web Audio nothing is built before the first click or key', () => {
    const page = makePage({
        policy: { audiocontext: 'disallowed', mediaelement: 'allowed-muted' }, want: { gain: 2 }
    });
    page.play();
    EVERY_EVENT.forEach(page.fire);
    assert.equal(page.audio.contexts.length, 0, 'a refused context would only put up the blocked icon');

    page.policy.audiocontext = 'allowed';
    page.fire('pointerdown');
    page.audio.settle();
    assert.equal(page.heard(), 2);
});

test('a player that waits for a click holds no audio stream open', () => {
    // Firefox's defaults: Web Audio may run, a video with sound may not start.
    const page = makePage({
        policy: { audiocontext: 'allowed', mediaelement: 'allowed-muted' }, want: { compressor: true }
    });
    page.fire('loadedmetadata');
    page.fire('loadeddata');
    page.show();
    assert.equal(page.audio.contexts.length, 0);

    page.play();                    // started with the keyboard
    page.audio.settle();
    assert.equal(page.audio.compressed(page.video), true, 'no click needed');
});

test('without an autoplay policy to ask, a player that is heard is the proof', () => {
    const muted = makePage({ policy: null, want: { gain: 2 }, video: { muted: true } });
    muted.play();
    assert.equal(muted.audio.contexts.length, 0, 'a muted autoplay proves nothing');
    muted.video.muted = false;
    muted.fire('volumechange');
    muted.audio.settle();
    assert.equal(muted.heard(), 2);

    const used = makePage({ policy: null, want: { gain: 2 } });
    used.fire('loadeddata');
    assert.equal(used.audio.contexts.length, 0);
    used.navigator.userActivation.hasBeenActive = true;
    used.fire('keydown');
    used.audio.settle();
    assert.equal(used.heard(), 2);
});

test('a player is not routed before its first frame, so a rented film can still set its keys', () => {
    const page = makePage({ want: { gain: 2 }, video: { readyState: 1 } });
    page.fire('loadedmetadata');
    page.audio.settle();
    assert.equal(page.audio.routed.length, 0, 'Firefox rejects setMediaKeys on a routed element');
    assert.equal(page.sound.take(), true, 'the slider is taken seriously all the same');
    assert.equal(page.audio.routed.length, 0);

    page.video.readyState = 2;
    page.fire('loadeddata');
    assert.equal(page.heard(), 2, 'and it is boosted before it plays');
});

test('the start waits for an ad to end', () => {
    const page = makePage({ want: { gain: 2, hold: true } });
    page.play();
    page.fire('pointerdown');
    page.fire('playing');
    assert.equal(page.timers.filter(Boolean).length, 1, 'one look back at a time');
    assert.equal(page.audio.contexts.length, 0);
    page.timers.splice(0)[0]();
    assert.equal(page.audio.contexts.length, 0, 'still the ad');

    page.want.hold = false;
    page.timers.splice(0)[0]();
    page.audio.settle();
    assert.equal(page.heard(), 2);
});

test('a player swapped in later joins the same chain, and the old one stays heard', () => {
    const page = makePage({ want: { gain: 3, compressor: true } });
    page.play();
    page.audio.settle();
    const first = page.video;

    page.video = page.player();
    page.play();
    assert.equal(page.audio.contexts.length, 1);
    assert.equal(page.heard(), 3);
    assert.equal(page.audio.compressed(page.video), true);
    assert.equal(page.audio.level(first), 3);

    page.want.gain = 1.5;
    page.want.compressor = false;
    page.sound.apply();
    assert.equal(page.heard(), 1.5);
    assert.equal(page.audio.level(first), 1.5, 'both follow the settings');
    assert.equal(page.audio.compressed(page.video), false);
});

test('a routed player keeps its sound when the boost is off and the browser pauses the context', () => {
    const page = makePage({ want: { gain: 2 } });
    page.play();
    page.audio.settle();
    page.want.gain = 1;
    page.sound.start();
    assert.equal(page.heard(), 1);

    const context = page.audio.contexts[0];
    context.setState('suspended');
    assert.ok(context.resumes > 0, 'nothing is boosted any more, but its sound still runs through here');
});

test('the compressor is switched in and out without a second compressor', () => {
    const page = makePage({ want: { compressor: true } });
    page.play();
    page.audio.settle();
    for (const on of [false, true, false, true]) {
        page.want.compressor = on;
        page.sound.apply();
        assert.equal(page.audio.compressed(page.video), on);
        assert.equal(page.heard(), 1, 'one path to the speakers, never two or none');
    }
    assert.equal(page.audio.compressors(), 1);
});

for (const [name, props, who] of [
    ['an earlier copy of this add-on', { dataset: { ytbBoostWired: 'old-copy' }, mozAudioCaptured: true }, 'stale'],
    ['Forte', { dataset: { forteWired: 'k3x9' }, mozAudioCaptured: true }, 'forte'],
    ['another add-on', { mozAudioCaptured: true }, 'other']
]) {
    test('a player that ' + name + ' has is left alone', () => {
        const page = makePage({ want: { gain: 2 }, video: props });
        page.play();
        EVERY_EVENT.forEach(page.fire);
        assert.equal(page.sound.take(), false);
        assert.equal(page.sound.blockedBy(page.video), who);
        assert.equal(page.audio.contexts.length, 0);
    });
}

test('a refused route is not tried again', () => {
    const page = makePage({ want: { gain: 2 }, video: { sourceTaken: true } });
    const warn = console.warn;
    console.warn = () => {};
    try {
        page.play();
        page.audio.settle();
        EVERY_EVENT.forEach(page.fire);
    } finally {
        console.warn = warn;
    }
    assert.equal(page.audio.routed.length, 1);
    assert.equal(page.sound.blockedBy(page.video), 'other');
    assert.equal(page.sound.take(), false);
    assert.equal(page.changes, 1, 'the slider learns that it cannot be used');
});

test('a control moved before the page may make sound takes effect later', () => {
    const page = makePage({ policy: null });
    page.want.gain = 2;             // the wheel, over a player nobody has started
    assert.equal(page.sound.take(), true);
    assert.equal(page.audio.contexts.length, 0);
    page.play();
    page.audio.settle();
    assert.equal(page.heard(), 2);
});

test('a control moved on a playing video works at once', () => {
    const page = makePage();
    page.play();
    page.want.gain = 1.5;
    assert.equal(page.sound.take(), true);
    assert.equal(page.audio.routed.length, 1);
    page.audio.settle();
    assert.equal(page.heard(), 1.5);
});

test('a retired copy lets go of everything it does not need', () => {
    const idle = makePage({ want: { gain: 2 } });
    idle.play();
    idle.sound.retire();
    assert.equal(idle.listening(), 0);
    assert.equal(idle.audio.contexts[0].state, 'closed', 'nothing plays through it');

    const busy = makePage({ want: { gain: 2 } });
    busy.play();
    busy.audio.settle();
    busy.sound.retire();
    busy.sound.start();
    assert.equal(busy.listening(), 0);
    assert.equal(busy.heard(), 2, 'closing it would mute the player');
    assert.equal(busy.sound.take(), false);
});

test('a context that does not run is asked to, and one the browser has stopped is woken, boost or not', () => {
    const page = makePage({ want: { gain: 2 } });
    page.play();
    const context = page.audio.contexts[0];
    assert.ok(context.resumes > 0, 'at the start');
    page.audio.settle();
    for (const gain of [2, 1]) {
        page.want.gain = gain;
        page.sound.start();
        for (const wake of [() => context.setState('suspended'), () => page.sound.take(), () => page.fire('playing')]) {
            const before = context.resumes;
            wake();
            assert.ok(context.resumes > before, 'silence otherwise, with a boost of ' + gain);
        }
        page.audio.settle();
        assert.equal(page.heard(), gain);
    }
});

test('a control that opens the context also starts it', () => {
    const page = makePage();
    page.play();
    page.want.gain = 1.5;
    page.sound.take();
    assert.equal(page.audio.contexts[0].resumes, 1);
});

test('without a sound device, or without Web Audio, the player keeps its own sound', () => {
    for (const broken of [undefined, class { constructor() { throw new Error('no device'); } }]) {
        const page = makePage({ want: { gain: 2 }, AudioContext: broken });
        const warn = console.warn;
        console.warn = () => {};
        try {
            page.play();
            page.sound.start();
            assert.equal(page.sound.take(), false, 'the slider learns that there is no boost');
        } finally { console.warn = warn; }
        assert.equal(page.heard(), 1);
    }
});

test('a route that fails for another reason is not tried with every event, and blames nobody', () => {
    const page = makePage({ want: { gain: 2 } });
    let tries = 0;
    page.audio.AudioContext.prototype.createMediaElementSource = () => { tries++; throw new Error('something else'); };
    const warn = console.warn;
    console.warn = () => {};
    try {
        page.play();
        page.audio.settle();
        for (let i = 0; i < 3; i++) EVERY_EVENT.forEach(page.fire);
        assert.equal(tries, 1);
        assert.equal(page.sound.blockedBy(page.video), '');
        assert.equal(page.sound.take(), false, 'a control may try again, and hears that it failed');
    } finally { console.warn = warn; }
});

test('the gain stays between 1 and 5, whatever is stored', () => {
    const page = makePage({ want: { gain: 2 } });
    page.play();
    page.audio.settle();
    for (const [stored, heard] of [[50, 5], [0.2, 1], [-3, 1], [NaN, 1], ['2.5', 2.5]]) {
        page.want.gain = stored;
        page.sound.apply();
        assert.equal(page.heard(), heard, String(stored));
    }
});

test('the compressor evens out loud and quiet', () => {
    const page = makePage({ want: { compressor: true } });
    const made = [];
    const create = page.audio.AudioContext.prototype.createDynamicsCompressor;
    page.audio.AudioContext.prototype.createDynamicsCompressor = function () { const node = create.call(this); made.push(node); return node; };
    page.play();
    page.audio.settle();
    const { threshold, knee, ratio, attack, release } = made[0];
    assert.deepEqual([threshold, knee, ratio, attack, release].map(p => p.value), [-50, 40, 12, 0, 0.25]);
});

test('a player without metadata, or at volume 0, opens no context', () => {
    const empty = makePage({ want: { gain: 2 }, video: { readyState: 0, paused: false } });
    EVERY_EVENT.forEach(empty.fire);
    assert.equal(empty.audio.contexts.length, 0);
    const silent = makePage({ policy: null, want: { gain: 2 }, video: { volume: 0 } });
    silent.play();
    assert.equal(silent.audio.contexts.length, 0, 'a player at 0 proves nothing');
});

test('on a touch screen the finger lifted counts as the first click', () => {
    const page = makePage({ policy: { audiocontext: 'disallowed', mediaelement: 'allowed-muted' }, want: { gain: 2 } });
    page.play();
    page.fire('pointerdown');
    page.policy.audiocontext = 'allowed';   // Firefox activates a page at the end of a tap
    page.fire('pointerup');
    page.audio.settle();
    assert.equal(page.heard(), 2);
});

test('a retired copy waiting for an ad does not come back', () => {
    const page = makePage({ want: { gain: 2, hold: true } });
    page.play();
    page.sound.retire();
    assert.deepEqual(page.timers.filter(Boolean), []);
});
