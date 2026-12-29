// ==UserScript==
// @name         zz. FetLife Image Saver
// @namespace    http://tampermonkey.net/
// @version      1.11
// @description  Save button on each FetLife image (top right, below the 1/2 counter).
// @author       Community
// @match        https://fetlife.com/*
// @match        https://*.fetlife.com/*
// @grant        GM_xmlhttpRequest
// @connect      fetlife.com
// @connect      cdn.fetlife.com
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/fetlife-image-saver.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/fetlife-image-saver.user.js
// ==/UserScript==

(function () {
    'use strict';

    function bestSrc(img) {
        const srcset = img.getAttribute('srcset');
        if (srcset) {
            const parts = srcset.split(',').map(s => s.trim().split(/\s+/));
            parts.sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
            if (parts[0] && parts[0][0]) return parts[0][0];
        }
        return img.currentSrc || img.src;
    }

    const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };

    const RESERVED = ['users', 'pictures', 'posts', 'home', 'explore', 'groups', 'events', 'videos', 'writings', 'conversations', 'inbox', 'settings', 'search', 'p', 'fetishes', 'places', 'notifications'];
    const clean = t => (t || '').trim().replace(/^@/, '').replace(/[^\w.-]+/g, '_').slice(0, 40);

    function profileName(img) {
        const seg = location.pathname.split('/').filter(Boolean)[0] || '';
        if (seg && !RESERVED.includes(seg.toLowerCase())) return clean(seg);
        let node = img;
        for (let i = 0; i < 15 && node; i++, node = node.parentElement) {
            const links = node.querySelectorAll ? node.querySelectorAll('a[href]') : [];
            for (const l of links) {
                const m = (l.getAttribute('href') || '').replace(/^https?:\/\/[^/]*fetlife\.com/, '').match(/^\/([A-Za-z0-9_-]+)\/?$/);
                if (m && !RESERVED.includes(m[1].toLowerCase())) return clean(m[1]);
            }
        }
        return 'unknown';
    }

    function baseName(img) {
        const rnd = Math.floor(Math.random() * 1e8).toString().padStart(8, '0');
        return 'fetlife_' + profileName(img) + '_' + rnd;
    }

    function saveUrl(src, b, img) {
        const url = new URL(src, location.href).href;
        console.log('[FLSaver] Fetching', url);
        b.textContent = '…';
        const done = t => { b.textContent = t; setTimeout(() => b.textContent = '⬇', 1500); };
        GM_xmlhttpRequest({
            method: 'GET',
            url,
            responseType: 'blob',
            headers: { Referer: location.href },
            onload: res => {
                if (res.status !== 200 || !res.response) {
                    console.log('[FLSaver] Bad response', res.status);
                    return done('✗');
                }
                const type = (res.response.type || '').split(';')[0];
                const name = baseName(img) + '.' + (EXT[type] || 'jpg');
                saveBlob(res.response, name);
                console.log('[FLSaver] Saved', name);
                done('✓');
            },
            onerror: err => { console.log('[FLSaver] Request failed', err); done('✗'); },
            ontimeout: () => { console.log('[FLSaver] Request timed out'); done('✗'); },
            onabort: () => { console.log('[FLSaver] Request aborted'); done('✗'); }
        });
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

    function makeBtn(img) {
        const b = document.createElement('button');
        b.className = 'flsaver-btn';
        b.textContent = '⬇';
        b.title = 'Save image';
        Object.assign(b.style, {
            position: 'absolute', top: '60px', right: '16px', zIndex: 2147483647,
            width: '40px', height: '40px', borderRadius: '50%', border: 'none',
            background: 'rgba(204,0,0,0.9)', color: '#fff', font: 'bold 18px sans-serif',
            cursor: 'pointer', boxShadow: '0 2px 8px rgba(0,0,0,0.5)', padding: '0', lineHeight: '40px'
        });
        ['mousedown', 'pointerdown', 'mouseup', 'pointerup'].forEach(ev =>
            b.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); }, true));
        b.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            console.log('[FLSaver] Click');
            const src = bestSrc(img);
            if (!src || src.startsWith('data:')) { console.log('[FLSaver] No src'); return; }
            saveUrl(src, b, img);
        }, true);
        return b;
    }

    let lastDbg = 0;
    function scan() {
        const imgs = document.querySelectorAll('img');
        // Read layout for all images before changing the DOM to avoid repeated reflows.
        const measured = Array.from(imgs, img => ({ img, rect: img.getBoundingClientRect() }));
        const debug = Date.now() - lastDbg > 5000;
        if (debug) {
            lastDbg = Date.now();
            let big = 0;
            measured.forEach(({ rect }) => { big = Math.max(big, Math.round(rect.width) * 10000 + Math.round(rect.height)); });
            console.log('[FLSaver] scan imgs:', imgs.length, 'largest:', Math.floor(big / 10000) + 'x' + (big % 10000), 'buttons:', document.querySelectorAll('.flsaver-btn').length);
        }
        measured.forEach(({ img, rect: r }) => {
            if (r.width < 150 || r.height < 150) return;
            const host = img.parentElement;
            if (!host) return;
            if (host.querySelector(':scope > .flsaver-btn')) return;
            if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
            host.appendChild(makeBtn(img));
            console.log('[FLSaver] Button added', bestSrc(img));
        });
    }

    // A throttle prevents continuous changes from postponing scans indefinitely.
    let scanTimer = 0;
    function scheduleScan() {
        if (scanTimer) return;
        scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 200);
    }

    scan();
    document.addEventListener('load', e => { if (e.target && e.target.tagName === 'IMG') scheduleScan(); }, true);
    new MutationObserver(scheduleScan)
        .observe(document.documentElement, { childList: true, subtree: true });
    setInterval(scan, 2000);
    console.log('[FLSaver] Loaded v1.11');
})();
