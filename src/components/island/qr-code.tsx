import { useMemo } from "react";
import { encodeQrMatrix } from "./qr-matrix";

const QUIET_ZONE = 4;

/**
 * Crisp zero-dependency SVG QR code with an ISO 4-module white quiet zone.
 */
export function QrCodeSvg({ value, label, size = 168 }: { value: string; label: string; size?: number }) {
  const { viewSize, path } = useMemo(() => {
    const matrix = encodeQrMatrix(value);
    const parts: string[] = [];
    for (let r = 0; r < matrix.size; r += 1) {
      for (let c = 0; c < matrix.size; c += 1) {
        if (matrix.modules[r]?.[c]) {
          parts.push(`M${c + QUIET_ZONE},${r + QUIET_ZONE}h1v1h-1z`);
        }
      }
    }
    return { viewSize: matrix.size + QUIET_ZONE * 2, path: parts.join("") };
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
      className="pairing-qr-svg"
    >
      <rect width={viewSize} height={viewSize} fill="#ffffff" />
      <path d={path} fill="#0b0d12" />
    </svg>
  );
}
