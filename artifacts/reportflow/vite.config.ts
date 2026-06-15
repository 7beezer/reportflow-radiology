import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig(async ({ command }) => {
  const isBuild = command === "build";

  const rawPort = process.env.PORT;
  if (!isBuild && !rawPort) {
    throw new Error(
      "PORT environment variable is required but was not provided.",
    );
  }
  const port = rawPort ? Number(rawPort) : 5173;
  if (!isBuild && (Number.isNaN(port) || port <= 0)) {
    throw new Error(`Invalid PORT value: "${rawPort}"`);
  }

  const basePath = process.env.BASE_PATH;
  if (!isBuild && !basePath) {
    throw new Error(
      "BASE_PATH environment variable is required but was not provided.",
    );
  }

  // Never load Replit dev plugins inside a Tauri build — they inject browser
  // tooling that breaks the Tauri webview (white screen on startup).
  const isTauriBuild =
    process.env.TAURI_ENV_TARGET_TRIPLE !== undefined ||
    process.env.TAURI_DEBUG !== undefined ||
    process.env.TAURI !== undefined;

  return {
    base: basePath ?? "/",
    plugins: [
      react(),
      tailwindcss(),
      ...(!isBuild &&
      !isTauriBuild &&
      process.env.NODE_ENV !== "production" &&
      process.env.REPL_ID !== undefined
        ? [
            (await import("@replit/vite-plugin-runtime-error-modal")).default(),
            await import("@replit/vite-plugin-cartographer").then((m) =>
              m.cartographer({
                root: path.resolve(import.meta.dirname, ".."),
              }),
            ),
            await import("@replit/vite-plugin-dev-banner").then((m) =>
              m.devBanner(),
            ),
          ]
        : []),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
      },
      dedupe: ["react", "react-dom"],
    },
    root: path.resolve(import.meta.dirname),
    build: {
      outDir: path.resolve(import.meta.dirname, "dist/public"),
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            // Heavy PDF engine — loaded lazily on report-view only
            if (id.includes("@react-pdf")) return "vendor-pdf";
            // Rich-text editor (tiptap + prosemirror)
            if (id.includes("@tiptap") || id.includes("prosemirror")) return "vendor-editor";
            // Charts
            if (id.includes("recharts") || id.includes("d3-") || id.includes("victory-vendor")) return "vendor-charts";
            // Animation
            if (id.includes("framer-motion")) return "vendor-motion";
            // Icon set (large — split from main bundle)
            if (id.includes("lucide-react")) return "vendor-icons";
            // Date utilities
            if (id.includes("date-fns")) return "vendor-date";
            // React Query
            if (id.includes("@tanstack")) return "vendor-query";
            // React core
            if (id.includes("react-dom") || id.includes("/react/")) return "vendor-react";
            return undefined;
          },
        },
      },
    },
    server: {
      port,
      strictPort: true,
      host: "0.0.0.0",
      allowedHosts: true,
      fs: {
        strict: true,
      },
    },
    preview: {
      port,
      host: "0.0.0.0",
      allowedHosts: true,
    },
  };
});
