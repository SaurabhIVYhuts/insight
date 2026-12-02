// Service-to-service authentication and rate limiting for the Pulse Grow
// integration. Deliberately independent of the dashboard's cookie sessions
// (api/_lib/auth.js): a browser session never grants access here, and the
// integration secret never grants access to anything else.
const crypto = require("crypto");
const { reserveSlot } = require("../sharedStore");
const { getClientIp } = require("../authRateLimit");
const { ApiError } = require("../validation");
const config = require("./config");

const BEARER_RE = /^Bearer ([\x21-\x7e]+)$/i;
const MAX_HEADER_LENGTH = 1024;

function extractBearerToken(req) {
    const header = req.headers && req.headers.authorization;
    if (typeof header !== "string" || header.length > MAX_HEADER_LENGTH) return null;
    const match = BEARER_RE.exec(header);
    return match ? match[1] : null;
}

// Both sides are hashed first so timingSafeEqual always compares equal-length
// buffers and the comparison time reveals nothing about the secret's length.
function secretsMatch(candidate, secret) {
    const digest = (value) => crypto.createHash("sha256").update(value, "utf8").digest();
    return crypto.timingSafeEqual(digest(candidate), digest(secret));
}

function unauthorized() {
    return new ApiError(401, "UNAUTHORIZED", "Authentication required.");
}

function rateLimited() {
    return new ApiError(429, "RATE_LIMITED", "Too many requests. Retry later.");
}

// Throws unless the request carries the current secret. Failed attempts are
// limited per client IP so guessing cannot run unbounded.
async function authenticate(req) {
    const secret = config.getSecret();
    if (!secret) {
        console.error("[pulse-grow] enabled but PULSE_GROW_API_SECRET is missing or too short — refusing all requests");
        throw new ApiError(503, "SERVICE_UNAVAILABLE", "The integration is not available.");
    }
    const token = extractBearerToken(req);
    if (token && secretsMatch(token, secret)) return;

    let allowed = true;
    try {
        allowed = await reserveSlot(`pulse-grow:authfail:ip:${getClientIp(req)}`, config.RATE_WINDOW_MS, config.AUTH_FAILURE_LIMIT_PER_MINUTE);
    } catch (err) {
        // The answer to a bad credential is a rejection either way.
        console.error(`[pulse-grow] auth-failure limiter unavailable: ${err.name}`);
    }
    throw allowed ? unauthorized() : rateLimited();
}

// One budget for the one authenticated consumer, shared across serverless
// instances through the shared store.
const localWindow = [];
function reserveLocalSlot(limit) {
    const cutoff = Date.now() - config.RATE_WINDOW_MS;
    while (localWindow.length && localWindow[0] < cutoff) localWindow.shift();
    if (localWindow.length >= limit) return false;
    localWindow.push(Date.now());
    return true;
}

// `tolerateStoreOutage` is for the health endpoint only: it must still be able
// to report a database outage, so it falls back to a per-instance limit.
// Every other endpoint fails closed.
async function enforceRateLimit({ tolerateStoreOutage = false } = {}) {
    const limit = config.getRateLimitPerMinute();
    let allowed;
    try {
        allowed = await reserveSlot("pulse-grow:requests", config.RATE_WINDOW_MS, limit);
    } catch (err) {
        if (!tolerateStoreOutage) throw err;
        allowed = reserveLocalSlot(limit);
    }
    if (!allowed) throw rateLimited();
}

module.exports = { authenticate, enforceRateLimit, extractBearerToken, secretsMatch };
