// MAIN-world helper for Twitch internals isolated content scripts can't see (React fibers, Apollo cache, WebSocket).
// At document_start: anonymous chat patches WebSocket.prototype.send when localStorage "ytbtw-anon" is "1".
// Messages from twitch.js (all but the first answered on this window):
//   ytbtw-anon {on}                     the anonymous-chat setting
//   ytbtw-chat-insert {token, text}     insert through the chat input's Slate editor
//   ytbtw-chat-complete {token,del,text} delete `del` characters, then insert
//                                       (both answer ytbtw-chat-done {token, ok})
//   ytbtw-channel-id-req                -> ytbtw-channel-id {id}, from the chat input's fiber
//   ytbtw-stream-start-req {login}      -> ytbtw-stream-start {login, start}, from the Apollo cache
(function () {
    'use strict';

    /* ---- anonymous chat (must run before Twitch's own scripts) ---- */
    let anonChat = false, anonShim = false;
    function setAnonChat(on) {
        anonChat = on;
        if (!on || anonShim) return;
        try {
            const proto = WebSocket.prototype;
            const origSend = proto.send;
            const anonNick = 'justinfan' + (10000 + Math.floor(Math.random() * 80000));
            proto.send = function (data) {
                try {
                    if (anonChat && typeof data === 'string' && /irc-ws\.chat\.twitch\.tv/.test(this.url || '')) {
                        if (/^PASS /m.test(data)) data = data.replace(/^PASS .+$/m, 'PASS SCHMOOPIIE');
                        if (/^NICK /m.test(data)) data = data.replace(/^NICK .+$/m, 'NICK ' + anonNick);
                    }
                } catch (e) { /* fall through with original data */ }
                return origSend.call(this, data);
            };
            anonShim = true;
        } catch (e) { /* no such socket here; feature silently off */ }
    }
    try {
        setAnonChat(localStorage.getItem('ytbtw-anon') === '1');
    } catch (e) { /* localStorage unavailable: twitch.js has the last word */ }

    // A reached cap means Twitch's tree changed shape and the feature is off: say so once per search.
    const capsReached = new Set();
    function capReached(what) {
        if (capsReached.has(what)) return;
        capsReached.add(what);
        console.warn('[YT/Twitch Enhancer] ' + what + ': search limit reached, so this feature does nothing here.');
    }

    /* ---- Slate editor via the chat input's React fiber ---- */
    function chatEditor() {
        try {
            const input = document.querySelector('div[data-a-target="chat-input"]');
            if (!input) return null;
            const fiberKey = Object.keys(input).find(k => k.startsWith('__reactFiber$'));
            if (!fiberKey) return null;
            let node = input[fiberKey];
            for (let i = 0; i < 30 && node; i++) {
                const props = node.memoizedProps;
                if (props && props.editor && typeof props.editor.insertText === 'function') {
                    return props.editor;
                }
                node = node.return;
            }
            if (node) capReached('Chat editor');
        } catch (e) { /* ignore */ }
        return null;
    }

    function getChannelId() {
        try {
            const input = document.querySelector('div[data-a-target="chat-input"]');
            if (!input) return null;
            const fk = Object.keys(input).find(k => k.startsWith('__reactFiber$'));
            if (!fk) return null;
            let node = input[fk];
            for (let i = 0; i < 60 && node; i++) {
                const p = node.memoizedProps;
                if (p && (p.channelID || p.channelId)) return String(p.channelID || p.channelId);
                node = node.return;
            }
            if (node) capReached('Channel ID');
        } catch (e) { /* ignore */ }
        return null;
    }

    function streamStartFromApollo(login) {
        try {
            const rootEl = document.querySelector('#root');
            if (!rootEl) return 0;
            const fk = Object.keys(rootEl).find(k =>
                k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
            if (!fk) return 0;
            // Breadth-first over the fiber tree for the ApolloProvider client.
            let client = null;
            const queue = [rootEl[fk]];
            for (let i = 0; i < 2000 && queue.length && !client; i++) {
                const node = queue.shift();
                if (!node) continue;
                const p = node.memoizedProps;
                if (p && p.client && p.client.cache && typeof p.client.cache.extract === 'function') {
                    client = p.client;
                    break;
                }
                if (node.child) queue.push(node.child);
                if (node.sibling) queue.push(node.sibling);
            }
            if (!client) {
                if (queue.length) capReached('Stream start');
                return 0;
            }
            const entries = client.cache.extract();
            for (const key of Object.keys(entries)) {
                const val = entries[key];
                if (!val || val.__typename !== 'User' || (val.login || '').toLowerCase() !== login) continue;
                const ref = val.stream && val.stream.__ref;
                const stream = ref && entries[ref];
                const t = stream && stream.createdAt && Date.parse(stream.createdAt);
                if (t) return t;
            }
        } catch (e) { /* page internals moved; chip just stays hidden */ }
        return 0;
    }

    window.addEventListener('message', (e) => {
        if (e.source !== window || !e.data || typeof e.data.type !== 'string') return;
        const d = e.data;

        if (d.type === 'ytbtw-anon') {
            setAnonChat(d.on === true);
            return;
        }

        if (d.type === 'ytbtw-chat-insert' || d.type === 'ytbtw-chat-complete') {
            let ok = false;
            try {
                const editor = chatEditor();
                if (editor) {
                    if (d.type === 'ytbtw-chat-complete') {
                        if (typeof editor.deleteBackward !== 'function') throw new Error('no deleteBackward');
                        const del = Math.max(0, Math.min(200, Number(d.del) || 0));
                        for (let i = 0; i < del; i++) editor.deleteBackward('character');
                    }
                    editor.insertText(String(d.text || ''));
                    ok = true;
                }
            } catch (err) { ok = false; }
            window.postMessage({ type: 'ytbtw-chat-done', token: d.token, ok }, location.origin);
            return;
        }

        if (d.type === 'ytbtw-channel-id-req') {
            const id = getChannelId();
            if (id) window.postMessage({ type: 'ytbtw-channel-id', id }, location.origin);
            return;
        }

        if (d.type === 'ytbtw-stream-start-req' && typeof d.login === 'string') {
            const login = d.login.toLowerCase();
            const start = streamStartFromApollo(login);
            if (start) window.postMessage({ type: 'ytbtw-stream-start', login, start }, location.origin);
        }
    });
})();
