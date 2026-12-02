// Intake calendar per country, read from the same place records the dashboard's
// Calendar tab shows (src/data/places/*.json) — one copy of the data.
//
// The records hold intake names, application months and start months only.
// Years, exact start dates and deadlines are not recorded and stay null.
//
// The imports are listed one by one so the Cloudflare bundler can include them.
// A test fails if a country file with intakes is missing from this list.
const COUNTRY_RECORDS = [
    require("../../../src/data/places/australia.json"),
    require("../../../src/data/places/austria.json"),
    require("../../../src/data/places/belgium.json"),
    require("../../../src/data/places/canada.json"),
    require("../../../src/data/places/denmark.json"),
    require("../../../src/data/places/finland.json"),
    require("../../../src/data/places/france.json"),
    require("../../../src/data/places/germany.json"),
    require("../../../src/data/places/hong-kong.json"),
    require("../../../src/data/places/ireland.json"),
    require("../../../src/data/places/italy.json"),
    require("../../../src/data/places/japan.json"),
    require("../../../src/data/places/malaysia.json"),
    require("../../../src/data/places/netherlands.json"),
    require("../../../src/data/places/new-zealand.json"),
    require("../../../src/data/places/poland.json"),
    require("../../../src/data/places/portugal.json"),
    require("../../../src/data/places/singapore.json"),
    require("../../../src/data/places/south-korea.json"),
    require("../../../src/data/places/spain.json"),
    require("../../../src/data/places/sweden.json"),
    require("../../../src/data/places/switzerland.json"),
    require("../../../src/data/places/united-arab-emirates.json"),
    require("../../../src/data/places/united-kingdom.json"),
    require("../../../src/data/places/united-states.json"),
];

const months = (value) => (Array.isArray(value) && value.length ? [...value] : null);

function toRows(record) {
    return (record.intakes || []).map((intake) => ({
        country: record.name,
        intakeName: intake.name,
        intakeYear: null,
        startDate: null,
        applicationDeadline: null,
        startMonths: months(intake.startMonths),
        applicationMonths: months(intake.applyMonths),
        status: record.placeholder ? "placeholder" : "indicative",
        note: record.meta?.intakes?.note || null,
        sources: (record.sources || []).map((s) => ({ title: s.title || null, url: s.url || null, year: s.year || null })),
        lastUpdatedAt: record.lastUpdated || null,
    }));
}

function loadIntakes() {
    const rows = COUNTRY_RECORDS.flatMap(toRows);
    // YYYY-MM-DD strings order correctly as text.
    const dates = rows.map((r) => r.lastUpdatedAt).filter(Boolean).sort();
    return {
        rows,
        summary: {
            count: rows.length,
            countries: new Set(rows.map((r) => r.country)).size,
            placeholder: rows.some((r) => r.status === "placeholder"),
        },
        lastUpdatedAt: dates.at(-1) || null,
    };
}

module.exports = { loadIntakes };
