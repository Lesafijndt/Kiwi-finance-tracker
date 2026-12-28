import {
  KiwiIndexedDbStore,
  LedgerValidation,
  TransactionAccounting,
  Planning,
  SavingsOptions,
  RecurringExpenses,
  subscriptionRadarAlerts,
  KiwiAccounts,
  makeTransaction,
  dateStrFromMs,
} from '../core/ledger.mjs';
import { BackupCodec, ReceiptBundle, CsvExport, sha256Hex } from '../core/backup.mjs';
import { CategoryEngine, BankSources, BankCategoryEvidence, ReceiptCategoryEvidence } from '../core/categorize.mjs';
import {
  MoneyAmountParser,
  CaptureSafety,
  BankTemplateEngine,
  parseCaptureUrl,
} from '../core/capture.mjs';
import {
  SfsReceiptSource,
  SfsReceiptParser,
  ReceiptPrefillParser,
  receiptIndex,
  priceTrends,
} from '../core/receipts.mjs';
import { StatementReaders, StatementImport } from '../core/statements.mjs';
import { SUPPORTED_LANGS, CATEGORY_NAMES, normalizeLang, t, localizeCategory, getQuips } from '../i18n/strings.mjs';
import { resolveKiwiMood, kiwiCategoryClass, renderKiwiMascot } from './mascot.mjs';

const ALTSTORE_SOURCE_URL = 'https://lesafijndt.github.io/Kiwi-finance-tracker/altstore-source.json';
const IOS_RELEASE_URL = 'https://github.com/Lesafijndt/Kiwi-finance-tracker/releases/tag/ios-v9.2.0';
const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON', 'GBP'];
const TX_TYPES = ['EXPENSE', 'INCOME', 'TRANSFER', 'REFUND'];

const store = new KiwiIndexedDbStore();

const state = {
  snapshot: null,
  tab: 'home',
  lang: 'en',
  theme: 'system',
  currency: 'MDL',
  privacyHidden: false,
  installDismissed: false,
  quipIndex: -1,
  mascotPop: false,
  receiptQuery: '',
  journalQuery: '',
  journalFilter: 'all',
  // Tools interactive state
  labSource: 'MAIB',
  labTitle: BankTemplateEngine.LAB_PRESETS[0].title,
  labBody: BankTemplateEngine.LAB_PRESETS[0].body,
  labPrefix: '',
  labLei: '',
  labIgnore: '',
  smsPasteText: '',
  scanInput: '',
  cameraActive: false,
  cameraStream: null,
  cameraRaf: 0,
  statementPreview: null,
  statementFileName: '',
  backupPassword: '',
};

/* ============================================================================
 * Safe DOM Builders (Zero raw HTML string interpolation of untrusted text)
 * ========================================================================== */

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class' || k === 'className') node.className = String(v);
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function showToast(message) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const item = el('div', { class: 'toast', text: message });
  root.appendChild(item);
  setTimeout(() => {
    item.remove();
  }, 2800);
}

function formatMinor(minor, currency = state.currency, { signed = false, mask = true } = {}) {
  if (mask && state.privacyHidden) return '••••';
  const n = Number(minor || 0);
  const abs = Math.abs(n);
  const major = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const sign = n < 0 ? '−' : signed && n > 0 ? '+' : '';
  return `${sign}${major.toLocaleString('en-US')}.${frac} ${currency}`;
}

function formatDateTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(state.lang === 'ru' ? 'ru-RU' : state.lang === 'ro' ? 'ro-RO' : 'en-GB', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDatetimeLocal(ms) {
  const d = new Date(ms || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function settingsMap() {
  const map = new Map();
  for (const s of state.snapshot?.settings || []) map.set(s.key, s.value);
  return map;
}

function getSetting(key, fallback = '') {
  return settingsMap().get(key) ?? fallback;
}

function getDismissedRadarKeys() {
  const raw = getSetting('radar:dismissed', '');
  if (!raw) return new Set();
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

function loadBankTemplate(sourceId) {
  const raw = getSetting(`bank_template:${sourceId}`, '');
  if (!raw) return { merchantPrefix: '', defaultLeiCurrency: '', ignorePhrase: '' };
  try {
    const parsed = JSON.parse(raw);
    return {
      merchantPrefix: String(parsed.merchantPrefix || ''),
      defaultLeiCurrency: String(parsed.defaultLeiCurrency || ''),
      ignorePhrase: String(parsed.ignorePhrase || ''),
    };
  } catch {
    return { merchantPrefix: '', defaultLeiCurrency: '', ignorePhrase: '' };
  }
}

function isStandalone() {
  return Boolean(
    window.navigator.standalone ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches),
  );
}

/* ============================================================================
 * Persistence & Capture Helpers
 * ========================================================================== */

async function reloadSnapshot() {
  state.snapshot = await store.snapshot();
  const s = settingsMap();
  state.lang = normalizeLang(s.get('lang') || localStorage.getItem('kiwi_lang') || navigator.language);
  state.theme = ['system', 'light', 'black'].includes(s.get('theme')) ? s.get('theme') : (localStorage.getItem('kiwi_theme') || 'system');
  state.currency = CURRENCIES.includes(s.get('currency')) ? s.get('currency') : 'MDL';
  state.privacyHidden = s.get('privacy_hidden') === '1';
  state.installDismissed = s.get('install_dismissed') === '1';
  applyThemeAndLang();
}

function applyThemeAndLang() {
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.lang = state.lang;
  try {
    localStorage.setItem('kiwi_theme', state.theme);
    localStorage.setItem('kiwi_lang', state.lang);
  } catch {
    // Ignore private mode storage errors
  }
}

async function ingestCapturedTransaction(incoming) {
  if (!incoming) return null;
  const active = (state.snapshot?.transactions || []).filter((tx) => tx.deletedAt === 0);
  // Check exact dedupHash first
  if (active.some((tx) => tx.dedupHash === incoming.dedupHash)) {
    return null;
  }
  // Check 3-minute cross-source merge (Apple Pay / Wallet + Bank SMS)
  const match = active.find((tx) => CaptureSafety.matches(tx, incoming));
  if (match) {
    const merged = CaptureSafety.merge(match, incoming);
    await store.saveTransaction(merged);
    await reloadSnapshot();
    return merged;
  }
  const id = await store.saveTransaction(incoming);
  await reloadSnapshot();
  return { ...incoming, id };
}

async function handleStartupUrl() {
  const full = `${window.location.search}${window.location.hash}`;
  if (full.includes('capture=1') || full.includes('#capture?')) {
    try {
      const tx = parseCaptureUrl(full, state.snapshot?.rules || [], Date.now());
      // Clean URL immediately so reload never duplicates
      window.history.replaceState(null, '', window.location.pathname);
      if (tx) {
        const saved = await ingestCapturedTransaction(tx);
        if (saved) {
          showToast(
            t(state.lang, 'tools_captured_toast', {
              merchant: saved.normalizedMerchant || saved.rawMerchant,
              amount: formatMinor(saved.amountMinorUnits, saved.currency, { mask: false }),
            }),
          );
          if (saved.captureState === 'REVIEW') state.tab = 'review';
        }
      } else {
        showToast(t(state.lang, 'tools_capture_ignored'));
      }
    } catch {
      window.history.replaceState(null, '', window.location.pathname);
    }
    return;
  }

  if (window.location.hash === '#add') {
    window.history.replaceState(null, '', window.location.pathname);
    openTransactionModal(null);
  } else if (window.location.hash === '#scan') {
    window.history.replaceState(null, '', window.location.pathname);
    state.tab = 'tools';
  } else if (window.location.hash === '#review') {
    window.history.replaceState(null, '', window.location.pathname);
    state.tab = 'review';
  }
}

/* ============================================================================
 * Metrics & Computed Views
 * ========================================================================== */

function computeMonthStats() {
  const now = new Date();
  const period = Planning.period(now.getFullYear(), now.getMonth() + 1);
  const todayStr = dateStrFromMs(Date.now());
  const active = (state.snapshot?.transactions || []).filter((tx) => tx.deletedAt === 0);
  const reviewQueue = active.filter((tx) => tx.captureState === 'REVIEW');
  const inMonth = active.filter((tx) => {
    const d = dateStrFromMs(tx.timestampMs);
    return d >= period.start && d <= period.end && tx.currency === state.currency;
  });

  const spentMinor = TransactionAccounting.netSpend(inMonth);
  const incomeMinor = TransactionAccounting.income(inMonth);
  const budgetSetting = Number(getSetting(`budget:${state.currency}`, '0'));
  const budgetMinor = Number.isFinite(budgetSetting) && budgetSetting > 0 ? budgetSetting : 0;
  const remainingMinor = budgetMinor > 0 ? Planning.remainingBudget(budgetMinor, spentMinor) : 0;
  const daysLeft = Math.max(1, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1);
  const safeDailyMinor = budgetMinor > 0 ? Planning.safeDaily(remainingMinor, daysLeft) : 0;
  const budgetProgress = budgetMinor > 0 ? spentMinor / budgetMinor : null;
  const overLimitOrDaily = budgetMinor > 0 && remainingMinor < 0;

  const mood = resolveKiwiMood({
    captureCount: reviewQueue.length,
    hasTransactions: active.length > 0,
    budgetProgress,
    overLimitOrDaily,
  });

  return {
    period,
    todayStr,
    active,
    reviewQueue,
    inMonth,
    spentMinor,
    incomeMinor,
    budgetMinor,
    remainingMinor,
    safeDailyMinor,
    budgetProgress,
    mood,
  };
}

/* ============================================================================
 * Modals (Transaction Add/Edit with Splits & Refund Linking)
 * ========================================================================== */

function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.hidden = true;
  root.replaceChildren();
}

function openTransactionModal(existingTx = null) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  const isEdit = Boolean(existingTx && existingTx.id);
  const tx = existingTx
    ? { ...existingTx }
    : makeTransaction({
        rawMerchant: '',
        normalizedMerchant: '',
        amountMinorUnits: -1000,
        currency: state.currency,
        txType: 'EXPENSE',
        category: 'Groceries',
        sourceApp: 'CASH',
      });

  const existingSplits = isEdit
    ? (state.snapshot?.allocations || [])
        .filter((a) => a.transactionId === tx.id)
        .map((a) => ({ category: a.category, amount: (a.amountMinor / 100).toFixed(2) }))
    : [];

  let splits = [...existingSplits];

  const merchantInput = el('input', {
    type: 'text',
    value: tx.normalizedMerchant || tx.rawMerchant || '',
    placeholder: 'Linella, Tucano Coffee...',
  });
  const amountInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    value: isEdit ? (Math.abs(tx.amountMinorUnits) / 100).toFixed(2) : '',
    placeholder: '0.00',
  });
  const currencySelect = el(
    'select',
    {},
    CURRENCIES.map((c) => el('option', { value: c, text: c, selected: c === tx.currency })),
  );
  const typeSelect = el(
    'select',
    {},
    TX_TYPES.map((tp) => el('option', { value: tp, text: t(state.lang, `type_${tp}`), selected: tp === tx.txType })),
  );
  const catSelect = el(
    'select',
    {},
    CATEGORY_NAMES.map((cat) => el('option', { value: cat, text: localizeCategory(state.lang, cat), selected: cat === tx.category })),
  );
  const dateInput = el('input', { type: 'datetime-local', value: toDatetimeLocal(tx.timestampMs) });
  const cardInput = el('input', {
    type: 'text',
    inputmode: 'numeric',
    maxlength: '4',
    value: tx.cardLast4 || '',
    placeholder: '4821',
  });
  const noteInput = el('input', { type: 'text', value: tx.notes || '', placeholder: '' });

  // Refund link selector
  const expenseOptions = (state.snapshot?.transactions || []).filter(
    (row) => row.deletedAt === 0 && row.txType === 'EXPENSE' && row.id !== tx.id,
  );
  const refundSelect = el('select', {}, [
    el('option', { value: '', text: t(state.lang, 'tx_refund_none') }),
    ...expenseOptions.slice(0, 40).map((row) =>
      el('option', {
        value: String(row.id),
        text: `${row.normalizedMerchant || row.rawMerchant} · ${formatMinor(row.amountMinorUnits, row.currency, { mask: false })}`,
        selected: tx.refundOf === row.id,
      }),
    ),
  ]);
  const refundField = el('div', { class: 'field' }, [
    el('label', { text: t(state.lang, 'tx_refund_of') }),
    refundSelect,
  ]);
  refundField.hidden = tx.txType !== 'REFUND';
  typeSelect.addEventListener('change', () => {
    refundField.hidden = typeSelect.value !== 'REFUND';
  });

  // Splits editor
  const splitsContainer = el('div');
  function renderSplits() {
    splitsContainer.replaceChildren();
    splits.forEach((sp, idx) => {
      const spCat = el(
        'select',
        {
          onChange: (e) => {
            sp.category = e.target.value;
          },
        },
        CATEGORY_NAMES.map((cat) =>
          el('option', { value: cat, text: localizeCategory(state.lang, cat), selected: cat === sp.category }),
        ),
      );
      const spAmt = el('input', {
        type: 'text',
        inputmode: 'decimal',
        value: sp.amount,
        placeholder: '0.00',
        onInput: (e) => {
          sp.amount = e.target.value;
        },
      });
      const delBtn = el('button', {
        type: 'button',
        class: 'icon-btn',
        text: '×',
        onClick: () => {
          splits.splice(idx, 1);
          renderSplits();
        },
      });
      splitsContainer.appendChild(el('div', { class: 'split-row' }, [spCat, spAmt, delBtn]));
    });
  }
  renderSplits();

  const addSplitBtn = el('button', {
    type: 'button',
    class: 'btn btn-secondary btn-sm',
    text: t(state.lang, 'tx_add_split'),
    onClick: () => {
      const used = new Set(splits.map((s) => s.category));
      const nextCat = CATEGORY_NAMES.find((c) => !used.has(c)) || 'Other';
      splits.push({ category: nextCat, amount: '' });
      renderSplits();
    },
  });

  const errorBanner = el('div', { class: 'card card-error small', hidden: true });

  const saveHandler = async (e) => {
    e.preventDefault();
    errorBanner.hidden = true;
    const merchant = merchantInput.value.trim() || CaptureSafety.UNKNOWN;
    const minorAbs = MoneyAmountParser.parseManualMinor(amountInput.value.trim(), false);
    if (minorAbs === null || minorAbs <= 0) {
      errorBanner.textContent = 'Invalid amount';
      errorBanner.hidden = false;
      return;
    }
    const txType = typeSelect.value;
    const signedMinor = txType === 'INCOME' || txType === 'REFUND' ? minorAbs : -minorAbs;
    const ccy = currencySelect.value;
    const cardClean = cardInput.value.replace(/\D/g, '').slice(-4);
    const ts = Date.parse(dateInput.value) || tx.timestampMs || Date.now();
    const refundOf = txType === 'REFUND' && refundSelect.value ? Number(refundSelect.value) : null;

    // Validate splits if any
    const parsedParts = [];
    if (splits.length > 0) {
      const seen = new Set();
      let sum = 0;
      for (const sp of splits) {
        const partMinor = MoneyAmountParser.parseManualMinor(sp.amount.trim(), false);
        if (partMinor === null || partMinor <= 0 || seen.has(sp.category)) {
          errorBanner.textContent = t(state.lang, 'tx_split_mismatch');
          errorBanner.hidden = false;
          return;
        }
        seen.add(sp.category);
        sum += partMinor;
        parsedParts.push({ category: sp.category, amountMinor: partMinor });
      }
      if (sum !== minorAbs) {
        errorBanner.textContent = t(state.lang, 'tx_split_mismatch');
        errorBanner.hidden = false;
        return;
      }
    }

    const updated = makeTransaction({
      ...tx,
      rawMerchant: merchant,
      normalizedMerchant: merchant,
      amountMinorUnits: signedMinor,
      originalAmountMinorUnits: isEdit && tx.originalCurrency !== ccy ? tx.originalAmountMinorUnits : signedMinor,
      currency: ccy,
      originalCurrency: isEdit && tx.originalCurrency !== ccy ? tx.originalCurrency : ccy,
      cardLast4: cardClean.length === 4 ? cardClean : null,
      category: parsedParts.length > 0 ? parsedParts[0].category : catSelect.value,
      categorizationSource: parsedParts.length > 0 ? 'USER_SPLIT' : isEdit ? 'USER_EDIT' : 'MANUAL',
      txType,
      timestampMs: ts,
      notes: noteInput.value.trim(),
      refundOf,
      captureState: 'CONFIRMED',
      userConfirmed: true,
      categoryNeedsReview: false,
    });

    const rule =
      parsedParts.length === 0 && txType === 'EXPENSE'
        ? {
            normalizedMerchant: CategoryEngine.identity(merchant) || merchant.toLowerCase(),
            category: updated.category,
            updatedAt: Date.now(),
          }
        : null;

    try {
      await store.saveTransaction(updated, parsedParts, rule);
      await reloadSnapshot();
      closeModal();
      showToast(t(state.lang, 'tx_saved'));
      render();
    } catch (err) {
      errorBanner.textContent = String(err?.message || err);
      errorBanner.hidden = false;
    }
  };

  const footerBtns = [
    el('button', { type: 'submit', class: 'btn btn-primary', text: t(state.lang, 'tx_save') }),
    el('button', { type: 'button', class: 'btn btn-secondary', text: t(state.lang, 'tx_cancel'), onClick: closeModal }),
  ];

  if (isEdit && tx.deletedAt === 0) {
    footerBtns.push(
      el('button', {
        type: 'button',
        class: 'btn btn-danger',
        text: t(state.lang, 'tx_delete'),
        onClick: async () => {
          await store.deleteTransaction(tx.id);
          await reloadSnapshot();
          closeModal();
          showToast(t(state.lang, 'tx_trashed'));
          render();
        },
      }),
    );
  } else if (isEdit && tx.deletedAt !== 0) {
    footerBtns.push(
      el('button', {
        type: 'button',
        class: 'btn btn-tonal',
        text: t(state.lang, 'tx_restore'),
        onClick: async () => {
          await store.restoreTransaction(tx.id);
          await reloadSnapshot();
          closeModal();
          showToast(t(state.lang, 'tx_restored'));
          render();
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn-danger',
        text: t(state.lang, 'tx_purge'),
        onClick: async () => {
          await store.purgeTransactions([tx.id]);
          await reloadSnapshot();
          closeModal();
          showToast(t(state.lang, 'tx_purged'));
          render();
        },
      }),
    );
  }

  const form = el('form', { onSubmit: saveHandler }, [
    errorBanner,
    el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_merchant') }), merchantInput]),
    el('div', { class: 'field-row' }, [
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_amount') }), amountInput]),
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_currency') }), currencySelect]),
    ]),
    el('div', { class: 'field-row' }, [
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_type') }), typeSelect]),
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_category') }), catSelect]),
    ]),
    refundField,
    el('div', { class: 'field-row' }, [
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_date') }), dateInput]),
      el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_card') }), cardInput]),
    ]),
    el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'tx_note') }), noteInput]),
    el('div', { class: 'field' }, [
      el('div', { class: 'section-header', style: { margin: '6px 0' } }, [
        el('label', { text: t(state.lang, 'tx_splits'), style: { margin: 0 } }),
        addSplitBtn,
      ]),
      el('div', { class: 'muted small', text: t(state.lang, 'tx_splits_hint'), style: { marginBottom: '6px' } }),
      splitsContainer,
    ]),
    el('div', { class: 'btn-row', style: { marginTop: '14px' } }, footerBtns),
  ]);

  const sheet = el('div', { class: 'modal-sheet', onClick: (e) => e.stopPropagation() }, [
    el('div', { class: 'modal-header' }, [
      el('h2', { class: 'modal-title', text: t(state.lang, isEdit ? 'tx_edit_title' : 'tx_add_title') }),
      el('button', { type: 'button', class: 'icon-btn', text: '✕', onClick: closeModal }),
    ]),
    form,
  ]);

  root.replaceChildren(sheet);
  root.onclick = closeModal;
  root.hidden = false;
}

/* ============================================================================
 * Shared Row Renderer
 * ========================================================================== */

function renderTxRow(tx) {
  const isPositive = tx.amountMinorUnits > 0;
  const metaParts = [
    el('span', { class: `cat-pill ${kiwiCategoryClass(tx.category)}`, text: localizeCategory(state.lang, tx.category) }),
    el('span', { text: formatDateTime(tx.timestampMs) }),
  ];
  if (tx.cardLast4) metaParts.push(el('span', { text: `•••• ${tx.cardLast4}` }));
  if (tx.originalCurrency && tx.originalCurrency !== tx.currency) {
    metaParts.push(el('span', { text: `(${formatMinor(tx.originalAmountMinorUnits, tx.originalCurrency)})` }));
  }

  return el('div', { class: 'tx-row', onClick: () => openTransactionModal(tx) }, [
    el('div', { class: 'tx-main' }, [
      el('div', { class: 'tx-merchant', text: tx.normalizedMerchant || tx.rawMerchant }),
      el('div', { class: 'tx-meta' }, metaParts),
    ]),
    el('div', {
      class: `tx-amount ${isPositive ? 'income' : 'expense'}`,
      text: formatMinor(tx.amountMinorUnits, tx.currency, { signed: true }),
    }),
  ]);
}

/* ============================================================================
 * TAB 1: HOME
 * ========================================================================== */

function renderHome(stats) {
  const frag = document.createDocumentFragment();

  // Hero Mascot Card
  const quips = getQuips(state.lang);
  const moodText =
    state.quipIndex >= 0
      ? quips[state.quipIndex % quips.length]
      : t(state.lang, `mood_${stats.mood}`, { count: stats.reviewQueue.length });

  const mascotWrap = el('div', { class: `mascot-badge${state.mascotPop ? ' pop' : ''}` }, [
    renderKiwiMascot(stats.mood, { size: 62 }),
  ]);
  const hero = el(
    'div',
    {
      class: 'hero-card',
      role: 'button',
      tabindex: '0',
      onClick: () => {
        state.quipIndex = (state.quipIndex + 1) % quips.length;
        state.mascotPop = true;
        render();
        setTimeout(() => {
          state.mascotPop = false;
        }, 440);
      },
    },
    [
      mascotWrap,
      el('div', { class: 'hero-text' }, [
        el('p', { class: 'hero-mood', text: moodText }),
        el('div', { class: 'hero-hint', text: t(state.lang, 'tap_kiwi_hint') }),
      ]),
    ],
  );
  frag.appendChild(hero);

  // Dismissible iOS Safari 2-Tap Install Card
  if (!isStandalone() && !state.installDismissed) {
    frag.appendChild(
      el('div', { class: 'card card-soft' }, [
        el('div', { class: 'section-header', style: { margin: '0 0 6px' } }, [
          el('strong', { text: `📲 ${t(state.lang, 'install_title')}` }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: t(state.lang, 'install_dismiss'),
            onClick: async () => {
              state.installDismissed = true;
              await store.setSetting('install_dismissed', '1');
              await reloadSnapshot();
              render();
            },
          }),
        ]),
        el('div', { class: 'muted', text: t(state.lang, 'install_body') }),
      ]),
    );
  }

  // Monthly Summary Card
  const pct = stats.budgetMinor > 0 ? Math.min(100, Math.round((stats.spentMinor / stats.budgetMinor) * 100)) : 0;
  const fillClass = pct >= 100 ? 'progress-fill danger' : pct >= 80 ? 'progress-fill warn' : 'progress-fill';

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'section-header', style: { margin: 0 } }, [
        el('span', { class: 'muted', text: `${t(state.lang, 'monthly_spent')} · ${stats.period.monthKey || stats.todayStr.slice(0, 7)}` }),
        el('button', {
          type: 'button',
          class: 'icon-btn',
          text: state.privacyHidden ? '🙈' : '👁️',
          title: t(state.lang, state.privacyHidden ? 'privacy_show' : 'privacy_hide'),
          onClick: async () => {
            state.privacyHidden = !state.privacyHidden;
            await store.setSetting('privacy_hidden', state.privacyHidden ? '1' : '0');
            await reloadSnapshot();
            render();
          },
        }),
      ]),
      el('div', { class: 'summary-amount', text: formatMinor(stats.spentMinor, state.currency) }),
      stats.budgetMinor > 0
        ? el('div', { class: 'progress-track' }, [el('div', { class: fillClass, style: { width: `${pct}%` } })])
        : el('div', { class: 'muted small', text: t(state.lang, 'no_budget_set') }),
      el('div', { class: 'summary-grid' }, [
        el('div', { class: 'metric-box' }, [
          el('div', { class: 'metric-label', text: t(state.lang, 'monthly_budget') }),
          el('div', { class: 'metric-value', text: stats.budgetMinor > 0 ? formatMinor(stats.budgetMinor, state.currency) : '—' }),
        ]),
        el('div', { class: 'metric-box' }, [
          el('div', { class: 'metric-label', text: t(state.lang, 'monthly_remaining') }),
          el('div', { class: 'metric-value', text: stats.budgetMinor > 0 ? formatMinor(stats.remainingMinor, state.currency) : '—' }),
        ]),
        el('div', { class: 'metric-box' }, [
          el('div', { class: 'metric-label', text: t(state.lang, 'safe_daily') }),
          el('div', { class: 'metric-value', text: stats.budgetMinor > 0 ? formatMinor(stats.safeDailyMinor, state.currency) : '—' }),
        ]),
      ]),
    ]),
  );

  // Quick Actions
  frag.appendChild(
    el('div', { class: 'quick-grid' }, [
      el('button', { class: 'quick-btn', onClick: () => openTransactionModal(null) }, [
        el('span', { class: 'quick-icon', text: '＋' }),
        el('span', { text: t(state.lang, 'quick_add') }),
      ]),
      el('button', { class: 'quick-btn', onClick: () => { state.tab = 'tools'; render(); } }, [
        el('span', { class: 'quick-icon', text: '🧾' }),
        el('span', { text: t(state.lang, 'quick_scan') }),
      ]),
      el('button', { class: 'quick-btn', onClick: () => { state.tab = 'plan'; render(); } }, [
        el('span', { class: 'quick-icon', text: '💳' }),
        el('span', { text: t(state.lang, 'quick_accounts') }),
      ]),
      el('button', { class: 'quick-btn', onClick: () => { state.tab = 'tools'; render(); } }, [
        el('span', { class: 'quick-icon', text: '📄' }),
        el('span', { text: t(state.lang, 'quick_import') }),
      ]),
    ]),
  );

  // Event-driven Subscription Radar
  const recurring = RecurringExpenses.detect(
    stats.active,
    state.snapshot?.bills || [],
    state.currency,
    stats.todayStr,
  );
  const alerts = subscriptionRadarAlerts(
    recurring,
    state.snapshot?.bills || [],
    stats.todayStr,
    getDismissedRadarKeys(),
  );
  if (alerts.length > 0) {
    frag.appendChild(
      el('div', { class: 'section-header' }, [el('h3', { class: 'section-title', text: `📡 ${t(state.lang, 'radar_title')}` })]),
    );
    for (const alert of alerts) {
      const msg = alert.isPriceHike
        ? t(state.lang, 'radar_hike', {
            merchant: alert.expense.merchant,
            delta: formatMinor(alert.expense.amountChange, alert.expense.currency),
          })
        : t(state.lang, 'radar_upcoming', {
            merchant: alert.expense.merchant,
            amount: formatMinor(alert.expense.amountMinor, alert.expense.currency),
            date: alert.expense.nextDate,
          });
      frag.appendChild(
        el('div', { class: 'radar-item' }, [
          el('div', { text: msg }),
          el('div', { class: 'btn-row' }, [
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: t(state.lang, 'radar_add_bill'),
              onClick: async () => {
                const dueDay = Number((alert.expense.nextDate || '2026-01-01').slice(8, 10)) || 1;
                await store.saveBill({
                  id: `bill-${Date.now().toString(36)}`,
                  title: alert.expense.merchant,
                  amountMinor: alert.expense.amountMinor,
                  currency: alert.expense.currency,
                  category: alert.expense.category || 'Subscriptions',
                  cadence: 'MONTHLY',
                  dueDay,
                  dueMonth: 1,
                  active: true,
                });
                await reloadSnapshot();
                showToast(t(state.lang, 'radar_bill_saved', { merchant: alert.expense.merchant }));
                render();
              },
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              text: t(state.lang, 'radar_dismiss'),
              onClick: async () => {
                const keys = getDismissedRadarKeys();
                keys.add(alert.key);
                await store.setSetting('radar:dismissed', [...keys].join(','));
                await reloadSnapshot();
                render();
              },
            }),
          ]),
        ]),
      );
    }
  }

  // Receipt Item Search & Price Trends
  const rIndex = receiptIndex(stats.active, settingsMap());
  const trends = state.receiptQuery.trim() ? priceTrends(rIndex, state.receiptQuery.trim()) : priceTrends(rIndex).slice(0, 3);
  frag.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'section-header', style: { margin: '0 0 8px' } }, [
        el('h3', { class: 'section-title', text: `🔍 ${t(state.lang, 'receipt_search_title')}` }),
      ]),
      el('input', {
        type: 'search',
        value: state.receiptQuery,
        placeholder: t(state.lang, 'receipt_search_hint'),
        onInput: (e) => {
          state.receiptQuery = e.target.value;
          render();
        },
      }),
      trends.length > 0
        ? el(
            'div',
            { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            trends.slice(0, 6).map((tr) => {
              const deltaText =
                tr.deltaPercent === null || tr.deltaMinor === 0
                  ? t(state.lang, 'price_stable')
                  : `${tr.deltaMinor > 0 ? '+' : ''}${tr.deltaPercent}%`;
              return el('div', { class: 'metric-box' }, [
                el('div', { class: 'bar-head' }, [
                  el('strong', { text: `${tr.product} (${tr.unit})` }),
                  el('span', { class: 'cat-pill cat-groceries', text: deltaText }),
                ]),
                el('div', {
                  class: 'muted small',
                  text: `${t(state.lang, 'price_latest', { price: formatMinor(tr.latestMinor, tr.currency) })} · ${t(state.lang, 'price_first', { price: formatMinor(tr.firstMinor, tr.currency) })}`,
                }),
              ]);
            }),
          )
        : el('div', { class: 'muted small', style: { marginTop: '8px' }, text: t(state.lang, 'price_no_results') }),
    ]),
  );

  // Recent Transactions
  const recent = [...stats.active]
    .filter((tx) => tx.captureState !== 'REVIEW')
    .sort((a, b) => b.timestampMs - a.timestampMs)
    .slice(0, 6);

  frag.appendChild(
    el('div', { class: 'section-header' }, [
      el('h3', { class: 'section-title', text: t(state.lang, 'recent_transactions') }),
      el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-sm',
        text: t(state.lang, 'see_all'),
        onClick: () => {
          state.tab = 'journal';
          render();
        },
      }),
    ]),
  );

  if (recent.length === 0) {
    frag.appendChild(el('div', { class: 'card empty-state', text: t(state.lang, 'empty_transactions') }));
  } else {
    frag.appendChild(el('div', { class: 'tx-list' }, recent.map(renderTxRow)));
  }

  return frag;
}

/* ============================================================================
 * TAB 2: JOURNAL
 * ========================================================================== */

function renderJournal() {
  const frag = document.createDocumentFragment();
  const all = state.snapshot?.transactions || [];
  const q = state.journalQuery.trim().toLowerCase();

  const filtered = all
    .filter((tx) => {
      if (state.journalFilter === 'trash') return tx.deletedAt !== 0;
      if (tx.deletedAt !== 0) return false;
      if (state.journalFilter === 'expenses') return tx.txType === 'EXPENSE';
      if (state.journalFilter === 'income') return tx.txType === 'INCOME' || tx.txType === 'REFUND';
      return true;
    })
    .filter((tx) => {
      if (!q) return true;
      const hay = `${tx.normalizedMerchant} ${tx.rawMerchant} ${tx.category} ${tx.notes} ${tx.cardLast4 || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => b.timestampMs - a.timestampMs);

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('input', {
        type: 'search',
        value: state.journalQuery,
        placeholder: t(state.lang, 'journal_search'),
        onInput: (e) => {
          state.journalQuery = e.target.value;
          render();
        },
      }),
      el(
        'div',
        { class: 'chip-row', style: { marginTop: '10px' } },
        ['all', 'expenses', 'income', 'trash'].map((f) =>
          el('button', {
            type: 'button',
            class: `chip${state.journalFilter === f ? ' active' : ''}`,
            text: t(state.lang, `filter_${f}`),
            onClick: () => {
              state.journalFilter = f;
              render();
            },
          }),
        ),
      ),
    ]),
  );

  if (filtered.length === 0) {
    frag.appendChild(el('div', { class: 'card empty-state', text: t(state.lang, 'empty_transactions') }));
  } else {
    frag.appendChild(el('div', { class: 'tx-list' }, filtered.map(renderTxRow)));
  }
  return frag;
}

/* ============================================================================
 * TAB 3: REVIEW (Touch Swipe-Right Confirm / Swipe-Left Ignore + Tap Edit)
 * ========================================================================== */

function renderReview(stats) {
  const frag = document.createDocumentFragment();
  frag.appendChild(
    el('div', { class: 'section-header', style: { marginTop: 0 } }, [
      el('h3', { class: 'section-title', text: `${t(state.lang, 'review_title')} (${stats.reviewQueue.length})` }),
      el('span', { class: 'muted small', text: t(state.lang, 'review_swipe_hint') }),
    ]),
  );

  if (stats.reviewQueue.length === 0) {
    frag.appendChild(el('div', { class: 'card empty-state', text: t(state.lang, 'review_empty') }));
    return frag;
  }

  for (const tx of stats.reviewQueue) {
    const confirmTx = async () => {
      await store.saveTransaction({ ...tx, captureState: 'CONFIRMED', userConfirmed: true, reviewReason: '' });
      await reloadSnapshot();
      showToast(t(state.lang, 'review_confirmed_toast'));
      render();
    };
    const ignoreTx = async () => {
      await store.deleteTransaction(tx.id);
      await reloadSnapshot();
      showToast(t(state.lang, 'review_ignored_toast'));
      render();
    };

    const card = el('div', { class: 'swipe-card' }, [
      el('div', { class: 'tx-row', style: { border: 'none', padding: 0, boxShadow: 'none' }, onClick: () => openTransactionModal(tx) }, [
        el('div', { class: 'tx-main' }, [
          el('div', { class: 'tx-merchant', text: tx.normalizedMerchant || tx.rawMerchant }),
          el('div', { class: 'tx-meta' }, [
            el('span', { class: `cat-pill ${kiwiCategoryClass(tx.category)}`, text: localizeCategory(state.lang, tx.category) }),
            el('span', { text: tx.sourceApp }),
            el('span', { text: formatDateTime(tx.timestampMs) }),
          ]),
          tx.reviewReason ? el('div', { class: 'muted small', style: { marginTop: '4px' }, text: tx.reviewReason }) : null,
        ]),
        el('div', {
          class: 'tx-amount',
          text: formatMinor(tx.amountMinorUnits, tx.currency, { signed: true }),
        }),
      ]),
      el('div', { class: 'btn-row', style: { marginTop: '10px' } }, [
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: `✓ ${t(state.lang, 'review_confirm')}`, onClick: confirmTx }),
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: `✕ ${t(state.lang, 'review_ignore')}`, onClick: ignoreTx }),
        el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: t(state.lang, 'review_edit'), onClick: () => openTransactionModal(tx) }),
      ]),
    ]);

    // Touch swipe gesture (right > 80px confirms, left < -80px ignores)
    let startX = 0;
    let deltaX = 0;
    card.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      deltaX = 0;
      card.style.transition = 'none';
    }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      deltaX = e.touches[0].clientX - startX;
      if (Math.abs(deltaX) > 10) {
        const clamped = Math.max(-140, Math.min(140, deltaX));
        card.style.transform = `translateX(${clamped}px)`;
      }
    }, { passive: true });
    card.addEventListener('touchend', () => {
      card.style.transition = 'transform 0.18s ease';
      if (deltaX > 85) {
        card.style.transform = 'translateX(100%)';
        setTimeout(confirmTx, 120);
      } else if (deltaX < -85) {
        card.style.transform = 'translateX(-100%)';
        setTimeout(ignoreTx, 120);
      } else {
        card.style.transform = 'translateX(0)';
      }
    });

    frag.appendChild(
      el('div', { class: 'swipe-wrapper' }, [
        el('div', { class: 'swipe-bg' }, [
          el('span', { class: 'swipe-bg-left', text: `✓ ${t(state.lang, 'review_confirm')}` }),
          el('span', { class: 'swipe-bg-right', text: `${t(state.lang, 'review_ignore')} ✕` }),
        ]),
        card,
      ]),
    );
  }
  return frag;
}

/* ============================================================================
 * TAB 4: PLAN (Budgets, Savings Goal, Bills, Breakdown, Accounts)
 * ========================================================================== */

function renderPlan(stats) {
  const frag = document.createDocumentFragment();

  // Monthly Budget & Savings Goal
  const budgetInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    value: stats.budgetMinor > 0 ? (stats.budgetMinor / 100).toFixed(2) : '',
    placeholder: '15000.00',
  });
  const savingsDecoded = SavingsOptions.decode(getSetting(SavingsOptions.key(state.currency), ''));
  const savingsInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    value: savingsDecoded?.targetMinor > 0 ? (savingsDecoded.targetMinor / 100).toFixed(2) : '',
    placeholder: '3000.00',
  });

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', style: { marginBottom: '10px' }, text: `${t(state.lang, 'plan_budgets')} (${state.currency})` }),
      el('div', { class: 'field-row' }, [
        el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'monthly_budget') }), budgetInput]),
        el('div', { class: 'field' }, [el('label', { text: t(state.lang, 'plan_savings') }), savingsInput]),
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        text: t(state.lang, 'plan_save_budget'),
        onClick: async () => {
          const bMinor = MoneyAmountParser.parseManualMinor(budgetInput.value.trim(), true) ?? 0;
          const sMinor = MoneyAmountParser.parseManualMinor(savingsInput.value.trim(), true) ?? 0;
          await store.putSettings([
            { key: `budget:${state.currency}`, value: String(bMinor) },
            {
              key: SavingsOptions.key(state.currency),
              value: SavingsOptions.encode({ enabled: sMinor > 0, targetMinor: sMinor, includeBills: true, includeIncome: true }),
            },
          ]);
          await reloadSnapshot();
          showToast(t(state.lang, 'plan_saved'));
          render();
        },
      }),
    ]),
  );

  // Category Budgets & Breakdown
  const catTotals = TransactionAccounting.categoryTotals(stats.inMonth, state.snapshot?.allocations || []);
  const catBudgets = (state.snapshot?.budgets || []).filter((b) => b.currency === state.currency);
  const catBudgetCat = el('select', {}, CATEGORY_NAMES.map((c) => el('option', { value: c, text: localizeCategory(state.lang, c) })));
  const catBudgetAmt = el('input', { type: 'text', inputmode: 'decimal', placeholder: '2500.00' });

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', style: { marginBottom: '10px' }, text: t(state.lang, 'plan_breakdown') }),
      ...CATEGORY_NAMES.filter((c) => (catTotals[c] || 0) > 0 || catBudgets.some((b) => b.category === c)).map((cat) => {
        const spent = catTotals[cat] || 0;
        const limit = catBudgets.find((b) => b.category === cat)?.limitMinor || 0;
        const ratio = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : stats.spentMinor > 0 ? Math.min(100, Math.round((spent / stats.spentMinor) * 100)) : 0;
        return el('div', { class: 'bar-row' }, [
          el('div', { class: 'bar-head' }, [
            el('span', { class: `cat-pill ${kiwiCategoryClass(cat)}`, text: localizeCategory(state.lang, cat) }),
            el('span', {
              class: 'small',
              text: limit > 0
                ? `${formatMinor(spent, state.currency)} / ${formatMinor(limit, state.currency)}`
                : formatMinor(spent, state.currency),
            }),
          ]),
          el('div', { class: 'progress-track' }, [
            el('div', {
              class: limit > 0 && spent > limit ? 'progress-fill danger' : 'progress-fill',
              style: { width: `${ratio}%` },
            }),
          ]),
        ]);
      }),
      el('div', { class: 'divider' }),
      el('div', { class: 'field-row' }, [catBudgetCat, catBudgetAmt]),
      el('button', {
        type: 'button',
        class: 'btn btn-tonal btn-sm',
        style: { marginTop: '8px' },
        text: t(state.lang, 'plan_add_cat_budget'),
        onClick: async () => {
          const lim = MoneyAmountParser.parseManualMinor(catBudgetAmt.value.trim(), false);
          if (!lim) return;
          await store.saveBudget({ currency: state.currency, category: catBudgetCat.value, limitMinor: lim });
          await reloadSnapshot();
          showToast(t(state.lang, 'plan_saved'));
          render();
        },
      }),
    ]),
  );

  // Recurring Bills
  const bills = state.snapshot?.bills || [];
  const billTitle = el('input', { type: 'text', placeholder: t(state.lang, 'plan_bill_name') });
  const billAmt = el('input', { type: 'text', inputmode: 'decimal', placeholder: '250.00' });
  const billDay = el('input', { type: 'number', min: '1', max: '31', value: '15' });

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', style: { marginBottom: '10px' }, text: t(state.lang, 'plan_bills') }),
      ...bills.map((bill) =>
        el('div', { class: 'tx-row', style: { marginBottom: '6px' } }, [
          el('div', { class: 'tx-main' }, [
            el('div', { class: 'tx-merchant', text: bill.title }),
            el('div', { class: 'tx-meta' }, [
              el('span', { text: `${formatMinor(bill.amountMinor, bill.currency)} · Day ${bill.dueDay}` }),
            ]),
          ]),
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: '✕',
            onClick: async () => {
              await store.removeBill(bill.id);
              await reloadSnapshot();
              render();
            },
          }),
        ]),
      ),
      el('div', { class: 'field', style: { marginTop: '8px' } }, [billTitle]),
      el('div', { class: 'field-row' }, [billAmt, billDay]),
      el('button', {
        type: 'button',
        class: 'btn btn-tonal btn-sm',
        style: { marginTop: '8px' },
        text: t(state.lang, 'plan_add_bill'),
        onClick: async () => {
          const title = billTitle.value.trim();
          const amt = MoneyAmountParser.parseManualMinor(billAmt.value.trim(), false);
          const day = Math.max(1, Math.min(31, Number(billDay.value) || 1));
          if (!title || !amt) return;
          await store.saveBill({
            id: `bill-${Date.now().toString(36)}`,
            title,
            amountMinor: amt,
            currency: state.currency,
            category: 'Subscriptions',
            cadence: 'MONTHLY',
            dueDay: day,
            dueMonth: 1,
            active: true,
          });
          await reloadSnapshot();
          showToast(t(state.lang, 'plan_saved'));
          render();
        },
      }),
    ]),
  );

  // Cards & Cash Accounts
  const accounts = KiwiAccounts.summaryByCardAndCash(stats.active);
  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', style: { marginBottom: '10px' }, text: t(state.lang, 'plan_accounts') }),
      accounts.length === 0
        ? el('div', { class: 'muted small', text: t(state.lang, 'empty_transactions') })
        : el(
            'div',
            { class: 'tx-list' },
            accounts.map((acc) => {
              const label = acc.cardLast4
                ? t(state.lang, 'card_account', { last4: acc.cardLast4 })
                : acc.kind === 'CASH'
                  ? t(state.lang, 'cash_account')
                  : acc.label;
              const totalsText = Object.entries(acc.totalsByCurrency)
                .map(([ccy, val]) => formatMinor(val, ccy, { signed: true }))
                .join(' · ');
              return el('div', { class: 'tx-row' }, [
                el('div', { class: 'tx-main' }, [
                  el('div', { class: 'tx-merchant', text: label }),
                  el('div', { class: 'muted small', text: `${acc.count} tx` }),
                ]),
                el('div', { class: 'tx-amount', text: totalsText }),
              ]);
            }),
          ),
    ]),
  );

  return frag;
}

/* ============================================================================
 * TAB 5: TOOLS (Shortcuts, Lab, QR/SFS Scanner, Statement Import, Backup, Native)
 * ========================================================================== */

function stopCamera() {
  state.cameraActive = false;
  if (state.cameraRaf) cancelAnimationFrame(state.cameraRaf);
  state.cameraRaf = 0;
  if (state.cameraStream) {
    for (const track of state.cameraStream.getTracks()) track.stop();
    state.cameraStream = null;
  }
}

async function copyText(str) {
  try {
    await navigator.clipboard.writeText(str);
    showToast(t(state.lang, 'tools_copied'));
  } catch {
    showToast(str.slice(0, 60));
  }
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderTools() {
  const frag = document.createDocumentFragment();
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const applePayUrl = `${baseUrl}?capture=1&source=APPLE_PAY&merchant=[Merchant]&amount=[Amount]&card=[Card]`;
  const smsUrl = `${baseUrl}?capture=1&text=[Shortcut%20Input]`;

  // 1. iOS Auto-Capture Shortcuts Wizard + Paste Bank SMS
  const smsBox = el('textarea', {
    value: state.smsPasteText,
    placeholder: t(state.lang, 'tools_paste_sms_placeholder'),
    onInput: (e) => {
      state.smsPasteText = e.target.value;
    },
  });

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', text: `⚡ ${t(state.lang, 'tools_shortcuts_title')}` }),
      el('p', { class: 'muted small', text: t(state.lang, 'tools_shortcuts_desc') }),
      el('div', { class: 'code-box', text: applePayUrl }),
      el('div', { class: 'btn-row', style: { marginBottom: '10px' } }, [
        el('button', { type: 'button', class: 'btn btn-tonal btn-sm', text: t(state.lang, 'tools_copy_apple_pay'), onClick: () => copyText(applePayUrl) }),
        el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: t(state.lang, 'tools_copy_sms'), onClick: () => copyText(smsUrl) }),
      ]),
      el('div', { class: 'divider' }),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'tools_paste_sms_title') }),
        smsBox,
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        text: t(state.lang, 'tools_ingest_sms'),
        onClick: async () => {
          const raw = state.smsPasteText.trim();
          if (!raw) return;
          const tx = parseCaptureUrl(`?capture=1&text=${encodeURIComponent(raw)}`, state.snapshot?.rules || [], Date.now());
          if (!tx) {
            showToast(t(state.lang, 'tools_capture_ignored'));
            return;
          }
          const saved = await ingestCapturedTransaction(tx);
          state.smsPasteText = '';
          if (saved) {
            showToast(
              t(state.lang, 'tools_captured_toast', {
                merchant: saved.normalizedMerchant || saved.rawMerchant,
                amount: formatMinor(saved.amountMinorUnits, saved.currency, { mask: false }),
              }),
            );
          }
          render();
        },
      }),
    ]),
  );

  // 2. Bank Notification Lab
  const activeTemplate = {
    merchantPrefix: state.labPrefix,
    defaultLeiCurrency: state.labLei,
    ignorePhrase: state.labIgnore,
  };
  const labPreview = BankTemplateEngine.preview(state.labSource, state.labTitle, state.labBody, activeTemplate);
  const outcomeKey =
    labPreview.outcome === 'CONFIRMED'
      ? 'lab_result_confirmed'
      : labPreview.outcome === 'REVIEW'
        ? 'lab_result_review'
        : 'lab_result_ignored';

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', text: `🧪 ${t(state.lang, 'lab_title')}` }),
      el('p', { class: 'muted small', text: t(state.lang, 'lab_subtitle') }),
      el(
        'div',
        { class: 'chip-row', style: { marginBottom: '10px' } },
        BankTemplateEngine.LAB_PRESETS.map((preset) =>
          el('button', {
            type: 'button',
            class: `chip${state.labSource === preset.sourceId && state.labBody === preset.body ? ' active' : ''}`,
            text: preset.chipLabel,
            onClick: () => {
              state.labSource = preset.sourceId;
              state.labTitle = preset.title;
              state.labBody = preset.body;
              const tpl = loadBankTemplate(preset.sourceId);
              state.labPrefix = tpl.merchantPrefix;
              state.labLei = tpl.defaultLeiCurrency;
              state.labIgnore = tpl.ignorePhrase;
              render();
            },
          }),
        ),
      ),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'lab_notif_title') }),
        el('input', {
          type: 'text',
          value: state.labTitle,
          onInput: (e) => {
            state.labTitle = e.target.value;
            render();
          },
        }),
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'lab_notif_body') }),
        el('textarea', {
          value: state.labBody,
          onInput: (e) => {
            state.labBody = e.target.value;
            render();
          },
        }),
      ]),
      el('div', { class: 'metric-box', style: { marginBottom: '10px' } }, [
        el('strong', { text: t(state.lang, outcomeKey) }),
        labPreview.decision
          ? el('div', {
              class: 'muted small',
              text: `${labPreview.decision.merchant} · ${
                labPreview.decision.money
                  ? formatMinor(labPreview.decision.money.amountMinorUnits, labPreview.decision.money.currency, { mask: false })
                  : '—'
              } · ${localizeCategory(state.lang, labPreview.category)}${labPreview.cardLast4 ? ` · •••• ${labPreview.cardLast4}` : ''}`,
            })
          : null,
      ]),
      el('div', { class: 'field-row' }, [
        el('div', { class: 'field' }, [
          el('label', { text: t(state.lang, 'lab_merchant_prefix') }),
          el('input', {
            type: 'text',
            value: state.labPrefix,
            onInput: (e) => {
              state.labPrefix = e.target.value;
            },
          }),
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: t(state.lang, 'lab_lei_currency') }),
          el(
            'select',
            {
              onChange: (e) => {
                state.labLei = e.target.value;
                render();
              },
            },
            [
              el('option', { value: '', text: t(state.lang, 'lab_lei_auto'), selected: state.labLei === '' }),
              el('option', { value: 'MDL', text: 'MDL', selected: state.labLei === 'MDL' }),
              el('option', { value: 'RON', text: 'RON', selected: state.labLei === 'RON' }),
            ],
          ),
        ]),
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'lab_ignore_phrase') }),
        el('input', {
          type: 'text',
          value: state.labIgnore,
          onInput: (e) => {
            state.labIgnore = e.target.value;
          },
        }),
      ]),
      el('div', { class: 'btn-row' }, [
        el('button', {
          type: 'button',
          class: 'btn btn-tonal btn-sm',
          text: t(state.lang, 'lab_save_rule'),
          onClick: async () => {
            await store.setSetting(
              `bank_template:${state.labSource}`,
              JSON.stringify({
                merchantPrefix: state.labPrefix.trim(),
                defaultLeiCurrency: state.labLei,
                ignorePhrase: state.labIgnore.trim(),
              }),
            );
            await reloadSnapshot();
            showToast(t(state.lang, 'lab_rule_saved'));
            render();
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: t(state.lang, 'lab_reset_rule'),
          onClick: async () => {
            state.labPrefix = '';
            state.labLei = '';
            state.labIgnore = '';
            await store.deleteSettings([`bank_template:${state.labSource}`]);
            await reloadSnapshot();
            render();
          },
        }),
      ]),
    ]),
  );

  // 3. Camera QR & mev.sfs.md Receipt Scanner
  const videoEl = el('video', { class: 'qr-video', playsinline: true, muted: true, autoplay: true, hidden: !state.cameraActive });
  const photoInput = el('input', {
    type: 'file',
    accept: 'image/*',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!('BarcodeDetector' in window)) {
        showToast(t(state.lang, 'scan_camera_unsupported'));
        return;
      }
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const bitmap = await createImageBitmap(file);
        const codes = await detector.detect(bitmap);
        if (codes.length > 0 && codes[0].rawValue) {
          state.scanInput = codes[0].rawValue;
          render();
        }
      } catch {
        showToast(t(state.lang, 'scan_camera_unsupported'));
      }
    },
  });

  const handleSaveReceipt = async () => {
    const raw = state.scanInput.trim();
    if (!raw) return;
    let parsedReceipt = null;
    let pathMeta = null;

    if (SfsReceiptSource.url(raw)) {
      const res = await SfsReceiptSource.fetch(raw);
      parsedReceipt = res.receipt;
      pathMeta = res.pathMetadata;
    } else {
      parsedReceipt = SfsReceiptParser.parse(raw);
    }

    if (parsedReceipt) {
      const merchant = parsedReceipt.merchant || 'Fiscal Receipt';
      const totalMinor = parsedReceipt.totalMinor || parsedReceipt.prefill?.amountMinor || 0;
      const cat = ReceiptCategoryEvidence.category(parsedReceipt) || 'Groceries';
      const dedupHash = `receipt:${sha256Hex(`${merchant}|${totalMinor}|${Date.now()}`)}`;
      const tx = makeTransaction({
        dedupHash,
        rawMerchant: merchant,
        normalizedMerchant: merchant,
        amountMinorUnits: -Math.abs(totalMinor),
        originalAmountMinorUnits: -Math.abs(totalMinor),
        currency: 'MDL',
        originalCurrency: 'MDL',
        category: cat,
        categorizationSource: 'RECEIPT',
        sourceApp: 'RECEIPT',
        txType: 'EXPENSE',
      });
      const bundleSettings = ReceiptBundle.encodeForSettings(dedupHash, {
        receipt: parsedReceipt,
        url: SfsReceiptSource.url(raw) || '',
      });
      const extraSettings = Object.entries(bundleSettings).map(([key, value]) => ({ key, value }));
      await store.saveTransaction(tx, [], null, extraSettings);
      await reloadSnapshot();
      state.scanInput = '';
      showToast(t(state.lang, 'scan_saved', { items: parsedReceipt.items?.length || 0 }));
      render();
      return;
    }

    if (pathMeta && pathMeta.amountMinor) {
      const tx = makeTransaction({
        rawMerchant: `SFS Receipt #${pathMeta.receiptNumber || pathMeta.fiscalId}`,
        normalizedMerchant: `SFS Receipt #${pathMeta.receiptNumber || pathMeta.fiscalId}`,
        amountMinorUnits: -Math.abs(pathMeta.amountMinor),
        originalAmountMinorUnits: -Math.abs(pathMeta.amountMinor),
        currency: 'MDL',
        originalCurrency: 'MDL',
        category: 'Groceries',
        sourceApp: 'RECEIPT',
        txType: 'EXPENSE',
        notes: SfsReceiptSource.url(raw) || '',
      });
      await store.saveTransaction(tx);
      await reloadSnapshot();
      state.scanInput = '';
      showToast(t(state.lang, 'scan_saved', { items: 0 }));
      render();
      return;
    }

    const prefill = ReceiptPrefillParser.parse(raw, false);
    if (prefill && prefill.amountMinor) {
      const tx = makeTransaction({
        rawMerchant: prefill.merchant || 'Receipt',
        normalizedMerchant: prefill.merchant || 'Receipt',
        amountMinorUnits: -Math.abs(prefill.amountMinor),
        originalAmountMinorUnits: -Math.abs(prefill.amountMinor),
        currency: prefill.currency || state.currency,
        originalCurrency: prefill.currency || state.currency,
        category: prefill.category || 'Groceries',
        sourceApp: 'RECEIPT',
        txType: 'EXPENSE',
      });
      await store.saveTransaction(tx);
      await reloadSnapshot();
      state.scanInput = '';
      showToast(t(state.lang, 'scan_saved', { items: 0 }));
      render();
    }
  };

  const startQrCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !('BarcodeDetector' in window)) {
      showToast(t(state.lang, 'scan_camera_unsupported'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      state.cameraStream = stream;
      state.cameraActive = true;
      render();
      const vid = document.querySelector('.qr-video');
      if (vid) {
        vid.srcObject = stream;
        await vid.play();
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const scanLoop = async () => {
          if (!state.cameraActive) return;
          try {
            const codes = await detector.detect(vid);
            if (codes.length > 0 && codes[0].rawValue) {
              state.scanInput = codes[0].rawValue;
              stopCamera();
              render();
              return;
            }
          } catch {
            // Keep scanning
          }
          state.cameraRaf = requestAnimationFrame(scanLoop);
        };
        state.cameraRaf = requestAnimationFrame(scanLoop);
      }
    } catch {
      stopCamera();
      showToast(t(state.lang, 'scan_camera_unsupported'));
    }
  };

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', style: { marginBottom: '8px' }, text: `📷 ${t(state.lang, 'scan_title')}` }),
      videoEl,
      photoInput,
      el('div', { class: 'btn-row', style: { marginBottom: '10px' } }, [
        el('button', {
          type: 'button',
          class: 'btn btn-tonal btn-sm',
          text: t(state.lang, state.cameraActive ? 'scan_stop_camera' : 'scan_start_camera'),
          onClick: () => {
            if (state.cameraActive) {
              stopCamera();
              render();
            } else {
              startQrCamera();
            }
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: t(state.lang, 'scan_photo'),
          onClick: () => photoInput.click(),
        }),
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'scan_link_label') }),
        el('textarea', {
          value: state.scanInput,
          placeholder: 'https://mev.sfs.md/receipt-verifier/...',
          onInput: (e) => {
            state.scanInput = e.target.value;
          },
        }),
      ]),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: t(state.lang, 'scan_parse'), onClick: handleSaveReceipt }),
    ]),
  );

  // 4. Statement Import (PDF / CSV / TSV / XLSX / OFX / QFX / QIF)
  const stmtInput = el('input', {
    type: 'file',
    accept: '.pdf,.csv,.tsv,.xlsx,.ofx,.qfx,.qif,.txt',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const doc = await StatementReaders.read(bytes, file.name);
        const mapping = StatementImport.suggest(doc.tables[0]);
        if (!mapping.defaultCurrency) mapping.defaultCurrency = state.currency;
        const preview = StatementImport.preview(doc, 0, mapping, state.snapshot);
        state.statementPreview = preview;
        state.statementFileName = file.name;
        render();
      } catch (err) {
        showToast(String(err?.message || err));
      }
    },
  });

  const stmtChildren = [
    el('h3', { class: 'section-title', text: `📄 ${t(state.lang, 'import_title')}` }),
    el('p', { class: 'muted small', text: t(state.lang, 'import_desc') }),
    stmtInput,
    el('button', {
      type: 'button',
      class: 'btn btn-tonal btn-sm',
      text: t(state.lang, 'import_choose'),
      onClick: () => stmtInput.click(),
    }),
  ];

  if (state.statementPreview) {
    const rows = state.statementPreview.rows || [];
    const proposed = rows.filter((r) => r.proposed && r.transaction);
    const dupCount = rows.filter((r) => r.duplicate || r.matched || r.alreadyImported).length;
    stmtChildren.push(
      el('div', { class: 'metric-box', style: { marginTop: '10px' } }, [
        el('div', { class: 'small', text: state.statementFileName }),
        el('strong', {
          text: t(state.lang, 'import_preview', {
            total: rows.length,
            newCount: proposed.length,
            dupCount,
          }),
        }),
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        style: { marginTop: '8px' },
        disabled: proposed.length === 0,
        text: t(state.lang, 'import_commit', { count: proposed.length }),
        onClick: async () => {
          let imported = 0;
          for (const row of proposed) {
            const id = await store.saveTransaction(row.transaction);
            await store.insertReceipt({
              eventId: row.transaction.dedupHash,
              transactionId: id,
              ingestedAt: Date.now(),
            });
            imported++;
          }
          state.statementPreview = null;
          state.statementFileName = '';
          await reloadSnapshot();
          showToast(t(state.lang, 'import_done', { count: imported }));
          render();
        },
      }),
    );
  }
  frag.appendChild(el('div', { class: 'card' }, stmtChildren));

  // 5. Encrypted Backup (KIWI-BACKUP-1 .kiwi) & CSV Export
  const backupFileInput = el('input', {
    type: 'file',
    accept: '.kiwi,.bin',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (state.backupPassword.length < 10) {
        showToast(t(state.lang, 'backup_password_short'));
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const restored = await BackupCodec.decrypt(bytes, state.backupPassword);
        await store.restore(restored);
        await reloadSnapshot();
        showToast(t(state.lang, 'backup_restored'));
        render();
      } catch (err) {
        showToast(String(err?.message || err));
      }
    },
  });

  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', text: `🔐 ${t(state.lang, 'backup_title')}` }),
      el('p', { class: 'muted small', text: t(state.lang, 'backup_desc') }),
      backupFileInput,
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'backup_password') }),
        el('input', {
          type: 'password',
          value: state.backupPassword,
          autocomplete: 'new-password',
          onInput: (e) => {
            state.backupPassword = e.target.value;
          },
        }),
      ]),
      el('div', { class: 'btn-row' }, [
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: t(state.lang, 'backup_export'),
          onClick: async () => {
            if (state.backupPassword.length < 10) {
              showToast(t(state.lang, 'backup_password_short'));
              return;
            }
            const encrypted = await BackupCodec.encrypt(state.snapshot, state.backupPassword);
            downloadBlob(new Blob([encrypted], { type: 'application/octet-stream' }), `kiwi-backup-${dateStrFromMs(Date.now())}.kiwi`);
            showToast(t(state.lang, 'backup_exported'));
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-tonal btn-sm',
          text: t(state.lang, 'backup_import'),
          onClick: () => {
            if (state.backupPassword.length < 10) {
              showToast(t(state.lang, 'backup_password_short'));
              return;
            }
            backupFileInput.click();
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: t(state.lang, 'backup_csv'),
          onClick: () => {
            const csv = CsvExport.render(state.snapshot);
            downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `kiwi-ledger-${dateStrFromMs(Date.now())}.csv`);
          },
        }),
      ]),
    ]),
  );

  // 6. Native iOS .ipa & Updates + Theme / Language / Currency
  frag.appendChild(
    el('div', { class: 'card' }, [
      el('h3', { class: 'section-title', text: `📱 ${t(state.lang, 'native_title')}` }),
      el('p', { class: 'muted small', text: t(state.lang, 'native_desc') }),
      el('div', { class: 'btn-row', style: { marginBottom: '14px' } }, [
        el('a', {
          class: 'btn btn-primary btn-sm',
          href: `sidestore://source?url=${encodeURIComponent(ALTSTORE_SOURCE_URL)}`,
          text: t(state.lang, 'native_sidestore'),
        }),
        el('a', {
          class: 'btn btn-tonal btn-sm',
          href: `altstore://source?url=${encodeURIComponent(ALTSTORE_SOURCE_URL)}`,
          text: t(state.lang, 'native_altstore'),
        }),
        el('a', {
          class: 'btn btn-secondary btn-sm',
          href: IOS_RELEASE_URL,
          target: '_blank',
          rel: 'noopener noreferrer',
          text: t(state.lang, 'native_ipa'),
        }),
      ]),
      el('div', { class: 'divider' }),
      el('div', { class: 'field' }, [
        el('label', { text: t(state.lang, 'settings_theme') }),
        el(
          'div',
          { class: 'chip-row' },
          ['system', 'light', 'black'].map((mode) =>
            el('button', {
              type: 'button',
              class: `chip${state.theme === mode ? ' active' : ''}`,
              text: t(state.lang, `theme_${mode}`),
              onClick: async () => {
                state.theme = mode;
                applyThemeAndLang();
                await store.setSetting('theme', mode);
                await reloadSnapshot();
                render();
              },
            }),
          ),
        ),
      ]),
      el('div', { class: 'field-row' }, [
        el('div', { class: 'field' }, [
          el('label', { text: t(state.lang, 'settings_language') }),
          el(
            'select',
            {
              onChange: async (e) => {
                state.lang = normalizeLang(e.target.value);
                applyThemeAndLang();
                await store.setSetting('lang', state.lang);
                await reloadSnapshot();
                render();
              },
            },
            SUPPORTED_LANGS.map((code) =>
              el('option', { value: code, text: code.toUpperCase(), selected: state.lang === code }),
            ),
          ),
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: t(state.lang, 'settings_currency') }),
          el(
            'select',
            {
              onChange: async (e) => {
                state.currency = e.target.value;
                await store.setSetting('currency', state.currency);
                await reloadSnapshot();
                render();
              },
            },
            CURRENCIES.map((c) => el('option', { value: c, text: c, selected: state.currency === c })),
          ),
        ]),
      ]),
      el('div', { class: 'muted small', style: { marginTop: '8px' }, text: `Kiwi Finance 9.2.0 · ${t(state.lang, 'app_motto')}` }),
    ]),
  );

  return frag;
}

/* ============================================================================
 * Main Render & Bottom Nav
 * ========================================================================== */

function render() {
  const app = document.getElementById('app');
  if (!app || !state.snapshot) return;

  const stats = computeMonthStats();
  if (state.tab !== 'tools' && state.cameraActive) stopCamera();

  const topbar = el('header', { class: 'topbar' }, [
    el('div', { class: 'topbar-brand' }, [
      el('h1', { class: 'topbar-title', text: t(state.lang, 'app_name') }),
    ]),
    el('div', { class: 'topbar-actions' }, [
      el('button', {
        type: 'button',
        class: 'icon-btn',
        text: '+ ' + t(state.lang, 'quick_add'),
        onClick: () => openTransactionModal(null),
      }),
    ]),
  ]);

  let content;
  if (state.tab === 'home') content = renderHome(stats);
  else if (state.tab === 'journal') content = renderJournal();
  else if (state.tab === 'review') content = renderReview(stats);
  else if (state.tab === 'plan') content = renderPlan(stats);
  else content = renderTools();

  const navItems = [
    { id: 'home', icon: '🏠', label: t(state.lang, 'nav_home') },
    { id: 'journal', icon: '📒', label: t(state.lang, 'nav_journal') },
    { id: 'review', icon: '✨', label: t(state.lang, 'nav_review'), badge: stats.reviewQueue.length },
    { id: 'plan', icon: '📊', label: t(state.lang, 'nav_plan') },
    { id: 'tools', icon: '🧰', label: t(state.lang, 'nav_tools') },
  ];

  const bottomNav = el('nav', { class: 'bottom-nav', 'aria-label': 'Main navigation' }, [
    el(
      'div',
      { class: 'bottom-nav-inner' },
      navItems.map((item) =>
        el(
          'button',
          {
            type: 'button',
            class: `nav-item${state.tab === item.id ? ' active' : ''}`,
            onClick: () => {
              state.tab = item.id;
              render();
            },
          },
          [
            el('span', { class: 'nav-icon', text: item.icon }),
            el('span', { text: item.label }),
            item.badge > 0 ? el('span', { class: 'nav-badge', text: String(item.badge) }) : null,
          ],
        ),
      ),
    ),
  ]);

  app.replaceChildren(topbar, content, bottomNav);
}

/* ============================================================================
 * Service Worker Registration & Update Prompt
 * ========================================================================== */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      const showUpdate = (worker) => {
        const banner = document.getElementById('sw-update-banner');
        if (!banner || !worker) return;
        banner.replaceChildren(
          el('span', { text: t(state.lang, 'sw_update_ready') }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: t(state.lang, 'sw_update_btn'),
            onClick: () => worker.postMessage({ type: 'SKIP_WAITING' }),
          }),
        );
        banner.hidden = false;
      };
      if (reg.waiting) showUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdate(installing);
          }
        });
      });
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
    } catch {
      // SW registration may fail on file:// or private browsing
    }
  });
}

/* ============================================================================
 * Bootstrap
 * ========================================================================== */

async function bootstrap() {
  await store.open();
  await reloadSnapshot();
  await handleStartupUrl();
  render();
  registerServiceWorker();
}

bootstrap();
