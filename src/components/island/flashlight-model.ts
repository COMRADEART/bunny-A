export const FLASHLIGHT_RADIUS_PX = 280;

export type RectLike = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type FlashlightSample = {
  x: number;
  y: number;
  lit: boolean;
};

/**
 * Computes pointer coordinates relative to a card rect (unclamped so adjacent cards
 * across a gutter pick up the facing edge highlight) and whether the card lies within
 * the light radius.
 */
export function computeFlashlight(
  pointer: { x: number; y: number },
  rect: RectLike,
  radius: number = FLASHLIGHT_RADIUS_PX,
): FlashlightSample {
  const x = pointer.x - rect.left;
  const y = pointer.y - rect.top;
  const dx = Math.max(0, -x, x - rect.width);
  const dy = Math.max(0, -y, y - rect.height);
  const lit = rect.width > 0 && rect.height > 0 && radius > 0 && Math.hypot(dx, dy) < radius;
  return {
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    lit,
  };
}

export function shouldEnableFlashlight(env: {
  coarsePointer: boolean;
  forcedColors: boolean;
  reducedTransparency: boolean;
  material: string;
  highContrast: boolean;
}): boolean {
  if (env.coarsePointer) return false;
  if (env.forcedColors) return false;
  if (env.reducedTransparency) return false;
  if (env.highContrast) return false;
  return env.material === "glass";
}
