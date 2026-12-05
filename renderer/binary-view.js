"use strict";

// Viewer tab for DLL/EXE and other binary files: summary, PE tables, .NET types, archive listing, strings and hex.
const BinaryView = (() => {
    const EXTENSIONS = new Set("dll exe sys ocx cpl scr drv efi mui winmd node msi msp msu dmg pkg deb rpm so dylib a lib o class jar war ear pyc pyo apk vsix nupkg zip rar 7z tar gz tgz bz2 xz zst lz lzma cab iso img vhd vhdx icns tiff tif psd ai raw cr2 cr3 nef arw dng heic heif dds tga exr hdr wma mid midi avi wmv mpeg mpg flv db db3 sqlite sqlite3 mdb accdb ibd frm ibdata myd myi wt bson rdb swp swo core dump ttf otf woff woff2 eot fon pdb ilk idb ipch gch wasm docx xlsx pptx pdf lnk".split(" "));
    const PAGE = 4096;

    const L = (en, pt) => String(settings.language).startsWith("pt") ? pt : en;

    const handles = p => EXTENSIONS.has(FileIcons.extOf(P.basename(p)));

    const bytes = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;

    function table(headers, rows) {
        const t = el("table", "bin-table");
        if (headers) {
            const tr = el("tr");
            for (const h of headers) tr.append(el("th", null, h));
            t.append(tr);
        }
        for (const row of rows) {
            const tr = el("tr");
            for (const cell of row) tr.append(el("td", null, String(cell)));
            t.append(tr);
        }
        return t;
    }

    function group(title, lines, open) {
        const d = el("details", "bin-group");
        d.open = !!open;
        d.append(el("summary", null, title));
        let filled = false;
        const fill = () => {
            if (filled || !d.open) return;
            filled = true;
            for (const line of lines) d.append(el("div", null, line));
        };
        d.ontoggle = fill;
        fill();
        return d;
    }

    const limited = (list, body, max = 2000) => {
        if (list.length > max) body.append(el("div", "bin-note", L(`Showing ${max} of ${list.length}. Use the filter.`, `Mostrando ${max} de ${list.length}. Use o filtro.`)));
        return list.slice(0, max);
    };

    // The text at the right end of the breadcrumbs, as in the built-in image preview.
    function setLabel(tab, text) {
        tab.bcLabel = text;
        const node = currentTab() === tab ? $("#breadcrumbs .bc-preview") : null;
        if (node) node.textContent = text || "Binary Viewer";
    }

    // Centered image with the built-in preview's zoom: click, Alt+click, Ctrl+wheel, double click to fit.
    // Pictures open at their real size, or smaller when they do not fit; they are never enlarged on their own.
    function stage(body, tab, node) {
        body.classList.add("stage");
        const wrap = el("div", "media-image");
        wrap.append(node);
        body.append(wrap);
        let scale = 1;
        const apply = () => {
            const width = node.naturalWidth || node.width;
            const height = node.naturalHeight || node.height;
            if (!wrap.isConnected || !width || !wrap.clientWidth) return;
            const room = Math.min((wrap.clientWidth - 40) / width, (wrap.clientHeight - 40) / height);
            const fit = Math.max(.01, Math.min(room, 1));
            scale = tab.zoom && tab.zoom !== "fit" ? tab.zoom : fit;
            node.style.width = width * scale + "px";
            node.style.height = height * scale + "px";
            wrap.classList.toggle("scrollable", !!tab.zoom && tab.zoom !== "fit");
            const originalWidth = Number(node.dataset.width) || width;
            const originalHeight = Number(node.dataset.height) || height;
            setLabel(tab, `Image Preview · ${originalWidth}×${originalHeight} · ${Math.round(scale * width / originalWidth * 100)}%`);
        };
        const zoomBy = factor => {
            tab.zoom = Math.max(.1, Math.min(40, scale * factor));
            apply();
        };
        wrap.onclick = e => zoomBy(e.altKey ? 1 / 1.5 : 1.5);
        wrap.ondblclick = e => {
            e.preventDefault();
            tab.zoom = "fit";
            apply();
        };
        wrap.onwheel = e => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
        };
        node.onload = apply;
        tab.applyZoom = apply;
        apply();
        requestAnimationFrame(apply);
    }

    const SECTIONS = {
        summary: {
            label: () => L("Summary", "Resumo"),
            has: () => true,
            render(body, data, _q, tab) {
                const rows = [ [ L("Size", "Tamanho"), `${bytes(data.size)} (${data.size} bytes)` ], [ L("Modified", "Modificado"), new Date(data.modified).toLocaleString() ] ];
                if (data.format) rows.unshift([ L("Format", "Formato"), data.format ]);
                if (data.sha256) rows.push([ "SHA-256", data.sha256 ]);
                const pe = data.pe;
                if (pe) {
                    rows.push([ L("Type", "Tipo"), `${pe.type} (${pe.format})${pe.dotnet ? " · .NET" : ""}` ], [ L("Architecture", "Arquitetura"), pe.machine ], [ L("Subsystem", "Subsistema"), pe.subsystem ], [ L("Entry point", "Ponto de entrada"), pe.entryPoint ]);
                    if (pe.dotnet?.runtime) rows.push([ ".NET runtime", pe.dotnet.runtime ]);
                    for (const [k, v] of Object.entries(pe.version)) if (v) rows.push([ k, v ]);
                }
                if (data.openable) {
                    const open = el("button", "bin-open", L("Open in the system player / viewer", "Abrir no programa padrão do sistema"));
                    open.onclick = () => guard(() => api.inspect.openExternal(tab.path));
                    body.append(open);
                }
                body.append(table(null, rows));
                if (pe) body.append(el("h3", null, L("Sections", "Seções")), table([ L("Name", "Nome"), L("Address", "Endereço"), L("Virtual size", "Tamanho virtual"), L("Size on disk", "Tamanho em disco") ], pe.sections.map(s => [ s.name, "0x" + s.address.toString(16), bytes(s.virtualSize), bytes(s.rawSize) ])));
                if (pe?.warnings.length) body.append(el("div", "bin-note", L("Could not read: ", "Não foi possível ler: ") + pe.warnings.join(", ")));
                if (data.truncated) body.append(el("div", "bin-note", L("This file is too large to analyze. Use the Hex tab.", "Arquivo grande demais para analisar. Use a aba Hex.")));
            }
        },
        dotnet: {
            label: d => `.NET (${d.pe.dotnet.types.length})`,
            has: d => !!d.pe?.dotnet,
            render(body, data, q) {
                const types = data.pe.dotnet.types.filter(t => !q || t.name.toLowerCase().includes(q) || t.methods.some(m => m.toLowerCase().includes(q)));
                for (const t of limited(types, body, 1000)) body.append(group(`${t.isPublic ? "public " : ""}${t.kind} ${t.name} (${t.methods.length})`, t.methods.map(m => m + "()"), !!q && types.length < 10));
                if (!types.length) body.append(el("div", "bin-note", L("No types found.", "Nenhum tipo encontrado.")));
            }
        },
        exports: {
            label: d => `${L("Exports", "Exportações")} (${d.pe.exports.length})`,
            has: d => !!d.pe,
            render(body, data, q) {
                const list = data.pe.exports.filter(e => !q || e.name.toLowerCase().includes(q));
                if (!list.length) return body.append(el("div", "bin-note", L("No exported functions.", "Nenhuma função exportada.")));
                body.append(table([ "Ordinal", L("Function", "Função"), "RVA" ], limited(list, body).map(e => [ e.ordinal, (e.name || L("(no name)", "(sem nome)")) + (e.forwarded ? ` → ${e.forwarded}` : ""), e.rva ])));
            }
        },
        imports: {
            label: d => `${L("Imports", "Importações")} (${d.pe.imports.length})`,
            has: d => !!d.pe,
            render(body, data, q) {
                let shown = 0;
                for (const i of data.pe.imports) {
                    const whole = !q || i.dll.toLowerCase().includes(q);
                    const functions = whole ? i.functions : i.functions.filter(f => f.toLowerCase().includes(q));
                    if (!whole && !functions.length) continue;
                    body.append(group(`${i.dll} (${functions.length})`, functions, !!q));
                    shown++;
                }
                if (!shown) body.append(el("div", "bin-note", L("No imports found.", "Nenhuma importação encontrada.")));
            }
        },
        zip: {
            label: d => `${L("Contents", "Conteúdo")} (${d.zip.length})`,
            has: d => !!d.zip,
            render(body, data, q) {
                const list = data.zip.filter(e => !q || e.name.toLowerCase().includes(q));
                body.append(table([ L("Name", "Nome"), L("Size", "Tamanho"), L("Compressed", "Compactado") ], limited(list, body).map(e => [ e.name, e.isDir ? "" : bytes(e.size), e.isDir ? "" : bytes(e.packed) ])));
            }
        },
        picture: {
            label: () => L("Image", "Imagem"),
            has: d => !!d.picture,
            render(body, data, _q, tab) {
                const p = data.picture;
                const node = el(p.url ? "img" : "canvas");
                node.draggable = false;
                if (p.url) {
                    node.src = p.url;
                    if (p.originalWidth) {
                        node.dataset.width = p.originalWidth;
                        node.dataset.height = p.originalHeight;
                    }
                } else {
                    node.width = p.width;
                    node.height = p.height;
                    node.dataset.width = p.originalWidth;
                    node.dataset.height = p.originalHeight;
                    node.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
                }
                stage(body, tab, node);
            }
        },
        font: {
            label: () => L("Font", "Fonte"),
            has: d => !!d.font,
            render(body, data, _q, tab) {
                const box = el("div", "bin-font");
                body.append(box);
                const family = "codec-preview-" + tab.id;
                const face = new FontFace(family, data.font.slice().buffer);
                face.load().then(() => {
                    document.fonts.add(face);
                    tab.face = face;
                    for (const size of [ 48, 32, 24, 18, 14 ]) {
                        const p = el("p", null, size === 48 ? "AaBbCc 0123456789" : L("The quick brown fox jumps over the lazy dog.", "À noite, o pinguim comeu maçã e pão de queijo."));
                        p.style.fontFamily = `"${family}"`;
                        p.style.fontSize = size + "px";
                        box.append(p);
                    }
                }, () => box.append(el("div", "bin-note", L("This font could not be loaded.", "Não foi possível carregar esta fonte."))));
            }
        },
        text: {
            label: () => L("Content", "Conteúdo"),
            has: d => !!d.text,
            render(body, data, q) {
                body.append(el("pre", "bin-mono", q ? data.text.split("\n").filter(l => l.toLowerCase().includes(q)).join("\n") : data.text));
            }
        },
        listing: {
            label: d => `${L("Files", "Arquivos")} (${d.listing.length})`,
            has: d => !!d.listing,
            render(body, data, q) {
                const list = data.listing.filter(l => !q || l.toLowerCase().includes(q));
                body.append(el("pre", "bin-mono", limited(list, body, 5000).join("\n")));
            }
        },
        records: {
            label: d => `${L(...d.records.title)} (${d.records.rows.length})`,
            has: d => !!d.records,
            render(body, data, q) {
                const list = data.records.rows.filter(r => !q || r.some(c => String(c).toLowerCase().includes(q)));
                body.append(table(data.records.columns.map(c => L(...c)), limited(list, body).map(r => r.map(c => Array.isArray(c) ? L(...c) : c))));
                if (!list.length) body.append(el("div", "bin-note", L("Nothing found.", "Nada encontrado.")));
            }
        },
        database: {
            label: d => `${L("Tables", "Tabelas")} (${d.database.length})`,
            has: d => !!d.database,
            render(body, data, q) {
                for (const t of data.database.filter(t => !q || t.name.toLowerCase().includes(q))) {
                    const d = el("details", "bin-group");
                    d.open = data.database.length === 1;
                    d.append(el("summary", null, `${t.name} (${t.count} ${L("rows", "linhas")}${t.count > t.rows.length ? L(`, first ${t.rows.length}`, `, primeiras ${t.rows.length}`) : ""})`), table(t.columns, t.rows));
                    body.append(d);
                }
            }
        },
        strings: {
            label: () => L("Strings", "Textos"),
            has: d => !d.truncated,
            render(body, data, q) {
                const list = data.strings.filter(s => !q || s.toLowerCase().includes(q));
                body.append(el("pre", "bin-mono", limited(list, body, 5000).join("\n")));
            }
        },
        hex: {
            label: () => "Hex",
            has: () => true,
            render(body, data, _q, tab) {
                const pager = el("div", "bin-pager");
                const pre = el("pre", "bin-mono");
                const previous = el("button", null, L("Previous", "Anterior"));
                const next = el("button", null, L("Next", "Próximo"));
                const where = el("span", "bin-note");
                pager.append(previous, next, where);
                body.append(pager, pre);
                const load = async () => {
                    const offset = tab.hexOffset || 0;
                    previous.disabled = offset <= 0;
                    next.disabled = offset + PAGE >= data.size;
                    const chunk = await guard(() => api.inspect.bytes(tab.path, offset, PAGE));
                    if (!chunk) return;
                    const lines = [];
                    for (let i = 0; i < chunk.length; i += 16) {
                        const row = Array.from(chunk.slice(i, i + 16));
                        const hex = row.map(b => b.toString(16).padStart(2, "0")).join(" ");
                        const ascii = row.map(b => b >= 32 && b < 127 ? String.fromCharCode(b) : ".").join("");
                        lines.push(`${(offset + i).toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
                    }
                    pre.textContent = lines.join("\n");
                    where.textContent = `0x${offset.toString(16)} / ${bytes(data.size)}`;
                };
                previous.onclick = () => {
                    tab.hexOffset = Math.max(0, (tab.hexOffset || 0) - PAGE);
                    load();
                };
                next.onclick = () => {
                    tab.hexOffset = (tab.hexOffset || 0) + PAGE;
                    load();
                };
                load();
            }
        }
    };

    async function render(view, tab) {
        const box = el("div", "bin");
        view.replaceChildren(box);
        box.append(el("div", "bin-body", L("Reading file…", "Lendo arquivo…")));
        if (!tab.data) {
            try {
                tab.data = await api.inspect.file(tab.path);
            } catch (e) {
                box.firstElementChild.textContent = String(e.message || e);
                return;
            }
        }
        if (!box.isConnected) return;
        const data = tab.data;
        const head = el("div", "bin-head");
        const body = el("div", "bin-body");
        const filter = el("input", "bin-filter");
        filter.placeholder = L("Filter…", "Filtrar…");
        filter.spellcheck = false;
        const sections = {...SECTIONS};
        (data.tables || []).forEach((t, n) => sections["table" + n] = {
            label: () => `${L(...t.title)} (${t.rows.length})`,
            has: () => true,
            render(body, _data, q) {
                const list = t.rows.filter(r => !q || r.some(c => String(c).toLowerCase().includes(q)));
                body.append(table(t.columns.map(c => L(...c)), limited(list, body)));
                if (!list.length) body.append(el("div", "bin-note", L("Nothing found.", "Nada encontrado.")));
            }
        });
        const order = Object.keys(sections);
        const available = order.filter(k => !([ "strings", "hex" ].includes(k)) && sections[k].has(data)).concat([ "strings", "hex" ].filter(k => sections[k].has(data)));
        // Open on the decoded content when the format has one.
        if (!available.includes(tab.section)) tab.section = available.find(k => [ "picture", "font", "records", "database", "text", "listing" ].includes(k)) || "summary";
        const draw = () => {
            for (const b of head.querySelectorAll(".bin-tab")) b.classList.toggle("active", b.dataset.section === tab.section);
            filter.classList.toggle("hidden", [ "summary", "hex", "picture", "font" ].includes(tab.section));
            body.replaceChildren();
            body.classList.remove("stage");
            body.scrollTop = 0;
            tab.applyZoom = null;
            tab.zoom = "fit";
            setLabel(tab, null);
            sections[tab.section].render(body, data, filter.value.trim().toLowerCase(), tab);
        };
        for (const key of available) {
            const b = el("button", "bin-tab", sections[key].label(data));
            b.dataset.section = key;
            b.onclick = () => {
                tab.section = key;
                filter.value = "";
                draw();
            };
            head.append(b);
        }
        let timer;
        filter.oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(draw, 150);
        };
        head.append(filter);
        box.replaceChildren(head, body);
        draw();
    }

    function open(p) {
        let tab = S.tabs.find(t => t.kind === "binary" && t.path === p);
        if (!tab) {
            tab = {
                id: nextId++,
                path: p,
                title: P.basename(p),
                kind: "binary",
                model: null,
                savedVersion: 0
            };
            S.tabs.push(tab);
        }
        return tab;
    }

    return {
        handles,
        open,
        render
    };
})();
