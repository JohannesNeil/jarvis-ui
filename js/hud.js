/* =============================================================================
   J.A.R.V.I.S. 3D GOLDEN NEURAL LATTICE HUD SPHERE
   Zero-dependency HTML5 Canvas 3D renderer:
   - ~90 Fibonacci sphere neural nodes
   - Proximity lattice edges
   - Subtle concentric HUD rings
   - Live --accent CSS variable coloring
   - Four reactive states: idle | listening | thinking | speaking
   - Dual target support: Welcome screen (#hud-core) & Voice HUD (#voice-hud-core)
   ============================================================================= */

const NODE_COUNT = 90;
const BASE_RADIUS = 64;
const EDGE_DISTANCE_SQ = 0.62 * 0.62; // unit-sphere proximity threshold

let currentHudState = "idle"; // 'idle' | 'listening' | 'thinking' | 'speaking'
let hudAnimFrameId = null;
let isHudAnimRunning = false;

let _hudVoiceLevel = 0;
let _hudAudioAnalyser = null;
let _hudAnalyserBuf = null;

// Rotation & inertia
let _rotX = 0.28;
let _rotY = 0.0;
let _velX = 0.0;
let _velY = 0.0025;
let _dragActive = false;
let _dragLastX = 0;
let _dragLastY = 0;
let _dragDeltaX = 0;
let _dragDeltaY = 0;
let _lastFrameTime = 0;

// Cached Fibonacci nodes & proximity edges
const _nodes = [];
const _edges = [];

function buildFibonacciLattice() {
  if (_nodes.length) return;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < NODE_COUNT; i++) {
    const y = 1 - (i / (NODE_COUNT - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const nx = Math.cos(theta) * r;
    const ny = y;
    const nz = Math.sin(theta) * r;
    _nodes.push({
      i,
      nx,
      ny,
      nz,
      phase: (i / NODE_COUNT) * Math.PI * 2,
      pulseSpeed: 0.0018 + (i % 7) * 0.00025
    });
  }

  for (let i = 0; i < NODE_COUNT; i++) {
    const a = _nodes[i];
    for (let j = i + 1; j < NODE_COUNT; j++) {
      const b = _nodes[j];
      const dx = a.nx - b.nx;
      const dy = a.ny - b.ny;
      const dz = a.nz - b.nz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= EDGE_DISTANCE_SQ) {
        _edges.push({ a: i, b: j, distRatio: Math.sqrt(d2) / Math.sqrt(EDGE_DISTANCE_SQ) });
      }
    }
  }
}

function parseCssColorToRgb(rawColor) {
  const color = (rawColor || "").trim();
  if (!color) return { r: 245, g: 158, b: 11 };

  if (color.startsWith("#")) {
    let hex = color.slice(1);
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (hex.length === 6) {
      const num = parseInt(hex, 16);
      if (!Number.isNaN(num)) {
        return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
      }
    }
  }

  const rgbMatch = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3])
    };
  }
  return { r: 245, g: 158, b: 11 };
}

function getAccentRgb() {
  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue("--accent") || "#f59e0b";
  return parseCssColorToRgb(accent);
}

function sampleVoiceLevel(now) {
  if (_hudAudioAnalyser && _hudAnalyserBuf) {
    _hudAudioAnalyser.getByteFrequencyData(_hudAnalyserBuf);
    let sum = 0;
    for (let i = 0; i < _hudAnalyserBuf.length; i++) {
      sum += _hudAnalyserBuf[i];
    }
    return Math.min(1, (sum / (_hudAnalyserBuf.length * 255)) * 2.2);
  }
  if (_hudVoiceLevel > 0.01) return _hudVoiceLevel;
  if (currentHudState === "speaking") {
    return 0.35 + 0.32 * Math.abs(Math.sin(now * 0.008)) * Math.abs(Math.cos(now * 0.0037));
  }
  if (currentHudState === "listening") {
    return 0.28 + 0.22 * Math.sin(now * 0.006);
  }
  return 0;
}

function resizeCanvasForCore(canvas, core) {
  if (!canvas || !core) return { w: 210, h: 210 };
  let w = core.offsetWidth || 210;
  let h = core.offsetHeight || 210;
  if (w < 10) w = 210;
  if (h < 10) h = 210;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return { w, h };
}

function drawLatticeOnCanvas(canvas, core, now, rgb) {
  if (!canvas || !core) return;
  const { w, h } = resizeCanvasForCore(canvas, core);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  const scaleFactor = Math.min(w, h) / 210;
  const voice = sampleVoiceLevel(now);

  // State-specific radius & dynamics
  let radius = BASE_RADIUS * scaleFactor;
  if (currentHudState === "listening") {
    radius *= 1.07 + 0.08 * Math.sin(now * 0.006) + voice * 0.08;
  } else if (currentHudState === "thinking") {
    radius *= 0.94 + 0.04 * Math.sin(now * 0.012);
  } else if (currentHudState === "speaking") {
    radius *= 1.0 + 0.06 * voice;
  } else {
    radius *= 1.0 + 0.025 * Math.sin(now * 0.002);
  }

  // Subtle concentric HUD rings
  const ringRadii = [radius * 1.18, radius * 1.34];
  ringRadii.forEach((rr, idx) => {
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${idx === 0 ? 0.22 : 0.11})`;
    ctx.lineWidth = idx === 0 ? 1.1 : 0.85;
    if (idx === 1) {
      ctx.setLineDash([4, 6]);
      ctx.translate(cx, cy);
      ctx.rotate(now * 0.00025 * (currentHudState === "thinking" ? 3.2 : 1));
      ctx.arc(0, 0, rr, 0, Math.PI * 2);
    } else {
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();
  });

  // Soft core radial glow
  const grad = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius * 1.25);
  grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${0.14 + voice * 0.1})`);
  grad.addColorStop(0.65, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.04)`);
  grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.25, 0, Math.PI * 2);
  ctx.fill();

  const cosY = Math.cos(_rotY);
  const sinY = Math.sin(_rotY);
  const cosX = Math.cos(_rotX);
  const sinX = Math.sin(_rotX);
  const fov = 260 * scaleFactor;

  const projected = new Array(NODE_COUNT);

  for (let i = 0; i < NODE_COUNT; i++) {
    const n = _nodes[i];
    let rMod = radius;

    if (currentHudState === "speaking") {
      // Harmonic wave ripples across sphere latitudes
      const harmonic = Math.sin(n.ny * 6.0 - now * 0.011) * Math.cos(n.nx * 4.0 + now * 0.007);
      rMod += harmonic * (4.5 + voice * 11) * scaleFactor;
    } else if (currentHudState === "listening") {
      const pulse = Math.sin(now * 0.007 + n.phase * 0.5);
      rMod += pulse * (3.0 + voice * 7) * scaleFactor;
    } else if (currentHudState === "thinking") {
      const jitter = Math.sin(now * 0.018 + n.phase);
      rMod += jitter * 2.2 * scaleFactor;
    }

    const x = n.nx * rMod;
    const y = n.ny * rMod;
    const z = n.nz * rMod;

    // 3D rotation
    const rx1 = x * cosY - z * sinY;
    const rz1 = x * sinY + z * cosY;
    const ry2 = y * cosX - rz1 * sinX;
    const rz2 = y * sinX + rz1 * cosX;

    const pScale = fov / (fov + rz2 + radius);
    const sx = cx + rx1 * pScale;
    const sy = cy + ry2 * pScale;
    const depthT = Math.max(0, Math.min(1, (rz2 + radius) / (radius * 2)));

    projected[i] = { sx, sy, pz: rz2, depthT, scale: pScale };
  }

  // Draw proximity lattice edges
  ctx.lineWidth = Math.max(0.45, 0.85 * scaleFactor);
  for (let e = 0; e < _edges.length; e++) {
    const edge = _edges[e];
    const p1 = projected[edge.a];
    const p2 = projected[edge.b];
    const avgDepth = (p1.depthT + p2.depthT) * 0.5;
    const alpha = (0.08 + avgDepth * 0.36) * (1 - edge.distRatio * 0.35);
    if (alpha <= 0.02) continue;

    ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(p1.sx, p1.sy);
    ctx.lineTo(p2.sx, p2.sy);
    ctx.stroke();
  }

  // Sort nodes back-to-front for crisp depth occlusion
  const order = projected
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => a.p.pz - b.p.pz);

  for (let k = 0; k < order.length; k++) {
    const { p, idx } = order[k];
    const node = _nodes[idx];
    const twinkle = 0.72 + 0.28 * Math.sin(now * node.pulseSpeed + node.phase);
    const alpha = (0.28 + p.depthT * 0.72) * twinkle;
    const nodeR = Math.max(
      0.85,
      (1.35 + p.depthT * 1.9) * scaleFactor * (currentHudState === "speaking" ? 1 + voice * 0.25 : 1)
    );

    ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, nodeR, 0, Math.PI * 2);
    ctx.fill();
  }
}

function getActiveHudTargets() {
  const targets = [];
  const welcome = document.getElementById("welcome-view");
  const core = document.getElementById("hud-core");
  const canvas = document.getElementById("hud-canvas");
  if (welcome && core && canvas && !welcome.classList.contains("hidden") && welcome.offsetParent !== null) {
    targets.push({ core, canvas });
  }

  const overlay = document.getElementById("voice-hud-overlay");
  const vCore = document.getElementById("voice-hud-core");
  const vCanvas = document.getElementById("voice-hud-canvas");
  if (overlay && vCore && vCanvas && !overlay.classList.contains("hidden")) {
    targets.push({ core: vCore, canvas: vCanvas });
  }
  return targets;
}

function renderHudFrame(timestamp) {
  const now = timestamp || performance.now();
  const dt = _lastFrameTime ? Math.min(64, now - _lastFrameTime) : 16.67;
  _lastFrameTime = now;

  // Angular velocity per state
  let targetVelY = 0.0028;
  let targetVelX = 0.0004;
  if (currentHudState === "thinking") {
    targetVelY = 0.022;
    targetVelX = 0.006;
  } else if (currentHudState === "speaking") {
    targetVelY = 0.0085;
    targetVelX = 0.0018;
  } else if (currentHudState === "listening") {
    targetVelY = 0.005;
    targetVelX = 0.001;
  }

  if (!_dragActive) {
    _velY += (targetVelY - _velY) * 0.08;
    _velX += (targetVelX - _velX) * 0.08;
    const frameScale = dt / 16.67;
    _rotY += _velY * frameScale;
    _rotX += _velX * frameScale;
  }

  const rgb = getAccentRgb();
  const targets = getActiveHudTargets();
  for (const t of targets) {
    drawLatticeOnCanvas(t.canvas, t.core, now, rgb);
  }
}

function hudAnimLoop(timestamp) {
  if (!isHudAnimRunning) return;
  const targets = getActiveHudTargets();
  if (!targets.length || document.hidden) {
    stopHudAnimation();
    return;
  }
  renderHudFrame(timestamp);
  hudAnimFrameId = requestAnimationFrame(hudAnimLoop);
}

export function startHudAnimation() {
  if (isHudAnimRunning) return;
  const targets = getActiveHudTargets();
  if (!targets.length || document.hidden) return;
  isHudAnimRunning = true;
  _lastFrameTime = 0;
  hudAnimFrameId = requestAnimationFrame(hudAnimLoop);
}

export function stopHudAnimation() {
  if (hudAnimFrameId) {
    cancelAnimationFrame(hudAnimFrameId);
    hudAnimFrameId = null;
  }
  isHudAnimRunning = false;
}

export function setHudVoiceLevel(level) {
  _hudVoiceLevel = Math.max(0, Math.min(1, Number(level) || 0));
}

export function bindHudAudioAnalyser(analyserNode) {
  _hudAudioAnalyser = analyserNode || null;
  _hudAnalyserBuf = analyserNode ? new Uint8Array(analyserNode.frequencyBinCount) : null;
}

function normalizeHudState(rawState) {
  if (rawState === "responding") return "speaking";
  if (["idle", "listening", "thinking", "speaking"].includes(rawState)) return rawState;
  return "idle";
}

function getHudStateLabel(stateName) {
  switch (stateName) {
    case "listening":
      return "LISTENING...";
    case "thinking":
      return "COMPUTING...";
    case "speaking":
      return "SPEAKING...";
    default:
      return "CORE ONLINE";
  }
}

/**
 * Updates HUD state across both the welcome sphere and compact Voice HUD overlay.
 * @param {'idle'|'listening'|'thinking'|'speaking'|'responding'} newState
 */
export function setHudState(newState) {
  const validState = normalizeHudState(newState);
  currentHudState = validState;

  const cores = [
    { core: document.getElementById("hud-core"), label: document.getElementById("hud-state-text") },
    { core: document.getElementById("voice-hud-core"), label: document.getElementById("voice-hud-state-text") }
  ];

  const labelText = getHudStateLabel(validState);
  for (const item of cores) {
    if (!item.core) continue;
    item.core.classList.remove("idle", "listening", "thinking", "speaking", "responding");
    item.core.classList.add(validState);
    item.core.dataset.state = validState;
    if (item.label) item.label.textContent = labelText;
  }

  startHudAnimation();
}

export function getHudState() {
  return currentHudState;
}

function attachDragHandlers(core) {
  if (!core || core.dataset.hudDragBound === "true") return;
  core.dataset.hudDragBound = "true";

  let wasDrag = false;

  core.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button > 0) return;
    e.preventDefault();
    wasDrag = false;
    _dragActive = true;
    _dragLastX = e.clientX;
    _dragLastY = e.clientY;
    _dragDeltaX = 0;
    _dragDeltaY = 0;
    try {
      core.setPointerCapture(e.pointerId);
    } catch {}
  });

  core.addEventListener("pointermove", (e) => {
    if (!_dragActive) return;
    _dragDeltaX = e.clientX - _dragLastX;
    _dragDeltaY = e.clientY - _dragLastY;
    if (Math.abs(_dragDeltaX) > 2 || Math.abs(_dragDeltaY) > 2) wasDrag = true;
    _rotY += _dragDeltaX * 0.01;
    _rotX += _dragDeltaY * 0.01;
    _dragLastX = e.clientX;
    _dragLastY = e.clientY;
  });

  const endDrag = () => {
    if (!_dragActive) return;
    _dragActive = false;
    _velY = _dragDeltaX * 0.01;
    _velX = _dragDeltaY * 0.01;
  };

  core.addEventListener("pointerup", endDrag);
  core.addEventListener("pointercancel", endDrag);

  core.addEventListener("click", () => {
    if (wasDrag) return;
    if (core.id === "hud-core") {
      const states = ["idle", "listening", "thinking", "speaking"];
      setHudState(states[(states.indexOf(currentHudState) + 1) % states.length]);
    }
  });
}

export function initHudCore() {
  buildFibonacciLattice();

  const core = document.getElementById("hud-core");
  if (core) {
    let canvas = document.getElementById("hud-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "hud-canvas";
      canvas.className = "hud-canvas";
      core.prepend(canvas);
    }
    attachDragHandlers(core);

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        resizeCanvasForCore(canvas, core);
        if (!isHudAnimRunning) renderHudFrame(performance.now());
      });
      ro.observe(core);
    }
  }

  const vCore = document.getElementById("voice-hud-core");
  if (vCore) {
    attachDragHandlers(vCore);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopHudAnimation();
      _lastFrameTime = 0;
    } else {
      startHudAnimation();
    }
  });

  const welcome = document.getElementById("welcome-view");
  if (welcome) {
    const obs = new MutationObserver(() => {
      if (getActiveHudTargets().length) startHudAnimation();
      else stopHudAnimation();
    });
    obs.observe(welcome, { attributes: true, attributeFilter: ["class", "style"] });
  }

  const overlay = document.getElementById("voice-hud-overlay");
  if (overlay) {
    const obs = new MutationObserver(() => {
      if (getActiveHudTargets().length) startHudAnimation();
      else stopHudAnimation();
    });
    obs.observe(overlay, { attributes: true, attributeFilter: ["class", "style"] });
  }

  setHudState("idle");
  startHudAnimation();
}

window.setHudState = setHudState;
window.getHudState = getHudState;
window.startHudAnimation = startHudAnimation;
window.stopHudAnimation = stopHudAnimation;
window.setHudVoiceLevel = setHudVoiceLevel;
window.bindHudAudioAnalyser = bindHudAudioAnalyser;
