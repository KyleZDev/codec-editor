"use strict";

// Toolbar (back, forward, reload, address) plus a <webview>. Shared by the live pane, browser tabs and the detached window.
window.createBrowserView = ({url = "about:blank", text = s => s, onExternal, onTitle, onNavigate, buttons = []} = {}) => {
    const make = (tag, cls) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        return e;
    };
    const root = make("div", "bv");
    const bar = make("div", "bv-bar");
    const button = (icon, title, run) => {
        const b = make("button", "bv-btn");
        b.title = text(title);
        b.append(make("i", "codicon codicon-" + icon));
        b.onclick = run;
        return b;
    };
    const address = make("input", "bv-url");
    address.spellcheck = false;
    address.placeholder = text("Type an address or search");
    const view = make("webview", "bv-page");
    view.setAttribute("partition", "persist:codec-browser");
    view.setAttribute("allowpopups", "");
    view.setAttribute("src", url);
    const message = make("div", "bv-error hidden");
    let ready = false;
    let current = url;
    let queued = null;
    let reloadQueued = false;

    const toUrl = value => {
        const v = value.trim();
        if (!v) return null;
        if (/^(https?:\/\/|about:blank)/i.test(v)) return v;
        if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(v)) return "http://" + v;
        if (!/\s/.test(v) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(v)) return "https://" + v;
        return "https://www.google.com/search?q=" + encodeURIComponent(v);
    };

    const load = target => {
        current = target;
        address.value = target === "about:blank" ? "" : target;
        message.classList.add("hidden");
        if (!ready) return void (queued = target);
        view.loadURL(target).catch(() => {});
    };

    const reload = () => {
        message.classList.add("hidden");
        if (!ready) return void (reloadQueued = true);
        view.reloadIgnoringCache();
    };

    const back = button("arrow-left", "Back", () => ready && view.canGoBack() && view.goBack());
    const forward = button("arrow-right", "Forward", () => ready && view.canGoForward() && view.goForward());
    const refresh = button("refresh", "Reload Page", reload);
    bar.append(back, forward, refresh, address);
    if (onExternal) bar.append(button("link-external", "Open in External Browser", () => onExternal(current)));
    bar.append(button("debug-console", "Page Developer Tools", () => ready && view.openDevTools()));
    for (const b of buttons) bar.append(button(b.icon, b.title, () => b.run(current)));

    const sync = () => {
        if (!ready) return;
        current = view.getURL();
        if (document.activeElement !== address) address.value = current === "about:blank" ? "" : current;
        back.disabled = !view.canGoBack();
        forward.disabled = !view.canGoForward();
        onNavigate?.(current);
    };

    view.addEventListener("dom-ready", () => {
        const first = !ready;
        ready = true;
        if (first && queued && queued !== url) view.loadURL(queued).catch(() => {});
        else if (first && reloadQueued) view.reloadIgnoringCache();
        queued = null;
        reloadQueued = false;
        sync();
    });
    view.addEventListener("did-navigate", sync);
    view.addEventListener("did-navigate-in-page", sync);
    view.addEventListener("page-title-updated", e => onTitle?.(e.title));
    view.addEventListener("did-start-loading", () => root.classList.add("loading"));
    view.addEventListener("did-stop-loading", () => root.classList.remove("loading"));
    view.addEventListener("did-fail-load", e => {
        if (!e.isMainFrame || e.errorCode === -3) return;
        message.textContent = `${text("This page could not be loaded.")} (${e.errorDescription || e.errorCode})`;
        message.classList.remove("hidden");
    });
    address.addEventListener("keydown", e => {
        if (e.key !== "Enter") return;
        const target = toUrl(address.value);
        if (!target) return;
        address.blur();
        load(target);
    });
    address.addEventListener("focus", () => address.select());
    address.value = url === "about:blank" ? "" : url;

    const body = make("div", "bv-body");
    body.append(view, message);
    root.append(bar, body);
    return {
        el: root,
        load,
        reload,
        url: () => current,
        focusAddress: () => address.focus(),
        webview: view
    };
};
