/* eslint-env node */
'use strict';

// The transcript workspace, the subscription collections and the Twitch
// extras in a whole page. Each test is a fault that was in 4.8.17.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { openWorkspace, openExperience, liveVideo, twitchPlayer, h, FakeEvent, dispatch, sharedStorage, makeClock } =
    require('./extras-page.js');
const { withData } = require('./youtube-page.js');

const WATCH_A = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const segment = (time, text) => h('ytd-transcript-segment-renderer', {},
    h('div', { class: 'segment-timestamp' }, time), h('yt-formatted-string', { class: 'segment-text' }, text));
const chapterItem = (time, title, seconds) => h('ytd-macro-markers-list-item-renderer', {},
    h('a', { href: `/watch?v=aaaaaaaaaaa&t=${seconds}s` },
        h('div', { id: 'details' }, h('h4', { class: 'macro-markers' }, title), h('div', { id: 'time' }, time))));
const player = (video = h('video', { class: 'html5-main-video' })) => h('div', { class: 'html5-video-player' }, video,
    h('div', { class: 'ytp-left-controls' }, h('span', { class: 'ytp-time-current' }, '0:00')),
    h('div', { class: 'ytp-right-controls' }));
const cues = page => page.document.querySelectorAll('.ytb-yw-transcript-list .ytb-yw-cue-text').map(n => n.textContent);
const statusLine = page => page.document.querySelector('.ytb-yw-status');
const openPanel = async page => {
    page.document.getElementById('ytb-yw-player-button').click();
    await page.clock.advance(1500);
};
const names = list => list.map(item => item.name + '[' + item.channels.map(c => c.handle) + ']').join(' ');
const collection = (name, ...handles) => ({
    id: 'c_' + name, name, color: '#ff0000', channels: handles.map(handle => ({ handle, name: handle, addedAt: 1 }))
});

/* ---- transcript workspace ---------------------------------------------------- */

for (const [where, panel] of [
    ['hidden, empty transcript panel in the page', () => h('ytd-engagement-panel-section-list-renderer', {
        'target-id': 'engagement-panel-searchable-transcript', visibility: 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN'
    }, h('div', { id: 'content' }))],
    ['no transcript panel in the page', () => null]
]) {
    test('transcript: YouTube\'s own button is pressed, once, with ' + where, async () => {
        const show = h('button', { 'aria-label': 'Show transcript' }, 'Show transcript');
        const panels = h('div', { id: 'panels' }, panel());
        show.addEventListener('click', () => panels.appendChild(h('ytd-transcript-renderer', {}, segment('0:03', 'hello'))));
        const page = await openWorkspace({
            url: WATCH_A,
            body: [player(), h('div', { id: 'description' }, h('ytd-video-description-transcript-section-renderer', {}, show)),
                h('div', { id: 'secondary-inner' }, panels)]
        });
        await openPanel(page);
        assert.equal(show.clicks, 1);
        assert.ok(page.document.getElementById('ytb-yw-workspace'), 'the workspace stays open');
        assert.deepEqual(cues(page), ['hello']);
    });
}

test('transcript: the newer segment markup gives the words without the spoken time', async () => {
    const view = (time, label, text) => h('transcript-segment-view-model', { class: 'ytwTranscriptSegmentViewModelHost' },
        h('div', { class: 'ytwTranscriptSegmentViewModelTimestamp' }, time),
        h('div', { class: 'ytwTranscriptSegmentViewModelTimestampA11yLabel' }, label), h('span', { role: 'text' }, text));
    const { api } = await openWorkspace({ url: WATCH_A });
    const read = [...api.parseTranscriptDom(h('div', {}, view('0:03', '3 seconds', 'welcome back'), view('1:05', '1 minute, 5 seconds', 'so today')))];
    assert.deepEqual(read.map(cue => [cue.start, cue.text]), [[3, 'welcome back'], [65, 'so today']]);
});

test('transcript: closed and opened again it shows the same words', async () => {
    const page = await openWorkspace({
        url: WATCH_A,
        body: [player(), h('div', { id: 'panels' }, h('ytd-transcript-renderer', {}, segment('0:01', 'one'), segment('0:05', 'two'))),
            h('div', { id: 'secondary-inner' })]
    });
    await openPanel(page);
    assert.deepEqual(cues(page), ['one', 'two']);
    await openPanel(page);
    assert.equal(page.document.getElementById('ytb-yw-workspace'), null);
    await openPanel(page);
    assert.deepEqual(cues(page), ['one', 'two']);
    // YouTube draws the side column again.
    page.document.getElementById('secondary-inner').replaceChildren();
    await page.clock.advance(2000);
    assert.deepEqual(cues(page), ['one', 'two']);
});

test('transcript: the previous video\'s words are not shown on the next one, and the file has the right name', async () => {
    const title = h('h1', {}, 'First title');
    const panel = h('ytd-engagement-panel-section-list-renderer', { 'target-id': 'engagement-panel-searchable-transcript' },
        segment('0:01', 'first words'), segment('0:05', 'more words'));
    const page = await openWorkspace({
        url: WATCH_A, body: [player(), h('ytd-watch-metadata', {}, title), h('div', { id: 'secondary-inner' }, panel)]
    });
    page.document.head.appendChild(h('meta', { name: 'title', content: 'First title' }));
    await openPanel(page);
    assert.deepEqual(cues(page), ['first words', 'more words']);

    await page.navigate('/watch?v=bbbbbbbbbbb', () => { title.textContent = 'Second title'; });
    assert.deepEqual(cues(page), [], 'the segments still in the panel belong to the first video');
    panel.replaceChildren(segment('0:02', 'second words'));
    await page.clock.advance(1000);
    assert.deepEqual(cues(page), ['second words']);

    const saved = [];
    page.document.addEventListener('click', event => { if (event.target.localName === 'a') saved.push(event.target.download); }, true);
    page.document.querySelector('#ytb-yw-workspace [data-action="download"]').click();
    assert.deepEqual(saved, ['Second title.txt']);
});

test('transcript: left open, it loads the next video\'s words by itself, once its page is there', async () => {
    const panels = h('div', { id: 'panels' }), flexy = h('ytd-watch-flexy', { 'video-id': 'aaaaaaaaaaa' });
    const description = words => {
        const show = h('button', { 'aria-label': 'Show transcript' }, 'Show transcript');
        // The words take YouTube a second.
        show.addEventListener('click', () => page.clock.setTimeout(() =>
            panels.replaceChildren(h('ytd-transcript-renderer', {}, words.map((text, i) => segment('0:0' + i, text)))), 1000));
        return h('ytd-video-description-transcript-section-renderer', {}, show);
    };
    const presses = () => page.document.querySelector('ytd-video-description-transcript-section-renderer button').clicks || 0;
    let section = description(['first words']);
    flexy.append(player(), h('div', { id: 'description' }, section), h('div', { id: 'secondary-inner' }, panels));
    const page = await openWorkspace({ url: WATCH_A, body: [flexy] });
    await openPanel(page);
    assert.deepEqual(cues(page), ['first words']);

    // The address is the next video's, the page still the last one's.
    await page.navigate('/watch?v=bbbbbbbbbbb');
    assert.deepEqual([cues(page), presses(), statusLine(page).dataset.mode], [[], 1, 'loading']);
    const next = description(['second words']);
    section.parentElement.replaceChildren(next);
    section = next;
    flexy.setAttribute('video-id', 'bbbbbbbbbbb');
    dispatch(page.document, new FakeEvent('yt-page-data-updated'));
    await page.clock.advance(800);
    assert.deepEqual([cues(page), presses(), statusLine(page).dataset.mode], [[], 1, 'loading']);
    await page.clock.advance(1200);
    assert.deepEqual([cues(page), presses(), statusLine(page).hidden], [['second words'], 1, true]);

    // A video without a transcript: said once, not asked for again and again.
    section.remove();
    await page.navigate('/watch?v=ccccccccccc', () => { panels.replaceChildren(); flexy.setAttribute('video-id', 'ccccccccccc'); });
    await page.clock.advance(6000);
    assert.deepEqual([cues(page), statusLine(page).dataset.mode], [[], 'empty']);
    assert.match(statusLine(page).textContent, /No rendered transcript cues/);
});

// A watch page in YouTube's order: the address first, the page with its button 1.2 s later,
// the words a second after a press on it. For the first 0.2 s of a page the press still
// opens the words of the video before (seen live 2026-12-23).
// videos: { a: { words: [...], by: 'Channel', chapters: [[seconds, name]] } }
async function tour(videos, options) {
    const id = letter => letter.repeat(11);
    const flexy = h('ytd-watch-flexy', {}), owner = h('div', { id: 'owner' }), description = h('div', { id: 'description' });
    const panels = h('div', { id: 'panels' }), chapters = h('div', { id: 'chapters' }), video = h('video', { class: 'html5-main-video' });
    video.currentTime = 0;
    const pressed = [];
    let page, before = '', since = -1000;
    const control = (label, name, then) => {
        const button = h('button', { 'aria-label': label }, label);
        button.addEventListener('click', () => {
            pressed.push(name);
            const early = page.clock.now() - since < 200;
            if (then) page.clock.setTimeout(() => then(early), 1000);
        });
        return button;
    };
    const show = letter => {
        const { words, by = 'Somebody', chapters: list = [] } = videos[letter];
        const last = before && videos[before].words;
        before = letter;
        if (page) since = page.clock.now();
        flexy.setAttribute('video-id', id(letter));
        owner.replaceChildren(control('Subscribe to ' + by + '.', 'Subscribe'));
        description.replaceChildren(words ? h('ytd-video-description-transcript-section-renderer', {},
            control('Show transcript', letter, early => panels.replaceChildren(h('ytd-transcript-renderer', {},
                (early && last || words).map((text, i) => segment('0:0' + i, text)))))) : 'No transcript here.');
        chapters.replaceChildren(...list.map(([seconds, name]) => h('ytd-macro-markers-list-item-renderer', {},
            h('a', { href: `/watch?v=${id(letter)}&t=${seconds}s` }, h('h4', {}, name)))));
    };
    show('a');
    flexy.append(player(video), h('ytd-watch-metadata', {}, owner, description), h('div', { id: 'secondary-inner' }, panels, chapters));
    page = await openWorkspace(Object.assign({ url: WATCH_A, body: [flexy] }, options));
    let clicks = 0;
    return Object.assign(page, {
        pressed, video, panels,
        async click(letter, wait) {
            const click = ++clicks;
            page.location.go('/watch?v=' + id(letter));
            dispatch(page.document, new FakeEvent('yt-navigate-finish'));
            page.clock.setTimeout(() => {
                if (click !== clicks) return;       // another video was clicked meanwhile
                show(letter);
                dispatch(page.document, new FakeEvent('yt-page-data-updated'));
            }, 1200);
            await page.clock.advance(wait);
        }
    });
}
const openButton = page => page.document.getElementById('ytb-yw-player-button');

test('transcript: opened in the second between a click and the next page, it waits for that page', async () => {
    const page = await tour({ a: { words: ['words of a'] }, b: { words: ['words of b'] } });
    await page.click('b', 500);
    openButton(page).click();
    await page.clock.advance(400);
    assert.deepEqual([cues(page), page.pressed, statusLine(page).dataset.mode], [[], [], 'loading']);
    page.document.querySelector('#ytb-yw-workspace [data-action="native"]').click();
    await page.clock.advance(3000);
    assert.deepEqual([cues(page), page.pressed], [['words of b'], ['b']]);
    page.document.querySelector('#ytb-yw-workspace [data-action="copy"]').click();
    await page.clock.advance(10);
    assert.match(page.clipboard[0], /words of b/);
});

test('transcript: words that arrive for a video already left are not shown on the next one', async () => {
    const page = await tour({ a: { words: ['words of a'] }, b: { words: ['words of b'] }, c: { words: ['words of c'] } });
    await openPanel(page);
    await page.click('b', 2100);        // the button of b is pressed, its words are on their way
    assert.deepEqual([cues(page), page.pressed], [[], ['a', 'b']]);
    await page.click('c', 0);
    for (let ms = 0; ms < 5000; ms += 100) {
        await page.clock.advance(100);
        assert.ok(['', 'words of c'].includes(cues(page).join()), ms + ' ms: ' + cues(page));
    }
    assert.deepEqual([cues(page), page.pressed], [['words of c'], ['a', 'b', 'c']]);
});

test('transcript: two videos with the same words both have them', async () => {
    const page = await tour({ a: { words: ['[Music]'] }, b: { words: ['[Music]'] } });
    await openPanel(page);
    await page.click('b', 1300);
    page.panels.replaceChildren();      // YouTube clears its panel before it fills it again
    await page.clock.advance(3000);
    assert.deepEqual([cues(page), page.pressed], [['[Music]'], ['a', 'b']]);
});

test('transcript: a button that names a channel is never pressed', async () => {
    const by = 'Jazz Transcriptions';
    const page = await tour({ a: { words: ['words of a'], by }, b: { words: ['words of b'], by }, c: { by } });
    await openPanel(page);
    await page.click('b', 5000);
    assert.deepEqual([cues(page), page.pressed], [['words of b'], ['a', 'b']]);
    await page.click('c', 8000);
    assert.deepEqual([cues(page), page.pressed, statusLine(page).dataset.mode], [[], ['a', 'b'], 'empty']);
});

test('transcript: a link to a time in the same video does not open YouTube\'s panel again', async () => {
    const page = await tour({ a: { words: ['words of a'] } });
    await openPanel(page);
    page.panels.replaceChildren();      // closed by the viewer
    await page.clock.advance(1000);
    for (const seconds of [90, 120]) await page.navigate('/watch?v=aaaaaaaaaaa&t=' + seconds + 's');
    assert.deepEqual(page.pressed, ['a']);
});

test('transcript: the page is watched even when the settings are there before its <body>', async () => {
    const page = await tour({ a: { words: ['words of a'] }, b: { words: ['words of b'] } }, { bodyAfter: 300, settle: 3000 });
    await openPanel(page);
    await page.click('b', 1700);
    // Only the change of the page itself tells that the words are there.
    page.panels.replaceChildren(h('ytd-transcript-renderer', {}, segment('0:01', 'early words of b')));
    await page.clock.advance(200);
    assert.deepEqual(cues(page), ['early words of b']);
});

test('transcript: during an ad the list does not follow the ad\'s clock', async () => {
    const page = await tour({ a: { words: ['one', 'two', 'three'] } });
    await openPanel(page);
    const box = page.document.querySelector('.html5-video-player');
    const marked = seconds => {
        page.video.currentTime = seconds;
        dispatch(page.video, new FakeEvent('timeupdate', { bubbles: false }));
        return page.document.querySelectorAll('.ytb-yw-transcript-list [aria-current]').length;
    };
    assert.equal(marked(1.5), 1);
    box.classList.add('ad-showing');
    assert.equal(marked(2.5), 0);
    box.classList.remove('ad-showing');
    assert.equal(marked(2.5), 1);
});

test('chapters: those of the video before are not offered on the next one, nor used by the keys', async () => {
    const page = await tour({
        a: { words: ['words of a'], chapters: [[0, 'a one'], [90, 'a two']] },
        b: { words: ['words of b'], chapters: [[0, 'b one'], [300, 'b two']] }
    });
    const next = () => {
        page.video.currentTime = 10;
        const detail = { action: 'nextChapter' };
        dispatch(page.document, new FakeEvent('ytb-workspace-action', { detail }));
        assert.equal(!!detail.moved, page.video.currentTime !== 10, 'the key is told whether it moved');
        return page.video.currentTime;
    };
    const listed = () => page.document.querySelectorAll('.ytb-yw-chapter-list .ytb-yw-cue-text').map(n => n.textContent);
    assert.equal(next(), 90);
    await page.click('b', 500);
    assert.equal(next(), 10, 'the page still holds the chapters of a');
    openButton(page).click();
    assert.deepEqual(listed(), []);
    await page.clock.advance(3000);
    assert.equal(next(), 300);
    assert.deepEqual(listed(), ['b one', 'b two']);
});

test('transcript: messages stay, and playback does not make the page read everything again', async () => {
    const page = await openWorkspace({
        url: WATCH_A, body: [player(), h('ytd-transcript-renderer', {}, segment('0:01', 'one')), h('div', { id: 'secondary-inner' })]
    });
    await openPanel(page);
    page.document.querySelector('#ytb-yw-workspace [data-action="copy"]').click();
    await page.clock.advance(100);
    assert.equal(statusLine(page).textContent, 'Transcript copied.');
    const writes = statusLine(page).textWrites;
    const time = page.document.querySelector('.ytp-time-current');
    for (let i = 1; i <= 10; i++) {
        time.textContent = '0:' + String(i).padStart(2, '0');
        await page.clock.advance(1000);
    }
    assert.equal(statusLine(page).textContent, 'Transcript copied.');
    assert.equal(statusLine(page).textWrites, writes, 'a polite live region is read out at each write');
    const cue = page.document.querySelector('.ytb-yw-transcript-list .ytb-yw-cue');
    assert.equal(cue.getAttribute('aria-label'), '0:01 one');
});

test('chapters: each one once, with its name, and only from this video', async () => {
    const { api } = await openWorkspace({ url: WATCH_A });
    const link = (seconds, text, video = 'aaaaaaaaaaa') => h('span', { dir: 'auto' },
        h('a', { class: 'yt-core-attributed-string__link', href: `/watch?v=${video}&t=${seconds}s` }, text));
    const description = () => h('div', { id: 'description' }, h('ytd-text-inline-expander', { id: 'description-inline-expander' },
        h('yt-attributed-string', {}, h('span', { class: 'yt-core-attributed-string', dir: 'auto' },
            'My summer trip.\n', link(0, '0:00'), ' Intro\n', link(90, '1:30'), ' Packing the car\n', link(615, '10:15'), ' On the road\n',
            'Part one is here: ', link(42, '0:42', 'bbbbbbbbbbb'), '\n'))));
    const listed = h('div', {}, chapterItem('0:00', 'Intro', 0), chapterItem('1:30', 'Packing the car', 90), chapterItem('10:15', 'On the road', 615));
    const expected = [[0, 'Intro'], [90, 'Packing the car'], [615, 'On the road']];
    const read = root => [...api.parseChaptersFromDOM(root)].map(chapter => [chapter.start, chapter.title]);
    assert.deepEqual(read(h('div', {}, description(), listed)), expected);
    assert.deepEqual(read(h('div', {}, description())), expected);

    // The usual end: no line break after the last one, then the description's own buttons.
    const last = h('div', { id: 'description' }, h('yt-attributed-string', {}, link(0, '0:00'), ' Intro\n', link(90, '1:30'), ' The end'),
        h('button', {}, 'Show less'), h('button', {}, 'Show transcript'));
    assert.deepEqual(read(h('div', {}, last)), [[0, 'Intro'], [90, 'The end']]);
});

test('styled captions are read once, without their invisible characters', async () => {
    const { api } = await openWorkspace({ url: WATCH_A });
    const z = '\u200b';
    const read = [...api.parseTranscriptDom(h('div', {},
        segment('0:01', `${z}${z}${z} ${z}I built this,${z} ${z}${z} ${z}${z}${z} ${z}I built this,${z}`),
        segment('0:02', `${z}and ${z} that`), segment('0:03', 'no no'), segment('0:04', z + 'no'), segment('0:05', `${z} ${z}`)))];
    assert.deepEqual(read.map(cue => cue.text), ['I built this,', 'and that', 'no no', 'no']);
});

test('clocks with dots (Finnish, Danish, Indonesian) are minutes and seconds', async () => {
    const { api } = await openWorkspace({ url: WATCH_A });
    const read = [...api.parseTranscriptDom(h('div', {}, segment('0.05', 'a'), segment('10.35', 'b'), segment('1.02.33', 'c'), segment('1:02:34', 'd')))];
    assert.deepEqual(read.map(cue => cue.start), [5, 635, 3753, 3754]);
});

test('transcript: the list follows the video, but leaves the reader and the page alone', async () => {
    const video = h('video', { class: 'html5-main-video' });
    video.currentTime = 0;
    const page = await openWorkspace({
        url: WATCH_A, body: [player(video),
            h('ytd-transcript-renderer', {}, Array.from({ length: 40 }, (_, i) => segment('0:' + String(i).padStart(2, '0'), 'w' + i))),
            h('div', { id: 'secondary-inner' })]
    });
    await openPanel(page);
    const list = page.document.querySelector('.ytb-yw-transcript-list');
    const lines = list.querySelectorAll('.ytb-yw-cue');
    list.scrollTop = 0;
    list.clientHeight = 300;
    list.getBoundingClientRect = () => ({ top: 200 });
    lines.forEach((line, i) => {
        line.offsetTop = 200 + i * 30;
        line.offsetHeight = 30;
        line.getBoundingClientRect = () => ({ top: 200 + i * 30 - list.scrollTop });
    });
    const play = (from, to) => {
        for (let t = from; t < to; t++) { video.currentTime = t; dispatch(video, new FakeEvent('timeupdate', { bubbles: false })); }
    };
    play(1, 9);
    assert.equal(list.scrollTop, 0, 'lines 1 to 8 are in view already');
    list.hovered = true;
    list.scrollTop = 900;
    play(9, 15);
    assert.equal(list.scrollTop, 900, 'the reader is further down');
    list.hovered = false;
    play(15, 30);
    assert.ok(list.scrollTop > 400 && list.scrollTop < 900, 'follows again: ' + list.scrollTop);
    assert.equal(lines.filter(line => line.scrolledIntoView).length, 0, 'scrollIntoView would move the page too');
});

/* ---- collections --------------------------------------------------------------- */

const card = name => h('ytd-rich-item-renderer', {}, h('yt-lockup-view-model', {}, h('a', { href: '/@' + name }, name)));
const browse = (subtype, ...cards) => h('ytd-browse', { 'page-subtype': subtype },
    h('div', { id: 'primary' }, h('ytd-rich-grid-renderer', {}, cards)));
const SUBSCRIPTIONS = 'https://www.youtube.com/feed/subscriptions';
const openManager = async (collections, options = {}) => {
    const page = await openWorkspace(Object.assign({
        url: SUBSCRIPTIONS, body: [browse('subscriptions', card('zed'))], data: { settings: {}, ytCollections: collections }
    }, options));
    page.byText('Manage').click();
    await page.clock.advance(20);
    return page;
};
const fromOtherTab = async (page, collections) => {
    await page.storage.set({ data: Object.assign({}, page.storage.store.data, { ytCollections: collections }) });
    await page.clock.advance(500);
};

test('collections: the toolbar is on the page the user sees after Home, not in hidden Home', async () => {
    const home = browse('home', card('a'), card('b'));
    const pages = h('div', { id: 'page-manager' }, home);
    const page = await openWorkspace({ body: [pages] });
    await page.navigate('/feed/subscriptions', () => { home.hidden = true; pages.appendChild(browse('subscriptions', card('a'))); });
    const toolbar = page.document.getElementById('ytb-yw-collection-toolbar');
    assert.equal(toolbar.closest('ytd-browse').getAttribute('page-subtype'), 'subscriptions');
    assert.equal(page.document.querySelectorAll('#ytb-yw-collection-toolbar').length, 1);
});

test('collections: the channel button is in the visible header and names that channel', async () => {
    const channel = name => h('ytd-browse', { 'page-subtype': 'channels' }, h('yt-page-header-renderer', {}, h('yt-page-header-view-model', {},
        h('h1', {}, name), h('yt-flexible-actions-view-model', {}, h('button', {}, 'Subscribe')))));
    const alpha = channel('Alpha');
    const pages = h('div', {}, alpha);
    const page = await openWorkspace({ url: 'https://www.youtube.com/@alpha', body: [pages] });
    const button = () => page.document.getElementById('ytb-yw-channel-add');
    assert.equal(button().closest('ytd-browse'), alpha);
    const bravo = channel('Bravo');
    await page.navigate('/@bravo', () => { alpha.hidden = true; pages.appendChild(bravo); });
    assert.equal(button().closest('ytd-browse'), bravo);
    button().click();
    await page.clock.advance(50);
    assert.match(page.document.querySelector('.ytb-yw-modal-title').textContent, /Bravo/);
});

test('collections: one button per video, also where YouTube nests one card in another', async () => {
    const page = await openWorkspace({ body: [browse('home', card('a')), h('ytd-compact-video-renderer', {}, h('a', { href: '/@b' }, 'B'))] });
    assert.equal(page.document.querySelectorAll('ytd-rich-item-renderer .ytb-yw-card-add').length, 1);
    assert.equal(page.document.querySelectorAll('ytd-compact-video-renderer .ytb-yw-card-add').length, 1);
});

test('collections: a collaboration belongs to everyone in it, and "+" adds its uploader', async () => {
    const ALPHA = { name: 'Alpha', handle: 'alpha', id: 'UCalphaalphaalphaalphaal' }, BETA = { name: 'Beta', handle: 'beta', id: 'UCbetabetabetabetabetabe' };
    const cell = (id, text, people) => withData(h('ytd-rich-item-renderer', {}, h('yt-lockup-view-model', {}, h('a', { href: '/watch?v=' + id }), h('span', {}, text))), 'cell', people);
    const cards = {
        alone: cell('alonevideo1', 'Alpha', [ALPHA]),
        uploaded: cell('uploadedby1', 'Alpha and Beta', [ALPHA, BETA]),
        joined: cell('joinedvideo', 'Beta and Alpha', [BETA, ALPHA]),
        other: cell('othervideo1', 'Beta', [BETA])
    };
    const page = await openWorkspace({
        url: SUBSCRIPTIONS, body: [browse('subscriptions', ...Object.values(cards))], data: { settings: {}, ytCollections: [collection('One', 'alpha')] }
    });
    const pick = value => {
        const select = page.document.querySelector('#ytb-yw-collection-toolbar select');
        select.value = value;
        select.dispatchEvent({ type: 'change' });
    };
    const shown = () => Object.keys(cards).filter(key => !cards[key].classList.contains('ytb-yw-filtered'));
    pick('c_One');
    assert.deepEqual(shown(), ['alone', 'uploaded', 'joined']);
    assert.equal(page.document.querySelectorAll('yt-lockup-view-model.ytb-yw-filtered').length, 0, 'no empty cells');
    pick('__uncollected__');
    assert.deepEqual(shown(), ['other']);
    assert.equal(cards.joined.querySelector('.ytb-yw-card-add').getAttribute('aria-label'), 'Add Beta to a collection');
});

test('collections: filtering many channels stays quick', async () => {
    const many = Array.from({ length: 300 }, (_, i) => 'channel' + i);
    const cards = Array.from({ length: 60 }, (_, i) => card('channel' + i * 7));
    const page = await openWorkspace({
        url: SUBSCRIPTIONS, body: [browse('subscriptions', ...cards)], data: { settings: {}, ytCollections: [collection('Big', ...many)] }
    });
    const select = page.document.querySelector('#ytb-yw-collection-toolbar select');
    const started = performance.now();
    select.value = 'c_Big';
    select.dispatchEvent({ type: 'change' });
    const spent = performance.now() - started;
    const shown = cards.filter(node => !node.classList.contains('ytb-yw-filtered')).length;
    assert.equal(shown, 43, 'channel0, channel7, ... channel294');
    assert.ok(spent < 400, 'took ' + Math.round(spent) + ' ms');
});

test('collections: a wrong file changes nothing, and other spellings of ours are read', async () => {
    const stored = [collection('News', 'a', 'b'), collection('Music', 'm')];
    const { api } = await openWorkspace();
    const csv = api.serializeCollectionsCSV(stored);
    const files = [
        ['json', JSON.stringify({ settings: {}, ytCollections: [collection('Backup', 'x')] }), 'Backup[x]'],
        ['json', '{"version":1,"blockedChannels":["@a"]}', null],
        ['json', JSON.stringify({ collections: [null, collection('Edited', 'y')] }), 'Edited[y]'],
        ['csv', csv.replace(/,/g, ';'), 'News[a,b] Music[m]'],
        ['csv', csv.replace('collection_name', 'Collection'), null],
        ['csv', csv, 'News[a,b] Music[m]']
    ];
    for (const [kind, text, expected] of files) {
        const page = await openManager(stored);
        const input = page.document.querySelectorAll('input').find(node => node.type === 'file' && node.accept.includes(kind));
        input.files = [{ text: async () => text }];
        input.dispatchEvent({ type: 'change' });
        await page.clock.advance(1000);
        assert.equal(names(page.collections()), expected || names(stored), text.slice(0, 40));
        assert.deepEqual(page.alerts, expected ? [] : ['No collections found in that file. Nothing was changed.']);
    }
});

test('collections: an edit does not undo what another tab just saved', async () => {
    const page = await openManager([collection('News', 'a', 'b')]);
    await fromOtherTab(page, [collection('News', 'a', 'b', 'other')]);
    page.byLabel('Remove a from News').click();
    await page.clock.advance(500);
    assert.equal(names(page.collections()), 'News[b,other]');

    const order = await openManager([collection('One', 'a'), collection('Two', 'b'), collection('Three', 'c'), collection('Four', 'd')]);
    await fromOtherTab(order, [collection('Two', 'b'), collection('Three', 'c'), collection('Four', 'd')]);
    order.byLabel('Move Three up').click();
    await order.clock.advance(500);
    assert.equal(names(order.collections()), 'Three[c] Two[b] Four[d]');
});

test('collections: two quick edits on a slow disk are both kept', async () => {
    const clock = makeClock();
    const storage = sharedStorage({ data: { settings: {}, ytCollections: [collection('News', 'a', 'b', 'c')] } });
    const page = await openManager(null, { clock, storage });
    storage.latency = () => new Promise(resolve => clock.setTimeout(resolve, 60));
    page.byLabel('Remove a from News').click();
    await clock.advance(150);
    page.byLabel('Remove b from News').click();
    await clock.advance(2000);
    assert.equal(names(page.collections()), 'News[c]');
});

test('collections: the keyboard user stays in the dialog', async () => {
    const page = await openManager([collection('News', 'a', 'b')]);
    const { document } = page;
    const inDialog = () => !!document.activeElement.closest('.ytb-yw-modal');
    assert.equal(document.activeElement.localName, 'input', 'typing can start at once');
    document.querySelector('.ytb-yw-manager-channels').setAttribute('open', '');
    const remove = page.byLabel('Remove a from News');
    remove.focus();
    remove.click();
    await page.clock.advance(200);
    assert.ok(inDialog());
    assert.ok(document.querySelector('.ytb-yw-manager-channels').hasAttribute('open'), 'the list stays unfolded');
});

test('collections: a failed first read never leads to an empty list being saved', async () => {
    const storage = sharedStorage({ data: { settings: {}, ytCollections: [collection('News', 'a', 'b')] } });
    storage.failing = 1;
    const page = await openWorkspace({ storage, body: [h('ytd-compact-video-renderer', {}, h('a', { href: '/@c' }, 'C'))], settle: 500 });
    assert.equal(page.document.querySelector('.ytb-yw-card-add'), null, 'nothing to press before the list is known');
    await page.clock.advance(3000);
    page.document.querySelector('.ytb-yw-card-add').click();
    await page.clock.advance(50);
    const box = page.document.querySelector('.ytb-yw-modal input[type="checkbox"]');
    assert.ok(box, 'the stored collection is offered');
});

/* ---- Twitch: live tools and recovery ------------------------------------------------ */

const chip = page => page.document.getElementById('ytbtw-recovery-status').textContent;
const act = (page, action) => dispatch(page.document, new FakeEvent('ytbtw-experience-action', { detail: { action } }));
const until = async (page, wanted, limit = 60000) => {
    for (let waited = 0; waited < limit && !wanted.test(chip(page)); waited += 250) await page.clock.advance(250);
    assert.match(chip(page), wanted);
};

for (const duration of [Infinity, 1073741824]) {
    test('live edge: a cushion stays, with a duration of ' + duration, async () => {
        const clock = makeClock();
        const video = liveVideo(clock, { ahead: 12, duration });
        const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
        assert.equal(page.document.getElementById('ytbtw-live-edge').hidden, false);
        assert.match(page.document.getElementById('ytbtw-live-delay').textContent, /12s behind/);
        act(page, 'liveEdge');
        const left = video.buffered.end(0) - video.currentTime;
        assert.ok(left > 1.4 && left < 1.6, 'left in hand: ' + left);
    });
}

for (const duration of [1073741824, 9223372036854.775]) {
    test('a stream that has downloaded nothing yet is not thrown to second ' + duration, async () => {
        const clock = makeClock();
        const video = liveVideo(clock, { duration, empty: true });
        const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
        const delay = page.document.getElementById('ytbtw-live-delay');
        assert.equal(delay.hidden, true, delay.textContent);
        act(page, 'liveEdge');
        assert.deepEqual(page.toasts, []);
        await clock.advance(12000);         // the recovery has tried by now
        assert.deepEqual(video.seeks, []);
        video.arrive();
        await clock.advance(5000);
        assert.equal(delay.hidden, false);
        assert.match(delay.textContent, /^\d+s behind$/);
    });
}

test('live edge: a recording is not moved', async () => {
    const clock = makeClock();
    const video = liveVideo(clock, { duration: 7200 });
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)], url: 'https://www.twitch.tv/videos/123' });
    act(page, 'liveEdge');
    assert.deepEqual(video.seeks, []);
});

test('recovery: a stream that came back by itself is left alone', async () => {
    const clock = makeClock();
    const video = liveVideo(clock, { ahead: 12 });
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
    video.freeze(true);
    await until(page, /^Retry 1/);
    video.freeze(false);
    await clock.advance(3000);
    assert.deepEqual(video.seeks, []);
    assert.equal(video.plays, 0);
});

test('recovery: time spent paused is not a stall, and a paused player is not started', async () => {
    const clock = makeClock();
    const video = liveVideo(clock, { ahead: 8 });
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
    video.pause();
    await clock.advance(600000);
    await clock.advance(2400);
    video.freeze(true);
    video.play();
    await clock.advance(3000);
    assert.equal(chip(page), '', 'three seconds of loading after ten minutes of pause');

    const other = liveVideo(clock);
    const second = await openExperience({ clock, video: other, body: [twitchPlayer(other)] });
    other.pause();
    other.error = { code: 2 };
    await clock.advance(6000);
    assert.equal(other.paused, true);
    assert.equal(other.loads, 0);
    assert.equal(chip(second), '');
});

test('recovery: giving up is written down once, not every few seconds', async () => {
    const clock = makeClock();
    const video = liveVideo(clock);
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
    video.stopFeed();
    await until(page, /^Recovery stopped/, 200000);
    await clock.advance(5000);
    assert.equal(page.storage.store.data.twitchDiagnostics.player.status, 'failed');
    const writes = page.storage.writes.length;
    await clock.advance(600000);
    assert.equal(page.storage.writes.length, writes);
});

test('recovery: pausing or hiding a dead stream is not "Playback recovered"', async () => {
    for (const how of ['hide', 'pause']) {
        const clock = makeClock();
        const video = liveVideo(clock);
        const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
        video.stopFeed();
        await until(page, /^Retry 3/);
        if (how === 'hide') page.document.hidden = true; else video.pause();
        await clock.advance(6000);
        assert.notEqual(page.storage.store.data.twitchDiagnostics.player.status, 'recovered', how);
    }
});

test('delay text: no "60s behind", and only written when it changes', async () => {
    for (const [ahead, text] of [[1.5, 'Live'], [59.4, '59s behind'], [59.7, '1m 0s behind'], [119.7, '2m 0s behind']]) {
        const at = makeClock();
        const stream = liveVideo(at, { ahead });
        const { document } = await openExperience({ clock: at, video: stream, body: [twitchPlayer(stream)] });
        assert.equal(document.getElementById('ytbtw-live-delay').textContent, text);
    }
    const clock = makeClock();
    const video = liveVideo(clock, { ahead: 8 });
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)] });
    const delay = page.document.getElementById('ytbtw-live-delay');
    const writes = delay.textWrites;
    await clock.advance(60000);
    assert.equal(delay.textWrites, writes);
    assert.equal(delay.getAttribute('aria-live'), null);
});

/* ---- Twitch: sidebar --------------------------------------------------------------- */

const sideCard = login => h('div', { class: 'tw-transition' }, h('div', {}, h('div', { class: 'side-nav-card' },
    h('a', { href: '/' + login, 'data-test-selector': 'followed-channel' }, h('div', { 'data-a-target': 'side-nav-card-metadata' },
        h('p', { 'data-a-target': 'side-nav-title', title: login }, login))))));
const sideList = (...logins) => h('div', { class: 'tw-transition-group' }, logins.map(sideCard));
const isFiltered = node => !!node.closest('.ytbtw-sidebar-filtered');

// The same row as Twitch draws it in the folded sidebar (live, 2026-12-23).
const foldedCard = (login, name, says) => h('div', { class: 'tw-transition' }, h('div', {}, h('div', { class: 'side-nav-card' },
    h('a', { href: '/' + login, class: 'side-nav-card tw-link' },
        h('div', { class: 'side-nav-card__avatar' }, h('img', { class: 'tw-image-avatar', alt: name })),
        h('p', {}, says),
        h('div', { class: 'side-nav-card__link__tooltip-arrow' }, h('p', {}, 'Use the Right Arrow Key to show more information.'))))));
const visibleRows = list => list.childNodes.filter(node => node.matches('.tw-transition') && !isFiltered(node))
    .map(row => row.querySelector('a').getAttribute('href').slice(1));

test('sidebar: folded, it keeps every channel, and opened again too', async () => {
    const list = sideList('alpha', 'bravo', 'charlie');
    const nav = h('div', { class: 'side-nav side-nav--expanded' }, list);
    const page = await openExperience({ body: [nav] });
    const show = rows => {
        for (const row of list.childNodes.filter(node => node.matches('.tw-transition'))) row.remove();
        list.append(...rows);
        return page.clock.advance(3000);
    };
    assert.deepEqual(visibleRows(list), ['alpha', 'bravo', 'charlie']);
    nav.className = 'side-nav side-nav--collapsed';
    await show([foldedCard('alpha', 'Alpha', 'Live, Just Chatting'), foldedCard('bravo', 'Bravo', 'Live, Chess'), foldedCard('charlie', 'Charlie', 'Offline')]);
    assert.deepEqual(visibleRows(list), ['alpha', 'bravo', 'charlie']);
    const star = list.querySelector('.ytbtw-sidebar-favourite');
    assert.equal(star.getAttribute('aria-label'), 'Add Alpha to local favourites', 'the channel, not what it is doing');
    // Twitch keeps the row and only changes what is in it.
    for (const link of list.querySelectorAll('a')) link.classList.remove('side-nav-card');
    nav.className = 'side-nav side-nav--expanded';
    await page.clock.advance(3000);
    assert.deepEqual(visibleRows(list), ['alpha', 'bravo', 'charlie']);
    await show([sideCard('alpha'), sideCard('bravo'), sideCard('charlie')]);
    assert.deepEqual(visibleRows(list), ['alpha', 'bravo', 'charlie']);
});

test('sidebar: a search text out of sight in the folded sidebar hides nothing', async () => {
    const list = sideList('alpha', 'bravo');
    const nav = h('div', { class: 'side-nav side-nav--expanded' }, list);
    const page = await openExperience({ body: [nav] });
    const fold = (name, card) => {              // Twitch draws the rows anew each time
        nav.className = 'side-nav side-nav--' + name;
        for (const row of list.childNodes.filter(node => node.matches('.tw-transition'))) row.remove();
        list.append(...['alpha', 'bravo'].map(login => card(login, login, 'Live, Chess')));
        return page.clock.advance(3000);
    };
    const search = page.document.querySelector('#ytbtw-sidebar-tools input');
    search.value = 'brav';
    search.dispatchEvent({ type: 'input' });
    await page.clock.advance(3000);
    assert.deepEqual(visibleRows(list), ['bravo']);
    await fold('collapsed', foldedCard);
    assert.deepEqual(visibleRows(list), ['alpha', 'bravo']);
    await fold('expanded', sideCard);
    assert.deepEqual(visibleRows(list), ['bravo'], 'the text is in the box again');
});

test('sidebar: of a channel in two sections the upper row stays, whichever came first', async () => {
    const followed = sideList('alpha'), also = sideList('bravo', 'charlie');
    const page = await openExperience({
        body: [h('nav', { class: 'side-nav side-nav--expanded' }, h('div', { class: 'side-nav-section' }, followed), h('div', { class: 'side-nav-section' }, also))],
        data: { settings: {}, twitchSidebar: { favorites: [{ login: 'bravo' }], groups: [] } }
    });
    assert.deepEqual([visibleRows(followed), visibleRows(also)], [['alpha'], ['bravo', 'charlie']]);
    followed.append(sideCard('bravo'));         // a followed channel goes live
    await page.clock.advance(3000);
    assert.deepEqual([visibleRows(followed), visibleRows(also)], [['alpha', 'bravo'], ['charlie']]);
    assert.deepEqual([followed, also].map(list => list.classList.contains('ytbtw-sidebar-sorted')), [true, false]);
});

test('the overlay\'s switches in the player panel follow a change made in another tab', async () => {
    const clock = makeClock();
    const storage = sharedStorage({ data: { settings: { twPlayerControls: true, twChatOverlay: true, twChatOverlayAutoHide: true } } });
    const video = liveVideo(clock);
    const page = await openExperience({ clock, storage, video, body: [twitchPlayer(video)] });
    page.document.getElementById('ytbtw-player-settings').click();
    const control = name => page.document.querySelectorAll('input').find(input => input.name === name);
    assert.equal(control('autoHide').checked, true);
    const data = structuredClone(storage.store.data);
    data.settings.twChatOverlayAutoHide = false;
    await storage.set({ data });
    await clock.advance(3000);
    assert.equal(control('autoHide').checked, false);
    control('width').value = '500';
    control('width').dispatchEvent(new FakeEvent('change'));
    await clock.advance(3000);
    assert.equal(storage.store.data.settings.twChatOverlayAutoHide, false, 'and is not written back');
});

test('sidebar: favourites come first, and only then is Twitch\'s list rearranged', async () => {
    const list = sideList('alpha', 'bravo', 'charlie');
    const page = await openExperience({ body: [list] });
    assert.equal(list.classList.contains('ytbtw-sidebar-sorted'), false);
    const star = login => list.childNodes.find(row => row.querySelector('a[href="/' + login + '"]'))
        .querySelector('.ytbtw-sidebar-favourite').click();
    star('charlie');
    await page.clock.advance(500);
    // `order` counts in a flex list only, and Twitch's is a block.
    assert.equal(list.classList.contains('ytbtw-sidebar-sorted'), true);
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'twitch-experience.css'), 'utf8').replace(/\s+/g, ' ');
    assert.match(css, /\.ytbtw-sidebar-sorted \{ display: flex !important; flex-direction: column; \}/);
    assert.match(css, /#ytbtw-sidebar-tools \{[^}]*order: -2000;/, 'the search box stays above them');
    const order = login => Number(list.childNodes.find(row => row.querySelector('a[href="/' + login + '"]')).style.getPropertyValue('--ytbtw-sidebar-order') || 0);
    assert.ok(order('charlie') < order('alpha') && order('charlie') > -2000);
    star('charlie');
    await page.clock.advance(500);
    assert.equal(list.classList.contains('ytbtw-sidebar-sorted'), false);
    star('bravo');
    await page.clock.advance(500);
    page.controller.retire();
    assert.equal(list.classList.contains('ytbtw-sidebar-sorted'), false, 'nothing of ours stays behind');
});

test('sidebar: the search box stays when the first channel does not match, and keeps the focus', async () => {
    const list = sideList('alpha', 'bravo', 'charlie');
    const page = await openExperience({ body: [h('nav', {}, h('div', { class: 'side-nav-section' }, list))] });
    const search = () => page.document.querySelector('#ytbtw-sidebar-tools input');
    search().focus();
    search().value = 'char';
    search().dispatchEvent({ type: 'input' });
    await page.clock.advance(5000);
    assert.equal(isFiltered(search()), false);
    assert.deepEqual(list.querySelectorAll('.side-nav-card').filter(node => !isFiltered(node)).map(node => node.querySelector('p').textContent), ['charlie']);
    // Twitch sorts the list again while the user is typing.
    const before = search();
    const rows = list.childNodes.filter(node => node.matches('.tw-transition'));
    list.insertBefore(rows[2], rows[0]);
    await page.clock.advance(3000);
    assert.equal(search(), before);
    assert.equal(page.document.activeElement, before);
});

test('sidebar: a wrong file changes nothing, the full backup is read', async () => {
    const sidebar = { favorites: [{ login: 'alpha' }, { login: 'bravo' }], groups: [{ id: 'g', name: 'Friends', channels: [{ login: 'alpha' }] }] };
    for (const [text, favourites] of [
        [JSON.stringify({ settings: {}, twitchSidebar: { favorites: [{ login: 'charlie' }], groups: [] } }), 1], ['[]', 2], ['{"settings":{}}', 2]
    ]) {
        const page = await openExperience({ body: [sideList('alpha')], data: { settings: {}, twitchSidebar: sidebar } });
        page.document.querySelectorAll('#ytbtw-sidebar-tools button').find(b => b.textContent === 'Manage').click();
        const input = page.document.querySelectorAll('#ytbtw-sidebar-manager input').find(node => node.type === 'file');
        input.files = [{ text }];
        input.dispatchEvent({ type: 'change' });
        await page.clock.advance(1000);
        const saved = page.storage.store.data.twitchSidebar;
        assert.equal((saved.favorites || saved.favourites).length, favourites, text.slice(0, 30));
    }
});

test('sidebar manager: a save elsewhere leaves the half-typed name and the focus', async () => {
    const page = await openExperience({
        body: [sideList('alpha')],
        data: { settings: {}, twitchSidebar: { favorites: [], groups: [{ id: 'friends', name: 'Friends', channels: [{ login: 'alpha' }] }] } }
    });
    const { document } = page;
    document.querySelectorAll('#ytbtw-sidebar-tools button').find(b => b.textContent === 'Manage').click();
    const name = () => document.querySelector('.ytbtw-manager-create input');
    name().focus();
    name().value = 'Speedru';
    await page.storage.set({ data: Object.assign({}, page.storage.store.data, { ytVolume: 40 }) });
    await page.clock.advance(50);
    assert.equal(name().value, 'Speedru');
    assert.equal(document.activeElement, name());
    const collapse = document.querySelector('.ytbtw-manager-row button');
    collapse.focus();
    collapse.click();
    await page.clock.advance(400);
    assert.ok(document.activeElement.closest('#ytbtw-sidebar-manager'));
});

/* ---- Twitch: chat overlay -------------------------------------------------------------- */

test('overlay: the next channel gets its chat', async () => {
    const clock = makeClock();
    const video = liveVideo(clock);
    const chatOf = login => h('div', { class: 'stream-chat' }, h('div', { class: 'chat-line__message' }, 'hello from ' + login));
    const holder = h('div', {}, chatOf('alpha'));
    const shell = h('div', { class: 'chat-shell chat-shell__expanded' }, holder);
    const inner = h('div', {}, shell);
    const column = h('div', { class: 'channel-root__right-column' }, inner);
    const page = await openExperience({ clock, video, body: [twitchPlayer(video), column], url: 'https://www.twitch.tv/alpha' });
    const { document } = page;
    dispatch(document.getElementById('ytbtw-chat-overlay-toggle'), new FakeEvent('click'));
    await clock.advance(500);
    assert.match(document.getElementById('ytbtw-chat-overlay').textContent, /hello from alpha/);
    assert.doesNotMatch(column.textContent, /hello/);
    // Twitch swaps the chat 0.1 s after the click, where it rendered it.
    const old = holder.querySelector('.stream-chat');
    assert.ok(old, 'the chat is still where Twitch will look for it');
    holder.removeChild(old);
    holder.appendChild(chatOf('bravo'));
    page.location.go('/bravo');
    page.controller.onNavigation();
    assert.equal(document.getElementById('ytbtw-chat-overlay'), null);
    assert.equal(shell.parentElement, inner);
    assert.match(column.textContent, /hello from bravo/);
    assert.equal(shell.classList.contains('ytbtw-overlay-chat-node'), false);
});

test('overlay: it can hide while the mouse rests, and comes back', async () => {
    const clock = makeClock();
    const video = liveVideo(clock);
    const column = h('div', { class: 'channel-root__right-column' }, h('div', {}, h('div', { class: 'stream-chat' })));
    const page = await openExperience({ clock, video, body: [twitchPlayer(video), column] });
    const { document } = page;
    dispatch(document.getElementById('ytbtw-chat-overlay-toggle'), new FakeEvent('click'));
    await clock.advance(500);
    const overlay = document.getElementById('ytbtw-chat-overlay');
    assert.ok(overlay, 'the overlay is open');
    const away = () => overlay.classList.contains('ytbtw-overlay-hidden');
    await clock.advance(20000);
    assert.equal(away(), false, 'it stays unless asked');

    dispatch(document.getElementById('ytbtw-player-settings'), new FakeEvent('click'));
    const box = document.querySelectorAll('input').find(input => input.name === 'autoHide');
    box.checked = true;
    dispatch(box, new FakeEvent('change'));
    await clock.advance(4000);
    assert.equal(away(), false);
    await clock.advance(1500);
    assert.equal(away(), true);
    dispatch(overlay.parentElement, new FakeEvent('mousemove'));
    assert.equal(away(), false, 'a move of the mouse brings it back');
    assert.equal(page.storage.store.data.settings.twChatOverlayAutoHide, true);

    box.checked = false;
    dispatch(box, new FakeEvent('change'));
    await clock.advance(20000);
    assert.equal(away(), false);
    assert.equal(page.storage.store.data.settings.twChatOverlayAutoHide, false);
});

/* ---- what the workspace must not do again and again, and must not miss ---------- */

// How often the page is searched while `run` goes on. A full pass is at least ten searches.
const searches = async (page, run) => {
    const { document } = page;
    let count = 0;
    const kept = ['querySelector', 'querySelectorAll'].map(name => [name, document[name]]);
    for (const [name, find] of kept) document[name] = selector => { count++; return find.call(document, selector); };
    await run();
    for (const [name, find] of kept) document[name] = find;
    return count;
};

test('transcript: YouTube is asked once for each visit of a video, and nothing is read out twice', async () => {
    const page = await tour({ a: { words: [] }, b: {} });       // a: the words never come
    await openPanel(page);
    await page.clock.advance(6000);
    assert.deepEqual([page.pressed, statusLine(page).dataset.mode], [['a'], 'empty']);
    const writes = statusLine(page).textWrites;
    for (let i = 0; i < 5; i++) {
        page.document.getElementById('secondary-inner').append(h('div', {}, 'another suggestion'));
        await page.clock.advance(500);
    }
    assert.equal(statusLine(page).textWrites, writes);
    openButton(page).click();
    openButton(page).click();
    await page.clock.advance(2000);
    assert.deepEqual(page.pressed, ['a'], 'closed and opened again');
    await page.click('b', 4000);
    await page.click('a', 4000);
    assert.deepEqual(page.pressed, ['a', 'a'], 'another visit');
});

test('transcript: a button and words that come late are not missed, wherever YouTube puts its panel', async () => {
    const page = await tour({ a: { words: ['words of a'] }, b: { words: ['words of b'] }, c: { words: [] } });
    await openPanel(page);
    await page.click('b', 1250);
    const section = page.document.querySelector('ytd-video-description-transcript-section-renderer'), description = section.parentElement;
    section.remove();
    await page.clock.advance(4000);
    assert.deepEqual(page.pressed, ['a']);
    description.append(section);
    await page.clock.advance(1500);
    assert.deepEqual([cues(page), page.pressed], [['words of b'], ['a', 'b']]);

    await page.click('c', 12000);
    assert.deepEqual([cues(page), page.pressed], [[], ['a', 'b', 'c']]);
    // In a narrow window the panel is not in the side column.
    page.document.querySelector('ytd-watch-flexy').append(h('div', { id: 'below' }, h('ytd-transcript-renderer', {}, segment('0:01', 'words of c'))));
    await page.clock.advance(500);
    assert.deepEqual(cues(page), ['words of c']);
});

test('transcript: closed while the description unfolds, or replaced by a newer copy, it presses nothing', async () => {
    for (const [stop, presses] of [
        [() => {}, 1],
        [page => openButton(page).click(), 0],
        [page => dispatch(page.document, new FakeEvent('ytb-youtube-workspace-takeover')), 0]
    ]) {
        const show = h('button', { 'aria-label': 'Show transcript' }, 'Show transcript'), expand = h('button', { id: 'expand' }, '...more');
        const description = h('div', { id: 'description' }, expand);
        expand.addEventListener('click', () => description.append(h('ytd-video-description-transcript-section-renderer', {}, show)));
        const page = await openWorkspace({ url: WATCH_A, body: [player(), description, h('div', { id: 'secondary-inner' })] });
        openButton(page).click();
        assert.equal(expand.clicks, 1);
        stop(page);
        await page.clock.advance(3000);
        assert.equal(show.clicks || 0, presses);
    }
});

test('a page that rests, plays or is hidden is not searched over and over', async () => {
    const minute = page => searches(page, () => page.clock.advance(60000));
    for (const [url, what] of [[WATCH_A, 'the player'], ['https://www.youtube.com/feed/subscriptions', 'the grid'], ['https://www.youtube.com/@alpha', 'the header']]) {
        const page = await openWorkspace({ url, body: [h('div')] });
        assert.ok(await minute(page) < 400, 'without ' + what + ' there is no place for our button');
        page.document.hidden = true;
        assert.equal(await minute(page), 0, 'nobody sees it');
    }
    const page = await tour({ a: { words: ['words of a'] } });
    await openPanel(page);
    const resting = await minute(page), time = page.document.querySelector('.ytp-time-current');
    const playing = await searches(page, async () => {
        for (let i = 0; i < 60; i++) { time.textContent = '0:' + String(i).padStart(2, '0'); await page.clock.advance(1000); }
    });
    assert.ok(playing < resting + 60, 'the player\'s clock: ' + playing + ' searches a minute, ' + resting + ' at rest');
});

test('chapters: where YouTube lists them, other times in the description are none', async () => {
    const { api } = await openWorkspace({ url: WATCH_A });
    const root = h('div', {}, h('div', { id: 'description' }, h('a', { href: '/watch?v=aaaaaaaaaaa&t=42s' }, '0:42'), ' is where I fall over'),
        chapterItem('0:00', 'Intro', 0), chapterItem('1:30', 'Packing the car', 90));
    assert.deepEqual([...api.parseChaptersFromDOM(root)].map(chapter => chapter.title), ['Intro', 'Packing the car']);
});

test('collections: a third edit while the first is still being saved builds on the second, and other tabs are heard again after it', async () => {
    const clock = makeClock();
    const storage = sharedStorage({ data: { settings: {}, ytCollections: [collection('News', 'a', 'b', 'c', 'd')] } });
    const page = await openManager(null, { clock, storage });
    storage.latency = () => new Promise(resolve => clock.setTimeout(resolve, 60));
    for (const [name, wait] of [['a', 150], ['b', 50], ['c', 2000]]) {      // the first save comes back at 180 ms
        page.byLabel('Remove ' + name + ' from News').click();
        await clock.advance(wait);
    }
    assert.equal(names(page.collections()), 'News[d]');
    assert.deepEqual(storage.store.ytbRecentActions.map(action => names(action.after.ytCollections)), ['News[d]', 'News[c,d]', 'News[b,c,d]'],
        'and each can be taken back alone');
    storage.latency = null;
    await fromOtherTab(page, [collection('News', 'd', 'other')]);
    page.byLabel('Remove d from News').click();
    await clock.advance(2000);
    assert.equal(names(page.collections()), 'News[other]');
});

test('collections: the toolbar moves on when the page comes after its address', async () => {
    const home = browse('home', card('a'));
    const pages = h('div', { id: 'page-manager' }, home);
    const page = await openWorkspace({ body: [pages] });
    await page.navigate('/feed/subscriptions');
    home.hidden = true;
    pages.appendChild(browse('subscriptions', card('a')));
    await page.clock.advance(1000);
    const toolbars = page.document.querySelectorAll('#ytb-yw-collection-toolbar');
    assert.deepEqual(toolbars.map(bar => bar.closest('ytd-browse').getAttribute('page-subtype')), ['subscriptions']);
});

test('collections: "+" adds the channel the card shows now, not the one it was made for', async () => {
    const page = await openWorkspace({ body: [browse('home', card('alpha'))], data: { settings: {}, ytCollections: [collection('News')] } });
    const link = page.document.querySelector('ytd-rich-item-renderer a');
    link.setAttribute('href', '/@bravo');       // YouTube fills the cell again
    link.textContent = 'bravo';
    page.document.querySelector('.ytb-yw-card-add').click();
    assert.match(page.document.querySelector('.ytb-yw-modal-title').textContent, /bravo/);
    page.document.querySelector('.ytb-yw-modal input[type="checkbox"]').click();
    page.document.querySelector('.ytb-yw-chooser-form').dispatchEvent({ type: 'submit' });
    await page.clock.advance(100);
    assert.equal(names(page.collections()), 'News[bravo]');
});

test('collections: each button of the manager does what it says', async () => {
    const page = await openManager([collection('One', 'a'), collection('Two', 'b'), collection('Three', 'c')]);
    const press = async label => {
        page.byLabel(label).click();
        await page.clock.advance(100);
        return names(page.collections());
    };
    assert.equal(await press('Move One down'), 'Two[b] One[a] Three[c]');
    assert.equal(await press('Move Three up'), 'Two[b] Three[c] One[a]');
    assert.equal(await press('Duplicate Three'), 'Two[b] Three[c] Three copy[c] One[a]');
    assert.equal(await press('Remove c from Three copy'), 'Two[b] Three[c] Three copy[] One[a]');
    assert.equal(await press('Delete Three'), 'Two[b] Three copy[] One[a]');
    assert.equal(new Set(page.collections().map(item => item.id)).size, 3);
});

/* ---- Twitch: what happens again, or in another tab ------------------------------------ */

test('recovery: a player stuck at the end of its data gets a push, and every failure is written down', async () => {
    const clock = makeClock();
    const stuck = liveVideo(clock);
    const page = await openExperience({ clock, video: stuck, body: [twitchPlayer(stuck)] });
    stuck.stopFeed();
    await until(page, /^Retrying/);
    assert.equal(stuck.seeks.length, 1);

    const video = liveVideo(clock);
    const other = await openExperience({ clock, video, body: [twitchPlayer(video)] });
    const status = () => other.storage.store.data.twitchDiagnostics.player.status;
    for (const time of ['first', 'second']) {
        video.error = { code: 2 };
        await until(other, /^Recovery stopped/, 200000);
        await clock.advance(1000);
        assert.equal(status(), 'failed', time);
        video.error = null;
        await clock.advance(10000);
        assert.equal(status(), 'recovered', time);
    }
    // A tab without a player has nothing to say about what this one wrote.
    const idle = await openExperience({ clock, data: other.storage.store.data });
    await clock.advance(60000);
    assert.deepEqual(idle.storage.writes, []);
});

test('Shift and an arrow key stay inside what a live stream has loaded', async () => {
    const clock = makeClock(), video = liveVideo(clock);
    const page = await openExperience({ clock, video, body: [twitchPlayer(video)], data: { settings: { twSeekStep: 60 } } });
    const loaded = video.buffered.start(0);
    page.document.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', shiftKey: true });
    assert.deepEqual(video.seeks, [loaded]);
});

test('sidebar groups: a name being typed outlives saves of other tabs, and "Add" empties the field', async () => {
    const page = await openExperience({ body: [sideList('alpha')] });
    const save = async change => {
        await page.storage.set({ data: Object.assign(structuredClone(page.storage.store.data), change) });
        await page.clock.advance(100);
    };
    page.byText('Manage').click();
    const field = () => page.document.querySelector('.ytbtw-manager-create input');
    const first = field();
    first.value = 'Frie';
    await save({ settings: { twUptime: false } });
    assert.equal(field(), first, 'nothing is drawn again for a save of something else');
    await save({ twitchSidebar: { favorites: [], groups: [{ id: 'team', name: 'Team', channels: [] }] } });
    assert.equal(field().value, 'Frie');
    field().value = 'Friends';
    page.document.querySelector('.ytbtw-manager-create').dispatchEvent({ type: 'submit' });
    await page.clock.advance(100);
    assert.equal(field().value, '');
    assert.deepEqual(page.storage.store.data.twitchSidebar.groups.map(group => group.name), ['Team', 'Friends']);
});
