import {
  $,
  ACCENT_THEMES,
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_LOCAL_OLLAMA_MODEL,
  DEFAULT_OPERATOR_CALLSIGN,
  DEFAULT_SPEECH_RATE,
  DEFAULT_WORKER_URL,
  state,
  STORAGE_KEYS,
  authFetch,
  hasValidSession,
  sanitizeLocalOllamaUrl
} from "./state.js";
import {
  initHudCore,
  setHudState,
  getHudState,
  setHudVoiceLevel,
  bindHudAudioAnalyser,
  startHudAnimation,
  stopHudAnimation
} from "./hud.js";
import {
  setVoiceOutputEnabled,
  getAvailableVoices,
  resolveSelectedVoice,
  setSelectedVoiceUri,
  isAndroidDevice
} from "./voice.js";
import {
  escapeHtml,
  normalizeCodeLang,
  renderMarkdown,
  typesetMath,
  highlightCodeBlocks
} from "./markdown.js";
import { vaultFileList, vaultFileGet, vaultFileSave } from "./vault-api.js";

export {
  $,
  escapeHtml,
  initHudCore,
  setHudState,
  getHudState,
  setHudVoiceLevel,
  bindHudAudioAnalyser,
  startHudAnimation,
  stopHudAnimation
};

export function applyAssistantIdentity() {
  const name = (state.assistantName || DEFAULT_ASSISTANT_NAME).trim() || DEFAULT_ASSISTANT_NAME;
  const callsign = (state.operatorCallsign || DEFAULT_OPERATOR_CALLSIGN).trim() || DEFAULT_OPERATOR_CALLSIGN;

  document.title = name;
  document.querySelectorAll("[data-assistant-name]").forEach((el) => {
    el.textContent = name;
  });
  document.querySelectorAll("[data-assistant-template]").forEach((el) => {
    el.textContent = el.dataset.assistantTemplate.replaceAll("{name}", name);
  });
  document.querySelectorAll("[data-assistant-placeholder]").forEach((el) => {
    el.placeholder = el.dataset.assistantPlaceholder.replaceAll("{name}", name);
  });
  document.querySelectorAll(".ai-msg-head-name").forEach((el) => {
    el.textContent = name;
  });

  const profileName = document.querySelector(".profile-name");
  if (profileName) profileName.textContent = callsign;
  const initials = callsign
    .replace(/[^a-zA-Z0-9 ]/g, "")
    .trim()
    .slice(0, 2)
    .toUpperCase() || "AD";
  document.querySelectorAll(".profile-avatar").forEach((el) => {
    el.textContent = initials;
  });
  const railProfile = $("rail-profile-badge");
  if (railProfile) {
    railProfile.title = callsign;
    railProfile.setAttribute("data-tooltip", callsign);
  }
}

export function applyAccentTheme(presetKey = state.accentTheme) {
  const key = ACCENT_THEMES[presetKey] ? presetKey : "blue";
  const themeGroup = ACCENT_THEMES[key];
  const palette =
    themeGroup[state.theme === "light" ? "light" : "dark"] ||
    themeGroup.dark ||
    themeGroup;
  state.accentTheme = key;
  localStorage.setItem(STORAGE_KEYS.accentTheme, key);

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--accent", palette.accent);
  rootStyle.setProperty("--accent-hover", palette.hover);
  rootStyle.setProperty("--accent-soft", palette.soft);
  rootStyle.setProperty("--accent-glow", palette.glow);
  if (palette.onAccent) {
    rootStyle.setProperty("--on-accent", palette.onAccent);
  }

  document.querySelectorAll(".accent-swatch-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.accent === key);
  });
}

export function updateOfflineQueueIndicator() {
  const btn = $("offline-queue-btn");
  const countEl = $("offline-queue-count");
  if (!btn || !countEl) return;
  const count = Array.isArray(state.offlineQueue) ? state.offlineQueue.length : 0;
  countEl.textContent = String(count);
  btn.classList.toggle("hidden", count === 0);
  btn.title = count
    ? `${count} queued prompt${count === 1 ? "" : "s"} — click to sync now`
    : "No queued prompts";
}

export async function copyToClipboard(text, btnEl, defaultLabel = "Copy") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
  if (btnEl) {
    const origHtml = btnEl.innerHTML;
    btnEl.textContent = "Copied";
    setTimeout(() => {
      btnEl.innerHTML = origHtml || defaultLabel;
    }, 1500);
  }
}

const CLOSE_ANIMATION_FALLBACK_MS = 240;
const pendingCloseTimers = new WeakMap();
let sourceDialogTouchLock = null;
const pendingCloseHandlers = new WeakMap();

function prefersReducedMotion() {
  return Boolean(
    typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function cancelPendingClose(el) {
  const timer = pendingCloseTimers.get(el);
  if (timer) {
    clearTimeout(timer);
    pendingCloseTimers.delete(el);
  }
  const handler = pendingCloseHandlers.get(el);
  if (handler) {
    el.removeEventListener("transitionend", handler);
    pendingCloseHandlers.delete(el);
  }
}

export function animateOpen(el) {
  if (!el) return;
  cancelPendingClose(el);
  el.classList.remove("is-closing");
  el.classList.add("is-opening");
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      el.classList.remove("is-opening");
    });
  });
}

export function animateClose(el, { onClosed } = {}) {
  if (!el) return;
  cancelPendingClose(el);
  if (prefersReducedMotion()) {
    el.classList.remove("is-opening", "is-closing");
    if (typeof onClosed === "function") onClosed();
    return;
  }
  el.classList.add("is-closing");
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    cancelPendingClose(el);
    el.classList.remove("is-opening", "is-closing");
    if (typeof onClosed === "function") onClosed();
  };
  const onTransitionEnd = (event) => {
    if (event.target === el) finish();
  };
  el.addEventListener("transitionend", onTransitionEnd);
  pendingCloseHandlers.set(el, onTransitionEnd);
  pendingCloseTimers.set(el, setTimeout(finish, CLOSE_ANIMATION_FALLBACK_MS));
}

export function revealOverlay(el) {
  if (!el) return;
  const wasHidden = el.classList.contains("hidden");
  const wasClosing = el.classList.contains("is-closing");
  cancelPendingClose(el);
  if (!wasHidden && !wasClosing) return;
  el.classList.remove("hidden", "is-closing");
  animateOpen(el);
}

export function dismissOverlay(el) {
  if (!el || el.classList.contains("hidden")) return;
  animateClose(el, {
    onClosed: () => el.classList.add("hidden")
  });
}

export function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", state.theme === "dark" ? "#131314" : "#FFFFFF");
  }
  const sunIcon = $("theme-icon-sun");
  const moonIcon = $("theme-icon-moon");
  if (sunIcon) sunIcon.classList.toggle("hidden", state.theme === "light");
  if (moonIcon) moonIcon.classList.toggle("hidden", state.theme === "dark");
  const railSunIcon = $("rail-theme-icon-sun");
  const railMoonIcon = $("rail-theme-icon-moon");
  if (railSunIcon) railSunIcon.classList.toggle("hidden", state.theme === "light");
  if (railMoonIcon) railMoonIcon.classList.toggle("hidden", state.theme === "dark");
  applyAccentTheme(state.accentTheme);
}

export function syncBackdrop() {
  const leftIsDrawer = window.innerWidth <= 768;
  const rightIsDrawer = window.innerWidth <= 1024;
  const leftSidebar = $("left-sidebar");
  const rightSidebar = $("right-sidebar");
  const backdrop = $("drawer-backdrop");
  if (!leftSidebar || !rightSidebar || !backdrop) return;
  const leftOpen = !leftSidebar.classList.contains("collapsed");
  const rightOpen = !rightSidebar.classList.contains("collapsed");
  backdrop.classList.toggle("active", (leftIsDrawer && leftOpen) || (rightIsDrawer && rightOpen));
}

export function openLeftSidebar({ persist = true } = {}) {
  if (window.innerWidth <= 768 && $("right-sidebar")) {
    closeRightSidebar();
  }
  const left = $("left-sidebar");
  if (left) {
    left.classList.remove("collapsed", "sidebar-collapsed");
  }
  document.body.classList.remove("sidebar-collapsed");
  if (persist && window.innerWidth > 768) {
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, "false");
  }
  syncBackdrop();
}

export function closeLeftSidebar({ persist = true } = {}) {
  const left = $("left-sidebar");
  if (left) {
    left.classList.add("collapsed", "sidebar-collapsed");
  }
  document.body.classList.add("sidebar-collapsed");
  if (persist && window.innerWidth > 768) {
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, "true");
  }
  syncBackdrop();
}

export function restoreSidebarCollapsedState() {
  if (window.innerWidth > 768) {
    const savedCollapsed = localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === "true";
    if (savedCollapsed) closeLeftSidebar({ persist: false });
    else openLeftSidebar({ persist: false });
  } else {
    closeLeftSidebar({ persist: false });
  }
}

export function openRightSidebar() {
  if (window.innerWidth <= 768 && $("left-sidebar")) {
    closeLeftSidebar({ persist: false });
  }
  const sidebar = $("right-sidebar");
  if (!sidebar) {
    syncBackdrop();
    return;
  }
  const wasCollapsed = sidebar.classList.contains("collapsed");
  sidebar.classList.remove("collapsed");
  syncBackdrop();
  if (wasCollapsed) animateOpen(sidebar);
}

export function closeRightSidebar() {
  const sidebar = $("right-sidebar");
  document.querySelectorAll(".rail-workspace-btn").forEach((btn) => {
    btn.classList.remove("active");
  });
  if (!sidebar) {
    syncBackdrop();
    return;
  }
  if (sidebar.classList.contains("collapsed")) {
    syncBackdrop();
    return;
  }
  animateClose(sidebar, {
    onClosed: () => {
      sidebar.classList.add("collapsed");
      syncBackdrop();
    }
  });
}

export function openCommandHubTab(tabName) {
  document.querySelectorAll(".hub-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.tab === tabName);
  });
  document.querySelectorAll(".rail-workspace-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.railHubTab === tabName);
  });
  ["schedule", "todo", "notes", "vault", "skills"].forEach((name) => {
    const panel = $("panel-" + name);
    if (!panel) return;
    if (name === tabName) {
      revealOverlay(panel);
    } else if (!panel.classList.contains("hidden")) {
      animateClose(panel, {
        onClosed: () => panel.classList.add("hidden")
      });
    }
  });
  if (tabName === "vault") loadVaultNotes();
  openRightSidebar();
}

/* ================= OBSIDIAN VAULT NOTES (.MD) BROWSER & EDITOR ================= */
let vaultNotesLoaded = false;
let vaultNotesLoading = false;
let vaultNotesCache = [];
let activeVaultNotePath = "";
let vaultNoteMode = "preview";

function setVaultView(view) {
  const isNotes = view !== "docs";
  const notesView = $("vault-notes-view");
  const docsView = $("vault-docs-view");
  const notesTab = $("vault-tab-notes");
  const docsTab = $("vault-tab-docs");
  if (notesView) notesView.classList.toggle("hidden", !isNotes);
  if (docsView) docsView.classList.toggle("hidden", isNotes);
  [notesTab, docsTab].forEach((btn) => {
    if (!btn) return;
    const active = btn.dataset.vaultView === (isNotes ? "notes" : "docs");
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if (isNotes) loadVaultNotes();
}

function setVaultNoteMode(mode) {
  vaultNoteMode = mode === "edit" ? "edit" : "preview";
  const rendered = $("vault-note-rendered");
  const editor = $("vault-note-editor");
  const previewBtn = $("vault-note-preview-btn");
  const editBtn = $("vault-note-edit-btn");
  if (rendered) rendered.classList.toggle("hidden", vaultNoteMode !== "preview");
  if (editor) editor.classList.toggle("hidden", vaultNoteMode !== "edit");
  previewBtn?.classList.toggle("active", vaultNoteMode === "preview");
  editBtn?.classList.toggle("active", vaultNoteMode === "edit");
  if (vaultNoteMode === "preview") renderVaultNotePreview();
}

function renderVaultNotePreview() {
  const rendered = $("vault-note-rendered");
  if (!rendered) return;
  const editor = $("vault-note-editor");
  const raw = editor ? editor.value : "";
  const { html } = renderMarkdown(raw || "");
  rendered.innerHTML = html || `<div class="empty-hint">This Markdown file is empty.</div>`;
  try { highlightCodeBlocks(rendered); } catch {}
  try { typesetMath(rendered); } catch {}
}

function renderVaultNotesList() {
  const list = $("vault-notes-list");
  if (!list) return;
  list.innerHTML = "";
  if (!vaultNotesCache.length) {
    list.innerHTML = `<div class="empty-hint">No Markdown notes found. Make sure your Obsidian vault is synced to the worker.</div>`;
    return;
  }
  const sorted = [...vaultNotesCache].sort((a, b) => String(a.path).localeCompare(String(b.path)));
  for (const entry of sorted) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "hub-card vault-note-item";
    const folder = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "root";
    card.innerHTML =
      `<div class="hub-card-top">` +
        `<span class="hub-card-title">${escapeHtml(entry.name || entry.path)}</span>` +
        `<span class="badge">${escapeHtml(folder)}</span>` +
      `</div>` +
      `<div class="kv-row"><span>${escapeHtml(entry.path)}</span><span>${entry.content != null ? entry.content.length.toLocaleString() + " chars" : "tap to load"}</span></div>`;
    card.addEventListener("click", () => openVaultNote(entry));
    list.appendChild(card);
  }
}

async function openVaultNote(entry) {
  if (!entry) return;
  activeVaultNotePath = entry.path;
  const panel = $("vault-note-panel");
  const pathEl = $("vault-note-path");
  const editor = $("vault-note-editor");
  const status = $("vault-note-save-status");
  if (pathEl) pathEl.textContent = entry.path;
  if (panel) panel.classList.remove("hidden");
  if (status) status.textContent = "";
  if (editor) editor.value = entry.content != null ? entry.content : "";
  if (entry.content == null) {
    if (editor) editor.value = "Loading...";
    try {
      const full = await vaultFileGet(entry.path);
      entry.content = full?.content || "";
      entry.name = full?.name || entry.name;
      if (activeVaultNotePath === entry.path && editor) editor.value = entry.content;
      renderVaultNotesList();
    } catch (err) {
      if (editor) editor.value = "";
      if (status) status.textContent = err?.message || "Failed to load note";
    }
  }
  setVaultNoteMode("preview");
}

async function loadVaultNotes(force = false) {
  if (vaultNotesLoading) return;
  if (vaultNotesLoaded && !force) return;
  const status = $("vault-notes-status");
  vaultNotesLoading = true;
  if (status) status.textContent = "Loading notes...";
  try {
    const data = await vaultFileList();
    vaultNotesCache = Array.isArray(data?.files) ? data.files : [];
    vaultNotesLoaded = true;
    if (status) {
      status.textContent = vaultNotesCache.length
        ? `${vaultNotesCache.length} Markdown file${vaultNotesCache.length === 1 ? "" : "s"}`
        : "No Markdown files";
    }
    renderVaultNotesList();
  } catch (err) {
    if (status) status.textContent = err?.message || "Could not load vault notes";
    if (!vaultNotesCache.length) renderVaultNotesList();
  } finally {
    vaultNotesLoading = false;
  }
}

async function saveActiveVaultNote() {
  const editor = $("vault-note-editor");
  const status = $("vault-note-save-status");
  const saveBtn = $("vault-note-save-btn");
  if (!activeVaultNotePath || !editor) return;
  const content = editor.value;
  if (saveBtn) saveBtn.disabled = true;
  if (status) status.textContent = "Saving...";
  try {
    await vaultFileSave(activeVaultNotePath, content);
    const entry = vaultNotesCache.find((n) => n.path === activeVaultNotePath);
    if (entry) entry.content = content;
    if (status) status.textContent = "Saved to vault";
    renderVaultNotePreview();
    renderVaultNotesList();
  } catch (err) {
    if (status) status.textContent = err?.message || "Save failed";
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function initVaultNotes() {
  document.querySelectorAll("[data-vault-view]").forEach((btn) => {
    btn.addEventListener("click", () => setVaultView(btn.dataset.vaultView));
  });
  $("vault-notes-refresh-btn")?.addEventListener("click", () => loadVaultNotes(true));
  $("vault-note-preview-btn")?.addEventListener("click", () => setVaultNoteMode("preview"));
  $("vault-note-edit-btn")?.addEventListener("click", () => setVaultNoteMode("edit"));
  $("vault-note-back-btn")?.addEventListener("click", () => {
    $("vault-note-panel")?.classList.add("hidden");
    activeVaultNotePath = "";
  });
  $("vault-note-save-btn")?.addEventListener("click", saveActiveVaultNote);
}

let lastRailSignature = "";
let railObserver = null;

function extractNavButtonLabel(btn) {
  const leftSpan = btn.querySelector(".nav-link-left");
  if (leftSpan) {
    const clone = leftSpan.cloneNode(true);
    clone.querySelectorAll("svg").forEach((s) => s.remove());
    const text = clone.textContent.replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return (
    btn.dataset.label ||
    btn.getAttribute("aria-label") ||
    btn.getAttribute("title") ||
    btn.textContent.replace(/\s+/g, " ").trim() ||
    "Workspace"
  );
}

export function syncCollapsedWorkspaceRail() {
  const nav = document.querySelector("#left-sidebar .sidebar-nav");
  const railGroup = $("rail-workspace-group");
  if (!nav || !railGroup) return;

  const sourceBtns = Array.from(nav.querySelectorAll(".nav-link-btn, button")).filter(
    (el, idx, arr) => arr.indexOf(el) === idx
  );

  const items = sourceBtns.map((srcBtn) => {
    const label = extractNavButtonLabel(srcBtn);
    const svg = srcBtn.querySelector("svg");
    const svgMarkup = svg ? svg.outerHTML : "";
    const hubTab = srcBtn.dataset.hubTab || "";
    return { srcBtn, label, svg, svgMarkup, hubTab };
  });

  const signature = items.map((i) => `${i.hubTab}|${i.label}|${i.svgMarkup}`).join(";;");
  if (signature === lastRailSignature) return;
  lastRailSignature = signature;

  const activeHubTab = document.querySelector("#right-sidebar:not(.collapsed) .hub-tab.active")?.dataset.tab || "";
  railGroup.innerHTML = "";

  items.forEach(({ srcBtn, label, svg, hubTab }) => {
    const railBtn = document.createElement("button");
    railBtn.type = "button";
    railBtn.className = "rail-icon-btn rail-workspace-btn";
    if (hubTab && hubTab === activeHubTab) {
      railBtn.classList.add("active");
    }
    railBtn.title = label;
    railBtn.setAttribute("data-tooltip", label);
    railBtn.setAttribute("aria-label", label);
    if (hubTab) railBtn.dataset.railHubTab = hubTab;

    if (svg) {
      const iconClone = svg.cloneNode(true);
      iconClone.setAttribute("width", "17");
      iconClone.setAttribute("height", "17");
      iconClone.setAttribute("aria-hidden", "true");
      railBtn.appendChild(iconClone);
    } else {
      railBtn.textContent = label.slice(0, 2).toUpperCase();
    }

    railBtn.addEventListener("click", () => {
      srcBtn.click();
    });

    railGroup.appendChild(railBtn);
  });
}

export function initCollapsedSidebarRail() {
  syncCollapsedWorkspaceRail();
  const nav = document.querySelector("#left-sidebar .sidebar-nav");
  if (!nav || railObserver || typeof MutationObserver === "undefined") return;

  let rafId = 0;
  railObserver = new MutationObserver(() => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      syncCollapsedWorkspaceRail();
    });
  });
  railObserver.observe(nav, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-hub-tab", "title", "aria-label"]
  });
}

window.openCommandHubTab = openCommandHubTab;

export function openSelectTextModal(rawText) {
  const body = $("select-sheet-body");
  const modal = $("select-modal");
  if (body) body.textContent = rawText;
  revealOverlay(modal);
}

export function closeSelectTextModal() {
  const modal = $("select-modal");
  dismissOverlay(modal);
}

let pendingConfirmResolver = null;

function showConfirmModal(title, summary) {
  const modal = $("confirm-tool-modal");
  const titleEl = modal?.querySelector(".dialog-card-head h2");
  const sumEl = $("confirm-tool-summary");
  if (titleEl) titleEl.textContent = title || "Confirm Workspace Action";
  if (sumEl) sumEl.textContent = summary || "Confirm this workspace action?";
  revealOverlay(modal);
}

export function openConfirmToolModal(summary, pendingTool) {
  if (pendingConfirmResolver) {
    const prev = pendingConfirmResolver;
    pendingConfirmResolver = null;
    prev(false);
  }
  state.pendingToolAction = pendingTool;
  showConfirmModal("Confirm Workspace Action", summary);
}

export function closeConfirmToolModal() {
  state.pendingToolAction = null;
  const modal = $("confirm-tool-modal");
  dismissOverlay(modal);
}

export function confirmWorkspaceAction({
  title = "Confirm Workspace Action",
  summary = "Confirm this workspace action?"
} = {}) {
  return new Promise((resolve) => {
    if (pendingConfirmResolver) {
      pendingConfirmResolver(false);
    }
    state.pendingToolAction = null;
    pendingConfirmResolver = resolve;
    showConfirmModal(title, summary);
  });
}

export function resolvePendingWorkspaceConfirmation(approved) {
  if (!pendingConfirmResolver) return false;
  const resolve = pendingConfirmResolver;
  pendingConfirmResolver = null;
  closeConfirmToolModal();
  resolve(Boolean(approved));
  return true;
}

function normalizeThinkingStep(step) {
  if (typeof step === "string") {
    return { title: step.trim(), detail: "" };
  }
  if (step && typeof step === "object") {
    return {
      title: String(
        step.title || step.label || step.name || step.step || step.action || ""
      ).trim(),
      detail: String(
        step.detail || step.description || step.summary || step.text || step.result || ""
      ).trim()
    };
  }
  return null;
}

function ensureThinkingStepsModal() {
  let modal = $("thinking-steps-modal");
  if (modal) return modal;

  modal = document.createElement("div");
  modal.id = "thinking-steps-modal";
  modal.className = "thinking-steps-modal hidden";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "thinking-steps-title");
  modal.innerHTML =
    `<div class="thinking-steps-backdrop" data-thinking-close="backdrop"></div>` +
    `<div class="thinking-steps-sheet" role="document">` +
      `<div class="thinking-steps-drag-handle" aria-hidden="true"></div>` +
      `<div class="thinking-steps-head">` +
        `<h2 class="thinking-steps-title" id="thinking-steps-title">Thinking steps</h2>` +
        `<button class="thinking-steps-close" type="button" aria-label="Close thinking steps">&times;</button>` +
      `</div>` +
      `<div class="thinking-steps-body">` +
        `<span class="thinking-agent-badge hidden"></span>` +
        `<ol class="thinking-timeline"></ol>` +
      `</div>` +
    `</div>`;
  document.body.appendChild(modal);

  modal.querySelector(".thinking-steps-backdrop").addEventListener("click", () => {
    closeThinkingSteps();
  });
  modal.querySelector(".thinking-steps-close").addEventListener("click", () => {
    closeThinkingSteps();
  });

  const sheet = modal.querySelector(".thinking-steps-sheet");
  const handle = modal.querySelector(".thinking-steps-drag-handle");
  let dragging = false;
  let startY = 0;
  let dragOffset = 0;
  let activePointerId = null;

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    activePointerId = null;
    sheet.style.transition = "";
    sheet.style.transform = "";
    if (dragOffset > 90) closeThinkingSteps();
    dragOffset = 0;
  };

  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button > 0) return;
    dragging = true;
    startY = e.clientY;
    dragOffset = 0;
    activePointerId = e.pointerId ?? null;
    sheet.style.transition = "none";
    try {
      if (e.pointerId !== undefined) handle.setPointerCapture?.(e.pointerId);
    } catch {}
  });

  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) {
      return;
    }
    dragOffset = Math.max(0, e.clientY - startY);
    sheet.style.transform = `translateY(${dragOffset}px)`;
  });

  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!modal.classList.contains("hidden")) closeThinkingSteps();
  });

  return modal;
}

export function openThinkingSteps(msg = {}) {
  const modal = ensureThinkingStepsModal();
  const meta = msg?.meta || {};
  const rawSteps = msg?.thinkingSteps || meta.thinkingSteps || [];
  const agent = String(
    msg?.agentLabel || meta.agentLabel || msg?.agent || meta.agent || ""
  ).trim();

  const badge = modal.querySelector(".thinking-agent-badge");
  if (badge) {
    badge.textContent = agent;
    badge.classList.toggle("hidden", !agent);
  }

  const steps = (Array.isArray(rawSteps) ? rawSteps : [])
    .map(normalizeThinkingStep)
    .filter((step) => step && (step.title || step.detail));

  if (!steps.length) {
    steps.push({ title: "Processed via J.A.R.V.I.S. Core", detail: "" });
  }

  const timeline = modal.querySelector(".thinking-timeline");
  if (timeline) {
    timeline.innerHTML = steps
      .map(
        (step) =>
          `<li class="thinking-step">` +
            `<span class="thinking-step-dot" aria-hidden="true"></span>` +
            `<div class="thinking-step-content">` +
              (step.title
                ? `<div class="thinking-step-title">${escapeHtml(step.title)}</div>`
                : "") +
              (step.detail
                ? `<div class="thinking-step-detail">${escapeHtml(step.detail)}</div>`
                : "") +
            `</div>` +
          `</li>`
      )
      .join("");
  }

  revealOverlay(modal);
  document.body.classList.add("thinking-steps-open");
  const body = modal.querySelector(".thinking-steps-body");
  if (body) body.scrollTop = 0;
}

export function closeThinkingSteps() {
  const modal = $("thinking-steps-modal");
  if (!modal) return;
  document.body.classList.remove("thinking-steps-open");
  animateClose(modal, {
    onClosed: () => {
      modal.classList.add("hidden");
      const sheet = modal.querySelector(".thinking-steps-sheet");
      if (sheet) sheet.style.transform = "";
    }
  });
}

export function getSourceSiteName(citation = {}) {
  if (citation && typeof citation.siteName === "string" && citation.siteName.trim()) {
    return citation.siteName.trim();
  }
  if (citation && typeof citation.source === "string" && citation.source.trim()) {
    return citation.source.trim();
  }
  if (citation && typeof citation.url === "string" && citation.url) {
    try {
      return new URL(citation.url).hostname.replace(/^www\./, "");
    } catch {}
  }
  return "Source";
}

function ensureSourceDetailsModal() {
  let modal = $("source-dialog-overlay");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "source-dialog-overlay";
    modal.className = "source-dialog-overlay hidden";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "source-details-title");
    modal.innerHTML =
      `<div class="source-dialog-frame" role="document">` +
        `<div class="source-dialog-head">` +
          `<span class="source-details-num source-details-site"></span>` +
          `<button class="source-dialog-close source-details-close" type="button" aria-label="Close source details">&times;</button>` +
        `</div>` +
        `<div class="source-dialog-body source-details-body">` +
          `<h3 class="source-details-title" id="source-details-title"></h3>` +
          `<div class="source-details-publisher hidden"></div>` +
          `<p class="source-details-snippet"></p>` +
          `<a class="source-details-url" target="_blank" rel="noopener noreferrer" style="word-break: break-all;"></a>` +
          `<a class="source-details-open" target="_blank" rel="noopener noreferrer">Open source ↗</a>` +
        `</div>` +
      `</div>`;
    document.body.appendChild(modal);
  }

  if (!modal.dataset.bound) {
    modal.dataset.bound = "1";
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeSourceDetails();
    });
    const closeBtn = modal.querySelector(".source-dialog-close");
    if (closeBtn) closeBtn.addEventListener("click", closeSourceDetails);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!modal.classList.contains("hidden")) closeSourceDetails();
    });
  }

  return modal;
}

export function openSourceDetails(citation = {}, srcNum = 0) {
  const modal = ensureSourceDetailsModal();
  const num = Number(srcNum) || 0;
  const siteName = getSourceSiteName(citation);
  const title = String(
    citation.title || citation.headline || citation.name || (num ? `Source ${num}` : "Source")
  ).trim();
  const snippet = String(
    citation.snippet ||
      citation.description ||
      citation.desc ||
      citation.excerpt ||
      citation.content ||
      citation.summary ||
      "No additional details available for this source."
  ).trim();
  const url = typeof citation.url === "string" ? citation.url : "";

  const numEl = modal.querySelector(".source-details-num");
  const titleEl = modal.querySelector(".source-details-title");
  const publisherEl = modal.querySelector(".source-details-publisher");
  const snippetEl = modal.querySelector(".source-details-snippet");
  const urlEl = modal.querySelector(".source-details-url");
  const openEl = modal.querySelector(".source-details-open");

  if (numEl) numEl.textContent = siteName;
  if (titleEl) {
    titleEl.textContent = title;
    titleEl.classList.toggle("hidden", !title);
  }
  if (publisherEl) {
    publisherEl.textContent = "";
    publisherEl.classList.add("hidden");
  }
  if (snippetEl) snippetEl.textContent = snippet;
  if (urlEl) {
    if (url) {
      urlEl.href = url;
      urlEl.textContent = url;
      urlEl.classList.remove("hidden");
    } else {
      urlEl.removeAttribute("href");
      urlEl.textContent = "";
      urlEl.classList.add("hidden");
    }
  }
  if (openEl) {
    if (url) {
      openEl.href = url;
      openEl.classList.remove("hidden");
    } else {
      openEl.removeAttribute("href");
      openEl.classList.add("hidden");
    }
  }

  revealOverlay(modal);
  document.documentElement.classList.add("dialog-open");
  document.body.classList.add("dialog-open");
  if (!sourceDialogTouchLock) {
    sourceDialogTouchLock = (e) => {
      const body = modal.querySelector(".source-dialog-body");
      if (body && body.contains(e.target)) return;
      e.preventDefault();
    };
    document.addEventListener("touchmove", sourceDialogTouchLock, { passive: false });
  }
}

export function closeSourceDetails() {
  const modal = $("source-dialog-overlay");
  if (!modal) return;
  document.documentElement.classList.remove("dialog-open");
  document.body.classList.remove("dialog-open");
  if (sourceDialogTouchLock) {
    document.removeEventListener("touchmove", sourceDialogTouchLock, { passive: false });
    sourceDialogTouchLock = null;
  }
  dismissOverlay(modal);
}

export function setTunnelStatus(status, detail = "") {
  const badge = $("tunnel-status-badge");
  const textEl = $("tunnel-status-text");
  if (!badge || !textEl) return;
  badge.classList.remove("connected", "offline", "unset", "testing");
  badge.classList.add(status);
  if (status === "connected") {
    textEl.textContent = detail ? `Connected (${detail})` : "Connected";
  } else if (status === "offline") {
    textEl.textContent = detail ? `Offline (${detail})` : "Offline";
  } else if (status === "testing") {
    textEl.textContent = "Testing...";
  } else {
    textEl.textContent = "Unset";
  }
}

export function populateVoiceSelect(selectedUri = state.voiceUri) {
  const select = $("voice-select");
  const hint = $("voice-android-hint");
  if (!select) return;

  const voices = getAvailableVoices();
  const autoVoice = resolveSelectedVoice("");
  const currentVal = String(selectedUri ?? state.voiceUri ?? "").trim();

  select.innerHTML = "";
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = autoVoice
    ? `Auto (English Male — ${autoVoice.name})`
    : "Auto (English Male)";
  select.appendChild(autoOpt);

  if (voices.length) {
    const sorted = [...voices].sort((a, b) => {
      const aEn = /^en/i.test(a.lang || "") ? 0 : 1;
      const bEn = /^en/i.test(b.lang || "") ? 0 : 1;
      if (aEn !== bEn) return aEn - bEn;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
    for (const v of sorted) {
      const opt = document.createElement("option");
      opt.value = v.voiceURI || v.name;
      opt.textContent = `${v.name} (${String(v.lang || "").replace(/_/g, "-")})`;
      select.appendChild(opt);
    }
  }

  select.value = currentVal;
  if (select.value !== currentVal) {
    select.value = "";
  }

  if (hint) {
    if (isAndroidDevice() || voices.length <= 1) {
      hint.textContent =
        "Note: Android Chrome may lock TTS to your device's OS default voice (Android Settings → Accessibility → Text-to-speech output).";
    } else {
      hint.textContent =
        "Auto selects a refined English/British male voice when available (e.g. Google UK English Male, Daniel, Arthur, Ryan, Guy).";
    }
  }
}

document.addEventListener("jarvis:voices-updated", () => {
  const modal = $("server-modal");
  if (modal && !modal.classList.contains("hidden")) {
    populateVoiceSelect($("voice-select")?.value ?? state.voiceUri);
  }
});

export function updateSyncStatusDetail(overrideText = "") {
  const detailEl = $("sync-status-detail");
  if (!detailEl) return;
  if (overrideText) {
    detailEl.textContent = overrideText;
    return;
  }
  if (!state.syncPassphrase) {
    detailEl.textContent = "Set a Sync Passphrase to enable cross-device KV sync";
    return;
  }
  if (state.lastSyncedAt > 0) {
    detailEl.textContent = `Last synced ${new Date(state.lastSyncedAt).toLocaleString()}`;
  } else {
    detailEl.textContent = "Passphrase set — ready to sync";
  }
}

export function setEmblemHealthStatus(status = "ok", titleText = "") {
  const dot = $("sidebar-emblem-dot");
  if (dot) {
    dot.classList.remove("degraded", "offline");
    if (status === "offline") dot.classList.add("offline");
    else if (status === "degraded") dot.classList.add("degraded");
  }
  const btn = $("sidebar-emblem-btn");
  if (titleText && btn) {
    btn.title = titleText;
  }
}

function buildDiagnosticRowHtml({ name, status, badgeLabel, detail, fixSteps = [] }) {
  const fixHtml =
    fixSteps.length > 0
      ? `<div class="diag-fix-box"><strong>How to fix:</strong><ol>${fixSteps
          .map((s) => `<li>${escapeHtml(s)}</li>`)
          .join("")}</ol></div>`
      : "";
  return (
    `<div class="diag-row">` +
      `<div class="diag-row-top">` +
        `<span class="diag-name">${escapeHtml(name)}</span>` +
        `<span class="diag-badge ${status}">${escapeHtml(badgeLabel)}</span>` +
      `</div>` +
      `<div class="diag-detail">${escapeHtml(detail)}</div>` +
      fixHtml +
    `</div>`
  );
}

export async function runSystemDiagnostics({ probe = true, openModal = false } = {}) {
  const listEl = $("diagnostics-list");
  const summaryEl = $("diagnostics-summary");
  const refreshBtn = $("diagnostics-refresh-btn");
  if (openModal && listEl) {
    listEl.innerHTML = `<div class="empty-hint">Running diagnostics...</div>`;
  }
  if (refreshBtn) refreshBtn.disabled = true;

  const rows = [];
  let overallHealth = "ok";
  const online = typeof navigator === "undefined" ? true : navigator.onLine;

  if (!online) {
    overallHealth = "offline";
    rows.push({
      name: "Browser Network",
      status: "fail",
      badgeLabel: "Offline",
      detail: "Your device is currently offline. Prompts will queue or use Local Ollama if configured.",
      fixSteps: [
        "Reconnect to Wi-Fi or mobile data.",
        "Or enable Direct Local Mode in Settings with a running Local Ollama server."
      ]
    });
  }

  let workerData = null;
  if (online && hasValidSession()) {
    try {
      const res = await authFetch(`/diagnostics${probe ? "?probe=1" : ""}`, {
        baseUrl: state.apiUrl || DEFAULT_WORKER_URL
      });
      if (res.ok) {
        workerData = await res.json().catch(() => null);
      } else {
        overallHealth = "degraded";
        rows.push({
          name: "Cloudflare Worker",
          status: "fail",
          badgeLabel: `HTTP ${res.status}`,
          detail: `Worker responded with HTTP ${res.status}.`,
          fixSteps: [
            "Check the Worker Endpoint URL in Settings.",
            res.status === 401
              ? "Sign out and sign back in with your passcode to refresh your session token."
              : "Run `npm run deploy` inside jarvis-brain/ and verify Worker logs."
          ]
        });
      }
    } catch (err) {
      overallHealth = "offline";
      rows.push({
        name: "Cloudflare Worker",
        status: "fail",
        badgeLabel: "Unreachable",
        detail: err?.message || "Could not connect to Worker URL.",
        fixSteps: [
          "Verify your Cloudflare Worker URL in Settings.",
          "Check internet connectivity or Worker deployment status."
        ]
      });
    }
  } else if (online && !hasValidSession()) {
    overallHealth = "degraded";
    rows.push({
      name: "Cloudflare Worker",
      status: "warn",
      badgeLabel: "Signed Out",
      detail: "Sign in with your workspace passcode to run authenticated backend diagnostics.",
      fixSteps: ["Enter your passcode on the login screen."]
    });
  }

  if (workerData) {
    rows.push({
      name: "Cloudflare Worker",
      status: workerData.worker?.ok ? "ok" : "fail",
      badgeLabel: workerData.worker?.ok ? "Online" : "Error",
      detail: workerData.worker?.detail || "Worker reachable"
    });

    const llmOk = Boolean(workerData.primaryLlm?.ok);
    if (!llmOk) overallHealth = "degraded";
    rows.push({
      name: "Primary Cloud LLM (Groq / Gemini / Cerebras)",
      status: llmOk ? "ok" : "fail",
      badgeLabel: llmOk ? "Healthy" : "Action Needed",
      detail: workerData.primaryLlm?.detail || "Unknown status",
      fixSteps: llmOk
        ? []
        : [
            "Ensure valid GROQ_API_KEY or GEMINI_API_KEY secrets are set on the Worker.",
            "In jarvis-brain/, run `npx wrangler secret put GROQ_API_KEY` or `npx wrangler secret put GEMINI_API_KEY`.",
            "Verify the key has no accidental quotes or spaces."
          ]
    });

    const kv = workerData.kvSync || {};
    const kvStatus = kv.ok && kv.configured ? "ok" : kv.bindingPresent ? "warn" : "fail";
    rows.push({
      name: "KV Cloud Sync (JARVIS_SYNC)",
      status: kvStatus,
      badgeLabel: kv.ok && kv.configured ? "Synced" : kv.bindingPresent ? "Passphrase Unset" : "Missing Binding",
      detail: kv.detail || "No KV sync telemetry",
      fixSteps:
        kvStatus === "ok"
          ? []
          : !kv.bindingPresent
          ? [
              "Add the `JARVIS_SYNC` KV namespace binding in jarvis-brain/wrangler.jsonc.",
              "Redeploy jarvis-brain with `npm run deploy`."
            ]
          : [
              "Open Settings → Cross-Device KV Cloud Sync and enter a shared Sync Passphrase.",
              "Click Save Settings to sync Study Vault, Skills, Notes, Schedule, and Tasks across devices."
            ]
    });

    const gh = workerData.githubVault || {};
    rows.push({
      name: "GitHub Encrypted Vault",
      status: gh.ok ? "ok" : "warn",
      badgeLabel: gh.ok ? "Configured" : "Optional",
      detail: gh.detail || "Optional when KV Cloud Sync is enabled."
    });
  }

  const cleanLocal = sanitizeLocalOllamaUrl(state.localOllamaUrl);
  rows.push({
    name: "Local Ollama Fallback",
    status: cleanLocal ? "ok" : "warn",
    badgeLabel: cleanLocal ? "Configured" : "Unset",
    detail: cleanLocal
      ? `${cleanLocal}/v1/chat/completions (Model: ${state.localOllamaModel || DEFAULT_LOCAL_OLLAMA_MODEL})`
      : "No local Ollama URL configured.",
    fixSteps: cleanLocal
      ? []
      : ["Optional: Set Local Ollama URL (e.g. http://127.0.0.1:11434) in Settings for automatic refusal/offline fallback."]
  });

  if (state.uncensoredUrl) {
    rows.push({
      name: "Uncensored Tunnel",
      status: "ok",
      badgeLabel: "Configured",
      detail: `${state.uncensoredUrl}${state.uncensoredModel ? ` (${state.uncensoredModel})` : ""}`
    });
  }

  setEmblemHealthStatus(
    overallHealth,
    overallHealth === "ok"
      ? "System Diagnostics: All core services online (click to inspect)"
      : "System Diagnostics: Issue detected (click to inspect)"
  );

  if (summaryEl) {
    summaryEl.textContent =
      overallHealth === "ok"
        ? "All core subsystems are operational."
        : "One or more subsystems need attention — see fix steps below.";
  }
  if (listEl) {
    listEl.innerHTML = rows.map(buildDiagnosticRowHtml).join("");
  }
  if (refreshBtn) refreshBtn.disabled = false;
  return overallHealth;
}

export function openDiagnosticsModal() {
  const modal = $("diagnostics-modal");
  if (!modal) return;
  revealOverlay(modal);
  const body = modal.querySelector(".dialog-card-body");
  if (body) body.scrollTop = 0;
  runSystemDiagnostics({ probe: true, openModal: true });
}

export function closeDiagnosticsModal() {
  const modal = $("diagnostics-modal");
  dismissOverlay(modal);
}

function formatSpeechRateLabel(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return `${DEFAULT_SPEECH_RATE}x`;
  return `${Number(num.toFixed(2))}x`;
}

export function openServerModal() {
  const loginScreen = $("login-screen");
  if (!hasValidSession() || (loginScreen && !loginScreen.classList.contains("hidden"))) {
    return;
  }
  const input = $("server-url-input");
  const tunnelUrlInput = $("tunnel-url-input");
  const tunnelModelInput = $("tunnel-model-input");
  const strictToggle = $("strict-grounding-toggle");
  const directLocalToggle = $("direct-local-toggle");
  const localUrlInput = $("local-ollama-url-input");
  const localModelInput = $("local-ollama-model-input");
  const syncPassInput = $("sync-passphrase-input");
  const rebrandAssistantInput = $("rebrand-assistant-input");
  const rebrandCallsignInput = $("rebrand-callsign-input");
  const voiceOutputToggle = $("voice-output-toggle");
  const speechRateInput = $("speech-rate-input");
  const speechRateValue = $("speech-rate-value");
  const modal = $("server-modal");
  if (input) input.value = state.apiUrl;
  if (tunnelUrlInput) tunnelUrlInput.value = state.uncensoredUrl || "";
  if (tunnelModelInput) tunnelModelInput.value = state.uncensoredModel || "";
  if (strictToggle) strictToggle.checked = state.strictGrounding !== false;
  if (directLocalToggle) directLocalToggle.checked = Boolean(state.directLocalMode);
  if (localUrlInput) localUrlInput.value = sanitizeLocalOllamaUrl(state.localOllamaUrl);
  if (localModelInput) localModelInput.value = state.localOllamaModel || DEFAULT_LOCAL_OLLAMA_MODEL;
  if (syncPassInput) syncPassInput.value = state.syncPassphrase || "";
  updateSyncStatusDetail();
  if (rebrandAssistantInput) rebrandAssistantInput.value = state.assistantName || DEFAULT_ASSISTANT_NAME;
  if (rebrandCallsignInput) rebrandCallsignInput.value = state.operatorCallsign || DEFAULT_OPERATOR_CALLSIGN;
  if (voiceOutputToggle) voiceOutputToggle.checked = Boolean(state.voiceOutput);
  if (speechRateInput) {
    const rate = Number.isFinite(Number(state.speechRate)) ? Number(state.speechRate) : DEFAULT_SPEECH_RATE;
    speechRateInput.value = String(rate);
    if (speechRateValue) speechRateValue.textContent = formatSpeechRateLabel(rate);
    if (!speechRateInput.dataset.bound) {
      speechRateInput.dataset.bound = "true";
      speechRateInput.addEventListener("input", () => {
        const cur = Number(speechRateInput.value) || DEFAULT_SPEECH_RATE;
        if (speechRateValue) speechRateValue.textContent = formatSpeechRateLabel(cur);
      });
    }
  }
  populateVoiceSelect(state.voiceUri);
  document.querySelectorAll(".accent-swatch-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.accent === state.accentTheme);
  });
  setTunnelStatus(state.uncensoredUrl ? "offline" : "unset");
  revealOverlay(modal);
  if (modal) {
    const body = modal.querySelector(".server-settings-body");
    if (body) body.scrollTop = 0;
  }
}

export function closeServerModal() {
  const modal = $("server-modal");
  dismissOverlay(modal);
}

export function saveServerSettings() {
  const nextUrl = ($("server-url-input")?.value || "").trim() || DEFAULT_WORKER_URL;
  const nextTunnelUrl = ($("tunnel-url-input")?.value || "").trim();
  const nextTunnelModel = ($("tunnel-model-input")?.value || "").trim();
  const nextStrict = Boolean($("strict-grounding-toggle")?.checked);
  const nextDirectLocal = Boolean($("direct-local-toggle")?.checked);
  const rawLocalUrl = ($("local-ollama-url-input")?.value || "").trim();
  const nextLocalUrl = rawLocalUrl ? sanitizeLocalOllamaUrl(rawLocalUrl) : "";
  const nextLocalModel =
    ($("local-ollama-model-input")?.value || "").trim() || DEFAULT_LOCAL_OLLAMA_MODEL;
  const nextSyncPassphrase = ($("sync-passphrase-input")?.value || "").trim();
  const nextAssistantName =
    ($("rebrand-assistant-input")?.value || "").trim() || DEFAULT_ASSISTANT_NAME;
  const nextOperatorCallsign =
    ($("rebrand-callsign-input")?.value || "").trim() || DEFAULT_OPERATOR_CALLSIGN;
  const activeSwatch = document.querySelector(".accent-swatch-btn.active");
  const nextAccent = activeSwatch?.dataset.accent || state.accentTheme || "blue";
  const nextVoiceOutput = Boolean($("voice-output-toggle")?.checked);
  const nextVoiceUri = ($("voice-select")?.value || "").trim();
  const rawRate = Number($("speech-rate-input")?.value);
  const nextSpeechRate =
    Number.isFinite(rawRate) && rawRate >= 0.8 && rawRate <= 1.4
      ? Math.round(rawRate * 100) / 100
      : DEFAULT_SPEECH_RATE;

  const localUrlInput = $("local-ollama-url-input");
  if (localUrlInput) localUrlInput.value = nextLocalUrl;

  const prevSyncPass = state.syncPassphrase;
  state.apiUrl = nextUrl;
  state.uncensoredUrl = nextTunnelUrl;
  state.uncensoredModel = nextTunnelModel;
  state.strictGrounding = nextStrict;
  state.directLocalMode = nextDirectLocal;
  state.localOllamaUrl = nextLocalUrl;
  state.localOllamaModel = nextLocalModel;
  state.syncPassphrase = nextSyncPassphrase;
  state.assistantName = nextAssistantName;
  state.operatorCallsign = nextOperatorCallsign;
  state.speechRate = nextSpeechRate;

  localStorage.setItem(STORAGE_KEYS.apiUrl, state.apiUrl);
  localStorage.setItem(STORAGE_KEYS.uncensoredUrl, state.uncensoredUrl);
  localStorage.setItem(STORAGE_KEYS.uncensoredModel, state.uncensoredModel);
  localStorage.setItem(STORAGE_KEYS.strictGrounding, String(state.strictGrounding));
  localStorage.setItem(STORAGE_KEYS.directLocalMode, String(state.directLocalMode));
  localStorage.setItem(STORAGE_KEYS.localOllamaUrl, state.localOllamaUrl);
  localStorage.setItem(STORAGE_KEYS.localOllamaModel, state.localOllamaModel);
  localStorage.setItem(STORAGE_KEYS.syncPassphrase, state.syncPassphrase);
  localStorage.setItem(STORAGE_KEYS.assistantName, state.assistantName);
  localStorage.setItem(STORAGE_KEYS.operatorCallsign, state.operatorCallsign);
  localStorage.setItem(STORAGE_KEYS.speechRate, String(state.speechRate));

  setSelectedVoiceUri(nextVoiceUri);
  applyAssistantIdentity();
  applyAccentTheme(nextAccent);
  setVoiceOutputEnabled(nextVoiceOutput);
  updateSyncStatusDetail();
  closeServerModal();
  if (state.syncPassphrase && state.syncPassphrase !== prevSyncPass) {
    document.dispatchEvent(new CustomEvent("jarvis:sync-requested"));
  }
}

export async function pingTunnelEndpoint() {
  const rawUrl = ($("tunnel-url-input")?.value || "").trim();
  if (!rawUrl) {
    setTunnelStatus("unset");
    return;
  }
  const btn = $("tunnel-ping-btn");
  if (btn) btn.disabled = true;
  setTunnelStatus("testing");

  try {
    const baseUrl = $("server-url-input")?.value || state.apiUrl || DEFAULT_WORKER_URL;
    if (hasValidSession()) {
      const res = await authFetch("/ping-tunnel", {
        method: "POST",
        baseUrl,
        json: { url: rawUrl }
      });
      const data = await res.json().catch(() => ({}));
      if (data?.ok) {
        setTunnelStatus("connected", data.latencyMs ? `${data.latencyMs}ms` : "");
      } else {
        setTunnelStatus("offline", data?.status ? `HTTP ${data.status}` : "");
      }
    } else {
      const cleanOrigin = rawUrl.replace(/\/+$/, "");
      const modelsEndpoint = cleanOrigin.endsWith("/v1")
        ? `${cleanOrigin}/models`
        : `${cleanOrigin}/v1/models`;
      const started = performance.now();
      const res = await fetch(modelsEndpoint, { method: "GET" });
      const ms = Math.round(performance.now() - started);
      if (res.ok) setTunnelStatus("connected", `${ms}ms`);
      else setTunnelStatus("offline", `HTTP ${res.status}`);
    }
  } catch {
    setTunnelStatus("offline");
  } finally {
    if (btn) btn.disabled = false;
  }
}

// HUD Core moved to ./hud.js and re-exported at top of ui.js

/* =============================================================================
   BATCH 4 - [18] GLASSMORPHIC BRIEFING CARDS (SCHEDULE & WARMUP)
   Strictly text-chat driven, reactive to real workspace state
   ============================================================================= */

let currentWarmupIndex = 0;

export const BSIT_WARMUP_POOL = [
  {
    subject: "BSIT • Network Engineering & CIDR",
    badge: "BSIT Networking",
    badgeClass: "amber",
    question: "Given the IPv4 block 192.168.42.0/26, determine: (1) Subnet mask in dotted-decimal, (2) Total vs usable host capacity, (3) Network and broadcast IP addresses, and (4) First and last usable host IPs.",
    hint: "A /26 borrows 2 host bits from the 4th octet (mask 255.255.255.192), giving block increments of 64.",
    prompt: "Solve this network engineering problem: Given IP block 192.168.42.0/26, determine the subnet mask, usable host range, and broadcast address step-by-step.",
    actionLabel: "Derive with J.A.R.V.I.S."
  },
  {
    subject: "BSIT • Database Systems & SQL Optimization",
    badge: "Database Arch",
    badgeClass: "purple",
    question: "In PostgreSQL, a query `SELECT * FROM orders WHERE customer_id = 42 AND created_at >= '2026-01-01' ORDER BY created_at DESC LIMIT 10;` causes a slow sequential scan. Propose the optimal composite B-Tree index and explain the execution plan.",
    hint: "Multi-column index rule: equality condition column first (`customer_id`), followed by range/sort condition (`created_at DESC`).",
    prompt: "Optimize this SQL query: `SELECT * FROM orders WHERE customer_id = 42 AND created_at >= '2026-01-01' ORDER BY created_at DESC LIMIT 10;`. Explain composite index design (customer_id, created_at DESC) and execution plan differences.",
    actionLabel: "Optimize with J.A.R.V.I.S."
  },
  {
    subject: "Computer Science • Asynchronous Programming",
    badge: "Concurrency",
    badgeClass: "",
    question: "Design an async concurrency limiter (`p-limit`) in JavaScript or Python that accepts an array of asynchronous tasks and executes at most `K` concurrent promises at any given moment.",
    hint: "Use an internal counter or Semaphore pattern to track running workers, resolving next tasks as slots open.",
    prompt: "Implement a robust concurrency limiter in JavaScript/Python for async tasks with maximum concurrency K, complete with error handling and Promise.all completion.",
    actionLabel: "Implement with J.A.R.V.I.S."
  },
  {
    subject: "Applied Mathematics • Discrete Math & K-Maps",
    badge: "Logic Synthesis",
    badgeClass: "amber",
    question: "Simplify the 4-variable Boolean expression F(A,B,C,D) = Σm(0, 2, 5, 7, 8, 10, 13, 15) using a Karnaugh Map. Identify all prime implicants and write the minimal SOP form.",
    hint: "Corner grouping (m0, m2, m8, m10) eliminates variables A and C, yielding B'D'.",
    prompt: "Simplify the Boolean function F(A,B,C,D) = Σm(0, 2, 5, 7, 8, 10, 13, 15) using a 4x4 Karnaugh Map. Show step-by-step grouping and derive minimal SOP.",
    actionLabel: "Derive with J.A.R.V.I.S."
  },
  {
    subject: "BSIT • Web Security & Defense-in-Depth",
    badge: "Cybersecurity",
    badgeClass: "purple",
    question: "Explain the threat vector of Cross-Site Request Forgery (CSRF) vs Cross-Site Scripting (XSS), and demonstrate why `SameSite=Strict` cookies combined with Anti-CSRF tokens provide defense-in-depth.",
    hint: "XSS executes malicious scripts in victim's origin; CSRF tricks victim's browser into sending authenticated requests to target origin.",
    prompt: "Provide an in-depth security briefing comparing CSRF and XSS attacks. Include vulnerable HTTP transaction examples and defensive implementations (SameSite cookies, CSRF tokens, CSP headers).",
    actionLabel: "Analyze with J.A.R.V.I.S."
  },
  {
    subject: "Engineering Calculus • Differential Equations",
    badge: "Calculus",
    badgeClass: "",
    question: "Solve the second-order linear differential equation modeling an unforced RLC circuit: y''(t) + 6y'(t) + 25y(t) = 0 with initial conditions y(0) = 2 and y'(0) = 0.",
    hint: "Characteristic equation r² + 6r + 25 = 0 yields complex roots r = -3 ± 4i (underdamped harmonic oscillation).",
    prompt: "Solve the second-order differential equation y''(t) + 6y'(t) + 25y(t) = 0 with y(0) = 2, y'(0) = 0. Show characteristic polynomial roots, general solution, and plot description.",
    actionLabel: "Solve with J.A.R.V.I.S."
  }
];

/**
 * Builds candidate warmups combining pending tasks, vault topics, and BSIT pool.
 */
function getDynamicWarmupList() {
  const list = [];

  // 1. Pending high-priority or general tasks from workspace state
  const pendingTasks = (state.todos || []).filter((t) => !t.done);
  if (pendingTasks.length > 0) {
    const topTask = pendingTasks[0];
    const prioLabel = topTask.priority ? topTask.priority.toUpperCase() : "ACTIVE";
    list.push({
      subject: `Pending Action Item • ${prioLabel} PRIORITY`,
      badge: "Task Objective",
      badgeClass: topTask.priority === "high" ? "amber" : "",
      question: `Workspace Task: "${topTask.text}". Ready to execute? Let J.A.R.V.I.S. assist with system architecture, code scaffolding, or derivation.`,
      hint: `Tackling pending task 1 of ${pendingTasks.length}. Completing primary objectives first compounds daily velocity.`,
      prompt: `Help me complete this pending workspace task: "${topTask.text}". Provide a comprehensive technical solution, architecture breakdown, and full implementation code.`,
      actionLabel: "Execute with J.A.R.V.I.S."
    });
  }

  // 2. Study Vault indexed resources
  const vaultItems = state.vault || [];
  if (vaultItems.length > 0) {
    const topDoc = vaultItems[0];
    list.push({
      subject: `Study Vault Deep-Dive • ${topDoc.name}`,
      badge: "Vault Checkpoint",
      badgeClass: "purple",
      question: `Technical review from your indexed vault material "${topDoc.name}". Test your conceptual understanding of core algorithms, architectural patterns, and formulas.`,
      hint: `Indexed document (${(topDoc.content ? topDoc.content.length : topDoc.size || 0).toLocaleString()} characters). Active recall cements technical proficiency.`,
      prompt: `Quiz me on key principles, formulas, and technical details from my Study Vault document "${topDoc.name}". Provide 3 progressive technical questions with solutions.`,
      actionLabel: "Quiz from Vault"
    });
  }

  // 3. Append practical BSIT / programming / math rotation pool
  list.push(...BSIT_WARMUP_POOL);

  return list;
}

/**
 * Creates a translucent glassmorphic card element with backdrop blur and sleek borders.
 */
export function createGlassBriefingCard({ title, subtitle, iconHtml, badgeText, contentHtml = "", actionsHtml = "" }) {
  const card = document.createElement("div");
  card.className = "glassmorphic-card chat-inline-briefing";

  card.innerHTML = `
    <div class="briefing-card-head">
      <div class="briefing-title-group">
        <span class="briefing-icon-badge" aria-hidden="true">
          ${iconHtml || `
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>`}
        </span>
        <div>
          <h3 class="briefing-title">${escapeHtml(title || "Mission Briefing")}</h3>
          ${subtitle ? `<p class="briefing-subtitle">${escapeHtml(subtitle)}</p>` : ""}
        </div>
      </div>
      ${badgeText ? `<span class="briefing-meta-pill">${escapeHtml(badgeText)}</span>` : ""}
    </div>
    <div class="briefing-card-body">
      ${contentHtml}
    </div>
    ${actionsHtml ? `<div class="briefing-card-actions">${actionsHtml}</div>` : ""}
  `;

  return card;
}

/**
 * Creates a Schedule Briefing Card from real pending schedule items in workspace state.
 * Matches live Schedule count and displays clean empty state when no items exist.
 */
export function createScheduleBriefingCard(customItems = null) {
  // Use real pending schedule items from workspace state (matching live Schedule count)
  const pendingItems = customItems !== null
    ? customItems
    : (state.schedule || []).filter((s) => !s.done);

  const count = pendingItems.length;
  const badgeText = `${count} Pending`;

  let contentHtml = "";
  let actionsHtml = "";

  if (count === 0) {
    contentHtml = `
      <div class="briefing-empty-state">
        <span class="briefing-empty-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </span>
        <div class="briefing-empty-title">Schedule clear, sir.</div>
        <div class="briefing-empty-sub">No pending classes, exams, or assignment deadlines today.</div>
      </div>
    `;
    actionsHtml = `
      <button class="briefing-action-btn" type="button" onclick="window.openCommandHubTab('schedule')">
        + Add to Schedule
      </button>
    `;
  } else {
    contentHtml = `
      <div class="briefing-schedule-list">
        ${pendingItems.map((item) => {
          const tagClass = (item.category || item.tag || "class").toLowerCase();
          return `
            <div class="briefing-schedule-row">
              <div class="briefing-item-main">
                <span class="briefing-time-tag">${escapeHtml(item.time || "TBD")}</span>
                <span class="briefing-item-label">${escapeHtml(item.title || "Untitled Event")}</span>
              </div>
              <span class="briefing-category-badge ${tagClass}">${escapeHtml(item.category || item.tag || "Class")}</span>
            </div>
          `;
        }).join("")}
      </div>
    `;
    actionsHtml = `
      <button class="briefing-action-btn" type="button" onclick="window.openCommandHubTab('schedule')">
        Open Schedule Inspector &rarr;
      </button>
    `;
  }

  return createGlassBriefingCard({
    title: "Daily Academic Schedule",
    subtitle: "Active lectures, deadlines & examination checkpoints",
    badgeText,
    contentHtml,
    actionsHtml,
  });
}

/**
 * Creates an Engineering / BSIT Warmup Briefing Card.
 * Dynamically pulls from pending Tasks / Study Vault topics or rotates practical BSIT/programming/math warmups.
 */
export function createWarmupBriefingCard(customWarmup = null) {
  const dynamicList = getDynamicWarmupList();
  const safeIdx = Math.abs(currentWarmupIndex) % dynamicList.length;
  const warmup = customWarmup || dynamicList[safeIdx];

  const contentHtml = `
    <div class="briefing-warmup-container">
      <div class="briefing-warmup-subject">
        ${escapeHtml(warmup.subject)}
      </div>
      <div class="briefing-warmup-problem">
        ${escapeHtml(warmup.question)}
      </div>
      ${warmup.hint ? `<div class="briefing-warmup-hint">Hint: ${escapeHtml(warmup.hint)}</div>` : ""}
    </div>
  `;

  const actionsHtml = `
    <button class="briefing-action-btn subtle" type="button" id="rotate-warmup-btn">
      Rotate Warmup &#x21bb;
    </button>
    <button class="briefing-action-btn" type="button" data-warmup-prompt="${escapeHtml(warmup.prompt)}">
      ${escapeHtml(warmup.actionLabel || "Derive with J.A.R.V.I.S.")}
    </button>
  `;

  const card = createGlassBriefingCard({
    title: "Morning Engineering Warmup",
    subtitle: "Calculus, BSIT systems & technical challenge",
    iconHtml: `
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
      </svg>
    `,
    badgeText: warmup.badge || "Warmup Core",
    contentHtml,
    actionsHtml,
  });

  // Attach button prompt handler
  const promptBtn = card.querySelector("[data-warmup-prompt]");
  if (promptBtn) {
    promptBtn.addEventListener("click", () => {
      const promptInput = $("prompt-input");
      if (promptInput) {
        promptInput.value = promptBtn.dataset.warmupPrompt;
        promptInput.focus();
        promptInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }

  // Attach rotate warmup button handler
  const rotateBtn = card.querySelector("#rotate-warmup-btn");
  if (rotateBtn) {
    rotateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      rotateWarmupBriefing();
    });
  }

  return card;
}

/**
 * Rotates to the next engineering / BSIT warmup challenge and refreshes slot.
 */
export function rotateWarmupBriefing() {
  currentWarmupIndex++;
  updateWelcomeBriefing();
}

/**
 * Reactively updates the welcome briefing slot with real workspace schedule & dynamic warmup.
 */
export function updateWelcomeBriefing() {
  const slot = $("welcome-briefing-slot");
  if (!slot) return;

  slot.innerHTML = "";
  const scheduleCard = createScheduleBriefingCard();
  const warmupCard = createWarmupBriefingCard();

  slot.appendChild(scheduleCard);
  slot.appendChild(warmupCard);
}

/**
 * Initializes glassmorphic briefing slot in welcome view.
 */
export function initWelcomeBriefing() {
  updateWelcomeBriefing();
}

/**
 * Strictly text-chat driven inline briefing card parser.
 * Scans a chat message element for briefing tags or patterns and mounts glassmorphic cards.
 */
export function parseAndRenderInlineBriefings(messageEl) {
  if (!messageEl) return;

  const text = messageEl.innerText || "";

  // Check for explicit markers or keywords in text-chat
  const hasScheduleBriefing = text.includes("[SCHEDULE_BRIEFING]") ||
    (text.includes("### Schedule Briefing") && text.includes("Class"));
  const hasWarmupBriefing = text.includes("[WARMUP_BRIEFING]") ||
    (text.includes("### Engineering Warmup") || text.includes("### Morning Warmup"));

  if (hasScheduleBriefing && !messageEl.querySelector(".glassmorphic-card.schedule-card")) {
    const card = createScheduleBriefingCard();
    card.classList.add("schedule-card");
    messageEl.appendChild(card);
  }

  if (hasWarmupBriefing && !messageEl.querySelector(".glassmorphic-card.warmup-card")) {
    const card = createWarmupBriefingCard();
    card.classList.add("warmup-card");
    messageEl.appendChild(card);
  }
}

window.createGlassBriefingCard = createGlassBriefingCard;
window.createScheduleBriefingCard = createScheduleBriefingCard;
window.createWarmupBriefingCard = createWarmupBriefingCard;
window.updateWelcomeBriefing = updateWelcomeBriefing;
window.rotateWarmupBriefing = rotateWarmupBriefing;
window.parseAndRenderInlineBriefings = parseAndRenderInlineBriefings;


/* =============================================================================
   BATCH 4 - [21] PRISM SYNTAX HIGHLIGHTING (C#, Java, Python, SQL, HTML/CSS/JS, C/C++/Verilog)
   ============================================================================= */

const LANGUAGE_LABELS = {
  csharp: "CSHARP",
  java: "JAVA",
  python: "PYTHON",
  sql: "SQL",
  markup: "HTML",
  css: "CSS",
  javascript: "JAVASCRIPT",
  typescript: "TYPESCRIPT",
  c: "C",
  cpp: "C++",
  verilog: "VERILOG",
  json: "JSON",
  bash: "BASH",
  yaml: "YAML",
  latex: "LATEX"
};

export function getLanguageDisplayName(slug) {
  const norm = normalizeCodeLang(slug) || "text";
  return LANGUAGE_LABELS[norm] || (norm !== "text" ? norm.toUpperCase() : "CODE");
}

/**
 * Enhances a pre/code block with language toolbar, copy button, and Prism highlight.
 * Detects if pre already has a Markdown header/copy bar and highlights in-place without duplicate bars.
 */
export function highlightCodeBlock(preEl) {
  if (!preEl || preEl.dataset.prismEnhanced === "true") return;

  const codeEl = preEl.querySelector("code") || preEl;
  let rawLang = "";

  // 1. Extract language from pre or code classes
  const classes = `${preEl.className} ${codeEl.className}`.split(/\s+/);
  for (const cls of classes) {
    if (cls.startsWith("language-") || cls.startsWith("lang-")) {
      rawLang = cls;
      break;
    }
  }

  // 2. Check if a parent/sibling Markdown header already exists
  const existingWrapper = preEl.closest(".code-wrapper, .code-block-wrapper");
  const existingHeader =
    existingWrapper?.querySelector(".code-header, .code-block-header") ||
    (preEl.previousElementSibling?.classList.contains("code-header") ? preEl.previousElementSibling : null);

  if (!rawLang && existingHeader) {
    const spanText = existingHeader.querySelector("span")?.textContent?.trim();
    if (spanText && spanText.toLowerCase() !== "code") {
      rawLang = spanText;
    }
  }

  const lang = normalizeCodeLang(rawLang) || "text";
  const displayLabel = getLanguageDisplayName(lang);

  if (lang !== "text") {
    codeEl.className = `language-${lang}`;
    preEl.className = `language-${lang}`;
  }

  if (existingHeader) {
    // Markdown header already present: update display label and wire copy button in-place
    const labelSpan = existingHeader.querySelector("span") || existingHeader.querySelector(".code-lang-label");
    if (labelSpan && displayLabel && displayLabel !== "CODE") {
      labelSpan.textContent = displayLabel;
    }
    const copyBtn = existingHeader.querySelector(".copy-code-btn, .code-copy-btn");
    if (copyBtn && !copyBtn.dataset.prismWired) {
      copyBtn.dataset.prismWired = "true";
      copyBtn.addEventListener("click", () => {
        copyToClipboard(codeEl.innerText, copyBtn, "Copy");
      });
    }
  } else if (!existingWrapper) {
    // Standalone <pre> without any wrapper or header: inject a single wrapper
    const wrapper = document.createElement("div");
    wrapper.className = "code-block-wrapper";

    const header = document.createElement("div");
    header.className = "code-block-header";

    const langLabel = document.createElement("span");
    langLabel.className = "code-lang-label";
    langLabel.textContent = displayLabel;

    const copyBtn = document.createElement("button");
    copyBtn.className = "code-copy-btn";
    copyBtn.type = "button";
    copyBtn.innerHTML = `
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg>
      <span>Copy</span>
    `;

    copyBtn.addEventListener("click", () => {
      copyToClipboard(codeEl.innerText, copyBtn.querySelector("span") || copyBtn, "Copy");
    });

    header.appendChild(langLabel);
    header.appendChild(copyBtn);

    preEl.parentNode.insertBefore(wrapper, preEl);
    wrapper.appendChild(header);
    wrapper.appendChild(preEl);
  }

  preEl.dataset.prismEnhanced = "true";

  // Invoke Prism highlighter if available
  if (window.Prism && typeof window.Prism.highlightElement === "function" && lang !== "text") {
    try {
      window.Prism.highlightElement(codeEl);
    } catch {
      // Graceful fallback to raw code
    }
  }
}

/**
 * Highlights all code blocks within a container element.
 */
export function highlightAllCode(container = document) {
  const codePres = container.querySelectorAll("pre");
  codePres.forEach((pre) => highlightCodeBlock(pre));
}

/**
 * Sets up Prism syntax highlighting observer for incoming messages.
 */
export function initSyntaxHighlighting() {
  const messagesContainer = $("messages-container");
  if (!messagesContainer) return;

  highlightAllCode(messagesContainer);

  const observer = new MutationObserver((mutations) => {
    let shouldScan = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0) {
        shouldScan = true;
        break;
      }
    }
    if (shouldScan) {
      highlightAllCode(messagesContainer);
    }
  });

  observer.observe(messagesContainer, { childList: true, subtree: true });
}

window.highlightAllCode = highlightAllCode;
window.initSyntaxHighlighting = initSyntaxHighlighting;


/* =============================================================================
   BATCH 4 - [21] CLEAN FULL-SCREEN MEDIA VIEWER WITH ANNOTATION & SKETCH TOOLS
   Supports both <img> and cloned <svg> with zoom, pan, sketch, text, swatches, undo/redo
   ============================================================================= */

let diagramScale = 1;
let diagramPanX = 0;
let diagramPanY = 0;
let isPanning = false;
let startPointerX = 0;
let startPointerY = 0;

let currentMediaType = "svg"; // 'svg' | 'image'
let currentRawData = "";
let currentMediaFilename = "jarvis-media";

// Annotation State
let annotMode = "pan"; // 'pan' | 'pen' | 'text'
let annotColor = "#ef4444";
let isDrawing = false;
let lastDrawX = 0;
let lastDrawY = 0;
const undoStack = [];
const redoStack = [];

// Multi-touch pinch tracking for mobile
let initialTouchDistance = 0;
let initialPinchScale = 1;

function getActiveColorValue() {
  if (annotColor === "contrast") {
    return state.theme === "light" ? "#18181b" : "#f4f4f5";
  }
  return annotColor;
}

function updateDiagramTransform() {
  const content = $("diagram-svg-container");
  const zoomLabel = $("diagram-zoom-level");
  if (!content) return;

  content.style.transform = `translate(${diagramPanX}px, ${diagramPanY}px) scale(${diagramScale})`;
  if (zoomLabel) {
    zoomLabel.textContent = `${Math.round(diagramScale * 100)}%`;
  }
}

export function resetDiagramView() {
  diagramScale = 1;
  diagramPanX = 0;
  diagramPanY = 0;
  updateDiagramTransform();
}

export function zoomDiagram(delta) {
  const newScale = Math.min(Math.max(diagramScale + delta, 0.2), 6.0);
  diagramScale = Math.round(newScale * 100) / 100;
  updateDiagramTransform();
}

function saveAnnotSnapshot() {
  const canvas = $("diagram-annot-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width === 0 || canvas.height === 0) return;
  try {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    undoStack.push(data);
    if (undoStack.length > 30) undoStack.shift();
    redoStack.length = 0; // Clear redo on new action
  } catch {
    // Ignore canvas security errors on cross-origin
  }
}

export function undoAnnotation() {
  const canvas = $("diagram-annot-canvas");
  if (!canvas || undoStack.length <= 1) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const current = undoStack.pop();
  redoStack.push(current);
  const prev = undoStack[undoStack.length - 1];
  if (prev) {
    ctx.putImageData(prev, 0, 0);
  }
}

export function redoAnnotation() {
  const canvas = $("diagram-annot-canvas");
  if (!canvas || redoStack.length === 0) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const next = redoStack.pop();
  undoStack.push(next);
  ctx.putImageData(next, 0, 0);
}

export function clearAnnotations() {
  const canvas = $("diagram-annot-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  saveAnnotSnapshot();
}

function syncCanvasSize() {
  const canvas = $("diagram-annot-canvas");
  const mediaLayer = $("diagram-media-layer");
  if (!canvas || !mediaLayer) return;

  const rect = mediaLayer.getBoundingClientRect();
  const w = Math.max(Math.round(rect.width), 320);
  const h = Math.max(Math.round(rect.height), 240);

  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    undoStack.length = 0;
    redoStack.length = 0;
    saveAnnotSnapshot();
  }
}

export function setAnnotMode(mode) {
  annotMode = mode;
  const viewer = $("diagram-viewer");
  if (viewer) {
    viewer.classList.toggle("drawing-mode", mode === "pen" || mode === "text");
  }

  document.querySelectorAll(".annot-btn[id^='annot-mode-']").forEach((btn) => {
    btn.classList.toggle("active", btn.id === `annot-mode-${mode}`);
  });
}

/**
 * Opens full-screen media & diagram inspection modal.
 * Supports both <img> and cloned <svg> elements visibly centered without collapsing.
 */
export function openDiagramModal(mediaElementOrHtml, title = "Media Inspector") {
  const modal = $("diagram-modal");
  const mediaLayer = $("diagram-media-layer");
  const titleEl = $("diagram-title");
  if (!modal || !mediaLayer) return;

  mediaLayer.innerHTML = "";
  currentRawData = "";

  if (typeof mediaElementOrHtml === "string") {
    const raw = mediaElementOrHtml.trim();
    if (raw.startsWith("<svg") || raw.includes("<svg")) {
      currentMediaType = "svg";
      currentMediaFilename = "jarvis-diagram.svg";
      currentRawData = raw;
      mediaLayer.innerHTML = raw;
      const svgEl = mediaLayer.querySelector("svg");
      if (svgEl) {
        if (!svgEl.getAttribute("viewBox")) {
          const w = svgEl.getAttribute("width") || "800";
          const h = svgEl.getAttribute("height") || "600";
          svgEl.setAttribute("viewBox", `0 0 ${parseInt(w, 10) || 800} ${parseInt(h, 10) || 600}`);
        }
        svgEl.setAttribute("preserveAspectRatio", "xMidYMid meet");
      }
    } else {
      currentMediaType = "image";
      currentMediaFilename = "jarvis-visual.png";
      currentRawData = raw;
      const img = document.createElement("img");
      img.src = raw;
      img.alt = title;
      mediaLayer.appendChild(img);
    }
  } else if (mediaElementOrHtml instanceof SVGElement) {
    currentMediaType = "svg";
    currentMediaFilename = "jarvis-diagram.svg";
    const clone = mediaElementOrHtml.cloneNode(true);
    if (!clone.getAttribute("viewBox")) {
      const rect = mediaElementOrHtml.getBoundingClientRect();
      clone.setAttribute("viewBox", `0 0 ${Math.max(rect.width, 300)} ${Math.max(rect.height, 200)}`);
    }
    clone.setAttribute("preserveAspectRatio", "xMidYMid meet");
    mediaLayer.appendChild(clone);
    currentRawData = clone.outerHTML || "";
  } else if (mediaElementOrHtml instanceof HTMLImageElement) {
    currentMediaType = "image";
    currentMediaFilename = "jarvis-visual.png";
    const clone = mediaElementOrHtml.cloneNode(true);
    mediaLayer.appendChild(clone);
    currentRawData = clone.src || "";
  } else if (mediaElementOrHtml instanceof HTMLElement) {
    const innerSvg = mediaElementOrHtml.querySelector("svg");
    const innerImg = mediaElementOrHtml.querySelector("img");
    if (innerSvg) {
      return openDiagramModal(innerSvg, title);
    } else if (innerImg) {
      return openDiagramModal(innerImg, title);
    }
  }

  if (titleEl) {
    titleEl.textContent = title || (currentMediaType === "svg" ? "Diagram Inspector" : "Visual Inspector");
  }

  resetDiagramView();
  setAnnotMode("pan");
  revealOverlay(modal);

  // Ensure canvas dimensions match media surface
  requestAnimationFrame(() => {
    syncCanvasSize();
  });
}

/**
 * Closes media modal.
 */
export function closeDiagramModal() {
  const modal = $("diagram-modal");
  if (!modal) return;
  animateClose(modal, {
    onClosed: () => {
      modal.classList.add("hidden");
      const mediaLayer = $("diagram-media-layer");
      if (mediaLayer) mediaLayer.innerHTML = "";
      currentRawData = "";
      resetDiagramView();
    }
  });
}

/**
 * Downloads the current media (or composited annotations).
 */
export function downloadCurrentMedia() {
  const canvas = $("diagram-annot-canvas");
  const hasAnnotations = undoStack.length > 1;

  if (hasAnnotations && canvas) {
    // Composite media + annotations onto download canvas
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;
    const ctx = exportCanvas.getContext("2d");

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      ctx.drawImage(img, 0, 0, exportCanvas.width, exportCanvas.height);
      ctx.drawImage(canvas, 0, 0);
      const link = document.createElement("a");
      link.download = `jarvis-annotated-${Date.now()}.png`;
      link.href = exportCanvas.toDataURL("image/png");
      link.click();
    };

    if (currentMediaType === "svg") {
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(currentRawData);
    } else {
      img.src = currentRawData;
    }
    return;
  }

  // Direct download
  const link = document.createElement("a");
  if (currentMediaType === "svg") {
    link.href = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(currentRawData);
    link.download = "jarvis-diagram.svg";
  } else {
    link.href = currentRawData;
    link.download = currentMediaFilename;
  }
  link.click();
}

/**
 * Copies the active media to clipboard.
 */
export async function copyCurrentMedia(btnEl) {
  if (currentMediaType === "svg" && currentRawData) {
    copyToClipboard(currentRawData, btnEl, "Copy SVG");
  } else if (currentMediaType === "image" && currentRawData) {
    try {
      const res = await fetch(currentRawData);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      if (btnEl) {
        btnEl.textContent = "Copied";
        setTimeout(() => { btnEl.textContent = "Copy"; }, 1500);
      }
    } catch {
      copyToClipboard(currentRawData, btnEl, "Copy URL");
    }
  }
}

/**
 * Binds all diagram lightbox controls, pan/zoom, mobile gestures, and auto-inspection hooks.
 */
export function initDiagramInspection() {
  const modal = $("diagram-modal");
  const viewer = $("diagram-viewer");
  const canvas = $("diagram-annot-canvas");
  const closeBtn = $("diagram-close-btn");
  const zoomInBtn = $("diagram-zoom-in-btn");
  const zoomOutBtn = $("diagram-zoom-out-btn");
  const resetBtn = $("diagram-reset-btn");
  const downloadBtn = $("diagram-download-btn");
  const copyBtn = $("diagram-copy-btn");
  const messagesContainer = $("messages-container");

  if (!modal || !viewer) return;

  if (closeBtn) closeBtn.addEventListener("click", closeDiagramModal);
  if (zoomInBtn) zoomInBtn.addEventListener("click", () => zoomDiagram(0.2));
  if (zoomOutBtn) zoomOutBtn.addEventListener("click", () => zoomDiagram(-0.2));
  if (resetBtn) resetBtn.addEventListener("click", resetDiagramView);
  if (downloadBtn) downloadBtn.addEventListener("click", downloadCurrentMedia);
  if (copyBtn) copyBtn.addEventListener("click", () => copyCurrentMedia(copyBtn));

  // Annotation Mode Switchers
  const panBtn = $("annot-mode-pan");
  const penBtn = $("annot-mode-pen");
  const textBtn = $("annot-mode-text");
  const undoBtn = $("annot-undo-btn");
  const redoBtn = $("annot-redo-btn");
  const clearBtn = $("annot-clear-btn");

  if (panBtn) panBtn.addEventListener("click", () => setAnnotMode("pan"));
  if (penBtn) penBtn.addEventListener("click", () => setAnnotMode("pen"));
  if (textBtn) textBtn.addEventListener("click", () => setAnnotMode("text"));
  if (undoBtn) undoBtn.addEventListener("click", undoAnnotation);
  if (redoBtn) redoBtn.addEventListener("click", redoAnnotation);
  if (clearBtn) clearBtn.addEventListener("click", clearAnnotations);

  // Color Swatches
  document.querySelectorAll(".annot-swatch").forEach((swatch) => {
    swatch.addEventListener("click", () => {
      document.querySelectorAll(".annot-swatch").forEach((s) => s.classList.remove("active"));
      swatch.classList.add("active");
      annotColor = swatch.dataset.color || "#ef4444";
      if (annotMode === "pan") setAnnotMode("pen");
    });
  });

  // Canvas Drawing & Annotation Events
  if (canvas) {
    const getCanvasPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (annotMode === "pan") return;
      const pos = getCanvasPos(e);

      if (annotMode === "pen") {
        isDrawing = true;
        lastDrawX = pos.x;
        lastDrawY = pos.y;
        const ctx = canvas.getContext("2d");
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 1.5, 0, Math.PI * 2);
        ctx.fillStyle = getActiveColorValue();
        ctx.fill();
      } else if (annotMode === "text") {
        const text = prompt("Annotation text:");
        if (text && text.trim()) {
          const ctx = canvas.getContext("2d");
          ctx.font = "bold 15px 'Inter', sans-serif";
          ctx.fillStyle = getActiveColorValue();
          ctx.shadowColor = "rgba(0,0,0,0.5)";
          ctx.shadowBlur = 4;
          ctx.fillText(text.trim(), pos.x, pos.y);
          ctx.shadowBlur = 0;
          saveAnnotSnapshot();
        }
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!isDrawing || annotMode !== "pen") return;
      const pos = getCanvasPos(e);
      const ctx = canvas.getContext("2d");
      ctx.beginPath();
      ctx.moveTo(lastDrawX, lastDrawY);
      ctx.lineTo(pos.x, pos.y);
      ctx.strokeStyle = getActiveColorValue();
      ctx.lineWidth = 2.8;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      lastDrawX = pos.x;
      lastDrawY = pos.y;
    });

    const stopDrawing = () => {
      if (isDrawing) {
        isDrawing = false;
        saveAnnotSnapshot();
      }
    };

    canvas.addEventListener("pointerup", stopDrawing);
    canvas.addEventListener("pointercancel", stopDrawing);
  }

  // Close on backdrop click (outside sheet)
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeDiagramModal();
  });

  // Keyboard navigation & tools
  window.addEventListener("keydown", (e) => {
    if (modal.classList.contains("hidden")) return;
    if (e.key === "Escape") {
      closeDiagramModal();
    } else if (e.key === "+" || e.key === "=") {
      zoomDiagram(0.2);
    } else if (e.key === "-") {
      zoomDiagram(-0.2);
    } else if (e.key === "0") {
      resetDiagramView();
    } else if ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (e.shiftKey) redoAnnotation();
      else undoAnnotation();
    } else if ((e.key === "y" || e.key === "Y") && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      redoAnnotation();
    } else if (e.key.toLowerCase() === "v") {
      setAnnotMode("pan");
    } else if (e.key.toLowerCase() === "p") {
      setAnnotMode("pen");
    } else if (e.key.toLowerCase() === "t") {
      setAnnotMode("text");
    }
  });

  // Wheel zoom inside viewer
  viewer.addEventListener("wheel", (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    zoomDiagram(delta);
  }, { passive: false });

  // Pointer Drag & Pan (when in Pan mode or holding middle-button)
  viewer.addEventListener("pointerdown", (e) => {
    if (annotMode !== "pan" && e.button !== 1 && !e.spaceKey) return;
    if (e.pointerType === "touch" && !e.isPrimary) return;
    isPanning = true;
    startPointerX = e.clientX - diagramPanX;
    startPointerY = e.clientY - diagramPanY;
    viewer.setPointerCapture(e.pointerId);
  });

  viewer.addEventListener("pointermove", (e) => {
    if (!isPanning) return;
    diagramPanX = e.clientX - startPointerX;
    diagramPanY = e.clientY - startPointerY;
    updateDiagramTransform();
  });

  const stopPan = (e) => {
    if (isPanning) {
      isPanning = false;
      try {
        viewer.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  viewer.addEventListener("pointerup", stopPan);
  viewer.addEventListener("pointercancel", stopPan);

  // Mobile Pinch-to-Zoom Touch Gestures
  viewer.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      isPanning = false;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      initialTouchDistance = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      initialPinchScale = diagramScale;
    }
  }, { passive: true });

  viewer.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && initialTouchDistance > 0) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const ratio = currentDist / initialTouchDistance;
      const newScale = Math.min(Math.max(initialPinchScale * ratio, 0.2), 6.0);
      diagramScale = Math.round(newScale * 100) / 100;
      updateDiagramTransform();
    }
  }, { passive: true });

  viewer.addEventListener("touchend", () => {
    initialTouchDistance = 0;
  });

  // Delegated click on any inline media (images, diagrams, SVGs)
  if (messagesContainer) {
    messagesContainer.addEventListener("click", (e) => {
      // Find media element clicked
      const mediaCard = e.target.closest(".media-card, .render-diagram-container, .chat-diagram-wrapper");
      if (mediaCard) {
        const svg = mediaCard.querySelector("svg");
        const img = mediaCard.querySelector("img");
        if (svg) {
          openDiagramModal(svg, "Diagram Inspector");
          return;
        }
        if (img) {
          openDiagramModal(img, "Visual Inspector");
          return;
        }
      }

      // Check if raw svg or img clicked inside a chat row
      if (e.target.tagName === "IMG" && !e.target.closest(".profile-avatar, .ai-avatar, .preview-thumb")) {
        openDiagramModal(e.target, "Visual Inspector");
      } else if (e.target.tagName === "svg" || e.target.closest("svg")) {
        const svg = e.target.tagName === "svg" ? e.target : e.target.closest("svg");
        const rect = svg.getBoundingClientRect();
        if (rect.width > 50 && rect.height > 50 && !svg.closest("button, .ai-avatar, .brand-emblem")) {
          openDiagramModal(svg, "Diagram Inspector");
        }
      }
    });

    const observer = new MutationObserver(() => {
      const messages = messagesContainer.querySelectorAll(".msg-row.ai, .assistant-message, .chat-message");
      messages.forEach((msg) => parseAndRenderInlineBriefings(msg));
    });
    observer.observe(messagesContainer, { childList: true, subtree: true });
  }
}

window.openDiagramModal = openDiagramModal;
window.closeDiagramModal = closeDiagramModal;
window.initDiagramInspection = initDiagramInspection;
window.undoAnnotation = undoAnnotation;
window.redoAnnotation = redoAnnotation;
window.clearAnnotations = clearAnnotations;
window.setAnnotMode = setAnnotMode;
window.downloadCurrentMedia = downloadCurrentMedia;


/* =============================================================================
   AUTO-INITIALIZE ALL BATCH 4 FEATURES ON LOAD
   ============================================================================= */
function initBatch4() {
  initHudCore();
  initWelcomeBriefing();
  initSyntaxHighlighting();
  initDiagramInspection();
  initVaultNotes();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initBatch4);
} else {
  initBatch4();
}
