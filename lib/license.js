const COMMERCIAL_REVENUE_THRESHOLD_USD = 1000000;

function createLicenseInfo(runtimeVersion) {
    return Object.freeze({
        binding: 'MIT',
        runtime: 'NeuTTS-Open-License-1.1',
        runtimeVersion: String(runtimeVersion || ''),
        runtimeLicenseFile: 'licenses/NeuTTS-Open-License-1.1.txt',
        commercialRevenueThresholdUsd: COMMERCIAL_REVENUE_THRESHOLD_USD,
        outputsCovered: true,
        watermark: 'not-implemented'
    });
}

module.exports = {
    createLicenseInfo
};
