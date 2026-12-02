// Dispatcher for /api/integrations/pulse-grow/** — the private, read-only API
// consumed by Pulse Grow. See docs/PULSE_GROW_INTEGRATION.md.
// All security checks live in ../../_lib/pulseGrow/handler.js.
const { vercelSegments } = require("../../_lib/routeMatcher");
const { handleRequest } = require("../../_lib/pulseGrow/handler");

module.exports = async (req, res) => {
    const segments = vercelSegments(req);
    await handleRequest(req, res, segments);
};
