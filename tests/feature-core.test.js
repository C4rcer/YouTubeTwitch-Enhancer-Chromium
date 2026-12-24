/* eslint-env node */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const features = require('../src/feature-core');

test('key chords normalize aliases and modifier order', () => {
    assert.equal(features.normalizeKeyChord('shift + control + ['), 'Ctrl+Shift+BracketLeft');
    assert.equal(features.normalizeKeyChord('cmd+a'), 'Meta+KeyA');
    assert.equal(features.normalizeKeyChord('option + left'), 'Alt+ArrowLeft');
    assert.equal(features.normalizeKeyChord('Ctrl+Alt'), '');
    assert.equal(features.normalizeKeyChord('Ctrl+A+B'), '');
});

test('keyboard events produce stable code-based chords', () => {
    assert.equal(features.eventToChord({
        code: 'KeyK', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false
    }), 'Ctrl+Shift+KeyK');
    assert.equal(features.eventToChord({ code: 'ShiftLeft' }), '');
    assert.equal(features.eventToChord({ code: 'KeyA', isComposing: true }), '');
});

test('browser-reserved chords are identified', () => {
    assert.equal(features.isReservedChord('Ctrl+L'), true);
    assert.equal(features.isReservedChord('Alt+ArrowLeft'), true);
    assert.equal(features.isReservedChord('F11'), true);
    assert.equal(features.isReservedChord('Shift+KeyL'), false);
});

test('editable targets suppress input handling', () => {
    assert.equal(features.isEditableTarget({ tagName: 'INPUT' }), true);
    assert.equal(features.isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(features.isEditableTarget({
        tagName: 'SPAN', closest: selector => selector.includes('role="textbox"') ? {} : null
    }), true);
    assert.equal(features.isEditableTarget({ tagName: 'BUTTON' }), false);
});

test('input bindings keep legacy defaults and sanitize gestures', () => {
    const defaults = features.normalizeInputBindings();
    assert.equal(defaults.youtube.keyboard.speedDown, 'BracketLeft');
    const value = features.normalizeInputBindings({
        youtube: {
            enabled: false,
            keyboard: { playPause: 'space', madeUp: 'KeyQ', speedUp: 'bad key' },
            mouse: { mute: 'Mouse4', playPause: 'Mouse99' },
            wheel: { volumeUp: 'WheelUp', volumeDown: 'Sideways' }
        }
    });
    assert.equal(value.youtube.enabled, false);
    assert.deepEqual(value.youtube.keyboard, { playPause: 'Space' });
    assert.deepEqual(value.youtube.mouse, { mute: 'Mouse4' });
    assert.deepEqual(value.youtube.wheel, { volumeUp: 'WheelUp' });
});

test('binding conflicts are reported per input type', () => {
    const conflicts = features.bindingConflicts({
        youtube: {
            keyboard: { playPause: 'KeyP', mute: 'KeyP' },
            mouse: {}, wheel: {}
        }
    }, 'youtube');
    assert.deepEqual(conflicts, [{
        site: 'youtube',
        type: 'keyboard',
        gesture: 'KeyP',
        actions: ['mute', 'playPause']
    }]);
});

test('profiles are bounded, clamped and always retain Default', () => {
    const profiles = features.normalizePlaybackProfiles([
        {
            id: 'focus profile',
            name: ' Focus ',
            sites: ['youtube', 'invalid'],
            speed: 99,
            volumeBoost: 0,
            quality: '1080',
            captions: 'on',
            compressor: 'bad'
        },
        { id: 'focus-profile', name: 'duplicate' }
    ]);
    assert.equal(profiles[0].id, 'default');
    const focus = profiles.find(profile => profile.id === 'focus-profile');
    assert.ok(focus);
    assert.deepEqual(focus.sites, ['youtube']);
    assert.equal(focus.speed, 8);
    assert.equal(focus.volumeBoost, 1);
    assert.equal(focus.quality, '1080');
    assert.equal(focus.compressor, 'unchanged');
    assert.equal(profiles.filter(profile => profile.id === 'focus-profile').length, 1);
});

test('channel profile rules retain only valid bounded profile references', () => {
    const profiles = features.normalizePlaybackProfiles([
        { id: 'lecture', name: 'Lecture', sites: ['youtube'], speed: 1.5 }
    ]);
    const rules = features.normalizeChannelProfileRules({
        youtube: { '@Example': 'lecture', bad: 'missing' },
        twitch: { STREAMER: 'lecture' }
    }, profiles);
    assert.deepEqual(rules.youtube, { '@example': 'lecture' });
    assert.deepEqual(rules.twitch, { streamer: 'lecture' });
});

test('channel rules override the global profile', () => {
    const data = {
        playbackProfiles: [
            features.defaultProfile(),
            { id: 'lecture', name: 'Lecture', sites: ['youtube'], speed: 1.5 }
        ],
        activePlaybackProfiles: { youtube: 'default', twitch: 'default' },
        channelPlaybackProfiles: { youtube: { 'handle:example': 'lecture' }, twitch: {} }
    };
    const chosen = features.selectPlaybackProfile(data, 'youtube', 'HANDLE:EXAMPLE');
    assert.equal(chosen.profile.id, 'lecture');
    assert.equal(chosen.source, 'channel');
    assert.equal(features.selectPlaybackProfile(data, 'youtube', 'other').source, 'global');
    data.channelPlaybackProfiles.youtube = { '@example': 'lecture' };
    assert.equal(features.selectPlaybackProfile(data, 'youtube', 'handle:example').source, 'channel');
});

test('collections deduplicate channel identities and sanitize colour', () => {
    const collections = features.normalizeCollections([{
        id: 'News!',
        name: ' Daily news ',
        color: 'red',
        channels: [
            { handle: '@Example', name: 'Example' },
            { key: 'handle:example', name: 'Duplicate' },
            { channelId: 'UC123456', name: 'ID channel' },
            {}
        ]
    }]);
    assert.equal(collections[0].id, 'news');
    assert.equal(collections[0].color, '#3ea6ff');
    assert.equal(collections[0].channels.length, 2);
});

test('Twitch sidebar data is local, bounded and identity-deduplicated', () => {
    const sidebar = features.normalizeTwitchSidebar({
        favorites: ['Example', { login: 'example' }, { login: 'two_name', name: 'Two' }],
        groups: [{
            id: 'Speed runs',
            name: 'Speed runs',
            collapsed: true,
            channels: ['Example', 'bad login']
        }]
    });
    assert.deepEqual(sidebar.favorites.map(item => item.login), ['example', 'two_name']);
    assert.equal(sidebar.groups[0].id, 'speed-runs');
    assert.equal(sidebar.groups[0].collapsed, true);
    assert.deepEqual(sidebar.groups[0].channels.map(item => item.login), ['example']);
    const legacy = features.normalizeTwitchSidebar({ favourites: ['legacy'], groups: [{ name: 'Old', members: ['member'] }] });
    assert.equal(legacy.favorites[0].login, 'legacy');
    assert.equal(legacy.groups[0].channels[0].login, 'member');
});

test('recent actions are bounded and oversized snapshots are discarded', () => {
    const now = Date.now();
    const action = (index, before) => ({
        id: 'a-' + index, type: 'remove', label: 'Removed item', at: now + index, expiresAt: now + 60000, before, after: {}
    });
    const actions = Array.from({ length: 60 }, (_, index) => action(index, index === 59 ? { x: 'x'.repeat(300000) } : { index }));
    const normalized = features.normalizeRecentActions(actions);
    assert.equal(normalized.length, 50);
    assert.equal(normalized[0].at, now + 59);
    assert.equal(normalized[0].before, null, 'one that is too big can only be shown');
    assert.equal(features.canTakeBack(normalized[0]), false);
    assert.deepEqual(normalized[1].before, { index: 58 });
    assert.equal(features.canTakeBack(normalized[1]), true);

    // All of them together stay bounded too: the newest keep theirs.
    const large = features.normalizeRecentActions([1, 2, 3, 4].map(index => action(index, { x: 'x'.repeat(200000) })));
    assert.deepEqual(large.map(item => !!item.before), [true, true, false, false]);
    assert.ok(JSON.stringify(large).length < 620000);

    const expired = features.normalizeRecentActions([Object.assign(action(1, { index: 1 }), { expiresAt: now - 1 })]);
    assert.equal(expired[0].before, null, 'nothing is kept that can no longer be used');
});

test('diagnostic export is a strict redacted allowlist', () => {
    const result = features.redactDiagnostics({
        extensionVersion: '5.0',
        site: 'twitch',
        activeProfile: 'Default',
        capabilities: { media: true },
        lastRecovery: { code: 'MEDIA_ERR', attempts: 2, at: 123, token: 'secret' },
        token: 'secret',
        transcript: 'private text',
        integrations: { bttv: true }
    });
    assert.equal(result.lastRecovery.code, 'MEDIA_ERR');
    assert.equal(result.lastRecovery.token, undefined);
    assert.equal(result.token, undefined);
    assert.equal(result.transcript, undefined);
});

test('import preview reports feature categories without committing data', () => {
    const preview = features.importPreview({
        settings: { enabled: true },
        playbackProfiles: [{ id: 'lecture', name: 'Lecture' }],
        ytCollections: [{ id: 'news', name: 'News', channels: [{ handle: 'example' }] }],
        twitchSidebar: { favorites: ['streamer'], groups: [] }
    });
    assert.equal(preview.valid, true);
    assert.equal(preview.counts.settings, 1);
    assert.equal(preview.counts.profiles, 1);
    assert.equal(preview.counts.collections, 1);
    assert.equal(preview.counts.collectionChannels, 1);
    assert.equal(preview.counts.twitchFavorites, 1);
});

/* ---- undo ------------------------------------------------------------------ */

// What the pages do: note an action, then take it back from a later state.
const noted = (before, after) => features.addRecentAction([], {
    id: 'one', type: 'test', label: 'Test', before, after, expiresAt: Date.now() + 60000
})[0];
const undo = (action, current) => features.takenBack(current, action.before, action.after);
const channel = (name, rest) => Object.assign({ name, handle: name.toLowerCase(), channelId: '', addedAt: 1 }, rest);
const many = count => Array.from({ length: count }, (_, i) => channel('Channel' + i));

test('an undo entry holds what changed, however long the lists are', () => {
    const list = many(5000);
    const without = list.filter((_, i) => i !== 2500);
    const action = noted({ blockedChannels: list, settings: { a: 1, b: 2 } }, { blockedChannels: without, settings: { a: 1, b: 3 } });
    assert.ok(JSON.stringify(action).length < 1000, 'not two copies of 5,000 channels');
    assert.deepEqual(action.before, { blockedChannels: [list[2500]], settings: { b: 2 } });
    assert.deepEqual(undo(action, { blockedChannels: without, settings: { a: 1, b: 3 } }).settings, { a: 1, b: 2 });
    assert.deepEqual(new Set(undo(action, { blockedChannels: without, settings: {} }).blockedChannels.map(c => c.name)),
        new Set(list.map(c => c.name)));
});

test('undoing an older action keeps everything done after it', () => {
    for (const filler of [[], many(500)]) {       // a short list is kept whole, a long one by its differences
        const a = channel('A'), b = channel('B'), c = channel('C');
        const action = noted({ list: [...filler, a, b] }, { list: [...filler, a] });
        const later = { list: [...filler, c], other: 'kept' };       // since then A went and C came
        const result = undo(action, later);
        assert.deepEqual(result.list.map(x => x.name).sort(), [...filler, b, c].map(x => x.name).sort());
        assert.equal(result.other, 'kept');
    }
});

test('undoing an addition or a change touches only that entry', () => {
    const filler = many(500);
    const added = noted({ list: filler }, { list: [...filler, channel('New')] });
    assert.deepEqual(undo(added, { list: [...filler, channel('New'), channel('Later')] }).list.slice(500).map(c => c.name), ['Later']);

    const renamed = noted({ list: [...filler, channel('X', { note: 'old' })] }, { list: [...filler, channel('X', { note: 'new' })] });
    const now = { list: [...filler, channel('X', { note: 'new', addedAt: 9 })] };
    assert.deepEqual(undo(renamed, now).list[500], channel('X', { note: 'old', addedAt: 9 }));
});

test('undo finds an entry that has learned its ID or its name since', () => {
    for (const filler of [[], many(500)]) {
        const typed = handle => ({ name: '', handle, channelId: '', addedAt: 1 });
        const met = { name: 'Alpha', handle: 'alpha', channelId: 'UCalpha', addedAt: 1 };
        const imported = noted({ list: filler }, { list: [...filler, typed('alpha'), typed('bravo')] });
        assert.deepEqual(undo(imported, { list: [...filler, met, typed('bravo')] }).list, filler);

        const removed = noted({ list: [...filler, typed('alpha')] }, { list: filler });
        assert.deepEqual(undo(removed, { list: [...filler, met] }).list, [...filler, met], 'blocked again since: not twice');

        // Another channel of the same name is another channel.
        const named = noted({ list: filler }, { list: [...filler, channel('Alex', { handle: '' })] });
        const other = channel('Alex', { handle: 'alex2', channelId: 'UCother' });
        assert.deepEqual(undo(named, { list: [...filler, other, channel('Alex', { handle: '' })] }).list, [...filler, other]);
    }
});

test('an action that changed nothing is not listed', () => {
    const list = many(3);
    const earlier = noted({ list: [] }, { list });
    assert.equal(features.addRecentAction([earlier], {
        id: 'two', type: 'test', label: 'Import', before: { list }, after: { list: structuredClone(list) }, expiresAt: Date.now() + 60000
    }).map(action => action.id).join(), 'one');
});

test('undo reaches into collections and profiles', () => {
    const news = { id: 'news', name: 'News', channels: many(300).map(c => ({ key: c.handle, name: c.name })) };
    const music = { id: 'music', name: 'Music', channels: [] };
    const fewer = Object.assign({}, news, { channels: news.channels.slice(1) });
    const action = noted({ ytCollections: [news, music] }, { ytCollections: [fewer, music] });
    const renamed = [Object.assign({}, fewer, { name: 'World news' }), music];
    const [first, second] = undo(action, { ytCollections: renamed }).ytCollections;
    assert.equal(first.name, 'World news', 'the later rename stays');
    assert.equal(first.channels.length, 300);
    assert.deepEqual(second, music);

    const rules = noted({ rules: { a: 'x', b: 'y' } }, { rules: { b: 'z', c: 'new' } });
    assert.deepEqual(undo(rules, { rules: { b: 'z', c: 'new', d: 'later' } }).rules, { a: 'x', b: 'y', d: 'later' });
    assert.deepEqual(undo(rules, { rules: { b: 'z', c: 'changed since' } }).rules, { a: 'x', b: 'y', c: 'changed since' });
});

test('an entry goes back to its place in a short list', () => {
    const action = noted({ words: ['a', 'b', 'c', 'd'] }, { words: ['a', 'd'] });
    assert.deepEqual(undo(action, { words: ['a', 'd'] }).words, ['a', 'b', 'c', 'd']);
    assert.deepEqual(undo(action, { words: ['a', 'e', 'd'] }).words, ['a', 'b', 'c', 'e', 'd']);
    assert.deepEqual(undo(action, { words: ['e'] }).words.slice().sort(), ['b', 'c', 'e']);
});

test('random edits and undos in any order never lose or bring back anything else', () => {
    let seed = 7;
    const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let round = 0; round < 200; round++) {
        let list = many(random(2) ? 6 : 120);
        const history = [];
        const wanted = new Set(list.map(c => c.name));
        for (let step = 0; step < 6; step++) {
            const before = list;
            const removed = random(2) && list.length ? list[random(list.length)] : null;
            const added = removed ? null : channel('New' + round + '-' + step);
            list = removed ? list.filter(c => c !== removed) : [...list, added];
            history.push({ action: noted({ list: before }, { list }), removed, added });
            if (removed) wanted.delete(removed.name); else wanted.add(added.name);
        }
        while (history.length) {
            const [{ action, removed, added }] = history.splice(random(history.length), 1);
            list = undo(action, { list }).list;
            if (removed) wanted.add(removed.name); else wanted.delete(added.name);
            assert.deepEqual(new Set(list.map(c => c.name)), wanted, 'round ' + round);
            assert.equal(list.length, wanted.size, 'no entry twice');
        }
    }
});

/* ---- names and keys ---------------------------------------------------------- */

test('a handle is read from text and from any address, in every script', () => {
    for (const [text, handle] of [
        ['@Handle', 'Handle'], ['/@some.one-2/videos', 'some.one-2'], ['https://www.youtube.com/@a_b?x=1', 'a_b'],
        ['/@%EB%89%B4%EC%8A%A4', '뉴스'], ['@Mu\u0308ller', 'Müller'], ['/channel/UC123', ''], ['plain text', '']
    ]) assert.equal(features.handleFrom(text) || '', handle, text);
});

test('Tab is never a shortcut', () => {
    assert.equal(features.isReservedChord('Tab'), true);
    assert.equal(features.isReservedChord('Shift+Tab'), true);
});

test('a backup without shortcuts is not announced with some', () => {
    assert.equal(features.importPreview({ settings: { enabled: true } }).counts.bindings, 0);
    assert.ok(features.importPreview({ inputBindings: features.defaultInputBindings() }).counts.bindings > 0);
});

test('the undo of a block by name finds its own channel among several with that name', () => {
    const one = { name: 'Alex', handle: '', channelId: '', addedAt: 1000 };
    const met = { name: 'Alex', handle: 'alex_one', channelId: 'UC1', addedAt: 1000 };     // the page filled it in
    const two = { name: 'Alex', handle: 'alex_two', channelId: 'UC2', addedAt: 2000 };
    const again = { name: 'Alex', handle: 'alex_one', channelId: '', addedAt: 3000 };
    const many = Array.from({ length: 100 }, (_, i) => ({ name: 'Some channel ' + i, handle: 'some' + i, channelId: 'UCsome' + i, addedAt: i }));
    for (const rest of [[], many]) {        // a short list is kept whole, of a long one what changed
        const after = (before, then, now) => {
            const action = features.addRecentAction([], { type: 'block', label: 'x', before: { list: before }, after: { list: then } })[0];
            return undo(action, { list: now }).list.filter(entry => entry.name === 'Alex').map(entry => entry.handle || 'by name').sort();
        };
        assert.deepEqual(after(rest, [...rest, one], [...rest, met, two]), ['alex_two'], 'blocked');
        assert.deepEqual(after([...rest, one], rest, [...rest, two]), ['alex_two', 'by name'], 'unblocked');
        assert.deepEqual(after([...rest, met], rest, [...rest, again]), ['alex_one'], 'blocked again since, by its handle');
        assert.deepEqual(after(rest, [...rest, one], [...rest, met]), [], 'the only one');
    }
});

test('a watch page is known by its address, a shared stream by /live/ and its id', () => {
    const at = address => {
        const place = new URL(address, 'https://www.youtube.com');
        return [features.isWatchPage(place), features.watchPageVideo(place)];
    };
    assert.deepEqual(at('/watch?v=dFS9zcQ2Rv4&t=30'), [true, 'dFS9zcQ2Rv4']);
    assert.deepEqual(at('/watch'), [true, null]);
    assert.deepEqual(at('/live/dFS9zcQ2Rv4?si=abc'), [true, 'dFS9zcQ2Rv4']);
    assert.deepEqual(at('/live/dFS9zcQ2Rv4/'), [true, 'dFS9zcQ2Rv4']);
    for (const other of ['/', '/live', '/live/', '/live/short', '/live_chat?v=dFS9zcQ2Rv4', '/@name', '/@live',
        '/shorts/dFS9zcQ2Rv4', '/results?search_query=x&v=dFS9zcQ2Rv4', '/playlist?list=PL&v=dFS9zcQ2Rv4']) {
        assert.deepEqual(at(other), [false, null], other);
    }
});
