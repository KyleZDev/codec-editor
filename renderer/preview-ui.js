"use strict";

// Live preview (docked beside the editor or detached into its own window) and browser editor tabs.
const PreviewUI = (() => {
    const PAGE = /\.(html?|svg)$/i;
    const live = {
        mode: null,
        file: null,
        root: null,
        url: null,
        locked: false,
        view: null,
        pushed: new Set
    };
    let refreshTimer = null;
    const pending = new Map;

    const text = s => {
        if (!String(settings.language).startsWith("pt")) return s;
        return {
            "Back": "Voltar",
            "Forward": "Avançar",
            "Reload Page": "Recarregar página",
            "Open in External Browser": "Abrir no navegador externo",
            "Page Developer Tools": "Ferramentas de desenvolvedor da página",
            "Type an address or search": "Digite um endereço ou pesquise",
            "This page could not be loaded.": "Não foi possível carregar a página.",
            "Move into New Window": "Abrir em nova janela",
            "Open an HTML file (and save it) to use the live preview.": "Abra um arquivo HTML (e salve) para usar o preview ao vivo.",
            "Browser": "Navegador",
            "Live preview is following the active file. Click to lock.": "O preview segue o arquivo ativo. Clique para travar.",
            "Live preview is locked on this file. Click to unlock.": "O preview está travado neste arquivo. Clique para destravar.",
            "Close": "Fechar"
        }[s] || s;
    };

    const isPage = t => !!t?.path && !!t.model && PAGE.test(t.path);

    const inside = (root, file) => {
        const r = P.relative(root, file);
        return !!r && r !== ".." && !r.startsWith(".." + P.sep) && P.resolve(r) !== r;
    };

    async function findPage() {
        if (isPage(currentTab())) return currentTab().path;
        const open = S.tabs.find(isPage);
        if (open) return open.path;
        if (!S.root) return null;
        const index = P.join(S.root, "index.html");
        if (await api.fs.exists(index)) return index;
        const files = await api.fs.listFiles(S.root).catch(() => []);
        return files.find(f => /[\\/]index\.html?$/i.test(f)) || files.find(f => /\.html?$/i.test(f)) || null;
    }

    async function push(tab) {
        const value = isDirty(tab) ? tab.model.getValue() : null;
        if (value !== null) live.pushed.add(tab.path); else live.pushed.delete(tab.path);
        await api.preview.override(tab.path, value);
    }

    function refresh() {
        if (live.mode === "dock") live.view?.reload();
        if (live.mode === "window") api.preview.popoutSend("reload");
    }

    function scheduleRefresh() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(async () => {
            const tabs = [ ...pending.values() ];
            pending.clear();
            for (const t of tabs) if (S.tabs.includes(t) && t.path) await push(t);
            refresh();
        }, 350);
    }

    function changed(tab) {
        if (!live.mode || !tab.path || !inside(live.root, tab.path)) return;
        pending.set(tab.id, tab);
        scheduleRefresh();
    }

    function filesChanged(paths) {
        if (live.mode && paths.some(p => inside(live.root, p))) scheduleRefresh();
    }

    async function show(file) {
        const root = projectRootForPage(file);
        const url = await guard(() => api.preview.live(root, file));
        if (!url) return null;
        live.file = file;
        live.root = root;
        live.url = url;
        for (const t of S.tabs) if (t.path && t.model && isDirty(t) && inside(root, t.path)) await push(t);
        return url;
    }

    function setTitle(title) {
        $("#live-title").textContent = title || (live.file ? P.basename(live.file) : "Live Preview");
    }

    function updateLock() {
        const b = $("#live-lock");
        b.firstElementChild.className = "codicon codicon-" + (live.locked ? "lock" : "unlock");
        b.title = text(live.locked ? "Live preview is locked on this file. Click to unlock." : "Live preview is following the active file. Click to lock.");
        b.classList.toggle("on", live.locked);
    }

    function setPaneVisible(visible) {
        $("#livepane").classList.toggle("hidden", !visible);
        $("#sash-live").classList.toggle("hidden", !visible);
        $("#btn-live").classList.toggle("on", !!live.mode);
        layout();
    }

    function dock(url) {
        live.mode = "dock";
        const host = $("#live-body");
        host.replaceChildren();
        live.view = createBrowserView({
            url: url,
            text: text,
            onExternal: u => api.preview.external(u),
            onTitle: setTitle,
            buttons: [ {
                icon: "multiple-windows",
                title: "Move into New Window",
                run: () => detach()
            } ]
        });
        host.append(live.view.el);
        setTitle();
        updateLock();
        setPaneVisible(true);
    }

    function undock() {
        live.view = null;
        $("#live-body").replaceChildren();
    }

    async function detach(x, y) {
        if (live.mode !== "dock") return;
        const url = live.view.url();
        const ok = await guard(async () => {
            await api.preview.popout({
                url: url,
                x: x,
                y: y,
                theme: settings.theme,
                language: settings.language
            });
            return true;
        });
        if (!ok) return;
        live.mode = "window";
        undock();
        setPaneVisible(false);
    }

    function stop() {
        if (live.mode === "window") api.preview.popoutSend("close");
        live.mode = null;
        clearTimeout(refreshTimer);
        pending.clear();
        for (const p of live.pushed) api.preview.override(p, null);
        live.pushed.clear();
        undock();
        setPaneVisible(false);
    }

    async function toggle() {
        if (live.mode === "dock") return stop();
        if (live.mode === "window") return api.preview.popoutSend("focus");
        const file = await findPage();
        if (!file) return toast(text("Open an HTML file (and save it) to use the live preview."), true);
        const url = await show(file);
        if (url) dock(url);
    }

    async function follow(tab) {
        if (!live.mode || live.locked || !isPage(tab) || tab.path === live.file) return;
        const url = await show(tab.path);
        if (!url || currentTab() !== tab) return;
        if (live.mode === "dock") {
            live.view.load(url);
            setTitle();
        } else if (live.mode === "window") api.preview.popoutSend("navigate", url);
    }

    async function closed(tab) {
        pending.delete(tab.id);
        if (tab.path && live.pushed.delete(tab.path)) {
            await api.preview.override(tab.path, null);
            refresh();
        }
    }

    // Browser tabs keep their <webview> alive while hidden, so switching tabs does not reload the page.
    async function openBrowserTab() {
        let url = "about:blank";
        const t = currentTab();
        if (isPage(t)) {
            if (isDirty(t) && !await saveTab(t)) return;
            url = await guard(() => api.preview.open(projectRootForPage(t.path), t.path, false)) || url;
        }
        const tab = {
            id: nextId++,
            path: null,
            title: text("Browser"),
            kind: "browser",
            model: null,
            savedVersion: 0
        };
        tab.view = createBrowserView({
            url: url,
            text: text,
            onExternal: u => api.preview.external(u),
            onTitle: title => {
                tab.title = title && title !== "about:blank" ? title.slice(0, 40) : text("Browser");
                renderTabs();
                updateTitle();
            }
        });
        tab.view.el.classList.add("bv-tab", "off");
        $("#browser-host").append(tab.view.el);
        S.tabs.push(tab);
        activateTab(tab.id);
        if (url === "about:blank") tab.view.focusAddress();
    }

    function activate(tab) {
        $("#browser-host").classList.toggle("off", tab?.kind !== "browser");
        for (const t of S.tabs) if (t.kind === "browser") t.view.el.classList.toggle("off", t !== tab);
        if (tab) follow(tab);
    }

    function disposeTab(tab) {
        if (tab.kind === "browser") tab.view.el.remove();
        closed(tab);
        activate(currentTab());
    }

    // Dragging the preview's title tab away from the pane turns it into its own window.
    function setupDrag() {
        const handle = $("#live-tab");
        handle.addEventListener("pointerdown", down => {
            if (down.button !== 0 || down.target.closest("button")) return;
            handle.setPointerCapture(down.pointerId);
            const ghost = el("div", "live-ghost", text("Move into New Window"));
            let away = false;
            const move = e => {
                const r = $("#livepane").getBoundingClientRect();
                const far = Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 40;
                const header = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.top + 70;
                away = far && !header;
                if (far && !ghost.isConnected) document.body.append(ghost);
                ghost.classList.toggle("ready", away);
                ghost.style.left = Math.max(0, Math.min(e.clientX + 12, window.innerWidth - 220)) + "px";
                ghost.style.top = Math.max(0, Math.min(e.clientY + 12, window.innerHeight - 40)) + "px";
            };
            const end = e => {
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", end);
                handle.removeEventListener("pointercancel", end);
                document.body.classList.remove("dragging-view");
                ghost.remove();
                if (e.type === "pointerup" && away) detach(e.screenX, e.screenY);
            };
            document.body.classList.add("dragging-view");
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", end);
            handle.addEventListener("pointercancel", end);
        });
        handle.addEventListener("dblclick", e => !e.target.closest("button") && detach());
    }

    function init(savedWidth) {
        const pane = $("#livepane");
        if (savedWidth) pane.style.width = savedWidth + "px";
        $("#btn-live").onclick = () => runCommand("preview.live");
        $("#btn-browser").onclick = () => runCommand("preview.browser");
        $("#live-close").onclick = stop;
        $("#live-popout").onclick = () => detach();
        $("#live-lock").onclick = () => {
            live.locked = !live.locked;
            updateLock();
            if (!live.locked) follow(currentTab());
        };
        dragSash($("#sash-live"), ev => {
            const row = $("#editor-row").getBoundingClientRect();
            pane.style.width = Math.min(Math.max(row.right - ev.clientX, 260), Math.max(260, row.width - 220)) + "px";
        }, () => api.state.set({
            liveWidth: pane.offsetWidth
        }));
        setupDrag();
        api.preview.onDock(url => dock(live.url && url ? url : live.url));
        api.preview.onPopoutClosed(() => live.mode === "window" && stop());
    }

    return {
        init,
        toggle,
        stop,
        detach,
        openBrowserTab,
        activate,
        changed,
        filesChanged,
        disposeTab,
        state: live
    };
})();
