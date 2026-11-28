// ==UserScript==
// @name         zz. Grok Imagine Tools
// @namespace    https://github.com/Smile953/userscripts
// @version      2.4
// @description  Grok Imagine: download button for the open image/video.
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
  const VERSION = '2.4';
  const TAG = '[GrokTools]';
  const log = (...a) => console.log(TAG, ...a);

  const style = document.createElement('style');
  style.textContent = `
    #gt-dl-btn {
      position: fixed; right: 16px; top: 72px; z-index: 2147483646;
      width: 36px; height: 36px; border-radius: 50%; border: none; cursor: pointer;
      background: rgba(20,20,20,.85); color: #fff; font-size: 17px; line-height: 36px; opacity: .55; text-align: center;
      box-shadow: 0 2px 10px rgba(0,0,0,.4); transition: transform .1s, background .2s;
    }
    #gt-dl-btn:hover { opacity: 1; transform: scale(1.08); background: rgba(40,40,40,.95); }
    #gt-dl-btn.busy { opacity: .6; cursor: wait; }
    #gt-dl-btn.ok { background: #1f8f4e; }
    #gt-dl-btn.err { background: #b3261e; }
    #gt-dl-btn.gt-inline {
      position: static; width: 28px; height: 28px; line-height: 28px; font-size: 15px;
      margin-right: 8px; opacity: .8; box-shadow: none; background: rgba(255,255,255,.08); flex: 0 0 auto;
    }
  `;
  document.head.appendChild(style);

  // ---------- Download button ----------
  function visibleArea(el) {
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return w * h;
  }

  function mediaUrl(el) {
    if (el.tagName === 'VIDEO') {
      const src = el.currentSrc || el.src || (el.querySelector('source') || {}).src || '';
      return src;
    }
    return el.currentSrc || el.src || '';
  }

  function findMainMedia() {
    let best = null, bestArea = 0;
    document.querySelectorAll('video, img').forEach(el => {
      const url = mediaUrl(el);
      if (!url || url.startsWith('data:') && url.length < 2000) return;
      if (el.closest('#gt-dl-btn')) return;
      let area = visibleArea(el);
      if (el.tagName === 'VIDEO') area *= 1.5; // prefer video over its poster image
      if (area > bestArea) { best = el; bestArea = area; }
    });
    return bestArea > 40000 ? best : null; // ignore thumbnails/icons
  }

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
    if (!el) { log('Download: no large image/video on screen'); flash(btn, 'err'); return; }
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

  function findZoomControl() {
    // The zoom label ("100%") in the top toolbar, next to the - and + buttons.
    const leaf = Array.from(document.querySelectorAll('span, div, button, p')).find(el =>
      el.children.length === 0 && /^\d{1,3}%$/.test((el.textContent || '').trim()) && el.offsetParent !== null);
    if (!leaf) return null;
    // Walk up to the row that also holds the - / + buttons.
    let node = leaf.parentElement;
    const realButtons = n => Array.from(n.querySelectorAll('button')).filter(b => b.id !== 'gt-dl-btn').length;
    let depth = 0;
    while (node && node !== document.body && realButtons(node) < 2 && depth++ < 4) node = node.parentElement;
    if (!node || node === document.body || realButtons(node) < 2 || realButtons(node) > 6) return null;
    return node;
  }

  function makeButton() {
    const btn = document.createElement('button');
    btn.id = 'gt-dl-btn';
    btn.type = 'button';
    btn.title = 'Download image/video';
    btn.setAttribute('aria-label', 'Download image/video');
    btn.textContent = '⬇';
    btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); download(btn); });
    return btn;
  }

  let placedLogged = '';
  function ensureButton() {
    let btn = document.getElementById('gt-dl-btn');
    const zoom = findZoomControl();
    if (zoom) {
      if (btn && btn.isConnected && btn.classList.contains('gt-inline')) return;
      if (!btn) btn = makeButton();
      btn.classList.add('gt-inline');
      zoom.parentElement.insertBefore(btn, zoom);
      if (placedLogged !== 'zoom') { placedLogged = 'zoom'; log('Button placed next to zoom control'); }
      return;
    }
    if (btn && !btn.classList.contains('gt-inline')) return;
    if (!btn) btn = makeButton();
    btn.classList.remove('gt-inline');
    document.body.appendChild(btn);
    if (placedLogged !== 'float') { placedLogged = 'float'; log('Zoom control not found, floating button top-right'); }
  }

  // Re-check at most once per second, so our own DOM change can't cause a loop.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; try { ensureButton(); } catch (e) { log('ensureButton error', e); } }, 1000);
  }).observe(document.body, { childList: true, subtree: true });
  ensureButton();
  log('Loaded v' + VERSION);
})();
