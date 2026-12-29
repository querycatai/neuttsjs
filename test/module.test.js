const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const mod = require('..');
const {
    NeuTTSMini, NeuttsError, ERROR_CODES, WARNING_CODES, SPEAKERS, VOICES, SUPPORTED_LANGUAGES,
    LICENSE_INFO, version, runtimeVersion, BACKBONE_FILE, DECODER_FILE, ENCODER_FILE,
    normalizeLanguage, baseLanguage
} = mod;
const helpers = require('./helpers');

describe('module surface', () => {
    it('exports functions, constants and versions', () => {
        assert.equal(typeof NeuTTSMini, 'function');
        assert.equal(typeof NeuttsError, 'function');
        assert.equal(typeof mod.encodeWav, 'function');
        assert.equal(typeof mod.decodeWav, 'function');
        assert.equal(typeof mod.estimateDuration, 'function');
        assert.equal(typeof mod.maxTextLength, 'function');
        assert.equal(typeof mod.splitText, 'function');
        assert.equal(typeof version, 'string');
        assert.ok(version.length > 0);
        assert.equal(runtimeVersion, '2.0.1');
        assert.equal(BACKBONE_FILE, 'neutts-backbone-q8_0.gguf');
        assert.equal(DECODER_FILE, 'neutts-decoder-q8_0.gguf');
        assert.equal(ENCODER_FILE, 'neutts-voice-encoder-q8_0.gguf');
        assert.deepStrictEqual(Array.from(SUPPORTED_LANGUAGES), ['en', 'fr', 'de', 'es', 'pt', 'it', 'ko', 'zh', 'ja']);
        assert.equal(mod.MAX_AUDIO_SECONDS, 30);
        assert.equal(mod.SAMPLE_RATE, 24000);
    });

    it('exports stable error and warning codes', () => {
        assert.ok(Object.isFrozen(ERROR_CODES));
        assert.ok(Object.isFrozen(WARNING_CODES));
        assert.equal(ERROR_CODES.INVALID_ARG, 'ERR_NEUTTS_INVALID_ARG');
        assert.equal(ERROR_CODES.TEXT_TOO_LONG, 'ERR_NEUTTS_TEXT_TOO_LONG');
        assert.equal(ERROR_CODES.UNSUPPORTED_LANGUAGE, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
        assert.equal(ERROR_CODES.NOT_FOUND, 'ERR_NEUTTS_NOT_FOUND');
        assert.equal(ERROR_CODES.INVALID_MODEL, 'ERR_NEUTTS_INVALID_MODEL');
        assert.equal(ERROR_CODES.INVALID_VOICE, 'ERR_NEUTTS_INVALID_VOICE');
        assert.equal(ERROR_CODES.OUT_OF_MEMORY, 'ERR_NEUTTS_OUT_OF_MEMORY');
        assert.equal(ERROR_CODES.INTERNAL, 'ERR_NEUTTS_INTERNAL');
        assert.equal(ERROR_CODES.BUSY, 'ERR_NEUTTS_BUSY');
        assert.equal(ERROR_CODES.CLOSED, 'ERR_NEUTTS_CLOSED');
        assert.equal(ERROR_CODES.ABORTED, 'ERR_NEUTTS_ABORTED');
        assert.equal(ERROR_CODES.NOT_SUPPORTED, 'ERR_NEUTTS_NOT_SUPPORTED');
        assert.equal(WARNING_CODES.TEXT_CUT_SHORT, 'TEXT_CUT_SHORT');
        assert.equal(WARNING_CODES.VOICE_SHORT, 'VOICE_SHORT');
        assert.equal(WARNING_CODES.VOICE_TRANSCRIPT_MISMATCH, 'VOICE_TRANSCRIPT_MISMATCH');
        for (const value of Object.values(ERROR_CODES))
            assert.ok(value.startsWith('ERR_NEUTTS_'));
    });

    it('exposes license metadata', () => {
        assert.equal(LICENSE_INFO.binding, 'MIT');
        assert.equal(LICENSE_INFO.runtime, 'NeuTTS-Open-License-1.1');
        assert.equal(LICENSE_INFO.runtimeVersion, runtimeVersion);
        assert.equal(LICENSE_INFO.commercialRevenueThresholdUsd, 1000000);
        assert.equal(LICENSE_INFO.outputsCovered, true);
        assert.equal(LICENSE_INFO.watermark, 'not-implemented');
        assert.ok(Object.isFrozen(LICENSE_INFO));
        assert.ok(fs.existsSync(path.join(root, LICENSE_INFO.runtimeLicenseFile)));
    });

    it('ships data and all built-in voice metadata', () => {
        assert.ok(fs.existsSync(path.join(root, 'data', 'neutts-data', 'zh_g2p.bin')));
        assert.ok(fs.existsSync(path.join(root, 'data', 'neutts-data', 'base', 'acronyms.txt')));
        const metadata = JSON.parse(fs.readFileSync(path.join(root, 'voices', 'voices.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(metadata), Array.from(SPEAKERS));
        assert.equal(SPEAKERS.length, 22);
        assert.equal(VOICES.length, 22);
        for (const name of SPEAKERS) {
            assert.ok(fs.existsSync(path.join(root, 'voices', name + '.mtv')), 'missing voice file ' + name);
            assert.ok(metadata[name].language);
            assert.ok(metadata[name].transcript);
            assert.ok(metadata[name].gender === 'female' || metadata[name].gender === 'male');
            assert.equal(typeof metadata[name].seconds, 'number');
        }
        for (const voice of VOICES) {
            assert.equal(voice.builtin, true);
            assert.equal(typeof voice.id, 'string');
        }
        assert.ok(SPEAKERS.indexOf('mei') >= 0 && SPEAKERS.indexOf('wei') >= 0 && SPEAKERS.indexOf('hao') >= 0);
    });

    it('normalizes BCP-47 language tags', () => {
        assert.equal(normalizeLanguage('en'), 'en');
        assert.equal(normalizeLanguage('en-US'), 'en');
        assert.equal(normalizeLanguage('en_GB'), 'en-GB');
        assert.equal(normalizeLanguage('EN-gb'), 'en-GB');
        assert.equal(normalizeLanguage('zh-CN'), 'zh');
        assert.equal(normalizeLanguage('zh_TW'), 'zh');
        assert.equal(normalizeLanguage('ja-JP'), 'ja');
        assert.equal(normalizeLanguage('fr-CA'), 'fr');
        assert.equal(baseLanguage('en-GB'), 'en');
        assert.equal(baseLanguage('zh-CN'), 'zh');
        assert.throws(() => normalizeLanguage('xx'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
        assert.throws(() => normalizeLanguage(''), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => normalizeLanguage(123), TypeError);
    });

    it('rejects invalid open options', async () => {
        await assert.rejects(() => NeuTTSMini.open(null), /options must be an object/);
        await assert.rejects(() => NeuTTSMini.open('bad'), /options must be an object/);
        await assert.rejects(() => NeuTTSMini.open({ watermark: true }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_SUPPORTED');
            return true;
        });
        await assert.rejects(() => NeuTTSMini.open({ watermark: 'yes' }), TypeError);
        await assert.rejects(() => NeuTTSMini.open({ compute: 'invalid' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        await assert.rejects(() => NeuTTSMini.open({ threads: 1.5 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        await assert.rejects(() => NeuTTSMini.open({ queue: { max: 0 } }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => new NeuTTSMini(), TypeError);
    });

    it('requires local model files or cache', async () => {
        const dir = helpers.tempDir('neuttsjs-module-');
        try {
            await assert.rejects(() => NeuTTSMini.open({
                modelDir: path.join(dir, 'missing')
            }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            });
            await assert.rejects(() => NeuTTSMini.open({
                backboneRepo: 'some/repo',
                cacheDir: dir,
                offline: true
            }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            });
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('opens the model asynchronously without blocking timers', { skip: !helpers.hasModel() }, async () => {
        let ticks = 0;
        const timer = setInterval(() => { ticks++; }, 1);
        let tts;
        try {
            tts = await helpers.openModel();
            assert.ok(ticks > 0, 'expected timer ticks while opening the model');
        } finally {
            clearInterval(timer);
            if (tts)
                await tts.close();
        }
    });

    it('rejects bad model files and can reopen afterwards', { skip: !helpers.hasModel() }, async () => {
        const dir = helpers.tempDir('neuttsjs-bad-model-');
        try {
            helpers.writeFileBytes(path.join(dir, BACKBONE_FILE), new Uint8Array([1, 2, 3, 4]));
            helpers.writeFileBytes(path.join(dir, DECODER_FILE), new Uint8Array([1, 2, 3, 4]));
            let err = null;
            try {
                await NeuTTSMini.open({
                    modelDir: dir,
                    defaultLanguage: 'en',
                    threads: 2,
                    compute: 'cpu',
                    offline: true
                });
            } catch (e) {
                err = e;
            }
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, ERROR_CODES.INVALID_MODEL);
            assert.equal(typeof err.status, 'number');

            const tts = await helpers.openModel();
            try {
                const res = await tts.synthesize('Reopened after a bad model.', { voice: 'amelia', seed: 1993, includeWords: false });
                assert.ok(res.audio.length > 0);
            } finally {
                await tts.close();
            }
        } finally {
            helpers.removeDir(dir);
        }
    });

    it('exposes engine properties and language info', { skip: !helpers.hasModel() }, async () => {
        const tts = await helpers.openModel({ defaultLanguage: 'en' });
        try {
            assert.equal(tts.sampleRate, 24000);
            assert.equal(tts.watermarked, false);
            assert.equal(tts.defaultLanguage, 'en');
            assert.equal(tts.compute(), 'cpu');
            assert.equal(tts.supportsLanguage('en'), true);
            assert.equal(tts.supportsLanguage('en-GB'), true);
            assert.equal(tts.supportsLanguage('zh-CN'), true);
            assert.equal(tts.supportsLanguage('xx'), false);
            assert.deepStrictEqual(tts.languageInfo('zh-CN'), { code: 'zh', supported: true });
            assert.deepStrictEqual(tts.languageInfo('en-GB'), { code: 'en-GB', supported: true });
            assert.deepStrictEqual(tts.languageInfo('xx'), { code: null, supported: false, reason: 'unsupported-language' });
            assert.deepStrictEqual(tts.languageInfo('ja'), { code: 'ja', supported: false, reason: 'missing-dictionary' });
            assert.equal(tts.supportsLanguage('ja'), false);
            await assert.rejects(() => tts.synthesize('こんにちは', { language: 'ja' }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            });
            assert.deepStrictEqual(tts.languageInfo(''), { code: null, supported: false, reason: 'invalid-language' });
        } finally {
            await tts.close();
        }
    });
});
