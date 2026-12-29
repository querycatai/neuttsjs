const fs = require('fs');
const path = require('path');

let native;
const addonPath = path.join(__dirname, 'addon', 'neuttsjs.node');
try {
    native = require(addonPath);
} catch (err) {
    const wrapped = new Error(
        'Failed to load addon ' + addonPath + '. ' +
        'Run `npm install` (or `fibjs --install neuttsjs`) to download the prebuilt binary, ' +
        'or `bash build x64 release` locally. Original error: ' + (err && err.message || err)
    );
    wrapped.code = 'ERR_NEUTTS_ADDON_LOAD';
    wrapped.cause = err;
    throw wrapped;
}

const { createNeuTTSMini, Word } = require('./lib/mini');
const { NeuttsError } = require('./lib/errors');
const voices = require('./lib/voices');
const modelFiles = require('./lib/model');
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const NeuTTSMini = createNeuTTSMini(native);

module.exports = {
    NeuTTSMini,
    Word,
    NeuttsError,
    SPEAKERS: voices.SPEAKERS,
    version: packageJson.version,
    runtimeVersion: native.runtimeVersion(),
    BACKBONE_FILE: modelFiles.BACKBONE_FILE,
    DECODER_FILE: modelFiles.DECODER_FILE,
    ENCODER_FILE: modelFiles.ENCODER_FILE
};
