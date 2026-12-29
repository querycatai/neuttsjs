const { describe, it } = require('node:test');
const assert = require('assert');

const {
    estimateDuration,
    maxTextLength,
    splitText,
    MAX_AUDIO_SECONDS,
    NeuttsError
} = require('..');

function stripWhitespace(text) {
    return text.replace(/\s+/g, '');
}

describe('text utilities', () => {
    it('estimates duration conservatively', () => {
        assert.equal(estimateDuration('', 'en'), 0);
        const zh = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。';
        const zhSeconds = estimateDuration(zh, 'zh');
        assert.ok(zhSeconds > 7 && zhSeconds < 16, 'zh estimate ' + zhSeconds);
        const enSeconds = estimateDuration('Hello, how can I help you today?', 'en');
        assert.ok(enSeconds > 1.8 && enSeconds < 4, 'en estimate ' + enSeconds);
        assert.equal(MAX_AUDIO_SECONDS, 30);
    });

    it('computes conservative text length limits', () => {
        const zh = maxTextLength('zh');
        const en = maxTextLength('en');
        assert.ok(zh >= 80 && zh <= 160, 'zh max ' + zh);
        assert.ok(en > zh, 'en max ' + en);
        assert.ok(maxTextLength('zh', { maxSeconds: 15 }) < zh);
        assert.throws(() => maxTextLength('en', { maxSeconds: 0 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => maxTextLength('xx'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
    });

    it('splits long Chinese text under the time limit without losing content', () => {
        const text = '今天天气不错，我们一起去公园散步吧。人工智能正在改变我们的生活，语音合成技术让机器能够自然地与人交流。'.repeat(6);
        const pieces = splitText(text, { language: 'zh', maxSeconds: 12 });
        assert.ok(pieces.length >= 4, 'pieces ' + pieces.length);
        assert.equal(stripWhitespace(pieces.join('')), stripWhitespace(text));
        for (const piece of pieces)
            assert.ok(estimateDuration(piece, 'zh') <= 12.0001, 'piece too long: ' + estimateDuration(piece, 'zh'));
    });

    it('splits long English text and unpunctuated text', () => {
        const text = 'This is a fairly long English sentence that keeps going for a while, ' +
            'with several clauses and words, to make sure the splitter has work to do. '.repeat(4);
        const pieces = splitText(text, { language: 'en', maxSeconds: 6 });
        assert.ok(pieces.length > 1);
        assert.equal(stripWhitespace(pieces.join('')), stripWhitespace(text));
        for (const piece of pieces)
            assert.ok(estimateDuration(piece, 'en') <= 6.0001);

        const noPunct = '字'.repeat(120);
        const chars = splitText(noPunct, { language: 'zh', maxSeconds: 5 });
        assert.ok(chars.length > 1);
        assert.equal(chars.join(''), noPunct);
        for (const piece of chars)
            assert.ok(estimateDuration(piece, 'zh') <= 5.0001);
    });

    it('handles empty and validates arguments', () => {
        assert.deepStrictEqual(splitText('', { language: 'zh' }), []);
        assert.deepStrictEqual(splitText('   ', { language: 'en' }), []);
        assert.throws(() => splitText(123), TypeError);
        assert.throws(() => splitText('hello\0'), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
        assert.throws(() => splitText('hello', { language: 'xx' }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE');
            return true;
        });
        assert.throws(() => splitText('hello', { maxSeconds: -1 }), (err) => {
            assert.ok(err instanceof NeuttsError);
            assert.equal(err.code, 'ERR_NEUTTS_INVALID_ARG');
            return true;
        });
    });
});
