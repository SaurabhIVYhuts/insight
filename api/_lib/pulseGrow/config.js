// Pulse Grow integration settings. Environment variables are read on every
// call (never cached at require-time), so a changed value applies to the very
// next request of any process that sees the new environment.
const { IS_WORKERS } = require("../runtime");

const API_VERSION = "1.0";
const BASE_PATH = "/api/integrations/pulse-grow";

// 32 random bytes as hex is 64 characters; anything under 32 characters is
// treated as a misconfiguration and the integration refuses to serve.
const MIN_SECRET_LENGTH = 32;

const DEFAULT_RATE_LIMIT_PER_MINUTE = 60;
const AUTH_FAILURE_LIMIT_PER_MINUTE = 20;
const RATE_WINDOW_MS = 60_000;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// The daily digest cron runs once a day (vercel.json); two extra hours of
// grace covers cron drift and the digest's own run time.
const SNAPSHOT_INTERVAL_HOURS = 24;
const SNAPSHOT_STALE_AFTER_HOURS = 26;

function isEnabled() {
    return process.env.PULSE_GROW_API_ENABLED === "true";
}

function getSecret() {
    const secret = process.env.PULSE_GROW_API_SECRET || "";
    return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

function getRateLimitPerMinute() {
    const n = Number(process.env.PULSE_GROW_RATE_LIMIT_PER_MINUTE);
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_RATE_LIMIT_PER_MINUTE;
}

// Always on in Cloudflare Workers. Vercel sets VERCEL_ENV for deployed
// environments; NODE_ENV=production covers a self-hosted deployment.
// `vercel dev` and plain local runs are exempt.
function requiresHttps() {
    if (IS_WORKERS) return true;
    if (process.env.VERCEL_ENV) return process.env.VERCEL_ENV !== "development";
    return process.env.NODE_ENV === "production";
}

module.exports = {
    API_VERSION,
    BASE_PATH,
    MIN_SECRET_LENGTH,
    AUTH_FAILURE_LIMIT_PER_MINUTE,
    RATE_WINDOW_MS,
    REQUEST_TIMEOUT_MS,
    MAX_RESPONSE_BYTES,
    DEFAULT_LIMIT,
    MAX_LIMIT,
    SNAPSHOT_INTERVAL_HOURS,
    SNAPSHOT_STALE_AFTER_HOURS,
    isEnabled,
    getSecret,
    getRateLimitPerMinute,
    requiresHttps,
};
