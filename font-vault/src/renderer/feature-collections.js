(() => {
    "use strict";

    const ROLES = ["", "Heading", "Subhead", "Body", "Accent", "Arabic"];
    const DEFAULT_PALETTE = ["#18181b", "#52525b", "#a1a1aa", "#f4f4f5"];
    const PALETTE_STORE_KEY = "kf_col_palettes";

    let ctx = null;
    let collections = [];
    let selectedId = "";
    let editingProject = false;
    let confirmDeleteId = "";
    let confirmDeleteTimer = 0;
    let focusMode = false;
    let lastStatusByCol = new Map();
    let activeFilterColId = "";

    let popoverEl = null;
    let popoverOutsideHandler = null;
    let popoverKeyHandler = null;

    let backdropEl = null;
    let quickStripEl = null;

    function formatFontFamilyCss(name) {
        if (!name) return "";
        const s = String(name).trim();
        if (!s) return "";
        if (s.includes(",") || s.startsWith('"') || s.startsWith("'")) return s;
        return `"${s}", sans-serif`;
    }

    function ensureFontCss(fam) {
        if (!fam) return "";
        try {
            return formatFontFamilyCss(ctx?.ensureFontLoaded?.(fam));
        } catch {
            return "";
        }
    }

    function getAllCatalogFamilies() {
        const st = ctx?.state;
        if (!st) return [];
        if (Array.isArray(st.families) && st.families.length) return st.families;
        if (st.v8ById && st.v8ById.size) return [...st.v8ById.values()];
        return [];
    }

    function findFamilyById(id) {
        if (!id) return null;
        const sid = String(id);
        const st = ctx?.state;
        if (st) {
            if (st.v8ById && st.v8ById.has(sid)) return st.v8ById.get(sid);
            if (st.v8ById && st.v8ById.has(`v8_${sid}`)) return st.v8ById.get(`v8_${sid}`);
            // Prefer merged catalog+local entry in st.families so foundry/metadata matches Browse cards
            if (Array.isArray(st.families)) {
                const hit = st.families.find((f) => f && (f.id === sid || f.canonicalId === sid || f.localVaultId === sid));
                if (hit) return hit;
            }
            if (st.localById && st.localById.has(sid)) {
                const loc = st.localById.get(sid);
                if (loc?.canonicalId && st.v8ById?.has(`v8_${loc.canonicalId}`)) return st.v8ById.get(`v8_${loc.canonicalId}`);
                return loc;
            }
        }
        return null;
    }

    function loadLocalPalettes() {
        try {
            const raw = JSON.parse(localStorage.getItem(PALETTE_STORE_KEY) || "{}");
            return raw && typeof raw === "object" ? raw : {};
        } catch {
            return {};
        }
    }

    function saveLocalPalette(colId, palette) {
        try {
            const map = loadLocalPalettes();
            map[colId] = palette;
            localStorage.setItem(PALETTE_STORE_KEY, JSON.stringify(map));
        } catch {}
    }

    function getColPalette(col) {
        if (Array.isArray(col?.palette) && col.palette.length === 4) {
            return col.palette.map((c, i) => (/^#[0-9a-f]{6}$/i.test(String(c || "")) ? String(c) : DEFAULT_PALETTE[i]));
        }
        const local = loadLocalPalettes();
        if (Array.isArray(local[col?.id]) && local[col.id].length === 4) {
            return local[col.id].map((c, i) => (/^#[0-9a-f]{6}$/i.test(String(c || "")) ? String(c) : DEFAULT_PALETTE[i]));
        }
        return DEFAULT_PALETTE.slice();
    }

    function setCollections(list) {
        const prevActiveId = activeFilterColId;
        const prevCol = prevActiveId ? collections.find((c) => c.id === prevActiveId) : null;
        const prevIdsKey = prevCol && Array.isArray(prevCol.familyIds) ? prevCol.familyIds.join(",") : "";

        collections = Array.isArray(list) ? list : [];
        if (ctx?.state) ctx.state.collections = collections;

        if (activeFilterColId) {
            const nextCol = collections.find((c) => c.id === activeFilterColId);
            if (!nextCol) {
                activeFilterColId = "";
                if (typeof ctx?.applyBrowseFilter === "function" && ctx?.state?.collectionId === prevActiveId) {
                    ctx.applyBrowseFilter({ collectionId: "", collectionFamilyIds: null });
                }
            } else {
                const nextIdsKey = Array.isArray(nextCol.familyIds) ? nextCol.familyIds.join(",") : "";
                if (nextIdsKey !== prevIdsKey && typeof ctx?.applyBrowseFilter === "function" && ctx?.state?.collectionId === activeFilterColId) {
                    ctx.applyBrowseFilter({
                        collectionId: activeFilterColId,
                        collectionFamilyIds: Array.isArray(nextCol.familyIds) ? nextCol.familyIds.slice() : [],
                    });
                }
            }
        }
        renderQuickStrip();
        try {
            window.dispatchEvent(new CustomEvent("kf:collections-changed", { detail: { collections } }));
        } catch {}
    }

    async function refresh() {
        if (!window.fontVault?.v9ListCollections) {
            renderQuickStrip();
            return collections;
        }
        try {
            const res = await window.fontVault.v9ListCollections();
            if (res?.ok && Array.isArray(res.collections)) {
                setCollections(res.collections);
            }
        } catch {}
        return collections;
    }

    function getCollectionsForFont(famId) {
        if (!famId) return [];
        const sid = String(famId);
        return collections.filter((c) => Array.isArray(c.familyIds) && c.familyIds.includes(sid));
    }

    // ==================== SIDEBAR PROJECTS FILTER (RELOCATED FROM BROWSE TOOLBAR) ====================
    function ensureQuickStrip() {
        const acc = document.getElementById("acc-projects");
        let el = document.getElementById("kf-col-quick-strip");
        if (el && el.isConnected) {
            quickStripEl = el;
            return quickStripEl;
        }
        if (acc) {
            const body = acc.querySelector(".af-acc-body") || acc;
            el = document.createElement("div");
            el.id = "kf-col-quick-strip";
            el.className = "kf-col-sidebar-list";
            el.setAttribute("role", "region");
            el.setAttribute("aria-label", "Filter by project collection");
            body.appendChild(el);
            quickStripEl = el;
            return quickStripEl;
        }
        return null;
    }

    function applyCollectionFilter(colId) {
        activeFilterColId = colId || "";
        renderQuickStrip();
        try {
            window.dispatchEvent(new CustomEvent("kf:collection-filter-changed", { detail: { collectionId: activeFilterColId } }));
        } catch {}
        if (typeof ctx?.applyBrowseFilter === "function") {
            const col = collections.find((c) => c.id === activeFilterColId);
            ctx.applyBrowseFilter({
                collectionId: activeFilterColId,
                collectionFamilyIds: col && Array.isArray(col.familyIds) ? col.familyIds.slice() : null,
            });
        }
    }

    function renderQuickStrip() {
        const el = ensureQuickStrip();
        const acc = document.getElementById("acc-projects");
        if (!el) return;
        if (!collections.length) {
            if (acc) acc.classList.add("hidden");
            el.innerHTML = "";
            return;
        }
        if (acc) acc.classList.remove("hidden");
        el.innerHTML = "";

        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "af-tag-pill" + (!activeFilterColId ? " active" : "");
        allBtn.textContent = "All Fonts";
        allBtn.addEventListener("click", () => applyCollectionFilter(""));
        el.appendChild(allBtn);

        for (const col of collections) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "af-tag-pill" + (activeFilterColId === col.id ? " active" : "");
            const cnt = Array.isArray(col.familyIds) ? col.familyIds.length : 0;
            b.textContent = `${col.name} (${cnt})`;
            b.title = col.description || col.name;
            b.addEventListener("click", () => {
                applyCollectionFilter(activeFilterColId === col.id ? "" : col.id);
            });
            el.appendChild(b);
        }
    }

    // ==================== QUICK-ADD POPOVER ====================
    function closeQuickAddPopover() {
        if (popoverEl) {
            popoverEl.remove();
            popoverEl = null;
        }
        if (popoverOutsideHandler) {
            document.removeEventListener("mousedown", popoverOutsideHandler, true);
            popoverOutsideHandler = null;
        }
        if (popoverKeyHandler) {
            document.removeEventListener("keydown", popoverKeyHandler, true);
            popoverKeyHandler = null;
        }
    }

    async function updateRoleForCollection(colId, famId, role) {
        if (typeof window.fontVault?.v9UpdateCollectionRole === "function") {
            return window.fontVault.v9UpdateCollectionRole(colId, famId, role);
        }
        if (typeof window.fontVault?.v9SetCollectionMember === "function") {
            return window.fontVault.v9SetCollectionMember(colId, famId, true, role);
        }
        return null;
    }

    async function openQuickAddPopover(fam, anchorEl) {
        if (!fam || !fam.id) return;
        closeQuickAddPopover();
        if (!collections.length) await refresh();

        const famIdStr = String(fam.id);

        const pop = document.createElement("div");
        pop.id = "kf-col-popover";
        pop.className = "kf-col-popover";
        pop.setAttribute("role", "dialog");
        pop.setAttribute("aria-label", `Add ${fam.family || "font"} to project`);

        const head = document.createElement("div");
        head.className = "kf-col-pop-head";
        const title = document.createElement("div");
        title.className = "kf-col-pop-title";
        title.textContent = `Projects · ${fam.family || famIdStr}`;
        title.title = fam.family || famIdStr;
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        closeBtn.textContent = "×";
        closeBtn.setAttribute("aria-label", "Close");
        closeBtn.addEventListener("click", closeQuickAddPopover);
        head.appendChild(title);
        head.appendChild(closeBtn);
        pop.appendChild(head);

        // Role selector — changing it immediately updates already-checked projects
        const roleRow = document.createElement("div");
        roleRow.className = "kf-col-pop-role";
        const roleLbl = document.createElement("span");
        roleLbl.textContent = "Assign role";
        const roleSel = document.createElement("select");
        roleSel.className = "kf-select";
        roleSel.style.height = "26px";
        roleSel.style.fontSize = "12px";
        ROLES.forEach((r) => {
            const o = document.createElement("option");
            o.value = r;
            o.textContent = r || "No role";
            roleSel.appendChild(o);
        });
        const firstChecked = collections.find((c) => Array.isArray(c.familyIds) && c.familyIds.includes(famIdStr));
        const preRole = firstChecked?.roles?.[famIdStr] || (fam.supports_arabic ? "Arabic" : "");
        roleSel.value = ROLES.includes(preRole) ? preRole : "";

        roleRow.appendChild(roleLbl);
        roleRow.appendChild(roleSel);
        pop.appendChild(roleRow);

        const listEl = document.createElement("div");
        listEl.className = "kf-col-pop-list";
        pop.appendChild(listEl);

        roleSel.addEventListener("change", async () => {
            const newRole = roleSel.value;
            const checkedCols = collections.filter((c) => Array.isArray(c.familyIds) && c.familyIds.includes(famIdStr));
            if (!checkedCols.length) return;
            roleSel.disabled = true;
            let latestCols = null;
            let updated = 0;
            for (const col of checkedCols) {
                try {
                    const res = await updateRoleForCollection(col.id, famIdStr, newRole);
                    if (res?.ok && Array.isArray(res.collections)) {
                        latestCols = res.collections;
                        updated++;
                    }
                } catch {}
            }
            roleSel.disabled = false;
            if (latestCols) setCollections(latestCols);
            if (updated > 0) {
                ctx?.toast?.(`Updated role to ${newRole || "None"} in ${updated} ${updated === 1 ? "project" : "projects"}`);
                renderPopList();
            }
        });

        const renderPopList = () => {
            listEl.innerHTML = "";
            if (!collections.length) {
                const em = document.createElement("div");
                em.style.padding = "14px 8px";
                em.style.textAlign = "center";
                em.style.fontSize = "12px";
                em.style.color = "var(--ink-muted)";
                em.textContent = "No projects yet — create one below.";
                listEl.appendChild(em);
                return;
            }
            for (const col of collections) {
                const hasFont = Array.isArray(col.familyIds) && col.familyIds.includes(famIdStr);
                const existingRole = col.roles && col.roles[famIdStr] ? col.roles[famIdStr] : "";

                const row = document.createElement("label");
                row.className = "kf-col-pop-row";

                const left = document.createElement("span");
                left.className = "kf-col-pop-row-left";

                const chk = document.createElement("input");
                chk.type = "checkbox";
                chk.checked = hasFont;
                chk.addEventListener("change", async () => {
                    if (!window.fontVault?.v9SetCollectionMember) return;
                    chk.disabled = true;
                    const res = await window.fontVault.v9SetCollectionMember(
                        col.id,
                        famIdStr,
                        chk.checked,
                        chk.checked ? (roleSel.value || existingRole || "") : ""
                    );
                    chk.disabled = false;
                    if (res?.ok && Array.isArray(res.collections)) {
                        setCollections(res.collections);
                        ctx?.toast?.(chk.checked ? `Added to ${col.name}` : `Removed from ${col.name}`);
                        renderPopList();
                    }
                });

                const nm = document.createElement("span");
                nm.className = "kf-col-pop-row-name";
                nm.textContent = col.name;

                left.appendChild(chk);
                left.appendChild(nm);
                row.appendChild(left);

                if (existingRole) {
                    const rp = document.createElement("span");
                    rp.className = "kf-role-pill";
                    rp.textContent = existingRole;
                    row.appendChild(rp);
                } else {
                    const cnt = document.createElement("span");
                    cnt.className = "kf-badge";
                    cnt.textContent = String((col.familyIds || []).length);
                    row.appendChild(cnt);
                }

                listEl.appendChild(row);
            }
        };
        renderPopList();

        // Inline New Project form
        const createForm = document.createElement("form");
        createForm.className = "kf-col-pop-create";
        const newInput = document.createElement("input");
        newInput.type = "text";
        newInput.className = "kf-input";
        newInput.style.height = "28px";
        newInput.placeholder = "New project…";
        newInput.maxLength = 80;

        const createBtn = document.createElement("button");
        createBtn.type = "submit";
        createBtn.className = "kf-btn kf-btn-primary kf-btn-sm";
        createBtn.style.height = "28px";
        createBtn.textContent = "Create";

        createForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const name = newInput.value.trim();
            if (!name || !window.fontVault?.v9CreateCollection) return;
            createBtn.disabled = true;
            const res = await window.fontVault.v9CreateCollection(name, "");
            if (res?.ok) {
                if (Array.isArray(res.collections)) setCollections(res.collections);
                if (res.collectionId && window.fontVault.v9SetCollectionMember) {
                    const addRes = await window.fontVault.v9SetCollectionMember(
                        res.collectionId,
                        famIdStr,
                        true,
                        roleSel.value || ""
                    );
                    if (addRes?.ok && Array.isArray(addRes.collections)) {
                        setCollections(addRes.collections);
                    }
                }
                newInput.value = "";
                ctx?.toast?.(`Created "${name}" and added ${fam.family || "font"}`);
                renderPopList();
            } else {
                ctx?.toast?.(res?.error || "Could not create project");
            }
            createBtn.disabled = false;
        });

        createForm.appendChild(newInput);
        createForm.appendChild(createBtn);
        pop.appendChild(createForm);

        const foot = document.createElement("div");
        foot.className = "kf-col-pop-foot";
        const mgrBtn = document.createElement("button");
        mgrBtn.type = "button";
        mgrBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        mgrBtn.textContent = "Manage Projects…";
        mgrBtn.addEventListener("click", () => {
            closeQuickAddPopover();
            openManager();
        });
        foot.appendChild(mgrBtn);
        pop.appendChild(foot);

        document.body.appendChild(pop);
        popoverEl = pop;

        const rect = anchorEl?.getBoundingClientRect?.() || { left: window.innerWidth / 2 - 140, bottom: 120, top: 120, right: window.innerWidth / 2 };
        const popRect = pop.getBoundingClientRect();
        let left = rect.left;
        let top = rect.bottom + 6;
        if (left + popRect.width > window.innerWidth - 12) left = Math.max(12, window.innerWidth - popRect.width - 12);
        if (top + popRect.height > window.innerHeight - 12) top = Math.max(12, rect.top - popRect.height - 6);
        pop.style.left = `${Math.round(Math.max(12, left))}px`;
        pop.style.top = `${Math.round(Math.max(12, top))}px`;

        popoverOutsideHandler = (e) => {
            if (!popoverEl) return;
            if (popoverEl.contains(e.target) || (anchorEl && anchorEl.contains && anchorEl.contains(e.target))) return;
            closeQuickAddPopover();
        };
        popoverKeyHandler = (e) => {
            if (e.key === "Escape") closeQuickAddPopover();
        };
        setTimeout(() => {
            if (!popoverEl) return;
            document.addEventListener("mousedown", popoverOutsideHandler, true);
            document.addEventListener("keydown", popoverKeyHandler, true);
        }, 0);
    }

    // ==================== COLLECTIONS MANAGER MODAL ====================
    function closeManager() {
        clearTimeout(confirmDeleteTimer);
        if (!backdropEl) return;
        backdropEl.classList.add("hidden");
        editingProject = false;
        confirmDeleteId = "";
    }

    function ensureManagerModal() {
        if (backdropEl) return backdropEl;
        backdropEl = document.createElement("div");
        backdropEl.id = "kf-collections-modal";
        backdropEl.className = "kf-modal-backdrop hidden";
        backdropEl.setAttribute("role", "dialog");
        backdropEl.setAttribute("aria-modal", "true");
        backdropEl.setAttribute("aria-label", "Project Collections & Brand Kits");

        let downOnBackdrop = false;
        backdropEl.addEventListener("mousedown", (e) => {
            downOnBackdrop = e.target === backdropEl;
        });
        backdropEl.addEventListener("click", (e) => {
            if (downOnBackdrop && e.target === backdropEl) closeManager();
            downOnBackdrop = false;
        });

        const modal = document.createElement("div");
        modal.className = "kf-modal";

        const head = document.createElement("div");
        head.className = "kf-modal-head";
        const tg = document.createElement("div");
        tg.className = "kf-modal-title-group";
        const h2 = document.createElement("h2");
        h2.className = "kf-modal-title";
        h2.textContent = "Project Collections & Brand Kits";
        const sub = document.createElement("span");
        sub.className = "kf-modal-sub";
        sub.textContent = "Organize client type systems, Focus-mode activate in Adobe & export packages";
        tg.appendChild(h2);
        tg.appendChild(sub);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "kf-modal-close";
        closeBtn.setAttribute("aria-label", "Close collections");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", closeManager);

        head.appendChild(tg);
        head.appendChild(closeBtn);
        modal.appendChild(head);

        const layout = document.createElement("div");
        layout.className = "kf-col-layout";
        layout.id = "kf-col-layout";
        modal.appendChild(layout);

        backdropEl.appendChild(modal);
        document.body.appendChild(backdropEl);

        document.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || !backdropEl || backdropEl.classList.contains("hidden")) return;
            if (document.querySelector("#kf-cmdk-backdrop:not(.hidden), #kf-col-popover:not(.hidden), #kf-crop-modal:not(.hidden)")) return;
            closeManager();
        });

        return backdropEl;
    }

    function searchCatalogForAdd(query, excludeIds = new Set(), limit = 25) {
        const all = getAllCatalogFamilies();
        const q = String(query || "").trim().toLowerCase();
        if (!q) return [];
        const tokens = q.split(/\s+/).filter(Boolean);
        const STYLE_KW = new Set(["serif", "sans", "slab", "script", "monospace", "mono", "handwritten", "blackletter", "display", "kufi", "naskh", "thuluth", "diwani", "ruqah", "nastaliq", "arabic"]);
        const isPureStyle = tokens.length === 1 && STYLE_KW.has(q);
        const scored = [];
        for (let i = 0; i < all.length; i++) {
            const f = all[i];
            if (!f || !f.id || !f.family || excludeIds.has(String(f.id))) continue;
            const n = String(f.family).toLowerCase();
            const fnd = String(f.foundry || "").toLowerCase();
            const catList = Array.isArray(f.categories) ? f.categories.map((c) => String(c).toLowerCase()) : [];
            const arList = Array.isArray(f.arStyles) && f.arStyles.length ? f.arStyles : (Array.isArray(f.arabicStyles) ? f.arabicStyles : []);
            const hay = `${n} ${fnd} ${catList.join(" ")} ${arList.join(" ").toLowerCase()}`;
            let ok = true;
            let score = 0;
            for (const tok of tokens) {
                const isStyleTok = STYLE_KW.has(tok);
                const exactCat = catList.some((c) => c === tok || (tok === "sans" && c === "sans serif") || (tok === "slab" && c === "slab serif") || (tok === "mono" && c === "monospace"));
                const exactAr = arList.some((a) => String(a).toLowerCase().includes(tok));
                const arMatch = tok === "arabic" && Boolean(f.supports_arabic || f.script === "AR" || f.script === "AR/EN");
                if (!hay.includes(tok) && !exactCat && !exactAr && !arMatch) { ok = false; break; }
                if (n === tok) score += 160;
                else if (n.startsWith(tok + " ") || n.startsWith(tok + "-")) score += 110;
                else if (!isStyleTok && n.startsWith(tok)) score += 85;
                else if (exactCat || exactAr || arMatch) score += isPureStyle ? 95 : 55;
                else if (n.includes(" " + tok)) score += 45;
                else if (n.includes(tok)) score += isStyleTok ? 18 : 30;
                else if (fnd.includes(tok)) score += 20;
                else score += 10;
                if ((exactCat || exactAr) && n.includes(tok)) score += 28;
            }
            if (!ok) continue;
            if (n === q) score += 220;
            else if (!isPureStyle && n.startsWith(q)) score += 95;
            const pop = Math.max(Number(f.popularity?.score || f.popScore || 0), Number(f.popularity?.arabicScore || f.arabicScore || 0));
            if (pop > 0) score += Math.min(75, pop * 0.75);
            const isJunkRepack =
                /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|typeface\s+cyrillic|bundle|megapack|superpack)\b/i.test(n) ||
                /\(\s*\d+x?\s*(?:otf|ttf|woff2?|fonts?)\s*\)/i.test(n) ||
                /\s+free$/i.test(n);
            if (isJunkRepack && !/\b(cyrillic|free|bundle)\b/.test(q)) score -= 140;
            scored.push({ f, score });
        }
        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, limit).map((s) => s.f);
    }

    function renderManager() {
        if (!backdropEl) return;
        const layout = backdropEl.querySelector("#kf-col-layout");
        if (!layout) return;
        layout.innerHTML = "";

        if (!selectedId || !collections.some((c) => c.id === selectedId)) {
            selectedId = collections[0]?.id || "";
        }
        const activeCol = collections.find((c) => c.id === selectedId) || null;

        // Left Sidebar
        const sidebar = document.createElement("aside");
        sidebar.className = "kf-col-sidebar";

        const listWrap = document.createElement("div");
        listWrap.className = "kf-col-sidebar-list";

        if (!collections.length) {
            const em = document.createElement("div");
            em.style.padding = "18px 10px";
            em.style.fontSize = "12.5px";
            em.style.color = "var(--ink-muted)";
            em.textContent = "No projects yet. Create your first brand kit below.";
            listWrap.appendChild(em);
        } else {
            for (const col of collections) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "kf-col-item" + (col.id === selectedId ? " active" : "");

                const nm = document.createElement("span");
                nm.className = "kf-col-item-name";
                nm.textContent = col.name;

                const cnt = document.createElement("span");
                cnt.className = "kf-badge";
                cnt.textContent = String((col.familyIds || []).length);

                btn.appendChild(nm);
                btn.appendChild(cnt);
                btn.addEventListener("click", () => {
                    selectedId = col.id;
                    editingProject = false;
                    confirmDeleteId = "";
                    renderManager();
                });
                listWrap.appendChild(btn);
            }
        }
        sidebar.appendChild(listWrap);

        // "+ New Project" form
        const newForm = document.createElement("form");
        newForm.className = "kf-col-new-form";

        const newTitle = document.createElement("div");
        newTitle.style.fontSize = "11px";
        newTitle.style.fontWeight = "600";
        newTitle.style.letterSpacing = "0.04em";
        newTitle.style.textTransform = "uppercase";
        newTitle.style.color = "var(--ink-muted)";
        newTitle.textContent = "+ New Project";

        const nameInp = document.createElement("input");
        nameInp.type = "text";
        nameInp.className = "kf-input";
        nameInp.placeholder = "Project or client name";
        nameInp.maxLength = 80;

        const descInp = document.createElement("input");
        descInp.type = "text";
        descInp.className = "kf-input";
        descInp.placeholder = "Optional description…";
        descInp.maxLength = 160;

        const addBtn = document.createElement("button");
        addBtn.type = "submit";
        addBtn.className = "kf-btn kf-btn-primary";
        addBtn.textContent = "Create Project";

        newForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const nm = nameInp.value.trim();
            if (!nm || !window.fontVault?.v9CreateCollection) return;
            addBtn.disabled = true;
            const res = await window.fontVault.v9CreateCollection(nm, descInp.value.trim());
            addBtn.disabled = false;
            if (res?.ok) {
                if (Array.isArray(res.collections)) setCollections(res.collections);
                if (res.collectionId) selectedId = res.collectionId;
                nameInp.value = "";
                descInp.value = "";
                ctx?.toast?.(`Created project "${nm}"`);
                renderManager();
            } else {
                ctx?.toast?.(res?.error || "Failed to create project");
            }
        });

        newForm.appendChild(newTitle);
        newForm.appendChild(nameInp);
        newForm.appendChild(descInp);
        newForm.appendChild(addBtn);
        sidebar.appendChild(newForm);
        layout.appendChild(sidebar);

        // Right Workspace
        const main = document.createElement("div");
        main.className = "kf-col-main";

        if (!activeCol) {
            const empty = document.createElement("div");
            empty.className = "kf-empty";
            const t = document.createElement("div");
            t.className = "kf-empty-title";
            t.textContent = "Select or create a project collection";
            const p = document.createElement("div");
            p.textContent = "Group fonts by client, campaign, or brand kit to activate together in Adobe or export a .zip handoff package.";
            empty.appendChild(t);
            empty.appendChild(p);
            main.appendChild(empty);
            layout.appendChild(main);
            return;
        }

        const famIds = Array.isArray(activeCol.familyIds) ? activeCol.familyIds : [];

        // Workspace Header
        const wsHead = document.createElement("div");
        wsHead.className = "kf-col-ws-head";

        const headLeft = document.createElement("div");
        headLeft.style.minWidth = "0";
        const h3 = document.createElement("h3");
        h3.className = "kf-col-ws-title";
        h3.textContent = activeCol.name;
        headLeft.appendChild(h3);
        if (activeCol.description) {
            const desc = document.createElement("p");
            desc.className = "kf-col-ws-desc";
            desc.textContent = activeCol.description;
            headLeft.appendChild(desc);
        }

        const headRight = document.createElement("div");
        headRight.style.display = "flex";
        headRight.style.gap = "6px";
        headRight.style.flexShrink = "0";

        const openPairBtn = document.createElement("button");
        openPairBtn.type = "button";
        openPairBtn.className = "kf-btn kf-btn-sm";
        openPairBtn.textContent = "Open in Pairing Studio";
        openPairBtn.disabled = famIds.length === 0;
        openPairBtn.addEventListener("click", () => {
            const roles = activeCol.roles || {};
            const fams = famIds.map(findFamilyById).filter(Boolean);
            let headingId = "";
            let bodyId = "";
            let arabicId = "";
            for (const fid of famIds) {
                const r = String(roles[fid] || "").toLowerCase();
                if (r === "heading" && !headingId) headingId = fid;
                else if (r === "body" && !bodyId) bodyId = fid;
                else if (r === "arabic" && !arabicId) arabicId = fid;
            }
            if (!headingId && fams[0]) headingId = String(fams[0].id);
            if (!bodyId) {
                const b = fams.find((f) => String(f.id) !== headingId && !f.supports_arabic) || fams[1] || fams[0];
                if (b) bodyId = String(b.id);
            }
            if (!arabicId) {
                const ar = fams.find((f) => f.supports_arabic);
                if (ar) arabicId = String(ar.id);
            }
            closeManager();
            window.KhototiFeatures?.comparePair?.loadPairing?.(
                { headingId, bodyId, arabicId },
                fams.slice(0, 4)
            );
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "kf-btn kf-btn-sm";
        editBtn.textContent = editingProject ? "Cancel" : "Rename";
        editBtn.addEventListener("click", () => {
            editingProject = !editingProject;
            renderManager();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "kf-btn kf-btn-sm" + (confirmDeleteId === activeCol.id ? " kf-btn-primary" : " kf-btn-ghost");
        delBtn.textContent = confirmDeleteId === activeCol.id ? "Confirm Delete" : "Delete";
        delBtn.addEventListener("click", async () => {
            if (confirmDeleteId !== activeCol.id) {
                confirmDeleteId = activeCol.id;
                clearTimeout(confirmDeleteTimer);
                confirmDeleteTimer = setTimeout(() => {
                    if (confirmDeleteId === activeCol.id) {
                        confirmDeleteId = "";
                        if (backdropEl && !backdropEl.classList.contains("hidden")) renderManager();
                    }
                }, 4000);
                renderManager();
                return;
            }
            clearTimeout(confirmDeleteTimer);
            if (!window.fontVault?.v9DeleteCollection) return;
            delBtn.disabled = true;
            const res = await window.fontVault.v9DeleteCollection(activeCol.id);
            confirmDeleteId = "";
            if (res?.ok && Array.isArray(res.collections)) {
                setCollections(res.collections);
                selectedId = collections[0]?.id || "";
                ctx?.toast?.(`Deleted "${activeCol.name}"`);
                renderManager();
            } else {
                delBtn.disabled = false;
                ctx?.toast?.(res?.error || "Could not delete project");
            }
        });

        headRight.appendChild(openPairBtn);
        headRight.appendChild(editBtn);
        headRight.appendChild(delBtn);
        wsHead.appendChild(headLeft);
        wsHead.appendChild(headRight);
        main.appendChild(wsHead);

        // Brand Kit Swatches (4 compact editable hex swatches)
        const palette = getColPalette(activeCol);
        const swatchRow = document.createElement("div");
        swatchRow.className = "kf-col-swatches-row";
        const swLbl = document.createElement("span");
        swLbl.className = "kf-col-swatches-lbl";
        swLbl.textContent = "Brand Swatches";
        swatchRow.appendChild(swLbl);

        palette.forEach((hex, idx) => {
            const sw = document.createElement("label");
            sw.className = "kf-col-swatch";
            sw.title = "Click to change brand color swatch";

            const dot = document.createElement("span");
            dot.className = "kf-col-swatch-dot";
            dot.style.background = hex;

            const code = document.createElement("span");
            code.textContent = hex.toUpperCase();

            const picker = document.createElement("input");
            picker.type = "color";
            picker.value = hex;
            picker.addEventListener("input", () => {
                dot.style.background = picker.value;
                code.textContent = picker.value.toUpperCase();
            });
            picker.addEventListener("change", async () => {
                const next = getColPalette(activeCol).slice();
                next[idx] = picker.value;
                palette[idx] = picker.value;
                activeCol.palette = next;
                saveLocalPalette(activeCol.id, next);
                if (typeof window.fontVault?.v9UpdateCollection === "function") {
                    try {
                        const res = await window.fontVault.v9UpdateCollection(activeCol.id, { palette: next });
                        if (res?.ok && Array.isArray(res.collections)) setCollections(res.collections);
                    } catch {}
                }
                ctx?.toast?.(`Updated swatch ${idx + 1} to ${picker.value.toUpperCase()}`);
            });

            sw.appendChild(dot);
            sw.appendChild(code);
            sw.appendChild(picker);
            swatchRow.appendChild(sw);
        });
        main.appendChild(swatchRow);

        // Inline Rename Bar
        if (editingProject) {
            const editForm = document.createElement("form");
            editForm.className = "kf-col-edit-bar";

            const rnName = document.createElement("input");
            rnName.type = "text";
            rnName.className = "kf-input";
            rnName.value = activeCol.name || "";
            rnName.placeholder = "Project name";
            rnName.style.flex = "1";
            rnName.style.minWidth = "160px";

            const rnDesc = document.createElement("input");
            rnDesc.type = "text";
            rnDesc.className = "kf-input";
            rnDesc.value = activeCol.description || "";
            rnDesc.placeholder = "Description";
            rnDesc.style.flex = "1.4";
            rnDesc.style.minWidth = "180px";

            const saveBtn = document.createElement("button");
            saveBtn.type = "submit";
            saveBtn.className = "kf-btn kf-btn-primary";
            saveBtn.textContent = "Save";

            editForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const nm = rnName.value.trim();
                if (!nm || !window.fontVault?.v9RenameCollection) return;
                saveBtn.disabled = true;
                const res = await window.fontVault.v9RenameCollection(activeCol.id, nm, rnDesc.value.trim());
                saveBtn.disabled = false;
                if (res?.ok && Array.isArray(res.collections)) {
                    setCollections(res.collections);
                    editingProject = false;
                    ctx?.toast?.("Updated project details");
                    renderManager();
                }
            });

            editForm.appendChild(rnName);
            editForm.appendChild(rnDesc);
            editForm.appendChild(saveBtn);
            main.appendChild(editForm);
        }

        // Batch Actions Bar + Focus Mode Checkbox
        const acts = document.createElement("div");
        acts.className = "kf-col-ws-actions";

        const actProjBtn = document.createElement("button");
        actProjBtn.type = "button";
        actProjBtn.className = "kf-btn kf-btn-primary";
        actProjBtn.textContent = "Activate Project in Adobe";
        actProjBtn.disabled = famIds.length === 0;
        actProjBtn.addEventListener("click", async () => {
            if (!window.fontVault?.v9ActivateCollection) return;
            actProjBtn.disabled = true;
            const orig = actProjBtn.textContent;
            actProjBtn.textContent = focusMode ? "Activating (Focus mode)…" : "Activating project…";
            try {
                const res = await window.fontVault.v9ActivateCollection(activeCol.id, {
                    downloadMissing: true,
                    deactivateOthers: focusMode,
                });
                if (res?.ok) {
                    if (res.map && ctx?.state) ctx.state.activationMap = res.map;
                    await ctx?.refreshVaultAndUi?.();
                    const aCnt = Array.isArray(res.activated) ? res.activated.length : Number(res.activated || 0);
                    const sCnt = Number(res.alreadyActive ?? 0);
                    const dCnt = Array.isArray(res.deactivated) ? res.deactivated.length : Number(res.deactivated || 0);
                    const mCnt = Number(
                        res.skippedMissing ??
                        ((Array.isArray(res.skipped) ? res.skipped.length : 0) + (Array.isArray(res.failed) ? res.failed.length : 0))
                    );
                    const summary = `Activated ${aCnt} · Already active ${sCnt} · Deactivated ${dCnt} · Missing ${mCnt}`;
                    lastStatusByCol.set(activeCol.id, summary);
                    ctx?.toast?.(summary);
                    renderManager();
                    return;
                } else {
                    ctx?.toast?.(res?.error || "Activation failed");
                }
            } catch (err) {
                ctx?.toast?.(err?.message || "Activation failed");
            }
            actProjBtn.disabled = famIds.length === 0;
            actProjBtn.textContent = orig;
        });

        const focusLbl = document.createElement("label");
        focusLbl.className = "kf-col-focus-label";
        const focusChk = document.createElement("input");
        focusChk.type = "checkbox";
        focusChk.checked = focusMode;
        focusChk.addEventListener("change", () => {
            focusMode = focusChk.checked;
        });
        const focusTxt = document.createElement("span");
        focusTxt.textContent = "Focus mode (deactivate other fonts)";
        focusLbl.appendChild(focusChk);
        focusLbl.appendChild(focusTxt);

        const deactProjBtn = document.createElement("button");
        deactProjBtn.type = "button";
        deactProjBtn.className = "kf-btn";
        deactProjBtn.textContent = "Deactivate Project";
        deactProjBtn.disabled = famIds.length === 0;
        deactProjBtn.addEventListener("click", async () => {
            if (!window.fontVault?.v9DeactivateCollection) return;
            deactProjBtn.disabled = true;
            const orig = deactProjBtn.textContent;
            deactProjBtn.textContent = "Deactivating…";
            try {
                const res = await window.fontVault.v9DeactivateCollection(activeCol.id);
                if (res?.ok) {
                    if (res.map && ctx?.state) ctx.state.activationMap = res.map;
                    await ctx?.refreshVaultAndUi?.();
                    const dCnt = Array.isArray(res.deactivated) ? res.deactivated.length : Number(res.deactivated || 0);
                    const summary = `Activated 0 · Already active 0 · Deactivated ${dCnt} · Missing 0`;
                    lastStatusByCol.set(activeCol.id, summary);
                    ctx?.toast?.(`Deactivated ${dCnt} fonts from ${activeCol.name}`);
                    renderManager();
                    return;
                } else {
                    ctx?.toast?.(res?.error || "Deactivation failed");
                }
            } catch (err) {
                ctx?.toast?.(err?.message || "Deactivation failed");
            }
            deactProjBtn.disabled = famIds.length === 0;
            deactProjBtn.textContent = orig;
        });

        const expBtn = document.createElement("button");
        expBtn.type = "button";
        expBtn.className = "kf-btn";
        expBtn.textContent = "Export Client Package (.zip)";
        expBtn.disabled = famIds.length === 0;
        expBtn.addEventListener("click", async () => {
            if (!window.fontVault?.v9ExportCollectionZip) return;
            expBtn.disabled = true;
            const orig = expBtn.textContent;
            expBtn.textContent = "Exporting .zip…";
            try {
                const res = await window.fontVault.v9ExportCollectionZip(activeCol.id);
                if (res?.canceled) {
                    // user canceled dialog
                } else if (res?.ok) {
                    const famsN = res.exportedCount ?? (Array.isArray(res.exportedFamilies) ? res.exportedFamilies.length : (typeof res.exportedFamilies === "number" ? res.exportedFamilies : 0));
                    const filesN = res.exportedFiles ?? 0;
                    const missN = Array.isArray(res.missingFamilies) ? res.missingFamilies.length : Number(res.missingFamilies || 0);
                    ctx?.toast?.(`Exported ${famsN} families (${filesN} files)${missN ? `, ${missN} missing locally` : ""} → ${res.zipPath}`);
                    if (res.zipPath && window.fontVault.revealPath) {
                        window.fontVault.revealPath(res.zipPath);
                    }
                } else {
                    ctx?.toast?.(res?.error || "Export failed");
                }
            } catch (err) {
                ctx?.toast?.(err?.message || "Export failed");
            }
            expBtn.disabled = famIds.length === 0;
            expBtn.textContent = orig;
        });

        acts.appendChild(actProjBtn);
        acts.appendChild(focusLbl);
        acts.appendChild(deactProjBtn);
        acts.appendChild(expBtn);
        main.appendChild(acts);

        // Status summary banner
        const lastStatus = lastStatusByCol.get(activeCol.id);
        if (lastStatus) {
            const banner = document.createElement("div");
            banner.className = "kf-col-status-banner";
            banner.textContent = lastStatus;
            main.appendChild(banner);
        }

        // In-Manager 70k Font Search & Add
        const addWrap = document.createElement("div");
        addWrap.className = "kf-col-add-wrap";

        const addInp = document.createElement("input");
        addInp.type = "text";
        addInp.className = "kf-input kf-col-add-input";
        addInp.placeholder = "Search all catalog fonts to add to this project…";
        addInp.spellcheck = false;
        addInp.autocomplete = "off";

        const addRoleSel = document.createElement("select");
        addRoleSel.className = "kf-select";
        addRoleSel.style.width = "108px";
        ROLES.forEach((r) => {
            const o = document.createElement("option");
            o.value = r;
            o.textContent = r || "Role…";
            addRoleSel.appendChild(o);
        });

        const addMenu = document.createElement("div");
        addMenu.className = "kf-col-add-menu hidden";

        const existingSet = new Set(famIds.map(String));

        addInp.addEventListener("input", () => {
            const q = addInp.value.trim();
            if (!q) {
                addMenu.classList.add("hidden");
                addMenu.innerHTML = "";
                return;
            }
            const hits = searchCatalogForAdd(q, existingSet, 24);
            addMenu.innerHTML = "";
            if (!hits.length) {
                const em = document.createElement("div");
                em.style.padding = "10px";
                em.style.fontSize = "12px";
                em.style.color = "var(--ink-muted)";
                em.textContent = "No matching fonts found.";
                addMenu.appendChild(em);
            } else {
                for (const f of hits) {
                    const row = document.createElement("button");
                    row.type = "button";
                    row.className = "kf-col-add-item";
                    const left = document.createElement("span");
                    left.textContent = `${f.family}${f.foundry ? ` · ${f.foundry}` : ""}`;
                    left.style.overflow = "hidden";
                    left.style.textOverflow = "ellipsis";
                    left.style.whiteSpace = "nowrap";
                    const badge = document.createElement("span");
                    badge.className = "kf-badge";
                    badge.textContent = f.supports_arabic ? "+ Add (AR)" : "+ Add";
                    row.appendChild(left);
                    row.appendChild(badge);
                    row.addEventListener("mousedown", async (e) => {
                        e.preventDefault();
                        if (!window.fontVault?.v9SetCollectionMember) return;
                        const role = addRoleSel.value || (f.supports_arabic ? "Arabic" : "");
                        const res = await window.fontVault.v9SetCollectionMember(activeCol.id, String(f.id), true, role);
                        if (res?.ok && Array.isArray(res.collections)) {
                            setCollections(res.collections);
                            ctx?.toast?.(`Added ${f.family} to ${activeCol.name}`);
                            renderManager();
                        }
                    });
                    addMenu.appendChild(row);
                }
            }
            addMenu.classList.remove("hidden");
        });

        addInp.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && !addMenu.classList.contains("hidden")) {
                e.preventDefault();
                e.stopPropagation();
                addMenu.classList.add("hidden");
            }
        });

        addInp.addEventListener("blur", () => {
            setTimeout(() => addMenu.classList.add("hidden"), 150);
        });

        addWrap.appendChild(addInp);
        addWrap.appendChild(addRoleSel);
        addWrap.appendChild(addMenu);
        main.appendChild(addWrap);

        // Font List
        if (famIds.length === 0) {
            const em = document.createElement("div");
            em.className = "kf-empty";
            const t = document.createElement("div");
            t.className = "kf-empty-title";
            t.textContent = "No fonts in this project yet";
            const p = document.createElement("div");
            p.textContent = "Use the search bar above or click the project icon on any font card to add typefaces here.";
            em.appendChild(t);
            em.appendChild(p);
            main.appendChild(em);
        } else {
            const flist = document.createElement("div");
            flist.className = "kf-col-font-list";

            for (const fid of famIds) {
                const fam = findFamilyById(fid) || { id: fid, family: fid, foundry: "" };
                const currentRole = (activeCol.roles && activeCol.roles[fid]) || "";

                const row = document.createElement("div");
                row.className = "kf-col-font-row";

                const info = document.createElement("div");
                info.style.minWidth = "0";

                const spec = document.createElement("div");
                spec.className = "kf-col-font-spec";
                const cssFam = ensureFontCss(fam);
                if (cssFam) spec.style.fontFamily = cssFam;
                if (fam.supports_arabic) {
                    spec.dir = "rtl";
                    spec.textContent = `${fam.family} — تصميم عربي معاصر`;
                } else {
                    spec.textContent = `${fam.family} — The quick brown fox`;
                }

                const meta = document.createElement("div");
                meta.className = "kf-col-font-meta";
                const nmStrong = document.createElement("strong");
                nmStrong.textContent = fam.family || fid;
                const fndSpan = document.createElement("span");
                fndSpan.textContent = fam.foundry || "Catalog";
                meta.appendChild(nmStrong);
                meta.appendChild(fndSpan);
                if (currentRole) {
                    const rp = document.createElement("span");
                    rp.className = "kf-role-pill";
                    rp.textContent = currentRole;
                    meta.appendChild(rp);
                }

                info.appendChild(spec);
                info.appendChild(meta);

                const ctrls = document.createElement("div");
                ctrls.className = "kf-col-font-ctrls";

                const roleSel = document.createElement("select");
                roleSel.className = "kf-select";
                roleSel.style.height = "26px";
                roleSel.style.fontSize = "11.5px";
                roleSel.setAttribute("aria-label", `Role for ${fam.family || fid}`);
                ROLES.forEach((r) => {
                    const o = document.createElement("option");
                    o.value = r;
                    o.textContent = r || "Role…";
                    roleSel.appendChild(o);
                });
                roleSel.value = currentRole;
                roleSel.addEventListener("change", async () => {
                    const res = await updateRoleForCollection(activeCol.id, fid, roleSel.value);
                    if (res?.ok && Array.isArray(res.collections)) {
                        setCollections(res.collections);
                        ctx?.toast?.(`Role updated to ${roleSel.value || "None"}`);
                        renderManager();
                    }
                });

                const pinBtn = document.createElement("button");
                pinBtn.type = "button";
                pinBtn.className = "kf-btn kf-btn-sm";
                const isPinnedNow = Boolean(window.KhototiFeatures?.comparePair?.isPinned?.(fid));
                pinBtn.textContent = isPinnedNow ? "Pinned ✓" : "Pin to Compare";
                pinBtn.addEventListener("click", () => {
                    const cp = window.KhototiFeatures?.comparePair;
                    if (!cp) return;
                    cp.togglePin(fam);
                    pinBtn.textContent = cp.isPinned(fid) ? "Pinned ✓" : "Pin to Compare";
                });

                const openBtn = document.createElement("button");
                openBtn.type = "button";
                openBtn.className = "kf-btn kf-btn-sm";
                openBtn.textContent = "Open";
                openBtn.addEventListener("click", () => {
                    closeManager();
                    ctx?.openFamilyPage?.(fam);
                });

                const rmBtn = document.createElement("button");
                rmBtn.type = "button";
                rmBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
                rmBtn.textContent = "Remove";
                rmBtn.addEventListener("click", async () => {
                    if (!window.fontVault?.v9SetCollectionMember) return;
                    const res = await window.fontVault.v9SetCollectionMember(activeCol.id, fid, false, "");
                    if (res?.ok && Array.isArray(res.collections)) {
                        setCollections(res.collections);
                        ctx?.toast?.(`Removed ${fam.family || fid} from ${activeCol.name}`);
                        renderManager();
                    }
                });

                ctrls.appendChild(roleSel);
                ctrls.appendChild(pinBtn);
                ctrls.appendChild(openBtn);
                ctrls.appendChild(rmBtn);

                row.appendChild(info);
                row.appendChild(ctrls);
                flist.appendChild(row);
            }

            main.appendChild(flist);
        }

        layout.appendChild(main);
    }

    async function openManager(targetId = "") {
        ensureManagerModal();
        if (targetId) selectedId = String(targetId);
        editingProject = false;
        confirmDeleteId = "";
        backdropEl.classList.remove("hidden");
        await refresh();
        renderManager();
    }

    function setActiveFilter(colId = "") {
        activeFilterColId = String(colId || "");
        renderQuickStrip();
    }

    function init(sharedCtx) {
        ctx = sharedCtx || {};
        refresh();
        renderQuickStrip();
    }

    window.KhototiFeatures = window.KhototiFeatures || {};
    window.KhototiFeatures.collections = {
        init,
        refresh,
        openManager,
        openQuickAddPopover,
        getCollectionsForFont,
        renderQuickStrip,
        setActiveFilter,
    };
})();
