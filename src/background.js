// Background (the MV3 service worker, loaded by background-sw.js after common.js): context menus, community-data
// lookups for the content scripts, and the storage.sync mirror of the block lists (storage.local stays the truth).
/* global YTB, YTBFeatures */
(function () {
    'use strict';

    const api = (typeof browser !== 'undefined') ? browser : chrome;
    const YT_PATTERNS = ['https://www.youtube.com/*'];
    const TW_PATTERNS = ['https://www.twitch.tv/*'];
    const HAS_MENUS = !!api.contextMenus;

    /* ---------------- context menus ---------------- */
    const MENUS = [
        ['ytb-block-channel', 'Block this YouTube channel', YT_PATTERNS],
        ['ytb-hide-video', 'Hide this video', YT_PATTERNS],
        ['ytb-mark-watched', 'Mark video as watched', YT_PATTERNS],
        ['ytb-sep', null, YT_PATTERNS],
        ['ytb-open-options', 'Advanced settings…', YT_PATTERNS],
        ['ytbtw-block-channel', 'Block this Twitch channel', TW_PATTERNS],
        ['ytbtw-block-category', 'Block this Twitch category', TW_PATTERNS],
        ['ytbtw-sep', null, TW_PATTERNS],
        ['ytbtw-open-options', 'Twitch advanced settings…', TW_PATTERNS]
    ];

    function buildMenus() {
        if (!HAS_MENUS) return;
        api.contextMenus.removeAll(() => {
            for (const [id, title, documentUrlPatterns] of MENUS) {
                const item = title ? { id, title } : { id, type: 'separator' };
                api.contextMenus.create(Object.assign(item, { contexts: ['all'], documentUrlPatterns }), () => {
                    // A duplicate id after a partial removeAll lands here instead of passing silently.
                    const err = api.runtime.lastError;
                    if (err) console.warn('[YT Blocker] Menu entry ' + id + ' not created:', err.message);
                });
            }
        });
    }

    // Built at every start: onInstalled/onStartup don't fire when a disabled add-on is re-enabled.
    buildMenus();

    api.runtime.onInstalled.addListener((details) => {
        if (details && details.reason === 'install') {
            api.tabs.create({ url: api.runtime.getURL('src/onboarding.html') }).catch(() => {});
        }
        // Up to 4.8.17 a record was written with every profile, and never read.
        if (details && details.reason === 'update') api.storage.local.remove('ytbDiagnostics').catch(() => {});
    });

    // Community data (opt-in), fetched here so the page CSP never interferes.
    // - SponsorBlock and DeArrow (CC BY-NC-SA 4.0, Ajay Ramachandran, sponsor.ajay.app): k-anonymity endpoints, so only
    //   the start of the video ID's sha256 leaves the browser. Segments take a 5-32 character prefix (4 answers 27 KB
    //   instead of 1 KB), DeArrow exactly 4.
    // - Return YouTube Dislike: free with attribution; 100 requests/min and 10k/day, far above a per-page cache's
    //   need.
    const SB_API = 'https://sponsor.ajay.app';
    const RYD_API = 'https://returnyoutubedislikeapi.com';
    const commCache = new Map();          // key -> { at, value }
    const COMM_TTL = 10 * 60 * 1000;
    const COMM_MAX = 600;
    const commFailAt = { sb: 0, de: 0, ryd: 0 };

    // No disk cache (some addresses hold a video ID, the tab may be private), and a silent server must not hold a
    // slot.
    const limit = () => ({ cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });

    function commGet(key) {
        const hit = commCache.get(key);
        return (hit && Date.now() - hit.at < COMM_TTL) ? hit.value : undefined;
    }

    function commSet(key, value) {
        if (commCache.size >= COMM_MAX) commCache.delete(commCache.keys().next().value);
        commCache.set(key, { at: Date.now(), value });
        return value;
    }

    async function sha256Prefix(str, len) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
        return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, len);
    }

    async function sbSegments(videoId, categories) {
        const key = 'sb:' + videoId + ':' + categories.join(',');
        const cached = commGet(key);
        if (cached !== undefined) return cached;
        if (Date.now() - commFailAt.sb < 60000) return null;
        try {
            const prefix = await sha256Prefix(videoId, 5);
            const r = await fetch(SB_API + '/api/skipSegments/' + prefix +
                '?categories=' + encodeURIComponent(JSON.stringify(categories)), limit());
            if (r.status === 404) return commSet(key, []);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const arr = await r.json();
            const mine = ((arr || []).find(v => v.videoID === videoId) || {}).segments || [];
            return commSet(key, mine
                .filter(s => !s.actionType || s.actionType === 'skip')
                .filter(s => s.locked || s.votes == null || s.votes >= 0)
                .map(s => ({ category: s.category, start: s.segment[0], end: s.segment[1], uuid: s.UUID })));
        } catch (e) {
            commFailAt.sb = Date.now();
            return null;
        }
    }

    async function deBranding(videoId) {
        const key = 'de:' + videoId;
        const cached = commGet(key);
        if (cached !== undefined) return cached;
        if (Date.now() - commFailAt.de < 60000) return null;
        try {
            const prefix = await sha256Prefix(videoId, 4);
            const r = await fetch(SB_API + '/api/branding/' + prefix, limit());
            if (r.status === 404) return commSet(key, {});
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const map = await r.json();
            const mine = map && map[videoId];
            if (!mine) return commSet(key, {});
            // As DeArrow itself: only the top submission counts (locked first, then votes); if that is the original
            // or voted down, the original stays.
            const usable = x => !!x && !x.original && (x.locked || x.votes >= 0);
            const topTitle = (mine.titles || [])[0];
            const topThumb = (mine.thumbnails || [])[0];
            const t = usable(topTitle) ? topTitle : null;
            const th = usable(topThumb) ? topThumb : null;
            return commSet(key, {
                // ">" prefixes a word to opt it out of DeArrow's auto-formatting.
                title: t ? t.title.replace(/(^|\s)>(\S)/g, '$1$2') : null,
                thumbTime: (th && th.timestamp != null) ? th.timestamp : null
            });
        } catch (e) {
            commFailAt.de = Date.now();
            return null;
        }
    }

    async function rydVotes(videoId) {
        const key = 'ryd:' + videoId;
        const cached = commGet(key);
        if (cached !== undefined) return cached;
        if (Date.now() - commFailAt.ryd < 60000) return null;
        try {
            const r = await fetch(RYD_API + '/votes?videoId=' + encodeURIComponent(videoId), limit());
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const d = await r.json();
            return commSet(key, { likes: d.likes, dislikes: d.dislikes });
        } catch (e) {
            commFailAt.ryd = Date.now();
            return null;
        }
    }

    // Emote lists for twitch.js, fetched here where the host permissions apply. Fixed allowlist, never an open proxy.
    const FETCH_ALLOW = [
        'https://api.betterttv.net/',
        'https://api.frankerfacez.com/',
        'https://7tv.io/'
    ];
    async function fetchJsonForContent(url) {
        if (typeof url !== 'string' || !FETCH_ALLOW.some(p => url.startsWith(p))) {
            return { ok: false, error: 'blocked url' };
        }
        // twitch.js gives up after 8 s: abort here too, so the worker isn't kept busy.
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
            // One worker serves private windows too: leave nothing of theirs in the cache.
            const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
            if (!r.ok) return { ok: false, status: r.status, error: 'HTTP ' + r.status };
            return { ok: true, data: await r.json() };
        } catch (e) {
            return { ok: false, error: String(e && e.message || e) };
        } finally {
            clearTimeout(timer);
        }
    }

    // SponsorBlock submissions and votes (user-initiated) carry the local user ID, a random secret that earns
    // reputation. Its own key, so clearing lists and sync never touch it; the options page accepts an existing one.
    const SB_UID_KEY = YTBFeatures.SB_USER_ID_KEY;
    const DATA = YTBFeatures.STORAGE_KEY;

    async function sbUserId() {
        const r = await api.storage.local.get(SB_UID_KEY);
        let uid = r[SB_UID_KEY];
        if (!uid) {
            const bytes = new Uint8Array(32);
            crypto.getRandomValues(bytes);
            uid = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
            await api.storage.local.set({ [SB_UID_KEY]: uid });
        }
        return uid;
    }

    function sbUserAgent() {
        const v = (api.runtime.getManifest() || {}).version || '0';
        return 'YouTubeTwitchEnhancer/' + v;
    }

    async function sbSubmit(videoId, start, end, category) {
        if (!videoId || !(end > start) || start < 0) return { ok: false, error: 'invalid segment' };
        try {
            const r = await fetch(SB_API + '/api/skipSegments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    videoID: videoId,
                    userID: await sbUserId(),
                    userAgent: sbUserAgent(),
                    segments: [{ segment: [start, end], category, actionType: 'skip' }]
                })
            });
            if (!r.ok) {
                const text = (await r.text()).slice(0, 300);
                return { ok: false, error: 'HTTP ' + r.status + (text ? ': ' + text : '') };
            }
            // Drop cached lookups for this video so the new segment shows up.
            for (const key of [...commCache.keys()]) {
                if (key.startsWith('sb:' + videoId + ':')) commCache.delete(key);
            }
            return { ok: true };
        } catch (e) {
            return { ok: false, error: String(e && e.message || e) };
        }
    }

    async function sbVote(uuid, type) {
        if (!uuid) return { ok: false, error: 'no segment id' };
        try {
            const params = new URLSearchParams({ UUID: uuid, userID: await sbUserId(), type: String(type) });
            const r = await fetch(SB_API + '/api/voteOnSponsorTime?' + params.toString(), { method: 'POST' });
            if (!r.ok) {
                const text = (await r.text()).slice(0, 300);
                return { ok: false, error: 'HTTP ' + r.status + (text ? ': ' + text : '') };
            }
            return { ok: true };
        } catch (e) {
            return { ok: false, error: String(e && e.message || e) };
        }
    }

    // Messages from the content scripts (they can't open extension pages, manage tabs or fetch cross-origin without
    // CSP). Chromium ignores a returned Promise: async replies use sendResponse and `return true`.
    // The worker can stop between two claim messages, so the last opening is kept in storage.session too.
    let dropClaimTabAt = 0;
    async function openDropsInventory(sender) {
        if (Date.now() - dropClaimTabAt < 60000) return;
        dropClaimTabAt = Date.now();
        try {
            const before = (await api.storage.session.get('dropClaimTabAt')).dropClaimTabAt || 0;
            if (Date.now() - before < 60000) { dropClaimTabAt = before; return; }
            await api.storage.session.set({ dropClaimTabAt });
        } catch (e) { /* no session storage: the in-memory time still holds */ }
        const inventory = { url: 'https://www.twitch.tv/drops/inventory#ytbtw-autoclaim', active: false };
        // Beside the stream: a private window in front has another login.
        const beside = sender && sender.tab ? { windowId: sender.tab.windowId } : {};
        api.tabs.create(Object.assign(beside, inventory))
            .catch(() => api.tabs.create(inventory)).catch(() => {});
    }

    api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg || !msg.action) return;
        let reply = null;
        if (msg.action === 'ytb-sb-segments') {
            reply = sbSegments(String(msg.videoId || ''), Array.isArray(msg.categories) && msg.categories.length ? msg.categories : ['sponsor']);
        } else if (msg.action === 'ytb-de-branding') {
            reply = deBranding(String(msg.videoId || ''));
        } else if (msg.action === 'ytb-ryd-votes') {
            reply = rydVotes(String(msg.videoId || ''));
        } else if (msg.action === 'ytb-fetch-json') {
            reply = fetchJsonForContent(msg.url);
        } else if (msg.action === 'ytb-sb-submit') {
            reply = sbSubmit(String(msg.videoId || ''), Number(msg.start), Number(msg.end), String(msg.category || 'sponsor'));
        } else if (msg.action === 'ytb-sb-vote') {
            reply = sbVote(String(msg.uuid || ''), msg.type ? 1 : 0);
        } else if (msg.action === 'ytbtw-session') {
            // Private windows: storage.session is never written to disk.
            reply = api.storage.session.set(msg.items || {}).then(() => api.storage.session.get(msg.keys));
        } else if (msg.action === 'ytbtw-open-options') {
            api.tabs.create({ url: api.runtime.getURL('src/twitch-options.html') }).catch(() => {});
        } else if (msg.action === 'ytbtw-claim-drops') {
            // An inactive tab, so the stream stays in front; its own content script claims and closes it.
            openDropsInventory(sender);
        } else if (msg.action === 'ytbtw-close-self') {
            if (sender && sender.tab && sender.tab.id != null) {
                api.tabs.remove(sender.tab.id).catch(() => {});
            }
        }
        if (reply) {
            reply.then(sendResponse, () => sendResponse(null));
            return true;   // keep the channel open for the async reply
        }
    });

    if (HAS_MENUS) {
        api.contextMenus.onClicked.addListener((info, tab) => {
            if (info.menuItemId === 'ytb-open-options') {
                api.runtime.openOptionsPage();
                return;
            }
            if (info.menuItemId === 'ytbtw-open-options') {
                api.tabs.create({ url: api.runtime.getURL('src/twitch-options.html') }).catch(() => {});
                return;
            }
            if (tab && tab.id != null) {
                api.tabs.sendMessage(tab.id, { action: info.menuItemId }).catch(() => {});
            }
        });
    }

    // Browser-sync mirror. storage.sync holds ytbSyncMeta { chunks, updatedAt, check, device, clock } and
    // ytbSyncChunk0..N (slices of the lists JSON). Each pass is a three-way merge of local, synced and their last
    // common state (ytbSyncBase), so additions and removals on either side survive. Only the lists sync.
    const META_KEY = 'ytbSyncMeta';
    const CHUNK_PREFIX = 'ytbSyncChunk';
    const MAX_CHUNKS = 13;              // as many as 100 KB of sync storage can hold
    // ytbSyncBase (storage.local) { device, count, clock, str, shared, tornAt }: what this device and sync last shared,
    // so a merge tells "removed here" from "added there". clock counts each device's writes in a revision; shared is
    // the last revision another device wrote (known to have reached the server). tornAt: see waitsForOther().
    const BASE_KEY = 'ytbSyncBase';
    const TORN_WAIT = 60 * 60000;
    // Quota is key length plus the UTF-8 bytes of the JSON value per item (8192): chunks are cut by that, quotes and
    // backslashes count two, and a surrogate pair is never split.
    const CHUNK_BYTES = 8000;
    const SYNC_CHANNEL_CAP = 300;     // collections, and sidebar entries, in total
    const SYNC_FAVORITE_CAP = 150;
    let syncTimer = null;
    let syncRun = Promise.resolve();

    // Keyword-style lists, mirrored as they are; channel and category lists merge by identity in mergeLists().
    const SIMPLE_LIST_FIELDS = [
        'hiddenVideoIds', 'blockedKeywords', 'twitchBlockedKeywords',
        'twitchBlockedTags', 'twitchHighlightKeywords',
        'twitchChatBlockKeywords', 'twitchChatBlockUsers', 'ytCommentKeywords'
    ];

    // Collections and sidebar groups keep their structure but a bounded number of channels, so one big library can't
    // crowd out the other lists.
    function collectionsForSync(collections) {
        let remaining = SYNC_CHANNEL_CAP;
        return collections.map(collection => {
            const channels = collection.channels.slice(0, remaining);
            remaining -= channels.length;
            return Object.assign({}, collection, { channels });
        });
    }

    function sidebarForSync(sidebar) {
        let remaining = SYNC_CHANNEL_CAP;
        const favorites = sidebar.favorites.slice(0, SYNC_FAVORITE_CAP);
        remaining -= favorites.length;
        const groups = sidebar.groups.map(group => {
            const channels = group.channels.slice(0, remaining);
            remaining -= channels.length;
            return Object.assign({}, group, { channels });
        });
        return { favorites, groups };
    }

    // sbWhitelist and ytChannelSpeeds stay per-device on purpose: sync promises only the lists it names (PRIVACY.md,
    // settings text).
    function listsOf(data) {
        const d = YTB.normalize(data);
        const out = {
            blockedChannels: d.blockedChannels,
            twitchBlockedChannels: d.twitchBlockedChannels,
            twitchBlockedCategories: d.twitchBlockedCategories,
            ytCollections: collectionsForSync(d.ytCollections),
            twitchSidebar: sidebarForSync(d.twitchSidebar)
        };
        for (const f of SIMPLE_LIST_FIELDS) out[f] = d[f];
        return JSON.stringify(out);
    }

    async function getLocal() {
        const r = await api.storage.local.get(DATA);
        return YTB.normalize(r[DATA]);
    }

    // The mirror rewrites only the lists: drop the empty placeholders normalize() adds for the split keys, keep an
    // old copy for the migration below.
    function dataOnly(record) {
        const out = Object.assign({}, record);
        if (!out.recentActions || !out.recentActions.length) delete out.recentActions;
        if (!out.hiddenVideoMetadata || !Object.keys(out.hiddenVideoMetadata).length) {
            delete out.hiddenVideoMetadata;
        }
        return out;
    }

    async function setSyncStatus(s) {
        try { await api.storage.local.set({ [YTBFeatures.SYNC_STATUS_KEY]: s }); } catch (e) { /* ignore */ }
    }

    function checksum(str) {
        let hash = 5381;
        for (let i = 0; i < str.length; i++) hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
        return hash;
    }

    async function readSync() {
        const meta = (await api.storage.sync.get(META_KEY))[META_KEY];
        if (!meta || !meta.chunks) return null;
        const keys = [];
        for (let i = 0; i < meta.chunks; i++) keys.push(CHUNK_PREFIX + i);
        const parts = await api.storage.sync.get(keys);
        let str = '';
        for (let i = 0; i < meta.chunks; i++) str += parts[CHUNK_PREFIX + i] || '';
        // No check: a pre-4.9 meta. Those write no leading spaces, so their chunks can stand beside ours with entries
        // missing.
        const mixed = meta.check == null && str.startsWith(' ');
        str = str.trimStart();          // see pushSync()
        // Keys arrive one by one, so this can still be half of a write.
        if (meta.check != null && meta.check !== checksum(str)) return { torn: true, device: meta.device || '' };
        try {
            const lists = JSON.parse(str);
            if (!lists || typeof lists !== 'object') return null;
            return { str, lists, mixed, clock: meta.clock || null, device: meta.device || '' };
        } catch (e) {
            return null;
        }
    }

    function syncChunks(str) {
        const parts = [];
        let start = 0;
        let bytes = 0;
        for (let i = 0; i < str.length;) {
            const c = str.codePointAt(i);
            const size = c === 0x22 || c === 0x5c ? 2 : c < 0x20 ? 6 :
                c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
            if (bytes + size > CHUNK_BYTES && i > start) {
                parts.push(str.slice(start, i));
                start = i;
                bytes = 0;
            }
            bytes += size;
            i += c > 0xffff ? 2 : 1;
        }
        parts.push(str.slice(start));
        return parts;
    }

    // Sync merges key by key, so every write changes every key (unused ones included): then one whole write wins, never
    // halves of two. Leading spaces (ignored by JSON) shift all chunks, by eight per write (more than any character
    // takes), never zero, since readSync() relies on them.
    async function pushSync(str, device, clock) {
        const count = Object.values(clock).reduce((sum, n) => sum + n, 0);
        const parts = syncChunks(' '.repeat(8 + count * 8 % 199) + str);
        if (parts.length > MAX_CHUNKS) throw new Error('QUOTA_BYTES quota exceeded');
        const items = { [META_KEY]: { chunks: parts.length, updatedAt: Date.now(), check: checksum(str), device, clock } };
        for (let i = 0; i < MAX_CHUNKS; i++) {
            items[CHUNK_PREFIX + i] = i < parts.length ? parts[i] : '-' + count + device;
        }
        await api.storage.sync.set(items);
    }

    function syncFailed(err) {
        // Most likely QUOTA_BYTES exceeded on very large lists.
        return setSyncStatus({ ok: false, error: String(err && err.message || err), at: Date.now() });
    }

    // ---- three-way merge ----
    // `same` tells whether two entries are one channel or category (see YTB.finder); keywords and IDs compare as they
    // are.
    const sameKey = Object.assign((a, b) => a.key.toLowerCase() === b.key.toLowerCase(), { fields: ['key'] });
    const sameLogin = Object.assign((a, b) => a.login === b.login, { fields: ['login'] });

    function finder(list, same) {
        if (same) return YTB.finder(list, same).has;
        const known = new Set(list);
        return item => known.has(item);
    }

    // common: what both sides last shared, or null if unknown (nothing counts as removed). cut: the other side sent
    // part of its list, so a missing entry was not necessarily removed.
    function mergeList(common, local, remote, same, cut) {
        const inLocal = finder(local, same);
        const inRemote = finder(remote, same);
        const inCommon = common ? finder(common, same) : () => false;
        return remote.filter(item => inLocal(item) || !inCommon(item))
            .concat(local.filter(item => !inRemote(item) && (cut || !inCommon(item))));
    }

    function mergeGroups(common, local, remote, same, cut) {
        const byId = list => new Map((list || []).map(group => [group.id, group]));
        // Name, colour, collapsed: everything but the members.
        const face = group => Object.assign({}, group, { channels: null });
        const were = byId(common), mine = byId(local), theirs = byId(remote);
        const out = [];
        for (const group of remote) {
            const own = mine.get(group.id);
            const was = were.get(group.id);
            if (!own) {
                if (!was) out.push(group);          // new on the other side, else removed here
                continue;
            }
            const changedHere = !!was && JSON.stringify(face(own)) !== JSON.stringify(face(was));
            out.push(Object.assign({}, changedHere ? own : group, {
                channels: mergeList(common ? (was ? was.channels : []) : null, own.channels, group.channels, same, cut)
            }));
        }
        for (const group of local) {
            if (!theirs.has(group.id) && !were.has(group.id)) out.push(group);
        }
        return out;
    }

    const countChannels = groups => groups.reduce((n, group) => n + group.channels.length, 0);

    // The local record with the other side's changes merged in. A list the other side lacks entirely (older version)
    // stays.
    function mergeLists(local, lists, commonStr) {
        const next = YTB.normalize(local);
        const inc = YTB.normalize(lists);
        const was = commonStr ? YTB.normalize(JSON.parse(commonStr)) : null;
        const sent = field => Object.prototype.hasOwnProperty.call(lists, field);
        const list = (field, same) => {
            if (sent(field)) next[field] = mergeList(was && was[field], next[field], inc[field], same);
        };
        list('blockedChannels', YTB.sameChannel);
        list('twitchBlockedChannels', YTB.sameTwitchChannel);
        list('twitchBlockedCategories', YTB.sameTwitchCategory);
        SIMPLE_LIST_FIELDS.forEach(field => list(field));
        if (sent('ytCollections')) {
            next.ytCollections = mergeGroups(was && was.ytCollections, next.ytCollections, inc.ytCollections,
                sameKey, countChannels(inc.ytCollections) >= SYNC_CHANNEL_CAP);
        }
        if (sent('twitchSidebar')) {
            const side = inc.twitchSidebar;
            next.twitchSidebar = {
                favorites: mergeList(was && was.twitchSidebar.favorites, next.twitchSidebar.favorites,
                    side.favorites, sameLogin, side.favorites.length >= SYNC_FAVORITE_CAP),
                groups: mergeGroups(was && was.twitchSidebar.groups, next.twitchSidebar.groups, side.groups,
                    sameLogin, side.favorites.length + countChannels(side.groups) >= SYNC_CHANNEL_CAP)
            };
        }
        return YTB.normalize(next);
    }

    // Does revision a contain everything revision b contains?
    const covers = (a, b) => !!a && !!b && Object.keys(b).every(key => (a[key] || 0) >= b[key]);

    // normalize() dates undated entries with the current time: dates must never count as a difference, or every pass
    // would write.
    const undated = str => str.replace(/"addedAt":\d+/g, '');

    function commonLists(base, remote) {
        if (remote.str === base.str || covers(remote.clock, base.clock)) return base.str;
        const shared = base.shared;
        // Versions before 4.9 write no clock, but always on top of what the server held.
        if (shared && (!remote.clock || remote.str === shared.str || covers(remote.clock, shared.clock))) return shared.str;
        return '';
    }

    // Pre-4.9 versions rewrite only changed keys, which can leave half of one device's write beside half of
    // another's;
    // both would win the same halves forever. So the device whose meta is there wins, the others wait up to an hour.
    function waitsForOther(remote, base) {
        if (!remote || !remote.torn || !remote.device || remote.device === base.device) return 0;
        const waited = Date.now() - (base.tornAt || Date.now());
        return waited >= 0 && waited < TORN_WAIT ? TORN_WAIT - waited : 0;
    }

    // One pass: take in what sync holds, write back what it lacks. From storage alone, so a restarted worker or a
    // failed write needs nothing special. union: sync was just switched on, so nothing counts as removed.
    async function reconcile(union) {
        let remote = await readSync();
        const stored = await api.storage.local.get([DATA, BASE_KEY]);
        const local = YTB.normalize(stored[DATA]);
        if (!local.settings.syncBlockLists) return;
        const base = Object.assign({
            device: crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10),
            count: 0, clock: {}, str: '', shared: null
        }, stored[BASE_KEY]);
        const items = {};
        const wait = waitsForOther(remote, base);
        if (wait) {
            if (!base.tornAt) await api.storage.local.set({ [BASE_KEY]: Object.assign(base, { tornAt: Date.now() }) });
            scheduleSync(wait);
            return;
        }
        if (remote && remote.torn) {
            remote = null;
            base.tornAt = Date.now();           // the next wait, if this write is torn too
        } else if (base.tornAt) {
            delete base.tornAt;
            items[BASE_KEY] = base;
        }

        let next = local;
        let theirs = '';
        if (remote) {
            const lists = YTB.normalize(remote.lists);
            theirs = listsOf(lists);
            const common = union || remote.mixed ? '' : commonLists(base, remote);
            // Nothing new on the other side: the local lists stand as they are, order and names included.
            if (!common || common !== remote.str) {
                next = mergeLists(local, Object.fromEntries(Object.keys(remote.lists)
                    .filter(field => field in lists).map(field => [field, lists[field]])), common);
            }
        }
        const mine = listsOf(next);
        if (mine !== listsOf(local) || JSON.stringify(next.ytCollections) !== JSON.stringify(local.ytCollections) ||
            JSON.stringify(next.twitchSidebar) !== JSON.stringify(local.twitchSidebar)) items[DATA] = dataOnly(next);
        const revision = remote && { clock: remote.clock, str: remote.str };
        if (remote && remote.device !== base.device && JSON.stringify(revision) !== JSON.stringify(base.shared)) {
            base.shared = revision;
            base.str = remote.str;
            base.clock = remote.clock || base.clock;
            items[BASE_KEY] = base;
        }
        if (Object.keys(items).length) await api.storage.local.set(items);

        if (undated(mine) !== undated(theirs)) {
            const clock = Object.assign({}, base.clock);
            for (const [key, n] of Object.entries(remote && remote.clock || {})) clock[key] = Math.max(clock[key] || 0, n);
            clock[base.device] = ++base.count;
            await pushSync(mine, base.device, clock);
            await api.storage.local.set({ [BASE_KEY]: Object.assign(base, { clock, str: mine }) });
        }
        await setSyncStatus({ ok: true, at: Date.now() });
    }

    // One at a time: each pass starts from what the one before it stored.
    function syncLists(union) {
        syncRun = syncRun.then(() => reconcile(union)).catch(syncFailed);
        return syncRun;
    }

    function scheduleSync(delay) {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => syncLists(false), delay);
    }

    api.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[DATA]) {
            const next = YTB.normalize(changes[DATA].newValue);
            const old = changes[DATA].oldValue ? YTB.normalize(changes[DATA].oldValue) : null;
            if (!next.settings.syncBlockLists) {
                // Switched off: keep no second copy of the lists around, here or in the account. A computer that still
                // syncs puts its own back.
                if (old && old.settings.syncBlockLists) {
                    clearTimeout(syncTimer);
                    syncRun = syncRun.then(async () => {
                        await api.storage.local.remove(BASE_KEY);
                        await api.storage.sync.remove([META_KEY,
                            ...Array.from({ length: MAX_CHUNKS }, (_, i) => CHUNK_PREFIX + i)]);
                    }).catch(() => {});
                }
                return;
            }
            if (!old || !old.settings.syncBlockLists) {
                // Sync was just switched on: one-time union of both sides.
                syncLists(true);
                return;
            }
            if (listsOf(next) !== listsOf(old)) scheduleSync(2000);
        } else if (area === 'sync' && (changes[META_KEY] || Object.keys(changes).some(k => k.startsWith(CHUNK_PREFIX)))) {
            // Sync writes arrive as several key changes; coalesce them.
            scheduleSync(500);
        }
    });

    // 4.8.7 split the hidden-video details and undo history into their own keys (feature-core.js). Move a copy left
    // in `data` once, or every `data` write resends it to every tab.
    async function migrateSplitRecords() {
        const metaKey = YTBFeatures.HIDDEN_VIDEO_META_KEY;
        const historyKey = YTBFeatures.RECENT_ACTIONS_KEY;
        // Read the big keys only when something is to move: this runs at every worker start.
        const data = (await api.storage.local.get(DATA))[DATA];
        if (!data || typeof data !== 'object' ||
            !('hiddenVideoMetadata' in data || 'recentActions' in data)) return;
        const r = await api.storage.local.get([metaKey, historyKey]);
        const next = Object.assign({}, data);
        delete next.hiddenVideoMetadata;
        delete next.recentActions;
        await api.storage.local.set({
            [DATA]: next,
            [metaKey]: YTBFeatures.mergeHiddenVideoMetadata(data.hiddenVideoMetadata, r[metaKey]),
            [historyKey]: YTBFeatures.mergeRecentActions(data.recentActions, r[historyKey])
        });
    }

    // On browser startup: migrate first (both rewrite `data`), then reconcile with whatever sync has.
    (async () => {
        try { await migrateSplitRecords(); } catch (e) { /* retried on the next start */ }
        try {
            const local = await getLocal();
            if (local.settings.syncBlockLists) await syncLists(false);
        } catch (e) { /* ignore */ }
    })();
})();
