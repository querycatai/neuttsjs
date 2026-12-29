// Run one NeuTTSMini engine inside a worker_threads worker (Node.js and fibjs):
//
//   node examples/worker.js /path/to/models
//   fibjs examples/worker.js /path/to/models
//
// The main thread sends synthesize requests and receives audio/word results.
// One engine handles one request at a time; the built-in queue serializes them.

const path = require('path');
const { isMainThread, Worker, parentPort, workerData } = require('node:worker_threads');

const { NeuTTSMini } = require(path.join(__dirname, '..'));

async function runWorker() {
    const tts = await NeuTTSMini.open({
        modelDir: workerData.modelDir,
        defaultLanguage: 'en',
        threads: workerData.threads || 4,
        compute: 'auto'
    });
    parentPort.postMessage({ type: 'ready' });

    parentPort.on('message', async (message) => {
        if (message.type === 'shutdown') {
            try {
                await tts.close();
                parentPort.postMessage({ id: message.id, ok: true });
            } catch (err) {
                parentPort.postMessage({ id: message.id, error: { message: err.message, code: err.code } });
            }
            return;
        }
        if (message.type !== 'synthesize')
            return;
        try {
            const result = await tts.synthesize(message.text, {
                voice: message.voice,
                language: message.language,
                seed: message.seed,
                includeWords: true
            });
            parentPort.postMessage({
                id: message.id,
                ok: true,
                samples: result.audio.length,
                seed: result.seed,
                cutShort: result.cutShort,
                words: result.words,
                compute: result.compute,
                warnings: result.warnings
            });
        } catch (err) {
            parentPort.postMessage({ id: message.id, ok: false, error: { message: err.message, code: err.code } });
        }
    });
}

async function runMain() {
    const modelDir = process.argv[2] || process.env.NEUTTS_TEST_MODEL_DIR;
    if (!modelDir) {
        console.error('usage: node examples/worker.js <modelDir>');
        process.exitCode = 1;
        return;
    }
    const worker = new Worker(__filename, {
        workerData: { modelDir: path.resolve(modelDir), threads: 4 }
    });
    let nextId = 1;
    const pending = new Map();
    worker.on('message', (message) => {
        if (message.type === 'ready') {
            console.log('worker ready');
            sendSynthesize().catch((err) => { console.error(err); process.exitCode = 1; });
            return;
        }
        const waiter = pending.get(message.id);
        if (waiter) {
            pending.delete(message.id);
            waiter(message);
        }
    });
    worker.on('error', (err) => {
        console.error('worker error', err);
        process.exitCode = 1;
    });
    function request(payload) {
        return new Promise((resolve) => {
            pending.set(payload.id, resolve);
            worker.postMessage(payload);
        });
    }
    async function sendSynthesize() {
        const id = nextId++;
        const result = await request({
            id,
            type: 'synthesize',
            text: 'Hello from a worker thread.',
            voice: 'amelia',
            language: 'en',
            seed: 1993
        });
        console.log('result', JSON.stringify(result));
        const shutdownId = nextId++;
        const bye = await request({ id: shutdownId, type: 'shutdown' });
        console.log('shutdown', JSON.stringify(bye));
        await worker.terminate();
        process.exit(0);
    }
}

if (isMainThread) {
    runMain().catch((err) => { console.error(err); process.exitCode = 1; });
} else {
    runWorker().catch((err) => { console.error(err); process.exitCode = 1; });
}
