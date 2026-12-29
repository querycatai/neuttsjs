const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const { NeuTTSMini, NeuttsError } = require('..');
const helpers = require('./helpers');

describe('stream', () => {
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

    modelIt('streams chunks that concatenate to the synchronous result', () => {
        const chunks = [];
        const summary = tts.inferStream('Hello from the stream test.', { seed: 1993 }, (chunk) => {
            assert.ok(chunk instanceof Float32Array);
            assert.ok(chunk.length > 0);
            chunks.push(chunk);
        });
        assert.ok(chunks.length > 0);
        assert.equal(summary.seed, 1993);
        assert.equal(summary.cutShort, false);
        assert.equal(summary.stopped, false);
        assert.equal(summary.chunks, chunks.length);
        const streamed = helpers.concatFloat32(chunks);
        const sync = tts.infer('Hello from the stream test.', { seed: 1993 });
        assert.equal(streamed.length, sync.length);
        assert.equal(helpers.hashSamples(streamed), helpers.hashSamples(sync));
        assert.equal(summary.samples, sync.length);
    });

    modelIt('stops early when the chunk callback returns false', () => {
        let calls = 0;
        let firstLength = 0;
        const summary = tts.inferStream('Hello from the early stop test.', { seed: 1993 }, (chunk) => {
            calls++;
            if (calls === 1)
                firstLength = chunk.length;
            return false;
        });
        assert.equal(calls, 1);
        assert.equal(summary.stopped, true);
        assert.equal(summary.chunks, 1);
        assert.equal(summary.samples, firstLength);
        assert.equal(summary.cutShort, false);
    });

    modelIt('propagates callback exceptions and keeps the model usable', () => {
        assert.throws(() => {
            tts.inferStream('Hello from the exception test.', { seed: 1993 }, () => {
                throw new Error('callback boom');
            });
        }, /callback boom/);

        assert.ok(tts.infer('Still alive after callback error.', { seed: 1993 }).length > 0);
    });

    modelIt('rejects reentrant close and synthesis during callbacks', () => {
        let sawBusy = false;
        let nestedSawBusy = false;
        const summary = tts.inferStream('Hello from the reentrant test.', { seed: 1993 }, () => {
            assert.throws(() => tts.infer('nested', { seed: 1 }), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_BUSY');
                nestedSawBusy = true;
                return true;
            });
            assert.throws(() => tts.close(), (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_BUSY');
                sawBusy = true;
                return true;
            });
        });
        assert.equal(sawBusy, true);
        assert.equal(nestedSawBusy, true);
        assert.equal(summary.stopped, false);
        assert.ok(tts.infer('Still open after reentrant checks.', { seed: 1993 }).length > 0);
    });

    modelIt('streams incremental words matching inferWithWords', () => {
        const chunks = [];
        const words = [];
        const chunkWords = [];
        const summary = tts.inferStreamWithWords('Hello from the word stream.', { seed: 1993 }, (chunk, newWords) => {
            assert.ok(chunk instanceof Float32Array);
            assert.ok(Array.isArray(newWords));
            if (chunk.length > 0)
                chunks.push(chunk);
            chunkWords.push(newWords.length);
            words.push.apply(words, newWords);
        });
        const streamed = helpers.concatFloat32(chunks);
        const sync = tts.inferWithWords('Hello from the word stream.', { seed: 1993 });
        assert.equal(streamed.length, sync.audio.length);
        assert.equal(helpers.hashSamples(streamed), helpers.hashSamples(sync.audio));
        assert.ok(words.length > 0);
        assert.equal(words.length, sync.words.length);
        assert.equal(summary.wordCount, words.length);
        assert.equal(summary.seed, 1993);
        assert.equal(summary.cutShort, false);
        assert.equal(summary.stopped, false);
        for (let i = 0; i < words.length; i++) {
            assert.equal(words[i].text, sync.words[i].text);
            assert.ok(Math.abs(words[i].start - sync.words[i].start) < 1e-6);
            assert.ok(Math.abs(words[i].end - sync.words[i].end) < 1e-6);
        }
    });

    modelIt('validates streaming callbacks and supports shorthand options', () => {
        assert.throws(() => tts.inferStream('hello'), TypeError);
        assert.throws(() => tts.inferStream('hello', {}, 'not a function'), TypeError);
        const chunks = [];
        const summary = tts.inferStream('Shorthand callback.', (chunk) => {
            chunks.push(chunk.length);
        });
        assert.ok(chunks.length > 0);
        assert.equal(summary.seed, 1993);
    });
});
