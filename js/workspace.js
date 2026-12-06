import { ASSISTANT_NAME, state, uid, recordDeletedSyncId } from "./state.js";
import { escapeHtml } from "./markdown.js";
import { $, copyToClipboard, updateWelcomeBriefing, confirmWorkspaceAction } from "./ui.js";
import { scheduleCloudSync } from "./sync.js";
import {
  vaultDelete,
  vaultList,
  vaultUpsert,
  vaultSearch,
  renderVaultCitations,
  studyVaultDelete
} from "./vault-api.js";
import { parseNaturalDateTime, formatDateLabel, toIsoDate } from "./date-parser.js";

export { vaultList, vaultUpsert, vaultDelete, vaultSearch, renderVaultCitations };

export function normalizeTodoItem(item = {}) {
  return {
    ...item,
    dueDate: item.dueDate || "",
    dueTime: item.dueTime || "",
    priority: (item.priority || "medium").toLowerCase(),
    notes: item.notes || "",
    tags: Array.isArray(item.tags) ? item.tags : [],
    subtasks: Array.isArray(item.subtasks) ? item.subtasks : []
  };
}

export function updateCounts() {
  const sOpen = state.schedule.filter((s) => !s.done).length;
  const tOpen = state.todos.filter((t) => !t.done).length;
  const n = state.notes.length;
  const v = state.vault.length;
  const sk = (state.skills || []).filter((s) => s && s.enabled !== false).length;
  if ($("nav-sched-count")) $("nav-sched-count").textContent = sOpen;
  if ($("nav-todo-count")) $("nav-todo-count").textContent = tOpen;
  if ($("nav-notes-count")) $("nav-notes-count").textContent = n;
  if ($("nav-vault-count")) $("nav-vault-count").textContent = v;
  if ($("nav-skills-count")) $("nav-skills-count").textContent = sk;
  if ($("hub-total-count")) $("hub-total-count").textContent = sOpen + tOpen + n + v + sk;
  if (typeof updateWelcomeBriefing === "function") updateWelcomeBriefing();
}

export function renderSchedule() {
  const list = $("sched-list");
  list.innerHTML = "";
  if (!state.schedule.length) {
    list.innerHTML = `<div class="empty-hint">No classes or deadlines added yet.</div>`;
    return;
  }
  state.schedule.forEach((item) => {
    const badgeLabel = item.category || item.tag || "Class";
    const timeLabel = item.date ? `${item.date} • ${item.time}` : item.time;
    const isDone = Boolean(item.done);
    const isJarvisMarked = isDone && item.completedBy === "jarvis";
    const checkTitle = isJarvisMarked
      ? `Marked done by ${ASSISTANT_NAME} — uncheck and re-check to verify`
      : isDone
      ? "Verified by you"
      : "Mark as accomplished";

    const card = document.createElement("div");
    card.className = "hub-card";
    card.innerHTML =
      `<div class="hub-card-top">` +
        `<div class="todo-row" style="flex: 1; min-width: 0;">` +
          `<input class="todo-check ${isJarvisMarked ? "jarvis-checked" : ""}" type="checkbox" ${isDone ? "checked" : ""} title="${checkTitle}" />` +
          `<span class="hub-card-title todo-text ${isDone ? "done" : ""}">${escapeHtml(item.title)}</span>` +
        `</div>` +
        `<span class="badge ${badgeLabel === "Exam" ? "danger" : badgeLabel === "Deadline" ? "amber" : ""}">${escapeHtml(badgeLabel)}</span>` +
      `</div>` +
      `<div class="kv-row"><span>${escapeHtml(timeLabel)}</span><button class="mini-del" type="button">&times;</button></div>`;
    card.querySelector(".todo-check").addEventListener("change", (e) => {
      item.done = e.target.checked;
      item.completedBy = e.target.checked ? "user" : null;
      item.updatedAt = Date.now();
      scheduleCloudSync();
      renderSchedule();
    });
    card.querySelector(".mini-del").addEventListener("click", async () => {
      const ok = await confirmWorkspaceAction({
        title: "Delete Schedule Item",
        summary: `Delete schedule item "${item.title || "Untitled"}"?`
      });
      if (!ok) return;
      recordDeletedSyncId(item.id);
      state.schedule = state.schedule.filter((x) => x.id !== item.id);
      scheduleCloudSync();
      renderSchedule();
    });
    list.appendChild(card);
  });
  if (typeof updateWelcomeBriefing === "function") updateWelcomeBriefing();
}

function isTaskOverdue(item, todayStr) {
  if (!item?.dueDate || item.done) return false;
  return item.dueDate < todayStr;
}

function updateTodoSummaryBadges() {
  const wrap = $("todo-summary-badges");
  if (!wrap) return;
  const todayStr = toIsoDate(new Date());
  let overdue = 0;
  let dueToday = 0;
  let upcoming = 0;

  for (const raw of state.todos) {
    const t = normalizeTodoItem(raw);
    if (t.done || !t.dueDate) continue;
    if (t.dueDate < todayStr) overdue++;
    else if (t.dueDate === todayStr) dueToday++;
    else upcoming++;
  }

  if (!overdue && !dueToday && !upcoming) {
    wrap.classList.add("hidden");
    wrap.innerHTML = "";
    return;
  }

  const pills = [];
  if (overdue) pills.push(`<span class="badge danger">${overdue} overdue</span>`);
  if (dueToday) pills.push(`<span class="badge amber">${dueToday} today</span>`);
  if (upcoming) pills.push(`<span class="badge">${upcoming} upcoming</span>`);
  wrap.innerHTML = pills.join("");
  wrap.classList.remove("hidden");
}

function createTodoCard(rawItem) {
  const item = Object.assign(rawItem, normalizeTodoItem(rawItem));
  const prio = item.priority;
  const isDone = Boolean(item.done);
  const isJarvisMarked = isDone && item.completedBy === "jarvis";
  const checkTitle = isJarvisMarked
    ? `Marked done by ${ASSISTANT_NAME} — uncheck and re-check to verify`
    : isDone
    ? "Verified by you"
    : "Mark task done";

  const todayStr = toIsoDate(new Date());
  const overdue = isTaskOverdue(item, todayStr);
  const dateLabel = item.dueDate || item.dueTime ? formatDateLabel(item.dueDate, item.dueTime) : "";
  const subTotal = item.subtasks.length;
  const subDone = item.subtasks.filter((s) => s.done).length;

  const metaChips = [];
  if (dateLabel) {
    metaChips.push(
      `<span class="task-meta-chip ${overdue ? "overdue" : ""}">${escapeHtml(dateLabel)}</span>`
    );
  }
  if (subTotal > 0) {
    metaChips.push(`<span class="task-meta-chip">${subDone}/${subTotal} subtasks</span>`);
  }
  for (const tag of item.tags.slice(0, 3)) {
    metaChips.push(`<span class="task-meta-chip tag">#${escapeHtml(tag)}</span>`);
  }

  const card = document.createElement("div");
  card.className = "hub-card task-card-clickable";
  card.innerHTML =
    `<div class="todo-row">` +
      `<input class="todo-check ${isJarvisMarked ? "jarvis-checked" : ""}" type="checkbox" ${isDone ? "checked" : ""} title="${checkTitle}" />` +
      `<span class="todo-text ${isDone ? "done" : ""}">${escapeHtml(item.text)}</span>` +
      `<span class="badge ${prio === "high" ? "amber" : ""}">${escapeHtml(prio)}</span>` +
      `<button class="mini-del" type="button" title="Delete task">&times;</button>` +
    `</div>` +
    (metaChips.length ? `<div class="task-meta-row">${metaChips.join("")}</div>` : "");

  card.querySelector(".todo-check").addEventListener("change", (e) => {
    item.done = e.target.checked;
    item.completedBy = e.target.checked ? "user" : null;
    item.updatedAt = Date.now();
    scheduleCloudSync();
    renderTodos();
    renderCalendar();
  });
  card.querySelector(".mini-del").addEventListener("click", async (e) => {
    e.stopPropagation();
    const ok = await confirmWorkspaceAction({
      title: "Delete Task",
      summary: `Delete task "${item.text || "Untitled"}"?`
    });
    if (!ok) return;
    recordDeletedSyncId(item.id);
    state.todos = state.todos.filter((x) => x.id !== item.id);
    scheduleCloudSync();
    renderTodos();
    renderCalendar();
  });
  card.addEventListener("click", (e) => {
    if (e.target.closest(".todo-check, .mini-del")) return;
    openTaskDetailModal(item);
  });

  return card;
}

export function renderTodos() {
  const list = $("todo-list");
  if (!list) return;
  list.innerHTML = "";
  const total = state.todos.length;
  const done = state.todos.filter((t) => t.done).length;
  $("todo-progress-label").textContent = `${done}/${total}`;
  $("todo-progress-fill").style.width = total ? `${Math.round((done / total) * 100)}%` : "0%";
  updateTodoSummaryBadges();

  if (!total) {
    list.innerHTML = `<div class="empty-hint">No action items yet.</div>`;
    return;
  }

  state.todos.forEach((item) => {
    list.appendChild(createTodoCard(item));
  });
}

/* ================= INTERACTIVE CALENDAR VIEW ================= */
let calCursor = new Date();
let calSelectedDate = toIsoDate(new Date());
let todoViewMode = "list"; // "list" | "calendar"

export function setTodoViewMode(mode) {
  todoViewMode = mode === "calendar" ? "calendar" : "list";
  const listBtn = $("todo-view-list-btn");
  const calBtn = $("todo-view-cal-btn");
  const calView = $("todo-calendar-view");
  const listEl = $("todo-list");

  if (listBtn) listBtn.classList.toggle("active", todoViewMode === "list");
  if (calBtn) calBtn.classList.toggle("active", todoViewMode === "calendar");
  if (calView) calView.classList.toggle("hidden", todoViewMode !== "calendar");
  if (listEl) listEl.classList.toggle("hidden", todoViewMode === "calendar");

  if (todoViewMode === "calendar") {
    renderCalendar();
  }
}

export function renderCalendar() {
  const grid = $("cal-grid");
  const monthLabel = $("cal-month-label");
  const agendaList = $("cal-agenda-list");
  const agendaTitle = $("cal-agenda-title");
  if (!grid || !monthLabel || !agendaList) return;

  const year = calCursor.getFullYear();
  const month = calCursor.getMonth();
  monthLabel.textContent = new Date(year, month, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric"
  });

  const firstDayOfMonth = new Date(year, month, 1);
  // Monday-first grid: Mon=0 .. Sun=6
  const startOffset = (firstDayOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = toIsoDate(new Date());

  // Map YYYY-MM-DD -> items
  const dateMap = new Map();
  const addToDateMap = (dateStr, entry) => {
    if (!dateStr) return;
    if (!dateMap.has(dateStr)) dateMap.set(dateStr, []);
    dateMap.get(dateStr).push(entry);
  };

  for (const raw of state.todos) {
    const t = normalizeTodoItem(raw);
    if (t.dueDate) addToDateMap(t.dueDate, { kind: "todo", item: t });
  }
  for (const s of state.schedule) {
    if (s.date) addToDateMap(s.date, { kind: "schedule", item: s });
  }

  grid.innerHTML = "";
  for (let i = 0; i < startOffset; i++) {
    const empty = document.createElement("div");
    empty.className = "cal-day empty";
    grid.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const entries = dateMap.get(dateStr) || [];
    const hasOverdue = entries.some((e) => e.kind === "todo" && isTaskOverdue(e.item, todayStr));
    const hasHigh = entries.some(
      (e) =>
        (e.kind === "todo" && !e.item.done && e.item.priority === "high") ||
        (e.kind === "schedule" && !e.item.done && e.item.category === "Exam")
    );
    const allDone = entries.length > 0 && entries.every((e) => e.item.done);

    const cell = document.createElement("button");
    cell.type = "button";
    cell.className =
      "cal-day" +
      (dateStr === todayStr ? " today" : "") +
      (dateStr === calSelectedDate ? " selected" : "");
    cell.innerHTML = `<span>${day}</span>`;

    if (entries.length) {
      const dot = document.createElement("span");
      dot.className =
        "cal-dot" +
        (hasOverdue ? " overdue" : hasHigh ? " high" : allDone ? " done" : "");
      cell.appendChild(dot);
    }

    cell.addEventListener("click", () => {
      calSelectedDate = dateStr;
      renderCalendar();
    });
    grid.appendChild(cell);
  }

  // Render Selected-Day Agenda
  const [sy, sm, sd] = calSelectedDate.split("-").map(Number);
  const selObj = new Date(sy, sm - 1, sd);
  if (agendaTitle) {
    agendaTitle.textContent =
      calSelectedDate === todayStr
        ? "Today's Agenda"
        : selObj.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }

  const agendaEntries = dateMap.get(calSelectedDate) || [];
  agendaList.innerHTML = "";
  if (!agendaEntries.length) {
    agendaList.innerHTML = `<div class="empty-hint">No tasks or events on this date.</div>`;
    return;
  }

  for (const entry of agendaEntries) {
    if (entry.kind === "todo") {
      agendaList.appendChild(createTodoCard(entry.item));
    } else {
      const s = entry.item;
      const card = document.createElement("div");
      card.className = "hub-card";
      card.innerHTML =
        `<div class="hub-card-top">` +
          `<span class="hub-card-title ${s.done ? "done" : ""}">${escapeHtml(s.title)}</span>` +
          `<span class="badge">${escapeHtml(s.category || "Event")}</span>` +
        `</div>` +
        `<div class="kv-row"><span>${escapeHtml(s.time || "Scheduled")}</span></div>`;
      agendaList.appendChild(card);
    }
  }
}

/* ================= TASK DETAIL MODAL ================= */
let activeDetailTaskId = null;
let detailDraftSubtasks = [];

function renderDetailSubtasks() {
  const list = $("task-detail-subtasks");
  if (!list) return;
  list.innerHTML = "";
  if (!detailDraftSubtasks.length) {
    list.innerHTML = `<div class="empty-hint" style="padding: 8px 0;">No subtasks yet</div>`;
    return;
  }
  detailDraftSubtasks.forEach((st, idx) => {
    const row = document.createElement("div");
    row.className = "task-subtask-row";
    row.innerHTML =
      `<input class="todo-check" type="checkbox" ${st.done ? "checked" : ""} />` +
      `<span class="todo-text ${st.done ? "done" : ""}">${escapeHtml(st.text)}</span>` +
      `<button class="mini-del" type="button">&times;</button>`;
    row.querySelector(".todo-check").addEventListener("change", (e) => {
      st.done = e.target.checked;
      renderDetailSubtasks();
    });
    row.querySelector(".mini-del").addEventListener("click", () => {
      detailDraftSubtasks.splice(idx, 1);
      renderDetailSubtasks();
    });
    list.appendChild(row);
  });
}

export function openTaskDetailModal(rawTask) {
  const modal = $("task-detail-modal");
  if (!modal || !rawTask) return;
  const task = normalizeTodoItem(rawTask);
  activeDetailTaskId = task.id;
  detailDraftSubtasks = task.subtasks.map((s) => ({ ...s }));

  $("task-detail-title").value = task.text || "";
  $("task-detail-date").value = task.dueDate || "";
  $("task-detail-time").value = task.dueTime || "";
  $("task-detail-priority").value = task.priority || "medium";
  $("task-detail-tags").value = task.tags.join(", ");
  $("task-detail-notes").value = task.notes || "";
  $("task-subtask-input").value = "";
  renderDetailSubtasks();
  modal.classList.remove("hidden");
}

export function closeTaskDetailModal() {
  const modal = $("task-detail-modal");
  if (modal) modal.classList.add("hidden");
  activeDetailTaskId = null;
  detailDraftSubtasks = [];
}

/* ================= LIVE NATURAL-LANGUAGE DATE PARSER WIRING ================= */
let taskUiInitialized = false;
let datePreviewDismissed = false;
let lastCapturedMeta = null;

function initBatch7Workspace() {
  if (taskUiInitialized) return;
  taskUiInitialized = true;

  const todoInput = $("todo-text");
  const todoForm = $("todo-form");
  const previewWrap = $("todo-date-preview");
  const previewText = $("todo-date-preview-text");
  const previewDismiss = $("todo-date-dismiss");

  const updateDatePreview = () => {
    if (!todoInput || !previewWrap || !previewText) return;
    if (datePreviewDismissed) {
      previewWrap.classList.add("hidden");
      return;
    }
    const parsed = parseNaturalDateTime(todoInput.value);
    if (parsed.hasMatch) {
      previewText.textContent = `Due: ${parsed.displayLabel}`;
      previewWrap.classList.remove("hidden");
    } else {
      previewWrap.classList.add("hidden");
    }
  };

  if (todoInput) {
    todoInput.addEventListener("input", () => {
      if (!todoInput.value.trim()) datePreviewDismissed = false;
      updateDatePreview();
    });
  }

  if (previewDismiss) {
    previewDismiss.addEventListener("click", () => {
      datePreviewDismissed = true;
      updateDatePreview();
    });
  }

  if (todoForm) {
    // Capture phase: strip matched date/time from #todo-text before app.js reads it
    todoForm.addEventListener(
      "submit",
      () => {
        lastCapturedMeta = null;
        if (!todoInput || datePreviewDismissed) return;
        const parsed = parseNaturalDateTime(todoInput.value);
        if (parsed.hasMatch) {
          lastCapturedMeta = {
            dueDate: parsed.dueDate || "",
            dueTime: parsed.dueTime || "",
            text: parsed.cleanedText,
            capturedAt: Date.now()
          };
          todoInput.value = parsed.cleanedText;
        }
      },
      true
    );

    // Bubble phase: enrich newly created todo item with parsed dueDate/dueTime.
    // The form submit handler in app.js is async (confirmation modal), so we
    // match the item by its captured text + creation timestamp instead of
    // assuming it is already state.todos[0].
    todoForm.addEventListener("submit", () => {
      const meta = lastCapturedMeta;
      lastCapturedMeta = null;
      datePreviewDismissed = false;
      if (previewWrap) previewWrap.classList.add("hidden");
      if (!meta) return;

      const targetText = String(meta.text || "").trim().toLowerCase();
      const applyMeta = () => {
        const target = state.todos.find(
          (t) =>
            String(t?.text || "").trim().toLowerCase() === targetText &&
            Number(t?.updatedAt || 0) >= meta.capturedAt
        );
        if (!target) return false;
        target.dueDate = meta.dueDate;
        target.dueTime = meta.dueTime;
        target.notes = target.notes || "";
        target.tags = Array.isArray(target.tags) ? target.tags : [];
        target.subtasks = Array.isArray(target.subtasks) ? target.subtasks : [];
        scheduleCloudSync();
        renderTodos();
        renderCalendar();
        return true;
      };

      queueMicrotask(() => {
        if (applyMeta()) return;
        // Retry briefly in case the async overwrite confirmation is still open.
        let attempts = 0;
        const timer = setInterval(() => {
          attempts += 1;
          if (applyMeta() || attempts >= 12) clearInterval(timer);
        }, 250);
      });
    });
  }

  // View toggle & Calendar controls
  $("todo-view-list-btn")?.addEventListener("click", () => setTodoViewMode("list"));
  $("todo-view-cal-btn")?.addEventListener("click", () => setTodoViewMode("calendar"));
  $("cal-prev-btn")?.addEventListener("click", () => {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1);
    renderCalendar();
  });
  $("cal-next-btn")?.addEventListener("click", () => {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1);
    renderCalendar();
  });
  $("cal-today-btn")?.addEventListener("click", () => {
    const now = new Date();
    calCursor = new Date(now.getFullYear(), now.getMonth(), 1);
    calSelectedDate = toIsoDate(now);
    renderCalendar();
  });

  // Task Detail Modal controls
  $("task-detail-close-btn")?.addEventListener("click", closeTaskDetailModal);
  $("task-detail-cancel-btn")?.addEventListener("click", closeTaskDetailModal);
  $("task-detail-modal")?.addEventListener("click", (e) => {
    if (e.target.id === "task-detail-modal") closeTaskDetailModal();
  });

  const addSubtask = () => {
    const input = $("task-subtask-input");
    const txt = (input?.value || "").trim();
    if (!txt) return;
    detailDraftSubtasks.push({ id: uid(), text: txt, done: false });
    input.value = "";
    renderDetailSubtasks();
  };
  $("task-subtask-add-btn")?.addEventListener("click", addSubtask);
  $("task-subtask-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addSubtask();
    }
  });

  $("task-detail-save-btn")?.addEventListener("click", () => {
    const target = state.todos.find((t) => t.id === activeDetailTaskId);
    if (!target) {
      closeTaskDetailModal();
      return;
    }
    const nextTitle = $("task-detail-title").value.trim();
    if (nextTitle) target.text = nextTitle;
    target.dueDate = $("task-detail-date").value || "";
    target.dueTime = $("task-detail-time").value || "";
    target.priority = $("task-detail-priority").value || "medium";
    target.tags = $("task-detail-tags")
      .value.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    target.notes = $("task-detail-notes").value || "";
    target.subtasks = detailDraftSubtasks.map((s) => ({ ...s }));
    target.updatedAt = Date.now();
    closeTaskDetailModal();
    scheduleCloudSync();
    renderTodos();
    renderCalendar();
  });

  $("task-detail-delete-btn")?.addEventListener("click", async () => {
    if (!activeDetailTaskId) return;
    const target = state.todos.find((t) => t.id === activeDetailTaskId);
    const ok = await confirmWorkspaceAction({
      title: "Delete Task",
      summary: `Delete task "${target?.text || "this task"}"?`
    });
    if (!ok) return;
    recordDeletedSyncId(activeDetailTaskId);
    state.todos = state.todos.filter((t) => t.id !== activeDetailTaskId);
    closeTaskDetailModal();
    scheduleCloudSync();
    renderTodos();
    renderCalendar();
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initBatch7Workspace);
} else {
  initBatch7Workspace();
}

export function renderNotes() {
  const list = $("notes-list");
  list.innerHTML = "";
  if (!state.notes.length) {
    list.innerHTML = `<div class="empty-hint">Save AI replies or jot down study notes here.</div>`;
    return;
  }
  state.notes.forEach((note) => {
    const noteText = note.content || note.body || "";
    const card = document.createElement("div");
    card.className = "hub-card";
    card.innerHTML =
      `<div class="hub-card-top"><div class="hub-card-title">${escapeHtml(note.title)}</div></div>` +
      `<div class="hub-card-sub">${escapeHtml(noteText)}</div>` +
      `<div class="mini-actions">` +
        `<button class="mini-btn copy-note-btn" type="button">Copy</button>` +
        `<button class="mini-del" type="button">&times;</button>` +
      `</div>`;
    card.querySelector(".copy-note-btn").addEventListener("click", (e) => {
      copyToClipboard(`${note.title}\n\n${noteText}`, e.target, "Copy");
    });
    card.querySelector(".mini-del").addEventListener("click", async () => {
      const ok = await confirmWorkspaceAction({
        title: "Delete Note",
        summary: `Delete note "${note.title || "Untitled"}"?`
      });
      if (!ok) return;
      recordDeletedSyncId(note.id);
      state.notes = state.notes.filter((x) => x.id !== note.id);
      scheduleCloudSync();
      renderNotes();
    });
    list.appendChild(card);
  });
}

export function renderVault() {
  const list = $("vault-list");
  list.innerHTML = "";
  if (!state.vault.length) {
    list.innerHTML = `<div class="empty-hint">Upload engineering PDFs, PPTX decks, or source files so ${escapeHtml(ASSISTANT_NAME)} can reference them in answers.</div>`;
    return;
  }
  state.vault.forEach((doc) => {
    const card = document.createElement("div");
    card.className = "hub-card";
    const chunkCount = Number(doc.chunkCount || (Array.isArray(doc.chunks) ? doc.chunks.length : 0));
    const chunkInfo = chunkCount ? ` · ${chunkCount} chunks` : "";
    card.innerHTML =
      `<div class="hub-card-top">` +
        `<div class="hub-card-title">${escapeHtml(doc.name)}</div>` +
        `<span class="badge">Indexed</span>` +
      `</div>` +
      `<div class="kv-row"><span>${doc.content ? doc.content.length.toLocaleString() : (doc.size || 0).toLocaleString()} chars${chunkInfo}</span><button class="mini-del" type="button">&times;</button></div>`;
    card.querySelector(".mini-del").addEventListener("click", async () => {
      const ok = await confirmWorkspaceAction({
        title: "Delete Study Vault Document",
        summary: `Remove "${doc.name || "document"}" from Study Vault?`
      });
      if (!ok) return;
      recordDeletedSyncId(doc.id);
      state.vault = state.vault.filter((x) => x.id !== doc.id);
      scheduleCloudSync();
      renderVault();
      // Also delete the separate-file Study Vault document if we have an id
      if (doc.id) {
        try { await studyVaultDelete(doc.id); } catch { /* non-fatal */ }
      }
    });
    list.appendChild(card);
  });
}
