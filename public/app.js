'use strict';

let state = null;
let currentView = 'dashboard';

// View-local state
const dashFilter = {
  periodMode: 'all',
  refDate: todayISO(),
  startDate: '',
  endDate: '',
  waitress: 'Toutes',
  product: 'Tous'
};

let achatDraft = {
  date: todayISO(),
  supplier: '',
  lines: [{ product: '', crates: '', cratePrice: '', supplier: '' }]
};

let invDraft = {
  dateDebut: '',
  dateFin: todayISO(),
  physicalCounts: {},
  preview: null
};

let servDraft = {
  date: todayISO(),
  refDate: todayISO(),
  customStart: '',
  customEnd: '',
  selectedWaitress: '',
  lines: [{ waitress: '', amount: '', note: '' }]
};

let rentFilter = {
  startDate: '',
  endDate: ''
};

let selectedSalesPeriodId = '';

// Helpers
function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const numFmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const decFmt = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtNum(n) { return numFmt.format(Number(n || 0)); }
function fmtCur(n) { return `${numFmt.format(Number(n || 0))} ${esc(state?.settings?.currency || 'FCFA')}`; }
function fmtDec(n) { return decFmt.format(Number(n || 0)); }
function fmtPct(ratio) { return `${(Number(ratio || 0) * 100).toFixed(1).replace('.', ',')}%`; }
function fmtDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function getWeekBounds(iso) {
  const d = new Date((iso || todayISO()) + 'T00:00:00');
  const day = (d.getDay() + 6) % 7; // Mon=0..Sun=6
  const mon = new Date(d); mon.setDate(d.getDate() - day);
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  return { start: mon.toISOString().slice(0, 10), end: sun.toISOString().slice(0, 10) };
}

function getMonthBounds(iso) {
  const d = new Date((iso || todayISO()) + 'T00:00:00');
  const y = d.getFullYear();
  const m = d.getMonth();
  const start = `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const lastDay = new Date(y, m + 1, 0).getDate();
  const end = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

function resolvePeriodBounds(mode, refDate, startDate, endDate) {
  const ref = refDate || todayISO();
  if (mode === 'day') return { start: ref, end: ref };
  if (mode === 'week') return getWeekBounds(ref);
  if (mode === 'month') return getMonthBounds(ref);
  if (mode === 'custom') return { start: startDate || '2000-01-01', end: endDate || '2099-12-31' };
  return { start: '2000-01-01', end: '2099-12-31' };
}

function toast(msg, type = 'ok') {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur HTTP ${res.status}`);
  return data;
}

// Modal Helper
const dialogEl = document.getElementById('app-dialog');
document.getElementById('dialog-close').addEventListener('click', () => dialogEl.close());

function openModal({ title, bodyHtml, buttons }) {
  document.getElementById('dialog-title').textContent = title;
  document.getElementById('dialog-body').innerHTML = bodyHtml;
  const footer = document.getElementById('dialog-footer');
  footer.innerHTML = '';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = b.type || 'button';
    btn.className = `btn ${b.cls || 'btn-outline'}`;
    btn.textContent = b.label;
    btn.addEventListener('click', async () => {
      if (b.onClick) {
        const keepOpen = await b.onClick(dialogEl);
        if (keepOpen === true) return;
      }
      dialogEl.close();
    });
    footer.appendChild(btn);
  }
  dialogEl.showModal();
}

function confirmAction(title, message, onConfirm) {
  openModal({
    title,
    bodyHtml: `<p style="margin:0">${esc(message)}</p>`,
    buttons: [
      { label: 'Annuler', cls: 'btn-outline' },
      { label: 'Confirmer', cls: 'btn-danger', onClick: onConfirm }
    ]
  });
}

// Navigation
const VIEW_META = {
  dashboard: ['Tableau de bord exécutif', 'Vue globale séparant les ventes calculées par inventaires du suivi individuel des serveuses'],
  achats: ['Suivi journalier des achats', 'Saisissez vos achats en casiers puis cliquez sur Enregistrer pour conserver l\'historique'],
  inventaire: ['Inventaire physique & calcul des ventes', 'Renseignez le stock physique final et validez pour calculer les ventes de la période'],
  ventes: ['Ventes globales (liées aux inventaires)', 'Récupère automatiquement l\'inventaire validé et enregistre la période sans écraser l\'historique'],
  serveuses: ['Suivi indépendant des serveuses', 'Saisie quotidienne du chiffre d\'affaires individuel (jour / semaine / mois / cumul)'],
  depenses: ['Suivi des dépenses d\'exploitation', 'Registre quotidien par catégorie et mode de règlement'],
  rentabilite: ['Analyse des résultats & rentabilité (CMP)', 'Compte de résultat périodique au Coût Moyen Pondéré réel'],
  rapports: ['États et rapports imprimables (PDF)', 'Synthèse prête pour impression et archivage PDF'],
  parametres: ['Paramétrage général & synchronisation Excel', 'Produits, serveuses, catégories, import/export .xlsm/.xlsx et sauvegardes']
};

function switchView(view) {
  currentView = view;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${view}`);
  });
  const [title, sub] = VIEW_META[view] || ['Suivi Bar Pro', ''];
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = sub;
  renderCurrentView();
}

document.getElementById('main-nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-item');
  if (btn && btn.dataset.view) switchView(btn.dataset.view);
});

// Topbar actions
document.getElementById('btn-print-pdf').addEventListener('click', () => window.print());
document.getElementById('btn-export-excel').addEventListener('click', () => {
  toast('Génération du fichier Excel en cours...');
  window.location.href = '/api/excel/export';
});
document.getElementById('btn-sync-import').addEventListener('click', () => {
  confirmAction(
    'Importer depuis Excel',
    'Importer les données depuis Gestion_Suivi_Bar_Automatise.xlsm (une sauvegarde automatique sera créée avant import) ?',
    async () => {
      try {
        state = await api('/api/excel/import', { method: 'POST', body: '{}' });
        syncAfterStateChange();
        toast('Données importées depuis Excel avec succès.');
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  );
});

function syncAfterStateChange() {
  document.getElementById('sidebar-bar-name').textContent = state.settings?.barName || 'Suivi Bar Pro';

  // Pending ventes badge
  const badge = document.getElementById('badge-pending-ventes');
  const hasPending = Boolean(state.pendingInventoryPeriod && state.pendingInventoryPeriod.items?.length);
  const alreadySaved = hasPending && state.salesPeriods.some(
    (sp) => sp.dateDebut === state.pendingInventoryPeriod.dateDebut && sp.dateFin === state.pendingInventoryPeriod.dateFin
  );
  badge.classList.toggle('hidden', !(hasPending && !alreadySaved));

  // Sidebar stock alerts
  const alerts = (state.productStats || []).filter((p) => p.status !== 'Inactif' && p.stockStatus !== 'OK');
  const box = document.getElementById('sidebar-stock-alert');
  const txt = document.getElementById('sidebar-alert-text');
  box.classList.remove('warn', 'danger');
  if (alerts.some((a) => a.stockStatus === 'RUPTURE')) {
    box.classList.add('danger');
    txt.textContent = `${alerts.length} alerte(s) stock (rupture)`;
  } else if (alerts.length > 0) {
    box.classList.add('warn');
    txt.textContent = `${alerts.length} produit(s) stock faible`;
  } else {
    txt.textContent = 'Tous les stocks OK';
  }

  // Default inventory dateDebut from last validated inventory
  if (!invDraft.dateDebut && state.lastInventoryDate) {
    invDraft.dateDebut = state.lastInventoryDate;
  }
  if (!servDraft.selectedWaitress && state.waitresses.length) {
    servDraft.selectedWaitress = state.waitresses[0].name;
  }
  if (!selectedSalesPeriodId && state.salesPeriods.length) {
    selectedSalesPeriodId = state.salesPeriods[state.salesPeriods.length - 1].id;
  }

  renderCurrentView();
}

function renderCurrentView() {
  if (!state) return;
  const renderers = {
    dashboard: renderDashboard,
    achats: renderAchats,
    inventaire: renderInventaire,
    ventes: renderVentes,
    serveuses: renderServeuses,
    depenses: renderDepenses,
    rentabilite: renderRentabilite,
    rapports: renderRapports,
    parametres: renderParametres
  };
  (renderers[currentView] || renderDashboard)();
}

// ============================================================================
// SVG CHARTS (Zero-dependency, clean, crisp)
// ============================================================================
function svgBarChart(items, { color = '#14223d', horizontal = false, valueFmt = fmtNum } = {}) {
  if (!items.length) return '<div style="padding:28px;text-align:center;color:#64748b">Aucune donnée sur la période</div>';
  if (horizontal) {
    const rowH = 30;
    const w = 520;
    const h = Math.max(150, items.length * rowH + 24);
    const labelW = 135;
    const rawMax = Math.max(0, ...items.map((i) => Math.max(0, i.value)));
    const maxVal = rawMax > 0 ? rawMax : 100;
    const barMaxW = w - labelW - 85;
    let svg = `<svg viewBox="0 0 ${w} ${h}" role="img">`;
    items.forEach((it, idx) => {
      const y = 12 + idx * rowH;
      const bw = Math.max(2, (Math.max(0, it.value) / maxVal) * barMaxW);
      svg += `<text x="${labelW - 8}" y="${y + 16}" text-anchor="end" font-size="11.5" fill="#1e293b" font-weight="600">${esc(it.label.slice(0, 20))}</text>`;
      svg += `<rect x="${labelW}" y="${y + 3}" width="${bw}" height="18" rx="4" fill="${color}"><title>${esc(it.label)} : ${esc(valueFmt(it.value))}</title></rect>`;
      svg += `<text x="${labelW + bw + 6}" y="${y + 16}" font-size="11" fill="#475569" font-weight="600">${esc(valueFmt(it.value))}</text>`;
    });
    svg += '</svg>';
    return svg;
  } else {
    const w = 540, h = 210, padL = 52, padR = 16, padT = 18, padB = 34;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const rawMax = Math.max(0, ...items.map((i) => Math.max(0, i.value)));
    const maxVal = rawMax > 0 ? rawMax : 100;
    const step = plotW / items.length;
    const bw = Math.min(44, step * 0.62);
    let svg = `<svg viewBox="0 0 ${w} ${h}" role="img">`;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (plotH * g) / 4;
      const gv = Math.round(maxVal * (1 - g / 4));
      svg += `<line x1="${padL}" y1="${gy}" x2="${w - padR}" y2="${gy}" stroke="#e2e8f0" stroke-width="1"/>`;
      svg += `<text x="${padL - 6}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#64748b">${esc(fmtNum(gv))}</text>`;
    }
    items.forEach((it, idx) => {
      const val = Math.max(0, it.value);
      const bh = (val / maxVal) * plotH;
      const x = padL + idx * step + (step - bw) / 2;
      const y = padT + plotH - bh;
      svg += `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(1, bh)}" rx="4" fill="${color}"><title>${esc(it.label)} : ${esc(valueFmt(it.value))}</title></rect>`;
      svg += `<text x="${x + bw / 2}" y="${h - 12}" text-anchor="middle" font-size="10.5" fill="#334155">${esc(it.label)}</text>`;
    });
    svg += '</svg>';
    return svg;
  }
}

function svgDualColumnChart(items, { colorA = '#1d4ed8', colorB = '#15803d', labelA = 'Série A', labelB = 'Série B' } = {}) {
  const w = 540, h = 210, padL = 52, padR = 16, padT = 18, padB = 34;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const rawMax = Math.max(0, ...items.flatMap((i) => [Math.max(0, i.a), Math.max(0, i.b)]));
  const maxVal = rawMax > 0 ? rawMax : 100;
  const step = plotW / Math.max(1, items.length);
  const bw = Math.min(18, step * 0.34);
  let svg = `<svg viewBox="0 0 ${w} ${h}" role="img">`;
  for (let g = 0; g <= 4; g++) {
    const gy = padT + (plotH * g) / 4;
    const gv = Math.round(maxVal * (1 - g / 4));
    svg += `<line x1="${padL}" y1="${gy}" x2="${w - padR}" y2="${gy}" stroke="#e2e8f0" stroke-width="1"/>`;
    svg += `<text x="${padL - 6}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#64748b">${esc(fmtNum(gv))}</text>`;
  }
  items.forEach((it, idx) => {
    const cx = padL + idx * step + step / 2;
    const ha = (Math.max(0, it.a) / maxVal) * plotH;
    const hb = (Math.max(0, it.b) / maxVal) * plotH;
    svg += `<rect x="${cx - bw - 1}" y="${padT + plotH - ha}" width="${bw}" height="${Math.max(1, ha)}" rx="3" fill="${colorA}"><title>${esc(it.label)} — ${esc(labelA)} : ${esc(fmtNum(it.a))}</title></rect>`;
    svg += `<rect x="${cx + 1}" y="${padT + plotH - hb}" width="${bw}" height="${Math.max(1, hb)}" rx="3" fill="${colorB}"><title>${esc(it.label)} — ${esc(labelB)} : ${esc(fmtNum(it.b))}</title></rect>`;
    svg += `<text x="${cx}" y="${h - 12}" text-anchor="middle" font-size="10.5" fill="#334155">${esc(it.label)}</text>`;
  });
  svg += '</svg>';
  svg += `<div class="chart-legend"><span class="legend-item"><span class="legend-swatch" style="background:${colorA}"></span>${esc(labelA)}</span><span class="legend-item"><span class="legend-swatch" style="background:${colorB}"></span>${esc(labelB)}</span></div>`;
  return svg;
}

// ============================================================================
// 1. DASHBOARD
// ============================================================================
function renderDashboard() {
  const el = document.getElementById('view-dashboard');
  const { start, end } = resolvePeriodBounds(dashFilter.periodMode, dashFilter.refDate, dashFilter.startDate, dashFilter.endDate);
  const prodFilter = dashFilter.product;
  const servFilter = dashFilter.waitress;
  const refYear = Number((dashFilter.refDate || todayISO()).slice(0, 4));
  const refMonth = getMonthBounds(dashFilter.refDate || todayISO());

  // Inventory-based sales in range (strictly independent of waitress sales)
  let invCA = 0, invQty = 0, invCogs = 0;
  const prodAgg = new Map();
  for (const sp of state.salesPeriods) {
    if (sp.dateFin < start || sp.dateFin > end) continue;
    for (const it of (sp.items || [])) {
      if (prodFilter !== 'Tous' && it.product !== prodFilter) continue;
      invQty += Number(it.soldQty || 0);
      invCA += Number(it.revenue || 0);
      invCogs += Number(it.cogs || 0);
      prodAgg.set(it.product, (prodAgg.get(it.product) || 0) + Number(it.revenue || 0));
    }
  }
  const invMargin = invCA - invCogs;

  const purchasesInRange = state.purchases.filter((a) => a.date >= start && a.date <= end && (prodFilter === 'Tous' || a.product === prodFilter));
  const totAchats = purchasesInRange.reduce((s, a) => s + Number(a.totalAmount || 0), 0);
  const totAchatsBtlles = purchasesInRange.reduce((s, a) => s + Number(a.bottles || 0), 0);

  const expensesInRange = state.expenses.filter((d) => d.date >= start && d.date <= end);
  const totDepenses = expensesInRange.reduce((s, d) => s + Number(d.amount || 0), 0);
  const netResult = invMargin - totDepenses;

  const relevantStats = (state.productStats || []).filter((p) => prodFilter === 'Tous' || p.name === prodFilter);
  const stockBtlles = relevantStats.reduce((s, p) => s + p.currentStock, 0);
  const stockVal = relevantStats.reduce((s, p) => s + p.stockValue, 0);

  // Independent waitress sales
  const wsInRange = state.waitressSales.filter((w) => w.date >= start && w.date <= end && (servFilter === 'Toutes' || w.waitress === servFilter));
  const wsPeriodCA = wsInRange.reduce((s, w) => s + Number(w.amount || 0), 0);
  const wsMonthCA = state.waitressSales
    .filter((w) => w.date >= refMonth.start && w.date <= refMonth.end && (servFilter === 'Toutes' || w.waitress === servFilter))
    .reduce((s, w) => s + Number(w.amount || 0), 0);
  const wsGlobalCA = state.waitressSales
    .filter((w) => servFilter === 'Toutes' || w.waitress === servFilter)
    .reduce((s, w) => s + Number(w.amount || 0), 0);

  const gapControl = invCA - wsPeriodCA;

  // Chart datasets
  const perItems = state.salesPeriods.slice(-12).map((sp) => ({
    label: `${sp.id} (${fmtDate(sp.dateFin).slice(0, 5)})`,
    value: prodFilter === 'Tous'
      ? Number(sp.totalRevenue || 0)
      : (sp.items || []).filter((i) => i.product === prodFilter).reduce((s, x) => s + Number(x.revenue || 0), 0)
  }));

  const MONTHS = ['jan', 'fév', 'mar', 'avr', 'mai', 'jun', 'jul', 'aoû', 'sep', 'oct', 'nov', 'déc'];
  const monthlyMargins = [];
  const monthlyAchDep = [];
  for (let m = 1; m <= 12; m++) {
    const ms = `${refYear}-${String(m).padStart(2, '0')}`;
    let mRev = 0, mCogs = 0;
    for (const sp of state.salesPeriods) {
      if (!sp.dateFin.startsWith(ms)) continue;
      for (const it of (sp.items || [])) {
        if (prodFilter !== 'Tous' && it.product !== prodFilter) continue;
        mRev += Number(it.revenue || 0);
        mCogs += Number(it.cogs || 0);
      }
    }
    const mDep = state.expenses.filter((d) => d.date.startsWith(ms)).reduce((s, d) => s + Number(d.amount || 0), 0);
    const mAch = state.purchases.filter((a) => a.date.startsWith(ms) && (prodFilter === 'Tous' || a.product === prodFilter)).reduce((s, a) => s + Number(a.totalAmount || 0), 0);
    monthlyMargins.push({ label: MONTHS[m - 1], a: mRev - mCogs, b: (mRev - mCogs) - mDep });
    monthlyAchDep.push({ label: MONTHS[m - 1], a: mAch, b: mDep });
  }

  const waitressList = state.waitresses.filter((w) => w.status !== 'Inactif');
  const wsMonthlyChart = waitressList.map((w) => ({
    label: w.name,
    value: state.waitressSales.filter((s) => s.waitress === w.name && s.date >= refMonth.start && s.date <= refMonth.end).reduce((sum, x) => sum + Number(x.amount || 0), 0)
  }));
  const wsCumulChart = waitressList.map((w) => ({
    label: w.name,
    value: state.waitressSales.filter((s) => s.waitress === w.name).reduce((sum, x) => sum + Number(x.amount || 0), 0)
  }));

  const topProdChart = [...prodAgg.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([label, value]) => ({ label, value }));

  el.innerHTML = `
    <div class="card">
      <div class="filter-bar">
        <div class="field">
          <label for="df-mode">Période</label>
          <select id="df-mode">
            <option value="all" ${dashFilter.periodMode === 'all' ? 'selected' : ''}>Tout l'historique</option>
            <option value="day" ${dashFilter.periodMode === 'day' ? 'selected' : ''}>Jour</option>
            <option value="week" ${dashFilter.periodMode === 'week' ? 'selected' : ''}>Semaine</option>
            <option value="month" ${dashFilter.periodMode === 'month' ? 'selected' : ''}>Mois</option>
            <option value="custom" ${dashFilter.periodMode === 'custom' ? 'selected' : ''}>Période personnalisée</option>
          </select>
        </div>
        <div class="field">
          <label for="df-ref">Date réf.</label>
          <input id="df-ref" type="date" value="${esc(dashFilter.refDate)}" />
        </div>
        <div class="field ${dashFilter.periodMode === 'custom' ? '' : 'hidden'}" id="df-custom-wrap-1">
          <label for="df-start">Début</label>
          <input id="df-start" type="date" value="${esc(dashFilter.startDate)}" />
        </div>
        <div class="field ${dashFilter.periodMode === 'custom' ? '' : 'hidden'}" id="df-custom-wrap-2">
          <label for="df-end">Fin</label>
          <input id="df-end" type="date" value="${esc(dashFilter.endDate)}" />
        </div>
        <div class="field">
          <label for="df-serv">Serveuse (suivi indép.)</label>
          <select id="df-serv">
            <option value="Toutes">Toutes</option>
            ${state.waitresses.map((w) => `<option value="${esc(w.name)}" ${dashFilter.waitress === w.name ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="df-prod">Produit (inventaires)</label>
          <select id="df-prod">
            <option value="Tous">Tous</option>
            ${state.products.map((p) => `<option value="${esc(p.name)}" ${dashFilter.product === p.name ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>

    <div class="kpi-section-label">1. Résultats globaux du bar (calculés à partir des inventaires validés)</div>
    <div class="grid-4" style="margin-bottom:14px">
      <div class="kpi-card">
        <div class="kpi-top">CA Global (Inventaires)</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(invCA)}</div>
          <div class="kpi-foot">${fmtNum(invQty)} bouteille(s) vendue(s)</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top teal">Total des Achats</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(totAchats)}</div>
          <div class="kpi-foot">${fmtNum(totAchatsBtlles)} bouteille(s) achetée(s)</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top blue">Marge Brute (CMP)</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(invMargin)}</div>
          <div class="kpi-foot">Taux : ${invCA ? fmtPct(invMargin / invCA) : '0,0%'} | Coût : ${fmtNum(invCogs)}</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top green">Résultat Net après Dépenses</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(netResult)}</div>
          <div class="kpi-foot">Dépenses : ${fmtNum(totDepenses)} | Net : ${invCA ? fmtPct(netResult / invCA) : '0,0%'}</div>
        </div>
      </div>
    </div>

    <div class="kpi-section-label">2. Suivi indépendant des serveuses &amp; état des stocks</div>
    <div class="grid-4" style="margin-bottom:18px">
      <div class="kpi-card">
        <div class="kpi-top pink">CA Serveuses (Période)</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(wsPeriodCA)}</div>
          <div class="kpi-foot">Cumul historique : ${fmtCur(wsGlobalCA)}</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top pink">CA Serveuses (Mois réf.)</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(wsMonthCA)}</div>
          <div class="kpi-foot">Suivi individuel indépendant</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top purple">Stock Disponible &amp; Valeur (CMP)</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(stockVal)}</div>
          <div class="kpi-foot">${fmtNum(stockBtlles)} bouteille(s) en stock</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top navy-med">Contrôle Inventaires vs Serveuses</div>
        <div class="kpi-body">
          <div class="kpi-value">${fmtCur(gapControl)}</div>
          <div class="kpi-foot">${gapControl === 0 ? 'Équilibre parfait' : (gapControl > 0 ? 'CA Inventaires > Encaissements serveuses' : 'CA Serveuses > CA Inventaires')}</div>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">Chiffre d'affaires par période d'inventaire</h3><div class="card-sub">Basé sur les périodes enregistrées dans Ventes</div></div></div>
        <div class="chart-box">${svgBarChart(perItems, { color: '#14223d' })}</div>
      </div>
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">Évolution mensuelle des marges (${refYear})</h3><div class="card-sub">Marge brute CMP vs Résultat net après dépenses</div></div></div>
        <div class="chart-box">${svgDualColumnChart(monthlyMargins, { colorA: '#1d4ed8', colorB: '#15803d', labelA: 'Marge brute', labelB: 'Résultat net' })}</div>
      </div>
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">CA mensuel de chaque serveuse</h3><div class="card-sub">Suivi indépendant — mois de ${esc(fmtDate(refMonth.start).slice(3))}</div></div></div>
        <div class="chart-box">${svgBarChart(wsMonthlyChart, { color: '#be185d', horizontal: true })}</div>
      </div>
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">Cumul global des ventes par serveuse</h3><div class="card-sub">Total cumulé depuis le démarrage</div></div></div>
        <div class="chart-box">${svgBarChart(wsCumulChart, { color: '#c89b3c', horizontal: true })}</div>
      </div>
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">Top 10 produits les plus vendus (Inventaires)</h3><div class="card-sub">Classement par chiffre d'affaires sur la période filtrée</div></div></div>
        <div class="chart-box">${svgBarChart(topProdChart, { color: '#0f766e', horizontal: true })}</div>
      </div>
      <div class="card">
        <div class="card-header"><div><h3 class="card-title">Évolution mensuelle des achats &amp; dépenses (${refYear})</h3><div class="card-sub">Flux d'approvisionnement et charges d'exploitation</div></div></div>
        <div class="chart-box">${svgDualColumnChart(monthlyAchDep, { colorA: '#0f766e', colorB: '#b45309', labelA: 'Achats', labelB: 'Dépenses' })}</div>
      </div>
    </div>
  `;

  el.querySelector('#df-mode').addEventListener('change', (e) => { dashFilter.periodMode = e.target.value; renderDashboard(); });
  el.querySelector('#df-ref').addEventListener('change', (e) => { dashFilter.refDate = e.target.value; renderDashboard(); });
  el.querySelector('#df-start').addEventListener('change', (e) => { dashFilter.startDate = e.target.value; renderDashboard(); });
  el.querySelector('#df-end').addEventListener('change', (e) => { dashFilter.endDate = e.target.value; renderDashboard(); });
  el.querySelector('#df-serv').addEventListener('change', (e) => { dashFilter.waitress = e.target.value; renderDashboard(); });
  el.querySelector('#df-prod').addEventListener('change', (e) => { dashFilter.product = e.target.value; renderDashboard(); });
}

// ============================================================================
// 2. ACHATS
// ============================================================================
function renderAchats() {
  const el = document.getElementById('view-achats');
  const activeProds = state.products.filter((p) => p.status !== 'Inactif');
  const threshold = Number(state.settings?.priceAlertThreshold ?? 0.2);
  const today = todayISO();
  const wk = getWeekBounds(today);
  const mo = getMonthBounds(today);

  const sumAmt = (fn) => state.purchases.filter(fn).reduce((s, a) => s + Number(a.totalAmount || 0), 0);
  const dayAmt = sumAmt((a) => a.date === today);
  const wkAmt = sumAmt((a) => a.date >= wk.start && a.date <= wk.end);
  const moAmt = sumAmt((a) => a.date >= mo.start && a.date <= mo.end);
  const allAmt = sumAmt(() => true);

  let draftTotal = 0;
  const rowsHtml = achatDraft.lines.map((line, idx) => {
    const prod = state.products.find((p) => p.name === line.product);
    const btlPerCrate = prod ? Number(prod.bottlesPerCrate) : 0;
    const refPrice = prod ? Number(prod.refCratePrice) : 0;
    const crates = Number(line.crates || 0);
    const bottles = crates * btlPerCrate;
    const usedPrice = line.cratePrice !== '' ? Number(line.cratePrice) : refPrice;
    const amount = crates > 0 ? crates * usedPrice : 0;
    draftTotal += amount;
    const priceDiff = refPrice > 0 && line.cratePrice !== '' ? Math.abs(usedPrice - refPrice) / refPrice : 0;
    const varBadge = priceDiff > threshold ? '<span class="badge badge-warn">Variation prix</span>' : '';

    return `
      <tr data-idx="${idx}">
        <td>
          <select class="ach-prod">
            <option value="">-- Sélectionner --</option>
            ${activeProds.map((p) => `<option value="${esc(p.name)}" ${line.product === p.name ? 'selected' : ''}>${esc(p.name)} (${esc(p.format)})</option>`).join('')}
          </select>
        </td>
        <td class="center">${btlPerCrate || '-'}</td>
        <td><input type="number" min="0.5" step="0.5" class="ach-crates num" value="${esc(line.crates)}" placeholder="0" /></td>
        <td class="num">${bottles ? fmtNum(bottles) : '-'}</td>
        <td class="num">${refPrice ? fmtNum(refPrice) : '-'}</td>
        <td><input type="number" min="0" step="50" class="ach-price num" value="${esc(line.cratePrice)}" placeholder="${refPrice || 'Prix'}" /></td>
        <td class="num"><strong>${amount ? fmtNum(amount) : '-'}</strong> ${varBadge}</td>
        <td><input type="text" class="ach-sup" value="${esc(line.supplier)}" placeholder="Fournisseur" /></td>
        <td class="center"><button type="button" class="btn btn-outline btn-sm ach-del-line" title="Retirer">✕</button></td>
      </tr>
    `;
  }).join('');

  const sortedHistory = [...state.purchases].sort((a, b) => b.date.localeCompare(a.date));

  el.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      <div class="kpi-card"><div class="kpi-top teal">Achats aujourd'hui</div><div class="kpi-body"><div class="kpi-value">${fmtCur(dayAmt)}</div></div></div>
      <div class="kpi-card"><div class="kpi-top teal">Achats cette semaine</div><div class="kpi-body"><div class="kpi-value">${fmtCur(wkAmt)}</div></div></div>
      <div class="kpi-card"><div class="kpi-top teal">Achats ce mois</div><div class="kpi-body"><div class="kpi-value">${fmtCur(moAmt)}</div></div></div>
      <div class="kpi-card"><div class="kpi-top">Cumul global achats</div><div class="kpi-body"><div class="kpi-value">${fmtCur(allAmt)}</div></div></div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Bordereau d'enregistrement des achats</h3>
          <div class="card-sub">Les nouveaux achats s'ajoutent à l'historique sans jamais écraser les précédents.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-outline" id="btn-ach-add-line">+ Ajouter une ligne</button>
          <button type="button" class="btn btn-teal" id="btn-ach-save">ENREGISTRER L'ACHAT</button>
        </div>
      </div>

      <div class="filter-bar" style="margin-bottom:14px">
        <div class="field">
          <label for="ach-date">Date de l'achat *</label>
          <input id="ach-date" type="date" value="${esc(achatDraft.date)}" />
        </div>
        <div class="field grow">
          <label for="ach-sup">Fournisseur par défaut (facultatif)</label>
          <input id="ach-sup" type="text" value="${esc(achatDraft.supplier)}" placeholder="Ex: SOBEBRA, Grossiste..." />
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Produit</th>
              <th class="center">Btlles/casier</th>
              <th class="num">Casiers *</th>
              <th class="num">Bouteilles</th>
              <th class="num">Prix réf.</th>
              <th class="num">Prix casier (si diff.)</th>
              <th class="num">Montant</th>
              <th>Fournisseur</th>
              <th class="center">Action</th>
            </tr>
          </thead>
          <tbody id="ach-draft-body">${rowsHtml}</tbody>
          <tfoot>
            <tr>
              <td colspan="6" class="num">TOTAL BORDEREAU EN COURS</td>
              <td class="num">${fmtCur(draftTotal)}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">Historique complet des achats (${sortedHistory.length})</h3><div class="card-sub">Les variations de prix par rapport au tarif de référence sont conservées pour le calcul du CMP</div></div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th><th>Produit</th><th class="num">Casiers</th><th class="num">Bouteilles</th>
              <th class="num">Prix casier</th><th class="num">Coût unit.</th><th class="num">Montant total</th><th>Fournisseur</th><th class="center">Contrôle</th><th class="center">Action</th>
            </tr>
          </thead>
          <tbody>
            ${sortedHistory.length ? sortedHistory.map((a) => {
              const p = state.products.find((x) => x.name === a.product);
              const unitCost = a.bottles > 0 ? a.totalAmount / a.bottles : 0;
              const diff = p && p.refCratePrice > 0 ? Math.abs(a.cratePrice - p.refCratePrice) / p.refCratePrice : 0;
              const badge = diff > threshold ? '<span class="badge badge-warn">Variation prix</span>' : '<span class="badge badge-ok">OK</span>';
              return `
                <tr>
                  <td>${fmtDate(a.date)}</td>
                  <td><strong>${esc(a.product)}</strong></td>
                  <td class="num">${fmtNum(a.crates)}</td>
                  <td class="num">${fmtNum(a.bottles)}</td>
                  <td class="num">${fmtNum(a.cratePrice)}</td>
                  <td class="num">${fmtDec(unitCost)}</td>
                  <td class="num"><strong>${fmtCur(a.totalAmount)}</strong></td>
                  <td>${esc(a.supplier || '-')}</td>
                  <td class="center">${badge}</td>
                  <td class="center"><button type="button" class="btn btn-outline btn-sm btn-del-ach" data-id="${esc(a.id)}">Supprimer</button></td>
                </tr>`;
            }).join('') : '<tr><td colspan="10" class="center" style="padding:20px;color:#64748b">Aucun achat enregistré.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#ach-date').addEventListener('change', (e) => { achatDraft.date = e.target.value; });
  el.querySelector('#ach-sup').addEventListener('input', (e) => { achatDraft.supplier = e.target.value; });
  el.querySelector('#btn-ach-add-line').addEventListener('click', () => {
    achatDraft.lines.push({ product: '', crates: '', cratePrice: '', supplier: '' });
    renderAchats();
  });

  el.querySelectorAll('#ach-draft-body tr').forEach((tr) => {
    const idx = Number(tr.dataset.idx);
    tr.querySelector('.ach-prod').addEventListener('change', (e) => { achatDraft.lines[idx].product = e.target.value; renderAchats(); });
    tr.querySelector('.ach-crates').addEventListener('input', (e) => { achatDraft.lines[idx].crates = e.target.value; });
    tr.querySelector('.ach-crates').addEventListener('change', () => renderAchats());
    tr.querySelector('.ach-price').addEventListener('input', (e) => { achatDraft.lines[idx].cratePrice = e.target.value; });
    tr.querySelector('.ach-price').addEventListener('change', () => renderAchats());
    tr.querySelector('.ach-sup').addEventListener('input', (e) => { achatDraft.lines[idx].supplier = e.target.value; });
    tr.querySelector('.ach-del-line').addEventListener('click', () => {
      if (achatDraft.lines.length > 1) achatDraft.lines.splice(idx, 1);
      else achatDraft.lines[0] = { product: '', crates: '', cratePrice: '', supplier: '' };
      renderAchats();
    });
  });

  el.querySelector('#btn-ach-save').addEventListener('click', async () => {
    try {
      state = await api('/api/purchases/batch', {
        method: 'POST',
        body: JSON.stringify({ date: achatDraft.date, supplier: achatDraft.supplier, lines: achatDraft.lines })
      });
      achatDraft = { date: achatDraft.date, supplier: '', lines: [{ product: '', crates: '', cratePrice: '', supplier: '' }] };
      syncAfterStateChange();
      toast('Achat enregistré dans la base.');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  el.querySelectorAll('.btn-del-ach').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmAction('Supprimer cet achat', 'Confirmer la suppression de cette ligne d\'achat ?', async () => {
        try {
          state = await api(`/api/purchases/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
          syncAfterStateChange();
          toast('Achat supprimé.');
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  });
}

// ============================================================================
// 3. INVENTAIRE
// ============================================================================
async function loadInventoryPreview() {
  if (!invDraft.dateDebut || !invDraft.dateFin) return;
  try {
    invDraft.preview = await api('/api/inventories/preview', {
      method: 'POST',
      body: JSON.stringify({
        dateDebut: invDraft.dateDebut,
        dateFin: invDraft.dateFin,
        physicalCounts: invDraft.physicalCounts
      })
    });
  } catch (err) {
    invDraft.preview = null;
    toast(err.message, 'err');
  }
}

async function renderInventaire() {
  const el = document.getElementById('view-inventaire');
  if (!invDraft.dateDebut) invDraft.dateDebut = state.lastInventoryDate || todayISO();
  if (!invDraft.preview && invDraft.dateDebut && invDraft.dateFin && invDraft.dateFin >= invDraft.dateDebut) {
    await loadInventoryPreview();
  }

  const prev = invDraft.preview;
  const items = prev ? prev.items : [];
  const totals = prev ? prev.totals : { soldQty: 0, revenue: 0, cogs: 0, margin: 0 };

  el.innerHTML = `
    <div class="notice">
      <span><strong>Principe :</strong> L'inventaire calcule les ventes globales du bar : <em>Qté vendue = (Stock début + Achats période) − Stock physique final</em>. La validation transmet automatiquement la période à la feuille <strong>Ventes</strong>.</span>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Saisie du nouvel inventaire physique</h3>
          <div class="card-sub">${prev?.linkedPriorInventory ? 'Enchaînement automatique depuis le stock physique du dernier inventaire validé.' : 'Premier inventaire : reprend le stock initial paramétré et les achats jusqu\'à la date de fin.'}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-outline" id="btn-inv-calc">Actualiser aperçu</button>
          <button type="button" class="btn btn-purple" id="btn-inv-validate">VALIDER L'INVENTAIRE</button>
        </div>
      </div>

      <div class="filter-bar" style="margin-bottom:14px">
        <div class="field">
          <label for="inv-d1">Date dernier inventaire *</label>
          <input id="inv-d1" type="date" value="${esc(invDraft.dateDebut)}" />
        </div>
        <div class="field">
          <label for="inv-d2">Date nouvel inventaire *</label>
          <input id="inv-d2" type="date" value="${esc(invDraft.dateFin)}" />
        </div>
        <div class="field">
          <label>Qté vendue calculée</label>
          <input type="text" readonly value="${fmtNum(totals.soldQty)} btlles" />
        </div>
        <div class="field">
          <label>CA global calculé</label>
          <input type="text" readonly value="${fmtCur(totals.revenue)}" />
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th><th>Produit</th><th>Format</th>
              <th class="num">Stock début</th><th class="num">Achats période</th><th class="num">Stock dispo</th>
              <th class="num" style="min-width:130px">Stock physique final *</th>
              <th class="num">Qté vendue</th><th class="num">Prix vente</th><th class="num">CA période</th>
              <th class="num">CMP</th><th class="num">Marge brute</th><th class="center">Statut</th>
            </tr>
          </thead>
          <tbody>
            ${items.length ? items.map((it) => {
              const badge = it.controlStatus === 'OK'
                ? '<span class="badge badge-ok">OK</span>'
                : (it.controlStatus === 'VENTE NÉG.' ? '<span class="badge badge-danger">Vente nég.</span>' : '<span class="badge badge-warn">À compter</span>');
              return `
                <tr>
                  <td>${esc(it.code)}</td>
                  <td><strong>${esc(it.product)}</strong></td>
                  <td>${esc(it.format)}</td>
                  <td class="num">${fmtNum(it.openingStock)}</td>
                  <td class="num">${fmtNum(it.purchasesQty)}</td>
                  <td class="num"><strong>${fmtNum(it.availableStock)}</strong></td>
                  <td><input type="number" min="0" step="1" class="inv-phys num" data-prod="${esc(it.product)}" value="${it.physicalStock !== null ? esc(it.physicalStock) : ''}" placeholder="Comptage..." /></td>
                  <td class="num"><strong>${it.soldQty !== null ? fmtNum(it.soldQty) : '-'}</strong></td>
                  <td class="num">${fmtNum(it.salePrice)}</td>
                  <td class="num"><strong>${it.revenue !== null ? fmtNum(it.revenue) : '-'}</strong></td>
                  <td class="num">${fmtDec(it.cmp)}</td>
                  <td class="num">${it.margin !== null ? fmtNum(it.margin) : '-'}</td>
                  <td class="center">${badge}</td>
                </tr>`;
            }).join('') : '<tr><td colspan="13" class="center" style="padding:20px;color:#64748b">Ajoutez d\'abord des produits dans Paramètres.</td></tr>'}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="7" class="num">TOTAUX PÉRIODE</td>
              <td class="num">${fmtNum(totals.soldQty)}</td>
              <td></td>
              <td class="num">${fmtCur(totals.revenue)}</td>
              <td></td>
              <td class="num">${fmtCur(totals.margin)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">Historique des inventaires validés (${state.inventories.length})</h3></div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>ID</th><th>Date début</th><th>Date fin</th><th class="num">Produits comptés</th><th class="num">Qté vendue</th><th class="num">CA calculé</th><th class="num">Marge brute</th><th>Validé le</th></tr>
          </thead>
          <tbody>
            ${state.inventories.length ? [...state.inventories].reverse().map((inv) => {
              const q = (inv.items || []).reduce((s, x) => s + Number(x.soldQty || 0), 0);
              const ca = (inv.items || []).reduce((s, x) => s + Number(x.revenue || 0), 0);
              const mrg = (inv.items || []).reduce((s, x) => s + Number(x.margin || 0), 0);
              return `<tr>
                <td><strong>${esc(inv.id)}</strong></td>
                <td>${fmtDate(inv.dateDebut)}</td>
                <td>${fmtDate(inv.dateFin)}</td>
                <td class="num">${(inv.items || []).length}</td>
                <td class="num">${fmtNum(q)}</td>
                <td class="num"><strong>${fmtCur(ca)}</strong></td>
                <td class="num">${fmtCur(mrg)}</td>
                <td>${fmtDate(inv.validatedAt)}</td>
              </tr>`;
            }).join('') : '<tr><td colspan="8" class="center" style="padding:18px;color:#64748b">Aucun inventaire validé pour le moment.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#inv-d1').addEventListener('change', async (e) => {
    invDraft.dateDebut = e.target.value;
    await loadInventoryPreview();
    renderInventaire();
  });
  el.querySelector('#inv-d2').addEventListener('change', async (e) => {
    invDraft.dateFin = e.target.value;
    await loadInventoryPreview();
    renderInventaire();
  });
  el.querySelector('#btn-inv-calc').addEventListener('click', async () => {
    await loadInventoryPreview();
    renderInventaire();
  });
  el.querySelectorAll('.inv-phys').forEach((inp) => {
    inp.addEventListener('input', (e) => { invDraft.physicalCounts[e.target.dataset.prod] = e.target.value; });
    inp.addEventListener('change', async () => { await loadInventoryPreview(); renderInventaire(); });
  });

  el.querySelector('#btn-inv-validate').addEventListener('click', async () => {
    try {
      state = await api('/api/inventories/validate', {
        method: 'POST',
        body: JSON.stringify({
          dateDebut: invDraft.dateDebut,
          dateFin: invDraft.dateFin,
          physicalCounts: invDraft.physicalCounts
        })
      });
      invDraft = { dateDebut: state.lastInventoryDate || invDraft.dateFin, dateFin: todayISO(), physicalCounts: {}, preview: null };
      syncAfterStateChange();
      toast('Inventaire validé ! Vérifiez les ventes et cliquez sur ENREGISTRER LA PÉRIODE.');
      switchView('ventes');
    } catch (err) {
      toast(err.message, 'err');
    }
  });
}

// ============================================================================
// 4. VENTES (LIÉES À INVENTAIRE)
// ============================================================================
function renderVentes() {
  const el = document.getElementById('view-ventes');
  const pending = state.pendingInventoryPeriod;
  const alreadySaved = pending && state.salesPeriods.some(
    (sp) => sp.dateDebut === pending.dateDebut && sp.dateFin === pending.dateFin
  );

  const cumQty = state.salesPeriods.reduce((s, p) => s + Number(p.totalQty || 0), 0);
  const cumCA = state.salesPeriods.reduce((s, p) => s + Number(p.totalRevenue || 0), 0);
  const cumMargin = state.salesPeriods.reduce((s, p) => s + Number(p.totalMargin || 0), 0);

  const activePeriod = state.salesPeriods.find((sp) => sp.id === selectedSalesPeriodId) || state.salesPeriods[state.salesPeriods.length - 1] || null;

  el.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      <div class="kpi-card"><div class="kpi-top">Périodes enregistrées</div><div class="kpi-body"><div class="kpi-value">${state.salesPeriods.length}</div></div></div>
      <div class="kpi-card"><div class="kpi-top blue">Qté vendue cumulée (Inv.)</div><div class="kpi-body"><div class="kpi-value">${fmtNum(cumQty)} btlles</div></div></div>
      <div class="kpi-card"><div class="kpi-top blue">CA global cumulé (Inv.)</div><div class="kpi-body"><div class="kpi-value">${fmtCur(cumCA)}</div></div></div>
      <div class="kpi-card"><div class="kpi-top green">Marge brute cumulée</div><div class="kpi-body"><div class="kpi-value">${fmtCur(cumMargin)}</div></div></div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">1. Période récupérée depuis l'inventaire validé</h3>
          <div class="card-sub">Vérifiez les quantités vendues et le chiffre d'affaires calculé, puis cliquez sur Enregistrer la période.</div>
        </div>
        ${pending ? `<button type="button" class="btn btn-blue" id="btn-save-sales-period">${alreadySaved ? 'METTRE À JOUR LA PÉRIODE' : 'ENREGISTRER LA PÉRIODE'}</button>` : ''}
      </div>

      ${pending ? `
        <div class="notice ${alreadySaved ? 'success' : 'warn'}">
          <span>Période du <strong>${fmtDate(pending.dateDebut)}</strong> au <strong>${fmtDate(pending.dateFin)}</strong> — ${alreadySaved ? 'Déjà enregistrée dans l\'historique.' : 'Prête à enregistrer dans l\'historique.'}</span>
          <span><strong>CA période : ${fmtCur(pending.totals?.revenue || 0)}</strong></span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produit</th><th>Format</th><th class="num">Stock début</th><th class="num">Achats</th>
                <th class="num">Stock final</th><th class="num">Qté vendue</th><th class="num">Prix unit.</th>
                <th class="num">Chiffre d'affaires</th><th class="num">Coût CMP</th><th class="num">Marge brute</th>
              </tr>
            </thead>
            <tbody>
              ${pending.items.map((it) => `
                <tr>
                  <td><strong>${esc(it.product)}</strong></td>
                  <td>${esc(it.format)}</td>
                  <td class="num">${fmtNum(it.openingStock)}</td>
                  <td class="num">${fmtNum(it.purchasesQty)}</td>
                  <td class="num">${fmtNum(it.physicalStock)}</td>
                  <td class="num"><strong>${fmtNum(it.soldQty)}</strong></td>
                  <td class="num">${fmtNum(it.salePrice)}</td>
                  <td class="num"><strong>${fmtCur(it.revenue)}</strong></td>
                  <td class="num">${fmtNum(it.cogs)}</td>
                  <td class="num">${fmtNum(it.margin)}</td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="5" class="num">TOTAUX PÉRIODE</td>
                <td class="num">${fmtNum(pending.totals?.soldQty || 0)}</td>
                <td></td>
                <td class="num">${fmtCur(pending.totals?.revenue || 0)}</td>
                <td class="num">${fmtCur(pending.totals?.cogs || 0)}</td>
                <td class="num">${fmtCur(pending.totals?.margin || 0)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : '<div class="notice">Aucun inventaire validé en attente. Rendez-vous dans <strong>Inventaire</strong>, saisissez le stock physique final et cliquez sur <strong>VALIDER L\'INVENTAIRE</strong>.</div>'}
    </div>

    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">2. Historique des périodes de ventes enregistrées</h3><div class="card-sub">Chaque nouvel inventaire validé génère une nouvelle période sans écraser les précédentes</div></div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>ID Période</th><th>Date début</th><th>Date fin</th><th class="num">Qté vendue</th><th class="num">CA Global</th><th class="num">Coût CMP</th><th class="num">Marge brute</th><th class="num">Taux</th><th>Enregistrée le</th><th class="center">Actions</th></tr>
          </thead>
          <tbody>
            ${state.salesPeriods.length ? [...state.salesPeriods].reverse().map((sp) => `
              <tr>
                <td><strong>${esc(sp.id)}</strong></td>
                <td>${fmtDate(sp.dateDebut)}</td>
                <td>${fmtDate(sp.dateFin)}</td>
                <td class="num">${fmtNum(sp.totalQty)}</td>
                <td class="num"><strong>${fmtCur(sp.totalRevenue)}</strong></td>
                <td class="num">${fmtNum(sp.totalCogs)}</td>
                <td class="num">${fmtNum(sp.totalMargin)}</td>
                <td class="num">${sp.totalRevenue ? fmtPct(sp.totalMargin / sp.totalRevenue) : '0,0%'}</td>
                <td>${fmtDate(sp.savedAt)}</td>
                <td class="center">
                  <button type="button" class="btn btn-outline btn-sm btn-view-per" data-id="${esc(sp.id)}">Détail</button>
                  <button type="button" class="btn btn-outline btn-sm btn-del-per" data-id="${esc(sp.id)}">Suppr.</button>
                </td>
              </tr>`).join('') : '<tr><td colspan="10" class="center" style="padding:18px;color:#64748b">Aucune période enregistrée.</td></tr>'}
          </tbody>
        </table>
      </div>
      ${activePeriod ? `
        <div style="margin-top:16px">
          <h4 style="margin:0 0 8px;color:var(--navy)">Détail de la période ${esc(activePeriod.id)} (${fmtDate(activePeriod.dateDebut)} → ${fmtDate(activePeriod.dateFin)})</h4>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Produit</th><th>Format</th><th class="num">Qté vendue</th><th class="num">Prix unit.</th><th class="num">CA</th><th class="num">Coût CMP</th><th class="num">Marge</th></tr></thead>
              <tbody>
                ${(activePeriod.items || []).map((it) => `<tr><td><strong>${esc(it.product)}</strong></td><td>${esc(it.format)}</td><td class="num">${fmtNum(it.soldQty)}</td><td class="num">${fmtNum(it.salePrice)}</td><td class="num">${fmtCur(it.revenue)}</td><td class="num">${fmtNum(it.cogs)}</td><td class="num">${fmtNum(it.margin)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const saveBtn = el.querySelector('#btn-save-sales-period');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      try {
        state = await api('/api/sales-periods/save', { method: 'POST', body: '{}' });
        selectedSalesPeriodId = state.salesPeriods[state.salesPeriods.length - 1]?.id || '';
        syncAfterStateChange();
        toast('Période de ventes enregistrée dans l\'historique.');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  el.querySelectorAll('.btn-view-per').forEach((b) => {
    b.addEventListener('click', () => { selectedSalesPeriodId = b.dataset.id; renderVentes(); });
  });
  el.querySelectorAll('.btn-del-per').forEach((b) => {
    b.addEventListener('click', () => {
      confirmAction('Supprimer cette période', `Supprimer la période ${b.dataset.id} ?`, async () => {
        try {
          state = await api(`/api/sales-periods/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
          syncAfterStateChange();
          toast('Période supprimée.');
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  });
}

// ============================================================================
// 5. SUIVI SERVEUSES (INDÉPENDANT)
// ============================================================================
function renderServeuses() {
  const el = document.getElementById('view-serveuses');
  const activeServ = state.waitresses.filter((w) => w.status !== 'Inactif');
  const ref = servDraft.refDate || todayISO();
  const wk = getWeekBounds(ref);
  const mo = getMonthBounds(ref);
  const pStart = servDraft.customStart || '2000-01-01';
  const pEnd = servDraft.customEnd || '2099-12-31';

  const stats = state.waitresses.map((w) => {
    const rows = state.waitressSales.filter((s) => s.waitress === w.name);
    const day = rows.filter((s) => s.date === ref).reduce((a, b) => a + b.amount, 0);
    const week = rows.filter((s) => s.date >= wk.start && s.date <= wk.end).reduce((a, b) => a + b.amount, 0);
    const month = rows.filter((s) => s.date >= mo.start && s.date <= mo.end).reduce((a, b) => a + b.amount, 0);
    const custom = rows.filter((s) => s.date >= pStart && s.date <= pEnd).reduce((a, b) => a + b.amount, 0);
    const cumul = rows.reduce((a, b) => a + b.amount, 0);
    return { name: w.name, status: w.status, day, week, month, custom, cumul };
  });

  const totCumul = stats.reduce((s, x) => s + x.cumul, 0);
  const ranked = [...stats].sort((a, b) => b.cumul - a.cumul);
  const rankMap = new Map(ranked.map((r, i) => [r.name, r.cumul > 0 ? i + 1 : '-']));

  const selW = servDraft.selectedWaitress || (state.waitresses[0]?.name || '');
  const refYear = Number(ref.slice(0, 4));
  const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  const monthlyRows = MONTHS.map((mName, idx) => {
    const ym = `${refYear}-${String(idx + 1).padStart(2, '0')}`;
    const mSales = state.waitressSales.filter((s) => s.waitress === selW && s.date.startsWith(ym));
    const ca = mSales.reduce((a, b) => a + b.amount, 0);
    return { mName, ca, count: mSales.length, avg: mSales.length ? ca / mSales.length : 0 };
  });
  const yearCA = monthlyRows.reduce((s, r) => s + r.ca, 0);

  el.innerHTML = `
    <div class="notice">
      <span><strong>Suivi 100 % indépendant :</strong> Les recettes saisies ici suivent les performances individuelles de chaque serveuse sans modifier les ventes calculées par inventaire dans <strong>Ventes</strong>.</span>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div><h3 class="card-title">Saisie quotidienne des ventes par serveuse</h3></div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn btn-outline btn-sm" id="btn-srv-add-line">+ Ligne</button>
            <button type="button" class="btn btn-pink" id="btn-srv-save">ENREGISTRER CA SERVEUSES</button>
          </div>
        </div>
        <div class="filter-bar" style="margin-bottom:12px">
          <div class="field"><label for="srv-date">Date *</label><input id="srv-date" type="date" value="${esc(servDraft.date)}" /></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Serveuse *</th><th class="num">CA du jour *</th><th>Observation</th><th class="center">Action</th></tr></thead>
            <tbody id="srv-draft-body">
              ${servDraft.lines.map((l, idx) => `
                <tr data-idx="${idx}">
                  <td>
                    <select class="srv-name">
                      <option value="">-- Sélectionner --</option>
                      ${activeServ.map((w) => `<option value="${esc(w.name)}" ${l.waitress === w.name ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}
                    </select>
                  </td>
                  <td><input type="number" min="0" step="100" class="srv-amt num" value="${esc(l.amount)}" placeholder="0" /></td>
                  <td><input type="text" class="srv-note" value="${esc(l.note)}" placeholder="Optionnel" /></td>
                  <td class="center"><button type="button" class="btn btn-outline btn-sm srv-del-line">✕</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${!activeServ.length ? '<div style="margin-top:10px;color:#b45309;font-size:12.5px">Astuce : ajoutez d\'abord vos serveuses dans <strong>Paramètres &amp; Excel</strong>.</div>' : ''}
      </div>

      <div class="card">
        <div class="card-header">
          <div><h3 class="card-title">Suivi mensuel individuel (${refYear})</h3></div>
          <div class="field" style="min-width:160px">
            <select id="srv-zoom-select">
              ${state.waitresses.map((w) => `<option value="${esc(w.name)}" ${selW === w.name ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="table-wrap" style="max-height:310px;overflow-y:auto">
          <table>
            <thead><tr><th>Mois</th><th class="num">CA Mensuel</th><th class="num">% Année</th><th class="num">Jours</th><th class="num">Moy./jour</th></tr></thead>
            <tbody>
              ${monthlyRows.map((m) => `<tr><td>${m.mName}</td><td class="num"><strong>${fmtNum(m.ca)}</strong></td><td class="num">${yearCA ? fmtPct(m.ca / yearCA) : '0,0%'}</td><td class="num">${m.count}</td><td class="num">${fmtNum(m.avg)}</td></tr>`).join('')}
            </tbody>
            <tfoot><tr><td>TOTAL ${refYear}</td><td class="num">${fmtCur(yearCA)}</td><td class="num">100,0%</td><td class="num">${monthlyRows.reduce((s, r) => s + r.count, 0)}</td><td></td></tr></tfoot>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">Consolidation &amp; performances des serveuses</h3></div>
        <div class="filter-bar">
          <div class="field"><label for="srv-ref">Date réf.</label><input id="srv-ref" type="date" value="${esc(servDraft.refDate)}" /></div>
          <div class="field"><label for="srv-p1">Début perso</label><input id="srv-p1" type="date" value="${esc(servDraft.customStart)}" /></div>
          <div class="field"><label for="srv-p2">Fin perso</label><input id="srv-p2" type="date" value="${esc(servDraft.customEnd)}" /></div>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Serveuse</th><th class="num">CA Jour</th><th class="num">CA Semaine</th><th class="num">CA Mois</th><th class="num">Période perso</th><th class="num">Cumul global</th><th class="num">% Total</th><th class="center">Rang</th></tr></thead>
          <tbody>
            ${stats.length ? stats.map((s) => `
              <tr>
                <td><strong>${esc(s.name)}</strong> ${s.status === 'Inactif' ? '<span class="badge badge-muted">Inactif</span>' : ''}</td>
                <td class="num">${fmtNum(s.day)}</td>
                <td class="num">${fmtNum(s.week)}</td>
                <td class="num">${fmtNum(s.month)}</td>
                <td class="num">${fmtNum(s.custom)}</td>
                <td class="num"><strong>${fmtCur(s.cumul)}</strong></td>
                <td class="num">${totCumul ? fmtPct(s.cumul / totCumul) : '0,0%'}</td>
                <td class="center">${rankMap.get(s.name)}</td>
              </tr>`).join('') : '<tr><td colspan="8" class="center" style="padding:18px;color:#64748b">Aucune serveuse paramétrée.</td></tr>'}
          </tbody>
          <tfoot>
            <tr>
              <td>TOTAL CONSOLIDÉ</td>
              <td class="num">${fmtNum(stats.reduce((a, b) => a + b.day, 0))}</td>
              <td class="num">${fmtNum(stats.reduce((a, b) => a + b.week, 0))}</td>
              <td class="num">${fmtNum(stats.reduce((a, b) => a + b.month, 0))}</td>
              <td class="num">${fmtNum(stats.reduce((a, b) => a + b.custom, 0))}</td>
              <td class="num">${fmtCur(totCumul)}</td>
              <td class="num">100,0%</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Journal des saisies serveuses (${state.waitressSales.length})</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Serveuse</th><th class="num">CA Journalier</th><th>Observation</th><th class="center">Action</th></tr></thead>
          <tbody>
            ${state.waitressSales.length ? [...state.waitressSales].sort((a, b) => b.date.localeCompare(a.date)).map((ws) => `
              <tr>
                <td>${fmtDate(ws.date)}</td>
                <td><strong>${esc(ws.waitress)}</strong></td>
                <td class="num"><strong>${fmtCur(ws.amount)}</strong></td>
                <td>${esc(ws.note || '-')}</td>
                <td class="center"><button type="button" class="btn btn-outline btn-sm btn-del-ws" data-id="${esc(ws.id)}">Supprimer</button></td>
              </tr>`).join('') : '<tr><td colspan="5" class="center" style="padding:18px;color:#64748b">Aucune recette saisie.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#srv-date').addEventListener('change', (e) => { servDraft.date = e.target.value; });
  el.querySelector('#srv-ref').addEventListener('change', (e) => { servDraft.refDate = e.target.value; renderServeuses(); });
  el.querySelector('#srv-p1').addEventListener('change', (e) => { servDraft.customStart = e.target.value; renderServeuses(); });
  el.querySelector('#srv-p2').addEventListener('change', (e) => { servDraft.customEnd = e.target.value; renderServeuses(); });
  const zoomSel = el.querySelector('#srv-zoom-select');
  if (zoomSel) zoomSel.addEventListener('change', (e) => { servDraft.selectedWaitress = e.target.value; renderServeuses(); });

  el.querySelector('#btn-srv-add-line').addEventListener('click', () => {
    servDraft.lines.push({ waitress: '', amount: '', note: '' });
    renderServeuses();
  });
  el.querySelectorAll('#srv-draft-body tr').forEach((tr) => {
    const idx = Number(tr.dataset.idx);
    tr.querySelector('.srv-name').addEventListener('change', (e) => { servDraft.lines[idx].waitress = e.target.value; });
    tr.querySelector('.srv-amt').addEventListener('input', (e) => { servDraft.lines[idx].amount = e.target.value; });
    tr.querySelector('.srv-note').addEventListener('input', (e) => { servDraft.lines[idx].note = e.target.value; });
    tr.querySelector('.srv-del-line').addEventListener('click', () => {
      if (servDraft.lines.length > 1) servDraft.lines.splice(idx, 1);
      else servDraft.lines[0] = { waitress: '', amount: '', note: '' };
      renderServeuses();
    });
  });

  el.querySelector('#btn-srv-save').addEventListener('click', async () => {
    try {
      state = await api('/api/waitress-sales/batch', {
        method: 'POST',
        body: JSON.stringify({ date: servDraft.date, lines: servDraft.lines })
      });
      servDraft.lines = [{ waitress: '', amount: '', note: '' }];
      syncAfterStateChange();
      toast('Recettes serveuses enregistrées.');
    } catch (err) { toast(err.message, 'err'); }
  });

  el.querySelectorAll('.btn-del-ws').forEach((b) => {
    b.addEventListener('click', () => {
      confirmAction('Supprimer cette saisie', 'Supprimer cette recette journalière ?', async () => {
        try {
          state = await api(`/api/waitress-sales/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
          syncAfterStateChange();
          toast('Ligne supprimée.');
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  });
}

// ============================================================================
// 6. DÉPENSES
// ============================================================================
function renderDepenses() {
  const el = document.getElementById('view-depenses');
  const today = todayISO();
  const wk = getWeekBounds(today);
  const mo = getMonthBounds(today);
  const sumDep = (fn) => state.expenses.filter(fn).reduce((s, d) => s + Number(d.amount || 0), 0);
  const activeCats = state.categories.filter((c) => c.status !== 'Inactif');
  const activeModes = state.paymentModes.filter((m) => m.status !== 'Inactif');

  el.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      <div class="kpi-card"><div class="kpi-top amber">Dépenses du jour</div><div class="kpi-body"><div class="kpi-value">${fmtCur(sumDep((d) => d.date === today))}</div></div></div>
      <div class="kpi-card"><div class="kpi-top amber">Dépenses semaine</div><div class="kpi-body"><div class="kpi-value">${fmtCur(sumDep((d) => d.date >= wk.start && d.date <= wk.end))}</div></div></div>
      <div class="kpi-card"><div class="kpi-top amber">Dépenses du mois</div><div class="kpi-body"><div class="kpi-value">${fmtCur(sumDep((d) => d.date >= mo.start && d.date <= mo.end))}</div></div></div>
      <div class="kpi-card"><div class="kpi-top">Total global dépenses</div><div class="kpi-body"><div class="kpi-value">${fmtCur(sumDep(() => true))}</div></div></div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Nouvelle dépense</h3></div>
      <form id="dep-form" class="filter-bar">
        <div class="field"><label for="dep-date">Date *</label><input id="dep-date" type="date" required value="${today}" /></div>
        <div class="field grow"><label for="dep-label">Désignation *</label><input id="dep-label" type="text" required placeholder="Ex: Facture électricité, glace..." /></div>
        <div class="field">
          <label for="dep-cat">Catégorie *</label>
          <select id="dep-cat" required>
            ${activeCats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label for="dep-amt">Montant *</label><input id="dep-amt" type="number" min="1" step="50" required placeholder="0" /></div>
        <div class="field">
          <label for="dep-mode">Mode règlement *</label>
          <select id="dep-mode" required>
            ${activeModes.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field grow"><label for="dep-note">Observation</label><input id="dep-note" type="text" placeholder="Optionnel" /></div>
        <button type="submit" class="btn btn-primary" style="background:var(--amber)">Enregistrer</button>
      </form>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Répartition par catégorie</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Catégorie</th><th class="num">Mois</th><th class="num">Global</th></tr></thead>
            <tbody>
              ${state.categories.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${fmtNum(sumDep((d) => d.category === c.name && d.date >= mo.start && d.date <= mo.end))}</td><td class="num"><strong>${fmtCur(sumDep((d) => d.category === c.name))}</strong></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">Répartition par mode de règlement</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Mode</th><th class="num">Mois</th><th class="num">Global</th></tr></thead>
            <tbody>
              ${state.paymentModes.map((m) => `<tr><td>${esc(m.name)}</td><td class="num">${fmtNum(sumDep((d) => d.paymentMode === m.name && d.date >= mo.start && d.date <= mo.end))}</td><td class="num"><strong>${fmtCur(sumDep((d) => d.paymentMode === m.name))}</strong></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Historique des dépenses (${state.expenses.length})</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Désignation</th><th>Catégorie</th><th class="num">Montant</th><th>Mode</th><th>Observation</th><th class="center">Action</th></tr></thead>
          <tbody>
            ${state.expenses.length ? [...state.expenses].sort((a, b) => b.date.localeCompare(a.date)).map((d) => `
              <tr>
                <td>${fmtDate(d.date)}</td>
                <td><strong>${esc(d.label)}</strong></td>
                <td><span class="badge badge-info">${esc(d.category)}</span></td>
                <td class="num"><strong>${fmtCur(d.amount)}</strong></td>
                <td>${esc(d.paymentMode)}</td>
                <td>${esc(d.note || '-')}</td>
                <td class="center"><button type="button" class="btn btn-outline btn-sm btn-del-dep" data-id="${esc(d.id)}">Supprimer</button></td>
              </tr>`).join('') : '<tr><td colspan="7" class="center" style="padding:18px;color:#64748b">Aucune dépense enregistrée.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#dep-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state = await api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          date: el.querySelector('#dep-date').value,
          label: el.querySelector('#dep-label').value,
          category: el.querySelector('#dep-cat').value,
          amount: el.querySelector('#dep-amt').value,
          paymentMode: el.querySelector('#dep-mode').value,
          note: el.querySelector('#dep-note').value
        })
      });
      syncAfterStateChange();
      toast('Dépense enregistrée.');
    } catch (err) { toast(err.message, 'err'); }
  });

  el.querySelectorAll('.btn-del-dep').forEach((b) => {
    b.addEventListener('click', () => {
      confirmAction('Supprimer cette dépense', 'Confirmer la suppression de cette dépense ?', async () => {
        try {
          state = await api(`/api/expenses/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
          syncAfterStateChange();
          toast('Dépense supprimée.');
        } catch (err) { toast(err.message, 'err'); }
      });
    });
  });
}

// ============================================================================
// 7. RENTABILITÉ (CMP)
// ============================================================================
function renderRentabilite() {
  const el = document.getElementById('view-rentabilite');
  const sDate = rentFilter.startDate || '2000-01-01';
  const eDate = rentFilter.endDate || '2099-12-31';

  const prodRows = state.products.map((prod) => {
    let qty = 0, ca = 0, cogs = 0;
    for (const sp of state.salesPeriods) {
      if (sp.dateFin < sDate || sp.dateFin > eDate) continue;
      for (const it of (sp.items || [])) {
        if (it.product === prod.name) {
          qty += Number(it.soldQty || 0);
          ca += Number(it.revenue || 0);
          cogs += Number(it.cogs || 0);
        }
      }
    }
    const stat = (state.productStats || []).find((x) => x.name === prod.name);
    return {
      code: prod.code,
      name: prod.name,
      qty,
      ca,
      cogs,
      margin: ca - cogs,
      stock: stat ? stat.currentStock : 0,
      stockVal: stat ? stat.stockValue : 0
    };
  });

  const totCA = prodRows.reduce((s, r) => s + r.ca, 0);
  const totCogs = prodRows.reduce((s, r) => s + r.cogs, 0);
  const totMargin = totCA - totCogs;
  const totDep = state.expenses.filter((d) => d.date >= sDate && d.date <= eDate).reduce((s, d) => s + Number(d.amount || 0), 0);
  const net = totMargin - totDep;
  const totAch = state.purchases.filter((a) => a.date >= sDate && a.date <= eDate).reduce((s, a) => s + Number(a.totalAmount || 0), 0);
  const totStockVal = prodRows.reduce((s, r) => s + r.stockVal, 0);

  el.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">Compte de résultat de la période (Ventes issues des inventaires &amp; CMP)</h3></div>
        <div class="filter-bar">
          <div class="field"><label for="rf-start">Début</label><input id="rf-start" type="date" value="${esc(rentFilter.startDate)}" /></div>
          <div class="field"><label for="rf-end">Fin</label><input id="rf-end" type="date" value="${esc(rentFilter.endDate)}" /></div>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Indicateur</th><th class="num">Montant</th><th class="num">Taux / Info</th></tr></thead>
          <tbody>
            <tr><td><strong>Chiffre d'affaires (Inventaires)</strong></td><td class="num"><strong>${fmtCur(totCA)}</strong></td><td class="num">${fmtNum(prodRows.reduce((s, r) => s + r.qty, 0))} btlles</td></tr>
            <tr><td>(-) Coût d'achat des boissons vendues (CMP)</td><td class="num">${fmtCur(totCogs)}</td><td class="num">${totCA ? fmtPct(totCogs / totCA) : '0,0%'}</td></tr>
            <tr style="background:var(--blue-bg)"><td><strong>(=) Marge brute</strong></td><td class="num"><strong>${fmtCur(totMargin)}</strong></td><td class="num"><strong>${totCA ? fmtPct(totMargin / totCA) : '0,0%'}</strong></td></tr>
            <tr><td>(-) Total des dépenses enregistrées</td><td class="num">${fmtCur(totDep)}</td><td class="num">${totCA ? fmtPct(totDep / totCA) : '0,0%'}</td></tr>
            <tr style="background:var(--green-bg)"><td><strong>(=) Résultat net après dépenses</strong></td><td class="num"><strong>${fmtCur(net)}</strong></td><td class="num"><strong>${totCA ? fmtPct(net / totCA) : '0,0%'}</strong></td></tr>
            <tr><td>Total des achats (flux de trésorerie)</td><td class="num">${fmtCur(totAch)}</td><td class="num">Non déduit en totalité de la marge</td></tr>
            <tr><td><strong>Valeur du stock actuel (CMP)</strong></td><td class="num"><strong>${fmtCur(totStockVal)}</strong></td><td class="num">${fmtNum(prodRows.reduce((s, r) => s + r.stock, 0))} btlles</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Rentabilité détaillée par produit</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Produit</th><th class="num">Qté vendue</th><th class="num">CA</th><th class="num">Coût CMP</th><th class="num">Marge brute</th><th class="num">Taux</th><th class="num">Stock actuel</th><th class="num">Valeur stock</th></tr></thead>
          <tbody>
            ${prodRows.map((r) => `<tr>
              <td>${esc(r.code)}</td><td><strong>${esc(r.name)}</strong></td>
              <td class="num">${fmtNum(r.qty)}</td><td class="num">${fmtNum(r.ca)}</td><td class="num">${fmtNum(r.cogs)}</td>
              <td class="num"><strong>${fmtNum(r.margin)}</strong></td><td class="num">${r.ca ? fmtPct(r.margin / r.ca) : '0,0%'}</td>
              <td class="num">${fmtNum(r.stock)}</td><td class="num">${fmtCur(r.stockVal)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#rf-start').addEventListener('change', (e) => { rentFilter.startDate = e.target.value; renderRentabilite(); });
  el.querySelector('#rf-end').addEventListener('change', (e) => { rentFilter.endDate = e.target.value; renderRentabilite(); });
}

// ============================================================================
// 8. RAPPORTS & PDF
// ============================================================================
function renderRapports() {
  const el = document.getElementById('view-rapports');
  const totCA = state.salesPeriods.reduce((s, p) => s + Number(p.totalRevenue || 0), 0);
  const totCogs = state.salesPeriods.reduce((s, p) => s + Number(p.totalCogs || 0), 0);
  const totDep = state.expenses.reduce((s, d) => s + Number(d.amount || 0), 0);
  const totSrv = state.waitressSales.reduce((s, w) => s + Number(w.amount || 0), 0);

  el.innerHTML = `
    <div class="notice no-print">
      <span>Utilisez le bouton <strong>Imprimer / PDF</strong> (ou Ctrl+P) pour générer votre dossier PDF complet sur 3 blocs structurés.</span>
      <button type="button" class="btn btn-primary" onclick="window.print()">Imprimer / Enregistrer PDF</button>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">1. Rapport des ventes globales par période d'inventaire &amp; suivi serveuses</h3><div class="card-sub">Édité le ${fmtDate(todayISO())}</div></div>
      <div class="table-wrap" style="margin-bottom:14px">
        <table>
          <thead><tr><th>ID Période</th><th>Début</th><th>Fin</th><th class="num">Qté vendue</th><th class="num">CA Global</th><th class="num">Coût CMP</th><th class="num">Marge brute</th></tr></thead>
          <tbody>
            ${state.salesPeriods.length ? state.salesPeriods.map((sp) => `<tr><td><strong>${esc(sp.id)}</strong></td><td>${fmtDate(sp.dateDebut)}</td><td>${fmtDate(sp.dateFin)}</td><td class="num">${fmtNum(sp.totalQty)}</td><td class="num">${fmtCur(sp.totalRevenue)}</td><td class="num">${fmtNum(sp.totalCogs)}</td><td class="num">${fmtNum(sp.totalMargin)}</td></tr>`).join('') : '<tr><td colspan="7" class="center">Aucune période enregistrée.</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Serveuse (suivi indépendant)</th><th class="num">Jours saisis</th><th class="num">Cumul Global</th><th class="num">% Total</th></tr></thead>
          <tbody>
            ${state.waitresses.map((w) => {
              const rows = state.waitressSales.filter((s) => s.waitress === w.name);
              const amt = rows.reduce((a, b) => a + b.amount, 0);
              return `<tr><td><strong>${esc(w.name)}</strong></td><td class="num">${rows.length}</td><td class="num">${fmtCur(amt)}</td><td class="num">${totSrv ? fmtPct(amt / totSrv) : '0,0%'}</td></tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">2. État des stocks actuels &amp; valorisation CMP</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Produit</th><th>Format</th><th class="num">Stock initial</th><th class="num">Achats</th><th class="num">Ventes (Inv.)</th><th class="num">Stock actuel</th><th class="num">Valeur CMP</th><th class="center">État</th></tr></thead>
          <tbody>
            ${(state.productStats || []).map((p) => `<tr><td>${esc(p.code)}</td><td><strong>${esc(p.name)}</strong></td><td>${esc(p.format)}</td><td class="num">${fmtNum(p.initialStock)}</td><td class="num">${fmtNum(p.boughtQty)}</td><td class="num">${fmtNum(p.soldQty)}</td><td class="num"><strong>${fmtNum(p.currentStock)}</strong></td><td class="num">${fmtCur(p.stockValue)}</td><td class="center">${esc(p.stockStatus)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">3. Synthèse financière globale</h3></div>
      <div class="table-wrap">
        <table>
          <tbody>
            <tr><td><strong>CA Global (Inventaires)</strong></td><td class="num"><strong>${fmtCur(totCA)}</strong></td></tr>
            <tr><td>Coût des ventes (CMP)</td><td class="num">${fmtCur(totCogs)}</td></tr>
            <tr><td><strong>Marge brute globale</strong></td><td class="num"><strong>${fmtCur(totCA - totCogs)}</strong></td></tr>
            <tr><td>Total des dépenses</td><td class="num">${fmtCur(totDep)}</td></tr>
            <tr><td><strong>Résultat net après dépenses</strong></td><td class="num"><strong>${fmtCur(totCA - totCogs - totDep)}</strong></td></tr>
            <tr><td>Cumul indépendant serveuses</td><td class="num">${fmtCur(totSrv)}</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// ============================================================================
// 9. PARAMÈTRES & EXCEL
// ============================================================================
function openProductModal(existing = null) {
  const isEdit = Boolean(existing);
  openModal({
    title: isEdit ? `Modifier ${existing.name}` : 'Nouveau produit (boisson)',
    bodyHtml: `
      <div class="grid-2">
        <div class="field"><label>Désignation *</label><input id="mp-name" type="text" value="${esc(existing?.name || '')}" /></div>
        <div class="field"><label>Format</label><input id="mp-fmt" type="text" value="${esc(existing?.format || '12T')}" /></div>
        <div class="field"><label>Bouteilles / casier *</label><input id="mp-bpc" type="number" min="1" value="${esc(existing?.bottlesPerCrate ?? 12)}" /></div>
        <div class="field"><label>Prix achat casier (réf.)</label><input id="mp-pa" type="number" min="0" value="${esc(existing?.refCratePrice ?? 0)}" /></div>
        <div class="field"><label>Prix vente unitaire *</label><input id="mp-pv" type="number" min="0" value="${esc(existing?.salePrice ?? 0)}" /></div>
        <div class="field"><label>Stock initial (btlles)</label><input id="mp-si" type="number" min="0" value="${esc(existing?.initialStock ?? 0)}" /></div>
        <div class="field"><label>Seuil alerte stock</label><input id="mp-al" type="number" min="0" value="${esc(existing?.alertThreshold ?? 2)}" /></div>
        <div class="field"><label>Statut</label>
          <select id="mp-st">
            <option value="Actif" ${existing?.status !== 'Inactif' ? 'selected' : ''}>Actif</option>
            <option value="Inactif" ${existing?.status === 'Inactif' ? 'selected' : ''}>Inactif</option>
          </select>
        </div>
      </div>
    `,
    buttons: [
      { label: 'Annuler', cls: 'btn-outline' },
      {
        label: isEdit ? 'Enregistrer' : 'Ajouter',
        cls: 'btn-primary',
        onClick: async () => {
          const payload = {
            name: document.getElementById('mp-name').value,
            format: document.getElementById('mp-fmt').value,
            bottlesPerCrate: document.getElementById('mp-bpc').value,
            refCratePrice: document.getElementById('mp-pa').value,
            salePrice: document.getElementById('mp-pv').value,
            initialStock: document.getElementById('mp-si').value,
            alertThreshold: document.getElementById('mp-al').value,
            status: document.getElementById('mp-st').value
          };
          try {
            state = isEdit
              ? await api(`/api/products/${encodeURIComponent(existing.id)}`, { method: 'PUT', body: JSON.stringify(payload) })
              : await api('/api/products', { method: 'POST', body: JSON.stringify(payload) });
            syncAfterStateChange();
            toast(isEdit ? 'Produit mis à jour.' : 'Produit ajouté.');
          } catch (err) {
            toast(err.message, 'err');
            return true;
          }
        }
      }
    ]
  });
}

function renderParametres() {
  const el = document.getElementById('view-parametres');

  el.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Paramètres généraux</h3></div>
        <form id="set-form" class="filter-bar">
          <div class="field grow"><label for="set-bar">Nom de l'établissement</label><input id="set-bar" type="text" value="${esc(state.settings?.barName || '')}" /></div>
          <div class="field"><label for="set-cur">Devise</label><input id="set-cur" type="text" value="${esc(state.settings?.currency || 'FCFA')}" /></div>
          <div class="field"><label for="set-var">Seuil alerte variation prix (%)</label><input id="set-var" type="number" min="0" max="200" value="${Math.round(Number(state.settings?.priceAlertThreshold ?? 0.2) * 100)}" /></div>
          <button type="submit" class="btn btn-primary">Enregistrer</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Synchronisation Excel &amp; Sauvegardes</h3></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-outline" id="btn-p-import-default">Importer Gestion_Suivi_Bar_Automatise.xlsm</button>
          <button type="button" class="btn btn-outline" id="btn-p-import-file">Importer un autre .xlsm / .xlsx</button>
          <button type="button" class="btn btn-teal" id="btn-p-export-xlsx">Exporter Excel (.xlsx)</button>
          <button type="button" class="btn btn-outline" id="btn-p-backup-json">Sauvegarde JSON</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div><h3 class="card-title">Base des produits (${state.products.length})</h3><div class="card-sub">Ajoutez, modifiez ou désactivez (Inactif) sans jamais casser l'historique</div></div>
        <button type="button" class="btn btn-primary" id="btn-add-prod">+ Nouveau produit</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Désignation</th><th>Format</th><th class="num">Btlles/casier</th><th class="num">PA casier</th><th class="num">Coût unit.</th><th class="num">PV unit.</th><th class="num">Stock init.</th><th class="num">Stock actuel</th><th class="center">État stock</th><th class="center">Statut</th><th class="center">Actions</th></tr></thead>
          <tbody>
            ${(state.productStats || []).map((p) => {
              const sb = p.stockStatus === 'OK' ? 'badge-ok' : (p.stockStatus === 'RUPTURE' ? 'badge-danger' : 'badge-warn');
              return `
                <tr>
                  <td>${esc(p.code)}</td>
                  <td><strong>${esc(p.name)}</strong></td>
                  <td>${esc(p.format)}</td>
                  <td class="num">${fmtNum(p.bottlesPerCrate)}</td>
                  <td class="num">${fmtNum(p.refCratePrice)}</td>
                  <td class="num">${fmtDec(p.refUnitCost)}</td>
                  <td class="num">${fmtNum(p.salePrice)}</td>
                  <td class="num">${fmtNum(p.initialStock)}</td>
                  <td class="num"><strong>${fmtNum(p.currentStock)}</strong></td>
                  <td class="center"><span class="badge ${sb}">${esc(p.stockStatus)}</span></td>
                  <td class="center"><span class="badge ${p.status === 'Actif' ? 'badge-ok' : 'badge-muted'}">${esc(p.status)}</span></td>
                  <td class="center"><button type="button" class="btn btn-outline btn-sm btn-edit-prod" data-id="${esc(p.id)}">Modifier</button></td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Serveuses (${state.waitresses.length})</h3>
          <form id="add-srv-form" style="display:flex;gap:6px">
            <input id="new-srv-name" type="text" placeholder="Nom de la serveuse" required />
            <button type="submit" class="btn btn-primary btn-sm">Ajouter</button>
          </form>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nom</th><th class="center">Statut</th><th class="center">Action</th></tr></thead>
            <tbody>
              ${state.waitresses.length ? state.waitresses.map((w) => `
                <tr>
                  <td><strong>${esc(w.name)}</strong></td>
                  <td class="center"><span class="badge ${w.status === 'Actif' ? 'badge-ok' : 'badge-muted'}">${esc(w.status)}</span></td>
                  <td class="center"><button type="button" class="btn btn-outline btn-sm btn-toggle-srv" data-id="${esc(w.id)}" data-st="${esc(w.status)}">${w.status === 'Actif' ? 'Désactiver' : 'Activer'}</button></td>
                </tr>`).join('') : '<tr><td colspan="3" class="center">Aucune serveuse enregistrée.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Catégories de dépenses (${state.categories.length})</h3>
          <form id="add-cat-form" style="display:flex;gap:6px">
            <input id="new-cat-name" type="text" placeholder="Nouvelle catégorie" required />
            <button type="submit" class="btn btn-primary btn-sm">Ajouter</button>
          </form>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Catégorie</th><th class="center">Statut</th><th class="center">Action</th></tr></thead>
            <tbody>
              ${state.categories.map((c) => `
                <tr>
                  <td>${esc(c.name)}</td>
                  <td class="center"><span class="badge ${c.status === 'Actif' ? 'badge-ok' : 'badge-muted'}">${esc(c.status)}</span></td>
                  <td class="center"><button type="button" class="btn btn-outline btn-sm btn-toggle-cat" data-name="${esc(c.name)}" data-st="${esc(c.status)}">${c.status === 'Actif' ? 'Désactiver' : 'Activer'}</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  el.querySelector('#set-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          barName: el.querySelector('#set-bar').value,
          currency: el.querySelector('#set-cur').value,
          priceAlertThreshold: Number(el.querySelector('#set-var').value) / 100
        })
      });
      syncAfterStateChange();
      toast('Paramètres enregistrés.');
    } catch (err) { toast(err.message, 'err'); }
  });

  el.querySelector('#btn-add-prod').addEventListener('click', () => openProductModal(null));
  el.querySelectorAll('.btn-edit-prod').forEach((b) => {
    b.addEventListener('click', () => {
      const prod = state.products.find((p) => p.id === b.dataset.id);
      if (prod) openProductModal(prod);
    });
  });

  el.querySelector('#add-srv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state = await api('/api/waitresses', { method: 'POST', body: JSON.stringify({ name: el.querySelector('#new-srv-name').value }) });
      syncAfterStateChange();
      toast('Serveuse ajoutée.');
    } catch (err) { toast(err.message, 'err'); }
  });

  el.querySelectorAll('.btn-toggle-srv').forEach((b) => {
    b.addEventListener('click', async () => {
      const nextSt = b.dataset.st === 'Actif' ? 'Inactif' : 'Actif';
      state = await api(`/api/waitresses/${encodeURIComponent(b.dataset.id)}`, { method: 'PUT', body: JSON.stringify({ status: nextSt }) });
      syncAfterStateChange();
    });
  });

  el.querySelector('#add-cat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state = await api('/api/categories', { method: 'POST', body: JSON.stringify({ name: el.querySelector('#new-cat-name').value }) });
      syncAfterStateChange();
      toast('Catégorie ajoutée.');
    } catch (err) { toast(err.message, 'err'); }
  });

  el.querySelectorAll('.btn-toggle-cat').forEach((b) => {
    b.addEventListener('click', async () => {
      const nextSt = b.dataset.st === 'Actif' ? 'Inactif' : 'Actif';
      state = await api(`/api/categories/${encodeURIComponent(b.dataset.name)}`, { method: 'PUT', body: JSON.stringify({ status: nextSt }) });
      syncAfterStateChange();
    });
  });

  el.querySelector('#btn-p-import-default').addEventListener('click', () => document.getElementById('btn-sync-import').click());
  el.querySelector('#btn-p-export-xlsx').addEventListener('click', () => document.getElementById('btn-export-excel').click());
  el.querySelector('#btn-p-backup-json').addEventListener('click', () => { window.location.href = '/api/backup/download'; });
  el.querySelector('#btn-p-import-file').addEventListener('click', () => {
    const fileInput = document.getElementById('hidden-excel-input');
    fileInput.value = '';
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      try {
        toast('Import Excel en cours...');
        state = await api('/api/excel/import', {
          method: 'POST',
          body: JSON.stringify({ fileName: file.name, fileBase64: btoa(bin) })
        });
        syncAfterStateChange();
        toast(`Fichier ${file.name} importé avec succès.`);
      } catch (err) { toast(err.message, 'err'); }
    };
    fileInput.click();
  });
}

// Init
(async function init() {
  try {
    state = await api('/api/state');
    syncAfterStateChange();
  } catch (err) {
    toast('Impossible de charger les données : ' + err.message, 'err');
  }
})();
