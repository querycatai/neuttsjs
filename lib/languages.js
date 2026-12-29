const { NeuttsError, CODES, invalidArg } = require('./errors');

const SUPPORTED_LANGUAGES = Object.freeze([
    'en', 'fr', 'de', 'es', 'pt', 'it', 'ko', 'zh', 'ja'
]);

function baseLanguage(language) {
    if (typeof language !== 'string')
        return '';
    const raw = language.trim().replace(/_/g, '-');
    if (!raw)
        return '';
    return raw.split('-')[0].toLowerCase();
}

function normalizeLanguage(language) {
    if (typeof language !== 'string')
        throw new TypeError('language must be a string');
    if (language.indexOf('\0') !== -1)
        throw invalidArg('language contains a NUL character');
    const raw = language.trim().replace(/_/g, '-');
    if (!raw)
        throw invalidArg('language must be a non-empty string');
    const parts = raw.split('-').filter(Boolean);
    const base = parts[0].toLowerCase();
    if (base === 'en') {
        const region = (parts[1] || '').toLowerCase();
        return region === 'gb' ? 'en-GB' : 'en';
    }
    if (SUPPORTED_LANGUAGES.indexOf(base) === -1)
        throw new NeuttsError("Unsupported language '" + language + "'.", {
            code: CODES.UNSUPPORTED_LANGUAGE
        });
    return base;
}

module.exports = {
    SUPPORTED_LANGUAGES,
    baseLanguage,
    normalizeLanguage
};
