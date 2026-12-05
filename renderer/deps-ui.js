"use strict";

// "Dependencies" panel beside the editor: a tree of what the current file uses and who uses it.
// It always follows the active editor tab.
const DepsUI = (() => {
    const state = {
        open: false,
        file: null,
        data: null,
        expanded: new Set,
        run: 0
    };
    let timer = null;

    const L = (en, pt) => String(settings.language).startsWith("pt") ? pt : en;
    const same = (a, b) => api.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
    const rootFor = file => projectRootForPage(file);
    const relative = p => P.relative(state.data.root, p).replace(/\\/g, "/") || P.basename(p);

    const KINDS = {
        script: () => "script",
        style: () => L("style", "estilo"),
        asset: () => L("asset", "recurso"),
        link: () => "link",
        import: () => "import",
        require: () => "require",
        include: () => "include"
    };

    // A file name relative to the file that references it reads best.
    function nameFor(target, from) {
        const r = P.relative(P.dirname(from), target).replace(/\\/g, "/");
        return r.startsWith("../../..") ? relative(target) : r;
    }

    const openAt = (file, line) => guard(() => openFile(file, line ? {line: line} : {}));

    function row({depth, icon, label, detail, cls, expandable, key, onOpen, onDetail, title}) {
        const e = el("div", "dep-row" + (cls ? " " + cls : ""));
        e.style.paddingLeft = 8 + depth * 16 + "px";
        e.title = title || label;
        const twist = el("i", "dep-twist codicon" + (expandable ? " codicon-chevron-" + (state.expanded.has(key) ? "down" : "right") : ""));
        if (expandable) twist.onclick = ev => {
            ev.stopPropagation();
            if (!state.expanded.delete(key)) state.expanded.add(key);
            draw();
        };
        e.append(twist, icon, el("span", "dep-name", label));
        if (detail) {
            const d = el("span", "dep-detail", detail);
            if (onDetail) {
                d.classList.add("go");
                d.title = L("Go to this line", "Ir para esta linha");
                d.onclick = ev => {
                    ev.stopPropagation();
                    onDetail();
                };
            }
            e.append(d);
        }
        if (onOpen) e.onclick = onOpen;
        return e;
    }

    const codicon = name => el("i", "dep-icon codicon codicon-" + name);
    const fileIcon = name => {
        const i = FileIcons.icon(P.basename(name), false);
        i.classList.add("dep-icon");
        return i;
    };

    function usesRows(out, from, depth, trail, prefix) {
        const refs = state.data.uses[from] || [];
        refs.forEach((r, n) => {
            const key = `${prefix}/${n}:${r.spec}`;
            const line = L(`line ${r.line}`, `linha ${r.line}`);
            const toLine = () => openAt(from, r.line);
            if (r.status === "ok") {
                const cycle = trail.some(t => same(t, r.target));
                const children = !cycle && r.kind !== "link" && (state.data.uses[r.target]?.length || 0) > 0;
                out.append(row({
                    depth: depth,
                    key: key,
                    icon: fileIcon(r.target),
                    label: nameFor(r.target, from),
                    detail: [ cycle ? L("cycle", "ciclo") : "", r.wrongCase ? L("capitalization differs", "maiúsculas diferentes") : "", r.kind === "link" ? "link" : "", line ].filter(Boolean).join(" · "),
                    cls: r.wrongCase ? "warn" : "",
                    expandable: children,
                    title: `${relative(r.target)} (${KINDS[r.kind]()})`,
                    onOpen: () => openAt(r.target),
                    onDetail: toLine
                }));
                if (children && state.expanded.has(key)) usesRows(out, r.target, depth + 1, [ ...trail, r.target ], key);
                return;
            }
            const info = {
                missing: [ "warning", L("not found", "não encontrado"), "broken" ],
                external: [ "globe", r.note === "node" ? "Node.js" : r.note === "package" ? L("package", "pacote") : L("external", "externo"), "dim" ],
                unresolved: [ "question", r.note === "route" ? L("route", "rota") : L("unresolved", "não resolvido"), "dim" ]
            }[r.status];
            out.append(row({
                depth: depth,
                icon: codicon(info[0]),
                label: r.spec,
                detail: `${info[1]} · ${line}`,
                cls: info[2],
                onOpen: toLine
            }));
        });
    }

    function usedByRows(out, target, depth, trail, prefix) {
        const groups = new Map;
        for (const u of state.data.usedBy[target] || []) {
            if (!groups.has(u.from)) groups.set(u.from, []);
            groups.get(u.from).push(u);
        }
        for (const [from, list] of groups) {
            const key = `${prefix}/${from}`;
            const cycle = trail.some(t => same(t, from));
            const children = !cycle && (state.data.usedBy[from]?.length || 0) > 0;
            out.append(row({
                depth: depth,
                key: key,
                icon: fileIcon(from),
                label: relative(from),
                detail: [ cycle ? L("cycle", "ciclo") : "", list[0].kind === "link" ? "link" : "", L(`line ${list[0].line}`, `linha ${list[0].line}`) + (list.length > 1 ? ` (+${list.length - 1})` : "") ].filter(Boolean).join(" · "),
                expandable: children,
                onOpen: () => openAt(from, list[0].line)
            }));
            if (children && state.expanded.has(key)) usedByRows(out, from, depth + 1, [ ...trail, from ], key);
        }
    }

    function section(body, id, title, count, fill, empty) {
        const closed = state.expanded.has("closed:" + id);
        const head = el("div", "dep-section");
        head.append(el("i", "codicon codicon-chevron-" + (closed ? "right" : "down")), el("span", null, `${title} (${count})`));
        head.onclick = () => {
            if (!state.expanded.delete("closed:" + id)) state.expanded.add("closed:" + id);
            draw();
        };
        body.append(head);
        if (closed) return;
        if (!count) body.append(el("div", "dep-note", empty));
        else fill();
    }

    function drawTree(body) {
        const {data} = state;
        const refs = data.uses[data.file] || [];
        section(body, "uses", L("Uses", "Usa"), refs.length, () => usesRows(body, data.file, 1, [ data.file ], "u"), data.supported ? L("This file does not reference other files.", "Este arquivo não chama outros arquivos.") : L("This version reads HTML, CSS, JavaScript, TypeScript and PHP.", "Esta versão lê HTML, CSS, JavaScript, TypeScript e PHP."));
        const users = new Set((data.usedBy[data.file] || []).map(u => u.from)).size;
        section(body, "usedby", L("Used by", "Usado por"), users, () => usedByRows(body, data.file, 1, [ data.file ], "b"), L("No file in the project references this one.", "Nenhum arquivo do projeto chama este."));
    }

    function draw() {
        const body = $("#dep-body");
        const scroll = body.scrollTop;
        body.replaceChildren();
        $("#dep-title").textContent = L("Dependencies", "Dependências");
        if (!state.data) {
            body.append(el("div", "dep-note", state.file ? L("Analyzing…", "Analisando…") : L("Open a saved file to see its dependencies.", "Abra um arquivo salvo para ver as dependências.")));
            return;
        }
        const head = el("div", "dep-file");
        head.append(fileIcon(state.data.file), el("span", null, relative(state.data.file)));
        body.append(head);
        drawTree(body);
        if (state.data.truncated) body.append(el("div", "dep-note", L("Large project: partial result.", "Projeto grande: resultado parcial.")));
        body.scrollTop = scroll;
    }

    async function refresh() {
        if (!state.open || !state.file) return draw();
        const run = ++state.run;
        const unsaved = {};
        for (const t of S.tabs) if (t.path && t.model && isDirty(t)) unsaved[t.path] = t.model.getValue();
        const data = await guard(() => api.deps.analyze(rootFor(state.file), state.file, unsaved));
        if (run !== state.run || !state.open) return;
        if (!data) {
            // Forget the file so the next check tries again.
            state.file = null;
            state.data = null;
            return draw();
        }
        state.data = data;
        draw();
    }

    function schedule(delay = 500) {
        if (!state.open) return;
        clearTimeout(timer);
        timer = setTimeout(refresh, delay);
    }

    function show(file) {
        if (state.file !== file) {
            state.file = file;
            for (const key of [ ...state.expanded ]) if (!key.startsWith("closed:")) state.expanded.delete(key);
            $("#dep-body").scrollTop = 0;
            // Never leave another file's tree on screen while this one is analyzed.
            state.data = null;
            draw();
        }
        // Switching files updates at once; the delay is only for typing.
        clearTimeout(timer);
        refresh();
    }

    function activate(tab) {
        if (!state.open || !tab?.path) return;
        if (state.file !== tab.path) show(tab.path);
    }

    function setVisible(visible) {
        state.open = visible;
        $("#deppane").classList.toggle("hidden", !visible);
        $("#sash-deps").classList.toggle("hidden", !visible);
        $("#btn-deps").classList.toggle("on", visible);
        layout();
    }

    function toggle() {
        if (state.open) return setVisible(false);
        setVisible(true);
        const file = currentTab()?.path || state.file;
        state.file = null;
        state.data = null;
        if (file) show(file); else draw();
    }

    function showFor(file) {
        if (!state.open) setVisible(true);
        show(file);
    }

    function init(savedWidth) {
        const pane = $("#deppane");
        // Safety net: whatever changed the active file, the panel catches up with it.
        editor.onDidFocusEditorText(() => activate(currentTab()));
        editor.onDidChangeModel(() => activate(currentTab()));
        setInterval(() => activate(currentTab()), 1000);
        if (savedWidth) pane.style.width = savedWidth + "px";
        $("#btn-deps").onclick = () => runCommand("view.deps");
        $("#dep-close").onclick = () => setVisible(false);
        $("#dep-refresh").onclick = () => schedule(0);
        dragSash($("#sash-deps"), ev => {
            const right = pane.getBoundingClientRect().right;
            pane.style.width = Math.min(Math.max(right - ev.clientX, 240), Math.max(240, $("#editor-row").clientWidth - 220)) + "px";
        }, () => api.state.set({
            depsWidth: pane.offsetWidth
        }));
    }

    return {
        init,
        toggle,
        showFor,
        activate,
        changed: () => schedule(),
        state
    };
})();
