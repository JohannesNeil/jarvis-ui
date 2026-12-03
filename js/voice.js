/* =============================================================================
   J.A.R.V.I.S. VOICE STT & TTS MODULE
   Zero-dependency Web Speech API (SpeechRecognition + speechSynthesis)
   ============================================================================= */

import { state, STORAGE_KEYS } from "./state.js";
import { setHudState } from "./hud.js";

const SpeechRecognitionCtor =
  typeof window !== "undefined"
    ? window.SpeechRecognition || window.webkitSpeechRecognition || null
    : null;

const MALE_VOICE_PRIORITY = [
  { pattern: /google\s+uk\s+english\s+male/i, score: 1200 },
  { pattern: /\bdaniel\b/i, score: 1050 },
  { pattern: /\barthur\b/i, score: 1020 },
  { pattern: /\boliver\b/i, score: 990 },
  { pattern: /\bgeorge\b/i, score: 970 },
  { pattern: /\bryan\b/i, score: 950 },
  { pattern: /\bguy\b/i, score: 920 },
  { pattern: /\balfie\b/i, score: 890 },
  { pattern: /\bthomas\b/i, score: 870 },
  { pattern: /\bbrian\b/i, score: 850 },
  { pattern: /\bmatthew\b/i, score: 830 },
  { pattern: /\bdavid\b/i, score: 810 },
  { pattern: /\bmale\b/i, score: 780 }
];

const FEMALE_VOICE_PENALTY_RE =
  /\b(female|hazel|susan|serena|kate|martha|sonia|libby|maisie|samantha|victoria|zira|jenny|aria|ava|emma|michelle|karen|moira|tessa|fiona|cortana|eva|helena)\b/i;

let recognition = null;
let isListening = false;
let wantListening = false;
let recognitionActive = false;
let recognitionStarting = false;
let pendingHoldSubmit = false;
let restartTimer = null;
let holdSubmitFallbackTimer = null;
let isSpeaking = false;
let basePromptText = "";
let finalTranscript = "";
let interimTranscript = "";
let activeUtterance = null;
let toastTimer = null;
let speechSessionId = 0;
let keepAliveTimer = null;
let sentenceWatchdogTimer = null;
let liveCommsSilenceTimer = null;
let androidMicPrimed = false;
let ttsUnlocked = false;
let cachedVoices = [];
let isBraveBrowser =
  typeof navigator !== "undefined" && /Brave/i.test(navigator.userAgent || "");

const LIVE_COMMS_SILENCE_MS = 1450;
const WAKE_BARGE_IN_RE = /\b(jarvis|service|jarves|jarvas|jervis)\b/i;

function $(id) {
  return document.getElementById(id);
}

export function isAndroidDevice() {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "");
}

function normalizeLangTag(lang) {
  return String(lang || "").replace(/_/g, "-").trim().toLowerCase();
}

export function normalizeVoiceTranscript(rawText) {
  let text = String(rawText || "");
  if (!text.trim()) return "";

  // Normalize common leading wake mishearings (e.g. "service" -> "Jarvis")
  text = text.replace(
    /^(\s*(?:(?:hey|hi|ok|okay)\s+)?)service\b/i,
    "$1Jarvis"
  );
  text = text.replace(
    /^(\s*(?:(?:hey|hi|ok|okay)\s+)?)(?:jarves|jarvas|jervis)\b/i,
    "$1Jarvis"
  );

  // Normalize "bolt" -> "vault" in Study Vault queries
  text = text.replace(
    /\b(study|my|the|in|from|into|to|quiz|search|check|open|upload|save|about|on)\s+bolt\b/gi,
    "$1 vault"
  );
  text = text.replace(
    /\bbolt\s+(query|queries|note|notes|file|files|document|documents|doc|docs|quiz|material|materials|rag)\b/gi,
    "vault $1"
  );
  if (/\b(vault|study|quiz|notes|document|documents|pdf|rag)\b/i.test(text)) {
    text = text.replace(/\bbolt\b/gi, "vault");
  }

  return text.replace(/\s+/g, " ").trim();
}

function setVoiceStatusPill(text) {
  let pill = $("voice-status-pill");
  if (!text) {
    if (pill) pill.classList.add("hidden");
    return;
  }
  if (!pill) {
    const dock = document.querySelector(".input-dock");
    if (!dock) return;
    pill = document.createElement("div");
    pill.id = "voice-status-pill";
    pill.className = "voice-status-pill hidden";
    pill.setAttribute("role", "status");
    pill.setAttribute("aria-live", "polite");
    dock.prepend(pill);
  }
  pill.textContent = text;
  pill.classList.remove("hidden");
}

function writePromptTranscript() {
  const promptEl = $("prompt-input");
  if (!promptEl) return;
  const rawCombined = (finalTranscript + (interimTranscript ? " " + interimTranscript : "")).trim();
  const normalizedSpeech = normalizeVoiceTranscript(rawCombined);
  promptEl.value = basePromptText
    ? normalizedSpeech
      ? `${basePromptText} ${normalizedSpeech}`
      : basePromptText
    : normalizedSpeech;
  promptEl.dispatchEvent(new Event("input", { bubbles: true }));
}

function submitComposerIfReady() {
  const promptEl = $("prompt-input");
  if (!promptEl) return;
  const normalized = normalizeVoiceTranscript(promptEl.value);
  if (normalized !== promptEl.value.trim()) {
    promptEl.value = normalized;
    promptEl.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (!promptEl.value.trim()) return;
  const chatForm = $("chat-form");
  if (chatForm && typeof chatForm.requestSubmit === "function") {
    chatForm.requestSubmit();
    return;
  }
  const sendBtn = $("send-btn");
  if (sendBtn && !sendBtn.disabled && !sendBtn.classList.contains("is-streaming")) {
    sendBtn.click();
  }
}

export function showVoiceNotice(message, isError = false) {
  if (!message) return;
  let toast = $("voice-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "voice-toast";
    toast.className = "voice-toast hidden";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.toggle("is-error", Boolean(isError));
  toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 4800);
}

function updateVoiceHudOverlay() {
  const overlay = $("voice-hud-overlay");
  if (!overlay) return;
  const welcome = $("welcome-view");
  const welcomeVisible =
    welcome && !welcome.classList.contains("hidden") && welcome.offsetParent !== null;
  const shouldShow = (isListening || isSpeaking || state.liveComms) && !welcomeVisible;
  overlay.classList.toggle("hidden", !shouldShow);

  const stateText = $("voice-hud-state-text");
  if (stateText) {
    if (isSpeaking) {
      stateText.textContent = state.liveComms ? "LIVE • SPEAKING" : "SPEAKING";
    } else if (isListening) {
      stateText.textContent = state.liveComms ? "LIVE COMMS • LISTENING" : "LISTENING";
    } else if (state.liveComms) {
      stateText.textContent = "LIVE COMMS • STANDBY";
    } else {
      stateText.textContent = "CORE ONLINE";
    }
  }
}

function updateVoiceButtonsUI() {
  const liveBtn = $("live-comms-btn");
  if (liveBtn) {
    liveBtn.classList.toggle("active", Boolean(state.liveComms));
    liveBtn.setAttribute("aria-pressed", String(Boolean(state.liveComms)));
    if (!SpeechRecognitionCtor) {
      liveBtn.disabled = true;
      liveBtn.title = "Live Comms unavailable in this browser";
    } else {
      liveBtn.disabled = false;
      liveBtn.title = state.liveComms
        ? "Live Comms active — tap to end hands-free session"
        : "Live Comms (Hands-free two-way voice with auto-send)";
    }
  }

  const micBtn = $("mic-btn");
  if (micBtn) {
    micBtn.classList.toggle("is-listening", isListening);
    micBtn.setAttribute("aria-pressed", String(isListening));
    if (!SpeechRecognitionCtor) {
      micBtn.classList.add("is-unsupported");
      micBtn.setAttribute("aria-disabled", "true");
      micBtn.title = "Voice input not supported in this browser";
    } else {
      micBtn.classList.remove("is-unsupported");
      micBtn.removeAttribute("aria-disabled");
      micBtn.title = isListening
        ? "Tap to stop listening"
        : "Tap for continuous voice, or press & hold to send on release";
    }
  }

  const toggleBtn = $("voice-toggle-btn");
  if (toggleBtn) {
    toggleBtn.classList.toggle("active", Boolean(state.voiceOutput));
    toggleBtn.setAttribute("aria-pressed", String(Boolean(state.voiceOutput)));
    toggleBtn.title = state.voiceOutput ? "Voice Output (TTS): ON" : "Voice Output (TTS): OFF";
  }

  const settingsToggle = $("voice-output-toggle");
  if (settingsToggle) {
    settingsToggle.checked = Boolean(state.voiceOutput);
  }

  const stopBtn = $("voice-stop-btn");
  if (stopBtn) {
    stopBtn.classList.toggle("hidden", !isSpeaking);
  }

  updateVoiceHudOverlay();
}

export function refreshAvailableVoices() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  try {
    const list = window.speechSynthesis.getVoices?.() || [];
    if (list.length > 0) {
      cachedVoices = list;
    }
  } catch {}
  return cachedVoices;
}

export function getAvailableVoices() {
  return refreshAvailableVoices();
}

function scoreVoiceForJarvis(voice) {
  if (!voice) return -9999;
  const name = String(voice.name || "");
  const lang = normalizeLangTag(voice.lang);
  let score = 0;

  if (lang.startsWith("en-gb")) score += 320;
  else if (lang.startsWith("en-au") || lang.startsWith("en-ie")) score += 160;
  else if (lang.startsWith("en-us") || lang.startsWith("en-ca")) score += 130;
  else if (lang.startsWith("en")) score += 80;
  else score -= 400;

  for (const entry of MALE_VOICE_PRIORITY) {
    if (entry.pattern.test(name)) {
      score += entry.score;
      break;
    }
  }

  if (FEMALE_VOICE_PENALTY_RE.test(name)) {
    score -= 600;
  }

  if (/\b(natural|online|neural|enhanced|google)\b/i.test(name)) {
    score += 45;
  }
  if (voice.localService) {
    score += 10;
  }

  return score;
}

export function resolveSelectedVoice(overrideUri = state.voiceUri) {
  const voices = refreshAvailableVoices();
  if (!voices.length) return null;

  const targetUri = String(overrideUri || "").trim();
  if (targetUri) {
    const exact = voices.find((v) => v.voiceURI === targetUri || v.name === targetUri);
    if (exact) return exact;
  }

  const sorted = [...voices].sort((a, b) => scoreVoiceForJarvis(b) - scoreVoiceForJarvis(a));
  return sorted[0] || voices[0];
}

export function setSelectedVoiceUri(uri) {
  state.voiceUri = String(uri || "").trim();
  localStorage.setItem(STORAGE_KEYS.voiceUri, state.voiceUri);
}

export function unlockSpeechSynthesis() {
  if (ttsUnlocked) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    const synth = window.speechSynthesis;
    refreshAvailableVoices();
    if (synth.paused) {
      synth.resume();
    }
    if (!synth.speaking && !synth.pending) {
      const silent = new SpeechSynthesisUtterance(" ");
      silent.volume = 0;
      silent.rate = 10;
      silent.pitch = 1;
      synth.speak(silent);
    }
    ttsUnlocked = true;
  } catch {}
}

export function stripMarkdownForSpeech(rawText) {
  if (!rawText || typeof rawText !== "string") return "";
  let text = rawText;
  // Remove fenced code blocks
  text = text.replace(/```[\s\S]*?```/g, " Code block omitted. ");
  // Remove inline code backticks
  text = text.replace(/`([^`]+)`/g, "$1");
  // Remove images ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
  // Replace markdown links [label](url) with label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // Remove [Source N] citation pills
  text = text.replace(/\[Source\s+\d+\]/gi, "");
  // Remove raw URLs
  text = text.replace(/https?:\/\/[^\s)]+/gi, "");
  // Remove HTML tags
  text = text.replace(/<[^>]+>/g, " ");
  // Remove LaTeX block/inline delimiters
  text = text.replace(/\$\$[\s\S]*?\$\$/g, " ");
  text = text.replace(/\$([^$]+)\$/g, "$1");
  // Strip headings, blockquotes, list markers, bold/italic/strikethrough
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/(\*\*|__|\*|_|~~)/g, "");
  // Pronounce J.A.R.V.I.S. naturally instead of spelling out letters
  text = text.replace(/\bJ\.A\.R\.V\.I\.S\.?/gi, "Jarvis");
  // Collapse whitespace
  return text.replace(/\s+/g, " ").trim();
}

function splitLongClause(clause, maxLen = 175) {
  const trimmed = clause.trim();
  if (trimmed.length <= maxLen) return [trimmed];
  const parts = [];
  let remaining = trimmed;
  while (remaining.length > maxLen) {
    let splitIdx = -1;
    const windowStr = remaining.slice(0, maxLen);
    for (const sep of ["; ", ": ", ", ", " — ", " - ", " "]) {
      const idx = windowStr.lastIndexOf(sep);
      if (idx >= Math.floor(maxLen * 0.4)) {
        splitIdx = idx + sep.length;
        break;
      }
    }
    if (splitIdx <= 0) splitIdx = maxLen;
    parts.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) parts.push(remaining);
  return parts.filter(Boolean);
}

function splitIntoSpeakableSentences(cleanText) {
  if (!cleanText) return [];
  // Protect common abbreviations and decimal numbers from false sentence splits
  const ABBREV_TOKEN = "__DOT__";
  const protectedText = cleanText
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Fig|Eq|No)\./gi, `$1${ABBREV_TOKEN}`)
    .replace(/\b(e\.g|i\.e|U\.S|U\.K)\./gi, (m) => m.replace(/\./g, ABBREV_TOKEN))
    .replace(/(\d)\.(\d)/g, `$1${ABBREV_TOKEN}$2`);

  const rawChunks = protectedText
    .split(/(?<=[.!?]["')\]]*)\s+(?=[A-Z0-9"'(\[])/)
    .map((s) => s.replaceAll(ABBREV_TOKEN, ".").trim())
    .filter(Boolean);

  const sentences = [];
  for (const chunk of rawChunks) {
    sentences.push(...splitLongClause(chunk, 175));
  }
  return sentences;
}

function clearTtsTimers() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
  if (sentenceWatchdogTimer) {
    clearTimeout(sentenceWatchdogTimer);
    sentenceWatchdogTimer = null;
  }
}

export function stopSpeaking() {
  speechSessionId += 1;
  clearTtsTimers();
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  activeUtterance = null;
  isSpeaking = false;
  if (!isListening) {
    setHudState("idle");
  }
  updateVoiceButtonsUI();
}

export function speakText(rawText, options = {}) {
  const { force = false, voiceUriOverride = null } = options;
  if (!force && !state.voiceOutput) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return;

  const sentences = splitIntoSpeakableSentences(clean);
  if (!sentences.length) return;

  stopSpeaking();

  const mySession = ++speechSessionId;
  const synth = window.speechSynthesis;
  const chosenVoice = resolveSelectedVoice(
    voiceUriOverride !== null ? voiceUriOverride : state.voiceUri
  );

  isSpeaking = true;
  setHudState("speaking");
  updateVoiceButtonsUI();

  // Keep-alive prevents Chromium / Android Chrome from silently pausing mid-reply
  keepAliveTimer = setInterval(() => {
    if (mySession !== speechSessionId) {
      clearTtsTimers();
      return;
    }
    try {
      if (synth.paused) {
        synth.resume();
      }
    } catch {}
  }, 4500);

  let sentenceIdx = 0;

  const finishSession = () => {
    if (mySession !== speechSessionId) return;
    clearTtsTimers();
    activeUtterance = null;
    isSpeaking = false;
    finalTranscript = "";
    interimTranscript = "";
    if (!isListening) {
      setHudState("idle");
    }
    updateVoiceButtonsUI();
    if (state.liveComms && !isListening && !wantListening) {
      startListening();
    }
  };

  const speakNextSentence = () => {
    if (mySession !== speechSessionId) return;
    if (sentenceIdx >= sentences.length) {
      finishSession();
      return;
    }

    const sentence = sentences[sentenceIdx++];
    const utterance = new SpeechSynthesisUtterance(sentence);
    const isQuestion = /\?\s*["')\]]*$/.test(sentence);
    const isExclamation = /!\s*["')\]]*$/.test(sentence);

    if (isQuestion) {
      utterance.rate = 1.01;
      utterance.pitch = 1.06;
    } else if (isExclamation) {
      utterance.rate = 1.0;
      utterance.pitch = 0.96;
    } else {
      utterance.rate = 0.98;
      utterance.pitch = sentenceIdx % 2 === 0 ? 0.92 : 0.9;
    }

    if (chosenVoice) {
      utterance.voice = chosenVoice;
      utterance.lang = normalizeLangTag(chosenVoice.lang) || "en-gb";
    } else {
      utterance.lang = "en-GB";
    }

    let advanced = false;
    const advanceOnce = () => {
      if (advanced || mySession !== speechSessionId) return;
      advanced = true;
      if (sentenceWatchdogTimer) {
        clearTimeout(sentenceWatchdogTimer);
        sentenceWatchdogTimer = null;
      }
      speakNextSentence();
    };

    utterance.onstart = () => {
      if (mySession !== speechSessionId) return;
      isSpeaking = true;
      setHudState("speaking");
      updateVoiceButtonsUI();
    };
    utterance.onend = advanceOnce;
    utterance.onerror = advanceOnce;

    activeUtterance = utterance;

    // Watchdog in case Android Chrome drops `onend` after an utterance finishes
    const maxWaitMs = Math.max(7000, sentence.length * 120 + 4000);
    if (sentenceWatchdogTimer) clearTimeout(sentenceWatchdogTimer);
    sentenceWatchdogTimer = setTimeout(() => {
      if (mySession !== speechSessionId) return;
      if (!synth.speaking && !synth.pending) {
        advanceOnce();
      }
    }, maxWaitMs);

    try {
      if (synth.paused) synth.resume();
      synth.speak(utterance);
    } catch {
      finishSession();
    }
  };

  speakNextSentence();
}

export function testJarvisVoice(overrideUri = state.voiceUri) {
  unlockSpeechSynthesis();
  speakText(
    "Systems online, sir. All neural diagnostics are nominal. Shall I proceed with the next calculation?",
    { force: true, voiceUriOverride: overrideUri }
  );
}

export function setVoiceOutputEnabled(enabled) {
  state.voiceOutput = Boolean(enabled);
  localStorage.setItem(STORAGE_KEYS.voiceOutput, String(state.voiceOutput));
  if (state.voiceOutput) {
    unlockSpeechSynthesis();
  } else {
    stopSpeaking();
  }
  updateVoiceButtonsUI();
}

export function toggleVoiceOutput() {
  setVoiceOutputEnabled(!state.voiceOutput);
}

function finalizeHoldSubmission() {
  if (holdSubmitFallbackTimer) {
    clearTimeout(holdSubmitFallbackTimer);
    holdSubmitFallbackTimer = null;
  }
  if (!pendingHoldSubmit) return;
  pendingHoldSubmit = false;
  if (interimTranscript) {
    finalTranscript = (finalTranscript + " " + interimTranscript).trim();
    interimTranscript = "";
    writePromptTranscript();
  }
  setVoiceStatusPill("");
  isListening = false;
  if (!isSpeaking) setHudState("idle");
  updateVoiceButtonsUI();
  submitComposerIfReady();
}

export function stopListening({ fromHold = false } = {}) {
  wantListening = false;
  if (liveCommsSilenceTimer) {
    clearTimeout(liveCommsSilenceTimer);
    liveCommsSilenceTimer = null;
  }
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (holdSubmitFallbackTimer) {
    clearTimeout(holdSubmitFallbackTimer);
    holdSubmitFallbackTimer = null;
  }

  if (fromHold) {
    pendingHoldSubmit = true;
    setVoiceStatusPill("Transcribing...");
    if (recognition && (recognitionActive || recognitionStarting)) {
      try {
        recognition.stop();
      } catch {}
      holdSubmitFallbackTimer = setTimeout(finalizeHoldSubmission, 900);
    } else {
      finalizeHoldSubmission();
    }
    return;
  }

  pendingHoldSubmit = false;
  setVoiceStatusPill("");
  if (recognition) {
    try {
      recognition.stop();
    } catch {}
  }
  recognitionActive = false;
  recognitionStarting = false;
  isListening = false;
  if (!isSpeaking) {
    setHudState("idle");
  }
  updateVoiceButtonsUI();
}

function flushLiveCommsPrompt() {
  if (liveCommsSilenceTimer) {
    clearTimeout(liveCommsSilenceTimer);
    liveCommsSilenceTimer = null;
  }
  if (!state.liveComms || state.isSending || isSpeaking) return;
  if (interimTranscript) {
    finalTranscript = (finalTranscript + " " + interimTranscript).trim();
    interimTranscript = "";
    writePromptTranscript();
  }
  const promptEl = $("prompt-input");
  const text = (promptEl?.value || finalTranscript || "").trim();
  if (!text) return;
  basePromptText = "";
  finalTranscript = "";
  interimTranscript = "";
  setVoiceStatusPill("Live Comms — sending...");
  submitComposerIfReady();
}

function scheduleLiveCommsSilenceSubmit() {
  if (liveCommsSilenceTimer) {
    clearTimeout(liveCommsSilenceTimer);
    liveCommsSilenceTimer = null;
  }
  if (!state.liveComms) return;
  liveCommsSilenceTimer = setTimeout(() => {
    liveCommsSilenceTimer = null;
    flushLiveCommsPrompt();
  }, LIVE_COMMS_SILENCE_MS);
}

async function primeAndroidMicIfNeeded() {
  if (!isAndroidDevice() || androidMicPrimed) return true;
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return true;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    androidMicPrimed = true;
    return true;
  } catch {
    return false;
  }
}

function createRecognitionInstance() {
  const rec = new SpeechRecognitionCtor();
  rec.continuous = !isAndroidDevice();
  rec.interimResults = true;
  rec.lang = navigator.language || "en-US";

  rec.onstart = () => {
    recognitionStarting = false;
    recognitionActive = true;
    isListening = true;
    setHudState("listening");
    updateVoiceButtonsUI();
  };

  rec.onaudiostart = () => {
    if (wantListening) {
      setVoiceStatusPill(
        state.liveComms ? "Live Comms — listening" : "Listening — speak now"
      );
    }
  };

  rec.onresult = (event) => {
    let interim = "";
    let finalized = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const transcript = res[0]?.transcript || "";
      if (res.isFinal) {
        finalized += transcript;
      } else {
        interim += transcript;
      }
    }

    const combinedHeard = (finalized + " " + interim).trim();

    // Prevent speaker self-echo while TTS is playing; only wake-word ("jarvis" / "service") barges in
    if (isSpeaking) {
      if (state.liveComms && WAKE_BARGE_IN_RE.test(combinedHeard)) {
        stopSpeaking();
        const liveBtn = $("live-comms-btn");
        if (liveBtn) {
          liveBtn.classList.add("is-bargein");
          setTimeout(() => liveBtn.classList.remove("is-bargein"), 900);
        }
        const strippedAfterWake = combinedHeard
          .replace(/^.*?\b(?:jarvis|service|jarves|jarvas|jervis)\b[,:\s]*/i, "")
          .trim();
        basePromptText = "";
        finalTranscript = finalized ? strippedAfterWake : "";
        interimTranscript = finalized ? "" : strippedAfterWake;
        writePromptTranscript();
        setVoiceStatusPill("Barge-in — listening");
        if (strippedAfterWake) {
          scheduleLiveCommsSilenceSubmit();
        }
      }
      return;
    }

    if (finalized) {
      finalTranscript = (finalTranscript + " " + finalized).trim();
    }
    interimTranscript = interim.trim();
    writePromptTranscript();

    if (state.liveComms && (finalTranscript || interimTranscript).trim()) {
      scheduleLiveCommsSilenceSubmit();
    }
  };

  rec.onerror = (event) => {
    const errCode = event?.error || "unknown";
    if (errCode === "no-speech" || errCode === "aborted") {
      return;
    }
    recognitionStarting = false;
    recognitionActive = false;
    pendingHoldSubmit = false;
    if (holdSubmitFallbackTimer) {
      clearTimeout(holdSubmitFallbackTimer);
      holdSubmitFallbackTimer = null;
    }
    setVoiceStatusPill("");
    if (errCode === "network") {
      wantListening = false;
      showVoiceNotice(
        isBraveBrowser
          ? "Brave blocks Web Speech API servers — use Chrome, Edge, or Safari for voice input."
          : "Speech service unreachable (network or browser blocked). Try Chrome or Edge.",
        true
      );
    } else if (errCode === "not-allowed" || errCode === "service-not-allowed") {
      wantListening = false;
      showVoiceNotice(
        isBraveBrowser && errCode === "service-not-allowed"
          ? "Brave blocked Web Speech API — allow microphone or use Chrome/Edge."
          : "Microphone permission denied. Allow mic access in browser settings.",
        true
      );
    } else {
      wantListening = false;
      showVoiceNotice(`Voice input error: ${errCode}`, true);
    }
    isListening = false;
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();
  };

  rec.onend = () => {
    recognitionStarting = false;
    recognitionActive = false;
    if (wantListening) {
      if (interimTranscript && !isSpeaking) {
        finalTranscript = (finalTranscript + " " + interimTranscript).trim();
        interimTranscript = "";
        writePromptTranscript();
      }
      if (state.liveComms && isAndroidDevice() && finalTranscript.trim() && !isSpeaking && !state.isSending) {
        scheduleLiveCommsSilenceSubmit();
      }
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (!wantListening) return;
        try {
          recognitionStarting = true;
          recognition = createRecognitionInstance();
          recognition.start();
        } catch {
          recognitionStarting = false;
          wantListening = false;
          isListening = false;
          setVoiceStatusPill("");
          if (!isSpeaking) setHudState("idle");
          updateVoiceButtonsUI();
        }
      }, 160);
      return;
    }

    // Flush any remaining interim speech if onend fired before isFinal
    if (interimTranscript) {
      finalTranscript = (finalTranscript + " " + interimTranscript).trim();
      interimTranscript = "";
      writePromptTranscript();
    }

    if (pendingHoldSubmit) {
      finalizeHoldSubmission();
      return;
    }

    isListening = false;
    setVoiceStatusPill("");
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();
  };

  return rec;
}

export function startListening({ allowWhileSpeaking = false } = {}) {
  if (!SpeechRecognitionCtor) {
    showVoiceNotice(
      isBraveBrowser
        ? "Web Speech API is disabled in Brave — use Chrome, Edge, or Safari."
        : "Web Speech API is not supported in this browser.",
      true
    );
    updateVoiceButtonsUI();
    return false;
  }
  if (isListening || wantListening) return true;

  // Avoid feedback loop if TTS is currently speaking (unless Live Comms wake-word barge-in is listening)
  if (isSpeaking && !allowWhileSpeaking) stopSpeaking();

  const promptEl = $("prompt-input");
  basePromptText = promptEl ? promptEl.value.trimEnd() : "";
  finalTranscript = "";
  interimTranscript = "";
  pendingHoldSubmit = false;
  wantListening = true;
  setVoiceStatusPill("Initializing mic...");

  const beginRecognition = () => {
    if (!wantListening) return false;
    recognition = createRecognitionInstance();
    try {
      recognitionStarting = true;
      recognition.start();
      return true;
    } catch {
      recognitionStarting = false;
      wantListening = false;
      isListening = false;
      setVoiceStatusPill("");
      updateVoiceButtonsUI();
      return false;
    }
  };

  if (isAndroidDevice() && !androidMicPrimed && navigator.mediaDevices?.getUserMedia) {
    primeAndroidMicIfNeeded().then((ok) => {
      if (!ok) {
        wantListening = false;
        setVoiceStatusPill("");
        showVoiceNotice("Microphone permission denied. Allow mic access in Android Chrome.", true);
        updateVoiceButtonsUI();
        return;
      }
      beginRecognition();
    });
    return true;
  }

  return beginRecognition();
}

export function setLiveCommsEnabled(enabled) {
  const next = Boolean(enabled);
  state.liveComms = next;
  if (next) {
    unlockSpeechSynthesis();
    if (!isListening && !wantListening) {
      const started = startListening({ allowWhileSpeaking: true });
      if (!started) {
        state.liveComms = false;
      }
    }
  } else {
    stopListening();
    stopSpeaking();
  }
  updateVoiceButtonsUI();
}

export function toggleLiveComms() {
  setLiveCommsEnabled(!state.liveComms);
}

export function toggleListening() {
  if (isListening || wantListening) {
    if (state.liveComms) state.liveComms = false;
    stopListening();
  } else {
    startListening();
  }
}

export function initVoiceModule() {
  if (typeof navigator !== "undefined" && navigator.brave?.isBrave) {
    navigator.brave
      .isBrave()
      .then((detected) => {
        isBraveBrowser = Boolean(detected);
      })
      .catch(() => {});
  }

  // Unlock mobile speechSynthesis on the very first user tap/click/keydown
  const gestureEvents = ["pointerdown", "touchstart", "click", "keydown"];
  const onFirstGesture = () => {
    unlockSpeechSynthesis();
    if (ttsUnlocked) {
      gestureEvents.forEach((evt) =>
        document.removeEventListener(evt, onFirstGesture, true)
      );
    }
  };
  gestureEvents.forEach((evt) =>
    document.addEventListener(evt, onFirstGesture, { capture: true, passive: true })
  );

  // Load voices reliably across getVoices() and voiceschanged
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    const notifyVoicesUpdated = () => {
      refreshAvailableVoices();
      document.dispatchEvent(new CustomEvent("jarvis:voices-updated"));
    };
    refreshAvailableVoices();
    if (typeof window.speechSynthesis.addEventListener === "function") {
      window.speechSynthesis.addEventListener("voiceschanged", notifyVoicesUpdated);
    } else {
      window.speechSynthesis.onvoiceschanged = notifyVoicesUpdated;
    }
    setTimeout(notifyVoicesUpdated, 300);
    setTimeout(notifyVoicesUpdated, 1200);
  }

  const liveCommsBtn = $("live-comms-btn");
  if (liveCommsBtn) {
    liveCommsBtn.addEventListener("click", () => {
      unlockSpeechSynthesis();
      toggleLiveComms();
    });
  }

  const micBtn = $("mic-btn");
  if (micBtn) {
    const HOLD_THRESHOLD_MS = 350;
    let holdTimer = null;
    let isHoldMode = false;
    let pointerDownActive = false;
    let activePointerId = null;
    let lastPointerInteractionAt = 0;

    micBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });
    micBtn.addEventListener("selectstart", (e) => {
      e.preventDefault();
    });

    micBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button > 0) return;
      e.preventDefault();
      unlockSpeechSynthesis();
      lastPointerInteractionAt = Date.now();

      if (!SpeechRecognitionCtor) {
        showVoiceNotice(
          isBraveBrowser
            ? "Web Speech API is disabled in Brave — use Chrome, Edge, or Safari."
            : "Web Speech API is not supported in this browser.",
          true
        );
        return;
      }

      pointerDownActive = true;
      activePointerId = e.pointerId ?? null;
      isHoldMode = false;
      try {
        if (e.pointerId !== undefined) micBtn.setPointerCapture?.(e.pointerId);
      } catch {}

      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (!pointerDownActive) return;
        isHoldMode = true;
        if (!isListening && !wantListening) {
          startListening();
        }
        setVoiceStatusPill("Hold & speak — release to send");
      }, HOLD_THRESHOLD_MS);
    });

    const handlePointerRelease = (e, { canceled = false } = {}) => {
      if (!pointerDownActive) return;
      if (
        activePointerId !== null &&
        e.pointerId !== undefined &&
        e.pointerId !== activePointerId
      ) {
        return;
      }
      pointerDownActive = false;
      activePointerId = null;
      lastPointerInteractionAt = Date.now();
      try {
        if (e.pointerId !== undefined) micBtn.releasePointerCapture?.(e.pointerId);
      } catch {}

      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (canceled) {
        if (isHoldMode) stopListening({ fromHold: false });
        isHoldMode = false;
        return;
      }
      if (isHoldMode) {
        stopListening({ fromHold: true });
      } else {
        toggleListening();
      }
      isHoldMode = false;
    };

    micBtn.addEventListener("pointerup", (e) => handlePointerRelease(e, { canceled: false }));
    micBtn.addEventListener("pointercancel", (e) => handlePointerRelease(e, { canceled: true }));

    // Guard against trailing click after pointerup while still supporting keyboard/assistive clicks
    micBtn.addEventListener("click", (e) => {
      if (Date.now() - lastPointerInteractionAt < 650) {
        e.preventDefault();
        return;
      }
      unlockSpeechSynthesis();
      toggleListening();
    });

    micBtn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        unlockSpeechSynthesis();
        toggleListening();
      }
    });
  }

  const toggleBtn = $("voice-toggle-btn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      unlockSpeechSynthesis();
      toggleVoiceOutput();
    });
  }

  const stopBtn = $("voice-stop-btn");
  if (stopBtn) {
    stopBtn.addEventListener("click", () => stopSpeaking());
  }

  const overlayStopBtn = $("voice-hud-stop-btn");
  if (overlayStopBtn) {
    overlayStopBtn.addEventListener("click", () => {
      state.liveComms = false;
      stopListening();
      stopSpeaking();
    });
  }

  updateVoiceButtonsUI();
}
