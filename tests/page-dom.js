/* eslint-env node */
'use strict';

// What the page tests share: mini-dom.js with events (capture and bubble),
// focus, form values and mutation observers, a clock moved by hand, and a
// storage.local that several tabs can share.

// A copy of its own: what is added to the elements below must not reach the
// tests that use mini-dom.js directly in the same process.
const DOM = require.resolve('./mini-dom.js');
const cached = require.cache[DOM];
delete require.cache[DOM];
const { MiniElement, MiniText, MiniFragment, h, createDocument: createMiniDocument } = require(DOM);
if (cached) require.cache[DOM] = cached;
else delete require.cache[DOM];

const MiniNode = Object.getPrototypeOf(MiniElement);
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/* ---- clock ---------------------------------------------------------------- */

function makeClock(start = 1766480000000) {
    let now = start;
    let seq = 0;
    const timers = new Map();
    const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
    class FakeDate extends Date {
        constructor(...args) { if (args.length) super(...args); else super(now); }
        static now() { return now; }
    }
    const later = (fn, delay, every) => {
        timers.set(++seq, { at: now + Math.max(0, delay || 0), fn, every });
        return seq;
    };
    return {
        Date: FakeDate,
        now: () => now,
        flush,
        setTimeout: (fn, delay) => later(fn, delay),
        setInterval: (fn, delay) => later(fn, delay, delay),
        clearTimeout(id) { timers.delete(id); },
        clearInterval(id) { timers.delete(id); },
        // Runs what is due in order of time, settling promises in between.
        async advance(ms) {
            const end = now + ms;
            await flush();
            for (;;) {
                let due = null;
                for (const [id, timer] of timers) if (timer.at <= end && (!due || timer.at < due.timer.at)) due = { id, timer };
                if (!due) break;
                now = Math.max(now, due.timer.at);
                if (due.timer.every) due.timer.at = now + due.timer.every;
                else timers.delete(due.id);
                due.timer.fn();
                await flush();
            }
            now = end;
            await flush();
        }
    };
}

/* ---- events ----------------------------------------------------------------- */

class FakeEvent {
    constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
        this.bubbles = init.bubbles !== undefined ? init.bubbles : true;
        this.defaultPrevented = false;
        this.stopped = false;
        this.stoppedNow = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; this.stoppedNow = true; }
}

const listeners = new WeakMap();
const listenersOf = node => {
    if (!listeners.has(node)) listeners.set(node, []);
    return listeners.get(node);
};
const isCapture = opts => opts === true || !!(opts && opts.capture);

function listen(node, type, fn, opts) {
    const capture = isCapture(opts);
    const list = listenersOf(node);
    if (!list.some(l => l.type === type && l.fn === fn && l.capture === capture)) {
        list.push({ type, fn, capture, once: !!(opts && opts.once) });
    }
}

function unlisten(node, type, fn, opts) {
    const list = listenersOf(node);
    const i = list.findIndex(l => l.type === type && l.fn === fn && l.capture === isCapture(opts));
    if (i >= 0) list.splice(i, 1);
}

function dispatch(target, event) {
    if (!event.target) event.target = target;
    const chain = [];
    for (let node = target; node; node = node.parentNode) chain.push(node);
    const top = chain[chain.length - 1];
    if (top.ownerPage) chain.push(top.ownerPage);
    const run = (node, capture) => {
        for (const l of listenersOf(node).slice()) {
            if (event.stoppedNow) return;
            if (l.type !== event.type || l.capture !== capture) continue;
            if (l.once) unlisten(node, l.type, l.fn, l.capture);
            event.currentTarget = node;
            l.fn.call(node, event);
        }
    };
    for (const node of chain.slice().reverse()) {
        if (event.stopped) return event;
        run(node, true);
    }
    for (const node of chain) {
        if (event.stopped) return event;
        run(node, false);
        if (!event.bubbles) break;
    }
    return event;
}

/* ---- mutations ---------------------------------------------------------------- */

const observers = new Set();
class MutationObserver {
    constructor(fn) { this.fn = fn; this.queue = []; this.root = null; }
    observe(root) { this.root = root; observers.add(this); }
    disconnect() { this.root = null; this.queue = []; observers.delete(this); }
    takeRecords() { return this.queue.splice(0); }
}

function changed(target, addedNodes, removedNodes) {
    for (const observer of observers) {
        if (!observer.root.contains(target)) continue;
        observer.queue.push({ type: 'childList', target, addedNodes, removedNodes });
        if (observer.queue.length > 1) continue;
        Promise.resolve().then(() => {
            const records = observer.takeRecords();
            if (records.length) observer.fn(records, observer);
        });
    }
}

/* ---- what the mini DOM lacks ------------------------------------------------------ */

const rootOf = node => { while (node.parentNode) node = node.parentNode; return node; };
const { insertBefore, removeChild } = MiniNode.prototype;

Object.assign(MiniNode.prototype, {
    contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; },
    insertBefore(node, ref) {
        const nodes = node.nodeType === 11 ? node.childNodes.slice() : [node];
        insertBefore.call(this, node, ref || null);
        if (nodes.length) changed(this, nodes, []);
        return node;
    },
    appendChild(node) { return this.insertBefore(node, null); },
    // A browser throws here, and React relies on it.
    removeChild(node) {
        if (node.parentNode !== this) throw Object.assign(new Error('not a child of this node'), { name: 'NotFoundError' });
        const page = rootOf(this).ownerPage;
        removeChild.call(this, node);
        if (page && page.activeElement && node.nodeType === 1 && node.contains(page.activeElement)) page.activeElement = page.body;
        changed(this, [], [node]);
        return node;
    },
    prepend(...nodes) { insertAll(this, nodes, this.firstChild); },
    before(...nodes) { insertAll(this.parentNode, nodes, this); },
    after(...nodes) { insertAll(this.parentNode, nodes, this.nextSibling); }
});

function insertAll(parent, nodes, ref) {
    for (const node of nodes) parent.insertBefore(typeof node === 'object' ? node : new MiniText(node), ref);
}

const siblings = (el, elementsOnly) => el.parentNode
    ? el.parentNode.childNodes.filter(n => !elementsOnly || n.nodeType === 1) : [];
Object.defineProperties(MiniNode.prototype, {
    ownerDocument: { get() { return rootOf(this).ownerPage || null; } },
    isConnected: { get() { return !!rootOf(this).ownerPage; } },
    nextSibling: { get() { const all = siblings(this); return all[all.indexOf(this) + 1] || null; } }
});

const reflected = attr => ({ get() { return this.getAttribute(attr) || ''; }, set(value) { this.setAttribute(attr, value); } });
Object.defineProperties(MiniElement.prototype, {
    offsetWidth: { get: () => 1 },
    offsetParent: { get() { return this.rendered === false ? null : this.parentNode; } },
    previousElementSibling: { get() { const all = siblings(this, true); return all[all.indexOf(this) - 1] || null; } },
    nodeName: { get() { return this.tagName; } },
    hidden: {
        get() { return this.hasAttribute('hidden'); },
        set(on) { if (on) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    },
    options: { get() { return this.querySelectorAll('option'); } },
    checked: {
        get() { return this.ticked != null ? this.ticked : this.hasAttribute('checked'); },
        set(on) { this.ticked = !!on; }
    },
    value: {
        get() {
            if (this.localName === 'select') {
                const options = this.options;
                const chosen = options.find(o => o.selected) || (options.includes(this.unset) ? null : options[0]);
                return chosen ? chosen.value : '';
            }
            return this.typed != null ? this.typed : this.getAttribute('value') || '';
        },
        set(value) {
            if (this.localName === 'select') {
                const options = this.options;
                options.forEach(o => { o.selected = o.value === String(value); });
                // A value that is not on offer leaves nothing chosen, until the options change.
                this.unset = options.some(o => o.selected) ? null : options[0];
            } else if (this.localName === 'option') this.setAttribute('value', value);
            else if (this.type === 'number' && !/^-?(\d+\.?\d*|\.\d+)$/.test(String(value))) this.typed = '';
            else this.typed = value == null ? '' : String(value);
        }
    },
    tabIndex: {
        get() {
            const own = this.getAttribute('tabindex');
            return own != null ? Number(own) : /^(a|button|input|select|textarea)$/.test(this.localName) ? 0 : -1;
        },
        set(value) { this.setAttribute('tabindex', value); }
    },
    // How often a script wrote the text: a live region is read out each time.
    textContent: {
        get() { return this.childNodes.map(node => node.textContent).join(''); },
        set(value) {
            this.childNodes.slice().forEach(node => this.removeChild(node));
            this.textWrites = (this.textWrites || 0) + 1;
            if (value != null && value !== '') this.appendChild(new MiniText(value));
        }
    },
    ...Object.fromEntries(['name', 'type', 'placeholder', 'href', 'rel', 'target', 'download', 'content', 'min', 'max', 'step']
        .map(p => [p, reflected(p)])),
    htmlFor: reflected('for')
});
Object.assign(MiniElement.prototype, {
    addEventListener(type, fn, opts) { listen(this, type, fn, opts); },
    removeEventListener(type, fn, opts) { unlisten(this, type, fn, opts); },
    dispatchEvent(event) {
        return !dispatch(this, event instanceof FakeEvent ? event : new FakeEvent(event.type, event)).defaultPrevented;
    },
    click() {
        this.clicks = (this.clicks || 0) + 1;
        if (this.disabled) return;
        const box = this.localName === 'input' && this.type === 'checkbox';
        if (box) this.checked = !this.checked;
        const event = dispatch(this, new FakeEvent('click', { button: 0, detail: 0, isTrusted: false }));
        if (box && event.defaultPrevented) this.checked = !this.checked;
        else if (box) dispatch(this, new FakeEvent('change'));
    },
    focus() { const page = rootOf(this).ownerPage; if (page && !this.disabled) page.activeElement = this; },
    blur() { const page = rootOf(this).ownerPage; if (page && page.activeElement === this) page.activeElement = page.body; },
    scrollIntoView() { this.scrolledIntoView = (this.scrolledIntoView || 0) + 1; }
});

function createDocument(...body) {
    const document = createMiniDocument(...body);
    document.documentElement.ownerPage = document;
    return Object.assign(document, {
        hidden: false,
        activeElement: document.body,
        addEventListener: (type, fn, opts) => listen(document, type, fn, opts),
        removeEventListener: (type, fn, opts) => unlisten(document, type, fn, opts),
        dispatchEvent: event => !dispatch(document, event instanceof FakeEvent ? event : new FakeEvent(event.type, event)).defaultPrevented,
        createElementNS: (ns, tag) => new MiniElement(tag),
        execCommand: () => true
    });
}

/* ---- storage ------------------------------------------------------------------------- */

// storage.local as every tab sees it: a write reaches all of them.
function sharedStorage(initial) {
    const store = copy(initial || {});
    const waiting = [];
    const storage = {
        store,
        writes: [],             // the keys of each write
        failing: 0,             // how many of the next reads fail
        refusing: 0,            // how many of the next writes fail
        latency: null,          // () => Promise, for a slow disk
        onChanged: {
            addListener: fn => waiting.push(fn),
            removeListener(fn) { const i = waiting.indexOf(fn); if (i >= 0) waiting.splice(i, 1); }
        },
        async get(keys) {
            if (storage.latency) await storage.latency();
            if (storage.failing > 0) { storage.failing--; throw new Error('storage is not ready'); }
            const list = keys == null ? Object.keys(store) : [].concat(keys);
            return Object.fromEntries(list.filter(key => key in store).map(key => [key, copy(store[key])]));
        },
        async set(items) {
            const plain = copy(items);
            if (storage.latency) await storage.latency();
            if (storage.refusing > 0) { storage.refusing--; throw new Error('the disk is full'); }
            storage.writes.push(Object.keys(plain));
            const changes = {};
            for (const [key, value] of Object.entries(plain)) {
                changes[key] = { oldValue: store[key], newValue: value };
                store[key] = value;
            }
            if (storage.latency) await storage.latency();
            for (const fn of waiting.slice()) fn(copy(changes), 'local');
        },
        async remove(keys) {
            const changes = {};
            for (const key of [].concat(keys)) {
                if (key in store) changes[key] = { oldValue: store[key] };
                delete store[key];
            }
            for (const fn of waiting.slice()) fn(copy(changes), 'local');
        }
    };
    return storage;
}

module.exports = {
    MiniElement, MiniText, MiniFragment, MutationObserver, FakeEvent,
    h, copy, createDocument, dispatch, listen, unlisten, makeClock, sharedStorage
};
