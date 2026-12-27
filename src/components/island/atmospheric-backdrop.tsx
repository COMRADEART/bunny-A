import { useEffect, useRef } from "react";

/**
 * Restrained atmospheric light-fold backdrop (atmosphere-background skill).
 * Draws slow drifting vertical light curtains with a subtle focal bloom near the lower-right
 * edge behind dark liquid-glass surfaces. Automatically pauses when tab is hidden, ambient
 * motion is idle, reduced motion/transparency is active, or on non-glass themes.
 */
export function AtmosphericBackdrop({ active, dark }: { active: boolean; dark: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const transparencyQuery = window.matchMedia?.("(prefers-reduced-transparency: reduce)");
    const forcedQuery = window.matchMedia?.("(forced-colors: active)");

    let rafId: number | null = null;
    let width = 0;
    let height = 0;

    const resize = () => {
      // Render at half-scale CSS resolution for velvety softness and near-zero GPU load.
      width = Math.max(320, Math.round(window.innerWidth * 0.5));
      height = Math.max(240, Math.round(window.innerHeight * 0.5));
      canvas.width = width;
      canvas.height = height;
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, height);
      if (transparencyQuery?.matches || forcedQuery?.matches) return;

      const folds = 6;
      ctx.save();
      ctx.globalCompositeOperation = dark ? "screen" : "multiply";

      for (let i = 0; i < folds; i++) {
        const baseX = width * (0.14 + (i / (folds - 1)) * 0.78);
        const drift = Math.sin(t * (0.11 + i * 0.018) + i * 1.35) * (width * 0.055);
        const foldW = width * (0.16 + (i % 3) * 0.05);
        const x = baseX + drift;
        const intensity = (dark ? 0.045 : 0.028) * (0.72 + 0.28 * Math.sin(t * 0.19 + i * 2.1));

        const grad = ctx.createLinearGradient(x - foldW, 0, x + foldW, height);
        const tint =
          i % 2 === 0
            ? dark
              ? "134, 166, 255"
              : "42, 86, 198"
            : dark
              ? "110, 148, 232"
              : "88, 114, 190";
        grad.addColorStop(0, `rgba(${tint}, 0)`);
        grad.addColorStop(0.45, `rgba(${tint}, ${(intensity * 0.55).toFixed(4)})`);
        grad.addColorStop(0.85, `rgba(${tint}, ${intensity.toFixed(4)})`);
        grad.addColorStop(1, `rgba(${tint}, 0)`);

        ctx.fillStyle = grad;
        ctx.fillRect(x - foldW, 0, foldW * 2, height);
      }

      // Concentrated luminous lower-right focal bloom so glass rims pick up subtle depth.
      const bloomX = width * (0.84 + 0.03 * Math.sin(t * 0.09));
      const bloomY = height * (0.88 + 0.02 * Math.cos(t * 0.11));
      const bloomR = Math.max(width, height) * 0.56;
      const bloom = ctx.createRadialGradient(bloomX, bloomY, 0, bloomX, bloomY, bloomR);
      if (dark) {
        bloom.addColorStop(0, "rgba(124, 155, 255, 0.11)");
        bloom.addColorStop(0.42, "rgba(86, 118, 224, 0.045)");
        bloom.addColorStop(1, "rgba(11, 13, 18, 0)");
      } else {
        bloom.addColorStop(0, "rgba(42, 86, 198, 0.055)");
        bloom.addColorStop(0.45, "rgba(96, 128, 214, 0.02)");
        bloom.addColorStop(1, "rgba(243, 245, 249, 0)");
      }
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    };

    const stop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const frame = () => {
      rafId = null;
      if (document.hidden || motionQuery?.matches || transparencyQuery?.matches || forcedQuery?.matches) {
        draw(0);
        return;
      }
      draw(performance.now() / 1000);
      rafId = window.requestAnimationFrame(frame);
    };

    const start = () => {
      if (document.hidden || motionQuery?.matches) {
        stop();
        draw(0);
        return;
      }
      if (rafId === null) rafId = window.requestAnimationFrame(frame);
    };

    resize();
    start();

    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", start);
    motionQuery?.addEventListener("change", start);
    transparencyQuery?.addEventListener("change", start);

    return () => {
      stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", start);
      motionQuery?.removeEventListener("change", start);
      transparencyQuery?.removeEventListener("change", start);
    };
  }, [active, dark]);

  if (!active) return null;

  return <canvas ref={canvasRef} className="glass-atmosphere-canvas" aria-hidden="true" />;
}
