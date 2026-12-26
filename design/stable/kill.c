#define _GNU_SOURCE
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <sys/mman.h>
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
static int fd[2];static volatile pid_t*kid;
static void busy(void){prctl(PR_SET_PDEATHSIG,9);close(fd[0]);write(fd[1],"r",1);for(;;);}
static void*starter(void*a){pid_t p=fork();if(!p)busy();close(fd[1]);*kid=p;usleep(100000);return 0;}
int main(void){kid=mmap(0,4096,3,MAP_SHARED|MAP_ANONYMOUS,-1,0);char c;setvbuf(stdout,0,_IONBF,0);
 /* 1: whole parent killed */ pipe(fd);pid_t app=fork();if(!app){starter(0);for(;;)pause();}
 close(fd[1]);read(fd[0],&c,1);usleep(50000);double a=now();kill(app,9);read(fd[0],&c,1);printf("app killed, busy helper gone after %.2f ms\n",now()-a);waitpid(app,0,0);close(fd[0]);
 /* 2: only the thread that started it ends */ pipe(fd);app=fork();if(!app){pthread_t t;pthread_create(&t,0,starter,0);pthread_join(t,0);for(;;)pause();}
 close(fd[1]);read(fd[0],&c,1);a=now();int n;struct{int f;short e,r;}q={fd[0],1,0};if(poll(&q,1,3000)==0){puts("still alive after 3 s");kill(app,9);return 0;}n=read(fd[0],&c,1);printf("starter thread ended, app alive: helper gone=%s after %.1f ms\n",n==0?"yes":"no",now()-a);kill(app,9);}
