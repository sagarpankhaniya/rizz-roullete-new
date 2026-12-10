import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";

const adminBase = process.env.VITE_ADMIN_BASE_PATH || "/admin/";
const normalizedAdminBase = adminBase.endsWith("/") ? adminBase : `${adminBase}/`;

// https://vite.dev/config/
export default defineConfig({
  base: normalizedAdminBase,
  server: {
    port: 5174,
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
  plugins: [
    react(),
    svgr({
      svgrOptions: {
        icon: true,
        // This will transform your SVG to a React component
        exportType: "named",
        namedExport: "ReactComponent",
      },
    }),
  ],
});
