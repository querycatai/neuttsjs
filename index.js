const fs = require('fs');
const path = require('path');

const native = require('./lib/native');
const { NeuTTSMini, SAMPLE_RATE } = require('./lib/engine');
const { NeuttsError } = require('./lib/errors');
const { decodeWav, encodeWav, DEFAULT_SAMPLE_RATE } = require('./lib/wav');
const { estimateDuration, maxTextLength, splitText, MAX_AUDIO_SECONDS } = require('./lib/text');
const { SUPPORTED_LANGUAGES, normalizeLanguage, baseLanguage } = require('./lib/languages');
const { createLicenseInfo } = require('./lib/license');
const voices = require('./lib/voices');
const modelFiles = require('./lib/model');
const { ERROR_CODES, WARNING_CODES } = require('./lib/codes');
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const runtimeVersion = native.runtimeVersion();

module.exports = {
    NeuTTSMini,
    NeuttsError,
    ERROR_CODES,
    WARNING_CODES,
    encodeWav,
    decodeWav,
    estimateDuration,
    maxTextLength,
    splitText,
    normalizeLanguage,
    baseLanguage,
    SUPPORTED_LANGUAGES,
    MAX_AUDIO_SECONDS,
    SAMPLE_RATE,
    DEFAULT_SAMPLE_RATE,
    LICENSE_INFO: createLicenseInfo(runtimeVersion),
    SPEAKERS: voices.SPEAKERS,
    VOICES: voices.listVoices(),
    version: packageJson.version,
    runtimeVersion,
    BACKBONE_FILE: modelFiles.BACKBONE_FILE,
    DECODER_FILE: modelFiles.DECODER_FILE,
    ENCODER_FILE: modelFiles.ENCODER_FILE,
    DEFAULT_MODEL_REPO: modelFiles.DEFAULT_REPO,
    DEFAULT_MODEL_REVISION: modelFiles.DEFAULT_REVISION,
    fetchModels: modelFiles.fetchModels,
    verifyModelDir: modelFiles.verifyModelDir
};
