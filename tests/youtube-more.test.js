/* eslint-env node */
'use strict';

// More of the YouTube page through the real start-up: the browser's own menu,
// single filters, the blackout, the community services, sound and storage.

const test = require('node:test');
const assert = require('node:assert/strict');
const { h, lockup, makeClock, makeVideo, openYouTube, sharedStorage, watchPlayer } = require('./youtube-page.js');
const { fakeAudio } = require('./fake-audio.js');

const hidden = el => el.classList.contains('ytb-removed');
const url = id => 'https://www.youtube.com/watch?v=' + id;
const A = 'AAAAAAAAAAA', B = 'BBBBBBBBBBB';
const handles = page => (page.stored().blockedChannels || []).map(c => c.handle || c.name);

async function rightClick(page, target, action) {
    page.fire(target, 'contextmenu');
    page.menu(action);
    await page.clock.advance(1000);
}

/* ---- the browser's own menu ------------------------------------------------- */

test('the browser menu blocks, hides and marks what was right-clicked', async () => {
    const make = (id, handle) => lockup(id, { rows: [[[handle, '/@' + handle]], ['1K views', '1 day ago']] });
    const [blockMe, hideMe, markMe] = [make('ordinary001', 'first'), make('ordinary002', 'second'), make('ordinary003', 'third')];
    const list = lockup('firstoflist', { list: 'PL1', rows: [[['GameChops', '/@GameChops'], ['Playlist', '/@GameChops']], [['View full playlist', '/playlist?list=PL1']]] });
    const watched = new Set();
    const page = await openYouTube({ body: [blockMe, hideMe, markMe, list], watched });

    await rightClick(page, blockMe.querySelector('a'), 'ytb-block-channel');
    assert.deepEqual(handles(page), ['first']);
    assert.equal(hidden(blockMe), true);

    await rightClick(page, hideMe.querySelector('a'), 'ytb-hide-video');
    assert.deepEqual(page.stored().hiddenVideoIds, ['ordinary002']);
    assert.equal(hidden(hideMe), true);

    await rightClick(page, markMe.querySelector('a'), 'ytb-mark-watched');
    assert.deepEqual([...watched], ['ordinary003']);
    assert.equal(hidden(markMe), true);

    await rightClick(page, list.querySelector('a'), 'ytb-mark-watched');
    assert.deepEqual([...watched], ['ordinary003'], 'a playlist is not its first video');
    assert.match(page.toast(), /playlist/);
});

test('the browser menu blocks the channel of a link, and of the page it is used on', async () => {
    const link = h('a', { href: '/@linked' }, 'Linked');
    const page = await openYouTube({ url: url(A), body: [h('p', {}, link)] });
    await rightClick(page, link, 'ytb-block-channel');
    assert.deepEqual(handles(page), ['linked']);

    const own = lockup('ownvideo001', { rows: [['742K', '17h ago']] });
    const header = h('yt-page-header-renderer', {}, h('yt-dynamic-text-view-model', {}, h('h1', {}, 'Somebody')),
        h('yt-content-metadata-view-model', {}, h('div', { class: 'ytContentMetadataViewModelMetadataRow' },
            h('span', { class: 'ytContentMetadataViewModelMetadataText' }, '@somebody'))));
    const channel = await openYouTube({
        url: 'https://www.youtube.com/@somebody/videos',
        body: [h('ytd-browse', { 'page-subtype': 'channels' }, header, h('ytd-rich-grid-renderer', {}, own))]
    });
    await rightClick(channel, own.querySelector('a'), 'ytb-block-channel');
    assert.deepEqual(handles(channel), ['somebody'], 'a tile that names nobody is this channel\'s');
});

/* ---- filters ------------------------------------------------------------------- */

test('a /pattern/ keyword matches every title, whatever flags it was pasted with', async () => {
    for (const keyword of ['/spoiler/g', '/spoiler/gi', '/SPOILER/', '/spoiler/y']) {
        const tiles = [1, 2, 3, 4].map(i => lockup('keyword000' + i, { title: 'Big spoiler inside', rows: [['Somebody']] }));
        await openYouTube({ body: tiles, data: { blockedKeywords: [keyword] } });
        assert.deepEqual(tiles.map(hidden), [true, true, true, true], keyword);
    }
});

test('an entry whose name is a number does not stop the page', async () => {
    const blocked = lockup('fromBlocked', { rows: [[['Blocked', '/@blocked']]] });
    const page = await openYouTube({
        body: [blocked], data: { blockedChannels: [{ name: 1984 }, { handle: 7 }, { name: 'Blocked', handle: 'blocked' }] }
    });
    assert.equal(hidden(blocked), true);
    assert.deepEqual(page.warnings, []);
});

test('the live and length limits work with every other filter off', async () => {
    const short = lockup('shortvideo1', { rows: [['Somebody'], ['1M', '1 day ago']] });
    short.querySelector('a').appendChild(h('badge-shape', { class: 'ytBadgeShapeHost ytBadgeShapeThumbnailDefault' }, h('div', { class: 'ytBadgeShapeText' }, '0:45')));
    await openYouTube({
        body: [short],
        data: { settings: { minVideoMinutes: 5, hideWatched: false, blockShorts: false, hideMixes: false, hidePlaylists: false, hideMembersOnly: false, hidePaidVideos: false } }
    });
    assert.equal(hidden(short), true);
});

test('a hidden reply is left alone by its own class change', async () => {
    const text = words => h('div', { id: 'content-text' }, words);
    const top = h('ytd-comment-view-model', {}, text('A thoughtful comment'));
    const reply = h('ytd-comment-view-model', {}, text('first!'));
    const thread = h('ytd-comment-thread-renderer', {}, top, h('div', { id: 'replies' }, reply));
    const page = await openYouTube({ url: url(A), body: [h('ytd-comments', {}, thread)], data: { ytCommentKeywords: ['first!'] } });
    assert.deepEqual([hidden(thread), hidden(reply)], [false, true]);
    // The browser reports that change. Showing and hiding it again would be two
    // more changes, reported again, without end: the tab hangs.
    let changes = 0;
    const { setAttribute } = reply;
    reply.setAttribute = function (name, value) { changes++; return setAttribute.call(this, name, value); };
    page.refreshMutatedComments([{ type: 'attributes', attributeName: 'class', target: reply }]);
    assert.equal(changes, 0);
    assert.equal(hidden(reply), true);
});

test('a playlist with a full progress bar on its first video stays, also when YouTube changes its tile', async () => {
    const list = lockup('firstoflist', { list: 'PL1', progress: 100, rows: [[['View full playlist', '/playlist?list=PL1']]] });
    const page = await openYouTube({ body: [list] });
    page.page().filterTiles([list]);
    assert.equal(hidden(list), false);
    assert.equal(page.watched.has('firstoflist'), false);
});

test('a tile whose channel line comes late is judged again', async () => {
    const late = lockup('namedlater1', { rows: [] });
    const page = await openYouTube({ body: [late], data: { blockedChannels: [{ name: 'Blocked' }] } });
    assert.equal(hidden(late), false);
    late.querySelector('yt-content-metadata-view-model').appendChild(h('div', { class: 'ytContentMetadataViewModelMetadataRow' },
        h('span', { class: 'ytContentMetadataViewModelMetadataText' }, 'Blocked')));
    page.runAll();
    assert.equal(hidden(late), true);
});

test('a menu that is not a video\'s gets no items of ours, whatever is in it', async () => {
    const tile = lockup('ordinary001', { rows: [[['Fine', '/@fine']]] });
    const headerButton = h('button', { 'aria-label': 'More actions' });
    const page = await openYouTube({ url: 'https://www.youtube.com/playlist?list=PL1', body: [tile, h('yt-page-header-renderer', {}, headerButton)] });
    page.fire(headerButton, 'pointerdown');
    const menu = h('yt-list-view-model', {}, h('yt-list-item-view-model', {}, 'Add to queue'), h('yt-list-item-view-model', {}, 'Save to playlist'));
    page.document.body.appendChild(h('ytd-popup-container', {}, h('tp-yt-iron-dropdown', {}, menu)));
    page.runAll();
    assert.equal(menu.querySelectorAll('.ytb-menu-item').length, 0);
});

test('an ad that YouTube puts into a cell goes at once, and the cell comes back with a video', async () => {
    const cell = h('ytd-rich-item-renderer', {}, h('div', {}));
    const page = await openYouTube({ body: [h('ytd-rich-grid-renderer', {}, cell)] });
    cell.replaceChildren(h('ytd-ad-slot-renderer'));
    page.legacy([{ type: 'childList', target: cell, addedNodes: [cell.firstChild] }]);
    assert.equal(hidden(cell), true);
    cell.replaceChildren(lockup('realvideo01', { rows: [[['Fine', '/@fine']]] }));
    page.runAll();
    assert.equal(hidden(cell), false);
});

test('an end-screen card comes back when its channel is unblocked', async () => {
    const still = h('a', { class: 'ytp-videowall-still', href: '/watch?v=fromblocked' },
        h('span', { class: 'ytp-videowall-still-info-author' }, 'Blocked • 1M views'));
    const page = await openYouTube({
        url: url(A), body: [h('div', { id: 'movie_player' }, still)], data: { blockedChannels: [{ name: 'Blocked' }] }
    });
    assert.equal(still.style.display, 'none');
    await page.change(data => { data.blockedChannels = []; });
    await page.clock.advance(100);
    assert.equal(still.style.display, '');
});

test('the history page does not hide a video for its full bar', async () => {
    const bar = lockup('withFullBar', { rows: [[['Fine', '/@fine']]], progress: 100 });
    const page = await openYouTube({ url: 'https://www.youtube.com/feed/history', body: [bar] });
    let hides = 0;
    const { setAttribute } = bar;
    bar.setAttribute = function (name, value) { if (/ytb-removed/.test(value)) hides++; return setAttribute.call(this, name, value); };
    page.runAll();
    assert.equal(hides, 0, 'not even until the end of the pass');
});

/* ---- the blackout ------------------------------------------------------------------- */

const ownerLine = (name, handle) => h('ytd-video-owner-renderer', {}, h('a', { href: '/@' + handle }),
    h('ytd-channel-name', {}, h('yt-formatted-string', { id: 'text' }, name)));
function watchPage(id, name, handle) {
    const video = makeVideo();
    const player = watchPlayer(video, { data: { video_id: id } });
    const flexy = h('ytd-watch-flexy', { 'video-id': id },
        h('div', { id: 'primary-inner' }, player, h('ytd-watch-metadata', {}, ownerLine(name, handle))));
    return { video, player, flexy };
}

test('unblocking from the panel removes the entry that blocks the page, also one that shares only the name', async () => {
    const { flexy } = watchPage('blockedvid1', 'News', 'news_one');
    const page = await openYouTube({
        url: url('blockedvid1'), body: [flexy],
        data: { blockedChannels: [{ name: 'News', handle: 'news_two' }, { name: 'News' }, { name: 'Else', handle: 'else' }] }
    });
    const unblock = async on => {
        on.fire(on.document.getElementById('ytb-blackout-panel').querySelectorAll('button').find(b => /unblock/i.test(b.textContent)), 'click', { detail: 1 });
        await on.clock.advance(100);
        return on.stored().blockedChannels.map(c => (c.name || '') + '/' + (c.handle || ''));
    };
    assert.deepEqual(await unblock(page), ['News/news_two', 'Else/else']);

    // A block made with a handle, on a page that shows the name only.
    const nameOnly = watchPage('blockedvid1', 'News One', 'x').flexy;
    nameOnly.querySelector('ytd-video-owner-renderer').replaceChildren(h('ytd-channel-name', {}, h('yt-formatted-string', { id: 'text' }, 'News One')));
    const other = await openYouTube({ url: url('blockedvid1'), body: [nameOnly], data: { blockedChannels: [{ handle: 'newsone' }, { handle: 'else' }] } });
    assert.deepEqual(await unblock(other), ['/else']);
});

test('the blackout of one page does not follow to the next one', async () => {
    // A blocked channel's trailer, then the miniplayer or another page's video.
    const trailer = makeVideo();
    const channelPage = h('ytd-browse', { 'page-subtype': 'channels' },
        h('yt-page-header-renderer', {}, h('yt-dynamic-text-view-model', {}, h('h1', {}, 'Blocked')),
            h('yt-content-metadata-view-model', {}, h('div', { class: 'ytContentMetadataViewModelMetadataRow' },
                h('span', { class: 'ytContentMetadataViewModelMetadataText' }, '@blocked')))),
        h('ytd-channel-video-player-renderer', {}, trailer));
    const { video, flexy } = watchPage('blockedvid1', 'Blocked', 'blocked');
    const page = await openYouTube({
        url: 'https://www.youtube.com/@blocked', body: [channelPage], data: { blockedChannels: [{ handle: 'blocked' }] }
    });
    assert.equal(trailer.paused, true);
    // On to that channel's video: the trailer's page is only hidden.
    channelPage.setAttribute('hidden', '');
    page.document.body.appendChild(flexy);
    await page.navigate(url('blockedvid1'));
    page.runAll();
    await page.clock.advance(100);
    assert.deepEqual([flexy, channelPage].map(el => el.classList.contains('ytb-blackout')), [true, false], 'one page is black, not both');
    assert.equal(video.paused, true);
    trailer.play();
    assert.equal(trailer.paused, false, 'only the video of this page is held');
});

test('a page that is blacked out too early gives way to the right one', async () => {
    const home = h('ytd-browse', { 'page-subtype': 'home' });
    const page = await openYouTube({ url: 'https://www.youtube.com/@blocked', body: [home], data: { blockedChannels: [{ handle: 'blocked' }] } });
    assert.equal(home.classList.contains('ytb-blackout'), true, 'nothing better to be found yet');
    home.setAttribute('hidden', '');
    const channel = h('ytd-browse', { 'page-subtype': 'channels' });
    page.document.body.appendChild(channel);
    page.runAll();
    assert.deepEqual([home, channel].map(el => el.classList.contains('ytb-blackout')), [false, true]);
});

/* ---- SponsorBlock, counts, community services ------------------------------------------ */

async function watch(options = {}) {
    const video = makeVideo(options.video);
    const player = watchPlayer(video, options.player);
    if (options.ad) player.classList.add('ad-showing');
    const audio = fakeAudio();
    const page = await openYouTube(Object.assign({ url: url(A), AudioContext: audio.AudioContext }, options, {
        body: [player, ...(options.body || [])], data: Object.assign({}, options.data, { settings: Object.assign({}, options.settings) })
    }));
    await page.clock.advance(1500);
    const at = seconds => { video.seeks.length = 0; video.playTo(seconds); return video.seeks.slice(); };
    return Object.assign(page, {
        video, player, audio, at,
        button: text => page.document.querySelectorAll('#ytb-sb-panel button').find(b => text.test(b.textContent)),
        async next(id) {
            await page.navigate(url(id), () => {
                Object.assign(player.api.data, { video_id: id });
                video.loadMedia('blob:' + id, { duration: 600 });
            });
            await page.clock.advance(1500);
        }
    });
}
const SEGMENTS = { [A]: [{ category: 'sponsor', start: 5, end: 25, uuid: 'a1' }], [B]: [] };
const service = async msg => msg.action === 'ytb-sb-segments' ? structuredClone(SEGMENTS[msg.videoId] || []) : { ok: true };

test('the skip notice stays for its seven seconds, with "Unskip"', async () => {
    const page = await watch({ settings: { sbEnabled: true }, sendMessage: service });
    page.at(6);
    const notice = page.document.getElementById('ytb-sb-notice');
    page.runAll();
    await page.clock.advance(3000);
    page.runAll();
    assert.equal(notice.classList.contains('ytb-show'), true);
});

test('a segment voted down is not skipped again', async () => {
    const page = await watch({ settings: { sbEnabled: true }, sendMessage: service });
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.button(/👎/).click();
    await page.clock.advance(100);
    assert.deepEqual(page.at(6), []);
});

test('a segment cannot end in an ad, and an A-B loop cannot start in one', async () => {
    const page = await watch({ settings: { sbEnabled: true, ytLoopButton: true }, sendMessage: service });
    page.at(100);
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.button(/starts now/).click();
    page.player.classList.add('ad-showing');
    page.at(7);
    page.button(/ends now/).click();
    assert.match(page.toast(), /Wait for the ad/);
    assert.ok(page.button(/ends now/), 'the segment is still open');

    const loop = page.document.querySelector('.ytb-loop-btn');
    loop.click();
    assert.equal(loop.getAttribute('aria-pressed'), 'false', 'no loop began in the ad');
});

test('"Test skip" belongs to the video it was made on', async () => {
    const page = await watch({ settings: { sbEnabled: true }, sendMessage: async msg => msg.action === 'ytb-sb-segments' ? [] : null });
    page.at(100);
    page.fire(page.document.querySelector('.ytb-sb-btn'), 'click');
    page.button(/starts now/).click();
    page.at(130);
    page.button(/ends now/).click();
    page.button(/Test skip/).click();
    await page.next(B);
    assert.deepEqual(page.at(101), []);
});

test('a service that fails is left alone for a minute, then asked again', async () => {
    for (const how of ['nothing', 'error']) {
        const clock = makeClock();
        const asked = {};
        let down = true;
        const cards = Array.from({ length: 12 }, (_, i) => lockup('cardVideo' + String(i).padStart(2, '0'), { title: 'Native title', rows: [['Somebody']] }));
        const video = makeVideo();
        await openYouTube({
            clock, url: url(A), body: [watchPlayer(video), ...cards], data: { settings: { sbEnabled: true, sbThumbnailBadges: true, deArrowTitles: true } },
            sendMessage: async msg => {
                asked[msg.action] = (asked[msg.action] || 0) + 1;
                if (down) { if (how === 'error') throw new Error('no answer'); return null; }
                return msg.action === 'ytb-de-branding' ? { title: 'Community title', thumbTime: null } : [{ category: 'sponsor', start: 1, end: 9, uuid: 'x' }];
            }
        });
        await clock.advance(2000);
        const first = Object.assign({}, asked);
        await clock.advance(40000);
        for (const action of ['ytb-sb-segments', 'ytb-de-branding']) {
            assert.ok(first[action] > 0, action);
            assert.ok(asked[action] - first[action] <= 6, how + ': ' + action + ' asked ' + (asked[action] - first[action]) + ' more times in the pause');
        }
        down = false;
        await clock.advance(120000);
        assert.ok(cards.every(card => /Community title/.test(card.textContent)), how + ': every title is there afterwards');
        assert.ok(cards.every(card => card.querySelector('.ytb-sb-badge')), how + ': and every badge');
        video.seeks.length = 0;
        video.playTo(2);
        assert.deepEqual(video.seeks, [9], how + ': and the segment of the video itself');
    }
});

test('YouTube\'s own words on the dislike button come back when the counts are switched off', async () => {
    const label = h('div', { class: 'yt-spec-button-shape-next__button-text-content' }, 'Dislike');
    const button = h('button', { 'aria-pressed': 'false', 'aria-label': 'Dislike this video' }, label);
    let known = true;
    const page = await watch({
        body: [h('ytd-watch-metadata', {}, h('dislike-button-view-model', {}, button))], settings: { rydEnabled: true },
        sendMessage: async msg => msg.action === 'ytb-ryd-votes' && known ? { likes: 5000, dislikes: 226 } : null
    });
    assert.equal(label.textContent, '226');
    known = false;
    await page.next(B);
    await page.clock.advance(5000);
    assert.equal(label.textContent, 'Dislike', 'the next video has no count: the last one\'s must not stay');
    known = true;
    await page.next(A);
    await page.clock.advance(5000);
    assert.equal(label.textContent, '226');
    await page.change(data => { data.settings.rydEnabled = false; });
    await page.clock.advance(1000);
    assert.equal(label.textContent, 'Dislike');
});

/* ---- sound -------------------------------------------------------------------------- */

test('the compressor button changes the sound, says so, and is remembered', async () => {
    const page = await watch({ settings: { ytCompressorButton: true, ytCinemaButton: true, ytLoopButton: true } });
    page.document.userActivation = { hasBeenActive: true };
    const button = page.document.querySelector('.ytb-comp-btn');
    page.fire(page.document.body, 'pointerdown');
    page.fire(button, 'click');
    page.audio.settle();
    await page.clock.advance(1000);
    assert.equal(page.audio.compressed(page.video), true);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(page.stored().settings.ytCompressorOn, true);
    page.fire(button, 'click');
    await page.clock.advance(1000);
    assert.equal(page.audio.compressed(page.video), false);
    assert.equal(page.stored().settings.ytCompressorOn, false);
    for (const name of ['.ytb-cinema-btn', '.ytb-loop-btn']) {
        const other = page.document.querySelector(name);
        assert.equal(other.getAttribute('aria-pressed'), 'false', name);
        page.fire(other, 'click');
        assert.equal(other.getAttribute('aria-pressed'), 'true', name);
    }
});

test('a compressor that cannot be used on this player stays switched on for the others', async () => {
    const page = await watch({ settings: { ytCompressorButton: true, ytCompressorOn: true }, video: { mozAudioCaptured: true } });
    const button = page.document.querySelector('.ytb-comp-btn');
    for (let press = 0; press < 2; press++) {
        assert.equal(button.getAttribute('aria-pressed'), 'false');
        page.fire(button, 'click');
        await page.clock.advance(1000);
        assert.match(page.toast(), /^Compressor is off here/);
        page.menu('ytb-hide-video');        // a save of its own
        await page.clock.advance(1000);
        assert.equal(page.stored().settings.ytCompressorOn, true);
    }
});

test('a saved boost does not wait for a long watched history', async () => {
    const page = await watch({ settings: { volumeBoost: 2 }, neverReady: true });
    assert.equal(page.audio.level(page.video), 2, 'and needs no event of the player either');
});

test('a player whose sound cannot be had: the overlay does not claim a boost', async () => {
    const page = await watch();
    page.video.sourceTaken = true;
    page.fire(page.video, 'wheel', { deltaX: 0, deltaY: -3, deltaMode: 1 });
    assert.match(page.document.getElementById('ytb-vol-overlay').textContent, /100%/);
    assert.equal(page.settings.volumeBoost, 1);
});

test('a profile with a boost leaves a muted player muted', async () => {
    const page = await watch({
        player: { muted: true, volume: 60 },
        data: {
            playbackProfiles: [{ id: 'loud', name: 'Loud', sites: ['youtube'], volumeBoost: 2 }],
            activePlaybackProfiles: { youtube: 'loud', twitch: 'default' }
        }
    });
    assert.deepEqual([page.player.api.muted, page.video.muted], [true, true]);
    assert.equal(page.settings.volumeBoost, 2);
});

test('toasts and the skip notice are read out', async () => {
    const page = await watch({ settings: { sbEnabled: true }, sendMessage: service });
    page.at(6);
    assert.equal(page.document.getElementById('ytb-sb-notice').getAttribute('role') ||
        page.document.getElementById('ytb-sb-notice').querySelector('[role="status"]') && 'status', 'status');
    page.menu('ytb-hide-video');
    const toast = page.document.getElementById('ytb-toast');
    assert.ok(toast.getAttribute('role') === 'status' || toast.querySelector('[role="status"]'));
});

/* ---- storage ------------------------------------------------------------------------- */

test('what another tab saves while this one starts is not put back', async () => {
    const storage = sharedStorage({ data: { blockedChannels: [{ handle: 'old' }] } });
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const get = storage.get;
    storage.get = async keys => { const answer = await get.call(storage, keys); await slow; return answer; };
    const tiles = [lockup('fromoldone1', { rows: [[['Old', '/@old']]] }), lockup('fromnewone1', { rows: [[['New', '/@new']]] })];
    const page = await openYouTube({ storage, body: tiles });
    await storage.set({ data: { blockedChannels: [{ handle: 'new' }] } });
    release();
    await page.clock.advance(1000);
    page.runAll();
    assert.deepEqual(tiles.map(hidden), [false, true]);
});

test('a change from another tab counts as loaded after a failed start', async () => {
    const storage = sharedStorage({ data: { blockedChannels: [{ handle: 'blocked' }] } });
    storage.failing = 99;
    const tile = lockup('fromBlocked', { rows: [[['Blocked', '/@blocked']]] });
    const other = lockup('ordinary002', { rows: [[['Fine', '/@fine']]] });
    const page = await openYouTube({ storage, body: [tile, other] });
    await page.clock.advance(200);
    await storage.set({ data: { blockedChannels: [{ handle: 'blocked' }], hiddenVideoIds: ['x'] } });
    await page.clock.advance(20000);
    storage.failing = 0;
    assert.equal(hidden(tile), true, 'the late failure does not empty it');
    page.fire(other.querySelector('a'), 'contextmenu', { ctrlKey: true });
    await page.clock.advance(1000);
    assert.deepEqual(page.stored().hiddenVideoIds, ['x', 'ordinary002']);
    assert.equal(page.stored().blockedChannels.length, 1);
});

test('a retired copy saves nothing any more', async () => {
    const page = await watch({ settings: { volumeBoost: 1 } });
    page.fire(page.document.body, 'pointerdown');
    for (let i = 0; i < 3; i++) page.fire(page.video, 'wheel', { deltaX: 0, deltaY: -3, deltaMode: 1 });
    page.emit('ytb-instance-takeover', 'another copy');
    const before = page.storage.writes.length;
    await page.clock.advance(3000);
    assert.equal(page.storage.writes.length, before, 'the new copy has its own settings by now');
});

test('Ctrl+right-click is the browser\'s own with the add-on off', async () => {
    const tile = lockup('ordinary001');
    const page = await openYouTube({ body: [tile], data: { settings: { enabled: false } } });
    const event = page.fire(tile.querySelector('a'), 'contextmenu', { ctrlKey: true });
    await page.clock.advance(1000);
    assert.equal(event.defaultPrevented, false, 'the menu opens');
    assert.deepEqual(page.stored().hiddenVideoIds || [], []);
    assert.equal(page.toast(), '');
});

test('a video taken off the watched list counts again when it is replayed, not at once', async () => {
    const page = await watch({ settings: { hideWatched: true, watchedThreshold: 80 } });
    page.at(550);
    assert.equal(page.watched.has(A), true);
    page.watched.delete(A);         // "Undo"
    page.at(551);
    assert.equal(page.watched.has(A), false, 'playing on does not undo the undo');
    page.at(5);
    assert.equal(page.watched.has(A), false);
    page.at(550);
    assert.equal(page.watched.has(A), true, 'the replay counts');
});

// Firefox ends the old copy at an update without a word: its page parts stay, and nothing in them works.
test('after an update in an open tab nothing the dead copy had open stays', async () => {
    const settings = { ytCinemaButton: true, sbEnabled: true };
    const old = await watch({ settings, sendMessage: async () => ({ ok: true, segments: [] }) });
    const doc = old.document;
    old.fire(doc.querySelector('.ytb-cinema-btn'), 'click');
    old.fire(doc.querySelector('.ytb-sb-btn'), 'click');
    old.fire(old.video, 'wheel', { deltaX: 0, deltaY: -3, deltaMode: 1 });
    const left = ['ytb-dim', 'ytb-sb-panel', 'ytb-vol-overlay'].map(id => doc.getElementById(id));
    assert.ok(left.every(Boolean));

    doc.dispatchEvent = () => true;         // the takeover reaches nobody
    const fresh = await openYouTube({ document: doc, url: url(A), data: { settings } });
    await fresh.clock.advance(1500);
    assert.deepEqual(left.filter(el => doc.body.contains(el)).map(el => el.id), []);
    const button = doc.querySelector('.ytb-cinema-btn');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    fresh.fire(button, 'click');
    fresh.fire(doc.getElementById('ytb-dim'), 'click');
    assert.equal(doc.getElementById('ytb-dim'), null, 'a click on the dark ends it again');
});
