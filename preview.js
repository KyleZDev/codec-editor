"use strict";

const {BrowserWindow, ipcMain, shell, app, session} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");

const MIME = {
    ".avif": "image/avif",
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".htm": "text/html; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".webm": "video/webm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2"
};

// One static server per (project root, live). Only the live server serves unsaved editor contents.
const servers = new Map;
const overrides = new Map;

const normalize = p => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

function createServer(root, live) {
    return http.createServer(async (req, res) => {
        try {
            if (req.method !== "GET" && req.method !== "HEAD") {
                res.writeHead(405, {Allow: "GET, HEAD"}).end();
                return;
            }
            const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
            let target = path.resolve(root, `.${pathname}`);
            const prefix = root.endsWith(path.sep) ? root : root + path.sep;
            if (target !== root && !target.startsWith(prefix)) {
                res.writeHead(403).end("Forbidden");
                return;
            }
            if ((await fsp.stat(target)).isDirectory()) target = path.join(target, "index.html");
            const info = await fsp.stat(target);
            if (!info.isFile()) throw new Error("Not a file");
            const unsaved = live ? overrides.get(normalize(target)) : undefined;
            const body = unsaved === undefined ? null : Buffer.from(unsaved, "utf8");
            res.writeHead(200, {
                "Cache-Control": "no-store",
                "Content-Length": body ? body.length : info.size,
                "Content-Type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream",
                "X-Content-Type-Options": "nosniff"
            });
            if (req.method === "HEAD") res.end(); else if (body) res.end(body); else fs.createReadStream(target).pipe(res);
        } catch {
            if (!res.headersSent) res.writeHead(404, {"Cache-Control": "no-store"}).end("Not found"); else res.destroy();
        }
    });
}

async function previewUrl(root, file, live) {
    root = path.resolve(root);
    file = path.resolve(file);
    const relativeFile = path.relative(root, file);
    if (!relativeFile || relativeFile === ".." || relativeFile.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFile)) {
        throw new Error("The HTML file must be inside the open project folder.");
    }
    if (!(await fsp.stat(file)).isFile()) throw new Error("The selected preview file is not a regular file.");
    const key = `${live ? "live" : "static"}|${normalize(root)}`;
    if (!servers.has(key)) {
        const pending = new Promise((resolve, reject) => {
            const server = createServer(root, live);
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => resolve(server));
        });
        servers.set(key, pending);
        pending.catch(() => servers.delete(key));
    }
    const server = await servers.get(key);
    const encoded = relativeFile.split(path.sep).map(encodeURIComponent).join("/");
    return `http://127.0.0.1:${server.address().port}/${encoded}`;
}

const BROWSER_PARTITION = "persist:codec-browser";
const isWebUrl = url => /^(https?:|about:blank)/i.test(url);

// <webview> guests are ordinary web pages: no preload, no Node, only web URLs.
function hardenWebviews() {
    app.on("web-contents-created", (_e, contents) => {
        contents.on("will-attach-webview", (event, webPreferences, params) => {
            delete webPreferences.preload;
            webPreferences.nodeIntegration = false;
            webPreferences.nodeIntegrationInSubFrames = false;
            webPreferences.contextIsolation = true;
            webPreferences.sandbox = true;
            webPreferences.webSecurity = true;
            params.partition = BROWSER_PARTITION;
            if (!isWebUrl(params.src || "about:blank")) event.preventDefault();
        });
        if (contents.getType() !== "webview") return;
        contents.setWindowOpenHandler(({url}) => {
            if (/^https?:/i.test(url)) contents.loadURL(url).catch(() => {});
            return {action: "deny"};
        });
        contents.on("will-navigate", (event, url) => {
            if (!isWebUrl(url)) event.preventDefault();
        });
    });
    app.whenReady().then(() => {
        const s = session.fromPartition(BROWSER_PARTITION);
        s.setPermissionRequestHandler((_wc, permission, callback) => callback([ "fullscreen", "pointerLock", "clipboard-sanitized-write" ].includes(permission)));
    });
}

// Detached preview windows, keyed by the id of the editor window that owns them.
const popouts = new Map;

const popoutOf = e => {
    const w = popouts.get(e.sender.id);
    return w && !w.isDestroyed() ? w : null;
};

function openPopout(e, {url, x, y, theme, language}) {
    if (!isWebUrl(url)) throw new Error("Only web pages can be previewed.");
    const existing = popoutOf(e);
    if (existing) {
        existing.webContents.send("popout:navigate", url);
        existing.focus();
        return;
    }
    const owner = e.sender;
    const ownerId = owner.id;
    const place = Number.isFinite(x) && Number.isFinite(y) ? {x: Math.round(x - 120), y: Math.max(0, Math.round(y - 16))} : {};
    const w = new BrowserWindow({
        width: 900,
        height: 700,
        minWidth: 360,
        minHeight: 280,
        ...place,
        title: "Codec Live Preview",
        backgroundColor: theme === "light" ? "#e8e8e8" : "#191a1b",
        icon: path.join(__dirname, "renderer", process.platform === "win32" ? "logo.ico" : "logo.png"),
        autoHideMenuBar: true,
        titleBarStyle: "hidden",
        titleBarOverlay: theme === "light" ? {color: "#e8e8e8", symbolColor: "#1e1e1e", height: 35} : {color: "#202122", symbolColor: "#cccccc", height: 35},
        webPreferences: {
            preload: path.join(__dirname, "preload-popout.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webviewTag: true
        }
    });
    w.isPreviewPopout = true;
    popouts.set(ownerId, w);
    w.loadFile(path.join(__dirname, "renderer", "popout.html"), {
        query: {url, theme: theme || "dark", language: language || "en"}
    });
    const ownerWindow = BrowserWindow.fromWebContents(owner);
    const closeWithOwner = () => !w.isDestroyed() && w.close();
    ownerWindow?.once("closed", closeWithOwner);
    const ipcListener = (event, action, current) => {
        if (event.sender !== w.webContents) return;
        if (action === "dock") {
            w.docking = true;
            if (!owner.isDestroyed()) owner.send("preview:dock", current);
            ownerWindow?.focus();
            w.close();
        }
        if (action === "external" && /^https?:/i.test(current)) shell.openExternal(current);
    };
    ipcMain.on("popout:action", ipcListener);
    w.on("closed", () => {
        ipcMain.removeListener("popout:action", ipcListener);
        ownerWindow?.removeListener("closed", closeWithOwner);
        if (popouts.get(ownerId) === w) popouts.delete(ownerId);
        if (!w.docking && !owner.isDestroyed()) owner.send("preview:popoutClosed");
    });
}

function register() {
    hardenWebviews();
    ipcMain.handle("preview:open", async (_e, root, file, openInBrowser = true) => {
        const url = await previewUrl(root, file, false);
        if (openInBrowser) await shell.openExternal(url);
        return url;
    });
    ipcMain.handle("preview:live", (_e, root, file) => previewUrl(root, file, true));
    ipcMain.handle("preview:override", (_e, file, content) => {
        if (typeof content === "string") overrides.set(normalize(file), content); else overrides.delete(normalize(file));
    });
    ipcMain.handle("preview:external", (_e, url) => /^https?:/i.test(url) ? shell.openExternal(url) : null);
    ipcMain.handle("preview:popout", openPopout);
    ipcMain.handle("preview:popoutSend", (e, action, url) => {
        const w = popoutOf(e);
        if (!w) return;
        if (action === "reload") w.webContents.send("popout:reload");
        if (action === "navigate" && isWebUrl(url)) w.webContents.send("popout:navigate", url);
        if (action === "focus") w.focus();
        if (action === "close") w.close();
    });
    app.on("before-quit", () => {
        for (const pending of servers.values()) pending.then(s => s.close()).catch(() => {});
        servers.clear();
    });
}

module.exports = {register, previewUrl};
