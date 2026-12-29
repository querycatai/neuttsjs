#include <napi.h>
#include <neutts.h>

#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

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

std::string LastErrorCopy() {
    const char* detail = neutts_last_error();
    return detail ? std::string(detail) : std::string();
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

napi_value MakeError(napi_env env, const std::string& code, const std::string& message, int status) {
    napi_value msg = nullptr;
    napi_value err = nullptr;
    napi_create_string_utf8(env, message.c_str(), NAPI_AUTO_LENGTH, &msg);
    napi_create_error(env, nullptr, msg, &err);
    if (!err)
        return nullptr;
    napi_value code_value = nullptr;
    napi_create_string_utf8(env, code.c_str(), NAPI_AUTO_LENGTH, &code_value);
    napi_set_named_property(env, err, "code", code_value);
    napi_value name_value = nullptr;
    napi_create_string_utf8(env, "NeuttsError", NAPI_AUTO_LENGTH, &name_value);
    napi_set_named_property(env, err, "name", name_value);
    if (status >= 0) {
        napi_value status_value = nullptr;
        napi_create_int32(env, status, &status_value);
        napi_set_named_property(env, err, "status", status_value);
    }
    return err;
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

bool ReadOptionalBool(Napi::Env env, Napi::Object options, const char* key, bool& out) {
    Napi::Value value = options.Get(key);
    if (value.IsUndefined() || value.IsNull())
        return true;
    if (!value.IsBoolean()) {
        ThrowType(env, std::string(key) + " must be a boolean");
        return false;
    }
    out = value.As<Napi::Boolean>().Value();
    return true;
}

bool ReadUint64String(const std::string& text, uint64_t& out) {
    if (text.empty())
        return false;
    uint64_t value = 0;
    for (char ch : text) {
        if (ch < '0' || ch > '9')
            return false;
        const uint64_t digit = static_cast<uint64_t>(ch - '0');
        if (value > (UINT64_MAX - digit) / 10)
            return false;
        value = value * 10 + digit;
    }
    out = value;
    return true;
}

bool ReadSeed(Napi::Env env, Napi::Value value, uint64_t& out) {
    if (value.IsString()) {
        std::string text = value.As<Napi::String>().Utf8Value();
        if (!ReadUint64String(text, out)) {
            ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "seed must be from 0 to 2^64 - 1");
            return false;
        }
        return true;
    }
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

struct WordOut {
    int index = 0;
    std::string text;
    double start = 0;
    double end = 0;
};

napi_value BuildWordValue(napi_env env, const WordOut& word) {
    napi_value obj = nullptr;
    napi_create_object(env, &obj);
    napi_value index_value = nullptr;
    napi_create_int32(env, word.index, &index_value);
    napi_set_named_property(env, obj, "index", index_value);
    napi_value text_value = nullptr;
    napi_create_string_utf8(env, word.text.c_str(), NAPI_AUTO_LENGTH, &text_value);
    napi_set_named_property(env, obj, "text", text_value);
    napi_value start_value = nullptr;
    napi_create_double(env, word.start < 0 ? 0 : word.start, &start_value);
    napi_set_named_property(env, obj, "start", start_value);
    napi_value end_value = nullptr;
    napi_create_double(env, word.end < 0 ? 0 : word.end, &end_value);
    napi_set_named_property(env, obj, "end", end_value);
    return obj;
}

napi_value MakeFloat32Array(napi_env env, const std::vector<float>& samples) {
    void* data = nullptr;
    napi_value buffer = nullptr;
    napi_value array = nullptr;
    const size_t bytes = samples.size() * sizeof(float);
    if (napi_create_arraybuffer(env, bytes, &data, &buffer) != napi_ok)
        return nullptr;
    if (!samples.empty() && data)
        std::memcpy(data, samples.data(), bytes);
    if (napi_create_typedarray(env, napi_float32_array, samples.size(), buffer, 0, &array) != napi_ok)
        return nullptr;
    return array;
}

napi_value MakeWordsArray(napi_env env, const std::vector<WordOut>& words) {
    napi_value array = nullptr;
    napi_create_array_with_length(env, words.size(), &array);
    for (size_t i = 0; i < words.size(); ++i)
        napi_set_element(env, array, static_cast<uint32_t>(i), BuildWordValue(env, words[i]));
    return array;
}

struct AsyncBase {
    napi_env env = nullptr;
    napi_ref self_ref = nullptr;
    napi_deferred deferred = nullptr;
    napi_async_work work = nullptr;
    class NativeEngine* owner = nullptr;
    neutts_status status = NEUTTS_OK;
    std::string what;
    std::string detail;
    std::string code_override;
    bool raw_message = false;
};

static void SetStatusError(AsyncBase* job, neutts_status status, const char* what) {
    job->status = status;
    job->what = what;
    job->detail = LastErrorCopy();
    if (status == NEUTTS_ERR_INVALID_ARG && job->detail.rfind("the text is too long", 0) == 0)
        job->code_override = "ERR_NEUTTS_TEXT_TOO_LONG";
}

static void SetRawError(AsyncBase* job, neutts_status status, const std::string& message) {
    job->status = status;
    job->raw_message = true;
    job->detail = message;
}

static napi_value MakeJobError(AsyncBase* job) {
    std::string message;
    if (job->raw_message)
        message = job->detail;
    else {
        message = std::string("neutts ") + job->what + " failed";
        if (!job->detail.empty()) {
            message += ": ";
            message += job->detail;
        }
    }
    const char* code = job->code_override.empty() ? StatusCode(job->status) : job->code_override.c_str();
    return MakeError(job->env, code, message, static_cast<int>(job->status));
}

class NativeEngine : public Napi::ObjectWrap<NativeEngine> {
public:
    static Napi::Function Init(Napi::Env env) {
        return DefineClass(env, "NativeEngine", {
            InstanceMethod("compute", &NativeEngine::Compute),
            InstanceMethod("supportsLanguage", &NativeEngine::SupportsLanguage),
            InstanceMethod("open", &NativeEngine::Open),
            InstanceMethod("normalize", &NativeEngine::Normalize),
            InstanceMethod("openVoice", &NativeEngine::OpenVoice),
            InstanceMethod("createVoice", &NativeEngine::CreateVoice),
            InstanceMethod("removeVoice", &NativeEngine::RemoveVoice),
            InstanceMethod("synthesize", &NativeEngine::Synthesize),
            InstanceMethod("synthesizeStream", &NativeEngine::SynthesizeStream),
            InstanceMethod("cancel", &NativeEngine::Cancel),
            InstanceMethod("resetCancel", &NativeEngine::ResetCancel),
            InstanceMethod("close", &NativeEngine::Close),
        });
    }

    NativeEngine(const Napi::CallbackInfo& info)
        : Napi::ObjectWrap<NativeEngine>(info)
    {
        (void) info;
    }

    ~NativeEngine() override {
        CloseOwned();
    }

    // Internal state used by worker callbacks. Only touched by one worker at a
    // time (the JS wrapper keeps a per-engine queue), except atomics.
    neutts_model* model_ = nullptr;
    std::map<std::string, neutts_voice*> voices_;
    std::atomic<bool> cancel_requested_{false};
    std::atomic<bool> busy_{false};
    bool closed_ = false;

    void ClearBusy() { busy_.store(false); }

    bool BeginAsync(const Napi::CallbackInfo& info) {
        if (closed_ || !model_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_CLOSED", "model is closed");
            return false;
        }
        bool expected = false;
        if (!busy_.compare_exchange_strong(expected, true)) {
            ThrowCode(info.Env(), "ERR_NEUTTS_BUSY", "model is already running a call");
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

    //------------------------------------------------------------ async open
    struct OpenJob : AsyncBase {
        std::string backbone_path;
        std::string decoder_path;
        std::string data_dir;
        bool has_data_dir = false;
        int n_threads = 0;
        int neural_engine = 0;
        neutts_model* model = nullptr;
    };

    Napi::Value Open(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (closed_) {
            ThrowCode(env, "ERR_NEUTTS_CLOSED", "model is closed");
            return env.Undefined();
        }
        if (model_) {
            ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "model is already open");
            return env.Undefined();
        }
        bool expected = false;
        if (!busy_.compare_exchange_strong(expected, true)) {
            ThrowCode(env, "ERR_NEUTTS_BUSY", "model is already running a call");
            return env.Undefined();
        }
        if (info.Length() < 1 || !info[0].IsObject()) {
            ClearBusy();
            ThrowType(env, "options must be an object");
            return env.Undefined();
        }
        auto* job = new OpenJob();
        job->owner = this;
        Napi::Object options = info[0].As<Napi::Object>();
        bool ok = ReadString(env, options.Get("backbonePath"), "backbonePath", job->backbone_path) &&
            ReadString(env, options.Get("decoderPath"), "decoderPath", job->decoder_path) &&
            ReadOptionalString(env, options, "dataDir", job->has_data_dir, job->data_dir) &&
            ReadOptionalInt(env, options, "nThreads", job->n_threads) &&
            ReadOptionalInt(env, options, "neuralEngine", job->neural_engine);
        if (!ok) {
            delete job;
            ClearBusy();
            return env.Undefined();
        }
        if (job->backbone_path.empty() || job->decoder_path.empty()) {
            delete job;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "backbonePath and decoderPath must not be empty");
            return env.Undefined();
        }
        if (job->neural_engine < NEUTTS_NEURAL_ENGINE_BACKGROUND || job->neural_engine > NEUTTS_NEURAL_ENGINE_OFF) {
            delete job;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INVALID_ARG", "neuralEngine must be 0, 1 or 2");
            return env.Undefined();
        }
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, OpenExecute, OpenComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return env.Undefined();
        }
        return Napi::Value(env, promise);
    }

    static void OpenExecute(napi_env, void* data) {
        auto* job = static_cast<OpenJob*>(data);
        neutts_options runtime_options = neutts_options_default();
        runtime_options.n_threads = job->n_threads;
        runtime_options.data_dir = (job->has_data_dir && !job->data_dir.empty()) ? job->data_dir.c_str() : nullptr;
        runtime_options.neural_engine = job->neural_engine;
        runtime_options.telemetry = 0;
        neutts_model* model = nullptr;
        neutts_status status = neutts_model_open(
            job->backbone_path.c_str(), job->decoder_path.c_str(), &runtime_options, &model);
        if (status != NEUTTS_OK) {
            SetStatusError(job, status, "model_open");
            return;
        }
        job->model = model;
    }

    static void OpenComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<OpenJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        job->owner->model_ = job->model;
        job->model = nullptr;
        job->owner->closed_ = false;
        napi_value value = nullptr;
        napi_get_undefined(env, &value);
        CompleteJob(job, value, true);
    }

    //------------------------------------------------------------ sync methods
    Napi::Value Compute(const Napi::CallbackInfo& info) {
        if (closed_ || !model_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_CLOSED", "model is closed");
            return info.Env().Undefined();
        }
        return Napi::Number::New(info.Env(), static_cast<int>(neutts_model_compute(model_)));
    }

    Napi::Value SupportsLanguage(const Napi::CallbackInfo& info) {
        if (closed_ || !model_) {
            ThrowCode(info.Env(), "ERR_NEUTTS_CLOSED", "model is closed");
            return info.Env().Undefined();
        }
        std::string language;
        if (info.Length() < 1 || !ReadString(info.Env(), info[0], "language", language))
            return info.Env().Undefined();
        return Napi::Boolean::New(info.Env(), neutts_supports_language(model_, language.c_str()) != 0);
    }

    Napi::Value Cancel(const Napi::CallbackInfo& info) {
        cancel_requested_.store(true);
        return info.Env().Undefined();
    }

    Napi::Value ResetCancel(const Napi::CallbackInfo& info) {
        cancel_requested_.store(false);
        return info.Env().Undefined();
    }

    Napi::Value Close(const Napi::CallbackInfo& info) {
        if (closed_)
            return info.Env().Undefined();
        if (busy_.load()) {
            ThrowCode(info.Env(), "ERR_NEUTTS_BUSY", "cannot close a model while a call is running");
            return info.Env().Undefined();
        }
        CloseOwned();
        closed_ = true;
        return info.Env().Undefined();
    }

    //----------------------------------------------------------- async methods
    struct NormalizeJob : AsyncBase {
        std::string text;
        std::string language;
        std::string out;
    };

    Napi::Value Normalize(const Napi::CallbackInfo& info) {
        if (!BeginAsync(info))
            return info.Env().Undefined();
        auto* job = new NormalizeJob();
        job->owner = this;
        if (info.Length() < 2 ||
            !ReadString(info.Env(), info[0], "text", job->text) ||
            !ReadString(info.Env(), info[1], "language", job->language)) {
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, NormalizeExecute, NormalizeComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(info.Env(), "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return info.Env().Undefined();
        }
        return Napi::Value(info.Env(), promise);
    }

    static void NormalizeExecute(napi_env, void* data) {
        auto* job = static_cast<NormalizeJob*>(data);
        char* out = nullptr;
        neutts_status status = neutts_normalise(job->owner->model_, job->text.c_str(), job->language.c_str(), &out);
        std::unique_ptr<char, StringDeleter> owned(out);
        if (status != NEUTTS_OK) {
            SetStatusError(job, status, "normalise");
            return;
        }
        job->out = out ? out : "";
    }

    static void NormalizeComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<NormalizeJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        napi_value value = nullptr;
        napi_create_string_utf8(env, job->out.c_str(), NAPI_AUTO_LENGTH, &value);
        CompleteJob(job, value, true);
    }

    struct OpenVoiceJob : AsyncBase {
        std::string name;
        std::string path;
        std::string transcript;
        std::string language;
        uint32_t warnings = 0;
    };

    Napi::Value OpenVoice(const Napi::CallbackInfo& info) {
        if (!BeginAsync(info))
            return info.Env().Undefined();
        auto* job = new OpenVoiceJob();
        job->owner = this;
        if (info.Length() < 4 ||
            !ReadString(info.Env(), info[0], "name", job->name) ||
            !ReadString(info.Env(), info[1], "path", job->path) ||
            !ReadString(info.Env(), info[2], "transcript", job->transcript) ||
            !ReadString(info.Env(), info[3], "language", job->language)) {
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, OpenVoiceExecute, OpenVoiceComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(info.Env(), "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return info.Env().Undefined();
        }
        return Napi::Value(info.Env(), promise);
    }

    static void OpenVoiceExecute(napi_env, void* data) {
        auto* job = static_cast<OpenVoiceJob*>(data);
        neutts_voice* voice = nullptr;
        neutts_status status = neutts_voice_open_ex(
            job->owner->model_, job->path.c_str(), job->transcript.c_str(), job->language.c_str(),
            &voice, &job->warnings);
        if (status != NEUTTS_OK) {
            SetStatusError(job, status, "voice_open");
            return;
        }
        job->owner->StoreVoice(job->name, voice);
    }

    static void OpenVoiceComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<OpenVoiceJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        napi_value value = nullptr;
        napi_create_uint32(env, job->warnings, &value);
        CompleteJob(job, value, true);
    }

    struct CreateVoiceJob : AsyncBase {
        std::string name;
        std::string encoder_path;
        std::vector<float> samples;
        int sample_rate = 0;
        std::string transcript;
        std::string language;
        std::string out_path;
        uint32_t warnings = 0;
    };

    Napi::Value CreateVoice(const Napi::CallbackInfo& info) {
        if (!BeginAsync(info))
            return info.Env().Undefined();
        auto* job = new CreateVoiceJob();
        job->owner = this;
        bool ok = info.Length() >= 7 &&
            ReadString(info.Env(), info[0], "name", job->name) &&
            ReadString(info.Env(), info[1], "encoderPath", job->encoder_path) &&
            ReadString(info.Env(), info[4], "transcript", job->transcript) &&
            ReadString(info.Env(), info[5], "language", job->language) &&
            ReadString(info.Env(), info[6], "outPath", job->out_path);
        if (!ok) {
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        if (!info[2].IsTypedArray() ||
            info[2].As<Napi::TypedArray>().TypedArrayType() != napi_float32_array) {
            ThrowType(info.Env(), "samples must be a Float32Array");
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        if (!info[3].IsNumber()) {
            ThrowType(info.Env(), "sampleRate must be a number");
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        double sample_rate_value = info[3].As<Napi::Number>().DoubleValue();
        if (!std::isfinite(sample_rate_value) || std::floor(sample_rate_value) != sample_rate_value ||
            sample_rate_value < 8000 || sample_rate_value > 192000) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INVALID_ARG", "sampleRate must be an integer from 8000 to 192000");
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        Napi::Float32Array samples = info[2].As<Napi::Float32Array>();
        const size_t count = samples.ElementLength();
        if (count == 0) {
            ThrowCode(info.Env(), "ERR_NEUTTS_INVALID_ARG", "samples must not be empty");
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        job->sample_rate = static_cast<int>(sample_rate_value);
        job->samples.assign(samples.Data(), samples.Data() + count);
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, CreateVoiceExecute, CreateVoiceComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(info.Env(), "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return info.Env().Undefined();
        }
        return Napi::Value(info.Env(), promise);
    }

    static void CreateVoiceExecute(napi_env, void* data) {
        auto* job = static_cast<CreateVoiceJob*>(data);
        uint32_t warnings = 0;
        neutts_status status = neutts_voice_create_ex(
            job->owner->model_, job->encoder_path.c_str(),
            job->samples.data(), job->samples.size(), job->sample_rate,
            job->transcript.c_str(), job->language.c_str(), job->out_path.c_str(), &warnings);
        if (status != NEUTTS_OK) {
            SetStatusError(job, status, "voice_create");
            return;
        }
        neutts_voice* voice = nullptr;
        uint32_t open_warnings = 0;
        status = neutts_voice_open_ex(
            job->owner->model_, job->out_path.c_str(), job->transcript.c_str(), job->language.c_str(),
            &voice, &open_warnings);
        if (status != NEUTTS_OK) {
            std::remove(job->out_path.c_str());
            SetStatusError(job, status, "voice_open");
            return;
        }
        job->owner->StoreVoice(job->name, voice);
        job->warnings = warnings | open_warnings;
    }

    static void CreateVoiceComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<CreateVoiceJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        napi_value value = nullptr;
        napi_create_uint32(env, job->warnings, &value);
        CompleteJob(job, value, true);
    }

    struct RemoveVoiceJob : AsyncBase {
        std::string name;
    };

    Napi::Value RemoveVoice(const Napi::CallbackInfo& info) {
        if (!BeginAsync(info))
            return info.Env().Undefined();
        auto* job = new RemoveVoiceJob();
        job->owner = this;
        if (info.Length() < 1 || !ReadString(info.Env(), info[0], "name", job->name)) {
            delete job;
            ClearBusy();
            return info.Env().Undefined();
        }
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, RemoveVoiceExecute, RemoveVoiceComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(info.Env(), "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return info.Env().Undefined();
        }
        return Napi::Value(info.Env(), promise);
    }

    static void RemoveVoiceExecute(napi_env, void* data) {
        auto* job = static_cast<RemoveVoiceJob*>(data);
        auto it = job->owner->voices_.find(job->name);
        if (it == job->owner->voices_.end()) {
            SetRawError(job, NEUTTS_ERR_INVALID_ARG, "unknown speaker '" + job->name + "'");
            return;
        }
        if (it->second)
            neutts_voice_close(it->second);
        job->owner->voices_.erase(it);
    }

    static void RemoveVoiceComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<RemoveVoiceJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        napi_value value = nullptr;
        napi_get_undefined(env, &value);
        CompleteJob(job, value, true);
    }

    //------------------------------------------------------------ synthesize
    struct SynthJob : AsyncBase {
        std::string voice;
        std::string text;
        std::string language;
        uint64_t seed = 0;
        bool include_words = true;
        std::vector<float> audio;
        std::vector<WordOut> words;
        bool cut_short = false;
        int compute = 0;
    };

    static int SynthAudio(const float* samples, size_t count, void* user) {
        auto* job = static_cast<SynthJob*>(user);
        if (job->owner->cancel_requested_.load(std::memory_order_relaxed))
            return 0;
        if (count > 0 && samples)
            job->audio.insert(job->audio.end(), samples, samples + count);
        return 1;
    }

    static void SynthWord(int index, const char* text, double start_s, double end_s, void* user) {
        auto* job = static_cast<SynthJob*>(user);
        if (job->owner->cancel_requested_.load(std::memory_order_relaxed))
            return;
        WordOut word;
        word.index = index;
        word.text = text ? text : "";
        word.start = start_s < 0 ? 0 : start_s;
        word.end = end_s < 0 ? 0 : end_s;
        job->words.push_back(std::move(word));
    }

    Napi::Value Synthesize(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!BeginAsync(info))
            return env.Undefined();
        if (info.Length() < 1 || !info[0].IsObject()) {
            ClearBusy();
            ThrowType(env, "options must be an object");
            return env.Undefined();
        }
        auto* job = new SynthJob();
        job->owner = this;
        Napi::Object options = info[0].As<Napi::Object>();
        if (!ReadString(env, options.Get("voice"), "voice", job->voice) ||
            !ReadString(env, options.Get("text"), "text", job->text) ||
            !ReadString(env, options.Get("language"), "language", job->language) ||
            !ReadSeed(env, options.Get("seed"), job->seed) ||
            !ReadOptionalBool(env, options, "includeWords", job->include_words)) {
            delete job;
            ClearBusy();
            return env.Undefined();
        }
        napi_value promise = nullptr;
        if (!StartAsyncJob(job, info, SynthesizeExecute, SynthesizeComplete, &promise)) {
            delete job;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INTERNAL", "failed to start async work");
            return env.Undefined();
        }
        return Napi::Value(env, promise);
    }

    static void SynthesizeExecute(napi_env, void* data) {
        auto* job = static_cast<SynthJob*>(data);
        NativeEngine* owner = job->owner;
        auto it = owner->voices_.find(job->voice);
        if (it == owner->voices_.end() || !it->second) {
            SetRawError(job, NEUTTS_ERR_INVALID_ARG, "unknown speaker '" + job->voice + "'");
            return;
        }
        neutts_audio* raw_audio = nullptr;
        neutts_status status = neutts_synthesize_stream_words(
            owner->model_, it->second, job->text.c_str(), job->language.c_str(), job->seed,
            SynthAudio, job->include_words ? SynthWord : nullptr, job, &raw_audio);
        std::unique_ptr<neutts_audio, AudioDeleter> audio_guard(raw_audio);
        if (status != NEUTTS_OK) {
            SetStatusError(job, status, "synthesize");
            return;
        }
        job->cut_short = raw_audio && neutts_audio_cut_short(raw_audio) != 0;
        job->compute = static_cast<int>(raw_audio ? neutts_audio_compute(raw_audio) : NEUTTS_COMPUTE_CPU);
    }

    static void SynthesizeComplete(napi_env env, napi_status, void* data) {
        auto* job = static_cast<SynthJob*>(data);
        if (job->status != NEUTTS_OK) {
            CompleteJob(job, MakeJobError(job), false);
            return;
        }
        napi_value result = nullptr;
        napi_create_object(env, &result);

        napi_value audio = MakeFloat32Array(env, job->audio);
        napi_set_named_property(env, result, "audio", audio);

        napi_value words = MakeWordsArray(env, job->words);
        napi_set_named_property(env, result, "words", words);

        napi_value v = nullptr;
        napi_get_boolean(env, job->cut_short, &v);
        napi_set_named_property(env, result, "cutShort", v);
        napi_create_int32(env, job->compute, &v);
        napi_set_named_property(env, result, "compute", v);

        CompleteJob(job, result, true);
    }

    //------------------------------------------------------------ stream
    enum class PayloadKind { Chunk, Done };

    struct StreamPayload {
        PayloadKind kind = PayloadKind::Chunk;
        std::vector<float> samples;
        std::vector<WordOut> words;
        bool cut_short = false;
        bool stopped = false;
        int compute = 0;
        neutts_status status = NEUTTS_OK;
        bool raw_message = false;
        std::string code_override;
        std::string error_message;
    };

    struct StreamState {
        napi_env env = nullptr;
        napi_ref self_ref = nullptr;
        napi_deferred deferred = nullptr;
        napi_async_work work = nullptr;
        napi_threadsafe_function tsfn = nullptr;
        napi_ref exception_ref = nullptr;
        NativeEngine* owner = nullptr;
        std::string voice;
        std::string text;
        std::string language;
        uint64_t seed = 0;
        bool include_words = true;
        std::atomic<bool> stop_requested{false};
        bool work_complete = false;
        bool tsfn_finalized = false;
        bool promise_settled = false;
    };

    struct StreamCtx {
        StreamState* state = nullptr;
        NativeEngine* owner = nullptr;
        std::vector<WordOut> pending_words;
        bool stopped = false;
    };

    static int StreamAudio(const float* samples, size_t n_samples, void* user) {
        auto* ctx = static_cast<StreamCtx*>(user);
        if (ctx->state->stop_requested.load(std::memory_order_relaxed) ||
            ctx->owner->cancel_requested_.load(std::memory_order_relaxed)) {
            ctx->stopped = true;
            return 0;
        }
        auto* payload = new StreamPayload();
        payload->kind = PayloadKind::Chunk;
        if (n_samples > 0 && samples)
            payload->samples.assign(samples, samples + n_samples);
        payload->words.swap(ctx->pending_words);
        napi_status status = napi_call_threadsafe_function(ctx->state->tsfn, payload, napi_tsfn_blocking);
        if (status != napi_ok) {
            delete payload;
            ctx->stopped = true;
            return 0;
        }
        return 1;
    }

    static void StreamWord(int index, const char* text, double start_s, double end_s, void* user) {
        auto* ctx = static_cast<StreamCtx*>(user);
        if (ctx->state->stop_requested.load(std::memory_order_relaxed) ||
            ctx->owner->cancel_requested_.load(std::memory_order_relaxed))
            return;
        WordOut word;
        word.index = index;
        word.text = text ? text : "";
        word.start = start_s < 0 ? 0 : start_s;
        word.end = end_s < 0 ? 0 : end_s;
        ctx->pending_words.push_back(std::move(word));
    }

    static void QueueDone(StreamState* st, StreamPayload* done) {
        if (!done)
            return;
        napi_status status = napi_call_threadsafe_function(st->tsfn, done, napi_tsfn_blocking);
        if (status != napi_ok)
            delete done;
        napi_release_threadsafe_function(st->tsfn, napi_tsfn_release);
    }

    static void FinishStreamError(StreamState* st, neutts_status status, const std::string& detail, bool raw) {
        auto* done = new StreamPayload();
        done->kind = PayloadKind::Done;
        done->status = status;
        done->raw_message = raw;
        done->error_message = detail;
        if (status == NEUTTS_ERR_INVALID_ARG && detail.rfind("the text is too long", 0) == 0)
            done->code_override = "ERR_NEUTTS_TEXT_TOO_LONG";
        QueueDone(st, done);
    }

    static void StreamExecute(napi_env, void* data) {
        auto* st = static_cast<StreamState*>(data);
        NativeEngine* owner = st->owner;
        auto it = owner->voices_.find(st->voice);
        if (it == owner->voices_.end() || !it->second) {
            FinishStreamError(st, NEUTTS_ERR_INVALID_ARG, "unknown speaker '" + st->voice + "'", true);
            return;
        }
        StreamCtx ctx;
        ctx.state = st;
        ctx.owner = owner;

        neutts_audio* raw_audio = nullptr;
        neutts_status status = neutts_synthesize_stream_words(
            owner->model_, it->second, st->text.c_str(), st->language.c_str(), st->seed,
            StreamAudio, st->include_words ? StreamWord : nullptr, &ctx, &raw_audio);
        std::unique_ptr<neutts_audio, AudioDeleter> audio_guard(raw_audio);
        if (status != NEUTTS_OK) {
            FinishStreamError(st, status, LastErrorCopy(), false);
            return;
        }

        const bool stopped_early = ctx.stopped ||
            st->stop_requested.load(std::memory_order_relaxed) ||
            owner->cancel_requested_.load(std::memory_order_relaxed);
        if (!stopped_early && !ctx.pending_words.empty()) {
            auto* payload = new StreamPayload();
            payload->kind = PayloadKind::Chunk;
            payload->words.swap(ctx.pending_words);
            if (napi_call_threadsafe_function(st->tsfn, payload, napi_tsfn_blocking) != napi_ok)
                delete payload;
        }

        auto* done = new StreamPayload();
        done->kind = PayloadKind::Done;
        done->cut_short = raw_audio && neutts_audio_cut_short(raw_audio) != 0;
        done->stopped = stopped_early;
        done->compute = static_cast<int>(raw_audio ? neutts_audio_compute(raw_audio) : NEUTTS_COMPUTE_CPU);
        QueueDone(st, done);
    }

    static void StreamWorkComplete(napi_env env, napi_status, void* data) {
        auto* st = static_cast<StreamState*>(data);
        if (st->work) {
            napi_delete_async_work(env, st->work);
            st->work = nullptr;
        }
        st->work_complete = true;
        TryStreamCleanup(st, env);
    }

    static void StreamFinalize(napi_env env, void* data, void*) {
        auto* st = static_cast<StreamState*>(data);
        st->tsfn_finalized = true;
        TryStreamCleanup(st, env);
    }

    static void TryStreamCleanup(StreamState* st, napi_env env) {
        if (!st || !st->work_complete || !st->tsfn_finalized)
            return;
        napi_env use_env = env ? env : st->env;
        if (use_env) {
            if (st->self_ref) {
                napi_delete_reference(use_env, st->self_ref);
                st->self_ref = nullptr;
            }
            if (st->exception_ref) {
                napi_delete_reference(use_env, st->exception_ref);
                st->exception_ref = nullptr;
            }
        }
        delete st;
    }

    static napi_value BuildStreamSummary(napi_env env, const StreamPayload* p) {
        napi_value obj = nullptr;
        napi_create_object(env, &obj);
        napi_value v = nullptr;
        napi_get_boolean(env, p->cut_short, &v);
        napi_set_named_property(env, obj, "cutShort", v);
        napi_get_boolean(env, p->stopped, &v);
        napi_set_named_property(env, obj, "stopped", v);
        napi_create_int32(env, p->compute, &v);
        napi_set_named_property(env, obj, "compute", v);
        return obj;
    }

    static void StreamCallJs(napi_env env, napi_value js_cb, void* context, void* data) {
        auto* st = static_cast<StreamState*>(context);
        auto* payload = static_cast<StreamPayload*>(data);
        if (!payload)
            return;
        if (!env) {
            delete payload;
            return;
        }
        if (payload->kind == PayloadKind::Done) {
            if (!st->promise_settled) {
                st->promise_settled = true;
                if (st->owner)
                    st->owner->busy_.store(false);
                if (payload->status != NEUTTS_OK) {
                    std::string message = payload->raw_message
                        ? payload->error_message
                        : ("neutts synthesize_stream failed" + (payload->error_message.empty() ? std::string() : (": " + payload->error_message)));
                    const char* code = payload->code_override.empty()
                        ? StatusCode(payload->status) : payload->code_override.c_str();
                    napi_value err = MakeError(env, code, message,
                        static_cast<int>(payload->status));
                    napi_reject_deferred(env, st->deferred, err);
                } else if (st->exception_ref) {
                    napi_value exc = nullptr;
                    napi_get_reference_value(env, st->exception_ref, &exc);
                    napi_delete_reference(env, st->exception_ref);
                    st->exception_ref = nullptr;
                    if (exc)
                        napi_reject_deferred(env, st->deferred, exc);
                    else {
                        napi_value err = MakeError(env, "ERR_NEUTTS_INTERNAL", "stream callback failed", -1);
                        napi_reject_deferred(env, st->deferred, err);
                    }
                } else {
                    napi_value summary = BuildStreamSummary(env, payload);
                    napi_resolve_deferred(env, st->deferred, summary);
                }
            }
            delete payload;
            return;
        }

        if (st->stop_requested.load(std::memory_order_relaxed)) {
            delete payload;
            return;
        }

        napi_value samples = MakeFloat32Array(env, payload->samples);
        napi_value words = MakeWordsArray(env, payload->words);
        napi_value global = nullptr;
        napi_get_global(env, &global);
        napi_value argv[2] = { samples, words };
        napi_value result = nullptr;
        napi_status status = napi_call_function(env, global, js_cb, 2, argv, &result);
        if (status != napi_ok) {
            bool pending = false;
            if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
                napi_value exc = nullptr;
                if (napi_get_and_clear_last_exception(env, &exc) == napi_ok && exc) {
                    if (st->exception_ref) {
                        napi_delete_reference(env, st->exception_ref);
                        st->exception_ref = nullptr;
                    }
                    napi_create_reference(env, exc, 1, &st->exception_ref);
                }
            }
            st->stop_requested.store(true);
        } else if (result) {
            napi_valuetype type;
            if (napi_typeof(env, result, &type) == napi_ok && type == napi_boolean) {
                bool keep = true;
                napi_get_value_bool(env, result, &keep);
                if (!keep)
                    st->stop_requested.store(true);
            }
        }
        delete payload;
    }

    Napi::Value SynthesizeStream(const Napi::CallbackInfo& info) {
        Napi::Env env = info.Env();
        if (!BeginAsync(info))
            return env.Undefined();
        if (info.Length() < 2 || !info[0].IsObject() || !info[1].IsFunction()) {
            ClearBusy();
            ThrowType(env, "synthesizeStream expects (options, onChunk)");
            return env.Undefined();
        }
        auto* st = new StreamState();
        st->env = static_cast<napi_env>(env);
        st->owner = this;
        Napi::Object options = info[0].As<Napi::Object>();
        if (!ReadString(env, options.Get("voice"), "voice", st->voice) ||
            !ReadString(env, options.Get("text"), "text", st->text) ||
            !ReadString(env, options.Get("language"), "language", st->language) ||
            !ReadSeed(env, options.Get("seed"), st->seed) ||
            !ReadOptionalBool(env, options, "includeWords", st->include_words)) {
            delete st;
            ClearBusy();
            return env.Undefined();
        }

        napi_value promise = nullptr;
        if (napi_create_promise(env, &st->deferred, &promise) != napi_ok ||
            napi_create_reference(env, static_cast<napi_value>(info.This()), 1, &st->self_ref) != napi_ok) {
            delete st;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INTERNAL", "failed to create stream promise");
            return env.Undefined();
        }
        napi_value name = nullptr;
        napi_create_string_utf8(env, "neutts.js.stream", NAPI_AUTO_LENGTH, &name);
        napi_status tsfn_status = napi_create_threadsafe_function(
            env, static_cast<napi_value>(info[1]), nullptr, name, 8, 1,
            st, StreamFinalize, st, StreamCallJs, &st->tsfn);
        if (tsfn_status != napi_ok) {
            napi_delete_reference(env, st->self_ref);
            delete st;
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INTERNAL", "failed to create stream callback");
            return env.Undefined();
        }
        napi_status work_status = napi_create_async_work(
            env, nullptr, name, StreamExecute, StreamWorkComplete, st, &st->work);
        if (work_status != napi_ok) {
            st->work_complete = true;
            napi_release_threadsafe_function(st->tsfn, napi_tsfn_abort);
            ClearBusy();
            ThrowCode(env, "ERR_NEUTTS_INTERNAL", "failed to create async work");
            return env.Undefined();
        }
        napi_queue_async_work(env, st->work);
        return Napi::Value(env, promise);
    }

    //------------------------------------------------------------ async plumbing
    template <typename Job>
    static bool StartAsyncJob(Job* job, const Napi::CallbackInfo& info,
        napi_async_execute_callback execute, napi_async_complete_callback complete,
        napi_value* out_promise)
    {
        napi_env env = static_cast<napi_env>(info.Env());
        job->env = env;
        napi_value promise = nullptr;
        if (napi_create_promise(env, &job->deferred, &promise) != napi_ok)
            return false;
        if (napi_create_reference(env, static_cast<napi_value>(info.This()), 1, &job->self_ref) != napi_ok)
            return false;
        napi_value name = nullptr;
        napi_create_string_utf8(env, "neutts.js", NAPI_AUTO_LENGTH, &name);
        if (napi_create_async_work(env, nullptr, name, execute, complete, job, &job->work) != napi_ok)
            return false;
        *out_promise = promise;
        napi_queue_async_work(env, job->work);
        return true;
    }

    template <typename Job>
    static void CompleteJob(Job* job, napi_value value, bool ok) {
        napi_env env = job->env;
        if (job->owner)
            job->owner->busy_.store(false);
        if (job->work)
            napi_delete_async_work(env, job->work);
        if (job->self_ref)
            napi_delete_reference(env, job->self_ref);
        if (ok)
            napi_resolve_deferred(env, job->deferred, value);
        else
            napi_reject_deferred(env, job->deferred, value);
        delete job;
    }
};

Napi::Value RuntimeVersion(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), neutts_version());
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set("NativeEngine", NativeEngine::Init(env));
    exports.Set("runtimeVersion", Napi::Function::New(env, RuntimeVersion));
    return exports;
}

}  // namespace

NODE_API_MODULE(neuttsjs, Init)
