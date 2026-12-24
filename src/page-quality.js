/* ==================================================================
 * Chromium-only MAIN-world helper for YouTube player-API features.
 *
 * Chromium content scripts are fully isolated from the page, so
 * content.js cannot reach YouTube's player API there (on Firefox it
 * can, via wrappedJSObject — this file is not in the Firefox
 * manifest). content.js posts a message per operation and this script
 * performs it against the page-world player:
 *   ytb-max-quality  { vid }   keep the highest available quality.
 *                              content.js asks on every pass; the
 *                              per-video state lives here (see the
 *                              handler below).
 *   ytb-set-rate     { rate, was }
 *                              set the playback rate through the
 *                              player API so its UI stays in sync
 *                              (content.js sets the element rate too). With
 *                              "was" only if the player still has that rate.
 *   ytb-get-video-data
 *              { token, vid }  read the active player's video ID and title;
 *                              answered with "ytb-video-data".
 *   ytb-lact                   refresh YouTube's idle timer global so
 *                              the "Continue watching?" prompt stays
 *                              away ("never pause me").
 *   ytb-profile-quality
 *              { quality }     apply a playback-profile quality preference
 *                              ("max" or a height like "1080"), falling back
 *                              to the nearest available level — the same
 *                              selection player-controls.js performs directly
 *                              on Firefox.
 *   ytb-original-audio
 *              { vid }         play the original sound instead of a dub. As
 *                              with ytb-max-quality, content.js asks on every
 *                              pass and the per-video state lives here.
 *
 * Some requests are DOM events on document instead of messages, because
 * their callers need the answer synchronously:
 *   ytb-live-query             answered with a ytb-live-data event whose
 *                              detail is a JSON string { videoId, isLive }
 *                              from the player's getVideoData(), dispatched
 *                              inside the query's dispatchEvent() call. No
 *                              answer when the player API is unavailable.
 *   ytb-volume-query           answered the same way with a ytb-volume-data
 *                              event, detail a JSON string { volume }: the
 *                              player's own 0-100 volume (its slider), which
 *                              loudness normalization keeps apart from the
 *                              element's.
 *   ytb-volume-set (detail "0".."100")
 *                              setVolume, unMute above 0, then answered like
 *                              a query.
 *   ytb-tile-query (on a video tile, bubbling)
 *                              answered with a ytb-tile-data event, detail a
 *                              JSON string: the parts of YouTube's own data
 *                              behind that tile which say whose video it is
 *                              and for whom. feature-core.js reads them.
 *   ytb-owner-query            answered with a ytb-owner-data event: whose
 *                              video the player is on.
 *
 * Runs in the page world: no extension APIs, no storage access.
 * ================================================================== */
(function () {
    'use strict';

    // YouTube stopped marking #movie_player with "ytp-live" in 2026, so the
    // speed suite and playback profiles ask the player whether it is live.
    document.addEventListener('ytb-live-query', () => {
        const player = document.getElementById('movie_player');
        let reply = '';
        try {
            const data = player && typeof player.getVideoData === 'function'
                ? player.getVideoData() : null;
            if (data && typeof data.isLive === 'boolean') {
                reply = JSON.stringify({ videoId: String(data.video_id || ''), isLive: data.isLive });
            }
        } catch (err) { /* no answer: the content scripts use the DOM signal */ }
        if (reply) document.dispatchEvent(new CustomEvent('ytb-live-data', { detail: reply }));
    });

    // A loud master plays below 1.0 with the slider at 100% (verified live
    // 2026-11 on NU75uz0b8EU: element 0.497), so the volume boost and the
    // volume shortcuts work from the player's number, not the element's.
    function answerVolume(player) {
        let reply = '';
        try {
            const volume = Number(player.getVolume());
            if (Number.isFinite(volume)) reply = JSON.stringify({ volume });
        } catch (err) { /* no answer: the content scripts use the DOM */ }
        if (reply) document.dispatchEvent(new CustomEvent('ytb-volume-data', { detail: reply }));
    }

    function volumePlayer() {
        const player = document.getElementById('movie_player');
        return player && typeof player.getVolume === 'function' &&
            typeof player.setVolume === 'function' ? player : null;
    }

    document.addEventListener('ytb-volume-query', () => {
        const player = volumePlayer();
        if (player) answerVolume(player);
    });

    document.addEventListener('ytb-volume-set', (e) => {
        const level = typeof e.detail === 'string' ? Number(e.detail) : NaN;
        const player = volumePlayer();
        if (!player || !(level >= 0 && level <= 100)) return;
        try {
            player.setVolume(Math.round(level));
            if (level > 0 && typeof player.isMuted === 'function' && player.isMuted() &&
                typeof player.unMute === 'function') player.unMute();
        } catch (err) { return; }
        answerVolume(player);
    });

    function answer(what, find) {
        let reply = '';
        try {
            const found = find();
            if (found) reply = JSON.stringify(found);
        } catch (err) { /* YouTube changed it: the content scripts read the page */ }
        if (reply) document.dispatchEvent(new CustomEvent('ytb-' + what + '-data', { detail: reply }));
    }

    // Where the data is: see tileFacts() in feature-core.js, which looks in the
    // same places on Firefox. Only what it reads crosses over: the whole of it
    // is some 30 KB a tile.
    document.addEventListener('ytb-tile-query', (e) => answer('tile', () => {
        for (const holder of [e.target, e.target.querySelector('yt-lockup-view-model')]) {
            const props = holder && holder.rawProps;
            const data = props && typeof props.data === 'function' ? props.data() : holder && holder.data;
            if (!data) continue;
            const tile = data.content || data;
            const lockup = tile.lockupViewModel || tile;
            if (lockup.metadata) return { metadata: lockup.metadata };
            const { longBylineText, shortBylineText, ownerText, badges } =
                tile.videoRenderer || tile.videoWithContextRenderer || tile.compactVideoRenderer || tile;
            if (longBylineText || shortBylineText || ownerText) return { longBylineText, shortBylineText, ownerText, badges };
        }
        return null;
    }));

    document.addEventListener('ytb-owner-query', () => answer('owner', () => {
        const player = document.getElementById('movie_player');
        const response = player && typeof player.getPlayerResponse === 'function' && player.getPlayerResponse();
        if (!response || !response.videoDetails) return null;
        const { videoId, channelId, author } = response.videoDetails;
        const page = response.microformat && response.microformat.playerMicroformatRenderer;
        return {
            videoDetails: { videoId, channelId, author },
            microformat: { playerMicroformatRenderer: { ownerProfileUrl: page && page.ownerProfileUrl } }
        };
    }));

    // YouTube starts many videos with a dub in the page's language and
    // remembers no other choice. The ID of a track's language ends in ".4" for
    // the original and in ".3" for a dub. During an ad the track reads "und"
    // until YouTube has loaded the video's own, and forgets a choice made before
    // that (verified live 2026-12-23). A track picked by hand once the video
    // plays stays. Same rules as content.js's direct (Firefox) path.
    let audioDoneFor = '';
    const trackLanguage = track => String(track.getLanguageInfo().getId());
    const isOriginalTrack = track => trackLanguage(track).endsWith('.4');

    function keepOriginalAudio(vid) {
        const player = document.getElementById('movie_player');
        if (!vid || typeof vid !== 'string' || vid === audioDoneFor ||
            !player || typeof player.getAvailableAudioTracks !== 'function') return;
        try {
            if (player.getVideoData().video_id !== vid) return;   // still on the previous video
            const current = player.getAudioTrack();
            const original = [...player.getAvailableAudioTracks()].find(isOriginalTrack);
            if (original && !isOriginalTrack(current)) {
                if (trackLanguage(current) === 'und') return;
                player.setAudioTrack(original);
            }
            if (player.getPlayerState() === 1 && !player.classList.contains('ad-showing')) audioDoneFor = vid;
        } catch (err) { /* no tracks to choose from, or YouTube changed its player */ }
    }

    // ytb-max-quality state for the video in the URL.
    const QUALITY_SETTLE_MS = 5000;
    let qualityTarget = { vid: null, firstSeenAt: 0, settled: false };

    window.addEventListener('message', (e) => {
        if (e.source !== window || !e.data || typeof e.data.type !== 'string') return;

        if (e.data.type === 'ytb-lact') {
            try {
                if (typeof window._lact === 'number') window._lact = Date.now();
            } catch (err) { /* ignore */ }
            return;
        }

        if (e.data.type === 'ytb-set-rate') {
            const rate = Number(e.data.rate);
            if (!(rate >= 0.25 && rate <= 2)) return;
            const player = document.getElementById('movie_player');
            const was = Number(e.data.was) || 0;
            try {
                if (!player || typeof player.setPlaybackRate !== 'function') return;
                if (was && player.getPlaybackRate() !== was) return;
                // A speed chosen by key is on the video alone, and stays there.
                const video = was && player.querySelector('video');
                const now = video ? video.playbackRate : was;
                player.setPlaybackRate(rate);
                if (now !== was) video.playbackRate = now;
            } catch (err) { /* content.js sets the element rate regardless */ }
            return;
        }

        if (e.data.type === 'ytb-get-video-data') {
            const token = e.data.token;
            const requestedVid = e.data.vid;
            if (typeof token !== 'string' || !token ||
                typeof requestedVid !== 'string' || !requestedVid) return;
            const player = document.getElementById('movie_player');
            let videoId = '', title = '';
            try {
                const data = player && typeof player.getVideoData === 'function'
                    ? player.getVideoData() : null;
                if (data) {
                    videoId = String(data.video_id || data.videoId || '');
                    title = String(data.title || '');
                }
            } catch (err) { /* reply empty so content.js can retry later */ }
            window.postMessage({
                type: 'ytb-video-data',
                token,
                requestedVid,
                videoId,
                title
            }, location.origin);
            return;
        }

        if (e.data.type === 'ytb-profile-quality') {
            const requested = String(e.data.quality || '');
            if (!requested || requested === 'current') return;
            const player = document.getElementById('movie_player');
            if (!player || typeof player.getAvailableQualityLevels !== 'function') return;
            let available;
            try { available = player.getAvailableQualityLevels(); } catch (err) { return; }
            if (!available || !available.length) return;
            const map = {
                '2160': 'hd2160', '1440': 'hd1440', '1080': 'hd1080',
                '720': 'hd720', '480': 'large', '360': 'medium'
            };
            const order = ['highres', 'hd4320', 'hd2880', 'hd2160', 'hd1440',
                'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
            let quality = requested === 'max' ? available[0] : map[requested];
            if (!available.includes(quality)) {
                const want = order.indexOf(quality);
                quality = available
                    .slice()
                    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
                    .find(level => order.indexOf(level) >= want) ||
                    available[available.length - 1];
            }
            try {
                if (typeof player.setPlaybackQualityRange === 'function') player.setPlaybackQualityRange(quality, quality);
                if (typeof player.setPlaybackQuality === 'function') player.setPlaybackQuality(quality);
            } catch (err) { /* player API changed; leave native setting alone */ }
            return;
        }

        if (e.data.type === 'ytb-original-audio') {
            keepOriginalAudio(e.data.vid);
            return;
        }

        if (e.data.type === 'ytb-max-quality') {
            // One early attempt is not enough (verified live 2026-11 on
            // Firefox): after an SPA navigation the player reports the new
            // video with its streams, then about 100 ms later resets its
            // preference to "auto" while it loads that video's formats. So
            // each request re-applies the best level until the video plays at
            // it (or QUALITY_SETTLE_MS have passed). After that a quality
            // picked by hand is kept; only a fall back to "auto" is corrected.
            // Same rules as content.js's direct (Firefox) path.
            const vid = e.data.vid;
            if (typeof vid !== 'string' || !vid) return;
            if (qualityTarget.vid !== vid) qualityTarget = { vid, firstSeenAt: 0, settled: false };
            const player = document.getElementById('movie_player');
            if (!player || typeof player.getAvailableQualityLevels !== 'function') return;
            if (player.classList.contains('ad-showing')) return;   // the ad's streams
            const canConfirm = typeof player.getPreferredQuality === 'function';
            let levels, playerVid, preferred, playing;
            try {
                levels = [...(player.getAvailableQualityLevels() || [])];
                const data = typeof player.getVideoData === 'function' ? player.getVideoData() : null;
                playerVid = data && data.video_id;
                preferred = canConfirm ? player.getPreferredQuality() : '';
                playing = typeof player.getPlayerState === 'function' && player.getPlayerState() === 1;
            } catch (err) { return; }
            const best = levels.find(level => level !== 'auto');   // ordered highest -> lowest
            if (!best || (playerVid && playerVid !== vid)) return;  // not this video's streams yet
            const now = Date.now();
            if (!qualityTarget.firstSeenAt) qualityTarget.firstSeenAt = now;
            if (preferred === best) {
                if (playing || now - qualityTarget.firstSeenAt >= QUALITY_SETTLE_MS) qualityTarget.settled = true;
                return;
            }
            if (qualityTarget.settled && preferred !== 'auto') return;   // picked by hand
            try {
                if (typeof player.setPlaybackQualityRange === 'function') player.setPlaybackQualityRange(best, best);
                if (typeof player.setPlaybackQuality === 'function') player.setPlaybackQuality(best);
            } catch (err) { /* ignore */ }
            // Without getPreferredQuality nothing can confirm it: one attempt.
            if (!canConfirm) qualityTarget.settled = true;
        }
    });
})();
