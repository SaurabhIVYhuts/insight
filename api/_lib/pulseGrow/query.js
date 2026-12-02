// Strict query-string validation: unknown, repeated or out-of-range
// parameters are rejected rather than silently ignored or clamped.
const { badRequest } = require("../validation");
const { resolveCountryFilter } = require("../insightsMarket");
const config = require("./config");

const MAX_TEXT_LENGTH = 100;
const MAX_PAGE = 10_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (message) => badRequest("INVALID_QUERY", message);

function text(value, name) {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_TEXT_LENGTH) throw invalid(`${name} must be 1-${MAX_TEXT_LENGTH} characters.`);
    return trimmed;
}

function integer(min, max) {
    return (value, name) => {
        const n = /^\d{1,9}$/.test(value) ? Number(value) : NaN;
        if (!(n >= min && n <= max)) throw invalid(`${name} must be a whole number from ${min} to ${max}.`);
        return n;
    };
}

function oneOf(allowed) {
    return (value, name) => {
        if (!allowed.includes(value)) throw invalid(`${name} must be one of: ${allowed.join(", ")}.`);
        return value;
    };
}

function boolean(value, name) {
    return oneOf(["true", "false"])(value, name) === "true";
}

function date(value, name) {
    const parsed = DATE_RE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw invalid(`${name} must be a valid YYYY-MM-DD date.`);
    }
    return value;
}

// Accepts the dashboard's short codes ("UK") or full names, case-insensitively.
function country(value, name) {
    const cleaned = text(value, name);
    const exact = resolveCountryFilter(cleaned);
    if (exact !== cleaned) return exact;
    const upper = cleaned.toUpperCase();
    const fromCode = resolveCountryFilter(upper);
    return fromCode !== upper ? fromCode : cleaned;
}

const paginationSpec = {
    page: integer(1, MAX_PAGE),
    limit: integer(1, config.MAX_LIMIT),
};

function sortSpec(fields) {
    return { sort: oneOf(fields), order: oneOf(["asc", "desc"]) };
}

function parseQuery(query, spec) {
    const out = {};
    for (const [name, value] of Object.entries(query || {})) {
        if (!Object.prototype.hasOwnProperty.call(spec, name)) throw invalid("Unsupported query parameter.");
        if (typeof value !== "string") throw invalid(`${name} may only be supplied once.`);
        out[name] = spec[name](value, name);
    }
    return out;
}

module.exports = { parseQuery, paginationSpec, sortSpec, text, integer, boolean, date, country, invalid };
