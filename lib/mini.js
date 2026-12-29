const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { NeuttsError, translateError, invokeNative } = require('./errors');
const { decodeWav, MIN_SAMPLE_RATE, MAX_SAMPLE_RATE } = require('./wav');
const voices = require('./voices');
const modelFiles = require('./model');

const SAMPLE_RATE = 24000;
const NEURAL_ENGINE = { background: 0, wait: 1, off: 2 };
const COMPUTE = ['cpu', 'cpu (neural engine loading)', 'neural engine'];

const CUT_SHORT_MESSAGE = 'the audio stopped at the 30 s limit before the end of the text: split the text into shorter calls';
const OTHER_TRANSCRIPT_MESSAGE = "The transcript doesn't match this voice file, so speech may come out wrong: use the transcript and language the voice was made with.";

const VOICE_WARNINGS = [
    [1, 'A recording under 3 seconds clones the voice less closely; 5 to 8 seconds works best.'],
    [2, 'A long recording slows every request; 5 to 8 seconds is enough.'],
    [4, 'There may be a sound just before the first word or after the last; trimming it can help.'],
    [8, "Some of this voice's word timings may be off."],
    [16, "The transcript doesn't seem to match the recording, or the speech is unclear: check that it has every word they say, and only those."],
    [32, 'The recording is noisy, and the voice will be too: record somewhere quieter.'],
    [64, 'The recording has no sound above 4 kHz, like a phone call, and the voice will sound the same: use a recording made at 16 kHz or more.'],
    [128, 'The recording has a lot of echo, and the voice will too: record closer to the microphone.']
];

class Word {
    constructor(text, start, end) {
        this.text = String(text);
        this.start = start;
        this.end = end;
    }
}

function invalidArg(message) {
    return new NeuttsError(message, { code: 'ERR_NEUTTS_INVALID_ARG' });
}

function requireText(text, name) {
    if (typeof text !== 'string')
        throw new TypeError((name || 'text') + ' must be a string');
    if (text.indexOf('\0') !== -1)
        throw invalidArg((name || 'text') + ' contains a NUL character');
    return text;
}

function checkSampleRate(value) {
    if (typeof value !== 'number' || Math.floor(value) !== value ||
        value < MIN_SAMPLE_RATE || value > MAX_SAMPLE_RATE)
        throw invalidArg('sampleRate must be an integer from 8000 to 192000');
    return value;
}

function checkSeed(value) {
    if (typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'bigint'))
        throw new TypeError('seed must be an integer');
    if (typeof value === 'bigint') {
        if (value < 0n || value >= (1n << 64n))
            throw invalidArg('seed must be from 0 to 2^64 - 1');
        return value;
    }
    if (!Number.isFinite(value) || Math.floor(value) !== value || value < 0 || value > Number.MAX_SAFE_INTEGER)
        throw invalidArg('seed must be from 0 to 2^64 - 1');
    return value;
}

const SCRIPTS = {
    ja: { name: 'Japanese', ranges: [[0x3040, 0x30ff], [0x31f0, 0x31ff], [0xff66, 0xff9f]] },
    ko: { name: 'Korean', ranges: [[0xac00, 0xd7af], [0x1100, 0x11ff], [0x3130, 0x318f]] },
    zh: { name: 'Chinese', ranges: [[0x4e00, 0x9fff], [0x3400, 0x4dbf]] }
};

function baseLanguage(language) {
    return String(language).replace(/_/g, '-').split('-')[0].toLowerCase();
}

function scriptOfCodePoint(cp) {
    for (const key in SCRIPTS) {
        for (const range of SCRIPTS[key].ranges) {
            if (cp >= range[0] && cp <= range[1])
                return key;
        }
    }
    return null;
}

function maybeHintError(err, text, language) {
    if (!(err instanceof NeuttsError) || err.code !== 'ERR_NEUTTS_INVALID_ARG')
        return err;
    if (Object.prototype.hasOwnProperty.call(SCRIPTS, baseLanguage(language)))
        return err;
    const letters = [];
    for (const ch of String(text)) {
        const cp = ch.codePointAt(0);
        if (/\p{L}/u.test(ch))
            letters.push(cp);
    }
    if (letters.length === 0)
        return err;
    const found = new Set();
    let cjk = 0;
    for (const cp of letters) {
        const script = scriptOfCodePoint(cp);
        if (script) {
            found.add(script);
            cjk++;
        }
    }
    if (found.size === 0 || 2 * cjk < letters.length)
        return err;
    const code = Object.keys(SCRIPTS).find((key) => found.has(key));
    const hint = 'it looks ' + SCRIPTS[code].name + ', but the language is "' + language + '"';
    return new NeuttsError(err.message + ' (' + hint + ': pass language="' + code + '")', {
        code: err.code,
        status: err.status,
        cause: err
    });
}

function randomSeed() {
    const bytes = crypto.randomBytes(4);
    return bytes.readUInt32LE(0);
}

function normalizeStreamArgs(options, onChunk) {
    if (typeof options === 'function' && onChunk === undefined)
        return { options: {}, onChunk: options };
    return { options: options || {}, onChunk };
}

function warningsToStrings(bits) {
    const out = [];
    for (let i = 0; i < VOICE_WARNINGS.length; i++) {
        if (bits & VOICE_WARNINGS[i][0])
            out.push(VOICE_WARNINGS[i][1]);
    }
    return out;
}

function removeDirRecursive(dir) {
    try {
        if (fs.rmSync)
            fs.rmSync(dir, { recursive: true, force: true });
        else if (fs.rmdirSync) {
            const entries = fs.readdirSync(dir);
            for (const entry of entries) {
                const p = path.join(dir, entry);
                try {
                    const st = fs.statSync(p);
                    if (st.isDirectory())
                        removeDirRecursive(p);
                    else
                        fs.unlinkSync(p);
                } catch (e) {}
            }
            fs.rmdirSync(dir);
        }
    } catch (e) {}
}

function createNeuTTSMini(native) {
    class NeuTTSMini {
        constructor(options) {
            if (options === undefined)
                options = {};
            if (options === null || typeof options !== 'object')
                throw new TypeError('options must be an object');

            if (options.watermark === true)
                throw new NeuttsError('watermark is not supported by this native addon', {
                    code: 'ERR_NEUTTS_NOT_SUPPORTED'
                });
            if (options.watermark !== undefined && options.watermark !== null && options.watermark !== false)
                throw new TypeError('watermark must be false, true or undefined');

            this._seed = options.seed === undefined || options.seed === null
                ? null : checkSeed(options.seed);
            this.lastSeed = null;
            this.lastCutShort = false;
            this._closed = false;
            this._opened = new Set();
            this._added = new Set();

            if (options.neuralEngine !== undefined && options.neuralEngine !== null) {
                if (typeof options.neuralEngine !== 'string' ||
                    !Object.prototype.hasOwnProperty.call(NEURAL_ENGINE, options.neuralEngine))
                    throw invalidArg('neuralEngine must be "background", "wait" or "off"');
                this._neuralEngine = NEURAL_ENGINE[options.neuralEngine];
            } else {
                this._neuralEngine = NEURAL_ENGINE.background;
            }

            let nThreads = 0;
            if (options.nThreads !== undefined && options.nThreads !== null) {
                if (typeof options.nThreads !== 'number' || !Number.isFinite(options.nThreads) ||
                    Math.floor(options.nThreads) !== options.nThreads)
                    throw invalidArg('nThreads must be an integer');
                nThreads = options.nThreads;
            }

            const dataDir = options.dataDir || path.join(__dirname, '..', 'data', 'neutts-data');
            if (typeof dataDir !== 'string')
                throw new TypeError('dataDir must be a string');
            const language = options.language === undefined || options.language === null
                ? 'en' : options.language;
            this._native = null;
            this._modelOptions = {
                backboneRepo: options.backboneRepo,
                revision: options.revision,
                modelDir: options.modelDir,
                backbonePath: options.backbonePath,
                decoderPath: options.decoderPath,
                encoderPath: options.encoderPath,
                cacheDir: options.cacheDir,
                hfToken: options.hfToken,
                fetchImpl: options.fetchImpl,
                offline: options.offline
            };
            this._modelInfo = options._resolvedModel || modelFiles.resolveLocalModelFiles(this._modelOptions);
            if (!this._modelInfo) {
                throw new NeuttsError(
                    'model files are not available locally; pass backbonePath/decoderPath or modelDir, ' +
                    'or use `await NeuTTSMini.open(options)` to download from Hugging Face',
                    { code: 'ERR_NEUTTS_NOT_FOUND' }
                );
            }
            this._dataDir = dataDir;
            this._native = invokeNative(() => new native.NativeModel({
                backbonePath: this._modelInfo.backbonePath,
                decoderPath: this._modelInfo.decoderPath,
                dataDir,
                nThreads,
                neuralEngine: this._neuralEngine
            }));
            this._language = this._checkLanguage(language);
        }

        static async open(options) {
            if (options === undefined)
                options = {};
            if (options === null || typeof options !== 'object')
                throw new TypeError('options must be an object');
            const resolved = await modelFiles.resolveModelFiles(options);
            return new NeuTTSMini(Object.assign({}, options, { _resolvedModel: resolved }));
        }

        ready() {
            return Promise.resolve(this);
        }

        _ensureOpen() {
            if (this._closed)
                throw new NeuttsError('model is closed', { code: 'ERR_NEUTTS_CLOSED' });
            if (!this._native)
                throw new NeuttsError('model is not open', { code: 'ERR_NEUTTS_CLOSED' });
        }

        get sampleRate() {
            return SAMPLE_RATE;
        }

        get watermarked() {
            return false;
        }

        get compute() {
            this._ensureOpen();
            const value = this._native.compute();
            return COMPUTE[value] || 'cpu';
        }

        get language() {
            return this._language;
        }

        set language(value) {
            const lang = requireText(value, 'language');
            this._ensureOpen();
            this._language = this._checkLanguage(lang);
        }

        static get SPEAKERS() {
            return voices.SPEAKERS;
        }

        static get BACKBONE_FILE() {
            return modelFiles.BACKBONE_FILE;
        }

        static get DECODER_FILE() {
            return modelFiles.DECODER_FILE;
        }

        static get ENCODER_FILE() {
            return modelFiles.ENCODER_FILE;
        }

        _checkLanguage(language) {
            const lang = requireText(language, 'language');
            if (lang.indexOf('-') !== -1) {
                const base = baseLanguage(lang);
                if (base !== 'en')
                    throw new NeuttsError("Unsupported language '" + lang + "'.", {
                        code: 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE'
                    });
            }
            if (!this._native)
                return lang;
            if (!this._native.supportsLanguage(lang))
                throw new NeuttsError("Unsupported language '" + lang + "'.", {
                    code: 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE'
                });
            if (baseLanguage(lang) === 'ja') {
                const candidates = [];
                if (this._modelInfo && this._modelInfo.modelDir)
                    candidates.push(path.join(this._modelInfo.modelDir, 'japanese'));
                if (this._dataDir)
                    candidates.push(path.join(this._dataDir, 'japanese'));
                const found = candidates.some((dir) => {
                    try {
                        return fs.statSync(path.join(dir, 'sys.dic')).isFile();
                    } catch (e) {
                        return false;
                    }
                });
                if (!found) {
                    throw new NeuttsError(
                        'Japanese needs its dictionary folder japanese/sys.dic beside the model files or in dataDir',
                        { code: 'ERR_NEUTTS_NOT_FOUND' }
                    );
                }
            }
            return lang;
        }

        supportsLanguage(language) {
            this._ensureOpen();
            const lang = requireText(language, 'language');
            return !!this._native.supportsLanguage(lang);
        }

        normalise(text, language) {
            this._ensureOpen();
            const input = requireText(text, 'text');
            const lang = language === undefined || language === null
                ? this._language : this._checkLanguage(language);
            return invokeNative(() => this._native.normalise(input, lang));
        }

        _speaker(speaker, language) {
            if (speaker === undefined || speaker === null) {
                const base = baseLanguage(language);
                const match = voices.SPEAKERS.find((name) => {
                    const info = voices.metadata[name];
                    return info && info.language === base;
                });
                speaker = match || 'amelia';
            }
            if (typeof speaker !== 'string')
                throw new TypeError('speaker must be a string');
            if (!voices.voiceInfo(speaker) && !this._added.has(speaker)) {
                const known = voices.SPEAKERS.concat(Array.from(this._added));
                throw invalidArg("Unknown speaker '" + speaker + "'. Available speakers: " + JSON.stringify(known));
            }
            return speaker;
        }

        _open(speaker) {
            if (this._opened.has(speaker))
                return;
            const info = voices.voiceInfo(speaker);
            if (!info) {
                if (this._added.has(speaker))
                    return;
                throw invalidArg("Unknown speaker '" + speaker + "'");
            }
            const file = voices.voicePath(speaker);
            const language = info.language;
            if (language === 'ja')
                this._checkLanguage('ja');
            invokeNative(() => this._native.openVoice(
                speaker, file, info.transcript, language));
            this._opened.add(speaker);
        }

        _request(text, options) {
            this._ensureOpen();
            const input = requireText(text, 'text');
            options = options || {};
            if (typeof options !== 'object')
                throw new TypeError('options must be an object');
            const language = options.language === undefined || options.language === null
                ? this._language : this._checkLanguage(options.language);
            const speaker = this._speaker(options.speaker, language);
            let seed;
            if (options.seed !== undefined && options.seed !== null)
                seed = checkSeed(options.seed);
            else if (this._seed !== null)
                seed = this._seed;
            else
                seed = randomSeed();
            this.lastSeed = seed;
            this._open(speaker);
            return { speaker, text: input, language, seed };
        }

        _synthesize(text, options) {
            const req = this._request(text, options);
            try {
                return this._native.synthesize(req.speaker, req.text, req.language, req.seed);
            } catch (err) {
                throw maybeHintError(translateError(err), req.text, req.language);
            }
        }

        _warnCutShort(cutShort) {
            this.lastCutShort = !!cutShort;
            if (cutShort)
                console.warn(CUT_SHORT_MESSAGE);
        }

        infer(text, options) {
            const res = this._synthesize(text, options);
            this._warnCutShort(res.cutShort);
            return res.samples;
        }

        inferWithWords(text, options) {
            const res = this._synthesize(text, options);
            this._warnCutShort(res.cutShort);
            return { audio: res.samples, words: res.words };
        }

        inferStream(text, options, onChunk) {
            ({ options, onChunk } = normalizeStreamArgs(options, onChunk));
            if (typeof onChunk !== 'function')
                throw new TypeError('onChunk must be a function');
            const req = this._request(text, options);
            let stopped = false;
            let res;
            try {
                res = this._native.synthesizeStream(
                    req.speaker, req.text, req.language, req.seed,
                    (chunk) => {
                        if (stopped)
                            return false;
                        const ret = onChunk(chunk);
                        if (ret === false)
                            stopped = true;
                        return ret;
                    }, null);
            } catch (err) {
                throw maybeHintError(translateError(err), req.text, req.language);
            }
            this._warnCutShort(res.cutShort);
            return {
                seed: req.seed,
                cutShort: !!res.cutShort,
                chunks: res.chunks,
                samples: res.samples,
                wordCount: 0,
                stopped
            };
        }

        inferStreamWithWords(text, options, onChunk) {
            ({ options, onChunk } = normalizeStreamArgs(options, onChunk));
            if (typeof onChunk !== 'function')
                throw new TypeError('onChunk must be a function');
            const req = this._request(text, options);
            const pendingWords = [];
            let stopped = false;
            let res;
            try {
                res = this._native.synthesizeStream(
                    req.speaker, req.text, req.language, req.seed,
                    (chunk) => {
                        if (stopped)
                            return false;
                        const words = pendingWords.splice(0);
                        const ret = onChunk(chunk, words);
                        if (ret === false)
                            stopped = true;
                        return ret;
                    },
                    (word) => {
                        if (!stopped)
                            pendingWords.push(word);
                    });
            } catch (err) {
                throw maybeHintError(translateError(err), req.text, req.language);
            }
            if (!stopped && pendingWords.length > 0)
                onChunk(new Float32Array(0), pendingWords.splice(0));
            this._warnCutShort(res.cutShort);
            return {
                seed: req.seed,
                cutShort: !!res.cutShort,
                chunks: res.chunks,
                samples: res.samples,
                wordCount: res.words,
                stopped
            };
        }

        async addVoice(name, audio, transcript, options) {
            this._ensureOpen();
            options = options === undefined ? {} : options;
            if (typeof options === 'string')
                options = { language: options };
            if (options === null || typeof options !== 'object')
                throw new TypeError('options must be an object');

            if (typeof name !== 'string')
                throw new TypeError('name must be a string');
            if (!name)
                throw invalidArg('name must be a non-empty string');
            if (voices.voiceInfo(name))
                throw invalidArg("'" + name + "' is one of the built-in speakers: choose another name");
            const text = requireText(transcript, 'transcript');

            let saveAs = options.saveAs;
            if (saveAs !== undefined && saveAs !== null) {
                if (typeof saveAs !== 'string')
                    throw new TypeError('saveAs must be a string');
                if (!/\.mtv$/i.test(saveAs))
                    throw invalidArg('saveAs must name a .mtv file');
                const folder = path.dirname(path.resolve(saveAs));
                let folderOk = false;
                try { folderOk = fs.statSync(folder).isDirectory(); } catch (e) {}
                if (!folderOk)
                    throw new NeuttsError('saveAs: there is no folder ' + folder, {
                        code: 'ERR_NEUTTS_NOT_FOUND'
                    });
            }

            const language = options.language === undefined || options.language === null
                ? this._language : this._checkLanguage(options.language);

            if (typeof audio === 'string' && /\.mtv$/i.test(audio)) {
                if (saveAs)
                    throw invalidArg('saveAs is for a recording: this voice is in a file already');
                const warnings = invokeNative(() => this._native.openVoiceEx(
                    name, audio, text, language));
                this._opened.add(name);
                this._added.add(name);
                const strings = warnings ? [OTHER_TRANSCRIPT_MESSAGE] : [];
                return { warnings: strings };
            }

            let samples;
            let sampleRate;
            if (typeof audio === 'string') {
                let data;
                try {
                    data = fs.readFileSync(audio);
                } catch (err) {
                    throw new NeuttsError('failed to read audio file ' + audio + ': ' + (err && err.message || err), {
                        code: 'ERR_NEUTTS_NOT_FOUND',
                        cause: err
                    });
                }
                const wav = decodeWav(data);
                samples = wav.samples;
                sampleRate = wav.sampleRate;
                if (options.sampleRate !== undefined && checkSampleRate(options.sampleRate) !== sampleRate) {
                    // The WAV header governs; an explicit mismatched rate is a mistake.
                    throw invalidArg('options.sampleRate does not match the WAV header');
                }
            } else if (audio instanceof Float32Array) {
                sampleRate = checkSampleRate(options.sampleRate);
                samples = audio;
                if (samples.length === 0)
                    throw invalidArg('samples must not be empty');
            } else if (Array.isArray(audio) && audio.length === 2 &&
                (audio[0] instanceof Float32Array || Array.isArray(audio[0]))) {
                samples = audio[0] instanceof Float32Array ? audio[0] : Float32Array.from(audio[0]);
                sampleRate = checkSampleRate(audio[1]);
                if (samples.length === 0)
                    throw invalidArg('samples must not be empty');
            } else if (audio && audio.samples instanceof Float32Array) {
                sampleRate = checkSampleRate(audio.sampleRate !== undefined ? audio.sampleRate : options.sampleRate);
                samples = audio.samples;
                if (samples.length === 0)
                    throw invalidArg('samples must not be empty');
            } else {
                throw new TypeError('audio must be a Float32Array, a WAV path, a [samples, sampleRate] tuple, or an {samples, sampleRate} object');
            }

            const encoderPath = await modelFiles.resolveEncoderPath(this._modelInfo, Object.assign({}, this._modelOptions, {
                encoderPath: options.encoderPath || this._modelOptions.encoderPath
            }));

            let tempDir = null;
            let outPath = saveAs;
            if (!outPath) {
                tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neuttsjs-'));
                outPath = path.join(tempDir, 'voice.mtv');
            }

            let bits = 0;
            try {
                bits = invokeNative(() => this._native.createVoice(
                    name, encoderPath, samples, sampleRate, text, language, outPath));
            } finally {
                if (tempDir)
                    removeDirRecursive(tempDir);
            }
            this._opened.add(name);
            this._added.add(name);
            return { warnings: warningsToStrings(bits) };
        }

        removeVoice(name) {
            this._ensureOpen();
            if (typeof name !== 'string')
                throw new TypeError('name must be a string');
            if (voices.voiceInfo(name))
                throw invalidArg("'" + name + "' is a built-in speaker and cannot be removed");
            if (!this._added.has(name))
                throw invalidArg("'" + name + "' isn't a voice that addVoice added");
            invokeNative(() => this._native.removeVoice(name));
            this._opened.delete(name);
            this._added.delete(name);
        }

        warmup() {
            this.infer('Warming up.', { language: 'en' });
        }

        close() {
            if (this._closed)
                return;
            if (this._native) {
                invokeNative(() => this._native.close());
                this._native = null;
            }
            this._opened.clear();
            this._added.clear();
            this._closed = true;
        }
    }

    return NeuTTSMini;
}

module.exports = {
    createNeuTTSMini,
    Word,
    SAMPLE_RATE,
    VOICE_WARNINGS,
    CUT_SHORT_MESSAGE,
    OTHER_TRANSCRIPT_MESSAGE,
    warningsToStrings
};
