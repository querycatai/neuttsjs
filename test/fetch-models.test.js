const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { NeuTTSMini, NeuttsError } = require('..');
const modelFiles = require('../lib/model');
const cli = require('../scripts/neuttsjs-fetch-models');
const helpers = require('./helpers');

function binaryResponse(status, bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    return {
        status,
        arrayBuffer: async () => data.buffer.slice(data.byteOffset || 0, (data.byteOffset || 0) + data.byteLength),
        data
    };
}

function jsonResponse(status, value) {
    return {
        status,
        json: async () => value
    };
}

describe('model fetching and verification', () => {
    it('requires explicit license acceptance and a target dir', async () => {
        await assert.rejects(() => modelFiles.fetchModels({ dir: '/tmp/x' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            assert.match(err.message, /acceptLicense/);
            return true;
        });
        await assert.rejects(() => modelFiles.fetchModels({ acceptLicense: true }), TypeError);
        await assert.rejects(() => modelFiles.fetchModels({
            dir: '/tmp/x', include: ['nope'], acceptLicense: true
        }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    it('downloads selected files for a custom repo and writes a manifest', async () => {
        const dir = helpers.tempDir('neuttsjs-fetch-');
        try {
            const requests = [];
            const fetchImpl = async (url) => {
                requests.push(url);
                if (url.endsWith(modelFiles.BACKBONE_FILE))
                    return binaryResponse(200, [1, 2, 3]);
                if (url.endsWith(modelFiles.DECODER_FILE))
                    return binaryResponse(200, [4, 5]);
                return binaryResponse(404, []);
            };
            const result = await modelFiles.fetchModels({
                dir,
                repo: 'some/repo',
                revision: 'rev123',
                include: ['backbone', 'decoder'],
                acceptLicense: true,
                fetchImpl
            });
            assert.equal(requests.length, 2);
            assert.ok(requests[0].indexOf('/some/repo/resolve/rev123/') > 0);
            assert.equal(result.repo, 'some/repo');
            assert.equal(result.revision, 'rev123');
            assert.equal(result.license, 'NeuTTS-Open-License-1.1');
            assert.equal(result.files.length, 2);
            assert.equal(result.files[0].skipped, false);
            assert.ok(fs.existsSync(path.join(dir, modelFiles.BACKBONE_FILE)));
            assert.ok(fs.existsSync(path.join(dir, modelFiles.DECODER_FILE)));
            assert.ok(fs.existsSync(result.manifestPath));
            const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
            assert.equal(manifest.repo, 'some/repo');
            assert.equal(manifest.revision, 'rev123');
            assert.equal(manifest.files.length, 2);

            const noFetch = async () => { throw new Error('should not fetch existing files'); };
            const again = await modelFiles.fetchModels({
                dir,
                repo: 'some/repo',
                revision: 'rev123',
                include: ['backbone', 'decoder'],
                acceptLicense: true,
                fetchImpl: noFetch
            });
            assert.equal(again.files.length, 2);
            assert.equal(again.files[0].skipped, true);
            assert.equal(again.files[1].skipped, true);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('lists and downloads CoreML files via the Hugging Face tree API', async () => {
        const dir = helpers.tempDir('neuttsjs-coreml-');
        try {
            const fetchImpl = async (url) => {
                if (url.indexOf('/api/models/') > 0) {
                    return jsonResponse(200, [
                        { type: 'directory', path: 'model.mlmodelc' },
                        { type: 'file', path: 'model.mlmodelc/metadata.json', size: 4 },
                        { type: 'file', path: 'model.mlmodelc/weights/weight.bin', size: 6 },
                        { type: 'file', path: 'notes.txt', size: 1 }
                    ]);
                }
                if (url.endsWith('/model.mlmodelc/weights/weight.bin'))
                    return binaryResponse(200, [1, 2, 3, 4, 5, 6]);
                if (url.endsWith('/model.mlmodelc/metadata.json'))
                    return binaryResponse(200, [1, 2, 3, 4]);
                return binaryResponse(404, []);
            };
            const result = await modelFiles.fetchModels({
                dir,
                repo: 'some/repo',
                revision: 'rev-cm',
                include: ['coreml'],
                acceptLicense: true,
                fetchImpl
            });
            assert.equal(result.files.length, 2);
            assert.ok(fs.existsSync(path.join(dir, 'model.mlmodelc', 'metadata.json')));
            assert.ok(fs.existsSync(path.join(dir, 'model.mlmodelc', 'weights', 'weight.bin')));
            assert.ok(!fs.existsSync(path.join(dir, 'notes.txt')));
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('reports integrity mismatches for downloaded bytes and local model files', async () => {
        const dir = helpers.tempDir('neuttsjs-integrity-');
        try {
            const target = path.join(dir, 'payload.bin');
            const fetchImpl = async () => binaryResponse(200, [1, 2, 3]);
            await assert.rejects(() => modelFiles.downloadFile('http://example/payload.bin', target, { fetchImpl }, {
                size: 4, sha256: '0'.repeat(64)
            }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INTEGRITY');
                assert.match(err.message, /integrity check failed/);
                return true;
            });
            assert.ok(!fs.existsSync(target));
            assert.ok(!fs.existsSync(target + '.part'));

            const localDir = path.join(dir, 'model');
            fs.mkdirSync(localDir, { recursive: true });
            helpers.writeFileBytes(path.join(localDir, modelFiles.BACKBONE_FILE), new Uint8Array([1]));
            helpers.writeFileBytes(path.join(localDir, modelFiles.DECODER_FILE), new Uint8Array([2]));
            await assert.rejects(() => NeuTTSMini.open({ modelDir: localDir, verify: true }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INTEGRITY');
                return true;
            });
            const report = modelFiles.verifyModelDir(localDir);
            assert.ok(report.length >= 3);
            assert.equal(report.find((item) => item.path === modelFiles.BACKBONE_FILE).ok, false);
            assert.equal(report.find((item) => item.path === modelFiles.ENCODER_FILE).missing, true);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('validates the CLI argument parser and dry-run mode', async () => {
        assert.equal(cli.parseArgs(['--dir', '/models', '--cpu-only']).cpuOnly, true);
        assert.deepStrictEqual(cli.selectedGroups({ cpuOnly: true, japanese: true, coreml: true }), ['backbone', 'decoder', 'japanese']);
        assert.deepStrictEqual(cli.selectedGroups({ include: 'backbone,decoder,encoder' }), ['backbone', 'decoder', 'encoder']);
        assert.throws(() => cli.parseArgs(['--nope']), /unknown option/);
        const lines = [];
        const code = await cli.main(['--dir', '/models', '--accept-license', '--dry-run'], {
            log: (line) => lines.push(line)
        });
        assert.equal(code, 0);
        assert.ok(lines.some((line) => line.indexOf('NeuTTS Open License') >= 0));
        assert.ok(lines.some((line) => line.indexOf('[DRY-RUN] backbone') >= 0));
        const errors = [];
        const denied = await cli.main(['--dir', '/models'], {
            log: () => { },
            error: (line) => errors.push(line)
        });
        assert.equal(denied, 1);
        assert.ok(errors.some((line) => line.indexOf('--accept-license') >= 0));
    });
});
