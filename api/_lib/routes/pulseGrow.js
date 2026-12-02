// Route table for /api/integrations/pulse-grow/**. Handlers receive the raw
// query and return { dataset, data, meta }; authentication, method checks,
// rate limiting and error handling all happen once, in ../pulseGrow/handler.js.
//
// Every path is a single segment, which keeps the Vercel catch-all simple.
const { ApiError } = require("../validation");
const config = require("../pulseGrow/config");
const data = require("../pulseGrow/data");
const q = require("../pulseGrow/query");
const { describeDatasets, getDataset, NO_STUDENT_INTAKE_SOURCE } = require("../pulseGrow/datasets");
const { loadIntakes } = require("../pulseGrow/intakes");
const { pingDatabase } = require("../pulseGrow/health");

const same = (a, b) => String(a ?? "").toLowerCase() === b.toLowerCase();

function matchLocation(rows, { country, city }) {
    return rows.filter((r) => (!country || same(r.country, country)) && (!city || same(r.city, city)));
}

// Nulls sort last in both directions: unknown is neither smallest nor largest.
function sortRows(rows, field, order) {
    const direction = order === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
        const x = a[field];
        const y = b[field];
        if (x === y) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        return (typeof x === "string" ? x.localeCompare(y) : x - y) * direction;
    });
}

function paginate(rows, { page, limit }) {
    return {
        data: rows.slice((page - 1) * limit, page * limit),
        pagination: { total: rows.length, page, limit, hasMore: page * limit < rows.length },
    };
}

// Shared shape of every list endpoint backed by the latest snapshot.
function listRoute({ dataset, view, filters, defaultSort, defaultOrder, apply, extraMeta }) {
    return async (query) => {
        const params = q.parseQuery(query, {
            ...filters,
            ...q.paginationSpec,
            ...q.sortSpec(getDataset(dataset).sort),
        });
        const { page = 1, limit = config.DEFAULT_LIMIT, sort = defaultSort, order = defaultOrder } = params;
        const loaded = await data.loadLatest(view);
        const result = paginate(sortRows(apply(loaded.rows, params), sort, order), { page, limit });
        return { dataset, data: result.data, meta: { ...loaded.meta, ...result.pagination, ...(extraMeta ? extraMeta(loaded) : {}) } };
    };
}

async function overview(query) {
    q.parseQuery(query, {});
    const [totals, countries, cities] = await Promise.all([data.loadLatest("totals"), data.loadLatest("countries"), data.loadLatest("cities")]);
    const available = totals.meta.dataAvailable;
    const top = (rows, fields) => sortRows(rows, "soldOutInventory", "desc").slice(0, 5).map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    const namedCities = cities.rows.filter((c) => c.city && c.country);
    return {
        dataset: "overview",
        data: {
            countries: { count: available ? countries.rows.length : null },
            cities: { count: available ? namedCities.length : null },
            intakes: { available: true, ...loadIntakes().summary },
            studentIntake: { available: false, overview: null, reason: NO_STUDENT_INTAKE_SOURCE },
            inventory: totals.totals,
            topCountriesBySoldOut: top(countries.rows, ["country", "soldOutInventory", "totalInventory"]),
            topCitiesBySoldOut: top(namedCities, ["country", "city", "soldOutInventory", "totalInventory"]),
        },
        meta: totals.meta,
    };
}

const countries = listRoute({
    dataset: "countries",
    view: "countries",
    filters: { country: q.country },
    defaultSort: "soldOutInventory",
    defaultOrder: "desc",
    apply: matchLocation,
    extraMeta: (loaded) => ({ unresolvedCountryInventory: loaded.unresolvedCountryInventory }),
});

const inventory = listRoute({
    dataset: "inventory",
    view: "properties",
    filters: { country: q.country, city: q.text, available: q.boolean, currency: q.text },
    defaultSort: "name",
    defaultOrder: "asc",
    apply: (rows, params) =>
        matchLocation(rows, params).filter(
            (r) => (params.available === undefined || r.available === params.available) && (!params.currency || same(r.currency, params.currency))
        ),
    extraMeta: (loaded) => ({ completeness: loaded.completeness }),
});

const marketInsights = listRoute({
    dataset: "market-insights",
    view: "cities",
    filters: { country: q.country, city: q.text, minInventory: q.integer(0, 1_000_000) },
    defaultSort: "soldOutInventory",
    defaultOrder: "desc",
    apply: (rows, params) =>
        matchLocation(rows, params).filter((r) => params.minInventory === undefined || (r.totalInventory !== null && r.totalInventory >= params.minInventory)),
});

const postcodeInsights = listRoute({
    dataset: "postcode-insights",
    view: "postcodes",
    filters: { country: q.country, city: q.text },
    defaultSort: "soldOutInventory",
    defaultOrder: "desc",
    apply: matchLocation,
});

async function soldOutTrend(query) {
    const params = q.parseQuery(query, { country: q.country, from: q.date, to: q.date, ...q.paginationSpec, ...q.sortSpec(["date"]) });
    const { page = 1, limit = config.DEFAULT_LIMIT, order = "desc", from, to, country } = params;
    if (from && to && from > to) throw q.invalid("from must not be after to.");
    const loaded = await data.loadTrend({ from, to, country, order, page, limit });
    return {
        dataset: "sold-out-trend",
        data: loaded.rows,
        meta: { ...loaded.meta, total: loaded.total, page, limit, hasMore: page * limit < loaded.total },
    };
}

// Served from the bundled calendar records, so it needs no snapshot.
async function intakeDates(query) {
    const params = q.parseQuery(query, {
        country: q.country,
        intake: q.text,
        startMonth: q.integer(1, 12),
        applyMonth: q.integer(1, 12),
        ...q.paginationSpec,
        ...q.sortSpec(getDataset("intake-dates").sort),
    });
    const { page = 1, limit = config.DEFAULT_LIMIT, sort = "country", order = "asc", country, intake, startMonth, applyMonth } = params;
    const loaded = loadIntakes();
    const rows = loaded.rows
        .filter(
            (r) =>
                (!country || same(r.country, country)) &&
                (!intake || r.intakeName.toLowerCase().includes(intake.toLowerCase())) &&
                (!startMonth || Boolean(r.startMonths?.includes(startMonth))) &&
                (!applyMonth || Boolean(r.applicationMonths?.includes(applyMonth)))
        )
        .map((r) => ({ ...r, shortCode: data.shortCode(r.country) }));
    const result = paginate(sortRows(rows, sort, order), { page, limit });
    return {
        dataset: "intake-dates",
        data: result.data,
        meta: {
            lastUpdatedAt: loaded.lastUpdatedAt,
            dataAvailable: loaded.rows.length > 0,
            placeholder: loaded.summary.placeholder,
            freshness: { expectedUpdateIntervalHours: null, staleAfterHours: null, isStale: null },
            ...result.pagination,
        },
    };
}

function unavailableDataset() {
    return async () => {
        throw new ApiError(404, "DATASET_NOT_AVAILABLE", "This dataset does not exist in Ivyhuts Insight.");
    };
}

async function datasets(query) {
    q.parseQuery(query, {});
    return { dataset: "datasets", data: describeDatasets(), meta: {} };
}

async function health(query) {
    q.parseQuery(query, {});
    const database = await pingDatabase();
    const connected = database === "connected";
    return {
        dataset: "health",
        data: {
            status: connected ? "ok" : "degraded",
            integrationEnabled: true,
            apiVersion: config.API_VERSION,
            database: { status: database },
            datasets: describeDatasets().map((d) => ({ name: d.name, available: d.available })),
        },
        meta: {},
    };
}

const route = (name, handler, options = {}) => ({ segments: [name], handler: { run: handler, ...options } });

module.exports = [
    route("overview", overview),
    route("countries", countries),
    route("inventory", inventory),
    route("market-insights", marketInsights),
    route("postcode-insights", postcodeInsights),
    route("sold-out-trend", soldOutTrend),
    route("intake-dates", intakeDates),
    route("student-intakes", unavailableDataset()),
    route("datasets", datasets),
    route("health", health, { tolerateStoreOutage: true }),
];
