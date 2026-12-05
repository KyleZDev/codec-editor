"use strict";

// File dependency analysis for HTML, CSS (SCSS / Less), JavaScript, TypeScript and PHP.
// Files are only read, never executed. Paths that are built at run time are reported as unresolved.
const path = require("node:path");
const fsp = require("node:fs/promises");
const {builtinModules} = require("node:module");

const MAX_FILES = 5000;
const MAX_SIZE = 1.5 * 1024 * 1024;
const MAX_NODES = 600;
const SKIP = new Set([ "node_modules", "vendor", ".git", ".svn", ".hg", ".bzr", "CVS", "dist", "build", "out", ".next", ".cache", "__pycache__", ".venv", "venv" ]);

const LANGUAGES = {
    html: "html", htm: "html", xhtml: "html",
    css: "css", scss: "css", less: "css",
    js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", tsx: "js", mts: "js", cts: "js",
    php: "php", phtml: "php"
};

const languageOf = file => LANGUAGES[path.extname(file).slice(1).toLowerCase()] || null;
const fold = p => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

const blank = text => text.replace(/[^\n]/g, " ");

function lineCounter(text) {
    const starts = [ 0 ];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
    return index => {
        let low = 0;
        let high = starts.length - 1;
        while (low < high) {
            const mid = low + high + 1 >> 1;
            if (starts[mid] <= index) low = mid; else high = mid - 1;
        }
        return low + 1;
    };
}

// Replaces comments with nothing and every string literal with a numbered marker, keeping line breaks,
// so that code patterns are never matched inside comments or strings.
function tokenize(source, {hash = false, regex = false} = {}) {
    const strings = [];
    let code = "";
    let last = "";
    const breaks = s => s.replace(/[^\n]/g, "");
    for (let i = 0; i < source.length;) {
        const c = source[i];
        const next = source[i + 1];
        if (c === "/" && next === "*") {
            const end = source.indexOf("*/", i + 2);
            const stop = end < 0 ? source.length : end + 2;
            code += " " + breaks(source.slice(i, stop));
            i = stop;
        } else if (c === "/" && next === "/" || hash && c === "#" && next !== "[") {
            let end = source.indexOf("\n", i);
            if (end < 0) end = source.length;
            i = end;
        } else if (c === '"' || c === "'" || c === "`") {
            let j = i + 1;
            while (j < source.length && source[j] !== c) {
                if (source[j] === "\\") j++;
                else if (source[j] === "\n" && c !== "`" && !hash) break;
                j++;
            }
            const value = source.slice(i + 1, j);
            strings.push({value, quote: c});
            code += `\u0001${strings.length - 1}\u0001` + breaks(value);
            last = '"';
            i = j + 1;
        } else if (regex && c === "/" && (!last || "(,=:[!&|?{};+-*%<>~^".includes(last) || /\b(return|typeof|case)\s*$/.test(code.slice(-12)))) {
            let j = i + 1;
            let inClass = false;
            while (j < source.length && source[j] !== "\n" && (inClass || source[j] !== "/")) {
                if (source[j] === "\\") j++;
                else if (source[j] === "[") inClass = true;
                else if (source[j] === "]") inClass = false;
                j++;
            }
            code += " ";
            last = '"';
            i = j + 1;
        } else {
            code += c;
            if (c.trim()) last = c;
            i++;
        }
    }
    return {code, strings};
}

function parseJs(source, offset = 0) {
    const {code, strings} = tokenize(source, {regex: true});
    const line = lineCounter(code);
    const refs = [];
    const seen = new Set;
    const add = (index, spec, kind, dynamic) => {
        const key = `${index}|${spec}`;
        if (seen.has(key)) return;
        seen.add(key);
        refs.push({spec, kind, line: line(index) + offset, dynamic: !!dynamic});
    };
    const literal = (match, kind) => {
        const s = strings[+match[1]];
        add(match.index + match[0].indexOf("\u0001"), s.value, kind, s.quote === "`" && s.value.includes("${"));
    };
    for (const m of code.matchAll(/(?<![.\w$])import\s*(?:type\s+)?(?:[\w$*{}\s,]+?\bfrom\s*)?\u0001(\d+)\u0001/g)) literal(m, "import");
    for (const m of code.matchAll(/(?<![.\w$])export\s*(?:type\s+)?(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*\u0001(\d+)\u0001/g)) literal(m, "import");
    for (const m of code.matchAll(/(?<![.\w$])(?:require|import)\s*\(\s*\u0001(\d+)\u0001\s*[),]/g)) literal(m, "require");
    for (const m of code.matchAll(/(?<![.\w$])(?<!function\s+)(require|import)\s*\((?!\s*\u0001\d+\u0001\s*[),])\s*([^()\n]{1,60})\)(?!\s*\{)/g)) add(m.index, `${m[1]}(${m[2].replace(/\u0001(\d+)\u0001/g, (_x, n) => `"${strings[+n].value}"`).trim()})`, "require", true);
    return refs;
}

function parseCss(source, offset = 0) {
    const text = source.replace(/\/\*[\s\S]*?(\*\/|$)/g, blank).replace(/(^|[\s;{}])\/\/[^\n]*/g, (m, lead) => lead + blank(m.slice(lead.length)));
    const line = lineCounter(text);
    const refs = [];
    for (const m of text.matchAll(/@(import|use|forward)\s+(?:url\(\s*)?(["'])([^"'\n]+)\2/g)) refs.push({spec: m[3], kind: "style", line: line(m.index) + offset, sass: true});
    for (const m of text.matchAll(/(?<!@import\s)url\(\s*(?:(["'])([^"'\n]*)\1|([^)"'\s]+))\s*\)/g)) {
        if (/@import\s+$/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
        refs.push({spec: m[2] ?? m[3], kind: "asset", line: line(m.index) + offset});
    }
    for (const m of text.matchAll(/@import\s+url\(\s*([^)"'\s]+)\s*\)/g)) refs.push({spec: m[1], kind: "style", line: line(m.index) + offset});
    return refs;
}

function parseHtml(source) {
    const text = source.replace(/<!--[\s\S]*?(-->|$)/g, blank);
    const line = lineCounter(text);
    const refs = [];
    // Inline <style> and <script> are parsed as their own language, then hidden from the tag scan.
    const markup = text.replace(/(<(style|script)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (all, open, tag, body, close, index) => {
        const at = line(index + open.length) - 1;
        refs.push(...(tag.toLowerCase() === "style" ? parseCss(body, at) : parseJs(body, at)));
        return open + blank(body) + close;
    });
    for (const tag of markup.matchAll(/<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?|\s*\/)*)\s*>/g)) {
        const name = tag[1].toLowerCase();
        const attributes = tag[2];
        const start = tag.index + 1 + tag[1].length;
        for (const a of attributes.matchAll(/([^\s"'>\/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
            const key = a[1].toLowerCase();
            const value = a[2] ?? a[3] ?? a[4] ?? "";
            const at = line(start + a.index);
            if (key === "style") refs.push(...parseCss(value, at - 1));
            else if (key === "srcset") {
                for (const part of value.split(",")) if (part.trim()) refs.push({spec: part.trim().split(/\s+/)[0], kind: "asset", line: at});
            } else if (key === "src" || key === "poster" || key === "href" || key === "data" && name === "object" || key === "action" && name === "form") {
                if (name === "base") continue;
                let kind = "asset";
                if (name === "script") kind = "script";
                else if (name === "link" && /stylesheet/i.test(attributes)) kind = "style";
                else if (name === "a" || name === "area" || name === "form") kind = "link";
                refs.push({spec: value, kind, line: at});
            }
        }
    }
    return refs;
}

function parsePhp(source) {
    let php = "";
    let html = "";
    const pattern = /<\?(?:php\b|=)?/gi;
    let at = 0;
    for (let open = pattern.exec(source); open; open = pattern.exec(source)) {
        if (open.index < at) continue;
        // Find the closing tag, ignoring any "?>" written inside a string or block comment.
        let end = open.index + open[0].length;
        while (end < source.length) {
            const c = source[end];
            if (c === "?" && source[end + 1] === ">") break;
            if (c === '"' || c === "'") {
                for (end++; end < source.length && source[end] !== c; end++) if (source[end] === "\\") end++;
            } else if (c === "/" && source[end + 1] === "*") {
                const close = source.indexOf("*/", end + 2);
                end = close < 0 ? source.length : close + 1;
            }
            end++;
        }
        const stop = Math.min(source.length, end + 2);
        const outside = source.slice(at, open.index);
        const inside = source.slice(open.index + open[0].length, Math.min(end, source.length));
        html += outside + "\u0002" + blank(source.slice(open.index, stop));
        php += blank(outside) + " ".repeat(open[0].length) + inside + ";" + blank(source.slice(end, stop));
        at = stop;
        pattern.lastIndex = stop;
    }
    html += source.slice(at);
    php += blank(source.slice(at));
    const {code, strings} = tokenize(php, {hash: true});
    const line = lineCounter(code);
    const refs = [];
    for (const m of code.matchAll(/(?<![\w$>:])(?:include|require)(?:_once)?\b([^;]*)/g)) {
        let expression = m[1].replace(/\n/g, " ").trim();
        while (expression.startsWith("(") && expression.endsWith(")")) expression = expression.slice(1, -1).trim();
        const found = expression.match(/^(?:(__DIR__|dirname\s*\(\s*__FILE__\s*\)|\$_SERVER\s*\[\s*\u0001(\d+)\u0001\s*\])\s*\.\s*)?\u0001(\d+)\u0001$/);
        const value = found ? strings[+found[3]] : null;
        const server = found?.[2] === undefined ? "" : strings[+found[2]].value;
        const dynamic = !found || value.quote === '"' && /\$/.test(value.value) || !!server && server !== "DOCUMENT_ROOT";
        const readable = expression.replace(/\u0001(\d+)\u0001/g, (_x, n) => `${strings[+n].quote}${strings[+n].value}${strings[+n].quote}`).slice(0, 80);
        refs.push({
            spec: dynamic ? readable : value.value,
            kind: "include",
            line: line(m.index),
            dynamic,
            base: found?.[1] ? server ? "root" : "dir" : null
        });
    }
    return refs.concat(parseHtml(html)).sort((a, b) => a.line - b.line);
}

const PARSERS = {html: parseHtml, css: parseCss, js: parseJs, php: parsePhp};

function parse(file, source) {
    const language = languageOf(file);
    return language ? PARSERS[language](source) : [];
}

// ---- resolving a reference to a file ----
async function createIndex(root, extra) {
    const files = new Map;
    let truncated = false;
    const walk = async dir => {
        let entries;
        try {
            entries = await fsp.readdir(dir, {withFileTypes: true});
        } catch {
            return;
        }
        for (const e of entries) {
            if (files.size >= MAX_FILES * 4) {
                truncated = true;
                return;
            }
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (!SKIP.has(e.name)) await walk(full);
            } else if (e.isFile()) files.set(fold(full), full);
        }
    };
    await walk(root);
    for (const file of extra) files.set(fold(file), path.resolve(file));
    const stats = new Map;
    // Returns the file's real path (with its on-disk capitalization) or null.
    const find = async candidate => {
        const key = fold(candidate);
        if (files.has(key)) return files.get(key);
        if (!stats.has(key)) stats.set(key, fsp.stat(candidate).then(s => s.isFile() ? path.resolve(candidate) : null, () => null));
        return stats.get(key);
    };
    return {files, find, truncated: () => truncated};
}

const JS_EXTENSIONS = [ ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".d.ts" ];

function candidates(language, ref, from, root) {
    let spec = ref.spec;
    if (language !== "js" && ref.kind !== "include") {
        spec = spec.split(/[?#]/)[0];
        try {
            spec = decodeURIComponent(spec);
        } catch {}
    }
    const dir = path.dirname(from);
    if (ref.kind === "include") {
        if (ref.base === "dir") return [ path.join(dir, spec) ];
        if (ref.base === "root") return [ path.join(root, spec) ];
        return path.isAbsolute(spec) ? [ spec, path.join(root, spec) ] : [ path.resolve(dir, spec), path.resolve(root, spec) ];
    }
    const target = spec.startsWith("/") ? path.join(root, spec) : path.resolve(dir, spec);
    const list = [ target ];
    if (language === "js" && (ref.kind === "import" || ref.kind === "require")) {
        list.push(...JS_EXTENSIONS.map(e => target + e), ...JS_EXTENSIONS.map(e => path.join(target, "index" + e)));
        // TypeScript sources are imported with the .js name they will compile to.
        const compiled = target.match(/^(.*)\.([mc]?)jsx?$/);
        if (compiled) list.push(`${compiled[1]}.${compiled[2]}ts`, `${compiled[1]}.tsx`);
    }
    if (language === "css" && ref.sass) {
        const ext = path.extname(from);
        const partial = path.join(path.dirname(target), "_" + path.basename(target));
        list.push(target + ext, partial, partial + ext, path.join(target, "_index" + ext), path.join(target, "index" + ext));
    }
    if (ref.kind === "link") list.push(path.join(target, "index.html"), path.join(target, "index.php"));
    return list;
}

async function resolveRef(ref, from, root, index) {
    const language = ref.kind === "include" ? "php" : /^(import|require)$/.test(ref.kind) ? "js" : languageOf(from);
    const spec = ref.spec.trim();
    const result = {spec, kind: ref.kind, line: ref.line, status: "missing", target: null};
    if (ref.dynamic || /\u0002|\{\{|\$\{|<%/.test(spec)) return {...result, spec: spec.replace(/\u0002\s*/g, "<?php … ?>"), status: "unresolved"};
    if (!spec || spec.startsWith("#") || /^(data|mailto|tel|javascript|blob|about):/i.test(spec)) return null;
    if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(spec)) return {...result, status: "external"};
    if (language === "js" && !/^(\.{1,2}(\/|$)|\/)/.test(spec)) {
        const builtin = spec.startsWith("node:") || builtinModules.includes(spec.split("/")[0]);
        if (ref.kind === "import" || ref.kind === "require") return {...result, status: "external", note: builtin ? "node" : "package"};
    }
    if (language === "css" && spec.startsWith("~")) return {...result, status: "external", note: "package"};
    if (language === "css" && ref.sass && spec.startsWith("sass:")) return {...result, status: "external"};
    const list = candidates(language, {...ref, spec}, from, root);
    for (const candidate of list) {
        const found = await index.find(candidate);
        if (!found) continue;
        const wrongCase = process.platform === "win32" && found !== path.resolve(candidate) && found.toLowerCase() === path.resolve(candidate).toLowerCase();
        return {...result, status: "ok", target: found, wrongCase};
    }
    // A link to a route or folder is normal in sites served by a framework, so it is not reported as broken.
    if (ref.kind === "link" && !/\.[a-z\d]{1,8}([?#]|$)/i.test(spec)) return {...result, status: "unresolved", note: "route"};
    return {...result, target: list[0]};
}

const cache = new Map;

async function readRefs(file, overrides) {
    const key = fold(file);
    if (overrides.has(key)) return parse(file, overrides.get(key));
    try {
        const info = await fsp.stat(file);
        if (info.size > MAX_SIZE) return [];
        const stamp = `${info.mtimeMs}:${info.size}`;
        const hit = cache.get(key);
        if (hit?.stamp === stamp) return hit.refs;
        const refs = parse(file, await fsp.readFile(file, "utf8"));
        if (cache.size > MAX_FILES * 2) cache.clear();
        cache.set(key, {stamp, refs});
        return refs;
    } catch {
        return [];
    }
}

// unsaved: {path: editor contents} for files with unsaved changes.
async function analyze(root, file, unsaved = {}) {
    root = path.resolve(root);
    file = path.resolve(file);
    const overrides = new Map(Object.entries(unsaved).map(([p, text]) => [ fold(p), text ]));
    const index = await createIndex(root, [ file ]);
    file = await index.find(file) || file;
    const resolved = new Map;
    const resolveFile = async from => {
        const key = fold(from);
        if (!resolved.has(key)) {
            const refs = [];
            if (languageOf(from)) for (const ref of await readRefs(from, overrides)) {
                const r = await resolveRef(ref, from, root, index);
                if (r) refs.push(r);
            }
            resolved.set(key, refs);
        }
        return resolved.get(key);
    };

    // Everything that points at each file.
    const reverse = new Map;
    const sources = [ ...index.files.values() ].filter(languageOf);
    for (const from of sources.slice(0, MAX_FILES)) {
        for (const r of await resolveFile(from)) {
            if (r.status !== "ok" || fold(r.target) === fold(from)) continue;
            const key = fold(r.target);
            if (!reverse.has(key)) reverse.set(key, []);
            reverse.get(key).push({from, line: r.line, kind: r.kind});
        }
    }

    // Walk outwards from the file. Page links are listed but not followed: they are navigation, not loading.
    const uses = {};
    const queue = [ file ];
    const seen = new Set([ fold(file) ]);
    let indirect = 0;
    let broken = 0;
    while (queue.length && Object.keys(uses).length < MAX_NODES) {
        const from = queue.shift();
        const refs = await resolveFile(from);
        uses[from] = refs;
        for (const r of refs) {
            if (r.status === "missing") broken++;
            if (r.status !== "ok" || r.kind === "link" || seen.has(fold(r.target))) continue;
            seen.add(fold(r.target));
            if (fold(from) !== fold(file)) indirect++;
            queue.push(r.target);
        }
    }
    const usedBy = {};
    const back = [ file ];
    const visited = new Set([ fold(file) ]);
    while (back.length && Object.keys(usedBy).length < MAX_NODES) {
        const target = back.shift();
        const list = reverse.get(fold(target)) || [];
        usedBy[target] = list;
        for (const u of list) if (u.kind !== "link" && !visited.has(fold(u.from))) {
            visited.add(fold(u.from));
            back.push(u.from);
        }
    }
    const own = uses[file] || [];
    const direct = new Set(own.filter(r => r.status === "ok" && r.kind !== "link").map(r => fold(r.target))).size;
    return {
        file,
        root,
        supported: !!languageOf(file),
        uses,
        usedBy,
        counts: {direct, indirect, broken},
        truncated: index.truncated() || sources.length > MAX_FILES
    };
}

function register(ipcMain) {
    ipcMain.handle("deps:analyze", (_e, root, file, unsaved) => analyze(root, file, unsaved));
}

module.exports = {register, analyze, parse};
