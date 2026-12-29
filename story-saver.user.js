// ==UserScript==
// @name         zz. Story Saver (FurAffinity + GayKinkStories)
// @namespace    http://tampermonkey.net/
// @version      1.8
// @description  Makes story text copyable on FurAffinity and Gay Kinky Stories, saves stories as <Title>.docx, and sorts Gay Kinky Stories search results newest first.
// @author       Ficot184
// @match        https://www.furaffinity.net/view/*
// @match        https://furaffinity.net/view/*
// @match        https://www.gaykinkystories.com/*
// @match        https://gaykinkystories.com/*
// @match        https://www.gaykinkystories.net/*
// @match        https://gaykinkystories.net/*
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @connect      d.furaffinity.net
// @connect      furaffinity.net
// @connect      www.furaffinity.net
// @connect      gaykinkystories.com
// @connect      www.gaykinkystories.com
// @connect      gaykinkystories.net
// @connect      www.gaykinkystories.net
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/story-saver.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/story-saver.user.js
// ==/UserScript==

(function () {
  'use strict';

  const TAG = '[StorySaver]';
  const log = (...a) => console.log(TAG, ...a);
  const warn = (...a) => console.warn(TAG, ...a);
  const BTN_ID = 'storysaver-btn';
  const SERIES_BTN_ID = 'storysaver-series-btn';

  const HOST = location.hostname.replace(/^www\./, '');
  const SITE = /(^|\.)furaffinity\.net$/.test(HOST) ? 'fa'
    : /(^|\.)gaykinkystories\.(com|net)$/.test(HOST) ? 'gks' : null;
  if (!SITE) return;
  log('site =', SITE, location.href);

  // ---------------------------------------------------------------- utils
  const clean = (s) => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t\f\v]+/g, ' ').trim();

  function decodeEntities(s) {
    if (!/&[#a-zA-Z0-9]+;/.test(s)) return s;
    const ta = document.createElement('textarea');
    ta.innerHTML = s;
    return ta.value;
  }

  function sanitizeFilename(title) {
    let n = String(title || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
    n = n.replace(/^[.\s]+|[.\s]+$/g, '');
    if (n.length > 150) n = n.slice(0, 150).trim();
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = '_' + n;
    return n || 'story';
  }

  function decodeTextBytes(buf) {
    const u8 = new Uint8Array(buf);
    if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return new TextDecoder('utf-8').decode(u8.subarray(3));
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch (_) { return new TextDecoder('windows-1252').decode(u8); }
  }

  // Split plain text into paragraphs. Blank lines separate paragraphs; single
  // newlines inside a block are paragraph breaks when the file uses one line
  // per paragraph (common for FA .txt stories).
  function textToParagraphs(text) {
    text = String(text || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    const blocks = text.split(/\n[ \t]*\n+/);
    const out = [];
    const nonEmptyBlocks = blocks.filter(b => b.trim()).length;
    const totalLines = text.split('\n').filter(l => l.trim()).length;
    const oneLinePerParagraph = nonEmptyBlocks <= Math.max(1, totalLines * 0.34);
    for (const b of blocks) {
      const lines = b.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim());
      if (oneLinePerParagraph) {
        for (const l of lines) if (l) out.push(l);
      } else {
        const joined = lines.filter(Boolean).join(' ').trim();
        if (joined) out.push(joined);
      }
    }
    return out;
  }

  const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TR', 'SECTION', 'ARTICLE', 'DD', 'DT', 'FIGURE', 'FIGCAPTION', 'UL', 'OL', 'TABLE', 'HR']);
  const SKIP_SELECTOR = 'script,style,noscript,nav,header,footer,form,button,iframe,ins.jsAdSlot,ins.adsbygoogle,svg,.header-anchor,.text-fadeout-hint,.safeModeTextHiddenBtn,.submission-ads,.leaderboardAd,.sidebarAds,[class*="comment"],[id*="comment"],[class*="-ads"],[aria-hidden="true"]';

  // Convert an HTML element to paragraphs (array of strings).
  function htmlToParagraphs(root) {
    if (!root) return [];
    const paras = [];
    let cur = '';
    const flush = () => { const t = clean(cur); if (t) paras.push(t); cur = ''; };
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) { cur += node.nodeValue.replace(/\s+/g, ' '); return; }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      if (el !== root && el.matches && el.matches(SKIP_SELECTOR)) return;
      if (el.tagName === 'BR') {
        const next = el.nextSibling;
        if (next && next.nodeType === Node.ELEMENT_NODE && next.tagName === 'BR') { flush(); return; }
        if (!cur.trim()) return;
        cur += '\n';
        return;
      }
      if (el.tagName === 'HR') { flush(); paras.push('* * *'); return; }
      const block = BLOCK_TAGS.has(el.tagName);
      if (block) flush();
      if (el.tagName === 'PRE') {
        for (const l of el.textContent.split('\n')) { const t = clean(l); if (t) paras.push(t); }
        return;
      }
      for (const c of el.childNodes) walk(c);
      if (block) flush();
    };
    walk(root);
    flush();
    const out = [];
    for (const p of paras) for (const part of p.split('\n')) { const t = clean(part); if (t) out.push(t); }
    return out;
  }

  // ---------------------------------------------------------------- ZIP (STORE) + DOCX
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zipStore(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const dosTime = 0, dosDate = 0x2821; // 2000-01-01
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true); // UTF-8 names
      lh.setUint16(8, 0, true); // STORE
      lh.setUint16(10, dosTime, true);
      lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);

      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    let cdSize = 0;
    for (const c of central) cdSize += c.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
  }

  const xmlEsc = (s) => String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Shared by generated docx files and patched original docx files.
  const storyDescription = (author, url) => 'Artist: ' + (author || 'unknown') + '\nURL: ' + (url || location.href);

  function wPara(text, style) {
    const pPr = style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : '';
    return '<w:p>' + pPr + '<w:r><w:t xml:space="preserve">' + xmlEsc(text) + '</w:t></w:r></w:p>';
  }

  // story = { title, author, paragraphs: [..], chapters?: [{ title, paragraphs }] }
  function buildDocx(story) {
    const body = [];
    body.push(wPara(story.title, 'Title'));
    if (story.author) body.push(wPara('by ' + story.author));
    body.push('<w:p/>');
    for (const p of story.paragraphs || []) body.push(wPara(p));
    for (const ch of story.chapters || []) {
      body.push('<w:p/>');
      body.push(wPara(ch.title, 'Heading1'));
      body.push('<w:p/>');
      for (const p of ch.paragraphs) body.push(wPara(p));
    }
    const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body.join('') +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>';
    const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="52"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>' +
      '</w:styles>';
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '</Types>';
    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '</Relationships>';
    const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const core = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + xmlEsc(story.title) + '</dc:title>' +
      '<dc:creator>' + xmlEsc(story.author || '') + '</dc:creator>' +
      // Description (Explorer: Comments/Subject) holds the artist and source URL; kept out of the body so Narration doesn't read it aloud.
      '<dc:description>' + xmlEsc(storyDescription(story.author, story.url)) + '</dc:description>' +
      '<cp:lastModifiedBy>' + xmlEsc(story.author || '') + '</cp:lastModifiedBy>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created>' +
      '<dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified>' +
      '</cp:coreProperties>';
    return zipStore([
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rels },
      { name: 'word/document.xml', data: documentXml },
      { name: 'word/_rels/document.xml.rels', data: docRels },
      { name: 'word/styles.xml', data: stylesXml },
      { name: 'docProps/core.xml', data: core },
    ]);
  }

  // ---------------------------------------------------------------- ZIP reader (for docx/odt sources)
  async function inflateRaw(u8, format = 'deflate-raw') {
    const ds = new DecompressionStream(format);
    const stream = new Blob([u8]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzipEntries(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const cmtLen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      entries[name] = { method, csize, lho };
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return {
      names: Object.keys(entries),
      has: (n) => !!entries[n],
      async read(n) {
        const e = entries[n];
        if (!e) return null;
        const nameLen = dv.getUint16(e.lho + 26, true);
        const extraLen = dv.getUint16(e.lho + 28, true);
        const start = e.lho + 30 + nameLen + extraLen;
        const data = u8.subarray(start, start + e.csize);
        if (e.method === 0) return data;
        if (e.method === 8) return inflateRaw(data);
        throw new Error('unsupported zip method ' + e.method);
      }
    };
  }

  async function docxToParagraphs(buf) {
    const zip = await unzipEntries(buf);
    const xmlBytes = await zip.read('word/document.xml');
    if (!xmlBytes) throw new Error('word/document.xml missing');
    const doc = new DOMParser().parseFromString(new TextDecoder('utf-8').decode(xmlBytes), 'application/xml');
    const out = [];
    for (const p of doc.getElementsByTagNameNS('*', 'p')) {
      let t = '';
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.nodeType !== 1) continue;
          const ln = c.localName;
          if (ln === 't') t += c.textContent;
          else if (ln === 'tab') t += ' ';
          else if (ln === 'br' || ln === 'cr') t += '\n';
          else if (ln === 'del' || ln === 'instrText') continue;
          else walk(c);
        }
      };
      walk(p);
      for (const part of t.split('\n')) { const c = clean(part); if (c) out.push(c); }
    }
    return out;
  }

  async function odtToParagraphs(buf) {
    const zip = await unzipEntries(buf);
    const xmlBytes = await zip.read('content.xml');
    if (!xmlBytes) throw new Error('content.xml missing');
    const doc = new DOMParser().parseFromString(new TextDecoder('utf-8').decode(xmlBytes), 'application/xml');
    const out = [];
    // Preserve ODT paragraphs and headings in their original document order.
    const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.localName === 'p' || n.localName === 'h') {
        const c = clean(n.textContent);
        if (c) out.push(c);
      }
    }
    return out;
  }

  function rtfToParagraphs(rtf) {
    const s = String(rtf || '');
    const dropDest = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|headerl|headerr|footerl|footerr|footnote|annotation)$/;
    let out = '';
    let i = 0;
    const stack = [];
    let skip = false;
    let ucSkip = 1;
    const decoder = new TextDecoder('windows-1252'); // Reuse one decoder for all escaped RTF bytes.
    const byte = new Uint8Array(1);
    const cp = (b) => { byte[0] = b; return decoder.decode(byte); };
    const special = { emdash: '\u2014', endash: '\u2013', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', bullet: '\u2022' };
    while (i < s.length) {
      const ch = s[i];
      if (ch === '{') { stack.push({ skip, ucSkip }); i++; continue; }
      if (ch === '}') { const st = stack.pop(); if (st) { skip = st.skip; ucSkip = st.ucSkip; } i++; continue; }
      if (ch === '\\') {
        const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(s.slice(i, i + 40));
        if (m) {
          const word = m[1];
          const arg = m[2] != null ? parseInt(m[2], 10) : null;
          i += m[0].length;
          if (word === 'par' || word === 'line' || word === 'sect') { if (!skip) out += '\n\n'; }
          else if (word === 'tab') { if (!skip) out += ' '; }
          else if (word === 'u' && arg != null) {
            if (!skip) out += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
            let k = ucSkip;
            while (k > 0 && i < s.length) {
              if (s[i] === '\\' && s[i + 1] === "'") { i += 4; k--; }
              else if (s[i] === '{' || s[i] === '}') break;
              else { i++; k--; }
            }
          } else if (word === 'uc' && arg != null) ucSkip = arg;
          else if (dropDest.test(word)) skip = true;
          else if (special[word] && !skip) out += special[word];
          continue;
        }
        const c2 = s[i + 1];
        if (c2 === "'") {
          const b = parseInt(s.slice(i + 2, i + 4), 16);
          if (!skip && !isNaN(b)) out += cp(b);
          i += 4; continue;
        }
        if (c2 === '*') { skip = true; i += 2; continue; }
        if (c2 === '\\' || c2 === '{' || c2 === '}') { if (!skip) out += c2; i += 2; continue; }
        if (c2 === '~') { if (!skip) out += ' '; i += 2; continue; }
        if (c2 === '\n' || c2 === '\r') { if (!skip) out += '\n\n'; i += 2; continue; }
        i += 2; continue;
      }
      if (ch === '\r' || ch === '\n') { i++; continue; }
      if (!skip) out += ch;
      i++;
    }
    return textToParagraphs(out);
  }

  // Basic PDF text extraction (FlateDecode streams, Tj/TJ operators). Returns [] if nothing usable.
  async function pdfToParagraphs(buf) {
    const u8 = new Uint8Array(buf);
    const latin = new TextDecoder('latin1').decode(u8);
    const pieces = [];
    const re = /stream\r?\n/g;
    let m;
    while ((m = re.exec(latin))) {
      const start = m.index + m[0].length;
      const end = latin.indexOf('endstream', start);
      if (end < 0) break;
      const dictStart = latin.lastIndexOf('<<', m.index);
      const dict = latin.slice(Math.max(0, dictStart), m.index);
      let data = u8.subarray(start, end);
      re.lastIndex = end;
      if (/\/FlateDecode/.test(dict)) {
        try {
          data = await inflateRaw(data, 'deflate');
        } catch (_) { continue; }
      } else if (/\/Filter/.test(dict)) continue;
      const txt = new TextDecoder('latin1').decode(data);
      if (/\bBT\b/.test(txt) && /(Tj|TJ)\b/.test(txt)) pieces.push(txt);
    }
    const decodePdfString = (raw) => {
      let o = '';
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (c !== '\\') { o += c; continue; }
        const n = raw[++i];
        if (n === 'n') o += '\n';
        else if (n === 'r' || n === 't') o += ' ';
        else if (n === 'b' || n === 'f') o += '';
        else if (/[0-7]/.test(n)) {
          let oct = n;
          while (oct.length < 3 && /[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
          o += String.fromCharCode(parseInt(oct, 8));
        } else if (n === '\n') { /* line continuation */ }
        else o += n;
      }
      if (o.charCodeAt(0) === 0xfe && o.charCodeAt(1) === 0xff) {
        let t = '';
        for (let k = 2; k + 1 < o.length; k += 2) t += String.fromCharCode((o.charCodeAt(k) << 8) | o.charCodeAt(k + 1));
        return t;
      }
      return new TextDecoder('windows-1252').decode(Uint8Array.from(o, (c) => c.charCodeAt(0) & 0xff));
    };
    let text = '';
    for (const content of pieces) {
      const bt = /BT([\s\S]*?)ET/g;
      let b;
      while ((b = bt.exec(content))) {
        const block = b[1];
        const tok = /\((?:\\.|[^\\)])*\)|\[(?:\((?:\\.|[^\\)])*\)|[^\]])*\]|\bT\*|\bTd\b|\bTD\b/g;
        let t;
        let line = '';
        while ((t = tok.exec(block))) {
          const v = t[0];
          if (v === 'T*' || v === 'Td' || v === 'TD') { if (line.trim()) text += line + '\n'; line = ''; continue; }
          if (v[0] === '(') line += decodePdfString(v.slice(1, -1));
          else {
            const inner = /\((?:\\.|[^\\)])*\)|(-?\d+(?:\.\d+)?)/g;
            let q;
            while ((q = inner.exec(v))) {
              if (q[1] != null) { if (parseFloat(q[1]) < -180) line += ' '; }
              else line += decodePdfString(q[0].slice(1, -1));
            }
          }
        }
        if (line.trim()) text += line + '\n';
        text += '\n';
      }
    }
    const paras = textToParagraphs(text);
    const letters = paras.join('').replace(/[^\p{L}]/gu, '').length;
    if (letters < 50) return [];
    return paras;
  }

  // ---------------------------------------------------------------- network / saving
  function gmGet(url, responseType) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        responseType: responseType || 'arraybuffer',
        timeout: 60000,
        onload: (r) => {
          if (r.status >= 200 && r.status < 300) resolve(r);
          else reject(new Error('HTTP ' + r.status + ' for ' + url));
        },
        onerror: () => reject(new Error('network error for ' + url)),
        ontimeout: () => reject(new Error('timeout for ' + url)),
      });
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  function saveAnchor(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    log('saved via anchor download:', name);
    return 'anchor';
  }

  async function saveBlob(blob, filename) {
    // Save flat into the browser's default download folder; Narration picks it up from there.
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    const name = filename;
    let result;
    // DOCX is not on Tampermonkey's default whitelist, so download it directly.
    if (ext !== 'docx' && typeof GM_download === 'function') {
      try {
        const url = await blobToDataUrl(blob);
        await new Promise((resolve, reject) => {
          GM_download({
            url, name, conflictAction: 'uniquify', saveAs: false,
            onload: resolve,
            onerror: (e) => reject(new Error('GM_download error ' + JSON.stringify(e))),
            ontimeout: () => reject(new Error('GM_download timeout')),
          });
        });
        log('saved via GM_download:', name);
        result = 'gm';
      } catch (e) {
        warn('GM_download failed, falling back to anchor download:', e);
      }
    }
    if (!result) result = saveAnchor(blob, name);
    log('download started for', filename, '(default browser download folder)');
    return result;
  }

  // ---------------------------------------------------------------- copy unlock
  function installCopyUnlock() {
    const css = document.createElement('style');
    css.id = 'storysaver-copy-css';
    css.textContent = [
      'body, body *:not(input):not(textarea):not(select) { -webkit-user-select: text !important; -moz-user-select: text !important; -ms-user-select: text !important; user-select: text !important; }',
      'img, video, button, .storysaver-btn { -webkit-user-select: none !important; user-select: none !important; }',
      '.storysaver-btn { display:inline-block; margin:6px 6px 6px 0; padding:4px 10px; font-size:14px; cursor:pointer; border:1px solid #888; border-radius:6px; background:#2d6cdf; color:#fff; vertical-align:middle; }',
      '.storysaver-btn[disabled] { opacity:.6; cursor:wait; }',
      '.storysaver-wrap { display:block; margin:4px 0; }',
    ].join('\n');
    (document.head || document.documentElement || document).appendChild(css);

    const isEditable = (t) => {
      if (t && t.nodeType !== 1) t = t.parentElement;
      if (!t || !t.closest) return false;
      return !!t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
    };
    for (const type of ['copy', 'cut', 'selectstart', 'contextmenu']) {
      window.addEventListener(type, (e) => {
        if (isEditable(e.target)) return;
        e.stopImmediatePropagation();
      }, true);
    }
    for (const prop of ['oncopy', 'oncut', 'onselectstart', 'oncontextmenu']) {
      try { document[prop] = null; if (document.body) document.body[prop] = null; } catch (_) {}
    }
    log('copy unlock installed');
  }

  // ---------------------------------------------------------------- FurAffinity
  function faTitle() {
    const el = document.querySelector('.submission-title h2, .submission-title');
    if (el && clean(el.textContent)) { log('FA title selector matched'); return clean(el.textContent); }
    const m = /^(.*?)\s+by\s+.*?\s+--\s+Fur Affinity/i.exec(document.title);
    log('FA title from document.title');
    return clean(m ? m[1] : document.title);
  }
  function faAuthor() {
    const el = document.querySelector('.submission-description-artist .c-usernameBlockSimple__displayName, .submission-description-artist a[href^="/user/"] span[title]');
    if (el && clean(el.textContent)) { log('FA author selector matched'); return clean(el.textContent); }
    const links = [...document.querySelectorAll('.submission-description-artist a[href^="/user/"]')].filter(a => clean(a.textContent));
    if (links.length) return clean(links[0].textContent);
    const m = /\sby\s+(.*?)\s+--\s+Fur Affinity/i.exec(document.title);
    return m ? clean(m[1]) : '';
  }
  function faCategory() {
    const stats = document.querySelector('.submission-content-stats');
    if (!stats) return '';
    const groups = [...stats.children].map(g => [...g.children].map(s => clean(s.textContent)));
    if (groups.length >= 2) {
      const idx = groups[0].indexOf('Category');
      if (idx >= 0) return groups[1][idx] || '';
    }
    return '';
  }
  function faDownloadUrl() {
    const links = [...document.querySelectorAll('.submission-controls-upper a, .submission-controls-lower a, a.button')];
    for (const a of links) {
      if (/^\s*download\s*$/i.test(a.textContent) && a.getAttribute('href')) { log('FA Download link matched:', a.href); return a.href; }
    }
    const any = [...document.querySelectorAll('a[href*="d.furaffinity.net"]')].find(a => /download/i.test(a.textContent));
    if (any) { log('FA Download link matched (fallback):', any.href); return any.href; }
    log('FA no Download link found');
    return null;
  }
  function faDescriptionParagraphs() {
    const d = document.querySelector('.submission-description-text, .submission-description .section-body');
    log('FA description selector matched:', !!d);
    return htmlToParagraphs(d);
  }
  function extOf(url) {
    const path = String(url).split(/[?#]/)[0];
    const m = /\.([a-z0-9]+)$/i.exec(path);
    return m ? m[1].toLowerCase() : '';
  }

  // returns { paragraphs } or { original: Blob, ext } or null
  async function faAttachment(url) {
    const ext = extOf(url);
    log('FA attachment extension =', ext || '(none)');
    if (!/^(txt|rtf|doc|docx|pdf|odt|html?)$/.test(ext)) return null;
    const r = await gmGet(url, 'arraybuffer');
    const buf = r.response;
    if (ext === 'docx') return { original: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), buf, ext };
    if (ext === 'txt') return { paragraphs: textToParagraphs(decodeTextBytes(buf)) };
    if (ext === 'rtf') return { paragraphs: rtfToParagraphs(decodeTextBytes(buf)) };
    if (ext === 'odt') return { paragraphs: await odtToParagraphs(buf) };
    if (ext === 'htm' || ext === 'html') {
      const doc = new DOMParser().parseFromString(decodeTextBytes(buf), 'text/html');
      return { paragraphs: htmlToParagraphs(doc.body) };
    }
    if (ext === 'pdf') {
      let paras = [];
      try { paras = await pdfToParagraphs(buf); } catch (e) { warn('PDF extraction failed:', e); }
      if (paras.length) return { paragraphs: paras };
      return { original: new Blob([buf], { type: 'application/pdf' }), ext };
    }
    if (ext === 'doc') return { original: new Blob([buf], { type: 'application/msword' }), ext };
    return null;
  }

  // Writes artist + URL into an existing docx's core properties (Explorer: Comments), keeping the document itself untouched.
  async function addDocxDescription(buf, author) {
    const zip = await unzipEntries(buf);
    const dec = new TextDecoder();
    const desc = '<dc:description>' + xmlEsc(storyDescription(author)) + '</dc:description>';
    const CORE = 'docProps/core.xml';
    const files = [];
    for (const name of zip.names) {
      if (name.endsWith('/')) continue;
      files.push({ name, data: await zip.read(name) });
    }
    const get = (n) => files.find(f => f.name === n);
    const core = get(CORE);
    if (core) {
      let xml = dec.decode(core.data);
      if (!/xmlns:dc=/.test(xml)) xml = xml.replace(/<cp:coreProperties\b/, '<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"');
      xml = /<dc:description\b[\s\S]*?(<\/dc:description>|\/>)/.test(xml)
        ? xml.replace(/<dc:description\b[\s\S]*?(<\/dc:description>|\/>)/, desc)
        : xml.replace(/<\/cp:coreProperties>/, desc + '</cp:coreProperties>');
      core.data = xml;
    } else {
      files.push({ name: CORE, data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' + desc + '</cp:coreProperties>' });
      const ct = get('[Content_Types].xml');
      if (ct) ct.data = dec.decode(ct.data).replace('</Types>', '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>');
      const rels = get('_rels/.rels');
      if (rels) rels.data = dec.decode(rels.data).replace('</Relationships>', '<Relationship Id="rIdStorySaverCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
    }
    log('FA original docx description set');
    return zipStore(files);
  }

  async function saveFA() {
    const title = faTitle();
    const author = faAuthor();
    log('FA title =', title, '| author =', author, '| category =', faCategory());
    const base = sanitizeFilename(title);
    const dl = faDownloadUrl();
    let result = null;
    if (dl) {
      try { result = await faAttachment(dl); }
      catch (e) { warn('FA attachment fetch failed:', e); }
    }
    if (result && result.original) {
      let blob = result.original;
      if (result.ext === 'docx') {
        try { blob = await addDocxDescription(result.buf, author); }
        catch (e) { warn('Could not add description to original docx, saving unchanged:', e); }
      }
      await saveBlob(blob, base + '.' + result.ext);
      return 'Saved ' + base + '.' + result.ext + (result.ext === 'docx' ? ' (original)' : ' (original file, could not convert)');
    }
    let paragraphs = result && result.paragraphs && result.paragraphs.length ? result.paragraphs : null;
    if (paragraphs) log('FA using attachment text, paragraphs =', paragraphs.length);
    else {
      paragraphs = faDescriptionParagraphs();
      log('FA using description text, paragraphs =', paragraphs.length);
    }
    if (!paragraphs.length) throw new Error('no story text found');
    await saveBlob(buildDocx({ title, author, paragraphs }), base + '.docx');
    return 'Saved ' + base + '.docx';
  }

  // ---------------------------------------------------------------- Gay Kinky Stories
  function gksTitle(doc) {
    doc = doc || document;
    const el = doc.querySelector('.storyData-name') || doc.querySelector('.pageTitle h1');
    if (el && clean(el.textContent)) return clean(el.textContent);
    return clean((doc.title || '').replace(/^'|'$/g, ''));
  }
  function gksAuthor(doc) {
    const spans = [...(doc || document).querySelectorAll('span.storyData-authorName')];
    const el = spans.find(s => clean(s.textContent));
    return el ? clean(el.textContent) : '';
  }
  function gksSeriesName(doc) {
    const el = (doc || document).querySelector('.storyData-seriesName');
    return el ? clean(el.textContent) : '';
  }

  // Fallback: the story text is delivered as a JS template literal in showStoryScripts({... storyText: `...`})
  function gksMarkdownFromScripts(doc) {
    for (const s of (doc || document).querySelectorAll('script')) {
      const src = s.textContent;
      if (src.indexOf('showStoryScripts') < 0) continue;
      const k = src.indexOf('storyText:');
      if (k < 0) continue;
      let i = src.indexOf('`', k);
      if (i < 0 || i - k > 20) continue;
      let out = '';
      for (i++; i < src.length; i++) {
        const c = src[i];
        if (c === '\\') { const n = src[i + 1]; out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '' : n; i++; continue; }
        if (c === '`') break;
        out += c;
      }
      return out;
    }
    return '';
  }

  function markdownToParagraphs(md) {
    md = String(md || '').replace(/\r\n?/g, '\n');
    const out = [];
    for (const b of md.split(/\n[ \t]*\n+/)) {
      for (const line of b.split('\n').map(l => l.trim()).filter(Boolean)) {
        let t = line;
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { out.push('* * *'); continue; }
        t = t.replace(/^#{1,6}\s*/, '').replace(/\s+#+$/, '');
        t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
        t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
        t = t.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/(\*|_)(.*?)\1/g, '$2');
        t = t.replace(/^\s*>\s?/, '').replace(/^\s*[-*+]\s+/, '');
        t = decodeEntities(t.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''));
        t = clean(t.replace(/\\([\\`*_{}\[\]()#+\-.!])/g, '$1'));
        if (t) out.push(t);
      }
    }
    return out;
  }

  function gksParagraphs(doc) {
    doc = doc || document;
    const el = doc.querySelector('#story .storyData-text') || doc.querySelector('.storyData-text');
    let paras = el ? htmlToParagraphs(el) : [];
    const hidden = !!doc.querySelector('.safeModeTextHiddenBtn, .text-fadeout');
    if (paras.length) { log('GKS .storyData-text matched, paragraphs =', paras.length, '| safe-mode hidden =', hidden); return { paragraphs: paras, hidden }; }
    paras = markdownToParagraphs(gksMarkdownFromScripts(doc));
    log('GKS fallback storyText in showStoryScripts, paragraphs =', paras.length);
    return { paragraphs: paras, hidden };
  }

  // Chapter navigation: .chapterButtonContainer (previous block first, next block last)
  function gksChapterNav(doc) {
    doc = doc || document;
    const containers = [...doc.querySelectorAll('.chapterLineContainer .chapterButtonContainer')];
    if (!containers.length) return null;
    const link = (c) => {
      const a = c && c.querySelector('a[href*="/story/show/"]');
      return a ? a.getAttribute('href') : null;
    };
    const prev = link(containers[0]);
    const next = containers.length > 1 ? link(containers[containers.length - 1]) : null;
    return { prev, next };
  }

  async function saveGKS() {
    const title = gksTitle();
    const author = gksAuthor();
    const { paragraphs, hidden } = gksParagraphs(document);
    log('GKS title =', title, '| author =', author, '| safe-mode hidden =', hidden);
    if (!paragraphs.length) throw new Error(hidden ? 'story text hidden (Safe Mode / login required)' : 'no story text found');
    const base = sanitizeFilename(title);
    await saveBlob(buildDocx({ title, author, paragraphs }), base + '.docx');
    return 'Saved ' + base + '.docx' + (hidden ? ' (text partly hidden by Safe Mode)' : '');
  }

  async function fetchGksDoc(href) {
    const url = new URL(href, location.href).href;
    const r = await gmGet(url, 'text');
    const html = typeof r.response === 'string' ? r.response : r.responseText;
    return new DOMParser().parseFromString(html, 'text/html');
  }

  async function saveGKSSeries(btn) {
    const series = gksSeriesName() || gksTitle();
    const author = gksAuthor();
    let doc = document;
    let firstPath = location.pathname;
    const seenBack = new Set([location.pathname]);
    // Keep extracted chapters, not full documents, so preceding chapters are fetched only once.
    const cache = new Map();
    const pathOf = href => new URL(href, location.href).pathname;
    function remember(path, d) {
      const { paragraphs } = gksParagraphs(d);
      const nav = gksChapterNav(d);
      const chapter = {
        title: gksTitle(d),
        paragraphs,
        next: nav && nav.next ? pathOf(nav.next) : null
      };
      cache.set(path, chapter);
      return chapter;
    }

    for (let guard = 0; guard < 300; guard++) {
      const nav = gksChapterNav(doc);
      if (!nav || !nav.prev) break;
      const p = pathOf(nav.prev);
      if (seenBack.has(p)) break;
      seenBack.add(p);
      firstPath = p;
      btn.textContent = '\u23f3 Finding first chapter\u2026';
      doc = await fetchGksDoc(p);
      remember(p, doc);
    }

    const chapters = [];
    const seen = new Set();
    let path = firstPath;
    if (firstPath === location.pathname) remember(firstPath, document);
    while (path && chapters.length < 300) {
      if (seen.has(path)) break;
      seen.add(path);
      const chapter = cache.get(path) || remember(path, await fetchGksDoc(path));
      chapters.push({ title: chapter.title || ('Chapter ' + (chapters.length + 1)), paragraphs: chapter.paragraphs });
      cache.delete(path);
      btn.textContent = '\u23f3 Chapter ' + chapters.length + '\u2026';
      log('GKS series chapter', chapters.length, path, 'paragraphs =', chapter.paragraphs.length);
      path = chapter.next;
    }
    if (!chapters.length) throw new Error('no chapters found');
    const base = sanitizeFilename(series);
    await saveBlob(buildDocx({ title: series, author, paragraphs: [], chapters }), base + '.docx');
    return 'Saved ' + base + '.docx (' + chapters.length + ' chapters)';
  }

  // ---------------------------------------------------------------- UI
  function makeButton(id, label, handler) {
    const b = document.createElement('button');
    b.id = id;
    b.type = 'button';
    b.className = 'storysaver-btn';
    b.textContent = label;
    b.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (b.disabled) return;
      b.disabled = true;
      b.textContent = '\u23f3 Saving\u2026';
      try {
        const msg = await handler(b);
        b.textContent = '\u2705 ' + msg;
      } catch (err) {
        warn('save failed:', err);
        b.textContent = '\u274c ' + (err && err.message ? err.message : 'save failed');
      } finally {
        setTimeout(() => { b.textContent = label; b.disabled = false; }, 6000);
      }
    });
    return b;
  }

  let lastFALog = '';
  function faShouldShow() {
    if (!/\/view\/\d+/.test(location.pathname)) return false;
    const cat = faCategory();
    const dl = faDownloadUrl();
    const ext = dl ? extOf(dl) : '';
    const isDoc = /^(txt|rtf|doc|docx|pdf|odt)$/.test(ext);
    const show = /stor/i.test(cat) || isDoc;
    const message = 'FA category = ' + JSON.stringify(cat) + ' | download ext = ' + (ext || '(none)') + ' | show button = ' + show;
    if (message !== lastFALog) { lastFALog = message; log(message); }
    return show;
  }

  function ensureButtons() {
    if (SITE === 'fa') {
      if (document.getElementById(BTN_ID)) return;
      const titleEl = document.querySelector('.submission-title');
      if (!titleEl || !faShouldShow()) return;
      const wrap = document.createElement('div');
      wrap.className = 'storysaver-wrap';
      wrap.appendChild(makeButton(BTN_ID, '\ud83d\udcbe Save story', saveFA));
      titleEl.insertAdjacentElement('afterend', wrap);
      log('FA button added after .submission-title');
    } else if (SITE === 'gks') {
      if (!/\/story\/show\/\d+/.test(location.pathname)) return;
      const titleEl = document.querySelector('.pageTitle');
      if (!titleEl) return;
      if (!document.getElementById(BTN_ID)) {
        const wrap = document.createElement('div');
        wrap.className = 'storysaver-wrap';
        wrap.style.textAlign = 'center';
        wrap.appendChild(makeButton(BTN_ID, '\ud83d\udcbe Save story', saveGKS));
        if (gksChapterNav(document)) {
          wrap.appendChild(makeButton(SERIES_BTN_ID, '\ud83d\udcbe Save full series', saveGKSSeries));
          log('GKS chapter navigation found; series button added');
        }
        titleEl.insertAdjacentElement('afterend', wrap);
        log('GKS button added after .pageTitle');
      } else if (gksChapterNav(document) && !document.getElementById(SERIES_BTN_ID)) {
        document.getElementById(BTN_ID).insertAdjacentElement('afterend', makeButton(SERIES_BTN_ID, '\ud83d\udcbe Save full series', saveGKSSeries));
      }
    }
  }

  function installFloatCss() {
    if (document.getElementById('storysaver-float-css')) return;
    const st = document.createElement('style');
    st.id = 'storysaver-float-css';
    st.textContent = '.storysaver-wrap{position:fixed !important;right:20px !important;top:80px !important;bottom:auto !important;left:auto !important;z-index:2147483646 !important;display:flex !important;flex-direction:column !important;gap:6px !important;margin:0 !important;transform:none !important;text-align:right !important;}' +
      '.storysaver-wrap .storysaver-btn{box-shadow:0 2px 10px rgba(0,0,0,.45) !important;}';
    (document.head || document.documentElement).appendChild(st);
  }

  // ---------------------------------------------------------------- GKS search sorting
  const GKS_STORY_LISTS = /^\/(?:story\/(?:search|index)|author\/show\/[^/]+)\/?$/;
  const GKS_SERIES_LISTS = /^\/(?:series\/(?:index|listCommunitySeries)|user\/listSeries\/[^/]+)\/?$/;
  const GKS_SORT_GUARD = 'storysaver-sort-redirect';
  let lastGksSortUrl = null;
  let lastGksSortRedirect = null;

  function autoSortGks() {
    if (SITE !== 'gks') return false;
    const current = location.origin + location.pathname + location.search;
    if (current === lastGksSortUrl) return false;
    lastGksSortUrl = current;

    const url = new URL(location.href);
    const sort = GKS_STORY_LISTS.test(url.pathname) ? 'publishDate'
      : GKS_SERIES_LISTS.test(url.pathname) ? 'lastChapterUpdated' : null;
    if (!sort) return false;
    const params = url.searchParams;

    let previous = lastGksSortRedirect;
    try {
      previous = JSON.parse(sessionStorage.getItem(GKS_SORT_GUARD) || 'null') || previous;
    } catch (_) {}

    // Respect any sorting the user selected explicitly.
    if (params.has('sort') || params.has('order')) {
      lastGksSortRedirect = null;
      try { sessionStorage.removeItem(GKS_SORT_GUARD); } catch (_) {}
      return false;
    }
    if (/^\/story\/search\/?$/.test(url.pathname) &&
        !(params.get('searchTerm') || '').trim() && !(params.get('tagList') || '').trim()) return false;

    // Stop if the server or the site drops the sorting parameters.
    if (previous && previous.url === current && Date.now() - previous.at < 10000) {
      warn('Skipping repeated sort redirect for', current);
      return false;
    }

    url.searchParams.set('sort', sort);
    url.searchParams.set('order', 'desc');
    lastGksSortRedirect = { url: current, at: Date.now() };
    try { sessionStorage.setItem(GKS_SORT_GUARD, JSON.stringify(lastGksSortRedirect)); } catch (_) {}
    log('Sorting newest first:', url.href);
    location.replace(url.href);
    return true;
  }

  let storyFeaturesStarted = false;

  function start() {
    if (SITE === 'gks') {
      const redirecting = autoSortGks();
      const check = () => {
        try {
          if (autoSortGks()) return;
          if (!storyFeaturesStarted && /^\/story\/show\//.test(location.pathname)) startStoryFeatures();
        } catch (e) { warn(e); }
      };
      for (const type of ['popstate', 'hashchange', 'pageshow']) window.addEventListener(type, check);
      if (window.navigation) window.navigation.addEventListener('currententrychange', check);
      setInterval(() => { if (!document.hidden) check(); }, 1000);
      document.addEventListener('visibilitychange', check);
      if (redirecting || !/^\/story\/show\//.test(location.pathname)) return;
    }
    startStoryFeatures();
  }

  function startStoryFeatures() {
    storyFeaturesStarted = true;
    installFloatCss();
    installCopyUnlock();
    ensureButtons();
    const mo = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => { scheduled = false; try { autoSortGks(); ensureButtons(); } catch (e) { warn(e); } }, 400);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
  let scheduled = false;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  // Offline test hook (harmless in normal use)
  try {
    window.__storySaver = { buildDocx, textToParagraphs, htmlToParagraphs, rtfToParagraphs, docxToParagraphs, odtToParagraphs, pdfToParagraphs, sanitizeFilename, gksParagraphs, markdownToParagraphs, gksTitle, gksAuthor, gksSeriesName, gksChapterNav, crc32, faTitle, faAuthor, faCategory, faDownloadUrl, faDescriptionParagraphs };
  } catch (_) {}
})();
