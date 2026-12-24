/* ==================================================================
 * Twitch side of the extension — content script for www.twitch.tv
 * (and clips.twitch.tv, where it only records freshly-created clips).
 *
 * Responsibilities:
 *   - Hide stream/category cards for blocked channels, blocked
 *     categories and blocked title keywords (front page shelves,
 *     directory grids, side nav)                                  [lists]
 *   - Hide + pause the front-page auto-playing carousel           [setting]
 *   - Auto-click the channel-points "Claim Bonus" button          [setting]
 *   - Visually hide the chat column (kept in the DOM so points
 *     keep accruing and claiming keeps working)                   [setting]
 *   - On-player Clip button + "share last clip to chat"           [setting]
 *   - Pin new streams to source quality via Twitch's own
 *     localStorage flags                                          [setting]
 *   - Hide extension overlays/dock on the player                  [setting]
 *
 * State lives in browser.storage.local under the key "data",
 * shared with the popup / options pages (see common.js).
 *
 * Selector notes (verified live 2026-07): stream cards are <article>
 * elements whose grid cell is the nearest `.tw-tower > *` ancestor;
 * the carousel is [data-a-target="front-page-carousel"]; the clip
 * button lost its data-a-target and is matched by its aria-label;
 * quality is pinned with localStorage "video-quality-highest-available"
 * + a fresh "s-qs-ts" timestamp; chat text is inserted through the
 * Slate editor found on the chat input's React fiber (synthetic
 * paste/beforeinput events are ignored by Slate). Chromium content
 * scripts cannot see page-world objects like the fiber, so that work
 * is relayed to src/page-twitch.js (a MAIN-world script) by
 * postMessage — see the "page bridge" helpers below.
 * ================================================================== */
(function () {
    'use strict';

    const api = (typeof browser !== 'undefined') ? browser : chrome;
    const STORAGE_KEY = 'data';
    const IS_CLIPS_HOST = location.hostname === 'clips.twitch.tv';
    const IS_MOBILE = location.hostname === 'm.twitch.tv';

    // Same orphaned-instance guard as the YouTube content script: on an
    // in-place extension update the old script keeps its DOM listeners but
    // loses API access, so a fresh instance tells older ones to stand down.
    const TAKEOVER_EVENT = 'ytbtw-instance-takeover';
    const INSTANCE_ID = Math.random().toString(36).slice(2);
    let retired = false;

    const DEFAULT_SETTINGS = {
        twEnabled: true,
        twAutoClaim: true,
        twAutoClaimDrops: true,
        twAutoClaimMoments: true,
        twAnonChat: false,
        twEmotes: false,
        twHideCarousel: true,
        twHideChat: false,
        twClipHelper: true,
        twClipDownload: true,
        twCinemaButton: true,
        twMaxQuality: true,
        twHideExtensions: false,
        twChatLineLimit: 0,
        twChatBatchMs: 0,
        twSmoothScrollMs: 0,
        twVolumeBoost: 1,
        twWheelVolume: true,
        twWheelOverExtensions: false,
        twHideReruns: false,
        twAltShading: false,
        twShowDeleted: false,
        twTabComplete: true,
        twCompressorButton: true,
        twCompressorOn: false,
        twShotButton: true,
        twSpeedHotkeys: true,
        twUptime: true,
        twHoverPreviews: true,
        twPlayerRecovery: true,
        twSidebarTools: true,
        twChatOverlayButton: true
    };

    /* ==================================================================
     * Anonymous chat: Twitch's chat websocket authenticates with
     * "PASS oauth:…" + "NICK <login>"; rewriting those to the anonymous
     * justinfan login keeps you out of the viewer list (chat becomes
     * read-only). Settings load is async, so the toggle is mirrored into
     * page localStorage (key below, written in applyConfig) and read back
     * synchronously by src/page-twitch.js, which runs in the page's MAIN
     * world at document_start and patches WebSocket.prototype.send there —
     * the page's WebSocket is out of reach from this isolated world. The
     * mirror only follows while a Twitch page is open, so init() tells that
     * script the setting as well: Twitch connects to chat after its own
     * scripts have loaded.
     * ================================================================== */
    const ANON_LS_KEY = 'ytbtw-anon';

    /* ---- live state ------------------------------------------------ */
    let state = {
        twitchBlockedChannels: [],
        twitchBlockedCategories: [],
        twitchBlockedKeywords: [],
        twitchBlockedTags: [],
        twitchHighlightKeywords: [],
        twitchChatBlockKeywords: [],
        twitchChatBlockUsers: [],
        inputBindings: {},
        settings: Object.assign({}, DEFAULT_SETTINGS)
    };
    let settings = Object.assign({}, DEFAULT_SETTINGS);
    let sharedInputActionsEnabled = false;
    let blockedLogins = new Set();
    let blockedChanNames = new Set();
    let blockedCatSlugs = new Set();
    let blockedCatNames = new Set();
    let blockedTagNames = new Set();
    let keywordMatchers = [];
    let highlightMatchers = [];
    let chatBlockMatchers = [];
    let chatBlockUsers = new Set();
    let chatCfgVersion = 0;
    let lastSerialized = '';
    let lastContextTarget = null;
    let lastClaimAt = 0;
    let rawStorageData = {};
    let twitchExperience = null;
    let filterConfigVersion = 0;
    let articleCache = new WeakMap();
    let categoryCardCache = new WeakMap();
    let sideNavCache = new WeakMap();
    const cardRecoveryQueue = new Set();
    let mainObserver = null;
    let maintenanceTimer = null;
    const lifecycleIntervals = new Set();

    const TWITCH_CARD_SELECTOR =
        'article, a[data-a-target="tw-box-art-card-link"], .side-nav-card';
    const CARD_MUTATION_LIMIT = 1500;
    const CARD_RECOVERY_LIMIT = 60;

    // Single-segment paths that are twitch pages, not channel logins.
    const RESERVED_PATHS = new Set([
        'directory', 'videos', 'downloads', 'p', 'search', 'settings',
        'friends', 'subscriptions', 'inventory', 'wallet', 'drops',
        'prime', 'turbo', 'jobs', 'store', 'following', 'moderator',
        'popout', 'embed', 'team', 'collections', 'activity'
    ]);

    const CHANNEL_HREF_RE = /^\/([A-Za-z0-9_]{2,25})\/?$/;
    const CATEGORY_HREF_RE = /^\/directory\/(?:category|game)\/([^/?#]+)/;

    function loginFromHref(href) {
        const m = (href || '').match(CHANNEL_HREF_RE);
        if (!m) return null;
        const login = m[1].toLowerCase();
        return RESERVED_PATHS.has(login) ? null : login;
    }

    function catSlugFromHref(href) {
        const m = (href || '').match(CATEGORY_HREF_RE);
        if (!m) return null;
        try { return decodeURIComponent(m[1]).toLowerCase(); }
        catch (e) { return m[1].toLowerCase(); }
    }

    /* ==================================================================
     * 0. State load / derive
     * ================================================================== */
    function cleanList(arr) {
        return Array.isArray(arr)
            ? [...new Set(arr.filter(k => typeof k === 'string' && k.trim()).map(k => k.trim()))]
            : [];
    }

    // An imported file can hold anything: only text names a channel or category.
    function cleanEntries(list, id) {
        const isText = v => v == null || typeof v === 'string';
        return Array.isArray(list)
            ? list.filter(c => c && (c[id] || c.name) && isText(c[id]) && isText(c.name))
            : [];
    }

    function normalize(d) {
        d = d || {};
        return {
            twitchBlockedChannels: cleanEntries(d.twitchBlockedChannels, 'login'),
            twitchBlockedCategories: cleanEntries(d.twitchBlockedCategories, 'slug'),
            twitchBlockedKeywords: cleanList(d.twitchBlockedKeywords),
            twitchBlockedTags: cleanList(d.twitchBlockedTags),
            twitchHighlightKeywords: cleanList(d.twitchHighlightKeywords),
            twitchChatBlockKeywords: cleanList(d.twitchChatBlockKeywords),
            twitchChatBlockUsers: cleanList(d.twitchChatBlockUsers)
                .map(u => u.replace(/^@/, '').toLowerCase()).filter(Boolean),
            inputBindings: d.inputBindings && typeof d.inputBindings === 'object'
                ? d.inputBindings : {},
            settings: Object.assign({}, DEFAULT_SETTINGS, d.settings || {})
        };
    }

    // Same keyword syntax as the YouTube side: plain case-insensitive
    // substrings, or /pattern/flags. Bad regexes fall back to substring.
    function compileMatcherList(list) {
        const out = [];
        for (const k of list) {
            const m = k.match(/^\/(.+)\/([a-z]*)$/i);
            if (m) {
                try {
                    // g and y make test() continue after the last match: drop them.
                    const re = new RegExp(m[1], m[2].replace(/[giy]/gi, '') + 'i');
                    out.push(t => re.test(t));
                    continue;
                } catch (e) { /* fall through to substring */ }
            }
            const needle = k.toLowerCase();
            out.push(t => t.includes(needle));
        }
        return out;
    }

    function compileKeywords() {
        keywordMatchers = compileMatcherList(state.twitchBlockedKeywords);
        highlightMatchers = compileMatcherList(state.twitchHighlightKeywords);
        chatBlockMatchers = compileMatcherList(state.twitchChatBlockKeywords);
        chatBlockUsers = new Set(state.twitchChatBlockUsers);
        chatCfgVersion++;
    }

    function refreshInputActions() {
        sharedInputActionsEnabled = typeof YTBFeatures !== 'undefined' &&
            YTBFeatures.normalizeInputBindings(state.inputBindings).twitch.enabled;
    }

    function rebuildDerived() {
        settings = Object.assign({}, DEFAULT_SETTINGS, state.settings);
        refreshInputActions();
        filterConfigVersion++;
        articleCache = new WeakMap();
        categoryCardCache = new WeakMap();
        sideNavCache = new WeakMap();
        cardRecoveryQueue.clear();
        blockedLogins = new Set();
        blockedChanNames = new Set();
        for (const c of state.twitchBlockedChannels) {
            if (c.login) blockedLogins.add(c.login.toLowerCase());
            if (c.name) blockedChanNames.add(c.name.toLowerCase().trim());
        }
        blockedCatSlugs = new Set();
        blockedCatNames = new Set();
        for (const c of state.twitchBlockedCategories) {
            if (c.slug) blockedCatSlugs.add(c.slug.toLowerCase());
            if (c.name) blockedCatNames.add(c.name.toLowerCase().trim());
        }
        blockedTagNames = new Set(state.twitchBlockedTags.map(t => t.toLowerCase()));
        compileKeywords();
        const on = settings.twEnabled;
        applyCss('ytbtw-carousel-style', on && settings.twHideCarousel,
            '[data-a-target="front-page-carousel"], .front-page-carousel { display: none !important; }');
        // Alternating chat line shading (pure CSS; Twitch flags light theme
        // with a class on <html>, dark is the default).
        applyCss('ytbtw-altshade-style', on && settings.twAltShading,
            'html:not(.tw-root--theme-light) .chat-scrollable-area__message-container > div:nth-child(even) { background: rgba(255,255,255,0.05); }' +
            'html.tw-root--theme-light .chat-scrollable-area__message-container > div:nth-child(even) { background: rgba(0,0,0,0.05); }');
        applyCss('ytbtw-chat-style', on && settings.twHideChat,
            '.channel-root__right-column { display: none !important; }');
        applyCss('ytbtw-ext-style', on && settings.twHideExtensions,
            '.extensions-video-overlay-size-container, .extensions-dock__layout, .extensions-notifications { display: none !important; }');
        // An interactive extension overlay is an iframe over the whole video
        // (verified live 2026-11-27: iframe.extension-view__iframe from
        // supervisor.ext-twitch.tv, the size of the player). A wheel event
        // over it goes into that frame and never reaches this page, so
        // scroll volume cannot work there unless the mouse passes through
        // the overlay. That also takes its clicks away, so it is opt-in.
        applyCss('ytbtw-ext-passthrough', on && settings.twWheelVolume && settings.twWheelOverExtensions,
            '.extensions-video-overlay-size-container iframe { pointer-events: none !important; }');
        applyQualityPin();
        // Mirror the anonymous-chat toggle into page localStorage, where
        // the NEXT page finds it before anything else has run. Not while
        // the settings could not be read: the next page would chat with the login.
        if (stateLoaded) try {
            if (on && settings.twAnonChat) localStorage.setItem(ANON_LS_KEY, '1');
            else localStorage.removeItem(ANON_LS_KEY);
        } catch (e) { /* ignore */ }
        // Chat / extension hiding changes the layout; let the player re-measure.
        try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
    }

    // False until the stored record has been read. What this page holds before
    // that is empty, and must not be written over the user's lists.
    let stateLoaded = false;

    async function readStored() {
        for (let tries = 1; ; tries++) {
            try {
                return (await api.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
            } catch (e) {
                if (tries === 3) throw e;
                await new Promise(resolve => setTimeout(resolve, 250 * tries));
            }
        }
    }

    // The read at page start failed: take the record as it is stored now, with
    // what was blocked here since on top.
    function adoptStored(full) {
        const own = state;
        state = normalize(full);
        for (const [field, id] of [['twitchBlockedChannels', 'login'], ['twitchBlockedCategories', 'slug']]) {
            const known = new Set(state[field].map(c => c[id]));
            state[field].push(...own[field].filter(c => !known.has(c[id])));
        }
        // This page started from the defaults: what differs was changed here.
        for (const [key, value] of Object.entries(own.settings)) {
            if (value !== DEFAULT_SETTINGS[key]) state.settings[key] = value;
        }
        stateLoaded = true;
    }

    async function persist() {
        // Load-merge-save: this script only owns the twitch lists, so pull the
        // full record first rather than clobbering the YouTube side.
        try {
            const stored = await api.storage.local.get(STORAGE_KEY);
            const full = stored[STORAGE_KEY] || {};
            if (!stateLoaded) adoptStored(full);
            full.twitchBlockedChannels = state.twitchBlockedChannels;
            full.twitchBlockedCategories = state.twitchBlockedCategories;
            full.twitchBlockedKeywords = state.twitchBlockedKeywords;
            full.settings = Object.assign({}, full.settings, state.settings);
            lastSerialized = JSON.stringify(normalize(full));
            rawStorageData = full;
            if (twitchExperience) twitchExperience.updateState(rawStorageData);
            await api.storage.local.set({ [STORAGE_KEY]: full });
        } catch (e) {
            console.warn('[YT/Twitch Enhancer] Could not persist:', e);
            if (!retired) {
                toast(api.runtime && api.runtime.id ? 'Could not save that change'
                    : 'The add-on was updated. Reload this page to use it again', '');
            }
        }
        if (IS_CLIPS_HOST) {            // only the boost lives there: no cards, chat or player bar
            settings = Object.assign({}, DEFAULT_SETTINGS, state.settings);
            return;
        }
        rebuildDerived();
        runAll();
    }

    function applyCss(id, on, css) {
        let s = document.getElementById(id);
        if (on) {
            if (!s) {
                s = document.createElement('style');
                s.id = id;
                (document.head || document.documentElement).appendChild(s);
            }
            s.textContent = css;
        } else if (s) {
            s.remove();
        }
    }

    /* ==================================================================
     * 1. Max-quality pin
     * Twitch reads these localStorage keys when the player starts
     * (verified live: the "highest available" flag + a fresh s-qs-ts
     * timestamp select Source even without a video-quality entry).
     * ================================================================== */
    const PIN_MARKER = 'ytbtw-quality-pinned';
    function applyQualityPin() {
        if (IS_CLIPS_HOST) return;
        try {
            if (settings.twEnabled && settings.twMaxQuality) {
                localStorage.setItem('video-quality-highest-available', 'true');
                localStorage.setItem('s-qs-ts', String(Date.now()));
                localStorage.setItem(PIN_MARKER, '1');
            } else if (localStorage.getItem(PIN_MARKER)) {
                // Only undo what we set ourselves.
                localStorage.removeItem('video-quality-highest-available');
                localStorage.removeItem(PIN_MARKER);
            }
        } catch (e) { /* storage blocked; nothing to do */ }
    }

    /* ==================================================================
     * 2. Card hiding (channels / categories / keywords)
     * ================================================================== */
    function cellOf(el) {
        // The grid cell is the nearest direct child of a .tw-tower (front
        // page shelves and directory grids both use towers).
        return el.closest('.tw-tower > *') || null;
    }

    function setHidden(cell, hide) {
        if (!cell) return;
        if (hide) cell.classList.add('ytbtw-removed');
        else cell.classList.remove('ytbtw-removed');
    }

    function articleBlocked(art) {
        // Channel: first single-segment link is the channel.
        for (const a of art.querySelectorAll('a[href]')) {
            const login = loginFromHref(a.getAttribute('href'));
            if (login) {
                if (blockedLogins.has(login)) return true;
                break;
            }
        }
        // Category: the card's category link.
        const catLink = art.querySelector('a[href^="/directory/category/"], a[href^="/directory/game/"]');
        if (catLink) {
            const slug = catSlugFromHref(catLink.getAttribute('href'));
            if (slug && blockedCatSlugs.has(slug)) return true;
            const catText = (catLink.textContent || '').toLowerCase().trim();
            if (catText && blockedCatNames.has(catText)) return true;
        }
        // Title keywords.
        if (keywordMatchers.length) {
            const titleEl = art.querySelector('h4[title], h3[title], h4, h3');
            const text = ((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || '').toLowerCase();
            if (text && keywordMatchers.some(fn => fn(text))) return true;
        }
        // Tags: freeform tag pills on the card (several markup generations).
        if (blockedTagNames.size) {
            for (const tag of art.querySelectorAll(
                'button[data-a-target="tag"], .tw-tag, a[href*="/directory/all/tags/"], [class*="tag-button" i]')) {
                const t = (tag.textContent || '').toLowerCase().trim();
                if (t && blockedTagNames.has(t)) return true;
            }
        }
        // Reruns: the corner status badge reads "Rerun" on rebroadcasts.
        if (settings.twHideReruns) {
            for (const b of art.querySelectorAll(
                '[data-a-target*="rerun" i], [data-test-selector*="rerun" i], ' +
                '.stream-type-indicator--rerun, [class*="status-text-indicator" i], ' +
                '[class*="stream-type-indicator" i], [class*="media-card-stat" i]')) {
                if (/rerun/i.test((b.getAttribute && (b.getAttribute('data-a-target') ||
                        b.getAttribute('data-test-selector'))) || '') ||
                    /^\s*rerun\s*$/i.test(b.textContent || '') ||
                    /rerun/i.test(String(b.className))) return true;
            }
        }
        // Display-name fallback for entries matched by name only.
        if (blockedChanNames.size) {
            for (const p of art.querySelectorAll('p')) {
                const t = (p.textContent || '').toLowerCase().trim();
                if (t && t.length <= 30 && blockedChanNames.has(t)) return true;
            }
        }
        return false;
    }

    function articleIdentity(art) {
        let login = '';
        let channelHref = '';
        for (const anchor of art.querySelectorAll('a[href]')) {
            const href = anchor.getAttribute('href') || '';
            const candidate = loginFromHref(href);
            if (candidate) {
                login = candidate;
                channelHref = href;
                break;
            }
        }
        const category = art.querySelector(
            'a[href^="/directory/category/"], a[href^="/directory/game/"]'
        );
        const categoryHref = category && category.getAttribute('href') || '';
        const categoryText = category && (category.textContent || '').trim().toLowerCase() || '';
        const titleNode = art.querySelector('h4[title], h3[title], h4, h3');
        const title = titleNode &&
            (titleNode.getAttribute('title') || titleNode.textContent || '').trim().toLowerCase() || '';
        let tags = '';
        if (blockedTagNames.size) {
            tags = [...art.querySelectorAll(
                'button[data-a-target="tag"], .tw-tag, a[href*="/directory/all/tags/"], ' +
                '[class*="tag-button" i]'
            )].map(tag => (tag.textContent || '').trim().toLowerCase()).join('|');
        }
        let names = '';
        if (blockedChanNames.size) {
            names = [...art.querySelectorAll('p')]
                .map(node => (node.textContent || '').trim().toLowerCase())
                .filter(text => text && text.length <= 30).join('|');
        }
        let rerun = '';
        if (settings.twHideReruns) {
            rerun = [...art.querySelectorAll(
                '[data-a-target*="rerun" i], [data-test-selector*="rerun" i], ' +
                '.stream-type-indicator--rerun, [class*="status-text-indicator" i], ' +
                '[class*="stream-type-indicator" i], [class*="media-card-stat" i]'
            )].map(node => String(node.className) + ':' + (node.textContent || '').trim()).join('|');
        }
        return {
            key: [channelHref, login, categoryHref, categoryText, title, tags, names, rerun].join('\u001f'),
            complete: !!(login || categoryHref || title)
        };
    }

    function processArticle(art, force) {
        if (!art || art.isConnected === false) return;
        const identity = articleIdentity(art);
        const cached = articleCache.get(art);
        let hide;
        if (!force && cached && cached.version === filterConfigVersion &&
                cached.identity === identity.key) {
            hide = cached.hide;
        } else {
            hide = articleBlocked(art);
            articleCache.set(art, {
                version: filterConfigVersion,
                identity: identity.key,
                hide
            });
        }
        setHidden(cellOf(art) || art, hide);
        if (identity.complete) cardRecoveryQueue.delete(art);
        else cardRecoveryQueue.add(art);
    }

    function processCategoryCard(link, force) {
        if (!link || link.isConnected === false) return;
        const href = link.getAttribute('href') || '';
        const name = blockedCatNames.size ? categoryLinkName(link, cellOf(link)).toLowerCase() : '';
        const cached = categoryCardCache.get(link);
        let hide;
        if (!force && cached && cached.version === filterConfigVersion &&
                cached.href === href && cached.name === name) {
            hide = cached.hide;
        } else {
            const slug = catSlugFromHref(href);
            hide = !!(slug && blockedCatSlugs.has(slug)) || blockedCatNames.has(name);
            categoryCardCache.set(link, { version: filterConfigVersion, href, name, hide });
        }
        setHidden(cellOf(link) || link.closest('.game-card'), hide);
        if (href) cardRecoveryQueue.delete(link);
        else cardRecoveryQueue.add(link);
    }

    // A sidebar row links to the channel and names its category as text only
    // (verified live 2026-12-23). An entry saved without a name is compared by
    // the slug that name would get.
    function sideNavCategory(card) {
        if (!blockedCatNames.size && !blockedCatSlugs.size) return '';
        const label = card.querySelector(
            '[data-a-target="side-nav-card-metadata"] p[title]:not([data-a-target="side-nav-title"])');
        if (label) return (label.getAttribute('title') || '').trim().toLowerCase();
        // Folded, a row only says "Live, Just Chatting", to screen readers.
        const spoken = card.querySelector('a.side-nav-card > p');
        const parts = spoken && spoken.textContent.match(/^[^,\u3001\uff0c]*[,\u3001\uff0c]\s*(.+)$/);
        return parts ? parts[1].trim().toLowerCase() : '';
    }

    function categoryNameBlocked(name) {
        if (!name) return false;
        const slug = name.normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        return blockedCatNames.has(name) || !!(slug && blockedCatSlugs.has(slug));
    }

    function processSideNavCard(card, force) {
        if (!card || card.isConnected === false) return;
        const anchor = card.matches('a[href]') ? card : card.querySelector('a[href]');
        const href = anchor && anchor.getAttribute('href') || '';
        const category = sideNavCategory(card);
        const cached = sideNavCache.get(card);
        let hide;
        if (!force && cached && cached.version === filterConfigVersion &&
                cached.href === href && cached.category === category) {
            hide = cached.hide;
        } else {
            const login = loginFromHref(href);
            const slug = catSlugFromHref(href);
            hide = !!((login && blockedLogins.has(login)) ||
                (slug && blockedCatSlugs.has(slug)) || categoryNameBlocked(category));
            sideNavCache.set(card, { version: filterConfigVersion, href, category, hide });
        }
        const wrap = card.closest('.tw-transition') || card;
        setHidden(wrap, hide);
        if (href) cardRecoveryQueue.delete(card);
        else cardRecoveryQueue.add(card);
    }

    function processCardElement(element, force) {
        if (!element || !element.matches) return;
        if (element.matches('article')) processArticle(element, force);
        else if (element.matches('a[data-a-target="tw-box-art-card-link"]')) {
            processCategoryCard(element, force);
        } else if (element.matches('.side-nav-card')) {
            processSideNavCard(element, force);
        }
    }

    function cardElementsIn(root) {
        const elements = new Set();
        if (!root) return elements;
        const element = root.nodeType === 1 || root.nodeType === 9
            ? root : root.parentElement;
        if (!element) return elements;
        try {
            if (element.matches && element.matches(TWITCH_CARD_SELECTOR)) elements.add(element);
            if (element.querySelectorAll) {
                for (const match of element.querySelectorAll(TWITCH_CARD_SELECTOR)) {
                    elements.add(match);
                }
            }
        } catch (e) { /* Twitch may replace the subtree while it is queried */ }
        return elements;
    }

    function scanCards(root, force) {
        for (const element of cardElementsIn(root || document)) {
            processCardElement(element, force !== false);
        }
    }

    function addMutationCard(set, node, includeDescendants) {
        if (set.size >= CARD_MUTATION_LIMIT) return;
        const element = node && (node.nodeType === 1 ? node : node.parentElement);
        if (!element) return;
        try {
            if (element.matches && element.matches(TWITCH_CARD_SELECTOR)) set.add(element);
            const closest = element.closest && element.closest(TWITCH_CARD_SELECTOR);
            if (closest) set.add(closest);
            if (!includeDescendants || !element.querySelectorAll) return;
            for (const match of element.querySelectorAll(TWITCH_CARD_SELECTOR)) {
                set.add(match);
                if (set.size >= CARD_MUTATION_LIMIT) break;
            }
        } catch (e) { /* detached/recycled node */ }
    }

    function collectDirtyCardElements(records) {
        const experienceModule = typeof globalThis !== 'undefined' &&
            globalThis.YTBTW_TWITCH_EXPERIENCE;
        if (experienceModule && typeof experienceModule.collectMutationElements === 'function') {
            return experienceModule.collectMutationElements(
                records, TWITCH_CARD_SELECTOR, CARD_MUTATION_LIMIT
            );
        }
        const dirty = new Set();
        for (const record of records || []) {
            if (!record) continue;
            // A child-list target can be document.body. Only its nearest card
            // is relevant; descendants are collected from newly inserted roots.
            addMutationCard(dirty, record.target, false);
            if (record.type === 'childList') {
                for (const node of record.addedNodes || []) {
                    addMutationCard(dirty, node, true);
                    if (dirty.size >= CARD_MUTATION_LIMIT) break;
                }
            }
            if (dirty.size >= CARD_MUTATION_LIMIT) break;
        }
        return dirty;
    }

    function processCardMutations(records) {
        const experienceModule = typeof globalThis !== 'undefined' &&
            globalThis.YTBTW_TWITCH_EXPERIENCE;
        if (experienceModule && typeof experienceModule.processMutationElements === 'function') {
            return experienceModule.processMutationElements(
                records,
                TWITCH_CARD_SELECTOR,
                CARD_MUTATION_LIMIT,
                element => processCardElement(element, false)
            );
        }
        const dirty = collectDirtyCardElements(records);
        for (const element of dirty) processCardElement(element, false);
        return dirty;
    }

    function processCardRecovery(limit) {
        let remaining = Math.max(1, Number(limit) || CARD_RECOVERY_LIMIT);
        for (const element of [...cardRecoveryQueue]) {
            if (remaining-- <= 0) break;
            cardRecoveryQueue.delete(element);
            if (element && element.isConnected !== false) processCardElement(element, true);
        }
    }

    function unhideAll() {
        document.querySelectorAll('.ytbtw-removed').forEach(el => el.classList.remove('ytbtw-removed'));
    }

    /* ==================================================================
     * 3. Carousel pause (the CSS hides it; also stop it downloading/playing)
     * ================================================================== */
    function pauseCarousel() {
        if (!settings.twEnabled || !settings.twHideCarousel) return;
        document.querySelectorAll('[data-a-target="front-page-carousel"] video, .front-page-carousel video')
            .forEach(v => { try { if (!v.paused) v.pause(); } catch (e) { /* ignore */ } });
    }

    /* ==================================================================
     * 4. Auto-claim channel points
     * The claim button appears inside the community-points summary in the
     * chat input area (also matched globally by aria-label as a fallback).
     * Chat hidden via our CSS keeps this in the DOM, so claiming still works.
     *
     * Twitch's claim flow (its component source, verified live 2026-11-07):
     * a click disables the button until the request settles; success removes
     * the bonus; an error turns the button red (its icon loses the
     * claimable-bonus__icon class) and removes the bonus 2 s later. So the
     * toast waits for the outcome, and a disabled button is never clicked.
     * A claim can also never settle: with k.twitchcdn.net blocked (a DNS
     * filter), Twitch's anti-bot script never loads, every claim answers
     * "failed integrity check", and the page waits for a challenge it cannot
     * solve, leaving the button disabled until the tab is reloaded.
     * ================================================================== */
    const CLAIM_POLL_MS = 250;
    const CLAIM_RETRY_MS = 5000;
    const CLAIM_STUCK_MS = 30000;
    let claimWatchTimer = null;

    function claimBonusButton() {
        const hit = document.querySelector(
            '[data-test-selector="community-points-summary"] .claimable-bonus__icon, ' +
            '[data-test-selector="community-points-summary"] [data-test-selector*="claim" i], ' +
            '[data-test-selector="community-points-summary"] [data-a-target*="claim" i], ' +
            '[data-test-selector="community-points-summary"] button[aria-label*="Claim"], ' +
            'button[aria-label*="Claim Bonus"], .claimable-bonus__icon'
        );
        return hit && (hit.closest('button') || hit);
    }

    function autoClaim() {
        if (!settings.twEnabled || !settings.twAutoClaim || claimWatchTimer) return;
        if (Date.now() - lastClaimAt < CLAIM_RETRY_MS) return;   // debounce double-fires
        const btn = claimBonusButton();
        if (!btn || btn.disabled) return;
        try { btn.click(); } catch (e) { return; }
        lastClaimAt = Date.now();
        watchClaim(location.pathname, lastClaimAt, false);
    }

    // Follows one click to its outcome. Success is the bonus going away
    // without Twitch's error state having shown.
    function watchClaim(path, sentAt, failed) {
        claimWatchTimer = setTimeout(() => {
            claimWatchTimer = null;
            if (retired || location.pathname !== path) return;
            const btn = claimBonusButton();
            const waited = Date.now() - sentAt;
            if (!btn) {
                if (failed) toast('Twitch couldn’t claim the channel points bonus', '');
                else toast('Claimed channel points', '+bonus');
                return;
            }
            if (btn.disabled) {
                if (waited >= CLAIM_STUCK_MS) {
                    toast('Twitch hasn’t confirmed the channel points claim', '');
                    return;
                }
            } else if (!btn.querySelector('.claimable-bonus__icon')) {
                failed = true;
            } else if (!failed && waited >= CLAIM_RETRY_MS) {
                return;   // the click never took; the next pass tries again
            }
            watchClaim(path, sentAt, failed);
        }, CLAIM_POLL_MS);
    }

    /* ---- drops & moments --------------------------------------------
     * Drops are the awkward one. Verified live 2026-07: a completed drop
     * shows an in-chat callout and a pink dot on the Drops button, but the
     * green "Claim" in the drops popover is only an <a href="/drops/
     * inventory">: the real claim happens on the inventory page. Its
     * claim control varies: a styled <a> ("Claim") in early 2026-07, a
     * plain <button> ("Claim Now", no stable attrs) as of 2026-07-22.
     * Either way, a stream page can never claim in place.
     *
     * Hands-free approach: when a drop looks claimable and we're NOT on the
     * inventory page, ask the background script to open /drops/inventory in
     * a background (inactive) tab; that tab's own instance claims and then
     * closes itself. The stream you're watching is never touched.
     * ================================================================== */
    // Asked every time: Twitch changes pages without reloading.
    function onInventory() {
        return !IS_CLIPS_HOST && !IS_MOBILE && location.pathname.startsWith('/drops/inventory');
    }
    const AUTOCLAIM_HASH = '#ytbtw-autoclaim';
    // An auto-claim tab closes once its clicks have had time to go out (no new
    // claim for CLOSE_AFTER_CLAIM_MS), or after GIVE_UP_MS with nothing to
    // claim. The inventory renders seconds after this script's first pass, so
    // the clock never starts at that first, empty pass.
    const INVENTORY_CLOSE_AFTER_CLAIM_MS = 6000;
    const INVENTORY_GIVE_UP_MS = 30000;
    const INVENTORY_MAX_OPEN_MS = 60000;
    let lastMomentClaimAt = 0;
    const momentClicked = new WeakSet();
    let lastBgClaimAt = 0;
    let dropWasClaimable = false;
    let inventoryArmedAt = 0;
    let inventoryLastClaimAt = 0;

    // The inventory's "Claim Now" button label in every Twitch UI language,
    // taken from Twitch's own locale bundles (key "[DropsCampaignInProgress
    // RewardComponent] Claim Now", fetched 2026-10). Exact "claim" is the
    // early-2026-07 styled link. Translations of the bare word "Claim" are
    // left out on purpose: in several languages they double as "Redeem" or
    // "Download", so an unknown label fails closed.
    const DROP_CLAIM_LABELS = new Set([
        'claim', 'claim now',       // en
        'المطالبة الآن',            // ar
        'взимане сега',             // bg
        'vyzvednout kořist',        // cs
        'gør krav på det nu',       // da
        'jetzt abholen',            // de
        'διεκδίκηση τώρα',          // el
        'reclamar ahora',           // es, es-mx
        'lunasta nyt',              // fi
        'en profiter',              // fr
        'kiváltás most!',           // hu
        'riscuoti subito',          // it
        '今すぐ入手',                // ja
        '지금 받기',                 // ko
        'claim nu',                 // nl
        'hent nå',                  // no
        'odbierz teraz',            // pl
        'resgate agora',            // pt-br
        'resgatar agora',           // pt
        'solicită acum',            // ro
        'получить сейчас',          // ru
        'vyzdvihnúť teraz',         // sk
        'hämta nu',                 // sv
        'เคลมตอนนี้',                // th
        'şimdi al',                 // tr
        'забрати зараз',            // uk
        'nhận ngay',                // vi
        '现在领取',                  // zh-cn
        '立即領取'                   // zh-tw
    ]);

    function isDropClaimLabel(text) {
        return DROP_CLAIM_LABELS.has((text || '').replace(/\s+/g, ' ').trim().toLowerCase());
    }

    // Claim buttons already clicked. A button stays until Twitch has answered,
    // so it is not clicked again for a while, and "Claimed" waits for it to go.
    const DROP_RETRY_MS = 30000;
    const DROP_MAX_TRIES = 3;
    const dropClicks = new Map();   // element -> { at, tries, told }

    function isDropClaimControl(b) {
        const stable = ((b.getAttribute('data-a-target') || '') + ' ' +
            (b.getAttribute('data-test-selector') || '')).toLowerCase().includes('claim');
        return stable || isDropClaimLabel(b.textContent);
    }

    function settleDropClaims() {
        let claimed = 0;
        for (const [el, click] of dropClicks) {
            if (el.isConnected === false || !isDropClaimControl(el)) {
                dropClicks.delete(el);
                claimed++;
            } else if (!click.told && click.tries >= DROP_MAX_TRIES &&
                    Date.now() - click.at >= DROP_RETRY_MS) {
                click.told = true;
                toast('Twitch hasn’t confirmed the drop claim', '');
            }
        }
        if (claimed) toast('Claimed drop', '');
    }

    // Claim every claim control on the current inventory page (styled <a>
    // or <button>, a known claim label or stable attribute, not disabled).
    // Returns how many were clicked.
    function claimInventoryHere() {
        const els = [...document.querySelectorAll(
            'main a[data-a-target*="claim" i], main button[data-a-target*="claim" i], ' +
            'main a[data-test-selector*="claim" i], main button[data-test-selector*="claim" i], ' +
            'main a, main button'
        )].filter(b => isDropClaimControl(b) && !b.disabled &&
            b.getAttribute('href') !== '/drops/inventory');
        let n = 0;
        for (const el of els) {
            const before = dropClicks.get(el) || { at: 0, tries: 0 };
            if (before.tries >= DROP_MAX_TRIES || Date.now() - before.at < DROP_RETRY_MS) continue;
            try { el.click(); n++; } catch (e) { continue; }
            dropClicks.set(el, { at: Date.now(), tries: before.tries + 1 });
        }
        return n;
    }

    function dropsClaimable() {
        // The in-chat "drop ready" callout.
        if (document.querySelector(
            '[data-test-selector="chat-private-callout-queue__callout-container"] [aria-label="Open Drop reward"], ' +
            '[aria-label="Open Drop reward"]')) return true;
        // The pink notification dot beside the Drops button: an "indicator"
        // element in the button's wrapper (absent when nothing is due —
        // verified live 2026-07: class "…indicatorPositioning…").
        const db = document.querySelector('button[data-a-target="drops-button"]');
        const wrap = db && db.parentElement;
        if (wrap) {
            const dot = [...wrap.children].find(c =>
                c !== db && !c.contains(db) && /indicator/i.test(String(c.className)) && c.getClientRects().length);
            if (dot) return true;
        }
        return false;
    }

    // Only for a tab the background script opened to auto-claim (see init).
    function maybeCloseInventoryTab() {
        if (!inventoryArmedAt) return;
        const now = Date.now();
        const settled = inventoryLastClaimAt
            ? now - inventoryLastClaimAt >= INVENTORY_CLOSE_AFTER_CLAIM_MS
            : now - inventoryArmedAt >= INVENTORY_GIVE_UP_MS;
        if (!settled && now - inventoryArmedAt < INVENTORY_MAX_OPEN_MS) return;
        inventoryArmedAt = 0;
        // The user switched to the tab while it worked: it's theirs now.
        if (!document.hidden) return;
        api.runtime.sendMessage({ action: 'ytbtw-close-self' }).catch(() => {});
    }

    function autoClaimDrops() {
        if (!settings.twEnabled || !settings.twAutoClaimDrops) return;
        if (onInventory()) {
            settleDropClaims();
            if (claimInventoryHere()) inventoryLastClaimAt = Date.now();
            maybeCloseInventoryTab();
            return;
        }
        dropClicks.clear();
        // Non-inventory page: trigger a background claim. Twitch leaves the
        // indicator dot up until the page is refreshed, even after the drop
        // is claimed, so fire on the RISING edge (drop newly appeared) and,
        // while the dot lingers, only re-check every 15 min — otherwise we'd
        // reopen the inventory tab every few minutes for nothing.
        const claimable = dropsClaimable();
        const rising = claimable && !dropWasClaimable;
        dropWasClaimable = claimable;
        if (!claimable) return;
        const since = Date.now() - lastBgClaimAt;
        if (rising ? since < 30000 : since < 900000) return;
        lastBgClaimAt = Date.now();
        api.runtime.sendMessage({ action: 'ytbtw-claim-drops' }).catch(() => {});
    }

    function autoClaimMoments() {
        if (!settings.twEnabled || !settings.twAutoClaimMoments) return;
        if (Date.now() - lastMomentClaimAt < 5000) return;
        const hit = document.querySelector(
            '[data-test-selector*="moment" i] [data-test-selector*="claim" i], ' +
            '[data-test-selector*="moment" i] [data-a-target*="claim" i], ' +
            '[data-a-target*="moment" i][data-a-target*="claim" i], ' +
            'button[aria-label*="Claim Moment"], [data-test-selector*="moment" i] button[aria-label*="Claim"]'
        );
        if (!hit || hit.disabled || momentClicked.has(hit)) return;
        try {
            hit.click();
            momentClicked.add(hit);
            lastMomentClaimAt = Date.now();
            toast('Claimed Moment', '');
        } catch (e) { /* ignore */ }
    }

    function runClaims() {
        autoClaim();
        autoClaimDrops();
        autoClaimMoments();
    }

    /* ==================================================================
     * 5. Clip helper: on-player buttons + share-last-clip-to-chat
     * ================================================================== */
    const CLIP_INTENT_KEY = 'twClipIntentAt';
    const LAST_CLIP_KEY = 'twLastClip';
    // The stream's tab and the clip's tab pass these on through storage. In a
    // private window they stay in the background page's memory instead.
    const inMemory = (keys, items) => api.runtime.sendMessage({ action: 'ytbtw-session', keys, items });
    const clipStore = api.extension && api.extension.inIncognitoContext
        ? { get: keys => inMemory(keys), set: items => inMemory([], items) }
        : api.storage.local;
    const CLIP_FRESH_MS = 30 * 60 * 1000;

    function nativeClipButton() {
        return document.querySelector(
            'button[data-a-target="player-clip-button"], ' +
            '.video-player__container button[aria-label*="alt+x" i], ' +
            '.video-player__container button[aria-label^="Clip"]'
        );
    }

    function ensureClipBar() {
        const container = document.querySelector('.video-player__container');
        const existing = document.getElementById('ytbtw-clipbar');
        // Twitch now shows its own Clip button inline in the player controls,
        // so ours would be a duplicate: the bar only carries Share + Cinema.
        // Clip intent is recorded by watching the NATIVE button (see below).
        const wantShare = settings.twClipHelper && nativeClipButton();
        const wantCinema = settings.twCinemaButton;
        const wantComp = settings.twCompressorButton;
        const wantShot = settings.twShotButton;
        const want = settings.twEnabled && container;
        if (!want) {
            if (existing) existing.remove();
            return;
        }
        // Rebuild when the container or the wanted button set changed.
        // The ⚙ settings shortcut is always present while Twitch features
        // are on, so the extension's Twitch page is one click away.
        const key = (wantShare ? 's' : '') + (wantCinema ? 'd' : '') +
                    (wantComp ? 'c' : '') + (wantShot ? 'p' : '') + 'g';
        // One built by an updated-away copy has listeners bound to that copy.
        if (existing && container.contains(existing) && existing.dataset.ytbtwKey === key &&
                existing.dataset.ytbtwOwner === INSTANCE_ID) {
            markCompressorButton();
            return;
        }
        if (existing) existing.remove();
        if (getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }
        const bar = document.createElement('div');
        bar.id = 'ytbtw-clipbar';
        bar.dataset.ytbtwKey = key;
        bar.dataset.ytbtwOwner = INSTANCE_ID;
        if (wantShare) {
            const shareBtn = document.createElement('button');
            shareBtn.textContent = '➤ Share clip';
            shareBtn.title = 'Paste your most recent clip into chat and send it';
            shareBtn.addEventListener('click', onShareClick);
            bar.appendChild(shareBtn);
        }
        if (wantCinema) {
            const cinemaBtn = document.createElement('button');
            cinemaBtn.className = 'ytbtw-cinema-btn';
            setPressed(cinemaBtn, !!document.getElementById('ytbtw-dim'));
            cinemaBtn.textContent = '◐ Cinema';
            cinemaBtn.title = 'Darken everything around the player (Esc or click the dark area to exit)';
            cinemaBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleCinema();
            });
            bar.appendChild(cinemaBtn);
        }
        if (wantComp) {
            const compBtn = document.createElement('button');
            compBtn.className = 'ytbtw-comp-btn';
            compBtn.textContent = '🎚 Comp';
            compBtn.title = 'Audio compressor — evens out quiet voices and loud game audio';
            setPressed(compBtn, compressorActive());
            compBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const next = !compressorActive();           // what the button shows
                if (!setTwCompressor(next, true)) return;   // its notice says why
                setPressed(compBtn, next);
                toast(next ? 'Compressor on' : 'Compressor off', '');
            });
            bar.appendChild(compBtn);
        }
        if (wantShot) {
            const shotBtn = document.createElement('button');
            shotBtn.textContent = '📷';
            shotBtn.title = 'Save a screenshot of the current frame (PNG)';
            shotBtn.setAttribute('aria-label', shotBtn.title);
            shotBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                takeScreenshot();
            });
            bar.appendChild(shotBtn);
        }
        const gearBtn = document.createElement('button');
        gearBtn.textContent = '⚙';
        gearBtn.title = 'YouTube/Twitch Enhancer: Twitch settings';
        gearBtn.setAttribute('aria-label', gearBtn.title);
        gearBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            api.runtime.sendMessage({ action: 'ytbtw-open-options' }).catch(() => {});
        });
        bar.appendChild(gearBtn);
        container.appendChild(bar);
    }

    /* ---- cinema mode --------------------------------------------------
     * Four dark strips are laid around the player's rectangle instead of
     * one overlay under a raised player: Twitch's .persistent-player
     * ancestor creates a stacking context (transform + z-index), so the
     * player can never be raised above a body-level overlay. Strips need
     * no z-index tricks at all.
     * ------------------------------------------------------------------ */
    let cinemaTimer = null;

    function cinemaTarget() {
        return document.querySelector('.video-player__container');
    }

    function toggleCinema() {
        if (document.getElementById('ytbtw-dim')) exitCinema();
        else enterCinema();
    }

    function enterCinema() {
        if (!document.body || !cinemaTarget()) return;
        const wrap = document.createElement('div');
        wrap.id = 'ytbtw-dim';
        for (let i = 0; i < 4; i++) wrap.appendChild(document.createElement('div'));
        wrap.addEventListener('click', exitCinema);
        document.body.appendChild(wrap);
        updateCinema();
        cinemaTimer = setInterval(updateCinema, 250);
        window.addEventListener('resize', updateCinema);
        document.addEventListener('scroll', updateCinema, true);
        document.addEventListener('keydown', cinemaEscHandler, true);
        markCinemaButton();
    }

    function markCinemaButton() {
        setPressed(document.querySelector('#ytbtw-clipbar .ytbtw-cinema-btn'), !!document.getElementById('ytbtw-dim'));
    }

    function updateCinema() {
        const wrap = document.getElementById('ytbtw-dim');
        if (!wrap) return;
        const p = cinemaTarget();
        if (!p || !p.isConnected) { exitCinema(); return; }
        const r = p.getBoundingClientRect();
        const vw = window.innerWidth, vh = window.innerHeight;
        const t = Math.max(0, r.top), b = Math.min(vh, r.bottom);
        const l = Math.max(0, r.left), rt = Math.min(vw, r.right);
        const [top, bottom, left, right] = wrap.children;
        top.style.cssText = 'left:0;top:0;width:100%;height:' + t + 'px;';
        bottom.style.cssText = 'left:0;top:' + b + 'px;width:100%;height:' + Math.max(0, vh - b) + 'px;';
        left.style.cssText = 'left:0;top:' + t + 'px;width:' + l + 'px;height:' + Math.max(0, b - t) + 'px;';
        right.style.cssText = 'left:' + rt + 'px;top:' + t + 'px;width:' + Math.max(0, vw - rt) + 'px;height:' + Math.max(0, b - t) + 'px;';
    }

    function cinemaEscHandler(e) {
        if (e.key === 'Escape') exitCinema();
    }

    function exitCinema() {
        const wrap = document.getElementById('ytbtw-dim');
        if (wrap) wrap.remove();
        clearInterval(cinemaTimer);
        cinemaTimer = null;
        window.removeEventListener('resize', updateCinema);
        document.removeEventListener('scroll', updateCinema, true);
        document.removeEventListener('keydown', cinemaEscHandler, true);
        markCinemaButton();
    }

    // Record clip intent from Twitch's own Clip button (and Alt+X), so the
    // clips.twitch.tv recorder knows the next published clip is the user's.
    function recordClipIntent() {
        clipStore.set({ [CLIP_INTENT_KEY]: Date.now() }).catch(() => {});
    }
    document.addEventListener('click', (e) => {
        if (retired || !e.target.closest) return;
        const b = e.target.closest('button[data-a-target="player-clip-button"], ' +
            'button[data-test-selector="clip-button"], button[aria-label*="Clip" i]');
        if (b && !b.closest('#ytbtw-clipbar')) recordClipIntent();
    }, true);
    document.addEventListener('keydown', (e) => {
        if (retired) return;
        if (e.altKey && (e.key === 'x' || e.key === 'X')) recordClipIntent();
    }, true);

    // What is typed in the chat box, without the grey hint of an empty one.
    function chatDraft() {
        const box = document.querySelector('div[data-a-target="chat-input"]');
        if (!box) return '';
        if (box.querySelector('img')) return 'emotes';      // drawn as pictures, without text
        const hint = box.querySelector('[data-slate-placeholder], [class*="placeholder" i]');
        return (box.textContent || '').replace((hint && hint.textContent) || '', '').replace(/[\u200B\uFEFF]/g, '').trim();
    }

    async function onShareClick(e) {
        e.preventDefault();
        e.stopPropagation();
        let clip = null;
        try {
            const r = await clipStore.get(LAST_CLIP_KEY);
            clip = r[LAST_CLIP_KEY];
        } catch (err) { /* ignore */ }
        if (!clip || !clip.url || (Date.now() - (clip.at || 0)) > CLIP_FRESH_MS) {
            toast('No recent clip found', 'create one with ✂ Clip first');
            return;
        }
        if (settings.twAnonChat) {
            // Anonymous chat is read-only; the server drops sent messages.
            try {
                await navigator.clipboard.writeText(clip.url);
                toast('Anonymous chat is on — link copied instead', 'disable it to send directly');
            } catch (err) {
                toast('Anonymous chat is on — sending is disabled', clip.url);
            }
            return;
        }
        const draft = chatDraft();
        if (draft && await chatInsert(' ' + clip.url)) {
            toast('Clip link added to your message', '');
        } else if (!draft && await chatSend(clip.url)) {
            // chatSend reports the outcome
        } else {
            // Fallback: put the link on the clipboard and focus chat.
            try {
                await navigator.clipboard.writeText(clip.url);
                const input = document.querySelector('div[data-a-target="chat-input"]');
                if (input) input.focus();
                toast('Clip link copied', 'press Ctrl+V then Enter in chat');
            } catch (err) {
                toast('Could not reach the chat input', clip.url);
            }
        }
    }

    // Text goes in through the Slate editor on the chat input's React fiber.
    // Synthetic paste / beforeinput / execCommand are all ignored by Slate,
    // and the fiber itself is invisible to Chromium's isolated world — so
    // the editor work happens in src/page-twitch.js (MAIN world) and is
    // requested from here over the page bridge.
    let chatOpSeq = 0;
    function pageChatOp(msg) {
        return new Promise((resolve) => {
            const token = 'ytbtw' + (++chatOpSeq) + '-' + Date.now();
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                resolve(false);
            }, 500);
            function onReply(e) {
                if (e.source !== window || !e.data || e.data.type !== 'ytbtw-chat-done' || e.data.token !== token) return;
                clearTimeout(timer);
                window.removeEventListener('message', onReply);
                resolve(!!e.data.ok);
            }
            window.addEventListener('message', onReply);
            window.postMessage(Object.assign({ token }, msg), location.origin);
        });
    }

    async function chatInsert(text) {
        const input = document.querySelector('div[data-a-target="chat-input"]');
        if (!input) return false;
        input.focus();
        return pageChatOp({ type: 'ytbtw-chat-insert', text });
    }

    async function chatSend(text) {
        if (!(await chatInsert(text))) return false;
        setTimeout(() => {
            const send = document.querySelector('button[data-a-target="chat-send-button"]');
            if (!send || send.disabled) {
                toast('The clip link is in the chat box', 'press Enter to send it');
                return;
            }
            send.click();
            toast('Shared clip to chat', '');
        }, 150);
        return true;
    }

    /* ==================================================================
     * 6. clips.twitch.tv: record the clip the user just created.
     * Only runs within a few minutes of our Clip button being pressed, so
     * merely browsing other people's clips never overwrites anything.
     * ================================================================== */
    function clipsRecorderTick() {
        clipStore.get([CLIP_INTENT_KEY, LAST_CLIP_KEY]).then(r => {
            const intentAt = r[CLIP_INTENT_KEY] || 0;
            if (Date.now() - intentAt > 10 * 60 * 1000) return;
            let url = null;
            // Published clip page: clips.twitch.tv/<Slug>
            if (/^\/[A-Za-z0-9][\w-]*$/.test(location.pathname) && !location.pathname.startsWith('/create')) {
                url = location.origin + location.pathname;
            }
            // Share panel on the editor: any input carrying the clip URL.
            if (!url) {
                for (const inp of document.querySelectorAll('input')) {
                    const v = inp.value || '';
                    const m = v.match(/https:\/\/(?:clips\.twitch\.tv\/[\w-]+|www\.twitch\.tv\/\w+\/clip\/[\w-]+)/);
                    if (m) { url = m[0]; break; }
                }
            }
            if (!url) return;
            const prev = r[LAST_CLIP_KEY];
            // One clip per press of the Clip button: later ones are other people's.
            if (prev && (prev.url === url || (prev.at || 0) >= intentAt)) return;
            clipStore.set({ [LAST_CLIP_KEY]: { url, at: Date.now() } }).catch(() => {});
        }).catch(() => {});
    }

    /* ==================================================================
     * 6b. Chat engine: third-party emotes + performance tweaks.
     * One MutationObserver on the message container drives everything:
     * emote substitution, line limiting, batched reveal, smooth scroll.
     * (Selectors verified live 2026-07: messages are .chat-line__message,
     * text runs are [data-a-target="chat-message-text"], the scrolling
     * element is the .scrollable-area ancestor.)
     * ================================================================== */
    let chatContainer = null;
    let chatObserver = null;
    let chatObsSubtree = false;
    let pendingReveal = [];
    let batchTimer = null;
    // Original text of every processed chat line, so moderator-deleted
    // messages can be restored readably (twShowDeleted). WeakMap: entries
    // die with their DOM nodes, so the cache can't grow unbounded.
    const chatMsgCache = new WeakMap();
    let lastSweptCfg = -1;
    let lastTrimLimit = 0;

    // token -> { url, title } from BTTV / FFZ / 7TV. All three APIs are
    // fetched through the service worker's fixed, permissioned allowlist;
    // a 404 just means the channel isn't registered with that provider.
    let emoteMap = new Map();
    let emoteChannelId = null;
    let emoteGlobalsLoaded = false;
    let emoteFetchInFlight = false;
    let emoteLastFailAt = 0;
    let emoteRoundNo = 0;           // only the newest round may publish
    let emoteRoundId;               // the channel that round is for
    let emoteRetry = null;          // { at, run }: sources that failed in it
    const EMOTE_RETRY_MS = [60000, 300000, 900000];

    function chatFiltersWanted() {
        return !!(highlightMatchers.length || chatBlockMatchers.length || chatBlockUsers.size);
    }

    function chatEngineWanted() {
        return settings.twEnabled && !IS_MOBILE &&
            (settings.twEmotes || settings.twChatLineLimit > 0 ||
             settings.twChatBatchMs > 0 || settings.twSmoothScrollMs > 0 ||
             settings.twShowDeleted || chatFiltersWanted());
    }

    const CHAT_MARKS = ['ytbtw-chat-blocked', 'ytbtw-chat-highlight', 'ytbtw-chat-trimmed'];
    function clearChatMarks(root, names) {
        for (const el of root.querySelectorAll(names.map(n => '.' + n).join(', '))) {
            el.classList.remove(...names);
            delete el.dataset.ytbtwFiltered;
        }
    }

    function ensureChatEngine() {
        const container = document.querySelector('.chat-scrollable-area__message-container');
        if (!chatEngineWanted() || !container) {
            if (chatObserver) {
                chatObserver.disconnect();
                chatObserver = null;
                clearChatMarks(document, CHAT_MARKS);
            }
            revealPending();
            chatContainer = null;
            return;
        }
        // Deleted-message detection needs to see mutations INSIDE lines
        // (Twitch swaps the message body out in place), everything else only
        // needs direct children.
        const wantSubtree = !!settings.twShowDeleted;
        if (container === chatContainer && chatObserver && chatObsSubtree === wantSubtree) return;
        if (chatObserver) chatObserver.disconnect();
        revealPending();
        chatContainer = container;
        chatObsSubtree = wantSubtree;
        lastSweptCfg = -1;      // lines already in it have not been filtered
        chatObserver = new MutationObserver(onChatMutations);
        chatObserver.observe(container, { childList: true, subtree: wantSubtree });
        if (settings.twEmotes) {
            container.querySelectorAll('.chat-line__message').forEach(m => emoteProcess(m));
        }
        trimChat();
    }

    function chatScroller() {
        let el = chatContainer && chatContainer.parentElement;
        while (el) {
            if (el.scrollHeight > el.clientHeight + 10) return el;
            el = el.parentElement;
        }
        return null;
    }

    function isChatPinned() {
        const sc = chatScroller();
        if (!sc) return true;
        return sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 150;
    }

    function onChatMutations(muts) {
        if (retired) return;
        const added = [];    // direct children of the container = new chat lines
        const nested = [];   // deeper additions (only seen in subtree mode)
        for (const m of muts) {
            for (const n of m.addedNodes) {
                if (n.nodeType !== 1) continue;
                if (m.target === chatContainer) added.push(n);
                else nested.push(n);
            }
        }
        if (nested.length && settings.twShowDeleted) nested.forEach(checkDeletedMessage);
        if (!added.length) return;
        // Measures layout, so only when batching or smooth scrolling need it.
        const pinned = (settings.twChatBatchMs > 0 || settings.twSmoothScrollMs > 0) && isChatPinned();
        for (const n of added) {
            if (settings.twEmotes) emoteProcess(n);
            chatFilterProcess(n);
            if (settings.twChatBatchMs > 0 && pinned) {
                n.classList.add('ytbtw-chat-pending');
                pendingReveal.push(n);
            }
        }
        if (settings.twChatBatchMs > 0) {
            if (!batchTimer) {
                batchTimer = setTimeout(() => { batchTimer = null; revealPending(); }, settings.twChatBatchMs);
            }
        } else if (settings.twSmoothScrollMs > 0 && pinned) {
            smoothSlide(added);
        }
        trimChat();
    }

    function revealPending() {
        clearTimeout(batchTimer);
        batchTimer = null;
        const nodes = pendingReveal.splice(0);
        if (!nodes.length) return;
        nodes.forEach(n => n.classList.remove('ytbtw-chat-pending'));
        if (settings.twSmoothScrollMs > 0 && isChatPinned()) smoothSlide(nodes);
    }

    // Slide freshly-revealed messages in: the container is offset down by
    // their total height, then animated back to 0. Purely visual, so it
    // never fights Twitch's own scrollTop management.
    function smoothSlide(nodes) {
        const c = chatContainer;
        if (!c) return;
        let h = 0;
        for (const n of nodes) {
            if (n.isConnected && !n.classList.contains('ytbtw-chat-pending')) h += n.offsetHeight || 0;
        }
        if (h <= 0 || h > 300) return;   // skip huge bursts (initial backlog)
        c.style.transition = 'none';
        c.style.transform = 'translateY(' + h + 'px)';
        void c.offsetHeight;
        c.style.transition = 'transform ' + settings.twSmoothScrollMs + 'ms ease-out';
        c.style.transform = 'translateY(0)';
    }

    // Line limit: HIDE old lines instead of removing them — pulling nodes
    // out from under React causes reconciliation errors. Twitch trims its
    // own backlog (~200), so the hidden set stays bounded.
    function trimChat() {
        const limit = settings.twChatLineLimit;
        if (!chatContainer) return;
        if (limit !== lastTrimLimit) {      // raised or switched off: show them again
            lastTrimLimit = limit;
            clearChatMarks(chatContainer, ['ytbtw-chat-trimmed']);
        }
        if (!limit) return;
        const lines = chatContainer.querySelectorAll('.chat-line__message:not(.ytbtw-chat-trimmed)');
        const excess = lines.length - limit;
        for (let i = 0; i < excess; i++) lines[i].classList.add('ytbtw-chat-trimmed');
    }

    /* ---- chat filters: highlight / block words & users, deleted cache ----
     * Runs on every new chat line (and re-sweeps the backlog when the lists
     * change). Blocked lines are hidden with CSS; highlighted lines get a
     * tinted background and accent border. The message text is also cached
     * for the show-deleted feature.
     * ------------------------------------------------------------------ */
    function fragmentText(node) {
        if (node.nodeType === 3) return node.data;
        if (node.nodeType !== 1) return '';
        if (node.alt) return ' ' + node.alt + ' ';
        return [...node.childNodes].map(fragmentText).join('');
    }

    // Reading order: rendered emotes sit between the words of their fragment.
    function chatLineText(msg) {
        let text = '';
        let last = null;
        for (const frag of msg.querySelectorAll(
            '[data-a-target="chat-message-text"], .chat-line__message--emote, .mention-fragment, a.link-fragment')) {
            if (last && last.contains(frag)) continue;
            last = frag;
            text += fragmentText(frag);
        }
        return text.replace(/\s+/g, ' ').trim();
    }

    function chatFilterProcess(node) {
        if (!node.querySelectorAll) return;
        const wantCache = settings.twShowDeleted;
        const wantFilters = chatFiltersWanted();
        if (!wantCache && !wantFilters) return;
        const msgs = (node.matches && node.matches('.chat-line__message'))
            ? [node]
            : [...node.querySelectorAll('.chat-line__message')];
        for (const msg of msgs) {
            const text = chatLineText(msg);
            if (wantCache && text && !chatMsgCache.has(msg)) chatMsgCache.set(msg, text);
            if (!wantFilters) continue;
            if (msg.dataset.ytbtwFiltered === String(chatCfgVersion)) continue;
            msg.dataset.ytbtwFiltered = String(chatCfgVersion);
            msg.classList.remove('ytbtw-chat-blocked', 'ytbtw-chat-highlight');
            const userEl = msg.querySelector('[data-a-target="chat-message-username"]');
            const login = ((userEl && (userEl.getAttribute('data-a-user') || userEl.textContent)) || '')
                .toLowerCase().trim();
            const lower = text.toLowerCase();
            if ((login && chatBlockUsers.has(login)) ||
                (lower && chatBlockMatchers.some(fn => fn(lower)))) {
                msg.classList.add('ytbtw-chat-blocked');
            } else if (lower && highlightMatchers.some(fn => fn(lower))) {
                msg.classList.add('ytbtw-chat-highlight');
            }
        }
    }

    // Re-apply the filters to the visible backlog after a list change.
    function chatFilterSweep() {
        if (!chatContainer || lastSweptCfg === chatCfgVersion) return;
        lastSweptCfg = chatCfgVersion;
        trimChat();
        if (!chatFiltersWanted()) clearChatMarks(chatContainer, ['ytbtw-chat-blocked', 'ytbtw-chat-highlight']);
        if (!chatFiltersWanted() && !settings.twShowDeleted) return;
        chatContainer.querySelectorAll('.chat-line__message').forEach(m => chatFilterProcess(m));
    }

    // Show-deleted: Twitch swaps a deleted message's body for a "message
    // deleted" notice in place (the line element survives), so the cached
    // text can be re-attached struck-through. Best-effort by nature.
    function checkDeletedMessage(node) {
        try {
            if (!node.closest) return;
            const line = node.closest('.chat-line__message');
            if (!line || line.querySelector('.ytbtw-deleted-restored')) return;
            const stableNotice = node.matches && node.matches(
                '[data-a-target*="deleted" i], [data-test-selector*="deleted" i], ' +
                '[data-a-target*="removed" i], [data-test-selector*="removed" i]'
            ) || node.closest && node.closest(
                '[data-a-target*="deleted" i], [data-test-selector*="deleted" i], ' +
                '[data-a-target*="removed" i], [data-test-selector*="removed" i]'
            );
            const isNotice = stableNotice ||
                /deleted|removed/i.test(String(node.className)) ||
                /message deleted|deleted by|removed by/i.test(node.textContent || '');
            if (!isNotice) return;
            const cached = chatMsgCache.get(line);
            if (!cached) return;
            const span = document.createElement('span');
            span.className = 'ytbtw-deleted-restored';
            span.textContent = ' ' + cached;
            (node.parentElement || line).appendChild(span);
        } catch (e) { /* React may re-render underneath us; never break chat */ }
    }

    /* ---- emote tab-completion -----------------------------------------
     * Tab completes the word being typed against the loaded third-party
     * emote names (channel set first); repeated Tab / Shift+Tab cycles.
     * Twitch's own completion still handles native emotes and @mentions —
     * we only intercept when a third-party name matches. The caret is
     * assumed to sit at the end of the input (where typing puts it).
     * ------------------------------------------------------------------ */
    let tabState = null;
    document.addEventListener('keydown', (e) => {
        if (retired || !settings.twEnabled || !settings.twEmotes || !settings.twTabComplete) return;
        if (!e.target || !e.target.closest) return;
        const input = e.target.closest('div[data-a-target="chat-input"]');
        if (!input) return;
        if (e.key !== 'Tab') { if (e.key !== 'Shift') tabState = null; return; }
        if (!emoteMap.size) return;
        const text = input.textContent || '';
        let st = tabState;
        // The input changed under us (click elsewhere, edits): start fresh.
        if (st && !text.endsWith(st.cands[st.idx])) st = tabState = null;
        if (!st) {
            const m = text.match(/(^|\s)(\S{2,})$/);
            if (!m) return;
            const word = m[2];
            const wl = word.toLowerCase();
            const rank = { channel: 0, global: 1 };
            const cands = [...emoteMap.entries()]
                .filter(([n]) => n.toLowerCase().startsWith(wl) && n !== word)
                .sort((a, b) => (rank[a[1].scope] - rank[b[1].scope]) || a[0].localeCompare(b[0]))
                .map(([n]) => n);
            if (!cands.length) return;   // no third-party match: leave Tab to Twitch
            st = { cands, idx: 0, lastLen: word.length };
        } else {
            st.idx = (st.idx + (e.shiftKey ? st.cands.length - 1 : 1)) % st.cands.length;
        }
        // The Slate ops run in the page world (page-twitch.js); commit the
        // completion optimistically and reset the cycle if the page helper
        // reports the editor was unreachable.
        e.preventDefault();
        e.stopPropagation();
        const name = st.cands[st.idx];
        pageChatOp({ type: 'ytbtw-chat-complete', del: st.lastLen, text: name })
            .then(ok => { if (!ok) tabState = null; });
        st.lastLen = name.length;
        tabState = st;
    }, true);

    /* ---- emotes ------------------------------------------------------ */
    // The chat input's React fiber carries the numeric channel id (needed by
    // the BTTV/7TV/FFZ APIs) — verified live; no network lookup required.
    // The fiber is only reachable from the page world, so page-twitch.js
    // reads it and answers over the bridge, for the next pass. The ID goes
    // with its channel: the emotes of the last one must not follow.
    let pageChannelId = null;
    let pageChannelPath = '';
    function getChannelId() {
        if (location.pathname !== pageChannelPath) {
            pageChannelPath = location.pathname;
            pageChannelId = null;
        }
        window.postMessage({ type: 'ytbtw-channel-id-req' }, location.origin);
        return pageChannelId;
    }

    // A provider that accepts the connection and never answers must not hold
    // back the others (verified 2026-10: api.frankerfacez.com hung for 45 s+
    // while BTTV answered in 63 ms).
    const EMOTE_FETCH_TIMEOUT_MS = 8000;

    async function fetchJson(url) {
        // Content-script fetches on Chromium run under the page's CORS and
        // CSP rules; the background service worker holds host permissions
        // for the three emote APIs, so the request is relayed there.
        let timer = null;
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), EMOTE_FETCH_TIMEOUT_MS);
        });
        try {
            const res = await Promise.race([
                api.runtime.sendMessage({ action: 'ytb-fetch-json', url }),
                timeout
            ]);
            if (!res || !res.ok) throw Object.assign(new Error((res && res.error) || 'fetch failed'), { status: res && res.status });
            return res.data;
        } finally {
            clearTimeout(timer);
        }
    }

    function addEmote(map, name, url, title, scope) {
        if (name && url && !map.has(name)) map.set(name, { url, title, scope });
    }

    function collectFfz(map, data, scope) {
        Object.values((data && data.sets) || {}).forEach(s => (s.emoticons || []).forEach(e => {
            const u = e.urls && (e.urls['2'] || e.urls['1']);
            if (u) addEmote(map, e.name, u.startsWith('//') ? 'https:' + u : u, 'FFZ: ' + e.name, scope);
        }));
    }

    function collect7tv(map, emotes, scope) {
        (emotes || []).forEach(e => {
            const host = e.data && e.data.host;
            if (host && host.url) {
                addEmote(map, e.name, (host.url.startsWith('//') ? 'https:' : '') + host.url + '/2x.webp', '7TV: ' + e.name, scope);
            }
        });
    }

    function collectBttv(map, emotes, scope) {
        (emotes || []).forEach(e =>
            addEmote(map, e.code, 'https://cdn.betterttv.net/emote/' + e.id + '/2x', 'BTTV: ' + e.code, scope));
    }

    function maybeFetchEmotes() {
        if (!settings.twEmotes || !settings.twEnabled || IS_MOBILE) return;
        const id = getChannelId();
        // Another channel: its lists are asked for at once, whatever the last
        // round is still waiting for, and the old channel's emotes go.
        const moved = !!id && id !== emoteRoundId;
        if (moved) {
            emoteMap = new Map([...emoteMap].filter(([, e]) => e.scope !== 'channel'));
        } else {
            if (emoteFetchInFlight) return;
            // After a failed round (all providers unreachable), back off briefly
            // instead of hammering the APIs every pass.
            if (emoteLastFailAt && Date.now() - emoteLastFailAt < 30000) return;
            if (emoteGlobalsLoaded) {
                if (emoteRetry && Date.now() >= emoteRetry.at) emoteRetry.run();
                return;
            }
        }
        const round = ++emoteRoundNo;
        emoteRoundId = id;
        emoteRetry = null;
        // Precedence order: channel emotes win over same-named globals, then
        // BTTV, 7TV, FFZ. Every answer is published as it arrives, so one slow
        // provider never holds back the rest.
        const sources = [];
        if (id) {
            sources.push(
                ['https://api.betterttv.net/3/cached/users/twitch/' + id, (map, d) =>
                    collectBttv(map, [].concat(d.channelEmotes || [], d.sharedEmotes || []), 'channel')],
                ['https://7tv.io/v3/users/twitch/' + id, (map, d) =>
                    collect7tv(map, d && d.emote_set && d.emote_set.emotes, 'channel')],
                ['https://api.frankerfacez.com/v1/room/id/' + id, (map, d) =>
                    collectFfz(map, d, 'channel')]
            );
        }
        sources.push(
            ['https://api.betterttv.net/3/cached/emotes/global', (map, list) =>
                collectBttv(map, list, 'global')],
            ['https://7tv.io/v3/emote-sets/global', (map, d) =>
                collect7tv(map, d && d.emotes, 'global')],
            ['https://api.frankerfacez.com/v1/set/global', (map, d) =>
                collectFfz(map, d, 'global')]
        );
        const parts = sources.map(() => null);
        const publish = () => {
            const map = new Map();
            for (const part of parts) {
                if (part) part.forEach((emote, name) => { if (!map.has(name)) map.set(name, emote); });
            }
            emoteMap = map;
            if (chatContainer) {
                chatContainer.querySelectorAll('.chat-line__message').forEach(m => emoteProcess(m, true));
            }
        };
        const request = (indexes, tries) => {
            emoteFetchInFlight = true;
            emoteRetry = null;
            const failed = [];
            Promise.all(indexes.map(i => fetchJson(sources[i][0]).then(data => {
                if (round !== emoteRoundNo) return;
                const part = new Map();
                sources[i][1](part, data);
                parts[i] = part;
                if (part.size) publish();
            }).catch(e => {
                // 404: the channel is not registered there, which is an answer.
                if (!e || e.status !== 404) failed.push(i);
            }))).then(() => {
                if (round !== emoteRoundNo) return;
                emoteFetchInFlight = false;
                emoteChannelId = id;
                if (parts.some(part => part && part.size)) {
                    emoteGlobalsLoaded = true;
                    emoteLastFailAt = 0;
                    if (failed.length) {
                        emoteRetry = {
                            at: Date.now() + EMOTE_RETRY_MS[Math.min(tries, EMOTE_RETRY_MS.length - 1)],
                            run: () => request(failed, tries + 1)
                        };
                    }
                } else {
                    // Every provider failed (network, permissions): retry later.
                    publish();
                    emoteGlobalsLoaded = false;
                    emoteLastFailAt = Date.now();
                }
            });
        };
        request(sources.map((_, i) => i), 0);
    }

    function emoteProcess(node, force) {
        if (!emoteMap.size || !node.querySelectorAll) return;
        const msgs = (node.matches && node.matches('.chat-line__message'))
            ? [node]
            : [...node.querySelectorAll('.chat-line__message')];
        for (const msg of msgs) {
            for (const frag of msg.querySelectorAll('[data-a-target="chat-message-text"]')) {
                if (frag.dataset.ytbtwEmoted && !force) continue;
                frag.dataset.ytbtwEmoted = '1';
                // Rewrite text nodes in place rather than the whole fragment, so
                // a provider that answers later can still add its emotes beside
                // ones already rendered. Re-runs are no-ops: rendered emotes are
                // images, not text.
                const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
                const texts = [];
                while (walker.nextNode()) texts.push(walker.currentNode);
                for (const textNode of texts) {
                    const tokens = textNode.data.split(/(\s+)/);
                    if (!tokens.some(t => emoteMap.has(t))) continue;
                    const repl = document.createDocumentFragment();
                    for (const t of tokens) {
                        const hit = emoteMap.get(t);
                        if (hit) {
                            const img = document.createElement('img');
                            img.className = 'ytbtw-emote';
                            img.src = hit.url;
                            img.alt = t;
                            img.title = hit.title;
                            repl.appendChild(img);
                        } else {
                            repl.appendChild(document.createTextNode(t));
                        }
                    }
                    textNode.parentNode.replaceChild(repl, textNode);
                }
            }
        }
    }

    /* ---- in-player volume boost ----------------------------------------
     * Same approach as the YouTube side: a 100–500% slider that appears
     * inline next to Twitch's volume control while native volume sits at
     * 100%, boosting through a Web Audio gain node. player-audio.js owns the
     * audio graph, starts a saved boost or compressor by itself as soon as
     * the page may make sound, and leaves a player alone that something else
     * has routed.
     * ------------------------------------------------------------------ */
    // A playback profile's boost. Like YouTube's it lasts for the session:
    // it outlives storage reloads and is never saved.
    let profileVolumeBoost = null;
    // The user's last move of Twitch's own volume, and whether the boost is
    // waiting for Twitch to bring that volume back (see settleBoost).
    let volumeMovedAt = 0, volumePointerDown = false, boostResting = false;
    let settledPlayer = null, settledVolume = null;
    // Scroll-over-player volume: the player the wheel listener is on, the
    // pixels a touchpad has scrolled towards the next step, and its timers.
    let wheelPlayer = null, wheelSum = 0, wheelSumAt = 0, wheelNoticeAt = 0;
    let volOverlayTimer = null, boostSaveTimer = null;

    function playerVideo() {
        return document.querySelector('.video-player__container video') ||
               document.querySelector('video');
    }

    const baseBoost = () => Math.min(5, Math.max(1, settings.twVolumeBoost || 1));
    const wantedBoost = () => profileVolumeBoost != null ? profileVolumeBoost : baseBoost();
    const atFullVolume = v => !!v && v.volume >= 0.99;

    const playerSound = YTBPlayerAudio.create({
        owner: INSTANCE_ID,
        window,
        video: playerVideo,
        // The boost slider only exists at 100% of Twitch's volume, so its
        // boost only counts there. A profile's boost goes on top of any level.
        gain: () => !settings.twEnabled ? 1 :
            profileVolumeBoost != null ? profileVolumeBoost :
                atFullVolume(playerVideo()) ? baseBoost() : 1,
        compressor: () => !!(settings.twEnabled && settings.twCompressorOn),
        changed: () => { updateBoostUI(); markCompressorButton(); }
    });

    const boostBlock = v => playerSound.blockedBy(v);

    const BOOST_SLIDER_TITLE = 'Volume boost: shown while volume is at 100%. Click the % to reset.';
    const BOOST_BLOCK_TOAST = {
        stale: ' needs a page reload: the add-on was updated.',
        forte: ' is off here: Forte already handles this player\'s sound.',
        other: ' is off here: something else already processes this player\'s sound.',
        foreign: ' is off here: this video comes from another site, so the browser would make it silent.'
    };
    const BOOST_BLOCK_TITLE = {
        stale: 'The add-on was updated while this page was open. Reload the page to use the volume boost again.',
        forte: 'Forte already handles this player\'s sound, so this boost stays off. ' +
               'Boost in Forte, or pause Forte on this site and reload the page.',
        other: 'Another add-on, the site, or this add-on before an update already processes this ' +
               'player\'s sound. Routing it twice would double the volume, so this boost stays off. ' +
               'After an update, reloading the page brings it back.',
        foreign: 'This video is a file from another site, as Twitch\'s clips are. The browser gives ' +
               'add-ons nothing but silence for it, so this boost stays off.'
    };

    function noticeBoostBlocked(block, what) {
        toast(what + BOOST_BLOCK_TOAST[block], '');
    }

    // On in the settings, and on a player this add-on can route.
    function compressorActive() {
        return !!settings.twCompressorOn && !boostBlock(playerVideo());
    }

    function markCompressorButton() {
        setPressed(document.querySelector('#ytbtw-clipbar .ytbtw-comp-btn'), compressorActive());
    }

    // An on/off button: its colour, and the state a screen reader tells.
    function setPressed(btn, on) {
        if (!btn) return;
        btn.classList.toggle('ytbtw-active', on);
        btn.setAttribute('aria-pressed', String(on));
    }

    // Returns false when the player's sound belongs to something else and the
    // compressor was therefore left off.
    function setTwCompressor(on, save) {
        if (on) {
            // Called from a click, so the ctx can run. The route itself has
            // the last word: a browser may refuse it.
            const v = playerVideo();
            if (!boostBlock(v)) ensureBoostGraph();
            const block = boostBlock(v);
            if (block) {
                noticeBoostBlocked(block, 'Compressor');
                return false;
            }
        }
        settings.twCompressorOn = on;
        state.settings.twCompressorOn = on;
        playerSound.apply();
        if (save) persist();
        return true;
    }

    // A control was just moved: take the player's sound now.
    function ensureBoostGraph() {
        return playerSound.take();
    }

    // Keep gain and compressor in step with the settings, and start a saved
    // boost or compressor when the page is ready for it. Twitch swaps in a
    // new <video> when the channel changes: that one is picked up here too.
    function applyVolumeBoost() {
        playerSound.start();
    }

    function setVolumeBoost(b, save) {
        b = Math.min(5, Math.max(1, b));
        // Nothing to boost on a player something else has routed. The saved
        // boost is kept for the players where it works. The route itself has
        // the last word: a browser may refuse it with nothing on the element
        // to say so beforehand.
        if (b > 1) {
            const v = playerVideo();
            if (!boostBlock(v)) ensureBoostGraph();
            const block = boostBlock(v);
            if (block) {
                noticeBoostBlocked(block, 'Volume boost');
                return;
            }
        }
        settings.twVolumeBoost = b;
        state.settings.twVolumeBoost = b;
        profileVolumeBoost = null;      // a manual change replaces the profile's
        applyVolumeBoost();
        if (save) persist();
    }

    // The wheel and the shortcuts come in bursts: one write at the end.
    function saveBoostSoon() {
        clearTimeout(boostSaveTimer);
        boostSaveTimer = setTimeout(() => { if (!retired) persist(); }, 500);
    }

    // Moving Twitch's volume below 100% by hand turns the boost off. Twitch
    // also moves it by itself: a stream starts muted at 0 while the browser
    // blocks sound, and a new player starts at 50% (both seen live
    // 2026-12-23, and each used to delete the saved boost on page load).
    // Then the boost only rests until Twitch is back at 100%, unless it is
    // the user who takes it there: that is a new choice, made without boost.
    function settleBoost(v) {
        // The keys that move the volume also scroll the page: only a volume that moved
        // counts, and not the level Twitch puts on a new player before it plays.
        const moved = !!v && v === settledPlayer && v.currentTime !== 0 && v.volume !== settledVolume;
        settledPlayer = v;
        settledVolume = v && v.volume;
        if (!v || !settings.twEnabled || v.muted || v.volume === 0 || baseBoost() <= 1 || boostBlock(v)) return;
        const full = atFullVolume(v);
        // Under a profile's boost the saved one is not what is heard on this channel.
        const byUser = moved && profileVolumeBoost == null &&
            (volumePointerDown || Date.now() - volumeMovedAt < 1500);
        // Away from 100%, or back to it. In between the boost only rests here,
        // and may be in use in another tab.
        if (byUser && full === boostResting) setVolumeBoost(1, true);
        boostResting = !full && baseBoost() > 1;
    }

    // Shortcuts from "Input actions" step the volume in player-controls.js.
    // While a boost is on they step the boost, as the wheel does.
    function onVolumeStep(event) {
        const detail = event && event.detail;
        if (retired || !detail || detail.site !== 'twitch') return;
        volumeMovedAt = Date.now();
        const v = playerVideo();
        if (!settings.twEnabled || !v || v.muted || !atFullVolume(v) ||
            wantedBoost() <= 1 || boostBlock(v)) return;
        const pct = Math.min(500, Math.max(100, Math.round(wantedBoost() * 100) + detail.step));
        setVolumeBoost(pct / 100, false);
        saveBoostSoon();
        updateBoostUI();
        detail.percent = pct;
    }
    document.addEventListener('ytb-volume-step', onVolumeStep);

    // The user's own moves of Twitch's volume: its slider, by mouse and by the
    // keys a slider takes. Not the mute button: a mute keeps the boost.
    function onVolumePointerDown(e) {
        const slider = !retired && volumeSlider();
        const cell = slider && slider.parentElement;
        if (!cell || !cell.contains(e.target)) return;
        volumePointerDown = true;
        volumeMovedAt = Date.now();
    }
    function onVolumePointerUp() {
        if (!volumePointerDown) return;
        volumePointerDown = false;
        volumeMovedAt = Date.now();
    }
    function onVolumeKey(e) {
        if (retired || !/^(?:Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|Home|End)$/.test(e.key)) return;
        const target = e.target;
        if (target && (target.isContentEditable || /^(TEXTAREA|SELECT)$/.test(target.tagName || '') ||
            (target.tagName === 'INPUT' && target.type !== 'range'))) return;
        volumeMovedAt = Date.now();
    }
    document.addEventListener('pointerdown', onVolumePointerDown, true);
    document.addEventListener('pointerup', onVolumePointerUp, true);
    document.addEventListener('pointercancel', onVolumePointerUp, true);
    document.addEventListener('keydown', onVolumeKey, true);

    function updateBoostUI() {
        if (retired) return;
        const v = playerVideo();
        settleBoost(v);
        const wrap = document.getElementById('ytbtw-boost');
        if (!wrap || wrap.dataset.ytbtwOwner !== INSTANCE_ID) return;
        // Routed by something else: the slider shows why it can't be used.
        const block = boostBlock(v);
        const atMax = atFullVolume(v) && !v.muted;
        wrap.classList.toggle('ytbtw-hide', !atMax);
        wrap.classList.toggle('ytbtw-blocked', !!block);
        wrap.title = block ? BOOST_BLOCK_TITLE[block] : BOOST_SLIDER_TITLE;
        const input = wrap.querySelector('input');
        const label = wrap.querySelector('.ytbtw-boost-label');
        const pct = block ? 100 : Math.round(wantedBoost() * 100);
        if (input) {
            input.disabled = !!block;
            if (document.activeElement !== input) input.value = pct;
        }
        if (label) label.textContent = block ? (block === 'stale' ? 'reload' : 'off') : pct + '%';
        wrap.classList.toggle('ytbtw-boosting', pct > 100);
    }

    function ensureBoostSlider() {
        let existing = document.getElementById('ytbtw-boost');
        // A slider built by an updated-away copy of this add-on has listeners
        // bound to that copy: rebuild it as ours.
        if (existing && existing.dataset.ytbtwOwner !== INSTANCE_ID) {
            existing.remove();
            existing = null;
        }
        const volInput = document.querySelector('input[data-a-target="player-volume-slider"]');
        if (!settings.twEnabled || !volInput) {
            if (existing) existing.remove();
            return;
        }
        // Insert right after the layout cell housing the native volume range.
        const anchor = volInput.parentElement && volInput.parentElement.parentElement;
        if (!anchor || !anchor.parentElement) return;
        let wrap = existing;
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.id = 'ytbtw-boost';
            wrap.dataset.ytbtwOwner = INSTANCE_ID;
            wrap.title = BOOST_SLIDER_TITLE;
            const input = document.createElement('input');
            input.type = 'range';
            input.setAttribute('aria-label', 'Volume boost in percent');
            input.min = '100';
            input.max = '500';
            input.step = '5';
            const label = document.createElement('span');
            label.className = 'ytbtw-boost-label';
            wrap.appendChild(input);
            wrap.appendChild(label);
            input.addEventListener('input', (e) => {
                e.stopPropagation();
                const pct = parseInt(input.value, 10) || 100;
                const v = playerVideo();
                if (v) setNativeVolume(v, 100);
                setVolumeBoost(pct / 100, false);
                updateBoostUI();
            });
            input.addEventListener('change', () => persist());
            label.addEventListener('click', (e) => {
                e.stopPropagation();
                const block = boostBlock(playerVideo());
                if (block) {
                    noticeBoostBlocked(block, 'Volume boost');
                    return;
                }
                setVolumeBoost(1, true);
                updateBoostUI();
            });
        }
        if (wrap.parentNode !== anchor.parentNode || wrap.previousElementSibling !== anchor) {
            anchor.insertAdjacentElement('afterend', wrap);
        }
        const v = playerVideo();
        if (v && v.dataset.ytbtwVolListener !== INSTANCE_ID) {
            v.dataset.ytbtwVolListener = INSTANCE_ID;
            v.addEventListener('volumechange', updateBoostUI);
        }
        updateBoostUI();
    }

    /* ---- scroll over the player for volume ---------------------------
     * Twitch does nothing with the wheel over its player. It also does not
     * notice a volume written to the <video> element: the sound changes,
     * but its slider stays where it was, nothing is saved, and a reload
     * brings the old level back. A change made through its own slider moves
     * the slider, is saved (localStorage "volume") and unmutes a muted
     * player (all verified live 2026-11-27, signed out). So the wheel and
     * the boost slider set the volume through that slider, and write the
     * element only when the player has none or did not take the change.
     * ------------------------------------------------------------------ */
    function volumeSlider() {
        return document.querySelector('input[data-a-target="player-volume-slider"]');
    }

    // Twitch's volume as its slider shows it, 0-100. A muted player reads 0.
    function nativeVolume(v) {
        return v.muted ? 0 : Math.round(v.volume * 100);
    }

    function setNativeVolume(v, pct) {
        const level = Math.min(100, Math.max(0, Math.round(pct))) / 100;
        const at = value => Math.abs(value - level) < 0.006;
        const slider = volumeSlider();
        if (v.muted ? level === 0 : at(v.volume) && (!slider || at(parseFloat(slider.value)))) return;
        if (slider) {
            // A content script's write lands on the input's own setter, past
            // the value tracker React keeps on the page's side, so React sees
            // a new value when the event arrives and runs Twitch's handler.
            try {
                slider.value = String(level);
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
            } catch (e) { /* the element below */ }
        }
        if (level > 0 && v.muted) v.muted = false;
        if (!at(v.volume)) v.volume = level;
    }

    function showVolumeOverlay(player, text) {
        let el = document.getElementById('ytbtw-vol-overlay');
        if (el && (el.dataset.ytbtwOwner !== INSTANCE_ID || el.parentNode !== player)) {
            el.remove();
            el = null;
        }
        if (!el) {
            el = document.createElement('div');
            el.id = 'ytbtw-vol-overlay';
            el.dataset.ytbtwOwner = INSTANCE_ID;
            player.appendChild(el);
        }
        el.textContent = text;
        el.classList.add('ytbtw-show');
        clearTimeout(volOverlayTimer);
        volOverlayTimer = setTimeout(() => el.classList.remove('ytbtw-show'), 900);
    }

    // The listener sits on the player, not the document: a non-passive wheel
    // listener makes the browser wait for this script before every scroll it
    // covers. Twitch keeps one player element across in-page navigation.
    function ensureWheelListener() {
        const v = !retired && settings.twEnabled && settings.twWheelVolume ? playerVideo() : null;
        const player = v && v.closest ? v.closest('[data-a-target="video-player"]') : null;
        if (player === wheelPlayer) return;
        if (wheelPlayer) wheelPlayer.removeEventListener('wheel', onPlayerWheel, true);
        wheelPlayer = player;
        if (player) player.addEventListener('wheel', onPlayerWheel, { capture: true, passive: false });
    }

    // Only the player someone is watching. The featured stream on the front
    // page tops a page people scroll, and the mini player floats over the
    // page being browsed; Twitch names both on the player element (verified
    // live 2026-11-27: data-a-player-type "frontpage" and "site_mini", and
    // data-a-player-state "mini" on the mini player's frame).
    function wheelVolumeApplies(player) {
        const type = player.getAttribute('data-a-player-type');
        return type !== 'frontpage' && type !== 'site_mini' && !player.closest(
            '[data-a-player-state="mini"], [data-a-target="front-page-carousel"], .front-page-carousel');
    }

    // Menus, dialogs and this add-on's chat overlay sit inside the player and
    // scroll by themselves.
    function wheelBelongsToPanel(target, player) {
        if (!target || !target.closest) return false;
        const panel = target.closest(
            '#ytbtw-chat-overlay, [data-a-target="player-settings-menu"], [role="dialog"], [role="menu"]');
        if (panel && player.contains(panel)) return true;
        for (let el = target; el && el !== player; el = el.parentElement) {
            if (el.scrollHeight > el.clientHeight + 1) {
                const overflow = getComputedStyle(el).overflowY;
                if (overflow === 'auto' || overflow === 'scroll') return true;
            }
        }
        return false;
    }

    // One step per wheel notch. A touchpad, and every wheel in Chromium,
    // reports pixels in many small events: those add up to a step.
    // A notch is 3 lines or more on Windows and Linux (fractions from a
    // high-resolution wheel), and may be a single one on macOS. Where the system
    // is set to fewer, two or three notches make a step, however slowly they come.
    function wheelLines() {
        return typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '') ? 1 : 3;
    }
    function wheelSteps(e, mode) {
        if (mode === 2) return e.deltaY < 0 ? 1 : -1;
        const now = Date.now();
        if ((mode !== 1 && now - wheelSumAt > 400) || (wheelSum < 0) !== (e.deltaY < 0)) wheelSum = 0;
        wheelSumAt = now;
        wheelSum += e.deltaY;
        if (Math.abs(wheelSum) < (mode === 1 ? wheelLines() : 50)) return 0;
        const step = wheelSum < 0 ? 1 : -1;
        wheelSum = 0;
        return step;
    }

    // Scroll over the player to change volume: Twitch's own up to 100%, the
    // boost from there to 500%.
    function onPlayerWheel(e) {
        if (retired || e.ctrlKey) return;
        if (!settings.twEnabled || !settings.twWheelVolume) return;
        const player = wheelPlayer;
        const v = playerVideo();
        if (!player || !v || !player.contains(v) || !wheelVolumeApplies(player)) return;
        if (wheelBelongsToPanel(e.target, player)) return;
        // Before any delta: Firefox answers in lines only to a page that asks for
        // the mode first, and then does so for every later listener too.
        const mode = e.deltaMode;
        if (!e.deltaY) return;
        e.preventDefault();
        e.stopPropagation();
        const step = wheelSteps(e, mode);
        if (!step) return;
        // On a player something else has routed the wheel stops at 100%, and
        // the saved boost is left as it is.
        const block = boostBlock(v);
        const savedBoost = settings.twVolumeBoost || 1;
        const boosting = !block && wantedBoost() > 1 && !v.muted && atFullVolume(v);
        const cur = boosting ? Math.round(wantedBoost() * 100) : nativeVolume(v);
        volumeMovedAt = Date.now();
        const next = Math.min(block ? 100 : 500, Math.max(0, cur + step * 5));
        if (block && cur >= 100 && step > 0 && Date.now() - wheelNoticeAt > 4000) {
            wheelNoticeAt = Date.now();     // the wheel fires in bursts: say it once
            noticeBoostBlocked(block, 'Volume boost');
        }
        if (next <= 100) {
            if (boosting) setVolumeBoost(1, false);
            setNativeVolume(v, next);
        } else {
            setNativeVolume(v, 100);
            setVolumeBoost(next / 100, false);
        }
        const boost = settings.twVolumeBoost || 1;
        if (boost !== savedBoost) saveBoostSoon();
        // What was reached, not what was asked for: the route can be refused.
        const shown = boost > 1 && !boostBlock(v) ? Math.round(boost * 100) : nativeVolume(v);
        showVolumeOverlay(player, (shown ? '🔊 ' : '🔇 ') + shown + '%');
        updateBoostUI();
    }

    /* ---- third-party emote picker ------------------------------------
     * A button next to Twitch's own emote picker opens a searchable panel
     * of the loaded BTTV/FFZ/7TV emotes (channel + global). Clicking one
     * types its name into the chat input; other third-party-emote users
     * see it rendered.
     * ------------------------------------------------------------------ */
    function ensureEmotePicker() {
        const anchor = document.querySelector('button[data-a-target="emote-picker-button"]');
        const existing = document.getElementById('ytbtw-picker-btn');
        const want = settings.twEnabled && settings.twEmotes && anchor;
        if (!want) {
            if (existing) existing.remove();
            closeEmotePanel();
            return;
        }
        if (existing && existing.dataset.ytbtwOwner === INSTANCE_ID &&
                anchor.parentElement && anchor.parentElement.contains(existing)) return;
        if (existing) existing.remove();
        const btn = document.createElement('button');
        btn.id = 'ytbtw-picker-btn';
        btn.dataset.ytbtwOwner = INSTANCE_ID;
        btn.type = 'button';
        btn.title = 'Third-party emotes (BTTV / FFZ / 7TV): click one to type its name';
        btn.setAttribute('aria-label', 'Third-party emotes');
        btn.setAttribute('aria-expanded', 'false');
        btn.textContent = '😼';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (document.getElementById('ytbtw-picker-panel')) closeEmotePanel();
            else openEmotePanel(btn);
        });
        anchor.parentElement.insertBefore(btn, anchor);
    }

    function emotePanelOutside(e) {
        const p = document.getElementById('ytbtw-picker-panel');
        if (!p) { closeEmotePanel(); return; }
        if (e.target === p || p.contains(e.target)) return;
        const btn = document.getElementById('ytbtw-picker-btn');
        if (btn && (e.target === btn || btn.contains(e.target))) return;
        closeEmotePanel();
    }

    function closeEmotePanel() {
        const p = document.getElementById('ytbtw-picker-panel');
        if (p) p.remove();
        const btn = document.getElementById('ytbtw-picker-btn');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', emotePanelOutside, true);
    }

    function openEmotePanel(btn) {
        closeEmotePanel();
        const rect = btn.getBoundingClientRect();
        const panel = document.createElement('div');
        panel.id = 'ytbtw-picker-panel';
        panel.style.right = Math.max(8, window.innerWidth - rect.right - 160) + 'px';
        panel.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
        panel.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            closeEmotePanel();
            btn.focus();
        });
        const search = document.createElement('input');
        search.type = 'text';
        search.setAttribute('aria-label', 'Search emotes');
        search.placeholder = emoteMap.size ? 'Search ' + emoteMap.size + ' emotes…' : 'Emotes still loading…';
        const grid = document.createElement('div');
        grid.className = 'ytbtw-picker-grid';
        const render = () => {
            const q = search.value.trim().toLowerCase();
            grid.textContent = '';
            let shown = 0;
            for (const scope of ['channel', 'global']) {
                const items = [...emoteMap.entries()]
                    .filter(([n, e]) => e.scope === scope && (!q || n.toLowerCase().includes(q)));
                if (!items.length) continue;
                const head = document.createElement('div');
                head.className = 'ytbtw-picker-head';
                head.textContent = scope === 'channel' ? 'This channel' : 'Global';
                grid.appendChild(head);
                for (const [name, e] of items) {
                    if (++shown > 400) break;
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.title = e.title;
                    const img = document.createElement('img');
                    img.src = e.url;
                    img.alt = name;
                    img.loading = 'lazy';
                    b.appendChild(img);
                    b.addEventListener('click', (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        chatInsert(name + ' ').then(ok => {
                            if (!ok) toast('Couldn’t reach the chat input', name);
                        });
                    });
                    grid.appendChild(b);
                }
                if (shown > 400) break;
            }
            if (!shown) {
                const empty = document.createElement('div');
                empty.className = 'ytbtw-picker-head';
                empty.textContent = emoteMap.size
                    ? 'No matches.'
                    : (emoteLastFailAt
                        ? 'Couldn’t load emotes — retrying automatically.'
                        : 'Emotes are still loading — try again in a moment.');
                grid.appendChild(empty);
            }
        };
        search.addEventListener('input', render);
        panel.appendChild(search);
        panel.appendChild(grid);
        document.body.appendChild(panel);
        btn.setAttribute('aria-expanded', 'true');
        render();
        search.focus();
        document.addEventListener('pointerdown', emotePanelOutside, true);
    }

    /* ==================================================================
     * 6c. Clip download (clip pages only — clips are plain MP4s).
     * ================================================================== */
    function isClipPage() {
        if (IS_CLIPS_HOST) return /^\/[A-Za-z0-9][\w-]*$/.test(location.pathname) && !location.pathname.startsWith('/create');
        return /^\/[^/]+\/clip\//.test(location.pathname);
    }

    function ensureClipDownload() {
        if (IS_MOBILE) return;
        const existing = document.getElementById('ytbtw-clipdl');
        const video = document.querySelector('video');
        const src = (video && video.src && /^https:/.test(video.src)) ? video.src : null;
        const want = settings.twEnabled && settings.twClipDownload && isClipPage() && src;
        if (!want) {
            if (existing) existing.remove();
            return;
        }
        if (existing) { existing.dataset.src = src; return; }
        const btn = document.createElement('button');
        btn.id = 'ytbtw-clipdl';
        btn.textContent = '⬇ Download clip';
        btn.title = 'Save this clip as an MP4';
        btn.dataset.src = src;
        btn.addEventListener('click', onClipDownload);
        document.body.appendChild(btn);
    }

    async function onClipDownload(e) {
        const btn = e.currentTarget;
        const src = btn.dataset.src;
        const name = (location.pathname.split('/').filter(Boolean).pop() || 'clip') + '.mp4';
        btn.disabled = true;
        btn.textContent = '⬇ Downloading…';
        try {
            const r = await fetch(src);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const blob = await r.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            btn.textContent = '✓ Downloaded';
        } catch (err) {
            // CORS or network refusal: open the MP4 directly instead.
            window.open(src, '_blank');
            btn.textContent = '⬇ Opened in new tab';
        }
        setTimeout(() => { btn.disabled = false; btn.textContent = '⬇ Download clip'; }, 3000);
    }

    /* ==================================================================
     * 6d. Screenshot: grab the current frame off the <video> (Twitch plays
     * through MSE, so the canvas isn't tainted).
     * ================================================================== */
    function currentChannelLogin() {
        return loginFromHref('/' + (location.pathname.split('/')[1] || ''));
    }

    function takeScreenshot() {
        const v = playerVideo();
        if (!v || !v.videoWidth) { toast('No frame to capture yet', ''); return; }
        try {
            const c = document.createElement('canvas');
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            c.getContext('2d').drawImage(v, 0, 0);
            const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
            const name = 'twitch-' + (currentChannelLogin() || 'stream') + '-' + stamp + '.png';
            c.toBlob((blob) => {
                if (!blob) { toast('Screenshot failed', ''); return; }
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = name;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
                toast('Screenshot saved', name);
            }, 'image/png');
        } catch (e) {
            toast('Screenshot failed', '');
        }
    }

    /* ==================================================================
     * 6e. Speed hotkeys on VODs and clips ([ slower, ] faster, \ reset).
     * Live streams are left alone — changing the rate there only fights
     * the latency buffer.
     * ================================================================== */
    function isSpeedablePage() {
        return /^\/videos\/\d+/.test(location.pathname) || isClipPage();
    }

    document.addEventListener('keydown', (e) => {
        if (retired || sharedInputActionsEnabled || !settings.twEnabled || !settings.twSpeedHotkeys || IS_MOBILE) return;
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key !== '[' && e.key !== ']' && e.key !== '\\') return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || ''))) return;
        if (!isSpeedablePage()) return;
        const v = playerVideo();
        if (!v) return;
        let r = v.playbackRate || 1;
        if (e.key === '[') r -= 0.25;
        else if (e.key === ']') r += 0.25;
        else r = 1;
        r = Math.min(8, Math.max(0.1, Math.round(r * 100) / 100));
        v.playbackRate = r;
        e.preventDefault();
        e.stopPropagation();
        toast('Speed ' + r + '×', '');
    }, true);

    /* ==================================================================
     * 6f. Stream uptime chip next to the viewer count.
     * The start time comes from the Apollo cache reached through a React
     * fiber (same page-world plumbing as the chat editor). The SSR LD+JSON
     * block no longer carries it (verified live 2026-10: an @graph
     * ProfilePage without `publication`). Best-effort — when the cache
     * yields no time, no chip is shown.
     * ================================================================== */
    let uptimeCache = { login: null, start: 0, at: 0 };

    // The stream start time sits in Twitch's Apollo cache, reachable only
    // from the page world; page-twitch.js walks the fiber tree there and
    // answers over the bridge. The reply goes into the uptime cache below, so
    // the chip appears, or follows a new stream, on the next pass.
    const pageStreamStarts = Object.create(null);
    const pageStreamStartAskedAt = Object.create(null);
    function streamStartFromApollo(login) {
        const lastAsked = pageStreamStartAskedAt[login] || 0;
        if (Date.now() - lastAsked > 5000) {
            pageStreamStartAskedAt[login] = Date.now();
            window.postMessage({ type: 'ytbtw-stream-start-req', login }, location.origin);
        }
        return pageStreamStarts[login] || 0;    // until the reply replaces it
    }

    window.addEventListener('message', (e) => {
        if (e.source !== window || !e.data) return;
        if (e.data.type === 'ytbtw-channel-id') {
            if (e.data.id) pageChannelId = String(e.data.id);
        } else if (e.data.type === 'ytbtw-stream-start' && e.data.login && e.data.start) {
            pageStreamStarts[e.data.login] = e.data.start;
            if (uptimeCache.login === e.data.login) Object.assign(uptimeCache, { start: e.data.start, misses: 0 });
        }
    });

    function formatUptime(ms) {
        const mins = Math.floor(ms / 60000);
        const h = Math.floor(mins / 60), m = mins % 60;
        return h > 0 ? h + 'h ' + m + 'm' : m + 'm';
    }

    function ensureUptime() {
        const existing = document.getElementById('ytbtw-uptime');
        const login = currentChannelLogin();
        const viewers = document.querySelector('[data-a-target="animated-channel-viewers-count"]');
        if (!settings.twEnabled || !settings.twUptime || !login || !viewers) {
            if (existing) existing.remove();
            return;
        }
        // Twitch's own data can arrive after the first look: ask again soon,
        // and rarely once a page has shown that it never has a start time.
        const same = uptimeCache.login === login;
        const misses = same ? uptimeCache.misses || 0 : 0;
        const maxAge = !misses ? 300000 : misses < 12 ? 5000 : 60000;
        if (!same || Date.now() - uptimeCache.at >= maxAge) {
            const start = streamStartFromApollo(login);
            uptimeCache = { login, start, at: Date.now(), misses: start ? 0 : misses + 1 };
        }
        if (!uptimeCache.start || uptimeCache.start > Date.now()) {
            if (existing) existing.remove();
            return;
        }
        let chip = existing;
        if (!chip || chip.previousElementSibling !== viewers) {
            if (chip) chip.remove();
            chip = document.createElement('span');
            chip.id = 'ytbtw-uptime';
            chip.title = 'Stream uptime';
            viewers.insertAdjacentElement('afterend', chip);
        }
        chip.textContent = '⏱ ' + formatUptime(Date.now() - uptimeCache.start);
    }

    /* ==================================================================
     * 6g. Sidebar hover previews: a live thumbnail (Twitch's own preview
     * CDN, refreshed server-side every few minutes) floats next to the
     * side-nav entry under the cursor. Image-only, so no extra bandwidth
     * beyond one JPEG per hover.
     * ================================================================== */
    let previewTimer = null;

    function hidePreview() {
        clearTimeout(previewTimer);
        previewTimer = null;
        const p = document.getElementById('ytbtw-preview');
        if (p) p.remove();
    }

    function showPreview(login, rect) {
        hidePreview();
        const panel = document.createElement('div');
        panel.id = 'ytbtw-preview';
        panel.dataset.login = login;
        const img = document.createElement('img');
        // Cache-bust every 30 s so a long session doesn't show stale frames.
        img.src = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login +
                  '-440x248.jpg?ytbtw=' + Math.floor(Date.now() / 30000);
        img.alt = login;
        img.addEventListener('error', hidePreview);
        const cap = document.createElement('div');
        cap.className = 'ytbtw-preview-cap';
        cap.textContent = login;
        panel.appendChild(img);
        panel.appendChild(cap);
        panel.style.left = Math.round(rect.right + 10) + 'px';
        panel.style.top = Math.round(Math.max(8, Math.min(window.innerHeight - 290, rect.top - 8))) + 'px';
        document.body.appendChild(panel);
    }

    document.addEventListener('mouseover', (e) => {
        if (retired || IS_MOBILE || IS_CLIPS_HOST) return;
        if (!settings.twEnabled || !settings.twHoverPreviews) return;
        const card = e.target && e.target.closest && e.target.closest('.side-nav-card');
        if (!card) { hidePreview(); return; }
        const a = card.matches('a[href]') ? card : card.querySelector('a[href]');
        const login = a && loginFromHref(a.getAttribute('href'));
        // Skip offline rows (grey avatar) and blocked channels.
        const offline = card.querySelector('[class*="offline" i], .side-nav-card__avatar--offline');
        if (!login || offline || blockedLogins.has(login)) { hidePreview(); return; }
        // Already showing this channel: don't rebuild on every mouse move.
        const shown = document.getElementById('ytbtw-preview');
        if (shown && shown.dataset.login === login) return;
        clearTimeout(previewTimer);
        const rect = card.getBoundingClientRect();
        previewTimer = setTimeout(() => showPreview(login, rect), 150);
    }, true);

    // The sidebar sits at the window's edge: nothing is moused over after that.
    document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) hidePreview(); }, true);

    /* ==================================================================
     * 7. Toast
     * ================================================================== */
    let toastTimer = null;
    function toast(message, accent, onUndo) {
        let el = document.getElementById('ytbtw-toast');
        if (!el) {
            if (!document.body) return;
            el = document.createElement('div');
            el.id = 'ytbtw-toast';
            el.setAttribute('role', 'status');
            document.body.appendChild(el);
        }
        el.textContent = message;
        if (accent) {
            el.appendChild(document.createTextNode(' '));
            const span = document.createElement('span');
            span.className = 'ytbtw-toast-accent';
            span.textContent = accent;
            el.appendChild(span);
        }
        if (onUndo) {
            const btn = document.createElement('button');
            btn.className = 'ytbtw-undo';
            btn.textContent = 'Undo';
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                el.classList.remove('ytbtw-show');
                try { onUndo(); } catch (err) { /* ignore */ }
            });
            el.appendChild(btn);
        }
        void el.offsetWidth;
        el.classList.add('ytbtw-show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('ytbtw-show'), onUndo ? 5000 : 2600);
    }

    /* ==================================================================
     * 8. Context-menu actions relayed from the background script
     * ================================================================== */
    document.addEventListener('contextmenu', (e) => {
        if (retired) return;
        lastContextTarget = e.target;
    }, true);

    // Only a link to Twitch itself names a channel: chat is full of links like
    // "twitter.com/name", and what follows clips.twitch.tv/ is a clip.
    function loginFromLink(a) {
        try {
            const url = new URL(a.getAttribute('href') || '', location.origin);
            return /^(www\.|m\.)?twitch\.tv$/.test(url.hostname) ? loginFromHref(url.pathname) : null;
        } catch (e) { return null; }
    }

    function channelFromTarget(target) {
        if (target && target.closest) {
            const a = target.closest('a[href]');
            const login = a && loginFromLink(a);
            if (login) return login;
            const art = target.closest('article');
            if (art) {
                for (const link of art.querySelectorAll('a[href]')) {
                    const found = loginFromLink(link);
                    if (found) return found;
                }
            }
        }
        return IS_CLIPS_HOST ? null : loginFromHref('/' + location.pathname.split('/')[1]);
    }

    /* Which category a right-click means (verified live 2026-11-01). The
     * target's own category link wins. Otherwise the card it sits on decides:
     * a thumbnail, title, padding or tag pill (the "IRL" pill on Browse cards
     * is a sibling <button>, not inside a link) means that card's category,
     * and must never fall through to the page's: on a channel page that
     * would block the watched stream's category instead. Sidebar cards show
     * their category as plain text only, so the name is looked up against a
     * category link elsewhere on the page. Home-page shelf headings such as
     * "Just Chatting & IRL" link to /directory/collection/…, a curated mix of
     * categories the page never lists, so those get their own message. */
    const CATEGORY_LINK_SEL = 'a[href^="/directory/category/"], a[href^="/directory/game/"]';
    const CATEGORY_CARD_SEL = 'article, .side-nav-card, [data-a-target="front-page-carousel"]';
    const COLLECTION_PATH_RE = /^\/directory\/collection\/[^/?#]+/;

    function linkPath(a) {
        try { return new URL(a.getAttribute('href') || '', location.href).pathname; }
        catch (e) { return ''; }
    }

    function categoryLinkName(link, scope) {
        // Shelf cards wrap name, tag and viewer count in one link, and the
        // name is its first titled element. Browse box art is image-only, so
        // fall back to a link with the same href that has text.
        const titled = link.querySelector('[title]');
        if (titled) return titled.getAttribute('title').trim().slice(0, 80);
        const href = link.getAttribute('href');
        for (const a of [link, ...(scope ? scope.querySelectorAll('a[href]') : [])]) {
            const text = a.getAttribute('href') === href ? (a.textContent || '').trim() : '';
            if (text) return text.slice(0, 80);
        }
        return '';
    }

    function categoryInCard(card) {
        // Fail closed: a container naming more than one category isn't a card.
        const links = [...card.querySelectorAll(CATEGORY_LINK_SEL)]
            .filter(a => catSlugFromHref(a.getAttribute('href')));
        const slugs = new Set(links.map(a => catSlugFromHref(a.getAttribute('href'))));
        if (slugs.size !== 1) return null;
        return { slug: [...slugs][0], name: categoryLinkName(links[0], card) };
    }

    function categoryByName(name) {
        const want = name.toLowerCase();
        for (const link of document.querySelectorAll(CATEGORY_LINK_SEL)) {
            const slug = catSlugFromHref(link.getAttribute('href'));
            if (slug && categoryLinkName(link, cellOf(link)).toLowerCase() === want) return { slug, name };
        }
        return null;
    }

    function categoryFromTarget(target) {
        if (target && target.closest) {
            const a = target.closest('a[href]');
            const slug = a && catSlugFromHref(linkPath(a));
            if (slug) return { slug, name: categoryLinkName(a, a.closest(CATEGORY_CARD_SEL) || cellOf(a)) };
            if (a && COLLECTION_PATH_RE.test(linkPath(a))) return { slug: '', collection: true };
            const card = target.closest(CATEGORY_CARD_SEL) || cellOf(target);
            if (card) {
                const found = categoryInCard(card);
                if (found) return found;
                const label = card.querySelector(
                    '[data-a-target="side-nav-card-metadata"] p[title]:not([data-a-target="side-nav-title"])');
                const name = label && label.getAttribute('title').trim();
                return name ? (categoryByName(name) || { slug: '', name }) : null;
            }
        }
        // Category page itself, or the stream's category link on a channel page.
        const pageSlug = catSlugFromHref(location.pathname);
        if (pageSlug) return { slug: pageSlug, name: '' };
        if (COLLECTION_PATH_RE.test(location.pathname)) return { slug: '', collection: true };
        const streamCat = document.querySelector('a[data-a-target="stream-game-link"], [data-a-target="stream-game-link"] a');
        if (streamCat) {
            return {
                slug: catSlugFromHref(streamCat.getAttribute('href')),
                name: (streamCat.textContent || '').trim().slice(0, 80)
            };
        }
        return null;
    }

    function blockChannelAction() {
        const login = channelFromTarget(lastContextTarget);
        if (!login) { toast('Couldn’t work out which channel that is', ''); return; }
        if (blockedLogins.has(login)) { toast('Already blocked', login); return; }
        state.twitchBlockedChannels.push({ login, name: '', addedAt: Date.now() });
        persist();
        toast('Blocked channel', login, () => {
            state.twitchBlockedChannels = state.twitchBlockedChannels.filter(c => c.login !== login);
            persist();
        });
    }

    function blockCategoryAction() {
        const info = categoryFromTarget(lastContextTarget);
        if (info && info.collection) {
            toast('That’s a collection of categories. Right-click a stream in it to block its category', '');
            return;
        }
        if (info && !info.slug && info.name) { toast('Open the channel to block', info.name); return; }
        if (!info || !info.slug) { toast('Couldn’t work out which category that is', ''); return; }
        if (blockedCatSlugs.has(info.slug)) { toast('Already blocked', info.name || info.slug); return; }
        state.twitchBlockedCategories.push({ slug: info.slug, name: info.name || '', addedAt: Date.now() });
        persist();
        toast('Blocked category', info.name || info.slug, () => {
            state.twitchBlockedCategories = state.twitchBlockedCategories.filter(c => c.slug !== info.slug);
            persist();
        });
    }

    api.runtime.onMessage.addListener((msg) => {
        if (!msg || !msg.action || retired) return;
        switch (msg.action) {
            case 'ytbtw-block-channel':  blockChannelAction(); break;
            case 'ytbtw-block-category': blockCategoryAction(); break;
        }
    });

    /* ==================================================================
     * 9. Incremental main pass + boot
     * ================================================================== */
    // A profile's boost applies while its channel plays. A channel whose
    // profile has none goes back to the user's own boost.
    function applyPlaybackProfile(detail) {
        const wanted = detail && detail.volumeBoost != null ? Number(detail.volumeBoost) : null;
        if (wanted !== null && !Number.isFinite(wanted)) return;
        profileVolumeBoost = wanted === null ? null : Math.min(5, Math.max(1, wanted));
        applyVolumeBoost();
        updateBoostUI();
    }

    function initTwitchExperience() {
        const module = typeof globalThis !== 'undefined' &&
            globalThis.YTBTW_TWITCH_EXPERIENCE;
        if (!module || typeof module.createController !== 'function') return;
        try {
            twitchExperience = module.createController({
                api,
                document,
                window,
                location,
                console,
                getVideo: playerVideo,
                applyPlaybackProfile,
                toast
            });
            twitchExperience.updateState(rawStorageData);
        } catch (e) {
            twitchExperience = null;
            console.warn('[YT/Twitch Enhancer] Twitch experience tools unavailable:', e);
        }
    }

    function startLifecycleInterval(callback, ms) {
        const id = setInterval(callback, ms);
        lifecycleIntervals.add(id);
        return id;
    }

    function runAll(fullScan) {
        if (retired) return;
        const scan = fullScan !== false;
        if (!settings.twEnabled) {
            if (scan) unhideAll();
            ensureClipBar();
            ensureChatEngine();
            ensureClipDownload();
            ensureEmotePicker();
            ensureBoostSlider();
            playerSound.apply();        // off: back to 100%, no compressor
            ensureWheelListener();
            ensureUptime();
            hidePreview();
            return;
        }
        if (scan) scanCards(document, true);
        pauseCarousel();
        runClaims();
        applyVolumeBoost();
        if (!IS_MOBILE) {
            ensureClipBar();
            ensureChatEngine();
            chatFilterSweep();
            ensureClipDownload();
            ensureEmotePicker();
            ensureBoostSlider();
            ensureWheelListener();
            ensureUptime();
            maybeFetchEmotes();
        }
    }

    function onStorageChanged(changes, area) {
        if (retired || area !== 'local' || !changes[STORAGE_KEY]) return;
        rawStorageData = changes[STORAGE_KEY].newValue || {};
        if (twitchExperience) twitchExperience.updateState(rawStorageData);
        const incoming = JSON.stringify(normalize(rawStorageData));
        if (incoming === lastSerialized) return;
        lastSerialized = incoming;
        state = normalize(rawStorageData);
        stateLoaded = true;
        settings = Object.assign({}, DEFAULT_SETTINGS, state.settings);
        if (IS_CLIPS_HOST) {
            refreshInputActions();
            applyVolumeBoost();
        } else {
            rebuildDerived();
            runAll(true);
        }
    }
    api.storage.onChanged.addListener(onStorageChanged);

    function ownedExperienceNode(node) {
        const element = node && (node.nodeType === 1 ? node : node.parentElement);
        return !!(element && element.closest && element.closest(
            '#ytbtw-player-experience, #ytbtw-player-panel, #ytbtw-sidebar-tools, ' +
            '#ytbtw-sidebar-manager, #ytbtw-chat-overlay, .ytbtw-sidebar-actions'
        ));
    }

    function mutationOnlyTouchesExperienceUi(record) {
        if (!record) return true;
        if (ownedExperienceNode(record.target)) return true;
        if (record.type !== 'childList' || !record.addedNodes ||
                !record.addedNodes.length) return false;
        return [...record.addedNodes].every(ownedExperienceNode);
    }

    function mutationInsideChatMessages(record) {
        const target = record && record.target && (record.target.nodeType === 1
            ? record.target : record.target.parentElement);
        return !!(target && target.closest &&
            target.closest('.chat-scrollable-area__message-container'));
    }

    function mutationNeedsMaintenance(record) {
        if (!record || record.type !== 'childList' || !record.addedNodes ||
                mutationInsideChatMessages(record)) return false;
        return [...record.addedNodes].some(node => node && node.nodeType === 1);
    }

    function scheduleMaintenance() {
        if (retired || maintenanceTimer) return;
        maintenanceTimer = setTimeout(() => {
            maintenanceTimer = null;
            runAll(false);
        }, 180);
    }

    function bootObserver() {
        if (retired) return;
        if (!document.body) {
            requestAnimationFrame(bootObserver);
            return;
        }
        mainObserver = new MutationObserver(records => {
            if (retired) return;
            const relevant = records.filter(record => !mutationOnlyTouchesExperienceUi(record));
            if (relevant.length) {
                const structural = relevant.filter(record => !mutationInsideChatMessages(record));
                if (structural.length) {
                    processCardMutations(structural);
                    if (twitchExperience) twitchExperience.processMutations(structural);
                    if (structural.some(mutationNeedsMaintenance)) scheduleMaintenance();
                }
            }
        });
        mainObserver.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['href', 'title', 'data-a-target', 'aria-label']
        });
        runAll(true);
        if (twitchExperience) twitchExperience.processRoot(document);

        // Keep claims reliable in background tabs, but visible-tab maintenance
        // no longer performs a document-wide article/sidebar scan. Only
        // incomplete shells retained in the bounded recovery queue are revisited.
        startLifecycleInterval(() => {
            if (retired) return;
            runClaims();
            pauseCarousel();
            processCardRecovery(CARD_RECOVERY_LIMIT);
            if (!document.hidden) runAll(false);
            if (twitchExperience) twitchExperience.maintenance();
        }, 2500);

        // SPA navigation gets one deliberate full classification pass. Ordinary
        // hydration and list appends remain mutation-driven and incremental.
        let lastHref = location.href;
        startLifecycleInterval(() => {
            if (retired || location.href === lastHref) return;
            lastHref = location.href;
            if (twitchExperience) twitchExperience.onNavigation();
            applyQualityPin();
            runAll(true);
        }, 500);
    }

    function retireInstance() {
        if (retired) return;
        retired = true;
        if (mainObserver) {
            mainObserver.disconnect();
            mainObserver = null;
        }
        clearTimeout(maintenanceTimer);
        maintenanceTimer = null;
        for (const id of lifecycleIntervals) clearInterval(id);
        lifecycleIntervals.clear();
        if (twitchExperience) {
            twitchExperience.retire();
            twitchExperience = null;
        }
        if (chatObserver) {
            chatObserver.disconnect();
            chatObserver = null;
        }
        clearTimeout(batchTimer);
        batchTimer = null;
        for (const node of pendingReveal) {
            if (node && node.classList) node.classList.remove('ytbtw-chat-pending');
        }
        pendingReveal = [];
        exitCinema();
        hidePreview();
        closeEmotePanel();
        ensureWheelListener();          // retired by now: takes the listener off
        playerSound.retire();
        document.removeEventListener('ytb-volume-step', onVolumeStep);
        document.removeEventListener('pointerdown', onVolumePointerDown, true);
        document.removeEventListener('pointerup', onVolumePointerUp, true);
        document.removeEventListener('pointercancel', onVolumePointerUp, true);
        document.removeEventListener('keydown', onVolumeKey, true);
        clearTimeout(volOverlayTimer);
        clearTimeout(boostSaveTimer);
        const volOverlay = document.getElementById('ytbtw-vol-overlay');
        if (volOverlay && volOverlay.dataset.ytbtwOwner === INSTANCE_ID) volOverlay.remove();
        clearTimeout(toastTimer);
        clearTimeout(claimWatchTimer);
        claimWatchTimer = null;
        try {
            if (api.storage.onChanged && typeof api.storage.onChanged.removeListener === 'function') {
                api.storage.onChanged.removeListener(onStorageChanged);
            }
        } catch (e) { /* extension context may already be invalid */ }
        document.removeEventListener(TAKEOVER_EVENT, retireInstance, true);
    }

    async function init() {
        try {
            document.dispatchEvent(new CustomEvent(TAKEOVER_EVENT));
            document.addEventListener(TAKEOVER_EVENT, retireInstance, true);
        } catch (e) { /* ignore */ }
        try {
            const stored = await readStored();
            if (!stateLoaded) {             // else a newer one arrived meanwhile
                rawStorageData = stored || {};
                state = normalize(rawStorageData);
                stateLoaded = true;
            }
        } catch (e) { /* the lists stay empty here, see adoptStored() */ }
        if (retired) return;
        lastSerialized = JSON.stringify(state);
        settings = Object.assign({}, DEFAULT_SETTINGS, state.settings);
        if (stateLoaded) {
            window.postMessage({ type: 'ytbtw-anon', on: !!(settings.twEnabled && settings.twAnonChat) }, location.origin);
        }
        applyVolumeBoost();
        if (!IS_MOBILE) initTwitchExperience();
        if (IS_CLIPS_HOST) {
            refreshInputActions();
            // Clip-recorder mode + local player controls; no card scanning.
            startLifecycleInterval(() => {
                clipsRecorderTick();
                ensureClipDownload();
                ensureBoostSlider();    // a saved boost plays here too
                if (twitchExperience) twitchExperience.maintenance();
            }, 1500);
            return;
        }
        // Opened by the background script purely to auto-claim drops: this
        // instance claims and then asks to be closed (see maybeCloseInventoryTab).
        if (onInventory() && location.hash === AUTOCLAIM_HASH) {
            inventoryArmedAt = Date.now();
        }
        rebuildDerived();
        bootObserver();
    }

    init();
})();
