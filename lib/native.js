const path = require('path');
const { NeuttsError, CODES } = require('./errors');

const addonPath = path.join(__dirname, '..', 'addon', 'neuttsjs.node');

let native;
try {
    native = require(addonPath);
} catch (err) {
    const wrapped = new NeuttsError(
        'Failed to load addon ' + addonPath + '. ' +
        'Run `npm install` (or `fibjs --install neuttsjs`) to download the prebuilt binary, ' +
        'or `bash build ' + process.arch + ' release` locally. Original error: ' + (err && err.message || err),
        { code: CODES.ADDON_LOAD, cause: err }
    );
    throw wrapped;
}

module.exports = native;
