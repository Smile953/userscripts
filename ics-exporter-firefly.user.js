// ==UserScript==
// @name         1. ICS Exporter (Firefly)
// @namespace    violentmonkey
// @version      1.6
// @description  ICS naar CSV, met upload naar Firefly III Data Importer
// @author       Smile953 (fork of ICS Exporter v0.12 by IeuanK / Oon)
// @license      GPL-3.0
// @match        https://icscards.nl/*
// @match        https://www.icscards.nl/*
// @match        https://*.icscards.nl/*
// @updateURL    https://raw.githubusercontent.com/Smile953/userscripts/main/ics-exporter-firefly.user.js
// @downloadURL  https://raw.githubusercontent.com/Smile953/userscripts/main/ics-exporter-firefly.user.js
// @run-at       document-start
// @connect      f3-di-csv.inc-gamers.com
// @connect      f3-di-abn.inc-gamers.com
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==

/*
 * 1. ICS Exporter (Firefly)
 * A modified fork of ICS Exporter v0.12 by IeuanK / Oon
 *   https://github.com/IeuanK/ICS-Exporter
 * Licensed under the GNU General Public License v3.0.
 *
 * TODO: column mapping for the Firefly Data Importer config JSON is not in this
 * script. The target account in Firefly is 'Creditcard' (asset account id 5)
 * and belongs in the import config JSON (default_account / mapping), which Luc
 * pastes via the Tampermonkey menu command "Import config JSON".
 */

(function () {
  'use strict';

  const VERSION = '1.6';
  const DEFAULT_HOST = 'https://f3-di-csv.inc-gamers.com';
  const STORE_HOST = 'fireflyHost';
  const STORE_SECRET = 'autouploadSecret';
  const STORE_CONFIG = 'importConfigJson';
  const STORE_ACCOUNT = 'ics_account_number';
  const CUSTOM_FROM_DEFAULT = '2025-04-01';

  let cardNumber = '';
  let cardNumberInterval = null;
  let lastPeriod = null;
  let firstPeriod = null;
  let years = [];
  let periodsByYear = {};

  const panel = document.createElement('div');
  panel.className = 'ics-exporter';
  panel.style.display = 'none';
  panel.innerHTML = `
    <div class="ics-header">
      <h1>ICS Exporter (Firefly)</h1>
      <h4>Kaartnummer: <span class="card-no"></span></h4>
    </div>
    <div class="ics-content">
      <select id="jaren">
        <option value="all">Alle</option>
        <option value="custom">Eigen periode</option>
      </select>
      <ul class="overzichten"></ul>
      <div class="custom-range" style="display: none;">
        <div class="form-group">
          <label for="start-date">Startdatum</label>
          <input type="date" id="start-date">
        </div>
        <div class="form-group">
          <label for="end-date">Einddatum</label>
          <input type="date" id="end-date">
        </div>
        <div class="form-group checkbox-group">
          <label>
            <input type="checkbox" id="skip-reserved" checked>
            <span>Gereserveerd overslaan</span>
          </label>
        </div>
        <div class="custom-actions">
          <button id="custom-download" class="download-btn" type="button">Download</button>
          <button id="custom-firefly" class="firefly-btn" type="button">Naar Firefly</button>
        </div>
      </div>
      <div class="ics-ff-result" hidden></div>
    </div>
  `;

  const style = document.createElement('style');
  style.id = 'ics-exporter-style';
  style.textContent = `
    div.ics-exporter, div.ics-exporter * { box-sizing: border-box; }
    div.ics-exporter {
      display: block;
      width: 460px;
      height: auto;
      position: fixed;
      right: -420px;
      top: 10%;
      background: linear-gradient(135deg, #ffffff 0%, #f8f9fa 100%);
      border-radius: 12px 0 0 12px;
      padding: 0;
      transition: right 0.25s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.25s ease;
      max-height: 80vh;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      box-shadow: -2px 0 15px rgba(0, 0, 0, 0.08);
      z-index: 9999;
    }
    div.ics-exporter::before {
      content: 'ICS';
      position: absolute;
      left: -32px;
      top: 50%;
      transform: translateY(-50%) rotate(-90deg);
      background: linear-gradient(135deg, #4a6cf7 0%, #6366f1 100%);
      color: white;
      padding: 8px 16px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 1px;
      border-radius: 6px 6px 0 0;
      cursor: pointer;
    }
    div.ics-exporter:hover, div.ics-exporter:focus, div.ics-exporter:focus-within {
      right: 0px;
      box-shadow: -8px 0 30px rgba(0, 0, 0, 0.15);
    }
    div.ics-exporter .ics-header {
      padding: 16px 20px 12px 20px;
      border-bottom: 1px solid #e2e8f0;
    }
    div.ics-exporter .ics-header h1 {
      margin: 0 0 4px 0;
      font-size: 18px;
      font-weight: 700;
      color: #1f2937;
    }
    div.ics-exporter .ics-header h4 {
      margin: 0;
      font-size: 13px;
      font-weight: 500;
      color: #6b7280;
    }
    div.ics-exporter .ics-content {
      padding: 12px 20px 16px 20px;
      overflow-y: auto;
      max-height: calc(80vh - 80px);
    }
    div.ics-exporter #jaren {
      width: 100%;
      padding: 8px 12px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      font-size: 14px;
      margin-bottom: 12px;
      background: #ffffff;
      color: #374151;
    }
    div.ics-exporter ul.overzichten {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    div.ics-exporter ul.overzichten li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      margin-bottom: 8px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #ffffff;
      font-size: 13px;
      color: #374151;
      transition: transform 0.2s, border-color 0.2s, background 0.2s;
    }
    div.ics-exporter ul.overzichten li.hidden { display: none; }
    div.ics-exporter ul.overzichten li > span { flex: 1; min-width: 0; }
    div.ics-exporter ul.overzichten li .ics-row-actions {
      display: flex;
      align-items: center;
      flex-shrink: 0;
      gap: 6px;
    }
    div.ics-exporter ul.overzichten li strong {
      color: #1f2937;
      font-weight: 600;
    }
    div.ics-exporter ul.overzichten li.loaded {
      background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%);
      border-color: #a7f3d0;
    }
    div.ics-exporter ul.overzichten li:not(.loaded) { cursor: pointer; }
    div.ics-exporter ul.overzichten li:not(.loaded):hover {
      background: #f8fafc;
      border-color: #6366f1;
      transform: translateX(-2px);
    }
    div.ics-exporter ul.overzichten li a.ics-exporter-dl,
    div.ics-exporter ul.overzichten li a.ics-exporter-dl:visited,
    div.ics-exporter ul.overzichten li button.ics-exporter-ff {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 32px;
      border-radius: 6px;
      cursor: pointer;
      font-weight: 600;
      font-size: 11px;
      color: #ffffff;
      text-decoration: none;
      transition: transform 0.2s, box-shadow 0.2s;
      flex-shrink: 0;
      border: none;
      font-family: inherit;
    }
    div.ics-exporter ul.overzichten li a.ics-exporter-dl,
    div.ics-exporter ul.overzichten li a.ics-exporter-dl:visited {
      background: linear-gradient(135deg, #4a6cf7 0%, #6366f1 100%);
      width: 32px;
    }
    div.ics-exporter ul.overzichten li button.ics-exporter-ff {
      background: linear-gradient(135deg, #0f766e 0%, #0d9488 100%);
      padding: 0 8px;
      white-space: nowrap;
    }
    div.ics-exporter ul.overzichten li a.ics-exporter-dl:hover,
    div.ics-exporter ul.overzichten li button.ics-exporter-ff:hover {
      transform: scale(1.05);
      box-shadow: 0 4px 12px rgba(15, 118, 110, 0.35);
    }
    div.ics-exporter ul.overzichten li a.ics-exporter-dl:hover {
      box-shadow: 0 4px 12px rgba(99, 102, 241, 0.4);
    }
    div.ics-exporter ul.overzichten li a.ics-exporter-dl:active,
    div.ics-exporter ul.overzichten li button.ics-exporter-ff:active { transform: scale(0.95); }
    div.ics-exporter ul.overzichten li:not(.loaded) a.ics-exporter-dl { display: none; }
    div.ics-exporter ul.overzichten li button.ics-exporter-ff:disabled {
      opacity: 0.6;
      cursor: not-allowed;
      transform: none;
      box-shadow: none;
    }
    div.ics-exporter ul.overzichten li.bulk-option {
      background: linear-gradient(135deg, #4a6cf7 0%, #6366f1 100%);
      border-color: #4a6cf7;
      color: #ffffff;
    }
    div.ics-exporter ul.overzichten li.bulk-option strong { color: #ffffff; }
    div.ics-exporter ul.overzichten li.bulk-option:not(.loaded):hover {
      background: linear-gradient(135deg, #3b5de7 0%, #5254e1 100%);
      border-color: #3b5de7;
      transform: translateX(-2px);
    }
    div.ics-exporter ul.overzichten li.bulk-option.loaded {
      background: linear-gradient(135deg, #22c55e 0%, #16a34a 100%);
      border-color: #22c55e;
    }
    div.ics-exporter ul.overzichten li.bulk-option a.ics-exporter-dl,
    div.ics-exporter ul.overzichten li.bulk-option a.ics-exporter-dl:visited {
      background: rgba(255, 255, 255, 0.25);
      color: #ffffff;
    }
    div.ics-exporter ul.overzichten li.bulk-option button.ics-exporter-ff {
      background: rgba(15, 23, 42, 0.25);
      color: #ffffff;
    }
    div.ics-exporter ul.overzichten li.bulk-option a.ics-exporter-dl:hover,
    div.ics-exporter ul.overzichten li.bulk-option button.ics-exporter-ff:hover {
      background: rgba(255, 255, 255, 0.35);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    div.ics-exporter ul.overzichten li.bulk-option .bulk-progress {
      font-size: 11px;
      opacity: 0.9;
      margin-left: 8px;
    }
    div.ics-exporter .custom-range { padding: 4px 0; }
    div.ics-exporter .custom-range .form-group { margin-bottom: 12px; }
    div.ics-exporter .custom-range label {
      display: block;
      font-size: 13px;
      font-weight: 500;
      color: #374151;
      margin-bottom: 6px;
    }
    div.ics-exporter .custom-range input[type="date"] {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      font-size: 14px;
      color: #374151;
      background: #ffffff;
      transition: border-color 0.2s, box-shadow 0.2s;
    }
    div.ics-exporter .custom-range input[type="date"]:hover { border-color: #6366f1; }
    div.ics-exporter .custom-range input[type="date"]:focus {
      outline: none;
      border-color: #6366f1;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
    }
    div.ics-exporter .custom-range .checkbox-group label {
      display: flex;
      align-items: center;
      cursor: pointer;
      margin-bottom: 0;
    }
    div.ics-exporter .custom-range .checkbox-group input[type="checkbox"] {
      width: 18px;
      height: 18px;
      margin-right: 10px;
      accent-color: #6366f1;
      cursor: pointer;
    }
    div.ics-exporter .custom-range .checkbox-group span { font-weight: 400; }
    div.ics-exporter .custom-range .custom-actions {
      display: flex;
      gap: 8px;
    }
    div.ics-exporter .custom-range .download-btn,
    div.ics-exporter .custom-range .firefly-btn {
      flex: 1;
      padding: 12px 16px;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
      font-family: inherit;
    }
    div.ics-exporter .custom-range .download-btn {
      background: linear-gradient(135deg, #4a6cf7 0%, #6366f1 100%);
    }
    div.ics-exporter .custom-range .firefly-btn {
      background: linear-gradient(135deg, #0f766e 0%, #0d9488 100%);
    }
    div.ics-exporter .custom-range .download-btn:hover,
    div.ics-exporter .custom-range .firefly-btn:hover {
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(99, 102, 241, 0.4);
    }
    div.ics-exporter .custom-range .firefly-btn:hover {
      box-shadow: 0 4px 12px rgba(13, 148, 136, 0.4);
    }
    div.ics-exporter .custom-range .download-btn:active,
    div.ics-exporter .custom-range .firefly-btn:active { transform: translateY(0); }
    div.ics-exporter .custom-range .download-btn:disabled,
    div.ics-exporter .custom-range .firefly-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
      transform: none;
      box-shadow: none;
    }
    div.ics-exporter .ics-ff-result {
      margin-top: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      font-size: 12px;
      line-height: 1.4;
      max-height: 140px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      color: #1f2937;
    }
    div.ics-exporter .ics-ff-result.is-error {
      background: #fef2f2;
      border-color: #fecaca;
      color: #991b1b;
    }
    div.ics-exporter .ics-ff-result.is-ok {
      background: #ecfdf5;
      border-color: #a7f3d0;
      color: #065f46;
    }
  `;

  function log(msg) {
    console.log('[ICSFF]', msg);
  }

  function qs(sel, root) {
    return (root || panel).querySelector(sel);
  }

  function getCookie(cookieName) {
    const name = cookieName + '=';
    const parts = document.cookie.split(';');
    for (let i = 0; i < parts.length; i++) {
      const c = parts[i].trim();
      if (c.indexOf(name) === 0) {
        const raw = c.substr(name.length);
        try {
          return decodeURIComponent(raw);
        } catch (e) {
          return raw;
        }
      }
    }
    return null;
  }

  function isReserved(row) {
    return String(row.typeOfTransaction).trim() === 'A' && String(row.batchSequenceNr).trim() === '-1';
  }

  // CSV stays compatible with the original: dynamic columns (all keys of the
  // first transaction object, plus payee and cleared), JSON.stringify quoting,
  // CRLF line endings.
  function toCsv(items, skipReserved) {
    if (!items || !items.length) return '';
    const replacer = (key, value) => value === null ? '' : value;
    const header = [...Object.keys(items[0]), 'payee', 'cleared'];
    const filteredItems = [];
    for (let i = 0; i < items.length; i++) {
      const src = items[i];
      if (skipReserved && isReserved(src)) continue;
      const row = Object.assign({}, src);
      const reserved = isReserved(row);
      row.payee = row.description;
      if (reserved) {
        row.description = '[R] ' + row.description;
        row.cleared = false;
      } else {
        row.cleared = true;
      }
      filteredItems.push(row);
    }
    if (!filteredItems.length) return '';
    const lines = filteredItems.map(row => header.map(fieldName => JSON.stringify(row[fieldName], replacer)).join(','));
    lines.unshift(header.join(','));
    return lines.join('\r\n');
  }

  function downloadCsv(filename, csv) {
    if (!csv) return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Keep the object URL on prepared DL links; only revoke this one-shot click.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return url;
  }

  function prepareDownloadLink(anchor, filename, csv) {
    if (!csv || !anchor) return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    if (anchor.dataset.blobUrl) {
      try { URL.revokeObjectURL(anchor.dataset.blobUrl); } catch (e) { /* ignore */ }
    }
    anchor.dataset.blobUrl = url;
    anchor.setAttribute('download', filename);
    anchor.setAttribute('href', url);
    anchor.setAttribute('target', '_blank');
  }

  function snippetText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  function httpError(label, path, status, bodyText) {
    let msg = (label ? label + ': ' : '') + 'HTTP ' + status + ' op ' + path;
    const snip = snippetText(bodyText);
    if (snip) msg += ' — ' + snip;
    const err = new Error(msg);
    err.icsPath = path;
    err.icsStatus = status;
    err.icsLabel = label || '';
    return err;
  }

  function formatCaught(label, err, fallbackPath) {
    const raw = err && err.message ? err.message : 'onbekende fout';
    if (/HTTP \d+ op /.test(raw)) {
      return (label && raw.indexOf(label + ':') !== 0) ? (label + ': ' + raw) : raw;
    }
    const path = (err && err.icsPath) || fallbackPath || '';
    const withPath = path && raw.indexOf(path) === -1 ? raw + ' op ' + path : raw;
    return (label && withPath.indexOf(label + ':') !== 0) ? (label + ': ' + withPath) : withPath;
  }

  function reportError(label, err, fallbackPath) {
    const msg = formatCaught(label, err, fallbackPath);
    log(msg);
    showResult(msg, 'error');
    return msg;
  }

  function isValidAccountNumber(n) {
    return String(n == null ? '' : n).replace(/\D/g, '').length >= 6;
  }

  function digitsOf(n) {
    return String(n == null ? '' : n).replace(/\D/g, '');
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function ensureEigenPeriodeOption() {
    const select = qs('#jaren');
    if (!select) return;
    let opt = select.querySelector('option[value="custom"]');
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'custom';
      select.appendChild(opt);
    }
    opt.textContent = 'Eigen periode';
  }

  function prefillCustomRange(force) {
    const start = qs('#start-date');
    const end = qs('#end-date');
    if (start && (force || !start.value)) start.value = CUSTOM_FROM_DEFAULT;
    if (end && (force || !end.value)) end.value = todayISO();
  }

  function showEigenPeriode(preselect) {
    ensureEigenPeriodeOption();
    prefillCustomRange(true);
    if (preselect) {
      const select = qs('#jaren');
      if (select) select.value = 'custom';
      filterPeriodList();
    }
  }

  function setAccountNumber(nr, source) {
    const digits = digitsOf(nr);
    if (digits.length < 6) return false;
    if (String(cardNumber) === digits) return true;
    cardNumber = digits;
    log('Account number from ' + source);
    const el = qs('span.card-no');
    if (el) el.textContent = digits;
    return true;
  }

  function icsOrigins() {
    const list = [window.location.origin, 'https://www.icscards.nl', 'https://icscards.nl'];
    const seen = {};
    const out = [];
    list.forEach(function (o) {
      const key = String(o || '').replace(/\/$/, '');
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push(key);
    });
    return out;
  }

  function icsGet(path, params, origin) {
    const token = getCookie('XSRF-TOKEN') || '';
    const base = origin || window.location.origin;
    const url = new URL(path, base);
    Object.keys(params || {}).forEach(key => {
      const value = params[key];
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    });
    const cross = base.replace(/\/$/, '') !== window.location.origin;
    return fetch(url.toString(), {
      method: 'GET',
      credentials: cross ? 'include' : 'same-origin',
      headers: {
        'Accept': 'application/json',
        'X-XSRF-TOKEN': token
      }
    }).then(res => {
      return res.text().then(function (text) {
        if (!res.ok) throw httpError('', path, res.status, text);
        if (!text) return null;
        try {
          return JSON.parse(text);
        } catch (e) {
          throw httpError('', path, res.status, 'geen JSON: ' + text);
        }
      });
    }).catch(err => {
      if (err && err.icsPath) throw err;
      const e = new Error('Netwerkfout op ' + path);
      e.icsPath = path;
      throw e;
    });
  }

  function getDataForPeriod(period) {
    log('getDataForPeriod');
    const params = {
      accountNumber: cardNumber,
      flushCache: true
    };
    let path = '/sec/nl/sec/transactions';
    if (period.slice(0, 3) === 'all') {
      path = '/sec/nl/sec/transactions/search';
      params.fromDate = lastPeriod.period + '-01';
    } else if (period.slice(0, 3) === 'cur') {
      // Current period: no extra filters.
    } else {
      params.fromPeriod = period;
      params.untilPeriod = period;
    }
    return icsGet(path, params);
  }

  function periodsInRange(startDate, endDate) {
    const startMonth = startDate.slice(0, 7);
    const endMonth = endDate.slice(0, 7);
    const loaded = [];
    Object.keys(periodsByYear).forEach(function (year) {
      periodsByYear[year].periods.forEach(function (p) {
        const ps = String(p.startDatePeriod || (p.period + '-01')).slice(0, 10);
        const pe = String(p.endDatePeriod || (p.period + '-31')).slice(0, 10);
        if (pe >= startDate && ps <= endDate) loaded.push((p.currentPeriod ? 'cur-' : '') + p.period);
      });
    });
    if (loaded.length) return loaded;
    // No period list loaded: fall back to calendar months (plus one extra, billing periods run over month ends).
    const ids = [];
    let y = Number(startMonth.slice(0, 4));
    let m = Number(startMonth.slice(5, 7));
    let ey = Number(endMonth.slice(0, 4));
    let em = Number(endMonth.slice(5, 7)) + 1;
    if (em > 12) { em = 1; ey++; }
    while (y < ey || (y === ey && m <= em)) {
      ids.push(y + '-' + String(m).padStart(2, '0'));
      m++;
      if (m > 12) { m = 1; y++; }
    }
    return ids;
  }

  function itemDate(item) {
    const keys = ['transactionDate', 'date', 'bookingDate', 'processingDate'];
    for (let i = 0; i < keys.length; i++) {
      const v = item && item[keys[i]];
      if (v && /^\d{4}-\d{2}-\d{2}/.test(String(v))) return String(v).slice(0, 10);
    }
    return '';
  }

  function getCustomRangeItems(startDate, endDate) {
    if (!isValidAccountNumber(cardNumber)) {
      const err = new Error('geen geldig rekeningnummer (minstens 6 cijfers)');
      err.icsPath = '/sec/nl/sec/transactions';
      return Promise.reject(err);
    }
    // transactions/search gives HTTP 500 (T00001) for longer ranges, so fetch per billing period and combine.
    const ids = periodsInRange(startDate, endDate);
    log('Eigen periode: ' + ids.length + ' periodes ophalen');
    const seen = new Set();
    const all = [];
    let done = 0;
    let failed = 0;
    function next() {
      if (!ids.length) return Promise.resolve();
      const id = ids.shift();
      return getDataForPeriod(id).then(function (items) {
        (items || []).forEach(function (it) {
          const key = JSON.stringify(it);
          if (seen.has(key)) return;
          seen.add(key);
          const d = itemDate(it);
          if (d && (d < startDate || d > endDate)) return;
          all.push(it);
        });
      }).catch(function (err) {
        failed++;
        log(formatCaught('Periode', err, '/sec/nl/sec/transactions'));
      }).then(function () {
        done++;
        showResult('Periodes opgehaald: ' + done + ' (' + all.length + ' transacties' + (failed ? ', ' + failed + ' mislukt' : '') + ')', 'ok');
        return next();
      });
    }
    return next().then(function () {
      log('Eigen periode klaar: ' + all.length + ' transacties, ' + failed + ' periodes mislukt');
      if (!all.length && failed) {
        const err = new Error('alle periodes mislukt');
        err.icsPath = '/sec/nl/sec/transactions';
        throw err;
      }
      return all;
    });
  }

  function progressSpanFor(element) {
    let span = element.querySelector('.bulk-progress');
    if (!span) {
      const label = element.querySelector('span');
      span = document.createElement('span');
      span.className = 'bulk-progress';
      if (label) label.appendChild(span);
      else element.appendChild(span);
    }
    return span;
  }

  function getYearItems(year, element) {
    log('getYearItems for year');
    const yearData = periodsByYear[year];
    if (!yearData || !yearData.periods.length) {
      log('No periods found for year');
      return Promise.resolve([]);
    }
    const periodsToFetch = yearData.periods.slice();
    const totalPeriods = periodsToFetch.length;
    const progressSpan = element ? progressSpanFor(element) : null;
    if (progressSpan) progressSpan.textContent = '(0/' + totalPeriods + ')';
    const allItems = [];
    let fetchedCount = 0;

    function fetchNext() {
      if (!periodsToFetch.length) {
        if (progressSpan) progressSpan.textContent = '';
        return Promise.resolve(allItems);
      }
      const periodObj = periodsToFetch.shift();
      const periodId = (periodObj.currentPeriod ? 'cur-' : '') + periodObj.period;
      return getDataForPeriod(periodId).then(items => {
        fetchedCount++;
        if (progressSpan) progressSpan.textContent = '(' + fetchedCount + '/' + totalPeriods + ')';
        if (items && items.length) {
          for (let i = 0; i < items.length; i++) allItems.push(items[i]);
        }
        return fetchNext();
      });
    }
    return fetchNext();
  }

  function showResult(text, kind) {
    const box = qs('.ics-ff-result');
    box.hidden = false;
    box.classList.remove('is-ok', 'is-error');
    if (kind === 'ok') box.classList.add('is-ok');
    if (kind === 'error') box.classList.add('is-error');
    box.textContent = text;
  }

  function normalizeHost(value) {
    return String(value || '').trim().replace(/\/+$/, '');
  }

  function getHost() {
    const host = normalizeHost(GM_getValue(STORE_HOST, DEFAULT_HOST) || DEFAULT_HOST);
    return host || DEFAULT_HOST;
  }

  function ensureSecret() {
    let secret = GM_getValue(STORE_SECRET, '');
    if (!secret) {
      secret = window.prompt('Autoupload secret');
      if (secret === null) return '';
      secret = String(secret);
      if (secret) GM_setValue(STORE_SECRET, secret);
    }
    return secret || '';
  }

  function ensureConfigJson() {
    let raw = GM_getValue(STORE_CONFIG, '');
    if (!raw || !String(raw).trim()) {
      raw = window.prompt('Import config JSON');
      if (raw === null) return '';
      raw = String(raw).trim();
      if (raw) GM_setValue(STORE_CONFIG, raw);
    }
    return String(raw || '').trim();
  }

  function postToFirefly(csv, filename) {
    if (!csv) {
      showResult('Geen transacties om te versturen (gereserveerde transacties worden altijd overgeslagen).', 'error');
      return Promise.resolve();
    }
    const host = getHost();
    if (!/^https?:\/\//i.test(host)) {
      showResult('Ongeldige Firefly host. Stel die in via het Tampermonkey-menu.', 'error');
      return Promise.resolve();
    }
    const secret = ensureSecret();
    if (!secret) {
      showResult('Geen autoupload-secret. Vul die in via het Tampermonkey-menu of de prompt.', 'error');
      return Promise.resolve();
    }
    const configRaw = ensureConfigJson();
    if (!configRaw) {
      showResult('Geen import config JSON. Plak die via het Tampermonkey-menu of de prompt.', 'error');
      return Promise.resolve();
    }
    try {
      JSON.parse(configRaw);
    } catch (e) {
      showResult('Import config JSON is ongeldig.', 'error');
      return Promise.resolve();
    }

    // Autoupload format (docs): POST {host}/autoupload?secret=...
    // multipart fields: importable = CSV file, json = import config file.
    // https://docs.firefly-iii.org/how-to/data-importer/advanced/post/
    const form = new FormData();
    form.append('importable', new Blob([csv], { type: 'text/csv' }), filename || 'ics-export.csv');
    form.append('json', new Blob([configRaw], { type: 'application/json' }), 'import-config.json');

    const safeUrl = host + '/autoupload';
    showResult('Versturen naar ' + safeUrl + ' …', '');
    log('POST /autoupload');

    return new Promise(resolve => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: safeUrl + '?secret=' + encodeURIComponent(secret),
        data: form,
        headers: { 'Accept': 'application/json' },
        timeout: 300000,
        onload: function (res) {
          const status = res.status;
          const body = res.responseText || '';
          const kind = status >= 200 && status < 300 ? 'ok' : 'error';
          showResult('HTTP ' + status + '\n' + body, kind);
          log('autoupload HTTP ' + status);
          resolve();
        },
        onerror: function () {
          showResult('Netwerkfout bij POST ' + safeUrl, 'error');
          log('autoupload network error');
          resolve();
        },
        ontimeout: function () {
          showResult('Timeout bij POST ' + safeUrl, 'error');
          log('autoupload timeout');
          resolve();
        }
      });
    });
  }

  function registerMenu() {
    GM_registerMenuCommand('Firefly host', function () {
      const current = getHost();
      const next = window.prompt('Firefly host', current);
      if (next === null) return;
      const host = normalizeHost(next);
      if (host) GM_setValue(STORE_HOST, host);
    });
    GM_registerMenuCommand('Autoupload secret', function () {
      const next = window.prompt('Autoupload secret', '');
      if (next === null) return;
      if (String(next)) GM_setValue(STORE_SECRET, String(next));
    });
    GM_registerMenuCommand('ICS rekeningnummer', function () {
      const next = window.prompt('ICS rekeningnummer (leeg = automatisch)', GM_getValue(STORE_ACCOUNT, '') || '');
      if (next === null) return;
      const digits = digitsOf(next);
      if (!digits) {
        GM_setValue(STORE_ACCOUNT, '');
        log('Cleared stored account number');
        return;
      }
      if (digits.length < 6) {
        alert('Dat lijkt op de laatste cijfers van de kaart, niet het ICS-rekeningnummer (minstens 6 cijfers). Niet opgeslagen.');
        log('stored account number looks like a card suffix, ignoring');
        return;
      }
      GM_setValue(STORE_ACCOUNT, digits);
    });
    GM_registerMenuCommand('Wis ICS rekeningnummer', function () {
      GM_setValue(STORE_ACCOUNT, '');
      log('Cleared stored account number');
    });
    GM_registerMenuCommand('Import config JSON', function () {
      const current = GM_getValue(STORE_CONFIG, '') || '';
      const next = window.prompt('Import config JSON', current);
      if (next === null) return;
      GM_setValue(STORE_CONFIG, String(next).trim());
    });
  }

  function filterPeriodList() {
    const sel = qs('#jaren').value;
    const listEl = qs('.overzichten');
    const customEl = qs('.custom-range');
    if (sel === 'custom') {
      listEl.style.display = 'none';
      customEl.style.display = '';
      return;
    }
    listEl.style.display = '';
    customEl.style.display = 'none';
    listEl.querySelectorAll('li').forEach(node => {
      const itemYear = node.getAttribute('data-year');
      const isBulkOption = node.classList.contains('bulk-option');
      const isYearBulk = isBulkOption && itemYear !== 'all';
      if (sel === 'all') {
        if (isYearBulk) node.classList.add('hidden');
        else node.classList.remove('hidden');
      } else if (itemYear === sel) {
        node.classList.remove('hidden');
      } else {
        node.classList.add('hidden');
      }
    });
  }

  function makePeriodItem(opts) {
    const li = document.createElement('li');
    if (opts.bulk) li.className = 'bulk-option';
    li.setAttribute('data-period', opts.periodId);
    li.setAttribute('data-year', opts.year);

    const label = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = opts.title;
    label.appendChild(strong);
    if (opts.star) label.appendChild(document.createTextNode('*'));
    label.appendChild(document.createTextNode(' (' + opts.range + ')'));
    li.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'ics-row-actions';

    const dl = document.createElement('a');
    dl.className = 'ics-exporter-dl';
    dl.setAttribute('data-period', opts.periodId);
    dl.textContent = 'DL';
    actions.appendChild(dl);

    const ff = document.createElement('button');
    ff.type = 'button';
    ff.className = 'ics-exporter-ff';
    ff.textContent = 'Naar Firefly';
    ff.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      sendPeriodToFirefly(li, opts.periodId, ff);
    });
    actions.appendChild(ff);

    li.appendChild(actions);
    return li;
  }

  function loadCsvForPeriod(periodId, element) {
    if (periodId.slice(0, 5) === 'year-') {
      return getYearItems(periodId.slice(5), element);
    }
    return getDataForPeriod(periodId);
  }

  function handleDownloadClick(li) {
    const period = li.getAttribute('data-period');
    log('DL click');
    const done = function (items) {
      if (!items || !items.length) {
        alert('Geen transacties gevonden in deze periode');
        return;
      }
      const csv = toCsv(items, false);
      if (!csv) {
        alert('Geen transacties gevonden in deze periode');
        return;
      }
      li.classList.add('loaded');
      const filename = (period.slice(0, 5) === 'year-' ? period.slice(5) : period) + '.csv';
      prepareDownloadLink(li.querySelector('.ics-exporter-dl'), filename, csv);
    };
    loadCsvForPeriod(period, li).then(done).catch(function (err) {
      reportError('Transacties', err, '/sec/nl/sec/transactions');
      alert('Fout bij ophalen van transacties');
    });
  }

  function sendPeriodToFirefly(li, periodId, btn) {
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'Bezig…';
    const filename = (periodId.slice(0, 5) === 'year-' ? periodId.slice(5) : periodId) + '.csv';
    loadCsvForPeriod(periodId, li).then(function (items) {
      if (!items || !items.length) {
        showResult('Geen transacties gevonden in deze periode.', 'error');
        return;
      }
      // Firefly uploads always skip reserved transactions (typeOfTransaction
      // 'A' and batchSequenceNr '-1').
      const csv = toCsv(items, true);
      return postToFirefly(csv, filename);
    }).catch(function (err) {
      reportError('Transacties', err, '/sec/nl/sec/transactions');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = original;
    });
  }

  function readCustomDates() {
    const startDate = qs('#start-date').value;
    const endDate = qs('#end-date').value;
    if (!startDate || !endDate) {
      alert('Vul beide datums in');
      return null;
    }
    if (startDate > endDate) {
      alert('Startdatum moet voor einddatum liggen');
      return null;
    }
    return { startDate, endDate };
  }

  function bindUi() {
    qs('#jaren').addEventListener('change', filterPeriodList);

    panel.addEventListener('click', function (ev) {
      const li = ev.target.closest('ul.overzichten li');
      if (!li || !panel.contains(li)) return;
      if (ev.target.closest('.ics-exporter-ff')) return;
      if (li.classList.contains('loaded') && ev.target.closest('.ics-exporter-dl')) return;
      if (li.classList.contains('loaded')) return;
      ev.preventDefault();
      handleDownloadClick(li);
    });

    qs('#custom-download').addEventListener('click', function (ev) {
      ev.preventDefault();
      const range = readCustomDates();
      if (!range) return;
      const skipReserved = qs('#skip-reserved').checked;
      const btn = qs('#custom-download');
      btn.disabled = true;
      btn.textContent = 'Downloaden...';
      getCustomRangeItems(range.startDate, range.endDate).then(function (items) {
        if (!items || !items.length) {
          alert('Geen transacties gevonden in deze periode');
          return;
        }
        const csv = toCsv(items, skipReserved);
        if (!csv) {
          alert('Geen transacties gevonden (alleen gereserveerde transacties in deze periode)');
          return;
        }
        const filename = 'ICS_' + range.startDate + '_' + range.endDate + '.csv';
        downloadCsv(filename, csv);
      }).catch(function (err) {
        reportError('Transacties', err, '/sec/nl/sec/transactions');
        alert('Fout bij ophalen van transacties');
      }).then(function () {
        btn.disabled = false;
        btn.textContent = 'Download';
      });
    });

    qs('#custom-firefly').addEventListener('click', function (ev) {
      ev.preventDefault();
      const range = readCustomDates();
      if (!range) return;
      const btn = qs('#custom-firefly');
      btn.disabled = true;
      btn.textContent = 'Bezig…';
      const filename = 'ICS_' + range.startDate + '_' + range.endDate + '.csv';
      getCustomRangeItems(range.startDate, range.endDate).then(function (items) {
        if (!items || !items.length) {
          showResult('Geen transacties gevonden in deze periode.', 'error');
          return;
        }
        const csv = toCsv(items, true);
        return postToFirefly(csv, filename);
      }).catch(function (err) {
        reportError('Transacties', err, '/sec/nl/sec/transactions');
      }).then(function () {
        btn.disabled = false;
        btn.textContent = 'Naar Firefly';
      });
    });
  }

  function loadPeriods(data) {
    const list = qs('.overzichten');
    list.textContent = '';
    years = [];
    periodsByYear = {};
    firstPeriod = null;
    lastPeriod = null;

    if (data && data.length) {
      const box = qs('.ics-ff-result');
      if (box) { box.hidden = true; box.textContent = ''; box.classList.remove('is-ok', 'is-error'); }
      data.forEach(function (period) {
        const year = period.period.slice(0, 4);
        if (years.indexOf(year) === -1) {
          years.push(year);
          periodsByYear[year] = { periods: [], startDate: null, endDate: null };
        }
        periodsByYear[year].periods.push(period);
        if (periodsByYear[year].startDate === null || period.startDatePeriod < periodsByYear[year].startDate) {
          periodsByYear[year].startDate = period.startDatePeriod;
        }
        if (periodsByYear[year].endDate === null || period.endDatePeriod > periodsByYear[year].endDate) {
          periodsByYear[year].endDate = period.endDatePeriod;
        }
        if (firstPeriod === null) firstPeriod = period;
        lastPeriod = period;
      });

      list.appendChild(makePeriodItem({
        bulk: true,
        periodId: 'all-' + lastPeriod.period,
        year: 'all',
        title: 'Alle',
        range: lastPeriod.startDatePeriod + ' t/m ' + firstPeriod.endDatePeriod
      }));

      years.sort().reverse();
      years.forEach(function (year) {
        const yearData = periodsByYear[year];
        list.appendChild(makePeriodItem({
          bulk: true,
          periodId: 'year-' + year,
          year: year,
          title: year,
          range: yearData.startDate + ' t/m ' + yearData.endDate
        }));
      });

      data.forEach(function (period) {
        const year = period.period.slice(0, 4);
        list.appendChild(makePeriodItem({
          bulk: false,
          periodId: (period.currentPeriod ? 'cur-' : '') + period.period,
          year: year,
          title: period.period,
          star: !!period.currentPeriod,
          range: period.startDatePeriod + ' t/m ' + period.endDatePeriod
        }));
      });
    }

    const select = qs('#jaren');
    select.querySelectorAll('option[data-year-option]').forEach(o => o.remove());
    ensureEigenPeriodeOption();
    let highestYear = 0;
    years.forEach(function (year) {
      const opt = document.createElement('option');
      opt.value = year;
      opt.textContent = year;
      opt.setAttribute('data-year-option', '1');
      select.appendChild(opt);
      if (year > highestYear) highestYear = year;
    });
    if (highestYear) {
      select.value = String(highestYear);
      filterPeriodList();
    } else {
      showEigenPeriode(true);
    }
  }

  let periodsRequestedFor = '';

  function getPeriods() {
    if (!isValidAccountNumber(cardNumber)) {
      const msg = 'Periodes overgeslagen: geen geldig rekeningnummer (minstens 6 cijfers).';
      log(msg);
      showResult(msg, 'error');
      showEigenPeriode(true);
      return;
    }
    if (periodsRequestedFor === String(cardNumber)) return;
    periodsRequestedFor = String(cardNumber);
    icsGet('/sec/nl/sec/periods', { accountNumber: cardNumber }).then(function (data) {
      loadPeriods(data);
    }).catch(function (err) {
      reportError('Periodes', err, '/sec/nl/sec/periods');
      showEigenPeriode(true);
    });
  }

  let uiShown = false;
  let loggedDomSuffix = false;

  function checkCardNumberNodes() {
    document.querySelectorAll('.account-number, [class*="account-number"], [class*="accountNumber"], [data-testid*="account"]').forEach(function (node) {
      const txt = (node.textContent || '').replace(/\s/g, '');
      const digits = digitsOf(txt);
      if (digits.length && digits.length < 6) {
        if (!loggedDomSuffix) {
          loggedDomSuffix = true;
          log('DOM value looks like a card suffix, ignoring');
        }
        return;
      }
      if (isValidAccountNumber(digits)) {
        setAccountNumber(digits, 'DOM');
      }
    });
  }

  function pickAccountNumber(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const named = ['accountNumber', 'accountId', 'number', 'account', 'rekeningnummer', 'rekeningNummer', 'id'];
    for (let i = 0; i < named.length; i++) {
      const val = obj[named[i]];
      if (isValidAccountNumber(val)) return digitsOf(val);
    }
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      if (!/account|number|rekening|id/i.test(keys[i])) continue;
      const val = obj[keys[i]];
      if (typeof val !== 'object' && isValidAccountNumber(val)) return digitsOf(val);
    }
    return '';
  }

  function listFromAccountsPayload(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    const nested = [data.accounts, data.items, data.content, data.data, data.accountList, data.allAccounts];
    for (let i = 0; i < nested.length; i++) {
      const v = nested[i];
      if (Array.isArray(v)) return v;
      if (v && typeof v === 'object' && Array.isArray(v.content)) return v.content;
      if (v && typeof v === 'object' && Array.isArray(v.items)) return v.items;
    }
    return [data];
  }

  function accountFromPayload(data, label) {
    const topKeys = Array.isArray(data)
      ? ['<array:' + data.length + '>']
      : (data && typeof data === 'object' ? Object.keys(data) : ['<' + typeof data + '>']);
    const list = listFromAccountsPayload(data);
    const first = list[0] && typeof list[0] === 'object' ? Object.keys(list[0]) : [];
    log(label + ' keys: ' + topKeys.join(', ') + ' first item keys: ' + (first.length ? first.join(', ') : '(none)'));
    for (let i = 0; i < list.length; i++) {
      const nr = pickAccountNumber(list[i]);
      if (nr) return nr;
    }
    const fallback = pickAccountNumber(data);
    if (fallback) return fallback;
    throw new Error('no accountNumber');
  }

  function tryAccountsApi() {
    const paths = ['/sec/nl/sec/allaccountsv2', '/sec/nl/sec/allaccounts'];
    const origins = icsOrigins();
    const attempts = [];
    origins.forEach(function (origin) {
      paths.forEach(function (path) {
        attempts.push({ origin: origin, path: path, withAccount: false });
        if (isValidAccountNumber(cardNumber)) {
          attempts.push({ origin: origin, path: path, withAccount: true });
        }
      });
    });

    let chain = Promise.reject(new Error('start'));
    attempts.forEach(function (attempt) {
      chain = chain.catch(function () {
        const params = attempt.withAccount ? { accountNumber: cardNumber } : {};
        const label = 'GET ' + attempt.origin + attempt.path + (attempt.withAccount ? ' (with accountNumber)' : '');
        log('Trying ' + label);
        return icsGet(attempt.path, params, attempt.origin).then(function (data) {
          return accountFromPayload(data, attempt.path);
        }).catch(function (err) {
          log(formatCaught('Accounts', err, attempt.path));
          throw err;
        });
      });
    });
    return chain;
  }

  function installPageApiHook() {
    if (window.__icsffMsgHooked) return;
    window.__icsffMsgHooked = true;
    window.addEventListener('message', function (ev) {
      if (ev.source !== window) {
        try { if (ev.source !== unsafeWindow) return; } catch (e) { return; }
      }
      const data = ev.data;
      if (!data || typeof data !== 'object' || typeof data.icsffApi !== 'string') return;
      log('page API: ' + data.icsffApi);
    });

    let target;
    try {
      target = unsafeWindow;
    } catch (e) {
      target = window;
    }
    if (!target || target.__icsffHooked) return;
    target.__icsffHooked = true;

    function interesting(url) {
      try {
        const u = new URL(String(url), window.location.href);
        const hay = u.pathname + u.search;
        return /\/sec\/|\/api\/|transaction|period|account/i.test(hay);
      } catch (e) {
        return /\/sec\/|\/api\/|transaction|period|account/i.test(String(url || ''));
      }
    }

    function mask(url) {
      try {
        const u = new URL(String(url), window.location.href);
        const search = u.search.replace(/\d+/g, '#');
        return u.pathname + search;
      } catch (e) {
        return String(url || '').replace(/\d+/g, '#');
      }
    }

    function report(method, url) {
      if (!url || !interesting(url)) return;
      window.postMessage({ icsffApi: String(method || 'GET').toUpperCase() + ' ' + mask(url) }, '*');
    }

    const ofetch = target.fetch;
    if (typeof ofetch === 'function') {
      target.fetch = function (input, init) {
        try {
          const url = typeof input === 'string' ? input : (input && input.url);
          const method = (init && init.method) || (input && input.method) || 'GET';
          report(method, url);
        } catch (e) { /* ignore */ }
        return ofetch.apply(this, arguments);
      };
    }

    const XHR = target.XMLHttpRequest;
    if (XHR && XHR.prototype && XHR.prototype.open) {
      const oxhr = XHR.prototype.open;
      XHR.prototype.open = function (method, url) {
        try { report(method, url); } catch (e) { /* ignore */ }
        return oxhr.apply(this, arguments);
      };
    }
    log('page API hook installed');
  }

  function showUI() {
    const first = !uiShown;
    if (first) {
      uiShown = true;
      panel.style.display = 'block';
      ensureEigenPeriodeOption();
      prefillCustomRange(false);
    }
    qs('span.card-no').textContent = isValidAccountNumber(cardNumber) ? String(cardNumber) : '?';
    if (isValidAccountNumber(cardNumber)) {
      getPeriods();
    } else if (first) {
      showEigenPeriode(true);
      const msg = 'Rekeningnummer niet gevonden of te kort (minstens 6 cijfers). Eigen periode staat klaar (2025-04-01 t/m vandaag). Zet het nummer via Tampermonkey-menu \'ICS rekeningnummer\' of wacht op auto-detect.';
      log(msg);
      showResult(msg, 'error');
    }
  }

  function getCardNumber() {
    log('Looking for card number');
    const stored = digitsOf(GM_getValue(STORE_ACCOUNT, '') || '');
    if (stored) {
      if (stored.length < 6) {
        log('stored account number looks like a card suffix, ignoring');
      } else {
        setAccountNumber(stored, 'settings');
        showUI();
      }
    }

    tryAccountsApi().then(function (nr) {
      if (!setAccountNumber(nr, 'accounts API')) return;
      showUI();
    }).catch(function () { log('Accounts API gave no card number'); });

    if (isValidAccountNumber(cardNumber) && uiShown) return;

    let tries = 0;
    cardNumberInterval = setInterval(function () {
      tries++;
      if (!isValidAccountNumber(cardNumber)) checkCardNumberNodes();
      if (isValidAccountNumber(cardNumber) || tries >= 20) {
        clearInterval(cardNumberInterval);
        log(isValidAccountNumber(cardNumber) ? 'Showing UI' : 'Showing UI without card number');
        showUI();
      }
    }, 500);
  }

  function bootICS() {
    if (!document.body || !document.head) return;
    if (document.getElementById('ics-exporter-style')) return;
    document.body.appendChild(panel);
    document.head.appendChild(style);
    bindUi();
    ensureEigenPeriodeOption();
    prefillCustomRange(false);
    getCardNumber();
  }

  function whenReady(fn) {
    if (document.body && document.head) fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }

  installPageApiHook();
  registerMenu();
  log('Loaded v' + VERSION);
  whenReady(bootICS);
})();
