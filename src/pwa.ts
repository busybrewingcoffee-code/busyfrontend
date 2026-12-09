import { useSyncExternalStore } from "react";
import { CURRENT } from "./hop/events";

// Makes the staff counter an installable app that opens without internet.
// Only /hop opts in: the public landing page stays a plain website.

let waiting: ServiceWorker | null = null;
let updating = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function addHead() {
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.head.append(el);
  };
  add("link", { rel: "manifest", href: CURRENT.manifest });
  add("link", { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" });
  add("meta", { name: "mobile-web-app-capable", content: "yes" });
  add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
  add("meta", { name: "apple-mobile-web-app-title", content: "Busy Brewing" });
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", "#fffdf9");
}

export function setupPwa() {
  addHead();
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const start = async () => {
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      const track = (w: ServiceWorker | null) => {
        if (!w) return;
        const check = () => {
          // "installed" with a page already controlled = a new version is ready.
          if (w.state === "installed" && navigator.serviceWorker.controller) {
            waiting = w;
            emit();
          }
        };
        check();
        w.addEventListener("statechange", check);
      };
      track(reg.waiting);
      track(reg.installing);
      reg.addEventListener("updatefound", () => track(reg.installing));
      // A counter can stay open for days: look for a new version now and then.
      setInterval(
        () => {
          if (document.visibilityState === "visible" && navigator.onLine)
            reg.update().catch(() => {});
        },
        30 * 60 * 1000,
      );
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (updating) location.reload();
      });
    } catch {
      /* unsupported or blocked: the app still works online */
    }
  };
  if (document.readyState === "complete") void start();
  else window.addEventListener("load", () => void start(), { once: true });
}

/** True when a new version has downloaded and is ready to switch to. */
export function useUpdateReady() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting !== null,
  );
}

/** Switch to the downloaded version (reloads the page; queued work is kept). */
export function applyUpdate() {
  if (!waiting) return;
  updating = true;
  waiting.postMessage("skip-waiting");
}
