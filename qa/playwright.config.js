const path = require("path");
const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
    testDir: path.join(__dirname, "tests"),
    timeout: 90_000,
    expect: {
        timeout: 15_000,
    },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [
        ["list"],
        ["html", { outputFolder: path.join(__dirname, "playwright-report"), open: "never" }],
        ["json", { outputFile: path.join(__dirname, "test-results", "results.json") }],
    ],
    outputDir: path.join(__dirname, "test-results"),
    use: {
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
});
