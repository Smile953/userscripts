// ==UserScript==
// @name         zz. Grok Imagine Tools
// @namespace    https://github.com/Smile953/userscripts
// @version      2.7
// @description  Grok Imagine (incl. agent mode): download + upscale in the top bar (next to zoom or the Agent pill). Download only when HD (720p+ shortest side); Upscale triggers Grok's native video upscale.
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
  const VERSION = '2.7';
  const TAG = '[GrokTools]';
  const log = (...a) => console.log(TAG, ...a);

  const MIN_HD = 720;          // shortest side (px) required for download
  const MIN_AREA_IMG = 40000;  // ignore thumbnails/icons
  const MIN_AREA_VID = 20000;  // main-canvas videos; chat/strip thumbs are also region-excluded
  const OWN = '[data-gt]';     // every node we create carries data-gt

  const style = document.createElement('style');
  style.setAttribute('data-gt', '1');
  style.textContent = `
    .gt-grp { display: inline-flex; gap: 6px; align-items: center; flex: 0 0 auto; }
    #gt-group { position: fixed; top: 20px; left: calc(50% + 70px); z-index: 2147483646; }
    #gt-group.gt-inline { position: static; left: auto; top: auto; margin-left: 8px; margin-right: 8px; }
    .gt-b {
      width: 36px; height: 36px; border-radius: 50%; border: none; cursor: pointer; padding: 0;
      background: rgba(20,20,20,.85); color: #fff; font-size: 17px; line-height: 36px; opacity: .55; text-align: center;
      box-shadow: 0 2px 10px rgba(0,0,0,.4); transition: transform .1s, background .2s, opacity .2s; flex: 0 0 auto;
    }
    .gt-b:hover { opacity: 1; transform: scale(1.08); background: rgba(40,40,40,.95); }
    .gt-b.busy { opacity: .6; cursor: wait; }
    .gt-b.ok { background: #1f8f4e; }
    .gt-b.err { background: #b3261e; }
    .gt-b.gt-nohd { opacity: .3; cursor: help; filter: grayscale(1); }
    .gt-b.gt-nohd:hover { opacity: .6; transform: none; }
    .gt-inline .gt-b { width: 28px; height: 28px; line-height: 28px; font-size: 15px; box-shadow: none; background: rgba(255,255,255,.08); opacity: .8; }
    .gt-inline .gt-b.gt-nohd { opacity: .35; }
    .gt-inline .gt-b.ok { background: #1f8f4e; }
    .gt-inline .gt-b.err { background: #b3261e; }
    #gt-toast {
      position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%); z-index: 2147483647;
      background: rgba(20,20,20,.95); color: #fff; font: 13px/1.4 system-ui, sans-serif; padding: 9px 14px; border-radius: 10px;
      box-shadow: 0 4px 18px rgba(0,0,0,.5); max-width: 80vw; display: flex; gap: 10px; align-items: center;
    }
    #gt-toast button { background: #2d6cdf; color: #fff; border: none; border-radius: 6px; padding: 3px 10px; cursor: pointer; font: inherit; }
  `;
  document.head.appendChild(style);

  const isOurs = n => !!(n && (n.nodeType === 1 ? n : n.parentElement) && (n.nodeType === 1 ? n : n.parentElement).closest(OWN));

  // ---------- Toast ----------
  let toastTimer = 0;
  function toast(msg, actionLabel, action) {
    let t = document.getElementById('gt-toast');
    if (t) t.remove();
    t = document.createElement('div');
    t.id = 'gt-toast';
    t.setAttribute('data-gt', '1');
    const s = document.createElement('span');
    s.textContent = msg;
    t.appendChild(s);
    if (actionLabel && action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = actionLabel;
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); t.remove(); action(); });
      t.appendChild(b);
    }
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), actionLabel ? 8000 : 5000);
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
      if (isOurs(el) || !visible(el)) continue;
      if ((el.textContent || '').trim() !== 'Agent') continue;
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

  function inChatPanel(el, panel) {
    if (!el) return false;
    if (panel && panel.contains(el)) return true;
    const r = el.getBoundingClientRect();
    const mid = (r.left + r.right) / 2;
    // Geometric fallback: thumbs in the right column, below the top bar.
    return mid > innerWidth * 0.62 && r.top > 56;
  }

  function inLeftStrip(el) {
    const r = el.getBoundingClientRect();
    return r.right < innerWidth * 0.18 && r.width < 220;
  }

  // ---------- Media detection ----------
  function visibleArea(el) {
    const r = el.getBoundingClientRect();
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
      if (isOurs(el) || inChatPanel(el, panel) || inLeftStrip(el)) return;
      const url = mediaUrl(el);
      if (!url || (url.startsWith('data:') && url.length < 2000)) return;
      const isVid = el.tagName === 'VIDEO';
      const area = visibleArea(el);
      if (area < (isVid ? MIN_AREA_VID : MIN_AREA_IMG)) return;
      if (isVid) {
        if (area > bestVidScore) { bestVid = el; bestVidScore = area; }
      } else if (area > bestImgScore) { bestImg = el; bestImgScore = area; }
    });
    return bestVid || bestImg;
  }

  // Resolution + HD gate. min(w,h) >= 720.
  function dims(el) {
    if (!el) return { w: 0, h: 0 };
    return el.tagName === 'VIDEO'
      ? { w: el.videoWidth || 0, h: el.videoHeight || 0 }
      : { w: el.naturalWidth || 0, h: el.naturalHeight || 0 };
  }
  function hdInfo(el) {
    const { w, h } = dims(el);
    if (!w || !h) return { known: false, hd: false, w, h, label: '?' };
    return { known: true, hd: Math.min(w, h) >= MIN_HD, w, h, label: w + 'x' + h };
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

  function download(btn, el) {
    el = el || findMainMedia();
    if (!el) { log('Download: no image/video on screen'); toast('No image/video found on screen.'); flash(btn, 'err'); return; }
    const info = hdInfo(el);
    if (!info.known) {
      log('Download blocked: resolution unknown yet');
      toast('Resolution not loaded yet. Let the video load/play a moment, then try again.');
      flash(btn, 'err');
      return;
    }
    if (!info.hd) {
      log('Download blocked: not HD', info.label);
      const isVid = el.tagName === 'VIDEO';
      toast('Not HD (' + info.label + ') \u2013 upscale first.', isVid ? 'Upscale' : '', isVid ? () => upscale(null, el) : null);
      flash(btn, 'err');
      return;
    }
    const url = mediaUrl(el);
    log('Download:', el.tagName.toLowerCase(), info.label, url.slice(0, 120));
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

  // ---------- Upscale (drives Grok's native action) ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Radix-style menus open on pointerdown, so send the full event sequence.
  function realClick(el) {
    const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      el.dispatchEvent(new MouseEvent('mousedown', o));
      el.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, o, { buttons: 0 })));
      el.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, o, { buttons: 0 })));
      el.dispatchEvent(new MouseEvent('click', Object.assign({}, o, { buttons: 0 })));
    } catch (e) { el.click(); }
  }

  const labelOf = el => ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.textContent || '')).trim();
  const CLICKABLE = 'button, [role="menuitem"], [role="button"], a, [role="option"]';

  function findUpscaleItem(root) {
    const cands = Array.from((root || document).querySelectorAll(CLICKABLE + ', [role="menu"] *'))
      .filter(el => !isOurs(el) && visible(el) && /upscale/i.test(labelOf(el)) && labelOf(el).length < 60);
    // Prefer the innermost match (the actual item, not a wrapper holding the whole menu).
    return cands.reverse().find(el => !cands.some(o => o !== el && el.contains(o))) || cands[0] || null;
  }

  function menuTriggers(root) {
    return Array.from(root.querySelectorAll('button, [role="button"], [aria-haspopup]')).filter(el => {
      if (isOurs(el) || !visible(el)) return false;
      const lab = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
      const txt = (el.textContent || '').trim();
      return /more|option|menu|actions|ellipsis|overflow/i.test(lab) || /^(\u22EF|\u2026|\.\.\.|\u22EE|\u00B7\u00B7\u00B7)$/.test(txt) || /menu|true/i.test(el.getAttribute('aria-haspopup') || '');
    });
  }

  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const r = fn(); if (r) return r; await sleep(120); }
    return null;
  }

  function closeMenu() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  let upscaling = false;
  async function upscale(btn, el) {
    el = el || findMainMedia();
    if (!el || el.tagName !== 'VIDEO') { toast('Upscale only works on videos. Open a video first.'); log('Upscale: no video'); return; }
    const info = hdInfo(el);
    if (info.known && info.hd) { toast('Already HD (' + info.label + ').'); log('Upscale: already HD', info.label); return; }
    if (upscaling) return;
    upscaling = true;
    if (btn) btn.classList.add('busy');
    try {
      log('Upscale: start,', info.label);
      // 1) A visible inline "Upscale" button/menu item near the video.
      let item = null, node = el.parentElement, depth = 0;
      while (node && node !== document.body && depth++ < 10 && !item) { item = findUpscaleItem(node); node = node.parentElement; }
      if (!item) item = findUpscaleItem(document);
      if (item) {
        log('Upscale: clicking inline item', labelOf(item).slice(0, 40));
        realClick(item);
        done(btn, 'ok');
        return;
      }
      // 2) Open a "..." / more menu and click the item matching /upscale/i.
      const tried = new Set();
      let attempts = 0;
      node = el.parentElement; depth = 0;
      while (attempts < 6) {
        let triggers = [];
        while (node && !triggers.length) {
          triggers = menuTriggers(node).filter(t => !tried.has(t));
          if (!triggers.length) node = node.parentElement;
          if (node === document.documentElement) break;
        }
        if (!triggers.length) break;
        const vr = el.getBoundingClientRect(), cx = vr.left + vr.width / 2, cy = vr.top + vr.height / 2;
        const dist = t => { const r = t.getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy); };
        triggers.sort((a, b) => dist(a) - dist(b));
        const t = triggers[0];
        tried.add(t);
        attempts++;
        log('Upscale: opening menu via', (t.getAttribute('aria-label') || t.textContent || t.tagName).trim().slice(0, 40));
        realClick(t);
        const found = await waitFor(() => findUpscaleItem(document), 1500);
        if (found) {
          log('Upscale: clicking menu item', labelOf(found).slice(0, 40));
          realClick(found);
          done(btn, 'ok');
          return;
        }
        closeMenu();
        await sleep(200);
        if (node && node.parentElement) node = node.parentElement; // widen search next round
      }
      log('Upscale: menu item not found');
      toast('Upscale option not found. Open Grok\u2019s \u201C\u2026\u201D menu on the video and choose Upscale.');
      if (btn) flash(btn, 'err');
    } catch (e) {
      log('Upscale error', e);
      toast('Upscale failed: ' + e.message);
      if (btn) flash(btn, 'err');
    } finally {
      upscaling = false;
      if (btn) btn.classList.remove('busy');
    }
  }
  function done(btn, cls) {
    toast('Upscale requested. Download unlocks once the video is 720p+.');
    if (btn) flash(btn, cls);
  }

  // ---------- UI: a single toolbar pair (never overlaid on media, never in the chat panel) ----------
  function makeGroup(getTarget) {
    const g = document.createElement('span');
    g.className = 'gt-grp';
    g.setAttribute('data-gt', '1');
    const mk = (cls, txt, title) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gt-b ' + cls;
      b.setAttribute('data-gt', '1');
      b.textContent = txt;
      b.title = title;
      b.setAttribute('aria-label', title);
      return b;
    };
    const dl = mk('gt-dl', '\u2B07', 'Download image/video');
    const up = mk('gt-up', '\u2934', 'Upscale video to HD');
    dl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); download(dl, getTarget()); });
    up.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); upscale(up, getTarget()); });
    // Don't let Grok's own handlers (e.g. play/pause, card open) see our pointer events.
    ['pointerdown', 'mousedown', 'mouseup', 'dblclick'].forEach(ev => g.addEventListener(ev, e => e.stopPropagation()));
    g.append(dl, up);
    g._dl = dl; g._up = up; g._get = getTarget;
    return g;
  }

  function applyState(g, el) {
    const dl = g._dl, up = g._up;
    const info = hdInfo(el);
    const isVid = !!el && el.tagName === 'VIDEO';
    if (!el) {
      dl.classList.add('gt-nohd'); up.classList.add('gt-nohd');
      dl.title = 'Download (no image/video in view)'; up.title = 'Upscale (no video in view)';
    } else if (!info.known) {
      dl.classList.add('gt-nohd');
      dl.title = 'Checking resolution\u2026';
      if (!isVid) { up.classList.add('gt-nohd'); up.title = 'Upscale only works on videos'; }
      else { up.classList.remove('gt-nohd'); up.title = 'Upscale video to HD'; }
    } else if (info.hd) {
      dl.classList.remove('gt-nohd');
      dl.title = 'Download (' + info.label + ')';
      if (!isVid) { up.classList.add('gt-nohd'); up.title = 'Upscale only works on videos'; }
      else { up.classList.add('gt-nohd'); up.title = 'Already HD (' + info.label + ')'; }
    } else {
      dl.classList.add('gt-nohd');
      dl.title = 'Not HD (' + info.label + ') \u2013 upscale first';
      if (!isVid) { up.classList.add('gt-nohd'); up.title = 'Upscale only works on videos'; }
      else { up.classList.remove('gt-nohd'); up.title = 'Upscale video to HD (now ' + info.label + ')'; }
    }
    dl.setAttribute('aria-label', dl.title);
    up.setAttribute('aria-label', up.title);
  }

  function findZoomControl() {
    // The zoom label ("100%") in the top toolbar, next to the - and + buttons.
    const leaf = Array.from(document.querySelectorAll('span, div, button, p')).find(el =>
      !isOurs(el) && el.children.length === 0 && /^\d{1,3}%$/.test((el.textContent || '').trim()) && el.offsetParent !== null);
    if (!leaf) return null;
    // Walk up to the row that also holds the - / + buttons (our own buttons never count).
    let node = leaf.parentElement;
    const realButtons = n => Array.from(n.querySelectorAll('button')).filter(b => !isOurs(b)).length;
    let depth = 0;
    while (node && node !== document.body && realButtons(node) < 2 && depth++ < 4) node = node.parentElement;
    if (!node || node === document.body || realButtons(node) < 2 || realButtons(node) > 6) return null;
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
  function findAgentPill() {
    const panel = findChatPanel();
    const cx = innerWidth / 2;
    const pillSel = 'button, a, [role="button"], [role="tab"], [role="radio"]';
    let best = null, bestD = Infinity;
    document.querySelectorAll(pillSel + ', span, div, p').forEach(el => {
      if (isOurs(el) || !visible(el)) return;
      if (normText(el) !== 'Agent') return;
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

  function clearFloatPos() {
    toolbar.style.top = '';
    toolbar.style.left = '';
  }

  function floatDefault() {
    toolbar.classList.remove('gt-inline');
    clearFloatPos();
    document.body.appendChild(toolbar);
  }

  function floatByPill(pill) {
    toolbar.classList.remove('gt-inline');
    const pr = pill.getBoundingClientRect();
    const top = Math.max(0, pr.top + (pr.height - 28) / 2);
    const left = pr.right + 8;
    toolbar.style.top = top + 'px';
    toolbar.style.left = left + 'px';
    document.body.appendChild(toolbar);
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

  function placeAfterPill(pill) {
    const parent = pill.parentElement;
    if (!parent) return false;
    const panel = findChatPanel();
    if (panel && (panel === parent || panel.contains(parent) || panel.contains(pill))) return false;
    if (inLeftSidebar(parent) || inLeftSidebar(pill)) return false;
    toolbar.classList.add('gt-inline');
    clearFloatPos();
    pill.insertAdjacentElement('afterend', toolbar);
    return true;
  }

  let toolbar = null;
  let placedLogged = '';
  function placeZoom(zoom) {
    const parent = zoom.parentElement;
    if (!parent || inLeftSidebar(parent)) return false;
    toolbar.classList.add('gt-inline');
    clearFloatPos();
    parent.insertBefore(toolbar, zoom);
    return toolbar.isConnected && toolbar.nextElementSibling === zoom;
  }

  function ensureToolbar() {
    if (!toolbar) { toolbar = makeGroup(findMainMedia); toolbar.id = 'gt-group'; }
    // Drop any leftover v2.5 per-media overlays (in case of a hot reload without a full refresh).
    document.querySelectorAll('.gt-ov, [data-gt-vid]').forEach(n => {
      if (n.classList && n.classList.contains('gt-ov')) n.remove();
      else n.removeAttribute('data-gt-vid');
    });

    const zoom = findZoomControl();
    const pill = !zoom && findAgentPill();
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
      } else if (placeAfterPill(pill) && placementValid(pill)) {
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
    applyState(toolbar, toolbar._get());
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

  // Re-check on resize and SPA navigation (throttled). Fixed-to-pill coords are refreshed on each tick.
  window.addEventListener('resize', () => schedule(150));
  window.addEventListener('popstate', () => schedule(200));
  const _push = history.pushState.bind(history);
  const _replace = history.replaceState.bind(history);
  history.pushState = function () { const r = _push(...arguments); schedule(200); return r; };
  history.replaceState = function () { const r = _replace(...arguments); schedule(200); return r; };

  // Media events don't bubble, so listen in the capture phase: resolution/src changes update the HD state.
  let evPending = false;
  ['loadedmetadata', 'loadeddata', 'resize', 'emptied', 'durationchange'].forEach(ev =>
    document.addEventListener(ev, e => {
      if (!(e.target instanceof HTMLVideoElement) || isOurs(e.target) || evPending) return;
      evPending = true;
      setTimeout(() => { evPending = false; tick(); }, 150);
    }, true));
  document.addEventListener('load', e => { if (e.target instanceof HTMLImageElement && !isOurs(e.target) && !evPending) { evPending = true; setTimeout(() => { evPending = false; tick(); }, 300); } }, true);

  // Cheap safety net for lazy-loaded media / mode switches.
  setInterval(tick, 2500);
  tick();
  log('Loaded v' + VERSION);
})();
