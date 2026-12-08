import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  server: { port: 4801, proxy: { "/api": "http://127.0.0.1:4800" } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        character: resolve(import.meta.dirname, "character.html"),
        lab: resolve(import.meta.dirname, "lab.html"),
        stage: resolve(import.meta.dirname, "stage.html"),
      },
    },
  },
});
