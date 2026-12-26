import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig(async () => ({
  plugins: [solid()],
  clearScreen: false,
  // The web view of macOS 13.3, the oldest system of the app.
  build: { target: "safari16.4" },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
