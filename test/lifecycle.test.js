const { describe, it } = require('node:test');
const assert = require('assert');

const { NeuTTSMini, NeuttsError } = require('..');
const helpers = require('./helpers');

describe('lifecycle', () => {
    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('closes idempotently and rejects operations after close', async () => {
        const tts = new NeuTTSMini(helpers.modelOptions());
        assert.ok(tts.infer('Before close.', { seed: 1993 }).length > 0);
        tts.close();
        tts.close();
        for (const call of [
            () => tts.infer('after close'),
            () => tts.inferWithWords('after close'),
            () => tts.inferStream('after close', () => {}),
            () => tts.normalise('after close'),
            () => tts.supportsLanguage('en'),
            () => tts.removeVoice('anything'),
            () => tts.warmup()
        ]) {
            assert.throws(call, (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
                return true;
            });
        }
        await assert.rejects(
            () => tts.addVoice('x', new Float32Array(1), 'text', { sampleRate: 16000 }),
            (err) => {
                assert.ok(err instanceof NeuttsError);
                assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
                return true;
            }
        );
        assert.throws(() => { tts.language = 'zh'; }, (err) => {
            assert.equal(err.code, 'ERR_NEUTTS_CLOSED');
            return true;
        });
    });

    modelIt('keeps multiple model instances independent', () => {
        const a = new NeuTTSMini(helpers.modelOptions({ seed: 1993 }));
        const b = new NeuTTSMini(helpers.modelOptions({ seed: 7, language: 'zh' }));
        try {
            assert.equal(a.language, 'en');
            assert.equal(b.language, 'zh');
            assert.ok(a.infer('Hello instance A.', { seed: 1993 }).length > 0);
            assert.ok(b.infer('\u4f60\u597d\uff0c\u5b9e\u4f8b B\u3002', { seed: 7 }).length > 0);
            a.close();
            assert.ok(b.infer('\u5b9e\u4f8b B \u4ecd\u53ef\u7528\u3002', { seed: 7 }).length > 0);
        } finally {
            a.close();
            b.close();
        }
    });

    modelIt('survives repeated open/close cycles', () => {
        for (let i = 0; i < 4; i++) {
            const tts = new NeuTTSMini(helpers.modelOptions({ seed: 1993 }));
            assert.ok(tts.infer('Cycle ' + i, { seed: 1993 }).length > 0);
            tts.close();
        }
    });

    modelIt('releases resources when garbage collected if gc is exposed', () => {
        const gc = typeof global.gc === 'function' ? global.gc
            : (typeof globalThis !== 'undefined' && typeof globalThis.gc === 'function' ? globalThis.gc : null);
        if (!gc) {
            assert.ok(true);
            return;
        }
        for (let i = 0; i < 2; i++) {
            const tts = new NeuTTSMini(helpers.modelOptions({ seed: 1993 }));
            assert.ok(tts.infer('GC candidate ' + i, { seed: 1993 }).length > 0);
        }
        gc();
        gc();
        const tts = new NeuTTSMini(helpers.modelOptions({ seed: 1993 }));
        try {
            assert.ok(tts.infer('After GC.', { seed: 1993 }).length > 0);
        } finally {
            tts.close();
        }
    });
});
