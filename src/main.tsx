import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
const Landing = lazy(() => import("./Landing"));
const Staff = lazy(() => import("./StaffGate"));
const Hop = lazy(() => import("./hop/HopGate"));
// A stylesheet that can't fully load (e.g. web fonts while offline) must not
// stop the page from opening. A missing script still fails on its own.
window.addEventListener("vite:preloadError", (e) => e.preventDefault());
const path = window.location.pathname.replace(/\/+$/, "") || "/";
// The HOP counter is an installable app that works offline.
if (path === "/hop") void import("./pwa").then((m) => m.setupPwa());
createRoot(document.getElementById("root")!).render(
  <Suspense fallback={<p role="status">Loading Busy Brewing…</p>}>
    {path === "/" ? (
      <Landing />
    ) : path === "/staff" ? (
      <Staff />
    ) : path === "/hop" ? (
      <Hop />
    ) : (
      <main>
        <h1>Page not found</h1>
        <a href="/">Back to Busy Brewing</a>
      </main>
    )}
  </Suspense>,
);
