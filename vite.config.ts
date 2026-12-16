import { readFile } from "node:fs/promises";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import {
  defineConfig,
  normalizePath,
  transformWithEsbuild,
  type Plugin,
} from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

// `import url from "./x.ts?frame-script"`: the URL of `x.ts` compiled alone, for a sandboxed frame's
// classic `<script src>`. Vite's `?url` would ship the TypeScript source as is.
function frameScripts(): Plugin {
  let build = false;
  let base = "/";
  let root = "";
  return {
    name: "soreno-frame-scripts",
    configResolved(config) {
      build = config.command === "build";
      base = config.base;
      root = config.root;
    },
    async load(id) {
      const [file, query] = id.split("?");
      if (query !== "frame-script") return;
      // The dev server already serves `.ts` files compiled.
      if (!build)
        return `export default ${JSON.stringify(base + normalizePath(path.relative(root, file)))};`;
      const { code } = await transformWithEsbuild(
        await readFile(file, "utf8"),
        file,
        { minify: true },
      );
      const reference = this.emitFile({
        type: "asset",
        name: `${path.basename(file, ".ts")}.js`,
        source: code,
      });
      return `export default import.meta.ROLLUP_FILE_URL_${reference};`;
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  envPrefix: ["VITE_", "TAURI_ENV_"],
  plugins: [react(), tailwindcss(), frameScripts()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
