# neuttsjs

Native Node-API binding for **NeuTTS Mini 1** that runs in both Node.js and
fibjs. It wraps the official NeuTTS C runtime (`libneutts` 2.0.1) and exposes an
asynchronous, cancellable API with structured results and warnings.

## Features

- On-device text-to-speech using NeuTTS Mini 1 GGUF model files
- 24 kHz mono Float32 audio, 9 languages, 22 built-in voices
- Async-first API: `Promise` synthesis and `AsyncIterable` streaming
- `AbortSignal` cancellation and graceful `close()` for queued and active work
- Word-level timestamps (`index`, `text`, `start`, `end`) on synthesis and streams
- Voice cloning from `Float32Array`, WAV files, or existing `.mtv` files
- WAV encoder/decoder (`encodeWav` / `decodeWav`)
- Language-tag normalization (`zh-CN` -> `zh`, `en-GB` preserved)
- Text duration estimation and safe long-text splitting (`splitText`)
- Verified model downloading (`neuttsjs-fetch-models`, size + sha256)
- Works in both Node.js and fibjs (N-API, no background JS worker required)

## Install

```sh
npm install neuttsjs
# or
fibjs --install neuttsjs
```

`install.js` downloads the prebuilt `addon/neuttsjs.node` for the current
platform from GitHub Releases.

### Build from source

Requires CMake 3.20+, a C++20 compiler (clang 18/GCC 11+), and the repository
submodules:

```sh
git clone git@github.com:querycatai/neuttsjs.git
cd neuttsjs
git submodule update --init --recursive
bash build arm64 release -j16
```

The addon is copied to `addon/neuttsjs.node`.

## Models

The runtime text-front-end data (`data/neutts-data/`) and 22 built-in voices
(`voices/`) are bundled with the package. The GGUF model weights are **not**
bundled and are subject to the **NeuTTS Open License v1.1** and Hugging Face
gate.

Prepare model files with the CLI:

```sh
# backbone + decoder + encoder (default; encoder is needed for voice cloning)
npx neuttsjs-fetch-models --dir ./models --accept-license

# smaller CPU-only set (backbone + decoder only)
npx neuttsjs-fetch-models --dir ./models --cpu-only --accept-license

# include the Japanese dictionary (~107 MB)
npx neuttsjs-fetch-models --dir ./models --japanese --accept-license

# include CoreML models (Apple Silicon macOS, ~122 MB)
npx neuttsjs-fetch-models --dir ./models --coreml --accept-license
```

`HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN` is required for the gated repository.
Every file is checked against the pinned manifest in `lib/models.json`
(size and sha256); `neuttsjs-fetch-models --verify-only --dir ./models`
re-verifies an existing folder.

Or let the library download from Hugging Face (async helper, verified by the
same manifest):

```js
const { NeuTTSMini } = require('neuttsjs');

const tts = await NeuTTSMini.open({
  backboneRepo: 'neuphonic/neutts-mini-1',
  revision: '0d00c58515ae2063ef41a9781a64005a0bab6ed0',
  defaultLanguage: 'en'
});
```

Environment variables:

- `HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN`: Hugging Face read token
- `NEUTTS_CACHE_DIR` / `XDG_CACHE_HOME`: model cache location
- `NEUTTS_OFFLINE=1`: use cached/local files only
- `NEUTTS_TEST_MODEL_DIR`: model directory used by the test suite

## Usage

### Basic synthesis

```js
const { NeuTTSMini, encodeWav } = require('neuttsjs');

const tts = await NeuTTSMini.open({
  modelDir: './models',
  defaultLanguage: 'en',
  threads: 8,
  compute: 'cpu' // 'auto' | 'neural-engine' | 'cpu'
});

const result = await tts.synthesize('Hello from NeuTTS.', {
  voice: 'amelia',
  seed: 1993,
  includeWords: true
});
// result:
// {
//   audio: Float32Array,          // 24000 Hz mono
//   words: [{ index, text, start, end }],
//   seed: '1993',                 // decimal string, safe for JSON logs
//   cutShort: false,
//   compute: 'cpu',
//   warnings: [],
//   duration: 1.52
// }

const wav = encodeWav(result.audio); // 16-bit PCM, 24 kHz mono
require('fs').writeFileSync('out.wav', wav);
await tts.close();
```

### Cancellation and queueing

Each engine runs one model call at a time (the runtime requirement). Additional
calls are queued (default max 16) and can be cancelled while queued or active:

```js
const controller = new AbortController();
const pending = tts.synthesize('A long sentence...', {
  voice: 'amelia',
  signal: controller.signal
});
controller.abort();
await pending; // rejects with NeuttsError code ERR_NEUTTS_ABORTED
```

`close()` rejects new calls, cancels queued work, stops active work and waits
for the model to be released.

### Streaming

```js
const stream = tts.stream('Hello from NeuTTS.', {
  voice: 'amelia',
  includeWords: true
});

for await (const chunk of stream) {
  // chunk: { samples: Float32Array, words: Word[] }
  if (chunk.samples.length > 0)
    play(chunk.samples);
  for (const word of chunk.words)
    subtitle(word);
}

const summary = await stream.result;
// { seed, cutShort, stopped, aborted, abortReason, chunks, samples, wordCount, compute, warnings }
```

- Chunks are emitted as they are generated; sizes are not fixed and generation
  is not paced to real-time playback. A chunk may have `samples.length === 0`
  and still carry `words` (for example a words-only trailing chunk); never both
  empty. Total buffered audio for one call is bounded by the 30 s limit (~2.9 MB).
- `break` / `return()` cancels generation (`summary.stopped === true`,
  `summary.aborted === false`).
- `AbortSignal` aborts generation gracefully (`summary.aborted === true`,
  `summary.stopped === true`).
- `stream.abort(reason?)` does the same directly; `summary.abortReason` carries
  the reason when provided.
- `await stream.throw(err)` fails `stream.result` with `err` and stops generation;
  the engine remains usable for later calls. A `throw` inside your own `for await`
  body triggers `return()` (the iterator cleanup path, like `break`) rather than
  `throw()`; call `stream.throw(err)` explicitly if you need `result` to reject
  with that error.
- To use asynchronously in a server process, keep one engine per process/worker
  and serialize requests (the built-in queue does that for you).

### Voice cloning

```js
const { warnings } = await tts.addVoice(
  'my-voice',
  '/path/to/recording.wav', // or Float32Array, { samples, sampleRate }, or .mtv path
  'The transcript of the recording.',
  { language: 'en', saveAs: '/path/to/my-voice.mtv' }
);

const audio = await tts.synthesize('This is my cloned voice.', { voice: 'my-voice' });
await tts.removeVoice('my-voice');
```

`warnings` is an array of `{ code, message }` objects (`VOICE_SHORT`,
`VOICE_LONG`, `VOICE_NOISY`, `VOICE_TRANSCRIPT`, ...). Only clone voices you
have the right to use.

### Text utilities

```js
const {
  estimateDuration,
  maxTextLength,
  splitText,
  MAX_AUDIO_SECONDS
} = require('neuttsjs');

const seconds = estimateDuration('今天天气不错。', 'zh');
const limit = maxTextLength('zh'); // conservative, under 30 s
const pieces = splitText(longText, { language: 'zh', maxSeconds: 28 });
for (const piece of pieces)
  await tts.synthesize(piece, { language: 'zh', voice: 'mei' });
```

A single call produces at most 30 s of audio; text that clearly exceeds the
runtime limit rejects with `ERR_NEUTTS_TEXT_TOO_LONG`, and audio that reaches
the cap returns `cutShort: true` with a `TEXT_CUT_SHORT` warning.

## API

### Opening

```js
const tts = await NeuTTSMini.open(options);
```

`open()` resolves only after the native model is opened on a background thread;
model open is not cancellable (no abort point in the upstream runtime).
Missing files reject with `ERR_NEUTTS_NOT_FOUND`, unreadable weights with
`ERR_NEUTTS_INVALID_MODEL` (`status` carries the runtime status), and a failed
open releases its resources so a later `open()` succeeds normally.

Options:

- `modelDir`, `backbonePath`, `decoderPath`, `encoderPath`: local model files
- `backboneRepo`, `revision`, `cacheDir`, `hfToken`, `fetchImpl`, `offline`:
  remote model resolution/download (verified by manifest when using the
  default repo/revision)
- `verify`: `true` also verifies local model files against the manifest
- `dataDir`: override `data/neutts-data`
- `threads`: CPU threads (default `0` = runtime default)
- `compute`: `'auto'` (default, Neural Engine background), `'neural-engine'`
  (load at open), `'cpu'` (Neural Engine off)
- `defaultLanguage`: default language tag, normalized (`'en'` default)
- `queue`: `{ max?: number }` (default 16)

### Engine

- `synthesize(text, options)` -> `Promise<SynthesisResult>`
  - options: `voice`, `language`, `seed` (`number | bigint | string`),
    `includeWords` (default `true`), `signal`
- `stream(text, options)` -> `StreamHandle` (`AsyncIterable<StreamChunk>` with
  `.result: Promise<StreamSummary>`)
- `normalizeText(text, language?)` -> `Promise<string>`
- `listVoices()` -> `VoiceInfo[]` (built-ins and added clones)
- `addVoice(name, audio, transcript, options)` -> `Promise<{ warnings }>`
- `removeVoice(name)` -> `Promise<void>`
- `supportsLanguage(tag)` -> `boolean`
- `languageInfo(tag)` -> `{ code, supported, reason? }`
- `compute()` -> `'cpu' | 'loading' | 'neural-engine'` (safe during synthesis)
- `warmup()` -> `Promise<void>`
- `close()` -> `Promise<void>`
- Properties: `sampleRate` (`24000`), `watermarked` (`false`),
  `defaultLanguage`

### Module exports

```js
{
  NeuTTSMini, NeuttsError,
  ERROR_CODES, WARNING_CODES,
  encodeWav, decodeWav,
  estimateDuration, maxTextLength, splitText,
  normalizeLanguage, baseLanguage, SUPPORTED_LANGUAGES,
  MAX_AUDIO_SECONDS, SAMPLE_RATE, DEFAULT_SAMPLE_RATE,
  LICENSE_INFO, SPEAKERS, VOICES,
  fetchModels, verifyModelDir,
  version, runtimeVersion,
  DEFAULT_MODEL_REPO, DEFAULT_MODEL_REVISION,
  BACKBONE_FILE, DECODER_FILE, ENCODER_FILE
}
```

### Languages

Supported base languages: `en`, `fr`, `de`, `es`, `pt`, `it`, `ko`, `zh`, `ja`.
`normalizeLanguage` maps BCP-47 tags such as `zh-CN` -> `zh`, `en-US` -> `en`,
and keeps `en-GB` for British number/date reading. `languageInfo('ja')` reports
`missing-dictionary` when `japanese/sys.dic` is absent (use
`neuttsjs-fetch-models --japanese --accept-license`).

### Errors and warnings

`NeuttsError` carries a stable `code` (and optional `status`/`cause`). Use the
frozen `ERROR_CODES` / `WARNING_CODES` exports instead of hardcoding strings:

```js
const { ERROR_CODES } = require('neuttsjs');
if (err.code === ERROR_CODES.TEXT_TOO_LONG) { /* ... */ }
```

Error codes:

`ERR_NEUTTS_INVALID_ARG`, `ERR_NEUTTS_TEXT_TOO_LONG`,
`ERR_NEUTTS_UNSUPPORTED_LANGUAGE`, `ERR_NEUTTS_NOT_FOUND`,
`ERR_NEUTTS_INVALID_MODEL`, `ERR_NEUTTS_INVALID_VOICE`,
`ERR_NEUTTS_OUT_OF_MEMORY`, `ERR_NEUTTS_INTERNAL`, `ERR_NEUTTS_BUSY`,
`ERR_NEUTTS_CLOSED`, `ERR_NEUTTS_ABORTED`, `ERR_NEUTTS_NOT_SUPPORTED`,
`ERR_NEUTTS_HTTP_ERROR`, `ERR_NEUTTS_AUTH_REQUIRED`,
`ERR_NEUTTS_INTEGRITY`, `ERR_NEUTTS_ADDON_LOAD`.

Warnings are `{ code, message }` objects: `TEXT_CUT_SHORT`, `VOICE_SHORT`,
`VOICE_LONG`, `VOICE_EDGE_NOISE`, `VOICE_TIMING`, `VOICE_TRANSCRIPT`,
`VOICE_NOISY`, `VOICE_PHONE`, `VOICE_ECHO`, `VOICE_TRANSCRIPT_MISMATCH`
(also exported as `WARNING_CODES`). The library never writes warnings to the
console.

## Concurrency and resources

- One model instance synthesizes one call at a time; the JS queue serializes
  calls (`synthesize`, `stream`, `addVoice`, `removeVoice`, `normalizeText`).
- One model uses roughly 206 MB peak memory; open one engine per worker/process
  for parallel synthesis.
- `examples/worker.js` shows the same code running on Node.js and fibjs with one
  engine per worker thread.
- Model loading takes roughly 100 ms on Apple silicon; Neural Engine models
  (CoreML `.mlmodelc`) compile on first load and run in the background.
- `normalizeText`/`synthesize` include numbers, dates and symbols written out
  as the runtime reads them. Strip URLs, emails and code before synthesis if
  you do not want them spelled out.
- Word timestamps follow the normalized text: Chinese words are pinyin with
  tone numbers, Japanese words are kana. `Word.index` preserves ordering.

## License and compliance

- The binding source is **MIT** licensed.
- The bundled NeuTTS runtime, model weights, data and voices are subject to
  the **NeuTTS Open License v1.1** (`licenses/NeuTTS-Open-License-1.1.txt`).
  Commercial use of the work, derivative works and **generated outputs** is
  limited to legal entities whose annual revenue does not exceed USD 1,000,000;
  above that threshold a separate license is required.
- `LICENSE_INFO` exposes the key terms at runtime
  (`binding`, `runtime`, `commercialRevenueThresholdUsd`, `outputsCovered`,
  `watermark`).
- Perth audio watermarking is not included: `watermarked` is always `false`
  and `watermark: true` throws `ERR_NEUTTS_NOT_SUPPORTED`; if traceability is
  required, post-process the audio in the host application.
- Only clone a voice you have the right to use.
- Telemetry is compiled off and no usage data is reported by this addon.

See `THIRD_PARTY_NOTICES.md` and `licenses/` for third-party notices.

## Platform support

Release builds follow the `fib-addon` CI matrix: Linux (x64, ia32, arm64, arm,
mips64, ppc64, riscv64, loong64, loong64ow; glibc and Alpine/musl), Android,
Windows (x64, ia32, arm64), and macOS (arm64/x64). ARM Linux builds need
Armv8.2 dot-product and fp16; x86 builds need AVX2.

## Tests

The test suite uses `node:test` and runs on both Node.js and fibjs:

```sh
NEUTTS_TEST_MODEL_DIR=/path/to/models node --test test/index.js
NEUTTS_TEST_MODEL_DIR=/path/to/models fibjs --test test/index.js
```

Model-dependent tests are skipped unless `NEUTTS_TEST_MODEL_DIR` contains
`neutts-backbone-q8_0.gguf` and `neutts-decoder-q8_0.gguf` (and optionally
`neutts-voice-encoder-q8_0.gguf` for cloning tests).
