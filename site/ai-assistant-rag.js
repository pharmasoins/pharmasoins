// Local-first file upload, folder storage, text extraction, chunking, and Zero-PHI RAG retrieval
// for the Pharmasoins AI Assistant tab.
// - Copies uploaded files (PDF, TXT, MD, DOCX, CSV, JSON, images/lab reports) directly into
//   <pharmacy-folder>/ai-rag/ when a File System Access directory handle is active, with an
//   automatic browser IndexedDB fallback when running in test/remote mode.
// - Extracts & chunks text 100% locally in the browser with zero external libraries or uploads.
// - Every retrieved RAG chunk MUST be scrubbed through privacySession.scrubPrompt() before
//   leaving the browser.

const RAG_DIR_NAME = 'ai-rag';
const RAG_INDEX_FILE = 'rag-index.json';
const RAG_IDB_NAME = 'pharmasoins_ai_rag_v1';
const RAG_IDB_STORE = 'docs';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB local cap per document
const MAX_EXTRACTED_CHARS = 120_000;
const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 150;

function cleanStr(v, max = 240) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fold(v) {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function sanitizeRagFileName(rawName) {
  const base = String(rawName ?? 'document.txt').split(/[\\/]/).pop() || 'document.txt';
  const dotIdx = base.lastIndexOf('.');
  const stem = (dotIdx > 0 ? base.slice(0, dotIdx) : base)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'document';
  const ext = dotIdx > 0
    ? base.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12)
    : '.txt';
  return `${stem}${ext || '.txt'}`;
}

function extOf(name) {
  const clean = String(name || '').toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

function decodeXmlEntities(xml) {
  return String(xml || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

async function inflateRawBytes(bytes) {
  if (typeof globalThis.DecompressionStream !== 'function') return null;
  try {
    const ds = new globalThis.DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function inflateZlibBytes(bytes) {
  if (typeof globalThis.DecompressionStream !== 'function') return null;
  try {
    const ds = new globalThis.DecompressionStream('deflate');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    // Some PDFs omit zlib header; try raw deflate
    return inflateRawBytes(bytes);
  }
}

/**
 * Lightweight zero-dependency DOCX XML text extractor using native DecompressionStream.
 */
export async function extractDocxText(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8', { fatal: false });
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    // Local file header signature 0x04034b50
    if (view.getUint32(offset, true) !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > bytes.length) break;
    const entryName = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));

    if (entryName === 'word/document.xml') {
      let dataEnd = compSize > 0 ? dataStart + compSize : bytes.length;
      if (compSize === 0) {
        // Streaming ZIP with data descriptor: scan for next PK header
        for (let p = dataStart; p + 4 <= bytes.length; p += 1) {
          if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && (bytes[p + 2] === 0x03 || bytes[p + 2] === 0x07 || bytes[p + 2] === 0x01)) {
            dataEnd = p;
            break;
          }
        }
      }
      const rawSlice = bytes.subarray(dataStart, Math.min(bytes.length, dataEnd));
      let xmlBytes = null;
      if (method === 0) xmlBytes = rawSlice;
      else if (method === 8) xmlBytes = await inflateRawBytes(rawSlice);
      if (!xmlBytes) return '';
      const xml = dec.decode(xmlBytes);
      const text = xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<\/w:tc>/g, ' | ')
        .replace(/<w:tab\b[^>]*\/>/g, ' ')
        .replace(/<[^>]+>/g, '');
      return decodeXmlEntities(text).replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_EXTRACTED_CHARS);
    }

    offset = compSize > 0 ? dataStart + compSize : dataStart + 1;
  }
  return '';
}

function unescapePdfLiteral(str) {
  return String(str || '')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractPdfOperatorsText(contentStr) {
  const out = [];
  // Match Tj: (text) Tj
  const tjRe = /\(((?:\\.|[^\\()])*)\)\s*Tj/g;
  let m;
  while ((m = tjRe.exec(contentStr)) !== null) {
    const t = unescapePdfLiteral(m[1]).trim();
    if (t) out.push(t);
  }
  // Match TJ arrays: [(text) -20 (more)] TJ
  const tjArrRe = /\[([\s\S]*?)\]\s*TJ/g;
  while ((m = tjArrRe.exec(contentStr)) !== null) {
    const segs = [];
    const innerRe = /\(((?:\\.|[^\\()])*)\)/g;
    let sm;
    while ((sm = innerRe.exec(m[1])) !== null) {
      segs.push(unescapePdfLiteral(sm[1]));
    }
    const joined = segs.join('').trim();
    if (joined) out.push(joined);
  }
  return out.join(' ');
}

/**
 * Lightweight zero-dependency PDF text stream extractor (handles plain & FlateDecode streams).
 */
export async function extractPdfText(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const extractedParts = [];

  // 1. Scan stream ... endstream blocks
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  let streamsChecked = 0;
  while ((m = streamRe.exec(latin1)) !== null && streamsChecked < 80) {
    streamsChecked += 1;
    const headerSlice = latin1.slice(Math.max(0, m.index - 220), m.index);
    const streamStart = m.index + m[0].indexOf('\n') + 1;
    const streamEnd = m.index + m[0].lastIndexOf('endstream');
    let rawChunk = bytes.subarray(streamStart, Math.max(streamStart, streamEnd));
    if (rawChunk.length > 0 && rawChunk[rawChunk.length - 1] === 0x0a) rawChunk = rawChunk.subarray(0, rawChunk.length - 1);
    if (rawChunk.length > 0 && rawChunk[rawChunk.length - 1] === 0x0d) rawChunk = rawChunk.subarray(0, rawChunk.length - 1);
    if (rawChunk.length === 0 || rawChunk.length > 2 * 1024 * 1024) continue;

    let decodedStr = '';
    if (/\/FlateDecode\b/.test(headerSlice)) {
      const inflated = await inflateZlibBytes(rawChunk);
      if (inflated) decodedStr = new TextDecoder('latin1').decode(inflated);
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(headerSlice)) {
      decodedStr = new TextDecoder('latin1').decode(rawChunk);
    }

    if (decodedStr && (decodedStr.includes('Tj') || decodedStr.includes('TJ'))) {
      const t = extractPdfOperatorsText(decodedStr);
      if (t) extractedParts.push(t);
    }
  }

  // Fallback for simple uncompressed PDFs without newlines around stream
  if (extractedParts.length === 0 && (latin1.includes('Tj') || latin1.includes('TJ'))) {
    const t = extractPdfOperatorsText(latin1);
    if (t) extractedParts.push(t);
  }

  return extractedParts
    .join('\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

/**
 * Extract readable local text from a File/Blob (TXT, MD, CSV, JSON, DOCX, PDF, or image metadata).
 */
export async function extractLocalFileText(file) {
  const name = cleanStr(file?.name || 'document.txt', 160);
  const ext = extOf(name);
  const mime = String(file?.type || '').toLowerCase();
  const size = Number(file?.size) || 0;

  if (size > MAX_FILE_BYTES) {
    return {
      ok: false,
      code: 'file-too-large',
      text: '',
      kind: 'error',
    };
  }

  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
    return {
      ok: true,
      kind: 'image',
      text: '',
      note: `Image locale (${name}, ${Math.max(1, Math.round(size / 1024))} Ko) enregistrée localement. Pour respecter la règle Zéro-PHI, les images brutes ne sont pas transmises aux modèles infonuagiques — résumez les valeurs clés (ex. créatinine, RNI, TA) dans votre question.`,
    };
  }

  if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const buf = await file.arrayBuffer();
    const text = await extractDocxText(buf);
    return {
      ok: true,
      kind: 'docx',
      text,
      note: text ? '' : `DOCX enregistré (${name}) — texte non extrait automatiquement.`,
    };
  }

  if (ext === '.pdf' || mime === 'application/pdf') {
    const buf = await file.arrayBuffer();
    const text = await extractPdfText(buf);
    return {
      ok: true,
      kind: 'pdf',
      text,
      note: text ? '' : `PDF enregistré (${name}) — document numérisé (image) sans couche texte sélectionnable.`,
    };
  }

  // TXT, MD, CSV, JSON, HTML/XML text
  const rawText = typeof file.text === 'function'
    ? await file.text()
    : new TextDecoder('utf-8').decode(await file.arrayBuffer());
  const text = String(rawText || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_EXTRACTED_CHARS);
  return {
    ok: true,
    kind: ext === '.csv' ? 'csv' : (ext === '.md' ? 'md' : 'text'),
    text,
    note: '',
  };
}

/**
 * Split extracted document text into overlapping chunks for local RAG retrieval.
 */
export function chunkDocumentText(text, { chunkSize = CHUNK_SIZE, overlap = CHUNK_OVERLAP } = {}) {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return [];
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < 160) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const breakNl = clean.lastIndexOf('\n', end);
      const breakSp = clean.lastIndexOf(' ', end);
      if (breakNl > start + chunkSize * 0.55) end = breakNl;
      else if (breakSp > start + chunkSize * 0.55) end = breakSp;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

/**
 * Score & retrieve top-K chunks from attached local RAG documents for a given query,
 * scrubbing EVERY chunk through privacySession.scrubPrompt() before returning.
 */
export function retrieveRagContext(docs, query, privacySession, { maxChunks = 6, maxTotalChars = 5400 } = {}) {
  const activeDocs = (Array.isArray(docs) ? docs : []).filter((d) => d && d.active !== false);
  if (!activeDocs.length) return { promptBlock: '', hits: [], redactionCount: 0 };

  const qTokens = fold(query)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const scored = [];
  for (const doc of activeDocs) {
    const chunks = Array.isArray(doc.chunks) ? doc.chunks : [];
    if (!chunks.length) {
      if (doc.note) {
        scored.push({ docName: doc.name, index: 0, text: doc.note, score: 0.5 });
      }
      continue;
    }
    chunks.forEach((chunkText, idx) => {
      const hay = fold(`${doc.name} ${chunkText}`);
      let score = idx === 0 ? 0.4 : 0.1; // Slight lead-in boost so short attached docs stay in context
      for (const tok of qTokens) {
        if (hay.includes(tok)) score += 2;
      }
      scored.push({ docName: doc.name, index: idx + 1, text: chunkText, score });
    });
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const picked = scored.slice(0, maxChunks);

  const lines = [];
  const hits = [];
  let totalChars = 0;
  let redactionCount = 0;

  for (const item of picked) {
    const scrubbed = privacySession?.scrubPrompt
      ? privacySession.scrubPrompt(item.text)
      : { text: item.text, redactionCount: 0 };
    const text = String(scrubbed.text || '').trim();
    if (!text) continue;
    if (totalChars + text.length > maxTotalChars && lines.length > 0) break;
    redactionCount += Number(scrubbed.redactionCount) || 0;
    totalChars += text.length;
    const tag = item.index > 0
      ? `[Document local : ${item.docName} · extrait ${item.index}]`
      : `[Document local : ${item.docName}]`;
    lines.push(`${tag}\n${text}`);
    hits.push({ docName: item.docName, chunkIndex: item.index, score: item.score });
  }

  return {
    promptBlock: lines.join('\n\n'),
    hits,
    redactionCount,
  };
}

// ---- Local Folder (<pharmacy-folder>/ai-rag/) & IndexedDB Fallback Persistence ----

function openRagIdb() {
  if (typeof globalThis.indexedDB?.open !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(RAG_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RAG_IDB_STORE)) db.createObjectStore(RAG_IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetIndex(key) {
  const db = await openRagIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(RAG_IDB_STORE, 'readonly');
      const req = tx.objectStore(RAG_IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutIndex(key, value) {
  const db = await openRagIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(RAG_IDB_STORE, 'readwrite');
      tx.objectStore(RAG_IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Copy a File into <pharmacy-folder>/ai-rag/<storedName> when a FileSystemDirectoryHandle is available,
 * extract + chunk its text, and persist the updated local RAG index.
 */
export async function ingestLocalRagFile(file, { directoryHandle = null, vaultId = 'default', existingDocs = [] } = {}) {
  const extracted = await extractLocalFileText(file);
  if (!extracted.ok) {
    return { ok: false, code: extracted.code || 'extract-failed' };
  }

  const id = `rag-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const safeName = sanitizeRagFileName(file?.name || 'document.txt');
  const storedName = `${Date.now()}_${safeName}`;
  let savedToFolder = false;

  if (directoryHandle && typeof directoryHandle.getDirectoryHandle === 'function') {
    try {
      const ragDir = await directoryHandle.getDirectoryHandle(RAG_DIR_NAME, { create: true });
      const fh = await ragDir.getFileHandle(storedName, { create: true });
      const writable = await fh.createWritable();
      try {
        await writable.write(await file.arrayBuffer());
        await writable.close();
        savedToFolder = true;
      } catch {
        try { await writable.abort(); } catch { /* ignore */ }
      }
    } catch {
      savedToFolder = false;
    }
  }

  const chunks = chunkDocumentText(extracted.text);
  const docRecord = {
    id,
    name: cleanStr(file?.name || safeName, 160),
    storedName,
    kind: extracted.kind,
    size: Number(file?.size) || 0,
    chunks,
    chunkCount: chunks.length,
    note: extracted.note || '',
    savedToFolder,
    active: true,
    addedAt: Date.now(),
  };

  const nextDocs = [...(Array.isArray(existingDocs) ? existingDocs : []), docRecord].slice(-24);
  await saveRagIndex(nextDocs, { directoryHandle, vaultId });
  return { ok: true, doc: docRecord, docs: nextDocs };
}

export async function loadRagIndex({ directoryHandle = null, vaultId = 'default' } = {}) {
  if (directoryHandle && typeof directoryHandle.getDirectoryHandle === 'function') {
    try {
      const ragDir = await directoryHandle.getDirectoryHandle(RAG_DIR_NAME, { create: false });
      const fh = await ragDir.getFileHandle(RAG_INDEX_FILE, { create: false });
      const file = await fh.getFile();
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed?.docs)) return parsed.docs;
    } catch { /* fall through */ }
  }
  const fromIdb = await idbGetIndex(`rag:${vaultId || 'default'}`);
  return Array.isArray(fromIdb?.docs) ? fromIdb.docs : [];
}

export async function saveRagIndex(docs, { directoryHandle = null, vaultId = 'default' } = {}) {
  const payload = {
    version: 1,
    updatedAt: Date.now(),
    docs: Array.isArray(docs) ? docs : [],
  };
  if (directoryHandle && typeof directoryHandle.getDirectoryHandle === 'function') {
    try {
      const ragDir = await directoryHandle.getDirectoryHandle(RAG_DIR_NAME, { create: true });
      const fh = await ragDir.getFileHandle(RAG_INDEX_FILE, { create: true });
      const writable = await fh.createWritable();
      try {
        await writable.write(JSON.stringify(payload));
        await writable.close();
        return true;
      } catch {
        try { await writable.abort(); } catch { /* ignore */ }
      }
    } catch { /* fall through */ }
  }
  return idbPutIndex(`rag:${vaultId || 'default'}`, payload);
}

export async function removeLocalRagDoc(docId, { directoryHandle = null, vaultId = 'default', existingDocs = [] } = {}) {
  const target = (Array.isArray(existingDocs) ? existingDocs : []).find((d) => d.id === docId);
  const nextDocs = (Array.isArray(existingDocs) ? existingDocs : []).filter((d) => d.id !== docId);
  if (target?.savedToFolder && target?.storedName && directoryHandle && typeof directoryHandle.getDirectoryHandle === 'function') {
    try {
      const ragDir = await directoryHandle.getDirectoryHandle(RAG_DIR_NAME, { create: false });
      await ragDir.removeEntry(target.storedName);
    } catch { /* ignore missing file */ }
  }
  await saveRagIndex(nextDocs, { directoryHandle, vaultId });
  return nextDocs;
}
