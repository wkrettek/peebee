// Proofs of what the kernel really does with the plan's joint. gcc -O1 os.c -o os && ./os
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <poll.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <sys/prctl.h>
#include <sys/uio.h>
#include <sys/syscall.h>
#include <linux/landlock.h>
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif
static void pr(const char*w,int ok){printf("   %-66s %s\n",w,ok?"YES":"no");fflush(stdout);}
static int fill(int fd){char m[128]={0};int n=0;while(send(fd,m,128,MSG_DONTWAIT|MSG_NOSIGNAL)==128)n++;return n;}
int main(void){
 setvbuf(stdout,0,_IONBF,0);int s[2];char m[128]={0};
 puts("1 socket capacity and two blocking senders");
 socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,s);
 printf("   messages of 128 bytes until full, one way: %d\n",fill(s[0]));
 pid_t a=fork();if(!a){for(int i=0;i<100000;i++)send(s[1],m,128,0);_exit(0);}   // helper: sends PICTURE/NEED, reads later
 pid_t b=fork();if(!b){for(int i=0;i<100000;i++)send(s[0],m,128,0);_exit(0);}   // app: sends HAVE/FREE, reads later
 sleep(1);int st;pr("both stuck for good, neither reads",!waitpid(a,&st,WNOHANG)&&!waitpid(b,&st,WNOHANG));
 kill(a,9);kill(b,9);waitpid(a,&st,0);waitpid(b,&st,0);close(s[0]);close(s[1]);

 puts("2 app sends to a helper that just died");
 for(int k=0;k<2;k++){socketpair(AF_UNIX,k?SOCK_STREAM:SOCK_SEQPACKET,0,s);close(s[1]);
  a=fork();if(!a){sigset_t e;sigemptyset(&e);sigprocmask(SIG_SETMASK,&e,0);signal(SIGPIPE,SIG_DFL);long n=send(s[0],m,128,0);printf("   %s: send gave %ld (%s)\n",k?"STREAM":"SEQPACKET",n,strerror(errno));_exit(0);}
  waitpid(a,&st,0);pr(k?"control, STREAM: ended by SIGPIPE":"SEQPACKET: ended by SIGPIPE",WIFSIGNALED(st)&&WTERMSIG(st)==SIGPIPE);close(s[0]);}
 puts("3 'the helper has the film's bytes read-only'");
 int f=memfd_create("film",MFD_CLOEXEC|MFD_ALLOW_SEALING);ftruncate(f,4096);
 char*app=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,f,0);strcpy(app,"film");
 fcntl(f,F_ADD_SEALS,F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_SEAL);
 a=fork();if(!a){char*p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,f,0);if(p!=MAP_FAILED)strcpy(p,"EVIL");_exit(0);}
 waitpid(a,&st,0);pr("size-sealed memfd: helper wrote into the app's film",!strcmp(app,"EVIL"));strcpy(app,"film");
 char path[64];sprintf(path,"/proc/self/fd/%d",f);int ro=open(path,O_RDONLY|O_CLOEXEC);
 a=fork();if(!a){close(f);sprintf(path,"/proc/self/fd/%d",ro);int w=open(path,O_RDWR);char*p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,w,0);if(p!=MAP_FAILED)strcpy(p,"EVIL");_exit(0);}
 waitpid(a,&st,0);pr("only a read-only descriptor given: reopened and written",!strcmp(app,"EVIL"));
 int g=memfd_create("film",MFD_CLOEXEC|MFD_ALLOW_SEALING);ftruncate(g,4096);
 app=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,g,0);strcpy(app,"film");
 int rs=fcntl(g,F_ADD_SEALS,F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_FUTURE_WRITE|F_SEAL_SEAL);
 a=fork();if(!a){char*p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,g,0);if(p!=MAP_FAILED)strcpy(p,"EVIL");
  sprintf(path,"/proc/self/fd/%d",g);int w=open(path,O_RDWR);p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,w,0);if(p!=MAP_FAILED)strcpy(p,"EVIL");
  pwrite(g,"EVIL",4,0);_exit(0);}
 waitpid(a,&st,0);pr("with F_SEAL_FUTURE_WRITE: helper could write",strcmp(app,"film")!=0);
 strcpy(app,"next");pr("   and the app still can",rs==0&&!strcmp(app,"next"));

 puts("4 files closed by Landlock + NO_NEW_PRIVS, no seccomp list: what a taken-over helper does to the app");
 // `victim` plays the app: a separate process, same user, parent of the helper as in the real shape
 pid_t v=fork();if(!v){static volatile int secret=1;
  pid_t h=fork();if(!h){prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0);
   struct landlock_ruleset_attr r={.handled_access_fs=LANDLOCK_ACCESS_FS_READ_FILE|LANDLOCK_ACCESS_FS_WRITE_FILE|LANDLOCK_ACCESS_FS_EXECUTE|LANDLOCK_ACCESS_FS_READ_DIR};
   int l=syscall(SYS_landlock_create_ruleset,&r,sizeof r.handled_access_fs,0);int lr=l<0?-1:syscall(SYS_landlock_restrict_self,l,0);
   pr("Landlock in force",lr==0);pr("open(/etc/passwd) still works",open("/etc/passwd",O_RDONLY)>=0);
   int two=2;struct iovec L={&two,4},R={(void*)&secret,4};
   long n=process_vm_writev(getppid(),&L,1,&R,1,0);printf("   process_vm_writev into the app: %ld (%s)\n",n,n<0?strerror(errno):"written");fflush(stdout);
   kill(getppid(),SIGKILL);_exit(0);}
  waitpid(h,&st,0);_exit(0);}
 waitpid(v,&st,0);pr("app ended by the helper's kill()",WIFSIGNALED(st)&&WTERMSIG(st)==SIGKILL);

 puts("5 'end of socket is _exit', but another helper holds the app's end");
 int note[2];pipe(note);
 for(int clo=0;clo<2;clo++){
  v=fork();if(!v){close(note[0]);int s1[2],s2[2];
   socketpair(AF_UNIX,SOCK_SEQPACKET|(clo?SOCK_CLOEXEC:0),0,s1);
   pid_t h1=fork();if(!h1){close(s1[0]);fcntl(note[1],F_SETFD,0);char x[8],y[8];sprintf(x,"%d",s1[1]);sprintf(y,"%d",note[1]);fcntl(s1[1],F_SETFD,0);execl("/proc/self/exe","os","helper",x,y,NULL);_exit(1);}
   close(s1[1]);socketpair(AF_UNIX,SOCK_SEQPACKET|(clo?SOCK_CLOEXEC:0),0,s2);
   pid_t h2=fork();if(!h2){close(s2[0]);char x[8],y[8];sprintf(x,"%d",s2[1]);sprintf(y,"%d",note[1]);fcntl(s2[1],F_SETFD,0);execl("/proc/self/exe","os","helper",x,y,NULL);_exit(1);}
   // h2 has a copy of s1[0] unless it is close-on-exec
   close(s1[0]);usleep(200000);        // app closes film 1 only
   int alive=waitpid(h1,&st,WNOHANG)==0;pr(clo?"close-on-exec: first helper still there after its film closed":"plain descriptors: first helper still there after its film closed",alive);
   kill(h1,9);kill(h2,9);_exit(0);}
  waitpid(v,&st,0);}
 return 0;}
__attribute__((constructor)) static void helper(int c,char**v){if(c>2&&!strcmp(v[1],"helper")){char m[128];while(recv(atoi(v[2]),m,128,0)>0);_exit(0);}}
