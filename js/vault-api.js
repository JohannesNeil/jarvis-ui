/**
 * BATCH 6A — Vault API client helpers (Study Vault separate-file persistence)
 * Standalone module with no circular imports.
 */
import { state, getAuthHeaders } from "./state.js";
import { escapeHtml } from "./markdown.js";

function getApiBase() {
  return (state.apiUrl || "").replace(/\/+$/, "");
}

function apiPath(path) {
  const base = getApiBase();
  if (!base) return "";
  return /\/api$/i.test(base) ? `${base}${path}` : `${base}/api${path}`;
}

/**
 * List all vault documents (index only).
 */
export async function vaultList() {
  const res = await fetch(`${getApiBase()}/vault`, {
    headers: getAuthHeaders()
  });
  if (!res.ok) throw new Error(`Vault list failed: ${res.status}`);
  return res.json();
}

/**
 * Upsert (create or update) a vault document.
 * @param {string} docId   - Unique doc ID
 * @param {string} name    - Display name
 * @param {string} content - Full text content
 */
export async function vaultUpsert(docId, name, content) {
  const res = await fetch(`${getApiBase()}/vault`, {
    method: "POST",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ docId, name, content })
  });
  if (!res.ok) throw new Error(`Vault upsert failed: ${res.status}`);
  return res.json();
}

/**
 * Delete a vault document by ID.
 */
export async function vaultDelete(docId) {
  const res = await fetch(`${getApiBase()}/vault?id=${encodeURIComponent(docId)}`, {
    method: "DELETE",
    headers: getAuthHeaders()
  });
  if (!res.ok) throw new Error(`Vault delete failed: ${res.status}`);
  return res.json();
}

/* ================= OBSIDIAN VAULT MARKDOWN FILES (/api/vault/file) ================= */

function normalizeVaultFileEntry(item) {
  if (typeof item === "string") {
    const path = item;
    return { path, name: path.split("/").pop() || path, content: null };
  }
  if (!item || typeof item !== "object") return null;
  const path = item.path || item.file || item.name || item.id || "";
  if (!path) return null;
  return {
    path,
    name: item.name || path.split("/").pop() || path,
    content: item.content ?? item.text ?? item.markdown ?? null,
    size: Number(item.size || 0),
    updatedAt: Number(item.updatedAt || 0)
  };
}

/**
 * Lists Markdown files synced from the local Obsidian vault.
 * Returns { files: [{ path, name, content, size, updatedAt }] }
 */
export async function vaultFileList() {
  const res = await fetch(`${apiPath("/vault/file")}`, {
    headers: getAuthHeaders()
  });
  if (!res.ok) throw new Error(`Vault file list failed: ${res.status}`);
  const data = await res.json().catch(() => ({}));
  let rawFiles = Array.isArray(data)
    ? data
    : Array.isArray(data.files)
    ? data.files
    : Array.isArray(data.items)
    ? data.items
    : data.file
    ? [data.file]
    : data.path
    ? [data]
    : data.files && typeof data.files === "object"
    ? Object.entries(data.files).map(([path, value]) =>
        typeof value === "string" ? { path, content: value } : { path, ...(value || {}) }
      )
    : [];

  const files = [];
  const walk = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item) continue;
      if (item.children || item.files) {
        walk(item.children || item.files);
      }
      const entry = normalizeVaultFileEntry(item);
      if (entry && /\.(md|markdown)$/i.test(entry.path)) files.push(entry);
    }
  };
  walk(rawFiles);
  return { files };
}

/**
 * Reads a single Markdown file from the Obsidian vault.
 */
export async function vaultFileGet(path) {
  const res = await fetch(
    `${apiPath("/vault/file")}?path=${encodeURIComponent(path)}&file=${encodeURIComponent(path)}`,
    { headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(`Vault file read failed: ${res.status}`);
  const data = await res.json().catch(() => ({}));
  if (typeof data === "string") return { path, content: data };
  const entry = normalizeVaultFileEntry(data.file || data);
  return entry || { path, content: "" };
}

/**
 * Persists raw Markdown back to KV and the local Obsidian vault.
 */
export async function vaultFileSave(path, content) {
  const res = await fetch(`${apiPath("/vault/file")}`, {
    method: "PUT",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path, file: path, name: path, content: String(content ?? "") })
  });
  if (!res.ok) throw new Error(`Vault file save failed: ${res.status}`);
  return res.json().catch(() => ({}));
}

/* ================= SEPARATE-FILE STUDY VAULT (/api/study-vault) ================= */

function normalizeStudyVaultDoc(item) {
  if (!item || typeof item !== "object") return null;
  const id = item.id || item.docId || item.documentId || "";
  if (!id) return null;
  const content = item.content ?? item.text ?? null;
  return {
    id,
    docId: id,
    name: item.name || item.title || "Document",
    content: content == null ? null : String(content),
    size: Number(item.size || (content ? content.length : 0)),
    chunkCount: Number(item.chunkCount || item.chunks || 0),
    summary: item.summary || "",
    updatedAt: Number(item.updatedAt || 0)
  };
}

/**
 * Lists all Study Vault documents (index/metadata only).
 */
export async function studyVaultList() {
  const res = await fetch(`${apiPath("/study-vault")}`, {
    headers: getAuthHeaders()
  });
  if (!res.ok) throw new Error(`Study vault list failed: ${res.status}`);
  const data = await res.json().catch(() => ({}));
  const rawDocs = Array.isArray(data)
    ? data
    : Array.isArray(data.documents)
    ? data.documents
    : Array.isArray(data.docs)
    ? data.docs
    : Array.isArray(data.items)
    ? data.items
    : [];
  return rawDocs.map(normalizeStudyVaultDoc).filter(Boolean);
}

/**
 * Downloads a full Study Vault document body.
 */
export async function studyVaultFetch(docId) {
  const res = await fetch(
    `${apiPath("/study-vault")}?id=${encodeURIComponent(docId)}`,
    { headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(`Study vault fetch failed: ${res.status}`);
  const data = await res.json().catch(() => ({}));
  return normalizeStudyVaultDoc(data.document || data.doc || data);
}

/**
 * Creates or updates a Study Vault document in separate file storage.
 */
export async function studyVaultUpsert(doc) {
  const payload = {
    id: doc.id,
    docId: doc.id,
    name: doc.name,
    content: doc.content || "",
    chunkCount: doc.chunkCount || (Array.isArray(doc.chunks) ? doc.chunks.length : 0),
    updatedAt: doc.updatedAt || Date.now()
  };
  const res = await fetch(`${apiPath("/study-vault")}`, {
    method: "POST",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Study vault upsert failed: ${res.status}`);
  return res.json().catch(() => ({}));
}

/**
 * Deletes a Study Vault document from separate file storage.
 */
export async function studyVaultDelete(docId) {
  const res = await fetch(
    `${apiPath("/study-vault")}?id=${encodeURIComponent(docId)}`,
    { method: "DELETE", headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(`Study vault delete failed: ${res.status}`);
  return res.json().catch(() => ({}));
}

/**
 * Semantic search across vault documents.
 * Returns { results: [{docId, title, chunkIndex, snippet, score}] }
 */
export async function vaultSearch(query, topK = 5) {
  const res = await fetch(`${getApiBase()}/vault/search`, {
    method: "POST",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ query, topK })
  });
  if (!res.ok) throw new Error(`Vault search failed: ${res.status}`);
  return res.json();
}

/**
 * Formats vault search results as citation HTML snippets.
 */
export function renderVaultCitations(results) {
  if (!results || !results.length) return "";
  const items = results
    .map((r) =>
      `<div class="vault-citation-row">` +
        `<span class="vault-citation-doc">${escapeHtml(r.title)}</span>` +
        `<span class="vault-citation-snippet">${escapeHtml(r.snippet)}</span>` +
        (r.score ? `<span class="vault-citation-score">Score: ${r.score}</span>` : "") +
      `</div>`
    )
    .join("");
  return `<div class="vault-citations-panel"><div class="vault-citations-label">📚 Vault References</div>${items}</div>`;
}
