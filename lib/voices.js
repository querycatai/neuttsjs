const fs = require('fs');
const path = require('path');

const voicesDir = path.join(__dirname, '..', 'voices');
const metadata = JSON.parse(fs.readFileSync(path.join(voicesDir, 'voices.json'), 'utf8'));
const SPEAKERS = Object.freeze(Object.keys(metadata));

function voiceInfo(name) {
    return Object.prototype.hasOwnProperty.call(metadata, name) ? metadata[name] : null;
}

function voicePath(name) {
    return path.join(voicesDir, name + '.mtv');
}

module.exports = {
    voicesDir,
    metadata,
    SPEAKERS,
    voiceInfo,
    voicePath
};
