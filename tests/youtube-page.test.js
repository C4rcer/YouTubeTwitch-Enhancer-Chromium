/* eslint-env node */
'use strict';

// YouTube filtering, blocking and the blackout, through the real start-up.
// Tile and header markup as read on youtube.com on 2026-12-23.

const test = require('node:test');
const assert = require('node:assert/strict');
const { h, lockup, makeClock, makeVideo, openYouTube, sharedStorage, tileData, watchPlayer, withData } = require('./youtube-page.js');

const hidden = el => el.classList.contains('ytb-removed');
const rightClickHide = (page, tile) => page.fire(tile.querySelector('a'), 'contextmenu', { ctrlKey: true });
const names = page => page.stored().blockedChannels.map(c => c.name || '@' + c.handle);

// An open three-dot menu. Items are YouTube's; ours are added to them.
function openMenu(page, ...items) {
    const menu = h('yt-list-view-model', {}, ...items.map(text => h('yt-list-item-view-model', {}, text)));
    page.document.body.appendChild(h('ytd-popup-container', {}, h('tp-yt-iron-dropdown', {}, menu)));
    return menu;
}
const ownItems = menu => menu.querySelectorAll('.ytb-menu-item').map(el => el.textContent.trim());

// A channel page: header, then its tiles. The texts of the header run
// together in textContent ("@name17M8K"), the words are in a label.
function channelPage(handle, name, tiles, { counts = ['17M', '8K'], label = '17 million subscribers, 8K videos', ...attrs } = {}) {
    const text = 'ytContentMetadataViewModelMetadataText';
    return h('ytd-browse', Object.assign({ 'page-subtype': 'channels' }, attrs),
        h('yt-page-header-renderer', {},
            h('yt-dynamic-text-view-model', {}, h('h1', {}, name)),
            h('yt-content-metadata-view-model', {},
                h('div', { class: 'ytContentMetadataViewModelMetadataRow' },
                    h('span', { class: text }, '@' + handle), h('span', { class: 'ytContentMetadataViewModelDelimiter' }),
                    h('span', { class: text, 'aria-label': label }, counts[0], h('span', { role: 'img' }), counts[1])))),
        h('ytd-rich-grid-renderer', {}, ...tiles));
}

test('a page that could not read the storage does not write empty lists over it', async () => {
    const storage = sharedStorage({
        data: {
            hiddenVideoIds: ['hiddenBefore'],
            blockedChannels: [{ name: 'Blocked', handle: 'blocked', channelId: '' }],
            blockedKeywords: ['spoiler'],
            settings: { hideWatched: false }
        }
    });
    storage.failing = 9;        // longer than the tries at the start
    const tile = lockup('newlyHidden', { rows: [[['Fine', '/@fine']]] });
    const blocked = lockup('fromBlocked', { rows: [[['Blocked', '/@blocked']]] });
    const page = await openYouTube({ storage, body: [tile, blocked] });
    await page.clock.advance(2000);
    storage.failing = 0;

    rightClickHide(page, tile);
    await page.clock.advance(1000);

    const saved = page.stored();
    assert.deepEqual(saved.hiddenVideoIds.sort(), ['hiddenBefore', 'newlyHidden']);
    assert.equal(saved.blockedChannels.length, 1, 'the block list survives');
    assert.deepEqual(saved.blockedKeywords, ['spoiler']);
    assert.equal(saved.settings.hideWatched, false);
    assert.ok(hidden(blocked), 'and it works in this tab from then on');
});

test('one failed read at the start is tried again', async () => {
    const storage = sharedStorage({ data: { blockedChannels: [{ handle: 'blocked' }] } });
    storage.failing = 1;
    const tile = lockup('fromBlocked', { rows: [[['Blocked', '/@blocked']]] });
    const page = await openYouTube({ storage, body: [tile] });
    await page.clock.advance(1000);
    assert.ok(hidden(tile));
});

test('a save that fails is told, and an updated add-on says what to do', async () => {
    for (const [orphaned, message] of [[false, /^Could not save that change/], [true, /^The add-on was updated\. Reload this page/]]) {
        const storage = sharedStorage({ data: { settings: {} } });
        const tile = lockup('newlyHidden', { rows: [[['Fine', '/@fine']]] });
        const page = await openYouTube({ storage, orphaned, body: [tile] });
        storage.refusing = 1;
        rightClickHide(page, tile);
        await page.clock.advance(100);
        assert.match(page.toast(), message);
        assert.equal(page.stored().hiddenVideoIds, undefined);
    }
});

test('a private window filters like any other but records nothing by itself', async () => {
    for (const incognito of [false, true]) {
        const seen = lockup('seenvideo01', { rows: [['742K', '17h ago']], progress: 100 });
        const fresh = lockup('freshvideo1', { rows: [['1K', '1h ago']] });
        const page = await openYouTube({
            incognito, url: 'https://www.youtube.com/@LinusTechTips/videos', watched: new Set(['ownvideo001']),
            data: { settings: { watchedChannel: true } },
            body: [channelPage('LinusTechTips', 'Linus Tech Tips', [seen, fresh, lockup('ownvideo001', { rows: [['1K', '1d ago']] })])]
        });
        page.runAll();
        await page.clock.advance(20000);
        assert.ok(hidden(seen), 'its progress bar still hides it');
        assert.equal(page.watched.has('seenvideo01'), !incognito);
        assert.equal(page.credited.length > 0, !incognito, 'the channel visited');
        assert.deepEqual(page.totals, incognito ? [] : [8000]);
        assert.deepEqual(page.storage.writes, []);

        rightClickHide(page, fresh);
        await page.clock.advance(1000);
        assert.deepEqual(page.stored().hiddenVideoIds, ['freshvideo1'], 'what the user asks for is kept');
    }
});

test('the history page keeps watched videos, and its progress bars are remembered', async () => {
    const seen = lockup('seenBefore1', { rows: [[['Fine', '/@fine']]] });
    const bar = lockup('withFullBar', { rows: [[['Fine', '/@fine']]], progress: 100 });
    const page = await openYouTube({
        url: 'https://www.youtube.com/feed/history', body: [seen, bar], watched: new Set(['seenBefore1'])
    });
    assert.deepEqual([hidden(seen), hidden(bar)], [false, false]);
    assert.ok(page.watched.has('withFullBar'));

    page.setUrl('https://www.youtube.com/');
    page.runAll();
    assert.deepEqual([hidden(seen), hidden(bar)], [true, true], 'the home page still hides both');
});

test('a playlist or a Mix is not hidden for its first video', async () => {
    const byline = [[['GameChops', '/@GameChops'], ['Playlist', '/@GameChops']], [['View full playlist', '/playlist?list=PL1']]];
    const playlist = lockup('watchedvid1', { list: 'PL1', rows: byline, progress: 100 });
    const mix = lockup('watchedvid1', { list: 'RDwatchedvid1', rows: [['Artist A, Artist B, and more']] });
    const video = lockup('watchedvid1', { rows: [[['Fine', '/@fine']]] });
    const page = await openYouTube({ body: [playlist, mix, video], watched: new Set(['watchedvid1']) });
    assert.deepEqual([hidden(playlist), hidden(mix), hidden(video)], [false, false, true]);

    page.fire(playlist.querySelector('button'), 'pointerdown');
    const menu = openMenu(page, 'Save to playlist', 'Share');
    page.runAll();
    assert.deepEqual(ownItems(menu), ['Hide video', 'Block channel'], 'a list cannot be marked as watched');
});

test('blocking from a tile on the channel\'s own page blocks that channel, in any language', async () => {
    for (const rows of [
        [['742K', '17h ago']], [['15h ago'], []], [['74만', '18시간 전']], [['15 h fa']], [['för 15 tim sedan']],
        [['742 521', 'vor 15 Std.']], [['قبل يوم واحد']], [['7.4 लाख', '17 घंटे पहले']]
    ]) {
        const tile = lockup('ownvideo001', { rows });
        const page = await openYouTube({
            url: 'https://www.youtube.com/@LinusTechTips/videos', body: [channelPage('LinusTechTips', 'Linus Tech Tips', [tile])]
        });
        page.fire(tile.querySelector('button'), 'pointerdown');
        const menu = openMenu(page, 'Add to queue');
        page.runAll();
        page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 1 });
        await page.clock.advance(100);
        const [entry] = page.stored().blockedChannels;
        assert.equal(entry.handle, 'LinusTechTips', JSON.stringify(rows));
        assert.equal(entry.name, 'Linus Tech Tips', JSON.stringify(rows));
    }
});

test('a playlist on its channel\'s page does not lend its label to the block list', async () => {
    const list = lockup('firstvideo1', { list: 'PL1', rows: [[['Playlist', '/@LinusTechTips']], [['View full playlist', '/playlist?list=PL1']]] });
    const other = lockup('firstvideo2', { list: 'PL2', rows: [[['Playlist', '/@somebody']], [['View full playlist', '/playlist?list=PL2']]] });
    const page = await openYouTube({ url: 'https://www.youtube.com/@LinusTechTips/playlists', body: [list, other] });
    page.fire(list.querySelector('button'), 'pointerdown');
    const menu = openMenu(page, 'Save to playlist');
    page.runAll();
    page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 1 });
    await page.clock.advance(100);
    const [entry] = page.stored().blockedChannels;
    assert.deepEqual([entry.handle, entry.name], ['LinusTechTips', '']);
    assert.deepEqual([hidden(list), hidden(other)], [true, false]);
});

test('another channel\'s video on a channel page still counts as that channel\'s', async () => {
    const linked = lockup('foreignvid1', { rows: [[['Techquickie', '/@techquickie']], ['288K', '2w ago']] });
    const plain = lockup('foreignvid2', { rows: [['Peter Rabbit'], ['755K', '1mo ago']] });
    const own = lockup('ownvideo001', { rows: [['742K', '17h ago']] });
    await openYouTube({
        url: 'https://www.youtube.com/@LinusTechTips', body: [channelPage('LinusTechTips', 'Linus Tech Tips', [linked, plain, own])],
        data: { blockedChannels: [{ handle: 'techquickie' }, { name: 'Peter Rabbit' }] }
    });
    assert.deepEqual([hidden(linked), hidden(plain), hidden(own)], [true, true, false]);
});

test('names that hold a word from a view count stay names', async () => {
    const tiles = ['Premier League', 'Bird watching', 'Ago Fitness', 'Views From Above'].map((name, i) =>
        lockup('namedvideo' + i, { rows: [[name], ['755K views', '1 month ago']] }));
    await openYouTube({
        body: tiles, data: { blockedChannels: ['Premier League', 'Bird watching', 'Ago Fitness', 'Views From Above'].map(name => ({ name })) }
    });
    assert.deepEqual(tiles.map(hidden), [true, true, true, true]);
});

test('the list of the old userscript is taken over once', async () => {
    const localStorage = { ytShortsBlocker_manuallyHiddenIds: JSON.stringify(['oldHidden01', 'oldHidden02']) };
    const storage = sharedStorage({ data: { hiddenVideoIds: [] } });
    const first = await openYouTube({ storage, localStorage });
    await first.clock.advance(500);
    assert.deepEqual(storage.store.data.hiddenVideoIds, ['oldHidden01', 'oldHidden02']);

    await first.change(data => { data.hiddenVideoIds = ['oldHidden02']; });     // shown again in the settings
    const second = await openYouTube({ storage, localStorage });
    await second.clock.advance(500);
    assert.deepEqual(storage.store.data.hiddenVideoIds, ['oldHidden02'], 'and it stays that way');
});

test('a menu that belongs to no video gets no items of ours', async () => {
    const tile = lockup('ordinary001', { rows: [[['Fine', '/@fine']]] });
    const account = h('button', { id: 'avatar-btn' });
    const page = await openYouTube({ body: [tile, account] });

    page.fire(tile.querySelector('button'), 'pointerdown');
    page.fire(account, 'pointerdown');
    const menu = openMenu(page, 'Switch account', 'Sign out');
    page.runAll();
    assert.deepEqual(ownItems(menu), []);
});

test('a menu opened with the keyboard belongs to the video its button is in', async () => {
    const first = lockup('ordinary001', { rows: [[['First', '/@first']]] });
    const second = lockup('ordinary002', { rows: [[['Second', '/@second']]] });
    const page = await openYouTube({ body: [first, second] });

    page.fire(first.querySelector('button'), 'pointerdown');
    page.fire(second.querySelector('button'), 'click', { detail: 0 });
    const menu = openMenu(page, 'Add to queue');
    page.runAll();
    assert.deepEqual(ownItems(menu), ['Mark as watched', 'Hide video', 'Block channel']);
    page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 0 });
    await page.clock.advance(100);
    assert.deepEqual(names(page), ['Second']);
});

test('two channels with one name are two channels', async () => {
    const blocked = lockup('fromTheOne1', { rows: [[['News', '/@news_one']]] });
    const other = lockup('fromTheTwo1', { rows: [[['News', '/@news_two']]] });
    const nameOnly = lockup('nameonly001', { rows: [['News'], ['1K views', '1 day ago']] });
    const page = await openYouTube({
        body: [blocked, other, nameOnly], data: { blockedChannels: [{ name: 'News', handle: 'news_one' }] }
    });
    assert.deepEqual([hidden(blocked), hidden(other), hidden(nameOnly)], [true, false, true],
        'the name decides only on a tile that shows nothing else');

    rightClickHide(page, other);        // any save must not merge them either
    await page.clock.advance(100);
    assert.equal(page.stored().blockedChannels[0].handle, 'news_one');
});

test('handles with letters of any script', async () => {
    const encoded = '/@%ED%83%80%EC%9E%84%EB%A8%B8%EC%8B%A0-q9m';
    const tile = lockup('koreanvid01', { rows: [[['타임머신', encoded]]] });
    const sameStart = lockup('koreanvid02', { rows: [[['타임캡슐', '/@%ED%83%80%EC%9E%84%EC%BA%A1%EC%8A%90']]] });
    await openYouTube({ body: [tile, sameStart], data: { blockedChannels: [{ handle: '타임머신-q9m' }] } });
    assert.deepEqual([hidden(tile), hidden(sameStart)], [true, false]);

    const page = await openYouTube({
        url: 'https://www.youtube.com' + encoded, body: [channelPage('타임머신-q9m', '타임머신', [tile])],
        data: { blockedChannels: [{ handle: '타임머신-q9m' }] }
    });
    assert.ok(page.document.getElementById('ytb-blackout-panel'), 'its own page is recognised too');
});

test('a block made with a handle learns the name, and then works where only the name is shown', async () => {
    const withLink = lockup('withalink01', { rows: [[['Cooking With Dog', '/@cwd_official']]] });
    const sidebar = lockup('sidebarvid1', { rows: [['Cooking With Dog'], ['1K views', '1 day ago']] });
    const page = await openYouTube({ body: [withLink, sidebar], data: { blockedChannels: [{ handle: 'cwd_official' }] } });
    assert.ok(hidden(withLink));
    await page.clock.advance(20000);
    assert.equal(page.stored().blockedChannels[0].name, 'Cooking With Dog');
    assert.ok(hidden(sidebar));
});

test('names learned for several blocked channels in one pass are saved in one write', async () => {
    // The tile teaches one name in the first pass; the channel header, there a pass later, the other.
    const page = await openYouTube({
        url: 'https://www.youtube.com/@first/videos',
        body: [lockup('secondvide2', { rows: [[['Second One', '/@second']]] })],
        data: { blockedChannels: [{ handle: 'first' }, { handle: 'second' }] }
    });
    page.runAll();
    page.storage.writes.length = 0;
    page.document.body.appendChild(channelPage('first', 'First One', []));
    page.runAll();
    await page.clock.advance(1000);
    assert.deepEqual(page.stored().blockedChannels.map(c => c.name), ['First One', 'Second One']);
    assert.equal(page.storage.writes.length, 1);
});

test('a keyword longer than the limit is left out on the page, as the settings page does', async () => {
    const page = await openYouTube({ data: { blockedKeywords: ['x'.repeat(2001), 'spoiler'] } });
    assert.deepEqual([...page.state.blockedKeywords], ["spoiler"]);
});

test('a channel blocked by its name keeps that block when another one of the same name comes by', async () => {
    const by = (id, handle) => lockup(id, { rows: [[['Alex', '/@' + handle]]] });
    const page = await openYouTube({
        body: [by('otherAlex01', 'alex_two'), by('blockedAlex', 'alex_one')],
        data: { blockedChannels: [{ name: 'Alex' }, { handle: 'somebody' }] }     // the second one has no name to learn from
    });
    await page.clock.advance(20000);
    assert.deepEqual(page.document.querySelectorAll('yt-lockup-view-model').map(hidden), [true, true]);
    assert.equal(page.stored().blockedChannels[0].handle || '', '');
});

test('learning the name of a blocked channel shows nothing that other filters hide', async () => {
    const shelf = h('ytd-rich-section-renderer', {}, h('ytd-rich-shelf-renderer', { 'is-shorts': '' }));
    const ad = h('ytd-rich-item-renderer', {}, h('ytd-ad-slot-renderer'));
    const page = await openYouTube({
        body: [h('ytd-rich-grid-renderer', {}, h('div', { id: 'contents' }, shelf, ad,
            lockup('withalink01', { rows: [[['Loud Channel', '/@loud']]] })))],
        data: { blockedChannels: [{ handle: 'loud' }] }
    });
    for (let second = 0; second < 25; second++) {
        assert.deepEqual([hidden(shelf), hidden(ad)], [true, true], second + ' s');
        await page.clock.advance(1000);
    }
    assert.equal(page.stored().blockedChannels[0].name, 'Loud Channel');
});

test('a video hidden while the settings are still being read stays hidden', async () => {
    const clock = makeClock();
    const storage = sharedStorage({ data: { hiddenVideoIds: ['hiddenBefore'], settings: { hideMixes: true } } });
    storage.latency = () => new Promise(done => clock.setTimeout(done, 500));
    const page = await openYouTube({ body: [lockup('newlyHidden', { rows: [[['Fine', '/@fine']]] })], storage, clock });
    const tile = page.document.querySelector('yt-lockup-view-model');
    rightClickHide(page, tile);
    await page.clock.advance(5000);
    assert.ok(hidden(tile));
    assert.deepEqual([...page.stored().hiddenVideoIds].sort(), ['hiddenBefore', 'newlyHidden']);
    assert.equal(page.settings.hideMixes, true, 'and what was stored is there as well');
});

test('a grid cell that held an ad comes back with a video in it', async () => {
    const ad = h('ytd-ad-slot-renderer');
    const cell = h('ytd-rich-item-renderer', {}, ad);
    const page = await openYouTube({ body: [h('ytd-rich-grid-renderer', {}, cell)] });
    assert.ok(hidden(cell));

    ad.remove();
    cell.appendChild(lockup('realvideo01', { rows: [[['Fine', '/@fine']]] }));
    page.runAll();
    assert.equal(hidden(cell), false);

    cell.replaceChildren(h('ytd-ad-slot-renderer'));
    page.runAll();
    assert.ok(hidden(cell), 'and goes again with the next ad');

    // The same when "Hide ads" is the only filter there is.
    await page.change(data => { data.settings = { hidePromos: true, blockShorts: false, hideWatched: false }; });
    assert.ok(hidden(cell));
    cell.replaceChildren(lockup('realvideo01', { rows: [[['Fine', '/@fine']]] }));
    page.runAll();
    assert.equal(hidden(cell), false, 'no other filter is on');
});

test('crisis help and information panels stay, promos go', async () => {
    const promos = ['ytd-statement-banner-renderer', 'ytd-feed-nudge-renderer', 'ytd-ad-slot-renderer'].map(tag => h(tag));
    const panels = ['ytd-emergency-onebox-renderer', 'ytd-clarification-renderer'].map(tag => h(tag));
    const news = h('ytd-rich-section-renderer');
    const help = h('ytd-rich-section-renderer', {}, h('ytd-emergency-onebox-renderer'));
    const page = await openYouTube({
        body: [...promos, ...panels, h('ytd-rich-grid-renderer', {}, h('div', { id: 'contents' }, news, help))],
        data: { settings: { hidePromos: true, blockShorts: true, hideNewsShelves: true } }
    });
    assert.deepEqual(promos.map(hidden), [true, true, true]);
    assert.deepEqual(panels.map(hidden), [false, false]);
    assert.deepEqual([news, help].map(hidden), [true, false]);

    news.appendChild(h('ytd-clarification-renderer'));
    page.runAll();
    assert.equal(hidden(news), false, 'also when the panel comes later');
});

test('an end-screen card hidden for one video shows the next one', async () => {
    const still = h('a', { class: 'ytp-modern-videowall-still', href: '/watch?v=hiddenvid01' });
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', body: [h('div', { id: 'movie_player' }, still)],
        data: { hiddenVideoIds: ['hiddenvid01'], settings: { hideEndScreen: false } }
    });
    assert.equal(still.style.display, 'none');
    still.setAttribute('href', '/watch?v=othervideo1');
    page.runAll();
    assert.equal(still.style.display, '');

    still.setAttribute('href', '/watch?v=hiddenvid01');
    page.runAll();
    assert.equal(still.style.display, 'none');
    await page.change(data => { data.settings.enabled = false; });
    assert.equal(still.style.display, '', 'the master switch shows it again');
});

test('a comment element that YouTube fills with another comment is judged again', async () => {
    const text = h('div', { id: 'content-text' }, 'First!');
    const comment = h('ytd-comment-view-model', {}, text);
    const thread = h('ytd-comment-thread-renderer', {}, comment);
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', body: [h('ytd-comments', {}, thread)], data: { ytCommentKeywords: ['first!'] }
    });
    assert.equal(hidden(thread), true);
    const refill = words => {
        text.textContent = words;
        page.refreshMutatedComments([{ type: 'childList', target: text, addedNodes: [] }]);
        return hidden(thread);
    };
    assert.equal(refill('A thoughtful comment'), false);
    assert.equal(refill('first! again'), true);

    page.refreshMutatedComments([{ type: 'attributes', attributeName: 'class', target: thread }]);
    assert.equal(hidden(thread), true, 'its own class change is no new text');
});

test('a Shorts link keeps the moment and the comment it points at', async () => {
    const page = await openYouTube({ url: 'https://www.youtube.com/shorts/AAAAAAAAAAA?t=12&lc=Ugx_1&feature=share' });
    assert.equal(page.replaced[0], 'https://www.youtube.com/watch?v=AAAAAAAAAAA&t=12&lc=Ugx_1');
});

/* ---- blackout ------------------------------------------------------------------------ */

const owner = (name, handle) => h('ytd-video-owner-renderer', {}, h('a', { href: '/@' + handle }),
    h('ytd-channel-name', {}, h('yt-formatted-string', { id: 'text' }, name)));

function watchPage(id, name, handle) {
    const video = makeVideo();
    const player = watchPlayer(video, { data: { video_id: id } });
    const flexy = h('ytd-watch-flexy', { 'video-id': id },
        h('div', { id: 'primary-inner' }, player, h('ytd-watch-metadata', {}, owner(name, handle))));
    return { video, player, flexy };
}

test('a blocked channel\'s video is stopped, the next channel\'s video plays', async () => {
    const { video, flexy } = watchPage('blockedvid1', 'Blocked', 'blocked');
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=blockedvid1', body: [flexy], data: { blockedChannels: [{ handle: 'blocked' }] }
    });
    assert.ok(flexy.classList.contains('ytb-blackout'));
    assert.equal(video.paused, true);

    // The order seen live: address, media, yt-navigate-finish, and 0.3 s
    // later the page's own video id together with the owner line.
    await page.navigate('https://www.youtube.com/watch?v=goodvideo01', async () => {
        video.loadMedia('blob:good');
        await video.play();
        await page.clock.advance(400);
    });
    await page.clock.advance(300);
    flexy.setAttribute('video-id', 'goodvideo01');
    flexy.querySelector('ytd-video-owner-renderer').remove();
    flexy.querySelector('ytd-watch-metadata').appendChild(owner('Good', 'good'));
    page.runAll();
    await page.clock.advance(100);
    assert.equal(flexy.classList.contains('ytb-blackout'), false);
    assert.equal(video.paused, false, 'held for a moment, then it goes on');

    // Paused by the viewer: nobody starts it again.
    video.pause();
    await page.clock.advance(11000);
    assert.equal(video.paused, true);
});

test('a blocked channel\'s stream is stopped at every address YouTube shows it at', async () => {
    for (const address of ['/live/blockedvid1?si=abc', '/@blocked/live', '/channel/UCblocked/live']) {
        const { video, flexy } = watchPage('blockedvid1', 'Blocked', 'blocked');
        const page = await openYouTube({
            url: 'https://www.youtube.com' + address, body: [flexy], data: { blockedChannels: [{ handle: 'blocked' }] }
        });
        assert.ok(flexy.classList.contains('ytb-blackout'), address);
        assert.equal(video.paused, true, address);
        assert.equal(page.document.querySelectorAll('.ytb-shot-btn').length, 1, 'and the player has our buttons');
    }
});

test('a channel that is off the air shows its channel page at /live', async () => {
    const tile = lockup('ownVideo001', { rows: [[['1K views']]] });
    const before = h('ytd-watch-flexy', { 'video-id': 'watchedjust', hidden: '' });
    const browse = channelPage('blocked', 'Blocked', [tile]);
    await openYouTube({
        url: 'https://www.youtube.com/@blocked/live', body: [before, browse], data: { blockedChannels: [{ handle: 'blocked' }] }
    });
    assert.ok(browse.classList.contains('ytb-blackout'));
    assert.equal(before.classList.contains('ytb-blackout'), false);
});

test('the next blocked video does not black out the good one before it', async () => {
    const { video, flexy } = watchPage('blockedvid1', 'Blocked', 'blocked');
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=goodvideo01', body: [flexy], data: { blockedChannels: [{ handle: 'blocked' }] }
    });
    // The address is the good video's already, the page still the old one's.
    page.runAll();
    assert.equal(flexy.classList.contains('ytb-blackout'), false);
    assert.equal(video.paused, false);
});

test('the blackout takes the page on screen and its own video, nothing else', async () => {
    const mini = makeVideo();
    const trailer = makeVideo();
    const cached = channelPage('somebody', 'Somebody', [], { hidden: true });
    const shown = channelPage('blocked', 'Blocked', []);
    shown.appendChild(h('ytd-channel-video-player-renderer', {}, trailer));
    await openYouTube({
        url: 'https://www.youtube.com/@blocked', data: { blockedChannels: [{ handle: 'blocked' }] },
        body: [h('ytd-miniplayer', {}, h('div', { id: 'movie_player' }, mini)), cached, shown]
    });
    assert.deepEqual([shown, cached].map(el => el.classList.contains('ytb-blackout')), [true, false]);
    assert.equal(trailer.paused, true);
    assert.equal(mini.paused, false, 'the miniplayer has another channel\'s video');
});

test('unblocking from the panel removes the entry that blocks this page, and only that one', async () => {
    const { flexy } = watchPage('blockedvid1', 'News', 'news_one');
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=blockedvid1', body: [flexy],
        data: { blockedChannels: [{ name: 'News', handle: 'news_two' }, { name: '', handle: 'news_one' }, { name: 'Else', handle: 'else' }] }
    });
    const button = page.document.getElementById('ytb-blackout-panel').querySelectorAll('button')
        .find(b => /unblock/i.test(b.textContent));
    page.fire(button, 'click', { detail: 1 });
    await page.clock.advance(100);
    assert.deepEqual(page.stored().blockedChannels.map(c => c.handle), ['news_two', 'else']);
});

/* ---- the channel's header ------------------------------------------------------------- */

test('the header names its channel although its texts run together', async () => {
    const own = lockup('ownvideo001', { rows: [['742K', '17h ago']] });
    const page = await openYouTube({
        url: 'https://www.youtube.com/@LinusTechTips/videos', watched: new Set(['ownvideo001']),
        body: [channelPage('LinusTechTips', 'Linus Tech Tips', [own])]
    });
    assert.deepEqual(page.credited, ['LinusTechTips:ownvideo001'], 'a watched video counts for the channel');
    assert.equal(page.document.getElementById('ytb-channel-stats').textContent, 'Watched 0 / 8000');
    page.runAll();
    await page.clock.advance(20000);
    assert.deepEqual(page.totals, [8000], 'stored once, not with every pass');
});

test('the number of videos in the header, in languages with and without a word list', async () => {
    for (const [counts, label, total] of [
        [['17 Mio.', '8057'], '17 Millionen Abonnenten und 8057 Videos', 8057],
        [['493만', '35만'], '구독자 493만명 및 동영상 35만개', 350000],
        [['17 مليون', '8 آلاف'], '17 مليون مشترك و8 آلاف من الفيديوهات', null],
        [['17 m', '8 m'], '17 milions de subscriptors, 8 m de vídeos', null],
        [['8011', ''], '8011 subscribers', null]
    ]) {
        const page = await openYouTube({
            url: 'https://www.youtube.com/@somebody', body: [channelPage('somebody', 'Somebody', [], { counts, label })]
        });
        assert.deepEqual(page.totals, total == null ? [] : [total], label);
    }
});

test('an older header, one text without a label, has its count in every script', async () => {
    for (const handle of ['linus', 'Björn-Kanal', '타임머신-q9m']) {
        const text = h('yt-content-metadata-view-model', {}, h('span', {}, '@' + handle), ' • 17K subscribers • 813 videos');
        const page = await openYouTube({
            url: 'https://www.youtube.com/@' + encodeURIComponent(handle),
            body: [h('ytd-browse', { 'page-subtype': 'channels' }, h('yt-page-header-renderer', {}, h('h1', {}, 'Some Channel'), text))]
        });
        assert.match(page.document.getElementById('ytb-channel-stats').textContent, /0 \/ 813/, handle);
    }
});

test('a header that still shows the previous channel counts for nobody', async () => {
    const page = await openYouTube({
        url: 'https://www.youtube.com/@nextone', body: [channelPage('previous', 'Previous', [])]
    });
    assert.deepEqual(page.totals, []);
    assert.equal(page.document.getElementById('ytb-channel-stats'), null);
});

/* ---- collaborations, Mixes ---------------------------------------------------------------- */

test('a collaboration does not get the channel of the video the page was loaded with', async () => {
    const { flexy } = watchPage('blockedvid1', 'Blocked', 'blocked');
    const microdata = h('div', {}, h('meta', { itemprop: 'identifier', content: 'blockedvid1' }),
        h('span', { itemprop: 'author' }, h('link', { itemprop: 'url', href: 'http://www.youtube.com/@blocked' }),
            h('link', { itemprop: 'name', content: 'Blocked' })));
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=blockedvid1', body: [microdata, flexy], data: { blockedChannels: [{ handle: 'blocked' }] }
    });
    assert.ok(page.document.getElementById('ytb-blackout-panel'));

    await page.navigate('https://www.youtube.com/watch?v=collabvid01');
    flexy.setAttribute('video-id', 'collabvid01');
    // Two channels: no link, and the usual name element is empty.
    const line = flexy.querySelector('ytd-video-owner-renderer');
    line.replaceChildren(h('a', {}), h('yt-attributed-string', { id: 'attributed-channel-name' }, h('a', { role: 'button' }, 'One and Two')),
        h('ytd-channel-name', { hidden: '' }, h('yt-formatted-string', { id: 'text' })));
    page.runAll();
    await page.clock.advance(100);
    assert.equal(page.document.getElementById('ytb-blackout-panel'), null);

    page.fire(flexy.querySelector('ytd-watch-metadata'), 'pointerdown');
    const menu = openMenu(page, 'Save to playlist');
    page.runAll();
    page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 1 });
    await page.clock.advance(100);
    assert.deepEqual(page.stored().blockedChannels.map(c => c.handle), ['blocked'], 'nothing wrong gets blocked');
    assert.match(page.toast(), /Could not detect a channel/);
});

test('the artists of a Mix are not a channel', async () => {
    const mix = lockup('mixvideo001', { list: 'RDmixvideo001', rows: [['Artist A, Artist B, and more', 'Playlist']] });
    const page = await openYouTube({ body: [mix] });
    page.fire(mix.querySelector('button'), 'pointerdown');
    const menu = openMenu(page, 'Save to playlist');
    page.runAll();
    page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 1 });
    await page.clock.advance(100);
    assert.equal(page.stored().blockedChannels, undefined);
    assert.match(page.toast(), /Could not detect a channel/);
});

/* ---- YouTube's own data: collaborations, members, times --------------------------- */

const LTT = { name: 'Linus Tech Tips', handle: 'LinusTechTips', id: 'UCXuqSBlHAE6Xw-yeJA0Tunw' };
const KSI = { name: 'KSI', handle: 'KSI', id: 'UCGmnsW623G1r-Chmo5RB4Yw' };
const GUEST = { name: 'A Guest', handle: 'aguest', id: 'UCguestguestguestguestgu' };

// One collaboration as each part of YouTube shows it.
function collaboration(kind, people, id = 'collab00001') {
    const first = people[0], more = 'and ' + (people.length - 1) + ' more';
    // Without a mark of verification the name and "and 4 more" are one text.
    if (kind === 'lockup') return withData(lockup(id, { rows: [[first.name + ' ' + more], ['1M', '1 day ago']] }), kind, people);
    if (kind === 'cell') return withData(h('ytd-rich-item-renderer', {}, lockup(id, { rows: [[first.name, more], ['1M', '1 day ago']] })), kind, people);
    if (kind === 'search') {
        return withData(h('ytd-video-renderer', {}, h('a', { href: '/watch?v=' + id }), h('h3', { title: 'Together' }),
            h('div', { id: 'channel-info' }, h('a', { href: '/@' + first.handle }), h('ytd-channel-name', { hidden: '' }, h('yt-formatted-string', { id: 'text' })),
                h('yt-attributed-string', {}, first.name + ' ' + more))), kind, people);
    }
    return withData(h('ytm-video-with-context-renderer', {}, h('a', { href: '/watch?v=' + id }, h('h3', {}, 'Together')),
        h('a', { href: '/@' + first.handle }), h('ytm-badge-and-byline-renderer', {}, h('span', { class: 'ytmBadgeAndBylineRendererItemByline' }, first.name + ' ' + more))), kind, people);
}
const KINDS = ['lockup', 'cell', 'search', 'mobile'];

test('a collaboration of a blocked channel is hidden wherever it is offered, and nobody else\'s', async () => {
    for (const kind of KINDS) {
        for (const entry of [{ handle: 'LinusTechTips' }, { name: 'Linus Tech Tips' }, { channelId: LTT.id }]) {
            const own = collaboration(kind, [LTT, KSI, GUEST], 'byBlocked01'), other = collaboration(kind, [KSI, LTT, GUEST], 'withBlock01');
            const page = await openYouTube({ body: [own, other], data: { blockedChannels: [entry] } });
            assert.deepEqual([hidden(own), hidden(other)], [true, false], kind + ' ' + JSON.stringify(entry));
            await page.change(data => { data.settings = { hideCollabs: true }; });
            await page.clock.advance(100);
            assert.deepEqual([hidden(own), hidden(other)], [true, true], kind + ' with "Hide collaborations"');
            await page.change(data => { data.blockedChannels = [{ handle: 'somebodyelse' }]; });
            await page.clock.advance(100);
            assert.deepEqual([hidden(own), hidden(other)], [false, false], kind + ': both come back');
        }
    }
});

test('"Block channel" on a collaboration blocks the one whose video it is', async () => {
    for (const kind of KINDS) {
        const tile = collaboration(kind, [LTT, KSI, GUEST]);
        tile.appendChild(h('button', {}));
        const page = await openYouTube({ body: [tile] });
        page.fire(tile.querySelectorAll('button').at(-1), 'pointerdown');
        const menu = openMenu(page, 'Save to playlist');
        page.runAll();
        page.fire(menu.querySelectorAll('.ytb-menu-item').at(-1), 'click', { detail: 1 });
        await page.clock.advance(100);
        const { name, handle, channelId } = page.stored().blockedChannels[0];
        assert.deepEqual({ name, handle, id: channelId }, LTT, kind);
        assert.equal(hidden(tile), true, kind);
    }
});

test('what YouTube\'s data adds never replaces what the tile shows', async () => {
    const strange = [
        { rawProps: { data() { throw new Error('changed'); } } },
        { rawProps: { data: () => null } }, { rawProps: {} }, { data: 'text' }, { data: { metadata: { lockupMetadataViewModel: null } } },
        { data: { metadata: { lockupMetadataViewModel: { image: { avatarStackViewModel: { rendererContext: 7 } }, metadata: { contentMetadataViewModel: { metadataRows: 5 } } } } } },
        // About another channel: the element is about to be filled with the next video.
        { rawProps: { data: () => tileData('lockup', [KSI]) } },
        // An address where an ID belongs.
        { rawProps: { data: () => tileData('lockup', [{ name: 'X', handle: '<b>', id: 'javascript:1' }]) } }
    ];
    const tiles = strange.map((data, i) => Object.assign(
        lockup('strange000' + i, { rows: [[['Blocked', '/@blocked']], ['1M', '1 day ago']] }), data));
    const plain = lockup('plainname01', { rows: [['Blocked'], ['1M', '1 day ago']] });
    const page = await openYouTube({ body: [...tiles, plain], data: { blockedChannels: [{ name: 'Blocked', handle: 'blocked' }] } });
    assert.deepEqual(tiles.map(hidden), tiles.map(() => true));
    assert.equal(hidden(plain), true);
    assert.deepEqual(page.warnings, []);
});

test('in Chromium the page\'s own script answers for the data', async () => {
    const tile = collaboration('lockup', [LTT, KSI]);
    const { rawProps } = tile;
    delete tile.rawProps;
    delete tile.data;
    const page = await openYouTube({ body: [tile], data: { blockedChannels: [] } });
    page.document.addEventListener('ytb-tile-query', event => {
        if (event.target === tile) page.emit('ytb-tile-data', JSON.stringify(rawProps.data()));
    });
    await page.change(data => { data.blockedChannels = [{ name: 'Linus Tech Tips' }]; });
    await page.clock.advance(100);
    assert.equal(hidden(tile), true);
});

test('the player says whose video it is, before the page does', async () => {
    const { video, player, flexy } = watchPage('goodvideo01', 'Good', 'good');
    player.api.owner = GUEST;
    const page = await openYouTube({
        url: 'https://www.youtube.com/watch?v=goodvideo01', body: [flexy],
        data: { blockedChannels: [{ name: 'Linus Tech Tips', handle: 'linustechtips' }], settings: { hideCollabs: true } }
    });
    const black = () => flexy.classList.contains('ytb-blackout');
    // The player turns to the next video about 0.6 s after the click; the page
    // still shows the last one, and a collaboration never gets a link.
    const open = async (id, owner) => {
        player.api.data.video_id = id;
        player.api.owner = owner;
        video.loadMedia('blob:' + id);
        await video.play();
    };
    await page.navigate('https://www.youtube.com/watch?v=blockedvid1', () => open('blockedvid1', LTT));
    assert.equal(black(), true);
    assert.equal(video.paused, true);
    assert.match(page.document.getElementById('ytb-blackout-panel').textContent, /Linus Tech Tips/);
    flexy.setAttribute('video-id', 'blockedvid1');
    flexy.querySelector('ytd-video-owner-renderer').replaceChildren(h('yt-attributed-string', { id: 'attributed-channel-name' }, h('a', { role: 'button' }, 'Linus Tech Tips and KSI')));
    page.runAll();
    assert.equal(black(), true, 'and still once the page has caught up');

    // A blocked channel among the others: listed away, but not blacked out.
    await page.navigate('https://www.youtube.com/watch?v=goodvideo02', () => open('goodvideo02', KSI));
    await page.clock.advance(100);
    assert.equal(black(), false);
    assert.equal(video.paused, false);
});

test('on the mobile site the channel is known after the first tap too', async () => {
    const video = makeVideo();
    const player = watchPlayer(video, { data: { video_id: 'firstvideo1' } });
    player.api.owner = LTT;
    // Written for the first video and never changed; the channel bar has a picture and no link.
    const microdata = h('div', {}, h('meta', { itemprop: 'identifier', content: 'firstvideo1' }),
        h('span', { itemprop: 'author' }, h('link', { itemprop: 'url', href: 'http://www.youtube.com/@LinusTechTips' }), h('link', { itemprop: 'name', content: 'Linus Tech Tips' })));
    const watch = h('ytm-watch', {}, player, h('yt-compact-channel-bar-view-model', {}, h('yt-channel-bar-header-view-model', { role: 'button' })));
    const page = await openYouTube({
        url: 'https://m.youtube.com/watch?v=firstvideo1', body: [microdata, h('ytm-app', {}, watch)],
        data: { blockedChannels: [{ handle: 'ksi' }], sbWhitelist: [{ handle: 'aguest' }], settings: { ytSpeedPerChannel: true }, ytChannelSpeeds: { '@aguest': 1.5 } }
    });
    const tap = async (id, owner) => {
        page.setUrl('https://m.youtube.com/watch?v=' + id);
        Object.assign(player.api, { owner, data: { video_id: id, isLive: false } });
        video.loadMedia('blob:' + id);
        await video.play();
        await page.clock.advance(1000);
        return watch.classList.contains('ytb-blackout');
    };
    assert.equal(await tap('secondvideo', KSI), true);
    assert.equal(video.paused, true);
    assert.equal(await tap('thirdvideo1', GUEST), false);
    assert.equal(video.playbackRate, 1.5, 'the speed kept for that channel');
});

test('members-only videos are known in every language', async () => {
    const badge = text => h('badge-shape', { class: 'ytBadgeShapeHost ytBadgeShapeCommerce', 'aria-label': text }, text);
    const tile = (id, text, style, kind = 'lockup') => {
        const el = withData(lockup(id, { rows: [['Somebody'], ['1M', '1 day ago']] }), kind, [GUEST], style);
        el.appendChild(badge(text));
        return el;
    };
    const tiles = {
        english: tile('members0001', 'Members only', 'BADGE_MEMBERS_ONLY'),
        arabic: tile('members0002', '\u0627\u0644\u0623\u0639\u0636\u0627\u0621 \u0641\u0642\u0637'),
        finnish: tile('members0003', 'Vain j\u00e4senille', 'BADGE_MEMBERS_ONLY'),
        mobile: tile('members0004', 'Vain j\u00e4senille', 'BADGE_STYLE_TYPE_MEMBERS_ONLY', 'mobile'),
        toBuy: tile('forsale0001', 'Osta tai vuokraa', 'BADGE_COMMERCE')
    };
    const page = await openYouTube({ body: Object.values(tiles), data: { settings: { hideMembersOnly: true } } });
    const state = () => Object.fromEntries(Object.entries(tiles).map(([key, el]) => [key, hidden(el)]));
    assert.deepEqual(state(), { english: true, arabic: true, finnish: true, mobile: true, toBuy: false });
    await page.change(data => { data.settings.hideMembersOnly = false; });
    await page.clock.advance(100);
    assert.deepEqual(state(), { english: false, arabic: false, finnish: false, mobile: false, toBuy: false });
});

// The badges as YouTube draws them, in the words of a few languages.
const onThumbnail = (text, more = {}) => h('badge-shape', Object.assign({ class: 'ytBadgeShapeHost ytBadgeShapeThumbnailDefault ytBadgeShapeThumbnailBadge' }, more), h('div', { class: 'ytBadgeShapeText' }, text));
const TIMES = {
    live: () => h('badge-shape', { class: 'ytBadgeShapeHost ytBadgeShapeThumbnailLive' }, 'LIVE'),
    liveInSearch: () => h('badge-shape', { class: 'ytBadgeShapeHost ytBadgeShapeLive' }, '\u30e9\u30a4\u30d6'),
    upcoming: () => onThumbnail('Tulossa'),
    seconds45: () => onThumbnail('0:45', { 'aria-label': '45 seconds' }),
    exactly10: () => onThumbnail('10:00', { 'aria-label': '10 minutes' }),
    dots: () => onThumbnail('1.01.27', { 'aria-label': '1 time' }),
    hours: () => onThumbnail('11:01:27', { 'aria-label': '11 hours' }),
    lock: () => onThumbnail(''),
    none: null
};

test('live, upcoming, short and long videos leave the feeds when asked to, in every language', async () => {
    const make = () => Object.fromEntries(Object.entries(TIMES).map(([key, badge], i) => {
        const tile = lockup('timed00000' + i, { rows: [['Somebody'], ['1M', '1 day ago']] });
        if (badge) tile.querySelector('a').appendChild(badge());
        return [key, tile];
    }));
    const gone = async (settings, url) => {
        const tiles = make();
        await openYouTube({ url, body: Object.values(tiles), data: { settings: Object.assign({ hideWatched: false }, settings) } });
        return Object.keys(tiles).filter(key => hidden(tiles[key]));
    };
    assert.deepEqual(await gone({}), []);
    assert.deepEqual(await gone({ hideLive: true }), ['live', 'liveInSearch']);
    assert.deepEqual(await gone({ hideUpcoming: true }), ['upcoming']);
    assert.deepEqual(await gone({ minVideoMinutes: 1 }), ['seconds45']);
    assert.deepEqual(await gone({ minVideoMinutes: 10 }), ['seconds45'], 'ten minutes are not shorter than ten');
    assert.deepEqual(await gone({ maxVideoMinutes: 10 }), ['dots', 'hours'], 'nor longer');
    assert.deepEqual(await gone({ minVideoMinutes: 5, maxVideoMinutes: 90 }), ['seconds45', 'hours']);

    const all = { hideLive: true, hideUpcoming: true, minVideoMinutes: 5, maxVideoMinutes: 10 };
    const site = 'https://www.youtube.com';
    for (const path of ['/', '/feed/subscriptions', '/results?search_query=x', '/watch?v=AAAAAAAAAAA']) {
        assert.equal((await gone(all, site + path)).length, 6, path);
    }
    for (const path of ['/@somebody', '/@somebody/streams', '/channel/' + LTT.id, '/playlist?list=PL1', '/feed/history', '/feed/library']) {
        assert.deepEqual(await gone(all, site + path), [], path);
    }
});

test('a list or a Short is not judged by its first badge', async () => {
    const list = lockup('inalist0001', { list: 'RDinalist0001' }), short = h('ytd-video-renderer', {}, h('a', { href: '/shorts/ashort00001' }));
    [list, short].forEach(tile => tile.querySelector('a').appendChild(onThumbnail('Mix')));
    await openYouTube({ body: [list, short], data: { settings: { hideUpcoming: true, minVideoMinutes: 10, blockShorts: false } } });
    assert.deepEqual([list, short].map(hidden), [false, false]);
});

test('a tile that gets its badge late, or turns from live to recorded, is judged again', async () => {
    const tile = lockup('timedlater1', { rows: [['Somebody'], ['1M', '1 day ago']] });
    const page = await openYouTube({ body: [tile], data: { settings: { hideLive: true, minVideoMinutes: 5 } } });
    assert.equal(hidden(tile), false);
    const again = async badge => {
        tile.querySelector('a').replaceChildren(badge);
        page.page().filterTiles([tile]);
        await page.clock.advance(50);
        return hidden(tile);
    };
    assert.equal(await again(TIMES.live()), true);
    assert.equal(await again(TIMES.hours()), false);
    assert.equal(await again(TIMES.seconds45()), true);
});
