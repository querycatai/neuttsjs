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

function isNativeError(err) {
    return !!err && typeof err.code === 'string' &&
        err.code.indexOf('ERR_NEUTTS_') === 0 &&
        (err.status === undefined || typeof err.status === 'number');
}

function translateError(err) {
    if (err instanceof NeuttsError)
        return err;
    if (isNativeError(err)) {
        const translated = new NeuttsError(err.message, {
            code: err.code,
            status: typeof err.status === 'number' ? err.status : undefined,
            cause: err
        });
        if (err.stack)
            translated.stack = err.stack;
        return translated;
    }
    return err;
}

function invokeNative(fn) {
    try {
        return fn();
    } catch (err) {
        throw translateError(err);
    }
}

module.exports = {
    NeuttsError,
    translateError,
    invokeNative
};
