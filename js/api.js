/* ============================================================================
 * js/api.js — Klien REST API Turbo2 (CORS-safe POST text/plain, SWR, Batch)
 * Standar: gas-pro-api + gas-scale-turbo2 + gas-rahasia-script-properties
 * Tanpa iframe, tanpa google.script.run, bebas preflight OPTIONS!
 * ============================================================================ */
(function (global) {
  'use strict';

  const CFG = global.APP_CONFIG || {};
  const API_URL = String(CFG.GAS_API_URL || '').trim();
  const IS_CONFIGURED = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/i.test(API_URL);

  const READ_FNS = {
    getAuthStatus: 1,
    getBootstrapData: 1,
    refreshDocumentsData: 1,
    listGeminiModels: 1,
    getDocumentExportBase64: 1,
    fetchJobAlertsFromGmail: 1,
    listBackups: 1,
    previewMigration: 1
  };

  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return h;
  }

  function delay(ms) {
    return new Promise(ok => setTimeout(ok, ms));
  }

  const API = {
    url: API_URL,
    configured: IS_CONFIGURED,
    token: '',
    lastMs: 0,
    versiServer: '',
    epoch: 0,
    cache: {},
    inflight: {},
    batchQueue: null,
    SEGAR_MS: 30000,

    setToken(t) {
      this.token = t || '';
      try {
        if (t) sessionStorage.setItem('mc_pro_tok', t);
        else sessionStorage.removeItem('mc_pro_tok');
      } catch (e) {}
    },

    getToken() {
      if (this.token) return this.token;
      try { this.token = sessionStorage.getItem('mc_pro_tok') || ''; } catch (e) {}
      return this.token;
    },

    clearCache() {
      this.cache = {};
      this.inflight = {};
      this.epoch++;
    },

    // Ping ringan no-cors agar mesin GAS & L1 cache hangat saat user membuka halaman PIN
    hangatkan(lingkup) {
      if (!this.configured) return;
      try {
        const k = 'mc_warm_' + (lingkup || 'boot');
        const t = Number(sessionStorage.getItem(k) || 0);
        if (Date.now() - t < 240000) return;
        sessionStorage.setItem(k, String(Date.now()));
        fetch(this.url + '?w=' + encodeURIComponent(lingkup || 'boot'), { mode: 'no-cors' }).catch(() => {});
      } catch (e) {}
    },

    async _send(reqBody, opts, attempt) {
      if (!this.configured) {
        return { ok: false, success: false, message: 'GAS_API_URL belum diatur di js/config.js. Berjalan dalam mode pratinjau lokal.', offline: true };
      }
      const ctrl = global.AbortController ? new AbortController() : null;
      const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, (opts && opts.timeoutMs) || 60000);
      const canRetry = Boolean(reqBody.action === 'batch' || (reqBody.payload && READ_FNS[reqBody.payload.fn]));

      try {
        const res = await fetch(this.url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // WAJIB text/plain (tanpa preflight CORS!)
          body: JSON.stringify(reqBody),
          redirect: 'follow',
          signal: ctrl ? ctrl.signal : undefined
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        let json;
        try {
          json = JSON.parse(text);
        } catch (e) {
          throw new Error('Respons server bukan JSON. Pastikan akses Web App diatur ke "Siapa saja" dan URL berakhiran /exec.');
        }
        if (json.tokenBaru) this.setToken(json.tokenBaru);
        if (json.ms != null) this.lastMs = json.ms;
        if (json.v) this.versiServer = json.v;
        if (!json.ok && json.error && json.error.code === 'SERVER_BUSY' && attempt < 2) {
          await delay(700 * (attempt + 1));
          return this._send(reqBody, opts, attempt + 1);
        }
        return json;
      } catch (err) {
        clearTimeout(timer);
        if (canRetry && attempt < 2) {
          await delay(600 * (attempt + 1));
          return this._send(reqBody, opts, attempt + 1);
        }
        const msg = err && err.name === 'AbortError'
          ? 'Server tidak merespons (batas waktu). Coba lagi.'
          : ((err && err.message) || 'Tidak dapat terhubung ke server REST API.');
        return { ok: false, success: false, message: msg, error: { code: 'NETWORK', message: msg } };
      }
    },

    async rpc(fnName, args, opts) {
      opts = opts || {};
      const safeArgs = Array.isArray(args) ? args : [];
      const token = this.getToken() || (safeArgs[0] && typeof safeArgs[0] === 'string' && safeArgs[0].includes('.') ? safeArgs[0] : '');
      const isRead = Boolean(READ_FNS[fnName]);
      const cacheKey = isRead && !opts.fresh ? (fnName + '|' + JSON.stringify(safeArgs.slice(1))) : '';

      // SWR: tampilkan cepat dari memori jika masih segar
      if (cacheKey && this.cache[cacheKey] && !this.cache[cacheKey].dirty && (Date.now() - this.cache[cacheKey].t) < this.SEGAR_MS) {
        return this.cache[cacheKey].res;
      }

      const payload = { fn: fnName, args: safeArgs };
      if (opts.fresh) payload._fresh = true;
      if (opts.sesudah) payload._sesudah = opts.sesudah;

      const req = { action: 'rpc', token: token, payload: payload };
      const ep = this.epoch;
      const res = await this._send(req, opts, 0);

      if (res && res.ok) {
        if (isRead && cacheKey && ep === this.epoch) {
          this.cache[cacheKey] = { res: res, t: Date.now(), h: hashStr(JSON.stringify(res.data)) };
        } else if (!isRead && fnName !== 'aiDispatch') {
          this.epoch++;
          Object.keys(this.cache).forEach(k => { this.cache[k].dirty = true; });
        }
      }
      return res;
    },

    // Batch helper (maks. 10 aksi baca dalam 1 round-trip)
    batchRead(calls) {
      const token = this.getToken();
      return this._send({ action: 'batch', token: token, payload: { calls: calls.slice(0, 10) } }, {}, 0);
    },

    // Panggilan khusus /setup-ai-api
    ai(action, data) {
      const token = this.getToken();
      return this._send({ action: 'aiDispatch', token: token, payload: { action: action, data: data || {} } }, { timeoutMs: 60000 }, 0);
    }
  };

  global.MC_API = API;
})(window);
