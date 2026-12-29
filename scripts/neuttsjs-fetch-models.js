#!/usr/bin/env node
const path = require('path');
const modelFiles = require('../lib/model');
const { NeuttsError } = require('../lib/errors');

const USAGE = `Usage: neuttsjs-fetch-models --dir <path> [options]

Download NeuTTS Mini 1 model files with size/sha256 verification.

Options:
  --dir <path>          target directory for model files (required)
  --include <groups>    comma-separated: backbone,decoder,encoder,japanese,coreml
  --cpu-only            shorthand for --include backbone,decoder (skips encoder and CoreML)
  --japanese            include the Japanese dictionary (japanese/*, ~107 MB)
  --coreml              include CoreML models (.mlmodelc, macOS Apple Silicon)
  --repo <owner/name>   Hugging Face repository (default: neuphonic/neutts-mini-1)
  --revision <rev>      revision, tag or commit
  --accept-license      confirm you accept the NeuTTS Open License v1.1
  --dry-run             print what would be downloaded
  --verify-only         verify existing files in --dir and exit
  --force               re-download files even if present
  --no-verify           skip size/sha256 checks (not recommended)
  --help                show this help

Environment:
  HF_TOKEN / HUGGING_FACE_HUB_TOKEN   Hugging Face read token (gated repo)
`;

function parseArgs(argv) {
    const options = {
        dir: null,
        include: null,
        cpuOnly: false,
        japanese: false,
        coreml: false,
        repo: null,
        revision: null,
        acceptLicense: false,
        dryRun: false,
        verifyOnly: false,
        force: false,
        verify: true,
        help: false
    };
    for (let i = 0; i < argv.length; i++) {
        let arg = argv[i];
        let value = null;
        const eq = arg.indexOf('=');
        if (arg.startsWith('--') && eq !== -1) {
            value = arg.slice(eq + 1);
            arg = arg.slice(0, eq);
        }
        const need = () => {
            if (value !== null)
                return value;
            if (i + 1 >= argv.length)
                throw new NeuttsError(arg + ' requires a value', { code: 'ERR_NEUTTS_INVALID_ARG' });
            return argv[++i];
        };
        switch (arg) {
            case '--dir': options.dir = need(); break;
            case '--include': options.include = need(); break;
            case '--cpu-only': options.cpuOnly = true; break;
            case '--japanese': options.japanese = true; break;
            case '--coreml': options.coreml = true; break;
            case '--repo': options.repo = need(); break;
            case '--revision': options.revision = need(); break;
            case '--accept-license': options.acceptLicense = true; break;
            case '--dry-run': options.dryRun = true; break;
            case '--verify-only': options.verifyOnly = true; break;
            case '--force': options.force = true; break;
            case '--no-verify': options.verify = false; break;
            case '--help':
            case '-h': options.help = true; break;
            default:
                throw new NeuttsError('unknown option: ' + arg, { code: 'ERR_NEUTTS_INVALID_ARG' });
        }
    }
    return options;
}

function selectedGroups(options) {
    let include;
    if (options.include)
        include = options.include.split(',').map((s) => s.trim()).filter(Boolean);
    else if (options.cpuOnly)
        include = ['backbone', 'decoder'];
    else
        include = ['backbone', 'decoder', 'encoder'];
    if (options.japanese && include.indexOf('japanese') === -1)
        include.push('japanese');
    if (options.coreml && include.indexOf('coreml') === -1)
        include.push('coreml');
    if (options.cpuOnly) {
        include = include.filter((g) => g !== 'encoder' && g !== 'coreml');
    }
    return include;
}

function licenseNotice(accepted) {
    const lines = [
        'NeuTTS model weights, data and voices are subject to the NeuTTS Open License v1.1.',
        'Commercial use of the Work, Derivative Works and Outputs is limited to entities whose',
        'annual revenue does not exceed USD 1,000,000 (see the license for the exact terms).',
        'License text: ' + path.join(__dirname, '..', 'licenses', 'NeuTTS-Open-License-1.1.txt')
    ];
    if (!accepted)
        lines.push('Pass --accept-license to confirm you accept these terms.');
    return lines.join('\n');
}

async function main(argv, deps) {
    deps = deps || {};
    const log = deps.log || ((line) => console.log(line));
    const logError = deps.error || ((line) => console.error(line));
    const fetchModelsImpl = deps.fetchModels || modelFiles.fetchModels;
    const verifyModelDirImpl = deps.verifyModelDir || modelFiles.verifyModelDir;

    let options;
    try {
        options = parseArgs(argv || process.argv.slice(2));
    } catch (err) {
        logError('[ERROR] ' + (err && err.message || err));
        logError(USAGE);
        return 1;
    }
    if (options.help) {
        log(USAGE);
        return 0;
    }
    if (!options.dir) {
        logError('[ERROR] --dir is required');
        logError(USAGE);
        return 1;
    }

    if (options.verifyOnly) {
        const report = verifyModelDirImpl(options.dir);
        let failed = false;
        for (const entry of report) {
            if (entry.ok) {
                log('[OK]   ' + entry.path + ' (' + entry.actual.size + ' bytes)');
            } else if (entry.missing) {
                log('[MISS] ' + entry.path);
                if (entry.path === modelFiles.BACKBONE_FILE || entry.path === modelFiles.DECODER_FILE)
                    failed = true;
            } else {
                failed = true;
                log('[FAIL] ' + entry.path + ' expected ' +
                    JSON.stringify(entry.expected) + ' got ' + JSON.stringify(entry.actual));
            }
        }
        return failed ? 1 : 0;
    }

    log(licenseNotice(options.acceptLicense));
    const include = selectedGroups(options);
    const repo = options.repo || modelFiles.DEFAULT_REPO;
    const revision = options.revision || (repo === modelFiles.DEFAULT_REPO ? modelFiles.DEFAULT_REVISION : 'main');
    log('[INFO] repo ' + repo + ' @ ' + revision);
    log('[INFO] target ' + path.resolve(options.dir));
    log('[INFO] groups ' + include.join(','));

    if (options.dryRun) {
        const manifest = modelFiles.MODEL_MANIFEST;
        const isDefault = repo === modelFiles.DEFAULT_REPO && revision === modelFiles.DEFAULT_REVISION;
        for (const group of include) {
            if (group === 'coreml') {
                log('[DRY-RUN] coreml: list .mlmodelc files from Hugging Face tree API and download them');
                continue;
            }
            const entries = isDefault && manifest.groups[group]
                ? manifest.groups[group]
                : [{ path: group === 'japanese' ? 'japanese/*' : (group + ' file') }];
            for (const entry of entries) {
                const size = entry.size !== undefined ? ' (' + entry.size + ' bytes)' : '';
                log('[DRY-RUN] ' + group + ': ' + entry.path + size);
            }
        }
        return 0;
    }

    if (!options.acceptLicense) {
        logError('[ERROR] --accept-license is required to download model files');
        return 1;
    }

    try {
        const result = await fetchModelsImpl({
            dir: options.dir,
            repo,
            revision,
            include,
            acceptLicense: true,
            force: options.force,
            verify: options.verify
        });
        for (const file of result.files) {
            log((file.skipped ? '[SKIP] ' : '[GET ] ') + file.path + ' (' + file.size + ' bytes' +
                (file.sha256 ? ', sha256 ' + file.sha256 : '') + ')');
        }
        log('[INFO] wrote ' + result.manifestPath);
        log('[INFO] done: ' + result.files.length + ' files');
        return 0;
    } catch (err) {
        logError('[ERROR] ' + (err && err.message || err));
        return 1;
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then(
        (code) => { process.exitCode = code; },
        (err) => {
            console.error('[ERROR]', err && err.stack ? err.stack : err);
            process.exitCode = 1;
        }
    );
}

module.exports = { main, parseArgs, selectedGroups };
