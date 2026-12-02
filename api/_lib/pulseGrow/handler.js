// The single request pipeline for every Pulse Grow endpoint:
// enabled -> HTTPS -> method -> authentication -> rate limit -> route.
// Authentication runs before routing, so an unauthenticated caller cannot even
// learn which paths exist.
const { matchRoute } = require("../routeMatcher");
const { ApiError } = require("../validation");
const routes = require("../routes/pulseGrow");
const config = require("./config");
const { authenticate, enforceRateLimit } = require("./auth");
const { setSecurityHeaders, buildBody, sendBody, sendError } = require("./response");

function isHttps(req) {
    const proto = req.headers["x-forwarded-proto"];
    return Boolean(req.socket?.encrypted) || String(proto || "").split(",")[0].trim() === "https";
}

async function withTimeout(promise, ms) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new ApiError(504, "TIMEOUT", "The request timed out.")), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function buildResponse(req, segments) {
    if (!config.isEnabled()) throw new ApiError(503, "INTEGRATION_DISABLED", "The integration is not enabled.");
    if (config.requiresHttps() && !isHttps(req)) throw new ApiError(403, "HTTPS_REQUIRED", "HTTPS is required.");
    if (req.method !== "GET") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Only GET is supported.");

    await authenticate(req);
    const match = matchRoute(routes, segments);
    await enforceRateLimit({ tolerateStoreOutage: Boolean(match?.handler.tolerateStoreOutage) });
    if (!match) throw new ApiError(404, "NOT_FOUND", "Unknown endpoint.");

    const { dataset, data, meta } = await match.handler.run(req.query);
    return buildBody(dataset, data, meta);
}

const UNAVAILABLE_ERRORS = ["StoreUnavailableError", "MongoNotConfiguredError", "MongooseServerSelectionError", "MongoServerSelectionError", "MongoNetworkError", "MongoNetworkTimeoutError"];

function sendFailure(res, err) {
    if (err instanceof ApiError) {
        if (err.status === 401) res.setHeader("WWW-Authenticate", 'Bearer realm="pulse-grow"');
        if (err.status === 405) res.setHeader("Allow", "GET");
        if (err.status === 429) res.setHeader("Retry-After", String(config.RATE_WINDOW_MS / 1000));
        sendError(res, err.status, err.code, err.message);
        return;
    }
    // Only the error class is logged: driver messages can carry hostnames,
    // and nothing from the request (headers, secret) is ever written out.
    console.error(`[pulse-grow] request failed: ${err?.name || "Error"}`);
    if (UNAVAILABLE_ERRORS.includes(err?.name)) {
        sendError(res, 503, "SERVICE_UNAVAILABLE", "Data is temporarily unavailable.");
        return;
    }
    sendError(res, 500, "INTERNAL_ERROR", "Something went wrong.");
}

async function handleRequest(req, res, segments, { timeoutMs = config.REQUEST_TIMEOUT_MS } = {}) {
    setSecurityHeaders(res);
    try {
        sendBody(res, await withTimeout(buildResponse(req, segments), timeoutMs));
    } catch (err) {
        sendFailure(res, err);
    }
}

module.exports = { handleRequest };
