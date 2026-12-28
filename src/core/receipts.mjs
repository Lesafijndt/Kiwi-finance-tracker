// Kiwi Finance 9.2.0 — SFS Fiscal Receipt Parser, mev.sfs.md Validator/Fetcher,
// CORS Path-Metadata Fallback, Receipt Item Search, and Price Trends.

import { CategoryEngine, ReceiptCategoryEvidence } from './categorize.mjs';
import { TransactionAccounting } from './ledger.mjs';
import { ReceiptBundle } from './backup.mjs';

const MONEY_SRC = '[0-9]{1,9}[.,][0-9]{2}';
const SFS_TOTAL_RE = new RegExp(`(?:^|\\s)TOTAL\\s*:?\\s+(${MONEY_SRC})(?=\\s|$)`, 'gi');
const SFS_POSITION_RE = new RegExp(
  `^([^\\n]{1,160}?)\\s+([0-9]{1,6}(?:[.,][0-9]{1,3})?)\\s*[xX×]\\s*(${MONEY_SRC})\\s+(${MONEY_SRC})(?:[ \\t]*([A-Z])(?=\\s|$)|(?=[ \\t]*(?:\\n|$)))`,
);
const SFS_EXCLUDED_RE = /^(?:TOTAL|SUBTOTAL|TVA|VAT|CARD|NUMERAR|CASH|REST|DATA|ORA|IDNO|IDNP|BON|FISCAL)(?:\s|:|$)/i;

function parseMoneyMinor(str) {
  const clean = String(str ?? '').trim().replace(',', '.');
  if (!/^\d{1,9}\.\d{2}$/.test(clean)) return null;
  const [w, f] = clean.split('.');
  const minor = Number(BigInt(w) * 100n + BigInt(f));
  return Number.isSafeInteger(minor) ? minor : null;
}

export const SfsReceiptParser = {
  parse(text) {
    if (typeof text !== 'string' || text.length > 100_000) return null;
    const normalized = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/\u202f/g, ' ');
    const totals = [];
    for (const m of normalized.matchAll(SFS_TOTAL_RE)) {
      totals.push(m);
      if (totals.length >= 3) break;
    }
    if (totals.length !== 1) return null;
    const receiptTotal = parseMoneyMinor(totals[0][1]);
    if (receiptTotal === null) return null;
    const end = totals[0].index;
    let cursor = 0;
    const items = [];
    let attempts = 0;
    while (cursor < end) {
      while (cursor < end && /\s/.test(normalized[cursor])) cursor++;
      if (cursor >= end) break;
      if (++attempts > 2000 || items.length >= 500) return null;
      const slice = normalized.slice(cursor, Math.min(end, cursor + 512));
      const match = SFS_POSITION_RE.exec(slice);
      if (match) {
        const name = match[1].trim().replace(/[ \t]+/g, ' ');
        const qtyStr = match[2].replace(',', '.');
        const qtyNum = Number(qtyStr);
        const unitPrice = parseMoneyMinor(match[3]);
        const lineTotal = parseMoneyMinor(match[4]);
        if (
          /\p{L}/u.test(name) &&
          !SFS_EXCLUDED_RE.test(name) &&
          Number.isFinite(qtyNum) &&
          qtyNum > 0 &&
          unitPrice !== null &&
          lineTotal !== null
        ) {
          items.push({ name, quantity: qtyStr, unitPriceMinor: unitPrice, totalMinor: lineTotal });
        }
        cursor += match.index + match[0].length;
      } else {
        const nl = normalized.indexOf('\n', cursor);
        if (nl < 0 || nl >= end) break;
        cursor = nl + 1;
      }
    }
    if (items.length === 0) return null;
    return { items, totalMinor: receiptTotal, prefill: {} };
  },
};

const PREFILL_TOTAL_RE = /^(?:TOTAL(?:\s+(?:SPRE\s+PLAT[AĂ]|DE\s+PLAT[AĂ]))?|ИТОГО|К\s+ОПЛАТЕ)\s*[:=-]?\s*([0-9]{1,9}[.,][0-9]{2})(?:\s*(MDL|RON|EUR|USD|LEI|€|\$))?\s*$/i;
const PREFILL_CCY_RE = /(?<!\p{L})(MDL|RON|EUR|USD)(?!\p{L})/giu;
const PREFILL_MERCHANT_LABEL_RE = /^(?:MERCHANT|COMERCIANT|V[ÂA]NZ[ĂA]TOR|МАГАЗИН|ПРОДАВЕЦ)\s*:\s*(.+)$/i;
const PREFILL_REG_RE = /^(?:COD\s+FISCAL|IDNO)\s*:?\s*[0-9]{8,18}(?:\s|$)/i;
const PREFILL_FISCAL_HDR_RE = /^(?:COD\s+FISCAL|IDNO|IDNP|BON\s+FISCAL)(?:\s|:|$)/i;
const PREFILL_LEGAL_RE = /(?:^|[\s"«»])(?:S\.?R\.?L\.?|S\.?A\.?|S\.?C\.?|ООО)(?:$|[\s"«»])/i;
const PREFILL_FORBIDDEN_RE = /(?:^|\s)(?:STR(?:ADA)?\.?|BD\.?|ADRESA|ADDRESS|TEL\.?|TOTAL|TVA|VAT|CASH|NUMERAR|REST|DATA|DATE|ORA|BON|FISCAL|COD|IDNO|IDNP|WWW)(?:\s|[:./]|$)/i;
const PREFILL_DATE_RE = /(?:^|\s)(?:DATA|DATE|ДАТА)\s*:?\s*([0-9]{2})[./-]([0-9]{2})[./-]([0-9]{4})(?=\s|$)/gi;
const PREFILL_TIME_RE = /(?:^|\s)(?:ORA|TIME|ВРЕМЯ)\s*:?\s*([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?(?=\s|$)/gi;

function validPrefillMerchant(value) {
  if (value.length < 3 || value.length > 100) return false;
  const letters = (value.match(/\p{L}/gu) || []).length;
  if (letters < 3) return false;
  if (PREFILL_FORBIDDEN_RE.test(value)) return false;
  if (/[0-9]{1,9}[.,][0-9]{2}|[0-9]{5,}|[|_=<>]/.test(value)) return false;
  return /^[\p{L}\p{N}\s"'«».,&()-]+$/u.test(value);
}

export const ReceiptPrefillParser = {
  parse(text, fiscal = false) {
    if (typeof text !== 'string' || text.length > 100_000) {
      return { merchant: null, amountMinor: null, currency: null, dateTime: null, category: null };
    }
    const normalized = text.replace(/\u00a0/g, ' ').replace(/\u202f/g, ' ');
    const lines = normalized.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const totals = lines.map((l) => PREFILL_TOTAL_RE.exec(l)).filter(Boolean);
    const amountMinor = totals.length === 1 ? parseMoneyMinor(totals[0][1]) : null;
    const currencies = new Set([...normalized.matchAll(PREFILL_CCY_RE)].map((m) => m[1].toUpperCase()));
    const symbol = totals.length === 1 ? totals[0][2] : null;
    let currency = null;
    if (fiscal) {
      currency = 'MDL';
    } else if (currencies.size === 1) {
      currency = [...currencies][0];
    } else if (currencies.size === 0) {
      if (symbol === '€') currency = 'EUR';
      else if (symbol === '$') currency = 'USD';
    }
    const explicit = [...new Set(lines.map((l) => PREFILL_MERCHANT_LABEL_RE.exec(l)?.[1]).filter((m) => m && validPrefillMerchant(m)))];
    const headerIdx = lines.slice(0, 5).findIndex((l) => PREFILL_FISCAL_HDR_RE.test(l));
    const regSellers = new Set();
    for (let i = 0; i < Math.min(lines.length - 1, 49); i++) {
      if (PREFILL_REG_RE.test(lines[i + 1]) && validPrefillMerchant(lines[i]) && (fiscal || PREFILL_LEGAL_RE.test(lines[i]))) {
        regSellers.add(lines[i]);
      }
    }
    const registeredSeller = regSellers.size === 1 ? [...regSellers][0] : null;
    const first = lines[0] && validPrefillMerchant(lines[0]) ? lines[0] : null;
    let merchant = null;
    if (explicit.length === 1) merchant = explicit[0];
    else if (explicit.length === 0) {
      if (registeredSeller) merchant = registeredSeller;
      else if (first && (PREFILL_LEGAL_RE.test(first) || (headerIdx >= 0 && (fiscal || headerIdx <= 2)))) merchant = first;
    }
    const dates = [...normalized.matchAll(PREFILL_DATE_RE)];
    const times = [...normalized.matchAll(PREFILL_TIME_RE)];
    let dateTime = null;
    if (dates.length === 1 && times.length === 1) {
      const [, dd, mm, yyyy] = dates[0];
      const [, hh, mi, ss] = times[0];
      const dt = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss || '0')));
      if (
        dt.getUTCFullYear() === Number(yyyy) &&
        dt.getUTCMonth() === Number(mm) - 1 &&
        dt.getUTCDate() === Number(dd) &&
        Number(hh) < 24 && Number(mi) < 60 && Number(ss || '0') < 60
      ) {
        dateTime = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss || '00'}`;
      }
    }
    return { merchant, amountMinor: amountMinor && amountMinor > 0 ? amountMinor : null, currency, dateTime, category: null };
  },
};

const RECEIPT_PATH_RE = /^\/(?:(?:ro|ru|en)\/)?receipt-verifier\/([A-Za-z0-9_-]{5,128})(?:\/([0-9]{1,12}(?:[.,][0-9]{1,2})?)\/([0-9]{1,20})\/([0-9]{4}-[0-9]{2}-[0-9]{2}))?\/?$/;
const ALT_RECEIPT_PATH_RE = /^\/receipt\/([A-Za-z0-9_-]{5,128})\/?$/;

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function stripTagsToText(html) {
  const cleaned = html
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const withBreaks = cleaned
    .replace(/<\/?(?:div|p|section|li|tr|pre|br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withBreaks).replace(/[\u00a0\u202f]+/g, ' ');
}

export const SfsReceiptSource = {
  MAX_PAGE_BYTES: 2 * 1024 * 1024,

  url(value) {
    const raw = String(value ?? '').trim();
    if (!raw || raw.length > 512) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'mev.sfs.md' ||
      (parsed.port !== '' && parsed.port !== '443') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null;
    }
    if (!RECEIPT_PATH_RE.test(parsed.pathname) && !ALT_RECEIPT_PATH_RE.test(parsed.pathname)) {
      return null;
    }
    return `https://mev.sfs.md${parsed.pathname}`;
  },

  extractPathMetadata(urlStr) {
    const valid = this.url(urlStr);
    if (!valid) return null;
    const parsed = new URL(valid);
    const m = RECEIPT_PATH_RE.exec(parsed.pathname);
    if (!m) {
      const alt = ALT_RECEIPT_PATH_RE.exec(parsed.pathname);
      return alt ? { fiscalId: alt[1], amountMinor: null, receiptNumber: null, date: null, currency: 'MDL' } : null;
    }
    const [, fiscalId, amtStr, receiptNumber, date] = m;
    let amountMinor = null;
    if (amtStr) {
      const norm = amtStr.replace(',', '.');
      if (/^\d+(?:\.\d{1,2})?$/.test(norm)) {
        const [w, f = ''] = norm.split('.');
        amountMinor = Number(BigInt(w) * 100n + BigInt(f.padEnd(2, '0')));
      }
    }
    return {
      fiscalId,
      amountMinor,
      receiptNumber: receiptNumber || null,
      date: date || null,
      currency: 'MDL',
    };
  },

  parseHtml(html) {
    if (typeof html !== 'string') return null;
    const readText = (text) => {
      const parsed = SfsReceiptParser.parse(text);
      if (!parsed) return null;
      const prefill = ReceiptPrefillParser.parse(text, true);
      return {
        ...parsed,
        prefill: {
          ...prefill,
          amountMinor: parsed.totalMinor,
          currency: 'MDL',
          category: ReceiptCategoryEvidence.category(parsed),
        },
      };
    };
    const withoutHidden = html.replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    const preMatches = [...withoutHidden.matchAll(/<(pre|textarea)\b[^>]*>([\s\S]*?)<\/\1>/gi)].slice(0, 24);
    for (const pm of preMatches) {
      const candidate = readText(decodeHtmlEntities(pm[2].replace(/<[^>]+>/g, '')));
      if (candidate) return candidate;
    }
    return readText(stripTagsToText(withoutHidden));
  },

  async fetch(urlStr, fetchImpl = globalThis.fetch) {
    const valid = this.url(urlStr);
    if (!valid) return { ok: false, error: 'INVALID_URL', receipt: null, pathMetadata: null };
    const pathMetadata = this.extractPathMetadata(valid);
    if (typeof fetchImpl !== 'function') {
      return { ok: false, corsBlocked: true, receipt: null, pathMetadata };
    }
    try {
      const res = await fetchImpl(valid, {
        method: 'GET',
        headers: { Accept: 'text/html' },
        redirect: 'error',
      });
      if (res.status === 404) {
        return { ok: false, error: 'NOT_FOUND', receipt: null, pathMetadata };
      }
      if (!res.ok) {
        return { ok: false, error: `HTTP_${res.status}`, receipt: null, pathMetadata };
      }
      const cl = Number(res.headers?.get?.('content-length') || 0);
      if (cl > this.MAX_PAGE_BYTES) {
        return { ok: false, error: 'TOO_LARGE', receipt: null, pathMetadata };
      }
      const html = await res.text();
      if (html.length > this.MAX_PAGE_BYTES) {
        return { ok: false, error: 'TOO_LARGE', receipt: null, pathMetadata };
      }
      const receipt = this.parseHtml(html);
      return { ok: Boolean(receipt), receipt, pathMetadata, corsBlocked: false };
    } catch {
      // In iOS Safari / browsers, mev.sfs.md typically blocks cross-origin fetch via CORS.
      return { ok: false, corsBlocked: true, receipt: null, pathMetadata };
    }
  },
};

export const ReceiptLines = {
  _price: /(?:^|\s)([0-9]{1,7}[.,][0-9]{2})(?:\s*(?:MDL|LEI|RON|EUR|USD|€|\$))?\s*$/i,
  _total: /^\s*(?:TOTAL(?:\s+(?:SPRE\s+PLATA|DE\s+PLATA))?|ИТОГО|СУММА|К\s+ОПЛАТЕ)\s*[:=-]?\s+[0-9]/i,
  _excluded: /(?:SUBTOTAL|SUB-TOTAL|TVA|VAT|TAX|DISCOUNT|REDUCERE|СКИДКА|НДС|REST|CHANGE|CASH|NUMERAR|CARD|КАРТ|НАЛИЧ|СДАЧ)/i,
  inspect(text) {
    const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const totals = lines.filter((l) => this._total.test(l) && this._price.test(l));
    const pricedLines = lines.filter((l) => {
      const idx = l.lastIndexOf(' ');
      const before = idx >= 0 ? l.slice(0, idx) : '';
      return this._price.test(l) && !this._total.test(l) && !this._excluded.test(l) && /\p{L}/u.test(before);
    });
    return { pricedLines, labeledTotal: totals.length === 1 ? totals[0] : null };
  },
};

const PRODUCT_SIZE_RE = /(?:^|\s)([0-9]{1,5}(?:[.,][0-9]{1,3})?)\s*(kg|g|ml|l|кг|г|мл|л)$/i;

export function receiptPrices(tx, receipt) {
  if (!receipt || !Array.isArray(receipt.items)) return [];
  const out = [];
  for (const item of receipt.items) {
    const qty = Number(String(item.quantity).replace(',', '.'));
    if (!Number.isFinite(qty) || qty <= 0 || item.totalMinor <= 0) continue;
    const trimmed = String(item.name || '').trim();
    const size = PRODUCT_SIZE_RE.exec(trimmed);
    const product = size ? trimmed.slice(0, size.index).trim() : trimmed;
    if (!product) continue;
    const units = size ? size[2].toLowerCase() : null;
    let unit;
    if (units === 'kg' || units === 'g' || units === 'кг' || units === 'г') unit = 'kg';
    else if (units === 'l' || units === 'ml' || units === 'л' || units === 'мл') unit = 'l';
    else unit = Math.floor(qty) !== qty ? 'measured' : 'piece';
    const volume = size ? Number(size[1].replace(',', '.')) : 1;
    const factor = units && ['g', 'г', 'ml', 'мл'].includes(units) ? volume / 1000 : volume;
    if (!Number.isFinite(factor) || factor <= 0) continue;
    const minor = Math.round(item.totalMinor / (qty * factor));
    if (!Number.isFinite(minor) || minor <= 0) continue;
    out.push({
      product,
      unit,
      minor,
      currency: receipt.prefill?.currency || tx.currency,
      transaction: tx,
    });
  }
  return out;
}

export function summarizePriceTrend(group) {
  if (!Array.isArray(group) || group.length === 0) {
    throw new Error('Price observation group must not be empty');
  }
  const sorted = [...group].sort((a, b) => a.transaction.timestampMs - b.transaction.timestampMs || a.transaction.id - b.transaction.id);
  const first = sorted[0];
  const latest = sorted[sorted.length - 1];
  const lowestMinor = Math.min(...sorted.map((o) => o.minor));
  const highestMinor = Math.max(...sorted.map((o) => o.minor));
  const deltaMinor = latest.minor - first.minor;
  const deltaPercent = sorted.length >= 2 && first.minor > 0 ? Math.round(((latest.minor - first.minor) * 100) / first.minor) : null;
  return {
    product: latest.product,
    unit: latest.unit,
    currency: latest.currency,
    count: sorted.length,
    firstMinor: first.minor,
    latestMinor: latest.minor,
    lowestMinor,
    highestMinor,
    deltaMinor,
    deltaPercent,
    observations: sorted,
  };
}

export function receiptIndex(rows, settings) {
  const out = [];
  for (const tx of rows) {
    if (tx.txType !== 'EXPENSE' || !TransactionAccounting.countable(tx)) continue;
    const saved = ReceiptBundle.read(tx.dedupHash, settings);
    if (!saved) continue;
    const itemNames = saved.receipt.items.map((i) => i.name).join(' ');
    const text = [tx.normalizedMerchant || tx.rawMerchant, itemNames].filter(Boolean).join(' ');
    out.push({
      transaction: tx,
      text,
      receipt: saved.receipt,
      prices: receiptPrices(tx, saved.receipt),
    });
  }
  return out;
}

export function searchReceipts(index, query) {
  const key = CategoryEngine.identity(query || '');
  if (!key) return index;
  return index.filter((entry) => CategoryEngine.identity(entry.text).includes(key));
}

export function priceTrends(index, query = '') {
  const key = CategoryEngine.identity(query || '');
  const groups = new Map();
  for (const entry of index) {
    for (const obs of entry.prices) {
      if (key && !CategoryEngine.identity(obs.product).includes(key)) continue;
      const gk = `${CategoryEngine.identity(obs.product)}|${obs.unit}|${obs.currency}`;
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(obs);
    }
  }
  return [...groups.values()]
    .map((g) => summarizePriceTrend(g))
    .sort((a, b) => {
      const aLatest = a.observations[a.observations.length - 1].transaction.timestampMs;
      const bLatest = b.observations[b.observations.length - 1].transaction.timestampMs;
      return bLatest - aLatest;
    });
}
