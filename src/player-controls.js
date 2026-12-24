/* ==================================================================
 * Cross-site configurable player input and playback-profile runtime.
 * Uses only HTMLMediaElement/page player APIs and local browser storage.
 * ================================================================== */
/* global browser, chrome, YTBFeatures */
(function () {
    'use strict';

    if (typeof YTBFeatures === 'undefined') return;
    const api = typeof browser !== 'undefined' ? browser : chrome;
    const SITE = /(^|\.)twitch\.tv$/.test(location.hostname) ? 'twitch' :
        /(^|\.)youtube\.com$/.test(location.hostname) ? 'youtube' : '';
    if (!SITE) return;

    const STORAGE_KEY = 'data';
    const TAKEOVER_EVENT = 'ytb-player-controls-takeover';
    const INSTANCE_ID = Math.random().toString(36).slice(2);
    let retired = false;
    let rawData = {};
    let featureData = YTBFeatures.normalizeFeatureData({});
    let settings = {};
    let currentMediaSignature = '';
    let applyTimer = null;
    let osdTimer = null;
    let lastUrl = location.href;
    let profileApplying = false;
    let profileFieldsSignature = null;
    // Profile passes put off while the player is still on the previous video:
    // 25 passes 120 ms apart (3 s) cover the ~150 ms YouTube takes with room to spare.
    const LIVE_WAIT_LIMIT = 25;
    let liveWaits = 0;
    // What the profile was last applied to, and what the main player loaded
    // since. An ad break loads the same video again, and a page opened under
    // the miniplayer loads nothing: neither may undo a choice made by hand.
    let appliedTo = '';                     // profile id | video id
    let mediaLoaded = false, adSince = false, mediaAt = 0;
    let videoRate = { key: '', rate: 0 };   // the speed last chosen on a video
    let rateTimer = null;

    document.dispatchEvent(new CustomEvent(TAKEOVER_EVENT, { detail: INSTANCE_ID }));

    function onTakeover(event) {
        if (event.detail !== INSTANCE_ID) retire();
    }
    document.addEventListener(TAKEOVER_EVENT, onTakeover);

    // YouTube's hover previews are players of their own: never the one meant.
    const PREVIEWS = 'ytd-video-preview, #inline-preview-player';

    function playerVideo() {
        const videos = [...document.querySelectorAll('video')]
            .filter(video => SITE !== 'youtube' || !video.closest(PREVIEWS));
        return videos.find(video => video.readyState > 0 && video.getBoundingClientRect().width > 100) ||
            videos.find(video => video.readyState > 0) || videos[0] || null;
    }

    function playerRoot(video) {
        if (SITE === 'youtube') return document.getElementById('movie_player') ||
            (video && video.closest('#player, ytd-player')) || video;
        return document.querySelector('.video-player__container, [data-a-target="video-player"]') ||
            (video && video.parentElement) || video;
    }

    // The channel of what plays, under every key a rule can have for it.
    function channelKeys() {
        if (SITE === 'twitch') {
            const part = location.pathname.split('/').filter(Boolean)[0] || '';
            if (/^(?:videos|directory|search|settings|downloads|subscriptions|inventory|drops|clip|clips)$/i.test(part)) {
                const link = document.querySelector('a[data-a-target="stream-title"], a[href^="/"][data-test-selector*="channel"]');
                return link ? [(link.getAttribute('href') || '').split('/').filter(Boolean)[0].toLowerCase()] : [];
            }
            return /^[a-z0-9_]{2,25}$/i.test(part) ? [part.toLowerCase()] : [];
        }
        const known = YTBFeatures.playerOwner(YTBFeatures.watchPageVideo(location));
        const owner = known ? null : document.querySelector(
            'ytd-watch-metadata ytd-channel-name a[href], #owner ytd-channel-name a[href], ' +
            'ytm-slim-owner-renderer a[href*="/@"], ytm-slim-owner-renderer a[href*="/channel/"]'
        );
        const href = owner && owner.getAttribute('href') || '';
        const id = known ? known.channelId : (href.match(/\/channel\/(UC[\w-]+)/) || [])[1];
        const handle = known ? known.handle : YTBFeatures.handleFrom(href);
        return [id && 'id:' + id, handle && 'handle:' + handle].filter(Boolean);
    }

    function mediaSignature(video) {
        if (!video) return '';
        const pageId = SITE === 'youtube'
            ? YTBFeatures.watchPageVideo(location) || location.pathname
            : location.pathname;
        return SITE + '|' + pageId + '|' + (video.currentSrc || video.src || '');
    }

    function showOsd(message, kind) {
        if (retired || !document.body) return;
        let element = document.getElementById('ytb-input-osd');
        if (!element) {
            element = document.createElement('div');
            element.id = 'ytb-input-osd';
            element.setAttribute('role', 'status');
            element.setAttribute('aria-live', 'polite');
            document.body.appendChild(element);
        }
        element.textContent = message;
        element.dataset.kind = kind || '';
        element.classList.add('ytb-input-osd-visible');
        clearTimeout(osdTimer);
        osdTimer = setTimeout(() => element.classList.remove('ytb-input-osd-visible'), 1300);
    }

    function showProfileChip(selection, root) {
        if (!root || !selection || !selection.profile) return;
        let chip = root.querySelector && root.querySelector('.ytb-active-profile-chip');
        if (!chip) {
            chip = document.createElement('div');
            chip.className = 'ytb-active-profile-chip';
            chip.setAttribute('role', 'status');
            root.appendChild(chip);
        }
        chip.textContent = selection.profile.name +
            (selection.source === 'channel' ? ' · channel profile' : ' · global profile');
        chip.title = 'Active YouTube/Twitch Enhancer playback profile';
        chip.classList.add('ytb-active-profile-chip-visible');
        clearTimeout(chip._ytbTimer);
        chip._ytbTimer = setTimeout(() => chip.classList.remove('ytb-active-profile-chip-visible'), 3500);
    }

    function isLiveTwitch() {
        return SITE === 'twitch' &&
            !/^\/videos\/\d+/.test(location.pathname) &&
            location.hostname !== 'clips.twitch.tv' &&
            !/\/clip\//.test(location.pathname);
    }

    // YouTube's player: true or false, or null while it is still on the
    // previous video. Same rules as livePlayerState() in content.js: the
    // player API's video data, and only when it describes the video in the
    // URL; the time display's "ytp-live" switch when there is no API.
    function youTubeLiveState() {
        const player = document.getElementById('movie_player');
        if (!player) return false;
        const data = youTubePlayerLiveData(player);
        if (data) {
            const vid = YTBFeatures.watchPageVideo(location);
            if (vid && data.videoId && data.videoId !== vid) return null;
            return data.isLive;
        }
        if (player.classList && player.classList.contains('ad-showing')) return null;
        return !!(player.querySelector && player.querySelector('.ytp-time-display.ytp-live'));
    }

    function youTubePlayerLiveData(player) {
        try {
            const pageApi = player.wrappedJSObject || player;
            if (typeof pageApi.getVideoData !== 'function') return pageYouTubeLiveData();
            const data = pageApi.getVideoData();
            if (data && typeof data.isLive === 'boolean') {
                return { videoId: String(data.video_id || ''), isLive: data.isLive };
            }
        } catch (error) { /* use the DOM signal */ }
        return null;
    }

    // Chromium's isolated world cannot reach the page player API:
    // page-quality.js answers a ytb-live-query DOM event with a ytb-live-data
    // event (a JSON string) before dispatchEvent() returns.
    function pageYouTubeLiveData() {
        let reply = '';
        const onReply = event => { if (typeof event.detail === 'string') reply = event.detail; };
        document.addEventListener('ytb-live-data', onReply);
        try {
            document.dispatchEvent(new CustomEvent('ytb-live-query'));
        } catch (error) { /* no answer: use the DOM signal */ }
        document.removeEventListener('ytb-live-data', onReply);
        try {
            const data = reply ? JSON.parse(reply) : null;
            if (data && typeof data.isLive === 'boolean') {
                return { videoId: String(data.videoId || ''), isLive: data.isLive };
            }
        } catch (error) { /* malformed: use the DOM signal */ }
        return null;
    }

    // Speeding up a live stream races to the live edge and stalls, so
    // profiles leave live speed alone on both sites.
    function liveStreamState() {
        return SITE === 'twitch' ? isLiveTwitch() : youTubeLiveState();
    }

    function clickFirst(selectors) {
        const element = document.querySelector(selectors);
        if (!element) return false;
        element.click();
        return true;
    }

    function screenshotFallback(video) {
        if (!video || !video.videoWidth || !video.videoHeight) return false;
        try {
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            canvas.getContext('2d').drawImage(video, 0, 0);
            canvas.toBlob(blob => {
                if (!blob) return showOsd('Screenshot unavailable', 'error');
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement('a');
                anchor.href = url;
                anchor.download = SITE + '-' + new Date().toISOString()
                    .replace(/[:T]/g, '-').slice(0, 19) + '.png';
                document.body.appendChild(anchor);
                anchor.click();
                anchor.remove();
                setTimeout(() => URL.revokeObjectURL(url), 2000);
                showOsd('Screenshot saved');
            }, 'image/png');
            return true;
        } catch (error) {
            return false;
        }
    }

    // On YouTube the volume steps go through the player's own volume (0-100,
    // what its slider shows). The element's volume differs from it because
    // loudness normalization plays a loud master at 0.497 with the slider at
    // 100% (verified live 2026-11 on NU75uz0b8EU). Returns the new percent.
    // An active boost takes the step instead (content.js and twitch.js): it
    // holds the site's own volume at 100%, so a step down would snap back.
    function stepVolume(video, step) {
        const request = { site: SITE, step, percent: null };
        document.dispatchEvent(new CustomEvent('ytb-volume-step', { detail: request }));
        if (request.percent !== null) return request.percent;
        if (SITE === 'youtube') {
            try {
                const player = document.getElementById('movie_player');
                const pageApi = player && (player.wrappedJSObject || player);
                const current = pageApi && typeof pageApi.getVolume === 'function' &&
                    typeof pageApi.setVolume === 'function' ? Number(pageApi.getVolume()) : NaN;
                if (Number.isFinite(current)) {
                    const level = Math.min(100, Math.max(0, Math.round(current + step)));
                    pageApi.setVolume(level);
                    if (level > 0 && typeof pageApi.isMuted === 'function' && pageApi.isMuted() &&
                        typeof pageApi.unMute === 'function') pageApi.unMute();
                    if (level > 0) video.muted = false;
                    return level;
                }
                const pageCurrent = pageYouTubeVolume();
                if (pageCurrent != null) {
                    const level = Math.min(100, Math.max(0, Math.round(pageCurrent + step)));
                    if (pageYouTubeVolume(level) != null) {
                        if (level > 0) video.muted = false;
                        return level;
                    }
                }
            } catch (error) { /* step the element below */ }
        }
        // Twitch does not notice a volume written to the element: its slider
        // stays put, nothing is saved, and a reload brings the old level
        // back. A change through its own slider moves it, is saved, and
        // unmutes a muted player (verified live 2026-11-27). A content
        // script's write to the input lands past the value tracker React
        // keeps on the page's side, so React sees a new value with the event.
        const slider = SITE === 'twitch'
            ? document.querySelector('input[data-a-target="player-volume-slider"]') : null;
        if (slider) {
            const level = Math.min(100, Math.max(0,
                Math.round((video.muted ? 0 : video.volume * 100) + step)));
            try {
                slider.value = String(level / 100);
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
            } catch (error) { /* the element below */ }
            if (level > 0 && video.muted) video.muted = false;
            if (Math.abs(video.volume - level / 100) > 0.005) video.volume = level / 100;
            return level;
        }
        video.volume = Math.min(1, Math.max(0, video.volume + step / 100));
        if (video.volume > 0) video.muted = false;
        return Math.round(video.volume * 100);
    }

    // Chromium's isolated world cannot reach the page player API:
    // page-quality.js answers ytb-volume-query (and ytb-volume-set, once it
    // has set the level) with a ytb-volume-data event (a JSON string
    // { volume }) before dispatchEvent() returns. Null without an answer.
    function pageYouTubeVolume(setTo) {
        let reply = '';
        const onReply = event => { if (typeof event.detail === 'string') reply = event.detail; };
        document.addEventListener('ytb-volume-data', onReply);
        try {
            document.dispatchEvent(setTo == null
                ? new CustomEvent('ytb-volume-query')
                : new CustomEvent('ytb-volume-set', { detail: String(setTo) }));
        } catch (error) { /* no answer: step the element */ }
        document.removeEventListener('ytb-volume-data', onReply);
        try {
            const data = reply ? JSON.parse(reply) : null;
            const volume = data ? Number(data.volume) : NaN;
            return Number.isFinite(volume) ? volume : null;
        } catch (error) { return null; }
    }

    function setSpeed(video, value) {
        if (!video || (SITE === 'twitch' && isLiveTwitch())) return false;
        const speed = Math.min(8, Math.max(0.1, Math.round(value * 100) / 100));
        video.playbackRate = speed;
        showOsd('Speed ' + speed + '×');
        // The YouTube content script owns the per-channel speed memory.
        document.dispatchEvent(new CustomEvent('ytb-speed-action', {
            detail: { site: SITE, speed }
        }));
        return true;
    }

    function actionFor(type, gesture) {
        const siteBindings = featureData.inputBindings[SITE];
        if (!siteBindings || !siteBindings.enabled) return '';
        for (const action of YTBFeatures.ACTION_CATALOGUE) {
            if (!action.sites.includes(SITE)) continue;
            if (siteBindings[type][action.id] === gesture) return action.id;
        }
        return '';
    }

    function siteEnabled() {
        return (SITE === 'youtube' ? settings.enabled : settings.twEnabled) !== false;
    }

    function actionAllowed(action) {
        if (!siteEnabled()) return false;
        if (action === 'speedDown' || action === 'speedUp' || action === 'speedReset') {
            const legacy = SITE === 'youtube' ? settings.ytSpeedHotkeys : settings.twSpeedHotkeys;
            return legacy !== false;
        }
        return true;
    }

    function runAction(action) {
        if (!action || !actionAllowed(action)) return false;
        const video = playerVideo();
        if (!video) return false;
        const seekStep = SITE === 'twitch'
            ? Math.max(1, Math.min(60, parseInt(settings.twSeekStep, 10) || 10)) : 5;
        switch (action) {
        case 'playPause':
            if (video.paused) video.play().catch(() => {});
            else video.pause();
            showOsd(video.paused ? 'Paused' : 'Playing');
            return true;
        case 'seekBackward':
            video.currentTime = Math.max(0, video.currentTime - seekStep);
            showOsd('Back ' + seekStep + 's');
            return true;
        case 'seekForward':
            video.currentTime = Math.min(Number.isFinite(video.duration) ? video.duration : Infinity,
                video.currentTime + seekStep);
            showOsd('Forward ' + seekStep + 's');
            return true;
        case 'frameBackward':
        case 'frameForward':
            if (SITE !== 'youtube') return false;
            video.pause();
            video.currentTime = Math.max(0, video.currentTime +
                (action === 'frameBackward' ? -1 : 1) / 30);
            showOsd(action === 'frameBackward' ? 'Previous frame' : 'Next frame');
            return true;
        case 'speedDown':
            return setSpeed(video, (video.playbackRate || 1) - 0.25);
        case 'speedUp':
            return setSpeed(video, (video.playbackRate || 1) + 0.25);
        case 'speedReset':
            return setSpeed(video, 1);
        case 'volumeDown':
        case 'volumeUp':
            showOsd('Volume ' + stepVolume(video, action === 'volumeDown' ? -5 : 5) + '%');
            return true;
        case 'mute': {
            // YouTube's player keeps a state of its own: muted past it, its
            // button and its own "m" are one press behind. Twitch's follows
            // the element (both seen live 2026-12-24).
            const muted = !video.muted;
            if (SITE === 'youtube') clickFirst('#movie_player .ytp-mute-button');
            if (video.muted !== muted) video.muted = muted;
            showOsd(muted ? 'Muted' : 'Unmuted');
            return true;
        }
        case 'screenshot':
            if (SITE === 'youtube' && clickFirst('.ytb-shot-btn')) return true;
            if (SITE === 'twitch' && clickFirst(
                '#ytbtw-clipbar button[title^="Save a screenshot"]')) return true;
            return screenshotFallback(video);
        case 'loop':
            return SITE === 'youtube' && clickFirst('.ytb-loop-btn');
        case 'cinema':
            return clickFirst(SITE === 'youtube'
                ? '.ytb-cinema-btn'
                : '#ytbtw-clipbar button[title^="Darken everything"]');
        case 'captions':
            return clickFirst(SITE === 'youtube'
                ? '.ytp-subtitles-button'
                : 'button[data-a-target*="caption"], button[aria-pressed][aria-label*="caption" i]');
        case 'previousChapter':
        case 'nextChapter':
            document.dispatchEvent(new CustomEvent('ytb-workspace-action', {
                detail: { action }
            }));
            showOsd(action === 'previousChapter' ? 'Previous chapter' : 'Next chapter');
            return true;
        case 'liveEdge':
            // twitch-experience.js knows where a live stream's downloaded data ends.
            if (SITE !== 'twitch' || !isLiveTwitch()) return false;
            document.dispatchEvent(new CustomEvent('ytbtw-experience-action', {
                detail: { action }
            }));
            return true;
        case 'chatOverlay':
            if (SITE !== 'twitch') return false;
            document.dispatchEvent(new CustomEvent('ytbtw-experience-action', {
                detail: { action }
            }));
            showOsd('Chat overlay toggled');
            return true;
        default:
            return false;
        }
    }

    function onKeyDown(event) {
        if (retired || event.defaultPrevented || event.repeat ||
            YTBFeatures.isEditableTarget(event.target)) return;
        const chord = YTBFeatures.eventToChord(event);
        if (!chord || YTBFeatures.isReservedChord(chord)) return;
        const action = actionFor('keyboard', chord);
        if (!action || !runAction(action)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function onPointerUp(event) {
        if (retired || event.button === 0 || event.button === 2 || !playerRoot(playerVideo()) ||
            !playerRoot(playerVideo()).contains(event.target)) return;
        const action = actionFor('mouse', 'Mouse' + event.button);
        if (!action || !runAction(action)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    // One action per wheel notch. A touchpad, and every wheel in Chromium,
    // reports pixels in many small events: those add up to a notch.
    // (Same rule as wheelSteps() in content.js and twitch.js.)
    let wheelSum = 0, wheelSumAt = 0;
    function wheelNotch(event, mode) {
        if (mode === 2) return true;
        const now = Date.now();
        if ((mode !== 1 && now - wheelSumAt > 400) || (wheelSum < 0) !== (event.deltaY < 0)) wheelSum = 0;
        wheelSumAt = now;
        wheelSum += event.deltaY;
        const lines = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '') ? 1 : 3;
        if (Math.abs(wheelSum) < (mode === 1 ? lines : 50)) return false;
        wheelSum = 0;
        return true;
    }

    // Menus and panels inside the player scroll by themselves.
    const WHEEL_PANELS = '.ytp-popup, .ytp-settings-menu, #ytb-sb-panel, #ytbtw-chat-overlay, ' +
        '[data-a-target="player-settings-menu"], [role="dialog"], [role="menu"]';

    function onWheel(event) {
        if (retired || event.ctrlKey) return;      // Ctrl+wheel and a pinch zoom the page
        // Before any delta: Firefox answers in lines only to a page that asks
        // for the mode first, and then does so for every later listener too.
        const mode = event.deltaMode;
        if (!event.deltaY) return;
        // Resolve the shortcut first: finding the player measures layout.
        const action = actionFor('wheel', event.deltaY < 0 ? 'WheelUp' : 'WheelDown');
        if (!action || !actionAllowed(action)) return;
        const root = playerRoot(playerVideo());
        if (!root || !root.contains(event.target)) return;
        const panel = event.target.closest(WHEEL_PANELS);
        if (panel && root.contains(panel)) return;
        if (wheelNotch(event, mode) && !runAction(action)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    // A non-passive wheel listener makes the browser wait for this script
    // before every scroll it covers, so one exists only while a wheel shortcut
    // is configured, and only on the player's parent. Capturing there still
    // runs before content.js's own listener on #movie_player, so a configured
    // shortcut keeps priority over scroll-for-volume.
    let wheelTarget = null;

    function wheelShortcutsConfigured() {
        const siteBindings = featureData.inputBindings[SITE];
        return !!(siteEnabled() && siteBindings && siteBindings.enabled &&
            Object.values(siteBindings.wheel || {}).some(Boolean));
    }

    function ensureWheelListener() {
        if (retired) return;
        const root = wheelShortcutsConfigured() ? playerRoot(playerVideo()) : null;
        const target = root ? root.parentElement || root : null;
        if (target === wheelTarget) return;
        if (wheelTarget) wheelTarget.removeEventListener('wheel', onWheel, true);
        wheelTarget = target;
        if (target) target.addEventListener('wheel', onWheel, { capture: true, passive: false });
    }

    function chooseYouTubeQuality(profile) {
        if (!profile || profile.quality === 'current') return;
        const player = document.getElementById('movie_player');
        const pageApi = player && (player.wrappedJSObject || player);
        if (!pageApi || typeof pageApi.getAvailableQualityLevels !== 'function') {
            // Chromium's isolated world cannot reach the page player API;
            // page-quality.js repeats this selection in the MAIN world.
            if (player) {
                window.postMessage(
                    { type: 'ytb-profile-quality', quality: profile.quality },
                    location.origin
                );
            }
            return;
        }
        let available;
        try { available = [...pageApi.getAvailableQualityLevels()]; } catch (error) { return; }
        if (!available.length) return;
        const map = {
            '2160': 'hd2160', '1440': 'hd1440', '1080': 'hd1080',
            '720': 'hd720', '480': 'large', '360': 'medium'
        };
        const order = ['highres', 'hd4320', 'hd2880', 'hd2160', 'hd1440',
            'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
        let quality = profile.quality === 'max' ? available[0] : map[profile.quality];
        if (!available.includes(quality)) {
            const requested = order.indexOf(quality);
            quality = available
                .slice()
                .sort((a, b) => order.indexOf(a) - order.indexOf(b))
                .find(level => order.indexOf(level) >= requested) || available[available.length - 1];
        }
        try {
            if (typeof pageApi.setPlaybackQualityRange === 'function') {
                pageApi.setPlaybackQualityRange(quality, quality);
            }
            if (typeof pageApi.setPlaybackQuality === 'function') pageApi.setPlaybackQuality(quality);
        } catch (error) { /* page API changed; leave native setting alone */ }
    }

    function setTriState(profile, field, currentSelector, onSelector) {
        const wanted = profile[field];
        if (wanted === 'unchanged') return;
        const button = document.querySelector(currentSelector);
        if (!button) return;
        const isOn = button.classList.contains('ytb-on') ||
            button.classList.contains('ytbtw-active') ||
            button.getAttribute('aria-pressed') === 'true';
        if ((wanted === 'on') !== isOn) {
            const target = onSelector ? document.querySelector(onSelector) : button;
            if (target) target.click();
        }
    }

    function applyProfile(force) {
        if (retired || !siteEnabled()) return;
        // Runs on new media, navigation and binding edits: when the player
        // or its shortcuts can have changed.
        ensureWheelListener();
        const video = playerVideo();
        if (!video || video.readyState < 1) return;
        const signature = mediaSignature(video);
        if (!force && signature && signature === currentMediaSignature) return;
        const selection = YTBFeatures.selectPlaybackProfile(rawData, SITE, channelKeys());
        if (!selection || !selection.profile) return;
        const live = liveStreamState();
        if (live === null && liveWaits < LIVE_WAIT_LIMIT) {
            // The player is still on the previous video: try again shortly.
            liveWaits++;
            scheduleProfile(force);
            return;
        }
        liveWaits = 0;
        currentMediaSignature = signature;
        const profile = selection.profile;
        let afterAd = false;
        if (SITE === 'youtube') {
            if (adShowing()) {              // the video's own media follows the ad
                adSince = true;
                scheduleProfile(force, 1000);
                return;
            }
            const key = youTubeVideoKey();
            const again = !!key && appliedTo === profile.id + '|' + key;
            if (again && !mediaLoaded) return;
            afterAd = again && adSince;
            mediaLoaded = adSince = false;
            appliedTo = profile.id + '|' + key;
            if (!again) videoRate = { key: '', rate: 0 };       // chosen on an earlier visit to this video
            if (afterAd && videoRate.key === key) {
                if (live === false) video.playbackRate = videoRate.rate;
                return;
            }
        }
        profileApplying = true;
        // Still unknown after the wait: leave the speed alone rather than
        // risk speeding up a live stream.
        if (profile.speed !== null && live === false) {
            video.playbackRate = profile.speed;
        }
        // After an ad only the speed is gone; the rest is as the user left it.
        if (SITE === 'youtube') { if (!afterAd) chooseYouTubeQuality(profile); }
        else if (profile.quality === 'max') {
            try {
                localStorage.setItem('video-quality-highest-available', 'true');
                localStorage.setItem('s-qs-ts', String(Date.now()));
            } catch (error) { /* storage unavailable */ }
        }
        if (profile.captions !== 'unchanged' && !afterAd) {
            const captionButton = document.querySelector(SITE === 'youtube'
                ? '.ytp-subtitles-button'
                : 'button[data-a-target*="caption"], button[aria-label*="caption" i]');
            if (captionButton) {
                const on = captionButton.getAttribute('aria-pressed') === 'true';
                if ((profile.captions === 'on') !== on) captionButton.click();
            }
        }
        if (!afterAd) setTriState(profile, 'compressor',
            SITE === 'youtube' ? '.ytb-comp-btn' : '.ytbtw-comp-btn');
        document.dispatchEvent(new CustomEvent('ytb-apply-playback-profile', {
            detail: {
                site: SITE,
                id: profile.id,
                speed: profile.speed,
                volumeBoost: profile.volumeBoost,
                quality: profile.quality,
                source: selection.source
            }
        }));
        showProfileChip(selection, playerRoot(video));
        profileApplying = false;
    }

    function scheduleProfile(force, delay) {
        clearTimeout(applyTimer);
        applyTimer = setTimeout(() => applyProfile(!!force), delay || 120);
    }

    function adShowing() {
        const player = document.getElementById('movie_player');
        return !!(player && player.classList && player.classList.contains('ad-showing'));
    }

    // The video the player is on, which the miniplayer keeps while pages change.
    function youTubeVideoKey() {
        const player = document.getElementById('movie_player');
        const data = player && youTubePlayerLiveData(player);
        return data && data.videoId || YTBFeatures.watchPageVideo(location) || '';
    }

    // A speed change on the main player. Around a media load it is the
    // browser's or YouTube's doing, not a choice: wait and see whether one follows.
    function onRateChange(event) {
        const main = document.getElementById('movie_player');
        if (!main || !main.contains(event.target) || event.target.readyState < 1 ||
            adShowing() || Date.now() - mediaAt < 1000) return;
        const choice = { key: youTubeVideoKey(), rate: event.target.playbackRate };
        const loadsBefore = mediaAt;
        clearTimeout(rateTimer);
        rateTimer = setTimeout(() => {
            if (!retired && mediaAt === loadsBefore && !adShowing()) videoRate = choice;
        }, 500);
    }

    function onMediaEvent(event) {
        if (profileApplying) return;
        if (event.type === 'loadedmetadata' || event.type === 'emptied') {
            if (SITE === 'youtube') {
                // Other players share the page: only the one being watched
                // means a new video.
                const main = document.getElementById('movie_player');
                if (event.target.closest(PREVIEWS) || (main && !main.contains(event.target) &&
                    !event.target.closest('#shorts-player'))) return;
                if (adShowing()) adSince = true;
            }
            mediaLoaded = true;
            mediaAt = Date.now();
            currentMediaSignature = '';
            scheduleProfile(true);
        }
    }

    // Only the playback-profile fields re-run the profile. Every other write to
    // the shared record (a volume-wheel save, a hide in another tab, Twitch
    // diagnostics) must leave a manual speed, caption or compressor change alone.
    function profileFields(data) {
        return JSON.stringify([
            data.playbackProfiles,
            data.activePlaybackProfiles,
            data.channelPlaybackProfiles
        ]);
    }

    function loadData(value) {
        rawData = value && typeof value === 'object' ? value : {};
        settings = rawData.settings && typeof rawData.settings === 'object'
            ? rawData.settings : {};
        featureData = YTBFeatures.normalizeFeatureData(rawData);
        ensureWheelListener();
        // Switching the site back on applies the profile again.
        const fields = siteEnabled() + profileFields(featureData);
        if (fields === profileFieldsSignature) return;
        profileFieldsSignature = fields;
        currentMediaSignature = '';
        appliedTo = '';
        scheduleProfile(true);
    }

    function onStorageChanged(changes, area) {
        if (retired || area !== 'local' || !changes[STORAGE_KEY]) return;
        loadData(changes[STORAGE_KEY].newValue);
    }

    function onNavigation() {
        if (location.href !== lastUrl) lastUrl = location.href;
        currentMediaSignature = '';
        scheduleProfile(true);
    }

    function retire() {
        if (retired) return;
        retired = true;
        clearTimeout(applyTimer);
        clearTimeout(osdTimer);
        clearTimeout(rateTimer);
        document.removeEventListener(TAKEOVER_EVENT, onTakeover);
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('pointerup', onPointerUp, true);
        if (wheelTarget) wheelTarget.removeEventListener('wheel', onWheel, true);
        wheelTarget = null;
        document.removeEventListener('loadedmetadata', onMediaEvent, true);
        document.removeEventListener('emptied', onMediaEvent, true);
        document.removeEventListener('ratechange', onRateChange, true);
        document.removeEventListener('yt-navigate-finish', onNavigation);
        window.removeEventListener('popstate', onNavigation);
        api.storage.onChanged.removeListener(onStorageChanged);
        document.getElementById('ytb-input-osd')?.remove();
        document.querySelectorAll('.ytb-active-profile-chip').forEach(element => element.remove());
    }

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('loadedmetadata', onMediaEvent, true);
    document.addEventListener('emptied', onMediaEvent, true);
    if (SITE === 'youtube') document.addEventListener('ratechange', onRateChange, true);
    document.addEventListener('yt-navigate-finish', onNavigation);
    window.addEventListener('popstate', onNavigation);
    api.storage.onChanged.addListener(onStorageChanged);

    api.storage.local.get(STORAGE_KEY).then(result => loadData(result[STORAGE_KEY])).catch(() => {
        loadData({});
    });
})();
