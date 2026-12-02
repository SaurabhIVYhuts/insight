// The discovery catalogue served by /datasets and summarised by /health.
// Keep it in step with the handlers in api/_lib/routes/pulseGrow.js (a test
// checks that every route and every advertised filter agrees).
const config = require("./config");

const PAGINATION = ["page", "limit"];

const NO_STUDENT_INTAKE_SOURCE = "Not served: Ivyhuts Insight holds only estimated placeholder student figures.";

const DATASETS = [
    { name: "overview", available: true, paginated: false, filters: [], sort: [], description: "Headline inventory, country and city figures from the latest daily snapshot." },
    { name: "countries", available: true, paginated: true, filters: ["country"], sort: ["country", "totalInventory", "soldOutInventory", "availableInventory", "cityCount"], description: "Countries present in the latest snapshot, with inventory counts." },
    { name: "inventory", available: true, paginated: true, filters: ["country", "city", "available", "currency"], sort: ["name", "city", "country", "minPrice"], description: "Property-level accommodation inventory from the latest snapshot." },
    { name: "market-insights", available: true, paginated: true, filters: ["country", "city", "minInventory"], sort: ["soldOutInventory", "soldOutRate", "totalInventory", "availableInventory", "avgAskingPrice", "city"], description: "City-level demand (sold-out) and asking-price insights." },
    { name: "postcode-insights", available: true, paginated: true, filters: ["country", "city"], sort: ["soldOutInventory", "totalInventory", "postcode"], description: "Postcodes with the most sold-out inventory (the snapshot keeps the top 100)." },
    { name: "sold-out-trend", available: true, paginated: true, filters: ["country", "from", "to"], sort: ["date"], description: "Daily inventory and sold-out history." },
    { name: "intake-dates", available: true, paginated: true, filters: ["country", "intake", "startMonth", "applyMonth"], sort: ["country", "intakeName"], updateFrequency: "manual", description: "Typical intake months per country (placeholder data; no years, exact dates or deadlines)." },
    { name: "student-intakes", available: false, paginated: false, filters: [], sort: [], description: "Country-wise student intake statistics.", unavailableReason: NO_STUDENT_INTAKE_SOURCE },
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
        updateFrequency: d.available ? d.updateFrequency || "daily" : null,
        unavailableReason: d.unavailableReason || null,
    }));
}

const getDataset = (name) => DATASETS.find((d) => d.name === name);

module.exports = { describeDatasets, getDataset, NO_STUDENT_INTAKE_SOURCE };
