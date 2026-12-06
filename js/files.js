import { authFetch, MAX_FILE_CHARS } from "./state.js";

/* ================= INDEXEDDB MEDIA CACHE (jarvis-media-cache) ================= */
const MEDIA_DB_NAME = "jarvis-media-cache";
const MEDIA_DB_VERSION = 1;
const MEDIA_STORE = "media";

let mediaDbPromise = null;

function openMediaDb() {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  if (mediaDbPromise) return mediaDbPromise;
  mediaDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(MEDIA_DB_NAME, MEDIA_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: "mediaId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open media cache"));
  }).catch((err) => {
    mediaDbPromise = null;
    throw err;
  });
  return mediaDbPromise;
}

/**
 * Stores a media asset locally by mediaId.
 * Record: { mediaId, name, mimeType, kind, dataUrl, svg, content }
 */
export async function putCachedMedia(record) {
  if (!record || !record.mediaId) return null;
  try {
    const db = await openMediaDb();
    const payload = {
      mediaId: String(record.mediaId),
      name: record.name || "media",
      mimeType: record.mimeType || "",
      kind: record.kind || "",
      dataUrl: record.dataUrl || null,
      svg: record.svg || null,
      content: record.content || null,
      updatedAt: Date.now()
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(MEDIA_STORE, "readwrite");
      tx.objectStore(MEDIA_STORE).put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return payload;
  } catch {
    return null;
  }
}

export async function getCachedMedia(mediaId) {
  if (!mediaId) return null;
  try {
    const db = await openMediaDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(MEDIA_STORE, "readonly");
      const req = tx.objectStore(MEDIA_STORE).get(String(mediaId));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = src;
  });
}

export async function downscaleImageDataUrl(
  sourceDataUrl,
  { maxDimension = 1400, quality = 0.85 } = {}
) {
  const img = await loadImageElement(sourceDataUrl);
  const longestSide = Math.max(img.width || 1, img.height || 1);
  const scale = Math.min(1, maxDimension / longestSide);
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

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  return {
    dataUrl,
    data: dataUrl.includes(",") ? dataUrl.split(",")[1] : "",
    mimeType: "image/jpeg"
  };
}

export async function downscaleImageFile(file, opts) {
  const sourceDataUrl = await readFileAsDataUrl(file);
  return downscaleImageDataUrl(sourceDataUrl, opts);
}

async function uploadLargeMediaToWorker(file) {
  const res = await authFetch("/upload", {
    method: "POST",
    headers: {
      "X-File-Name": encodeURIComponent(file.name),
      "X-Mime-Type": file.type || "application/octet-stream"
    },
    body: file
  });
  if (res.status === 401) {
    throw new Error("UNAUTHORIZED");
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return {
    type: "file_uri",
    name: data.name || file.name,
    mimeType: data.mimeType || file.type,
    fileUri: data.fileUri
  };
}

export async function extractFilePayload(file) {
  const name = file.name;
  const mimeType = file.type || "application/octet-stream";

  if ((mimeType.startsWith("audio/") || mimeType.startsWith("video/")) && file.size > 0) {
    return await uploadLargeMediaToWorker(file);
  }

  if (mimeType.startsWith("image/")) {
    const dataUrl = await readFileAsDataUrl(file);
    const base64Data = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
    return {
      type: "inline",
      name,
      mimeType,
      data: base64Data,
      dataUrl,
      size: file.size
    };
  }

  if (name.toLowerCase().endsWith(".pptx") && window.JSZip) {
    const buf = await file.arrayBuffer();
    const zip = await window.JSZip.loadAsync(buf);
    const slideFiles = Object.keys(zip.files)
      .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
      .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));

    const slides = [];
    for (const sf of slideFiles) {
      const xml = await zip.files[sf].async("string");
      const plain = xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (plain) slides.push(`[Slide ${slides.length + 1}] ${plain}`);
    }

    const mediaFiles = Object.keys(zip.files)
      .filter((f) => /^ppt\/media\/.+\.(png|jpg|jpeg|webp)$/i.test(f))
      .slice(0, 12);

    const slideImages = [];
    for (let i = 0; i < mediaFiles.length; i++) {
      const mf = mediaFiles[i];
      const b64 = await zip.files[mf].async("base64");
      const ext = mf.split(".").pop().toLowerCase();
      slideImages.push({
        slideLabel: `Embedded Diagram ${i + 1}`,
        mimeType: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg",
        data: b64
      });
    }

    return {
      type: "pptx",
      name,
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      slideCount: slideFiles.length,
      slidesText: slides.join("\n").slice(0, MAX_FILE_CHARS),
      slideImages,
      size: file.size
    };
  }

  if (name.toLowerCase().endsWith(".pdf") || mimeType === "application/pdf") {
    if (window.pdfjsLib) {
      try {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        const buf = await file.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
        const maxPages = Math.min(pdf.numPages, 80);
        const pages = [];
        for (let p = 1; p <= maxPages; p++) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          const line = content.items.map((it) => it.str).join(" ");
          if (line.trim()) pages.push(`[Page ${p}] ${line.trim()}`);
        }
        const extracted = pages.join("\n").slice(0, MAX_FILE_CHARS);
        if (extracted) {
          return {
            type: "text",
            name,
            mimeType: "application/pdf",
            content: extracted,
            size: file.size
          };
        }
      } catch {
        // Fall through to inline PDF fallback if small enough
      }
    }
    if (file.size <= 4 * 1024 * 1024) {
      const dataUrl = await readFileAsDataUrl(file);
      return {
        type: "inline",
        name,
        mimeType: "application/pdf",
        data: dataUrl.includes(",") ? dataUrl.split(",")[1] : "",
        size: file.size
      };
    }
  }

  const text = await file.text();
  return {
    type: "text",
    name,
    mimeType: "text/plain",
    content: text.slice(0, MAX_FILE_CHARS),
    size: file.size
  };
}
