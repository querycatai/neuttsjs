const fs = require('fs');
const os = require('os');
const path = require('path');
const { NeuttsError } = require('./errors');

const DEFAULT_REPO = 'neuphonic/neutts-mini-1';
const DEFAULT_REVISION = '0d00c58515ae2063ef41a9781a64005a0bab6ed0';
const BACKBONE_FILE = 'neutts-backbone-q8_0.gguf';
const DECODER_FILE = 'neutts-decoder-q8_0.gguf';
const ENCODER_FILE = 'neutts-voice-encoder-q8_0.gguf';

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

async function downloadFile(url, target, options) {
    options = options || {};
    const headers = {};
    const token = hfToken(options);
    if (token)
        headers.Authorization = 'Bearer ' + token;
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl)
        throw new NeuttsError('fetch is not available in this runtime', {
            code: 'ERR_NEUTTS_INTERNAL'
        });

    let response;
    try {
        response = await fetchImpl(url, { headers });
    } catch (err) {
        throw new NeuttsError('failed to download ' + url + ': ' + (err && err.message || err), {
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
        throw new NeuttsError('failed to download ' + url + ': HTTP ' + status, {
            code: 'ERR_NEUTTS_HTTP_ERROR'
        });
    }
    let data;
    if (response.arrayBuffer) {
        data = new Uint8Array(await response.arrayBuffer());
    } else {
        data = response.data;
    }
    ensureDir(path.dirname(target));
    const part = target + '.part';
    try {
        fs.writeFileSync(part, data);
        fs.renameSync(part, target);
    } catch (err) {
        try { fs.unlinkSync(part); } catch (e) {}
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

async function ensureRepoFile(repo, revision, file, options) {
    const dir = repoCacheDir(repo, revision, options);
    const target = path.join(dir, file);
    if (isFile(target))
        return target;
    if (isOffline(options))
        throw missingFile(target, 'model file is not cached and offline mode is enabled');
    const url = 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + file;
    await downloadFile(url, target, options);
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

async function resolveModelFiles(options) {
    options = options || {};
    let resolved = resolveLocalModelFiles(options);
    if (resolved)
        return resolved;

    const repo = options.backboneRepo || DEFAULT_REPO;
    const revision = pinnedRevision(repo, options.revision);
    const backbone = await ensureRepoFile(repo, revision, BACKBONE_FILE, options);
    const decoder = await ensureRepoFile(repo, revision, DECODER_FILE, options);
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
        return options.encoderPath;
    }
    if (resolved.encoderPath && isFile(resolved.encoderPath))
        return resolved.encoderPath;
    if (resolved.repo) {
        const revision = pinnedRevision(resolved.repo, resolved.revision || options.revision);
        return ensureRepoFile(resolved.repo, revision, ENCODER_FILE, options);
    }
    throw missingFile(resolved.encoderPath || ENCODER_FILE, 'missing voice encoder model');
}

module.exports = {
    DEFAULT_REPO,
    DEFAULT_REVISION,
    BACKBONE_FILE,
    DECODER_FILE,
    ENCODER_FILE,
    cacheRoot,
    isOffline,
    resolveLocalModelFiles,
    resolveModelFiles,
    resolveEncoderPath,
    downloadFile,
    isFile,
    isDirectory
};
