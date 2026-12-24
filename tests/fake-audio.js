/* eslint-env node */
'use strict';

/* A Web Audio stand-in with real connections, so that a test can ask what
 * the rest of the suite cannot see: at what level is a player heard?
 *
 *   level(video)  1 for native sound, 0 for silence, else the gain it gets
 *
 * Options:
 *   state       state of a new context ('running' by default)
 *   mayRun()    whether resume() is allowed to start it (autoplay rule)
 */
function fakeAudio(options = {}) {
    const contexts = [];
    const routed = [];          // every element handed to createMediaElementSource
    const sources = new Map();  // element -> source nodes
    let compressors = 0;

    class Node {
        constructor(context, kind, factor) {
            this.context = context;
            this.kind = kind;
            this.factor = factor;
            this.outputs = new Set();
        }
        connect(node) { this.outputs.add(node); return node; }
        disconnect() { this.outputs.clear(); }
    }

    class AudioContext {
        constructor() {
            this.state = options.state || 'running';
            this.listeners = [];
            this.resumes = 0;
            this.destination = new Node(this, 'speakers', () => 1);
            contexts.push(this);
        }
        addEventListener(type, fn) { if (type === 'statechange') this.listeners.push(fn); }
        removeEventListener(type, fn) { this.listeners = this.listeners.filter(x => x !== fn); }
        setState(state) {
            if (this.state === state) return;
            this.state = state;
            this.listeners.slice().forEach(fn => fn({ type: 'statechange' }));
        }
        resume() {
            this.resumes++;
            if (!options.mayRun || options.mayRun()) this.pendingStart = true;
            return Promise.resolve();
        }
        close() { this.setState('closed'); return Promise.resolve(); }
        createGain() {
            const node = new Node(this, 'gain', () => node.gain.value);
            node.gain = { value: 1 };
            return node;
        }
        createDynamicsCompressor() {
            compressors++;
            const node = new Node(this, 'compressor', () => 1);
            for (const name of ['threshold', 'knee', 'ratio', 'attack', 'release']) node[name] = { value: 0 };
            return node;
        }
        createMediaElementSource(element) {
            routed.push(element);
            // What a browser does that allows one source node per element.
            if (element.sourceTaken) {
                throw Object.assign(new Error('already connected'), { name: 'InvalidStateError' });
            }
            // A file of another site: silence, unless the player has `crossorigin` (live 2026-12-24).
            const file = /^https?:/.test(element.currentSrc || '') && element.crossOrigin == null;
            const node = new Node(this, 'source', () => 1);
            if (file) node.connect = other => other;
            sources.set(element, (sources.get(element) || []).concat(node));
            return node;
        }
    }

    // Sum over all paths to the speakers of the product of the gains.
    function reach(node, via) {
        if (node.kind === 'speakers') return 1;
        let sum = 0;
        for (const next of node.outputs) {
            if (via.length && next.kind === 'compressor') via.push('compressor');
            sum += next.factor() * reach(next, via);
        }
        return sum;
    }

    return {
        AudioContext,
        contexts,
        routed,
        level(element) {
            const nodes = sources.get(element);
            if (!nodes) return 1;
            return nodes.reduce((sum, node) =>
                sum + (node.context.state === 'running' ? reach(node, []) : 0), 0);
        },
        // Whether the element's sound passes a compressor on its way out.
        compressed(element) {
            const walk = node => [...node.outputs].some(next => next.kind === 'compressor' || walk(next));
            return (sources.get(element) || []).some(walk);
        },
        compressors: () => compressors,
        // The browser starting a context takes a moment: let it happen now.
        // A context that waits for a gesture runs only once somebody asked it to.
        settle() { contexts.filter(c => c.state !== 'closed' && c.pendingStart).forEach(c => c.setState('running')); }
    };
}

module.exports = { fakeAudio };
