const { describe, it } = require('node:test');
const assert = require('assert');

const { NeuttsError } = require('..');
const helpers = require('./helpers');

const BENCH_TEXT_ZH = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';

describe('lifecycle', () => {
    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('closes idempotently and rejects operations after close', async () => {
        const tts = await helpers.openModel();
        const first = await tts.synthesize('Before close.', { voice: 'amelia', seed: 1993, includeWords: false });
        assert.ok(first.audio.length > 0);
        await tts.close();
        await tts.close();

        await assert.rejects(() => tts.synthesize('after close'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await assert.rejects(() => tts.addVoice('x', new Float32Array(1), 'text', { sampleRate: 16000 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await assert.rejects(() => tts.removeVoice('x'), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await assert.rejects(() => tts.normalizeText('after close'), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await assert.rejects(() => tts.warmup(), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        assert.throws(() => tts.stream('after close'), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        assert.throws(() => tts.compute(), (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
    });

    modelIt('keeps multiple model instances independent', async () => {
        const a = await helpers.openModel({ defaultLanguage: 'en' });
        const b = await helpers.openModel({ defaultLanguage: 'zh' });
        try {
            assert.equal(a.defaultLanguage, 'en');
            assert.equal(b.defaultLanguage, 'zh');
            assert.ok((await a.synthesize('Hello instance A.', { voice: 'amelia', seed: 1993, includeWords: false })).audio.length > 0);
            assert.ok((await b.synthesize('你好，实例 B。', { voice: 'mei', seed: 7, includeWords: false })).audio.length > 0);
            await a.close();
            assert.ok((await b.synthesize('实例 B 仍可用。', { voice: 'mei', seed: 7, includeWords: false })).audio.length > 0);
        } finally {
            await a.close();
            await b.close();
        }
    });

    modelIt('survives repeated open/close cycles', async () => {
        for (let i = 0; i < 3; i++) {
            const tts = await helpers.openModel();
            assert.ok((await tts.synthesize('Cycle ' + i, { voice: 'amelia', seed: 1993, includeWords: false })).audio.length > 0);
            await tts.close();
        }
    });

    modelIt('cancels and waits for an active synthesis on close', async () => {
        const tts = await helpers.openModel({ defaultLanguage: 'zh' });
        await tts.warmup();
        const pending = tts.synthesize(BENCH_TEXT_ZH, { voice: 'mei', seed: 1993, includeWords: false });
        const closing = tts.close();
        await assert.rejects(() => pending, (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
        await closing;
        assert.equal(tts.defaultLanguage, 'zh');
    });

    modelIt('cancels and closes an active stream', async () => {
        const tts = await helpers.openModel({ defaultLanguage: 'zh' });
        await tts.warmup();
        const stream = tts.stream(BENCH_TEXT_ZH, { voice: 'mei', seed: 1993, includeWords: false });
        const first = await stream.next();
        assert.equal(first.done, false);
        assert.ok(first.value.samples.length > 0);
        await tts.close();
        await assert.rejects(() => stream.result, (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
    });

    modelIt('keeps the model usable after aborting an active synthesis', async () => {
        const tts = await helpers.openModel({ defaultLanguage: 'zh' });
        try {
            await tts.warmup();
            const controller = new AbortController();
            const pending = tts.synthesize(BENCH_TEXT_ZH, {
                voice: 'mei', seed: 1993, signal: controller.signal, includeWords: false
            });
            setTimeout(() => controller.abort(), 5);
            await assert.rejects(() => pending, (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_ABORTED');
                return true;
            });
            const after = await tts.synthesize('Still alive after abort.', { voice: 'mei', seed: 1993, includeWords: false });
            assert.ok(after.audio.length > 0);
        } finally {
            await tts.close();
        }
    });
});
