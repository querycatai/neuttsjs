const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { NeuttsError } = require('./errors');
const MODEL_MANIFEST = require('./models.json');

const DEFAULT_REPO = 'neuphonic/neutts-mini-1';
const DEFAULT_REVISION = '0d00c58515ae2063ef41a9781a64005a0bab6ed0';
const BACKBONE_FILE = 'neutts-backbone-q8_0.gguf';
const DECODER_FILE = 'neutts-decoder-q8_0.gguf';
const ENCODER_FILE = 'neutts-voice-encoder-q8_0.gguf';

function manifestEntry(relativePath) {
    for (const group of Object.values(MODEL_MANIFEST.groups)) {
        for (const entry of group) {
            if (entry.path === relativePath)
                return entry;
        }
    }
    return null;
}

function isDefaultManifest(repo, revision) {
    return repo === DEFAULT_REPO && revision === DEFAULT_REVISION;
}

function sha256FileSync(file) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        for (; ;) {
            const count = fs.readSync(fd, buffer, 0, buffer.length, null);
            if (count <= 0)
                break;
            hash.update(buffer.subarray(0, count));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

function checkFileSync(file, expected) {
    let stat;
    try {
        stat = fs.statSync(file);
    } catch (e) {
        return { ok: false, missing: true, actual: null, expected };
    }
    if (!stat.isFile())
        return { ok: false, missing: true, actual: null, expected };
    const actual = { size: stat.size };
    if (expected && expected.size !== undefined && expected.size !== null && stat.size !== expected.size)
        return { ok: false, actual, expected };
    if (expected && expected.sha256) {
        actual.sha256 = sha256FileSync(file);
        if (actual.sha256 !== expected.sha256)
            return { ok: false, actual, expected };
    }
    return { ok: true, actual, expected };
}

function integrityError(file, expected, actual) {
    const parts = [];
    if (expected && expected.size !== undefined)
        parts.push('size expected ' + expected.size + ', got ' + (actual && actual.size !== undefined ? actual.size : 'unknown'));
    if (expected && expected.sha256)
        parts.push('sha256 expected ' + expected.sha256 + ', got ' + (actual && actual.sha256 ? actual.sha256 : 'unknown'));
    return new NeuttsError('integrity check failed for ' + file + (parts.length ? ': ' + parts.join('; ') : ''), {
        code: 'ERR_NEUTTS_INTEGRITY'
    });
}

function isFile(p) {
    try {
        return fs.statSync(p).isFile();
    } catch (e) {
        return false;
    }
}

function isDirectory(p) {
    try {
        return fs.statSync(p).isDirectory();
    } catch (e) {
        return false;
    }
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function cacheRoot(options) {
    options = options || {};
    if (options.cacheDir)
        return options.cacheDir;
    if (process.env.NEUTTS_CACHE_DIR)
        return process.env.NEUTTS_CACHE_DIR;
    if (process.env.XDG_CACHE_HOME)
        return path.join(process.env.XDG_CACHE_HOME, 'neuttsjs');
    if (process.platform === 'win32' && process.env.LOCALAPPDATA)
        return path.join(process.env.LOCALAPPDATA, 'neuttsjs', 'cache');
    return path.join(os.homedir(), '.cache', 'neuttsjs');
}

function isOffline(options) {
    options = options || {};
    return options.offline === true || process.env.NEUTTS_OFFLINE === '1';
}

function hfToken(options) {
    options = options || {};
    return options.hfToken || process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN;
}

function missingFile(file, detail) {
    return new NeuttsError(
        (detail || 'missing model file') + ': ' + file,
        { code: 'ERR_NEUTTS_NOT_FOUND' }
    );
}

async function fetchWithAuth(url, options, action) {
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl)
        throw new NeuttsError('fetch is not available in this runtime', {
            code: 'ERR_NEUTTS_INTERNAL'
        });
    const headers = {};
    const token = hfToken(options);
    if (token)
        headers.Authorization = 'Bearer ' + token;
    let response;
    try {
        response = await fetchImpl(url, { headers });
    } catch (err) {
        throw new NeuttsError('failed to ' + action + ' ' + url + ': ' + (err && err.message || err), {
            code: 'ERR_NEUTTS_HTTP_ERROR',
            cause: err
        });
    }
    const status = response.status !== undefined ? response.status : response.statusCode;
    if (status === 401 || status === 403) {
        throw new NeuttsError(
            'Hugging Face denied access to ' + url + ' (HTTP ' + status + '). ' +
            'Accept the model terms on Hugging Face and set HF_TOKEN with read access.',
            { code: 'ERR_NEUTTS_AUTH_REQUIRED' }
        );
    }
    if (status !== 200) {
        throw new NeuttsError('failed to ' + action + ' ' + url + ': HTTP ' + status, {
            code: 'ERR_NEUTTS_HTTP_ERROR'
        });
    }
    return response;
}

async function downloadFile(url, target, options, expected) {
    options = options || {};
    const response = await fetchWithAuth(url, options, 'download');
    let data;
    if (response.arrayBuffer) {
        data = new Uint8Array(await response.arrayBuffer());
    } else {
        data = response.data;
    }
    if (expected) {
        const size = data.byteLength !== undefined ? data.byteLength : data.length;
        const actual = { size };
        if (expected.size !== undefined && expected.size !== null && size !== expected.size)
            throw integrityError(target, expected, actual);
        if (expected.sha256) {
            actual.sha256 = crypto.createHash('sha256').update(data).digest('hex');
            if (actual.sha256 !== expected.sha256)
                throw integrityError(target, expected, actual);
        }
    }
    ensureDir(path.dirname(target));
    const part = target + '.part';
    try {
        fs.writeFileSync(part, data);
        fs.renameSync(part, target);
    } catch (err) {
        try { fs.unlinkSync(part); } catch (e) { }
        throw err;
    }
    return target;
}

function pinnedRevision(repo, revision) {
    if (revision)
        return revision;
    return repo === DEFAULT_REPO ? DEFAULT_REVISION : 'main';
}

function repoCacheDir(repo, revision, options) {
    return path.join(cacheRoot(options), ...repo.split('/'), revision);
}

async function ensureRepoFile(repo, revision, file, options, expected) {
    const dir = repoCacheDir(repo, revision, options);
    const target = path.join(dir, file);
    if (isFile(target)) {
        if (!expected || options.verify === false)
            return target;
        const check = checkFileSync(target, expected);
        if (check.ok)
            return target;
        if (isOffline(options))
            throw integrityError(target, expected, check.actual);
        try { fs.unlinkSync(target); } catch (e) { }
    }
    if (isOffline(options))
        throw missingFile(target, 'model file is not cached and offline mode is enabled');
    const url = 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + file;
    await downloadFile(url, target, options, expected);
    return target;
}

function normalizeModelDirOptions(options) {
    const dir = options.modelDir;
    if (!dir)
        return null;
    const backbone = options.backbonePath || path.join(dir, BACKBONE_FILE);
    const decoder = options.decoderPath || path.join(dir, DECODER_FILE);
    const encoder = options.encoderPath || path.join(dir, ENCODER_FILE);
    return {
        backbonePath: backbone,
        decoderPath: decoder,
        encoderPath: encoder,
        modelDir: dir,
        repo: null,
        revision: null
    };
}

function resolveLocalModelFiles(options) {
    options = options || {};
    let resolved = null;

    if (options.backbonePath || options.decoderPath) {
        const baseDir = options.backbonePath
            ? path.dirname(options.backbonePath)
            : path.dirname(options.decoderPath);
        const backbone = options.backbonePath || path.join(baseDir, BACKBONE_FILE);
        const decoder = options.decoderPath || path.join(baseDir, DECODER_FILE);
        const encoder = options.encoderPath || path.join(path.dirname(backbone), ENCODER_FILE);
        resolved = {
            backbonePath: backbone,
            decoderPath: decoder,
            encoderPath: encoder,
            modelDir: baseDir,
            repo: null,
            revision: null
        };
    } else if (options.modelDir) {
        if (!isDirectory(options.modelDir))
            throw missingFile(options.modelDir, 'model directory not found');
        resolved = normalizeModelDirOptions(options);
    } else if (options.backboneRepo && isDirectory(options.backboneRepo)) {
        resolved = normalizeModelDirOptions(Object.assign({}, options, {
            modelDir: options.backboneRepo
        }));
    } else {
        const repo = options.backboneRepo || DEFAULT_REPO;
        const revision = pinnedRevision(repo, options.revision);
        const dir = repoCacheDir(repo, revision, options);
        const backbone = path.join(dir, BACKBONE_FILE);
        const decoder = path.join(dir, DECODER_FILE);
        if (!isFile(backbone) || !isFile(decoder))
            return null;
        resolved = {
            backbonePath: backbone,
            decoderPath: decoder,
            encoderPath: options.encoderPath || path.join(dir, ENCODER_FILE),
            modelDir: dir,
            repo,
            revision
        };
    }

    if (!isFile(resolved.backbonePath))
        throw missingFile(resolved.backbonePath, 'missing backbone model');
    if (!isFile(resolved.decoderPath))
        throw missingFile(resolved.decoderPath, 'missing decoder model');
    return resolved;
}

function verifyResolved(resolved, options) {
    if (!resolved)
        return resolved;
    const verifyLocal = options.verify === true;
    const verifyManaged = options.verify !== false &&
        resolved.repo === DEFAULT_REPO && resolved.revision === DEFAULT_REVISION;
    if (!verifyLocal && !verifyManaged)
        return resolved;
    const checks = [
        [resolved.backbonePath, BACKBONE_FILE],
        [resolved.decoderPath, DECODER_FILE],
        [resolved.encoderPath, ENCODER_FILE]
    ];
    for (const [file, name] of checks) {
        if (!file || !isFile(file))
            continue;
        const expected = manifestEntry(name);
        if (!expected)
            continue;
        if (!verifyManaged && path.basename(file) !== name)
            continue;
        const check = checkFileSync(file, expected);
        if (!check.ok)
            throw integrityError(file, expected, check.actual);
    }
    return resolved;
}

async function resolveModelFiles(options) {
    options = options || {};
    let resolved = resolveLocalModelFiles(options);
    if (resolved)
        return verifyResolved(resolved, options);

    const repo = options.backboneRepo || DEFAULT_REPO;
    const revision = pinnedRevision(repo, options.revision);
    const manifest = isDefaultManifest(repo, revision) ? MODEL_MANIFEST : null;
    const expectedBackbone = manifest && options.verify !== false ? manifestEntry(BACKBONE_FILE) : null;
    const expectedDecoder = manifest && options.verify !== false ? manifestEntry(DECODER_FILE) : null;
    const backbone = await ensureRepoFile(repo, revision, BACKBONE_FILE, options, expectedBackbone);
    const decoder = await ensureRepoFile(repo, revision, DECODER_FILE, options, expectedDecoder);
    const cacheDir = repoCacheDir(repo, revision, options);
    const encoder = options.encoderPath || path.join(cacheDir, ENCODER_FILE);
    resolved = {
        backbonePath: backbone,
        decoderPath: decoder,
        encoderPath: encoder,
        modelDir: cacheDir,
        repo,
        revision
    };
    if (!isFile(resolved.backbonePath))
        throw missingFile(resolved.backbonePath, 'missing backbone model');
    if (!isFile(resolved.decoderPath))
        throw missingFile(resolved.decoderPath, 'missing decoder model');
    return resolved;
}

async function resolveEncoderPath(resolved, options) {
    options = options || {};
    if (options.encoderPath) {
        if (!isFile(options.encoderPath))
            throw missingFile(options.encoderPath, 'missing voice encoder model');
        if (options.verify === true) {
            const expected = manifestEntry(ENCODER_FILE);
            if (expected && path.basename(options.encoderPath) === ENCODER_FILE) {
                const check = checkFileSync(options.encoderPath, expected);
                if (!check.ok)
                    throw integrityError(options.encoderPath, expected, check.actual);
            }
        }
        return options.encoderPath;
    }
    if (resolved.encoderPath && isFile(resolved.encoderPath)) {
        const managed = options.verify !== false && resolved.repo === DEFAULT_REPO &&
            resolved.revision === DEFAULT_REVISION;
        if (managed) {
            const expected = manifestEntry(ENCODER_FILE);
            if (expected) {
                const check = checkFileSync(resolved.encoderPath, expected);
                if (!check.ok)
                    throw integrityError(resolved.encoderPath, expected, check.actual);
            }
        }
        return resolved.encoderPath;
    }
    if (resolved.repo) {
        const revision = pinnedRevision(resolved.repo, resolved.revision || options.revision);
        const manifest = isDefaultManifest(resolved.repo, revision) ? MODEL_MANIFEST : null;
        const expected = manifest && options.verify !== false ? manifestEntry(ENCODER_FILE) : null;
        return ensureRepoFile(resolved.repo, revision, ENCODER_FILE, options, expected);
    }
    throw missingFile(resolved.encoderPath || ENCODER_FILE, 'missing voice encoder model');
}

const FETCH_GROUPS = ['backbone', 'decoder', 'encoder', 'japanese', 'coreml'];

async function readJsonResponse(response) {
    if (typeof response.json === 'function')
        return response.json();
    if (typeof response.text === 'function')
        return JSON.parse(await response.text());
    if (response.arrayBuffer) {
        const data = new Uint8Array(await response.arrayBuffer());
        return JSON.parse(Buffer.from(data).toString('utf8'));
    }
    if (response.data)
        return JSON.parse(Buffer.from(response.data).toString('utf8'));
    throw new NeuttsError('invalid JSON response from Hugging Face', { code: 'ERR_NEUTTS_HTTP_ERROR' });
}

async function listCoreMlFiles(repo, revision, options) {
    const url = 'https://huggingface.co/api/models/' + repo + '/tree/' + revision + '?recursive=true';
    const response = await fetchWithAuth(url, options, 'list');
    const items = await readJsonResponse(response);
    if (!Array.isArray(items))
        throw new NeuttsError('unexpected Hugging Face tree response', { code: 'ERR_NEUTTS_HTTP_ERROR' });
    const files = [];
    for (const item of items) {
        if (!item || item.type !== 'file' || typeof item.path !== 'string')
            continue;
        if (item.path.indexOf('.mlmodelc/') === -1)
            continue;
        files.push({ path: item.path, size: item.size });
    }
    return files;
}

function normalizeInclude(include) {
    if (include === undefined || include === null)
        return ['backbone', 'decoder'];
    if (typeof include === 'string')
        include = include.split(',').map((item) => item.trim()).filter(Boolean);
    if (!Array.isArray(include) || include.length === 0)
        throw new TypeError('include must be a non-empty array or comma-separated string');
    const out = [];
    for (const item of include) {
        if (FETCH_GROUPS.indexOf(item) === -1)
            throw new NeuttsError("unknown model group '" + item + "'. Available: " + JSON.stringify(FETCH_GROUPS), {
                code: 'ERR_NEUTTS_INVALID_ARG'
            });
        if (out.indexOf(item) === -1)
            out.push(item);
    }
    return out;
}

async function fetchModels(options) {
    options = options === undefined ? {} : options;
    if (options === null || typeof options !== 'object')
        throw new TypeError('options must be an object');
    if (options.acceptLicense !== true) {
        throw new NeuttsError(
            'NeuTTS model weights are subject to the NeuTTS Open License v1.1: ' +
            'review licenses/NeuTTS-Open-License-1.1.txt and pass acceptLicense: true',
            { code: 'ERR_NEUTTS_INVALID_ARG' }
        );
    }
    if (typeof options.dir !== 'string' || !options.dir)
        throw new TypeError('options.dir must be a non-empty string');

    const repo = options.repo || DEFAULT_REPO;
    const revision = pinnedRevision(repo, options.revision);
    const include = normalizeInclude(options.include);
    const manifest = isDefaultManifest(repo, revision) ? MODEL_MANIFEST : null;

    const entries = [];
    for (const group of include) {
        if (group === 'coreml') {
            const coreml = await listCoreMlFiles(repo, revision, options);
            for (const entry of coreml)
                entries.push({ path: entry.path, size: entry.size, sha256: null });
            continue;
        }
        if (manifest) {
            for (const entry of manifest.groups[group] || [])
                entries.push({ path: entry.path, size: entry.size, sha256: entry.sha256 || null });
            continue;
        }
        if (group === 'backbone')
            entries.push({ path: BACKBONE_FILE });
        else if (group === 'decoder')
            entries.push({ path: DECODER_FILE });
        else if (group === 'encoder')
            entries.push({ path: ENCODER_FILE });
        else if (group === 'japanese') {
            for (const entry of MODEL_MANIFEST.groups.japanese)
                entries.push({ path: entry.path });
        }
    }

    const unique = new Map();
    for (const entry of entries) {
        if (!unique.has(entry.path))
            unique.set(entry.path, entry);
    }

    const verify = options.verify !== false;
    const files = [];
    for (const entry of unique.values()) {
        const target = path.join(options.dir, ...entry.path.split('/'));
        const expected = (entry.size !== undefined && entry.size !== null) || entry.sha256
            ? { size: entry.size, sha256: entry.sha256 || null }
            : null;
        let skipped = false;
        if (!options.force && isFile(target)) {
            if (!verify) {
                skipped = true;
            } else {
                const check = checkFileSync(target, expected || {});
                if (check.ok) {
                    skipped = true;
                } else {
                    if (isOffline(options))
                        throw integrityError(target, expected, check.actual);
                    try { fs.unlinkSync(target); } catch (e) { }
                }
            }
        }
        if (!skipped) {
            if (isOffline(options))
                throw missingFile(target, 'model file is not cached and offline mode is enabled');
            const url = 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + encodeURI(entry.path);
            await downloadFile(url, target, options, expected);
        }
        const stat = fs.statSync(target);
        let sha256 = entry.sha256 || null;
        if (!sha256 && verify)
            sha256 = sha256FileSync(target);
        files.push({ path: entry.path, size: stat.size, sha256, skipped });
    }

    const manifestPath = path.join(options.dir, 'neuttsjs-models.json');
    const result = {
        dir: options.dir,
        repo,
        revision,
        license: MODEL_MANIFEST.license,
        manifestPath,
        files
    };
    ensureDir(options.dir);
    const manifestOut = {
        repo,
        revision,
        license: MODEL_MANIFEST.license,
        files: files.map((file) => ({
            path: file.path,
            size: file.size,
            sha256: file.sha256
        }))
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifestOut, null, 2) + '\n');
    return result;
}

function verifyModelDir(dir) {
    if (typeof dir !== 'string')
        throw new TypeError('dir must be a string');
    const report = [];
    for (const group of ['backbone', 'decoder', 'encoder']) {
        for (const entry of MODEL_MANIFEST.groups[group] || []) {
            const file = path.join(dir, ...entry.path.split('/'));
            const check = checkFileSync(file, entry);
            report.push({
                path: entry.path,
                file,
                ok: check.ok,
                missing: !!check.missing,
                expected: { size: entry.size, sha256: entry.sha256 },
                actual: check.actual
            });
        }
    }
    return report;
}

module.exports = {
    DEFAULT_REPO,
    DEFAULT_REVISION,
    BACKBONE_FILE,
    DECODER_FILE,
    ENCODER_FILE,
    MODEL_MANIFEST,
    resolveLocalModelFiles,
    resolveModelFiles,
    resolveEncoderPath,
    downloadFile,
    fetchModels,
    verifyModelDir
};
