// helper: receives memfd over socket, dlopens libav, sandboxes, answers pings / fills frames / crashes on demand
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <linux/audit.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <netinet/in.h>
static int fdget(int s,char*c){char b[CMSG_SPACE(4)];struct iovec v={c,1};struct msghdr m={.msg_iov=&v,.msg_iovlen=1,.msg_control=b,.msg_controllen=sizeof b};if(recvmsg(s,&m,0)<=0)return -1;struct cmsghdr*h=CMSG_FIRSTHDR(&m);return h?*(int*)CMSG_DATA(h):-1;}
int main(int argc,char**argv){
  int s=3;char c;
  prctl(PR_SET_PDEATHSIG,9);prctl(PR_SET_DUMPABLE,0);
  int lib=argc>1&&atoi(argv[1]);
  if(lib){const char*n[]={"libavutil.so.58","libavcodec.so.60","libavformat.so.60"};for(int i=0;i<3;i++)if(!dlopen(n[i],RTLD_NOW|RTLD_GLOBAL)){puts(dlerror());return 2;}
    void*(*f)(int)=(void*(*)(int))dlsym(RTLD_DEFAULT,"avcodec_find_decoder");if(!f(27))return 3;}
  int m=fdget(s,&c);size_t len=64<<20;unsigned char*p=mmap(0,len,PROT_READ|PROT_WRITE,MAP_SHARED,m,0);if(p==MAP_FAILED)return 4;
  struct rlimit r={(rlim_t)4<<30,(rlim_t)4<<30};setrlimit(RLIMIT_AS,&r);struct rlimit z={0,0};setrlimit(RLIMIT_CORE,&z);
  prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0);
  int abi=syscall(SYS_landlock_create_ruleset,0,0,LANDLOCK_CREATE_RULESET_VERSION);
  struct landlock_ruleset_attr a={.handled_access_fs=(1<<13)-1};int rs=syscall(SYS_landlock_create_ruleset,&a,sizeof a,0);int ll=rs>=0?syscall(SYS_landlock_restrict_self,rs,0):-1;
  struct sock_filter f[]={BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,nr)),
#define NO(n) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,n,0,1),BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ERRNO|EPERM)
   NO(SYS_socket),NO(SYS_connect),NO(SYS_execve),NO(SYS_execveat),NO(SYS_ptrace),NO(SYS_process_vm_readv),NO(SYS_kill),NO(SYS_openat),NO(SYS_open),
   BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ALLOW)};
  struct sock_fprog fp={sizeof f/sizeof*f,f};int sc=prctl(PR_SET_SECCOMP,SECCOMP_MODE_FILTER,&fp);
  char out[200];int k=socket(AF_INET,SOCK_STREAM,0);int ke=errno;int o=open("/etc/passwd",O_RDONLY);
  long rss=0;(void)rss;
  snprintf(out,sizeof out,"R landlock_abi=%d ll=%d seccomp=%d socket=%d(%s) open=%d",abi,ll,sc,k,strerror(ke),o);send(s,out,200,0);
  while(recv(s,&c,1,0)==1){
    if(c=='p')send(s,"p",1,0);
    else if(c=='f'){size_t n=1920*1080*3/2;memset(p,++c,n);send(s,"f",1,0);}
    else if(c=='s')raise(11),*(volatile int*)0=1;
    else if(c=='m'){void*q=malloc((size_t)8<<30);send(s,q?"M":"0",1,0);}
    else if(c=='h')for(;;);
  }
  return 0;}
