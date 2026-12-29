const { describe, it } = require('node:test');
const assert = require('assert');

const installer = require('../install');

function writeAscii(view, offset, text, length) {
    for (let i = 0; i < length; i++)
        view.setUint8(offset + i, i < text.length ? text.charCodeAt(i) : 0);
}

function tarEntry(filename, content, mode, typeflag) {
    const data = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    const blocks = new Uint8Array(512 + Math.ceil(data.length / 512) * 512);
    const view = new DataView(blocks.buffer);
    writeAscii(view, 0, filename, 100);
    writeAscii(view, 100, mode || '0000755', 8);
    writeAscii(view, 108, '0000000', 8);
    writeAscii(view, 116, '0000000', 8);
    writeAscii(view, 124, data.length.toString(8).padStart(11, '0') + '\0', 12);
    writeAscii(view, 136, '00000000000', 12);
    writeAscii(view, 148, '        ', 8);
    view.setUint8(156, (typeflag || '0').charCodeAt(0));
    writeAscii(view, 257, 'ustar\0', 6);
    writeAscii(view, 263, '00', 2);
    let sum = 0;
    for (let i = 0; i < 512; i++)
        sum += blocks[i];
    writeAscii(view, 148, sum.toString(8).padStart(6, '0') + '\0 ', 8);
    blocks.set(data, 512);
    return blocks;
}

function makeTarArchive(entries) {
    const parts = entries.map((entry) =>
        tarEntry(entry.filename, entry.content, entry.mode, entry.typeflag));
    let total = 1024;
    for (const part of parts)
        total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out.buffer;
}

function makeTar(filename, content, mode) {
    return makeTarArchive([{ filename, content, mode }]);
}

describe('installer', () => {
    it('builds release URLs from package binary metadata', () => {
        const pkg = installer.packageJson;
        assert.equal(pkg.name, 'neuttsjs');
        assert.equal(pkg.repository.url, 'git+https://github.com/querycatai/neuttsjs.git');
        assert.equal(pkg.binary.module_name, 'neuttsjs');
        assert.equal(pkg.binary.module_path, './addon');
        assert.equal(
            installer.binaryUrl('0.1.0', 'linux', 'x64', false),
            'https://github.com/querycatai/neuttsjs/releases/download/0.1.0/neuttsjs-linux-x64-release.tar.gz'
        );
        assert.equal(
            installer.binaryUrl('0.1.0', 'linux', 'mips64el', true),
            'https://github.com/querycatai/neuttsjs/releases/download/0.1.0/neuttsjs-alpine-mips64-release.tar.gz'
        );
        assert.equal(
            installer.binaryUrl('1.2.3', 'win32', 'ppc64le', false),
            'https://github.com/querycatai/neuttsjs/releases/download/1.2.3/neuttsjs-win32-ppc64-release.tar.gz'
        );
        assert.equal(installer.normalize_arch('mips64el'), 'mips64');
        assert.equal(installer.normalize_arch('ppc64le'), 'ppc64');
        assert.equal(installer.normalize_arch('arm64'), 'arm64');
        assert.equal(typeof installer.is_musl(), 'boolean');
    });

    it('expands templates case-sensitively', () => {
        const matches = installer.binaryMatches('2.0.0', 'darwin', 'arm64', false);
        assert.equal(
            installer.expandTemplate('{module_name}-{platform}-{arch}-{version}.tar.gz', matches),
            'neuttsjs-darwin-arm64-2.0.0.tar.gz'
        );
        assert.equal(
            installer.expandTemplate('{unknown}-{version}', matches),
            '{unknown}-2.0.0'
        );
    });

    it('extracts a single file from a tar archive', () => {
        const buffer = makeTar('neuttsjs.node', 'addon-bytes');
        const files = installer.untar(buffer);
        assert.equal(files.length, 1);
        assert.equal(files[0].filename, 'neuttsjs.node');
        assert.equal(files[0].mode, '0000755');
        assert.equal(Buffer.from(files[0].fileData).toString(), 'addon-bytes');
        assert.deepStrictEqual(installer.untar(new ArrayBuffer(1024)), []);
    });

    it('ignores PAX headers and AppleDouble entries', () => {
        const buffer = makeTarArchive([
            { filename: 'addon/PaxHeader/neuttsjs.node', content: '30', typeflag: 'x' },
            { filename: 'addon/._neuttsjs.node', content: 'resource-fork' },
            { filename: 'addon/neuttsjs.node', content: 'addon-bytes', mode: '0000755' }
        ]);
        const files = installer.untar(buffer);
        assert.equal(files.length, 1);
        assert.equal(files[0].filename, 'addon/neuttsjs.node');
        assert.equal(Buffer.from(files[0].fileData).toString(), 'addon-bytes');
    });
});
