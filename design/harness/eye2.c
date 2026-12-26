// eye TRIALS: presses a key by XTEST, sees the change by XDamage + MIT-SHM. painter = child, answers a press after a known delay.
#include <xcb/xcb.h>
#include <xcb/damage.h>
#include <xcb/shm.h>
#include <xcb/xtest.h>
#include <sys/shm.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static double ms(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
static volatile double*sh; // painter's own times: [0] press seen [1] put flushed
static void painter(void){xcb_connection_t*c=xcb_connect(0,0);xcb_screen_t*s=xcb_setup_roots_iterator(xcb_get_setup(c)).data;xcb_window_t w=xcb_generate_id(c);
 uint32_t v[]={s->black_pixel,XCB_EVENT_MASK_KEY_PRESS};xcb_create_window(c,0,w,s->root,0,0,1280,720,0,1,s->root_visual,XCB_CW_BACK_PIXEL|XCB_CW_EVENT_MASK,v);xcb_map_window(c,w);xcb_flush(c);usleep(200000);xcb_set_input_focus(c,1,w,0);
 int id=shmget(IPC_PRIVATE,1280*720*4,0600);unsigned*p=shmat(id,0,0);xcb_shm_seg_t g=xcb_generate_id(c);xcb_shm_attach(c,g,id,0);xcb_gcontext_t gc=xcb_generate_id(c);xcb_create_gc(c,gc,w,0,0);xcb_flush(c);
 unsigned k=0;for(;;){xcb_generic_event_t*e=xcb_wait_for_event(c);if(!e)exit(0);if((e->response_type&127)==XCB_KEY_PRESS){sh[0]=ms();k++;for(int i=0;i<1280*720;i++)p[i]=k&1?0xffffff:0;xcb_shm_put_image(c,w,gc,1280,720,0,0,1280,720,0,0,s->root_depth,2,0,g,0);xcb_flush(c);sh[1]=ms();}free(e);}}
static int cmp(const void*a,const void*b){double x=*(double*)a-*(double*)b;return(x>0)-(x<0);}
int main(int n,char**a){if(n>2){xcb_connection_t*c=xcb_connect(0,0);xcb_screen_t*s=xcb_setup_roots_iterator(xcb_get_setup(c)).data;const xcb_query_extension_reply_t*q=xcb_get_extension_data(c,&xcb_damage_id);free(xcb_damage_query_version_reply(c,xcb_damage_query_version(c,1,1),0));xcb_damage_damage_t d=xcb_generate_id(c);xcb_damage_create(c,d,s->root,XCB_DAMAGE_REPORT_LEVEL_NON_EMPTY);xcb_flush(c);double e0=ms()+atof(a[2])*1000;int k=0;while(ms()<e0){xcb_generic_event_t*e=xcb_poll_for_event(c);if(!e){usleep(500);continue;}if(e->response_type==q->first_event+XCB_DAMAGE_NOTIFY){k++;xcb_damage_subtract(c,d,0,0);xcb_flush(c);}free(e);}printf("damage events: %d\n",k);return 0;}int N=n>1?atoi(a[1]):50;sh=mmap(0,4096,3,MAP_SHARED|MAP_ANONYMOUS,-1,0);pid_t kid=fork();if(!kid)painter();usleep(500000);
 xcb_connection_t*c=xcb_connect(0,0);xcb_screen_t*s=xcb_setup_roots_iterator(xcb_get_setup(c)).data;
 const xcb_query_extension_reply_t*q=xcb_get_extension_data(c,&xcb_damage_id);if(!q->present){puts("no DAMAGE");return 1;}free(xcb_damage_query_version_reply(c,xcb_damage_query_version(c,1,1),0));
 xcb_damage_damage_t d=xcb_generate_id(c);xcb_damage_create(c,d,s->root,XCB_DAMAGE_REPORT_LEVEL_NON_EMPTY);
 int id=shmget(IPC_PRIVATE,1280*4,0600);unsigned*p=shmat(id,0,0);xcb_shm_seg_t g=xcb_generate_id(c);xcb_shm_attach(c,g,id,0);xcb_flush(c);
 double A[1000],B[1000],R[1000];unsigned last=0;for(int i=0;i<N;i++){usleep(60000);xcb_generic_event_t*e;while((e=xcb_poll_for_event(c)))free(e);xcb_damage_subtract(c,d,0,0);
  double t=ms();xcb_test_fake_input(c,XCB_KEY_PRESS,38,0,0,0,0,0);xcb_test_fake_input(c,XCB_KEY_RELEASE,38,0,0,0,0,0);xcb_flush(c);
  for(;;){e=xcb_wait_for_event(c);int dm=e->response_type==q->first_event+XCB_DAMAGE_NOTIFY;free(e);if(!dm)continue;xcb_damage_subtract(c,d,0,0);double r0=ms();free(xcb_shm_get_image_reply(c,xcb_shm_get_image(c,s->root,0,300,1280,1,~0,2,g,0),0));double r=ms();unsigned px=p[640]&0xffffff;if(px!=last){last=px;A[i]=r-t;B[i]=r-sh[1];R[i]=r-r0;break;}}}
 qsort(A,N,8,cmp);qsort(B,N,8,cmp);qsort(R,N,8,cmp);printf("press to seen: middle %.2f p95 %.2f ms; painter's flush to seen: middle %.2f p95 %.2f; reading one line: %.3f\n",A[N/2],A[N*95/100],B[N/2],B[N*95/100],R[N/2]);kill(kid,9);wait(0);}
