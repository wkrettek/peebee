/* The film's sound, for helper.c. It has a reader and a decoder of its own,
 * and begins once the film plays, where the picture is. So a jump in a
 * film that stands still costs nothing here. Whatever the film has comes
 * out as 48 kHz stereo floats. */
enum { SOUND_RATE = 48000, SOUND_PART = 1024,
       /* Opus needs 80 ms before it sounds right, the others less. */
       SOUND_RUN_UP = 100000,
       /* If the sound begins this long after the wanted place, a packet from
        * further back may reach over it. Those of TTA are a second long. */
       SOUND_LATE = 30000, SOUND_LONGEST = 2500000,
       /* In a transport stream the sound lies near its picture, and only
        * seldom as far off as the second. */
       SOUND_NEAR = 1 << 18, SOUND_BEFORE = 1 << 20 };
static float *ring;

typedef struct {
    Reader reader;
    AVFormatContext *format;
    AVCodecContext *codec;
    AVStream *stream;
    int video;
    AVPacket *packet;
    AVFrame *frame;
    SwrContext *convert;
    /* What the converter was made for. */
    AVChannelLayout layout;
    int sample, rate;
    /* Up to a part of sound that waits to be sent. at is its beginning. */
    float part[2 * SOUND_PART];
    unsigned filled;
    int64_t at, from;
    uint64_t place;
} Voice;

static int sound_stale(Voice *v) {
    pthread_mutex_lock(&lock);
    int is = stale(&v->reader);
    pthread_mutex_unlock(&lock);
    return is;
}

/* Sends what waits, in two pieces where the ring begins anew. 0 if other
 * sound is wanted by now. */
static int send_part(Voice *v) {
    unsigned done = 0, size = limits.open.sound_frames;
    while (done < v->filled) {
        unsigned n = FFMIN(v->filled - done, size - v->place % size);
        pthread_mutex_lock(&lock);
        while (!stale(&v->reader) && v->place + n - released > size) {
            if (!sung.waits) pthread_cond_broadcast(&changed);
            sung.waits = 1;
            pthread_cond_wait(&changed, &lock);
        }
        sung.waits = 0;
        int is = stale(&v->reader);
        pthread_mutex_unlock(&lock);
        if (is) break;
        memcpy(ring + v->place % size * 2, v->part + 2 * done, n * 8);
        int64_t at = v->at + av_rescale(done, 1000000, SOUND_RATE);
        put((FilmMessage){ .kind = FILM_SOUND, .run = v->reader.run,
            .sound = { .voice = v->reader.voice, .at_us = at, .place = v->place, .frames = n } });
        v->place += n;
        done += n;
        pthread_mutex_lock(&lock);
        sung.to = at + av_rescale(n, 1000000, SOUND_RATE);
        pthread_cond_broadcast(&changed);
        pthread_mutex_unlock(&lock);
    }
    int all = done == v->filled;
    v->filled = 0;
    return all;
}

/* n frames that belong at at. What lies before the beginning is left out. */
static int give(Voice *v, const float *sound, int n, int64_t at) {
    if (at < v->from) {
        int64_t delta;
        if (__builtin_sub_overflow(v->from, at, &delta)) return 1;
        int64_t skip = av_rescale_rnd(delta, SOUND_RATE, 1000000, AV_ROUND_UP);
        if (skip < 0 || skip >= n) return 1;
        sound += 2 * skip;
        n -= (int)skip;
        at += av_rescale(skip, 1000000, SOUND_RATE);
    }
    while (n > 0) {
        int64_t next = v->at + av_rescale(v->filled, 1000000, SOUND_RATE);
        // Containers round their times. What is further off is a hole.
        if (v->filled && (at > next + 5000 || at < next - 5000) && !send_part(v)) return 0;
        if (!v->filled) v->at = at;
        int k = FFMIN(n, SOUND_PART - (int)v->filled);
        memcpy(v->part + 2 * v->filled, sound, k * 8);
        v->filled += k;
        sound += 2 * k;
        n -= k;
        at += av_rescale(k, 1000000, SOUND_RATE);
        if (v->filled == SOUND_PART && !send_part(v)) return 0;
    }
    return 1;
}

/* A television channel may change its sound in the middle. */
static int converter(Voice *v) {
    AVFrame *f = v->frame;
    if (f->sample_rate <= 0 || f->ch_layout.nb_channels <= 0) return 0;
    if (v->convert && v->sample == f->format && v->rate == f->sample_rate &&
        !av_channel_layout_compare(&v->layout, &f->ch_layout)) return 1;
    swr_free(&v->convert);
    AVChannelLayout in = {0}, out = AV_CHANNEL_LAYOUT_STEREO;
    if (f->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC)
        av_channel_layout_default(&in, f->ch_layout.nb_channels);
    else if (av_channel_layout_copy(&in, &f->ch_layout) < 0) return 0;
    int ok = swr_alloc_set_opts2(&v->convert, &out, AV_SAMPLE_FMT_FLT, SOUND_RATE,
                                 &in, f->format, f->sample_rate, 0, NULL) >= 0 &&
        // Six channels in two must not get louder than full.
        av_opt_set_double(v->convert, "rematrix_maxval", 1, 0) >= 0 && swr_init(v->convert) >= 0;
    av_channel_layout_uninit(&in);
    if (!ok) {
        swr_free(&v->convert);
        return 0;
    }
    av_channel_layout_uninit(&v->layout);
    v->sample = f->format;
    v->rate = f->sample_rate;
    return av_channel_layout_copy(&v->layout, &f->ch_layout) >= 0;
}

/* Converts the decoded frame, or what the converter still holds if there
 * is none. */
static int convert(Voice *v, int64_t at, int rest) {
    float out[2 * 4096];
    const uint8_t **in = rest ? NULL : (const uint8_t **)v->frame->extended_data;
    int left = rest ? 0 : v->frame->nb_samples;
    // The first sample that comes out went in this much earlier.
    at -= av_rescale(swr_get_delay(v->convert, SOUND_RATE), 1000000, SOUND_RATE);
    for (;;) {
        uint8_t *to = (uint8_t *)out;
        int n = swr_convert(v->convert, &to, 4096, in, left);
        if (n < 0) return -1;
        if (n && !give(v, out, n, at)) return 0;
        if (n < 4096) return 1;
        at += av_rescale(n, 1000000, SOUND_RATE);
        // A zero count drains buffered samples. A null input ends the stream.
        left = 0;
    }
}

static void close_voice(Voice *v) {
    avcodec_free_context(&v->codec);
    close_film(&v->format);
    v->stream = NULL;
}

/* Opens the film a second time, and the decoder for this track. */
static int choose(Voice *v, int32_t track) {
    if (!v->format) {
        // As with pictures, nothing interrupts the opening.
        Reader wish = v->reader;
        v->reader = (Reader){ .cursor = FILM_AUDIO };
        int ok = open_film(&v->format, &v->reader);
        v->reader.run = wish.run;
        v->reader.voice = wish.voice;
        if (!ok) return 0;
    }
    if (!v->packet) v->packet = av_packet_alloc();
    if (!v->frame) v->frame = av_frame_alloc();
    if (!v->packet || !v->frame) return 0;
    AVFormatContext *s = v->format;
    v->video = av_find_best_stream(s, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
    // A song's cover has no index.
    if (v->video >= 0 && (s->streams[v->video]->disposition & AV_DISPOSITION_ATTACHED_PIC)) v->video = -1;
    // A wrong number is no reason for silence.
    int index = track >= 0 && track < (int)s->nb_streams &&
        s->streams[track]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO ? track :
        av_find_best_stream(s, AVMEDIA_TYPE_AUDIO, -1, v->video, NULL, 0);
    if (index < 0) return 0;
    if (v->stream == s->streams[index] && v->codec) return 1;
    avcodec_free_context(&v->codec);
    v->stream = s->streams[index];
    for (unsigned i = 0; i < s->nb_streams; ++i)
        s->streams[i]->discard = (int)i == index ? AVDISCARD_DEFAULT : AVDISCARD_ALL;
    const AVCodec *decoder = avcodec_find_decoder(v->stream->codecpar->codec_id);
    v->codec = decoder ? avcodec_alloc_context3(decoder) : NULL;
    if (!v->codec) return 0;
    v->codec->thread_count = 1;
    v->codec->pkt_timebase = v->stream->time_base;
    if (avcodec_parameters_to_context(v->codec, v->stream->codecpar) >= 0 &&
        avcodec_open2(v->codec, decoder, NULL) >= 0) return 1;
    avcodec_free_context(&v->codec);
    return 0;
}

static int seek_sound(Voice *v, int64_t at, int64_t run_up, int64_t hint, int64_t near) {
    AVFormatContext *s = v->format;
    int64_t us = FFMAX(at - run_up, 0) + origin;
    s->pb->error = 0;
    s->pb->eof_reached = 0;
    v->reader.deadline = seek_deadline();
    v->reader.seeking = 1;
    int rc;
    if (!strcmp(s->iformat->name, "mpegts")) {
        int64_t before = run_up > SOUND_RUN_UP ? SOUND_BEFORE : SOUND_NEAR;
        rc = av_seek_frame(s, -1, FFMAX(FFMAX(hint, near) - before, 0), AVSEEK_FLAG_BYTE);
    } else {
        // Matroska often has an index for its pictures only. MP4 has one
        // for each track.
        int index = strstr(s->iformat->name, "mp4") || v->video < 0 ? v->stream->index : v->video;
        AVRational base = s->streams[index]->time_base;
        rc = av_seek_frame(s, index, av_rescale_q(us, AV_TIME_BASE_Q, base), AVSEEK_FLAG_BACKWARD);
        // The sound may begin after this place.
        if (rc < 0 && !v->reader.expired) rc = av_seek_frame(s, index, av_rescale_q(us, AV_TIME_BASE_Q, base), 0);
    }
    v->reader.seeking = 0;
    return rc;
}

/* From the wanted place to the end of the sound, or until something else is
 * wanted. 1 at the end, and -1 if the first sound comes `late` after that
 * place, or later. */
static int play_voice(Voice *v, int64_t late) {
    avcodec_flush_buffers(v->codec);
    swr_free(&v->convert);
    v->filled = 0;
    int64_t next = AV_NOPTS_VALUE;
    for (;;) {
        if (sound_stale(v)) return 0;
        int rc = avcodec_receive_frame(v->codec, v->frame);
        if (rc == AVERROR_EOF) break;
        if (rc == AVERROR(EAGAIN)) {
            rc = av_read_frame(v->format, v->packet);
            if (rc == AVERROR_EOF) {
                if (avcodec_send_packet(v->codec, NULL) < 0) break;
                continue;
            }
            if (rc < 0) return !sound_stale(v);
            // A packet that can't be decoded costs only itself.
            if (v->packet->stream_index == v->stream->index) avcodec_send_packet(v->codec, v->packet);
            av_packet_unref(v->packet);
            continue;
        }
        if (rc < 0) continue;
        int64_t at = next, pts = v->frame->best_effort_timestamp;
        if (pts != AV_NOPTS_VALUE &&
            __builtin_sub_overflow(av_rescale_q(pts, v->stream->time_base, AV_TIME_BASE_Q), origin, &at))
            at = AV_NOPTS_VALUE;
        if (next == AV_NOPTS_VALUE && at != AV_NOPTS_VALUE && late >= 0 && at > v->from && (uint64_t)at - (uint64_t)v->from > (uint64_t)late) {
            av_frame_unref(v->frame);
            return -1;
        }
        if (at != AV_NOPTS_VALUE && converter(v)) {
            next = at + av_rescale(v->frame->nb_samples, 1000000, v->frame->sample_rate);
            rc = convert(v, at, 0);
        } else rc = 1;
        av_frame_unref(v->frame);
        if (!rc) return 0;
        if (rc < 0) swr_free(&v->convert);
    }
    if (v->convert && next != AV_NOPTS_VALUE && !convert(v, next, 1)) return 0;
    return send_part(v);
}

static void *sing(void *unused) {
    (void)unused;
    static Voice v = { .reader.cursor = FILM_AUDIO };
    pthread_mutex_lock(&lock);
    ++workers_ready;
    pthread_cond_broadcast(&changed);
    while (!confined) pthread_cond_wait(&changed, &lock);
    for (;;) {
        while (!ring || !sounds || !playing || settled != goal.run || tune.run != goal.run || tune.voice == v.reader.voice)
            pthread_cond_wait(&changed, &lock);
        Tune wish = tune;
        sung.run = wish.run;
        sung.to = wish.at;
        sung.over = 0;
        int64_t near = wish.hint < 0 ? picture_byte : 0;
        pthread_mutex_unlock(&lock);
        v.reader.run = wish.run;
        v.reader.voice = wish.voice;
        v.from = wish.at;
        int over = 1;
        if (choose(&v, wish.track)) {
            int rc = seek_sound(&v, wish.at, SOUND_RUN_UP, wish.hint, near);
            if (rc >= 0) over = play_voice(&v, SOUND_LATE);
            if (rc >= 0 && over < 0) {
                rc = seek_sound(&v, wish.at, SOUND_LONGEST, wish.hint, near);
                over = rc < 0 || play_voice(&v, INT64_MAX);
            }
            // An interrupted seek can leave half an index behind.
            if (v.reader.expired) close_voice(&v);
        } else close_voice(&v);
        int ended = over && !sound_stale(&v);
        if (ended) put((FilmMessage){ .kind = FILM_END, .run = wish.run, .end.cursor = FILM_AUDIO });
        pthread_mutex_lock(&lock);
        sung.over = ended;
        pthread_cond_broadcast(&changed);
    }
    return NULL;
}
