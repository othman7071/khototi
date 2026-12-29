(() => {
    "use strict";

    const RECENTS_KEY = "kf_cmd_recents";
    const MAX_RECENTS = 6;

    let ctx = null;
    let keyBound = false;
    let backdropEl = null;
    let inputEl = null;
    let listEl = null;
    let previewEl = null;
    let filePickerEl = null;

    let flatItems = [];
    let activeIdx = 0;
    let ignoreHoverUntilMove = false;
    let lastMouseX = -1;
    let lastMouseY = -1;

    let cachedFoundries = [];
    let cachedFoundriesFamLen = -1;

    function hasArabic(str) {
        return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(String(str || ""));
    }

    function formatFontFamilyCss(name) {
        if (!name) return "";
        const s = String(name).trim();
        if (!s) return "";
        if (s.includes(",") || s.startsWith('"') || s.startsWith("'")) return s;
        return `"${s}", sans-serif`;
    }

    function isFontActive(fam) {
        if (!fam) return false;
        if (typeof ctx?.isActivated === "function") return Boolean(ctx.isActivated(fam));
        const map = ctx?.state?.activationMap;
        if (!map) return false;
        const nameKey = String(fam.family || "").trim().toLowerCase();
        const rec = nameKey ? map[nameKey] : null;
        if (rec && Array.isArray(rec.activePostscripts) && rec.activePostscripts.length > 0) return true;
        return Boolean(map[fam.id] || (fam.localVaultId && map[fam.localVaultId]));
    }

    function isFontPinned(fam) {
        if (!fam || !fam.id) return false;
        return Boolean(window.KhototiFeatures?.comparePair?.isPinned?.(fam.id));
    }

    function findFamilyById(id) {
        if (!id) return null;
        const sid = String(id);
        const st = ctx?.state;
        if (st) {
            if (st.v8ById && st.v8ById.has(sid)) return st.v8ById.get(sid);
            if (st.v8ById && st.v8ById.has(`v8_${sid}`)) return st.v8ById.get(`v8_${sid}`);
            if (st.localById && st.localById.has(sid)) return st.localById.get(sid);
            if (Array.isArray(st.families)) {
                return st.families.find((f) => f && (f.id === sid || f.canonicalId === sid || f.localVaultId === sid)) || null;
            }
        }
        return null;
    }

    function loadRecents() {
        try {
            const raw = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
            return Array.isArray(raw) ? raw.slice(0, MAX_RECENTS) : [];
        } catch {
            return [];
        }
    }

    function saveRecent(entry) {
        if (!entry || !entry.id || !entry.title) return;
        const list = loadRecents().filter((r) => r && r.id !== entry.id);
        list.unshift({
            id: entry.id,
            type: entry.type || "action",
            title: entry.title,
            sub: entry.sub || "",
            familyId: entry.familyId || "",
            collectionId: entry.collectionId || "",
            foundryName: entry.foundryName || "",
            actionId: entry.actionId || "",
        });
        try {
            localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, MAX_RECENTS)));
        } catch {}
    }

    function getFoundryList() {
        const families = ctx?.state?.families;
        if (!Array.isArray(families)) return [];
        if (cachedFoundriesFamLen === families.length) return cachedFoundries;
        const map = new Map();
        for (let i = 0; i < families.length; i++) {
            const f = families[i];
            const raw = f && f.foundry ? String(f.foundry).trim() : "";
            if (!raw || raw.length < 2) continue;
            const key = raw.toLowerCase();
            if (!map.has(key)) map.set(key, { name: raw, key, count: 1 });
            else map.get(key).count++;
        }
        cachedFoundries = [...map.values()].sort((a, b) => b.count - a.count);
        cachedFoundriesFamLen = families.length;
        return cachedFoundries;
    }

    function openImagePicker() {
        if (!filePickerEl) {
            filePickerEl = document.createElement("input");
            filePickerEl.type = "file";
            filePickerEl.accept = "image/*";
            filePickerEl.style.display = "none";
            filePickerEl.addEventListener("change", () => {
                const file = filePickerEl.files && filePickerEl.files[0];
                filePickerEl.value = "";
                if (!file) return;
                if (window.KhototiFeatures?.visualCrop?.openWithFile) {
                    window.KhototiFeatures.visualCrop.openWithFile(file);
                } else {
                    ctx?.navigate?.("recommendations");
                }
            });
            document.body.appendChild(filePickerEl);
        }
        filePickerEl.click();
    }

    function buildQuickActions() {
        return [
            {
                id: "act-compare",
                type: "action",
                actionId: "act-compare",
                group: "Quick Actions",
                title: "Open Compare Studio",
                sub: "Side-by-side specimens, overlay diff, waterfall & pairing playground",
                keywords: "compare studio pair bilingual mockup overlay waterfall",
                run: () => window.KhototiFeatures?.comparePair?.openStudio?.("compare"),
            },
            {
                id: "act-playground",
                type: "action",
                actionId: "act-playground",
                group: "Quick Actions",
                title: "Open Pairing Playground",
                sub: "Generate Fontjoy-style Latin & Arabic font pairings",
                keywords: "pair pairing playground generate fontjoy bilingual contrast",
                run: () => window.KhototiFeatures?.comparePair?.openStudio?.("playground"),
            },
            {
                id: "act-collections",
                type: "action",
                actionId: "act-collections",
                group: "Quick Actions",
                title: "Open Project Collections",
                sub: "Manage brand kits, Focus-mode activate in Adobe & export .zip",
                keywords: "collections projects brand kit client export zip",
                run: () => window.KhototiFeatures?.collections?.openManager?.(),
            },
            {
                id: "act-identify",
                type: "action",
                actionId: "act-identify",
                group: "Quick Actions",
                title: "Identify Font from Image",
                sub: "Crop, enhance & match a screenshot or photo via CNN",
                keywords: "identify visual crop image photo screenshot scan camera cnn",
                run: () => openImagePicker(),
            },
            {
                id: "act-arabic",
                type: "action",
                actionId: "act-arabic",
                group: "Quick Actions",
                title: "Filter Arabic Fonts",
                sub: "Browse Arabic calligraphy, Naskh, Kufi & bilingual typefaces",
                keywords: "arabic rtl عربي naskh kufi filter language",
                run: () => {
                    ctx?.navigate?.("browse");
                    ctx?.applyBrowseFilter?.({ lang: "AR" });
                },
            },
            {
                id: "act-variable",
                type: "action",
                actionId: "act-variable",
                group: "Quick Actions",
                title: "Filter Variable Fonts",
                sub: "Show typefaces with continuous weight, width & optical axes",
                keywords: "variable axes wght wdth opsz filter",
                run: () => {
                    ctx?.navigate?.("browse");
                    ctx?.applyBrowseFilter?.({ variableOnly: true });
                },
            },
            {
                id: "act-active",
                type: "action",
                actionId: "act-active",
                group: "Quick Actions",
                title: "Show Active Fonts",
                sub: "View fonts currently active in Adobe Creative Cloud",
                keywords: "active adobe synced creative cloud installed",
                run: () => {
                    ctx?.navigate?.("browse");
                    ctx?.applyBrowseFilter?.({ activeOnly: true });
                },
            },
            {
                id: "act-favs",
                type: "action",
                actionId: "act-favs",
                group: "Quick Actions",
                title: "Show Favorites",
                sub: "Browse your starred typefaces",
                keywords: "favorites starred hearts saved",
                run: () => {
                    ctx?.navigate?.("browse");
                    ctx?.applyBrowseFilter?.({ favOnly: true });
                },
            },
            {
                id: "act-theme",
                type: "action",
                actionId: "act-theme",
                group: "Quick Actions",
                title: "Toggle Dark / Light Mode",
                sub: "Switch editorial monochrome theme",
                keywords: "theme dark light mode appearance color",
                run: () => ctx?.toggleTheme?.(),
            },
            {
                id: "act-settings",
                type: "action",
                actionId: "act-settings",
                group: "Quick Actions",
                title: "Open Settings",
                sub: "Vault storage, linked folders, updates & Adobe integration",
                keywords: "settings preferences vault folders updates adobe",
                run: () => ctx?.openSettings?.(),
            },
        ];
    }

    const STYLE_KEYWORD_SET = new Set([
        "serif", "sans", "slab", "script", "monospace", "mono", "handwritten", "handwriting", "blackletter", "display",
        "kufi", "naskh", "thuluth", "diwani", "ruqah", "nastaliq", "maghribi", "freehand", "arabic",
    ]);

    // Fast multi-token weighted search across ALL loaded catalog fonts (no 12k cap)
    function searchFonts(rawQ, limit = 14) {
        const families = ctx?.state?.families;
        if (!Array.isArray(families) || !families.length) return [];

        const q = String(rawQ || "").trim().toLowerCase();
        if (!q) return [];
        const tokens = q.split(/\s+/).filter(Boolean);
        const tLen = tokens.length;
        const isPureStyleQuery = tLen === 1 && STYLE_KEYWORD_SET.has(q);

        const top = [];
        let minScore = -1;

        for (let i = 0; i < families.length; i++) {
            const f = families[i];
            if (!f || !f.family) continue;

            const nameLow = String(f.family).toLowerCase();
            const fndLow = f.foundry ? String(f.foundry).toLowerCase() : "";
            const catList = Array.isArray(f.categories) ? f.categories.map((c) => String(c).toLowerCase()) : [];
            const catStr = catList.join(" ");
            const arList = Array.isArray(f.arStyles) && f.arStyles.length ? f.arStyles : (Array.isArray(f.arabicStyles) ? f.arabicStyles : []);
            const arStr = arList.map((a) => String(a).toLowerCase()).join(" ");
            const tagStr = Array.isArray(f.tags) ? f.tags.join(" ").toLowerCase() : "";

            let score = 0;
            let matchedAll = true;

            for (let t = 0; t < tLen; t++) {
                const tok = tokens[t];
                const isStyleTok = STYLE_KEYWORD_SET.has(tok);
                let hit = 0;

                // Category/Arabic-style exact match (e.g. "serif", "kufi", "naskh", "monospace")
                const exactCat = catList.some((c) => c === tok || (tok === "serif" && c === "serif") || (tok === "sans" && c === "sans serif") || (tok === "slab" && c === "slab serif") || (tok === "mono" && c === "monospace"));
                const exactAr = arList.some((a) => String(a).toLowerCase() === tok || String(a).toLowerCase().includes(tok));
                const arScriptMatch = tok === "arabic" && Boolean(f.supports_arabic || f.script === "AR" || f.script === "AR/EN");

                if (nameLow === tok) hit = 160;
                else if (nameLow.startsWith(tok + " ") || nameLow.startsWith(tok + "-")) hit = 110;
                else if (nameLow.includes(" " + tok + " ") || nameLow.endsWith(" " + tok)) hit = 90;
                else if (!isStyleTok && nameLow.startsWith(tok)) hit = 85;
                else if (!isStyleTok && nameLow.includes(" " + tok)) hit = 65;
                else if (exactCat || exactAr || arScriptMatch) hit = isPureStyleQuery ? 95 : 55;
                else if (nameLow.startsWith(tok)) hit = 42;
                else if (nameLow.includes(" " + tok)) hit = 38;
                else if (nameLow.includes(tok)) hit = isStyleTok ? 18 : 36;
                else if (fndLow && fndLow.includes(tok)) hit = 26;
                else if (arStr && arStr.includes(tok)) hit = 28;
                else if (catStr && catStr.includes(tok)) hit = 22;
                else if (tagStr && tagStr.includes(tok)) hit = 14;

                if (hit === 0) {
                    matchedAll = false;
                    break;
                }
                score += hit;
                // Bonus if BOTH name AND style match (e.g. "Noto Kufi Arabic" for "kufi")
                if ((exactCat || exactAr) && nameLow.includes(tok) && hit < 160) {
                    score += 32;
                }
            }
            if (!matchedAll) continue;

            // Exact & whole-word prefix bonuses (don't let obscure "Serif 420" beat canonical Serif fonts on pure style search)
            if (nameLow === q) score += 260;
            else if (!isPureStyleQuery && (nameLow.startsWith(q + " ") || nameLow.startsWith(q + "-"))) score += 130;
            else if (!isPureStyleQuery && nameLow.startsWith(q)) score += 95;
            else if (!isPureStyleQuery && nameLow.includes(" " + q)) score += 55;

            // Active status & popularity/Arabic-score tie-breakers (ensures canonical fonts beat obscure clones)
            if (isFontActive(f)) score += 32;
            const pop = Number(f.popularity?.score || f.popScore || 0);
            const arPop = Number(f.popularity?.arabicScore || f.arabicScore || 0);
            const bestPop = Math.max(pop, arPop);
            if (bestPop > 0) score += Math.min(75, bestPop * 0.75);

            // Demote noisy scraped/repackaged titles unless user explicitly queried those tokens
            const isJunkRepack =
                /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|typeface\s+cyrillic|bundle|megapack|superpack)\b/i.test(nameLow) ||
                /\(\s*\d+x?\s*(?:otf|ttf|woff2?|fonts?)\s*\)/i.test(nameLow) ||
                (/\b\d+\.\d+\b/.test(nameLow) && /\b(font|free|cyrillic)\b/i.test(nameLow)) ||
                /\s+free$/i.test(nameLow);
            if (isJunkRepack && !/\b(cyrillic|free|bundle)\b/.test(q)) {
                score -= 140;
            }

            if (top.length < limit || score > minScore) {
                top.push({ f, score });
                if (top.length > limit * 2) {
                    top.sort((a, b) => b.score - a.score);
                    top.length = limit;
                    minScore = top[top.length - 1].score;
                } else if (top.length === limit) {
                    top.sort((a, b) => b.score - a.score);
                    minScore = top[top.length - 1].score;
                }
            }
        }

        top.sort((a, b) => b.score - a.score);
        return top.slice(0, limit).map((x) => x.f);
    }

    function searchFoundries(q, limit = 5) {
        if (q.length < 2) return [];
        const list = getFoundryList();
        const pref = [];
        const sub = [];
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (item.key.startsWith(q)) pref.push(item);
            else if (item.key.includes(q)) sub.push(item);
            if (pref.length >= limit) break;
        }
        return [...pref, ...sub].slice(0, limit);
    }

    function makeFontItem(fam) {
        const badges = [];
        if (fam.supports_arabic) badges.push("AR");
        if (fam.isVariable) badges.push("VAR");
        if (isFontActive(fam)) badges.push("ACTIVE");
        if (isFontPinned(fam)) badges.push("PINNED");
        return {
            id: `font-${fam.id}`,
            type: "font",
            family: fam,
            familyId: fam.id,
            title: fam.family,
            sub: fam.foundry || "Independent",
            badges,
            run: () => {
                saveRecent({ id: `font-${fam.id}`, type: "font", title: fam.family, sub: fam.foundry || "Independent", familyId: fam.id });
                ctx?.openFamilyPage?.(fam);
            },
            pin: () => window.KhototiFeatures?.comparePair?.togglePin?.(fam),
        };
    }

    function buildRecentItems() {
        const raw = loadRecents();
        if (!raw.length) return [];
        const actionMap = new Map(buildQuickActions().map((a) => [a.id, a]));
        const out = [];
        for (const r of raw) {
            if (!r || !r.id) continue;
            if (r.type === "font" && r.familyId) {
                const fam = findFamilyById(r.familyId);
                if (fam) out.push(makeFontItem(fam));
            } else if (r.type === "collection" && r.collectionId) {
                out.push({
                    id: r.id,
                    type: "collection",
                    collectionId: r.collectionId,
                    title: r.title,
                    sub: r.sub || "Project collection",
                    badges: ["Recent"],
                    run: () => {
                        saveRecent(r);
                        window.KhototiFeatures?.collections?.openManager?.(r.collectionId);
                    },
                });
            } else if (r.type === "foundry" && r.foundryName) {
                out.push({
                    id: r.id,
                    type: "foundry",
                    foundryName: r.foundryName,
                    title: r.title,
                    sub: "Foundry catalog",
                    badges: ["Recent"],
                    run: () => {
                        saveRecent(r);
                        ctx?.navigate?.("foundry", { foundry: r.foundryName });
                    },
                });
            } else if (r.actionId && actionMap.has(r.actionId)) {
                const a = actionMap.get(r.actionId);
                out.push({ ...a, badges: ["Recent"] });
            }
        }
        return out.slice(0, MAX_RECENTS);
    }

    function computeResults(rawQuery) {
        const q = String(rawQuery || "").trim().toLowerCase();
        const groups = [];

        // 0. Recents when query is empty
        if (!q) {
            const recents = buildRecentItems();
            if (recents.length) {
                groups.push({ label: "Recent", items: recents });
            }
        }

        // 1. Fonts first when searching (multi-token across entire 70k catalog)
        if (q.length >= 1) {
            const fontHits = searchFonts(q, 14).map(makeFontItem);
            if (fontHits.length) {
                groups.push({ label: "Fonts", items: fontHits });
            }
        }

        // 2. Quick Actions
        const actions = buildQuickActions().filter((a) => {
            if (!q) return true;
            return a.title.toLowerCase().includes(q) || a.sub.toLowerCase().includes(q) || a.keywords.includes(q);
        });
        if (actions.length) {
            groups.push({
                label: "Quick Actions",
                items: actions.map((a) => ({
                    ...a,
                    run: () => {
                        saveRecent({ id: a.id, type: "action", actionId: a.id, title: a.title, sub: a.sub });
                        a.run();
                    },
                })),
            });
        }

        // 3. Project Collections
        const cols = Array.isArray(ctx?.state?.collections) ? ctx.state.collections : [];
        const matchedCols = cols
            .filter((c) => {
                if (!c || !c.name) return false;
                if (!q) return true;
                return c.name.toLowerCase().includes(q) || String(c.description || "").toLowerCase().includes(q);
            })
            .slice(0, q ? 6 : 4)
            .map((c) => ({
                id: `col-${c.id}`,
                type: "collection",
                collectionId: c.id,
                title: c.name,
                sub: c.description || "Project collection",
                badges: [`${(c.familyIds || []).length} fonts`],
                run: () => {
                    saveRecent({ id: `col-${c.id}`, type: "collection", collectionId: c.id, title: c.name, sub: c.description || "Project collection" });
                    window.KhototiFeatures?.collections?.openManager?.(c.id);
                },
            }));
        if (matchedCols.length) {
            groups.push({ label: "Project Collections", items: matchedCols });
        }

        // 4. Foundries (query >= 2 chars)
        if (q.length >= 2) {
            const foundryHits = searchFoundries(q, 5).map((fn) => ({
                id: `foundry-${fn.key}`,
                type: "foundry",
                foundryName: fn.name,
                title: fn.name,
                sub: "Foundry catalog",
                badges: [`${fn.count} fonts`],
                run: () => {
                    saveRecent({ id: `foundry-${fn.key}`, type: "foundry", foundryName: fn.name, title: fn.name, sub: "Foundry catalog" });
                    ctx?.navigate?.("foundry", { foundry: fn.name });
                },
            }));
            if (foundryHits.length) {
                groups.push({ label: "Foundries", items: foundryHits });
            }
        }

        return groups;
    }

    function syncRowPinnedBadge(idx) {
        if (!listEl) return;
        const item = flatItems[idx];
        if (!item || item.type !== "font" || !item.family) return;
        const rowEl = listEl.querySelector(`.kf-cmdk-row-wrap[data-idx="${idx}"]`);
        if (!rowEl) return;
        const meta = rowEl.querySelector(".kf-cmdk-item-meta");
        if (!meta) return;

        const pinned = isFontPinned(item.family);
        let badge = meta.querySelector(".kf-badge-pinned");
        if (pinned && !badge) {
            badge = document.createElement("span");
            badge.className = "kf-badge kf-badge-pinned";
            badge.textContent = "PINNED";
            meta.insertBefore(badge, meta.firstChild);
        } else if (!pinned && badge) {
            badge.remove();
        }
        const cmpBtn = rowEl.querySelector('[data-qact="compare"]');
        if (cmpBtn) cmpBtn.textContent = pinned ? "Unpin" : "Compare";
    }

    function executeItem(item, shiftKey = false, idx = activeIdx) {
        if (!item) return;
        if (shiftKey && item.type === "font" && item.pin) {
            item.pin();
            syncRowPinnedBadge(idx);
            updatePreviewFooter();
            return;
        }
        close();
        try {
            item.run?.();
        } catch {}
    }

    function updatePreviewFooter() {
        if (!previewEl) return;
        const item = flatItems[activeIdx];
        if (!item || item.type !== "font" || !item.family) {
            previewEl.classList.add("hidden");
            previewEl.innerHTML = "";
            return;
        }
        const fam = item.family;
        previewEl.classList.remove("hidden");
        previewEl.innerHTML = "";

        const spec = document.createElement("div");
        spec.className = "kf-cmdk-preview-spec";
        let cssName = "";
        try {
            cssName = formatFontFamilyCss(ctx?.ensureFontLoaded?.(fam));
        } catch {}
        if (cssName) spec.style.fontFamily = cssName;

        const supportsAr = Boolean(fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN");
        const sample = supportsAr
            ? "تصميم عربي معاصر — أبجد هوز حطي كلمن"
            : "The quick brown fox jumps over the lazy dog";
        spec.dir = supportsAr ? "rtl" : "ltr";
        spec.textContent = sample;

        const meta = document.createElement("div");
        meta.className = "kf-cmdk-preview-meta";
        const mTop = document.createElement("strong");
        mTop.textContent = isFontPinned(fam) ? `${fam.family} · PINNED` : fam.family;
        const count = (Array.isArray(fam.faces) && fam.faces.length) || fam.stylesCount || 1;
        const arStyleList = Array.isArray(fam.arStyles) && fam.arStyles.length ? fam.arStyles : (Array.isArray(fam.arabicStyles) ? fam.arabicStyles : []);
        const AR_LABELS = {
            "modern-sans": "Modern Sans", kufi: "Kufi", naskh: "Naskh", "display-arabic": "Display Arabic",
            thuluth: "Thuluth", diwani: "Diwani", ruqah: "Ruq'ah", freehand: "Freehand", nastaliq: "Nastaliq", maghribi: "Maghribi",
        };
        const cls = (supportsAr && arStyleList.length)
            ? (AR_LABELS[arStyleList[0]] || arStyleList[0])
            : (Array.isArray(fam.categories) && fam.categories.length ? fam.categories[0] : (fam.foundry || "Catalog"));
        const mSub = document.createElement("span");
        mSub.textContent = `${cls} · ${count} ${count === 1 ? "style" : "styles"}`;
        meta.appendChild(mTop);
        meta.appendChild(mSub);

        previewEl.appendChild(spec);
        previewEl.appendChild(meta);
    }

    function updateActiveHighlight() {
        if (!listEl) return;
        const rows = listEl.querySelectorAll(".kf-cmdk-row-wrap");
        rows.forEach((row, idx) => {
            const on = idx === activeIdx;
            row.classList.toggle("active", on);
            if (on) row.scrollIntoView({ block: "nearest" });
        });
        updatePreviewFooter();
    }

    function renderList() {
        if (!listEl || !inputEl) return;
        const groups = computeResults(inputEl.value);
        listEl.innerHTML = "";
        flatItems = [];

        if (!groups.length) {
            const em = document.createElement("div");
            em.className = "kf-empty";
            em.style.margin = "8px";
            em.textContent = "No matching commands, projects, fonts, or foundries.";
            listEl.appendChild(em);
            activeIdx = 0;
            updatePreviewFooter();
            return;
        }

        for (const grp of groups) {
            const gl = document.createElement("div");
            gl.className = "kf-cmdk-group-lbl";
            gl.textContent = grp.label;
            listEl.appendChild(gl);

            for (const item of grp.items) {
                const idx = flatItems.length;
                flatItems.push(item);

                const row = document.createElement("div");
                row.className = "kf-cmdk-row-wrap";
                row.dataset.idx = String(idx);
                row.setAttribute("role", "option");

                const main = document.createElement("div");
                main.className = "kf-cmdk-item-main";
                main.style.flex = "1";
                const t = document.createElement("div");
                t.className = "kf-cmdk-item-title";
                t.textContent = item.title;
                const s = document.createElement("div");
                s.className = "kf-cmdk-item-sub";
                s.textContent = item.sub || "";
                main.appendChild(t);
                if (item.sub) main.appendChild(s);

                const right = document.createElement("div");
                right.style.display = "flex";
                right.style.alignItems = "center";
                right.style.gap = "6px";
                right.style.flexShrink = "0";

                const meta = document.createElement("div");
                meta.className = "kf-cmdk-item-meta";
                if (Array.isArray(item.badges)) {
                    for (const b of item.badges) {
                        const sp = document.createElement("span");
                        sp.className = "kf-badge" + (b === "ACTIVE" ? " kf-badge-ok" : b === "PINNED" ? " kf-badge-pinned" : "");
                        sp.textContent = b;
                        meta.appendChild(sp);
                    }
                }
                right.appendChild(meta);

                if (item.type === "font" && item.family) {
                    const fam = item.family;
                    const qActs = document.createElement("div");
                    qActs.className = "kf-cmdk-quick-acts";

                    const makeQBtn = (label, act, cls, fn) => {
                        const qb = document.createElement("button");
                        qb.type = "button";
                        qb.className = "kf-cmdk-qbtn" + (cls ? " " + cls : "");
                        qb.dataset.qact = act;
                        qb.textContent = label;
                        qb.addEventListener("click", (e) => {
                            e.stopPropagation();
                            fn();
                        });
                        return qb;
                    };

                    qActs.appendChild(makeQBtn("Open", "open", "", () => executeItem(item, false, idx)));
                    qActs.appendChild(makeQBtn(isFontPinned(fam) ? "Unpin" : "Compare", "compare", "", () => {
                        window.KhototiFeatures?.comparePair?.togglePin?.(fam);
                        syncRowPinnedBadge(idx);
                        updatePreviewFooter();
                    }));
                    qActs.appendChild(makeQBtn("Pair", "pair", "", () => {
                        saveRecent({ id: `font-${fam.id}`, type: "font", title: fam.family, sub: fam.foundry || "Independent", familyId: fam.id });
                        close();
                        window.KhototiFeatures?.comparePair?.openPairingsFor?.(fam);
                    }));
                    qActs.appendChild(makeQBtn(isFontActive(fam) ? "Active ✓" : "Activate", "activate", "kf-cmdk-qbtn-primary", async () => {
                        if (!ctx?.activateFamily) return;
                        const ok = await ctx.activateFamily(fam);
                        if (ok) {
                            ctx?.toast?.(`Activated ${fam.family} in Adobe`);
                            renderList();
                        }
                    }));

                    right.appendChild(qActs);
                }

                row.appendChild(main);
                row.appendChild(right);

                row.addEventListener("mouseenter", () => {
                    if (ignoreHoverUntilMove) return;
                    if (activeIdx !== idx) {
                        activeIdx = idx;
                        updateActiveHighlight();
                    }
                });
                row.addEventListener("click", (e) => {
                    executeItem(item, e.shiftKey, idx);
                });

                listEl.appendChild(row);
            }
        }

        activeIdx = Math.min(activeIdx, Math.max(0, flatItems.length - 1));
        updateActiveHighlight();
    }

    function ensurePalette() {
        if (backdropEl) return backdropEl;

        backdropEl = document.createElement("div");
        backdropEl.id = "kf-cmdk-backdrop";
        backdropEl.className = "kf-cmdk-backdrop hidden";
        backdropEl.setAttribute("role", "dialog");
        backdropEl.setAttribute("aria-modal", "true");
        backdropEl.setAttribute("aria-label", "Command Palette");

        let downOnBackdrop = false;
        backdropEl.addEventListener("mousedown", (e) => {
            downOnBackdrop = e.target === backdropEl;
        });
        backdropEl.addEventListener("click", (e) => {
            if (downOnBackdrop && e.target === backdropEl) close();
            downOnBackdrop = false;
        });

        const box = document.createElement("div");
        box.className = "kf-cmdk-box";

        // Input row
        const inpWrap = document.createElement("div");
        inpWrap.className = "kf-cmdk-input-wrap";

        const svgNS = "http://www.w3.org/2000/svg";
        const ico = document.createElementNS(svgNS, "svg");
        ico.setAttribute("width", "16");
        ico.setAttribute("height", "16");
        ico.setAttribute("viewBox", "0 0 20 20");
        ico.setAttribute("fill", "none");
        ico.setAttribute("stroke", "currentColor");
        ico.setAttribute("stroke-width", "1.8");
        ico.setAttribute("stroke-linecap", "round");
        const c = document.createElementNS(svgNS, "circle");
        c.setAttribute("cx", "9");
        c.setAttribute("cy", "9");
        c.setAttribute("r", "6");
        const p = document.createElementNS(svgNS, "path");
        p.setAttribute("d", "M13.5 13.5L18 18");
        ico.appendChild(c);
        ico.appendChild(p);

        inputEl = document.createElement("input");
        inputEl.type = "text";
        inputEl.className = "kf-cmdk-input";
        inputEl.placeholder = "Search all fonts, foundries, styles, projects, or commands…";
        inputEl.spellcheck = false;
        inputEl.autocomplete = "off";

        const escBadge = document.createElement("span");
        escBadge.className = "kf-kbd";
        escBadge.textContent = "Esc";

        inpWrap.appendChild(ico);
        inpWrap.appendChild(inputEl);
        inpWrap.appendChild(escBadge);
        box.appendChild(inpWrap);

        // Results list
        listEl = document.createElement("div");
        listEl.className = "kf-cmdk-list";
        listEl.setAttribute("role", "listbox");
        box.appendChild(listEl);

        // Live Mini Specimen Preview footer strip
        previewEl = document.createElement("div");
        previewEl.className = "kf-cmdk-preview hidden";
        box.appendChild(previewEl);

        // Footer keyboard hints
        const foot = document.createElement("div");
        foot.className = "kf-cmdk-foot";

        const hints = document.createElement("div");
        hints.className = "kf-cmdk-hints";
        const makeHint = (key, text) => {
            const pair = document.createElement("span");
            pair.className = "kf-cmdk-hint-pair";
            const k = document.createElement("span");
            k.className = "kf-kbd";
            k.textContent = key;
            const t = document.createElement("span");
            t.textContent = text;
            pair.appendChild(k);
            pair.appendChild(t);
            return pair;
        };
        hints.appendChild(makeHint("↑↓", "Navigate"));
        hints.appendChild(makeHint("↵", "Open"));
        hints.appendChild(makeHint("⇧↵", "Pin"));

        const totalLbl = document.createElement("span");
        totalLbl.id = "kf-cmdk-total";
        totalLbl.className = "kf-num";
        totalLbl.textContent = "";

        foot.appendChild(hints);
        foot.appendChild(totalLbl);
        box.appendChild(foot);

        backdropEl.appendChild(box);
        document.body.appendChild(backdropEl);

        inputEl.addEventListener("input", () => {
            ignoreHoverUntilMove = true;
            activeIdx = 0;
            renderList();
        });

        listEl.addEventListener("mousemove", (e) => {
            if (lastMouseX < 0 || Math.abs(e.clientX - lastMouseX) + Math.abs(e.clientY - lastMouseY) >= 3) {
                lastMouseX = e.clientX;
                lastMouseY = e.clientY;
                ignoreHoverUntilMove = false;
            }
        });

        inputEl.addEventListener("keydown", (e) => {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                ignoreHoverUntilMove = true;
                if (flatItems.length) {
                    activeIdx = (activeIdx + 1) % flatItems.length;
                    updateActiveHighlight();
                }
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                ignoreHoverUntilMove = true;
                if (flatItems.length) {
                    activeIdx = (activeIdx - 1 + flatItems.length) % flatItems.length;
                    updateActiveHighlight();
                }
            } else if (e.key === "Enter") {
                e.preventDefault();
                executeItem(flatItems[activeIdx], e.shiftKey, activeIdx);
            } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && backdropEl && !backdropEl.classList.contains("hidden")) {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        }, true);

        return backdropEl;
    }

    function open() {
        ensurePalette();
        backdropEl.classList.remove("hidden");
        const count = Array.isArray(ctx?.state?.families) ? ctx.state.families.length : 0;
        const tot = backdropEl.querySelector("#kf-cmdk-total");
        if (tot) tot.textContent = count ? `${count.toLocaleString()} fonts` : "";
        inputEl.value = "";
        ignoreHoverUntilMove = true;
        activeIdx = 0;
        renderList();
        requestAnimationFrame(() => {
            inputEl?.focus();
        });
    }

    function close() {
        if (!backdropEl) return;
        backdropEl.classList.add("hidden");
    }

    function toggle() {
        if (backdropEl && !backdropEl.classList.contains("hidden")) close();
        else open();
    }

    function bindGlobalShortcut() {
        if (keyBound) return;
        keyBound = true;
        document.addEventListener("keydown", (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key || "").toLowerCase() === "k") {
                e.preventDefault();
                toggle();
            }
        });
    }

    function init(sharedCtx) {
        ctx = sharedCtx || {};
        bindGlobalShortcut();
    }

    window.KhototiFeatures = window.KhototiFeatures || {};
    window.KhototiFeatures.commandPalette = {
        init,
        open,
        close,
        toggle,
    };
})();
