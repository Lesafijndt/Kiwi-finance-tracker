// Kiwi Finance 9.2.0 — Notification Capture Parser, FX/Fee Resolution, BankTemplateEngine,
// CaptureSafety (3-min Wallet/Apple Pay + Bank/UP DPAN merge), and iOS Shortcuts URL ingestion.

import { BankSources, CategoryEngine, BankCategoryEvidence } from './categorize.mjs';
import { LedgerValidation, makeTransaction } from './ledger.mjs';
import { sha256Hex } from './backup.mjs';

function foldText(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NUMBER_RE_SRC = '(?:\\d{1,3}(?:[ \\u00A0\\u202F.,\']\\d{3})+|\\d+)(?:[.,]\\d{1,2})?';
const CURRENCY_RE_SRC = '(?:\\b(?:MDL|EUR|USD|RON|GBP|LEI|LEU|ЛЕЙ)\\b|[€$£])';
const AMOUNT_WITH_CURRENCY_RE = new RegExp(
  `(?=((?<![\\p{L}\\d.,])(?:([+-]?)[ \\u00A0\\u202F]*${CURRENCY_RE_SRC}[ \\u00A0\\u202F]*([+-]?${NUMBER_RE_SRC})(?!\\d|[.,]\\d)|([+-]?${NUMBER_RE_SRC})[ \\u00A0\\u202F]*${CURRENCY_RE_SRC})))`,
  'giu',
);
const CURRENCY_CODE_RE = /\b(MDL|EUR|USD|RON|GBP|LEI|LEU|ЛЕЙ)\b/iu;
const REFUND_WORDS_RE = /\b(refund(?:ed)?|reversal|reversed|cashback|rambursare|rambursat|restituire|returnare|возврат|возвращ[её]н)\b/iu;

function parseDecimalToMinor(raw) {
  const compact = raw.replace(/\u00A0/g, ' ').replace(/\u202F/g, ' ');
  const neg = compact.startsWith('-');
  const unsigned = compact.replace(/^[+-]/, '');
  const lastDot = unsigned.lastIndexOf('.');
  const lastComma = unsigned.lastIndexOf(',');
  const sepIdx = Math.max(lastDot, lastComma);
  const decimalIndex = sepIdx >= 0 && unsigned.length - sepIdx - 1 >= 1 && unsigned.length - sepIdx - 1 <= 2 ? sepIdx : -1;
  const whole = decimalIndex < 0 ? unsigned : unsigned.slice(0, decimalIndex);
  const fraction = decimalIndex < 0 ? '' : unsigned.slice(decimalIndex + 1);
  const nonDigits = new Set([...whole].filter((c) => c < '0' || c > '9'));
  if (nonDigits.size > 1) return null;
  if (nonDigits.size === 1) {
    const sep = [...nonDigits][0];
    if (decimalIndex >= 0 && sep === unsigned[decimalIndex]) return null;
    if (!new RegExp(`^\\d{1,3}(?:${escapeRegex(sep)}\\d{3})+$`).test(whole)) return null;
  }
  const digits = whole.replace(/\D/g, '');
  if (!digits) return null;
  const fracPadded = fraction.padEnd(2, '0');
  const magnitude = Number(BigInt(digits) * 100n + BigInt(fracPadded));
  if (!Number.isSafeInteger(magnitude)) return null;
  return neg ? -magnitude : magnitude;
}

export const MoneyAmountParser = {
  supportedCurrencies: Object.freeze(['MDL', 'EUR', 'USD', 'RON', 'GBP']),

  candidates(text) {
    const str = String(text ?? '');
    const found = [];
    for (const match of str.matchAll(AMOUNT_WITH_CURRENCY_RE)) {
      const full = match[1];
      const prefixSign = match[2] || '';
      const raw = match[3] || match[4];
      if (!raw) continue;
      if (prefixSign && (raw.startsWith('+') || raw.startsWith('-'))) continue;
      const minorSigned = parseDecimalToMinor(prefixSign + raw);
      if (minorSigned === null) continue;
      const magnitude = Math.abs(minorSigned);
      const codeMatch = CURRENCY_CODE_RE.exec(full);
      let currency;
      if (codeMatch) {
        const up = codeMatch[1].toUpperCase();
        currency = ['LEI', 'LEU', 'ЛЕЙ'].includes(up) ? 'MDL' : up;
      } else if (full.includes('€')) {
        currency = 'EUR';
      } else if (full.includes('£')) {
        currency = 'GBP';
      } else {
        currency = 'USD';
      }
      const positive = prefixSign === '+' || raw.startsWith('+') || REFUND_WORDS_RE.test(str);
      const start = match.index;
      const end = start + full.length - 1;
      found.push({
        money: { amountMinorUnits: positive ? magnitude : -magnitude, currency },
        range: { start, end },
      });
    }
    return found.filter(
      (cand) =>
        !found.some(
          (other) =>
            (other.range.start !== cand.range.start || other.range.end !== cand.range.end) &&
            other.range.start <= cand.range.start &&
            other.range.end >= cand.range.end,
        ),
    );
  },

  parse(text) {
    const cands = this.candidates(text);
    const distinct = new Map();
    for (const c of cands) {
      distinct.set(`${c.money.amountMinorUnits}|${c.money.currency}`, c.money);
    }
    return distinct.size === 1 ? [...distinct.values()][0] : null;
  },

  parseManualMinor(text, allowZero = false) {
    const trimmed = String(text ?? '').trim();
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(trimmed)) return null;
    const minor = parseDecimalToMinor(trimmed);
    if (minor === null) return null;
    return minor > 0 || (allowZero && minor === 0) ? minor : null;
  },
};

const SELF_TRANSFER_RE = new RegExp(
  '\\b(?:between\\s+(?:(?:my|your)\\s+)?own\\s+(?:bank\\s+)?(?:accounts?|cards?)|between\\s+(?:my|your)\\s+(?:accounts?|cards?)|to\\s+(?:(?:my|your)\\s+)?own\\s+(?:account|card)|to\\s+(?:my|your)\\s+(?:account|card)|transfer\\b.{0,30}\\bmyself)\\b' +
    '|\\b(?:intre\\s+(?:conturi(?:le)?|carduri(?:le)?)\\s+(?:proprii|mele)|conturilor\\s+proprii|(?:catre|in|pe)\\s+(?:contul|cardul)\\s+(?:propriu|meu))\\b' +
    '|перевод.{0,60}(?:между\\s+(?:своими|моими)\\s+(?:счетами|картами)|на\\s+(?:свои|свою|мои|мою|собственныи|собственную)\\s+(?:счет|карту))',
);
const SALARY_RE = /\b(?:salary|payroll|salariu(?:l)?|зарплат[ауы]|заработная плата)\b/;
const INTEREST_RE = /\b(?:interest (?:paid|credited)|dobanda (?:achitata|creditata)|начислен[ыо]? проценты)\b/;
const INCOMING_RE = /\b(?:received|incoming|deposit(?:ed)?|credited|top[ -]?up|alimentare|suplinire|incasare|creditare|primit[аa]?|зачислен(?:ие|о)?|пополнен(?:ие|о)|получен(?:о)?)\b/;
const ACCOUNT_CREDIT_RE = /\b(?:card credited|(?:credited|deposit) (?:to|into) (?:your )?(?:card|account)|alimentare (?:card|cont)|creditare (?:card|cont)|пополнение (?:карты|счета)|зачислено на (?:карту|счет))\b/;
const REFUND_RE = /\b(?:refund(?:ed)?|reversal|reversed|cashback|rambursare|rambursat|restituire|returnare|возврат|возвращен)\b/;
const NOT_FINAL_RE = /\b(?:pending|pre[ -]?authori[sz]ation|declined|failed|rejected|cancelled|canceled|voided|in asteptare|refuzat[аa]?|respins[аa]?|esuat[аa]?|anulat[аa]?|неуспешн[ао]|отклонен[ао]?|отменен[ао]?|ожидает|ожидание|недостаточно средств)\b/;
const TRANSFER_RE = /\b(?:transfer(?:ul)?|p2p|mia|card[ -]to[ -]card|sent to|money sent|перевод|перевели)\b/;
const PAYMENT_RE = /\b(?:tranzactie reusita|ai efectuat o tranzactie|successful (?:card )?transaction|(?:card )?transaction (?:successful|completed)|paid|payment|purchase|spent|debited|debit|pos|plata|achitare|achitat|cumparatura|cumparaturi|debitare|оплата|оплачен[ао]?|покупка|списан[ао]?)\b/;
const NON_TX_RE = /\b(?:verification code|security code|one[ -]time|otp code|cod de confirmare|cod de verificare|код подтверждения|код проверки|offer|promotion|discount|oferta|reducere|предложение|скидка|daily summary|weekly summary|monthly summary|statement available|spending limit|лимит|лимита)\b/;

export const NotificationTransactionFilter = {
  isSelfTransfer(text) {
    const f = foldText(text);
    return (SELF_TRANSFER_RE.test(f) || /\bp2p\s+on-self\b/.test(f)) && !this.isRefund(text);
  },
  isNotFinal(text) {
    return NOT_FINAL_RE.test(foldText(text));
  },
  isIncoming(text) {
    return INCOMING_RE.test(foldText(text)) || this.isIdentifiedIncome(text);
  },
  isIdentifiedIncome(text) {
    const f = foldText(text);
    return SALARY_RE.test(f) || INTEREST_RE.test(f);
  },
  isAccountCredit(text) {
    return ACCOUNT_CREDIT_RE.test(foldText(text));
  },
  isRefund(text) {
    return REFUND_RE.test(foldText(text));
  },
  isRefundWithoutCashback(text) {
    return REFUND_RE.test(foldText(text).replace(/cashback/g, ' '));
  },
  isTransfer(text) {
    return TRANSFER_RE.test(foldText(text));
  },
  isPayment(text) {
    return PAYMENT_RE.test(foldText(text));
  },
  isNonTransactional(text) {
    return NON_TX_RE.test(foldText(text));
  },
  shouldIgnoreBankNotification(text) {
    return this.isSelfTransfer(text) || (this.isNotFinal(text) && !this.isRefund(text));
  },
};

const MICB_AMOUNT_PREFIX = '\\s+din\\s+(\\d{2}\\.\\d{2}\\.(?:\\d{4}|\\d{2}))\\s+(\\d{2}:\\d{2})(?:\\s*\\.|[ \\t]*\\r?\\n)\\s*sum[aă]\\s*:';
const MICB_RETAIL_RE = new RegExp(`^\\s*plat[aă]\\s+retail\\s*\\(([^()\\r\\n]+)\\)${MICB_AMOUNT_PREFIX}`, 'iu');
const MICB_TRIBUTE_RE = new RegExp(`^\\s*debitare\\s+card\\s+p2p\\s*\\((TRBT\\s*/\\s*tribute\\.tg)\\)${MICB_AMOUNT_PREFIX}`, 'iu');
const GENERIC_TITLE_RE = /^(?:tranzac[țt]ie reu[șs]it[ăa] card up dejun|notification|push notification|payment notification|payment alert|transaction notification|transaction alert|transfer notification|purchase notification|card purchase notification|card purchase alert|new transaction|new card transaction|transaction|card transaction|card payment|card debit|card operation|card purchase|pos|pos transaction|pos purchase|online payment|online purchase|p2p transfer|transfer|payment|purchase|operation|operation notice|maib(?:ank| mobile banking)?|victoriabank(?:\s*[·•-]\s*vb24)?|vb24|fincombank(?: mobile banking)?|fincompay|micb(?: mobile banking)?|moldindconbank(?: mobile banking)?|procredit(?: bank(?: moldova)?)?|eximbank|energbank|myenergbank|eurocreditbank(?:\s*[·•-]\s*ecbank)?|ecbank|comer[țt]bank(?:\s*[·•-]\s*cb personal)?|cb personal|mobiasbanca(?: mobile banking)?|otp(?: bank| mobile banking(?: moldova)?)?|bcr(?:\s+chi[șs]in[ăa]u)?|google (?:wallet|pay)|apple pay|wallet|up mobil(?: moldova)?|up moldova|up dejun|plata|tranzacție|tranzactie|notificare|операция|покупка|оплата|уведомление)$/iu;
const BALANCE_LABEL_SRC = '(?:available\\s+balance|balance|sold(?:ul)?(?:\\s+disponibil)?|disponibil|balan[țt]a|баланс|остаток|доступно)';
const BALANCE_BEFORE_RE = new RegExp(`\\b${BALANCE_LABEL_SRC}(?:\\s+(?:este|is))?(?:\\s+de)?\\s*[:=–-]?\\s*$`, 'iu');
const BALANCE_AFTER_RE = new RegExp(`^[ \\t]*[(]?${BALANCE_LABEL_SRC}\\b`, 'iu');
const MERCHANT_MARKER_RE = /\b(?:at|la|comerciant|merchant|торговая точка|магазин)\s*[:,-]?\s+(.+)/iu;
const BANK_MERCHANT_FIELD_RE = /(?:^|(?<=[;,|])|(?<=\.)[ \t]+)[ \t]*(?:merchant(?: name)?|comerciant|denumire comerciant|beneficiar comerciant|торговая точка|продавец|магазин)[ \t]*:[ \t]*([^;\r\n|]+?)(?=(?:[;,|]|\.[ \t]+)[ \t]*(?:mcc|amount|sum[aă]|card|balance|sold|disponibil|сумма|баланс|карта|currency|valut[aă]|rrn|ref(?:erence)?)\s*[:=]|[;|\r\n]|$)/gimu;
const TX_PREFIX_RE = /^(?:(?:card|pos|online)\s+)*(?:purchase|payment|paid|spent|plata|plată|achitare|cumparatura|cumpărătură|оплата|покупка)\s*[:=-]?\s*/iu;
const METADATA_RE = /(?:[,;\n]\s*|\s+)(?:using|with|cu cardul|card(?:ul)?|карта|карт[аеы]|visa|mastercard|sold|balance|disponibil|data|date|time|ora|rrn|reference|ref|id|успешно)\b.*$/iu;
const TRAILING_STATUS_RE = /\s+(?:successful|completed|approved|efectuat[ăa]?|reu[șs]it[ăa]?|success)$/iu;
const INVALID_MERCHANT_RE = /^(?:card|visa|mastercard|account|cont|карта|счет|счёт|sold|balance|available|disponibil|received|transfer|pending|refund|amount|suma)\b|^(?:ora|data|în data|in data)\b|^[\d\W]+$/iu;
const INVALID_BANK_MERCHANT_RE = /^(?:(?:card|visa|mastercard|account|cont|карта|счет|счёт|sold|balance|available|disponibil|amount|suma)\s*[:=]|(?:received|transfer|pending|refund)$)/iu;
const SEPARATED_AMOUNT_RE = /(^|[;,|][ \t]*)(?:amount|sum[aă]|сумма)[ \t]*[:=][ \t]*([+-]?\d+(?:[.,]\d{1,2})?)[ \t]*(?=[;|]|\r?$)/gimu;
const SEPARATED_CURRENCY_RE = /(?:^|[;,|][ \t]*)(?:currency|valut[aă]|валюта)[ \t]*[:=][ \t]*(MDL|RON|EUR|USD|GBP)[ \t]*(?=[;,|]|\r?$)/gimu;

const BRAND_NOISE_WORDS = new Set([
  'srl', 'sa', 'ii', 'im', 'ics', 'sc', 'ltd', 'llc', 'inc', 'gmbh', 'bv',
  'chisinau', 'kishinev', 'balti', 'cahul', 'ungheni', 'orhei', 'soroca', 'comrat',
  'mda', 'md', 'moldova', 'romania', 'ro',
  'branch', 'filiala', 'magazin', 'store', 'shop', 'market', 'pos', 'nr', 'no', 'num',
  'str', 'bd', 'blvd', 'mun',
]);
const BRANCH_CODE_RE = /^[a-z]?\d{2,}$/;

export const NotificationTextParser = {
  micbTributeDebit(title, body) {
    return /^tranzac[țt]ie reu[șs]it[ăa][.!]?$/iu.test(String(title ?? '').trim()) && MICB_TRIBUTE_RE.test(String(body ?? ''));
  },

  micbRetail(body, tribute = false) {
    const match = (tribute ? MICB_TRIBUTE_RE : MICB_RETAIL_RE).exec(String(body ?? ''));
    if (!match) return null;
    const merchant = match[1].trim().replace(/\s+/g, ' ');
    if (!merchant || !/\p{L}/u.test(merchant) || INVALID_MERCHANT_RE.test(merchant)) return null;
    return { merchant: tribute ? 'Tribute' : merchant, date: match[2], time: match[3] };
  },

  micbRetailAmount(body, tribute = false) {
    const str = String(body ?? '');
    const match = (tribute ? MICB_TRIBUTE_RE : MICB_RETAIL_RE).exec(str);
    if (!match) return null;
    const prefixEnd = match.index + match[0].length - 1;
    const hits = MoneyAmountParser.candidates(str).filter(
      (c) => c.range.start > prefixEnd && str.slice(prefixEnd + 1, c.range.start).trim() === '' && c.money.amountMinorUnits !== 0,
    );
    return hits.length === 1 ? hits[0].money : null;
  },

  removeRetailCashback(body) {
    const str = String(body ?? '');
    const labelled = [];
    for (const cand of MoneyAmountParser.candidates(str)) {
      const label = /\bcashback\s*:\s*$/iu.exec(str.slice(0, cand.range.start));
      if (label) labelled.push({ start: label.index, end: cand.range.end });
    }
    const withoutAmount =
      labelled.length === 1
        ? `${str.slice(0, labelled[0].start)} ${str.slice(labelled[0].end + 1)}`
        : str;
    return withoutAmount.replace(/\bcashback\s*:/giu, ' ');
  },

  removeBalanceAmounts(text) {
    const str = String(text ?? '');
    const ranges = MoneyAmountParser.candidates(str)
      .filter((c) => {
        const before = str.slice(Math.max(0, c.range.start - 80), c.range.start);
        const after = str.slice(c.range.end + 1);
        return BALANCE_BEFORE_RE.test(before) || BALANCE_AFTER_RE.test(after);
      })
      .map((c) => c.range)
      .sort((a, b) => a.start - b.start);
    const merged = [];
    for (const r of ranges) {
      if (merged.length && r.start <= merged[merged.length - 1].end) {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, r.end);
      } else {
        merged.push({ ...r });
      }
    }
    let out = str;
    for (let i = merged.length - 1; i >= 0; i--) {
      out = `${out.slice(0, merged[i].start)} ${out.slice(merged[i].end + 1)}`;
    }
    return out;
  },

  merchantOrNull(title, body) {
    const cleanTitle = String(title ?? '').trim();
    const completedTitle = /^(?:tranzac[țt]ie reu[șs]it[ăa]|successful (?:card )?transaction|(?:card )?transaction (?:successful|completed))[.!]?$/iu.test(cleanTitle);
    const source = cleanTitle && !GENERIC_TITLE_RE.test(cleanTitle) && !completedTitle ? cleanTitle : String(body ?? '');
    const withoutBalance = this.removeBalanceAmounts(source);
    const markedMatch = MERCHANT_MARKER_RE.exec(withoutBalance);
    const marked = markedMatch ? markedMatch[1] : null;
    let candidate = marked ?? withoutBalance.replace(TX_PREFIX_RE, '');
    const firstAmt = MoneyAmountParser.candidates(candidate)[0];
    if (firstAmt) candidate = candidate.slice(0, firstAmt.range.start);
    candidate = candidate
      .replace(METADATA_RE, '')
      .replace(TRAILING_STATUS_RE, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-:|,.;]+|[\s\-:|,.;]+$/g, '');
    if (!candidate || GENERIC_TITLE_RE.test(candidate) || INVALID_MERCHANT_RE.test(candidate)) return null;
    if (source === String(body ?? '') && marked === null && !TX_PREFIX_RE.test(withoutBalance)) return null;
    return candidate
      .toLowerCase()
      .split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' ');
  },

  merchant(title, body) {
    return this.merchantOrNull(title, body) ?? 'Unidentified transaction';
  },

  bankMerchantFields(body) {
    const out = [];
    for (const m of String(body ?? '').matchAll(BANK_MERCHANT_FIELD_RE)) {
      out.push(m[1].trim());
    }
    return out;
  },

  bankMerchant(body) {
    const fields = this.bankMerchantFields(body).map((f) => f.replace(METADATA_RE, '').replace(/^[\s.,]+|[\s.,]+$/g, ''));
    const byId = new Map();
    for (const f of fields) byId.set(this.merchantIdentity(f), f);
    if (byId.size !== 1) return null;
    const name = [...byId.values()][0];
    if (
      name.length < 2 ||
      name.length > 150 ||
      !/\p{L}/u.test(name) ||
      GENERIC_TITLE_RE.test(name) ||
      INVALID_BANK_MERCHANT_RE.test(name) ||
      MoneyAmountParser.candidates(name).length > 0
    ) {
      return null;
    }
    return name;
  },

  withoutBankMerchantFields(body) {
    return String(body ?? '').replace(BANK_MERCHANT_FIELD_RE, '');
  },

  bindBankAmountCurrency(body) {
    const str = String(body ?? '');
    if (MoneyAmountParser.candidates(this.removeBalanceAmounts(str)).length > 0) return str;
    const amounts = [...str.matchAll(SEPARATED_AMOUNT_RE)];
    if (amounts.length !== 1) return str;
    const currencies = [...str.matchAll(SEPARATED_CURRENCY_RE)];
    if (currencies.length !== 1) return str;
    const amt = amounts[0];
    const ccy = currencies[0][1];
    const end = amt.index + amt[0].length;
    return `${str.slice(0, amt.index)}${amt[0].trimEnd()} ${ccy}${str.slice(end)}`;
  },

  merchantIdentity(merchant) {
    return foldText(merchant).replace(/[^\p{L}\p{N}]/gu, '');
  },

  brandKey(raw) {
    const folded = foldText(raw)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    if (!folded) return '';
    const stripped = folded
      .split(' ')
      .filter((t) => t && !BRAND_NOISE_WORDS.has(t) && !/^\d+$/.test(t) && !BRANCH_CODE_RE.test(t))
      .join('');
    return stripped.length >= 2 ? stripped : this.merchantIdentity(raw);
  },

  title(bigTitle, title) {
    return String(bigTitle ?? '').trim() || String(title ?? '').trim();
  },

  body(bigText, text, lines = []) {
    return (
      String(bigText ?? '').trim() ||
      String(text ?? '').trim() ||
      [...new Set((lines || []).map((l) => String(l ?? '').trim()).filter(Boolean))].join('\n')
    );
  },
};

const FEE_BEFORE_RE = /(?:^|[^\p{L}\p{N}])(?:fee|commission|comision(?:ul)?|taxa|taxă|комиссия|ком\.)\s*(?:is|este|de)?\s*[:=–-]?\s*$/iu;
const FEE_AFTER_RE = /^[ \t]*\)?\s*(?:fee|commission|comision|комиссия)\b/iu;
const BOOKED_BEFORE_RE = /(?:^|[^\p{L}\p{N}])(?:charged|debited|billed|booked|settled|debitat[ăa]?|sum[aă]\s+debitat[ăa]|списано|к\s+списанию|итого\s+списано|total\s+debitat|total\s+charged)\s*(?:is|este|de)?\s*[:=–-]?\s*$/iu;

function isValidMoney(m) {
  return m && m.amountMinorUnits !== 0 && m.amountMinorUnits >= -LedgerValidation.MAX_MONEY && m.amountMinorUnits <= LedgerValidation.MAX_MONEY;
}

function isFeeCandidate(text, cand) {
  const before = text.slice(Math.max(0, cand.range.start - 40), cand.range.start);
  const after = text.slice(cand.range.end + 1, cand.range.end + 31);
  return FEE_BEFORE_RE.test(before) || FEE_AFTER_RE.test(after);
}

function isBookedCandidate(text, cand) {
  const before = text.slice(Math.max(0, cand.range.start - 45), cand.range.start);
  return BOOKED_BEFORE_RE.test(before);
}

function distinctMoneys(cands) {
  const map = new Map();
  for (const c of cands) map.set(`${c.money.amountMinorUnits}|${c.money.currency}`, c.money);
  return [...map.values()];
}

function resolveAmounts(transactionText, occurrences, allowFeeAndFx) {
  if (occurrences.length === 0) return { money: null, originalMoney: null, ambiguous: false };
  const withoutZeroFees = occurrences.filter((c) => !(isFeeCandidate(transactionText, c) && c.money.amountMinorUnits === 0));
  if (withoutZeroFees.length === 0) return { money: null, originalMoney: null, ambiguous: false };
  const feeOccurrences = withoutZeroFees.filter((c) => isFeeCandidate(transactionText, c));
  const nonFeeOccurrences = withoutZeroFees.filter((c) => !isFeeCandidate(transactionText, c));
  if (feeOccurrences.length === 0) {
    const distinctAll = distinctMoneys(nonFeeOccurrences);
    if (distinctAll.length === 1) {
      return { money: isValidMoney(distinctAll[0]) ? distinctAll[0] : null, originalMoney: null, ambiguous: false };
    }
  }
  if (!allowFeeAndFx || nonFeeOccurrences.length === 0) {
    return { money: null, originalMoney: null, ambiguous: true };
  }
  const distinctNonFee = distinctMoneys(nonFeeOccurrences);
  let principal;
  if (distinctNonFee.length === 1) {
    const p = distinctNonFee[0];
    if (!isValidMoney(p)) return { money: null, originalMoney: null, ambiguous: true };
    principal = { money: p, originalMoney: null, ambiguous: false };
  } else if (distinctNonFee.length === 2 && distinctNonFee[0].currency !== distinctNonFee[1].currency) {
    const bookedCands = distinctMoneys(nonFeeOccurrences.filter((c) => isBookedCandidate(transactionText, c)));
    if (bookedCands.length !== 1) return { money: null, originalMoney: null, ambiguous: true };
    const booked = bookedCands[0];
    const original = distinctNonFee.find((m) => m.currency !== booked.currency || m.amountMinorUnits !== booked.amountMinorUnits);
    if (!isValidMoney(booked) || !isValidMoney(original) || booked.amountMinorUnits > 0 || original.amountMinorUnits > 0) {
      return { money: null, originalMoney: null, ambiguous: true };
    }
    principal = { money: booked, originalMoney: original, ambiguous: false };
  } else {
    return { money: null, originalMoney: null, ambiguous: true };
  }

  if (feeOccurrences.length === 0) return principal;
  const baseMoney = principal.money;
  if (!baseMoney || baseMoney.amountMinorUnits > 0) return { money: null, originalMoney: null, ambiguous: true };
  let total = baseMoney.amountMinorUnits;
  for (const fee of feeOccurrences) {
    const m = fee.money;
    if (!isValidMoney(m) || m.amountMinorUnits > 0 || m.currency !== baseMoney.currency) {
      return { money: null, originalMoney: null, ambiguous: true };
    }
    total += m.amountMinorUnits;
    if (total < -LedgerValidation.MAX_MONEY || total > LedgerValidation.MAX_MONEY) {
      return { money: null, originalMoney: null, ambiguous: true };
    }
  }
  return { money: { amountMinorUnits: total, currency: baseMoney.currency }, originalMoney: principal.originalMoney, ambiguous: false };
}

export const NotificationCaptureParser = {
  AMBIGUOUS_LEI: 'The lei currency is ambiguous for this app. Check whether it is MDL or RON before confirming.',
  TRANSFER_REVIEW: "The destination is not identified as yours or someone else's. Ignore your own transfer, or confirm an external transfer.",
  CREDIT_REVIEW: 'Check whether this credit was income or a transfer between your accounts.',

  parse(source, title, body, notificationTimestampMs = null) {
    const tribute = source === 'MICB' && NotificationTextParser.micbTributeDebit(title, body);
    const retail = source === 'MICB' ? NotificationTextParser.micbRetail(body, tribute) : null;
    const malformedRetail = source === 'MICB' && retail === null && /^\s*plat[aă]\s+retail\b/iu.test(String(body ?? ''));
    const bankSource = BankSources.isBankSource(source);
    const original = `${title}\n${body}`;
    const possibleCashback =
      bankSource &&
      NotificationTransactionFilter.isPayment(original) &&
      !NotificationTransactionFilter.isIncoming(original) &&
      !NotificationTransactionFilter.isRefundWithoutCashback(original);
    const captureBody = retail !== null || possibleCashback ? NotificationTextParser.removeRetailCashback(body) : String(body ?? '');
    const bankFields = bankSource ? NotificationTextParser.bankMerchantFields(captureBody) : [];
    const structuredMerchant = bankFields.length > 0 ? NotificationTextParser.bankMerchant(captureBody) : null;
    const statusBody = bankFields.length > 0 ? NotificationTextParser.withoutBankMerchantFields(captureBody) : captureBody;
    const combined = `${title}\n${bankSource && retail === null ? NotificationTextParser.bindBankAmountCurrency(statusBody) : statusBody}`;

    if (source === 'MICB' && /^\s*confirma[țt]i\s+opera[țt]iunea\s*[.!]?\s*$/iu.test(String(title ?? ''))) return null;
    if ((source === 'WALLET' || source === 'APPLE_PAY') && /\bpreparing your receipt\b/iu.test(combined)) return null;
    const refund = NotificationTransactionFilter.isRefund(combined);
    const notFinal = NotificationTransactionFilter.isNotFinal(combined);
    if (
      NotificationTransactionFilter.isSelfTransfer(combined) ||
      (notFinal && !refund) ||
      NotificationTransactionFilter.isNonTransactional(combined)
    ) {
      return null;
    }
    const incoming = NotificationTransactionFilter.isIncoming(combined);
    const transfer = !tribute && NotificationTransactionFilter.isTransfer(combined);
    const payment = NotificationTransactionFilter.isPayment(combined);
    const transactionText = NotificationTextParser.removeBalanceAmounts(combined);
    const occurrences = MoneyAmountParser.candidates(transactionText);
    const ambiguousLei = source.startsWith('BANK:') && /\b(?:lei|leu|лей)\b/iu.test(transactionText);
    const multipleLines =
      captureBody
        .split(/\r?\n/)
        .filter((line) => MoneyAmountParser.candidates(NotificationTextParser.removeBalanceAmounts(line)).length > 0 && NotificationTransactionFilter.isPayment(line))
        .length > 1;
    const resolved = resolveAmounts(transactionText, occurrences, !multipleLines && !incoming && !refund && retail === null);
    const money = resolved.money;
    const credit = retail === null && !refund && (incoming || (money ? money.amountMinorUnits > 0 : false));
    if (credit && !bankSource) return null;
    if (
      occurrences.length === 0 &&
      !payment &&
      !transfer &&
      !refund &&
      !(credit && (NotificationTransactionFilter.isIdentifiedIncome(combined) || NotificationTransactionFilter.isAccountCredit(combined)))
    ) {
      return null;
    }
    const knownTitleSource =
      source === 'WALLET' || source === 'APPLE_PAY' || source === 'UP' || BankSources.known().some((b) => b.sourceId === source);
    let merchant = null;
    if (malformedRetail) {
      merchant = null;
    } else if (
      bankFields.length > 0 &&
      (structuredMerchant === null ||
        (retail !== null && NotificationTextParser.merchantIdentity(retail.merchant) !== NotificationTextParser.merchantIdentity(structuredMerchant)))
    ) {
      merchant = null;
    } else if (structuredMerchant !== null) {
      merchant = structuredMerchant;
    } else {
      merchant = retail?.merchant ?? NotificationTextParser.merchantOrNull(knownTitleSource ? title : '', captureBody);
    }
    if (merchant && merchant.length > 2000) merchant = null;

    const type = refund ? 'REFUND' : credit ? 'INCOME' : transfer ? 'TRANSFER' : 'EXPENSE';
    const retailAmount = retail !== null ? NotificationTextParser.micbRetailAmount(captureBody, tribute) : null;
    const invalidRetailAmount =
      retail !== null &&
      (retailAmount === null || !money || retailAmount.amountMinorUnits !== money.amountMinorUnits || retailAmount.currency !== money.currency);
    const retailDirectionConflict = retail !== null && (refund || incoming || (money ? money.amountMinorUnits > 0 : false));
    const debitSign = credit && occurrences.some((o) => transactionText.slice(o.range.start, o.range.end + 1).includes('-'));
    const knownIncome = credit && source !== 'UP' && NotificationTransactionFilter.isIdentifiedIncome(combined) && !transfer && !debitSign;

    let reviewReason = '';
    if (notFinal && refund) {
      reviewReason = 'This refund also has a pending, failed or cancelled status. Check the final bank entry before confirming.';
    } else if (retailDirectionConflict) {
      reviewReason = 'This alert does not clearly identify a completed purchase. Check it before confirming.';
    } else if (transfer && !credit) {
      reviewReason = this.TRANSFER_REVIEW;
    } else if (resolved.ambiguous || multipleLines) {
      reviewReason = 'Several transaction amounts or currencies are present. Check the bank entry and enter the actual amount.';
    } else if (ambiguousLei) {
      reviewReason = this.AMBIGUOUS_LEI;
    } else if (invalidRetailAmount || money === null) {
      reviewReason = 'No single valid transaction amount was found. Check the bank entry before confirming.';
    } else if (credit && !knownIncome) {
      reviewReason = this.CREDIT_REVIEW;
    } else if (knownIncome) {
      reviewReason = '';
    } else if (merchant === null) {
      reviewReason = 'The merchant could not be identified reliably. Check the notification before confirming.';
    } else if (!payment && !refund && source !== 'WALLET' && source !== 'APPLE_PAY') {
      reviewReason = 'This alert does not clearly identify a completed purchase. Check it before confirming.';
    }

    const amount =
      multipleLines || ambiguousLei || invalidRetailAmount || retailDirectionConflict || debitSign
        ? null
        : credit && money
          ? { amountMinorUnits: Math.abs(money.amountMinorUnits), currency: money.currency }
          : money;
    const originalMoney = amount === null ? null : resolved.originalMoney;
    const finalMerchant = knownIncome ? structuredMerchant || 'Income & Top-up' : merchant || 'Unidentified transaction';

    return {
      money: amount,
      merchant: finalMerchant,
      type,
      reviewReason,
      needsReview: reviewReason.length > 0,
      transactionTimestampMs: notificationTimestampMs,
      originalMoney,
    };
  },
};

function isWalletSource(source) {
  return source === 'WALLET' || source === 'APPLE_PAY';
}

export const CaptureDuplicateMatcher = {
  complementarySources(source, existingSources) {
    const existing = new Set(String(existingSources || '').split('+').filter(Boolean));
    if (existing.has(source)) return false;
    return (
      (isWalletSource(source) && existing.size === 1 && [...existing].some((s) => BankSources.isBankSource(s))) ||
      (BankSources.isBankSource(source) && existing.size === 1 && [...existing].every(isWalletSource))
    );
  },

  canMatch(source, existingSources, merchant, existingMerchant, type, existingType) {
    const existing = new Set(String(existingSources || '').split('+').filter(Boolean));
    if (existing.has(source) || type !== existingType || type === 'TRANSFER') return false;
    if (!this.complementarySources(source, existingSources)) return false;
    const id = NotificationTextParser.merchantIdentity(merchant);
    return id !== '' && id !== 'unidentifiedtransaction' && id === NotificationTextParser.merchantIdentity(existingMerchant);
  },
};

const CARD_SUFFIX_RE = /(?:[•●*]{2,}|(?:card(?:ul)?|карта|ending in)\s*[:*•-]?)\s*(\d{4})\b/giu;
const MASKED_CARD_RE = /\b\d{4}\s*\*+\s*(\d{4})\b/giu;

export const CaptureSafety = {
  UNKNOWN: 'Unidentified transaction',
  MERCHANT_REVIEW: 'The merchant could not be identified reliably. Check the notification before confirming.',
  CARD_REVIEW: 'This notification changed its card details. Check the final bank entry before confirming.',
  DEDUPE_WINDOW_MS: 180_000,

  displayMerchant(tx) {
    const known = (s) => typeof s === 'string' && s.trim().length > 0 && s.trim().toLowerCase() !== this.UNKNOWN.toLowerCase();
    if (known(tx.normalizedMerchant)) return tx.normalizedMerchant;
    if (known(tx.rawMerchant)) return tx.rawMerchant;
    return null;
  },

  cardSuffixes(text) {
    const str = String(text ?? '');
    const masked = [...str.matchAll(MASKED_CARD_RE)];
    const out = new Set();
    for (const m of str.matchAll(CARD_SUFFIX_RE)) {
      const digits = m[1];
      const digitStart = m.index + m[0].lastIndexOf(digits);
      const digitEnd = digitStart + 4;
      if (/^\s*\*/.test(str.slice(digitEnd))) continue;
      if (masked.some((mm) => mm.index <= digitEnd - 1 && mm.index + mm[0].length - 1 >= digitStart)) continue;
      out.add(digits);
    }
    for (const mm of masked) out.add(mm[1]);
    return out;
  },

  automatic(tx) {
    const sources = String(tx.sourceApp || '').split('+').filter(Boolean);
    return (
      !tx.isSimulated &&
      !tx.userConfirmed &&
      tx.deletedAt === 0 &&
      tx.captureState !== 'IGNORED' &&
      sources.length > 0 &&
      sources.every((s) => isWalletSource(s) || BankSources.isBankSource(s)) &&
      !['MANUAL', 'USER_EDIT', 'USER_SPLIT', 'LINKED_REFUND'].includes(tx.categorizationSource) &&
      !(tx.notes || '').trim() &&
      tx.refundOf == null
    );
  },

  protectedIds(snapshot) {
    const ids = new Set();
    for (const a of snapshot.allocations || []) ids.add(a.transactionId);
    for (const p of snapshot.payments || []) ids.add(p.transactionId);
    for (const t of snapshot.transactions || []) {
      if (t.refundOf != null) ids.add(t.refundOf);
    }
    return ids;
  },

  matchable(tx) {
    return (
      this.automatic(tx) &&
      tx.txType === 'EXPENSE' &&
      tx.amountMinorUnits < 0 &&
      tx.originalAmountMinorUnits < 0 &&
      (tx.captureState === 'CONFIRMED' || tx.reviewReason === this.MERCHANT_REVIEW)
    );
  },

  matches(a, b) {
    if (
      !this.matchable(a) ||
      !this.matchable(b) ||
      !CaptureDuplicateMatcher.complementarySources(a.sourceApp, b.sourceApp) ||
      Math.abs(a.timestampMs - b.timestampMs) > this.DEDUPE_WINDOW_MS
    ) {
      return false;
    }
    const sameMoney =
      (a.originalAmountMinorUnits === b.originalAmountMinorUnits && a.originalCurrency === b.originalCurrency) ||
      (a.amountMinorUnits === b.amountMinorUnits && a.currency === b.currency) ||
      (a.originalAmountMinorUnits === b.amountMinorUnits && a.originalCurrency === b.currency) ||
      (a.amountMinorUnits === b.originalAmountMinorUnits && a.currency === b.originalCurrency);
    if (!sameMoney) return false;
    const wallet = isWalletSource(a.sourceApp) ? a : b;
    const bank = wallet === a ? b : a;
    if (wallet.rawMerchant === this.UNKNOWN || wallet.captureState !== 'CONFIRMED') return false;
    const bankMerchantUnknown = bank.rawMerchant === this.UNKNOWN && bank.reviewReason === this.MERCHANT_REVIEW;
    if (bankMerchantUnknown) return true;
    if (bank.rawMerchant === this.UNKNOWN) return false;
    const walletBrand = NotificationTextParser.brandKey(wallet.rawMerchant);
    const bankBrand = NotificationTextParser.brandKey(bank.rawMerchant);
    return walletBrand !== '' && walletBrand === bankBrand;
  },

  merge(existing, incoming) {
    const wallet = isWalletSource(existing.sourceApp) ? existing : incoming;
    const bank = wallet === existing ? incoming : existing;
    const categoryOwner =
      wallet.categorizationSource !== 'USER_RULE' &&
      (['BANK_MCC', 'USER_RULE'].includes(bank.categorizationSource) ||
        (wallet.categorizationSource === 'AUTOMATIC_UNKNOWN' && bank.categorizationSource === 'MERCHANT_HISTORY'))
        ? bank
        : wallet;
    const bookedOwner =
      bank.currency !== bank.originalCurrency || bank.amountMinorUnits !== bank.originalAmountMinorUnits
        ? bank
        : existing;
    const mergedSources = [...new Set([...existing.sourceApp.split('+'), ...incoming.sourceApp.split('+')])]
      .filter(Boolean)
      .sort()
      .join('+');
    const mergedKeys = [
      ...new Set([...String(existing.notificationKeyHash || '').split('|'), ...String(incoming.notificationKeyHash || '').split('|')]),
    ]
      .filter(Boolean)
      .join('|');
    return {
      ...existing,
      rawMerchant: wallet.rawMerchant,
      normalizedMerchant: wallet.normalizedMerchant,
      amountMinorUnits: bookedOwner.amountMinorUnits,
      currency: bookedOwner.currency,
      originalAmountMinorUnits: bookedOwner.originalAmountMinorUnits,
      originalCurrency: bookedOwner.originalCurrency,
      category: categoryOwner.category,
      categorizationSource: categoryOwner.categorizationSource,
      categoryNeedsReview: categoryOwner.categoryNeedsReview,
      sourceApp: mergedSources,
      notificationKeyHash: mergedKeys,
      // Always prefer physical bank cardLast4 over Wallet/Apple Pay DPAN!
      cardLast4: bank.cardLast4 ?? existing.cardLast4 ?? incoming.cardLast4 ?? null,
      captureState: 'CONFIRMED',
      reviewReason: '',
    };
  },
};

const LEI_WORD_RE = /(?<![\p{L}\p{N}_])(?:lei|leu|лей)(?![\p{L}\p{N}_])/giu;
const TRAILING_NOISE_RE = /\s+(?:card|карта|sold|disponibil|остаток|balance|\*{2,}|••••).*$/iu;

export const BankTemplateEngine = {
  LAB_PRESETS: Object.freeze([
    { sourceId: 'MAIB', chipLabel: 'maib', title: 'maibank', body: 'Achitare POS 145.50 MDL la LINELLA, card •••• 4821. Sold: 2 350.00 MDL' },
    { sourceId: 'VB', chipLabel: 'Victoriabank', title: 'Victoriabank', body: 'Plata 89.00 MDL la TUCANO COFFEE, card **** 1904. Disponibil: 1 120.00 MDL' },
    { sourceId: 'MICB', chipLabel: 'MICB', title: 'Moldindconbank', body: 'Plata retail -210.00 MDL la KAUFLAND, card 5168****7312. Sold: 4 500.00 MDL' },
    { sourceId: 'OTP', chipLabel: 'OTP', title: 'OTP Bank', body: 'Payment 64.00 MDL at ROMPETROL, card •••• 3390. Balance: 890.00 MDL' },
    { sourceId: 'UP', chipLabel: 'Up Mobil', title: 'Up Mobil', body: 'Plata 115.00 MDL la ANDYS PIZZA, card •••• 5501. Sold: 640.00 MDL' },
    { sourceId: 'APPLE_PAY', chipLabel: 'Apple Pay', title: 'Apple Pay', body: 'Paid 42.50 MDL at Starbucks with card •••• 8812' },
  ]),

  extractCustomMerchant(text, prefix) {
    const cleanPrefix = String(prefix ?? '').trim();
    if (!cleanPrefix || cleanPrefix.length > 40 || /[\x00-\x1f\x7f]/.test(cleanPrefix)) return null;
    const re = new RegExp(`${escapeRegex(cleanPrefix)}\\s*([^\\n\\r,;•|]{2,60})`, 'iu');
    const m = re.exec(String(text ?? '').slice(0, 1500));
    if (!m) return null;
    const cleaned = m[1].replace(TRAILING_NOISE_RE, '').trim();
    return cleaned.length >= 2 ? cleaned : null;
  },

  parse(source, title, body, notificationTimestampMs = null, template = null) {
    const safeTitle = String(title ?? '').slice(0, 300);
    const safeBody = String(body ?? '').slice(0, 1200);
    const combined = `${safeTitle}\n${safeBody}`;
    const ignore = (template?.ignorePhrase || '').trim();
    if (ignore.length >= 3 && combined.toLowerCase().includes(ignore.toLowerCase())) return null;
    const leiCurrency = (template?.defaultLeiCurrency || '').trim();
    const rewriteLei = (leiCurrency === 'MDL' || leiCurrency === 'RON') && source.startsWith('BANK:');
    const effectiveTitle = rewriteLei ? safeTitle.replace(LEI_WORD_RE, leiCurrency) : safeTitle;
    const effectiveBody = rewriteLei ? safeBody.replace(LEI_WORD_RE, leiCurrency) : safeBody;
    const base = NotificationCaptureParser.parse(source, effectiveTitle, effectiveBody, notificationTimestampMs);
    if (!base) return null;
    const prefix = (template?.merchantPrefix || '').trim();
    const unidentified =
      !base.merchant ||
      base.merchant.toLowerCase() === CaptureSafety.UNKNOWN.toLowerCase() ||
      base.reviewReason === CaptureSafety.MERCHANT_REVIEW;
    if (prefix && unidentified) {
      const customMerchant = this.extractCustomMerchant(combined, prefix);
      if (customMerchant) {
        const clearedReason = base.reviewReason === CaptureSafety.MERCHANT_REVIEW && base.money !== null ? '' : base.reviewReason;
        return { ...base, merchant: customMerchant, reviewReason: clearedReason, needsReview: clearedReason.length > 0 };
      }
    }
    return base;
  },

  preview(source, title, body, template = null) {
    const decision = this.parse(source, title, body, null, template);
    const suffixes = [...CaptureSafety.cardSuffixes(`${title}\n${body}`)];
    const cardLast4 = suffixes.length === 1 ? suffixes[0] : null;
    if (!decision) {
      return { outcome: 'IGNORED', decision: null, category: '', cardLast4 };
    }
    const baseCat = CategoryEngine.decide(decision.merchant, decision.type, null);
    const cat = BankCategoryEvidence.prefer(source, `${title}\n${body}`, decision.type, baseCat);
    return {
      outcome: decision.needsReview ? 'REVIEW' : 'CONFIRMED',
      decision,
      category: cat.category,
      cardLast4,
    };
  },
};

/**
 * Parses iOS Shortcuts deep-link capture URLs (`?capture=1&...` or `#capture?...`):
 * 1) Structured Apple Pay Wallet Automation params: merchant, amount, currency, card, source, type, date, notes
 * 2) Raw Bank SMS Automation params: text/body, title, source
 */
export function parseCaptureUrl(urlOrSearch, rules = [], nowMs = Date.now()) {
  if (!urlOrSearch || typeof urlOrSearch !== 'string') return null;
  let params;
  const trimmed = urlOrSearch.trim();
  const hashIdx = trimmed.indexOf('#capture?');
  if (hashIdx >= 0) {
    params = new URLSearchParams(trimmed.slice(hashIdx + '#capture?'.length));
  } else {
    const qIdx = trimmed.indexOf('?');
    const query = qIdx >= 0 ? trimmed.slice(qIdx + 1).split('#')[0] : trimmed;
    params = new URLSearchParams(query);
    if (params.get('capture') !== '1' && !trimmed.startsWith('kiwiwallet://capture')) return null;
  }

  const rawText = (params.get('text') || params.get('body') || '').trim();
  const rawTitle = (params.get('title') || '').trim();
  const sourceParam = (params.get('source') || '').trim().toUpperCase();
  const tsParam = params.get('ts') || params.get('date');
  const parsedTs = tsParam ? (/^\d{10,13}$/.test(tsParam) ? Number(tsParam) : Date.parse(tsParam)) : NaN;
  const timestampMs = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : nowMs;

  // Mode 1: Raw bank SMS / notification text
  if (rawText) {
    const detectedSource = sourceParam || detectSmsSource(`${rawTitle}\n${rawText}`) || 'MAIB';
    const decision = NotificationCaptureParser.parse(detectedSource, rawTitle, rawText, timestampMs);
    if (!decision) return null;
    const suffixes = [...CaptureSafety.cardSuffixes(`${rawTitle}\n${rawText}`)];
    const cardLast4 = suffixes.length === 1 ? suffixes[0] : null;
    const rule = CategoryEngine.matchingRule(decision.merchant, rules);
    const baseCat = CategoryEngine.decide(decision.merchant, decision.type, rule);
    const cat = BankCategoryEvidence.prefer(detectedSource, `${rawTitle}\n${rawText}`, decision.type, baseCat);
    const money = decision.money || { amountMinorUnits: 0, currency: 'MDL' };
    const orig = decision.originalMoney || money;
    const dedupHash = `ios-sms:${sha256Hex(`${detectedSource}|${rawTitle}|${rawText}|${Math.floor(timestampMs / 60_000)}`)}`;
    return makeTransaction({
      dedupHash,
      timestampMs,
      rawMerchant: decision.merchant,
      normalizedMerchant: decision.merchant,
      amountMinorUnits: money.amountMinorUnits,
      originalAmountMinorUnits: orig.amountMinorUnits,
      currency: money.currency,
      originalCurrency: orig.currency,
      cardLast4,
      category: cat.category,
      categorizationSource: cat.provenance,
      sourceApp: detectedSource,
      txType: decision.type,
      notificationKeyHash: `sms:${sha256Hex(`${detectedSource}|${rawText}`)}`,
      captureState: decision.needsReview ? 'REVIEW' : 'CONFIRMED',
      reviewReason: decision.reviewReason,
      userConfirmed: false,
      notes: (params.get('notes') || '').slice(0, 500),
      categoryNeedsReview: cat.needsReview,
    });
  }

  // Mode 2: Structured Apple Pay / Shortcuts parameters
  const merchantRaw = (params.get('merchant') || '').trim();
  const amountRaw = (params.get('amount') || '').trim();
  if (!merchantRaw && !amountRaw) return null;

  let amountMinor = MoneyAmountParser.parseManualMinor(amountRaw.replace(/^[+-]/, ''), false);
  let currency = (params.get('currency') || '').trim().toUpperCase();
  if (amountMinor === null) {
    const parsedMoney = MoneyAmountParser.parse(amountRaw);
    if (parsedMoney) {
      amountMinor = Math.abs(parsedMoney.amountMinorUnits);
      if (!currency) currency = parsedMoney.currency;
    }
  }
  if (!LedgerValidation.currencies.has(currency)) currency = 'MDL';
  const typeParam = (params.get('type') || 'EXPENSE').trim().toUpperCase();
  const txType = LedgerValidation.types.has(typeParam) ? typeParam : 'EXPENSE';
  const signedAmount = amountMinor == null ? 0 : txType === 'INCOME' || txType === 'REFUND' ? amountMinor : -amountMinor;
  const merchant = merchantRaw || CaptureSafety.UNKNOWN;
  const cardRaw = (params.get('card') || '').replace(/\D/g, '');
  const cardLast4 = cardRaw.length >= 4 ? cardRaw.slice(-4) : null;
  const sourceApp = sourceParam || 'APPLE_PAY';
  const rule = CategoryEngine.matchingRule(merchant, rules);
  const cat = CategoryEngine.decide(merchant, txType, rule);
  const needsReview = signedAmount === 0 || merchant === CaptureSafety.UNKNOWN;
  const reviewReason =
    signedAmount === 0
      ? 'No single valid transaction amount was found. Check the bank entry before confirming.'
      : merchant === CaptureSafety.UNKNOWN
        ? CaptureSafety.MERCHANT_REVIEW
        : '';
  const dedupHash = `ios-shortcut:${sha256Hex(`${sourceApp}|${merchant}|${signedAmount}|${currency}|${cardLast4 || ''}|${Math.floor(timestampMs / 60_000)}`)}`;
  return makeTransaction({
    dedupHash,
    timestampMs,
    rawMerchant: merchant,
    normalizedMerchant: merchant,
    amountMinorUnits: signedAmount,
    originalAmountMinorUnits: signedAmount,
    currency,
    originalCurrency: currency,
    cardLast4,
    category: cat.category,
    categorizationSource: cat.provenance,
    sourceApp,
    txType,
    notificationKeyHash: `shortcut:${sha256Hex(`${sourceApp}|${merchant}|${signedAmount}|${currency}`)}`,
    captureState: needsReview ? 'REVIEW' : 'CONFIRMED',
    reviewReason,
    userConfirmed: false,
    notes: (params.get('notes') || '').slice(0, 500),
    categoryNeedsReview: cat.needsReview,
  });
}

function detectSmsSource(text) {
  const f = foldText(text);
  if (/\bmaib(?:ank)?\b/.test(f)) return 'MAIB';
  if (/\b(?:micb|moldindconbank)\b/.test(f)) return 'MICB';
  if (/\b(?:victoriabank|vb24)\b/.test(f)) return 'VB';
  if (/\b(?:otp|mobiasbanca)\b/.test(f)) return 'OTP';
  if (/\b(?:fincombank|fincompay)\b/.test(f)) return 'FINCOM';
  if (/\bprocredit\b/.test(f)) return 'PROCREDIT';
  if (/\beximbank\b/.test(f)) return 'EXIM';
  if (/\b(?:energbank|myenergbank)\b/.test(f)) return 'ENERG';
  if (/\b(?:eurocreditbank|ecbank)\b/.test(f)) return 'ECB';
  if (/\b(?:comertbank|cb personal)\b/.test(f)) return 'COMERT';
  if (/\b(?:up mobil|up moldova|up dejun)\b/.test(f)) return 'UP';
  return null;
}
