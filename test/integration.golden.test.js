const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const helpers = require('./helpers');

const BENCH_TEXT_ZH = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';

describe('integration.golden', () => {
    let tts;
    before(async () => {
        if (helpers.hasModel())
            tts = await helpers.openModel({ defaultLanguage: 'zh', threads: 8 });
    });
    after(async () => {
        if (tts)
            await tts.close();
    });

    const modelIt = (name, fn) => it(name, { skip: !helpers.hasModel() }, fn);

    modelIt('produces stable Chinese benchmark audio, words and stream', async () => {
        const result = await tts.synthesize(BENCH_TEXT_ZH, {
            voice: 'mei', seed: 1993, includeWords: true
        });
        assert.ok(result.audio.length > 160000);
        assert.ok(result.words.length >= 40);
        assert.equal(result.words.length, 47);
        assert.ok(result.words[0].start >= 0);
        assert.ok(result.words[result.words.length - 1].end > 5);

        const again = await tts.synthesize(BENCH_TEXT_ZH, {
            voice: 'mei', seed: 1993, includeWords: true
        });
        assert.equal(again.audio.length, result.audio.length);
        assert.equal(helpers.hashSamples(again.audio), helpers.hashSamples(result.audio));
        assert.deepStrictEqual(again.words, result.words);

        const chunks = [];
        const stream = tts.stream(BENCH_TEXT_ZH, { voice: 'mei', seed: 1993, includeWords: false });
        for await (const chunk of stream) {
            chunks.push(chunk.samples);
        }
        const summary = await stream.result;
        const streamed = helpers.concatFloat32(chunks);
        assert.equal(streamed.length, result.audio.length);
        assert.equal(helpers.hashSamples(streamed), helpers.hashSamples(result.audio));
        assert.equal(summary.cutShort, false);
        assert.equal(summary.seed, '1993');
    });

    modelIt('matches the recorded Linux x64 golden hash when present', async () => {
        const goldenPath = path.join(__dirname, 'fixtures', 'golden.json');
        if (!fs.existsSync(goldenPath)) {
            assert.ok(true);
            return;
        }
        const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
        const key = process.platform + '-' + process.arch;
        if (!golden[key])
            return;
        const result = await tts.synthesize(BENCH_TEXT_ZH, {
            voice: 'mei', seed: 1993, includeWords: true
        });
        assert.equal(result.audio.length, golden[key].samples);
        assert.equal(helpers.hashSamples(result.audio), golden[key].hash);
        assert.equal(result.words.length, golden[key].words);
    });
});
