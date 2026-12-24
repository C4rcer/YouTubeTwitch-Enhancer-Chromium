/* ==================================================================
 * Shared helpers for the popup and options pages.
 * Loaded as a plain script, so it exposes globals on window.
 * ================================================================== */
/* global browser, chrome, YTBFeatures */
const YTB = (function () {
    'use strict';

    const api = (typeof browser !== 'undefined') ? browser : chrome;
    const STORAGE_KEY = 'data';

    const DEFAULT_SETTINGS = {
        enabled: true,               // master switch for the whole extension
        blockShorts: true,
        hideWatched: true,
        watchedThreshold: 90,
        // Per-surface scope for watched-hiding. Playlists default OFF because
        // seeing progress in Watch Later / playlists is usually the point.
        watchedHome: true,
        watchedSubs: true,
        watchedSearch: true,
        watchedRelated: true,
        watchedChannel: true,
        watchedPlaylists: false,
        blackoutBlockedChannels: true,
        revealHidden: false,         // audit mode: show hidden tiles dimmed instead of removed
        maxQuality: true,
        hideSidebarSpinner: true,
        reduceFlashing: true,
        hideEndScreen: true,
        hidePromos: true,            // ads / promos / nudges (previously always on)
        hideMixes: false,
        hidePlaylists: false,
        hideNewsShelves: false,
        hideMembersOnly: false,      // off by default: people may be members on some channels
        hidePaidVideos: false,       // off by default: hide Pay-to-watch / Buy-or-rent tiles
        hideCollabs: false,          // others' videos in which a blocked channel takes part
        hideLive: false,             // streams that are live now, in feeds and search
        hideUpcoming: false,         // premieres and streams that have not started
        minVideoMinutes: 0,          // hide shorter videos in feeds and search (0 = off)
        maxVideoMinutes: 0,          // hide longer ones (0 = off)
        syncBlockLists: false,       // mirror block lists via the browser's own sync
        volumeBoost: 1,
        wheelVolume: true,
        ytCompressorButton: true,    // 🎚 audio-compressor button in the player controls
        ytCompressorOn: false,       // compressor engaged (remembered across loads)
        ytLoopButton: true,          // 🔁 A-B loop button in the player controls
        ytShotButton: true,          // 📷 screenshot button in the player controls
        ytSpeedDefault: 1,           // playback speed applied to each new (non-live) video
        ytSpeedPerChannel: false,    // remember the last speed used per channel
        ytSpeedHotkeys: true,        // [ and ] step speed, \ resets
        ytNoPauseDialog: true,       // auto-dismiss "Video paused. Continue watching?"
        ytDisableAutoplay: false,    // keep YouTube's up-next autoplay toggle off
        ytAutoExpandDesc: false,     // auto-expand the watch-page description
        ytOriginalAudio: false,      // the original sound instead of YouTube's dub
        ytTranscriptWorkspace: true, // local transcript/chapter dock on watch pages
        ytCollectionsEnabled: true,  // local collection filter on Subscriptions
        // ---- Community data (opt-in; all off by default) ----
        sbEnabled: false,            // SponsorBlock segment skipping (sponsor.ajay.app)
        sbSkipSponsor: true,         //   which categories to skip while enabled
        sbSkipSelfpromo: true,
        sbSkipInteraction: true,
        sbSkipIntro: false,
        sbSkipOutro: false,
        sbSkipPreview: false,
        sbSkipOfftopic: false,
        sbSkipFiller: false,
        sbThumbnailBadges: true,     // green shield on tiles that already have segments
        deArrowTitles: false,        // DeArrow community titles
        deArrowThumbs: false,        // DeArrow thumbnails (heavier; their service renders them)
        rydEnabled: false,           // Return YouTube Dislike counts
        // ---- Twitch (www.twitch.tv) ----
        twEnabled: true,             // master switch for the Twitch side
        twAutoClaim: true,           // auto-click the channel-points "Claim Bonus" button
        twAutoClaimDrops: true,      // auto-click drop "Claim Now" (inventory + in-chat callouts)
        twAutoClaimMoments: true,    // auto-click "Claim Moment" chat callouts
        twAnonChat: false,           // connect to chat as an anonymous user (read-only;
                                     // you never appear in the viewer list). Needs reload.
        twEmotes: false,             // opt in to BTTV / FFZ / 7TV network lookups
        twHideCarousel: true,        // hide (and pause) the front-page auto-playing carousel
        twHideChat: false,           // visually hide the chat column (stays in the DOM so
                                     // point claiming keeps working)
        twClipHelper: true,          // on-player Clip + "share last clip to chat" buttons
        twClipDownload: true,        // Download button on clip pages
        twCinemaButton: true,        // cinema-mode (darken page) button on the player
        twMaxQuality: true,          // pin new streams to source quality
        twHideExtensions: false,     // hide extension overlays/dock on the player
        // Chat performance (0 = feature off / Twitch default behaviour)
        twChatLineLimit: 0,          // max chat lines kept in the DOM (0 = Twitch default)
        twChatBatchMs: 0,            // reveal new messages in batches every N ms
        twSmoothScrollMs: 0,         // smooth-scroll new messages over N ms
        twVolumeBoost: 1,            // in-player volume boost (1 = 100%, native)
        twWheelVolume: true,         // scroll over the player to change volume / boost
        twWheelOverExtensions: false, // the mouse passes through extension overlays, so the wheel reaches the player
        twHideReruns: false,         // hide rerun-badged streams everywhere
        twAltShading: false,         // alternate chat line backgrounds
        twShowDeleted: false,        // keep moderator-deleted messages readable (struck through)
        twTabComplete: true,         // Tab-complete third-party emote names in chat
        twCompressorButton: true,    // 🎚 audio-compressor button on the player bar
        twCompressorOn: false,       // compressor engaged (remembered across loads)
        twShotButton: true,          // 📷 screenshot button on the player bar
        twSpeedHotkeys: true,        // [ ] \ speed hotkeys on VODs and clips
        twUptime: true,              // ⏱ stream uptime chip near the viewer count
        twHoverPreviews: true,       // live thumbnail preview when hovering sidebar channels
        twPlayerRecovery: true,      // bounded media-error recovery and status
        twSeekStep: 10,              // configurable VOD/clip seek step in seconds
        twSidebarTools: true,        // local sidebar search, favourites and groups
        twChatOverlayButton: true,   // theater/fullscreen overlay-chat control
        twChatOverlayOpacity: 0.82,
        twChatOverlayWidth: 380,
        twChatOverlayFontScale: 1,
        twChatOverlayPlacement: 'right',
        twChatOverlayAutoHide: false,
        twChatOverlayClickThrough: false,
        twChatOverlayInteraction: false,
        // ---- YouTube extras ----
        ytCinemaButton: true,        // cinema-mode (darken page) button on the player
        // ---- Shared settings UI ----
        settingsTheme: 'system',
        settingsMode: 'basic',
        diagnosticsEnabled: true,
        recentActionsEnabled: true
    };

    // Long enough for any pattern worth typing. Whatever is longer is left out
    // whole: a pattern that was cut short never matches, without a word.
    const MAX_KEYWORD = 2000;

    function cleanKeywords(arr) {
        if (!Array.isArray(arr)) return [];
        return [...new Set(
            arr.filter(k => typeof k === 'string')
               .map(k => k.trim())
               .filter(k => k && k.length <= MAX_KEYWORD)
        )];
    }

    // Channel and category entries: { ...fields, addedAt }. A file from
    // elsewhere can hold anything, and one name that is a number would stop
    // the lists and both site scripts.
    function cleanEntries(list, fields) {
        if (!Array.isArray(list)) return [];
        const isText = value => value == null || typeof value === 'string';
        return list
            .filter(c => c && fields.some(field => c[field]) && fields.every(field => isText(c[field])))
            .map(c => Object.assign(
                Object.fromEntries(fields.map(field => [field, c[field] || ''])),
                { addedAt: Number(c.addedAt) || Date.now() }));
    }

    function clampInt(v, min, max, def) {
        v = parseInt(v, 10);
        if (isNaN(v)) return def;
        return Math.min(max, Math.max(min, v));
    }

    function clampFloat(v, min, max, def) {
        v = parseFloat(v);
        if (isNaN(v)) return def;
        return Math.min(max, Math.max(min, Math.round(v * 100) / 100));
    }

    function clampSpeed(v) {
        v = parseFloat(v);
        if (isNaN(v) || v <= 0) return 1;
        return Math.min(8, Math.max(0.1, Math.round(v * 100) / 100));
    }

    // { channelKey: rate } map for per-channel playback speed. Bounded so a
    // long-lived install can't grow storage without limit; the newest stay
    // (content.js puts a changed one last).
    function cleanSpeedMap(obj) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
        return Object.fromEntries(Object.entries(obj).slice(-400)
            .filter(([key]) => key)
            .map(([key, rate]) => [key.slice(0, 120), clampSpeed(rate)]));
    }

    function normalize(d) {
        d = d || {};
        const settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {});
        settings.watchedThreshold = clampThreshold(settings.watchedThreshold);
        settings.volumeBoost = clampBoost(settings.volumeBoost);
        settings.minVideoMinutes = clampInt(settings.minVideoMinutes, 0, 1440, 0);
        settings.maxVideoMinutes = clampInt(settings.maxVideoMinutes, 0, 1440, 0);
        settings.twChatLineLimit = clampInt(settings.twChatLineLimit, 0, 1000, 0);
        settings.twChatBatchMs = clampInt(settings.twChatBatchMs, 0, 2000, 0);
        settings.twSmoothScrollMs = clampInt(settings.twSmoothScrollMs, 0, 1000, 0);
        settings.twVolumeBoost = clampBoost(settings.twVolumeBoost);
        settings.ytSpeedDefault = clampSpeed(settings.ytSpeedDefault);
        settings.twSeekStep = clampInt(settings.twSeekStep, 1, 60, 10);
        settings.twChatOverlayOpacity = clampFloat(settings.twChatOverlayOpacity, 0.2, 1, 0.82);
        settings.twChatOverlayWidth = clampInt(settings.twChatOverlayWidth, 260, 700, 380);
        settings.twChatOverlayFontScale = clampFloat(settings.twChatOverlayFontScale, 0.75, 1.75, 1);
        if (!['left', 'right'].includes(settings.twChatOverlayPlacement)) settings.twChatOverlayPlacement = 'right';
        if (!['system', 'light', 'dark'].includes(settings.settingsTheme)) settings.settingsTheme = 'system';
        if (!['basic', 'advanced'].includes(settings.settingsMode)) settings.settingsMode = 'basic';
        const featureData = (typeof YTBFeatures !== 'undefined')
            ? YTBFeatures.normalizeFeatureData(d) : {
                inputBindings: d.inputBindings || {},
                playbackProfiles: d.playbackProfiles || [],
                activePlaybackProfiles: d.activePlaybackProfiles || {},
                channelPlaybackProfiles: d.channelPlaybackProfiles || {},
                ytCollections: d.ytCollections || [],
                twitchSidebar: d.twitchSidebar || { favorites: [], groups: [] },
                twitchPlayer: d.twitchPlayer || {},
                twitchChatOverlay: d.twitchChatOverlay || {},
                twitchDiagnostics: d.twitchDiagnostics || {},
                settingsPresets: d.settingsPresets || [],
                recentActions: d.recentActions || [],
                hiddenVideoMetadata: d.hiddenVideoMetadata || {}
            };
        return {
            ...featureData,
            hiddenVideoIds: Array.isArray(d.hiddenVideoIds)
                ? [...new Set(d.hiddenVideoIds.filter(id => id && typeof id === 'string'))] : [],
            blockedChannels: cleanEntries(d.blockedChannels, ['name', 'handle', 'channelId']),
            blockedKeywords: cleanKeywords(d.blockedKeywords),
            // Channels the user never wants SponsorBlock to auto-skip on
            // (segments are still shown, just not skipped). Same shape as
            // blockedChannels.
            sbWhitelist: cleanEntries(d.sbWhitelist, ['name', 'handle', 'channelId']),
            twitchBlockedChannels: cleanEntries(d.twitchBlockedChannels, ['login', 'name'])
                .map(c => Object.assign(c, { login: c.login.toLowerCase() })),
            twitchBlockedCategories: cleanEntries(d.twitchBlockedCategories, ['slug', 'name'])
                .map(c => Object.assign(c, { slug: c.slug.toLowerCase() })),
            twitchBlockedKeywords: cleanKeywords(d.twitchBlockedKeywords),
            twitchBlockedTags: cleanKeywords(d.twitchBlockedTags),
            twitchHighlightKeywords: cleanKeywords(d.twitchHighlightKeywords),
            twitchChatBlockKeywords: cleanKeywords(d.twitchChatBlockKeywords),
            twitchChatBlockUsers: cleanKeywords(d.twitchChatBlockUsers)
                .map(u => u.replace(/^@/, '').toLowerCase()).filter(Boolean),
            ytCommentKeywords: cleanKeywords(d.ytCommentKeywords),
            ytChannelSpeeds: cleanSpeedMap(d.ytChannelSpeeds),
            settings
        };
    }

    function clampThreshold(v) {
        v = parseInt(v, 10);
        if (isNaN(v)) return DEFAULT_SETTINGS.watchedThreshold;
        return Math.min(100, Math.max(1, v));
    }

    function clampBoost(v) {
        v = parseFloat(v);
        if (isNaN(v)) return 1;
        return Math.min(5, Math.max(1, Math.round(v * 100) / 100));
    }

    // Hidden-video details and undo history live in their own keys (see
    // feature-core.js), but pages still work with one joined record: load()
    // folds the keys back in, together with any copy an older version left
    // inside `data`, and save() splits them out again.
    function splitKeys() {
        return typeof YTBFeatures !== 'undefined'
            ? [YTBFeatures.HIDDEN_VIDEO_META_KEY, YTBFeatures.RECENT_ACTIONS_KEY] : [];
    }

    // What the separate keys held when this page last read or wrote them.
    // save() rewrites a key only when the page changed it, so a settings
    // toggle doesn't resend the whole history to every open tab, and a stale
    // copy can't drop another tab's newer entries.
    const lastSplit = {};

    function splitSnapshot(record) {
        return {
            meta: JSON.stringify(record.hiddenVideoMetadata),
            actions: JSON.stringify(record.recentActions)
        };
    }

    async function load() {
        const r = await api.storage.local.get([STORAGE_KEY, ...splitKeys()]);
        const stored = r[STORAGE_KEY] && typeof r[STORAGE_KEY] === 'object' ? r[STORAGE_KEY] : {};
        if (!splitKeys().length) return normalize(stored);
        const record = normalize(Object.assign({}, stored, {
            hiddenVideoMetadata: YTBFeatures.mergeHiddenVideoMetadata(
                stored.hiddenVideoMetadata, r[YTBFeatures.HIDDEN_VIDEO_META_KEY]),
            recentActions: YTBFeatures.mergeRecentActions(
                stored.recentActions, r[YTBFeatures.RECENT_ACTIONS_KEY])
        }));
        // A copy still inside `data` must reach the separate keys on the next
        // save, even though the page didn't change it.
        const legacy = 'hiddenVideoMetadata' in stored || 'recentActions' in stored;
        Object.assign(lastSplit, legacy ? { meta: null, actions: null } : splitSnapshot(record));
        return record;
    }

    async function save(data) {
        const clean = normalize(data);
        if (!splitKeys().length) {
            await api.storage.local.set({ [STORAGE_KEY]: clean });
            return clean;
        }
        const { hiddenVideoMetadata, recentActions, ...record } = clean;
        const items = { [STORAGE_KEY]: record };
        const seen = splitSnapshot(clean);
        if (seen.meta !== lastSplit.meta) items[YTBFeatures.HIDDEN_VIDEO_META_KEY] = hiddenVideoMetadata;
        if (seen.actions !== lastSplit.actions) items[YTBFeatures.RECENT_ACTIONS_KEY] = recentActions;
        await api.storage.local.set(items);
        Object.assign(lastSplit, seen);
        return clean;
    }

    function parseChannelInput(str) {
        str = (str || '').trim();
        if (!str) return null;
        const idM = str.match(/channel\/(UC[\w-]+)/) || str.match(/^(UC[\w-]{20,})$/);
        if (idM) return { channelId: idM[1], handle: '', name: '' };
        const handle = YTBFeatures.handleFrom(str);
        if (handle) return { handle, channelId: '', name: '' };
        // Any other address (an old /c/ or /user/ one, a video): as a name it
        // would never match anything.
        if (IS_ADDRESS.test(str)) return null;
        return { name: str, handle: '', channelId: '' };
    }

    const IS_ADDRESS = /^https?:\/\/|\b(?:youtube\.com|youtu\.be)\//i;
    const channelInputError = str => IS_ADDRESS.test(str || '')
        ? 'That address has no @handle or channel ID. Open the channel on YouTube and copy its address.'
        : 'Enter a channel handle, URL, ID, or name.';

    function sameChannel(a, b) {
        if (a.channelId && b.channelId) return a.channelId === b.channelId;
        if (a.handle && b.handle) return a.handle.toLowerCase() === b.handle.toLowerCase();
        if (a.name && b.name) return a.name.toLowerCase().trim() === b.name.toLowerCase().trim();
        return false;
    }
    sameChannel.fields = ['channelId', 'handle', 'name'];

    // Adds to data.blockedChannels (mutates). Returns true if newly added.
    function addChannel(data, info) {
        if (!info || (!info.handle && !info.channelId && !info.name)) return false;
        if (data.blockedChannels.some(c => sameChannel(c, info))) return false;
        data.blockedChannels.push({
            name: info.name || '',
            handle: info.handle || '',
            channelId: info.channelId || '',
            addedAt: Date.now()
        });
        return true;
    }

    // Adds to data.sbWhitelist (mutates). Returns true if newly added.
    function addWhitelistChannel(data, info) {
        if (!info || (!info.handle && !info.channelId && !info.name)) return false;
        if (!Array.isArray(data.sbWhitelist)) data.sbWhitelist = [];
        if (data.sbWhitelist.some(c => sameChannel(c, info))) return false;
        data.sbWhitelist.push({
            name: info.name || '',
            handle: info.handle || '',
            channelId: info.channelId || '',
            addedAt: Date.now()
        });
        return true;
    }

    function channelLabel(c) {
        if (c.name) return c.name;
        if (c.handle) return '@' + c.handle;
        return c.channelId;
    }

    function channelUrl(c) {
        if (c.handle) return 'https://www.youtube.com/@' + c.handle;
        if (c.channelId) return 'https://www.youtube.com/channel/' + c.channelId;
        return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(c.name);
    }

    /* ---- Twitch helpers ------------------------------------------------ */

    // "loginname", "@loginname", or any twitch.tv/<login> URL -> { login }.
    // Twitch logins are 4-25 chars [a-z0-9_], but be lenient on length.
    function parseTwitchChannelInput(str) {
        str = (str || '').trim();
        if (!str) return null;
        const urlM = str.match(/twitch\.tv\/([A-Za-z0-9_]{2,25})(?:[/?#]|$)/i);
        if (urlM && !/^(directory|videos|settings|downloads|search|drops|wallet|subscriptions|turbo|jobs|p)$/i.test(urlM[1])) {
            return { login: urlM[1].toLowerCase(), name: '' };
        }
        const plainM = str.match(/^@?([A-Za-z0-9_]{2,25})$/);
        if (plainM) return { login: plainM[1].toLowerCase(), name: '' };
        return null;
    }

    function slugifyTwitchCategory(name) {
        return (name || '').toLowerCase().trim()
            .replace(/['’.]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function decoded(part) {
        try { return decodeURIComponent(part); } catch (e) { return part; }
    }

    // Category URL (/directory/category/<slug> or legacy /directory/game/<name>)
    // or a plain category name -> { slug, name }.
    function parseTwitchCategoryInput(str) {
        str = (str || '').trim();
        if (!str) return null;
        const catM = str.match(/\/directory\/category\/([^/?#]+)/i);
        if (catM) return { slug: decoded(catM[1]).toLowerCase(), name: '' };
        const gameM = str.match(/\/directory\/game\/([^/?#]+)/i);
        if (gameM) {
            const name = decoded(gameM[1]);
            return { slug: slugifyTwitchCategory(name), name };
        }
        if (/twitch\.tv/i.test(str)) return null;   // some other twitch URL, not a category
        return { slug: slugifyTwitchCategory(str), name: str };
    }

    function sameTwitchChannel(a, b) {
        if (a.login && b.login) return a.login.toLowerCase() === b.login.toLowerCase();
        if (a.name && b.name) return a.name.toLowerCase().trim() === b.name.toLowerCase().trim();
        return false;
    }

    sameTwitchChannel.fields = ['login', 'name'];

    function sameTwitchCategory(a, b) {
        if (a.slug && b.slug) return a.slug === b.slug;
        if (a.name && b.name) return a.name.toLowerCase().trim() === b.name.toLowerCase().trim();
        return false;
    }
    sameTwitchCategory.fields = ['slug', 'name'];

    function addTwitchChannel(data, info) {
        if (!info || !info.login) return false;
        if (data.twitchBlockedChannels.some(c => sameTwitchChannel(c, info))) return false;
        data.twitchBlockedChannels.push({
            login: info.login.toLowerCase(),
            name: info.name || '',
            addedAt: Date.now()
        });
        return true;
    }

    function addTwitchCategory(data, info) {
        if (!info || (!info.slug && !info.name)) return false;
        if (data.twitchBlockedCategories.some(c => sameTwitchCategory(c, info))) return false;
        data.twitchBlockedCategories.push({
            slug: (info.slug || slugifyTwitchCategory(info.name)).toLowerCase(),
            name: info.name || '',
            addedAt: Date.now()
        });
        return true;
    }

    function twitchChannelLabel(c) { return c.name || c.login; }
    function twitchChannelUrl(c) { return 'https://www.twitch.tv/' + (c.login || ''); }
    function twitchCategoryLabel(c) { return c.name || c.slug; }
    function twitchCategoryUrl(c) { return 'https://www.twitch.tv/directory/category/' + (c.slug || slugifyTwitchCategory(c.name)); }

    // list.some(item => same(item, entry)) without walking the whole list for
    // every entry: two can only be the same when one of same.fields agrees.
    function finder(list, same) {
        const groups = new Map();
        const keys = entry => same.fields.filter(field => entry[field])
            .map(field => field + ':' + entry[field].toLowerCase().trim());
        const add = entry => keys(entry).forEach(key => {
            if (groups.has(key)) groups.get(key).push(entry);
            else groups.set(key, [entry]);
        });
        list.forEach(add);
        return { add, has: entry => keys(entry).some(key => (groups.get(key) || []).some(item => same(item, entry))) };
    }

    // Merge an imported payload into current data (union of lists).
    function mergeImport(current, incoming) {
        const out = normalize(current);
        const inc = normalize(incoming);
        let addedVideos = 0, addedChannels = 0, addedKeywords = 0;
        const vids = new Set(out.hiddenVideoIds);
        for (const v of inc.hiddenVideoIds) {
            if (!vids.has(v)) { vids.add(v); addedVideos++; }
        }
        out.hiddenVideoIds = [...vids];
        const addMissing = (field, same) => {
            const known = finder(out[field], same);
            let added = 0;
            for (const entry of inc[field]) {
                if (known.has(entry)) continue;
                known.add(entry);
                out[field].push(entry);
                added++;
            }
            return added;
        };
        addedChannels += addMissing('blockedChannels', sameChannel);
        const kws = new Set(out.blockedKeywords);
        for (const k of inc.blockedKeywords) {
            if (!kws.has(k)) { kws.add(k); addedKeywords++; }
        }
        out.blockedKeywords = [...kws];
        // SponsorBlock whitelist: union by channel identity (not counted in
        // the "channels" tally, which refers to blocked channels).
        addMissing('sbWhitelist', sameChannel);
        addedChannels += addMissing('twitchBlockedChannels', sameTwitchChannel);
        addedChannels += addMissing('twitchBlockedCategories', sameTwitchCategory);
        const twKws = new Set(out.twitchBlockedKeywords);
        for (const k of inc.twitchBlockedKeywords) {
            if (!twKws.has(k)) { twKws.add(k); addedKeywords++; }
        }
        out.twitchBlockedKeywords = [...twKws];
        // Keyword-style lists added in 4.2: tags, chat filters, comment keywords.
        for (const field of ['twitchBlockedTags', 'twitchHighlightKeywords',
                             'twitchChatBlockKeywords', 'twitchChatBlockUsers',
                             'ytCommentKeywords']) {
            const set = new Set(out[field]);
            for (const k of inc[field]) {
                if (!set.has(k)) { set.add(k); addedKeywords++; }
            }
            out[field] = [...set];
        }
        // Shared feature data is imported only when that category is present.
        // Merge mode keeps local profile/rule choices on collisions and unions
        // collection/sidebar identities.
        if (incoming && incoming.inputBindings && typeof incoming.inputBindings === 'object') {
            out.inputBindings = inc.inputBindings;
        }
        if (incoming && Array.isArray(incoming.playbackProfiles)) {
            const profiles = new Map(out.playbackProfiles.map(profile => [profile.id, profile]));
            for (const profile of inc.playbackProfiles) {
                if (!profiles.has(profile.id)) profiles.set(profile.id, profile);
            }
            out.playbackProfiles = [...profiles.values()];
        }
        if (incoming && incoming.activePlaybackProfiles &&
                typeof incoming.activePlaybackProfiles === 'object') {
            out.activePlaybackProfiles = Object.assign(
                {}, inc.activePlaybackProfiles, out.activePlaybackProfiles);
        }
        if (incoming && incoming.channelPlaybackProfiles &&
                typeof incoming.channelPlaybackProfiles === 'object') {
            out.channelPlaybackProfiles = {
                youtube: Object.assign(
                    {}, inc.channelPlaybackProfiles.youtube, out.channelPlaybackProfiles.youtube),
                twitch: Object.assign(
                    {}, inc.channelPlaybackProfiles.twitch, out.channelPlaybackProfiles.twitch)
            };
        }
        if (incoming && Array.isArray(incoming.ytCollections)) {
            for (const collection of inc.ytCollections) {
                const local = out.ytCollections.find(item => item.id === collection.id);
                if (!local) {
                    out.ytCollections.push(collection);
                    continue;
                }
                const keys = new Set(local.channels.map(channel => channel.key.toLowerCase()));
                for (const channel of collection.channels) {
                    if (!keys.has(channel.key.toLowerCase())) {
                        keys.add(channel.key.toLowerCase());
                        local.channels.push(channel);
                    }
                }
            }
        }
        if (incoming && incoming.twitchSidebar && typeof incoming.twitchSidebar === 'object') {
            const favourites = new Map(
                out.twitchSidebar.favorites.map(channel => [channel.login, channel]));
            for (const channel of inc.twitchSidebar.favorites) {
                if (!favourites.has(channel.login)) favourites.set(channel.login, channel);
            }
            out.twitchSidebar.favorites = [...favourites.values()];
            for (const group of inc.twitchSidebar.groups) {
                const local = out.twitchSidebar.groups.find(item => item.id === group.id);
                if (!local) {
                    out.twitchSidebar.groups.push(group);
                    continue;
                }
                const channels = new Map(
                    local.channels.map(channel => [channel.login, channel]));
                for (const channel of group.channels) {
                    if (!channels.has(channel.login)) channels.set(channel.login, channel);
                }
                local.channels = [...channels.values()];
            }
        }
        if (incoming && Array.isArray(incoming.settingsPresets)) {
            const presets = new Map(out.settingsPresets.map(preset => [preset.id, preset]));
            for (const preset of inc.settingsPresets) {
                if (!presets.has(preset.id)) presets.set(preset.id, preset);
            }
            out.settingsPresets = [...presets.values()];
        }
        if (incoming && incoming.hiddenVideoMetadata &&
                typeof incoming.hiddenVideoMetadata === 'object') {
            out.hiddenVideoMetadata = Object.assign(
                {}, inc.hiddenVideoMetadata, out.hiddenVideoMetadata);
        }
        if (incoming && incoming.twitchPlayer && typeof incoming.twitchPlayer === 'object') {
            out.twitchPlayer = inc.twitchPlayer;
        }
        if (incoming && incoming.twitchChatOverlay &&
                typeof incoming.twitchChatOverlay === 'object') {
            out.twitchChatOverlay = inc.twitchChatOverlay;
        }
        if (typeof YTBFeatures !== 'undefined') {
            Object.assign(out, YTBFeatures.normalizeFeatureData(out));
        }
        // Per-channel speeds: incoming entries win only where local has none.
        out.ytChannelSpeeds = Object.assign({}, inc.ytChannelSpeeds, out.ytChannelSpeeds);
        // Only take settings the file actually carries — never let a
        // lists-only payload reset settings to defaults.
        if (incoming && incoming.settings && typeof incoming.settings === 'object') {
            out.settings = Object.assign({}, out.settings, incoming.settings);
            out.settings.watchedThreshold = clampThreshold(out.settings.watchedThreshold);
            out.settings.volumeBoost = clampBoost(out.settings.volumeBoost);
        }
        return { data: out, addedVideos, addedChannels, addedKeywords };
    }

    function isValidPayload(obj) {
        return !!(obj && typeof obj === 'object' &&
            (Array.isArray(obj.blockedChannels) || Array.isArray(obj.hiddenVideoIds) ||
             Array.isArray(obj.blockedKeywords) || Array.isArray(obj.sbWhitelist) ||
             Array.isArray(obj.twitchBlockedChannels) ||
             Array.isArray(obj.twitchBlockedCategories) || Array.isArray(obj.twitchBlockedKeywords) ||
             Array.isArray(obj.twitchBlockedTags) || Array.isArray(obj.twitchHighlightKeywords) ||
             Array.isArray(obj.twitchChatBlockKeywords) || Array.isArray(obj.twitchChatBlockUsers) ||
             Array.isArray(obj.ytCommentKeywords) ||
             obj.inputBindings || Array.isArray(obj.playbackProfiles) ||
             Array.isArray(obj.ytCollections) || obj.twitchSidebar ||
             Array.isArray(obj.settingsPresets) || obj.hiddenVideoMetadata ||
             obj.twitchPlayer || obj.twitchChatOverlay ||
             obj.settings));
    }

    // A change can touch any of the three keys, and the joined record needs
    // the ones it didn't carry, so each change re-reads them. Only the newest
    // read is delivered.
    function onChanged(cb) {
        const keys = [STORAGE_KEY, ...splitKeys()];
        let latest = 0;
        api.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !keys.some(key => changes[key])) return;
            const request = ++latest;
            load().then(record => { if (request === latest) cb(record); }).catch(() => {});
        });
    }

    /* ---- shared by the popup and both settings pages ---- */

    // For a list that is built again from scratch: ticks, scroll position and
    // keyboard focus stay with their row (rows are known by data-key). When
    // the focused row is gone, the one that took its place gets the focus.
    function keepPlace(list, rebuild, fallback) {
        const controls = row => [...row.querySelectorAll('a, button, input')];
        const boxes = () => [...list.children]
            .map(row => ({ key: row.dataset.key, box: row.querySelector('input.sel') })).filter(item => item.box);
        const ticked = new Set(boxes().filter(item => item.box.checked).map(item => item.key));
        const top = list.scrollTop;
        const focused = document.activeElement;
        const before = [...list.children];
        const index = focused && focused !== list && list.contains(focused)
            ? before.findIndex(row => row.contains(focused)) : -1;
        const control = index < 0 ? -1 : controls(before[index]).indexOf(focused);
        rebuild();
        boxes().forEach(item => { item.box.checked = ticked.has(item.key); });
        list.scrollTop = top;
        if (index < 0) return;
        const rows = [...list.children].filter(row => controls(row).length);
        const row = rows.find(item => item.dataset.key === before[index].dataset.key) ||
            rows[Math.min(index, rows.length - 1)];
        const own = row ? controls(row) : [];
        const usable = own.filter(item => !item.disabled);
        const target = usable.includes(own[control]) ? own[control] : usable[usable.length - 1] || fallback;
        if (target) target.focus();
    }

    // Firefox for Android has storage.sync, but never exchanges it.
    const NO_SYNC_ON_ANDROID = 'Firefox for Android does not sync add-on data, so this has no effect on this device.';
    const isAndroid = () => Promise.resolve(api.runtime.getPlatformInfo())
        .then(info => info.os === 'android').catch(() => false);

    // Shows `value` unless the field already shows it, so that a save made
    // elsewhere can't wipe a half-typed number.
    function showValue(field, value) {
        if (field._shown === value) return;
        field._shown = value;
        field.value = value;
    }

    // A message that goes away by itself, however soon the next one follows.
    function say(element, message, isError, ms) {
        element.textContent = message || '';
        element.classList.toggle('err', !!isError);
        clearTimeout(element._timer);
        if (message && ms) element._timer = setTimeout(() => say(element, ''), ms);
    }

    function exportFilename() {
        return 'youtube-blocklist-' + new Date().toISOString().slice(0, 10) + '.json';
    }

    function downloadJson(data, filename) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename || exportFilename();
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return {
        DEFAULT_SETTINGS,
        MAX_KEYWORD,
        normalize, clampThreshold, clampBoost, clampInt, clampFloat, clampSpeed, cleanKeywords,
        load, save, onChanged,
        parseChannelInput, channelInputError, sameChannel, addChannel, addWhitelistChannel,
        channelLabel, channelUrl,
        parseTwitchChannelInput, parseTwitchCategoryInput, slugifyTwitchCategory,
        sameTwitchChannel, sameTwitchCategory, addTwitchChannel, addTwitchCategory,
        twitchChannelLabel, twitchChannelUrl, twitchCategoryLabel, twitchCategoryUrl,
        finder, mergeImport, isValidPayload,
        keepPlace, showValue, say, isAndroid, NO_SYNC_ON_ANDROID,
        exportFilename, downloadJson
    };
})();
if (typeof globalThis !== 'undefined') globalThis.YTB = YTB;
