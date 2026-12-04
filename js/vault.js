/**
 * Study Vault AI Memory & Lightweight Book/Document Indexing
 * Extracts chapter/topic structure, concise summary, and overlapping BM25-searchable chunks.
 */
import { state, uid, getAuthHeaders, MAX_FILE_CHARS } from "./state.js";
import { vaultList, vaultUpsert, vaultDelete, vaultSearch, renderVaultCitations } from "./vault-api.js";

export { vaultList, vaultUpsert, vaultDelete, vaultSearch, renderVaultCitations };

const CHUNK_TARGET_CHARS = 520;
const CHUNK_OVERLAP_CHARS = 80;
const MAX_CHUNKS_PER_DOC = 140;

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by",
  "is", "was", "are", "were", "be", "been", "being", "have", "has", "had", "do", "does",
  "did", "will", "would", "could", "should", "may", "might", "shall", "can", "i", "you",
  "he", "she", "it", "we", "they", "this", "that", "these", "those", "what", "which",
  "who", "when", "where", "why", "how", "all", "any", "each", "every", "some", "no"
]);

const VISION_MAX_DIMENSION = 1400;
const VISION_JPEG_QUALITY = 0.85;
const PDF_MAX_VISION_PAGES = 12;
const PDF_TEXT_PAGE_THRESHOLD = 40;

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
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

async function downscaleImageSource(sourceDataUrl) {
  const img = await loadImageElement(sourceDataUrl);
  const longestSide = Math.max(img.width || 1, img.height || 1);
  const scale = Math.min(1, VISION_MAX_DIMENSION / longestSide);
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

  const dataUrl = canvas.toDataURL("image/jpeg", VISION_JPEG_QUALITY);
  return {
    dataUrl,
    base64: dataUrl.includes(",") ? dataUrl.split(",")[1] : "",
    mimeType: "image/jpeg"
  };
}

async function analyzeImageWithVision(imageBase64, mimeType, prompt) {
  const base = String(state.apiUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("Worker URL is not configured.");
  const res = await fetch(`${base}/vision`, {
    method: "POST",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ imageBase64, mimeType, prompt })
  });
  if (res.status === 401) throw new Error("UNAUTHORIZED");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Vision HTTP ${res.status}`);
  return String(data?.description || data?.text || data?.result || "").trim();
}

function decodeHtmlEntities(text) {
  const named = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "–",
    mdash: "—"
  };
  return String(text || "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const isHex = entity[1] && entity[1].toLowerCase() === "x";
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function htmlToMarkdown(html) {
  let text = String(html || "");
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (m, level, content) => {
    return `\n\n${"#".repeat(Number(level))} ${content.replace(/<[^>]+>/g, "").trim()}\n\n`;
  });
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (m, content) => {
    return `\n- ${content.replace(/<[^>]+>/g, "").trim()}`;
  });
  text = text.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**");
  text = text.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|blockquote)>/gi, "\n\n");
  text = text.replace(/<\/tr>/gi, "\n");
  text = text.replace(/<\/t[dh]>/gi, " | ");
  text = text.replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text);
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

let mammothLoadingPromise = null;

function loadMammoth() {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  if (mammothLoadingPromise) return mammothLoadingPromise;
  mammothLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src =
      "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.13.0/mammoth.browser.min.js";
    script.onload = () => {
      if (window.mammoth) resolve(window.mammoth);
      else reject(new Error("Mammoth failed to initialize"));
    };
    script.onerror = () => reject(new Error("Failed to load Mammoth DOCX converter"));
    document.head.appendChild(script);
  });
  return mammothLoadingPromise;
}

let pdfModulePromise = null;

function loadPdfJs() {
  if (!pdfModulePromise) {
    pdfModulePromise = import(
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs"
    ).then((mod) => {
      const pdfjs =
        mod && typeof mod.getDocument === "function"
          ? mod
          : mod && mod.default && typeof mod.default.getDocument === "function"
          ? mod.default
          : mod;
      const worker = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";
      if (pdfjs?.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = worker;
      return pdfjs;
    });
  }
  return pdfModulePromise;
}

async function extractDocxText(file, report) {
  report("Loading DOCX converter...");
  const mammoth = await loadMammoth();
  report("Converting DOCX to Markdown...");
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.convertToHtml({ arrayBuffer });
  const markdown = htmlToMarkdown(result?.value || "");
  return markdown.slice(0, MAX_FILE_CHARS);
}

async function extractImageText(file, report) {
  report(`Analyzing ${file.name}...`);
  const sourceDataUrl = await fileToDataUrl(file);
  const processed = await downscaleImageSource(sourceDataUrl);
  if (!processed.base64) throw new Error("Image could not be encoded.");
  const description = await analyzeImageWithVision(
    processed.base64,
    processed.mimeType,
    [
      "Extract all study content from this image as clean Markdown.",
      "Transcribe every visible word, heading, equation/formula, diagram label, legend, table cell, chart title, axis label, and plotted data value.",
      "For charts or diagrams, describe the structure and reproduce the data series precisely."
    ].join(" ")
  );
  if (!description) throw new Error("Vision service returned no description.");
  return `[Image Study Material: ${file.name}]\n${description}`.slice(0, MAX_FILE_CHARS);
}

function reconstructPdfPageText(content) {
  const items = Array.isArray(content?.items) ? content.items : [];
  let output = "";
  let line = "";
  let lastY = null;

  const flushLine = () => {
    if (line.trim()) output += `${line.trim()}\n`;
    line = "";
  };

  for (const item of items) {
    if (!item || typeof item.str !== "string") continue;
    const y = Array.isArray(item.transform) ? item.transform[5] : null;
    if (lastY !== null && typeof y === "number" && Math.abs(y - lastY) > 2 && line.trim()) {
      flushLine();
    }
    line += item.str;
    if (item.hasEOL) {
      flushLine();
    } else if (item.str && !/\s$/.test(item.str)) {
      line += " ";
    }
    if (typeof y === "number") lastY = y;
  }
  flushLine();
  return output.trim();
}

async function pdfPageHasEmbeddedVisual(page, pdfjs) {
  try {
    const opList = await page.getOperatorList();
    const fnArray = Array.isArray(opList?.fnArray) ? opList.fnArray : [];
    const OPS = pdfjs?.OPS || {};
    const visualOps = [
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageMaskXObject
    ].filter((op) => typeof op === "number");
    if (!visualOps.length) return false;
    return fnArray.some((fn) => visualOps.includes(fn));
  } catch {
    return false;
  }
}

async function renderPdfPageToJpegBase64(page) {
  const baseViewport = page.getViewport({ scale: 1 });
  const longestSide = Math.max(baseViewport.width || 1, baseViewport.height || 1);
  const scale = Math.min(2, Math.max(1, VISION_MAX_DIMENSION / longestSide));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const dataUrl = canvas.toDataURL("image/jpeg", VISION_JPEG_QUALITY);
  return dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
}

async function extractPdfText(file, report) {
  report("Loading PDF engine...");
  const pdfjs = await loadPdfJs();
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages || 0;
  const sections = [];
  let visionPages = 0;

  try {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      report(`Extracting PDF page ${pageNumber}/${totalPages}...`);
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = reconstructPdfPageText(content);
      const charCount = pageText.replace(/\s+/g, "").length;
      const hasVisual = await pdfPageHasEmbeddedVisual(page, pdfjs);

      let section = `[Page ${pageNumber}]\n${pageText}`.trim();

      if ((hasVisual || charCount < PDF_TEXT_PAGE_THRESHOLD) && visionPages < PDF_MAX_VISION_PAGES) {
        report(`Analyzing page ${pageNumber} visuals/charts...`);
        try {
          const imageBase64 = await renderPdfPageToJpegBase64(page);
          const description = await analyzeImageWithVision(
            imageBase64,
            "image/jpeg",
            [
              `Analyze page ${pageNumber} of this PDF as study material.`,
              "Transcribe all visible text, equations and formulas, diagram labels, chart titles, axis values, legends, table data, and plotted series.",
              "Describe every diagram or chart precisely and return clean Markdown."
            ].join(" ")
          );
          if (description) {
            section += `\n\n[Visual / Chart Analysis — Page ${pageNumber}]\n${description}`;
          }
          visionPages++;
        } catch (err) {
          section += `\n\n[Visual / Chart Analysis — Page ${pageNumber}]\n(Visual extraction failed: ${err.message})`;
        }
      }

      if (section.trim()) sections.push(section);
      if (sections.join("\n\n").length >= MAX_FILE_CHARS) break;
    }
  } finally {
    try {
      await pdf.destroy?.();
    } catch {}
  }

  return sections.join("\n\n").slice(0, MAX_FILE_CHARS).trim();
}

export async function extractDocumentText(file, onProgress = null) {
  if (!file) return "";
  const report = (message) => {
    try {
      if (typeof onProgress === "function") onProgress(String(message || ""));
    } catch {}
  };

  const mimeType = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();

  if (mimeType.startsWith("image/") || /\.(png|jpe?g|webp)$/.test(name)) {
    return extractImageText(file, report);
  }
  if (name.endsWith(".pdf") || mimeType === "application/pdf") {
    return extractPdfText(file, report);
  }
  if (
    name.endsWith(".docx") ||
    mimeType.includes("officedocument.wordprocessingml") ||
    mimeType === "application/msword"
  ) {
    return extractDocxText(file, report);
  }

  report("Reading text file...");
  const text = await file.text();
  return String(text || "").slice(0, MAX_FILE_CHARS).trim();
}

function extractChaptersAndTopics(text) {
  const chapters = [];
  const seen = new Set();
  const lines = String(text || "").split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 120) continue;
    const isHeading =
      /^#{1,4}\s+\S/.test(line) ||
      /^(?:chapter|unit|module|section|part|lecture|lesson)\s+[0-9ivx]+/i.test(line) ||
      /^\[(?:page|slide)\s+\d+\]/i.test(line);
    if (!isHeading) continue;

    const cleaned = line
      .replace(/^#{1,4}\s+/, "")
      .replace(/^\[(?:page|slide)\s+\d+\]\s*/i, "")
      .trim();
    if (cleaned.length < 4 || cleaned.length > 95) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      chapters.push(cleaned);
    }
    if (chapters.length >= 16) break;
  }
  return chapters;
}

function buildStructuredSummary(name, text, chapters) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const lead = clean.slice(0, 320);
  const topicPart = chapters.length
    ? `Topics/Chapters: ${chapters.slice(0, 8).join(" • ")}. `
    : "";
  return `${name}: ${topicPart}${lead}${clean.length > 320 ? "..." : ""}`.slice(0, 720);
}

export function chunkVaultText(rawText, docId, name) {
  const text = String(rawText || "").trim();
  if (!text) return [];

  const sections = text
    .split(/(?=\n#{1,4}\s)|(?:\n{2,})|(?=\[(?:Page|Slide)\s+\d+\])/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let buffer = "";

  const pushChunk = () => {
    const clean = buffer.trim();
    if (!clean) return;
    chunks.push({
      docId,
      title: name,
      chunkIndex: chunks.length,
      snippet: clean.slice(0, 220),
      text: clean.slice(0, 680)
    });
  };

  for (const sec of sections) {
    if (chunks.length >= MAX_CHUNKS_PER_DOC) break;
    if (sec.length > CHUNK_TARGET_CHARS * 1.4) {
      if (buffer) {
        pushChunk();
        buffer = "";
      }
      for (let i = 0; i < sec.length && chunks.length < MAX_CHUNKS_PER_DOC; i += CHUNK_TARGET_CHARS - CHUNK_OVERLAP_CHARS) {
        buffer = sec.slice(i, i + CHUNK_TARGET_CHARS);
        pushChunk();
      }
      buffer = "";
      continue;
    }

    if (buffer.length + sec.length + 1 <= CHUNK_TARGET_CHARS) {
      buffer += (buffer ? " " : "") + sec;
    } else {
      pushChunk();
      const overlap = buffer.slice(-CHUNK_OVERLAP_CHARS).trim();
      buffer = (overlap ? overlap + " " : "") + sec;
    }
  }
  if (buffer && chunks.length < MAX_CHUNKS_PER_DOC) {
    pushChunk();
  }
  return chunks;
}

export function indexVaultDocument({ id = uid(), name = "Document", content = "" } = {}) {
  const text = String(content || "").trim();
  const chapters = extractChaptersAndTopics(text);
  const summary = buildStructuredSummary(name, text, chapters);
  const chunks = chunkVaultText(text, id, name);
  return {
    id,
    docId: id,
    name: String(name || "Document").trim(),
    size: text.length,
    summary,
    chapters,
    chunks,
    chunkCount: chunks.length,
    content: text.slice(0, 48000),
    updatedAt: Date.now()
  };
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

function extractCitationTags(text) {
  const source = String(text || "");
  const pages = [...source.matchAll(/\[(?:Page|Slide)\s+(\d+)\]/gi)].map(
    (m) => `[Page ${m[1]}]`
  );
  const tags = [...new Set(pages)];
  if (/\[Visual\s*\/\s*Chart Analysis[^\]]*\]/i.test(source)) {
    tags.push("[Visual / Chart Analysis]");
  }
  return tags.join(" ");
}

export function retrieveVaultMemoryContext(query, vaultDocs = state.vault, maxPassages = 5) {
  const docs = Array.isArray(vaultDocs) ? vaultDocs : [];
  if (!docs.length) return "";

  const q = String(query || "").trim();
  const qTokens = tokenize(q);

  if (!qTokens.length) {
    return docs
      .slice(0, 4)
      .map((d) => `[Vault Summary: ${d.name}]\n${d.summary || String(d.content || "").slice(0, 400)}`)
      .join("\n\n");
  }

  const allChunks = [];
  for (const doc of docs) {
    if (!doc) continue;
    const docChunks =
      Array.isArray(doc.chunks) && doc.chunks.length
        ? doc.chunks
        : doc.content
        ? chunkVaultText(doc.content, doc.id || doc.docId, doc.name)
        : [];

    for (const ch of docChunks) {
      allChunks.push({
        docName: doc.name || "Vault Document",
        summary: doc.summary || "",
        text: ch.text || ch.snippet || "",
        chunkIndex: ch.chunkIndex || 0
      });
    }
    if (!docChunks.length && doc.summary) {
      allChunks.push({
        docName: doc.name || "Vault Document",
        summary: doc.summary,
        text: doc.summary,
        chunkIndex: 0
      });
    }
  }

  if (!allChunks.length) return "";

  const qLower = q.toLowerCase();
  const uniqueQueryTokens = [...new Set(qTokens)];
  const totalDocs = allChunks.length;
  const chunkTokens = allChunks.map((c) => tokenize(c.text));
  const avgLen =
    chunkTokens.reduce((sum, tokens) => sum + tokens.length, 0) / Math.max(totalDocs, 1);

  const documentFrequency = {};
  for (const tokens of chunkTokens) {
    for (const token of new Set(tokens)) {
      documentFrequency[token] = (documentFrequency[token] || 0) + 1;
    }
  }

  const k1 = 1.5;
  const b = 0.75;

  const scored = allChunks.map((chunk, index) => {
    const tokens = chunkTokens[index];
    const tf = {};
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    const lengthNorm = tokens.length / Math.max(avgLen, 1);
    let score = 0;

    for (const qt of uniqueQueryTokens) {
      const f = tf[qt] || 0;
      if (!f) continue;
      const df = documentFrequency[qt] || 0;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * lengthNorm)));
    }

    const textLower = chunk.text.toLowerCase();
    if (qLower && textLower.includes(qLower)) score += 5.0;
    if (qLower && chunk.docName.toLowerCase().includes(qLower)) score += 3.0;
    if (/\[Visual\s*\/\s*Chart Analysis/i.test(chunk.text)) score += 1.25;
    if (/\[(?:Page|Slide)\s+\d+\]/i.test(chunk.text)) score += 0.5;

    return { ...chunk, score };
  });

  const top = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPassages);

  if (!top.length) {
    return docs
      .slice(0, 3)
      .map((d) => `[Vault Index: ${d.name}]\n${d.summary || String(d.content || "").slice(0, 420)}`)
      .join("\n\n");
  }

  return top
    .map((hit, i) => {
      const citations = extractCitationTags(hit.text);
      const citationSuffix = citations ? ` ${citations}` : "";
      return `[Vault Memory §${i + 1}: ${hit.docName}${citationSuffix}]\n${hit.text}`;
    })
    .join("\n\n");
}
