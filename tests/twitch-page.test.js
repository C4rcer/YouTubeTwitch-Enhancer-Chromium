/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { h, createDocument, flush, sharedStorage, loadTwitch, openTwitch } = require('./twitch-page.js');
const pageDom = require('./page-dom.js');       // a document with focus and real event paths

const has = (el, name) => el.classList.contains(name);
const text = t => h('span', { 'data-a-target': 'chat-message-text' }, t);
const line = (user, ...parts) => h('div', { class: 'chat-line__message' },
    h('span', { 'data-a-target': 'chat-message-username', 'data-a-user': user }, user), ...parts);
const chat = (...lines) => h('div', { class: 'chat-scrollable-area__message-container' }, ...lines);

function player(volume = 1) {
    const video = h('video', {});
    Object.assign(video, { volume, muted: false, playbackRate: 1, readyState: 0 });
    const range = h('input', { type: 'range', 'data-a-target': 'player-volume-slider' });
    range.value = String(volume);
    range.dispatchEvent = () => { video.volume = Number(range.value); return true; };
    const box = h('div', { 'data-a-target': 'video-player', 'data-a-player-type': 'channel' },
        h('div', { class: 'video-player__container' }, video, h('div', {}, h('div', {}, h('div', {}, range)))));
    return { video, box };
}

/* ---- drops and moments -------------------------------------------------- */

test('drops: an inventory reached by an in-page click is claimed, and never closed', async () => {
    const main = h('main', {});
    const tab = await openTwitch({ body: [main] });
    tab.goTo('/drops/inventory');
    const claim = h('button', {}, 'Claim Now');
    main.replaceChildren(claim);
    tab.advance(5000);
    assert.equal(claim.clicks, 1);
    tab.document.hidden = true;
    tab.advance(120000);
    assert.equal(tab.sent.filter(m => m.action === 'ytbtw-close-self').length, 0);
});

test('drops: a tab that was loaded on the inventory claims for a stream again later', async () => {
    const main = h('main', {});
    const tab = await openTwitch({
        body: [main], pathname: '/drops/inventory', stored: { data: { settings: { twAutoClaimMoments: false } } }
    });
    tab.goTo('/somechannel');
    const other = h('button', { 'data-test-selector': 'moment-claim-button' }, 'Claim');
    main.replaceChildren(h('button', { 'aria-label': 'Open Drop reward' }, 'Drop ready'), other);
    tab.advance(10000);
    assert.equal(tab.sent.filter(m => m.action === 'ytbtw-claim-drops').length, 1);
    assert.equal(other.clicks, 0, 'claim buttons outside the inventory are not drops');
});

test('drops: one click per drop, and "Claimed" only when its button is gone', async () => {
    const claim = h('button', {}, 'Claim Now');
    const tab = await openTwitch({ body: [h('main', {}, claim)], pathname: '/drops/inventory' });
    tab.advance(20000);
    assert.equal(claim.clicks, 1);
    assert.equal(tab.toast(), '');
    claim.remove();
    claim.isConnected = false;
    tab.advance(2500);
    assert.equal(tab.toast(), 'Claimed drop');
});

test('drops: a claim that never goes through is tried three times and reported once', async () => {
    const claim = h('button', {}, 'Claim Now');
    const tab = await openTwitch({ body: [h('main', {}, claim)], pathname: '/drops/inventory' });
    const said = [];
    for (let t = 0; t < 600000; t += 2500) {
        if (tab.toast()) { said.push(tab.toast()); tab.clearToast(); }
        tab.advance(2500);
    }
    assert.equal(claim.clicks, 3);
    assert.equal(said.length, 1);
    assert.match(said[0], /confirmed the drop claim/);
});

test('a Moment is claimed and reported once, a disabled one not at all', async () => {
    for (const [disabled, clicks] of [[false, 1], [true, 0]]) {
        const moment = h('button', { 'aria-label': 'Claim Moment' }, 'Claim');
        moment.disabled = disabled;
        const tab = await openTwitch({ body: [h('div', {}, moment)] });
        let said = 0;
        for (let t = 0; t < 30000; t += 500) {
            if (tab.toast()) { said++; tab.clearToast(); }
            tab.advance(500);
        }
        assert.equal(moment.clicks || 0, clicks);
        assert.equal(said, clicks);
    }
});

/* ---- the player ---------------------------------------------------------- */

test('one slow wheel notch is one step, also where a notch is a single line', () => {
    // Firefox answers in lines only to a page that reads the mode first.
    const wheel = (lines, target) => {
        let unit = '';
        return {
            target, ctrlKey: false, askedMode: false, preventDefault() {}, stopPropagation() {},
            get deltaY() { unit = unit || 'px'; return unit === 'px' ? lines * 16 : lines; },
            get deltaMode() { this.askedMode = true; unit = unit || 'line'; return unit === 'px' ? 0 : 1; }
        };
    };
    for (const [platform, lines, notches, want] of [
        ['MacIntel', -1, 3, 65], ['Win32', -6, 3, 65], ['Win32', -0.75, 8, 60],
        ['Win32', -1, 6, 60]        // a system set to one line a notch: three notches a step
    ]) {
        const { video, box } = player(0.5);
        const tab = loadTwitch({ body: [box], platform });
        tab.configure({});
        tab.ensureWheelListener();
        for (let i = 0; i < notches; i++) {
            tab.onPlayerWheel(wheel(lines, video));
            tab.advance(Number.isInteger(lines) ? 500 : 20);
        }
        assert.equal(Math.round(video.volume * 100), want, platform + ', ' + lines + ' lines');
        const menu = h('div', { role: 'menu' });
        box.appendChild(menu);
        const event = wheel(lines, menu);
        tab.onPlayerWheel(event);
        assert.equal(event.askedMode, false, 'an event left to the page keeps its unit');
    }
});

test('the uptime chip follows soon after its data, and a page without any is not asked for ever', () => {
    let reads = 0;
    let entries = {};
    const root = h('div', { id: 'root' });
    root.__reactContainer$x = {
        memoizedProps: { client: { cache: { extract: () => { reads++; return entries; } } } }
    };
    const tab = loadTwitch({
        pathname: '/chan',
        body: [root, h('div', {}, h('p', { 'data-a-target': 'animated-channel-viewers-count' }, '9'))]
    });
    tab.configure({});
    tab.ensureUptime();
    entries = {
        u: { __typename: 'User', login: 'chan', stream: { __ref: 's' } },
        s: { createdAt: new Date(tab.clock.now - 3600e3).toISOString() }
    };
    const pass = () => { tab.advance(2500); tab.ensureUptime(); };
    for (let i = 0; i < 4; i++) pass();
    assert.ok(tab.document.getElementById('ytbtw-uptime'));
    entries = {};
    reads = 0;
    tab.goTo('/never');
    for (let i = 0; i < 240; i++) pass();       // ten minutes
    assert.ok(reads >= 10 && reads <= 25, 'reads: ' + reads);
});

test('a stream that ends and starts again in an open tab shows its own running time', () => {
    const root = h('div', { id: 'root' });
    const stream = { createdAt: '' };
    root.__reactContainer$x = { memoizedProps: { client: { cache: { extract: () => ({
        u: { __typename: 'User', login: 'chan', stream: { __ref: 's' } }, s: stream
    }) } } } };
    const tab = loadTwitch({
        pathname: '/chan', slowMessages: true,
        body: [root, h('div', {}, h('p', { 'data-a-target': 'animated-channel-viewers-count' }, '9'))]
    });
    tab.configure({});
    const shown = () => {
        tab.ensureUptime();
        tab.advance(2500);
        tab.ensureUptime();
        return tab.document.getElementById('ytbtw-uptime').textContent;
    };
    stream.createdAt = new Date(tab.clock.now - 3 * 3600e3).toISOString();
    assert.match(shown(), /3h 0m$/);
    tab.advance(20 * 3600e3);
    stream.createdAt = new Date(tab.clock.now - 10 * 60e3).toISOString();
    assert.match(shown(), / 10m$/, 'the new stream, not the one of yesterday');
});

test('after an update the player bar and the emote button are rebuilt by the new copy', async () => {
    const doc = createDocument(player().box,
        h('div', {}, h('button', { 'data-a-target': 'emote-picker-button' }, 'e')));
    const stored = { data: { settings: { twEmotes: true } } };      // off by default in Chromium
    await openTwitch({ document: doc, stored });
    const ids = ['ytbtw-clipbar', 'ytbtw-picker-btn'];
    const old = ids.map(id => doc.getElementById(id));
    const fresh = await openTwitch({ document: doc, stored });
    const now = ids.map(id => doc.getElementById(id));
    ids.forEach((id, i) => {
        assert.notEqual(now[i], old[i], id);
        assert.equal(now[i].dataset.ytbtwOwner, fresh.INSTANCE_ID);
        assert.equal(doc.querySelectorAll('#' + id).length, 1);
    });
    fresh.advance(10000);
    ids.forEach((id, i) => assert.equal(doc.getElementById(id), now[i], 'and then left alone'));
});

test('on a clip page only the boost is there, also after it was moved, and it hears of changes', async () => {
    const asked = [];
    const { video, box } = player(1);
    Object.assign(video, { readyState: 4, paused: false });
    const tab = await openTwitch({
        host: 'clips.twitch.tv', pathname: '/SomeClip', body: [box], fetch: url => { asked.push(url); return Promise.reject(new Error('offline')); },
        stored: { data: { settings: { twVolumeBoost: 3, twEmotes: true } } }
    });
    tab.advance(3000);
    const own = () => [...tab.document.querySelectorAll('[id^="ytbtw-"]')].map(el => el.id).join();
    const before = own();
    await tab.persist();                    // the slider was moved
    tab.advance(6000);
    await flush();
    assert.equal(own(), before);
    assert.deepEqual(asked, []);
    assert.equal(tab.audio.level(video), 3);
    const { data } = tab.storage.read();
    data.settings.twEnabled = false;
    await tab.storage.set({ data });
    await flush();
    assert.equal(tab.audio.level(video), 1, 'switched off in the popup, heard at once');
});

test('a page that cannot read its settings does not take the next one out of anonymous chat', async () => {
    for (const [failing, stored, want] of [[0, true, '1'], [1, true, '1'], [9, true, '1'], [0, false, null]]) {
        const kept = new Map([['ytbtw-anon', '1']]);
        const localStorage = { getItem: key => kept.has(key) ? kept.get(key) : null, setItem: (key, value) => kept.set(key, String(value)), removeItem: key => kept.delete(key) };
        const storage = sharedStorage({ data: { settings: { twAnonChat: stored } } });
        storage.failing = failing;
        const tab = loadTwitch({ storage, localStorage });
        const started = tab.init();
        for (let i = 0; i < 4; i++) { await flush(); tab.advance(1000); }
        await started;
        assert.equal(localStorage.getItem('ytbtw-anon'), want, failing + ' failed reads, stored as ' + stored);
    }
});

test('anonymous chat follows the setting from the first page on, also when no Twitch page was open to note the change', async () => {
    const login = 'PASS oauth:secret NICK carol', anonymous = 'PASS SCHMOOPIIE NICK justinfan';
    for (const [noted, settings, failing, want] of [
        [null, { twAnonChat: true }, 0, anonymous], ['1', { twAnonChat: true }, 0, anonymous],
        ['1', { twAnonChat: false }, 0, login], [null, { twAnonChat: false }, 0, login],
        ['1', { twAnonChat: true, twEnabled: false }, 0, login], ['1', { twAnonChat: true }, 9, anonymous]
    ]) {
        const sent = [];
        class WebSocket { constructor(url) { this.url = url; } send(data) { if (!this) throw new TypeError('not a WebSocket'); sent.push(data); } }
        const localStorage = { getItem: key => key === 'ytbtw-anon' ? noted : null, setItem() {}, removeItem() {} };
        const storage = sharedStorage({ data: { settings } });
        storage.failing = failing;
        const tab = loadTwitch({ storage, localStorage, WebSocket });
        const started = tab.init();
        for (let i = 0; i < 4; i++) { await flush(); tab.advance(1000); }
        await started;
        const chat = new WebSocket('wss://irc-ws.chat.twitch.tv/');        // Twitch's own scripts have loaded
        chat.send('PASS oauth:secret');
        chat.send('NICK carol');
        assert.equal(sent.join(' ').replace(/\d+/, ''), want, JSON.stringify([noted, settings, failing]));
    }
});

test('a clip keeps its own sound, whatever boost is saved, and the slider says so', async () => {
    for (const settings of [{ twVolumeBoost: 3 }, { twCompressorOn: true }]) {
        const { video, box } = player(1);
        Object.assign(video, { readyState: 4, paused: false, currentSrc: 'https://d1ndex63qxojbr.cloudfront.net/nauth/8/clip.mp4', crossOrigin: null });
        const tab = await openTwitch({ pathname: '/somechannel/clip/SomeClip', body: [box], stored: { data: { settings } } });
        tab.advance(5000);
        tab.document.dispatchEvent({ type: 'pointerdown', target: video });
        tab.advance(2000);
        assert.equal(tab.audio.level(video), 1);
        assert.equal(tab.document.querySelector('.ytbtw-boost-label').textContent, 'off');
        assert.match(tab.document.getElementById('ytbtw-boost').title, /file from another site/);
        assert.deepEqual(tab.storage.read().data.settings, settings, 'kept for the streams');
    }
});

test('a clip page shows the slider of the boost it plays with', async () => {
    const { box } = player();
    const tab = await openTwitch({
        host: 'clips.twitch.tv', pathname: '/SomeClip', body: [box],
        stored: { data: { settings: { twVolumeBoost: 3 } } }
    });
    tab.advance(2000);
    assert.equal(tab.document.querySelector('.ytbtw-boost-label').textContent, '300%');
});

test('a speed key that was moved elsewhere is left alone on clip pages too', async () => {
    const bindings = enabled => ({ twitch: { enabled, keyboard: { speedUp: 'KeyU' } } });
    for (const later of [false, true]) {
        const { video, box } = player();
        const tab = await openTwitch({
            host: 'clips.twitch.tv', pathname: '/SomeClip', body: [box],
            stored: { data: { settings: {}, inputBindings: bindings(!later) } }
        });
        if (later) {
            await tab.storage.set({ data: { settings: { twUptime: false }, inputBindings: bindings(true) } });
            await flush();
        }
        tab.document.dispatchEvent({
            type: 'keydown', key: ']', target: h('body', {}), preventDefault() {}, stopPropagation() {}
        });
        assert.equal(video.playbackRate, 1);
    }
});

/* ---- chat ---------------------------------------------------------------- */

test('chat text is read in reading order, with emotes, mentions and links', () => {
    const tab = loadTwitch({});
    tab.apply({
        twitchChatBlockKeywords: ['free kekw giveaway', 'bad.example', 'so kappa much'],
        twitchHighlightKeywords: ['@myname']
    });
    tab.setEmotes(['catJAM', 'KEKW'].map(name => [name, { url: 'https://cdn/' + name, title: name, scope: 'channel' }]));

    const plain = line('a', text('catJAM hello KEKW'));
    tab.emoteProcess(plain);
    assert.equal(tab.chatLineText(plain), 'catJAM hello KEKW');

    const rendered = line('b', text('free KEKW giveaway now'));
    tab.emoteProcess(rendered);
    tab.chatFilterProcess(rendered);
    assert.ok(has(rendered, 'ytbtw-chat-blocked'));

    const kappa = h('img', { class: 'chat-line__message--emote' });
    kappa.alt = 'Kappa';
    const native = line('c', text('so '), kappa, text(' much'));
    tab.chatFilterProcess(native);
    assert.ok(has(native, 'ytbtw-chat-blocked'));

    const mention = line('d', text('hey '), h('span', { class: 'mention-fragment' }, '@MyName'), text(' look'));
    tab.chatFilterProcess(mention);
    assert.ok(has(mention, 'ytbtw-chat-highlight'));

    const link = line('e', text('go '), h('a', { class: 'link-fragment', href: '#' }, 'bad.example/x'));
    tab.chatFilterProcess(link);
    assert.ok(has(link, 'ytbtw-chat-blocked'));
});

test('lines that are already in another channel\'s chat are filtered too', async () => {
    const holder = h('div', {}, chat(line('a', text('spam one'))));
    const tab = await openTwitch({
        body: [holder],
        stored: { data: { twitchChatBlockKeywords: ['spam'], twitchHighlightKeywords: ['hello'] } }
    });
    const spam = line('b', text('spam two'));
    const hello = line('c', text('hello there'));
    holder.replaceChildren(chat(spam, hello));
    tab.advance(2500);
    assert.ok(has(spam, 'ytbtw-chat-blocked'));
    assert.ok(has(hello, 'ytbtw-chat-highlight'));
});

test('chat lines come back when the filters, the line limit or all Twitch features go', async () => {
    const filters = { twitchChatBlockKeywords: ['spam'], twitchHighlightKeywords: ['hello'] };
    for (const next of [
        { settings: {} },
        { settings: { twEmotes: false } },
        Object.assign({ settings: { twEnabled: false, twChatLineLimit: 2 } }, filters)
    ]) {
        const lines = ['spam', 'hello', 'x', 'y'].map((t, i) => line('u' + i, text(t)));
        const tab = await openTwitch({
            body: [chat(...lines)], stored: { data: Object.assign({ settings: { twChatLineLimit: 2 } }, filters) }
        });
        assert.ok(has(lines[0], 'ytbtw-chat-blocked') && has(lines[0], 'ytbtw-chat-trimmed'));
        assert.ok(has(lines[1], 'ytbtw-chat-highlight'));
        await tab.storage.set({ data: next });
        await flush();
        for (const el of lines) {
            for (const mark of ['blocked', 'highlight', 'trimmed']) {
                assert.equal(has(el, 'ytbtw-chat-' + mark), false, mark + ' with ' + JSON.stringify(next));
            }
        }
    }
});

test('"@name" in the blocked chat users blocks that user, a lone "@" nobody', () => {
    const tab = loadTwitch({});
    tab.apply({ twitchChatBlockUsers: ['@TrollUser', '@'] });
    const troll = line('trolluser', text('hi'));
    const nameless = line('', text('hi'));
    tab.chatFilterProcess(troll);
    tab.chatFilterProcess(nameless);
    assert.ok(has(troll, 'ytbtw-chat-blocked'));
    assert.equal(has(nameless, 'ytbtw-chat-blocked'), false);
});

test('a chat batch measures the page only when batching or smooth scrolling is on', () => {
    for (const [settings, measures] of [[{}, false], [{ twChatBatchMs: 500 }, true], [{ twSmoothScrollMs: 200 }, true]]) {
        const box = chat();
        const scroller = h('div', {}, box);
        let reads = 0;
        for (const key of ['scrollHeight', 'clientHeight', 'scrollTop']) {
            Object.defineProperty(scroller, key, { get() { reads++; return key === 'scrollHeight' ? 5000 : 0; } });
        }
        const tab = loadTwitch({ body: [scroller] });
        tab.configure(settings);
        tab.ensureChatEngine();
        const added = line('u', text('hi'));
        box.appendChild(added);
        tab.onChatMutations([{ target: box, addedNodes: [added] }]);
        assert.equal(reads > 0, measures, JSON.stringify(settings));
    }
});

test('a line waiting for its batch is shown when the chat observer is rebuilt', () => {
    const waiting = line('u', text('hi'));
    const box = chat(waiting);
    const tab = loadTwitch({ body: [box] });
    tab.configure({ twChatBatchMs: 1000 });
    tab.ensureChatEngine();
    tab.onChatMutations([{ target: box, addedNodes: [waiting] }]);
    tab.configure({ twChatBatchMs: 1000, twShowDeleted: true });
    tab.ensureChatEngine();
    tab.advance(5000);
    assert.equal(has(waiting, 'ytbtw-chat-pending'), false);
});

/* ---- emotes --------------------------------------------------------------- */

// status(url): 0 answers, 'hang' never does, anything else is an HTTP error.
function emotePage(status) {
    const input = h('div', { 'data-a-target': 'chat-input' });
    const goTo = id => { input.__reactFiber$x = { memoizedProps: { channelID: id } }; };
    goTo('11');
    const box = chat();
    const asked = [];
    const body = (url, id) => {
        if (url.includes('betterttv')) return id ? { channelEmotes: [{ code: 'bttv' + id, id }] } : [{ code: 'bttvAll', id: 'g' }];
        if (url.includes('7tv')) {
            const set = name => [{ name, data: { host: { url: '//cdn/7' } } }];
            return { emotes: set('sevenAll'), emote_set: { emotes: set('seven' + id) } };
        }
        return { sets: {} };
    };
    const tab = loadTwitch({
        body: [box, h('div', {}, input)],
        fetch(url) {
            asked.push(url);
            const answer = status(url);
            if (answer === 'hang') return new Promise(() => {});
            const id = (url.match(/\/(\d+)$/) || [])[1];
            return Promise.resolve({ ok: !answer, status: answer || 200, json: async () => body(url, id) });
        }
    });
    tab.configure({ twEmotes: true });
    tab.ensureChatEngine();
    return { tab, box, asked, goTo };
}

test('an emote provider that failed is asked again, one that does not know the channel is not', async () => {
    let down = true;
    const { tab, asked } = emotePage(url => url.includes('7tv') && down ? 503 :
        url.includes('frankerfacez') && /\d+$/.test(url) ? 404 : 0);
    tab.maybeFetchEmotes();
    await flush();
    assert.equal(tab.emotes(), 'bttv11,bttvAll');
    down = false;
    const before = asked.length;
    for (let t = 0; t < 3600000; t += 2500) {
        tab.clock.now += 2500;
        tab.maybeFetchEmotes();
        if (t < 200000) await flush(2);
    }
    await flush();
    assert.equal(tab.emotes(), 'bttv11,bttvAll,seven11,sevenAll');
    assert.equal(asked.length - before, 2, 'only the two requests that failed');
});

test('another channel\'s emotes are asked for at once, and the old channel\'s are gone', async () => {
    const { tab, box, asked, goTo } = emotePage(url => url.includes('frankerfacez') ? 'hang' : 0);
    tab.maybeFetchEmotes();
    await flush();
    assert.ok(tab.emotes().includes('bttv11'));
    goTo('22');
    tab.maybeFetchEmotes();
    const message = line('x', text('bttv11 bttvAll'));
    box.appendChild(message);
    tab.emoteProcess(message);
    assert.deepEqual([...message.querySelectorAll('img.ytbtw-emote')].map(img => img.alt), ['bttvAll']);
    assert.ok(asked.some(url => url.endsWith('/22')));
    await flush();
    assert.equal(tab.emotes(), 'bttv22,bttvAll,seven22,sevenAll');
    tab.advance(9000);
    await flush();
    assert.equal(tab.emotes(), 'bttv22,bttvAll,seven22,sevenAll', 'the old round publishes nothing any more');
    assert.equal(tab.emoteRoundRuns(), false);
});

/* ---- blocking -------------------------------------------------------------- */

test('a blocked category leaves the sidebar and the Browse grid, however it was saved', () => {
    const row = (login, category) => h('div', { class: 'tw-transition' }, h('div', { class: 'side-nav-card' },
        h('a', { href: '/' + login }, h('div', { 'data-a-target': 'side-nav-card-metadata' },
            h('p', { 'data-a-target': 'side-nav-title', title: login }, login), h('p', { title: category }, category)))));
    const tile = (slug, name) => h('div', {},
        h('a', { 'data-a-target': 'tw-box-art-card-link', href: '/directory/category/' + slug }, h('img', {})),
        h('h2', { title: name }, h('a', { href: '/directory/category/' + slug }, name)));
    for (const [entry, name, slug] of [
        [{ slug: 'just-chatting', name: 'Just Chatting' }, 'Just Chatting', 'just-chatting'],
        [{ slug: 'just-chatting', name: '' }, 'Just Chatting', 'just-chatting'],
        [{ slug: '', name: 'Just Chatting' }, 'Just Chatting', 'just-chatting'],
        [{ slug: 'pokemon-legends-z-a', name: '' }, 'Pokémon Legends: Z-A', 'pokemon-legends-z-a'],
        [{ slug: '', name: 'Dungeons & Dragons' }, 'Dungeons & Dragons', 'dungeons-and-dragons']
    ]) {
        const side = row('someone', name), sideKept = row('else', 'Chess');
        const card = tile(slug, name), cardKept = tile('chess', 'Chess');
        const tab = loadTwitch({
            pathname: '/directory', body: [h('nav', {}, side, sideKept), h('div', { class: 'tw-tower' }, card, cardKept)]
        });
        tab.apply({ twitchBlockedCategories: [entry] });
        tab.scanCards(tab.document, true);
        assert.deepEqual([side, card, sideKept, cardKept].map(el => has(el, 'ytbtw-removed')),
            [true, true, false, false], JSON.stringify(entry));
        side.querySelector('p[title]:not([data-a-target])').setAttribute('title', 'Chess');
        tab.scanCards(tab.document, false);
        assert.equal(has(side, 'ytbtw-removed'), false, 'the streamer moved to another category');
    }
});

test('a blocked category stays out of the folded sidebar as well', () => {
    // Live, 2026-12-23: a picture, a line for screen readers, a hint.
    const row = says => h('div', { class: 'tw-transition' }, h('div', { class: 'side-nav-card' },
        h('a', { href: '/someone', class: 'side-nav-card tw-link' }, h('img', { alt: 'Someone' }), h('p', {}, says),
            h('div', {}, h('p', {}, 'Use the Right Arrow Key, to show more')))));
    const rows = ['Live, Just Chatting', 'Live, Path of Exile 2', 'Offline', '\u30e9\u30a4\u30d6\u3001Just Chatting', 'Live, Slots, Dice & More'].map(row);
    const tab = loadTwitch({ pathname: '/', body: [h('nav', {}, rows)] });
    tab.apply({ twitchBlockedCategories: [{ name: 'Just Chatting', slug: 'just-chatting' }, { name: 'Slots, Dice & More' }] });
    tab.scanCards(tab.document, true);
    assert.deepEqual(rows.map(el => el.classList.contains('ytbtw-removed')), [true, false, false, true, true]);
});

test('a /pattern/ keyword matches every time, whatever flags it was pasted with', () => {
    const tab = loadTwitch({});
    for (const keyword of ['/spam/g', '/spam/gi', '/spam/y', '/spam/I', '/SPAM/', '/sp.m$/gm']) {
        const [match] = tab.compileMatcherList([keyword]);
        assert.deepEqual([match('spam'), match('spam'), match('spam')], [true, true, true], keyword);
    }
});

/* ---- sidebar preview, clips -------------------------------------------------- */

test('the sidebar preview goes when the pointer leaves the window', () => {
    const inside = h('span', {}, 'x');
    const card = h('div', { class: 'side-nav-card' }, h('a', { href: '/someone' }, inside));
    card.getBoundingClientRect = () => ({ top: 1, right: 5 });
    const tab = loadTwitch({ body: [card] });
    tab.configure({});
    const shown = () => !!tab.document.getElementById('ytbtw-preview');
    const pointer = (type, relatedTarget) => tab.document.dispatchEvent({ type, target: card, relatedTarget });
    pointer('mouseover');
    tab.advance(200);
    pointer('mouseout', inside);
    assert.equal(shown(), true, 'still on the row');
    pointer('mouseout', null);
    assert.equal(shown(), false);
    pointer('mouseover');
    pointer('mouseout', null);
    tab.advance(500);
    assert.equal(shown(), false, 'one that was about to appear stays away');
});

test('Share clip never sends a draft, and says what happened', async () => {
    const url = 'https://clips.twitch.tv/Mine';
    for (const [draft, button, sent, toast] of [
        ['half a thought', true, null, /added to your message/],
        ['', true, url, /Shared clip/],
        ['', false, null, /press Enter/]
    ]) {
        const input = h('div', { 'data-a-target': 'chat-input' }, draft || '\uFEFF');
        let typed = draft;
        let out = null;
        input.focus = () => {};
        input.__reactFiber$x = { memoizedProps: { editor: { insertText: t => { typed += t; } } } };
        const send = h('button', { 'data-a-target': 'chat-send-button' });
        send.click = () => { out = typed; };
        const tab = loadTwitch({
            body: button ? [input, send] : [input], stored: { twLastClip: { url, at: 1700000000000 } }
        });
        tab.configure({});
        await tab.onShareClick({ preventDefault() {}, stopPropagation() {} });
        tab.advance(1000);
        assert.equal(out, sent);
        assert.match(tab.toast(), toast);
    }
});

test('the grey hint of an empty chat box is no draft', () => {
    const hint = h('span', { 'data-slate-placeholder': 'true' }, 'Send a message');
    const box = (...parts) => loadTwitch({ body: [h('div', { 'data-a-target': 'chat-input' }, ...parts)] }).chatDraft();
    assert.equal(box(h('div', {}, hint, '\uFEFF')), '');
    assert.equal(box(h('div', {}, 'Hello ', h('span', {}, 'there'))), 'Hello there');
    assert.ok(box(h('div', {}, h('span', {}, h('img', { alt: 'Kappa' }), '\uFEFF'))), 'an emote is one, though it has no text');
    assert.equal(loadTwitch().chatDraft(), '');
});

test('a right-click on a link to another site blocks nobody of that name', () => {
    const at = (href, options) => {
        const link = h('a', { href }, 'link');
        return loadTwitch(Object.assign({ pathname: '/watched', body: [link] }, options)).channelFromTarget(link);
    };
    assert.equal(at('/Someone'), 'someone');
    assert.equal(at('https://www.twitch.tv/Someone'), 'someone');
    assert.equal(at('https://twitter.com/someone'), 'watched', 'the page itself, as anywhere else on it');
    assert.equal(at('https://clips.twitch.tv/OldStyleClip'), 'watched');
    assert.equal(at('https://twitter.com/someone', { host: 'clips.twitch.tv', pathname: '/OldStyleClip' }), null);
});

test('one clip is remembered for each press of the Clip button', async () => {
    const storage = sharedStorage({ twClipIntentAt: 1700000000000 });
    const clock = { now: 1700000060000 };
    const visit = async slug => {
        const tab = await openTwitch({ storage, clock, host: 'clips.twitch.tv', pathname: '/' + slug });
        tab.advance(3000);
        await flush();
        return storage.read().twLastClip.url;
    };
    assert.match(await visit('Mine'), /Mine$/);
    assert.match(await visit('SomeoneElses'), /Mine$/);
    await storage.set({ twClipIntentAt: clock.now + 1000 });
    clock.now += 60000;
    assert.match(await visit('MySecond'), /MySecond$/);
});

/* ---- storage ------------------------------------------------------------- */

test('a page that could not read the storage does not write empty lists over it', async () => {
    const stored = { data: {
        twitchBlockedChannels: [{ login: 'before' }], twitchBlockedCategories: [{ slug: 'chess', name: 'Chess' }],
        twitchBlockedKeywords: ['spoiler'], blockedChannels: [{ handle: 'youtube' }], settings: { twEmotes: false, twSeekStep: 5 }
    } };
    const storage = sharedStorage(stored);
    storage.failing = 9;        // longer than the tries at the start
    const tab = loadTwitch({ storage });
    const started = tab.init();
    for (let i = 0; i < 4; i++) { await flush(); tab.advance(1000); }
    await started;
    storage.failing = 0;
    tab.change({ twVolumeBoost: 2 });
    await tab.persist();
    const saved = storage.read().data;
    assert.deepEqual(saved.twitchBlockedChannels, stored.data.twitchBlockedChannels);
    assert.deepEqual(saved.twitchBlockedCategories, stored.data.twitchBlockedCategories);
    assert.deepEqual(saved.twitchBlockedKeywords, ['spoiler']);
    assert.deepEqual(saved.blockedChannels, stored.data.blockedChannels);
    assert.equal(saved.settings.twEmotes, false, 'a setting made earlier');
    assert.equal(saved.settings.twSeekStep, 5);
    assert.equal(saved.settings.twVolumeBoost, 2, 'the change made here');
});

test('one failed read at the start is tried again, and a failed save is told', async () => {
    const storage = sharedStorage({ data: { twitchBlockedChannels: [{ login: 'before' }] } });
    storage.failing = 1;
    const tab = loadTwitch({ storage });
    const started = tab.init();
    await flush();
    tab.advance(1000);
    await started;
    storage.refusing = 1;
    await tab.persist();
    assert.match(tab.toast(), /^Could not save that change/);
    await tab.persist();
    assert.deepEqual(storage.read().data.twitchBlockedChannels, [{ login: 'before' }]);
});

test('names that are not text, from an imported file, do not stop the page', () => {
    const tab = loadTwitch();
    tab.apply({
        twitchBlockedChannels: [{ login: 5 }, { name: ['x'] }, null, { login: 'Fine' }],
        twitchBlockedCategories: [{ slug: {} }, { slug: 'chess', name: 7 }, { name: 'Chess' }]
    });
    assert.equal(tab.blocks().join(), 'fine,chess');
});

test('in a private window the clip to share is kept in memory only', async () => {
    const session = {};
    const answer = message => {
        if (message.action !== 'ytbtw-session') return undefined;
        Object.assign(session, message.items);
        return Object.fromEntries([].concat(message.keys).filter(key => key in session).map(key => [key, session[key]]));
    };
    const storage = sharedStorage();
    const clock = { now: 1700000000000 };
    const stream = await openTwitch({ incognito: true, storage, clock, answer });
    stream.recordClipIntent();
    clock.now += 60000;
    const clip = await openTwitch({ incognito: true, storage, clock, answer, host: 'clips.twitch.tv', pathname: '/Mine' });
    clip.advance(3000);
    await flush();
    assert.match(session.twLastClip.url, /Mine$/);
    assert.deepEqual(storage.writes, []);

    const input = h('div', { 'data-a-target': 'chat-input' }, 'draft');
    input.focus = () => {};
    let typed = '';
    input.__reactFiber$x = { memoizedProps: { editor: { insertText: t => { typed += t; } } } };
    const share = loadTwitch({ incognito: true, storage, clock, answer, body: [input, h('button', { 'data-a-target': 'chat-send-button' })] });
    share.configure({});
    await share.onShareClick({ preventDefault() {}, stopPropagation() {} });
    assert.match(typed, /clips\.twitch\.tv\/Mine/);
});

/* ---- names for screen readers -------------------------------------------------- */

test('every control the add-on puts on Twitch has a name, and Escape leaves the emote list', async () => {
    const { box } = player();
    box.appendChild(h('div', { class: 'player-controls__right-control-group' }));
    const document = pageDom.createDocument(box, h('div', {}, h('div', { 'data-a-target': 'chat-input' }),
        h('div', {}, h('button', { 'data-a-target': 'emote-picker-button', 'aria-label': 'Emote Picker' }))));
    const page = await openTwitch({ document, stored: { data: { settings: { twEmotes: true, twCinemaButton: true, twCompressorButton: true } } } });
    page.advance(6000);
    const picker = document.getElementById('ytbtw-picker-btn');
    picker.click();
    assert.equal(picker.getAttribute('aria-expanded'), 'true');
    const own = document.querySelectorAll('button, input, select, a, [role="button"]')
        .filter(el => el.closest('[class*="ytbtw-"], [id^="ytbtw-"]'));
    assert.ok(own.length > 5, 'found ' + own.length);
    const words = value => /\p{L}{2}/u.test(value || '');
    for (const el of own) {         // a symbol as the text is the name, whatever the tooltip says
        const text = el.localName === 'input' ? '' : el.textContent.trim();
        assert.ok(words(el.getAttribute('aria-label')) || words(text) || (!text && words(el.title)), el.className + ' ' + el.id + ' ' + text);
    }
    document.getElementById('ytbtw-picker-panel').dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    assert.equal(document.getElementById('ytbtw-picker-panel'), null);
    assert.equal(document.activeElement, picker);
    assert.equal(picker.getAttribute('aria-expanded'), 'false');
});

/* ---- the boost and the compressor, where they are not heard --------------------- */

test('under a profile\'s boost, turning Twitch down leaves the usual boost of the other channels alone', async () => {
    const { video, box } = player();
    const stored = { data: { settings: { twVolumeBoost: 3 } } };
    const tab = await openTwitch({ body: [box], stored });
    const turn = async volume => {
        tab.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: box });
        video.volume = volume;
        tab.updateBoostUI();
        await flush();
        return tab.storage.read().data.settings.twVolumeBoost;
    };
    video.volume = 1;
    tab.applyPlaybackProfile({ site: 'twitch', volumeBoost: 1 });
    tab.updateBoostUI();
    assert.equal(await turn(0.7), 3);
    tab.applyPlaybackProfile({ site: 'twitch', volumeBoost: null });
    assert.equal(await turn(0.6), 3, 'it rests below 100%, also right after the profile');
    video.volume = 1;
    tab.advance(5000);
    assert.equal(await turn(0.7), 1, 'without a profile it ends, as before');
});

test('a compressor that cannot be used on this player stays switched on for the others', async () => {
    const { video, box } = player();
    Object.assign(video, { currentSrc: 'https://clips.example/one.mp4', crossOrigin: null });
    const settings = { twCompressorOn: true, twCompressorButton: true };
    const document = pageDom.createDocument(box);
    const tab = await openTwitch({ document, stored: { data: { settings } } });
    tab.advance(3000);
    const button = document.querySelector('#ytbtw-clipbar .ytbtw-comp-btn');
    for (let press = 0; press < 2; press++) {
        assert.equal(button.getAttribute('aria-pressed'), 'false');
        button.click();
        await flush();
        assert.match(tab.toast(), /^Compressor is off here/);
        assert.equal(tab.storage.read().data.settings.twCompressorOn, true);
    }
});

/* ---- the start --------------------------------------------------------------- */

test('the lists count from the start after a failed read too, and a newer save is not lost to a slow one', async () => {
    const stored = login => ({ data: { twitchBlockedChannels: [{ login }] } });
    for (const failures of [1, 2]) {
        const storage = sharedStorage(stored('before'));
        storage.failing = failures;
        const tab = loadTwitch({ storage });
        const started = tab.init();
        for (let i = 0; i < failures; i++) { await flush(); tab.advance(1000); }
        await started;
        assert.equal(tab.blocks().join(), 'before', failures + ' failed');
    }
    const storage = sharedStorage(stored('before'));
    const tab = loadTwitch({ storage, console: { warn() {}, error() {} } });
    const started = tab.init();                 // has asked, the answer is on its way
    await storage.set(stored('newer'));
    await started;
    assert.equal(tab.blocks().join(), 'newer');
    await tab.persist();
    assert.equal(storage.read().data.twitchBlockedChannels[0].login, 'newer');
    storage.refusing = 1;
    await tab.persist();
    assert.equal(tab.document.getElementById('ytbtw-toast').getAttribute('role'), 'status', 'the message is read out');
});

/* ---- cards, chat and emotes that come late ---------------------------------------- */

test('a category tile whose name comes later is blocked by that name', () => {
    const tile = (slug, ...title) => h('div', {},
        h('a', { 'data-a-target': 'tw-box-art-card-link', href: '/directory/category/' + slug }, h('img', {})), h('h2', {}, ...title));
    const late = tile('dungeons-and-dragons'), kept = tile('chess', 'Chess');
    const tab = loadTwitch({ pathname: '/directory', body: [h('div', { class: 'tw-tower' }, late, kept)] });
    tab.apply({ twitchBlockedCategories: [{ slug: '', name: 'Dungeons & Dragons' }] });
    tab.scanCards(tab.document, true);
    assert.equal(has(late, 'ytbtw-removed'), false);
    const title = late.querySelector('h2');
    title.setAttribute('title', 'Dungeons & Dragons');
    title.appendChild(h('a', { href: '/directory/category/dungeons-and-dragons' }, 'Dungeons & Dragons'));
    tab.scanCards(tab.document, false);
    assert.deepEqual([late, kept].map(el => has(el, 'ytbtw-removed')), [true, false]);
});

test('lines waiting for their batch are shown at once when the chat observer is rebuilt', () => {
    const waiting = line('u', text('hi')), box = chat(waiting);
    const tab = loadTwitch({ body: [box] });
    tab.configure({ twChatBatchMs: 1000 });
    tab.ensureChatEngine();
    tab.onChatMutations([{ target: box, addedNodes: [waiting] }]);
    assert.equal(has(waiting, 'ytbtw-chat-pending'), true);
    tab.configure({ twChatBatchMs: 1000, twShowDeleted: true });
    tab.ensureChatEngine();
    assert.equal(has(waiting, 'ytbtw-chat-pending'), false);
});

test('an answer for the channel that was left does not bring its emotes into the next chat', async () => {
    const input = h('div', { 'data-a-target': 'chat-input' });
    const goTo = id => { input.__reactFiber$x = { memoizedProps: { channelID: id } }; };
    const asked = [];
    const tab = loadTwitch({
        body: [chat(), h('div', {}, input)],
        fetch: url => new Promise(resolve => asked.push({ url, answer: data => resolve({ ok: true, status: 200, json: async () => data }) }))
    });
    tab.configure({ twEmotes: true });
    tab.ensureChatEngine();
    for (const id of ['11', '22']) {
        goTo(id);
        tab.maybeFetchEmotes();
        await flush();
    }
    const bttv = async id => {
        asked.find(({ url }) => url.includes('betterttv') && url.endsWith('/' + id)).answer({ channelEmotes: [{ code: 'of' + id, id }] });
        await flush();
        return tab.emotes();
    };
    assert.equal(await bttv('22'), 'of22');
    assert.equal(await bttv('11'), 'of22');
});

/* ---- volume: boost, compressor and a profile ------------------------------------------ */

// A stream that plays at 100%, in a document whose controls can be used.
async function listening(settings, document) {
    const { video, box } = player(1);
    Object.assign(video, { readyState: 4, paused: false });
    const page = document || pageDom.createDocument(box);
    const tab = await openTwitch({ document: page, stored: { data: { settings } } });
    tab.advance(3000);
    const find = selector => page.querySelector(selector);
    return Object.assign(tab, {
        video, find,
        heard: () => [Math.round(tab.audio.level(video) * 100) + '%', find('.ytbtw-boost-label').textContent].join(),
        sets(props) { Object.assign(video, props); tab.runAll(); }
    });
}

test('a mute keeps the boost, also just after a key that could have moved the volume', async () => {
    const tab = await listening({ twVolumeBoost: 3 });
    assert.equal(tab.heard(), '300%,300%');
    tab.document.dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: tab.document.body });
    tab.sets({ muted: true, volume: 0 });
    tab.advance(5000);
    tab.sets({ muted: false, volume: 1 });
    assert.equal(tab.heard(), '300%,300%');
    assert.equal(tab.storage.read().data.settings.twVolumeBoost, 3);
});

test('the boost of a channel\'s profile is what slider and wheel start from, until one of them is moved', async () => {
    const tab = await listening({});
    const wheel = deltaY => tab.onPlayerWheel({ target: tab.video, deltaY, deltaMode: 0, preventDefault() {}, stopPropagation() {} });
    tab.applyPlaybackProfile({ site: 'twitch', volumeBoost: 2 });
    assert.equal(tab.heard(), '200%,200%');
    wheel(-120);
    assert.equal(tab.heard(), '205%,205%');
    tab.applyPlaybackProfile({ site: 'twitch', volumeBoost: 2 });
    const slider = tab.find('#ytbtw-boost input');
    slider.value = '300';
    slider.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(tab.heard(), '300%,300%');
});

test('the compressor button changes the sound at once, and shows a change made elsewhere', async () => {
    const tab = await listening({ twCompressorButton: true });
    const state = () => [tab.audio.compressed(tab.video), tab.find('.ytbtw-comp-btn').getAttribute('aria-pressed')].join();
    assert.equal(state(), 'false,false');
    for (const on of ['true', 'false']) {
        tab.find('.ytbtw-comp-btn').click();
        assert.equal(state(), on + ',' + on);
        await flush();
    }
    const { data } = tab.storage.read();
    await tab.storage.set({ data: Object.assign(data, { settings: Object.assign(data.settings, { twCompressorOn: true }) }) });
    await flush();
    assert.equal(state(), 'true,true');
});

test('after an update only the new copy takes the sound of a player that comes later', async () => {
    const { video, box } = player(1);
    Object.assign(video, { readyState: 4, paused: false });
    const main = h('main', {}), document = pageDom.createDocument(main);
    const [old, fresh] = [await listening({ twVolumeBoost: 2 }, document), await listening({ twVolumeBoost: 2 }, document)];
    main.appendChild(box);
    for (const type of ['playing', 'pointerdown']) document.dispatchEvent({ type, target: video });
    assert.deepEqual([old, fresh].map(tab => tab.audio.routed.length), [0, 1]);
});

test('a page search that reaches its limit says so once, not on every request', () => {
    const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
    const warnings = [], handlers = [];
    let fiber = null;
    for (let i = 0; i < 40; i++) fiber = { memoizedProps: {}, return: fiber };
    const input = { '__reactFiber$x': fiber };
    const window = { addEventListener: (type, fn) => handlers.push(fn), postMessage() {} };
    window.window = window;
    const context = vm.createContext(Object.assign(window, {
        console: { warn: (...args) => warnings.push(args.join(' ')) }, localStorage: { getItem: () => null },
        location: { origin: 'https://www.twitch.tv' }, document: { querySelector: () => input }, WebSocket: function () {}
    }));
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'page-twitch.js'), 'utf8'), context);
    const source = vm.runInContext('window', context);        // the page's own window, as e.source
    for (let i = 0; i < 3; i++) handlers.forEach(fn => fn({ source, data: { type: 'ytbtw-chat-insert', token: i, text: 'hi' } }));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Chat editor/);
});

test('a navigation pass reuses card decisions instead of reading every card again', async () => {
    const card = h('article', {}, h('a', { href: '/somebody' }, 'somebody'), h('h3', { title: 'A stream' }, 'A stream'));
    const tab = await openTwitch({ body: [h('div', { class: 'tw-tower' }, h('div', {}, card))],
        stored: { data: { twitchBlockedChannels: [{ login: 'other' }] } } });
    let reads = 0;
    const own = card.querySelectorAll.bind(card);
    card.querySelectorAll = selector => { reads++; return own(selector); };
    tab.goTo('/directory');
    tab.advance(600);
    const afterNavigation = reads;
    tab.apply({ twitchBlockedChannels: [{ login: 'somebody' }] });
    tab.runAll(true);
    assert.ok(reads > afterNavigation, 'a filter change reads the card again');
    assert.equal(afterNavigation, 1, 'the navigation pass only builds the cache key');
    assert.ok(card.parentElement.classList.contains('ytbtw-removed'));
});

/* ---- an update in an open tab ------------------------------------------- */

// Firefox ends the old copy without a word: nothing it listens to reaches it.
function mortal(doc) {
    const heard = [], add = doc.addEventListener;
    doc.addEventListener = (...args) => { heard.push(args); add(...args); };
    return () => heard.splice(0).forEach(args => doc.removeEventListener(...args));
}

// These need clicks and focus: elements of page-dom.js throughout.
const el = pageDom.h;
const watchPage = () => el('div', { 'data-a-target': 'video-player', 'data-a-player-type': 'channel' },
    el('div', { class: 'video-player__container' }, el('video', {}), el('button', { 'aria-label': 'Clip (Alt+X)' })));
const channelCard = login => el('div', { class: 'tw-transition' },
    el('div', { class: 'side-nav-card' }, el('a', { href: '/' + login }, el('p', {}, login))));

test('after an update nothing the dead copy left stays, and the chat goes back to its place', async () => {
    const messages = el('div', { class: 'chat-scrollable-area__message-container' }, el('div', { class: 'chat-line__message' }));
    const shell = el('div', { class: 'chat-shell' }, messages);
    const doc = pageDom.createDocument(watchPage(), el('div', {}, channelCard('alice'), channelCard('bob')),
        el('div', { class: 'channel-root__right-column' }, shell, el('div', { class: 'after' })));
    const column = shell.parentNode;
    const die = mortal(doc);
    const old = await openTwitch({ document: doc, experience: true });
    old.advance(3000);
    doc.getElementById('ytbtw-player-settings').click();
    doc.getElementById('ytbtw-chat-overlay-toggle').click();
    doc.querySelector('.ytbtw-cinema-btn').click();
    messages.firstChild.classList.add('ytbtw-chat-pending');
    assert.equal(shell.parentNode.id, 'ytbtw-chat-overlay');
    const left = [...doc.querySelectorAll('[id^="ytbtw-"], .ytbtw-sidebar-actions')];
    for (const id of ['ytbtw-player-experience', 'ytbtw-player-panel', 'ytbtw-sidebar-tools', 'ytbtw-dim']) {
        assert.ok(left.some(node => node.id === id), id);
    }

    die();
    const fresh = await openTwitch({ document: doc, experience: true });
    fresh.advance(3000);
    assert.deepEqual(left.filter(node => doc.body.contains(node)).map(node => node.id || node.className), []);
    assert.deepEqual(column.childNodes.map(node => node.className), ['chat-shell', 'after'], 'no placeholder either');
    assert.equal(messages.querySelectorAll('.ytbtw-chat-pending').length, 0, 'no line waits for it');
    assert.equal(doc.querySelectorAll('.ytbtw-sidebar-actions').length, 2);

    doc.getElementById('ytbtw-player-settings').click();
    assert.equal(doc.getElementById('ytbtw-player-panel').hidden, false, 'the new buttons work');
    doc.getElementById('ytbtw-chat-overlay-toggle').click();
    assert.equal(shell.parentNode.id, 'ytbtw-chat-overlay');
    doc.getElementById('ytbtw-chat-overlay-toggle').click();
    assert.deepEqual(column.childNodes.map(node => node.className), ['chat-shell', 'after']);
});

test('after an update the clip page has a download button of the new copy', async () => {
    const doc = pageDom.createDocument(el('video', { src: 'https://clips.example/clip.mp4' }));
    const die = mortal(doc);
    const options = { document: doc, host: 'clips.twitch.tv', pathname: '/SomeClip', stored: { data: { settings: { twClipDownload: true } } } };
    (await openTwitch(options)).advance(2000);
    const old = doc.getElementById('ytbtw-clipdl');
    assert.ok(old);
    die();
    (await openTwitch(options)).advance(2000);
    assert.ok(doc.getElementById('ytbtw-clipdl'));
    assert.notEqual(doc.getElementById('ytbtw-clipdl'), old);
});

/* ---- smaller things ----------------------------------------------------- */

test('only the player\'s own Clip button announces a clip, not the ones to browse clips', async () => {
    const button = (label, attrs) => el('button', Object.assign({ 'aria-label': label }, attrs), el('span', {}, 'x'));
    const own = [button('Clip (Alt+X)'), button('Cortar', { 'data-a-target': 'player-clip-button' })];
    const others = [button('Next clip', { 'data-a-target': 'clip-feed-next-button' }), button('Previous clip'), button('Expand Top Clips Leaderboard')];
    const doc = pageDom.createDocument(el('div', { class: 'video-player__container' }, ...own), el('div', {}, ...others));
    const tab = await openTwitch({ document: doc });
    const announced = () => tab.storage.read().twClipIntentAt;
    for (const other of others) { other.firstChild.click(); await flush(); }
    assert.equal(announced(), undefined);
    for (const mine of own) {
        tab.advance(1000);
        mine.firstChild.click();
        await flush();
        assert.equal(announced(), tab.clock.now, mine.getAttribute('aria-label'));
    }
});

test('a sidebar group moved to an end keeps the keyboard in its row', async () => {
    const group = name => ({ id: name, name, channels: [] });
    const doc = pageDom.createDocument(watchPage(), el('div', {}, channelCard('alice')));
    const tab = await openTwitch({ document: doc, experience: true,
        stored: { data: { twitchSidebar: { favorites: [], groups: [group('one'), group('two')] } } } });
    tab.advance(3000);
    doc.querySelectorAll('#ytbtw-sidebar-tools button').find(b => b.textContent === 'Manage').click();
    const press = (name, arrow) => {
        const button = doc.querySelectorAll('.ytbtw-manager-row').find(row => row.dataset.group === name)
            .querySelectorAll('button').find(b => b.textContent === arrow);
        button.focus();
        button.click();
        return doc.activeElement.title;
    };
    assert.equal(press('two', '↑'), 'Move two down', 'first now: only down is left');
    assert.equal(press('two', '↓'), 'Move two up');
});
