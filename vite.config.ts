import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

// Files from public/ the staff counter needs offline. The landing page's large
// images are left out so they aren't downloaded onto every staff device.
const PUBLIC_SHELL = [
  "favicon.png",
  "brand.jpg",
  "brand-logo.png",
  "manifest.webmanifest",
  "manifest-taekwondo.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
  "icons/apple-touch-icon.png",
];

/**
 * Writes dist/sw.js from src/service-worker.js with the exact list of files in
 * this build. Its version is a hash of their contents, so every deploy that
 * changes anything installs as a new version, and nothing else does.
 */
export function serviceWorker(): Plugin {
  const root = new URL(".", import.meta.url);
  return {
    name: "busy-brewing-service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const template = readFileSync(
        new URL("src/service-worker.js", root),
        "utf8",
      );
      const built = Object.keys(bundle)
        .filter((f) => !f.endsWith(".map"))
        .sort();
      if (!built.includes("index.html"))
        this.error("index.html is missing from the bundle");
      const hash = createHash("sha256").update(template);
      for (const f of built) {
        const out = bundle[f];
        hash.update(f).update(out.type === "chunk" ? out.code : out.source);
      }
      for (const f of PUBLIC_SHELL)
        hash.update(f).update(readFileSync(new URL(`public/${f}`, root)));
      const urls = [...built, ...PUBLIC_SHELL].map((f) => `/${f}`);
      // Web fonts the stylesheets @import, so the worker can keep them offline.
      const fonts = new Set<string>();
      for (const f of built) {
        const out = bundle[f];
        if (out.type !== "asset" || !f.endsWith(".css")) continue;
        for (const m of String(out.source).matchAll(
          /@import\s*(?:url\(\s*)?["']?(https:\/\/fonts\.googleapis\.com\/[^"')\s]+)/g,
        ))
          fonts.add(m[1]);
      }
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: template
          .replace("self.__PRECACHE__", JSON.stringify(urls))
          .replace("self.__FONT_CSS__", JSON.stringify([...fonts]))
          .replace("__VERSION__", hash.digest("hex").slice(0, 12)),
      });
    },
  };
}

export default defineConfig({ plugins: [serviceWorker()] });
