const { execFileSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const { loadBuilderState, writeFileAtomic } = (() => {
    const sw = require("./snapshotWriter");
    const u = require("./utils");
    return { loadBuilderState: sw.loadBuilderState, writeFileAtomic: u.writeFileAtomic };
})();

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");

function mergeShards() {
    if (!fs.existsSync(SHARDS_DIR)) return;
    const base = loadBuilderState(SNAPSHOT_DIR);
    for (const fn of fs.readdirSync(SHARDS_DIR)) {
        if (!fn.endsWith(".json") || fn === "railway_foundry.json") continue;
        try {
            const delta = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
            if (delta.posters) Object.assign(base.posters, delta.posters);
            if (delta.pHashToFile) Object.assign(base.pHashToFile, delta.pHashToFile);
            if (delta.previews) Object.assign(base.previews, delta.previews);
        } catch {}
    }
    base.updatedAt = new Date().toISOString();
    writeFileAtomic(path.join(SNAPSHOT_DIR, "builder_state.json"), JSON.stringify(base));
    console.log("[finalize] Merged shards -> previews:", Object.keys(base.previews).length, "posters:", Object.keys(base.posters).length);
}

function runStep(args) {
    console.log(`\n[finalize] >>> node ${args.join(" ")}`);
    execFileSync(process.execPath, args, { cwd: path.resolve(__dirname, ".."), stdio: "inherit" });
}

function main() {
    console.log("[finalize] Step 1/6: Merging _shards into builder_state.json...");
    mergeShards();

    console.log("[finalize] Step 2/6: Running final foundry_enrich_watcher sweep on latest downloaded packs...");
    runStep(["src/foundry_enrich_watcher.js", "--workers", "4", "--fiu-budget", "0"]);

    console.log("[finalize] Step 3/6: Refreshing full 70k canonical catalog (incl. Google/Fontshare/Fontsource)...");
    runStep(["src/cli.js", "--skip-thumbs", "--include-vault"]);

    console.log("[finalize] Step 4/6: Extracting deep OpenType filter metrics & recovering RAR5/FontsHub .woff2 previews...");
    runStep(["src/post_process_filters.js", "--workers=6"]);

    console.log("[finalize] Step 5/6: Writing final enriched gzipped R2 snapshots, foundry_db & manifest.json...");
    runStep(["src/cli.js", "--skip-thumbs", "--include-vault"]);

    console.log("[finalize] Step 6/6: Running strict SHA-256 & schema integrity verification...");
    runStep(["src/verify_snapshots.js"]);
}

main();
