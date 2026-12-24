/* ==================================================================
 * The Web Audio graph behind the volume boost and the compressor,
 * shared by the YouTube and the Twitch content script.
 *
 *   player(s) -> input -> [compressor] -> gain -> speakers
 *
 * Nothing is built until a boost or the compressor is wanted, so by
 * default a player keeps its untouched native sound. Four rules, each
 * measured in Firefox 147 (2026-11-27 to 2026-12-24):
 *
 * 1. One graph per player. Firefox does not refuse a second
 *    createMediaElementSource on an element: both graphs get the full
 *    signal and the sound doubles. It also keeps the graph of an
 *    updated-away copy of this add-on playing, at the gain that copy
 *    last set and out of this copy's reach. blockedBy() says who has a
 *    player.
 * 2. Never through a context that is not running: the player would be
 *    silent. A saved boost or compressor therefore starts by itself as
 *    soon as the page may make sound, and until then the player is left
 *    as it is. It used to wait for the first click in the page, so an
 *    autoplaying video jumped in volume at that click.
 * 3. Not before the first frame is there. Firefox rejects setMediaKeys()
 *    on an element that is already routed, so a rented film would not
 *    play; routed after its keys are set, it plays and is boosted.
 * 4. Never a file of another site. Without `crossorigin` on the player,
 *    Web Audio hands out silence for it, and the player's own sound is
 *    gone. Twitch's clips are such files; streams and videos are not.
 * ================================================================== */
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

    /* env:
     *   owner         this copy's id, left on a routed player as its marker
     *   window        for AudioContext, navigator, document and timers
     *   video()       the player whose sound is meant, or null
     *   gain()        the boost that applies right now, 1 to 5
     *   compressor()  whether the compressor is on right now
     *   hold(video)   optional: true while the start must wait (an ad)
     *   changed()     optional: the player was just routed, or refused
     */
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

        // Who already has this player's sound:
        //   'stale'  an earlier copy of this add-on (its marker);
        //   'forte'  the Forte volume booster (its marker);
        //   'other'  an AudioContext without a marker: another add-on, the
        //            site, or this add-on on Twitch before 4.8.16. Firefox
        //            says so in mozAudioCaptured; a browser that refuses
        //            the second route instead lands in `refused`.
        //   'foreign' nobody, but it plays a file of another site.
        //   ''       nobody, or this copy.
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

        // May this page make sound without another click? Firefox answers,
        // for 'audiocontext' and 'mediaelement' separately. Elsewhere the
        // page having been used, or a player that is already heard, passes
        // the one autoplay rule there is.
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
                // Every player feeds the same chain. A site that swaps its
                // <video> needs no second graph, and the old one stays heard.
                const source = ctx.createMediaElementSource(v);
                source.connect(input);
                sources.set(v, source);
                v.dataset.ytbBoostWired = env.owner;
                routedAny = true;
            } catch (e) {
                // InvalidStateError: the browser refuses a second source
                // node for an element that already has one.
                if (e && e.name === 'InvalidStateError') refused.add(v);
                else failed.add(v);
                console.warn('[YT/Twitch Enhancer] volume boost unavailable:', e);
                return false;
            }
            apply();
            return true;
        }

        // Starts a saved boost or compressor by itself, once that is safe.
        // Called on every event that can make it so; does nothing otherwise.
        function start() {
            if (retired) return;
            apply();
            // Routed is for good: the player needs a running context even
            // after the boost went back to 100%.
            if (routedAny) resume(env.video());
            if (!wanted()) return;
            const v = env.video();
            if (!v || routed(v) || blockedBy(v) || failed.has(v)) return;
            if (v.readyState < HAVE_METADATA) return;
            // An open context is an open audio stream: not for a player that
            // nobody has started and that will not start by itself either.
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

        // For a control the user just moved: route at once, the context is
        // about to run. False when this player's sound cannot be had; true
        // when it is routed, or start() will do it as soon as that is safe.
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

        // A routed player keeps playing through the graph, as it must; the
        // next copy of this add-on finds the marker and leaves it alone.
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
