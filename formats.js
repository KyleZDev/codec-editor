"use strict";

// Decoders for specific binary formats: Windows shortcuts, .DS_Store, OLE compound files and SQLite
// (which covers the .svn working-copy database). Nothing in the inspected file is executed.
const path = require("node:path");

const MAX_ITEMS = 5000;
const TABLE_ROWS = 100;

// ---- Windows shortcut (.lnk) ----
function parseShortcut(buf) {
    if (buf.length < 76 || buf.readUInt32LE(0) !== 0x4c) return null;
    const flags = buf.readUInt32LE(20);
    const rows = [];
    const ansi = at => {
        const end = buf.indexOf(0, at);
        return buf.toString("latin1", at, end < 0 ? buf.length : end);
    };
    const wide = at => {
        let end = at;
        while (end + 1 < buf.length && buf.readUInt16LE(end)) end += 2;
        return buf.toString("utf16le", at, end);
    };
    let o = 76;
    if (flags & 1) o += 2 + buf.readUInt16LE(o);
    if (flags & 2) {
        const size = buf.readUInt32LE(o);
        const header = buf.readUInt32LE(o + 4);
        if (buf.readUInt32LE(o + 8) & 1) {
            const target = header >= 36 ? wide(o + buf.readUInt32LE(o + 28)) : ansi(o + buf.readUInt32LE(o + 16));
            rows.push([ [ "Target", "Destino" ], target ]);
        }
        o += size;
    }
    const unicode = flags & 0x80;
    const names = [ [ 4, [ "Description", "Descrição" ] ], [ 8, [ "Relative path", "Caminho relativo" ] ], [ 16, [ "Working directory", "Pasta de trabalho" ] ], [ 32, [ "Arguments", "Argumentos" ] ], [ 64, [ "Icon", "Ícone" ] ] ];
    for (const [bit, label] of names) {
        if (!(flags & bit)) continue;
        const length = buf.readUInt16LE(o) * (unicode ? 2 : 1);
        rows.push([ label, buf.toString(unicode ? "utf16le" : "latin1", o + 2, o + 2 + length) ]);
        o += 2 + length;
    }
    return rows;
}

// ---- macOS .DS_Store ----
function parseDSStore(buf) {
    if (buf.length < 36 || buf.toString("latin1", 4, 8) !== "Bud1") return null;
    const root = buf.readUInt32BE(8) + 4;
    const blockCount = buf.readUInt32BE(root);
    if (blockCount > 100000) return null;
    const addresses = Array.from({length: blockCount}, (_, i) => buf.readUInt32BE(root + 8 + i * 4));
    let o = root + 8 + Math.ceil(blockCount / 256) * 1024;
    const entries = buf.readUInt32BE(o);
    o += 4;
    let tree = null;
    for (let i = 0; i < Math.min(entries, 64); i++) {
        const length = buf[o];
        const name = buf.toString("latin1", o + 1, o + 1 + length);
        if (name === "DSDB") tree = buf.readUInt32BE(o + 1 + length);
        o += 5 + length;
    }
    if (tree === null) return null;
    const offsetOf = block => (addresses[block] & ~0x1f) + 4;
    const utf16 = (at, units) => Buffer.from(buf.subarray(at, at + units * 2)).swap16().toString("utf16le");
    const files = new Map;
    const seen = new Set;
    const walk = block => {
        if (seen.has(block) || files.size >= MAX_ITEMS) return;
        seen.add(block);
        let p = offsetOf(block);
        const rightmost = buf.readUInt32BE(p);
        const count = buf.readUInt32BE(p + 4);
        p += 8;
        for (let i = 0; i < count; i++) {
            if (rightmost) {
                walk(buf.readUInt32BE(p));
                p += 4;
            }
            const units = buf.readUInt32BE(p);
            const name = utf16(p + 4, units);
            p += 4 + units * 2;
            const id = buf.toString("latin1", p, p + 4);
            const type = buf.toString("latin1", p + 4, p + 8);
            p += 8;
            let value = "";
            if (type === "long" || type === "shor") {
                value = String(buf.readUInt32BE(p));
                p += 4;
            } else if (type === "bool") {
                value = String(!!buf[p]);
                p += 1;
            } else if (type === "type") {
                value = buf.toString("latin1", p, p + 4);
                p += 4;
            } else if (type === "comp" || type === "dutc") {
                value = String(buf.readBigUInt64BE(p));
                p += 8;
            } else if (type === "blob") {
                const length = buf.readUInt32BE(p);
                value = `${length} bytes`;
                p += 4 + length;
            } else if (type === "ustr") {
                const length = buf.readUInt32BE(p);
                value = utf16(p + 4, length);
                p += 4 + length * 2;
            } else throw new Error("Unknown record type");
            if (!files.has(name)) files.set(name, []);
            files.get(name).push(value ? `${id}=${value}` : id);
        }
        if (rightmost) walk(rightmost);
    };
    walk(buf.readUInt32BE(offsetOf(tree)));
    return [ ...files ].map(([name, properties]) => [ name, properties.join(", ") ]);
}

// ---- OLE compound file (used by Windows Installer packages) ----
function readCompound(buf) {
    if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0) return null;
    const sectorSize = 1 << buf.readUInt16LE(30);
    const miniSize = 1 << buf.readUInt16LE(32);
    const cutoff = buf.readUInt32LE(56);
    const sector = n => buf.subarray((n + 1) * sectorSize, (n + 2) * sectorSize);
    const fatSectors = [];
    for (let i = 0; i < 109; i++) fatSectors.push(buf.readUInt32LE(76 + i * 4));
    let difat = buf.readUInt32LE(68);
    for (let n = 0; n < Math.min(buf.readUInt32LE(72), 1024) && difat < 0xfffffffa; n++) {
        const s = sector(difat);
        for (let i = 0; i < sectorSize / 4 - 1; i++) fatSectors.push(s.readUInt32LE(i * 4));
        difat = s.readUInt32LE(sectorSize - 4);
    }
    const numbers = list => list.flatMap(n => {
        const s = sector(n);
        return Array.from({length: s.length >> 2}, (_, i) => s.readUInt32LE(i * 4));
    });
    const fat = numbers(fatSectors.filter(n => n < 0xfffffffa).slice(0, buf.readUInt32LE(44)));
    const chain = (start, table) => {
        const out = [];
        for (let n = start; n < 0xfffffffa && out.length <= table.length; n = table[n]) out.push(n);
        return out;
    };
    const read = (start, size) => {
        const data = Buffer.concat(chain(start, fat).map(sector));
        return size === undefined ? data : data.subarray(0, size);
    };
    const directory = read(buf.readUInt32LE(48));
    const entries = [];
    for (let o = 0; o + 128 <= directory.length && entries.length < MAX_ITEMS; o += 128) {
        const type = directory[o + 66];
        if (!type) continue;
        entries.push({
            name: directory.toString("utf16le", o, o + Math.max(0, directory.readUInt16LE(o + 64) - 2)),
            type,
            start: directory.readUInt32LE(o + 116),
            size: directory.readUInt32LE(o + 120)
        });
    }
    const rootEntry = entries.find(e => e.type === 5);
    const mini = rootEntry ? read(rootEntry.start, rootEntry.size) : Buffer.alloc(0);
    const miniFat = numbers(chain(buf.readUInt32LE(60), fat));
    return entries.filter(e => e.type === 2).map(e => ({
        name: e.name,
        data: () => e.size >= cutoff ? read(e.start, e.size) : Buffer.concat(chain(e.start, miniFat).map(n => mini.subarray(n * miniSize, (n + 1) * miniSize))).subarray(0, e.size)
    }));
}

// ---- SQLite ----
function readDatabase(file) {
    const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(file, {readOnly: true});
    try {
        const quote = name => `"${String(name).replace(/"/g, '""')}"`;
        const show = v => v === null ? "NULL" : v instanceof Uint8Array ? `<${v.length} bytes>` : String(v).slice(0, 300);
        return db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name LIMIT 200").all().map(({name}) => {
            try {
                const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(c => c.name);
                const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quote(name)}`).get().n);
                const query = db.prepare(`SELECT * FROM ${quote(name)} LIMIT ${TABLE_ROWS}`);
                query.setReadBigInts(true);
                query.setReturnArrays?.(true);
                const rows = query.all().map(r => (Array.isArray(r) ? r : columns.map(c => r[c])).map(show));
                return {name, columns, count, rows};
            } catch (e) {
                return {name, columns: [ "error" ], count: 0, rows: [ [ String(e.message) ] ]};
            }
        });
    } finally {
        db.close();
    }
}

function parseSpecial(file, buf) {
    const name = path.basename(file).toLowerCase();
    const out = {};
    const attempt = fn => {
        try {
            fn();
        } catch {
            // A damaged file still opens with the summary, strings and hex tabs.
        }
    };
    attempt(() => {
        const rows = parseShortcut(buf);
        if (rows && name.endsWith(".lnk")) out.records = {title: [ "Shortcut", "Atalho" ], columns: [ [ "Field", "Campo" ], [ "Value", "Valor" ] ], rows};
    });
    attempt(() => {
        const rows = parseDSStore(buf);
        if (rows) out.records = {title: [ "Folder entries", "Itens da pasta" ], columns: [ [ "Name", "Nome" ], [ "Properties", "Propriedades" ] ], rows};
    });
    attempt(() => {
        if (buf.toString("latin1", 0, 15) === "SQLite format 3") out.database = readDatabase(file);
    });
    return out;
}

module.exports = {parseSpecial, parseShortcut, parseDSStore, readCompound, readDatabase};
