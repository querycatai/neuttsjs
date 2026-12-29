# Third-party notices

`neuttsjs` is an independent binding project. The JavaScript wrapper and N-API
addon source code are licensed under the MIT License (see `LICENSE`).

The prebuilt addon statically includes the NeuTTS Mini 1 C/C++ runtime from
<https://github.com/neuphonic/neutts> (pinned at tag `v2.0.1`, commit
`508ae30ef672c0c523365d1671fbbd29851ada4d`, runtime version `2.0.1`).
The runtime, the NeuTTS Mini 1 model weights, and the bundled voices are
subject to the **NeuTTS Open License v1.1**:

- Full license text: `licenses/NeuTTS-Open-License-1.1.txt`
- Upstream repository: <https://github.com/neuphonic/neutts>
- Commercial use limitation: annual revenue threshold of USD 1,000,000 as
  defined in the license, including generated Outputs.

The NeuTTS runtime contains third-party components, whose notices are shipped
under `licenses/runtime/` (including ggml, ICU, OpenJTalk, sentencepiece,
pypinyin, jieba, and other dependencies) and are also present in the upstream
repository.

The built-in voices under `voices/` and `data/neutts-data/` are copied from
the pinned upstream repository with their provenance/license notices preserved
(`voices/VOICES.md`). The test fixture `test/fixtures/greta.wav` is copied from
the upstream `samples/` directory for voice-cloning tests and is likewise
subject to the upstream license.

The model file sizes and sha256 digests in `lib/models.json` describe the
files of the pinned Hugging Face revision
`neuphonic/neutts-mini-1@0d00c58515ae2063ef41a9781a64005a0bab6ed0` and are used
only for integrity verification during download or startup. The runtime exports
these license terms as `LICENSE_INFO`; `neuttsjs-fetch-models` requires explicit
acceptance of the NeuTTS Open License v1.1 before downloading weights.

No endorsement by Neuphonic is implied.
