import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
    watch: { ignored: ["**/test-results/**", "**/releases/**", "**/install/**", "**/screenshots/**", "**/artifacts/**", "**/.bunny-a/**"] },
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            // Desktop packages use a standalone Node handler; web deploys stay on Vercel.
            preset: process.env.JEV_DESKTOP_BUILD === "1" ? "node-middleware" : "vercel",
            serveStatic: process.env.JEV_DESKTOP_BUILD === "1" ? true : undefined,
            // nf3 otherwise traces from the drive root on Windows. Keep it
            // within the workspace, including package-build node_modules junctions.
            traceOpts:
              process.platform === "win32"
                ? { nft: { base: dirname(realpathSync("node_modules")) } }
                : undefined,
          }),
        ]
      : []),
    viteReact(),
  ],
}));
