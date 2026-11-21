// Bridge API between Frontend UI and C++ WebView2 Backend (with browser localStorage fallback)
window.RM = window.RM || {};

(function () {
    const listeners = [];

    window.RM.onMessage = function (fn) {
        listeners.push(fn);
    };

    function emitToListeners(msg) {
        for (const fn of listeners) {
            try {
                fn(msg);
            } catch (err) {
                console.error("Listener error:", err);
            }
        }
    }

    if (window.chrome && window.chrome.webview) {
        window.chrome.webview.addEventListener("message", (event) => {
            let data = event.data;
            if (typeof data === "string") {
                try {
                    data = JSON.parse(data);
                } catch (e) {
                    console.error("Failed to parse WebView message:", e);
                    return;
                }
            }
            emitToListeners(data);
        });
    }

    window.RM.isNativeWebView = function () {
        return Boolean(window.chrome && window.chrome.webview);
    };

    window.RM.send = function send(action, payload = {}) {
        const msg = Object.assign({ action }, payload || {});
        if (window.chrome && window.chrome.webview) {
            window.chrome.webview.postMessage(msg);
        } else {
            // Browser fallback for testing outside WebView2
            handleFallbackMessage(msg, emitToListeners);
        }
    };

    // --- Browser Fallback Implementation (mirrors C++ RequirementService) ---
    const STORAGE_KEY = "requira_fallback_state_v1";

    function nowDateTime() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function todayDate() {
        return nowDateTime().slice(0, 10);
    }

    function uid(prefix) {
        return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    }

    function getDefaultState() {
        const today = todayDate();
        const makeStatus = (current, d, a, i, t, c) => ({
            current,
            timestamps: {
                draft: d ? `${today} 09:00:00` : "",
                approved: a ? `${today} 10:15:00` : "",
                implementing: i ? `${today} 11:30:00` : "",
                testing: t ? `${today} 14:00:00` : "",
                completed: c ? `${today} 16:45:00` : "",
                obsoleted: ""
            }
        });

        return {
            workspaceDir: "",
            currentFilePath: "",
            statusMessage: "",
            metadata: {
                project_name: "Requira Cloud Suite",
                author: "System Architect",
                created_datetime: nowDateTime()
            },
            equivalentLinks: [
                { id: "eq_login", concept_name: "User Authentication & Login" },
                { id: "eq_profile", concept_name: "User Profile Management" },
                { id: "eq_sync", concept_name: "Real-Time Data Synchronization" }
            ],
            products: [
                { id: "prod_web", product_name: "Web Portal", product_icon: "", focused_requirement_id: "req_web_v2_login" },
                { id: "prod_mobile", product_name: "Mobile App", product_icon: "", focused_requirement_id: "req_mob_v1_login" },
                { id: "prod_desktop", product_name: "Desktop Client", product_icon: "", focused_requirement_id: "req_desk_v1_login" }
            ],
            versions: [
                { id: "ver_web_0", product_id: "prod_web", version_number: "0.0.0", version_name: "Alpha Baseline", version_description: "Initial web portal specification", version_icon: "", release_date: today },
                { id: "ver_web_1", product_id: "prod_web", version_number: "1.0.0", version_name: "GA Release", version_description: "Production release with MFA and OAuth", version_icon: "", release_date: today },
                { id: "ver_mob_0", product_id: "prod_mobile", version_number: "0.0.0", version_name: "Mobile MVP", version_description: "iOS & Android baseline", version_icon: "", release_date: today },
                { id: "ver_desk_0", product_id: "prod_desktop", version_number: "0.0.0", version_name: "Desktop Core", version_description: "Win32 & macOS native client", version_icon: "", release_date: today }
            ],
            requirements: [
                {
                    id: "req_web_v1_login", color: "#3b82f6", parent_id: "", order: 0,
                    product_id: "prod_web", version_id: "ver_web_0", equivalent_link_id: "eq_login",
                    title: "Authentication & Session Security",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "b1", type: "text", value: "Users must authenticate using email and password with bcrypt work factor 12.", meta: {} },
                        { id: "b2", type: "math", value: "T_{hash} \\ge 2^{12} \\cdot c_{bcrypt}", meta: { caption: "Hash complexity requirement" } }
                    ]
                },
                {
                    id: "req_web_v1_oauth", color: "#6366f1", parent_id: "req_web_v1_login", order: 0,
                    product_id: "prod_web", version_id: "ver_web_0", equivalent_link_id: "",
                    title: "Legacy Basic Auth Support",
                    status: makeStatus("approved", true, true, false, false, false),
                    content: [
                        { id: "b3", type: "text", value: "Temporary fallback basic auth endpoint for internal testing.", meta: {} }
                    ]
                },
                {
                    id: "req_web_v1_profile", color: "#10b981", parent_id: "", order: 1,
                    product_id: "prod_web", version_id: "ver_web_0", equivalent_link_id: "eq_profile",
                    title: "User Profile & Avatar",
                    status: makeStatus("implementing", true, true, true, false, false),
                    content: [
                        { id: "b4", type: "text", value: "Allow editing display name and uploading profile avatar.", meta: {} }
                    ]
                },
                {
                    id: "req_web_v2_login", color: "#3b82f6", parent_id: "", order: 0,
                    product_id: "prod_web", version_id: "ver_web_1", equivalent_link_id: "eq_login",
                    title: "Authentication & Session Security",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "b1", type: "text", value: "Users must authenticate using email/password or hardware passkeys (WebAuthn) with short-lived JWT access tokens (15m TTL) and rotating refresh tokens.", meta: {} },
                        { id: "b2", type: "math", value: "P_{collision} \\le 2^{-128}, \\quad TTL_{access} = 900\\text{ s}", meta: { caption: "Token entropy and expiration" } },
                        { id: "b3", type: "code", value: "POST /api/v1/auth/login\nContent-Type: application/json\n\n{\n  \"email\": \"user@example.com\",\n  \"mfa_code\": \"492810\"\n}", meta: { language: "http" } }
                    ]
                },
                {
                    id: "req_web_v2_mfa", color: "#8b5cf6", parent_id: "req_web_v2_login", order: 0,
                    product_id: "prod_web", version_id: "ver_web_1", equivalent_link_id: "",
                    title: "TOTP Multi-Factor Authentication",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "b4", type: "text", value: "Support RFC 6238 TOTP authenticator apps with 30-second time step and 8 backup recovery codes.", meta: {} }
                    ]
                },
                {
                    id: "req_web_v2_profile", color: "#10b981", parent_id: "", order: 1,
                    product_id: "prod_web", version_id: "ver_web_1", equivalent_link_id: "eq_profile",
                    title: "User Profile & Avatar",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "b5", type: "text", value: "Allow editing display name and uploading profile avatar.", meta: {} }
                    ]
                },
                {
                    id: "req_web_v2_sync", color: "#f59e0b", parent_id: "", order: 2,
                    product_id: "prod_web", version_id: "ver_web_1", equivalent_link_id: "eq_sync",
                    title: "Real-Time WebSocket Sync",
                    status: makeStatus("testing", true, true, true, true, false),
                    content: [
                        { id: "b6", type: "text", value: "Synchronize requirement tree mutations across active browser tabs within 100ms.", meta: {} }
                    ]
                },
                {
                    id: "req_mob_v1_login", color: "#3b82f6", parent_id: "", order: 0,
                    product_id: "prod_mobile", version_id: "ver_mob_0", equivalent_link_id: "eq_login",
                    title: "Biometric & OAuth Login",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "m1", type: "text", value: "Support FaceID / TouchID and Android BiometricPrompt backed by Keystore hardware-backed keys.", meta: {} }
                    ]
                },
                {
                    id: "req_mob_v1_profile", color: "#10b981", parent_id: "", order: 1,
                    product_id: "prod_mobile", version_id: "ver_mob_0", equivalent_link_id: "eq_profile",
                    title: "Mobile Profile Card & Camera Upload",
                    status: makeStatus("implementing", true, true, true, false, false),
                    content: [
                        { id: "m2", type: "text", value: "Capture profile picture directly from device camera with automatic square cropping.", meta: {} }
                    ]
                },
                {
                    id: "req_desk_v1_login", color: "#3b82f6", parent_id: "", order: 0,
                    product_id: "prod_desktop", version_id: "ver_desk_0", equivalent_link_id: "eq_login",
                    title: "OS Keychain SSO Login",
                    status: makeStatus("completed", true, true, true, true, true),
                    content: [
                        { id: "d1", type: "text", value: "Store session credentials in Windows Credential Locker (DPAPI) and macOS Keychain.", meta: {} }
                    ]
                },
                {
                    id: "req_desk_v1_sync", color: "#f59e0b", parent_id: "", order: 1,
                    product_id: "prod_desktop", version_id: "ver_desk_0", equivalent_link_id: "eq_sync",
                    title: "Offline SQLite Delta Sync",
                    status: makeStatus("draft", true, false, false, false, false),
                    content: [
                        { id: "d2", type: "text", value: "Queue local edits in SQLite while offline and reconcile CRDT deltas upon reconnection.", meta: {} }
                    ]
                }
            ]
        };
    }

    function loadFallbackState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) return JSON.parse(raw);
        } catch (e) {}
        const init = getDefaultState();
        saveFallbackState(init);
        return init;
    }

    function saveFallbackState(st) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
        } catch (e) {}
    }

    function normalizeOrders(st, versionId, parentId) {
        const siblings = st.requirements
            .filter((r) => r.version_id === versionId && r.parent_id === parentId)
            .sort((a, b) => a.order - b.order);
        siblings.forEach((s, idx) => {
            s.order = idx;
        });
    }

    function handleFallbackMessage(msg, emit) {
        const st = loadFallbackState();
        st.statusMessage = "";
        const act = msg.action;

        if (act === "getProjectState" || act === "getRequirements") {
            emit({ action: "projectState", payload: st });
            return;
        }
        if (act === "newProject") {
            const fresh = {
                workspaceDir: "",
                currentFilePath: "",
                statusMessage: "Created new project",
                metadata: {
                    project_name: msg.project_name || "New Requira Project",
                    author: msg.author || "Author",
                    created_datetime: nowDateTime()
                },
                equivalentLinks: [],
                products: [{ id: "prod_1", product_name: "Main Product", product_icon: "", focused_requirement_id: "" }],
                versions: [{ id: "ver_1", product_id: "prod_1", version_number: "0.0.0", version_name: "Initial Version", version_description: "Initial baseline", version_icon: "", release_date: todayDate() }],
                requirements: []
            };
            saveFallbackState(fresh);
            emit({ action: "projectState", payload: fresh });
            return;
        }
        if (act === "updateMetadata") {
            if (msg.project_name) st.metadata.project_name = msg.project_name;
            if (msg.author) st.metadata.author = msg.author;
            if (msg.created_datetime) st.metadata.created_datetime = msg.created_datetime;
        } else if (act === "addProduct") {
            const pid = uid("prod");
            const vid = uid("ver");
            st.products.push({ id: pid, product_name: msg.product_name || "New Product", product_icon: msg.product_icon || "", focused_requirement_id: "" });
            st.versions.push({ id: vid, product_id: pid, version_number: "0.0.0", version_name: "Initial Version", version_description: "", version_icon: msg.product_icon || "", release_date: todayDate() });
            if (msg.copy_from_product_id) {
                const srcVers = st.versions.filter((v) => v.product_id === msg.copy_from_product_id);
                if (srcVers.length > 0) {
                    const latestVer = srcVers[srcVers.length - 1];
                    const srcReqs = st.requirements.filter((r) => r.version_id === latestVer.id);
                    const idMap = {};
                    srcReqs.forEach((r) => (idMap[r.id] = uid("req")));
                    srcReqs.forEach((sr) => {
                        let eqId = sr.equivalent_link_id;
                        if (!eqId) {
                            eqId = uid("eq");
                            st.equivalentLinks.push({ id: eqId, concept_name: sr.title });
                            sr.equivalent_link_id = eqId;
                        }
                        st.requirements.push({
                            ...JSON.parse(JSON.stringify(sr)),
                            id: idMap[sr.id],
                            product_id: pid,
                            version_id: vid,
                            parent_id: sr.parent_id ? idMap[sr.parent_id] || "" : "",
                            equivalent_link_id: eqId
                        });
                    });
                }
            }
            st.statusMessage = "Product added:" + pid;
        } else if (act === "updateProduct") {
            const p = st.products.find((x) => x.id === msg.id);
            if (p) {
                if (msg.product_name) p.product_name = msg.product_name;
                p.product_icon = msg.product_icon || "";
                if (msg.focused_requirement_id !== undefined) p.focused_requirement_id = msg.focused_requirement_id;
            }
        } else if (act === "deleteProduct") {
            st.products = st.products.filter((x) => x.id !== msg.id);
            st.versions = st.versions.filter((x) => x.product_id !== msg.id);
            st.requirements = st.requirements.filter((x) => x.product_id !== msg.id);
        } else if (act === "reorderProducts") {
            const ids = Array.isArray(msg.product_ids) ? msg.product_ids : [];
            const byId = new Map(st.products.map((p) => [p.id, p]));
            const reordered = [];
            for (const id of ids) {
                if (byId.has(id)) {
                    reordered.push(byId.get(id));
                    byId.delete(id);
                }
            }
            for (const p of byId.values()) reordered.push(p);
            st.products = reordered;
        } else if (act === "focusRequirement") {
            const p = st.products.find((x) => x.id === msg.product_id);
            if (p) p.focused_requirement_id = msg.requirement_id;
        } else if (act === "addVersion") {
            const pVers = st.versions.filter((v) => v.product_id === msg.product_id);
            const latest = pVers.length ? pVers[pVers.length - 1] : null;
            const vid = uid("ver");
            st.versions.push({
                id: vid,
                product_id: msg.product_id,
                version_number: msg.version_number || "0.1.0",
                version_name: msg.version_name || "",
                version_description: msg.version_description || "",
                version_icon: msg.version_icon || (latest ? latest.version_icon : ""),
                release_date: msg.release_date || todayDate()
            });
            if (latest) {
                const srcReqs = st.requirements.filter((r) => r.version_id === latest.id);
                const idMap = {};
                srcReqs.forEach((r) => (idMap[r.id] = uid("req")));
                srcReqs.forEach((sr) => {
                    st.requirements.push({
                        ...JSON.parse(JSON.stringify(sr)),
                        id: idMap[sr.id],
                        version_id: vid,
                        parent_id: sr.parent_id ? idMap[sr.parent_id] || "" : ""
                    });
                });
            }
            st.statusMessage = "Version added:" + vid;
        } else if (act === "updateVersion") {
            const v = st.versions.find((x) => x.id === msg.id);
            if (v) {
                if (msg.version_number) v.version_number = msg.version_number;
                v.version_name = msg.version_name || "";
                v.version_description = msg.version_description || "";
                v.version_icon = msg.version_icon || "";
                if (msg.release_date) v.release_date = msg.release_date;
            }
        } else if (act === "deleteVersion") {
            st.versions = st.versions.filter((x) => x.id !== msg.id);
            st.requirements = st.requirements.filter((x) => x.version_id !== msg.id);
        } else if (act === "addRequirement") {
            const sibs = st.requirements.filter((r) => r.version_id === msg.version_id && r.parent_id === (msg.parent_id || ""));
            const rid = uid("req");
            st.requirements.push({
                id: rid,
                product_id: msg.product_id,
                version_id: msg.version_id,
                parent_id: msg.parent_id || "",
                order: sibs.length,
                title: msg.title || "New Requirement",
                color: msg.color || "#3b82f6",
                equivalent_link_id: "",
                content: [{ id: uid("blk"), type: "text", value: "", meta: {} }],
                status: { current: "reference", timestamps: { draft: "", approved: "", implementing: "", testing: "", completed: "", obsoleted: "" } }
            });
            st.statusMessage = "Requirement added:" + rid;
        } else if (act === "cloneRequirement") {
            const src = st.requirements.find((r) => r.id === msg.source_req_id);
            if (src) {
                let eqId = src.equivalent_link_id;
                if (!eqId) {
                    eqId = uid("eq");
                    st.equivalentLinks.push({ id: eqId, concept_name: msg.concept_name || src.title });
                    src.equivalent_link_id = eqId;
                }
                const sibs = st.requirements.filter((r) => r.version_id === msg.target_version_id && r.parent_id === (msg.target_parent_id || ""));
                const rid = uid("req");
                st.requirements.push({
                    ...JSON.parse(JSON.stringify(src)),
                    id: rid,
                    product_id: msg.target_product_id,
                    version_id: msg.target_version_id,
                    parent_id: msg.target_parent_id || "",
                    order: sibs.length,
                    equivalent_link_id: eqId
                });
                st.statusMessage = "Requirement added:" + rid;
            }
        } else if (act === "updateRequirement") {
            const r = st.requirements.find((x) => x.id === msg.id);
            if (r) {
                r.title = msg.title;
                r.color = msg.color || r.color;
                r.equivalent_link_id = msg.equivalent_link_id || "";
                r.content = msg.content || [];
                r.status = msg.status || r.status;
            }
        } else if (act === "deleteRequirement") {
            const toDel = new Set([msg.id]);
            let changed = true;
            while (changed) {
                changed = false;
                for (const r of st.requirements) {
                    if (toDel.has(r.parent_id) && !toDel.has(r.id)) {
                        toDel.add(r.id);
                        changed = true;
                    }
                }
            }
            st.requirements = st.requirements.filter((r) => !toDel.has(r.id));
        } else if (act === "rearrangeRequirement") {
            const target = st.requirements.find((r) => r.id === msg.id);
            if (target) {
                const sibs = st.requirements
                    .filter((r) => r.version_id === target.version_id && r.parent_id === target.parent_id)
                    .sort((a, b) => a.order - b.order);
                const idx = sibs.findIndex((x) => x.id === msg.id);
                const swapIdx = msg.direction === "up" ? idx - 1 : idx + 1;
                if (idx >= 0 && swapIdx >= 0 && swapIdx < sibs.length) {
                    const tmp = sibs[idx].order;
                    sibs[idx].order = sibs[swapIdx].order;
                    sibs[swapIdx].order = tmp;
                    normalizeOrders(st, target.version_id, target.parent_id);
                }
            }
        } else if (act === "indentRequirement") {
            const target = st.requirements.find((r) => r.id === msg.id);
            if (target) {
                const sibs = st.requirements
                    .filter((r) => r.version_id === target.version_id && r.parent_id === target.parent_id)
                    .sort((a, b) => a.order - b.order);
                const idx = sibs.findIndex((x) => x.id === msg.id);
                if (idx > 0) {
                    const oldParent = target.parent_id;
                    const newParent = sibs[idx - 1].id;
                    const newSibs = st.requirements.filter((r) => r.version_id === target.version_id && r.parent_id === newParent);
                    target.parent_id = newParent;
                    target.order = newSibs.length;
                    normalizeOrders(st, target.version_id, oldParent);
                    normalizeOrders(st, target.version_id, newParent);
                }
            }
        } else if (act === "outdentRequirement") {
            const target = st.requirements.find((r) => r.id === msg.id);
            if (target && target.parent_id) {
                const parent = st.requirements.find((r) => r.id === target.parent_id);
                if (parent) {
                    const oldParent = target.parent_id;
                    const grandParent = parent.parent_id;
                    target.parent_id = grandParent;
                    target.order = parent.order + 1;
                    normalizeOrders(st, target.version_id, oldParent);
                    normalizeOrders(st, target.version_id, grandParent);
                }
            }
        } else if (act === "changeRequirementParent") {
            const target = st.requirements.find((r) => r.id === msg.id);
            if (target) {
                const oldParent = target.parent_id;
                target.parent_id = msg.new_parent_id || "";
                target.order = 9999;
                normalizeOrders(st, target.version_id, oldParent);
                normalizeOrders(st, target.version_id, target.parent_id);
            }
        } else if (act === "pasteRequirement") {
            const src = st.requirements.find((r) => r.id === msg.source_req_id);
            if (src) {
                if (msg.mode === "cut" && src.version_id === msg.target_version_id) {
                    src.parent_id = msg.target_parent_id || "";
                    src.order = 9999;
                    normalizeOrders(st, src.version_id, src.parent_id);
                } else {
                    const rid = uid("req");
                    st.requirements.push({
                        ...JSON.parse(JSON.stringify(src)),
                        id: rid,
                        product_id: msg.target_product_id,
                        version_id: msg.target_version_id,
                        parent_id: msg.target_parent_id || "",
                        order: 9999
                    });
                    normalizeOrders(st, msg.target_version_id, msg.target_parent_id || "");
                    if (msg.mode === "cut") {
                        st.requirements = st.requirements.filter((r) => r.id !== src.id);
                    }
                }
            }
        } else if (act === "upsertEquivalentLink") {
            const existing = st.equivalentLinks.find((l) => l.id === msg.id);
            if (existing) {
                existing.concept_name = msg.concept_name;
            } else {
                st.equivalentLinks.push({ id: msg.id || uid("eq"), concept_name: msg.concept_name });
            }
        } else if (act === "deleteEquivalentLink") {
            st.equivalentLinks = st.equivalentLinks.filter((l) => l.id !== msg.id);
            st.requirements.forEach((r) => {
                if (r.equivalent_link_id === msg.id) r.equivalent_link_id = "";
            });
        } else if (act === "saveMediaBase64") {
            emit({
                action: "mediaSaved",
                payload: {
                    request_id: msg.request_id,
                    relative_path: msg.base64_data,
                    filename: msg.filename,
                    block_type: msg.block_type,
                    req_id: msg.req_id
                }
            });
            return;
        } else if (act === "saveIconBase64") {
            emit({
                action: "iconSaved",
                payload: {
                    target_context: msg.target_context,
                    relative_path: msg.base64_data
                }
            });
            return;
        }

        saveFallbackState(st);
        emit({ action: "projectState", payload: st });
    }
})();
