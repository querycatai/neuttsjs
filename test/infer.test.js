const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const { NeuTTSMini, NeuttsError } = require('..');
const helpers = require('./helpers');

describe('infer', () => {
    let tts;
    before(() => {
        if (helpers.hasModel())
            tts = new NeuTTSMini(helpers.modelOptions({ language: 'en', seed: 1993 }));
    });
    after(() => {
        if (tts)
            tts.close();
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('returns deterministic Float32Array audio for the same seed', () => {
        const a = tts.infer('Hello from the infer test.', { seed: 1993 });
        const b = tts.infer('Hello from the infer test.', { seed: 1993 });
        assert.ok(a instanceof Float32Array);
        assert.equal(a.length, b.length);
        assert.ok(a.length > 0);
        assert.equal(helpers.hashSamples(a), helpers.hashSamples(b));
        assert.equal(tts.lastSeed, 1993);
        assert.equal(tts.lastCutShort, false);
        for (let i = 0; i < a.length; i += 64) {
            assert.ok(Number.isFinite(a[i]));
            assert.ok(a[i] >= -1.001 && a[i] <= 1.001);
        }

        const c = tts.infer('Hello from the infer test.', { seed: 7 });
        assert.ok(c.length !== a.length || helpers.hashSamples(c) !== helpers.hashSamples(a));
    });

    modelIt('supports inferWithWords and matches infer audio for the same seed', () => {
        const result = tts.inferWithWords('Hello from the infer test.', { seed: 1993 });
        const plain = tts.infer('Hello from the infer test.', { seed: 1993 });
        assert.ok(result.audio instanceof Float32Array);
        assert.equal(result.audio.length, plain.length);
        assert.equal(helpers.hashSamples(result.audio), helpers.hashSamples(plain));
        assert.ok(Array.isArray(result.words));
        assert.ok(result.words.length >= 3);
        let previousEnd = 0;
        for (const word of result.words) {
            assert.equal(typeof word.text, 'string');
            assert.ok(word.text.length > 0);
            assert.equal(typeof word.start, 'number');
            assert.equal(typeof word.end, 'number');
            assert.ok(word.start >= 0);
            assert.ok(word.end >= word.start);
            assert.ok(word.start >= previousEnd - 1e-6 || word.start >= 0);
            previousEnd = word.end;
        }
    });

    modelIt('selects a speaker for the requested language and validates options', () => {
        const zh = tts.inferWithWords('你好，世界。', { language: 'zh', seed: 1993 });
        assert.ok(zh.audio.length > 0);
        assert.ok(zh.words.length > 0);

        const explicit = tts.infer('Hello', { speaker: 'oscar', seed: 1993 });
        assert.ok(explicit.length > 0);

        assert.throws(() => tts.infer('Hello', { speaker: 'nobody' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => tts.infer('Hello', { language: 'xx' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
        assert.throws(() => tts.infer('Hello', { seed: -5 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => tts.infer('Hello', { seed: true }), TypeError);
        assert.throws(() => tts.inferWithWords('你好世界', { language: 'en' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            assert.match(err.message, /it looks Chinese/);
            assert.match(err.message, /pass language="zh"/);
            return true;
        });
        const bigSeed = tts.infer('Hello', { seed: 1993n });
        assert.ok(bigSeed.length > 0);
        assert.equal(tts.lastSeed, 1993n);
    });

    modelIt('normalises numbers, dates, currency and Chinese pinyin', () => {
        assert.equal(
            tts.normalise('It costs $5 on 3 May, 2026.', 'en'),
            'It costs five dollars on May third, twenty twenty six.'
        );
        assert.equal(tts.normalise('Hello 42 world', 'en-GB'), 'Hello forty two world.');
        const zh = tts.normalise('今天是2026年12月29日，气温零下3摄氏度。', 'zh');
        assert.match(zh, /jin1/);
        assert.match(zh, /nian2/);
        assert.throws(() => tts.normalise('hello', 'xx'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
    });

    modelIt('supports warmup, compute, language and option variants', () => {
        tts.warmup();
        assert.equal(tts.compute, 'cpu');
        assert.equal(tts.supportsLanguage('en'), true);
        assert.equal(tts.supportsLanguage('zh'), true);
        assert.equal(tts.supportsLanguage('xx'), false);
        assert.equal(tts.sampleRate, 24000);
        assert.equal(tts.watermarked, false);
    });

    modelIt('reports a 30 s cut-short result for overlong text', () => {
        const longText = ('今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。').repeat(4);
        const originalWarn = console.warn;
        const warnings = [];
        console.warn = (...args) => warnings.push(args.join(' '));
        try {
            const audio = tts.infer(longText, { language: 'zh', seed: 1993 });
            assert.ok(audio.length > 0);
            assert.equal(tts.lastCutShort, true);
            assert.ok(warnings.some((line) => line.indexOf('30 s') >= 0));
        } finally {
            console.warn = originalWarn;
        }
    });

    modelIt('generates a random seed when no seed is configured', () => {
        const randomTts = new NeuTTSMini(helpers.modelOptions({ seed: null }));
        try {
            const audio = randomTts.infer('Hello from random seed.', {});
            assert.ok(audio.length > 0);
            assert.equal(typeof randomTts.lastSeed, 'number');
            assert.ok(randomTts.lastSeed >= 0 && randomTts.lastSeed <= 0xffffffff);
        } finally {
            randomTts.close();
        }
    });

    modelIt('accepts nThreads and neuralEngine options', () => {
        const configured = new NeuTTSMini(helpers.modelOptions({
            nThreads: 8,
            neuralEngine: 'background'
        }));
        try {
            assert.equal(configured.compute, 'cpu');
            assert.ok(configured.infer('Hello from options.', { seed: 1993 }).length > 0);
        } finally {
            configured.close();
        }
        for (const mode of ['wait', 'off']) {
            const t = new NeuTTSMini(helpers.modelOptions({ neuralEngine: mode }));
            try {
                assert.equal(t.compute, 'cpu');
            } finally {
                t.close();
            }
        }
    });
});
