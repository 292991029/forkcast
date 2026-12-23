import { cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

function copyEmbedPlugin() {
  return {
    name: "copy-forkcast-embed",
    closeBundle() {
      const src = resolve(__dirname, "../../packages/player/dist/embed");
      const dest = resolve(__dirname, "dist/embed");
      if (!existsSync(src)) {
        throw new Error(`Missing embed bundle at ${src}. Run build for @forkcast/player first.`);
      }
      mkdirSync(dest, { recursive: true });
      cpSync(src, dest, { recursive: true });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? "./",
  worker: {
    format: "es",
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
  plugins: [copyEmbedPlugin()],
});
