const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { NeuTTSMini } = require('..');
const helpers = require('./helpers');

const BENCH_TEXT_ZH = '\u4eca\u5929\u5929\u6c14\u4e0d\u9519\uff0c\u6211\u4eec\u4e00\u8d77\u53bb\u516c\u56ed\u6563\u6b65\u5427\u3002\u4eba\u5de5\u667a\u80fd\u6b63\u5728\u6539\u53d8\u6211\u4eec\u7684\u751f\u6d3b\uff0c\u8bed\u97f3\u5408\u6210\u6280\u672f\u8ba9\u673a\u5668\u80fd\u591f\u81ea\u7136\u5730\u4e0e\u4eba\u4ea4\u6d41\u3002';

describe('integration.golden', () => {
    let tts;
    before(() => {
        if (helpers.hasModel())
            tts = new NeuTTSMini(helpers.modelOptions({ language: 'zh', seed: 1993, nThreads: 8 }));
    });
    after(() => {
        if (tts)
            tts.close();
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('produces stable Chinese benchmark audio, words and stream', () => {
        const result = tts.inferWithWords(BENCH_TEXT_ZH, { speaker: 'mei', seed: 1993 });
        assert.ok(result.audio.length > 160000);
        assert.ok(result.words.length >= 40);
        assert.equal(result.words.length, 47);
        assert.ok(result.words[0].start >= 0);
        assert.ok(result.words[result.words.length - 1].end > 5);

        const again = tts.inferWithWords(BENCH_TEXT_ZH, { speaker: 'mei', seed: 1993 });
        assert.equal(again.audio.length, result.audio.length);
        assert.equal(helpers.hashSamples(again.audio), helpers.hashSamples(result.audio));
        assert.deepStrictEqual(again.words, result.words);

        const chunks = [];
        const summary = tts.inferStream(BENCH_TEXT_ZH, { speaker: 'mei', seed: 1993 }, (chunk) => {
            chunks.push(chunk);
        });
        const streamed = helpers.concatFloat32(chunks);
        assert.equal(streamed.length, result.audio.length);
        assert.equal(helpers.hashSamples(streamed), helpers.hashSamples(result.audio));
        assert.equal(summary.cutShort, false);
        assert.equal(summary.seed, 1993);
    });

    modelIt('matches the recorded Linux x64 golden hash when present', () => {
        const goldenPath = path.join(__dirname, 'fixtures', 'golden.json');
        if (!fs.existsSync(goldenPath)) {
            assert.ok(true);
            return;
        }
        const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
        const key = process.platform + '-' + process.arch;
        if (!golden[key])
            return;
        const result = tts.inferWithWords(BENCH_TEXT_ZH, { speaker: 'mei', seed: 1993 });
        assert.equal(result.audio.length, golden[key].samples);
        assert.equal(helpers.hashSamples(result.audio), golden[key].hash);
        assert.equal(result.words.length, golden[key].words);
    });
});
