"use strict";

// Pixel decoders for image formats Chromium cannot show. Each returns RGBA pixels, or the
// image already embedded in the file (PNG / JPEG) as a data URL.
const zlib = require("node:zlib");

const MAX_PIXELS = 40e6;
const MAX_SIDE = 2560;

function canvas(width, height) {
    if (!(width > 0 && height > 0) || width * height > MAX_PIXELS) throw new Error("Image too large");
    return {width, height, data: new Uint8Array(width * height * 4).fill(255)};
}

function shrink(image) {
    const step = Math.ceil(Math.max(image.width, image.height) / MAX_SIDE);
    if (step <= 1) return {...image, originalWidth: image.width, originalHeight: image.height};
    const out = canvas(Math.floor(image.width / step), Math.floor(image.height / step));
    // Average each block of pixels; picking one pixel per block would look jagged.
    for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
        const sum = [ 0, 0, 0, 0 ];
        for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
            const from = ((y * step + dy) * image.width + x * step + dx) * 4;
            for (let c = 0; c < 4; c++) sum[c] += image.data[from + c];
        }
        out.data.set(sum.map(v => Math.round(v / (step * step))), (y * out.width + x) * 4);
    }
    return {...out, originalWidth: image.width, originalHeight: image.height};
}

function tga(buf) {
    const mapType = buf[1];
    const type = buf[2];
    const mapLength = buf.readUInt16LE(5);
    const mapDepth = buf[7];
    const width = buf.readUInt16LE(12);
    const height = buf.readUInt16LE(14);
    const depth = buf[16];
    const topDown = buf[17] & 0x20;
    if (![ 1, 2, 3, 9, 10, 11 ].includes(type) || ![ 8, 15, 16, 24, 32 ].includes(depth)) return null;
    const image = canvas(width, height);
    let o = 18 + buf[0];
    const bytes = depth + 7 >> 3;
    const mapStart = o;
    const mapBytes = mapDepth + 7 >> 3;
    if (mapType) o += mapLength * mapBytes;
    const color = (at, size) => {
        if (size >= 3) return [ buf[at + 2], buf[at + 1], buf[at], size === 4 ? buf[at + 3] : 255 ];
        const v = buf.readUInt16LE(at);
        return [ (v >> 10 & 31) * 255 / 31, (v >> 5 & 31) * 255 / 31, (v & 31) * 255 / 31, 255 ];
    };
    const pixel = at => {
        if ((type & 3) === 1) return color(mapStart + buf[at] * mapBytes, mapBytes);
        if ((type & 3) === 3) return [ buf[at], buf[at], buf[at], 255 ];
        return color(at, bytes);
    };
    let i = 0;
    const put = p => {
        const y = Math.floor(i / width);
        image.data.set(p, ((topDown ? y : height - 1 - y) * width + i % width) * 4);
        i++;
    };
    const total = width * height;
    while (i < total && o < buf.length) {
        if (type < 9) {
            put(pixel(o));
            o += bytes;
            continue;
        }
        const header = buf[o++];
        const count = (header & 127) + 1;
        if (header & 128) {
            const p = pixel(o);
            o += bytes;
            for (let n = 0; n < count && i < total; n++) put(p);
        } else for (let n = 0; n < count && i < total; n++, o += bytes) put(pixel(o));
    }
    return image;
}

// Photoshop stores a flattened copy of the document after the layer data.
function psd(buf) {
    if (buf.toString("latin1", 0, 4) !== "8BPS" || buf.readUInt16BE(4) !== 1) return null;
    const channels = buf.readUInt16BE(12);
    const height = buf.readUInt32BE(14);
    const width = buf.readUInt32BE(18);
    const depth = buf.readUInt16BE(22);
    const mode = buf.readUInt16BE(24);
    if (![ 8, 16 ].includes(depth) || ![ 1, 3, 4 ].includes(mode)) return null;
    let o = 26;
    for (let i = 0; i < 3; i++) o += 4 + buf.readUInt32BE(o);
    const compression = buf.readUInt16BE(o);
    o += 2;
    const image = canvas(width, height);
    const row = width * (depth / 8);
    const planes = [];
    if (compression === 0) for (let c = 0; c < channels; c++) planes.push(buf.subarray(o + c * row * height, o + (c + 1) * row * height));
    else if (compression === 1) {
        const lengths = o;
        o += channels * height * 2;
        for (let c = 0; c < channels; c++) {
            const plane = Buffer.alloc(row * height);
            for (let y = 0; y < height; y++) {
                const end = o + buf.readUInt16BE(lengths + (c * height + y) * 2);
                let at = y * row;
                while (o < end) {
                    const n = buf.readInt8(o++);
                    if (n >= 0) {
                        buf.copy(plane, at, o, o + n + 1);
                        at += n + 1;
                        o += n + 1;
                    } else if (n !== -128) {
                        plane.fill(buf[o++], at, at + 1 - n);
                        at += 1 - n;
                    }
                }
                o = end;
            }
            planes.push(plane);
        }
    } else return null;
    const step = depth / 8;
    for (let i = 0; i < width * height; i++) {
        const v = c => planes[c]?.[i * step] ?? 255;
        let rgba;
        if (mode === 1) rgba = [ v(0), v(0), v(0), channels > 1 ? v(1) : 255 ];
        else if (mode === 3) rgba = [ v(0), v(1), v(2), channels > 3 ? v(3) : 255 ];
        else rgba = [ v(0) * v(3) / 255, v(1) * v(3) / 255, v(2) * v(3) / 255, 255 ];
        image.data.set(rgba, i * 4);
    }
    return image;
}

function hdr(buf) {
    if (buf.toString("latin1", 0, 2) !== "#?") return null;
    const header = buf.toString("latin1", 0, 4096);
    const size = header.match(/\n\n-Y (\d+) \+X (\d+)\n/);
    if (!size) return null;
    const height = +size[1];
    const width = +size[2];
    const image = canvas(width, height);
    let o = size.index + size[0].length;
    const line = Buffer.alloc(width * 4);
    for (let y = 0; y < height; y++) {
        if (buf[o] === 2 && buf[o + 1] === 2 && !(buf[o + 2] & 128)) {
            o += 4;
            for (let c = 0; c < 4; c++) for (let x = 0; x < width;) {
                let n = buf[o++];
                if (!n && o >= buf.length) return image;
                const run = n > 128;
                if (run) n -= 128;
                if (!n) throw new Error("Bad run");
                for (let i = 0; i < n && x < width; i++, x++) line[x * 4 + c] = run ? buf[o] : buf[o++];
                if (run) o++;
            }
        } else {
            buf.copy(line, 0, o, o + width * 4);
            o += width * 4;
        }
        for (let x = 0; x < width; x++) {
            const scale = line[x * 4 + 3] ? 2 ** (line[x * 4 + 3] - 136) : 0;
            for (let c = 0; c < 3; c++) {
                const value = line[x * 4 + c] * scale;
                image.data[(y * width + x) * 4 + c] = Math.pow(value / (1 + value), 1 / 2.2) * 255;
            }
        }
    }
    return image;
}

function dds(buf) {
    if (buf.toString("latin1", 0, 4) !== "DDS ") return null;
    const height = buf.readUInt32LE(12);
    const width = buf.readUInt32LE(16);
    const flags = buf.readUInt32LE(80);
    const code = buf.toString("latin1", 84, 88);
    const image = canvas(width, height);
    let o = 128;
    if (flags & 4) {
        if (![ "DXT1", "DXT3", "DXT5" ].includes(code)) return null;
        const rgb = v => [ (v >> 11) * 255 / 31, (v >> 5 & 63) * 255 / 63, (v & 31) * 255 / 31, 255 ];
        const mix = (a, b, x, y) => a.map((v, i) => i === 3 ? 255 : (v * x + b[i] * y) / (x + y));
        for (let by = 0; by < height; by += 4) for (let bx = 0; bx < width; bx += 4) {
            let alpha = null;
            if (code === "DXT3") {
                const bits = buf.readBigUInt64LE(o);
                alpha = i => Number(bits >> BigInt(i * 4) & 15n) * 17;
                o += 8;
            } else if (code === "DXT5") {
                const a0 = buf[o];
                const a1 = buf[o + 1];
                const bits = buf.readBigUInt64LE(o) >> 16n;
                alpha = i => {
                    const k = Number(bits >> BigInt(i * 3) & 7n);
                    if (k < 2) return k ? a1 : a0;
                    if (a0 > a1) return ((8 - k) * a0 + (k - 1) * a1) / 7;
                    return k === 6 ? 0 : k === 7 ? 255 : ((6 - k) * a0 + (k - 1) * a1) / 5;
                };
                o += 8;
            }
            const first = buf.readUInt16LE(o);
            const second = buf.readUInt16LE(o + 2);
            const c0 = rgb(first);
            const c1 = rgb(second);
            const four = code !== "DXT1" || first > second;
            const palette = [ c0, c1, four ? mix(c0, c1, 2, 1) : mix(c0, c1, 1, 1), four ? mix(c0, c1, 1, 2) : [ 0, 0, 0, 0 ] ];
            const bits = buf.readUInt32LE(o + 4);
            o += 8;
            for (let i = 0; i < 16; i++) {
                const x = bx + i % 4;
                const y = by + (i >> 2);
                if (x >= width || y >= height) continue;
                const p = palette[bits >>> i * 2 & 3];
                image.data.set([ p[0], p[1], p[2], alpha ? alpha(i) : p[3] ], (y * width + x) * 4);
            }
        }
        return image;
    }
    const bytes = buf.readUInt32LE(88) / 8;
    if (bytes !== 3 && bytes !== 4) return null;
    const masks = [ 92, 96, 100, 104 ].map(at => buf.readUInt32LE(at));
    const channel = (v, mask, fallback) => {
        if (!mask) return fallback;
        const shift = 31 - Math.clz32(mask & -mask);
        return ((v & mask) >>> shift) * 255 / (mask >>> shift);
    };
    for (let i = 0; i < width * height; i++, o += bytes) {
        const v = buf.readUIntLE(o, bytes);
        image.data.set([ channel(v, masks[0], 0), channel(v, masks[1], 0), channel(v, masks[2], 0), flags & 1 ? channel(v, masks[3], 255) : 255 ], i * 4);
    }
    return image;
}

// OpenEXR scanline images, uncompressed or ZIP compressed.
function exr(buf) {
    if (buf.length < 8 || buf.readUInt32LE(0) !== 20000630 || buf[5] & 0x1a) return null;
    let o = 8;
    const text = () => {
        const end = buf.indexOf(0, o);
        const s = buf.toString("latin1", o, end);
        o = end + 1;
        return s;
    };
    const attributes = {};
    while (buf[o]) {
        const name = text();
        text();
        const size = buf.readUInt32LE(o);
        attributes[name] = buf.subarray(o + 4, o + 4 + size);
        o += 4 + size;
    }
    o++;
    const channels = [];
    const list = attributes.channels;
    for (let p = 0; list[p];) {
        const end = list.indexOf(0, p);
        channels.push({name: list.toString("latin1", p, end), type: list.readUInt32LE(end + 1)});
        p = end + 17;
    }
    const compression = attributes.compression[0];
    if (![ 0, 2, 3 ].includes(compression)) return null;
    const box = attributes.dataWindow;
    const width = box.readInt32LE(8) - box.readInt32LE(0) + 1;
    const height = box.readInt32LE(12) - box.readInt32LE(4) + 1;
    const image = canvas(width, height);
    const perBlock = compression === 3 ? 16 : 1;
    const rowBytes = channels.reduce((n, c) => n + width * (c.type === 1 ? 2 : 4), 0);
    const half = h => {
        const e = h >> 10 & 31;
        const m = h & 1023;
        const v = e === 0 ? m * 2 ** -24 : e === 31 ? 0 : (1 + m / 1024) * 2 ** (e - 15);
        return h & 0x8000 ? -v : v;
    };
    const tone = v => Math.pow(Math.max(0, v) / (1 + Math.max(0, v)), 1 / 2.2) * 255;
    const blocks = Math.ceil(height / perBlock);
    for (let b = 0; b < blocks; b++) {
        const at = Number(buf.readBigUInt64LE(o + b * 8));
        const y0 = buf.readInt32LE(at) - box.readInt32LE(4);
        const size = buf.readUInt32LE(at + 4);
        const lines = Math.min(perBlock, height - y0);
        let data = buf.subarray(at + 8, at + 8 + size);
        if (compression && size < rowBytes * lines) {
            const packed = zlib.inflateSync(data, {maxOutputLength: rowBytes * lines});
            for (let i = 1; i < packed.length; i++) packed[i] = packed[i - 1] + packed[i] - 128;
            data = Buffer.alloc(packed.length);
            const middle = packed.length + 1 >> 1;
            for (let i = 0; i < packed.length; i++) data[i] = packed[(i & 1 ? middle : 0) + (i >> 1)];
        }
        let p = 0;
        for (let line = 0; line < lines; line++) for (const c of channels) {
            const index = {R: 0, G: 1, B: 2, A: 3, Y: 4}[c.name];
            for (let x = 0; x < width; x++) {
                const value = c.type === 1 ? half(data.readUInt16LE(p)) : c.type === 2 ? data.readFloatLE(p) : data.readUInt32LE(p);
                p += c.type === 1 ? 2 : 4;
                if (index === undefined) continue;
                const target = ((y0 + line) * width + x) * 4;
                if (index === 4) image.data.fill(tone(value), target, target + 3);
                else image.data[target + index] = index === 3 ? value * 255 : tone(value);
            }
        }
    }
    return image;
}

const dataUrl = (type, data) => `data:image/${type};base64,${data.toString("base64")}`;

function icns(buf) {
    if (buf.toString("latin1", 0, 4) !== "icns") return null;
    let best = null;
    for (let o = 8; o + 8 <= buf.length;) {
        const size = buf.readUInt32BE(o + 4);
        if (size < 8) break;
        const data = buf.subarray(o + 8, o + size);
        if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47 && (!best || data.length > best.length)) best = data;
        o += size;
    }
    return best ? {url: dataUrl("png", best)} : null;
}

// Largest JPEG stored inside the file: camera raw previews and HEIF sidecars.
function embeddedJpeg(buf) {
    let best = null;
    const marker = Buffer.from([ 0xff, 0xd8, 0xff ]);
    for (let at = buf.indexOf(marker), tries = 0; at >= 0 && tries < 200; at = buf.indexOf(marker, at + 3), tries++) {
        let o = at + 2;
        while (o + 9 < buf.length && buf[o] === 0xff) {
            const kind = buf[o + 1];
            if (kind >= 0xc0 && kind <= 0xc2) {
                const area = buf.readUInt16BE(o + 5) * buf.readUInt16BE(o + 7);
                if (!best || area > best.area) best = {at, area, scan: o};
                break;
            }
            o += 2 + buf.readUInt16BE(o + 2);
        }
    }
    if (!best) return null;
    const end = buf.indexOf(Buffer.from([ 0xff, 0xd9 ]), best.scan);
    return {url: dataUrl("jpeg", buf.subarray(best.at, end < 0 ? buf.length : end + 2))};
}

const DECODERS = {tga, psd, hdr, dds, exr, icns};
const EMBEDDED = new Set("raw cr2 cr3 nef arw dng orf rw2 heic heif psd tif tiff".split(" "));

// Real dimensions of a TIFF, from the width and height tags of its first directory.
function tiffSize(buf) {
    const le = buf.toString("latin1", 0, 2) === "II";
    if (!le && buf.toString("latin1", 0, 2) !== "MM") return null;
    const u16 = o => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
    const u32 = o => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
    if (u16(2) !== 42) return null;
    const size = {};
    const start = u32(4);
    for (let i = 0; i < u16(start); i++) {
        const o = start + 2 + i * 12;
        const value = u16(o + 2) === 3 ? u16(o + 8) : u32(o + 8);
        if (u16(o) === 256) size.width = value;
        if (u16(o) === 257) size.height = value;
    }
    return size.width && size.height ? size : null;
}

function picture(extension, buf) {
    try {
        const decoded = DECODERS[extension]?.(buf);
        if (decoded) return decoded.url ? decoded : shrink(decoded);
    } catch {
        // Fall through to an embedded preview or the system thumbnail.
    }
    return EMBEDDED.has(extension) ? embeddedJpeg(buf) : null;
}

module.exports = {picture, tiffSize};
