/* eslint-env node */
'use strict';

// The popup and both settings pages as a browser opens them: the real HTML,
// its scripts in order, and the style rules that hide things, on the shared
// test page (page-dom.js).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MiniElement, MiniText, FakeEvent, copy, createDocument, dispatch, listen, makeClock, sharedStorage } = require('./page-dom.js');

const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');

/* ---- HTML ------------------------------------------------------------------- */

const VOID = new Set(['meta', 'link', 'img', 'input', 'br', 'hr']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };
const decode = text => text.replace(/&(\w+);/g, (all, name) => ENTITIES[name] || all);
const TOKEN = /<!--[^]*?-->|<![^>]*>|<\/([\w-]+)\s*>|<([\w-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+/g;
const ATTRIBUTE = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

function parseHTML(html) {
    const root = new MiniElement('root');
    const open = [root];
    TOKEN.lastIndex = 0;
    for (let m; (m = TOKEN.exec(html));) {
        const parent = open[open.length - 1];
        if (m[1]) {
            if (parent.localName !== m[1].toLowerCase()) throw new Error('</' + m[1] + '> closes <' + parent.localName + '>');
            open.pop();
        } else if (m[2]) {
            const el = new MiniElement(m[2]);
            for (const [, name, double, single] of m[3].matchAll(ATTRIBUTE)) el.setAttribute(name, decode(double || single || ''));
            parent.appendChild(el);
            if (el.localName === 'script' || el.localName === 'style') {
                const end = html.indexOf('</' + el.localName, TOKEN.lastIndex);
                el.appendChild(new MiniText(html.slice(TOKEN.lastIndex, end)));
                TOKEN.lastIndex = html.indexOf('>', end) + 1;
            } else if (!VOID.has(el.localName)) open.push(el);
        } else if (m[0][0] !== '<') parent.appendChild(new MiniText(decode(m[0])));
    }
    if (open.length > 1) throw new Error('<' + open[open.length - 1].localName + '> is never closed');
    return root.querySelector('html');
}

/* ---- what the styles hide ------------------------------------------------------ */

function hidingSelectors(css) {
    css = css.replace(/\/\*[^]*?\*\//g, '');
    const selectors = [];
    for (let i = 0; i < css.length;) {
        const start = css.indexOf('{', i);
        if (start < 0) break;
        let depth = 1, end = start + 1;
        while (depth) { depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0; end++; }
        const head = css.slice(i, start).trim();
        if (head[0] !== '@' && /display:\s*none/.test(css.slice(start, end))) selectors.push(head);
        i = end;
    }
    return selectors;
}

/* ---- a page ------------------------------------------------------------------------ */

// options: stored (storage.local) or storage, hash, localStorage (a Map), os,
// confirm (the answer), tabUrl, clock
async function openPage(file, options = {}) {
    const clock = options.clock || makeClock();
    const storage = options.storage || sharedStorage(options.stored);
    const kept = options.localStorage || new Map();
    const document = createDocument();
    const html = parseHTML(source(file));
    document.documentElement.replaceChildren(...html.childNodes);
    document.head = document.querySelector('head');
    document.activeElement = document.body = document.querySelector('body');
    document.readyState = 'loading';

    const downloads = [], confirms = [], clipboard = [], openedTabs = [];
    const page = { closed: 0, optionsOpened: 0 };
    const context = {
        document, console: Object.assign({}, console, { warn() {} }), Date: clock.Date, crypto: globalThis.crypto, TextEncoder,
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        location: { pathname: '/src/' + file, hash: options.hash || '' },
        localStorage: { getItem: key => kept.has(key) ? kept.get(key) : null, setItem: (key, value) => kept.set(key, String(value)) },
        confirm(question) { confirms.push(question); return options.confirm !== false; },
        close() { page.closed++; },
        addEventListener: (type, fn) => listen(context, type, fn), removeEventListener() {},
        navigator: { clipboard: { writeText: async text => { clipboard.push(text); } } },
        Blob: class { constructor(parts) { this.text = parts.join(''); } },
        URL: Object.assign(class extends URL {}, {
            createObjectURL(blob) { downloads.push(JSON.parse(blob.text)); return 'blob:x'; }, revokeObjectURL() {}
        }),
        FileReader: class { readAsText(chosen) { this.result = chosen.text; clock.setTimeout(() => this.onload(), 0); } },
        browser: {
            storage: { local: storage, onChanged: storage.onChanged },
            runtime: {
                id: 'enhancer@test', getManifest: () => ({ version: '9.9.9' }), getURL: name => 'moz-extension://enhancer/' + name,
                openOptionsPage() { page.optionsOpened++; }, getPlatformInfo: async () => ({ os: options.os || 'win' })
            },
            tabs: {
                query: async () => [{ url: options.tabUrl || 'https://www.youtube.com/' }],
                create: async tab => { openedTabs.push(tab); }
            }
        }
    };
    context.window = context.self = context;
    vm.createContext(context);
    for (const script of document.querySelectorAll('script')) {
        if (script.type !== 'module') vm.runInContext(source(script.src), context, { filename: script.src });
    }
    document.readyState = 'interactive';
    dispatch(document, new FakeEvent('DOMContentLoaded'));
    await clock.advance(100);
    document.readyState = 'complete';

    const styles = document.querySelectorAll('link[rel="stylesheet"]').map(link => source(link.href))
        .concat(document.querySelectorAll('style').map(style => style.textContent));
    const hiding = styles.flatMap(hidingSelectors).join(',');
    const isShown = el => {
        for (let node = el; node && node.nodeType === 1; node = node.parentElement) if (node.matches(hiding)) return false;
        return true;
    };
    const nameOf = el => (el.getAttribute('aria-label') || (el.closest('label') || el).textContent || el.placeholder || '').trim();
    const named = (selector, name) => {
        const all = document.querySelectorAll(selector).filter(isShown);
        const hit = all.find(el => nameOf(el) === name) || all.find(el => nameOf(el).startsWith(name)) || all.find(el => el.placeholder === name);
        if (!hit) throw new Error('no ' + selector + ' "' + name + '" to see');
        return hit;
    };
    return Object.assign(page, {
        document, storage, clock, downloads, confirms, clipboard, openedTabs, kept, YTB: vm.runInContext('YTB', context), isShown,
        $: id => document.getElementById(id),
        data: () => storage.store.data || {},
        button: name => named('button', name),
        field: name => named('input, select, textarea', name),
        section: title => document.querySelectorAll('.ytb-settings-section').find(el => el.dataset.ytbTitle === title),
        settle: () => clock.advance(100),
        async click(el) { (typeof el === 'string' ? page.button(el) : el).click(); await clock.advance(100); },
        // As a person fills a field in and leaves it.
        async fill(el, value) {
            el = typeof el === 'string' ? page.field(el) : el;
            el.value = value;
            for (const type of ['input', 'change']) dispatch(el, new FakeEvent(type));
            await clock.advance(100);
        },
        async choose(input, name, content) {
            input.files = [{ name, text: typeof content === 'string' ? content : JSON.stringify(content) }];
            dispatch(input, new FakeEvent('change'));
            await clock.advance(100);
        },
        // A key on the focused element. Tab goes on to the next field, unless the page keeps it.
        async press(key, modifiers) {
            const el = document.activeElement;
            const event = dispatch(el, new FakeEvent('keydown', Object.assign(
                { key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, modifiers)));
            if (key === 'Tab' && !event.defaultPrevented) {
                const stops = document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')
                    .filter(e => e.tabIndex >= 0 && !e.disabled && isShown(e));
                (stops[stops.indexOf(el) + 1] || document.body).focus();
            }
            await clock.advance(100);
            return event;
        }
    });
}

module.exports = { openPage, hidingSelectors, source, copy, sharedStorage, makeClock };
