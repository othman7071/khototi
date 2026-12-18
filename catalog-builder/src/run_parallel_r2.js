#!/usr/bin/env node
/**
 * Multi-Instance Parallel R2 Preparation Orchestrator:
 * Runs 4 isolated worker processes across CPU cores & independent origin hosts
 * so VK CDN never hits its per-IP socket tarpit (~6 archive + 3 thumb sockets),
 * while DafontFile + non-VK thumbnails + 7z.exe + Python .woff2 extractors all
 * run concurrently at maximum safe speed.
 *
 * Usage:
 *   node src/run_parallel_r2.js
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ensureDir, writeFileAtomic } = require("./utils");
const { runAllAdapters } = require("./adapters");
const { deduplicateToCanonical } = require("./dedup");
const { buildPopularityAndPacks } = require("./popularity");
const { loadBuilderState, writeSnapshotArtifacts } = require("./snapshotWriter");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const PIPELINE_JS = path.join(__dirname, "prepare_r2_pipeline.js");

function mergeShardsIntoBuilderState() {
    if (!fs.existsSync(SHARDS_DIR)) return loadBuilderState(SNAPSHOT_DIR);
    const base = loadBuilderState(SNAPSHOT_DIR);
    for (const fn of fs.readdirSync(SHARDS_DIR)) {
        if (!fn.endsWith(".json")) continue;
        try {
            const delta = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
            if (delta.posters) Object.assign(base.posters, delta.posters);
            if (delta.pHashToFile) Object.assign(base.pHashToFile, delta.pHashToFile);
            if (delta.previews) Object.assign(base.previews, delta.previews);
        } catch {}
    }
    base.updatedAt = new Date().toISOString();
    writeFileAtomic(path.join(SNAPSHOT_DIR, "builder_state.json"), JSON.stringify(base));
    return base;
}

function spawnWorker(name, extraArgs) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [PIPELINE_JS, "--no-snapshot-write", ...extraArgs], {
            stdio: ["ignore", "pipe", "pipe"],
        });
        const prefix = `[${name}]`;
        child.stdout.on("data", (chunk) => {
            for (const line of String(chunk).split(/\r?\n/)) {
                if (line.trim()) console.log(`${prefix} ${line}`);
            }
        });
        child.stderr.on("data", (chunk) => {
            for (const line of String(chunk).split(/\r?\n/)) {
                if (line.trim()) console.error(`${prefix} ERR: ${line}`);
            }
        });
        child.on("exit", (code) => {
            console.log(`${prefix} exited with code ${code}`);
            resolve({ name, code });
        });
    });
}

async function main() {
    ensureDir(SNAPSHOT_DIR);
    ensureDir(SHARDS_DIR);

    // Pre-clean stale _shards before fresh merge, first merging any previous interrupted shards!
    mergeShardsIntoBuilderState();
    const localShardFiles = new Set(["vk_archives.json", "df_archives.json", "thumbs_nonvk.json", "thumbs_vk.json"]);
    for (const fn of fs.readdirSync(SHARDS_DIR)) {
        if (localShardFiles.has(fn)) {
            try { fs.unlinkSync(path.join(SHARDS_DIR, fn)); } catch {}
        }
    }

    const t0 = Date.now();
    console.log("[orchestrator] Wave 1 (Dedicated VK archives + non-VK workers):");
    console.log("  1) vk_archives    : --sources=vk_topic --dl-conc=14 --proc-conc=6 --skip-thumbs (AIMD + pre-resolver)");
    console.log("  2) df_archives    : --sources=dafontfile --dl-conc=4 --proc-conc=2 --skip-thumbs");
    console.log("  3) thumbs_nonvk   : --only-thumbs --thumb-hosts=nonvk --thumb-conc=16");
    console.log("[orchestrator] Wave 2 (after vk_archives completes):");
    console.log("  4) thumbs_vk      : --only-thumbs --thumb-hosts=vk --thumb-conc=8");

    const mergeTimer = setInterval(() => {
        try {
            const st = mergeShardsIntoBuilderState();
            const pvOk = Object.values(st.previews || {}).filter((v) => v.done && !v.failed).length;
            const posterOk = Object.values(st.posters || {}).filter((v) => v.status === "ok").length;
            console.log(`[orchestrator] merged checkpoint -> previewsOk=${pvOk.toLocaleString()}, postersOk=${posterOk.toLocaleString()}`);
        } catch {}
    }, 120000);

    const vkShardArg = process.argv.find((a) => a.startsWith("--vk-shard="));
    const vkMinMbArg = process.argv.find((a) => a.startsWith("--vk-min-mb="));
    const vkMaxMbArg = process.argv.find((a) => a.startsWith("--vk-max-mb="));
    const vkArgs = [
        "--sources=vk_topic",
        `--dl-conc=${vkMinMbArg ? 5 : 8}`,
        "--proc-conc=6",
        "--skip-thumbs",
        ...(vkShardArg ? [`--shard=${vkShardArg.split("=")[1]}`] : []),
        ...(vkMinMbArg ? [`--min-mb=${vkMinMbArg.split("=")[1]}`] : []),
        ...(vkMaxMbArg ? [`--max-mb=${vkMaxMbArg.split("=")[1]}`] : []),
        `--state-file=${path.join(SHARDS_DIR, "vk_archives.json")}`,
    ];

    const wave1 = [
        spawnWorker("vk_archives", vkArgs),
        spawnWorker("df_archives", [
            "--sources=dafontfile",
            "--dl-conc=4",
            "--proc-conc=2",
            "--skip-thumbs",
            `--state-file=${path.join(SHARDS_DIR, "df_archives.json")}`,
        ]),
        spawnWorker("thumbs_nonvk", [
            "--only-thumbs",
            "--thumb-hosts=nonvk",
            "--thumb-conc=16",
            `--state-file=${path.join(SHARDS_DIR, "thumbs_nonvk.json")}`,
        ]),
    ];

    const skipThumbsVk = process.argv.includes("--skip-thumbs-vk");
    const wave1Results = await Promise.all(wave1);
    console.log("[orchestrator] Wave 1 complete ->", skipThumbsVk ? "skipping Wave 2 (thumbs_vk offloaded to Railway)" : "starting Wave 2 (thumbs_vk):", wave1Results);

    let results = [...wave1Results];
    if (!skipThumbsVk) {
        const wave2Result = await spawnWorker("thumbs_vk", [
            "--only-thumbs",
            "--thumb-hosts=vk",
            "--thumb-conc=8",
            `--state-file=${path.join(SHARDS_DIR, "thumbs_vk.json")}`,
        ]);
        results.push(wave2Result);
    }
    clearInterval(mergeTimer);

    console.log("[orchestrator] All workers finished:", results);
    const mergedState = mergeShardsIntoBuilderState();

    // Finalize snapshot catalog_master.json.gz + manifest.json with all newly assigned posters & previews
    const builderDir = path.resolve(__dirname, "..");
    const { rawEntries, signals, statsBySource } = await runAllAdapters({
        builderDir,
        includeLocalVault: true,
    });
    const canonicalFonts = deduplicateToCanonical(rawEntries);
    const popularityAndPacks = buildPopularityAndPacks({ canonicalFonts, signals, builderDir });

    // Assign thumbHash from merged builderState.posters without downloading anything new
    const { processThumbnails } = require("./thumbnails");
    const thumbStats = await processThumbnails({
        canonicalFonts,
        thumbsDir: path.join(SNAPSHOT_DIR, "thumbs"),
        builderState: mergedState,
        skipDownload: true,
    });

    const manifest = writeSnapshotArtifacts({
        snapshotDir: SNAPSHOT_DIR,
        canonicalFonts,
        popularityAndPacks,
        builderState: mergedState,
        statsBySource,
        thumbStats,
    });

    // Clean shards once safely merged into builder_state.json
    for (const fn of fs.readdirSync(SHARDS_DIR)) {
        try { fs.unlinkSync(path.join(SHARDS_DIR, fn)); } catch {}
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[orchestrator] COMPLETE in ${elapsed}s ->`, manifest.counts);
}

main().catch((err) => {
    console.error("[orchestrator] FATAL:", err);
    process.exit(1);
});
