(() => {
    "use strict";

    const STORAGE_KEY = "kf_compare_pins";
    const MAX_PINS = 4;
    const WATERFALL_SIZES = [72, 56, 42, 32, 24, 18, 14, 12];

    const PRESETS = [
        { id: "latin", label: "Latin", text: "The quick brown fox jumps over the lazy dog — 0123456789" },
        { id: "arabic", label: "Arabic", text: "تصميم عربي معاصر — خطوطي" },
        { id: "bilingual", label: "Bilingual", text: "Khototi تصميم حديث 2026" },
    ];

    let ctx = null;
    let pinnedIds = [];
    const famCache = new Map();

    // DOM handles
    let trayEl = null;
    let backdropEl = null;
    let activeTab = "compare";
    let focusFamForPairings = null;

    // Active searchable picker popover cleanup
    let activePickerEl = null;
    let activePickerCleanup = null;

    // Compare tab state
    const cmpState = {
        text: PRESETS[0].text,
        size: 44,
        lineHeight: 1.25,
        tracking: 0,
        surface: "auto", // "auto" | "light" | "dark"
        guides: false,
        layout: "grid", // "grid" | "stacked" | "overlay" | "waterfall"
        overlayA: "",
        overlayB: "",
        overlayOpacity: 0.72,
        overlayBaseline: true,
    };

    // Pairing playground state
    const playState = {
        headingId: "",
        bodyId: "",
        arabicId: "",
        locked: { heading: false, body: false, arabic: false },
        contrast: 50,
        mockup: "editorial", // "editorial" | "bilingual" | "poster" | "ui"
        surface: "auto", // "auto" | "paper" | "newsprint" | "charcoal"
        headlineText: "Editorial Typography in Motion",
        arabicText: "تصميم عربي معاصر يجمع بين الوضوح والهوية",
        arabicBodyText: "يتوازن الإيقاع البصري بين الخط اللاتيني والعربي عندما تتقارب نسب الارتفاع وكثافة السكتة ووضوح القراءة عبر مختلف المقاسات.",
        bodyText: "Thoughtful typographic pairing creates hierarchy without noise. By matching x-height, stroke modulation, and optical rhythm across Latin and Arabic scripts, layouts stay legible at every scale.",
    };

    // Harmonic pairings state
    const pairState = {
        sourceId: "",
        mode: "bilingual", // "bilingual" | "contrast" | "similar"
        loading: false,
        error: "",
        items: [],
        reqToken: 0,
    };

    function hasArabic(str) {
        return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(String(str || ""));
    }

    function detectDir(str, fallback = "ltr") {
        const s = String(str || "").trim();
        if (!s) return fallback;
        return hasArabic(s) ? "rtl" : "ltr";
    }

    function formatFontFamilyCss(name) {
        if (!name) return "";
        const s = String(name).trim();
        if (!s) return "";
        if (s.includes(",") || s.startsWith('"') || s.startsWith("'")) return s;
        return `"${s}", sans-serif`;
    }

    function isArabicFont(fam) {
        return Boolean(fam && (fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN"));
    }

    function loadSavedPins() {
        try {
            const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
            if (Array.isArray(raw)) {
                pinnedIds = raw.map((x) => String(x)).filter(Boolean).slice(0, MAX_PINS);
            }
        } catch {
            pinnedIds = [];
        }
    }

    function savePins() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(pinnedIds.slice(0, MAX_PINS)));
        } catch {}
    }

    function getAllCatalogFamilies() {
        const st = ctx?.state;
        if (!st) return [];
        if (Array.isArray(st.families) && st.families.length) return st.families;
        if (st.v8ById && st.v8ById.size) return [...st.v8ById.values()];
        return [...famCache.values()];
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
                const hit = st.families.find((f) => f && (f.id === sid || f.canonicalId === sid || f.localVaultId === sid));
                if (hit) return hit;
            }
        }
        return famCache.get(sid) || null;
    }

    function getPinned() {
        const out = [];
        const seen = new Set();
        for (const id of pinnedIds) {
            if (seen.has(id)) continue;
            seen.add(id);
            const fam = findFamilyById(id);
            if (fam) {
                famCache.set(String(fam.id), fam);
                out.push(fam);
            }
        }
        return out;
    }

    function isPinned(famId) {
        if (!famId) return false;
        return pinnedIds.includes(String(famId));
    }

    function notifyPinsChanged() {
        renderTray();
        try {
            window.dispatchEvent(new CustomEvent("kf:pins-changed", { detail: { pinnedIds: pinnedIds.slice() } }));
        } catch {}
    }

    function togglePin(fam) {
        if (!fam || !fam.id) return false;
        const id = String(fam.id);
        famCache.set(id, fam);
        const idx = pinnedIds.indexOf(id);
        if (idx >= 0) {
            pinnedIds.splice(idx, 1);
            savePins();
            notifyPinsChanged();
            if (backdropEl && !backdropEl.classList.contains("hidden") && activeTab === "compare") renderModalBody();
            return false;
        }
        if (pinnedIds.length >= MAX_PINS) {
            ctx?.toast?.(`Compare tray holds up to ${MAX_PINS} fonts — remove one first.`);
            return false;
        }
        pinnedIds.push(id);
        savePins();
        notifyPinsChanged();
        ctx?.toast?.(`Pinned ${fam.family || "font"} to Compare`);
        if (backdropEl && !backdropEl.classList.contains("hidden") && activeTab === "compare") renderModalBody();
        return true;
    }

    function clearPins() {
        pinnedIds = [];
        savePins();
        notifyPinsChanged();
        if (backdropEl && !backdropEl.classList.contains("hidden") && activeTab === "compare") renderModalBody();
    }

    function refreshTray() {
        renderTray();
        if (backdropEl && !backdropEl.classList.contains("hidden") && activeTab === "compare") {
            renderModalBody();
        }
    }

    function ensureFontCss(fam) {
        if (!fam) return "";
        try {
            const name = ctx?.ensureFontLoaded?.(fam);
            return formatFontFamilyCss(name);
        } catch {
            return "";
        }
    }

    function specimenTextForFont(fam, rawText) {
        const supportsAr = isArabicFont(fam);
        const arOnly = Boolean(fam && (fam.script === "AR" || (fam.supports_arabic && fam.script !== "AR/EN")));
        const txt = String(rawText || "");
        const txtHasAr = hasArabic(txt);
        if (!txt.trim()) {
            return supportsAr
                ? { text: "تصميم عربي معاصر — خطوطي", dir: "rtl" }
                : { text: "The quick brown fox jumps over the lazy dog", dir: "ltr" };
        }
        if (txtHasAr && !supportsAr) {
            return { text: "The quick brown fox jumps over the lazy dog", dir: "ltr" };
        }
        if (!txtHasAr && arOnly) {
            return { text: "تصميم عربي معاصر — خطوطي", dir: "rtl" };
        }
        return { text: txt, dir: txtHasAr ? "rtl" : "ltr" };
    }

    // ==================== SEARCHABLE 70K FONT PICKER POPOVER ====================
    function closeFontPicker() {
        if (activePickerEl) {
            activePickerEl.remove();
            activePickerEl = null;
        }
        if (activePickerCleanup) {
            activePickerCleanup();
            activePickerCleanup = null;
        }
    }

    function getFontPopularityRank(f, arabicMode = false) {
        if (!f) return 0;
        const pop = Number(f.popularity?.score || f.popScore || 0);
        const feat = Number(f.popularity?.featuredScore || f.featuredScore || pop || 0);
        if (arabicMode) {
            const arScore = Number(f.popularity?.arabicFeaturedScore || f.arabicFeaturedScore || f.popularity?.arabicScore || f.arabicScore || 0);
            const hasStyles = Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0 ? 12 : 0;
            return arScore * 2 + feat * 0.35 + hasStyles;
        }
        return feat * 1.5 + pop * 0.5 + (f.isVariable ? 4 : 0);
    }

    function searchCatalog(query, opts = {}) {
        const { arabicOnly = false, limit = 60 } = opts;
        const all = getAllCatalogFamilies();
        const q = String(query || "").trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        if (!tokens.length) {
            const top = [];
            let totalCount = 0;
            for (let i = 0; i < all.length; i++) {
                const f = all[i];
                if (!f || !f.family) continue;
                if (arabicOnly && !isArabicFont(f)) continue;
                totalCount++;
                const r = getFontPopularityRank(f, arabicOnly);
                if (top.length < limit * 2 || r > (top[top.length - 1]?.r ?? -1)) {
                    top.push({ f, r });
                    if (top.length > limit * 3) {
                        top.sort((a, b) => b.r - a.r);
                        top.length = limit;
                    }
                }
            }
            top.sort((a, b) => b.r - a.r);
            return { items: top.slice(0, limit).map((x) => x.f), total: totalCount };
        }

        const STYLE_KW = new Set(["serif", "sans", "slab", "script", "monospace", "mono", "handwritten", "blackletter", "display", "kufi", "naskh", "thuluth", "diwani", "ruqah", "nastaliq", "arabic"]);
        const isPureStyle = tokens.length === 1 && STYLE_KW.has(q);
        const scored = [];
        for (let i = 0; i < all.length; i++) {
            const f = all[i];
            if (!f || !f.family) continue;
            if (arabicOnly && !isArabicFont(f)) continue;
            const nameLow = String(f.family).toLowerCase();
            const fndLow = String(f.foundry || "").toLowerCase();
            const catList = Array.isArray(f.categories) ? f.categories.map((c) => String(c).toLowerCase()) : [];
            const catLow = catList.join(" ");
            const arList = Array.isArray(f.arStyles) && f.arStyles.length ? f.arStyles : (Array.isArray(f.arabicStyles) ? f.arabicStyles : []);
            const arLow = arList.map((a) => String(a).toLowerCase()).join(" ");
            const hay = `${nameLow} ${fndLow} ${catLow} ${arLow}`;

            let score = 0;
            let ok = true;
            for (let t = 0; t < tokens.length; t++) {
                const tok = tokens[t];
                const isStyleTok = STYLE_KW.has(tok);
                const exactCat = catList.some((c) => c === tok || (tok === "sans" && c === "sans serif") || (tok === "slab" && c === "slab serif") || (tok === "mono" && c === "monospace"));
                const exactAr = arList.some((a) => String(a).toLowerCase().includes(tok));
                const arMatch = tok === "arabic" && isArabicFont(f);
                if (!hay.includes(tok) && !exactCat && !exactAr && !arMatch) {
                    ok = false;
                    break;
                }
                if (nameLow === tok) score += 160;
                else if (nameLow.startsWith(tok + " ") || nameLow.startsWith(tok + "-")) score += 110;
                else if (!isStyleTok && nameLow.startsWith(tok)) score += 85;
                else if (exactCat || exactAr || arMatch) score += isPureStyle ? 95 : 55;
                else if (nameLow.includes(" " + tok)) score += 45;
                else if (nameLow.includes(tok)) score += isStyleTok ? 18 : 30;
                else if (fndLow.includes(tok)) score += 20;
                else score += 10;
                if ((exactCat || exactAr) && nameLow.includes(tok)) score += 28;
            }
            if (!ok) continue;
            if (q && nameLow === q) score += 220;
            else if (q && !isPureStyle && nameLow.startsWith(q)) score += 95;
            const pop = Math.max(Number(f.popularity?.score || f.popScore || 0), Number(f.popularity?.arabicScore || f.arabicScore || 0));
            if (pop > 0) score += Math.min(75, pop * 0.75);
            const isJunkRepack =
                /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|typeface\s+cyrillic|bundle|megapack|superpack)\b/i.test(nameLow) ||
                /\(\s*\d+x?\s*(?:otf|ttf|woff2?|fonts?)\s*\)/i.test(nameLow) ||
                /\s+free$/i.test(nameLow);
            if (isJunkRepack && !/\b(cyrillic|free|bundle)\b/.test(q)) score -= 140;
            scored.push({ f, score });
        }
        scored.sort((a, b) => b.score - a.score);
        return {
            items: scored.slice(0, limit).map((s) => s.f),
            total: scored.length,
        };
    }

    function openFontPicker(anchorEl, opts = {}) {
        const { arabicOnly = false, selectedId = "", placeholder = "Search all catalog fonts…", onSelect } = opts;
        closeFontPicker();

        const pop = document.createElement("div");
        pop.className = "kf-pg-picker-popover";
        pop.setAttribute("role", "dialog");
        pop.setAttribute("aria-label", arabicOnly ? "Search Arabic fonts" : "Search catalog fonts");

        const sWrap = document.createElement("div");
        sWrap.className = "kf-pg-picker-search-wrap";
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "kf-pg-picker-input";
        inp.placeholder = arabicOnly ? "Search Arabic fonts…" : placeholder;
        inp.spellcheck = false;
        inp.autocomplete = "off";
        sWrap.appendChild(inp);
        pop.appendChild(sWrap);

        const list = document.createElement("div");
        list.className = "kf-pg-picker-list";
        pop.appendChild(list);

        const foot = document.createElement("div");
        foot.className = "kf-pg-picker-foot";
        pop.appendChild(foot);

        function render(q) {
            list.innerHTML = "";
            const { items, total } = searchCatalog(q, { arabicOnly, limit: 60 });
            if (!items.length) {
                const em = document.createElement("div");
                em.style.padding = "18px 10px";
                em.style.textAlign = "center";
                em.style.fontSize = "12px";
                em.style.color = "var(--ink-muted)";
                em.textContent = arabicOnly ? "No matching Arabic fonts found." : "No matching fonts found.";
                list.appendChild(em);
                foot.textContent = "0 matches";
                return;
            }
            for (const f of items) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "kf-pg-picker-item" + (String(f.id) === String(selectedId) ? " active" : "");

                const left = document.createElement("div");
                left.className = "kf-pg-picker-item-left";
                const title = document.createElement("div");
                title.className = "kf-pg-picker-item-title";
                title.textContent = f.family || f.id;
                const sub = document.createElement("div");
                sub.className = "kf-pg-picker-item-sub";
                sub.textContent = `${f.foundry || "Independent"}${getClassificationText(f) !== "—" ? " · " + getClassificationText(f) : ""}`;
                left.appendChild(title);
                left.appendChild(sub);

                btn.appendChild(left);
                if (isArabicFont(f)) {
                    const b = document.createElement("span");
                    b.className = "kf-badge";
                    b.textContent = "AR";
                    btn.appendChild(b);
                }

                btn.addEventListener("click", () => {
                    famCache.set(String(f.id), f);
                    closeFontPicker();
                    onSelect?.(f);
                });
                list.appendChild(btn);
            }
            const totalCat = getAllCatalogFamilies().length;
            foot.textContent = q.trim()
                ? `Showing ${items.length} of ${total.toLocaleString()} matches`
                : `Showing top ${items.length} of ${totalCat.toLocaleString()}${arabicOnly ? " (Arabic)" : ""} fonts`;
        }

        inp.addEventListener("input", () => render(inp.value));
        inp.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                closeFontPicker();
            }
        });

        document.body.appendChild(pop);
        activePickerEl = pop;
        render("");

        // Position near anchor within viewport
        const rect = anchorEl?.getBoundingClientRect?.() || { left: window.innerWidth / 2 - 155, bottom: 160, top: 160 };
        const pRect = pop.getBoundingClientRect();
        let left = rect.left;
        let top = rect.bottom + 6;
        if (left + pRect.width > window.innerWidth - 12) left = Math.max(12, window.innerWidth - pRect.width - 12);
        if (top + pRect.height > window.innerHeight - 12) top = Math.max(12, rect.top - pRect.height - 6);
        pop.style.left = `${Math.round(Math.max(12, left))}px`;
        pop.style.top = `${Math.round(Math.max(12, top))}px`;

        const onOutside = (e) => {
            if (!activePickerEl) return;
            if (activePickerEl.contains(e.target) || (anchorEl && anchorEl.contains && anchorEl.contains(e.target))) return;
            closeFontPicker();
        };
        const onKey = (e) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                closeFontPicker();
            }
        };
        setTimeout(() => {
            document.addEventListener("mousedown", onOutside, true);
            document.addEventListener("keydown", onKey, true);
            inp.focus();
        }, 0);
        activePickerCleanup = () => {
            document.removeEventListener("mousedown", onOutside, true);
            document.removeEventListener("keydown", onKey, true);
        };
    }

    // ==================== FLOATING COMPARE TRAY ====================
    function ensureTray() {
        if (trayEl) return trayEl;
        trayEl = document.createElement("div");
        trayEl.id = "kf-compare-tray";
        trayEl.className = "kf-compare-tray hidden";
        trayEl.setAttribute("role", "region");
        trayEl.setAttribute("aria-label", "Compare tray");
        document.body.appendChild(trayEl);
        return trayEl;
    }

    function renderTray() {
        const el = ensureTray();
        const pinned = getPinned();
        document.body.classList.toggle("kf-has-compare-tray", pinned.length > 0);
        if (pinned.length === 0) {
            el.classList.add("hidden");
            el.innerHTML = "";
            return;
        }
        el.classList.remove("hidden");
        el.innerHTML = "";

        const lbl = document.createElement("span");
        lbl.className = "kf-tray-label";
        lbl.textContent = `Compare ${pinned.length}/${MAX_PINS}`;
        el.appendChild(lbl);

        const chips = document.createElement("div");
        chips.className = "kf-tray-chips";
        for (const fam of pinned) {
            const chip = document.createElement("span");
            chip.className = "kf-tray-chip";

            const nm = document.createElement("span");
            nm.className = "kf-tray-chip-name";
            nm.textContent = fam.family || fam.id;
            nm.title = fam.family || fam.id;

            const x = document.createElement("button");
            x.type = "button";
            x.className = "kf-tray-chip-x";
            x.setAttribute("aria-label", `Remove ${fam.family || "font"}`);
            x.textContent = "×";
            x.addEventListener("click", (e) => {
                e.stopPropagation();
                togglePin(fam);
            });

            chip.appendChild(nm);
            chip.appendChild(x);
            chips.appendChild(chip);
        }
        el.appendChild(chips);

        const sep = document.createElement("span");
        sep.className = "kf-tray-sep";
        el.appendChild(sep);

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "kf-btn kf-btn-primary kf-btn-sm";
        openBtn.textContent = "Compare Studio";
        openBtn.addEventListener("click", () => openStudio("compare"));
        el.appendChild(openBtn);

        const clrBtn = document.createElement("button");
        clrBtn.type = "button";
        clrBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        clrBtn.textContent = "Clear";
        clrBtn.addEventListener("click", clearPins);
        el.appendChild(clrBtn);
    }

    // ==================== STUDIO MODAL SHELL ====================
    function closeModal() {
        closeFontPicker();
        if (!backdropEl) return;
        backdropEl.classList.add("hidden");
    }

    function ensureModal() {
        if (backdropEl) return backdropEl;
        backdropEl = document.createElement("div");
        backdropEl.id = "kf-compare-modal";
        backdropEl.className = "kf-modal-backdrop hidden";
        backdropEl.setAttribute("role", "dialog");
        backdropEl.setAttribute("aria-modal", "true");
        backdropEl.setAttribute("aria-label", "Comparison & Bilingual Pairing Studio");

        let downOnBackdrop = false;
        backdropEl.addEventListener("mousedown", (e) => {
            downOnBackdrop = e.target === backdropEl;
        });
        backdropEl.addEventListener("click", (e) => {
            if (downOnBackdrop && e.target === backdropEl) closeModal();
            downOnBackdrop = false;
        });

        const modal = document.createElement("div");
        modal.className = "kf-modal";

        // Head
        const head = document.createElement("div");
        head.className = "kf-modal-head";
        const tg = document.createElement("div");
        tg.className = "kf-modal-title-group";
        const h2 = document.createElement("h2");
        h2.className = "kf-modal-title";
        h2.textContent = "Comparison & Pairing Studio";
        const sub = document.createElement("span");
        sub.className = "kf-modal-sub";
        sub.textContent = "Font gauntlet, overlay diff, waterfall & Fontjoy-style bilingual pairing";
        tg.appendChild(h2);
        tg.appendChild(sub);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "kf-modal-close";
        closeBtn.setAttribute("aria-label", "Close studio");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", closeModal);

        head.appendChild(tg);
        head.appendChild(closeBtn);
        modal.appendChild(head);

        // Tabs
        const tabs = document.createElement("div");
        tabs.className = "kf-modal-tabs";
        tabs.setAttribute("role", "tablist");
        const tabDefs = [
            { id: "compare", label: "Compare" },
            { id: "playground", label: "Pairing Playground" },
            { id: "pairings", label: "Harmonic Pairings" },
        ];
        for (const td of tabDefs) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "kf-modal-tab";
            b.dataset.tab = td.id;
            b.setAttribute("role", "tab");
            b.textContent = td.label;
            b.addEventListener("click", () => {
                closeFontPicker();
                activeTab = td.id;
                syncTabs();
                renderModalBody();
            });
            tabs.appendChild(b);
        }
        modal.appendChild(tabs);

        const body = document.createElement("div");
        body.className = "kf-modal-body";
        body.id = "kf-studio-body";
        modal.appendChild(body);

        const foot = document.createElement("div");
        foot.className = "kf-modal-foot";
        foot.id = "kf-studio-foot";
        modal.appendChild(foot);

        backdropEl.appendChild(modal);
        document.body.appendChild(backdropEl);

        document.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || !backdropEl || backdropEl.classList.contains("hidden")) return;
            if (activePickerEl) {
                closeFontPicker();
                return;
            }
            if (document.querySelector("#kf-col-popover:not(.hidden), #kf-cmdk-backdrop:not(.hidden), #kf-crop-modal:not(.hidden), #kf-collections-modal:not(.hidden)")) return;
            closeModal();
        });

        return backdropEl;
    }

    function syncTabs() {
        if (!backdropEl) return;
        backdropEl.querySelectorAll(".kf-modal-tab").forEach((b) => {
            const on = b.dataset.tab === activeTab;
            b.classList.toggle("active", on);
            b.setAttribute("aria-selected", on ? "true" : "false");
        });
    }

    function openStudio(initialTab = "compare", focusFam = null) {
        ensureModal();
        if (focusFam && focusFam.id) {
            famCache.set(String(focusFam.id), focusFam);
            focusFamForPairings = focusFam;
            pairState.sourceId = String(focusFam.id);
        }
        activeTab = ["compare", "playground", "pairings"].includes(initialTab) ? initialTab : "compare";
        backdropEl.classList.remove("hidden");
        syncTabs();
        renderModalBody();
    }

    function openPairingsFor(fam) {
        openStudio("pairings", fam);
    }

    function loadPairing(slots = {}, pinFonts = []) {
        if (Array.isArray(pinFonts) && pinFonts.length) {
            const ids = [];
            for (const f of pinFonts.slice(0, MAX_PINS)) {
                if (!f || !f.id) continue;
                const sid = String(f.id);
                famCache.set(sid, f);
                if (!ids.includes(sid)) ids.push(sid);
            }
            if (ids.length) {
                pinnedIds = ids;
                savePins();
                notifyPinsChanged();
            }
        }
        if (slots.headingId) playState.headingId = String(slots.headingId);
        if (slots.bodyId) playState.bodyId = String(slots.bodyId);
        if (slots.arabicId) playState.arabicId = String(slots.arabicId);
        openStudio("playground");
    }

    // ==================== SPEC MATRIX HELPERS ====================
    function getClassificationText(fam) {
        if (Array.isArray(fam.categories) && fam.categories.length) return fam.categories.slice(0, 2).join(", ");
        if (fam.catSet && fam.catSet.size) return [...fam.catSet].slice(0, 2).join(", ");
        return fam.category || "—";
    }

    function getXHeightRatioValue(fam) {
        const raw = fam?.xHeightRatio ?? fam?.metrics?.xHeightRatio;
        if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw < 1) return raw;
        const alt = fam?.xHeight ?? fam?.xheight ?? fam?.metrics?.xHeight;
        if (typeof alt === "number" && Number.isFinite(alt) && alt > 0 && alt < 1) return alt;
        return null;
    }

    function getXHeightText(fam) {
        const ratio = getXHeightRatioValue(fam);
        if (ratio !== null) return `${Math.round(ratio * 100)}%`;

        const bucket = fam?.xHeight ?? fam?.xheight ?? fam?.metrics?.xHeight;
        if (bucket === 1 || bucket === "1" || bucket === "low") return "Small";
        if (bucket === 2 || bucket === "2" || bucket === "mid") return "Medium";
        if (bucket === 3 || bucket === "3" || bucket === "high") return "Tall";
        if (typeof bucket === "string") {
            const s = bucket.trim();
            if (s && s !== "100%" && s !== "1" && s !== "2" && s !== "3") return s;
        }
        return "—";
    }

    function getXHeightEm(fam) {
        const capEm = 0.72;
        const ratio = getXHeightRatioValue(fam);
        if (ratio !== null) {
            // Catalog xHeightRatio is xHeight/capHeight (~0.65-0.80); scale by capEm so it sits below Cap height
            const em = ratio > 0.62 ? capEm * ratio : ratio;
            return Math.max(0.32, Math.min(0.60, em));
        }
        const bucket = fam?.xHeight ?? fam?.xheight ?? fam?.metrics?.xHeight;
        if (bucket === 1 || bucket === "1" || bucket === "low") return 0.43;
        if (bucket === 3 || bucket === "3" || bucket === "high") return 0.56;
        return 0.50;
    }

    function getContrastText(fam) {
        if (fam.contrastLabel) return fam.contrastLabel;
        if (typeof fam.contrast === "string" && fam.contrast && fam.contrast !== "1" && fam.contrast !== "2" && fam.contrast !== "3") return fam.contrast;
        if (fam.contrast === 1 || fam.contrast === "1") return "Low";
        if (fam.contrast === 2 || fam.contrast === "2") return "Medium";
        if (fam.contrast === 3 || fam.contrast === "3") return "High";
        return "—";
    }

    function getWeightsText(fam) {
        const count = (Array.isArray(fam.faces) && fam.faces.length) || fam.stylesCount || 1;
        const wMin = fam.weightMin || 400;
        const wMax = fam.weightMax || wMin;
        const range = wMin === wMax ? `${wMin}` : `${wMin}–${wMax}`;
        return `${count} (${range})${fam.isVariable ? " · Var" : ""}`;
    }

    function getFeaturesText(fam) {
        const list = Array.isArray(fam.features)
            ? fam.features
            : fam.featSet
                ? [...fam.featSet]
                : [];
        if (!list.length) return "—";
        const shown = list.slice(0, 5).join(", ");
        return list.length > 5 ? `${shown} +${list.length - 5}` : shown;
    }

    // ==================== TAB 1: COMPARE (FONT GAUNTLET 2.0) ====================
    let metricsMeasureCtx = null;
    function measureFontMetricsEm(cssFam, fallbackCapEm = 0.72, fallbackXhEm = 0.50) {
        if (!cssFam) return { capEm: fallbackCapEm, xhEm: fallbackXhEm };
        try {
            if (!metricsMeasureCtx) {
                const cv = document.createElement("canvas");
                cv.width = 200;
                cv.height = 160;
                metricsMeasureCtx = cv.getContext("2d");
            }
            if (!metricsMeasureCtx) return { capEm: fallbackCapEm, xhEm: fallbackXhEm };
            const size = 100;
            metricsMeasureCtx.font = `400 ${size}px ${cssFam}`;
            const mCap = metricsMeasureCtx.measureText("H");
            const mX = metricsMeasureCtx.measureText("x");
            const capAsc = Number(mCap?.actualBoundingBoxAscent);
            const xAsc = Number(mX?.actualBoundingBoxAscent);
            const capEm = Number.isFinite(capAsc) && capAsc > 35 && capAsc < 95 ? capAsc / size : fallbackCapEm;
            let xhEm = Number.isFinite(xAsc) && xAsc > 20 && xAsc < capAsc - 3 ? xAsc / size : fallbackXhEm;
            if (xhEm >= capEm - 0.04) xhEm = Math.max(0.32, capEm * 0.72);
            return { capEm, xhEm };
        } catch {
            return { capEm: fallbackCapEm, xhEm: fallbackXhEm };
        }
    }

    function buildRelMetricGuides(fam, visible, cssFam = "") {
        const anchor = document.createElement("span");
        anchor.className = "kf-metric-anchor";
        anchor.setAttribute("aria-hidden", "true");

        const guides = document.createElement("span");
        guides.className = "kf-metric-guides-rel" + (visible ? "" : " hidden");

        const fallbackXh = getXHeightEm(fam);
        const { capEm, xhEm } = measureFontMetricsEm(cssFam, 0.72, fallbackXh);

        const capLn = document.createElement("span");
        capLn.className = "kf-guide-rel-line kf-guide-rel-cap";
        capLn.style.top = `-${capEm.toFixed(3)}em`;
        const capTag = document.createElement("span");
        capTag.textContent = "Cap";
        capLn.appendChild(capTag);

        const xhLn = document.createElement("span");
        xhLn.className = "kf-guide-rel-line kf-guide-rel-xh";
        xhLn.style.top = `-${xhEm.toFixed(3)}em`;
        const xhTag = document.createElement("span");
        xhTag.textContent = "x-height";
        xhLn.appendChild(xhTag);

        const baseLn = document.createElement("span");
        baseLn.className = "kf-guide-rel-line kf-guide-rel-base";
        baseLn.style.top = "0em";
        const baseTag = document.createElement("span");
        baseTag.textContent = "Baseline";
        baseLn.appendChild(baseTag);

        guides.appendChild(capLn);
        guides.appendChild(xhLn);
        guides.appendChild(baseLn);
        anchor.appendChild(guides);

        // Re-measure once the async @font-face finishes loading so guides snap to exact glyphs
        if (cssFam && document.fonts && typeof document.fonts.ready?.then === "function") {
            const applyMeasured = () => {
                if (!guides.isConnected) return;
                const m = measureFontMetricsEm(cssFam, 0.72, fallbackXh);
                capLn.style.top = `-${m.capEm.toFixed(3)}em`;
                xhLn.style.top = `-${m.xhEm.toFixed(3)}em`;
            };
            document.fonts.ready.then(applyMeasured).catch(() => {});
            setTimeout(applyMeasured, 350);
        }
        return anchor;
    }

    function renderSpecMatrix(body, pinned) {
        const matTitle = document.createElement("h3");
        matTitle.className = "kf-section-label";
        matTitle.textContent = "Specification Matrix";
        body.appendChild(matTitle);

        const twrap = document.createElement("div");
        twrap.className = "kf-spec-table-wrap";
        const table = document.createElement("table");
        table.className = "kf-spec-table";

        const thead = document.createElement("thead");
        const htr = document.createElement("tr");
        ["Family", "Classification", "x-height", "Contrast", "Weights", "Arabic", "OpenType Features"].forEach((col) => {
            const th = document.createElement("th");
            th.textContent = col;
            htr.appendChild(th);
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");
        for (const fam of pinned) {
            const tr = document.createElement("tr");
            const cells = [
                fam.family || fam.id,
                getClassificationText(fam),
                getXHeightText(fam),
                getContrastText(fam),
                getWeightsText(fam),
                isArabicFont(fam) ? (fam.script === "AR/EN" ? "Bilingual (AR/EN)" : "Yes (AR)") : "Latin",
                getFeaturesText(fam),
            ];
            cells.forEach((val) => {
                const td = document.createElement("td");
                td.textContent = val;
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        twrap.appendChild(table);
        body.appendChild(twrap);
    }

    function renderOverlayDiff(stageHost, pinned) {
        stageHost.innerHTML = "";
        if (pinned.length < 2) {
            const em = document.createElement("div");
            em.className = "kf-empty";
            em.textContent = "Pin at least 2 fonts to superimpose them in Overlay Diff mode.";
            stageHost.appendChild(em);
            return;
        }
        if (!cmpState.overlayA || !pinned.some((f) => String(f.id) === cmpState.overlayA)) {
            cmpState.overlayA = String(pinned[0].id);
        }
        if (!cmpState.overlayB || cmpState.overlayB === cmpState.overlayA || !pinned.some((f) => String(f.id) === cmpState.overlayB)) {
            const other = pinned.find((f) => String(f.id) !== cmpState.overlayA) || pinned[1];
            cmpState.overlayB = String(other.id);
        }

        const wrap = document.createElement("div");
        wrap.className = "kf-overlay-wrap";

        const ctrls = document.createElement("div");
        ctrls.className = "kf-overlay-controls";

        const makeFontSel = (dotCls, labelTxt, key) => {
            const g = document.createElement("div");
            g.className = "kf-overlay-legend";
            const dot = document.createElement("span");
            dot.className = `kf-overlay-dot ${dotCls}`;
            const lbl = document.createElement("span");
            lbl.textContent = labelTxt;
            const sel = document.createElement("select");
            sel.className = "kf-select";
            sel.style.height = "26px";
            pinned.forEach((f) => {
                const o = document.createElement("option");
                o.value = String(f.id);
                o.textContent = f.family || f.id;
                sel.appendChild(o);
            });
            sel.value = cmpState[key];
            sel.addEventListener("change", () => {
                cmpState[key] = sel.value;
                renderOverlayDiff(stageHost, pinned);
            });
            g.appendChild(dot);
            g.appendChild(lbl);
            g.appendChild(sel);
            return g;
        };

        ctrls.appendChild(makeFontSel("kf-overlay-dot-a", "Font A", "overlayA"));
        ctrls.appendChild(makeFontSel("kf-overlay-dot-b", "Font B", "overlayB"));

        // Opacity slider
        const opGrp = document.createElement("label");
        opGrp.className = "kf-ctrl-group";
        const opLbl = document.createElement("span");
        opLbl.textContent = "B Opacity";
        const opInp = document.createElement("input");
        opInp.type = "range";
        opInp.min = "0.15";
        opInp.max = "1";
        opInp.step = "0.05";
        opInp.value = String(cmpState.overlayOpacity);
        const opVal = document.createElement("span");
        opVal.className = "kf-ctrl-val";
        opVal.textContent = `${Math.round(cmpState.overlayOpacity * 100)}%`;
        opGrp.appendChild(opLbl);
        opGrp.appendChild(opInp);
        opGrp.appendChild(opVal);
        ctrls.appendChild(opGrp);

        // Baseline-align toggle
        const baseBtn = document.createElement("button");
        baseBtn.type = "button";
        baseBtn.className = "kf-chip" + (cmpState.overlayBaseline ? " active" : "");
        baseBtn.textContent = "Baseline Guide";
        baseBtn.addEventListener("click", () => {
            cmpState.overlayBaseline = !cmpState.overlayBaseline;
            baseBtn.classList.toggle("active", cmpState.overlayBaseline);
            const mirror = stage.querySelector(".kf-overlay-baseline-mirror");
            if (mirror) mirror.classList.toggle("hidden", !cmpState.overlayBaseline);
        });
        ctrls.appendChild(baseBtn);

        wrap.appendChild(ctrls);

        const famA = findFamilyById(cmpState.overlayA) || pinned[0];
        const famB = findFamilyById(cmpState.overlayB) || pinned[1];

        const stage = document.createElement("div");
        stage.className = "kf-overlay-stage" +
            (cmpState.surface === "light" ? " surface-light" : cmpState.surface === "dark" ? " surface-dark" : "");

        const stack = document.createElement("div");
        stack.className = "kf-overlay-stack";

        const txt = cmpState.text || "The quick brown fox";
        const dir = detectDir(txt);
        const cssA = ensureFontCss(famA);
        const cssB = ensureFontCss(famB);
        const fontPx = `${Math.max(24, cmpState.size)}px`;

        // Line-1 true baseline mirror anchored to Font A's exact metrics
        const baseMirror = document.createElement("div");
        baseMirror.className = "kf-overlay-baseline-mirror" + (cmpState.overlayBaseline ? "" : " hidden");
        baseMirror.setAttribute("aria-hidden", "true");
        baseMirror.dir = dir;
        baseMirror.style.fontFamily = cssA;
        baseMirror.style.fontSize = fontPx;
        baseMirror.style.lineHeight = String(cmpState.lineHeight);
        baseMirror.style.letterSpacing = `${cmpState.tracking}em`;
        const baseAnchor = document.createElement("span");
        baseAnchor.className = "kf-overlay-baseline-anchor";
        const baseRule = document.createElement("span");
        baseRule.className = "kf-overlay-baseline-rule";
        baseAnchor.appendChild(baseRule);
        baseMirror.appendChild(baseAnchor);
        const baseMirrorTxt = document.createElement("span");
        baseMirrorTxt.textContent = txt;
        baseMirror.appendChild(baseMirrorTxt);

        const layerA = document.createElement("div");
        layerA.className = "kf-overlay-layer kf-overlay-layer-a";
        layerA.contentEditable = "true";
        layerA.spellcheck = false;
        layerA.dir = dir;
        layerA.style.fontFamily = cssA;
        layerA.style.fontSize = fontPx;
        layerA.style.lineHeight = String(cmpState.lineHeight);
        layerA.style.letterSpacing = `${cmpState.tracking}em`;
        layerA.textContent = txt;

        const layerB = document.createElement("div");
        layerB.className = "kf-overlay-layer kf-overlay-layer-b";
        layerB.setAttribute("aria-hidden", "true");
        layerB.dir = dir;
        layerB.style.fontFamily = cssB;
        layerB.style.fontSize = fontPx;
        layerB.style.lineHeight = String(cmpState.lineHeight);
        layerB.style.letterSpacing = `${cmpState.tracking}em`;
        layerB.style.opacity = String(cmpState.overlayOpacity);
        layerB.textContent = txt;

        layerA.addEventListener("input", () => {
            const v = layerA.textContent || "";
            cmpState.text = v;
            const d = detectDir(v);
            layerA.dir = d;
            layerB.dir = d;
            baseMirror.dir = d;
            layerB.textContent = v;
            baseMirrorTxt.textContent = v || "\u200B";
            const topInp = backdropEl?.querySelector(".kf-studio-text-input");
            if (topInp && topInp.value !== v) topInp.value = v;
        });

        opInp.addEventListener("input", () => {
            const v = Number(opInp.value);
            cmpState.overlayOpacity = v;
            opVal.textContent = `${Math.round(v * 100)}%`;
            layerB.style.opacity = String(v);
        });

        stack.appendChild(baseMirror);
        stack.appendChild(layerB);
        stack.appendChild(layerA);
        stage.appendChild(stack);
        wrap.appendChild(stage);
        stageHost.appendChild(wrap);
    }

    function renderWaterfall(stageHost, pinned) {
        stageHost.innerHTML = "";
        const grid = document.createElement("div");
        grid.className = "kf-waterfall-grid";

        for (const fam of pinned) {
            const card = document.createElement("div");
            card.className = "kf-waterfall-card" +
                (cmpState.surface === "light" ? " surface-light" : cmpState.surface === "dark" ? " surface-dark" : "");
            card.dataset.fid = fam.id;

            const chead = document.createElement("div");
            chead.className = "kf-compare-card-head";
            const left = document.createElement("div");
            const titleBtn = document.createElement("button");
            titleBtn.type = "button";
            titleBtn.className = "kf-compare-card-title";
            titleBtn.textContent = fam.family || fam.id;
            titleBtn.addEventListener("click", () => {
                closeModal();
                ctx?.openFamilyPage?.(fam);
            });
            const fnd = document.createElement("div");
            fnd.className = "kf-compare-card-foundry";
            fnd.textContent = fam.foundry || "Independent";
            left.appendChild(titleBtn);
            left.appendChild(fnd);

            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
            rmBtn.textContent = "×";
            rmBtn.title = "Remove from Compare";
            rmBtn.addEventListener("click", () => togglePin(fam));
            chead.appendChild(left);
            chead.appendChild(rmBtn);
            card.appendChild(chead);

            const wfBody = document.createElement("div");
            wfBody.className = "kf-waterfall-body";
            const cssFam = ensureFontCss(fam);
            const spInfo = specimenTextForFont(fam, cmpState.text);

            for (const px of WATERFALL_SIZES) {
                const row = document.createElement("div");
                row.className = "kf-waterfall-row";
                const lbl = document.createElement("span");
                lbl.className = "kf-waterfall-px";
                lbl.textContent = `${px}px`;

                const txt = document.createElement("div");
                txt.className = "kf-waterfall-txt";
                txt.dataset.fid = fam.id;
                txt.contentEditable = "true";
                txt.spellcheck = false;
                txt.dir = spInfo.dir;
                txt.style.fontFamily = cssFam;
                txt.style.fontSize = `${px}px`;
                txt.style.lineHeight = String(cmpState.lineHeight);
                txt.style.letterSpacing = `${cmpState.tracking}em`;
                txt.textContent = spInfo.text;
                txt.addEventListener("input", () => {
                    const v = txt.textContent || "";
                    cmpState.text = v;
                    const topInp = backdropEl?.querySelector(".kf-studio-text-input");
                    if (topInp && topInp.value !== v) topInp.value = v;
                    grid.querySelectorAll(".kf-waterfall-txt").forEach((other) => {
                        if (other === txt) return;
                        other.textContent = v;
                        other.dir = detectDir(v);
                    });
                });

                row.appendChild(lbl);
                row.appendChild(txt);
                wfBody.appendChild(row);
            }

            card.appendChild(wfBody);
            grid.appendChild(card);
        }
        stageHost.appendChild(grid);
    }

    function renderGridOrStacked(stageHost, pinned) {
        stageHost.innerHTML = "";
        const grid = document.createElement("div");
        grid.className = "kf-compare-grid" + (cmpState.layout === "stacked" ? " is-stacked" : "");
        grid.dataset.pinCount = String(pinned.length);

        for (const fam of pinned) {
            const card = document.createElement("div");
            card.className = "kf-compare-card" +
                (cmpState.surface === "light" ? " surface-light" : cmpState.surface === "dark" ? " surface-dark" : "");
            card.dataset.fid = fam.id;

            const chead = document.createElement("div");
            chead.className = "kf-compare-card-head";

            const left = document.createElement("div");
            const titleBtn = document.createElement("button");
            titleBtn.type = "button";
            titleBtn.className = "kf-compare-card-title";
            titleBtn.textContent = fam.family || fam.id;
            titleBtn.addEventListener("click", () => {
                closeModal();
                ctx?.openFamilyPage?.(fam);
            });
            const fnd = document.createElement("div");
            fnd.className = "kf-compare-card-foundry";
            fnd.textContent = fam.foundry || "Independent";
            left.appendChild(titleBtn);
            left.appendChild(fnd);

            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
            rmBtn.textContent = "×";
            rmBtn.title = "Remove from Compare";
            rmBtn.addEventListener("click", () => togglePin(fam));

            chead.appendChild(left);
            chead.appendChild(rmBtn);
            card.appendChild(chead);

            const spInfo = specimenTextForFont(fam, cmpState.text);
            const swrap = document.createElement("div");
            swrap.className = "kf-compare-specimen-wrap"
                + (cmpState.guides ? " has-guides" : "")
                + (spInfo.dir === "rtl" ? " is-rtl" : "");

            const sp = document.createElement("div");
            sp.className = "kf-compare-specimen kf-compare-specimen-line";
            sp.dataset.fid = fam.id;
            const cssFam = ensureFontCss(fam);
            if (cssFam) sp.style.fontFamily = cssFam;
            sp.dir = spInfo.dir;
            sp.style.fontSize = `${cmpState.size}px`;
            sp.style.lineHeight = String(cmpState.lineHeight);
            sp.style.letterSpacing = `${cmpState.tracking}em`;

            sp.appendChild(buildRelMetricGuides(fam, cmpState.guides, cssFam));
            const txtSpan = document.createElement("span");
            txtSpan.className = "kf-compare-specimen-txt";
            txtSpan.textContent = spInfo.text;
            sp.appendChild(txtSpan);

            swrap.appendChild(sp);
            card.appendChild(swrap);
            grid.appendChild(card);
        }
        stageHost.appendChild(grid);
    }

    function renderCompareTab(body, foot) {
        const pinned = getPinned();

        const tb = document.createElement("div");
        tb.className = "kf-studio-toolbar";

        const textRow = document.createElement("div");
        textRow.className = "kf-studio-text-row";

        const textInput = document.createElement("input");
        textInput.type = "text";
        textInput.className = "kf-input kf-studio-text-input";
        textInput.placeholder = "Type synchronized comparison text…";
        textInput.value = cmpState.text;
        textInput.spellcheck = false;
        textRow.appendChild(textInput);

        for (const p of PRESETS) {
            const pb = document.createElement("button");
            pb.type = "button";
            pb.className = "kf-chip kf-preset-chip" + (cmpState.text === p.text ? " active" : "");
            pb.textContent = p.label;
            pb.addEventListener("click", () => {
                cmpState.text = p.text;
                textInput.value = p.text;
                tb.querySelectorAll(".kf-preset-chip").forEach((c) => c.classList.toggle("active", c === pb));
                updateCompareSpecimens(body);
            });
            textRow.appendChild(pb);
        }
        tb.appendChild(textRow);

        const makeRange = (label, min, max, step, value, fmt, onChange, extraCls = "") => {
            const g = document.createElement("label");
            g.className = "kf-ctrl-group" + (extraCls ? " " + extraCls : "");
            const sp = document.createElement("span");
            sp.textContent = label;
            const inp = document.createElement("input");
            inp.type = "range";
            inp.min = String(min);
            inp.max = String(max);
            inp.step = String(step);
            inp.value = String(value);
            const val = document.createElement("span");
            val.className = "kf-ctrl-val";
            val.textContent = fmt(value);
            inp.addEventListener("input", () => {
                const n = Number(inp.value);
                val.textContent = fmt(n);
                onChange(n);
            });
            g.appendChild(sp);
            g.appendChild(inp);
            g.appendChild(val);
            return g;
        };

        const sizeGrp = makeRange("Size", 18, 96, 1, cmpState.size, (v) => `${v}px`, (v) => {
            cmpState.size = v;
            updateCompareSpecimens(body);
        }, cmpState.layout === "waterfall" ? "is-disabled" : "");
        const sizeInp = sizeGrp.querySelector("input");
        if (sizeInp) sizeInp.disabled = cmpState.layout === "waterfall";
        tb.appendChild(sizeGrp);

        tb.appendChild(makeRange("Leading", 1.0, 2.0, 0.05, cmpState.lineHeight, (v) => v.toFixed(2), (v) => {
            cmpState.lineHeight = v;
            updateCompareSpecimens(body);
        }));
        tb.appendChild(makeRange("Tracking", -0.06, 0.16, 0.01, cmpState.tracking, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}em`, (v) => {
            cmpState.tracking = v;
            updateCompareSpecimens(body);
        }));

        // Surface toggle
        const surfSeg = document.createElement("div");
        surfSeg.className = "kf-seg";
        [["auto", "Theme"], ["light", "Light"], ["dark", "Dark"]].forEach(([val, lbl]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = lbl;
            b.classList.toggle("active", cmpState.surface === val);
            b.addEventListener("click", () => {
                cmpState.surface = val;
                surfSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                body.querySelectorAll(".kf-compare-card, .kf-overlay-stage, .kf-waterfall-card").forEach((c) => {
                    c.classList.toggle("surface-light", val === "light");
                    c.classList.toggle("surface-dark", val === "dark");
                });
            });
            surfSeg.appendChild(b);
        });
        tb.appendChild(surfSeg);

        // Font Gauntlet View Switcher
        const laySeg = document.createElement("div");
        laySeg.className = "kf-seg";
        [
            ["grid", "Grid"],
            ["stacked", "Stacked"],
            ["overlay", "Overlay Diff"],
            ["waterfall", "Waterfall"],
        ].forEach(([val, lbl]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = lbl;
            b.classList.toggle("active", cmpState.layout === val);
            b.addEventListener("click", () => {
                cmpState.layout = val;
                laySeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                const disableSize = val === "waterfall";
                const disableGuides = val === "overlay" || val === "waterfall";
                sizeGrp.classList.toggle("is-disabled", disableSize);
                if (sizeInp) sizeInp.disabled = disableSize;
                guidesBtn.classList.toggle("is-disabled", disableGuides);
                guidesBtn.disabled = disableGuides;
                if (stageHost) drawActiveCompareView(stageHost, pinned);
            });
            laySeg.appendChild(b);
        });
        tb.appendChild(laySeg);

        // Metric Guides toggle
        const initDisableGuides = cmpState.layout === "overlay" || cmpState.layout === "waterfall";
        const guidesBtn = document.createElement("button");
        guidesBtn.type = "button";
        guidesBtn.className = "kf-chip" + (cmpState.guides ? " active" : "") + (initDisableGuides ? " is-disabled" : "");
        guidesBtn.disabled = initDisableGuides;
        guidesBtn.textContent = "Metric Guides";
        guidesBtn.addEventListener("click", () => {
            cmpState.guides = !cmpState.guides;
            guidesBtn.classList.toggle("active", cmpState.guides);
            body.querySelectorAll(".kf-metric-guides-rel").forEach((g) => g.classList.toggle("hidden", !cmpState.guides));
            body.querySelectorAll(".kf-compare-specimen-wrap").forEach((w) => w.classList.toggle("has-guides", cmpState.guides));
        });
        tb.appendChild(guidesBtn);

        body.appendChild(tb);

        textInput.addEventListener("input", () => {
            cmpState.text = textInput.value;
            updateCompareSpecimens(body);
        });

        let stageHost = null;
        if (pinned.length === 0) {
            const empty = document.createElement("div");
            empty.className = "kf-empty";
            const t = document.createElement("div");
            t.className = "kf-empty-title";
            t.textContent = "No fonts pinned for comparison yet";
            const p = document.createElement("div");
            p.textContent = "Pin up to 4 fonts from any font card, family page, or Ctrl+K search (Shift+Enter) to compare specimens side by side.";
            empty.appendChild(t);
            empty.appendChild(p);
            if (ctx?.state?.currentFamily) {
                const addCur = document.createElement("button");
                addCur.type = "button";
                addCur.className = "kf-btn kf-btn-primary";
                addCur.style.marginTop = "12px";
                addCur.textContent = `Pin ${ctx.state.currentFamily.family}`;
                addCur.addEventListener("click", () => togglePin(ctx.state.currentFamily));
                empty.appendChild(addCur);
            }
            body.appendChild(empty);
        } else {
            stageHost = document.createElement("div");
            stageHost.id = "kf-compare-stage-host";
            body.appendChild(stageHost);
            drawActiveCompareView(stageHost, pinned);
            renderSpecMatrix(body, pinned);
        }

        // Footer
        const footLeft = document.createElement("span");
        footLeft.className = "kf-modal-sub kf-num";
        footLeft.textContent = `${pinned.length} of ${MAX_PINS} fonts pinned`;

        const footRight = document.createElement("div");
        footRight.style.display = "flex";
        footRight.style.gap = "8px";

        const actAllBtn = document.createElement("button");
        actAllBtn.type = "button";
        actAllBtn.className = "kf-btn kf-btn-primary";
        actAllBtn.textContent = "Activate All in Adobe";
        actAllBtn.disabled = pinned.length === 0;
        actAllBtn.addEventListener("click", async () => {
            if (!ctx?.activateFamily) return;
            actAllBtn.disabled = true;
            let okCount = 0;
            for (let i = 0; i < pinned.length; i++) {
                actAllBtn.textContent = `Activating ${i + 1}/${pinned.length}…`;
                try {
                    const ok = await ctx.activateFamily(pinned[i]);
                    if (ok) okCount++;
                } catch {}
            }
            actAllBtn.disabled = false;
            actAllBtn.textContent = "Activate All in Adobe";
            ctx?.toast?.(`Activated ${okCount} of ${pinned.length} fonts in Adobe Creative Cloud`);
        });
        footRight.appendChild(actAllBtn);

        foot.appendChild(footLeft);
        foot.appendChild(footRight);
    }

    function drawActiveCompareView(stageHost, pinned) {
        if (cmpState.layout === "overlay") renderOverlayDiff(stageHost, pinned);
        else if (cmpState.layout === "waterfall") renderWaterfall(stageHost, pinned);
        else renderGridOrStacked(stageHost, pinned);
    }

    function updateCompareSpecimens(body) {
        const pinned = getPinned();
        const byId = new Map(pinned.map((f) => [String(f.id), f]));

        // Grid / Stacked
        body.querySelectorAll(".kf-compare-specimen").forEach((el) => {
            const fam = byId.get(el.dataset.fid);
            const info = specimenTextForFont(fam, cmpState.text);
            el.dir = info.dir;
            el.closest(".kf-compare-specimen-wrap")?.classList.toggle("is-rtl", info.dir === "rtl");
            const txtSpan = el.querySelector(".kf-compare-specimen-txt");
            if (txtSpan) txtSpan.textContent = info.text;
            el.style.fontSize = `${cmpState.size}px`;
            el.style.lineHeight = String(cmpState.lineHeight);
            el.style.letterSpacing = `${cmpState.tracking}em`;
        });

        // Overlay Diff
        body.querySelectorAll(".kf-overlay-layer, .kf-overlay-baseline-mirror").forEach((el) => {
            el.dir = detectDir(cmpState.text);
            if (el.classList.contains("kf-overlay-baseline-mirror")) {
                const txtEl = el.lastElementChild;
                if (txtEl && !txtEl.classList.contains("kf-overlay-baseline-anchor")) {
                    txtEl.textContent = cmpState.text || "The quick brown fox";
                }
            } else {
                el.textContent = cmpState.text || "The quick brown fox";
            }
            el.style.fontSize = `${Math.max(24, cmpState.size)}px`;
            el.style.lineHeight = String(cmpState.lineHeight);
            el.style.letterSpacing = `${cmpState.tracking}em`;
        });

        // Waterfall
        body.querySelectorAll(".kf-waterfall-txt").forEach((el) => {
            const fam = byId.get(el.dataset.fid);
            const info = specimenTextForFont(fam, cmpState.text);
            el.dir = info.dir;
            el.textContent = info.text;
            el.style.lineHeight = String(cmpState.lineHeight);
            el.style.letterSpacing = `${cmpState.tracking}em`;
        });
    }

    // ==================== TAB 2: PAIRING PLAYGROUND 2.0 (FONTJOY + FONTSHARE) ====================
    function getPlaygroundPool() {
        const pool = [];
        const seen = new Set();
        const add = (f) => {
            if (!f || !f.id || seen.has(String(f.id))) return;
            seen.add(String(f.id));
            pool.push(f);
        };
        getPinned().forEach(add);
        if (ctx?.state?.currentFamily) add(ctx.state.currentFamily);
        if (focusFamForPairings) add(focusFamForPairings);
        // Pull top-ranked Latin and Arabic catalog families (never raw alphabetical A... fonts)
        const topLat = searchCatalog("", { arabicOnly: false, limit: 24 }).items;
        const topAr = searchCatalog("", { arabicOnly: true, limit: 16 }).items;
        for (const f of topLat) {
            add(f);
            if (pool.length >= 24) break;
        }
        for (const f of topAr) {
            add(f);
            if (pool.length >= 36) break;
        }
        return pool;
    }

    function pickRandomArabicFont(excludeId = "") {
        const topAr = searchCatalog("", { arabicOnly: true, limit: 40 }).items.filter(
            (f) => f && f.id && String(f.id) !== String(excludeId)
        );
        if (!topAr.length) return null;
        return topAr[Math.floor(Math.random() * Math.min(20, topAr.length))];
    }

    function pickRandomFontMatching(pred, excludeIds = new Set()) {
        const topLat = searchCatalog("", { arabicOnly: false, limit: 120 }).items;
        const bucket = topLat.filter((f) => f && f.id && !excludeIds.has(String(f.id)) && pred(f));
        if (!bucket.length) return null;
        return bucket[Math.floor(Math.random() * Math.min(30, bucket.length))];
    }

    function ensurePlaygroundDefaults(pool) {
        if (!playState.headingId || !findFamilyById(playState.headingId)) {
            const h = pool.find((f) => !isArabicFont(f) && (isSerifLike(f) || isDisplayLike(f)))
                || pool.find((f) => !isArabicFont(f))
                || pool[0];
            playState.headingId = h ? String(h.id) : "";
        }
        if (!playState.bodyId || !findFamilyById(playState.bodyId)) {
            const b = pool.find((f) => String(f.id) !== playState.headingId && !isArabicFont(f) && !isDisplayLike(f))
                || pool.find((f) => String(f.id) !== playState.headingId && !isArabicFont(f))
                || pool[1]
                || pool[0];
            playState.bodyId = b ? String(b.id) : playState.headingId;
        }
        const curAr = findFamilyById(playState.arabicId);
        if (!curAr || !isArabicFont(curAr)) {
            const arFam = pool.find((f) => isArabicFont(f)) || pickRandomArabicFont();
            playState.arabicId = arFam ? String(arFam.id) : (pool[0] ? String(pool[0].id) : "");
        }
    }

    function getContrastLabel(val) {
        const n = Number(val);
        if (n < 35) return "Harmonious";
        if (n <= 65) return "Balanced";
        return "High Contrast";
    }

    function isSerifLike(fam) {
        const c = getClassificationText(fam).toLowerCase();
        return c.includes("serif") && !c.includes("sans");
    }

    function isDisplayLike(fam) {
        const c = getClassificationText(fam).toLowerCase();
        return c.includes("display") || c.includes("blackletter") || c.includes("script") || c.includes("slab");
    }

    async function generatePairingCombo() {
        const payload = {
            headingId: playState.headingId,
            bodyId: playState.bodyId,
            arabicId: playState.arabicId,
            locked: { ...playState.locked },
            contrast: playState.contrast,
        };

        if (typeof window.fontVault?.v9GeneratePairingCombo === "function") {
            try {
                const res = await window.fontVault.v9GeneratePairingCombo(payload);
                const c = res?.ok ? (res.combo || res) : null;
                if (c && (c.heading || c.headingId || c.body || c.bodyId || c.arabic || c.arabicId)) {
                    const hObj = c.heading && typeof c.heading === "object" ? c.heading : null;
                    const bObj = c.body && typeof c.body === "object" ? c.body : null;
                    const aObj = c.arabic && typeof c.arabic === "object" ? c.arabic : null;
                    const hId = c.headingId || hObj?.id || "";
                    const bId = c.bodyId || bObj?.id || "";
                    const aId = c.arabicId || aObj?.id || "";
                    if (!playState.locked.heading && hId) {
                        if (hObj) famCache.set(String(hId), hObj);
                        playState.headingId = String(hId);
                    }
                    if (!playState.locked.body && bId) {
                        if (bObj) famCache.set(String(bId), bObj);
                        playState.bodyId = String(bId);
                    }
                    if (!playState.locked.arabic && aId) {
                        if (aObj) famCache.set(String(aId), aObj);
                        playState.arabicId = String(aId);
                    }
                    return true;
                }
            } catch {}
        }

        // Clean client-side contrast-aware fallback
        const used = new Set([playState.headingId, playState.bodyId, playState.arabicId]);
        const cLevel = playState.contrast;

        if (!playState.locked.heading) {
            const hPick = pickRandomFontMatching(
                (f) => cLevel > 65 ? (isSerifLike(f) || isDisplayLike(f)) : true,
                used
            );
            if (hPick) {
                famCache.set(String(hPick.id), hPick);
                playState.headingId = String(hPick.id);
                used.add(playState.headingId);
            }
        }
        if (!playState.locked.body) {
            const hFam = findFamilyById(playState.headingId);
            const hIsSerif = hFam ? isSerifLike(hFam) : false;
            const bPick = pickRandomFontMatching((f) => {
                if (cLevel > 65) return hIsSerif ? !isSerifLike(f) : isSerifLike(f);
                if (cLevel < 35) return hIsSerif ? isSerifLike(f) : !isSerifLike(f);
                return !isDisplayLike(f);
            }, used) || pickRandomFontMatching(() => true, used);
            if (bPick) {
                famCache.set(String(bPick.id), bPick);
                playState.bodyId = String(bPick.id);
                used.add(playState.bodyId);
            }
        }
        if (!playState.locked.arabic) {
            const aPick = pickRandomArabicFont(playState.arabicId) || pickRandomArabicFont();
            if (aPick) {
                famCache.set(String(aPick.id), aPick);
                playState.arabicId = String(aPick.id);
            }
        }
        return true;
    }

    function buildCssSnippet() {
        const hFam = findFamilyById(playState.headingId);
        const bFam = findFamilyById(playState.bodyId);
        const aFam = findFamilyById(playState.arabicId);
        return [
            `/* Khototi Pairing — ${getContrastLabel(playState.contrast)} (${playState.contrast}/100) */`,
            `:root {`,
            `  --font-heading: "${hFam?.family || "sans-serif"}", sans-serif;`,
            `  --font-body: "${bFam?.family || "sans-serif"}", sans-serif;`,
            `  --font-arabic: "${aFam?.family || "sans-serif"}", sans-serif;`,
            `}`,
            `h1, h2, h3 { font-family: var(--font-heading); }`,
            `body, p { font-family: var(--font-body); }`,
            `[dir="rtl"], :lang(ar) { font-family: var(--font-arabic); }`,
        ].join("\n");
    }

    function renderPlaygroundTab(body, foot) {
        const pool = getPlaygroundPool();
        ensurePlaygroundDefaults(pool);

        // Top Bar (Contrast, Generate, Mockups, Surfaces, Copy CSS, Save as Project)
        const topBar = document.createElement("div");
        topBar.className = "kf-pg-topbar";

        const topLeft = document.createElement("div");
        topLeft.className = "kf-pg-top-group";

        const contrastWrap = document.createElement("label");
        contrastWrap.className = "kf-pg-contrast-wrap";
        const cTitle = document.createElement("span");
        cTitle.textContent = "Contrast";
        const cSlider = document.createElement("input");
        cSlider.type = "range";
        cSlider.min = "0";
        cSlider.max = "100";
        cSlider.step = "5";
        cSlider.value = String(playState.contrast);
        const cLbl = document.createElement("span");
        cLbl.className = "kf-pg-contrast-lbl";
        cLbl.textContent = getContrastLabel(playState.contrast);
        cSlider.addEventListener("input", () => {
            playState.contrast = Number(cSlider.value);
            cLbl.textContent = getContrastLabel(playState.contrast);
        });
        contrastWrap.appendChild(cTitle);
        contrastWrap.appendChild(cSlider);
        contrastWrap.appendChild(cLbl);
        topLeft.appendChild(contrastWrap);

        const genBtn = document.createElement("button");
        genBtn.type = "button";
        genBtn.className = "kf-btn kf-btn-primary";
        genBtn.textContent = "Generate";
        genBtn.addEventListener("click", async () => {
            genBtn.disabled = true;
            genBtn.textContent = "Generating…";
            await generatePairingCombo();
            genBtn.disabled = false;
            genBtn.textContent = "Generate";
            syncRailSlots();
            drawMockup();
        });
        topLeft.appendChild(genBtn);
        topBar.appendChild(topLeft);

        const topRight = document.createElement("div");
        topRight.className = "kf-pg-top-group";

        const mockSeg = document.createElement("div");
        mockSeg.className = "kf-seg";
        [
            ["editorial", "Editorial"],
            ["bilingual", "Bilingual"],
            ["poster", "Poster"],
            ["ui", "UI"],
        ].forEach(([val, lbl]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = lbl;
            b.classList.toggle("active", playState.mockup === val);
            b.addEventListener("click", () => {
                playState.mockup = val;
                mockSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                drawMockup();
            });
            mockSeg.appendChild(b);
        });
        topRight.appendChild(mockSeg);

        const surfSeg = document.createElement("div");
        surfSeg.className = "kf-seg";
        [
            ["auto", "Auto"],
            ["paper", "Paper"],
            ["newsprint", "Newsprint"],
            ["charcoal", "Charcoal"],
        ].forEach(([val, lbl]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = lbl;
            b.classList.toggle("active", playState.surface === val);
            b.addEventListener("click", () => {
                playState.surface = val;
                surfSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                drawMockup();
            });
            surfSeg.appendChild(b);
        });
        topRight.appendChild(surfSeg);

        const copyCssBtn = document.createElement("button");
        copyCssBtn.type = "button";
        copyCssBtn.className = "kf-btn kf-btn-sm";
        copyCssBtn.textContent = "Copy CSS";
        copyCssBtn.addEventListener("click", async () => {
            const css = buildCssSnippet();
            try {
                await navigator.clipboard.writeText(css);
                ctx?.toast?.("Copied pairing CSS variables to clipboard");
            } catch {
                ctx?.toast?.("Could not access clipboard");
            }
        });
        topRight.appendChild(copyCssBtn);

        const saveProjBtn = document.createElement("button");
        saveProjBtn.type = "button";
        saveProjBtn.className = "kf-btn kf-btn-sm";
        saveProjBtn.textContent = "Save as Project";
        saveProjBtn.addEventListener("click", async () => {
            if (!window.fontVault?.v9CreateCollection) {
                ctx?.toast?.("Collections API unavailable");
                return;
            }
            const hFam = findFamilyById(playState.headingId);
            const bFam = findFamilyById(playState.bodyId);
            const name = `${hFam?.family || "Heading"} + ${bFam?.family || "Body"}`;
            saveProjBtn.disabled = true;
            try {
                const res = await window.fontVault.v9CreateCollection(name, "Saved from Pairing Playground");
                if (res?.ok && res.collectionId && window.fontVault.v9SetCollectionMember) {
                    const adds = [
                        { id: playState.headingId, role: "Heading" },
                        { id: playState.bodyId, role: "Body" },
                        { id: playState.arabicId, role: "Arabic" },
                    ].filter((x) => Boolean(x.id));
                    for (const a of adds) {
                        await window.fontVault.v9SetCollectionMember(res.collectionId, a.id, true, a.role);
                    }
                    await window.KhototiFeatures?.collections?.refresh?.();
                    ctx?.toast?.(`Saved project "${name}" with Heading, Body & Arabic roles`);
                } else {
                    ctx?.toast?.(res?.error || "Could not create project");
                }
            } catch (err) {
                ctx?.toast?.(err?.message || "Could not save project");
            }
            saveProjBtn.disabled = false;
        });
        topRight.appendChild(saveProjBtn);

        topBar.appendChild(topRight);
        body.appendChild(topBar);

        // Rail-to-Canvas Split Layout
        const split = document.createElement("div");
        split.className = "kf-pg-split";

        const rail = document.createElement("div");
        rail.className = "kf-pg-rail";

        const slotRefs = {};

        function makeSlotCard(label, stateKey, lockKey, arabicOnly = false) {
            const card = document.createElement("div");
            card.className = "kf-pg-slot" + (playState.locked[lockKey] ? " is-locked" : "");

            const head = document.createElement("div");
            head.className = "kf-pg-slot-head";

            const lbl = document.createElement("span");
            lbl.className = "kf-pg-slot-lbl";
            lbl.textContent = label;

            const lockBtn = document.createElement("button");
            lockBtn.type = "button";
            lockBtn.className = "kf-lock-btn" + (playState.locked[lockKey] ? " active" : "");
            lockBtn.textContent = playState.locked[lockKey] ? "Locked" : "Unlocked";
            lockBtn.addEventListener("click", () => {
                playState.locked[lockKey] = !playState.locked[lockKey];
                lockBtn.classList.toggle("active", playState.locked[lockKey]);
                lockBtn.textContent = playState.locked[lockKey] ? "Locked" : "Unlocked";
                card.classList.toggle("is-locked", playState.locked[lockKey]);
            });

            head.appendChild(lbl);
            head.appendChild(lockBtn);
            card.appendChild(head);

            const pickBtn = document.createElement("button");
            pickBtn.type = "button";
            pickBtn.className = "kf-pg-picker-btn";
            const nameSpan = document.createElement("span");
            nameSpan.className = "kf-pg-picker-name";
            const chev = document.createElement("span");
            chev.textContent = "▾";
            chev.style.opacity = "0.6";
            pickBtn.appendChild(nameSpan);
            pickBtn.appendChild(chev);

            const meta = document.createElement("div");
            meta.className = "kf-pg-picker-meta";

            pickBtn.addEventListener("click", () => {
                openFontPicker(pickBtn, {
                    arabicOnly,
                    selectedId: playState[stateKey],
                    placeholder: arabicOnly ? "Search Arabic companion…" : "Search 70k catalog fonts…",
                    onSelect: (fam) => {
                        playState[stateKey] = String(fam.id);
                        syncRailSlots();
                        drawMockup();
                    },
                });
            });

            card.appendChild(pickBtn);
            card.appendChild(meta);

            slotRefs[lockKey] = { card, lockBtn, nameSpan, meta, stateKey };
            return card;
        }

        rail.appendChild(makeSlotCard("Heading", "headingId", "heading", false));

        const swapRow = document.createElement("div");
        swapRow.className = "kf-pg-swap-row";
        const swapBtn = document.createElement("button");
        swapBtn.type = "button";
        swapBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        swapBtn.textContent = "⇄ Swap Heading ↔ Body";
        swapBtn.addEventListener("click", () => {
            const tmp = playState.headingId;
            playState.headingId = playState.bodyId;
            playState.bodyId = tmp;
            syncRailSlots();
            drawMockup();
        });
        swapRow.appendChild(swapBtn);
        rail.appendChild(swapRow);

        rail.appendChild(makeSlotCard("Body", "bodyId", "body", false));
        rail.appendChild(makeSlotCard("Arabic Companion", "arabicId", "arabic", true));

        split.appendChild(rail);

        const canvas = document.createElement("div");
        canvas.className = "kf-mockup-canvas";
        split.appendChild(canvas);
        body.appendChild(split);

        function syncRailSlots() {
            Object.entries(slotRefs).forEach(([lockKey, ref]) => {
                const fam = findFamilyById(playState[ref.stateKey]);
                ref.nameSpan.textContent = fam ? (fam.family || fam.id) : "Choose font…";
                if (fam) {
                    const cls = getClassificationText(fam);
                    ref.meta.textContent = `${fam.foundry || "Independent"}${cls !== "—" ? " · " + cls : ""}`;
                } else {
                    ref.meta.textContent = "—";
                }
                const locked = Boolean(playState.locked[lockKey]);
                ref.lockBtn.classList.toggle("active", locked);
                ref.lockBtn.textContent = locked ? "Locked" : "Unlocked";
                ref.card.classList.toggle("is-locked", locked);
            });
        }
        syncRailSlots();

        function bindEditable(el, key) {
            el.contentEditable = "true";
            el.spellcheck = false;
            el.dir = detectDir(el.textContent, key.includes("arabic") ? "rtl" : "ltr");
            el.addEventListener("input", () => {
                const v = el.textContent || "";
                playState[key] = v;
                el.dir = detectDir(v, key.includes("arabic") ? "rtl" : "ltr");
            });
        }

        function drawMockup() {
            const hFam = findFamilyById(playState.headingId);
            const bFam = findFamilyById(playState.bodyId);
            const aFam = findFamilyById(playState.arabicId);
            const hCss = ensureFontCss(hFam);
            const bCss = ensureFontCss(bFam);
            const aCss = ensureFontCss(aFam);

            const surfCls = playState.surface === "paper" ? " surface-paper"
                : playState.surface === "newsprint" ? " surface-newsprint"
                    : playState.surface === "charcoal" ? " surface-charcoal" : "";
            canvas.className = "kf-mockup-canvas" + surfCls;
            canvas.innerHTML = "";

            if (playState.mockup === "editorial") {
                const wrap = document.createElement("article");
                wrap.className = "kf-mockup-editorial";

                const kicker = document.createElement("div");
                kicker.className = "kf-mockup-kicker";
                kicker.textContent = `ISSUE 09 · ${hFam?.family || "HEADING"} + ${bFam?.family || "BODY"}`;
                wrap.appendChild(kicker);

                const h1 = document.createElement("h1");
                h1.className = "kf-mockup-h1";
                h1.style.fontFamily = hCss;
                h1.textContent = playState.headlineText;
                bindEditable(h1, "headlineText");
                wrap.appendChild(h1);

                const ar = document.createElement("p");
                ar.className = "kf-mockup-ar-sub";
                ar.style.fontFamily = aCss;
                ar.textContent = playState.arabicText;
                bindEditable(ar, "arabicText");
                wrap.appendChild(ar);

                const p = document.createElement("p");
                p.className = "kf-mockup-body";
                p.style.fontFamily = bCss;
                p.textContent = playState.bodyText;
                bindEditable(p, "bodyText");
                wrap.appendChild(p);

                canvas.appendChild(wrap);
            } else if (playState.mockup === "bilingual") {
                const bi = document.createElement("div");
                bi.className = "kf-mockup-bilingual";

                const colL = document.createElement("div");
                colL.className = "kf-mockup-bi-col";
                const kL = document.createElement("div");
                kL.className = "kf-mockup-kicker";
                kL.textContent = `LTR · ${hFam?.family || "HEADING"} / ${bFam?.family || "BODY"}`;
                const hL = document.createElement("h1");
                hL.className = "kf-mockup-h1";
                hL.style.fontFamily = hCss;
                hL.style.fontSize = "34px";
                hL.textContent = playState.headlineText;
                bindEditable(hL, "headlineText");
                const pL = document.createElement("p");
                pL.className = "kf-mockup-body";
                pL.style.fontFamily = bCss;
                pL.textContent = playState.bodyText;
                bindEditable(pL, "bodyText");
                colL.appendChild(kL);
                colL.appendChild(hL);
                colL.appendChild(pL);

                const div = document.createElement("div");
                div.className = "kf-mockup-bi-divider";

                const colR = document.createElement("div");
                colR.className = "kf-mockup-bi-col";
                colR.dir = "rtl";
                const kR = document.createElement("div");
                kR.className = "kf-mockup-kicker";
                kR.textContent = `RTL · ${aFam?.family || "ARABIC"}`;
                const hR = document.createElement("h1");
                hR.className = "kf-mockup-bi-ar-h";
                hR.style.fontFamily = aCss;
                hR.textContent = playState.arabicText;
                bindEditable(hR, "arabicText");
                const pR = document.createElement("p");
                pR.className = "kf-mockup-body";
                pR.style.fontFamily = aCss;
                pR.textContent = playState.arabicBodyText;
                bindEditable(pR, "arabicBodyText");
                colR.appendChild(kR);
                colR.appendChild(hR);
                colR.appendChild(pR);

                bi.appendChild(colL);
                bi.appendChild(div);
                bi.appendChild(colR);
                canvas.appendChild(bi);
            } else if (playState.mockup === "poster") {
                const poster = document.createElement("div");
                poster.className = "kf-mockup-poster";

                const top = document.createElement("div");
                top.className = "kf-mockup-poster-top";
                const tL = document.createElement("span");
                tL.textContent = "KHOTOTI TYPE SPECIMEN";
                const tR = document.createElement("span");
                tR.className = "kf-num";
                tR.textContent = "2026 / EDITION";
                top.appendChild(tL);
                top.appendChild(tR);
                poster.appendChild(top);

                const mid = document.createElement("div");
                mid.className = "kf-mockup-poster-main";
                const h1 = document.createElement("h1");
                h1.className = "kf-mockup-poster-h1";
                h1.style.fontFamily = hCss;
                h1.textContent = playState.headlineText;
                bindEditable(h1, "headlineText");
                const ar = document.createElement("p");
                ar.className = "kf-mockup-poster-ar";
                ar.style.fontFamily = aCss;
                ar.textContent = playState.arabicText;
                bindEditable(ar, "arabicText");
                mid.appendChild(h1);
                mid.appendChild(ar);
                poster.appendChild(mid);

                const pfoot = document.createElement("div");
                pfoot.className = "kf-mockup-poster-foot";
                const ptxt = document.createElement("div");
                ptxt.style.fontFamily = bCss;
                ptxt.style.maxWidth = "440px";
                ptxt.textContent = playState.bodyText;
                bindEditable(ptxt, "bodyText");
                const pmeta = document.createElement("div");
                pmeta.style.textAlign = "right";
                pmeta.style.whiteSpace = "nowrap";
                pmeta.textContent = `${hFam?.family || "—"} / ${aFam?.family || "—"}`;
                pfoot.appendChild(ptxt);
                pfoot.appendChild(pmeta);
                poster.appendChild(pfoot);

                canvas.appendChild(poster);
            } else {
                const card = document.createElement("div");
                card.className = "kf-mockup-ui-card";

                const uhead = document.createElement("div");
                uhead.className = "kf-mockup-ui-head";
                const uLeft = document.createElement("div");
                const utitle = document.createElement("h3");
                utitle.className = "kf-mockup-ui-title";
                utitle.style.fontFamily = hCss;
                utitle.textContent = playState.headlineText;
                bindEditable(utitle, "headlineText");
                const uar = document.createElement("div");
                uar.className = "kf-mockup-ui-ar";
                uar.style.fontFamily = aCss;
                uar.textContent = playState.arabicText;
                bindEditable(uar, "arabicText");
                uLeft.appendChild(utitle);
                uLeft.appendChild(uar);

                const ubadge = document.createElement("span");
                ubadge.className = "kf-badge kf-badge-strong";
                ubadge.textContent = "LIVE SPECIMEN";
                uhead.appendChild(uLeft);
                uhead.appendChild(ubadge);
                card.appendChild(uhead);

                const ubody = document.createElement("p");
                ubody.className = "kf-mockup-body";
                ubody.style.fontFamily = bCss;
                ubody.style.fontSize = "14px";
                ubody.textContent = playState.bodyText;
                bindEditable(ubody, "bodyText");
                card.appendChild(ubody);

                const stats = document.createElement("div");
                stats.className = "kf-mockup-ui-stats";
                stats.style.fontFamily = bCss;
                [
                    ["Heading", hFam?.family || "—"],
                    ["Body", bFam?.family || "—"],
                    ["Arabic", aFam?.family || "—"],
                ].forEach(([lbl, val]) => {
                    const cell = document.createElement("div");
                    const cl = document.createElement("div");
                    cl.className = "kf-mockup-ui-stat-lbl";
                    cl.textContent = lbl;
                    const cv = document.createElement("div");
                    cv.className = "kf-mockup-ui-stat-val";
                    cv.style.fontSize = "13.5px";
                    cv.textContent = val;
                    cell.appendChild(cl);
                    cell.appendChild(cv);
                    stats.appendChild(cell);
                });
                card.appendChild(stats);
                canvas.appendChild(card);
            }
        }

        drawMockup();

        // Footer
        const hint = document.createElement("span");
        hint.className = "kf-modal-sub";
        hint.textContent = "Lock any slot & press Generate — click specimen text to edit directly";

        const actPairBtn = document.createElement("button");
        actPairBtn.type = "button";
        actPairBtn.className = "kf-btn kf-btn-primary";
        actPairBtn.textContent = "Activate Pair in Adobe";
        actPairBtn.addEventListener("click", async () => {
            if (!ctx?.activateFamily) return;
            const uniqueIds = [...new Set([playState.headingId, playState.bodyId, playState.arabicId].filter(Boolean))];
            const fams = uniqueIds.map(findFamilyById).filter(Boolean);
            if (!fams.length) return;
            actPairBtn.disabled = true;
            let okCount = 0;
            for (let i = 0; i < fams.length; i++) {
                actPairBtn.textContent = `Activating ${i + 1}/${fams.length}…`;
                try {
                    if (await ctx.activateFamily(fams[i])) okCount++;
                } catch {}
            }
            actPairBtn.disabled = false;
            actPairBtn.textContent = "Activate Pair in Adobe";
            ctx?.toast?.(`Activated ${okCount} paired ${okCount === 1 ? "font" : "fonts"} in Adobe`);
        });

        foot.appendChild(hint);
        foot.appendChild(actPairBtn);
    }

    // ==================== TAB 3: HARMONIC PAIRINGS 2.0 ====================
    function getProvenanceLabel(item) {
        const raw = item?.provenanceLabel || item?.provenance || item?.source || "";
        const s = String(raw).trim();
        if (!s) return "Optical AI";
        const low = s.toLowerCase();
        if (low.includes("fontsinuse")) return "FontsInUse";
        if (low.includes("typewolf")) return "Typewolf";
        if (low.includes("fonttrio")) return "Fonttrio";
        if (low.includes("fontshare")) return "Fontshare";
        if (low.includes("curated")) return "Curated";
        if (low.includes("optical") || low.includes("ai") || low.includes("knn")) return "Optical AI";
        return s;
    }

    async function fetchPairings(body) {
        const srcFam = findFamilyById(pairState.sourceId);
        if (!srcFam) {
            pairState.items = [];
            pairState.error = "";
            renderPairingsGrid(body);
            return;
        }
        const token = ++pairState.reqToken;
        pairState.loading = true;
        pairState.error = "";
        renderPairingsGrid(body);

        if (!window.fontVault?.v9GetPairings) {
            pairState.loading = false;
            pairState.error = "Pairing engine is not available in this build.";
            renderPairingsGrid(body);
            return;
        }

        try {
            const res = await window.fontVault.v9GetPairings(srcFam.id, { mode: pairState.mode, topK: 12 });
            if (token !== pairState.reqToken) return;
            pairState.loading = false;
            if (res?.ok && Array.isArray(res.pairings)) {
                pairState.items = res.pairings;
            } else {
                pairState.items = [];
                pairState.error = res?.error || "No pairings found for this typeface.";
            }
        } catch (err) {
            if (token !== pairState.reqToken) return;
            pairState.loading = false;
            pairState.items = [];
            pairState.error = err?.message || "Failed to load pairings.";
        }
        renderPairingsGrid(body);
    }

    function renderPairingsGrid(body) {
        const host = body.querySelector("#kf-pairings-results");
        if (!host) return;
        host.innerHTML = "";

        const srcFam = findFamilyById(pairState.sourceId);
        if (!srcFam) {
            const empty = document.createElement("div");
            empty.className = "kf-empty";
            empty.textContent = "Select a source font to discover harmonic pairings.";
            host.appendChild(empty);
            return;
        }

        if (pairState.loading) {
            const ld = document.createElement("div");
            ld.className = "kf-empty";
            ld.textContent = `Computing harmonic pairings for ${srcFam.family}…`;
            host.appendChild(ld);
            return;
        }

        if (pairState.error) {
            const er = document.createElement("div");
            er.className = "kf-empty";
            er.textContent = pairState.error;
            host.appendChild(er);
            return;
        }

        if (!pairState.items.length) {
            const empty = document.createElement("div");
            empty.className = "kf-empty";
            empty.textContent = "No pairing matches returned for this mode.";
            host.appendChild(empty);
            return;
        }

        const grid = document.createElement("div");
        grid.className = "kf-pairings-grid";
        const srcCss = ensureFontCss(srcFam);

        for (const item of pairState.items) {
            const candRaw = item.font || {};
            const cand = findFamilyById(candRaw.id) || candRaw;
            if (!cand || !cand.id) continue;
            famCache.set(String(cand.id), cand);
            const candCss = ensureFontCss(cand);

            const card = document.createElement("div");
            card.className = "kf-pairing-card";

            // Live stacked specimen preview
            const prev = document.createElement("div");
            prev.className = "kf-pairing-preview";

            const line1 = document.createElement("div");
            line1.className = "kf-pairing-line-primary";
            const srcIsAr = isArabicFont(srcFam);
            const candIsAr = isArabicFont(cand);
            line1.style.fontFamily = srcCss;
            line1.dir = srcIsAr ? "rtl" : "ltr";
            line1.textContent = srcIsAr ? `${srcFam.family} — تصميم عربي` : (srcFam.family || "Heading Specimen");

            const line2 = document.createElement("div");
            line2.className = "kf-pairing-line-secondary";
            line2.style.fontFamily = candCss;
            line2.dir = candIsAr ? "rtl" : "ltr";
            line2.textContent = candIsAr
                ? "على غرار الكلمات والجمل، تتميز أشكال الأحرف بنبرة وأسلوب."
                : "Typography balances contrast, rhythm, and legibility across layouts.";

            prev.appendChild(line1);
            prev.appendChild(line2);
            card.appendChild(prev);

            const meta = document.createElement("div");
            meta.className = "kf-pairing-meta";

            const mhead = document.createElement("div");
            mhead.className = "kf-pairing-head";

            const left = document.createElement("div");
            left.style.minWidth = "0";
            const nameBtn = document.createElement("button");
            nameBtn.type = "button";
            nameBtn.className = "kf-pairing-name";
            nameBtn.textContent = cand.family || cand.id;
            nameBtn.addEventListener("click", () => {
                closeModal();
                ctx?.openFamilyPage?.(cand);
            });
            const fnd = document.createElement("div");
            fnd.className = "kf-pairing-foundry";
            fnd.textContent = cand.foundry || "Independent";
            left.appendChild(nameBtn);
            left.appendChild(fnd);

            const compatVal = typeof item.compatibility === "number"
                ? (item.compatibility <= 1 ? Math.round(item.compatibility * 100) : Math.round(item.compatibility))
                : null;
            const badgeWrap = document.createElement("div");
            badgeWrap.style.display = "flex";
            badgeWrap.style.gap = "4px";
            badgeWrap.style.flexShrink = "0";
            badgeWrap.style.flexWrap = "wrap";
            badgeWrap.style.justifyContent = "flex-end";

            const provPill = document.createElement("span");
            provPill.className = "kf-provenance-pill";
            provPill.textContent = getProvenanceLabel(item);
            badgeWrap.appendChild(provPill);

            if (compatVal !== null) {
                const cb = document.createElement("span");
                cb.className = "kf-badge kf-badge-strong";
                cb.textContent = `${compatVal}%`;
                badgeWrap.appendChild(cb);
            }

            mhead.appendChild(left);
            mhead.appendChild(badgeWrap);
            meta.appendChild(mhead);

            if (Array.isArray(item.reasons) && item.reasons.length) {
                const rWrap = document.createElement("div");
                rWrap.className = "kf-reason-chips";
                item.reasons.slice(0, 3).forEach((r) => {
                    const rc = document.createElement("span");
                    rc.className = "kf-badge";
                    rc.textContent = String(r);
                    rWrap.appendChild(rc);
                });
                meta.appendChild(rWrap);
            }

            const acts = document.createElement("div");
            acts.className = "kf-pairing-actions";

            const tryBtn = document.createElement("button");
            tryBtn.type = "button";
            tryBtn.className = "kf-btn kf-btn-sm";
            tryBtn.textContent = "Try in Playground";
            tryBtn.addEventListener("click", () => {
                if (candIsAr && !srcIsAr) {
                    playState.headingId = String(srcFam.id);
                    playState.arabicId = String(cand.id);
                    playState.mockup = "bilingual";
                } else if (srcIsAr && !candIsAr) {
                    playState.arabicId = String(srcFam.id);
                    playState.headingId = String(cand.id);
                    playState.mockup = "bilingual";
                } else {
                    playState.headingId = String(srcFam.id);
                    playState.bodyId = String(cand.id);
                }
                activeTab = "playground";
                syncTabs();
                renderModalBody();
            });

            const pinBtn = document.createElement("button");
            pinBtn.type = "button";
            pinBtn.className = "kf-btn kf-btn-sm" + (isPinned(cand.id) ? " kf-btn-primary" : "");
            pinBtn.textContent = isPinned(cand.id) ? "Pinned ✓" : "Pin";
            pinBtn.addEventListener("click", () => {
                togglePin(cand);
                const on = isPinned(cand.id);
                pinBtn.textContent = on ? "Pinned ✓" : "Pin";
                pinBtn.classList.toggle("kf-btn-primary", on);
            });

            const actBtn = document.createElement("button");
            actBtn.type = "button";
            actBtn.className = "kf-btn kf-btn-primary kf-btn-sm";
            actBtn.textContent = "Activate Pair";
            actBtn.addEventListener("click", async () => {
                if (!ctx?.activateFamily) return;
                actBtn.disabled = true;
                actBtn.textContent = "Activating…";
                let ok = 0;
                try { if (await ctx.activateFamily(srcFam)) ok++; } catch {}
                try { if (await ctx.activateFamily(cand)) ok++; } catch {}
                actBtn.disabled = false;
                actBtn.textContent = ok === 2 ? "Activated ✓" : "Activate Pair";
                ctx?.toast?.(`Activated ${ok}/2 fonts (${srcFam.family} + ${cand.family})`);
            });

            acts.appendChild(tryBtn);
            acts.appendChild(pinBtn);
            acts.appendChild(actBtn);
            meta.appendChild(acts);

            card.appendChild(meta);
            grid.appendChild(card);
        }

        host.appendChild(grid);
    }

    function renderPairingsTab(body, foot) {
        const pool = getPlaygroundPool();
        if (!pairState.sourceId || !findFamilyById(pairState.sourceId)) {
            const pref = focusFamForPairings || ctx?.state?.currentFamily || pool[0];
            pairState.sourceId = pref ? String(pref.id) : "";
        }

        const tb = document.createElement("div");
        tb.className = "kf-pairings-toolbar";

        const srcGroup = document.createElement("div");
        srcGroup.className = "kf-ctrl-group";
        const srcLbl = document.createElement("span");
        srcLbl.textContent = "Source font";

        const srcPickBtn = document.createElement("button");
        srcPickBtn.type = "button";
        srcPickBtn.className = "kf-btn kf-btn-sm";
        srcPickBtn.style.minWidth = "180px";
        srcPickBtn.style.justifyContent = "space-between";
        const syncSrcLabel = () => {
            const sf = findFamilyById(pairState.sourceId);
            srcPickBtn.textContent = `${sf ? sf.family : "Choose font…"} ▾`;
        };
        syncSrcLabel();
        srcPickBtn.addEventListener("click", () => {
            openFontPicker(srcPickBtn, {
                selectedId: pairState.sourceId,
                placeholder: "Search any of 70k fonts…",
                onSelect: (fam) => {
                    pairState.sourceId = String(fam.id);
                    syncSrcLabel();
                    fetchPairings(body);
                },
            });
        });

        srcGroup.appendChild(srcLbl);
        srcGroup.appendChild(srcPickBtn);
        tb.appendChild(srcGroup);

        const modeSeg = document.createElement("div");
        modeSeg.className = "kf-seg";
        [
            ["bilingual", "Arabic ↔ Latin Bilingual"],
            ["contrast", "Heading ↔ Body Contrast"],
            ["similar", "Visual Twins"],
        ].forEach(([val, lbl]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = lbl;
            b.classList.toggle("active", pairState.mode === val);
            b.addEventListener("click", () => {
                pairState.mode = val;
                modeSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                fetchPairings(body);
            });
            modeSeg.appendChild(b);
        });
        tb.appendChild(modeSeg);
        body.appendChild(tb);

        const resHost = document.createElement("div");
        resHost.id = "kf-pairings-results";
        body.appendChild(resHost);

        const fInfo = document.createElement("span");
        fInfo.className = "kf-modal-sub";
        fInfo.textContent = "Curated typographic pairings & optical matches";
        foot.appendChild(fInfo);

        fetchPairings(body);
    }

    function renderModalBody() {
        closeFontPicker();
        if (!backdropEl) return;
        const body = backdropEl.querySelector("#kf-studio-body");
        const foot = backdropEl.querySelector("#kf-studio-foot");
        if (!body || !foot) return;
        body.innerHTML = "";
        foot.innerHTML = "";

        if (activeTab === "compare") renderCompareTab(body, foot);
        else if (activeTab === "playground") renderPlaygroundTab(body, foot);
        else renderPairingsTab(body, foot);
    }

    function init(sharedCtx) {
        ctx = sharedCtx || {};
        loadSavedPins();
        ensureTray();
        renderTray();
    }

    window.KhototiFeatures = window.KhototiFeatures || {};
    window.KhototiFeatures.comparePair = {
        init,
        togglePin,
        isPinned,
        getPinned,
        refreshTray,
        openStudio,
        openPairingsFor,
        loadPairing,
    };
})();
