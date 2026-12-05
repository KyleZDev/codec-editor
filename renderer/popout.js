"use strict";

(() => {
    const query = new URLSearchParams(location.search);
    const portuguese = String(query.get("language")).startsWith("pt");
    document.body.classList.replace("theme-dark", query.get("theme") === "light" ? "theme-light" : "theme-dark");
    const text = s => portuguese ? {
        "Back": "Voltar",
        "Forward": "Avançar",
        "Reload Page": "Recarregar página",
        "Open in External Browser": "Abrir no navegador externo",
        "Page Developer Tools": "Ferramentas de desenvolvedor da página",
        "Type an address or search": "Digite um endereço ou pesquise",
        "This page could not be loaded.": "Não foi possível carregar a página.",
        "Dock Back into Codec": "Voltar para o canto do Codec"
    }[s] || s : s;
    const view = createBrowserView({
        url: query.get("url") || "about:blank",
        text: text,
        onExternal: url => popout.external(url),
        onTitle: title => document.title = title,
        buttons: [ {
            icon: "layout-sidebar-right",
            title: "Dock Back into Codec",
            run: url => popout.dock(url)
        } ]
    });
    const strip = document.createElement("div");
    strip.id = "pop-title";
    const icon = document.createElement("i");
    icon.className = "codicon codicon-globe";
    const label = document.createElement("span");
    label.textContent = "Live Preview";
    strip.append(icon, label);
    document.body.append(strip, view.el);
    view.webview.addEventListener("page-title-updated", e => label.textContent = e.title);
    popout.onReload(() => view.reload());
    popout.onNavigate(url => view.load(url));
})();
