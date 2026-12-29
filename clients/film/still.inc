/* A song, for helper.c: a file with sound and no picture. The film's clock,
 * its jumps and its end all go by pictures, so it gets black ones, a few in
 * a second. Then everything else is as in a film. */
enum { STILL_US = 200000, STILL_WIDTH = 32, STILL_HEIGHT = 18 };

/* Whether there is sound to play and nothing to see. The cover of a song is
 * a track of pictures to FFmpeg. */
static int only_sound(const AVFormatContext *s) {
    int sound = 0;
    for (unsigned i = 0; i < s->nb_streams; ++i) {
        const AVStream *a = s->streams[i];
        if (a->codecpar->codec_type == AVMEDIA_TYPE_VIDEO && !(a->disposition & AV_DISPOSITION_ATTACHED_PIC)) return 0;
        if (a->codecpar->codec_type == AVMEDIA_TYPE_AUDIO && avcodec_find_decoder(a->codecpar->codec_id)) sound = 1;
    }
    return sound;
}

static int announce_song(Film *f) {
    f->still = 1;
    f->origin = f->format->start_time == AV_NOPTS_VALUE ? 0 : f->format->start_time;
    pthread_mutex_lock(&lock);
    expecting_room = !limits.open.pictures;
    origin = f->origin;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_KIND, .track_info = {
        .stream = f->format->nb_streams, .type = FILM_VIDEO, .width = STILL_WIDTH, .height = STILL_HEIGHT,
        .start_us = f->origin, .range = 1, .duration_us = FFMAX(f->format->duration, 0) } });
    unsigned n = announce_sound(f->format);
    pthread_mutex_lock(&lock);
    sounds = n;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_READY, .ready = {1 + n, 1} });
    return 1;
}

static void black(unsigned slot, uint64_t number, uint64_t run, int64_t at, unsigned flags) {
    enum { LIGHT = STILL_WIDTH * STILL_HEIGHT, COLOUR = LIGHT / 4 };
    if (limits.open.picture_bytes < LIGHT + 2 * COLOUR) stop_film(FILM_UNSUPPORTED);
    uint8_t *to = pixels + (size_t)slot * limits.open.picture_bytes;
    memset(to, 16, LIGHT);
    memset(to + LIGHT, 128, 2 * COLOUR);
    put((FilmMessage){ .kind = FILM_PICTURE, .run = run, .picture = {
        .picture = number, .slot = slot, .at_us = at, .duration_us = STILL_US,
        .width = STILL_WIDTH, .height = STILL_HEIGHT, .layout = FILM_YUV420P, .bits = 8,
        .offset = {0, LIGHT, LIGHT + COLOUR}, .stride = {STILL_WIDTH, STILL_WIDTH / 2, STILL_WIDTH / 2},
        .sar_num = 1, .sar_den = 1, .matrix = 1, .range = 1, .flags = flags } });
}

/* With the lock held: whether a picture is due at `at`, 0 if only the sound
 * can say, or -1 if the song is over. What a song says of its length is
 * often a guess, so the sound itself has the last word. Without speakers
 * the app takes no sound. The room for it is longer than the app's pictures
 * reach, so sound that waits and still lies behind them is not wanted. */
static int song_goes_on(uint64_t run, int64_t at, int64_t duration) {
    if (!ring) return at < duration ? 1 : -1;
    if (sung.run == run && sung.over) return at < sung.to ? 1 : -1;
    if (at < duration || (sung.run == run && at < sung.to)) return 1;
    return sung.run == run && sung.waits ? -1 : 0;
}

/* Answers every goal, and never returns. */
static _Noreturn void play_song(Film *f) {
    int64_t duration = FFMAX(f->format->duration, 0);
    for (;;) {
        pthread_mutex_lock(&lock);
        while (goal.run == f->reader.run) wait_for_input();
        uint64_t run = f->reader.run = goal.run;
        int64_t at = FFMAX(goal.goal.at_us, 0);
        pthread_mutex_unlock(&lock);
        int past = duration > 0 && at >= duration;
        if (past) at = duration;
        for (int first = 1; ; first = 0, at += STILL_US) {
            unsigned slot = MAX_SLOTS;
            int more = 0;
            pthread_mutex_lock(&lock);
            while (goal.run == run) {
                if (goal.goal.show && (first || playing) && (slot = available()) != MAX_SLOTS &&
                    (more = first ? 1 : song_goes_on(run, at, duration))) break;
                wait_for_input();
            }
            int current = goal.run == run;
            uint64_t number = 0;
            if (current && more > 0) outstanding[slot] = number = ++picture_number;
            if (current && first) {
                settled = run;
                if (tune.run == run && tune.voice == goal.goal.voice) tune.at = at;
                pthread_cond_broadcast(&changed);
            }
            pthread_mutex_unlock(&lock);
            if (!current) break;
            if (more > 0) black(slot, number, run, at, !first ? FILM_FOLLOWING : past ? FILM_FINAL | FILM_NEAREST : FILM_FINAL);
            if (more < 0 || past) {
                put((FilmMessage){ .kind = FILM_END, .run = run, .end.cursor = FILM_VIDEO });
                break;
            }
        }
    }
}
