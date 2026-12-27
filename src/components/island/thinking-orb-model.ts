/**
 * Semantic AI activity orb model (thinking-orbs skill contract).
 * Six hand-tuned monochrome Canvas 2D modes at strictly 20px or 64px:
 *   working -> orbits | searching -> globe | solving -> rubik
 *   listening -> wave | composing -> ribbon | shaping -> morph
 */

export type OrbState = "working" | "searching" | "solving" | "listening" | "composing" | "shaping";
export type OrbSize = 20 | 64;
export type OrbTheme = "auto" | "dark" | "light";
export type OrbMode = "orbits" | "globe" | "rubik" | "wave" | "ribbon" | "morph";

export const STATE_TO_MODE: Record<OrbState, OrbMode> = {
  working: "orbits",
  searching: "globe",
  solving: "rubik",
  listening: "wave",
  composing: "ribbon",
  shaping: "morph",
};

export const ORB_DEFAULT_LABEL: Record<OrbState, string> = {
  working: "Working…",
  searching: "Searching…",
  solving: "Reasoning…",
  listening: "Listening…",
  composing: "Composing…",
  shaping: "Shaping output…",
};

export interface OrbPreset {
  mode: OrbMode;
  speed: number;
  dotCount: number;
  dotRadius: number;
}

const PRESETS: Record<OrbSize, Record<OrbMode, { speed: number; dotCount: number; dotRadius: number }>> = {
  20: {
    orbits: { speed: 1.05, dotCount: 7, dotRadius: 1.45 },
    globe: { speed: 0.9, dotCount: 10, dotRadius: 1.25 },
    rubik: { speed: 0.85, dotCount: 9, dotRadius: 1.35 },
    wave: { speed: 1.25, dotCount: 5, dotRadius: 1.5 },
    ribbon: { speed: 1.0, dotCount: 8, dotRadius: 1.35 },
    morph: { speed: 0.95, dotCount: 8, dotRadius: 1.4 },
  },
  64: {
    orbits: { speed: 0.95, dotCount: 14, dotRadius: 2.35 },
    globe: { speed: 0.8, dotCount: 24, dotRadius: 1.9 },
    rubik: { speed: 0.8, dotCount: 16, dotRadius: 2.2 },
    wave: { speed: 1.15, dotCount: 9, dotRadius: 2.5 },
    ribbon: { speed: 0.95, dotCount: 16, dotRadius: 2.15 },
    morph: { speed: 0.9, dotCount: 18, dotRadius: 2.1 },
  },
};

export function resolveOrbPreset(state: OrbState, size: OrbSize): OrbPreset {
  const mode = STATE_TO_MODE[state];
  const tuned = PRESETS[size][mode];
  return { mode, ...tuned };
}

/**
 * Truthful mapping from Bunny-A host/agent/task lifecycle states to a semantic OrbState.
 * Returns null for idle, completed, failed, cancelled, or unknown states so the orb disappears cleanly.
 */
export function orbStateForTaskPhase(phase: string | null | undefined): OrbState | null {
  if (!phase) return null;
  const p = phase.toLowerCase();
  if (p === "routing" || p === "planning" || p === "thinking" || p === "reasoning" || p === "solving") return "solving";
  if (p === "searching" || p === "researching" || p === "browsing" || p === "retrieving") return "searching";
  if (p === "listening" || p === "capturing" || p === "recording") return "listening";
  if (p === "composing" || p === "writing" || p === "drafting" || p === "speaking" || p === "streaming") return "composing";
  if (p === "shaping" || p === "building" || p === "creating" || p === "coding" || p === "generating") return "shaping";
  if (p === "running" || p === "working" || p === "executing" || p === "starting" || p === "active" || p === "busy" || p === "submitting") {
    return "working";
  }
  return null;
}

/**
 * Draws one deterministic monochrome frame onto a Canvas 2D context sized in CSS pixels (caller handles DPR transform).
 * `onDarkSurface === true` paints crisp light ink; `false` paints deep graphite ink.
 */
export function drawOrbFrame(
  ctx: CanvasRenderingContext2D,
  size: OrbSize,
  preset: OrbPreset,
  timeSeconds: number,
  onDarkSurface: boolean,
) {
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.36;
  const rgb = onDarkSurface ? "238, 241, 250" : "18, 23, 38";
  const t = timeSeconds * preset.speed;
  const n = preset.dotCount;
  const baseR = preset.dotRadius;

  switch (preset.mode) {
    case "orbits": {
      for (let i = 0; i < n; i++) {
        const ring = i % 2 === 0 ? 1 : 0.62;
        const tilt = i % 2 === 0 ? 0.55 : -0.68;
        const angle = (i / n) * Math.PI * 2 + t * (i % 2 === 0 ? 1.55 : -2.05);
        const x0 = Math.cos(angle) * radius * ring;
        const y0 = Math.sin(angle) * radius * ring * 0.46;
        const x = cx + x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
        const y = cy + x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
        const depth = (Math.sin(angle) + 1) * 0.5;
        const alpha = 0.28 + depth * 0.68;
        const r = baseR * (0.72 + depth * 0.42);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case "globe": {
      const golden = Math.PI * (3 - Math.sqrt(5));
      for (let i = 0; i < n; i++) {
        const yNorm = 1 - (i / Math.max(1, n - 1)) * 2;
        const sliceR = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
        const theta = golden * i + t * 1.4;
        const x3 = Math.cos(theta) * sliceR;
        const z3 = Math.sin(theta) * sliceR;
        const depth = (z3 + 1) * 0.5;
        const x = cx + x3 * radius;
        const y = cy + yNorm * radius * 0.88;
        const alpha = 0.22 + depth * 0.74;
        const r = baseR * (0.68 + depth * 0.48);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case "rubik": {
      const grid = size === 20 ? 3 : 4;
      const step = (radius * 1.45) / (grid - 1);
      const start = -step * ((grid - 1) / 2);
      const rot = t * 0.85;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (let gx = 0; gx < grid; gx++) {
        for (let gy = 0; gy < grid; gy++) {
          const lx = start + gx * step;
          const ly = start + gy * step;
          const phase = (gx * 0.7 + gy * 0.9) + t * 2.1;
          const pulse = 0.5 + 0.5 * Math.sin(phase);
          const rx = lx * cosR - ly * sinR;
          const ry = (lx * sinR + ly * cosR) * (0.82 + 0.12 * Math.sin(t * 1.1));
          const alpha = 0.26 + pulse * 0.7;
          const r = baseR * (0.7 + pulse * 0.38);
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx + rx, cy + ry, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }

    case "wave": {
      const span = radius * 1.85;
      for (let i = 0; i < n; i++) {
        const u = n === 1 ? 0.5 : i / (n - 1);
        const envelope = Math.sin(u * Math.PI);
        const amp = Math.sin(t * 3.4 - u * Math.PI * 2.2) * radius * 0.52 * (0.35 + 0.65 * envelope);
        const x = cx - span / 2 + u * span;
        const y = cy + amp;
        const alpha = 0.34 + envelope * 0.62;
        const r = baseR * (0.75 + envelope * 0.35);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case "ribbon": {
      for (let i = 0; i < n; i++) {
        const u = i / n;
        const a = u * Math.PI * 2 + t * 1.65;
        const x = cx + Math.sin(a) * radius;
        const y = cy + Math.sin(a * 2) * radius * 0.5;
        const depth = (Math.cos(a) + 1) * 0.5;
        const alpha = 0.24 + depth * 0.72;
        const r = baseR * (0.7 + depth * 0.44);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case "morph": {
      const morphMix = 0.5 + 0.5 * Math.sin(t * 1.3);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + t * 0.7;
        const petal = 1 + 0.28 * Math.cos(3 * a - t * 1.6) * morphMix;
        const rDist = radius * (0.74 + 0.26 * petal);
        const x = cx + Math.cos(a) * rDist;
        const y = cy + Math.sin(a) * rDist;
        const alpha = 0.32 + 0.62 * (0.5 + 0.5 * Math.sin(a * 2 + t * 2.0));
        const r = baseR * (0.76 + 0.36 * morphMix);
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }
}
