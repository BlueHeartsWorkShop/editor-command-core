import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: path.resolve(__dirname),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^editor-command-core\/react$/,
        replacement: path.resolve(__dirname, "../src/adapters/react.ts"),
      },
      {
        find: /^editor-command-core$/,
        replacement: path.resolve(__dirname, "../src/index.ts"),
      },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
});
