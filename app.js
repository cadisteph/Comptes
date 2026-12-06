import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, collection, addDoc, onSnapshot,
  doc, updateDoc, deleteDoc, setDoc, query, orderBy
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================================
// 1. CONFIGURATION FIREBASE (Optionnel : laissez vide pour tester en local)
// ============================================================================
const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

const DEFAULT_ACCOUNTS = [
  { id: 'acc_courant', name: 'Compte Courant', initialBalance: 0 }
];

const DEFAULT_CATEGORIES = [
  '🛒 Alimentation',
  '🏠 Logement & Factures',
  '⛽ Transport & Auto',
  '🍽️ Loisirs & Sorties',
  '💊 Santé',
  '🧸 Enfants',
  '💶 Salaire / Revenus',
  '📦 Autre'
];

let transactions = [];
let accounts = [...DEFAULT_ACCOUNTS];
let categories = [...DEFAULT_CATEGORIES];
let recurringTemplates = [];

let selectedAccountId = 'ALL';
let currentDate = new Date();
let chartInstance = null;
let db = null;
let useCloud = false;

let userProfile = { userName: 'Moi', familyId: 'foyer-commun' };
try {
  const savedProfile = JSON.parse(localStorage.getItem('budget_profile'));
  if (savedProfile) userProfile = { ...userProfile, ...savedProfile };
} catch (e) {}

// ============================================================================
// 2. NAVIGATION (Définie immédiatement pour garantir l'activation des onglets)
// ============================================================================
window.switchTab = function(tabName) {
  document.querySelectorAll('.tab-view').forEach(el => el.classList.add('hidden'));
  const targetView = document.getElementById(`view-${tabName}`);
  if (targetView) targetView.classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.remove('text-slate-900', 'font-bold');
    btn.classList.add('text-slate-400');
  });
  const activeBtn = document.getElementById(`nav-${tabName}`);
  if (activeBtn) {
    activeBtn.classList.remove('text-slate-400');
    activeBtn.classList.add('text-slate-900', 'font-bold');
  }

  if (tabName === 'charts') {
    renderTransactionsAndCharts();
  }
};

window.openModal = () => {
  const modal = document.getElementById('addModal');
  if (modal) modal.classList.remove('hidden');
};

window.closeModal = () => {
  const modal = document.getElementById('addModal');
  if (modal) modal.classList.add('hidden');
};

window.changeSelectedAccount = function(accId) {
  selectedAccountId = accId;
  renderAll();
};

window.changeMonth = function(delta) {
  currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + delta, 1);
  renderAll();
};

// ============================================================================
// 3. INITIALISATION
// ============================================================================
window.addEventListener('DOMContentLoaded', () => {
  const userNameEl = document.getElementById('userNameInput');
  const familyIdEl = document.getElementById('familyIdInput');
  const dateEl = document.getElementById('date');
  const projMonthEl = document.getElementById('projectionTargetMonth');

  if (userNameEl) userNameEl.value = userProfile.userName;
  if (familyIdEl) familyIdEl.value = userProfile.familyId;
  if (dateEl) dateEl.valueAsDate = new Date();

  if (projMonthEl) {
    const nextMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
    projMonthEl.value = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}`;
  }

  initDatabase();
});

function initDatabase() {
  const statusEl = document.getElementById('syncStatus');

  if (firebaseConfig.apiKey && firebaseConfig.projectId) {
    try {
      const app = initializeApp(firebaseConfig);
      db = getFirestore(app);
      useCloud = true;
      if (statusEl) {
        statusEl.textContent = `☁️ Synchronisé (${userProfile.familyId})`;
        statusEl.className = "text-xs text-emerald-400";
      }
      listenToCloudData();
    } catch (e) {
      console.error("Erreur Firebase:", e);
      loadLocalData();
    }
  } else {
    loadLocalData();
  }
}

// ============================================================================
// 4. DONNÉES LOCALES & CLOUD
// ============================================================================
function listenToCloudData() {
  const famId = userProfile.familyId;

  const txQuery = query(collection(db, "families", famId, "transactions"), orderBy("date", "desc"));
  onSnapshot(txQuery, (snap) => {
    transactions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderAll();
  });

  const metaRef = doc(db, "families", famId, "settings", "metadata");
  onSnapshot(metaRef, (docSnap) => {
    if (docSnap.exists()) {
      const data = docSnap.data();
      accounts = Array.isArray(data.accounts) && data.accounts.length ? data.accounts : [...DEFAULT_ACCOUNTS];
      categories = Array.isArray(data.categories) && data.categories.length ? data.categories : [...DEFAULT_CATEGORIES];
      recurringTemplates = Array.isArray(data.recurringTemplates) ? data.recurringTemplates : [];
    } else {
      saveMetadata();
    }
    renderAll();
  });
}

function loadLocalData() {
  try {
    transactions = JSON.parse(localStorage.getItem('budget_transactions')) || [];
    accounts = JSON.parse(localStorage.getItem('budget_accounts')) || [...DEFAULT_ACCOUNTS];
    categories = JSON.parse(localStorage.getItem('budget_categories')) || [...DEFAULT_CATEGORIES];
    recurringTemplates = JSON.parse(localStorage.getItem('budget_recurring')) || [];
  } catch (e) {
    transactions = [];
    accounts = [...DEFAULT_ACCOUNTS];
    categories = [...DEFAULT_CATEGORIES];
    recurringTemplates = [];
  }
  renderAll();
}

function persistLocal() {
  localStorage.setItem('budget_transactions', JSON.stringify(transactions));
  localStorage.setItem('budget_accounts', JSON.stringify(accounts));
  localStorage.setItem('budget_categories', JSON.stringify(categories));
  localStorage.setItem('budget_recurring', JSON.stringify(recurringTemplates));
}

async function saveMetadata() {
  if (useCloud) {
    const metaRef = doc(db, "families", userProfile.familyId, "settings", "metadata");
    await setDoc(metaRef, { accounts, categories, recurringTemplates }, { merge: true });
  } else {
    persistLocal();
    renderAll();
  }
}

// ============================================================================
// 5. OPÉRATIONS
// ============================================================================
window.handleFormSubmit = async function(e) {
  e.preventDefault();
  const checkedType = document.querySelector('input[name="type"]:checked');
  const type = checkedType ? checkedType.value : 'expense';
  const amount = parseFloat(document.getElementById('amount').value);
  const date = document.getElementById('date').value;
  const title = document.getElementById('title').value.trim();
  const accountId = document.getElementById('txAccount').value || accounts[0].id;
  const paymentMethod = document.getElementById('paymentMethod').value;
  const category = document.getElementById('category').value || categories[0];
  const cleared = document.getElementById('cleared').value === 'true';

  if (isNaN(amount) || !title || !date) return;

  const newTx = {
    type, amount, date, title, accountId, paymentMethod, category, cleared,
    author: userProfile.userName,
    createdAt: new Date().toISOString()
  };

  if (useCloud) {
    await addDoc(collection(db, "families", userProfile.familyId, "transactions"), newTx);
  } else {
    newTx.id = Date.now().toString();
    transactions.unshift(newTx);
    persistLocal();
    renderAll();
  }

  document.getElementById('txForm').reset();
  document.getElementById('date').valueAsDate = new Date();
  window.closeModal();
};

window.toggleCleared = async function(id, currentStatus) {
  if (useCloud) {
    const docRef = doc(db, "families", userProfile.familyId, "transactions", id);
    await updateDoc(docRef, { cleared: !currentStatus });
  } else {
    const tx = transactions.find(t => String(t.id) === String(id));
    if (tx) tx.cleared = !currentStatus;
    persistLocal();
    renderAll();
  }
};

window.deleteTransaction = async function(id) {
  if (!confirm("Supprimer cette opération ?")) return;
  if (useCloud) {
    await deleteDoc(doc(db, "families", userProfile.familyId, "transactions", id));
  } else {
    transactions = transactions.filter(t => String(t.id) !== String(id));
    persistLocal();
    renderAll();
  }
};

// ============================================================================
// 6. ÉCHÉANCIER & PROJECTION
// ============================================================================
window.addRecurringTemplate = async function(e) {
  e.preventDefault();
  const dayVal = parseInt(document.getElementById('recDay').value, 10);
  const amountVal = parseFloat(document.getElementById('recAmount').value);
  const titleVal = document.getElementById('recTitle').value.trim();

  if (isNaN(dayVal) || dayVal < 1 || dayVal > 31 || isNaN(amountVal) || !titleVal) return;

  const template = {
    id: 'rec_' + Date.now(),
    type: document.getElementById('recType').value,
    amount: amountVal,
    title: titleVal,
    day: dayVal,
    accountId: document.getElementById('recAccount').value || accounts[0].id,
    category: document.getElementById('recCategory').value || categories[0],
    paymentMethod: document.getElementById('recMethod').value
  };

  recurringTemplates.push(template);
  await saveMetadata();
  e.target.reset();
};

window.deleteRecurringTemplate = async function(id) {
  if (!confirm("Supprimer ce modèle récurrent ?")) return;
  recurringTemplates = recurringTemplates.filter(r => r.id !== id);
  await saveMetadata();
};

window.projectRecurringToMonth = async function() {
  const targetMonthStr = document.getElementById('projectionTargetMonth').value;
  if (!targetMonthStr) return alert("Veuillez choisir un mois cible.");
  if (recurringTemplates.length === 0) return alert("Aucun modèle mensuel enregistré.");

  const [yearStr, monthStr] = targetMonthStr.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  const maxDaysInMonth = new Date(year, month, 0).getDate();

  let count = 0;
  for (const tpl of recurringTemplates) {
    if (selectedAccountId !== 'ALL' && tpl.accountId !== selectedAccountId) continue;

    const safeDay = Math.min(tpl.day, maxDaysInMonth);
    const formattedDate = `${yearStr}-${monthStr}-${String(safeDay).padStart(2, '0')}`;

    const projectedTx = {
      type: tpl.type,
      amount: tpl.amount,
      date: formattedDate,
      title: tpl.title,
      accountId: tpl.accountId,
      paymentMethod: tpl.paymentMethod,
      category: tpl.category,
      cleared: false,
      author: userProfile.userName + ' (Auto)',
      createdAt: new Date().toISOString()
    };

    if (useCloud) {
      await addDoc(collection(db, "families", userProfile.familyId, "transactions"), projectedTx);
    } else {
      projectedTx.id = Date.now().toString() + '_' + count;
      transactions.unshift(projectedTx);
    }
    count++;
  }

  if (!useCloud) {
    persistLocal();
    renderAll();
  }

  alert(`${count} opération(s) projetée(s) sur ${targetMonthStr} en statut « À venir » !`);
  currentDate = new Date(year, month - 1, 1);
  window.switchTab('operations');
};

// ============================================================================
// 7. COMPTES & CATÉGORIES
// ============================================================================
window.addAccount = async function(e) {
  e.preventDefault();
  const name = document.getElementById('newAccountName').value.trim();
  const initialBalance = parseFloat(document.getElementById('newAccountInitial').value) || 0;
  if (!name) return;

  accounts.push({ id: 'acc_' + Date.now(), name, initialBalance });
  await saveMetadata();
  e.target.reset();
};

window.deleteAccount = async function(id) {
  if (accounts.length <= 1) return alert("Vous devez conserver au moins un compte.");
  if (!confirm("Supprimer ce compte ?")) return;
  accounts = accounts.filter(a => a.id !== id);
  if (selectedAccountId === id) selectedAccountId = 'ALL';
  await saveMetadata();
};

window.addCategory = async function(e) {
  e.preventDefault();
  const name = document.getElementById('newCategoryName').value.trim();
  if (!name || categories.includes(name)) return;
  categories.push(name);
  await saveMetadata();
  e.target.reset();
};

window.deleteCategoryByIndex = async function(index) {
  if (categories.length <= 1) return alert("Conservez au moins une catégorie.");
  const catName = categories[index];
  if (!catName || !confirm(`Supprimer la catégorie "${catName}" ?`)) return;
  categories.splice(index, 1);
  await saveMetadata();
};

// ============================================================================
// 8. AFFICHAGE & GRAPHIQUES
// ============================================================================
function renderAll() {
  try {
    populateSelects();
    updateBalances();
    renderMonthLabel();
    renderTransactionsAndCharts();
    renderRecurringList();
    renderSettingsLists();
  } catch (err) {
    console.error("Erreur de rendu :", err);
  }
}

function populateSelects() {
  const filterEl = document.getElementById('accountFilter');
  if (filterEl) {
    const currentFilter = filterEl.value;
    filterEl.innerHTML = `<option value="ALL">🏦 Tous les comptes</option>` +
      accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('');
    filterEl.value = accounts.some(a => a.id === currentFilter) ? currentFilter : 'ALL';
  }

  const accOptions = accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('');
  const txAcc = document.getElementById('txAccount');
  const recAcc = document.getElementById('recAccount');
  if (txAcc) txAcc.innerHTML = accOptions;
  if (recAcc) recAcc.innerHTML = accOptions;

  if (selectedAccountId !== 'ALL') {
    if (txAcc) txAcc.value = selectedAccountId;
    if (recAcc) recAcc.value = selectedAccountId;
  }

  const catOptions = categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  const txCat = document.getElementById('category');
  const recCat = document.getElementById('recCategory');
  if (txCat) txCat.innerHTML = catOptions;
  if (recCat) recCat.innerHTML = catOptions;
}

function updateBalances() {
  let real = accounts
    .filter(a => selectedAccountId === 'ALL' || a.id === selectedAccountId)
    .reduce((sum, a) => sum + (parseFloat(a.initialBalance) || 0), 0);
  let forecast = real;

  transactions.forEach(tx => {
    if (selectedAccountId !== 'ALL' && tx.accountId !== selectedAccountId) return;
    const amt = parseFloat(tx.amount) || 0;
    const val = tx.type === 'income' ? amt : -amt;
    forecast += val;
    if (tx.cleared) real += val;
  });

  document.getElementById('realBalance').textContent = formatEuro(real);
  document.getElementById('forecastBalance').textContent = formatEuro(forecast);
}

function renderMonthLabel() {
  const label = currentDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  document.getElementById('currentMonthLabel').textContent = label;
  document.getElementById('chartMonthLabel').textContent = label;
}

function getPaymentBadge(method) {
  const map = {
    'CB': '💳 CB',
    'Virement': '🔄 Virement',
    'Prélèvement': '🏦 Prélèv.',
    'Espèces': '💵 Espèces',
    'Chèque': '📝 Chèque'
  };
  return map[method] || escapeHtml(method || '💳 CB');
}

function renderTransactionsAndCharts() {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  const filteredTx = transactions
    .filter(tx => {
      const d = new Date(tx.date + 'T00:00:00');
      const matchDate = !isNaN(d.getTime()) && d.getFullYear() === year && d.getMonth() === month;
      const matchAccount = selectedAccountId === 'ALL' || tx.accountId === selectedAccountId;
      return matchDate && matchAccount;
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  const listEl = document.getElementById('transactionsList');
  listEl.innerHTML = '';

  let monthInc = 0;
  let monthExp = 0;
  const categoryTotals = {};

  if (filteredTx.length === 0) {
    listEl.innerHTML = `<p class="text-center text-slate-400 text-xs py-8 bg-white rounded-2xl">Aucune opération sur cette période.</p>`;
  }

  filteredTx.forEach(tx => {
    const amt = parseFloat(tx.amount) || 0;
    if (tx.type === 'income') {
      monthInc += amt;
    } else {
      monthExp += amt;
      const catKey = tx.category || '📦 Autre';
      categoryTotals[catKey] = (categoryTotals[catKey] || 0) + amt;
    }

    const isIncome = tx.type === 'income';
    const dObj = new Date(tx.date + 'T00:00:00');
    const dateStr = !isNaN(dObj.getTime())
      ? dObj.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
      : tx.date;

    const accObj = accounts.find(a => a.id === tx.accountId);
    const accBadge = (selectedAccountId === 'ALL' && accObj)
      ? `<span class="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded text-[10px]">${escapeHtml(accObj.name)}</span>`
      : '';

    const item = document.createElement('div');
    item.className = `bg-white p-3 rounded-2xl shadow-2xs flex items-center justify-between border-l-4 ${tx.cleared ? 'border-emerald-500' : 'border-amber-400 bg-amber-50/30'}`;

    item.innerHTML = `
      <div class="flex items-center gap-2.5 overflow-hidden">
        <button type="button" onclick="toggleCleared('${escapeHtml(String(tx.id))}', ${Boolean(tx.cleared)})" class="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border ${tx.cleared ? 'bg-emerald-100 text-emerald-700 border-emerald-300' : 'bg-amber-100 text-amber-700 border-amber-300'}">
          ${tx.cleared ? '✓' : '⏳'}
        </button>
        <div class="truncate">
          <div class="flex items-center gap-1.5">
            <p class="font-semibold text-sm text-slate-800 truncate">${escapeHtml(tx.title)}</p>
            ${accBadge}
          </div>
          <p class="text-[11px] text-slate-400 truncate">
            ${dateStr} • ${getPaymentBadge(tx.paymentMethod)} • ${escapeHtml(tx.category || '')} • <span class="text-slate-500">${escapeHtml(tx.author || '')}</span>
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0 ml-2">
        <span class="font-bold text-sm ${isIncome ? 'text-emerald-600' : 'text-slate-800'}">
          ${isIncome ? '+' : '-'}${formatEuro(amt)}
        </span>
        <button type="button" onclick="deleteTransaction('${escapeHtml(String(tx.id))}')" class="text-slate-300 hover:text-rose-500 text-xs p-1">🗑️</button>
      </div>
    `;
    listEl.appendChild(item);
  });

  document.getElementById('monthIncome').textContent = '+' + formatEuro(monthInc);
  document.getElementById('monthExpense').textContent = '-' + formatEuro(monthExp);

  updateChartAndBreakdown(categoryTotals, monthExp);
}

function updateChartAndBreakdown(categoryTotals, totalExp) {
  const canvasEl = document.getElementById('expenseChart');
  const breakdownEl = document.getElementById('categoryBreakdown');
  if (!canvasEl || !breakdownEl || typeof Chart === 'undefined') return;

  const labels = Object.keys(categoryTotals);
  const data = Object.values(categoryTotals);
  const colors = ['#0f172a', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];

  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }

  chartInstance = new Chart(canvasEl.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['Aucune dépense'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: data.length ? colors : ['#e2e8f0'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }
      }
    }
  });

  if (!labels.length) {
    breakdownEl.innerHTML = `<p class="text-xs text-slate-400">Aucune dépense enregistrée ce mois-ci.</p>`;
    return;
  }

  breakdownEl.innerHTML = labels
    .map((cat, idx) => ({ cat, val: data[idx] }))
    .sort((a, b) => b.val - a.val)
    .map(item => {
      const pct = totalExp > 0 ? Math.round((item.val / totalExp) * 100) : 0;
      return `
        <div class="flex justify-between items-center py-1 border-b border-slate-100 last:border-0">
          <span class="text-xs font-medium text-slate-700">${escapeHtml(item.cat)}</span>
          <div class="text-right">
            <span class="text-xs font-bold text-slate-900">${formatEuro(item.val)}</span>
            <span class="text-[10px] text-slate-400 ml-1">(${pct}%)</span>
          </div>
        </div>
      `;
    }).join('');
}

function renderRecurringList() {
  const listEl = document.getElementById('recurringList');
  if (!listEl) return;

  if (recurringTemplates.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-slate-400 bg-white p-4 rounded-2xl text-center">Aucun modèle enregistré. Ajoutez vos charges fixes ci-dessus.</p>`;
    return;
  }

  listEl.innerHTML = recurringTemplates.map(tpl => {
    const acc = accounts.find(a => a.id === tpl.accountId)?.name || 'Compte';
    return `
      <div class="bg-white p-3 rounded-2xl shadow-2xs flex justify-between items-center">
        <div>
          <p class="text-xs font-bold text-slate-800">Le ${tpl.day} du mois • ${escapeHtml(tpl.title)}</p>
          <p class="text-[11px] text-slate-400">${escapeHtml(acc)} • ${escapeHtml(tpl.paymentMethod)} • ${escapeHtml(tpl.category)}</p>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold ${tpl.type === 'income' ? 'text-emerald-600' : 'text-rose-600'}">
            ${tpl.type === 'income' ? '+' : '-'}${formatEuro(tpl.amount)}
          </span>
          <button type="button" onclick="deleteRecurringTemplate('${escapeHtml(tpl.id)}')" class="text-slate-300 hover:text-rose-500 text-xs">🗑️</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderSettingsLists() {
  const accListEl = document.getElementById('accountsManageList');
  const catListEl = document.getElementById('categoriesManageList');

  if (accListEl) {
    accListEl.innerHTML = accounts.map(acc => `
      <div class="flex justify-between items-center bg-slate-50 px-3 py-2 rounded-xl text-xs">
        <div>
          <span class="font-bold text-slate-800">${escapeHtml(acc.name)}</span>
          <span class="text-slate-400 ml-2">(Init: ${formatEuro(acc.initialBalance || 0)})</span>
        </div>
        <button type="button" onclick="deleteAccount('${escapeHtml(acc.id)}')" class="text-rose-500 font-bold px-1">✕</button>
      </div>
    `).join('');
  }

  if (catListEl) {
    catListEl.innerHTML = categories.map((cat, idx) => `
      <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg text-xs">
        ${escapeHtml(cat)}
        <button type="button" onclick="deleteCategoryByIndex(${idx})" class="text-slate-400 hover:text-rose-600 font-bold">×</button>
      </span>
    `).join('');
  }
}

// ============================================================================
// 9. UTILITAIRES
// ============================================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEuro(num) {
  return (parseFloat(num) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

window.saveProfile = function() {
  userProfile.userName = document.getElementById('userNameInput').value.trim() || 'Moi';
  userProfile.familyId = document.getElementById('familyIdInput').value.trim() || 'foyer-commun';
  localStorage.setItem('budget_profile', JSON.stringify(userProfile));
  if (useCloud) listenToCloudData();
};

window.exportData = function() {
  const backup = { accounts, categories, recurringTemplates, transactions };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `budget-famille-complet-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
