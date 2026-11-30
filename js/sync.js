import { state, getAuthHeaders, persistLocal } from "./state.js";
import { $ } from "./ui.js";
import { vaultUpsert } from "./vault-api.js";

let syncTimer = null;
let callbacks = {
  onRenderAll: null,
  onCountsUpdated: null,
  onUnauthorized: null
};

export function registerSyncCallbacks(nextCallbacks) {
  callbacks = { ...callbacks, ...nextCallbacks };
}

export function saveLocalSnapshot() {
  persistLocal(callbacks.onCountsUpdated);
}

export function setSyncStatus(status) {
  const dot = $("sync-dot");
  if (!dot) return;
  dot.className = "sync-dot" + (status === "syncing" ? " syncing" : status === "offline" ? " offline" : "");
}

export async function pullCloudWorkspace() {
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) {
    return "unauthorized";
  }
  const base = state.apiUrl.replace(/\/+$/, "");
  setSyncStatus("syncing");
  try {
    const res = await fetch(`${base}/workspace`, {
      method: "GET",
      headers: getAuthHeaders()
    });
    if (res.status === 401 || res.status === 423) {
      setSyncStatus("offline");
      return "unauthorized";
    }
    if (!res.ok) {
      setSyncStatus("offline");
      return false;
    }
    const data = await res.json();
    if (Array.isArray(data.schedule)) state.schedule = data.schedule;
    if (Array.isArray(data.todos)) state.todos = data.todos;
    if (Array.isArray(data.notes)) state.notes = data.notes;
    if (Array.isArray(data.skills)) state.skills = data.skills;
    if (Array.isArray(data.conversations) && data.conversations.length) {
      state.conversations = data.conversations;
      if (!state.conversations.some((c) => c.id === state.activeConvId)) {
        state.activeConvId = state.conversations[0].id;
      }
    }
    saveLocalSnapshot();
    if (typeof callbacks.onRenderAll === "function") callbacks.onRenderAll();
    setSyncStatus("online");
    return true;
  } catch {
    setSyncStatus("offline");
    return false;
  }
}

export function scheduleCloudSync() {
  saveLocalSnapshot();
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushCloudWorkspace, 800);
}

const mediaFetchCache = new Map();

export async function uploadMediaAsset(asset) {
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) {
    return null;
  }
  const base = state.apiUrl.replace(/\/+$/, "");
  if (!base) return null;
  try {
    const res = await fetch(`${base}/media`, {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(asset)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.ok && data?.id) {
      mediaFetchCache.set(data.id, { ...asset, id: data.id });
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchMediaAsset(mediaId) {
  if (!mediaId) return null;
  if (mediaFetchCache.has(mediaId)) {
    return mediaFetchCache.get(mediaId);
  }
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) {
    return null;
  }
  const base = state.apiUrl.replace(/\/+$/, "");
  if (!base) return null;
  try {
    const res = await fetch(`${base}/media?id=${encodeURIComponent(mediaId)}`, {
      method: "GET",
      headers: getAuthHeaders()
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.ok) {
      mediaFetchCache.set(mediaId, data);
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function pushCloudWorkspace() {
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) return;
  const base = state.apiUrl.replace(/\/+$/, "");
  setSyncStatus("syncing");
  try {
    const compactConversations = state.conversations.slice(0, 30).map((c) => ({
      id: c.id,
      title: c.title,
      hasSmartTitle: Boolean(c.hasSmartTitle),
      updatedAt: c.updatedAt,
      messages: (c.messages || [])
        .filter((m) => !m.pending)
        .slice(-30)
        .map((m) => {
          const compactAttachments = Array.isArray(m.attachments)
            ? m.attachments.map((a) => ({
                mediaId: a.mediaId || null,
                name: a.name || "attachment",
                mimeType: a.mimeType || "",
                type: a.type || "file",
                size: Number(a.size || 0)
              }))
            : m.attachment
            ? [
                {
                  mediaId: m.attachment.mediaId || null,
                  name: m.attachment.name || "attachment",
                  mimeType: m.attachment.mimeType || "",
                  type: m.attachment.type || "file",
                  size: Number(m.attachment.size || 0)
                }
              ]
            : [];

          return {
            id: m.id,
            role: m.role,
            text: m.text || "",
            ...(compactAttachments.length ? { attachments: compactAttachments } : {}),
            ...(m.generatedImageMediaId ? { generatedImageMediaId: m.generatedImageMediaId } : {}),
            ...(m.generatedSvgMediaId ? { generatedSvgMediaId: m.generatedSvgMediaId } : {})
          };
        })
    }));

    // Workspace payload — vault content is stored separately via /vault API
    // Only the catalog (name + id) is included here for backward compat
    const payload = {
      schedule: state.schedule,
      todos: state.todos,
      notes: state.notes,
      skills: state.skills,
      conversations: compactConversations,
      vaultCatalog: state.vault.map((v) => ({
        id: v.id,
        name: v.name,
        detail: `${(v.content ? v.content.length : v.size || 0).toLocaleString()} chars`
      }))
    };

    const res = await fetch(`${base}/workspace`, {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload)
    });
    if (res.status === 401 && typeof callbacks.onUnauthorized === "function") {
      callbacks.onUnauthorized("Session expired. Please sign in again.");
      return;
    }
    setSyncStatus(res.ok ? "online" : "offline");
  } catch {
    setSyncStatus("offline");
  }
}

/**
 * Syncs a newly added vault document to separate-file GitHub storage.
 * Called from the file upload handler after inserting into state.vault.
 * Non-fatal: failure only sets offline status.
 */
export async function pushVaultDoc(doc) {
  if (!state.sessionToken || !state.vaultKeyB64 || !doc || !doc.id) return;
  try {
    await vaultUpsert(doc.id, doc.name, doc.content || "");
  } catch {
    setSyncStatus("offline");
  }
}
