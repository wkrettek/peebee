/* Hardware decoding through VA-API, enabled only when the decoder is started with --chip.
 *
 * The chip decodes, and each picture that is shown is copied into its slot as NV12 or P010. Whatever the chip can't do or gets
 * wrong is done by the processor instead, in this same helper, from the same goal on and for the rest of the film: the app
 * notices nothing. Only a driver that crashes or hangs takes the helper along. A helper with a chip that died must not be
 * started again for this film. The app respawns the CPU-only decoder then.
 *
 * No driver is trusted. It is loaded before the sandbox closes, and then can't start programs, reach the network, or change
 * files. It has more freedom than the plain helper's decoders all the same, because nobody knows what each driver calls. */
#ifndef PEEBEE_FILM_CHIP_H
#define PEEBEE_FILM_CHIP_H
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <linux/landlock.h>
#include <libavutil/hwcontext.h>
#include "../va_shim.h"

#if defined(__x86_64__) && !defined(__ILP32__)
#define CHIP_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define CHIP_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error "The chip sandbox needs an audited native syscall ABI"
#endif

/* Nothing that a chip does for one picture takes this long. */
enum { CHIP_PATIENCE_MS = 1500 };

/* `chip_broken`: something went wrong just now, and the jump has to be done over. */
static AVBufferRef *chip;
static int chip_broken;

/* A driver that hangs can't be asked to stop. When time is up, the signal ends the whole helper. */
static void chip_watch(int on) {
    struct itimerval t = { .it_value = { on ? CHIP_PATIENCE_MS / 1000 : 0, on ? CHIP_PATIENCE_MS % 1000 * 1000 : 0 } };
    if (chip) setitimer(ITIMER_REAL, &t, NULL);
}

static void chip_give_up(void) {
    chip_watch(0);
    chip_broken = 1;
    /* Taking a broken driver down could hang or crash, so it is only left alone. */
    chip = NULL;
}

/* The first chip that starts. Without one, this helper is like the plain one. */
static void chip_find(void) {
    /* The app starts the helper without an environment. This is for trying it. */
    const char *only = getenv("PEEBEE_CHIP");
    char path[64];
    for (int i = 128; i < 136 && !chip; ++i) {
        snprintf(path, sizeof path, "/dev/dri/renderD%d", i);
        if (!only && access(path, R_OK | W_OK)) continue;
        struct itimerval t = { .it_value.tv_sec = CHIP_PATIENCE_MS / 1000 + 1 }, none = {0};
        setitimer(ITIMER_REAL, &t, NULL);
        if (av_hwdevice_ctx_create(&chip, AV_HWDEVICE_TYPE_VAAPI, only ? only : path, NULL, 0) < 0) chip = NULL;
        setitimer(ITIMER_REAL, &none, NULL);
        if (only) break;
    }
}

static enum AVPixelFormat chip_format(AVCodecContext *c, const enum AVPixelFormat *offered) {
    (void)c;
    for (; *offered != AV_PIX_FMT_NONE; ++offered) if (*offered == AV_PIX_FMT_VAAPI) return *offered;
    /* It doesn't take this film. The decoder then stops with an error, and the processor gets it. */
    return AV_PIX_FMT_NONE;
}

/* The decoder to use. FFmpeg's own one for AV1 only works with a chip. */
static const AVCodec *chip_decoder(const AVCodec *usual) {
    return chip && usual && usual->id == AV_CODEC_ID_AV1 ? avcodec_find_decoder_by_name("av1") : usual;
}
static int chip_use(AVCodecContext *c) {
    if (!chip) return 1;
    c->get_format = chip_format;
    /* The one that is kept while the next ones are decoded. */
    c->extra_hw_frames = 4;
    return (c->hw_device_ctx = av_buffer_ref(chip)) != NULL;
}

/* A chip's errors aren't told apart from a damaged film's. The processor finds out what it is. */
static int chip_send_packet(AVCodecContext *c, const AVPacket *p) {
    /* The sound has nothing to do with it. */
    if (!c->hw_device_ctx) return avcodec_send_packet(c, p);
    /* Half a packet, because the next press came while it was read. That says nothing about the chip, and it needn't see it. */
    if (chip && p && (p->flags & AV_PKT_FLAG_CORRUPT)) return AVERROR_INVALIDDATA;
    chip_watch(1);
    int rc = avcodec_send_packet(c, p);
    chip_watch(0);
    if (chip && rc < 0 && rc != AVERROR(EAGAIN)) { chip_give_up(); return AVERROR_EXTERNAL; }
    return rc;
}
static int chip_receive_frame(AVCodecContext *c, AVFrame *f) {
    if (!c->hw_device_ctx) return avcodec_receive_frame(c, f);
    chip_watch(1);
    int rc = avcodec_receive_frame(c, f);
    chip_watch(0);
    if (chip && ((rc < 0 && rc != AVERROR(EAGAIN) && rc != AVERROR_EOF) || (!rc && (f->decode_error_flags || (f->flags & AV_FRAME_FLAG_CORRUPT))))) {
        chip_give_up();
        return AVERROR_EXTERNAL;
    }
    return rc;
}
#define avcodec_send_packet chip_send_packet
#define avcodec_receive_frame chip_receive_frame

static void chip_keep(void *of, uint8_t *data) { (void)of; (void)data; }

/* Copies a picture from the chip into `to`, which has room for `size` bytes. Gives how many it took, or 0. The rows are close
 * together: first the brightness, then both colours in turns. */
static unsigned chip_fetch(const AVFrame *from, uint8_t *to, unsigned size, unsigned *stride, unsigned *colours, int *bits) {
    enum AVPixelFormat is = ((AVHWFramesContext *)from->hw_frames_ctx->data)->sw_format;
    if ((is != AV_PIX_FMT_NV12 && is != AV_PIX_FMT_P010) || from->crop_left || from->crop_top) { chip_give_up(); return 0; }
    *bits = is == AV_PIX_FMT_P010 ? 10 : 8;
    *stride = ((unsigned)from->width + 1) / 2 * 2 << (*bits > 8);
    *colours = *stride * from->height;
    unsigned took = *colours + *stride * (((unsigned)from->height + 1) / 2);
    if (took > size) return 0;
    AVFrame *slot = av_frame_alloc();
    int rc = -1;
    /* The slot stays the app's. Without an owner FFmpeg would take new memory. */
    if (slot && (slot->buf[0] = av_buffer_create(to, took, chip_keep, NULL, 0))) {
        slot->format = is;
        slot->width = from->width;
        slot->height = from->height;
        slot->data[0] = to;
        slot->data[1] = to + *colours;
        slot->linesize[0] = slot->linesize[1] = *stride;
        chip_watch(1);
        rc = av_hwframe_transfer_data(slot, from, 0);
        chip_watch(0);
    }
    av_frame_free(&slot);
    if (rc < 0) { chip_give_up(); return 0; }
    return took;
}

/* Newer than some systems' headers. */
#ifndef SYS_fchmodat2
#define SYS_fchmodat2 452
#endif
#ifndef SYS_setxattrat
#define SYS_setxattrat 463
#define SYS_removexattrat 466
#endif
#ifndef SYS_file_setattr
#define SYS_file_setattr 469
#endif

#define CHIP_DENY BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
#define CHIP_NO(name) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 1), CHIP_DENY
/* What an opened file may not be: written to, made, or cut. */
#define CHIP_READS(name, place) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 4), \
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[place])), \
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, O_WRONLY | O_RDWR | O_CREAT | O_TRUNC, 1, 0), \
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW), CHIP_DENY


/* Landlock syscall numbers are identical on x86_64 and aarch64. */
#ifndef SYS_landlock_create_ruleset
#define SYS_landlock_create_ruleset 444
#endif
#ifndef SYS_landlock_add_rule
#define SYS_landlock_add_rule 445
#endif
#ifndef SYS_landlock_restrict_self
#define SYS_landlock_restrict_self 446
#endif
#ifndef LANDLOCK_ACCESS_FS_REFER
#define LANDLOCK_ACCESS_FS_REFER (1ULL << 13)
#endif
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#ifndef LANDLOCK_ACCESS_NET_BIND_TCP
#define LANDLOCK_ACCESS_NET_BIND_TCP (1ULL << 0)
#endif
#ifndef LANDLOCK_ACCESS_NET_CONNECT_TCP
#define LANDLOCK_ACCESS_NET_CONNECT_TCP (1ULL << 1)
#endif
#ifndef LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET
#define LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET (1ULL << 0)
#endif
#ifndef LANDLOCK_SCOPE_SIGNAL
#define LANDLOCK_SCOPE_SIGNAL (1ULL << 1)
#endif

struct chip_landlock_ruleset_attr {
    uint64_t handled_access_fs;
    uint64_t handled_access_net;
    uint64_t scoped;
};

static int chip_landlock_allow_ro(int ruleset, const char *path) {
    int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat st;
    if (fstat(fd, &st) < 0) { close(fd); return 0; }
    struct landlock_path_beneath_attr rule = {
        .allowed_access = S_ISDIR(st.st_mode)
            ? (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
            : LANDLOCK_ACCESS_FS_READ_FILE,
        .parent_fd = fd,
    };
    int rc = syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0);
    close(fd);
    return rc == 0 ? 0 : -1;
}

/* Restricts the filesystem and IPC surface for VA-API drivers before decoder threads start so
 * every thread inherits the Landlock domain. Blocks $HOME, /tmp, /var, etc. even for reads.
 * Gracefully no-ops only when the kernel itself lacks Landlock support (ENOSYS/EOPNOTSUPP). */
static int confine_chip_landlock(void) {
    if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L)) return -1;
    int abi = (int)syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
    if (abi < 0) return (errno == ENOSYS || errno == EOPNOTSUPP) ? 0 : -1;
    if (abi < 1) return 0;

    /* Omit LANDLOCK_ACCESS_FS_IOCTL_DEV so DRM ioctls on /dev/dri/renderD* stay allowed on ABI >= 5. */
    struct chip_landlock_ruleset_attr attr = {
        .handled_access_fs =
            LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_WRITE_FILE |
            LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR |
            LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE |
            LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_DIR |
            LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK |
            LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK |
            LANDLOCK_ACCESS_FS_MAKE_SYM,
        .handled_access_net = 0,
        .scoped = 0,
    };
    size_t attr_size = sizeof(uint64_t);
    if (abi >= 2) attr.handled_access_fs |= LANDLOCK_ACCESS_FS_REFER;
    if (abi >= 3) attr.handled_access_fs |= LANDLOCK_ACCESS_FS_TRUNCATE;
    if (abi >= 4) {
        attr.handled_access_net = LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP;
        attr_size = 2 * sizeof(uint64_t);
    }
    if (abi >= 6) {
        attr.scoped = LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL;
        attr_size = 3 * sizeof(uint64_t);
    }

    int ruleset = (int)syscall(SYS_landlock_create_ruleset, &attr, attr_size, 0);
    if (ruleset < 0) return (errno == ENOSYS || errno == EOPNOTSUPP) ? 0 : -1;

    static const char *const ro_paths[] = {
        "/usr", "/lib", "/lib64", "/etc", "/sys", "/dev/dri",
        "/proc/self", "/run/opengl-driver", "/nix/store",
        "/dev/null", "/proc/cpuinfo", "/proc/meminfo", "/proc/stat",
    };
    for (size_t i = 0; i < sizeof ro_paths / sizeof ro_paths[0]; ++i) {
        if (chip_landlock_allow_ro(ruleset, ro_paths[i]) < 0) {
            close(ruleset);
            return -1;
        }
    }
    int rc = (int)syscall(SYS_landlock_restrict_self, ruleset, 0);
    close(ruleset);
    return rc == 0 ? 0 : -1;
}

/* A driver may do anything but what is listed here. */
static int confine_chip(void) {
    const struct sock_filter rules[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, CHIP_AUDIT_ARCH, 1, 0), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        /* The other numbers for the same calls. */
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), CHIP_DENY,
        CHIP_NO(execve), CHIP_NO(execveat), CHIP_NO(ptrace), CHIP_NO(process_vm_readv), CHIP_NO(process_vm_writev), CHIP_NO(pidfd_getfd),
        CHIP_NO(socket), CHIP_NO(connect), CHIP_NO(bind), CHIP_NO(listen), CHIP_NO(accept), CHIP_NO(accept4), CHIP_NO(sendmsg), CHIP_NO(sendmmsg),
        /* These do what is forbidden here without asking. */
        CHIP_NO(io_uring_setup), CHIP_NO(io_uring_enter), CHIP_NO(io_uring_register),
        CHIP_NO(openat2), CHIP_NO(open_by_handle_at), CHIP_NO(truncate), CHIP_NO(renameat), CHIP_NO(renameat2),
        CHIP_NO(unlinkat), CHIP_NO(mkdirat), CHIP_NO(mknodat), CHIP_NO(linkat), CHIP_NO(symlinkat),
        CHIP_NO(fchmod), CHIP_NO(fchmodat), CHIP_NO(fchown), CHIP_NO(fchownat),
        CHIP_NO(setxattr), CHIP_NO(lsetxattr), CHIP_NO(fsetxattr), CHIP_NO(removexattr), CHIP_NO(lremovexattr), CHIP_NO(fremovexattr), CHIP_NO(utimensat),
        CHIP_NO(fchmodat2), CHIP_NO(setxattrat), CHIP_NO(removexattrat), CHIP_NO(file_setattr),
        /* Legacy syscalls present on x86_64 but omitted on aarch64. */
#ifdef SYS_creat
        CHIP_NO(creat),
#endif
#ifdef SYS_rename
        CHIP_NO(rename),
#endif
#ifdef SYS_unlink
        CHIP_NO(unlink),
#endif
#ifdef SYS_rmdir
        CHIP_NO(rmdir),
#endif
#ifdef SYS_mkdir
        CHIP_NO(mkdir),
#endif
#ifdef SYS_mknod
        CHIP_NO(mknod),
#endif
#ifdef SYS_link
        CHIP_NO(link),
#endif
#ifdef SYS_symlink
        CHIP_NO(symlink),
#endif
#ifdef SYS_chmod
        CHIP_NO(chmod),
#endif
#ifdef SYS_chown
        CHIP_NO(chown),
#endif
#ifdef SYS_lchown
        CHIP_NO(lchown),
#endif
#ifdef SYS_utime
        CHIP_NO(utime),
#endif
#ifdef SYS_utimes
        CHIP_NO(utimes),
#endif
#ifdef SYS_futimesat
        CHIP_NO(futimesat),
#endif
        /* Other programs of the same person. */
        CHIP_NO(kill), CHIP_NO(tkill), CHIP_NO(rt_sigqueueinfo), CHIP_NO(rt_tgsigqueueinfo), CHIP_NO(pidfd_open), CHIP_NO(pidfd_send_signal),
        CHIP_NO(mount), CHIP_NO(umount2), CHIP_NO(unshare), CHIP_NO(setns), CHIP_NO(chroot), CHIP_NO(pivot_root), CHIP_NO(bpf), CHIP_NO(perf_event_open),
        CHIP_NO(userfaultfd), CHIP_NO(keyctl), CHIP_NO(add_key), CHIP_NO(request_key),
        CHIP_NO(setpriority), CHIP_NO(sched_setaffinity), CHIP_NO(sched_setattr), CHIP_NO(sched_setparam), CHIP_NO(sched_setscheduler), CHIP_NO(ioprio_set),
        /* The C library asks for its own limits this way, with 0 as the process. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prlimit64, 0, 4), BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW), CHIP_DENY,
        /* abort() signals its own process this way. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_tgkill, 0, 4), BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (unsigned)getpid(), 0, 1), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW), CHIP_DENY,
        CHIP_READS(openat, 2),
#ifdef SYS_open
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        CHIP_READS(open, 1),
#endif
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = { sizeof rules / sizeof rules[0], (struct sock_filter *)rules };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L)) return -1;
    return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) == 0 ? 0 : -1;
}
#endif
