const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const { NeuttsError, ERROR_CODES } = require('..');
const { buildStreamChunk } = require('../lib/engine');
const helpers = require('./helpers');

const BENCH_TEXT_ZH = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';

describe('stream', () => {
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

    modelIt('streams chunks and words matching synthesize', async () => {
        const chunks = [];
        const words = [];
        const stream = tts.stream('Hello from the stream test.', { voice: 'amelia', seed: 1993, includeWords: true });
        for await (const chunk of stream) {
            assert.ok(chunk.samples instanceof Float32Array);
            assert.ok(Array.isArray(chunk.words));
            if (chunk.samples.length > 0)
                chunks.push(chunk.samples);
            words.push.apply(words, chunk.words);
        }
        const summary = await stream.result;
        const streamed = helpers.concatFloat32(chunks);
        const sync = await tts.synthesize('Hello from the stream test.', { voice: 'amelia', seed: 1993, includeWords: true });
        assert.equal(streamed.length, sync.audio.length);
        assert.equal(helpers.hashSamples(streamed), helpers.hashSamples(sync.audio));
        assert.equal(summary.seed, '1993');
        assert.equal(summary.cutShort, false);
        assert.equal(summary.stopped, false);
        assert.equal(summary.aborted, false);
        assert.equal(summary.chunks, chunks.length);
        assert.equal(summary.samples, sync.audio.length);
        assert.equal(summary.wordCount, words.length);
        assert.equal(words.length, sync.words.length);
        assert.deepStrictEqual(words, sync.words);
        assert.equal(summary.compute, 'cpu');
        assert.deepStrictEqual(summary.warnings, []);
    });

    modelIt('supports includeWords false', async () => {
        const stream = tts.stream('Hello without words.', { voice: 'amelia', seed: 1993, includeWords: false });
        let count = 0;
        for await (const chunk of stream) {
            assert.deepStrictEqual(chunk.words, []);
            count++;
        }
        const summary = await stream.result;
        assert.ok(count > 0);
        assert.equal(summary.wordCount, 0);
    });

    modelIt('stops early when the consumer breaks out', async () => {
        let received = 0;
        let firstLength = 0;
        const stream = tts.stream(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993 });
        for await (const chunk of stream) {
            received++;
            firstLength = chunk.samples.length;
            break;
        }
        const summary = await stream.result;
        assert.equal(received, 1);
        assert.equal(summary.stopped, true);
        assert.equal(summary.aborted, false);
        assert.equal(summary.chunks, 1);
        assert.equal(summary.samples, firstLength);
        const after = await tts.synthesize('Still alive after early stop.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    modelIt('ends gracefully when the signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        const stream = tts.stream('Aborted before start.', { voice: 'amelia', seed: 1993, signal: controller.signal });
        let chunks = 0;
        for await (const chunk of stream) {
            chunks++;
            assert.ok(chunk.samples instanceof Float32Array);
        }
        const summary = await stream.result;
        assert.equal(chunks, 0);
        assert.equal(summary.aborted, true);
        assert.equal(summary.stopped, true);
        assert.equal(summary.chunks, 0);
        assert.equal(summary.samples, 0);
        const after = await tts.synthesize('Still alive after abort.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    modelIt('aborts an active stream via AbortSignal', async () => {
        const controller = new AbortController();
        const stream = tts.stream(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993, signal: controller.signal });
        let chunks = 0;
        for await (const chunk of stream) {
            chunks++;
            assert.ok(chunk.samples instanceof Float32Array);
            controller.abort();
        }
        const summary = await stream.result;
        assert.equal(chunks, 1);
        assert.equal(summary.aborted, true);
        assert.equal(summary.stopped, true);
        assert.ok(summary.chunks >= 1);
        const after = await tts.synthesize('Still alive after mid-stream abort.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    modelIt('aborts a queued stream before it starts', async () => {
        const first = tts.synthesize(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993, includeWords: false });
        const controller = new AbortController();
        const stream = tts.stream('Queued stream.', { voice: 'amelia', seed: 1993, signal: controller.signal });
        controller.abort();
        let chunks = 0;
        for await (const chunk of stream) {
            chunks++;
            assert.ok(chunk.samples instanceof Float32Array);
        }
        const summary = await stream.result;
        assert.equal(chunks, 0);
        assert.equal(summary.aborted, true);
        assert.equal(summary.stopped, true);
        assert.ok((await first).audio.length > 0);
    });

    modelIt('aborts directly with a reason and keeps the model usable', async () => {
        const stream = tts.stream(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993 });
        const first = await stream.next();
        assert.equal(first.done, false);
        assert.ok(first.value.samples.length > 0);
        stream.abort('barge-in');
        let extra = 0;
        for await (const chunk of stream) {
            extra++;
            assert.ok(chunk.samples instanceof Float32Array);
        }
        const summary = await stream.result;
        assert.equal(summary.aborted, true);
        assert.equal(summary.stopped, true);
        assert.equal(summary.abortReason, 'barge-in');
        assert.ok(extra <= 1, 'expected at most one chunk after abort');
        const after = await tts.synthesize('Still alive after direct abort.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    modelIt('rejects stream.result when the consumer throws', async () => {
        const stream = tts.stream(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993 });
        const first = await stream.next();
        assert.equal(first.done, false);
        const boom = new Error('consumer failed');
        await assert.rejects(() => stream.throw(boom), (err) => err === boom);
        await assert.rejects(() => stream.result, (err) => err === boom);
        const after = await tts.synthesize('Still alive after consumer throw.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });

    it('builds words-only chunks and skips empty chunks', () => {
        const samples = new Float32Array([0.1, 0.2]);
        const words = [{ index: 0, text: 'hello', start: 0, end: 0.1 }];
        const full = buildStreamChunk(samples, words, true);
        assert.strictEqual(full.samples, samples);
        assert.deepStrictEqual(full.words, words);
        const wordsOnly = buildStreamChunk(new Float32Array(0), words, true);
        assert.ok(wordsOnly);
        assert.equal(wordsOnly.samples.length, 0);
        assert.deepStrictEqual(wordsOnly.words, words);
        assert.equal(buildStreamChunk(new Float32Array(0), [], true), null);
        assert.deepStrictEqual(buildStreamChunk(samples, words, false).words, []);
    });

    modelIt('keeps chunk invariants and consumes empty-sample chunks', async () => {
        const stream = tts.stream(BENCH_TEXT_ZH, { language: 'zh', voice: 'mei', seed: 1993, includeWords: true });
        let chunks = 0;
        let samples = 0;
        let words = 0;
        for await (const chunk of stream) {
            assert.ok(chunk.samples instanceof Float32Array);
            assert.ok(Array.isArray(chunk.words));
            assert.ok(chunk.samples.length > 0 || chunk.words.length > 0, 'empty chunk must be skipped');
            chunks++;
            samples += chunk.samples.length;
            words += chunk.words.length;
        }
        const summary = await stream.result;
        assert.equal(summary.chunks, chunks);
        assert.equal(summary.samples, samples);
        assert.equal(summary.wordCount, words);
        assert.ok(samples > 0 && words > 0);
    });

    modelIt('exposes sync validation and async error propagation', async () => {
        assert.throws(() => tts.stream(), TypeError);
        assert.throws(() => tts.stream('hello', { voice: 'nobody' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => tts.stream(123), TypeError);
        assert.throws(() => tts.stream('hello', { language: 'xx' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });

        const stream = tts.stream('a '.repeat(1200), { voice: 'amelia', seed: 1993 });
        let caught = null;
        try {
            for await (const chunk of stream) {
                void chunk;
            }
        } catch (err) {
            caught = err;
        }
        assert.ok(caught instanceof NeuttsError);
        assert.equal(caught.code, ERROR_CODES.TEXT_TOO_LONG);
        await assert.rejects(() => stream.result, (err) => {
            assert.equal(err.code, ERROR_CODES.TEXT_TOO_LONG);
            return true;
        });
        const after = await tts.synthesize('Still alive after stream error.', { voice: 'amelia', seed: 1993 });
        assert.ok(after.audio.length > 0);
    });
});
