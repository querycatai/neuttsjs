#include <napi.h>
#include <neutts.h>

#include <cmath>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>

namespace {

const char* StatusCode(neutts_status status) {
    switch (status) {
        case NEUTTS_ERR_INVALID_ARG:
            return "ERR_NEUTTS_INVALID_ARG";
        case NEUTTS_ERR_NOT_FOUND:
            return "ERR_NEUTTS_NOT_FOUND";
        case NEUTTS_ERR_INVALID_MODEL:
            return "ERR_NEUTTS_INVALID_MODEL";
        case NEUTTS_ERR_INVALID_VOICE:
            return "ERR_NEUTTS_INVALID_VOICE";
        case NEUTTS_ERR_UNSUPPORTED_LANGUAGE:
            return "ERR_NEUTTS_UNSUPPORTED_LANGUAGE";
        case NEUTTS_ERR_OUT_OF_MEMORY:
            return "ERR_NEUTTS_OUT_OF_MEMORY";
        case NEUTTS_ERR_INTERNAL:
        default:
            return "ERR_NEUTTS_INTERNAL";
    }
}

void ThrowCode(Napi::Env env, const char* code, const std::string& message, int status = -1) {
    Napi::Error err = Napi::Error::New(env, message);
    Napi::Object obj = err.Value();
    obj.Set("name", Napi::String::New(env, "NeuttsError"));
    obj.Set("code", Napi::String::New(env, code));
    if (status >= 0)
        obj.Set("status", Napi::Number::New(env, status));
    err.ThrowAsJavaScriptException();
}

void ThrowType(Napi::Env env, const std::string& message) {
    Napi::TypeError::New(env, message).ThrowAsJavaScriptException();
}

void ThrowStatus(Napi::Env env, const char* what, neutts_status status) {
    std::string message = std::string("neutts ") + what + " failed";
    const char* detail = neutts_last_error();
    if (detail && *detail) {
        message += ": ";
        message += detail;
    }
    ThrowCode(env, StatusCode(status), message, static_cast<int>(status));
}

bool ReadString(Napi::Env env, Napi::Value value, const char* name, std::string& out) {
    if (!value.IsString()) {
        ThrowType(env, std::string(name) + " must be a string");
        return false;
    }
    out = value.As<Napi::String>().Utf8Value();
    if (out.find('\0') != std::string::npos) {
        ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", std::string(name) + " contains a NUL character");
        return false;
    }
    return true;
}

bool ReadOptionalString(Napi::Env env, Napi::Object options, const char* key, bool& has,
    std::string& out) {
    Napi::Value value = options.Get(key);
    if (value.IsUndefined() || value.IsNull()) {
        has = false;
        out.clear();
        return true;
    }
    has = true;
    return ReadString(env, value, key, out);
}

bool ReadOptionalInt(Napi::Env env, Napi::Object options, const char* key, int& out) {
    Napi::Value value = options.Get(key);
    if (value.IsUndefined() || value.IsNull())
        return true;
    if (!value.IsNumber()) {
        ThrowType(env, std::string(key) + " must be a number");
        return false;
    }
    double d = value.As<Napi::Number>().DoubleValue();
    if (!std::isfinite(d) || std::floor(d) != d || d < -2147483648.0 || d > 2147483647.0) {
        ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", std::string(key) + " must be a 32-bit integer");
        return false;
    }
    out = static_cast<int>(d);
    return true;
}

bool ReadSeed(Napi::Env env, Napi::Value value, uint64_t& out) {
    if (value.IsBigInt()) {
#if NAPI_VERSION > 5
        bool lossless = false;
        uint64_t parsed = value.As<Napi::BigInt>().Uint64Value(&lossless);
        if (!lossless) {
            ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "seed must be from 0 to 2^64 - 1");
            return false;
        }
        out = parsed;
        return true;
#else
        ThrowType(env, "seed must be an integer");
        return false;
#endif
    }
    if (!value.IsNumber()) {
        ThrowType(env, "seed must be an integer");
        return false;
    }
    double d = value.As<Napi::Number>().DoubleValue();
    if (!std::isfinite(d) || std::floor(d) != d || d < 0 || d > 9007199254740991.0) {
        ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "seed must be from 0 to 2^64 - 1");
        return false;
    }
    out = static_cast<uint64_t>(d);
    return true;
}

struct AudioDeleter {
    void operator()(neutts_audio* audio) const {
        if (audio)
            neutts_audio_free(audio);
    }
};

struct StringDeleter {
    void operator()(char* text) const {
        if (text)
            neutts_string_free(text);
    }
};

Napi::Object BuildWord(Napi::Env env, const char* text, double start, double end) {
    Napi::Object word = Napi::Object::New(env);
    word.Set("text", Napi::String::New(env, text ? text : ""));
    word.Set("start", Napi::Number::New(env, start < 0 ? 0 : start));
    word.Set("end", Napi::Number::New(env, end < 0 ? 0 : end));
    return word;
}

struct StreamContext {
    napi_env env = nullptr;
    napi_value on_chunk = nullptr;
    napi_value on_word = nullptr;
    napi_value pending_exception = nullptr;
    bool has_exception = false;
    bool callback_error = false;
    int64_t chunks = 0;
    int64_t words = 0;
    int64_t samples = 0;
};

void CapturePendingException(StreamContext* ctx) {
    bool pending = false;
    if (napi_is_exception_pending(ctx->env, &pending) == napi_ok && pending) {
        napi_value exc = nullptr;
        if (napi_get_and_clear_last_exception(ctx->env, &exc) == napi_ok && exc) {
            ctx->pending_exception = exc;
            ctx->has_exception = true;
        }
    }
    ctx->callback_error = true;
}

int OnAudio(const float* samples, size_t count, void* user) {
    StreamContext* ctx = static_cast<StreamContext*>(user);
    if (!ctx || ctx->callback_error)
        return 0;

    napi_env env = ctx->env;
    void* data = nullptr;
    napi_value buffer = nullptr;
    napi_value array = nullptr;
    napi_status status = napi_create_arraybuffer(env, count * sizeof(float), &data, &buffer);
    if (status != napi_ok) {
        CapturePendingException(ctx);
        return 0;
    }
    if (count > 0 && samples)
        std::memcpy(data, samples, count * sizeof(float));
    status = napi_create_typedarray(env, napi_float32_array, count, buffer, 0, &array);
    if (status != napi_ok) {
        CapturePendingException(ctx);
        return 0;
    }

    napi_value global = nullptr;
    napi_value result = nullptr;
    napi_get_global(env, &global);
    napi_value argv[1] = { array };
    status = napi_call_function(env, global, ctx->on_chunk, 1, argv, &result);
    ctx->chunks++;
    ctx->samples += static_cast<int64_t>(count);
    if (status != napi_ok) {
        CapturePendingException(ctx);
        return 0;
    }

    bool keep = true;
    if (result) {
        napi_valuetype type;
        if (napi_typeof(env, result, &type) == napi_ok && type == napi_boolean)
            napi_get_value_bool(env, result, &keep);
    }
    return keep ? 1 : 0;
}

void OnWord(int index, const char* text, double start_s, double end_s, void* user) {
    (void)index;
    StreamContext* ctx = static_cast<StreamContext*>(user);
    if (!ctx || !ctx->on_word || ctx->callback_error)
        return;

    napi_env env = ctx->env;
    napi_value obj = nullptr;
    napi_value js_text = nullptr;
    napi_value start = nullptr;
    napi_value end = nullptr;
    if (napi_create_object(env, &obj) != napi_ok ||
        napi_create_string_utf8(env, text ? text : "", NAPI_AUTO_LENGTH, &js_text) != napi_ok ||
        napi_create_double(env, start_s < 0 ? 0 : start_s, &start) != napi_ok ||
        napi_create_double(env, end_s < 0 ? 0 : end_s, &end) != napi_ok ||
        napi_set_named_property(env, obj, "text", js_text) != napi_ok ||
        napi_set_named_property(env, obj, "start", start) != napi_ok ||
        napi_set_named_property(env, obj, "end", end) != napi_ok) {
        CapturePendingException(ctx);
        return;
    }

    napi_value global = nullptr;
    napi_value result = nullptr;
    napi_get_global(env, &global);
    napi_value argv[1] = { obj };
    napi_status status = napi_call_function(env, global, ctx->on_word, 1, argv, &result);
    ctx->words++;
    if (status != napi_ok) {
        CapturePendingException(ctx);
    }
}

class Model : public Napi::ObjectWrap<Model> {
public:
    static Napi::Function Init(Napi::Env env) {
        return DefineClass(env, "NativeModel", {
            InstanceMethod("compute", &Model::Compute),
            InstanceMethod("supportsLanguage", &Model::SupportsLanguage),
            InstanceMethod("normalise", &Model::Normalise),
            InstanceMethod("openVoice", &Model::OpenVoice),
            InstanceMethod("openVoiceEx", &Model::OpenVoiceEx),
            InstanceMethod("createVoice", &Model::CreateVoice),
            InstanceMethod("removeVoice", &Model::RemoveVoice),
            InstanceMethod("synthesize", &Model::Synthesize),
            InstanceMethod("synthesizeStream", &Model::SynthesizeStream),
            InstanceMethod("close", &Model::Close),
        });
    }

    Model(const Napi::CallbackInfo& info)
        : Napi::ObjectWrap<Model>(info)
        , env_(info.Env())
    {
        if (info.Length() < 1 || !info[0].IsObject()) {
            closed_ = true;
            ThrowType(env_, "options must be an object");
            return;
        }

        Napi::Object options = info[0].As<Napi::Object>();
        std::string backbone_path;
        std::string decoder_path;
        int n_threads = 0;
        int neural_engine = 0;

        if (!ReadString(env_, options.Get("backbonePath"), "backbonePath", backbone_path) ||
            !ReadString(env_, options.Get("decoderPath"), "decoderPath", decoder_path) ||
            !ReadOptionalString(env_, options, "dataDir", has_data_dir_, data_dir_) ||
            !ReadOptionalInt(env_, options, "nThreads", n_threads) ||
            !ReadOptionalInt(env_, options, "neuralEngine", neural_engine)) {
            closed_ = true;
            return;
        }

        if (backbone_path.empty() || decoder_path.empty()) {
            closed_ = true;
            ThrowCode(env_, "ERR_NEUTTS_INVALID_ARG", "backbonePath and decoderPath must not be empty");
            return;
        }
        if (neural_engine < NEUTTS_NEURAL_ENGINE_BACKGROUND || neural_engine > NEUTTS_NEURAL_ENGINE_OFF) {
            closed_ = true;
            ThrowCode(env_, "ERR_NEUTTS_INVALID_ARG", "neuralEngine must be 0, 1 or 2");
            return;
        }

        neutts_options runtime_options = neutts_options_default();
        runtime_options.n_threads = n_threads;
        runtime_options.data_dir = (has_data_dir_ && !data_dir_.empty()) ? data_dir_.c_str() : nullptr;
        runtime_options.neural_engine = neural_engine;
        runtime_options.telemetry = 0;

        neutts_status status = neutts_model_open(
            backbone_path.c_str(), decoder_path.c_str(), &runtime_options, &model_);
        if (status != NEUTTS_OK) {
            model_ = nullptr;
            closed_ = true;
            ThrowStatus(env_, "model_open", status);
            return;
        }
        closed_ = false;
    }

    ~Model() override {
        CloseOwned();
    }

private:
    struct CallGuard {
        bool& flag;
        CallGuard(bool& f) : flag(f) { flag = true; }
        ~CallGuard() { flag = false; }
    };

    bool BeginCall(const Napi::CallbackInfo& info, std::unique_lock<std::recursive_mutex>& lock) {
        lock = std::unique_lock<std::recursive_mutex>(mutex_);
        if (closed_ || !model_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_CLOSED", "model is closed");
            return false;
        }
        if (in_call_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_BUSY", "model is already synthesizing");
            return false;
        }
        return true;
    }

    void CloseOwned() {
        for (auto& entry : voices_) {
            if (entry.second)
                neutts_voice_close(entry.second);
        }
        voices_.clear();
        if (model_) {
            neutts_model_close(model_);
            model_ = nullptr;
        }
    }

    neutts_voice* FindVoice(const Napi::CallbackInfo& info, const std::string& name) {
        auto it = voices_.find(name);
        if (it == voices_.end() || !it->second) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INVALID_ARG", "unknown speaker '" + name + "'");
            return nullptr;
        }
        return it->second;
    }

    void StoreVoice(const std::string& name, neutts_voice* voice) {
        auto it = voices_.find(name);
        if (it != voices_.end()) {
            if (it->second)
                neutts_voice_close(it->second);
            it->second = voice;
        } else {
            voices_.emplace(name, voice);
        }
    }

    Napi::Value Compute(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        CallGuard guard(in_call_);
        return Napi::Number::New(info.Env(), static_cast<int>(neutts_model_compute(model_)));
    }

    Napi::Value SupportsLanguage(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string language;
        if (info.Length() < 1 || !ReadString(info.Env(), info[0], "language", language))
            return info.Env().Undefined();
        CallGuard guard(in_call_);
        return Napi::Boolean::New(info.Env(), neutts_supports_language(model_, language.c_str()) != 0);
    }

    Napi::Value Normalise(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string text;
        std::string language;
        if (info.Length() < 2 || !ReadString(info.Env(), info[0], "text", text) ||
            !ReadString(info.Env(), info[1], "language", language))
            return info.Env().Undefined();
        CallGuard guard(in_call_);
        char* out = nullptr;
        neutts_status status = neutts_normalise(model_, text.c_str(), language.c_str(), &out);
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "normalise", status);
            return info.Env().Undefined();
        }
        std::unique_ptr<char, StringDeleter> owned(out);
        return Napi::String::New(info.Env(), out ? out : "");
    }

    Napi::Value OpenVoice(const Napi::CallbackInfo& info) {
        return OpenVoiceImpl(info, false);
    }

    Napi::Value OpenVoiceEx(const Napi::CallbackInfo& info) {
        return OpenVoiceImpl(info, true);
    }

    Napi::Value OpenVoiceImpl(const Napi::CallbackInfo& info, bool with_warnings) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string name;
        std::string path;
        std::string transcript;
        std::string language;
        if (info.Length() < 4 ||
            !ReadString(info.Env(), info[0], "name", name) ||
            !ReadString(info.Env(), info[1], "path", path) ||
            !ReadString(info.Env(), info[2], "transcript", transcript) ||
            !ReadString(info.Env(), info[3], "language", language))
            return info.Env().Undefined();

        CallGuard guard(in_call_);
        neutts_voice* voice = nullptr;
        uint32_t warnings = 0;
        neutts_status status;
        if (with_warnings) {
            status = neutts_voice_open_ex(
                model_, path.c_str(), transcript.c_str(), language.c_str(), &voice, &warnings);
        } else {
            status = neutts_voice_open(
                model_, path.c_str(), transcript.c_str(), language.c_str(), &voice);
        }
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "voice_open", status);
            return info.Env().Undefined();
        }
        StoreVoice(name, voice);
        if (with_warnings)
            return Napi::Number::New(info.Env(), warnings);
        return Napi::Boolean::New(info.Env(), true);
    }

    Napi::Value CreateVoice(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string name;
        std::string encoder_path;
        std::string transcript;
        std::string language;
        std::string out_path;
        if (info.Length() < 7 ||
            !ReadString(info.Env(), info[0], "name", name) ||
            !ReadString(info.Env(), info[1], "encoderPath", encoder_path) ||
            !ReadString(info.Env(), info[4], "transcript", transcript) ||
            !ReadString(info.Env(), info[5], "language", language) ||
            !ReadString(info.Env(), info[6], "outPath", out_path))
            return info.Env().Undefined();

        if (!info[2].IsTypedArray() ||
            info[2].As<Napi::TypedArray>().TypedArrayType() != napi_float32_array) {
            ThrowType(info.Env(), "samples must be a Float32Array");
            return info.Env().Undefined();
        }
        if (!info[3].IsNumber()) {
            ThrowType(info.Env(), "sampleRate must be a number");
            return info.Env().Undefined();
        }
        double sample_rate_value = info[3].As<Napi::Number>().DoubleValue();
        if (!std::isfinite(sample_rate_value) || std::floor(sample_rate_value) != sample_rate_value ||
            sample_rate_value < 8000 || sample_rate_value > 192000) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INVALID_ARG", "sampleRate must be an integer from 8000 to 192000");
            return info.Env().Undefined();
        }
        int sample_rate = static_cast<int>(sample_rate_value);

        Napi::Float32Array samples = info[2].As<Napi::Float32Array>();
        const float* data = samples.Data();
        size_t count = samples.ElementLength();

        CallGuard guard(in_call_);
        uint32_t warnings = 0;
        neutts_status status = neutts_voice_create_ex(
            model_, encoder_path.c_str(), data, count, sample_rate,
            transcript.c_str(), language.c_str(), out_path.c_str(), &warnings);
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "voice_create", status);
            return info.Env().Undefined();
        }

        neutts_voice* voice = nullptr;
        uint32_t open_warnings = 0;
        status = neutts_voice_open_ex(
            model_, out_path.c_str(), transcript.c_str(), language.c_str(), &voice, &open_warnings);
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "voice_open", status);
            return info.Env().Undefined();
        }
        StoreVoice(name, voice);
        return Napi::Number::New(info.Env(), warnings | open_warnings);
    }

    Napi::Value RemoveVoice(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string name;
        if (info.Length() < 1 || !ReadString(info.Env(), info[0], "name", name))
            return info.Env().Undefined();
        CallGuard guard(in_call_);
        auto it = voices_.find(name);
        if (it == voices_.end()) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INVALID_ARG", "unknown speaker '" + name + "'");
            return info.Env().Undefined();
        }
        if (it->second)
            neutts_voice_close(it->second);
        voices_.erase(it);
        return Napi::Boolean::New(info.Env(), true);
    }

    Napi::Value Synthesize(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string speaker;
        std::string text;
        std::string language;
        if (info.Length() < 4 ||
            !ReadString(info.Env(), info[0], "speaker", speaker) ||
            !ReadString(info.Env(), info[1], "text", text) ||
            !ReadString(info.Env(), info[2], "language", language)) {
            return info.Env().Undefined();
        }
        uint64_t seed = 0;
        if (!ReadSeed(info.Env(), info[3], seed))
            return info.Env().Undefined();

        neutts_voice* voice = FindVoice(info, speaker);
        if (!voice)
            return info.Env().Undefined();

        CallGuard guard(in_call_);
        std::unique_ptr<neutts_audio, AudioDeleter> audio;
        neutts_audio* raw_audio = nullptr;
        neutts_status status = neutts_synthesize(
            model_, voice, text.c_str(), language.c_str(), seed, &raw_audio);
        audio.reset(raw_audio);
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "synthesize", status);
            return info.Env().Undefined();
        }

        size_t sample_count = 0;
        const float* pcm = neutts_audio_samples(audio.get(), &sample_count);
        Napi::ArrayBuffer buffer = Napi::ArrayBuffer::New(info.Env(), sample_count * sizeof(float));
        if (sample_count > 0 && pcm)
            std::memcpy(buffer.Data(), pcm, sample_count * sizeof(float));
        Napi::Float32Array samples = Napi::Float32Array::New(info.Env(), sample_count, buffer, 0);

        int word_count = neutts_audio_word_count(audio.get());
        Napi::Array words = Napi::Array::New(info.Env(), word_count > 0 ? word_count : 0);
        for (int i = 0; i < word_count; ++i) {
            const char* word_text = nullptr;
            double start = 0;
            double end = 0;
            status = neutts_audio_word(audio.get(), i, &word_text, &start, &end);
            if (status != NEUTTS_OK) {
                ThrowStatus(info.Env(), "audio_word", status);
                return info.Env().Undefined();
            }
            words.Set(static_cast<uint32_t>(i), BuildWord(info.Env(), word_text, start, end));
        }

        bool cut_short = neutts_audio_cut_short(audio.get()) != 0;

        Napi::Object result = Napi::Object::New(info.Env());
        result.Set("samples", samples);
        result.Set("words", words);
        result.Set("cutShort", Napi::Boolean::New(info.Env(), cut_short));
        return result;
    }

    Napi::Value SynthesizeStream(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock;
        if (!BeginCall(info, lock))
            return info.Env().Undefined();
        std::string speaker;
        std::string text;
        std::string language;
        if (info.Length() < 5 ||
            !ReadString(info.Env(), info[0], "speaker", speaker) ||
            !ReadString(info.Env(), info[1], "text", text) ||
            !ReadString(info.Env(), info[2], "language", language)) {
            return info.Env().Undefined();
        }
        uint64_t seed = 0;
        if (!ReadSeed(info.Env(), info[3], seed))
            return info.Env().Undefined();

        if (!info[4].IsFunction()) {
            ThrowType(info.Env(), "onChunk must be a function");
            return info.Env().Undefined();
        }
        Napi::Value on_word_value = info.Length() > 5 ? info[5] : Napi::Value();
        bool has_word_callback = info.Length() > 5 && on_word_value.IsFunction();
        if (info.Length() > 5 && !on_word_value.IsUndefined() && !on_word_value.IsNull() &&
            !on_word_value.IsFunction()) {
            ThrowType(info.Env(), "onWord must be a function, null or undefined");
            return info.Env().Undefined();
        }

        neutts_voice* voice = FindVoice(info, speaker);
        if (!voice)
            return info.Env().Undefined();

        StreamContext ctx;
        ctx.env = static_cast<napi_env>(info.Env());
        ctx.on_chunk = static_cast<napi_value>(info[4]);
        ctx.on_word = has_word_callback ? static_cast<napi_value>(on_word_value) : nullptr;

        CallGuard guard(in_call_);
        std::unique_ptr<neutts_audio, AudioDeleter> audio;
        neutts_audio* raw_audio = nullptr;
        neutts_status status = neutts_synthesize_stream_words(
            model_, voice, text.c_str(), language.c_str(), seed,
            OnAudio, has_word_callback ? OnWord : nullptr, &ctx, &raw_audio);
        audio.reset(raw_audio);

        if (ctx.has_exception) {
            napi_throw(ctx.env, ctx.pending_exception);
            return info.Env().Undefined();
        }
        if (ctx.callback_error) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INTERNAL", "neutts stream callback failed");
            return info.Env().Undefined();
        }
        if (status != NEUTTS_OK) {
            ThrowStatus(info.Env(), "synthesize_stream", status);
            return info.Env().Undefined();
        }

        bool cut_short = audio && neutts_audio_cut_short(audio.get()) != 0;
        Napi::Object result = Napi::Object::New(info.Env());
        result.Set("cutShort", Napi::Boolean::New(info.Env(), cut_short));
        result.Set("chunks", Napi::Number::New(info.Env(), static_cast<double>(ctx.chunks)));
        result.Set("samples", Napi::Number::New(info.Env(), static_cast<double>(ctx.samples)));
        result.Set("words", Napi::Number::New(info.Env(), static_cast<double>(ctx.words)));
        return result;
    }

    Napi::Value Close(const Napi::CallbackInfo& info) {
        std::unique_lock<std::recursive_mutex> lock(mutex_);
        if (closed_)
            return info.Env().Undefined();
        if (in_call_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_BUSY", "cannot close a model while it is synthesizing");
            return info.Env().Undefined();
        }
        CloseOwned();
        closed_ = true;
        return info.Env().Undefined();
    }

    Napi::Env env_;
    neutts_model* model_ = nullptr;
    std::map<std::string, neutts_voice*> voices_;
    std::recursive_mutex mutex_;
    bool closed_ = false;
    bool in_call_ = false;
    bool has_data_dir_ = false;
    std::string data_dir_;
};

Napi::Value RuntimeVersion(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), neutts_version());
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set("NativeModel", Model::Init(env));
    exports.Set("runtimeVersion", Napi::Function::New(env, RuntimeVersion));
    return exports;
}

}  // namespace

NODE_API_MODULE(neuttsjs, Init)
