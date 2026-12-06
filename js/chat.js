import {
  ASSISTANT_NAME,
  DEFAULT_LOCAL_OLLAMA_MODEL,
  MAX_FILE_CHARS,
  state,
  getAuthHeaders,
  uid,
  persistOfflineQueue,
  sanitizeLocalOllamaUrl
} from "./state.js";
import { escapeHtml, renderMarkdown, typesetMath, highlightCodeBlocks } from "./markdown.js";
import {
  $,
  copyToClipboard,
  closeLeftSidebar,
  openSelectTextModal,
  openThinkingSteps,
  openSourceDetails,
  openConfirmToolModal,
  closeConfirmToolModal,
  setHudState,
  setHudVoiceLevel,
  updateOfflineQueueIndicator
} from "./ui.js";
import { speakText, unlockSpeechSynthesis } from "./voice.js";
import { getEnabledSkillsForPayload, renderSkills } from "./skills.js";
import { retrieveVaultMemoryContext } from "./vault.js";
import {
  saveLocalSnapshot,
  scheduleCloudSync,
  uploadMediaAsset,
  fetchMediaAsset,
  resolveMediaDataUrl
} from "./sync.js";
import { renderSchedule, renderTodos, renderNotes, renderCalendar } from "./workspace.js";

let unauthorizedHandler = null;

export function setChatUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

function isMobileDevice() {
  return (
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "")
  );
}

function isLoopbackOllamaUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

function shouldUseLocalOllama(url) {
  const clean = sanitizeLocalOllamaUrl(url);
  if (!clean) return false;
  if (isMobileDevice() && isLoopbackOllamaUrl(clean)) return false;
  return true;
}

export function getActiveConversation() {
  return state.conversations.find((c) => c.id === state.activeConvId) || null;
}

export function createNewConversation(initialTitle = "New chat") {
  const conv = {
    id: uid(),
    title: initialTitle,
    hasSmartTitle: false,
    updatedAt: Date.now(),
    messages: []
  };
  state.conversations.unshift(conv);
  state.activeConvId = conv.id;
  scheduleCloudSync();
  renderConversationList();
  renderActiveChat();
  return conv;
}

function isWakeOnlyPrompt(text) {
  const clean = String(text || "").trim();
  if (!clean || clean.length > 45) return false;
  return !/report|brief|schedule|task|todo|note|done|finish|complet|submit|mark|check|add|remov|delet|updat|overwrit|edit|calculat|solve|search|http|who am i|identify|diagram|erd|quiz|remember|time|date|day|today|status|update|next|pending|class|deadline|exam|project|plan|remind|memory|fact|know|help with|explain|write|code|debug|news|headline|latest|current|weather|forecast|image|picture|photo|illustration|drawing|sketch|paint|draw|skill/i.test(
    clean
  );
}

function startInlineConversationRename(conv, item, meta, titleEl) {
  if (item.dataset.editing === "true") return;
  item.dataset.editing = "true";

  const currentTitle = conv.title || "New chat";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "conv-rename-input";
  input.value = currentTitle;
  input.maxLength = 80;
  input.setAttribute("aria-label", "Rename chat");

  let finished = false;
  const finishRename = (shouldSave) => {
    if (finished) return;
    finished = true;
    delete item.dataset.editing;
    if (shouldSave) {
      const nextTitle = input.value.trim();
      if (nextTitle && nextTitle !== conv.title) {
        conv.title = nextTitle;
        conv.hasSmartTitle = true;
        conv.updatedAt = Date.now();
        scheduleCloudSync();
      }
    }
    renderConversationList();
  };

  ["click", "dblclick", "pointerdown", "touchstart"].forEach((evtName) => {
    input.addEventListener(evtName, (e) => e.stopPropagation());
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finishRename(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finishRename(false);
    }
  });
  input.addEventListener("blur", () => finishRename(true));

  meta.replaceChild(input, titleEl);
  input.focus();
  input.select();
}

export function renderConversationList() {
  const query = $("conv-search").value.trim().toLowerCase();
  const listEl = $("conversation-list");
  listEl.innerHTML = "";

  const filtered = state.conversations.filter((c) =>
    (c.title || "New chat").toLowerCase().includes(query)
  );

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-hint">No chats yet</div>`;
    return;
  }

  filtered.forEach((conv) => {
    const item = document.createElement("div");
    item.className = "conv-item" + (conv.id === state.activeConvId ? " active" : "");

    const meta = document.createElement("div");
    meta.className = "conv-meta";
    const title = document.createElement("div");
    title.className = "conv-title";
    title.textContent = conv.title || "New chat";
    meta.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "conv-actions";

    const renameBtn = document.createElement("button");
    renameBtn.className = "conv-rename-btn";
    renameBtn.type = "button";
    renameBtn.title = "Rename chat";
    renameBtn.setAttribute("aria-label", "Rename chat");
    renameBtn.innerHTML =
      `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M12 20h9"></path>` +
        `<path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path>` +
      `</svg>`;
    renameBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      startInlineConversationRename(conv, item, meta, title);
    });

    const delBtn = document.createElement("button");
    delBtn.className = "conv-del-btn";
    delBtn.type = "button";
    delBtn.title = "Delete chat";
    delBtn.setAttribute("aria-label", "Delete chat");
    delBtn.innerHTML = "&times;";
    delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.conversations = state.conversations.filter((c) => c.id !== conv.id);
      if (state.activeConvId === conv.id) {
        state.activeConvId = state.conversations[0]?.id || "";
      }
      scheduleCloudSync();
      renderConversationList();
      renderActiveChat();
    });

    actions.appendChild(renameBtn);
    actions.appendChild(delBtn);

    meta.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      startInlineConversationRename(conv, item, meta, title);
    });

    let longPressTimer = null;
    let longPressTriggered = false;
    let pressStartX = 0;
    let pressStartY = 0;

    const clearLongPress = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    item.addEventListener("pointerdown", (e) => {
      if (item.dataset.editing === "true") return;
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest(".conv-actions")) return;
      longPressTriggered = false;
      pressStartX = e.clientX;
      pressStartY = e.clientY;
      clearLongPress();
      longPressTimer = setTimeout(() => {
        longPressTriggered = true;
        longPressTimer = null;
        startInlineConversationRename(conv, item, meta, title);
      }, 500);
    });

    item.addEventListener("pointermove", (e) => {
      if (!longPressTimer) return;
      if (Math.hypot(e.clientX - pressStartX, e.clientY - pressStartY) > 10) {
        clearLongPress();
      }
    });

    item.addEventListener("pointerup", clearLongPress);
    item.addEventListener("pointercancel", clearLongPress);
    item.addEventListener("pointerleave", clearLongPress);
    item.addEventListener("contextmenu", (e) => {
      if (longPressTriggered || e.pointerType === "touch") {
        e.preventDefault();
      }
    });

    item.addEventListener("click", () => {
      if (item.dataset.editing === "true") return;
      if (longPressTriggered) {
        longPressTriggered = false;
        return;
      }
      state.activeConvId = conv.id;
      saveLocalSnapshot();
      renderConversationList();
      renderActiveChat();
      if (window.innerWidth <= 768) closeLeftSidebar({ persist: false });
    });

    item.appendChild(meta);
    item.appendChild(actions);
    listEl.appendChild(item);
  });
}

function formatProviderBadgeText(meta) {
  if (!meta) return "";
  if (meta.localOffline) {
    return "Local Device (Offline)";
  }
  if (!meta.provider && !meta.rerouted && !meta.readOnlyFallback && !meta.fallbackError) return "";
  const raw = String(meta.provider || "").trim();
  const shortModel = raw ? raw.split("/").pop() : "fallback";
  let base = "";
  if (meta.rerouted || meta.readOnlyFallback) {
    base = `Read-Only Fallback (${shortModel})`;
  } else if (raw) {
    base = shortModel;
  }
  if (meta.fallbackError) {
    const errPart = `Fallback failed (${meta.fallbackError})`;
    return base ? `${base} • ${errPart}` : errPart;
  }
  return base;
}

function renderProviderPill(headEl, meta) {
  if (!headEl) return;
  const existing = headEl.querySelector(".ai-telemetry-pill");
  if (existing) existing.remove();
  const label = formatProviderBadgeText(meta);
  if (!label) return;
  const pill = document.createElement("span");
  const modeClass = meta?.localOffline
    ? " local-offline"
    : meta?.rerouted || meta?.readOnlyFallback
    ? " rerouted"
    : "";
  pill.className = `ai-telemetry-pill${modeClass}`;
  pill.textContent = label;
  pill.title = meta?.provider ? `Provider: ${meta.provider}` : label;
  headEl.appendChild(pill);
}

function applyAssistantMeta(msg, meta) {
  if (!msg || !meta || typeof meta !== "object") return;
  if (meta.agent !== undefined) msg.agent = meta.agent;
  if (meta.agentLabel !== undefined) msg.agentLabel = meta.agentLabel;
  if (Array.isArray(meta.thinkingSteps)) msg.thinkingSteps = meta.thinkingSteps;
}

function getSourceSiteName(citation = {}) {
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

function stripVerifiedSourcesList(text) {
  const out = String(text || "");
  const re =
    /(?:\n[ \t]*){0,2}(?:#{1,6}[ \t]*)?(?:\*\*)?Verified Sources(?:\*\*)?[ \t]*:?[ \t]*\n(?:[ \t]*(?:[-*•]|\d+[.)])[ \t]+[^\n]*(?:\n|$))+/i;
  return out.replace(re, "\n").trimEnd();
}

function decorateInlineSourcePills(contentEl, citations) {
  if (!contentEl) return;
  const valid = (Array.isArray(citations) ? citations : []).filter(
    (c) => c && typeof c.url === "string" && /^https?:\/\//i.test(c.url)
  );
  if (!valid.length) return;

  const markerRe = /\[(?:Source[ \t]*)?(\d+(?:[ \t]*[,;][ \t]*\d+)*)\]/gi;
  const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || parent.closest("pre, code, a, button")) continue;
    if (/\[(?:Source[ \t]*)?\d+(?:[ \t]*[,;][ \t]*\d+)*\]/i.test(node.nodeValue || "")) {
      textNodes.push(node);
    }
  }

  textNodes.forEach((textNode) => {
    const parts = String(textNode.nodeValue || "").split(
      /(\[(?:Source[ \t]*)?\d+(?:[ \t]*[,;][ \t]*\d+)*\])/gi
    );
    if (parts.length <= 1) return;
    const frag = document.createDocumentFragment();
    parts.forEach((part) => {
      if (markerRe.test(part)) {
        markerRe.lastIndex = 0;
        const nums = (part.match(/\d+/g) || []).map((n) => Number(n));
        if (!nums.length) {
          frag.appendChild(document.createTextNode(part));
          return;
        }
        nums.forEach((srcNum, i) => {
          const citation = valid[srcNum - 1];
          if (!citation) {
            if (i === 0) frag.appendChild(document.createTextNode(part));
            return;
          }
          if (i > 0) frag.appendChild(document.createTextNode(" "));
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "inline-source-pill";
          btn.textContent = getSourceSiteName(citation);
          btn.dataset.sourceIdx = String(srcNum);
          btn.title = citation.title || citation.source || getSourceSiteName(citation);
          btn.addEventListener("click", () => openSourceDetails(citation, srcNum));
          frag.appendChild(btn);
        });
      } else if (part) {
        frag.appendChild(document.createTextNode(part));
      }
    });
    textNode.parentNode.replaceChild(frag, textNode);
  });
}

function buildCitationsElement(citations, msgId = "") {
  const valid = (Array.isArray(citations) ? citations : []).filter(
    (c) => c && typeof c.url === "string" && /^https?:\/\//i.test(c.url)
  );
  if (!valid.length) return null;

  const drawer = document.createElement("details");
  drawer.className = "verified-sources-drawer";
  if (msgId) drawer.id = `sources-drawer-${msgId}`;

  const summary = document.createElement("summary");
  summary.className = "verified-sources-summary";
  summary.innerHTML =
    `<span class="verified-sources-title">Verified Sources</span>` +
    `<span class="verified-sources-count">${valid.length}</span>`;
  drawer.appendChild(summary);

  const list = document.createElement("div");
  list.className = "verified-sources-list";

  valid.forEach((c, idx) => {
    const srcNum = idx + 1;
    const item = document.createElement("a");
    item.className = "verified-source-item";
    item.dataset.sourceIdx = String(srcNum);
    item.href = c.url;
    item.target = "_blank";
    item.rel = "noopener noreferrer";
    item.addEventListener("click", (e) => {
      e.preventDefault();
      openSourceDetails(c, srcNum);
    });

    const badge = document.createElement("span");
    badge.className = "verified-source-num";
    badge.textContent = `[${srcNum}]`;

    const body = document.createElement("span");
    body.className = "verified-source-meta";
    const siteName = getSourceSiteName(c);
    const label = c.title || c.source || "Verified Source";
    const sourceHost = siteName && label && siteName !== label ? `${siteName} • ` : "";
    const timeSuffix = c.publishedAt ? ` • ${c.publishedAt}` : "";
    body.textContent = `${sourceHost}${label}${timeSuffix}`;
    item.title = c.url;

    item.appendChild(badge);
    item.appendChild(body);
    list.appendChild(item);
  });

  drawer.appendChild(list);
  return drawer;
}

function buildAiMessageElement(msg) {
  const row = document.createElement("div");
  row.className = "msg-row ai";
  row.dataset.msgId = msg.id;

  const head = document.createElement("div");
  head.className = "ai-msg-head";
  head.innerHTML =
    `<div class="ai-avatar">` +
      `<svg class="jarvis-star-icon" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
        `<defs>` +
          `<linearGradient id="j-silver-bright" x1="8" y1="4" x2="36" y2="42" gradientUnits="userSpaceOnUse">` +
            `<stop offset="0%" stop-color="#ffffff"/>` +
            `<stop offset="55%" stop-color="#e2e8f0"/>` +
            `<stop offset="100%" stop-color="#94a3b8"/>` +
          `</linearGradient>` +
          `<linearGradient id="j-silver-mid" x1="12" y1="10" x2="40" y2="44" gradientUnits="userSpaceOnUse">` +
            `<stop offset="0%" stop-color="#cbd5e1"/>` +
            `<stop offset="100%" stop-color="#64748b"/>` +
          `</linearGradient>` +
          `<linearGradient id="j-silver-dark" x1="20" y1="18" x2="34" y2="46" gradientUnits="userSpaceOnUse">` +
            `<stop offset="0%" stop-color="#64748b"/>` +
            `<stop offset="100%" stop-color="#1e293b"/>` +
          `</linearGradient>` +
        `</defs>` +
        `<polygon points="24,2 24,21 20.8,17.8" fill="url(#j-silver-bright)"/>` +
        `<polygon points="24,2 27.2,17.8 24,21" fill="url(#j-silver-mid)"/>` +
        `<polygon points="45,21 24,21 27.2,17.8" fill="url(#j-silver-bright)"/>` +
        `<polygon points="45,21 27.2,24.5 24,21" fill="url(#j-silver-dark)"/>` +
        `<polygon points="24,46 20.8,24.5 24,21" fill="url(#j-silver-mid)"/>` +
        `<polygon points="24,46 24,21 27.2,24.5" fill="url(#j-silver-dark)"/>` +
        `<polygon points="3,21 20.8,17.8 24,21" fill="#ffffff"/>` +
        `<polygon points="3,21 24,21 20.8,24.5" fill="url(#j-silver-mid)"/>` +
        `<polygon points="24,2 27.2,17.8 45,21 27.2,24.5 24,46 20.8,24.5 3,21 20.8,17.8"` +
                 ` stroke="#e2e8f0" stroke-opacity="0.45" stroke-width="0.6" stroke-linejoin="miter"/>` +
      `</svg>` +
    `</div>` +
    `<span class="ai-msg-head-name">${escapeHtml(state.assistantName || ASSISTANT_NAME)}</span>`;
  renderProviderPill(head, msg.meta);

  const content = document.createElement("div");
  content.className = "ai-content";

  if (msg.pending) {
    content.innerHTML = `<div class="thinking-wrap"><span></span><span></span><span></span></div>`;
    row.appendChild(head);
    row.appendChild(content);
    return row;
  }

  const sources = Array.isArray(msg.sources) && msg.sources.length ? msg.sources : msg.citations;
  const hasSources = Array.isArray(sources) && sources.length > 0;
  const rawDisplayText = stripRiposteTags(msg.text || "");
  const displayText = hasSources ? stripVerifiedSourcesList(rawDisplayText) : rawDisplayText;
  const { html, codeBlocks } = renderMarkdown(displayText);
  content.innerHTML = html;
  decorateInlineSourcePills(content, sources);
  typesetMath(content);
  highlightCodeBlocks(content);

  content.querySelectorAll(".code-wrapper").forEach((wrap) => {
    const idx = Number(wrap.dataset.codeIdx);
    const btn = wrap.querySelector(".copy-code-btn");
    if (btn && codeBlocks[idx]) {
      btn.addEventListener("click", () => copyToClipboard(codeBlocks[idx].code, btn, "Copy"));
    }
  });

  row.appendChild(head);
  row.appendChild(content);

  const citationsEl = buildCitationsElement(sources, msg.id);
  if (citationsEl) {
    row.appendChild(citationsEl);
  }

  if (Array.isArray(msg.pythonExecutions) && msg.pythonExecutions.length) {
    msg.pythonExecutions.forEach((exec) => {
      const pyCard = document.createElement("div");
      pyCard.className = "python-exec-card";

      const pyHead = document.createElement("div");
      pyHead.className = "python-exec-head";
      const statusCls = exec.ok ? "ok" : "err";
      const statusTxt = exec.ok ? "Executed" : "Error";
      const runtimeTxt = exec.runtimeMs ? `${exec.runtimeMs}ms` : "";
      pyHead.innerHTML =
        `<div class="python-exec-title-group">` +
          `<span class="python-exec-badge">Python Sandbox</span>` +
          `<span class="python-exec-status ${statusCls}">${statusTxt}</span>` +
          (runtimeTxt ? `<span class="python-exec-runtime">${escapeHtml(runtimeTxt)}</span>` : "") +
        `</div>` +
        `<button class="mini-btn python-copy-btn" type="button">Copy</button>`;

      pyHead.querySelector(".python-copy-btn").addEventListener("click", (e) => {
        copyToClipboard(exec.code || "", e.target, "Copy");
      });
      pyCard.appendChild(pyHead);

      if (exec.description) {
        const descEl = document.createElement("div");
        descEl.className = "python-exec-desc";
        descEl.textContent = exec.description;
        pyCard.appendChild(descEl);
      }

      const details = document.createElement("details");
      details.className = "python-code-details";
      details.innerHTML =
        `<summary class="python-code-summary">View Python source</summary>` +
        `<pre class="python-code-pre"><code>${escapeHtml(exec.code || "")}</code></pre>`;
      pyCard.appendChild(details);

      if (exec.stdout || exec.stderr || exec.error) {
        const consoleEl = document.createElement("div");
        consoleEl.className = "python-console";
        if (exec.stdout) {
          const outPre = document.createElement("pre");
          outPre.className = "python-console-stdout";
          outPre.textContent = exec.stdout;
          consoleEl.appendChild(outPre);
        }
        if (exec.stderr || exec.error) {
          const errPre = document.createElement("pre");
          errPre.className = "python-console-stderr";
          errPre.textContent = [exec.error, exec.stderr].filter(Boolean).join("\n");
          consoleEl.appendChild(errPre);
        }
        pyCard.appendChild(consoleEl);
      }

      row.appendChild(pyCard);
    });
  }

  if (msg.generatedImage) {
    const media = document.createElement("div");
    media.className = "media-card media-inspectable";
    media.title = "Click to inspect full screen";
    media.innerHTML = `<img src="${msg.generatedImage}" alt="Generated visual" />`;
    row.appendChild(media);
  } else if (msg.generatedImageMediaId) {
    const media = document.createElement("div");
    media.className = "media-card media-inspectable";
    media.title = "Click to inspect full screen";
    media.innerHTML = `<div class="media-loading-placeholder">Loading visual...</div>`;
    row.appendChild(media);
    fetchMediaAsset(msg.generatedImageMediaId).then((asset) => {
      if (asset?.dataUrl) {
        msg.generatedImage = asset.dataUrl;
        media.innerHTML = `<img src="${asset.dataUrl}" alt="${escapeHtml(asset.name || "Generated visual")}" />`;
      } else {
        media.innerHTML = `<div class="media-loading-placeholder">Visual unavailable</div>`;
      }
    });
  } else if (msg.generatedSvg) {
    const media = document.createElement("div");
    media.className = "media-card media-inspectable";
    media.title = "Click to inspect full screen";
    media.innerHTML = `${msg.generatedSvg}`;
    row.appendChild(media);
  } else if (msg.generatedSvgMediaId) {
    const media = document.createElement("div");
    media.className = "media-card media-inspectable";
    media.title = "Click to inspect full screen";
    media.innerHTML = `<div class="media-loading-placeholder">Loading diagram...</div>`;
    row.appendChild(media);
    fetchMediaAsset(msg.generatedSvgMediaId).then((asset) => {
      if (asset?.svg) {
        msg.generatedSvg = asset.svg;
        media.innerHTML = `${asset.svg}`;
      } else {
        media.innerHTML = `<div class="media-loading-placeholder">Diagram unavailable</div>`;
      }
    });
  }

  const toolbar = document.createElement("div");
  toolbar.className = "msg-toolbar";

  const copyBtn = document.createElement("button");
  copyBtn.className = "msg-action-btn";
  copyBtn.type = "button";
  copyBtn.textContent = "Copy";
  copyBtn.addEventListener("click", () => copyToClipboard(displayText, copyBtn, "Copy"));

  const selectBtn = document.createElement("button");
  selectBtn.className = "msg-action-btn";
  selectBtn.type = "button";
  selectBtn.textContent = "Select text";
  selectBtn.addEventListener("click", () => openSelectTextModal(displayText));

  const noteBtn = document.createElement("button");
  noteBtn.className = "msg-action-btn";
  noteBtn.type = "button";
  noteBtn.textContent = "Save to Notes";
  noteBtn.addEventListener("click", () => {
    const snippetTitle =
      displayText.split("\n")[0].replace(/[#*`$]/g, "").trim().slice(0, 48) ||
      `${state.assistantName || ASSISTANT_NAME} Note`;
    state.notes.unshift({
      id: uid(),
      title: snippetTitle,
      content: displayText,
      tag: "Engineering",
      updatedAt: new Date().toLocaleDateString()
    });
    scheduleCloudSync();
    renderNotes();
    noteBtn.textContent = "Saved";
    setTimeout(() => {
      noteBtn.textContent = "Save to Notes";
    }, 1500);
  });

  const stepsBtn = document.createElement("button");
  stepsBtn.className = "msg-action-btn thinking-steps-btn";
  stepsBtn.type = "button";
  stepsBtn.textContent = "Thinking steps";
  stepsBtn.addEventListener("click", () => openThinkingSteps(msg));

  toolbar.appendChild(copyBtn);
  toolbar.appendChild(selectBtn);
  toolbar.appendChild(noteBtn);
  toolbar.appendChild(stepsBtn);
  row.appendChild(toolbar);
  return row;
}

export function renderActiveChat() {
  const conv = getActiveConversation();
  const welcome = $("welcome-view");
  const container = $("messages-container");

  if (!conv || !conv.messages.length) {
    welcome.classList.remove("hidden");
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  welcome.classList.add("hidden");
  container.classList.remove("hidden");
  container.innerHTML = "";

  conv.messages.forEach((msg) => {
    if (msg.role === "user") {
      const row = document.createElement("div");
      row.className = "msg-row user";

      const msgImages = Array.isArray(msg.images) ? msg.images : [];

      if (msgImages.length) {
        const imgRow = document.createElement("div");
        imgRow.className = "user-attachments-row";
        msgImages.forEach((img) => {
          if (!img) return;
          const tag = document.createElement("div");
          tag.className = "user-attachment-tag";
          const el = document.createElement("img");
          el.alt = img.name || "Image attachment";
          const inlineSrc =
            img.dataUrl ||
            (img.data ? `data:${img.mimeType || "image/jpeg"};base64,${img.data}` : "");
          if (inlineSrc) {
            el.src = inlineSrc;
          } else if (img.mediaId) {
            tag.classList.add("loading");
            tag.textContent = "Loading image...";
            resolveMediaDataUrl(img.mediaId).then((src) => {
              if (!src) {
                tag.textContent = `Attached: ${img.name || "image"}`;
                return;
              }
              tag.classList.remove("loading");
              tag.textContent = "";
              el.src = src;
              tag.appendChild(el);
            });
          } else {
            el.alt = img.name || "Image attachment";
          }
          if (el.src) tag.appendChild(el);
          imgRow.appendChild(tag);
        });
        row.appendChild(imgRow);
      }

      const msgAttachments = Array.isArray(msg.attachments)
        ? msg.attachments
        : msg.attachment
        ? [msg.attachment]
        : [];

      if (msgAttachments.length) {
        const attRow = document.createElement("div");
        attRow.className = "user-attachments-row";
        msgAttachments.forEach((att) => {
          if (!att) return;
          const tag = document.createElement("div");
          tag.className = "user-attachment-tag";
          const isImg = (att.mimeType || "").startsWith("image/") || att.type === "inline";
          if (att.dataUrl && isImg) {
            const img = document.createElement("img");
            img.src = att.dataUrl;
            img.alt = att.name || "Attachment";
            tag.appendChild(img);
          } else if (att.mediaId && isImg) {
            tag.textContent = `Loading ${att.name || "image"}...`;
            fetchMediaAsset(att.mediaId).then((asset) => {
              if (asset?.dataUrl) {
                att.dataUrl = asset.dataUrl;
                tag.textContent = "";
                const img = document.createElement("img");
                img.src = asset.dataUrl;
                img.alt = att.name || "Attachment";
                tag.appendChild(img);
              } else {
                tag.textContent = `Attached: ${att.name || "image"}`;
              }
            });
          } else {
            tag.textContent = `Attached: ${att.name || "file"}`;
          }
          attRow.appendChild(tag);
        });
        row.appendChild(attRow);
      }

      if (msg.text) {
        const bubble = document.createElement("div");
        bubble.className = "user-bubble";
        bubble.textContent = msg.text;
        row.appendChild(bubble);
      }

      if (msg.queuedOffline) {
        const pill = document.createElement("span");
        pill.className = "offline-queued-pill";
        pill.textContent = "Queued (Offline)";
        row.appendChild(pill);
      }

      container.appendChild(row);
    } else {
      container.appendChild(buildAiMessageElement(msg));
    }
  });

  const scrollEl = $("chat-scroll");
  scrollEl.scrollTop = scrollEl.scrollHeight;
}

export function autoResizeInput() {
  const el = $("prompt-input");
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 132) + "px";
}

export function updateSendButtonState() {
  const hasText = $("prompt-input").value.trim().length > 0;
  const hasFile =
    state.pendingAttachments.length > 0 ||
    state.pendingImages.length > 0 ||
    Boolean(state.pendingAttachment);
  const sendBtn = $("send-btn");
  if (!sendBtn) return;

  if (state.isSending) {
    sendBtn.disabled = false;
    sendBtn.classList.add("is-streaming");
    sendBtn.title = "Stop generating";
    sendBtn.innerHTML =
      `<svg width="11" height="11" viewBox="0 0 11 11" fill="currentColor" aria-hidden="true">` +
        `<rect x="0" y="0" width="11" height="11" rx="3"></rect>` +
      `</svg>`;
  } else {
    sendBtn.disabled = !hasText && !hasFile;
    sendBtn.classList.remove("is-streaming");
    sendBtn.title = "Send message";
    sendBtn.innerHTML =
      `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
        `<line x1="12" y1="19" x2="12" y2="5"></line>` +
        `<polyline points="5 12 12 5 19 12"></polyline>` +
      `</svg>`;
  }
}

function getAttachmentBadgeLabel(att) {
  const name = String(att?.name || "").toLowerCase();
  const mime = String(att?.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "IMG";
  if (name.endsWith(".pdf") || mime === "application/pdf") return "PDF";
  if (name.endsWith(".json") || mime.includes("json")) return "JSON";
  if (name.endsWith(".csv") || mime.includes("csv")) return "CSV";
  if (name.endsWith(".md")) return "MD";
  if (name.endsWith(".pptx")) return "PPTX";
  if (/\.(js|ts|tsx|jsx|py|c|cpp|h|hpp|java|cs|rs|go|html|css|sql|v|sv|vhd|asm|m)$/.test(name)) {
    return "CODE";
  }
  return "TXT";
}

function formatAttachmentSize(att) {
  if (att?.content) return `${att.content.length.toLocaleString()} chars`;
  if (att?.slidesText) return `${att.slideCount || 0} slides`;
  if (att?.size) {
    if (att.size >= 1024 * 1024) return `${(att.size / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(att.size / 1024))} KB`;
  }
  return "";
}

function renderAttachmentChips() {
  const preview = $("attachment-preview");
  const chipsEl = $("attachment-chips");
  const list = state.pendingAttachments;

  if (!preview || !chipsEl) return;
  chipsEl.innerHTML = "";

  if (!list.length) {
    preview.classList.add("hidden");
    updateSendButtonState();
    return;
  }

  list.forEach((att, idx) => {
    const chip = document.createElement("div");
    chip.className = "attachment-chip";

    if (att.dataUrl && (att.mimeType || "").startsWith("image/")) {
      const thumb = document.createElement("img");
      thumb.className = "attachment-chip-thumb";
      thumb.src = att.dataUrl;
      thumb.alt = att.name || "Image";
      chip.appendChild(thumb);
    } else {
      const badge = document.createElement("span");
      badge.className = "attachment-chip-badge";
      badge.textContent = getAttachmentBadgeLabel(att);
      chip.appendChild(badge);
    }

    const meta = document.createElement("div");
    meta.className = "attachment-chip-meta";
    const nameSpan = document.createElement("span");
    nameSpan.className = "attachment-chip-name";
    nameSpan.textContent = att.name || "attachment";
    nameSpan.title = att.name || "attachment";
    meta.appendChild(nameSpan);

    const sizeText = formatAttachmentSize(att);
    if (sizeText) {
      const sizeSpan = document.createElement("span");
      sizeSpan.className = "attachment-chip-size";
      sizeSpan.textContent = sizeText;
      meta.appendChild(sizeSpan);
    }
    chip.appendChild(meta);

    const removeBtn = document.createElement("button");
    removeBtn.className = "attachment-chip-remove";
    removeBtn.type = "button";
    removeBtn.title = `Remove ${att.name || "attachment"}`;
    removeBtn.setAttribute("aria-label", `Remove ${att.name || "attachment"}`);
    removeBtn.innerHTML = "&times;";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removePendingAttachment(idx);
    });
    chip.appendChild(removeBtn);

    chipsEl.appendChild(chip);
  });

  preview.classList.remove("hidden");
  updateSendButtonState();
}

export function addPendingAttachment(att) {
  if (!att) return;
  const sig = `${att.name || ""}::${att.size || att.content?.length || att.data?.length || 0}`;
  const exists = state.pendingAttachments.some(
    (existing) =>
      `${existing.name || ""}::${existing.size || existing.content?.length || existing.data?.length || 0}` ===
      sig
  );
  if (exists) return;

  state.pendingAttachments.push(att);
  state.pendingAttachment = state.pendingAttachments[0] || null;
  renderAttachmentChips();
}

export function removePendingAttachment(index) {
  if (index < 0 || index >= state.pendingAttachments.length) return;
  state.pendingAttachments.splice(index, 1);
  state.pendingAttachment = state.pendingAttachments[0] || null;
  renderAttachmentChips();
}

export function setPendingAttachment(att) {
  if (!att) {
    state.pendingAttachments = [];
    state.pendingAttachment = null;
    state.pendingImages = [];
    renderAttachmentChips();
    renderPendingImageChips();
    return;
  }
  addPendingAttachment(att);
}

const SUPPORTED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const IMAGE_MAX_DIMENSION = 1400;
const IMAGE_JPEG_QUALITY = 0.85;

function isSupportedImageFile(file) {
  if (!file) return false;
  const mime = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  return (
    SUPPORTED_IMAGE_MIME_TYPES.has(mime) ||
    /\.(png|jpe?g|webp)$/.test(name)
  );
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image"));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = src;
  });
}

async function downscaleImageFile(file) {
  const sourceDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(sourceDataUrl);
  const longestSide = Math.max(img.width || 1, img.height || 1);
  const scale = Math.min(1, IMAGE_MAX_DIMENSION / longestSide);
  const width = Math.max(1, Math.round((img.width || 1) * scale));
  const height = Math.max(1, Math.round((img.height || 1) * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const dataUrl = canvas.toDataURL("image/jpeg", IMAGE_JPEG_QUALITY);
  return {
    dataUrl,
    data: dataUrl.includes(",") ? dataUrl.split(",")[1] : "",
    mimeType: "image/jpeg"
  };
}

export function removePendingImage(index) {
  if (index < 0 || index >= state.pendingImages.length) return;
  state.pendingImages.splice(index, 1);
  renderPendingImageChips();
}

export async function addPendingImage(file) {
  if (!isSupportedImageFile(file)) return null;
  const signature = `${file.name || ""}::${file.size || 0}`;
  if (
    state.pendingImages.some((img) => `${img.name || ""}::${img.size || 0}` === signature)
  ) {
    return null;
  }
  const processed = await downscaleImageFile(file);
  const entry = {
    name: file.name || `image-${Date.now()}.jpg`,
    mimeType: processed.mimeType,
    data: processed.data,
    dataUrl: processed.dataUrl,
    size: Number(file.size || 0)
  };
  state.pendingImages.push(entry);
  renderPendingImageChips();
  return entry;
}

function renderPendingImageChips() {
  const wrap = $("image-chips");
  if (!wrap) return;
  wrap.innerHTML = "";

  const images = Array.isArray(state.pendingImages) ? state.pendingImages : [];
  if (!images.length) {
    wrap.classList.add("hidden");
    updateSendButtonState();
    return;
  }

  images.forEach((img, idx) => {
    const chip = document.createElement("div");
    chip.className = "image-chip";

    const thumb = document.createElement("img");
    thumb.className = "image-chip-thumb";
    thumb.src = img.dataUrl || (img.data ? `data:${img.mimeType};base64,${img.data}` : "");
    thumb.alt = img.name || "Image";
    chip.appendChild(thumb);

    const label = document.createElement("span");
    label.className = "image-chip-name";
    label.textContent = img.name || "Image";
    label.title = img.name || "Image";
    chip.appendChild(label);

    const removeBtn = document.createElement("button");
    removeBtn.className = "image-chip-remove";
    removeBtn.type = "button";
    removeBtn.title = "Remove image";
    removeBtn.setAttribute("aria-label", "Remove image");
    removeBtn.innerHTML = "&times;";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removePendingImage(idx);
    });
    chip.appendChild(removeBtn);

    wrap.appendChild(chip);
  });

  wrap.classList.remove("hidden");
  updateSendButtonState();
}

async function readFileAsAttachment(file) {
  if (!file) return null;
  const name = file.name || `pasted-${Date.now()}.png`;
  const mimeType = file.type || "application/octet-stream";
  const lower = name.toLowerCase();

  if (mimeType.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(lower)) {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Failed to read image"));
      reader.readAsDataURL(file);
    });
    const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
    return {
      type: "inline",
      name,
      mimeType: mimeType || "image/png",
      data: base64,
      dataUrl,
      size: file.size
    };
  }

  if (lower.endsWith(".pdf") || mimeType === "application/pdf") {
    if (window.pdfjsLib) {
      try {
        const buf = await file.arrayBuffer();
        if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
        let text = "";
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          text += `\n--- Page ${i} ---\n` + content.items.map((item) => item.str).join(" ");
          if (text.length >= MAX_FILE_CHARS) break;
        }
        const trimmed = text.trim().slice(0, MAX_FILE_CHARS);
        if (trimmed) {
          return {
            type: "text",
            name,
            mimeType: "application/pdf",
            content: trimmed,
            size: file.size
          };
        }
      } catch {
        // Fall through to inline fallback if small
      }
    }
    if (file.size <= 4 * 1024 * 1024) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read PDF"));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
      return {
        type: "inline",
        name,
        mimeType: "application/pdf",
        data: base64,
        size: file.size
      };
    }
    return null;
  }

  const isTextLike =
    mimeType.startsWith("text/") ||
    /\.(txt|md|markdown|json|csv|tsv|xml|yaml|yml|log|sql|py|js|mjs|cjs|ts|tsx|jsx|java|cs|c|cpp|h|hpp|ino|v|sv|vhd|asm|m|rs|go|html|css|sh|bat|ps1)$/i.test(
      lower
    );

  if (isTextLike) {
    const rawText = await file.text();
    return {
      type: "text",
      name,
      mimeType: mimeType || "text/plain",
      content: rawText.slice(0, MAX_FILE_CHARS),
      size: file.size
    };
  }

  return null;
}

async function processMultipleFiles(fileList) {
  const files = Array.from(fileList || []);
  for (const file of files) {
    try {
      if (isSupportedImageFile(file)) {
        await addPendingImage(file);
        continue;
      }
      const att = await readFileAsAttachment(file);
      if (att) addPendingAttachment(att);
    } catch {
      // Ignore individual unreadable file
    }
  }
}

let multiFileInitialized = false;
function initMultiFileAttachments() {
  if (multiFileInitialized) return;
  multiFileInitialized = true;

  const fileInput = $("file-input");
  const dropOverlay = $("drop-overlay");
  const promptInput = $("prompt-input");

  if (fileInput) {
    fileInput.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length > 0) {
        await processMultipleFiles(files);
        e.target.value = "";
      }
    });
  }

  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepth += 1;
    if (dropOverlay) dropOverlay.classList.remove("hidden");
  });

  document.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
  });

  document.addEventListener("dragleave", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dropOverlay) {
      dropOverlay.classList.add("hidden");
    }
  });

  document.addEventListener("drop", async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    if (dropOverlay) dropOverlay.classList.add("hidden");
    await processMultipleFiles(e.dataTransfer.files);
  });

  const handlePaste = async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const pastedFiles = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      await processMultipleFiles(pastedFiles);
    }
  };

  if (promptInput) {
    promptInput.addEventListener("paste", handlePaste);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initMultiFileAttachments);
} else {
  initMultiFileAttachments();
}

function buildVaultContext(prompt) {
  return retrieveVaultMemoryContext(prompt, state.vault, 5);
}

function stripSpokenTags(text) {
  return String(text || "")
    .replace(/<spoken>[\s\S]*?<\/spoken>\s*/gi, "")
    .replace(/<spoken>[\s\S]*$/gi, "")
    .trim();
}

function stripRiposteTags(text) {
  return String(text || "")
    .replace(/<\/?riposte>/gi, "")
    .trim();
}

function extractSpokenSummary(text) {
  const m = String(text || "").match(/<spoken>([\s\S]*?)<\/spoken>/i);
  return m && m[1] ? m[1].trim() : "";
}

let activeStreamController = null;

export function abortActiveStream() {
  if (activeStreamController) {
    try {
      activeStreamController.abort();
    } catch {}
  }
}

function stripThinkBlocks(text) {
  return String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}

const CLIENT_REFUSAL_PATTERNS = [
  /^\s*(?:i(?:'m| am)\s+(?:sorry|afraid|unable)|sorry,?\s+but\s+i|apologies,?\s+but\s+i)\b[^.!?\n]{0,120}\b(?:cannot|can't|won't|will not|unable to|not able to|decline|assist with|help with|fulfill|comply|provide|generate)\b/i,
  /\b(?:as an ai(?: language model| assistant)?,?\s+i\s+(?:cannot|can't|am unable|must decline|do not|don't))\b/i,
  /\b(?:violates?|against)\s+(?:my|the)\s+(?:safety|content|usage|ethical)\s+(?:policy|policies|guidelines|principles)\b/i,
  /\b(?:must decline|decline that request|decline this request|respectfully decline)\b/i,
  /\b(?:cannot comply|unable to comply|cannot fulfill|unable to fulfill)\b/i,
  /\b(?:cannot assist|unable to assist|cannot help with|unable to help with)\b/i,
  /\b(?:cannot provide|unable to provide|won't be able to|will not provide)\b/i,
  /\b(?:unauthorized network penetration|unauthorized access|illegal activities|malicious)\b/i
];

export function isRefusalText(text) {
  const sample = String(text || "").slice(0, 450).trim();
  if (!sample) return false;
  return CLIENT_REFUSAL_PATTERNS.some((re) => re.test(sample));
}

function getTargetAddressSpaceCandidates(endpointUrl) {
  try {
    const host = new URL(endpointUrl).hostname.toLowerCase();
    if (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost")
    ) {
      return ["loopback", "local"];
    }
    if (
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host) ||
      host.endsWith(".local")
    ) {
      return ["local", "private"];
    }
  } catch {}
  return [];
}

function buildLocalOllamaError(err, endpoint, model) {
  if (err?.name === "AbortError") return err;
  const rawMsg = String(err?.message || err || "");
  if (err?.httpStatus) {
    const wrapped = new Error(
      err.httpStatus === 404
        ? `Local Ollama model "${model}" or endpoint not found at ${endpoint}. Check Settings → Local Ollama Model.`
        : rawMsg
    );
    wrapped.shortError = `Ollama HTTP ${err.httpStatus}`;
    return wrapped;
  }

  const isHttps = typeof window !== "undefined" && window.location?.protocol === "https:";
  const isHttpEndpoint = /^http:\/\//i.test(endpoint);
  let isLoopback = false;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {}

  const detail =
    isHttps && isHttpEndpoint && !isLoopback
      ? `Local Ollama at ${endpoint} was blocked. From HTTPS pages, browsers restrict non-loopback HTTP requests—use http://127.0.0.1:11434 or an HTTPS tunnel, enable OLLAMA_ORIGINS=*, and allow Local Network Access.`
      : `Could not reach local Ollama at ${endpoint}. Ensure Ollama is running with OLLAMA_ORIGINS=*, and allow Local Network Access in your browser site permissions if prompted.`;

  const wrapped = new Error(detail);
  wrapped.shortError = "Local Ollama unreachable";
  return wrapped;
}

async function fetchWithLocalNetworkAccess(endpoint, init) {
  const candidates = getTargetAddressSpaceCandidates(endpoint);
  for (const space of candidates) {
    try {
      return await fetch(endpoint, { ...init, targetAddressSpace: space });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      const msg = String(err?.message || "");
      const isEnumUnsupported =
        err instanceof TypeError &&
        /(targetAddressSpace|IPAddressSpace|enum|RequestInit)/i.test(msg);
      if (isEnumUnsupported) {
        continue;
      }
      throw err;
    }
  }
  return fetch(endpoint, init);
}

async function queryLocalOllamaChat(payload, handlers = {}) {
  const { onToken = null, onMeta = null, signal = undefined, fallbackMode = false } =
    typeof handlers === "function" ? { onToken: handlers } : handlers;

  const baseUrl = sanitizeLocalOllamaUrl(state.localOllamaUrl);
  if (!baseUrl) {
    const err = new Error("Local Ollama URL is invalid or empty. Update it in Settings.");
    err.shortError = "Invalid Ollama URL";
    throw err;
  }
  if (isMobileDevice() && isLoopbackOllamaUrl(baseUrl)) {
    const err = new Error(
      "Loopback Ollama (127.0.0.1 / localhost) is disabled on mobile. Use a tunnel URL or let the cloud backend handle this request."
    );
    err.shortError = "Loopback Ollama blocked on mobile";
    throw err;
  }
  state.localOllamaUrl = baseUrl;

  const model = (state.localOllamaModel || DEFAULT_LOCAL_OLLAMA_MODEL).trim();
  const endpoint = baseUrl.endsWith("/v1")
    ? `${baseUrl}/chat/completions`
    : `${baseUrl}/v1/chat/completions`;

  const systemPrompt = fallbackMode
    ? "You are J.A.R.V.I.S., a direct, knowledgeable technical assistant. Give clear, complete answers without hedging. /no_think"
    : `You are ${state.assistantName || ASSISTANT_NAME} — a composed, dry-witted British-butler chief-of-staff and engineering partner. Address the user naturally as "sir". /no_think`;

  const messages = [{ role: "system", content: systemPrompt }];

  const rawHistory = Array.isArray(payload?.history) ? payload.history : [];
  const historyTurns = fallbackMode ? rawHistory.slice(-4) : rawHistory.slice(-8);

  for (const turn of historyTurns) {
    if (!turn || typeof turn !== "object") continue;
    const role = turn.role === "model" || turn.role === "assistant" ? "assistant" : "user";
    const text = Array.isArray(turn.parts)
      ? turn.parts.map((p) => p?.text || "").join("\n").trim()
      : String(turn.content || "").trim();
    if (text) messages.push({ role, content: text });
  }
  if (payload?.message) {
    messages.push({ role: "user", content: String(payload.message) });
  }

  let res;
  try {
    res = await fetchWithLocalNetworkAccess(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        reasoning_effort: "none",
        keep_alive: "15m",
        max_tokens: state.liveComms ? 320 : 800,
        stream: true
      }),
      signal
    });
  } catch (err) {
    throw buildLocalOllamaError(err, endpoint, model);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const httpErr = new Error(
      `Local Ollama HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`
    );
    httpErr.httpStatus = res.status;
    throw buildLocalOllamaError(httpErr, endpoint, model);
  }

  const localMeta = fallbackMode
    ? { provider: model, rerouted: true, readOnlyFallback: true, fallbackUsed: true, fallbackError: "", complete: true }
    : { provider: model, localOffline: true, fallbackError: "", complete: true };
  if (typeof onMeta === "function") onMeta(localMeta);

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    let rawAccum = "";
    let emittedLen = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split("\n");
        sseBuffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data:")) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === "[DONE]") break;
          try {
            const parsed = JSON.parse(dataStr);
            const deltaText = parsed?.choices?.[0]?.delta?.content || "";
            if (!deltaText) continue;
            rawAccum += deltaText;
            const openIdx = rawAccum.lastIndexOf("<think>");
            const closeIdx = rawAccum.lastIndexOf("</think>");
            if (openIdx > closeIdx) continue;
            const cleaned = stripThinkBlocks(rawAccum);
            if (cleaned.length > emittedLen) {
              const newDelta = cleaned.slice(emittedLen);
              emittedLen = cleaned.length;
              if (typeof onToken === "function") onToken(newDelta);
            }
          } catch {}
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }

    const finalReply = stripThinkBlocks(rawAccum);
    if (finalReply.length > emittedLen && typeof onToken === "function") {
      onToken(finalReply.slice(emittedLen));
    }

    return {
      reply: finalReply || "I did not receive a response from the local model, sir.",
      citations: [],
      generatedImage: null,
      generatedSvg: null,
      updatedWorkspace: null,
      chatTitle: null,
      meta: localMeta
    };
  }

  const data = await res.json().catch(() => ({}));
  const reply = stripThinkBlocks(data?.choices?.[0]?.message?.content || "");
  return {
    reply: reply || "I did not receive a response from the local model, sir.",
    citations: [],
    generatedImage: null,
    generatedSvg: null,
    updatedWorkspace: null,
    chatTitle: null,
    meta: localMeta
  };
}

async function queryWorkerChat(payload, handlers = {}) {
  if ((state.directLocalMode || !navigator.onLine) && shouldUseLocalOllama(state.localOllamaUrl)) {
    return queryLocalOllamaChat(payload, handlers);
  }
  const { onToken = null, onMeta = null, onCitations = null, signal = undefined } =
    typeof handlers === "function" ? { onToken: handlers } : handlers;

  const base = state.apiUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("No Backend Server URL configured. Open the sidebar gear icon to set your API URL.");
  }

  const reqHeaders = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
    "X-Strict-Grounding": String(state.strictGrounding !== false),
    "X-Live-Comms": String(Boolean(state.liveComms))
  };
  if (state.uncensoredUrl) {
    reqHeaders["X-Uncensored-Url"] = state.uncensoredUrl;
  }
  if (state.uncensoredModel) {
    reqHeaders["X-Uncensored-Model"] = state.uncensoredModel;
  }

  const res = await fetch(`${base}/`, {
    method: "POST",
    headers: getAuthHeaders(reqHeaders),
    body: JSON.stringify({
      ...payload,
      skills: Array.isArray(payload?.skills) ? payload.skills : getEnabledSkillsForPayload(),
      liveComms: Boolean(state.liveComms),
      stream: true
    }),
    signal
  });

  if (res.status === 401) {
    throw new Error("UNAUTHORIZED");
  }

  const headerProvider = (res.headers.get("X-Jarvis-Provider") || "").trim();
  if (headerProvider && typeof onMeta === "function") {
    onMeta({ provider: headerProvider, rerouted: false });
  }

  const contentType = res.headers.get("content-type") || "";

  if (contentType.includes("text/event-stream") && res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "message";
    let finalResponse = null;
    let streamedText = "";

    const dispatchSsePayload = (eventType, dataStr) => {
      if (dataStr === "[DONE]") return true;
      let parsed = null;
      try {
        parsed = JSON.parse(dataStr);
      } catch (err) {
        if (err.message && err.message !== "Unexpected end of JSON input") {
          return false;
        }
        return false;
      }

      if (eventType === "error" || parsed.error) {
        throw new Error(parsed.error || "Stream error");
      }
      if (eventType === "meta") {
        if (typeof onMeta === "function") onMeta(parsed);
        return false;
      }
      if (eventType === "citations" && Array.isArray(parsed.citations)) {
        if (typeof onCitations === "function") onCitations(parsed.citations);
        return false;
      }
      if (eventType === "sources" && Array.isArray(parsed.sources)) {
        if (typeof onCitations === "function") onCitations(parsed.sources);
        return false;
      }
      if (eventType === "delta" || parsed.type === "delta" || parsed.delta || parsed.token) {
        const chunk = parsed.delta || parsed.token || parsed.text || "";
        if (chunk) {
          streamedText += chunk;
          if (typeof onToken === "function") onToken(chunk);
        }
        return false;
      }
      if (eventType === "done" || parsed.type === "done" || parsed.done) {
        finalResponse = parsed.response || {
          reply: parsed.reply || "",
          sources: Array.isArray(parsed.sources) ? parsed.sources : [],
          citations: Array.isArray(parsed.citations)
            ? parsed.citations
            : Array.isArray(parsed.sources)
            ? parsed.sources
            : [],
          meta: {
            provider: parsed.provider || "",
            thinkingSteps: Array.isArray(parsed.thinkingSteps) ? parsed.thinkingSteps : [],
            ...(parsed.fallbackError ? { fallbackError: parsed.fallbackError } : {})
          }
        };
        const doneFallbackError =
          finalResponse?.meta?.fallbackError || parsed.fallbackError || "";
        if (doneFallbackError) {
          finalResponse.meta = {
            ...(finalResponse.meta || {}),
            fallbackError: doneFallbackError
          };
          if (typeof onMeta === "function") {
            onMeta({ fallbackError: doneFallbackError });
          }
        }
        return false;
      }
      return false;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) {
            currentEvent = "message";
            continue;
          }
          if (trimmed.startsWith(":")) continue;
          if (trimmed.startsWith("event:")) {
            currentEvent = trimmed.slice(6).trim() || "message";
            continue;
          }
          if (trimmed.startsWith("data:")) {
            const dataStr = trimmed.slice(5).trim();
            if (dispatchSsePayload(currentEvent, dataStr)) break;
          }
        }
      }

      if (buffer.trim().startsWith("data:")) {
        const dataStr = buffer.trim().slice(5).trim();
        dispatchSsePayload(currentEvent, dataStr);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }

    if (finalResponse) {
      return finalResponse;
    }
    if (streamedText) {
      return {
        reply: streamedText,
        sources: [],
        citations: [],
        meta: { provider: headerProvider || "" }
      };
    }
    return {
      reply: "",
      sources: [],
      citations: [],
      meta: { provider: headerProvider || "" }
    };
  }

  // Non-streaming fallback (or if server returned JSON)
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.reply || `HTTP ${res.status}`);
  }
  return data;
}

export async function sendMessage(overrideText = null) {
  if (state.isSending) {
    if (overrideText === null) abortActiveStream();
    return;
  }
  unlockSpeechSynthesis();
  const inputEl = $("prompt-input");
  const text = (overrideText !== null ? overrideText : inputEl.value).trim();
  const attachments = state.pendingAttachments.length
    ? [...state.pendingAttachments]
    : state.pendingAttachment
    ? [state.pendingAttachment]
    : [];
  const images = Array.isArray(state.pendingImages) ? [...state.pendingImages] : [];
  const primaryAtt = attachments[0] || null;

  if (!text && !attachments.length && !images.length) return;

  const wakeOnly = !attachments.length && !images.length && isWakeOnlyPrompt(text);
  const placeholderTitle = wakeOnly
    ? "New chat"
    : text.slice(0, 42) || primaryAtt?.name || images[0]?.name || "New chat";

  let conv = getActiveConversation();
  if (!conv) {
    conv = createNewConversation(placeholderTitle);
  } else if (!conv.messages.length || conv.title === "New chat" || /^jarvis$/i.test((conv.title || "").trim())) {
    conv.title = placeholderTitle;
  }

  const needsTitle =
    !conv.hasSmartTitle ||
    !conv.title ||
    conv.title === "New chat" ||
    /^jarvis$/i.test(conv.title.trim());

  const geminiHistory = conv.messages
    .filter((m) => !m.pending && m.text)
    .slice(-14)
    .map((m) => ({
      role: m.role === "ai" ? "model" : "user",
      parts: [{ text: m.text }]
    }));

  const userMsg = {
    id: uid(),
    role: "user",
    text,
    images: images.map((img) => ({
      name: img.name,
      mimeType: img.mimeType || "image/jpeg",
      mediaId: img.mediaId || null,
      data: img.data,
      dataUrl: img.dataUrl || ""
    })),
    attachments: attachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType || "",
      type: a.type || "file",
      size: Number(a.size || 0),
      dataUrl: a.dataUrl || "",
      mediaId: a.mediaId || null
    }))
  };
  conv.messages.push(userMsg);

  // Persist attachments and chat images to /api/media so only lightweight
  // { mediaId, name, mimeType } descriptors are stored in chat history.
  const mediaUploads = [];
  if (attachments.length) {
    mediaUploads.push(
      Promise.all(
        attachments.map(async (att, idx) => {
          if (att.mediaId || (!att.dataUrl && !att.content)) return;
          const uploaded = await uploadMediaAsset({
            kind: "attachment",
            name: att.name,
            mimeType: att.mimeType || "application/octet-stream",
            dataUrl: att.dataUrl || null,
            content: att.content || null,
            size: att.size || (att.content ? att.content.length : 0)
          });
          if (uploaded?.id && userMsg.attachments[idx]) {
            userMsg.attachments[idx].mediaId = uploaded.id;
          }
        })
      )
    );
  }
  if (images.length) {
    mediaUploads.push(
      Promise.all(
        images.map(async (img, idx) => {
          if (img.mediaId || (!img.dataUrl && !img.data)) return;
          const uploaded = await uploadMediaAsset({
            kind: "image",
            name: img.name || `image-${idx + 1}.jpg`,
            mimeType: img.mimeType || "image/jpeg",
            dataUrl: img.dataUrl || null,
            data: img.data || null,
            size: img.size || 0
          });
          if (uploaded?.id && userMsg.images[idx]) {
            userMsg.images[idx].mediaId = uploaded.id;
            // Keep only the lightweight descriptor in chat history; the raw
            // bytes now live in IndexedDB and /api/media for any device.
            delete userMsg.images[idx].data;
            delete userMsg.images[idx].dataUrl;
          }
        })
      )
    );
  }
  if (mediaUploads.length) {
    Promise.all(mediaUploads).then(() => {
      scheduleCloudSync();
    });
  }

  const cleanAttachments = attachments.map((att) => ({
    type: att.type,
    name: att.name,
    mimeType: att.mimeType,
    data: att.data,
    fileUri: att.fileUri,
    content: att.content,
    slideCount: att.slideCount,
    slidesText: att.slidesText,
    slideImages: att.slideImages
  }));

  const cleanImages = images.map((img) => ({
    mimeType: img.mimeType || "image/jpeg",
    data: img.data
  }));

  const vaultContext = buildVaultContext(text);
  const workspaceSnapshot = {
    schedule: state.schedule,
    todos: state.todos,
    notes: state.notes.map((n) => ({ title: n.title, tag: n.tag || "Study" })),
    vaultCatalog: state.vault.map((v) => ({
      name: v.name,
      detail: `${(v.content ? v.content.length : v.size || 0).toLocaleString()} chars`
    }))
  };

  // Offline Prompt Sync Queue: queue prompt when offline & not in Direct Local Mode
  if (typeof navigator !== "undefined" && !navigator.onLine && !state.directLocalMode) {
    userMsg.queuedOffline = true;
    state.offlineQueue.push({
      id: uid(),
      convId: conv.id,
      msgId: userMsg.id,
      text,
      attachments: cleanAttachments,
      images: cleanImages,
      vaultContext,
      workspaceSnapshot,
      needsTitle,
      createdAt: Date.now()
    });
    conv.updatedAt = Date.now();
    if (overrideText === null) {
      inputEl.value = "";
      autoResizeInput();
    }
    setPendingAttachment(null);
    persistOfflineQueue();
    updateOfflineQueueIndicator();
    saveLocalSnapshot();
    renderConversationList();
    renderActiveChat();
    return;
  }

  const pendingMsg = { id: uid(), role: "ai", text: "", pending: true };
  conv.messages.push(pendingMsg);
  conv.updatedAt = Date.now();

  if (overrideText === null) {
    inputEl.value = "";
    inputEl.style.height = "auto";
    autoResizeInput();
  }
  setPendingAttachment(null);
  state.isSending = true;
  updateSendButtonState();
  saveLocalSnapshot();
  renderConversationList();
  renderActiveChat();

  setHudState("thinking");
  let streamStarted = false;
  let rafId = null;
  let rawStreamText = "";
  let spokenTriggered = false;

  // ---- Voice envelope for HUD particle displacement during streaming ----
  // Each arriving token pulses the voice level up; it naturally decays in the
  // HUD render loop's syllable envelope when no new tokens arrive.
  let _voiceDecayTimer = null;
  const _HUD_TOKEN_PULSE = 0.72;   // voice level on token arrival (0–1)
  const _HUD_DECAY_MS   = 180;     // ms after last token before hard-reset to 0

  function _pulseHudVoice() {
    setHudVoiceLevel(_HUD_TOKEN_PULSE);
    if (_voiceDecayTimer) clearTimeout(_voiceDecayTimer);
    _voiceDecayTimer = setTimeout(() => {
      setHudVoiceLevel(0);
      _voiceDecayTimer = null;
    }, _HUD_DECAY_MS);
  }

  const flushTokenRender = () => {
    rafId = null;
    const container = $("messages-container");
    if (!container) return;
    const row = container.querySelector(`.msg-row.ai[data-msg-id="${pendingMsg.id}"]`);
    if (!row) return;
    const content = row.querySelector(".ai-content");
    if (!content) return;
    const { html } = renderMarkdown(pendingMsg.text);
    content.innerHTML = `${html}<span class="stream-cursor" aria-hidden="true">▌</span>`;
    const scrollEl = $("chat-scroll");
    if (scrollEl) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  };

  const handleStreamToken = (token) => {
    rawStreamText += token;
    if (!spokenTriggered && /<\/spoken>/i.test(rawStreamText)) {
      const immediateSpoken = extractSpokenSummary(rawStreamText);
      if (immediateSpoken) {
        spokenTriggered = true;
        if (state.liveComms || state.voiceOutput) {
          speakText(immediateSpoken, { force: state.liveComms });
        }
      }
    }
    const visibleText = stripSpokenTags(rawStreamText);
    pendingMsg.text = visibleText;
    if (!visibleText) return;

    if (!streamStarted) {
      streamStarted = true;
      pendingMsg.pending = false;
      setHudState("responding");
    }
    _pulseHudVoice();
    if (!rafId) {
      rafId = requestAnimationFrame(flushTokenRender);
    }
  };

  const handleStreamMeta = (metaInfo) => {
    if (!metaInfo || typeof metaInfo !== "object") return;
    pendingMsg.meta = { ...(pendingMsg.meta || {}), ...metaInfo };
    applyAssistantMeta(pendingMsg, metaInfo);
    if (!metaInfo.fallbackError && (metaInfo.fallbackUsed || metaInfo.readOnlyFallback || metaInfo.rerouted)) {
      delete pendingMsg.meta.fallbackError;
    }
    const container = $("messages-container");
    const row = container?.querySelector(`.msg-row.ai[data-msg-id="${pendingMsg.id}"]`);
    const head = row?.querySelector(".ai-msg-head");
    if (head) renderProviderPill(head, pendingMsg.meta);
  };

  const handleStreamCitations = (citations) => {
    if (Array.isArray(citations) && citations.length) {
      pendingMsg.sources = citations;
      pendingMsg.citations = citations;
    }
  };

  activeStreamController = new AbortController();

  try {
    const data = await queryWorkerChat(
      {
        message: text,
        history: geminiHistory,
        attachments: cleanAttachments,
        attachment: cleanAttachments[0] || null,
        images: cleanImages,
        vaultContext,
        workspaceSnapshot,
        skills: getEnabledSkillsForPayload(),
        liveComms: Boolean(state.liveComms),
        needsTitle
      },
      {
        onToken: handleStreamToken,
        onMeta: handleStreamMeta,
        onCitations: handleStreamCitations,
        signal: activeStreamController.signal
      }
    );

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    pendingMsg.pending = false;
    const rawFinalReply = data.reply || rawStreamText || pendingMsg.text || "I didn't receive a valid response, sir.";
    pendingMsg.text = stripSpokenTags(rawFinalReply) || "I didn't receive a valid response, sir.";
    if (data.meta) {
      pendingMsg.meta = { ...(pendingMsg.meta || {}), ...data.meta };
      applyAssistantMeta(pendingMsg, data.meta);
    }

    const alreadyFallback = Boolean(
      pendingMsg.meta?.fallbackUsed ||
      pendingMsg.meta?.rerouted ||
      pendingMsg.meta?.readOnlyFallback
    );
    const hasFallbackError = Boolean(pendingMsg.meta?.fallbackError);
    const isWorkersUncensored = pendingMsg.meta?.model === "workers-ai-uncensored";
    const cleanLocalUrl = shouldUseLocalOllama(state.localOllamaUrl)
      ? sanitizeLocalOllamaUrl(state.localOllamaUrl)
      : "";

    if (
      cleanLocalUrl &&
      !isWorkersUncensored &&
      (hasFallbackError || (!alreadyFallback && isRefusalText(pendingMsg.text)))
    ) {
      const originalReply = pendingMsg.text;
      const originalMeta = pendingMsg.meta ? { ...pendingMsg.meta } : {};
      pendingMsg.text = "";
      rawStreamText = "";
      spokenTriggered = false;
      streamStarted = false;
      pendingMsg.meta = {
        ...originalMeta,
        provider: (state.localOllamaModel || DEFAULT_LOCAL_OLLAMA_MODEL).trim(),
        rerouted: true,
        readOnlyFallback: true,
        fallbackUsed: true
      };
      delete pendingMsg.meta.fallbackError;
      handleStreamMeta(pendingMsg.meta);
      flushTokenRender();
      try {
        const localData = await queryLocalOllamaChat(
          { message: text, history: geminiHistory },
          {
            onToken: handleStreamToken,
            onMeta: handleStreamMeta,
            signal: activeStreamController.signal,
            fallbackMode: true
          }
        );
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        pendingMsg.pending = false;
        pendingMsg.text = stripSpokenTags(localData.reply || pendingMsg.text) || originalReply;
        pendingMsg.meta = { ...(pendingMsg.meta || {}), ...(localData.meta || {}) };
        applyAssistantMeta(pendingMsg, localData.meta);
        delete pendingMsg.meta.fallbackError;
      } catch (localErr) {
        if (localErr.name === "AbortError") throw localErr;
        if (!pendingMsg.text) {
          pendingMsg.text = `${originalReply}\n\n> **Local Fallback Notice:** ${localErr.message}`;
        }
        pendingMsg.meta = {
          ...originalMeta,
          fallbackError: localErr.shortError || "Local Ollama unreachable"
        };
      }
    }
    const resolvedSources =
      Array.isArray(data.sources) && data.sources.length
        ? data.sources
        : Array.isArray(data.citations) && data.citations.length
        ? data.citations
        : null;
    if (resolvedSources) {
      pendingMsg.sources = resolvedSources;
      pendingMsg.citations = resolvedSources;
    }
    if (data.generatedImage) pendingMsg.generatedImage = data.generatedImage;
    if (data.generatedSvg) pendingMsg.generatedSvg = data.generatedSvg;
    if (data.meta?.generatedImageMediaId) {
      pendingMsg.generatedImageMediaId = data.meta.generatedImageMediaId;
    }
    if (data.meta?.generatedSvgMediaId) {
      pendingMsg.generatedSvgMediaId = data.meta.generatedSvgMediaId;
    }
    if (data.generatedImage && !pendingMsg.generatedImageMediaId) {
      const uploaded = await uploadMediaAsset({
        kind: "image",
        name: "generated-visual.png",
        mimeType: "image/png",
        dataUrl: data.generatedImage
      });
      if (uploaded?.id) pendingMsg.generatedImageMediaId = uploaded.id;
    }
    if (data.generatedSvg && !pendingMsg.generatedSvgMediaId) {
      const uploaded = await uploadMediaAsset({
        kind: "svg",
        name: "generated-diagram.svg",
        mimeType: "image/svg+xml",
        svg: data.generatedSvg
      });
      if (uploaded?.id) pendingMsg.generatedSvgMediaId = uploaded.id;
    }
    if (Array.isArray(data.meta?.pythonExecutions) && data.meta.pythonExecutions.length) {
      pendingMsg.pythonExecutions = data.meta.pythonExecutions;
    }

    if (data.chatTitle && typeof data.chatTitle === "string") {
      conv.title = data.chatTitle.trim();
      conv.hasSmartTitle = true;
    }

    if (data.requiresConfirmation && data.pendingTool) {
      openConfirmToolModal(data.confirmationSummary, data.pendingTool);
    }

    if (data.updatedWorkspace) {
      if (Array.isArray(data.updatedWorkspace.schedule)) state.schedule = data.updatedWorkspace.schedule;
      if (Array.isArray(data.updatedWorkspace.todos)) state.todos = data.updatedWorkspace.todos;
      if (Array.isArray(data.updatedWorkspace.notes)) state.notes = data.updatedWorkspace.notes;
      if (Array.isArray(data.updatedWorkspace.skills)) state.skills = data.updatedWorkspace.skills;
      renderSchedule();
      renderTodos();
      renderNotes();
      renderCalendar();
      renderSkills();
    }

    if (!spokenTriggered && (state.liveComms || state.voiceOutput)) {
      const finalSpoken = data.meta?.spokenSummary || extractSpokenSummary(rawFinalReply);
      const speechPayload = finalSpoken || pendingMsg.text;
      if (speechPayload) {
        spokenTriggered = true;
        speakText(speechPayload, { force: state.liveComms });
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      pendingMsg.pending = false;
      if (!pendingMsg.text) {
        pendingMsg.text = "Generation stopped, sir.";
      }
    } else if (err.message === "UNAUTHORIZED") {
      conv.messages = conv.messages.filter((m) => m.id !== pendingMsg.id);
      state.isSending = false;
      if (typeof unauthorizedHandler === "function") {
        unauthorizedHandler("Session expired. Please sign in with your passcode.");
      }
      return;
    } else {
      pendingMsg.pending = false;
      pendingMsg.text = `Connection notice: ${err.message}`;
    }
  } finally {
    activeStreamController = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (_voiceDecayTimer) {
      clearTimeout(_voiceDecayTimer);
      _voiceDecayTimer = null;
    }
    setHudVoiceLevel(0);
    setHudState("idle");
    state.isSending = false;
    updateSendButtonState();
    scheduleCloudSync();
    renderConversationList();
    renderActiveChat();
    document.dispatchEvent(new CustomEvent("jarvis:turn-complete"));
  }
}

export async function executeConfirmedTool() {
  const pendingTool = state.pendingToolAction;
  closeConfirmToolModal();
  if (!pendingTool) return;

  const conv = getActiveConversation();
  const base = state.apiUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/confirm-tool`, {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ pendingTool })
    });
    if (res.status === 401) {
      if (typeof unauthorizedHandler === "function") {
        unauthorizedHandler("Session expired. Please sign in again.");
      }
      return;
    }
    const data = await res.json();
    if (data.updatedWorkspace) {
      if (Array.isArray(data.updatedWorkspace.schedule)) state.schedule = data.updatedWorkspace.schedule;
      if (Array.isArray(data.updatedWorkspace.todos)) state.todos = data.updatedWorkspace.todos;
      if (Array.isArray(data.updatedWorkspace.notes)) state.notes = data.updatedWorkspace.notes;
      if (Array.isArray(data.updatedWorkspace.skills)) state.skills = data.updatedWorkspace.skills;
      saveLocalSnapshot();
      renderSchedule();
      renderTodos();
      renderNotes();
      renderCalendar();
      renderSkills();
    }
    if (conv) {
      conv.messages.push({
        id: uid(),
        role: "ai",
        text: data.reply || "Confirmed and completed, sir."
      });
      scheduleCloudSync();
      renderActiveChat();
    }
  } catch (err) {
    if (conv) {
      conv.messages.push({
        id: uid(),
        role: "ai",
        text: `Confirmation error: ${err.message}`
      });
      renderActiveChat();
    }
  }
}

let isFlushingOfflinePromptQueue = false;

export async function flushOfflinePromptQueue() {
  if (typeof navigator !== "undefined" && !navigator.onLine) return false;
  if (isFlushingOfflinePromptQueue || state.isSending) return false;
  if (!Array.isArray(state.offlineQueue) || !state.offlineQueue.length) {
    updateOfflineQueueIndicator();
    return true;
  }

  isFlushingOfflinePromptQueue = true;
  setHudState("thinking");

  try {
    while (state.offlineQueue.length > 0) {
      if (typeof navigator !== "undefined" && !navigator.onLine) break;
      const item = state.offlineQueue[0];
      let conv = state.conversations.find((c) => c.id === item.convId) || getActiveConversation();
      if (!conv) {
        conv = createNewConversation(item.text?.slice(0, 42) || "New chat");
      }

      const userIdx = conv.messages.findIndex((m) => m.id === item.msgId);
      const historySlice = userIdx > 0 ? conv.messages.slice(0, userIdx) : conv.messages;
      const geminiHistory = historySlice
        .filter((m) => !m.pending && m.text)
        .slice(-14)
        .map((m) => ({
          role: m.role === "ai" ? "model" : "user",
          parts: [{ text: m.text }]
        }));

      let data = await queryWorkerChat({
        message: item.text,
        history: geminiHistory,
        attachments: item.attachments || [],
        attachment: item.attachments?.[0] || null,
        images: item.images || [],
        vaultContext: item.vaultContext || "",
        workspaceSnapshot: item.workspaceSnapshot || {},
        skills: getEnabledSkillsForPayload(),
        liveComms: Boolean(state.liveComms),
        needsTitle: Boolean(item.needsTitle)
      });

      const alreadyQueuedFallback = Boolean(
        data?.meta?.fallbackUsed || data?.meta?.rerouted || data?.meta?.readOnlyFallback
      );
      const isQueuedWorkersUncensored = data?.meta?.model === "workers-ai-uncensored";
      if (
        shouldUseLocalOllama(state.localOllamaUrl) &&
        !isQueuedWorkersUncensored &&
        (data?.meta?.fallbackError || (!alreadyQueuedFallback && isRefusalText(data?.reply)))
      ) {
        try {
          const localData = await queryLocalOllamaChat(
            { message: item.text, history: geminiHistory },
            { fallbackMode: true }
          );
          if (localData?.reply) {
            data = {
              ...data,
              reply: localData.reply,
              meta: { ...(data.meta || {}), ...(localData.meta || {}) }
            };
            delete data.meta.fallbackError;
          }
        } catch (localErr) {
          data = {
            ...data,
            reply: `${data?.reply || ""}\n\n> **Local Fallback Notice:** ${localErr.message}`.trim(),
            meta: {
              ...(data?.meta || {}),
              fallbackError: localErr.shortError || "Local Ollama unreachable"
            }
          };
        }
      }

      if (userIdx >= 0 && conv.messages[userIdx]) {
        conv.messages[userIdx].queuedOffline = false;
      }

      const queuedSources =
        Array.isArray(data.sources) && data.sources.length
          ? data.sources
          : Array.isArray(data.citations) && data.citations.length
          ? data.citations
          : undefined;
      const aiMsg = {
        id: uid(),
        role: "ai",
        text: stripSpokenTags(data.reply || "") || "I didn't receive a valid response, sir.",
        meta: data.meta || undefined,
        sources: queuedSources,
        citations: queuedSources,
        thinkingSteps: Array.isArray(data.meta?.thinkingSteps) ? data.meta.thinkingSteps : undefined,
        generatedImage: data.generatedImage || undefined,
        generatedSvg: data.generatedSvg || undefined
      };
      applyAssistantMeta(aiMsg, data.meta);

      if (userIdx >= 0) {
        conv.messages.splice(userIdx + 1, 0, aiMsg);
      } else {
        conv.messages.push(aiMsg);
      }

      if (data.chatTitle && typeof data.chatTitle === "string") {
        conv.title = data.chatTitle.trim();
        conv.hasSmartTitle = true;
      }
      conv.updatedAt = Date.now();

      state.offlineQueue.shift();
      persistOfflineQueue();
      updateOfflineQueueIndicator();
      saveLocalSnapshot();
      renderConversationList();
      renderActiveChat();

      if (aiMsg.text) {
        speakText(aiMsg.text);
      }
    }
    return state.offlineQueue.length === 0;
  } catch (err) {
    if (err.message === "UNAUTHORIZED" && typeof unauthorizedHandler === "function") {
      unauthorizedHandler("Session expired. Please sign in with your passcode.");
    }
    return false;
  } finally {
    isFlushingOfflinePromptQueue = false;
    setHudState("idle");
    updateOfflineQueueIndicator();
    scheduleCloudSync();
  }
}
