/**
 * Stepped multi-layer progressive backdrop blur mask positioned beneath sticky chrome
 * so scrolled content softens seamlessly without obscuring controls.
 */
export function ProgressiveBlur({ placement = "top" }: { placement?: "top" | "bottom" }) {
  return (
    <div className="glass-progressive-blur" data-placement={placement} aria-hidden="true">
      <div />
      <div />
      <div />
      <div />
      <div />
      <div />
    </div>
  );
}
