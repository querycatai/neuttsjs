const fs = require('fs');
const os = require('os');
const path = require('path');

const MODEL_ENV = 'NEUTTS_TEST_MODEL_DIR';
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

function modelDir() {
    return process.env[MODEL_ENV] || '';
}

function hasModel() {
    const dir = modelDir();
    return !!dir &&
        isFile(path.join(dir, BACKBONE_FILE)) &&
        isFile(path.join(dir, DECODER_FILE));
}

function hasEncoder() {
    return hasModel() && isFile(path.join(modelDir(), ENCODER_FILE));
}

function modelOptions(extra) {
    if (!hasModel())
        throw new Error('NEUTTS_TEST_MODEL_DIR does not contain the test model');
    return Object.assign({
        modelDir: modelDir(),
        defaultLanguage: 'en',
        threads: 4,
        compute: 'cpu',
        offline: true
    }, extra || {});
}

async function openModel(extra) {
    const { NeuTTSMini } = require('..');
    return NeuTTSMini.open(modelOptions(extra));
}

function captureError(fn) {
    try {
        fn();
    } catch (err) {
        return err;
    }
    return null;
}

function tempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'neuttsjs-test-'));
}

function removeDir(dir) {
    if (!dir)
        return;
    try {
        if (fs.rmSync)
            fs.rmSync(dir, { recursive: true, force: true });
        else {
            const entries = fs.readdirSync(dir);
            for (const entry of entries) {
                const p = path.join(dir, entry);
                const st = fs.statSync(p);
                if (st.isDirectory())
                    removeDir(p);
                else
                    fs.unlinkSync(p);
            }
            fs.rmdirSync(dir);
        }
    } catch (e) { }
}

function wrapInt24(v) {
    if (v > 0x7fffff) v = 0x7fffff;
    if (v < -0x800000) v = -0x800000;
    if (v < 0) v += 0x1000000;
    return v;
}

function makeWav(values, options) {
    options = options || {};
    const sampleRate = options.sampleRate || 16000;
    const channels = options.channels || 1;
    const bits = options.bits || 16;
    const format = options.format || 1;
    const frames = Math.floor(values.length / channels);
    const bytesPerSample = bits / 8;
    const dataSize = frames * channels * bytesPerSample;
    const bytes = new Uint8Array(44 + dataSize);
    const view = new DataView(bytes.buffer);
    const writeStr = (offset, text) => {
        for (let i = 0; i < text.length; i++)
            view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * bytesPerSample, true);
    view.setUint16(32, channels * bytesPerSample, true);
    view.setUint16(34, bits, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < frames * channels; i++) {
        let v = values[i];
        if (format === 3) {
            if (bits === 32) {
                view.setFloat32(offset, v, true);
                offset += 4;
            } else {
                view.setFloat64(offset, v, true);
                offset += 8;
            }
        } else if (bits === 8) {
            view.setUint8(offset, Math.max(0, Math.min(255, Math.round(v * 127 + 128))));
            offset += 1;
        } else if (bits === 16) {
            view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(v * 32767))), true);
            offset += 2;
        } else if (bits === 24) {
            const raw = wrapInt24(Math.round(v * 8388607));
            view.setUint8(offset, raw & 0xff);
            view.setUint8(offset + 1, (raw >> 8) & 0xff);
            view.setUint8(offset + 2, (raw >> 16) & 0xff);
            offset += 3;
        } else if (bits === 32) {
            view.setInt32(offset, Math.max(-2147483648, Math.min(2147483647, Math.round(v * 2147483647))), true);
            offset += 4;
        }
    }
    return bytes;
}

function writeFileBytes(file, bytes) {
    fs.writeFileSync(file, Buffer.from(bytes));
    return file;
}

function writeWavFile(dir, name, values, options) {
    return writeFileBytes(path.join(dir, name), makeWav(values, options));
}

function concatFloat32(chunks) {
    let total = 0;
    for (const chunk of chunks)
        total += chunk.length;
    const out = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

function hashSamples(samples) {
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset || 0, samples.byteLength);
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
        hash ^= bytes[i];
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function fixturePath(name) {
    return path.join(__dirname, 'fixtures', name);
}

module.exports = {
    hasModel,
    hasEncoder,
    openModel,
    captureError,
    tempDir,
    removeDir,
    makeWav,
    writeWavFile,
    writeFileBytes,
    concatFloat32,
    hashSamples,
    fixturePath,
    isFile
};
