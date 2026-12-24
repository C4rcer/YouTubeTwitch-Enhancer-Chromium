/* eslint-env node */
'use strict';

// Both settings pages and the popup, used the way a person uses them.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage, sharedStorage, makeClock } = require('./settings-page.js');

const PAGES = ['options.html', 'twitch-options.html'];
const channels = (...handles) => handles.map((handle, i) => ({ handle, name: '', channelId: '', addedAt: 1000 + i }));
const logins = (...names) => names.map((login, i) => ({ login, name: '', addedAt: 1000 + i }));
const advanced = rest => Object.assign({ settings: { settingsMode: 'advanced' } }, rest);
const openAdvanced = (file, data, options) => openPage(file, Object.assign({ stored: { data: advanced(data) } }, options));

/* ---- messages ------------------------------------------------------------------- */

test('a message can be seen wherever the page is scrolled to and whatever is collapsed', async () => {
    for (const file of PAGES) {
        const page = await openPage(file);
        const status = page.$('status');
        assert.equal(status.closest('.section'), null, 'not inside a section that can be hidden');
        assert.ok(status.classList.contains('page-status'), 'fixed at the bottom of the window');
        for (const collapse of page.document.querySelectorAll('.ytb-collapse')) await page.click(collapse);
        await page.click(page.$(file === 'options.html' ? 'add-btn' : 'ch-btn'));
        assert.match(status.textContent, /^Enter a (?:Twitch )?channel/);
        assert.ok(page.isShown(status));
    }
});

test('a message stays its full time, also when it replaces one that was about to go', async () => {
    const page = await openPage('options.html');
    page.$('add-btn').click();
    await page.clock.advance(5000);
    await page.fill('YouTube channel to block', '@somebody');
    page.$('add-btn').click();
    await page.clock.advance(5000);
    assert.equal(page.$('status').textContent, 'Blocked @somebody', 'the first message\'s timer did not clear it');
    await page.clock.advance(1100);
    assert.equal(page.$('status').textContent, '');
});

test('when the browser refuses to save, the page says so, keeps what was typed and shows what is stored', async () => {
    for (const [file, input, button, typed, list] of [
        ['options.html', 'add-input', 'add-btn', '@newone', 'channel-list'],
        ['options.html', 'kw-input', 'kw-btn', 'spoiler', 'kw-list'],
        ['options.html', 'ckw-input', 'ckw-btn', 'first!', 'ckw-list'],
        ['options.html', 'sb-wl-input', 'sb-wl-add', '@newone', 'sb-wl-list'],
        ['twitch-options.html', 'ch-input', 'ch-btn', 'newone', 'channel-list'],
        ['twitch-options.html', 'cat-input', 'cat-btn', 'Chess', 'category-list'],
        ['twitch-options.html', 'tag-input', 'tag-btn', 'speedrun', 'tag-list']
    ]) {
        const page = await openPage(file);
        page.$(input).value = typed;
        page.storage.refusing = 1;
        await page.click(page.$(button));
        assert.match(page.$('status').textContent, /^Could not save: the disk is full/, file + ' ' + input);
        assert.ok(page.$('status').classList.contains('err'));
        assert.equal(page.$(input).value, typed);
        assert.ok(!page.$(list).textContent.includes(typed.replace('@', '')), 'the entry is not shown as if it were stored');

        await page.click(page.$(button));
        assert.equal(page.$(input).value, '');
        assert.ok(page.$(list).textContent.includes(typed.replace('@', '')));
        assert.ok(!page.$('status').classList.contains('err'));
    }
});

test('a refused save in the settings layer puts the switch back and says so', async () => {
    const page = await openPage('options.html');
    const box = page.field('Subscription collections');
    assert.equal(box.checked, true);
    page.storage.refusing = 1;
    await page.click(box);
    assert.equal(box.checked, true, 'shows what is stored');
    assert.match(page.document.querySelector('.ytb-save-status').textContent, /^Could not save: the disk is full/);
    assert.equal((page.data().settings || {}).ytCollectionsEnabled, undefined);
});

/* ---- lists ------------------------------------------------------------------------- */

test('removing a row leaves the focus on the row that took its place', async () => {
    const page = await openPage('options.html', { stored: { data: { blockedChannels: channels('alpha', 'bravo', 'charlie') } } });
    const button = page.button('Remove blocked channel @bravo');
    button.focus();
    await page.click(button);
    assert.equal(page.document.activeElement.getAttribute('aria-label'), 'Remove blocked channel @charlie');
    await page.click(page.document.activeElement);
    assert.equal(page.document.activeElement.getAttribute('aria-label'), 'Remove blocked channel @alpha', 'the last one now');
    await page.click(page.document.activeElement);
    assert.equal(page.document.activeElement, page.$('filter-input'), 'no row left');
});

test('ticks, scroll position and focus survive a save made somewhere else', async () => {
    const stored = { data: { blockedChannels: channels('alpha', 'bravo'), hiddenVideoIds: ['aaaaaaaaaaa'], settings: { volumeBoost: 1 } } };
    const page = await openPage('options.html', { stored });
    page.field('Select channel @bravo for bulk removal').click();
    page.$('channel-list').scrollTop = 40;
    page.button('Remove blocked channel @bravo').focus();
    const row = page.document.activeElement;

    // A YouTube tab saves its volume boost in the same record ...
    await page.storage.set({ data: Object.assign({}, page.data(), { settings: { volumeBoost: 2 } }) });
    await page.settle();
    assert.equal(page.document.activeElement, row, 'the list was not even drawn again');
    // ... and another one blocks a channel, which does change the list.
    await page.storage.set({ data: Object.assign({}, page.data(), { blockedChannels: channels('alpha', 'bravo', 'able') }) });
    await page.settle();
    assert.equal(page.$('ch-count').textContent, '3');
    assert.equal(page.field('Select channel @bravo for bulk removal').checked, true);
    assert.equal(page.field('Select channel @alpha for bulk removal').checked, false);
    assert.equal(page.$('channel-list').scrollTop, 40);
    assert.equal(page.document.activeElement.getAttribute('aria-label'), 'Remove blocked channel @bravo');

    await page.click(page.$('rm-selected-btn'));
    assert.deepEqual(page.data().blockedChannels.map(c => c.handle).sort(), ['able', 'alpha']);
    assert.equal(page.$('status').textContent, 'Removed 1 channels and 0 videos.');
});

test('of two channels with one name only the ticked one is removed', async () => {
    const news = [{ channelId: 'UC1111111111111111111111', handle: '', name: 'News', addedAt: 1 }, { channelId: '', handle: 'newsfan', name: 'News', addedAt: 2 }];
    for (const kept of [0, 1]) {
        const page = await openAdvanced('options.html', { blockedChannels: news });
        await page.click(page.document.querySelectorAll('#channel-list input.sel').find((box, i, all) => all[i]._ref.addedAt !== news[kept].addedAt));
        await page.click(page.$('rm-selected-btn'));
        assert.deepEqual(page.data().blockedChannels.map(c => c.addedAt), [news[kept].addedAt]);
        assert.equal(page.$('status').textContent, 'Removed 1 channels and 0 videos.');
    }
    // A row from before the channel's ID was learned still finds its entry.
    const page = await openAdvanced('options.html', { blockedChannels: channels('alpha', 'bravo') });
    const box = page.field('Select channel @alpha for bulk removal');
    box._ref = Object.assign({}, box._ref, { name: 'An older name' });
    await page.click(box);
    await page.click(page.$('rm-selected-btn'));
    assert.deepEqual(page.data().blockedChannels.map(c => c.handle), ['bravo']);
});

test('every tick box and remove button names its entry', async () => {
    for (const [file, stored, names] of [
        ['options.html', { blockedChannels: channels('alpha'), hiddenVideoIds: ['aaaaaaaaaaa'], sbWhitelist: channels('good'), blockedKeywords: ['spoiler'] },
            ['Select channel @alpha for bulk removal', 'Remove blocked channel @alpha', 'Select video aaaaaaaaaaa for bulk removal',
                'Unhide video aaaaaaaaaaa', 'Remove @good from the whitelist', 'Remove keyword spoiler']],
        ['twitch-options.html', { twitchBlockedChannels: logins('alpha'), twitchBlockedTags: ['irl'] },
            ['Select channel alpha for bulk removal', 'Remove blocked Twitch channel alpha', 'Remove tag irl']]
    ]) {
        const page = await openAdvanced(file, stored);
        const labels = page.document.querySelectorAll('button, input').map(el => el.getAttribute('aria-label'));
        for (const name of names) assert.ok(labels.includes(name), file + ': ' + name);
    }
});

test('Clear everything names all it clears, and one Undo brings it back', async () => {
    const lists = {
        blockedChannels: channels('alpha'), hiddenVideoIds: ['aaaaaaaaaaa'], blockedKeywords: ['spoiler'],
        ytCommentKeywords: ['first!'], sbWhitelist: channels('good')
    };
    const page = await openAdvanced('options.html', lists);
    await page.click(page.$('clear-btn'));
    for (const what of [/blocked channels/, /hidden videos/, /comment keywords/, /SponsorBlock whitelist/]) assert.match(page.confirms[0], what);
    for (const field of Object.keys(lists)) assert.equal(page.data()[field].length, 0, field);
    await page.click('Undo: Cleared YouTube block lists');
    for (const [field, value] of Object.entries(lists)) assert.deepEqual(page.data()[field], value, field);
});

/* ---- import ---------------------------------------------------------------------------- */

test('an import says what went wrong, and a good one can be undone', async () => {
    const page = await openAdvanced('options.html', { blockedChannels: channels('mine') });
    await page.choose(page.$('import-file'), 'notes.txt', 'not JSON');
    assert.equal(page.$('status').textContent, 'Could not read that file. Is it a valid export?');

    page.storage.refusing = 1;
    await page.choose(page.$('import-file'), 'friend.json', { blockedChannels: channels('theirs') });
    assert.match(page.$('status').textContent, /^Could not save: the disk is full/, 'the file was fine');
    assert.deepEqual(page.data().blockedChannels.map(c => c.handle), ['mine']);

    await page.choose(page.$('import-file'), 'friend.json', { blockedChannels: channels('theirs'), blockedKeywords: ['spoiler'] });
    assert.equal(page.$('status').textContent, 'Imported +1 channels, +0 videos, +1 keywords.');
    assert.deepEqual(page.data().blockedChannels.map(c => c.handle), ['mine', 'theirs']);
    await page.click('Undo: Imported friend.json');
    assert.deepEqual(page.data().blockedChannels.map(c => c.handle), ['mine']);
    assert.deepEqual(page.data().blockedKeywords, []);

    const actions = () => page.section('Diagnostics and recent actions').textContent;
    await page.choose(page.$('import-file'), 'same.json', { blockedChannels: channels('mine') });
    assert.equal(page.$('status').textContent, 'Imported +0 channels, +0 videos, +0 keywords.');
    assert.doesNotMatch(actions(), /same\.json/, 'nothing to take back');
});

test('a file with names that are not text cannot stop the page', async () => {
    const page = await openPage('options.html');
    await page.choose(page.$('import-file'), 'odd.json', {
        blockedChannels: [{ name: 12345 }, { handle: ['x'] }, null, 'text', { handle: 'fine', addedAt: 'yesterday' }],
        twitchBlockedChannels: [{ login: 7 }, { login: 'Fine' }], twitchBlockedCategories: [{ slug: {} }, { name: 'Chess', slug: 'chess' }],
        hiddenVideoIds: [5, 'aaaaaaaaaaa'], blockedKeywords: [3, 'x'.repeat(5000), 'ok']
    });
    const data = page.data();
    assert.deepEqual(data.blockedChannels.map(c => c.handle), ['fine']);
    assert.equal(typeof data.blockedChannels[0].addedAt, 'number');
    assert.deepEqual(data.twitchBlockedChannels.map(c => c.login), ['fine']);
    assert.deepEqual(data.twitchBlockedCategories.map(c => c.slug), ['chess']);
    assert.deepEqual(data.hiddenVideoIds, ['aaaaaaaaaaa']);
    assert.deepEqual(data.blockedKeywords, ['ok'], 'a keyword is kept whole or not at all');
    assert.equal(page.$('channel-list').querySelectorAll('.list-item').length, 1);
});

test('merging 20,000 blocked channels into 20,000 takes no time to speak of', async () => {
    const page = await openPage('options.html');
    const many = (from, count) => Array.from({ length: count }, (_, i) => ({ handle: 'channel' + (from + i), name: 'Channel ' + (from + i), channelId: '' }));
    const started = Date.now();
    const merged = page.YTB.mergeImport({ blockedChannels: many(0, 20000) }, { blockedChannels: many(10000, 20000) });
    assert.equal(merged.addedChannels, 10000);
    assert.equal(merged.data.blockedChannels.length, 30000);
    assert.ok(Date.now() - started < 3000, (Date.now() - started) + ' ms');     // 14 s before
});

test('what counts as the same channel has not changed with the faster merge', async () => {
    const page = await openPage('options.html');
    const entry = (channelId, handle, name) => ({ channelId, handle, name, addedAt: 1 });
    const cases = [
        [entry('UC1', 'one', 'One'), entry('UC1', 'renamed', 'Other'), true],
        [entry('UC1', 'one', ''), entry('UC2', 'one', ''), false],
        [entry('UC1', 'one', ''), entry('', 'ONE', ''), true],
        [entry('', 'one', 'Same'), entry('', 'two', 'Same'), false],
        [entry('UC1', '', 'Some One '), entry('', 'x', 'some one'), true],
        [entry('UC1', '', ''), entry('', 'one', ''), false]
    ];
    for (const [a, b, same] of cases) {
        assert.equal(page.YTB.sameChannel(a, b), same);
        assert.equal(page.YTB.mergeImport({ blockedChannels: [a] }, { blockedChannels: [b] }).addedChannels, same ? 0 : 1, JSON.stringify([a, b]));
    }
});

/* ---- what is typed ------------------------------------------------------------------------ */

test('a channel is taken from any address that names one, and refused from one that does not', async () => {
    const page = await openPage('options.html');
    const parse = page.YTB.parseChannelInput;
    for (const [typed, handle] of [
        ['@Handle', 'Handle'], ['https://www.youtube.com/@Handle/videos?x=1', 'Handle'], ['m.youtube.com/@some.one-2', 'some.one-2'],
        ['https://www.youtube.com/@%EB%89%B4%EC%8A%A4', '뉴스'], ['@Müller', 'Müller'], ['youtube.com/@jos%C3%A9/featured', 'josé']
    ]) assert.equal(parse(typed).handle, handle, typed);
    assert.equal(parse('https://www.youtube.com/channel/UC123_-abc').channelId, 'UC123_-abc');
    assert.equal(parse('Some Channel').name, 'Some Channel');
    for (const typed of ['https://www.youtube.com/c/OldName', 'youtube.com/user/oldname', 'https://youtu.be/dQw4w9WgXcQ']) {
        assert.equal(parse(typed), null, typed);
        await page.fill('YouTube channel to block', typed);
        await page.click(page.$('add-btn'));
        assert.match(page.$('status').textContent, /no @handle or channel ID/);
        assert.equal(page.$('add-input').value, typed);
    }
    assert.equal(page.data().blockedChannels, undefined);
});

test('a keyword that is too long is refused, not cut to something else', async () => {
    for (const [file, input, button, field] of [
        ['options.html', 'kw-input', 'kw-btn', 'blockedKeywords'], ['twitch-options.html', 'kw-input', 'kw-btn', 'twitchBlockedKeywords']
    ]) {
        const page = await openPage(file);
        const long = '/' + 'a|'.repeat(1200) + 'b/';
        page.$(input).value = long;
        await page.click(page.$(button));
        assert.match(page.$('status').textContent, /^Too long: 2403 characters\. 2000 is the limit/);
        assert.equal(page.$(input).value, long);
        const fits = '/' + 'a|'.repeat(900) + 'b/';
        page.$(input).value = fits;
        await page.click(page.$(button));
        assert.deepEqual(page.data()[field], [fits]);
    }
});

test('a half-typed number is not overwritten by a save made somewhere else', async () => {
    const page = await openPage('options.html', { stored: { data: { settings: { ytSpeedDefault: 1.5, volumeBoost: 1 } } } });
    const speed = page.$('set-speed');
    assert.equal(speed.value, '1.5');
    speed.value = '1.';
    await page.storage.set({ data: { settings: { ytSpeedDefault: 1.5, volumeBoost: 2 } } });
    await page.settle();
    assert.notEqual(speed.value, '1.5');
    await page.fill(speed, '99');
    assert.equal(speed.value, '8', 'shown as it was stored');
    assert.equal(page.data().settings.ytSpeedDefault, 8);
});

test('the two length limits are saved as whole minutes, and the page says when they leave nothing', async () => {
    const page = await openPage('options.html', { stored: { data: { settings: {} } } });
    const [shorter, longer, note] = ['set-minlen', 'set-maxlen', 'length-note'].map(page.$);
    const type = async (field, value) => {
        await page.fill(field, value);
        const { minVideoMinutes, maxVideoMinutes } = page.data().settings;
        return [minVideoMinutes, maxVideoMinutes, note.textContent !== ''];
    };
    assert.deepEqual([shorter.value, longer.value].map(String), ['0', '0']);
    assert.deepEqual(await type(shorter, '5'), [5, 0, false]);
    assert.deepEqual(await type(longer, '5'), [5, 5, true]);
    assert.match(note.textContent, /hide every video/);
    assert.deepEqual(await type(longer, '60.9'), [5, 60, false]);
    assert.equal(String(longer.value), '60', 'shown as it was stored');
    assert.deepEqual(await type(shorter, ''), [0, 60, false]);
    assert.deepEqual(await type(shorter, '-3'), [0, 60, false]);
});

test('the SponsorBlock user ID is only replaced by a whole one, and never forgotten without asking', async () => {
    const id = 'a'.repeat(36);
    const page = await openPage('options.html', { stored: { sbUserId: id } });
    const field = page.$('sb-uid');
    assert.equal(field.value, id);
    await page.fill(field, 'b');
    assert.match(page.$('status').textContent, /at least 30 characters\. Nothing was changed/);
    assert.equal(field.value, id);
    await page.fill(field, 'c'.repeat(40));
    assert.equal(page.storage.store.sbUserId, 'c'.repeat(40));
    await page.fill(field, '');
    assert.equal(page.confirms.length, 1);
    assert.equal(page.storage.store.sbUserId, undefined);

    const careful = await openPage('options.html', { stored: { sbUserId: id }, confirm: false });
    await careful.fill(careful.$('sb-uid'), '');
    assert.equal(careful.storage.store.sbUserId, id);
    assert.equal(careful.$('sb-uid').value, id);
});

/* ---- finding things -------------------------------------------------------------------------- */

test('the search finds and opens collapsed and advanced sections, and leaves them as they were', async () => {
    const page = await openPage('options.html');
    const section = page.section('Settings');
    const collapse = section.querySelector('.ytb-collapse');
    const told = () => [collapse.getAttribute('aria-expanded'), collapse.getAttribute('aria-label'), collapse.textContent, collapse.disabled].join();
    assert.equal(told(), 'true,Collapse Settings,▾,false');
    await page.click(collapse);
    assert.equal(told(), 'false,Expand Settings,▸,false');
    const inside = section.querySelector('#set-shorts');
    assert.equal(page.isShown(inside), false);
    await page.fill('Search settings', 'shorts');
    assert.ok(page.isShown(inside), 'the hit can be seen');
    assert.equal(told(), 'true,Collapse Settings,▾,true', 'and a screen reader is told so');
    assert.equal(page.isShown(page.section('Import / Export / Sync')), false);
    await page.fill('Search settings', 'compressor');
    assert.ok(page.isShown(page.section('Playback profiles')), 'also in Basic');
    await page.fill('Search settings', '');
    assert.equal(page.isShown(inside), false, 'collapsed again');
    assert.equal(told(), 'false,Expand Settings,▸,false');
});

test('a collapsed list stays collapsed when its number of entries changes', async () => {
    const localStorage = new Map();
    const storage = sharedStorage({ data: { blockedChannels: channels('alpha') } });
    const first = await openPage('options.html', { storage, localStorage });
    await first.click(first.section('Blocked channels').querySelector('.ytb-collapse'));
    await first.fill('YouTube channel to block', '@bravo');
    await first.click(first.$('add-btn'));
    assert.equal(first.$('ch-count').textContent, '2');
    const second = await openPage('options.html', { storage, localStorage });
    assert.ok(second.section('Blocked channels').classList.contains('ytb-collapsed'));
    for (const file of PAGES) {
        const page = await openPage(file, { stored: { data: { blockedChannels: channels('a', 'b'), twitchBlockedChannels: logins('aa', 'bb') } } });
        for (const el of page.document.querySelectorAll('.ytb-settings-section')) assert.doesNotMatch(el.dataset.ytbTitle, /\d/, file);
    }
});

test('Import in the popup leads to the settings page, with its Import button in view and in focus', async () => {
    const popup = await openPage('popup.html');
    await popup.click(popup.$('import-btn'));
    assert.deepEqual(popup.openedTabs.map(tab => tab.url), ['moz-extension://enhancer/src/options.html#import-btn']);
    assert.equal(popup.closed, 1);
    assert.equal(popup.document.querySelector('input[type="file"]'), null, 'Firefox closes the popup when a file picker opens');

    const localStorage = new Map([['ytbCollapsedSections:youtube', '["settings-import-export-sync"]']]);
    const page = await openPage('options.html', { hash: '#import-btn', localStorage });
    assert.ok(page.isShown(page.$('import-btn')), 'in Basic, and opened when it was collapsed');
    assert.equal(page.document.activeElement, page.$('import-btn'));
    assert.equal(page.$('import-btn').scrolledIntoView, 1);
});

test('every setting has a control on some page', async () => {
    // Set on YouTube's or Twitch's own pages, or without any control.
    const elsewhere = {
        volumeBoost: 'slider on the player', twVolumeBoost: 'slider on the player',
        ytCompressorOn: 'button on the player', twCompressorOn: 'button on the player',
        twChatOverlayPlacement: 'overlay panel', twChatOverlayWidth: 'overlay panel',
        twChatOverlayFontScale: 'overlay panel', twChatOverlayOpacity: 'overlay panel', twChatOverlayAutoHide: 'overlay panel',
        twChatOverlayClickThrough: 'overlay panel', twChatOverlayInteraction: 'overlay panel',
        settingsTheme: 'toolbar of the settings pages', settingsMode: 'toolbar of the settings pages',
        recentActionsEnabled: 'no control', diagnosticsEnabled: 'no control'
    };
    const changed = new Set();
    let defaults;
    for (const file of PAGES) {
        const page = await openPage(file, { stored: { data: advanced({}) } });
        defaults = page.YTB.DEFAULT_SETTINGS;
        for (const field of page.document.querySelectorAll('input[type="checkbox"], input[type="range"], input[type="number"], select')) {
            if (field.closest('.ytb-settings-toolbar') || !page.isShown(field)) continue;
            const before = JSON.stringify(page.data().settings);
            const other = field.localName === 'select' ? (field.options.find(o => o.value !== field.value) || {}).value
                : String((Number(field.value) || Number(field.min) || 0) + (Number(field.step) || 1));
            if (field.type === 'checkbox') await page.click(field);
            else await page.fill(field, other);
            const was = JSON.parse(before || '{}'), is = page.data().settings;
            for (const key of Object.keys(is)) if (JSON.stringify(is[key]) !== JSON.stringify(key in was ? was[key] : defaults[key])) changed.add(key);
        }
    }
    const missing = Object.keys(defaults).filter(key => !changed.has(key) && !(key in elsewhere));
    assert.deepEqual(missing, []);
    assert.deepEqual(Object.keys(elsewhere).filter(key => changed.has(key) || !(key in defaults)), [], 'the list above is up to date');
});

test('every control has a name of its own', async () => {
    for (const file of ['options.html', 'twitch-options.html', 'popup.html']) {
        const page = await openPage(file, { stored: { data: advanced({ blockedChannels: channels('alpha'), twitchBlockedChannels: logins('alpha') }) } });
        for (const el of page.document.querySelectorAll('button, input, select, textarea, a[href]')) {
            if (el.type === 'file') continue;
            const words = [el.getAttribute('aria-label'), el.title, el.localName === 'select' ? '' : el.textContent,
                ...[el.closest('label')].filter(Boolean).map(label => label.textContent)].map(text => (text || '').trim());
            // A placeholder goes as soon as something is typed.
            assert.ok(words.some(text => /\p{L}{2}/u.test(text)), file + ': ' + (el.id || el.placeholder || el.className || el.localName));
        }
    }
});

/* ---- shortcuts --------------------------------------------------------------------------------- */

test('Tab leads through the shortcut fields instead of becoming a shortcut', async () => {
    const page = await openAdvanced('options.html');
    const fields = page.document.querySelectorAll('.ytb-binding-row input');
    const before = fields[0].value;
    fields[0].focus();
    const event = await page.press('Tab');
    assert.equal(event.defaultPrevented, false);
    assert.equal(fields[0].value, before);
    assert.notEqual(page.document.activeElement, fields[0]);
    fields[0].focus();
    await page.press('Tab', { shiftKey: true });
    assert.equal(fields[0].value, before);

    fields[0].focus();
    await page.press('q', { altKey: true });
    assert.equal(fields[0].value, 'Alt+KeyQ');
    await page.press('Escape');
    assert.equal(fields[0].value, '');
});

test('saving a shortcut keeps its message, and switches the speed keys on only for a new speed shortcut', async () => {
    for (const [file, setting] of [['options.html', 'ytSpeedHotkeys'], ['twitch-options.html', 'twSpeedHotkeys']]) {
        const page = await openPage(file, { stored: { data: { settings: { settingsMode: 'advanced', [setting]: false } } } });
        const message = () => page.section('Input actions').querySelector('.status').textContent;
        const field = action => page.field(action + ' keyboard binding');
        const other = page.document.querySelectorAll('.ytb-binding-row').map(row => row.querySelector('span').textContent)
            .find(label => !/speed/i.test(label));
        field(other).focus();
        await page.press('j', { altKey: true });
        await page.click('Save bindings');
        assert.equal(message(), 'Bindings saved.', 'also after the change came back from storage');
        assert.equal(page.data().settings[setting], false, 'nobody asked for the speed keys');

        const speed = page.document.querySelectorAll('.ytb-binding-row input').find(el => /speed/i.test(el.getAttribute('aria-label')));
        speed.focus();
        await page.press('k', { altKey: true });
        await page.click('Save bindings');
        assert.equal(page.data().settings[setting], true);
    }
});

test('two actions on one key cannot be saved', async () => {
    const page = await openAdvanced('options.html');
    const [first, second] = page.document.querySelectorAll('.ytb-binding-row input');
    for (const field of [first, second]) { field.focus(); await page.press('j', { altKey: true }); }
    assert.match(page.section('Input actions').querySelector('.status').textContent, /assigned more than once/);
    assert.equal(page.button('Save bindings').disabled, true);
});

/* ---- profiles and presets ---------------------------------------------------------------------- */

const profile = (id, rest) => Object.assign({ id, name: id, sites: ['youtube', 'twitch'], speed: null, volumeBoost: null,
    quality: 'current', captions: 'unchanged', compressor: 'unchanged' }, rest);

test('a profile takes a boost from 1 to 5 and a speed from 0.1 to 8, and says so otherwise', async () => {
    const page = await openAdvanced('options.html');
    const message = () => page.section('Playback profiles').querySelector('.status').textContent;
    const stored = () => page.data().playbackProfiles[0];
    for (const [name, wrong, expected] of [['Volume boost', '150', /from 1 to 5, and 5 is 500%/], ['Speed', '16', /from 0\.1 to 8/]]) {
        await page.fill(name, wrong);
        await page.click('Save profile');
        assert.match(message(), expected);
        assert.equal(page.field(name).value, wrong, 'still there to correct');
        assert.equal(page.data().playbackProfiles, undefined, 'nothing saved');
        await page.fill(name, '');
    }
    await page.fill('Volume boost', '2');
    await page.click('Save profile');
    assert.equal(message(), 'Profile saved.');
    assert.equal(stored().volumeBoost, 2);
    assert.equal(stored().speed, null, 'empty stays "unchanged"');
});

test('a half-filled profile survives a save made somewhere else', async () => {
    const page = await openAdvanced('options.html', { playbackProfiles: [profile('default'), profile('music')] });
    await page.fill('Playback profile', 'music');
    page.field('Name').value = 'Music and talk';
    page.field('Speed').value = '1.25';
    await page.storage.set({ data: Object.assign({}, page.data(), { blockedChannels: channels('alpha') }) });
    await page.settle();
    assert.equal(page.field('Playback profile').value, 'music');
    assert.equal(page.field('Name').value, 'Music and talk');
    assert.equal(page.field('Speed').value, '1.25');
});

test('a profile that no longer covers a site is not shown as the active one there', async () => {
    const page = await openAdvanced('options.html', {
        playbackProfiles: [profile('default'), profile('streams', { sites: ['twitch'] })],
        activePlaybackProfiles: { youtube: 'streams', twitch: 'streams' }
    });
    assert.equal(page.field('Active playback profile').value, 'default');
});

test('the 33rd profile and the 13th preset are refused, and the name stays in the field', async () => {
    const page = await openAdvanced('options.html', {
        playbackProfiles: [profile('default'), ...Array.from({ length: 31 }, (_, i) => profile('p' + i))],
        settingsPresets: Array.from({ length: 12 }, (_, i) => ({ id: 's' + i, name: 'Set ' + i, settings: { enabled: true }, updatedAt: 1 }))
    });
    await page.fill('New profile name', 'One more');
    await page.click('Add profile');
    assert.match(page.section('Playback profiles').querySelector('.status').textContent, /^Up to 32 profiles/);
    assert.equal(page.field('New profile name').value, 'One more');
    assert.equal(page.data().playbackProfiles.length, 32);
    await page.click('Duplicate');
    assert.equal(page.data().playbackProfiles.length, 32);

    await page.fill('Preset name', 'One more');
    await page.click('Save current settings');
    assert.match(page.section('Settings presets').querySelector('.status').textContent, /^Up to 12 presets/);
    assert.equal(page.field('Preset name').value, 'One more');
    assert.equal(page.data().settingsPresets.length, 12);
});

test('applying a preset changes the features, not the sync or the look of the settings', async () => {
    const page = await openPage('options.html', { stored: { data: {
        settings: { settingsMode: 'advanced', settingsTheme: 'light', syncBlockLists: false, blockShorts: true },
        settingsPresets: [{ id: 'old', name: 'Old', updatedAt: 1,
            settings: { settingsMode: 'basic', settingsTheme: 'dark', syncBlockLists: true, blockShorts: false } }]
    } } });
    await page.click('Apply preset Old');
    const { blockShorts, syncBlockLists, settingsTheme, settingsMode } = page.data().settings;
    assert.deepEqual({ blockShorts, syncBlockLists, settingsTheme, settingsMode },
        { blockShorts: false, syncBlockLists: false, settingsTheme: 'light', settingsMode: 'advanced' });
});

test('channel rules take what people paste, and refuse what could never match', async () => {
    const stored = { playbackProfiles: [profile('default'), profile('my-music', { name: 'My Music' })] };
    const page = await openAdvanced('options.html', stored);
    const rules = page.section('Playback profiles').querySelector('textarea');
    await page.fill(rules, 'https://www.youtube.com/@MKBHD/videos = my-music\n@뉴스 = My Music\nhttps://www.youtube.com/channel/UCabc = default');
    await page.click('Save channel rules');
    assert.deepEqual(page.data().channelPlaybackProfiles.youtube,
        { 'handle:mkbhd': 'my-music', 'handle:뉴스': 'my-music', 'id:ucabc': 'default' }, 'by ID or by name of the profile');
    assert.match(page.section('Playback profiles').querySelector('.status').textContent, /use the @handle if you can/);

    await page.fill(rules, '@fine = my-music\nSome Channel Name = my-music\n@fine2 = nosuchprofile');
    await page.click('Save channel rules');
    assert.match(page.section('Playback profiles').querySelector('.status').textContent, /^Fix invalid rule lines 2, 3: @handle = profile ID/);
    assert.ok(rules.value.includes('nosuchprofile'), 'still there to correct');

    const twitch = await openAdvanced('twitch-options.html', stored);
    await twitch.fill(twitch.section('Playback profiles').querySelector('textarea'), 'https://www.twitch.tv/SomeOne = my-music');
    await twitch.click('Save channel rules');
    assert.deepEqual(twitch.data().channelPlaybackProfiles.twitch, { someone: 'my-music' });
});

/* ---- undo and reset -------------------------------------------------------------------------------- */

test('a full reset can be undone from the list below it', async () => {
    const before = { blockedChannels: channels('alpha'), twitchBlockedChannels: logins('bravo'), blockedKeywords: ['spoiler'] };
    const page = await openAdvanced('options.html', before);
    await page.click('Reset all configuration');
    assert.equal(page.downloads.length, 1, 'a backup first');
    assert.deepEqual(page.downloads[0].blockedChannels, before.blockedChannels);
    assert.deepEqual([page.data().blockedChannels, page.data().twitchBlockedChannels, page.data().blockedKeywords], [[], [], []]);
    await page.fill('Search settings', 'recent actions');       // Basic again after the reset
    await page.click('Undo: Reset all configuration');
    for (const [field, value] of Object.entries(before)) assert.deepEqual(page.data()[field], value, field);
    assert.equal(page.data().settings.settingsMode, 'advanced');
});

test('undoing an older action keeps what was done after it', async () => {
    const page = await openAdvanced('options.html', { blockedKeywords: ['one', 'two', 'three'] });
    await page.click('Remove keyword two');
    page.$('kw-input').value = 'four';
    await page.click(page.$('kw-btn'));
    await page.click('Remove keyword one');
    await page.click('Undo: Removed a YouTube title keyword');          // the newest: "one"
    assert.deepEqual(page.data().blockedKeywords.slice().sort(), ['four', 'one', 'three']);
    await page.click('Undo: Removed a YouTube title keyword');
    assert.deepEqual(page.data().blockedKeywords.slice().sort(), ['four', 'one', 'three', 'two']);
});

/* ---- Firefox for Android ---------------------------------------------------------------------------- */

test('on Android the sync switch says that it has no effect there', async () => {
    const data = { settings: { settingsMode: 'advanced', syncBlockLists: true } };
    const stored = { data, ytbSyncStatus: { ok: true, at: 1766480000000 } };
    for (const file of PAGES) {
        const phone = await openPage(file, { stored, os: 'android' });
        assert.match(phone.document.querySelector('.ytb-sync-state').textContent, /^Firefox for Android does not sync add-on data/);
        const desktop = await openPage(file, { stored });
        assert.match(desktop.document.querySelector('.ytb-sync-state').textContent, /^Last synced /);
    }
    const phone = await openPage('options.html', { stored, os: 'android' });
    assert.match(phone.$('sync-status').textContent, /^Firefox for Android does not sync add-on data/);
});

/* ---- popup ----------------------------------------------------------------------------------------------- */

test('the popup saves on its own panel and says when that failed', async () => {
    const popup = await openPage('popup.html', { tabUrl: 'https://www.twitch.tv/someone' });
    assert.ok(popup.isShown(popup.$('panel-twitch')));
    popup.$('tw-add-input').value = 'https://www.twitch.tv/Loud';
    popup.storage.refusing = 1;
    await popup.click(popup.$('tw-add-channel-btn'));
    assert.match(popup.$('tw-status').textContent, /^Could not save: the disk is full/);
    assert.equal(popup.$('tw-add-input').value, 'https://www.twitch.tv/Loud');
    await popup.click(popup.$('tw-add-channel-btn'));
    assert.deepEqual(popup.data().twitchBlockedChannels.map(c => c.login), ['loud']);
    assert.equal(popup.$('tw-status').textContent, 'Blocked loud');
    await popup.clock.advance(5100);
    assert.equal(popup.$('tw-status').textContent, '');

    popup.storage.refusing = 1;
    await popup.click(popup.$('tw-cinema'));
    assert.match(popup.$('tw-status').textContent, /^Could not save/, 'a switch too');
    assert.equal(popup.$('tw-cinema').checked, popup.data().settings.twCinemaButton);
});

test('the speeds kept per channel are the newest ones', async () => {
    const page = await openPage('options.html', { clock: makeClock() });
    const speeds = Object.fromEntries(Array.from({ length: 450 }, (_, i) => ['handle:c' + i, 1 + i / 1000]));
    const kept = page.YTB.normalize({ ytChannelSpeeds: Object.assign({ first: 1 }, speeds, { last: 1 }) }).ytChannelSpeeds;
    assert.equal(Object.keys(kept).length, 400);
    assert.equal(kept.last, 1, 'and "plain 1x here" is one of them');
    assert.equal('first' in kept, false);
});

/* ---- every control does what it shows ------------------------------------------------------------------ */

const TWITCH_LISTS = {
    twitchBlockedChannels: logins('alpha', 'bravo'),
    twitchBlockedCategories: [{ name: 'Chess', slug: 'chess', addedAt: 1 }, { name: 'Slots', slug: 'slots', addedAt: 2 }],
    twitchBlockedKeywords: ['giveaway'], twitchBlockedTags: ['irl'], twitchHighlightKeywords: ['my name'],
    twitchChatBlockKeywords: ['spam'], twitchChatBlockUsers: ['somebot']
};
const YOUTUBE_LISTS = {
    blockedChannels: channels('alpha', 'bravo'), hiddenVideoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'], blockedKeywords: ['spoiler'],
    ytCommentKeywords: ['first!'], sbWhitelist: channels('good')
};
const pick = (data, like) => Object.fromEntries(Object.keys(like).map(field => [field, data[field]]));
const saveElsewhere = async (page, change) => {
    await page.storage.set({ data: Object.assign({}, page.data(), change) });
    await page.settle();
};

test('every box shows what is stored, and one click saves that one setting', async () => {
    const { DEFAULT_SETTINGS } = (await openPage('popup.html')).YTB;
    for (const [file, tabUrl, others] of [
        ['options.html', '', ['Enable custom actions on YouTube', 'YouTube', 'Twitch']],
        ['twitch-options.html', '', ['Enable custom actions on Twitch', 'YouTube', 'Twitch']],
        ['popup.html', 'https://www.youtube.com/', []], ['popup.html', 'https://www.twitch.tv/', []]
    ]) for (const on of [true, false]) {
        const settings = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([key, value]) => [key, typeof value === 'boolean' ? on : value]));
        const page = await openPage(file, { tabUrl, stored: { data: { settings: Object.assign(settings, { settingsMode: 'advanced' }) } } });
        const withoutEffect = [];
        for (const box of page.document.querySelectorAll('input[type="checkbox"]').filter(page.isShown)) {
            const name = (box.closest('label') || box).textContent.trim(), shown = box.checked, was = page.data().settings;
            await page.click(box);
            const is = page.data().settings, changed = Object.keys(is).filter(key => is[key] !== was[key]);
            if (!changed.length) { withoutEffect.push(name); continue; }
            assert.deepEqual([changed.length, was[changed[0]], is[changed[0]]], [1, shown, !shown], file + ': ' + name);
        }
        assert.deepEqual(withoutEffect, others, file + ', all ' + on);
    }
});

test('a number that was corrected or not saved is shown as it is stored', async () => {
    const cases = [
        ['options.html', 'set-speed', 'ytSpeedDefault', '99', 8], ['options.html', 'set-minlen', 'minVideoMinutes', '7.9', 7],
        ['options.html', 'set-maxlen', 'maxVideoMinutes', '7.9', 7],
        ...['set-linelimit', 'set-batchms', 'set-smoothms'].map((id, i) => ['twitch-options.html', id, ['twChatLineLimit', 'twChatBatchMs', 'twSmoothScrollMs'][i], '500', 500]),
        ['twitch-options.html', 'Twitch VOD and clip seek step', 'twSeekStep', '99', 60]
    ];
    for (const [file, name, key, typed, stored] of cases) {
        const page = await openAdvanced(file, {});
        const field = page.$(name) || page.field(name), at = () => [page.data().settings[key], Number(field.value)];
        for (let twice = 0; twice < 2; twice++) {
            await page.fill(field, typed);
            assert.deepEqual(at(), [stored, stored], name);
        }
        if (key === 'twSeekStep') continue;
        page.storage.refusing = 1;
        await page.fill(field, '3');
        assert.deepEqual(at(), [stored, stored], name + ', refused');
    }
});

/* ---- nothing is lost by a click ---------------------------------------------------------------------------- */

test('whatever takes something out of a list can be undone', async () => {
    for (const [file, lists] of [['options.html', YOUTUBE_LISTS], ['twitch-options.html', TWITCH_LISTS]]) {
        const page = await openAdvanced(file, lists);
        const names = page.document.querySelectorAll('button').map(el => el.getAttribute('aria-label')).filter(label => /^(Remove|Unhide) /.test(label));
        assert.equal(names.length, Object.values(lists).flat().length, 'one button an entry');
        for (const name of names) {
            await page.click(name);
            assert.equal(Object.values(pick(page.data(), lists)).flat().length, names.length - 1, name);
            await page.click('Undo: ');
            assert.deepEqual(pick(page.data(), lists), lists, name);
        }
        await page.click(page.$('clear-btn'));
        assert.equal(Object.values(pick(page.data(), lists)).flat().length, 0);
        await page.click('Undo: ');
        assert.deepEqual(pick(page.data(), lists), lists);
    }
});

test('"Remove selected" finds its entries also after a save made somewhere else', async () => {
    const twitch = await openAdvanced('twitch-options.html', TWITCH_LISTS);
    const boxes = ['channel alpha', 'category Slots'].map(name => twitch.field('Select ' + name + ' for bulk removal'));
    for (const box of boxes) await twitch.click(box);
    await saveElsewhere(twitch, { settings: { settingsMode: 'advanced', twVolumeBoost: 2 } });
    assert.ok(boxes.every(box => box.isConnected), 'the lists are not drawn again for the volume of a Twitch tab');
    await twitch.click('Remove selected');
    assert.equal(twitch.$('status').textContent, 'Removed 1 channels and 1 categories.');
    assert.deepEqual(twitch.data().twitchBlockedChannels.map(c => c.login), ['bravo']);
    assert.deepEqual(twitch.data().twitchBlockedCategories.map(c => c.slug), ['chess']);
    await twitch.click('Undo: Removed selected Twitch list entries');
    assert.deepEqual(pick(twitch.data(), TWITCH_LISTS), TWITCH_LISTS);

    const details = Object.fromEntries(YOUTUBE_LISTS.hiddenVideoIds.map(id => [id, { title: 'Title of ' + id, channel: 'Somebody', addedAt: 1 }]));
    const page = await openPage('options.html', { stored: { data: advanced(YOUTUBE_LISTS), ytbHiddenVideoMeta: details } });
    await page.click(page.field('Select video Title of aaaaaaaaaaa for bulk removal'));
    await page.click('Remove selected');
    assert.deepEqual(page.data().hiddenVideoIds, ['bbbbbbbbbbb']);
    assert.deepEqual(Object.keys(page.storage.store.ytbHiddenVideoMeta), ['bbbbbbbbbbb'], 'its title is forgotten too');
});

test('the Twitch page imports as the YouTube page does: it says what went wrong, and a good file can be undone', async () => {
    const page = await openAdvanced('twitch-options.html', TWITCH_LISTS);
    const say = () => page.$('status').textContent;
    await page.choose(page.$('import-file'), 'notes.txt', 'not JSON');
    assert.equal(say(), 'Could not read that file. Is it a valid export?');
    const file = { twitchBlockedChannels: logins('alpha', 'theirs'), twitchBlockedCategories: [{ name: 'Poker', slug: 'poker' }], twitchBlockedTags: ['asmr'] };
    page.storage.refusing = 1;
    await page.choose(page.$('import-file'), 'friend.json', file);
    assert.match(say(), /^Could not save: the disk is full/);
    assert.deepEqual(pick(page.data(), TWITCH_LISTS), TWITCH_LISTS);
    await page.choose(page.$('import-file'), 'friend.json', file);
    assert.equal(say(), 'Imported +2 channels/categories, +1 keywords.');
    assert.deepEqual(page.data().twitchBlockedChannels.map(c => c.login), ['alpha', 'bravo', 'theirs']);
    await page.click('Undo: Imported friend.json');
    assert.deepEqual(pick(page.data(), TWITCH_LISTS), TWITCH_LISTS);
});

test('the popup blocks a channel or a category, and keeps what was typed when it could not', async () => {
    for (const [tabUrl, input, button, say, typed, wrong, done, field] of [
        ['https://www.youtube.com/', 'add-input', 'add-btn', 'status', '@Loud', 'https://www.youtube.com/feed/trending', 'Blocked @Loud', 'blockedChannels'],
        ['https://www.twitch.tv/', 'tw-add-input', 'tw-add-category-btn', 'tw-status', 'Slots', '', 'Blocked category Slots', 'twitchBlockedCategories']
    ]) {
        const popup = await openPage('popup.html', { tabUrl });
        const type = async (text, refused) => {
            popup.$(input).value = text;
            popup.storage.refusing = refused ? 1 : 0;
            await popup.click(popup.$(button));
            return [popup.$(input).value, (popup.data()[field] || []).length, popup.$(say).classList.contains('err')];
        };
        assert.deepEqual(await type(wrong), [wrong, 0, true]);
        assert.ok(popup.$(say).textContent.length > 10, 'and says why');
        assert.deepEqual(await type(typed, true), [typed, 0, true]);
        assert.deepEqual(await type(typed), ['', 1, false]);
        assert.equal(popup.$(say).textContent, done);
        assert.deepEqual(await type(typed), [typed, 1, true], 'blocked already');
    }
});

/* ---- long lists ----------------------------------------------------------------------------------------------- */

test('search, order and pages change what a long list shows, and the pager keeps the focus', async () => {
    const name = i => 'entry' + String(i).padStart(4, '0');
    const all = make => Array.from({ length: 620 }, (_, i) => make(name(i), i));
    const video = id => (id + '__').slice(0, 11);
    for (const [file, list, stored] of [
        ['options.html', 'channel-list', { blockedChannels: all((handle, i) => ({ handle, name: '', channelId: '', addedAt: 1000 + i })) }],
        ['options.html', 'video-list', { hiddenVideoIds: all(video) }],
        ['twitch-options.html', 'channel-list', { twitchBlockedChannels: all((login, i) => ({ login, name: '', addedAt: 1000 + i })) }],
        ['twitch-options.html', 'category-list', { twitchBlockedCategories: all((slug, i) => ({ name: slug, slug, addedAt: 1000 + i })) }]
    ]) {
        const page = await openPage(file, { stored: { data: advanced(stored), ytbHiddenVideoMeta: Object.fromEntries(all((id, i) => [video(id), { addedAt: 1000 + i }])) } });
        const shown = () => page.$(list).querySelectorAll('a').map(el => (/entry\d+/.exec(el.textContent) || [''])[0]);
        const press = async text => {
            const button = page.$(list).querySelectorAll('button').find(el => el.textContent === text);
            button.focus();
            await page.click(button);
            return page.document.activeElement.textContent;
        };
        const where = file + ' ' + list;
        assert.deepEqual([shown().length, shown()[0]], [500, name(0)], where);
        assert.equal(await press('Next'), 'Previous', 'the last page: the button beside it');
        assert.deepEqual([shown().length, shown()[0]], [120, name(500)], where);
        await page.fill(page.$('list-sort'), 'newest');
        assert.deepEqual([shown().length, shown()[0]], [500, name(619)], where);
        await page.fill(page.$('filter-input'), name(61));
        assert.deepEqual(shown(), [name(61)], where);
        await page.fill(page.$('filter-input'), '');
        assert.equal(shown().length, 500, where);
    }
});

test('a list that is drawn again stays where it was scrolled to', async () => {
    for (const [file, stored, remove] of [
        ['options.html', YOUTUBE_LISTS, 'Remove blocked channel @bravo'], ['twitch-options.html', TWITCH_LISTS, 'Remove blocked Twitch channel bravo']
    ]) {
        const page = await openAdvanced(file, stored);
        const list = page.$('channel-list');
        let at = 0, rows = null;                // as in a browser, new rows start at the top
        Object.defineProperty(list, 'scrollTop', { get: () => rows === list.firstChild ? at : 0, set(value) { at = value; rows = list.firstChild; } });
        list.scrollTop = 120;
        const before = list.firstChild;
        await page.click(remove);
        assert.notEqual(list.firstChild, before);
        assert.equal(list.scrollTop, 120, file);
    }
});

/* ---- shortcuts, profiles, presets and the history --------------------------------------------------------------- */

test('"Restore defaults" also drops a shortcut that was typed and not saved', async () => {
    const page = await openAdvanced('options.html');
    const fields = page.document.querySelectorAll('.ytb-binding-row input'), defaults = fields.map(el => el.value);
    fields[0].focus();
    await page.press('q', { altKey: true });
    await page.click('Restore defaults');
    assert.deepEqual(page.document.querySelectorAll('.ytb-binding-row input').map(el => el.value), defaults);
});

test('a new profile is the one that is edited, reset and deleted next, and the fields show what is stored', async () => {
    const page = await openAdvanced('options.html');
    const stored = () => page.data().playbackProfiles.map(p => [p.id, p.speed].join(':')).join(' ');
    const fields = () => ['Playback profile', 'Name', 'Speed'].map(name => String(page.field(name).value));
    await page.fill('New profile name', 'Night');
    await page.click('Add profile');
    assert.deepEqual(fields(), ['night', 'Night', '']);
    for (let twice = 0; twice < 2; twice++) {
        await page.fill('Name', '  Late night ');
        await page.fill('Speed', '1.5');
        await page.click('Save profile');
        assert.deepEqual([stored(), ...fields()], ['default: night:1.5', 'night', 'Late night', '1.5']);
    }
    await page.fill('Speed', '2');
    await page.click('Reset values');
    assert.deepEqual([stored(), ...fields()], ['default: night:', 'night', 'Late night', '']);
    await page.fill('Speed', '3');          // typed only: the stored one is empty already
    await page.click('Reset values');
    assert.equal(fields()[2], '');
    await page.click('Duplicate');
    assert.equal(fields()[0], 'late-night-copy');
    await page.click('Delete profile');
    assert.deepEqual([stored(), fields()[0]], ['default: night:', 'default']);
});

test('channel rules are shown as they were stored', async () => {
    const page = await openAdvanced('options.html');
    const rules = page.document.querySelector('textarea');
    for (let twice = 0; twice < 2; twice++) {
        await page.fill(rules, '\n  https://www.youtube.com/@Alpha   =   default  \n');
        await page.click('Save channel rules');
        assert.equal(rules.value, 'handle:alpha = default');
    }
});

test('the focus stays in the presets and in the history when an entry goes', async () => {
    const page = await openAdvanced('options.html', {
        blockedKeywords: ['one', 'two', 'three'],
        settingsPresets: ['A', 'B', 'C'].map(name => ({ id: name, name, settings: { enabled: true }, updatedAt: 1 }))
    });
    const press = async name => {
        const button = page.button(name);
        button.focus();
        await page.click(button);
        return page.document.activeElement.getAttribute('aria-label') || page.document.activeElement.textContent;
    };
    assert.equal(await press('Delete preset B'), 'Delete preset C');
    assert.equal(await press('Undo: Deleted settings preset B'), 'Copy redacted diagnostics', 'the history is empty again');
    for (const word of ['one', 'two']) await page.click('Remove keyword ' + word);
    assert.equal(await press('Undo: Removed a YouTube title keyword'), 'Undo: Removed a YouTube title keyword');
});

test('a full reset keeps the history from before it, and does not promise an undo that is not there', async () => {
    const page = await openAdvanced('options.html', { blockedKeywords: ['one', 'two'] });
    await page.click('Remove keyword one');
    await page.click('Reset all configuration');
    const message = on => on.section('Data, backup and reset').querySelector('.status').textContent;
    assert.match(message(page), /You can undo this below/);
    await page.fill('Search settings', 'recent actions');
    for (const undo of ['Undo: Reset all configuration', 'Undo: Removed a YouTube title keyword']) await page.click(undo);
    assert.deepEqual(page.data().blockedKeywords.slice().sort(), ['one', 'two']);

    const large = await openAdvanced('options.html', { hiddenVideoIds: Array.from({ length: 30000 }, (_, i) => 'v' + String(i).padStart(10, '0')) });
    await large.click('Reset all configuration');
    assert.deepEqual(large.data().hiddenVideoIds, []);
    assert.match(message(large), /too big to undo below/);
});

test('an undo that has run out says so and changes nothing', async () => {
    const page = await openAdvanced('options.html', { blockedKeywords: ['one', 'two'] });
    await page.click('Remove keyword one');
    const undo = page.button('Undo: Removed a YouTube title keyword');
    await page.clock.advance(8 * 86400000);
    await page.click(undo);
    assert.deepEqual(page.data().blockedKeywords, ['two']);
    assert.equal(page.section('Diagnostics and recent actions').querySelector('.status').textContent, 'That action can no longer be undone.');
});

/* ---- odd addresses and files ------------------------------------------------------------------------------------- */

test('an address with a bare percent sign is taken as it is written', async () => {
    for (const [file, input, button, address, field, name, saved] of [
        ['options.html', 'add-input', 'add-btn', 'https://www.youtube.com/@50%off', 'blockedChannels', 'handle', '50%off'],
        ['twitch-options.html', 'cat-input', 'cat-btn', 'https://www.twitch.tv/directory/category/100%-orange', 'twitchBlockedCategories', 'slug', '100%-orange']
    ]) {
        const page = await openAdvanced(file);
        await page.fill(page.$(input), address);
        await page.click(page.$(button));
        assert.deepEqual((page.data()[field] || []).map(entry => entry[name]), [saved]);
    }
});

test('an import adds every entry once, in the form the pages compare with, to every list', async () => {
    const page = await openAdvanced('options.html', { sbWhitelist: channels('good'), twitchChatBlockUsers: ['known'] });
    await page.choose(page.$('import-file'), 'friend.json', {
        blockedChannels: channels('loud', 'loud'), sbWhitelist: channels('good', 'calm'),
        twitchBlockedCategories: [{ name: 'Just Chatting', slug: 'Just-Chatting' }], twitchChatBlockUsers: ['@SomeBot', '@', 'known']
    });
    const { blockedChannels, sbWhitelist, twitchBlockedCategories, twitchChatBlockUsers } = page.data();
    assert.deepEqual([blockedChannels, sbWhitelist].map(list => list.map(c => c.handle).join()), ['loud', 'good,calm']);
    assert.deepEqual([twitchBlockedCategories[0].slug, twitchChatBlockUsers.join()], ['just-chatting', 'known,somebot']);
});

test('"Bindings saved." goes when a shortcut is changed again', async () => {
    const page = await openAdvanced('options.html');
    const note = page.section('Input actions').querySelector('.status');
    const change = async (i, key) => {
        page.document.querySelectorAll('.ytb-binding-row input')[i].focus();
        await page.press(key, { altKey: true });
    };
    await change(0, 'q');
    await page.click('Save bindings');
    assert.equal(note.textContent, 'Bindings saved.');
    await change(1, 'w');
    assert.equal(note.textContent, '', 'this one is not saved');
});
