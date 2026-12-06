import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { 
  getFirestore, collection, addDoc, onSnapshot, 
  doc, updateDoc, deleteDoc, query, orderBy 
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================================
// 1. CONFIGURATION FIREBASE (À REMPLIR POUR LA SYNCHRONISATION À DEUX)
// Créez un projet gratuit sur console.firebase.google.com -> Firestore Database
// ============================================================================
const firebaseConfig = {
  apiKey: "", // Collez votre apiKey ici
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

// État global de l'application
let transactions = [];
let currentDate = new Date();
let chartInstance = null;
let db = null;
let useCloud = false;

// Profil utilisateur local (stocké sur chaque iPhone)
let userProfile = JSON.parse(localStorage.getItem('budget_profile')) || {
  userName: 'Moi',
  familyId: 'foyer-commun'
};

// Initialisation
window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('userNameInput').value = userProfile.userName;
  document.getElementById('familyIdInput').value = userProfile.familyId;
  document.getElementById('date').valueAsDate = new Date();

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
      listenToCloudTransactions();
    } catch (e) {
      console.error("Erreur Firebase:", e);
      loadLocalTransactions();
    }
  } else {
    loadLocalTransactions();
  }
}

// ============================================================================
// 2. GESTION DES DONNÉES (CLOUD FIREBASE OU LOCALSTORAGE)
// ============================================================================
function listenToCloudTransactions() {
  const colRef = collection(db, "families", userProfile.familyId, "transactions");
  const q = query(colRef, orderBy("date", "desc"));

  onSnapshot(q, (snapshot) => {
    transactions = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    renderApp();
  });
}

function loadLocalTransactions() {
  transactions = JSON.parse(localStorage.getItem('budget_transactions')) || [];
  renderApp();
}

function saveLocalTransactions() {
  localStorage.setItem('budget_transactions', JSON.stringify(transactions));
  renderApp();
}

window.handleFormSubmit = async function(e) {
  e.preventDefault();
  const type = document.querySelector('input[name="type"]:checked').value;
  const amount = parseFloat(document.getElementById('amount').value);
  const date = document.getElementById('date').value;
  const title = document.getElementById('title').value.trim();
  const category = document.getElementById('category').value;
  const cleared = document.getElementById('cleared').value === 'true';

  const newTx = {
    type,
    amount,
    date,
    title,
    category,
    cleared,
    author: userProfile.userName,
    createdAt: new Date().toISOString()
  };

  if (useCloud) {
    const colRef = collection(db, "families", userProfile.familyId, "transactions");
    await addDoc(colRef, newTx);
  } else {
    newTx.id = Date.now().toString();
    transactions.unshift(newTx);
    saveLocalTransactions();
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
    saveLocalTransactions();
  }
};

window.deleteTransaction = async function(id) {
  if (!confirm("Supprimer cette opération ?")) return;
  if (useCloud) {
    const docRef = doc(db, "families", userProfile.familyId, "transactions", id);
    await deleteDoc(docRef);
  } else {
    transactions = transactions.filter(t => t.id !== id);
    saveLocalTransactions();
  }
};

// ============================================================================
// 3. CALCULS, AFFICHAGE & GRAPHIQUES
// ============================================================================
function renderApp() {
  updateBalances();
  renderMonthLabel();
  renderListAndChart();
}

function updateBalances() {
  let real = 0;
  let forecast = 0;

  transactions.forEach(tx => {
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
}

function renderListAndChart() {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  // Filtrer sur le mois sélectionné
  const monthlyTx = transactions
    .filter(tx => {
      const d = new Date(tx.date);
      return d.getFullYear() === year && d.getMonth() === month;
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  const listEl = document.getElementById('transactionsList');
  listEl.innerHTML = '';

  const categoryTotals = {};
  let totalExpenses = 0;

  if (monthlyTx.length === 0) {
    listEl.innerHTML = `<p class="text-center text-slate-400 text-sm py-8">Aucune opération sur ce mois.</p>`;
  }

  monthlyTx.forEach(tx => {
    if (tx.type === 'expense') {
      totalExpenses += tx.amount;
      categoryTotals[tx.category] = (categoryTotals[tx.category] || 0) + tx.amount;
    }

    const isIncome = tx.type === 'income';
    const dateFormatted = new Date(tx.date).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });

    const item = document.createElement('div');
    item.className = `bg-white p-3.5 rounded-2xl shadow-xs flex items-center justify-between border-l-4 ${tx.cleared ? 'border-emerald-500' : 'border-amber-400 opacity-85'}`;
    
    item.innerHTML = `
      <div class="flex items-center gap-3">
        <button onclick="toggleCleared('${tx.id}', ${tx.cleared})" class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border ${tx.cleared ? 'bg-emerald-100 text-emerald-700 border-emerald-300' : 'bg-slate-100 text-slate-400 border-slate-300'}">
          ${tx.cleared ? '✓' : '⏳'}
        </button>
        <div>
          <p class="font-semibold text-sm text-slate-800">${tx.title}</p>
          <p class="text-[11px] text-slate-400">${dateFormatted} • ${tx.category} • <span class="text-slate-500 font-medium">${tx.author || ''}</span></p>
        </div>
      </div>
      <div class="flex items-center gap-3">
        <span class="font-bold text-sm ${isIncome ? 'text-emerald-600' : 'text-slate-800'}">
          ${isIncome ? '+' : '-'}${formatEuro(tx.amount)}
        </span>
        <button onclick="deleteTransaction('${tx.id}')" class="text-slate-300 hover:text-rose-500 text-xs">🗑️</button>
      </div>
    `;
    listEl.appendChild(item);
  });

  document.getElementById('monthlyExpensesTotal').textContent = formatEuro(totalExpenses);
  updateChart(categoryTotals);
}

function updateChart(categoryTotals) {
  const ctx = document.getElementById('expenseChart').getContext('2d');
  const labels = Object.keys(categoryTotals);
  const data = Object.values(categoryTotals);

  if (chartInstance) chartInstance.destroy();

  chartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['Aucune dépense'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: data.length 
          ? ['#0f172a', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#64748b']
          : ['#e2e8f0'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      plugins: {
        legend: {
          position: 'right',
          labels: { boxWidth: 12, font: { size: 11 } }
        }
      }
    }
  });
}

// ============================================================================
// 4. UTILITAIRES & NAVIGATION UI
// ============================================================================
function formatEuro(num) {
  return num.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

window.changeMonth = function(delta) {
  currentDate.setMonth(currentDate.getMonth() + delta);
  renderApp();
};

window.openModal = () => document.getElementById('addModal').classList.remove('hidden');
window.closeModal = () => document.getElementById('addModal').classList.add('hidden');
window.toggleSettings = () => document.getElementById('settingsPanel').classList.toggle('hidden');

window.saveProfile = function() {
  userProfile.userName = document.getElementById('userNameInput').value.trim() || 'Moi';
  userProfile.familyId = document.getElementById('familyIdInput').value.trim() || 'foyer-commun';
  localStorage.setItem('budget_profile', JSON.stringify(userProfile));
  if (useCloud) listenToCloudTransactions();
};

window.exportData = function() {
  const blob = new Blob([JSON.stringify(transactions, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sauvegarde-budget-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
