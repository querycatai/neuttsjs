const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const { NeuttsError } = require('..');
const helpers = require('./helpers');

const BENCH_TEXT_ZH = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';

describe('synthesize', () => {
    let tts;
    before(async () => {
        if (helpers.hasModel())
            tts = await helpers.openModel({ defaultLanguage: 'en' });
    });
    after(async () => {
        if (tts)
            await tts.close();
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('returns deterministic audio, words and structured metadata', async () => {
        const a = await tts.synthesize('Hello from the synthesize test.', { voice: 'amelia', seed: 1993, includeWords: true });
        const b = await tts.synthesize('Hello from the synthesize test.', { voice: 'amelia', seed: 1993, includeWords: true });
        assert.ok(a.audio instanceof Float32Array);
        assert.equal(a.audio.length, b.audio.length);
        assert.ok(a.audio.length > 0);
        assert.equal(helpers.hashSamples(a.audio), helpers.hashSamples(b.audio));
        assert.equal(a.seed, '1993');
        assert.equal(a.cutShort, false);
        assert.equal(a.compute, 'cpu');
        assert.deepStrictEqual(a.warnings, []);
        assert.equal(a.duration, a.audio.length / 24000);
        assert.ok(Array.isArray(a.words));
        assert.ok(a.words.length >= 3);
        assert.equal(a.words[0].index, 0);
        for (let i = 0; i < a.words.length; i++) {
            const word = a.words[i];
            assert.equal(word.index, i);
            assert.equal(typeof word.text, 'string');
            assert.ok(word.text.length > 0);
            assert.ok(word.start >= 0);
            assert.ok(word.end >= word.start);
        }
        for (let i = 0; i < a.audio.length; i += 64) {
            assert.ok(Number.isFinite(a.audio[i]));
            assert.ok(a.audio[i] >= -1.001 && a.audio[i] <= 1.001);
        }
        const c = await tts.synthesize('Hello from the synthesize test.', { voice: 'amelia', seed: 7, includeWords: true });
        assert.ok(c.audio.length !== a.audio.length || helpers.hashSamples(c.audio) !== helpers.hashSamples(a.audio));
    });

    modelIt('supports includeWords false and seed variants', async () => {
        const plain = await tts.synthesize('Hello from seed variants.', { voice: 'amelia', seed: 1993, includeWords: false });
        assert.equal(plain.words.length, 0);
        const big = await tts.synthesize('Hello from seed variants.', { voice: 'amelia', seed: 1993n, includeWords: false });
        assert.equal(big.seed, '1993');
        assert.equal(helpers.hashSamples(big.audio), helpers.hashSamples(plain.audio));
        const str = await tts.synthesize('Hello from seed variants.', { voice: 'amelia', seed: '1993', includeWords: false });
        assert.equal(str.seed, '1993');
        assert.equal(helpers.hashSamples(str.audio), helpers.hashSamples(plain.audio));
        const large = await tts.synthesize('Hello from seed variants.', { voice: 'amelia', seed: '9007199254740993', includeWords: false });
        assert.equal(large.seed, '9007199254740993');
        const random = await tts.synthesize('Hello from seed variants.', { voice: 'amelia', includeWords: false });
        assert.ok(/^\d+$/.test(random.seed));
        for (const seed of [-1, 1.5, 'nope', 1n << 64n]) {
            await assert.rejects(() => tts.synthesize('Hello', { seed }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
                return true;
            });
        }
        await assert.rejects(() => tts.synthesize('Hello', { seed: true }), TypeError);
    });

    modelIt('does not block the event loop during synthesis', async () => {
        let ticks = 0;
        const timer = setInterval(() => { ticks++; }, 5);
        try {
            const res = await tts.synthesize(
                'Hello from the non blocking test. This sentence is a little longer so the timer has time to tick.',
                { voice: 'amelia', seed: 1993, includeWords: false });
            assert.ok(res.audio.length > 0);
        } finally {
            clearInterval(timer);
        }
        assert.ok(ticks > 0, 'expected timer ticks while synthesizing');
    });

    modelIt('normalizes language tags and selects default voices', async () => {
        const zh = await tts.synthesize('你好，世界。', { language: 'zh-CN', seed: 1993, includeWords: true });
        assert.ok(zh.audio.length > 0);
        assert.ok(zh.words.length > 0);
        const explicit = await tts.synthesize('Hello', { voice: 'oscar', seed: 1993, includeWords: false });
        assert.ok(explicit.audio.length > 0);
        await assert.rejects(() => tts.synthesize('Hello', { voice: 'nobody' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            assert.match(err.message, /Unknown voice/);
            return true;
        });
        await assert.rejects(() => tts.synthesize('Hello', { language: 'xx' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
        await assert.rejects(() => tts.synthesize(123), TypeError);
        await assert.rejects(() => tts.synthesize('bad\0text'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });

    modelIt('normalizes text with the runtime front-end', async () => {
        assert.equal(await tts.normalizeText('It costs $5 on 3 May, 2026.', 'en'),
            'It costs five dollars on May third, twenty twenty six.');
        assert.equal(await tts.normalizeText('Hello 42 world', 'en-GB'), 'Hello forty two world.');
        const zh = await tts.normalizeText('今天是2026年12月29日，气温零下3摄氏度。', 'zh');
        assert.match(zh, /jin1/);
        assert.match(zh, /nian2/);
        await assert.rejects(() => tts.normalizeText('hello', 'xx'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
    });

    modelIt('reports cutShort with a structured warning and stays silent', async () => {
        const longText = BENCH_TEXT_ZH.repeat(4);
        const originalWarn = console.warn;
        const warnings = [];
        console.warn = (...args) => warnings.push(args.join(' '));
        let res;
        try {
            res = await tts.synthesize(longText, { language: 'zh', voice: 'mei', seed: 1993, includeWords: false });
        } finally {
            console.warn = originalWarn;
        }
        assert.ok(res.audio.length > 0);
        assert.equal(res.cutShort, true);
        assert.ok(res.warnings.some((w) => w.code === 'TEXT_CUT_SHORT' && /30 s/.test(w.message)));
        assert.equal(warnings.length, 0);
    });

    modelIt('maps overlong text to ERR_NEUTTS_TEXT_TOO_LONG', async () => {
        const huge = 'a '.repeat(1200);
        await assert.rejects(() => tts.synthesize(huge, { voice: 'amelia', includeWords: false }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_TEXT_TOO_LONG');
            return true;
        });
    });

    modelIt('queues concurrent calls and aborts queued calls', async () => {
        const long = tts.synthesize(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993, includeWords: false });
        const controller = new AbortController();
        const aborted = tts.synthesize('Hello', { voice: 'amelia', seed: 1993, signal: controller.signal });
        controller.abort();
        await assert.rejects(() => aborted, (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_ABORTED');
            return true;
        });
        const first = await long;
        assert.ok(first.cutShort === false);
        const after = await tts.synthesize('Still alive after abort.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    modelIt('reads compute during an active synthesis and supports warmup', async () => {
        const pending = tts.synthesize('Hello from compute.', { voice: 'amelia', seed: 1993, includeWords: false });
        assert.equal(tts.compute(), 'cpu');
        await pending;
        await tts.warmup();
        assert.equal(tts.compute(), 'cpu');
    });
});
