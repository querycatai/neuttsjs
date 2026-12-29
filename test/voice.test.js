const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { NeuTTSMini, NeuttsError } = require('..');
const { decodeWav } = require('../lib/wav');
const { warningsToStrings, VOICE_WARNINGS, OTHER_TRANSCRIPT_MESSAGE } = require('../lib/mini');
const helpers = require('./helpers');

const GRETA_TRANSCRIPT = 'Es wurde eine Untersuchung zur Aufkl\u00e4rung des Unfalls eingeleitet.';

describe('voice', () => {
    let tts;
    let temp;
    before(() => {
        temp = helpers.tempDir('neuttsjs-voice-');
        if (helpers.hasModel())
            tts = new NeuTTSMini(helpers.modelOptions({ language: 'en', seed: 1993 }));
    });
    after(() => {
        if (tts)
            tts.close();
        helpers.removeDir(temp);
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);
    const encoderIt = (name, fn) => it(name, {
        skip: !helpers.hasModel() || !helpers.hasEncoder()
    }, fn);

    it('maps warning bits to readable messages', () => {
        const all = warningsToStrings(0xff);
        assert.equal(all.length, VOICE_WARNINGS.length);
        assert.deepStrictEqual(warningsToStrings(0), []);
        assert.equal(warningsToStrings(1)[0], VOICE_WARNINGS[0][1]);
        assert.equal(warningsToStrings(128).length, 1);
    });

    modelIt('uses built-in voices and rejects unknown or built-in removal', () => {
        const en = tts.inferWithWords('Hello from a built-in voice.', { speaker: 'amelia', seed: 1993 });
        assert.ok(en.audio.length > 0);
        const zh = tts.inferWithWords('你好，来自内置音色。', { speaker: 'mei', language: 'zh', seed: 1993 });
        assert.ok(zh.audio.length > 0);
        assert.ok(zh.words.length > 0);
        assert.throws(() => tts.removeVoice('amelia'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => tts.infer('hello', { speaker: 'nobody' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    encoderIt('clones a voice from a WAV file, saves and reloads the .mtv', async () => {
        const input = helpers.fixturePath('greta.wav');
        const saved = path.join(temp, 'greta.mtv');
        const result = await tts.addVoice('greta-wav', input, GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: saved
        });
        assert.ok(Array.isArray(result.warnings));
        assert.ok(fs.statSync(saved).size > 1000);
        const audio = tts.infer('Hello from a cloned voice.', { speaker: 'greta-wav', language: 'en', seed: 1993 });
        assert.ok(audio.length > 0);

        const second = await tts.addVoice('greta-mtv', saved, GRETA_TRANSCRIPT, { language: 'de' });
        assert.ok(Array.isArray(second.warnings));
        assert.ok(tts.infer('Hello from the reloaded voice.', { speaker: 'greta-mtv', language: 'en', seed: 1993 }).length > 0);

        tts.removeVoice('greta-wav');
        tts.removeVoice('greta-mtv');
        assert.throws(() => tts.infer('hello', { speaker: 'greta-wav' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    encoderIt('clones a voice from raw Float32Array samples and a tuple', async () => {
        const wav = decodeWav(fs.readFileSync(helpers.fixturePath('greta.wav')));
        const result = await tts.addVoice('greta-raw', wav.samples, GRETA_TRANSCRIPT, {
            sampleRate: wav.sampleRate,
            language: 'de'
        });
        assert.ok(Array.isArray(result.warnings));
        assert.ok(tts.infer('Hello from raw samples.', { speaker: 'greta-raw', language: 'en', seed: 1993 }).length > 0);
        tts.removeVoice('greta-raw');

        const tuple = await tts.addVoice('greta-tuple', [wav.samples, wav.sampleRate], GRETA_TRANSCRIPT, {
            language: 'de'
        });
        assert.ok(Array.isArray(tuple.warnings));
        assert.ok(tts.infer('Hello from tuple samples.', { speaker: 'greta-tuple', language: 'en', seed: 1993 }).length > 0);
        tts.removeVoice('greta-tuple');
    });

    encoderIt('opens an existing .mtv as audio and warns on transcript mismatch', async () => {
        const saved = path.join(temp, 'greta-open.mtv');
        await tts.addVoice('seed-copy', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: saved
        });
        tts.removeVoice('seed-copy');
        const opened = await tts.addVoice('greta-open', saved, GRETA_TRANSCRIPT, { language: 'de' });
        assert.ok(Array.isArray(opened.warnings));
        assert.ok(tts.infer('Hello from opened mtv.', { speaker: 'greta-open', language: 'en', seed: 1993 }).length > 0);

        const mismatch = await tts.addVoice('greta-mismatch', saved, 'Wrong transcript words here.', { language: 'de' });
        assert.ok(mismatch.warnings.indexOf(OTHER_TRANSCRIPT_MESSAGE) >= 0);
        tts.removeVoice('greta-open');
        tts.removeVoice('greta-mismatch');
    });

    modelIt('validates addVoice names, saveAs paths and audio types', async () => {
        await assert.rejects(
            () => tts.addVoice('', null, GRETA_TRANSCRIPT),
            (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            }
        );
        await assert.rejects(
            () => tts.addVoice(123, null, GRETA_TRANSCRIPT),
            TypeError
        );
        await assert.rejects(
            () => tts.addVoice('amelia', null, GRETA_TRANSCRIPT),
            /built-in speakers/
        );
        await assert.rejects(
            () => tts.addVoice('bad-save', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
                saveAs: path.join(temp, 'voice.wav')
            }),
            /\.mtv/
        );
        await assert.rejects(
            () => tts.addVoice('bad-folder', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
                saveAs: path.join(temp, 'missing-dir', 'voice.mtv')
            }),
            (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            }
        );
        await assert.rejects(
            () => tts.addVoice('bad-audio', 123, GRETA_TRANSCRIPT),
            TypeError
        );
        await assert.rejects(
            () => tts.addVoice('bad-wav', path.join(temp, 'missing.wav'), GRETA_TRANSCRIPT),
            (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            }
        );
        const badWav = helpers.writeWavFile(temp, 'bad.wav', [0.1, 0.2], { bits: 16 });
        await assert.rejects(
            () => tts.addVoice('bad-wav-content', badWav, GRETA_TRANSCRIPT, { sampleRate: 44100 }),
            /sampleRate/
        );
    });

    encoderIt('rejects a missing explicit encoder and invalid .mtv/saveAs combinations', async () => {
        const mtv = path.join(temp, 'greta.mtv');
        await tts.addVoice('greta-for-errors', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: mtv
        });
        tts.removeVoice('greta-for-errors');

        await assert.rejects(
            () => tts.addVoice('mtv-save', mtv, GRETA_TRANSCRIPT, {
                language: 'de',
                saveAs: path.join(temp, 'other.mtv')
            }),
            /saveAs is for a recording/
        );
        await assert.rejects(
            () => tts.addVoice('missing-encoder', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
                language: 'de',
                encoderPath: path.join(temp, 'missing-encoder.gguf')
            }),
            (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
                return true;
            }
        );
    });
});
