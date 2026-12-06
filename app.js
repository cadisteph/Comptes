import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { 
  getFirestore, collection, addDoc, onSnapshot, 
  doc, updateDoc, deleteDoc, setDoc, query, orderBy 
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================================
// 1. CONFIGURATION FIREBASE (Collez vos clés ici pour synchroniser à deux)
// ============================================================================
const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

// Données par défaut au premier lancement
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

// État global
let transactions = [];
let accounts = [...DEFAULT_ACCOUNTS];
let categories = [...DEFAULT_CATEGORIES];
let recurringTemplates = [];

let selectedAccountId = 'ALL';
let currentDate = new Date();
let chartInstance = null;
let db = null;
let useCloud = false;

let userProfile = JSON.parse(localStorage.getItem('budget_profile')) || {
  userName: 'Moi',
  familyId: 'foyer-commun'
};

// ============================================================================
// 2. INITIALISATION
// ============================================================================
window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('userNameInput').value = userProfile.userName;
  document.getElementById('familyIdInput').value = userProfile.familyId;
  document.getElementById('date').valueAsDate = new Date();

  // Pré-remplir le mois cible de projection avec le mois suivant
  const nextMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
  document.getElementById('projectionTargetMonth').value = 
    `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}`;

  initDatabase();
});

function initDatabase() {
  const statusEl = document.getElementById('syncStatus');

  if (firebaseConfig.apiKey && firebaseConfig.projectId) {
    try {
      const app = initializeApp(firebaseConfig);
      db = getFirestore(app);
      useCloud = true;
      statusEl.textContent = `☁️ Synchronisé (${userProfile.familyId})`;
      statusEl.className = "text-xs text-emerald-400";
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
// 3. SYNCHRONISATION CLOUD & STOCKAGE LOCAL
// ============================================================================
function listenToCloudData() {
  const famId = userProfile.familyId;

  // 1. Écoute des opérations
  const txQuery = query(collection(db, "families", famId, "transactions"), orderBy("date", "desc"));
  onSnapshot(txQuery, (snap) => {
    transactions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderAll();
  });

  // 2. Écoute des paramètres partagés (Comptes, Catégories, Modèles récurrents)
  const metaRef = doc(db, "families", famId, "settings", "metadata");
  onSnapshot(metaRef, (docSnap) => {
    if (docSnap.exists()) {
      const data = docSnap.data();
      accounts = data.accounts?.length ? data.accounts : [...DEFAULT_ACCOUNTS];
      categories = data.categories?.length ? data.categories : [...DEFAULT_CATEGORIES];
      recurringTemplates = data.recurringTemplates || [];
    } else {
      saveMetadata();
    }
    renderAll();
  });
}

function loadLocalData() {
  transactions = JSON.parse(localStorage.getItem('budget_transactions')) || [];
  accounts = JSON.parse(localStorage.getItem('budget_accounts')) || [...DEFAULT_ACCOUNTS];
  categories = JSON.parse(localStorage.getItem('budget_categories')) || [...DEFAULT_CATEGORIES];
  recurringTemplates = JSON.parse(localStorage.getItem('budget_recurring')) || [];
  renderAll();
}

async function saveMetadata() {
  if (useCloud) {
    const metaRef = doc(db, "families", userProfile.familyId, "settings", "metadata");
    await setDoc(metaRef, { accounts, categories, recurringTemplates }, { merge: true });
  } else {
    localStorage.setItem('budget_accounts', JSON.stringify(accounts));
    localStorage.setItem('budget_categories', JSON.stringify(categories));
    localStorage.setItem('budget_recurring', JSON.stringify(recurringTemplates));
    renderAll();
  }
}

// ============================================================================
// 4. GESTION DES OPÉRATIONS (AJOUT, POINTAGE, SUPPRESSION)
// ============================================================================
window.handleFormSubmit = async function(e) {
  e.preventDefault();
  const type = document.querySelector('input[name="type"]:checked').value;
  const amount = parseFloat(document.getElementById('amount').value);
  const date = document.getElementById('date').value;
  const title = document.getElementById('title').value.trim();
  const accountId = document.getElementById('txAccount').value;
  const paymentMethod = document.getElementById('paymentMethod').value;
  const category = document.getElementById('category').value;
  const cleared = document.getElementById('cleared').value === 'true';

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
    localStorage.setItem('budget_transactions', JSON.stringify(transactions));
    renderAll();
  }

  document.getElementById('txForm').reset();
  document.getElementById('date').valueAsDate = new Date();
  closeModal();
};

window.toggleCleared = async function(id, currentStatus) {
  if (useCloud) {
    const docRef = doc(db, "families", userProfile.familyId, "transactions", id);
    await updateDoc(docRef, { cleared: !currentStatus });
  } else {
    const tx = transactions.find(t => t.id === id);
    if (tx) tx.cleared = !currentStatus;
    localStorage.setItem('budget_transactions', JSON.stringify(transactions));
    renderAll();
  }
};

window.deleteTransaction = async function(id) {
  if (!confirm("Supprimer cette opération ?")) return;
  if (useCloud) {
    await deleteDoc(doc(db, "families", userProfile.familyId, "transactions", id));
  } else {
    transactions = transactions.filter(t => t.id !== id);
    localStorage.setItem('budget_transactions', JSON.stringify(transactions));
    renderAll();
  }
};

// ============================================================================
// 5. ÉCHÉANCIER & PROJECTION DES DÉPENSES MENSUELLES
// ============================================================================
window.addRecurringTemplate = async function(e) {
  e.preventDefault();
  const template = {
    id: 'rec_' + Date.now(),
    type: document.getElementById('recType').value,
    amount: parseFloat(document.getElementById('recAmount').value),
    title: document.getElementById('recTitle').value.trim(),
    day: parseInt(document.getElementById('recDay').value, 10),
    accountId: document.getElementById('recAccount').value,
    category: document.getElementById('recCategory').value,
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
  const targetMonthStr = document.getElementById('projectionTargetMonth').value; // Format YYYY-MM
  if (!targetMonthStr) return alert("Veuillez choisir un mois cible.");
  if (recurringTemplates.length === 0) return alert("Aucun modèle mensuel enregistré.");

  const [yearStr, monthStr] = targetMonthStr.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10); // 1 à 12
  const maxDaysInMonth = new Date(year, month, 0).getDate();

  let count = 0;
  for (const tpl of recurringTemplates) {
    // Filtrer si un compte spécifique est sélectionné en haut, ou projeter tout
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
      cleared: false, // Toujours créé en statut "À venir / Prévu"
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
    localStorage.setItem('budget_transactions', JSON.stringify(transactions));
    renderAll();
  }

  alert(`${count} opération(s) projetée(s) sur ${targetMonthStr} en statut « À venir » !`);
  // Basculer automatiquement sur le mois projeté pour visualiser le résultat
  currentDate = new Date(year, month - 1, 1);
  switchTab('operations');
};

// ============================================================================
// 6. GESTION DES COMPTES & CATÉGORIES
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
  if (!confirm("Supprimer ce compte ? (Les opérations liées resteront en base mais sans compte actif)")) return;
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

window.deleteCategory = async function(catName) {
  if (categories.length <= 1) return alert("Conservez au moins une catégorie.");
  if (!confirm(`Supprimer la catégorie "${catName}" ?`)) return;
  categories = categories.filter(c => c !== catName);
  await saveMetadata();
};

// ============================================================================
// 7. RENDU VISUEL & GRAPHIQUES
// ============================================================================
function renderAll() {
  populateSelects();
  updateBalances();
  renderMonthLabel();
  renderTransactionsAndCharts();
  renderRecurringList();
  renderSettingsLists();
}

function populateSelects() {
  // Sélecteur de filtre en haut
  const filterEl = document.getElementById('accountFilter');
  const currentFilter = filterEl.value;
  filterEl.innerHTML = `<option value="ALL">🏦 Tous les comptes</option>` +
    accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
  filterEl.value = accounts.some(a => a.id === currentFilter) ? currentFilter : 'ALL';

  // Sélecteurs de comptes dans les formulaires
  const accOptions = accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
  document.getElementById('txAccount').innerHTML = accOptions;
  document.getElementById('recAccount').innerHTML = accOptions;
  if (selectedAccountId !== 'ALL') {
    document.getElementById('txAccount').value = selectedAccountId;
    document.getElementById('recAccount').value = selectedAccountId;
  }

  // Sélecteurs de catégories dans les formulaires
  const catOptions = categories.map(c => `<option value="${c}">${c}</option>`).join('');
  document.getElementById('category').innerHTML = catOptions;
  document.getElementById('recCategory').innerHTML = catOptions;
}

function updateBalances() {
  // Calcul des soldes initiaux selon le compte filtré
  let real = accounts
    .filter(a => selectedAccountId === 'ALL' || a.id === selectedAccountId)
    .reduce((sum, a) => sum + (a.initialBalance || 0), 0);
  let forecast = real;

  transactions.forEach(tx => {
    if (selectedAccountId !== 'ALL' && tx.accountId !== selectedAccountId) return;
    const val = tx.type === 'income' ? tx.amount : -tx.amount;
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
  return map[method] || method || '💳 CB';
}

function renderTransactionsAndCharts() {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  const filteredTx = transactions
    .filter(tx => {
      const d = new Date(tx.date);
      const matchDate = d.getFullYear() === year && d.getMonth() === month;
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
    if (tx.type === 'income') {
      monthInc += tx.amount;
    } else {
      monthExp += tx.amount;
      categoryTotals[tx.category] = (categoryTotals[tx.category] || 0) + tx.amount;
    }

    const isIncome = tx.type === 'income';
    const dateStr = new Date(tx.date).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    const accObj = accounts.find(a => a.id === tx.accountId);
    const accBadge = (selectedAccountId === 'ALL' && accObj) ? `<span class="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded text-[10px]">${accObj.name}</span>` : '';

    const item = document.createElement('div');
    item.className = `bg-white p-3 rounded-2xl shadow-2xs flex items-center justify-between border-l-4 ${tx.cleared ? 'border-emerald-500' : 'border-amber-400 bg-amber-50/30'}`;

    item.innerHTML = `
      <div class="flex items-center gap-2.5 overflow-hidden">
        <button onclick="toggleCleared('${tx.id}', ${tx.cleared})" class="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border ${tx.cleared ? 'bg-emerald-100 text-emerald-700 border-emerald-300' : 'bg-amber-100 text-amber-700 border-amber-300'}">
          ${tx.cleared ? '✓' : '⏳'}
        </button>
        <div class="truncate">
          <div class="flex items-center gap-1.5">
            <p class="font-semibold text-sm text-slate-800 truncate">${tx.title}</p>
            ${accBadge}
          </div>
          <p class="text-[11px] text-slate-400 truncate">
            ${dateStr} • ${getPaymentBadge(tx.paymentMethod)} • ${tx.category} • <span class="text-slate-500">${tx.author || ''}</span>
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0 ml-2">
        <span class="font-bold text-sm ${isIncome ? 'text-emerald-600' : 'text-slate-800'}">
          ${isIncome ? '+' : '-'}${formatEuro(tx.amount)}
        </span>
        <button onclick="deleteTransaction('${tx.id}')" class="text-slate-300 hover:text-rose-500 text-xs p-1">🗑️</button>
      </div>
    `;
    listEl.appendChild(item);
  });

  document.getElementById('monthIncome').textContent = '+' + formatEuro(monthInc);
  document.getElementById('monthExpense').textContent = '-' + formatEuro(monthExp);

  updateChartAndBreakdown(categoryTotals, monthExp);
}

function updateChartAndBreakdown(categoryTotals, totalExp) {
  const ctx = document.getElementById('expenseChart').getContext('2d');
  const labels = Object.keys(categoryTotals);
  const data = Object.values(categoryTotals);
  const colors = ['#0f172a', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];

  if (chartInstance) chartInstance.destroy();

  chartInstance = new Chart(ctx, {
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

  // Liste détaillée avec pourcentages
  const breakdownEl = document.getElementById('categoryBreakdown');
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
          <span class="text-xs font-medium text-slate-700">${item.cat}</span>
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
  if (recurringTemplates.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-slate-400 bg-white p-4 rounded-2xl text-center">Aucun modèle enregistré. Ajoutez vos charges fixes ci-dessus.</p>`;
    return;
  }

  listEl.innerHTML = recurringTemplates.map(tpl => {
    const acc = accounts.find(a => a.id === tpl.accountId)?.name || 'Compte';
    return `
      <div class="bg-white p-3 rounded-2xl shadow-2xs flex justify-between items-center">
        <div>
          <p class="text-xs font-bold text-slate-800">Le ${tpl.day} du mois • ${tpl.title}</p>
          <p class="text-[11px] text-slate-400">${acc} • ${tpl.paymentMethod} • ${tpl.category}</p>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold ${tpl.type === 'income' ? 'text-emerald-600' : 'text-rose-600'}">
            ${tpl.type === 'income' ? '+' : '-'}${formatEuro(tpl.amount)}
          </span>
          <button onclick="deleteRecurringTemplate('${tpl.id}')" class="text-slate-300 hover:text-rose-500 text-xs">🗑️</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderSettingsLists() {
  // Liste des comptes
  document.getElementById('accountsManageList').innerHTML = accounts.map(acc => `
    <div class="flex justify-between items-center bg-slate-50 px-3 py-2 rounded-xl text-xs">
      <div>
        <span class="font-bold text-slate-800">${acc.name}</span>
        <span class="text-slate-400 ml-2">(Init: ${formatEuro(acc.initialBalance || 0)})</span>
      </div>
      <button onclick="deleteAccount('${acc.id}')" class="text-rose-500 font-bold">✕</button>
    </div>
  `).join('');

  // Liste des catégories
  document.getElementById('categoriesManageList').innerHTML = categories.map(cat => `
    <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg text-xs">
      ${cat}
      <button onclick="deleteCategory('${cat.replace(/'/g, "\\'")}')" class="text-slate-400 hover:text-rose-600 font-bold">×</button>
    </span>
  `).join('');
}

// ============================================================================
// 8. NAVIGATION & UTILITAIRES
// ============================================================================
function formatEuro(num) {
  return num.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

window.changeSelectedAccount = function(accId) {
  selectedAccountId = accId;
  renderAll();
};

window.changeMonth = function(delta) {
  currentDate.setMonth(currentDate.getMonth() + delta);
  renderAll();
};

window.switchTab = function(tabName) {
  document.querySelectorAll('.tab-view').forEach(el => el.classList.add('hidden'));
  document.getElementById(`view-${tabName}`).classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.remove('text-slate-900', 'font-bold');
    btn.classList.add('text-slate-400');
  });
  const activeBtn = document.getElementById(`nav-${tabName}`);
  activeBtn.classList.remove('text-slate-400');
  activeBtn.classList.add('text-slate-900', 'font-bold');

  if (tabName === 'charts') renderTransactionsAndCharts();
};

window.openModal = () => document.getElementById('addModal').classList.remove('hidden');
window.closeModal = () => document.getElementById('addModal').classList.add('hidden');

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
