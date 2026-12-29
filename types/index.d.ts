export class Word {
    constructor(text: string, start: number, end: number);
    text: string;
    start: number;
    end: number;
}

export interface Options {
    backboneRepo?: string;
    revision?: string;
    modelDir?: string;
    backbonePath?: string;
    decoderPath?: string;
    encoderPath?: string;
    dataDir?: string;
    cacheDir?: string;
    hfToken?: string;
    offline?: boolean;
    language?: string;
    seed?: number | bigint | null;
    nThreads?: number;
    neuralEngine?: 'background' | 'wait' | 'off';
    watermark?: boolean;
    telemetry?: boolean;
}

export interface InferOptions {
    speaker?: string;
    language?: string;
    seed?: number | bigint;
}

export interface InferResult {
    audio: Float32Array;
    words: Word[];
}

export interface StreamSummary {
    seed: number | bigint;
    cutShort: boolean;
    chunks: number;
    samples: number;
    wordCount: number;
    stopped: boolean;
}

export interface AddVoiceOptions {
    sampleRate?: number;
    language?: string;
    saveAs?: string;
    encoderPath?: string;
}

export interface AddVoiceResult {
    warnings: string[];
}

export class NeuttsError extends Error {
    code?: string;
    status?: number;
}

export class NeuTTSMini {
    constructor(options?: Options);
    static open(options?: Options): Promise<NeuTTSMini>;
    static readonly SPEAKERS: readonly string[];
    static readonly BACKBONE_FILE: string;
    static readonly DECODER_FILE: string;
    static readonly ENCODER_FILE: string;

    readonly sampleRate: number;
    readonly watermarked: boolean;
    readonly compute: 'cpu' | 'cpu (neural engine loading)' | 'neural engine';
    language: string;
    lastSeed: number | bigint | null;
    lastCutShort: boolean;

    ready(): Promise<NeuTTSMini>;
    infer(text: string, options?: InferOptions): Float32Array;
    inferWithWords(text: string, options?: InferOptions): InferResult;
    inferStream(text: string, options: InferOptions | ((chunk: Float32Array) => boolean | void),
        onChunk?: (chunk: Float32Array) => boolean | void): StreamSummary;
    inferStreamWithWords(text: string, options: InferOptions | ((chunk: Float32Array, words: Word[]) => boolean | void),
        onChunk?: (chunk: Float32Array, words: Word[]) => boolean | void): StreamSummary;
    addVoice(name: string, audio: Float32Array | string | [Float32Array, number] | { samples: Float32Array; sampleRate?: number }, transcript: string, options?: AddVoiceOptions | string): Promise<AddVoiceResult>;
    removeVoice(name: string): void;
    warmup(): void;
    normalise(text: string, language?: string): string;
    supportsLanguage(language: string): boolean;
    close(): void;
}

export const SPEAKERS: readonly string[];
export const version: string;
export const runtimeVersion: string;
export const BACKBONE_FILE: string;
export const DECODER_FILE: string;
export const ENCODER_FILE: string;
