// Read-only data access for the Pulse Grow integration. The only source is the
// stored daily InsightSnapshot history (through insightsSnapshotStore.js):
// nothing here calls Amber, advances the crawl, or reads CRM collections
// (users / leads / enquiries).
//
// Every outgoing record is built field by field. Never spread a stored
// document into a response: a field added to the schema later must not become
// externally visible by accident.
const snapshotStore = require("../insightsSnapshotStore");
const COUNTRY_FULL_NAMES = require("../countryFullNames.json");
const config = require("./config");

const orNull = (v) => (v === undefined || v === null || v === "" ? null : v);
// Amber/crawl placeholder for a location that could not be resolved.
const place = (v) => (v === "Unknown" ? null : orNull(v));
const toIso = (v) => (v ? new Date(v).toISOString() : null);

function shortCode(countryName) {
    const entry = Object.entries(COUNTRY_FULL_NAMES).find(([code, full]) => full === countryName && code !== full);
    return entry ? entry[0] : null;
}

function freshness(snapshot) {
    const capturedAt = toIso(snapshot?.generatedAt);
    const ageHours = capturedAt ? (Date.now() - Date.parse(capturedAt)) / 3_600_000 : null;
    return {
        lastUpdatedAt: capturedAt,
        dataAvailable: Boolean(snapshot),
        snapshotDate: snapshot?.date ?? null,
        freshness: {
            expectedUpdateIntervalHours: config.SNAPSHOT_INTERVAL_HOURS,
            staleAfterHours: config.SNAPSHOT_STALE_AFTER_HOURS,
            isStale: ageHours === null ? null : ageHours > config.SNAPSHOT_STALE_AFTER_HOURS,
        },
    };
}

function toCountry(c, cities) {
    return {
        country: c.country,
        shortCode: shortCode(c.country),
        cityCount: cities.filter((city) => city.country === c.country && place(city.city)).length,
        totalInventory: orNull(c.total),
        availableInventory: orNull(c.available),
        soldOutInventory: orNull(c.soldOut),
        soldOutShare: orNull(c.soldOutShare),
        soldOutRank: orNull(c.rank),
    };
}

function toCity(c) {
    return {
        country: place(c.country),
        city: place(c.city),
        totalInventory: orNull(c.total),
        availableInventory: orNull(c.available),
        soldOutInventory: orNull(c.soldOut),
        soldOutRate: orNull(c.soldOutRate),
        avgAskingPrice: orNull(c.avgAskingPrice),
        minAskingPrice: orNull(c.minAskingPrice),
        maxAskingPrice: orNull(c.maxAskingPrice),
        currency: orNull(c.currency),
    };
}

function toProperty(p) {
    return {
        id: p.id === undefined || p.id === null ? null : String(p.id),
        slug: orNull(p.slug),
        name: orNull(p.name),
        country: place(p.country),
        city: place(p.city),
        postcode: orNull(p.pincode),
        available: typeof p.available === "boolean" ? p.available : null,
        minPrice: orNull(p.minPrice),
        currency: orNull(p.currency),
    };
}

function toPostcode(p) {
    return {
        postcode: orNull(p.postcode),
        country: place(p.country),
        city: place(p.city),
        totalInventory: orNull(p.total),
        availableInventory: orNull(p.available),
        soldOutInventory: orNull(p.soldOut),
        soldOutShare: orNull(p.soldOutShare),
        soldOutRank: orNull(p.rank),
    };
}

const CITY_FIELDS = ["city", "country", "total", "available", "soldOut", "soldOutRate", "avgAskingPrice", "minAskingPrice", "maxAskingPrice", "currency"];
const PROPERTY_FIELDS = ["id", "slug", "name", "country", "city", "pincode", "available", "minPrice", "currency"];

// Each view projects only what its endpoint needs.
const VIEWS = {
    countries: {
        fields: ["countries", "cities.city", "cities.country"],
        build: (doc) => {
            const countries = doc.countries || [];
            return {
                rows: countries.filter((c) => place(c.country)).map((c) => toCountry(c, doc.cities || [])),
                unresolvedCountryInventory: countries.filter((c) => !place(c.country)).reduce((sum, c) => sum + (c.total || 0), 0),
            };
        },
    },
    cities: {
        fields: CITY_FIELDS.map((f) => `cities.${f}`),
        build: (doc) => ({ rows: (doc.cities || []).map(toCity) }),
    },
    properties: {
        fields: ["cities.total", ...PROPERTY_FIELDS.map((f) => `cities.properties.${f}`)],
        build: (doc) => {
            const cities = doc.cities || [];
            const rows = cities.flatMap((c) => (c.properties || []).map(toProperty));
            const counted = cities.reduce((sum, c) => sum + (c.total || 0), 0);
            // Snapshots stored before every property was kept per city hold
            // only samples, so completeness is reported, never assumed.
            return { rows, completeness: { propertiesListed: rows.length, propertiesCounted: counted, complete: rows.length >= counted } };
        },
    },
    postcodes: {
        fields: ["postcodes"],
        build: (doc) => ({ rows: (doc.postcodes || []).map(toPostcode) }),
    },
    totals: {
        fields: ["totalInventory", "availableInventory", "soldOutInventory", "soldOutPercentage"],
        build: (doc) => ({
            totals: {
                totalInventory: orNull(doc.totalInventory),
                availableInventory: orNull(doc.availableInventory),
                soldOutInventory: orNull(doc.soldOutInventory),
                soldOutPercentage: orNull(doc.soldOutPercentage),
            },
        }),
    },
};

// Snapshot documents are large. Each request does one tiny version lookup and
// re-reads a view only when that version changed, so paging through a dataset
// does not transfer the whole document from MongoDB every time.
const cache = new Map(); // view name -> { version, value }

async function loadLatest(viewName) {
    const latest = await snapshotStore.getLatestSnapshotVersion();
    if (!latest) return { rows: [], totals: null, completeness: null, unresolvedCountryInventory: null, meta: freshness(null) };

    const version = `${latest.date}|${toIso(latest.updatedAt)}|${toIso(latest.generatedAt)}`;
    let entry = cache.get(viewName);
    if (!entry || entry.version !== version) {
        const view = VIEWS[viewName];
        const doc = await snapshotStore.getSnapshotFields(latest.date, view.fields);
        entry = { version, value: view.build(doc || {}) };
        cache.set(viewName, entry);
    }
    return { ...entry.value, meta: freshness(latest) };
}

function clearCache() {
    cache.clear();
}

function countryDay(doc, countryName) {
    const match = (doc.countries || []).find((c) => String(c.country).toLowerCase() === countryName.toLowerCase());
    const total = orNull(match?.total);
    const soldOut = orNull(match?.soldOut);
    return {
        totalInventory: total,
        availableInventory: orNull(match?.available),
        soldOutInventory: soldOut,
        soldOutPercentage: total && soldOut !== null ? Math.round((soldOut / total) * 1000) / 10 : null,
    };
}

async function loadTrend({ from, to, country, order, page, limit }) {
    const { docs, total } = await snapshotStore.getSnapshotTotalsPage({ from, to, order, skip: (page - 1) * limit, limit });
    const rows = docs.map((doc) => ({
        date: doc.date,
        capturedAt: toIso(doc.generatedAt),
        scope: country ? "country" : "site",
        country: country ? (doc.countries || []).find((c) => String(c.country).toLowerCase() === country.toLowerCase())?.country ?? null : null,
        ...(country
            ? countryDay(doc, country)
            : {
                  totalInventory: orNull(doc.totalInventory),
                  availableInventory: orNull(doc.availableInventory),
                  soldOutInventory: orNull(doc.soldOutInventory),
                  soldOutPercentage: orNull(doc.soldOutPercentage),
              }),
    }));
    const latest = await snapshotStore.getLatestSnapshotVersion();
    return { rows, total, meta: freshness(latest) };
}

module.exports = { loadLatest, loadTrend, clearCache, freshness, shortCode };
