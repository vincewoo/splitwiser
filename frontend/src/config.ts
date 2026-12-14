/**
 * Application configuration
 * Centralizes environment-specific settings
 */

// Use relative URL in production (goes through nginx proxy), absolute in development
// In dev, use the current hostname so it works from other devices on the network.
// VITE_API_PORT moves the dev backend off 8000; the e2e suite uses it so its
// servers never collide with a developer's own (see e2e/README.md).
const DEV_API_PORT = import.meta.env.VITE_API_PORT || '8000';

export const API_BASE_URL = import.meta.env.PROD
    ? '/api'
    : `http://${window.location.hostname}:${DEV_API_PORT}`;
