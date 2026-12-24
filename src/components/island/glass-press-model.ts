/**
 * Pure geometry model for fingertip-local glass press deformation & release wave
 * (shade-glass-button-press skill).
 */

export interface GlassPressGeometry {
  x: number;
  y: number;
  reach: number;
}

export function computePressGeometry(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): GlassPressGeometry {
  const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
  const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
  const farX = Math.max(x, rect.width - x);
  const farY = Math.max(y, rect.height - y);
  return { x, y, reach: Math.hypot(farX, farY) };
}
