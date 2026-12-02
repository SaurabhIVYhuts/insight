const mongoose = require("mongoose");
const { connectToDatabase } = require("../mongodb");

const PING_TIMEOUT_MS = 3000;

// Returns a status word only: never the error text, host or database name.
async function pingDatabase() {
    let timer;
    try {
        await Promise.race([
            (async () => {
                await connectToDatabase();
                await mongoose.connection.db.admin().ping();
            })(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("ping timeout")), PING_TIMEOUT_MS);
            }),
        ]);
        return "connected";
    } catch (err) {
        return err.name === "MongoNotConfiguredError" ? "not_configured" : "unavailable";
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { pingDatabase };
