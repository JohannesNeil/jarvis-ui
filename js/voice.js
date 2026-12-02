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

let recognition = null;
let isListening = false;
let wantListening = false;
let pendingHoldSubmit = false;
let restartTimer = null;
let isSpeaking = false;
let basePromptText = "";
let finalTranscript = "";
let interimTranscript = "";
let activeUtterance = null;
let toastTimer = null;

function $(id) {
  return document.getElementById(id);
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
  const combinedSpeech = (finalTranscript + (interimTranscript ? " " + interimTranscript : "")).trim();
  promptEl.value = basePromptText
    ? combinedSpeech
      ? `${basePromptText} ${combinedSpeech}`
      : basePromptText
    : combinedSpeech;
  promptEl.dispatchEvent(new Event("input", { bubbles: true }));
}

function submitComposerIfReady() {
  const promptEl = $("prompt-input");
  if (!promptEl || !promptEl.value.trim()) return;
  const chatForm = $("chat-form");
  if (chatForm && typeof chatForm.requestSubmit === "function") {
    chatForm.requestSubmit();
    return;
  }
  const sendBtn = $("send-btn");
  if (sendBtn && !sendBtn.disabled) {
    sendBtn.click();
  }
}

function showVoiceNotice(message, isError = false) {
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
  }, 4500);
}

function updateVoiceHudOverlay() {
  const overlay = $("voice-hud-overlay");
  if (!overlay) return;
  const welcome = $("welcome-view");
  const welcomeVisible = welcome && !welcome.classList.contains("hidden") && welcome.offsetParent !== null;
  const shouldShow = (isListening || isSpeaking) && !welcomeVisible;
  overlay.classList.toggle("hidden", !shouldShow);
}

function updateVoiceButtonsUI() {
  const micBtn = $("mic-btn");
  if (micBtn) {
    micBtn.classList.toggle("is-listening", isListening);
    micBtn.setAttribute("aria-pressed", String(isListening));
    if (!SpeechRecognitionCtor) {
      micBtn.disabled = true;
      micBtn.classList.add("is-unsupported");
      micBtn.title = "Voice input not supported in this browser";
    } else {
      micBtn.disabled = false;
      micBtn.classList.remove("is-unsupported");
      micBtn.title = isListening ? "Stop voice input" : "Voice input (STT)";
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
  // Collapse whitespace
  return text.replace(/\s+/g, " ").trim();
}

export function stopSpeaking() {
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

export function speakText(rawText) {
  if (!state.voiceOutput) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return;

  stopSpeaking();

  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.rate = 1.02;
  utterance.pitch = 1.0;

  // Prefer an English voice if available
  const voices = window.speechSynthesis.getVoices?.() || [];
  const preferred =
    voices.find((v) => /en[-_]GB/i.test(v.lang)) ||
    voices.find((v) => /en[-_]US/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang));
  if (preferred) utterance.voice = preferred;

  utterance.onstart = () => {
    isSpeaking = true;
    setHudState("speaking");
    updateVoiceButtonsUI();
  };

  const finishSpeech = () => {
    if (activeUtterance !== utterance) return;
    activeUtterance = null;
    isSpeaking = false;
    if (!isListening) {
      setHudState("idle");
    }
    updateVoiceButtonsUI();
  };

  utterance.onend = finishSpeech;
  utterance.onerror = finishSpeech;

  activeUtterance = utterance;
  isSpeaking = true;
  setHudState("speaking");
  updateVoiceButtonsUI();

  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    finishSpeech();
  }
}

export function setVoiceOutputEnabled(enabled) {
  state.voiceOutput = Boolean(enabled);
  localStorage.setItem(STORAGE_KEYS.voiceOutput, String(state.voiceOutput));
  if (!state.voiceOutput) {
    stopSpeaking();
  }
  updateVoiceButtonsUI();
}

export function toggleVoiceOutput() {
  setVoiceOutputEnabled(!state.voiceOutput);
}

export function stopListening({ fromHold = false } = {}) {
  wantListening = false;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (fromHold) {
    pendingHoldSubmit = true;
    setVoiceStatusPill("Transcribing...");
  } else {
    pendingHoldSubmit = false;
    setVoiceStatusPill("");
  }
  if (recognition) {
    try {
      recognition.stop();
    } catch {}
  }
  isListening = false;
  if (!isSpeaking) {
    setHudState("idle");
  }
  updateVoiceButtonsUI();
}

function createRecognitionInstance() {
  const rec = new SpeechRecognitionCtor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = navigator.language || "en-US";

  rec.onstart = () => {
    isListening = true;
    setHudState("listening");
    updateVoiceButtonsUI();
  };

  rec.onaudiostart = () => {
    if (wantListening) {
      setVoiceStatusPill("Listening — speak now");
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
    if (finalized) {
      finalTranscript = (finalTranscript + " " + finalized).trim();
    }
    interimTranscript = interim.trim();
    writePromptTranscript();
  };

  rec.onerror = (event) => {
    const errCode = event?.error || "unknown";
    if (errCode === "no-speech" || errCode === "aborted") {
      return;
    }
    pendingHoldSubmit = false;
    setVoiceStatusPill("");
    if (errCode === "network") {
      wantListening = false;
      showVoiceNotice("Brave blocks Web Speech API — use Chrome or Edge", true);
    } else if (errCode === "not-allowed" || errCode === "service-not-allowed") {
      wantListening = false;
      showVoiceNotice("Microphone permission denied", true);
    } else {
      wantListening = false;
      showVoiceNotice(`Voice input error: ${errCode}`, true);
    }
    isListening = false;
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();
  };

  rec.onend = () => {
    isListening = false;
    if (wantListening) {
      if (interimTranscript) {
        finalTranscript = (finalTranscript + " " + interimTranscript).trim();
        interimTranscript = "";
        writePromptTranscript();
      }
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (!wantListening) return;
        try {
          recognition = createRecognitionInstance();
          recognition.start();
        } catch {
          wantListening = false;
          setVoiceStatusPill("");
          if (!isSpeaking) setHudState("idle");
          updateVoiceButtonsUI();
        }
      }, 150);
      return;
    }

    // Flush any remaining interim speech if onend fired before isFinal
    if (interimTranscript) {
      finalTranscript = (finalTranscript + " " + interimTranscript).trim();
      interimTranscript = "";
      writePromptTranscript();
    }

    setVoiceStatusPill("");
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();

    if (pendingHoldSubmit) {
      pendingHoldSubmit = false;
      submitComposerIfReady();
    }
  };

  return rec;
}

export function startListening() {
  if (!SpeechRecognitionCtor) {
    showVoiceNotice("Web Speech API is not supported in this browser", true);
    updateVoiceButtonsUI();
    return false;
  }
  if (isListening || wantListening) return true;

  // Avoid feedback loop if TTS is currently speaking
  if (isSpeaking) stopSpeaking();

  const promptEl = $("prompt-input");
  basePromptText = promptEl ? promptEl.value.trimEnd() : "";
  finalTranscript = "";
  interimTranscript = "";
  pendingHoldSubmit = false;
  wantListening = true;
  setVoiceStatusPill("Initializing mic...");

  recognition = createRecognitionInstance();
  try {
    recognition.start();
    return true;
  } catch {
    wantListening = false;
    isListening = false;
    setVoiceStatusPill("");
    updateVoiceButtonsUI();
    return false;
  }
}

export function toggleListening() {
  if (isListening || wantListening) stopListening();
  else startListening();
}

export function initVoiceModule() {
  const micBtn = $("mic-btn");
  if (micBtn) {
    const HOLD_THRESHOLD_MS = 350;
    let holdTimer = null;
    let isHoldMode = false;
    let pointerDownActive = false;

    micBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button > 0) return;
      if (!SpeechRecognitionCtor) {
        showVoiceNotice("Web Speech API is not supported in this browser", true);
        return;
      }
      pointerDownActive = true;
      isHoldMode = false;
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (!pointerDownActive) return;
        isHoldMode = true;
        if (!isListening && !wantListening) {
          startListening();
        }
      }, HOLD_THRESHOLD_MS);
    });

    const handlePointerRelease = () => {
      if (!pointerDownActive) return;
      pointerDownActive = false;
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (isHoldMode) {
        stopListening({ fromHold: true });
      } else {
        toggleListening();
      }
      isHoldMode = false;
    };

    micBtn.addEventListener("pointerup", handlePointerRelease);
    micBtn.addEventListener("pointercancel", handlePointerRelease);

    micBtn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (!SpeechRecognitionCtor) return;
        toggleListening();
      }
    });
  }

  const toggleBtn = $("voice-toggle-btn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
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
      stopListening();
      stopSpeaking();
    });
  }

  updateVoiceButtonsUI();
}
