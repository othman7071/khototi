/**
 * Khototi Browser Listing Exporter (Run manually in Chrome/Edge DevTools on a page
 * YOU have already opened and verified in your browser).
 *
 * Exports visible font post titles, URLs, and thumbnails from standard blog/board
 * pages into a JSON file you can drop into: catalog-builder/raw_cache/external/
 */
(() => {
    const host = location.hostname.replace(/^www\./, "").toLowerCase();
    const passwordHint = host.includes("dafontfile") ? "dafontfile.org" : null;
    const candidates = document.querySelectorAll(
        "article, .post, .td_module_wrap, .entry, .short-story, .news-item, .board_topic, .reply"
    );
    const seen = new Set();
    const entries = [];

    for (const card of candidates) {
        const linkEl = card.querySelector("h2 a, h3 a, .entry-title a, .post-title a, a[href*='font']") || card.querySelector("a[href]");
        if (!linkEl) continue;
        const href = linkEl.href;
        if (!href || seen.has(href)) continue;
        seen.add(href);

        const family = (linkEl.textContent || "").trim();
        if (!family || family.length < 2) continue;

        const imgEl = card.querySelector("img");
        const posterUrl = imgEl ? (imgEl.dataset.src || imgEl.src || "") : "";

        entries.push({
            source: host.split(".")[0],
            sourceLabel: host,
            family,
            url: href,
            pageUrl: href,
            posterUrl: /^https?:\/\//i.test(posterUrl) ? posterUrl : "",
            downloadType: "external_page",
            passwordHint,
        });
    }

    const blob = new Blob([JSON.stringify({ source: host, exportedAt: new Date().toISOString(), entries }, null, 2)], {
        type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${host.replace(/[^a-z0-9]/g, "_")}_export.json`;
    a.click();
    console.log(`Exported ${entries.length} items from ${host}. Move file into catalog-builder/raw_cache/external/`);
})();
