/**
 * In-App Skills & Tools Manager + File / GitHub Importer
 * Supports OpenCode / Claude Code SKILL.md YAML frontmatter, .txt, .json, .zip, and GitHub URLs.
 */
import { state, uid, recordDeletedSyncId } from "./state.js";
import { escapeHtml } from "./markdown.js";
import { $, confirmWorkspaceAction } from "./ui.js";
import { scheduleCloudSync } from "./sync.js";

let editingSkillId = null;

export function parseSkillMarkdown(rawText, fallbackName = "Imported Skill") {
  const raw = String(rawText || "").replace(/^\uFEFF/, "").trim();
  if (!raw) return null;

  let name = fallbackName;
  let description = "";
  let webhookUrl = "";
  let webhookMethod = "POST";
  let body = raw;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const frontmatter = fmMatch[1];
    body = (fmMatch[2] || "").trim();
    for (const line of frontmatter.split(/\r?\n/)) {
      const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim().replace(/^["']|["']$/g, "");
      if (key === "name" && val) name = val;
      else if (key === "description" && val) description = val;
      else if ((key === "webhook" || key === "webhook_url" || key === "url") && /^https?:\/\//i.test(val)) {
        webhookUrl = val;
      } else if ((key === "method" || key === "webhook_method") && val) {
        webhookMethod = val.toUpperCase() === "GET" ? "GET" : "POST";
      }
    }
  } else {
    const h1 = raw.match(/^#\s+(.+)$/m);
    if (h1 && h1[1]) {
      name = h1[1].trim();
    }
  }

  return {
    name: String(name || fallbackName).trim().slice(0, 80),
    description: String(description || "").trim().slice(0, 200),
    instructions: body || raw,
    webhookUrl,
    webhookMethod
  };
}

function normalizeSkillRecord(raw, defaults = {}) {
  const id = String(raw?.id || uid()).trim();
  return {
    id,
    name: String(raw?.name || defaults.name || "Untitled Skill").trim(),
    description: String(raw?.description || defaults.description || "").trim(),
    instructions: String(raw?.instructions || raw?.content || defaults.instructions || "").trim(),
    webhookUrl: String(raw?.webhookUrl || raw?.webhook || defaults.webhookUrl || "").trim(),
    webhookMethod:
      String(raw?.webhookMethod || defaults.webhookMethod || "POST").toUpperCase() === "GET"
        ? "GET"
        : "POST",
    enabled: raw?.enabled !== false,
    sourceType: String(raw?.sourceType || defaults.sourceType || "manual"),
    sourceUrl: String(raw?.sourceUrl || defaults.sourceUrl || "").trim(),
    updatedAt: Number(raw?.updatedAt || Date.now())
  };
}

export function upsertSkillRecord(record) {
  const normalized = normalizeSkillRecord(record);
  if (!normalized.name || (!normalized.instructions && !normalized.webhookUrl)) return null;

  const existingIdx = state.skills.findIndex(
    (s) =>
      s.id === normalized.id ||
      String(s.name || "").trim().toLowerCase() === normalized.name.toLowerCase()
  );
  if (existingIdx >= 0) {
    const prev = state.skills[existingIdx];
    state.skills[existingIdx] = {
      ...prev,
      ...normalized,
      id: prev.id,
      updatedAt: Date.now()
    };
  } else {
    state.skills.unshift(normalized);
  }
  scheduleCloudSync();
  renderSkills();
  return normalized;
}

export function getEnabledSkillsForPayload() {
  return (Array.isArray(state.skills) ? state.skills : [])
    .filter((s) => s && s.enabled !== false && (s.instructions || s.content || s.webhookUrl))
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description || "",
      instructions: (s.instructions || s.content || "").slice(0, 4000),
      webhookUrl: s.webhookUrl || "",
      webhookMethod: s.webhookMethod || "POST",
      enabled: true
    }));
}

function setSkillImportStatus(msg, isError = false) {
  const el = $("skill-import-status");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.style.color = isError ? "var(--danger)" : "var(--emerald)";
  el.classList.remove("hidden");
}

export async function importSkillFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return 0;

  let imported = 0;
  for (const file of files) {
    const lower = file.name.toLowerCase();
    const baseTitle = file.name.replace(/\.[^.]+$/, "");

    if (lower.endsWith(".zip")) {
      if (!window.JSZip) {
        setSkillImportStatus("JSZip library is still loading. Try again in a moment.", true);
        continue;
      }
      const buf = await file.arrayBuffer();
      const zip = await window.JSZip.loadAsync(buf);
      const entries = Object.keys(zip.files).filter((path) => {
        if (zip.files[path].dir) return false;
        const pLower = path.toLowerCase();
        return pLower.endsWith("skill.md") || pLower.endsWith(".md") || pLower.endsWith(".json");
      });

      // Prioritize SKILL.md files first inside zip packages
      entries.sort((a, b) => {
        const aSkill = /skill\.md$/i.test(a) ? 0 : 1;
        const bSkill = /skill\.md$/i.test(b) ? 0 : 1;
        return aSkill - bSkill;
      });

      for (const path of entries) {
        const text = await zip.files[path].async("string");
        if (path.toLowerCase().endsWith(".json")) {
          const parsed = JSON.parse(text);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of list) {
            if (upsertSkillRecord({ ...item, sourceType: "zip" })) imported++;
          }
        } else {
          const folderHint = path.split("/").slice(-2, -1)[0] || baseTitle;
          const parsed = parseSkillMarkdown(text, folderHint);
          if (parsed && upsertSkillRecord({ ...parsed, sourceType: "zip" })) imported++;
        }
      }
      continue;
    }

    const text = await file.text();
    if (lower.endsWith(".json")) {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        if (upsertSkillRecord({ ...item, sourceType: "file" })) imported++;
      }
    } else {
      const parsed = parseSkillMarkdown(text, baseTitle);
      if (parsed && upsertSkillRecord({ ...parsed, sourceType: "file" })) imported++;
    }
  }

  setSkillImportStatus(
    imported
      ? `Imported ${imported} skill${imported === 1 ? "" : "s"} into library.`
      : "No valid skills found in selected file(s).",
    imported === 0
  );
  return imported;
}

function buildGitHubCandidateUrls(rawUrl) {
  const input = String(rawUrl || "").trim();
  if (!input) return [];

  if (input.includes("raw.githubusercontent.com/")) {
    return [input];
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return [];
  }

  if (!/github\.com$/i.test(parsed.hostname)) {
    return [input];
  }

  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return [];
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");

  // Case 1: /owner/repo/blob/<branch>/<path...>
  if (parts[2] === "blob" && parts.length >= 5) {
    const branch = parts[3];
    const filePath = parts.slice(4).join("/");
    return [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`];
  }

  // Case 2: /owner/repo/tree/<branch>/<subpath...>
  if (parts[2] === "tree" && parts.length >= 4) {
    const branch = parts[3];
    const subPath = parts.slice(4).join("/");
    const prefix = subPath ? `${subPath}/` : "";
    return [
      `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${prefix}SKILL.md`,
      `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${prefix}skill.md`,
      `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${prefix}README.md`
    ];
  }

  // Case 3: Repo root /owner/repo
  return [
    `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/main/skill.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`,
    `https://api.github.com/repos/${owner}/${repo}/contents`
  ];
}

export async function importSkillFromGitHubUrl(rawUrl) {
  const candidates = buildGitHubCandidateUrls(rawUrl);
  if (!candidates.length) {
    setSkillImportStatus("Enter a valid GitHub repository or SKILL.md URL.", true);
    return null;
  }

  setSkillImportStatus("Fetching skill from GitHub...");
  let importedCount = 0;

  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;

      if (url.startsWith("https://api.github.com/repos/")) {
        const items = await res.json();
        if (Array.isArray(items)) {
          const skillFiles = items.filter(
            (it) => it.type === "file" && /(?:skill\.md|\.md)$/i.test(it.name) && it.download_url
          );
          skillFiles.sort((a, b) => (/skill\.md$/i.test(a.name) ? -1 : /skill\.md$/i.test(b.name) ? 1 : 0));
          for (const sf of skillFiles.slice(0, 3)) {
            const rawRes = await fetch(sf.download_url);
            if (!rawRes.ok) continue;
            const rawText = await rawRes.text();
            const parsed = parseSkillMarkdown(rawText, sf.name.replace(/\.md$/i, ""));
            if (parsed && upsertSkillRecord({ ...parsed, sourceType: "github", sourceUrl: rawUrl })) {
              importedCount++;
              break;
            }
          }
        }
        if (importedCount > 0) break;
        continue;
      }

      const rawText = await res.text();
      if (!rawText.trim()) continue;
      if (url.toLowerCase().endsWith(".json")) {
        const parsedJson = JSON.parse(rawText);
        const list = Array.isArray(parsedJson) ? parsedJson : [parsedJson];
        for (const item of list) {
          if (upsertSkillRecord({ ...item, sourceType: "github", sourceUrl: rawUrl })) {
            importedCount++;
          }
        }
      } else {
        const repoFallback = rawUrl.split("/").filter(Boolean).pop() || "GitHub Skill";
        const parsed = parseSkillMarkdown(rawText, repoFallback);
        if (parsed && upsertSkillRecord({ ...parsed, sourceType: "github", sourceUrl: rawUrl })) {
          importedCount++;
        }
      }
      if (importedCount > 0) break;
    } catch {}
  }

  if (importedCount > 0) {
    setSkillImportStatus(`Imported ${importedCount} skill from GitHub.`);
    const urlInput = $("skill-github-url");
    if (urlInput) urlInput.value = "";
  } else {
    setSkillImportStatus("Could not find a valid SKILL.md or skill file at that URL.", true);
  }
  return importedCount;
}

function populateSkillFormForEdit(skill) {
  editingSkillId = skill.id;
  if ($("skill-name-input")) $("skill-name-input").value = skill.name || "";
  if ($("skill-desc-input")) $("skill-desc-input").value = skill.description || "";
  if ($("skill-instructions-input")) {
    $("skill-instructions-input").value = skill.instructions || skill.content || "";
  }
  if ($("skill-webhook-input")) $("skill-webhook-input").value = skill.webhookUrl || "";
  if ($("skill-method-select")) $("skill-method-select").value = skill.webhookMethod || "POST";
  const submitBtn = $("skill-save-btn");
  if (submitBtn) submitBtn.textContent = "Update Skill";
  $("skill-cancel-edit-btn")?.classList.remove("hidden");
  $("skill-name-input")?.focus();
}

export function resetSkillForm() {
  editingSkillId = null;
  if ($("skill-name-input")) $("skill-name-input").value = "";
  if ($("skill-desc-input")) $("skill-desc-input").value = "";
  if ($("skill-instructions-input")) $("skill-instructions-input").value = "";
  if ($("skill-webhook-input")) $("skill-webhook-input").value = "";
  if ($("skill-method-select")) $("skill-method-select").value = "POST";
  const submitBtn = $("skill-save-btn");
  if (submitBtn) submitBtn.textContent = "Save Skill";
  $("skill-cancel-edit-btn")?.classList.add("hidden");
}

export function renderSkills() {
  const list = $("skills-list");
  if (!list) return;
  list.innerHTML = "";

  const skills = Array.isArray(state.skills) ? state.skills : [];
  const navCount = $("nav-skills-count");
  if (navCount) {
    navCount.textContent = String(skills.filter((s) => s && s.enabled !== false).length);
  }

  if (!skills.length) {
    list.innerHTML =
      `<div class="empty-hint">No custom skills yet. Create one below or import a SKILL.md / ZIP / GitHub repo.</div>`;
    return;
  }

  skills.forEach((raw) => {
    const skill = normalizeSkillRecord(raw);
    const card = document.createElement("div");
    card.className = "hub-card";

    const enabled = skill.enabled !== false;
    const preview = (skill.description || skill.instructions || "").slice(0, 150);
    const pills = [
      `<span class="skill-source-pill">${escapeHtml(skill.sourceType || "manual")}</span>`
    ];
    if (skill.webhookUrl) {
      pills.push(`<span class="skill-source-pill">Webhook (${escapeHtml(skill.webhookMethod)})</span>`);
    }

    card.innerHTML =
      `<div class="skill-card-head">` +
        `<div class="hub-card-title" style="min-width:0; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(skill.name)}</div>` +
        `<label class="hud-switch" title="${enabled ? "Disable skill" : "Enable skill"}">` +
          `<input class="skill-enable-toggle" type="checkbox" ${enabled ? "checked" : ""} />` +
          `<span class="hud-switch-slider"></span>` +
        `</label>` +
      `</div>` +
      (preview ? `<div class="hub-card-sub">${escapeHtml(preview)}${preview.length >= 150 ? "..." : ""}</div>` : "") +
      `<div class="skill-meta-pills">${pills.join("")}</div>` +
      `<div class="skill-actions-row">` +
        `<span class="nav-count">${enabled ? "Active" : "Paused"}</span>` +
        `<div class="skill-btn-group">` +
          `<button class="mini-btn skill-edit-btn" type="button">Edit</button>` +
          `<button class="mini-del skill-del-btn" type="button" title="Delete skill">&times;</button>` +
        `</div>` +
      `</div>`;

    card.querySelector(".skill-enable-toggle").addEventListener("change", (e) => {
      raw.enabled = e.target.checked;
      raw.updatedAt = Date.now();
      scheduleCloudSync();
      renderSkills();
    });

    card.querySelector(".skill-edit-btn").addEventListener("click", () => {
      populateSkillFormForEdit(skill);
    });

    card.querySelector(".skill-del-btn").addEventListener("click", async () => {
      const ok = await confirmWorkspaceAction({
        title: "Delete Skill",
        summary: `Delete skill "${skill.name}"?`
      });
      if (!ok) return;
      recordDeletedSyncId(skill.id);
      state.skills = state.skills.filter((x) => x.id !== skill.id);
      if (editingSkillId === skill.id) resetSkillForm();
      scheduleCloudSync();
      renderSkills();
    });

    list.appendChild(card);
  });
}

export function initSkillsManager() {
  const form = $("skill-form");
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = ($("skill-name-input")?.value || "").trim();
      const description = ($("skill-desc-input")?.value || "").trim();
      const instructions = ($("skill-instructions-input")?.value || "").trim();
      const webhookUrl = ($("skill-webhook-input")?.value || "").trim();
      const webhookMethod = $("skill-method-select")?.value || "POST";
      if (!name || (!instructions && !webhookUrl)) return;

      const existing = state.skills.find(
        (s) =>
          s.id === editingSkillId ||
          String(s.name || "").trim().toLowerCase() === name.toLowerCase()
      );
      if (existing) {
        const ok = await confirmWorkspaceAction({
          title: "Overwrite Skill",
          summary: `Overwrite existing skill "${existing.name}"?`
        });
        if (!ok) return;
      }

      upsertSkillRecord({
        id: editingSkillId || uid(),
        name,
        description,
        instructions,
        webhookUrl,
        webhookMethod,
        enabled: true,
        sourceType: webhookUrl ? "webhook" : "manual"
      });
      resetSkillForm();
    });
  }

  $("skill-cancel-edit-btn")?.addEventListener("click", resetSkillForm);

  $("skill-upload-btn")?.addEventListener("click", () => {
    $("skill-file-input")?.click();
  });

  $("skill-file-input")?.addEventListener("change", async (e) => {
    if (e.target.files?.length) {
      await importSkillFiles(e.target.files);
      e.target.value = "";
    }
  });

  $("skill-github-import-btn")?.addEventListener("click", async () => {
    const url = ($("skill-github-url")?.value || "").trim();
    await importSkillFromGitHubUrl(url);
  });

  renderSkills();
}
