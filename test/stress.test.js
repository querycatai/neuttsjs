const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const { NeuTTSMini, NeuttsError, ERROR_CODES } = require('..');
const helpers = require('./helpers');

const BENCH_TEXT_ZH = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';

describe('stress and lifecycle edges', () => {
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

    modelIt('keeps the engine usable across aborts at varied times', async () => {
        const delays = [0, 1, 3, 7, 12, 20, 35, 50];
        for (let i = 0; i < delays.length; i++) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), delays[i]);
            try {
                await tts.synthesize(BENCH_TEXT_ZH, {
                    language: 'zh',
                    voice: 'mei',
                    seed: 1993 + i,
                    includeWords: false,
                    signal: controller.signal
                });
            } catch (err) {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, ERROR_CODES.ABORTED);
            } finally {
                clearTimeout(timer);
            }
        }
        const after = await tts.synthesize('Still alive after abort stress.', {
            voice: 'amelia', seed: 1993, includeWords: false
        });
        assert.ok(after.audio.length > 0);
    });

    modelIt('handles concurrent stream and synthesize calls in the queue', async () => {
        const consume = async (handle) => {
            let samples = 0;
            let words = 0;
            for await (const chunk of handle) {
                assert.ok(chunk.samples instanceof Float32Array);
                assert.ok(Array.isArray(chunk.words));
                samples += chunk.samples.length;
                words += chunk.words.length;
            }
            const summary = await handle.result;
            assert.equal(summary.samples, samples);
            assert.equal(summary.wordCount, words);
            return { samples, words, summary };
        };

        const synthA = tts.synthesize('First concurrent call.', { voice: 'amelia', seed: 1, includeWords: false });
        const streamB = tts.stream('Second concurrent stream.', { voice: 'amelia', seed: 2, includeWords: true });
        const synthC = tts.synthesize('Third concurrent call.', { voice: 'amelia', seed: 3, includeWords: true });
        const streamD = tts.stream('Fourth concurrent stream.', { voice: 'amelia', seed: 4, includeWords: false });
        const [a, b, c, d] = await Promise.all([synthA, consume(streamB), synthC, consume(streamD)]);
        assert.ok(a.audio.length > 0);
        assert.ok(c.audio.length > 0);
        assert.ok(b.samples > 0);
        assert.ok(d.samples > 0);
        assert.equal(d.words, 0);
    });

    modelIt('closes cleanly while calls are active and queued', async () => {
        const engine = await helpers.openModel({ defaultLanguage: 'zh' });
        await engine.warmup();
        const capture = (promise) => promise.then(
            (value) => ({ value }),
            (err) => ({ err })
        );
        const active = capture(engine.synthesize(BENCH_TEXT_ZH, {
            language: 'zh', voice: 'mei', seed: 1993, includeWords: false
        }));
        const activeStream = engine.stream(BENCH_TEXT_ZH, {
            language: 'zh', voice: 'mei', seed: 1993, includeWords: false
        });
        const streamResult = capture(activeStream.result);
        const queued = capture(engine.synthesize('Queued before close.', {
            voice: 'amelia', seed: 1993, includeWords: false
        }));
        const closing = engine.close();
        const closingAgain = engine.close();
        await Promise.all([closing, closingAgain]);

        for (const result of [await active, await streamResult, await queued]) {
            assert.ok(result.err instanceof NeuttsError);
            assert.equal(result.err.code, ERROR_CODES.CLOSED);
            assert.equal(result.value, undefined);
        }
        await assert.rejects(() => engine.synthesize('After close.', { voice: 'amelia' }), (err) => {
            assert.equal(err.code, ERROR_CODES.CLOSED);
            return true;
        });
    });

    modelIt('survives repeated open, synth, stream and close cycles', async () => {
        for (let i = 0; i < 4; i++) {
            const engine = await helpers.openModel();
            try {
                const res = await engine.synthesize('Cycle ' + i, {
                    voice: 'amelia', seed: 1993 + i, includeWords: false
                });
                assert.ok(res.audio.length > 0);
                const stream = engine.stream('Stream cycle ' + i, {
                    voice: 'amelia', seed: 2000 + i, includeWords: false
                });
                let got = 0;
                for await (const chunk of stream) {
                    got += chunk.samples.length;
                    if (got > 0)
                        stream.abort('cycle');
                }
                const summary = await stream.result;
                assert.equal(summary.aborted, true);
            } finally {
                await engine.close();
            }
        }
    });
});
