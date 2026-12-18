/* ===== SHELBY HUB — app.js ===== */

let drawerOpen = false;
let rwChart, storageChart, nodeChart, roiChart, walletChart, walletTxChart;

// ── API base (same origin when served by server.js) ──────────
const API = "/api";

// ── Wallet state ──────────────────────────────────────────────
let connectedAddress = null;
let walletMode = null; // 'petra' | 'martian' | 'paste'

// ── Navigation ───────────────────────────────────────────────
const PAGES = ['tracker', 'calculator', 'learn', 'wallet', 'upload', 'developer'];

function toggleDrawer() {
  drawerOpen = !drawerOpen;
  document.getElementById('drawer').classList.toggle('open', drawerOpen);
  document.getElementById('hamburgerBtn')?.setAttribute('aria-expanded', String(drawerOpen));
}

function navBtnFor(id) {
  return document.querySelector(`.nav-item[data-page="${id}"]`);
}

function showPage(id, btn, moveFocus = true) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(b => {
    b.classList.remove('active');
    b.removeAttribute('aria-current');
  });
  document.getElementById('page-' + id).classList.add('active');
  const navBtn = btn || navBtnFor(id);
  if (navBtn) {
    navBtn.classList.add('active');
    navBtn.setAttribute('aria-current', 'page');
  }
  drawerOpen = false;
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('hamburgerBtn')?.setAttribute('aria-expanded', 'false');
  // Reflect page in URL so refresh/back/forward keep your place
  if (location.hash !== '#' + id) history.pushState(null, '', '#' + id);
  if (moveFocus) {
    window.scrollTo(0, 0);
    document.querySelector('#page-' + id + ' .page-title')?.focus({ preventScroll: true });
  }
  if (id === 'upload') loadBucketFiles();
  if (id === 'calculator') {
    setTimeout(calcROI, 80);
    // Re-fetch APT price if stale (>90s old)
    const age = _aptPricedAt ? (Date.now() - _aptPricedAt) / 1000 : Infinity;
    if (age > 90) fetchAptPrice();
  }
  if (id === 'wallet') loadWalletPage();
}

// Back/forward buttons restore the page from the hash
window.addEventListener('hashchange', () => {
  const id = location.hash.slice(1);
  if (PAGES.includes(id) && !document.getElementById('page-' + id).classList.contains('active')) {
    showPage(id, navBtnFor(id));
  }
});

// ── Helpers ──────────────────────────────────────────────────
function secsAgo(n) { return n < 60 ? n + 's ago' : Math.floor(n / 60) + 'm ago'; }
// Read a CSS variable's current value (theme-aware — data-theme is on <html>)
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
// #RRGGBB → rgba() string for canvas fills
function withAlpha(hex, a) {
  const c = hex.replace('#', '');
  if (c.length !== 6) return hex;
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}
function chartColors() {
  return {
    text: cssVar('--text-secondary'),
    grid: isDark() ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)',
  };
}
function fmtBytes(b) {
  if (!b) return '—';
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9)  return (b / 1e9).toFixed(1)  + ' GB';
  if (b >= 1e6)  return (b / 1e6).toFixed(1)  + ' MB';
  return b + ' B';
}
function shortAddr(addr) {
  if (!addr || addr.length < 12) return addr;
  return addr.slice(0, 6) + '…' + addr.slice(-4);
}
function isValidAptosAddr(addr) {
  return /^0x[0-9a-fA-F]{64}$/.test(addr);
}

// ── State: live pipeline ──────────────────────────────────────
let isLive = false;

// ── Theme ─────────────────────────────────────────────────────
let _themeOverride = null; // 'dark' | 'light' | null (system)

function initTheme() {
  try { _themeOverride = localStorage.getItem('shelby_theme'); } catch (_) {}
  applyTheme();
}

function applyTheme() {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = _themeOverride === 'dark' || (_themeOverride === null && prefersDark);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.innerHTML = dark
      ? '<i class="ti ti-sun" aria-hidden="true"></i>'
      : '<i class="ti ti-moon" aria-hidden="true"></i>';
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    btn.setAttribute('aria-label', btn.title);
  }
}

function toggleTheme() {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const currentlyDark = _themeOverride === 'dark' || (_themeOverride === null && prefersDark);
  _themeOverride = currentlyDark ? 'light' : 'dark';
  try { localStorage.setItem('shelby_theme', _themeOverride); } catch (_) {}
  applyTheme();
  // Redraw charts so colors update
  if (document.getElementById('page-tracker').classList.contains('active')) {
    refreshTracker();
  }
}

// Override isDark() to respect manual override
function isDark() {
  if (_themeOverride) return _themeOverride === 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

// ── APT Price ─────────────────────────────────────────────────
let _aptPrice      = null;   // last fetched price (number)
let _aptPricedAt   = null;   // timestamp of last successful fetch
let _aptFetchTimer = null;   // interval handle

// ── Alerts / Watchlist ────────────────────────────────────────
let _alerts = []; // [{ id, metric, operator, threshold, label, triggered, lastNotified }]
let _alertsEnabled = false; // true once Notification permission granted

function loadAlerts() {
  try {
    const saved = localStorage.getItem('shelby_alerts');
    if (saved) _alerts = JSON.parse(saved);
  } catch (_) { _alerts = []; }
}

function saveAlerts() {
  try { localStorage.setItem('shelby_alerts', JSON.stringify(_alerts)); } catch (_) {}
}

function alertId() { return 'al_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6); }

async function tryFetch(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return r.json();
  } catch (_) {
    return null;
  }
}

// ── Status badge helper ───────────────────────────────────────
function setLiveBadge(live) {
  isLive = live;
  const dot = document.querySelector('.live-dot');
  const status = document.getElementById('tracker-live-status');
  if (dot) dot.style.background = live ? 'var(--green)' : 'var(--yellow)';
  if (status) {
    status.textContent = live ? 'Live' : 'Offline';
    status.className = live ? 'badge' : 'badge badge-warn';
  }
}

// NOTE: This dashboard used to ship hardcoded "fallback" nodes and events
// (FALLBACK_NODES / SHELBYNET_NODES / EVENTS) that were shown as if they
// were real data. They were removed in v1.2.0: anything the public API
// cannot provide is now shown as "—" or an honest empty state instead
// of invented numbers.

// ── Render metrics ────────────────────────────────────────────
function renderMetrics(networkData, nodeData) {
  const nodes = nodeData || [];
  const hasNodes = nodes.length > 0;
  const online = nodes.filter(n => n.status === 'online').length;

  const totalBytes  = networkData?.totalBytes  ?? null;
  const totalBlobs  = networkData?.totalBlobs  ?? null;
  const auditRate   = networkData?.auditPassRate ?? null;

  const items = [
    { label: 'Storage used', val: totalBytes != null ? fmtBytes(totalBytes) : '—', sub: totalBytes != null ? 'on-chain' : 'not published', live: totalBytes != null },
    { label: 'Active nodes', val: hasNodes ? online + ' / ' + nodes.length : '—', sub: hasNodes ? 'on-chain' : 'no public registry', live: hasNodes },
    { label: 'Blobs stored', val: totalBlobs != null ? totalBlobs.toLocaleString() : '—', sub: totalBlobs != null ? 'on-chain count' : 'not published', live: totalBlobs != null },
    { label: 'Network', val: networkData?.network || 'SHELBYNET', sub: 'Shelby chain', live: !!networkData },
    { label: 'Avg latency', val: '—', sub: 'not measurable', live: false },
    { label: 'Audit pass rate', val: auditRate != null ? auditRate + '%' : '—', sub: auditRate != null ? 'on-chain' : 'no recent audits', live: auditRate != null },
    { label: 'Contract', val: networkData ? shortAddr(networkData.contractAddress) : '0x85fd…8e6a', sub: 'Shelbynet', live: !!networkData },
    { label: 'RPC', val: networkData?.rpcUrl ? 'Connected' : 'shelbynet', sub: 'api.<wbr>shelbynet.<wbr>shelby.<wbr>xyz', live: !!networkData?.rpcUrl },
  ];

  document.getElementById('metrics').innerHTML = items.map(c => `
    <div class="metric" title="${c.live ? 'Live on-chain data' : 'Not available via public API'}">
      <div class="metric-label">${c.label}${c.live ? '<span class="live-tag"><span class="onchain-live-dot" aria-hidden="true"></span>Live</span>' : ''}</div>
      <div class="metric-val">${c.val}</div>
      <div class="metric-sub${c.live ? ' pos' : ''}">${c.sub}</div>
    </div>`).join('');
}

// ── Render charts ─────────────────────────────────────────────
function renderCharts(historyData, recentTxns, nodeData) {
  const { text: tc, grid: gc } = chartColors();

  // Storage chart: per-10s write buckets from the live sample (or empty).
  const buckets = historyData?.buckets || [];
  const slabels = buckets.map(b => {
    const dt = new Date(b.t);
    return dt.getHours().toString().padStart(2, '0') + ':' +
           dt.getMinutes().toString().padStart(2, '0') + ':' +
           dt.getSeconds().toString().padStart(2, '0');
  });
  const svals = buckets.map(b => b.n);

  // Activity mix: function-name breakdown of the latest transactions.
  const mixCounts = {};
  (recentTxns || []).forEach(t => {
    const k = t.functionName || t.fn || 'other';
    mixCounts[k] = (mixCounts[k] || 0) + 1;
  });
  const mixEntries = Object.entries(mixCounts).sort((a, b) => b[1] - a[1]);
  // One accent on the largest slice, neutral steps for the rest
  const mixAccent = cssVar('--accent');
  const mixNeutrals = isDark()
    ? [cssVar('--text-secondary'), cssVar('--text-tertiary'), '#4B5565', '#3A4152', '#2A2F3E', '#232838', '#1A1E28']
    : [cssVar('--text-tertiary'), '#9AA3B5', '#B8C0D0', '#CBD2DF', '#D8DEE8', '#E2E7F0', '#ECEFF4'];
  const mixColors = mixEntries.map((_, i) => i === 0 ? mixAccent : mixNeutrals[(i - 1) % mixNeutrals.length]);

  if (rwChart) rwChart.destroy();
  rwChart = new Chart(document.getElementById('rwChart'), {
    type: 'doughnut',
    data: {
      labels: mixEntries.map(e => e[0]),
      datasets: [{
        data: mixEntries.map(e => e[1]),
        backgroundColor: mixEntries.map((_, i) => mixColors[i % mixColors.length]),
        borderWidth: 0,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '62%',
      plugins: { legend: { display: false } }
    }
  });
  document.getElementById('rwLegend').innerHTML = mixEntries.length === 0
    ? '<span style="color:var(--text-tertiary)">No recent transactions</span>'
    : mixEntries.map((e, i) =>
        `<span><span class="legend-sq" style="background:${mixColors[i % mixColors.length]}"></span>${e[0]} ${e[1]}</span>`
      ).join('');

  if (storageChart) storageChart.destroy();
  const isRealStorage = buckets.length > 0;
  const storageEmpty = document.getElementById('storageChartEmpty');
  if (storageEmpty) storageEmpty.style.display = isRealStorage ? 'none' : '';
  storageChart = new Chart(document.getElementById('storageChart'), {
    type: 'line',
    data: {
      labels: slabels,
      datasets: [{
        label: 'Writes / 10s',
        data:  svals,
        borderColor: cssVar('--accent'), backgroundColor: withAlpha(cssVar('--accent'), 0.1),
        borderWidth: 1.5, pointRadius: 0, tension: 0.3, fill: true
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        title: isRealStorage
          ? { display: true, text: 'Live', color: cssVar('--green-text'), font: { size: 11 }, padding: { bottom: 4 } }
          : { display: false }
      },
      scales: {
        x: { ticks: { color: tc, font: { size: 9 }, maxTicksLimit: 6 }, grid: { color: gc } },
        y: { ticks: { color: tc, font: { size: 9 }, callback: v => v + ' writes' }, grid: { color: gc }, beginAtZero: true },
      }
    }
  });

  const nodes = nodeData || [];
  if (nodes.length === 0) {
    if (nodeChart) { nodeChart.destroy(); nodeChart = null; }
    document.getElementById('nodeLegend').innerHTML =
      '<span style="color:var(--text-tertiary)">No storage-provider registry is published on-chain.</span>';
    return;
  }
  const on = nodes.filter(n => n.status === 'online').length;
  const sy = nodes.filter(n => n.status === 'syncing').length;
  const of = nodes.filter(n => n.status === 'offline').length;
  if (nodeChart) nodeChart.destroy();
  nodeChart = new Chart(document.getElementById('nodeChart'), {
    type: 'doughnut',
    data: {
      labels: ['Online', 'Syncing', 'Offline'],
      datasets: [{ data: [on, sy, of], backgroundColor: [cssVar('--green'), cssVar('--yellow'), cssVar('--red')], borderWidth: 0 }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '68%', plugins: { legend: { display: false } } }
  });
  document.getElementById('nodeLegend').innerHTML = [
    { c: cssVar('--green'),  l: 'Online',  n: on },
    { c: cssVar('--yellow'), l: 'Syncing', n: sy },
    { c: cssVar('--red'),    l: 'Offline', n: of },
  ].map(x => `<span><span class="legend-sq-box" style="background:${x.c};display:inline-block"></span>${x.l} ${x.n}</span>`).join('');
}

// ── Render nodes ──────────────────────────────────────────────
let _currentNodes = [];

function renderNodes(liveNodes) {
  const nodes = liveNodes || [];
  _currentNodes = nodes;
  if (nodes.length === 0) {
    document.getElementById('nodeGrid').innerHTML =
      `<div class="card" style="grid-column:1/-1;text-align:center;padding:24px 16px">
        <p style="font-size:13px;color:var(--text-secondary);margin:0">
          No live node list is available — the Shelby protocol does not publish
          a storage-provider registry on-chain.
        </p>
      </div>`;
    return;
  }
  document.getElementById('nodeGrid').innerHTML = nodes.map((n, i) => {
    const cls = n.status === 'online' ? 'on' : n.status === 'syncing' ? 'syn' : 'off';
    const addrLabel = n.address && n.address.startsWith('0x') ? shortAddr(n.address) : n.name || n.address;
    return `<div class="node-card node-card-clickable" onclick="openNodeModal(${i})" tabindex="0"
                 onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openNodeModal(${i})}"
                 role="button" aria-label="View details for ${addrLabel}">
      <div class="node-name"><span class="dot dot-${cls}" aria-hidden="true"></span>${addrLabel}</div>
      <div class="node-meta">${n.region} · ${n.lat || '—'}ms avg</div>
      <div class="node-meta">${n.stake ? n.stake.toLocaleString() + ' staked' : '—'}</div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:5px">
        <span class="pill pill-${cls}">${n.status}</span>
        <span style="font-size:11px;color:var(--text-tertiary)"><i class="ti ti-chevron-right" style="font-size:13px" aria-hidden="true"></i></span>
      </div>
    </div>`;
  }).join('');
}

// (The "Network utilisation" bars were removed in v1.2.0 — they showed
// random percentages with no data source behind them.)

// ── Render live event feed ────────────────────────────────────
function renderFeed(recentTxns) {
  let rows;
  if (recentTxns && recentTxns.length > 0) {
    rows = recentTxns.slice(0, 6).map(t => {
      const ago = Math.round((Date.now() - new Date(t.timestamp).getTime()) / 1000);
      const icon = t.fn?.includes('register') ? 'ti-upload'
                 : t.fn?.includes('delete')   ? 'ti-trash'
                 : t.fn?.includes('audit')    ? 'ti-shield-check'
                 : 'ti-database';
      return `<div class="feed-row">
        <i class="ti ${icon} feed-icon" aria-hidden="true"></i>
        <span class="feed-text">${t.fn || 'transaction'} <span class="feed-node">${shortAddr(t.sender)}</span></span>
        <span class="feed-time">${secsAgo(Math.max(ago, 1))}</span>
      </div>`;
    }).join('');
  } else {
    rows = `<p style="font-size:13px;color:var(--text-secondary);text-align:center;padding:16px 0">No recent transactions available.</p>`;
  }
  document.getElementById('eventFeed').innerHTML =
    `<p class="section-hd" style="margin-bottom:8px">
       ${recentTxns?.length ? 'Live transactions' : 'Live events'}
     </p>` + rows;
}

// ── Main refresh ──────────────────────────────────────────────
let _trackerRefreshing = false;

async function refreshTracker() {
  if (_trackerRefreshing) return; // overlap guard — auto-refresh must not stack
  _trackerRefreshing = true;
  const refreshBtn = document.getElementById('trackerRefreshBtn');
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = '<i class="ti ti-loader" aria-hidden="true"></i> Refresh';
  }
  try {
  const health = await tryFetch(`${API}/health`);
  const serverUp = !!health?.ok;
  setLiveBadge(serverUp);

  // Fetch on-chain stats in parallel (independent — own error boundary)
  fetchOnchainStats();

  let networkData = null, historyData = null, nodeData = null, recentTxns = null;

  if (serverUp) {
    [networkData, historyData, nodeData, recentTxns] = await Promise.all([
      tryFetch(`${API}/network`).then(r => r?.data),
      tryFetch(`${API}/blobs/history`).then(r => r?.data),
      tryFetch(`${API}/nodes`).then(r => r?.data),
      tryFetch(`${API}/blobs/recent`).then(r => r?.data),
    ]);
  }

  renderMetrics(networkData, nodeData);
  renderCharts(historyData, recentTxns, nodeData);
  renderNodes(nodeData);
  renderFeed(recentTxns);

  // Check alert thresholds after every refresh (null = no data, skipped)
  const onlineCount = nodeData ? nodeData.filter(n => n.status === 'online').length : null;
  const totalBlobsNow = networkData?.totalBlobs ?? null;
  checkAlerts({ onlineNodes: onlineCount, totalBlobs: totalBlobsNow });

  const note = document.getElementById('tracker-note');
  if (note) {
    note.innerHTML = serverUp
      ? `<i class="ti ti-check" aria-hidden="true"></i> Live data from shelbynet — last updated ${new Date().toLocaleTimeString()}`
      : `<i class="ti ti-alert-triangle" aria-hidden="true"></i> API unavailable — live data could not be loaded.`;
  }
  } finally {
    _trackerRefreshing = false;
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.innerHTML = '<i class="ti ti-refresh" aria-hidden="true"></i> Refresh';
    }
  }
}

// ── ROI Calculator ────────────────────────────────────────────
// Number input → slider sync (on change, so typing isn't fought)
function roiNumChanged(id) {
  const num = document.getElementById(id + '-num');
  const slider = document.getElementById(id);
  if (!num || !slider) return;
  const v = parseFloat(num.value);
  if (isNaN(v)) { num.value = slider.value; return; }
  slider.value = Math.min(parseFloat(slider.max), Math.max(parseFloat(slider.min), v));
  calcROI();
}

function calcROI() {
  const tb    = +document.getElementById('storage-tb').value;
  const bw    = +document.getElementById('bandwidth').value;
  const stake = +document.getElementById('stake').value;
  const apt   = _aptPrice || 0;
  const util  = +document.getElementById('util-rate').value / 100;
  const hw    = +document.getElementById('hw-cost').value;

  // Slider → number input sync (skip the field being edited)
  const syncNum = (id, v) => {
    const el = document.getElementById(id + '-num');
    if (el && document.activeElement !== el) el.value = v;
  };
  syncNum('storage-tb', tb);
  syncNum('bandwidth', bw);
  syncNum('stake', stake);
  syncNum('util-rate', Math.round(util * 100));
  syncNum('hw-cost', hw);

  const monthly  = Math.round(tb * 4.2 * util + bw * 12 * util * 0.3 + (stake * apt * 0.08 / 12));
  const profit   = monthly - hw;
  const annual   = monthly * 12;
  const stakeUSD = stake * apt;
  const apy      = stakeUSD > 0 ? ((annual / stakeUSD) * 100).toFixed(1) : '—';
  const breakeven = profit > 0 ? Math.ceil(hw / profit) : 'N/A';

  document.getElementById('r-monthly').textContent   = '$' + monthly.toLocaleString();
  document.getElementById('r-profit').textContent    = (profit >= 0 ? '$' : '-$') + Math.abs(profit).toLocaleString();
  document.getElementById('r-profit').style.color    = profit >= 0 ? 'var(--green)' : 'var(--red)';
  document.getElementById('r-annual').textContent    = '$' + annual.toLocaleString();
  document.getElementById('r-apy').textContent       = apy === '—' ? '—' : apy + '%';
  document.getElementById('r-breakeven').textContent = typeof breakeven === 'number' ? breakeven + ' mo' : breakeven;

  const { text: tc, grid: gc } = chartColors();
  const months     = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const cumulative = months.map((_, i) => profit * (i + 1));

  if (roiChart) roiChart.destroy();
  roiChart = new Chart(document.getElementById('roiChart'), {
    type: 'bar',
    data: {
      labels: months,
      datasets: [{
        label: 'Cumulative profit',
        data: cumulative,
        backgroundColor: cumulative.map(v => v >= 0 ? withAlpha(cssVar('--green'), 0.7) : withAlpha(cssVar('--red'), 0.7)),
        borderRadius: 3,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tc, font: { size: 9 } }, grid: { color: gc } },
        y: { ticks: { color: tc, font: { size: 9 }, callback: v => '$' + v.toLocaleString() }, grid: { color: gc } },
      }
    }
  });
}

// ════════════════════════════════════════════════════════════════
// WALLET FEATURE
// ════════════════════════════════════════════════════════════════

// ── Validate paste input ──────────────────────────────────────
function validateWalletInput() {
  const val = document.getElementById('walletAddressInput').value.trim();
  document.getElementById('walletSubmitBtn').disabled = !isValidAptosAddr(val);
}

// ── Detect which wallet providers are available ──────────────
function detectWallets() {
  // Petra injects as window.aptos (AIP-62 standard)
  // Some older Petra versions also set window.petra as an alias
  const hasPetra   = !!(window.aptos || window.petra);
  const hasMartian = !!window.martian;
  return { hasPetra, hasMartian };
}

// ── Run on load: show Detected badges, swap buttons ──────────
function initWalletDetection() {
  // Extension wallets inject asynchronously — wait a tick
  setTimeout(() => {
    const { hasPetra, hasMartian } = detectWallets();

    // Petra
    const petraBadge   = document.getElementById('petraDetectedBadge');
    const petraInstall = document.getElementById('petraInstallLink');
    const petraBtn     = document.getElementById('petraConnectBtn');
    if (petraBadge)   petraBadge.style.display   = hasPetra ? 'inline' : 'none';
    if (petraInstall) petraInstall.style.display  = hasPetra ? 'none'   : 'flex';
    if (petraBtn)     petraBtn.style.display      = hasPetra ? 'flex'   : 'none';

    // Martian
    const martianBadge   = document.getElementById('martianDetectedBadge');
    const martianInstall = document.getElementById('martianInstallLink');
    const martianBtn     = document.getElementById('martianConnectBtn');
    if (martianBadge)   martianBadge.style.display   = hasMartian ? 'inline' : 'none';
    if (martianInstall) martianInstall.style.display  = hasMartian ? 'none'   : 'flex';
    if (martianBtn)     martianBtn.style.display      = hasMartian ? 'flex'   : 'none';
  }, 200); // 200ms lets extensions inject before we check
}

// ── Get the Petra provider object ────────────────────────────
function getPetraProvider() {
  // Prefer window.aptos (current standard); fall back to window.petra (legacy)
  return window.aptos || window.petra || null;
}

// ── Inline wallet message (replaces alert()) ──────────────────
function showWalletMsg(msg) {
  const el = document.getElementById('wallet-connect-msg');
  if (!el) return;
  if (!msg) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.innerHTML = `<i class="ti ti-alert-circle" aria-hidden="true"></i><span>${msg}</span>`;
  el.style.display = '';
}

// ── Connect via Petra wallet extension ───────────────────────
async function connectPetra() {
  const provider = getPetraProvider();
  if (!provider) {
    showWalletMsg('Petra wallet extension not found. Install Petra from petra.app, create or unlock your wallet, then refresh this page and try again.');
    return;
  }
  const card = document.getElementById('petraCard');
  try {
    card.style.opacity = '0.6';
    // Standard AIP-62 call: returns { address, publicKey }
    const response = await provider.connect();
    // Petra may return address as a string or as an AccountAddress object
    const address = typeof response?.address === 'string'
      ? response.address
      : response?.address?.toString?.() ?? response?.publicKey ?? null;
    if (!address) throw new Error('No address returned from Petra');
    walletMode = 'petra';
    await setConnectedWallet(address);
  } catch (err) {
    // User rejected or extension error
    const msg = err?.message || String(err);
    if (!msg.toLowerCase().includes('reject') && !msg.toLowerCase().includes('cancel')) {
      showWalletMsg('Could not connect Petra. Check the extension is unlocked, then try again.');
    }
    card.style.opacity = '1';
  }
}

// ── Connect via Martian wallet extension ─────────────────────
async function connectMartian() {
  if (!window.martian) {
    showWalletMsg('Martian wallet extension not found. Install Martian from martianwallet.xyz, create or unlock your wallet, then refresh this page and try again.');
    return;
  }
  const card = document.getElementById('martianCard');
  try {
    card.style.opacity = '0.6';
    // Martian uses window.martian and returns { address, publicKey }
    const response = await window.martian.connect();
    const address = typeof response?.address === 'string'
      ? response.address
      : response?.address?.toString?.() ?? null;
    if (!address) throw new Error('No address returned from Martian');
    walletMode = 'martian';
    await setConnectedWallet(address);
  } catch (err) {
    const msg = err?.message || String(err);
    if (!msg.toLowerCase().includes('reject') && !msg.toLowerCase().includes('cancel')) {
      showWalletMsg('Could not connect Martian. Check the extension is unlocked, then try again.');
    }
    card.style.opacity = '1';
  }
}

// ── Submit pasted address ─────────────────────────────────────
async function submitPastedAddress() {
  const addr = document.getElementById('walletAddressInput').value.trim();
  if (!isValidAptosAddr(addr)) return;
  walletMode = 'paste';
  await setConnectedWallet(addr);
}

// ── Set the connected wallet and load its data ────────────────
async function setConnectedWallet(address) {
  connectedAddress = address;

  // Persist to sessionStorage so refresh keeps it
  try { sessionStorage.setItem('shelby_wallet', address); } catch (_) {}

  // Update navbar pill
  const btn = document.getElementById('walletNavBtn');
  const addrEl = document.getElementById('walletNavAddr');
  if (btn && addrEl) {
    addrEl.textContent = shortAddr(address);
    btn.style.display = 'flex';
  }

  // Switch to wallet page (showPage loads wallet data)
  showWalletMsg('');
  showPage('wallet', document.getElementById('walletNavItem'));
}

// ── Disconnect ────────────────────────────────────────────────
async function disconnectWallet() {
  if (walletMode === 'petra') {
    const provider = getPetraProvider();
    if (provider?.disconnect) {
      try { await provider.disconnect(); } catch (_) {}
    }
  }
  if (walletMode === 'martian' && window.martian?.disconnect) {
    try { await window.martian.disconnect(); } catch (_) {}
  }
  connectedAddress = null;
  walletMode = null;
  try { sessionStorage.removeItem('shelby_wallet'); } catch (_) {}

  // Hide navbar pill
  const btn = document.getElementById('walletNavBtn');
  if (btn) btn.style.display = 'none';

  // Reset connect panel
  document.getElementById('walletAddressInput').value = '';
  document.getElementById('walletSubmitBtn').disabled = true;
  document.getElementById('petraCard').style.opacity = '1';
  document.getElementById('martianCard').style.opacity = '1';

  // Reset wallet page UI
  showWalletConnect();
  updateWalletBadge('Not connected', '');
}

// ── Called whenever the wallet page is shown ──────────────────
function loadWalletPage() {
  if (!connectedAddress) {
    showWalletConnect();
    return;
  }
  showWalletDashboard();
  loadWalletData();
}

// ── UI helpers ────────────────────────────────────────────────
function showWalletConnect() {
  document.getElementById('wallet-connect-panel').style.display = '';
  document.getElementById('wallet-dashboard').style.display = 'none';
  document.getElementById('walletRefreshBtn').style.display = 'none';
  document.getElementById('walletDisconnectBtn').style.display = 'none';
  updateWalletBadge('Not connected', '');
}

function showWalletDashboard() {
  document.getElementById('wallet-connect-panel').style.display = 'none';
  document.getElementById('wallet-dashboard').style.display = '';
  document.getElementById('walletRefreshBtn').style.display = 'flex';
  document.getElementById('walletDisconnectBtn').style.display = 'flex';

  const modeLabel = walletMode === 'paste' ? 'Read-only' : walletMode === 'petra' ? 'Petra' : 'Martian';
  updateWalletBadge('Connected · ' + modeLabel, 'badge-blue');

  // Populate address bar
  document.getElementById('walletFullAddr').textContent = connectedAddress;
  // Account data lives on shelbynet — link to its REST account record.
  document.getElementById('walletExplorerLink').href =
    `https://api.shelbynet.shelby.xyz/v1/accounts/${connectedAddress}`;

  // Avatar — first + last char of address
  const av = document.getElementById('walletAvatar');
  if (av) {
    const letters = connectedAddress.slice(2, 4).toUpperCase();
    av.textContent = letters;
  }
}

function updateWalletBadge(text, cls) {
  const b = document.getElementById('wallet-status-badge');
  if (!b) return;
  b.textContent = text;
  b.className = 'badge ' + (cls || 'badge-warn');
}

function copyWalletAddr() {
  if (!connectedAddress) return;
  navigator.clipboard.writeText(connectedAddress).then(() => {
    const btn = document.querySelector('[onclick="copyWalletAddr()"]');
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = '<i class="ti ti-check" aria-hidden="true"></i>';
      setTimeout(() => { btn.innerHTML = orig; }, 1500);
    }
  });
}

// ── Load wallet data from API or fallback ─────────────────────
async function loadWalletData() {
  if (!connectedAddress) return;

  // Show loading
  document.getElementById('wallet-loading').style.display = '';
  document.getElementById('wallet-stats').style.display = 'none';
  document.getElementById('wallet-empty').style.display = 'none';
  document.getElementById('wallet-error').style.display = 'none';

  let data = null;
  let live = false;

  const health = await tryFetch(`${API}/health`);
  if (health?.ok) {
    const result = await tryFetch(`${API}/wallet/${connectedAddress}`);
    if (result?.ok) {
      data = result.data;
      live = true;
    }
  }

  // Hide loading
  document.getElementById('wallet-loading').style.display = 'none';

  if (live && data) {
    if ((data.totalTxns || 0) === 0) {
      document.getElementById('wallet-empty').style.display = '';
      return;
    }
    renderWalletStats(data, true);
  } else {
    // API unavailable — show the error panel, no invented data.
    document.getElementById('wallet-error').style.display = '';
    document.getElementById('wallet-error-msg').textContent =
      'API unavailable — wallet data could not be loaded.';
  }
}

// ── Render wallet stats ───────────────────────────────────────
function renderWalletStats(data, live) {
  document.getElementById('wallet-stats').style.display = '';

  // Metrics
  const firstDate = data.firstSeen ? new Date(data.firstSeen).toLocaleDateString() : '—';
  const lastDate  = data.lastActive ? new Date(data.lastActive).toLocaleString() : '—';

  const metrics = [
    { label: 'Total transactions', val: (data.totalTxns || 0).toLocaleString(), sub: data.truncated ? 'latest 200 shown' : 'on Shelby contract', live },
    { label: 'Blobs registered',   val: (data.totalBlobs || 0).toLocaleString(), sub: data.truncated ? 'in latest 200 txns' : 'cumulative', live },
    { label: 'Data stored',        val: data.totalBytes != null ? fmtBytes(data.totalBytes) : '—', sub: data.totalBytes != null ? 'estimated' : 'not available', live },
    { label: 'Gas used',           val: data.gasUsed != null ? data.gasUsed.toLocaleString() : '—', sub: data.gasUsed != null ? 'octas' : 'not available', live },
    { label: 'First seen',         val: firstDate, sub: 'on shelbynet', live },
    { label: 'Last active',        val: lastDate, sub: 'most recent tx', live },
  ];

  document.getElementById('walletMetrics').innerHTML = metrics.map(m => `
    <div class="metric" title="${m.live ? 'Live on-chain data' : 'Not available via public API'}">
      <div class="metric-label">${m.label}${m.live ? '<span class="live-tag"><span class="onchain-live-dot" aria-hidden="true"></span>Live</span>' : ''}</div>
      <div class="metric-val">${m.val}</div>
      <div class="metric-sub${m.live ? ' pos' : ''}">${m.sub}</div>
    </div>`).join('');

  // Activity bar chart
  const { text: tc, grid: gc } = chartColors();
  const histLabels = (data.history || []).map(d => {
    const dt = new Date(d.date);
    return (dt.getMonth() + 1) + '/' + dt.getDate();
  });
  const histVals = (data.history || []).map(d => d.blobs);

  if (walletChart) walletChart.destroy();
  walletChart = new Chart(document.getElementById('walletChart'), {
    type: 'bar',
    data: {
      labels: histLabels,
      datasets: [{
        label: 'Blobs registered',
        data: histVals,
        backgroundColor: withAlpha(cssVar('--accent'), 0.6),
        borderRadius: 3,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tc, font: { size: 9 } }, grid: { color: gc } },
        y: { ticks: { color: tc, font: { size: 9 } }, grid: { color: gc }, beginAtZero: true },
      }
    }
  });

  // Tx type donut
  const breakdown = data.txBreakdown || {};
  const txTypes = [
    { label: 'Register blob', val: breakdown.register_blob || 0, color: cssVar('--accent') },
    { label: 'Audit',         val: breakdown.audit_blob   || 0, color: cssVar('--text-tertiary') },
    { label: 'Delete',        val: breakdown.delete_blob  || 0, color: cssVar('--red') },
    { label: 'Other',         val: breakdown.other        || 0, color: cssVar('--text-secondary') },
  ].filter(t => t.val > 0);

  if (walletTxChart) walletTxChart.destroy();
  walletTxChart = new Chart(document.getElementById('walletTxChart'), {
    type: 'doughnut',
    data: {
      labels: txTypes.map(t => t.label),
      datasets: [{ data: txTypes.map(t => t.val), backgroundColor: txTypes.map(t => t.color), borderWidth: 0 }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '65%', plugins: { legend: { display: false } } }
  });
  document.getElementById('walletTxLegend').innerHTML = txTypes
    .map(t => `<span><span class="legend-sq-box" style="background:${t.color};display:inline-block"></span>${t.label} ${t.val}</span>`)
    .join('');

  // Recent transactions
  const txns = data.recentTxns || [];
  const fnIcon = fn => fn?.includes('register') ? 'ti-upload' : fn?.includes('delete') ? 'ti-trash' : fn?.includes('audit') ? 'ti-shield-check' : 'ti-database';
  document.getElementById('walletTxFeed').innerHTML = txns.length === 0
    ? '<p style="font-size:13px;color:var(--text-secondary);text-align:center;padding:16px 0">No recent transactions</p>'
    : txns.map(t => {
        const ago = Math.round((Date.now() - new Date(t.timestamp).getTime()) / 1000);
        const hashShort = t.hash ? t.hash.slice(0, 10) + '…' + t.hash.slice(-4) : '—';
        return `<div class="feed-row">
          <i class="ti ${fnIcon(t.fn)} feed-icon" aria-hidden="true"></i>
          <span class="feed-text">
            <span style="font-family:monospace">${hashShort}</span>
            — ${t.fn || 'tx'}
            <span class="feed-node" style="margin-left:4px">gas: ${t.gasUsed != null ? t.gasUsed.toLocaleString() : '—'}</span>
          </span>
          <span class="feed-time" style="display:flex;align-items:center;gap:4px">
            ${t.success ? '<i class="ti ti-check" style="color:var(--green-text)" aria-hidden="true"></i>' : '<i class="ti ti-x" style="color:var(--red)" aria-hidden="true"></i>'}
            ${secsAgo(Math.max(ago, 1))}
          </span>
        </div>`;
      }).join('');

  // Note
  const noteEl = document.getElementById('wallet-note-text');
  if (noteEl) {
    noteEl.textContent = live
      ? `Live data from shelbynet indexer — last updated ${new Date().toLocaleTimeString()}`
      : `API unavailable — data could not be loaded`;
  }
}

// ── Live GitHub stars/forks for Learn page repo cards ────────
// Unauthenticated api.github.com; any failure leaves the honest "—".
async function fetchRepoStats() {
  const repos = [
    ['shelby/shelby-quickstart', 'gh-stars-quickstart', 'gh-forks-quickstart'],
    ['shelby/examples', 'gh-stars-examples', 'gh-forks-examples'],
  ];
  for (const [repo, starsId, forksId] of repos) {
    const data = await tryFetch(`https://api.github.com/repos/${repo}`);
    if (!data) continue;
    const stars = document.getElementById(starsId);
    const forks = document.getElementById(forksId);
    if (stars && typeof data.stargazers_count === 'number') stars.textContent = data.stargazers_count.toLocaleString();
    if (forks && typeof data.forks_count === 'number') forks.textContent = data.forks_count.toLocaleString();
  }
}

// ── Init ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  loadAlerts();
  initWalletDetection();

  const footnote = document.querySelector('#page-tracker .footnote');
  if (footnote) footnote.id = 'tracker-note';

  // Restore wallet from session
  try {
    const saved = sessionStorage.getItem('shelby_wallet');
    if (saved && isValidAptosAddr(saved)) {
      connectedAddress = saved;
      walletMode = 'paste';
      const btn = document.getElementById('walletNavBtn');
      const addrEl = document.getElementById('walletNavAddr');
      if (btn && addrEl) { addrEl.textContent = shortAddr(saved); btn.style.display = 'flex'; }
    }
  } catch (_) {}

  fetchAptPrice();
  // Refresh APT price every 60 seconds
  _aptFetchTimer = setInterval(fetchAptPrice, 60_000);

  // Restore page from URL hash (no focus steal on first load)
  const startPage = location.hash.slice(1);
  if (PAGES.includes(startPage) && startPage !== 'tracker') {
    showPage(startPage, navBtnFor(startPage), false);
  }

  fetchRepoStats();
  refreshTracker();

  setInterval(() => {
    if (document.getElementById('page-tracker').classList.contains('active')) {
      refreshTracker();
    }
  }, 10000);
});

// ════════════════════════════════════════════════════════════════
// NODE DETAIL MODAL
// ════════════════════════════════════════════════════════════════

let nodeLatencyChart, nodeUptimeChart, nodeChunksChart;

// ── Modal focus helpers ───────────────────────────────────────
let _lastFocus = null;
function focusModal(backdropId) {
  _lastFocus = document.activeElement;
  document.querySelector('#' + backdropId + ' .node-modal-close')?.focus();
}
function restoreFocus() {
  if (_lastFocus && document.contains(_lastFocus)) _lastFocus.focus();
  _lastFocus = null;
}

// ── Open modal for node at index i ───────────────────────────
async function openNodeModal(i) {
  const node = _currentNodes[i];
  if (!node) return;

  const cls  = node.status === 'online' ? 'on' : node.status === 'syncing' ? 'syn' : 'off';
  const name = node.address && node.address.startsWith('0x')
    ? shortAddr(node.address)
    : node.name || node.address || `Node ${i + 1}`;
  const fullId = node.address || node.name || name;

  // Header
  document.getElementById('nodeModalTitle').textContent = name;
  document.getElementById('nodeModalSub').textContent   = `${node.region || 'Unknown region'} · ${node.status}`;
  const dot = document.getElementById('nodeModalDot');
  dot.className = `dot dot-${cls}`;
  dot.style.cssText = 'width:9px;height:9px;flex-shrink:0';

  // Show modal, show loading
  document.getElementById('node-modal-backdrop').style.display = 'flex';
  document.getElementById('nodeModalLoading').style.display    = '';
  document.getElementById('nodeModalContent').style.display    = 'none';
  document.getElementById('nodeModalUnavailable').style.display = 'none';
  document.body.style.overflow = 'hidden';
  focusModal('node-modal-backdrop');

  // Fetch live data — no simulated fallback, ever
  let data = null;
  const health = await tryFetch(`${API}/health`);
  if (health?.ok) {
    const result = await tryFetch(`${API}/nodes/${encodeURIComponent(fullId)}`);
    if (result?.ok) data = result.data;
  }

  // Render
  document.getElementById('nodeModalLoading').style.display = 'none';
  if (!data) {
    document.getElementById('nodeModalUnavailable').style.display = '';
    return;
  }
  document.getElementById('nodeModalContent').style.display = '';
  renderNodeModal(data, node);
}

// ── Close modal ───────────────────────────────────────────────
function closeNodeModal(event) {
  if (event && event.target !== document.getElementById('node-modal-backdrop')) return;
  document.getElementById('node-modal-backdrop').style.display = 'none';
  document.body.style.overflow = '';
  restoreFocus();
  if (nodeLatencyChart) { nodeLatencyChart.destroy(); nodeLatencyChart = null; }
  if (nodeUptimeChart)  { nodeUptimeChart.destroy();  nodeUptimeChart  = null; }
  if (nodeChunksChart)  { nodeChunksChart.destroy();  nodeChunksChart  = null; }
}

// Close on Escape key
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeNodeModal({ target: document.getElementById('node-modal-backdrop') });
});

// ── Render modal content ──────────────────────────────────────
function renderNodeModal(data, node) {
  const { text: tc, grid: gc } = chartColors();

  // ── Stat pills ──────────────────────────────────────────────
  const statusCls = node.status === 'online' ? 'on' : node.status === 'syncing' ? 'syn' : 'off';
  const stats = [
    { label: 'Uptime (30d)',    val: data.uptime30d + '%',            color: data.uptime30d >= 95 ? 'var(--green)' : data.uptime30d >= 80 ? 'var(--yellow)' : 'var(--red)' },
    { label: 'Avg latency',     val: data.latencyAvgMs + ' ms',       color: data.latencyAvgMs < 60 ? 'var(--green)' : data.latencyAvgMs < 120 ? 'var(--yellow)' : 'var(--red)' },
    { label: 'P99 latency',     val: data.latencyP99Ms + ' ms',       color: 'var(--text-primary)' },
    { label: 'Chunks stored',   val: data.totalChunks.toLocaleString(), color: 'var(--text-primary)' },
    { label: 'Audit pass rate', val: data.auditPassRate + '%',         color: data.auditPassRate >= 95 ? 'var(--green)' : data.auditPassRate >= 80 ? 'var(--yellow)' : 'var(--red)' },
    { label: 'Staked',         val: data.stakedApt.toLocaleString() + ' APT', color: 'var(--text-primary)' },
    { label: 'Joined',         val: data.joinedDaysAgo + 'd ago',     color: 'var(--text-secondary)' },
    { label: 'Version',        val: data.softwareVersion,             color: 'var(--text-secondary)' },
  ];

  document.getElementById('nodeDetailStats').innerHTML = stats.map(s => `
    <div class="node-stat-pill">
      <div class="node-stat-label">${s.label}</div>
      <div class="node-stat-val" style="color:${s.color}">${s.val}</div>
    </div>`).join('');

  // ── Latency chart ────────────────────────────────────────────
  const hourLabels = Array.from({ length: 24 }, (_, i) => {
    const h = new Date(Date.now() - (23 - i) * 3600000);
    return h.getHours().toString().padStart(2, '0') + ':00';
  });

  if (nodeLatencyChart) nodeLatencyChart.destroy();
  nodeLatencyChart = new Chart(document.getElementById('nodeLatencyChart'), {
    type: 'line',
    data: {
      labels: hourLabels,
      datasets: [{
        label: 'Latency (ms)',
        data: data.latencyHistory,
        borderColor: cssVar('--accent'),
        backgroundColor: withAlpha(cssVar('--accent'), 0.1),
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.35,
        fill: true,
        spanGaps: false,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tc, font: { size: 9 }, maxTicksLimit: 8 }, grid: { color: gc } },
        y: { ticks: { color: tc, font: { size: 9 }, callback: v => v + ' ms' }, grid: { color: gc }, beginAtZero: true },
      }
    }
  });

  // ── Uptime chart (30d) ───────────────────────────────────────
  const dayLabels30 = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400000);
    return (d.getMonth() + 1) + '/' + d.getDate();
  });

  if (nodeUptimeChart) nodeUptimeChart.destroy();
  nodeUptimeChart = new Chart(document.getElementById('nodeUptimeChart'), {
    type: 'bar',
    data: {
      labels: dayLabels30,
      datasets: [{
        label: 'Uptime %',
        data: data.uptimeHistory,
        backgroundColor: data.uptimeHistory.map(v =>
          v >= 95 ? withAlpha(cssVar('--green'), 0.7) : v >= 80 ? withAlpha(cssVar('--yellow'), 0.7) : withAlpha(cssVar('--red'), 0.7)
        ),
        borderRadius: 2,
        barPercentage: 0.85,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tc, font: { size: 8 }, maxTicksLimit: 6 }, grid: { display: false } },
        y: { min: 0, max: 100, ticks: { color: tc, font: { size: 9 }, callback: v => v + '%' }, grid: { color: gc } },
      }
    }
  });

  // ── Chunks chart (14d) ───────────────────────────────────────
  const dayLabels14 = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * 86400000);
    return (d.getMonth() + 1) + '/' + d.getDate();
  });

  if (nodeChunksChart) nodeChunksChart.destroy();
  nodeChunksChart = new Chart(document.getElementById('nodeChunksChart'), {
    type: 'line',
    data: {
      labels: dayLabels14,
      datasets: [{
        label: 'Chunks',
        data: data.chunkHistory,
        borderColor: cssVar('--accent'),
        backgroundColor: withAlpha(cssVar('--accent'), 0.1),
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.3,
        fill: true,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tc, font: { size: 8 }, maxTicksLimit: 5 }, grid: { color: gc } },
        y: { ticks: { color: tc, font: { size: 9 } }, grid: { color: gc }, beginAtZero: false },
      }
    }
  });

  // ── Audit feed ───────────────────────────────────────────────
  document.getElementById('nodeAuditFeed').innerHTML = data.auditResults.map(a => {
    const ago = Math.round((Date.now() - new Date(a.timestamp).getTime()) / 1000);
    return `<div class="feed-row">
      <i class="ti ${a.passed ? 'ti-shield-check' : 'ti-shield-x'} feed-icon"
         style="color:${a.passed ? 'var(--green)' : 'var(--red)'}" aria-hidden="true"></i>
      <span class="feed-text">
        Chunk #${a.chunkId}
        <span class="feed-node">${a.challengeId.slice(0, 10)}…</span>
        ${a.passed ? `<span style="color:var(--text-tertiary)">· ${a.responseMs}ms</span>` : '<span style="color:var(--red)">· no response</span>'}
      </span>
      <span class="feed-time" style="display:flex;align-items:center;gap:4px">
        ${a.passed
          ? '<span style="background:var(--green-light);color:var(--green-text);padding:1px 6px;border-radius:99px;font-size:11px;font-weight:500">pass</span>'
          : '<span style="background:var(--red-light);color:var(--text-primary);padding:1px 6px;border-radius:99px;font-size:11px;font-weight:500">fail</span>'}
        ${secsAgo(Math.max(ago, 1))}
      </span>
    </div>`;
  }).join('');

  // ── Note ─────────────────────────────────────────────────────
  document.getElementById('nodeModalNoteText').textContent =
    `Live on-chain data — last updated ${new Date().toLocaleTimeString()}`;
}

// ════════════════════════════════════════════════════════════════
// ALERT / WATCHLIST
// ════════════════════════════════════════════════════════════════

const ALERT_METRICS = [
  { key: 'onlineNodes', label: 'Online nodes',  unit: '',      operators: ['<', '<=', '>', '>='] },
  { key: 'totalBlobs',  label: 'Total blobs',   unit: '',      operators: ['>', '>=', '<', '<='] },
];

// ── Open / close alerts modal ─────────────────────────────────
function openAlertsModal() {
  document.getElementById('alerts-modal-backdrop').style.display = 'flex';
  document.body.style.overflow = 'hidden';
  focusModal('alerts-modal-backdrop');
  renderAlertsList();
}
function closeAlertsModal(event) {
  if (event && event.target !== document.getElementById('alerts-modal-backdrop')) return;
  document.getElementById('alerts-modal-backdrop').style.display = 'none';
  document.body.style.overflow = '';
  restoreFocus();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeAlertsModal({ target: document.getElementById('alerts-modal-backdrop') });
  }
});

// ── Inline alerts message (replaces alert()) ──────────────────
function showAlertsMsg(msg) {
  const el = document.getElementById('alerts-msg');
  if (!el) return;
  if (!msg) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.innerHTML = `<i class="ti ti-alert-circle" aria-hidden="true"></i><span>${msg}</span>`;
  el.style.display = '';
}

// ── Request browser notification permission ───────────────────
async function requestNotifyPermission() {
  if (!('Notification' in window)) {
    showAlertsMsg('Your browser does not support desktop notifications.');
    return false;
  }
  if (Notification.permission === 'granted') { _alertsEnabled = true; return true; }
  if (Notification.permission === 'denied')  {
    showAlertsMsg('Notifications are blocked. Enable them in your browser settings for this site.');
    return false;
  }
  const perm = await Notification.requestPermission();
  _alertsEnabled = perm === 'granted';
  return _alertsEnabled;
}

// ── Add a new alert ───────────────────────────────────────────
async function addAlert() {
  const metric    = document.getElementById('alert-metric').value;
  const operator  = document.getElementById('alert-operator').value;
  const threshold = parseFloat(document.getElementById('alert-threshold').value);
  if (isNaN(threshold)) {
    showAlertsMsg('Enter a numeric threshold to add an alert.');
    document.getElementById('alert-threshold').focus();
    return;
  }
  showAlertsMsg('');

  const granted = await requestNotifyPermission();
  if (!granted) return;

  const metaDef = ALERT_METRICS.find(m => m.key === metric);
  const alert = {
    id:          alertId(),
    metric,
    operator,
    threshold,
    label:       metaDef?.label || metric,
    triggered:   false,
    lastNotified: null,
    createdAt:   new Date().toISOString(),
  };
  _alerts.push(alert);
  saveAlerts();
  renderAlertsList();
  updateAlertBadge();
  document.getElementById('alert-threshold').value = '';
}

// ── Delete an alert ───────────────────────────────────────────
function deleteAlert(id) {
  _alerts = _alerts.filter(a => a.id !== id);
  saveAlerts();
  renderAlertsList();
  updateAlertBadge();
}

// ── Check all alerts against current values ───────────────────
function checkAlerts(values) {
  if (!_alertsEnabled && Notification.permission !== 'granted') return;
  const now = Date.now();
  _alerts.forEach(alert => {
    const val = values[alert.metric];
    if (val === undefined || val === null) return;
    const t = alert.threshold;
    let breached = false;
    if (alert.operator === '<')  breached = val < t;
    if (alert.operator === '<=') breached = val <= t;
    if (alert.operator === '>')  breached = val > t;
    if (alert.operator === '>=') breached = val >= t;

    // Fire notification at most once per 5 minutes per alert
    if (breached && (!alert.lastNotified || now - alert.lastNotified > 5 * 60 * 1000)) {
      alert.triggered   = true;
      alert.lastNotified = now;
      saveAlerts();
      fireNotification(alert, val);
      updateAlertBadge();
    } else if (!breached && alert.triggered) {
      alert.triggered = false;
      saveAlerts();
      updateAlertBadge();
    }
  });
}

function fireNotification(alert, currentVal) {
  if (Notification.permission !== 'granted') return;
  const title = 'Shelby Hub Alert';
  const body  = `${alert.label} is ${currentVal} (threshold: ${alert.operator} ${alert.threshold})`;
  const n = new Notification(title, { body, icon: 'https://avatars.githubusercontent.com/u/219037914?s=64&v=4' });
  n.onclick = () => { window.focus(); n.close(); };
  setTimeout(() => n.close(), 8000);
}

// ── Update the alert badge count on the nav button ────────────
function updateAlertBadge() {
  const triggered = _alerts.filter(a => a.triggered).length;
  const badge = document.getElementById('alertNavBadge');
  if (!badge) return;
  if (triggered > 0) {
    badge.textContent = triggered;
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

// ── Render the alerts list inside the modal ───────────────────
function renderAlertsList() {
  const container = document.getElementById('alerts-list');
  if (!container) return;

  const permStatus = !('Notification' in window) ? 'unsupported'
    : Notification.permission === 'granted' ? 'granted'
    : Notification.permission === 'denied'  ? 'denied'
    : 'default';

  const permBanner = permStatus !== 'granted' ? `
    <div class="alert-perm-banner">
      <i class="ti ti-bell-off" aria-hidden="true"></i>
      ${permStatus === 'denied'
        ? 'Notifications blocked — enable them in browser settings.'
        : permStatus === 'unsupported'
        ? 'Your browser does not support notifications.'
        : 'Click "Add alert" to enable browser notifications.'}
    </div>` : '';

  if (_alerts.length === 0) {
    container.innerHTML = permBanner + `
      <div style="text-align:center;padding:32px 0;color:var(--text-secondary);font-size:13px">
        <i class="ti ti-bell-off" style="font-size:28px;display:block;margin-bottom:8px;color:var(--text-tertiary)" aria-hidden="true"></i>
        No alerts set. Add one below.
      </div>`;
    return;
  }

  container.innerHTML = permBanner + _alerts.map(a => `
    <div class="alert-item ${a.triggered ? 'alert-item-triggered' : ''}">
      <div style="flex:1;min-width:0">
        <div class="alert-item-label">
          ${a.triggered ? '<span class="alert-firing-dot"></span>' : ''}
          ${a.label} ${a.operator} ${a.threshold.toLocaleString()}
        </div>
        <div class="alert-item-meta">
          ${a.triggered ? '<i class="ti ti-alert-circle" style="color:var(--red)" aria-hidden="true"></i> Currently firing' : '<i class="ti ti-check" style="color:var(--green-text)" aria-hidden="true"></i> OK'}
          · created ${new Date(a.createdAt).toLocaleDateString()}
          ${a.lastNotified ? `· last fired ${secsAgo(Math.round((Date.now() - a.lastNotified) / 1000))}` : ''}
        </div>
      </div>
      <button class="alert-delete-btn" onclick="deleteAlert('${a.id}')" aria-label="Delete alert">
        <i class="ti ti-trash" aria-hidden="true"></i>
      </button>
    </div>`).join('');
}

// ── Populate operator dropdown when metric changes ────────────
function onAlertMetricChange() {
  const metric  = document.getElementById('alert-metric').value;
  const metaDef = ALERT_METRICS.find(m => m.key === metric);
  const opSel   = document.getElementById('alert-operator');
  if (!metaDef || !opSel) return;
  opSel.innerHTML = metaDef.operators.map(op => `<option value="${op}">${op}</option>`).join('');
}

// ════════════════════════════════════════════════════════════════
// BLOB UPLOAD DEMO
// ════════════════════════════════════════════════════════════════

let _uploadFile = null;

function resetUploadState() {
  _uploadFile = null;
  const zone = document.getElementById('dropzone');
  if (zone) zone.classList.remove('dropzone-active', 'dropzone-has-file');
  const label = document.getElementById('dropzone-label');
  if (label) label.innerHTML = `<i class="ti ti-cloud-upload" style="font-size:28px;margin-bottom:8px;color:var(--text-tertiary)" aria-hidden="true"></i><br>Drag & drop a file here<br><span style="font-size:11px;color:var(--text-tertiary)">or click to browse · max 4 MB</span>`;
  document.getElementById('upload-panel').style.display = '';
  document.getElementById('upload-progress-panel').style.display = 'none';
  document.getElementById('upload-result-panel').style.display = 'none';
  document.getElementById('upload-submit-btn').disabled = true;
}

// ── Drag-and-drop handlers ────────────────────────────────────
function onDropzoneDragOver(e) {
  e.preventDefault();
  document.getElementById('dropzone').classList.add('dropzone-active');
}
function onDropzoneDragLeave() {
  document.getElementById('dropzone').classList.remove('dropzone-active');
}
function onDropzoneDrop(e) {
  e.preventDefault();
  document.getElementById('dropzone').classList.remove('dropzone-active');
  const file = e.dataTransfer?.files?.[0];
  if (file) setUploadFile(file);
}
function onDropzoneClick() {
  document.getElementById('file-input-hidden').click();
}
function onFileInputChange(e) {
  const file = e.target.files?.[0];
  if (file) setUploadFile(file);
  e.target.value = ''; // reset so same file can be re-selected
}
function setUploadFile(file) {
  if (file.size > 4 * 1024 * 1024) {
    showUploadError('File is too large. Maximum size is 4 MB.');
    return;
  }
  _uploadFile = file;
  const zone  = document.getElementById('dropzone');
  zone.classList.add('dropzone-has-file');
  zone.classList.remove('dropzone-active');
  const label = document.getElementById('dropzone-label');
  label.innerHTML = `
    <i class="ti ti-file-check" style="font-size:28px;margin-bottom:8px;color:var(--green)" aria-hidden="true"></i><br>
    <strong style="color:var(--text-primary)">${file.name}</strong><br>
    <span style="font-size:11px;color:var(--text-secondary)">${fmtBytes(file.size)} · ${file.type || 'unknown type'}</span>`;
  document.getElementById('upload-submit-btn').disabled = false;
}

// ── Submit upload ─────────────────────────────────────────────
// Calls the API and shows its real response inline. No staged
// progress steps — the indeterminate bar only means "waiting".
function adminToken() { return localStorage.getItem('shelbyAdminToken') || ''; }
async function submitUpload() {
  if (!_uploadFile) return;
  document.getElementById('upload-panel').style.display = 'none';
  document.getElementById('upload-progress-panel').style.display = '';
  document.getElementById('upload-result-panel').style.display = 'none';
  const label = document.getElementById('upload-progress-label');
  label.textContent = 'Uploading ' + _uploadFile.name + '… 0%';
  const bar = document.querySelector('.upload-bar');
  if (bar) { bar.style.animation = 'none'; bar.style.width = '0%'; }
  const doUpload = (token) => new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/upload`);
    xhr.setRequestHeader('x-file-name', encodeURIComponent(_uploadFile.name));
    xhr.setRequestHeader('Content-Type', _uploadFile.type || 'application/octet-stream');
    if (token) xhr.setRequestHeader('x-admin-token', token);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        label.textContent = 'Uploading ' + _uploadFile.name + '… ' + pct + '%';
        if (bar) bar.style.width = pct + '%';
      }
    };
    xhr.onload = () => { try { resolve({ status: xhr.status, json: JSON.parse(xhr.responseText) }); } catch (_) { resolve({ status: xhr.status, json: {} }); } };
    xhr.onerror = () => resolve({ status: 0, json: { error: 'Could not reach the server. Try again in a moment.' } });
    xhr.send(_uploadFile);
  });
  let r = await doUpload(adminToken());
  if (r.status === 401) {
    const token = prompt('Admin token required to upload:');
    if (token) { localStorage.setItem('shelbyAdminToken', token); r = await doUpload(token); }
  }
  if (!r.json.ok) { showUploadError(r.json.error || 'Upload failed.'); return; }
  showUploadResult(r.json);
  loadBucketFiles();
}

function showUploadError(msg) {
  document.getElementById('upload-progress-panel').style.display = 'none';
  document.getElementById('upload-panel').style.display = '';
  document.getElementById('upload-result-panel').style.display = '';
  document.getElementById('upload-result-content').innerHTML = `
    <div style="background:var(--red-light);border-radius:var(--radius-md);padding:14px;margin-top:4px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <i class="ti ti-alert-circle" style="color:var(--red);font-size:20px" aria-hidden="true"></i>
        <span style="font-size:13px;font-weight:500;color:var(--text-primary)">Upload failed</span>
      </div>
      <div style="font-size:12px;color:var(--text-secondary)">${msg}</div>
    </div>`;
}

function showUploadResult(result) {
  document.getElementById('upload-progress-panel').style.display = 'none';
  document.getElementById('upload-result-panel').style.display = '';
  document.getElementById('upload-result-content').innerHTML = `
    <div style="text-align:center;margin-bottom:16px">
      <i class="ti ti-circle-check" style="font-size:40px;color:var(--green);display:block;margin-bottom:10px" aria-hidden="true"></i>
      <div style="font-size:16px;font-weight:500;color:var(--text-primary);margin-bottom:4px">Stored on Shelby</div>
      <div style="font-size:12px;color:var(--text-secondary)">${result.fileName} · ${fmtBytes(result.size)}</div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <a href="${API}/download?key=${encodeURIComponent(result.key)}" class="wallet-connect-btn wallet-connect-btn-blue" style="text-decoration:none;flex:1;min-width:140px">
        <i class="ti ti-download" aria-hidden="true"></i> Download
      </a>
      <button class="wallet-connect-btn" onclick="resetUploadState()"
              style="background:var(--bg-secondary);color:var(--text-primary);border:1px solid var(--border);flex:1;min-width:120px">
        <i class="ti ti-upload" aria-hidden="true"></i> Upload another
      </button>
    </div>`;
}

async function loadBucketFiles() {
  const usage = document.getElementById('bucket-usage');
  const list = document.getElementById('bucket-files');
  if (!usage || !list) return;
  try {
    const resp = await fetch(`${API}/files`);
    const json = await resp.json();
    if (!json.ok) { usage.textContent = json.error || 'Storage unavailable.'; list.textContent = ''; return; }
    usage.textContent = `${fmtBytes(json.totalBytes)} used of ${fmtBytes(json.quotaBytes)} free quota · ${json.files.length} file(s)`;
    if (!json.files.length) { list.textContent = 'No files yet.'; return; }
    list.innerHTML = json.files.map(f => `
      <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border)">
        <i class="ti ti-file" aria-hidden="true"></i>
        <span style="flex:1;min-width:0;overflow-wrap:anywhere;color:var(--text-primary)">${f.key.replace(/^\d+-/, '')}</span>
        <span style="font-size:11px">${fmtBytes(f.size)}</span>
        <a href="${API}/download?key=${encodeURIComponent(f.key)}" aria-label="Download"><i class="ti ti-download" aria-hidden="true"></i></a>
        <button onclick="deleteBucketFile('${f.key.replace(/'/g, "\\'")}')" aria-label="Delete" style="background:none;border:none;cursor:pointer;color:var(--red)"><i class="ti ti-trash" aria-hidden="true"></i></button>
      </div>`).join('');
  } catch (_) { usage.textContent = 'Could not load file list.'; list.textContent = ''; }
}

async function deleteBucketFile(key) {
  if (!confirm('Delete this file?')) return;
  const doDelete = (token) => fetch(`${API}/files?key=${encodeURIComponent(key)}`, { method: 'DELETE', headers: token ? { 'x-admin-token': token } : {} });
  let resp = await doDelete(adminToken());
  if (resp.status === 401) {
    const token = prompt('Admin token required to delete:');
    if (!token) return;
    localStorage.setItem('shelbyAdminToken', token);
    resp = await doDelete(token);
  }
  const json = await resp.json().catch(() => ({}));
  if (!json.ok) alert(json.error || 'Delete failed.');
  loadBucketFiles();
}

// ════════════════════════════════════════════════════════════════
// APT PRICE LIVE FEED (CoinGecko)
// ════════════════════════════════════════════════════════════════

async function fetchAptPrice() {
  // CoinGecko free endpoint — no API key needed, rate limit 30 req/min
  const url = 'https://api.coingecko.com/api/v3/simple/price?ids=aptos&vs_currencies=usd&include_24hr_change=true';

  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();

    const price  = json?.aptos?.usd;
    const change = json?.aptos?.usd_24h_change;
    if (!price || typeof price !== 'number') throw new Error('No price in response');

    _aptPrice    = price;
    _aptPricedAt = Date.now();
    applyAptPrice(price, change);
  } catch (err) {
    // On failure mark stale if we had a previous price, else leave default
    console.warn('[APT price]', err.message);
    markAptPriceStale();
  }
}

function applyAptPrice(price, change24h) {
  const valueEl = document.getElementById('apt-price-value');
  const badge   = document.getElementById('apt-price-badge');
  const stale   = document.getElementById('apt-price-stale');
  const meta    = document.getElementById('apt-price-meta');
  const changeEl = document.getElementById('apt-price-change');
  const updatedEl = document.getElementById('apt-price-updated');

  if (!valueEl) return;

  // Live price only — no custom override
  valueEl.textContent = '$' + (price < 1 ? price.toFixed(4) : price.toFixed(2));

  // Show live badge, hide stale
  if (badge)  badge.style.display  = 'inline-flex';
  if (stale)  stale.style.display  = 'none';
  if (meta)   meta.style.display   = '';

  // 24h change colouring
  if (changeEl && change24h !== undefined) {
    const sign  = change24h >= 0 ? '+' : '';
    changeEl.textContent  = sign + change24h.toFixed(2) + '%';
    changeEl.style.color  = change24h >= 0 ? 'var(--green)' : 'var(--red)';
  }

  // "Updated X ago" — refreshed by a small clock tick
  if (updatedEl) {
    updatedEl.textContent = 'just now';
    startAptPriceClock(updatedEl);
  }

  // Recalculate ROI with new price if calculator is visible
  if (document.getElementById('page-calculator').classList.contains('active')) {
    calcROI();
  }
}

function markAptPriceStale() {
  const badge = document.getElementById('apt-price-badge');
  const stale = document.getElementById('apt-price-stale');
  if (badge && _aptPrice) {
    badge.style.display = 'none';
    if (stale) stale.style.display = '';
  }
}

// ── Small clock that updates "Updated X ago" every 30s ───────
let _aptClockTimer = null;
function startAptPriceClock(el) {
  if (_aptClockTimer) clearInterval(_aptClockTimer);
  _aptClockTimer = setInterval(() => {
    if (!_aptPricedAt || !el) return;
    const secs = Math.round((Date.now() - _aptPricedAt) / 1000);
    el.textContent = secs < 60 ? secs + 's ago'
      : Math.floor(secs / 60) + 'm ago';
    // Mark stale after 3 minutes with no update
    if (secs > 180) markAptPriceStale();
  }, 30_000);
}


// ════════════════════════════════════════════════════════════════
// ON-CHAIN STATS (top strip on the tracker page)
// Served by /api/onchain-stats from live shelbynet data:
//   • Txns / min (measured from the latest 100 transactions)
//   • Audit epoch, Payment epoch, Staking epoch (contract resources)
// The old strip metrics (total blob events, placement groups, storage
// providers, slices) cannot be computed: the indexer exposes no events
// table and no user_transactions aggregate, and there is no on-chain
// provider registry.
// ════════════════════════════════════════════════════════════════

const ONCHAIN_STATS_API = `${API}/onchain-stats`;

let _lastOnchainStats = null;

async function fetchOnchainStats() {
  const result = await tryFetch(ONCHAIN_STATS_API);
  if (result?.ok && result.data) {
    renderOnchainStats(result.data, true);
    return;
  }
  // API unavailable — keep the last good values if any, else blanks.
  renderOnchainStats(
    _lastOnchainStats || { txnRatePerMin: null, auditEpoch: null, paymentEpoch: null, stakingEpoch: null },
    false,
  );
}

// ── Render the four stats strip ───────────────────────────────
function renderOnchainStats(stats, live) {
  _lastOnchainStats = stats;

  const fmt = n => (n === null || n === undefined) ? '—'
    : n >= 1_000_000 ? (n / 1_000_000).toFixed(2) + 'M'
    : n >= 1_000     ? n.toLocaleString()
    : String(n);

  const pairs = [
    ['stat-blob-events',      stats.txnRatePerMin,  'Txns / min'],
    ['stat-placement-groups', stats.auditEpoch,     'Audit epoch'],
    ['stat-storage-providers',stats.paymentEpoch,   'Payment epoch'],
    ['stat-slices',           stats.stakingEpoch,   'Staking epoch'],
  ];

  pairs.forEach(([id, val, label]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = `
      <div class="onchain-stat-val">${fmt(val)}</div>
      <div class="onchain-stat-label">
        ${label}
        ${live ? '<span class="onchain-live-dot" aria-hidden="true"></span>' : ''}
      </div>`;
  });

  // Update timestamp
  const ts = document.getElementById('onchainUpdated');
  if (ts) {
    ts.innerHTML = live
      ? `<i class="ti ti-check" aria-hidden="true"></i> Live · ${new Date().toLocaleTimeString()}`
      : `<i class="ti ti-alert-triangle" aria-hidden="true"></i> API unavailable · ${new Date().toLocaleTimeString()}`;
    ts.style.color = live ? 'var(--green-text)' : 'var(--yellow)';
  }

  // Animate values that changed
  const strip = document.getElementById('onchainStrip');
  if (strip) {
    strip.classList.remove('onchain-flash');
    void strip.offsetWidth; // reflow
    strip.classList.add('onchain-flash');
  }
}
