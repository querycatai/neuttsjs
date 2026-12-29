const { invalidArg } = require('./errors');
const { normalizeLanguage, baseLanguage } = require('./languages');

const MAX_AUDIO_SECONDS = 30;
const DEFAULT_MAX_SECONDS = 28;

const SENTENCE_ENDS = '。！？；!?;\n';
const CLAUSE_ENDS = '，,、：:—–';

function isCjkCodePoint(cp) {
    return (cp >= 0x3040 && cp <= 0x30ff) ||
        (cp >= 0x31f0 && cp <= 0x31ff) ||
        (cp >= 0x3400 && cp <= 0x4dbf) ||
        (cp >= 0x4e00 && cp <= 0x9fff) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xac00 && cp <= 0xd7af) ||
        (cp >= 0x1100 && cp <= 0x11ff);
}

function estimateDuration(text, language) {
    if (typeof text !== 'string')
        throw new TypeError('text must be a string');
    if (text.indexOf('\0') !== -1)
        throw invalidArg('text contains a NUL character');
    if (language !== undefined && language !== null)
        normalizeLanguage(language);

    let cjk = 0;
    let digits = 0;
    let words = 0;
    let extraWordChars = 0;
    let wordLen = 0;
    let sentencePauses = 0;
    let clausePauses = 0;

    const flushWord = () => {
        if (wordLen > 0) {
            words++;
            if (wordLen > 4)
                extraWordChars += wordLen - 4;
            wordLen = 0;
        }
    };

    for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (isCjkCodePoint(cp)) {
            flushWord();
            cjk++;
        } else if (/\p{L}/u.test(ch)) {
            wordLen++;
        } else if (/\p{N}/u.test(ch)) {
            flushWord();
            digits++;
        } else {
            flushWord();
            if (SENTENCE_ENDS.indexOf(ch) !== -1)
                sentencePauses++;
            else if (CLAUSE_ENDS.indexOf(ch) !== -1)
                clausePauses++;
        }
    }
    flushWord();

    return cjk * 0.22 +
        words * 0.35 +
        extraWordChars * 0.05 +
        digits * 0.30 +
        sentencePauses * 0.20 +
        clausePauses * 0.08;
}

function parseMaxSeconds(value) {
    if (value === undefined || value === null)
        return DEFAULT_MAX_SECONDS;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        throw invalidArg('maxSeconds must be a positive number');
    return value;
}

function maxTextLength(language, options) {
    options = options === undefined ? {} : options;
    if (options === null || typeof options !== 'object')
        throw new TypeError('options must be an object');
    const code = normalizeLanguage(language === undefined || language === null ? 'en' : language);
    const maxSeconds = parseMaxSeconds(options.maxSeconds);
    const base = baseLanguage(code);
    const perChar = (base === 'zh' || base === 'ja' || base === 'ko') ? 0.22 : 0.08;
    return Math.max(1, Math.floor(maxSeconds / perChar));
}

function splitSentences(text) {
    const out = [];
    let cur = '';
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        cur += ch;
        let isEnd = SENTENCE_ENDS.indexOf(ch) !== -1;
        if (!isEnd && ch === '.') {
            const next = text[i + 1];
            isEnd = next === undefined || /\s/.test(next);
        }
        if (isEnd) {
            out.push(cur);
            cur = '';
        }
    }
    if (cur)
        out.push(cur);
    return out;
}

function splitAfterSet(text, set) {
    const out = [];
    let cur = '';
    for (const ch of text) {
        cur += ch;
        if (set.indexOf(ch) !== -1) {
            out.push(cur);
            cur = '';
        }
    }
    if (cur)
        out.push(cur);
    return out;
}

function splitWhitespace(text) {
    return text.match(/\S+\s*|\s+/g) || [text];
}

function splitUnits(text) {
    const units = [];
    let cur = '';
    for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (isCjkCodePoint(cp)) {
            if (cur) {
                units.push.apply(units, splitWhitespace(cur));
                cur = '';
            }
            units.push(ch);
        } else {
            cur += ch;
        }
    }
    if (cur)
        units.push.apply(units, splitWhitespace(cur));
    return units;
}

function hardSplit(text, maxSeconds, language) {
    const out = [];
    let cur = '';
    for (const ch of text) {
        const next = cur + ch;
        if (cur && estimateDuration(next, language) > maxSeconds) {
            out.push(cur);
            cur = ch;
        } else {
            cur = next;
        }
    }
    if (cur)
        out.push(cur);
    return out;
}

function splitToFit(piece, maxSeconds, language) {
    if (!piece || !piece.trim() || estimateDuration(piece, language) <= maxSeconds)
        return piece ? [piece] : [];

    const clauses = splitAfterSet(piece, CLAUSE_ENDS);
    if (clauses.length > 1) {
        const out = [];
        for (const clause of clauses)
            out.push.apply(out, splitToFit(clause, maxSeconds, language));
        return out;
    }

    const units = splitUnits(piece);
    if (units.length > 1) {
        const out = [];
        for (const unit of units) {
            if (estimateDuration(unit, language) <= maxSeconds)
                out.push(unit);
            else
                out.push.apply(out, hardSplit(unit, maxSeconds, language));
        }
        return out;
    }

    return hardSplit(piece, maxSeconds, language);
}

function splitText(text, options) {
    if (typeof text !== 'string')
        throw new TypeError('text must be a string');
    if (text.indexOf('\0') !== -1)
        throw invalidArg('text contains a NUL character');
    options = options === undefined ? {} : options;
    if (options === null || typeof options !== 'object')
        throw new TypeError('options must be an object');

    const language = normalizeLanguage(options.language === undefined || options.language === null
        ? 'en' : options.language);
    const maxSeconds = parseMaxSeconds(options.maxSeconds);
    if (!text.trim())
        return [];

    const pieces = [];
    for (const sentence of splitSentences(text))
        pieces.push.apply(pieces, splitToFit(sentence, maxSeconds, language));

    const out = [];
    let current = '';
    for (const piece of pieces) {
        const candidate = current + piece;
        if (current && estimateDuration(candidate, language) > maxSeconds) {
            out.push(current);
            current = piece;
        } else {
            current = candidate;
        }
    }
    if (current)
        out.push(current);

    return out
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
}

module.exports = {
    MAX_AUDIO_SECONDS,
    estimateDuration,
    maxTextLength,
    splitText
};
