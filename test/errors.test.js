const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const path = require('path');

const { NeuTTSMini, NeuttsError } = require('..');
const { decodeWav } = require('../lib/wav');
const helpers = require('./helpers');

describe('error handling', () => {
    it('maps missing model files to NeuttsError', () => {
        const dir = helpers.tempDir('neuttsjs-errors-');
        try {
            const err = helpers.captureError(() => new NeuTTSMini({ modelDir: path.join(dir, 'absent') }));
            assert.ok(err instanceof Error);
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.name, 'NeuttsError');
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            assert.match(err.message, /model directory not found/);
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('rejects invalid WAV inputs', () => {
        const err = helpers.captureError(() => decodeWav(new Uint8Array([1, 2, 3])));
        assert.ok(err instanceof NeuttsError);
        assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
        assert.match(err.message, /WAV/);
    });

    it('maps native model errors with status and message', { skip: !helpers.hasModel() }, () => {
        const empty = helpers.tempDir('neuttsjs-empty-data-');
        try {
            const err = helpers.captureError(() => new NeuTTSMini(helpers.modelOptions({ dataDir: empty })));
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            assert.equal(err.status, 2);
            assert.match(err.message, /neutts model_open failed/);
            assert.match(err.message, /text front-end data not found/);
        } finally {
            helpers.removeDir(empty);
        }
    });

    it('validates language, text, speaker and closed state', { skip: !helpers.hasModel() }, () => {
        assert.throws(() => new NeuTTSMini(helpers.modelOptions({ language: 'xx' })), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });

        const tts = new NeuTTSMini(helpers.modelOptions());
        try {
            assert.throws(() => tts.infer(123), TypeError);
            assert.throws(() => tts.infer('bad\0text'), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            });
            assert.throws(() => tts.infer('hello', { language: 'xx' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
                return true;
            });
            assert.throws(() => tts.infer('hello', { speaker: 'nobody' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                assert.match(err.message, /Unknown speaker/);
                return true;
            });
            assert.throws(() => tts.removeVoice('amelia'), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            });
            assert.throws(() => tts.removeVoice('never-added'), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            });
        } finally {
            tts.close();
        }

        assert.throws(() => tts.infer('hello'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        assert.throws(() => tts.inferWithWords('hello'), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        assert.throws(() => tts.normalise('hello'), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        assert.throws(() => tts.compute, (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
    });
});
