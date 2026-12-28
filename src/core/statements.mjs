// Kiwi Finance 9.2.0 — Pure-JS Bank Statement Readers (CSV/TSV, OFX/QFX, QIF, XLSX via
// DecompressionStream('deflate-raw'), StatementPdf with /FlateDecode + /ToUnicode CMap + BT..ET
// X/Y table extractor) and Duplicate Reconciliation Preview.

import { CategoryEngine, BankCategoryEvidence, MerchantCategoryMemory, BankSources } from './categorize.mjs';
import { LedgerValidation, TransactionAccounting, makeTransaction, dateStrFromMs } from './ledger.mjs';
import { BackupCodec, sha256Hex } from './backup.mjs';
import { CaptureSafety } from './capture.mjs';

export const ImportProblem = Object.freeze({
  SIZE: 'SIZE',
  FORMAT: 'FORMAT',
  PDF: 'PDF',
  XLS: 'XLS',
  ENCODING: 'ENCODING',
  CSV: 'CSV',
  XML: 'XML',
  EMPTY: 'EMPTY',
  DATE: 'DATE',
  AMOUNT: 'AMOUNT',
  CURRENCY: 'CURRENCY',
  MERCHANT: 'MERCHANT',
  TYPE: 'TYPE',
  COLUMNS: 'COLUMNS',
  STALE: 'STALE',
  REPLAY: 'REPLAY',
  SELECTION: 'SELECTION',
  WRITE: 'WRITE',
});

export class StatementException extends Error {
  constructor(problem, row = null) {
    super(row != null ? `${problem} (row ${row})` : problem);
    this.name = 'StatementException';
    this.problem = problem;
    this.row = row;
  }
}

function importCheck(ok, problem, row = null) {
  if (!ok) throw new StatementException(problem, row);
}

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 128;
const MAX_CELL = 16_384;
const MAX_INFLATED_BYTES = 32 * 1024 * 1024;

function bytesToLatin1(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

async function decompressBounded(compressed, format, maxBytes) {
  importCheck(maxBytes > 0, ImportProblem.SIZE);
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressed).then(() => writer.close()).catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        importCheck(total <= maxBytes, ImportProblem.SIZE);
        chunks.push(value);
      }
    }
  } catch (e) {
    if (e instanceof StatementException) throw e;
    throw new Error('Decompression failed');
  } finally {
    await writePromise;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

// ============================================================================
// StatementPdf — Pure-JS /FlateDecode + /ToUnicode CMap + BT..ET X/Y extractor
// ============================================================================
const MAX_CMAP_RANGE = 4096;
const MAX_CMAP_ENTRIES = 65_536;
const MAX_CMAP_HEX_LEN = 64;
const MAX_DECODED_CHARS = 2_000_000;
const UNSUPPORTED_PDF_FILTERS = ['/DCTDecode', '/JPXDecode', '/JBIG2Decode', '/CCITTFaxDecode', '/LZWDecode', '/ASCII85Decode', '/RunLengthDecode'];

function winAnsiChar(code) {
  switch (code) {
    case 0x80: return '\u20AC';
    case 0x82: return '\u201A';
    case 0x84: return '\u201E';
    case 0x85: return '\u2026';
    case 0x91: return '\u2018';
    case 0x92: return '\u2019';
    case 0x93: return '\u201C';
    case 0x94: return '\u201D';
    case 0x95: return '\u2022';
    case 0x96: return '\u2013';
    case 0x97: return '\u2014';
    default: return String.fromCharCode(code);
  }
}

function decodeWinAnsi(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) out += winAnsiChar(raw.charCodeAt(i) & 0xff);
  return out;
}

function hexToUtf16(hex) {
  const padded = hex.length % 2 === 1 ? `0${hex}` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  if (bytes.length >= 2 && bytes.length % 2 === 0) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytesToLatin1(bytes);
}

function decodeRawHex(hex) {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return decodeWinAnsi(bytesToLatin1(bytes));
}

class PdfCMap {
  constructor() {
    this.oneByte = new Map();
    this.twoByte = new Map();
  }
  isEmpty() {
    return this.oneByte.size === 0 && this.twoByte.size === 0;
  }
  put(code, byteLen, value) {
    if (byteLen <= 1) this.oneByte.set(code, value);
    else this.twoByte.set(code, value);
  }
  decodeHex(hex) {
    const clean = hex.replace(/[^0-9a-fA-F]/g, '');
    if (!clean) return '';
    let out = '';
    const useTwoByte = this.twoByte.size > 0 && clean.length >= 4 && clean.length % 4 === 0;
    let i = 0;
    while (i < clean.length) {
      if (useTwoByte && i + 4 <= clean.length) {
        const code = parseInt(clean.slice(i, i + 4), 16);
        const mapped = this.twoByte.get(code);
        if (mapped !== undefined) out += mapped;
        else if (code >= 0x20 && code <= 0xffff) out += String.fromCharCode(code);
        i += 4;
      } else if (i + 2 <= clean.length) {
        const code = parseInt(clean.slice(i, i + 2), 16);
        out += this.oneByte.get(code) ?? winAnsiChar(code);
        i += 2;
      } else {
        break;
      }
    }
    return out;
  }
  decodeBytes(raw) {
    if (this.oneByte.size === 0) return decodeWinAnsi(raw);
    let out = '';
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i) & 0xff;
      out += this.oneByte.get(code) ?? winAnsiChar(code);
    }
    return out;
  }
}

function parseCMap(text, entryCount) {
  const cmap = new PdfCMap();
  const addEntry = (code, byteLen, value) => {
    importCheck(++entryCount[0] <= MAX_CMAP_ENTRIES, ImportProblem.SIZE);
    cmap.put(code, byteLen, value);
  };
  for (const block of text.matchAll(/beginbfchar\b([\s\S]*?)endbfchar/g)) {
    for (const entry of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const srcHex = entry[1];
      const dstHex = entry[2];
      if (dstHex.length > MAX_CMAP_HEX_LEN) continue;
      const srcCode = parseInt(srcHex, 16);
      if (Number.isNaN(srcCode)) continue;
      addEntry(srcCode, Math.floor((srcHex.length + 1) / 2), hexToUtf16(dstHex));
    }
  }
  for (const block of text.matchAll(/beginbfrange\b([\s\S]*?)endbfrange/g)) {
    for (const entry of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const startHex = entry[1];
      const endHex = entry[2];
      const start = parseInt(startHex, 16);
      const end = parseInt(endHex, 16);
      if (Number.isNaN(start) || Number.isNaN(end) || end < start || end - start > MAX_CMAP_RANGE) continue;
      const byteLen = Math.floor((startHex.length + 1) / 2);
      const singleDst = entry[3];
      const arrayDst = entry[4];
      if (singleDst) {
        if (singleDst.length > MAX_CMAP_HEX_LEN) continue;
        const baseDst = hexToUtf16(singleDst);
        if (!baseDst) continue;
        const prefix = baseDst.slice(0, -1);
        const lastCode = baseDst.charCodeAt(baseDst.length - 1);
        for (let code = start; code <= end; code++) {
          addEntry(code, byteLen, prefix + String.fromCharCode((lastCode + (code - start)) & 0xffff));
        }
      } else if (arrayDst) {
        const items = [...arrayDst.matchAll(/<([0-9A-Fa-f]+)>/g)]
          .map((m) => m[1])
          .filter((h) => h.length <= MAX_CMAP_HEX_LEN)
          .map(hexToUtf16);
        for (let i = 0; i < items.length && start + i <= end; i++) {
          addEntry(start + i, byteLen, items[i]);
        }
      }
    }
  }
  return cmap;
}

function findStreamKeyword(raw, start, end) {
  let idx = raw.indexOf('stream', start);
  while (idx >= start && idx < end) {
    const prev = idx > start ? raw[idx - 1] : ' ';
    const after = idx + 6;
    const next = after < end ? raw[after] : ' ';
    if ((/\s/.test(prev) || prev === '>') && (next === '\r' || next === '\n')) return idx;
    idx = raw.indexOf('stream', idx + 6);
  }
  return -1;
}

function parsePdfObjects(bytes, raw) {
  const objects = new Map();
  for (const m of raw.matchAll(/(\d+)\s+\d+\s+obj\b/g)) {
    const id = parseInt(m[1], 10);
    const bodyStart = m.index + m[0].length;
    const endObjIdx = raw.indexOf('endobj', bodyStart);
    if (endObjIdx < 0) continue;
    const streamKwIdx = findStreamKeyword(raw, bodyStart, endObjIdx);
    if (streamKwIdx >= 0) {
      const dict = raw.slice(bodyStart, streamKwIdx);
      let dataStart = streamKwIdx + 6;
      if (dataStart < endObjIdx && raw[dataStart] === '\r') dataStart++;
      if (dataStart < endObjIdx && raw[dataStart] === '\n') dataStart++;
      const endStreamIdx = raw.lastIndexOf('endstream', endObjIdx);
      if (endStreamIdx > dataStart) {
        let dataEnd = endStreamIdx;
        if (dataEnd > dataStart && raw[dataEnd - 1] === '\n') dataEnd--;
        if (dataEnd > dataStart && raw[dataEnd - 1] === '\r') dataEnd--;
        objects.set(id, { id, dict, stream: bytes.subarray(dataStart, dataEnd) });
      } else {
        objects.set(id, { id, dict, stream: null });
      }
    } else {
      objects.set(id, { id, dict: raw.slice(bodyStart, endObjIdx), stream: null });
    }
  }
  return objects;
}

function readPdfLiteralString(content, start) {
  let sb = '';
  let i = start + 1;
  const n = content.length;
  let depth = 1;
  while (i < n && depth > 0) {
    const c = content[i];
    if (c === '\\') {
      i++;
      if (i >= n) break;
      const esc = content[i];
      if (esc === 'n') { sb += '\n'; i++; }
      else if (esc === 'r') { sb += '\r'; i++; }
      else if (esc === 't') { sb += '\t'; i++; }
      else if (esc === 'b') { sb += '\b'; i++; }
      else if (esc === 'f') { sb += '\f'; i++; }
      else if (esc === '(' || esc === ')' || esc === '\\') { sb += esc; i++; }
      else if (esc === '\r') { i++; if (i < n && content[i] === '\n') i++; }
      else if (esc === '\n') { i++; }
      else if (esc >= '0' && esc <= '7') {
        let oct = esc.charCodeAt(0) - 48;
        i++;
        for (let k = 0; k < 2 && i < n && content[i] >= '0' && content[i] <= '7'; k++) {
          oct = oct * 8 + (content.charCodeAt(i) - 48);
          i++;
        }
        sb += String.fromCharCode(oct & 0xff);
      } else {
        sb += esc;
        i++;
      }
    } else if (c === '(') {
      depth++;
      sb += c;
      i++;
    } else if (c === ')') {
      depth--;
      if (depth > 0) sb += c;
      i++;
    } else {
      sb += c;
      i++;
    }
  }
  return [sb, i];
}

function tokenizePdfContent(content) {
  const result = [];
  let i = 0;
  const n = content.length;
  const isDelim = (ch) => '()<>[]{}/%'.includes(ch);
  while (i < n) {
    const prevI = i;
    const c = content[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
    } else if (c === '(') {
      const [str, nextIdx] = readPdfLiteralString(content, i);
      result.push({ kind: 'str', raw: str, isHex: false });
      i = nextIdx;
    } else if (c === '<') {
      if (i + 1 < n && content[i + 1] === '<') {
        i += 2;
      } else {
        const end = content.indexOf('>', i + 1);
        if (end < 0) break;
        result.push({ kind: 'str', raw: content.slice(i + 1, end), isHex: true });
        i = end + 1;
      }
    } else if (c === '>') {
      i++;
    } else if (c === '[') {
      const items = [];
      i++;
      while (i < n && content[i] !== ']') {
        const ch = content[i];
        if (/\s/.test(ch)) i++;
        else if (ch === '(') {
          const [str, nextIdx] = readPdfLiteralString(content, i);
          items.push({ kind: 'str', raw: str, isHex: false });
          i = nextIdx;
        } else if (ch === '<') {
          const end = content.indexOf('>', i + 1);
          if (end < 0) { i = n; break; }
          items.push({ kind: 'str', raw: content.slice(i + 1, end), isHex: true });
          i = end + 1;
        } else if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '+' || ch === '.') {
          const start = i++;
          while (i < n && ((content[i] >= '0' && content[i] <= '9') || content[i] === '.')) i++;
          const num = parseFloat(content.slice(start, i));
          if (!Number.isNaN(num)) items.push({ kind: 'num', value: num });
        } else {
          i++;
        }
      }
      if (i < n && content[i] === ']') i++;
      result.push({ kind: 'arr', items });
    } else if (c === '/') {
      i++;
      const start = i;
      while (i < n && !/\s/.test(content[i]) && !isDelim(content[i])) i++;
      result.push({ kind: 'name', value: content.slice(start, i) });
    } else if ((c >= '0' && c <= '9') || c === '-' || c === '+' || c === '.') {
      const start = i++;
      while (i < n && ((content[i] >= '0' && content[i] <= '9') || content[i] === '.')) i++;
      const num = parseFloat(content.slice(start, i));
      if (!Number.isNaN(num)) result.push({ kind: 'num', value: num });
    } else if (c === "'" || c === '"') {
      result.push({ kind: 'op', name: c });
      i++;
    } else {
      const start = i;
      while (i < n && !/\s/.test(content[i]) && !isDelim(content[i]) && content[i] !== "'" && content[i] !== '"') i++;
      const op = content.slice(start, i);
      if (op) result.push({ kind: 'op', name: op });
      else i++;
    }
    if (i <= prevI) i = prevI + 1; // monotonic guarantee
  }
  return result;
}

function extractPdfTextSpans(content, fontNameToCMap, fallbackCMap, decodedCharCount, out) {
  const tokens = tokenizePdfContent(content);
  const operands = [];
  let inText = false;
  let tx = 0; let ty = 0; let lmx = 0; let lmy = 0; let tl = 12; let fontSize = 10;
  let currentFont = '';

  const activeCMap = () => fontNameToCMap.get(currentFont) ?? fallbackCMap;
  const decodeToken = (tok) => {
    const cmap = activeCMap();
    const decoded = tok.isHex
      ? (cmap ? cmap.decodeHex(tok.raw) : decodeRawHex(tok.raw))
      : (cmap && cmap.oneByte.size > 0 ? cmap.decodeBytes(tok.raw) : decodeWinAnsi(tok.raw));
    decodedCharCount[0] += decoded.length;
    importCheck(decodedCharCount[0] <= MAX_DECODED_CHARS, ImportProblem.SIZE);
    return decoded;
  };
  const emit = (text) => {
    const cleaned = text.replace(/\u0000/g, ' ').trim();
    if (cleaned) {
      const width = Math.max(2, cleaned.length * fontSize * 0.48);
      out.push({ x: tx, y: ty, endX: tx + width, text: cleaned });
      tx += width;
    }
  };

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok);
      continue;
    }
    switch (tok.name) {
      case 'BT': inText = true; tx = 0; ty = 0; lmx = 0; lmy = 0; break;
      case 'ET': inText = false; break;
      case 'Tf':
        if (operands.length >= 2) {
          const nameTok = operands[operands.length - 2];
          const sizeTok = operands[operands.length - 1];
          if (nameTok.kind === 'name') currentFont = nameTok.value;
          if (sizeTok.kind === 'num' && sizeTok.value > 0) fontSize = sizeTok.value;
        }
        break;
      case 'TL': {
        const last = operands[operands.length - 1];
        if (last?.kind === 'num') tl = last.value;
        break;
      }
      case 'Tm':
        if (inText && operands.length >= 6) {
          const e = operands[operands.length - 2]?.kind === 'num' ? operands[operands.length - 2].value : 0;
          const f = operands[operands.length - 1]?.kind === 'num' ? operands[operands.length - 1].value : 0;
          tx = e; ty = f; lmx = e; lmy = f;
        }
        break;
      case 'Td':
        if (inText && operands.length >= 2) {
          const dx = operands[operands.length - 2]?.kind === 'num' ? operands[operands.length - 2].value : 0;
          const dy = operands[operands.length - 1]?.kind === 'num' ? operands[operands.length - 1].value : 0;
          lmx += dx; lmy += dy; tx = lmx; ty = lmy;
        }
        break;
      case 'TD':
        if (inText && operands.length >= 2) {
          const dx = operands[operands.length - 2]?.kind === 'num' ? operands[operands.length - 2].value : 0;
          const dy = operands[operands.length - 1]?.kind === 'num' ? operands[operands.length - 1].value : 0;
          tl = -dy; lmx += dx; lmy += dy; tx = lmx; ty = lmy;
        }
        break;
      case 'T*':
        if (inText) { lmy -= tl; tx = lmx; ty = lmy; }
        break;
      case 'Tj':
        if (inText && operands[operands.length - 1]?.kind === 'str') emit(decodeToken(operands[operands.length - 1]));
        break;
      case "'":
      case '"':
        if (inText) {
          lmy -= tl; tx = lmx; ty = lmy;
          if (operands[operands.length - 1]?.kind === 'str') emit(decodeToken(operands[operands.length - 1]));
        }
        break;
      case 'TJ':
        if (inText && operands[operands.length - 1]?.kind === 'arr') {
          let buf = '';
          for (const item of operands[operands.length - 1].items) {
            if (item.kind === 'str') {
              buf += decodeToken(item);
            } else if (item.kind === 'num') {
              if (item.value < -900) {
                if (buf) { emit(buf); buf = ''; }
                tx += (-item.value / 1000) * fontSize;
              } else if (item.value < -150 && buf && !buf.endsWith(' ')) {
                buf += ' ';
              }
            }
          }
          if (buf) emit(buf);
        }
        break;
      default:
        break;
    }
    operands.length = 0;
  }
}

function reconstructPdfRows(spans) {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
  const rowGroups = [];
  for (const span of sorted) {
    const group = rowGroups.find((g) => Math.abs(g[0].y - span.y) <= 3.5);
    if (group) group.push(span);
    else rowGroups.push([span]);
  }
  const rows = [];
  for (const group of rowGroups) {
    group.sort((a, b) => a.x - b.x);
    const cells = [];
    let current = '';
    let prevEndX = -Infinity;
    for (const span of group) {
      if (!current) {
        current = span.text;
        prevEndX = span.endX;
      } else {
        const gap = span.x - prevEndX;
        if (gap > 8) {
          cells.push(current.trim());
          current = span.text;
        } else {
          if (gap > 1.5 && !current.endsWith(' ')) current += ' ';
          current += span.text;
        }
        prevEndX = Math.max(prevEndX, span.endX);
      }
    }
    if (current) cells.push(current.trim());
    if (cells.some((c) => c.trim().length > 0)) rows.push(cells);
  }
  return rows;
}

export const StatementPdf = {
  MAX_INFLATED_BYTES,

  async read(inputBytes) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const header = bytesToLatin1(bytes.subarray(0, Math.min(bytes.length, 1024)));
    if (!header.includes('%PDF-')) throw new StatementException(ImportProblem.PDF);
    const raw = bytesToLatin1(bytes);
    if (/\/Encrypt\b/.test(raw)) throw new StatementException(ImportProblem.PDF);
    const objects = parsePdfObjects(bytes, raw);
    if (objects.size === 0) throw new StatementException(ImportProblem.PDF);

    let totalInflated = 0;
    const decodedStreams = new Map();
    for (const [id, obj] of objects.entries()) {
      if (!obj.stream) continue;
      if (obj.dict.includes('/FlateDecode')) {
        let inflated;
        try {
          inflated = await decompressBounded(obj.stream, 'deflate', MAX_INFLATED_BYTES - totalInflated);
        } catch (e) {
          if (e instanceof StatementException) throw e;
          try {
            inflated = await decompressBounded(obj.stream, 'deflate-raw', MAX_INFLATED_BYTES - totalInflated);
          } catch (e2) {
            if (e2 instanceof StatementException) throw e2;
            throw new StatementException(ImportProblem.PDF);
          }
        }
        totalInflated += inflated.byteLength;
        decodedStreams.set(id, inflated);
      } else if (!UNSUPPORTED_PDF_FILTERS.some((f) => obj.dict.includes(f))) {
        decodedStreams.set(id, obj.stream);
      }
    }

    const cmapsByObjId = new Map();
    const cmapEntryCount = [0];
    for (const [id, data] of decodedStreams.entries()) {
      const text = bytesToLatin1(data);
      if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
        const cmap = parseCMap(text, cmapEntryCount);
        if (!cmap.isEmpty()) cmapsByObjId.set(id, cmap);
      }
    }

    const fontObjToCMap = new Map();
    for (const [id, obj] of objects.entries()) {
      const m = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
      if (m) {
        const cmap = cmapsByObjId.get(parseInt(m[1], 10));
        if (cmap) fontObjToCMap.set(id, cmap);
      }
    }
    const fontNameToCMap = new Map();
    for (const obj of objects.values()) {
      if (!obj.dict.includes('/Font')) continue;
      for (const m of obj.dict.matchAll(/\/([A-Za-z0-9_.\-+]+)\s+(\d+)\s+\d+\s+R/g)) {
        const cmap = fontObjToCMap.get(parseInt(m[2], 10));
        if (cmap) fontNameToCMap.set(m[1], cmap);
      }
    }
    let fallbackCMap = null;
    if (cmapsByObjId.size > 0) {
      fallbackCMap = new PdfCMap();
      for (const c of cmapsByObjId.values()) {
        for (const [k, v] of c.oneByte) fallbackCMap.oneByte.set(k, v);
        for (const [k, v] of c.twoByte) fallbackCMap.twoByte.set(k, v);
      }
    }

    const pageStreamGroups = [];
    for (const obj of objects.values()) {
      if (!/\/Type\s*\/Page\b/.test(obj.dict)) continue;
      const ids = [];
      const arr = /\/Contents\s*\[([^\]]*)\]/.exec(obj.dict);
      if (arr) {
        for (const m of arr[1].matchAll(/(\d+)\s+\d+\s+R/g)) ids.push(parseInt(m[1], 10));
      } else {
        const single = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
        if (single) ids.push(parseInt(single[1], 10));
      }
      if (ids.length > 0) pageStreamGroups.push(ids);
    }
    if (pageStreamGroups.length === 0) {
      for (const [id, data] of decodedStreams.entries()) {
        if (cmapsByObjId.has(id)) continue;
        const text = bytesToLatin1(data);
        if (text.includes('BT') && (text.includes('Tj') || text.includes('TJ'))) {
          pageStreamGroups.push([id]);
        }
      }
    }

    const rows = [];
    const decodedCharCount = [0];
    let rowNumber = 1;
    for (const group of pageStreamGroups) {
      const spans = [];
      for (const streamId of group) {
        if (cmapsByObjId.has(streamId)) continue;
        const data = decodedStreams.get(streamId);
        if (!data) continue;
        const content = bytesToLatin1(data);
        if (!content.includes('BT')) continue;
        extractPdfTextSpans(content, fontNameToCMap, fallbackCMap, decodedCharCount, spans);
      }
      const pageRows = reconstructPdfRows(spans);
      for (const cells of pageRows) {
        importCheck(rows.length < MAX_ROWS, ImportProblem.SIZE);
        importCheck(cells.length <= MAX_COLUMNS, ImportProblem.SIZE);
        importCheck(cells.every((c) => c.length <= MAX_CELL), ImportProblem.SIZE);
        rows.push({ number: rowNumber++, cells, numericCells: new Set() });
      }
    }
    if (rows.length === 0) throw new StatementException(ImportProblem.PDF);
    return [{ name: '', rows, fixedHeaders: null }];
  },
};

// ============================================================================
// StatementXlsx — Pure-JS ZIP + XML reader via DecompressionStream('deflate-raw')
// ============================================================================
function decodeXmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

async function readZipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  importCheck(eocd >= 0, ImportProblem.XML);
  const cdCount = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  importCheck(cdCount <= 256 && cdOffset < eocd, ImportProblem.SIZE);

  const files = new Map();
  let pos = cdOffset;
  let totalInflated = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  for (let idx = 0; idx < cdCount; idx++) {
    importCheck(pos + 46 <= eocd && dv.getUint32(pos, true) === 0x02014b50, ImportProblem.XML);
    const method = dv.getUint16(pos + 10, true);
    const compSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localHeaderOff = dv.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    importCheck(!name.startsWith('/') && !name.split('/').includes('..') && !name.includes('\\'), ImportProblem.SIZE);
    if (name.endsWith('/')) continue;
    importCheck(!files.has(name), ImportProblem.XML);
    importCheck(localHeaderOff + 30 <= bytes.length && dv.getUint32(localHeaderOff, true) === 0x04034b50, ImportProblem.XML);
    const lNameLen = dv.getUint16(localHeaderOff + 26, true);
    const lExtraLen = dv.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    importCheck(dataStart + compSize <= bytes.length, ImportProblem.XML);
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let content;
    if (method === 0) {
      totalInflated += rawSlice.byteLength;
      importCheck(totalInflated <= MAX_INFLATED_BYTES, ImportProblem.SIZE);
      content = rawSlice;
    } else if (method === 8) {
      content = await decompressBounded(rawSlice, 'deflate-raw', MAX_INFLATED_BYTES - totalInflated);
      totalInflated += content.byteLength;
    } else {
      throw new StatementException(ImportProblem.XML);
    }
    files.set(name, content);
  }
  return files;
}

function parseXmlAttr(attrStr) {
  const attrs = {};
  for (const m of attrStr.matchAll(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g)) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

function parseSharedStrings(xmlText) {
  importCheck(!/<!DOCTYPE|<!ENTITY/i.test(xmlText) && !xmlText.includes('\u0000'), ImportProblem.XML);
  const strings = [];
  for (const si of xmlText.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    let val = '';
    for (const t of si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      val += decodeXmlEntities(t[1]);
    }
    strings.push(val.replace(/[\r\n]+$/, ''));
  }
  importCheck(strings.length <= 100_000, ImportProblem.SIZE);
  return strings;
}

function parseDateStyles(stylesText) {
  if (!stylesText) return [];
  const formats = new Map();
  for (const m of stylesText.matchAll(/<numFmt\b([^>]*?)\/?\s*>/g)) {
    const a = parseXmlAttr(m[1]);
    if (a.numFmtId) formats.set(a.numFmtId, a.formatCode || '');
  }
  const cellXfsBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesText);
  if (!cellXfsBlock) return [];
  const out = [];
  for (const m of cellXfsBlock[1].matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const a = parseXmlAttr(m[1]);
    const id = a.numFmtId;
    const fmt = (formats.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
    const idNum = Number(id);
    out.push((idNum >= 14 && idNum <= 22) || (fmt.includes('y') && fmt.includes('d')));
  }
  return out;
}

function excelSerialToIso(serial, date1904) {
  if ((!date1904 && serial === 60) || serial < 0 || serial > 100_000) return '#INVALID_DATE';
  const baseMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const adjusted = serial - (!date1904 && serial > 60 ? 1 : 0);
  return dateStrFromMs(baseMs + adjusted * 86_400_000);
}

export const StatementXlsx = {
  async read(inputBytes) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const files = await readZipEntries(bytes);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const getXml = (name) => {
      const data = files.get(name);
      importCheck(Boolean(data), ImportProblem.XML);
      const text = decoder.decode(data).replace(/^\uFEFF/, '');
      importCheck(!/<!DOCTYPE|<!ENTITY/i.test(text) && !text.includes('\u0000'), ImportProblem.XML);
      return text;
    };

    const workbookXml = getXml('xl/workbook.xml');
    const date1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(workbookXml);
    const relsXml = getXml('xl/_rels/workbook.xml.rels');
    const rels = new Map();
    for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?\s*>/g)) {
      const a = parseXmlAttr(m[1]);
      if (a.Id) rels.set(a.Id, a);
    }
    const strings = files.has('xl/sharedStrings.xml') ? parseSharedStrings(getXml('xl/sharedStrings.xml')) : [];
    const dateStyles = files.has('xl/styles.xml') ? parseDateStyles(getXml('xl/styles.xml')) : [];

    const sheetNodes = [...workbookXml.matchAll(/<sheet\b([^>]*?)\/?\s*>/g)].map((m) => parseXmlAttr(m[1]));
    importCheck(sheetNodes.length > 0 && sheetNodes.length <= 32, ImportProblem.SIZE);

    let rowCount = 0;
    let cellCount = 0;
    return sheetNodes.map((sheet) => {
      const rel = rels.get(sheet['r:id']);
      importCheck(rel && rel.TargetMode !== 'External' && rel.Target && !rel.Target.split('/').includes('..'), ImportProblem.XML);
      const target = rel.Target.startsWith('/') ? rel.Target.slice(1) : `xl/${rel.Target}`;
      const sheetXml = getXml(target);
      const rows = [];
      let prevRow = 0;
      for (const rm of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
        importCheck(++rowCount <= MAX_ROWS, ImportProblem.SIZE);
        const rAttrs = parseXmlAttr(rm[1]);
        const rowNum = rAttrs.r ? parseInt(rAttrs.r, 10) : prevRow + 1;
        importCheck(rowNum > prevRow && rowNum <= 1_048_576, ImportProblem.XML);
        prevRow = rowNum;

        const values = new Map();
        const numericCells = new Set();
        let nextCol = 0;
        for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          importCheck(++cellCount <= 200_000, ImportProblem.SIZE);
          const cAttrs = parseXmlAttr(cm[1]);
          const body = cm[2] || '';
          let col;
          if (cAttrs.r) {
            const refM = /^([A-Z]{1,3})([0-9]+)$/.exec(cAttrs.r);
            importCheck(refM && parseInt(refM[2], 10) === rowNum, ImportProblem.XML);
            col = 0;
            for (const ch of refM[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
            col -= 1;
          } else {
            col = nextCol;
          }
          importCheck(col >= 0 && col < MAX_COLUMNS && !values.has(col), ImportProblem.SIZE);
          nextCol = col + 1;

          const hasFormula = /<f\b/.test(body);
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
          const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          const type = cAttrs.t;
          let value;
          if (hasFormula) {
            value = '#FORMULA';
          } else if (type === 's') {
            const idx = parseInt(rawVal, 10);
            importCheck(idx >= 0 && idx < strings.length, ImportProblem.XML);
            value = strings[idx];
          } else if (type === 'inlineStr') {
            let s = '';
            for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += decodeXmlEntities(t[1]);
            value = s;
          } else if (type === 'e' || type === 'b') {
            value = '#INVALID';
          } else if (type === 'str' || type === 'd') {
            value = rawVal;
          } else if (!rawVal.trim()) {
            value = '';
          } else {
            const num = Number(rawVal);
            importCheck(Number.isFinite(num), ImportProblem.XML);
            const styleIdx = parseInt(cAttrs.s || '0', 10);
            if (dateStyles[styleIdx]) {
              value = excelSerialToIso(Math.trunc(num), date1904);
            } else {
              numericCells.add(col);
              value = String(num);
            }
          }
          values.set(col, value);
        }
        const maxCol = values.size > 0 ? Math.max(...values.keys()) : -1;
        const cells = Array.from({ length: maxCol + 1 }, (_, i) => values.get(i) ?? '');
        if (cells.some((c) => c.trim().length > 0)) {
          rows.push({ number: rowNum, cells, numericCells });
        }
      }
      return { name: sheet.name || '', rows, fixedHeaders: null };
    });
  },
};

// ============================================================================
// StatementReaders — CSV/TSV, OFX/QFX, QIF, XLSX, PDF
// ============================================================================
const FIXED_HEADERS = ['Date', 'Merchant', 'Amount', 'Currency', 'Type', 'Reference'];

function detectDelimiter(text) {
  const candidates = [',', ';', '\t'];
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  let lines = 0;
  for (let i = 0; i < text.length && lines < 10; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (c === '\n') lines++;
      if (c in counts) counts[c]++;
    }
  }
  return candidates.reduce((best, cur) => (counts[cur] > counts[best] ? cur : best), ',');
}

function parseCsv(text, delimiter) {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  let line = 1;
  let startLine = 1;

  const endCell = () => {
    importCheck(cells.length < MAX_COLUMNS, ImportProblem.SIZE, startLine);
    cells.push(cell);
    cell = '';
    closed = false;
  };
  const endRow = () => {
    endCell();
    if (cells.some((c) => c.trim().length > 0)) {
      importCheck(rows.length < MAX_ROWS, ImportProblem.SIZE, startLine);
      rows.push({ number: startLine, cells, numericCells: new Set() });
    }
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; closed = true; }
      } else {
        cell += c;
        if (c === '\n') line++;
      }
    } else if (c === '"') {
      importCheck(cell.length === 0 && !closed, ImportProblem.CSV, startLine);
      quoted = true;
    } else if (c === delimiter) {
      endCell();
    } else if (c === '\r' || c === '\n') {
      endRow();
      if (c === '\r' && text[i + 1] === '\n') i++;
      line++;
      startLine = line;
    } else {
      importCheck(!closed, ImportProblem.CSV, startLine);
      cell += c;
    }
    importCheck(cell.length <= MAX_CELL, ImportProblem.SIZE, startLine);
  }
  importCheck(!quoted, ImportProblem.CSV, startLine);
  if (cell.length > 0 || cells.length > 0 || closed) endRow();
  importCheck(rows.length > 0, ImportProblem.EMPTY);
  return { name: '', rows, fixedHeaders: null };
}

function parseOfx(text) {
  importCheck(!/<!DOCTYPE|<!ENTITY/i.test(text), ImportProblem.XML);
  importCheck(/<\/OFX>/i.test(text), ImportProblem.FORMAT);
  const tag = (block, name) => {
    const m = new RegExp(`<${name}(?:\\s[^>]*)?>\\s*([^<\\r\\n]*)`, 'i').exec(block);
    return m ? decodeXmlEntities(m[1].trim()) : '';
  };
  const statements = [...text.matchAll(/<(STMTRS|CCSTMTRS)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)];
  importCheck(statements.length > 0, ImportProblem.FORMAT);
  let total = 0;
  return statements.map((st) => {
    const block = st[2];
    const currency = tag(block, 'CURDEF');
    const matches = [...block.matchAll(/<STMTTRN(?:\s[^>]*)?>([\s\S]*?)<\/STMTTRN>/gi)];
    const openCount = [...block.matchAll(/<STMTTRN(?:\s[^>]*)?>/gi)].length;
    importCheck(matches.length === openCount, ImportProblem.FORMAT);
    const rows = matches.map((m, idx) => {
      importCheck(++total <= MAX_ROWS, ImportProblem.SIZE);
      const tx = m[1];
      const date = tag(tx, 'DTPOSTED');
      const day = /^\d{8}/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}` : date;
      const name = tag(tx, 'NAME') || tag(tx, 'MEMO');
      return {
        number: idx + 1,
        cells: [day, name, tag(tx, 'TRNAMT'), currency, tag(tx, 'TRNTYPE'), tag(tx, 'FITID')],
        numericCells: new Set(),
      };
    });
    return { name: tag(block, 'ACCTID').slice(-4), rows, fixedHeaders: [...FIXED_HEADERS] };
  });
}

function parseQif(text) {
  const rows = [];
  let record = new Map();
  let section = '';
  let firstLine = 1;
  const valid = new Set(['bank', 'cash', 'ccard', 'oth a', 'oth l']);
  const lines = text.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].replace(/\r$/, '');
    if (line.startsWith('!')) {
      importCheck(record.size === 0 && /^!Type:/i.test(line), ImportProblem.FORMAT, idx + 1);
      section = line.slice(line.indexOf(':') + 1).toLowerCase();
      importCheck(valid.has(section), ImportProblem.FORMAT, idx + 1);
    } else if (line === '^') {
      importCheck(record.size > 0, ImportProblem.FORMAT, idx + 1);
      importCheck(rows.length < MAX_ROWS, ImportProblem.SIZE);
      const cat = record.get('L') || '';
      const transfer = cat.startsWith('[') && cat.endsWith(']');
      rows.push({
        number: firstLine,
        cells: [
          record.get('D') || '',
          record.get('P') ?? record.get('M') ?? '',
          record.get('T') ?? record.get('U') ?? '',
          '',
          transfer ? 'TRANSFER' : '',
          record.get('N') || '',
        ],
        numericCells: new Set(),
      });
      record = new Map();
    } else if (line.trim().length > 0) {
      importCheck(valid.has(section), ImportProblem.FORMAT, idx + 1);
      importCheck(line.length <= MAX_CELL, ImportProblem.SIZE, idx + 1);
      if (record.size === 0) firstLine = idx + 1;
      const code = line[0];
      if ('DTPMLNU'.includes(code)) {
        importCheck(!record.has(code), ImportProblem.FORMAT, idx + 1);
        record.set(code, line.slice(1));
      }
    }
  }
  importCheck(record.size === 0, ImportProblem.FORMAT);
  const hasTransfer = rows.some((r) => r.cells[4] === 'TRANSFER');
  const prepared = hasTransfer
    ? rows.map((r) => {
        const c = [...r.cells];
        if (!c[4]) {
          const amt = c[2].trim().replace(/\u2212/g, '-');
          c[4] = amt.startsWith('-') || (amt.startsWith('(') && amt.endsWith(')')) ? 'DEBIT' : 'CREDIT';
        }
        return { ...r, cells: c };
      })
    : rows;
  return [{
    name: '',
    rows: prepared,
    fixedHeaders: hasTransfer ? [...FIXED_HEADERS] : FIXED_HEADERS.map((h) => (h === 'Type' ? '' : h)),
  }];
}

export const StatementReaders = {
  MAX_BYTES,
  MAX_ROWS,
  MAX_COLUMNS,
  MAX_CELL,
  csv: parseCsv,

  async read(inputBytes, fileName = '', encoding = 'UTF-8', delimiter = null) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    importCheck(bytes.length > 0, ImportProblem.EMPTY);
    importCheck(bytes.length <= MAX_BYTES, ImportProblem.SIZE);
    const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
    const isPdf = ext === 'pdf' || bytesToLatin1(bytes.subarray(0, 5)) === '%PDF-';
    if (ext === 'xls' || (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)) {
      throw new StatementException(ImportProblem.XLS);
    }
    let tables;
    if (isPdf) {
      tables = await StatementPdf.read(bytes);
    } else if (ext === 'xlsx' || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      tables = await StatementXlsx.read(bytes);
    } else {
      const allowedEnc = new Set(['UTF-8', 'windows-1251', 'windows-1250', 'UTF-16LE', 'UTF-16BE']);
      importCheck(allowedEnc.has(encoding), ImportProblem.ENCODING);
      let text;
      try {
        text = new TextDecoder(encoding.toLowerCase(), { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
      } catch {
        throw new StatementException(ImportProblem.ENCODING);
      }
      importCheck(!text.includes('\u0000'), ImportProblem.ENCODING);
      if (ext === 'ofx' || ext === 'qfx' || /<OFX[\s>]/i.test(text)) {
        tables = parseOfx(text);
      } else if (ext === 'qif' || /^\s*!Type:/i.test(text)) {
        tables = parseQif(text);
      } else if (['csv', 'tsv', 'txt', ''].includes(ext)) {
        tables = [parseCsv(text, delimiter ?? (ext === 'tsv' ? '\t' : detectDelimiter(text)))];
      } else {
        throw new StatementException(ImportProblem.FORMAT);
      }
    }
    const totalRows = tables.reduce((acc, t) => acc + t.rows.length, 0);
    importCheck(tables.length > 0 && totalRows >= 1 && totalRows <= MAX_ROWS, ImportProblem.SIZE);
    return { sha256: sha256Hex(bytes), tables };
  },
};

// ============================================================================
// StatementImport — Column Mapping, Parsing, Duplicate Reconciliation Preview
// ============================================================================
const MCC_HEADERS = new Set(['mcc', 'codmcc', 'mcccode', 'merchantcategorycode', 'кодmcc', 'mccкод']);

export const StatementImport = {
  sha256: sha256Hex,

  columns(table, headerRows = 1) {
    if (table.fixedHeaders) return [...table.fixedHeaders];
    const width = Math.max(0, ...table.rows.map((r) => r.cells.length));
    const header = table.rows[headerRows - 1]?.cells || [];
    return Array.from({ length: width }, (_, i) => header[i] || '');
  },

  suggest(table) {
    const cols = this.columns(table, 1).map((c) => CategoryEngine.identity(c).replace(/\s+/g, ''));
    const col = (...names) => cols.findIndex((c) => names.includes(c));
    let currency = col('currency', 'ccy', 'валюта', 'valuta', 'moneda');
    if (table.fixedHeaders && table.rows.every((r) => !(r.cells[currency] || '').trim())) currency = -1;
    return {
      headerRows: table.fixedHeaders ? 0 : 1,
      date: col('date', 'transactiondate', 'bookingdate', 'data', 'dataoperatiunii', 'дата', 'датаоперации'),
      merchant: col('merchant', 'description', 'payee', 'name', 'details', 'descriere', 'beneficiar', 'описание', 'получатель'),
      amount: col('amount', 'suma', 'sum', 'сумма', 'valoare'),
      debit: col('debit', 'withdrawal', 'расход'),
      credit: col('credit', 'deposit', 'приход'),
      currency,
      type: col('type', 'tip', 'тип'),
      reference: col('reference', 'rrn', 'fitid', 'referinta', 'номер'),
      defaultCurrency: '',
      dateOrder: 'DMY',
      decimal: 'DOT',
      direction: 'SIGNED',
      expenseValues: 'DEBIT,EXPENSE,PAYMENT,POS,ATM,CHECK,FEE,DIRECTDEBIT,REPEATPMT,SRVCHG,оплата,расход,plată,plata,debit',
      incomeValues: 'CREDIT,INCOME,DEP,DIRECTDEP,доход,зачисление,venit,credit',
      refundValues: 'REFUND,RETURN,возврат,rambursare',
      transferValues: 'TRANSFER,XFER,перевод,transfer',
      originalAmount: col('originalamount', 'transactionamount', 'sumainitiala', 'исходнаясумма'),
      originalCurrency: col('originalcurrency', 'transactioncurrency', 'valutainitiala', 'исходнаявалюта'),
      card: col('card', 'cardnumber', 'cardlast4', 'карта', 'номеркарты'),
    };
  },

  money(raw, decimal = 'DOT') {
    let value = String(raw ?? '').trim().replace(/\u2212/g, '-');
    const parentheses = value.startsWith('(') && value.endsWith(')');
    if (parentheses) value = value.slice(1, -1).trim();
    importCheck(value.length > 0, ImportProblem.AMOUNT);
    const sign = value.startsWith('-') ? -1 : 1;
    if (value[0] === '+' || value[0] === '-') value = value.slice(1);
    importCheck(!parentheses || sign === 1, ImportProblem.AMOUNT);
    const point = decimal === 'DOT' ? '.' : ',';
    const group = decimal === 'DOT' ? ',' : '.';
    const halves = value.split(point);
    importCheck(halves.length === 1 || halves.length === 2, ImportProblem.AMOUNT);
    const integer = halves[0].replace(/\u00a0|\u202f/g, ' ').replace(/\u2019/g, "'");
    const seps = new Set([...integer].filter((c) => c === group || c === ' ' || c === "'"));
    importCheck(seps.size <= 1, ImportProblem.AMOUNT);
    const groups = seps.size === 0 ? [integer] : integer.split([...seps][0]);
    importCheck(
      groups.every((g) => /^\d+$/.test(g)) &&
        (groups.length === 1 || (groups[0].length >= 1 && groups[0].length <= 3 && groups.slice(1).every((g) => g.length === 3))),
      ImportProblem.AMOUNT,
    );
    const frac = halves[1];
    importCheck(frac === undefined || (/^\d{1,2}$/.test(frac)), ImportProblem.AMOUNT);
    const digits = groups.join('');
    const fracPadded = (frac || '').padEnd(2, '0');
    const mag = Number(BigInt(digits) * 100n + BigInt(fracPadded));
    const amount = mag * (parentheses ? -1 : sign);
    importCheck(Number.isSafeInteger(amount) && amount >= -LedgerValidation.MAX_MONEY && amount <= LedgerValidation.MAX_MONEY && amount !== 0, ImportProblem.AMOUNT);
    return amount;
  },

  date(raw, order = 'DMY') {
    const text = String(raw ?? '').trim();
    let y; let m; let d;
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(text);
    if (iso) {
      y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]);
    } else {
      const parts = text.replace(/[.\-']/g, '/').split('/');
      importCheck(parts.length === 3 && parts.every((p) => /^\d+$/.test(p)), ImportProblem.DATE);
      if (order === 'YMD') { [y, m, d] = parts.map(Number); }
      else if (order === 'MDY' || order === 'MDY_SHORT') { [m, d, y] = parts.map(Number); }
      else { [d, m, y] = parts.map(Number); }
      if (y < 100 && (order === 'DMY_SHORT' || order === 'MDY_SHORT')) y += y >= 70 ? 1900 : 2000;
    }
    const dt = new Date(Date.UTC(y, m - 1, d));
    importCheck(
      y >= 1970 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d,
      ImportProblem.DATE,
    );
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  },

  preview(document, tableIndex, mapping, snapshot) {
    const table = document.tables[tableIndex];
    const dupKey = (tx) => `${tx.currency}|${tx.amountMinorUnits}|${tx.txType}|${CategoryEngine.identity(tx.normalizedMerchant)}|${dateStrFromMs(tx.timestampMs)}`;
    const existingByDup = new Map();
    for (const tx of snapshot.transactions) {
      const k = dupKey(tx);
      if (!existingByDup.has(k)) existingByDup.set(k, []);
      existingByDup.get(k).push(tx);
    }
    const receipts = new Set(snapshot.receipts.map((r) => r.eventId));
    const merchantMemory = new MerchantCategoryMemory(snapshot.transactions);
    const hdrs = this.columns(table, mapping.headerRows);
    const mccCols = hdrs
      .map((h, i) => (MCC_HEADERS.has(CategoryEngine.identity(h).replace(/\s+/g, '')) ? i : -1))
      .filter((i) => i >= 0);
    const mccCol = mccCols.length === 1 ? mccCols[0] : -1;
    const data = table.fixedHeaders ? table.rows : table.rows.slice(mapping.headerRows);
    importCheck(data.length > 0, ImportProblem.EMPTY);

    const previews = data.map((row) => {
      const event = `statement:${document.sha256}:${tableIndex}:${row.number}`;
      try {
        const field = (idx) => {
          if (idx < 0) return '';
          const v = row.cells[idx];
          importCheck(v !== undefined, ImportProblem.COLUMNS);
          const t = v.trim();
          importCheck(t !== '#FORMULA' && t !== '#INVALID', ImportProblem.COLUMNS);
          return t;
        };
        const amtAt = (idx) => this.money(field(idx), row.numericCells?.has?.(idx) ? 'DOT' : mapping.decimal);
        const day = this.date(field(mapping.date), mapping.dateOrder);
        const merchant = field(mapping.merchant);
        importCheck(merchant.length > 0 && merchant.length <= 2000, ImportProblem.MERCHANT);
        const currency = (mapping.currency < 0 ? mapping.defaultCurrency : field(mapping.currency)).toUpperCase();
        importCheck(LedgerValidation.currencies.has(currency), ImportProblem.CURRENCY);
        const separate = mapping.debit >= 0 || mapping.credit >= 0;
        let origAmount;
        if (separate) {
          const side = (idx) => {
            const t = field(idx);
            if (!t || /^[+-]?0+(?:[.,]0{1,2})?$/.test(t)) return 0;
            const a = amtAt(idx);
            importCheck(a > 0, ImportProblem.AMOUNT);
            return a;
          };
          const deb = side(mapping.debit);
          const cred = side(mapping.credit);
          importCheck((deb > 0) !== (cred > 0), ImportProblem.AMOUNT);
          origAmount = cred - deb;
        } else {
          origAmount = amtAt(mapping.amount);
        }
        const amount = mapping.direction === 'INVERTED' && !separate ? -origAmount : origAmount;
        const typeVal = field(mapping.type).toLowerCase();
        const toks = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        let txType;
        if (mapping.type >= 0) {
          const matches = [
            ['EXPENSE', mapping.expenseValues],
            ['INCOME', mapping.incomeValues],
            ['REFUND', mapping.refundValues],
            ['TRANSFER', mapping.transferValues],
          ].filter(([, list]) => toks(list).includes(typeVal));
          importCheck(matches.length === 1, ImportProblem.TYPE);
          txType = matches[0][0];
        } else if (mapping.direction === 'SIGNED' || mapping.direction === 'INVERTED') {
          txType = amount > 0 ? 'INCOME' : 'EXPENSE';
        } else {
          txType = mapping.direction;
        }
        const signed = Math.abs(amount) * (txType === 'INCOME' || txType === 'REFUND' ? 1 : -1);
        const origVal = field(mapping.originalAmount);
        const origCode = field(mapping.originalCurrency).toUpperCase();
        importCheck((origVal === '') === (origCode === ''), ImportProblem.CURRENCY);
        const purchaseCurrency = origCode || currency;
        importCheck(LedgerValidation.currencies.has(purchaseCurrency), ImportProblem.CURRENCY);
        const purchaseAmount = origVal === '' ? (txType === 'TRANSFER' ? origAmount : signed) : Math.abs(amtAt(mapping.originalAmount)) * (signed > 0 ? 1 : -1);
        const cardRaw = field(mapping.card).replace(/[\s-]/g, '');
        importCheck(cardRaw === '' || (/^[0-9*•xX]{4,24}$/.test(cardRaw) && /^\d{4}$/.test(cardRaw.slice(-4))), ImportProblem.COLUMNS);
        const card = cardRaw ? cardRaw.slice(-4) : null;
        const timestampMs = Date.parse(`${day}T00:00:00Z`);
        const automatic = CategoryEngine.decide(merchant, txType, CategoryEngine.matchingRule(merchant, snapshot.rules));
        const bankCode = mccCol >= 0 ? (row.cells[mccCol] || '').trim() : '';
        const cat = merchantMemory.suggest(merchant, txType, BankCategoryEvidence.fromStatement(bankCode, txType, automatic), timestampMs);
        const ref = field(mapping.reference);
        const tx = makeTransaction({
          id: 0,
          dedupHash: event,
          timestampMs,
          rawMerchant: merchant,
          normalizedMerchant: merchant,
          amountMinorUnits: signed,
          originalAmountMinorUnits: purchaseAmount,
          currency,
          originalCurrency: purchaseCurrency,
          cardLast4: card,
          category: cat.category,
          categorizationSource: cat.provenance,
          sourceApp: 'STATEMENT',
          txType,
          captureState: txType === 'TRANSFER' ? 'REVIEW' : 'CONFIRMED',
          notificationKeyHash: ref ? `statement-ref:${sha256Hex(ref)}` : '',
          reviewReason: txType === 'TRANSFER' ? 'STATEMENT_TRANSFER' : '',
          userConfirmed: txType !== 'TRANSFER',
          categoryNeedsReview: cat.needsReview,
        });
        LedgerValidation.transaction(tx);
        return {
          sourceRow: row.number,
          cells: row.cells,
          transaction: tx,
          problem: null,
          alreadyImported: receipts.has(event),
          duplicate: false,
          matched: false,
          account: card || (/^\d{4}$/.test(table.name) ? table.name : ''),
        };
      } catch (e) {
        return {
          sourceRow: row.number,
          cells: row.cells,
          transaction: null,
          problem: e instanceof StatementException ? e.problem : ImportProblem.FORMAT,
          alreadyImported: receipts.has(event),
          duplicate: false,
          matched: false,
          account: '',
        };
      }
    });

    const dupCounts = new Map();
    for (const p of previews) {
      if (!p.transaction) continue;
      const k = dupKey(p.transaction);
      dupCounts.set(k, (dupCounts.get(k) || 0) + 1);
    }

    const finalRows = previews.map((row) => {
      const tx = row.transaction;
      if (!tx || row.alreadyImported) return { ...row, selectable: false, proposed: false };
      const k = dupKey(tx);
      const candidates = (existingByDup.get(k) || []).filter(
        (other) =>
          (tx.cardLast4 == null || other.cardLast4 == null || tx.cardLast4 === other.cardLast4) &&
          (!other.notificationKeyHash.startsWith('statement-ref:') || !tx.notificationKeyHash || other.notificationKeyHash === tx.notificationKeyHash),
      );
      const repeated = (dupCounts.get(k) || 0) > 1;
      const candidate = candidates.length === 1 ? candidates[0] : null;
      const matched =
        !repeated &&
        candidate !== null &&
        TransactionAccounting.countable(tx) &&
        TransactionAccounting.countable(candidate) &&
        CategoryEngine.identity(tx.normalizedMerchant) !== '' &&
        ((candidate.notificationKeyHash.startsWith('statement-ref:') && candidate.notificationKeyHash === tx.notificationKeyHash) ||
          (candidate.sourceApp.split('+').some((s) => s === 'WALLET' || s === 'APPLE_PAY' || BankSources.isBankSource(s)) &&
            candidate.notificationKeyHash !== ''));
      const duplicate = !matched && (repeated || candidates.length > 0);
      const selectable = !row.alreadyImported && row.problem === null;
      const proposed = selectable && !matched && !duplicate;
      return { ...row, matched, duplicate, selectable, proposed };
    });

    return {
      fingerprint: BackupCodec.fingerprint(snapshot),
      rows: finalRows,
      safeMissingRows() {
        return new Set(finalRows.filter((r) => r.proposed && r.transaction?.captureState === 'CONFIRMED').map((r) => r.sourceRow));
      },
    };
  },
};
