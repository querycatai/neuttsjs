const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { NeuttsError, decodeWav } = require('..');
const voicesLib = require('../lib/voices');
const helpers = require('./helpers');

const GRETA_TRANSCRIPT = 'Es wurde eine Untersuchung zur Aufklärung des Unfalls eingeleitet.';

describe('voices', () => {
    let tts;
    let temp;
    before(async () => {
        temp = helpers.tempDir('neuttsjs-voice-');
        if (helpers.hasModel())
            tts = await helpers.openModel({ defaultLanguage: 'en' });
    });
    after(async () => {
        if (tts)
            await tts.close();
        helpers.removeDir(temp);
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);
    const encoderIt = (name, fn) => it(name, { skip: !helpers.hasModel() || !helpers.hasEncoder() }, fn);

    it('maps warning bits to structured codes and messages', () => {
        const all = voicesLib.warningsFromBits(0xff);
        assert.equal(all.length, voicesLib.VOICE_WARNINGS.length);
        assert.deepStrictEqual(all.map((w) => w.code), [
            'VOICE_SHORT', 'VOICE_LONG', 'VOICE_EDGE_NOISE', 'VOICE_TIMING',
            'VOICE_TRANSCRIPT', 'VOICE_NOISY', 'VOICE_PHONE', 'VOICE_ECHO'
        ]);
        assert.deepStrictEqual(voicesLib.warningsFromBits(0), []);
        assert.equal(voicesLib.warningsFromBits(1)[0].code, 'VOICE_SHORT');
        assert.equal(typeof voicesLib.warningsFromBits(1)[0].message, 'string');
        const open = voicesLib.openVoiceWarnings(16);
        assert.equal(open.length, 1);
        assert.equal(open[0].code, 'VOICE_TRANSCRIPT_MISMATCH');
        assert.equal(open[0].message, voicesLib.OTHER_TRANSCRIPT_MESSAGE);
        assert.deepStrictEqual(voicesLib.openVoiceWarnings(0), []);
    });

    modelIt('lists built-in voices and validates add/remove names', async () => {
        const builtins = tts.listVoices().filter((v) => v.builtin);
        assert.equal(builtins.length, 22);
        assert.ok(builtins.some((v) => v.id === 'mei' && v.language === 'zh' && v.gender === 'female'));
        const a = await tts.synthesize('Hello from a built-in voice.', { voice: 'amelia', seed: 1993, includeWords: true });
        assert.ok(a.audio.length > 0);
        assert.ok(a.words.length > 0);
        const zh = await tts.synthesize('你好，来自内置音色。', { voice: 'mei', language: 'zh', seed: 1993, includeWords: true });
        assert.ok(zh.audio.length > 0);
        assert.ok(zh.words.length > 0);

        await assert.rejects(() => tts.addVoice('', null, GRETA_TRANSCRIPT), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        await assert.rejects(() => tts.addVoice(123, null, GRETA_TRANSCRIPT), TypeError);
        await assert.rejects(() => tts.addVoice('amelia', null, GRETA_TRANSCRIPT), /built-in/);
        await assert.rejects(() => tts.addVoice('bad-save', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            saveAs: path.join(temp, 'voice.wav')
        }), /\.mtv/);
        await assert.rejects(() => tts.addVoice('bad-folder', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            saveAs: path.join(temp, 'missing-dir', 'voice.mtv')
        }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            return true;
        });
        await assert.rejects(() => tts.addVoice('bad-audio', 123, GRETA_TRANSCRIPT), TypeError);
        await assert.rejects(() => tts.addVoice('bad-wav', path.join(temp, 'missing.wav'), GRETA_TRANSCRIPT), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            return true;
        });
        await assert.rejects(() => tts.removeVoice('amelia'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        await assert.rejects(() => tts.removeVoice('never-added'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    encoderIt('clones a voice from WAV, saves and reloads .mtv', async () => {
        const saved = path.join(temp, 'greta.mtv');
        const result = await tts.addVoice('greta-wav', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: saved
        });
        assert.ok(Array.isArray(result.warnings));
        assert.equal(result.warnings.length, 0);
        assert.ok(fs.statSync(saved).size > 1000);
        const listed = tts.listVoices().find((v) => v.id === 'greta-wav');
        assert.ok(listed);
        assert.equal(listed.builtin, false);
        assert.equal(listed.language, 'de');
        const audio = await tts.synthesize('Hello from a cloned voice.', {
            voice: 'greta-wav', language: 'en', seed: 1993, includeWords: false
        });
        assert.ok(audio.audio.length > 0);

        const second = await tts.addVoice('greta-mtv', saved, GRETA_TRANSCRIPT, { language: 'de' });
        assert.deepStrictEqual(second.warnings, []);
        assert.ok((await tts.synthesize('Hello from the reloaded voice.', {
            voice: 'greta-mtv', language: 'en', seed: 1993, includeWords: false
        })).audio.length > 0);

        await tts.removeVoice('greta-wav');
        await tts.removeVoice('greta-mtv');
        await assert.rejects(() => tts.synthesize('hello', { voice: 'greta-wav' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });

        const mismatch = await tts.addVoice('greta-mismatch', saved, 'Wrong transcript words here.', { language: 'de' });
        assert.ok(mismatch.warnings.some((w) => w.code === 'VOICE_TRANSCRIPT_MISMATCH'));
        await tts.removeVoice('greta-mismatch');
    });

    encoderIt('clones a voice from Float32Array and object forms', async () => {
        const wav = decodeWav(fs.readFileSync(helpers.fixturePath('greta.wav')));
        const raw = await tts.addVoice('greta-raw', wav.samples, GRETA_TRANSCRIPT, {
            sampleRate: wav.sampleRate,
            language: 'de'
        });
        assert.ok(Array.isArray(raw.warnings));
        assert.ok((await tts.synthesize('Hello from raw samples.', {
            voice: 'greta-raw', language: 'en', seed: 1993, includeWords: false
        })).audio.length > 0);
        await tts.removeVoice('greta-raw');

        const obj = await tts.addVoice('greta-obj', { samples: wav.samples, sampleRate: wav.sampleRate }, GRETA_TRANSCRIPT, {
            language: 'de'
        });
        assert.ok(Array.isArray(obj.warnings));
        assert.ok((await tts.synthesize('Hello from object samples.', {
            voice: 'greta-obj', language: 'en', seed: 1993, includeWords: false
        })).audio.length > 0);
        await tts.removeVoice('greta-obj');
    });

    encoderIt('rejects invalid audio, saveAs combinations and missing encoders', async () => {
        const mtv = path.join(temp, 'greta-errors.mtv');
        await tts.addVoice('greta-for-errors', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: mtv
        });
        await tts.removeVoice('greta-for-errors');

        await assert.rejects(() => tts.addVoice('mtv-save', mtv, GRETA_TRANSCRIPT, {
            language: 'de',
            saveAs: path.join(temp, 'other.mtv')
        }), /saveAs is for a recording/);

        await assert.rejects(() => tts.addVoice('missing-encoder', helpers.fixturePath('greta.wav'), GRETA_TRANSCRIPT, {
            language: 'de',
            encoderPath: path.join(temp, 'missing-encoder.gguf')
        }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_NOT_FOUND');
            return true;
        });

        const badWav = helpers.writeWavFile(temp, 'bad.wav', [0.1, 0.2], { bits: 16 });
        await assert.rejects(() => tts.addVoice('bad-wav-content', badWav, GRETA_TRANSCRIPT, { sampleRate: 44100 }), /sampleRate/);
        await assert.rejects(() => tts.addVoice('empty-samples', new Float32Array(0), GRETA_TRANSCRIPT, { sampleRate: 16000 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });
});
