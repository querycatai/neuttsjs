const { describe, it } = require('node:test');
const assert = require('assert');
const path = require('path');

const { NeuTTSMini, NeuttsError, ERROR_CODES, decodeWav } = require('..');
const { translateError } = require('../lib/errors');
const helpers = require('./helpers');

describe('error handling', () => {
    it('maps missing model files to NeuttsError', async () => {
        const dir = helpers.tempDir('neuttsjs-errors-');
        try {
            let err = null;
            try {
                await NeuTTSMini.open({ modelDir: path.join(dir, 'absent') });
            } catch (e) {
                err = e;
            }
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

    it('translates text-too-long native errors into a dedicated code', () => {
        const nativeErr = new Error('the text is too long: about 45 s of speech, and one request speaks at most 30 s: split it');
        nativeErr.code = 'ERR_NEUTTS_INVALID_ARG';
        nativeErr.status = 1;
        const translated = translateError(nativeErr);
        assert.ok(translated instanceof NeuttsError);
        assert.equal(translated.code, ERROR_CODES.TEXT_TOO_LONG);
        assert.equal(translated.status, 1);
    });

    it('maps native model errors with status and message', { skip: !helpers.hasModel() }, async () => {
        const empty = helpers.tempDir('neuttsjs-empty-data-');
        try {
            let err = null;
            try {
                await helpers.openModel({ dataDir: empty });
            } catch (e) {
                err = e;
            }
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            assert.equal(err.status, 2);
            assert.match(err.message, /neutts model_open failed/);
            assert.match(err.message, /text front-end data not found/);
        } finally {
            helpers.removeDir(empty);
        }
    });

    it('validates language, text and closed state', { skip: !helpers.hasModel() }, async () => {
        await assert.rejects(() => helpers.openModel({ defaultLanguage: 'xx' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });

        const tts = await helpers.openModel();
        try {
            await assert.rejects(() => tts.synthesize(123), TypeError);
            await assert.rejects(() => tts.synthesize('bad\0text'), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            });
            await assert.rejects(() => tts.synthesize('hello', { language: 'xx' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
                return true;
            });
            await assert.rejects(() => tts.synthesize('hello', { voice: 'nobody' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                assert.match(err.message, /Unknown voice/);
                return true;
            });
        } finally {
            await tts.close();
        }

        await assert.rejects(() => tts.synthesize('hello'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await assert.rejects(() => tts.normalizeText('hello'), (err) => {
            assert.equal(err.code, ERROR_CODES.CLOSED);
            return true;
        });
    });

    it('reports BUSY when the queue is full', { skip: !helpers.hasModel() }, async () => {
        const tts = await helpers.openModel({ queue: { max: 1 } });
        try {
            const first = tts.synthesize('今天天气不错，我们一起去公园散步吧。', {
                language: 'zh', voice: 'mei', seed: 1993, includeWords: false
            });
            const queued = tts.synthesize('Queued behind the first call.', {
                voice: 'amelia', seed: 1993, includeWords: false
            });
            await assert.rejects(() => tts.synthesize('Overflow the queue.', {
                voice: 'amelia', seed: 1993, includeWords: false
            }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, ERROR_CODES.BUSY);
                return true;
            });
            const [a, b] = await Promise.all([first, queued]);
            assert.ok(a.audio.length > 0);
            assert.ok(b.audio.length > 0);
        } finally {
            await tts.close();
        }
    });

    it('reports INVALID_VOICE for corrupt .mtv files', { skip: !helpers.hasModel() }, async () => {
        const dir = helpers.tempDir('neuttsjs-bad-mtv-');
        const tts = await helpers.openModel();
        try {
            const bad = path.join(dir, 'bad.mtv');
            helpers.writeFileBytes(bad, new Uint8Array([1, 2, 3, 4]));
            await assert.rejects(() => tts.addVoice('bad-mtv', bad, 'Hello', { language: 'en' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, ERROR_CODES.INVALID_VOICE);
                assert.equal(err.status, 4);
                return true;
            });
        } finally {
            await tts.close();
            helpers.removeDir(dir);
        }
    });
});
