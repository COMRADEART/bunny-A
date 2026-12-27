import { useEffect, type RefObject } from "react";
import { computeFlashlight, FLASHLIGHT_RADIUS_PX, shouldEnableFlashlight } from "./flashlight-model";

const CARD_SELECTOR = '[data-fl-card], .t8-surface, .ch-agent, .st-card, .tg-preset, .cx-panel';

function readMediaEnv(root: HTMLElement): boolean {
  const coarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const forcedColors = window.matchMedia?.("(forced-colors: active)").matches ?? false;
  const reducedTransparency = window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches ?? false;
  const material = root.dataset.material ?? "";
  const highContrast = root.dataset.hc === "true";
  return shouldEnableFlashlight({ coarsePointer, forcedColors, reducedTransparency, material, highContrast });
}

function clearLit(elements: Iterable<HTMLElement>) {
  for (const el of elements) {
    el.removeAttribute("data-fl-lit");
  }
}

/**
 * Tracks a single document-level pointer light source across visible glass surfaces so
 * facing borders across gutters catch the same highlight. Batches all rect reads before
 * writes inside a single animation frame.
 */
export function usePointerFlashlight(rootRef: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled || typeof window === "undefined") return;
    if (!readMediaEnv(root)) return;

    const observed = new Set<HTMLElement>();
    const visible = new Set<HTMLElement>();
    let pointer: { x: number; y: number } | null = null;
    let rafId: number | null = null;
    let mutationRafId: number | null = null;

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const el = entry.target as HTMLElement;
                if (entry.isIntersecting) {
                  visible.add(el);
                } else {
                  visible.delete(el);
                  el.removeAttribute("data-fl-lit");
                }
              }
            },
            { rootMargin: `${FLASHLIGHT_RADIUS_PX}px` },
          )
        : null;

    const observeAll = () => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
      const scope = dialog ?? root;
      const candidates = scope.querySelectorAll<HTMLElement>(CARD_SELECTOR);
      const nextSet = new Set<HTMLElement>();
      for (const el of candidates) nextSet.add(el);

      for (const el of observed) {
        if (!nextSet.has(el)) {
          io?.unobserve(el);
          observed.delete(el);
          visible.delete(el);
          el.removeAttribute("data-fl-lit");
        }
      }
      for (const el of nextSet) {
        if (!observed.has(el)) {
          observed.add(el);
          if (io) io.observe(el);
          else visible.add(el);
        }
      }
    };

    const flush = () => {
      rafId = null;
      if (!pointer) {
        clearLit(visible);
        return;
      }
      if (!readMediaEnv(root)) {
        clearLit(visible);
        return;
      }
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
      const targets: HTMLElement[] = [];
      for (const el of visible) {
        if (dialog && !dialog.contains(el)) {
          el.removeAttribute("data-fl-lit");
          continue;
        }
        targets.push(el);
      }

      // Batch all geometry reads before mutating styles or attributes.
      const rects = targets.map((el) => el.getBoundingClientRect());
      for (let i = 0; i < targets.length; i += 1) {
        const el = targets[i]!;
        const sample = computeFlashlight(pointer, rects[i]!, FLASHLIGHT_RADIUS_PX);
        if (sample.lit) {
          el.style.setProperty("--fl-x", `${sample.x}px`);
          el.style.setProperty("--fl-y", `${sample.y}px`);
          el.setAttribute("data-fl-lit", "true");
        } else {
          el.removeAttribute("data-fl-lit");
        }
      }
    };

    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(flush);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointer = { x: event.clientX, y: event.clientY };
      schedule();
    };

    const onClear = () => {
      pointer = null;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      clearLit(observed);
    };

    const onGeometryChange = () => {
      if (!pointer) return;
      schedule();
    };

    const onPointerOut = (event: PointerEvent) => {
      if (event.relatedTarget === null) onClear();
    };

    observeAll();

    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            if (mutationRafId !== null) return;
            mutationRafId = window.requestAnimationFrame(() => {
              mutationRafId = null;
              observeAll();
              if (pointer) schedule();
            });
          })
        : null;
    mo?.observe(document.body, { childList: true, subtree: true });

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerout", onPointerOut, { passive: true });
    document.addEventListener("pointerleave", onClear, { passive: true });
    document.addEventListener("pointercancel", onClear, { passive: true });
    window.addEventListener("blur", onClear);
    window.addEventListener("scroll", onGeometryChange, { capture: true, passive: true });
    window.addEventListener("resize", onGeometryChange, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (mutationRafId !== null) window.cancelAnimationFrame(mutationRafId);
      mo?.disconnect();
      io?.disconnect();
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("pointerleave", onClear);
      document.removeEventListener("pointercancel", onClear);
      window.removeEventListener("blur", onClear);
      window.removeEventListener("scroll", onGeometryChange, { capture: true });
      window.removeEventListener("resize", onGeometryChange);
      clearLit(observed);
    };
  }, [rootRef, enabled]);
}
