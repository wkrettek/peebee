#include "linux/ui_linux.h"
#include <xcb/xcb.h>
#include <xcb/shm.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
extern double B_acquire,B_submit,B_present; uint64_t bench_yuv(uint64_t,const uint8_t*const[3],uint32_t,uint32_t);
static double ms(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
void bench_copy_set(const uint8_t*); static void conv(const uint8_t*restrict y,const uint8_t*restrict u,const uint8_t*restrict v,uint8_t*restrict o,int w,int h);
static void nap(double m){ if(m<=0)return; struct timespec t={0,(long)(m*1e6)}; nanosleep(&t,0);}
static int cmp(const void*a,const void*b){double d=*(double*)a-*(double*)b;return d<0?-1:d>0;}
static void row(const char*n,double*v,int c){ qsort(v,c,8,cmp); printf(" %s %.1f/%.1f",n,v[c/2],v[c*19/20]); }
#define N 60
int main(int ac,char**av){ const char*kind=av[1]; uint32_t W=1920,H=1080; double gap=ac>2?atof(av[2]):250;
  xcb_connection_t*x=xcb_connect(0,0); xcb_screen_t*sc=xcb_setup_roots_iterator(xcb_get_setup(x)).data;
  uint8_t*rgba=malloc(W*H*4),*y=malloc(W*H),*u=malloc(W*H/4),*v=malloc(W*H/4); const uint8_t*p[3]={y,u,v}; memset(u,128,W*H/4); memset(v,128,W*H/4);
  static double up[N],pr[N],aq[N],su[N],ps[N],vis[N],shot[N]; uint64_t host=0,img=0; int shm=!strcmp(kind,"shm"); xcb_window_t w=0; xcb_gcontext_t gc=0; xcb_shm_seg_t seg=0; uint8_t*sm=0;
  if(shm){ w=xcb_generate_id(x); xcb_create_window(x,24,w,sc->root,0,0,W,H,0,1,sc->root_visual,0,0); gc=xcb_generate_id(x); xcb_create_gc(x,gc,w,0,0); xcb_map_window(x,w); xcb_flush(x); int id=shmget(IPC_PRIVATE,W*H*4,IPC_CREAT|0600); sm=shmat(id,0,0); seg=xcb_generate_id(x); xcb_shm_attach(x,seg,id,1); xcb_flush(x); nap(300); shmctl(id,IPC_RMID,0);}
  else { host=blood_linux_open(W,H,(const uint8_t*)"b",1); if(!host)return 1; }
  HostEvent ev[16]; int miss=0;
  for(int i=-10;i<N;i++){ int c=(i&1)?200:60; for(uint32_t k=0;k<W*H;k++)((uint32_t*)rgba)[k]=0xff000000u|c*0x10101u; memset(y,16+c*219/255,W*H);
    double t0=ms(),t1,t2;
    if(shm){ conv(y,u,v,sm,W,H); t1=ms(); xcb_shm_put_image(x,w,gc,W,H,0,0,W,H,0,0,24,XCB_IMAGE_FORMAT_Z_PIXMAP,0,seg,0); xcb_flush(x); t2=ms(); }
    else if(!strcmp(kind,"copy")){ conv(y,u,v,rgba,W,H); bench_copy_set(rgba); t1=ms(); QuadInst q; memset(&q,0,sizeof q); q.rect=(blood_f32x4){0,900,W,180}; q.fill=(blood_f16x4){0,0,0,.6}; int nq=getenv("BAR")?1:0; blood_linux_present(host,&q,nq,0,0,0,0,0,0,0,0,0,0,0,0); t2=ms(); }
    else if(!strcmp(kind,"yuv")){ bench_yuv(host,p,W,H); t1=ms(); blood_linux_present(host,0,0,0,0,0,0,0,0,0,0,0,0,0,0); t2=ms(); }
    else { img=blood_linux_image(host,img,rgba,W*H*4,W,H); t1=ms(); ImageInst m; memset(&m,0,sizeof m); m.rect=(blood_f32x4){0,0,W,H}; m.clip=(blood_f32x4){0,0,W,H}; m.uv=(blood_f32x4){0,0,1,1}; m.tint=(blood_f16x4){1,1,1,1}; m.image=(uint32_t)img; QuadInst q[2]; memset(q,0,sizeof q); q[0].rect=(blood_f32x4){0,0,W,H}; q[0].fill=(blood_f16x4){0,0,0,1}; q[1].rect=(blood_f32x4){0,900,W,180}; q[1].fill=(blood_f16x4){0,0,0,.6}; q[1].flags=4; if(getenv("TWICE")){ blood_linux_present(host,q,2,0,0,0,0,0,0,&m,1,0,0,0,0);} blood_linux_present(host,q,getenv("BAR")?2:0,0,0,0,0,0,0,&m,1,0,0,0,0); t2=ms(); }
    int ok=0; double t3; do { xcb_get_image_reply_t*r=xcb_get_image_reply(x,xcb_get_image(x,XCB_IMAGE_FORMAT_Z_PIXMAP,sc->root,900,500,1,1,~0u),0); int g=r?xcb_get_image_data(r)[1]:-1; free(r); ok=abs(g-c)<6; t3=ms(); if(!ok)nap(0.2);} while(!ok&&t3-t0<400);
    if(!ok){ if(!miss++){ xcb_get_image_reply_t*r=xcb_get_image_reply(x,xcb_get_image(x,XCB_IMAGE_FORMAT_Z_PIXMAP,sc->root,900,500,1,1,~0u),0); uint8_t*d=xcb_get_image_data(r); fprintf(stderr,"want %d got %d %d %d img %lu\n",c,d[0],d[1],d[2],img);} }
    if(i>=0){ up[i]=t1-t0;pr[i]=t2-t1;aq[i]=B_acquire;su[i]=B_submit;ps[i]=B_present;vis[i]=t3-t0; xcb_get_image_reply_t*r=xcb_get_image_reply(x,xcb_get_image(x,XCB_IMAGE_FORMAT_Z_PIXMAP,sc->root,0,0,W,H,~0u),0); free(r); shot[i]=ms()-t3; }
    if(host) blood_linux_poll(host,0,ev,16); double left=gap-(ms()-t0); nap(left);
  }
  printf("%-5s %-9s lat%s gap%.0f miss%d |",kind,getenv("MODE")?getenv("MODE"):"fifo",getenv("LAT")?getenv("LAT"):"-",gap,miss); row("upload",up,N);row("present()",pr,N);row("[acquire",aq,N);row("submit",su,N);row("wsi",ps,N);printf("]");row("SEEN",vis,N);row("| getimage",shot,N);puts(""); fflush(stdout); if(host)blood_linux_close(host); return 0; }

static inline uint8_t cl(int a){ return a<0?0:a>255?255:a; }
static void conv(const uint8_t*restrict y,const uint8_t*restrict u,const uint8_t*restrict v,uint8_t*restrict o,int w,int h){
  static int16_t uu[4096],vv[4096]; for(int r=0;r<h;r++){ const uint8_t*yy=y+r*w,*up=u+(r/2)*(w/2),*vp=v+(r/2)*(w/2); uint8_t*d=o+r*w*4;
   for(int i=0;i<w/2;i++){ uu[2*i]=uu[2*i+1]=up[i]-128; vv[2*i]=vv[2*i+1]=vp[i]-128; }
   for(int i=0;i<w;i++){ int Y=(yy[i]-16)*298+128; d[4*i]=cl((Y+541*uu[i])>>8); d[4*i+1]=cl((Y-55*uu[i]-136*vv[i])>>8); d[4*i+2]=cl((Y+459*vv[i])>>8); d[4*i+3]=255; } } }
