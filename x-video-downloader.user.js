// ==UserScript==
// @name         zz. X Video Downloader
// @namespace    http://tampermonkey.net/
// @version      1.7
// @description  Adds a download button on X videos and images and saves the highest-quality file (page hook + API fallback; images as orig).
// @author       Community
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      video.twimg.com
// @connect      pbs.twimg.com
// @connect      cdn.syndication.twimg.com
// @connect      api.x.com
// @connect      api.twitter.com
// @connect      api.fxtwitter.com
// @connect      x.com
// @connect      twitter.com
// @connect      *
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/x-video-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/x-video-downloader.user.js
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '1.7';
    const byMedia = new Map(); // mediaId -> mp4 url
    const byTweet = new Map(); // tweetId -> mp4 url
    const BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
    const GQL_IDS = [
        'U8lc5aomF5krJzZ9vJ9wxg',
        'GZsN2Pc4knAoit6pXa4HSA',
        'tCVRZ3WCvoj0BVO7BKnL-Q',
        'WvlrBJ2bz8AuwoszWyie8A'
    ];

    function bestMp4(vi) {
        const variants = Array.isArray(vi) ? vi : (vi && vi.variants);
        if (!variants || !variants.length) return null;
        const best = variants
            .filter(v => v && (v.content_type === 'video/mp4' || (v.url && /\.mp4(\?|$)/.test(v.url))) && !/\.m3u8(\?|$)/.test(v.url || ''))
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        return best ? best.url : null;
    }

    function collect(obj, tweetId, out, seen) {
        if (!obj || typeof obj !== 'object') return;
        if (!seen) seen = new Set();
        if (seen.has(obj)) return;
        seen.add(obj);
        if (Array.isArray(obj)) { obj.forEach(o => collect(o, tweetId, out, seen)); return; }

        const tid = (obj.legacy && obj.rest_id) ? obj.rest_id
            : (obj.extended_entities && obj.id_str) ? obj.id_str
            : (obj.id_str && (obj.full_text !== undefined || obj.legacy || obj.video)) ? obj.id_str
            : (obj.tweetID || obj.tweet_id || tweetId);

        if (obj.video_info) {
            const url = bestMp4(obj.video_info);
            if (url) remember(obj, tid, url, out);
        } else if (obj.variants && (obj.type === 'video' || obj.type === 'animated_gif' || obj.video_info === undefined)) {
            const url = bestMp4(obj);
            if (url) remember(obj, tid, url, out);
        } else if (obj.video && obj.video.variants) {
            const url = bestMp4(obj.video);
            if (url) remember(obj, tid, url, out);
        } else if (Array.isArray(obj.formats)) {
            const url = bestMp4(obj.formats);
            if (url) remember(obj, tid, url, out);
        }

        // Nested quoted / retweeted tweets (walk everything)
        for (const k in obj) {
            if (k === 'quoted_status_permalink' || k === 'user') continue;
            collect(obj[k], tid, out, seen);
        }
    }

    function remember(obj, tid, url, out) {
        const ids = [];
        if (obj.id_str) ids.push(obj.id_str);
        if (obj.id && /^\d{10,}$/.test(String(obj.id))) ids.push(String(obj.id));
        if (obj.media_id) ids.push(String(obj.media_id));
        if (obj.media_key) ids.push(String(obj.media_key).split('_').pop());
        const m = String(obj.media_url_https || obj.media_url || obj.thumbnail_url || obj.poster || '').match(/(\d{15,})/);
        if (m) ids.push(m[1]);
        out.push({ ids, tid, url });
    }

    function ingestItems(items, source) {
        let added = 0;
        for (const it of items) {
            for (const id of it.ids || []) {
                if (id && !byMedia.has(id)) { byMedia.set(id, it.url); added++; }
                else if (id) byMedia.set(id, it.url);
            }
            if (it.tid) byTweet.set(it.tid, it.url);
        }
        console.log('[XVid] Ingested', items.length, 'item(s) from', source, '- known media:', byMedia.size, [...byMedia.keys()]);
        return added;
    }

    function pickFromItems(items, mediaId, tweetId) {
        if (!items || !items.length) return null;
        if (mediaId) {
            const hit = items.find(it => (it.ids || []).includes(mediaId));
            if (hit) return { url: hit.url, tweetId: hit.tid || tweetId, mediaId };
        }
        if (tweetId) {
            const hit = items.find(it => it.tid === tweetId);
            if (hit) return { url: hit.url, tweetId, mediaId: (hit.ids || [])[0] || mediaId };
        }
        if (mediaId) return null; // never guess another video when we know which media we want
        if (items.length > 1 && tweetId) return null;
        const first = items[0];
        return { url: first.url, tweetId: first.tid || tweetId, mediaId: (first.ids || [])[0] || mediaId };
    }

    // ---- 1. Hook that runs inside the X page itself ----
    const pageHook = function () {
        if (window.__xvidHooked) return;
        window.__xvidHooked = true;
        console.log('[XVid] Page hook installed');

        function bestMp4(vi) {
            const variants = Array.isArray(vi) ? vi : (vi && vi.variants);
            if (!variants || !variants.length) return null;
            const best = variants
                .filter(v => v && (v.content_type === 'video/mp4' || (v.url && /\.mp4(\?|$)/.test(v.url))) && !/\.m3u8(\?|$)/.test(v.url || ''))
                .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
            return best ? best.url : null;
        }
        function remember(obj, tid, url, out) {
            const ids = [];
            if (obj.id_str) ids.push(obj.id_str);
            if (obj.id && /^\d{10,}$/.test(String(obj.id))) ids.push(String(obj.id));
            if (obj.media_id) ids.push(String(obj.media_id));
            if (obj.media_key) ids.push(String(obj.media_key).split('_').pop());
            const m = String(obj.media_url_https || obj.media_url || obj.thumbnail_url || obj.poster || '').match(/(\d{15,})/);
            if (m) ids.push(m[1]);
            out.push({ ids, tid, url });
        }
        function collect(obj, tweetId, out, seen) {
            if (!obj || typeof obj !== 'object') return;
            if (!seen) seen = new Set();
            if (seen.has(obj)) return;
            seen.add(obj);
            if (Array.isArray(obj)) { obj.forEach(o => collect(o, tweetId, out, seen)); return; }
            const tid = (obj.legacy && obj.rest_id) ? obj.rest_id
                : (obj.extended_entities && obj.id_str) ? obj.id_str
                : (obj.id_str && (obj.full_text !== undefined || obj.legacy || obj.video)) ? obj.id_str
                : (obj.tweetID || obj.tweet_id || tweetId);
            if (obj.video_info) {
                const url = bestMp4(obj.video_info);
                if (url) remember(obj, tid, url, out);
            } else if (obj.variants) {
                const url = bestMp4(obj);
                if (url) remember(obj, tid, url, out);
            } else if (obj.video && obj.video.variants) {
                const url = bestMp4(obj.video);
                if (url) remember(obj, tid, url, out);
            }
            for (const k in obj) {
                if (k === 'user') continue;
                collect(obj[k], tid, out, seen);
            }
        }
        function handle(text, source) {
            if (!text || (text[0] !== '{' && text[0] !== '[')) return;
            if (text.indexOf('video_info') === -1 && text.indexOf('video/mp4') === -1) return;
            try {
                const out = [];
                collect(JSON.parse(text), null, out);
                if (out.length) window.postMessage({ __xvid: true, items: out, source: source || 'hook' }, '*');
            } catch (e) {}
        }

        function wrapFetch() {
            const orig = window.fetch;
            if (!orig || orig.__xvid) return;
            const hooked = function () {
                const p = orig.apply(this, arguments);
                try {
                    const req = arguments[0];
                    const url = String((req && req.url) || req || '');
                    p.then(r => {
                        const ct = (r.headers && r.headers.get('content-type')) || '';
                        if (ct.includes('json') || /graphql|tweet-result|TweetResult/i.test(url)) {
                            r.clone().text().then(t => handle(t, 'fetch')).catch(() => {});
                        }
                    }).catch(() => {});
                } catch (e) {}
                return p;
            };
            hooked.__xvid = true;
            try {
                let current = hooked;
                Object.defineProperty(window, 'fetch', {
                    configurable: true,
                    enumerable: true,
                    get() { return current; },
                    set(v) {
                        if (v && v.__xvid) { current = v; return; }
                        // X replaced fetch — wrap the new implementation too
                        const inner = v;
                        const rehook = function () {
                            const p = inner.apply(this, arguments);
                            try {
                                const req = arguments[0];
                                const url = String((req && req.url) || req || '');
                                p.then(r => {
                                    const ct = (r.headers && r.headers.get('content-type')) || '';
                                    if (ct.includes('json') || /graphql|tweet-result|TweetResult/i.test(url)) {
                                        r.clone().text().then(t => handle(t, 'fetch')).catch(() => {});
                                    }
                                }).catch(() => {});
                            } catch (e) {}
                            return p;
                        };
                        rehook.__xvid = true;
                        current = rehook;
                        console.log('[XVid] Re-wrapped window.fetch after page overwrite');
                    }
                });
            } catch (e) {
                window.fetch = hooked;
            }
        }

        function wrapXHR() {
            const proto = XMLHttpRequest.prototype;
            if (proto.open.__xvid) return;
            const origOpen = proto.open;
            proto.open = function () {
                const url = String(arguments[1] || '');
                this.addEventListener('load', function () {
                    try {
                        if (this.responseType === '' || this.responseType === 'text') handle(this.responseText, 'xhr');
                        else if (this.responseType === 'json') handle(JSON.stringify(this.response), 'xhr');
                    } catch (e) {}
                });
                return origOpen.apply(this, arguments);
            };
            proto.open.__xvid = true;
        }

        wrapFetch();
        wrapXHR();
        setInterval(() => { wrapFetch(); wrapXHR(); }, 1500);

        function scanInline() {
            document.querySelectorAll('script:not([src])').forEach(s => {
                const t = s.textContent || '';
                if (t.indexOf('video_info') === -1) return;
                const i = t.indexOf('{');
                const j = t.lastIndexOf('}');
                if (i >= 0 && j > i) handle(t.slice(i, j + 1), 'inline');
            });
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanInline);
        else scanInline();
    };

    // ---- 2. Inject hook into the page as early as possible ----
    function injectHook() {
        try {
            const s = document.createElement('script');
            s.textContent = '(' + pageHook + ')();';
            const root = document.documentElement || document.head || document.body;
            if (!root) return false;
            root.appendChild(s);
            s.remove();
            console.log('[XVid] Injected page hook via script tag');
            return true;
        } catch (e) {
            console.log('[XVid] Script-tag injection failed (CSP?)', e);
            return false;
        }
    }

    if (!injectHook()) {
        document.addEventListener('DOMContentLoaded', injectHook);
    }
    try {
        if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
            const hooker = '(' + pageHook + ')();';
            try {
                unsafeWindow.eval(hooker);
                console.log('[XVid] Hooked via unsafeWindow.eval');
            } catch (e1) {
                // Fall back to applying against the page window's constructors
                const F = unsafeWindow.Function;
                if (F) {
                    F(hooker)();
                    console.log('[XVid] Hooked via unsafeWindow.Function');
                }
            }
        }
    } catch (e) {
        console.log('[XVid] unsafeWindow hook failed', e);
    }

    // ---- 3. Receive items from the page hook ----
    window.addEventListener('message', e => {
        const d = e.data;
        if (!d || !d.__xvid || !d.items) return;
        ingestItems(d.items, d.source || 'page-hook');
    });

    // ---- Find the right MP4 for a <video> ----
    const MEDIA_RE = /(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb|amplify_video|ext_tw_video)\/(\d+)/;

    function mediaIdOf(video) {
        if (!video) return null;
        const parts = [
            video.getAttribute('poster') || '',
            video.getAttribute('src') || '',
            video.currentSrc || ''
        ];
        video.querySelectorAll('source').forEach(s => parts.push(s.getAttribute('src') || ''));
        let m = parts.join(' ').match(MEDIA_RE);
        if (m) return m[1];
        // Poster <img> inside this video's own player only (never a wider scope)
        const player = video.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"]') || video.parentElement;
        if (player) {
            const imgs = player.querySelectorAll('img[src*="_thumb"]');
            for (const im of imgs) {
                m = (im.getAttribute('src') || '').match(MEDIA_RE);
                if (m) return m[1];
            }
        }
        return null;
    }

    // Status links that belong to THIS element's own tweet (never another article,
    // never a quoted tweet unless el itself sits inside the quote).
    function statusRefs(el) {
        const re = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;
        const article = el.closest ? (el.closest('article') || el.closest('[data-testid="tweet"]')) : null;
        const refs = [];
        const add = (a) => {
            const m = (a.getAttribute('href') || '').match(re);
            if (m && !refs.some(r => r.id === m[2])) refs.push({ user: m[1], id: m[2], hasTime: !!a.querySelector('time') });
        };
        if (article) {
            const q = el.closest('[role="link"]');
            const inQuote = !!(q && q !== article && article.contains(q));
            const belongs = (a) => {
                const rl = a.closest('[role="link"]');
                const nested = !!(rl && rl !== article && article.contains(rl));
                return inQuote ? (nested && q.contains(a)) : !nested;
            };
            let node = el;
            while (node && !refs.length) {
                const links = node.querySelectorAll ? [...node.querySelectorAll('a[href*="/status/"]')] : [];
                if (node.matches && node.matches('a[href*="/status/"]')) links.push(node);
                links.filter(belongs).sort((x, y) => (y.querySelector('time') ? 1 : 0) - (x.querySelector('time') ? 1 : 0)).forEach(add);
                if (node === article) break;
                node = node.parentElement;
            }
            if (inQuote && !refs.length) {
                // Quote has no link of its own: use the outer tweet id only for API lookup (flagged)
                const outer = [...article.querySelectorAll('a[href*="/status/"]')].filter(a => !a.closest('[role="link"]'));
                outer.forEach(add);
                refs.forEach(r => { r.quoted = true; });
            }
        }
        if (!refs.length) {
            // Not inside any article (photo viewer / video page): the page URL is authoritative
            const m = location.pathname.match(re);
            if (m) refs.push({ user: m[1], id: m[2], hasTime: true });
        }
        return refs;
    }

    function tweetIdNear(el) {
        return statusRefs(el).map(r => r.id);
    }

    function urlFor(video) {
        const mid = mediaIdOf(video);
        const tids = tweetIdNear(video);
        if (mid && byMedia.has(mid)) return { url: byMedia.get(mid), tweetId: tids[0] || mid, mediaId: mid };
        const refs = statusRefs(video);
        for (const r of refs) {
            if (r.quoted) continue;
            if (byTweet.has(r.id)) return { url: byTweet.get(r.id), tweetId: r.id, mediaId: mid };
        }
        const src = video.currentSrc || video.src || '';
        if (src.startsWith('https://video.twimg.com') && src.includes('.mp4')) {
            return { url: src, tweetId: tids[0] || mid || String(Date.now()), mediaId: mid };
        }
        return null;
    }

    function cookie(name) {
        const m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[$()*+./?[\\\]^{|}]/g, '\\$&') + '=([^;]*)'));
        return m ? decodeURIComponent(m[1]) : null;
    }

    function gmRequest(opts) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: opts.method || 'GET',
                url: opts.url,
                headers: opts.headers || {},
                responseType: opts.responseType || 'text',
                timeout: opts.timeout || 20000,
                onload: resolve,
                onerror: err => reject(err || new Error('GM request failed')),
                ontimeout: () => reject(new Error('GM request timed out'))
            });
        });
    }

    function syndicationToken(id) {
        return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    }

    function isTombstone(obj) {
        if (!obj || typeof obj !== 'object') return false;
        if (obj.__typename && /Tombstone/i.test(obj.__typename)) return true;
        const r = obj.data && obj.data.tweetResult && obj.data.tweetResult.result;
        if (r && r.__typename && /Tombstone/i.test(r.__typename)) return true;
        return false;
    }

    async function lookupSyndication(tweetId) {
        const token = syndicationToken(tweetId);
        const url = 'https://cdn.syndication.twimg.com/tweet-result?id=' + encodeURIComponent(tweetId) +
            '&lang=en&token=' + encodeURIComponent(token);
        console.log('[XVid] Fallback syndication', url);
        const res = await gmRequest({ url, headers: { Accept: 'application/json' } });
        console.log('[XVid] Syndication status', res.status, 'bytes', (res.responseText || '').length);
        if (res.status !== 200 || !res.responseText) return null;
        let data;
        try { data = JSON.parse(res.responseText); } catch (e) { return null; }
        if (isTombstone(data) || !data || !Object.keys(data).length) {
            console.log('[XVid] Syndication returned tombstone or empty');
            return null;
        }
        const items = [];
        collect(data, tweetId, items);
        ingestItems(items, 'syndication');
        return items;
    }

    async function guestToken() {
        const res = await gmRequest({
            method: 'POST',
            url: 'https://api.x.com/1.1/guest/activate.json',
            headers: { Authorization: 'Bearer ' + BEARER, Accept: 'application/json' }
        });
        if (res.status !== 200) {
            console.log('[XVid] Guest activate failed', res.status);
            return null;
        }
        try {
            const tok = JSON.parse(res.responseText).guest_token;
            console.log('[XVid] Got guest token');
            return tok;
        } catch (e) {
            return null;
        }
    }

    async function lookupGraphql(tweetId, headers, label) {
        const variables = JSON.stringify({
            tweetId,
            withCommunity: false,
            includePromotedContent: false,
            withVoice: false
        });
        let features = '{}';
        for (const qid of GQL_IDS) {
            const url = 'https://api.x.com/graphql/' + qid + '/TweetResultByRestId?variables=' +
                encodeURIComponent(variables) + '&features=' + encodeURIComponent(features);
            console.log('[XVid] Fallback GraphQL', label, qid);
            let res = await gmRequest({ url, headers: Object.assign({ Accept: 'application/json' }, headers) });
            console.log('[XVid] GraphQL', label, qid, 'status', res.status, 'bytes', (res.responseText || '').length);

            if (res.status === 400 && res.responseText && /features cannot be null/i.test(res.responseText)) {
                const missing = [];
                const re = /'([^']+)'/g;
                let m;
                while ((m = re.exec(res.responseText))) missing.push(m[1]);
                const feat = {};
                missing.forEach(k => { feat[k] = true; });
                features = JSON.stringify(feat);
                console.log('[XVid] Retrying GraphQL with features', missing);
                const url2 = 'https://api.x.com/graphql/' + qid + '/TweetResultByRestId?variables=' +
                    encodeURIComponent(variables) + '&features=' + encodeURIComponent(features);
                res = await gmRequest({ url: url2, headers: Object.assign({ Accept: 'application/json' }, headers) });
                console.log('[XVid] GraphQL retry status', res.status, 'bytes', (res.responseText || '').length);
            }

            if (res.status === 404) continue;
            if (res.status !== 200 || !res.responseText) continue;
            let data;
            try { data = JSON.parse(res.responseText); } catch (e) { continue; }
            if (isTombstone(data)) {
                console.log('[XVid] GraphQL', label, 'returned tombstone (likely sensitive/blurred media)');
                return null;
            }
            const items = [];
            collect(data, tweetId, items);
            if (items.length) {
                ingestItems(items, 'graphql-' + label);
                return items;
            }
        }
        return null;
    }

    async function lookupFxtwitter(tweetId) {
        const url = 'https://api.fxtwitter.com/status/' + encodeURIComponent(tweetId);
        console.log('[XVid] Fallback fxtwitter', url);
        const res = await gmRequest({ url, headers: { Accept: 'application/json' } });
        console.log('[XVid] fxtwitter status', res.status, 'bytes', (res.responseText || '').length);
        if (res.status !== 200 || !res.responseText) return null;
        let data;
        try { data = JSON.parse(res.responseText); } catch (e) { return null; }
        const items = [];
        collect(data, tweetId, items);
        ingestItems(items, 'fxtwitter');
        return items.length ? items : null;
    }

    async function resolveUrl(video) {
        const mediaId = mediaIdOf(video);
        const tweetIds = tweetIdNear(video);
        console.log('[XVid] No cached URL. mediaId:', mediaId, 'tweetId(s):', tweetIds, 'known media:', [...byMedia.keys()]);
        if (!tweetIds.length && !mediaId) return null;

        const tryIds = tweetIds.length ? tweetIds : [];
        async function runOnIds(fn, label) {
            for (const tid of tryIds) {
                try {
                    const items = await fn(tid);
                    const picked = pickFromItems(items, mediaId, tid);
                    if (picked) {
                        console.log('[XVid] Resolved via', label, 'tweet', tid, picked.url);
                        return picked;
                    }
                } catch (e) {
                    console.log('[XVid]', label, 'failed for', tid, e);
                }
            }
            return null;
        }

        let found = await runOnIds(lookupSyndication, 'syndication');
        if (found) return found;

        const ct0 = cookie('ct0');
        if (ct0) {
            const authHeaders = {
                Authorization: 'Bearer ' + BEARER,
                'x-csrf-token': ct0,
                'x-twitter-auth-type': 'OAuth2Session',
                'x-twitter-active-user': 'yes',
                'x-twitter-client-language': 'en'
            };
            found = await runOnIds(tid => lookupGraphql(tid, authHeaders, 'session'), 'graphql-session');
            if (found) return found;
        } else {
            console.log('[XVid] No ct0 cookie, skipping logged-in GraphQL');
        }

        try {
            const gt = await guestToken();
            if (gt) {
                const guestHeaders = {
                    Authorization: 'Bearer ' + BEARER,
                    'x-guest-token': gt,
                    'x-twitter-active-user': 'yes',
                    'x-twitter-client-language': 'en'
                };
                found = await runOnIds(tid => lookupGraphql(tid, guestHeaders, 'guest'), 'graphql-guest');
                if (found) return found;
            }
        } catch (e) {
            console.log('[XVid] Guest GraphQL failed', e);
        }

        found = await runOnIds(lookupFxtwitter, 'fxtwitter');
        if (found) return found;

        console.log('[XVid] All fallbacks failed. mediaId:', mediaId, 'tweetId(s):', tweetIds);
        return null;
    }

    // ---- 4. Download (blob, same pattern as FetLife v1.4) ----
    function flash(btn, text) {
        btn.textContent = text;
        setTimeout(() => { btn.textContent = '⬇'; }, 1800);
    }

    function saveBlob(blob, name) {
        const a = document.createElement('a');
        const href = URL.createObjectURL(blob);
        a.href = href;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 5000);
    }

    function userFor(el, tweetId) {
        const refs = statusRefs(el);
        const hit = refs.find(r => !tweetId || r.id === String(tweetId));
        if (hit) return hit.user;
        const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
        if (m && (!tweetId || m[2] === String(tweetId))) return m[1];
        return refs[0] ? refs[0].user : 'unknown';
    }

    function fileName(info, video) {
        const id = info.tweetId || info.mediaId || Date.now();
        const user = info.user || (video ? userFor(video, info.tweetId) : 'unknown');
        return 'x_' + user + '_' + id + '.mp4';
    }

    function download(btn, info, video) {
        const name = fileName(info, video);
        btn.textContent = '…';
        console.log('[XVid] Fetching', info.url, 'as', name);
        return gmRequest({
            method: 'GET',
            url: info.url,
            responseType: 'blob',
            timeout: 120000
        }).then(res => {
            if (res.status !== 200 || !res.response) {
                console.log('[XVid] Bad response', res.status);
                flash(btn, '✗');
                return;
            }
            saveBlob(res.response, name);
            console.log('[XVid] Saved', name);
            flash(btn, '✓');
        }).catch(err => {
            console.log('[XVid] Request failed', err);
            flash(btn, '✗');
        });
    }

    // ---- 5. Button on each video ----
    function addButtons() {
        document.querySelectorAll('video').forEach(video => {
            const host = video.parentElement;
            if (!host) return;
            // One button per host; X recycles nodes, so key on the host, not on the video.
            if (host.querySelector(':scope > button[data-xvid-vid-btn]')) return;
            video.dataset.xvid = '1';
            if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '⬇';
            btn.title = 'Download video';
            btn.setAttribute('data-xvid-vid-btn', '1');
            Object.assign(btn.style, {
                position: 'absolute', top: '8px', right: '8px', zIndex: 50,
                width: '34px', height: '34px', borderRadius: '9999px', border: 'none',
                background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: '17px',
                cursor: 'pointer', pointerEvents: 'auto'
            });
            ['pointerdown', 'mousedown', 'mouseup'].forEach(ev =>
                btn.addEventListener(ev, e => e.stopPropagation(), true));
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                if (btn.dataset.busy) return;
                btn.dataset.busy = '1';
                btn.textContent = '…';
                const go = async () => {
                    try {
                        // Resolve everything NOW from the video that lives next to this button
                        const cur = (btn.parentElement && btn.parentElement.querySelector('video')) || null;
                        if (!cur) { console.log('[XDL] No video next to button'); flash(btn, '?'); return; }
                        const tweetIds = tweetIdNear(cur);
                        const mediaId = mediaIdOf(cur);
                        let info = urlFor(cur);
                        console.log('[XDL] click video tweetId(s):', tweetIds, 'mediaId:', mediaId, 'cached:', info ? info.url : null);
                        if (!info) info = await resolveUrl(cur);
                        if (!info) { console.log('[XDL] unresolved'); flash(btn, '?'); return; }
                        console.log('[XDL] resolved tweetId:', info.tweetId, 'mediaId:', info.mediaId || mediaId, 'url:', info.url);
                        await download(btn, info, cur);
                    } catch (err) {
                        console.log('[XDL] Click handler error', err);
                        flash(btn, '✗');
                    } finally {
                        delete btn.dataset.busy;
                    }
                };
                go();
            }, true);
            host.appendChild(btn);
        });
    }

    // ---- 6. Button on each post image ----
    function isPostImage(img) {
        const src = img.currentSrc || img.src || '';
        if (!/pbs\.twimg\.com\/media\//.test(src)) return false;
        if (img.closest('[data-testid="card.wrapper"], [data-testid="card.layoutLarge.media"], [data-testid="card.layoutSmall.media"]')) return false;
        return true;
    }

    function imageHost(img) {
        const photo = img.closest('[data-testid="tweetPhoto"]');
        if (photo) return photo;
        const link = img.closest('a[href*="/photo/"]');
        if (link) return link;
        return img.parentElement;
    }

    function origImageUrls(src) {
        let url;
        try { url = new URL(src, location.href); } catch (e) { return null; }
        if (!/pbs\.twimg\.com$/i.test(url.hostname)) return null;
        const m = url.pathname.match(/\/media\/([^/]+)/);
        if (!m) return null;
        let id = decodeURIComponent(m[1]);
        let fmt = url.searchParams.get('format');
        const extM = id.match(/^(.+?)\.(jpe?g|png|webp|gif)(?::[A-Za-z0-9_]+)?$/i);
        if (extM) {
            if (!fmt) fmt = extM[2].toLowerCase();
            id = extM[1];
        }
        if (!fmt) fmt = 'jpg';
        fmt = String(fmt).toLowerCase();
        if (fmt === 'jpeg') fmt = 'jpg';
        const base = 'https://pbs.twimg.com/media/' + id + '?format=' + encodeURIComponent(fmt);
        return {
            orig: base + '&name=orig',
            large: base + '&name=large',
            fmt: fmt
        };
    }

    function photoIndex(img) {
        const link = img.closest('a[href*="/photo/"]');
        if (link) {
            const hm = (link.getAttribute('href') || '').match(/\/photo\/(\d+)/);
            if (hm) return parseInt(hm[1], 10);
        }
        let node = img;
        for (let i = 0; i < 12 && node; i++, node = node.parentElement) {
            if (node.getAttribute) {
                const href = node.getAttribute('href') || '';
                const hm = href.match(/\/photo\/(\d+)/);
                if (hm) return parseInt(hm[1], 10);
            }
        }
        const pageM = location.pathname.match(/\/status\/\d+\/photo\/(\d+)/);
        if (pageM) return parseInt(pageM[1], 10);
        const article = img.closest('article') || img.closest('[data-testid="tweet"]');
        if (article) {
            const imgs = [...article.querySelectorAll('img')].filter(isPostImage);
            const idx = imgs.indexOf(img);
            if (idx >= 0) return idx + 1;
        }
        return 1;
    }

    function imageFileName(img, fmt) {
        const tids = tweetIdNear(img);
        const tweetId = tids[0] || 'unknown';
        const user = userFor(img, tids[0]);
        const n = photoIndex(img);
        const ext = fmt || 'jpg';
        return 'x_' + user + '_' + tweetId + '_' + n + '.' + ext;
    }

    async function downloadImage(btn, img) {
        const built = origImageUrls(img.currentSrc || img.src || '');
        if (!built) {
            console.log('[XDL] Could not build orig URL', img.currentSrc || img.src);
            flash(btn, '?');
            return;
        }
        const name = imageFileName(img, built.fmt);
        console.log('[XDL] Fetching', built.orig, 'as', name);

        async function tryFetch(url) {
            const res = await gmRequest({
                method: 'GET',
                url: url,
                responseType: 'blob',
                timeout: 120000
            });
            if (res.status === 200 && res.response && (res.response.size === undefined || res.response.size > 0)) {
                return res.response;
            }
            console.log('[XDL] Bad response', res.status, 'for', url);
            return null;
        }

        let blob = await tryFetch(built.orig);
        if (!blob) {
            console.log('[XDL] orig failed, falling back to large');
            blob = await tryFetch(built.large);
        }
        if (!blob) {
            flash(btn, '✗');
            return;
        }
        saveBlob(blob, name);
        console.log('[XDL] image saved', name);
        flash(btn, '✓');
    }

    const imgButtons = new WeakMap();

    function addImageButtons() {
        document.querySelectorAll('img').forEach(img => {
            if (!isPostImage(img)) return;
            const existing = imgButtons.get(img);
            if (existing && existing.isConnected) return;
            const host = imageHost(img);
            if (!host) return;
            const hostBtn = host.querySelector(':scope > [data-xvid-img-btn]');
            const postImgsInHost = [...host.querySelectorAll('img')].filter(isPostImage);
            if (hostBtn && hostBtn.isConnected && postImgsInHost.length <= 1) {
                imgButtons.set(img, hostBtn);
                img.dataset.xvidImg = '1';
                return;
            }
            img.dataset.xvidImg = '1';
            if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '⬇';
            btn.title = 'Download image';
            btn.setAttribute('data-xvid-img-btn', '1');
            Object.assign(btn.style, {
                position: 'absolute', top: '8px', right: '8px', zIndex: 10000,
                width: '34px', height: '34px', borderRadius: '9999px', border: 'none',
                background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: '17px',
                cursor: 'pointer', pointerEvents: 'auto'
            });
            ['pointerdown', 'mousedown', 'mouseup'].forEach(ev =>
                btn.addEventListener(ev, e => e.stopPropagation(), true));
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                if (btn.dataset.busy) return;
                btn.dataset.busy = '1';
                btn.textContent = '…';
                Promise.resolve(downloadImage(btn, img))
                    .catch(err => {
                        console.log('[XDL] Click handler error', err);
                        flash(btn, '✗');
                    })
                    .finally(() => { delete btn.dataset.busy; });
            }, true);
            host.appendChild(btn);
            imgButtons.set(img, btn);
            console.log('[XDL] image button added');
        });
    }

    let imgScanTimer = 0;
    function scheduleImageButtons() {
        clearTimeout(imgScanTimer);
        imgScanTimer = setTimeout(addImageButtons, 200);
    }

    function start() {
        new MutationObserver(addButtons).observe(document.body, { childList: true, subtree: true });
        new MutationObserver(scheduleImageButtons).observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src']
        });
        addButtons();
        addImageButtons();
        console.log('[XVid] Loaded v' + VERSION);
        console.log('[XDL] Loaded v' + VERSION);
    }
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start);
})();
