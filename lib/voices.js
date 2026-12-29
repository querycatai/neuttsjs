const fs = require('fs');
const path = require('path');
const { WARNING_CODES } = require('./codes');

const voicesDir = path.join(__dirname, '..', 'voices');
const metadata = JSON.parse(fs.readFileSync(path.join(voicesDir, 'voices.json'), 'utf8'));
const SPEAKERS = Object.freeze(Object.keys(metadata));

const OTHER_TRANSCRIPT_MESSAGE = "The transcript doesn't match this voice file, so speech may come out wrong: use the transcript and language the voice was made with.";

const VOICE_WARNINGS = Object.freeze([
    Object.freeze({ bit: 1, code: WARNING_CODES.VOICE_SHORT, message: 'A recording under 3 seconds clones the voice less closely; 5 to 8 seconds works best.' }),
    Object.freeze({ bit: 2, code: WARNING_CODES.VOICE_LONG, message: 'A long recording slows every request; 5 to 8 seconds is enough.' }),
    Object.freeze({ bit: 4, code: WARNING_CODES.VOICE_EDGE_NOISE, message: 'There may be a sound just before the first word or after the last; trimming it can help.' }),
    Object.freeze({ bit: 8, code: WARNING_CODES.VOICE_TIMING, message: "Some of this voice's word timings may be off." }),
    Object.freeze({ bit: 16, code: WARNING_CODES.VOICE_TRANSCRIPT, message: "The transcript doesn't seem to match the recording, or the speech is unclear: check that it has every word they say, and only those." }),
    Object.freeze({ bit: 32, code: WARNING_CODES.VOICE_NOISY, message: 'The recording is noisy, and the voice will be too: record somewhere quieter.' }),
    Object.freeze({ bit: 64, code: WARNING_CODES.VOICE_PHONE, message: 'The recording has no sound above 4 kHz, like a phone call, and the voice will sound the same: use a recording made at 16 kHz or more.' }),
    Object.freeze({ bit: 128, code: WARNING_CODES.VOICE_ECHO, message: 'The recording has a lot of echo, and the voice will too: record closer to the microphone.' })
]);

function voiceInfo(name) {
    return Object.prototype.hasOwnProperty.call(metadata, name) ? metadata[name] : null;
}

function voicePath(name) {
    return path.join(voicesDir, name + '.mtv');
}

function listVoices() {
    return SPEAKERS.map((id) => {
        const info = metadata[id];
        return Object.freeze({
            id,
            language: info.language,
            transcript: info.transcript,
            gender: info.gender,
            seconds: info.seconds,
            builtin: true
        });
    });
}

function warningsFromBits(bits) {
    const out = [];
    for (const entry of VOICE_WARNINGS) {
        if (bits & entry.bit)
            out.push({ code: entry.code, message: entry.message });
    }
    return out;
}

function openVoiceWarnings(bits) {
    const out = [];
    if (bits & 16)
        out.push({ code: WARNING_CODES.VOICE_TRANSCRIPT_MISMATCH, message: OTHER_TRANSCRIPT_MESSAGE });
    for (const entry of VOICE_WARNINGS) {
        if (entry.bit === 16)
            continue;
        if (bits & entry.bit)
            out.push({ code: entry.code, message: entry.message });
    }
    return out;
}

module.exports = {
    metadata,
    SPEAKERS,
    VOICE_WARNINGS,
    OTHER_TRANSCRIPT_MESSAGE,
    voiceInfo,
    voicePath,
    listVoices,
    warningsFromBits,
    openVoiceWarnings
};
