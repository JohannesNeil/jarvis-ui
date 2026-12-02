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
let isSpeaking = false;
let basePromptText = "";
let finalTranscript = "";
let activeUtterance = null;

function $(id) {
  return document.getElementById(id);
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

export function stopListening() {
  if (recognition && isListening) {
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

export function startListening() {
  if (!SpeechRecognitionCtor) {
    updateVoiceButtonsUI();
    return false;
  }
  if (isListening) return true;

  // Avoid feedback loop if TTS is currently speaking
  if (isSpeaking) stopSpeaking();

  const promptEl = $("prompt-input");
  basePromptText = promptEl ? promptEl.value.trimEnd() : "";
  finalTranscript = "";

  recognition = new SpeechRecognitionCtor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = navigator.language || "en-US";

  recognition.onstart = () => {
    isListening = true;
    setHudState("listening");
    updateVoiceButtonsUI();
  };

  recognition.onresult = (event) => {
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
    const combinedSpeech = (finalTranscript + (interim ? " " + interim : "")).trim();
    if (promptEl) {
      promptEl.value = basePromptText
        ? combinedSpeech
          ? `${basePromptText} ${combinedSpeech}`
          : basePromptText
        : combinedSpeech;
      promptEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };

  recognition.onerror = () => {
    isListening = false;
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();
  };

  recognition.onend = () => {
    isListening = false;
    if (!isSpeaking) setHudState("idle");
    updateVoiceButtonsUI();
  };

  try {
    recognition.start();
    return true;
  } catch {
    isListening = false;
    updateVoiceButtonsUI();
    return false;
  }
}

export function toggleListening() {
  if (isListening) stopListening();
  else startListening();
}

export function initVoiceModule() {
  const micBtn = $("mic-btn");
  if (micBtn) {
    micBtn.addEventListener("click", () => {
      if (!SpeechRecognitionCtor) return;
      toggleListening();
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
