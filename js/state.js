export const DEFAULT_ASSISTANT_NAME = "J.A.R.V.I.S.";
export const ASSISTANT_NAME = DEFAULT_ASSISTANT_NAME;
export const DEFAULT_OPERATOR_CALLSIGN = "ADMIN";
export const DEFAULT_WORKER_URL = "https://jarvis-brain.hydroflouride4.workers.dev";
export const DEFAULT_LOCAL_OLLAMA_URL = "http://127.0.0.1:11434";
export const DEFAULT_LOCAL_OLLAMA_MODEL = "huihui_ai/qwen3.5-abliterated:2B";
export const MAX_FILE_CHARS = 180000;

export const ACCENT_THEMES = {
  gold: {
    label: "Imperial Gold",
    accent: "#f59e0b",
    hover: "#d97706",
    soft: "rgba(245, 158, 11, 0.14)",
    glow: "rgba(245, 158, 11, 0.36)"
  },
  cyan: {
    label: "Arc Cyan",
    accent: "#38bdf8",
    hover: "#0284c7",
    soft: "rgba(56, 189, 248, 0.14)",
    glow: "rgba(56, 189, 248, 0.36)"
  },
  crimson: {
    label: "Crimson Mark",
    accent: "#ef4444",
    hover: "#dc2626",
    soft: "rgba(239, 68, 68, 0.14)",
    glow: "rgba(239, 68, 68, 0.36)"
  },
  emerald: {
    label: "Emerald Matrix",
    accent: "#10b981",
    hover: "#059669",
    soft: "rgba(16, 185, 129, 0.14)",
    glow: "rgba(16, 185, 129, 0.36)"
  }
};

export const STORAGE_KEYS = {
  apiUrl: "jarvis_api_url",
  sessionToken: "jarvis_session_token_v1",
  sessionExpiresAt: "jarvis_session_exp_v1",
  vaultKeyB64: "jarvis_vault_key_v1",
  theme: "jarvis_theme",
  assistantName: "jarvis_assistant_name_v1",
  operatorCallsign: "jarvis_operator_callsign_v1",
  accentTheme: "jarvis_accent_theme_v1",
  voiceOutput: "jarvis_voice_output_v1",
  voiceUri: "jarvis_voice_uri_v1",
  uncensoredUrl: "jarvis_uncensored_url",
  uncensoredModel: "jarvis_uncensored_model",
  strictGrounding: "jarvis_strict_grounding",
  directLocalMode: "jarvis_direct_local_mode",
  localOllamaUrl: "jarvis_local_ollama_url",
  localOllamaModel: "jarvis_local_ollama_model",
  conversations: "jarvis_conversations_v3",
  activeConvId: "jarvis_active_conv_v3",
  schedule: "jarvis_schedule_v3",
  todos: "jarvis_todos_v3",
  notes: "jarvis_notes_v3",
  skills: "jarvis_skills_v3",
  vault: "jarvis_vault_v3",
  offlineQueue: "jarvis_offline_queue_v1",
  offlinePromptQueue: "jarvis_offline_prompt_queue_v1"
};

// Purge any legacy plaintext passcode stored in localStorage
localStorage.removeItem("jarvis_passcode");
localStorage.removeItem("jarvis_auth_token");

export function sanitizeLocalOllamaUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  let text = rawUrl.trim();
  if (!text) return "";

  // Extract URL from full Markdown links like [label](http://127.0.0.1:11434)
  const fullMdMatch = text.match(/\[[^\]]*\]\(([^)]+)\)/);
  if (fullMdMatch && fullMdMatch[1]) {
    text = fullMdMatch[1].trim();
  } else {
    // Handle partial Markdown link fragments such as "](http://127.0.0.1:11434)" or "[http://..."
    const httpMatch = text.match(/https?:\/\/[^\s)\]"'<>`]+/i);
    if (httpMatch && httpMatch[0]) {
      text = httpMatch[0];
    } else {
      text = text.replace(/^[\s\]\[()<>"'`]+/, "").replace(/[\s\]\[()<>"'`]+$/, "");
    }
  }

  text = text.trim().replace(/^["'`<]+|["'`>]+$/g, "").trim();
  if (!text) return "";

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = `http://${text}`;
  }

  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    let cleanPath = parsed.pathname.replace(/\/+$/, "");
    cleanPath = cleanPath.replace(/\/v1\/chat\/completions$/i, "");
    return `${parsed.origin}${cleanPath}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function resolveInitialLocalOllamaUrl() {
  const saved = localStorage.getItem(STORAGE_KEYS.localOllamaUrl);
  if (saved === null) {
    return DEFAULT_LOCAL_OLLAMA_URL;
  }
  const clean = sanitizeLocalOllamaUrl(saved);
  if (clean !== saved) {
    localStorage.setItem(STORAGE_KEYS.localOllamaUrl, clean);
  }
  return clean;
}

function resolveInitialApiUrl() {
  const saved = (localStorage.getItem(STORAGE_KEYS.apiUrl) || "").trim();
  if (!saved || saved.includes("dash.cloudflare.com")) {
    localStorage.setItem(STORAGE_KEYS.apiUrl, DEFAULT_WORKER_URL);
    return DEFAULT_WORKER_URL;
  }
  return saved;
}

export const state = {
  apiUrl: resolveInitialApiUrl(),
  sessionToken: localStorage.getItem(STORAGE_KEYS.sessionToken) || "",
  sessionExpiresAt: Number(localStorage.getItem(STORAGE_KEYS.sessionExpiresAt) || 0),
  vaultKeyB64: localStorage.getItem(STORAGE_KEYS.vaultKeyB64) || "",
  theme: localStorage.getItem(STORAGE_KEYS.theme) || "dark",
  assistantName: (localStorage.getItem(STORAGE_KEYS.assistantName) || DEFAULT_ASSISTANT_NAME).trim() || DEFAULT_ASSISTANT_NAME,
  operatorCallsign: (localStorage.getItem(STORAGE_KEYS.operatorCallsign) || DEFAULT_OPERATOR_CALLSIGN).trim() || DEFAULT_OPERATOR_CALLSIGN,
  accentTheme: localStorage.getItem(STORAGE_KEYS.accentTheme) || "gold",
  voiceOutput: localStorage.getItem(STORAGE_KEYS.voiceOutput) === "true",
  voiceUri: (localStorage.getItem(STORAGE_KEYS.voiceUri) || "").trim(),
  uncensoredUrl: (localStorage.getItem(STORAGE_KEYS.uncensoredUrl) || "").trim(),
  uncensoredModel: (localStorage.getItem(STORAGE_KEYS.uncensoredModel) || "").trim(),
  strictGrounding: localStorage.getItem(STORAGE_KEYS.strictGrounding) !== "false",
  directLocalMode: localStorage.getItem(STORAGE_KEYS.directLocalMode) === "true",
  localOllamaUrl: resolveInitialLocalOllamaUrl(),
  localOllamaModel: (
    localStorage.getItem(STORAGE_KEYS.localOllamaModel) || DEFAULT_LOCAL_OLLAMA_MODEL
  ).trim(),
  conversations: [],
  activeConvId: localStorage.getItem(STORAGE_KEYS.activeConvId) || "",
  schedule: [],
  todos: [],
  notes: [],
  skills: [],
  vault: [],
  pendingAttachment: null,
  pendingAttachments: [],
  pendingToolAction: null,
  isSending: false,
  offlineQueue: []
};

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function hasValidSession() {
  return Boolean(
    state.sessionToken &&
    state.vaultKeyB64 &&
    state.sessionExpiresAt > Date.now()
  );
}

export function getAuthHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.sessionToken) {
    headers["Authorization"] = `Bearer ${state.sessionToken}`;
  }
  if (state.vaultKeyB64) {
    headers["X-Vault-Key"] = state.vaultKeyB64;
  }
  return headers;
}

// Derive deterministic 256-bit AES-GCM key locally from passcode (never sent as passcode)
export async function deriveVaultKeyB64(passcode) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passcode),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: enc.encode("jarvis-zero-knowledge-vault-v1::JohannesNeil"),
      iterations: 150000,
      hash: "SHA-256"
    },
    baseKey,
    256
  );
  const bytes = new Uint8Array(bits);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function loadLocalData() {
  try {
    state.conversations = JSON.parse(localStorage.getItem(STORAGE_KEYS.conversations) || "[]");
    state.schedule = JSON.parse(localStorage.getItem(STORAGE_KEYS.schedule) || "[]");
    state.todos = JSON.parse(localStorage.getItem(STORAGE_KEYS.todos) || "[]");
    state.notes = JSON.parse(localStorage.getItem(STORAGE_KEYS.notes) || "[]");
    state.skills = JSON.parse(localStorage.getItem(STORAGE_KEYS.skills) || "[]");
    state.vault = JSON.parse(localStorage.getItem(STORAGE_KEYS.vault) || "[]");
    const parsedQueue = JSON.parse(localStorage.getItem(STORAGE_KEYS.offlinePromptQueue) || "[]");
    state.offlineQueue = Array.isArray(parsedQueue) ? parsedQueue : [];
  } catch {
    state.conversations = [];
    state.schedule = [];
    state.todos = [];
    state.notes = [];
    state.skills = [];
    state.vault = [];
    state.offlineQueue = [];
  }
}

export function persistOfflineQueue() {
  try {
    localStorage.setItem(STORAGE_KEYS.offlinePromptQueue, JSON.stringify(state.offlineQueue || []));
  } catch {}
}

export function persistLocal(onCountsUpdated) {
  localStorage.setItem(STORAGE_KEYS.conversations, JSON.stringify(state.conversations));
  localStorage.setItem(STORAGE_KEYS.activeConvId, state.activeConvId);
  localStorage.setItem(STORAGE_KEYS.schedule, JSON.stringify(state.schedule));
  localStorage.setItem(STORAGE_KEYS.todos, JSON.stringify(state.todos));
  localStorage.setItem(STORAGE_KEYS.notes, JSON.stringify(state.notes));
  localStorage.setItem(STORAGE_KEYS.skills, JSON.stringify(state.skills));
  localStorage.setItem(STORAGE_KEYS.vault, JSON.stringify(state.vault));
  persistOfflineQueue();
  if (typeof onCountsUpdated === "function") onCountsUpdated();
}
