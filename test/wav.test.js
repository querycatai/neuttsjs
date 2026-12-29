const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');

const { decodeWav, encodeWav, NeuttsError } = require('..');
const helpers = require('./helpers');

function almostEqual(actual, expected, epsilon) {
    epsilon = epsilon === undefined ? 0.02 : epsilon;
    assert.ok(Math.abs(actual - expected) <= epsilon, actual + ' != ' + expected);
}

describe('wav codec', () => {
    it('decodes PCM16 mono', () => {
        const wav = decodeWav(helpers.makeWav([0, 0.5, -0.5, 1], { sampleRate: 16000, bits: 16 }));
        assert.equal(wav.sampleRate, 16000);
        assert.equal(wav.channels, 1);
        assert.equal(wav.bitsPerSample, 16);
        assert.equal(wav.samples.length, 4);
        almostEqual(wav.samples[0], 0);
        almostEqual(wav.samples[1], 0.5);
        almostEqual(wav.samples[2], -0.5);
        almostEqual(wav.samples[3], 1);
    });

    it('decodes 8/24/32-bit PCM and float32/float64', () => {
        const values = [0.25, -0.5, 0.75];
        const pcm8 = decodeWav(helpers.makeWav(values, { bits: 8, format: 1 }));
        assert.equal(pcm8.samples.length, 3);
        almostEqual(pcm8.samples[0], 0.25, 0.02);
        const pcm24 = decodeWav(helpers.makeWav(values, { bits: 24, format: 1 }));
        almostEqual(pcm24.samples[1], -0.5, 0.001);
        const pcm32 = decodeWav(helpers.makeWav(values, { bits: 32, format: 1 }));
        almostEqual(pcm32.samples[2], 0.75, 0.001);
        const f32 = decodeWav(helpers.makeWav(values, { bits: 32, format: 3 }));
        almostEqual(f32.samples[0], 0.25, 0.0001);
        const f64 = decodeWav(helpers.makeWav(values, { bits: 64, format: 3 }));
        almostEqual(f64.samples[2], 0.75, 0.0001);
    });

    it('downmixes stereo to mono', () => {
        const wav = decodeWav(helpers.makeWav([1, -1, 0.5, 0], { channels: 2, bits: 16 }));
        assert.equal(wav.channels, 2);
        assert.equal(wav.samples.length, 2);
        almostEqual(wav.samples[0], 0, 0.001);
        almostEqual(wav.samples[1], 0.25, 0.001);
    });

    it('accepts ArrayBuffer and Buffer inputs', () => {
        const bytes = helpers.makeWav([0.1, 0.2], { bits: 16 });
        assert.equal(decodeWav(bytes).samples.length, 2);
        assert.equal(decodeWav(bytes.buffer).samples.length, 2);
        assert.equal(decodeWav(Buffer.from(bytes)).samples.length, 2);
    });

    it('rejects malformed or unsupported files', () => {
        const base = helpers.makeWav([0.1, 0.2]);
        const wrongHeader = new Uint8Array(base);
        wrongHeader[0] = 0;
        assert.throws(() => decodeWav(wrongHeader), /RIFF\/WAVE/);
        assert.throws(() => decodeWav(new Uint8Array(4)), /too short/);

        const truncated = new Uint8Array(base.length - 2);
        truncated.set(base.slice(0, truncated.length));
        assert.throws(() => decodeWav(truncated), /truncated/);

        const badRate = helpers.makeWav([0.1], { sampleRate: 4000, bits: 16 });
        assert.throws(() => decodeWav(badRate), /sample rate/);

        const badFormat = helpers.makeWav([0.1], { format: 7, bits: 16 });
        assert.throws(() => decodeWav(badFormat), /unsupported audio format/);

        const badBits = helpers.makeWav([0.1], { bits: 12, format: 1 });
        assert.throws(() => decodeWav(badBits), /unsupported PCM bits/);

        const noFrames = helpers.makeWav([], { bits: 16 });
        assert.throws(() => decodeWav(noFrames), /no sample frames/);
    });

    it('decodes the bundled fixture WAV', () => {
        const data = fs.readFileSync(helpers.fixturePath('greta.wav'));
        const wav = decodeWav(data);
        assert.ok(wav.samples.length > 16000);
        assert.ok(wav.sampleRate >= 8000 && wav.sampleRate <= 192000);
    });

    it('encodes 16-bit PCM and round-trips through decodeWav', () => {
        const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 0.123456]);
        const bytes = encodeWav(samples);
        assert.ok(bytes instanceof Uint8Array);
        assert.equal(bytes.length, 44 + samples.length * 2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        assert.equal(view.getUint16(20, true), 1);
        assert.equal(view.getUint16(22, true), 1);
        assert.equal(view.getUint32(24, true), 24000);
        assert.equal(view.getUint16(34, true), 16);
        const decoded = decodeWav(bytes);
        assert.equal(decoded.sampleRate, 24000);
        assert.equal(decoded.channels, 1);
        assert.equal(decoded.bitsPerSample, 16);
        assert.equal(decoded.samples.length, samples.length);
        for (let i = 0; i < samples.length; i++)
            almostEqual(decoded.samples[i], samples[i], 1 / 32767 + 1e-6);
    });

    it('encodes 32-bit float and round-trips tightly', () => {
        const samples = new Float32Array([0.25, -0.5, 0.75, 0.1]);
        const bytes = encodeWav(samples, { sampleRate: 16000, format: 'f32le' });
        assert.equal(bytes.length, 44 + samples.length * 4);
        const decoded = decodeWav(bytes);
        assert.equal(decoded.sampleRate, 16000);
        assert.equal(decoded.bitsPerSample, 32);
        for (let i = 0; i < samples.length; i++)
            almostEqual(decoded.samples[i], samples[i], 1e-7);
    });

    it('clips out-of-range and non-finite samples', () => {
        const bytes = encodeWav(new Float32Array([-2, 2, NaN, Infinity, -Infinity]));
        const decoded = decodeWav(bytes);
        assert.equal(decoded.samples.length, 5);
        for (let i = 0; i < decoded.samples.length; i++) {
            assert.ok(Number.isFinite(decoded.samples[i]));
            assert.ok(decoded.samples[i] >= -1 && decoded.samples[i] <= 1);
        }
        almostEqual(decoded.samples[0], -1, 0.001);
        almostEqual(decoded.samples[1], 1, 0.001);
        almostEqual(decoded.samples[2], 0, 0.001);
    });

    it('encodes empty input as an empty WAV and validates options', () => {
        const bytes = encodeWav(new Float32Array(0));
        assert.equal(bytes.length, 44);
        assert.throws(() => decodeWav(bytes), /no sample frames/);
        assert.throws(() => encodeWav(new Float32Array([0.1]), { sampleRate: 4000 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => encodeWav(new Float32Array([0.1]), { sampleRate: 1.5 }), /sampleRate/);
        assert.throws(() => encodeWav(new Float32Array([0.1]), { format: 'mp3' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => encodeWav([0.1]), TypeError);
        assert.throws(() => encodeWav(new Float32Array([0.1]), null), /options must be an object/);
    });
});
