const fs = require("fs");
const os = require("os");
const path = require("path");
const { test, expect } = require("@playwright/test");

const REPO_ROOT = path.resolve(__dirname, "../..");

function loadIsolatedServices(tmpDir) {
    process.env.FONT_VAULT_TEST_PROFILE = tmpDir;
    // Clear cached module references so paths.js picks up the fresh temp profile dir
    for (const mod of ["paths.js", "vaultStore.js", "foundryService.js", "foundryCatalog.js", "snapshotSync.js"]) {
        const full = path.join(REPO_ROOT, "font-vault", "src", "main", mod);
        delete require.cache[require.resolve(full)];
    }
    const paths = require(path.join(REPO_ROOT, "font-vault", "src", "main", "paths.js"));
    paths.ensureVaultDirectories();
    const foundryService = require(path.join(REPO_ROOT, "font-vault", "src", "main", "foundryService.js"));
    const snapshotSync = require(path.join(REPO_ROOT, "font-vault", "src", "main", "snapshotSync.js"));
    return { paths, foundryService, snapshotSync };
}

test.describe("Q2 — Section 7.2 Descriptions & Foundry Data", () => {
    test("reference fonts return clean, non-boilerplate, non-truncated, correctly matched bios", async () => {
        test.setTimeout(120_000);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-q2-bios-"));
        try {
            const { foundryService, snapshotSync } = loadIsolatedServices(tmpDir);
            const snap = snapshotSync.loadSnapshotData(true);
            const refNames = ["Raleway", "Montserrat", "Inter", "Asap", "Rousseau Deco", "Allkin", "Excrallik", "Cairo", "Amiri"];
            const results = {};

            for (const name of refNames) {
                let match = null;
                for (const f of snap.canonicalById.values()) {
                    if ((f.family || f.name || "").toLowerCase() === name.toLowerCase()) {
                        match = f;
                        break;
                    }
                }
                expect(match, `Snapshot must include ${name}`).toBeTruthy();
                const scripts = Array.isArray(match.scripts) ? match.scripts : [];
                const bio = await foundryService.getFontEditorialBio({
                    id: `v8_${match.canonicalId}`,
                    family: match.family,
                    foundry: match.foundry,
                    designer: match.designer,
                    foundryUrl: match.foundryUrl || "",
                    fontsInUseUrl: match.fontsInUseUrl || "",
                    fontDescription: match.fontDescription || "",
                    fontDescriptionSource: match.foundrySource || "",
                    scripts,
                    supports_arabic: scripts.some((s) => /arab/i.test(s)),
                    mirrors: Array.isArray(match.mirrors) ? match.mirrors : [],
                });
                results[name] = bio;
                const d = String(bio?.description || "").trim();
                if (d.length > 0) {
                    expect(/just google|typewolf is an independent|fonts here are handpicked|consider supporting|all rights reserved|cookies?\b/i.test(d), `Boilerplate in ${name}: ${d}`).toBe(false);
                    expect(/\n{3,}/.test(d), `Stacked blank lines in ${name}`).toBe(false);
                    expect(/(?:\.\.\.|…)$/.test(d), `Truncated ending in ${name}: ${d.slice(-60)}`).toBe(false);
                }
            }

            // Specific regressions
            expect(results.Cairo?.description || "").toMatch(/arabic|mohamed gaber|google fonts/i);
            expect(results.Cairo?.description || "").not.toMatch(/dogcow|susan kare|mac in 1984/i);
            expect(results["Rousseau Deco"]?.description || "").not.toMatch(/handpicked from sites/i);
            expect((results.Inter?.description || "").length).toBeGreaterThanOrEqual(120);
            expect((results.Raleway?.description || "").length).toBeGreaterThanOrEqual(120);
            expect((results.Montserrat?.description || "").length).toBeGreaterThanOrEqual(120);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("reference foundries return clean profiles without crashing on unknown studios", async () => {
        test.setTimeout(90_000);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-q2-foundries-"));
        try {
            const { foundryService } = loadIsolatedServices(tmpDir);
            const names = [
                "Pangram Pangram",
                "Zeta Fonts",
                "Zetafonts",
                "Monotype",
                "Indian Type Foundry",
                "Linotype",
                "Adobe",
                "Denustudio",
                "Illustration Ink",
                "Rasmus Andersson",
            ];
            for (const fn of names) {
                const res = await foundryService.getFoundryProfile(fn);
                expect(res?.ok).toBe(true);
                const d = String(res?.profile?.description || "").trim();
                if (d) {
                    expect(/just google|typewolf is an independent|fonts here are handpicked/i.test(d)).toBe(false);
                    expect(/\n{3,}/.test(d)).toBe(false);
                }
            }
            // Curated foundries must return rich non-generic bios
            for (const curated of ["Pangram Pangram", "Zetafonts", "Monotype", "Linotype", "Adobe"]) {
                const r = await foundryService.getFoundryProfile(curated);
                expect(r.profile.isGeneric).toBeFalsy();
                expect(r.profile.description.length).toBeGreaterThanOrEqual(160);
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("foundry_cache.json handles cold fetch, warm hit, version invalidation, and rejects truncated entries", async () => {
        test.setTimeout(60_000);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-q2-cache-"));
        try {
            const { paths, foundryService } = loadIsolatedServices(tmpDir);
            const cacheFile = path.join(paths.getPaths().VAULT_DATA_DIR, "foundry_cache.json");
            if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile);

            const fam = { id: "v8_inter", family: "Inter", foundry: "Rasmus Andersson", scripts: ["Latin"], mirrors: [] };

            // 1. Cold fetch populates cache with CACHE_VERSION
            const cold = await foundryService.getFontEditorialBio(fam);
            expect(cold.ok).toBe(true);
            expect(fs.existsSync(cacheFile)).toBe(true);
            const afterCold = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
            expect(afterCold.fonts.inter.v).toBe(foundryService.CACHE_VERSION);

            // 2. Warm fetch hits cache instantly
            const t0 = Date.now();
            const warm = await foundryService.getFontEditorialBio(fam);
            const warmMs = Date.now() - t0;
            expect(warm.ok).toBe(true);
            expect(warm.description).toBe(cold.description);
            expect(warmMs).toBeLessThan(100);

            // 3. Lower cache version -> must invalidate and re-stamp current CACHE_VERSION
            afterCold.fonts.inter.v = 1;
            afterCold.fonts.inter.description = "Stale v1 cached description for Inter typeface.";
            fs.writeFileSync(cacheFile, JSON.stringify(afterCold, null, 2), "utf8");
            const refreshed = await foundryService.getFontEditorialBio(fam);
            expect(refreshed.description).not.toContain("Stale v1");
            const afterRefresh = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
            expect(afterRefresh.fonts.inter.v).toBe(foundryService.CACHE_VERSION);

            // 4. Truncated cached entry at current version -> must NEVER be served
            afterRefresh.fonts.inter.description = "Inter is an open-source interface font family that was designed for computer screens and...";
            fs.writeFileSync(cacheFile, JSON.stringify(afterRefresh, null, 2), "utf8");
            const afterTrunc = await foundryService.getFontEditorialBio(fam);
            expect(afterTrunc.description).not.toMatch(/\.\.\.$/);
            expect(afterTrunc.description.length).toBeGreaterThan(100);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
