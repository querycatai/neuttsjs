const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const native = require('./native');
const {
    NeuttsError,
    CODES,
    translateError,
    invalidArg,
    abortError,
    closedError
} = require('./errors');
const { JobQueue } = require('./queue');
const {
    decodeWav,
    MIN_SAMPLE_RATE,
    MAX_SAMPLE_RATE
} = require('./wav');
const {
    SUPPORTED_LANGUAGES,
    baseLanguage,
    normalizeLanguage
} = require('./languages');
const voices = require('./voices');
const modelFiles = require('./model');
const { WARNING_CODES } = require('./codes');

const SAMPLE_RATE = 24000;
const COMPUTE = ['cpu', 'loading', 'neural-engine'];
const NEURAL_ENGINE = { auto: 0, 'neural-engine': 1, cpu: 2 };
const CUT_SHORT_MESSAGE = 'the audio stopped at the 30 s limit before the end of the text: split the text into shorter calls';
const INTERNAL = Symbol('neutts-internal');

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
                } catch (e) { }
            }
            fs.rmdirSync(dir);
        }
    } catch (e) { }
}

async function callNative(fn) {
    try {
        return await fn();
    } catch (err) {
        throw translateError(err);
    }
}

function normalizeSeed(value) {
    if (typeof value === 'bigint') {
        if (value < 0n || value >= (1n << 64n))
            throw invalidArg('seed must be from 0 to 2^64 - 1');
        return value.toString();
    }
    if (typeof value === 'string') {
        if (!/^\d+$/.test(value))
            throw invalidArg('seed must be from 0 to 2^64 - 1');
        const parsed = BigInt(value);
        if (parsed >= (1n << 64n))
            throw invalidArg('seed must be from 0 to 2^64 - 1');
        return parsed.toString();
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || Math.floor(value) !== value || value < 0 || value > Number.MAX_SAFE_INTEGER)
            throw invalidArg('seed must be from 0 to 2^64 - 1');
        return String(value);
    }
    throw new TypeError('seed must be an integer');
}

function randomSeed() {
    return String(crypto.randomBytes(4).readUInt32LE(0));
}

function checkSampleRate(value, name) {
    if (typeof value !== 'number' || Math.floor(value) !== value ||
        value < MIN_SAMPLE_RATE || value > MAX_SAMPLE_RATE)
        throw invalidArg((name || 'sampleRate') + ' must be an integer from 8000 to 192000');
    return value;
}

function checkText(text, name) {
    if (typeof text !== 'string')
        throw new TypeError((name || 'text') + ' must be a string');
    if (text.indexOf('\0') !== -1)
        throw invalidArg((name || 'text') + ' contains a NUL character');
    return text;
}

function checkSignal(value) {
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'object' || typeof value.aborted !== 'boolean')
        throw new TypeError('signal must be an AbortSignal');
    return value;
}

function cutShortWarnings(cutShort) {
    return cutShort ? [{ code: WARNING_CODES.TEXT_CUT_SHORT, message: CUT_SHORT_MESSAGE }] : [];
}

function buildStreamChunk(samples, words, includeWords) {
    samples = samples || new Float32Array(0);
    const actualWords = includeWords ? (words || []) : [];
    if (samples.length === 0 && actualWords.length === 0)
        return null;
    return { samples, words: actualWords };
}

class AsyncChunkQueue {
    constructor() {
        this._items = [];
        this._waiters = [];
        this._ended = false;
        this._error = null;
    }

    push(value) {
        if (this._ended)
            return;
        const waiter = this._waiters.shift();
        if (waiter)
            waiter.resolve({ value, done: false });
        else
            this._items.push(value);
    }

    end() {
        if (this._ended)
            return;
        this._ended = true;
        while (this._waiters.length)
            this._waiters.shift().resolve({ value: undefined, done: true });
    }

    close(error) {
        if (this._ended)
            return;
        this._ended = true;
        if (error)
            this._error = error;
        this._items.length = 0;
        while (this._waiters.length) {
            const waiter = this._waiters.shift();
            if (error)
                waiter.reject(error);
            else
                waiter.resolve({ value: undefined, done: true });
        }
    }

    fail(error) {
        if (this._ended)
            return;
        this._ended = true;
        this._error = error;
        while (this._waiters.length)
            this._waiters.shift().reject(error);
    }

    next() {
        if (this._items.length)
            return Promise.resolve({ value: this._items.shift(), done: false });
        if (this._ended) {
            if (this._error)
                return Promise.reject(this._error);
            return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve, reject) => {
            this._waiters.push({ resolve, reject });
        });
    }
}

class NeuTTSMini {
    constructor(token, config) {
        if (token !== INTERNAL)
            throw new TypeError('use NeuTTSMini.open(options)');

        this._native = config.native;
        this._modelInfo = config.modelInfo;
        this._modelOptions = config.modelOptions;
        this._dataDir = config.dataDir;
        this._opened = new Set();
        this._added = new Map();
        this._closed = false;
        this._closing = false;
        this._closePromise = null;
        this._queue = config.queue;
        this._languageSupport = Object.create(null);

        for (const code of SUPPORTED_LANGUAGES) {
            if (code === 'ja' && !this._hasJapaneseDictionary()) {
                this._languageSupport[code] = false;
                continue;
            }
            try {
                this._languageSupport[code] = !!this._native.supportsLanguage(code);
            } catch (e) {
                this._languageSupport[code] = false;
            }
        }

        try {
            this._defaultLanguage = this._checkLanguage(config.defaultLanguage);
        } catch (err) {
            try { this._native.close(); } catch (e) { }
            throw err;
        }
    }

    static async open(options) {
        options = options === undefined ? {} : options;
        if (options === null || typeof options !== 'object')
            throw new TypeError('options must be an object');

        if (options.watermark === true)
            throw new NeuttsError('watermark is not supported by this native addon', {
                code: CODES.NOT_SUPPORTED
            });
        if (options.watermark !== undefined && options.watermark !== null && options.watermark !== false)
            throw new TypeError('watermark must be false, true or undefined');

        let threads = 0;
        if (options.threads !== undefined && options.threads !== null) {
            if (typeof options.threads !== 'number' || !Number.isFinite(options.threads) ||
                Math.floor(options.threads) !== options.threads)
                throw invalidArg('threads must be an integer');
            threads = options.threads;
        }

        let compute = 'auto';
        if (options.compute !== undefined && options.compute !== null) {
            if (typeof options.compute !== 'string' ||
                !Object.prototype.hasOwnProperty.call(NEURAL_ENGINE, options.compute))
                throw invalidArg('compute must be "auto", "neural-engine" or "cpu"');
            compute = options.compute;
        }

        const dataDir = options.dataDir || path.join(__dirname, '..', 'data', 'neutts-data');
        if (typeof dataDir !== 'string')
            throw new TypeError('dataDir must be a string');

        const defaultLanguage = options.defaultLanguage === undefined || options.defaultLanguage === null
            ? 'en' : options.defaultLanguage;
        normalizeLanguage(defaultLanguage);

        const queueOptions = options.queue === undefined || options.queue === null ? {} : options.queue;
        if (typeof queueOptions !== 'object')
            throw new TypeError('queue must be an object');
        const queue = new JobQueue(queueOptions);

        const modelOptions = {
            backboneRepo: options.backboneRepo,
            revision: options.revision,
            modelDir: options.modelDir,
            backbonePath: options.backbonePath,
            decoderPath: options.decoderPath,
            encoderPath: options.encoderPath,
            cacheDir: options.cacheDir,
            hfToken: options.hfToken,
            fetchImpl: options.fetchImpl,
            offline: options.offline,
            verify: options.verify
        };
        const modelInfo = await modelFiles.resolveModelFiles(modelOptions);

        const engine = new native.NativeEngine();
        try {
            await callNative(() => engine.open({
                backbonePath: modelInfo.backbonePath,
                decoderPath: modelInfo.decoderPath,
                dataDir,
                nThreads: threads,
                neuralEngine: NEURAL_ENGINE[compute]
            }));
            return new NeuTTSMini(INTERNAL, {
                native: engine,
                modelInfo,
                modelOptions,
                dataDir,
                defaultLanguage,
                queue
            });
        } catch (err) {
            try { engine.close(); } catch (e) { }
            throw translateError(err);
        }
    }

    get sampleRate() {
        return SAMPLE_RATE;
    }

    get watermarked() {
        return false;
    }

    get defaultLanguage() {
        return this._defaultLanguage;
    }

    _ensureOpen() {
        if (this._closed || this._closing)
            throw closedError();
    }

    _runJob(fn, signal) {
        return this._queue.run(async (entry) => {
            entry.onAbort = () => this._cancelNative();
            entry.onClose = () => this._cancelNative();
            this._resetNativeCancel();
            if (entry.closing)
                throw closedError();
            return fn(entry);
        }, signal);
    }

    _resetNativeCancel() {
        try {
            if (this._native)
                this._native.resetCancel();
        } catch (e) { }
    }

    _cancelNative() {
        try {
            if (this._native)
                this._native.cancel();
        } catch (e) { }
    }

    _hasJapaneseDictionary() {
        const candidates = [];
        if (this._modelInfo && this._modelInfo.modelDir)
            candidates.push(path.join(this._modelInfo.modelDir, 'japanese'));
        if (this._modelInfo && this._modelInfo.backbonePath)
            candidates.push(path.join(path.dirname(this._modelInfo.backbonePath), 'japanese'));
        if (this._dataDir)
            candidates.push(path.join(this._dataDir, 'japanese'));
        const seen = new Set();
        for (const dir of candidates) {
            if (seen.has(dir))
                continue;
            seen.add(dir);
            try {
                if (fs.statSync(path.join(dir, 'sys.dic')).isFile())
                    return true;
            } catch (e) { }
        }
        return false;
    }

    _checkLanguage(language) {
        const code = normalizeLanguage(language);
        const base = baseLanguage(code);
        if (base === 'ja' && !this._hasJapaneseDictionary()) {
            throw new NeuttsError(
                'Japanese needs its dictionary folder japanese/sys.dic beside the model files or in dataDir',
                { code: CODES.NOT_FOUND }
            );
        }
        if (!this._languageSupport[base]) {
            throw new NeuttsError("Unsupported language '" + language + "'.", {
                code: CODES.UNSUPPORTED_LANGUAGE
            });
        }
        return code;
    }

    languageInfo(language) {
        if (typeof language !== 'string')
            throw new TypeError('language must be a string');
        let code;
        try {
            code = normalizeLanguage(language);
        } catch (err) {
            return {
                code: null,
                supported: false,
                reason: err && err.code === CODES.INVALID_ARG ? 'invalid-language' : 'unsupported-language'
            };
        }
        const base = baseLanguage(code);
        if (base === 'ja' && !this._hasJapaneseDictionary())
            return { code, supported: false, reason: 'missing-dictionary' };
        if (!this._languageSupport[base])
            return { code, supported: false, reason: 'unsupported-by-model' };
        return { code, supported: true };
    }

    supportsLanguage(language) {
        return this.languageInfo(language).supported;
    }

    compute() {
        this._ensureOpen();
        try {
            return COMPUTE[this._native.compute()] || 'cpu';
        } catch (err) {
            throw translateError(err);
        }
    }

    _computeSafe() {
        try {
            if (this._native)
                return COMPUTE[this._native.compute()] || 'cpu';
        } catch (e) { }
        return 'cpu';
    }

    _resolveVoice(voice, language) {
        if (voice === undefined || voice === null) {
            const base = baseLanguage(language || this._defaultLanguage);
            const match = voices.SPEAKERS.find((name) => {
                const info = voices.metadata[name];
                return info && info.language === base;
            });
            return match || 'amelia';
        }
        if (typeof voice !== 'string')
            throw new TypeError('voice must be a string');
        if (!voices.voiceInfo(voice) && !this._added.has(voice)) {
            const known = voices.SPEAKERS.concat(Array.from(this._added.keys()));
            throw invalidArg("Unknown voice '" + voice + "'. Available voices: " + JSON.stringify(known));
        }
        return voice;
    }

    _request(text, options) {
        this._ensureOpen();
        checkText(text, 'text');
        options = options === undefined ? {} : options;
        if (options === null || typeof options !== 'object')
            throw new TypeError('options must be an object');

        let language = this._defaultLanguage;
        if (options.language !== undefined && options.language !== null)
            language = this._checkLanguage(options.language);
        const voice = this._resolveVoice(options.voice, language);
        const voiceInfo = voices.voiceInfo(voice);
        if (voiceInfo && voiceInfo.language === 'ja')
            this._checkLanguage('ja');

        let seed;
        if (options.seed !== undefined && options.seed !== null)
            seed = normalizeSeed(options.seed);
        else
            seed = randomSeed();

        let includeWords = true;
        if (options.includeWords !== undefined && options.includeWords !== null) {
            if (typeof options.includeWords !== 'boolean')
                throw new TypeError('includeWords must be a boolean');
            includeWords = options.includeWords;
        }

        const signal = checkSignal(options.signal);

        return { text, language, voice, seed, includeWords, signal };
    }

    async _ensureVoiceOpened(voice) {
        if (this._opened.has(voice))
            return;
        const info = voices.voiceInfo(voice);
        if (!info) {
            if (this._added.has(voice)) {
                this._opened.add(voice);
                return;
            }
            throw invalidArg("Unknown voice '" + voice + "'");
        }
        if (info.language === 'ja')
            this._checkLanguage('ja');
        await callNative(() => this._native.openVoice(
            voice, voices.voicePath(voice), info.transcript, info.language));
        this._opened.add(voice);
    }

    async synthesize(text, options) {
        const req = this._request(text, options);

        return this._runJob(async (entry) => {
            await this._ensureVoiceOpened(req.voice);
            if (entry.closing)
                throw closedError();
            if (req.signal && req.signal.aborted)
                throw abortError(req.signal);
            const res = await callNative(() => this._native.synthesize({
                voice: req.voice,
                text: req.text,
                language: req.language,
                seed: req.seed,
                includeWords: req.includeWords
            }));
            const audio = res.audio;
            return {
                audio,
                words: req.includeWords ? res.words : [],
                seed: req.seed,
                cutShort: !!res.cutShort,
                compute: COMPUTE[res.compute] || 'cpu',
                warnings: cutShortWarnings(res.cutShort),
                duration: audio.length / SAMPLE_RATE
            };
        }, req.signal);
    }

    stream(text, options) {
        const req = this._request(text, options);

        const chunkQueue = new AsyncChunkQueue();
        let chunkCount = 0;
        let sampleCount = 0;
        let wordCount = 0;
        let outerAborted = false;
        let abortReason;
        let closedEarly = false;
        let finished = false;
        let nativeSummary = null;

        const controller = new AbortController();
        let resolveSummary;
        let rejectSummary;
        const summaryPromise = new Promise((resolve, reject) => {
            resolveSummary = resolve;
            rejectSummary = reject;
        });
        // A consumer may only iterate and never await result; keep a rejection
        // handler attached without changing what `await stream.result` sees.
        summaryPromise.catch(() => { });

        const abortStream = (reason) => {
            if (outerAborted)
                return;
            outerAborted = true;
            abortReason = reason;
            controller.abort();
            chunkQueue.close();
        };
        const onSignalAbort = () => abortStream(req.signal.reason);
        const removeOuterListener = () => {
            if (req.signal && typeof req.signal.removeEventListener === 'function')
                req.signal.removeEventListener('abort', onSignalAbort);
        };
        if (req.signal) {
            if (req.signal.aborted)
                abortStream(req.signal.reason);
            else if (typeof req.signal.addEventListener === 'function')
                req.signal.addEventListener('abort', onSignalAbort, { once: true });
        }

        const buildSummary = () => {
            const stopped = !!(
                closedEarly ||
                outerAborted ||
                (nativeSummary && nativeSummary.stopped)
            );
            return {
                seed: req.seed,
                cutShort: !!(nativeSummary && nativeSummary.cutShort),
                stopped,
                aborted: outerAborted,
                abortReason,
                chunks: chunkCount,
                samples: sampleCount,
                wordCount,
                compute: nativeSummary ? (COMPUTE[nativeSummary.compute] || 'cpu') : this._computeSafe(),
                warnings: cutShortWarnings(nativeSummary && nativeSummary.cutShort)
            };
        };

        const jobPromise = this._runJob(async (entry) => {
            await this._ensureVoiceOpened(req.voice);
            if (entry.closing)
                throw closedError();
            if (controller.signal.aborted)
                throw abortError(controller.signal);
            return await callNative(() => this._native.synthesizeStream({
                voice: req.voice,
                text: req.text,
                language: req.language,
                seed: req.seed,
                includeWords: req.includeWords
            }, (samples, words) => {
                if (controller.signal.aborted || closedEarly)
                    return false;
                const chunk = buildStreamChunk(samples, words, req.includeWords);
                if (!chunk)
                    return true;
                chunkCount++;
                sampleCount += chunk.samples.length;
                wordCount += chunk.words.length;
                chunkQueue.push(chunk);
                return true;
            }));
        }, controller.signal);

        jobPromise.then(
            (summary) => {
                nativeSummary = summary;
                if (finished)
                    return;
                finished = true;
                removeOuterListener();
                chunkQueue.end();
                resolveSummary(buildSummary());
            },
            (err) => {
                if (finished)
                    return;
                finished = true;
                removeOuterListener();
                if (err && err.code === CODES.ABORTED) {
                    chunkQueue.end();
                    resolveSummary(buildSummary());
                    return;
                }
                chunkQueue.fail(err);
                rejectSummary(err);
            }
        );

        const handle = {
            [Symbol.asyncIterator]() {
                return this;
            },
            next() {
                return chunkQueue.next();
            },
            async return() {
                if (!finished) {
                    closedEarly = true;
                    controller.abort();
                    chunkQueue.close();
                } else {
                    chunkQueue.close();
                }
                return { value: undefined, done: true };
            },
            abort(reason) {
                if (finished) {
                    chunkQueue.close();
                    return;
                }
                abortStream(reason);
            },
            async throw(err) {
                if (!finished) {
                    finished = true;
                    removeOuterListener();
                    closedEarly = true;
                    controller.abort();
                    chunkQueue.close(err);
                    rejectSummary(err);
                } else {
                    chunkQueue.close(err);
                }
                throw err;
            },
            result: summaryPromise
        };
        return handle;
    }

    listVoices() {
        const out = voices.listVoices();
        for (const [id, info] of this._added) {
            out.push(Object.freeze({
                id,
                language: info.language,
                transcript: info.transcript,
                gender: null,
                seconds: null,
                builtin: false
            }));
        }
        return out;
    }

    async addVoice(name, audio, transcript, options) {
        this._ensureOpen();
        options = options === undefined ? {} : options;
        if (options === null || typeof options !== 'object')
            throw new TypeError('options must be an object');

        if (typeof name !== 'string')
            throw new TypeError('name must be a string');
        if (!name)
            throw invalidArg('name must be a non-empty string');
        if (voices.voiceInfo(name))
            throw invalidArg("'" + name + "' is one of the built-in voices: choose another name");
        const text = checkText(transcript, 'transcript');

        let saveAs = options.saveAs;
        if (saveAs !== undefined && saveAs !== null) {
            if (typeof saveAs !== 'string')
                throw new TypeError('saveAs must be a string');
            if (!/\.mtv$/i.test(saveAs))
                throw invalidArg('saveAs must name a .mtv file');
            const folder = path.dirname(path.resolve(saveAs));
            let folderOk = false;
            try { folderOk = fs.statSync(folder).isDirectory(); } catch (e) { }
            if (!folderOk)
                throw new NeuttsError('saveAs: there is no folder ' + folder, { code: CODES.NOT_FOUND });
        }

        let language = this._defaultLanguage;
        if (options.language !== undefined && options.language !== null)
            language = this._checkLanguage(options.language);

        const signal = checkSignal(options.signal);

        if (typeof audio === 'string' && /\.mtv$/i.test(audio)) {
            if (saveAs)
                throw invalidArg('saveAs is for a recording: this voice is in a file already');
            return this._runJob(async () => {
                const bits = await callNative(() => this._native.openVoice(
                    name, audio, text, language));
                this._opened.add(name);
                this._added.set(name, { language, transcript: text });
                return { warnings: voices.openVoiceWarnings(bits) };
            }, signal);
        }

        let samples;
        let sampleRate;
        if (typeof audio === 'string') {
            let data;
            try {
                data = fs.readFileSync(audio);
            } catch (err) {
                throw new NeuttsError('failed to read audio file ' + audio + ': ' + (err && err.message || err), {
                    code: CODES.NOT_FOUND,
                    cause: err
                });
            }
            const wav = decodeWav(data);
            samples = wav.samples;
            sampleRate = wav.sampleRate;
            if (options.sampleRate !== undefined && checkSampleRate(options.sampleRate) !== sampleRate)
                throw invalidArg('options.sampleRate does not match the WAV header');
        } else if (audio instanceof Float32Array) {
            sampleRate = checkSampleRate(options.sampleRate);
            samples = audio;
        } else if (audio && audio.samples instanceof Float32Array) {
            sampleRate = checkSampleRate(audio.sampleRate !== undefined ? audio.sampleRate : options.sampleRate);
            samples = audio.samples;
        } else {
            throw new TypeError('audio must be a Float32Array, a WAV/.mtv path, or an { samples, sampleRate } object');
        }
        if (samples.length === 0)
            throw invalidArg('samples must not be empty');

        const encoderOptions = Object.assign({}, this._modelOptions, {
            encoderPath: options.encoderPath || this._modelOptions.encoderPath
        });
        const encoderPath = await modelFiles.resolveEncoderPath(this._modelInfo, encoderOptions);

        let tempDir = null;
        let outPath = saveAs;
        if (!outPath) {
            tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neuttsjs-'));
            outPath = path.join(tempDir, 'voice.mtv');
        }

        try {
            return await this._runJob(async () => {
                const bits = await callNative(() => this._native.createVoice(
                    name, encoderPath, samples, sampleRate, text, language, outPath));
                this._opened.add(name);
                this._added.set(name, { language, transcript: text });
                return { warnings: voices.warningsFromBits(bits) };
            }, signal);
        } finally {
            if (tempDir)
                removeDirRecursive(tempDir);
        }
    }

    async removeVoice(name) {
        this._ensureOpen();
        if (typeof name !== 'string')
            throw new TypeError('name must be a string');
        if (voices.voiceInfo(name))
            throw invalidArg("'" + name + "' is a built-in voice and cannot be removed");
        if (!this._added.has(name))
            throw invalidArg("'" + name + "' isn't a voice that addVoice added");
        return this._runJob(async () => {
            await callNative(() => this._native.removeVoice(name));
            this._opened.delete(name);
            this._added.delete(name);
        });
    }

    async normalizeText(text, language) {
        this._ensureOpen();
        checkText(text, 'text');
        let lang = this._defaultLanguage;
        if (language !== undefined && language !== null)
            lang = this._checkLanguage(language);
        return this._runJob(async () => callNative(() => this._native.normalize(text, lang)));
    }

    async warmup() {
        await this.synthesize('Warming up.', { language: 'en', includeWords: false });
    }

    async close() {
        if (this._closed)
            return;
        if (this._closing) {
            if (this._closePromise)
                await this._closePromise;
            return;
        }
        this._closing = true;
        const p = (async () => {
            let closeError = null;
            try {
                await this._queue.close();
                if (this._native) {
                    try {
                        this._native.close();
                    } catch (err) {
                        closeError = translateError(err);
                    }
                }
            } finally {
                this._native = null;
                this._opened.clear();
                this._added.clear();
                this._closed = true;
                this._closing = false;
            }
            if (closeError)
                throw closeError;
        })();
        this._closePromise = p;
        return p;
    }
}

module.exports = {
    NeuTTSMini,
    SAMPLE_RATE,
    buildStreamChunk
};
