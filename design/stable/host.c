#define _GNU_SOURCE
#include <signal.h>
#include <spawn.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
extern char**environ;
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
static int cmp(const void*a,const void*b){double x=*(double*)a,y=*(double*)b;return x<y?-1:x>y;}
static void rep(const char*n,double*d,int k){qsort(d,k,8,cmp);printf("%-34s middle %.3f  1in20 %.3f  max %.3f ms (n=%d)\n",n,d[k/2],d[k*95/100],d[k-1],k);}
static pid_t go(int m,const char*lib,int*sock,char*first,double*t){int sv[2];socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,sv);double a=now();posix_spawn_file_actions_t f;posix_spawn_file_actions_init(&f);posix_spawn_file_actions_adddup2(&f,sv[1],3);char*av[]={"./helper",(char*)lib,0};pid_t p;posix_spawn(&p,"./helper",&f,0,av,environ);close(sv[1]);
 char c='m';char b[CMSG_SPACE(4)]={0};struct iovec v={&c,1};struct msghdr h={.msg_iov=&v,.msg_iovlen=1,.msg_control=b,.msg_controllen=sizeof b};struct cmsghdr*q=CMSG_FIRSTHDR(&h);q->cmsg_level=SOL_SOCKET;q->cmsg_type=SCM_RIGHTS;q->cmsg_len=CMSG_LEN(4);*(int*)CMSG_DATA(q)=m;sendmsg(sv[0],&h,0);recv(sv[0],first,200,0);*t=now()-a;*sock=sv[0];return p;}
int main(void){int m=memfd_create("ring",MFD_CLOEXEC|MFD_ALLOW_SEALING);ftruncate(m,64<<20);fcntl(m,F_ADD_SEALS,F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_SEAL);unsigned char*p=mmap(0,64<<20,PROT_READ,MAP_SHARED,m,0);
 char s1[200],c;int s,st;double d[2000];
 for(int l=0;l<2;l++){for(int i=0;i<40;i++){pid_t k=go(m,l?"1":"0",&s,s1,&d[i]);close(s);waitpid(k,&st,0);}rep(l?"start, libav loaded, sandboxed":"start, no libav, sandboxed",d,40);}
 pid_t k=go(m,"1",&s,s1,&d[0]);puts(s1);
 char path[64],line[200];snprintf(path,64,"/proc/%d/smaps_rollup",k);FILE*f=fopen(path,"r");if(f){while(fgets(line,200,f))if(!strncmp(line,"Rss",3)||!strncmp(line,"Pss:",4)||!strncmp(line,"Private_Dirty",13))fputs(line,stdout);fclose(f);}else puts("smaps unreadable (not dumpable)");
 for(int i=0;i<2000;i++){double a=now();send(s,"p",1,0);recv(s,&c,1,0);d[i]=now()-a;}rep("round trip, no picture",d,2000);
 for(int i=0;i<200;i++){double a=now();send(s,"f",1,0);recv(s,&c,1,0);d[i]=now()-a;}rep("helper fills 1080p 4:2:0 + signal",d,200);
 unsigned char*z=malloc(3110400);for(int i=0;i<200;i++){double a=now();memcpy(z,p,3110400);d[i]=now()-a;}rep("copy 1080p 4:2:0 out of the ring",d,200);
 send(s,"m",1,0);recv(s,&c,1,0);printf("8 GB malloc under 4 GB limit: %s\n",c=='0'?"refused":"given");
 for(int i=0;i<40;i++){double a=now();send(s,"s",1,0);struct pollfd q={s,POLLIN,0};poll(&q,1,1000);int n=recv(s,&c,1,0);double b=now()-a;close(s);waitpid(k,&st,0);if(i==0)printf("crash seen as eof=%d signal=%d after %.3f ms\n",n,WTERMSIG(st),b);double t;k=go(m,"1",&s,s1,&t);d[i]=now()-a;}rep("crash to next helper ready",d,40);
 send(s,"h",1,0);usleep(20000);double a=now();kill(k,9);waitpid(k,&st,0);printf("hung helper killed and reaped in %.3f ms\n",now()-a);}
