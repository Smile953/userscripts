// ==UserScript==
// @name         zz. Civitai Auto-Redirect to .red
// @namespace    http://tampermonkey.net/
// @version      1.1
// @description  Automatically redirects from civitai.com to civitai.red when the "Mature content now lives on civitai.red" screen appears.
// @author       Ficot184
// @match        https://civitai.com/*
// @match        https://www.civitai.com/*
// @grant        none
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/civitai-auto-red.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/civitai-auto-red.user.js
// ==/UserScript==

(function () {
    'use strict';

    const TAG = '[CivitaiRed]';
    const CONTINUE_RE = /continue on civitai\.red/i;
    const INTERSTITIAL_RE = /mature content now lives on civitai\.red|this content has a new home/i;
    const ON_COM_RE = /^(www\.)?civitai\.com$/i;
    const FALLBACK_MS = 600;

    let triggeredFor = null;   // URL for which we already acted
    let scheduled = false;

    const log = (...a) => console.log(TAG, ...a);

    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        if (typeof el.checkVisibility === 'function') {
            return el.checkVisibility({ checkVisibilityCSS: true });
        }
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
    }

    function textOf(el) {
        return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    }

    // Cheap prechecks avoid forcing layout by reading innerText on every update.
    // Ignore whitespace so phrases split across block elements still pass.
    const CONTINUE_COMPACT = /continueoncivitai\.red/i;
    const INTERSTITIAL_COMPACT = /maturecontentnowlivesoncivitai\.red|thiscontenthasanewhome/i;
    function mayContain(el, compactRe) {
        const raw = el.textContent || '';
        return raw.length > 0 && compactRe.test(raw.replace(/\s+/g, ''));
    }

    function redHrefOf(el) {
        const a = el.tagName === 'A' ? el : el.closest('a');
        if (!a) return null;
        const raw = a.getAttribute('href');
        if (!raw) return null;
        try {
            const u = new URL(raw, location.href);
            if (/^https?:$/.test(u.protocol) && /(^|\.)civitai\.red$/i.test(u.hostname)) return u.href;
        } catch (e) { /* ignore bad href */ }
        return null;
    }

    function findTrigger() {
        const candidates = document.querySelectorAll('a, button, [role="button"]');

        // 1) A visible "Continue on civitai.red" control
        for (const el of candidates) {
            if (mayContain(el, CONTINUE_COMPACT) && CONTINUE_RE.test(textOf(el)) && isVisible(el)) return el;
        }

        // 2) Any visible link to civitai.red, but only if the interstitial text is on the page
        const bodyText = document.body && mayContain(document.body, INTERSTITIAL_COMPACT)
            ? (document.body.innerText || document.body.textContent || '') : '';
        if (INTERSTITIAL_RE.test(bodyText)) {
            // The first query already contains every anchor with an href.
            for (const a of candidates) {
                if (a.matches('a[href]') && redHrefOf(a) && isVisible(a)) return a;
            }
        }
        return null;
    }

    function toRedUrl(href) {
        return href.replace(/^https?:\/\/(www\.)?civitai\.com/i, 'https://civitai.red');
    }

    function check() {
        scheduled = false;
        if (!ON_COM_RE.test(location.hostname)) return;

        const here = location.href;
        if (triggeredFor === here) return;          // already handled this URL
        if (triggeredFor !== null) triggeredFor = null; // SPA navigation -> reset guard

        const el = findTrigger();
        if (!el) return;

        triggeredFor = here;
        const href = redHrefOf(el);

        if (href) {
            log('interstitial found, redirecting to', href);
            window.location.replace(href);
            return;
        }

        log('interstitial found, clicking continue control');
        try { el.click(); } catch (e) { log('click failed', e); }

        setTimeout(() => {
            if (ON_COM_RE.test(location.hostname) && location.href === here) {
                const target = toRedUrl(location.href);
                log('still on civitai.com after click, falling back to', target);
                window.location.replace(target);
            }
        }, FALLBACK_MS);
    }

    function schedule() {
        if (scheduled) return;
        if (triggeredFor === location.href) return; // This URL has already been handled.
        scheduled = true;
        requestAnimationFrame(check);
    }

    function startObserver() {
        const root = document.documentElement || document;
        new MutationObserver(schedule).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "href"] });
        schedule();
    }

    // SPA route changes
    for (const fn of ['pushState', 'replaceState']) {
        const orig = history[fn];
        if (typeof orig === 'function') {
            history[fn] = function () {
                const ret = orig.apply(this, arguments);
                schedule();
                return ret;
            };
        }
    }
    window.addEventListener('popstate', schedule);
    window.addEventListener('hashchange', schedule);
    document.addEventListener('DOMContentLoaded', schedule);
    window.addEventListener('load', schedule);

    log('initialized on', location.href);
    startObserver();
})();
