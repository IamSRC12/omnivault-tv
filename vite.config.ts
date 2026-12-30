import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isApk = process.env.VITE_APK === "1";

// https://vite.dev/config/
export default defineConfig({
  base: isApk ? "/" : "./",
  plugins: isApk ? [react(), tailwindcss()] : [react(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    exclude: ["node_modules/**", "dist/**", "browser-extension/**"],
  },
});
