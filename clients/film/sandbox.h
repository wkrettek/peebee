#ifndef PEEBEE_FILM_SANDBOX_H
#define PEEBEE_FILM_SANDBOX_H
#include "film.h"
#include <errno.h>
#ifdef __APPLE__
#include <sandbox.h>
// NOTE: App Sandbox cannot further restrict a running decoder after it maps the shared buffers.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static int confine_film(void) {
    return sandbox_init("(version 1)(deny default)(allow sysctl-read)", 0, NULL);
}
#pragma clang diagnostic pop
#else
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/sched.h>
#include <linux/seccomp.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__) && !defined(__ILP32__)
#define FILM_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define FILM_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error "The film sandbox needs an audited native syscall ABI"
#endif

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define IS(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define HAS(mask, yes, no) BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, mask, yes, no)
#define RETURN(action) BPF_STMT(BPF_RET | BPF_K, action)
#define PERMIT RETURN(SECCOMP_RET_ALLOW)
#define DENY RETURN(SECCOMP_RET_ERRNO | EPERM)
#define SYSCALL(name) IS(SYS_##name, 0, 1), PERMIT
#define SOCKET_IO(name) IS(SYS_##name, 0, 4), \
    LOAD(args[0]), IS(FILM_SOCKET_FD, 0, 1), PERMIT, DENY
/* pthread_create in glibc. These flags share the process and its sandbox.
 * Check the entire flags word, including any signal or namespace bits. */
#define THREAD_FLAGS (CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD | \
                      CLONE_SYSVSEM | CLONE_SETTLS | CLONE_PARENT_SETTID | CLONE_CHILD_CLEARTID)

/* Called after the shared mappings and worker exist. Decoder threads
 * started later inherit the same filter. */
static int confine_film(void) {
    static const struct sock_filter rules[] = {
        LOAD(arch), IS(FILM_AUDIT_ARCH, 1, 0), RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        SOCKET_IO(sendto),
        SOCKET_IO(recvfrom),
        IS(SYS_clone, 0, 6),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0]) + 4), IS(0, 0, 3),
        LOAD(args[0]), IS(THREAD_FLAGS, 0, 1), PERMIT, DENY,
        // Make glibc use the register-based clone with inspectable flags.
#ifdef SYS_clone3
        IS(SYS_clone3, 0, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS),
#endif
        // libc registers the new thread's restartable sequences on startup.
        SYSCALL(rseq),
        IS(SYS_mmap, 0, 6),
        LOAD(args[3]), HAS(MAP_ANONYMOUS, 0, 3),
        LOAD(args[2]), HAS(PROT_EXEC, 1, 0), PERMIT, DENY,
        IS(SYS_mprotect, 0, 4),
        LOAD(args[2]), HAS(PROT_EXEC, 1, 0), PERMIT, DENY,
        SYSCALL(brk),
        SYSCALL(mremap),
        SYSCALL(munmap),
        SYSCALL(madvise),
        SYSCALL(futex),
        SYSCALL(clock_gettime),
        SYSCALL(sched_yield),
        SYSCALL(getrandom),
        SYSCALL(restart_syscall),
        SYSCALL(rt_sigreturn),
        SYSCALL(exit),
        SYSCALL(exit_group),
        DENY
    };
    struct sock_fprog program = {
        .len = sizeof rules / sizeof rules[0],
        .filter = (struct sock_filter *)rules
    };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L)) return -1;
    // TSYNC can also return a positive thread ID on failure.
    return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) == 0 ? 0 : -1;
}
#undef LOAD
#undef IS
#undef HAS
#undef RETURN
#undef PERMIT
#undef DENY
#undef SYSCALL
#undef SOCKET_IO
#undef THREAD_FLAGS
#undef FILM_AUDIT_ARCH
#endif
#endif
