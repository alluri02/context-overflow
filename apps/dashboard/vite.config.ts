import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("./client/", import.meta.url)),
  build: { outDir: fileURLToPath(new URL("./dist/client/", import.meta.url)), emptyOutDir: true, sourcemap: false },
  server: { host: "127.0.0.1", strictPort: true },
});
