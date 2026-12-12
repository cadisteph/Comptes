(function () {
  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyCQyletjRtXqyQUrKkJ9QApQNpLhVHrsZc",
    authDomain: "foyer-c1ef4.firebaseapp.com",
    projectId: "foyer-c1ef4",
    storageBucket: "foyer-c1ef4.firebasestorage.app",
    messagingSenderId: "743090867115",
    appId: "1:743090867115:web:8e7f3434a86df9fa7760ee",
    measurementId: "G-1KRN1XXZ8L"
  };

  const DEFAULT_ACCOUNTS = [
    { id: "acc_courant", name: "💳 Compte Courant", initialBalance: 0 }
  ];

  const DEFAULT_CATEGORIES = [
    "💰 Salaire / Revenus",
    "🛒 Alimentation",
    "🏠 Logement & Factures",
    "📱 Abonnement",
    "🏦 Banque",
    "🚗 Transport & Auto",
    "🍽️ Loisirs & Sorties",
    "🛡️ Assurance",
    "💊 Santé",
    "🚬 Tabac",
    "👶 Enfants",
    "📦 Autre"
  ];

  let transactions = [];
  let accounts = DEFAULT_ACCOUNTS.slice();
  let categories = DEFAULT_CATEGORIES.slice();
  let selectedAccountId = "acc_courant";
  let recurringAccountFilterId = "ALL";
  let currentDate = new Date();
  let chartInstance = null;
  let readOnly = false;
  let userProfile = {
    userName: "Steph",
    familyId: "foyer-c1ef4-prive",
    defaultAccountId: "acc_courant"
  };
  let lastActivity = {
    at: null,
    author: ""
  };
  let initialAccountApplied = false;

  let searchQuery = "";
  let searchAllMonths = true;

  let editingTxId = null;
  let editingRecId = null;
  let editingAccId = null;
  let editingCatIndex = null;

  let auth = null;
  let authModule = null;
  let currentUser = null;
  let db = null;
  let fsModule = null;
  let useCloud = false;
  let unsubscribeTx = null;
  let unsubscribeMeta = null;
  let recurringTemplates = [];
  let knownTitleSuggestions = [];

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatEuro(num) {
    const n = parseFloat(num);
    return (isNaN(n) ? 0 : n).toLocaleString("fr-FR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }) + " €";
  }

  function formatActivityDate(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString("fr-FR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric"
    }) + " à " + d.toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function findCompteCourantId() {
    const byId = accounts.find(function (a) { return a.id === "acc_courant"; });
    if (byId) return byId.id;
    const byName = accounts.find(function (a) {
      return String(a.name || "").toLowerCase().indexOf("courant") !== -1;
    });
    return byName ? byName.id : "ALL";
  }

  function resolvePreferredAccountId() {
    const courantId = findCompteCourantId();
    const pref = userProfile.defaultAccountId;
    if (!pref) return courantId;
    if (pref === "ALL") return "ALL";
    const found = accounts.find(function (a) { return a.id === pref; });
    return found ? found.id : courantId;
  }

  function applyDefaultAccountSelection(force) {
    if (!force && initialAccountApplied) return;
    selectedAccountId = resolvePreferredAccountId();
    const filterEl = document.getElementById("accountFilter");
    if (filterEl) {
      filterEl.value = selectedAccountId;
    }
    initialAccountApplied = true;
  }

  function loadLocalData() {
    try {
      const p = JSON.parse(localStorage.getItem("budget_profile"));
      if (p) userProfile = Object.assign({}, userProfile, p);

      const la = JSON.parse(localStorage.getItem("budget_last_activity"));
      if (la && typeof la === "object") {
        lastActivity = Object.assign({ at: null, author: "" }, la);
      }

      const ro = localStorage.getItem("budget_readonly");
      if (ro !== null) readOnly = ro === "true";

      const tx = JSON.parse(localStorage.getItem("budget_transactions"));
      if (Array.isArray(tx)) transactions = tx;

      const acc = JSON.parse(localStorage.getItem("budget_accounts"));
      if (Array.isArray(acc) && acc.length) accounts = acc;

      const cat = JSON.parse(localStorage.getItem("budget_categories"));
      if (Array.isArray(cat) && cat.length) categories = cat;

      const rec = JSON.parse(localStorage.getItem("budget_recurring"));
      if (Array.isArray(rec)) recurringTemplates = rec;
    } catch (e) {
      console.error(e);
    }
  }

  function saveLocalData() {
    localStorage.setItem("budget_profile", JSON.stringify(userProfile));
    localStorage.setItem("budget_last_activity", JSON.stringify(lastActivity));
    localStorage.setItem("budget_readonly", String(readOnly));
    localStorage.setItem("budget_transactions", JSON.stringify(transactions));
    localStorage.setItem("budget_accounts", JSON.stringify(accounts));
    localStorage.setItem("budget_categories", JSON.stringify(categories));
    localStorage.setItem("budget_recurring", JSON.stringify(recurringTemplates));
  }

  function setAuthError(msg) {
    const errEl = document.getElementById("authError");
    if (!errEl) return;
    if (msg) {
      errEl.textContent = msg;
      errEl.classList.remove("hidden");
    } else {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
  }

  function toggleAuthenticatedUI(isAuthenticated) {
    const gate = document.getElementById("authGate");
    const shell = document.getElementById("appShell");
    const emailLabel = document.getElementById("connectedEmailLabel");

    if (isAuthenticated && currentUser) {
      if (gate) gate.classList.add("hidden");
      if (shell) shell.classList.remove("hidden");
      if (emailLabel) emailLabel.textContent = currentUser.email || "Connecté";
    } else {
      if (gate) gate.classList.remove("hidden");
      if (shell) shell.classList.add("hidden");
      if (emailLabel) emailLabel.textContent = "-";
    }
  }

  function stopCloudListeners() {
    if (unsubscribeTx) {
      unsubscribeTx();
      unsubscribeTx = null;
    }
    if (unsubscribeMeta) {
      unsubscribeMeta();
      unsubscribeMeta = null;
    }
    useCloud = false;
  }

  function initFirebaseAndAuth() {
    const statusEl = document.getElementById("syncStatus");
    import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js")
      .then(function (appMod) {
        const app = appMod.initializeApp(FIREBASE_CONFIG);
        return Promise.all([
          import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"),
          import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js")
        ]).then(function (mods) {
          authModule = mods[0];
          fsModule = mods[1];
          auth = authModule.getAuth(app);
          db = fsModule.getFirestore(app);

          authModule.getRedirectResult(auth).catch(function (err) {
            if (err && err.message) {
              setAuthError("Erreur de connexion : " + err.message);
            }
          });

          authModule.onAuthStateChanged(auth, function (user) {
            currentUser = user;
            if (user) {
              setAuthError("");
              toggleAuthenticatedUI(true);
              useCloud = true;
              if (statusEl) {
                statusEl.textContent = "☁️ Synchro active (" + userProfile.familyId + ")";
                statusEl.className = "text-xs text-emerald-400";
              }
              listenCloud();
            } else {
              stopCloudListeners();
              toggleAuthenticatedUI(false);
            }
          });
        });
      })
      .catch(function (err) {
        console.error("Erreur Firebase:", err);
        setAuthError("Impossible de charger Firebase Auth.");
      });
  }

  function signInWithGoogle() {
    if (!auth || !authModule) return;
    setAuthError("");
    const provider = new authModule.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    authModule.signInWithPopup(auth, provider).catch(function (err) {
      if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
        authModule.signInWithRedirect(auth, provider).catch(function (redErr) {
          setAuthError("Connexion impossible : " + (redErr.message || redErr.code));
        });
      } else if (err && err.code !== "auth/popup-closed-by-user") {
        setAuthError("Connexion refusée : " + (err.message || err.code));
      }
    });
  }

  function signOutGoogle() {
    if (!auth || !authModule) return;
    stopCloudListeners();
    authModule.signOut(auth).catch(function (err) {
      console.error("Erreur déconnexion:", err);
    });
  }

  function handleFirestoreError(err) {
    console.error("Erreur Firestore:", err);
    const statusEl = document.getElementById("syncStatus");
    if (err && err.code === "permission-denied") {
      if (statusEl) {
        statusEl.textContent = "⛔ Accès refusé (e-mail non autorisé)";
        statusEl.className = "text-xs text-rose-400";
      }
      setAuthError("Votre compte Google (" + (currentUser ? currentUser.email : "") + ") n'est pas autorisé dans les règles Firestore.");
      stopCloudListeners();
      toggleAuthenticatedUI(false);
    }
  }

  function listenCloud() {
    if (!useCloud || !db || !fsModule || !currentUser) return;
    if (unsubscribeTx) unsubscribeTx();
    if (unsubscribeMeta) unsubscribeMeta();

    const famId = userProfile.familyId || "foyer-c1ef4-prive";
    const statusEl = document.getElementById("syncStatus");
    if (statusEl) {
      statusEl.textContent = "☁️ Synchro active (" + famId + ")";
      statusEl.className = "text-xs text-emerald-400";
    }

    const txCol = fsModule.collection(db, "families", famId, "transactions");
    unsubscribeTx = fsModule.onSnapshot(
      txCol,
      function (snap) {
        transactions = snap.docs.map(function (d) {
          return Object.assign({ id: d.id }, d.data());
        });
        saveLocalData();
        renderAll();
      },
      handleFirestoreError
    );

    const metaDoc = fsModule.doc(db, "families", famId, "settings", "metadata");
    unsubscribeMeta = fsModule.onSnapshot(
      metaDoc,
      function (docSnap) {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (Array.isArray(data.accounts) && data.accounts.length) accounts = data.accounts;
          if (Array.isArray(data.categories) && data.categories.length) categories = data.categories;
          if (Array.isArray(data.recurringTemplates)) recurringTemplates = data.recurringTemplates;
          if (data.lastActivity && typeof data.lastActivity === "object") {
            const cloudAt = data.lastActivity.at || null;
            const localAt = lastActivity && lastActivity.at ? lastActivity.at : null;
            if (cloudAt && (!localAt || new Date(cloudAt) >= new Date(localAt))) {
              lastActivity = Object.assign({ at: null, author: "" }, data.lastActivity);
            }
          }
          applyDefaultAccountSelection(false);
          saveLocalData();
          renderAll();
        } else if (!readOnly) {
          syncMetadataToCloud();
        }
      },
      handleFirestoreError
    );
  }

  function syncMetadataToCloud() {
    if (!useCloud || !db || !fsModule || !currentUser || readOnly) return;
    const famId = userProfile.familyId || "foyer-c1ef4-prive";
    const metaDoc = fsModule.doc(db, "families", famId, "settings", "metadata");
    fsModule.setDoc(metaDoc, {
      accounts: accounts,
      categories: categories,
      recurringTemplates: recurringTemplates,
      lastActivity: lastActivity
    }, { merge: true }).catch(handleFirestoreError);
  }

  function syncTxToCloud(tx) {
    if (!useCloud || !db || !fsModule || !currentUser || readOnly) return;
    const famId = userProfile.familyId || "foyer-c1ef4-prive";
    const txDoc = fsModule.doc(db, "families", famId, "transactions", String(tx.id));
    fsModule.setDoc(txDoc, tx).catch(handleFirestoreError);
  }

  function removeTxFromCloud(id) {
    if (!useCloud || !db || !fsModule || !currentUser || readOnly) return;
    const famId = userProfile.familyId || "foyer-c1ef4-prive";
    const txDoc = fsModule.doc(db, "families", famId, "transactions", String(id));
    fsModule.deleteDoc(txDoc).catch(handleFirestoreError);
  }

  function matchesSearchQuery(tx, rawQuery) {
    const q = String(rawQuery || "").trim().toLowerCase();
    if (!q) return true;

    const amt = Math.abs(parseFloat(tx.amount) || 0);
    const signedAmt = (tx.type === "income" ? amt : -amt);

    const dObj = new Date((tx.date || "") + "T00:00:00");
    const dateFrFull = !isNaN(dObj.getTime())
      ? dObj.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" })
      : "";
    const dateFrShort = !isNaN(dObj.getTime())
      ? dObj.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })
      : "";

    const rawMethod = String(tx.paymentMethod || "");
    const badgeMethod = getPaymentBadge(rawMethod);

    const haystacks = [
      String(tx.title || ""),
      String(tx.category || ""),
      String(tx.author || ""),
      String(tx.date || ""),
      dateFrFull,
      dateFrShort,
      rawMethod,
      badgeMethod,
      amt.toFixed(2),
      amt.toFixed(2).replace(".", ","),
      String(amt),
      signedAmt.toFixed(2),
      signedAmt.toFixed(2).replace(".", ","),
      formatEuro(amt)
    ].map(function (s) { return s.toLowerCase(); });

    const terms = q.split(/\s+/).filter(Boolean);
    return terms.every(function (term) {
      const normalizedTerm = term.replace(",", ".");
      return haystacks.some(function (h) {
        return h.indexOf(term) !== -1 || h.indexOf(normalizedTerm) !== -1;
      });
    });
  }

  function findKnownLabelMatch(rawLabel) {
    const target = String(rawLabel || "").trim().toLowerCase();
    if (!target) return null;

    const txMatch = transactions.find(function (tx) {
      return String(tx && tx.title ? tx.title : "").trim().toLowerCase() === target;
    });
    if (txMatch) {
      return {
        type: txMatch.type || "expense",
        category: txMatch.category || "",
        paymentMethod: txMatch.paymentMethod || ""
      };
    }

    const recMatch = recurringTemplates.find(function (tpl) {
      return String(tpl && tpl.title ? tpl.title : "").trim().toLowerCase() === target;
    });
    if (recMatch) {
      return {
        type: recMatch.type || "expense",
        category: recMatch.category || "",
        paymentMethod: recMatch.paymentMethod || ""
      };
    }

    return null;
  }

  function applyKnownLabelDefaults(rawLabel) {
    if (editingTxId) return;
    const match = findKnownLabelMatch(rawLabel);
    if (!match) return;

    if (match.type === "income" || match.type === "expense") {
      const radio = document.querySelector('input[name="type"][value="' + match.type + '"]');
      if (radio) radio.checked = true;
    }

    const catEl = document.getElementById("category");
    if (catEl && match.category && categories.indexOf(match.category) !== -1) {
      catEl.value = match.category;
    }

    const methodEl = document.getElementById("paymentMethod");
    if (methodEl && match.paymentMethod) {
      const hasOpt = Array.prototype.some.call(methodEl.options, function (o) {
        return o.value === match.paymentMethod;
      });
      if (hasOpt) methodEl.value = match.paymentMethod;
    }
  }

  function getKnownTitleSuggestions() {
    const seen = new Set();
    const suggestions = [];

    transactions.forEach(function (tx) {
      const label = String(tx && tx.title ? tx.title : "").trim();
      const key = label.toLowerCase();
      if (label && !seen.has(key)) {
        seen.add(key);
        suggestions.push(label);
      }
    });

    recurringTemplates.forEach(function (tpl) {
      const label = String(tpl && tpl.title ? tpl.title : "").trim();
      const key = label.toLowerCase();
      if (label && !seen.has(key)) {
        seen.add(key);
        suggestions.push(label);
      }
    });

    suggestions.sort(function (a, b) {
      return a.localeCompare(b, "fr", { sensitivity: "base" });
    });

    return suggestions;
  }

  function hideTitleDropdown() {
    const dd = document.getElementById("titleDropdown");
    if (dd) dd.classList.add("hidden");
  }

  function renderTitleDropdown(filterText) {
    const dd = document.getElementById("titleDropdown");
    if (!dd) return;

    const query = String(filterText || "").trim().toLowerCase();
    const matches = knownTitleSuggestions.filter(function (item) {
      return !query || item.toLowerCase().indexOf(query) !== -1;
    });

    if (!matches.length) {
      dd.innerHTML = "";
      dd.classList.add("hidden");
      return;
    }

    dd.innerHTML = matches.slice(0, 12).map(function (label) {
      return (
        '<button type="button" data-title-choice="' + escapeHtml(label) + '" ' +
        'class="title-choice-btn w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100">' +
          escapeHtml(label) +
        "</button>"
      );
    }).join("");

    dd.classList.remove("hidden");
  }

  function updateTitleSuggestions() {
    knownTitleSuggestions = getKnownTitleSuggestions();
  }

  function hideTxFeedback() {
    const feedbackEl = document.getElementById("txFeedback");
    if (feedbackEl) {
      feedbackEl.textContent = "";
      feedbackEl.classList.add("hidden");
    }
  }

  function resetTxModalState() {
    editingTxId = null;
    const titleEl = document.getElementById("txModalTitle");
    const submitEl = document.getElementById("txSubmitBtn");
    if (titleEl) titleEl.textContent = "Nouvelle opération";
    if (submitEl) submitEl.textContent = "Enregistrer";
  }

  function resetRecFormState() {
    editingRecId = null;
    const titleEl = document.getElementById("recurringFormTitle");
    const submitEl = document.getElementById("recurringSubmitBtn");
    const cancelEl = document.getElementById("cancelRecEditBtn");
    if (titleEl) titleEl.textContent = "Nouveau modèle mensuel";
    if (submitEl) submitEl.textContent = "+ Enregistrer ce modèle récurrent";
    if (cancelEl) cancelEl.classList.add("hidden");
  }

  function resetAccFormState() {
    editingAccId = null;
    const titleEl = document.getElementById("accountFormTitle");
    const submitEl = document.getElementById("accountSubmitBtn");
    const cancelEl = document.getElementById("cancelAccEditBtn");
    if (titleEl) titleEl.textContent = "🏦 Mes Comptes Bancaires";
    if (submitEl) submitEl.textContent = "+";
    if (cancelEl) cancelEl.classList.add("hidden");
  }

  function resetCatFormState() {
    editingCatIndex = null;
    const titleEl = document.getElementById("categoryFormTitle");
    const submitEl = document.getElementById("categorySubmitBtn");
    const cancelEl = document.getElementById("cancelCatEditBtn");
    if (titleEl) titleEl.textContent = "🏷️ Mes Catégories";
    if (submitEl) submitEl.textContent = "+";
    if (cancelEl) cancelEl.classList.add("hidden");
  }

  function startEditTransaction(id) {
    const tx = transactions.find(function (t) { return String(t.id) === String(id); });
    if (!tx) return;
    editingTxId = String(tx.id);
    hideTxFeedback();
    hideTitleDropdown();

    const radio = document.querySelector('input[name="type"][value="' + (tx.type === "income" ? "income" : "expense") + '"]');
    if (radio) radio.checked = true;

    document.getElementById("amount").value = parseFloat(tx.amount) || 0;
    document.getElementById("date").value = tx.date || "";
    document.getElementById("title").value = tx.title || "";
    document.getElementById("txAccount").value = tx.accountId || accounts[0].id;
    document.getElementById("paymentMethod").value = tx.paymentMethod || "CB";
    document.getElementById("category").value = tx.category || categories[0];
    document.getElementById("cleared").value = String(Boolean(tx.cleared));

    document.getElementById("txModalTitle").textContent = "Modifier l'opération";
    document.getElementById("txSubmitBtn").textContent = "Mettre à jour";
    document.getElementById("addModal").classList.remove("hidden");
  }

  function startEditRecurring(id) {
    const tpl = recurringTemplates.find(function (r) { return String(r.id) === String(id); });
    if (!tpl) return;
    editingRecId = String(tpl.id);

    document.getElementById("recType").value = tpl.type || "expense";
    document.getElementById("recAmount").value = parseFloat(tpl.amount) || 0;
    document.getElementById("recTitle").value = tpl.title || "";
    document.getElementById("recDay").value = parseInt(tpl.day, 10) || 1;
    document.getElementById("recAccount").value = tpl.accountId || accounts[0].id;
    document.getElementById("recCategory").value = tpl.category || categories[0];
    document.getElementById("recMethod").value = tpl.paymentMethod || "Prélèvement";

    document.getElementById("recurringFormTitle").textContent = "Modifier le modèle récurrent";
    document.getElementById("recurringSubmitBtn").textContent = "✓ Enregistrer les modifications";
    document.getElementById("cancelRecEditBtn").classList.remove("hidden");
    document.getElementById("recurringFormBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function startEditAccount(id) {
    const acc = accounts.find(function (a) { return String(a.id) === String(id); });
    if (!acc) return;
    editingAccId = String(acc.id);

    document.getElementById("newAccountName").value = acc.name || "";
    document.getElementById("newAccountInitial").value = parseFloat(acc.initialBalance) || 0;

    document.getElementById("accountFormTitle").textContent = "🏦 Modifier le compte";
    document.getElementById("accountSubmitBtn").textContent = "OK";
    document.getElementById("cancelAccEditBtn").classList.remove("hidden");
    document.getElementById("newAccountName").focus();
  }

  function startEditCategory(idx) {
    if (isNaN(idx) || idx < 0 || idx >= categories.length) return;
    editingCatIndex = idx;

    document.getElementById("newCategoryName").value = categories[idx] || "";
    document.getElementById("categoryFormTitle").textContent = "🏷️ Modifier la catégorie";
    document.getElementById("categorySubmitBtn").textContent = "OK";
    document.getElementById("cancelCatEditBtn").classList.remove("hidden");
    document.getElementById("newCategoryName").focus();
  }

  function switchTab(tabName) {
    document.querySelectorAll(".tab-view").forEach(function (el) {
      el.classList.add("hidden");
    });
    const target = document.getElementById("view-" + tabName);
    if (target) target.classList.remove("hidden");

    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.classList.remove("text-slate-900", "font-bold");
      btn.classList.add("text-slate-400");
      if (btn.getAttribute("data-tab") === tabName) {
        btn.classList.remove("text-slate-400");
        btn.classList.add("text-slate-900", "font-bold");
      }
    });

    if (tabName === "charts") {
      renderTransactionsAndCharts();
    }
  }

  function applyReadOnlyMode() {
    const roCheckbox = document.getElementById("readOnlyToggle");
    if (roCheckbox) roCheckbox.checked = readOnly;

    const openBtn = document.getElementById("openModalBtn");
    if (openBtn) openBtn.classList.toggle("hidden", readOnly);

    const projBox = document.getElementById("projectionBox");
    if (projBox) projBox.classList.toggle("hidden", readOnly);

    const recFormBox = document.getElementById("recurringFormBox");
    if (recFormBox) recFormBox.classList.toggle("hidden", readOnly);

    const forcePushBtn = document.getElementById("forcePushBtn");
    if (forcePushBtn) forcePushBtn.classList.toggle("hidden", readOnly);

    ["accountForm", "categoryForm"].forEach(function (id) {
      const f = document.getElementById(id);
      if (f) f.classList.toggle("hidden", readOnly);
    });

    document.querySelectorAll(".toggle-clear-btn, .edit-tx-btn, .del-tx-btn, .edit-rec-btn, .del-rec-btn, .edit-acc-btn, .del-acc-btn, .edit-cat-btn, .del-cat-btn").forEach(function (el) {
      el.classList.toggle("hidden", readOnly);
    });
  }

  function populateSelects() {
    const courantId = findCompteCourantId();

    const filterEl = document.getElementById("accountFilter");
    if (filterEl) {
      filterEl.innerHTML =
        '<option value="ALL">🏦 Tous les comptes</option>' +
        accounts.map(function (a) {
          return '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>";
        }).join("");
      const exists = selectedAccountId === "ALL" || accounts.some(function (a) { return a.id === selectedAccountId; });
      if (!exists) {
        selectedAccountId = courantId;
      }
      filterEl.value = selectedAccountId;
    }

    const recFilterEl = document.getElementById("recurringAccountFilter");
    if (recFilterEl) {
      recFilterEl.innerHTML =
        '<option value="ALL">🏦 Tous les comptes</option>' +
        accounts.map(function (a) {
          return '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>";
        }).join("");
      const recFilterExists = recurringAccountFilterId === "ALL" || accounts.some(function (a) { return a.id === recurringAccountFilterId; });
      if (!recFilterExists) {
        recurringAccountFilterId = "ALL";
      }
      recFilterEl.value = recurringAccountFilterId;
    }

    const defAccEl = document.getElementById("defaultAccountSelect");
    if (defAccEl) {
      defAccEl.innerHTML =
        '<option value="ALL">🏦 Tous les comptes</option>' +
        accounts.map(function (a) {
          return '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>";
        }).join("");
      const currentPref = userProfile.defaultAccountId || courantId;
      const prefExists = currentPref === "ALL" || accounts.some(function (a) { return a.id === currentPref; });
      userProfile.defaultAccountId = prefExists ? currentPref : courantId;
      defAccEl.value = userProfile.defaultAccountId;
    }

    const accOpts = accounts.map(function (a) {
      return '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>";
    }).join("");

    const txAcc = document.getElementById("txAccount");
    const recAcc = document.getElementById("recAccount");
    if (txAcc) txAcc.innerHTML = accOpts;
    if (recAcc) recAcc.innerHTML = accOpts;

    if (selectedAccountId !== "ALL") {
      if (txAcc) txAcc.value = selectedAccountId;
      if (recAcc) recAcc.value = selectedAccountId;
    } else if (courantId !== "ALL") {
      if (txAcc) txAcc.value = courantId;
      if (recAcc) recAcc.value = courantId;
    }

    const catOpts = categories.map(function (c) {
      return '<option value="' + escapeHtml(c) + '">' + escapeHtml(c) + "</option>";
    }).join("");

    const txCat = document.getElementById("category");
    const recCat = document.getElementById("recCategory");
    if (txCat) txCat.innerHTML = catOpts;
    if (recCat) recCat.innerHTML = catOpts;
  }

  function updateBalances() {
    let real = accounts
      .filter(function (a) { return selectedAccountId === "ALL" || a.id === selectedAccountId; })
      .reduce(function (sum, a) { return sum + (parseFloat(a.initialBalance) || 0); }, 0);
    let forecast = real;

    transactions.forEach(function (tx) {
      if (selectedAccountId !== "ALL" && tx.accountId !== selectedAccountId) return;
      const amt = parseFloat(tx.amount) || 0;
      const delta = tx.type === "income" ? amt : -amt;
      forecast += delta;
      if (tx.cleared) real += delta;
    });

    const realEl = document.getElementById("realBalance");
    const forecastEl = document.getElementById("forecastBalance");

    realEl.textContent = formatEuro(real);
    forecastEl.textContent = formatEuro(forecast);

    // Solde Banque : Jaune LCL (#FFD100) si >= 0, Rouge clair si < 0
    if (real < 0) {
      realEl.classList.remove("text-[#FFD100]");
      realEl.classList.add("text-red-400");
    } else {
      realEl.classList.remove("text-red-400");
      realEl.classList.add("text-[#FFD100]");
    }

    // Solde Prévisionnel : Bleu rgba(10,0,242,1) si >= 0, Rouge foncé si < 0
    if (forecast < 0) {
      forecastEl.classList.remove("text-[rgba(10,0,242,1)]");
      forecastEl.classList.add("text-red-700");
    } else {
      forecastEl.classList.remove("text-red-700");
      forecastEl.classList.add("text-[rgba(10,0,242,1)]");
    }

    updateLastTxInfo();
  }

  function updateLastTxInfo() {
    const infoEl = document.getElementById("lastTxInfo");
    if (!infoEl) return;

    if (!lastActivity || !lastActivity.at) {
      infoEl.textContent = "Dernière validation : aucune";
      return;
    }

    const formatted = formatActivityDate(lastActivity.at);
    const byPart = lastActivity.author ? " (" + lastActivity.author + ")" : "";
    infoEl.textContent = formatted
      ? "Dernière validation : " + formatted + byPart
      : "Dernière validation : aucune";
  }

  function renderMonthLabel() {
    const label = currentDate.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    document.getElementById("currentMonthLabel").textContent = label;
    document.getElementById("chartMonthLabel").textContent = label;
  }

  function getPaymentBadge(method) {
    const map = {
      "CB": "💳 CB",
      "Virement": "🏦 Virement",
      "Prélèvement": "🔁 Prélèv.",
      "Espèces": "💵 Retrait",
      "Retrait Espèces": "💵 Retrait",
      "Chèque": "📝 Chèque",
      "Dépôt espèces": "📥 Dépôt espèces",
      "Dépôt chèque": "🧾 Dépôt chèque"
    };
    return map[method] || escapeHtml(method || "💳 CB");
  }

  function renderTransactionsAndCharts() {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const monthTransactions = transactions.filter(function (tx) {
      const d = new Date((tx.date || "") + "T00:00:00");
      const okDate = !isNaN(d.getTime()) && d.getFullYear() === year && d.getMonth() === month;
      const okAcc = selectedAccountId === "ALL" || tx.accountId === selectedAccountId;
      return okDate && okAcc;
    });

    let inc = 0;
    let exp = 0;
    const catTotals = {};

    monthTransactions.forEach(function (tx) {
      const amt = parseFloat(tx.amount) || 0;
      if (tx.type === "income") {
        inc += amt;
      } else {
        exp += amt;
        const k = tx.category || "📦 Autre";
        catTotals[k] = (catTotals[k] || 0) + amt;
      }
    });

    const trimmedQuery = String(searchQuery || "").trim();
    const hasSearch = trimmedQuery.length > 0;
    const pool = (hasSearch && searchAllMonths)
      ? transactions.filter(function (tx) {
          return selectedAccountId === "ALL" || tx.accountId === selectedAccountId;
        })
      : monthTransactions;

    const filtered = pool
      .filter(function (tx) {
        return matchesSearchQuery(tx, trimmedQuery);
      })
      .sort(function (a, b) {
        return new Date(b.date) - new Date(a.date);
      });

    const clearBtn = document.getElementById("clearSearchBtn");
    const countEl = document.getElementById("searchResultCount");
    if (clearBtn) clearBtn.classList.toggle("hidden", !hasSearch);
    if (countEl) {
      if (hasSearch) {
        countEl.textContent = filtered.length + " résultat" + (filtered.length > 1 ? "s" : "") +
          (searchAllMonths ? " (tout l'historique)" : " (mois en cours)");
      } else {
        countEl.textContent = "";
      }
    }

    const listEl = document.getElementById("transactionsList");
    listEl.innerHTML = "";

    if (filtered.length === 0) {
      listEl.innerHTML = '<p class="text-center text-slate-400 text-xs py-8 bg-white rounded-2xl">' +
        (hasSearch ? "Aucune opération ne correspond à votre recherche." : "Aucune opération sur cette période.") +
        "</p>";
    }

    filtered.forEach(function (tx) {
      const amt = parseFloat(tx.amount) || 0;
      const isIncome = tx.type === "income";
      const dObj = new Date((tx.date || "") + "T00:00:00");
      const dateStr = !isNaN(dObj.getTime())
        ? dObj.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })
        : (tx.date || "");

      const accObj = accounts.find(function (a) { return a.id === tx.accountId; });
      const accBadge = (selectedAccountId === "ALL" && accObj)
        ? '<span class="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded text-[10px]">' + escapeHtml(accObj.name) + "</span>"
        : "";

      const row = document.createElement("div");
      row.className = "bg-white p-3 rounded-2xl shadow-2xs flex items-center justify-between border-l-4 " +
        (tx.cleared ? "border-emerald-500" : "border-amber-400 bg-amber-50/30");

      row.innerHTML =
        '<div class="flex items-center gap-2.5 overflow-hidden">' +
          '<button type="button" data-toggle-id="' + escapeHtml(tx.id) + '" class="toggle-clear-btn shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border ' +
            (tx.cleared ? "bg-emerald-100 text-emerald-700 border-emerald-300" : "bg-amber-100 text-amber-700 border-amber-300") + '">' +
            (tx.cleared ? "✓" : "⏳") +
          "</button>" +
          '<div class="truncate">' +
            '<div class="flex items-center gap-1.5">' +
              '<p class="font-semibold text-sm text-slate-800 truncate">' + escapeHtml(tx.title) + "</p>" +
              accBadge +
            "</div>" +
            '<p class="text-[11px] text-slate-400 truncate">' +
              dateStr + " • " + getPaymentBadge(tx.paymentMethod) + " • " + escapeHtml(tx.category || "") +
              ' • <span class="text-slate-500">' + escapeHtml(tx.author || "") + "</span>" +
            "</p>" +
          "</div>" +
        "</div>" +
        '<div class="flex items-center gap-1.5 shrink-0 ml-2">' +
          '<span class="font-bold text-sm ' + (isIncome ? "text-emerald-600" : "text-purple-600") + '">' +
            (isIncome ? "+" : "-") + formatEuro(amt) +
          "</span>" +
          '<button type="button" data-edit-tx="' + escapeHtml(tx.id) + '" title="Modifier" class="edit-tx-btn text-slate-400 hover:text-sky-600 text-xs p-1">✏️</button>' +
          '<button type="button" data-del-tx="' + escapeHtml(tx.id) + '" title="Supprimer" class="del-tx-btn text-slate-300 hover:text-rose-500 text-xs p-1">🗑️</button>' +
        "</div>";

      listEl.appendChild(row);
    });

    document.getElementById("monthIncome").textContent = "+" + formatEuro(inc);
    document.getElementById("monthExpense").textContent = "-" + formatEuro(exp);

    updateChartAndBreakdown(catTotals, exp);
  }

  function updateChartAndBreakdown(catTotals, totalExp) {
    const canvasEl = document.getElementById("expenseChart");
    const breakdownEl = document.getElementById("categoryBreakdown");
    if (!canvasEl || !breakdownEl || typeof Chart === "undefined") return;

    const labels = Object.keys(catTotals);
    const data = Object.values(catTotals);
    const colors = ["#0f172a", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#64748b"];

    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }

    chartInstance = new Chart(canvasEl.getContext("2d"), {
      type: "doughnut",
      data: {
        labels: labels.length ? labels : ["Aucune dépense"],
        datasets: [{
          data: data.length ? data : [1],
          backgroundColor: data.length ? colors : ["#e2e8f0"],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "65%",
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } }
        }
      }
    });

    if (!labels.length) {
      breakdownEl.innerHTML = '<p class="text-xs text-slate-400">Aucune dépense enregistrée ce mois-ci.</p>';
      return;
    }

    breakdownEl.innerHTML = labels
      .map(function (cat, i) { return { cat: cat, val: data[i] }; })
      .sort(function (a, b) { return b.val - a.val; })
      .map(function (item) {
        const pct = totalExp > 0 ? Math.round((item.val / totalExp) * 100) : 0;
        return (
          '<div class="flex justify-between items-center py-1 border-b border-slate-100 last:border-0">' +
            '<span class="text-xs font-medium text-slate-700">' + escapeHtml(item.cat) + "</span>" +
            '<div class="text-right">' +
              '<span class="text-xs font-bold text-slate-900">' + formatEuro(item.val) + "</span>" +
              '<span class="text-[10px] text-slate-400 ml-1">(' + pct + "%)</span>" +
            "</div>" +
          "</div>"
        );
      })
      .join("");
  }

  function renderRecurringList() {
    const listEl = document.getElementById("recurringList");
    if (!listEl) return;

    const filteredTemplates = recurringTemplates.filter(function (tpl) {
      return recurringAccountFilterId === "ALL" || String(tpl.accountId) === String(recurringAccountFilterId);
    });

    if (!filteredTemplates.length) {
      listEl.innerHTML = '<p class="text-xs text-slate-400 bg-white p-4 rounded-2xl text-center">Aucun modèle enregistré pour ce filtre.</p>';
      return;
    }

    const sortedTemplates = filteredTemplates.slice().sort(function (a, b) {
      const dayA = parseInt(a.day, 10) || 99;
      const dayB = parseInt(b.day, 10) || 99;
      if (dayA !== dayB) return dayA - dayB;
      return String(a.title || "").localeCompare(String(b.title || ""), "fr");
    });

    listEl.innerHTML = sortedTemplates.map(function (tpl) {
      const acc = accounts.find(function (a) { return a.id === tpl.accountId; });
      return (
        '<div class="bg-white p-3 rounded-2xl shadow-2xs flex justify-between items-center">' +
          "<div>" +
            '<p class="text-xs font-bold text-slate-800">Le ' + escapeHtml(tpl.day) + " du mois • " + escapeHtml(tpl.title) + "</p>" +
            '<p class="text-[11px] text-slate-400">' + escapeHtml(acc ? acc.name : "Compte") + " • " + escapeHtml(tpl.paymentMethod) + " • " + escapeHtml(tpl.category) + "</p>" +
          "</div>" +
          '<div class="flex items-center gap-1.5">' +
            '<span class="text-xs font-bold ' + (tpl.type === "income" ? "text-emerald-600" : "text-rose-600") + '">' +
              (tpl.type === "income" ? "+" : "-") + formatEuro(tpl.amount) +
            "</span>" +
            '<button type="button" data-edit-rec="' + escapeHtml(tpl.id) + '" title="Modifier" class="edit-rec-btn text-slate-400 hover:text-sky-600 text-xs p-1">✏️</button>' +
            '<button type="button" data-del-rec="' + escapeHtml(tpl.id) + '" title="Supprimer" class="del-rec-btn text-slate-300 hover:text-rose-500 text-xs p-1">🗑️</button>' +
          "</div>" +
        "</div>"
      );
    }).join("");
  }

  function renderSettingsLists() {
    const accEl = document.getElementById("accountsManageList");
    const catEl = document.getElementById("categoriesManageList");

    if (accEl) {
      accEl.innerHTML = accounts.map(function (a) {
        return (
          '<div class="flex justify-between items-center bg-slate-50 px-3 py-2 rounded-xl text-xs">' +
            "<div>" +
              '<span class="font-bold text-slate-800">' + escapeHtml(a.name) + "</span>" +
              '<span class="text-slate-400 ml-2">(Init: ' + formatEuro(a.initialBalance || 0) + ")</span>" +
            "</div>" +
            '<div class="flex items-center gap-1">' +
              '<button type="button" data-edit-acc="' + escapeHtml(a.id) + '" title="Modifier" class="edit-acc-btn text-slate-400 hover:text-sky-600 font-bold px-1">✏️</button>' +
              '<button type="button" data-del-acc="' + escapeHtml(a.id) + '" title="Supprimer" class="del-acc-btn text-rose-500 font-bold px-1">✕</button>' +
            "</div>" +
          "</div>"
        );
      }).join("");
    }

    if (catEl) {
      catEl.innerHTML = categories.map(function (cat, idx) {
        return (
          '<span class="inline-flex items-center gap-1 bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg text-xs">' +
            escapeHtml(cat) +
            '<button type="button" data-edit-cat="' + idx + '" title="Modifier" class="edit-cat-btn text-slate-400 hover:text-sky-600 font-bold px-0.5">✏️</button>' +
            '<button type="button" data-del-cat="' + idx + '" title="Supprimer" class="del-cat-btn text-slate-400 hover:text-rose-600 font-bold px-0.5">×</button>' +
          "</span>"
        );
      }).join("");
    }
  }

  function renderAll() {
    populateSelects();
    updateTitleSuggestions();
    updateBalances();
    renderMonthLabel();
    renderTransactionsAndCharts();
    renderRecurringList();
    renderSettingsLists();
    applyReadOnlyMode();
  }

  function bindEvents() {
    document.getElementById("googleLoginBtn").addEventListener("click", signInWithGoogle);
    document.getElementById("logoutBtn").addEventListener("click", signOutGoogle);

    const searchInput = document.getElementById("txSearchInput");
    if (searchInput) {
      const handleSearchChange = function (e) {
        searchQuery = e.target.value || "";
        renderTransactionsAndCharts();
      };
      searchInput.addEventListener("input", handleSearchChange);
      searchInput.addEventListener("keyup", handleSearchChange);
      searchInput.addEventListener("change", handleSearchChange);
      searchInput.addEventListener("search", handleSearchChange);
    }

    const searchAllToggle = document.getElementById("searchAllMonthsToggle");
    if (searchAllToggle) {
      searchAllMonths = Boolean(searchAllToggle.checked);
      searchAllToggle.addEventListener("change", function (e) {
        searchAllMonths = Boolean(e.target.checked);
        renderTransactionsAndCharts();
      });
    }

    const clearSearchBtn = document.getElementById("clearSearchBtn");
    if (clearSearchBtn) {
      clearSearchBtn.addEventListener("click", function () {
        searchQuery = "";
        if (searchInput) {
          searchInput.value = "";
          searchInput.focus();
        }
        renderTransactionsAndCharts();
      });
    }

    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        switchTab(btn.getAttribute("data-tab"));
      });
    });

    document.getElementById("readOnlyToggle").addEventListener("change", function (e) {
      readOnly = Boolean(e.target.checked);
      saveLocalData();
      renderAll();
    });

    document.getElementById("openModalBtn").addEventListener("click", function () {
      if (readOnly) return;
      resetTxModalState();
      hideTxFeedback();
      hideTitleDropdown();
      document.getElementById("txForm").reset();
      document.getElementById("date").valueAsDate = new Date();
      populateSelects();
      document.getElementById("cleared").value = "false";
      document.getElementById("addModal").classList.remove("hidden");
    });

    document.getElementById("closeModalBtn").addEventListener("click", function () {
      resetTxModalState();
      hideTxFeedback();
      hideTitleDropdown();
      document.getElementById("addModal").classList.add("hidden");
    });

    const titleInput = document.getElementById("title");
    const titleDropdown = document.getElementById("titleDropdown");

    if (titleInput) {
      titleInput.addEventListener("focus", function (e) {
        updateTitleSuggestions();
        renderTitleDropdown(e.target.value);
      });
      titleInput.addEventListener("input", function (e) {
        updateTitleSuggestions();
        renderTitleDropdown(e.target.value);
        applyKnownLabelDefaults(e.target.value);
      });
      titleInput.addEventListener("change", function (e) {
        applyKnownLabelDefaults(e.target.value);
      });
    }

    if (titleDropdown) {
      titleDropdown.addEventListener("click", function (e) {
        const btn = e.target.closest(".title-choice-btn");
        if (!btn) return;
        const chosen = btn.getAttribute("data-title-choice") || "";
        const inp = document.getElementById("title");
        if (inp) {
          inp.value = chosen;
          applyKnownLabelDefaults(chosen);
        }
        hideTitleDropdown();
      });
    }

    document.getElementById("cancelRecEditBtn").addEventListener("click", function () {
      resetRecFormState();
      document.getElementById("recurringForm").reset();
    });

    document.getElementById("cancelAccEditBtn").addEventListener("click", function () {
      resetAccFormState();
      document.getElementById("accountForm").reset();
    });

    document.getElementById("cancelCatEditBtn").addEventListener("click", function () {
      resetCatFormState();
      document.getElementById("categoryForm").reset();
    });

    document.getElementById("prevMonthBtn").addEventListener("click", function () {
      currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
      renderAll();
    });

    document.getElementById("nextMonthBtn").addEventListener("click", function () {
      currentDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
      renderAll();
    });

    document.getElementById("accountFilter").addEventListener("change", function (e) {
      selectedAccountId = e.target.value;
      renderAll();
    });

    document.getElementById("recurringAccountFilter").addEventListener("change", function (e) {
      recurringAccountFilterId = e.target.value;
      renderRecurringList();
    });

    document.getElementById("defaultAccountSelect").addEventListener("change", function (e) {
      userProfile.defaultAccountId = e.target.value || findCompteCourantId();
      applyDefaultAccountSelection(true);
      saveLocalData();
      renderAll();
    });

    document.getElementById("txForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (readOnly) return;
      hideTitleDropdown();
      const wasEditing = Boolean(editingTxId);
      const checked = document.querySelector('input[name="type"]:checked');
      const txType = checked ? checked.value : "expense";
      const txAmount = parseFloat(document.getElementById("amount").value) || 0;
      const txDate = document.getElementById("date").value;
      const txTitle = document.getElementById("title").value.trim();
      const txAccountId = document.getElementById("txAccount").value || accounts[0].id;
      const txMethod = document.getElementById("paymentMethod").value;
      const txCategory = document.getElementById("category").value || categories[0];
      const txCleared = document.getElementById("cleared").value === "true";

      let txRecord = null;
      if (wasEditing) {
        const existing = transactions.find(function (t) { return String(t.id) === String(editingTxId); });
        if (existing) {
          existing.type = txType;
          existing.amount = txAmount;
          existing.date = txDate;
          existing.title = txTitle;
          existing.accountId = txAccountId;
          existing.paymentMethod = txMethod;
          existing.category = txCategory;
          existing.cleared = txCleared;
          txRecord = existing;
        }
      } else {
        txRecord = {
          id: String(Date.now()),
          type: txType,
          amount: txAmount,
          date: txDate,
          title: txTitle,
          accountId: txAccountId,
          paymentMethod: txMethod,
          category: txCategory,
          cleared: txCleared,
          author: userProfile.userName
        };
        transactions.unshift(txRecord);
      }

      lastActivity = {
        at: new Date().toISOString(),
        author: userProfile.userName || "Steph"
      };
      saveLocalData();
      if (txRecord) syncTxToCloud(txRecord);
      syncMetadataToCloud();
      resetTxModalState();
      renderAll();

      if (wasEditing) {
        hideTxFeedback();
        e.target.reset();
        document.getElementById("date").valueAsDate = new Date();
        document.getElementById("cleared").value = "false";
        document.getElementById("addModal").classList.add("hidden");
      } else {
        document.getElementById("amount").value = "";
        document.getElementById("title").value = "";
        document.getElementById("cleared").value = "false";
        if (!document.getElementById("date").value) {
          document.getElementById("date").valueAsDate = new Date();
        }
        const feedbackEl = document.getElementById("txFeedback");
        if (feedbackEl) {
          feedbackEl.textContent = "✓ Opération enregistrée. Vous pouvez en saisir une autre ou fermer avec ✕.";
          feedbackEl.classList.remove("hidden");
        }
        document.getElementById("amount").focus();
      }
    });

    document.getElementById("recurringForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (readOnly) return;
      const recData = {
        type: document.getElementById("recType").value,
        amount: parseFloat(document.getElementById("recAmount").value) || 0,
        title: document.getElementById("recTitle").value.trim(),
        day: parseInt(document.getElementById("recDay").value, 10) || 1,
        accountId: document.getElementById("recAccount").value || accounts[0].id,
        category: document.getElementById("recCategory").value || categories[0],
        paymentMethod: document.getElementById("recMethod").value
      };

      if (editingRecId) {
        const existing = recurringTemplates.find(function (r) { return String(r.id) === String(editingRecId); });
        if (existing) {
          Object.assign(existing, recData);
        }
      } else {
        recurringTemplates.push(Object.assign({ id: "rec_" + Date.now() }, recData));
      }

      saveLocalData();
      syncMetadataToCloud();
      resetRecFormState();
      renderAll();
      e.target.reset();
    });

    document.getElementById("projectBtn").addEventListener("click", function () {
      if (readOnly) return;
      const targetStr = document.getElementById("projectionTargetMonth").value;
      if (!targetStr || !recurringTemplates.length) return;
      const parts = targetStr.split("-");
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10);
      const maxDays = new Date(year, month, 0).getDate();
      let count = 0;

      recurringTemplates.forEach(function (tpl, idx) {
        if (selectedAccountId !== "ALL" && tpl.accountId !== selectedAccountId) return;
        const safeDay = Math.min(Math.max(1, tpl.day || 1), maxDays);
        const newTx = {
          id: String(Date.now()) + "_" + idx,
          type: tpl.type,
          amount: tpl.amount,
          date: parts[0] + "-" + parts[1] + "-" + String(safeDay).padStart(2, "0"),
          title: tpl.title,
          accountId: tpl.accountId,
          paymentMethod: tpl.paymentMethod,
          category: tpl.category,
          cleared: false,
          author: userProfile.userName + " (Auto)"
        };
        transactions.unshift(newTx);
        syncTxToCloud(newTx);
        count++;
      });

      if (count > 0) {
        lastActivity = {
          at: new Date().toISOString(),
          author: userProfile.userName || "Steph"
        };
      }
      saveLocalData();
      if (count > 0) {
        syncMetadataToCloud();
      }
      currentDate = new Date(year, month - 1, 1);
      renderAll();
      switchTab("operations");
      alert(count + " opération(s) projetée(s) sur " + targetStr + ".");
    });

    document.getElementById("accountForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (readOnly) return;
      const name = document.getElementById("newAccountName").value.trim();
      const init = parseFloat(document.getElementById("newAccountInitial").value) || 0;
      if (!name) return;

      if (editingAccId) {
        const existing = accounts.find(function (a) { return String(a.id) === String(editingAccId); });
        if (existing) {
          existing.name = name;
          existing.initialBalance = init;
        }
      } else {
        accounts.push({ id: "acc_" + Date.now(), name: name, initialBalance: init });
      }

      saveLocalData();
      syncMetadataToCloud();
      resetAccFormState();
      renderAll();
      e.target.reset();
    });

    document.getElementById("categoryForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (readOnly) return;
      const name = document.getElementById("newCategoryName").value.trim();
      if (!name) return;

      if (editingCatIndex !== null && editingCatIndex >= 0 && editingCatIndex < categories.length) {
        const oldName = categories[editingCatIndex];
        const duplicate = categories.some(function (c, i) { return i !== editingCatIndex && c === name; });
        if (duplicate) return;
        categories[editingCatIndex] = name;

        if (oldName !== name) {
          transactions.forEach(function (tx) {
            if (tx.category === oldName) {
              tx.category = name;
              syncTxToCloud(tx);
            }
          });
          recurringTemplates.forEach(function (tpl) {
            if (tpl.category === oldName) {
              tpl.category = name;
            }
          });
        }
      } else {
        if (categories.indexOf(name) !== -1) return;
        categories.push(name);
      }

      saveLocalData();
      syncMetadataToCloud();
      resetCatFormState();
      renderAll();
      e.target.reset();
    });

    document.getElementById("userNameInput").addEventListener("change", function (e) {
      userProfile.userName = e.target.value.trim() || "Steph";
      saveLocalData();
    });

    document.getElementById("familyIdInput").addEventListener("change", function (e) {
      userProfile.familyId = e.target.value.trim() || "foyer-c1ef4-prive";
      saveLocalData();
      listenCloud();
    });

    document.getElementById("forcePushBtn").addEventListener("click", function () {
      if (readOnly || !useCloud) return;
      syncMetadataToCloud();
      transactions.forEach(function (tx) { syncTxToCloud(tx); });
      alert("Données locales envoyées vers Firebase !");
    });

    document.getElementById("exportBtn").addEventListener("click", function () {
      const blob = new Blob(
        [JSON.stringify({ accounts: accounts, categories: categories, recurringTemplates: recurringTemplates, transactions: transactions, lastActivity: lastActivity }, null, 2)],
        { type: "application/json" }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "budget-famille.json";
      a.click();
    });

    document.addEventListener("click", function (e) {
      if (!e.target.closest("#title") && !e.target.closest("#titleDropdown")) {
        hideTitleDropdown();
      }

      if (readOnly) return;

      const toggleBtn = e.target.closest(".toggle-clear-btn");
      if (toggleBtn) {
        const id = toggleBtn.getAttribute("data-toggle-id");
        const tx = transactions.find(function (t) { return String(t.id) === String(id); });
        if (tx) {
          tx.cleared = !tx.cleared;
          lastActivity = {
            at: new Date().toISOString(),
            author: userProfile.userName || "Steph"
          };
          saveLocalData();
          syncTxToCloud(tx);
          syncMetadataToCloud();
          renderAll();
        }
        return;
      }

      const editTxBtn = e.target.closest(".edit-tx-btn");
      if (editTxBtn) {
        startEditTransaction(editTxBtn.getAttribute("data-edit-tx"));
        return;
      }

      const delTxBtn = e.target.closest(".del-tx-btn");
      if (delTxBtn) {
        const id = delTxBtn.getAttribute("data-del-tx");
        if (editingTxId === String(id)) resetTxModalState();
        transactions = transactions.filter(function (t) { return String(t.id) !== String(id); });
        saveLocalData();
        removeTxFromCloud(id);
        renderAll();
        return;
      }

      const editRecBtn = e.target.closest(".edit-rec-btn");
      if (editRecBtn) {
        startEditRecurring(editRecBtn.getAttribute("data-edit-rec"));
        return;
      }

      const delRecBtn = e.target.closest(".del-rec-btn");
      if (delRecBtn) {
        const id = delRecBtn.getAttribute("data-del-rec");
        if (editingRecId === String(id)) resetRecFormState();
        recurringTemplates = recurringTemplates.filter(function (r) { return String(r.id) !== String(id); });
        saveLocalData();
        syncMetadataToCloud();
        renderAll();
        return;
      }

      const editAccBtn = e.target.closest(".edit-acc-btn");
      if (editAccBtn) {
        startEditAccount(editAccBtn.getAttribute("data-edit-acc"));
        return;
      }

      const delAccBtn = e.target.closest(".del-acc-btn");
      if (delAccBtn) {
        if (accounts.length <= 1) return;
        const id = delAccBtn.getAttribute("data-del-acc");
        if (editingAccId === String(id)) resetAccFormState();
        accounts = accounts.filter(function (a) { return String(a.id) !== String(id); });
        if (selectedAccountId === id) selectedAccountId = findCompteCourantId();
        if (recurringAccountFilterId === id) recurringAccountFilterId = "ALL";
        if (userProfile.defaultAccountId === id) userProfile.defaultAccountId = findCompteCourantId();
        saveLocalData();
        syncMetadataToCloud();
        renderAll();
        return;
      }

      const editCatBtn = e.target.closest(".edit-cat-btn");
      if (editCatBtn) {
        startEditCategory(parseInt(editCatBtn.getAttribute("data-edit-cat"), 10));
        return;
      }

      const delCatBtn = e.target.closest(".del-cat-btn");
      if (delCatBtn) {
        if (categories.length <= 1) return;
        const idx = parseInt(delCatBtn.getAttribute("data-del-cat"), 10);
        if (!isNaN(idx)) {
          if (editingCatIndex === idx) resetCatFormState();
          categories.splice(idx, 1);
          saveLocalData();
          syncMetadataToCloud();
          renderAll();
        }
      }
    });
  }

  function hideSplashAndCheckAuth() {
    setTimeout(function () {
      const splash = document.getElementById("splashScreen");
      if (splash) {
        splash.classList.add("fade-out");
      }
      setTimeout(function () {
        if (splash) {
          splash.classList.add("hidden");
        }
        initFirebaseAndAuth();
      }, 500);
    }, 3000);
  }

  document.addEventListener("DOMContentLoaded", function () {
    loadLocalData();
    userProfile.defaultAccountId = findCompteCourantId();
    applyDefaultAccountSelection(true);
    saveLocalData();

    document.getElementById("userNameInput").value = userProfile.userName;
    document.getElementById("familyIdInput").value = userProfile.familyId;
    document.getElementById("date").valueAsDate = new Date();
    document.getElementById("cleared").value = "false";

    const nextM = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
    document.getElementById("projectionTargetMonth").value =
      nextM.getFullYear() + "-" + String(nextM.getMonth() + 1).padStart(2, "0");

    bindEvents();
    renderAll();
    hideSplashAndCheckAuth();
  });
})();
