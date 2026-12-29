const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const modelFiles = require('../lib/model');
const { NeuttsError } = require('../lib/errors');
const { NeuTTSMini } = require('..');
const helpers = require('./helpers');

function writeFakeModelDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
    helpers.writeFileBytes(path.join(dir, modelFiles.BACKBONE_FILE), new Uint8Array([1]));
    helpers.writeFileBytes(path.join(dir, modelFiles.DECODER_FILE), new Uint8Array([2]));
    return dir;
}

function response(status, data) {
    const bytes = data || new Uint8Array([9, 8, 7]);
    return {
        status,
        ok: status === 200,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset || 0, (bytes.byteOffset || 0) + bytes.byteLength),
        data: bytes
    };
}

describe('model resolution and downloader', () => {
    it('resolves local modelDir and explicit paths with correct precedence', () => {
        const dir = helpers.tempDir('neuttsjs-model-');
        try {
            writeFakeModelDir(dir);
            const info = modelFiles.resolveLocalModelFiles({ modelDir: dir });
            assert.equal(info.backbonePath, path.join(dir, modelFiles.BACKBONE_FILE));
            assert.equal(info.decoderPath, path.join(dir, modelFiles.DECODER_FILE));
            assert.equal(info.encoderPath, path.join(dir, modelFiles.ENCODER_FILE));

            const localRepo = modelFiles.resolveLocalModelFiles({ backboneRepo: dir });
            assert.equal(localRepo.backbonePath, info.backbonePath);

            const explicit = modelFiles.resolveLocalModelFiles({
                backbonePath: info.backbonePath,
                decoderPath: info.decoderPath,
                encoderPath: path.join(dir, 'custom.gguf')
            });
            assert.equal(explicit.encoderPath, path.join(dir, 'custom.gguf'));

            assert.equal(modelFiles.resolveLocalModelFiles({ backboneRepo: 'neuphonic/neutts-mini-1' }), null);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('reports missing local model files', () => {
        const dir = helpers.tempDir('neuttsjs-model-missing-');
        try {
            fs.mkdirSync(dir, { recursive: true });
            assert.throws(() => modelFiles.resolveLocalModelFiles({ modelDir: dir }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                assert.match(err.message, /missing backbone model/);
                return true;
            });
            assert.throws(() => modelFiles.resolveLocalModelFiles({
                backbonePath: path.join(dir, modelFiles.BACKBONE_FILE),
                decoderPath: path.join(dir, modelFiles.DECODER_FILE)
            }), /missing backbone model/);
            assert.throws(() => modelFiles.resolveLocalModelFiles({
                modelDir: path.join(dir, 'absent')
            }), /model directory not found/);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('downloads pinned HF files with token, caches them and avoids repeat requests', async () => {
        const dir = helpers.tempDir('neuttsjs-download-');
        try {
            const requests = [];
            const fetchImpl = async (url, opts) => {
                requests.push({ url, headers: opts && opts.headers || {} });
                return response(200, new Uint8Array([1, 2, 3, 4]));
            };
            const options = {
                backboneRepo: 'neuphonic/neutts-mini-1',
                cacheDir: dir,
                hfToken: 'hf_test_token',
                fetchImpl,
                verify: false
            };
            const resolved = await modelFiles.resolveModelFiles(options);
            assert.equal(requests.length, 2);
            assert.ok(requests[0].url.indexOf('/resolve/' + modelFiles.DEFAULT_REVISION + '/') > 0);
            assert.ok(requests[0].url.endsWith('/' + modelFiles.BACKBONE_FILE));
            assert.ok(requests[1].url.endsWith('/' + modelFiles.DECODER_FILE));
            assert.equal(requests[0].headers.Authorization, 'Bearer hf_test_token');
            assert.ok(helpers.isFile(resolved.backbonePath));
            assert.ok(helpers.isFile(resolved.decoderPath));
            assert.ok(!fs.existsSync(resolved.backbonePath + '.part'));

            const again = await modelFiles.resolveModelFiles(Object.assign({}, options, {
                fetchImpl: async () => {
                    throw new Error('should not fetch cached file');
                }
            }));
            assert.equal(again.backbonePath, resolved.backbonePath);
            assert.equal(again.decoderPath, resolved.decoderPath);

            const encoderFetch = [];
            const encoder = await modelFiles.resolveEncoderPath(resolved, {
                cacheDir: dir,
                hfToken: 'hf_test_token',
                verify: false,
                fetchImpl: async (url) => {
                    encoderFetch.push(url);
                    return response(200, new Uint8Array([5, 6]));
                }
            });
            assert.equal(encoderFetch.length, 1);
            assert.equal(path.basename(encoder), modelFiles.ENCODER_FILE);
            assert.ok(helpers.isFile(encoder));
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('honors custom repo revisions and offline mode', async () => {
        const dir = helpers.tempDir('neuttsjs-download-offline-');
        try {
            const urls = [];
            const options = {
                backboneRepo: 'some/repo',
                revision: 'rev123',
                cacheDir: dir,
                fetchImpl: async (url) => {
                    urls.push(url);
                    return response(200, new Uint8Array([1]));
                }
            };
            const resolved = await modelFiles.resolveModelFiles(options);
            assert.ok(urls[0].indexOf('/some/repo/resolve/rev123/') > 0);
            assert.ok(resolved.backbonePath.indexOf('some') >= 0);

            const offlineResolved = await modelFiles.resolveModelFiles(Object.assign({}, options, {
                offline: true,
                fetchImpl: async () => { throw new Error('network must not be used offline'); }
            }));
            assert.equal(offlineResolved.backbonePath, resolved.backbonePath);

            await assert.rejects(
                () => modelFiles.resolveModelFiles({
                    backboneRepo: 'other/repo',
                    cacheDir: dir,
                    offline: true,
                    fetchImpl: async () => { throw new Error('network must not be used offline'); }
                }),
                (err) => {
                    assert.ok(err instanceof NeuttsError);
                    assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                    return true;
                }
            );
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('reports HF auth/HTTP failures clearly', async () => {
        const dir = helpers.tempDir('neuttsjs-download-error-');
        try {
            const base = { backboneRepo: 'neuphonic/neutts-mini-1', cacheDir: dir };
            for (const status of [401, 403]) {
                await assert.rejects(
                    () => modelFiles.resolveModelFiles(Object.assign({}, base, {
                        fetchImpl: async () => response(status)
                    })),
                    (err) => {
                        assert.ok(err instanceof NeuttsError);
                        assert.equal(err.code, 'ERR_NEUTTS_AUTH_REQUIRED');
                        assert.match(err.message, /HF_TOKEN/);
                        return true;
                    }
                );
            }
            await assert.rejects(
                () => modelFiles.resolveModelFiles(Object.assign({}, base, {
                    fetchImpl: async () => response(500)
                })),
                (err) => {
                    assert.ok(err instanceof NeuttsError);
                    assert.equal(err.code, 'ERR_NEUTTS_HTTP_ERROR');
                    assert.match(err.message, /HTTP 500/);
                    return true;
                }
            );
            await assert.rejects(
                () => modelFiles.resolveModelFiles(Object.assign({}, base, {
                    fetchImpl: async () => { throw new Error('socket closed'); }
                })),
                (err) => {
                    assert.ok(err instanceof NeuttsError);
                    assert.equal(err.code, 'ERR_NEUTTS_HTTP_ERROR');
                    return true;
                }
            );
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('resolves cached Hugging Face files for local resolution', () => {
        const dir = helpers.tempDir('neuttsjs-model-cache-');
        try {
            const cacheDir = path.join(dir, 'neuphonic', 'neutts-mini-1', modelFiles.DEFAULT_REVISION);
            fs.mkdirSync(cacheDir, { recursive: true });
            helpers.writeFileBytes(path.join(cacheDir, modelFiles.BACKBONE_FILE), new Uint8Array([1]));
            helpers.writeFileBytes(path.join(cacheDir, modelFiles.DECODER_FILE), new Uint8Array([2]));
            const resolved = modelFiles.resolveLocalModelFiles({
                backboneRepo: 'neuphonic/neutts-mini-1',
                cacheDir: dir
            });
            assert.ok(resolved);
            assert.equal(resolved.backbonePath, path.join(cacheDir, modelFiles.BACKBONE_FILE));
            assert.equal(resolved.decoderPath, path.join(cacheDir, modelFiles.DECODER_FILE));
            assert.equal(resolved.repo, 'neuphonic/neutts-mini-1');
            assert.equal(resolved.revision, modelFiles.DEFAULT_REVISION);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('reports offline misses through NeuTTSMini.open', async () => {
        const dir = helpers.tempDir('neuttsjs-open-offline-');
        try {
            await assert.rejects(
                () => NeuTTSMini.open({
                    backboneRepo: 'some/repo',
                    cacheDir: dir,
                    offline: true
                }),
                (err) => {
                    assert.ok(err instanceof NeuttsError);
                    assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                    return true;
                }
            );
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('validates explicit encoder paths', async () => {
        const dir = helpers.tempDir('neuttsjs-encoder-');
        try {
            const resolved = {
                backbonePath: path.join(dir, modelFiles.BACKBONE_FILE),
                decoderPath: path.join(dir, modelFiles.DECODER_FILE),
                encoderPath: path.join(dir, modelFiles.ENCODER_FILE),
                modelDir: dir,
                repo: null,
                revision: null
            };
            await assert.rejects(
                () => modelFiles.resolveEncoderPath(resolved, {
                    encoderPath: path.join(dir, 'missing.gguf')
                }),
                (err) => {
                    assert.ok(err instanceof NeuttsError);
                    assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                    return true;
                }
            );
            helpers.writeFileBytes(path.join(dir, 'missing.gguf'), new Uint8Array([1]));
            const encoder = await modelFiles.resolveEncoderPath(resolved, {
                encoderPath: path.join(dir, 'missing.gguf')
            });
            assert.ok(encoder.endsWith('missing.gguf'));
        } finally {
            helpers.removeDir(dir);
        }
    });
});
