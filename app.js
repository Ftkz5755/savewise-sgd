import { FIREBASE_CONFIG, GEMINI_API_KEY } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, doc, getDoc, setDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// ==================== FIREBASE SETUP ====================
const isFirebaseConfigured = FIREBASE_CONFIG.apiKey && !FIREBASE_CONFIG.apiKey.startsWith('YOUR_');
let auth = null;
let db = null;
let currentUser = null;

if (isFirebaseConfigured) {
  try {
    const app = initializeApp(FIREBASE_CONFIG);
    auth = getAuth(app);
    db = getFirestore(app);
  } catch (err) {
    console.warn('Firebase init failed, using localStorage:', err);
  }
}

// ==================== STATE & DEFAULTS ====================
const DEFAULT_ALLOWANCE = 466.67;
const STORAGE_KEY = 'savewise_data_v4';

let state = {
  currency: 'SGD',
  monthlyAllowance: DEFAULT_ALLOWANCE,
  expenseCategories: [],
  incomeCategories: [],
  transactions: [],
  goals: []
};

let currentTxType = 'expense';
let selectedMonth = new Date().toISOString().slice(0, 7);
let expanded = { expTrends: false, expHist: false, incTrends: false, incHist: false };
let charts = { mom: null, expPie: null, incPie: null };

let calTargetInput = null;
let calTargetDisplay = null;
let calViewYear = new Date().getFullYear();
let calViewMonth = new Date().getMonth();
let mpViewYear = new Date().getFullYear();
let pendingDeleteAction = null;

// ==================== STORAGE & SYNC ====================
async function loadData() {
  const local = localStorage.getItem(STORAGE_KEY);
  if (local) {
    state = { ...state, ...JSON.parse(local) };
  }
  if (db && currentUser) {
    try {
      const snap = await getDoc(doc(db, 'users', currentUser.uid));
      if (snap.exists()) {
        state = { ...state, ...snap.data() };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }
    } catch (e) {
      console.warn('Cloud fetch skipped:', e);
    }
  }
  ensureAllowanceForMonth(selectedMonth);
}

async function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (db && currentUser) {
    try {
      await setDoc(doc(db, 'users', currentUser.uid), state);
    } catch (e) {
      console.warn('Cloud save skipped:', e);
    }
  }
}

function ensureAllowanceForMonth(ym) {
  const hasAllowance = state.transactions.some(t => t.isAllowance && t.date.startsWith(ym));
  if (!hasAllowance && Number(state.monthlyAllowance) > 0) {
    state.transactions.push({
      id: `allowance-${ym}`,
      type: 'income',
      amount: Number(state.monthlyAllowance),
      category: 'Fixed Allowance',
      date: `${ym}-01`,
      note: 'Fixed Allowance',
      incomeType: 'allowance',
      isAllowance: true
    });
    if (!state.incomeCategories.includes('Fixed Allowance')) {
      state.incomeCategories.push('Fixed Allowance');
    }
  }
}

// ==================== FORMATTERS ====================
const fmt = (n) => `$${Math.abs(n).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtShort = (n) => `$${n.toLocaleString('en-SG', { maximumFractionDigits: 0 })}`;
const formatMonthLabel = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1).toLocaleString('en-SG', { month: 'long', year: 'numeric' });
};
const formatMonthShort = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1).toLocaleString('en-SG', { month: 'short' });
};
const formatDatePretty = (iso) => {
  if (!iso) return 'Select date';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });
};

function getMonthTotals(ym) {
  ensureAllowanceForMonth(ym);
  const txs = state.transactions.filter(t => t.date.startsWith(ym));
  const active = txs.filter(t => t.type === 'income' && t.incomeType === 'active').reduce((s, t) => s + t.amount, 0);
  const passive = txs.filter(t => t.type === 'income' && t.incomeType === 'passive').reduce((s, t) => s + t.amount, 0);
  const allowance = txs.filter(t => t.type === 'income' && t.incomeType === 'allowance').reduce((s, t) => s + t.amount, 0);
  const totalIncome = active + passive + allowance;
  const totalExpenses = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const net = totalIncome - totalExpenses;
  return { active, passive, allowance, totalIncome, totalExpenses, net, txs };
}

function getLastNMonths(endYm, n) {
  const res = [];
  const [y, m] = endYm.split('-').map(Number);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    res.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return res;
}

// Savings only start from the month of the user's FIRST manual transaction (expense or income)
function getSavingsMonths() {
  const manualTxs = state.transactions.filter(t => !t.isAllowance);
  if (manualTxs.length === 0) return [];

  const manualMonths = manualTxs.map(t => t.date.slice(0, 7)).sort();
  const firstMonth = manualMonths[0];
  const lastManualMonth = manualMonths[manualMonths.length - 1];
  const endMonth = selectedMonth > lastManualMonth ? selectedMonth : lastManualMonth;

  const months = [];
  let [y, m] = firstMonth.split('-').map(Number);
  const [endY, endM] = endMonth.split('-').map(Number);
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return months;
}

function calcAllTimeSavings() {
  const months = getSavingsMonths();
  if (months.length === 0) return 0;
  return months.reduce((sum, ym) => sum + getMonthTotals(ym).net, 0);
}

// ==================== POPOVER & MODAL HELPERS ====================
function closeAllHeaderPopovers() {
  document.querySelectorAll('.header-popover').forEach(p => p.classList.add('hidden'));
}

function toggleHeaderPopover(id) {
  const el = document.getElementById(id);
  const isHidden = el.classList.contains('hidden');
  closeAllHeaderPopovers();
  closeAiWidget();
  if (isHidden) el.classList.remove('hidden');
}

function closeAiWidget() {
  document.getElementById('aiCoachWidget')?.classList.add('hidden');
}

function closeAllModals() {
  document.querySelectorAll('.modal-backdrop').forEach(m => m.classList.add('hidden'));
}

function openModal(id) {
  closeAllHeaderPopovers();
  closeAiWidget();
  closeAllModals();
  const el = document.getElementById(id);
  if (el) el.classList.remove('hidden');
}

function openConfirmDelete(title, message, onConfirm) {
  pendingDeleteAction = onConfirm;
  document.getElementById('confirmDeleteTitle').textContent = title;
  document.getElementById('confirmDeleteMessage').textContent = message;
  document.getElementById('confirmDeleteModal').classList.remove('hidden');
}

// ==================== CUSTOM CALENDAR & MONTH PICKER ====================
function renderMonthPickerGrid() {
  document.getElementById('mpYearLabel').textContent = mpViewYear;
  const grid = document.getElementById('mpMonthsGrid');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  grid.innerHTML = names.map((n, idx) => {
    const ym = `${mpViewYear}-${String(idx + 1).padStart(2, '0')}`;
    const active = ym === selectedMonth;
    return `<button type="button" data-ym="${ym}" class="py-1.5 rounded-lg text-xs font-semibold transition ${active ? 'bg-emerald-600 text-white' : 'bg-slate-50 hover:bg-emerald-50 text-slate-700'}">${n}</button>`;
  }).join('');
  grid.querySelectorAll('[data-ym]').forEach(btn => {
    btn.onclick = () => {
      selectedMonth = btn.dataset.ym;
      closeAllHeaderPopovers();
      renderAll();
    };
  });
}

function openCustomCalendar(inputId, displayId) {
  calTargetInput = document.getElementById(inputId);
  calTargetDisplay = document.getElementById(displayId);
  const currentVal = calTargetInput.value || new Date().toISOString().slice(0, 10);
  const [y, m] = currentVal.split('-').map(Number);
  calViewYear = y;
  calViewMonth = m - 1;
  renderCalendarGrid();
  document.getElementById('calendarModal').classList.remove('hidden');
}

function renderCalendarGrid() {
  const label = new Date(calViewYear, calViewMonth, 1).toLocaleString('en-SG', { month: 'long', year: 'numeric' });
  document.getElementById('calMonthYearLabel').textContent = label;
  const firstDay = new Date(calViewYear, calViewMonth, 1).getDay();
  const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
  const todayIso = new Date().toISOString().slice(0, 10);
  const selectedIso = calTargetInput?.value;

  let html = '';
  for (let i = 0; i < firstDay; i++) html += `<span></span>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${calViewYear}-${String(calViewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const cls = ['cal-day'];
    if (iso === selectedIso) cls.push('selected');
    else if (iso === todayIso) cls.push('today');
    html += `<button type="button" data-iso="${iso}" class="${cls.join(' ')}">${d}</button>`;
  }
  const grid = document.getElementById('calDaysGrid');
  grid.innerHTML = html;
  grid.querySelectorAll('[data-iso]').forEach(btn => {
    btn.onclick = () => {
      if (calTargetInput) calTargetInput.value = btn.dataset.iso;
      if (calTargetDisplay) calTargetDisplay.textContent = formatDatePretty(btn.dataset.iso);
      document.getElementById('calendarModal').classList.add('hidden');
    };
  });
}

// ==================== RENDERING ====================
function updateCurrencyLabels() {
  document.querySelectorAll('.currency-code-label').forEach(el => el.textContent = state.currency);
  document.getElementById('currencySelect').value = state.currency;
}

function populateCategories() {
  const sel = document.getElementById('txCategory');
  const cats = currentTxType === 'expense' ? state.expenseCategories : state.incomeCategories;
  sel.innerHTML = `<option value="" disabled selected>Category</option>` +
    cats.map(c => `<option value="${c}">${c}</option>`).join('');
}

function renderAll() {
  ensureAllowanceForMonth(selectedMonth);
  updateCurrencyLabels();
  document.getElementById('monthPickerLabel').textContent = `${formatMonthShort(selectedMonth)} ${selectedMonth.slice(0, 4)}`;
  document.getElementById('homeMonthBadge').textContent = formatMonthLabel(selectedMonth);
  document.getElementById('allowanceInput').value = state.monthlyAllowance;

  renderHome();
  renderExpensesTab();
  renderIncomeTab();
  renderGoalsTab();
  renderNotifications();
}

function renderHome() {
  const data = getMonthTotals(selectedMonth);
  document.getElementById('statementMonthLabel').textContent = `${formatMonthShort(selectedMonth)} ${selectedMonth.slice(0, 4)}`;
  document.getElementById('stmtActive').textContent = fmt(data.active);
  document.getElementById('stmtPassive').textContent = fmt(data.passive);
  document.getElementById('stmtAllowance').textContent = fmt(data.allowance);
  document.getElementById('stmtTotalIncome').textContent = `+${fmt(data.totalIncome)}`;
  document.getElementById('stmtTotalExpenses').textContent = `-${fmt(data.totalExpenses)}`;

  const netEl = document.getElementById('stmtNetIncome');
  netEl.textContent = `${data.net >= 0 ? '+' : '-'}${fmt(data.net)}`;
  netEl.className = `px-2.5 py-0.5 rounded-full text-sm font-bold ${data.net >= 0 ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'}`;

  const months = getLastNMonths(selectedMonth, 5);
  const labels = months.map(formatMonthShort);
  const incData = months.map(ym => getMonthTotals(ym).totalIncome);
  const expData = months.map(ym => getMonthTotals(ym).totalExpenses);
  const netData = months.map(ym => getMonthTotals(ym).net);

  document.getElementById('momSubtitle').textContent = `5-Month Overview (${labels[0]} - ${labels[labels.length - 1]} ${selectedMonth.slice(0, 4)})`;

  if (charts.mom) charts.mom.destroy();
  charts.mom = new Chart(document.getElementById('momTrendChart'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Total Income', data: incData, borderColor: '#10b981', backgroundColor: '#10b981', tension: 0.35, pointRadius: 3 },
        { label: 'Total Expenses', data: expData, borderColor: '#f43f5e', backgroundColor: '#f43f5e', tension: 0.35, pointRadius: 3 },
        { label: 'Net Income', data: netData, borderColor: '#0d9488', backgroundColor: 'rgba(13,148,136,0.08)', fill: true, tension: 0.35, pointRadius: 3 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: {
          backgroundColor: '#0f172a',
          padding: 10,
          cornerRadius: 10,
          callbacks: {
            label: (ctx) => {
              const i = ctx.dataIndex;
              const val = ctx.parsed.y;
              const prev = i > 0 ? ctx.dataset.data[i - 1] : null;
              let pct = '';
              if (prev !== null && prev !== 0) {
                const diff = ((val - prev) / Math.abs(prev)) * 100;
                pct = ` (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}% MoM)`;
              }
              return `${ctx.dataset.label}: ${val < 0 ? '-' : ''}${fmt(val)}${pct}`;
            },
            labelTextColor: (ctx) => {
              const i = ctx.dataIndex;
              const prev = i > 0 ? ctx.dataset.data[i - 1] : null;
              if (prev !== null && prev !== 0) {
                const diff = ctx.parsed.y - prev;
                if (diff > 0) return '#34d399';
                if (diff < 0) return '#fb7185';
              }
              return '#f8fafc';
            }
          }
        }
      },
      scales: {
        y: { ticks: { callback: v => `$${v}`, font: { size: 10 } } },
        x: { ticks: { font: { size: 10 } } }
      }
    }
  });
}

function renderDoughnutWithLegend(canvasId, legendId, key, items) {
  const total = items.reduce((s, it) => s + it.value, 0);
  const hasData = total > 0 && items.length > 0;

  if (charts[key]) charts[key].destroy();
  charts[key] = new Chart(document.getElementById(canvasId), {
    type: 'doughnut',
    data: {
      labels: hasData ? items.map(i => i.label) : ['No Data'],
      datasets: [{
        data: hasData ? items.map(i => i.value) : [1],
        backgroundColor: hasData ? items.map(i => i.color) : ['#e2e8f0'],
        borderWidth: 2,
        borderColor: '#ffffff'
      }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { display: false } } }
  });

  document.getElementById(legendId).innerHTML = hasData ? items.map(i => {
    const pct = ((i.value / total) * 100).toFixed(0);
    return `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${i.color}"></span>
          <div class="truncate">
            <div class="font-medium text-slate-700 truncate">${i.label}</div>
            <div class="text-[10px] text-slate-400">${pct}%</div>
          </div>
        </div>
        <span class="font-semibold text-slate-800 shrink-0">${fmt(i.value)}</span>
      </div>`;
  }).join('') : `<p class="text-slate-400 italic text-xs">No data recorded yet.</p>`;
}

function renderCategoryTrends(headerId, containerId, btnId, type, isExpanded, toggleKey) {
  const [m1, m2, m3] = getLastNMonths(selectedMonth, 3);
  document.getElementById(headerId).innerHTML = `
    <span>Category</span>
    <span class="text-center">${formatMonthShort(m1)}</span>
    <span class="text-center">${formatMonthShort(m2)}</span>
    <span class="text-center">${formatMonthShort(m3)}</span>
    <span class="text-right">Growth</span>`;

  const savedCats = type === 'expense' ? state.expenseCategories : state.incomeCategories;
  const txCats = state.transactions.filter(t => t.type === type).map(t => t.category);
  const allCats = Array.from(new Set([...savedCats, ...txCats]));

  const rows = allCats.map(cat => {
    const sum = (ym) => state.transactions
      .filter(t => t.type === type && t.category === cat && t.date.startsWith(ym))
      .reduce((s, t) => s + t.amount, 0);
    const v1 = sum(m1), v2 = sum(m2), v3 = sum(m3);
    const pct = v2 > 0 ? ((v3 - v2) / v2) * 100 : (v3 > 0 ? 100 : 0);
    return { cat, v1, v2, v3, pct };
  }).filter(r => r.v1 > 0 || r.v2 > 0 || r.v3 > 0);

  const visible = isExpanded ? rows : rows.slice(0, 4);
  document.getElementById(containerId).innerHTML = visible.length ? visible.map(r => {
    const color = r.pct > 0 ? 'text-emerald-600' : (r.pct < 0 ? 'text-rose-500' : 'text-slate-400');
    const arrow = r.pct > 0 ? ' ↑' : (r.pct < 0 ? ' ↓' : ' —');
    const box = (val, isCurr) => val > 0
      ? `<div class="pill-bar ${isCurr ? 'pill-curr' : 'pill-prev'}">${fmtShort(val)}</div>`
      : `<div class="pill-bar pill-zero">$0</div>`;
    return `
      <div class="trend-grid trend-row">
        <span class="font-medium text-slate-700 truncate">${r.cat}</span>
        ${box(r.v1, false)}
        ${box(r.v2, false)}
        ${box(r.v3, true)}
        <span class="font-semibold ${color} text-right text-[10px] whitespace-nowrap">${r.pct > 0 ? '+' : ''}${r.pct.toFixed(1)}%${arrow}</span>
      </div>`;
  }).join('') : `<p class="text-slate-400 italic py-3 text-center">No ${type} transactions yet.</p>`;

  const btn = document.getElementById(btnId);
  if (rows.length > 4) {
    btn.classList.remove('hidden');
    btn.textContent = isExpanded ? 'Show Less ▲' : `Show More (${rows.length - 4} remaining) ▼`;
    btn.onclick = () => { expanded[toggleKey] = !expanded[toggleKey]; renderAll(); };
  } else {
    btn.classList.add('hidden');
  }
}

function renderHistory(containerId, btnId, type, isExpanded, toggleKey) {
  const txs = state.transactions
    .filter(t => t.type === type && t.date.startsWith(selectedMonth))
    .sort((a, b) => b.date.localeCompare(a.date));
  const visible = isExpanded ? txs : txs.slice(0, 4);
  const container = document.getElementById(containerId);

  container.innerHTML = visible.length ? visible.map(t => {
    const [, , dd] = t.date.split('-');
    const mon = formatMonthShort(t.date.slice(0, 7));
    const subLabel = type === 'income'
      ? (t.incomeType === 'allowance' ? 'Allowance' : (t.incomeType === 'passive' ? 'Passive' : 'Active'))
      : t.category;
    return `
      <div class="flex items-center justify-between py-2.5 gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="text-center w-8 shrink-0 leading-tight">
            <div class="text-xs font-bold text-slate-700">${dd}</div>
            <div class="text-[10px] text-slate-400">${mon}</div>
          </div>
          <div class="min-w-0">
            <p class="font-medium text-slate-800 text-xs truncate">${t.note || t.category}</p>
            <p class="text-[10px] text-slate-400 truncate">${subLabel}</p>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span class="font-semibold text-xs ${type === 'income' ? 'text-emerald-600' : 'text-rose-500'}">
            ${type === 'income' ? '+' : '-'}${fmt(t.amount)}
          </span>
          <button data-edit="${t.id}" class="text-[10px] font-medium px-2 py-1 rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-emerald-600 transition">
            Edit <i class="fa-solid fa-pen ml-0.5 text-[9px]"></i>
          </button>
        </div>
      </div>`;
  }).join('') : `<p class="text-slate-400 italic text-xs py-2 text-center">No ${type} recorded this month.</p>`;

  container.querySelectorAll('[data-edit]').forEach(btn => {
    btn.onclick = () => openEditModal(btn.dataset.edit);
  });

  const btn = document.getElementById(btnId);
  if (txs.length > 4) {
    btn.classList.remove('hidden');
    btn.textContent = isExpanded ? 'Show Less ▲' : `Show More Transactions (${txs.length - 4} remaining) ▼`;
    btn.onclick = () => { expanded[toggleKey] = !expanded[toggleKey]; renderAll(); };
  } else {
    btn.classList.add('hidden');
  }
}

function renderExpensesTab() {
  const data = getMonthTotals(selectedMonth);
  document.getElementById('expPageTotal').innerHTML = `${fmt(data.totalExpenses)} <span class="currency-code-label text-xs font-medium text-slate-400">${state.currency}</span>`;
  const byCat = {};
  data.txs.filter(t => t.type === 'expense').forEach(t => byCat[t.category] = (byCat[t.category] || 0) + t.amount);
  const palette = ['#10b981', '#3b82f6', '#fb923c', '#f43f5e', '#8b5cf6', '#0d9488'];
  const items = Object.entries(byCat).map(([label, value], i) => ({ label, value, color: palette[i % palette.length] }));
  renderDoughnutWithLegend('expensePieChart', 'expensePieLegend', 'expPie', items);
  renderCategoryTrends('expenseTrendHeaders', 'expenseTrendsList', 'toggleMoreExpTrends', 'expense', expanded.expTrends, 'expTrends');
  renderHistory('expenseHistoryList', 'toggleMoreExpHistory', 'expense', expanded.expHist, 'expHist');
}

function renderIncomeTab() {
  const data = getMonthTotals(selectedMonth);
  document.getElementById('incPageTotal').innerHTML = `${fmt(data.totalIncome)} <span class="currency-code-label text-xs font-medium text-slate-400">${state.currency}</span>`;
  const items = [];
  if (data.active > 0) items.push({ label: 'Active Income', value: data.active, color: '#10b981' });
  if (data.passive > 0) items.push({ label: 'Passive Income', value: data.passive, color: '#3b82f6' });
  if (data.allowance > 0) items.push({ label: 'Allowance', value: data.allowance, color: '#f59e0b' });
  renderDoughnutWithLegend('incomePieChart', 'incomePieLegend', 'incPie', items);
  renderCategoryTrends('incomeTrendHeaders', 'incomeTrendsList', 'toggleMoreIncTrends', 'income', expanded.incTrends, 'incTrends');
  renderHistory('incomeHistoryList', 'toggleMoreIncHistory', 'income', expanded.incHist, 'incHist');
}

function renderGoalsTab() {
  const data = getMonthTotals(selectedMonth);
  const ffRatio = data.totalExpenses > 0 ? Math.min((data.passive / data.totalExpenses) * 100, 100) : 0;
  document.getElementById('ffPercentBadge').textContent = `${ffRatio.toFixed(1)}%`;
  document.getElementById('ffProgressBar').style.width = `${ffRatio}%`;
  document.getElementById('ffCaption').textContent = `${ffRatio.toFixed(1)}% of expenses covered by passive income (resets monthly)`;
  document.getElementById('ffModalDetails').innerHTML = `
    <p>Passive Income (${formatMonthShort(selectedMonth)}): <strong>${fmt(data.passive)}</strong></p>
    <p>Total Expenses (${formatMonthShort(selectedMonth)}): <strong>${fmt(data.totalExpenses)}</strong></p>
    <p>Coverage: <strong class="text-emerald-600">${ffRatio.toFixed(1)}%</strong></p>`;

  const savingsMonths = getSavingsMonths();
  const allTime = calcAllTimeSavings();
  document.getElementById('allTimeSavingsValue').innerHTML = `${allTime < 0 ? '-' : ''}${fmt(allTime)} <span class="currency-code-label text-sm font-medium text-emerald-100">${state.currency}</span>`;

  let running = 0;
  document.getElementById('savingsGrowthBody').innerHTML = savingsMonths.length
    ? savingsMonths.map(ym => {
        const net = getMonthTotals(ym).net;
        running += net;
        const netColor = net >= 0 ? 'text-emerald-600' : 'text-rose-500';
        return `
          <tr>
            <td class="py-2 text-slate-700">${formatMonthShort(ym)} ${ym.slice(0, 4)}</td>
            <td class="py-2 text-right font-semibold ${netColor}">${net >= 0 ? '+' : '-'}${fmt(net)}</td>
            <td class="py-2 text-right font-medium text-slate-800">${running < 0 ? '-' : ''}${fmt(running)}</td>
          </tr>`;
      }).join('')
    : `<tr><td colspan="3" class="py-3 text-center text-slate-400 italic">Add your first expense or income to start tracking savings.</td></tr>`;

  const goalsEl = document.getElementById('goalsList');
  goalsEl.innerHTML = state.goals.length ? state.goals.map(g => {
    const pct = Math.max(0, Math.min((allTime / g.target) * 100, 100));
    return `
      <div>
        <div class="flex justify-between items-baseline mb-1">
          <span class="font-semibold text-sm text-slate-800">${g.name}</span>
          <button data-del-goal="${g.id}" class="text-[11px] text-slate-300 hover:text-rose-500 p-1"><i class="fa-solid fa-trash"></i></button>
        </div>
        <div class="flex justify-between text-[11px] mb-1">
          <span class="text-slate-500">${fmt(Math.max(0, allTime))} / ${fmt(g.target)} • <strong class="text-emerald-600">${pct.toFixed(1)}%</strong></span>
          <span class="text-slate-400">Target: ${g.targetDate ? formatDatePretty(g.targetDate) : '—'}</span>
        </div>
        <div class="w-full h-2 bg-slate-100 border border-slate-200 rounded-full overflow-hidden">
          <div class="h-full bg-emerald-500 rounded-full" style="width: ${pct}%"></div>
        </div>
      </div>`;
  }).join('') : `<p class="text-xs text-slate-400 italic text-center py-2">No goals yet. Tap "+ Add Goal" to create one.</p>`;

  goalsEl.querySelectorAll('[data-del-goal]').forEach(btn => {
    btn.onclick = () => {
      const goal = state.goals.find(g => g.id === btn.dataset.delGoal);
      if (!goal) return;
      openConfirmDelete(
        'Delete Goal',
        `Are you sure you want to delete "${goal.name}"? This action cannot be undone.`,
        async () => {
          state.goals = state.goals.filter(g => g.id !== goal.id);
          await saveData();
          renderGoalsTab();
        }
      );
    };
  });
}

function renderNotifications() {
  const list = document.getElementById('notifList');
  const badge = document.getElementById('notifBadge');
  const alerts = [];
  if (!currentUser) {
    alerts.push('🔒 You are using Guest Mode. Log in via the profile icon to save your data to the cloud.');
  }
  const curr = getMonthTotals(selectedMonth);
  const [prevYm] = getLastNMonths(selectedMonth, 2);
  const prev = getMonthTotals(prevYm);
  if (prev.totalExpenses > 0 && curr.totalExpenses > prev.totalExpenses * 1.2) {
    alerts.push(`⚠️ Expenses are up over 20% compared to ${formatMonthShort(prevYm)}.`);
  }
  if (curr.allowance > 0) {
    alerts.push(`💰 Fixed monthly allowance (${fmt(curr.allowance)}) is applied for ${formatMonthLabel(selectedMonth)}.`);
  }
  badge.classList.toggle('hidden', alerts.length === 0);
  list.innerHTML = alerts.map(a => `<li class="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">${a}</li>`).join('');
}

function updateAuthUI() {
  const title = document.getElementById('authStatusTitle');
  const sub = document.getElementById('authStatusSub');
  const form = document.getElementById('authFormSection');
  const logout = document.getElementById('logoutBtn');
  if (currentUser) {
    title.textContent = currentUser.email;
    sub.textContent = 'Synced to cloud account';
    form.classList.add('hidden');
    logout.classList.remove('hidden');
  } else {
    title.textContent = 'Guest Mode';
    sub.textContent = 'Data saved on this device';
    form.classList.remove('hidden');
    logout.classList.add('hidden');
  }
}

function showAuthFeedback(msg, isError = true) {
  const el = document.getElementById('authFeedback');
  el.textContent = msg;
  el.className = `text-[11px] rounded-lg px-2.5 py-1.5 ${isError ? 'bg-rose-50 text-rose-600 border border-rose-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`;
  el.classList.remove('hidden');
}

function openEditModal(id) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx) return;
  document.getElementById('editTxId').value = tx.id;
  document.getElementById('editTxAmount').value = tx.amount;
  document.getElementById('editTxCategory').value = tx.category;
  document.getElementById('editTxDate').value = tx.date;
  document.getElementById('editTxDateDisplay').textContent = formatDatePretty(tx.date);
  document.getElementById('editTxNote').value = tx.note || '';

  const editIncomeTypeWrapper = document.getElementById('editIncomeTypeWrapper');
  const showIncomeType = tx.type === 'income' && !tx.isAllowance && tx.incomeType !== 'allowance';
  editIncomeTypeWrapper.classList.toggle('hidden', !showIncomeType);
  if (showIncomeType) {
    const currentType = tx.incomeType === 'passive' ? 'passive' : 'active';
    const radio = document.querySelector(`input[name="editIncomeType"][value="${currentType}"]`);
    if (radio) radio.checked = true;
  }

  openModal('editTxModal');
}

// ==================== EVENT LISTENERS ====================
document.addEventListener('DOMContentLoaded', async () => {
  const todayIso = new Date().toISOString().slice(0, 10);
  document.getElementById('txDate').value = todayIso;
  document.getElementById('txDateDisplay').textContent = formatDatePretty(todayIso);

  if (auth) {
    onAuthStateChanged(auth, async (user) => {
      currentUser = user;
      updateAuthUI();
      await loadData();
      populateCategories();
      renderAll();
    });
  } else {
    await loadData();
    populateCategories();
    renderAll();
  }

  // Top-bar dropdown popovers (no backdrop blur)
  document.getElementById('monthPickerBtn').onclick = (e) => {
    e.stopPropagation();
    mpViewYear = Number(selectedMonth.slice(0, 4));
    renderMonthPickerGrid();
    toggleHeaderPopover('monthPickerPopover');
  };
  document.getElementById('mpPrevYear').onclick = () => { mpViewYear--; renderMonthPickerGrid(); };
  document.getElementById('mpNextYear').onclick = () => { mpViewYear++; renderMonthPickerGrid(); };

  document.getElementById('notifBtn').onclick = (e) => {
    e.stopPropagation();
    toggleHeaderPopover('notifPopover');
  };
  document.getElementById('clearNotifBtn').onclick = () => {
    document.getElementById('notifBadge').classList.add('hidden');
    closeAllHeaderPopovers();
  };

  document.getElementById('profileBtn').onclick = (e) => {
    e.stopPropagation();
    toggleHeaderPopover('profilePopover');
  };
  document.getElementById('closeProfilePopover').onclick = closeAllHeaderPopovers;

  // Prevent clicks inside popovers or AI chatbox from closing them
  document.querySelectorAll('.header-popover').forEach(p => {
    p.onclick = (e) => e.stopPropagation();
  });
  document.getElementById('aiCoachWidget').onclick = (e) => e.stopPropagation();

  // Click anywhere outside to close top-bar popovers and AI chatbox
  document.addEventListener('click', () => {
    closeAllHeaderPopovers();
    closeAiWidget();
  });

  // Auth Actions
  document.getElementById('loginBtn').onclick = async () => {
    const email = document.getElementById('authEmail').value.trim();
    const pass = document.getElementById('authPassword').value;
    if (!auth) return showAuthFeedback('Firebase keys not configured yet. Add them in firebase-config.js to enable cloud accounts.');
    if (!email || !pass) return showAuthFeedback('Please enter both email and password.');
    try {
      await signInWithEmailAndPassword(auth, email, pass);
      showAuthFeedback('Signed in successfully!', false);
    } catch (err) {
      showAuthFeedback(err.message);
    }
  };
  document.getElementById('signupBtn').onclick = async () => {
    const email = document.getElementById('authEmail').value.trim();
    const pass = document.getElementById('authPassword').value;
    if (!auth) return showAuthFeedback('Firebase keys not configured yet. Add them in firebase-config.js to enable cloud accounts.');
    if (!email || pass.length < 6) return showAuthFeedback('Enter a valid email and password (6+ characters).');
    try {
      await createUserWithEmailAndPassword(auth, email, pass);
      showAuthFeedback('Account created and synced!', false);
    } catch (err) {
      showAuthFeedback(err.message);
    }
  };
  document.getElementById('logoutBtn').onclick = async () => {
    if (auth) await signOut(auth);
  };

  // Currency & Allowance inside Profile Popover
  document.getElementById('currencySelect').onchange = async (e) => {
    state.currency = e.target.value;
    await saveData();
    renderAll();
  };
  document.getElementById('saveAllowanceBtn').onclick = async () => {
    state.monthlyAllowance = parseFloat(document.getElementById('allowanceInput').value) || 0;
    await saveData();
    renderAll();
    const msg = document.getElementById('settingsSavedMsg');
    msg.textContent = 'Allowance saved!';
    msg.classList.remove('hidden');
    setTimeout(() => msg.classList.add('hidden'), 2000);
  };

  // Custom Calendar Triggers
  document.getElementById('txDateBtn').onclick = () => openCustomCalendar('txDate', 'txDateDisplay');
  document.getElementById('editTxDateBtn').onclick = () => openCustomCalendar('editTxDate', 'editTxDateDisplay');
  document.getElementById('goalDateBtn').onclick = () => openCustomCalendar('goalDateInput', 'goalDateDisplay');
  document.getElementById('calPrevMonth').onclick = () => {
    calViewMonth--; if (calViewMonth < 0) { calViewMonth = 11; calViewYear--; } renderCalendarGrid();
  };
  document.getElementById('calNextMonth').onclick = () => {
    calViewMonth++; if (calViewMonth > 11) { calViewMonth = 0; calViewYear++; } renderCalendarGrid();
  };
  document.getElementById('calTodayBtn').onclick = () => {
    const t = new Date().toISOString().slice(0, 10);
    if (calTargetInput) calTargetInput.value = t;
    if (calTargetDisplay) calTargetDisplay.textContent = formatDatePretty(t);
    document.getElementById('calendarModal').classList.add('hidden');
  };

  // Bottom Navigation
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.nav-btn').forEach(b => {
        b.classList.remove('active', 'text-emerald-600');
        b.classList.add('text-slate-400');
      });
      btn.classList.add('active', 'text-emerald-600');
      btn.classList.remove('text-slate-400');
      document.querySelectorAll('.tab-content').forEach(sec => sec.classList.add('hidden'));
      document.getElementById(`tab-${btn.dataset.tab}`).classList.remove('hidden');
      renderAll();
    };
  });

  // Expense / Income Toggle
  const togExp = document.getElementById('toggleExpense');
  const togInc = document.getElementById('toggleIncome');
  togExp.onclick = () => {
    currentTxType = 'expense';
    togExp.className = 'py-1.5 text-sm font-semibold rounded-lg bg-white text-emerald-700 shadow-sm transition';
    togInc.className = 'py-1.5 text-sm font-semibold rounded-lg text-slate-600 transition';
    document.getElementById('incomeTypeWrapper').classList.add('hidden');
    document.getElementById('txSubmitBtn').textContent = '+ Add Expense';
    populateCategories();
  };
  togInc.onclick = () => {
    currentTxType = 'income';
    togInc.className = 'py-1.5 text-sm font-semibold rounded-lg bg-white text-emerald-700 shadow-sm transition';
    togExp.className = 'py-1.5 text-sm font-semibold rounded-lg text-slate-600 transition';
    document.getElementById('incomeTypeWrapper').classList.remove('hidden');
    document.getElementById('txSubmitBtn').textContent = '+ Add Income';
    populateCategories();
  };

  // Custom Category Modal
  document.getElementById('addCustomCatBtn').onclick = () => {
    document.getElementById('customCatInput').value = '';
    openModal('customCatModal');
  };
  document.getElementById('saveCustomCatBtn').onclick = async () => {
    const name = document.getElementById('customCatInput').value.trim();
    if (!name) return;
    const arr = currentTxType === 'expense' ? state.expenseCategories : state.incomeCategories;
    if (!arr.includes(name)) {
      arr.push(name);
      await saveData();
    }
    populateCategories();
    document.getElementById('txCategory').value = name;
    closeAllModals();
  };

  // Submit Transaction
  document.getElementById('transactionForm').onsubmit = async (e) => {
    e.preventDefault();
    const amount = parseFloat(document.getElementById('txAmount').value);
    const category = document.getElementById('txCategory').value;
    const date = document.getElementById('txDate').value;
    const note = document.getElementById('txNote').value.trim();
    const incomeType = currentTxType === 'income' ? document.querySelector('input[name="incomeType"]:checked').value : null;

    if (!amount || !category || !date) return;
    state.transactions.push({ id: crypto.randomUUID(), type: currentTxType, amount, category, date, note, incomeType });
    await saveData();
    e.target.reset();
    const resetDate = new Date().toISOString().slice(0, 10);
    document.getElementById('txDate').value = resetDate;
    document.getElementById('txDateDisplay').textContent = formatDatePretty(resetDate);
    selectedMonth = date.slice(0, 7);
    renderAll();
  };

  // Edit / Delete Transaction (with in-app confirmation modal)
  document.getElementById('saveEditTxBtn').onclick = async () => {
    const id = document.getElementById('editTxId').value;
    const tx = state.transactions.find(t => t.id === id);
    if (!tx) return;
    tx.amount = parseFloat(document.getElementById('editTxAmount').value) || tx.amount;
    tx.category = document.getElementById('editTxCategory').value.trim() || tx.category;
    tx.date = document.getElementById('editTxDate').value || tx.date;
    tx.note = document.getElementById('editTxNote').value.trim();

    if (tx.type === 'income' && !tx.isAllowance && tx.incomeType !== 'allowance') {
      const selectedType = document.querySelector('input[name="editIncomeType"]:checked')?.value;
      if (selectedType === 'active' || selectedType === 'passive') {
        tx.incomeType = selectedType;
      }
    }

    await saveData();
    closeAllModals();
    renderAll();
  };
  document.getElementById('deleteEditTxBtn').onclick = () => {
    const id = document.getElementById('editTxId').value;
    const tx = state.transactions.find(t => t.id === id);
    if (!tx) return;
    const label = tx.note || tx.category;
    openConfirmDelete(
      'Delete Transaction',
      `Are you sure you want to delete "${label}" (${fmt(tx.amount)})? This action cannot be undone.`,
      async () => {
        state.transactions = state.transactions.filter(t => t.id !== id);
        await saveData();
        closeAllModals();
        renderAll();
      }
    );
  };

  // Confirmation Modal Buttons
  document.getElementById('cancelDeleteBtn').onclick = () => {
    pendingDeleteAction = null;
    document.getElementById('confirmDeleteModal').classList.add('hidden');
  };
  document.getElementById('confirmDeleteBtn').onclick = async () => {
    const action = pendingDeleteAction;
    pendingDeleteAction = null;
    document.getElementById('confirmDeleteModal').classList.add('hidden');
    if (action) await action();
  };

  // Close buttons & click-outside-backdrop-to-close for centered modals
  document.querySelectorAll('.close-modal').forEach(b => b.onclick = (e) => {
    const modal = e.target.closest('.modal-backdrop');
    if (modal) modal.classList.add('hidden');
  });
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    };
  });

  document.getElementById('ffInfoBtn').onclick = () => openModal('ffInfoModal');
  document.getElementById('addGoalBtn').onclick = () => {
    document.getElementById('goalDateInput').value = '';
    document.getElementById('goalDateDisplay').textContent = 'Target date';
    openModal('goalModal');
  };
  document.getElementById('saveGoalBtn').onclick = async () => {
    const name = document.getElementById('goalNameInput').value.trim();
    const target = parseFloat(document.getElementById('goalTargetInput').value);
    const targetDate = document.getElementById('goalDateInput').value;
    if (!name || !target) return;
    state.goals.push({ id: crypto.randomUUID(), name, target, targetDate });
    await saveData();
    document.getElementById('goalNameInput').value = '';
    document.getElementById('goalTargetInput').value = '';
    closeAllModals();
    renderGoalsTab();
  };

  // Floating AI Coach Chat Widget
  document.getElementById('openAiCoachBtn').onclick = (e) => {
    e.stopPropagation();
    closeAllHeaderPopovers();
    document.getElementById('aiCoachWidget').classList.toggle('hidden');
  };
  document.getElementById('closeAiCoachBtn').onclick = closeAiWidget;

  document.getElementById('runAiCoachBtn').onclick = async () => {
    const box = document.getElementById('aiCoachResponse');
    const data = getMonthTotals(selectedMonth);
    const allTime = calcAllTimeSavings();
    if (!GEMINI_API_KEY || GEMINI_API_KEY.startsWith('YOUR_')) {
      box.textContent = `Month: ${formatMonthLabel(selectedMonth)} (${state.currency})\nTotal Income: ${fmt(data.totalIncome)}\nTotal Expenses: ${fmt(data.totalExpenses)}\nNet: ${data.net >= 0 ? '+' : '-'}${fmt(data.net)}\nAll-Time Savings: ${fmt(allTime)}\n\nTip: Add your Gemini API key in firebase-config.js for live AI anomaly detection and coaching.`;
      return;
    }
    box.textContent = 'Analyzing your finances...';
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Act as a concise personal finance coach (${state.currency}). Month ${selectedMonth}: Income $${data.totalIncome.toFixed(2)} (Active $${data.active.toFixed(2)}, Passive $${data.passive.toFixed(2)}, Allowance $${data.allowance.toFixed(2)}), Expenses $${data.totalExpenses.toFixed(2)}, Net $${data.net.toFixed(2)}, All-time savings $${allTime.toFixed(2)}. Give 2-3 brief actionable bullets.` }] }]
        })
      });
      const json = await res.json();
      box.textContent = json.candidates?.[0]?.content?.parts?.[0]?.text || 'No response received.';
    } catch (e) {
      box.textContent = 'Error connecting to Gemini API. Check your key in firebase-config.js.';
    }
  };
});
