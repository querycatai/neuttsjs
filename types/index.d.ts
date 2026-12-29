export type ComputeMode = 'cpu' | 'loading' | 'neural-engine';

export interface AbortSignalLike {
    readonly aborted: boolean;
    readonly reason?: unknown;
    addEventListener?(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
    removeEventListener?(type: 'abort', listener: () => void): void;
}

export interface ModelOptions {
    backboneRepo?: string;
    revision?: string;
    modelDir?: string;
    backbonePath?: string;
    decoderPath?: string;
    encoderPath?: string;
    cacheDir?: string;
    hfToken?: string;
    fetchImpl?: (url: string, init?: { headers?: Record<string, string> }) => Promise<any>;
    offline?: boolean;
    dataDir?: string;
    threads?: number;
    compute?: 'auto' | 'neural-engine' | 'cpu';
    defaultLanguage?: string;
    queue?: { max?: number };
    verify?: boolean;
    watermark?: boolean;
}

export interface SynthesizeOptions {
    voice?: string;
    language?: string;
    seed?: number | bigint | string | null;
    includeWords?: boolean;
    signal?: AbortSignalLike | null;
}

export interface Word {
    index: number;
    text: string;
    start: number;
    end: number;
}

export interface Warning {
    code: string;
    message: string;
}

export interface SynthesisResult {
    audio: Float32Array;
    words: Word[];
    seed: string;
    cutShort: boolean;
    compute: ComputeMode;
    warnings: Warning[];
    duration: number;
}

/**
 * A stream chunk. `samples` may be empty when the chunk only carries `words`
 * (for example a trailing words-only chunk); chunks are never both empty and
 * their sizes are not fixed.
 */
export interface StreamChunk {
    samples: Float32Array;
    words: Word[];
}

export interface StreamSummary {
    seed: string;
    cutShort: boolean;
    stopped: boolean;
    aborted: boolean;
    abortReason?: unknown;
    chunks: number;
    samples: number;
    wordCount: number;
    compute: ComputeMode;
    warnings: Warning[];
}

export interface StreamHandle extends AsyncIterable<StreamChunk> {
    next(): Promise<IteratorResult<StreamChunk>>;
    /** Cancels iteration like `break`; `result` resolves with `stopped: true`. */
    return(): Promise<IteratorResult<StreamChunk>>;
    /** Cancels generation directly; `result` resolves with `aborted: true` and `abortReason`. */
    abort(reason?: unknown): void;
    /** Fails `result` with `err` and stops generation; the engine stays usable. */
    throw(err: unknown): Promise<never>;
    result: Promise<StreamSummary>;
}

export interface VoiceInfo {
    id: string;
    language: string;
    transcript: string;
    gender: string | null;
    seconds: number | null;
    builtin: boolean;
}

export interface AddVoiceOptions {
    language?: string;
    saveAs?: string;
    encoderPath?: string;
    sampleRate?: number;
    signal?: AbortSignalLike | null;
}

export interface AddVoiceResult {
    warnings: Warning[];
}

export interface LanguageInfo {
    code: string | null;
    supported: boolean;
    reason?: 'unsupported-language' | 'missing-dictionary' | 'unsupported-by-model' | 'invalid-language';
}

export interface WavEncodeOptions {
    sampleRate?: number;
    format?: 'pcm16' | 'f32le';
}

export interface DecodedWav {
    samples: Float32Array;
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
}

export interface TextSplitOptions {
    language?: string;
    maxSeconds?: number;
}

export interface TextLengthOptions {
    maxSeconds?: number;
}

export interface LicenseInfo {
    readonly binding: 'MIT';
    readonly runtime: 'NeuTTS-Open-License-1.1';
    readonly runtimeVersion: string;
    readonly runtimeLicenseFile: string;
    readonly commercialRevenueThresholdUsd: number;
    readonly outputsCovered: boolean;
    readonly watermark: 'not-implemented';
}

export class NeuttsError extends Error {
    constructor(message: string, options?: { code?: string; status?: number; cause?: unknown });
    code?: string;
    status?: number;
    cause?: unknown;
}

export class NeuTTSMini {
    private constructor();
    /** Opens the native model on a background thread; not cancellable. */
    static open(options?: ModelOptions): Promise<NeuTTSMini>;

    readonly sampleRate: number;
    readonly watermarked: boolean;
    readonly defaultLanguage: string;

    synthesize(text: string, options?: SynthesizeOptions): Promise<SynthesisResult>;
    stream(text: string, options?: SynthesizeOptions): StreamHandle;
    listVoices(): VoiceInfo[];
    addVoice(
        name: string,
        audio: Float32Array | string | { samples: Float32Array; sampleRate?: number },
        transcript: string,
        options?: AddVoiceOptions
    ): Promise<AddVoiceResult>;
    removeVoice(name: string): Promise<void>;
    normalizeText(text: string, language?: string): Promise<string>;
    languageInfo(language: string): LanguageInfo;
    supportsLanguage(language: string): boolean;
    compute(): ComputeMode;
    warmup(): Promise<void>;
    close(): Promise<void>;
}

export function encodeWav(samples: Float32Array, options?: WavEncodeOptions): Uint8Array;
export function decodeWav(input: Uint8Array | ArrayBuffer | ArrayBufferView): DecodedWav;
export function estimateDuration(text: string, language?: string): number;
export function maxTextLength(language?: string, options?: TextLengthOptions): number;
export function splitText(text: string, options?: TextSplitOptions): string[];
export function normalizeLanguage(language: string): string;
export function baseLanguage(language: string): string;

export const ERROR_CODES: Readonly<{
    INVALID_ARG: 'ERR_NEUTTS_INVALID_ARG';
    TEXT_TOO_LONG: 'ERR_NEUTTS_TEXT_TOO_LONG';
    UNSUPPORTED_LANGUAGE: 'ERR_NEUTTS_UNSUPPORTED_LANGUAGE';
    NOT_FOUND: 'ERR_NEUTTS_NOT_FOUND';
    INVALID_MODEL: 'ERR_NEUTTS_INVALID_MODEL';
    INVALID_VOICE: 'ERR_NEUTTS_INVALID_VOICE';
    OUT_OF_MEMORY: 'ERR_NEUTTS_OUT_OF_MEMORY';
    INTERNAL: 'ERR_NEUTTS_INTERNAL';
    BUSY: 'ERR_NEUTTS_BUSY';
    CLOSED: 'ERR_NEUTTS_CLOSED';
    ABORTED: 'ERR_NEUTTS_ABORTED';
    NOT_SUPPORTED: 'ERR_NEUTTS_NOT_SUPPORTED';
    HTTP_ERROR: 'ERR_NEUTTS_HTTP_ERROR';
    AUTH_REQUIRED: 'ERR_NEUTTS_AUTH_REQUIRED';
    INTEGRITY: 'ERR_NEUTTS_INTEGRITY';
    ADDON_LOAD: 'ERR_NEUTTS_ADDON_LOAD';
}>;

export const WARNING_CODES: Readonly<{
    TEXT_CUT_SHORT: 'TEXT_CUT_SHORT';
    VOICE_SHORT: 'VOICE_SHORT';
    VOICE_LONG: 'VOICE_LONG';
    VOICE_EDGE_NOISE: 'VOICE_EDGE_NOISE';
    VOICE_TIMING: 'VOICE_TIMING';
    VOICE_TRANSCRIPT: 'VOICE_TRANSCRIPT';
    VOICE_NOISY: 'VOICE_NOISY';
    VOICE_PHONE: 'VOICE_PHONE';
    VOICE_ECHO: 'VOICE_ECHO';
    VOICE_TRANSCRIPT_MISMATCH: 'VOICE_TRANSCRIPT_MISMATCH';
}>;

export const SUPPORTED_LANGUAGES: readonly string[];
export const MAX_AUDIO_SECONDS: number;
export const SAMPLE_RATE: number;
export const DEFAULT_SAMPLE_RATE: number;
export const LICENSE_INFO: LicenseInfo;
export const SPEAKERS: readonly string[];
export const VOICES: readonly VoiceInfo[];
export const version: string;
export const runtimeVersion: string;
export interface FetchModelsOptions {
    dir: string;
    include?: string[] | string;
    repo?: string;
    revision?: string;
    hfToken?: string;
    fetchImpl?: (url: string, init?: { headers?: Record<string, string> }) => Promise<any>;
    acceptLicense?: boolean;
    offline?: boolean;
    force?: boolean;
    verify?: boolean;
}

export interface FetchedModelFile {
    path: string;
    size: number;
    sha256: string | null;
    skipped: boolean;
}

export interface FetchModelsResult {
    dir: string;
    repo: string;
    revision: string;
    license: string;
    manifestPath: string;
    files: FetchedModelFile[];
}

export interface ModelVerifyReportItem {
    path: string;
    file: string;
    ok: boolean;
    missing: boolean;
    expected: { size: number; sha256?: string };
    actual: { size: number; sha256?: string | null } | null;
}

export function fetchModels(options: FetchModelsOptions): Promise<FetchModelsResult>;
export function verifyModelDir(dir: string): ModelVerifyReportItem[];

export const DEFAULT_MODEL_REPO: string;
export const DEFAULT_MODEL_REVISION: string;
export const BACKBONE_FILE: string;
export const DECODER_FILE: string;
export const ENCODER_FILE: string;
