const { NeuttsError, CODES, abortError, closedError } = require('./errors');

class JobQueue {
    constructor(options) {
        options = options === undefined ? {} : options;
        if (options === null || typeof options !== 'object')
            throw new TypeError('queue options must be an object');
        let max = options.max;
        if (max === undefined || max === null)
            max = 16;
        if (typeof max !== 'number' || !Number.isFinite(max) || Math.floor(max) !== max || max < 1)
            throw new NeuttsError('queue.max must be a positive integer', { code: CODES.INVALID_ARG });
        this._max = max;
        this._items = [];
        this._active = null;
        this._activeSettled = null;
        this._closing = false;
        this._closed = false;
    }

    run(job, signal) {
        return new Promise((resolve, reject) => {
            if (this._closed || this._closing)
                return reject(closedError());
            if (signal !== undefined && signal !== null) {
                if (typeof signal !== 'object' || typeof signal.aborted !== 'boolean')
                    return reject(new TypeError('signal must be an AbortSignal'));
                if (signal.aborted)
                    return reject(abortError(signal));
            }
            if (this._items.length >= this._max)
                return reject(new NeuttsError('the job queue is full', { code: CODES.BUSY }));

            const entry = {
                job,
                resolve,
                reject,
                signal: signal || null,
                abortListener: null,
                settled: false,
                aborted: false,
                closing: false,
                active: false,
                onAbort: null,
                onClose: null
            };

            if (entry.signal && typeof entry.signal.addEventListener === 'function') {
                entry.abortListener = () => {
                    if (entry.settled)
                        return;
                    entry.aborted = true;
                    if (!entry.active) {
                        const index = this._items.indexOf(entry);
                        if (index >= 0)
                            this._items.splice(index, 1);
                        this._settle(entry, false, abortError(entry.signal));
                    } else if (typeof entry.onAbort === 'function') {
                        try { entry.onAbort(); } catch (e) { }
                    }
                };
                entry.signal.addEventListener('abort', entry.abortListener, { once: true });
            }

            this._items.push(entry);
            this._drain();
        });
    }

    _settle(entry, ok, value) {
        if (entry.settled)
            return;
        entry.settled = true;
        if (entry.signal && entry.abortListener && typeof entry.signal.removeEventListener === 'function')
            entry.signal.removeEventListener('abort', entry.abortListener);
        entry.abortListener = null;
        if (ok)
            entry.resolve(value);
        else
            entry.reject(value);
    }

    _drain() {
        if (this._active || this._closing || this._closed)
            return;
        const entry = this._items.shift();
        if (!entry)
            return;

        this._active = entry;
        entry.active = true;
        if (entry.signal && entry.signal.aborted) {
            entry.aborted = true;
            this._active = null;
            entry.active = false;
            this._settle(entry, false, abortError(entry.signal));
            this._drain();
            return;
        }

        let settledResolve;
        this._activeSettled = new Promise((resolve) => { settledResolve = resolve; });
        const finish = (ok, value) => {
            entry.active = false;
            this._active = null;
            if (entry.closing)
                this._settle(entry, false, closedError());
            else if (entry.aborted)
                this._settle(entry, false, abortError(entry.signal));
            else
                this._settle(entry, ok, value);
            if (settledResolve)
                settledResolve();
            this._drain();
        };

        let promise;
        try {
            promise = Promise.resolve(entry.job(entry));
        } catch (err) {
            promise = Promise.reject(err);
        }
        promise.then(
            (value) => finish(true, value),
            (err) => finish(false, err)
        );
    }

    async close() {
        if (this._closed)
            return;
        if (this._closing) {
            if (this._activeSettled)
                await this._activeSettled;
            return;
        }
        this._closing = true;
        const error = closedError();
        const queued = this._items.splice(0);
        for (const entry of queued) {
            entry.closing = true;
            this._settle(entry, false, error);
        }
        if (this._active) {
            this._active.closing = true;
            if (typeof this._active.onClose === 'function') {
                try { this._active.onClose(); } catch (e) { }
            }
            if (this._activeSettled)
                await this._activeSettled;
        }
        this._closed = true;
        this._closing = false;
    }
}

module.exports = { JobQueue };
