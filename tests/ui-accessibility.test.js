'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
let passed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log('ok - ' + name); }
    catch (error) { console.error('not ok - ' + name); throw error; }
}

test('popup tabs expose the complete ARIA relationship', () => {
    const html = read('src/popup.html');
    assert.match(html, /role="tablist"[^>]+aria-label=/);
    assert.match(html, /id="tab-youtube"[^>]+role="tab"[^>]+aria-controls="panel-youtube"[^>]+aria-selected=/);
    assert.match(html, /id="tab-twitch"[^>]+role="tab"[^>]+aria-controls="panel-twitch"[^>]+aria-selected=/);
    assert.match(html, /id="panel-youtube"[^>]+role="tabpanel"[^>]+aria-labelledby="tab-youtube"/);
    assert.match(html, /id="panel-twitch"[^>]+role="tabpanel"[^>]+aria-labelledby="tab-twitch"/);
});

test('popup tabs support arrow, home and end keyboard navigation', () => {
    const script = read('src/popup.js');
    assert.match(script, /ArrowLeft/);
    assert.match(script, /ArrowRight/);
    assert.match(script, /Home/);
    assert.match(script, /End/);
    assert.match(script, /aria-selected/);
    assert.match(script, /\.focus\(\)/);
});

test('onboarding privacy copy does not claim all network access is absent', () => {
    const html = read('src/onboarding.html');
    assert.doesNotMatch(html, /nothing is collected or sent anywhere/i);
    assert.match(html, /BTTV/i);
    assert.match(html, /browser sync/i);
    assert.match(html, /no custom (?:enhancer )?backend/i);
});

test('shared UI honours system theme, focus and forced colours', () => {
    const css = read('src/ui.css');
    assert.match(css, /data-theme="light"/);
    assert.match(css, /data-theme="dark"/);
    assert.match(css, /prefers-color-scheme:\s*light/);
    assert.match(css, /:focus-visible/);
    assert.match(css, /forced-colors:\s*active/);
});

test('both full settings pages load the progressive settings layer', () => {
    for (const file of ['src/options.html', 'src/twitch-options.html']) {
        const html = read(file);
        assert.match(html, /settings-enhancements\.css/);
        assert.match(html, /settings-enhancements\.js/);
        assert.ok(html.indexOf('feature-core.js') < html.indexOf('common.js'));
        assert.ok(html.indexOf('common.js') < html.indexOf('settings-enhancements.js'));
    }
});

test('shared settings API and dynamic sections are integrated', () => {
    assert.match(read('src/common.js'), /globalThis\.YTB\s*=\s*YTB/);
    const script = read('src/settings-enhancements.js');
    assert.match(script, /#ytb-enhancements-root > \.section/);
    assert.doesNotMatch(script, /aria-controls': id \+ '-content'/);
});

test('large list managers expose sorting and bounded paging', () => {
    for (const [htmlFile, scriptFile] of [
        ['src/options.html', 'src/options.js'],
        ['src/twitch-options.html', 'src/twitch-options.js']
    ]) {
        assert.match(read(htmlFile), /id="list-sort"/);
        const script = read(scriptFile);
        assert.match(script, /const PAGE_SIZE = 500/);
        assert.match(script, /function appendPager/);
        assert.match(script, /listPages/);
    }
});

test('destructive list managers retain bounded undo snapshots', () => {
    for (const file of ['src/options.js', 'src/twitch-options.js']) {
        const script = read(file);
        assert.match(script, /addRecentAction/);
        assert.match(script, /type: 'list-removal'/);
        assert.match(script, /snapshotKeys/);
    }
    assert.match(read('src/youtube-workspace.js'), /type: 'collection-change'/);
    assert.match(read('src/twitch-experience.js'), /type: 'sidebar-change'/);
});

test('new settings and option helper text is never below twelve pixels', () => {
    assert.doesNotMatch(read('src/settings-enhancements.css'), /font(?:-size)?:\s*(?:10|11)px/);
    assert.doesNotMatch(read('src/ui.css'), /font(?:-size)?:\s*(?:10|11)px/);
    assert.doesNotMatch(read('src/options.html'), /font-size:\s*(?:10|11)px/);
    assert.doesNotMatch(read('src/twitch-options.html'), /font-size:\s*(?:10|11)px/);
});
test('every Ko-fi link has a Chrome Web Store rating link beside it, both opening safely', () => {
    for (const file of ['src/popup.html', 'src/options.html', 'src/twitch-options.html', 'src/onboarding.html']) {
        const html = read(file);
        assert.match(html, /class="support-links">\s*<a class="rate" href="https:\/\/chromewebstore\.google\.com\/detail\/youtubetwitch-enhancer\/iiacpabbnbggfpmpkbbaiffeegejphff" target="_blank" rel="noopener">/, file);
        assert.match(html, /<a class="kofi" href="https:\/\/ko-fi\.com\/carcer7378" target="_blank" rel="noopener">/, file);
    }
});
test('legacy speed listeners defer to enabled configurable bindings', () => {
    assert.match(read('src/content.js'), /sharedInputActionsEnabled[\s\S]+ytSpeedHotkeys/);
    assert.match(read('src/twitch.js'), /sharedInputActionsEnabled[\s\S]+twSpeedHotkeys/);
    assert.match(read('src/settings-enhancements.js'), /hasSpeedBinding/);
});

/* ---- colours (WCAG 2: 4.5 for text, 3 for the edge of a field) ---- */

// The custom properties of the first rule with exactly this selector.
function palette(css, selector) {
    const start = css.indexOf(selector + ' {');
    assert.ok(start >= 0, 'no rule for ' + selector);
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)]
        .map(([, name, value]) => [name, (value.match(/#[0-9a-f]{3,6}\b/i) || [value])[0]]));
}
const channels = hex => (hex.length === 4 ? [...hex.slice(1)].map(c => c + c) : hex.slice(1).match(/../g)).map(c => parseInt(c, 16));
function contrast(first, second) {
    const [light, dark] = [first, second].map(color => {
        const [r, g, b] = channels(color).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }).sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
}
const darker = (color, part) => '#' + channels(color).map(v => Math.round(v * part).toString(16).padStart(2, '0')).join('');

test('colours of the settings pages and the popup can be read in both themes', () => {
    const ui = read('src/ui.css'), twitch = read('src/twitch-options.html');
    const dark = palette(ui, ':root'), light = Object.assign({}, dark, palette(ui, ':root[data-theme="light"]'));
    const system = ':root:not([data-theme]), :root[data-theme="system"]';
    assert.deepEqual(palette(ui, ':root[data-theme="dark"]'), Object.fromEntries(Object.entries(dark).filter(([name]) => name !== 'danger')));
    assert.deepEqual(palette(ui, system), palette(ui, ':root[data-theme="light"]'), 'the system theme is one of the two');
    assert.deepEqual(palette(twitch, system), palette(twitch, ':root[data-theme="light"]'));
    for (const [name, own] of Object.entries({
        'YouTube dark': dark, 'YouTube light': light,
        'Twitch dark': Object.assign({}, dark, palette(twitch, ':root, :root[data-theme]')),
        'Twitch light': Object.assign({}, light, palette(twitch, ':root[data-theme="light"]'))
    })) {
        const c = Object.assign({ hover: darker(own['accent-fill'], 0.85) }, own);
        if (!c.danger.startsWith('#')) c.danger = c.accent;     // var(--accent)
        for (const [front, back, least] of [
            [c.text, c.bg, 4.5], [c.muted, c.bg, 4.5], [c.muted, c['panel-2'], 4.5], [c['accent-2'], c.bg, 4.5],
            [c['accent-2'], c['panel-2'], 4.5], [c.danger, c.bg, 4.5], [c.danger, c['panel-2'], 4.5], [c.ok, c.bg, 4.5],
            ['#ffffff', c['accent-fill'], 4.5], ['#ffffff', darker(c['accent-fill'], 0.85), 4.5], [c.bg, c.ok, 4.5],
            [c['field-border'], c.bg, 3]
        ]) assert.ok(contrast(front, back) >= least, name + ': ' + front + ' on ' + back + ' is ' + contrast(front, back).toFixed(2));
    }
    assert.match(ui, /button\.primary:hover \{ background: color-mix\(in srgb, var\(--accent-fill\) 85%, black\)/);
});

test('colours of the panels on YouTube can be read in both themes', () => {
    const css = read('src/youtube-workspace.css');
    const light = palette(css, ':root');
    const dark = Object.assign({}, light, palette(css, 'html[dark], html[dark-theme], html[data-theme="dark"]'));
    for (const [name, c] of [['light', light], ['dark', dark]]) {
        for (const front of ['text', 'muted', 'accent', 'danger', 'success']) {
            assert.ok(contrast(c['ytb-yw-' + front], c['ytb-yw-bg']) >= 4.5, name + ' ' + front);
        }
    }
});

test('a message that has faded away leaves no button to press', () => {
    assert.match(read('src/content.css'), /#ytb-toast:not\(\.ytb-show\) \.ytb-undo,\s*#ytb-sb-notice:not\(\.ytb-show\) button \{\s*visibility: hidden;/);
    assert.match(read('src/twitch.css'), /#ytbtw-toast:not\(\.ytbtw-show\) \.ytbtw-undo \{\s*visibility: hidden;/);
});

console.log('ui-accessibility: ' + passed + ' tests passed');
