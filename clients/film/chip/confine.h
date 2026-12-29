/* Landlock + seccomp confinement shared by the VA-API decoder helper and --check-chip.
 *
 * confine_chip_landlock() runs while the process is single-threaded, BEFORE dlopen(libva) and
 * vaInitialize(), so any thread spawned during driver initialization (such as Mesa's cs_queue)
 * inherits the Landlock domain on every Linux kernel with Landlock (ABI >= 1).
 *
 * confine_chip() installs the seccomp-bpf filter with SECCOMP_FILTER_FLAG_TSYNC after driver
 * initialization, blocking writes, exec, networking, and IPC across every thread. */
#ifndef PEEBEE_FILM_CHIP_CONFINE_H
#define PEEBEE_FILM_CHIP_CONFINE_H
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__) && !defined(__ILP32__)
#define CHIP_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define CHIP_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error "The chip sandbox needs an audited native syscall ABI"
#endif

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

static int chip_landlock_allow(int ruleset, const char *path, int writable) {
    if (!path || !*path) return 0;
    int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat st;
    if (fstat(fd, &st) < 0) { close(fd); return 0; }
    uint64_t access = LANDLOCK_ACCESS_FS_READ_FILE;
    if (S_ISDIR(st.st_mode)) access |= LANDLOCK_ACCESS_FS_READ_DIR;
    if (writable) access |= LANDLOCK_ACCESS_FS_WRITE_FILE;
    struct landlock_path_beneath_attr rule = {
        .allowed_access = access,
        .parent_fd = fd,
    };
    int rc = syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0);
    close(fd);
    return rc == 0 ? 0 : -1;
}

static int chip_landlock_allow_list(int ruleset, const char *list, int writable) {
    if (!list || !*list) return 0;
    char buf[4096];
    const char *p = list;
    while (*p) {
        const char *colon = strchr(p, ':');
        size_t len = colon ? (size_t)(colon - p) : strlen(p);
        if (len > 0 && len < sizeof buf) {
            memcpy(buf, p, len);
            buf[len] = '\0';
            if (chip_landlock_allow(ruleset, buf, writable) < 0) return -1;
        }
        if (!colon) break;
        p = colon + 1;
    }
    return 0;
}

/* Restricts the filesystem and IPC surface for VA-API drivers while single-threaded so every
 * thread (including threads created inside vaInitialize) inherits the Landlock domain. Blocks
 * $HOME, /tmp, /var, etc. even for reads. Allows read-write on /dev/dri and /dev/null for
 * render-node init; confine_chip() then blocks any subsequent write opens via seccomp.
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
        "/usr", "/lib", "/lib64", "/etc", "/sys",
        "/proc/self", "/run/opengl-driver", "/nix/store",
        "/opt/amdgpu", "/gnu/store",
        "/proc/cpuinfo", "/proc/meminfo", "/proc/stat",
    };
    for (size_t i = 0; i < sizeof ro_paths / sizeof ro_paths[0]; ++i) {
        if (chip_landlock_allow(ruleset, ro_paths[i], 0) < 0) {
            close(ruleset);
            return -1;
        }
    }
    static const char *const rw_paths[] = {
        "/dev/dri", "/dev/null",
    };
    for (size_t i = 0; i < sizeof rw_paths / sizeof rw_paths[0]; ++i) {
        if (chip_landlock_allow(ruleset, rw_paths[i], 1) < 0) {
            close(ruleset);
            return -1;
        }
    }
    /* Custom driver paths and test-only false-driver paths. In production the GUI spawns the
     * decoder with an empty environment (joint.c), so all getenv() calls below return NULL. */
    if (chip_landlock_allow_list(ruleset, getenv("LIBVA_DRIVERS_PATH"), 0) < 0 ||
        chip_landlock_allow(ruleset, getenv("FALSE_RAW"), 0) < 0 ||
        chip_landlock_allow(ruleset, getenv("FALSE_KNOWN"), 1) < 0 ||
        chip_landlock_allow(ruleset, getenv("FALSE_USED"), 1) < 0) {
        close(ruleset);
        return -1;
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
