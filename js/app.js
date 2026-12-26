/* ============================================================================
 * MyCareer — Client-Side SPA Engine (Zero Latency, Optimistic UI, Iframe Safe)
 * ============================================================================ */

const IS_GAS = Boolean(window.MC_API && window.MC_API.configured);
const IDLE_LIMIT_MS = 15 * 60 * 1000; // 15 menit auto-lock sesuai PRD 5.0
const JOB_STATUSES = [
  { id: 'Wishlist', dot: '#8E91A6', chip: 'chip-waiting', label: 'Menunggu' },
  { id: 'Applied', dot: '#5FD0D6', chip: 'chip-active', label: 'Aktif' },
  { id: 'Interview User', dot: '#5B4BE5', chip: 'chip-lavender', label: 'Interview' },
  { id: 'Offering', dot: '#22C55E', chip: 'chip-active', label: 'Offer' },
  { id: 'Rejected/Archived', dot: '#DC2626', chip: 'chip-rejected', label: 'Arsip' }
];

const AppState = {
  sessionToken: null,
  isUnlocked: false,
  pinMode: 'verify', // 'create' | 'verify'
  pinBuffer: '',
  pinLockTimer: null,
  idleTimer: null,

  currentSection: 'dashboard',
  dashTab: 'populer',
  rightProfileTab: 'kerja',
  trackerView: 'kanban',
  profileTab: 'identitas',
  tailorSource: 'tracker',
  docTab: 'ALL',
  activeDocId: null,
  intFilter: 'ALL',
  intLang: 'ID',
  trSrcLang: 'ID',
  trDstLang: 'EN',
  reportSort: { key: 'appliedAt', dir: 'desc' },
  reportPage: 1,
  reportPageSize: 8,

  pendingSyncCount: 0,
  lastTailorResult: null,
  lastMigPreviewReady: false,

  data: {
    config: {},
    profile: [],
    experiences: [],
    education: [],
    skills: [],
    contacts: [],
    searchPresets: [],
    jobs: [],
    activities: [],
    documents: [],
    salary: [],
    interviewBank: [],
    folders: {},
    gemini: { configured: false, maskedKey: '' }
  },
  translateHistory: [],
  searchHistory: [],
  searchPortals: ['ALL'],
  searchLocations: ['Jakarta'],
  searchRoles: [],
  curatedJobs: [],
  selectedCuratedIds: []
};

// ============================================================================
// 1. UTILITAS INTI (ESCAPE XSS, FORMAT, TOAST, CACHE, ICON)
// ============================================================================

function esc(val) {
  return String(val === undefined || val === null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ico(name, cls) {
  return `<svg class="ico ${cls || ''}"><use href="#ic-${name}"/></svg>`;
}

function initials(str) {
  const words = String(str || 'MC').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return String(words[0] || 'MC').slice(0, 2).toUpperCase();
}

function formatRupiah(num) {
  const n = Math.round(Number(num) || 0);
  return 'Rp ' + n.toLocaleString('id-ID');
}

function formatShortJt(num) {
  const n = Number(num) || 0;
  return 'Rp ' + (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + ' Jt';
}

/**
 * Mengonversi nilai tanggal dari Sheets / ISO UTC menjadi "YYYY-MM" di zona Asia/Jakarta
 * agar 2026-03-31T17:00:00.000Z tetap terbaca akurat sebagai "2026-04" (Apr 2026).
 */
function toYearMonth(val) {
  if (!val) return '';
  const str = String(val).trim();
  const ym = str.match(/^(\d{4})-(\d{2})$/);
  if (ym) return `${ym[1]}-${ym[2]}`;
  const d = new Date(str);
  if (isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', timeZone: 'Asia/Jakarta'
    }).formatToParts(d);
    const y = (parts.find(p => p.type === 'year') || {}).value;
    const m = (parts.find(p => p.type === 'month') || {}).value;
    if (y && m) return `${y}-${m}`;
  } catch (e) {}
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Format tampilan tanggal pengalaman kerja menjadi "Bulan Tahun" saja (contoh: Apr 2026).
 */
function formatMonthYear(val, lang) {
  const ym = toYearMonth(val);
  if (!ym) return '';
  const parts = ym.split('-');
  const year = parts[0];
  const idx = Number(parts[1]) - 1;
  const monthsId = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const monthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const list = lang === 'EN' ? monthsEn : monthsId;
  return (idx >= 0 && idx < 12) ? `${list[idx]} ${year}` : ym;
}

function formatExpRange(startVal, endVal, lang) {
  const present = lang === 'EN' ? 'Present' : 'Sekarang';
  const s = formatMonthYear(startVal, lang);
  const e = endVal ? formatMonthYear(endVal, lang) : present;
  return s ? `${s} – ${e}` : e;
}

/**
 * Mengelompokkan pengalaman dengan nama perusahaan sama (case-insensitive) ke dalam 1 grup.
 */
function groupExperiencesByCompany(items) {
  const map = {};
  const groups = [];
  (items || []).forEach(e => {
    const compName = String(e.company || 'Lainnya').trim();
    const key = compName.toLowerCase();
    if (!map[key]) {
      map[key] = {
        company: compName,
        roles: [],
        earliestStart: '',
        latestEnd: '',
        isCurrent: false,
        sortKey: ''
      };
      groups.push(map[key]);
    }
    const g = map[key];
    const sKey = toYearMonth(e.startDate);
    const eKey = e.endDate ? toYearMonth(e.endDate) : '9999-12';
    g.roles.push(e);
    if (sKey && (!g.earliestStart || sKey < g.earliestStart)) g.earliestStart = sKey;
    if (!e.endDate) g.isCurrent = true;
    else if (!g.latestEnd || eKey > g.latestEnd) g.latestEnd = eKey;
    if (eKey > g.sortKey) g.sortKey = eKey;
  });

  groups.forEach(g => {
    g.roles.sort((a, b) => {
      const ae = a.endDate ? toYearMonth(a.endDate) : '9999-12';
      const be = b.endDate ? toYearMonth(b.endDate) : '9999-12';
      if (be !== ae) return be.localeCompare(ae);
      return toYearMonth(b.startDate).localeCompare(toYearMonth(a.startDate));
    });
  });
  groups.sort((a, b) => String(b.sortKey).localeCompare(String(a.sortKey)));
  return groups;
}

function formatShortDate(iso) {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
  } catch (e) {
    return String(iso).slice(0, 10);
  }
}

function formatTimeRange(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const h2 = String((d.getHours() + 1) % 24).padStart(2, '0');
  return `${h}:${m} - ${h2}:${m}`;
}

function uid(prefix) {
  return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

function showToast(message, type) {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const t = document.createElement('div');
  t.className = 'toast ' + (type || 'success');
  const icName = type === 'error' ? 'alert' : (type === 'warn' ? 'alert' : 'check-circle');
  t.innerHTML = `${ico(icName, 'ico-sm')}<span>${esc(message)}</span>`;
  stack.appendChild(t);
  setTimeout(() => {
    t.style.opacity = '0';
    setTimeout(() => t.remove(), 220);
  }, 2800);
}

function copyText(text, label) {
  const val = String(text || '');
  if (!val) { showToast('Tidak ada teks untuk disalin.', 'warn'); return; }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(val)
      .then(() => showToast((label ? label + ' ' : '') + 'berhasil disalin!', 'success'))
      .catch(() => fallbackCopy(val, label));
  } else {
    fallbackCopy(val, label);
  }
}

function fallbackCopy(val, label) {
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); showToast((label ? label + ' ' : '') + 'berhasil disalin!', 'success'); }
  catch (e) { showToast('Gagal menyalin teks.', 'error'); }
  ta.remove();
}

function copyProfileField(id, lang) {
  const r = (AppState.data.profile || []).find(x => x.id === id);
  if (!r) return;
  copyText(lang === 'EN' ? (r.valueEn || r.valueId) : r.valueId, r.field);
}

function copyTranslationItem(id) {
  const h = (AppState.translateHistory || []).find(x => x.id === id);
  if (h) copyText(h.res, 'Terjemahan');
}

function copyInterviewAnswer(id) {
  const i = (AppState.data.interviewBank || []).find(x => x.id === id);
  if (!i) return;
  const ans = AppState.intLang === 'EN' ? (i.answerEn || i.answerId) : i.answerId;
  copyText(ans, 'Jawaban');
}

function copyTextValue(elId) {
  const el = document.getElementById(elId);
  if (el) copyText(el.value, 'Teks');
}

function persistLocalCache() {
  try {
    localStorage.setItem('mycareer_cache_v1', JSON.stringify(AppState.data));
    localStorage.setItem('mycareer_tr_hist_v1', JSON.stringify(AppState.translateHistory.slice(0, 30)));
    localStorage.setItem('mycareer_search_hist_v1', JSON.stringify(AppState.searchHistory.slice(0, 30)));
  } catch (e) {}
}

function loadLocalCache() {
  try {
    const raw = localStorage.getItem('mycareer_cache_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') AppState.data = Object.assign(AppState.data, parsed);
    }
    const hist = localStorage.getItem('mycareer_tr_hist_v1');
    if (hist) AppState.translateHistory = JSON.parse(hist) || [];
    const shist = localStorage.getItem('mycareer_search_hist_v1');
    if (shist) AppState.searchHistory = JSON.parse(shist) || [];
  } catch (e) {}
}

function setSyncState(delta, label) {
  AppState.pendingSyncCount = Math.max(0, AppState.pendingSyncCount + delta);
  const pill = document.getElementById('syncIndicator');
  const txt = document.getElementById('syncText');
  if (!pill || !txt) return;
  if (AppState.pendingSyncCount > 0) {
    txt.textContent = label || 'Menyinkronkan ke Sheets...';
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }
}

function callGas(fnName, args, onSuccess, onError, opts) {
  const silent = opts && opts.silent;
  if (!IS_GAS) {
    if (onSuccess) onSuccess({ success: true, data: null, message: 'OK (Preview lokal)' });
    return;
  }
  if (!silent) setSyncState(1, opts && opts.label);
  window.MC_API.rpc(fnName, args || [], { fresh: Boolean(opts && opts.fresh) }).then(res => {
    if (!silent) setSyncState(-1);
    if (res && !res.success && (String(res.message || '').indexOf('SESSION_EXPIRED') > -1 || (res.error && res.error.code === 'AUTH_REQUIRED'))) {
      handleSessionExpired();
      return;
    }
    if (res && res.success) {
      if (res.tokenBaru) AppState.sessionToken = res.tokenBaru;
      if (onSuccess) onSuccess(res);
    } else {
      const msg = (res && res.message) || 'Terjadi kesalahan server.';
      showToast(msg, 'error');
      if (onError) onError(res);
    }
  }).catch(err => {
    if (!silent) setSyncState(-1);
    showToast('Koneksi server gagal: ' + ((err && err.message) || err), 'error');
    if (onError) onError(err);
  });
}

function handleSessionExpired() {
  if (window.MC_API) { window.MC_API.setToken(''); window.MC_API.clearCache(); }
  AppState.sessionToken = null;
  AppState.isUnlocked = false;
  window._aiSetupMounted = false;
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('pinScreen').classList.remove('hidden');
  showToast('Sesi berakhir karena tidak aktif 15 menit. Silakan masukkan PIN.', 'warn');
  initPinScreen();
}

// ============================================================================
// 2. TEMA TERANG / GELAP & AUTO-LOCK IDLE
// ============================================================================

function initTheme() {
  const saved = localStorage.getItem('mycareer_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  updateThemeUi(saved);
}

function toggleDarkMode() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('mycareer_theme', next);
  updateThemeUi(next);
}

function updateThemeUi(theme) {
  const icon = document.getElementById('themeIconSvg');
  const label = document.getElementById('themeLabel');
  if (icon) icon.innerHTML = `<use href="#ic-${theme === 'dark' ? 'sun' : 'moon'}"/>`;
  if (label) label.textContent = theme === 'dark' ? 'Mode Terang' : 'Mode Gelap';
}

function resetIdleTimer() {
  clearTimeout(AppState.idleTimer);
  if (!AppState.isUnlocked) return;
  AppState.idleTimer = setTimeout(() => {
    lockAppNow(true);
  }, IDLE_LIMIT_MS);
}

function bindIdleWatchers() {
  ['click', 'keydown', 'touchstart', 'scroll'].forEach(evt => {
    window.addEventListener(evt, () => {
      if (AppState.isUnlocked) resetIdleTimer();
    }, { passive: true });
  });
}

// ============================================================================
// 3. LAYAR KUNCI PIN 6 DIGIT (PRD 5.0)
// ============================================================================

function initPinScreen() {
  AppState.pinBuffer = '';
  renderPinDots(false);
  document.getElementById('pinErrorMsg').classList.add('hidden');
  const pinInp = document.getElementById('pinTextInput');
  if (pinInp) {
    pinInp.value = '';
    pinInp.type = 'password';
    setTimeout(() => { try { pinInp.focus(); } catch (e) {} }, 120);
  }

  if (!IS_GAS) {
    AppState.pinMode = 'verify';
    document.getElementById('pinTitle').textContent = 'Masukkan PIN Keamanan';
    document.getElementById('pinSubtitle').textContent = 'Lindungi data lamaran dan dokumen pribadimu';
    document.getElementById('pinDemoHint').classList.remove('hidden');
    return;
  }

  window.MC_API.hangatkan('boot');
  window.MC_API.rpc('getAuthStatus', []).then(res => {
    if (!res || !res.success) {
      document.getElementById('pinErrorMsg').textContent = (res && res.message) || 'Gagal memeriksa status keamanan.';
      document.getElementById('pinErrorMsg').classList.remove('hidden');
      return;
    }
    const d = res.data;
    if (!d.hasPin) {
      AppState.pinMode = 'create';
      document.getElementById('pinTitle').textContent = 'Buat PIN 6 Digit Baru';
      document.getElementById('pinSubtitle').textContent = 'Langkah pertama: amankan workspace MyCareer Anda';
    } else {
      AppState.pinMode = 'verify';
      document.getElementById('pinTitle').textContent = 'Masukkan PIN Keamanan';
      document.getElementById('pinSubtitle').textContent = 'Lindungi data lamaran dan dokumen pribadimu';
    }
    if (d.locked && d.remainingMs > 0) startLockoutCountdown(d.remainingMs);
    else clearLockoutBanner();
  }).catch(() => {
    document.getElementById('pinErrorMsg').textContent = 'Gagal memeriksa status keamanan.';
    document.getElementById('pinErrorMsg').classList.remove('hidden');
  });
}

function renderPinDots(isError) {
  const dots = document.querySelectorAll('#pinDots .pin-dot');
  dots.forEach((dot, i) => {
    dot.classList.toggle('filled', i < AppState.pinBuffer.length);
    dot.classList.toggle('error', Boolean(isError && i < AppState.pinBuffer.length));
  });
  const pinInp = document.getElementById('pinTextInput');
  if (pinInp && pinInp.value !== AppState.pinBuffer) {
    pinInp.value = AppState.pinBuffer;
  }
}

function onPinTextInput(el) {
  if (AppState.pinLockTimer) { el.value = ''; return; }
  const clean = String(el.value || '').replace(/\D/g, '').slice(0, 6);
  if (el.value !== clean) el.value = clean;
  AppState.pinBuffer = clean;
  document.getElementById('pinErrorMsg').classList.add('hidden');
  renderPinDots(false);
  if (AppState.pinBuffer.length === 6) {
    setTimeout(submitPinBuffer, 120);
  }
}

function togglePinVisibility() {
  const pinInp = document.getElementById('pinTextInput');
  if (!pinInp) return;
  pinInp.type = pinInp.type === 'password' ? 'text' : 'password';
  try { pinInp.focus(); } catch (e) {}
}

function pinPress(digit) {
  if (AppState.pinLockTimer) return;
  if (AppState.pinBuffer.length >= 6) return;
  AppState.pinBuffer += String(digit);
  document.getElementById('pinErrorMsg').classList.add('hidden');
  renderPinDots(false);
  if (AppState.pinBuffer.length === 6) {
    setTimeout(submitPinBuffer, 120);
  }
}

function pinBackspace() {
  if (AppState.pinLockTimer) return;
  AppState.pinBuffer = AppState.pinBuffer.slice(0, -1);
  renderPinDots(false);
}

function submitPinBuffer() {
  const pin = AppState.pinBuffer;
  if (!IS_GAS) {
    AppState.sessionToken = 'local-preview-token';
    unlockAppSuccess(true);
    return;
  }

  const fn = AppState.pinMode === 'create' ? 'createPin' : 'verifyPin';
  window.MC_API.clearCache();
  window.MC_API.rpc(fn, [pin], { sesudah: [['getBootstrapData', []]] }).then(res => {
    if (res && res.success) {
      AppState.sessionToken = res.data.sessionToken;
      window.MC_API.setToken(res.data.sessionToken);
      const bootRes = res.sesudah && res.sesudah[0];
      if (bootRes && bootRes.ok && bootRes.data) {
        window._prefetchedBootData = bootRes.data;
      }
      unlockAppSuccess(false);
    } else {
      AppState.pinBuffer = '';
      renderPinDots(true);
      const dots = document.getElementById('pinDots');
      dots.classList.add('shake');
      setTimeout(() => dots.classList.remove('shake'), 300);
      const msg = (res && res.message) || 'PIN tidak valid.';
      const errEl = document.getElementById('pinErrorMsg');
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
      if (res && res.data && res.data.locked && res.data.remainingMs) {
        startLockoutCountdown(res.data.remainingMs);
      }
    }
  }).catch(err => {
    AppState.pinBuffer = '';
    renderPinDots(false);
    const errEl = document.getElementById('pinErrorMsg');
    errEl.textContent = 'Koneksi gagal: ' + ((err && err.message) || err);
    errEl.classList.remove('hidden');
  });
}

function startLockoutCountdown(ms) {
  clearLockoutBanner();
  const banner = document.getElementById('pinLockBanner');
  const txt = document.getElementById('pinLockText');
  banner.classList.remove('hidden');
  document.querySelectorAll('.pin-key').forEach(k => k.disabled = true);
  const pinInp = document.getElementById('pinTextInput');
  const pinEye = document.getElementById('pinEyeBtn');
  if (pinInp) { pinInp.value = ''; pinInp.disabled = true; }
  if (pinEye) pinEye.disabled = true;
  let end = Date.now() + ms;
  const tick = () => {
    const left = Math.max(0, end - Date.now());
    const min = Math.floor(left / 60000);
    const sec = Math.floor((left % 60000) / 1000);
    txt.textContent = `Aplikasi terkunci sementara. Coba lagi dalam ${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    if (left <= 0) {
      clearLockoutBanner();
    }
  };
  tick();
  AppState.pinLockTimer = setInterval(tick, 1000);
}

function clearLockoutBanner() {
  if (AppState.pinLockTimer) {
    clearInterval(AppState.pinLockTimer);
    AppState.pinLockTimer = null;
  }
  document.getElementById('pinLockBanner').classList.add('hidden');
  document.querySelectorAll('.pin-key').forEach(k => k.disabled = false);
  const pinInp = document.getElementById('pinTextInput');
  const pinEye = document.getElementById('pinEyeBtn');
  if (pinInp) pinInp.disabled = false;
  if (pinEye) pinEye.disabled = false;
}

function unlockAppSuccess(isDemo) {
  AppState.isUnlocked = true;
  document.getElementById('pinScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  resetIdleTimer();

  // Muat cache lokal segera untuk pengalaman 0ms
  loadLocalCache();
  if (!AppState.data.jobs || AppState.data.jobs.length === 0) {
    AppState.data = buildDemoData();
  }
  renderAll();

  if (IS_GAS && !isDemo && window._prefetchedBootData) {
    const bd = window._prefetchedBootData;
    window._prefetchedBootData = null;
    AppState.data = bd;
    if (bd.config && bd.config.SEARCH_HISTORY) {
      try {
        const rh = JSON.parse(bd.config.SEARCH_HISTORY);
        if (Array.isArray(rh) && rh.length > 0) AppState.searchHistory = rh;
      } catch (e) {}
    }
    persistLocalCache();
    renderAll();
    maybeShowProgressPopup_();
  } else if (IS_GAS && !isDemo) {
    callGas('getBootstrapData', [AppState.sessionToken], res => {
      if (res.data) {
        AppState.data = res.data;
        if (res.data.config && res.data.config.SEARCH_HISTORY) {
          try {
            const remoteHist = JSON.parse(res.data.config.SEARCH_HISTORY);
            if (Array.isArray(remoteHist) && remoteHist.length > 0) {
              AppState.searchHistory = remoteHist;
            }
          } catch (e) {}
        }
        persistLocalCache();
        renderAll();
        maybeShowProgressPopup_();
      }
    }, null, { label: 'Memuat data terbaru...' });
  } else {
    showToast('Workspace MyCareer terbuka (Mode Pratinjau).', 'success');
    maybeShowProgressPopup_();
  }
}

function maybeShowProgressPopup_() {
  const cfg = AppState.data.config || {};
  if (cfg.SHOW_PROGRESS_POPUP === 'false') return;
  const jobs = AppState.data.jobs || [];
  const active = jobs.filter(j => j.status !== 'Rejected/Archived');
  const applied = jobs.filter(j => j.status === 'Applied' || j.status === 'Screening HR');
  const interview = jobs.filter(j => j.status === 'Interview User');
  const offering = jobs.filter(j => j.status === 'Offering');
  const nowTs = Date.now();
  const nextAct = (AppState.data.activities || [])
    .filter(a => /interview|telepon|screening|offer|tes|user/i.test(a.type || ''))
    .filter(a => { const t = Date.parse(a.date || ''); return !isNaN(t) && t >= nowTs - 3600000; })
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0];
  const nextJob = nextAct ? (jobs.find(j => j.id === nextAct.jobId) || {}) : {};
  const nameRec = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === 'nama lengkap');
  const firstName = nameRec && nameRec.valueId ? String(nameRec.valueId).trim().split(/\s+/)[0] : '';

  const sub = document.getElementById('pdSubtitle');
  if (sub) sub.textContent = firstName ? `Halo ${firstName}, berikut ringkasan progres lamaran terbaru Anda.` : 'Ringkasan progres lamaran terbaru Anda.';
  const cb = document.getElementById('pdDontShowAgain');
  if (cb) cb.checked = false;

  const body = document.getElementById('progressDigestBody');
  if (!body) return;
  body.innerHTML = `
    <div class="grid-2" style="gap:10px;">
      <div class="kpi-card" style="padding:12px 14px;">
        <div><div class="kpi-label">Lamaran Aktif</div><div class="kpi-value" style="font-size:22px;margin:2px 0 0;">${active.length}</div></div>
        <div class="kpi-icon kpi-blue" style="width:36px;height:36px;">${ico('send', 'ico-xs')}</div>
      </div>
      <div class="kpi-card" style="padding:12px 14px;">
        <div><div class="kpi-label">Applied</div><div class="kpi-value" style="font-size:22px;margin:2px 0 0;">${applied.length}</div></div>
        <div class="kpi-icon kpi-lavender" style="width:36px;height:36px;">${ico('check-circle', 'ico-xs')}</div>
      </div>
      <div class="kpi-card" style="padding:12px 14px;">
        <div><div class="kpi-label">Interview User</div><div class="kpi-value" style="font-size:22px;margin:2px 0 0;">${interview.length}</div></div>
        <div class="kpi-icon kpi-yellow" style="width:36px;height:36px;">${ico('calendar', 'ico-xs')}</div>
      </div>
      <div class="kpi-card" style="padding:12px 14px;">
        <div><div class="kpi-label">Offering</div><div class="kpi-value" style="font-size:22px;margin:2px 0 0;">${offering.length}</div></div>
        <div class="kpi-icon kpi-pink" style="width:36px;height:36px;">${ico('wallet', 'ico-xs')}</div>
      </div>
    </div>
    <div class="tr-schedule-card mt-md">
      <div class="tr-schedule-ico">${ico('calendar', 'ico-sm')}</div>
      <div class="min-w-0 flex-1">
        <div class="strong-sm">${nextAct ? `${esc(nextAct.type)}${nextJob.company && nextJob.company !== '-' ? ' — ' + esc(nextJob.company) : ''}` : 'Belum ada jadwal interview terdekat'}</div>
        <div class="caption-muted">${nextAct ? `${esc(formatShortDate(nextAct.date))}${formatTimeRange(nextAct.date) ? ' • ' + esc(formatTimeRange(nextAct.date)) : ''}` : 'Tambahkan jadwal dari Tracker saat mendapat undangan HR.'}</div>
      </div>
    </div>
  `;
  openModal('modalProgressDigest');
}

function toggleProgressPopupSetting(enabled) {
  const val = enabled ? 'true' : 'false';
  AppState.data.config = AppState.data.config || {};
  AppState.data.config.SHOW_PROGRESS_POPUP = val;
  persistLocalCache();
  const sCheck = document.getElementById('showProgressPopupCheck');
  if (sCheck) sCheck.checked = enabled;
  if (IS_GAS) callGas('saveConfigBatch', [AppState.sessionToken, { SHOW_PROGRESS_POPUP: val }], null, null, { silent: true });
  showToast(enabled ? 'Pop-up perkembangan lamaran diaktifkan saat masuk.' : 'Pop-up perkembangan lamaran disembunyikan.', 'success');
}

function lockAppNow(auto) {
  if (IS_GAS && AppState.sessionToken) {
    window.MC_API.rpc('lockSession', [AppState.sessionToken]).catch(() => {});
  }
  if (window.MC_API) { window.MC_API.setToken(''); window.MC_API.clearCache(); }
  AppState.sessionToken = null;
  AppState.isUnlocked = false;
  window._aiSetupMounted = false;
  clearTimeout(AppState.idleTimer);
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('pinScreen').classList.remove('hidden');
  initPinScreen();
  showToast(auto ? 'Terkunci otomatis setelah 15 menit tidak aktif.' : 'Aplikasi berhasil dikunci.', 'success');
}

// Keyboard support pada layar PIN
document.addEventListener('keydown', e => {
  if (AppState.isUnlocked) return;
  if (!document.getElementById('modalForgotPin').classList.contains('hidden')) return;
  if (document.activeElement && document.activeElement.id === 'pinTextInput') {
    if (e.key === 'Enter' && AppState.pinBuffer.length === 6) submitPinBuffer();
    return;
  }
  if (/^\d$/.test(e.key)) pinPress(e.key);
  else if (e.key === 'Backspace') pinBackspace();
  else if (e.key === 'Enter' && AppState.pinBuffer.length === 6) submitPinBuffer();
});

// ============================================================================
// 4. DATA CONTOH (HANYA UNTUK PRATINJAU LOKAL / FALLBACK PERTAMA)
// ============================================================================

function buildDemoData() {
  const now = new Date().toISOString();
  const daysAgo = d => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  const daysAhead = (d, h) => {
    const dt = new Date(Date.now() + d * 86400000);
    dt.setHours(h, 0, 0, 0);
    return dt.toISOString();
  };
  return {
    config: {
      APP_NAME: 'MyCareer',
      GEMINI_MODEL: 'gemini-2.5-flash',
      USER_HANDLE: '@nadia.ux',
      AVAILABILITY_STATUS: 'Available',
      SALARY_MIN: '15000000',
      SALARY_TARGET: '28000000',
      WORK_TYPES: JSON.stringify(['Full-time', 'Kontrak']),
      SHOW_PHOTO_CV: 'true',
      SHOW_REFERENCES_CV: 'false',
      REFERENCE_DEFAULT_TEXT: 'Tersedia atas permintaan',
      TAX_PTKP_CATEGORY: 'TK/0',
      BPJS_KES_RATE: '1',
      BPJS_KES_CAP: '12000000',
      BPJS_JHT_RATE: '2',
      BPJS_JP_RATE: '1',
      BPJS_JP_CAP: '10042300',
      LAST_BACKUP_AT: now,
      DAILY_TRIGGER_ENABLED: 'true'
    },
    profile: [
      { id: 'p1', field: 'Nama Lengkap', valueId: 'Nadia Larasati, S.Kom.', valueEn: 'Nadia Larasati, B.CS', category: 'identitas' },
      { id: 'p2', field: 'Jabatan Utama', valueId: 'Senior Product Designer', valueEn: 'Senior Product Designer', category: 'identitas' },
      { id: 'p3', field: 'Email', valueId: 'nadia.larasati@mycareer.id', valueEn: 'nadia.larasati@mycareer.id', category: 'identitas' },
      { id: 'p4', field: 'Telepon', valueId: '+62 812-3456-7890', valueEn: '+62 812-3456-7890', category: 'identitas' },
      { id: 'p5', field: 'Domisili', valueId: 'Jakarta Selatan, DKI Jakarta', valueEn: 'South Jakarta, Indonesia', category: 'identitas' },
      { id: 'p6', field: 'LinkedIn', valueId: 'https://linkedin.com/in/nadialarasati', valueEn: 'https://linkedin.com/in/nadialarasati', category: 'identitas' },
      { id: 'p7', field: 'Portfolio', valueId: 'https://nadia.design', valueEn: 'https://nadia.design', category: 'identitas' },
      { id: 'p8', field: 'Ringkasan Profesional', valueId: 'Senior Product Designer dengan pengalaman lebih dari 6 tahun merancang produk digital B2C dan SaaS di ekosistem teknologi Indonesia. Berfokus pada riset pengguna, sistem desain terukur, dan peningkatan konversi hingga 28% melalui pendekatan berbasis data.', valueEn: 'Senior Product Designer with 6+ years of experience crafting scalable B2C and SaaS digital products across Indonesia. Specialized in user research, design systems, and data-driven UX optimization that boosted checkout conversion by 28%.', category: 'summary' }
    ],
    experiences: [
      { id: 'e1', type: 'kerja', company: 'GoKarya', role: 'Senior Product Designer', startDate: '2021-05', endDate: '', bulletsJson: JSON.stringify(['Merancang ulang alur pemesanan dan pembayaran aplikasi mobile sehingga konversi checkout meningkat 28%.', 'Membangun dan memelihara Design System lintas 4 tim produk menggunakan Figma tokens.']), tags: 'Figma, Design System, Checkout' },
      { id: 'e2', type: 'kerja', company: 'TokoPintar', role: 'UI/UX Designer', startDate: '2019-04', endDate: '2021-05', bulletsJson: JSON.stringify(['Melakukan wawancara pengguna dan membuat prototipe interaktif di Figma untuk menguji fitur sebelum dirilis.']), tags: 'Prototyping, SaaS' },
      { id: 'e3', type: 'proyek', company: 'Karsa UI Kit', role: 'Creator & Lead Designer', startDate: '2023-01', endDate: '2024-02', bulletsJson: JSON.stringify(['Merilis pustaka komponen open-source ramah WCAG AA dengan 1.200+ unduhan komunitas.']), tags: 'Accessibility, Figma' }
    ],
    education: [
      { id: 'ed1', type: 'pendidikan', institution: 'Institut Teknologi Bandung', title: 'S1 Desain Komunikasi Visual', address: 'Bandung, Jawa Barat', startYear: '2015', endYear: '2019', expiryDate: '' },
      { id: 'ed2', type: 'sertifikasi', institution: 'Google Career Certificates', title: 'Google UX Design Professional', address: 'Online', startYear: '2022', endYear: '2022', expiryDate: '' }
    ],
    skills: [
      { id: 's1', name: 'Figma', type: 'skill', level: 'Mahir' },
      { id: 's2', name: 'Design System', type: 'skill', level: 'Mahir' },
      { id: 's3', name: 'User Research', type: 'skill', level: 'Mahir' },
      { id: 's4', name: 'Prototyping', type: 'skill', level: 'Mahir' },
      { id: 's5', name: 'HTML/CSS Dasar', type: 'skill', level: 'Menengah' },
      { id: 's6', name: 'Jira & Agile', type: 'skill', level: 'Menengah' },
      { id: 's7', name: 'Bahasa Indonesia', type: 'bahasa', level: 'Native' },
      { id: 's8', name: 'Bahasa Inggris', type: 'bahasa', level: 'Profesional (IELTS 7.0)' }
    ],
    contacts: [
      { id: 'c1', type: 'referensi', name: 'Bima Wijaya', relation: 'Design Manager — GoKarya', phone: '+62 811-2233-4455', email: 'bima@example.com' },
      { id: 'c2', type: 'darurat', name: 'Siti Rahma', relation: 'Keluarga', phone: '+62 813-9988-7766', email: 'siti@example.com' }
    ],
    searchPresets: [
      { id: 'pr1', name: 'Product Designer • Jakarta/Remote', keyword: 'Product Designer', location: 'Jakarta', timeFilter: '7d', portals: 'JobStreet,LinkedIn,Glints' },
      { id: 'pr2', name: 'UI/UX Designer • Remote (24j)', keyword: 'UI UX Designer', location: 'Remote', timeFilter: '24h', portals: 'LinkedIn,Glints,Dealls' },
      { id: 'pr3', name: 'UX Researcher • Bandung/JKT', keyword: 'UX Researcher', location: 'Bandung', timeFilter: '30d', portals: 'Indeed,Kalibrr,Google Jobs' }
    ],
    jobs: [
      { id: 'j1', company: 'PT Teknologi Nusantara', position: 'Senior UX Designer', location: 'Jakarta', workType: 'Full-time', salaryRange: 'Rp 18–24 jt', sourcePortal: 'LinkedIn', url: 'https://www.linkedin.com/jobs/', jdText: 'Memimpin perancangan pengalaman pengguna end-to-end untuk produk pembayaran digital. Must-have: 5+ tahun pengalaman, Figma, Design System, User Research, kolaborasi cross-functional. Nice-to-have: A/B Testing, WCAG Accessibility, Payment Gateway.', status: 'Interview User', hrName: 'Rina Kusuma', hrContact: 'rina.kusuma@example.com', matchScore: 94, appliedAt: daysAgo(6), archived: 'false' },
      { id: 'j2', company: 'Karya Digital', position: 'Product Manager', location: 'Bandung', workType: 'Hybrid', salaryRange: 'Rp 20–28 jt', sourcePortal: 'JobStreet', url: 'https://id.jobstreet.com/', jdText: 'Mengelola roadmap produk marketplace B2B dan memantau metrik retensi pengguna.', status: 'Screening HR', hrName: 'Dimas Pratama', hrContact: 'dimas.p@example.com', matchScore: 85, appliedAt: daysAgo(4), archived: 'false' },
      { id: 'j3', company: 'FinTech Cakra', position: 'Product Designer', location: 'Jakarta', workType: 'Hybrid', salaryRange: 'Rp 17–22 jt', sourcePortal: 'Glints', url: 'https://glints.com/id', jdText: 'Merancang alur onboarding dan transfer instan pada aplikasi dompet digital.', status: 'Applied', hrName: 'Sari Dewi', hrContact: 'sari.dewi@example.com', matchScore: 90, appliedAt: daysAgo(3), archived: 'false' },
      { id: 'j4', company: 'Bintang Niaga', position: 'Design System Lead', location: 'Remote', workType: 'Full-time', salaryRange: 'Rp 24–32 jt', sourcePortal: 'Dealls', url: 'https://dealls.com/', jdText: 'Membangun token desain multi-brand dan dokumentasi komponen WCAG.', status: 'Offering', hrName: 'Maya Lestari', hrContact: 'maya@example.com', matchScore: 91, appliedAt: daysAgo(12), archived: 'false' },
      { id: 'j5', company: 'Studio Karsa', position: 'UI/UX Designer', location: 'Yogyakarta', workType: 'Kontrak', salaryRange: 'Rp 12–16 jt', sourcePortal: 'Kalibrr', url: 'https://www.kalibrr.com/', jdText: 'Proyek 6 bulan merancang web dashboard analitik logistik.', status: 'Wishlist', hrName: 'Arif Nugroho', hrContact: 'arif@example.com', matchScore: 88, appliedAt: '', archived: 'false' },
      { id: 'j6', company: 'PT Aksara Solusi', position: 'UX Lead', location: 'Jakarta', workType: 'Full-time', salaryRange: 'Rp 22–26 jt', sourcePortal: 'Indeed', url: 'https://id.indeed.com/', jdText: 'Memimpin strategi riset pengguna aplikasi enterprise.', status: 'Applied', hrName: 'Hendra Wijaya', hrContact: 'hendra@example.com', matchScore: 82, appliedAt: daysAgo(8), archived: 'false' }
    ],
    activities: [
      { id: 'a1', jobId: 'j1', type: 'Interview Video', date: daysAhead(1, 11), notes: 'Interview User dengan VP Product & Design Lead', reminderAt: daysAhead(1, 9), reminderSent: 'false' },
      { id: 'a2', jobId: 'j2', type: 'Telepon HR', date: daysAhead(1, 14), notes: 'Screening awal & diskusi ekspektasi gaji', reminderAt: daysAhead(1, 12), reminderSent: 'false' },
      { id: 'a3', jobId: 'j4', type: 'Interview Video', date: daysAhead(2, 16), notes: 'Diskusi kompensasi & tanggal mulai kerja', reminderAt: daysAhead(2, 14), reminderSent: 'false' },
      { id: 'a4', jobId: 'j1', type: 'Perubahan Status', date: new Date(Date.now() - 2 * 86400000).toISOString(), notes: 'Lolos Screening HR -> Interview User', reminderSent: 'true' },
      { id: 'a5', jobId: 'j3', type: 'Lamaran Terkirim', date: new Date(Date.now() - 3 * 86400000).toISOString(), notes: 'Terkirim via Glints', reminderSent: 'true' }
    ],
    documents: [
      { id: 'd1', jobId: 'j1', type: 'CV', language: 'ID', version: 2, fileName: 'CV_Nadia_TeknologiNusantara_SeniorUXDesigner_ID_v2', isSent: 'true', contentJson: JSON.stringify({ targetRole: 'Senior UX Designer • PT Teknologi Nusantara', summary: 'Senior Product Designer dengan pengalaman 6+ tahun merancang produk pembayaran dan SaaS. Terbukti menaikkan konversi checkout hingga 28%.', skills: 'Figma, Design System, User Research, Prototyping, HTML/CSS Dasar' }) },
      { id: 'd2', jobId: 'j4', type: 'Cover Letter', language: 'EN', version: 1, fileName: 'CL_Nadia_BintangNiaga_DesignSystemLead_EN_v1', isSent: 'false', contentJson: JSON.stringify({ targetRole: 'Design System Lead • Bintang Niaga', summary: 'Dear Maya Lestari, I am excited to apply for the Design System Lead position. Over the past 6 years, I have built multi-team Figma design systems and accessible component libraries.' }) },
      { id: 'd3', jobId: 'j3', type: 'CV', language: 'EN', version: 1, fileName: 'CV_Nadia_FinTechCakra_ProductDesigner_EN_v1', isSent: 'true', contentJson: JSON.stringify({ targetRole: 'Product Designer • FinTech Cakra', summary: 'User-focused Product Designer with proven track record redesigning mobile checkout flows (+28% conversion).' }) }
    ],
    salary: [
      { id: 'sa1', type: 'kebutuhan', jobId: '', label: 'Kebutuhan Pokok & Hunian', amount: 5500000, detailJson: '{"category":"pokok"}' },
      { id: 'sa2', type: 'kebutuhan', jobId: '', label: 'Transportasi & Makan Kerja', amount: 2200000, detailJson: '{"category":"transport"}' },
      { id: 'sa3', type: 'kebutuhan', jobId: '', label: 'Kewajiban & Cicilan', amount: 2500000, detailJson: '{"category":"kewajiban"}' },
      { id: 'sa4', type: 'kebutuhan', jobId: '', label: 'Tabungan & Dana Darurat', amount: 3000000, detailJson: '{"category":"tabungan"}' }
    ],
    interviewBank: [
      { id: 'i1', category: 'QnA', question: 'Ceritakan tentang diri Anda dan pencapaian terbesar Anda.', answerId: 'Saya Nadia, Senior Product Designer dengan 6+ tahun pengalaman di produk B2C dan SaaS. Di GoKarya, saya memimpin perancangan ulang checkout yang meningkatkan konversi 28% serta membangun Design System untuk 4 tim produk.', answerEn: 'I am Nadia, a Senior Product Designer with 6+ years of experience in B2C and SaaS. At GoKarya, I led a checkout redesign that lifted conversion by 28% and built a Design System adopted by 4 product teams.', tags: 'Perkenalan,STAR' },
      { id: 'i2', category: 'QnA', question: 'Mengapa Anda tertarik melamar di perusahaan ini?', answerId: 'Fokus perusahaan pada pengalaman pengguna yang cepat dan aksesibel selaras dengan kekuatan saya di Design System dan riset berbasis data.', answerEn: 'Your company’s commitment to fast, accessible UX aligns closely with my strength in Design Systems and data-informed research.', tags: 'Motivasi,Culture' },
      { id: 'i3', category: 'SWOT', question: 'Strength (Kekuatan Utama)', answerId: 'Kuat pada riset end-to-end, pembangunan Design System skalabel, dan kolaborasi lintas fungsi.', answerEn: 'Strong in end-to-end research, scalable Design Systems, and cross-functional collaboration.', tags: 'SWOT,Strength' },
      { id: 'i4', category: 'SWOT', question: 'Weakness & Rencana Perbaikan', answerId: 'Terkadang terlalu lama memoles visual awal; kini saya mengatasinya dengan time-boxing eksplorasi.', answerEn: 'I sometimes over-polish early visuals; I mitigate this by time-boxing exploration phases.', tags: 'SWOT,Weakness' }
    ],
    folders: {
      template: 'https://drive.google.com',
      cv: 'https://drive.google.com',
      foto: 'https://drive.google.com',
      backup: 'https://drive.google.com'
    },
    gemini: { configured: false, maskedKey: '' }
  };
}

// ============================================================================
// 5. NAVIGASI SPA 0ms (AMAN IFRAME)
// ============================================================================

function navigateTo(sectionId) {
  if (sectionId === 'translate') {
    navigateTo('tailoring');
    setTailorSource('translate');
    return;
  }
  AppState.currentSection = sectionId;
  document.querySelectorAll('.spa-section').forEach(s => s.classList.remove('active'));
  const target = document.getElementById('sec-' + sectionId);
  if (target) target.classList.add('active');

  document.querySelectorAll('.nav-item').forEach(el => {
    el.classList.toggle('active', el.dataset.nav === sectionId);
  });
  document.querySelectorAll('.mnav-item').forEach(el => {
    const match = el.dataset.mnav === sectionId ||
      (el.dataset.mnav === 'more' && !['dashboard', 'cari', 'tracker', 'profil'].includes(sectionId));
    el.classList.toggle('active', match);
  });

  window.scrollTo({ top: 0, behavior: 'auto' });
  renderActiveSection(sectionId);
}

function renderAll() {
  renderDashboard();
  renderSearchPage();
  renderTracker();
  renderProfile();
  renderTailoringOptions();
  renderTranslateOptions();
  renderDocuments();
  renderSalaryPage();
  renderInterviewBank();
  renderReport();
  renderSettings();
}

function renderActiveSection(sec) {
  const map = {
    dashboard: renderDashboard,
    cari: renderSearchPage,
    tracker: renderTracker,
    profil: renderProfile,
    tailoring: renderTailoringOptions,
    translate: renderTranslateOptions,
    dokumen: renderDocuments,
    gaji: renderSalaryPage,
    interview: renderInterviewBank,
    laporan: renderReport,
    pengaturan: renderSettings
  };
  if (map[sec]) map[sec]();
}

function openMoreDrawer() { document.getElementById('moreDrawer').classList.remove('hidden'); }
function closeMoreDrawer() { document.getElementById('moreDrawer').classList.add('hidden'); }
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
  if (id === 'genericModal') {
    const dlg = el ? el.querySelector('.modal-dialog') : null;
    if (dlg) { dlg.classList.remove('modal-wide'); dlg.classList.remove('modal-xl'); }
  }
}

// ============================================================================
// 6. DASHBOARD (SESUAI STITCH dashboard_mycareer)
// ============================================================================

let dashSearchTimer = null;
function debouncedDashSearch() {
  clearTimeout(dashSearchTimer);
  dashSearchTimer = setTimeout(renderDashboardJobs, 180);
}

function setDashTab(tab) {
  AppState.dashTab = tab;
  document.querySelectorAll('[data-dash-tab]').forEach(b => b.classList.toggle('active', b.dataset.dashTab === tab));
  renderDashboardJobs();
}

function setRightProfileTab(tab) {
  AppState.rightProfileTab = tab;
  document.querySelectorAll('[data-rp-tab]').forEach(b => b.classList.toggle('active', b.dataset.rpTab === tab));
  renderRightProfile();
}

function renderDashboard() {
  renderDashboardJobs();
  renderDashboardInterviews();
  renderDashboardKpisAndCharts();
  renderRightProfile();
  initSalarySliderFromConfig();
}

function renderDashboardJobs() {
  const wrap = document.getElementById('dashJobsCarousel');
  const q = (document.getElementById('dashSearchInput').value || '').trim().toLowerCase();
  let jobs = (AppState.data.jobs || []).filter(j => String(j.archived) !== 'true');
  if (q) {
    jobs = jobs.filter(j => [j.position, j.company, j.location, j.sourcePortal].join(' ').toLowerCase().includes(q));
  }
  if (AppState.dashTab === 'tersimpan') {
    jobs = jobs.filter(j => j.status === 'Wishlist');
  } else if (AppState.dashTab === 'terbaru') {
    jobs = [...jobs].reverse();
  } else {
    jobs = [...jobs].sort((a, b) => (Number(b.matchScore) || 0) - (Number(a.matchScore) || 0));
  }

  if (!jobs.length) {
    wrap.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h3>Belum ada lowongan cocok</h3><p>Tambahkan lewat menu Cari Lowongan atau Tracker.</p><button type="button" class="btn-primary btn-sm mt-sm" onclick="navigateTo('cari')">Cari Lowongan</button></div>`;
    return;
  }

  wrap.innerHTML = jobs.slice(0, 6).map((j, idx) => {
    const tint = idx % 2 === 0 ? 'tint-blue' : 'tint-pink';
    const applyHref = j.url ? esc(j.url) : '#';
    const compLabel = j.company && j.company !== '-' ? j.company : (j.sourcePortal || 'Tersimpan cepat');
    const compInit = initials(j.company && j.company !== '-' ? j.company : (j.sourcePortal || j.position));
    return `
      <article class="job-card ${tint}" onclick="openJobDetail('${esc(j.id)}')">
        <div>
          <div class="job-card-top">
            <div class="min-w-0">
              <h3 class="job-card-pos">${esc(j.position)}</h3>
              <div class="job-card-comp">${esc(compLabel)}</div>
            </div>
            <div class="init-badge" aria-hidden="true">${esc(compInit)}</div>
          </div>
          <div class="job-chips mt-sm">
            ${j.location ? `<span class="tag-chip">${esc(j.location)}</span>` : ''}
            ${j.workType ? `<span class="tag-chip">${esc(j.workType)}</span>` : ''}
            ${j.salaryRange ? `<span class="tag-chip">${esc(j.salaryRange)}</span>` : ''}
          </div>
        </div>
        <div class="job-card-foot">
          <div class="hr-mini">
            <div class="hr-avatar">${esc(initials(j.hrName || j.company))}</div>
            <div class="min-w-0">
              <div class="hr-name">${esc(j.hrName || 'Tim Rekrutmen')}</div>
              <div class="hr-role">${esc(j.sourcePortal || 'Portal')}</div>
            </div>
          </div>
          ${j.url ? `<a href="${applyHref}" target="_blank" rel="noopener noreferrer" class="btn-primary btn-xs" onclick="event.stopPropagation()">Lamar ${ico('zap', 'ico-xs')}</a>` : `<button type="button" class="btn-primary btn-xs" onclick="event.stopPropagation(); openJobDetail('${esc(j.id)}')">Detail</button>`}
        </div>
      </article>`;
  }).join('');
}

function renderDashboardInterviews() {
  const wrap = document.getElementById('dashInterviewsCarousel');
  const dateEl = document.getElementById('dashInterviewDate');
  const now = new Date();
  const upcoming = (AppState.data.activities || [])
    .filter(a => /interview|telepon|screening|offer|tes|user/i.test(a.type || ''))
    .filter(a => {
      const dt = new Date(a.date);
      return !isNaN(dt.getTime()) && dt.getTime() >= (now.getTime() - 86400000);
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    .slice(0, 6);

  if (!upcoming.length) {
    if (dateEl) dateEl.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short' });
    wrap.innerHTML = `<div class="surface-card" style="grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;">
      <div>
        <div class="strong-sm">Belum ada jadwal interview terdekat</div>
        <div class="caption-muted">Jadwal yang Anda tambahkan di detail lamaran Tracker akan tampil otomatis di sini.</div>
      </div>
      <button type="button" class="btn-secondary btn-sm" onclick="navigateTo('tracker')">Buka Tracker</button>
    </div>`;
    return;
  }

  const first = new Date(upcoming[0].date);
  if (!isNaN(first.getTime()) && dateEl) {
    dateEl.textContent = first.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short' });
  }

  wrap.innerHTML = upcoming.map((a, idx) => {
    const job = (AppState.data.jobs || []).find(j => j.id === a.jobId) || {};
    const isVideo = /video|interview|offer/i.test(a.type || '');
    const titleTxt = job.company && job.company !== '-' ? job.company : (job.hrName || a.type);
    const subTxt = job.position ? `${a.type} • ${job.position}` : (a.notes || a.type);
    return `
      <div class="interview-card ${idx === 0 ? 'featured' : ''}" onclick="openJobDetail('${esc(a.jobId)}')">
        <div class="interview-card-top">
          <div class="hr-avatar">${esc(initials(titleTxt || 'HR'))}</div>
          <div class="min-w-0">
            <div class="interview-card-name">${esc(titleTxt)}</div>
            <div class="interview-card-role">${esc(subTxt)}</div>
          </div>
        </div>
        <div class="interview-card-foot">
          <span class="inline-ico">${ico('clock', 'ico-xs')} ${esc(formatShortDate(a.date))} ${esc(formatTimeRange(a.date) || '')}</span>
          <span class="interview-icon-box">${ico(isVideo ? 'video' : 'phone', 'ico-xs')}</span>
        </div>
      </div>`;
  }).join('');
}

function scrollInterviewCarousel(dir) {
  const el = document.getElementById('dashInterviewsCarousel');
  if (el) el.scrollBy({ left: dir * 240, behavior: 'smooth' });
}

function renderDashboardKpisAndCharts() {
  const jobs = AppState.data.jobs || [];
  const active = jobs.filter(j => j.status !== 'Rejected/Archived');
  const sent = jobs.filter(j => ['Applied', 'Screening HR', 'Interview User', 'Offering', 'Rejected/Archived'].includes(j.status) && j.appliedAt);
  const responded = sent.filter(j => ['Screening HR', 'Interview User', 'Offering'].includes(j.status));
  const interviewed = sent.filter(j => ['Interview User', 'Offering'].includes(j.status));

  const responseRate = sent.length ? Math.round((responded.length / sent.length) * 100) : 0;
  const interviewRate = sent.length ? Math.round((interviewed.length / sent.length) * 100) : 0;
  const wishlistCount = jobs.filter(j => j.status === 'Wishlist').length;

  document.getElementById('kpiActiveCount').textContent = active.length;
  document.getElementById('kpiActiveSub').textContent = `${wishlistCount} di wishlist`;
  document.getElementById('kpiResponseRate').textContent = `${responseRate}%`;
  document.getElementById('kpiResponseSub').textContent = `${responded.length}/${sent.length} direspons`;
  document.getElementById('kpiInterviewRate').textContent = `${interviewRate}%`;
  document.getElementById('kpiInterviewSub').textContent = `${interviewed.length} jadwal interview`;

  // Funnel Chart
  const funnelRows = [
    { label: 'Terkirim', count: sent.length, color: '#5B4BE5' },
    { label: 'Interview', count: jobs.filter(j => ['Interview User', 'Offering'].includes(j.status)).length, color: '#FFD93D' },
    { label: 'Offering', count: jobs.filter(j => j.status === 'Offering').length, color: '#22C55E' }
  ];
  const maxF = Math.max(1, ...funnelRows.map(r => r.count));
  document.getElementById('dashFunnelChart').innerHTML = funnelRows.map(r => `
    <div class="funnel-row">
      <div class="funnel-label"><span>${esc(r.label)}</span><span>${r.count}</span></div>
      <div class="funnel-track"><div class="funnel-fill" style="width:${Math.round((r.count / maxF) * 100)}%; background:${r.color};"></div></div>
    </div>`).join('');

  // Weekly Bar Chart
  const days = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
  const counts = [0, 0, 0, 0, 0, 0, 0];
  (AppState.data.activities || []).forEach(a => {
    const d = new Date(a.date);
    if (isNaN(d.getTime())) return;
    const idx = (d.getDay() + 6) % 7;
    counts[idx]++;
  });
  const totalActs = counts.reduce((s, c) => s + c, 0);
  const maxC = Math.max(1, ...counts);
  document.getElementById('dashWeeklyBadge').textContent = `${totalActs} aktivitas`;
  document.getElementById('dashWeeklyChart').innerHTML = counts.map((c, i) => {
    const h = Math.max(16, Math.round((c / maxC) * 96));
    const cls = c === maxC && c > 0 ? 'peak' : (i === 4 && c > 0 ? 'teal' : '');
    return `<div class="week-col" title="${days[i]}: ${c} aktivitas">
      <div class="week-bar ${cls}" style="height:${h}px"></div>
      <span class="week-day">${days[i]}</span>
    </div>`;
  }).join('');

  // Insight Panel
  const avgMatch = jobs.length ? Math.round(jobs.reduce((s, j) => s + (Number(j.matchScore) || 0), 0) / jobs.length) : 0;
  let insight = `Rata-rata kecocokan lamaran Anda ${avgMatch}%. `;
  if (wishlistCount > 0) insight += `Ada ${wishlistCount} lowongan di Wishlist siap disesuaikan CV-nya lewat AI Tailoring. `;
  if (interviewRate >= 30) insight += `Rasio interview Anda sangat baik (${interviewRate}%) — pertahankan strategi saat ini!`;
  else insight += `Coba optimalkan kata kunci must-have di menu AI Tailoring untuk meningkatkan rasio panggilan interview.`;
  document.getElementById('dashInsightText').textContent = insight;
}

function renderRightProfile() {
  const cfg = AppState.data.config || {};
  const nameRec = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === 'nama lengkap');
  const fullName = nameRec && nameRec.valueId ? String(nameRec.valueId).trim() : 'Profil Saya';
  const avatar = document.getElementById('rightAvatar');
  if (cfg.PROFILE_PHOTO_URL) {
    avatar.innerHTML = `<img src="${esc(cfg.PROFILE_PHOTO_URL)}" alt="Foto profil ${esc(fullName)}">`;
  } else {
    avatar.textContent = initials(fullName);
  }
  const rawHandle = String(cfg.USER_HANDLE || '').trim();
  const displayHandle = (rawHandle && rawHandle !== '@nadia.ux') ? rawHandle : fullName;
  document.getElementById('rightHandle').textContent = displayHandle;
  document.getElementById('rightStatus').innerHTML = `<span class="avail-dot"></span>${esc(cfg.AVAILABILITY_STATUS || 'Available')}`;

  const exps = AppState.data.experiences || [];
  const kerjaCount = exps.filter(e => e.type === 'kerja').length;
  document.getElementById('rpExpBadge').textContent = kerjaCount;

  const groups = groupExperiencesByCompany(exps.filter(e => e.type === AppState.rightProfileTab)).slice(0, 3);
  const wrap = document.getElementById('rightProfileList');
  if (!groups.length) {
    wrap.innerHTML = `<div class="caption-muted">Belum ada data ${AppState.rightProfileTab}.</div>`;
    return;
  }
  wrap.innerHTML = groups.map(g => {
    const roleLabel = g.roles.length > 1 ? `${g.roles[0].role} (+${g.roles.length - 1})` : g.roles[0].role;
    const endLabel = g.isCurrent ? 'Kini' : formatMonthYear(g.latestEnd);
    return `
      <div class="mini-exp-item">
        <div class="init-badge" style="width:38px;height:38px;font-size:12px;">${esc(initials(g.company))}</div>
        <div class="mini-exp-meta">
          <div class="mini-exp-comp">${esc(g.company)}</div>
          <div class="mini-exp-role">${esc(roleLabel)}</div>
        </div>
        <div class="mini-exp-date">${esc(formatMonthYear(g.earliestStart))}<br>${esc(endLabel)}</div>
      </div>`;
  }).join('');
}

function initSalarySliderFromConfig() {
  const cfg = AppState.data.config || {};
  const minVal = Number(cfg.SALARY_MIN || 15000000);
  const tgtVal = Number(cfg.SALARY_TARGET || 28000000);
  document.getElementById('salaryMinRange').value = minVal;
  document.getElementById('salaryTargetRange').value = tgtVal;
  updateSliderFill(minVal, tgtVal);

  let workTypes = ['Full-time', 'Kontrak'];
  try { workTypes = JSON.parse(cfg.WORK_TYPES || '["Full-time"]'); } catch (e) {}
  document.querySelectorAll('#workTypeChecks input[type="checkbox"]').forEach(cb => {
    cb.checked = workTypes.includes(cb.value);
  });
}

let sliderSyncTimer = null;
function onSalarySliderChange(which) {
  const minEl = document.getElementById('salaryMinRange');
  const tgtEl = document.getElementById('salaryTargetRange');
  let minVal = Number(minEl.value);
  let tgtVal = Number(tgtEl.value);
  if (minVal > tgtVal - 1000000) {
    if (which === 'min') minVal = Math.max(3000000, tgtVal - 1000000);
    else tgtVal = Math.min(60000000, minVal + 1000000);
    minEl.value = minVal;
    tgtEl.value = tgtVal;
  }
  updateSliderFill(minVal, tgtVal);
  AppState.data.config.SALARY_MIN = String(minVal);
  AppState.data.config.SALARY_TARGET = String(tgtVal);
  persistLocalCache();
  clearTimeout(sliderSyncTimer);
  sliderSyncTimer = setTimeout(() => {
    callGas('saveConfigBatch', [AppState.sessionToken, { SALARY_MIN: String(minVal), SALARY_TARGET: String(tgtVal) }], null, null, { silent: true });
  }, 600);
}

function updateSliderFill(minVal, tgtVal) {
  const lo = ((minVal - 3000000) / (60000000 - 3000000)) * 100;
  const hi = ((tgtVal - 3000000) / (60000000 - 3000000)) * 100;
  const fill = document.getElementById('salarySliderFill');
  fill.style.left = lo + '%';
  fill.style.width = Math.max(2, hi - lo) + '%';
  document.getElementById('salaryMinText').textContent = formatShortJt(minVal);
  document.getElementById('salaryTargetText').textContent = formatShortJt(tgtVal);
}

function onWorkTypeChange() {
  const selected = Array.from(document.querySelectorAll('#workTypeChecks input:checked')).map(c => c.value);
  AppState.data.config.WORK_TYPES = JSON.stringify(selected);
  persistLocalCache();
  callGas('saveConfigBatch', [AppState.sessionToken, { WORK_TYPES: JSON.stringify(selected) }], null, null, { silent: true });
}

// ============================================================================
// 7. CARI & KURASI LOWONGAN MULTI-PORTAL (MULTI-SUMBER + MULTI-LOKASI)
// ============================================================================

const ALL_PORTALS = [
  { name: 'JobStreet', init: 'JS', cls: 'p-blue', note: 'Semua filter didukung', warn: false },
  { name: 'LinkedIn', init: 'in', cls: 'p-pink', note: 'Semua filter didukung', warn: false },
  { name: 'Glints', init: 'GL', cls: 'p-blue', note: 'Semua filter didukung', warn: false },
  { name: 'Indeed', init: 'ID', cls: 'p-pink', note: 'Semua filter didukung', warn: false },
  { name: 'Kalibrr', init: 'KL', cls: 'p-lav', note: 'Filter waktu tidak didukung', warn: true },
  { name: 'Dealls', init: 'DL', cls: 'p-blue', note: 'Filter waktu tidak didukung', warn: true },
  { name: 'Google Jobs', init: 'GJ', cls: 'p-lav', note: 'Agregator lintas portal', warn: false }
];

const SUGGESTED_LOCATIONS = ['Jakarta', 'Bandung', 'Surabaya', 'Tangerang', 'Bekasi', 'Yogyakarta', 'Bali', 'Medan', 'Remote'];

const ROLE_EXPANSION_MAP = [
  { keys: ['mutu', 'kualitas', 'quality', 'qa', 'qc', 'pmkp', 'iso'], roles: ['Quality Assurance (QA)', 'Quality Control (QC)', 'Staff Mutu', 'Supervisor Mutu', 'ISO / QMS Specialist', 'Mutu Pelayanan RS (PMKP)', 'Auditor Mutu Internal', 'Quality Compliance Officer'] },
  { keys: ['k3rs', 'k3', 'hse', 'she', 'ohs', 'safety', 'keselamatan'], roles: ['K3RS Officer', 'HSE Officer', 'HSE Supervisor', 'Safety Officer', 'Ahli K3 Umum', 'EHS Specialist', 'Risk & Compliance Officer', 'Environment & Safety Staff'] },
  { keys: ['product', 'ui', 'ux', 'design', 'desain'], roles: ['Product Designer', 'UI/UX Designer', 'UX Researcher', 'Design System Lead', 'Product Manager'] },
  { keys: ['it', 'dev', 'software', 'programmer', 'web', 'data'], roles: ['Frontend Developer', 'Backend Developer', 'Full Stack Developer', 'Data Analyst', 'QA Engineer', 'IT Support Specialist'] },
  { keys: ['hr', 'hc', 'recruiter', 'sdm', 'personalia'], roles: ['HR Generalist', 'Talent Acquisition', 'HRBP', 'People Operations', 'Training & Development'] },
  { keys: ['finance', 'accounting', 'akuntansi', 'pajak', 'tax'], roles: ['Accounting Staff', 'Finance Analyst', 'Tax Specialist', 'Internal Auditor', 'Payroll Specialist'] },
  { keys: ['admin', 'operasional', 'ops', 'dokumen', 'document'], roles: ['Staff Administrasi', 'Document Controller', 'Operations Specialist', 'Project Coordinator', 'Procurement Staff'] }
];

function getSuggestedRolesForKeyword(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const lower = kw.toLowerCase();
  const matched = ROLE_EXPANSION_MAP.find(g => g.keys.some(k => lower.includes(k)));
  if (matched) return matched.roles;
  return [`${kw} Staff`, `${kw} Officer`, `${kw} Specialist`, `${kw} Supervisor`, `${kw} Analyst`];
}

function getSearchDetailParams() {
  const keyword = (document.getElementById('searchKeyword') || {}).value ? document.getElementById('searchKeyword').value.trim() : '';
  const level = (document.getElementById('searchLevel') || {}).value || '';
  const workType = (document.getElementById('searchWorkType') || {}).value || '';
  const industry = (document.getElementById('searchIndustry') || {}).value ? document.getElementById('searchIndustry').value.trim() : '';
  const excludeKeywords = (document.getElementById('searchExclude') || {}).value ? document.getElementById('searchExclude').value.trim() : '';
  const timeFilter = (document.getElementById('searchTimeFilter') || {}).value || '7d';
  const locations = AppState.searchLocations && AppState.searchLocations.length ? [...AppState.searchLocations] : ['Indonesia'];
  const portals = getActivePortalNames();
  const specificRoles = Array.isArray(AppState.searchRoles) ? [...AppState.searchRoles] : [];
  return { keyword, level, workType, industry, excludeKeywords, timeFilter, locations, portals, specificRoles };
}

function buildDetailedSearchQuery(roleTitle, params) {
  const parts = [];
  if (roleTitle) parts.push(roleTitle);
  else if (params.keyword) parts.push(params.keyword);
  if (params.level) parts.push(params.level.split('/')[0].trim());
  if (params.workType) parts.push(params.workType);
  if (params.industry) parts.push(params.industry.split('/')[0].trim());
  if (params.excludeKeywords) {
    params.excludeKeywords.split(',').map(s => s.trim()).filter(Boolean).forEach(ex => parts.push('-' + ex));
  }
  return parts.join(' ').trim();
}

function onSearchKeywordChange() {
  renderRoleChips();
  renderPortalLinks();
}

function renderRoleChips() {
  const selWrap = document.getElementById('selectedRolesWrap');
  const sugWrap = document.getElementById('suggestedRolesWrap');
  if (!selWrap || !sugWrap) return;
  const kw = (document.getElementById('searchKeyword') || {}).value || '';
  const roles = AppState.searchRoles || [];

  selWrap.innerHTML = roles.map(r => `
    <span class="select-chip role-chip-active">
      ${ico('briefcase', 'ico-xs')}${esc(r)}
      <button type="button" class="chip-x" aria-label="Hapus posisi ${esc(r)}" onclick="removeRoleChip('${esc(r)}')">${ico('x', 'ico-xs')}</button>
    </span>`).join('') || `<span class="caption-muted">Pilih saran posisi spesifik di bawah agar pencarian lebih tajam (opsional).</span>`;

  const suggestions = getSuggestedRolesForKeyword(kw).filter(r => !roles.some(x => x.toLowerCase() === r.toLowerCase()));
  sugWrap.innerHTML = suggestions.map(r => `
    <button type="button" class="select-chip suggest" onclick="addRoleValue('${esc(r)}')">+ ${esc(r)}</button>`).join('');
}

function addCustomRole() {
  const inp = document.getElementById('searchRoleAdd');
  if (!inp) return;
  const raw = inp.value.trim();
  if (!raw) return;
  raw.split(',').map(s => s.trim()).filter(Boolean).forEach(addRoleValue);
  inp.value = '';
}

function addRoleValue(val) {
  const clean = String(val || '').trim();
  if (!clean) return;
  if (!Array.isArray(AppState.searchRoles)) AppState.searchRoles = [];
  if (!AppState.searchRoles.some(x => x.toLowerCase() === clean.toLowerCase())) {
    AppState.searchRoles.push(clean);
  }
  renderRoleChips();
  renderPortalLinks();
}

function removeRoleChip(val) {
  AppState.searchRoles = (AppState.searchRoles || []).filter(x => x !== val);
  renderRoleChips();
  renderPortalLinks();
}

function getActivePortalNames() {
  if (!Array.isArray(AppState.searchPortals) || AppState.searchPortals.length === 0 || AppState.searchPortals.includes('ALL')) {
    return ALL_PORTALS.map(p => p.name);
  }
  return AppState.searchPortals.filter(n => ALL_PORTALS.some(p => p.name === n));
}

function renderSearchPage() {
  renderRoleChips();
  renderPortalSelectChips();
  renderLocationChips();
  renderSearchPresets();
  renderPortalLinks();
  renderCariQuickChips();
  updateAdvFilterBadge();
  // Pada pratinjau lokal, isi contoh lowongan master-detail bila masih kosong
  if (!IS_GAS && (!AppState.curatedJobs || AppState.curatedJobs.length === 0)) {
    seedPreviewCuratedJobs_();
  }
  renderCuratedJobs();
  renderSearchHistory();
  renderSavedJobsMini();
}

function toggleAdvSearchDrawer() {
  const el = document.getElementById('advSearchDrawer');
  if (!el) return;
  el.classList.toggle('hidden');
}

function updateAdvFilterBadge() {
  const badge = document.getElementById('advFilterCountBadge');
  if (!badge) return;
  let cnt = 0;
  if ((AppState.searchRoles || []).length) cnt += AppState.searchRoles.length;
  if ((document.getElementById('searchLevel') || {}).value) cnt++;
  if ((document.getElementById('searchWorkType') || {}).value) cnt++;
  if (((document.getElementById('searchIndustry') || {}).value || '').trim()) cnt++;
  if (((document.getElementById('searchExclude') || {}).value || '').trim()) cnt++;
  if (!AppState.searchPortals.includes('ALL') && AppState.searchPortals.length) cnt++;
  badge.textContent = String(cnt);
  badge.classList.toggle('hidden', cnt === 0);
}

function renderCariQuickChips() {
  const wrap = document.getElementById('cariQuickChips');
  if (!wrap) return;
  const cur = AppState.cariQuickFilter || 'ALL';
  const baseChips = ['ALL', 'Remote', 'Full-time', 'Hybrid', 'On-site'];
  const roleExtras = (AppState.searchRoles || []).slice(0, 2);
  const allChips = baseChips.concat(roleExtras.filter(r => !baseChips.includes(r)));
  wrap.innerHTML = allChips.map(c => {
    const label = c === 'ALL' ? 'Semua' : c;
    return `<button type="button" class="cari-pill ${cur === c ? 'active' : ''}" onclick="setCariQuickChip('${esc(c)}')">${esc(label)}</button>`;
  }).join('');
}

function setCariQuickChip(val) {
  AppState.cariQuickFilter = val || 'ALL';
  renderCariQuickChips();
  renderCuratedJobs();
}

function seedPreviewCuratedJobs_() {
  AppState.curatedJobs = [
    {
      id: 'demo-c1',
      position: 'Senior Product Designer',
      roleGroup: 'Product Designer',
      company: 'GoTo Financial',
      location: 'Jakarta (Hybrid)',
      workType: 'Full-time',
      level: 'Senior / Specialist',
      sourcePortal: 'LinkedIn',
      publishedAt: '2 hari yang lalu',
      salaryRange: 'Rp 18–25 jt/bulan',
      snippet: 'GoTo Financial mencari Senior Product Designer berpengalaman untuk memimpin perancangan pengalaman pengguna di ekosistem pembayaran digital dan layanan keuangan. Anda akan berkolaborasi erat dengan tim Product Manager, Engineer, dan UX Researcher untuk menciptakan solusi yang intuitif, aman, dan berdampak bagi jutaan pengguna di Indonesia.',
      responsibilities: [
        'Merancang alur pengguna (user flow), wireframe, hingga prototipe interaktif berkualitas tinggi di Figma.',
        'Mengembangkan dan menjaga konsistensi Design System lintas platform (iOS, Android, dan Web).',
        'Melakukan riset pengguna dan usability testing secara berkala untuk memvalidasi keputusan desain.',
        'Memberikan mentoring kepada Product Designer junior serta memfasilitasi sesi design critique.'
      ],
      qualifications: [
        'Pengalaman minimal 4 tahun di bidang Product Design / UI/UX pada produk digital berskala besar.',
        'Portofolio kuat yang menunjukkan proses berpikir dari riset hingga implementasi.',
        'Mahir Figma, prototyping, dan kolaborasi cross-functional bersama engineer.'
      ],
      url: 'https://www.linkedin.com/jobs/search/?keywords=Senior+Product+Designer+GoTo+Financial',
      verified: true
    },
    {
      id: 'demo-c2',
      position: 'Product Designer, Design System',
      roleGroup: 'Product Designer',
      company: 'Traveloka',
      location: 'Tangerang / Remote',
      workType: 'Remote',
      level: 'Senior / Specialist',
      sourcePortal: 'JobStreet',
      publishedAt: '3 hari yang lalu',
      salaryRange: 'Rp 15–22 jt/bulan',
      snippet: 'Bertanggung jawab membangun komponen Design System yang skalabel dan mudah diakses untuk mendukung puluhan tim produk Traveloka di Asia Tenggara.',
      responsibilities: [
        'Menyusun token desain, dokumentasi komponen, serta panduan aksesibilitas WCAG.',
        'Bekerja sama dengan front-end engineer memastikan paritas komponen Figma dan kode produksi.'
      ],
      qualifications: [
        'Pengalaman mengelola atau berkontribusi pada Design System lintas tim.',
        'Memahami dasar HTML/CSS dan alur handoff engineer.'
      ],
      url: 'https://id.jobstreet.com/id/product-designer-jobs',
      verified: true
    },
    {
      id: 'demo-c3',
      position: 'UI/UX Designer (Growth)',
      roleGroup: 'UI/UX Designer',
      company: 'Shopee Indonesia',
      location: 'Jakarta Selatan (On-site)',
      workType: 'On-site',
      level: 'Staff / Officer',
      sourcePortal: 'Glints',
      publishedAt: '4 hari yang lalu',
      salaryRange: 'Rp 14–20 jt/bulan',
      snippet: 'Merancang eksperimen produk dan optimasi alur checkout untuk meningkatkan konversi dan retensi pengguna marketplace.',
      responsibilities: [
        'Merancang variasi antarmuka untuk kebutuhan A/B testing bersama tim Growth.',
        'Menganalisis data funnel bersama PM untuk menentukan prioritas perbaikan UX.'
      ],
      qualifications: [
        'Minimal 2 tahun pengalaman desain mobile app e-commerce.',
        'Terbiasa bekerja berbasis metrik dan iterasi cepat.'
      ],
      url: 'https://glints.com/id/opportunities/jobs/explore?keyword=UI+UX+Designer',
      verified: true
    },
    {
      id: 'demo-c4',
      position: 'UX Researcher Lead',
      roleGroup: 'UX Researcher',
      company: 'Bukalapak',
      location: 'Remote (Indonesia)',
      workType: 'Remote',
      level: 'Supervisor / Lead',
      sourcePortal: 'Indeed',
      publishedAt: '5 hari yang lalu',
      salaryRange: 'Rp 20–28 jt/bulan',
      snippet: 'Memimpin strategi riset kualitatif dan kuantitatif untuk membantu unit bisnis memahami perilaku merchant dan pembeli.',
      responsibilities: [
        'Menyusun roadmap riset dan memimpin wawancara mendalam serta survei berskala besar.',
        'Menyampaikan insight yang actionable kepada pimpinan produk.'
      ],
      qualifications: [
        'Minimal 4 tahun pengalaman di User Research atau posisi setara.',
        'Kemampuan komunikasi dan sintesis data yang kuat.'
      ],
      url: 'https://id.indeed.com/jobs?q=UX+Researcher+Lead',
      verified: false
    },
    {
      id: 'demo-c5',
      position: 'Product Designer (Mobile App)',
      roleGroup: 'Product Designer',
      company: 'OVO (PT Visionet Internasional)',
      location: 'Jakarta Pusat (Hybrid)',
      workType: 'Hybrid',
      level: 'Staff / Officer',
      sourcePortal: 'Kalibrr',
      publishedAt: '6 hari yang lalu',
      salaryRange: 'Rp 16–22 jt/bulan',
      snippet: 'Berkontribusi pada inovasi fitur dompet digital dan layanan finansial OVO untuk jutaan pengguna aktif harian.',
      responsibilities: [
        'Merancang fitur end-to-end mulai dari discovery hingga QA desain bersama engineer.',
        'Berpartisipasi aktif dalam usability testing dan design review mingguan.'
      ],
      qualifications: [
        'Pengalaman 3+ tahun merancang aplikasi mobile iOS/Android.',
        'Portofolio produk fintech menjadi nilai tambah.'
      ],
      url: 'https://www.kalibrr.com/id-ID/home/te/Product%20Designer',
      verified: false
    }
  ];
}

function renderPortalSelectChips() {
  const wrap = document.getElementById('portalSelectChips');
  if (!wrap) return;
  const isAll = !AppState.searchPortals.length || AppState.searchPortals.includes('ALL');
  wrap.innerHTML = `
    <button type="button" class="select-chip ${isAll ? 'active' : ''}" onclick="togglePortalFilter('ALL')">
      ${isAll ? ico('check', 'ico-xs') : ''}Semua Sumber
    </button>` +
    ALL_PORTALS.map(p => {
      const active = !isAll && AppState.searchPortals.includes(p.name);
      return `<button type="button" class="select-chip ${active ? 'active' : ''}" onclick="togglePortalFilter('${esc(p.name)}')">
        ${active ? ico('check', 'ico-xs') : ''}${esc(p.name)}
      </button>`;
    }).join('');
}

function togglePortalFilter(name) {
  if (name === 'ALL') {
    AppState.searchPortals = ['ALL'];
  } else {
    let cur = AppState.searchPortals.includes('ALL') ? [] : [...AppState.searchPortals];
    const idx = cur.indexOf(name);
    if (idx > -1) cur.splice(idx, 1);
    else cur.push(name);
    if (cur.length === 0 || cur.length === ALL_PORTALS.length) AppState.searchPortals = ['ALL'];
    else AppState.searchPortals = cur;
  }
  renderPortalSelectChips();
  renderPortalLinks();
  updateAdvFilterBadge();
}

function renderLocationChips() {
  const selWrap = document.getElementById('selectedLocationsWrap');
  const sugWrap = document.getElementById('suggestedLocationsWrap');
  if (!selWrap || !sugWrap) return;
  const locs = AppState.searchLocations || [];
  selWrap.innerHTML = locs.map(l => `
    <span class="cari-loc-pill">
      ${esc(l)}
      <button type="button" aria-label="Hapus lokasi ${esc(l)}" onclick="event.stopPropagation();removeLocationChip('${esc(l)}')">${ico('x', 'ico-xs')}</button>
    </span>`).join('');

  const remaining = SUGGESTED_LOCATIONS.filter(l => !locs.some(x => x.toLowerCase() === l.toLowerCase()));
  sugWrap.innerHTML = remaining.map(l => `
    <button type="button" class="select-chip suggest" onclick="addLocationValue('${esc(l)}')">+ ${esc(l)}</button>`).join('');
}

function addCustomLocation() {
  const inp = document.getElementById('searchLocationAdd');
  if (!inp) return;
  const raw = inp.value.trim();
  if (!raw) return;
  raw.split(',').map(s => s.trim()).filter(Boolean).forEach(addLocationValue);
  inp.value = '';
}

function addLocationValue(val) {
  const clean = String(val || '').trim();
  if (!clean) return;
  if (!Array.isArray(AppState.searchLocations)) AppState.searchLocations = [];
  if (!AppState.searchLocations.some(x => x.toLowerCase() === clean.toLowerCase())) {
    AppState.searchLocations.push(clean);
  }
  renderLocationChips();
  renderPortalLinks();
}

function removeLocationChip(val) {
  AppState.searchLocations = (AppState.searchLocations || []).filter(x => x !== val);
  renderLocationChips();
  renderPortalLinks();
}

function renderSearchPresets() {
  const wrap = document.getElementById('searchPresetsWrap');
  const presets = AppState.data.searchPresets || [];
  if (!presets.length) {
    wrap.innerHTML = `<span class="caption-muted">Belum ada preset tersimpan.</span>`;
    return;
  }
  const styles = [
    'background:var(--lavender);color:var(--primary-deep);',
    'background:var(--soft-blue);color:#0369A1;',
    'background:var(--soft-pink);color:#9D174D;',
    'background:var(--chip-waiting-bg);color:var(--chip-waiting-text);'
  ];
  wrap.innerHTML = presets.map((p, i) => `
    <span class="preset-chip" style="${styles[i % styles.length]}" onclick="applyPreset('${esc(p.id)}')">
      ${esc(p.name)}
      <button type="button" class="del-x" aria-label="Hapus preset ${esc(p.name)}" onclick="event.stopPropagation(); deletePreset('${esc(p.id)}')">${ico('x', 'ico-xs')}</button>
    </span>`).join('');
}

function applyPreset(id) {
  const p = (AppState.data.searchPresets || []).find(x => x.id === id);
  if (!p) return;
  document.getElementById('searchKeyword').value = p.keyword || '';
  document.getElementById('searchTimeFilter').value = p.timeFilter || '7d';
  AppState.searchLocations = String(p.location || '').split(',').map(s => s.trim()).filter(Boolean);
  const pList = String(p.portals || '').split(',').map(s => s.trim()).filter(Boolean);
  AppState.searchPortals = (!pList.length || pList.includes('ALL') || pList.length >= ALL_PORTALS.length) ? ['ALL'] : pList;
  renderPortalSelectChips();
  renderLocationChips();
  renderPortalLinks();
  showToast('Preset diterapkan: ' + p.name, 'success');
}

function saveCurrentSearchAsPreset() {
  const kw = document.getElementById('searchKeyword').value.trim();
  const locs = AppState.searchLocations || [];
  const tf = document.getElementById('searchTimeFilter').value;
  const activePortals = AppState.searchPortals.includes('ALL') ? ['ALL'] : AppState.searchPortals;
  if (!kw) { showToast('Isi kata kunci terlebih dahulu.', 'warn'); return; }
  const preset = {
    id: uid('pre'),
    name: `${kw}${locs.length ? ' • ' + locs.slice(0, 2).join('/') : ''}`,
    keyword: kw,
    location: locs.join(', '),
    timeFilter: tf,
    portals: activePortals.join(',')
  };
  AppState.data.searchPresets.push(preset);
  recordSearchHistory({ keyword: kw, locations: locs, timeFilter: tf, portals: getActivePortalNames(), url: '' });
  persistLocalCache();
  renderSearchPresets();
  showToast('Preset pencarian disimpan!', 'success');
  callGas('saveSearchPreset', [AppState.sessionToken, preset]);
}

function deletePreset(id) {
  AppState.data.searchPresets = AppState.data.searchPresets.filter(p => p.id !== id);
  persistLocalCache();
  renderSearchPresets();
  callGas('deleteSearchPreset', [AppState.sessionToken, id]);
}

function buildPortalSearchUrl(portalName, keyword, location, tf) {
  const kw = encodeURIComponent(keyword || '');
  const loc = encodeURIComponent(location || '');
  const liTpr = tf === '24h' ? 'r86400' : (tf === '7d' ? 'r604800' : (tf === '30d' ? 'r2592000' : ''));
  const inAge = tf === '24h' ? '1' : (tf === '7d' ? '7' : (tf === '30d' ? '30' : ''));
  const jsSlug = (keyword || 'lowongan').toLowerCase().trim().replace(/\s+/g, '-');
  const locSlug = (location || '').toLowerCase().trim().replace(/\s+/g, '-');
  switch (portalName) {
    case 'JobStreet': return `https://id.jobstreet.com/id/${jsSlug}-jobs${locSlug ? '/in-' + locSlug : ''}`;
    case 'LinkedIn': return `https://www.linkedin.com/jobs/search/?keywords=${kw}&location=${loc}${liTpr ? '&f_TPR=' + liTpr : ''}`;
    case 'Glints': return `https://glints.com/id/opportunities/jobs/explore?keyword=${kw}`;
    case 'Indeed': return `https://id.indeed.com/jobs?q=${kw}&l=${loc}${inAge ? '&fromage=' + inAge : ''}`;
    case 'Kalibrr': return `https://www.kalibrr.com/id-ID/home/te/${kw}`;
    case 'Dealls': return `https://dealls.com/loker?q=${kw}`;
    default: return `https://www.google.com/search?q=${kw}+${loc}+jobs&ibp=htl;jobs`;
  }
}

function renderPortalLinks() {
  const params = getSearchDetailParams();
  const baseRole = params.specificRoles.length ? params.specificRoles[0] : params.keyword;
  const queryText = buildDetailedSearchQuery(baseRole, params) || '';
  const activeNames = params.portals;
  const badge = document.getElementById('portalActiveCountBadge');
  if (badge) badge.textContent = `${activeNames.length} Portal Aktif`;

  const selectedPortals = ALL_PORTALS.filter(p => activeNames.includes(p.name));
  const locLabel = params.locations.join(', ');
  const cards = selectedPortals.map(p => {
    const url = buildPortalSearchUrl(p.name, queryText, params.locations[0] === 'Indonesia' ? '' : params.locations[0], params.timeFilter);
    const span = (p.name === 'Google Jobs' && selectedPortals.length > 2) ? 'span-all' : '';
    return `
      <a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="portal-card ${p.cls} ${span}" data-portal-name="${esc(p.name)}" onclick="onPortalCardClick(this)">
        <div class="portal-init">${esc(p.init)}</div>
        <div class="portal-meta">
          <div class="portal-name">${esc(p.name)}</div>
          <div class="portal-note ${p.warn ? 'warn' : ''}">
            ${p.warn ? ico('alert', 'ico-xs') : ''}${esc(p.note)} • ${esc(locLabel)}
          </div>
        </div>
        ${ico('external', 'ico-sm ico-muted')}
      </a>`;
  });

  document.getElementById('portalCardsGrid').innerHTML = cards.join('');
}

function onPortalCardClick(el) {
  const portalName = el ? (el.getAttribute('data-portal-name') || 'Portal') : 'Portal';
  const portalUrl = el ? (el.getAttribute('href') || '') : '';
  const params = getSearchDetailParams();
  recordSearchHistory({
    keyword: params.keyword || 'Product Designer',
    specificRoles: params.specificRoles,
    level: params.level,
    workType: params.workType,
    industry: params.industry,
    excludeKeywords: params.excludeKeywords,
    locations: params.locations,
    timeFilter: params.timeFilter,
    portals: [portalName],
    url: portalUrl
  });
}

function buildExpandedFallbackItems(params) {
  const rolesToSearch = params.specificRoles.length
    ? params.specificRoles
    : getSuggestedRolesForKeyword(params.keyword).slice(0, 4);
  const items = [];
  const cap = 24;
  for (let r = 0; r < rolesToSearch.length && items.length < cap; r++) {
    const role = rolesToSearch[r];
    for (let p = 0; p < params.portals.length && items.length < cap; p++) {
      const pName = params.portals[p];
      const loc = params.locations[0] === 'Indonesia' ? '' : params.locations[0];
      const q = buildDetailedSearchQuery(role, params);
      items.push({
        id: uid('exp'),
        position: role,
        roleGroup: role,
        company: 'Tautan Pencarian ' + pName,
        location: params.locations.join(', '),
        workType: params.workType || '',
        level: params.level || '',
        sourcePortal: pName,
        publishedAt: timeFilterLabel(params.timeFilter),
        salaryRange: '',
        snippet: `Ini adalah TAUTAN HALAMAN PENCARIAN untuk "${q}" di ${pName} (${params.locations.join(', ')}), bukan 1 iklan lowongan tunggal. Judul & deskripsi asli pemberi kerja hanya ditarik saat kuota pencarian live Google Gemini tersedia — atau Anda dapat mengambil screenshot/PDF lowongan di portal lalu klik "+ Simpan ke Tracker" → Upload Lowongan agar judul & deskripsi terisi otomatis.`,
        url: buildPortalSearchUrl(pName, q, loc, params.timeFilter),
        verified: false,
        isSearchLink: true
      });
    }
  }
  return items;
}

function handleSearchAndCurate(e) {
  e.preventDefault();
  const params = getSearchDetailParams();
  if (!params.keyword) { showToast('Isi bidang / kata kunci utama terlebih dahulu.', 'warn'); return; }

  const primaryQuery = buildDetailedSearchQuery(params.specificRoles[0] || params.keyword, params);
  recordSearchHistory({
    keyword: params.keyword,
    specificRoles: params.specificRoles,
    level: params.level,
    workType: params.workType,
    industry: params.industry,
    excludeKeywords: params.excludeKeywords,
    locations: params.locations,
    timeFilter: params.timeFilter,
    portals: params.portals,
    url: buildPortalSearchUrl(params.portals[0], primaryQuery, params.locations[0] === 'Indonesia' ? '' : params.locations[0], params.timeFilter)
  });

  const btn = document.getElementById('btnSearchCurate');
  const note = document.getElementById('curationNote');
  const listEl = document.getElementById('curatedJobsList');
  const toolbar = document.getElementById('curationToolbar');
  const apiBanner = document.getElementById('curationApiBanner');
  btn.disabled = true;
  if (apiBanner) apiBanner.classList.add('hidden');
  note.textContent = `Mengkurasi posisi spesifik untuk "${params.keyword}" dari ${params.portals.length} portal (${params.locations.join(', ')})...`;
  toolbar.classList.add('hidden');
  listEl.innerHTML = `<div class="skeleton" style="height:82px"></div><div class="skeleton" style="height:82px"></div><div class="skeleton" style="height:82px"></div>`;
  AppState.selectedCuratedIds = [];

  if (!IS_GAS) {
    setTimeout(() => {
      btn.disabled = false;
      const roles = params.specificRoles.length ? params.specificRoles : getSuggestedRolesForKeyword(params.keyword).slice(0, 4);
      const demoItems = [];
      let idx = 0;
      roles.forEach(role => {
        params.portals.slice(0, 2).forEach(pName => {
          const loc = params.locations[idx % params.locations.length];
          idx++;
          demoItems.push({
            id: uid('cur'),
            position: role,
            roleGroup: role,
            company: `Perusahaan Contoh ${idx}`,
            location: loc,
            workType: params.workType || (idx % 2 === 0 ? 'Full-time' : 'Hybrid'),
            level: params.level || 'Staff / Officer',
            sourcePortal: pName,
            publishedAt: timeFilterLabel(params.timeFilter),
            salaryRange: '',
            snippet: `Lowongan spesifik "${role}"${params.industry ? ' di sektor ' + params.industry : ''}. Saat kunci API Gemini aktif di Pengaturan → Penyedia AI, hasil ditarik live via Google Search grounding.`,
            url: buildPortalSearchUrl(pName, buildDetailedSearchQuery(role, params), loc, params.timeFilter),
            verified: false
          });
        });
      });
      AppState.curatedJobs = demoItems;
      note.textContent = `Mode Pratinjau: ${demoItems.length} contoh lowongan spesifik siap dipilih & disimpan.`;
      populateCuratedFilters();
      renderCuratedJobs();
      showToast(`${demoItems.length} lowongan spesifik siap dikurasi!`, 'success');
    }, 350);
    return;
  }

  callGas('searchAndCurateJobs', [AppState.sessionToken, params], res => {
    btn.disabled = false;
    const d = res.data || {};
    const liveItems = Array.isArray(d.items) ? d.items : [];
    note.textContent = d.note || `Ditemukan ${liveItems.length} lowongan.`;

    if (apiBanner) {
      const showBanner = !(d.sourceMode === 'gemini-grounding' && liveItems.length > 0);
      apiBanner.classList.toggle('hidden', !showBanner);
      if (showBanner) {
        const titleEl = apiBanner.querySelector('.strong-sm');
        const subEl = apiBanner.querySelector('.caption-muted');
        if (d.sourceMode === 'quota-exceeded') {
          if (titleEl) titleEl.textContent = 'Kuota Google Gemini Habis & Pencarian Cadangan Belum Aktif';
          if (subEl) subEl.innerHTML = 'Itulah mengapa kartu di bawah berupa <strong>tautan pencarian umum</strong>. Solusi: tambahkan kunci <strong>Serper.dev</strong> / <strong>Tavily</strong> di Pengaturan (agar pencarian web tetap live via Groq/OpenRouter/Mistral), ganti model Gemini, atau klik <strong>+ Simpan ke Tracker → Upload Lowongan</strong>.';
        } else if (d.sourceMode === 'no-api-key') {
          if (titleEl) titleEl.textContent = 'Aktifkan Pencarian Lowongan Live (Judul, Perusahaan & Deskripsi Asli)';
          if (subEl) subEl.innerHTML = 'Atur kunci <strong>Google Gemini</strong>, <strong>Serper.dev</strong>, atau <strong>Tavily</strong> di Pengaturan agar pencarian menarik iklan lowongan nyata beserta deskripsi lengkap.';
        } else {
          if (titleEl) titleEl.textContent = 'Pencarian Live Sementara Tidak Tersedia';
          if (subEl) subEl.textContent = d.note || 'Menampilkan tautan pencarian portal langsung.';
        }
      }
    }

    if (liveItems.length > 0) {
      AppState.curatedJobs = liveItems.map(it => Object.assign({}, it, { roleGroup: it.position }));
      showToast(`Kurasi selesai: ${liveItems.length} lowongan spesifik ditemukan!`, 'success');
    } else {
      AppState.curatedJobs = buildExpandedFallbackItems(params);
    }

    populateCuratedFilters();
    renderCuratedJobs();
  }, () => {
    btn.disabled = false;
    note.textContent = 'Gagal mengkurasi lowongan. Coba ulang beberapa saat lagi.';
    listEl.innerHTML = '';
  }, { label: 'Mengkurasi lowongan spesifik...' });
}

function populateCuratedFilters() {
  const selP = document.getElementById('curFilterPortal');
  const selR = document.getElementById('curFilterRole');
  const all = AppState.curatedJobs || [];
  if (selP) {
    const portals = [...new Set(all.map(j => j.sourcePortal).filter(Boolean))];
    selP.innerHTML = `<option value="ALL">Semua Portal (${all.length})</option>` +
      portals.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  }
  if (selR) {
    const roles = [...new Set(all.map(j => j.roleGroup || j.position).filter(Boolean))];
    selR.innerHTML = `<option value="ALL">Semua Posisi (${roles.length})</option>` +
      roles.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  }
}

function isUrlSavedInTracker(url, position) {
  const u = String(url || '').trim().toLowerCase();
  return (AppState.data.jobs || []).some(j => {
    if (u && j.url && String(j.url).trim().toLowerCase() === u) return true;
    return !u && position && String(j.position || '').toLowerCase() === String(position).toLowerCase();
  });
}

function computeJobProfileMatch_(item) {
  const blob = [item.position, item.company, item.snippet, item.workType, item.level]
    .concat(Array.isArray(item.responsibilities) ? item.responsibilities : [])
    .concat(Array.isArray(item.qualifications) ? item.qualifications : [])
    .join(' ').toLowerCase();
  const userSkills = (AppState.data.skills || [])
    .filter(s => s && s.name && s.type !== 'minat')
    .map(s => String(s.name).trim());
  const matched = [];
  userSkills.forEach(sk => {
    if (sk.length >= 2 && blob.includes(sk.toLowerCase()) && !matched.includes(sk)) {
      matched.push(sk);
    }
  });
  let score = 0;
  if (matched.length > 0) {
    score = Math.min(96, 56 + matched.length * 10);
  } else {
    const posWords = String(item.position || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
    const expBlob = (AppState.data.experiences || []).map(e => `${e.role} ${e.company} ${e.bulletsJson || ''}`).join(' ').toLowerCase();
    const hits = posWords.filter(w => expBlob.includes(w));
    score = hits.length ? Math.min(82, 48 + hits.length * 12) : 0;
  }
  return { score, matchedSkills: matched.slice(0, 6) };
}

function getCompanyMonogram_(company, position) {
  const clean = String(company && company !== '-' ? company : position || 'LK').replace(/\(.*?\)/g, '').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase() || 'LK';
}

function renderCuratedJobs() {
  const listEl = document.getElementById('curatedJobsList');
  const detailEl = document.getElementById('curatedDetailPane');
  const toolbar = document.getElementById('curationToolbar');
  const badge = document.getElementById('curationCountBadge');
  const headingEl = document.getElementById('cariListHeading');
  const splitEl = document.getElementById('cariSplitPane');
  const filterPortal = (document.getElementById('curFilterPortal') || {}).value || 'ALL';
  const filterRole = (document.getElementById('curFilterRole') || {}).value || 'ALL';
  const quick = AppState.cariQuickFilter || 'ALL';

  let allItems = AppState.curatedJobs || [];
  let isShowingTrackerFallback = false;
  if (!allItems.length && (AppState.data.jobs || []).length) {
    isShowingTrackerFallback = true;
    allItems = (AppState.data.jobs || []).map(j => ({
      id: 'tr-' + j.id,
      _trackerId: j.id,
      position: j.position,
      roleGroup: j.position,
      company: j.company,
      location: j.location || 'Indonesia',
      workType: j.workType || '',
      level: '',
      sourcePortal: j.sourcePortal || 'Tracker',
      publishedAt: j.appliedAt ? String(j.appliedAt).slice(0, 10) : 'Di Tracker',
      salaryRange: j.salaryRange || '',
      snippet: j.jdText || 'Lowongan sudah tersimpan di papan Tracker Anda. Klik "Sesuaikan CV (AI)" untuk optimasi CV.',
      responsibilities: [],
      qualifications: [],
      url: j.url || '',
      verified: true
    }));
  }

  if (headingEl) {
    headingEl.textContent = isShowingTrackerFallback ? 'Lowongan di Tracker Anda' : 'Lowongan yang sesuai profil Anda';
  }

  const items = allItems.filter(i => {
    if (filterPortal !== 'ALL' && i.sourcePortal !== filterPortal) return false;
    if (filterRole !== 'ALL' && (i.roleGroup || i.position) !== filterRole) return false;
    if (quick !== 'ALL') {
      const q = quick.toLowerCase();
      const hay = `${i.position} ${i.workType || ''} ${i.location || ''} ${i.snippet || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (badge) badge.textContent = `${items.length} hasil`;
  if (!items.length) {
    toolbar.classList.add('hidden');
    if (splitEl) splitEl.classList.remove('mobile-detail');
    listEl.innerHTML = `<div class="empty-state" style="padding:36px 18px;"><p class="caption-muted">${allItems.length ? 'Tidak ada lowongan yang cocok dengan filter cepat ini.' : 'Ketik posisi & lokasi di atas lalu klik <strong>Cari</strong> untuk menemukan lowongan.'}</p></div>`;
    if (detailEl) detailEl.innerHTML = `<div class="empty-state" style="padding:48px 20px;"><p class="caption-muted">Hasil pencarian dan kecocokan profil akan tampil di sini.</p></div>`;
    return;
  }

  toolbar.classList.toggle('hidden', isShowingTrackerFallback);
  updateSelectedCuratedButton();

  if (!AppState.activeCuratedId || !items.some(x => x.id === AppState.activeCuratedId)) {
    AppState.activeCuratedId = items[0].id;
  }

  const avColors = ['mc-av-blue', 'mc-av-lav', 'mc-av-pink', 'mc-av-yellow'];
  listEl.innerHTML = items.map((item, idx) => {
    const active = AppState.activeCuratedId === item.id;
    const saved = Boolean(item._trackerId) || isUrlSavedInTracker(item.url, item.position);
    const checked = AppState.selectedCuratedIds.includes(item.id);
    const match = item.isSearchLink ? { score: 0, matchedSkills: [] } : computeJobProfileMatch_(item);
    const mono = getCompanyMonogram_(item.isSearchLink ? item.sourcePortal : item.company, item.position);
    const avCls = active ? 'mc-av-primary' : avColors[idx % avColors.length];
    const metaLine = [item.location, item.salaryRange || item.sourcePortal].filter(Boolean).join(' • ');
    let footBadge = `<span class="mc-badge-neutral">${esc(item.workType || item.sourcePortal || 'Full-time')}</span>`;
    if (item.isSearchLink) footBadge = `<span class="mc-badge-yellow">Tautan Pencarian</span>`;
    else if (match.score >= 80) footBadge = `<span class="mc-badge-green">${ico('sparkles', 'ico-xs')}Pelamar Unggulan</span>`;
    else if (match.score >= 60) footBadge = `<span class="mc-badge-yellow">Cocok ${match.score}%</span>`;

    return `
      <div class="mc-job-row ${active ? 'active' : ''}" onclick="selectCuratedJob('${esc(item.id)}')">
        ${!isShowingTrackerFallback ? `<input type="checkbox" class="mc-job-row-check" aria-label="Pilih ${esc(item.position)}" ${checked ? 'checked' : ''} ${saved ? 'disabled' : ''} onclick="event.stopPropagation()" onchange="toggleSelectCurated('${esc(item.id)}', this.checked)">` : ''}
        <div class="mc-job-avatar ${avCls}">${esc(mono)}</div>
        <div class="min-w-0">
          <div class="mc-job-row-top">
            <h3 class="mc-job-row-title">${esc(item.isSearchLink ? `Cari: ${item.position}` : item.position)}</h3>
            ${!item.isSearchLink && (item.verified || match.score >= 80) ? `<span class="mc-verified-ico" title="Lowongan relevan / terverifikasi">${ico('check-circle', 'ico-xs')}</span>` : ''}
          </div>
          <div class="mc-job-row-comp">${esc(item.isSearchLink ? `Portal ${item.sourcePortal}` : (item.company && item.company !== '-' ? item.company : item.sourcePortal || 'Portal Lowongan'))}</div>
          <div class="mc-job-row-meta">${esc(metaLine)}</div>
          <div class="mc-job-row-foot">
            ${footBadge}
            <span class="mc-job-time">${esc(item.publishedAt || '')}</span>
          </div>
        </div>
      </div>`;
  }).join('');

  const activeItem = items.find(x => x.id === AppState.activeCuratedId) || items[0];
  renderCuratedDetail(activeItem, isShowingTrackerFallback);
}

function selectCuratedJob(id) {
  AppState.activeCuratedId = id;
  const splitEl = document.getElementById('cariSplitPane');
  if (splitEl && window.innerWidth <= 820) splitEl.classList.add('mobile-detail');
  renderCuratedJobs();
}

function closeCuratedMobileDetail() {
  const splitEl = document.getElementById('cariSplitPane');
  if (splitEl) splitEl.classList.remove('mobile-detail');
}

function renderCuratedDetail(item, isTracker) {
  const pane = document.getElementById('curatedDetailPane');
  if (!pane || !item) return;
  const saved = Boolean(item._trackerId) || isUrlSavedInTracker(item.url, item.position);
  const match = item.isSearchLink ? { score: 0, matchedSkills: [] } : computeJobProfileMatch_(item);
  const mono = getCompanyMonogram_(item.isSearchLink ? item.sourcePortal : item.company, item.position);
  const subParts = [item.location, item.publishedAt, item.sourcePortal].filter(Boolean).join(' • ');
  const applyUrl = item.url || buildPortalSearchUrl(item.sourcePortal || 'Google Jobs', item.position, item.location === 'Indonesia' ? '' : item.location, '7d');
  const resps = Array.isArray(item.responsibilities) ? item.responsibilities : [];
  const quals = Array.isArray(item.qualifications) ? item.qualifications : [];
  const scoreBadgeText = item.isSearchLink ? 'Tautan Portal' : (match.score > 0 ? `${match.score}% Cocok` : 'Analisis di AI Tailoring');

  pane.innerHTML = `
    <button type="button" class="btn-secondary btn-xs cari-mobile-back" onclick="closeCuratedMobileDetail()">
      ${ico('chevron-left', 'ico-xs')} Kembali ke Daftar
    </button>

    <div class="cari-detail-head">
      <div class="mc-job-avatar mc-av-primary cari-detail-avatar">${esc(mono)}</div>
      <div class="min-w-0 flex-1">
        <div class="cari-detail-title-row">
          <h2 class="cari-detail-title">${esc(item.isSearchLink ? `Pencarian: "${item.position}"` : item.position)}</h2>
          ${!item.isSearchLink && (item.verified || match.score >= 80) ? `<span class="mc-verified-ico">${ico('check-circle', 'ico-sm')}</span>` : ''}
        </div>
        <div class="cari-detail-comp">${esc(item.isSearchLink ? `Halaman hasil pencarian ${item.sourcePortal} (bukan 1 iklan tunggal)` : (item.company && item.company !== '-' ? item.company : 'Perusahaan tercantum di portal'))}</div>
        <div class="cari-detail-sub">${esc(subParts)}</div>
      </div>
    </div>

    <div class="cari-detail-tags">
      ${item.level ? `<span class="cari-detail-tag cari-tag-lav">${ico('briefcase', 'ico-xs')}${esc(item.level)}</span>` : ''}
      ${item.workType ? `<span class="cari-detail-tag cari-tag-blue">${ico('clock', 'ico-xs')}${esc(item.workType)}</span>` : ''}
      ${item.salaryRange ? `<span class="cari-detail-tag cari-tag-green">${ico('wallet', 'ico-xs')}${esc(item.salaryRange)}</span>` : ''}
      ${!item.level && !item.workType && !item.salaryRange ? `<span class="cari-detail-tag cari-tag-lav">${esc(item.sourcePortal || 'Web')}</span>` : ''}
    </div>

    <div class="cari-detail-actions">
      <a href="${esc(applyUrl)}" target="_blank" rel="noopener noreferrer" class="btn-primary">
        ${item.isSearchLink ? 'Buka Hasil Pencarian' : 'Lamar Sekarang'} ${ico('external', 'ico-xs')}
      </a>
      ${item.isSearchLink
        ? `<button type="button" class="btn-secondary" onclick="openJobModal()">${ico('upload', 'ico-xs')} Upload Lowongan Asli</button>`
        : `<button type="button" class="btn-secondary" ${saved ? 'disabled' : ''} onclick="saveSingleCuratedJob('${esc(item.id)}')">${saved ? `${ico('check', 'ico-xs')} Tersimpan` : `${ico('bookmark', 'ico-xs')} Simpan ke Tracker`}</button>`}
      <button type="button" class="btn-soft-pink" onclick="tailorCuratedJobWithAi('${esc(item.id)}', ${isTracker ? 'true' : 'false'})">
        ${ico('sparkles', 'ico-xs')} Sesuaikan CV (AI)
      </button>
    </div>

    <div class="mc-match-box">
      <div class="mc-match-head">
        <div class="inline-ico-lg min-w-0">
          <div class="mc-match-icon">${ico('sparkles', 'ico-sm')}</div>
          <div class="min-w-0">
            <div class="strong-sm">Kecocokan Profil Anda</div>
            <div class="caption-muted">Berdasarkan riwayat pengalaman &amp; keahlian di Profil MyCareer</div>
          </div>
        </div>
        <span class="mc-badge-green" style="font-size:12px;padding:5px 10px;">${esc(scoreBadgeText)}</span>
      </div>
      ${match.matchedSkills.length ? `<div class="mc-match-skills">
        ${match.matchedSkills.map(s => `<span class="mc-skill-ok">${ico('check-circle', 'ico-xs')}${esc(s)}</span>`).join('')}
      </div>` : `<div class="caption-muted mt-sm">Klik <strong>Sesuaikan CV (AI)</strong> untuk analisis mendalam antara deskripsi pekerjaan dan profil Anda.</div>`}
    </div>

    <div class="cari-desc-block">
      <h3>Tentang Pekerjaan Ini</h3>
      <p>${esc(item.snippet || 'Klik "Lamar Sekarang" untuk membuka detail lengkap di halaman portal sumber.')}</p>
    </div>

    ${resps.length ? `<div class="cari-desc-block">
      <h3>Tanggung Jawab Utama</h3>
      <ul>${resps.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
    </div>` : ''}

    ${quals.length ? `<div class="cari-desc-block">
      <h3>Kualifikasi yang Dibutuhkan</h3>
      <ul>${quals.map(q => `<li>${esc(q)}</li>`).join('')}</ul>
    </div>` : ''}
  `;
}

function tailorCuratedJobWithAi(itemId, isTracker) {
  let trackerJobId = '';
  let jdText = '';
  if (isTracker) {
    trackerJobId = String(itemId).replace(/^tr-/, '');
    const j = (AppState.data.jobs || []).find(x => String(x.id) === trackerJobId);
    jdText = (j && j.jdText) || '';
  } else {
    const item = (AppState.curatedJobs || []).find(i => i.id === itemId);
    if (!item) return;
    let existing = (AppState.data.jobs || []).find(j => item.url && j.url && j.url.toLowerCase() === item.url.toLowerCase());
    if (!existing) {
      existing = toTrackerJobObj(item);
      existing.jdText = [
        item.snippet || '',
        (item.responsibilities || []).length ? 'Tanggung Jawab:\n- ' + item.responsibilities.join('\n- ') : '',
        (item.qualifications || []).length ? 'Kualifikasi:\n- ' + item.qualifications.join('\n- ') : ''
      ].filter(Boolean).join('\n\n');
      AppState.data.jobs.unshift(existing);
      persistLocalCache();
      renderTracker();
      callGas('saveJob', [AppState.sessionToken, existing]);
    }
    trackerJobId = existing.id;
    jdText = existing.jdText || '';
  }
  navigateTo('tailoring');
  setTailorSource('tracker');
  setTimeout(() => {
    const sel = document.getElementById('tailorJobSelect');
    if (sel && trackerJobId) sel.value = trackerJobId;
    const inp = document.getElementById('tailorJdInput');
    if (inp && jdText) inp.value = jdText;
    showToast('Lowongan siap dianalisis di AI Tailoring!', 'success');
  }, 80);
}

function toggleSelectCurated(id, checked) {
  if (checked) {
    if (!AppState.selectedCuratedIds.includes(id)) AppState.selectedCuratedIds.push(id);
  } else {
    AppState.selectedCuratedIds = AppState.selectedCuratedIds.filter(x => x !== id);
  }
  renderCuratedJobs();
}

function toggleSelectAllCurated(checked) {
  const filterPortal = (document.getElementById('curFilterPortal') || {}).value || 'ALL';
  const filterRole = (document.getElementById('curFilterRole') || {}).value || 'ALL';
  const visible = (AppState.curatedJobs || []).filter(i => {
    if (filterPortal !== 'ALL' && i.sourcePortal !== filterPortal) return false;
    if (filterRole !== 'ALL' && (i.roleGroup || i.position) !== filterRole) return false;
    return !isUrlSavedInTracker(i.url, i.position);
  });
  AppState.selectedCuratedIds = checked ? visible.map(i => i.id) : [];
  renderCuratedJobs();
}

function updateSelectedCuratedButton() {
  const cnt = AppState.selectedCuratedIds.length;
  const cntEl = document.getElementById('curSelectedCount');
  const btn = document.getElementById('btnSaveSelectedCurated');
  if (cntEl) cntEl.textContent = String(cnt);
  if (btn) {
    btn.disabled = cnt === 0;
    btn.classList.toggle('hidden', cnt === 0);
  }
}

function toTrackerJobObj(item) {
  const fullJd = [
    item.snippet || '',
    Array.isArray(item.responsibilities) && item.responsibilities.length ? 'Tanggung Jawab:\n- ' + item.responsibilities.join('\n- ') : '',
    Array.isArray(item.qualifications) && item.qualifications.length ? 'Kualifikasi:\n- ' + item.qualifications.join('\n- ') : ''
  ].filter(Boolean).join('\n\n');
  return {
    id: uid('job'),
    position: item.position,
    company: item.company && item.company !== '-' ? item.company : '-',
    location: item.location || '',
    workType: item.workType || '',
    salaryRange: item.salaryRange || '',
    sourcePortal: item.sourcePortal || 'Web',
    url: item.url || '',
    jdText: fullJd,
    status: 'Wishlist',
    hrName: '',
    hrContact: '',
    matchScore: computeJobProfileMatch_(item).score || 0,
    appliedAt: '',
    archived: 'false'
  };
}

function saveSingleCuratedJob(id) {
  const item = (AppState.curatedJobs || []).find(i => i.id === id);
  if (!item) return;
  const job = toTrackerJobObj(item);
  AppState.data.jobs.unshift(job);
  AppState.selectedCuratedIds = AppState.selectedCuratedIds.filter(x => x !== id);
  persistLocalCache();
  renderCuratedJobs();
  renderSavedJobsMini();
  renderDashboard();
  renderTracker();
  showToast('Disimpan ke Tracker: ' + item.position, 'success');
  callGas('saveJob', [AppState.sessionToken, job]);
}

function saveSelectedCuratedJobs() {
  const selected = (AppState.curatedJobs || []).filter(i => AppState.selectedCuratedIds.includes(i.id));
  if (!selected.length) return;
  const newJobs = selected.map(toTrackerJobObj);
  AppState.data.jobs = newJobs.concat(AppState.data.jobs);
  AppState.selectedCuratedIds = [];
  const allCb = document.getElementById('curSelectAll');
  if (allCb) allCb.checked = false;
  persistLocalCache();
  renderCuratedJobs();
  renderSavedJobsMini();
  renderDashboard();
  renderTracker();
  showToast(`${newJobs.length} lowongan terpilih disimpan ke Tracker!`, 'success');
  callGas('saveJobsBatch', [AppState.sessionToken, newJobs]);
}

function renderSavedJobsMini() {
  const wrap = document.getElementById('savedJobsMiniList');
  if (!wrap) return;
  const latest = (AppState.data.jobs || []).slice(0, 5);
  if (!latest.length) {
    wrap.innerHTML = `<div class="caption-muted">Belum ada lowongan tersimpan.</div>`;
    return;
  }
  wrap.innerHTML = latest.map(j => `
    <div class="search-history-item" onclick="openJobDetail('${esc(j.id)}')">
      <div class="sh-meta">
        <div class="sh-title">${esc(j.position)}</div>
        <div class="sh-sub">
          <span class="status-chip chip-active" style="padding:1px 6px;font-size:10.5px;">${esc(j.sourcePortal || 'Web')}</span>
          <span>${esc(j.location || '-')}</span>
        </div>
      </div>
    </div>`).join('');
}

function timeFilterLabel(tf) {
  if (tf === '24h') return '24 jam';
  if (tf === '7d') return '7 hari';
  if (tf === '30d') return '30 hari';
  return 'Semua waktu';
}

function recordSearchHistory(entry) {
  const kw = String(entry.keyword || '').trim();
  if (!kw) return;
  const locs = Array.isArray(entry.locations) ? entry.locations.filter(Boolean) : (entry.location ? [entry.location] : []);
  const portals = Array.isArray(entry.portals) ? entry.portals.filter(Boolean) : (entry.portal ? [entry.portal] : ['Portal']);
  const tf = entry.timeFilter || 'all';
  const locStr = locs.join(', ');
  const portalStr = portals.length >= ALL_PORTALS.length ? 'Semua Sumber' : portals.join(', ');
  const key = `${kw.toLowerCase()}|${locStr.toLowerCase()}|${portalStr.toLowerCase()}`;
  AppState.searchHistory = (AppState.searchHistory || []).filter(item => {
    const ik = `${String(item.keyword || '').toLowerCase()}|${String(item.location || '').toLowerCase()}|${String(item.portal || '').toLowerCase()}`;
    return ik !== key;
  });
  AppState.searchHistory.unshift({
    id: uid('sh'),
    keyword: kw,
    specificRoles: Array.isArray(entry.specificRoles) ? entry.specificRoles : [],
    level: entry.level || '',
    workType: entry.workType || '',
    industry: entry.industry || '',
    excludeKeywords: entry.excludeKeywords || '',
    location: locStr,
    locations: locs,
    timeFilter: tf,
    portal: portalStr,
    portals: portals,
    url: entry.url || '',
    searchedAt: new Date().toISOString()
  });
  AppState.searchHistory = AppState.searchHistory.slice(0, 30);
  persistLocalCache();
  renderSearchHistory();
  syncSearchHistoryToServer();
}

let searchHistSyncTimer = null;
function syncSearchHistoryToServer() {
  const json = JSON.stringify(AppState.searchHistory.slice(0, 30));
  if (AppState.data && AppState.data.config) {
    AppState.data.config.SEARCH_HISTORY = json;
  }
  clearTimeout(searchHistSyncTimer);
  searchHistSyncTimer = setTimeout(() => {
    callGas('saveConfigBatch', [AppState.sessionToken, { SEARCH_HISTORY: json }], null, null, { silent: true });
  }, 500);
}

function renderSearchHistory() {
  const wrap = document.getElementById('searchHistoryList');
  const countEl = document.getElementById('searchHistoryCount');
  const clearBtn = document.getElementById('btnClearSearchHistory');
  if (!wrap) return;
  const list = AppState.searchHistory || [];
  if (countEl) countEl.textContent = String(list.length);
  if (clearBtn) clearBtn.classList.toggle('hidden', list.length === 0);

  if (!list.length) {
    wrap.innerHTML = `<div class="empty-state" style="padding:20px 14px;"><p class="caption-muted">Belum ada pencarian tercatat. Mulai cari &amp; kurasi lowongan untuk mencatat otomatis.</p></div>`;
    return;
  }

  wrap.innerHTML = list.map(item => `
    <div class="search-history-item" onclick="applySearchHistoryItem('${esc(item.id)}')" title="Klik untuk menerapkan filter kembali">
      <div class="sh-meta">
        <div class="sh-title">${esc(item.keyword)}</div>
        <div class="sh-sub">
          <span class="status-chip chip-lavender" style="padding:1px 6px;font-size:10.5px;">${esc(item.portal || 'Portal')}</span>
          ${item.location ? `<span>${esc(item.location)}</span>` : ''}
          <span>• ${esc(formatShortDate(item.searchedAt))}</span>
        </div>
      </div>
      <div class="sh-actions" onclick="event.stopPropagation()">
        ${item.url ? `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer" class="sh-action-btn" title="Buka pencarian lagi" aria-label="Buka pencarian ${esc(item.keyword)}">${ico('external', 'ico-xs')}</a>` : ''}
        <button type="button" class="sh-action-btn del" title="Hapus" aria-label="Hapus riwayat ${esc(item.keyword)}" onclick="deleteSearchHistoryItem('${esc(item.id)}')">${ico('x', 'ico-xs')}</button>
      </div>
    </div>`).join('');
}

function applySearchHistoryItem(id) {
  const item = (AppState.searchHistory || []).find(x => x.id === id);
  if (!item) return;
  document.getElementById('searchKeyword').value = item.keyword || '';
  document.getElementById('searchTimeFilter').value = item.timeFilter || 'all';
  if (document.getElementById('searchLevel')) document.getElementById('searchLevel').value = item.level || '';
  if (document.getElementById('searchWorkType')) document.getElementById('searchWorkType').value = item.workType || '';
  if (document.getElementById('searchIndustry')) document.getElementById('searchIndustry').value = item.industry || '';
  if (document.getElementById('searchExclude')) document.getElementById('searchExclude').value = item.excludeKeywords || '';
  AppState.searchRoles = Array.isArray(item.specificRoles) ? [...item.specificRoles] : [];
  AppState.searchLocations = Array.isArray(item.locations) && item.locations.length
    ? [...item.locations]
    : String(item.location || '').split(',').map(s => s.trim()).filter(Boolean);
  if (Array.isArray(item.portals) && item.portals.length && item.portals.length < ALL_PORTALS.length) {
    AppState.searchPortals = [...item.portals];
  } else {
    AppState.searchPortals = ['ALL'];
  }
  renderRoleChips();
  renderPortalSelectChips();
  renderLocationChips();
  renderPortalLinks();
  showToast('Filter pencarian diterapkan: ' + item.keyword, 'success');
}

function deleteSearchHistoryItem(id) {
  AppState.searchHistory = (AppState.searchHistory || []).filter(x => x.id !== id);
  persistLocalCache();
  renderSearchHistory();
  syncSearchHistoryToServer();
}

function clearSearchHistory() {
  if (!confirm('Hapus semua riwayat pekerjaan yang dicari?')) return;
  AppState.searchHistory = [];
  persistLocalCache();
  renderSearchHistory();
  syncSearchHistoryToServer();
  showToast('Riwayat pencarian dibersihkan.', 'success');
}

function loadGmailJobAlerts() {
  const lbl = document.getElementById('gmailLabelInput').value.trim() || 'Job Alert';
  const wrap = document.getElementById('gmailAlertsList');
  if (!IS_GAS) {
    wrap.innerHTML = `<div class="empty-state"><p>Pembaca Gmail Job Alert aktif saat aplikasi di-deploy di Google Apps Script (label: <strong>${esc(lbl)}</strong>).</p></div>`;
    return;
  }
  wrap.innerHTML = `<div class="skeleton" style="height:64px"></div>`;
  callGas('fetchJobAlertsFromGmail', [AppState.sessionToken, lbl], res => {
    const items = res.data || [];
    if (!items.length) {
      wrap.innerHTML = `<div class="caption-muted">Belum ada email ditemukan pada label "${esc(lbl)}".</div>`;
      return;
    }
    wrap.innerHTML = items.map(it => `
      <div class="folder-row mt-xs">
        <div class="min-w-0">
          <div class="strong-sm">${esc(it.subject)}</div>
          <div class="caption-muted">${esc(it.snippet)}</div>
        </div>
        <span class="caption-muted">${esc(formatShortDate(it.date))}</span>
      </div>`).join('');
  }, () => {
    wrap.innerHTML = `<div class="caption-muted text-danger">Gagal membaca Gmail.</div>`;
  });
}

// ============================================================================
// 8. TRACKER LAMARAN (KANBAN DRAG-AND-DROP + TABEL + DETAIL DRAWER)
// ============================================================================

function setTrackerView(v) {
  AppState.trackerView = v;
  document.querySelectorAll('[data-tr-view]').forEach(b => b.classList.toggle('active', b.dataset.trView === v));
  document.getElementById('trackerKanbanWrap').classList.toggle('hidden', v !== 'kanban');
  document.getElementById('trackerTableWrap').classList.toggle('hidden', v !== 'table');
  renderTracker();
}

function getFilteredJobs() {
  const st = document.getElementById('trFilterStatus').value;
  const pt = document.getElementById('trFilterPortal').value;
  const tf = (document.getElementById('trFilterTime') || {}).value || 'all';
  const cutoff = tf !== 'all' ? (Date.now() - Number(tf) * 86400000) : 0;
  const normStatus = s => (s === 'Screening HR' ? 'Applied' : s);
  return (AppState.data.jobs || []).filter(j => {
    const js = normStatus(j.status);
    if (st !== 'ALL' && js !== st) return false;
    if (pt !== 'ALL' && j.sourcePortal !== pt) return false;
    if (cutoff > 0) {
      const ts = Date.parse(j.appliedAt || j.updatedAt || j.createdAt || '');
      if (ts && ts < cutoff) return false;
    }
    return true;
  });
}

function renderTracker() {
  const jobs = getFilteredJobs();
  const activeCount = (AppState.data.jobs || []).filter(j => j.status !== 'Rejected/Archived').length;
  document.getElementById('trackerCountBadge').textContent = `${activeCount} Lamaran Aktif`;

  if (AppState.trackerView === 'kanban') {
    const board = document.getElementById('trackerKanbanWrap');
    const monoClasses = ['tr-mono-lav', 'tr-mono-blue', 'tr-mono-pink', 'tr-mono-green'];
    board.innerHTML = JOB_STATUSES.map(col => {
      const colJobs = jobs.filter(j => (j.status === 'Screening HR' ? 'Applied' : j.status) === col.id);
      const notifBanner = col.id === 'Applied'
        ? `<div class="tr-notif-card">${ico('alert', 'ico-xs')}<div><strong>Notifikasi Aktif:</strong> Pengingat jadwal interview otomatis saat webapp dibuka</div></div>`
        : '';
      return `
        <div class="kanban-col" data-status="${esc(col.id)}" ondragover="onKanbanDragOver(event)" ondragleave="onKanbanDragLeave(event)" ondrop="onKanbanDrop(event, '${esc(col.id)}')">
          <div class="kanban-col-head">
            <div class="kanban-col-title"><span class="col-dot" style="background:${col.dot}"></span>${esc(col.id)}</div>
            <span class="kanban-count">${colJobs.length}</span>
          </div>
          ${notifBanner}
          ${colJobs.map((j, idx) => {
            const isSelected = AppState.selectedTrackerJobId === j.id;
            const compName = j.company && j.company !== '-' ? j.company : (j.sourcePortal || 'Tersimpan cepat');
            const monoCls = col.id === 'Offering' ? 'tr-mono-green' : (isSelected ? 'tr-mono-solid' : monoClasses[idx % monoClasses.length]);
            const offerBox = (col.id === 'Offering' && j.salaryRange)
              ? `<div class="tr-offer-box"><div class="tr-offer-lbl">Gaji Ditawarkan</div><div class="tr-offer-val">${esc(j.salaryRange)}</div></div>
                 <button type="button" class="tr-offer-link" onclick="event.stopPropagation(); navigateTo('gaji')">${ico('wallet', 'ico-xs')} Cek di Kalkulator Gaji</button>`
              : (col.id === 'Offering' ? `<button type="button" class="tr-offer-link" onclick="event.stopPropagation(); navigateTo('gaji')">${ico('wallet', 'ico-xs')} Cek di Kalkulator Gaji</button>` : '');
            return `
            <div class="kanban-card ${isSelected ? 'selected-card' : ''}" draggable="true" ondragstart="onKanbanDragStart(event, '${esc(j.id)}')" onclick="openJobDetail('${esc(j.id)}')">
              <div class="kanban-card-top">
                <div class="tr-card-mono ${monoCls}">${esc(initials(compName))}</div>
                <span class="status-chip ${col.chip}">${esc(col.label)}</span>
              </div>
              <div class="kanban-pos">${esc(j.position)}</div>
              <div class="kanban-comp">${esc(compName)}</div>
              ${offerBox}
              <div class="kanban-foot">
                <span class="match-mini">${ico('sparkles', 'ico-xs')} ${Number(j.matchScore) || 0}% Cocok</span>
                <span class="caption-muted">${esc(formatShortDate(j.appliedAt || j.updatedAt))}</span>
              </div>
              <div class="mobile-status-sel" onclick="event.stopPropagation()">
                <select aria-label="Pindah status ${esc(j.position)}" onchange="moveJobStatus('${esc(j.id)}', this.value)">
                  ${JOB_STATUSES.map(s => `<option value="${esc(s.id)}" ${s.id === j.status ? 'selected' : ''}>${esc(s.id)}</option>`).join('')}
                </select>
              </div>
            </div>`;
          }).join('')}
          ${!colJobs.length ? `<div class="caption-muted" style="text-align:center;padding:18px 8px;">Tarik kartu ke sini</div>` : ''}
        </div>`;
    }).join('');
  } else {
    const wrap = document.getElementById('trackerTableWrap');
    wrap.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Perusahaan</th><th>Posisi</th><th>Portal</th><th>Status</th><th>Skor</th><th>Tanggal</th><th class="text-right">Aksi</th></tr></thead>
      <tbody>
        ${jobs.map(j => {
          const col = JOB_STATUSES.find(s => s.id === j.status) || JOB_STATUSES[0];
          return `<tr onclick="openJobDetail('${esc(j.id)}')" style="cursor:pointer">
            <td><strong>${esc(j.company)}</strong></td>
            <td>${esc(j.position)}</td>
            <td>${esc(j.sourcePortal || '-')}</td>
            <td><span class="status-chip ${col.chip}">${esc(j.status)}</span></td>
            <td>${Number(j.matchScore) || 0}%</td>
            <td>${esc(formatShortDate(j.appliedAt))}</td>
            <td class="text-right"><button type="button" class="btn-secondary btn-xs" onclick="event.stopPropagation(); openJobModal('${esc(j.id)}')">Edit</button></td>
          </tr>`;
        }).join('') || `<tr><td colspan="7" style="text-align:center;padding:24px;">Tidak ada data lamaran.</td></tr>`}
      </tbody>
    </table></div>`;
  }
}

let draggedJobId = null;
function onKanbanDragStart(e, jobId) {
  draggedJobId = jobId;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', jobId);
}
function onKanbanDragOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}
function onKanbanDragLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}
function onKanbanDrop(e, newStatus) {
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  const jobId = draggedJobId || e.dataTransfer.getData('text/plain');
  draggedJobId = null;
  if (jobId) moveJobStatus(jobId, newStatus);
}

function moveJobStatus(jobId, newStatus) {
  const job = (AppState.data.jobs || []).find(j => j.id === jobId);
  if (!job || job.status === newStatus) return;
  const old = job.status;
  job.status = newStatus;
  if (newStatus === 'Applied' && !job.appliedAt) job.appliedAt = new Date().toISOString().slice(0, 10);
  job.archived = newStatus === 'Rejected/Archived' ? 'true' : 'false';

  const act = {
    id: uid('act'),
    jobId: jobId,
    type: 'Perubahan Status',
    date: new Date().toISOString(),
    notes: `Status berubah dari ${old} ke ${newStatus}`,
    reminderSent: 'true'
  };
  AppState.data.activities.unshift(act);
  persistLocalCache();
  renderTracker();
  renderDashboardKpisAndCharts();
  showToast(`Status pindah ke ${newStatus}`, 'success');

  callGas('updateJobStatus', [AppState.sessionToken, jobId, newStatus, act.notes]);
}

function openFullJdModal(jobId) {
  const job = (AppState.data.jobs || []).find(j => j.id === jobId);
  if (!job) return;
  document.getElementById('genericModalTitle').textContent = `Job Description — ${job.position}`;
  document.getElementById('genericModalBody').innerHTML = `
    <div class="caption-muted mb-sm">${esc(job.company || '')}${job.location ? ' • ' + esc(job.location) : ''}</div>
    <div class="tr-jd-box" style="max-height:60vh;color:var(--text-primary);">${esc(job.jdText || 'Belum ada arsip JD.')}</div>
    <div class="btn-group justify-end mt-md">
      <button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Tutup</button>
      <button type="button" class="btn-primary" onclick="closeModal('genericModal'); closeJobDetail(); navigateTo('tailoring'); document.getElementById('tailorJobSelect').value='${esc(job.id)}'; onTailorJobSelect();">${ico('sparkles', 'ico-xs')} AI Tailoring</button>
    </div>`;
  openModal('genericModal');
}

function openJobDetail(jobId) {
  const job = (AppState.data.jobs || []).find(j => j.id === jobId);
  if (!job) return;
  AppState.selectedTrackerJobId = jobId;
  renderTracker();
  const col = JOB_STATUSES.find(s => s.id === job.status) || JOB_STATUSES[0];
  const acts = (AppState.data.activities || []).filter(a => a.jobId === jobId).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const linkedDoc = (AppState.data.documents || []).find(d => d.jobId === jobId);
  const compName = job.company && job.company !== '-' ? job.company : (job.sourcePortal || 'Tersimpan cepat');
  const nextAct = acts.find(a => /interview|screening|test|asesmen|hr|user/i.test(a.type || '')) || acts[0];
  const jdPreview = String(job.jdText || '').trim();
  const jdShort = jdPreview.length > 220 ? jdPreview.slice(0, 220) + '…' : jdPreview;

  document.getElementById('jobDetailContent').innerHTML = `
    <div class="card-head-row" style="align-items:flex-start;">
      <div class="inline-ico-lg min-w-0">
        <div class="tr-card-mono tr-mono-solid" style="width:46px;height:46px;font-size:16px;border-radius:12px;">${esc(initials(compName))}</div>
        <div class="min-w-0">
          <h3 class="modal-title" style="font-size:17px;">${esc(job.position)}</h3>
          <div class="caption-muted">${esc(compName)}</div>
        </div>
      </div>
      <button type="button" class="icon-btn" onclick="closeJobDetail()" aria-label="Tutup detail">${ico('x', 'ico-sm')}</button>
    </div>

    <div class="tr-status-strip mt-md">
      <div class="inline-ico">
        <span class="status-chip ${col.chip}">${esc(col.label)}</span>
        <span class="caption-muted" style="font-weight:600;">${esc(job.status)}</span>
      </div>
      <span class="match-mini">${ico('sparkles', 'ico-xs')} ${Number(job.matchScore) || 0}% Kecocokan</span>
    </div>

    <div class="field mt-sm">
      <select id="detailStatusSel" aria-label="Ubah status lamaran" onchange="moveJobStatus('${esc(job.id)}', this.value); openJobDetail('${esc(job.id)}')">
        ${JOB_STATUSES.map(s => `<option value="${esc(s.id)}" ${s.id === job.status ? 'selected' : ''}>Pindah Status: ${esc(s.id)}</option>`).join('')}
      </select>
    </div>

    <div class="mt-md">
      <div class="tr-sec-label mb-xs">Jadwal Mendatang</div>
      <div class="tr-schedule-card">
        <div class="tr-schedule-ico">${ico('video', 'ico-sm')}</div>
        <div class="min-w-0 flex-1">
          <div class="strong-sm">${nextAct ? esc(nextAct.type) : 'Belum ada jadwal'}</div>
          <div class="caption-muted">${nextAct ? `${esc(formatShortDate(nextAct.date))}${nextAct.notes ? ' • ' + esc(nextAct.notes.slice(0, 48)) : ''}` : 'Klik "+ Aktivitas" untuk menambahkan jadwal interview.'}</div>
        </div>
      </div>
      <button type="button" class="tr-interview-cta" onclick="closeJobDetail(); navigateTo('interview');">
        <span class="inline-ico">${ico('sparkles', 'ico-sm')} Belajar Interview (Q&amp;A &amp; SWOT)</span>
        <span>→</span>
      </button>
    </div>

    <div class="mt-md">
      <div class="tr-sec-label mb-xs">Informasi Lowongan</div>
      <div class="tr-info-card">
        <div class="tr-info-row">
          <span class="caption-muted">Link Lowongan</span>
          <span>${job.url ? `<a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer" class="btn-link inline-ico" style="font-weight:700;">${esc(job.sourcePortal || 'Buka Link')} ${ico('external', 'ico-xs')}</a>` : `<span class="status-chip chip-lavender">${esc(job.sourcePortal || '-')}</span>`}</span>
        </div>
        <div class="tr-info-row">
          <span class="caption-muted">Kontak HRD</span>
          <span style="text-align:right;min-width:0;">
            ${job.hrName ? `<div class="strong-sm">${esc(job.hrName)}</div>` : ''}
            ${job.hrContact ? `<a href="mailto:${esc(job.hrContact)}" class="caption-muted" style="color:var(--primary);word-break:break-all;">${esc(job.hrContact)}</a>` : (!job.hrName ? '-' : '')}
          </span>
        </div>
        <div class="tr-info-row">
          <span class="caption-muted">Versi CV Tertaut</span>
          <span>${linkedDoc ? `<button type="button" class="status-chip chip-active" style="border:none;cursor:pointer;" onclick="closeJobDetail(); navigateTo('dokumen'); selectDoc('${esc(linkedDoc.id)}')">${ico('file', 'ico-xs')} ${esc(linkedDoc.fileName.slice(0, 22))}${linkedDoc.fileName.length > 22 ? '…' : ''}</button>` : `<button type="button" class="btn-link" onclick="closeJobDetail(); navigateTo('dokumen'); openCreateDocModal('${esc(job.id)}')">+ Buat CV</button>`}</span>
        </div>
      </div>
    </div>

    <div class="mt-md">
      <div class="card-head-row mb-xs">
        <span class="tr-sec-label">Arsip Job Description</span>
        <div class="btn-group">
          ${jdPreview.length > 220 ? `<button type="button" class="btn-link" style="font-size:11.5px;" onclick="openFullJdModal('${esc(job.id)}')">Lihat Penuh</button>` : ''}
          <button type="button" class="btn-link" style="font-size:11.5px;" onclick="closeJobDetail(); navigateTo('tailoring'); document.getElementById('tailorJobSelect').value='${esc(job.id)}'; onTailorJobSelect();">AI Tailoring</button>
        </div>
      </div>
      <div class="tr-jd-box">${esc(jdShort || 'Belum ada arsip JD.')}</div>
    </div>

    <div class="mt-md">
      <div class="card-head-row mb-xs">
        <span class="tr-sec-label">Catatan Aktivitas</span>
        <button type="button" class="btn-secondary btn-xs" onclick="openAddActivityModal('${esc(job.id)}')">+ Aktivitas</button>
      </div>
      <div class="tr-timeline">
        ${acts.map((a, i) => `
          <div class="tr-tl-item">
            <span class="tr-tl-dot" style="background:${i === 0 ? 'var(--primary)' : 'var(--teal)'};"></span>
            <div class="min-w-0">
              <div class="tr-tl-title">${esc(a.type)}</div>
              <div class="tr-tl-sub">${esc(formatShortDate(a.date))}${a.notes ? ' • ' + esc(a.notes) : ''}</div>
            </div>
          </div>`).join('') || `<div class="caption-muted">Belum ada catatan aktivitas.</div>`}
      </div>
    </div>

    <div class="btn-group mt-lg">
      <button type="button" class="btn-secondary flex-1" onclick="closeJobDetail(); openJobModal('${esc(job.id)}')">${ico('edit', 'ico-xs')} Edit</button>
      <button type="button" class="btn-danger" onclick="confirmDeleteJob('${esc(job.id)}')">${ico('trash', 'ico-xs')} Hapus</button>
    </div>
  `;
  document.getElementById('jobDetailDrawer').classList.remove('hidden');
}

function closeJobDetail() {
  document.getElementById('jobDetailDrawer').classList.add('hidden');
  AppState.selectedTrackerJobId = null;
  document.querySelectorAll('.kanban-card.selected-card').forEach(el => el.classList.remove('selected-card'));
}

function openJobModal(jobId) {
  const j = jobId ? (AppState.data.jobs || []).find(x => x.id === jobId) : {};
  const portals = ['LinkedIn','JobStreet','Glints','Indeed','Kalibrr','Dealls','Google Jobs','Lainnya'];
  document.getElementById('genericModalTitle').textContent = jobId ? 'Edit Lowongan' : 'Tambah Lowongan Baru';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitJobModal(event, '${esc(jobId || '')}')">
      <label class="upload-dropzone" id="jobUploadDz">
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,text/plain" hidden onchange="handleJobFileUpload(event)">
        <div class="upload-dz-title inline-ico">${ico('upload', 'ico-sm')} Upload Poster / Screenshot / PDF Lowongan</div>
        <div class="upload-dz-sub" id="jobUploadStatus">JPG, PNG, WEBP, PDF, atau TXT (maks. 4 MB) — isian terisi otomatis oleh AI</div>
      </label>

      <div class="grid-2">
        <div class="field"><label for="jmCompany">Perusahaan *</label><input id="jmCompany" type="text" required value="${esc(j.company && j.company !== '-' ? j.company : '')}"></div>
        <div class="field"><label for="jmPos">Posisi *</label><input id="jmPos" type="text" required value="${esc(j.position || '')}"></div>
      </div>
      <div class="grid-2">
        <div class="field"><label for="jmLoc">Lokasi</label><input id="jmLoc" type="text" value="${esc(j.location || '')}"></div>
        <div class="field"><label for="jmWork">Tipe Kerja</label><input id="jmWork" type="text" value="${esc(j.workType || 'Full-time')}"></div>
      </div>
      <div class="grid-2">
        <div class="field"><label for="jmPortal">Portal Sumber</label>
          <select id="jmPortal">${portals.map(p => `<option value="${p}" ${j.sourcePortal===p?'selected':''}>${p}</option>`).join('')}</select>
        </div>
        <div class="field"><label for="jmStatus">Status</label>
          <select id="jmStatus">${JOB_STATUSES.map(s => `<option value="${s.id}" ${j.status===s.id?'selected':''}>${s.id}</option>`).join('')}</select>
        </div>
      </div>
      <div class="field"><label for="jmHrEmail">Email HRD</label><input id="jmHrEmail" type="email" placeholder="hrd@perusahaan.com" value="${esc(j.hrContact || '')}"></div>
      <div class="field"><label for="jmJd">Arsip Job Description</label><textarea id="jmJd" rows="4">${esc(j.jdText || '')}</textarea></div>
      <div class="btn-group justify-end mt-sm">
        <button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button>
        <button type="submit" class="btn-primary">Simpan Lowongan</button>
      </div>
    </form>`;
  openModal('genericModal');
}

function handleJobFileUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf', 'text/plain'];
  if (!allowed.includes(file.type)) {
    showToast('Format berkas wajib JPG, PNG, WEBP, PDF, atau TXT.', 'error');
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    showToast('Ukuran berkas maksimal 4 MB.', 'error');
    return;
  }
  const dz = document.getElementById('jobUploadDz');
  const st = document.getElementById('jobUploadStatus');
  if (dz) dz.classList.add('loading');
  if (st) st.textContent = `Membaca "${file.name}" dengan AI...`;

  const reader = new FileReader();
  reader.onload = ev => {
    const dataUrl = ev.target.result;
    if (!IS_GAS) {
      setTimeout(() => {
        if (dz) dz.classList.remove('loading');
        if (st) st.textContent = `Berhasil membaca "${file.name}" (Mode Pratinjau). Periksa isian di bawah.`;
        if (file.type === 'text/plain') {
          try {
            const txt = atob(String(dataUrl).split(',')[1] || '');
            document.getElementById('jmJd').value = txt.slice(0, 4000);
            const em = txt.match(/[^\s@]+@[^\s@]+\.[^\s@]+/);
            if (em) document.getElementById('jmHrEmail').value = em[0];
          } catch (err) {}
        }
        showToast('Ekstraksi pratinjau selesai!', 'success');
      }, 300);
      return;
    }

    callGas('extractJobFromUpload', [AppState.sessionToken, dataUrl, file.name, file.type], res => {
      if (dz) dz.classList.remove('loading');
      const d = res.data || {};
      if (d.company) document.getElementById('jmCompany').value = d.company;
      if (d.position) document.getElementById('jmPos').value = d.position;
      if (d.location) document.getElementById('jmLoc').value = d.location;
      if (d.workType) document.getElementById('jmWork').value = d.workType;
      if (d.hrEmail) document.getElementById('jmHrEmail').value = d.hrEmail;
      if (d.jdText) document.getElementById('jmJd').value = d.jdText;
      if (d.sourcePortal) {
        const sel = document.getElementById('jmPortal');
        const match = Array.from(sel.options).find(o => o.value.toLowerCase() === d.sourcePortal.toLowerCase());
        if (match) sel.value = match.value;
      }
      if (st) st.textContent = `Berhasil mengisi otomatis dari "${file.name}" (${d.latencyMs || 0} ms). Silakan periksa sebelum menyimpan.`;
      showToast('Isian lowongan berhasil diisi otomatis!', 'success');
    }, () => {
      if (dz) dz.classList.remove('loading');
      if (st) st.textContent = 'Gagal mengekstrak berkas. Pastikan minimal satu Penyedia AI aktif di Pengaturan.';
    }, { label: 'Membaca berkas lowongan...' });
  };
  reader.readAsDataURL(file);
}

function submitJobModal(e, jobId) {
  e.preventDefault();
  const prev = jobId ? AppState.data.jobs.find(j => j.id === jobId) : null;
  const obj = Object.assign({}, prev || { id: uid('job'), matchScore: 0, archived: 'false', appliedAt: '', url: '', salaryRange: '', hrName: '' }, {
    company: document.getElementById('jmCompany').value.trim(),
    position: document.getElementById('jmPos').value.trim(),
    location: document.getElementById('jmLoc').value.trim(),
    workType: document.getElementById('jmWork').value.trim(),
    sourcePortal: document.getElementById('jmPortal').value,
    status: document.getElementById('jmStatus').value,
    hrContact: document.getElementById('jmHrEmail').value.trim(),
    jdText: document.getElementById('jmJd').value.trim()
  });
  if (obj.status === 'Applied' && !obj.appliedAt) obj.appliedAt = new Date().toISOString().slice(0, 10);
  if (prev) Object.assign(prev, obj);
  else AppState.data.jobs.unshift(obj);

  persistLocalCache();
  closeModal('genericModal');
  renderAll();
  showToast('Lowongan berhasil disimpan!', 'success');
  callGas('saveJob', [AppState.sessionToken, obj]);
}

function confirmDeleteJob(jobId) {
  if (!confirm('Hapus lowongan ini dari Tracker?')) return;
  AppState.data.jobs = AppState.data.jobs.filter(j => j.id !== jobId);
  persistLocalCache();
  closeJobDetail();
  renderAll();
  showToast('Lowongan dihapus.', 'success');
  callGas('deleteJob', [AppState.sessionToken, jobId]);
}

function openAddActivityModal(jobId) {
  document.getElementById('genericModalTitle').textContent = 'Tambah Aktivitas / Jadwal Interview';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitActivityModal(event, '${esc(jobId)}')">
      <div class="field"><label for="amType">Jenis Aktivitas</label>
        <select id="amType"><option>Interview Video</option><option>Telepon HR</option><option>Tes Teknis</option><option>Diskusi Offer</option><option>Follow-up Email</option><option>Catatan</option></select>
      </div>
      <div class="grid-2">
        <div class="field"><label for="amDate">Waktu Jadwal</label><input id="amDate" type="datetime-local" required></div>
        <div class="field"><label for="amRem">Pengingat Email (opsional)</label><input id="amRem" type="datetime-local"></div>
      </div>
      <div class="field"><label for="amNotes">Catatan</label><textarea id="amNotes" rows="3" placeholder="Link Zoom/Meet, topik yang perlu disiapkan..."></textarea></div>
      <div class="btn-group justify-end mt-sm">
        <button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button>
        <button type="submit" class="btn-primary">Simpan Jadwal</button>
      </div>
    </form>`;
  openModal('genericModal');
}

function submitActivityModal(e, jobId) {
  e.preventDefault();
  const act = {
    id: uid('act'),
    jobId: jobId,
    type: document.getElementById('amType').value,
    date: document.getElementById('amDate').value ? new Date(document.getElementById('amDate').value).toISOString() : new Date().toISOString(),
    reminderAt: document.getElementById('amRem').value ? new Date(document.getElementById('amRem').value).toISOString() : '',
    notes: document.getElementById('amNotes').value.trim(),
    reminderSent: 'false'
  };
  AppState.data.activities.unshift(act);
  persistLocalCache();
  closeModal('genericModal');
  renderDashboardInterviews();
  renderDashboardKpisAndCharts();
  openJobDetail(jobId);
  showToast('Aktivitas tersimpan!', 'success');
  callGas('saveActivity', [AppState.sessionToken, act]);
}

// ============================================================================
// 9. PROFIL & BIODATA (SESUAI STITCH profil_biodata_mycareer)
// ============================================================================

function setProfileTab(tab) {
  AppState.profileTab = tab;
  document.querySelectorAll('[data-prof-tab]').forEach(b => b.classList.toggle('active', b.dataset.profTab === tab));
  renderProfile();
}

function renderProfile() {
  const wrap = document.getElementById('profileTabContent');
  const tab = AppState.profileTab;
  const cfg = AppState.data.config || {};

  if (tab === 'identitas') {
    const rows = AppState.data.profile || [];
    const filled = rows.filter(r => r.valueId).length;
    const pct = Math.min(100, Math.round(((filled + (AppState.data.experiences.length ? 2 : 0) + (AppState.data.skills.length ? 2 : 0)) / (rows.length + 4)) * 100));
    const fullName = (rows.find(r => r.field === 'Nama Lengkap') || {}).valueId || 'Nama Anda';
    const role = (rows.find(r => r.field === 'Jabatan Utama') || {}).valueId || 'Posisi Target';

    wrap.innerHTML = `
      <div class="profile-grid">
        <div class="stack-list">
          <div class="surface-card">
            <div class="card-head-row mb-md">
              <h2 class="section-title">Foto Profil (3×4)</h2>
              <span class="status-chip chip-active">Auto-crop 3:4</span>
            </div>
            <div class="photo-box">
              <div class="photo-preview" id="profPhotoPreview">
                ${cfg.PROFILE_PHOTO_URL ? `<img src="${esc(cfg.PROFILE_PHOTO_URL)}" alt="Foto Profil">` : esc(initials(fullName))}
              </div>
              <div class="strong-sm">${esc(fullName)}</div>
              <div class="caption-muted">${esc(role)}</div>
              <label class="btn-secondary btn-sm mt-md" style="cursor:pointer;">
                ${ico('camera', 'ico-xs')} Unggah Foto Baru
                <input type="file" accept="image/jpeg,image/png" hidden onchange="handlePhotoUpload(event)">
              </label>
            </div>
            <div class="card-head-row mt-md">
              <div><div class="strong-sm">Tampilkan foto di CV</div><div class="caption-muted">Sertakan foto saat ekspor DOCX/PDF</div></div>
              <label class="toggle-switch"><input type="checkbox" ${cfg.SHOW_PHOTO_CV !== 'false' ? 'checked' : ''} onchange="toggleConfigFlag('SHOW_PHOTO_CV', this.checked)"><span class="toggle-slider"></span></label>
            </div>
          </div>

          <div class="surface-card" style="background:var(--soft-pink);border:none;">
            <div class="inline-ico-lg">
              <div class="kpi-icon kpi-lavender">${ico('sparkles', 'ico-sm')}</div>
              <div><div class="strong-sm">Kelengkapan Profil</div><div class="caption-muted" style="color:var(--text-secondary);">Biodata Anda sudah <strong>${pct}%</strong> lengkap.</div></div>
            </div>
          </div>
        </div>

        <div class="surface-card">
          <div class="card-head-row mb-md">
            <div><h2 class="section-title">Kolom Biodata</h2><p class="caption-muted">Klik Salin untuk menyalin cepat ke formulir lamaran kerja</p></div>
            <div class="btn-group">
              <span class="status-chip chip-active">Siap Dilamar</span>
              <button type="button" class="btn-secondary btn-xs" onclick="openEditProfileModal()">${ico('edit', 'ico-xs')} Edit</button>
            </div>
          </div>
          ${rows.map(r => `
            <div class="biodata-row">
              <div class="min-w-0">
                <div class="biodata-label">${esc(r.field)} ${r.category === 'summary' ? '(ID)' : ''}</div>
                <div class="biodata-val">${esc(r.valueId || '-')}</div>
              </div>
              <button type="button" class="btn-secondary btn-xs" onclick="copyProfileField('${esc(r.id)}', 'ID')">${ico('copy', 'ico-xs')} Salin</button>
            </div>
            ${r.category === 'summary' && r.valueEn ? `
            <div class="biodata-row">
              <div class="min-w-0">
                <div class="biodata-label">${esc(r.field)} (EN)</div>
                <div class="biodata-val">${esc(r.valueEn)}</div>
              </div>
              <button type="button" class="btn-secondary btn-xs" onclick="copyProfileField('${esc(r.id)}', 'EN')">${ico('copy', 'ico-xs')} Salin</button>
            </div>` : ''}`).join('')}
        </div>
      </div>`;
  } else if (tab === 'pengalaman' || tab === 'proyek') {
    const typeKey = tab === 'proyek' ? 'proyek' : 'kerja';
    const items = (AppState.data.experiences || []).filter(e => e.type === typeKey);
    const groups = groupExperiencesByCompany(items);
    wrap.innerHTML = `
      <div class="surface-card">
        <div class="card-head-row mb-md">
          <h2 class="section-title">${tab === 'proyek' ? 'Portofolio & Proyek' : 'Pengalaman Kerja'}</h2>
          <button type="button" class="btn-primary btn-sm" onclick="openExpModal('${typeKey}')">${ico('plus', 'ico-xs')} Tambah</button>
        </div>
        <div class="stack-list">
          ${groups.map(g => {
            const gSpan = formatExpRange(g.earliestStart, g.isCurrent ? '' : g.latestEnd, 'ID');
            return `
              <div class="exp-group-card">
                <div class="exp-group-head">
                  <div class="inline-ico-lg min-w-0">
                    <div class="init-badge" style="width:40px;height:40px;font-size:13px;">${esc(initials(g.company))}</div>
                    <div class="min-w-0">
                      <div class="strong-sm" style="font-size:15px;">${esc(g.company)}</div>
                      <div class="caption-muted">${esc(gSpan)} ${g.roles.length > 1 ? `• ${g.roles.length} Posisi` : ''}</div>
                    </div>
                  </div>
                  <button type="button" class="btn-secondary btn-xs" data-company="${esc(g.company)}" onclick="openExpModal('${typeKey}', '', this.getAttribute('data-company'))" title="Tambah posisi lain di ${esc(g.company)}">${ico('plus', 'ico-xs')} Posisi</button>
                </div>
                <div class="exp-group-roles">
                  ${g.roles.map(e => {
                    let bullets = [];
                    try { bullets = JSON.parse(e.bulletsJson || '[]'); } catch (err) {}
                    return `
                      <div class="exp-role-item">
                        <div class="card-head-row">
                          <div>
                            <div class="strong-sm">${esc(e.role)}</div>
                            <div class="caption-muted">${esc(formatExpRange(e.startDate, e.endDate, 'ID'))}</div>
                          </div>
                          <div class="btn-group">
                            <button type="button" class="btn-secondary btn-xs" onclick="openExpModal('${typeKey}', '${esc(e.id)}')">Edit</button>
                            <button type="button" class="btn-secondary btn-xs text-danger" onclick="deleteGeneric('experiences', 'Experiences', '${esc(e.id)}', renderProfile)">Hapus</button>
                          </div>
                        </div>
                        ${bullets.length ? `<ul class="step-list mt-sm">${bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
                        ${e.tags ? `<div class="chips-wrap mt-sm">${e.tags.split(',').map(t => `<span class="tag-chip">${esc(t.trim())}</span>`).join('')}</div>` : ''}
                      </div>`;
                  }).join('')}
                </div>
              </div>`;
          }).join('') || `<div class="empty-state"><p>Belum ada data ${tab}.</p></div>`}
        </div>
      </div>`;
  } else if (tab === 'pendidikan') {
    const items = AppState.data.education || [];
    const eduItems = items.filter(e => e.type !== 'sertifikasi');
    const certItems = items.filter(e => e.type === 'sertifikasi');
    const renderEduRow = e => {
      const isCert = e.type === 'sertifikasi';
      const period = formatEduPeriod(e);
      return `
        <div class="folder-row" style="align-items:flex-start;">
          <div class="min-w-0">
            <div class="chips-wrap" style="gap:6px;">
              <span class="status-chip ${isCert ? 'chip-active' : 'chip-lavender'}">${isCert ? 'Sertifikasi' : 'Pendidikan'}</span>
              ${(!isCert && e.gpa) ? `<span class="tag-chip">IPK/GPA: <strong>${esc(e.gpa)}</strong></span>` : ''}
            </div>
            <div class="strong-sm mt-xs">${esc(e.title)}</div>
            <div class="caption-muted">${esc(e.institution)}${period ? ' • ' + esc(period) : ''}</div>
            ${(!isCert && e.thesisTitle) ? `<div class="caption-muted mt-xs" style="font-style:italic;color:var(--text-secondary);">Tesis/Skripsi: ${esc(e.thesisTitle)}</div>` : ''}
          </div>
          <div class="btn-group" style="flex-wrap:nowrap;">
            <button type="button" class="btn-secondary btn-xs" onclick="openEduModal('${esc(e.id)}')">Edit</button>
            <button type="button" class="btn-secondary btn-xs text-danger" onclick="deleteGeneric('education', 'Education', '${esc(e.id)}', renderProfile)">Hapus</button>
          </div>
        </div>`;
    };
    wrap.innerHTML = `
      <div class="surface-card">
        <div class="card-head-row mb-md">
          <h2 class="section-title">Pendidikan &amp; Sertifikasi</h2>
          <button type="button" class="btn-primary btn-sm" onclick="openEduModal()">${ico('plus', 'ico-xs')} Tambah</button>
        </div>
        ${eduItems.length ? `<div class="pref-label mb-xs">Riwayat Pendidikan</div><div class="stack-list">${eduItems.map(renderEduRow).join('')}</div>` : ''}
        ${certItems.length ? `<div class="pref-label ${eduItems.length ? 'mt-lg' : ''} mb-xs">Sertifikasi &amp; Pelatihan</div><div class="stack-list">${certItems.map(renderEduRow).join('')}</div>` : ''}
        ${!items.length ? `<div class="empty-state"><p>Belum ada data pendidikan atau sertifikasi.</p></div>` : ''}
      </div>`;
  } else if (tab === 'skill') {
    const skills = AppState.data.skills || [];
    wrap.innerHTML = `
      <div class="surface-card">
        <div class="card-head-row mb-md">
          <h2 class="section-title">Skill &amp; Bahasa</h2>
          <button type="button" class="btn-primary btn-sm" onclick="openSkillModal()">${ico('plus', 'ico-xs')} Tambah</button>
        </div>
        <div class="chips-wrap">
          ${skills.map(s => `
            <span class="preset-chip" style="background:${s.type === 'bahasa' ? 'var(--soft-pink)' : 'var(--soft-blue)'};">
              ${esc(s.name)} <span class="caption-muted">(${esc(s.level)})</span>
              <button type="button" class="del-x" onclick="deleteGeneric('skills', 'Skills', '${esc(s.id)}', renderProfile)" aria-label="Hapus ${esc(s.name)}">${ico('x', 'ico-xs')}</button>
            </span>`).join('')}
        </div>
      </div>`;
  } else if (tab === 'referensi') {
    const contacts = AppState.data.contacts || [];
    wrap.innerHTML = `
      <div class="surface-card">
        <div class="card-head-row mb-md">
          <div><h2 class="section-title">Kontak Referensi &amp; Darurat</h2><p class="caption-muted">Default CV: "Tersedia atas permintaan"</p></div>
          <div class="btn-group">
            <label class="custom-check"><input type="checkbox" ${cfg.SHOW_REFERENCES_CV === 'true' ? 'checked' : ''} onchange="toggleConfigFlag('SHOW_REFERENCES_CV', this.checked)"><span>Tampilkan di CV</span></label>
            <button type="button" class="btn-primary btn-sm" onclick="openContactModal()">${ico('plus', 'ico-xs')} Tambah</button>
          </div>
        </div>
        <div class="stack-list">
          ${contacts.map(c => `
            <div class="folder-row">
              <div>
                <span class="status-chip ${c.type === 'referensi' ? 'chip-lavender' : 'chip-waiting'}">${esc(c.type)}</span>
                <div class="strong-sm mt-xs">${esc(c.name)} — ${esc(c.relation)}</div>
                <div class="caption-muted">${esc(c.phone)} • ${esc(c.email)}</div>
              </div>
              <button type="button" class="btn-secondary btn-xs text-danger" onclick="deleteGeneric('contacts', 'Contacts', '${esc(c.id)}', renderProfile)">Hapus</button>
            </div>`).join('')}
        </div>
      </div>`;
  }
}

function toggleConfigFlag(key, checked) {
  AppState.data.config[key] = checked ? 'true' : 'false';
  persistLocalCache();
  showToast('Preferensi diperbarui.', 'success');
  callGas('saveConfigBatch', [AppState.sessionToken, { [key]: checked ? 'true' : 'false' }], null, null, { silent: true });
}

function cropImageTo3x4DataUrl_(srcDataUrl, cb) {
  const img = new Image();
  img.onload = () => {
    const targetRatio = 3 / 4;
    let sw = img.naturalWidth || img.width;
    let sh = img.naturalHeight || img.height;
    let sx = 0, sy = 0;
    if (sw / sh > targetRatio) {
      // Foto lebih lebar -> potong kiri/kanan simetris
      const newW = sh * targetRatio;
      sx = (sw - newW) / 2;
      sw = newW;
    } else {
      // Foto lebih tinggi -> potong bawah, utamakan wajah di atas
      const newH = sw / targetRatio;
      sy = Math.max(0, (sh - newH) * 0.15);
      sh = newH;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 600, 800);
    cb(canvas.toDataURL('image/jpeg', 0.9));
  };
  img.onerror = () => cb(srcDataUrl);
  img.src = srcDataUrl;
}

function handlePhotoUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type)) {
    showToast('Format foto wajib JPG atau PNG.', 'error');
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    showToast('Ukuran foto maksimal 4 MB.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = ev => {
    cropImageTo3x4DataUrl_(ev.target.result, croppedUrl => {
      AppState.data.config.PROFILE_PHOTO_URL = croppedUrl;
      renderProfile();
      renderRightProfile();
      renderAtsPreview();
      if (!IS_GAS) {
        persistLocalCache();
        showToast('Foto profil 3×4 diperbarui (pratinjau lokal).', 'success');
        return;
      }
      const jpgName = String(file.name || 'foto_profil').replace(/\.[^.]+$/, '') + '_3x4.jpg';
      callGas('uploadProfilePhoto', [AppState.sessionToken, croppedUrl, jpgName, 'image/jpeg'], res => {
        if (res.data && res.data.url) {
          AppState.data.config.PROFILE_PHOTO_URL = res.data.url;
          persistLocalCache();
          showToast('Foto profil 3×4 berhasil diunggah ke Google Drive!', 'success');
        }
      });
    });
  };
  reader.readAsDataURL(file);
}

function deleteGeneric(stateKey, sheetName, id, cb) {
  if (!confirm('Hapus item ini?')) return;
  AppState.data[stateKey] = AppState.data[stateKey].filter(x => x.id !== id);
  persistLocalCache();
  if (cb) cb();
  showToast('Data dihapus.', 'success');
  callGas('deleteRecord', [AppState.sessionToken, sheetName, id]);
}

function openEditProfileModal() {
  const rows = AppState.data.profile || [];
  document.getElementById('genericModalTitle').textContent = 'Edit Biodata Profil';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitEditProfile(event)">
      ${rows.map((r, i) => `
        <div class="field">
          <label for="pf_${i}">${esc(r.field)} (ID)</label>
          ${r.category === 'summary'
            ? `<textarea id="pf_${i}" rows="3">${esc(r.valueId)}</textarea>
               <label for="pfen_${i}" class="mt-xs">${esc(r.field)} (EN)</label>
               <textarea id="pfen_${i}" rows="3">${esc(r.valueEn)}</textarea>`
            : `<input id="pf_${i}" type="text" value="${esc(r.valueId)}">`}
        </div>`).join('')}
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan Biodata</button></div>
    </form>`;
  openModal('genericModal');
}

function submitEditProfile(e) {
  e.preventDefault();
  AppState.data.profile.forEach((r, i) => {
    r.valueId = document.getElementById('pf_' + i).value.trim();
    const enEl = document.getElementById('pfen_' + i);
    if (enEl) r.valueEn = enEl.value.trim();
    else r.valueEn = r.valueId;
  });
  persistLocalCache();
  closeModal('genericModal');
  renderProfile();
  renderRightProfile();
  showToast('Biodata disimpan!', 'success');
  callGas('saveProfileBatch', [AppState.sessionToken, AppState.data.profile]);
}

function toggleExpBulletsExpand(btn) {
  const ta = document.getElementById('exBullets');
  const dlg = document.querySelector('#genericModal .modal-dialog');
  if (!ta) return;
  const expanded = ta.dataset.expanded === '1';
  if (expanded) {
    ta.dataset.expanded = '0';
    ta.style.minHeight = '220px';
    ta.rows = 10;
    if (dlg) { dlg.classList.remove('modal-xl'); dlg.classList.add('modal-wide'); }
    if (btn) btn.textContent = 'Perluas Area Ketik';
  } else {
    ta.dataset.expanded = '1';
    ta.style.minHeight = '48vh';
    ta.rows = 18;
    if (dlg) { dlg.classList.remove('modal-wide'); dlg.classList.add('modal-xl'); }
    if (btn) btn.textContent = 'Ringkas Area Ketik';
  }
  ta.focus();
}

function updateExpBulletsCount() {
  const ta = document.getElementById('exBullets');
  const el = document.getElementById('exBulletsCount');
  if (!ta || !el) return;
  const cnt = String(ta.value || '').split('\n').map(x => x.trim()).filter(Boolean).length;
  el.textContent = `${cnt} poin`;
}

function openExpModal(typeKey, id, prefillCompany) {
  const item = id ? AppState.data.experiences.find(e => e.id === id) : {};
  let bullets = '';
  let bulletCount = 0;
  try {
    const arr = JSON.parse(item.bulletsJson || '[]');
    bullets = arr.join('\n');
    bulletCount = arr.filter(x => String(x || '').trim()).length;
  } catch (e) {}
  const companyVal = id ? (item.company || '') : (prefillCompany || '');
  const startVal = toYearMonth(item.startDate);
  const endVal = toYearMonth(item.endDate);
  const dlg = document.querySelector('#genericModal .modal-dialog');
  if (dlg) { dlg.classList.remove('modal-xl'); dlg.classList.add('modal-wide'); }
  document.getElementById('genericModalTitle').textContent = (id ? 'Edit ' : 'Tambah ') + (typeKey === 'proyek' ? 'Proyek' : 'Pengalaman Kerja');
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitExpModal(event, '${typeKey}', '${esc(id || '')}')">
      <div class="grid-2">
        <div class="field"><label for="exComp">Perusahaan / Proyek *</label><input id="exComp" type="text" required value="${esc(companyVal)}"></div>
        <div class="field"><label for="exRole">Peran / Jabatan *</label><input id="exRole" type="text" required value="${esc(item.role || '')}"></div>
      </div>
      <div class="grid-2">
        <div class="field"><label for="exStart">Bulan Mulai *</label><input id="exStart" type="month" required value="${esc(startVal)}"></div>
        <div class="field"><label for="exEnd">Bulan Selesai (kosongkan jika aktif)</label><input id="exEnd" type="month" value="${esc(endVal)}"></div>
      </div>
      <div class="field">
        <div class="card-head-row" style="margin-bottom:4px;">
          <label for="exBullets" style="margin:0;">Poin Pencapaian (1 baris = 1 poin)</label>
          <div class="btn-group">
            <span id="exBulletsCount" class="status-chip chip-lavender" style="padding:1px 8px;font-size:11px;">${bulletCount} poin</span>
            <button type="button" class="btn-link" style="font-size:11.5px;" onclick="toggleExpBulletsExpand(this)">Perluas Area Ketik</button>
          </div>
        </div>
        <textarea id="exBullets" rows="10" style="min-height:220px;resize:vertical;line-height:1.6;padding:12px 14px;" oninput="updateExpBulletsCount()" placeholder="Tulis 1 poin pencapaian per baris...">${esc(bullets)}</textarea>
      </div>
      <div class="field"><label for="exTags">Tags (pisahkan dengan koma)</label><input id="exTags" type="text" value="${esc(item.tags || '')}" placeholder="Contoh: ISO 9001, Risk Management, Audit Internal"></div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  openModal('genericModal');
}

function submitExpModal(e, typeKey, id) {
  e.preventDefault();
  const s = document.getElementById('exStart').value;
  const end = document.getElementById('exEnd').value;
  if (s && end && end < s) { showToast('Tanggal selesai tidak boleh sebelum tanggal mulai.', 'error'); return; }
  const bullets = document.getElementById('exBullets').value.split('\n').map(x => x.trim()).filter(Boolean);
  const obj = {
    id: id || uid('exp'),
    type: typeKey,
    company: document.getElementById('exComp').value.trim(),
    role: document.getElementById('exRole').value.trim(),
    startDate: s,
    endDate: end,
    bulletsJson: JSON.stringify(bullets),
    tags: document.getElementById('exTags').value.trim()
  };
  if (id) Object.assign(AppState.data.experiences.find(x => x.id === id), obj);
  else AppState.data.experiences.unshift(obj);
  persistLocalCache();
  closeModal('genericModal');
  renderProfile();
  renderRightProfile();
  showToast('Data berhasil disimpan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Experiences', obj]);
}

function formatEduPeriod(e, lang) {
  const monthsId = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const monthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const list = lang === 'EN' ? monthsEn : monthsId;
  const startY = (e.startYear && String(e.startYear) !== '0') ? String(e.startYear) : '';
  if (e.type === 'sertifikasi') {
    const mIdx = Number(e.month || 0) - 1;
    const mLabel = (mIdx >= 0 && mIdx < 12) ? `${list[mIdx]} ` : '';
    return `${mLabel}${startY}`.trim();
  }
  const endY = (e.endYear && String(e.endYear) !== '0') ? String(e.endYear) : (lang === 'EN' ? 'Present' : 'Sekarang');
  return startY ? `${startY}–${endY}` : endY;
}

function toggleEduTypeFields() {
  const typeEl = document.getElementById('edType');
  if (!typeEl) return;
  const isCert = typeEl.value === 'sertifikasi';
  document.getElementById('edInstLabel').textContent = isCert ? 'Penyelenggara / Lembaga *' : 'Institusi / Universitas *';
  document.getElementById('edTitleLabel').textContent = isCert ? 'Nama Sertifikat / Pelatihan *' : 'Gelar / Jurusan *';
  document.getElementById('edStartLabel').textContent = isCert ? 'Tahun Terbit *' : 'Tahun Mulai *';
  document.getElementById('edEndWrap').classList.toggle('hidden', isCert);
  document.getElementById('edMonthWrap').classList.toggle('hidden', !isCert);
  document.getElementById('edExtraEduWrap').classList.toggle('hidden', isCert);
}

function openEduModal(id) {
  const item = id ? (AppState.data.education || []).find(x => x.id === id) : {};
  const isCert = item.type === 'sertifikasi';
  const months = [
    ['', '-- Opsional --'], ['1', 'Januari'], ['2', 'Februari'], ['3', 'Maret'],
    ['4', 'April'], ['5', 'Mei'], ['6', 'Juni'], ['7', 'Juli'], ['8', 'Agustus'],
    ['9', 'September'], ['10', 'Oktober'], ['11', 'November'], ['12', 'Desember']
  ];
  const endClean = (item.endYear && String(item.endYear) !== '0') ? item.endYear : '';
  document.getElementById('genericModalTitle').textContent = (id ? 'Edit ' : 'Tambah ') + 'Pendidikan / Sertifikasi';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitEduModal(event, '${esc(id || '')}')">
      <div class="field">
        <label for="edType">Jenis</label>
        <select id="edType" onchange="toggleEduTypeFields()">
          <option value="pendidikan" ${!isCert ? 'selected' : ''}>Pendidikan</option>
          <option value="sertifikasi" ${isCert ? 'selected' : ''}>Sertifikasi</option>
        </select>
      </div>
      <div class="field"><label id="edInstLabel" for="edInst">Institusi / Universitas *</label><input id="edInst" type="text" required value="${esc(item.institution || '')}"></div>
      <div class="field"><label id="edTitleLabel" for="edTitle">Gelar / Jurusan *</label><input id="edTitle" type="text" required value="${esc(item.title || '')}"></div>
      <div class="grid-2">
        <div class="field"><label id="edStartLabel" for="edStart">Tahun Mulai *</label><input id="edStart" type="number" min="1950" max="2100" required value="${esc(item.startYear && String(item.startYear) !== '0' ? item.startYear : '')}" placeholder="2024"></div>
        <div class="field" id="edEndWrap"><label for="edEnd">Tahun Lulus (opsional)</label><input id="edEnd" type="number" min="1950" max="2100" value="${esc(endClean)}" placeholder="Kosongkan jika aktif"></div>
        <div class="field hidden" id="edMonthWrap"><label for="edMonth">Bulan (opsional)</label>
          <select id="edMonth">${months.map(([v, l]) => `<option value="${v}" ${String(item.month || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </div>
      </div>
      <div id="edExtraEduWrap" class="stack-form">
        <div class="field"><label for="edGpa">IPK / GPA (opsional)</label><input id="edGpa" type="text" placeholder="Contoh: 3.85 / 4.00" value="${esc(item.gpa || '')}"></div>
        <div class="field"><label for="edThesis">Judul Tesis / Skripsi (opsional)</label><textarea id="edThesis" rows="2" placeholder="Tulis judul tesis atau skripsi Anda...">${esc(item.thesisTitle || '')}</textarea></div>
      </div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  toggleEduTypeFields();
  openModal('genericModal');
}

function submitEduModal(e, id) {
  e.preventDefault();
  const type = document.getElementById('edType').value;
  const isCert = type === 'sertifikasi';
  const startRaw = document.getElementById('edStart').value.trim();
  const endRaw = isCert ? '' : document.getElementById('edEnd').value.trim();
  const s = startRaw ? Number(startRaw) : 0;
  const en = (!isCert && endRaw) ? Number(endRaw) : 0;
  if (!isCert && s && en && en < s) {
    showToast('Tahun lulus tidak boleh sebelum tahun mulai.', 'error');
    return;
  }
  const obj = {
    id: id || uid('edu'),
    type: type,
    institution: document.getElementById('edInst').value.trim(),
    title: document.getElementById('edTitle').value.trim(),
    startYear: startRaw,
    endYear: isCert ? '' : endRaw,
    month: isCert ? document.getElementById('edMonth').value : '',
    gpa: isCert ? '' : document.getElementById('edGpa').value.trim(),
    thesisTitle: isCert ? '' : document.getElementById('edThesis').value.trim(),
    address: '',
    expiryDate: ''
  };
  if (id) {
    const existing = AppState.data.education.find(x => x.id === id);
    if (existing) Object.assign(existing, obj);
  } else {
    AppState.data.education.push(obj);
  }
  persistLocalCache();
  closeModal('genericModal');
  renderProfile();
  renderAtsPreview();
  showToast(id ? 'Data diperbarui!' : 'Data ditambahkan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Education', obj]);
}

function openSkillModal() {
  document.getElementById('genericModalTitle').textContent = 'Tambah Skill / Bahasa';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitSkillModal(event)">
      <div class="field"><label for="skName">Nama Skill / Bahasa *</label><input id="skName" type="text" required></div>
      <div class="grid-2">
        <div class="field"><label for="skType">Jenis</label><select id="skType"><option value="skill">Skill</option><option value="bahasa">Bahasa</option></select></div>
        <div class="field"><label for="skLevel">Level</label><input id="skLevel" type="text" value="Mahir"></div>
      </div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  openModal('genericModal');
}

function submitSkillModal(e) {
  e.preventDefault();
  const obj = { id: uid('sk'), name: document.getElementById('skName').value.trim(), type: document.getElementById('skType').value, level: document.getElementById('skLevel').value.trim() };
  AppState.data.skills.push(obj);
  persistLocalCache(); closeModal('genericModal'); renderProfile(); showToast('Skill ditambahkan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Skills', obj]);
}

function openContactModal() {
  document.getElementById('genericModalTitle').textContent = 'Tambah Kontak Referensi / Darurat';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitContactModal(event)">
      <div class="field"><label for="ctType">Jenis</label><select id="ctType"><option value="referensi">Referensi</option><option value="darurat">Darurat</option></select></div>
      <div class="field"><label for="ctName">Nama *</label><input id="ctName" type="text" required></div>
      <div class="field"><label for="ctRel">Relasi / Jabatan</label><input id="ctRel" type="text"></div>
      <div class="grid-2">
        <div class="field"><label for="ctPhone">Telepon</label><input id="ctPhone" type="text"></div>
        <div class="field"><label for="ctEmail">Email</label><input id="ctEmail" type="email"></div>
      </div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  openModal('genericModal');
}

function submitContactModal(e) {
  e.preventDefault();
  const obj = { id: uid('ct'), type: document.getElementById('ctType').value, name: document.getElementById('ctName').value.trim(), relation: document.getElementById('ctRel').value.trim(), phone: document.getElementById('ctPhone').value.trim(), email: document.getElementById('ctEmail').value.trim() };
  AppState.data.contacts.push(obj);
  persistLocalCache(); closeModal('genericModal'); renderProfile(); showToast('Kontak ditambahkan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Contacts', obj]);
}

function exportBiodataJsonOrCsv(fmt) {
  const rows = (AppState.data.profile || []).map(r => [r.field, r.valueId, r.valueEn, r.category]);
  downloadCsv('Biodata_MyCareer.csv', ['Kolom', 'Nilai_ID', 'Nilai_EN', 'Kategori'], rows);
}

function openImportModal() {
  document.getElementById('genericModalTitle').textContent = 'Impor Biodata (JSON / CSV)';
  document.getElementById('genericModalBody').innerHTML = `
    <p class="body-text">Pilih berkas JSON hasil ekspor MyCareer untuk dipratinjau sebelum menimpa data.</p>
    <div class="field mt-md"><label for="impFile">Berkas JSON</label><input id="impFile" type="file" accept=".json,.csv" onchange="previewImportFile(event)"></div>
    <div id="impPreviewBox" class="mt-md"></div>`;
  openModal('genericModal');
}

function previewImportFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const content = String(ev.target.result || '');
      if (file.name.endsWith('.json')) {
        const parsed = JSON.parse(content);
        window._pendingImportJson = content;
        document.getElementById('impPreviewBox').innerHTML = `
          <div class="api-status-box"><span>Pratinjau JSON valid (${Object.keys(parsed).length} kunci).</span></div>
          <button type="button" class="btn-primary mt-sm" onclick="applyImportedProfile()">Terapkan Impor</button>`;
      } else {
        const lines = content.split('\n').filter(Boolean);
        document.getElementById('impPreviewBox').innerHTML = `<div class="api-status-box"><span>CSV terdeteksi: ${lines.length - 1} baris data.</span></div>`;
      }
    } catch (err) {
      document.getElementById('impPreviewBox').innerHTML = `<div class="inline-error">Format berkas tidak valid: ${esc(err.message)}</div>`;
    }
  };
  reader.readAsText(file);
}

function applyImportedProfile() {
  try {
    const parsed = JSON.parse(window._pendingImportJson || '{}');
    if (Array.isArray(parsed.profile)) {
      AppState.data.profile = parsed.profile;
      callGas('saveProfileBatch', [AppState.sessionToken, parsed.profile]);
    }
    window._pendingImportJson = '';
    persistLocalCache();
    closeModal('genericModal');
    renderProfile();
    showToast('Impor biodata selesai!', 'success');
  } catch (e) {
    showToast('Gagal mengimpor data.', 'error');
  }
}

// ============================================================================
// 10. AI TAILORING (SESUAI STITCH ai_tailoring_mycareer)
// ============================================================================

function renderTailoringOptions() {
  const sel = document.getElementById('tailorJobSelect');
  sel.innerHTML = (AppState.data.jobs || []).map(j => `<option value="${esc(j.id)}">${esc(j.position)} — ${esc(j.company && j.company !== '-' ? j.company : (j.sourcePortal || 'Tracker'))} (${esc(j.status)})${j.jdText ? '' : ' • Tanpa JD'}</option>`).join('') || `<option value="">Belum ada lowongan di Tracker</option>`;
  const expSel = document.getElementById('tailorExpPick');
  if (expSel) {
    expSel.innerHTML = `<option value="">-- Ketik posisi manual --</option>` +
      (AppState.data.experiences || []).map(e => `<option value="${esc(e.id)}">${esc(e.role)} — ${esc(e.company)}</option>`).join('');
  }
  const firstDoc = (AppState.data.documents || [])[0];
  document.getElementById('tailorActiveCvName').textContent = firstDoc ? firstDoc.fileName : 'CV Master Profil';
  if (!AppState.lastTailorResult) renderTailorDemoState();
}

function setTailorLang(lang) {
  const clean = lang === 'EN' ? 'EN' : 'ID';
  AppState.tailorLang = clean;
  document.querySelectorAll('[data-tl-lang]').forEach(b => b.classList.toggle('active', b.dataset.tlLang === clean));
  const sel = document.getElementById('tailorLangSelect');
  if (sel) sel.value = clean;
}

function setTailorSource(src) {
  AppState.tailorSource = src;
  document.querySelectorAll('[data-tl-src]').forEach(b => b.classList.toggle('active', b.dataset.tlSrc === src));
  document.getElementById('tailorTrackerRow').classList.toggle('hidden', src !== 'tracker');
  document.getElementById('tailorPasteRow').classList.toggle('hidden', src !== 'paste');
  const roleRow = document.getElementById('tailorRoleRow');
  if (roleRow) roleRow.classList.toggle('hidden', src !== 'role');
  const trRow = document.getElementById('tailorTranslateRow');
  if (trRow) trRow.classList.toggle('hidden', src !== 'translate');
  const langBar = document.getElementById('tailorLangBar');
  if (langBar) langBar.classList.toggle('hidden', src === 'translate');
  const resWrap = document.getElementById('tailorResultWrap');
  if (resWrap) resWrap.classList.toggle('hidden', src === 'translate');
  if (src === 'translate') renderTranslateOptions();
}

function onTailorExpPick() {
  const id = (document.getElementById('tailorExpPick') || {}).value;
  if (!id) return;
  const exp = (AppState.data.experiences || []).find(e => e.id === id);
  if (exp) {
    document.getElementById('tailorRoleInput').value = exp.role || '';
    const secEl = document.getElementById('tailorSectorInput');
    if (secEl && !secEl.value) secEl.value = exp.company || '';
  }
}

function onTailorJobSelect() {
  const jid = document.getElementById('tailorJobSelect').value;
  const j = (AppState.data.jobs || []).find(x => x.id === jid);
  if (j && j.jdText) document.getElementById('tailorJdInput').value = j.jdText;
}

function runAiTailoring() {
  const jid = AppState.tailorSource === 'tracker' ? document.getElementById('tailorJobSelect').value : '';
  const job = jid ? AppState.data.jobs.find(j => j.id === jid) : null;
  const jdText = AppState.tailorSource === 'tracker' ? ((job && job.jdText) || '') : document.getElementById('tailorJdInput').value.trim();
  if (AppState.tailorSource === 'paste' && !jdText) { showToast('Isi teks JD terlebih dahulu, atau gunakan tab "Rekomendasi per Posisi".', 'warn'); return; }
  if (AppState.tailorSource === 'tracker' && !job) { showToast('Pilih lowongan terlebih dahulu atau gunakan tab "Rekomendasi per Posisi".', 'warn'); return; }

  const wrap = document.getElementById('tailorResultWrap');
  wrap.innerHTML = `<div class="surface-card"><div class="skeleton" style="height:120px"></div><div class="skeleton mt-md" style="height:90px"></div></div>`;

  if (!IS_GAS) {
    setTimeout(() => {
      renderTailorDemoState(true);
      showToast('Simulasi AI Tailoring selesai (Mode Pratinjau)!', 'success');
    }, 450);
    return;
  }

  const outputLang = AppState.tailorLang || (document.getElementById('tailorLangSelect') || {}).value || 'ID';
  callGas('analyzeJobTailoring', [AppState.sessionToken, jid, jdText, outputLang], res => {
    AppState.lastTailorResult = res.data;
    renderTailorResult(res.data, job);
    showToast(res.data && res.data.isInferred ? 'Analisis selesai menggunakan standar kompetensi posisi!' : 'Analisis AI selesai!', 'success');
  }, () => {
    wrap.innerHTML = `<div class="empty-state"><h3>Analisis AI gagal</h3><p>Pastikan minimal satu Penyedia AI aktif di Pengaturan lalu coba ulang.</p></div>`;
  }, { label: `Menganalisis posisi (${outputLang})...` });
}

function runRoleRecommendation() {
  const roleTitle = document.getElementById('tailorRoleInput').value.trim();
  if (!roleTitle) { showToast('Isi nama posisi / jabatan terlebih dahulu.', 'warn'); return; }
  const sector = document.getElementById('tailorSectorInput').value.trim();
  const style = document.getElementById('tailorStyleSelect').value;
  const lang = AppState.tailorLang || (document.getElementById('tailorLangSelect') || {}).value || 'ID';
  const targetExpId = (document.getElementById('tailorExpPick') || {}).value || '';

  const wrap = document.getElementById('tailorResultWrap');
  wrap.innerHTML = `<div class="surface-card"><div class="skeleton" style="height:96px"></div><div class="skeleton mt-md" style="height:72px"></div><div class="skeleton mt-md" style="height:72px"></div></div>`;

  if (!IS_GAS) {
    setTimeout(() => {
      const demo = lang === 'EN' ? {
        roleTitle: roleTitle,
        coreKeywords: ['Quality Management', 'Internal Audit', 'ISO 9001', 'Risk Register', 'Continuous Improvement'],
        summaryDraft: `Experienced ${roleTitle}${sector ? ' in ' + sector : ''} professional focused on compliance, operational efficiency, and continuous quality improvement.`,
        recommendations: [
          { category: 'Core', bullet: `Coordinated planning, execution, and evaluation of core ${roleTitle} programs aligned with organizational targets.`, reason: 'Shows ownership of core role.', keywords: ['Program Management', 'KPI'] },
          { category: 'Compliance/Audit', bullet: `Maintained SOPs and led internal/external audit readiness achieving [X] major findings.`, reason: 'Aligned with industry compliance.', keywords: ['SOP', 'Internal Audit'] },
          { category: 'Metrics/KPI', bullet: `Monitored key performance indicators and drove process efficiency improvements of [X%].`, reason: 'Impact-focused phrasing.', keywords: ['KPI', 'Efficiency'] }
        ]
      } : {
        roleTitle: roleTitle,
        coreKeywords: ['Manajemen Mutu', 'Audit Internal', 'ISO 9001', 'Risk Register', 'Continuous Improvement'],
        summaryDraft: `Profesional berpengalaman di posisi ${roleTitle}${sector ? ' pada sektor ' + sector : ''} yang fokus pada kepatuhan standar, efisiensi proses, dan peningkatan mutu berkelanjutan.`,
        recommendations: [
          { category: 'Utama', bullet: `Mengkoordinasikan perencanaan, implementasi, dan evaluasi program kerja inti sebagai ${roleTitle} sesuai target organisasi.`, reason: 'Menunjukkan kepemilikan tanggung jawab utama.', keywords: ['Program Kerja', 'Evaluasi'] },
          { category: 'Kepatuhan/Audit', bullet: `Menyusun dan memperbarui SOP serta mengawal kesiapan audit internal/eksternal hingga [X] temuan mayor.`, reason: 'Relevan dengan standar kepatuhan industri.', keywords: ['SOP', 'Audit Internal'] },
          { category: 'Metrik/KPI', bullet: `Memantau indikator kinerja utama secara berkala dan mendorong peningkatan efisiensi/kepatuhan hingga [X%].`, reason: 'Bullet berbasis dampak lebih kuat di mata HR.', keywords: ['KPI', 'Efisiensi'] }
        ]
      };
      renderRoleRecommendations(demo, targetExpId);
      showToast(`Rekomendasi jobdesk (${lang}) siap (Mode Pratinjau)!`, 'success');
    }, 350);
    return;
  }

  callGas('recommendJobResponsibilities', [AppState.sessionToken, { roleTitle, sector, style, lang }], res => {
    renderRoleRecommendations(res.data || {}, targetExpId);
    showToast(res.message, 'success');
  }, () => {
    wrap.innerHTML = `<div class="empty-state"><h3>Gagal membuat rekomendasi</h3><p>Pastikan minimal satu Penyedia AI aktif di Pengaturan lalu coba ulang.</p></div>`;
  }, { label: 'Menyusun rekomendasi jobdesk...' });
}

function renderRoleRecommendations(data, targetExpId) {
  const recs = data.recommendations || [];
  const kws = data.coreKeywords || [];
  const exps = AppState.data.experiences || [];
  const catClass = c => /audit|patuh|compliance/i.test(c) ? 'chip-waiting' : (/lead|pimpin/i.test(c) ? 'chip-active' : (/metrik|kpi/i.test(c) ? 'chip-lavender' : 'chip-draft'));
  window._lastRoleRecSummary = data.summaryDraft || '';

  document.getElementById('tailorResultWrap').innerHTML = `
    <div class="surface-card" style="padding:18px 20px;">
      <div class="card-head-row">
        <div>
          <span class="status-chip chip-lavender">${esc(AppState.tailorLang || 'ID')} • Rekomendasi Jobdesk</span>
          <h2 class="section-title mt-xs">${esc(data.roleTitle || 'Posisi Target')}</h2>
        </div>
        <button type="button" class="btn-secondary btn-sm" onclick="openTailoredDocModalFromRole()">${ico('file', 'ico-xs')} Buat CV</button>
      </div>
      ${kws.length ? `<div class="chips-wrap mt-sm">${kws.map(k => `<span class="tag-chip">${esc(k)}</span>`).join('')}</div>` : ''}
      ${data.summaryDraft ? `
        <div class="mt-md">
          <div class="card-head-row mb-xs"><span class="caption-muted" style="font-weight:700;">Draf Ringkasan</span><button type="button" class="btn-link" style="font-size:11.5px;" onclick="copyTextValue('recSummaryDraft')">${ico('copy', 'ico-xs')} Salin</button></div>
          <textarea id="recSummaryDraft" rows="2">${esc(data.summaryDraft)}</textarea>
        </div>` : ''}
    </div>

    <div class="tl-batch-bar mt-md">
      <div class="btn-group" style="flex-wrap:wrap;">
        <label class="custom-check" style="font-size:12.5px;font-weight:700;">
          <input id="recSelectAll" type="checkbox" checked onchange="toggleAllRecBullets(this.checked)">
          <span>Pilih Semua</span>
        </label>
        ${exps.length ? `<select id="recTargetExpSelect" aria-label="Target pengalaman" style="max-width:260px;min-height:34px;font-size:12px;">
          ${exps.map(e => `<option value="${esc(e.id)}" ${e.id === targetExpId ? 'selected' : ''}>${esc(e.role)} — ${esc(e.company)}</option>`).join('')}
        </select>` : ''}
      </div>
      ${exps.length ? `<button type="button" class="btn-primary btn-sm" id="btnAddRecSelected" onclick="addSelectedRecBulletsToExp()">${ico('plus', 'ico-xs')} Tambah Terpilih (<span id="recSelCount">${recs.length}</span>)</button>` : ''}
    </div>

    <div class="stack-list mt-sm">
      ${recs.map((r, i) => `
        <div class="tl-rec-card checked" id="recCard_${i}">
          <input type="checkbox" class="tl-bullet-check" data-rec-check="${i}" checked aria-label="Pilih poin ${i + 1}" onchange="onRecCheckChange(${i}, this.checked)">
          <div class="min-w-0">
            <div class="card-head-row">
              <span class="status-chip ${catClass(r.category)}">${esc(r.category || 'Utama')}</span>
              <div class="btn-group">
                <span class="caption-muted">${esc(r.reason || '')}</span>
                <button type="button" class="icon-btn" style="width:28px;height:28px;" title="Salin poin" onclick="copyTextValue('recBullet_${i}')">${ico('copy', 'ico-xs')}</button>
              </div>
            </div>
            <textarea id="recBullet_${i}" rows="2" class="mt-xs">${esc(r.bullet || '')}</textarea>
            ${(r.keywords || []).length ? `<div class="chips-wrap mt-xs">${r.keywords.map(k => `<span class="tag-chip">${esc(k)}</span>`).join('')}</div>` : ''}
          </div>
        </div>`).join('')}
    </div>
  `;
}

function onRecCheckChange(idx, checked) {
  const card = document.getElementById('recCard_' + idx);
  if (card) card.classList.toggle('checked', checked);
  updateRecSelectedCount_();
}

function toggleAllRecBullets(checked) {
  document.querySelectorAll('input[data-rec-check]').forEach(cb => {
    cb.checked = checked;
    const card = document.getElementById('recCard_' + cb.dataset.recCheck);
    if (card) card.classList.toggle('checked', checked);
  });
  updateRecSelectedCount_();
}

function updateRecSelectedCount_() {
  const cbs = Array.from(document.querySelectorAll('input[data-rec-check]'));
  const cnt = cbs.filter(cb => cb.checked).length;
  const cntEl = document.getElementById('recSelCount');
  const btn = document.getElementById('btnAddRecSelected');
  const allCb = document.getElementById('recSelectAll');
  if (cntEl) cntEl.textContent = String(cnt);
  if (btn) btn.disabled = cnt === 0;
  if (allCb) allCb.checked = cbs.length > 0 && cnt === cbs.length;
}

function addSelectedRecBulletsToExp() {
  const selEl = document.getElementById('recTargetExpSelect');
  if (!selEl) { showToast('Tambahkan pengalaman kerja dulu di menu Profil.', 'warn'); return; }
  const exp = (AppState.data.experiences || []).find(e => e.id === selEl.value);
  if (!exp) return;
  const checkedIdxs = Array.from(document.querySelectorAll('input[data-rec-check]:checked')).map(cb => Number(cb.dataset.recCheck));
  if (!checkedIdxs.length) { showToast('Centang minimal 1 poin jobdesk.', 'warn'); return; }

  let bullets = [];
  try { bullets = JSON.parse(exp.bulletsJson || '[]'); } catch (e) {}
  let added = 0;
  checkedIdxs.forEach(i => {
    const txtEl = document.getElementById('recBullet_' + i);
    const val = txtEl ? txtEl.value.trim() : '';
    if (val && !bullets.includes(val)) {
      bullets.push(val);
      added++;
    }
  });
  if (!added) { showToast('Semua poin terpilih sudah ada di pengalaman tersebut.', 'warn'); return; }
  exp.bulletsJson = JSON.stringify(bullets);
  persistLocalCache();
  renderProfile();
  renderAtsPreview();
  showToast(`${added} poin ditambahkan ke ${exp.role} (${exp.company})!`, 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Experiences', exp]);
}

function addRecommendedBulletToExp(idx) {
  const txtEl = document.getElementById('recBullet_' + idx);
  const selEl = document.getElementById('recTargetExpSelect');
  if (!txtEl || !selEl) return;
  const bullet = txtEl.value.trim();
  const expId = selEl.value;
  const exp = (AppState.data.experiences || []).find(e => e.id === expId);
  if (!exp || !bullet) return;
  let bullets = [];
  try { bullets = JSON.parse(exp.bulletsJson || '[]'); } catch (e) {}
  if (bullets.includes(bullet)) {
    showToast('Poin ini sudah ada di pengalaman tersebut.', 'warn');
    return;
  }
  bullets.push(bullet);
  exp.bulletsJson = JSON.stringify(bullets);
  persistLocalCache();
  renderProfile();
  renderAtsPreview();
  showToast(`Ditambahkan ke ${exp.role} (${exp.company})!`, 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Experiences', exp]);
}

function openTailoredDocModalFromRole() {
  const sumEl = document.getElementById('recSummaryDraft');
  const summary = (sumEl && sumEl.value.trim()) || window._lastRoleRecSummary || '';
  const targetExpEl = document.getElementById('recTargetExpSelect');
  const targetExpId = targetExpEl ? targetExpEl.value : '';
  openCreateDocModal('', 'CV', summary, {
    fromTailor: true,
    preselectedExpIds: targetExpId ? [targetExpId] : null
  });
}

function renderTailorDemoState(announce) {
  const sample = {
    matchScore: 84,
    mustHaveMatched: ['Design System', 'Figma', 'User Research', 'Cross-functional', 'Prototyping'],
    gapKeywords: ['Payment Gateway', 'A/B Testing', 'WCAG Accessibility'],
    transferableSkills: [
      { from: 'E-commerce Checkout', to: 'Payment Gateway', reason: 'Relevan' },
      { from: 'Usability Testing Kuantitatif', to: 'A/B Testing', reason: 'Mendukung' }
    ],
    bulletSuggestions: [
      { company: 'GoKarya (2021–Sekarang)', original: 'Merancang ulang alur pemesanan dan pembayaran untuk aplikasi mobile, bekerja sama dengan tim produk dan engineer.', suggested: 'Memimpin perancangan ulang alur pembayaran & checkout pada aplikasi mobile bersama tim cross-functional (PM & Engineer), mengintegrasikan komponen Design System sehingga konversi naik 28%.' },
      { company: 'TokoPintar (2019–2021)', original: 'Melakukan wawancara pengguna dan membuat prototipe interaktif di Figma untuk menguji fitur baru sebelum dirilis.', suggested: 'Menjalankan User Research kualitatif dan membangun Prototyping interaktif di Figma untuk memvalidasi hipotesis fitur sebelum tahap pengembangan.' }
    ]
  };
  AppState.lastTailorResult = sample;
  const firstJob = (AppState.data.jobs || [])[0];
  renderTailorResult(sample, firstJob);
}

function renderTailorResult(res, job) {
  const score = Math.max(0, Math.min(100, Number(res.matchScore) || 0));
  const circ = 2 * Math.PI * 36;
  const offset = circ - (score / 100) * circ;
  const matched = res.mustHaveMatched || [];
  const gaps = res.gapKeywords || [];
  const trans = res.transferableSkills || [];
  const bullets = res.bulletSuggestions || [];

  document.getElementById('tailorResultWrap').innerHTML = `
    <div class="tailor-score-grid">
      <div class="score-card-blue">
        <div class="card-head-row">
          <div>
            <div class="caption-muted" style="color:var(--primary);font-weight:700;">SKOR KECOCOKAN</div>
            <div class="section-title mt-xs">${esc(job ? job.position : 'Analisis JD')}</div>
            <div class="caption-muted">${esc(job ? job.company : 'Job Description')}</div>
          </div>
          <span class="status-chip chip-active">${score >= 80 ? 'Sangat Cocok' : (score >= 60 ? 'Cukup Cocok' : 'Perlu Disesuaikan')}</span>
        </div>
        <div class="score-flex">
          <svg width="88" height="88" viewBox="0 0 88 88" aria-label="Skor kecocokan ${score} persen">
            <circle cx="44" cy="44" r="36" fill="none" stroke="rgba(91,75,229,0.16)" stroke-width="9"/>
            <circle cx="44" cy="44" r="36" fill="none" stroke="#5B4BE5" stroke-width="9" stroke-linecap="round"
              stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 44 44)"/>
            <text x="44" y="49" text-anchor="middle" font-size="18" font-weight="800" fill="currentColor">${score}%</text>
          </svg>
          <div class="caption-muted" style="color:var(--text-secondary);">Perkiraan berdasarkan fakta profil Anda. Tidak ada saran yang diterapkan tanpa persetujuan.</div>
        </div>
      </div>

      <div class="surface-card">
        <div class="grid-2">
          <div>
            <div class="strong-sm inline-ico">${ico('check-circle', 'ico-xs text-teal')} Kata Kunci Must-Have Cocok</div>
            <div class="chips-wrap mt-sm">${matched.map(k => `<span class="status-chip chip-active">${esc(k)}</span>`).join('') || '-'}</div>
          </div>
          <div>
            <div class="strong-sm inline-ico">${ico('alert', 'ico-xs text-danger')} Gap Kata Kunci (Belum Ada)</div>
            <div class="chips-wrap mt-sm">${gaps.map(k => `<span class="status-chip chip-waiting">${esc(k)}</span>`).join('') || '-'}</div>
          </div>
        </div>
        <div class="mt-md">
          <div class="strong-sm inline-ico">${ico('sparkles', 'ico-xs text-primary')} Transferable Skills dari Profil Anda</div>
          <div class="chips-wrap mt-sm">${trans.map(t => `<span class="status-chip chip-lavender">${esc(t.from)} → ${esc(t.to)}</span>`).join('') || '-'}</div>
        </div>
      </div>
    </div>

    <div class="tl-batch-bar mt-md">
      <div class="btn-group" style="flex-wrap:wrap;">
        <label class="custom-check" style="font-size:12.5px;font-weight:700;">
          <input id="sbsSelectAll" type="checkbox" checked onchange="toggleAllSbsBullets(this.checked)">
          <span>Pilih Semua</span>
        </label>
        <span class="caption-muted">Review &amp; centang saran yang ingin dipakai</span>
      </div>
      <div class="btn-group" style="flex-wrap:wrap;">
        <button type="button" class="btn-secondary btn-xs" onclick="generateCoverLetterFromTailor('${esc(job ? job.id : '')}')">${ico('mail', 'ico-xs')} Cover Letter</button>
        <button type="button" class="btn-primary btn-sm" id="btnApplySbsSelected" onclick="acceptSelectedTailorBullets('${esc(job ? job.id : '')}')">${ico('check', 'ico-xs')} Terapkan Terpilih (<span id="sbsSelCount">${bullets.length}</span>) &amp; Buat CV</button>
      </div>
    </div>

    ${bullets.map((b, i) => `
      <div class="tl-sbs-card checked" id="sbs_${i}">
        <input type="checkbox" class="tl-bullet-check" data-sbs-check="${i}" checked aria-label="Pilih saran ${i + 1}" onchange="onSbsCheckChange(${i}, this.checked)">
        <div class="tl-sbs-orig">
          <div class="card-head-row mb-xs"><span class="status-chip chip-draft">Asli</span><span class="caption-muted">${esc(b.company || '')}</span></div>
          <p class="body-text" style="font-size:13px;margin:0;">${esc(b.original)}</p>
        </div>
        <div class="tl-sbs-ai">
          <div class="card-head-row mb-xs">
            <span class="status-chip chip-lavender">${ico('sparkles', 'ico-xs')} Saran AI</span>
            <div class="btn-group">
              <span id="sbsStatus_${i}" class="status-chip chip-active hidden">Diterima</span>
              <button type="button" class="btn-secondary btn-xs" onclick="acceptTailorBullet(${i})">${ico('check', 'ico-xs')} Pakai</button>
              <button type="button" class="icon-btn" style="width:28px;height:28px;" title="Salin saran" onclick="copyTextValue('sbsTxt_${i}')">${ico('copy', 'ico-xs')}</button>
            </div>
          </div>
          <textarea id="sbsTxt_${i}" rows="3">${esc(b.suggested)}</textarea>
        </div>
      </div>`).join('')}
  `;
}

function onSbsCheckChange(idx, checked) {
  const card = document.getElementById('sbs_' + idx);
  if (card) card.classList.toggle('checked', checked);
  updateSbsSelectedCount_();
}

function toggleAllSbsBullets(checked) {
  document.querySelectorAll('input[data-sbs-check]').forEach(cb => {
    cb.checked = checked;
    const card = document.getElementById('sbs_' + cb.dataset.sbsCheck);
    if (card) card.classList.toggle('checked', checked);
  });
  updateSbsSelectedCount_();
}

function updateSbsSelectedCount_() {
  const cbs = Array.from(document.querySelectorAll('input[data-sbs-check]'));
  const cnt = cbs.filter(cb => cb.checked).length;
  const cntEl = document.getElementById('sbsSelCount');
  const btn = document.getElementById('btnApplySbsSelected');
  const allCb = document.getElementById('sbsSelectAll');
  if (cntEl) cntEl.textContent = String(cnt);
  if (btn) btn.disabled = cnt === 0;
  if (allCb) allCb.checked = cbs.length > 0 && cnt === cbs.length;
}

function acceptSelectedTailorBullets(jobId) {
  const res = AppState.lastTailorResult || {};
  const list = res.bulletSuggestions || [];
  const checkedIdxs = Array.from(document.querySelectorAll('input[data-sbs-check]:checked')).map(cb => Number(cb.dataset.sbsCheck));
  if (!checkedIdxs.length) { showToast('Centang minimal 1 saran terlebih dahulu.', 'warn'); return; }
  const modifiedExps = new Map();
  const tailoredBullets = [];
  AppState.acceptedTailorBullets = AppState.acceptedTailorBullets || {};
  checkedIdxs.forEach(i => {
    const b = list[i];
    if (!b) return;
    const el = document.getElementById('sbsTxt_' + i);
    const txt = el ? el.value.trim() : String(b.suggested || '').trim();
    if (!txt) return;
    tailoredBullets.push({ company: b.company || '', original: b.original || '', suggested: txt });
    AppState.acceptedTailorBullets[i] = { company: b.company || '', original: b.original || '', suggested: txt };
    const badge = document.getElementById('sbsStatus_' + i);
    if (badge) badge.classList.remove('hidden');
    const updatedExp = applyTailorBulletToExp_(b.original, txt, b.company);
    if (updatedExp) modifiedExps.set(updatedExp.id, updatedExp);
  });
  if (modifiedExps.size) {
    persistLocalCache();
    renderProfile();
    renderAtsPreview();
    modifiedExps.forEach(exp => callGas('saveRecord', [AppState.sessionToken, 'Experiences', exp]));
  }
  showToast(`${tailoredBullets.length} saran diterapkan! Pilih pengalaman & sertifikasi untuk membuat CV.`, 'success');
  openCreateDocModal(jobId || '', 'CV', '', { fromTailor: true, tailoredBullets });
}

function getActiveTailorBullets_() {
  const res = AppState.lastTailorResult || {};
  const list = res.bulletSuggestions || [];
  const out = [];
  list.forEach((b, idx) => {
    const el = document.getElementById('sbsTxt_' + idx);
    const suggested = el ? el.value.trim() : String(b.suggested || '').trim();
    if (suggested) out.push({ company: b.company || '', original: b.original || '', suggested });
  });
  return out;
}

function applyTailorBulletToExp_(orig, suggested, companyHint) {
  const norm = s => String(s || '').trim().toLowerCase();
  const origN = norm(orig);
  const compN = norm(String(companyHint || '').split('(')[0]);
  const exps = AppState.data.experiences || [];
  for (const exp of exps) {
    let bullets = [];
    try { bullets = JSON.parse(exp.bulletsJson || '[]'); } catch (e) {}
    const hitIdx = bullets.findIndex(x => norm(x) === origN);
    if (hitIdx > -1) {
      bullets[hitIdx] = suggested;
      exp.bulletsJson = JSON.stringify(bullets);
      return exp;
    }
  }
  if (compN) {
    const expByComp = exps.find(e => norm(e.company).includes(compN) || compN.includes(norm(e.company)));
    if (expByComp) {
      let bullets = [];
      try { bullets = JSON.parse(expByComp.bulletsJson || '[]'); } catch (e) {}
      if (!bullets.includes(suggested)) bullets.push(suggested);
      expByComp.bulletsJson = JSON.stringify(bullets);
      return expByComp;
    }
  }
  return null;
}

function acceptTailorBullet(idx) {
  const el = document.getElementById('sbsTxt_' + idx);
  if (!el) return;
  const txt = el.value.trim();
  if (!txt) return;
  const item = ((AppState.lastTailorResult || {}).bulletSuggestions || [])[idx] || {};
  AppState.acceptedTailorBullets = AppState.acceptedTailorBullets || {};
  AppState.acceptedTailorBullets[idx] = { company: item.company || '', original: item.original || '', suggested: txt };
  const badge = document.getElementById('sbsStatus_' + idx);
  if (badge) badge.classList.remove('hidden');

  const updatedExp = applyTailorBulletToExp_(item.original, txt, item.company);
  if (updatedExp) {
    persistLocalCache();
    renderProfile();
    renderAtsPreview();
    callGas('saveRecord', [AppState.sessionToken, 'Experiences', updatedExp]);
    showToast(`Saran #${idx + 1} diterapkan langsung ke ${updatedExp.role} (${updatedExp.company}) & siap dibuat CV!`, 'success');
  } else {
    showToast(`Saran #${idx + 1} disetujui & akan dimasukkan saat membuat CV Tailored.`, 'success');
  }
}

function openTailoredDocModalFromResult(jobId) {
  const bullets = getActiveTailorBullets_();
  openCreateDocModal(jobId || '', 'CV', '', { fromTailor: true, tailoredBullets: bullets });
}

function acceptAllTailorBullets(jobId) {
  const res = AppState.lastTailorResult || {};
  const list = res.bulletSuggestions || [];
  const modifiedExps = new Map();
  const tailoredBullets = [];
  AppState.acceptedTailorBullets = AppState.acceptedTailorBullets || {};
  list.forEach((b, i) => {
    const el = document.getElementById('sbsTxt_' + i);
    const txt = el ? el.value.trim() : String(b.suggested || '').trim();
    if (!txt) return;
    tailoredBullets.push({ company: b.company || '', original: b.original || '', suggested: txt });
    AppState.acceptedTailorBullets[i] = { company: b.company || '', original: b.original || '', suggested: txt };
    const badge = document.getElementById('sbsStatus_' + i);
    if (badge) badge.classList.remove('hidden');
    const updatedExp = applyTailorBulletToExp_(b.original, txt, b.company);
    if (updatedExp) modifiedExps.set(updatedExp.id, updatedExp);
  });
  if (modifiedExps.size) {
    persistLocalCache();
    renderProfile();
    renderAtsPreview();
    modifiedExps.forEach(exp => callGas('saveRecord', [AppState.sessionToken, 'Experiences', exp]));
  }
  showToast('Semua saran diterapkan! Pilih pengalaman & sertifikasi untuk membuat versi CV baru.', 'success');
  openCreateDocModal(jobId || '', 'CV', '', { fromTailor: true, tailoredBullets });
}

function generateCoverLetterFromTailor(jobId) {
  if (!IS_GAS) {
    showToast('Draf Cover Letter dibuat (Mode Pratinjau)!', 'success');
    navigateTo('dokumen');
    return;
  }
  if (!jobId) { showToast('Pilih lowongan dari Tracker terlebih dahulu.', 'warn'); return; }
  callGas('generateCoverLetter', [AppState.sessionToken, jobId, 'ID', 'profesional'], res => {
    openCreateDocModal(jobId, 'Cover Letter', res.data.text, { sourcePortal: res.data.sourcePortal || '', fromTailor: true });
  }, null, { label: 'Menulis Cover Letter...' });
}

// ============================================================================
// 11. TRANSLATE ID <-> EN
// ============================================================================

function renderTranslateOptions() {
  const sel = document.getElementById('trJobLink');
  sel.innerHTML = `<option value="">-- Tidak ditautkan --</option>` +
    (AppState.data.jobs || []).map(j => `<option value="${esc(j.id)}">${esc(j.position)} @ ${esc(j.company)}</option>`).join('');
  renderTranslationHistory();
}

function swapTranslateLang() {
  const tmp = AppState.trSrcLang;
  AppState.trSrcLang = AppState.trDstLang;
  AppState.trDstLang = tmp;
  document.getElementById('trSrcBadge').textContent = AppState.trSrcLang;
  document.getElementById('trDstBadge').textContent = AppState.trDstLang;
  const s = document.getElementById('trSourceText').value;
  document.getElementById('trSourceText').value = document.getElementById('trResultText').value;
  document.getElementById('trResultText').value = s;
}

function runTranslate() {
  const text = document.getElementById('trSourceText').value.trim();
  if (!text) { showToast('Masukkan teks yang ingin diterjemahkan.', 'warn'); return; }
  const tone = document.getElementById('trTone').value;
  const cat = document.getElementById('trCategory').value;
  if (!IS_GAS) {
    document.getElementById('trResultText').value = `[Pratinjau ${AppState.trSrcLang}→${AppState.trDstLang} | Nada: ${tone}]\n\n${text}\n\n(Aktifkan Penyedia AI di Pengaturan setelah deploy GAS untuk terjemahan AI langsung.)`;
    showToast('Terjemahan simulasi siap!', 'success');
    return;
  }
  callGas('translateText', [AppState.sessionToken, text, AppState.trSrcLang, AppState.trDstLang, tone, cat], res => {
    document.getElementById('trResultText').value = res.data.translated;
    showToast(`Terjemahan selesai (${res.data.latencyMs} ms)!`, 'success');
  }, null, { label: 'Menerjemahkan...' });
}

function saveTranslationHistory() {
  const src = document.getElementById('trSourceText').value.trim();
  const res = document.getElementById('trResultText').value.trim();
  if (!src || !res) { showToast('Teks asli & hasil terjemahan harus terisi.', 'warn'); return; }
  AppState.translateHistory.unshift({
    id: uid('tr'),
    category: document.getElementById('trCategory').value,
    dir: `${AppState.trSrcLang}→${AppState.trDstLang}`,
    tone: document.getElementById('trTone').value,
    src, res,
    date: new Date().toISOString()
  });
  persistLocalCache();
  renderTranslationHistory();
  showToast('Riwayat terjemahan tersimpan.', 'success');
}

function renderTranslationHistory() {
  const wrap = document.getElementById('translationHistoryList');
  if (!AppState.translateHistory.length) {
    wrap.innerHTML = `<div class="caption-muted">Belum ada riwayat terjemahan tersimpan.</div>`;
    return;
  }
  wrap.innerHTML = AppState.translateHistory.slice(0, 8).map(h => `
    <div class="folder-row mt-xs">
      <div class="min-w-0">
        <div class="strong-sm">${esc(h.category)} <span class="status-chip chip-lavender">${esc(h.dir)}</span></div>
        <div class="caption-muted">${esc(h.res.slice(0, 120))}</div>
      </div>
      <button type="button" class="btn-secondary btn-xs" onclick="copyTranslationItem('${esc(h.id)}')">Salin</button>
    </div>`).join('');
}

// ============================================================================
// 12. DOKUMEN CV & COVER LETTER (SESUAI STITCH dokumen_cv_surat_lamaran_mycareer)
// ============================================================================

function setDocTab(tab) {
  AppState.docTab = tab;
  document.querySelectorAll('[data-doc-tab]').forEach(b => b.classList.toggle('active', b.dataset.docTab === tab));
  renderDocuments();
}

function renderDocuments() {
  const q = (document.getElementById('docSearchInput').value || '').trim().toLowerCase();
  const docs = (AppState.data.documents || []).filter(d => {
    if (AppState.docTab !== 'ALL' && d.type !== AppState.docTab) return false;
    if (q && !(d.fileName || '').toLowerCase().includes(q)) return false;
    return true;
  });
  if (!AppState.activeDocId && docs.length) AppState.activeDocId = docs[0].id;

  const tbody = document.getElementById('documentsTableBody');
  tbody.innerHTML = docs.map(d => {
    const sent = String(d.isSent) === 'true';
    return `<tr onclick="selectDoc('${esc(d.id)}')" style="cursor:pointer;${AppState.activeDocId === d.id ? 'background:var(--primary-tint);' : ''}">
      <td><strong>${esc(d.fileName)}</strong></td>
      <td>${esc(d.type)}</td>
      <td><span class="status-chip chip-lavender">${esc(d.language)}</span></td>
      <td>v${esc(d.version)}</td>
      <td><span class="status-chip ${sent ? 'chip-active' : 'chip-draft'}">${sent ? 'Terkirim' : 'Draf'}</span></td>
      <td class="text-right" onclick="event.stopPropagation()">
        <div class="btn-group justify-end" style="flex-wrap:nowrap;">
          <button type="button" class="btn-secondary btn-xs" onclick="toggleDocSent('${esc(d.id)}', ${!sent})" title="${sent ? 'Terkirim — klik untuk ubah ke Draf' : 'Tandai Terkirim'}" aria-label="${sent ? 'Ubah status ke Draf' : 'Tandai Terkirim'}">${sent ? ico('lock', 'ico-xs') : ico('check', 'ico-xs')}</button>
          <button type="button" class="btn-secondary btn-xs" onclick="downloadDoc('${esc(d.id)}', 'docx')">DOCX</button>
          <button type="button" class="btn-primary btn-xs" onclick="downloadDoc('${esc(d.id)}', 'pdf')">PDF</button>
          <button type="button" class="btn-secondary btn-xs text-danger" ${sent ? 'disabled title="Ubah ke Draf terlebih dahulu untuk menghapus"' : `title="Hapus draf dokumen" onclick="deleteDocumentItem('${esc(d.id)}')"`} aria-label="Hapus ${esc(d.fileName)}">${ico('trash', 'ico-xs')}</button>
        </div>
      </td>
    </tr>`;
  }).join('') || `<tr><td colspan="6" style="text-align:center;padding:28px;">Belum ada dokumen. Klik "+ Buat Dokumen Baru".</td></tr>`;

  renderAtsPreview();
}

function deleteDocumentItem(id) {
  const d = (AppState.data.documents || []).find(x => x.id === id);
  if (!d) return;
  if (String(d.isSent) === 'true') {
    showToast('Dokumen yang sudah terkirim tidak boleh dihapus. Ubah ke Draf terlebih dahulu.', 'warn');
    return;
  }
  if (!confirm(`Hapus dokumen "${d.fileName}"?`)) return;
  AppState.data.documents = (AppState.data.documents || []).filter(x => x.id !== id);
  if (AppState.activeDocId === id) {
    AppState.activeDocId = AppState.data.documents.length ? AppState.data.documents[0].id : null;
  }
  persistLocalCache();
  renderDocuments();
  showToast('Draf dokumen dihapus.', 'success');
  callGas('deleteDocument', [AppState.sessionToken, id]);
}

function selectDoc(id) {
  AppState.activeDocId = id;
  renderDocuments();
}

function refreshDocuments() {
  const btn = document.getElementById('btnRefreshDocs');
  const iconEl = btn ? btn.querySelector('.ico') : null;
  if (!IS_GAS) {
    renderDocuments();
    showToast('Daftar dokumen & pratinjau disegarkan (Mode Pratinjau).', 'success');
    return;
  }
  if (btn) btn.disabled = true;
  if (iconEl) iconEl.classList.add('ico-spin');
  callGas('refreshDocumentsData', [AppState.sessionToken], res => {
    if (btn) btn.disabled = false;
    if (iconEl) iconEl.classList.remove('ico-spin');
    const d = res.data || {};
    if (Array.isArray(d.documents)) AppState.data.documents = d.documents;
    if (Array.isArray(d.jobs)) AppState.data.jobs = d.jobs;
    if (Array.isArray(d.profile)) AppState.data.profile = d.profile;
    if (Array.isArray(d.experiences)) AppState.data.experiences = d.experiences;
    if (Array.isArray(d.education)) AppState.data.education = d.education;
    if (Array.isArray(d.skills)) AppState.data.skills = d.skills;
    if (AppState.activeDocId && !(AppState.data.documents || []).some(x => x.id === AppState.activeDocId)) {
      AppState.activeDocId = (AppState.data.documents[0] || {}).id || null;
    }
    persistLocalCache();
    renderDocuments();
    if (typeof renderTailorOptions === 'function' && AppState.activeTab === 'tailoring') renderTailorOptions();
    showToast(res.message || 'Data dokumen diperbarui.', 'success');
  }, () => {
    if (btn) btn.disabled = false;
    if (iconEl) iconEl.classList.remove('ico-spin');
  });
}

function formatMonthYearFull(val, lang) {
  const ym = toYearMonth(val);
  if (!ym) return '';
  const parts = ym.split('-');
  const year = parts[0];
  const idx = Number(parts[1]) - 1;
  const monthsId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const monthsEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const list = lang === 'EN' ? monthsEn : monthsId;
  return (idx >= 0 && idx < 12) ? `${list[idx]} ${year}` : ym;
}

function renderAtsPreview() {
  const d = (AppState.data.documents || []).find(x => x.id === AppState.activeDocId);
  const nameEl = document.getElementById('atsPreviewFileName');
  const paper = document.getElementById('atsPreviewPaper');
  if (!d) {
    nameEl.textContent = 'Pilih dokumen untuk pratinjau';
    paper.innerHTML = `<div class="caption-muted">Belum ada dokumen dipilih.</div>`;
    return;
  }
  nameEl.textContent = d.fileName;
  let content = {};
  try { content = JSON.parse(d.contentJson || '{}'); } catch (e) {}
  const lang = d.language === 'EN' ? 'EN' : 'ID';
  const cfg = AppState.data.config || {};
  const getP = fList => {
    const arr = Array.isArray(fList) ? fList : [fList];
    for (const f of arr) {
      const r = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === f.toLowerCase());
      if (r) {
        const v = lang === 'EN' ? (r.valueEn || r.valueId) : r.valueId;
        if (v) return String(v).trim();
      }
    }
    return '';
  };

  const fullName = (getP(['Nama Lengkap', 'Full Name']) || 'NAMA LENGKAP').toUpperCase();
  const phone = getP(['Telepon', 'HP', 'Phone']).replace(/\s+/g, '');
  const email = getP(['Email']);
  const linkedin = getP(['LinkedIn']).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  const domisili = getP(['Domisili', 'Alamat', 'Location']);
  const line1 = [phone ? `HP:${phone}` : '', email ? `Email: ${email}` : ''].filter(Boolean).join(' | ') + (linkedin ? ' |' : '');
  const line2 = [linkedin, domisili ? `${domisili}.` : ''].filter(Boolean).join(' | ');
  const showPhoto = cfg.SHOW_PHOTO_CV !== 'false' && Boolean(cfg.PROFILE_PHOTO_URL);

  const summary = content.summary || getP(['Ringkasan Profesional', 'Summary']);
  const expFilter = Array.isArray(content.selectedExpIds) ? content.selectedExpIds.map(String) : null;
  const eduFilter = Array.isArray(content.selectedEduIds) ? content.selectedEduIds.map(String) : null;
  const certFilter = Array.isArray(content.selectedCertIds) ? content.selectedCertIds.map(String) : null;
  const projFilter = Array.isArray(content.selectedProjIds) ? content.selectedProjIds.map(String) : null;
  const tailoredList = Array.isArray(content.tailoredBullets) ? content.tailoredBullets : [];

  const eduOnly = (AppState.data.education || []).filter(e => e.type !== 'sertifikasi' && (!eduFilter || eduFilter.includes(String(e.id))));
  const certOnly = (AppState.data.education || []).filter(e => e.type === 'sertifikasi' && (!certFilter || certFilter.includes(String(e.id))));
  const workRaw = (AppState.data.experiences || []).filter(e => e.type === 'kerja' && (!expFilter || expFilter.includes(String(e.id))));
  const workGroups = groupExperiencesByCompany(workRaw);
  const projItems = (AppState.data.experiences || []).filter(e => e.type === 'proyek' && (!projFilter || projFilter.includes(String(e.id))));
  const skillNames = content.skills || (AppState.data.skills || []).filter(s => s.type !== 'minat' && s.type !== 'bahasa').map(s => s.name).join(', ');
  const minatNames = getP(['Minat', 'Interests']) || (AppState.data.skills || []).filter(s => s.type === 'minat').map(s => s.name).join(', ');

  const trEdu = (content.translatedEduTitles && typeof content.translatedEduTitles === 'object') ? content.translatedEduTitles : {};
  const trCert = (content.translatedCertTitles && typeof content.translatedCertTitles === 'object') ? content.translatedCertTitles : {};
  const trRoles = (content.translatedExpRoles && typeof content.translatedExpRoles === 'object') ? content.translatedExpRoles : {};

  if (d.type !== 'Cover Letter' && (expFilter || eduFilter || certFilter || projFilter)) {
    const infoParts = [];
    if (expFilter) infoParts.push(`${workRaw.length} pengalaman`);
    if (certFilter) infoParts.push(`${certOnly.length} sertifikasi`);
    if (eduFilter) infoParts.push(`${eduOnly.length} pendidikan`);
    if (infoParts.length) nameEl.textContent = `${d.fileName} • Kustom (${infoParts.join(', ')})`;
  }

  const resolveBullets = e => {
    if (content.customBullets && typeof content.customBullets === 'object' && Array.isArray(content.customBullets[String(e.id)])) {
      return content.customBullets[String(e.id)].filter(Boolean);
    }
    let bs = []; try { bs = JSON.parse(e.bulletsJson || '[]'); } catch (err) {}
    if (tailoredList.length) {
      bs = bs.map(b => {
        const hit = tailoredList.find(t => t && t.original && String(t.original).trim().toLowerCase() === String(b).trim().toLowerCase() && t.suggested);
        return hit ? String(hit.suggested) : b;
      });
    }
    return bs;
  };

  if (d.type === 'Cover Letter') {
    const linkedJob = (AppState.data.jobs || []).find(j => String(j.id) === String(d.jobId || ''));
    const senderTitle = content.clSenderName || getP(['Nama Lengkap', 'Full Name']) || 'Nama Lengkap';
    const cityPart = domisili ? String(domisili).split(',')[0].replace(/^(Kota|Kab\.?|Kabupaten)\s+/i, '').trim() : '';
    const dateNow = formatFullLetterDate(lang);
    const cityDate = content.clCityDate || (cityPart ? `${cityPart}, ${dateNow}` : dateNow);
    const compName = (linkedJob && linkedJob.company && linkedJob.company !== '-') ? linkedJob.company : '';
    const recipientTo = lang === 'EN' ? 'To:' : 'Kepada Yth.';
    const recipientOrg = content.clRecipient || (lang === 'EN' ? `Hiring Team${compName ? ' ' + compName : ''}` : `Tim Recruitment${compName ? ' ' + compName : ''}`);
    const recipientPlace = content.clPlace || (lang === 'EN' ? 'In Place' : 'Di tempat');
    const salutation = content.clSalutation || (lang === 'EN' ? 'Dear Hiring Team,' : 'Dengan hormat,');
    const closing = content.clClosing || (lang === 'EN' ? 'Sincerely,' : 'Hormat saya,');

    const rawBody = String(content.summary || '').replace(/\r/g, '').trim();
    const paras = rawBody
      ? rawBody.split(/\n\s*\n+/).map(p => p.replace(/\n+/g, ' ').trim()).filter(p => p && !(/^(kepada yth\.?|tim recruitment|di tempat|dengan hormat,?$|hormat saya,?$|sincerely,?$|dear hiring)/i.test(p) && p.length < 75))
      : [
          lang === 'EN'
            ? `Based on the job opening information I found on ${content.clSourcePortal || (linkedJob && linkedJob.sourcePortal) || 'LinkedIn'}, I am writing to apply for the ${(linkedJob && linkedJob.position) || 'advertised'} position${compName ? ' at ' + compName : ''}.`
            : `Berdasarkan informasi lowongan pekerjaan yang saya peroleh di ${content.clSourcePortal || (linkedJob && linkedJob.sourcePortal) || 'LinkedIn'}, saya bermaksud mengajukan lamaran untuk posisi ${(linkedJob && linkedJob.position) || 'yang sedang dibuka'}${compName ? ' di ' + compName : ''}.`,
          lang === 'EN'
            ? 'Please refer to my attached CV for details on my experience, achievements, and certifications relevant to this role.'
            : 'Melalui pengalaman profesional dan sertifikasi yang saya miliki, saya siap berkontribusi dalam menjaga kualitas, kepatuhan, dan kinerja tim secara berkelanjutan.',
          lang === 'EN'
            ? `I look forward to the opportunity to discuss how my background aligns with ${compName || 'your organization'}. Thank you for your time and consideration.`
            : `Bersama surat ini saya lampirkan CV dan dokumen pendukung lainnya, dan saya berharap dapat mengikuti proses seleksi selanjutnya. Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.`
        ];

    paper.classList.add('cl-paper');
    paper.innerHTML = `
      <div class="cl-date">${esc(cityDate)}</div>
      <div class="cl-recipient">
        <div>${esc(recipientTo)}</div>
        <div>${esc(recipientOrg)}</div>
        <div>${esc(recipientPlace)}</div>
      </div>
      <div class="cl-salutation">${esc(salutation)}</div>
      ${paras.map(p => `<p class="cl-body-p">${esc(p)}</p>`).join('')}
      <div class="cl-closing">${esc(closing)}</div>
      <div class="cl-signature">${esc(senderTitle)}</div>`;
    return;
  }
  paper.classList.remove('cl-paper');

  paper.innerHTML = `
    <div class="cv-head-grid">
      ${showPhoto ? `<img src="${esc(cfg.PROFILE_PHOTO_URL)}" alt="Foto" class="cv-photo-rect">` : ''}
      <div class="cv-head-center">
        <h4 class="cv-name">${esc(fullName)}</h4>
        <div class="cv-contact">${esc(line1)}${line2 ? `<br>${esc(line2)}` : ''}</div>
      </div>
    </div>

    ${summary ? `<div class="cv-sec-head">${lang === 'EN' ? 'PERSONAL INFORMATION' : 'INFORMASI PRIBADI'}</div>
      ${String(summary).split(/\n+/).filter(Boolean).map(p => `<p class="cv-justify">${esc(p)}</p>`).join('')}` : ''}

    ${eduOnly.length ? `<div class="cv-sec-head">${lang === 'EN' ? 'EDUCATION' : 'PENDIDIKAN'}</div>
      ${eduOnly.map(e => {
        const period = formatEduPeriod(e, lang);
        return `<div style="margin-bottom:5px;">
          <div class="cv-row-2"><strong>${esc(e.institution)}</strong><strong>${esc(e.address || '')}</strong></div>
          <div class="cv-row-2"><span>${esc(trEdu[String(e.id)] || e.title)}</span><span>${esc(period)}</span></div>
          ${e.gpa ? `<div style="font-size:8.2px;">${lang === 'EN' ? 'GPA' : 'IPK'}: ${esc(e.gpa)}</div>` : ''}
          ${e.thesisTitle ? `<div style="font-size:8.2px;font-style:italic;">${lang === 'EN' ? 'Thesis' : 'Tesis/Skripsi'}: ${esc(e.thesisTitle)}</div>` : ''}
        </div>`;
      }).join('')}` : ''}

    ${workGroups.length ? `<div class="cv-sec-head">${lang === 'EN' ? 'PROFESSIONAL EXPERIENCE' : 'PENGALAMAN PROFESIONAL'}</div>
      ${workGroups.map(g => `
        <div class="cv-comp-head">${esc(g.company)}</div>
        ${g.roles.map(e => {
          const bs = resolveBullets(e);
          const rSpan = `${formatMonthYearFull(e.startDate, lang)} – ${e.endDate ? formatMonthYearFull(e.endDate, lang) : 'Present'}`;
          return `<div>
            <div class="cv-row-2"><strong>${esc(trRoles[String(e.id)] || e.role)}</strong><strong>${esc(rSpan)}</strong></div>
            ${bs.length ? `<ul class="cv-bullets">${bs.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
          </div>`;
        }).join('')}`).join('')}` : ''}

    ${projItems.length ? `<div class="cv-sec-head">${lang === 'EN' ? 'PROJECT EXPERIENCE' : 'PENGALAMAN PROYEK'}</div>
      ${projItems.map(e => {
        const sY = toYearMonth(e.startDate).slice(0, 4);
        const eY = e.endDate ? toYearMonth(e.endDate).slice(0, 4) : '';
        const span = (sY && eY && sY !== eY) ? `${sY}–${eY}` : (sY || eY || '');
        const bs = resolveBullets(e);
        return `<div>
          <div class="cv-row-2"><strong>${esc(e.company)}${e.role ? ' – ' + esc(e.role) : ''} (Project)</strong><strong>${esc(span)}</strong></div>
          ${bs.length ? `<ul class="cv-bullets">${bs.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
        </div>`;
      }).join('')}` : ''}

    ${certOnly.length ? `<div class="cv-sec-head">${lang === 'EN' ? 'LICENSES AND CERTIFICATIONS' : 'LISENSI DAN SERTIFIKASI'}</div>
      ${certOnly.map(c => `<div class="cv-cert-row">
        <div class="cv-cert-left">• <strong>${esc(trCert[String(c.id)] || c.title)}</strong>${c.institution ? `<span class="cv-cert-inst">${esc(c.institution)}</span>` : ''}</div>
        <strong>${esc(formatEduPeriod(c, lang))}</strong>
      </div>`).join('')}` : ''}

    ${(skillNames || minatNames) ? `<div class="cv-sec-head">${lang === 'EN' ? 'SKILLS AND INTERESTS' : 'KETERAMPILAN DAN MINAT'}</div>
      <div class="cv-skill-grid">
        ${skillNames ? `<span>${lang === 'EN' ? 'Skills' : 'Keterampilan'}</span><span>:</span><span class="cv-skill-val">${esc(skillNames)}.</span>` : ''}
        ${minatNames ? `<span>${lang === 'EN' ? 'Interests' : 'Minat'}</span><span>:</span><span class="cv-skill-val">${esc(minatNames)}.</span>` : ''}
      </div>` : ''}
  `;
}

function toggleDocSent(id, nextSent) {
  const d = (AppState.data.documents || []).find(x => x.id === id);
  if (!d) return;
  d.isSent = nextSent ? 'true' : 'false';
  persistLocalCache();
  renderDocuments();
  showToast(nextSent ? 'Ditandai Terkirim & dikunci.' : 'Status diubah ke Draf.', 'success');
  callGas('markDocumentSent', [AppState.sessionToken, id, nextSent]);
}

function buildDocPickerGroup_(groupKey, title, items, checkedIds) {
  const checkedSet = Array.isArray(checkedIds) ? new Set(checkedIds.map(String)) : null;
  const total = items.length;
  const initialChecked = items.filter(it => !checkedSet || checkedSet.has(String(it.id))).length;
  return `
    <div class="doc-picker-group" data-picker-group="${groupKey}">
      <div class="doc-picker-head">
        <div class="doc-picker-title">
          <span>${esc(title)}</span>
          <span class="doc-picker-count" id="dpCount_${groupKey}">${initialChecked}/${total}</span>
        </div>
        ${total ? `<div class="doc-picker-actions">
          <button type="button" onclick="setDocPickerGroup('${groupKey}', true)">Pilih Semua</button>
          <button type="button" onclick="setDocPickerGroup('${groupKey}', false)">Kosongkan</button>
        </div>` : ''}
      </div>
      ${total ? `<div class="doc-picker-list">
        ${items.map(it => {
          const isChecked = !checkedSet || checkedSet.has(String(it.id));
          return `<label class="doc-picker-item">
            <input type="checkbox" name="dp_${groupKey}" value="${esc(it.id)}" ${isChecked ? 'checked' : ''} onchange="updateDocPickerCount('${groupKey}')">
            <div class="doc-picker-item-meta">
              <div class="doc-picker-item-title">${esc(it.title)}</div>
              ${it.sub ? `<div class="doc-picker-item-sub">${esc(it.sub)}</div>` : ''}
            </div>
          </label>`;
        }).join('')}
      </div>` : `<div class="doc-picker-empty">Belum ada data di Profil.</div>`}
    </div>`;
}

function setDocPickerGroup(groupKey, state) {
  document.querySelectorAll(`input[name="dp_${groupKey}"]`).forEach(cb => {
    cb.checked = state;
    if (groupKey === 'edexp' || groupKey === 'edproj') {
      const card = document.getElementById('edBulletCard_' + cb.value);
      if (card) card.classList.toggle('hidden', !state);
    }
  });
  updateDocPickerCount(groupKey);
}

function updateDocPickerCount(groupKey) {
  const cbs = document.querySelectorAll(`input[name="dp_${groupKey}"]`);
  const checked = Array.from(cbs).filter(cb => cb.checked).length;
  const el = document.getElementById('dpCount_' + groupKey);
  if (el) el.textContent = `${checked}/${cbs.length}`;
}

function formatFullLetterDate(lang) {
  const now = new Date();
  const monthsId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const monthsEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const d = now.getDate();
  const m = now.getMonth();
  const y = now.getFullYear();
  return lang === 'EN' ? `${monthsEn[m]} ${d}, ${y}` : `${d} ${monthsId[m]} ${y}`;
}

function toggleCreateDocSections() {
  const typeEl = document.getElementById('cdType');
  const cvWrap = document.getElementById('createDocPickerWrap');
  const clWrap = document.getElementById('createClFieldsWrap');
  if (!typeEl) return;
  const isCV = typeEl.value === 'CV';
  if (cvWrap) cvWrap.classList.toggle('hidden', !isCV);
  if (clWrap) clWrap.classList.toggle('hidden', isCV);
  syncCoverLetterDefaultsFromJob();
}

function syncCoverLetterDefaultsFromJob() {
  const langEl = document.getElementById('cdLang');
  const jobEl = document.getElementById('cdJob');
  const recEl = document.getElementById('clRecipient');
  const srcEl = document.getElementById('clSourcePortal');
  const salEl = document.getElementById('clSalutation');
  const cloEl = document.getElementById('clClosing');
  const plcEl = document.getElementById('clPlace');
  const dtEl = document.getElementById('clCityDate');
  const trWrap = document.getElementById('cdAutoTranslateWrap');
  if (trWrap && langEl) trWrap.classList.toggle('hidden', langEl.value !== 'EN');
  if (!langEl || !jobEl) return;
  const lang = langEl.value === 'EN' ? 'EN' : 'ID';
  const job = (AppState.data.jobs || []).find(j => String(j.id) === String(jobEl.value || ''));
  const comp = (job && job.company && job.company !== '-') ? job.company : '';
  if (recEl && (!recEl.value || recEl.dataset.auto === '1')) {
    recEl.value = lang === 'EN' ? `Hiring Team${comp ? ' ' + comp : ''}` : `Tim Recruitment${comp ? ' ' + comp : ''}`;
    recEl.dataset.auto = '1';
  }
  if (srcEl && job && job.sourcePortal && (!srcEl.value || srcEl.dataset.auto === '1')) {
    srcEl.value = job.sourcePortal;
    srcEl.dataset.auto = '1';
  }
  if (plcEl && (!plcEl.value || plcEl.dataset.auto === '1')) {
    plcEl.value = lang === 'EN' ? 'In Place' : 'Di tempat';
    plcEl.dataset.auto = '1';
  }
  if (salEl && (!salEl.value || salEl.dataset.auto === '1')) {
    salEl.value = lang === 'EN' ? 'Dear Hiring Team,' : 'Dengan hormat,';
    salEl.dataset.auto = '1';
  }
  if (cloEl && (!cloEl.value || cloEl.dataset.auto === '1')) {
    cloEl.value = lang === 'EN' ? 'Sincerely,' : 'Hormat saya,';
    cloEl.dataset.auto = '1';
  }
  if (dtEl && (!dtEl.value || dtEl.dataset.auto === '1')) {
    const domRow = (AppState.data.profile || []).find(p => ['domisili', 'alamat', 'location'].includes(String(p.field || '').toLowerCase()));
    const domVal = domRow ? (domRow.valueId || domRow.valueEn || '') : '';
    const city = domVal ? String(domVal).split(',')[0].replace(/^(Kota|Kab\.?|Kabupaten)\s+/i, '').trim() : '';
    const df = formatFullLetterDate(lang);
    dtEl.value = city ? `${city}, ${df}` : df;
    dtEl.dataset.auto = '1';
  }
}

function openCreateDocModal(prefJobId, prefType, prefText, opts) {
  const jobs = AppState.data.jobs || [];
  const o = opts || {};
  window._pendingCreateDocOpts = o;
  const isCV = (prefType || 'CV') === 'CV';
  const prefJob = prefJobId ? jobs.find(j => String(j.id) === String(prefJobId)) : null;
  const domRow = (AppState.data.profile || []).find(p => ['domisili', 'alamat', 'location'].includes(String(p.field || '').toLowerCase()));
  const domCity = domRow ? String(domRow.valueId || domRow.valueEn || '').split(',')[0].replace(/^(Kota|Kab\.?|Kabupaten)\s+/i, '').trim() : '';
  const defCityDate = domCity ? `${domCity}, ${formatFullLetterDate('ID')}` : formatFullLetterDate('ID');
  const defRecipient = `Tim Recruitment${(prefJob && prefJob.company && prefJob.company !== '-') ? ' ' + prefJob.company : ''}`;
  const defPortal = o.sourcePortal || (prefJob && prefJob.sourcePortal) || 'LinkedIn';

  const workItems = (AppState.data.experiences || []).filter(e => e.type === 'kerja').map(e => ({
    id: e.id,
    title: `${e.role} — ${e.company}`,
    sub: `${formatMonthYear(e.startDate)} – ${e.endDate ? formatMonthYear(e.endDate) : 'Sekarang'}`
  }));
  const eduItems = (AppState.data.education || []).filter(e => e.type !== 'sertifikasi').map(e => ({
    id: e.id,
    title: e.title,
    sub: `${e.institution} • ${formatEduPeriod(e, 'ID')}`
  }));
  const certItems = (AppState.data.education || []).filter(e => e.type === 'sertifikasi').map(c => ({
    id: c.id,
    title: c.title,
    sub: `${c.institution || '-'} • ${formatEduPeriod(c, 'ID')}`
  }));
  const projItems = (AppState.data.experiences || []).filter(e => e.type === 'proyek').map(e => ({
    id: e.id,
    title: `${e.company}${e.role ? ' — ' + e.role : ''}`,
    sub: `${formatMonthYear(e.startDate)}${e.endDate ? ' – ' + formatMonthYear(e.endDate) : ''}`
  }));

  const dlg = document.querySelector('#genericModal .modal-dialog');
  if (dlg) dlg.classList.add('modal-wide');
  document.getElementById('genericModalTitle').textContent = o.fromTailor ? 'Buat Dokumen CV Tailored' : 'Buat Dokumen CV / Cover Letter';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitCreateDoc(event)">
      ${o.fromTailor && Array.isArray(o.tailoredBullets) && o.tailoredBullets.length ? `<div class="api-status-box"><span class="strong-sm" style="color:var(--primary-deep);">${ico('sparkles', 'ico-xs')} ${o.tailoredBullets.length} saran poin dari AI Tailor akan disertakan otomatis.</span></div>` : ''}
      <div class="grid-2">
        <div class="field"><label for="cdType">Jenis Dokumen</label>
          <select id="cdType" onchange="toggleCreateDocSections()"><option value="CV" ${isCV?'selected':''}>CV ATS (Google Docs + PDF)</option><option value="Cover Letter" ${!isCV?'selected':''}>Cover Letter (Google Docs + PDF)</option></select>
        </div>
        <div class="field"><label for="cdLang">Bahasa</label>
          <select id="cdLang" onchange="syncCoverLetterDefaultsFromJob()"><option value="ID">Indonesia (ID)</option><option value="EN">English (EN — Auto Translate)</option></select>
        </div>
      </div>
      <div id="cdAutoTranslateWrap" class="api-status-box hidden" style="padding:10px 14px;">
        <label class="custom-check" style="font-size:12.5px;">
          <input id="cdAutoTranslate" type="checkbox" checked>
          <span><strong>Terjemahkan otomatis ke Bahasa Inggris via AI</strong> (ringkasan, poin pengalaman, pendidikan, sertifikasi &amp; skill)</span>
        </label>
      </div>
      <div class="field"><label for="cdJob">Tautkan ke Lowongan</label>
        <select id="cdJob" onchange="syncCoverLetterDefaultsFromJob()"><option value="">-- Umum / Tanpa Lowongan --</option>${jobs.map(j => `<option value="${esc(j.id)}" ${prefJobId===j.id?'selected':''}>${esc(j.position)} — ${esc(j.company)}</option>`).join('')}</select>
      </div>

      <div id="createClFieldsWrap" class="${isCV ? 'hidden' : ''}">
        <div class="caption-muted mb-xs"><strong>Pengaturan Header &amp; Penutup Surat Lamaran</strong> — format A4 Arial 11pt (terintegrasi Google Docs):</div>
        <div class="cl-fields-grid">
          <div class="field"><label for="clCityDate">Kota &amp; Tanggal</label><input id="clCityDate" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="${esc(defCityDate)}" placeholder="Contoh: Tangerang Selatan, 17 Desember 2026"></div>
          <div class="field"><label for="clRecipient">Kepada (Penerima)</label><input id="clRecipient" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="${esc(defRecipient)}" placeholder="Tim Recruitment Nama Perusahaan"></div>
          <div class="field"><label for="clPlace">Tempat Tujuan</label><input id="clPlace" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="Di tempat" placeholder="Di tempat"></div>
          <div class="field"><label for="clSourcePortal">Sumber Lowongan</label><input id="clSourcePortal" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="${esc(defPortal)}" placeholder="LinkedIn / JobStreet / dll."></div>
          <div class="field"><label for="clSalutation">Salam Pembuka</label><input id="clSalutation" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="Dengan hormat," placeholder="Dengan hormat,"></div>
          <div class="field"><label for="clClosing">Salam Penutup</label><input id="clClosing" type="text" data-auto="1" oninput="this.dataset.auto='0'" value="Hormat saya," placeholder="Hormat saya,"></div>
        </div>
      </div>

      <div class="field"><label for="cdSummary">Ringkasan / Isi Surat (opsional)</label><textarea id="cdSummary" rows="5" placeholder="Untuk CV: kosongkan agar memakai Ringkasan Profil. Untuk Cover Letter: isi 3 paragraf isi surat (pisahkan dengan baris kosong) atau kosongkan untuk draf otomatis.">${esc(prefText || '')}</textarea></div>

      <div id="createDocPickerWrap" class="doc-picker-wrap ${isCV ? '' : 'hidden'}">
        <div class="caption-muted"><strong>Kustomisasi Isi CV</strong> — centang pengalaman, pendidikan, sertifikasi, dan proyek yang ingin dimasukkan:</div>
        ${buildDocPickerGroup_('exp', 'Pengalaman Kerja', workItems, o.preselectedExpIds || null)}
        ${buildDocPickerGroup_('cert', 'Lisensi & Sertifikasi', certItems, o.preselectedCertIds || null)}
        ${buildDocPickerGroup_('edu', 'Pendidikan', eduItems, o.preselectedEduIds || null)}
        ${projItems.length ? buildDocPickerGroup_('proj', 'Pengalaman Proyek', projItems, o.preselectedProjIds || null) : ''}
      </div>

      <div class="btn-group justify-end mt-sm"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Buat Dokumen</button></div>
    </form>`;
  openModal('genericModal');
}

function submitCreateDoc(e) {
  e.preventDefault();
  const type = document.getElementById('cdType').value;
  const o = window._pendingCreateDocOpts || {};
  const collectChecked = key => Array.from(document.querySelectorAll(`input[name="dp_${key}"]:checked`)).map(cb => cb.value);

  const autoTrEl = document.getElementById('cdAutoTranslate');
  const payload = {
    type: type,
    language: document.getElementById('cdLang').value,
    autoTranslate: autoTrEl ? autoTrEl.checked : true,
    jobId: document.getElementById('cdJob').value,
    summary: document.getElementById('cdSummary').value.trim(),
    contentText: document.getElementById('cdSummary').value.trim()
  };
  if (type === 'CV') {
    payload.selectedExpIds = collectChecked('exp');
    payload.selectedEduIds = collectChecked('edu');
    payload.selectedCertIds = collectChecked('cert');
    if (document.querySelectorAll('input[name="dp_proj"]').length) {
      payload.selectedProjIds = collectChecked('proj');
    }
    if (Array.isArray(o.tailoredBullets) && o.tailoredBullets.length) {
      payload.tailoredBullets = o.tailoredBullets;
    }
  } else {
    const gv = id => String((document.getElementById(id) || {}).value || '').trim();
    payload.clCityDate = gv('clCityDate');
    payload.clRecipient = gv('clRecipient');
    payload.clPlace = gv('clPlace');
    payload.clSourcePortal = gv('clSourcePortal');
    payload.clSalutation = gv('clSalutation');
    payload.clClosing = gv('clClosing');
  }
  window._pendingCreateDocOpts = null;
  closeModal('genericModal');

  if (!IS_GAS) {
    const job = AppState.data.jobs.find(j => j.id === payload.jobId);
    const same = AppState.data.documents.filter(d => d.jobId === payload.jobId && d.type === payload.type && d.language === payload.language);
    const ver = same.reduce((m, d) => Math.max(m, Number(d.version) || 0), 0) + 1;
    const prefix = payload.type === 'Cover Letter' ? 'CL' : 'CV';
    const fname = `${prefix}_${safeNameForDoc_()}_${(job ? job.company : 'Umum').replace(/\s+/g,'')}_${payload.language}_v${ver}`;
    const cObj = { targetRole: job ? `${job.position} • ${job.company}` : 'Umum', summary: payload.summary };
    if (type === 'CV') {
      cObj.selectedExpIds = payload.selectedExpIds;
      cObj.selectedEduIds = payload.selectedEduIds;
      cObj.selectedCertIds = payload.selectedCertIds;
      if (Array.isArray(payload.selectedProjIds)) cObj.selectedProjIds = payload.selectedProjIds;
      if (payload.tailoredBullets) cObj.tailoredBullets = payload.tailoredBullets;
    } else {
      cObj.clCityDate = payload.clCityDate;
      cObj.clRecipient = payload.clRecipient;
      cObj.clPlace = payload.clPlace;
      cObj.clSourcePortal = payload.clSourcePortal;
      cObj.clSalutation = payload.clSalutation;
      cObj.clClosing = payload.clClosing;
      const nameRow = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === 'nama lengkap');
      cObj.clSenderName = nameRow ? (nameRow.valueId || nameRow.valueEn || '') : '';
    }
    const doc = { id: uid('doc'), jobId: payload.jobId, type: payload.type, language: payload.language, version: ver, fileName: fname, isSent: 'false', contentJson: JSON.stringify(cObj) };
    AppState.data.documents.unshift(doc);
    AppState.activeDocId = doc.id;
    persistLocalCache();
    renderDocuments();
    if (o.fromTailor) navigateTo('dokumen');
    showToast(`Dokumen ${fname} dibuat!`, 'success');
    return;
  }

  const loadMsg = (payload.language === 'EN' && payload.autoTranslate)
    ? 'Menerjemahkan ke English & membuat Google Docs + PDF...'
    : 'Membuat Google Docs & PDF...';
  callGas('generateCvDocument', [AppState.sessionToken, payload], res => {
    AppState.data.documents.unshift(res.data.document);
    AppState.activeDocId = res.data.document.id;
    persistLocalCache();
    renderDocuments();
    if (o.fromTailor) navigateTo('dokumen');
    showToast(res.message, 'success');
  }, null, { label: loadMsg });
}

function safeNameForDoc_() {
  const rec = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === 'nama lengkap');
  const full = rec ? (rec.valueId || rec.valueEn || 'Kandidat') : 'Kandidat';
  return String(full).trim().split(/\s+/)[0].replace(/[^A-Za-z0-9]/g, '') || 'Kandidat';
}

function editActiveDocument(startTab) {
  const d = (AppState.data.documents || []).find(x => x.id === AppState.activeDocId);
  if (!d) { showToast('Pilih dokumen terlebih dahulu.', 'warn'); return; }
  if (String(d.isSent) === 'true' && startTab !== 'gdoc') {
    showToast('Dokumen Terkirim terkunci. Ubah ke Draf untuk mengedit konten.', 'warn');
    return;
  }

  let content = {};
  try { content = JSON.parse(d.contentJson || '{}'); } catch (e) {}
  const isCV = d.type !== 'Cover Letter';
  const lang = d.language === 'EN' ? 'EN' : 'ID';
  const mode = startTab === 'gdoc' ? 'gdoc' : 'direct';
  window._editingDocId = d.id;
  window._editingDocMode = mode;

  const getP = names => {
    for (const n of names) {
      const r = (AppState.data.profile || []).find(p => String(p.field || '').toLowerCase() === n.toLowerCase());
      if (r) {
        const v = lang === 'EN' ? (r.valueEn || r.valueId) : r.valueId;
        if (v) return String(v).trim();
      }
    }
    return '';
  };

  let directFormHtml = '';
  if (isCV) {
    const expFilter = Array.isArray(content.selectedExpIds) ? content.selectedExpIds.map(String) : null;
    const eduFilter = Array.isArray(content.selectedEduIds) ? content.selectedEduIds.map(String) : null;
    const certFilter = Array.isArray(content.selectedCertIds) ? content.selectedCertIds.map(String) : null;
    const projFilter = Array.isArray(content.selectedProjIds) ? content.selectedProjIds.map(String) : null;
    const summaryVal = content.summary || getP(['Ringkasan Profesional', 'Summary']);
    const skillsVal = content.skills || (AppState.data.skills || []).filter(s => s.type !== 'minat' && s.type !== 'bahasa').map(s => s.name).join(', ');
    const customBullets = (content.customBullets && typeof content.customBullets === 'object') ? content.customBullets : {};
    const tailoredList = Array.isArray(content.tailoredBullets) ? content.tailoredBullets : [];

    const workExps = (AppState.data.experiences || []).filter(e => e.type === 'kerja');
    const projExps = (AppState.data.experiences || []).filter(e => e.type === 'proyek');
    const eduList = (AppState.data.education || []).filter(e => e.type !== 'sertifikasi');
    const certList = (AppState.data.education || []).filter(e => e.type === 'sertifikasi');

    const getExpBulletsTxt = e => {
      if (Array.isArray(customBullets[String(e.id)])) return customBullets[String(e.id)].join('\n');
      let bs = []; try { bs = JSON.parse(e.bulletsJson || '[]'); } catch (err) {}
      if (tailoredList.length) {
        bs = bs.map(b => {
          const hit = tailoredList.find(t => t && t.original && String(t.original).trim().toLowerCase() === String(b).trim().toLowerCase() && t.suggested);
          return hit ? String(hit.suggested) : b;
        });
      }
      return bs.join('\n');
    };

    const bulletEditors = workExps.concat(projExps).map(e => {
      const checked = e.type === 'proyek'
        ? (!projFilter || projFilter.includes(String(e.id)))
        : (!expFilter || expFilter.includes(String(e.id)));
      return `
        <div class="doc-bullet-card ${checked ? '' : 'hidden'}" id="edBulletCard_${esc(e.id)}">
          <div class="doc-bullet-card-head">
            <strong style="font-size:13px;">${esc(e.role || e.company)} — ${esc(e.company)}</strong>
            <span class="caption-muted">${e.type === 'proyek' ? 'Proyek' : 'Pengalaman'} • 1 baris = 1 poin bullet</span>
          </div>
          <textarea id="edBulletTxt_${esc(e.id)}" data-exp-bullet="${esc(e.id)}" rows="4" placeholder="Tulis poin tanggung jawab / pencapaian (1 baris per bullet)...">${esc(getExpBulletsTxt(e))}</textarea>
        </div>`;
    }).join('');

    directFormHtml = `
      <form class="stack-form" onsubmit="saveDirectDocContent(event)">
        <div class="field">
          <label for="edCvSummary">Ringkasan / Informasi Pribadi</label>
          <textarea id="edCvSummary" rows="4" placeholder="Ringkasan profesional...">${esc(summaryVal)}</textarea>
        </div>
        <div class="field">
          <label for="edCvSkills">Keterampilan / Skills (pisahkan koma)</label>
          <input id="edCvSkills" type="text" value="${esc(skillsVal)}" placeholder="Contoh: ISO 9001, Risk Management, Audit Internal">
        </div>
        <div class="doc-picker-wrap">
          <div class="caption-muted"><strong>Pilih Bagian yang Dimasukkan ke CV Ini</strong> — mencentang/menghapus akan memperbarui daftar poin di bawah:</div>
          ${buildDocPickerGroup_('edexp', 'Pengalaman Kerja', workExps.map(e => ({ id: e.id, title: `${e.role} — ${e.company}`, sub: `${formatMonthYear(e.startDate)} – ${e.endDate ? formatMonthYear(e.endDate) : 'Sekarang'}` })), expFilter)}
          ${buildDocPickerGroup_('edcert', 'Lisensi & Sertifikasi', certList.map(c => ({ id: c.id, title: c.title, sub: `${c.institution || '-'} • ${formatEduPeriod(c, lang)}` })), certFilter)}
          ${buildDocPickerGroup_('ededu', 'Pendidikan', eduList.map(e => ({ id: e.id, title: e.title, sub: `${e.institution} • ${formatEduPeriod(e, lang)}` })), eduFilter)}
          ${projExps.length ? buildDocPickerGroup_('edproj', 'Pengalaman Proyek', projExps.map(e => ({ id: e.id, title: `${e.company}${e.role ? ' — ' + e.role : ''}`, sub: `${formatMonthYear(e.startDate)}${e.endDate ? ' – ' + formatMonthYear(e.endDate) : ''}` })), projFilter) : ''}
        </div>
        ${bulletEditors ? `
          <div class="stack-form mt-xs">
            <div class="card-head-row">
              <strong style="font-size:13.5px;">Edit Poin Pengalaman Langsung (Khusus Versi CV Ini)</strong>
              <label class="custom-check" style="font-size:12px;">
                <input id="edApplyMaster" type="checkbox">
                <span>Simpan juga ke Profil master</span>
              </label>
            </div>
            ${bulletEditors}
          </div>` : ''}
        <div class="btn-group justify-end mt-sm">
          <button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Tutup</button>
          <button type="submit" class="btn-primary">${ico('check', 'ico-xs')} Simpan &amp; Perbarui Dokumen</button>
        </div>
      </form>`;
  } else {
    const linkedJob = (AppState.data.jobs || []).find(j => String(j.id) === String(d.jobId || ''));
    const domRow = getP(['Domisili', 'Alamat', 'Location']);
    const city = domRow ? String(domRow).split(',')[0].replace(/^(Kota|Kab\.?|Kabupaten)\s+/i, '').trim() : '';
    const compName = (linkedJob && linkedJob.company && linkedJob.company !== '-') ? linkedJob.company : '';
    directFormHtml = `
      <form class="stack-form" onsubmit="saveDirectDocContent(event)">
        <div class="cl-fields-grid">
          <div class="field"><label for="edClCityDate">Kota &amp; Tanggal</label><input id="edClCityDate" type="text" value="${esc(content.clCityDate || (city ? `${city}, ${formatFullLetterDate(lang)}` : formatFullLetterDate(lang)))}"></div>
          <div class="field"><label for="edClRecipient">Kepada (Penerima)</label><input id="edClRecipient" type="text" value="${esc(content.clRecipient || (lang === 'EN' ? `Hiring Team${compName ? ' ' + compName : ''}` : `Tim Recruitment${compName ? ' ' + compName : ''}`))}"></div>
          <div class="field"><label for="edClPlace">Tempat Tujuan</label><input id="edClPlace" type="text" value="${esc(content.clPlace || (lang === 'EN' ? 'In Place' : 'Di tempat'))}"></div>
          <div class="field"><label for="edClSource">Sumber Lowongan</label><input id="edClSource" type="text" value="${esc(content.clSourcePortal || (linkedJob && linkedJob.sourcePortal) || 'LinkedIn')}"></div>
          <div class="field"><label for="edClSalutation">Salam Pembuka</label><input id="edClSalutation" type="text" value="${esc(content.clSalutation || (lang === 'EN' ? 'Dear Hiring Team,' : 'Dengan hormat,'))}"></div>
          <div class="field"><label for="edClClosing">Salam Penutup</label><input id="edClClosing" type="text" value="${esc(content.clClosing || (lang === 'EN' ? 'Sincerely,' : 'Hormat saya,'))}"></div>
        </div>
        <div class="field"><label for="edClSender">Nama Pengirim (Bold di bawah tanda tangan)</label><input id="edClSender" type="text" value="${esc(content.clSenderName || getP(['Nama Lengkap', 'Full Name']))}"></div>
        <div class="field">
          <label for="edClBody">Isi Surat Lamaran (pisahkan tiap paragraf dengan 1 baris kosong)</label>
          <textarea id="edClBody" rows="10" placeholder="Paragraf 1...\n\nParagraf 2...\n\nParagraf 3...">${esc(content.summary || '')}</textarea>
        </div>
        <div class="btn-group justify-end mt-sm">
          <button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Tutup</button>
          <button type="submit" class="btn-primary">${ico('check', 'ico-xs')} Simpan &amp; Perbarui Dokumen</button>
        </div>
      </form>`;
  }

  const dlg = document.querySelector('#genericModal .modal-dialog');
  if (dlg) dlg.classList.add('modal-xl');
  document.getElementById('genericModalTitle').textContent = `${isCV ? 'Edit CV' : 'Edit Cover Letter'}: ${d.fileName || ''}`;
  document.getElementById('genericModalBody').innerHTML = `
    <div class="doc-editor-tabs">
      <button type="button" class="doc-editor-tab ${mode === 'direct' ? 'active' : ''}" id="tabDocDirect" onclick="switchDocEditorTab('direct')">
        ${ico('edit', 'ico-xs')} Edit Konten Langsung
      </button>
      <button type="button" class="doc-editor-tab ${mode === 'gdoc' ? 'active' : ''}" id="tabDocGdoc" onclick="switchDocEditorTab('gdoc')">
        ${ico('external', 'ico-xs')} Google Docs &amp; Pratinjau PDF
      </button>
    </div>
    <div id="docEditorDirectPane" class="${mode === 'direct' ? '' : 'hidden'}">${directFormHtml}</div>
    <div id="docEditorGdocPane" class="${mode === 'gdoc' ? '' : 'hidden'}"></div>
  `;

  // Sinkronkan visibilitas kartu bullet saat checkbox edexp/edproj diubah
  document.querySelectorAll('input[name="dp_edexp"], input[name="dp_edproj"]').forEach(cb => {
    cb.addEventListener('change', () => {
      const card = document.getElementById('edBulletCard_' + cb.value);
      if (card) card.classList.toggle('hidden', !cb.checked);
    });
  });

  openModal('genericModal');
  if (mode === 'gdoc') mountDocGdocPane_(d);
}

function switchDocEditorTab(mode) {
  window._editingDocMode = mode;
  const d = (AppState.data.documents || []).find(x => x.id === window._editingDocId);
  const directPane = document.getElementById('docEditorDirectPane');
  const gdocPane = document.getElementById('docEditorGdocPane');
  const tDir = document.getElementById('tabDocDirect');
  const tGdoc = document.getElementById('tabDocGdoc');
  if (directPane) directPane.classList.toggle('hidden', mode !== 'direct');
  if (gdocPane) gdocPane.classList.toggle('hidden', mode !== 'gdoc');
  if (tDir) tDir.classList.toggle('active', mode === 'direct');
  if (tGdoc) tGdoc.classList.toggle('active', mode === 'gdoc');
  if (mode === 'gdoc' && d) mountDocGdocPane_(d);
}

function mountDocGdocPane_(docRec, preferKind) {
  const pane = document.getElementById('docEditorGdocPane');
  if (!pane || !docRec) return;

  if (!IS_GAS) {
    pane.innerHTML = `
      <div class="api-status-box mb-md">
        <span>Pada deployment Google Apps Script, tab ini menampilkan pratinjau langsung file <strong>PDF &amp; Google Docs</strong> dari Drive Anda serta tombol <strong>Buka di Google Docs</strong>.</span>
      </div>
      <div class="doc-preview-fallback">${document.getElementById('atsPreviewPaper').innerHTML}</div>`;
    return;
  }

  const renderFrame = rec => {
    const docUrl = rec.docId ? `https://docs.google.com/document/d/${rec.docId}/edit` : '';
    const gdocPrev = rec.docId ? `https://docs.google.com/document/d/${rec.docId}/preview` : '';
    const pdfPrev = rec.pdfId ? `https://drive.google.com/file/d/${rec.pdfId}/preview` : '';
    const activeKind = (preferKind === 'gdoc' && gdocPrev) ? 'gdoc' : (pdfPrev ? 'pdf' : 'gdoc');
    const iframeUrl = activeKind === 'pdf' ? pdfPrev : gdocPrev;

    pane.innerHTML = `
      <div class="api-status-box mb-sm" style="flex-wrap:wrap;">
        <div class="seg-toggle compact">
          <button type="button" class="seg-btn ${activeKind === 'pdf' ? 'active' : ''}" ${!pdfPrev ? 'disabled' : ''} onclick="swapGdocPreviewFrame('${esc(rec.id)}', 'pdf')">Pratinjau PDF</button>
          <button type="button" class="seg-btn ${activeKind === 'gdoc' ? 'active' : ''}" ${!gdocPrev ? 'disabled' : ''} onclick="swapGdocPreviewFrame('${esc(rec.id)}', 'gdoc')">Pratinjau Google Docs</button>
        </div>
        <div class="btn-group">
          ${docUrl ? `<a href="${esc(docUrl)}" target="_blank" rel="noopener noreferrer" class="btn-primary btn-sm">${ico('external', 'ico-xs')} Buka di Google Docs</a>` : ''}
          <button type="button" class="btn-secondary btn-sm" onclick="syncDocPdfNow('${esc(rec.id)}')">${ico('refresh', 'ico-xs')} Sinkronkan PDF</button>
          <button type="button" class="btn-secondary btn-sm" onclick="downloadDoc('${esc(rec.id)}', 'pdf')">${ico('download', 'ico-xs')} Unduh PDF</button>
        </div>
      </div>
      <div class="doc-pdf-frame-wrap">
        ${iframeUrl
          ? `<iframe id="docEditorLiveFrame" src="${esc(iframeUrl)}" class="doc-pdf-frame" title="Pratinjau Dokumen"></iframe>`
          : `<div class="empty-state"><p class="caption-muted">Pratinjau belum tersedia. Klik <strong>Sinkronkan PDF</strong>.</p></div>`}
      </div>`;
  };

  if (docRec.docId) {
    renderFrame(docRec);
    return;
  }

  pane.innerHTML = `<div class="empty-state"><div class="skeleton" style="height:360px;width:100%;"></div><p class="caption-muted mt-sm">Menyiapkan Google Docs &amp; PDF di Drive...</p></div>`;
  callGas('ensureGoogleDocForRecord', [AppState.sessionToken, docRec.id], res => {
    const updated = res.data.document;
    const idx = AppState.data.documents.findIndex(x => x.id === docRec.id);
    if (idx > -1) AppState.data.documents[idx] = updated;
    persistLocalCache();
    renderDocuments();
    renderFrame(updated);
  }, () => {
    pane.innerHTML = `<div class="empty-state"><p class="caption-muted">Gagal menyiapkan Google Docs. Coba ulang atau gunakan tab Edit Konten Langsung.</p></div>`;
  });
}

function swapGdocPreviewFrame(docId, kind) {
  const rec = (AppState.data.documents || []).find(x => x.id === docId);
  if (!rec) return;
  mountDocGdocPane_(rec, kind);
}

function saveDirectDocContent(e) {
  e.preventDefault();
  const docId = window._editingDocId || AppState.activeDocId;
  const d = (AppState.data.documents || []).find(x => x.id === docId);
  if (!d) return;
  const isCV = d.type !== 'Cover Letter';
  const patch = {};

  if (isCV) {
    const collect = key => Array.from(document.querySelectorAll(`input[name="dp_${key}"]:checked`)).map(cb => cb.value);
    patch.summary = (document.getElementById('edCvSummary') || {}).value ? document.getElementById('edCvSummary').value.trim() : '';
    patch.skills = (document.getElementById('edCvSkills') || {}).value ? document.getElementById('edCvSkills').value.trim() : '';
    patch.selectedExpIds = collect('edexp');
    patch.selectedEduIds = collect('ededu');
    patch.selectedCertIds = collect('edcert');
    if (document.querySelectorAll('input[name="dp_edproj"]').length) {
      patch.selectedProjIds = collect('edproj');
    }
    const customBullets = {};
    document.querySelectorAll('textarea[data-exp-bullet]').forEach(ta => {
      const eid = ta.getAttribute('data-exp-bullet');
      customBullets[eid] = String(ta.value || '').split('\n').map(s => s.trim()).filter(Boolean);
    });
    patch.customBullets = customBullets;
    const applyMasterEl = document.getElementById('edApplyMaster');
    patch.applyToMaster = Boolean(applyMasterEl && applyMasterEl.checked);
  } else {
    const gv = id => String((document.getElementById(id) || {}).value || '').trim();
    patch.clCityDate = gv('edClCityDate');
    patch.clRecipient = gv('edClRecipient');
    patch.clPlace = gv('edClPlace');
    patch.clSourcePortal = gv('edClSource');
    patch.clSalutation = gv('edClSalutation');
    patch.clClosing = gv('edClClosing');
    patch.clSenderName = gv('edClSender');
    patch.summary = gv('edClBody');
  }

  if (patch.applyToMaster && patch.customBullets) {
    Object.keys(patch.customBullets).forEach(eid => {
      const exp = (AppState.data.experiences || []).find(x => String(x.id) === String(eid));
      if (exp) exp.bulletsJson = JSON.stringify(patch.customBullets[eid]);
    });
    renderProfile();
  }

  let existing = {}; try { existing = JSON.parse(d.contentJson || '{}'); } catch (err) {}
  d.contentJson = JSON.stringify(Object.assign({}, existing, patch));
  persistLocalCache();
  renderAtsPreview();

  if (!IS_GAS) {
    showToast('Konten dokumen diperbarui (Mode Pratinjau)!', 'success');
    closeModal('genericModal');
    return;
  }

  callGas('updateDocumentContent', [AppState.sessionToken, d.id, patch], res => {
    const updated = res.data.document;
    const idx = AppState.data.documents.findIndex(x => x.id === d.id);
    if (idx > -1) AppState.data.documents[idx] = updated;
    persistLocalCache();
    renderDocuments();
    showToast(res.message || 'Konten & PDF diperbarui!', 'success');
    switchDocEditorTab('gdoc');
  }, null, { label: 'Menyimpan & membangun ulang Google Docs + PDF...' });
}

function syncDocPdfNow(docRecordId) {
  callGas('syncDocumentPdfFromDoc', [AppState.sessionToken, docRecordId], res => {
    const idx = AppState.data.documents.findIndex(x => x.id === docRecordId);
    if (idx > -1) AppState.data.documents[idx] = res.data.document;
    persistLocalCache();
    renderDocuments();
    const gdocPane = document.getElementById('docEditorGdocPane');
    if (gdocPane && !gdocPane.classList.contains('hidden')) {
      mountDocGdocPane_(res.data.document, 'pdf');
    }
    showToast(res.message, 'success');
  }, null, { label: 'Menyinkronkan PDF dari Google Docs...' });
}

function openEditorFromPreview(tab) {
  const id = window._previewDocId;
  closeModal('previewModal');
  if (id) {
    AppState.activeDocId = id;
    renderDocuments();
    editActiveDocument(tab || 'direct');
  }
}

function b64ToBlobUrl_(base64, mimeType) {
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
    return URL.createObjectURL(blob);
  } catch (e) {
    return `data:${mimeType};base64,${base64}`;
  }
}

function downloadActiveDocument(fmt) { if (AppState.activeDocId) downloadDoc(AppState.activeDocId, fmt); }

function downloadDoc(id, fmt) {
  const d = (AppState.data.documents || []).find(x => x.id === id);
  window._previewDocId = id;
  const editBtn = document.getElementById('previewEditDirectBtn');
  const gdocLink = document.getElementById('previewOpenGdocLink');
  const dl = document.getElementById('previewDownloadLink');
  const body = document.getElementById('previewModalBody');
  const titleEl = document.getElementById('previewModalTitle');
  const isSent = d && String(d.isSent) === 'true';

  if (editBtn) editBtn.classList.toggle('hidden', !d || isSent);
  if (gdocLink) {
    if (d && d.docId) {
      gdocLink.href = `https://docs.google.com/document/d/${d.docId}/edit`;
      gdocLink.classList.remove('hidden');
    } else {
      gdocLink.classList.add('hidden');
    }
  }

  if (!IS_GAS) {
    AppState.activeDocId = id;
    renderAtsPreview();
    if (titleEl) titleEl.textContent = (d ? d.fileName : 'Pratinjau Dokumen') + (fmt === 'docx' ? '.docx' : '.pdf');
    if (body) {
      const paperHtml = (document.getElementById('atsPreviewPaper') || {}).innerHTML || '';
      const isCl = d && d.type === 'Cover Letter';
      body.innerHTML = `<div class="doc-preview-fallback"><div class="${isCl ? 'cl-paper' : ''}">${paperHtml}</div></div>`;
    }
    if (dl) {
      dl.href = 'javascript:void(0)';
      dl.removeAttribute('download');
      dl.onclick = ev => { ev.preventDefault(); printSectionAsPdf('Pratinjau Dokumen ATS'); };
    }
    openModal('previewModal');
    return;
  }

  // Untuk PDF: tampilkan Drive/Docs preview iframe langsung (bebas blokir data:application/pdf) + Blob URL untuk unduhan
  if (fmt === 'pdf' && d && (d.pdfId || d.docId)) {
    const prevUrl = d.pdfId
      ? `https://drive.google.com/file/d/${d.pdfId}/preview`
      : `https://docs.google.com/document/d/${d.docId}/preview`;
    if (titleEl) titleEl.textContent = (d.fileName || 'Dokumen') + '.pdf';
    if (body) {
      body.innerHTML = `<div class="doc-pdf-frame-wrap"><iframe src="${esc(prevUrl)}" class="doc-pdf-frame" title="Pratinjau PDF"></iframe></div>`;
    }
    if (dl) {
      dl.onclick = null;
      dl.href = '#';
      dl.textContent = 'Menyiapkan...';
    }
    openModal('previewModal');
    callGas('getDocumentExportBase64', [AppState.sessionToken, id, 'pdf'], res => {
      const { fileName, mimeType, base64 } = res.data;
      if (window._lastPreviewBlobUrl) { try { URL.revokeObjectURL(window._lastPreviewBlobUrl); } catch (e) {} }
      const blobUrl = b64ToBlobUrl_(base64, mimeType);
      window._lastPreviewBlobUrl = blobUrl;
      if (dl) {
        dl.href = blobUrl;
        dl.download = fileName;
        dl.innerHTML = `${ico('download', 'ico-sm')} Unduh PDF`;
      }
    }, () => {
      if (dl) dl.innerHTML = `${ico('download', 'ico-sm')} Unduh PDF`;
    }, { silent: true });
    return;
  }

  callGas('getDocumentExportBase64', [AppState.sessionToken, id, fmt], res => {
    const { fileName, mimeType, base64 } = res.data;
    if (window._lastPreviewBlobUrl) { try { URL.revokeObjectURL(window._lastPreviewBlobUrl); } catch (e) {} }
    const blobUrl = b64ToBlobUrl_(base64, mimeType);
    window._lastPreviewBlobUrl = blobUrl;
    if (titleEl) titleEl.textContent = fileName;
    if (dl) {
      dl.onclick = null;
      dl.href = blobUrl;
      dl.download = fileName;
      dl.innerHTML = `${ico('download', 'ico-sm')} Unduh ${fmt.toUpperCase()}`;
    }
    if (body) {
      if (mimeType === 'application/pdf') {
        const paperHtml = (document.getElementById('atsPreviewPaper') || {}).innerHTML || '';
        const isCl = d && d.type === 'Cover Letter';
        body.innerHTML = `<div class="doc-preview-fallback"><div class="${isCl ? 'cl-paper' : ''}">${paperHtml}</div></div>`;
      } else {
        body.innerHTML = `<div class="empty-state"><h3>Berkas ${fmt.toUpperCase()} siap diunduh</h3><p>${esc(fileName)}</p></div>`;
      }
    }
    openModal('previewModal');
  }, null, { label: 'Menyiapkan berkas unduhan...' });
}

// ============================================================================
// 13. GAJI & NEGOSIASI (PPh 21 TER + BPJS + WALK-AWAY + BENCHMARK AI)
// ============================================================================

function renderSalaryPage() {
  const needs = (AppState.data.salary || []).filter(s => s.type === 'kebutuhan');
  const totalNeeds = needs.reduce((sum, s) => sum + (Number(s.amount) || 0), 0);
  document.getElementById('salWalkAwayVal').textContent = formatRupiah(totalNeeds);
  document.getElementById('salaryNeedsList').innerHTML = needs.map(s => `
    <div class="folder-row mt-xs">
      <div class="strong-sm">${esc(s.label)}</div>
      <div class="btn-group">
        <strong>${formatRupiah(s.amount)}</strong>
        <button type="button" class="icon-btn text-danger" aria-label="Hapus ${esc(s.label)}" onclick="deleteGeneric('salary', 'Salary', '${esc(s.id)}', renderSalaryPage)">${ico('trash', 'ico-xs')}</button>
      </div>
    </div>`).join('') || `<div class="caption-muted">Belum ada pos kebutuhan.</div>`;
  calculateSalarySim();
}

function getTerRateEstimate(gross, ptkp) {
  const override = Number(AppState.data.config.TAX_TER_OVERRIDE);
  if (override > 0) return override / 100;
  // Estimasi tarif TER bulanan PP 58/2023 (wajib verifikasi ke DJP)
  if (gross <= 5400000) return 0;
  if (gross <= 6500000) return ptkp === 'K/3' ? 0 : 0.005;
  if (gross <= 10000000) return 0.02;
  if (gross <= 15000000) return 0.05;
  if (gross <= 20000000) return 0.08;
  if (gross <= 25000000) return 0.095;
  if (gross <= 32000000) return 0.12;
  if (gross <= 45000000) return 0.15;
  return 0.21;
}

function calculateSalarySim() {
  const cfg = AppState.data.config || {};
  const gross = Math.max(0, Number(document.getElementById('simGrossInput').value) || 0);
  const ptkp = document.getElementById('simPtkpSelect').value;

  const kesRate = Number(cfg.BPJS_KES_RATE || 1) / 100;
  const kesCap = Number(cfg.BPJS_KES_CAP || 12000000);
  const jhtRate = Number(cfg.BPJS_JHT_RATE || 2) / 100;
  const jpRate = Number(cfg.BPJS_JP_RATE || 1) / 100;
  const jpCap = Number(cfg.BPJS_JP_CAP || 10042300);

  const bpjsKes = Math.min(gross, kesCap) * kesRate;
  const bpjsJht = gross * jhtRate;
  const bpjsJp = Math.min(gross, jpCap) * jpRate;
  const terRate = getTerRateEstimate(gross, ptkp);
  const pph21 = gross * terRate;
  const nett = Math.max(0, gross - bpjsKes - bpjsJht - bpjsJp - pph21);

  const needsTotal = (AppState.data.salary || []).filter(s => s.type === 'kebutuhan').reduce((sum, s) => sum + (Number(s.amount) || 0), 0);
  const diff = nett - needsTotal;

  document.getElementById('salNettVal').textContent = formatRupiah(nett);
  document.getElementById('salTaxNote').textContent = `TER ${(terRate * 100).toFixed(1)}% (${ptkp})`;
  document.getElementById('salDiffVal').textContent = (diff >= 0 ? '+ ' : '- ') + formatRupiah(Math.abs(diff));
  const badge = document.getElementById('salDiffBadge');
  badge.textContent = diff >= 0 ? 'Di atas Walk-Away' : 'Di bawah Walk-Away';
  badge.className = 'status-chip ' + (diff >= 0 ? 'chip-active' : 'chip-rejected');

  document.getElementById('salaryBreakdownBox').innerHTML = `
    <div class="breakdown-row"><span>Gaji Kotor (Gross)</span><strong>${formatRupiah(gross)}</strong></div>
    <div class="breakdown-row"><span>PPh 21 TER (${(terRate * 100).toFixed(1)}%)</span><span>- ${formatRupiah(pph21)}</span></div>
    <div class="breakdown-row"><span>BPJS Kesehatan</span><span>- ${formatRupiah(bpjsKes)}</span></div>
    <div class="breakdown-row"><span>BPJS JHT</span><span>- ${formatRupiah(bpjsJht)}</span></div>
    <div class="breakdown-row"><span>BPJS JP</span><span>- ${formatRupiah(bpjsJp)}</span></div>
    <div class="breakdown-row total"><span>Take Home Pay (Nett)</span><span>${formatRupiah(nett)}</span></div>`;
}

function openSalaryItemModal() {
  document.getElementById('genericModalTitle').textContent = 'Tambah Pos Kebutuhan Bulanan';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitSalaryItem(event)">
      <div class="field"><label for="siLabel">Nama Pos *</label><input id="siLabel" type="text" required placeholder="Contoh: Internet & Listrik"></div>
      <div class="field"><label for="siAmt">Nominal / Bulan (Rp) *</label><input id="siAmt" type="number" min="0" required></div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  openModal('genericModal');
}

function submitSalaryItem(e) {
  e.preventDefault();
  const amt = Number(document.getElementById('siAmt').value);
  if (amt < 0) { showToast('Nominal tidak boleh negatif.', 'error'); return; }
  const obj = { id: uid('sal'), type: 'kebutuhan', jobId: '', label: document.getElementById('siLabel').value.trim(), amount: amt, detailJson: '{}' };
  AppState.data.salary.push(obj);
  persistLocalCache(); closeModal('genericModal'); renderSalaryPage(); showToast('Pos kebutuhan ditambahkan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'Salary', obj]);
}

function runSalaryBenchmark() {
  const role = document.getElementById('bmRole').value.trim();
  const loc = document.getElementById('bmLocation').value.trim();
  const yrs = document.getElementById('bmYears').value;
  const skills = (AppState.data.skills || []).map(s => s.name).join(', ');
  const box = document.getElementById('benchmarkResultBox');
  box.innerHTML = `<div class="skeleton" style="height:90px"></div>`;
  if (!IS_GAS) {
    setTimeout(() => {
      box.innerHTML = `
        <div class="api-status-box">
          <div><div class="caption-muted">Rentang Estimasi Bulanan</div><strong>Rp 16 jt – Rp 22 jt – Rp 29 jt</strong></div>
          <span class="status-chip chip-waiting">Estimasi AI — bukan data pasar terverifikasi</span>
        </div>
        <div class="surface-card mt-sm" style="background:var(--primary-tint);border:none;">
          <div class="strong-sm">Draf Skrip Negosiasi (ID)</div>
          <p class="body-text mt-xs">"Berdasarkan pengalaman ${esc(yrs)} tahun saya sebagai ${esc(role)} di ${esc(loc)}, ekspektasi kompensasi saya berada di kisaran median-atas sesuai dampak terukur yang dapat saya bawa."</p>
        </div>`;
    }, 350);
    return;
  }
  callGas('estimateSalaryBenchmark', [AppState.sessionToken, role, loc, yrs, skills], res => {
    const d = res.data;
    box.innerHTML = `
      <div class="api-status-box">
        <div><div class="caption-muted">Rentang Estimasi</div><strong>${formatRupiah(d.lowMonthly)} – ${formatRupiah(d.medianMonthly)} – ${formatRupiah(d.highMonthly)}</strong></div>
        <span class="status-chip chip-waiting">${esc(d.disclaimer)}</span>
      </div>
      <div class="surface-card mt-sm" style="background:var(--primary-tint);border:none;">
        <div class="strong-sm">Draf Skrip Negosiasi (ID)</div>
        <p class="body-text mt-xs">${esc(d.negotiationScriptId || d.notes || '')}</p>
      </div>`;
  });
}

// ============================================================================
// 14. INTERVIEW BANK (Q&A & SWOT)
// ============================================================================

function setInterviewFilter(cat) {
  AppState.intFilter = cat;
  document.querySelectorAll('[data-int-cat]').forEach(b => b.classList.toggle('active', b.dataset.intCat === cat));
  renderInterviewBank();
}
function setInterviewLang(lang) {
  AppState.intLang = lang;
  document.querySelectorAll('[data-int-lang]').forEach(b => b.classList.toggle('active', b.dataset.intLang === lang));
  renderInterviewBank();
}

function renderInterviewBank() {
  const q = (document.getElementById('interviewSearch').value || '').trim().toLowerCase();
  const items = (AppState.data.interviewBank || []).filter(i => {
    if (AppState.intFilter !== 'ALL' && i.category !== AppState.intFilter) return false;
    if (q && ![i.question, i.answerId, i.answerEn, i.tags].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  document.getElementById('interviewCardsList').innerHTML = items.map(i => {
    const ans = AppState.intLang === 'EN' ? (i.answerEn || i.answerId) : i.answerId;
    return `
      <div class="surface-card">
        <div class="card-head-row">
          <span class="status-chip ${i.category === 'SWOT' ? 'chip-waiting' : 'chip-lavender'}">${esc(i.category)}</span>
          <div class="btn-group">
            <button type="button" class="btn-secondary btn-xs" onclick="copyInterviewAnswer('${esc(i.id)}')">${ico('copy', 'ico-xs')} Salin</button>
            <button type="button" class="btn-secondary btn-xs text-danger" onclick="deleteGeneric('interviewBank', 'InterviewBank', '${esc(i.id)}', renderInterviewBank)">${ico('trash', 'ico-xs')}</button>
          </div>
        </div>
        <h3 class="card-title mt-sm">${esc(i.question)}</h3>
        <p class="body-text mt-xs">${esc(ans)}</p>
        ${i.tags ? `<div class="chips-wrap mt-sm">${i.tags.split(',').map(t => `<span class="tag-chip">${esc(t.trim())}</span>`).join('')}</div>` : ''}
      </div>`;
  }).join('') || `<div class="empty-state" style="grid-column:1/-1"><h3>Belum ada kartu Q&amp;A / SWOT</h3></div>`;
}

function openInterviewModal() {
  document.getElementById('genericModalTitle').textContent = 'Tambah Kartu Interview / SWOT';
  document.getElementById('genericModalBody').innerHTML = `
    <form class="stack-form" onsubmit="submitInterviewModal(event)">
      <div class="field"><label for="inCat">Kategori</label><select id="inCat"><option value="QnA">Q&amp;A</option><option value="SWOT">SWOT</option></select></div>
      <div class="field"><label for="inQ">Pertanyaan / Judul *</label><input id="inQ" type="text" required></div>
      <div class="field"><label for="inId">Jawaban (Bahasa Indonesia) *</label><textarea id="inId" rows="3" required></textarea></div>
      <div class="field"><label for="inEn">Jawaban (English)</label><textarea id="inEn" rows="3"></textarea></div>
      <div class="field"><label for="inTags">Tags (pisahkan koma)</label><input id="inTags" type="text" placeholder="STAR, Kepemimpinan"></div>
      <div class="btn-group justify-end"><button type="button" class="btn-secondary" onclick="closeModal('genericModal')">Batal</button><button type="submit" class="btn-primary">Simpan</button></div>
    </form>`;
  openModal('genericModal');
}

function submitInterviewModal(e) {
  e.preventDefault();
  const obj = { id: uid('int'), category: document.getElementById('inCat').value, question: document.getElementById('inQ').value.trim(), answerId: document.getElementById('inId').value.trim(), answerEn: document.getElementById('inEn').value.trim(), tags: document.getElementById('inTags').value.trim() };
  AppState.data.interviewBank.unshift(obj);
  persistLocalCache(); closeModal('genericModal'); renderInterviewBank(); showToast('Kartu ditambahkan!', 'success');
  callGas('saveRecord', [AppState.sessionToken, 'InterviewBank', obj]);
}

// ============================================================================
// 15. LAPORAN, SORT, PAGINASI & EKSPOR CSV/EXCEL/PDF
// ============================================================================

function getReportRows() {
  const q = (document.getElementById('repSearch').value || '').trim().toLowerCase();
  const st = document.getElementById('repStatus').value;
  const pt = document.getElementById('repPortal').value;
  let rows = (AppState.data.jobs || []).filter(j => {
    if (st !== 'ALL' && j.status !== st) return false;
    if (pt !== 'ALL' && j.sourcePortal !== pt) return false;
    if (q && ![j.company, j.position, j.location].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  const { key, dir } = AppState.reportSort;
  rows.sort((a, b) => {
    const va = key === 'matchScore' ? (Number(a[key]) || 0) : String(a[key] || '');
    const vb = key === 'matchScore' ? (Number(b[key]) || 0) : String(b[key] || '');
    if (va < vb) return dir === 'asc' ? -1 : 1;
    if (va > vb) return dir === 'asc' ? 1 : -1;
    return 0;
  });
  return rows;
}

function sortReport(key) {
  if (AppState.reportSort.key === key) AppState.reportSort.dir = AppState.reportSort.dir === 'asc' ? 'desc' : 'asc';
  else AppState.reportSort = { key, dir: 'asc' };
  renderReport();
}

function renderReport() {
  const rows = getReportRows();
  const funnelColors = { Wishlist: '#8E91A6', Applied: '#5FD0D6', 'Screening HR': '#FFD93D', 'Interview User': '#5B4BE5', Offering: '#22C55E', 'Rejected/Archived': '#DC2626' };
  const maxS = Math.max(1, ...JOB_STATUSES.map(s => rows.filter(r => r.status === s.id).length));
  document.getElementById('repFunnelChart').innerHTML = JOB_STATUSES.map(s => {
    const c = rows.filter(r => r.status === s.id).length;
    return `<div class="funnel-row"><div class="funnel-label"><span>${esc(s.id)}</span><span>${c}</span></div>
      <div class="funnel-track"><div class="funnel-fill" style="width:${Math.round((c / maxS) * 100)}%;background:${funnelColors[s.id]};"></div></div></div>`;
  }).join('');

  const portalMap = {};
  rows.forEach(r => { const k = r.sourcePortal || 'Lainnya'; portalMap[k] = (portalMap[k] || 0) + 1; });
  const pEntries = Object.entries(portalMap).sort((a, b) => b[1] - a[1]);
  const maxP = Math.max(1, ...pEntries.map(e => e[1]));
  document.getElementById('repPortalChart').innerHTML = pEntries.map(([name, c]) => `
    <div class="funnel-row"><div class="funnel-label"><span>${esc(name)}</span><span>${c}</span></div>
      <div class="funnel-track"><div class="funnel-fill" style="width:${Math.round((c / maxP) * 100)}%;background:var(--primary);"></div></div></div>`).join('') || `<div class="caption-muted">Belum ada data.</div>`;

  const totalPages = Math.max(1, Math.ceil(rows.length / AppState.reportPageSize));
  if (AppState.reportPage > totalPages) AppState.reportPage = totalPages;
  const start = (AppState.reportPage - 1) * AppState.reportPageSize;
  const slice = rows.slice(start, start + AppState.reportPageSize);

  document.getElementById('reportTableBody').innerHTML = slice.map(r => {
    const col = JOB_STATUSES.find(s => s.id === r.status) || JOB_STATUSES[0];
    return `<tr><td><strong>${esc(r.company)}</strong></td><td>${esc(r.position)}</td><td>${esc(r.sourcePortal)}</td><td><span class="status-chip ${col.chip}">${esc(r.status)}</span></td><td>${Number(r.matchScore) || 0}%</td><td>${esc(formatShortDate(r.appliedAt))}</td></tr>`;
  }).join('') || `<tr><td colspan="6" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>`;

  document.getElementById('reportPagination').innerHTML = `
    <span>Menampilkan ${slice.length} dari ${rows.length} lamaran</span>
    <div class="btn-group">
      <button type="button" class="btn-secondary btn-xs" ${AppState.reportPage <= 1 ? 'disabled' : ''} onclick="AppState.reportPage--; renderReport();">Prev</button>
      <span>Hal ${AppState.reportPage}/${totalPages}</span>
      <button type="button" class="btn-secondary btn-xs" ${AppState.reportPage >= totalPages ? 'disabled' : ''} onclick="AppState.reportPage++; renderReport();">Next</button>
    </div>`;
}

function downloadCsv(filename, headers, rows) {
  const escCsv = v => `"${String(v === undefined || v === null ? '' : v).replace(/"/g, '""')}"`;
  const csv = [headers.map(escCsv).join(',')].concat(rows.map(r => r.map(escCsv).join(','))).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('Berkas ' + filename + ' diunduh!', 'success');
}

function exportTrackerCsv() {
  const rows = getFilteredJobs().map(j => [j.company, j.position, j.location, j.sourcePortal, j.status, j.matchScore, j.salaryRange, j.appliedAt, j.url]);
  downloadCsv('Tracker_Lamaran_MyCareer.csv', ['Perusahaan','Posisi','Lokasi','Portal','Status','Skor','Gaji','Tanggal Lamar','URL'], rows);
}

function exportReportFiltered() {
  const rows = getReportRows().map(j => [j.company, j.position, j.sourcePortal, j.status, j.matchScore, j.appliedAt]);
  downloadCsv('Laporan_MyCareer.csv', ['Perusahaan','Posisi','Portal','Status','Skor','Tanggal Lamar'], rows);
}

function printSectionAsPdf() {
  window.print();
}

// ============================================================================
// 16. PENGATURAN, GEMINI, DRIVE, BACKUP & MIGRASI SPREADSHEET
// ============================================================================

function renderSettings() {
  const cfg = AppState.data.config || {};
  document.getElementById('cfgBpjsKesCap').value = cfg.BPJS_KES_CAP || 12000000;
  document.getElementById('cfgBpjsJpCap').value = cfg.BPJS_JP_CAP || 10042300;
  document.getElementById('cfgBpjsKesRate').value = cfg.BPJS_KES_RATE || 1;
  document.getElementById('cfgJhtRate').value = cfg.BPJS_JHT_RATE || 2;
  document.getElementById('cfgJpRate').value = cfg.BPJS_JP_RATE || 1;
  document.getElementById('cfgTerOverride').value = cfg.TAX_TER_OVERRIDE || '';
  document.getElementById('dailyTriggerCheck').checked = cfg.DAILY_TRIGGER_ENABLED === 'true';
  const popCheck = document.getElementById('showProgressPopupCheck');
  if (popCheck) popCheck.checked = cfg.SHOW_PROGRESS_POPUP !== 'false';
  document.getElementById('lastBackupText').textContent = 'Backup terakhir: ' + (cfg.LAST_BACKUP_AT ? formatShortDate(cfg.LAST_BACKUP_AT) : 'Belum pernah');

  const sk = AppState.data.searchKeys || {};
  const setSkStatus = (id, info) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (info && info.configured) {
      el.className = 'status-chip chip-active';
      el.textContent = 'Aktif (' + (info.maskedKey || '••••') + ')';
    } else {
      el.className = 'status-chip chip-draft';
      el.textContent = 'Belum diatur';
    }
  };
  setSkStatus('serperKeyStatus', sk.serper);
  setSkStatus('tavilyKeyStatus', sk.tavily);

  const f = AppState.data.folders || {};
  const folderRows = [
    { name: 'MyCareer/Template', sub: 'Template CV & surat lamaran', url: f.template },
    { name: 'MyCareer/CV', sub: 'Hasil tailoring CV & portofolio', url: f.cv },
    { name: 'MyCareer/Foto', sub: 'Pas foto formal & aset profil', url: f.foto },
    { name: 'MyCareer/Backup', sub: 'Arsip cadangan otomatis', url: f.backup }
  ];
  document.getElementById('driveFoldersList').innerHTML = folderRows.map(fr => `
    <div class="folder-row">
      <div class="inline-ico-lg">
        ${ico('folder', 'text-primary')}
        <div><div class="strong-sm">${esc(fr.name)}</div><div class="caption-muted">${esc(fr.sub)}</div></div>
      </div>
      ${fr.url ? `<a href="${esc(fr.url)}" target="_blank" rel="noopener noreferrer" class="btn-secondary btn-xs">Buka ${ico('external', 'ico-xs')}</a>` : `<span class="caption-muted">Menunggu setup</span>`}
    </div>`).join('');

  // Pasang komponen Setup API AI multi-penyedia (sekali per sesi)
  const panelAi = document.getElementById('panelAi');
  if (panelAi && typeof AiSetup !== 'undefined' && !window._aiSetupMounted && AppState.isUnlocked) {
    window._aiSetupMounted = true;
    AiSetup.pasang(panelAi, {
      api: (aksi, data) => new Promise(resolve => {
        if (!IS_GAS) {
          resolve(mockAiDispatch(aksi, data));
          return;
        }
        window.MC_API.ai(aksi, data || {}).then(res => {
          if (res && !res.success && (String(res.message || '').indexOf('SESSION_EXPIRED') > -1 || (res.error && res.error.code === 'AUTH_REQUIRED'))) {
            handleSessionExpired();
            return;
          }
          resolve(res || { success: false, message: 'Respons kosong.' });
        }).catch(err => resolve({ success: false, message: (err && err.message) || String(err) }));
      }),
      toast: (pesan, jenis) => showToast(pesan, jenis === 'ok' ? 'success' : (jenis === 'bad' ? 'error' : jenis)),
      ikon: n => ({
        naik: ico('chevron-left', 'ico-xs'),
        turun: ico('chevron-right', 'ico-xs'),
        uji: ico('zap', 'ico-xs'),
        ubah: ico('edit', 'ico-xs'),
        hapus: ico('trash', 'ico-xs'),
        tambah: ico('plus', 'ico-xs'),
        muat: ico('refresh', 'ico-xs'),
        tautan: ico('external', 'ico-xs'),
        info: ico('alert', 'ico-sm')
      }[n] || ''),
      saatBerubah: () => { /* sinkron status ringan */ }
    });
  }
}

function mockAiDispatch(aksi, data) {
  if (!window._mockAiList) {
    window._mockAiList = [
      { id: 'AI-001', penyedia: 'Google Gemini', model: 'gemini-3.8-flash', urutan: 1, aktif: true, jenis: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta', preset: 'gemini', batas: 'Paket gratis AI Studio', punyaKunci: false, kunci: '', hariIni: 0, berhasil: 0, gagal: 0, rataMs: 0, errTerakhir: '', dingin: false, kunciUrl: 'https://aistudio.google.com/apikey' },
      { id: 'AI-002', penyedia: 'Groq', model: 'qwen/qwen3.8-27b', urutan: 2, aktif: true, jenis: 'openai', endpoint: 'https://api.groq.com/openai/v1', preset: 'groq', batas: 'Cek batas console.groq.com', punyaKunci: false, kunci: '', hariIni: 0, berhasil: 0, gagal: 0, rataMs: 0, errTerakhir: '', dingin: false, kunciUrl: 'https://console.groq.com/keys' },
      { id: 'AI-003', penyedia: 'OpenRouter', model: 'openrouter/free', urutan: 3, aktif: true, jenis: 'openai', endpoint: 'https://openrouter.ai/api/v1', preset: 'openrouter', batas: 'Model :free dibatasi per hari', punyaKunci: false, kunci: '', hariIni: 0, berhasil: 0, gagal: 0, rataMs: 0, errTerakhir: '', dingin: false, kunciUrl: 'https://openrouter.ai/settings/keys' },
      { id: 'AI-004', penyedia: 'Mistral', model: 'mistral-small-latest', urutan: 4, aktif: true, jenis: 'openai', endpoint: 'https://api.mistral.ai/v1', preset: 'mistral', batas: 'Cek batas console.mistral.ai', punyaKunci: false, kunci: '', hariIni: 0, berhasil: 0, gagal: 0, rataMs: 0, errTerakhir: '', dingin: false, kunciUrl: 'https://console.mistral.ai/api-keys' }
    ];
  }
  if (aksi === 'ai.list') return { success: true, data: window._mockAiList };
  if (aksi === 'ai.katalog') return { success: true, data: { kebutuhan: 'gambar', urutan: ['gemini', 'groq', 'openrouter', 'mistral'], preset: {
    gemini: { penyedia: 'Google Gemini', jenis: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta', batas: 'Paket gratis AI Studio', model: [{ id: 'gemini-3.8-flash', ket: 'Gemini 3.8 Flash (GA)', gambar: true }, { id: 'gemini-4-hydrogen', ket: 'Gemini 4 Hydrogen', gambar: true }, { id: 'gemini-3.5-flash-lite', ket: 'Gemini 3.5 Flash-Lite', gambar: true }] },
    groq: { penyedia: 'Groq', jenis: 'openai', endpoint: 'https://api.groq.com/openai/v1', batas: 'console.groq.com', model: [{ id: 'qwen/qwen3.8-27b', ket: 'Qwen 3.8 27B — teks + gambar', gambar: true }, { id: 'llama-3.3-70b-versatile', ket: 'Llama 3.3 70B — teks saja', gambar: false }] },
    openrouter: { penyedia: 'OpenRouter', jenis: 'openai', endpoint: 'https://openrouter.ai/api/v1', batas: 'openrouter.ai/models', model: [{ id: 'openrouter/free', ket: 'Router gratis otomatis', gambar: true, gratis: true }, { id: 'google/gemma-4-31b-it:free', ket: 'Gemma 4 31B gratis', gambar: true, gratis: true }] },
    mistral: { penyedia: 'Mistral', jenis: 'openai', endpoint: 'https://api.mistral.ai/v1', batas: 'console.mistral.ai', model: [{ id: 'mistral-small-latest', ket: 'Mistral Small 4 — teks + gambar', gambar: true }, { id: 'mistral-large-latest', ket: 'Mistral Large 4 — teks + gambar', gambar: true }] }
  } } };
  if (aksi === 'ai.model') return { success: true, data: { id: data.id, langsung: [], diambil: new Date().toISOString(), galat: '' } };
  if (aksi === 'ai.kunci') { const p = window._mockAiList.find(x => x.id === data.id); if (p) { p.punyaKunci = data.nilai !== '__HAPUS__'; p.kunci = p.punyaKunci ? data.nilai.slice(0, 4) + '••••••' + data.nilai.slice(-3) : ''; } return { success: true, data: { ada: p && p.punyaKunci, samar: p && p.kunci }, message: 'Kunci API disimpan (Pratinjau).' }; }
  if (aksi === 'ai.uji') return { success: true, data: { ms: 148 }, message: 'Tersambung (148 ms • Pratinjau).' };
  return { success: true, data: null, message: 'Disimpan (Pratinjau).' };
}

function saveSearchKey(provider, isDelete) {
  const inp = document.getElementById(provider + 'KeyInput');
  const val = isDelete ? '' : String((inp && inp.value) || '').trim();
  if (!isDelete && !val) { showToast('Tempel API key terlebih dahulu.', 'warn'); return; }
  if (!IS_GAS) {
    AppState.data.searchKeys = AppState.data.searchKeys || {};
    AppState.data.searchKeys[provider] = { configured: Boolean(val), maskedKey: val ? val.slice(0, 4) + '••••' + val.slice(-3) : '' };
    if (inp) inp.value = '';
    renderSettings();
    showToast(`Kunci ${provider.toUpperCase()} ${isDelete ? 'dihapus' : 'disimpan'} (Pratinjau).`, 'success');
    return;
  }
  callGas('saveSearchProviderKey', [AppState.sessionToken, provider, val], res => {
    AppState.data.searchKeys = AppState.data.searchKeys || {};
    AppState.data.searchKeys[provider] = res.data;
    if (inp) inp.value = '';
    renderSettings();
    showToast(res.message, 'success');
  });
}

function handleChangePin(e) {
  e.preventDefault();
  const oldP = document.getElementById('oldPinInput').value;
  const newP = document.getElementById('newPinInput').value;
  const conf = document.getElementById('confirmPinInput').value;
  if (newP !== conf) { showToast('Konfirmasi PIN baru tidak cocok.', 'error'); return; }
  if (!/^\d{6}$/.test(newP)) { showToast('PIN baru wajib 6 angka.', 'error'); return; }
  if (!IS_GAS) { e.target.reset(); showToast('PIN diperbarui (Mode Pratinjau).', 'success'); return; }
  callGas('changePin', [AppState.sessionToken, oldP, newP], () => {
    e.target.reset();
    showToast('PIN berhasil diperbarui!', 'success');
  });
}

function saveTaxConfig() {
  const pairs = {
    BPJS_KES_CAP: document.getElementById('cfgBpjsKesCap').value,
    BPJS_JP_CAP: document.getElementById('cfgBpjsJpCap').value,
    BPJS_KES_RATE: document.getElementById('cfgBpjsKesRate').value,
    BPJS_JHT_RATE: document.getElementById('cfgJhtRate').value,
    BPJS_JP_RATE: document.getElementById('cfgJpRate').value,
    TAX_TER_OVERRIDE: document.getElementById('cfgTerOverride').value
  };
  Object.assign(AppState.data.config, pairs);
  persistLocalCache();
  calculateSalarySim();
  showToast('Tarif pajak & BPJS berhasil disimpan!', 'success');
  callGas('saveConfigBatch', [AppState.sessionToken, pairs]);
}

function toggleTriggerSetting() {
  const enabled = document.getElementById('dailyTriggerCheck').checked;
  AppState.data.config.DAILY_TRIGGER_ENABLED = enabled ? 'true' : 'false';
  persistLocalCache();
  callGas('toggleDailyTrigger', [AppState.sessionToken, enabled], res => showToast(res.message, 'success'));
}

function runBackupNow() {
  if (!IS_GAS) {
    AppState.data.config.LAST_BACKUP_AT = new Date().toISOString();
    renderSettings();
    showToast('Backup simulasi selesai!', 'success');
    return;
  }
  callGas('backupToDrive', [AppState.sessionToken], res => {
    AppState.data.config.LAST_BACKUP_AT = new Date().toISOString();
    persistLocalCache();
    renderSettings();
    showToast(res.message, 'success');
  }, null, { label: 'Mencadangkan ke Google Drive...' });
}

function openMigrationModal() {
  AppState.lastMigPreviewReady = false;
  document.getElementById('btnExecMigration').disabled = true;
  document.getElementById('migPreviewResult').innerHTML = '';
  openModal('modalMigration');
}

function runMigrationPreview() {
  const url = document.getElementById('migSourceUrl').value.trim();
  const box = document.getElementById('migPreviewResult');
  if (!url) { showToast('Masukkan URL atau ID spreadsheet sumber.', 'warn'); return; }
  box.innerHTML = `<div class="skeleton" style="height:80px"></div>`;
  if (!IS_GAS) {
    setTimeout(() => {
      box.innerHTML = `<div class="api-status-box"><span>Simulasi dry-run aktif saat di-deploy di Google Apps Script.</span></div>`;
    }, 300);
    return;
  }
  callGas('previewMigration', [AppState.sessionToken, url], res => {
    const report = res.data.report || [];
    AppState.lastMigPreviewReady = true;
    document.getElementById('btnExecMigration').disabled = false;
    box.innerHTML = `
      <div class="strong-sm mb-md">Sumber: ${esc(res.data.sourceName)} (Dry-Run)</div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Tab</th><th>Baru</th><th>Perbarui</th><th>Lewati</th></tr></thead>
      <tbody>${report.map(r => `<tr><td>${esc(r.sheet)}</td><td>${r.inserted}</td><td>${r.updated}</td><td>${r.skipped}</td></tr>`).join('')}</tbody></table></div>`;
  });
}

function runMigrationExecute() {
  const url = document.getElementById('migSourceUrl').value.trim();
  if (!url || !AppState.lastMigPreviewReady) return;
  callGas('executeMigration', [AppState.sessionToken, url, []], res => {
    showToast(res.message, 'success');
    closeModal('modalMigration');
    callGas('getBootstrapData', [AppState.sessionToken], bRes => {
      AppState.data = bRes.data;
      persistLocalCache();
      renderAll();
    });
  }, null, { label: 'Menjalankan delta-sync...' });
}

// ============================================================================
// 17. BOOTSTRAP & KOMPONEN AiSetup (skill: setup-ai-api)
// ============================================================================

(function (global) {
  'use strict';
  const GAYA_AIS = `
.ais{--ais-card:var(--surface,#FFFFFF);--ais-sub:var(--surface-subtle,#F9F8FF);--ais-ink:var(--text-primary,#0E1230);--ais-mut:var(--text-secondary,#62657A);--ais-line:var(--line,#ECEDF3);
 --ais-acc:var(--primary,#5B4BE5);--ais-acc-soft:var(--primary-soft,#EDECFF);--ais-ok:var(--teal,#5FD0D6);--ais-ok-ink:var(--chip-active-text,#166534);--ais-ok-soft:var(--chip-active-bg,#DCFCE7);
 --ais-bad-ink:var(--chip-rejected-text,#991B1B);--ais-bad-soft:var(--chip-rejected-bg,#FEE2E2);--ais-warn-ink:var(--chip-waiting-text,#854D0E);--ais-warn-soft:var(--chip-waiting-bg,#FEF9C3);
 --ais-blue-ink:#0369A1;--ais-blue-soft:var(--soft-blue,#E6F7FD);--ais-r:var(--radius-card,14px);--ais-sh:var(--shadow-sm,0 2px 8px rgba(14,18,48,.04));
 color:var(--ais-ink);font:inherit;display:grid;gap:14px}
[data-theme="dark"] .ais{--ais-blue-ink:#7DD3FC}
.ais *{box-sizing:border-box;min-width:0}
.ais-info{display:flex;gap:12px;padding:13px 15px;border-radius:12px;background:var(--ais-blue-soft);color:var(--ais-blue-ink);font-size:12.5px;line-height:1.5}
.ais-info b{display:block;margin-bottom:2px}.ais-info p{margin:0}
.ais-card{background:var(--ais-card);border:1px solid var(--ais-line);border-radius:var(--ais-r);box-shadow:var(--ais-sh);padding:16px;display:grid;grid-template-columns:auto minmax(0,1fr) minmax(230px,285px);gap:14px;align-items:start}
.ais-card.mati{opacity:.72}
.ais-urut{display:grid;gap:6px}
.ais-urut .ico{transform:rotate(90deg)}
.ais-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 13px;border-radius:10px;border:1px solid var(--ais-line);background:var(--ais-card);color:var(--ais-ink);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;text-decoration:none}
.ais-btn:hover:not(:disabled){border-color:var(--ais-acc)}.ais-btn:disabled{opacity:.4;cursor:not-allowed}
.ais-btn.gelap{background:var(--ais-acc);border-color:var(--ais-acc);color:#fff}.ais-btn.bahaya{color:var(--ais-bad-ink);border-color:var(--ais-bad-soft);background:var(--ais-bad-soft)}
.ais-btn.ikon{width:36px;padding:0}.ais-btn.kecil{height:32px;padding:0 10px;font-size:12px}.ais-btn.ikon.kecil{width:32px}
.ais-baris{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.ais-nama{font-size:15.5px;font-weight:700}
.ais-chip{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:6px;font-size:11px;font-weight:600;background:var(--ais-sub);color:var(--ais-mut);white-space:nowrap}
.ais-chip.gelap{background:var(--ais-acc);color:#fff}.ais-chip.ok{background:var(--ais-ok-soft);color:var(--ais-ok-ink)}.ais-chip.bad{background:var(--ais-bad-soft);color:var(--ais-bad-ink)}.ais-chip.warn{background:var(--ais-warn-soft);color:var(--ais-warn-ink)}
.ais-model{margin-top:10px;display:grid;gap:6px}
.ais-label{font-size:12px;font-weight:600;color:var(--ais-mut)}
.ais-pilih{display:flex;gap:8px;align-items:center}
.ais-select,.ais-input{width:100%;height:38px;border-radius:10px;border:1px solid var(--ais-line);background:var(--ais-card);color:var(--ais-ink);font:inherit;font-size:12.5px;padding:0 11px;outline:none}
.ais-select{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.ais-select:focus,.ais-input:focus{border-color:var(--ais-acc);box-shadow:0 0 0 3px var(--ais-acc-soft)}
.ais-input.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.ais-ket{font-size:11.5px;color:var(--ais-mut);line-height:1.45}.ais-ket.ok{color:var(--ais-ok-ink)}.ais-ket.bad{color:var(--ais-bad-ink)}
.ais-stat{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:10px;font-size:11.5px;color:var(--ais-mut)}.ais-stat b{color:var(--ais-ink)}
.ais-err{font-size:11.5px;color:var(--ais-bad-ink);margin-top:4px;overflow-wrap:anywhere}
.ais-sisi{display:grid;gap:8px}
.ais-tautan{font-size:12px;color:var(--ais-acc);text-decoration:none;font-weight:600}.ais-tautan:hover{text-decoration:underline}
.ais-switch{position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0}.ais-switch input{opacity:0;width:0;height:0}
.ais-switch span{position:absolute;inset:0;background:var(--ais-line);border-radius:99px;transition:.2s;cursor:pointer}
.ais-switch span:before{content:'';position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.2)}
.ais-switch input:checked+span{background:var(--ais-acc)}.ais-switch input:checked+span:before{transform:translateX(20px)}
.ais-grow{flex:1}.ais-kaki{display:flex;justify-content:flex-end}
.ais-form{display:grid;gap:12px}.ais-field{display:grid;gap:5px}
.ais-lapis{position:fixed;inset:0;background:rgba(14,18,48,.45);display:flex;align-items:center;justify-content:center;padding:16px;z-index:9999}
.ais-modal{background:var(--ais-card);border:1px solid var(--ais-line);border-radius:18px;box-shadow:var(--shadow-lg);width:min(520px,100%);max-height:90vh;overflow:auto;padding:20px;display:grid;gap:14px}
.ais-modal h3{margin:0;font-size:17px}.ais-modal .ais-aksi{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
@media (max-width:960px){.ais-card{grid-template-columns:auto minmax(0,1fr)}.ais-sisi{grid-column:1/-1}}
@media (max-width:520px){.ais-card{grid-template-columns:minmax(0,1fr)}.ais-urut{display:flex;order:-1}}
`;
  const escA = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const IKON_A = { naik: '↑', turun: '↓', uji: '⚡', ubah: '✎', hapus: '🗑', tambah: '+', muat: '↻', tautan: '↗', info: 'ℹ' };
  const jamA = iso => { try { return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };

  function pasangCss() {
    if (document.getElementById('ais-css')) return;
    const s = document.createElement('style'); s.id = 'ais-css'; s.textContent = GAYA_AIS; document.head.appendChild(s);
  }
  function panelBawaan({ judul, isi, kaki }) {
    const lapis = document.createElement('div'); lapis.className = 'ais-lapis ais';
    lapis.innerHTML = `<div class="ais-modal" role="dialog" aria-modal="true"><div class="ais-baris"><h3 class="ais-grow">${escA(judul)}</h3><button class="ais-btn ikon kecil" data-x aria-label="Tutup">✕</button></div><div data-isi>${isi}</div><div class="ais-aksi">${kaki || ''}</div></div>`;
    document.body.appendChild(lapis);
    const tutup = () => lapis.remove();
    lapis.addEventListener('click', e => { if (e.target === lapis || e.target.closest('[data-x]')) tutup(); });
    return { el: lapis, tutup };
  }
  function konfirmasiBawaan(html, op) {
    return new Promise(res => {
      const p = panelBawaan({ judul: (op && op.judul) || 'Konfirmasi', isi: `<div style="font-size:13.5px;line-height:1.5">${html}</div>`,
        kaki: `<button class="ais-btn" data-t>Batal</button><button class="ais-btn ${op && op.bahaya ? 'bahaya' : 'gelap'}" data-y>${escA((op && op.ok) || 'Ya')}</button>` });
      p.el.querySelector('[data-t]').onclick = () => { p.tutup(); res(false); };
      p.el.querySelector('[data-y]').onclick = () => { p.tutup(); res(true); };
    });
  }

  function pasang(el, opsi) {
    pasangCss();
    const o = Object.assign({ toast: (m, k) => showToast(m, k), konfirmasi: konfirmasiBawaan, panel: panelBawaan, ikon: n => IKON_A[n] || '', saatBerubah: () => {} }, opsi || {});
    if (!o.simpanKunci) o.simpanKunci = (id, nilai) => o.api('ai.kunci', { id, nilai });
    const hasil = (r, okPesan) => { o.toast(r && r.success ? (r.message || okPesan || 'Tersimpan.') : ((r && r.message) || 'Gagal.'), r && r.success ? 'ok' : 'bad'); return !!(r && r.success); };
    const sibuk = async (btn, fn) => { const h = btn.innerHTML; btn.disabled = true; btn.innerHTML = '…'; try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = h; } };
    let list = [], kat = { preset: {}, urutan: [], kebutuhan: 'gambar' }; const MODEL = {}, CARI = {};
    el.classList.add('ais');

    async function muat() {
      el.innerHTML = '<div class="ais-ket">Memuat penyedia AI…</div>';
      const [a, b] = await Promise.all([o.api('ai.list', {}), o.api('ai.katalog', {})]);
      if (!a.success) { el.innerHTML = `<div class="ais-err">${escA(a.message)}</div>`; return; }
      list = a.data || []; if (b.success && b.data) kat = b.data;
      gambar();
      list.forEach(p => { if (!MODEL[p.id] && (p.punyaKunci || p.preset === 'openrouter')) muatModel(p, false); });
    }
    const p_ = id => list.find(x => x.id === id);
    const rek = p => ((kat.preset[p.preset] || {}).model || []);
    const tanda = x => (x.gambar === true ? (x.tebak ? ' · 📷?' : ' · 📷') : x.gambar === false ? ' · teks saja' : '') + (x.gratis ? ' · gratis' : '') + (x.usang ? ' · usang' : '');
    const label = x => x.id + (x.ket ? ' — ' + x.ket : x.nama ? ' — ' + x.nama : '') + tanda(x);
    const opt = (x, cur, nonaktif) => `<option value="${escA(x.id)}" ${x.id === cur ? 'selected' : ''} ${nonaktif && x.id !== cur ? 'disabled' : ''}>${escA(label(x))}</option>`;

    function opsiModel(p) {
      const m = MODEL[p.id] || {}, r = rek(p), ids = new Set(r.map(x => x.id)), butuhGambar = kat.kebutuhan === 'gambar';
      const q = (CARI[p.id] || '').toLowerCase(), cocok = x => !q || (x.id + ' ' + (x.nama || '')).toLowerCase().indexOf(q) > -1 || x.id === p.model;
      const semua = (m.langsung || []).filter(x => !ids.has(x.id)).filter(cocok);
      let h = '';
      if (!r.concat(m.langsung || []).some(x => x.id === p.model)) h += `<optgroup label="Dipakai sekarang"><option value="${escA(p.model)}" selected>${escA(p.model)}</option></optgroup>`;
      if (r.length) h += `<optgroup label="Rekomendasi">${r.map(x => opt(x, p.model, butuhGambar && x.gambar === false)).join('')}</optgroup>`;
      if (butuhGambar) {
        const g = semua.filter(x => x.gambar === true), t = semua.filter(x => x.gambar == null), n = semua.filter(x => x.gambar === false);
        if (g.length) h += `<optgroup label="Bisa membaca gambar · ${g.length} model">${g.map(x => opt(x, p.model)).join('')}</optgroup>`;
        if (t.length) h += `<optgroup label="Belum pasti bisa membaca gambar · ${t.length}">${t.map(x => opt(x, p.model)).join('')}</optgroup>`;
        if (n.length) h += `<optgroup label="Teks saja — tidak cocok · ${n.length}">${n.map(x => opt(x, p.model, true)).join('')}</optgroup>`;
      } else if (semua.length) h += `<optgroup label="Semua model · ${semua.length}">${semua.map(x => opt(x, p.model)).join('')}</optgroup>`;
      return h + '<optgroup label="Lainnya"><option value="__lain__">Ketik ID model lain…</option></optgroup>';
    }
    function ketModel(p) {
      const m = MODEL[p.id] || {};
      if (m.status) return `<span class="${m.status.k}">${escA(m.status.t)}</span>`;
      if (m.memuat) return 'Memuat daftar model dari ' + escA(p.penyedia) + '…';
      if (m.galat) return `<span class="bad">${escA(m.galat)}</span> · menampilkan rekomendasi.`;
      if (m.langsung && m.langsung.length) return `${m.langsung.length} model dari ${escA(p.penyedia)} · diperbarui ${escA(jamA(m.diambil))}.`;
      return p.punyaKunci || p.preset === 'openrouter' ? 'Rekomendasi ditampilkan. Tekan tombol muat ulang untuk daftar API lengkap.' : 'Simpan kunci API untuk memuat semua model penyedia.';
    }
    function kartu(p, i) {
      const m = MODEL[p.id] || {};
      return `<div class="ais-card ${p.aktif ? '' : 'mati'}" data-kartu="${escA(p.id)}">
        <div class="ais-urut"><button type="button" class="ais-btn ikon kecil" data-naik="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Naikkan prioritas">${o.ikon('naik')}</button><button type="button" class="ais-btn ikon kecil" data-turun="${i}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Turunkan prioritas">${o.ikon('turun')}</button></div>
        <div>
          <div class="ais-baris"><span class="ais-chip gelap">#${i + 1}</span><span class="ais-nama">${escA(p.penyedia)}</span>${p.dingin ? '<span class="ais-chip warn">jeda kuota</span>' : ''}${p.punyaKunci ? '<span class="ais-chip ok">kunci tersimpan</span>' : '<span class="ais-chip bad">kunci belum diisi</span>'}${p.aktif ? '' : '<span class="ais-chip">nonaktif</span>'}</div>
          <div class="ais-model"><label class="ais-label" for="aisM-${escA(p.id)}">Model AI · ${escA(p.jenis === 'gemini' ? 'Gemini API' : 'OpenAI-compatible')}</label>
            ${(m.langsung || []).length > 25 ? `<input class="ais-input" data-cari="${escA(p.id)}" placeholder="Cari model (mis. vision, free, flash)…" value="${escA(CARI[p.id] || '')}">` : ''}
            <div class="ais-pilih"><select class="ais-select" id="aisM-${escA(p.id)}" data-model="${escA(p.id)}">${opsiModel(p)}</select><button type="button" class="ais-btn ikon" data-muat="${escA(p.id)}" title="Muat ulang daftar model" aria-label="Muat ulang daftar model">${o.ikon('muat')}</button></div>
            <div class="ais-baris" data-lain="${escA(p.id)}" hidden><input class="ais-input mono ais-grow" placeholder="ID model persis, mis. ${escA((rek(p)[0] || { id: 'nama-model' }).id)}"><button type="button" class="ais-btn kecil gelap" data-pakai="${escA(p.id)}">Pakai</button></div>
            <div class="ais-ket" data-ket="${escA(p.id)}">${ketModel(p)}</div></div>
          <div class="ais-stat"><span>Hari ini: <b>${p.hariIni || 0}</b></span><span>Berhasil: ${p.berhasil || 0}</span><span>Gagal: ${p.gagal || 0}</span><span>Rata-rata: ${p.rataMs ? (p.rataMs / 1000).toFixed(1) + ' dtk' : '-'}</span></div>
          ${p.errTerakhir ? `<div class="ais-err">${escA(p.errTerakhir)}</div>` : ''}${p.batas ? `<div class="ais-ket" style="margin-top:4px">${escA(p.batas)}</div>` : ''}
        </div>
        <div class="ais-sisi">
          <div class="ais-baris" style="flex-wrap:nowrap"><input class="ais-input" type="password" data-kunci="${escA(p.id)}" placeholder="${p.punyaKunci ? escA(p.kunci) + ' (isi untuk ganti)' : 'Tempel kunci API'}" autocomplete="off"><button type="button" class="ais-btn kecil gelap" data-simpankunci="${escA(p.id)}">Simpan</button></div>
          ${p.kunciUrl ? `<a class="ais-tautan" href="${escA(p.kunciUrl)}" target="_blank" rel="noopener noreferrer">Dapatkan kunci API ${escA(p.penyedia)} ${o.ikon('tautan')}</a>` : ''}
          <div class="ais-baris"><span class="ais-ket ais-grow">Aktif</span><label class="ais-switch"><input type="checkbox" data-aktif="${escA(p.id)}" ${p.aktif ? 'checked' : ''}><span></span></label><button type="button" class="ais-btn kecil" data-uji="${escA(p.id)}">${o.ikon('uji')} Uji</button><button type="button" class="ais-btn ikon kecil" data-ubah="${escA(p.id)}" aria-label="Ubah penyedia">${o.ikon('ubah')}</button></div>
        </div></div>`;
    }
    function gambar() {
      el.innerHTML = `<div class="ais-info"><span>${o.ikon('info')}</span><div><b>Failover otomatis antarpenyedia</b><p>Sistem mencoba penyedia aktif sesuai urutan. Bila gagal atau kuota habis (jeda 10 menit), otomatis pindah ke berikutnya. Tanda 📷 = bisa membaca gambar/poster lowongan. Kunci API disimpan aman di Script Properties.</p></div></div>
        <div style="display:grid;gap:12px">${list.map(kartu).join('')}</div>
        <div class="ais-kaki"><button type="button" class="ais-btn" data-tambah>${o.ikon('tambah')} Tambah penyedia</button></div>`;
    }
    function gambarKartu(id) {
      const i = list.findIndex(x => x.id === id), lama = el.querySelector(`[data-kartu="${CSS.escape(id)}"]`);
      if (i < 0 || !lama) return;
      const t = document.createElement('div'); t.innerHTML = kartu(list[i], i); lama.replaceWith(t.firstElementChild);
    }
    function setKet(id, t, k) { (MODEL[id] = MODEL[id] || {}).status = t ? { t, k: k || '' } : null; const e = el.querySelector(`[data-ket="${CSS.escape(id)}"]`); if (e) e.innerHTML = ketModel(p_(id)); }

    async function muatModel(p, segar) {
      MODEL[p.id] = Object.assign(MODEL[p.id] || {}, { memuat: true, status: null }); gambarKartu(p.id);
      const r = await o.api('ai.model', { id: p.id, muat: true, segar: !!segar });
      const m = MODEL[p.id]; m.memuat = false;
      if (r.success) { m.langsung = r.data.langsung || m.langsung || null; m.diambil = r.data.diambil || m.diambil; m.galat = r.data.galat || ''; }
      else m.galat = r.message;
      gambarKartu(p.id);
      if (segar && r.success && !m.galat && (m.langsung || []).length) o.toast((m.langsung || []).length + ' model dimuat dari ' + p.penyedia + '.', 'ok');
    }
    async function gantiModel(p, model) {
      const lama = p.model; setKet(p.id, 'Menyimpan ' + model + '…');
      const r = await o.api('ai.simpan', { id: p.id, hanyaModel: true, model });
      if (!r.success) { setKet(p.id, ''); o.toast(r.message || 'Gagal menyimpan model.', 'bad'); gambarKartu(p.id); return; }
      p.model = model; gambarKartu(p.id); o.saatBerubah();
      if (!p.punyaKunci) { setKet(p.id, 'Model disimpan: ' + model + '. Isi kunci API lalu tekan Uji.', 'ok'); return; }
      setKet(p.id, 'Model disimpan. Menguji ' + model + '…');
      const u = await o.api('ai.uji', { id: p.id });
      setKet(p.id, u.success ? '✓ ' + u.message : '✗ ' + u.message + (lama !== model ? ' Model sebelumnya: ' + lama + '.' : ''), u.success ? 'ok' : 'bad');
    }
    const cariInfo = (p, id) => rek(p).concat((MODEL[p.id] || {}).langsung || []).find(x => x.id === id);

    el.onclick = async e => {
      const n = e.target.closest('[data-naik]'), t = e.target.closest('[data-turun]');
      if (n || t) {
        const i = +(n || t).dataset[n ? 'naik' : 'turun'], j = n ? i - 1 : i + 1; [list[i], list[j]] = [list[j], list[i]]; gambar();
        hasil(await o.api('ai.simpan', { urutanIds: list.map(x => x.id) })); o.saatBerubah(); return;
      }
      const sk = e.target.closest('[data-simpankunci]');
      if (sk) {
        const id = sk.dataset.simpankunci, inp = el.querySelector(`[data-kunci="${CSS.escape(id)}"]`), v = inp.value.trim();
        if (!v) { o.toast('Tempel kunci API dulu.', 'warn'); inp.focus(); return; }
        const r = await sibuk(sk, () => o.simpanKunci(id, v)); inp.value = '';
        if (hasil(r, 'Kunci API tersimpan.')) { const p = p_(id); p.punyaKunci = true; p.kunci = (r.data && (r.data.samar || r.data.tersamar)) || '••••'; gambarKartu(id); muatModel(p, true); o.saatBerubah(); }
        return;
      }
      const mu = e.target.closest('[data-muat]'); if (mu) { const p = p_(mu.dataset.muat); if (!p.punyaKunci && p.preset !== 'openrouter') { o.toast('Simpan kunci API ' + p.penyedia + ' dulu.', 'warn'); return; } muatModel(p, true); return; }
      const pk = e.target.closest('[data-pakai]');
      if (pk) { const id = pk.dataset.pakai, v = el.querySelector(`[data-lain="${CSS.escape(id)}"] input`).value.trim(); if (!v) return; gantiModel(p_(id), v); return; }
      const u = e.target.closest('[data-uji]');
      if (u) { const id = u.dataset.uji, r = await sibuk(u, () => o.api('ai.uji', { id })); setKet(id, (r.success ? '✓ ' : '✗ ') + r.message, r.success ? 'ok' : 'bad'); hasil(r); return; }
      const ub = e.target.closest('[data-ubah]'); if (ub) { formulir(p_(ub.dataset.ubah)); return; }
      if (e.target.closest('[data-tambah]')) formulir(null);
    };
    el.onchange = async e => {
      const s = e.target.closest('[data-model]');
      if (s) {
        const p = p_(s.dataset.model), v = s.value;
        if (v === '__lain__') { s.value = p.model; const row = el.querySelector(`[data-lain="${CSS.escape(p.id)}"]`); row.hidden = false; row.querySelector('input').focus(); return; }
        if (v === p.model) return;
        const info = cariInfo(p, v);
        if (kat.kebutuhan === 'gambar' && info && info.gambar == null && !(await o.konfirmasi(`Belum pasti <b>${escA(v)}</b> bisa membaca gambar. Tetap pakai lalu uji?`, { ok: 'Pakai & uji' }))) { s.value = p.model; return; }
        gantiModel(p, v); return;
      }
      const a = e.target.closest('[data-aktif]');
      if (a) {
        const p = p_(a.dataset.aktif);
        const r = await o.api('ai.simpan', { id: p.id, penyedia: p.penyedia, model: p.model, endpoint: p.endpoint, jenis: p.jenis, batas: p.batas, aktif: a.checked });
        if (hasil(r)) { p.aktif = a.checked; gambarKartu(p.id); o.saatBerubah(); } else a.checked = !a.checked;
      }
    };
    el.oninput = e => {
      const c = e.target.closest('[data-cari]'); if (!c) return;
      CARI[c.dataset.cari] = c.value; clearTimeout(c._t);
      c._t = setTimeout(() => { const s = el.querySelector(`[data-model="${CSS.escape(c.dataset.cari)}"]`); if (s) s.innerHTML = opsiModel(p_(c.dataset.cari)); }, 150);
    };

    function formulir(p) {
      const baru = !p, pilihan = kat.urutan.map(k => [k, kat.preset[k].penyedia]).concat([['lain', 'Lainnya (OpenAI-compatible)']]);
      p = p || { preset: kat.urutan.find(k => !list.some(x => x.preset === k)) || 'lain', jenis: 'openai', aktif: true };
      const pre = kat.preset[p.preset] || null;
      const v = { penyedia: p.penyedia || (pre && pre.penyedia) || '', jenis: p.jenis || (pre && pre.jenis) || 'openai', endpoint: p.endpoint || (pre && pre.endpoint) || '', model: p.model || (pre && pre.model[0].id) || '', batas: p.batas || (pre && pre.batas) || '' };
      const pan = o.panel({ judul: baru ? 'Tambah penyedia AI' : 'Ubah ' + p.penyedia, isi: `<form class="ais-form ais" data-form>
        <div class="ais-field"><label class="ais-label">Penyedia</label><select class="ais-select" name="preset" style="font-family:inherit">${pilihan.map(x => `<option value="${x[0]}" ${x[0] === p.preset ? 'selected' : ''}>${escA(x[1])}</option>`).join('')}</select></div>
        <div class="ais-field"><label class="ais-label">Nama tampilan</label><input class="ais-input" name="penyedia" value="${escA(v.penyedia)}" placeholder="mis. Together AI"></div>
        <div class="ais-field"><label class="ais-label">Jenis API</label><select class="ais-select" name="jenis" style="font-family:inherit"><option value="openai" ${v.jenis === 'openai' ? 'selected' : ''}>OpenAI-compatible (/chat/completions)</option><option value="gemini" ${v.jenis === 'gemini' ? 'selected' : ''}>Google Gemini (generateContent)</option></select></div>
        <div class="ais-field"><label class="ais-label">Endpoint dasar</label><input class="ais-input mono" name="endpoint" value="${escA(v.endpoint)}" placeholder="https://api.contoh.com/v1"></div>
        <div class="ais-field"><label class="ais-label">Model</label><select class="ais-select" name="modelPilih"></select><input class="ais-input mono" name="model" value="${escA(v.model)}" placeholder="ID model" hidden></div>
        <div class="ais-field"><label class="ais-label">Catatan batas harian</label><input class="ais-input" name="batas" value="${escA(v.batas)}"></div></form>`,
        kaki: `${baru ? '' : `<button class="ais-btn bahaya" type="button" data-hapus>${o.ikon('hapus')} Hapus</button><span class="ais-grow"></span>`}<button class="ais-btn gelap" type="button" data-simpan>Simpan</button>` });
      const f = pan.el.querySelector('[data-form]');
      const isiModel = (k, cur) => {
        const r = (kat.preset[k] || { model: [] }).model, s = f.modelPilih, ada = r.some(x => x.id === cur);
        s.innerHTML = (cur && !ada ? `<option value="${escA(cur)}" selected>${escA(cur)}</option>` : '') + r.map(x => opt(x, cur || r[0].id, kat.kebutuhan === 'gambar' && x.gambar === false)).join('') + '<option value="__lain__">Ketik ID model lain…</option>';
        f.model.hidden = s.value !== '__lain__' && r.length > 0; if (!r.length) { s.hidden = true; f.model.hidden = false; } else s.hidden = false;
        if (s.value !== '__lain__') f.model.value = s.value;
      };
      isiModel(p.preset, v.model);
      f.preset.onchange = () => {
        const k = f.preset.value, q = kat.preset[k];
        if (q) { f.penyedia.value = q.penyedia; f.jenis.value = q.jenis; f.endpoint.value = q.endpoint; f.batas.value = q.batas; isiModel(k, q.model[0].id); }
        else { f.penyedia.value = ''; f.endpoint.value = ''; f.jenis.value = 'openai'; f.batas.value = ''; isiModel(k, ''); f.model.value = ''; }
      };
      f.modelPilih.onchange = () => { const x = f.modelPilih.value; f.model.hidden = x !== '__lain__'; if (x !== '__lain__') f.model.value = x; else { f.model.value = ''; f.model.focus(); } };
      pan.el.querySelector('[data-simpan]').onclick = async ev => {
        const d = { id: p.id || '', preset: f.preset.value, penyedia: f.penyedia.value.trim(), jenis: f.jenis.value, endpoint: f.endpoint.value.trim(), model: f.model.value.trim(), batas: f.batas.value.trim(), aktif: p.aktif !== false };
        const r = await sibuk(ev.currentTarget, () => o.api('ai.simpan', d));
        if (hasil(r)) { pan.tutup(); if (p.id) delete MODEL[p.id]; o.saatBerubah(); muat(); }
      };
      const h = pan.el.querySelector('[data-hapus]');
      if (h) h.onclick = async () => { if (await o.konfirmasi('Hapus penyedia <b>' + escA(p.penyedia) + '</b> beserta kunci API-nya?', { bahaya: true, ok: 'Hapus' }) && hasil(await o.api('ai.hapus', { id: p.id }))) { pan.tutup(); delete MODEL[p.id]; o.saatBerubah(); muat(); } };
    }
    muat();
    return { muatUlang: muat };
  }
  global.AiSetup = { pasang, versi: '1.0.0' };
})(window);

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  bindIdleWatchers();
  initPinScreen();
});
