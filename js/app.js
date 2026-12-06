import {
  DEFAULT_WORKER_URL,
  STORAGE_KEYS,
  state,
  uid,
  hasValidSession,
  deriveVaultKeyB64,
  loadLocalData
} from "./state.js";
import { extractFilePayload } from "./files.js";
import {
  $,
  applyAssistantIdentity,
  applyAccentTheme,
  updateOfflineQueueIndicator,
  copyToClipboard,
  applyTheme,
  openLeftSidebar,
  closeLeftSidebar,
  restoreSidebarCollapsedState,
  initCollapsedSidebarRail,
  syncBackdrop,
  openRightSidebar,
  closeRightSidebar,
  openCommandHubTab,
  closeSelectTextModal,
  closeConfirmToolModal,
  openServerModal,
  closeServerModal,
  saveServerSettings,
  pingTunnelEndpoint,
  updateWelcomeBriefing,
  openDiagnosticsModal,
  closeDiagnosticsModal,
  runSystemDiagnostics
} from "./ui.js";
import {
  registerSyncCallbacks,
  pullCloudWorkspace,
  scheduleCloudSync,
  pushCloudWorkspace,
  syncKvWorkspace,
  pushVaultDoc
} from "./sync.js";
import {
  updateCounts,
  renderSchedule,
  renderTodos,
  renderNotes,
  renderVault
} from "./workspace.js";
import { initSkillsManager, renderSkills } from "./skills.js";
import { indexVaultDocument, extractDocumentText } from "./vault.js";
import {
  setChatUnauthorizedHandler,
  getActiveConversation,
  createNewConversation,
  renderConversationList,
  renderActiveChat,
  autoResizeInput,
  updateSendButtonState,
  setPendingAttachment,
  addPendingImage,
  sendMessage,
  executeConfirmedTool,
  flushOfflinePromptQueue
} from "./chat.js";
import { initVoiceModule, testJarvisVoice } from "./voice.js";

function renderAllViews() {
  renderConversationList();
  renderActiveChat();
  renderSchedule();
  renderTodos();
  renderNotes();
  renderVault();
  renderSkills();
  updateCounts();
  if (typeof updateWelcomeBriefing === "function") updateWelcomeBriefing();
}

function signOutWithReason(reason = "") {
  state.sessionToken = "";
  state.sessionExpiresAt = 0;
  state.vaultKeyB64 = "";
  localStorage.removeItem(STORAGE_KEYS.sessionToken);
  localStorage.removeItem(STORAGE_KEYS.sessionExpiresAt);
  localStorage.removeItem(STORAGE_KEYS.vaultKeyB64);
  $("app-screen").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  $("passcode-input").value = "";
  $("login-error").textContent = reason;
}

function enterWorkspace() {
  $("login-screen").classList.add("hidden");
  $("app-screen").classList.remove("hidden");
  restoreSidebarCollapsedState();
  renderAllViews();
  runSystemDiagnostics({ probe: false, openModal: false });
}

async function handleIncomingFile(file) {
  if (!file) return;
  const mime = String(file.type || "").toLowerCase();
  const lowerName = String(file.name || "").toLowerCase();
  const isImage =
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/webp" ||
    /\.(png|jpe?g|webp)$/.test(lowerName);
  try {
    if (isImage) {
      await addPendingImage(file);
      return;
    }
    $("preview-name").textContent = `Processing ${file.name}...`;
    $("attachment-preview").classList.remove("hidden");
    const payload = await extractFilePayload(file);
    setPendingAttachment(payload);
  } catch (err) {
    setPendingAttachment(null);
    if (err.message === "UNAUTHORIZED") {
      signOutWithReason("Session expired. Please sign in again.");
      return;
    }
    alert("Could not process file: " + (err.message || err));
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  registerSyncCallbacks({
    onRenderAll: renderAllViews,
    onCountsUpdated: updateCounts,
    onUnauthorized: signOutWithReason
  });
  setChatUnauthorizedHandler(signOutWithReason);

  loadLocalData();
  if (Array.isArray(state.vault) && state.vault.length) {
    state.vault = state.vault.map((doc) =>
      doc && doc.content && (!Array.isArray(doc.chunks) || !doc.chunks.length)
        ? indexVaultDocument({ id: doc.id || uid(), name: doc.name, content: doc.content })
        : doc
    );
  }
  applyAssistantIdentity();
  applyAccentTheme(state.accentTheme);
  applyTheme(state.theme);
  updateOfflineQueueIndicator();
  initVoiceModule();
  initSkillsManager();

  window.addEventListener("online", () => {
    flushOfflinePromptQueue();
  });
  $("offline-queue-btn")?.addEventListener("click", () => {
    flushOfflinePromptQueue();
  });
  document.querySelectorAll(".accent-swatch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyAccentTheme(btn.dataset.accent);
    });
  });

  if (hasValidSession()) {
    enterWorkspace();
    const syncResult = await pullCloudWorkspace();
    if (syncResult === "unauthorized") {
      signOutWithReason("Session expired. Please sign in with your passcode.");
    } else if (navigator.onLine && state.offlineQueue.length > 0) {
      flushOfflinePromptQueue();
    }
  } else {
    signOutWithReason("");
  }

  /* Login via /auth -> HMAC session token + PBKDF2 AES-GCM key */
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const passcode = $("passcode-input").value.trim();
    if (!passcode) return;
    $("login-error").textContent = "";
    $("login-btn").disabled = true;

    try {
      const base = state.apiUrl.replace(/\/+$/, "");
      const authRes = await fetch(`${base}/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode })
      });

      const authData = await authRes.json().catch(() => ({}));
      if (authRes.status === 429) {
        throw new Error(authData.error || "Too many failed attempts. Wait 60 seconds.");
      }
      if (!authRes.ok || !authData.token) {
        throw new Error(authData.error || "Access denied: wrong passcode.");
      }

      const derivedKey = await deriveVaultKeyB64(passcode);
      state.sessionToken = authData.token;
      state.sessionExpiresAt = authData.expiresAt || Date.now() + 24 * 60 * 60 * 1000;
      state.vaultKeyB64 = derivedKey;

      localStorage.setItem(STORAGE_KEYS.sessionToken, state.sessionToken);
      localStorage.setItem(STORAGE_KEYS.sessionExpiresAt, String(state.sessionExpiresAt));
      localStorage.setItem(STORAGE_KEYS.vaultKeyB64, state.vaultKeyB64);

      const syncResult = await pullCloudWorkspace();
      if (syncResult === "unauthorized") {
        throw new Error("Vault unlock failed. Please verify your passcode.");
      }

      enterWorkspace();
      await pushCloudWorkspace();
    } catch (err) {
      $("login-error").textContent = err.message || "Authentication failed";
    } finally {
      $("login-btn").disabled = false;
    }
  });

  $("logout-btn").addEventListener("click", () => signOutWithReason(""));
  $("sync-now-btn")?.addEventListener("click", () => pullCloudWorkspace());
  $("sync-now-modal-btn")?.addEventListener("click", async () => {
    const passInput = $("sync-passphrase-input");
    if (passInput) {
      state.syncPassphrase = passInput.value.trim();
      localStorage.setItem(STORAGE_KEYS.syncPassphrase, state.syncPassphrase);
    }
    await syncKvWorkspace({ render: true });
  });

  /* System Diagnostics Modal */
  $("sidebar-emblem-btn")?.addEventListener("click", openDiagnosticsModal);
  $("diagnostics-close-btn")?.addEventListener("click", closeDiagnosticsModal);
  $("diagnostics-x-btn")?.addEventListener("click", closeDiagnosticsModal);
  $("diagnostics-refresh-btn")?.addEventListener("click", () =>
    runSystemDiagnostics({ probe: true, openModal: true })
  );
  $("diagnostics-modal")?.addEventListener("click", (e) => {
    if (e.target === $("diagnostics-modal")) closeDiagnosticsModal();
  });

  /* Destructive Tool Confirmation Modal */
  $("confirm-tool-cancel-btn").addEventListener("click", () => {
    closeConfirmToolModal();
    const conv = getActiveConversation();
    if (conv) {
      conv.messages.push({
        id: uid(),
        role: "ai",
        text: "Action cancelled, sir. No workspace items were modified or removed."
      });
      scheduleCloudSync();
      renderActiveChat();
    }
  });
  $("confirm-tool-approve-btn").addEventListener("click", executeConfirmedTool);

  /* Theme & Server Modals */
  $("theme-toggle-btn").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  $("open-server-btn").addEventListener("click", openServerModal);
  $("open-server-from-login").addEventListener("click", openServerModal);
  $("server-close-btn").addEventListener("click", closeServerModal);
  $("server-x-btn")?.addEventListener("click", closeServerModal);
  $("server-modal")?.addEventListener("click", (e) => {
    if (e.target === $("server-modal")) closeServerModal();
  });
  $("server-save-btn").addEventListener("click", saveServerSettings);
  $("tunnel-ping-btn")?.addEventListener("click", pingTunnelEndpoint);
  $("test-voice-btn")?.addEventListener("click", () => {
    testJarvisVoice($("voice-select")?.value ?? state.voiceUri);
  });

  /* Select Text Sheet */
  $("select-close-btn").addEventListener("click", closeSelectTextModal);
  $("select-modal").addEventListener("click", (e) => {
    if (e.target === $("select-modal")) closeSelectTextModal();
  });
  $("select-copy-all-btn").addEventListener("click", () => {
    copyToClipboard($("select-sheet-body").textContent, $("select-copy-all-btn"), "Copy all");
  });

  /* Sidebars, Collapsed Rail & Left Nav */
  initCollapsedSidebarRail();
  $("mobile-drawer-btn")?.addEventListener("click", () => openLeftSidebar({ persist: false }));
  $("collapse-left-btn")?.addEventListener("click", () => closeLeftSidebar());
  $("rail-toggle-btn")?.addEventListener("click", () => {
    if ($("left-sidebar").classList.contains("collapsed")) openLeftSidebar();
    else closeLeftSidebar();
  });
  $("rail-new-chat-btn")?.addEventListener("click", () => createNewConversation());
  $("rail-search-btn")?.addEventListener("click", () => {
    openLeftSidebar();
    requestAnimationFrame(() => {
      const searchInput = $("conv-search") || $("chat-search");
      if (searchInput) {
        searchInput.focus();
        searchInput.select?.();
      }
    });
  });
  $("rail-theme-btn")?.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });
  $("rail-settings-btn")?.addEventListener("click", openServerModal);

  let wasMobileViewport = window.innerWidth <= 768;
  window.addEventListener("resize", () => {
    const isMobileViewport = window.innerWidth <= 768;
    if (isMobileViewport !== wasMobileViewport) {
      wasMobileViewport = isMobileViewport;
      restoreSidebarCollapsedState();
    } else {
      syncBackdrop();
    }
  });

  $("toggle-right-btn")?.addEventListener("click", () => {
    if ($("right-sidebar").classList.contains("collapsed")) openRightSidebar();
    else closeRightSidebar();
  });
  $("close-right-btn").addEventListener("click", closeRightSidebar);
  $("drawer-backdrop").addEventListener("click", () => {
    closeLeftSidebar({ persist: false });
    closeRightSidebar();
  });

  document.querySelectorAll(".nav-link-btn[data-hub-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openCommandHubTab(btn.dataset.hubTab));
  });

  /* Chats & Search */
  $("new-chat-btn").addEventListener("click", () => {
    createNewConversation();
    if (window.innerWidth <= 768) closeLeftSidebar({ persist: false });
  });
  $("conv-search").addEventListener("input", renderConversationList);

  /* Welcome Chips */
  document.querySelectorAll(".prompt-chip").forEach((chip) => {
    chip.addEventListener("click", () => sendMessage(chip.dataset.prompt));
  });

  /* Composer */
  const promptInput = $("prompt-input");
  promptInput.addEventListener("input", () => {
    autoResizeInput();
    updateSendButtonState();
  });
  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  promptInput.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          handleIncomingFile(file);
          return;
        }
      }
    }
  });

  $("send-btn").addEventListener("click", () => sendMessage());
  $("attach-btn").addEventListener("click", () => $("file-input").click());
  $("file-input").addEventListener("change", (e) => {
    if (e.target.files?.[0]) handleIncomingFile(e.target.files[0]);
    e.target.value = "";
  });
  $("remove-attach-btn").addEventListener("click", () => setPendingAttachment(null));

  /* Global Drag & Drop */
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    $("drop-overlay").classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $("drop-overlay").classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    $("drop-overlay").classList.add("hidden");
    if (e.dataTransfer?.files?.[0]) handleIncomingFile(e.dataTransfer.files[0]);
  });

  /* Workspace Inspector Tabs & Forms */
  document.querySelectorAll(".hub-tab").forEach((tab) => {
    tab.addEventListener("click", () => openCommandHubTab(tab.dataset.tab));
  });

  $("sched-form").addEventListener("submit", (e) => {
    e.preventDefault();
    state.schedule.unshift({
      id: uid(),
      title: $("sched-title").value.trim(),
      date: new Date().toISOString().slice(0, 10),
      time: $("sched-time").value.trim(),
      category: $("sched-tag").value,
      done: false,
      completedBy: null,
      updatedAt: Date.now()
    });
    $("sched-title").value = "";
    $("sched-time").value = "";
    scheduleCloudSync();
    renderSchedule();
  });

  $("todo-form").addEventListener("submit", (e) => {
    e.preventDefault();
    state.todos.unshift({
      id: uid(),
      text: $("todo-text").value.trim(),
      priority: $("todo-priority").value,
      done: false,
      completedBy: null,
      updatedAt: Date.now()
    });
    $("todo-text").value = "";
    scheduleCloudSync();
    renderTodos();
  });

  $("note-form").addEventListener("submit", (e) => {
    e.preventDefault();
    state.notes.unshift({
      id: uid(),
      title: $("note-title").value.trim(),
      content: $("note-body").value.trim(),
      tag: "Engineering",
      updatedAt: Date.now()
    });
    $("note-title").value = "";
    $("note-body").value = "";
    scheduleCloudSync();
    renderNotes();
  });

  $("vault-drop-zone").addEventListener("click", () => $("vault-file-input").click());
  $("vault-file-input").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    const dropZoneLabel = $("vault-drop-zone")?.querySelector("strong");
    const originalLabel = dropZoneLabel?.textContent || "";
    for (const f of files) {
      try {
        const textBody = await extractDocumentText(f, (progress) => {
          if (dropZoneLabel) dropZoneLabel.textContent = progress;
        });
        if (textBody) {
          const indexedDoc = indexVaultDocument({
            id: uid(),
            name: f.name,
            content: textBody
          });
          state.vault.unshift(indexedDoc);
          pushVaultDoc(indexedDoc);
        }
      } catch (err) {
        alert(`Failed to index ${f.name}: ${err.message}`);
      }
    }
    if (dropZoneLabel) dropZoneLabel.textContent = originalLabel;
    e.target.value = "";
    scheduleCloudSync();
    renderVault();
  });
});
