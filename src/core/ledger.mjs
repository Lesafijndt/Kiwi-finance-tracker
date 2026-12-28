// Kiwi Finance 9.2.0 — Core Ledger, Validation, Planning, SavingsMode, RecurringExpenses,
// Subscription Radar, KiwiAccounts, and KiwiIndexedDbStore (kiwi_ledger_v6).

import { CategoryEngine } from './categorize.mjs';

const CURRENCIES = new Set(['MDL', 'EUR', 'USD', 'RON', 'GBP']);
const TYPES = new Set(['EXPENSE', 'INCOME', 'TRANSFER', 'REFUND']);
const CAPTURE_STATES = new Set(['CONFIRMED', 'REVIEW', 'IGNORED']);
const RECURRENCES = new Set(['ONCE', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const MAX_MONEY = 9_000_000_000_000;
const MAX_ID = 1_000_000_000_000;
const MAX_TIMESTAMP = 32_503_680_000_000;

function req(cond, msg) {
  if (!cond) throw new Error(msg);
}

function parseIsoDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new Error(`Invalid date: ${str}`);
  }
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date: ${str}`);
  }
  return { y, m, d, utcMs: dt.getTime() };
}

function formatIsoDate(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addDaysIso(dateStr, days) {
  const { utcMs } = parseIsoDate(dateStr);
  const dt = new Date(utcMs + days * 86_400_000);
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addMonthsClamped(dateStr, months) {
  const { y, m, d } = parseIsoDate(dateStr);
  const totalMonths = y * 12 + (m - 1) + months;
  const ny = Math.floor(totalMonths / 12);
  const nm = (totalMonths % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return formatIsoDate(ny, nm, nd);
}

function daysBetweenIso(aStr, bStr) {
  const a = parseIsoDate(aStr);
  const b = parseIsoDate(bStr);
  return Math.round((b.utcMs - a.utcMs) / 86_400_000);
}

export function dateStrFromMs(ms) {
  const d = new Date(ms);
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export const Planning = {
  period(year, month) {
    const start = Date.UTC(year, month - 1, 1);
    const endExclusive = Date.UTC(year, month, 1);
    return { year, month, start, endExclusive, contains: (ts) => ts >= start && ts < endExclusive };
  },

  occursOn(bill, dateStr) {
    const first = parseIsoDate(bill.firstDue);
    const target = parseIsoDate(dateStr);
    if (target.utcMs < first.utcMs) return false;
    switch (bill.recurrence) {
      case 'ONCE':
        return dateStr === bill.firstDue;
      case 'WEEKLY':
        return daysBetweenIso(bill.firstDue, dateStr) % 7 === 0;
      case 'MONTHLY': {
        const monthsDiff = (target.y - first.y) * 12 + (target.m - first.m);
        return dateStr === addMonthsClamped(bill.firstDue, monthsDiff);
      }
      case 'YEARLY': {
        const yearsDiff = target.y - first.y;
        return dateStr === addMonthsClamped(bill.firstDue, yearsDiff * 12);
      }
      default:
        return false;
    }
  },

  occurrences(bills, fromStr, throughStr) {
    const span = daysBetweenIso(fromStr, throughStr);
    req(span >= 0 && span <= 3660, 'Invalid date range');
    const out = [];
    for (const bill of bills) {
      if (!bill.active) continue;
      for (let offset = 0; offset <= span; offset++) {
        const day = addDaysIso(fromStr, offset);
        if (this.occursOn(bill, day)) {
          out.push({ bill, date: day });
        }
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  },

  unpaid(occurrences, payments, transactions) {
    const validIds = new Set(
      transactions.filter((t) => TransactionAccounting.countable(t) && t.txType === 'EXPENSE').map((t) => t.id),
    );
    const paidKeys = new Set(
      payments.filter((p) => validIds.has(p.transactionId)).map((p) => `${p.billId}|${p.dueDate}`),
    );
    return occurrences.filter((occ) => !paidKeys.has(`${occ.bill.id}|${occ.date}`));
  },

  remainingBudget(budget, spent) {
    return budget - spent;
  },

  safeDaily(budget, spent, upcoming, todayStr) {
    const { y, m, d } = parseIsoDate(todayStr);
    const remainingDays = daysInMonth(y, m) - d + 1;
    const left = Math.max(0, this.remainingBudget(budget, spent) - upcoming);
    return Math.trunc(left / remainingDays);
  },

  constrainedRemaining(balanceSet, balance, limitSet, limitRemaining) {
    if ((balanceSet && balance == null) || (limitSet && limitRemaining == null)) return null;
    const vals = [];
    if (balanceSet) vals.push(balance);
    if (limitSet) vals.push(limitRemaining);
    return vals.length === 0 ? null : Math.min(...vals);
  },
};

export const LedgerValidation = {
  currencies: CURRENCIES,
  types: TYPES,
  MAX_MONEY,
  MAX_TIMESTAMP,

  transaction(tx) {
    req(
      Number.isInteger(tx.id) && tx.id >= 0 && tx.id <= MAX_ID && typeof tx.dedupHash === 'string' && tx.dedupHash.trim().length > 0,
      'Invalid transaction identity',
    );
    req(
      Number.isInteger(tx.timestampMs) && tx.timestampMs >= 0 && tx.timestampMs <= MAX_TIMESTAMP && Number.isInteger(tx.deletedAt) && tx.deletedAt >= 0,
      'Invalid transaction date',
    );
    req(CURRENCIES.has(tx.currency) && CURRENCIES.has(tx.originalCurrency), 'Unsupported currency');
    req(TYPES.has(tx.txType) && CAPTURE_STATES.has(tx.captureState), 'Invalid transaction type or status');
    req(
      Number.isInteger(tx.amountMinorUnits) &&
        tx.amountMinorUnits >= -MAX_MONEY &&
        tx.amountMinorUnits <= MAX_MONEY &&
        Number.isInteger(tx.originalAmountMinorUnits) &&
        tx.originalAmountMinorUnits >= -MAX_MONEY &&
        tx.originalAmountMinorUnits <= MAX_MONEY,
      'Amount is too large',
    );
    req(tx.captureState !== 'CONFIRMED' || tx.amountMinorUnits !== 0, 'Enter a nonzero amount');
    req(
      tx.amountMinorUnits === 0 || (tx.amountMinorUnits > 0) === (tx.txType === 'INCOME' || tx.txType === 'REFUND'),
      'Amount direction does not match type',
    );
    req(
      typeof tx.normalizedMerchant === 'string' &&
        tx.normalizedMerchant.trim().length > 0 &&
        typeof tx.category === 'string' &&
        tx.category.trim().length > 0,
      'Merchant and category are required',
    );
    req(
      (tx.notes || '').length <= 4000 &&
        (tx.rawMerchant || '').length <= 2000 &&
        (tx.normalizedMerchant || '').length <= 2000,
      'Text is too long',
    );
    req(tx.refundOf == null || tx.txType === 'REFUND', 'Only refunds can link to purchases');
  },

  allocations(tx, parts) {
    const cats = new Set(parts.map((p) => p.category));
    req(parts.length <= 30 && cats.size === parts.length, 'Split categories must be unique');
    if (parts.length === 0) return;
    req(tx.txType === 'EXPENSE' || tx.txType === 'REFUND', 'Only expenses and refunds can be split');
    let sum = 0n;
    for (const p of parts) {
      req(typeof p.category === 'string' && p.category.trim().length > 0 && Number.isInteger(p.amountMinor) && p.amountMinor >= 1 && p.amountMinor <= MAX_MONEY, 'Invalid split amount');
      sum += BigInt(p.amountMinor);
    }
    req(sum === BigInt(Math.abs(tx.amountMinorUnits)), 'Splits must add up exactly to the transaction amount');
  },

  bill(bill) {
    req(
      typeof bill.id === 'string' && bill.id.trim().length > 0 &&
      typeof bill.title === 'string' && bill.title.trim().length > 0 && bill.title.length <= 200,
      'Enter a bill name',
    );
    req(
      Number.isInteger(bill.amountMinor) && bill.amountMinor >= 1 && bill.amountMinor <= MAX_MONEY &&
      CURRENCIES.has(bill.currency) && typeof bill.category === 'string' && bill.category.trim().length > 0,
      'Invalid bill amount or currency',
    );
    req(RECURRENCES.has(bill.recurrence), 'Invalid recurrence');
    const parsed = parseIsoDate(bill.firstDue);
    req(parsed.y >= 1970 && parsed.y <= 2100, 'Bill date must be between 1970 and 2100');
  },

  snapshot(s) {
    req(
      s &&
      Array.isArray(s.transactions) && s.transactions.length <= 100_000 &&
      Array.isArray(s.receipts) && s.receipts.length <= 300_000 &&
      Array.isArray(s.allocations) && s.allocations.length <= 300_000,
      'Backup is too large',
    );
    const unique = (arr) => req(new Set(arr).size === arr.length, 'Duplicate record identity in backup');
    unique(s.transactions.map((t) => t.id));
    unique(s.transactions.map((t) => t.dedupHash));
    unique(s.receipts.map((r) => r.eventId));
    unique(s.rules.map((r) => r.normalizedMerchant));
    unique(s.allocations.map((a) => `${a.transactionId}|${a.category}`));
    unique(s.settings.map((x) => x.key));
    unique(s.budgets.map((b) => `${b.currency}|${b.category}`));
    unique(s.bills.map((b) => b.id));
    unique(s.payments.map((p) => `${p.billId}|${p.dueDate}`));

    const txs = new Map(s.transactions.map((t) => [t.id, t]));
    const partsByTx = new Map();
    for (const a of s.allocations) {
      if (!partsByTx.has(a.transactionId)) partsByTx.set(a.transactionId, []);
      partsByTx.get(a.transactionId).push(a);
    }
    for (const tx of s.transactions) {
      req(tx.id > 0, 'Invalid transaction identity');
      this.transaction(tx);
      this.allocations(tx, partsByTx.get(tx.id) || []);
      if (tx.refundOf != null) {
        const orig = txs.get(tx.refundOf);
        req(orig && orig.txType === 'EXPENSE' && orig.currency === tx.currency && orig.id !== tx.id, 'Refund purchase is missing or incompatible');
      }
    }
    req(s.allocations.every((a) => txs.has(a.transactionId)), 'Split has no transaction');
    req(
      s.receipts.every((r) => typeof r.eventId === 'string' && r.eventId.trim().length > 0 && Number.isInteger(r.transactionId) && r.transactionId >= 1 && r.transactionId <= MAX_ID),
      'Invalid capture receipt',
    );
    const validCats = new Set(CategoryEngine.categories);
    req(s.rules.every((r) => typeof r.normalizedMerchant === 'string' && r.normalizedMerchant.trim().length > 0 && validCats.has(r.targetCategory)), 'Invalid merchant rule');
    req(s.settings.length <= 100_000, 'Backup is too large');
    req(s.settings.every((x) => typeof x.key === 'string' && x.key.length <= 100 && typeof x.value === 'string' && x.value.length <= 4000), 'Invalid setting');
    req(s.settings.some((x) => x.key === 'initialized' && x.value === '1'), 'Backup settings are incomplete');
    for (const x of s.settings) {
      if (x.key.startsWith('budget:')) {
        const ccy = x.key.slice(7);
        const val = Number(x.value);
        req(CURRENCIES.has(ccy) && /^\d+$/.test(x.value) && val >= 0 && val <= MAX_MONEY, 'Invalid budget');
      }
    }
    req(
      s.budgets.every((b) => CURRENCIES.has(b.currency) && validCats.has(b.category) && Number.isInteger(b.amountMinor) && b.amountMinor >= 1 && b.amountMinor <= MAX_MONEY),
      'Invalid category budget',
    );
    for (const b of s.bills) this.bill(b);
    const billsById = new Map(s.bills.map((b) => [b.id, b]));
    for (const p of s.payments) {
      const b = billsById.get(p.billId);
      const tx = txs.get(p.transactionId);
      req(b && tx && tx.txType === 'EXPENSE' && tx.currency === b.currency, 'Bill payment is missing or incompatible');
      req(Planning.occursOn(b, p.dueDate), 'Invalid bill payment date');
    }
    unique(s.payments.map((p) => p.transactionId));
  },
};

export const TransactionAccounting = {
  countable(tx) {
    return tx.captureState === 'CONFIRMED' && !tx.isSimulated && tx.deletedAt === 0;
  },
  outflows(transactions, currency, includeTransfers = false) {
    return transactions.filter(
      (tx) =>
        this.countable(tx) &&
        tx.currency === currency &&
        tx.amountMinorUnits < 0 &&
        (tx.txType === 'EXPENSE' || (includeTransfers && tx.txType === 'TRANSFER')),
    );
  },
  amount(tx, currency, display = null) {
    if (tx.currency === currency) return tx.amountMinorUnits;
    return display ? display.amount(tx) : null;
  },
  countsAsIncome(tx) {
    return this.countable(tx) && tx.amountMinorUnits > 0 && tx.txType === 'INCOME';
  },
  affectsSpending(tx, includeTransfers = false) {
    return (
      this.countable(tx) &&
      (tx.txType === 'REFUND' ||
        (tx.amountMinorUnits < 0 && (tx.txType === 'EXPENSE' || (includeTransfers && tx.txType === 'TRANSFER'))))
    );
  },
  income(transactions, currency, display = null) {
    let total = 0;
    for (const tx of transactions) {
      if (this.countsAsIncome(tx)) {
        const amt = this.amount(tx, currency, display);
        if (amt != null) total += amt;
      }
    }
    return total;
  },
  netSpend(transactions, currency, includeTransfers = false, display = null) {
    let total = 0;
    for (const tx of transactions) {
      if (this.affectsSpending(tx, includeTransfers)) {
        const amt = this.amount(tx, currency, display);
        if (amt != null) total += -amt;
      }
    }
    return total;
  },
  prorate(total, weights) {
    req(total >= 0 && weights.length > 0 && weights.every(([, w]) => w > 0), 'Invalid prorate weights');
    const sum = weights.reduce((acc, [, w]) => acc + BigInt(w), 0n);
    const totalBig = BigInt(total);
    const shares = weights.map(([name, amount]) => {
      const prod = totalBig * BigInt(amount);
      return { name, whole: Number(prod / sum), rem: prod % sum };
    });
    const result = Object.fromEntries(shares.map((s) => [s.name, s.whole]));
    let remaining = total - shares.reduce((acc, s) => acc + s.whole, 0);
    const sorted = [...shares].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.name.localeCompare(b.name)));
    for (const s of sorted) {
      if (remaining > 0) {
        result[s.name] += 1;
        remaining--;
      }
    }
    return result;
  },
  inheritedRefundCategory(original, allocations, refundAmount) {
    const parts = allocations.filter((a) => a.transactionId === original.id);
    const amounts =
      parts.length > 0
        ? this.prorate(Math.abs(refundAmount), parts.map((a) => [a.category, a.amountMinor]))
        : { [original.category]: Math.abs(refundAmount) };
    return {
      category: original.category,
      amounts,
      needsReview: parts.length === 0 && original.categoryNeedsReview,
      inheritedFrom: original.id,
    };
  },
  categoryResolution(tx, allRows, allocations) {
    return new CategoryResolver(allRows, allocations).resolve(tx);
  },
  categoryTotals(periodRows, allRows, allocations, currency, includeTransfers = false, display = null) {
    const result = {};
    const resolver = new CategoryResolver(allRows, allocations);
    for (const tx of periodRows) {
      if (!this.countable(tx)) continue;
      if (this.amount(tx, currency, display) == null) continue;
      const relevant =
        tx.txType === 'EXPENSE' ||
        tx.txType === 'REFUND' ||
        (includeTransfers && tx.txType === 'TRANSFER' && tx.amountMinorUnits < 0);
      if (!relevant) continue;
      const resolved = resolver.resolve(tx);
      const parts = display ? display.categoryParts(tx, resolved) : resolved.amounts;
      const sign = tx.txType === 'REFUND' ? -1 : 1;
      for (const [cat, amt] of Object.entries(parts)) {
        result[cat] = (result[cat] || 0) + amt * sign;
      }
    }
    return result;
  },
};

export class CategoryResolver {
  constructor(allRows = [], allocations = []) {
    this._originals = new Map(allRows.map((r) => [r.id, r]));
    this._splits = new Map();
    for (const a of allocations) {
      if (!this._splits.has(a.transactionId)) this._splits.set(a.transactionId, []);
      this._splits.get(a.transactionId).push(a);
    }
  }

  resolve(tx) {
    const direct = this._splits.get(tx.id) || [];
    if (direct.length > 0) {
      return {
        category: tx.category,
        amounts: Object.fromEntries(direct.map((a) => [a.category, a.amountMinor])),
        needsReview: false,
        inheritedFrom: null,
      };
    }
    if (tx.txType === 'REFUND' && tx.refundOf != null) {
      const orig = this._originals.get(tx.refundOf);
      if (orig && orig.txType === 'EXPENSE' && orig.currency === tx.currency) {
        return TransactionAccounting.inheritedRefundCategory(orig, this._splits.get(orig.id) || [], tx.amountMinorUnits);
      }
    }
    return {
      category: tx.category,
      amounts: { [tx.category]: Math.abs(tx.amountMinorUnits) },
      needsReview: !!tx.categoryNeedsReview,
      inheritedFrom: null,
    };
  }
}

export class DisplayCurrency {
  constructor(code = 'MDL', ratesToMdl = null) {
    this.code = CURRENCIES.has(code) ? code : 'MDL';
    // Fallback approximate rates to MDL when offline
    this.ratesToMdl = ratesToMdl || { MDL: 1, EUR: 19.5, USD: 18.0, RON: 3.92, GBP: 22.8 };
  }

  convert(minor, fromCurrency) {
    if (fromCurrency === this.code) return minor;
    const fromRate = this.ratesToMdl[fromCurrency];
    const toRate = this.ratesToMdl[this.code];
    if (!fromRate || !toRate) return null;
    return Math.round((minor * fromRate) / toRate);
  }

  amount(tx) {
    return this.convert(tx.amountMinorUnits, tx.currency);
  }

  categoryParts(tx, resolved) {
    if (tx.currency === this.code) return resolved.amounts;
    const converted = this.convert(Math.abs(tx.amountMinorUnits), tx.currency);
    if (converted == null) return resolved.amounts;
    const weights = Object.entries(resolved.amounts).filter(([, v]) => v > 0);
    if (weights.length === 0) return {};
    return TransactionAccounting.prorate(converted, weights);
  }
}

export const SavingsOptions = {
  key(currency) {
    return `savings:${currency}`;
  },
  encode(opts) {
    return `${opts.targetMinor}|${Boolean(opts.notify)}`;
  },
  decode(value) {
    if (typeof value !== 'string') return null;
    const parts = value.split('|');
    if (parts.length !== 2) return null;
    const targetMinor = Number(parts[0]);
    if (!/^\d+$/.test(parts[0]) || targetMinor < 1 || targetMinor > MAX_MONEY) return null;
    if (parts[1] !== 'true' && parts[1] !== 'false') return null;
    return { targetMinor, notify: parts[1] === 'true' };
  },
};

export const SavingsMode = {
  headroom(balanceSet, balance, limitSet, limitRemaining, targetMinor) {
    return Planning.constrainedRemaining(
      balanceSet,
      balance,
      limitSet,
      limitRemaining == null ? null : balanceSet ? limitRemaining + targetMinor : limitRemaining,
    );
  },

  linkedBillTransactions(occurrences, payments) {
    const scheduled = new Set(occurrences.map((o) => `${o.bill.id}|${o.date}`));
    return new Set(payments.filter((p) => scheduled.has(`${p.billId}|${p.dueDate}`)).map((p) => p.transactionId));
  },

  dailyAllowance(available, reservedBills, targetMinor, todayStr) {
    if (available == null || reservedBills == null) return null;
    const { y, m, d } = parseIsoDate(todayStr);
    const remainingDays = daysInMonth(y, m) - d + 1;
    return Math.trunc(Math.max(0, available - reservedBills - targetMinor) / remainingDays);
  },

  dailyStatus(available, reservedBills, targetMinor, todayStr, spentToday, goalAvailable = available) {
    if (available == null || reservedBills == null || spentToday == null || goalAvailable == null) return null;
    const spent = Math.max(0, spentToday);
    const startAllowance = this.dailyAllowance(available + spent, reservedBills, targetMinor, todayStr);
    if (startAllowance == null) return null;
    return {
      remainingToday: Math.max(0, startAllowance - spent),
      overToday: spent > startAllowance,
      goalAtRisk: goalAvailable - reservedBills < targetMinor,
    };
  },

  spentToday(rows, display, todayStr, includeTransfers = false, excludedIds = new Set()) {
    const { utcMs: start } = parseIsoDate(todayStr);
    const end = start + 86_400_000;
    const spending = rows.filter(
      (tx) =>
        !excludedIds.has(tx.id) &&
        tx.timestampMs >= start &&
        tx.timestampMs < end &&
        TransactionAccounting.affectsSpending(tx, includeTransfers),
    );
    if (spending.some((tx) => display.amount(tx) == null)) return null;
    return Math.max(0, TransactionAccounting.netSpend(spending, display.code, includeTransfers, display));
  },
};

function displayMerchantOf(tx) {
  const unknown = 'unidentified transaction';
  const norm = (tx.normalizedMerchant || '').trim();
  if (norm && norm.toLowerCase() !== unknown) return norm;
  const raw = (tx.rawMerchant || '').trim();
  if (raw && raw.toLowerCase() !== unknown) return raw;
  return null;
}

export function recurringExpenses(rows, bills, currency, todayStr) {
  const { utcMs: todayMs } = parseIsoDate(todayStr);
  const tomorrowMs = todayMs + 86_400_000;
  const refunded = new Set(
    rows.filter((t) => TransactionAccounting.countable(t) && t.txType === 'REFUND' && t.refundOf != null).map((t) => t.refundOf),
  );
  const groups = new Map();
  for (const tx of rows) {
    if (
      !TransactionAccounting.countable(tx) ||
      tx.currency !== currency ||
      tx.txType !== 'EXPENSE' ||
      tx.amountMinorUnits >= 0 ||
      refunded.has(tx.id) ||
      tx.categoryNeedsReview ||
      tx.timestampMs >= tomorrowMs
    ) continue;
    const key = CategoryEngine.identity(displayMerchantOf(tx) || '');
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tx);
  }
  const results = [];
  for (const [key, all] of groups.entries()) {
    if (bills.some((b) => b.active && b.currency === currency && CategoryEngine.identity(b.title) === key)) continue;
    const seen = new Set();
    const deduped = [];
    for (const tx of [...all].sort((a, b) => a.timestampMs - b.timestampMs)) {
      const id = (tx.dedupHash || '').trim() || `id:${tx.id}`;
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(tx);
      }
    }
    const charges = deduped.slice(-6);
    if (charges.length < 3 || new Set(charges.map((c) => c.category)).size !== 1) continue;
    const dates = charges.map((c) => dateStrFromMs(c.timestampMs));
    const gaps = [];
    for (let i = 1; i < dates.length; i++) {
      gaps.push(daysBetweenIso(dates[i - 1], dates[i]));
    }
    let recurrence = null;
    if (gaps.every((g) => g >= 6 && g <= 8)) {
      recurrence = 'WEEKLY';
    } else if (
      gaps.every((g) => g >= 26 && g <= 33) &&
      dates.slice(1).every((b, idx) => {
        const a = dates[idx];
        return b === addMonthsClamped(a, 1) || Math.abs(parseIsoDate(b).d - parseIsoDate(a).d) <= 3;
      })
    ) {
      recurrence = 'MONTHLY';
    } else {
      continue;
    }
    const amounts = charges.map((c) => -c.amountMinorUnits);
    const minAmt = Math.min(...amounts);
    const maxAmt = Math.max(...amounts);
    if (maxAmt - minAmt > Math.trunc(minAmt / 4)) continue;
    const anchorDay = Math.max(...dates.map((d) => parseIsoDate(d).d));
    const lastDate = dates[dates.length - 1];
    let nextDate;
    if (recurrence === 'WEEKLY') {
      nextDate = addDaysIso(lastDate, 7);
    } else {
      const ld = parseIsoDate(lastDate);
      const nmTotal = ld.y * 12 + (ld.m - 1) + 1;
      const ny = Math.floor(nmTotal / 12);
      const nm = (nmTotal % 12) + 1;
      nextDate = formatIsoDate(ny, nm, Math.min(anchorDay, daysInMonth(ny, nm)));
    }
    if (daysBetweenIso(todayStr, nextDate) < 0) continue;
    const last = charges[charges.length - 1];
    results.push({
      merchant: displayMerchantOf(last),
      category: last.category,
      currency,
      latestAmount: amounts[amounts.length - 1],
      amountChange: amounts[amounts.length - 1] - amounts[amounts.length - 2],
      nextDate,
      recurrence,
      count: charges.length,
    });
  }
  return results.sort((a, b) => a.nextDate.localeCompare(b.nextDate));
}

export const RecurringExpenses = {
  detect: recurringExpenses,
};

export function subscriptionRadarKey(expense) {
  return `${CategoryEngine.identity(expense.merchant)}|${expense.currency}|${expense.nextDate}|${expense.latestAmount}`;
}

export function subscriptionRadarAlerts(recurring, bills, todayStr, dismissedKeys = new Set()) {
  const dismissed = dismissedKeys instanceof Set ? dismissedKeys : new Set(dismissedKeys);
  const tracked = new Set(
    bills.filter((b) => b.active).map((b) => `${CategoryEngine.identity(b.title)}|${b.currency}`),
  );
  const out = [];
  for (const exp of recurring) {
    const id = CategoryEngine.identity(exp.merchant);
    if (tracked.has(`${id}|${exp.currency}`)) continue;
    const key = subscriptionRadarKey(exp);
    if (dismissed.has(key)) continue;
    const daysUntilDue = daysBetweenIso(todayStr, exp.nextDate);
    const isPriceHike = exp.amountChange > 0;
    const soon = daysUntilDue >= 0 && daysUntilDue <= 3;
    if (!isPriceHike && !soon) continue;
    out.push({ key, expense: exp, isPriceHike, daysUntilDue });
  }
  return out.sort((a, b) => {
    if (a.isPriceHike !== b.isPriceHike) return a.isPriceHike ? -1 : 1;
    return a.daysUntilDue - b.daysUntilDue;
  });
}

export function resolveKiwiMood({ captureCount = 0, hasTransactions = false, budgetProgress = null, overLimitOrDaily = false } = {}) {
  if (overLimitOrDaily) return 'RUFFLED';
  if (captureCount > 0) return 'SNIFFING';
  if (!hasTransactions) return 'SLEEPY';
  if (budgetProgress != null && budgetProgress <= 0.5) return 'PARTY';
  return 'PROUD';
}

// Explicit accounts + automatic grouping by cardLast4 and Cash
export const KiwiAccounts = {
  ACCOUNT_PREFIX: 'account:',

  validId(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
  },

  encodeAccount(acc) {
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(acc.name)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    return ['1', acc.id, b64, acc.kind, acc.currency, acc.balanceMinor, acc.anchorMs ?? 0, acc.cardLast4 ?? ''].join('|');
  },

  decodeAccount(value) {
    if (typeof value !== 'string') return null;
    const p = value.split('|');
    if (p.length !== 8 || p[0] !== '1') return null;
    if (!this.validId(p[1]) || !['BANK', 'CASH', 'CREDIT'].includes(p[3]) || !CURRENCIES.has(p[4])) return null;
    const balanceMinor = Number(p[5]);
    const anchorMs = Number(p[6]);
    if (!Number.isInteger(balanceMinor) || !Number.isInteger(anchorMs)) return null;
    try {
      const padded = p[2].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((p[2].length + 3) % 4);
      const bin = atob(padded);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const name = new TextDecoder().decode(bytes);
      return { id: p[1], name, kind: p[3], currency: p[4], balanceMinor, anchorMs, cardLast4: p[7] };
    } catch {
      return null;
    }
  },

  accounts(settingsMap) {
    const entries = settingsMap instanceof Map ? [...settingsMap.entries()] : Object.entries(settingsMap || {});
    return entries
      .filter(([k]) => k.startsWith(this.ACCOUNT_PREFIX))
      .map(([k, v]) => {
        const acc = this.decodeAccount(v);
        return acc && `${this.ACCOUNT_PREFIX}${acc.id}` === k ? acc : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  },

  /** Groups countable transactions by cardLast4 (4 digits) plus Cash / Other buckets. */
  summaryByCardAndCash(rows) {
    const buckets = new Map();
    const getBucket = (key, label, kind, cardLast4) => {
      if (!buckets.has(key)) {
        buckets.set(key, { key, label, kind, cardLast4, count: 0, totalsByCurrency: {} });
      }
      return buckets.get(key);
    };
    for (const tx of rows) {
      if (!TransactionAccounting.countable(tx)) continue;
      let bucket;
      if (tx.cardLast4 && /^\d{4}$/.test(tx.cardLast4)) {
        bucket = getBucket(`card:${tx.cardLast4}`, `•••• ${tx.cardLast4}`, 'BANK', tx.cardLast4);
      } else if (tx.sourceApp === 'CASH') {
        bucket = getBucket('cash', 'Cash', 'CASH', '');
      } else {
        bucket = getBucket('unassigned', 'Unassigned', 'BANK', '');
      }
      bucket.count++;
      bucket.totalsByCurrency[tx.currency] = (bucket.totalsByCurrency[tx.currency] || 0) + tx.amountMinorUnits;
    }
    return [...buckets.values()].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'CASH' ? 1 : -1;
      return b.count - a.count;
    });
  },
};

export function createEmptySnapshot() {
  return {
    transactions: [],
    receipts: [],
    rules: [],
    allocations: [],
    settings: [{ key: 'initialized', value: '1' }],
    budgets: [],
    bills: [],
    payments: [],
  };
}

export function makeTransaction(overrides = {}) {
  const amount = overrides.amountMinorUnits ?? -100;
  const currency = overrides.currency ?? 'MDL';
  const rawMerchant = overrides.rawMerchant ?? 'Unidentified transaction';
  return {
    id: overrides.id ?? 0,
    dedupHash: overrides.dedupHash ?? `manual:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`,
    timestampMs: overrides.timestampMs ?? Date.now(),
    rawMerchant,
    normalizedMerchant: overrides.normalizedMerchant ?? rawMerchant,
    amountMinorUnits: amount,
    originalAmountMinorUnits: overrides.originalAmountMinorUnits ?? amount,
    currency,
    originalCurrency: overrides.originalCurrency ?? currency,
    cardLast4: overrides.cardLast4 ?? null,
    category: overrides.category ?? 'Other',
    categorizationSource: overrides.categorizationSource ?? 'MANUAL',
    encryptedMetadata: overrides.encryptedMetadata ?? null,
    sourceApp: overrides.sourceApp ?? 'CASH',
    txType: overrides.txType ?? (amount > 0 ? 'INCOME' : 'EXPENSE'),
    isSimulated: Boolean(overrides.isSimulated),
    notificationKeyHash: overrides.notificationKeyHash ?? '',
    captureState: overrides.captureState ?? 'CONFIRMED',
    reviewReason: overrides.reviewReason ?? '',
    userConfirmed: Boolean(overrides.userConfirmed ?? true),
    notes: overrides.notes ?? '',
    deletedAt: overrides.deletedAt ?? 0,
    refundOf: overrides.refundOf ?? null,
    categoryNeedsReview: Boolean(overrides.categoryNeedsReview),
  };
}

const DB_NAME = 'kiwi_ledger_v6';
const DB_VERSION = 1;
const STORE_NAMES = ['transactions', 'receipts', 'rules', 'allocations', 'settings', 'budgets', 'bills', 'payments'];

export class KiwiIndexedDbStore {
  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
    this._db = null;
    this._mem = null;
    this._nextId = 1;
  }

  async open() {
    if (typeof indexedDB === 'undefined') {
      if (!this._mem) {
        this._mem = createEmptySnapshot();
        this._nextId = 1;
      }
      return this;
    }
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
    this._db = await new Promise((resolve, reject) => {
      const reqOpen = indexedDB.open(this.dbName, DB_VERSION);
      reqOpen.onupgradeneeded = () => {
        const db = reqOpen.result;
        if (!db.objectStoreNames.contains('transactions')) db.createObjectStore('transactions', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('receipts')) db.createObjectStore('receipts', { keyPath: 'eventId' });
        if (!db.objectStoreNames.contains('rules')) db.createObjectStore('rules', { keyPath: 'normalizedMerchant' });
        if (!db.objectStoreNames.contains('allocations')) db.createObjectStore('allocations', { keyPath: ['transactionId', 'category'] });
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('budgets')) db.createObjectStore('budgets', { keyPath: ['currency', 'category'] });
        if (!db.objectStoreNames.contains('bills')) db.createObjectStore('bills', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('payments')) db.createObjectStore('payments', { keyPath: ['billId', 'dueDate'] });
      };
      reqOpen.onsuccess = () => resolve(reqOpen.result);
      reqOpen.onerror = () => reject(reqOpen.error);
    });
    const snap = await this.snapshot();
    if (!snap.settings.some((s) => s.key === 'initialized' && s.value === '1')) {
      await this.putSettings([{ key: 'initialized', value: '1' }]);
    }
    this._nextId = Math.max(
      1,
      ...snap.transactions.map((t) => t.id + 1),
      ...snap.receipts.map((r) => r.transactionId + 1),
    );
    return this;
  }

  async _readAll(storeName) {
    if (!this._db) return [...this._mem[storeName]];
    return new Promise((resolve, reject) => {
      const tx = this._db.transaction(storeName, 'readonly');
      const reqAll = tx.objectStore(storeName).getAll();
      reqAll.onsuccess = () => resolve(reqAll.result || []);
      reqAll.onerror = () => reject(reqAll.error);
    });
  }

  async snapshot() {
    if (!this._db) {
      if (!this._mem) this._mem = createEmptySnapshot();
      return {
        transactions: [...this._mem.transactions].sort((a, b) => a.id - b.id),
        receipts: [...this._mem.receipts].sort((a, b) => a.eventId.localeCompare(b.eventId)),
        rules: [...this._mem.rules].sort((a, b) => a.normalizedMerchant.localeCompare(b.normalizedMerchant)),
        allocations: [...this._mem.allocations].sort((a, b) => a.transactionId - b.transactionId || a.category.localeCompare(b.category)),
        settings: [...this._mem.settings].sort((a, b) => a.key.localeCompare(b.key)),
        budgets: [...this._mem.budgets].sort((a, b) => a.currency.localeCompare(b.currency) || a.category.localeCompare(b.category)),
        bills: [...this._mem.bills].sort((a, b) => a.id.localeCompare(b.id)),
        payments: [...this._mem.payments].sort((a, b) => a.billId.localeCompare(b.billId) || a.dueDate.localeCompare(b.dueDate)),
      };
    }
    const [transactions, receipts, rules, allocations, settings, budgets, bills, payments] = await Promise.all(
      STORE_NAMES.map((name) => this._readAll(name)),
    );
    return {
      transactions: transactions.sort((a, b) => a.id - b.id),
      receipts: receipts.sort((a, b) => a.eventId.localeCompare(b.eventId)),
      rules: rules.sort((a, b) => a.normalizedMerchant.localeCompare(b.normalizedMerchant)),
      allocations: allocations.sort((a, b) => a.transactionId - b.transactionId || a.category.localeCompare(b.category)),
      settings: settings.sort((a, b) => a.key.localeCompare(b.key)),
      budgets: budgets.sort((a, b) => a.currency.localeCompare(b.currency) || a.category.localeCompare(b.category)),
      bills: bills.sort((a, b) => a.id.localeCompare(b.id)),
      payments: payments.sort((a, b) => a.billId.localeCompare(b.billId) || a.dueDate.localeCompare(b.dueDate)),
    };
  }

  async restore(incoming) {
    LedgerValidation.snapshot(incoming);
    if (!this._db) {
      this._mem = {
        transactions: incoming.transactions.map((x) => ({ ...x })),
        receipts: incoming.receipts.map((x) => ({ ...x })),
        rules: incoming.rules.map((x) => ({ ...x })),
        allocations: incoming.allocations.map((x) => ({ ...x })),
        settings: incoming.settings.map((x) => ({ ...x })),
        budgets: incoming.budgets.map((x) => ({ ...x })),
        bills: incoming.bills.map((x) => ({ ...x })),
        payments: incoming.payments.map((x) => ({ ...x })),
      };
    } else {
      await new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORE_NAMES, 'readwrite');
        for (const name of STORE_NAMES) {
          const store = tx.objectStore(name);
          store.clear();
          for (const item of incoming[name]) store.put(item);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    this._nextId = Math.max(
      1,
      ...incoming.transactions.map((t) => t.id + 1),
      ...incoming.receipts.map((r) => r.transactionId + 1),
    );
  }

  async saveTransaction(txInput, parts = [], rule = null, extraSettings = []) {
    const snap = await this.snapshot();
    const isNew = !txInput.id || txInput.id === 0;
    const id = isNew ? this._nextId++ : txInput.id;
    const tx = { ...txInput, id };
    LedgerValidation.transaction(tx);
    const normalizedParts = parts.map((p) => ({ transactionId: id, category: p.category, amountMinor: p.amountMinor }));
    LedgerValidation.allocations(tx, normalizedParts);

    const nextSnap = {
      ...snap,
      transactions: [...snap.transactions.filter((t) => t.id !== id), tx],
      allocations: [...snap.allocations.filter((a) => a.transactionId !== id), ...normalizedParts],
      rules: rule ? [...snap.rules.filter((r) => r.normalizedMerchant !== rule.normalizedMerchant), rule] : snap.rules,
      settings: extraSettings.length
        ? [
            ...snap.settings.filter((s) => !extraSettings.some((e) => e.key === s.key)),
            ...extraSettings,
          ]
        : snap.settings,
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
    return id;
  }

  async deleteTransaction(id, deletedAt = Date.now()) {
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      transactions: snap.transactions.map((t) => (t.id === id ? { ...t, deletedAt } : t)),
    };
    await this.restore(nextSnap);
  }

  async restoreTransaction(id) {
    return this.deleteTransaction(id, 0);
  }

  async purgeTransactions(ids) {
    const idSet = new Set(ids);
    const snap = await this.snapshot();
    const eligible = new Set(snap.transactions.filter((t) => idSet.has(t.id) && t.deletedAt !== 0).map((t) => t.id));
    if (eligible.size === 0) return;
    const nextTransactions = snap.transactions
      .filter((t) => !eligible.has(t.id))
      .map((t) => (t.refundOf != null && eligible.has(t.refundOf) ? { ...t, refundOf: null } : t));
    const nextSnap = {
      ...snap,
      transactions: nextTransactions,
      allocations: snap.allocations.filter((a) => !eligible.has(a.transactionId)),
      payments: snap.payments.filter((p) => !eligible.has(p.transactionId)),
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async putSettings(items) {
    const snap = await this.snapshot();
    const keys = new Set(items.map((i) => i.key));
    const nextSnap = {
      ...snap,
      settings: [...snap.settings.filter((s) => !keys.has(s.key)), ...items],
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async setSetting(key, value) {
    return this.putSettings([{ key, value: String(value) }]);
  }

  async deleteSettings(keys) {
    const keySet = new Set(keys);
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      settings: snap.settings.filter((s) => !keySet.has(s.key)),
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async saveBudget(budget) {
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      budgets: [
        ...snap.budgets.filter((b) => !(b.currency === budget.currency && b.category === budget.category)),
        budget,
      ],
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async removeBudget(currency, category) {
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      budgets: snap.budgets.filter((b) => !(b.currency === currency && b.category === category)),
    };
    await this.restore(nextSnap);
  }

  async saveBill(bill) {
    LedgerValidation.bill(bill);
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      bills: [...snap.bills.filter((b) => b.id !== bill.id), bill],
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async removeBill(id) {
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      bills: snap.bills.filter((b) => b.id !== id),
      payments: snap.payments.filter((p) => p.billId !== id),
    };
    await this.restore(nextSnap);
  }

  async linkPayment(bill, dueDate, transactionId) {
    const snap = await this.snapshot();
    const nextSnap = {
      ...snap,
      payments: [
        ...snap.payments.filter((p) => !(p.billId === bill.id && p.dueDate === dueDate)),
        { billId: bill.id, dueDate, transactionId },
      ],
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }

  async insertReceipt(receipt) {
    const snap = await this.snapshot();
    if (snap.receipts.some((r) => r.eventId === receipt.eventId)) return;
    const nextSnap = {
      ...snap,
      receipts: [...snap.receipts, receipt],
    };
    LedgerValidation.snapshot(nextSnap);
    await this.restore(nextSnap);
  }
}
