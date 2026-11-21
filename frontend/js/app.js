(function () {
    "use strict";

    // --- Application State ---
    const state = {
        workspaceDir: "",
        currentFilePath: "",
        metadata: { project_name: "", author: "", created_datetime: "" },
        equivalentLinks: [],
        products: [],
        versions: [],
        requirements: [],

        selectedProductId: "",
        selectedVersionByProduct: {}, // productId -> versionId
        focusedReqId: "",
        collapsedReqs: new Set(),
        searchQuery: "",

        // Copy / Cut / Paste clipboard
        clipboard: null, // { reqId, mode: 'copy' | 'cut', title }

        // Version Diff state
        diffMode: {
            active: false,
            baseVersionId: "",
            targetVersionId: ""
        },

        // Pending icon upload callback & modal paste handler
        pendingIconCallback: null,
        modalPasteHandler: null,
        isDirty: false
    };

    const NO_ICON_URL = "../assets/icons/no-icon.png";

    function updateSaveButtonLabel() {
        const el = document.getElementById("saveBtnLabel");
        if (el) el.textContent = state.isDirty ? "Save*" : "Save";
    }

    const DIRTY_ACTIONS = new Set([
        "updateMetadata",
        "addProduct", "updateProduct", "deleteProduct", "reorderProducts",
        "addVersion", "updateVersion", "deleteVersion",
        "addRequirement", "addRequirementByCloning", "updateRequirement",
        "deleteRequirement", "rearrangeRequirement", "indentRequirement",
        "outdentRequirement", "changeRequirementParent", "pasteRequirement",
        "upsertEquivalentLink", "deleteEquivalentLink",
        "saveMediaBase64", "saveIconBase64"
    ]);

    if (window.RM && typeof window.RM.send === "function") {
        const origSend = window.RM.send;
        window.RM.send = function (action, payload = {}) {
            if (DIRTY_ACTIONS.has(action)) {
                state.isDirty = true;
                updateSaveButtonLabel();
            }
            return origSend(action, payload);
        };
    }

    const STATUS_LIST = [
        "reference",
        "draft",
        "approved",
        "implementing",
        "testing",
        "completed",
        "obsoleted"
    ];

    const TIMESTAMP_STATUSES = [
        "draft",
        "approved",
        "implementing",
        "testing",
        "completed",
        "obsoleted"
    ];

    // --- Utility Functions ---
    function nowDateTimeStr() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function todayDateStr() {
        return nowDateTimeStr().slice(0, 10);
    }

    function escapeHtml(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function resolveMediaUrl(relPath) {
        if (!relPath) return "";
        if (relPath.startsWith("data:") || relPath.startsWith("http://") || relPath.startsWith("https://") || relPath.startsWith("file://")) {
            return relPath;
        }
        if (state.workspaceDir) {
            const cleanBase = state.workspaceDir.replace(/\\/g, "/").replace(/\/+$/, "");
            const cleanRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
            return `file:///${cleanBase}/${cleanRel}`;
        }
        return relPath;
    }

    function showToast(msg) {
        if (!msg) return;
        const container = document.getElementById("toastContainer");
        if (!container) return;
        const el = document.createElement("div");
        el.className = "toast";
        el.textContent = msg;
        container.appendChild(el);
        setTimeout(() => {
            el.remove();
        }, 3200);
    }

    // Normalize status object so it always has { current, timestamps }
    function normalizeStatusObj(rawStatus) {
        const def = {
            current: "reference",
            timestamps: {
                draft: "",
                approved: "",
                implementing: "",
                testing: "",
                completed: "",
                obsoleted: ""
            }
        };
        if (!rawStatus) return def;
        if (typeof rawStatus === "string") {
            try {
                rawStatus = JSON.parse(rawStatus);
            } catch (e) {
                def.current = rawStatus || "reference";
                return def;
            }
        }
        if (typeof rawStatus === "object" && !Array.isArray(rawStatus)) {
            def.current = rawStatus.current || "reference";
            if (rawStatus.timestamps && typeof rawStatus.timestamps === "object") {
                for (const k of TIMESTAMP_STATUSES) {
                    def.timestamps[k] = rawStatus.timestamps[k] || "";
                }
            }
        }
        return def;
    }

    // Count how many distinct products share an equivalent_link_id
    function getEquivalentOverlapCount(eqLinkId) {
        if (!eqLinkId) return 1;
        const prodSet = new Set();
        for (const r of state.requirements) {
            if (r.equivalent_link_id === eqLinkId) {
                prodSet.add(r.product_id);
            }
        }
        return Math.max(1, prodSet.size);
    }

    // Convert hex color + overlap count into progressively darker shade
    // "overlapping color: equivalent requirements, the more of it, the darker the color of that requirement"
    function hexToRgb(hex) {
        let clean = String(hex || "#3b82f6").replace("#", "").trim();
        if (clean.length === 3) {
            clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
        }
        const num = parseInt(clean, 16);
        if (isNaN(num)) return { r: 59, g: 130, b: 246 };
        return {
            r: (num >> 16) & 255,
            g: (num >> 8) & 255,
            b: num & 255
        };
    }

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h = 0, s = 0, l = (max + min) / 2;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case r: h = (g - b) / d + (g < b ? 6 : 0); break;
                case g: h = (b - r) / d + 2; break;
                case b: h = (r - g) / d + 4; break;
            }
            h /= 6;
        }
        return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
    }

    function computeOverlappingColorStyle(hexColor, overlapCount) {
        const color = hexColor || "#303030";
        return {
            rowBg: `linear-gradient(to right, ${color} 0%, ${color} 30%, transparent 100%)`,
            rowBorder: color,
            dotBg: color
        };
    }

    // Render LaTeX-style math formula into clean MathJax-typography HTML (no background)
    function renderMathFormulaHtml(latex) {
        if (!latex || !latex.trim()) {
            return `<span class="mjx-math" style="opacity:0.55;font-style:italic;">∑</span>`;
        }
        let s = escapeHtml(latex.trim());

        // Protect \text{...}, \mathrm{...}, \mathbf{...}, \textbf{...}, \textit{...} with PUA tokens (no '_' or letters)
        const textTokens = [];
        const pushToken = (html) => {
            const idx = textTokens.length;
            textTokens.push(html);
            return `\uE000${idx}\uE001`;
        };
        s = s.replace(/\\(?:text|mathrm)\{([^{}]*)\}/g, (_, txt) => pushToken(`<span class="mjx-fn">${txt}</span>`));
        s = s.replace(/\\(?:mathbf|textbf)\{([^{}]*)\}/g, (_, txt) => pushToken(`<strong class="mjx-fn">${txt}</strong>`));
        s = s.replace(/\\textit\{([^{}]*)\}/g, (_, txt) => pushToken(`<em class="mjx-fn">${txt}</em>`));

        // Handle LaTeX line breaks (\\ or \\[spacing])
        s = s.replace(/\\\\(?:\[[^\]]*\])?/g, () => pushToken(`<br>`));

        // Strip \left and \right sizing prefixes
        s = s.replace(/\\left\b/g, "").replace(/\\right\b/g, "");

        // Standard upright math functions (\sin, \cos, \tan, \log, \ln, \lim, \min, \max, \exp)
        s = s.replace(/\\(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|sup|inf|min|max|det|dim|ker|deg|gcd|Pr)\b/g, (_, fn) => {
            return pushToken(`<span class="mjx-fn">${fn}</span>`);
        });

        // Common LaTeX math symbols & Greek letters
        const symbols = {
            "\\\\alpha": "α", "\\\\beta": "β", "\\\\gamma": "γ", "\\\\delta": "δ",
            "\\\\epsilon": "ϵ", "\\\\varepsilon": "ε", "\\\\zeta": "ζ", "\\\\eta": "η",
            "\\\\theta": "θ", "\\\\vartheta": "ϑ", "\\\\iota": "ι", "\\\\kappa": "κ",
            "\\\\lambda": "λ", "\\\\mu": "μ", "\\\\nu": "ν", "\\\\xi": "ξ",
            "\\\\pi": "π", "\\\\rho": "ρ", "\\\\sigma": "σ", "\\\\tau": "τ",
            "\\\\upsilon": "υ", "\\\\phi": "ϕ", "\\\\varphi": "φ", "\\\\chi": "χ",
            "\\\\psi": "ψ", "\\\\omega": "ω",
            "\\\\Gamma": "Γ", "\\\\Delta": "Δ", "\\\\Theta": "Θ", "\\\\Lambda": "Λ",
            "\\\\Xi": "Ξ", "\\\\Pi": "Π", "\\\\Sigma": "Σ", "\\\\Upsilon": "Υ",
            "\\\\Phi": "Φ", "\\\\Psi": "Ψ", "\\\\Omega": "Ω",
            "\\\\ge": "≥", "\\\\geq": "≥", "\\\\le": "≤", "\\\\leq": "≤",
            "\\\\ne": "≠", "\\\\neq": "≠", "\\\\approx": "≈", "\\\\equiv": "≡",
            "\\\\sim": "∼", "\\\\simeq": "≃", "\\\\cong": "≅", "\\\\propto": "∝",
            "\\\\pm": "±", "\\\\mp": "∓", "\\\\times": "×", "\\\\cdot": "·", "\\\\div": "÷",
            "\\\\ast": "∗", "\\\\star": "⋆", "\\\\circ": "∘", "\\\\bullet": "∙",
            "\\\\oplus": "⊕", "\\\\otimes": "⊗",
            "\\\\sum": "∑", "\\\\prod": "∏", "\\\\coprod": "∐",
            "\\\\int": "∫", "\\\\iint": "∬", "\\\\iiint": "∭", "\\\\oint": "∮",
            "\\\\infty": "∞", "\\\\partial": "∂", "\\\\nabla": "∇",
            "\\\\forall": "∀", "\\\\exists": "∃", "\\\\nexists": "∄", "\\\\emptyset": "∅",
            "\\\\in": "∈", "\\\\notin": "∉", "\\\\ni": "∋",
            "\\\\subset": "⊂", "\\\\supset": "⊃", "\\\\subseteq": "⊆", "\\\\supseteq": "⊇",
            "\\\\cup": "∪", "\\\\cap": "∩", "\\\\setminus": "∖",
            "\\\\land": "∧", "\\\\lor": "∨", "\\\\lnot": "¬", "\\\\neg": "¬",
            "\\\\to": "→", "\\\\rightarrow": "→", "\\\\leftarrow": "←", "\\\\leftrightarrow": "↔",
            "\\\\Rightarrow": "⇒", "\\\\Leftarrow": "⇐", "\\\\Leftrightarrow": "⇔",
            "\\\\implies": "⟹", "\\\\iff": "⟺", "\\\\mapsto": "↦",
            "\\\\dots": "…", "\\\\cdots": "⋯", "\\\\ldots": "…",
            "\\\\quad": "&nbsp;&nbsp;&nbsp;&nbsp;", "\\\\qquad": "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;",
            "\\\\,": "&thinsp;", "\\\\;": "&ensp;", "\\\\:": "&ensp;"
        };
        for (const [pat, rep] of Object.entries(symbols)) {
            s = s.replace(new RegExp(pat + "(?![a-zA-Z])", "g"), rep);
        }

        // Italicize standalone Latin variables before introducing HTML tags
        s = s.replace(/(^|[^\\a-zA-Z0-9_\uE000-\uE001])([a-zA-Z])(?![a-zA-Z0-9_\uE000-\uE001])/g, `$1<span class="mjx-var">$2</span>`);

        // Handle nested \sqrt{x} and \frac{a}{b} (up to 3 levels deep)
        for (let pass = 0; pass < 3; pass++) {
            s = s.replace(/\\sqrt\{([^{}]+)\}/g, `<span style="display:inline-flex;align-items:baseline;">√<span style="border-top:1px solid currentColor;padding:0 2px;">$1</span></span>`);
            s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g,
                `<span style="display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;padding:0 2px;line-height:1.1;"><span style="border-bottom:1px solid currentColor;padding:0 2px;font-size:0.86em;">$1</span><span style="padding:0 2px;font-size:0.86em;">$2</span></span>`
            );
        }

        // Handle superscripts ^{...} and ^x, subscripts _{...} and _x
        for (let pass = 0; pass < 2; pass++) {
            s = s.replace(/\^\{([^{}]+)\}/g, `<sup>$1</sup>`);
            s = s.replace(/\^(\([a-zA-Z0-9+\-]+\)|<span class="mjx-var">[a-zA-Z]<\/span>|[a-zA-Z0-9+\-])/g, `<sup>$1</sup>`);
            s = s.replace(/_\{([^{}]+)\}/g, `<sub>$1</sub>`);
            s = s.replace(/_(\([a-zA-Z0-9+\-]+\)|<span class="mjx-var">[a-zA-Z]<\/span>|[a-zA-Z0-9+\-])/g, `<sub>$1</sub>`);
        }

        // Restore protected text/function/newline tokens
        s = s.replace(/\uE000(\d+)\uE001/g, (_, i) => textTokens[Number(i)] || "");

        return `<span class="mjx-math">${s}</span>`;
    }

    // --- Active Product & Version Helpers ---
    function getSelectedProduct() {
        return state.products.find((p) => p.id === state.selectedProductId) || null;
    }

    function getProductVersions(productId) {
        return state.versions.filter((v) => v.product_id === productId);
    }

    function getSelectedVersion() {
        const vid = state.selectedVersionByProduct[state.selectedProductId];
        return state.versions.find((v) => v.id === vid) || null;
    }

    function getActiveVersionRequirements() {
        const ver = getSelectedVersion();
        if (!ver) return [];
        return state.requirements.filter((r) => r.version_id === ver.id);
    }

    function getFocusedRequirement() {
        return state.requirements.find((r) => r.id === state.focusedReqId) || null;
    }

    function expandAncestorsOf(reqId) {
        let cur = state.requirements.find((r) => r.id === reqId);
        let guard = 0;
        while (cur && cur.parent_id && guard++ < 100) {
            state.collapsedReqs.delete(cur.parent_id);
            cur = state.requirements.find((r) => r.id === cur.parent_id);
        }
    }

    // --- Switching Product or Version with Equivalent Link Focus Sync ---
    // Spec: "focus: focus (click to selected) on a requirement, if switch to other product/version & the focused requirement is in a equivalent_link, then switch to that requirement in the other product/version"
    function selectProduct(newProductId) {
        if (!newProductId) return;
        flushEditorSave();
        const prevReq = getFocusedRequirement();
        const prevEqLinkId = prevReq ? prevReq.equivalent_link_id : "";

        state.selectedProductId = newProductId;
        state.diffMode.active = false;

        // Ensure a selected version for this product
        const pVers = getProductVersions(newProductId);
        if (!state.selectedVersionByProduct[newProductId] || !pVers.some((v) => v.id === state.selectedVersionByProduct[newProductId])) {
            state.selectedVersionByProduct[newProductId] = pVers.length ? pVers[pVers.length - 1].id : "";
        }
        const activeVerId = state.selectedVersionByProduct[newProductId];
        const targetVerReqs = state.requirements.filter((r) => r.version_id === activeVerId);

        let nextFocusId = "";
        // 1. If previous focused requirement had an equivalent_link_id, find matching requirement in target product/version
        if (prevEqLinkId) {
            const linkedMatch = targetVerReqs.find((r) => r.equivalent_link_id === prevEqLinkId);
            if (linkedMatch) {
                nextFocusId = linkedMatch.id;
            }
        }
        // 2. Otherwise fall back to the product's saved focused_requirement_id if it belongs to activeVerId
        if (!nextFocusId) {
            const prod = getSelectedProduct();
            if (prod && prod.focused_requirement_id) {
                const savedReq = targetVerReqs.find((r) => r.id === prod.focused_requirement_id);
                if (savedReq) {
                    nextFocusId = savedReq.id;
                } else {
                    // Check if the product's saved focused_requirement_id was in another version of this product and has an eq link or same title
                    const oldVerReq = state.requirements.find((r) => r.id === prod.focused_requirement_id);
                    if (oldVerReq) {
                        const matchInVer = targetVerReqs.find((r) =>
                            (oldVerReq.equivalent_link_id && r.equivalent_link_id === oldVerReq.equivalent_link_id) ||
                            r.title === oldVerReq.title
                        );
                        if (matchInVer) nextFocusId = matchInVer.id;
                    }
                }
            }
        }
        // 3. Otherwise pick first root requirement
        if (!nextFocusId && targetVerReqs.length > 0) {
            const roots = targetVerReqs.filter((r) => !r.parent_id).sort((a, b) => a.order - b.order);
            nextFocusId = roots.length ? roots[0].id : targetVerReqs[0].id;
        }

        state.focusedReqId = nextFocusId;
        if (nextFocusId) {
            expandAncestorsOf(nextFocusId);
            window.RM.send("focusRequirement", { product_id: newProductId, requirement_id: nextFocusId });
        }
        renderAll();
    }

    function selectVersion(newVersionId) {
        if (!newVersionId) return;
        flushEditorSave();
        const prevReq = getFocusedRequirement();
        const prevEqLinkId = prevReq ? prevReq.equivalent_link_id : "";
        const prevTitle = prevReq ? prevReq.title : "";

        state.selectedVersionByProduct[state.selectedProductId] = newVersionId;
        const targetVerReqs = state.requirements.filter((r) => r.version_id === newVersionId);

        let nextFocusId = "";
        if (prevEqLinkId) {
            const eqMatch = targetVerReqs.find((r) => r.equivalent_link_id === prevEqLinkId);
            if (eqMatch) nextFocusId = eqMatch.id;
        }
        if (!nextFocusId && prevTitle) {
            const titleMatch = targetVerReqs.find((r) => r.title === prevTitle);
            if (titleMatch) nextFocusId = titleMatch.id;
        }
        if (!nextFocusId && targetVerReqs.length > 0) {
            const roots = targetVerReqs.filter((r) => !r.parent_id).sort((a, b) => a.order - b.order);
            nextFocusId = roots.length ? roots[0].id : targetVerReqs[0].id;
        }

        state.focusedReqId = nextFocusId;
        if (nextFocusId) {
            expandAncestorsOf(nextFocusId);
            window.RM.send("focusRequirement", { product_id: state.selectedProductId, requirement_id: nextFocusId });
        }
        renderAll();
    }

    function focusRequirement(reqId) {
        if (state.focusedReqId === reqId) return;
        flushEditorSave();
        state.focusedReqId = reqId;
        if (state.selectedProductId && reqId) {
            const prod = getSelectedProduct();
            if (prod) prod.focused_requirement_id = reqId;
            window.RM.send("focusRequirement", { product_id: state.selectedProductId, requirement_id: reqId });
        }
        document.querySelectorAll(".tree-row.focused").forEach((el) => el.classList.remove("focused"));
        const activeRow = document.querySelector(`.tree-row[data-req-id="${CSS.escape(reqId)}"]`);
        if (activeRow) activeRow.classList.add("focused");
        renderEditor();
    }

    function deleteRequirementById(reqId) {
        if (!reqId) return;
        const verReqs = getActiveVersionRequirements();
        const toDeleteIds = new Set([reqId]);
        const queue = [reqId];
        while (queue.length > 0) {
            const cur = queue.pop();
            for (const r of verReqs) {
                if (r.parent_id === cur && !toDeleteIds.has(r.id)) {
                    toDeleteIds.add(r.id);
                    queue.push(r.id);
                }
            }
        }

        if (toDeleteIds.has(state.focusedReqId)) {
            const visibleIds = Array.from(document.querySelectorAll("#treeContainer .tree-row[data-req-id]"))
                .filter((row) => row.offsetParent !== null)
                .map((row) => row.dataset.reqId)
                .filter(Boolean);
            const idx = visibleIds.indexOf(reqId);
            let nextFocusId = "";
            if (idx >= 0) {
                for (let i = idx + 1; i < visibleIds.length; i++) {
                    if (!toDeleteIds.has(visibleIds[i])) {
                        nextFocusId = visibleIds[i];
                        break;
                    }
                }
                if (!nextFocusId) {
                    for (let i = idx - 1; i >= 0; i--) {
                        if (!toDeleteIds.has(visibleIds[i])) {
                            nextFocusId = visibleIds[i];
                            break;
                        }
                    }
                }
            }
            state.focusedReqId = nextFocusId;
            if (state.selectedProductId && nextFocusId) {
                const prod = getSelectedProduct();
                if (prod) prod.focused_requirement_id = nextFocusId;
                window.RM.send("focusRequirement", { product_id: state.selectedProductId, requirement_id: nextFocusId });
            }
        }

        window.RM.send("deleteRequirement", { id: reqId });
    }

    function isReqDescendantOf(candidateId, ancestorId, reqs) {
        if (!candidateId || !ancestorId) return false;
        if (candidateId === ancestorId) return true;
        const byId = new Map(reqs.map((r) => [r.id, r]));
        const visited = new Set();
        let cur = candidateId;
        while (cur && !visited.has(cur)) {
            visited.add(cur);
            const node = byId.get(cur);
            if (!node) break;
            if (node.parent_id === ancestorId) return true;
            cur = node.parent_id;
        }
        return false;
    }

    // --- Rendering Functions ---
    function renderAll() {
        renderTopBar();
        updateSaveButtonLabel();
        renderProductTabs();
        renderVersionBar();
        renderClipboardBanner();
        renderTree();
        renderEditor();
    }

    function renderTopBar() {
        const pnInput = document.getElementById("metaProjectName");
        const auInput = document.getElementById("metaAuthor");
        const dtInput = document.getElementById("metaCreatedDate");
        const badge = document.getElementById("currentFileBadge");

        if (document.activeElement !== pnInput) pnInput.value = state.metadata.project_name || "";
        if (document.activeElement !== auInput) auInput.value = state.metadata.author || "";
        if (document.activeElement !== dtInput) dtInput.value = state.metadata.created_datetime || "";

        if (state.currentFilePath) {
            const parts = state.currentFilePath.replace(/\\/g, "/").split("/");
            badge.textContent = parts[parts.length - 1];
            badge.title = state.currentFilePath;
        } else {
            badge.textContent = "Workspace (project.db)";
            badge.title = state.workspaceDir || "Active Workspace";
        }

        // Coverage (Parity Score):
        // "percentage of requirements that have been completed over all requirement count in the product (completed status count / all requirements count - except for obsoleted and reference status)"
        const reqs = getActiveVersionRequirements();
        let eligibleCount = 0;
        let completedCount = 0;
        const breakdown = { reference: 0, draft: 0, approved: 0, implementing: 0, testing: 0, completed: 0, obsoleted: 0 };

        for (const r of reqs) {
            const st = normalizeStatusObj(r.status).current;
            if (breakdown[st] !== undefined) breakdown[st]++;
            if (st !== "obsoleted" && st !== "reference") {
                eligibleCount++;
                if (st === "completed") {
                    completedCount++;
                }
            }
        }

        const pct = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : 0;
        document.getElementById("coveragePercent").textContent = `${pct}%`;
        document.getElementById("coverageBarFill").style.width = `${pct}%`;
        document.getElementById("coverageDetails").textContent =
            `${completedCount} / ${eligibleCount} active completed (${reqs.length} total, ${breakdown.reference} ref, ${breakdown.obsoleted} obs)`;
    }

    function createIconImg(iconPath, className) {
        const img = document.createElement("img");
        img.className = className;
        img.src = iconPath ? resolveMediaUrl(iconPath) : NO_ICON_URL;
        img.onerror = () => {
            if (!img.dataset.fallback) {
                img.dataset.fallback = "1";
                img.src = NO_ICON_URL;
            }
        };
        return img;
    }

    function createTabHoverActions(onEdit, onDelete, editTitle, deleteTitle) {
        const wrap = document.createElement("div");
        wrap.className = "tab-hover-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "tab-hover-btn";
        editBtn.title = editTitle;
        editBtn.textContent = "✎";
        editBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            onEdit();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "tab-hover-btn danger";
        delBtn.title = deleteTitle;
        delBtn.textContent = "🗑";
        delBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            onDelete();
        });

        wrap.appendChild(editBtn);
        wrap.appendChild(delBtn);
        return wrap;
    }

    function deleteProductById(productId) {
        if (!productId) return;
        if (state.products.length <= 1) {
            showToast("Cannot delete the only remaining product.");
            return;
        }
        window.RM.send("deleteProduct", { id: productId });
    }

    function deleteVersionById(versionId) {
        const ver = state.versions.find((v) => v.id === versionId);
        if (!ver) return;
        const pVers = getProductVersions(ver.product_id);
        if (pVers.length <= 1) {
            showToast("Cannot delete the only version of a product.");
            return;
        }
        window.RM.send("deleteVersion", { id: ver.id });
    }

    let draggedProductId = "";

    function renderProductTabs() {
        const container = document.getElementById("productTabs");
        container.innerHTML = "";

        const countEl = document.getElementById("productCountLabel");
        if (countEl) {
            const n = state.products.length;
            countEl.textContent = `${n} ${n === 1 ? "product" : "products"}`;
        }

        const clearDragMarkers = () => {
            container.querySelectorAll(".product-tab").forEach((el) => {
                el.classList.remove("drag-over-left", "drag-over-right");
            });
        };

        for (const prod of state.products) {
            const tab = document.createElement("div");
            tab.className = "product-tab" + (prod.id === state.selectedProductId ? " active" : "");
            tab.draggable = true;
            tab.dataset.productId = prod.id;

            // Icon for product is always the icon of the latest version
            const pVers = getProductVersions(prod.id);
            const latestVer = pVers.length > 0 ? pVers[pVers.length - 1] : null;
            const iconPath = latestVer ? (latestVer.version_icon || "") : (prod.product_icon || "");

            tab.appendChild(createIconImg(iconPath, "product-tab-icon"));

            const nameSpan = document.createElement("span");
            nameSpan.className = "product-tab-name";
            nameSpan.textContent = prod.product_name;
            nameSpan.title = prod.product_name;
            tab.appendChild(nameSpan);

            tab.appendChild(
                createTabHoverActions(
                    () => openProductModal(prod),
                    () => deleteProductById(prod.id),
                    "Edit Product",
                    "Delete Product"
                )
            );

            tab.addEventListener("dragstart", (e) => {
                draggedProductId = prod.id;
                tab.classList.add("dragging");
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", prod.id);
                }
            });

            tab.addEventListener("dragend", () => {
                draggedProductId = "";
                tab.classList.remove("dragging");
                clearDragMarkers();
            });

            tab.addEventListener("dragover", (e) => {
                if (!draggedProductId || draggedProductId === prod.id) return;
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                clearDragMarkers();
                const rect = tab.getBoundingClientRect();
                const isLeft = e.clientX < rect.left + rect.width / 2;
                tab.classList.add(isLeft ? "drag-over-left" : "drag-over-right");
            });

            tab.addEventListener("dragleave", () => {
                tab.classList.remove("drag-over-left", "drag-over-right");
            });

            tab.addEventListener("drop", (e) => {
                e.preventDefault();
                clearDragMarkers();
                if (!draggedProductId || draggedProductId === prod.id) return;

                const fromIdx = state.products.findIndex((p) => p.id === draggedProductId);
                if (fromIdx === -1) return;

                const rect = tab.getBoundingClientRect();
                const insertAfter = e.clientX >= rect.left + rect.width / 2;

                const [moved] = state.products.splice(fromIdx, 1);
                let toIdx = state.products.findIndex((p) => p.id === prod.id);
                if (toIdx === -1) toIdx = state.products.length;
                else if (insertAfter) toIdx += 1;

                state.products.splice(toIdx, 0, moved);
                draggedProductId = "";
                renderProductTabs();
                window.RM.send("reorderProducts", {
                    product_ids: state.products.map((p) => p.id)
                });
            });

            tab.addEventListener("click", () => selectProduct(prod.id));
            container.appendChild(tab);
        }
    }

    function renderVersionBar() {
        const container = document.getElementById("versionTabs");
        const metaPill = document.getElementById("versionMetaPill");
        const eqBadge = document.getElementById("eqTotalCountBadge");
        container.innerHTML = "";

        if (eqBadge) {
            eqBadge.textContent = String(state.equivalentLinks.length);
        }

        const pVers = getProductVersions(state.selectedProductId);
        const selVer = getSelectedVersion();

        const countEl = document.getElementById("versionCountLabel");
        if (countEl) {
            const n = pVers.length;
            countEl.textContent = `${n} ${n === 1 ? "version" : "versions"}`;
        }

        for (const ver of pVers) {
            const sq = document.createElement("div");
            sq.className = "version-square-tab" + (selVer && ver.id === selVer.id ? " active" : "");
            sq.title = `v${ver.version_number}${ver.version_name ? " — " + ver.version_name : ""}\nReleased: ${ver.release_date || "N/A"}\n${ver.version_description || ""}`;

            const nameEl = document.createElement("div");
            nameEl.className = "version-square-name";
            nameEl.textContent = ver.version_name || "";
            sq.appendChild(nameEl);

            sq.appendChild(createIconImg(ver.version_icon || "", "version-square-img"));

            const num = document.createElement("div");
            num.className = "version-square-num";
            num.textContent = ver.version_number;
            sq.appendChild(num);

            sq.appendChild(
                createTabHoverActions(
                    () => openVersionModal(ver),
                    () => deleteVersionById(ver.id),
                    "Edit Version",
                    "Delete Version"
                )
            );

            sq.addEventListener("click", () => selectVersion(ver.id));
            container.appendChild(sq);
        }

        if (metaPill) {
            if (selVer) {
                metaPill.innerHTML = `<strong>v${escapeHtml(selVer.version_number)}</strong> ${selVer.version_name ? "· " + escapeHtml(selVer.version_name) : ""} <span style="color:#64748b">(${escapeHtml(selVer.release_date || "No date")})</span>`;
            } else {
                metaPill.textContent = "No version";
            }
        }

        // Diff bar
        const diffBar = document.getElementById("diffSelectorBar");
        const btnToggleDiff = document.getElementById("btnToggleDiff");
        if (state.diffMode.active) {
            diffBar.classList.remove("hidden");
            btnToggleDiff.classList.add("hidden");

            const baseSel = document.getElementById("diffBaseSelect");
            const targetSel = document.getElementById("diffTargetSelect");
            baseSel.innerHTML = "";
            targetSel.innerHTML = "";

            for (const v of pVers) {
                const opt1 = document.createElement("option");
                opt1.value = v.id;
                opt1.textContent = `v${v.version_number} (${v.version_name || "Version"})`;
                if (v.id === state.diffMode.baseVersionId) opt1.selected = true;
                baseSel.appendChild(opt1);

                const opt2 = document.createElement("option");
                opt2.value = v.id;
                opt2.textContent = `v${v.version_number} (${v.version_name || "Version"})`;
                if (v.id === state.diffMode.targetVersionId) opt2.selected = true;
                targetSel.appendChild(opt2);
            }
        } else {
            diffBar.classList.add("hidden");
            btnToggleDiff.classList.remove("hidden");
        }
    }

    function renderClipboardBanner() {
        const banner = document.getElementById("clipboardBanner");
        const bannerText = document.getElementById("clipboardBannerText");
        const pasteBtn = document.getElementById("btnPasteReq");

        if (state.clipboard) {
            banner.classList.remove("hidden");
            bannerText.textContent = `${state.clipboard.mode === "cut" ? "Cut" : "Copied"}: "${state.clipboard.title}" — Select a target parent and click Paste (or Paste at Root).`;
            pasteBtn.disabled = false;
        } else {
            banner.classList.add("hidden");
            pasteBtn.disabled = true;
        }
    }

    // --- Version Diff Computation ---
    // Spec:
    // "version diff: see the difference of two version of the same product
    //  red: deleted requirement
    //  green: added requirement
    //  yellow: changed requirement (title or content)
    //  compare the title and the content"
    function normalizeContentForComparison(contentArr) {
        const html = contentArrayToUnifiedHtml(contentArr);
        // Normalize version-specific relative media paths so cloned unchanged media compares equal
        return html
            .replace(/versions\/[^/]+\/requirements\/[^/]+\//g, "versions/_/requirements/_/")
            .replace(/data-embed-id="[^"]*"/g, "")
            .trim();
    }

    function computeDiffItems() {
        const baseReqs = state.requirements.filter((r) => r.version_id === state.diffMode.baseVersionId);
        const targetReqs = state.requirements.filter((r) => r.version_id === state.diffMode.targetVersionId);

        const baseByTitle = new Map();
        for (const br of baseReqs) {
            baseByTitle.set(br.title, br);
        }
        const targetByTitle = new Map();
        for (const tr of targetReqs) {
            targetByTitle.set(tr.title, tr);
        }

        const combined = [];
        // Include all target requirements, marked as "added", "changed", or "unchanged"
        for (const tr of targetReqs) {
            const matchBase = baseByTitle.get(tr.title);
            let diffState = "unchanged";
            if (!matchBase) {
                diffState = "added";
            } else {
                const cBase = normalizeContentForComparison(matchBase.content);
                const cTarget = normalizeContentForComparison(tr.content);
                if (cBase !== cTarget) {
                    diffState = "changed";
                }
            }
            combined.push({
                ...tr,
                _diffState: diffState,
                _baseReq: matchBase || null,
                _targetReq: tr
            });
        }

        // Include deleted requirements from base version (present in Base, absent in Target)
        for (const br of baseReqs) {
            if (!targetByTitle.has(br.title)) {
                // Map parent_id to target requirement with same parent title if possible
                let mappedParentId = "";
                if (br.parent_id) {
                    const baseParent = baseReqs.find((x) => x.id === br.parent_id);
                    if (baseParent) {
                        const targetParent = targetByTitle.get(baseParent.title);
                        if (targetParent) mappedParentId = targetParent.id;
                        else mappedParentId = br.parent_id;
                    }
                }
                combined.push({
                    ...br,
                    parent_id: mappedParentId,
                    _diffState: "deleted",
                    _baseReq: br,
                    _targetReq: null
                });
            }
        }

        return combined;
    }

    // --- Tree Rendering ---
    function renderTree() {
        if (document.querySelector(".tree-inline-edit")) return;
        const container = document.getElementById("treeContainer");
        container.innerHTML = "";

        const items = state.diffMode.active ? computeDiffItems() : getActiveVersionRequirements();
        if (items.length === 0) {
            container.innerHTML = `<div class="tree-empty">No requirements in this version yet.</div>`;
            return;
        }

        const query = state.searchQuery.trim().toLowerCase();
        const itemMap = new Map();
        for (const r of items) itemMap.set(r.id, r);

        // If searching, determine which items match or have matching descendants
        const visibleSet = new Set();
        if (query) {
            for (const r of items) {
                if ((r.title || "").toLowerCase().includes(query)) {
                    let cur = r;
                    let guard = 0;
                    while (cur && guard++ < 100) {
                        visibleSet.add(cur.id);
                        cur = cur.parent_id ? itemMap.get(cur.parent_id) : null;
                    }
                }
            }
        }

        const childrenByParent = new Map();
        for (const r of items) {
            const pid = (r.parent_id && itemMap.has(r.parent_id)) ? r.parent_id : "";
            if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
            childrenByParent.get(pid).push(r);
        }
        for (const list of childrenByParent.values()) {
            list.sort((a, b) => (a.order - b.order) || a.title.localeCompare(b.title));
        }

        const eqLinksById = new Map();
        for (const l of state.equivalentLinks) eqLinksById.set(l.id, l);

        function buildNodeDom(req, depth) {
            if (query && !visibleSet.has(req.id)) return null;

            const wrapper = document.createElement("div");
            wrapper.className = "tree-node-wrapper";

            const row = document.createElement("div");
            row.className = "tree-row" + (req.id === state.focusedReqId ? " focused" : "");
            row.dataset.reqId = req.id;

            const overlapCount = getEquivalentOverlapCount(req.equivalent_link_id);
            const colorStyles = computeOverlappingColorStyle(req.color || "#3b82f6", overlapCount);

            if (state.diffMode.active && req._diffState && req._diffState !== "unchanged") {
                row.classList.add(`diff-${req._diffState}`);
            } else {
                row.style.background = colorStyles.rowBg;
                row.style.borderColor = colorStyles.rowBorder;
            }

            const kids = childrenByParent.get(req.id) || [];
            const isCollapsed = state.collapsedReqs.has(req.id) && !query;

            // Chevron to fold/unfold
            const chev = document.createElement("span");
            chev.className = "tree-chevron" + (kids.length === 0 ? " placeholder" : "");
            const caretRightSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="white" class="bi bi-caret-right-fill" viewBox="0 0 16 16">
  <path d="m12.14 8.753-5.482 4.796c-.646.566-1.658.106-1.658-.753V3.204a1 1 0 0 1 1.659-.753l5.48 4.796a1 1 0 0 1 0 1.506z"/>
</svg>`;
            const caretDownSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="white" class="bi bi-caret-down-fill" viewBox="0 0 16 16">
  <path d="M7.247 11.14 2.451 5.658C1.885 5.013 2.345 4 3.204 4h9.592a1 1 0 0 1 .753 1.659l-4.796 5.48a1 1 0 0 1-1.506 0z"/>
</svg>`;
            chev.innerHTML = isCollapsed ? caretRightSvg : caretDownSvg;
            let childrenWrap = null;
            chev.addEventListener("click", (e) => {
                e.stopPropagation();
                if (kids.length === 0) return;
                const nowCollapsed = !state.collapsedReqs.has(req.id);
                if (nowCollapsed) state.collapsedReqs.add(req.id);
                else state.collapsedReqs.delete(req.id);
                chev.innerHTML = nowCollapsed ? caretRightSvg : caretDownSvg;
                if (childrenWrap) {
                    childrenWrap.classList.toggle("collapsed", nowCollapsed);
                } else {
                    renderTree();
                }
            });
            row.appendChild(chev);

            // Title (double-click to edit title & color in place)
            const titleEl = document.createElement("span");
            titleEl.className = "tree-title";
            titleEl.textContent = req.title || "(Untitled)";
            titleEl.addEventListener("dblclick", (e) => {
                e.stopPropagation();
                if (state.diffMode.active) return;

                row.draggable = false;
                const editWrap = document.createElement("div");
                editWrap.className = "tree-inline-edit";

                const colorInp = document.createElement("input");
                colorInp.type = "color";
                colorInp.className = "tree-inline-color";
                colorInp.title = "Change requirement base color";
                colorInp.value = req.color || "#2e2e2e";

                const titleInp = document.createElement("input");
                titleInp.type = "text";
                titleInp.className = "tree-inline-title";
                titleInp.value = req.title || "";
                titleInp.placeholder = "Requirement Title...";

                editWrap.appendChild(colorInp);
                editWrap.appendChild(titleInp);
                row.replaceChild(editWrap, titleEl);

                colorInp.addEventListener("input", () => {
                    const previewStyles = computeOverlappingColorStyle(colorInp.value, overlapCount);
                    dot.style.background = previewStyles.dotBg;
                    row.style.background = previewStyles.rowBg;
                    row.style.borderColor = previewStyles.rowBorder;
                    if (childrenWrap) {
                        childrenWrap.style.setProperty("--parent-stripe-color", colorInp.value);
                    }
                });

                let finished = false;
                const commit = (save) => {
                    if (finished) return;
                    finished = true;
                    row.draggable = !state.diffMode.active;
                    const changed = save && (
                        (titleInp.value.trim() || req.title) !== req.title ||
                        colorInp.value !== (req.color || "#3b82f6")
                    );
                    if (changed) {
                        req.title = titleInp.value.trim() || req.title;
                        req.color = colorInp.value;
                    }
                    titleEl.textContent = req.title || "(Untitled)";
                    if (editWrap.parentNode === row) {
                        row.replaceChild(titleEl, editWrap);
                    }
                    if (changed) {
                        saveRequirementChanges(req);
                    } else {
                        renderTree();
                    }
                };

                const onBlurCheck = () => {
                    setTimeout(() => {
                        if (!finished && !editWrap.contains(document.activeElement)) {
                            commit(true);
                        }
                    }, 0);
                };

                titleInp.addEventListener("blur", onBlurCheck);
                colorInp.addEventListener("blur", onBlurCheck);

                titleInp.addEventListener("keydown", (ev) => {
                    if (ev.key === "Enter") {
                        ev.preventDefault();
                        commit(true);
                    } else if (ev.key === "Escape") {
                        ev.preventDefault();
                        commit(false);
                    }
                });
                colorInp.addEventListener("keydown", (ev) => {
                    if (ev.key === "Enter") {
                        ev.preventDefault();
                        commit(true);
                    } else if (ev.key === "Escape") {
                        ev.preventDefault();
                        commit(false);
                    }
                });

                editWrap.addEventListener("click", (ev) => ev.stopPropagation());
                titleInp.focus();
                titleInp.select();
            });
            row.appendChild(titleEl);

            // Badges on the right of tree row
            const badges = document.createElement("div");
            badges.className = "tree-badges";

            if (state.diffMode.active && req._diffState && req._diffState !== "unchanged") {
                const dTag = document.createElement("span");
                dTag.className = `diff-tag diff-tag-${req._diffState}`;
                dTag.textContent = req._diffState;
                badges.appendChild(dTag);
            }

            if (req.equivalent_link_id) {
                const eqObj = eqLinksById.get(req.equivalent_link_id);
                const eqPill = document.createElement("span");
                eqPill.className = "eq-pill";
                eqPill.title = `Concept: ${eqObj ? eqObj.concept_name : req.equivalent_link_id} (${overlapCount} products)`;
                eqPill.textContent = `${eqObj ? eqObj.concept_name : "Linked"} ×${overlapCount}`;
                badges.appendChild(eqPill);
            }

            const stObj = normalizeStatusObj(req.status);
            const stTs = stObj.timestamps && stObj.timestamps[stObj.current];

            const stBtn = document.createElement("button");
            stBtn.type = "button";
            stBtn.className = `status-pill status-${stObj.current} tree-status-btn`;
            stBtn.title = stTs ? `Status: ${stObj.current} (Set at ${stTs})` : `Status: ${stObj.current}`;
            stBtn.textContent = `${stObj.current} ▾`;
            stBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (state.diffMode.active) return;
                openTreeStatusMenu(stBtn, req);
            });
            badges.appendChild(stBtn);

            if (stObj.current !== "reference" && stTs) {
                const ageSpan = document.createElement("span");
                ageSpan.className = "tree-status-age";
                ageSpan.textContent = formatTimeAgo(stTs);
                ageSpan.title = `Updated at ${stTs}`;
                badges.appendChild(ageSpan);
            }

            row.appendChild(badges);

            row.addEventListener("click", () => {
                focusRequirement(req.id);
            });

            row.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                focusRequirement(req.id);
                openTreeContextMenu(e.clientX, e.clientY, req);
            });

            // Drag & Drop to change parent
            row.draggable = !state.diffMode.active;
            row.addEventListener("dragstart", (e) => {
                e.dataTransfer.setData("text/plain", req.id);
            });
            row.addEventListener("dragover", (e) => {
                e.preventDefault();
            });
            row.addEventListener("drop", (e) => {
                e.preventDefault();
                const draggedId = e.dataTransfer.getData("text/plain");
                if (draggedId && draggedId !== req.id) {
                    if (isReqDescendantOf(req.id, draggedId, getActiveVersionRequirements())) {
                        showToast("Cannot reparent a requirement into its own child.");
                        return;
                    }
                    window.RM.send("changeRequirementParent", {
                        id: draggedId,
                        new_parent_id: req.id
                    });
                }
            });

            wrapper.appendChild(row);

            if (kids.length > 0) {
                childrenWrap = document.createElement("div");
                childrenWrap.className = "tree-children" + (isCollapsed ? " collapsed" : "");
                childrenWrap.style.setProperty("--parent-stripe-color", req.color || "#3b82f6");
                const childrenInner = document.createElement("div");
                childrenInner.className = "tree-children-inner";
                for (const child of kids) {
                    const childDom = buildNodeDom(child, depth + 1);
                    if (childDom) childrenInner.appendChild(childDom);
                }
                childrenWrap.appendChild(childrenInner);
                wrapper.appendChild(childrenWrap);
            }

            return wrapper;
        }

        const roots = childrenByParent.get("") || [];
        for (const rootReq of roots) {
            const dom = buildNodeDom(rootReq, 0);
            if (dom) container.appendChild(dom);
        }
    }

    // --- Right Pane: Requirement Editor & Linear Content Blocks ---
    function formatTimeAgo(tsStr) {
        if (!tsStr) return "";
        const dt = new Date(tsStr.replace(" ", "T"));
        if (Number.isNaN(dt.getTime())) return "";
        const diffMs = Math.max(0, Date.now() - dt.getTime());
        const mins = Math.floor(diffMs / 60000);
        if (mins < 60) return `${mins}m`;
        const hours = Math.floor(mins / 60);
        if (hours < 24) return `${hours}h`;
        const days = Math.floor(hours / 24);
        if (days < 30) return `${days}d`;
        const months = Math.floor(days / 30);
        if (months < 12) return `${months}mo`;
        const years = Math.floor(days / 365);
        return `${years}y`;
    }

    function closeTreeStatusMenu() {
        const existing = document.getElementById("treeStatusMenu");
        if (existing) existing.remove();
    }

    function openTreeStatusMenu(anchorEl, req) {
        const existing = document.getElementById("treeStatusMenu");
        if (existing && existing.dataset.reqId === req.id) {
            existing.remove();
            return;
        }
        closeTreeStatusMenu();

        const stObj = normalizeStatusObj(req.status);
        const menu = document.createElement("div");
        menu.id = "treeStatusMenu";
        menu.className = "tree-status-menu";
        menu.dataset.reqId = req.id;

        for (const stKey of STATUS_LIST) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "tree-status-option" + (stObj.current === stKey ? " active" : "");

            const pill = document.createElement("span");
            pill.className = `status-pill status-${stKey}`;
            pill.textContent = stKey;

            const tsSpan = document.createElement("span");
            tsSpan.className = "tree-status-ts";
            const tsVal = stKey === "reference" ? "—" : ((stObj.timestamps && stObj.timestamps[stKey]) || "Not set");
            tsSpan.textContent = tsVal;

            btn.appendChild(pill);
            btn.appendChild(tsSpan);

            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const updated = normalizeStatusObj(req.status);
                updated.current = stKey;
                if (stKey !== "reference") {
                    updated.timestamps[stKey] = nowDateTimeStr();
                }
                req.status = updated;
                closeTreeStatusMenu();
                saveRequirementChanges(req);
            });

            menu.appendChild(btn);
        }

        document.body.appendChild(menu);
        const rect = anchorEl.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const top = Math.min(rect.bottom + 4, window.innerHeight - menuRect.height - 8);
        const left = Math.min(rect.left, window.innerWidth - menuRect.width - 8);
        menu.style.top = `${Math.max(8, top)}px`;
        menu.style.left = `${Math.max(8, left)}px`;
    }

    // --- Unified Word-like Document Editor ---
    let currentRenderedReqId = "";
    let currentRenderedDiffState = false;
    let lastLoadedOrSavedDocHtml = null;
    let editorSaveTimer = null;
    let savedSelectionRange = null;

    function createEmbedHtml(embedType, relPath, meta = {}) {
        const embedId = meta.embedId || ("emb_" + Date.now() + "_" + Math.floor(Math.random() * 10000));
        const resolvedUrl = resolveMediaUrl(relPath || "");
        const safeRel = escapeHtml(relPath || "");

        if (embedType === "image") {
            const widthStyle = meta.width ? `width:${parseInt(meta.width, 10)}px;` : "width:360px;";
            const widthAttr = meta.width ? `data-width="${parseInt(meta.width, 10)}"` : `data-width="360"`;
            return `<span class="doc-embed doc-embed-image" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="image" data-rel-path="${safeRel}" ${widthAttr}><img src="${escapeHtml(resolvedUrl)}" style="${widthStyle}" alt="" title="Click to view &amp; zoom" /><span class="doc-embed-toolbar"><button type="button" class="doc-embed-btn" data-action="view-media" title="View &amp; Zoom">🔍</button><button type="button" class="doc-embed-btn" data-action="size-sm" title="Small (200px)">S</button><button type="button" class="doc-embed-btn" data-action="size-md" title="Medium (360px)">M</button><button type="button" class="doc-embed-btn" data-action="size-lg" title="Full Width">L</button><button type="button" class="doc-embed-btn" data-action="replace" title="Replace Image">Replace</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove">×</button></span><span class="doc-resize-handle" title="Drag corner to resize"></span></span>`;
        }
        if (embedType === "video") {
            const widthStyle = meta.width ? `width:${parseInt(meta.width, 10)}px;` : "width:420px;";
            const widthAttr = meta.width ? `data-width="${parseInt(meta.width, 10)}"` : `data-width="420"`;
            const fname = meta.filename || (relPath ? relPath.split("/").pop() : "Video");
            return `<div class="doc-embed doc-embed-video" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="video" data-rel-path="${safeRel}" data-filename="${escapeHtml(fname)}" ${widthAttr}><video controls src="${escapeHtml(resolvedUrl)}" style="${widthStyle}" title="Click to open in detail viewer"></video><div class="doc-embed-toolbar"><button type="button" class="doc-embed-btn" data-action="view-media" title="Open Detail View">🔍 View</button><button type="button" class="doc-embed-btn" data-action="replace">Replace</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove">×</button></div><span class="doc-resize-handle" title="Drag corner to resize"></span></div>`;
        }
        if (embedType === "audio") {
            const fname = meta.filename || (relPath ? relPath.split("/").pop() : "Audio");
            return `<div class="doc-embed doc-embed-audio" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="audio" data-rel-path="${safeRel}" data-filename="${escapeHtml(fname)}"><audio controls src="${escapeHtml(resolvedUrl)}"></audio><span class="doc-audio-label" data-action="view-media" style="cursor:pointer;" title="Click to open in detail viewer">${escapeHtml(fname)}</span><div class="doc-embed-toolbar"><button type="button" class="doc-embed-btn" data-action="view-media" title="Open Detail View">🔍 View</button><button type="button" class="doc-embed-btn" data-action="replace">Replace</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove">×</button></div></div>`;
        }
        if (embedType === "code") {
            const lang = meta.language || "cpp";
            const codeVal = meta.code || "";
            return `<div class="doc-embed doc-embed-code" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="code" data-lang="${escapeHtml(lang)}"><div class="doc-code-bar"><input type="text" class="doc-code-lang" value="${escapeHtml(lang)}" placeholder="language..." title="Language" /><div style="display:flex;gap:4px;"><button type="button" class="doc-embed-btn" data-action="copy-code">Copy</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove Code Block">×</button></div></div><pre class="doc-code-pre" contenteditable="true" spellcheck="false">${escapeHtml(codeVal)}</pre></div>`;
        }
        if (embedType === "math") {
            const latex = meta.latex || "";
            return `<div class="doc-embed doc-embed-math" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="math" data-latex="${escapeHtml(latex)}"><div class="doc-embed-toolbar"><button type="button" class="doc-embed-btn" data-action="edit-math">Edit</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove">×</button></div><div class="doc-math-preview">${renderMathFormulaHtml(latex)}</div><input type="text" class="doc-math-input" value="${escapeHtml(latex)}" placeholder="Enter LaTeX formula, e.g. \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}" /></div>`;
        }
        if (embedType === "math-inline") {
            const latex = meta.latex || "";
            return `<span class="doc-embed doc-embed-math-inline" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="math-inline" data-latex="${escapeHtml(latex)}" title="Click to edit inline LaTeX"><span class="doc-math-inline-preview">${renderMathFormulaHtml(latex)}</span><input type="text" class="doc-math-inline-input" value="${escapeHtml(latex)}" placeholder="LaTeX..." /></span>`;
        }
        if (embedType === "file") {
            const fname = meta.filename || (relPath ? relPath.split("/").pop() : "Attachment");
            return `<span class="doc-embed doc-embed-file" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="file" data-rel-path="${safeRel}" data-filename="${escapeHtml(fname)}"><button type="button" class="doc-file-open" data-action="open-file">📎 <span>${escapeHtml(fname)}</span></button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove attachment">×</button></span>`;
        }
        if (embedType === "table") {
            const sheetJson = meta.sheetData ? (typeof meta.sheetData === "string" ? meta.sheetData : JSON.stringify(meta.sheetData)) : "";
            return `<div class="doc-embed doc-embed-table" contenteditable="false" data-embed-id="${escapeHtml(embedId)}" data-embed-type="table" data-sheet="${escapeHtml(sheetJson)}"><div class="doc-table-bar"><span class="doc-table-label">📊 Spreadsheet</span><div class="doc-table-actions"><button type="button" class="doc-embed-btn" data-action="expand-table" title="Open Fullscreen Spreadsheet">⤢ Expand</button><button type="button" class="doc-embed-btn danger" data-action="delete" title="Remove Spreadsheet">×</button></div></div><div class="doc-table-mount"></div></div>`;
        }
        return "";
    }

    function contentArrayToUnifiedHtml(contentArr) {
        let blocks = Array.isArray(contentArr) ? contentArr : [];
        if (typeof contentArr === "string") {
            try { blocks = JSON.parse(contentArr); } catch (e) { blocks = []; }
        }
        if (!Array.isArray(blocks) || blocks.length === 0) return "";

        // If already saved in unified doc format
        if (blocks.length === 1 && blocks[0] && blocks[0].type === "doc") {
            return String(blocks[0].value || "");
        }

        // Convert legacy block list into seamless unified document HTML
        const parts = [];
        for (const blk of blocks) {
            if (!blk) continue;
            const bType = blk.type || "text";
            const val = String(blk.value || "");
            const meta = blk.meta || {};

            if (bType === "doc") {
                if (val) parts.push(val);
            } else if (bType === "text") {
                if (!val.trim()) continue;
                const lines = val.split(/\r?\n/);
                for (const ln of lines) {
                    parts.push(`<p>${escapeHtml(ln) || "<br>"}</p>`);
                }
            } else if (bType === "image") {
                if (val) parts.push(`<p>${createEmbedHtml("image", val, { width: meta.width || 360 })}</p>`);
            } else if (bType === "video") {
                if (val) parts.push(createEmbedHtml("video", val, { width: meta.width || 420 }));
            } else if (bType === "audio") {
                if (val) parts.push(createEmbedHtml("audio", val, { filename: meta.filename }));
            } else if (bType === "code") {
                parts.push(createEmbedHtml("code", "", { language: meta.language || "cpp", code: val }));
            } else if (bType === "math") {
                parts.push(createEmbedHtml("math", "", { latex: val }));
            } else if (bType === "file") {
                if (val) parts.push(`<p>${createEmbedHtml("file", val, { filename: meta.filename })}</p>`);
            }
        }
        return parts.join("");
    }

    function hydrateEditorCanvasDom(canvas) {
        if (!canvas) return;
        // Resolve relative media URLs into full file:/// or data: URLs for display
        canvas.querySelectorAll(".doc-embed[data-rel-path]").forEach((embed) => {
            const rel = embed.getAttribute("data-rel-path") || "";
            if (!rel) return;
            const url = resolveMediaUrl(rel);
            const mediaEl = embed.querySelector("img, video, audio");
            if (mediaEl && mediaEl.getAttribute("src") !== url) {
                mediaEl.setAttribute("src", url);
            }
        });
        // Ensure code language inputs & math inputs have their live value properties synced
        canvas.querySelectorAll(".doc-embed-code").forEach((embed) => {
            const lang = embed.getAttribute("data-lang") || "cpp";
            const inp = embed.querySelector(".doc-code-lang");
            if (inp) inp.value = lang;
        });
        canvas.querySelectorAll(".doc-embed-math, .doc-embed-math-inline").forEach((embed) => {
            const latex = embed.getAttribute("data-latex") || "";
            const inp = embed.querySelector(".doc-math-input, .doc-math-inline-input");
            const prev = embed.querySelector(".doc-math-preview, .doc-math-inline-preview");
            if (inp) inp.value = latex;
            if (prev) prev.innerHTML = renderMathFormulaHtml(latex);
        });
        // Mount interactive jSpreadsheet CE instances for embedded tables (only when connected to live DOM)
        mountSpreadsheetsInContainer(canvas);
        // Auto-detect and highlight hyperlinks in document text
        autoLinkifyContainer(canvas);
    }

    function normalizeAutoLinkHref(rawUrl) {
        if (!rawUrl) return "";
        const trimmed = rawUrl.trim();
        if (/^https?:\/\//i.test(trimmed)) return trimmed;
        if (/^www\./i.test(trimmed)) return "https://" + trimmed;
        return "";
    }

    function autoLinkifyContainer(container) {
        if (!container) return;
        const urlRegex = /(https?:\/\/[^\s<>"{}|\\^`\[\]]+|www\.[^\s<>"{}|\\^`\[\]]+)/gi;
        const sel = window.getSelection();
        const hasLiveSel = Boolean(sel && sel.rangeCount > 0 && sel.isCollapsed && container.contains(sel.anchorNode));
        const anchorNode = hasLiveSel ? sel.anchorNode : null;
        const anchorOffset = hasLiveSel ? sel.anchorOffset : 0;

        // 1. Absorb adjacent continuation characters typed right after <a> and split out trailing spaces/punctuation
        container.querySelectorAll("a.doc-auto-link").forEach((a) => {
            if (a.closest(".doc-embed")) return;

            // Absorb non-whitespace URL characters immediately following <a> (Chromium contenteditable often types outside <a>)
            while (a.nextSibling && a.nextSibling.nodeType === 3) {
                const nextTxt = a.nextSibling.nodeValue || "";
                const contMatch = nextTxt.match(/^([^\s<>"{}|\\^`\[\]]+)/);
                if (!contMatch) break;
                const chunk = contMatch[1];
                // Do not absorb if it's solely trailing sentence punctuation
                if (/^[.,;:!?)'"]+$/.test(chunk)) break;

                const oldLen = (a.textContent || "").length;
                const caretInNext = (anchorNode === a.nextSibling && anchorOffset <= chunk.length);
                const newOffset = oldLen + anchorOffset;

                if (a.lastChild && a.lastChild.nodeType === 3) {
                    a.lastChild.nodeValue += chunk;
                } else {
                    a.appendChild(document.createTextNode(chunk));
                }

                const rem = nextTxt.slice(chunk.length);
                if (rem.length > 0) {
                    a.nextSibling.nodeValue = rem;
                } else {
                    a.parentNode.removeChild(a.nextSibling);
                }

                if (caretInNext && sel && a.lastChild && a.lastChild.nodeType === 3) {
                    const rng = document.createRange();
                    rng.setStart(a.lastChild, Math.min(newOffset, a.lastChild.length));
                    rng.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(rng);
                    savedSelectionRange = rng.cloneRange();
                }
            }

            // If user typed space or trailing punctuation inside <a>, move it outside after <a>
            const curSel = window.getSelection();
            const curAnchor = (curSel && curSel.rangeCount > 0 && curSel.isCollapsed) ? curSel.anchorNode : null;
            const curOff = (curSel && curSel.rangeCount > 0 && curSel.isCollapsed) ? curSel.anchorOffset : 0;
            const txt = a.textContent || "";
            const urlOnlyMatch = txt.match(/^(https?:\/\/[^\s<>"{}|\\^`\[\]]+|www\.[^\s<>"{}|\\^`\[\]]+)/i);
            if (urlOnlyMatch) {
                let urlPart = urlOnlyMatch[1];
                while (urlPart.length > 0 && /[.,;:!?)'"]$/.test(urlPart)) {
                    if (urlPart.endsWith(")") && (urlPart.match(/\(/g) || []).length >= (urlPart.match(/\)/g) || []).length) {
                        break;
                    }
                    urlPart = urlPart.slice(0, -1);
                }
                const trailing = txt.slice(urlPart.length);
                if (trailing.length > 0 && urlPart.length > 4) {
                    const caretInsideThisA = Boolean(curAnchor && a.contains(curAnchor));
                    a.textContent = urlPart;
                    const afterNode = document.createTextNode(trailing);
                    a.parentNode.insertBefore(afterNode, a.nextSibling);
                    if (caretInsideThisA && curSel) {
                        const rng = document.createRange();
                        if (curOff > urlPart.length) {
                            rng.setStart(afterNode, Math.min(curOff - urlPart.length, afterNode.length));
                        } else if (a.firstChild) {
                            rng.setStart(a.firstChild, Math.min(curOff, urlPart.length));
                        }
                        rng.collapse(true);
                        curSel.removeAllRanges();
                        curSel.addRange(rng);
                        savedSelectionRange = rng.cloneRange();
                    }
                }
                const normalized = normalizeAutoLinkHref(urlPart);
                if (normalized && a.getAttribute("href") !== normalized) {
                    a.setAttribute("href", normalized);
                }
            } else {
                const insideThisLink = Boolean(curAnchor && a.contains(curAnchor));
                const textNode = document.createTextNode(txt);
                a.parentNode.replaceChild(textNode, a);
                if (insideThisLink && curSel) {
                    const rng = document.createRange();
                    rng.setStart(textNode, Math.min(curOff, textNode.length));
                    rng.collapse(true);
                    curSel.removeAllRanges();
                    curSel.addRange(rng);
                    savedSelectionRange = rng.cloneRange();
                }
            }
        });

        // 2. Wrap newly typed/pasted URLs in text nodes outside embeds & links
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => {
                if (!node.nodeValue || !/(https?:\/\/|www\.)/i.test(node.nodeValue)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const parent = node.parentElement;
                if (!parent || parent.closest(".doc-embed, a, code, pre, script, style")) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        const nodesToProcess = [];
        let cur;
        while ((cur = walker.nextNode())) {
            nodesToProcess.push(cur);
        }

        for (const textNode of nodesToProcess) {
            const text = textNode.nodeValue;
            urlRegex.lastIndex = 0;
            const matches = [];
            let m;
            while ((m = urlRegex.exec(text)) !== null) {
                let raw = m[0];
                // Trim trailing sentence punctuation (unless it's a balanced closing paren)
                while (raw.length > 0 && /[.,;:!?)'"]$/.test(raw)) {
                    if (raw.endsWith(")") && (raw.match(/\(/g) || []).length >= (raw.match(/\)/g) || []).length) {
                        break;
                    }
                    raw = raw.slice(0, -1);
                }
                if (raw.length > 4) {
                    matches.push({ start: m.index, end: m.index + raw.length, raw });
                }
            }
            if (matches.length === 0) continue;

            const isCaretInThisNode = (anchorNode === textNode);
            let newCaretNode = null;
            let newCaretOffset = 0;

            const frag = document.createDocumentFragment();
            let lastIdx = 0;
            for (const item of matches) {
                if (item.start > lastIdx) {
                    const beforeTxt = document.createTextNode(text.slice(lastIdx, item.start));
                    if (isCaretInThisNode && anchorOffset >= lastIdx && anchorOffset <= item.start) {
                        newCaretNode = beforeTxt;
                        newCaretOffset = anchorOffset - lastIdx;
                    }
                    frag.appendChild(beforeTxt);
                }
                const href = normalizeAutoLinkHref(item.raw);
                const a = document.createElement("a");
                a.className = "doc-auto-link";
                a.href = href;
                a.title = "Ctrl+Click to open in browser";
                const linkText = document.createTextNode(item.raw);
                a.appendChild(linkText);
                if (isCaretInThisNode && anchorOffset > item.start && anchorOffset <= item.end) {
                    newCaretNode = linkText;
                    newCaretOffset = anchorOffset - item.start;
                }
                frag.appendChild(a);
                lastIdx = item.end;
            }
            if (lastIdx < text.length) {
                const afterTxt = document.createTextNode(text.slice(lastIdx));
                if (isCaretInThisNode && anchorOffset > lastIdx) {
                    newCaretNode = afterTxt;
                    newCaretOffset = anchorOffset - lastIdx;
                }
                frag.appendChild(afterTxt);
            }

            textNode.parentNode.replaceChild(frag, textNode);
            if (isCaretInThisNode && newCaretNode && sel) {
                const rng = document.createRange();
                rng.setStart(newCaretNode, Math.min(newCaretOffset, newCaretNode.length));
                rng.collapse(true);
                sel.removeAllRanges();
                sel.addRange(rng);
                savedSelectionRange = rng.cloneRange();
            }
        }
    }

    function mountSpreadsheetsInContainer(container) {
        if (!container || typeof window.jspreadsheet !== "function") return;
        container.querySelectorAll(".doc-embed-table").forEach((embed) => {
            const mount = embed.querySelector(".doc-table-mount");
            if (!mount || !mount.isConnected || mount._jssInstance) return;
            const readOnly = Boolean(state.diffMode.active);
            mount._jssInstance = mountJspreadsheet(mount, embed.getAttribute("data-sheet") || "", readOnly, {
                height: "300px",
                onDirty: (inst) => {
                    try {
                        embed.setAttribute("data-sheet", JSON.stringify(extractJspreadsheetState(inst)));
                    } catch (err) { }
                    scheduleEditorSave();
                }
            });
        });
    }

    function extractJspreadsheetState(inst) {
        if (!inst) return {};
        const cols = (inst.options && Array.isArray(inst.options.columns))
            ? inst.options.columns.map((c) => ({ title: c.title || "", width: c.width || 110 }))
            : [];
        return {
            data: inst.getData(),
            columns: cols,
            style: (typeof inst.getStyle === "function" ? inst.getStyle() : {}) || {},
            mergeCells: (typeof inst.getMerge === "function" ? inst.getMerge() : {}) || {}
        };
    }

    function mountJspreadsheet(mount, rawSheetJson, readOnly, opts = {}) {
        let parsed = null;
        if (rawSheetJson) {
            try { parsed = JSON.parse(rawSheetJson); } catch (err) { }
        }
        const defaultData = [
            ["", "", "", "", ""],
            ["", "", "", "", ""],
            ["", "", "", "", ""],
            ["", "", "", "", ""],
            ["", "", "", "", ""]
        ];
        const data = (parsed && Array.isArray(parsed.data) && parsed.data.length > 0) ? parsed.data : defaultData;
        const columns = (parsed && Array.isArray(parsed.columns) && parsed.columns.length > 0) ? parsed.columns : undefined;
        const style = (parsed && parsed.style && typeof parsed.style === "object") ? parsed.style : undefined;
        const mergeCells = (parsed && parsed.mergeCells && typeof parsed.mergeCells === "object") ? parsed.mergeCells : undefined;

        const notifyDirty = (el) => {
            if (readOnly || typeof opts.onDirty !== "function") return;
            const inst = el && el.jspreadsheet ? el.jspreadsheet : mount.jspreadsheet;
            if (inst) opts.onDirty(inst);
        };

        const toolbar = readOnly ? false : [
            { type: "i", content: "undo", onclick: function () { mount.jspreadsheet.undo(); } },
            { type: "i", content: "redo", onclick: function () { mount.jspreadsheet.redo(); } },
            { type: "i", content: "format_bold", k: "font-weight", v: "bold" },
            { type: "i", content: "format_italic", k: "font-style", v: "italic" },
            { type: "i", content: "format_align_left", k: "text-align", v: "left" },
            { type: "i", content: "format_align_center", k: "text-align", v: "center" },
            { type: "i", content: "format_align_right", k: "text-align", v: "right" },
            { type: "color", content: "format_color_text", k: "color" },
            { type: "color", content: "format_color_fill", k: "background-color" },
            { type: "i", content: "playlist_add", title: "Insert Row", onclick: function () { mount.jspreadsheet.insertRow(); } },
            { type: "i", content: "view_column", title: "Insert Column", onclick: function () { mount.jspreadsheet.insertColumn(); } }
        ];

        const jssConfig = {
            data,
            minDimensions: [5, 5],
            defaultColWidth: 110,
            tableOverflow: true,
            tableWidth: "100%",
            tableHeight: opts.height || "300px",
            wordWrap: true,
            editable: !readOnly,
            allowInsertRow: !readOnly,
            allowInsertColumn: !readOnly,
            allowDeleteRow: !readOnly,
            allowDeleteColumn: !readOnly,
            allowRenameColumn: !readOnly,
            allowManualInsertRow: !readOnly,
            allowManualInsertColumn: !readOnly,
            columnDrag: !readOnly,
            rowDrag: !readOnly,
            columnSorting: true,
            toolbar,
            onchange: notifyDirty,
            oninsertrow: notifyDirty,
            ondeleterow: notifyDirty,
            oninsertcolumn: notifyDirty,
            ondeletecolumn: notifyDirty,
            onmerge: notifyDirty,
            onresizecolumn: notifyDirty,
            onresizerow: notifyDirty,
            onmoverow: notifyDirty,
            onmovecolumn: notifyDirty,
            onsort: notifyDirty,
            onchangestyle: notifyDirty,
            onpaste: notifyDirty
        };
        if (columns) jssConfig.columns = columns;
        if (style) jssConfig.style = style;
        if (mergeCells) jssConfig.mergeCells = mergeCells;

        return window.jspreadsheet(mount, jssConfig);
    }

    function serializeCanvasToHtml(canvas) {
        if (!canvas) return "";
        // Sync live spreadsheet JSON into data-sheet before cloning so we only persist compact JSON
        canvas.querySelectorAll(".doc-embed-table").forEach((liveEmbed) => {
            const liveMount = liveEmbed.querySelector(".doc-table-mount");
            if (liveMount && liveMount._jssInstance) {
                try {
                    liveEmbed.setAttribute("data-sheet", JSON.stringify(extractJspreadsheetState(liveMount._jssInstance)));
                } catch (err) { }
            }
        });

        const clone = canvas.cloneNode(true);
        clone.querySelectorAll(".selected, .editing").forEach((el) => {
            el.classList.remove("selected", "editing");
        });
        clone.querySelectorAll(".doc-embed-table .doc-table-mount").forEach((m) => {
            m.innerHTML = "";
        });
        // Strip resolved file:/// src attributes in saved HTML (data-rel-path is the portable source of truth;
        // setting a relative src on a detached clone triggers spurious ERR_FILE_NOT_FOUND requests in Chromium)
        clone.querySelectorAll(".doc-embed[data-rel-path]").forEach((embed) => {
            const rel = embed.getAttribute("data-rel-path") || "";
            const mediaEl = embed.querySelector("img, video, audio");
            if (mediaEl && rel) {
                mediaEl.removeAttribute("src");
            }
        });
        clone.querySelectorAll(".doc-embed-code").forEach((embed) => {
            const inp = embed.querySelector(".doc-code-lang");
            if (inp) {
                embed.setAttribute("data-lang", inp.value);
                inp.setAttribute("value", inp.value);
            }
        });
        clone.querySelectorAll(".doc-embed-math, .doc-embed-math-inline").forEach((embed) => {
            const inp = embed.querySelector(".doc-math-input, .doc-math-inline-input");
            if (inp) {
                embed.setAttribute("data-latex", inp.value);
                inp.setAttribute("value", inp.value);
            }
        });
        const raw = clone.innerHTML.trim();
        if (raw === "<br>" || raw === "<p><br></p>" || raw === "<div><br></div>") {
            return "";
        }
        return raw;
    }

    function insertOrWrapInlineMath() {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas || state.diffMode.active) return;

        const rng = restoreSelectionInCanvas();
        const selectedText = rng && !rng.collapsed ? rng.toString().trim() : "";

        const el = insertHtmlAtCursorInCanvas(
            createEmbedHtml("math-inline", "", { latex: selectedText }),
            false
        );
        if (!el) return;

        // If no text was selected, open the inline LaTeX input immediately so the user can type LaTeX
        if (!selectedText) {
            el.classList.add("editing");
            const inp = el.querySelector(".doc-math-inline-input");
            if (inp) {
                inp.focus();
                inp.select();
            }
        }
    }

    function openSpreadsheetExpandModal(embed) {
        if (!embed || typeof window.jspreadsheet !== "function") return;
        const inlineMount = embed.querySelector(".doc-table-mount");
        let currentJson = embed.getAttribute("data-sheet") || "";
        if (inlineMount && inlineMount._jssInstance) {
            try {
                currentJson = JSON.stringify(extractJspreadsheetState(inlineMount._jssInstance));
            } catch (err) { }
        }

        let modalInst = null;
        const syncBack = (inst) => {
            const active = inst || modalInst;
            if (!active || state.diffMode.active) return;
            try {
                const updatedJson = JSON.stringify(extractJspreadsheetState(active));
                embed.setAttribute("data-sheet", updatedJson);
                if (inlineMount) {
                    inlineMount.innerHTML = "";
                    inlineMount._jssInstance = mountJspreadsheet(inlineMount, updatedJson, false, {
                        height: "300px",
                        onDirty: (subInst) => {
                            try {
                                embed.setAttribute("data-sheet", JSON.stringify(extractJspreadsheetState(subInst)));
                            } catch (err) { }
                            scheduleEditorSave();
                        }
                    });
                }
                scheduleEditorSave();
            } catch (err) { }
        };

        showModal(
            "Spreadsheet Editor",
            `<div id="mdlSpreadsheetMount" class="table-modal-mount" style="width:86vw;height:72vh;"></div>`,
            [
                {
                    label: "Done",
                    className: "btn-primary",
                    onClick: () => {
                        syncBack(modalInst);
                        closeModal();
                    }
                }
            ]
        );

        const mdlMount = document.getElementById("mdlSpreadsheetMount");
        if (!mdlMount) return;
        const readOnly = Boolean(state.diffMode.active);
        modalInst = mountJspreadsheet(mdlMount, currentJson, readOnly, {
            height: `${Math.max(360, Math.floor(window.innerHeight * 0.65))}px`,
            onDirty: (inst) => syncBack(inst)
        });
    }

    function openMediaDetailModal(mediaType, srcUrl, filename, relPath) {
        if (!srcUrl) return;
        const safeSrc = escapeHtml(srcUrl);
        const title = filename || (mediaType === "image" ? "Image Viewer" : (mediaType === "video" ? "Video Player" : "Audio Player"));

        const footerButtons = [];
        if (relPath) {
            footerButtons.push({
                label: "Open in System Viewer",
                className: "btn-ghost",
                onClick: () => window.RM.send("openExternalFile", { relative_path: relPath })
            });
        }
        footerButtons.push({ label: "Close", className: "btn-primary", onClick: closeModal });

        if (mediaType === "image") {
            showModal(
                title,
                `
                <div class="media-viewer-container">
                    <div class="media-viewer-toolbar">
                        <span style="font-size:11px;color:#94a3b8;">Scroll wheel to zoom • Drag image to pan • Double-click to toggle zoom</span>
                        <div class="media-viewer-zoom-controls">
                            <button type="button" class="btn btn-xs btn-ghost" id="mvZoomOutBtn" title="Zoom Out">−</button>
                            <span class="media-viewer-zoom-label" id="mvZoomLabel">100%</span>
                            <button type="button" class="btn btn-xs btn-ghost" id="mvZoomInBtn" title="Zoom In">+</button>
                            <button type="button" class="btn btn-xs btn-ghost" id="mvZoomFitBtn" title="Fit to View">Fit</button>
                            <button type="button" class="btn btn-xs btn-ghost" id="mvZoomActualBtn" title="Actual Size (1:1)">1:1</button>
                        </div>
                    </div>
                    <div class="media-viewer-viewport" id="mvViewport">
                        <img class="media-viewer-img" id="mvImage" src="${safeSrc}" alt="${escapeHtml(title)}" />
                    </div>
                </div>
                `,
                footerButtons
            );

            const viewport = document.getElementById("mvViewport");
            const img = document.getElementById("mvImage");
            const zoomLabel = document.getElementById("mvZoomLabel");
            if (!viewport || !img) return;

            let scale = 1;
            let baseFitScale = 1;
            let panX = 0;
            let panY = 0;
            let isPanning = false;
            let startX = 0;
            let startY = 0;

            const applyTransform = () => {
                img.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
                if (zoomLabel) {
                    const pct = baseFitScale > 0 ? Math.round((scale / baseFitScale) * 100) : Math.round(scale * 100);
                    zoomLabel.textContent = `${pct}%`;
                }
            };

            const fitImage = () => {
                const vw = viewport.clientWidth - 24;
                const vh = viewport.clientHeight - 24;
                const nw = img.naturalWidth || img.width || 400;
                const nh = img.naturalHeight || img.height || 300;
                baseFitScale = Math.min(1, vw / nw, vh / nh);
                if (baseFitScale <= 0 || !isFinite(baseFitScale)) baseFitScale = 1;
                scale = baseFitScale;
                panX = 0;
                panY = 0;
                applyTransform();
            };

            if (img.complete && img.naturalWidth) {
                fitImage();
            } else {
                img.addEventListener("load", fitImage, { once: true });
            }

            const zoomByFactor = (factor, focalClientX, focalClientY) => {
                const minScale = Math.min(0.1, baseFitScale * 0.25);
                const maxScale = Math.max(10, baseFitScale * 12);
                const nextScale = Math.max(minScale, Math.min(maxScale, scale * factor));
                if (nextScale === scale) return;

                if (focalClientX !== undefined && focalClientY !== undefined) {
                    const rect = viewport.getBoundingClientRect();
                    const cx = focalClientX - (rect.left + rect.width / 2);
                    const cy = focalClientY - (rect.top + rect.height / 2);
                    const ratio = nextScale / scale;
                    panX = cx - (cx - panX) * ratio;
                    panY = cy - (cy - panY) * ratio;
                }
                scale = nextScale;
                applyTransform();
            };

            viewport.addEventListener("wheel", (e) => {
                e.preventDefault();
                const factor = e.deltaY < 0 ? 1.18 : (1 / 1.18);
                zoomByFactor(factor, e.clientX, e.clientY);
            }, { passive: false });

            viewport.addEventListener("mousedown", (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                isPanning = true;
                startX = e.clientX - panX;
                startY = e.clientY - panY;
                viewport.classList.add("panning");

                const onMove = (me) => {
                    if (!isPanning) return;
                    panX = me.clientX - startX;
                    panY = me.clientY - startY;
                    applyTransform();
                };
                const onUp = () => {
                    isPanning = false;
                    viewport.classList.remove("panning");
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                };
                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
            });

            viewport.addEventListener("dblclick", (e) => {
                if (Math.abs(scale - baseFitScale) < 0.05) {
                    zoomByFactor(2.2, e.clientX, e.clientY);
                } else {
                    fitImage();
                }
            });

            document.getElementById("mvZoomInBtn").addEventListener("click", () => zoomByFactor(1.25));
            document.getElementById("mvZoomOutBtn").addEventListener("click", () => zoomByFactor(0.8));
            document.getElementById("mvZoomFitBtn").addEventListener("click", fitImage);
            document.getElementById("mvZoomActualBtn").addEventListener("click", () => {
                scale = 1;
                panX = 0;
                panY = 0;
                applyTransform();
            });
        } else if (mediaType === "video") {
            showModal(
                title,
                `
                <div class="media-viewer-video-wrap">
                    <video controls autoplay src="${safeSrc}"></video>
                </div>
                `,
                footerButtons
            );
        } else if (mediaType === "audio") {
            showModal(
                title,
                `
                <div class="media-viewer-audio-wrap">
                    <div class="media-viewer-audio-icon">🔊</div>
                    <div style="font-weight:600;color:#e2e8f0;font-size:14px;">${escapeHtml(title)}</div>
                    <audio controls autoplay src="${safeSrc}"></audio>
                </div>
                `,
                footerButtons
            );
        }
    }

    function ensureTrailingParagraph(canvas) {
        if (!canvas || state.diffMode.active) return;
        const last = canvas.lastElementChild;
        if (last && last.classList && last.classList.contains("doc-embed") && last.tagName === "DIV") {
            const p = document.createElement("p");
            p.innerHTML = "<br>";
            canvas.appendChild(p);
        }
    }

    function syncCanvasToRequirementModel(req) {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas || !req || state.diffMode.active) return false;
        const html = serializeCanvasToHtml(canvas);
        lastLoadedOrSavedDocHtml = html;
        req.content = [{ id: "doc_main", type: "doc", value: html, meta: {} }];
        return true;
    }

    function scheduleEditorSave() {
        const req = getFocusedRequirement();
        if (!req || state.diffMode.active) return;
        syncCanvasToRequirementModel(req);
        if (editorSaveTimer) clearTimeout(editorSaveTimer);
        editorSaveTimer = setTimeout(() => {
            editorSaveTimer = null;
            const curReq = getFocusedRequirement();
            if (curReq && curReq.id === req.id) {
                saveRequirementChanges(curReq, false, false);
            }
        }, 280);
    }

    function flushEditorSave() {
        if (editorSaveTimer) {
            clearTimeout(editorSaveTimer);
            editorSaveTimer = null;
        }
        if (state.diffMode.active || !currentRenderedReqId) return;
        const req = state.requirements.find((r) => r.id === currentRenderedReqId);
        const canvas = document.getElementById("docEditorCanvas");
        if (!req || !canvas) return;
        const html = serializeCanvasToHtml(canvas);
        if (lastLoadedOrSavedDocHtml !== null && html !== lastLoadedOrSavedDocHtml) {
            lastLoadedOrSavedDocHtml = html;
            req.content = [{ id: "doc_main", type: "doc", value: html, meta: {} }];
            saveRequirementChanges(req, false, false);
        }
    }

    function renderEditor(forceReloadCanvas = false) {
        const emptyState = document.getElementById("emptyEditorState");
        const editor = document.getElementById("requirementEditor");
        const diffBox = document.getElementById("diffContentComparison");
        const canvas = document.getElementById("docEditorCanvas");

        let req = null;
        if (state.diffMode.active) {
            const diffItems = computeDiffItems();
            req = diffItems.find((x) => x.id === state.focusedReqId) || null;
        } else {
            req = getFocusedRequirement();
        }

        if (!req) {
            currentRenderedReqId = "";
            lastLoadedOrSavedDocHtml = null;
            emptyState.classList.remove("hidden");
            editor.classList.add("hidden");
            return;
        }

        emptyState.classList.add("hidden");
        editor.classList.remove("hidden");

        // Header fields (Concept selector)
        const eqSelect = document.getElementById("reqEqLinkSelect");
        eqSelect.innerHTML = `<option value="">— None (Unique to Product) —</option>`;
        for (const link of state.equivalentLinks) {
            const opt = document.createElement("option");
            opt.value = link.id;
            opt.textContent = link.concept_name;
            if (link.id === req.equivalent_link_id) opt.selected = true;
            eqSelect.appendChild(opt);
        }

        // Diff Comparison Panel if in Diff Mode
        if (state.diffMode.active && req._diffState) {
            diffBox.classList.remove("hidden");
            const baseHtml = req._baseReq ? contentArrayToUnifiedHtml(req._baseReq.content) : "<em>(Not present in Base Version)</em>";
            const targetHtml = req._targetReq ? contentArrayToUnifiedHtml(req._targetReq.content) : "<em>(Deleted in Target Version)</em>";
            const diffTpl = document.createElement("template");
            diffTpl.innerHTML = `
                <div><strong>Version Diff Status: <span style="text-transform:uppercase">${escapeHtml(req._diffState)}</span></strong></div>
                <div class="diff-compare-grid">
                    <div>
                        <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Base Version Content</div>
                        <div class="diff-col" style="white-space:normal;font-family:inherit;">${baseHtml || "<em>Empty</em>"}</div>
                    </div>
                    <div>
                        <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Target Version Content</div>
                        <div class="diff-col" style="white-space:normal;font-family:inherit;">${targetHtml || "<em>Empty</em>"}</div>
                    </div>
                </div>
            `;
            hydrateEditorCanvasDom(diffTpl.content);
            diffBox.replaceChildren(diffTpl.content);
            mountSpreadsheetsInContainer(diffBox);
        } else {
            diffBox.classList.add("hidden");
        }

        if (!canvas) return;
        canvas.contentEditable = state.diffMode.active ? "false" : "true";

        const incomingHtml = contentArrayToUnifiedHtml(req.content);
        const sameContext = (currentRenderedReqId === req.id && currentRenderedDiffState === state.diffMode.active);
        const editorHasFocus = editor.contains(document.activeElement);

        // Do not clobber live DOM while typing in the same requirement
        if (!forceReloadCanvas && sameContext && (editorHasFocus || incomingHtml === lastLoadedOrSavedDocHtml)) {
            return;
        }

        currentRenderedReqId = req.id;
        currentRenderedDiffState = state.diffMode.active;
        lastLoadedOrSavedDocHtml = incomingHtml;
        savedSelectionRange = null;

        // Hydrate inside an inert <template> before attaching to DOM so relative src attributes never trigger
        // premature ERR_FILE_NOT_FOUND requests against frontend/
        const canvasTpl = document.createElement("template");
        canvasTpl.innerHTML = incomingHtml;
        hydrateEditorCanvasDom(canvasTpl.content);
        canvas.replaceChildren(canvasTpl.content);
        mountSpreadsheetsInContainer(canvas);
        ensureTrailingParagraph(canvas);
    }

    function saveRequirementChanges(req, reRenderEditor = false, reRenderTree = true) {
        if (!req || state.diffMode.active) return;
        window.RM.send("updateRequirement", {
            id: req.id,
            title: req.title,
            color: req.color,
            equivalent_link_id: req.equivalent_link_id,
            content: req.content,
            status: normalizeStatusObj(req.status)
        });
        if (reRenderEditor) {
            renderEditor(true);
        }
        if (reRenderTree) {
            renderTree();
        }
        renderTopBar();
    }

    function triggerMediaPicker(req, requestId, blockType) {
        if (!req) return;
        if (window.RM.isNativeWebView()) {
            window.RM.send("pickMediaFile", {
                version_id: req.version_id,
                req_id: req.id,
                block_type: blockType,
                request_id: String(requestId)
            });
        } else {
            const inp = document.createElement("input");
            inp.type = "file";
            if (blockType === "image") inp.accept = "image/*";
            else if (blockType === "video") inp.accept = "video/*";
            else if (blockType === "audio") inp.accept = "audio/*";
            inp.addEventListener("change", () => {
                const file = inp.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                    window.RM.send("saveMediaBase64", {
                        version_id: req.version_id,
                        req_id: req.id,
                        filename: file.name,
                        base64_data: reader.result,
                        block_type: blockType,
                        request_id: String(requestId)
                    });
                };
                reader.readAsDataURL(file);
            });
            inp.click();
        }
    }

    function saveCurrentSelectionRange() {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas) return;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const rng = sel.getRangeAt(0);
        if (canvas.contains(rng.commonAncestorContainer)) {
            savedSelectionRange = rng.cloneRange();
        }
    }

    function restoreSelectionInCanvas() {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas) return null;
        canvas.focus();
        const sel = window.getSelection();
        if (savedSelectionRange && canvas.contains(savedSelectionRange.commonAncestorContainer)) {
            sel.removeAllRanges();
            sel.addRange(savedSelectionRange);
            return savedSelectionRange;
        }
        // Fallback: place caret at the end of canvas
        const rng = document.createRange();
        rng.selectNodeContents(canvas);
        rng.collapse(false);
        sel.removeAllRanges();
        sel.addRange(rng);
        savedSelectionRange = rng.cloneRange();
        return rng;
    }

    function insertHtmlAtCursorInCanvas(htmlString, isBlockEmbed = false) {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas || state.diffMode.active) return null;

        let rng = restoreSelectionInCanvas();
        if (!rng) return null;

        // If caret is currently inside a code block or other embed, move insertion point right after that embed
        const hostEmbed = rng.commonAncestorContainer.nodeType === 1
            ? rng.commonAncestorContainer.closest(".doc-embed")
            : (rng.commonAncestorContainer.parentElement ? rng.commonAncestorContainer.parentElement.closest(".doc-embed") : null);
        if (hostEmbed && canvas.contains(hostEmbed)) {
            rng = document.createRange();
            rng.setStartAfter(hostEmbed);
            rng.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(rng);
        }

        rng.deleteContents();
        const temp = document.createElement("div");
        temp.innerHTML = htmlString;
        const frag = document.createDocumentFragment();
        let lastNode = null;
        while (temp.firstChild) {
            lastNode = frag.appendChild(temp.firstChild);
        }
        rng.insertNode(frag);

        if (lastNode) {
            const afterRng = document.createRange();
            if (isBlockEmbed) {
                let nextEl = lastNode.nextSibling;
                if (!nextEl || (nextEl.nodeType === 1 && nextEl.classList && nextEl.classList.contains("doc-embed"))) {
                    const p = document.createElement("p");
                    p.innerHTML = "<br>";
                    lastNode.parentNode.insertBefore(p, lastNode.nextSibling);
                    nextEl = p;
                }
                afterRng.selectNodeContents(nextEl);
                afterRng.collapse(true);
            } else {
                afterRng.setStartAfter(lastNode);
                afterRng.collapse(true);
            }
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(afterRng);
            savedSelectionRange = afterRng.cloneRange();
        }

        hydrateEditorCanvasDom(canvas);
        ensureTrailingParagraph(canvas);
        scheduleEditorSave();
        return lastNode;
    }

    function updateWordToolbarState() {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas) return;
        const cmds = ["bold", "italic", "underline", "strikeThrough", "justifyLeft", "justifyCenter", "justifyRight", "insertUnorderedList", "insertOrderedList"];
        for (const cmd of cmds) {
            const btn = document.querySelector(`.wt-btn[data-cmd="${cmd}"]`);
            if (btn) {
                let active = false;
                try { active = document.queryCommandState(cmd); } catch (e) { }
                btn.classList.toggle("active", Boolean(active));
            }
        }
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && canvas.contains(sel.anchorNode)) {
            const el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
            if (el) {
                const computed = window.getComputedStyle(el);
                const sizeSelect = document.getElementById("wtFontSize");
                if (sizeSelect && computed.fontSize) {
                    const px = Math.round(parseFloat(computed.fontSize)) + "px";
                    if (Array.from(sizeSelect.options).some((o) => o.value === px)) {
                        sizeSelect.value = px;
                    }
                }
                const blockSelect = document.getElementById("wtBlockFormat");
                if (blockSelect) {
                    const blockTag = el.closest("h1, h2, h3, blockquote, p");
                    blockSelect.value = blockTag ? blockTag.tagName.toUpperCase() : "P";
                }
            }
        }
    }

    function applyExactFontSize(sizePx) {
        const canvas = document.getElementById("docEditorCanvas");
        if (!canvas || state.diffMode.active) return;
        const rng = restoreSelectionInCanvas();
        if (!rng) return;

        if (rng.collapsed) {
            const span = document.createElement("span");
            span.style.fontSize = sizePx;
            span.innerHTML = "&#8203;";
            rng.insertNode(span);
            const newRng = document.createRange();
            newRng.selectNodeContents(span);
            newRng.collapse(false);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(newRng);
            savedSelectionRange = newRng.cloneRange();
        } else {
            document.execCommand("styleWithCSS", false, false);
            document.execCommand("fontSize", false, "7");
            canvas.querySelectorAll('font[size="7"], span[style*="xxx-large"], span[style*="-webkit-xxx-large"]').forEach((node) => {
                const span = document.createElement("span");
                span.style.fontSize = sizePx;
                while (node.firstChild) span.appendChild(node.firstChild);
                node.parentNode.replaceChild(span, node);
            });
            document.execCommand("styleWithCSS", false, true);
            saveCurrentSelectionRange();
        }
        scheduleEditorSave();
    }

    // --- Context Menu ---
    function openTreeContextMenu(x, y, req) {
        const menu = document.getElementById("treeContextMenu");
        menu.innerHTML = "";
        menu.classList.remove("hidden");

        const items = [
            { label: "+ Add Child Requirement", action: () => openAddRequirementModal(req.id) },
            { label: "⊕ Clone Equivalent Here...", action: () => openCloneEquivalentModal(req.id) },
            { sep: true },
            { label: "↑ Move Up (Same Parent)", action: () => window.RM.send("rearrangeRequirement", { id: req.id, direction: "up" }) },
            { label: "↓ Move Down (Same Parent)", action: () => window.RM.send("rearrangeRequirement", { id: req.id, direction: "down" }) },
            { label: "→ Indent", action: () => window.RM.send("indentRequirement", { id: req.id }) },
            { label: "← Outdent", action: () => window.RM.send("outdentRequirement", { id: req.id }) },
            { label: "Reparent (Change Parent)...", action: () => openChangeParentModal(req) },
            { sep: true },
            { label: "Copy Requirement", action: () => copyOrCutRequirement(req, "copy") },
            { label: "Cut Requirement", action: () => copyOrCutRequirement(req, "cut") },
            ...(state.clipboard ? [{ label: `Paste "${state.clipboard.title}" as Child`, action: () => pasteIntoParent(req.id) }] : []),
            { sep: true },
            { label: "Delete Requirement", danger: true, action: () => deleteRequirementById(req.id) }
        ];

        for (const it of items) {
            if (it.sep) {
                const s = document.createElement("div");
                s.className = "ctx-sep";
                menu.appendChild(s);
                continue;
            }
            const div = document.createElement("div");
            div.className = "ctx-item" + (it.danger ? " danger" : "");
            div.textContent = it.label;
            div.addEventListener("click", () => {
                menu.classList.add("hidden");
                it.action();
            });
            menu.appendChild(div);
        }

        const maxX = window.innerWidth - 230;
        const maxY = window.innerHeight - 320;
        menu.style.left = `${Math.min(x, maxX)}px`;
        menu.style.top = `${Math.min(y, maxY)}px`;
    }

    document.addEventListener("click", () => {
        document.getElementById("treeContextMenu").classList.add("hidden");
    });

    function copyOrCutRequirement(req, mode) {
        if (!req) return;
        state.clipboard = { reqId: req.id, mode, title: req.title };
        renderClipboardBanner();
        showToast(`${mode === "cut" ? "Cut" : "Copied"} requirement "${req.title}"`);
    }

    function pasteIntoParent(targetParentId) {
        if (!state.clipboard) return;
        const ver = getSelectedVersion();
        if (!ver) return;
        window.RM.send("pasteRequirement", {
            source_req_id: state.clipboard.reqId,
            mode: state.clipboard.mode,
            target_product_id: state.selectedProductId,
            target_version_id: ver.id,
            target_parent_id: targetParentId || ""
        });
        if (state.clipboard.mode === "cut") {
            state.clipboard = null;
            renderClipboardBanner();
        }
    }

    // --- Modal System ---
    function showModal(title, bodyHtml, footerButtons) {
        const backdrop = document.getElementById("modalBackdrop");
        document.getElementById("modalTitle").textContent = title;
        const body = document.getElementById("modalBody");
        body.innerHTML = bodyHtml;

        const footer = document.getElementById("modalFooter");
        footer.innerHTML = "";
        for (const b of footerButtons) {
            const btn = document.createElement("button");
            btn.className = `btn ${b.className || "btn-ghost"}`;
            btn.textContent = b.label;
            btn.addEventListener("click", () => b.onClick());
            footer.appendChild(btn);
        }
        backdrop.classList.remove("hidden");
    }

    function closeModal() {
        const body = document.getElementById("modalBody");
        if (body) {
            body.querySelectorAll("audio, video").forEach((m) => {
                try {
                    m.pause();
                    m.removeAttribute("src");
                    m.load();
                } catch (e) { }
            });
            body.innerHTML = "";
        }
        document.getElementById("modalBackdrop").classList.add("hidden");
        state.pendingIconCallback = null;
        state.modalPasteHandler = null;
    }

    document.getElementById("modalCloseBtn").addEventListener("click", closeModal);

    function setupModalIconPaste(previewId, clearBtnId, initialIconPath, onIconChange) {
        const previewEl = document.getElementById(previewId);
        const clearBtn = document.getElementById(clearBtnId);

        const updatePreview = (path) => {
            onIconChange(path);
            if (previewEl) {
                previewEl.dataset.fallback = "";
                previewEl.src = path ? resolveMediaUrl(path) : NO_ICON_URL;
            }
            if (clearBtn) {
                clearBtn.classList.toggle("hidden", !path);
            }
        };

        if (previewEl) {
            previewEl.onerror = () => {
                if (!previewEl.dataset.fallback) {
                    previewEl.dataset.fallback = "1";
                    previewEl.src = NO_ICON_URL;
                }
            };
        }
        updatePreview(initialIconPath || "");

        if (clearBtn) {
            clearBtn.addEventListener("click", () => updatePreview(""));
        }

        state.pendingIconCallback = (savedRelPath) => {
            updatePreview(savedRelPath);
            showToast("Icon pasted");
        };

        state.modalPasteHandler = (e) => {
            const items = (e.clipboardData && e.clipboardData.items) || [];
            for (const item of items) {
                if (item.type && item.type.startsWith("image/")) {
                    e.preventDefault();
                    const file = item.getAsFile();
                    if (!file) continue;
                    const reader = new FileReader();
                    reader.onload = () => {
                        window.RM.send("saveIconBase64", {
                            filename: file.name || "pasted_icon.png",
                            base64_data: reader.result,
                            target_context: "modal"
                        });
                    };
                    reader.readAsDataURL(file);
                    return;
                }
            }
        };
    }

    // 1. Add / Edit Product Modal
    function openProductModal(editProd = null) {
        const isEdit = Boolean(editProd);
        const pVers = isEdit ? getProductVersions(editProd.id) : [];
        const latestVer = pVers.length > 0 ? pVers[pVers.length - 1] : null;
        let iconPath = isEdit
            ? (latestVer ? (latestVer.version_icon || "") : (editProd.product_icon || ""))
            : "";

        const otherProds = state.products.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.product_name)}</option>`).join("");
        const iconLabel = isEdit && latestVer
            ? "Latest Version Icon (paste image with Ctrl+V)"
            : "Initial Version Icon (paste image with Ctrl+V)";

        showModal(
            isEdit ? "Edit Product" : "Add Product",
            `
            <div class="form-row">
                <label>Product Name</label>
                <input id="mdlProdName" class="form-input" type="text" value="${escapeHtml(isEdit ? editProd.product_name : "")}" placeholder="e.g. iOS Client, Web Dashboard" />
            </div>
            ${!isEdit ? `
            <div class="form-row">
                <label>Initialization Mode</label>
                <select id="mdlProdCopyFrom" class="form-select-sm">
                    <option value="">Create from empty (initial version 0.0.0)</option>
                    ${otherProds}
                </select>
                <span style="font-size:11px;color:#64748b;">Copying from an existing product clones its latest version requirements on disk and creates equivalent links.</span>
            </div>` : ""}
            <div class="form-row">
                <label>${iconLabel}</label>
                <div class="icon-paste-zone" tabindex="0">
                    <img id="mdlProdIconPreview" class="icon-paste-preview" alt="Icon preview" />
                    <div class="icon-paste-info">
                        <span>Press <strong>Ctrl+V</strong> to paste an image directly from clipboard.</span>
                        <button type="button" class="btn btn-xs btn-ghost hidden" id="mdlClearProdIconBtn">Clear Icon</button>
                    </div>
                </div>
            </div>
            `,
            [
                { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                {
                    label: isEdit ? "Save Changes" : "Create Product",
                    className: "btn-primary",
                    onClick: () => {
                        const name = document.getElementById("mdlProdName").value.trim() || "New Product";
                        const icon = iconPath;
                        if (isEdit) {
                            window.RM.send("updateProduct", {
                                id: editProd.id,
                                product_name: name,
                                product_icon: icon,
                                focused_requirement_id: editProd.focused_requirement_id || ""
                            });
                            if (latestVer) {
                                window.RM.send("updateVersion", {
                                    id: latestVer.id,
                                    version_number: latestVer.version_number,
                                    version_name: latestVer.version_name,
                                    version_description: latestVer.version_description,
                                    version_icon: icon,
                                    release_date: latestVer.release_date
                                });
                            }
                        } else {
                            const copyFrom = document.getElementById("mdlProdCopyFrom").value;
                            window.RM.send("addProduct", {
                                product_name: name,
                                product_icon: icon,
                                copy_from_product_id: copyFrom
                            });
                        }
                        closeModal();
                    }
                }
            ]
        );

        setupModalIconPaste("mdlProdIconPreview", "mdlClearProdIconBtn", iconPath, (p) => {
            iconPath = p;
        });
    }

    // 2. Add / Edit Version Modal
    function openVersionModal(editVer = null) {
        const isEdit = Boolean(editVer);
        const pVers = getProductVersions(state.selectedProductId);
        const latestVer = pVers.length ? pVers[pVers.length - 1] : null;

        let defaultVerNum = "0.1.0";
        if (!isEdit && latestVer) {
            const parts = (latestVer.version_number || "0.0.0").split(".").map((x) => parseInt(x, 10) || 0);
            parts[1] = (parts[1] || 0) + 1;
            defaultVerNum = parts.join(".");
        }

        let iconVal = isEdit ? (editVer.version_icon || "") : (latestVer ? latestVer.version_icon || "" : "");

        showModal(
            isEdit ? `Edit Version v${editVer.version_number}` : `Add New Version (Clones from ${latestVer ? "v" + latestVer.version_number : "Empty"})`,
            `
            ${!isEdit && latestVer ? `<div style="font-size:12px;color:#93c5fd;background:rgba(59,130,246,0.12);padding:8px 10px;border-radius:6px;border:1px solid rgba(59,130,246,0.35);">
                Every requirement and media folder of <strong>v${escapeHtml(latestVer.version_number)}</strong> will be physically cloned on disk for this new version.
            </div>` : ""}
            <div class="form-row">
                <label>Version Number</label>
                <input id="mdlVerNum" class="form-input" type="text" value="${escapeHtml(isEdit ? editVer.version_number : defaultVerNum)}" placeholder="e.g. 1.0.0" />
            </div>
            <div class="form-row">
                <label>Version Name</label>
                <input id="mdlVerName" class="form-input" type="text" value="${escapeHtml(isEdit ? editVer.version_name : "")}" placeholder="e.g. Beta Release" />
            </div>
            <div class="form-row">
                <label>Version Description</label>
                <textarea id="mdlVerDesc" class="block-textarea" style="min-height:54px;">${escapeHtml(isEdit ? editVer.version_description : "")}</textarea>
            </div>
            <div class="form-row">
                <label>Release Date (Defaults to creation date)</label>
                <input id="mdlVerDate" class="form-input" type="date" value="${escapeHtml(isEdit ? editVer.release_date : todayDateStr())}" />
            </div>
            <div class="form-row">
                <label>Version Icon (paste image with Ctrl+V)</label>
                <div class="icon-paste-zone" tabindex="0">
                    <img id="mdlVerIconPreview" class="icon-paste-preview" alt="Icon preview" />
                    <div class="icon-paste-info">
                        <span>Press <strong>Ctrl+V</strong> to paste an image directly from clipboard.</span>
                        <button type="button" class="btn btn-xs btn-ghost hidden" id="mdlClearVerIconBtn">Clear Icon</button>
                    </div>
                </div>
            </div>
            `,
            [
                { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                {
                    label: isEdit ? "Save Version" : "Clone & Create Version",
                    className: "btn-primary",
                    onClick: () => {
                        const vnum = document.getElementById("mdlVerNum").value.trim() || "0.1.0";
                        const vname = document.getElementById("mdlVerName").value.trim();
                        const vdesc = document.getElementById("mdlVerDesc").value.trim();
                        const vdate = document.getElementById("mdlVerDate").value.trim() || todayDateStr();
                        const vicon = iconVal;

                        if (isEdit) {
                            window.RM.send("updateVersion", {
                                id: editVer.id,
                                version_number: vnum,
                                version_name: vname,
                                version_description: vdesc,
                                version_icon: vicon,
                                release_date: vdate
                            });
                        } else {
                            window.RM.send("addVersion", {
                                product_id: state.selectedProductId,
                                version_number: vnum,
                                version_name: vname,
                                version_description: vdesc,
                                version_icon: vicon,
                                release_date: vdate
                            });
                        }
                        closeModal();
                    }
                }
            ]
        );

        setupModalIconPaste("mdlVerIconPreview", "mdlClearVerIconBtn", iconVal, (p) => {
            iconVal = p;
        });
    }

    // 3. Add Requirement Modal
    function openAddRequirementModal(parentId = "", afterReqId = "") {
        const ver = getSelectedVersion();
        if (!ver) {
            showToast("Please create or select a version first.");
            return;
        }
        const statusOptionsHtml = STATUS_LIST
            .map((st) => `<option value="${st}" ${st === "reference" ? "selected" : ""}>${st.charAt(0).toUpperCase() + st.slice(1)}</option>`)
            .join("");

        const submitAddReq = () => {
            const titleEl = document.getElementById("mdlReqTitle");
            const colorEl = document.getElementById("mdlReqColor");
            const statusEl = document.getElementById("mdlReqStatus");
            const title = (titleEl ? titleEl.value.trim() : "") || "New Requirement";
            const color = (colorEl ? colorEl.value : "") || "#2c2c2c";
            const chosenStatus = statusEl ? statusEl.value : "reference";

            state.pendingNewReqStatus = chosenStatus !== "reference" ? chosenStatus : "";
            window.RM.send("addRequirement", {
                product_id: state.selectedProductId,
                version_id: ver.id,
                parent_id: parentId || "",
                after_req_id: afterReqId || "",
                title,
                color
            });
            if (parentId) state.collapsedReqs.delete(parentId);
            closeModal();
        };

        showModal(
            afterReqId ? "Add Sibling Requirement" : (parentId ? "Add Child Requirement" : "Add Root Requirement"),
            `
            <div class="form-row">
                <label>Requirement Title</label>
                <input id="mdlReqTitle" class="form-input" type="text" placeholder="e.g. OAuth2 Token Refresh" autofocus />
            </div>
            <div class="form-row">
                <label>Status</label>
                <select id="mdlReqStatus" class="form-select-sm">${statusOptionsHtml}</select>
            </div>
            <div class="form-row">
                <label>Base Color</label>
                <input id="mdlReqColor" type="color" class="req-color-picker" value="#2c2c2c" />
            </div>
            `,
            [
                { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                {
                    label: "Add Requirement",
                    className: "btn-primary",
                    onClick: submitAddReq
                }
            ]
        );

        ["mdlReqTitle", "mdlReqColor", "mdlReqStatus"].forEach((id) => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener("keydown", (e) => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        submitAddReq();
                    }
                });
            }
        });

        setTimeout(() => {
            const el = document.getElementById("mdlReqTitle");
            if (el) el.focus();
        }, 50);
    }

    function openLinkExistingConceptModal() {
        const req = getFocusedRequirement();
        if (!req) {
            showToast("Select a requirement first to link a concept.");
            return;
        }
        const links = state.equivalentLinks || [];
        if (links.length === 0) {
            showToast("No existing concepts yet. Use Alt+C to create one.");
            return;
        }

        let selectedIdx = 0;
        let lastSearchedQuery = "";

        const renderList = (query = "") => {
            const listEl = document.getElementById("mdlConceptSearchList");
            if (!listEl) return;
            const q = query.trim().toLowerCase();
            const filtered = q
                ? links.filter((l) => (l.concept_name || "").toLowerCase().includes(q) || (l.id || "").toLowerCase().includes(q))
                : links;

            if (filtered.length === 0) {
                listEl.innerHTML = `<div style="padding:12px; color:var(--text-muted); font-size:12px; text-align:center;">No matching concepts.</div>`;
                selectedIdx = -1;
                return;
            }
            if (selectedIdx < 0 || selectedIdx >= filtered.length) {
                selectedIdx = 0;
            }

            listEl.innerHTML = filtered
                .map((l, idx) => {
                    const isCurrent = req.equivalent_link_id === l.id;
                    const isHighlighted = idx === selectedIdx;
                    return `<div class="concept-search-item" data-link-id="${escapeHtml(l.id)}" data-idx="${idx}" style="display:flex; align-items:center; justify-content:space-between; padding:8px 10px; border-radius:6px; cursor:pointer; font-size:12.5px; background:${isHighlighted ? "var(--bg-hover, rgba(59,130,246,0.12))" : "transparent"}; border:1px solid ${isHighlighted ? "var(--accent, #3b82f6)" : "transparent"};">
                        <span style="font-weight:${isCurrent ? "600" : "500"}; color:var(--text-primary);">${escapeHtml(l.concept_name || l.id)}</span>
                        <span style="font-size:11px; color:var(--text-muted);">${isCurrent ? "Linked" : escapeHtml(l.id)}</span>
                    </div>`;
                })
                .join("");

            listEl.querySelectorAll(".concept-search-item").forEach((itemEl) => {
                itemEl.addEventListener("mouseenter", () => {
                    selectedIdx = Number(itemEl.dataset.idx);
                    listEl.querySelectorAll(".concept-search-item").forEach((el, i) => {
                        el.style.background = i === selectedIdx ? "var(--bg-hover, rgba(59,130,246,0.12))" : "transparent";
                        el.style.borderColor = i === selectedIdx ? "var(--accent, #3b82f6)" : "transparent";
                    });
                });
                itemEl.addEventListener("click", () => {
                    const linkId = itemEl.dataset.linkId;
                    if (!linkId) return;
                    req.equivalent_link_id = linkId;
                    saveRequirementChanges(req);
                    closeModal();
                    const chosen = links.find((x) => x.id === linkId);
                    showToast(`Linked to "${chosen ? chosen.concept_name : linkId}"`);
                });
            });
        };

        showModal(
            "Link Existing Concept",
            `
            <div class="form-row">
                <label>Search Concepts (press Enter to search)</label>
                <input id="mdlConceptSearchInput" class="form-input" type="text" placeholder="Type concept name and press Enter..." autocomplete="off" />
            </div>
            <div id="mdlConceptSearchList" style="max-height:260px; overflow-y:auto; display:flex; flex-direction:column; gap:3px; border:1px solid var(--border); border-radius:6px; padding:4px; background:var(--bg-secondary);"></div>
            `,
            [{ label: "Cancel", className: "btn-ghost", onClick: closeModal }]
        );

        renderList("");

        const searchEl = document.getElementById("mdlConceptSearchInput");
        if (searchEl) {
            searchEl.addEventListener("keydown", (e) => {
                const listEl = document.getElementById("mdlConceptSearchList");
                const items = listEl ? Array.from(listEl.querySelectorAll(".concept-search-item")) : [];
                if (e.key === "ArrowDown" && items.length > 0) {
                    e.preventDefault();
                    selectedIdx = (selectedIdx + 1) % items.length;
                    renderList(lastSearchedQuery);
                    const active = listEl.querySelector(`.concept-search-item[data-idx="${selectedIdx}"]`);
                    if (active) active.scrollIntoView({ block: "nearest" });
                } else if (e.key === "ArrowUp" && items.length > 0) {
                    e.preventDefault();
                    selectedIdx = (selectedIdx - 1 + items.length) % items.length;
                    renderList(lastSearchedQuery);
                    const active = listEl.querySelector(`.concept-search-item[data-idx="${selectedIdx}"]`);
                    if (active) active.scrollIntoView({ block: "nearest" });
                } else if (e.key === "Enter") {
                    e.preventDefault();
                    if (searchEl.value !== lastSearchedQuery) {
                        lastSearchedQuery = searchEl.value;
                        selectedIdx = 0;
                        renderList(lastSearchedQuery);
                    } else if (items.length > 0 && selectedIdx >= 0 && items[selectedIdx]) {
                        items[selectedIdx].click();
                    }
                }
            });
            requestAnimationFrame(() => searchEl.focus());
            setTimeout(() => searchEl.focus(), 50);
        }
    }

    // 4. Add by Cloning Existing Requirement from Other Products + Equivalent Link
    // Spec: "add by cloning existed requirement (from other products) and create an equivalent link"
    function openCloneEquivalentModal(targetParentId = "") {
        const ver = getSelectedVersion();
        if (!ver) return;

        const otherProducts = state.products.filter((p) => p.id !== state.selectedProductId);
        if (otherProducts.length === 0) {
            showToast("Create another product first to clone requirements across products.");
            return;
        }

        // Gather requirements from the latest version of each other product
        const candidateReqs = [];
        for (const op of otherProducts) {
            const opVers = getProductVersions(op.id);
            if (opVers.length === 0) continue;
            const latestVer = opVers[opVers.length - 1];
            const reqs = state.requirements.filter((r) => r.version_id === latestVer.id);
            for (const r of reqs) {
                candidateReqs.push({ prod: op, ver: latestVer, req: r });
            }
        }

        const optionsHtml = candidateReqs
            .map((c) => `<option value="${escapeHtml(c.req.id)}" data-title="${escapeHtml(c.req.title)}">[${escapeHtml(c.prod.product_name)} · v${escapeHtml(c.ver.version_number)}] ${escapeHtml(c.req.title)}</option>`)
            .join("");

        showModal(
            "Clone Requirement from Another Product & Link Equivalent",
            `
            <div class="form-row">
                <label>Select Source Requirement from Other Product</label>
                <select id="mdlCloneSourceReq" class="form-select-sm">
                    ${optionsHtml || `<option value="">No requirements in other products</option>`}
                </select>
            </div>
            <div class="form-row">
                <label>Equivalent Link Concept Name</label>
                <input id="mdlCloneConceptName" class="form-input" type="text" value="${candidateReqs.length ? escapeHtml(candidateReqs[0].req.title) : ""}" placeholder="e.g. Login, Logout, User Profile" />
                <span style="font-size:11px;color:#64748b;">Creates or reuses an equivalent_link entry linking this requirement across products.</span>
            </div>
            `,
            [
                { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                {
                    label: "Clone & Link",
                    className: "btn-primary",
                    onClick: () => {
                        const srcId = document.getElementById("mdlCloneSourceReq").value;
                        const concept = document.getElementById("mdlCloneConceptName").value.trim();
                        if (!srcId) return;
                        window.RM.send("cloneRequirement", {
                            source_req_id: srcId,
                            target_product_id: state.selectedProductId,
                            target_version_id: ver.id,
                            target_parent_id: targetParentId || "",
                            concept_name: concept
                        });
                        closeModal();
                    }
                }
            ]
        );

        const sel = document.getElementById("mdlCloneSourceReq");
        if (sel) {
            sel.addEventListener("change", () => {
                const chosen = candidateReqs.find((c) => c.req.id === sel.value);
                if (chosen) {
                    document.getElementById("mdlCloneConceptName").value = chosen.req.title;
                }
            });
        }
    }

    // 5. Change Parent Modal
    function openChangeParentModal(req) {
        if (!req) return;
        const verReqs = getActiveVersionRequirements().filter((r) => r.id !== req.id);
        const optionsHtml = verReqs
            .map((r) => `<option value="${escapeHtml(r.id)}" ${r.id === req.parent_id ? "selected" : ""}>${escapeHtml(r.title)}</option>`)
            .join("");

        showModal(
            `Change Parent of "${req.title}"`,
            `
            <div class="form-row">
                <label>Select New Parent Requirement</label>
                <select id="mdlNewParentSelect" class="form-select-sm">
                    <option value="">— Root (No Parent) —</option>
                    ${optionsHtml}
                </select>
            </div>
            `,
            [
                { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                {
                    label: "Change Parent",
                    className: "btn-primary",
                    onClick: () => {
                        const newParentId = document.getElementById("mdlNewParentSelect").value;
                        if (newParentId && isReqDescendantOf(newParentId, req.id, getActiveVersionRequirements())) {
                            showToast("Cannot reparent a requirement into its own child.");
                            return;
                        }
                        window.RM.send("changeRequirementParent", {
                            id: req.id,
                            new_parent_id: newParentId
                        });
                        closeModal();
                    }
                }
            ]
        );
    }

    // 6. Equivalent Link Table Modal
    // Spec: "equivalent_link table: id, concept_name: string - the concept that this link represents, e.g. 'Login', 'Logout', 'User Profile'"
    function openEquivalentLinkTableModal() {
        function buildRowsHtml() {
            if (state.equivalentLinks.length === 0) {
                return `<tr><td colspan="4" style="text-align:center;color:#64748b;">No equivalent links defined yet.</td></tr>`;
            }
            return state.equivalentLinks.map((link) => {
                const linkedProds = new Set();
                for (const r of state.requirements) {
                    if (r.equivalent_link_id === link.id) {
                        const p = state.products.find((x) => x.id === r.product_id);
                        if (p) linkedProds.add(p.product_name);
                    }
                }
                const prodNames = Array.from(linkedProds).join(", ") || "None";
                return `
                    <tr>
                        <td style="font-family:monospace;font-size:11px;color:#94a3b8;">${escapeHtml(link.id)}</td>
                        <td>
                            <input type="text" class="form-input eq-concept-input" data-id="${escapeHtml(link.id)}" value="${escapeHtml(link.concept_name)}" style="width:100%" />
                        </td>
                        <td><span class="eq-pill">${escapeHtml(prodNames)} (${linkedProds.size})</span></td>
                        <td>
                            <button class="btn btn-xs btn-danger-ghost eq-del-btn" data-id="${escapeHtml(link.id)}">Delete</button>
                        </td>
                    </tr>
                `;
            }).join("");
        }

        showModal(
            "Equivalent Link Table (Cross-Product Concepts)",
            `
            <div style="display:flex;gap:8px;">
                <input id="mdlNewConceptInput" class="form-input" style="flex:1" type="text" placeholder="New concept name, e.g. Login, Logout, User Profile..." />
                <button class="btn btn-sm btn-primary" id="mdlAddConceptBtn">+ Add Concept</button>
            </div>
            <div style="max-height:550px;min-width:900px;overflow-y:auto;border:1px solid var(--border-color);border-radius:6px;">
                <table class="eq-table">
                    <thead>
                        <tr>
                            <th>ID</th>
                            <th>Concept Name</th>
                            <th>Linked Products</th>
                            <th>Action</th>
                        </tr>
                    </thead>
                    <tbody id="eqTableBody">
                        ${buildRowsHtml()}
                    </tbody>
                </table>
            </div>
            `,
            [
                { label: "Close", className: "btn-primary", onClick: closeModal }
            ]
        );

        const tbody = document.getElementById("eqTableBody");
        const refreshRows = () => {
            if (tbody) tbody.innerHTML = buildRowsHtml();
        };
        state.refreshOpenEqTable = () => {
            if (document.getElementById("eqTableBody") === tbody) {
                refreshRows();
            }
        };

        const addConceptFromModal = () => {
            const inp = document.getElementById("mdlNewConceptInput");
            const val = inp ? inp.value.trim() : "";
            if (!val) return;
            if (inp) inp.value = "";
            window.RM.send("upsertEquivalentLink", { id: "", concept_name: val });
        };

        document.getElementById("mdlAddConceptBtn").addEventListener("click", addConceptFromModal);
        const newConceptInp = document.getElementById("mdlNewConceptInput");
        if (newConceptInp) {
            newConceptInp.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    addConceptFromModal();
                }
            });
        }

        if (tbody) {
            tbody.addEventListener("change", (e) => {
                const inp = e.target.closest(".eq-concept-input");
                if (!inp) return;
                window.RM.send("upsertEquivalentLink", {
                    id: inp.dataset.id,
                    concept_name: inp.value.trim()
                });
            });

            tbody.addEventListener("click", (e) => {
                const delBtn = e.target.closest(".eq-del-btn");
                if (!delBtn) return;
                const delId = delBtn.dataset.id;
                state.equivalentLinks = state.equivalentLinks.filter((l) => l.id !== delId);
                for (const r of state.requirements) {
                    if (r.equivalent_link_id === delId) r.equivalent_link_id = "";
                }
                refreshRows();
                window.RM.send("deleteEquivalentLink", { id: delId });
            });
        }
    }

    // --- Event Listeners Setup ---
    function bindGlobalEvents() {
        // Metadata inputs
        const saveMeta = () => {
            window.RM.send("updateMetadata", {
                project_name: document.getElementById("metaProjectName").value.trim(),
                author: document.getElementById("metaAuthor").value.trim(),
                created_datetime: document.getElementById("metaCreatedDate").value.trim()
            });
        };
        document.getElementById("metaProjectName").addEventListener("change", saveMeta);
        document.getElementById("metaAuthor").addEventListener("change", saveMeta);
        document.getElementById("metaCreatedDate").addEventListener("change", saveMeta);

        // File buttons (.requira)
        document.getElementById("btnNewProject").addEventListener("click", () => {
            showModal(
                "Create New Project",
                `
                <div class="form-row">
                    <label>Project Name</label>
                    <input id="mdlNewProjName" class="form-input" type="text" value="New Requira Project" />
                </div>
                <div class="form-row">
                    <label>Author</label>
                    <input id="mdlNewProjAuthor" class="form-input" type="text" value="${escapeHtml(state.metadata.author || "Author")}" />
                </div>
                `,
                [
                    { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                    {
                        label: "Create Project",
                        className: "btn-primary",
                        onClick: () => {
                            window.RM.send("newProject", {
                                project_name: document.getElementById("mdlNewProjName").value.trim(),
                                author: document.getElementById("mdlNewProjAuthor").value.trim()
                            });
                            closeModal();
                        }
                    }
                ]
            );
        });

        document.getElementById("btnOpenProject").addEventListener("click", () => {
            flushEditorSave();
            window.RM.send("openProject", {});
        });

        document.getElementById("btnSaveProject").addEventListener("click", () => {
            flushEditorSave();
            window.RM.send("saveProject", { saveAs: false });
        });

        document.getElementById("btnSaveAsProject").addEventListener("click", () => {
            flushEditorSave();
            window.RM.send("saveProject", { saveAs: true });
        });

        // Keyboard shortcuts for file operations: Ctrl+O, Ctrl+S, Ctrl+Shift+S, Ctrl+N
        document.addEventListener("keydown", (e) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
            const modalOpen = !document.getElementById("modalBackdrop").classList.contains("hidden");
            if (modalOpen) return;

            const key = e.key.toLowerCase();
            if (key === "o" && !e.shiftKey) {
                e.preventDefault();
                flushEditorSave();
                window.RM.send("openProject", {});
            } else if (key === "s" && e.shiftKey) {
                e.preventDefault();
                flushEditorSave();
                window.RM.send("saveProject", { saveAs: true });
            } else if (key === "s" && !e.shiftKey) {
                e.preventDefault();
                flushEditorSave();
                window.RM.send("saveProject", { saveAs: false });
            } else if (key === "n" && !e.shiftKey) {
                e.preventDefault();
                flushEditorSave();
                document.getElementById("btnNewProject").click();
            }
        });

        // Requirement Tree & Concept keyboard shortcuts (disabled while focusing inside the editor or inputs/modals)
        document.addEventListener("keydown", (e) => {
            const modalOpen = !document.getElementById("modalBackdrop").classList.contains("hidden");
            if (modalOpen) {
                if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                    const cancelBtn = Array.from(document.querySelectorAll("#modalFooter button"))
                        .find((btn) => btn.textContent.trim().toLowerCase() === "cancel");
                    if (cancelBtn) {
                        e.preventDefault();
                        cancelBtn.click();
                    }
                }
                return;
            }

            const activeEl = document.activeElement;
            const inEditorOrInput = (el) => {
                if (!el) return false;
                const tag = (el.tagName || "").toUpperCase();
                if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
                if (el.isContentEditable) return true;
                if (el.closest && (el.closest("#rightContentPane") || el.closest("#docEditorCanvas") || el.closest(".doc-embed-table") || el.closest(".jexcel_container") || el.closest(".tree-inline-edit"))) {
                    return true;
                }
                return false;
            };
            if (inEditorOrInput(e.target) || inEditorOrInput(activeEl)) return;

            // If the status dropdown menu is open, handle Up/Down/Enter/Esc for it
            const statusMenu = document.getElementById("treeStatusMenu");
            if (statusMenu) {
                const options = Array.from(statusMenu.querySelectorAll(".tree-status-option"));
                if (e.key === "Escape") {
                    e.preventDefault();
                    closeTreeStatusMenu();
                    return;
                }
                if (options.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                    e.preventDefault();
                    let idx = options.findIndex((o) => o.classList.contains("active"));
                    if (idx < 0) idx = 0;
                    idx = e.key === "ArrowDown"
                        ? (idx + 1) % options.length
                        : (idx - 1 + options.length) % options.length;
                    options.forEach((o, i) => o.classList.toggle("active", i === idx));
                    return;
                }
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    const activeOpt = statusMenu.querySelector(".tree-status-option.active") || options[0];
                    if (activeOpt) activeOpt.click();
                    return;
                }
            }

            const keyLower = e.key.toLowerCase();
            const isPlain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
            const isCtrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
            const isAlt = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

            if (isPlain && e.key === "Escape") {
                if (state.clipboard) {
                    e.preventDefault();
                    state.clipboard = null;
                    renderClipboardBanner();
                    showToast("Exited paste mode");
                }
            } else if (isPlain && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                const visibleRows = Array.from(document.querySelectorAll("#treeContainer .tree-row[data-req-id]"))
                    .filter((row) => row.offsetParent !== null);
                if (visibleRows.length > 0) {
                    e.preventDefault();
                    let idx = visibleRows.findIndex((r) => r.dataset.reqId === state.focusedReqId);
                    if (idx < 0) {
                        idx = 0;
                    } else {
                        idx = e.key === "ArrowDown"
                            ? Math.min(visibleRows.length - 1, idx + 1)
                            : Math.max(0, idx - 1);
                    }
                    const nextRow = visibleRows[idx];
                    if (nextRow && nextRow.dataset.reqId) {
                        focusRequirement(nextRow.dataset.reqId);
                        nextRow.scrollIntoView({ block: "nearest" });
                    }
                }
            } else if (isPlain && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                if (state.focusedReqId) {
                    const activeRow = document.querySelector(`#treeContainer .tree-row[data-req-id="${CSS.escape(state.focusedReqId)}"]`);
                    const chev = activeRow ? activeRow.querySelector(".tree-chevron:not(.placeholder)") : null;
                    if (chev) {
                        e.preventDefault();
                        chev.click();
                    }
                }
            } else if (isPlain && e.key === " ") {
                const req = getFocusedRequirement();
                if (req && !state.diffMode.active) {
                    const activeRow = document.querySelector(`#treeContainer .tree-row[data-req-id="${CSS.escape(req.id)}"]`);
                    const stBtn = activeRow ? activeRow.querySelector(".tree-status-btn") : null;
                    if (stBtn) {
                        e.preventDefault();
                        openTreeStatusMenu(stBtn, req);
                    }
                }
            } else if (isPlain && e.key === "Enter") {
                if (state.focusedReqId && !state.diffMode.active) {
                    const activeRow = document.querySelector(`#treeContainer .tree-row[data-req-id="${CSS.escape(state.focusedReqId)}"]`);
                    const titleEl = activeRow ? activeRow.querySelector(".tree-title") : null;
                    if (titleEl) {
                        e.preventDefault();
                        titleEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
                    }
                }
            } else if ((isCtrl || isAlt) && keyLower === "a") {
                e.preventDefault();
                const req = getFocusedRequirement();
                openAddRequirementModal(req ? req.id : "");
            } else if (isCtrl && keyLower === "c") {
                const req = getFocusedRequirement();
                if (req) {
                    e.preventDefault();
                    copyOrCutRequirement(req, "copy");
                }
            } else if (isCtrl && keyLower === "x") {
                const req = getFocusedRequirement();
                if (req) {
                    e.preventDefault();
                    copyOrCutRequirement(req, "cut");
                }
            } else if (isCtrl && keyLower === "v") {
                if (state.clipboard) {
                    e.preventDefault();
                    const req = getFocusedRequirement();
                    pasteIntoParent(req ? req.id : "");
                }
            } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Delete") {
                if (state.focusedReqId) {
                    e.preventDefault();
                    deleteRequirementById(state.focusedReqId);
                }
            } else if (isAlt && e.key === "ArrowLeft") {
                if (state.focusedReqId) {
                    e.preventDefault();
                    window.RM.send("outdentRequirement", { id: state.focusedReqId });
                }
            } else if (isAlt && e.key === "ArrowRight") {
                if (state.focusedReqId) {
                    e.preventDefault();
                    window.RM.send("indentRequirement", { id: state.focusedReqId });
                }
            } else if (isAlt && e.key === "ArrowUp") {
                if (state.focusedReqId) {
                    e.preventDefault();
                    window.RM.send("rearrangeRequirement", { id: state.focusedReqId, direction: "up" });
                }
            } else if (isAlt && e.key === "ArrowDown") {
                if (state.focusedReqId) {
                    e.preventDefault();
                    window.RM.send("rearrangeRequirement", { id: state.focusedReqId, direction: "down" });
                }
            } else if (isPlain && keyLower === "a") {
                e.preventDefault();
                const req = getFocusedRequirement();
                openAddRequirementModal(req ? req.parent_id : "", req ? req.id : "");
            } else if (isPlain && keyLower === "c") {
                e.preventDefault();
                openLinkExistingConceptModal();
            } else if (isAlt && keyLower === "c") {
                e.preventDefault();
                openQuickNewConceptModal();
            }
        });

        // Product buttons
        document.getElementById("btnAddProduct").addEventListener("click", () => openProductModal(null));

        // Search bar
        const searchInput = document.getElementById("searchInput");
        const clearSearchBtn = document.getElementById("btnClearSearch");
        searchInput.addEventListener("input", () => {
            state.searchQuery = searchInput.value;
            clearSearchBtn.classList.toggle("hidden", !state.searchQuery);
            renderTree();
        });
        clearSearchBtn.addEventListener("click", () => {
            state.searchQuery = "";
            searchInput.value = "";
            clearSearchBtn.classList.add("hidden");
            renderTree();
        });

        // Version buttons
        document.getElementById("btnAddVersion").addEventListener("click", () => openVersionModal(null));

        // Smooth horizontal wheel scrolling for product & version tabs
        const enableHorizontalWheelScroll = (el) => {
            if (!el) return;
            let targetScroll = el.scrollLeft;
            let rafId = null;

            const step = () => {
                const diff = targetScroll - el.scrollLeft;
                if (Math.abs(diff) < 0.5) {
                    el.scrollLeft = targetScroll;
                    rafId = null;
                    return;
                }
                el.scrollLeft += diff * 0.22;
                rafId = requestAnimationFrame(step);
            };

            el.addEventListener("wheel", (e) => {
                const maxScroll = el.scrollWidth - el.clientWidth;
                if (maxScroll <= 0 || e.deltaY === 0) return;
                e.preventDefault();
                if (rafId === null) targetScroll = el.scrollLeft;
                targetScroll = Math.max(0, Math.min(maxScroll, targetScroll + e.deltaY));
                if (rafId === null) {
                    rafId = requestAnimationFrame(step);
                }
            }, { passive: false });
        };
        enableHorizontalWheelScroll(document.getElementById("productTabs"));
        enableHorizontalWheelScroll(document.getElementById("versionTabs"));

        // Toggle Product & Version bar visibility
        const btnTogglePVBar = document.getElementById("btnToggleProductVersionBar");
        if (btnTogglePVBar) {
            btnTogglePVBar.addEventListener("click", () => {
                const pvBar = document.querySelector(".product-version-bar");
                if (!pvBar) return;
                const isCollapsed = pvBar.classList.toggle("collapsed");
                btnTogglePVBar.setAttribute("aria-expanded", String(!isCollapsed));
                btnTogglePVBar.title = isCollapsed ? "Show Product & Version bar" : "Hide Product & Version bar";
                const poly = btnTogglePVBar.querySelector("polyline");
                if (poly) {
                    poly.setAttribute("points", isCollapsed ? "6 9 12 15 18 9" : "18 15 12 9 6 15");
                }
            });
        }

        // Version Diff controls
        document.getElementById("btnToggleDiff").addEventListener("click", () => {
            const pVers = getProductVersions(state.selectedProductId);
            if (pVers.length < 2) {
                showToast("Create at least 2 versions of this product (click '+ Clone Version') to compare versions.");
                return;
            }
            state.diffMode.active = true;
            state.diffMode.baseVersionId = pVers[0].id;
            state.diffMode.targetVersionId = pVers[pVers.length - 1].id;
            renderAll();
        });

        document.getElementById("btnExitDiff").addEventListener("click", () => {
            state.diffMode.active = false;
            renderAll();
        });

        document.getElementById("diffBaseSelect").addEventListener("change", (e) => {
            state.diffMode.baseVersionId = e.target.value;
            renderTree();
            renderEditor();
        });

        document.getElementById("diffTargetSelect").addEventListener("change", (e) => {
            state.diffMode.targetVersionId = e.target.value;
            renderTree();
            renderEditor();
        });

        // Equivalent Link Table button
        document.getElementById("btnOpenEqTable").addEventListener("click", openEquivalentLinkTableModal);

        // Tree toolbar buttons
        document.getElementById("btnAddRootReq").addEventListener("click", () => openAddRequirementModal(""));
        document.getElementById("btnAddChildReq").addEventListener("click", () => {
            const req = getFocusedRequirement();
            openAddRequirementModal(req ? req.id : "");
        });
        document.getElementById("btnCloneFromOtherProd").addEventListener("click", () => {
            const req = getFocusedRequirement();
            openCloneEquivalentModal(req ? req.parent_id : "");
        });

        document.getElementById("btnMoveUp").addEventListener("click", () => {
            if (state.focusedReqId) window.RM.send("rearrangeRequirement", { id: state.focusedReqId, direction: "up" });
        });
        document.getElementById("btnMoveDown").addEventListener("click", () => {
            if (state.focusedReqId) window.RM.send("rearrangeRequirement", { id: state.focusedReqId, direction: "down" });
        });
        document.getElementById("btnIndent").addEventListener("click", () => {
            if (state.focusedReqId) window.RM.send("indentRequirement", { id: state.focusedReqId });
        });
        document.getElementById("btnOutdent").addEventListener("click", () => {
            if (state.focusedReqId) window.RM.send("outdentRequirement", { id: state.focusedReqId });
        });
        document.getElementById("btnChangeParent").addEventListener("click", () => {
            const req = getFocusedRequirement();
            if (req) openChangeParentModal(req);
        });

        document.getElementById("btnCopyReq").addEventListener("click", () => {
            copyOrCutRequirement(getFocusedRequirement(), "copy");
        });
        document.getElementById("btnCutReq").addEventListener("click", () => {
            copyOrCutRequirement(getFocusedRequirement(), "cut");
        });
        document.getElementById("btnPasteReq").addEventListener("click", () => {
            const req = getFocusedRequirement();
            pasteIntoParent(req ? req.id : "");
        });
        document.getElementById("btnPasteAtRoot").addEventListener("click", () => {
            pasteIntoParent("");
        });
        document.getElementById("btnClearClipboard").addEventListener("click", () => {
            state.clipboard = null;
            renderClipboardBanner();
        });
        document.getElementById("btnDeleteReq").addEventListener("click", () => {
            if (state.focusedReqId) deleteRequirementById(state.focusedReqId);
        });

        // Requirement Editor header fields (Concept only)
        document.getElementById("reqEqLinkSelect").addEventListener("change", (e) => {
            const req = getFocusedRequirement();
            if (!req) return;
            req.equivalent_link_id = e.target.value;
            saveRequirementChanges(req);
        });

        const openQuickNewConceptModal = () => {
            const req = getFocusedRequirement();
            if (!req) return;
            const submitQuickConcept = () => {
                const inp = document.getElementById("mdlQuickConceptName");
                const cname = (inp ? inp.value.trim() : "") || req.title;
                const newEqId = "eq_" + Date.now();
                // Persist requirement's equivalent_link_id BEFORE upsertEquivalentLink broadcasts projectState
                req.equivalent_link_id = newEqId;
                saveRequirementChanges(req, false, true);
                window.RM.send("upsertEquivalentLink", { id: newEqId, concept_name: cname });
                closeModal();
            };
            showModal(
                "Create & Link Equivalent Concept",
                `
                <div class="form-row">
                    <label>Concept Name</label>
                    <input id="mdlQuickConceptName" class="form-input" type="text" value="${escapeHtml(req.title)}" />
                </div>
                `,
                [
                    { label: "Cancel", className: "btn-ghost", onClick: closeModal },
                    {
                        label: "Create & Link",
                        className: "btn-primary",
                        onClick: submitQuickConcept
                    }
                ]
            );
            const conceptInp = document.getElementById("mdlQuickConceptName");
            if (conceptInp) {
                conceptInp.focus();
                conceptInp.select();
                conceptInp.addEventListener("keydown", (ev) => {
                    if (ev.key === "Enter") {
                        ev.preventDefault();
                        submitQuickConcept();
                    }
                });
            }
        };

        document.getElementById("btnQuickNewConcept").addEventListener("click", openQuickNewConceptModal);

        document.addEventListener("click", (e) => {
            const menu = document.getElementById("treeStatusMenu");
            if (menu && !menu.contains(e.target) && !e.target.closest(".tree-status-btn")) {
                closeTreeStatusMenu();
            }
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                closeTreeStatusMenu();
            }
        });

        // --- Unified Word-like Editor Toolbar & Canvas Events ---
        try {
            document.execCommand("styleWithCSS", false, true);
        } catch (e) { }

        const docCanvas = document.getElementById("docEditorCanvas");

        document.addEventListener("selectionchange", () => {
            if (!docCanvas) return;
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && docCanvas.contains(sel.anchorNode)) {
                saveCurrentSelectionRange();
                updateWordToolbarState();
            }
        });

        // Standard formatting command buttons
        document.querySelectorAll(".wt-btn[data-cmd]").forEach((btn) => {
            btn.addEventListener("mousedown", (e) => {
                // Keep focus & selection inside the document canvas
                e.preventDefault();
            });
            btn.addEventListener("click", () => {
                if (state.diffMode.active) return;
                const cmd = btn.getAttribute("data-cmd");
                restoreSelectionInCanvas();
                document.execCommand(cmd, false, null);
                saveCurrentSelectionRange();
                updateWordToolbarState();
                scheduleEditorSave();
            });
        });

        const clearFmtBtn = document.getElementById("wtClearFormat");
        if (clearFmtBtn) {
            clearFmtBtn.addEventListener("mousedown", (e) => e.preventDefault());
            clearFmtBtn.addEventListener("click", () => {
                if (state.diffMode.active) return;
                restoreSelectionInCanvas();
                document.execCommand("removeFormat", false, null);
                saveCurrentSelectionRange();
                updateWordToolbarState();
                scheduleEditorSave();
            });
        }

        // Paragraph Block Format (Normal, H1, H2, H3, Quote)
        const wtBlockFormat = document.getElementById("wtBlockFormat");
        if (wtBlockFormat) {
            wtBlockFormat.addEventListener("change", () => {
                if (state.diffMode.active) return;
                restoreSelectionInCanvas();
                document.execCommand("formatBlock", false, `<${wtBlockFormat.value}>`);
                saveCurrentSelectionRange();
                scheduleEditorSave();
            });
        }

        // Font Family
        const wtFontName = document.getElementById("wtFontName");
        if (wtFontName) {
            wtFontName.addEventListener("change", () => {
                if (state.diffMode.active) return;
                restoreSelectionInCanvas();
                document.execCommand("fontName", false, wtFontName.value);
                saveCurrentSelectionRange();
                scheduleEditorSave();
            });
        }

        // Exact Font Size
        const wtFontSize = document.getElementById("wtFontSize");
        if (wtFontSize) {
            wtFontSize.addEventListener("change", () => {
                if (state.diffMode.active) return;
                applyExactFontSize(wtFontSize.value);
            });
        }

        // Text ForeColor & Highlight Color (Split Buttons: Click applies current color, Dropdown chooses color)
        const setupSplitColorControl = ({
            applyBtnId, dropBtnId, inputId, barId, menuId, cmd, defaultColor, swatches, allowTransparent
        }) => {
            const applyBtn = document.getElementById(applyBtnId);
            const dropBtn = document.getElementById(dropBtnId);
            const colorInput = document.getElementById(inputId);
            const colorBar = document.getElementById(barId);
            const menu = document.getElementById(menuId);
            let currentColor = (colorInput && colorInput.value) || defaultColor;

            const applyColor = (val) => {
                if (state.diffMode.active) return;
                restoreSelectionInCanvas();
                document.execCommand(cmd, false, val);
                saveCurrentSelectionRange();
                scheduleEditorSave();
            };

            const setChosenColor = (val, shouldApply = true) => {
                currentColor = val;
                if (colorBar) {
                    colorBar.style.background = val === "transparent"
                        ? "repeating-linear-gradient(45deg,#475569,#475569 3px,#1e293b 3px,#1e293b 6px)"
                        : val;
                }
                if (colorInput && /^#[0-9a-fA-F]{6}$/.test(val)) {
                    colorInput.value = val;
                }
                if (shouldApply) {
                    applyColor(val);
                }
            };

            if (menu) {
                const swatchHtml = swatches
                    .map((c) => `<button type="button" class="wt-color-swatch" data-color="${c}" style="background:${c};" title="${c}"></button>`)
                    .join("");
                menu.innerHTML = `
                    <div class="wt-color-swatches">${swatchHtml}</div>
                    <div class="wt-color-menu-footer">
                        ${allowTransparent ? `<button type="button" class="wt-color-menu-action" data-color="transparent">No Highlight</button>` : ""}
                        <button type="button" class="wt-color-menu-action" data-custom="1">Custom Color...</button>
                    </div>
                `;

                menu.addEventListener("mousedown", (e) => e.preventDefault());
                menu.addEventListener("click", (e) => {
                    const sw = e.target.closest("[data-color]");
                    if (sw) {
                        setChosenColor(sw.getAttribute("data-color"), true);
                        menu.classList.add("hidden");
                        return;
                    }
                    const customBtn = e.target.closest("[data-custom]");
                    if (customBtn && colorInput) {
                        menu.classList.add("hidden");
                        colorInput.click();
                    }
                });
            }

            if (applyBtn) {
                applyBtn.addEventListener("mousedown", (e) => e.preventDefault());
                applyBtn.addEventListener("click", () => {
                    if (menu) menu.classList.add("hidden");
                    applyColor(currentColor);
                });
            }

            if (dropBtn && menu) {
                dropBtn.addEventListener("mousedown", (e) => e.preventDefault());
                dropBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const wasHidden = menu.classList.contains("hidden");
                    document.querySelectorAll(".wt-color-popover").forEach((el) => el.classList.add("hidden"));
                    if (wasHidden) menu.classList.remove("hidden");
                });
            }

            if (colorInput) {
                colorInput.addEventListener("input", () => {
                    setChosenColor(colorInput.value, true);
                });
            }
        };

        setupSplitColorControl({
            applyBtnId: "wtForeColorApply",
            dropBtnId: "wtForeColorDrop",
            inputId: "wtForeColor",
            barId: "wtForeColorBar",
            menuId: "wtForeColorMenu",
            cmd: "foreColor",
            defaultColor: "#f8fafc",
            swatches: [
                "#f8fafc", "#cbd5e1", "#94a3b8", "#000000", "#ef4444", "#f97316",
                "#eab308", "#22c55e", "#10b981", "#06b6d4", "#3b82f6", "#8b5cf6",
                "#ec4899", "#fca5a5", "#fde047", "#86efac", "#93c5fd", "#c4b5fd"
            ],
            allowTransparent: false
        });

        setupSplitColorControl({
            applyBtnId: "wtHiliteColorApply",
            dropBtnId: "wtHiliteColorDrop",
            inputId: "wtHiliteColor",
            barId: "wtHiliteColorBar",
            menuId: "wtHiliteColorMenu",
            cmd: "hiliteColor",
            defaultColor: "#eab308",
            swatches: [
                "#eab308", "#fde047", "#f97316", "#ef4444", "#22c55e", "#10b981",
                "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#475569", "#1e293b"
            ],
            allowTransparent: true
        });

        document.addEventListener("click", (e) => {
            if (!e.target.closest(".wt-color-split")) {
                document.querySelectorAll(".wt-color-popover").forEach((el) => el.classList.add("hidden"));
            }
        });

        // Insert Rich Objects (Image, Audio, Video, Code, Math, File)
        document.querySelectorAll(".wt-insert-btn[data-insert]").forEach((btn) => {
            btn.addEventListener("mousedown", () => {
                saveCurrentSelectionRange();
            });
            btn.addEventListener("click", () => {
                const req = getFocusedRequirement();
                if (!req || state.diffMode.active) return;
                const insertType = btn.getAttribute("data-insert");

                if (insertType === "code") {
                    const el = insertHtmlAtCursorInCanvas(createEmbedHtml("code", "", { language: "cpp", code: "" }), true);
                    if (el) {
                        const pre = el.querySelector(".doc-code-pre");
                        if (pre) pre.focus();
                    }
                } else if (insertType === "math-inline") {
                    insertOrWrapInlineMath();
                } else if (insertType === "math") {
                    const rng = restoreSelectionInCanvas();
                    const selText = rng && !rng.collapsed ? rng.toString().trim() : "";
                    const el = insertHtmlAtCursorInCanvas(createEmbedHtml("math", "", { latex: selText }), true);
                    if (el && !selText) {
                        el.classList.add("editing");
                        const inp = el.querySelector(".doc-math-input");
                        if (inp) inp.focus();
                    }
                } else if (insertType === "table") {
                    insertHtmlAtCursorInCanvas(createEmbedHtml("table", "", {}), true);
                } else if (insertType === "image" || insertType === "audio" || insertType === "video" || insertType === "file") {
                    triggerMediaPicker(req, "insert_" + Date.now(), insertType);
                }
            });
        });

        // Canvas editing, embed interactions & resize handles
        if (docCanvas) {
            docCanvas.addEventListener("input", (e) => {
                if (state.diffMode.active) return;
                if (e.target && e.target.classList) {
                    if (e.target.classList.contains("doc-code-lang")) {
                        const embed = e.target.closest(".doc-embed-code");
                        if (embed) embed.setAttribute("data-lang", e.target.value);
                    } else if (e.target.classList.contains("doc-math-input")) {
                        const embed = e.target.closest(".doc-embed-math");
                        if (embed) {
                            embed.setAttribute("data-latex", e.target.value);
                            const prev = embed.querySelector(".doc-math-preview");
                            if (prev) prev.innerHTML = renderMathFormulaHtml(e.target.value);
                        }
                    } else if (e.target.classList.contains("doc-math-inline-input")) {
                        const embed = e.target.closest(".doc-embed-math-inline");
                        if (embed) {
                            embed.setAttribute("data-latex", e.target.value);
                            const prev = embed.querySelector(".doc-math-inline-preview");
                            if (prev) prev.innerHTML = renderMathFormulaHtml(e.target.value);
                        }
                    }
                }
                if (!e.target || !e.target.closest || !e.target.closest(".doc-embed")) {
                    autoLinkifyContainer(docCanvas);
                }
                scheduleEditorSave();
            });

            docCanvas.addEventListener("blur", () => {
                flushEditorSave();
            });

            const openEmbedInDetailModal = (embed) => {
                if (!embed) return;
                const eType = embed.getAttribute("data-embed-type");
                const relPath = embed.getAttribute("data-rel-path") || "";
                const fname = embed.getAttribute("data-filename") || (relPath ? relPath.split("/").pop() : "");
                const mediaEl = embed.querySelector("img, video, audio");
                const srcUrl = (mediaEl && mediaEl.getAttribute("src")) || resolveMediaUrl(relPath);
                if (srcUrl && (eType === "image" || eType === "video" || eType === "audio")) {
                    openMediaDetailModal(eType, srcUrl, fname, relPath);
                }
            };

            // Click handling inside canvas (hyperlinks, selecting embeds, toolbar actions, media viewer modal, inline math editing)
            docCanvas.addEventListener("click", (e) => {
                const anchor = e.target.closest("a");
                if (anchor && !anchor.closest(".doc-embed")) {
                    e.preventDefault();
                    if (e.ctrlKey || e.metaKey) {
                        const rawHref = anchor.getAttribute("href") || anchor.textContent || "";
                        const url = normalizeAutoLinkHref(rawHref) || rawHref.trim();
                        if (url) {
                            if (window.RM && window.RM.isNativeWebView()) {
                                window.RM.send("openExternalUrl", { url });
                            } else {
                                window.open(url, "_blank", "noopener,noreferrer");
                            }
                        }
                    }
                    return;
                }
                const actionBtn = e.target.closest("[data-action]");
                if (actionBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    const act = actionBtn.getAttribute("data-action");
                    const embed = actionBtn.closest(".doc-embed");
                    const req = getFocusedRequirement();
                    if (!embed || !req) return;

                    if (act === "view-media") {
                        openEmbedInDetailModal(embed);
                    } else if (act === "delete") {
                        if (!state.diffMode.active) {
                            embed.remove();
                            scheduleEditorSave();
                        }
                    } else if (act === "replace") {
                        if (!state.diffMode.active) {
                            const eType = embed.getAttribute("data-embed-type") || "image";
                            const eId = embed.getAttribute("data-embed-id") || ("emb_" + Date.now());
                            embed.setAttribute("data-embed-id", eId);
                            triggerMediaPicker(req, "replace_" + eId, eType);
                        }
                    } else if (act === "size-sm" || act === "size-md" || act === "size-lg") {
                        if (!state.diffMode.active) {
                            const media = embed.querySelector("img, video");
                            if (media) {
                                const w = act === "size-sm" ? 200 : (act === "size-md" ? 380 : docCanvas.clientWidth - 64);
                                media.style.width = `${w}px`;
                                embed.setAttribute("data-width", String(w));
                                scheduleEditorSave();
                            }
                        }
                    } else if (act === "copy-code") {
                        const pre = embed.querySelector(".doc-code-pre");
                        navigator.clipboard.writeText(pre ? pre.textContent : "");
                        showToast("Copied code to clipboard");
                    } else if (act === "edit-math") {
                        if (!state.diffMode.active) {
                            embed.classList.toggle("editing");
                            const inp = embed.querySelector(".doc-math-input");
                            if (inp && embed.classList.contains("editing")) inp.focus();
                        }
                    } else if (act === "open-file") {
                        const rel = embed.getAttribute("data-rel-path");
                        if (rel) window.RM.send("openExternalFile", { relative_path: rel });
                    } else if (act === "expand-table") {
                        openSpreadsheetExpandModal(embed);
                    }
                    return;
                }

                // Highlight selected embed when clicked
                docCanvas.querySelectorAll(".doc-embed.selected").forEach((el) => el.classList.remove("selected"));
                const clickedEmbed = e.target.closest(".doc-embed");
                if (clickedEmbed) {
                    clickedEmbed.classList.add("selected");

                    // Clicking an image, video, or audio opens the detail viewer modal
                    const eType = clickedEmbed.getAttribute("data-embed-type");
                    if (eType === "image" && e.target.tagName === "IMG") {
                        openEmbedInDetailModal(clickedEmbed);
                        return;
                    }
                    if (eType === "video" && e.target.tagName === "VIDEO") {
                        // If clicked above the bottom 38px native control bar, open detail modal
                        const rect = e.target.getBoundingClientRect();
                        if (e.clientY < rect.bottom - 38) {
                            e.preventDefault();
                            e.target.pause();
                            openEmbedInDetailModal(clickedEmbed);
                            return;
                        }
                    }
                    if (eType === "audio" && e.target.tagName !== "AUDIO") {
                        openEmbedInDetailModal(clickedEmbed);
                        return;
                    }

                    if ((clickedEmbed.classList.contains("doc-embed-math") || clickedEmbed.classList.contains("doc-embed-math-inline")) && !state.diffMode.active) {
                        docCanvas.querySelectorAll(".doc-embed-math.editing, .doc-embed-math-inline.editing").forEach((el) => {
                            if (el !== clickedEmbed) el.classList.remove("editing");
                        });
                        clickedEmbed.classList.add("editing");
                        const inp = clickedEmbed.querySelector(".doc-math-input, .doc-math-inline-input");
                        if (inp && e.target !== inp) {
                            inp.focus();
                            inp.select();
                        }
                    }
                } else {
                    docCanvas.querySelectorAll(".doc-embed-math.editing, .doc-embed-math-inline.editing").forEach((el) => el.classList.remove("editing"));
                }
            });

            // Drag corner handle to resize images or videos smoothly
            docCanvas.addEventListener("mousedown", (e) => {
                const handle = e.target.closest(".doc-resize-handle");
                if (!handle || state.diffMode.active) return;
                const embed = handle.closest(".doc-embed");
                const media = embed ? embed.querySelector("img, video") : null;
                if (!embed || !media) return;

                e.preventDefault();
                e.stopPropagation();
                embed.classList.add("selected");
                const startX = e.clientX;
                const startWidth = media.getBoundingClientRect().width || 300;
                const maxWidth = Math.max(120, docCanvas.clientWidth - 64);

                const onMove = (moveEv) => {
                    const newW = Math.round(Math.max(80, Math.min(maxWidth, startWidth + (moveEv.clientX - startX))));
                    media.style.width = `${newW}px`;
                    embed.setAttribute("data-width", String(newW));
                };
                const onUp = () => {
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                    scheduleEditorSave();
                };
                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
            });

            // Keyboard handling inside code blocks, inline math, and block math inputs
            docCanvas.addEventListener("keydown", (e) => {
                if (state.diffMode.active) return;
                if (e.target && e.target.closest && e.target.closest(".doc-embed-table")) {
                    return;
                }

                // Shortcut Ctrl+M to convert selection to inline math (or insert inline math at cursor)
                if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "m") {
                    e.preventDefault();
                    insertOrWrapInlineMath();
                    return;
                }

                const codePre = e.target.closest && e.target.closest(".doc-code-pre");
                if (codePre) {
                    if (e.key === "Tab") {
                        e.preventDefault();
                        document.execCommand("insertText", false, "    ");
                        scheduleEditorSave();
                        return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        document.execCommand("insertLineBreak");
                        scheduleEditorSave();
                        return;
                    }
                    if (e.key === "Enter" && e.shiftKey) {
                        e.preventDefault();
                        const embed = codePre.closest(".doc-embed-code");
                        if (embed) {
                            let nextP = embed.nextElementSibling;
                            if (!nextP || nextP.classList.contains("doc-embed")) {
                                nextP = document.createElement("p");
                                nextP.innerHTML = "<br>";
                                embed.parentNode.insertBefore(nextP, embed.nextSibling);
                            }
                            docCanvas.focus();
                            const rng = document.createRange();
                            rng.selectNodeContents(nextP);
                            rng.collapse(true);
                            const sel = window.getSelection();
                            sel.removeAllRanges();
                            sel.addRange(rng);
                            savedSelectionRange = rng.cloneRange();
                            scheduleEditorSave();
                        }
                        return;
                    }
                }

                const inlineMathInp = e.target.closest && e.target.closest(".doc-math-inline-input");
                if (inlineMathInp && (e.key === "Enter" || e.key === "Escape")) {
                    e.preventDefault();
                    const embed = inlineMathInp.closest(".doc-embed-math-inline");
                    if (embed) {
                        embed.classList.remove("editing", "selected");
                        docCanvas.focus();
                        const rng = document.createRange();
                        rng.setStartAfter(embed);
                        rng.collapse(true);
                        const sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(rng);
                        savedSelectionRange = rng.cloneRange();
                        scheduleEditorSave();
                    }
                    return;
                }

                const mathInp = e.target.closest && e.target.closest(".doc-math-input");
                if (mathInp && (e.key === "Enter" || e.key === "Escape")) {
                    e.preventDefault();
                    const embed = mathInp.closest(".doc-embed-math");
                    if (embed) {
                        embed.classList.remove("editing", "selected");
                        let nextP = embed.nextElementSibling;
                        if (!nextP) {
                            nextP = document.createElement("p");
                            nextP.innerHTML = "<br>";
                            embed.parentNode.appendChild(nextP);
                        }
                        docCanvas.focus();
                        const rng = document.createRange();
                        rng.selectNodeContents(nextP);
                        rng.collapse(true);
                        const sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(rng);
                        savedSelectionRange = rng.cloneRange();
                        scheduleEditorSave();
                    }
                }
            });

            // Drag & drop files (images, audio, video, attachments) directly into the document
            docCanvas.addEventListener("dragover", (e) => {
                if (state.diffMode.active) return;
                if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "copy";
                }
            });

            docCanvas.addEventListener("drop", (e) => {
                if (state.diffMode.active) return;
                const files = e.dataTransfer && e.dataTransfer.files;
                if (!files || files.length === 0) return;
                const req = getFocusedRequirement();
                if (!req) return;
                e.preventDefault();

                if (document.caretRangeFromPoint) {
                    const dropRng = document.caretRangeFromPoint(e.clientX, e.clientY);
                    if (dropRng && docCanvas.contains(dropRng.commonAncestorContainer)) {
                        savedSelectionRange = dropRng;
                    }
                }

                Array.from(files).forEach((file) => {
                    let bType = "file";
                    if (file.type.startsWith("image/")) bType = "image";
                    else if (file.type.startsWith("video/")) bType = "video";
                    else if (file.type.startsWith("audio/")) bType = "audio";

                    const reader = new FileReader();
                    reader.onload = () => {
                        window.RM.send("saveMediaBase64", {
                            version_id: req.version_id,
                            req_id: req.id,
                            filename: file.name || "dropped_file",
                            base64_data: reader.result,
                            block_type: bType,
                            request_id: "insert_" + Date.now() + "_" + Math.floor(Math.random() * 1000)
                        });
                    };
                    reader.readAsDataURL(file);
                });
            });
        }

        // Paste image/GIF directly from clipboard into modal icon or at caret in requirement document
        document.addEventListener("paste", (e) => {
            const modalOpen = !document.getElementById("modalBackdrop").classList.contains("hidden");
            if (modalOpen) {
                if (state.modalPasteHandler) {
                    state.modalPasteHandler(e);
                }
                return;
            }

            const req = getFocusedRequirement();
            if (!req || state.diffMode.active) return;

            // Plain text paste inside code blocks
            if (e.target && e.target.closest && e.target.closest(".doc-code-pre")) {
                const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
                if (text) {
                    e.preventDefault();
                    document.execCommand("insertText", false, text);
                    scheduleEditorSave();
                    return;
                }
            }

            const items = (e.clipboardData && e.clipboardData.items) || [];
            for (const item of items) {
                if (item.type && item.type.startsWith("image/")) {
                    e.preventDefault();
                    saveCurrentSelectionRange();
                    const file = item.getAsFile();
                    if (!file) continue;
                    const reader = new FileReader();
                    reader.onload = () => {
                        window.RM.send("saveMediaBase64", {
                            version_id: req.version_id,
                            req_id: req.id,
                            filename: file.name || "clipboard.png",
                            base64_data: reader.result,
                            block_type: "image",
                            request_id: "insert_" + Date.now()
                        });
                    };
                    reader.readAsDataURL(file);
                    return;
                }
            }
        });
    }

    // --- Handle Incoming Messages from Backend ---
    window.RM.onMessage((msg) => {
        if (!msg || !msg.action) return;

        if (msg.action === "projectState") {
            const pl = msg.payload || {};
            state.workspaceDir = pl.workspaceDir || "";
            state.currentFilePath = pl.currentFilePath || "";
            state.metadata = pl.metadata || state.metadata;
            state.equivalentLinks = pl.equivalentLinks || [];
            state.products = pl.products || [];
            state.versions = pl.versions || [];
            state.requirements = pl.requirements || [];

            if (pl.statusMessage) {
                if (
                    pl.statusMessage.startsWith("Saved project to ") ||
                    pl.statusMessage.startsWith("Loaded project from ") ||
                    pl.statusMessage === "Created new project"
                ) {
                    state.isDirty = false;
                    updateSaveButtonLabel();
                }
                if (pl.statusMessage.startsWith("Product added:")) {
                    const newPid = pl.statusMessage.split(":")[1];
                    if (newPid) state.selectedProductId = newPid;
                    showToast("Product created");
                } else if (pl.statusMessage.startsWith("Version added:")) {
                    const newVid = pl.statusMessage.split(":")[1];
                    if (newVid && state.selectedProductId) {
                        state.selectedVersionByProduct[state.selectedProductId] = newVid;
                    }
                    showToast("Version cloned on disk & created");
                } else if (pl.statusMessage.startsWith("Requirement added:")) {
                    const newRid = pl.statusMessage.split(":")[1];
                    if (newRid) {
                        state.focusedReqId = newRid;
                        expandAncestorsOf(newRid);
                        if (state.pendingNewReqStatus) {
                            const newStatus = state.pendingNewReqStatus;
                            state.pendingNewReqStatus = "";
                            const newReq = state.requirements.find((r) => r.id === newRid);
                            if (newReq) {
                                const stObj = normalizeStatusObj(newReq.status);
                                stObj.current = newStatus;
                                if (newStatus !== "reference") {
                                    stObj.timestamps[newStatus] = nowDateTimeStr();
                                }
                                newReq.status = stObj;
                                saveRequirementChanges(newReq);
                            }
                        }
                    }
                } else {
                    showToast(pl.statusMessage);
                }
            }

            // Ensure valid selectedProductId
            if (!state.selectedProductId || !state.products.some((p) => p.id === state.selectedProductId)) {
                state.selectedProductId = state.products.length ? state.products[0].id : "";
            }

            // Ensure valid selectedVersionId for each product
            for (const prod of state.products) {
                const pVers = getProductVersions(prod.id);
                const curVid = state.selectedVersionByProduct[prod.id];
                if (!curVid || !pVers.some((v) => v.id === curVid)) {
                    state.selectedVersionByProduct[prod.id] = pVers.length ? pVers[pVers.length - 1].id : "";
                }
            }

            // Ensure valid focusedReqId
            const activeVerReqs = getActiveVersionRequirements();
            if (!state.focusedReqId || !activeVerReqs.some((r) => r.id === state.focusedReqId)) {
                const prod = getSelectedProduct();
                if (prod && prod.focused_requirement_id && activeVerReqs.some((r) => r.id === prod.focused_requirement_id)) {
                    state.focusedReqId = prod.focused_requirement_id;
                } else if (activeVerReqs.length > 0) {
                    const roots = activeVerReqs.filter((r) => !r.parent_id).sort((a, b) => a.order - b.order);
                    state.focusedReqId = roots.length ? roots[0].id : activeVerReqs[0].id;
                } else {
                    state.focusedReqId = "";
                }
            }

            renderAll();
            if (typeof state.refreshOpenEqTable === "function") {
                state.refreshOpenEqTable();
            }
        } else if (msg.action === "projectSaved") {
            const pl = msg.payload || {};
            if (pl.ok) {
                state.currentFilePath = pl.currentFilePath || state.currentFilePath;
                state.isDirty = false;
                updateSaveButtonLabel();
                renderTopBar();
            }
            if (pl.statusMessage) {
                showToast(pl.statusMessage);
            }
        } else if (msg.action === "mediaSaved") {
            const pl = msg.payload || {};
            const req = state.requirements.find((r) => r.id === pl.req_id);
            const canvas = document.getElementById("docEditorCanvas");
            if (!req || !canvas) return;

            const reqIdStr = String(pl.request_id || "");
            const bType = pl.block_type || "image";

            if (reqIdStr.startsWith("replace_")) {
                const targetEmbedId = reqIdStr.slice("replace_".length);
                const existingEmbed = canvas.querySelector(`.doc-embed[data-embed-id="${CSS.escape(targetEmbedId)}"]`);
                if (existingEmbed) {
                    existingEmbed.setAttribute("data-rel-path", pl.relative_path || "");
                    if (pl.filename) existingEmbed.setAttribute("data-filename", pl.filename);
                    const lbl = existingEmbed.querySelector(".doc-audio-label, .doc-file-open span");
                    if (lbl && pl.filename) lbl.textContent = pl.filename;
                    hydrateEditorCanvasDom(canvas);
                    syncCanvasToRequirementModel(req);
                    saveRequirementChanges(req, false);
                    showToast(`Updated ${pl.filename || "media"}`);
                    return;
                }
            }

            const isBlock = (bType === "video" || bType === "audio");
            const html = createEmbedHtml(bType, pl.relative_path, { filename: pl.filename });
            insertHtmlAtCursorInCanvas(html, isBlock);
            syncCanvasToRequirementModel(req);
            saveRequirementChanges(req, false);
            showToast(`Inserted ${pl.filename || "media"}`);
        } else if (msg.action === "iconSaved") {
            const pl = msg.payload || {};
            if (state.pendingIconCallback && pl.relative_path) {
                state.pendingIconCallback(pl.relative_path);
                state.pendingIconCallback = null;
            }
        }
    });

    // --- Initialize ---
    window.addEventListener("DOMContentLoaded", () => {
        bindGlobalEvents();
        window.RM.send("getProjectState");
    });
})();
