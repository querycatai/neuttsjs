class NeuttsError extends Error {
    constructor(message, options) {
        super(message);
        this.name = 'NeuttsError';
        options = options || {};
        if (options.code !== undefined)
            this.code = options.code;
        if (options.status !== undefined)
            this.status = options.status;
        if (options.cause !== undefined)
            this.cause = options.cause;
    }
}

const CODES = Object.freeze({
    INVALID_ARG: 'ERR_NEUTTS_INVALID_ARG',
    TEXT_TOO_LONG: 'ERR_NEUTTS_TEXT_TOO_LONG',
    UNSUPPORTED_LANGUAGE: 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE',
    NOT_FOUND: 'ERR_NEUTTS_NOT_FOUND',
    INVALID_MODEL: 'ERR_NEUTTS_INVALID_MODEL',
    INVALID_VOICE: 'ERR_NEUTTS_INVALID_VOICE',
    OUT_OF_MEMORY: 'ERR_NEUTTS_OUT_OF_MEMORY',
    INTERNAL: 'ERR_NEUTTS_INTERNAL',
    BUSY: 'ERR_NEUTTS_BUSY',
    CLOSED: 'ERR_NEUTTS_CLOSED',
    ABORTED: 'ERR_NEUTTS_ABORTED',
    NOT_SUPPORTED: 'ERR_NEUTTS_NOT_SUPPORTED',
    HTTP_ERROR: 'ERR_NEUTTS_HTTP_ERROR',
    AUTH_REQUIRED: 'ERR_NEUTTS_AUTH_REQUIRED',
    INTEGRITY: 'ERR_NEUTTS_INTEGRITY',
    ADDON_LOAD: 'ERR_NEUTTS_ADDON_LOAD'
});

function invalidArg(message) {
    return new NeuttsError(message, { code: CODES.INVALID_ARG });
}

function isNativeError(err) {
    return !!err && typeof err.code === 'string' &&
        err.code.indexOf('ERR_NEUTTS_') === 0 &&
        (err.status === undefined || typeof err.status === 'number');
}

function translateError(err) {
    if (err instanceof NeuttsError)
        return err;
    if (isNativeError(err)) {
        let code = err.code;
        let message = err.message;
        if (code === CODES.INVALID_ARG && /the text is too long\b/i.test(message))
            code = CODES.TEXT_TOO_LONG;
        const translated = new NeuttsError(message, {
            code,
            status: typeof err.status === 'number' ? err.status : undefined,
            cause: err
        });
        if (err.stack)
            translated.stack = err.stack;
        return translated;
    }
    return err;
}

function abortError(signal) {
    return new NeuttsError('the operation was aborted', {
        code: CODES.ABORTED,
        cause: signal && signal.reason
    });
}

function closedError() {
    return new NeuttsError('model is closed', { code: CODES.CLOSED });
}

module.exports = {
    NeuttsError,
    CODES,
    invalidArg,
    translateError,
    abortError,
    closedError
};
