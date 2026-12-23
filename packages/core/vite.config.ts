import { defineConfig } from "vite";
import dts from "vite-plugin-dts";

export default defineConfig({
  worker: {
    format: "es",
  },
  build: {
    lib: {
      entry: {
        index: "src/index.ts",
        "bashkit-worker": "src/bashkit-worker.ts",
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: ["@everruns/bashkit-wasm"],
      output: {
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
    sourcemap: true,
    emptyOutDir: true,
  },
  plugins: [
    dts({
      rollupTypes: false,
      entryRoot: "src",
      tsconfigPath: "./tsconfig.json",
    }),
  ],
});
