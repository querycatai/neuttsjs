# neuttsjs

Native Node-API addon for **NeuTTS Mini 1** that runs in both Node.js and
fibjs. It wraps the official NeuTTS C runtime (`libneutts`, version 2.0.1)
and exposes an API aligned with the official Python `NeuTTSMini` class.

## Features

- On-device text-to-speech using the NeuTTS Mini 1 GGUF model files
- 24 kHz mono Float32 audio, 9 languages, 22 built-in voices
- Synchronous synthesis and word-level timestamps
- Streaming audio/word callbacks with early-stop support
- Voice cloning from raw `Float32Array` samples, WAV files, or existing `.mtv`
  voice files
- Works in both Node.js and fibjs (N-API)
- Optional Hugging Face model downloader with cache and offline mode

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
bash build x64 release -j16
```

The addon is copied to `addon/neuttsjs.node`.

## Models and data

The runtime text-front-end data (`data/neutts-data/`) and 22 built-in voices
(`voices/`) are bundled with the npm package. The GGUF model weights are not
bundled and are subject to the NeuTTS Open License v1.1 and Hugging Face gate.

Provide local model files (a folder containing `neutts-backbone-q8_0.gguf` and
`neutts-decoder-q8_0.gguf`; `neutts-voice-encoder-q8_0.gguf` is needed only for
voice cloning):

```js
const { NeuTTSMini } = require('neuttsjs');

const tts = new NeuTTSMini({
  modelDir: '/path/to/neutts-mini-1',
  language: 'en',
  nThreads: 8,
  seed: 1993
});
```

Or download from Hugging Face using the async helper (`HF_TOKEN` is required
for gated official repositories):

```js
const tts = await NeuTTSMini.open({
  backboneRepo: 'neuphonic/neutts-mini-1',
  revision: '0d00c58515ae2063ef41a9781a64005a0bab6ed0',
  language: 'en'
});
```

Relevant environment variables:

- `HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN`: Hugging Face token
- `NEUTTS_CACHE_DIR` / `XDG_CACHE_HOME`: model cache location
- `NEUTTS_OFFLINE=1`: use cached/local files only
- `NEUTTS_TEST_MODEL_DIR`: model directory used by the test suite

## Usage

### Basic synthesis

```js
const { NeuTTSMini } = require('neuttsjs');

const tts = new NeuTTSMini({
  modelDir: '/path/to/neutts-mini-1',
  seed: 1993,
  nThreads: 8
});

const audio = tts.infer('Hello from NeuTTS.', { speaker: 'amelia' });
console.log(audio instanceof Float32Array, audio.length);
tts.close();
```

### Words and streaming

```js
const { audio, words } = tts.inferWithWords('Hello from NeuTTS.', {
  speaker: 'amelia'
});
// words: [{ text, start, end }, ...]

const summary = tts.inferStream('Hello from NeuTTS.', { speaker: 'amelia' }, (chunk) => {
  // 24 kHz mono Float32Array; return false to stop early
});

tts.inferStreamWithWords('Hello from NeuTTS.', { speaker: 'amelia' }, (chunk, newWords) => {
  // newWords are the words finalized since the previous chunk
});
```

### Voice cloning

```js
const { warnings } = await tts.addVoice(
  'my-voice',
  '/path/to/recording.wav', // or Float32Array, or an existing .mtv path
  'The transcript of the recording.',
  { language: 'en', saveAs: '/path/to/my-voice.mtv' }
);

const cloned = tts.infer('This is my cloned voice.', { speaker: 'my-voice' });
tts.removeVoice('my-voice');
```

## API

### `new NeuTTSMini(options)`

Synchronous constructor for local model files. Options:

- `modelDir`: local folder containing the GGUF model files
- `backbonePath`, `decoderPath`, `encoderPath`: explicit file paths
- `backboneRepo`, `revision`, `cacheDir`, `hfToken`, `offline`: remote model
  resolution options. The synchronous constructor accepts already-cached files;
  use `await NeuTTSMini.open(options)` to download missing files.
- `dataDir`: override `data/neutts-data`
- `language` (default `'en'`), `seed` (non-negative integer or `BigInt` from
  `0` to `2^64 - 1`; default random), `nThreads` (default `0`),
  `neuralEngine` (`'background' | 'wait' | 'off'`)
- `watermark`: only `false`/`undefined` is supported; `true` throws
  `ERR_NEUTTS_NOT_SUPPORTED`
- `telemetry`: ignored; this build disables telemetry (`NEUTTS_TELEMETRY_DEFAULT=-1`)

### Properties

- `sampleRate`: always `24000`
- `language`: current default language (setter validates support)
- `compute`: `'cpu' | 'cpu (neural engine loading)' | 'neural engine'`
- `watermarked`: always `false` (Perth watermarking is not included)
- `lastSeed`, `lastCutShort`
- Static `NeuTTSMini.SPEAKERS`, `BACKBONE_FILE`, `DECODER_FILE`, `ENCODER_FILE`

### Methods

- `infer(text, { speaker, language, seed })` -> `Float32Array`
- `inferWithWords(text, options)` -> `{ audio, words }`
- `inferStream(text, options, onChunk)` -> summary object
- `inferStreamWithWords(text, options, onChunk)` -> summary object
- `addVoice(name, audio, transcript, options)` -> `Promise<{ warnings }>`
- `removeVoice(name)`
- `warmup()`
- `normalise(text, language)` -> normalized text
- `supportsLanguage(language)` -> boolean
- `close()`
- `ready()` -> resolved `Promise` (compatibility helper)
- `NeuTTSMini.open(options)` -> `Promise<NeuTTSMini>`

## Differences from the official Python `NeuTTSMini`

- Local model construction is synchronous; network model downloads use
  `await NeuTTSMini.open(options)`.
- `addVoice` returns a Promise (`await tts.addVoice(...)`) because the encoder
  may need to be downloaded.
- Streaming uses synchronous callbacks rather than a generator; returning
  `false` from the chunk callback stops generation early.
- Perth watermarking is not implemented (`watermark: true` throws).
- Audio cloning accepts `Float32Array` (+ `sampleRate`), `[samples, sampleRate]`
  tuples, `{ samples, sampleRate }`, PCM/float WAV files, or `.mtv`; other audio
  encodings (FLAC/OGG/MP3) are not decoded.
- CoreML `.mlmodelc` files and the Japanese `japanese/sys.dic` dictionary are
  not downloaded automatically by the JS downloader; provide them in the model
  folder (or download them from the model repository manually).
- `inferStream` / `inferStreamWithWords` are synchronous callback streams; call
  `onChunk` returning `false` to stop early. There is no background-thread
  AsyncIterable yet, and `close()` cannot interrupt a running synchronous
  stream from outside its callback.
- NeuTTS-Air / NeuTTS-Nano / NeuTTS-2E are separate runtimes (llama.cpp/ONNX /
  PyTorch) and are not included in this Mini 1 package.

## Tests

The test suite uses `node:test` and runs on both Node.js and fibjs:

```sh
node --test test/index.js
fibjs --test test/index.js
```

Model-dependent tests are skipped unless `NEUTTS_TEST_MODEL_DIR` points to a
folder containing `neutts-backbone-q8_0.gguf` and `neutts-decoder-q8_0.gguf`
(and optionally `neutts-voice-encoder-q8_0.gguf`):

```sh
NEUTTS_TEST_MODEL_DIR=/path/to/neutts-mini-1 node --test test/index.js
NEUTTS_TEST_MODEL_DIR=/path/to/neutts-mini-1 fibjs --test test/index.js
```

## License and privacy

The binding source is MIT licensed. The bundled NeuTTS runtime, model weights,
data, and voices are subject to the **NeuTTS Open License v1.1**; see
`licenses/NeuTTS-Open-License-1.1.txt` and `THIRD_PARTY_NOTICES.md`. Telemetry
is compiled off and no usage data is reported by this addon.
