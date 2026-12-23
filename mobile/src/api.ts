import { createNexusClient, fetchTransport } from "@nexus/shared";

// The backend is reached at /api on the origin serving this app: the backend
// allows no cross-origin calls. `tailscale serve` on the Pi, or Vite's proxy in
// dev, forwards it (see README.md).
export const API_ORIGIN = window.location.origin;
// Inlined from mobile/.env at build time (see .env.example).
const API_TOKEN = import.meta.env.VITE_NEXUS_API_TOKEN ?? "";

export const api = createNexusClient(
    fetchTransport({ origin: API_ORIGIN, token: API_TOKEN, client: "mobile", timeoutMs: 8000 }),
);
