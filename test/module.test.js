const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { NeuTTSMini, Word, NeuttsError, SPEAKERS, version, runtimeVersion, BACKBONE_FILE, DECODER_FILE, ENCODER_FILE } = require('..');
const helpers = require('./helpers');

describe('module surface', () => {
    it('exports classes, constants and versions', () => {
        assert.equal(typeof NeuTTSMini, 'function');
        assert.equal(typeof Word, 'function');
        assert.equal(typeof NeuttsError, 'function');
        assert.equal(typeof version, 'string');
        assert.ok(version.length > 0);
        assert.equal(runtimeVersion, '2.0.1');
        assert.equal(BACKBONE_FILE, 'neutts-backbone-q8_0.gguf');
        assert.equal(DECODER_FILE, 'neutts-decoder-q8_0.gguf');
        assert.equal(ENCODER_FILE, 'neutts-voice-encoder-q8_0.gguf');
        assert.ok(Array.isArray(SPEAKERS));
        assert.equal(SPEAKERS.length, 22);
        assert.equal(NeuTTSMini.SPEAKERS, SPEAKERS);
        assert.equal(NeuTTSMini.BACKBONE_FILE, BACKBONE_FILE);
        assert.equal(NeuTTSMini.DECODER_FILE, DECODER_FILE);
        assert.equal(NeuTTSMini.ENCODER_FILE, ENCODER_FILE);
        const word = new Word('hello', 0, 0.5);
        assert.deepStrictEqual({ text: word.text, start: word.start, end: word.end }, { text: 'hello', start: 0, end: 0.5 });
    });

    it('ships data and all built-in voices', () => {
        assert.ok(fs.existsSync(path.join(root, 'data', 'neutts-data', 'zh_g2p.bin')));
        assert.ok(fs.existsSync(path.join(root, 'data', 'neutts-data', 'base', 'acronyms.txt')));
        const metadata = JSON.parse(fs.readFileSync(path.join(root, 'voices', 'voices.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(metadata), Array.from(SPEAKERS));
        for (const name of SPEAKERS) {
            assert.ok(fs.existsSync(path.join(root, 'voices', name + '.mtv')), 'missing voice file ' + name);
            assert.ok(metadata[name].language);
            assert.ok(metadata[name].transcript);
        }
        assert.ok(SPEAKERS.indexOf('mei') >= 0 && SPEAKERS.indexOf('wei') >= 0 && SPEAKERS.indexOf('hao') >= 0);
    });

    it('rejects invalid constructor options synchronously', () => {
        assert.throws(() => new NeuTTSMini(null), /options must be an object/);
        assert.throws(() => new NeuTTSMini('bad'), /options must be an object/);
        assert.throws(() => new NeuTTSMini({ watermark: true }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_SUPPORTED');
            return true;
        });
        assert.throws(() => new NeuTTSMini({ watermark: 'yes' }), TypeError);
        assert.throws(() => new NeuTTSMini({ neuralEngine: 'invalid' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => new NeuTTSMini({ neuralEngine: 1 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => new NeuTTSMini({ nThreads: 1.5 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => new NeuTTSMini({ seed: -1 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    it('requires local model files for the synchronous constructor', () => {
        const err = helpers.captureError(() => new NeuTTSMini());
        assert.ok(err instanceof NeuttsError);
        assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
        assert.match(err.message, /NeuTTSMini\.open/);

        const missingDir = path.join(helpers.tempDir('neuttsjs-module-'), 'missing');
        const err2 = helpers.captureError(() => new NeuTTSMini({ modelDir: missingDir }));
        assert.ok(err2 instanceof NeuttsError);
        assert.equal(err2.code, 'ERR_NEUTTS_NOT_FOUND');
    });

    it('constructs, exposes properties and closes', { skip: !helpers.hasModel() }, async () => {
        const tts = new NeuTTSMini(helpers.modelOptions({ language: 'en' }));
        try {
            assert.equal(tts.sampleRate, 24000);
            assert.equal(tts.watermarked, false);
            assert.equal(tts.language, 'en');
            assert.equal(tts.compute, 'cpu');
            assert.equal(tts.supportsLanguage('en'), true);
            assert.equal(tts.supportsLanguage('zh'), true);
            assert.equal(tts.supportsLanguage('xx'), false);
            assert.equal(await tts.ready(), tts);
            tts.language = 'zh';
            assert.equal(tts.language, 'zh');
            assert.throws(() => { tts.language = 'xx'; }, (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
                return true;
            });
        } finally {
            tts.close();
        }
    });
});
