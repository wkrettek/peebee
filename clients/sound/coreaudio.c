// The default output unit pulls 48 kHz stereo. Its host timestamps use the same clock as the film.
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <CoreAudio/HostTime.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <time.h>
#include <unistd.h>

enum { RATE = 48000, ROOM = RATE / 10, KEPT = ROOM * 2, FRAME = 2 * sizeof(float) };

// A callback claims up to ROOM frames before copying them. The other half of the ring
// leaves the writer room for a full refill even while that copy runs.
typedef struct {
    int32_t count, lost;
    int64_t at;                 // When the first unclaimed frame will be heard.
} Queue;

typedef struct {
    AudioUnit unit;
    int bell, events, held, failed;
    int64_t written, given;     // Only the writer changes written, only the callback changes given.
    int64_t began;
    unsigned output;
    _Atomic int64_t latency;
    _Atomic(Queue) queue;
    float kept[KEPT * 2];
} Ear;

static int64_t now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }
static int smaller(int a, int b) { return a < b ? a : b; }

// The listener can outlive an ear. Only the writer queries the hardware.
static atomic_uint output_generation;
static const AudioObjectPropertyAddress default_output = {
    kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
};

static OSStatus changed(AudioObjectID id, UInt32 count, const AudioObjectPropertyAddress *properties, void *context) {
    (void)id; (void)count; (void)properties; (void)context;
    atomic_fetch_add(&output_generation, 1);
    return noErr;
}

static void watch_output(void) {
    AudioObjectAddPropertyListener(kAudioObjectSystemObject, &default_output, changed, NULL);
}

static UInt32 first_value(AudioObjectID id, AudioObjectPropertySelector key, AudioObjectPropertyScope scope) {
    AudioObjectPropertyAddress property = { key, scope, kAudioObjectPropertyElementMain };
    UInt32 value, size = sizeof value;
    if (AudioObjectGetPropertyData(id, &property, 0, NULL, &size, &value) || size != sizeof value) return 0;
    return value;
}

static int64_t output_latency(void) {
    AudioDeviceID device;
    UInt32 size = sizeof device;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &default_output, 0, NULL, &size, &device)) return 0;
    AudioObjectPropertyAddress property = { kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    Float64 rate;
    size = sizeof rate;
    if (AudioObjectGetPropertyData(device, &property, 0, NULL, &size, &rate) || !(rate > 0)) return 0;
    double frames = first_value(device, kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput);
    AudioStreamID stream = first_value(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput);
    if (stream) frames += first_value(stream, kAudioStreamPropertyLatency, kAudioObjectPropertyScopeGlobal);
    return frames * 1e9 / rate;
}

static void take(Ear *e, float *out, int64_t frame, int n) {
    int at = frame % KEPT, first = smaller(n, KEPT - at);
    memcpy(out, e->kept + at * 2, first * FRAME);
    memcpy(out + first * 2, e->kept, (n - first) * FRAME);
}

static OSStatus render(void *context, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *time,
                       UInt32 bus, UInt32 frames, AudioBufferList *buffers) {
    (void)flags; (void)bus;
    Ear *e = context;
    float *out = buffers->mBuffers[0].mData;
    int64_t at = time->mFlags & kAudioTimeStampHostTimeValid ? (int64_t)AudioConvertHostTimeToNanos(time->mHostTime) : now();
    at += atomic_load(&e->latency);
    Queue q = atomic_load(&e->queue), next;
    int n;
    do {
        n = smaller(q.count, frames);
        next = (Queue){ q.count - n, q.lost || n < (int)frames, at + frames * 1000000000LL / RATE };
    } while (!atomic_compare_exchange_weak(&e->queue, &q, next));
    take(e, out, e->given, n);
    e->given += n;
    memset(out + n * 2, 0, (frames - n) * FRAME);
    struct kevent wake;
    EV_SET(&wake, 0, EVFILT_USER, 0, NOTE_TRIGGER, 0, NULL);
    kevent(e->events, &wake, 1, NULL, 0, NULL);
    return noErr;
}

void peebee_ear_close(Ear *e) {
    if (e->unit) {
        AudioOutputUnitStop(e->unit);
        AudioUnitUninitialize(e->unit);
        AudioComponentInstanceDispose(e->unit);
    }
    if (e->events >= 0) close(e->events);
    free(e);
}

void *peebee_ear_open(int32_t bell) {
    AudioComponentDescription desc = { .componentType = kAudioUnitType_Output, .componentSubType = kAudioUnitSubType_DefaultOutput,
                                       .componentManufacturer = kAudioUnitManufacturer_Apple };
    AudioComponent component = AudioComponentFindNext(NULL, &desc);
    Ear *e = calloc(1, sizeof *e);
    if (!e) return NULL;
    static pthread_once_t once = PTHREAD_ONCE_INIT;
    pthread_once(&once, watch_output);
    e->output = atomic_load(&output_generation);
    e->latency = output_latency();
    e->bell = bell;
    e->events = kqueue();
    if (e->events >= 0) fcntl(e->events, F_SETFD, FD_CLOEXEC);
    struct kevent watch[2];
    EV_SET(&watch[0], bell, EVFILT_READ, EV_ADD, 0, 0, NULL);
    EV_SET(&watch[1], 0, EVFILT_USER, EV_ADD | EV_CLEAR, 0, 0, NULL);
    AudioStreamBasicDescription format = {
        .mSampleRate = RATE, .mFormatID = kAudioFormatLinearPCM, .mFormatFlags = kAudioFormatFlagsNativeFloatPacked,
        .mBytesPerPacket = FRAME, .mFramesPerPacket = 1, .mBytesPerFrame = FRAME, .mChannelsPerFrame = 2, .mBitsPerChannel = 32
    };
    AURenderCallbackStruct callback = { render, e };
    if (!component || e->events < 0 || kevent(e->events, watch, 2, NULL, 0, NULL) < 0 ||
        AudioComponentInstanceNew(component, &e->unit) ||
        AudioUnitSetProperty(e->unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &format, sizeof format) ||
        AudioUnitSetProperty(e->unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &callback, sizeof callback) ||
        AudioUnitInitialize(e->unit) || AudioOutputUnitStart(e->unit)) {
        peebee_ear_close(e);
        return NULL;
    }
    e->began = now();
    return e;
}

void *peebee_ear_card(int32_t bell) { (void)bell; return NULL; }

static void drain(int bell) {
    char data[64];
    for (;;) {
        ssize_t got = read(bell, data, sizeof data);
        if (got < 0 && errno == EINTR) continue;
        if (got < (ssize_t)sizeof data) break;
    }
}

void peebee_ear_nap(int32_t bell, int32_t ms) {
    struct pollfd f = { .fd = bell, .events = POLLIN };
    int pr;
    do { pr = poll(&f, 1, ms); } while (pr < 0 && errno == EINTR);
    if (pr > 0) drain(bell);
}

int32_t peebee_ear_step(Ear *e, int64_t wait_us, int64_t least, int64_t *out, size_t n) {
    if (n < 5 || e->failed) return -1;
    int64_t until = now() + wait_us * 1000;
    Queue q;
    for (int rung = 0;;) {
        unsigned current = atomic_load(&output_generation);
        if (current != e->output) {
            e->output = current;
            e->latency = output_latency();
        }
        q = atomic_load(&e->queue);
        int64_t t = now(), left = until - t;
        if (!e->held && t - (q.at ? q.at : e->began) > 2000000000) return -1;
        if (rung || (!e->held && q.at && ROOM - q.count >= least) || (wait_us >= 0 && left <= 0)) break;
        struct timespec timeout = { left / 1000000000, left % 1000000000 };
        struct kevent event;
        int got = kevent(e->events, NULL, 0, &event, 1, wait_us < 0 ? NULL : &timeout);
        if (got < 0 && errno != EINTR) return -1;
        if (got > 0 && event.filter == EVFILT_READ) { drain(e->bell); rung = 1; }
    }
    out[0] = ROOM - q.count;
    out[1] = e->written;
    out[2] = e->written - q.count;
    out[3] = q.at;
    out[4] = q.lost ? e->written + 1 : out[2];
    return q.at != 0;
}

int32_t peebee_ear_write(Ear *e, const float *sound, size_t n) {
    Queue q = atomic_load(&e->queue);
    if (n > (size_t)(ROOM - q.count) * 2) return -1;
    int frames = n / 2, at = e->written % KEPT, first = smaller(frames, KEPT - at);
    memcpy(e->kept + at * 2, sound, first * FRAME);
    memcpy(e->kept, sound + first * 2, (frames - first) * FRAME);
    e->written += frames;
    while (!atomic_compare_exchange_weak(&e->queue, &q, ((Queue){ q.count + frames, q.lost, q.at }))) {}
    return 0;
}

int64_t peebee_ear_back(Ear *e, float *old, size_t n) {
    Queue q = atomic_load(&e->queue);
    while (!atomic_compare_exchange_weak(&e->queue, &q, ((Queue){ .at = q.at }))) {}
    e->written -= q.count;
    memset(old, 0, n * sizeof *old);
    if (!q.lost) take(e, old, e->written, smaller(q.count, n / 2));
    return q.count;
}

int64_t peebee_ear_heard(Ear *e) {
    Queue q = atomic_load(&e->queue);
    return q.at ? e->written - q.count + (now() - q.at) * RATE / 1000000000 : -1;
}

void peebee_ear_hold(Ear *e, int32_t on) {
    if (e->held == on) return;
    e->held = on;
    if (on) {
        if (AudioOutputUnitStop(e->unit)) { e->failed = 1; return; }
        atomic_store(&e->queue, ((Queue){0}));
        e->given = e->written;
    } else {
        e->began = now();
        e->failed = AudioOutputUnitStart(e->unit) != noErr;
    }
}
