import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  resolve: {
    alias: {
      "@forkcast/core": resolve(__dirname, "../core/src/index.ts"),
    },
  },
  worker: {
    format: "es",
  },
  build: {
    outDir: "dist/embed",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
    minify: "esbuild",
    rollupOptions: {
      input: {
        "forkcast-player": "src/embed.ts",
        "bashkit-worker": "../core/src/bashkit-worker.ts",
      },
      preserveEntrySignatures: "exports-only",
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (
            norm.endsWith("/packages/player/src/submission-capture.ts") ||
            norm.endsWith("/packages/core/src/branch.ts") ||
            norm.endsWith("/packages/core/src/recorder.ts") ||
            norm.endsWith("/packages/core/src/secret-scan.ts")
          ) {
            return "submission-capture";
          }
          if (
            norm.endsWith("/packages/core/src/bashkit-adapter.ts") ||
            norm.endsWith("/packages/core/src/adapter.ts") ||
            norm.endsWith("/packages/core/src/schema.ts") ||
            norm.endsWith("/packages/core/src/state.ts")
          ) {
            return "core-runtime";
          }
          return undefined;
        },
      },
    },
  },
});
