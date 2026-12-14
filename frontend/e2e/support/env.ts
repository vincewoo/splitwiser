/**
 * Where the suite's two servers listen. Deliberately not the dev defaults
 * (8000 / 5173), so a run never collides with — or silently reuses — the
 * servers a developer already has open.
 */
export const API_PORT = Number(process.env.E2E_API_PORT ?? 8765);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5174);

export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
