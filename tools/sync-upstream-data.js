// Sync runtime data and built-in voices from the pinned neutts submodule.
// Usage: node tools/sync-upstream-data.js [path/to/neutts-data]
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const neutts = path.join(root, 'neutts');

function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const from = path.join(src, entry.name);
        const to = path.join(dest, entry.name);
        if (entry.isDirectory())
            copyDir(from, to);
        else
            fs.copyFileSync(from, to);
    }
}

function main() {
    const sourceData = process.argv[2] || path.join(root, 'out', 'Linux_x64_release', 'neutts-data');
    if (!fs.existsSync(sourceData)) {
        console.error('neutts-data not found at ' + sourceData);
        console.error('Build the runtime first (bash build x64 release) or pass the neutts-data path.');
        process.exit(1);
    }
    copyDir(sourceData, path.join(root, 'data', 'neutts-data'));

    const voicesSrc = path.join(neutts, 'neutts', 'voices');
    const voicesDst = path.join(root, 'voices');
    fs.mkdirSync(voicesDst, { recursive: true });
    for (const entry of fs.readdirSync(voicesSrc)) {
        if (entry === 'voices.json' || entry.endsWith('.mtv') || entry === 'VOICES.md')
            fs.copyFileSync(path.join(voicesSrc, entry), path.join(voicesDst, entry));
    }

    const licensesDst = path.join(root, 'licenses');
    fs.mkdirSync(licensesDst, { recursive: true });
    fs.copyFileSync(path.join(neutts, 'LICENSE'), path.join(licensesDst, 'NeuTTS-Open-License-1.1.txt'));
    copyDir(path.join(neutts, 'runtime', 'licenses'), path.join(licensesDst, 'runtime'));

    console.log('Synced neutts-data, voices and licenses from ' + neutts);
}

main();
