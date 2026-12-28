// Kiwi Finance 9.2.0 — Bit-for-bit Android KIWI-BACKUP-1 Codec, ReceiptBundle, CsvExport, and pure-JS SHA-256.

import { LedgerValidation, CategoryResolver } from './ledger.mjs';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

// Pure-JS synchronous SHA-256 (works in both Node and browsers without extra deps).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(input) {
  const data = typeof input === 'string' ? TEXT_ENCODER.encode(input) : new Uint8Array(input);
  const bitLen = BigInt(data.length) * 8n;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(padLen - 8, bitLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

const MAX_BYTES = 64 * 1024 * 1024;
const ITERATIONS = 600_000;
const MAGIC_STR = 'KIWI-BACKUP-1';
const MAGIC_BYTES = TEXT_ENCODER.encode(MAGIC_STR); // 13 bytes
const HEADER_SIZE = 13 + 16 + 12; // 41 bytes

class BinaryWriter {
  constructor(initialSize = 4096) {
    this._buf = new Uint8Array(initialSize);
    this._view = new DataView(this._buf.buffer);
    this._offset = 0;
  }

  _ensure(extra) {
    if (this._offset + extra > MAX_BYTES - 1024) {
      throw new Error('Backup is too large');
    }
    if (this._offset + extra <= this._buf.length) return;
    let nextLen = this._buf.length * 2;
    while (nextLen < this._offset + extra) nextLen *= 2;
    nextLen = Math.min(nextLen, MAX_BYTES - 1024);
    const next = new Uint8Array(nextLen);
    next.set(this._buf.subarray(0, this._offset));
    this._buf = next;
    this._view = new DataView(this._buf.buffer);
  }

  writeInt32(val) {
    this._ensure(4);
    this._view.setInt32(this._offset, val, false);
    this._offset += 4;
  }

  writeInt64(val) {
    this._ensure(8);
    this._view.setBigInt64(this._offset, BigInt(val), false);
    this._offset += 8;
  }

  writeBool(val) {
    this._ensure(1);
    this._buf[this._offset++] = val ? 1 : 0;
  }

  writeText(str) {
    const bytes = TEXT_ENCODER.encode(String(str ?? ''));
    if (bytes.length > 1_000_000) throw new Error('Text field too large');
    this.writeInt32(bytes.length);
    this._ensure(bytes.length);
    this._buf.set(bytes, this._offset);
    this._offset += bytes.length;
  }

  writeRows(rows, fn) {
    this.writeInt32(rows.length);
    for (const row of rows) fn(row);
  }

  toUint8Array() {
    return this._buf.slice(0, this._offset);
  }
}

class BinaryReader {
  constructor(bytes) {
    this._bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this._view = new DataView(this._bytes.buffer, this._bytes.byteOffset, this._bytes.byteLength);
    this._offset = 0;
  }

  get remaining() {
    return this._bytes.length - this._offset;
  }

  readInt32() {
    if (this.remaining < 4) throw new Error('Unexpected EOF reading Int32');
    const v = this._view.getInt32(this._offset, false);
    this._offset += 4;
    return v;
  }

  readInt64Big() {
    if (this.remaining < 8) throw new Error('Unexpected EOF reading Int64');
    const v = this._view.getBigInt64(this._offset, false);
    this._offset += 8;
    return v;
  }

  readInt64() {
    return Number(this.readInt64Big());
  }

  readBool() {
    if (this.remaining < 1) throw new Error('Unexpected EOF reading Bool');
    return this._bytes[this._offset++] !== 0;
  }

  readText() {
    const len = this.readInt32();
    if (len < 0 || len > 1_000_000 || len > this.remaining) {
      throw new Error('Invalid text in backup');
    }
    const slice = this._bytes.subarray(this._offset, this._offset + len);
    this._offset += len;
    return TEXT_DECODER.decode(slice);
  }

  readRows(max, fn) {
    const count = this.readInt32();
    if (count < 0 || count > max || count > this.remaining) {
      throw new Error('Invalid row count');
    }
    const out = new Array(count);
    for (let i = 0; i < count; i++) out[i] = fn();
    return out;
  }
}

async function deriveAesKey(password, salt, usages) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 1024) {
    throw new Error('Use a backup password with at least 10 characters');
  }
  const pwdBytes = TEXT_ENCODER.encode(password);
  const baseKey = await globalThis.crypto.subtle.importKey('raw', pwdBytes, 'PBKDF2', false, ['deriveKey']);
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

export const BackupCodec = {
  MAX_BYTES,
  MAGIC: MAGIC_STR,
  ITERATIONS,

  encode(snapshot) {
    const w = new BinaryWriter();
    w.writeInt32(1);
    w.writeRows(snapshot.transactions, (tx) => {
      w.writeInt64(tx.id);
      w.writeText(tx.dedupHash);
      w.writeInt64(tx.timestampMs);
      w.writeText(tx.rawMerchant);
      w.writeText(tx.normalizedMerchant);
      w.writeInt64(tx.amountMinorUnits);
      w.writeInt64(tx.originalAmountMinorUnits);
      w.writeText(tx.currency);
      w.writeText(tx.originalCurrency);
      w.writeText(tx.cardLast4 ?? '');
      w.writeText(tx.category);
      w.writeText(tx.categorizationSource);
      w.writeText(tx.encryptedMetadata ?? '');
      w.writeText(tx.sourceApp);
      w.writeText(tx.txType);
      w.writeBool(Boolean(tx.isSimulated));
      w.writeText(tx.notificationKeyHash ?? '');
      w.writeText(tx.captureState);
      w.writeText(tx.reviewReason ?? '');
      w.writeBool(Boolean(tx.userConfirmed));
      w.writeText(tx.notes ?? '');
      w.writeInt64(tx.deletedAt ?? 0);
      w.writeInt64(tx.refundOf ?? 0);
      w.writeBool(Boolean(tx.categoryNeedsReview));
    });
    w.writeRows(snapshot.receipts, (r) => {
      w.writeText(r.eventId);
      w.writeInt64(r.transactionId);
    });
    w.writeRows(snapshot.rules, (r) => {
      w.writeText(r.normalizedMerchant);
      w.writeText(r.targetCategory);
    });
    w.writeRows(snapshot.allocations, (a) => {
      w.writeInt64(a.transactionId);
      w.writeText(a.category);
      w.writeInt64(a.amountMinor);
    });
    w.writeRows(snapshot.settings, (s) => {
      w.writeText(s.key);
      w.writeText(s.value);
    });
    w.writeRows(snapshot.budgets, (b) => {
      w.writeText(b.currency);
      w.writeText(b.category);
      w.writeInt64(b.amountMinor);
    });
    w.writeRows(snapshot.bills, (b) => {
      w.writeText(b.id);
      w.writeText(b.title);
      w.writeInt64(b.amountMinor);
      w.writeText(b.currency);
      w.writeText(b.category);
      w.writeText(b.firstDue);
      w.writeText(b.recurrence);
      w.writeBool(Boolean(b.remind));
      w.writeBool(Boolean(b.active));
    });
    w.writeRows(snapshot.payments, (p) => {
      w.writeText(p.billId);
      w.writeText(p.dueDate);
      w.writeInt64(p.transactionId);
    });
    const out = w.toUint8Array();
    if (out.length > MAX_BYTES - 1024) throw new Error('Backup is too large');
    return out;
  },

  decode(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.length < 4 || data.length > MAX_BYTES) throw new Error('Invalid backup size');
    const r = new BinaryReader(data);
    if (r.readInt32() !== 1) throw new Error('Unsupported backup version');
    const transactions = r.readRows(100_000, () => {
      const id = r.readInt64();
      const dedupHash = r.readText();
      const timestampMs = r.readInt64();
      const rawMerchant = r.readText();
      const normalizedMerchant = r.readText();
      const amountMinorUnits = r.readInt64();
      const originalAmountMinorUnits = r.readInt64();
      const currency = r.readText();
      const originalCurrency = r.readText();
      const cardRaw = r.readText();
      const category = r.readText();
      const categorizationSource = r.readText();
      const metaRaw = r.readText();
      const sourceApp = r.readText();
      const txType = r.readText();
      const isSimulated = r.readBool();
      const notificationKeyHash = r.readText();
      const captureState = r.readText();
      const reviewReason = r.readText();
      const userConfirmed = r.readBool();
      const notes = r.readText();
      const deletedAt = r.readInt64();
      const refundRaw = r.readInt64Big();
      const categoryNeedsReview = r.readBool();
      return {
        id,
        dedupHash,
        timestampMs,
        rawMerchant,
        normalizedMerchant,
        amountMinorUnits,
        originalAmountMinorUnits,
        currency,
        originalCurrency,
        cardLast4: cardRaw === '' ? null : cardRaw,
        category,
        categorizationSource,
        encryptedMetadata: metaRaw === '' ? null : metaRaw,
        sourceApp,
        txType,
        isSimulated,
        notificationKeyHash,
        captureState,
        reviewReason,
        userConfirmed,
        notes,
        deletedAt,
        refundOf: refundRaw === 0n ? null : Number(refundRaw),
        categoryNeedsReview,
      };
    });
    const receipts = r.readRows(300_000, () => ({ eventId: r.readText(), transactionId: r.readInt64() }));
    const rules = r.readRows(10_000, () => ({ normalizedMerchant: r.readText(), targetCategory: r.readText() }));
    const allocations = r.readRows(300_000, () => ({
      transactionId: r.readInt64(),
      category: r.readText(),
      amountMinor: r.readInt64(),
    }));
    const settings = r.readRows(100_000, () => ({ key: r.readText(), value: r.readText() }));
    const budgets = r.readRows(1_000, () => ({
      currency: r.readText(),
      category: r.readText(),
      amountMinor: r.readInt64(),
    }));
    const bills = r.readRows(10_000, () => ({
      id: r.readText(),
      title: r.readText(),
      amountMinor: r.readInt64(),
      currency: r.readText(),
      category: r.readText(),
      firstDue: r.readText(),
      recurrence: r.readText(),
      remind: r.readBool(),
      active: r.readBool(),
    }));
    const payments = r.readRows(300_000, () => ({
      billId: r.readText(),
      dueDate: r.readText(),
      transactionId: r.readInt64(),
    }));
    if (r.remaining !== 0) throw new Error('Unexpected trailing backup data');
    return { transactions, receipts, rules, allocations, settings, budgets, bills, payments };
  },

  async encrypt(snapshot, password) {
    LedgerValidation.snapshot(snapshot);
    const salt = new Uint8Array(16);
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(salt);
    globalThis.crypto.getRandomValues(iv);
    const header = new Uint8Array(HEADER_SIZE);
    header.set(MAGIC_BYTES, 0);
    header.set(salt, 13);
    header.set(iv, 29);

    const aesKey = await deriveAesKey(password, salt, ['encrypt']);
    const plain = this.encode(snapshot);
    try {
      const cipherBuf = await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 },
        aesKey,
        plain,
      );
      const cipherBytes = new Uint8Array(cipherBuf);
      const out = new Uint8Array(HEADER_SIZE + cipherBytes.length);
      out.set(header, 0);
      out.set(cipherBytes, HEADER_SIZE);
      return out;
    } finally {
      plain.fill(0);
    }
  },

  async decrypt(bytes, password) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.length < HEADER_SIZE + 16 || data.length > MAX_BYTES) {
      throw new Error('Invalid backup size');
    }
    for (let i = 0; i < MAGIC_BYTES.length; i++) {
      if (data[i] !== MAGIC_BYTES[i]) throw new Error('Unsupported backup format');
    }
    const header = data.subarray(0, HEADER_SIZE);
    const salt = data.subarray(13, 29);
    const iv = data.subarray(29, 41);
    const ciphertext = data.subarray(HEADER_SIZE);

    const aesKey = await deriveAesKey(password, salt, ['decrypt']);
    let plain;
    try {
      const plainBuf = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 },
        aesKey,
        ciphertext,
      );
      plain = new Uint8Array(plainBuf);
    } catch {
      throw new Error('Wrong password or damaged backup');
    }
    try {
      const snapshot = this.decode(plain);
      LedgerValidation.snapshot(snapshot);
      return snapshot;
    } finally {
      plain.fill(0);
    }
  },

  fingerprint(snapshot) {
    return sha256Hex(this.encode(snapshot));
  },
};

export const ReceiptBundle = {
  CHUNK: 3500,
  MAX_TEXT: 512_000,
  PHOTO_OPTION: 'receipt-photo-backup',

  prefix(dedupHash) {
    return `receipt:${sha256Hex(String(dedupHash))}:`;
  },

  encodeChunks(dedupHash, kind, payload) {
    if (typeof payload !== 'string' || payload.length > this.MAX_TEXT) {
      throw new Error('Receipt is too large');
    }
    const start = `${this.prefix(dedupHash)}${kind}`;
    const parts = [];
    for (let i = 0; i < payload.length; i += this.CHUNK) {
      parts.push(payload.slice(i, i + this.CHUNK));
    }
    if (parts.length === 0) parts.push('');
    const settings = parts.map((value, index) => ({ key: `${start}:${index}`, value }));
    settings.push({ key: `${start}:count`, value: String(parts.length) });
    return settings;
  },

  decodePayload(dedupHash, settingsInput, kind = 'items') {
    const map = settingsInput instanceof Map
      ? settingsInput
      : Array.isArray(settingsInput)
        ? new Map(settingsInput.map((s) => [s.key, s.value]))
        : new Map(Object.entries(settingsInput || {}));
    const start = `${this.prefix(dedupHash)}${kind}`;
    const countRaw = map.get(`${start}:count`);
    const count = Number(countRaw);
    if (!/^\d+$/.test(String(countRaw ?? '')) || count < 1 || count > 150) return null;
    let data = '';
    for (let i = 0; i < count; i++) {
      const chunk = map.get(`${start}:${i}`);
      if (typeof chunk !== 'string') return null;
      data += chunk;
      if (data.length > this.MAX_TEXT) return null;
    }
    return data;
  },

  encodeSavedReceipt(saved) {
    const items = saved.receipt.items.map((item) => ({
      name: item.name,
      quantity: String(item.quantity),
      unitMinor: item.unitPriceMinor,
      totalMinor: item.totalMinor,
    }));
    const prefill = saved.receipt.prefill || {};
    const payload = JSON.stringify({
      items,
      totalMinor: saved.receipt.totalMinor,
      fromWebsite: Boolean(saved.fromWebsite),
      prefill: {
        merchant: prefill.merchant ?? null,
        currency: prefill.currency ?? null,
        dateTime: prefill.dateTime ?? null,
      },
    });
    if (payload.length > this.MAX_TEXT) throw new Error('Receipt is too large');
    return payload;
  },

  decodeSavedReceipt(text) {
    if (typeof text !== 'string' || text.length > this.MAX_TEXT) throw new Error('Invalid receipt payload');
    const data = JSON.parse(text);
    if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 500) {
      throw new Error('Invalid receipt items');
    }
    const items = data.items.map((item) => ({
      name: String(item.name),
      quantity: String(item.quantity),
      unitPriceMinor: Number(item.unitMinor),
      totalMinor: Number(item.totalMinor),
    }));
    const totalMinor = Number(data.totalMinor);
    const fromWebsite = Boolean(data.fromWebsite);
    const meta = data.prefill || {};
    return {
      fromWebsite,
      receipt: {
        items,
        totalMinor,
        prefill: {
          merchant: meta.merchant || null,
          amountMinor: totalMinor,
          currency: meta.currency || (fromWebsite ? 'MDL' : null),
          dateTime: meta.dateTime || null,
          category: meta.category || null,
        },
      },
    };
  },

  read(dedupHash, settingsInput) {
    const raw = this.decodePayload(dedupHash, settingsInput, 'items');
    if (!raw) return null;
    try {
      return this.decodeSavedReceipt(raw);
    } catch {
      return null;
    }
  },

  encodeForSettings(dedupHash, saved) {
    return this.encodeChunks(dedupHash, 'items', this.encodeSavedReceipt(saved));
  },
};

function formatMinorDecimal(minor) {
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

const FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);
const NUMERIC_CSV_COLS = new Set([0, 5, 10, 12]);

export const CsvExport = {
  cell(text, neutralize = true) {
    const str = String(text ?? '');
    const firstNonSpace = str.trimStart()[0];
    const safe = neutralize && firstNonSpace && FORMULA_TRIGGERS.has(firstNonSpace) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  },

  render(snapshot) {
    const resolver = new CategoryResolver(snapshot.transactions, snapshot.allocations);
    const lines = [
      'ID,DateUTC,Merchant,Category,Type,Amount,Currency,Source,CaptureState,CategoryNeedsReview,DeletedAt,Notes,RefundOf,Splits,Simulated',
    ];
    for (const tx of snapshot.transactions) {
      const resolved = resolver.resolve(tx);
      const parts = Object.entries(resolved.amounts)
        .map(([k, v]) => `${k}: ${formatMinorDecimal(v)}`)
        .join('; ');
      const values = [
        String(tx.id),
        new Date(tx.timestampMs).toISOString(),
        tx.normalizedMerchant,
        Object.keys(resolved.amounts).join(' / '),
        tx.txType,
        formatMinorDecimal(tx.amountMinorUnits),
        tx.currency,
        tx.sourceApp,
        tx.captureState,
        String(resolved.needsReview),
        String(tx.deletedAt),
        tx.notes ?? '',
        tx.refundOf == null ? '' : String(tx.refundOf),
        parts,
        String(Boolean(tx.isSimulated)),
      ];
      lines.push(values.map((v, idx) => this.cell(v, !NUMERIC_CSV_COLS.has(idx))).join(','));
    }
    return `${lines.join('\r\n')}\r\n`;
  },
};
