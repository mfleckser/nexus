import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const BACKGROUND = "#16171b"; // --bg-app in src/theme.css

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, import.meta.dirname);
    // The app calls /api on its own origin (the backend sends no CORS headers).
    // On the Pi `tailscale serve` routes it to the backend; here Vite does.
    const proxy = {
        "/api": { target: env.VITE_NEXUS_API_URL || "http://127.0.0.1:5055", changeOrigin: true },
    };
    return {
        plugins: [
            react(),
            // Home-screen manifest, plus a service worker that keeps the app's
            // own files on the phone so it opens while the backend is down. API
            // calls never go through its cache.
            VitePWA({
                registerType: "autoUpdate",
                includeAssets: ["favicon.png", "apple-touch-icon.png"],
                workbox: { navigateFallbackDenylist: [/^\/api\//] },
                manifest: {
                    name: "Nexus",
                    short_name: "Nexus",
                    display: "standalone",
                    orientation: "portrait",
                    background_color: BACKGROUND,
                    theme_color: BACKGROUND,
                    icons: [
                        { src: "icon-192.png", sizes: "192x192", type: "image/png" },
                        { src: "icon-512.png", sizes: "512x512", type: "image/png" },
                    ],
                },
            }),
        ],
        server: { proxy },
        preview: { proxy },
    };
});
