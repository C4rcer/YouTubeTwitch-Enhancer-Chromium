// Web Audio graph for boost and compressor, shared by the YouTube and Twitch scripts:
//   player(s) -> input -> [compressor] -> gain -> speakers
// Built only when wanted, so a player keeps its native sound by default. Four rules:
// 1. One graph per player: Firefox allows a second createMediaElementSource and the sound doubles, and keeps an
//    updated-away copy's graph playing. blockedBy() says who has a player.
// 2. Audio graph needs a gesture: never route through a context that isn't running (the player goes silent), so a
//    saved boost starts by itself once the page may make sound.
// 3. Not before the first frame: Firefox rejects setMediaKeys() on a routed element, so a rented film would not play.
// 4. Never another site's file: without `crossorigin`, Web Audio gives silence (Twitch clips; not streams).
(function (root, factory) {
    'use strict';

    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.YTBPlayerAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const HOLD_RECHECK_MS = 500;
    const HAVE_METADATA = 1;
    const HAVE_CURRENT_DATA = 2;

    // env: owner (marker left on a routed player), window, video() (the player meant, or null), gain() (1 to 5),
    // compressor(), hold(video) (optional, true while the start must wait, as in an ad), changed() (optional).
    function create(env) {
        const win = env.window;
        const doc = win.document;
        const refused = new WeakSet();
        const failed = new WeakSet();
        const sources = new WeakMap();      // player -> its source node, kept as long as the player
        let ctx = null, input = null, comp = null, out = null;
        let compWired = null;
        let routedAny = false;
        let holdTimer = null;
        let retired = false;

        // Who has this player's sound: 'stale' (an earlier copy, by marker), 'forte' (the Forte booster, by marker),
        // 'other' (an unmarked AudioContext: Firefox's mozAudioCaptured; a refusing browser lands in `refused`),
        // 'foreign' (nobody, but another site's file), '' (nobody, or this copy).
        function blockedBy(v) {
            if (!v || routed(v)) return '';
            if (v.dataset.ytbBoostWired) return 'stale';
            if (v.dataset.forteWired !== undefined) return 'forte';
            if (v.mozAudioCaptured === true || refused.has(v)) return 'other';
            return foreign(v) ? 'foreign' : '';
        }

        function foreign(v) {
            const src = v.currentSrc || '';
            return /^https?:/i.test(src) && v.crossOrigin == null &&
                new URL(src).origin !== win.location.origin;
        }

        const routed = v => sources.has(v) || v.dataset.ytbBoostWired === env.owner;
        const boost = () => Math.min(5, Math.max(1, Number(env.gain()) || 1));
        const wanted = () => boost() > 1 || !!env.compressor();

        // May the page make sound without a click? Firefox answers per type; elsewhere a used page or an audible
        // player passes.
        function allowed(kind, v) {
            const nav = win.navigator || {};
            try {
                if (typeof nav.getAutoplayPolicy === 'function') {
                    return nav.getAutoplayPolicy(kind) === 'allowed';
                }
            } catch (e) { /* decided below */ }
            if (nav.userActivation && nav.userActivation.hasBeenActive) return true;
            return !v.paused && !v.muted && v.volume > 0;
        }

        function wireCompressor() {
            const on = !!env.compressor();
            if (!ctx || on === compWired) return;
            compWired = on;
            try { input.disconnect(); } catch (e) { /* nothing connected yet */ }
            if (comp) { try { comp.disconnect(); } catch (e) { /* the same */ } }
            if (!on) {
                input.connect(out);
                return;
            }
            if (!comp) {
                comp = ctx.createDynamicsCompressor();
                comp.threshold.value = -50;
                comp.knee.value = 40;
                comp.ratio.value = 12;
                comp.attack.value = 0;
                comp.release.value = 0.25;
            }
            input.connect(comp);
            comp.connect(out);
        }

        function open() {
            if (ctx) return true;
            const AC = win.AudioContext || win.webkitAudioContext;
            if (!AC) return false;
            const made = new AC();
            input = made.createGain();
            out = made.createGain();
            out.connect(made.destination);
            ctx = made;
            ctx.addEventListener('statechange', start);
            apply();
            return true;
        }

        function resume(v) {
            if (!ctx || ctx.state === 'running' || !v || !allowed('audiocontext', v)) return;
            const resumed = ctx.resume();
            if (resumed && resumed.catch) resumed.catch(() => {});
        }

        // Gain and compressor follow the settings. Builds nothing.
        function apply() {
            if (!ctx) return;
            out.gain.value = boost();
            wireCompressor();
        }

        function route(v) {
            try {
                if (!open()) return false;
                // Every player feeds the same chain: a site swapping its <video> needs no second graph.
                const source = ctx.createMediaElementSource(v);
                source.connect(input);
                sources.set(v, source);
                v.dataset.ytbBoostWired = env.owner;
                routedAny = true;
            } catch (e) {
                // InvalidStateError: the browser refuses a second source node for an element that already has one.
                if (e && e.name === 'InvalidStateError') refused.add(v);
                else failed.add(v);
                console.warn('[YT/Twitch Enhancer] volume boost unavailable:', e);
                return false;
            }
            apply();
            return true;
        }

        // Starts a saved boost or compressor once that is possible; called on every event that can make it so.
        function start() {
            if (retired) return;
            apply();
            // Routed is for good: the player needs a running context even after the boost went back to 100%.
            if (routedAny) resume(env.video());
            if (!wanted()) return;
            const v = env.video();
            if (!v || routed(v) || blockedBy(v) || failed.has(v)) return;
            if (v.readyState < HAVE_METADATA) return;
            // An open context is an open audio stream: not for a player nobody started and that won't start itself.
            if (v.paused && (doc.hidden || !allowed('mediaelement', v))) return;
            if (env.hold && env.hold(v)) {
                if (!holdTimer) {
                    holdTimer = win.setTimeout(() => { holdTimer = null; start(); }, HOLD_RECHECK_MS);
                }
                return;
            }
            if (!ctx) {
                if (!allowed('audiocontext', v)) return;
                try {
                    if (!open()) return;
                } catch (e) {
                    return;     // no audio device, or too many contexts: stay native
                }
            }
            // The context's own statechange, or the next media event, comes back here.
            if (ctx.state !== 'running') { resume(v); return; }
            if (v.readyState < HAVE_CURRENT_DATA) return;
            route(v);
            if (env.changed) env.changed();
        }

        // For a control just moved: route now, the context is about to run. False when the sound can't be had.
        function take() {
            const v = env.video();
            if (retired || !v || blockedBy(v)) return false;
            if (routed(v)) { resume(v); return true; }
            if (!(win.AudioContext || win.webkitAudioContext)) return false;
            if (v.readyState < HAVE_CURRENT_DATA || !allowed('audiocontext', v)) return true;
            if (!route(v)) return false;
            resume(v);
            return true;
        }

        const MEDIA_EVENTS = ['loadedmetadata', 'loadeddata', 'playing', 'volumechange'];
        const PAGE_EVENTS = ['visibilitychange', 'pointerdown', 'pointerup', 'keydown'];
        const EVENTS = MEDIA_EVENTS.concat(PAGE_EVENTS);
        EVENTS.forEach(type => doc.addEventListener(type, start, true));

        // A routed player keeps playing through the graph; the next copy finds the marker and leaves it alone.
        function retire() {
            if (retired) return;
            retired = true;
            win.clearTimeout(holdTimer);
            EVENTS.forEach(type => doc.removeEventListener(type, start, true));
            if (!ctx) return;
            ctx.removeEventListener('statechange', start);
            if (!routedAny) {
                const closed = ctx.close();
                if (closed && closed.catch) closed.catch(() => {});
            }
        }

        return { blockedBy, start, take, apply, retire };
    }

    return { create };
});
