import { state, STORAGE_KEYS, getAuthHeaders, persistLocal } from "./state.js";
import { $, updateSyncStatusDetail, setEmblemHealthStatus } from "./ui.js";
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

/* ================= OFFLINE MUTATION QUEUE & NETWORK STATUS ================= */
function readOfflineQueue() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.offlineQueue);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(queue) {
  try {
    localStorage.setItem(STORAGE_KEYS.offlineQueue, JSON.stringify(queue));
  } catch {}
}

export function enqueueOfflineMutation(type = "workspace") {
  const queue = readOfflineQueue();
  queue.push({ id: Date.now().toString(36), type, ts: Date.now() });
  // Keep at most 20 coalesced entries
  writeOfflineQueue(queue.slice(-20));
  updateNetworkStatusUI();
}

export function getOfflineQueueCount() {
  return readOfflineQueue().length;
}

export function updateNetworkStatusUI() {
  const pill = $("network-status-pill");
  const textEl = $("network-status-text");
  if (!pill || !textEl) return;
  const isOnline = typeof navigator === "undefined" ? true : navigator.onLine;
  const queued = getOfflineQueueCount();
  pill.classList.toggle("online", isOnline);
  pill.classList.toggle("offline", !isOnline);
  if (!isOnline) {
    textEl.textContent = queued ? `Offline (${queued})` : "Offline";
    pill.title = "Working offline — changes queued locally";
    setSyncStatus("offline");
  } else if (queued > 0) {
    textEl.textContent = `Syncing (${queued})`;
    pill.title = "Reconnected — syncing queued changes";
  } else {
    textEl.textContent = "Online";
    pill.title = "Connected to cloud workspace";
  }
}

export async function flushOfflineQueue() {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    updateNetworkStatusUI();
    return false;
  }
  const queue = readOfflineQueue();
  if (!queue.length) {
    updateNetworkStatusUI();
    return true;
  }
  await pushCloudWorkspace();
  return getOfflineQueueCount() === 0;
}

function initPwaAndNetworkSync() {
  updateNetworkStatusUI();

  window.addEventListener("online", () => {
    updateNetworkStatusUI();
    setEmblemHealthStatus("ok", "System Diagnostics: Online (click to inspect)");
    flushOfflineQueue();
  });

  window.addEventListener("offline", () => {
    updateNetworkStatusUI();
    setEmblemHealthStatus("offline", "System Diagnostics: Browser offline (click to inspect)");
  });

  document.addEventListener("jarvis:sync-requested", () => {
    syncKvWorkspace({ render: true });
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPwaAndNetworkSync);
} else {
  initPwaAndNetworkSync();
}

function buildKvSyncSnapshot() {
  return {
    updatedAt: Date.now(),
    deletedIds: state.deletedSyncIds && typeof state.deletedSyncIds === "object" ? state.deletedSyncIds : {},
    schedule: Array.isArray(state.schedule) ? state.schedule : [],
    todos: Array.isArray(state.todos) ? state.todos : [],
    notes: Array.isArray(state.notes) ? state.notes : [],
    skills: Array.isArray(state.skills) ? state.skills : [],
    vault: Array.isArray(state.vault) ? state.vault : [],
    chats: Array.isArray(state.conversations) ? state.conversations : [],
    preferences: {
      theme: state.theme,
      accent: state.accentTheme,
      voice: state.voiceUri,
      speechSpeed: state.speechRate,
      assistantName: state.assistantName
    }
  };
}

function applyKvSyncSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return false;
  if (Array.isArray(snapshot.schedule)) state.schedule = snapshot.schedule;
  if (Array.isArray(snapshot.todos)) state.todos = snapshot.todos;
  if (Array.isArray(snapshot.notes)) state.notes = snapshot.notes;
  if (Array.isArray(snapshot.skills)) state.skills = snapshot.skills;
  if (Array.isArray(snapshot.vault)) state.vault = snapshot.vault;
  if (Array.isArray(snapshot.chats) && snapshot.chats.length) {
    state.conversations = snapshot.chats;
    if (!state.conversations.some((c) => c.id === state.activeConvId)) {
      state.activeConvId = state.conversations[0].id;
    }
  }
  if (snapshot.preferences && typeof snapshot.preferences === "object") {
    const prefs = snapshot.preferences;
    if (typeof prefs.theme === "string" && prefs.theme) {
      state.theme = prefs.theme;
      localStorage.setItem(STORAGE_KEYS.theme, prefs.theme);
    }
    if (typeof prefs.accent === "string" && prefs.accent) {
      state.accentTheme = prefs.accent;
      localStorage.setItem(STORAGE_KEYS.accentTheme, prefs.accent);
    }
    if (typeof prefs.voice === "string") {
      state.voiceUri = prefs.voice;
      localStorage.setItem(STORAGE_KEYS.voiceUri, prefs.voice);
    }
    const speechSpeed = Number(prefs.speechSpeed);
    if (Number.isFinite(speechSpeed) && speechSpeed >= 0.8 && speechSpeed <= 1.4) {
      state.speechRate = Math.round(speechSpeed * 100) / 100;
      localStorage.setItem(STORAGE_KEYS.speechRate, String(state.speechRate));
    }
    if (typeof prefs.assistantName === "string" && prefs.assistantName.trim()) {
      state.assistantName = prefs.assistantName.trim();
      localStorage.setItem(STORAGE_KEYS.assistantName, state.assistantName);
    }
  }
  if (snapshot.deletedIds && typeof snapshot.deletedIds === "object") {
    state.deletedSyncIds = snapshot.deletedIds;
    try {
      localStorage.setItem(STORAGE_KEYS.deletedSyncIds, JSON.stringify(state.deletedSyncIds));
    } catch {}
  }
  state.lastSyncedAt = Number(snapshot.updatedAt || Date.now());
  try {
    localStorage.setItem(STORAGE_KEYS.lastSyncedAt, String(state.lastSyncedAt));
  } catch {}
  updateSyncStatusDetail();
  return true;
}

export async function syncKvWorkspace({ render = true } = {}) {
  if (!state.syncPassphrase) return { ok: false, skipped: true };
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) {
    return { ok: false, unauthorized: true };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, offline: true };
  }
  const base = state.apiUrl.replace(/\/+$/, "");
  if (!base) return { ok: false };

  try {
    updateSyncStatusDetail("Syncing with KV cloud...");
    const res = await fetch(`${base}/sync`, {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ merge: true, snapshot: buildKvSyncSnapshot() })
    });
    if (res.status === 401) return { ok: false, unauthorized: true };
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      updateSyncStatusDetail(data?.error ? `Sync error: ${data.error}` : "KV sync failed");
      return { ok: false, error: data?.error };
    }
    if (data.snapshot) {
      applyKvSyncSnapshot(data.snapshot);
      saveLocalSnapshot();
      if (render && typeof callbacks.onRenderAll === "function") {
        callbacks.onRenderAll();
      }
    }
    return { ok: true, snapshot: data.snapshot };
  } catch (err) {
    updateSyncStatusDetail(`Sync error: ${err?.message || "network error"}`);
    return { ok: false, error: err?.message };
  }
}

export async function pullCloudWorkspace() {
  if (!state.sessionToken || !state.vaultKeyB64 || state.sessionExpiresAt <= Date.now()) {
    return "unauthorized";
  }
  const base = state.apiUrl.replace(/\/+$/, "");
  setSyncStatus("syncing");
  let workspaceOk = false;
  try {
    const res = await fetch(`${base}/workspace`, {
      method: "GET",
      headers: getAuthHeaders()
    });
    if (res.status === 401 || res.status === 423) {
      setSyncStatus("offline");
      return "unauthorized";
    }
    if (res.ok) {
      workspaceOk = true;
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
    }

    const kvRes = await syncKvWorkspace({ render: false });
    if (kvRes.unauthorized) {
      setSyncStatus("offline");
      return "unauthorized";
    }

    if (!workspaceOk && !kvRes.ok) {
      setSyncStatus("offline");
      return false;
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
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueOfflineMutation("workspace");
    return;
  }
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
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueOfflineMutation("workspace");
    setSyncStatus("offline");
    return;
  }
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
            ...(Array.isArray(m.sources) && m.sources.length ? { sources: m.sources } : {}),
            ...(Array.isArray(m.citations) && m.citations.length ? { citations: m.citations } : {}),
            ...(Array.isArray(m.thinkingSteps) && m.thinkingSteps.length
              ? { thinkingSteps: m.thinkingSteps }
              : {}),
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
    const kvRes = await syncKvWorkspace({ render: false });
    if (res.ok || kvRes.ok) {
      writeOfflineQueue([]);
      setSyncStatus("online");
      updateNetworkStatusUI();
    } else {
      enqueueOfflineMutation("workspace");
      setSyncStatus("offline");
    }
  } catch {
    enqueueOfflineMutation("workspace");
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
