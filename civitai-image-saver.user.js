// ==UserScript==
// @name         zz. Civitai Image Saver
// @namespace    http://tampermonkey.net/
// @version      1.1
// @description  Adds a save button on Civitai (.com & .red) that downloads images as JPG with model, LoRA, tags, and generation metadata matching ComfyUI.
// @author       Ficot184
// @match        https://civitai.com/*
// @match        https://www.civitai.com/*
// @match        https://civitai.red/*
// @match        https://www.civitai.red/*
// @grant        GM_xmlhttpRequest
// @connect      image.civitai.com
// @connect      image.civitai.red
// @connect      civitai.com
// @connect      civitai.red
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/civitai-image-saver.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/civitai-image-saver.user.js
// ==/UserScript==

(function () {
    'use strict';

    const TAG = '[CivitaiSave]';
    const EXIF_MAX_BYTES = 60000;
    const UPSCALE_MODEL = '4x-UltraSharp.pth';
    const log = (...a) => console.log(TAG, ...a);
    const warn = (...a) => console.warn(TAG, ...a);

    // ------------------------------------------------------------------
    // Text builders: mirror Save 4K JPG (Luc) in luc-preview-approve
    // ------------------------------------------------------------------

    function fmtNum(v) {
        if (v === null || v === undefined) return '';
        if (typeof v === 'number') {
            if (!Number.isFinite(v)) return String(v);
            if (Number.isInteger(v)) return String(v);
            const s = v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
            return s ? s : '0';
        }
        return String(v);
    }

    function baseName(p) {
        return String(p || '').replace(/\\/g, '/').split('/').pop();
    }

    function stripExt(name) {
        const b = baseName(name);
        const i = b.lastIndexOf('.');
        return i > 0 ? b.slice(0, i) : b;
    }

    function loraLabel(l) {
        const name = stripExt((l && l.name) || '');
        return name + ' (model:' + fmtNum(l ? l.strength_model : null) + ', clip:' + fmtNum(l ? l.strength_clip : null) + ')';
    }

    function ckptLabel(d) {
        return baseName(d.checkpoint || '') || 'unknown';
    }

    function loraText(d) {
        const loras = d.loras || [];
        return loras.length ? loras.map(loraLabel).join(', ') : 'none';
    }

    function buildParametersText(d) {
        const upscaler = stripExt(d.upscale_model || UPSCALE_MODEL);
        const positive = String(d.positive || '').trim();
        const negative = String(d.negative || '').trim();
        const params = [
            'Steps: ' + fmtNum(d.steps),
            'Sampler: ' + (d.sampler || ''),
            'Schedule type: ' + (d.scheduler || ''),
            'CFG scale: ' + fmtNum(d.cfg),
            'Seed: ' + fmtNum(d.seed),
            'Size: ' + d.source_width + 'x' + d.source_height,
            'Upscaled: ' + d.target_width + 'x' + d.target_height + ' (' + upscaler + ')',
            'Model: ' + ckptLabel(d),
            'Clip skip: ' + fmtNum(d.clip_skip),
            'LoRAs: ' + loraText(d),
            'Generator: ' + (d.generator || 'ComfyUI'),
        ];
        return [positive, 'Negative prompt: ' + negative, params.join(', ')].join('\n');
    }

    function buildSummaryText(d) {
        return [
            'Generator: ' + (d.generator || 'ComfyUI'),
            'Model: ' + ckptLabel(d),
            'LoRAs: ' + loraText(d),
            'Positive: ' + String(d.positive || '').trim(),
            'Negative: ' + String(d.negative || '').trim(),
            'Sampler: ' + (d.sampler || '') + ', Scheduler: ' + (d.scheduler || '') + ', ' +
                'Steps: ' + fmtNum(d.steps) + ', CFG: ' + fmtNum(d.cfg) + ', ' +
                'Seed: ' + fmtNum(d.seed) + ', Clip skip: ' + fmtNum(d.clip_skip),
            'Size: ' + d.source_width + 'x' + d.source_height + ' -> ' +
                d.target_width + 'x' + d.target_height + ' (' + (d.upscale_model || UPSCALE_MODEL) + ')',
        ].join('\n');
    }

    function buildDescriptionText(d) {
        return 'Model: ' + ckptLabel(d) + ' | LoRAs: ' + loraText(d) + ' | Prompt: ' + String(d.positive || '').trim();
    }

    function splitTags(text) {
        return String(text || '').replace(/\n/g, ',').split(',').map(t => t.trim()).filter(Boolean);
    }

    function buildKeywords(d) {
        const words = [ckptLabel(d)];
        for (const l of d.loras || []) words.push(stripExt(l.name || ''));
        words.push(...splitTags(d.positive));
        for (const t of d.extra_tags || []) words.push(String(t || ''));
        const out = [];
        const seen = new Set();
        for (let w of words) {
            w = w.replace(/;/g, ',').trim();
            if (w && !seen.has(w.toLowerCase())) {
                seen.add(w.toLowerCase());
                out.push(w);
            }
        }
        return out.join('; ');
    }

    function buildSubject(d) {
        const parts = [ckptLabel(d)];
        for (const l of d.loras || []) parts.push(loraLabel(l));
        return parts.join('; ');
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
        const software = asciiBytes('ComfyUI');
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

    // ------------------------------------------------------------------
    // Filename: same rules as build_save_prefix in the ComfyUI node,
    // with the Civitai image id in place of the counter.
    // ------------------------------------------------------------------

    function engineName(ckpt) {
        let name = stripExt(baseName(ckpt || ''));
        name = name.replace(/[-_]v[0-9]+([.][0-9]+)*$/i, '');
        name = name.replace(/[^A-Za-z0-9-]/g, '');
        return name || 'ComfyUI';
    }

    function camel(word) {
        word = word.replace(/[^A-Za-z0-9]/g, '');
        if (!word) return '';
        return word[0].toUpperCase() + word.slice(1);
    }

    function loraFileName(name) {
        name = stripExt(name || '');
        name = name.split(/[-_]?(?:NAI|VPRED|loha|locon|dim[0-9]|epoch)/i)[0];
        const kept = [];
        for (const part of name.split(/[-_\s]+/)) {
            if (!part) continue;
            if (/^v?[0-9]+([.][0-9]+)*$/i.test(part)) continue;
            if (/^[0-9]{3,}$/.test(part)) continue;
            if (/^r[0-9]+$/i.test(part)) continue;
            kept.push(camel(part));
        }
        return kept.join('');
    }

    function buildFileName(details, imageId) {
        const parts = [engineName(details.checkpoint)];
        for (const l of details.loras || []) {
            const cleaned = loraFileName(l.name);
            if (cleaned && !parts.includes(cleaned)) parts.push(cleaned);
        }
        let prefix = parts.join('_').replace(/[^A-Za-z0-9_-]/g, '');
        prefix = (prefix || 'ComfyUI').slice(0, 120);
        return prefix + '_' + imageId + '.jpg';
    }

    // ------------------------------------------------------------------
    // Network
    // ------------------------------------------------------------------

    function gmGet(url, responseType) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: responseType || 'text',
                timeout: 90000,
                onload: r => {
                    if (r.status >= 200 && r.status < 300) resolve(r);
                    else reject(new Error('HTTP ' + r.status + ' for ' + url));
                },
                onerror: () => reject(new Error('Network error for ' + url)),
                ontimeout: () => reject(new Error('Timeout for ' + url)),
            });
        });
    }

    async function getJson(url) {
        const r = await gmGet(url, 'text');
        return JSON.parse(r.responseText);
    }

    async function pageFetchJson(url) {
        // Same-origin request, so Luc's Civitai login cookies are sent.
        const res = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
        return res.json();
    }

    function unwrapMeta(meta) {
        if (!meta || typeof meta !== 'object') return null;
        if (meta.meta && typeof meta.meta === 'object' && !Array.isArray(meta.meta)) return meta.meta;
        return meta;
    }

    function pickItem(data, id) {
        const items = (data && data.items) || [];
        return items.find(x => String(x.id) === String(id)) || items[0] || null;
    }

    async function fetchImageRecord(id) {
        const q = 'imageId=' + encodeURIComponent(id) + '&withMeta=true&withTags=true&nsfw=X';
        const url = location.origin + '/api/v1/images?' + q;
        let item = null;
        try {
            item = pickItem(await pageFetchJson(url), id);
        } catch (e) {
            warn('page fetch failed, trying GM request', e.message);
        }
        if (!item || !unwrapMeta(item.meta)) {
            try {
                const alt = pickItem(await getJson(url), id);
                if (alt && (!item || unwrapMeta(alt.meta))) item = alt;
            } catch (e) {
                if (!item) throw e;
            }
        }
        if (!item) throw new Error('Image ' + id + ' not found in API');
        return item;
    }

    async function fetchGenerationData(id) {
        const input = encodeURIComponent(JSON.stringify({ json: { id: Number(id) } }));
        try {
            const data = await pageFetchJson(location.origin + '/api/trpc/image.getGenerationData?input=' + input);
            const d = data && data.result && data.result.data;
            return d ? (d.json || d) : null;
        } catch (e) {
            log('getGenerationData unavailable:', e.message);
            return null;
        }
    }

    const versionCache = new Map();
    const failedVersions = new Set();
    async function loadModelVersion(versionId) {
        let info = null;
        try {
            let d;
            try { d = await pageFetchJson(location.origin + '/api/v1/model-versions/' + versionId); }
            catch (e) { d = await getJson(location.origin + '/api/v1/model-versions/' + versionId); }
            const files = Array.isArray(d.files) ? d.files : [];
            const file = files.find(f => f.type === 'Model' && f.primary) || files.find(f => f.type === 'Model') || files[0];
            info = {
                file: (file && file.name) || '',
                model: (d.model && d.model.name) || '',
                version: d.name || '',
                type: (d.model && d.model.type) || '',
            };
        } catch (e) {
            warn('model version lookup failed', versionId, e.message);
        }
        return info;
    }

    function modelVersionInfo(versionId) {
        if (!versionId) return Promise.resolve(null);
        if (versionCache.has(versionId)) return versionCache.get(versionId);
        // Share in-flight requests and retry failed lookups only on a later save.
        const pending = loadModelVersion(versionId).then(info => {
            if (!info) failedVersions.add(versionId);
            return info;
        });
        versionCache.set(versionId, pending);
        return pending;
    }

    // ------------------------------------------------------------------
    // Generation details
    // ------------------------------------------------------------------

    function num(v) {
        if (v === null || v === undefined || v === '') return null;
        if (typeof v === 'number') return v;
        const s = String(v).trim();
        const n = Number(s);
        return s !== '' && Number.isFinite(n) ? n : s;
    }

    function loraTagsFromPrompt(prompt) {
        const out = [];
        const re = /<(?:lora|lyco):([^:>]+)(?::([^:>]*))?(?::([^:>]*))?>/gi;
        let m;
        while ((m = re.exec(String(prompt || '')))) {
            const w = m[2] !== undefined && m[2] !== '' ? num(m[2]) : 1;
            const c = m[3] !== undefined && m[3] !== '' ? num(m[3]) : w;
            out.push({ name: m[1].trim(), strength_model: w, strength_clip: c });
        }
        return out;
    }

    function stripLoraTags(prompt) {
        return String(prompt || '').replace(/<(?:lora|lyco):[^>]+>/gi, '').replace(/[ \t]{2,}/g, ' ').trim();
    }

    function comfyLoraStrengths(meta) {
        // ComfyUI metadata: "Lora_0 Model name", "Lora_0 Strength model", "Lora_0 Strength clip"
        const map = new Map();
        for (const k of Object.keys(meta || {})) {
            const m = /^Lora_(\d+) Model name$/i.exec(k);
            if (!m) continue;
            const n = m[1];
            map.set(stripExt(meta[k]).toLowerCase(), {
                model: meta['Lora_' + n + ' Strength model'],
                clip: meta['Lora_' + n + ' Strength clip'],
            });
        }
        return map;
    }

    async function collectDetails(item, gen, fileW, fileH) {
        const meta = unwrapMeta(item.meta) || {};
        const g = gen && typeof gen === 'object' ? gen : {};
        const gMeta = unwrapMeta(g.meta) || {};
        const src = Object.keys(meta).length ? meta : gMeta;

        const promptRaw = src.prompt ?? g.prompt ?? '';
        const negative = src.negativePrompt ?? src['Negative prompt'] ?? g.negativePrompt ?? '';

        for (const id of failedVersions) versionCache.delete(id);
        failedVersions.clear();
        const combine = key => (Array.isArray(src[key]) ? src[key] : []).concat(Array.isArray(g[key]) ? g[key] : []);
        const resources = combine('resources');
        const civ = combine('civitaiResources');

        // checkpoint: prefer the real file name, like ComfyUI stores it
        let checkpoint = '';
        const ckptRes = civ.find(r => r && /checkpoint/i.test(r.type || '') && r.modelVersionId);
        const isCivitaiLora = r => r && /lora|lycoris/i.test(r.type || '');

        // Fetch independent model versions together; consume them below in the original order.
        const versionIds = new Set();
        if (ckptRes) versionIds.add(ckptRes.modelVersionId);
        for (const r of civ) {
            if (isCivitaiLora(r) && r.modelVersionId) versionIds.add(r.modelVersionId);
        }
        const versions = versionIds.values();
        await Promise.all(Array.from({ length: Math.min(4, versionIds.size) }, async () => {
            for (let next = versions.next(); !next.done; next = versions.next()) {
                await modelVersionInfo(next.value);
            }
        }));
        if (ckptRes) {
            const info = await modelVersionInfo(ckptRes.modelVersionId);
            if (info && info.file) checkpoint = info.file;
            else if (info && info.model) checkpoint = info.model;
        }
        if (!checkpoint && typeof src.Model === 'string' && src.Model.trim()) checkpoint = src.Model.trim();
        if (!checkpoint) {
            const r = resources.find(r => r && /^(model|checkpoint)$/i.test(r.type || '') && r.name);
            if (r) checkpoint = r.name;
        }
        if (!checkpoint && typeof src.baseModel === 'string') checkpoint = src.baseModel;
        if (!checkpoint && item.baseModel) checkpoint = item.baseModel;

        // loras
        const loras = [];
        const seen = new Set();
        const strengths = comfyLoraStrengths(src);
        const addLora = (name, sm, sc) => {
            const key = stripExt(name).toLowerCase();
            if (!key || seen.has(key)) return;
            seen.add(key);
            const extra = strengths.get(key);
            if (extra) {
                if (extra.model !== undefined && extra.model !== null) sm = num(extra.model);
                if (extra.clip !== undefined && extra.clip !== null) sc = num(extra.clip);
            }
            if (sm === null || sm === undefined) sm = 1;
            if (sc === null || sc === undefined) sc = sm;
            loras.push({ name: baseName(String(name)), strength_model: sm, strength_clip: sc });
        };
        for (const r of resources) {
            if (!r || !/^(lora|lycoris|locon|loha|dora)$/i.test(r.type || '')) continue;
            if (r.name) addLora(r.name, num(r.weight ?? r.strength), null);
        }
        for (const r of civ) {
            if (!isCivitaiLora(r)) continue;
            const info = r.modelVersionId ? await modelVersionInfo(r.modelVersionId) : null;
            const name = (info && (info.file || info.model)) || r.modelName || r.name;
            if (name) addLora(name, num(r.weight ?? r.strength), null);
        }
        for (const l of loraTagsFromPrompt(promptRaw)) addLora(l.name, l.strength_model, l.strength_clip);
        for (const k of Object.keys(src)) {
            const m = /^Lora_(\d+) Model name$/i.exec(k);
            if (m && src[k]) addLora(src[k], null, null);
        }

        let clip = src.clipSkip ?? src['Clip skip'] ?? g.clipSkip;
        clip = clip === undefined || clip === null || clip === '' ? -1 : num(clip);
        if (typeof clip === 'number' && clip > 0) clip = -clip; // A1111 clip skip 2 == ComfyUI -2

        let sizeW = null, sizeH = null;
        const sizeStr = src.Size || src.size;
        if (typeof sizeStr === 'string' && /^\d+\s*x\s*\d+$/i.test(sizeStr.trim())) {
            const [a, b] = sizeStr.toLowerCase().split('x');
            sizeW = parseInt(a, 10); sizeH = parseInt(b, 10);
        }
        if (!sizeW && src.width && src.height) { sizeW = src.width; sizeH = src.height; }
        if (!sizeW) { sizeW = item.width || fileW; sizeH = item.height || fileH; }

        const tags = (item.tags || []).map(t => typeof t === 'string' ? t : (t && t.name)).filter(Boolean);

        return {
            generator: 'Civitai',
            checkpoint,
            loras,
            positive: stripLoraTags(promptRaw),
            negative: String(negative || ''),
            sampler: src.sampler ?? g.sampler ?? '',
            scheduler: src.scheduler ?? src['Schedule type'] ?? g.scheduler ?? '',
            steps: num(src.steps ?? g.steps),
            cfg: num(src.cfgScale ?? src['CFG scale'] ?? src.cfg ?? g.cfgScale),
            seed: num(src.seed ?? g.seed),
            clip_skip: clip,
            source_width: sizeW,
            source_height: sizeH,
            target_width: fileW,
            target_height: fileH,
            upscale_model: 'original',
            extra_tags: tags,
        };
    }

    function originalUrl(url) {
        if (!url) return url;
        return url.replace(/(https:\/\/image\.civitai\.(?:com|red)\/[^/]+\/[^/]+\/)[^/]+\//, '$1original=true/');
    }

    async function downloadBytes(url) {
        const r = await gmGet(url, 'arraybuffer');
        return new Uint8Array(r.response);
    }

    function decodeImage(bytes) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(new Blob([bytes]));
            const img = new Image();
            img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
            img.src = url;
        });
    }

    function canvasJpeg(img) {
        return new Promise((resolve, reject) => {
            const c = document.createElement('canvas');
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0);
            c.toBlob(b => b ? resolve(b) : reject(new Error('JPEG encode failed')), 'image/jpeg', 0.95);
        });
    }

    function saveBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
    }

    async function saveImage(id) {
        log('saving image', id);
        const item = await fetchImageRecord(id);
        if (item.type && item.type !== 'image') throw new Error('Not an image (' + item.type + ')');
        if (!item.url) throw new Error('No image URL');
        const url = originalUrl(item.url);
        log('image url', url);
        // These requests are independent; fetchGenerationData handles its own errors.
        const [gen, bytes] = await Promise.all([
            unwrapMeta(item.meta) ? Promise.resolve(null) : fetchGenerationData(id),
            downloadBytes(url)
        ]);
        const img = await decodeImage(bytes);
        const w = img.naturalWidth, h = img.naturalHeight;
        let jpeg;
        if (isJpeg(bytes)) {
            jpeg = bytes;
            log('source is JPEG, keeping original bytes', w + 'x' + h);
        } else {
            jpeg = new Uint8Array(await (await canvasJpeg(img)).arrayBuffer());
            log('converted to JPEG q95', w + 'x' + h);
        }
        const details = await collectDetails(item, gen, w, h);
        log('details', details);
        if (!details.positive && !(details.loras || []).length) warn('no prompt/LoRA metadata found for', id, '(generation data may need login)');
        const app1 = buildExifApp1(details);
        const out = spliceExif(jpeg, app1);
        const name = buildFileName(details, id);
        saveBlob(new Blob([out], { type: 'image/jpeg' }), name);
        log('saved', name, 'EXIF bytes', app1.length - 4);
        return name;
    }

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------

    const CSS = [
        '.csave-btn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;',
        'font:600 12px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#fff;background:rgba(20,24,40,.85);',
        'border:1px solid rgba(255,255,255,.25);border-radius:6px;padding:6px 8px;z-index:50;white-space:nowrap}',
        '.csave-btn:hover{background:rgba(34,139,230,.95)}',
        '.csave-card{position:absolute;top:6px;right:6px;opacity:0;transition:opacity .12s;padding:5px 7px}',
        '.csave-host:hover .csave-card,.csave-card:focus-visible{opacity:1}',
        '.csave-detail{position:absolute;top:10px;right:10px}',
        '.csave-inline{margin-left:6px;align-self:center}',
    ].join('\n');

    function injectCss() {
        if (document.getElementById('csave-style')) return;
        const s = document.createElement('style');
        s.id = 'csave-style';
        s.textContent = CSS;
        (document.head || document.documentElement).appendChild(s);
    }

    function idFromUrl(u) {
        const m = /\/images\/(\d+)/.exec(u || '');
        return m ? m[1] : null;
    }

    function idFromSrc(src) {
        const m = /\/(\d+)\.(?:jpe?g|png|webp|avif)(?:\?|$)/i.exec(src || '');
        return m ? m[1] : null;
    }

    function findCardId(img) {
        const a = img.closest('a[href*="/images/"]');
        if (a) { const id = idFromUrl(a.getAttribute('href')); if (id) return id; }
        let el = img;
        for (let i = 0; i < 6 && el; i++, el = el.parentElement) {
            const link = el.querySelector && el.querySelector('a[href*="/images/"]');
            if (link) { const id = idFromUrl(link.getAttribute('href')); if (id) return id; }
            const d = el.getAttribute && (el.getAttribute('data-image-id') || el.getAttribute('data-id'));
            if (d && /^\d+$/.test(d)) return d;
        }
        return idFromSrc(img.currentSrc || img.src);
    }

    function makeButton(id, cls, label) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'csave-btn ' + cls;
        b.dataset.csaveId = String(id);
        b.title = 'Save JPG with model, LoRA and tags';
        b.textContent = label;
        ['pointerdown', 'mousedown'].forEach(type => b.addEventListener(type, e => e.stopPropagation(), true));
        b.addEventListener('click', async e => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (b.dataset.busy) return;
            b.dataset.busy = '1';
            const old = b.textContent;
            b.textContent = '...';
            try {
                await saveImage(b.dataset.csaveId);
                b.textContent = '\u2713';
            } catch (err) {
                warn('save failed', err);
                b.textContent = '\u2717';
                b.title = 'Save failed: ' + (err && err.message || err);
            }
            setTimeout(() => {
                b.textContent = old;
                b.title = 'Save JPG with model, LoRA and tags';
                delete b.dataset.busy;
            }, 1800);
        }, true);
        return b;
    }

    function ensureRelative(el) {
        if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
        el.classList.add('csave-host');
    }

    function detailId() {
        return idFromUrl(location.pathname);
    }

    function visible(el) {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    function placeDetail() {
        const id = detailId();
        document.querySelectorAll('.csave-detail, .csave-inline').forEach(b => {
            if (!id || b.dataset.csaveId !== id) b.remove();
        });
        if (!id) return;
        const existing = document.querySelector('.csave-detail, .csave-inline');
        if (existing) return;

        // Prefer next to the Remix action button.
        const remix = Array.from(document.querySelectorAll('button, a')).find(el => {
            const t = (el.textContent || '').trim();
            return (t === 'Remix' || el.getAttribute('aria-label') === 'Remix') && visible(el);
        });
        if (remix && remix.parentElement) {
            remix.parentElement.insertBefore(makeButton(id, 'csave-inline', '\u2b07 Save JPG'), remix.nextSibling);
            log('detail button placed next to Remix for', id);
            return;
        }
        const img = Array.from(document.querySelectorAll('img')).find(im =>
            /image\.civitai\./.test(im.currentSrc || im.src) && im.getBoundingClientRect().width > 240 &&
            !im.closest('[aria-hidden="true"]'));
        if (img && img.parentElement) {
            ensureRelative(img.parentElement);
            img.parentElement.appendChild(makeButton(id, 'csave-detail', '\u2b07 Save JPG'));
            log('detail button placed on image for', id);
        }
    }

    function placeCards() {
        const current = detailId();
        for (const img of document.querySelectorAll('img[src*="image.civitai."]')) {
            if (img.dataset.csaveSeen) continue;
            const rect = img.getBoundingClientRect();
            if (rect.width < 80 || rect.height < 80) continue;
            if (img.closest('[aria-hidden="true"]')) continue;
            const id = findCardId(img);
            if (!id) continue;
            if (current && id === current && /original=true/.test(img.src)) { img.dataset.csaveSeen = '1'; continue; }
            const host = img.closest('a[href*="/images/"]') || img.parentElement;
            if (!host) continue;
            img.dataset.csaveSeen = '1';
            if (host.querySelector('.csave-card[data-csave-id="' + id + '"]')) continue;
            ensureRelative(host);
            host.appendChild(makeButton(id, 'csave-card', '\u2b07'));
        }
    }

    let scheduled = false;
    function scan() {
        scheduled = false;
        try {
            injectCss();
            placeDetail();
            placeCards();
        } catch (e) {
            warn('scan error', e);
        }
    }
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(scan, 300);
    }

    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    let lastUrl = location.href;
    setInterval(() => {
        if (location.href !== lastUrl) {
            lastUrl = location.href;
            log('url changed', lastUrl);
            schedule();
        }
    }, 700);
    window.addEventListener('popstate', schedule);
    schedule();
    log('loaded v1.1');

    // For local verification in Node only.
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { buildExifApp1, spliceExif, buildFileName, collectDetails, buildParametersText, buildSummaryText, buildKeywords, buildSubject, buildDescriptionText, engineName, loraFileName };
    }
})();
