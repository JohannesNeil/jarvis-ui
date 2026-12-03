/**
 * Study Vault AI Memory & Lightweight Book/Document Indexing
 * Extracts chapter/topic structure, concise summary, and overlapping BM25-searchable chunks.
 */
import { state, uid } from "./state.js";
import { vaultList, vaultUpsert, vaultDelete, vaultSearch, renderVaultCitations } from "./vault-api.js";

export { vaultList, vaultUpsert, vaultDelete, vaultSearch, renderVaultCitations };

const CHUNK_TARGET_CHARS = 520;
const CHUNK_OVERLAP_CHARS = 80;
const MAX_CHUNKS_PER_DOC = 140;

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by",
  "is", "was", "are", "were", "be", "been", "being", "have", "has", "had", "do", "does",
  "did", "will", "would", "could", "should", "may", "might", "shall", "can", "i", "you",
  "he", "she", "it", "we", "they", "this", "that", "these", "those", "what", "which",
  "who", "when", "where", "why", "how", "all", "any", "each", "every", "some", "no"
]);

function extractChaptersAndTopics(text) {
  const chapters = [];
  const seen = new Set();
  const lines = String(text || "").split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 120) continue;
    const isHeading =
      /^#{1,4}\s+\S/.test(line) ||
      /^(?:chapter|unit|module|section|part|lecture|lesson)\s+[0-9ivx]+/i.test(line) ||
      /^\[(?:page|slide)\s+\d+\]/i.test(line);
    if (!isHeading) continue;

    const cleaned = line
      .replace(/^#{1,4}\s+/, "")
      .replace(/^\[(?:page|slide)\s+\d+\]\s*/i, "")
      .trim();
    if (cleaned.length < 4 || cleaned.length > 95) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      chapters.push(cleaned);
    }
    if (chapters.length >= 16) break;
  }
  return chapters;
}

function buildStructuredSummary(name, text, chapters) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const lead = clean.slice(0, 320);
  const topicPart = chapters.length
    ? `Topics/Chapters: ${chapters.slice(0, 8).join(" • ")}. `
    : "";
  return `${name}: ${topicPart}${lead}${clean.length > 320 ? "..." : ""}`.slice(0, 720);
}

export function chunkVaultText(rawText, docId, name) {
  const text = String(rawText || "").trim();
  if (!text) return [];

  const sections = text
    .split(/(?=\n#{1,4}\s)|(?:\n{2,})|(?=\[(?:Page|Slide)\s+\d+\])/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let buffer = "";

  const pushChunk = () => {
    const clean = buffer.trim();
    if (!clean) return;
    chunks.push({
      docId,
      title: name,
      chunkIndex: chunks.length,
      snippet: clean.slice(0, 220),
      text: clean.slice(0, 680)
    });
  };

  for (const sec of sections) {
    if (chunks.length >= MAX_CHUNKS_PER_DOC) break;
    if (sec.length > CHUNK_TARGET_CHARS * 1.4) {
      if (buffer) {
        pushChunk();
        buffer = "";
      }
      for (let i = 0; i < sec.length && chunks.length < MAX_CHUNKS_PER_DOC; i += CHUNK_TARGET_CHARS - CHUNK_OVERLAP_CHARS) {
        buffer = sec.slice(i, i + CHUNK_TARGET_CHARS);
        pushChunk();
      }
      buffer = "";
      continue;
    }

    if (buffer.length + sec.length + 1 <= CHUNK_TARGET_CHARS) {
      buffer += (buffer ? " " : "") + sec;
    } else {
      pushChunk();
      const overlap = buffer.slice(-CHUNK_OVERLAP_CHARS).trim();
      buffer = (overlap ? overlap + " " : "") + sec;
    }
  }
  if (buffer && chunks.length < MAX_CHUNKS_PER_DOC) {
    pushChunk();
  }
  return chunks;
}

export function indexVaultDocument({ id = uid(), name = "Document", content = "" } = {}) {
  const text = String(content || "").trim();
  const chapters = extractChaptersAndTopics(text);
  const summary = buildStructuredSummary(name, text, chapters);
  const chunks = chunkVaultText(text, id, name);
  return {
    id,
    docId: id,
    name: String(name || "Document").trim(),
    size: text.length,
    summary,
    chapters,
    chunks,
    chunkCount: chunks.length,
    content: text.slice(0, 48000),
    updatedAt: Date.now()
  };
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

export function retrieveVaultMemoryContext(query, vaultDocs = state.vault, maxPassages = 5) {
  const docs = Array.isArray(vaultDocs) ? vaultDocs : [];
  if (!docs.length) return "";

  const q = String(query || "").trim();
  const qTokens = tokenize(q);

  if (!qTokens.length) {
    return docs
      .slice(0, 4)
      .map((d) => `[Vault Summary: ${d.name}]\n${d.summary || String(d.content || "").slice(0, 400)}`)
      .join("\n\n");
  }

  const allChunks = [];
  for (const doc of docs) {
    if (!doc) continue;
    const docChunks =
      Array.isArray(doc.chunks) && doc.chunks.length
        ? doc.chunks
        : doc.content
        ? chunkVaultText(doc.content, doc.id || doc.docId, doc.name)
        : [];

    for (const ch of docChunks) {
      allChunks.push({
        docName: doc.name || "Vault Document",
        summary: doc.summary || "",
        text: ch.text || ch.snippet || "",
        chunkIndex: ch.chunkIndex || 0
      });
    }
    if (!docChunks.length && doc.summary) {
      allChunks.push({
        docName: doc.name || "Vault Document",
        summary: doc.summary,
        text: doc.summary,
        chunkIndex: 0
      });
    }
  }

  if (!allChunks.length) return "";

  const qLower = q.toLowerCase();
  const totalDocs = allChunks.length;
  const avgLen =
    allChunks.reduce((sum, c) => sum + tokenize(c.text).length, 0) / Math.max(totalDocs, 1);

  const scored = allChunks.map((chunk) => {
    const tokens = tokenize(chunk.text);
    const tf = {};
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    let score = 0;
    for (const qt of qTokens) {
      const f = tf[qt] || 0;
      if (!f) continue;
      const idf = Math.log(1 + totalDocs / 1.5);
      score += idf * ((f * 2.5) / (f + 1.5 * (0.25 + 0.75 * (tokens.length / Math.max(avgLen, 1)))));
    }
    if (chunk.text.toLowerCase().includes(qLower)) score += 3.5;
    if (chunk.docName.toLowerCase().includes(qLower)) score += 2.0;
    return { ...chunk, score };
  });

  const top = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPassages);

  if (!top.length) {
    return docs
      .slice(0, 3)
      .map((d) => `[Vault Index: ${d.name}]\n${d.summary || String(d.content || "").slice(0, 420)}`)
      .join("\n\n");
  }

  return top
    .map((hit, i) => `[Vault Memory §${i + 1}: ${hit.docName}]\n${hit.text}`)
    .join("\n\n");
}
