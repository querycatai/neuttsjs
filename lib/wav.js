const { NeuttsError } = require('./errors');

const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 192000;
const DEFAULT_SAMPLE_RATE = 24000;

function invalidWav(message) {
    return new NeuttsError('invalid WAV audio: ' + message, {
        code: 'ERR_NEUTTS_INVALID_ARG'
    });
}

function invalidEncode(message) {
    return new NeuttsError(message, {
        code: 'ERR_NEUTTS_INVALID_ARG'
    });
}

function asBytes(input) {
    if (input instanceof Uint8Array)
        return input;
    if (input instanceof ArrayBuffer)
        return new Uint8Array(input);
    if (input && input.buffer instanceof ArrayBuffer)
        return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    throw invalidWav('expected a Buffer, Uint8Array or ArrayBuffer');
}

function fourcc(view, offset) {
    return String.fromCharCode(
        view.getUint8(offset),
        view.getUint8(offset + 1),
        view.getUint8(offset + 2),
        view.getUint8(offset + 3)
    );
}

function decodeWav(input) {
    const bytes = asBytes(input);
    if (bytes.byteLength < 12)
        throw invalidWav('file is too short');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (fourcc(view, 0) !== 'RIFF' || fourcc(view, 8) !== 'WAVE')
        throw invalidWav('missing RIFF/WAVE header');

    let format = null;
    let dataOffset = -1;
    let dataLength = 0;
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
        const id = fourcc(view, offset);
        const size = view.getUint32(offset + 4, true);
        const payload = offset + 8;
        if (payload + size > bytes.byteLength)
            throw invalidWav('truncated ' + id + ' chunk');
        if (id === 'fmt ') {
            if (size < 16)
                throw invalidWav('short fmt chunk');
            let audioFormat = view.getUint16(payload, true);
            if (audioFormat === 0xfffe) {
                if (size < 40)
                    throw invalidWav('short WAVE_FORMAT_EXTENSIBLE fmt chunk');
                audioFormat = view.getUint16(payload + 24, true);
            }
            const channels = view.getUint16(payload + 2, true);
            const sampleRate = view.getUint32(payload + 4, true);
            const bitsPerSample = view.getUint16(payload + 14, true);
            format = { audioFormat, channels, sampleRate, bitsPerSample };
        } else if (id === 'data' && dataOffset < 0) {
            dataOffset = payload;
            dataLength = size;
        }
        offset = payload + size + (size & 1);
    }

    if (!format)
        throw invalidWav('missing fmt chunk');
    if (dataOffset < 0)
        throw invalidWav('missing data chunk');
    if (format.channels < 1)
        throw invalidWav('channel count must be at least 1');
    if (format.sampleRate < MIN_SAMPLE_RATE || format.sampleRate > MAX_SAMPLE_RATE)
        throw invalidWav('sample rate must be between 8000 and 192000 Hz');

    const { audioFormat, channels, bitsPerSample } = format;
    let bytesPerSample;
    let readSample;
    if (audioFormat === 1) {
        if (bitsPerSample === 8) {
            bytesPerSample = 1;
            readSample = (o) => (view.getUint8(o) - 128) / 128;
        } else if (bitsPerSample === 16) {
            bytesPerSample = 2;
            readSample = (o) => view.getInt16(o, true) / 32768;
        } else if (bitsPerSample === 24) {
            bytesPerSample = 3;
            readSample = (o) => {
                let v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
                if (v & 0x800000)
                    v |= ~0xffffff;
                return v / 8388608;
            };
        } else if (bitsPerSample === 32) {
            bytesPerSample = 4;
            readSample = (o) => view.getInt32(o, true) / 2147483648;
        } else {
            throw invalidWav('unsupported PCM bits per sample: ' + bitsPerSample);
        }
    } else if (audioFormat === 3) {
        if (bitsPerSample === 32) {
            bytesPerSample = 4;
            readSample = (o) => view.getFloat32(o, true);
        } else if (bitsPerSample === 64) {
            bytesPerSample = 8;
            readSample = (o) => view.getFloat64(o, true);
        } else {
            throw invalidWav('unsupported float bits per sample: ' + bitsPerSample);
        }
    } else {
        throw invalidWav('unsupported audio format: ' + audioFormat);
    }

    const frameSize = bytesPerSample * channels;
    const frames = Math.floor(dataLength / frameSize);
    if (frames <= 0)
        throw invalidWav('no sample frames');

    const samples = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame++) {
        const base = dataOffset + frame * frameSize;
        let sum = 0;
        for (let channel = 0; channel < channels; channel++)
            sum += readSample(base + channel * bytesPerSample);
        samples[frame] = sum / channels;
    }

    return {
        samples,
        sampleRate: format.sampleRate,
        channels,
        bitsPerSample
    };
}

function writeFourcc(view, offset, text) {
    for (let i = 0; i < 4; i++)
        view.setUint8(offset + i, text.charCodeAt(i));
}

function clampSample(v) {
    if (!Number.isFinite(v))
        return 0;
    if (v < -1)
        return -1;
    if (v > 1)
        return 1;
    return v;
}

function encodeWav(samples, options) {
    if (!(samples instanceof Float32Array))
        throw new TypeError('samples must be a Float32Array');
    options = options === undefined ? {} : options;
    if (options === null || typeof options !== 'object')
        throw new TypeError('options must be an object');

    let sampleRate = DEFAULT_SAMPLE_RATE;
    if (options.sampleRate !== undefined && options.sampleRate !== null) {
        if (typeof options.sampleRate !== 'number' || Math.floor(options.sampleRate) !== options.sampleRate ||
            options.sampleRate < MIN_SAMPLE_RATE || options.sampleRate > MAX_SAMPLE_RATE)
            throw invalidEncode('sampleRate must be an integer from 8000 to 192000');
        sampleRate = options.sampleRate;
    }

    const format = options.format === undefined || options.format === null ? 'pcm16' : options.format;
    if (format !== 'pcm16' && format !== 'f32le')
        throw invalidEncode("format must be 'pcm16' or 'f32le'");

    const bitsPerSample = format === 'pcm16' ? 16 : 32;
    const bytesPerSample = bitsPerSample / 8;
    const dataSize = samples.length * bytesPerSample;
    const bytes = new Uint8Array(44 + dataSize);
    const view = new DataView(bytes.buffer);

    writeFourcc(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeFourcc(view, 8, 'WAVE');
    writeFourcc(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format === 'pcm16' ? 1 : 3, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * bytesPerSample, true);
    view.setUint16(32, bytesPerSample, true);
    view.setUint16(34, bitsPerSample, true);
    writeFourcc(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
        const v = clampSample(samples[i]);
        if (format === 'pcm16') {
            view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(v * 32768))), true);
            offset += 2;
        } else {
            view.setFloat32(offset, v, true);
            offset += 4;
        }
    }
    return bytes;
}

module.exports = {
    decodeWav,
    encodeWav,
    DEFAULT_SAMPLE_RATE,
    MIN_SAMPLE_RATE,
    MAX_SAMPLE_RATE
};
