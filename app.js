import { FIREBASE_CONFIG, GEMINI_API_KEY } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getFirestore, doc, getDoc, setDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// ==================== STATE & DEFAULTS ====================
const DEFAULT_ALLOWANCE = 466.67;
const STORAGE_KEY = 'savewise_sgd_data_v2';

let db = null;
const isFirebaseConfigured = FIREBASE_CONFIG.apiKey && !FIREBASE_CONFIG.apiKey.startsWith('YOUR_');

if (isFirebaseConfigured) {
  try {
    const app = initializeApp(FIREBASE_CONFIG);
    db = getFirestore(app);
  } catch (err) {
    console.warn('Firebase init failed, using localStorage:', err);
  }
}

// Starts completely empty (no demo transactions, no preset categories)
let state = {
  monthlyAllowance: DEFAULT_ALLOWANCE,
  expenseCategories: [],
  incomeCategories: [],
  transactions: [], // { id, type, amount, category, date, note, incomeType, isAllowance? }
  goals: []         // { id, name, target, targetDate }
};

let currentTxType = 'expense';
let selectedMonth = new Date().toISOString().slice(0, 7); // YYYY-MM
let expanded = { expTrends: false, expHist: false, incTrends: false, incHist: false };
let charts = { mom: null, expPie: null, incPie: null };

// ==================== STORAGE HELPERS ====================
async function loadData() {
  const local = localStorage.getItem(STORAGE_KEY);
  if (local) {
    state = { ...state, ...JSON.parse(local) };
  }
  if (db) {
    try {
      const snap = await getDoc(doc(db, 'users', 'default_user'));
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
  if (db) {
    try {
      await setDoc(doc(db, 'users', 'default_user'), state);
    } catch (e) {
      console.warn('Cloud save skipped:', e);
    }
  }
}

// Automatically generate the Fixed Allowance entry for a month if not yet present
function ensureAllowanceForMonth(ym) {
  const hasAllowance = state.transactions.some(
    t => t.isAllowance && t.date.startsWith(ym)
  );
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

// ==================== CALCULATIONS ====================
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

function getAllActiveMonths() {
  const months = new Set(state.transactions.map(t => t.date.slice(0, 7)));
  months.add(selectedMonth);
  return Array.from(months).sort();
}

function calcAllTimeSavings() {
  return getAllActiveMonths().reduce((sum, ym) => sum + getMonthTotals(ym).net, 0);
}

// ==================== RENDERING ====================
function populateCategories() {
  const sel = document.getElementById('txCategory');
  const cats = currentTxType === 'expense' ? state.expenseCategories : state.incomeCategories;
  sel.innerHTML = `<option value="" disabled selected>Category</option>` +
    cats.map(c => `<option value="${c}">${c}</option>`).join('');
}

function renderAll() {
  ensureAllowanceForMonth(selectedMonth);
  const monthLabel = formatMonthLabel(selectedMonth);
  const homeBadge = document.getElementById('homeMonthBadge');
  if (homeBadge) homeBadge.textContent = monthLabel;

  renderHome();
  renderExpensesTab();
  renderIncomeTab();
  renderGoalsTab();
  renderNotifications();
}

function renderHome() {
  const data = getMonthTotals(selectedMonth);
  document.getElementById('statementMonthLabel').textContent = formatMonthShort(selectedMonth) + ' ' + selectedMonth.slice(0, 4);
  document.getElementById('stmtActive').textContent = fmt(data.active);
  document.getElementById('stmtPassive').textContent = fmt(data.passive);
  document.getElementById('stmtAllowance').textContent = fmt(data.allowance);
  document.getElementById('stmtTotalIncome').textContent = fmt(data.totalIncome);
  document.getElementById('stmtTotalExpenses').textContent = fmt(data.totalExpenses);

  const netEl = document.getElementById('stmtNetIncome');
  netEl.textContent = `${data.net >= 0 ? '+' : '-'}${fmt(data.net)}`;
  netEl.className = `px-2.5 py-0.5 rounded-full text-sm font-bold ${data.net >= 0 ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'}`;

  // MoM Line Chart (5 months ending at selectedMonth)
  const months = getLastNMonths(selectedMonth, 5);
  const labels = months.map(formatMonthShort);
  const incData = months.map(ym => getMonthTotals(ym).totalIncome);
  const expData = months.map(ym => getMonthTotals(ym).totalExpenses);
  const netData = months.map(ym => getMonthTotals(ym).net);

  const sub = document.getElementById('momSubtitle');
  if (sub) sub.textContent = `5-Month Overview (${labels[0]} - ${labels[labels.length - 1]} ${selectedMonth.slice(0, 4)})`;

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
  // items: [{ label, value, color }]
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
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '62%',
      plugins: { legend: { display: false } }
    }
  });

  const legendEl = document.getElementById(legendId);
  if (!legendEl) return;
  legendEl.innerHTML = hasData ? items.map(i => {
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
  const headerEl = document.getElementById(headerId);
  if (headerEl) {
    headerEl.innerHTML = `
      <span></span>
      <span class="text-center">${formatMonthShort(m1)}</span>
      <span class="text-center">${formatMonthShort(m2)}</span>
      <span class="text-center">${formatMonthShort(m3)}</span>
      <span class="text-right">Var</span>`;
  }

  const cats = type === 'expense' ? state.expenseCategories : state.incomeCategories;
  const rows = cats.map(cat => {
    const sum = (ym) => state.transactions
      .filter(t => t.type === type && t.category === cat && t.date.startsWith(ym))
      .reduce((s, t) => s + t.amount, 0);
    const v1 = sum(m1), v2 = sum(m2), v3 = sum(m3);
    const pct = v2 > 0 ? ((v3 - v2) / v2) * 100 : (v3 > 0 ? 100 : 0);
    return { cat, v1, v2, v3, pct };
  }).filter(r => r.v1 || r.v2 || r.v3);

  const visible = isExpanded ? rows : rows.slice(0, 4);
  const container = document.getElementById(containerId);
  container.innerHTML = visible.length ? visible.map(r => {
    const isGood = type === 'income' ? r.pct >= 0 : r.pct <= 0;
    const color = r.pct === 0 ? 'text-slate-400' : (isGood ? 'text-emerald-600' : 'text-rose-500');
    const arrow = r.pct > 0 ? ' ↑' : (r.pct < 0 ? ' ↓' : ' —');
    const pill = (val, isCurr) => val > 0
      ? `<span class="pill-bar ${isCurr ? 'pill-curr' : 'pill-prev'}">${fmtShort(val)}</span>`
      : `<span class="pill-bar pill-zero">$0</span>`;
    return `
      <div class="trend-grid">
        <span class="font-medium text-slate-700 truncate">${r.cat}</span>
        ${pill(r.v1, false)}
        ${pill(r.v2, false)}
        ${pill(r.v3, true)}
        <span class="font-semibold ${color} text-right text-[10px]">${r.pct > 0 ? '+' : ''}${r.pct.toFixed(1)}%${arrow}</span>
      </div>`;
  }).join('') : `<p class="text-slate-400 italic py-2 text-center">No ${type} transactions yet.</p>`;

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
  document.getElementById('expPageTotal').innerHTML = `${fmt(data.totalExpenses)} <span class="text-xs font-medium text-slate-400">SGD</span>`;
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
  document.getElementById('incPageTotal').innerHTML = `${fmt(data.totalIncome)} <span class="text-xs font-medium text-slate-400">SGD</span>`;
  // Exact setup: Hollow Pie Chart shows Active / Passive / Allowance
  const items = [];
  if (data.active > 0) items.push({ label: 'Active Income', value: data.active, color: '#10b981' });
  if (data.passive > 0) items.push({ label: 'Passive Income', value: data.passive, color: '#3b82f6' });
  if (data.allowance > 0) items.push({ label: 'Allowance', value: data.allowance, color: '#f59e0b' });
  renderDoughnutWithLegend('incomePieChart', 'incomePieLegend', 'incPie', items);
  // Trend table shows custom categories
  renderCategoryTrends('incomeTrendHeaders', 'incomeTrendsList', 'toggleMoreIncTrends', 'income', expanded.incTrends, 'incTrends');
  renderHistory('incomeHistoryList', 'toggleMoreIncHistory', 'income', expanded.incHist, 'incHist');
}

function renderGoalsTab() {
  const data = getMonthTotals(selectedMonth);
  const ffRatio = data.totalExpenses > 0 ? Math.min((data.passive / data.totalExpenses) * 100, 100) : 0;
  document.getElementById('ffPercentBadge').textContent = `${ffRatio.toFixed(1)}%`;
  document.getElementById('ffProgressBar').style.width = `${ffRatio}%`;
  const cap = document.getElementById('ffCaption');
  if (cap) cap.textContent = `${ffRatio.toFixed(1)}% of expenses covered by passive income (resets monthly)`;

  document.getElementById('ffModalDetails').innerHTML = `
    <p>Passive Income (${formatMonthShort(selectedMonth)}): <strong>${fmt(data.passive)}</strong></p>
    <p>Total Expenses (${formatMonthShort(selectedMonth)}): <strong>${fmt(data.totalExpenses)}</strong></p>
    <p>Coverage: <strong class="text-emerald-600">${ffRatio.toFixed(1)}%</strong></p>`;

  const allTime = calcAllTimeSavings();
  document.getElementById('allTimeSavingsValue').innerHTML = `${allTime < 0 ? '-' : ''}${fmt(allTime)} <span class="text-sm font-medium text-emerald-100">SGD</span>`;

  // MoM Savings Growth Table (Green positive / Red negative)
  let running = 0;
  const growthHtml = getAllActiveMonths().map(ym => {
    const net = getMonthTotals(ym).net;
    running += net;
    const netColor = net >= 0 ? 'text-emerald-600' : 'text-rose-500';
    return `
      <tr>
        <td class="py-2 text-slate-700">${formatMonthShort(ym)} ${ym.slice(0, 4)}</td>
        <td class="py-2 text-right font-semibold ${netColor}">${net >= 0 ? '+' : '-'}${fmt(net)}</td>
        <td class="py-2 text-right font-medium text-slate-800">${running < 0 ? '-' : ''}${fmt(running)}</td>
      </tr>`;
  }).join('');
  document.getElementById('savingsGrowthBody').innerHTML = growthHtml;

  // Goals List (Progress % in green)
  const goalsEl = document.getElementById('goalsList');
  goalsEl.innerHTML = state.goals.length ? state.goals.map(g => {
    const pct = Math.max(0, Math.min((allTime / g.target) * 100, 100));
    return `
      <div>
        <div class="flex justify-between items-baseline mb-1">
          <span class="font-semibold text-sm text-slate-800">${g.name}</span>
          <button data-del-goal="${g.id}" class="text-[11px] text-slate-300 hover:text-rose-500"><i class="fa-solid fa-trash"></i></button>
        </div>
        <div class="flex justify-between text-[11px] mb-1">
          <span class="text-slate-500">${fmt(Math.max(0, allTime))} / ${fmt(g.target)} • <strong class="text-emerald-600">${pct.toFixed(1)}%</strong></span>
          <span class="text-slate-400">Target: ${g.targetDate || '—'}</span>
        </div>
        <div class="w-full h-2 bg-slate-100 border border-slate-200 rounded-full overflow-hidden">
          <div class="h-full bg-emerald-500 rounded-full" style="width: ${pct}%"></div>
        </div>
      </div>`;
  }).join('') : `<p class="text-xs text-slate-400 italic text-center py-2">No goals yet. Tap "+ Add Goal" to create one.</p>`;

  goalsEl.querySelectorAll('[data-del-goal]').forEach(btn => {
    btn.onclick = async () => {
      state.goals = state.goals.filter(g => g.id !== btn.dataset.delGoal);
      await saveData();
      renderGoalsTab();
    };
  });
}

function renderNotifications() {
  const list = document.getElementById('notifList');
  const badge = document.getElementById('notifBadge');
  const alerts = [];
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
  list.innerHTML = alerts.length
    ? alerts.map(a => `<li class="p-2 bg-slate-50 border border-slate-200 rounded-lg">${a}</li>`).join('')
    : `<li class="text-slate-400 italic py-2 text-center">No new alerts right now.</li>`;
}

// ==================== EDIT MODAL ====================
function openEditModal(id) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx) return;
  document.getElementById('editTxId').value = tx.id;
  document.getElementById('editTxAmount').value = tx.amount;
  document.getElementById('editTxCategory').value = tx.category;
  document.getElementById('editTxDate').value = tx.date;
  document.getElementById('editTxNote').value = tx.note || '';
  document.getElementById('editTxModal').classList.remove('hidden');
}

// ==================== EVENT LISTENERS ====================
document.addEventListener('DOMContentLoaded', async () => {
  await loadData();
  const picker = document.getElementById('globalMonthPicker');
  picker.value = selectedMonth;
  document.getElementById('txDate').value = new Date().toISOString().slice(0, 10);
  populateCategories();
  renderAll();

  picker.onchange = () => {
    selectedMonth = picker.value;
    ensureAllowanceForMonth(selectedMonth);
    renderAll();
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

  // Add Custom Category
  document.getElementById('addCustomCatBtn').onclick = async () => {
    const name = prompt(`Enter new ${currentTxType} category name:`)?.trim();
    if (!name) return;
    const arr = currentTxType === 'expense' ? state.expenseCategories : state.incomeCategories;
    if (!arr.includes(name)) {
      arr.push(name);
      await saveData();
    }
    populateCategories();
    document.getElementById('txCategory').value = name;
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
    document.getElementById('txDate').value = new Date().toISOString().slice(0, 10);
    selectedMonth = date.slice(0, 7);
    picker.value = selectedMonth;
    renderAll();
  };

  // Save / Delete Edit Transaction
  document.getElementById('saveEditTxBtn').onclick = async () => {
    const id = document.getElementById('editTxId').value;
    const tx = state.transactions.find(t => t.id === id);
    if (!tx) return;
    tx.amount = parseFloat(document.getElementById('editTxAmount').value) || tx.amount;
    tx.category = document.getElementById('editTxCategory').value.trim() || tx.category;
    tx.date = document.getElementById('editTxDate').value || tx.date;
    tx.note = document.getElementById('editTxNote').value.trim();
    await saveData();
    closeAllModals();
    renderAll();
  };

  document.getElementById('deleteEditTxBtn').onclick = async () => {
    const id = document.getElementById('editTxId').value;
    state.transactions = state.transactions.filter(t => t.id !== id);
    await saveData();
    closeAllModals();
    renderAll();
  };

  // Modals
  const closeAllModals = () => document.querySelectorAll('.modal-backdrop').forEach(m => m.classList.add('hidden'));
  document.querySelectorAll('.close-modal').forEach(b => b.onclick = closeAllModals);

  document.getElementById('notifBtn').onclick = () => document.getElementById('notifDropdown').classList.toggle('hidden');
  document.getElementById('clearNotifBtn').onclick = () => {
    document.getElementById('notifBadge').classList.add('hidden');
    document.getElementById('notifDropdown').classList.add('hidden');
  };

  document.getElementById('ffInfoBtn').onclick = () => document.getElementById('ffInfoModal').classList.remove('hidden');
  document.getElementById('settingsBtn').onclick = () => {
    document.getElementById('allowanceInput').value = state.monthlyAllowance;
    document.getElementById('settingsModal').classList.remove('hidden');
  };
  document.getElementById('saveAllowanceBtn').onclick = async () => {
    state.monthlyAllowance = parseFloat(document.getElementById('allowanceInput').value) || 0;
    await saveData();
    closeAllModals();
    renderAll();
  };

  document.getElementById('addGoalBtn').onclick = () => document.getElementById('goalModal').classList.remove('hidden');
  document.getElementById('saveGoalBtn').onclick = async () => {
    const name = document.getElementById('goalNameInput').value.trim();
    const target = parseFloat(document.getElementById('goalTargetInput').value);
    const targetDate = document.getElementById('goalDateInput').value;
    if (!name || !target) return;
    state.goals.push({ id: crypto.randomUUID(), name, target, targetDate });
    await saveData();
    closeAllModals();
    renderGoalsTab();
  };

  // AI Coach
  document.getElementById('openAiCoachBtn').onclick = () => document.getElementById('aiCoachModal').classList.remove('hidden');
  document.getElementById('runAiCoachBtn').onclick = async () => {
    const box = document.getElementById('aiCoachResponse');
    const data = getMonthTotals(selectedMonth);
    const allTime = calcAllTimeSavings();
    if (!GEMINI_API_KEY || GEMINI_API_KEY.startsWith('YOUR_')) {
      box.textContent = `Month: ${formatMonthLabel(selectedMonth)}\nTotal Income: ${fmt(data.totalIncome)}\nTotal Expenses: ${fmt(data.totalExpenses)}\nNet: ${data.net >= 0 ? '+' : '-'}${fmt(data.net)}\nAll-Time Savings: ${fmt(allTime)}\n\nTip: Add your Gemini API key in firebase-config.js for live AI anomaly detection and coaching.`;
      return;
    }
    box.textContent = 'Analyzing your finances...';
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Act as a concise personal finance coach (SGD). Month ${selectedMonth}: Income $${data.totalIncome.toFixed(2)} (Active $${data.active.toFixed(2)}, Passive $${data.passive.toFixed(2)}, Allowance $${data.allowance.toFixed(2)}), Expenses $${data.totalExpenses.toFixed(2)}, Net $${data.net.toFixed(2)}, All-time savings $${allTime.toFixed(2)}. Give 2-3 brief actionable bullets.` }] }]
        })
      });
      const json = await res.json();
      box.textContent = json.candidates?.[0]?.content?.parts?.[0]?.text || 'No response received.';
    } catch (e) {
      box.textContent = 'Error connecting to Gemini API. Check your key in firebase-config.js.';
    }
  };
});
