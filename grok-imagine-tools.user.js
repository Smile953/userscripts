// ==UserScript==
// @name         zz. Grok Imagine Tools
// @namespace    https://github.com/Smile953/userscripts
// @version      2.0
// @description  Grok Imagine: download button for the open image/video, auto-confirm delete (+ Delete key), notifications top-left, thumbnails scroll down after a failed generation.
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
  const VERSION = '2.0';
  const TAG = '[GrokTools]';
  const log = (...a) => console.log(TAG, ...a);

  // ---------- Notifications top-left ----------
  const OFFSET = '24px';
  const style = document.createElement('style');
  style.textContent = `
    [data-sonner-toaster], [data-sonner-toaster][data-y-position], [data-sonner-toaster][data-x-position] {
      top: ${OFFSET} !important; bottom: auto !important; left: ${OFFSET} !important; right: auto !important; transform: none !important;
    }
    #gt-dl-btn {
      position: fixed; right: 20px; bottom: 20px; z-index: 2147483646;
      width: 48px; height: 48px; border-radius: 50%; border: none; cursor: pointer;
      background: rgba(20,20,20,.85); color: #fff; font-size: 22px; line-height: 48px; text-align: center;
      box-shadow: 0 2px 10px rgba(0,0,0,.4); transition: transform .1s, background .2s;
    }
    #gt-dl-btn:hover { transform: scale(1.08); background: rgba(40,40,40,.95); }
    #gt-dl-btn.busy { opacity: .6; cursor: wait; }
    #gt-dl-btn.ok { background: #1f8f4e; }
    #gt-dl-btn.err { background: #b3261e; }
  `;
  document.head.appendChild(style);

  function moveToastsTopLeft() {
    document.querySelectorAll('body *').forEach(el => {
      if (el.dataset.tmMoved || el.children.length > 0) return;
      if (!(el.textContent || '').includes('Content Moderated')) return;
      el.dataset.tmMoved = '1';
      let node = el;
      while (node && node !== document.body) {
        const cs = getComputedStyle(node);
        if (cs.position === 'fixed' || cs.position === 'absolute') {
          ['top', 'left'].forEach(p => node.style.setProperty(p, OFFSET, 'important'));
          ['bottom', 'right'].forEach(p => node.style.setProperty(p, 'auto', 'important'));
          node.style.setProperty('margin-left', '0', 'important');
          node.style.setProperty('margin-top', '0', 'important');
          node.style.setProperty('translate', 'none', 'important');
          node.style.setProperty('transform', 'none', 'important');
        }
        if (cs.display.includes('flex')) {
          node.style.setProperty('align-items', 'flex-start', 'important');
          node.style.setProperty('justify-content', 'flex-start', 'important');
        }
        if (cs.position === 'fixed') break;
        node = node.parentElement;
      }
    });
  }

  // ---------- Auto-confirm delete + Delete key ----------
  let lastFired = 0;
  let isProcessing = false;
  const confirmShown = () => {
    const t = document.body.innerText || '';
    return t.includes('Are you sure you want to delete?') || t.includes('This cannot be undone.');
  };
  const isDeleteText = txt => txt === 'delete' || txt === 'delete image' || txt === 'delete video' || txt.startsWith('delete ');

  function autoConfirm() {
    const now = Date.now();
    if (isProcessing || now - lastFired < 700 || !confirmShown()) return;
    const btn = Array.from(document.querySelectorAll('button')).find(b => isDeleteText((b.textContent || '').trim().toLowerCase()));
    if (btn && btn.offsetParent !== null) {
      isProcessing = true;
      lastFired = now;
      log('Auto-confirm:', btn.textContent.trim());
      btn.click();
      setTimeout(() => { isProcessing = false; }, 700);
    }
  }

  function triggerDelete() {
    if (confirmShown()) return;
    const btn = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
      if (b.offsetParent === null) return false;
      const txt = (b.textContent || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      const title = (b.getAttribute('title') || '').toLowerCase();
      return isDeleteText(txt) || aria.includes('delete') || title.includes('delete');
    });
    if (btn) { log('Delete key → click'); btn.click(); }
    else log('Delete key: no delete button found');
  }

  const typing = () => {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  };

  document.addEventListener('keydown', e => {
    if (e.key !== 'Delete' || typing() || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    triggerDelete();
  }, true);

  // ---------- Thumbnails scroll down on failed generation ----------
  const FAIL_TEXTS = ['content moderated', 'generation failed', 'failed to generate', 'something went wrong', 'mislukt'];
  let lastFail = 0;

  function findThumbList() {
    let best = null, bestCount = 0;
    document.querySelectorAll('body *').forEach(el => {
      if (el.scrollHeight <= el.clientHeight + 20) return;
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.left > window.innerWidth / 3) return;
      const n = el.querySelectorAll('img, video').length;
      if (n > bestCount) { best = el; bestCount = n; }
    });
    return best;
  }

  function onFailure() {
    const now = Date.now();
    if (now - lastFail < 1500) return;
    lastFail = now;
    [150, 600, 1200].forEach(ms => setTimeout(() => {
      const list = findThumbList();
      if (list) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    }, ms));
    log('Failed generation → thumbnails scrolled down');
  }

  const hasFailText = n => (n.nodeType === 1 || n.nodeType === 3) && FAIL_TEXTS.some(t => (n.textContent || '').toLowerCase().includes(t));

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

  function ensureButton() {
    if (document.getElementById('gt-dl-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'gt-dl-btn';
    btn.type = 'button';
    btn.title = 'Download image/video';
    btn.setAttribute('aria-label', 'Download image/video');
    btn.textContent = '⬇';
    btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); download(btn); });
    document.body.appendChild(btn);
  }

  // ---------- Observer ----------
  new MutationObserver(muts => {
    setTimeout(autoConfirm, 40);
    moveToastsTopLeft();
    ensureButton();
    for (const m of muts) for (const n of m.addedNodes) if (hasFailText(n)) { onFailure(); return; }
  }).observe(document.body, { childList: true, subtree: true });

  setInterval(autoConfirm, 350);
  ensureButton();
  log('Loaded v' + VERSION);
})();
