// ==UserScript==
// @name         zz. Grok Imagine Tools
// @namespace    https://github.com/Smile953/userscripts
// @version      2.11
// @description  Grok Imagine (incl. agent mode): download button in the top bar (next to zoom or the Agent pill). Unlocks selecting/copying text (prompts, chat messages). Writes the prompt and generation settings into downloaded images (EXIF/PNG text) and videos (MP4 tags).
// @author       Smile953
// @match        https://grok.com/imagine*
// @match        https://www.grok.com/imagine*
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        unsafeWindow
// @connect      grok.com
// @connect      assets.grok.com
// @connect      x.ai
// @connect      *
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/grok-imagine-tools.user.js
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = '2.11';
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
  // At document-start <head> may not exist yet; fall back to <html>, else wait.
  (function addStyle() {
    const root = document.head || document.documentElement;
    if (root) root.appendChild(style);
    else document.addEventListener('readystatechange', addStyle, { once: true });
  })();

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

  // ---------- Generation metadata: capture ----------
  // Records are keyed by every uuid found on a media object (post/asset id, ids inside media URLs).
  const genRecords = new Map();
  const GEN_MAX_RECORDS = 3000;
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const PROMPT_KEYS = ['prompt', 'originalPrompt', 'imagePrompt', 'videoPrompt', 'inputPrompt', 'textPrompt', 'userPrompt'];
  const ID_KEYS = ['id', 'postId', 'assetId', 'mediaId', 'imageId', 'videoId'];
  const URL_KEYS = ['mediaUrl', 'hdMediaUrl', 'url', 'key', 'imageUrl', 'videoUrl', 'thumbnailImageUrl', 'assetUrl'];
  // mediaGenInput is a oneof; the branch name tells how the media was made.
  const GEN_KINDS = ['textToImage', 'imageToImage', 'textToVideo', 'imageToVideo', 'referenceToVideo', 'videoExtension', 'videoToVideo'];

  const uuidsIn = s => (String(s || '').match(UUID_RE) || []).map(u => u.toLowerCase());
  const str = v => (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? String(v).trim() : '';

  function firstStr(obj, keys) {
    for (const k of keys) { const v = str(obj[k]); if (v) return v; }
    return '';
  }

  // Returns the generation branch of a mediaGenInput oneof, plus its kind.
  function genBranch(gen) {
    if (!gen || typeof gen !== 'object') return null;
    for (const k of GEN_KINDS) if (gen[k] && typeof gen[k] === 'object') return { kind: k, g: gen[k] };
    for (const [k, v] of Object.entries(gen)) {
      if (v && typeof v === 'object' && (v.prompt || v.modelName || v.inputAssets || v.parentPostId)) return { kind: k, g: v };
    }
    return null;
  }

  function sourceOf(g) {
    const ia = g.inputAssets || (g.input && g.input.inputAssets);
    const list = Array.isArray(ia) ? ia : (ia ? [ia] : []);
    const out = list.map(x => typeof x === 'string' ? x : str(x && (x.mediaUrl || x.url || x.key || x.assetId || x.id))).filter(Boolean);
    const ctx = g.hydratedContext || (g.input && g.input.hydratedContext) || {};
    const parent = str(g.parentPostId || g.parentId || ctx.parentPostId || ctx.parentAssetId);
    if (!out.length && parent) out.push(parent);
    return { source: out.join(', '), parent };
  }

  // Build a record from one JSON object (a post, an asset, or a chat attachment), or null.
  function recordFrom(obj) {
    const branch = genBranch(obj.mediaGenInput);
    const g = branch ? branch.g : null;
    const own = firstStr(obj, PROMPT_KEYS);
    const prompt = own || (g ? firstStr(g, PROMPT_KEYS) : '');
    const ids = new Set();
    for (const k of ID_KEYS) for (const u of uuidsIn(str(obj[k]))) ids.add(u);
    // Skip the account uuid in .../users/<uuid>/...; only the media uuid identifies the item.
    for (const k of URL_KEYS) if (typeof obj[k] === 'string') for (const u of uuidsIn(obj[k].replace(/users\/[0-9a-f-]{36}/gi, ''))) ids.add(u);
    if (!ids.size) return null;
    const pick = keys => firstStr(obj, keys) || (g ? firstStr(g, keys) : '');
    const src = g ? sourceOf(g) : { source: '', parent: '' };
    const rec = {
      prompt,
      model: pick(['modelName', 'model', 'modelId']),
      aspectRatio: pick(['aspectRatio', 'aspect_ratio']),
      mode: pick(['mode', 'generationMode', 'videoMode', 'imageMode', 'style']),
      resolution: pick(['resolution', 'resolutionName', 'videoResolution']),
      seed: pick(['seed']),
      duration: pick(['duration', 'durationSeconds', 'videoDuration']),
      kind: branch ? branch.kind : '',
      source: src.source,
      parent: src.parent || str(obj.parentPostId || obj.parentId),
      ids: Array.from(ids),
    };
    const hasInfo = rec.prompt || rec.model || rec.kind || rec.aspectRatio || rec.resolution;
    return hasInfo ? rec : null;
  }

  function storeRecord(rec) {
    for (const id of rec.ids) {
      const old = genRecords.get(id);
      if (!old) {
        if (genRecords.size >= GEN_MAX_RECORDS) genRecords.delete(genRecords.keys().next().value);
        genRecords.set(id, Object.assign({}, rec));
        continue;
      }
      // Merge: never replace a known value with an empty one; a newer non-empty prompt wins.
      for (const k of Object.keys(rec)) {
        if (k === 'ids') continue;
        if (rec[k] && (!old[k] || k === 'prompt')) old[k] = rec[k];
      }
    }
  }

  function walkJson(node, depth, stats) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) { for (const x of node) walkJson(x, depth + 1, stats); return; }
    stats.objects++;
    try {
      const rec = recordFrom(node);
      if (rec) { storeRecord(rec); stats.records++; if (rec.prompt) stats.prompts++; }
    } catch (e) { /* never break capture */ }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walkJson(v, depth + 1, stats);
  }

  // Accept plain JSON, or streaming bodies (NDJSON / SSE "data:" lines) used by chat endpoints.
  function captureText(text, url) {
    if (!text || text.length > 20e6) return;
    if (!/prompt|mediaGenInput|modelName/i.test(text)) return;
    const stats = { objects: 0, records: 0, prompts: 0 };
    const tryParse = s => { try { walkJson(JSON.parse(s), 0, stats); return true; } catch (e) { return false; } };
    if (!tryParse(text)) {
      for (const line of text.split(/\r?\n/)) {
        const s = line.replace(/^data:\s*/, '').trim();
        if (s.startsWith('{') || s.startsWith('[')) tryParse(s);
      }
    }
    if (stats.records) log('Captured', stats.records, 'media record(s),', stats.prompts, 'with prompt, from', String(url || '').slice(0, 100), '| cached ids:', genRecords.size);
  }

  // Hook the page's fetch/XHR through unsafeWindow. Pure passthrough: the page gets the original result.
  function installCapture() {
    const w = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;
    try {
      const origFetch = w.fetch;
      if (typeof origFetch === 'function' && !origFetch.__gt) {
        const wrapped = function () {
          const p = origFetch.apply(this, arguments);
          try {
            const reqUrl = typeof arguments[0] === 'string' ? arguments[0] : (arguments[0] && arguments[0].url) || '';
            p.then(res => {
              try {
                const ct = (res.headers && res.headers.get('content-type')) || '';
                if (!/json|text\/plain|event-stream/i.test(ct)) return;
                res.clone().text().then(t => captureText(t, res.url || reqUrl)).catch(() => {});
              } catch (e) { /* ignore */ }
            }).catch(() => {});
          } catch (e) { /* ignore */ }
          return p;
        };
        wrapped.__gt = 1;
        w.fetch = wrapped;
      }
    } catch (e) { log('fetch hook failed', e); }
    try {
      const XO = w.XMLHttpRequest && w.XMLHttpRequest.prototype;
      if (XO && !XO.open.__gt) {
        const origOpen = XO.open, origSend = XO.send;
        const open = function (method, url) { this.__gtUrl = url; return origOpen.apply(this, arguments); };
        open.__gt = 1;
        XO.open = open;
        XO.send = function () {
          try {
            this.addEventListener('load', () => {
              try {
                const rt = this.responseType;
                let text = '';
                if (rt === 'json') text = JSON.stringify(this.response);
                else if (rt === '' || rt === 'text') text = this.responseText;
                if (text) captureText(text, this.__gtUrl || this.responseURL);
              } catch (e) { /* ignore */ }
            });
          } catch (e) { /* ignore */ }
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) { log('XHR hook failed', e); }
    log('Network capture installed');
  }

  // ---------- Generation metadata: lookup ----------
  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest(Object.assign({
        timeout: 15000,
        onload: r => (r.status >= 200 && r.status < 300) ? resolve(r.responseText) : reject(new Error('HTTP ' + r.status)),
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
      }, opts));
    });
  }

  // Ask Grok directly when the page loaded its data before our hook (or via SSR).
  async function fetchRemoteRecords(id) {
    const base = location.origin;
    try {
      const t = await gmRequest({ method: 'POST', url: base + '/rest/media/post/get', headers: { 'Content-Type': 'application/json' }, data: JSON.stringify({ id }) });
      captureText(t, 'post/get ' + id);
    } catch (e) { log('post/get failed for', id, e.message); }
    const r = genRecords.get(id);
    if (r && r.prompt) return;
    try {
      const t = await gmRequest({ method: 'GET', url: base + '/rest/assets/' + encodeURIComponent(id), headers: { Accept: 'application/json' } });
      captureText(t, 'assets/' + id);
    } catch (e) { log('assets/' + id + ' failed', e.message); }
  }

  function candidateIds(url, el) {
    const ids = [];
    const add = u => { if (u && !ids.includes(u)) ids.push(u); };
    // Media URL: .../generated/<media-uuid>/file; the last uuid is the media itself.
    const fromUrl = uuidsIn(url.split('?')[0]);
    if (fromUrl.length) add(fromUrl[fromUrl.length - 1]);
    if (el && el.tagName === 'VIDEO') uuidsIn(el.poster || '').slice(-1).forEach(add);
    uuidsIn(location.pathname).forEach(add);
    return ids;
  }

  // Fallback: prompt text visible on the page (post prompt panel, prompt box, last user chat message).
  function promptFromPage() {
    const sels = ['[data-testid*="prompt" i]', '[aria-label*="prompt" i]', 'textarea', '[contenteditable="true"]'];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        if (isOurs(el) || !visible(el)) continue;
        const t = ('value' in el && typeof el.value === 'string' ? el.value : el.textContent || '').trim();
        if (t.length >= 3 && t.length <= 5000 && !/^(type|describe|enter)\b/i.test(t)) return t;
      }
    }
    return '';
  }

  async function resolveGeneration(url, el) {
    const ids = candidateIds(url, el);
    log('Metadata: candidate ids', ids.join(', ') || '(none)', '| cached ids:', genRecords.size);
    let rec = null, id = ids.find(x => genRecords.has(x)) || '';
    if (!id || !genRecords.get(id).prompt) {
      for (const x of ids) {
        await fetchRemoteRecords(x);
        if (genRecords.has(x) && genRecords.get(x).prompt) { id = x; break; }
        if (!id && genRecords.has(x)) id = x;
      }
    }
    if (id) rec = Object.assign({ id }, genRecords.get(id));
    // Image-to-video children may carry no prompt of their own: inherit from the source/parent.
    if (rec && !rec.prompt && rec.parent && rec.parent !== rec.id) {
      let p = genRecords.get(rec.parent.toLowerCase());
      if (!p || !p.prompt) { await fetchRemoteRecords(rec.parent); p = genRecords.get(rec.parent.toLowerCase()); }
      if (p && p.prompt) { rec.prompt = p.prompt; rec.inherited = true; if (!rec.source) rec.source = rec.parent; }
    }
    if (!rec || !rec.prompt) {
      const pagePrompt = promptFromPage();
      if (pagePrompt) {
        rec = Object.assign({ id: ids[0] || '' }, rec || {}, { prompt: pagePrompt, fromPage: true });
      }
    }
    if (rec) {
      rec.mediaUrl = url.split('?')[0];
      rec.pageUrl = location.href;
      rec.isVideo = el.tagName === 'VIDEO';
      if (!rec.aspectRatio || !rec.resolution) {
        const w = el.tagName === 'VIDEO' ? el.videoWidth : el.naturalWidth;
        const h = el.tagName === 'VIDEO' ? el.videoHeight : el.naturalHeight;
        if (w && h) {
          rec.pixelSize = w + 'x' + h;
          if (!rec.resolution && rec.isVideo) rec.resolution = Math.min(w, h) + 'p';
        }
      }
    }
    log('Metadata found:', rec ? JSON.stringify({ id: rec.id, prompt: rec.prompt.slice(0, 80), model: rec.model, kind: rec.kind, mode: rec.mode, aspectRatio: rec.aspectRatio, resolution: rec.resolution, seed: rec.seed, source: rec.source, inherited: !!rec.inherited, fromPage: !!rec.fromPage }) : 'none');
    return rec && rec.prompt ? rec : null;
  }
  // ---------- Metadata text: same field layout as ComfyUI "Save 4K JPG (Luc)" ----------
  const GENERATOR = 'Grok Imagine';

  function settingPairs(m) {
    const pairs = [];
    const add = (k, v) => { if (v !== undefined && v !== null && String(v).trim() !== '') pairs.push([k, String(v).trim()]); };
    add('Model', m.model);
    add('Type', m.kind);
    add('Mode', m.mode);
    add('Aspect ratio', m.aspectRatio);
    add('Resolution', m.resolution);
    add('Size', m.pixelSize);
    add('Duration', m.duration ? m.duration + 's' : '');
    add('Seed', m.seed);
    add('Source image', m.source);
    add('Post ID', m.id);
    add('Media URL', m.mediaUrl);
    add('Page URL', m.pageUrl);
    pairs.push(['Generator', GENERATOR]);
    return pairs;
  }

  // Positive prompt, "Negative prompt:" line, then one comma-separated "Key: value" line.
  function buildParametersText(m) {
    const params = settingPairs(m).map(([k, v]) => k + ': ' + v);
    return [String(m.prompt || '').trim(), 'Negative prompt: ', params.join(', ')].join('\n');
  }

  function buildSummaryText(m) {
    const p = Object.fromEntries(settingPairs(m));
    return [
      'Generator: ' + GENERATOR,
      'Model: ' + (p.Model || ''),
      'Positive: ' + String(m.prompt || '').trim(),
      settingPairs(m).filter(([k]) => !['Model', 'Generator'].includes(k)).map(([k, v]) => k + ': ' + v).join(', '),
    ].join('\n');
  }

  function buildDescriptionText(m) {
    return 'Model: ' + (m.model || '') + ' | Prompt: ' + String(m.prompt || '').trim();
  }

  function buildKeywords(m) {
    const words = [GENERATOR, m.model || '', m.kind || '', m.mode || ''];
    words.push(...String(m.prompt || '').replace(/\n/g, ',').split(',').map(t => t.trim()));
    const out = [], seen = new Set();
    for (let w of words) {
      w = String(w || '').replace(/;/g, ',').trim();
      if (w && !seen.has(w.toLowerCase())) { seen.add(w.toLowerCase()); out.push(w); }
    }
    return out.join('; ');
  }

  function buildSubject(m) {
    return [GENERATOR, m.model || ''].filter(Boolean).join('; ');
  }

  function shortTitle(m) {
    const t = String(m.prompt || '').replace(/\s+/g, ' ').trim();
    return Array.from(t).length > 120 ? Array.from(t).slice(0, 117).join('').replace(/\s+$/, '') + '...' : t;
  }
  function cut(text, limit) {
      text = String(text || '');
      if (limit <= 0) return '';
      const chars = Array.from(text);
      if (chars.length <= limit) return text;
      return chars.slice(0, Math.max(0, limit - 3)).join('').replace(/\s+$/, '') + '...';
  }

  // ------------------------------------------------------------------
  // EXIF writer. Big-endian TIFF, same layout Pillow writes for the node.
  // IFD0: 0x010E ImageDescription, 0x0131 Software, 0x8769 ExifIFD,
  //       0x9C9C XPComment, 0x9C9E XPKeywords, 0x9C9F XPSubject
  // Exif IFD: 0x9286 UserComment (type BYTE, as Pillow stores the bytes)
  // ------------------------------------------------------------------

  function asciiBytes(text) {
      // Pillow encodes ASCII tags as ASCII and replaces other characters with '?'
      const chars = Array.from(String(text));
      const out = new Uint8Array(chars.length + 1);
      chars.forEach((ch, i) => { out[i] = ch.codePointAt(0) < 128 ? ch.charCodeAt(0) : 0x3f; });
      return out;
  }

  function utf16leBytes(text) {
      const s = String(text);
      const out = new Uint8Array(s.length * 2 + 2);
      for (let i = 0; i < s.length; i++) {
          const c = s.charCodeAt(i);
          out[i * 2] = c & 0xff;
          out[i * 2 + 1] = c >> 8;
      }
      return out;
  }

  function userCommentBytes(text) {
      const s = String(text);
      const isAscii = Array.from(s).every(ch => ch.codePointAt(0) < 128);
      if (isAscii) {
          const out = new Uint8Array(8 + s.length);
          out.set([0x41, 0x53, 0x43, 0x49, 0x49, 0, 0, 0], 0);
          for (let i = 0; i < s.length; i++) out[8 + i] = s.charCodeAt(i);
          return out;
      }
      // UNICODE\0 + UTF-16BE (same as Python's "utf-16-be", no BOM)
      const out = new Uint8Array(8 + s.length * 2);
      out.set([0x55, 0x4e, 0x49, 0x43, 0x4f, 0x44, 0x45, 0], 0);
      for (let i = 0; i < s.length; i++) {
          const c = s.charCodeAt(i);
          out[8 + i * 2] = c >> 8;
          out[8 + i * 2 + 1] = c & 0xff;
      }
      return out;
  }

  function buildTiff(t) {
      const desc = asciiBytes(t.description);
      const software = asciiBytes(t.software || 'Grok Imagine');
      const xpComment = utf16leBytes(t.summary);
      const xpKeywords = utf16leBytes(t.keywords);
      const xpSubject = utf16leBytes(t.subject);
      const userComment = userCommentBytes(t.parameters);

      const pad = n => (n % 2 ? 1 : 0);
      const descOff = 8 + 2 + 6 * 12 + 4; // 86
      const span = data => (data.length <= 4 ? 0 : data.length + pad(data.length));
      const softwareOff = descOff + span(desc);
      const exifIfdOff = softwareOff + span(software);
      const ucOff = exifIfdOff + 2 + 12 + 4;
      const xpCommentOff = ucOff + span(userComment);
      const xpKeywordsOff = xpCommentOff + span(xpComment);
      const xpSubjectOff = xpKeywordsOff + span(xpKeywords);
      const total = xpSubjectOff + span(xpSubject);

      const buf = new Uint8Array(total);
      const dv = new DataView(buf.buffer);
      buf[0] = 0x4d; buf[1] = 0x4d;
      dv.setUint16(2, 42, false);
      dv.setUint32(4, 8, false);

      let p = 8;
      const entry = (tag, type, count, data, off) => {
          dv.setUint16(p, tag, false);
          dv.setUint16(p + 2, type, false);
          dv.setUint32(p + 4, count, false);
          if (data && data.length <= 4) buf.set(data, p + 8);
          else dv.setUint32(p + 8, off, false);
          p += 12;
      };
      dv.setUint16(p, 6, false); p += 2;
      entry(0x010e, 2, desc.length, desc, descOff);
      entry(0x0131, 2, software.length, software, softwareOff);
      entry(0x8769, 4, 1, null, exifIfdOff);
      entry(0x9c9c, 1, xpComment.length, xpComment, xpCommentOff);
      entry(0x9c9e, 1, xpKeywords.length, xpKeywords, xpKeywordsOff);
      entry(0x9c9f, 1, xpSubject.length, xpSubject, xpSubjectOff);
      dv.setUint32(p, 0, false);

      if (desc.length > 4) buf.set(desc, descOff);
      if (software.length > 4) buf.set(software, softwareOff);

      p = exifIfdOff;
      dv.setUint16(p, 1, false); p += 2;
      entry(0x9286, 1, userComment.length, userComment, ucOff);
      dv.setUint32(p, 0, false);
      if (userComment.length > 4) buf.set(userComment, ucOff);

      if (xpComment.length > 4) buf.set(xpComment, xpCommentOff);
      if (xpKeywords.length > 4) buf.set(xpKeywords, xpKeywordsOff);
      if (xpSubject.length > 4) buf.set(xpSubject, xpSubjectOff);
      return buf;
  }

  // Returns the full APP1 segment (FF E1 + length + "Exif\0\0" + TIFF)
  function buildExifApp1(details) {
      let limit = 20000;
      while (true) {
          const d = Object.assign({}, details);
          d.positive = cut(details.positive, limit);
          d.negative = cut(details.negative, limit);
          const tiff = buildTiff({
              description: cut(buildDescriptionText(d), limit + 500),
              summary: buildSummaryText(d),
              keywords: cut(buildKeywords(d), limit + 500),
              subject: buildSubject(d),
              parameters: buildParametersText(d),
          });
          if (tiff.length <= EXIF_MAX_BYTES || limit === 0) {
              const app1 = new Uint8Array(4 + 6 + tiff.length);
              app1[0] = 0xff; app1[1] = 0xe1;
              const len = 2 + 6 + tiff.length;
              app1[2] = len >> 8; app1[3] = len & 0xff;
              app1.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
              app1.set(tiff, 10);
              return app1;
          }
          limit = limit <= 200 ? 0 : Math.floor(limit / 2);
      }
  }

  function isJpeg(b) {
      return b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
  }

  // Put our APP1 after SOI and any leading APP0 (JFIF), as Pillow does. Drop existing Exif APP1 segments.
  function spliceExif(jpeg, app1) {
      if (!isJpeg(jpeg)) throw new Error('not a JPEG');
      let i = 2;
      const kept = [];
      while (i + 4 <= jpeg.length) {
          if (jpeg[i] !== 0xff) break;
          const marker = jpeg[i + 1];
          if (marker === 0xda || marker === 0xd9) break;
          if (marker === 0xff) { i++; continue; }
          if (marker >= 0xd0 && marker <= 0xd7) { i += 2; continue; }
          const len = (jpeg[i + 2] << 8) | jpeg[i + 3];
          const seg = jpeg.subarray(i, i + 2 + len);
          const isExif = marker === 0xe1 && seg.length >= 10 &&
              seg[4] === 0x45 && seg[5] === 0x78 && seg[6] === 0x69 && seg[7] === 0x66;
          if (!isExif) kept.push({ marker, seg });
          i += 2 + len;
      }
      const rest = jpeg.subarray(i);
      let head = 0;
      while (head < kept.length && kept[head].marker === 0xe0) head++;
      let size = 2 + app1.length + rest.length;
      for (const k of kept) size += k.seg.length;
      const out = new Uint8Array(size);
      let o = 0;
      out[o++] = 0xff; out[o++] = 0xd8;
      kept.forEach((k, idx) => {
          if (idx === head) { out.set(app1, o); o += app1.length; }
          out.set(k.seg, o); o += k.seg.length;
      });
      if (head >= kept.length) { out.set(app1, o); o += app1.length; }
      out.set(rest, o);
      return out;
  }

  // ---------- PNG: lossless tEXt/iTXt chunks after IHDR ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  }

  const latin1Ok = s => Array.from(s).every(ch => { const c = ch.codePointAt(0); return c === 10 || (c >= 32 && c <= 126) || (c >= 160 && c <= 255); });

  // tEXt for Latin-1 text, uncompressed iTXt (UTF-8) otherwise.
  function pngTextChunk(keyword, text) {
    const enc = new TextEncoder();
    const key = enc.encode(keyword);
    if (latin1Ok(text)) {
      const data = new Uint8Array(key.length + 1 + text.length);
      data.set(key, 0);
      for (let i = 0; i < text.length; i++) data[key.length + 1 + i] = text.charCodeAt(i);
      return pngChunk('tEXt', data);
    }
    const body = enc.encode(text);
    const data = new Uint8Array(key.length + 5 + body.length);
    data.set(key, 0); // then: NUL, compression flag 0, method 0, empty language NUL, empty translated keyword NUL
    data.set(body, key.length + 5);
    return pngChunk('iTXt', data);
  }

  function isPng(b) {
    return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  }

  function embedPngText(png, m) {
    if (!isPng(png)) throw new Error('not a PNG');
    const entries = [
      ['parameters', buildParametersText(m)],
      ['Description', buildDescriptionText(m)],
      ['Comment', buildSummaryText(m)],
      ['Keywords', buildKeywords(m)],
      ['Software', GENERATOR],
    ];
    const drop = new Set(entries.map(e => e[0]));
    const chunks = entries.map(([k, v]) => pngTextChunk(k, v));
    // Walk existing chunks: insert after IHDR, drop older text chunks with the same keywords.
    const parts = [png.subarray(0, 8)];
    let p = 8, inserted = false;
    const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
    while (p + 12 <= png.length) {
      const len = dv.getUint32(p, false);
      const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
      const end = p + 12 + len;
      if (end > png.length) throw new Error('bad PNG chunk');
      let skip = false;
      if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        let z = p + 8;
        while (z < p + 8 + len && png[z] !== 0) z++;
        skip = drop.has(String.fromCharCode(...png.subarray(p + 8, z)));
      }
      if (!skip) parts.push(png.subarray(p, end));
      if (type === 'IHDR' && !inserted) { parts.push(...chunks); inserted = true; }
      p = end;
      if (type === 'IEND') break;
    }
    if (!inserted) throw new Error('PNG IHDR missing');
    const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
    let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
  }
  // ---------- MP4: moov/udta/meta/ilst items, no re-encoding ----------
  function readBoxes(b, start, end) {
    const out = [];
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = start;
    while (p + 8 <= end) {
      let size = dv.getUint32(p, false), header = 8;
      const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      if (size === 1) {
        if (p + 16 > end) break;
        size = dv.getUint32(p + 8, false) * 4294967296 + dv.getUint32(p + 12, false);
        header = 16;
      } else if (size === 0) size = end - p;
      if (size < header || p + size > end) break;
      out.push({ type, start: p, size, header, end: p + size });
      p += size;
    }
    return out;
  }

  function mp4Box(type, ...payloads) {
    const len = payloads.reduce((n, x) => n + x.length, 0);
    const out = new Uint8Array(8 + len);
    new DataView(out.buffer).setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let o = 8;
    for (const x of payloads) { out.set(x, o); o += x.length; }
    return out;
  }

  function concatBytes(list) {
    const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0));
    let o = 0;
    for (const x of list) { out.set(x, o); o += x.length; }
    return out;
  }

  // iTunes-style item: <name><data type=1 (UTF-8) locale=0 text></name>
  function ilstItem(name, text) {
    const t = new TextEncoder().encode(text);
    const data = new Uint8Array(8 + t.length);
    new DataView(data.buffer).setUint32(0, 1, false);
    data.set(t, 8);
    return mp4Box(name, mp4Box('data', data));
  }

  const boxType = (b, box) => b.subarray(box.start, box.end);

  function buildIlst(b, old, items) {
    const keep = [];
    if (old) {
      for (const it of readBoxes(b, old.start + old.header, old.end)) {
        if (!items.has(it.type)) keep.push(boxType(b, it));
      }
    }
    const add = [];
    for (const [k, v] of items) if (v) add.push(ilstItem(k, v));
    return mp4Box('ilst', ...keep, ...add);
  }

  function buildMeta(b, old, items) {
    const hdlrDefault = mp4Box('hdlr', new Uint8Array(8), new TextEncoder().encode('mdir'), new Uint8Array(13)); // handler mdir, 12 reserved bytes, empty name
    if (!old) return mp4Box('meta', new Uint8Array(4), hdlrDefault, buildIlst(b, null, items));
    // ISO meta is a FullBox (4-byte version/flags before children); QuickTime meta is not.
    const s = old.start + old.header;
    const isFull = !(b[s + 4] === 0x68 && b[s + 5] === 0x64 && b[s + 6] === 0x6c && b[s + 7] === 0x72);
    const childStart = s + (isFull ? 4 : 0);
    const kids = readBoxes(b, childStart, old.end);
    const parts = isFull ? [b.subarray(s, s + 4)] : [];
    let ilstDone = false, hdlrDone = false;
    for (const k of kids) {
      if (k.type === 'ilst') { parts.push(buildIlst(b, k, items)); ilstDone = true; }
      else { parts.push(boxType(b, k)); if (k.type === 'hdlr') hdlrDone = true; }
    }
    if (!hdlrDone) parts.unshift(hdlrDefault);
    if (!ilstDone) parts.push(buildIlst(b, null, items));
    return mp4Box('meta', ...parts);
  }

  function buildUdta(b, old, items) {
    if (!old) return mp4Box('udta', buildMeta(b, null, items));
    const parts = [];
    let done = false;
    for (const k of readBoxes(b, old.start + old.header, old.end)) {
      if (k.type === 'meta') { parts.push(buildMeta(b, k, items)); done = true; }
      else parts.push(boxType(b, k));
    }
    if (!done) parts.push(buildMeta(b, null, items));
    return mp4Box('udta', ...parts);
  }

  // Shift stco/co64 entries that point at or past `from` by `delta` (recursive through containers).
  function patchOffsets(b, start, end, from, delta) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (const box of readBoxes(b, start, end)) {
      if (box.type === 'stco' || box.type === 'co64') {
        const n = dv.getUint32(box.start + box.header + 4, false);
        const wide = box.type === 'co64';
        for (let i = 0; i < n; i++) {
          const p = box.start + box.header + 8 + i * (wide ? 8 : 4);
          if (p + (wide ? 8 : 4) > box.end) break;
          const v = wide ? dv.getUint32(p, false) * 4294967296 + dv.getUint32(p + 4, false) : dv.getUint32(p, false);
          if (v < from) continue;
          const nv = v + delta;
          if (wide) { dv.setUint32(p, Math.floor(nv / 4294967296), false); dv.setUint32(p + 4, nv >>> 0, false); }
          else {
            if (nv > 0xffffffff) throw new Error('stco overflow');
            dv.setUint32(p, nv, false);
          }
        }
      } else if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'udta'].includes(box.type)) {
        patchOffsets(b, box.start + box.header, box.end, from, delta);
      }
    }
  }

  function isMp4(b) {
    return b.length > 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  }

  function embedMp4Tags(mp4, m) {
    if (!isMp4(mp4)) throw new Error('not an MP4');
    const top = readBoxes(mp4, 0, mp4.length);
    const moov = top.find(x => x.type === 'moov');
    if (!moov) throw new Error('no moov box');
    if (top.some(x => x.type === 'moof')) throw new Error('fragmented MP4 not supported');
    if (moov.header !== 8) throw new Error('64-bit moov not supported');

    const items = new Map([
      ['\u00a9nam', shortTitle(m)],
      ['\u00a9cmt', buildParametersText(m)],
      ['desc', buildParametersText(m)],
      ['\u00a9too', GENERATOR],
      ['keyw', buildKeywords(m)],
    ]);

    const parts = [];
    let udtaDone = false;
    for (const k of readBoxes(mp4, moov.start + moov.header, moov.end)) {
      if (k.type === 'udta') { parts.push(buildUdta(mp4, k, items)); udtaDone = true; }
      else parts.push(boxType(mp4, k));
    }
    if (!udtaDone) parts.push(buildUdta(mp4, null, items));
    const newMoov = mp4Box('moov', ...parts);
    const delta = newMoov.length - moov.size;

    const out = concatBytes([mp4.subarray(0, moov.start), newMoov, mp4.subarray(moov.end)]);
    if (delta !== 0) {
      // Chunk offsets are absolute file offsets; anything after the old moov moves by delta.
      const newMoovEnd = moov.start + newMoov.length;
      patchOffsets(out, moov.start + 8, newMoovEnd, moov.end, delta);
    }
    return out;
  }
  // ---------- Put metadata into the downloaded bytes ----------
  function blobBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer().then(b => new Uint8Array(b));
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result));
      fr.onerror = () => reject(fr.error);
      fr.readAsArrayBuffer(blob);
    });
  }

  function jpegWithExif(jpeg, m) {
    const limitDetails = {
      positive: m.prompt, negative: '',
    };
    let limit = 20000;
    while (true) {
      const prompt = cut(limitDetails.positive, limit);
      const d = Object.assign({}, m, { prompt });
      const tiff = buildTiff({
        software: GENERATOR,
        description: cut(buildDescriptionText(d), limit + 500),
        summary: buildSummaryText(d),
        keywords: cut(buildKeywords(d), limit + 500),
        subject: buildSubject(d),
        parameters: buildParametersText(d),
      });
      if (tiff.length <= 60000 || limit === 0) {
        const app1 = new Uint8Array(4 + 6 + tiff.length);
        app1[0] = 0xff; app1[1] = 0xe1;
        const len = 2 + 6 + tiff.length;
        app1[2] = len >> 8; app1[3] = len & 0xff;
        app1.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
        app1.set(tiff, 10);
        return spliceExif(jpeg, app1);
      }
      limit = limit <= 200 ? 0 : Math.floor(limit / 2);
    }
  }

  function imageToJpeg(bytes, mime) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: mime || '' }));
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0);
        c.toBlob(b => b ? blobBytes(b).then(resolve, reject) : reject(new Error('JPEG encode failed')), 'image/jpeg', 0.95);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
      img.src = url;
    });
  }

  // Returns { bytes, ext } or null when the format is left unchanged.
  async function embedMetadata(bytes, ext, mime, m) {
    if (isJpeg(bytes)) return { bytes: jpegWithExif(bytes, m), ext: 'jpg', how: 'JPEG EXIF (lossless)' };
    if (isPng(bytes)) return { bytes: embedPngText(bytes, m), ext: 'png', how: 'PNG text chunks (lossless)' };
    if (isMp4(bytes)) return { bytes: embedMp4Tags(bytes, m), ext, how: 'MP4 ilst tags (lossless)' };
    if ((bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') || ext === 'webp') {
      // WebP: convert to JPG so the metadata uses the same EXIF layout as JPEG.
      const jpg = await imageToJpeg(bytes, 'image/webp');
      return { bytes: jpegWithExif(jpg, m), ext: 'jpg', how: 'WebP converted to JPEG q0.95 + EXIF' };
    }
    log('Metadata: unsupported format', ext, mime, '- saving unchanged');
    return null;
  }

  // Never throws: any metadata problem falls back to the original download.
  async function withMetadata(blob, url, el, ext) {
    try {
      const m = await resolveGeneration(url, el);
      if (!m) { log('Metadata: no prompt found, saving unchanged');
        return { blob, ext, tagged: false };
      }
      const bytes = await blobBytes(blob);
      const res = await embedMetadata(bytes, ext, blob.type, m);
      if (!res) return { blob, ext, tagged: false };
      log('Metadata written:', res.how, bytes.length, '->', res.bytes.length, 'bytes');
      const type = res.ext === 'jpg' ? 'image/jpeg' : res.ext === 'png' ? 'image/png' : (blob.type || 'video/mp4');
      return { blob: new Blob([res.bytes], { type }), ext: res.ext, tagged: true };
    } catch (e) {
      log('Metadata failed, saving unchanged:', e && e.message);
      return { blob, ext, tagged: false };
    }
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
    fetchBlob(url).then(async blob => {
      const tagged = await withMetadata(blob, url, el, extFor(url, el, blob.type));
      blob = tagged.blob;
      const name = baseName(url) + '.' + tagged.ext;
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

  function start() {
    new MutationObserver(muts => {
      if (muts.every(m => isOurs(m.target) || (Array.from(m.addedNodes).concat(Array.from(m.removedNodes)).every(isOurs)))) return;
      schedule(1000);
    }).observe(document.body, { childList: true, subtree: true });
    setInterval(tick, 2500);
    tick();
    log('Loaded v' + VERSION);
  }

  installCapture();
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });

  // For offline verification in Node only.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { captureText, genRecords, recordFrom, candidateIds, buildParametersText, buildSummaryText, buildDescriptionText, buildKeywords, buildSubject, buildTiff, jpegWithExif, spliceExif, embedPngText, embedMp4Tags, embedMetadata, isJpeg, isPng };
  }
})();
