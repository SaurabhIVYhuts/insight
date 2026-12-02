// Response envelope for the Pulse Grow integration. Errors reuse the shared
// sendError() shape from api/_lib/apiResponse.js.
const { sendError } = require("../apiResponse");
const config = require("./config");

function setSecurityHeaders(res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-API-Version", config.API_VERSION);
}

function buildBody(dataset, data, meta = {}) {
    return {
        success: true,
        data,
        meta: {
            source: "ivyhuts-insight",
            apiVersion: config.API_VERSION,
            dataset,
            generatedAt: new Date().toISOString(),
            lastUpdatedAt: null,
            ...meta,
        },
    };
}

function sendBody(res, body) {
    if (Buffer.byteLength(JSON.stringify(body)) > config.MAX_RESPONSE_BYTES) {
        sendError(res, 500, "RESPONSE_TOO_LARGE", "The response is too large. Use a smaller limit or narrower filters.");
        return;
    }
    res.status(200).json(body);
}

module.exports = { setSecurityHeaders, buildBody, sendBody, sendError };
