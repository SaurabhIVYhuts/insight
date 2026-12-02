// The discovery catalogue served by /datasets and summarised by /health.
// Keep it in step with the handlers in api/_lib/routes/pulseGrow.js (a test
// checks that every route and every advertised filter agrees).
const config = require("./config");

const PAGINATION = ["page", "limit"];

const NO_INTAKE_SOURCE = "Ivyhuts Insight stores no intake data: no model, collection or data file holds it.";

const DATASETS = [
    { name: "overview", available: true, paginated: false, filters: [], sort: [], description: "Headline inventory, country and city figures from the latest daily snapshot." },
    { name: "countries", available: true, paginated: true, filters: ["country"], sort: ["country", "totalInventory", "soldOutInventory", "availableInventory", "cityCount"], description: "Countries present in the latest snapshot, with inventory counts." },
    { name: "inventory", available: true, paginated: true, filters: ["country", "city", "available", "currency"], sort: ["name", "city", "country", "minPrice"], description: "Property-level accommodation inventory from the latest snapshot." },
    { name: "market-insights", available: true, paginated: true, filters: ["country", "city", "minInventory"], sort: ["soldOutInventory", "soldOutRate", "totalInventory", "availableInventory", "avgAskingPrice", "city"], description: "City-level demand (sold-out) and asking-price insights." },
    { name: "postcode-insights", available: true, paginated: true, filters: ["country", "city"], sort: ["soldOutInventory", "totalInventory", "postcode"], description: "Postcodes with the most sold-out inventory (the snapshot keeps the top 100)." },
    { name: "sold-out-trend", available: true, paginated: true, filters: ["country", "from", "to"], sort: ["date"], description: "Daily inventory and sold-out history." },
    { name: "intake-dates", available: false, paginated: false, filters: [], sort: [], description: "Intake dates and application deadlines.", unavailableReason: NO_INTAKE_SOURCE },
    { name: "student-intakes", available: false, paginated: false, filters: [], sort: [], description: "Country-wise student intake statistics.", unavailableReason: NO_INTAKE_SOURCE },
];

function describeDatasets() {
    return DATASETS.map((d) => ({
        name: d.name,
        available: d.available,
        endpoint: d.available ? `${config.BASE_PATH}/${d.name}` : null,
        method: d.available ? "GET" : null,
        description: d.description,
        paginated: d.paginated,
        filters: d.available ? [...d.filters, ...(d.paginated ? PAGINATION : []), ...(d.sort.length ? ["sort", "order"] : [])] : [],
        sortFields: d.sort,
        updateFrequency: d.available ? "daily" : null,
        unavailableReason: d.unavailableReason || null,
    }));
}

const getDataset = (name) => DATASETS.find((d) => d.name === name);

module.exports = { describeDatasets, getDataset, NO_INTAKE_SOURCE };
