import { useEffect, useRef, type CanvasHTMLAttributes } from "react";
import {
  drawOrbFrame,
  ORB_DEFAULT_LABEL,
  resolveOrbPreset,
  type OrbSize,
  type OrbState,
  type OrbTheme,
} from "./thinking-orb-model";

export interface ThinkingOrbProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "width" | "height"> {
  state?: OrbState;
  size?: OrbSize;
  theme?: OrbTheme;
  speed?: number;
  paused?: boolean;
}

function resolveDarkSurface(canvas: HTMLCanvasElement, theme: OrbTheme): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  const themed = canvas.closest<HTMLElement>("[data-theme], .dark, .light");
  if (themed) {
    const dt = themed.getAttribute("data-theme");
    if (dt === "dark") return true;
    if (dt === "light") return false;
    if (themed.classList.contains("dark")) return true;
    if (themed.classList.contains("light")) return false;
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/**
 * Monochrome Canvas 2D AI activity orb following the thinking-orbs contract:
 * - Strictly 20px or 64px tuned presets, DPR capped at 2
 * - Shared performance.now() clock so multiple orbs stay in phase
 * - Pauses when offscreen (IntersectionObserver) or when tab is hidden
 * - Renders a single static representative frame under prefers-reduced-motion
 */
export function ThinkingOrb({
  state = "working",
  size = 20,
  theme = "auto",
  speed = 1,
  paused = false,
  className,
  style,
  "aria-label": ariaLabel,
  "aria-hidden": ariaHidden,
  role,
  ...rest
}: ThinkingOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const preset = resolveOrbPreset(state, size);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const schemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");

    let visible = true;
    let rafId: number | null = null;
    let frozenTime = 1.25;

    const paint = (timeSeconds: number) => {
      const dark = resolveDarkSurface(canvas, theme);
      drawOrbFrame(ctx, size, preset, timeSeconds * speed, dark);
    };

    const isStatic = () => paused || (motionQuery?.matches ?? false);

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = () => {
      rafId = null;
      if (!visible || document.hidden) return;
      if (isStatic()) {
        paint(frozenTime);
        return;
      }
      const nowSec = performance.now() / 1000;
      frozenTime = nowSec;
      paint(nowSec);
      rafId = window.requestAnimationFrame(tick);
    };

    const startOrPaint = () => {
      if (!visible || document.hidden) {
        stopLoop();
        return;
      }
      if (isStatic()) {
        stopLoop();
        paint(frozenTime);
        return;
      }
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            visible = entries.some((entry) => entry.isIntersecting);
            startOrPaint();
          })
        : null;
    io?.observe(canvas);

    // Watch ancestor theme flips so live light/dark switching updates even while paused or reduced-motion.
    const themeAncestor = canvas.closest<HTMLElement>("[data-theme]") ?? document.documentElement;
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            if (isStatic()) paint(frozenTime);
          })
        : null;
    mo?.observe(themeAncestor, { attributes: true, attributeFilter: ["data-theme", "class"] });

    const onVisibility = () => startOrPaint();
    const onMedia = () => startOrPaint();

    document.addEventListener("visibilitychange", onVisibility);
    motionQuery?.addEventListener("change", onMedia);
    schemeQuery?.addEventListener("change", onMedia);

    startOrPaint();

    return () => {
      stopLoop();
      io?.disconnect();
      mo?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      motionQuery?.removeEventListener("change", onMedia);
      schemeQuery?.removeEventListener("change", onMedia);
    };
  }, [state, size, theme, speed, paused]);

  const hidden = ariaHidden === true || ariaHidden === "true";

  return (
    <canvas
      ref={canvasRef}
      className={className ? `thinking-orb ${className}` : "thinking-orb"}
      style={{ width: size, height: size, display: "inline-block", flexShrink: 0, ...style }}
      role={hidden ? undefined : (role ?? "img")}
      aria-hidden={ariaHidden}
      aria-label={hidden ? undefined : (ariaLabel ?? ORB_DEFAULT_LABEL[state])}
      data-orb-state={state}
      data-orb-size={size}
      {...rest}
    />
  );
}
