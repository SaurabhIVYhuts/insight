// Pulse Grow integration tests: `npm run test:api`.
// Fully isolated: no .env file is loaded, no database connection is opened
// (the Mongoose model is stubbed) and the shared store runs in memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const http = require("http");

delete process.env.SHARED_STORE;
delete process.env.VERCEL_ENV;
process.env.NODE_ENV = "test";
process.env.MONGODB_URI = "mongodb://mock.invalid/test";
// A pre-filled connection cache means connectToDatabase() never dials out.
global.__ivyhutsMongoose = { conn: {}, promise: null };

const InsightSnapshot = require("../api/_lib/models/InsightSnapshot");
const User = require("../api/_lib/models/User");
const Lead = require("../api/_lib/models/Lead");
const Enquiry = require("../api/_lib/models/Enquiry");
const config = require("../api/_lib/pulseGrow/config");
const data = require("../api/_lib/pulseGrow/data");
const routes = require("../api/_lib/routes/pulseGrow");
const { describeDatasets } = require("../api/_lib/pulseGrow/datasets");
const { handleRequest } = require("../api/_lib/pulseGrow/handler");
const dispatcher = require("../api/integrations/pulse-grow/[[...path]].js");

const SECRET = crypto.randomBytes(32).toString("hex");
const PII = "private.person@example.com";

const property = (id, country, city, available, extra = {}) => ({
    id, slug: `p-${id}`, name: `Property ${id}`, country, city, locality: city, pincode: null, available, minPrice: 100 + id, currency: "£", ...extra,
});

function snapshot(date, overrides = {}) {
    return {
        date,
        status: "success",
        generatedAt: new Date(Date.now() - 3_600_000),
        updatedAt: new Date(),
        totalInventory: 4,
        availableInventory: 2,
        soldOutInventory: 2,
        soldOutPercentage: 50,
        email: { sent: false, error: PII },
        error: PII,
        internalNote: PII,
        countries: [
            { country: "United Kingdom", soldOut: 2, available: 1, total: 3, soldOutShare: 1, rank: 1 },
            { country: "Canada", soldOut: 0, available: 1, total: 1, soldOutShare: 0, rank: 2 },
            { country: "Unknown", soldOut: 0, available: 0, total: 0, soldOutShare: 0, rank: 3 },
        ],
        cities: [
            {
                city: "London", country: "United Kingdom", total: 3, soldOut: 2, available: 1, soldOutRate: 2 / 3,
                avgAskingPrice: 102, minAskingPrice: 101, maxAskingPrice: 103, currency: "£", secretField: PII,
                properties: [
                    property(1, "United Kingdom", "London", false, { ownerEmail: PII }),
                    property(2, "United Kingdom", "London", false, { minPrice: null, currency: "" }),
                    property(3, "United Kingdom", "London", true),
                ],
            },
            { city: "Toronto", country: "Canada", total: 1, soldOut: 0, available: 1, soldOutRate: 0, properties: [property(4, "Canada", "Toronto", true, { currency: "C$" })] },
        ],
        postcodes: [{ postcode: "N1", city: "London", country: "United Kingdom", soldOut: 1, available: 0, total: 1, soldOutShare: 0.5, rank: 1 }],
        ...overrides,
    };
}

// ── Mongoose stubs ──
let store = [];
let failure = null;
let delayMs = 0;
const writes = [];

function chain(resolve) {
    const state = { sort: 0, skip: 0, limit: Infinity };
    const api = {
        sort: (s) => ((state.sort = s.date), api),
        skip: (n) => ((state.skip = n), api),
        limit: (n) => ((state.limit = n), api),
        maxTimeMS: () => api,
        lean: () => api,
        then: (ok, bad) =>
            new Promise((r) => setTimeout(r, delayMs))
                .then(() => {
                    if (failure) throw failure;
                    return resolve(state);
                })
                .then(ok, bad),
    };
    return api;
}

function matching(filter) {
    return store.filter(
        (d) =>
            (!filter.status || d.status === filter.status) &&
            (typeof filter.date !== "string" || d.date === filter.date) &&
            (!filter.date?.$gte || d.date >= filter.date.$gte) &&
            (!filter.date?.$lte || d.date <= filter.date.$lte)
    );
}

const ordered = (docs, direction) => [...docs].sort((a, b) => a.date.localeCompare(b.date) * (direction || 1));
InsightSnapshot.findOne = (filter) => chain((s) => ordered(matching(filter), s.sort)[0] || null);
InsightSnapshot.find = (filter) => chain((s) => ordered(matching(filter), s.sort).slice(s.skip, s.skip + s.limit));
InsightSnapshot.countDocuments = (filter) => chain(() => matching(filter).length);
for (const method of ["create", "updateOne", "updateMany", "findOneAndUpdate", "deleteOne", "deleteMany", "insertMany", "replaceOne"]) {
    InsightSnapshot[method] = () => writes.push(method);
}
// The integration must never touch CRM / personal-data collections.
for (const model of [User, Lead, Enquiry]) {
    for (const method of ["find", "findOne", "countDocuments", "aggregate"]) {
        model[method] = () => {
            throw new Error("personal-data collection accessed");
        };
    }
}

// ── Request helpers ──
let ipCounter = 0;
function fakeResponse() {
    const res = { headers: {}, statusCode: 200, body: undefined };
    res.setHeader = (k, v) => (res.headers[k.toLowerCase()] = v);
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => (res.body = body);
    return res;
}

async function call(path, { query = {}, method = "GET", authorization = `Bearer ${SECRET}`, headers = {}, timeoutMs } = {}) {
    const req = { method, query: { ...query }, headers: { "x-forwarded-for": `10.0.${ipCounter >> 8}.${ipCounter++ & 255}`, ...headers }, socket: {} };
    if (authorization !== null) req.headers.authorization = authorization;
    const res = fakeResponse();
    await handleRequest(req, res, path.split("/"), { timeoutMs });
    return res;
}

const logged = [];
const originals = { log: console.log, warn: console.warn, error: console.error };

test.before(() => {
    for (const level of Object.keys(originals)) console[level] = (...args) => logged.push(args.map(String).join(" "));
});
test.after(() => Object.assign(console, originals));

test.beforeEach(() => {
    process.env.PULSE_GROW_API_ENABLED = "true";
    process.env.PULSE_GROW_API_SECRET = SECRET;
    process.env.PULSE_GROW_RATE_LIMIT_PER_MINUTE = "100000";
    delete process.env.VERCEL_ENV;
    store = [snapshot("2026-11-30", { soldOutInventory: 1, totalInventory: 4, availableInventory: 3, soldOutPercentage: 25 }), snapshot("2026-12-01"), snapshot("2026-12-02", { status: "failed", totalInventory: null })];
    failure = null;
    delayMs = 0;
    data.clearCache();
});

const AVAILABLE = describeDatasets().filter((d) => d.available).map((d) => d.name);
const SNAPSHOT_BACKED = AVAILABLE.filter((name) => name !== "intake-dates");
const EVERY_PATH = routes.map((r) => r.segments[0]);

// ── Authentication ──
test("missing, malformed and invalid credentials are rejected on every path", async () => {
    const bad = [null, "", SECRET, `Basic ${SECRET}`, "Bearer", "Bearer ", `Bearer  ${SECRET}`, `Bearer ${SECRET} extra`, "Bearer wrong", `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`];
    for (const path of [...EVERY_PATH, "nope"]) {
        for (const authorization of bad) {
            const res = await call(path, { authorization });
            assert.equal(res.statusCode, 401, `${path}`);
            assert.deepEqual(res.body, { success: false, error: { code: "UNAUTHORIZED", message: "Authentication required." } });
            assert.match(res.headers["www-authenticate"], /Bearer/);
        }
    }
});

test("a dashboard session cookie or query-string token grants nothing", async () => {
    assert.equal((await call("overview", { authorization: null, headers: { cookie: "ivyhuts_session=abc" } })).statusCode, 401);
    assert.equal((await call("overview", { authorization: null, query: { token: SECRET } })).statusCode, 401);
});

test("a valid token is accepted", async () => {
    const res = await call("overview");
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["access-control-allow-origin"], undefined);
});

test("disabled by default, and for any value other than 'true'", async () => {
    for (const value of [undefined, "", "false", "TRUE", "1"]) {
        if (value === undefined) delete process.env.PULSE_GROW_API_ENABLED;
        else process.env.PULSE_GROW_API_ENABLED = value;
        const res = await call("overview");
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.error.code, "INTEGRATION_DISABLED");
    }
});

test("a missing or short secret fails closed", async () => {
    for (const value of ["", "short"]) {
        process.env.PULSE_GROW_API_SECRET = value;
        const res = await call("overview", { authorization: `Bearer ${value}` });
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.success, false);
    }
});

test("rotating the secret revokes the old one on the next request", async () => {
    const next = crypto.randomBytes(32).toString("hex");
    process.env.PULSE_GROW_API_SECRET = next;
    assert.equal((await call("overview")).statusCode, 401);
    assert.equal((await call("overview", { authorization: `Bearer ${next}` })).statusCode, 200);
});

test("deployed environments require HTTPS", async () => {
    process.env.VERCEL_ENV = "production";
    // The in-memory shared store is refused when deployed; health tolerates it.
    assert.equal((await call("health", { headers: { "x-forwarded-proto": "http" } })).body.error.code, "HTTPS_REQUIRED");
    assert.equal((await call("health", { headers: { "x-forwarded-proto": "https" } })).statusCode, 200);
    assert.equal((await call("overview", { headers: { "x-forwarded-proto": "https" } })).statusCode, 503);
});

// ── Functionality ──
test("every snapshot dataset returns the standard envelope", async () => {
    for (const name of SNAPSHOT_BACKED) {
        const res = await call(name);
        assert.equal(res.statusCode, 200, name);
        assert.equal(res.body.success, true);
        assert.equal(res.body.meta.source, "ivyhuts-insight");
        assert.equal(res.body.meta.dataset, name);
        assert.equal(res.body.meta.apiVersion, "1.0");
        assert.equal(res.body.meta.snapshotDate, "2026-12-01", "the newer failed snapshot is ignored");
        assert.equal(res.body.meta.lastUpdatedAt, store[1].generatedAt.toISOString());
        assert.notEqual(res.body.meta.lastUpdatedAt, res.body.meta.generatedAt);
        assert.equal(res.body.meta.freshness.isStale, false);
        assert.equal("page" in res.body.meta, name !== "overview", name);
    }
});

test("overview reports real figures and no student intake data", async () => {
    const { data: body } = (await call("overview")).body;
    assert.equal(body.countries.count, 2);
    assert.equal(body.cities.count, 2);
    assert.equal(body.inventory.totalInventory, 4);
    assert.deepEqual([body.intakes.available, body.intakes.countries, body.intakes.placeholder], [true, 25, true]);
    assert.equal(body.studentIntake.available, false);
});

test("countries excludes the Unknown placeholder and accepts short codes", async () => {
    const all = (await call("countries")).body;
    assert.deepEqual(all.data.map((c) => c.country), ["United Kingdom", "Canada"]);
    for (const country of ["UK", "uk", "united kingdom"]) {
        const res = (await call("countries", { query: { country } })).body;
        assert.deepEqual(res.data.map((c) => [c.shortCode, c.cityCount]), [["UK", 1]], country);
    }
});

test("inventory paginates, filters, sorts and keeps missing values null", async () => {
    const page = (await call("inventory", { query: { limit: "3", page: "1" } })).body;
    assert.equal(page.data.length, 3);
    assert.deepEqual([page.meta.total, page.meta.hasMore, page.meta.completeness.complete], [4, true, true]);
    const last = (await call("inventory", { query: { limit: "3", page: "2" } })).body;
    assert.deepEqual([last.data.length, last.meta.hasMore], [1, false]);

    const soldOut = (await call("inventory", { query: { available: "false", country: "UK", city: "london" } })).body;
    assert.deepEqual(soldOut.data.map((p) => p.id), ["1", "2"]);
    assert.equal(soldOut.data[1].minPrice, null);
    assert.equal(soldOut.data[1].currency, null);
    assert.equal(soldOut.data[1].postcode, null);

    const priced = (await call("inventory", { query: { sort: "minPrice", order: "asc" } })).body;
    assert.deepEqual(priced.data.map((p) => p.id), ["1", "3", "4", "2"]);
    assert.equal((await call("inventory", { query: { currency: "c$" } })).body.meta.total, 1);
});

test("incomplete property lists are reported", async () => {
    store = [snapshot("2026-12-01")];
    store[0].cities[0].properties.pop();
    assert.equal((await call("inventory")).body.meta.completeness.complete, false);
});

test("market and postcode insights filter and keep unknown prices null", async () => {
    const market = (await call("market-insights", { query: { minInventory: "2" } })).body;
    assert.deepEqual(market.data.map((c) => c.city), ["London"]);
    const toronto = (await call("market-insights", { query: { country: "Canada" } })).body.data[0];
    assert.equal(toronto.avgAskingPrice, null);
    assert.equal(toronto.soldOutInventory, 0);
    assert.equal((await call("postcode-insights", { query: { city: "London" } })).body.data[0].postcode, "N1");
});

test("sold-out trend filters by date and country without inventing zeros", async () => {
    const all = (await call("sold-out-trend")).body;
    assert.deepEqual(all.data.map((d) => d.date), ["2026-12-01", "2026-11-30"]);
    const ranged = (await call("sold-out-trend", { query: { from: "2026-12-01", to: "2026-12-02" } })).body;
    assert.equal(ranged.meta.total, 1);
    const uk = (await call("sold-out-trend", { query: { country: "UK", limit: "1", order: "asc" } })).body;
    assert.deepEqual([uk.data[0].date, uk.data[0].soldOutInventory, uk.data[0].soldOutPercentage, uk.meta.hasMore], ["2026-11-30", 2, 66.7, true]);
    const absent = (await call("sold-out-trend", { query: { country: "Japan" } })).body.data[0];
    assert.deepEqual([absent.totalInventory, absent.soldOutInventory, absent.soldOutPercentage], [null, null, null]);
});

test("empty data yields empty results and unknown freshness", async () => {
    store = [];
    for (const name of SNAPSHOT_BACKED) {
        const res = await call(name);
        assert.equal(res.statusCode, 200, name);
        assert.equal(res.body.meta.dataAvailable, false);
        assert.equal(res.body.meta.lastUpdatedAt, null);
        assert.equal(res.body.meta.freshness.isStale, null);
        if (name !== "overview") assert.deepEqual(res.body.data, []);
    }
    const overview = (await call("overview")).body.data;
    assert.equal(overview.countries.count, null);
    assert.equal(overview.inventory, null);
});

test("old snapshots are marked stale, and a newer one replaces cached data", async () => {
    store = [snapshot("2026-11-01", { generatedAt: new Date(Date.now() - 72 * 3_600_000) })];
    assert.equal((await call("countries")).body.meta.freshness.isStale, true);
    store.push(snapshot("2026-12-01", { countries: [] }));
    const next = (await call("countries")).body;
    assert.deepEqual([next.meta.snapshotDate, next.meta.total], ["2026-12-01", 0]);
});

test("student intake statistics are declared unavailable, not fabricated", async () => {
    const res = await call("student-intakes");
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.error.code, "DATASET_NOT_AVAILABLE");
});

test("intake dates cover every country record and invent nothing", async () => {
    const fs = require("fs");
    const path = require("path");
    const dir = path.join(__dirname, "..", "src", "data", "places");
    const records = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    const countries = records.filter((r) => r.type === "country" && r.intakes?.length);
    const expected = countries.flatMap((r) => r.intakes.map((i) => `${r.name}|${i.name}|${i.startMonths}|${i.applyMonths}`));

    store = []; // independent of snapshots
    const body = (await call("intake-dates", { query: { limit: "200" } })).body;
    assert.equal(body.meta.hasMore, false);
    assert.deepEqual(body.data.map((r) => `${r.country}|${r.intakeName}|${r.startMonths}|${r.applicationMonths}`).sort(), expected.sort());
    for (const row of body.data) {
        assert.deepEqual([row.intakeYear, row.startDate, row.applicationDeadline], [null, null, null]);
        assert.equal(row.status, "placeholder");
    }
    assert.equal(body.meta.placeholder, true);
    assert.equal(body.meta.lastUpdatedAt, countries.map((r) => r.lastUpdated).sort().at(-1));
    assert.equal(body.meta.freshness.isStale, null);
});

test("intake dates filter by country, intake and month", async () => {
    const uk = (await call("intake-dates", { query: { country: "UK" } })).body.data;
    assert.deepEqual(uk.map((r) => [r.country, r.shortCode, r.intakeName]), [["United Kingdom", "UK", "September (main)"], ["United Kingdom", "UK", "January"]]);
    assert.equal((await call("intake-dates", { query: { country: "UK", intake: "january" } })).body.meta.total, 1);
    const april = (await call("intake-dates", { query: { startMonth: "4" } })).body.data;
    assert.ok(april.length > 0 && april.every((r) => r.startMonths.includes(4)));
    assert.equal((await call("intake-dates", { query: { country: "Narnia" } })).body.meta.total, 0);
    for (const query of [{ year: "2027" }, { startMonth: "13" }, { applyMonth: "0" }]) {
        assert.equal((await call("intake-dates", { query })).statusCode, 400);
    }
});

test("discovery matches the real routes and every advertised filter works", async () => {
    const list = (await call("datasets")).body.data;
    const sample = { country: "UK", intake: "January", startMonth: "9", applyMonth: "1", city: "London", available: "true", currency: "£", minInventory: "1", from: "2026-11-01", to: "2026-12-02", page: "1", limit: "5", order: "asc" };
    for (const d of list) {
        assert.ok(EVERY_PATH.includes(d.name), d.name);
        for (const filter of d.filters) {
            for (const value of filter === "sort" ? d.sortFields : [sample[filter]]) {
                assert.equal((await call(d.name, { query: { [filter]: value } })).statusCode, 200, `${d.name} ${filter}=${value}`);
            }
        }
    }
});

test("invalid query parameters are rejected without echoing input", async () => {
    const cases = [
        ["inventory", { limit: "0" }], ["inventory", { limit: "201" }], ["inventory", { limit: "1e3" }], ["inventory", { page: "-1" }],
        ["inventory", { available: "yes" }], ["inventory", { sort: "ownerEmail" }], ["inventory", { order: "up" }], ["inventory", { country: "" }],
        ["inventory", { city: "x".repeat(101) }], ["inventory", { city: ["a", "b"] }], ["inventory", { "<script>": "1" }], ["inventory", { __proto__x: "1" }],
        ["inventory", { constructor: "1" }], ["overview", { country: "UK" }], ["health", { debug: "1" }],
        ["sold-out-trend", { from: "2026-02-30" }], ["sold-out-trend", { from: "yesterday" }], ["sold-out-trend", { from: "2026-12-02", to: "2026-12-01" }],
        ["market-insights", { minInventory: "-5" }],
    ];
    for (const [path, query] of cases) {
        const res = await call(path, { query });
        assert.equal(res.statusCode, 400, JSON.stringify(query));
        assert.equal(res.body.error.code, "INVALID_QUERY");
        assert.ok(!JSON.stringify(res.body).includes("<script>"));
    }
});

test("unknown endpoints return 404 after authentication", async () => {
    for (const path of ["nope", "users", "leads", "countries/extra", ""]) {
        assert.equal((await call(path)).statusCode, 404, path);
    }
});

// ── Failure handling ──
test("database errors are reported safely", async () => {
    const marker = "mongodb+srv://admin:hunter2@cluster.internal";
    failure = new Error(marker);
    let res = await call("countries");
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { success: false, error: { code: "INTERNAL_ERROR", message: "Something went wrong." } });
    failure = Object.assign(new Error(marker), { name: "MongoNetworkError" });
    res = await call("countries");
    assert.equal(res.statusCode, 503);
    assert.ok(!JSON.stringify(res.body).includes("hunter2"));
    assert.ok(!logged.join("\n").includes("hunter2"));
});

test("slow requests time out", async () => {
    delayMs = 100;
    const res = await call("countries", { timeoutMs: 10 });
    assert.equal(res.statusCode, 504);
    assert.equal(res.body.error.code, "TIMEOUT");
});

test("oversized responses are refused", async () => {
    store = [snapshot("2026-12-01")];
    store[0].cities[0].properties[0].name = "x".repeat(config.MAX_RESPONSE_BYTES);
    assert.equal((await call("inventory")).body.error.code, "RESPONSE_TOO_LARGE");
});

test("health reports status without infrastructure detail", async () => {
    const res = await call("health");
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.status, "degraded");
    assert.equal(res.body.data.database.status, "unavailable");
    assert.ok(!JSON.stringify(res.body).includes("mock.invalid"));
});

// ── Security ──
test("only GET is allowed and nothing is ever written", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
        for (const path of EVERY_PATH) {
            const res = await call(path, { method });
            assert.equal(res.statusCode, 405, `${method} ${path}`);
            assert.equal(res.headers.allow, "GET");
        }
    }
    assert.deepEqual(writes, []);
});

test("no response or log carries personal data, unlisted fields or the secret", async () => {
    logged.length = 0;
    const bodies = [];
    for (const path of EVERY_PATH) bodies.push(JSON.stringify((await call(path)).body));
    bodies.push(JSON.stringify((await call("overview", { authorization: "Bearer wrong" })).body));
    const output = [...bodies, ...logged].join("\n");
    for (const forbidden of [PII, SECRET, "ownerEmail", "secretField", "internalNote", "\"email\""]) {
        assert.ok(!output.includes(forbidden), "forbidden content found");
    }
});

test("each dataset returns only its own fields", async () => {
    const keys = async (path) => Object.keys((await call(path)).body.data[0]).sort();
    assert.deepEqual(await keys("inventory"), ["available", "city", "country", "currency", "id", "minPrice", "name", "postcode", "slug"]);
    assert.deepEqual(await keys("market-insights"), ["availableInventory", "avgAskingPrice", "city", "country", "currency", "maxAskingPrice", "minAskingPrice", "soldOutInventory", "soldOutRate", "totalInventory"]);
    assert.deepEqual(await keys("countries"), ["availableInventory", "cityCount", "country", "shortCode", "soldOutInventory", "soldOutRank", "soldOutShare", "totalInventory"]);
});

test("authenticated requests are rate limited", async () => {
    // The in-memory window is shared by earlier tests, so measure from here.
    process.env.PULSE_GROW_RATE_LIMIT_PER_MINUTE = "1";
    const res = await call("overview");
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["retry-after"], "60");
});

test("repeated authentication failures from one IP are rate limited", async () => {
    const headers = { "x-forwarded-for": "203.0.113.9" };
    const statuses = [];
    for (let i = 0; i <= config.AUTH_FAILURE_LIMIT_PER_MINUTE; i++) statuses.push((await call("overview", { authorization: "Bearer nope", headers })).statusCode);
    assert.equal(statuses.filter((s) => s === 401).length, config.AUTH_FAILURE_LIMIT_PER_MINUTE);
    assert.equal(statuses.at(-1), 429);
});

// ── Contract with the real snapshot pipeline ──
test("field mapping matches what the digest actually stores", async () => {
    const { buildFullBreakdown } = require("../api/_lib/insightsMarket");
    const sample = { id: 7, slug: "p-7", name: "Property 7", country: "United Kingdom", city: "London", locality: "London", pincode: "N1", available: false, minPrice: 200, currency: "£" };
    const state = {
        soldOut: { fetchedCount: 1, expectedTotal: 1, done: true },
        available: { fetchedCount: 0, expectedTotal: 0, done: true },
        countries: { "United Kingdom": { cities: { London: { soldOut: 1, available: 0, priceSum: 200, priceCount: 1, priceMin: 200, priceMax: 200, currency: "£", samples: [sample] } } } },
        postcodes: { N1: { postcode: "N1", city: "London", country: "United Kingdom", soldOut: 1, available: 0 } },
        soldOutProperties: [sample],
    };
    const breakdown = buildFullBreakdown(state, { ready: true, total: 1, soldOut: 1, remaining: 0 });
    // Round-trip through the real schema, which drops undeclared fields.
    const stored = new InsightSnapshot({ ...breakdown, date: "2026-12-01", generatedAt: new Date(), status: "success" }).toObject();
    store = [{ ...stored, updatedAt: new Date() }];

    // Every value is known in this sample, so any null is a mapping mistake.
    for (const name of ["countries", "inventory", "market-insights", "postcode-insights", "sold-out-trend"]) {
        const [row] = (await call(name)).body.data;
        for (const [key, value] of Object.entries(row)) {
            if (name === "sold-out-trend" && key === "country") continue; // null for site scope
            assert.notEqual(value, null, `${name}.${key}`);
        }
    }
    assert.equal((await call("overview")).body.data.inventory.soldOutPercentage, 100);
});

// ── Real HTTP, through the Vercel dispatcher ──
test("works over HTTP through the dispatcher", async () => {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://localhost");
        req.query = { ...Object.fromEntries(url.searchParams), "[...path]": url.pathname.split("/").slice(4) };
        res.status = (code) => ((res.statusCode = code), res);
        res.json = (body) => res.end(JSON.stringify(body));
        dispatcher(req, res);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        const url = `http://127.0.0.1:${server.address().port}${config.BASE_PATH}/countries?limit=1`;
        assert.equal((await fetch(url)).status, 401);
        const res = await fetch(url, { headers: { Authorization: `Bearer ${SECRET}` } });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).data.length, 1);
    } finally {
        server.close();
    }
});
