"use strict";

// Read-only inspection of binary files. Nothing here loads or executes the inspected file.
const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");

const {parseSpecial} = require("./formats");
const {decode, listArchive} = require("./decoders");
const {picture, tiffSize} = require("./pictures");

// Formats the system's default player or viewer may open. Deliberately excludes anything that can run code.
const OPENABLE = new Set("png jpg jpeg gif bmp webp ico tiff tif psd raw heic heif avif dds tga exr hdr mp3 wav ogg flac aac m4a wma mid midi mp4 mkv avi mov wmv webm m4v mpeg mpg flv ttf otf".split(" "));
const THUMBNAIL = new Set("tiff tif psd raw cr2 cr3 nef arw dng heic heif".split(" "));
const FONTS = new Set("ttf otf woff woff2".split(" "));

const MAX_READ = 256 * 1024 * 1024;
const MAX_ITEMS = 20000;

const MACHINES = {0x14c: "x86 (32-bit)", 0x8664: "x64 (64-bit)", 0xaa64: "ARM64", 0x1c0: "ARM", 0x1c4: "ARM Thumb-2", 0x200: "Itanium"};
const SUBSYSTEMS = {1: "Native", 2: "Windows GUI", 3: "Console", 9: "Windows CE", 10: "EFI Application", 11: "EFI Boot Driver", 12: "EFI Runtime Driver", 14: "Xbox", 16: "Boot Application"};

function cString(buf, offset, max = 512) {
    if (offset == null || offset < 0 || offset >= buf.length) return "";
    let end = offset;
    while (end < buf.length && end - offset < max && buf[end]) end++;
    return buf.toString("utf8", offset, end);
}

function parsePE(buf) {
    if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const machine = buf.readUInt16LE(pe + 4);
    const sectionCount = buf.readUInt16LE(pe + 6);
    const timestamp = buf.readUInt32LE(pe + 8);
    const optionalSize = buf.readUInt16LE(pe + 20);
    const characteristics = buf.readUInt16LE(pe + 22);
    const opt = pe + 24;
    const plus = buf.readUInt16LE(opt) === 0x20b;
    const directoryCount = Math.min(16, buf.readUInt32LE(opt + (plus ? 108 : 92)));
    const directoryStart = opt + (plus ? 112 : 96);
    const directory = i => i < directoryCount ? {rva: buf.readUInt32LE(directoryStart + i * 8), size: buf.readUInt32LE(directoryStart + i * 8 + 4)} : {rva: 0, size: 0};
    const sections = [];
    for (let i = 0; i < Math.min(sectionCount, 96); i++) {
        const o = opt + optionalSize + i * 40;
        if (o + 40 > buf.length) break;
        sections.push({
            name: buf.toString("latin1", o, o + 8).replace(/\0+$/, ""),
            virtualSize: buf.readUInt32LE(o + 8),
            address: buf.readUInt32LE(o + 12),
            rawSize: buf.readUInt32LE(o + 16),
            rawOffset: buf.readUInt32LE(o + 20)
        });
    }
    const offsetOf = rva => {
        const s = sections.find(x => rva >= x.address && rva < x.address + Math.max(x.virtualSize, x.rawSize));
        return s ? s.rawOffset + (rva - s.address) : null;
    };
    const result = {
        type: characteristics & 0x2000 ? "DLL" : "EXE",
        format: plus ? "PE32+" : "PE32",
        machine: MACHINES[machine] || "0x" + machine.toString(16),
        subsystem: SUBSYSTEMS[buf.readUInt16LE(opt + 68)] || String(buf.readUInt16LE(opt + 68)),
        timestamp,
        entryPoint: "0x" + buf.readUInt32LE(opt + 16).toString(16),
        sections,
        imports: [],
        exports: [],
        version: {},
        dotnet: null,
        warnings: []
    };
    const attempt = (name, fn) => {
        try {
            fn();
        } catch {
            result.warnings.push(name);
        }
    };
    attempt("exports", () => {
        const d = directory(0);
        const o = d.rva ? offsetOf(d.rva) : null;
        if (o == null) return;
        const base = buf.readUInt32LE(o + 16);
        const functionCount = Math.min(buf.readUInt32LE(o + 20), MAX_ITEMS);
        const nameCount = Math.min(buf.readUInt32LE(o + 24), MAX_ITEMS);
        const functions = offsetOf(buf.readUInt32LE(o + 28));
        const names = offsetOf(buf.readUInt32LE(o + 32));
        const ordinals = offsetOf(buf.readUInt32LE(o + 36));
        const named = new Map;
        for (let i = 0; i < nameCount; i++) named.set(buf.readUInt16LE(ordinals + i * 2), cString(buf, offsetOf(buf.readUInt32LE(names + i * 4))));
        for (let i = 0; i < functionCount; i++) {
            const rva = buf.readUInt32LE(functions + i * 4);
            if (!rva) continue;
            const forwarded = rva >= d.rva && rva < d.rva + d.size ? cString(buf, offsetOf(rva)) : "";
            result.exports.push({ordinal: base + i, name: named.get(i) || "", rva: "0x" + rva.toString(16), forwarded});
        }
    });
    attempt("imports", () => {
        const d = directory(1);
        let o = d.rva ? offsetOf(d.rva) : null;
        if (o == null) return;
        let total = 0;
        for (let n = 0; n < 2000 && o + 20 <= buf.length; n++, o += 20) {
            const nameRva = buf.readUInt32LE(o + 12);
            if (!nameRva) break;
            const entry = {dll: cString(buf, offsetOf(nameRva)), functions: []};
            let thunk = offsetOf(buf.readUInt32LE(o) || buf.readUInt32LE(o + 16));
            const width = plus ? 8 : 4;
            while (thunk != null && thunk + width <= buf.length && total < MAX_ITEMS) {
                const low = buf.readUInt32LE(thunk);
                const high = plus ? buf.readUInt32LE(thunk + 4) : low;
                if (!low && (!plus || !high)) break;
                if (high & 0x80000000) entry.functions.push("#" + (low & 0xffff));
                else {
                    const at = offsetOf(low);
                    if (at != null) entry.functions.push(cString(buf, at + 2));
                }
                thunk += width;
                total++;
            }
            result.imports.push(entry);
        }
    });
    attempt("version", () => {
        // Walk the resource tree to RT_VERSION (16); searching the whole file can hit unrelated strings.
        const d = directory(2);
        const base = d.rva ? offsetOf(d.rva) : null;
        if (base == null) return;
        const entries = at => Array.from({length: Math.min(buf.readUInt16LE(at + 12) + buf.readUInt16LE(at + 14), 4096)}, (_, i) => ({id: buf.readUInt32LE(at + 16 + i * 8), to: buf.readUInt32LE(at + 20 + i * 8)}));
        let node = entries(base).find(e => e.id === 16);
        for (let depth = 0; node && node.to & 0x80000000 && depth < 3; depth++) node = entries(base + (node.to & 0x7fffffff))[0];
        if (!node || node.to & 0x80000000) return;
        const start = offsetOf(buf.readUInt32LE(base + node.to));
        if (start == null) return;
        const found = buf.subarray(start, start + buf.readUInt32LE(base + node.to + 4)).indexOf(Buffer.from("StringFileInfo", "utf16le"));
        if (found < 6) return;
        const marker = start + found;
        const align = n => n + 3 & ~3;
        const wide = at => {
            let end = at;
            while (end + 1 < buf.length && buf.readUInt16LE(end)) end += 2;
            return {value: buf.toString("utf16le", at, end), next: end + 2};
        };
        const infoStart = marker - 6;
        const infoEnd = infoStart + buf.readUInt16LE(infoStart);
        const table = align(wide(marker).next);
        const tableEnd = Math.min(table + buf.readUInt16LE(table), infoEnd, buf.length);
        let o = align(wide(table + 6).next);
        while (o + 6 < tableEnd) {
            const length = buf.readUInt16LE(o);
            if (!length) break;
            const valueLength = buf.readUInt16LE(o + 2);
            const key = wide(o + 6);
            if (valueLength) result.version[key.value] = wide(align(key.next)).value;
            o = align(o + length);
        }
    });
    attempt(".NET", () => {
        const d = directory(14);
        const header = d.rva ? offsetOf(d.rva) : null;
        if (header == null) return;
        result.dotnet = {runtime: "", types: []};
        parseMetadata(buf, offsetOf(buf.readUInt32LE(header + 8)), result.dotnet);
    });
    return result;
}

// Reads type and method names from ECMA-335 metadata (tables Module through MethodDef).
function parseMetadata(buf, root, out) {
    if (root == null || buf.readUInt32LE(root) !== 0x424a5342) return;
    const versionLength = buf.readUInt32LE(root + 12);
    out.runtime = cString(buf, root + 16, versionLength);
    let o = root + 16 + versionLength;
    const streamCount = buf.readUInt16LE(o + 2);
    o += 4;
    const streams = {};
    for (let i = 0; i < streamCount; i++) {
        const offset = buf.readUInt32LE(o);
        const name = cString(buf, o + 8, 32);
        streams[name] = root + offset;
        o += 8 + (name.length + 4 & ~3);
    }
    const tables = streams["#~"] ?? streams["#-"];
    const strings = streams["#Strings"];
    if (tables == null || strings == null) return;
    const heaps = buf[tables + 6];
    const valid = buf.readBigUInt64LE(tables + 8);
    const rows = new Array(64).fill(0);
    let p = tables + 24;
    for (let i = 0; i < 64; i++) if (valid >> BigInt(i) & 1n) {
        rows[i] = buf.readUInt32LE(p);
        p += 4;
    }
    if (heaps & 0x40) p += 4;
    const str = heaps & 1 ? 4 : 2;
    const guid = heaps & 2 ? 4 : 2;
    const blob = heaps & 4 ? 4 : 2;
    const index = t => rows[t] > 0xffff ? 4 : 2;
    const coded = (bits, list) => Math.max(...list.map(t => rows[t])) < 1 << 16 - bits ? 2 : 4;
    const extendsSize = coded(2, [ 2, 1, 27 ]);
    const sizes = [
        2 + str + 3 * guid,
        coded(2, [ 0, 26, 35, 1 ]) + 2 * str,
        4 + 2 * str + extendsSize + index(4) + index(6),
        index(4),
        2 + str + blob,
        index(6),
        8 + str + blob + index(8)
    ];
    const starts = [];
    for (let i = 0; i < sizes.length; i++) {
        starts[i] = p;
        p += sizes[i] * rows[i];
    }
    const read = (at, size) => size === 4 ? buf.readUInt32LE(at) : buf.readUInt16LE(at);
    const name = at => cString(buf, strings + read(at, str));
    const methodList = row => read(starts[2] + row * sizes[2] + 4 + 2 * str + extendsSize + index(4), index(6));
    for (let i = 0; i < Math.min(rows[2], MAX_ITEMS); i++) {
        const at = starts[2] + i * sizes[2];
        const flags = buf.readUInt32LE(at);
        const typeName = name(at + 4);
        if (typeName === "<Module>") continue;
        const namespace = name(at + 4 + str);
        const first = methodList(i);
        const last = i + 1 < rows[2] ? methodList(i + 1) : rows[6] + 1;
        const methods = [];
        for (let m = first; m < last && m <= rows[6] && methods.length < 500; m++) methods.push(name(starts[6] + (m - 1) * sizes[6] + 8));
        out.types.push({
            name: namespace ? `${namespace}.${typeName}` : typeName,
            kind: flags & 0x20 ? "interface" : "type",
            isPublic: [ 1, 2 ].includes(flags & 7),
            methods
        });
    }
}

function extractStrings(buf, limit = 5000) {
    const sample = buf.subarray(0, 16 * 1024 * 1024);
    const found = new Set;
    for (const match of sample.toString("latin1").matchAll(/[\x20-\x7e]{5,}/g)) {
        found.add(match[0].slice(0, 400));
        if (found.size >= limit) break;
    }
    const unicodeLimit = found.size + limit;
    for (const match of sample.toString("latin1").matchAll(/(?:[\x20-\x7e]\x00){5,}/g)) {
        if (found.size >= unicodeLimit) break;
        found.add(match[0].replace(/\x00/g, "").slice(0, 400));
    }
    return [ ...found ];
}

function listZip(file) {
    const AdmZip = require("adm-zip");
    return new AdmZip(file).getEntries().slice(0, MAX_ITEMS).map(e => ({
        name: e.entryName,
        size: e.header.size,
        packed: e.header.compressedSize,
        isDir: e.isDirectory
    }));
}

async function inspect(file) {
    const info = await fsp.stat(file);
    if (!info.isFile()) throw new Error("Not a regular file.");
    const result = {size: info.size, modified: info.mtimeMs, extension: path.extname(file).slice(1).toLowerCase(), sha256: null, pe: null, zip: null, strings: [], truncated: info.size > MAX_READ};
    result.openable = OPENABLE.has(result.extension);
    result.listing = await listArchive(file);
    if (result.truncated) {
        // Identify large files from their first bytes without loading them whole.
        Object.assign(result, decode(file, Buffer.from(await readBytes(file, 0, 65536))), {tables: [], text: ""});
        return result;
    }
    const buf = await fsp.readFile(file);
    Object.assign(result, decode(file, buf));
    result.picture = picture(result.extension, buf);
    if (FONTS.has(result.extension) && info.size < 32 * 1024 * 1024) result.font = new Uint8Array(buf);
    result.sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    try {
        result.pe = parsePE(buf);
    } catch {
        result.pe = null;
    }
    if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
        try {
            result.zip = listZip(file);
        } catch {
            result.zip = null;
        }
    }
    Object.assign(result, parseSpecial(file, buf));
    result.strings = extractStrings(buf);
    return result;
}

async function readBytes(file, offset, length) {
    const handle = await fsp.open(file, "r");
    try {
        const buf = Buffer.alloc(Math.min(Math.max(length | 0, 0), 65536));
        const {bytesRead} = await handle.read(buf, 0, buf.length, Math.max(0, Math.floor(offset)));
        return new Uint8Array(buf.subarray(0, bytesRead));
    } finally {
        await handle.close();
    }
}

// Windows and macOS can preview formats this app cannot decode, when a codec for them is installed.
async function systemThumbnail(file) {
    try {
        const {nativeImage} = require("electron");
        // Ask for a TIFF at its own size, otherwise the system enlarges small images.
        let original = null;
        if (/\.tiff?$/i.test(file) && (await fsp.stat(file)).size <= MAX_READ) {
            try {
                original = tiffSize(await fsp.readFile(file));
            } catch {}
        }
        const limit = original ? Math.min(2048, Math.max(original.width, original.height)) : 1024;
        const image = await nativeImage.createThumbnailFromPath(path.resolve(file), {width: limit, height: limit});
        return image.isEmpty() ? null : {url: image.toDataURL(), originalWidth: original?.width, originalHeight: original?.height};
    } catch {
        return null;
    }
}

function register(ipcMain) {
    ipcMain.handle("inspect:file", async (_e, file) => {
        const result = await inspect(file);
        if (!result.picture && THUMBNAIL.has(result.extension)) result.picture = await systemThumbnail(file);
        return result;
    });
    ipcMain.handle("inspect:openExternal", (_e, file) => {
        if (!OPENABLE.has(path.extname(file).slice(1).toLowerCase())) throw new Error("This file type is not opened externally from Codec.");
        return require("electron").shell.openPath(path.resolve(file));
    });
    ipcMain.handle("inspect:bytes", (_e, file, offset, length) => readBytes(file, offset, length));
}

module.exports = {register, inspect, readBytes, parsePE};
