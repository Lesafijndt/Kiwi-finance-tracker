// Kiwi Finance 9.2.0 — Categorization Engine (1:1 port of Android CategoryEngine,
// BankCategoryEvidence, MerchantCategoryMemory, ReceiptCategoryEvidence, BankSources).

export const BankSources = {
  catalog: Object.freeze([
    { packageName: 'md.micb.mwb.prod', sourceId: 'MICB', label: 'Moldindconbank', builtIn: true },
    { packageName: 'md.mobiasbanca.otpdirekt', sourceId: 'OTP', label: 'OTP Bank', builtIn: true },
    { packageName: 'md.maib.maibank', sourceId: 'MAIB', label: 'maibank', builtIn: true },
    { packageName: 'com.victoriabank.mobilebank', sourceId: 'VB', label: 'Victoriabank · VB24', builtIn: true },
    { packageName: 'md.fincombank.fincompay', sourceId: 'FINCOM', label: 'FinComPay', builtIn: true },
    { packageName: 'com.quipugmbh.mba.moldova', sourceId: 'PROCREDIT', label: 'ProCredit Bank Moldova', builtIn: true },
    { packageName: 'bankflex.android.per.exim.prod.x2_0', sourceId: 'EXIM', label: 'EXIMBANK', builtIn: true },
    { packageName: 'md.enb.enbank', sourceId: 'ENERG', label: 'MyEnergBank', builtIn: true },
    { packageName: 'md.ecb.ecbank', sourceId: 'ECB', label: 'EuroCreditBank · ECBank', builtIn: true },
    { packageName: 'com.dvh.android.shell.mercury.prod', sourceId: 'COMERT', label: 'Comerțbank · CB Personal', builtIn: true },
  ]),
  _packagePattern: /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/,
  known() {
    return [...this.catalog];
  },
  validPackage(value) {
    return typeof value === 'string' && value.length <= 200 && this._packagePattern.test(value);
  },
  isBankSource(sourceId) {
    if (typeof sourceId !== 'string') return false;
    if (sourceId === 'UP') return true;
    if (this.catalog.some((app) => app.sourceId === sourceId)) return true;
    return sourceId.startsWith('BANK:') && this.validPackage(sourceId.slice(5));
  },
  displayName(sourceId) {
    const found = this.catalog.find((app) => app.sourceId === sourceId);
    if (found) return found.label;
    if (sourceId === 'UP') return 'Up Mobil Moldova';
    if (sourceId === 'WALLET') return 'Wallet';
    if (sourceId === 'APPLE_PAY') return 'Apple Pay';
    if (sourceId === 'CASH') return 'Cash';
    if (sourceId === 'STATEMENT') return 'Statement';
    if (typeof sourceId === 'string' && sourceId.startsWith('BANK:') && this.validPackage(sourceId.slice(5))) {
      return sourceId.slice(5);
    }
    return sourceId || '';
  },
};

function foldText(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

const MIXED_MARKETPLACES = new Set([
  'glovo', 'glovoapp', 'tribute', 'amazon', 'temu', 'aliexpress', 'google', 'paypal', 'steam', 'metro',
]);

const BRAND_NOISE_TOKENS = new Set([
  'srl', 'sa', 'ii', 'ics', 'im', 'sc', 'ooo', 'ltd', 'llc', 'inc', 'gmbh',
  'chisinau', 'kishinev', 'balti', 'orhei', 'cahul', 'ungheni', 'comrat',
  'moldova', 'mda', 'md', 'romania', 'ro',
  'branch', 'store', 'filiala', 'fil', 'magazin', 'mag', 'punct', 'nr', 'no', 'pos', 'terminal', 'term',
]);

const MERCHANTS_RAW = {
  Groceries: [
    'linella', 'kaufland', 'nr1', 'nr 1', 'lidl', 'carrefour', 'fidesco', 'green hills',
    'velmart', 'vellmart', 'fourchette', 'rogob', 'pegas', 'nivalli', 'local discounter',
    'market jardi', 'линэла', 'кауфланд',
    'bonus', 'alcomarket', 'alco market', 'dulcinella', 'franzeluta', 'panilino', 'slavena',
  ],
  'Dining & Coffee': [
    'tucano', 'starbucks', 'mcdonalds', 'mcdonald', 'kfc', 'la placinte', 'andys', 'andy s',
    'sushisamb', 'granier', 'coffee', 'cafe', 'pizza', 'restaurant', 'bistro', 'oliva md', 'andersen md',
    'dodo pizza', 'dodo', 'creme de la creme', 'salad box', 'sushi house', 'esushi', 'pizza mania',
    'star kebab', 'starkebab', 'trattoria', 'keller holz',
  ],
  'Transport & Fuel': [
    'rompetrol', 'lukoil', 'petrom', 'bemol', 'tirex', 'uber', 'bolt', 'rtec', 'parking', 'parcare',
    'vento', 'flyone', 'fly one', 'hisky', 'hi sky', 'wizz air', 'wizzair', 'air moldova', 'tarom', 'ryanair',
    'nowa oil', 'avante',
  ],
  Subscriptions: ['netflix', 'spotify', 'youtube premium', 'google one', 'icloud', 'openai', 'patreon', 'disney plus'],
  Utilities: [
    'moldcell', 'moldtelecom', 'starnet', 'premier energy', 'termoelectrica', 'apa canal', 'moldovagaz',
    'orange', 'orange moldova', 'orange md', 'infocom', 'fee nord', 'feenord', 'red nord', 'rednord',
  ],
  Health: [
    'farmacia', 'аптека', 'hippocrates', 'felicia', 'invitro', 'synevo', 'medpark', 'aquaterra',
    'ff md', 'optica familiei', 'dita hyper farmacie',
    'farmacia familiei', 'farmacia orient', 'sanfarm', 'farmacia elody', 'alfa diagnostica', 'eurolab',
  ],
  Shopping: [
    'zara', 'bershka', 'jysk', 'darwin', 'supraten', 'enter online',
    'ultra', 'maximum', 'bomba', 'lc waikiki', 'waikiki', 'defacto', 'reserved', 'sinsay',
    'new yorker', 'newyorker', 'sportlandia', 'pandashop', 'smadshop', 'librarius', 'carturesti', 'nanu market',
  ],
  'Cash & ATM': ['atm', 'bancomat', 'retragere numerar', 'банкомат'],
};

const MERCHANTS = Object.fromEntries(
  Object.entries(MERCHANTS_RAW).map(([cat, list]) => [cat, list.map(foldText)]),
);

const CONTEXT_ALIASES_RAW = {
  Groceries: [
    'supermarket', 'supermarketul', 'supermarche', 'супермаркет', 'продукты', 'alimentara',
    'magazin alimentar', 'produse alimentare', 'online groceries',
  ],
  'Dining & Coffee': [
    'coffee', 'cafe', 'pizza', 'restaurant', 'bistro', 'uber eats', 'bolt food', 'food delivery',
    'livrare mancare', 'доставка еды', 'кафе', 'кофейня', 'ресторан', 'пицца', 'cafenea',
    'restaurantul', 'cafeteria', 'cantina', 'pizzerie', 'pizzeria', 'столовая',
  ],
  'Transport & Fuel': [
    'hip car', 'itaxi', 'i taxi', 'letz', 'teleport md', 'yandex go', 'яндекс go', 'яндекс го',
    'taxi', 'такси', 'benzinarie', 'автозаправка',
    'car wash', 'spalatorie auto', 'автомойка', 'train ticket', 'bilet de tren', 'железнодорожный билет',
    'flight ticket', 'bilet de avion', 'авиабилет', 'car rental', 'inchirieri auto', 'аренда авто',
    'bus ticket', 'bilet de autobuz', 'билет на автобус', 'ev charging', 'statie de incarcare',
  ],
  Subscriptions: ['youtube music', 'google youtube premium', 'chatgpt', 'chat gpt', 'abonament', 'subscription', 'подписка'],
  Utilities: [
    'factura energie', 'energie electrica', 'internet provider', 'коммунальные услуги',
    'water utility', 'factura apa', 'водоснабжение', 'счет за воду', 'natural gas bill', 'factura gaze',
    'factura internet', 'internet bill', 'оплата интернета',
  ],
  Health: [
    'farmacia', 'аптека', 'pharmacy', 'clinic', 'farmacie', 'farmacie online', 'clinica', 'клиника',
    'stomatologie', 'стоматология', 'laborator medical', 'medical laboratory', 'медицинская лаборатория',
    'центр диагностики', 'analize medicale', 'clinica veterinara', 'veterinary clinic', 'ветеринарная клиника',
    'optica medicala', 'optical store', 'салон оптики',
  ],
  Shopping: [
    'bookstore', 'book shop', 'librarie', 'книжный магазин', 'florist', 'florarie', 'цветочный магазин',
    'clothing store', 'magazin de haine', 'магазин одежды', 'electronics store', 'magazin de electronice',
    'магазин электроники', 'steam games', 'steampowered com', 'app store purchase', 'google play games',
    'pet shop', 'magazin pentru animale', 'зоомагазин', 'materiale de constructii', 'building supplies', 'стройматериалы',
  ],
};

const CONTEXT_ALIASES = Object.fromEntries(
  Object.entries(CONTEXT_ALIASES_RAW).map(([cat, list]) => [cat, list.map(foldText)]),
);

function containsPhrase(text, phrase) {
  return ` ${text} `.includes(` ${phrase} `);
}

function classificationSurface(raw) {
  const normalized = foldText(raw).trim();
  const unwrapped = normalized.replace(
    /^(?:(?:(?:pos|payment|purchase|paid|plata|achitare|оплата|покупка)(?:\s+(?:at|la))?\s+)|(?:(?:sumup|sq|paypal|tst|stripe)\s*\*\s*))+/u,
    '',
  );
  return unwrapped
    .replace(/https?:\/\/|www\./gu, '')
    .replace(/(?<=\p{L})['’](?=\p{L})/gu, '')
    .replace(/\s+(?:branch|store|filiala|magazin)\s*#?\s*\d+$/u, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const FOOD_SERVICE_RE = /\b(?:uber eats|bolt food)\b/g;
const LOCAL_GROCERY_RE = /^local (?:md|\d{1,4})$/;

export const CategoryEngine = {
  categories: Object.freeze([
    'Groceries', 'Dining & Coffee', 'Transport & Fuel', 'Transfers & P2P', 'Cash & ATM',
    'Subscriptions', 'Shopping', 'Utilities', 'Health', 'Income & Top-up', 'Other',
  ]),

  identity(raw) {
    return foldText(raw)
      .replace(/^(?:(?:pos|payment|purchase|paid|plata|achitare|оплата|покупка)(?:\s+(?:at|la))?\s+)+/u, '')
      .replace(/^(?:sumup|sq|paypal|tst)\s*\*\s*/u, '')
      .replace(/\s+#\d+$/u, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  },

  brandIdentity(raw) {
    const base = classificationSurface(raw);
    if (!base) return '';
    const tokens = base.split(' ').filter((token) =>
      token.length > 0 && !BRAND_NOISE_TOKENS.has(token) && !/^\d+$/.test(token),
    );
    const stripped = tokens.join(' ').trim();
    if (!stripped || MIXED_MARKETPLACES.has(stripped)) return this.identity(raw);
    return stripped;
  },

  decide(merchant, type, rule = null) {
    if (rule) return { category: rule.targetCategory, provenance: 'USER_RULE', needsReview: false };
    if (type === 'INCOME') return { category: 'Income & Top-up', provenance: 'TRANSACTION_TYPE', needsReview: false };
    if (type === 'TRANSFER') return { category: 'Transfers & P2P', provenance: 'TRANSACTION_TYPE', needsReview: false };
    const key = classificationSurface(merchant);
    if (key === 'local' || LOCAL_GROCERY_RE.test(key)) {
      return { category: 'Groceries', provenance: 'MERCHANT_MATCH', needsReview: false };
    }
    const evidence = key.replace(FOOD_SERVICE_RE, ' food delivery ');
    const allCats = new Set([...Object.keys(MERCHANTS), ...Object.keys(CONTEXT_ALIASES)]);
    const matches = new Set();
    for (const category of allCats) {
      const aliases = [...(MERCHANTS[category] || []), ...(CONTEXT_ALIASES[category] || [])];
      if (aliases.some((alias) => containsPhrase(evidence, alias))) {
        matches.add(category);
      }
    }
    let mixed = false;
    for (const m of MIXED_MARKETPLACES) {
      if (containsPhrase(key, m)) {
        mixed = true;
        break;
      }
    }
    const descriptors = new Set();
    for (const [category, aliases] of Object.entries(CONTEXT_ALIASES)) {
      if (aliases.some((alias) => containsPhrase(evidence, alias))) {
        descriptors.add(category);
      }
    }
    if (['google one', 'youtube premium', 'amazon prime'].some((p) => containsPhrase(key, p))) {
      descriptors.add('Subscriptions');
    }
    const effectiveMatches = new Set([...matches, ...descriptors]);
    let resolvedMatches = effectiveMatches;
    if (
      effectiveMatches.size === 2 &&
      effectiveMatches.has('Subscriptions') &&
      ['abonament', 'subscription', 'подписка'].some((p) => containsPhrase(key, p)) &&
      !(MERCHANTS.Subscriptions || []).some((p) => containsPhrase(key, p)) &&
      !['chatgpt', 'chat gpt', 'youtube music', 'google one', 'amazon prime'].some((p) => containsPhrase(key, p))
    ) {
      resolvedMatches = new Set([...effectiveMatches].filter((c) => c !== 'Subscriptions'));
    }
    if (resolvedMatches.size > 1) return { category: 'Other', provenance: 'AUTOMATIC_CONFLICT', needsReview: false };
    if (mixed && descriptors.size === 0) return { category: 'Other', provenance: 'AUTOMATIC_MIXED_MERCHANT', needsReview: false };
    if (resolvedMatches.size === 1) {
      return { category: [...resolvedMatches][0], provenance: 'MERCHANT_MATCH', needsReview: false };
    }
    return { category: 'Other', provenance: 'AUTOMATIC_UNKNOWN', needsReview: false };
  },

  matchingRule(merchant, rules) {
    if (!Array.isArray(rules) || rules.length === 0) return null;
    const exactKey = this.identity(merchant);
    const exact = rules.filter((r) => this.identity(r.normalizedMerchant) === exactKey);
    if (exact.length > 0) {
      const distinct = new Set(exact.map((r) => r.targetCategory));
      return distinct.size === 1 ? exact[0] : null;
    }
    const brand = this.brandIdentity(merchant);
    if (brand.length < 3 || !/\p{L}/u.test(brand) || MIXED_MARKETPLACES.has(brand)) return null;
    const brandMatches = rules.filter((r) => this.brandIdentity(r.normalizedMerchant) === brand);
    if (brandMatches.length === 0) return null;
    const distinct = new Set(brandMatches.map((r) => r.targetCategory));
    return distinct.size === 1 ? brandMatches[0] : null;
  },
};

const MCC_FIELD_RE = /(?:^|[.;,|]\s*)[ \t]*MCC[ \t]*[:=][ \t]*(\d{4})(?!\d)(?=[ \t]*(?:[.;,|]|\r?$))/gim;
const PURCHASE_TYPE_RE = /(?:^|[;|][ \t]*)(?:purchase type|order type|tip (?:de )?(?:cump[aă]r[aă]tur[aă]|comand[aă])|тип (?:покупки|заказа))[ \t]*[:=][ \t]*([^;|\r\n]{1,100})(?=[;|\r\n]|$)/gimu;
const UP_GROCERY_RE = /(?:alimentar|market|pan|paine|fruct|legum|carne|lactat|produs|brutari)/i;
const PROTECTED_SOURCES = new Set([
  'USER_RULE', 'USER_EDIT', 'MANUAL', 'USER_SPLIT', 'LINKED_REFUND', 'RECEIPT_ITEMS', 'STATEMENT_MCC',
]);

const MCC_CATEGORIES = Object.freeze({
  5411: 'Groceries', 5422: 'Groceries', 5441: 'Groceries',
  5451: 'Groceries', 5462: 'Groceries', 5499: 'Groceries', 5921: 'Groceries',
  5811: 'Dining & Coffee', 5812: 'Dining & Coffee', 5813: 'Dining & Coffee', 5814: 'Dining & Coffee',
  5815: 'Subscriptions', 5816: 'Shopping', 5817: 'Subscriptions', 5818: 'Subscriptions',
  4111: 'Transport & Fuel', 4112: 'Transport & Fuel', 4121: 'Transport & Fuel', 4131: 'Transport & Fuel',
  4511: 'Transport & Fuel', 4784: 'Transport & Fuel', 4789: 'Transport & Fuel',
  5541: 'Transport & Fuel', 5542: 'Transport & Fuel', 7512: 'Transport & Fuel',
  7523: 'Transport & Fuel', 7542: 'Transport & Fuel',
  '0742': 'Health', 5912: 'Health', 7997: 'Health',
  8011: 'Health', 8021: 'Health',
  8041: 'Health', 8042: 'Health', 8043: 'Health', 8049: 'Health',
  8062: 'Health', 8071: 'Health', 8099: 'Health',
  4812: 'Utilities', 4814: 'Utilities', 4816: 'Utilities', 4899: 'Utilities', 4900: 'Utilities',
  5200: 'Shopping', 5211: 'Shopping', 5311: 'Shopping', 5331: 'Shopping', 5399: 'Shopping',
  5651: 'Shopping', 5661: 'Shopping', 5691: 'Shopping', 5712: 'Shopping', 5732: 'Shopping',
  5941: 'Shopping', 5942: 'Shopping', 5944: 'Shopping', 5945: 'Shopping',
  5947: 'Shopping', 5977: 'Shopping', 5992: 'Shopping', 5995: 'Shopping',
  6010: 'Cash & ATM', 6011: 'Cash & ATM',
});

function extractMccCodes(body) {
  const out = [];
  for (const m of String(body ?? '').matchAll(MCC_FIELD_RE)) {
    out.push(m[1]);
  }
  return out;
}

function agreedMccCategory(codes) {
  const mapped = new Set(codes.map((c) => MCC_CATEGORIES[c] ?? null));
  if (mapped.size !== 1) return null;
  const only = [...mapped][0];
  return only || null;
}

function chooseBankEvidence(texts, type, fallback) {
  const codes = texts.flatMap(extractMccCodes);
  if (codes.length > 0) {
    const agreed = agreedMccCategory(codes);
    return agreed ? { category: agreed, provenance: 'BANK_MCC', needsReview: false } : fallback;
  }
  if (type !== 'EXPENSE' || !['AUTOMATIC_UNKNOWN', 'AUTOMATIC_MIXED_MERCHANT'].includes(fallback.provenance)) {
    return fallback;
  }
  const descriptions = new Set();
  for (const text of texts) {
    for (const m of String(text ?? '').matchAll(PURCHASE_TYPE_RE)) {
      descriptions.add(CategoryEngine.decide(m[1], type).category);
    }
  }
  if (descriptions.size === 1) {
    const only = [...descriptions][0];
    if (only !== 'Other' && only !== 'Cash & ATM') {
      return { category: only, provenance: 'BANK_PURCHASE_TYPE', needsReview: false };
    }
  }
  return fallback;
}

export const BankCategoryEvidence = {
  categories: MCC_CATEGORIES,

  upMealCard(merchantOrNote) {
    const folded = foldText(merchantOrNote);
    const category = UP_GROCERY_RE.test(folded) ? 'Groceries' : 'Dining & Coffee';
    return { category, provenance: 'UP_MEAL_CARD', needsReview: false };
  },

  prefer(bankSource, body, type, fallback) {
    if ((type !== 'EXPENSE' && type !== 'REFUND') || PROTECTED_SOURCES.has(fallback.provenance)) {
      return fallback;
    }
    if (BankSources.isBankSource(bankSource)) {
      const resolved = chooseBankEvidence([body], type, fallback);
      if (resolved !== fallback) return resolved;
    }
    if (bankSource === 'UP' && type === 'EXPENSE' && fallback.provenance === 'AUTOMATIC_UNKNOWN') {
      return this.upMealCard(body);
    }
    return fallback;
  },

  preferEvents(events, type, fallback) {
    if ((type !== 'EXPENSE' && type !== 'REFUND') || PROTECTED_SOURCES.has(fallback.provenance)) {
      return fallback;
    }
    const bankTexts = (events || []).filter((e) => BankSources.isBankSource(e.source)).map((e) => `${e.title ?? ''}\n${e.body ?? ''}`);
    const resolved = chooseBankEvidence(bankTexts, type, fallback);
    if (resolved !== fallback) return resolved;
    if (type === 'EXPENSE' && fallback.provenance === 'AUTOMATIC_UNKNOWN' && (events || []).some((e) => e.source === 'UP')) {
      return this.upMealCard(events.map((e) => `${e.title ?? ''} ${e.body ?? ''}`).join(' '));
    }
    return fallback;
  },

  fromStatement(code, type, fallback) {
    if ((type !== 'EXPENSE' && type !== 'REFUND') || PROTECTED_SOURCES.has(fallback.provenance)) {
      return fallback;
    }
    const category = MCC_CATEGORIES[String(code ?? '').trim()];
    if (!category) return fallback;
    return { category, provenance: 'STATEMENT_MCC', needsReview: false };
  },
};

const DAY_MS = 86_400_000;
const CODE_SOURCES = new Set(['BANK_MCC', 'STATEMENT_MCC']);
const MANUAL_LEARNING_SOURCES = new Set(['USER_EDIT', 'MANUAL']);
const EXCLUDED_MEMORY_CATEGORIES = new Set(['Other', 'Income & Top-up', 'Transfers & P2P']);
const EXPLICIT_CHOICES = new Set(['USER_EDIT', 'USER_RULE', 'MANUAL']);
const GENERIC_NAMES = new Set([
  'unknown', 'unknown merchant', 'unidentified transaction', 'merchant', 'payment',
  'purchase', 'card payment', 'pos', 'shop', 'store', 'online', 'transaction', 'retail', 'bank',
]);

export class MerchantCategoryMemory {
  constructor(rows = []) {
    this._purchases = new Map();
    for (const row of rows) {
      if (
        row.txType === 'EXPENSE' &&
        row.amountMinorUnits < 0 &&
        row.originalAmountMinorUnits < 0 &&
        !row.isSimulated &&
        row.deletedAt === 0 &&
        row.captureState === 'CONFIRMED' &&
        !row.categoryNeedsReview &&
        !(row.reviewReason || '').trim() &&
        row.refundOf == null
      ) {
        const k = CategoryEngine.brandIdentity(
          CODE_SOURCES.has(row.categorizationSource) ? row.rawMerchant : row.normalizedMerchant,
        );
        if (!this._purchases.has(k)) this._purchases.set(k, []);
        this._purchases.get(k).push(row);
      }
    }
  }

  _eligibleName(name) {
    if (name.length < 3 || !/\p{L}/u.test(name) || GENERIC_NAMES.has(name)) return false;
    for (const m of MIXED_MARKETPLACES) {
      if (` ${name} `.includes(` ${m} `)) return false;
    }
    return true;
  }

  suggest(merchant, type, fallback, timestampMs, retrospective = false) {
    if (
      type !== 'EXPENSE' ||
      fallback.category !== 'Other' ||
      fallback.provenance !== 'AUTOMATIC_UNKNOWN' ||
      fallback.needsReview
    ) {
      return fallback;
    }
    const merchantKey = CategoryEngine.brandIdentity(merchant);
    if (!this._eligibleName(merchantKey)) return fallback;
    const all = this._purchases.get(merchantKey) || [];
    const history = all.filter(
      (row) =>
        row.timestampMs < timestampMs ||
        (retrospective && row.timestampMs > timestampMs && row.timestampMs - timestampMs <= 180 * DAY_MS),
    );
    const validCats = new Set(CategoryEngine.categories);
    const seeds = history.filter((row) => {
      const sources = String(row.sourceApp || '').split('+');
      const trustedAlert =
        !row.userConfirmed &&
        sources.some((s) => BankSources.isBankSource(s)) &&
        sources.every((s) => s === 'WALLET' || s === 'APPLE_PAY' || BankSources.isBankSource(s));
      const codedStatement =
        row.categorizationSource === 'STATEMENT_MCC' &&
        row.sourceApp === 'STATEMENT' &&
        String(row.dedupHash || '').startsWith('statement:') &&
        row.rawMerchant === row.normalizedMerchant &&
        !(row.notes || '').trim();
      return (
        ((CODE_SOURCES.has(row.categorizationSource) && trustedAlert) || codedStatement) &&
        validCats.has(row.category) &&
        !EXCLUDED_MEMORY_CATEGORIES.has(row.category)
      );
    });
    const seedCats = new Set(seeds.map((r) => r.category));
    const seedDays = new Set(seeds.map((r) => Math.floor(r.timestampMs / DAY_MS)));
    if (seedCats.size === 1 && seedDays.size >= 2) {
      const seedCategory = [...seedCats][0];
      const conflict = history.some(
        (r) =>
          r.categorizationSource === 'USER_SPLIT' ||
          (EXPLICIT_CHOICES.has(r.categorizationSource) && r.category !== seedCategory),
      );
      if (conflict) return fallback;
      return { category: seedCategory, provenance: 'MERCHANT_HISTORY', needsReview: false };
    }

    const manualEdits = history.filter(
      (row) =>
        MANUAL_LEARNING_SOURCES.has(row.categorizationSource) &&
        validCats.has(row.category) &&
        !EXCLUDED_MEMORY_CATEGORIES.has(row.category),
    );
    const manualCats = new Set(manualEdits.map((r) => r.category));
    if (manualCats.size === 1 && manualEdits.length >= 2) {
      const manualCategory = [...manualCats][0];
      const hasConflict = history.some(
        (r) =>
          r.categorizationSource === 'USER_SPLIT' ||
          (EXPLICIT_CHOICES.has(r.categorizationSource) && r.category !== manualCategory) ||
          (CODE_SOURCES.has(r.categorizationSource) && r.category !== manualCategory),
      );
      if (!hasConflict) {
        return { category: manualCategory, provenance: 'MERCHANT_HISTORY', needsReview: false };
      }
    }
    return fallback;
  }
}

const RECEIPT_NAMES = {
  Groceries: [
    'lapte', 'paine', 'oua', 'mere', 'banane', 'cartofi', 'rosii', 'morcovi', 'castraveti',
    'smantana', 'iaurt', 'branza', 'cascaval', 'telemea', 'chefir', 'orez', 'faina', 'zahar',
    'paste fainoase', 'apa plata', 'apa minerala', 'unt', 'ulei de floarea soarelui', 'fulgi de ovaz',
    'carne', 'pui', 'porc', 'vita', 'peste', 'salam', 'crenvursti', 'carnati',
    'caise', 'pere', 'struguri', 'portocale', 'lamai', 'mandarine', 'ceapa', 'usturoi',
    'varza', 'ardei', 'ciuperci', 'fasole', 'mazare', 'hrisca', 'macaroane', 'spaghete',
    'biscuiti', 'ciocolata', 'bomboane', 'napolitane', 'suc', 'ceai', 'cafea boabe', 'cafea macinata',
    'ketchup', 'maioneza', 'mustar', 'sare', 'piper', 'otet', 'miere', 'gem', 'pateu', 'margarina',
    'молоко', 'хлеб', 'яйца', 'яблоки', 'бананы', 'картофель', 'помидоры', 'морковь', 'огурцы',
    'сметана', 'йогурт', 'творог', 'кефир', 'ряженка', 'сыр', 'рис', 'мука', 'сахар',
    'мясо', 'курица', 'свинина', 'говядина', 'рыба', 'колбаса', 'сосиски',
    'лук', 'чеснок', 'капуста', 'перец', 'грибы', 'гречка', 'макароны', 'спагетти',
    'печенье', 'шоколад', 'конфеты', 'сок', 'чай', 'кофе в зернах', 'кетчуп', 'майонез', 'соль', 'мед', 'вода',
    'сливочное масло', 'овсяные хлопья', 'подсолнечное масло',
    'milk', 'bread', 'eggs', 'apples', 'bananas', 'potatoes', 'tomatoes', 'cucumbers', 'onions', 'carrots',
    'oranges', 'lemons', 'yogurt', 'cheese', 'butter', 'rice', 'flour', 'sugar', 'salt',
    'chicken', 'pork', 'beef', 'fish', 'sausage', 'pasta', 'chocolate', 'cookies', 'juice', 'tea',
    'water', 'mineral water', 'oat flakes', 'sunflower oil',
  ],
  'Dining & Coffee': [
    'combo', 'shaorma', 'shawarma', 'kebab', 'cheeseburger', 'cappuccino',
    'latte', 'americano', 'espresso', 'flat white', 'matcha', 'croissant', 'burger', 'hot dog', 'hotdog',
    'pizza', 'sushi', 'placinta', 'placinte', 'zeama', 'bors', 'supa', 'salata', 'meniu', 'pranz',
    'шаурма', 'шаверма', 'чизбургер', 'капучино', 'латте', 'американо', 'эспрессо',
    'круассан', 'бургер', 'пицца', 'суши', 'суп', 'борщ', 'салат', 'бизнес ланч', 'lunch',
  ],
  Shopping: [
    'detergent', 'sampon', 'sapun', 'hartie igienica', 'balsam', 'gel de dus', 'gel dus',
    'deodorant', 'servetele', 'burete', 'laveta', 'saci menajeri', 'folie', 'hartie copt',
    'inalbitor', 'solutie curatat', 'periuta', 'baterii', 'bec', 'becuri',
    'pasta de dinti', 'hrana pentru pisici', 'hrana pentru caini',
    'шампунь', 'мыло', 'туалетная бумага', 'зубная паста', 'зубная щетка', 'гель для душа',
    'дезодорант', 'салфетки', 'губка', 'мешки для мусора', 'фольга', 'батарейки', 'лампочка',
    'корм для кошек', 'корм для собак',
    'shampoo', 'soap', 'shower gel', 'laundry detergent', 'dish soap', 'toilet paper', 'toothpaste',
    'toothbrush', 'napkins', 'tissues', 'trash bags', 'sponge', 'batteries', 'light bulb',
    'cat food', 'dog food',
  ],
  Health: [
    'paracetamol', 'ibuprofen', 'nurofen', 'aspirina', 'aspirin', 'citramon', 'analgin',
    'spazmalgon', 'no spa', 'nospa', 'vitamina', 'vitamine', 'magneziu', 'magnesium',
    'plasture', 'plasturi', 'bandaj', 'tifon', 'termometru', 'seringa', 'picaturi', 'sirop',
    'pastile', 'comprimate', 'unguent', 'spray nazal',
    'парацетамол', 'ибупрофен', 'аспирин', 'цитрамон', 'анальгин', 'нурофен', 'но шпа',
    'витамин', 'витамины', 'магний', 'пластырь', 'бинт', 'шприц', 'капли', 'сироп', 'таблетки', 'мазь',
    'vitamins', 'bandage', 'plaster', 'syrup', 'tablets', 'ointment',
  ],
};

const PREPARED_EXCEPTIONS = new Set([
  'congelat', 'congelata', 'congelate', 'frozen', 'замороженный', 'замороженная',
  'capsule', 'capsules', 'капсулы', 'instant', 'boabe', 'beans', 'зерно',
]);
const GROCERIES_EXCEPTIONS = new Set([
  'shampoo', 'sampon', 'шампунь', 'lotion', 'lotiune', 'лосьон',
  'sapun', 'soap', 'мыло', 'cream', 'crema', 'крем', 'detergent',
]);
const MEAL_WORDS = new Set([
  'pui', 'burger', 'cheeseburger', 'kebab', 'shaorma', 'shawarma', 'sandwich',
  'chicken', 'pizza', 'пицца', 'курица', 'бургер',
]);
const MAX_MONEY = 9_000_000_000_000;

function parseQtyScaled(qty) {
  const str = String(qty ?? '').trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,3})?$/.test(str)) return null;
  const parts = str.split('.');
  const frac = (parts[1] || '').padEnd(3, '0');
  const scaled = BigInt(parts[0] + frac);
  return scaled > 0n ? scaled : null;
}

function receiptItemCategory(raw) {
  const name = CategoryEngine.identity(raw);
  const words = new Set(name.split(' '));
  const matched = [];
  for (const [category, aliases] of Object.entries(RECEIPT_NAMES)) {
    const hit = aliases.some((a) => name === a || name.startsWith(`${a} `));
    if (!hit) continue;
    if (category === 'Dining & Coffee' && [...words].some((w) => PREPARED_EXCEPTIONS.has(w))) continue;
    if ((category === 'Groceries' || category === 'Dining & Coffee') && [...words].some((w) => GROCERIES_EXCEPTIONS.has(w))) continue;
    if (name.startsWith('combo') && ![...words].some((w) => MEAL_WORDS.has(w))) continue;
    matched.push(category);
  }
  return matched.length === 1 ? matched[0] : null;
}

function receiptTotals(receipt) {
  if (!receipt || !Array.isArray(receipt.items)) return null;
  if (receipt.totalMinor < 1 || receipt.totalMinor > MAX_MONEY || receipt.items.length === 0 || receipt.items.length > 500) {
    return null;
  }
  const paid = receipt.items.filter((item) => item.totalMinor !== 0);
  if (paid.length === 0) return null;
  let sum = 0n;
  for (const item of paid) {
    if (
      item.totalMinor < 1 || item.totalMinor > MAX_MONEY ||
      item.unitPriceMinor < 1 || item.unitPriceMinor > MAX_MONEY
    ) return null;
    const qtyScaled = parseQtyScaled(item.quantity);
    if (qtyScaled === null) return null;
    // HALF_UP rounding of (unitPriceMinor * qtyScaled) / 1000
    const product = BigInt(item.unitPriceMinor) * qtyScaled;
    const expected = (product + 500n) / 1000n;
    if (expected !== BigInt(item.totalMinor)) return null;
    sum += BigInt(item.totalMinor);
  }
  if (sum !== BigInt(receipt.totalMinor)) return null;

  const totals = new Map();
  let unrecognized = 0n;
  for (const item of paid) {
    const cat = receiptItemCategory(item.name);
    if (cat === null) {
      unrecognized += BigInt(item.totalMinor);
    } else {
      totals.set(cat, (totals.get(cat) || 0n) + BigInt(item.totalMinor));
    }
  }
  if (unrecognized === 0n) {
    return Object.fromEntries([...totals.entries()].map(([k, v]) => [k, Number(v)]));
  }
  const totalBig = BigInt(receipt.totalMinor);
  const recognized = totalBig - unrecognized;
  if (recognized <= 0n || recognized * 4n < totalBig * 3n) return null;
  let maxAmount = 0n;
  for (const v of totals.values()) {
    if (v > maxAmount) maxAmount = v;
  }
  const dominant = [...totals.entries()].filter(([, v]) => v === maxAmount).map(([k]) => k);
  if (dominant.length !== 1) return null;
  totals.set(dominant[0], totals.get(dominant[0]) + unrecognized);
  return Object.fromEntries([...totals.entries()].map(([k, v]) => [k, Number(v)]));
}

export const ReceiptCategoryEvidence = {
  category(receipt) {
    const totals = receiptTotals(receipt);
    if (!totals) return null;
    const keys = Object.keys(totals);
    return keys.length === 1 ? keys[0] : null;
  },

  allocation(savedReceipt, transaction) {
    if (
      !savedReceipt ||
      !savedReceipt.fromWebsite ||
      transaction.txType !== 'EXPENSE' ||
      savedReceipt.receipt?.prefill?.currency !== transaction.currency ||
      -savedReceipt.receipt.totalMinor !== transaction.amountMinorUnits ||
      ['MANUAL', 'USER_EDIT', 'USER_RULE', 'USER_SPLIT'].includes(transaction.categorizationSource)
    ) {
      return [];
    }
    const totals = receiptTotals(savedReceipt.receipt);
    if (!totals || Object.keys(totals).length <= 1) return [];
    return Object.entries(totals).map(([category, amountMinor]) => ({
      transactionId: transaction.id,
      category,
      amountMinor,
    }));
  },
};
