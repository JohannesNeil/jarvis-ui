/**
 * Vault API client helpers (Obsidian Vault .md files & Study Vault separate-file persistence)
 * Standalone module with no circular imports.
 */
import { authFetch } from "./state.js";

async function vaultApiRequest(path, options = {}, errorLabel = "Vault request") {
  const res = await authFetch(path, { ...options, apiPrefix: true });
  if (!res.ok) throw new Error(`${errorLabel} failed: ${res.status}`);
  return res.json().catch(() => ({}));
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
  const data = await vaultApiRequest("/vault/file", {}, "Vault file list");
  const rawFiles = Array.isArray(data)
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
  const data = await vaultApiRequest(
    `/vault/file?path=${encodeURIComponent(path)}&file=${encodeURIComponent(path)}`,
    {},
    "Vault file read"
  );
  if (typeof data === "string") return { path, content: data };
  const entry = normalizeVaultFileEntry(data.file || data);
  return entry || { path, content: "" };
}

/**
 * Persists raw Markdown back to KV and the local Obsidian vault.
 */
export function vaultFileSave(path, content) {
  return vaultApiRequest(
    "/vault/file",
    {
      method: "PUT",
      json: { path, file: path, name: path, content: String(content ?? "") }
    },
    "Vault file save"
  );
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
  const data = await vaultApiRequest("/study-vault", {}, "Study vault list");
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
  const data = await vaultApiRequest(
    `/study-vault?id=${encodeURIComponent(docId)}`,
    {},
    "Study vault fetch"
  );
  return normalizeStudyVaultDoc(data.document || data.doc || data);
}

/**
 * Creates or updates a Study Vault document in separate file storage.
 */
export function studyVaultUpsert(doc) {
  return vaultApiRequest(
    "/study-vault",
    {
      method: "POST",
      json: {
        id: doc.id,
        docId: doc.id,
        name: doc.name,
        content: doc.content || "",
        chunkCount: doc.chunkCount || (Array.isArray(doc.chunks) ? doc.chunks.length : 0),
        updatedAt: doc.updatedAt || Date.now()
      }
    },
    "Study vault upsert"
  );
}

/**
 * Deletes a Study Vault document from separate file storage.
 */
export function studyVaultDelete(docId) {
  return vaultApiRequest(
    `/study-vault?id=${encodeURIComponent(docId)}`,
    { method: "DELETE" },
    "Study vault delete"
  );
}
