"use strict";

// Format identification and read-only decoders for executables, libraries, packages,
// archives, media, fonts, data files and build artifacts.
const path = require("node:path");
const zlib = require("node:zlib");
const {execFile} = require("node:child_process");
const {readCompound} = require("./formats");

const MAX_ROWS = 5000;

const KNOWN = {
    exe: "Windows executable", sys: "Windows driver", drv: "Windows driver", ocx: "ActiveX control", scr: "Windows screen saver", com: "DOS program",
    dll: "Windows library", msi: "Windows Installer package", msp: "Windows Installer patch", msu: "Windows update package",
    app: "macOS application", dmg: "macOS disk image", pkg: "macOS installer package", deb: "Debian package", rpm: "RPM package",
    so: "Shared library", dylib: "macOS library", a: "Static library", lib: "Static / import library", o: "Object file", obj: "Object file",
    class: "Java class", jar: "Java archive", war: "Java web archive", ear: "Java enterprise archive", pyc: "Python bytecode", pyo: "Python bytecode",
    zip: "ZIP archive", rar: "RAR archive", "7z": "7-Zip archive", tar: "TAR archive", gz: "Gzip file", bz2: "Bzip2 file", xz: "XZ file", zst: "Zstandard file",
    lz: "Lzip file", lzma: "LZMA file", cab: "Cabinet archive", iso: "ISO disc image", img: "Disk image", vhd: "Virtual hard disk", vhdx: "Virtual hard disk (VHDX)",
    icns: "macOS icon", tiff: "TIFF image", tif: "TIFF image", psd: "Photoshop document", ai: "Illustrator document", eps: "Encapsulated PostScript",
    raw: "Camera raw image", heic: "HEIC image", heif: "HEIF image", dds: "DirectDraw texture", tga: "Targa image", exr: "OpenEXR image", hdr: "Radiance HDR image",
    wma: "Windows Media audio", mid: "MIDI music", midi: "MIDI music", avi: "AVI video", wmv: "Windows Media video", mpeg: "MPEG video", mpg: "MPEG video", flv: "Flash video",
    db: "Database", sqlite: "SQLite database", sqlite3: "SQLite database", mdb: "Access database", accdb: "Access database", ldb: "Database lock / table file",
    ibd: "MySQL InnoDB tablespace", frm: "MySQL table definition", ibdata: "MySQL InnoDB system tablespace", myd: "MyISAM data", myi: "MyISAM index",
    wt: "WiredTiger (MongoDB) file", bson: "BSON documents", rdb: "Redis snapshot", aof: "Redis append-only file",
    dat: "Data file", bin: "Binary file", cache: "Cache file", tmp: "Temporary file", temp: "Temporary file", bak: "Backup file", old: "Old copy",
    swap: "Swap file", swp: "Vim swap file", swo: "Vim swap file", lock: "Lock file", pid: "Process id file", core: "Core dump", dump: "Memory dump",
    ttf: "TrueType font", otf: "OpenType font", woff: "Web font (WOFF)", woff2: "Web font (WOFF2)", eot: "Embedded OpenType font", fon: "Windows bitmap font", fnt: "Bitmap font",
    pdb: "Program debug database", ilk: "Incremental linker file", exp: "Export file", idb: "Compiler state file", ipch: "IntelliSense precompiled header",
    gch: "GCC precompiled header", d: "Dependency file", tsbuildinfo: "TypeScript build info", map: "Source map", wasm: "WebAssembly module", pdf: "PDF document"
};

const table = (title, columns, rows) => ({title, columns, rows: rows.slice(0, MAX_ROWS)});
const fields = rows => table([ "Details", "Detalhes" ], [ [ "Field", "Campo" ], [ "Value", "Valor" ] ], rows.filter(r => r[1] !== undefined && r[1] !== ""));
const cString = (buf, at, max = 512) => {
    if (at < 0 || at >= buf.length) return "";
    let end = buf.indexOf(0, at);
    if (end < 0 || end - at > max) end = Math.min(buf.length, at + max);
    return buf.toString("utf8", at, end);
};
const starts = (buf, text, at = 0) => buf.toString("latin1", at, at + text.length) === text;

// ---- ELF (.so, .o, Linux programs, core dumps) ----
function elf(buf, out) {
    const wide = buf[4] === 2;
    const le = buf[5] !== 2;
    const u16 = o => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
    const u32 = o => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
    const word = o => wide ? Number(le ? buf.readBigUInt64LE(o) : buf.readBigUInt64BE(o)) : u32(o);
    const types = {1: "Relocatable object", 2: "Executable", 3: "Shared object", 4: "Core dump"};
    const machines = {3: "x86", 8: "MIPS", 20: "PowerPC", 40: "ARM", 62: "x86-64", 183: "AArch64", 243: "RISC-V"};
    out.format = `ELF ${wide ? "64" : "32"}-bit · ${types[u16(16)] || u16(16)} · ${machines[u16(18)] || u16(18)}`;
    const shoff = word(wide ? 40 : 32);
    const size = u16(wide ? 58 : 46);
    const count = Math.min(u16(wide ? 60 : 48), 4096);
    if (!shoff || !count) return;
    const sections = Array.from({length: count}, (_, i) => {
        const o = shoff + i * size;
        return {name: u32(o), type: u32(o + 4), offset: word(o + (wide ? 24 : 16)), size: word(o + (wide ? 32 : 20)), link: u32(o + (wide ? 40 : 24))};
    });
    const names = sections[u16(wide ? 62 : 50)];
    out.tables.push(table([ "Sections", "Seções" ], [ [ "Name", "Nome" ], [ "Size", "Tamanho" ] ], sections.slice(1).map(s => [ cString(buf, names.offset + s.name), s.size ])));
    const needed = [];
    for (const s of sections.filter(x => x.type === 6)) {
        const step = wide ? 16 : 8;
        for (let o = s.offset; o + step <= s.offset + s.size; o += step) {
            const tag = word(o);
            if (!tag) break;
            if (tag === 1) needed.push([ cString(buf, sections[s.link].offset + word(o + step / 2)) ]);
        }
    }
    if (needed.length) out.tables.push(table([ "Libraries", "Bibliotecas" ], [ [ "Needed library", "Biblioteca usada" ] ], needed));
    const symbols = sections.find(s => s.type === 11) || sections.find(s => s.type === 2);
    if (!symbols) return;
    const exported = [];
    const imported = [];
    const step = wide ? 24 : 16;
    for (let o = symbols.offset + step; o + step <= symbols.offset + symbols.size; o += step) {
        const name = cString(buf, sections[symbols.link].offset + u32(o));
        if (!name) continue;
        (u16(o + (wide ? 6 : 14)) ? exported : imported).push([ name ]);
    }
    out.tables.push(table([ "Exports", "Exportações" ], [ [ "Symbol", "Símbolo" ] ], exported), table([ "Imports", "Importações" ], [ [ "Symbol", "Símbolo" ] ], imported));
}

// ---- Mach-O (.dylib, macOS programs) ----
function macho(buf, out, base = 0) {
    const magic = buf.readUInt32LE(base);
    const wide = magic === 0xfeedfacf;
    if (!wide && magic !== 0xfeedface) return;
    const cpu = {7: "x86", 0x01000007: "x86-64", 12: "ARM", 0x0100000c: "ARM64"}[buf.readUInt32LE(base + 4)] || "?";
    const type = {1: "Object", 2: "Executable", 6: "Dynamic library", 8: "Bundle"}[buf.readUInt32LE(base + 12)] || "Mach-O";
    out.format = `Mach-O ${wide ? "64" : "32"}-bit · ${type} · ${cpu}`;
    let o = base + (wide ? 32 : 28);
    const libraries = [];
    const symbols = [];
    for (let i = 0; i < Math.min(buf.readUInt32LE(base + 16), 4096); i++) {
        const command = buf.readUInt32LE(o) & 0x7fffffff;
        const size = buf.readUInt32LE(o + 4);
        if (command === 0xc || command === 0x18 || command === 0xd) libraries.push([ cString(buf, o + buf.readUInt32LE(o + 8)) ]);
        if (command === 2) {
            const table_ = base + buf.readUInt32LE(o + 8);
            const strings = base + buf.readUInt32LE(o + 16);
            const step = wide ? 16 : 12;
            for (let n = 0; n < Math.min(buf.readUInt32LE(o + 12), MAX_ROWS); n++) {
                const name = cString(buf, strings + buf.readUInt32LE(table_ + n * step));
                if (name) symbols.push([ name ]);
            }
        }
        if (!size) break;
        o += size;
    }
    out.tables.push(table([ "Libraries", "Bibliotecas" ], [ [ "Linked library", "Biblioteca ligada" ] ], libraries), table([ "Symbols", "Símbolos" ], [ [ "Symbol", "Símbolo" ] ], symbols));
}

// ---- Java class ----
function javaClass(buf, out) {
    const major = buf.readUInt16BE(6);
    const count = buf.readUInt16BE(8);
    const pool = new Array(count);
    let o = 10;
    for (let i = 1; i < count; i++) {
        const tag = buf[o++];
        if (tag === 1) {
            const length = buf.readUInt16BE(o);
            pool[i] = buf.toString("utf8", o + 2, o + 2 + length);
            o += 2 + length;
        } else if (tag === 7) {
            pool[i] = {name: buf.readUInt16BE(o)};
            o += 2;
        } else if ([ 8, 16, 19, 20 ].includes(tag)) o += 2;
        else if (tag === 15) o += 3;
        else if (tag === 5 || tag === 6) {
            o += 8;
            i++;
        } else o += 4;
    }
    const className = index => String(pool[pool[index]?.name] || "").replace(/\//g, ".");
    const flags = buf.readUInt16BE(o);
    const name = className(buf.readUInt16BE(o + 2));
    const parent = className(buf.readUInt16BE(o + 4));
    const interfaces = buf.readUInt16BE(o + 6);
    const implemented = Array.from({length: interfaces}, (_, i) => className(buf.readUInt16BE(o + 8 + i * 2)));
    o += 8 + interfaces * 2;
    const members = () => {
        const n = buf.readUInt16BE(o);
        o += 2;
        const list = [];
        for (let i = 0; i < n; i++) {
            const access = buf.readUInt16BE(o);
            const visibility = access & 1 ? "public" : access & 2 ? "private" : access & 4 ? "protected" : "";
            list.push([ pool[buf.readUInt16BE(o + 2)], pool[buf.readUInt16BE(o + 4)], `${visibility}${access & 8 ? " static" : ""}`.trim() ]);
            let attributes = buf.readUInt16BE(o + 6);
            o += 8;
            while (attributes--) o += 6 + buf.readUInt32BE(o + 2);
        }
        return list;
    };
    const fieldList = members();
    const methods = members();
    out.format = `Java class · Java ${major - 44}`;
    const columns = [ [ "Name", "Nome" ], [ "Signature", "Assinatura" ], [ "Access", "Acesso" ] ];
    out.tables.push(fields([ [ flags & 0x200 ? "Interface" : "Class", name ], [ "Extends", parent ], [ "Implements", implemented.join(", ") ] ]), table([ "Methods", "Métodos" ], columns, methods), table([ "Fields", "Campos" ], columns, fieldList));
}

function python(buf, out) {
    if (buf.length < 4 || buf[2] !== 0x0d || buf[3] !== 0x0a) return;
    const magic = buf.readUInt16LE(0);
    const ranges = [ [ 3390, "3.7" ], [ 3400, "3.8" ], [ 3420, "3.9" ], [ 3430, "3.10" ], [ 3450, "3.11" ], [ 3500, "3.12" ], [ 3550, "3.13" ], [ 3600, "3.14" ] ];
    const found = magic >= 20000 ? "2.x" : [ ...ranges ].reverse().find(r => magic >= r[0])?.[1] || "3.0-3.6";
    out.format = `Python bytecode · Python ${found}`;
}

// ---- Unix ar (.a, .lib, .deb) ----
function archive(buf, out) {
    const members = [];
    const symbols = [];
    let longNames = null;
    let first = true;
    for (let o = 8; o + 60 <= buf.length && members.length < MAX_ROWS;) {
        let name = buf.toString("latin1", o, o + 16).trimEnd();
        const size = parseInt(buf.toString("latin1", o + 48, o + 58), 10);
        if (!Number.isFinite(size) || size < 0) break;
        const data = buf.subarray(o + 60, o + 60 + size);
        if (name === "//") longNames = data;
        else if (name === "/") {
            if (first && data.length > 4) {
                const count = Math.min(data.readUInt32BE(0), MAX_ROWS);
                let p = 4 + data.readUInt32BE(0) * 4;
                for (let i = 0; i < count && p < data.length; i++) {
                    const s = cString(data, p);
                    symbols.push([ s ]);
                    p += Buffer.byteLength(s) + 1;
                }
            }
            first = false;
        } else {
            if (/^\/\d+$/.test(name) && longNames) name = longNames.toString("latin1", +name.slice(1)).split(/[\0\n]/)[0];
            members.push([ name.replace(/\/$/, ""), size ]);
        }
        o += 60 + size + (size & 1);
    }
    out.format = "ar archive";
    out.tables.push(table([ "Members", "Membros" ], [ [ "Name", "Nome" ], [ "Size", "Tamanho" ] ], members));
    if (symbols.length) out.tables.push(table([ "Symbols", "Símbolos" ], [ [ "Symbol", "Símbolo" ] ], symbols));
}

// ---- Windows Installer (.msi / .msp) ----
function msiName(name) {
    const set = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._";
    let out = "";
    for (const ch of name) {
        const c = ch.charCodeAt(0);
        if (c >= 0x3800 && c < 0x4800) out += set[(c - 0x3800) & 0x3f] + set[(c - 0x3800) >> 6];
        else if (c >= 0x4800 && c < 0x4840) out += set[c - 0x4800];
        else if (c !== 0x4840) out += ch;
    }
    return out;
}

function installer(buf, out) {
    const streams = readCompound(buf);
    if (!streams) return;
    const named = new Map(streams.map(s => [ msiName(s.name), s ]));
    const pool = named.get("_StringPool")?.data();
    const text = named.get("_StringData")?.data();
    if (pool && text) {
        const refs = pool.length >= 4 && pool.readUInt16LE(2) & 0x8000 ? 3 : 2;
        const strings = [ "" ];
        let at = 0;
        for (let o = 4; o + 4 <= pool.length; o += 4) {
            let length = pool.readUInt16LE(o);
            const uses = pool.readUInt16LE(o + 2);
            if (!length && uses) {
                o += 4;
                length = uses * 65536 + pool.readUInt16LE(o);
            }
            strings.push(text.toString("utf8", at, at + length));
            at += length;
        }
        const data = named.get("Property")?.data();
        if (data) {
            const count = data.length / (refs * 2);
            const read = i => strings[data.readUIntLE(i * refs, refs)] ?? "";
            out.tables.push(table([ "Properties", "Propriedades" ], [ [ "Property", "Propriedade" ], [ "Value", "Valor" ] ], Array.from({length: Math.floor(count)}, (_, i) => [ read(i), read(count + i) ])));
        }
    }
    out.tables.push(table([ "Streams", "Fluxos" ], [ [ "Name", "Nome" ] ], streams.map(s => [ msiName(s.name) ])));
}

// ---- Fonts ----
function sfnt(buf, out) {
    const count = buf.readUInt16BE(4);
    for (let i = 0; i < count; i++) {
        const o = 12 + i * 16;
        if (!starts(buf, "name", o)) continue;
        const base = buf.readUInt32BE(o + 8);
        const records = buf.readUInt16BE(base + 2);
        const storage = base + buf.readUInt16BE(base + 4);
        const labels = {1: "Family", 2: "Style", 4: "Full name", 5: "Version", 8: "Manufacturer", 9: "Designer", 0: "Copyright"};
        const found = new Map;
        for (let r = 0; r < records; r++) {
            const p = base + 6 + r * 12;
            const platform = buf.readUInt16BE(p);
            const id = buf.readUInt16BE(p + 6);
            if (!(id in labels) || found.has(id) && platform !== 3) continue;
            const at = storage + buf.readUInt16BE(p + 10);
            const raw = Buffer.from(buf.subarray(at, at + buf.readUInt16BE(p + 8)));
            found.set(id, platform === 3 || platform === 0 ? raw.swap16().toString("utf16le") : raw.toString("latin1"));
        }
        out.tables.push(fields([ ...found ].map(([id, value]) => [ labels[id], value ])));
    }
}

// ---- MIDI ----
function midi(buf, out) {
    const format = buf.readUInt16BE(8);
    const tracks = buf.readUInt16BE(10);
    const division = buf.readUInt16BE(12);
    let o = 8 + buf.readUInt32BE(4);
    let notes = 0;
    let longest = 0;
    let tempo = 500000;
    const rows = [];
    for (let t = 0; t < tracks && o + 8 <= buf.length; t++) {
        const end = Math.min(buf.length, o + 8 + buf.readUInt32BE(o + 4));
        let p = o + 8;
        let ticks = 0;
        let status = 0;
        let own = 0;
        let name = "";
        const variable = () => {
            let v = 0;
            let b;
            do {
                b = buf[p++];
                v = v * 128 + (b & 127);
            } while (b & 128 && p < end);
            return v;
        };
        while (p < end) {
            ticks += variable();
            if (buf[p] & 128) status = buf[p++];
            if (status === 0xff) {
                const kind = buf[p++];
                const length = variable();
                if (kind === 3) name = buf.toString("latin1", p, p + length);
                if (kind === 0x51 && length === 3) tempo = buf.readUIntBE(p, 3);
                p += length;
            } else if (status === 0xf0 || status === 0xf7) p += variable();
            else {
                if ((status & 0xf0) === 0x90 && buf[p + 1]) own++;
                p += (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 1 : 2;
            }
        }
        notes += own;
        longest = Math.max(longest, ticks);
        rows.push([ t + 1, name, own ]);
        o = end;
    }
    const seconds = division & 0x8000 ? 0 : longest / division * tempo / 1e6;
    out.format = `MIDI · format ${format}`;
    out.tables.push(fields([ [ "Tracks", tracks ], [ "Notes", notes ], [ "BPM", Math.round(6e7 / tempo) ], [ "Approx. duration (s)", seconds ? seconds.toFixed(1) : "" ] ]), table([ "Tracks", "Faixas" ], [ [ "#", "#" ], [ "Name", "Nome" ], [ "Notes", "Notas" ] ], rows));
}

// ---- BSON ----
function bson(buf, out) {
    let budget = 20000;
    const document = (at, isArray, depth) => {
        const end = at + buf.readInt32LE(at) - 1;
        if (end >= buf.length || end < at + 4 || depth > 32) throw new Error("Invalid BSON");
        const result = isArray ? [] : {};
        let o = at + 4;
        while (o < end && budget-- > 0) {
            const type = buf[o++];
            const key = cString(buf, o, 1024);
            o = buf.indexOf(0, o) + 1;
            let value;
            if (type === 1) (value = buf.readDoubleLE(o), o += 8);
            else if (type === 2 || type === 13) {
                const n = buf.readInt32LE(o);
                value = buf.toString("utf8", o + 4, o + 3 + n);
                o += 4 + n;
            } else if (type === 3 || type === 4) {
                value = document(o, type === 4, depth + 1);
                o += buf.readInt32LE(o);
            } else if (type === 5) {
                const n = buf.readInt32LE(o);
                value = `<${n} bytes>`;
                o += 5 + n;
            } else if (type === 7) (value = `ObjectId(${buf.toString("hex", o, o + 12)})`, o += 12);
            else if (type === 8) value = !!buf[o++];
            else if (type === 9) (value = new Date(Number(buf.readBigInt64LE(o))).toJSON(), o += 8);
            else if (type === 10 || type === 6) value = null;
            else if (type === 16) (value = buf.readInt32LE(o), o += 4);
            else if (type === 17 || type === 18) (value = String(buf.readBigInt64LE(o)), o += 8);
            else if (type === 19) (value = "<decimal128>", o += 16);
            else throw new Error("Unsupported BSON type");
            if (isArray) result.push(value); else result[key] = value;
        }
        return result;
    };
    const documents = [];
    for (let o = 0; o + 5 <= buf.length && documents.length < 200; o += buf.readInt32LE(o)) documents.push(document(o, false, 0));
    out.format = `BSON · ${documents.length} documents shown`;
    out.text = documents.map(d => JSON.stringify(d, null, 2)).join("\n").slice(0, 500000);
}

const printable = data => {
    const sample = data.subarray(0, 4000);
    return sample.length && !sample.includes(0) ? data.toString("utf8", 0, 200000) : "";
};

function other(ext, buf, out) {
    if (starts(buf, "b0VIM")) {
        out.format = `Vim swap file · ${cString(buf, 2, 10)}`;
        out.tables.push(fields([ [ "User", cString(buf, 28, 40) ], [ "Host", cString(buf, 68, 40) ], [ "Edited file", cString(buf, 108, 900) ] ]));
    } else if (starts(buf, "REDIS")) out.format = `Redis snapshot · RDB version ${Number(buf.toString("latin1", 5, 9))}`;
    else if (starts(buf, "MDMP")) {
        out.format = "Windows minidump";
        out.tables.push(fields([ [ "Streams", buf.readUInt32LE(8) ], [ "Created", new Date(buf.readUInt32LE(20) * 1000).toISOString() ] ]));
    } else if (starts(buf, "Standard Jet DB", 4)) out.format = "Microsoft Access database (Jet)";
    else if (starts(buf, "Standard ACE DB", 4)) out.format = "Microsoft Access database (ACE)";
    else if (starts(buf, "Microsoft C/C++ MSF 7.00")) {
        out.format = "Program database (PDB 7.0)";
        out.tables.push(fields([ [ "Block size", buf.readUInt32LE(32) ], [ "Blocks", buf.readUInt32LE(40) ] ]));
    } else if (starts(buf, "BSJB")) out.format = "Portable PDB (.NET)";
    else if (starts(buf, "\0asm")) out.format = `WebAssembly · version ${buf.readUInt32LE(4)}`;
    else if (starts(buf, "gpch")) out.format = "GCC precompiled header";
    else if (starts(buf, "vhdxfile")) out.format = "Virtual hard disk (VHDX)";
    else if (buf.length > 512 && starts(buf, "conectix", buf.length - 512)) {
        out.format = "Virtual hard disk (VHD)";
        out.tables.push(fields([ [ "Virtual size (bytes)", String(buf.readBigUInt64BE(buf.length - 512 + 48)) ] ]));
    } else if (buf.length > 512 && starts(buf, "koly", buf.length - 512)) out.format = "macOS disk image (UDIF)";
    else if (starts(buf, "xar!")) out.format = "macOS installer package (xar)";
    else if (starts(buf, "\xed\xab\xee\xdb")) {
        out.format = "RPM package";
        out.tables.push(fields([ [ "Name", cString(buf, 10, 66) ], [ "Format", `${buf[4]}.${buf[5]}` ] ]));
    } else if (ext === "ldb" && buf.length && buf.length % 64 === 0 && buf.length <= 16384) {
        const rows = [];
        for (let o = 0; o < buf.length; o += 64) rows.push([ cString(buf, o, 32), cString(buf, o + 32, 32) ]);
        out.tables.push(table([ "Users", "Usuários" ], [ [ "Computer", "Computador" ], [ "User", "Usuário" ] ], rows));
    } else if (starts(buf, "ID3")) out.format = "MP3 audio";
    else if (starts(buf, "RIFF") && starts(buf, "AVI ", 8)) {
        out.format = "AVI video";
        const header = buf.subarray(0, 4096).indexOf("avih");
        if (header >= 0) out.tables.push(fields([ [ "Width", buf.readUInt32LE(header + 40) ], [ "Height", buf.readUInt32LE(header + 44) ], [ "Duration (s)", (buf.readUInt32LE(header + 8) * buf.readUInt32LE(header + 24) / 1e6).toFixed(1) ] ]));
    } else if (starts(buf, "FLV")) out.format = "Flash video";
    else if (starts(buf, "\x30\x26\xb2\x75")) out.format = "Windows Media (ASF)";
}

function gzipLike(ext, buf, out) {
    const limit = {maxOutputLength: 8 * 1024 * 1024};
    let data = null;
    if (buf[0] === 0x1f && buf[1] === 0x8b) data = zlib.gunzipSync(buf, limit);
    else if (ext === "zst" && zlib.zstdDecompressSync) data = zlib.zstdDecompressSync(buf, limit);
    if (data) out.text = printable(data);
}

function decode(file, buf) {
    const ext = path.extname(file).slice(1).toLowerCase();
    const out = {format: KNOWN[ext] || "", tables: [], text: ""};
    const attempt = fn => {
        try {
            fn();
        } catch {
            // Damaged or unexpected content: the summary, strings and hex tabs still work.
        }
    };
    if (buf.length >= 8) {
        const magic = buf.readUInt32BE(0);
        attempt(() => {
            if (starts(buf, "\x7fELF")) elf(buf, out);
            else if (magic === 0xcafebabe && buf.readUInt32BE(4) < 40) {
                macho(buf, out, buf.readUInt32BE(16));
                out.format = `Universal binary · ${out.format}`;
            } else if (magic === 0xcafebabe) javaClass(buf, out);
            else if (magic === 0xcefaedfe || magic === 0xcffaedfe) macho(buf, out);
            else if (starts(buf, "!<arch>\n")) archive(buf, out);
            else if (magic === 0xd0cf11e0 && (ext === "msi" || ext === "msp")) installer(buf, out);
            else if (magic === 0x00010000 || starts(buf, "OTTO")) sfnt(buf, out);
            else if (starts(buf, "MThd")) midi(buf, out);
            else if (ext === "bson") bson(buf, out);
            else if (ext === "pyc" || ext === "pyo") python(buf, out);
            else other(ext, buf, out);
        });
        attempt(() => gzipLike(ext, buf, out));
    }
    return out;
}

// ---- Archive listing through the system's libarchive tool (listing only, nothing is extracted) ----
const LISTABLE = new Set("tar gz tgz bz2 tbz2 xz txz zst lz lzma 7z rar cab msu iso rpm pkg".split(" "));

function listArchive(file) {
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!LISTABLE.has(ext)) return Promise.resolve(null);
    const tool = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    return new Promise(resolve => {
        execFile(tool, [ "-tvf", path.resolve(file) ], {timeout: 30000, maxBuffer: 32 * 1024 * 1024, windowsHide: true}, (error, stdout) => {
            const lines = String(stdout || "").split(/\r?\n/).filter(Boolean);
            resolve(lines.length ? lines.slice(0, 20000) : error ? null : []);
        });
    });
}

module.exports = {decode, listArchive, KNOWN};
