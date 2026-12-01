/**
 * UI Studio preview document. Dependency-free so the Island can import it. The CSP is injected for the preview only;
 * stored and exported HTML is never modified (design: docs/superpowers/specs/2026-11-30-ui-studio-design.md).
 */
export const UI_STUDIO_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'";
const META = `<meta http-equiv="Content-Security-Policy" content="${UI_STUDIO_PREVIEW_CSP}">`;

/** The page with the preview CSP as the first element of <head> (a <head> is created when the page has none). */
export function previewDoc(html: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + META + html.slice(head.index + head[0].length);
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + `<head>${META}</head>` + html.slice(root.index + root[0].length);
  return `<head>${META}</head>${html}`;
}
