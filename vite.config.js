import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Proxies /coolify-api/* -> http://172.198.137.240:8000/api/v1/*
// This avoids browser CORS errors when calling Coolify from localhost.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/coolify-api": {
        target: "http://172.198.137.240:8000", // Coolify VM
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/coolify-api/, "/api/v1"),
      },
    },
  },
});