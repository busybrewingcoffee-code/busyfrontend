// Localhost preview against the mock API (scripts/mock-api.mjs), reachable from
// any device on the same Wi-Fi. .env.mock points Supabase at this dev server
// (Mac's Wi-Fi address), which forwards to the mock, so phones can reach it.
// Not used for production builds.
//   npm run dev:mock      → live-reloading dev server (no service worker)
//   npm run preview:mock  → production build with the offline app (service
//                           worker), to try offline mode. Service workers only
//                           run on localhost or https, so test offline loading
//                           at http://localhost:5190/hop.
import { defineConfig } from "vite";
import { serviceWorker } from "./vite.config";

const mock = `http://127.0.0.1:${process.env.MOCK_PORT || 54330}`;
const proxy = { "/auth/v1": mock, "/rest/v1": mock };
export default defineConfig({
  plugins: [serviceWorker()],
  server: {
    host: "0.0.0.0",
    port: 5190,
    strictPort: true,
    proxy,
  },
  preview: {
    host: "0.0.0.0",
    port: 5190,
    strictPort: true,
    proxy,
  },
});
