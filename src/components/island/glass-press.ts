import { useEffect, type RefObject } from "react";
import { computePressGeometry, type GlassPressGeometry } from "./glass-press-model";

export { computePressGeometry, type GlassPressGeometry };

/**
 * Fingertip-local press deformation & refractive release wave (shade-glass-button-press skill).
 *
 * Treats contact, hold, and release as separate events on native <button> controls:
 * - Pointer down records local (x, y) contact relative to the undeformed button and computes exact
 *   physical reach to the farthest corner so wide and square buttons share the same wave speed.
 * - Release triggers a 760ms expanding crest + specular rim highlight gated by edge distance.
 * - Keyboard Enter / Space uses the button center as contact.
 * - Under prefers-reduced-motion or data-motion!="full", uses a static held highlight without wave motion.
 */

const PRESS_SELECTOR =
  ".btn, .ch-chip, .ch-quick button, .mode-selector button, .app-sidebar nav button, .quiet-button, .icon-button";

export function useGlassButtonPress(rootRef: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled || typeof window === "undefined") return;

    const releaseTimers = new WeakMap<HTMLElement, number>();
    let heldButton: HTMLElement | null = null;
    let heldPointerId: number | null = null;

    const isReduced = () =>
      (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false) ||
      root.dataset.motion !== "full";

    const findTarget = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      const btn = target.closest<HTMLElement>(PRESS_SELECTOR);
      if (!btn || !root.contains(btn)) return null;
      if (btn instanceof HTMLButtonElement && btn.disabled) return null;
      return btn;
    };

    const setGeometry = (btn: HTMLElement, g: GlassPressGeometry) => {
      btn.style.setProperty("--gp-x", `${g.x.toFixed(1)}px`);
      btn.style.setProperty("--gp-y", `${g.y.toFixed(1)}px`);
      btn.style.setProperty("--gp-reach", `${Math.ceil(g.reach)}px`);
    };

    const triggerRelease = (btn: HTMLElement) => {
      btn.removeAttribute("data-gp-held");
      if (isReduced()) return;
      const prev = releaseTimers.get(btn);
      if (prev !== undefined) window.clearTimeout(prev);
      // Restart wave cleanly if double-tapped.
      btn.removeAttribute("data-gp-wave");
      void btn.offsetWidth;
      btn.setAttribute("data-gp-wave", "true");
      const timer = window.setTimeout(() => {
        btn.removeAttribute("data-gp-wave");
        releaseTimers.delete(btn);
      }, 760);
      releaseTimers.set(btn, timer);
    };

    const clearHold = () => {
      if (heldButton) {
        heldButton.removeAttribute("data-gp-held");
        heldButton = null;
        heldPointerId = null;
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      const btn = findTarget(event.target);
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setGeometry(btn, computePressGeometry(event.clientX, event.clientY, rect));
      btn.setAttribute("data-gp-held", "true");
      heldButton = btn;
      heldPointerId = event.pointerId;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!heldButton || (heldPointerId !== null && event.pointerId !== heldPointerId)) return;
      const btn = heldButton;
      heldButton = null;
      heldPointerId = null;
      triggerRelease(btn);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
      const btn = findTarget(event.target);
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setGeometry(btn, {
        x: rect.width / 2,
        y: rect.height / 2,
        reach: Math.hypot(rect.width / 2, rect.height / 2),
      });
      btn.setAttribute("data-gp-held", "true");
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const btn = findTarget(event.target);
      if (!btn) return;
      triggerRelease(btn);
    };

    root.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", clearHold, { passive: true });
    window.addEventListener("blur", clearHold);
    root.addEventListener("keydown", onKeyDown, { passive: true });
    root.addEventListener("keyup", onKeyUp, { passive: true });

    return () => {
      root.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", clearHold);
      window.removeEventListener("blur", clearHold);
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("keyup", onKeyUp);
      clearHold();
    };
  }, [rootRef, enabled]);
}
