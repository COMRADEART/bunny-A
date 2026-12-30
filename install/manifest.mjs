export const desktopManifest = {
  name: "Bunny-A",
  short_name: "Bunny-A",
  description: "Route tasks to your computer's AI agents and review their results.",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#0b101b",
  theme_color: "#0b101b",
  prefer_related_applications: false,
  icons: [
    { src: "/bunny-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/bunny-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
  ],
};

/**
 * Sent with every page. Never framed (approval clickjacking), no address given away, and only Bunny's own code runs and is
 * talked to. Inline code is needed for the page's first paint.
 */
export const PAGE_HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self'",
  "referrer-policy": "no-referrer",
};

export function allowedOrigins(remoteUrl, port = 8082) {
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  if (remoteUrl) {
    const url = new URL(remoteUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Remote address must be an HTTPS origin without credentials, path, or query.");
    }
    origins.add(url.origin);
  }
  return origins;
}

export function requestAllowed(headers, method, origins, path = "/") {
  const hosts = new Set([...origins].map((origin) => new URL(origin).host));
  if (!hosts.has(headers.host)) return false;
  if (headers["x-forwarded-host"] && !hosts.has(headers["x-forwarded-host"])) return false;
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && headers.origin && !origins.has(headers.origin)) return false;
  // Opening the page itself from a link in a mail or chat is fine: it carries no cookie and can do nothing yet.
  const opening = method === "GET" && headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document" && /^\/(?!api(?![a-z0-9-]))[a-z0-9-]*(?:[?#]|$)/.test(path);
  if (headers["sec-fetch-site"] === "cross-site" && !opening) return false;
  return true;
}
