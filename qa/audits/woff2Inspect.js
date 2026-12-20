const fs = require("fs");
const zlib = require("zlib");

// W3C WOFF2 Table 5: Known Table Tags (index 0..62)
const KNOWN_TAGS = [
    "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm",
    "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern",
    "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC",
    "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
    "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty",
    "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat",
    "Gloc", "Feat", "Sill",
];

function readUIntBase128(buf, off, limit) {
    let accum = 0;
    for (let i = 0; i < 5; i++) {
        if (off >= limit) return { ok: false, value: 0, off };
        const byte = buf[off++];
        if (i === 0 && byte === 0x80) return { ok: false, value: 0, off };
        if (accum & 0xfe000000) return { ok: false, value: 0, off };
        accum = (accum << 7) | (byte & 0x7f);
        if ((byte & 0x80) === 0) return { ok: true, value: accum >>> 0, off };
    }
    return { ok: false, value: 0, off };
}

/**
 * Inspects a WOFF2 buffer header and table directory.
 * Fast enough to validate all 76,000+ previews in seconds without external deps.
 */
function inspectWoff2Buffer(buf, { totalSize = null, checkBrotli = false } = {}) {
    const size = totalSize !== null ? totalSize : buf.length;
    const res = {
        ok: true,
        size,
        magic: "",
        numTables: 0,
        totalCompressedSize: 0,
        hasCmap: false,
        hasGlyf: false,
        hasCff: false,
        hasFvar: false,
        glyfOrigLen: -1,
        glyfXformLen: -1,
        brotliOk: null,
        error: null,
    };

    if (size === 0) {
        return { ...res, ok: false, error: "empty-file" };
    }
    if (buf.length < 48) {
        return { ...res, ok: false, error: "truncated-header" };
    }
    const magic = buf.toString("ascii", 0, 4);
    res.magic = magic;
    if (magic !== "wOF2") {
        return { ...res, ok: false, error: `bad-magic:${magic}` };
    }

    const numTables = buf.readUInt16BE(12);
    const totalCompressedSize = buf.readUInt32BE(20);
    res.numTables = numTables;
    res.totalCompressedSize = totalCompressedSize;

    if (numTables === 0 || numTables > 256) {
        return { ...res, ok: false, error: `bad-num-tables:${numTables}` };
    }

    let off = 48;
    const limit = buf.length;
    for (let i = 0; i < numTables; i++) {
        if (off >= limit) {
            return { ...res, ok: false, error: "truncated-directory" };
        }
        const flags = buf[off++];
        const tagIdx = flags & 0x3f;
        const xformVer = (flags >> 6) & 0x03;
        let tag = "";
        if (tagIdx === 63) {
            if (off + 4 > limit) return { ...res, ok: false, error: "truncated-custom-tag" };
            tag = buf.toString("ascii", off, off + 4);
            off += 4;
        } else {
            tag = KNOWN_TAGS[tagIdx] || "";
        }

        const orig = readUIntBase128(buf, off, limit);
        if (!orig.ok) return { ...res, ok: false, error: "bad-orig-length" };
        off = orig.off;

        let xformLen = -1;
        const hasXform = (tag === "glyf" || tag === "loca") ? (xformVer !== 3) : (xformVer !== 0);
        if (hasXform) {
            const xf = readUIntBase128(buf, off, limit);
            if (!xf.ok) return { ...res, ok: false, error: "bad-xform-length" };
            off = xf.off;
            xformLen = xf.value;
        }

        if (tag === "cmap") res.hasCmap = true;
        else if (tag === "fvar") res.hasFvar = true;
        else if (tag === "CFF " || tag === "CFF2") res.hasCff = true;
        else if (tag === "glyf") {
            res.hasGlyf = true;
            res.glyfOrigLen = orig.value;
            res.glyfXformLen = xformLen;
        }
    }

    if (!res.hasCmap) {
        return { ...res, ok: false, error: "missing-cmap" };
    }
    if (res.hasGlyf && !res.hasCff && (res.glyfOrigLen <= 1 || res.glyfXformLen === 0)) {
        return { ...res, ok: false, error: "zero-length-glyf" };
    }

    if (checkBrotli) {
        if (off + totalCompressedSize > buf.length) {
            return { ...res, ok: false, brotliOk: false, error: "truncated-compressed-data" };
        }
        try {
            zlib.brotliDecompressSync(buf.subarray(off, off + totalCompressedSize));
            res.brotliOk = true;
        } catch {
            return { ...res, ok: false, brotliOk: false, error: "brotli-decode-error" };
        }
    }

    return res;
}

function inspectWoff2File(filePath, { checkBrotli = false, headerOnlyBytes = 1024 } = {}) {
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch (e) {
        return { ok: false, size: -1, error: `stat-error:${e.code || e.message}` };
    }
    if (stat.size === 0) {
        return { ok: false, size: 0, error: "empty-file" };
    }
    if (checkBrotli) {
        try {
            const buf = fs.readFileSync(filePath);
            return inspectWoff2Buffer(buf, { totalSize: stat.size, checkBrotli: true });
        } catch (e) {
            return { ok: false, size: stat.size, error: `read-error:${e.code || e.message}` };
        }
    }
    let fd = -1;
    try {
        fd = fs.openSync(filePath, "r");
        const toRead = Math.min(stat.size, headerOnlyBytes);
        const buf = Buffer.allocUnsafe(toRead);
        const read = fs.readSync(fd, buf, 0, toRead, 0);
        return inspectWoff2Buffer(buf.subarray(0, read), { totalSize: stat.size, checkBrotli: false });
    } catch (e) {
        return { ok: false, size: stat.size, error: `read-error:${e.code || e.message}` };
    } finally {
        if (fd >= 0) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

module.exports = { inspectWoff2Buffer, inspectWoff2File };
