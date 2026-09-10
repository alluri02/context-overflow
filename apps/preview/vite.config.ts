import { defineConfig } from "vite";

export default defineConfig({
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: false },
  server: { host: "127.0.0.1", strictPort: true },
});
