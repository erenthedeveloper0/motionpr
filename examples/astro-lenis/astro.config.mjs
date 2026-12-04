import { defineConfig } from "astro/config";

// One fixed address for `astro dev` and `astro preview`, so motionpr.config.ts knows where the
// site is.
export default defineConfig({
  server: { host: "127.0.0.1", port: 4321 },
});
