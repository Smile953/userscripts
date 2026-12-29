// ==UserScript==
// @name         zz. Grok Imagine Tools
// @namespace    https://github.com/Smile953/userscripts
// @version      2.10
// @description  Grok Imagine (incl. agent mode): download button in the top bar (next to zoom or the Agent pill). Unlocks selecting/copying text (prompts, chat messages).
// @author       Smile953
// @match        https://grok.com/imagine*
// @match        https://www.grok.com/imagine*
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @connect      grok.com
// @connect      assets.grok.com
// @connect      x.ai
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-tools.user.js
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = '2.10';
  const TAG = '[GrokTools]';
  const log = (...a) => console.log(TAG, ...a);

  const MIN_AREA_IMG = 40000;  // ignore thumbnails/icons
  const MIN_AREA_VID = 20000;  // main-canvas videos; chat/strip thumbs are also region-excluded
  const OWN = '[data-gt]';     // every node we create carries data-gt

  const style = document.createElement('style');
  style.setAttribute('data-gt', '1');
  style.textContent = `
    #gt-group {
      position: fixed; top: 20px; left: calc(50% + 70px); z-index: 2147483646;
      width: 36px; height: 36px; border-radius: 50%; border: none; cursor: pointer; padding: 0;
      background: rgba(20,20,20,.85); color: #fff; font-size: 17px; line-height: 36px; opacity: .55; text-align: center;
      box-shadow: 0 2px 10px rgba(0,0,0,.4); transition: transform .1s, background .2s, opacity .2s;
    }
    #gt-group:hover { opacity: 1; transform: scale(1.08); background: rgba(40,40,40,.95); }
    #gt-group.busy { opacity: .6; cursor: wait; }
    #gt-group.ok { background: #1f8f4e; }
    #gt-group.err { background: #b3261e; }
    #gt-group.gt-inline {
      position: static; left: auto; top: auto; margin-left: 8px; margin-right: 8px;
      width: 28px; height: 28px; line-height: 28px; font-size: 15px; box-shadow: none;
      background: rgba(255,255,255,.08); opacity: .8;
    }
    #gt-group.gt-inline.ok { background: #1f8f4e; }
    #gt-group.gt-inline.err { background: #b3261e; }
    #gt-toast {
      position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%); z-index: 2147483647;
      background: rgba(20,20,20,.95); color: #fff; font: 13px/1.4 system-ui, sans-serif; padding: 9px 14px; border-radius: 10px;
      box-shadow: 0 4px 18px rgba(0,0,0,.5); max-width: 80vw;
    }
    p, span, div, li, dd, dt, h1, h2, h3, h4, h5, h6, pre, code, blockquote, label, a, button, [role="textbox"], textarea, input {
      -webkit-user-select: text !important;
      -moz-user-select: text !important;
      user-select: text !important;
    }
    img, video, canvas, svg, picture {
      -webkit-user-select: none !important;
      -moz-user-select: none !important;
      user-select: none !important;
    }
  `;
  document.head.appendChild(style);

  const isOurs = n => {
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    return !!(el && el.closest(OWN));
  };

  let toastTimer = 0;
  function toast(msg) {
    let t = document.getElementById('gt-toast');
    if (t) t.remove();
    t = document.createElement('div');
    t.id = 'gt-toast';
    t.setAttribute('data-gt', '1');
    t.textContent = msg;
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 5000);
    log('Toast:', msg);
  }

  // ---------- Layout helpers ----------
  function visible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  // The right-hand Agent chat column (header "X  Agent", message thumbnails). Never attach UI here.
  function findChatPanel() {
    const nodes = Array.from(document.querySelectorAll('button, span, div, p, h1, h2, h3, a, [role="button"]'));
    for (const el of nodes) {
      // Check text first to avoid layout and style reads for unrelated elements.
      if ((el.textContent || '').trim() !== 'Agent' || isOurs(el) || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < innerWidth * 0.55) continue; // the centered top-bar pill is not on the right
      let node = el.parentElement, depth = 0;
      while (node && node !== document.body && depth++ < 10) {
        const rr = node.getBoundingClientRect();
        if (rr.top < 120 && rr.bottom > innerHeight * 0.45 &&
            rr.left > innerWidth * 0.40 && rr.width > 200 && rr.width < innerWidth * 0.6) {
          return node;
        }
        node = node.parentElement;
      }
    }
    return null;
  }

  function inChatPanel(el, panel, r = el && el.getBoundingClientRect()) {
    if (!el) return false;
    if (panel && panel.contains(el)) return true;
    const mid = (r.left + r.right) / 2;
    // Geometric fallback: thumbs in the right column, below the top bar.
    return mid > innerWidth * 0.62 && r.top > 56;
  }

  function inLeftStrip(el, r = el.getBoundingClientRect()) {
    return r.right < innerWidth * 0.18 && r.width < 220;
  }

  // ---------- Media detection ----------
  function visibleArea(el, r = el.getBoundingClientRect()) {
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return w * h;
  }

  function mediaUrl(el) {
    if (el.tagName === 'VIDEO') {
      const srcEl = el.querySelector('source[src]');
      return el.currentSrc || el.src || (srcEl && srcEl.src) || el.getAttribute('data-src') || '';
    }
    return el.currentSrc || el.src || el.getAttribute('data-src') || '';
  }

  function findMainMedia() {
    const panel = findChatPanel();
    let bestVid = null, bestVidScore = 0, bestImg = null, bestImgScore = 0;
    document.querySelectorAll('video, img').forEach(el => {
      if (isOurs(el)) return;
      const url = mediaUrl(el);
      if (!url || (url.startsWith('data:') && url.length < 2000)) return;
      const r = el.getBoundingClientRect();
      if (inChatPanel(el, panel, r) || inLeftStrip(el, r)) return;
      const isVid = el.tagName === 'VIDEO';
      const area = visibleArea(el, r);
      if (area < (isVid ? MIN_AREA_VID : MIN_AREA_IMG)) return;
      if (isVid) {
        if (area > bestVidScore) { bestVid = el; bestVidScore = area; }
      } else if (area > bestImgScore) { bestImg = el; bestImgScore = area; }
    });
    return bestVid || bestImg;
  }

  // ---------- Download ----------
  function extFor(url, el, mime) {
    const m = (url.split('?')[0].match(/\.(mp4|webm|mov|png|jpe?g|webp|gif)$/i) || [])[1];
    if (m) return m.toLowerCase().replace('jpeg', 'jpg');
    if (mime) {
      if (mime.includes('mp4')) return 'mp4';
      if (mime.includes('webm')) return 'webm';
      if (mime.includes('png')) return 'png';
      if (mime.includes('webp')) return 'webp';
      if (mime.includes('jpeg')) return 'jpg';
    }
    return el.tagName === 'VIDEO' ? 'mp4' : 'jpg';
  }

  function baseName(url) {
    const parts = url.split('?')[0].split('/').filter(Boolean);
    const uuid = parts.reverse().find(p => /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(p));
    if (uuid) return 'grok_' + uuid.replace(/\.[a-z0-9]+$/i, '');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return 'grok_' + stamp;
  }

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = name;
    a.setAttribute('data-gt', '1');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
  }

  function fetchBlob(url) {
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      return fetch(url).then(r => r.blob());
    }
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType: 'blob',
        onload: r => (r.status >= 200 && r.status < 300 && r.response) ? resolve(r.response) : reject(new Error('HTTP ' + r.status)),
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout'))
      });
    });
  }

  function flash(btn, cls) {
    btn.classList.remove('busy');
    btn.classList.add(cls);
    setTimeout(() => btn.classList.remove(cls), 1500);
  }

  function download(btn) {
    const el = findMainMedia();
    if (!el) { log('Download: no image/video on screen'); toast('No image/video found on screen.'); flash(btn, 'err'); return; }
    const url = mediaUrl(el);
    log('Download:', el.tagName.toLowerCase(), url.slice(0, 120));
    btn.classList.add('busy');
    fetchBlob(url).then(blob => {
      const name = baseName(url) + '.' + extFor(url, el, blob.type);
      saveBlob(blob, name);
      log('Saved', name, Math.round(blob.size / 1024) + ' KB');
      flash(btn, 'ok');
    }).catch(err => {
      log('Fetch failed (' + err.message + '), trying GM_download');
      try {
        GM_download({
          url, name: baseName(url) + '.' + extFor(url, el, ''),
          onload: () => flash(btn, 'ok'),
          onerror: e => { log('GM_download failed', e && e.error); flash(btn, 'err'); }
        });
      } catch (e) { flash(btn, 'err'); }
    });
  }

  // ---------- Placement: zoom control, else after the Agent pill (validated), else fixed ----------
  function makeButton() {
    const btn = document.createElement('button');
    btn.id = 'gt-group';
    btn.type = 'button';
    btn.setAttribute('data-gt', '1');
    btn.textContent = '\u2B07';
    btn.title = 'Download image/video';
    btn.setAttribute('aria-label', 'Download image/video');
    btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); download(btn); });
    ['pointerdown', 'mousedown', 'mouseup', 'dblclick'].forEach(ev => btn.addEventListener(ev, e => e.stopPropagation()));
    return btn;
  }

  function findZoomControl() {
    // The zoom label ("100%") in the top toolbar, next to the - and + buttons.
    const leaf = Array.from(document.querySelectorAll('span, div, button, p')).find(el =>
      !isOurs(el) && el.children.length === 0 && /^\d{1,3}%$/.test((el.textContent || '').trim()) && el.offsetParent !== null);
    if (!leaf) return null;
    // Walk up to the row that also holds the - / + buttons (our own button never counts).
    let node = leaf.parentElement;
    const realButtons = n => Array.from(n.querySelectorAll('button')).filter(b => !isOurs(b)).length;
    let depth = 0;
    let count = node ? realButtons(node) : 0;
    while (node && node !== document.body && count < 2 && depth++ < 4) {
      node = node.parentElement;
      if (node) count = realButtons(node);
    }
    if (!node || node === document.body || count < 2 || count > 6) return null;
    return node;
  }

  function normText(el) {
    return (el.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  }

  function inLeftSidebar(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.right < innerWidth * 0.20;
  }

  // Top-bar "Agent" mode pill (centered). Prefer the pill's own button; never a sidebar or chat-header match.
  function findAgentPill(panel = findChatPanel()) {
    const cx = innerWidth / 2;
    const pillSel = 'button, a, [role="button"], [role="tab"], [role="radio"]';
    let best = null, bestD = Infinity;
    document.querySelectorAll(pillSel + ', span, div, p').forEach(el => {
      if (normText(el) !== 'Agent' || isOurs(el) || !visible(el)) return;
      if (panel && panel.contains(el)) return;
      // Resolve a text/icon child up to the pill button, but never past that button/wrapper.
      let node = el;
      if (!el.matches(pillSel)) {
        let n = el.parentElement, depth = 0;
        node = null;
        while (n && depth++ < 3) {
          if (isOurs(n) || (panel && panel.contains(n))) break;
          if (n.matches(pillSel)) { node = n; break; }
          n = n.parentElement;
        }
        if (!node) return;
      }
      const r = node.getBoundingClientRect();
      if (r.top > 100 || r.bottom < 0) return;
      if (inLeftSidebar(node) || inLeftSidebar(node.parentElement)) return;
      const d = Math.abs(r.left + r.width / 2 - cx);
      if (d < bestD) { best = node; bestD = d; }
    });
    return best;
  }

  // Clean up elements left by older versions once at startup.
  (function removeLegacyElements() {
    // Drop any leftover v2.5 per-media overlays (in case of a hot reload without a full refresh).
    document.querySelectorAll('.gt-ov, [data-gt-vid]').forEach(n => {
      if (n.classList && n.classList.contains('gt-ov')) n.remove();
      else n.removeAttribute('data-gt-vid');
    });
    // Drop the v2.5–2.7 upscale button if a hot reload left one behind.
    document.querySelectorAll('.gt-up, .gt-grp').forEach(n => { if (n.id !== 'gt-group') n.remove(); });
  })();

  let toolbar = null;
  let placedLogged = '';

  function clearFloatPos() {
    toolbar.style.top = '';
    toolbar.style.left = '';
  }

  // Avoid removing and reinserting an already floating button on every pass.
  function attachFloating() {
    if (toolbar.parentElement !== document.body) document.body.appendChild(toolbar);
  }

  function floatDefault() {
    toolbar.classList.remove('gt-inline');
    clearFloatPos();
    attachFloating();
  }

  function floatByPill(pill) {
    toolbar.classList.remove('gt-inline');
    const pr = pill.getBoundingClientRect();
    const top = Math.max(0, pr.top + (pr.height - 28) / 2);
    const left = pr.right + 8;
    toolbar.style.top = top + 'px';
    toolbar.style.left = left + 'px';
    attachFloating();
  }

  function placementValid(pill) {
    if (!toolbar.isConnected || !pill) return false;
    if (inLeftSidebar(toolbar) || inLeftSidebar(toolbar.parentElement)) return false;
    const pr = pill.getBoundingClientRect();
    const tr = toolbar.getBoundingClientRect();
    if (tr.width <= 0 && tr.height <= 0) return false;
    const pillCx = pr.left + pr.width / 2;
    const toolCx = tr.left + tr.width / 2;
    return tr.top < 100 && Math.abs(toolCx - pillCx) <= 250;
  }

  function placeAfterPill(pill, panel) {
    const parent = pill.parentElement;
    if (!parent) return false;
    if (panel && (panel === parent || panel.contains(parent) || panel.contains(pill))) return false;
    if (inLeftSidebar(parent) || inLeftSidebar(pill)) return false;
    toolbar.classList.add('gt-inline');
    clearFloatPos();
    pill.insertAdjacentElement('afterend', toolbar);
    return true;
  }

  function placeZoom(zoom) {
    const parent = zoom.parentElement;
    if (!parent || inLeftSidebar(parent)) return false;
    toolbar.classList.add('gt-inline');
    clearFloatPos();
    parent.insertBefore(toolbar, zoom);
    return toolbar.isConnected && toolbar.nextElementSibling === zoom;
  }

  function ensureToolbar() {
    if (!toolbar) toolbar = makeButton();

    const zoom = findZoomControl();
    const panel = zoom ? null : findChatPanel();
    const pill = !zoom && findAgentPill(panel);
    let mode = 'float';

    if (zoom) {
      const already = toolbar.isConnected && toolbar.classList.contains('gt-inline') && toolbar.nextElementSibling === zoom;
      if (!already && !placeZoom(zoom)) {
        mode = 'float';
        floatDefault();
      } else {
        mode = 'zoom';
      }
    } else if (pill) {
      const alreadyInline = toolbar.isConnected && toolbar.classList.contains('gt-inline') &&
        toolbar.previousElementSibling === pill && placementValid(pill);
      if (alreadyInline) {
        mode = 'agent-inline';
      } else if (placeAfterPill(pill, panel) && placementValid(pill)) {
        mode = 'agent-inline';
      } else {
        floatByPill(pill);
        mode = 'agent-float';
      }
    } else {
      floatDefault();
      mode = 'float';
    }

    if (placedLogged !== mode) { placedLogged = mode; log('Buttons placed:', mode); }
  }

  function tick() {
    try { ensureToolbar(); } catch (e) { log('tick error', e); }
  }

  // DOM / resize / SPA: ignore our own nodes; throttle, but let a sooner event (e.g. resize) preempt a long wait.
  let schedTimer = 0, schedAt = 0;
  function schedule(ms) {
    const at = Date.now() + ms;
    if (schedTimer && at >= schedAt) return;
    clearTimeout(schedTimer);
    schedAt = at;
    schedTimer = setTimeout(() => { schedTimer = 0; schedAt = 0; tick(); }, ms);
  }
  new MutationObserver(muts => {
    if (muts.every(m => isOurs(m.target) || (Array.from(m.addedNodes).concat(Array.from(m.removedNodes)).every(isOurs)))) return;
    schedule(1000);
  }).observe(document.body, { childList: true, subtree: true });

  window.addEventListener('resize', () => schedule(150));
  window.addEventListener('popstate', () => schedule(200));
  const _push = history.pushState.bind(history);
  const _replace = history.replaceState.bind(history);
  history.pushState = function () { const r = _push(...arguments); schedule(200); return r; };
  history.replaceState = function () { const r = _replace(...arguments); schedule(200); return r; };

  // Media events don't bubble, so listen in the capture phase (lazy-loaded src / new media).
  function onMediaEvent(delay) {
    return type => document.addEventListener(type, e => {
      const matches = type === 'load' ? e.target instanceof HTMLImageElement : e.target instanceof HTMLVideoElement;
      if (matches && !isOurs(e.target)) schedule(delay);
    }, true);
  }
  ['loadedmetadata', 'loadeddata', 'resize', 'emptied', 'durationchange'].forEach(onMediaEvent(150));
  onMediaEvent(300)('load');

  // ---------- Copy unlock: stop site handlers that block selecting/copying text ----------
  const MEDIA_SEL = 'img, video, canvas, svg, picture';
  function eventEl(e) {
    let t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    if (!t && e.composedPath) { const p = e.composedPath()[0]; t = p && p.nodeType === 1 ? p : null; }
    return t;
  }
  function isMediaEvent(e) {
    const el = eventEl(e);
    return !!(el && el.closest && el.closest(MEDIA_SEL));
  }
  function isEditableEvent(e) {
    const el = eventEl(e);
    if (!el) return false;
    if (el.closest('input, textarea, select')) return true;
    const ce = el.closest('[contenteditable]');
    return !!ce && ce.getAttribute('contenteditable') !== 'false';
  }
  // Capture on window runs before document/body/element handlers, so they never get the event.
  // No preventDefault: the browser's own selection/copy action still happens.
  function passThrough(e) {
    if (isMediaEvent(e)) return;
    e.stopImmediatePropagation();
  }
  ['copy', 'cut', 'selectstart', 'dragstart', 'contextmenu'].forEach(type =>
    window.addEventListener(type, passThrough, true));
  window.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = (e.key || '').toLowerCase();
    if (k !== 'c' && k !== 'a') return;
    if (isEditableEvent(e) || isMediaEvent(e)) return;
    e.stopImmediatePropagation();
  }, true);

  setInterval(tick, 2500);
  tick();
  log('Loaded v' + VERSION);
})();
