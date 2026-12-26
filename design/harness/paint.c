#include <xcb/xcb.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>
int main(){xcb_connection_t*c=xcb_connect(0,0);xcb_screen_t*s=xcb_setup_roots_iterator(xcb_get_setup(c)).data;xcb_window_t w=xcb_generate_id(c);uint32_t v[]={s->black_pixel};xcb_create_window(c,0,w,s->root,0,0,1280,720,0,1,s->root_visual,XCB_CW_BACK_PIXEL,v);xcb_map_window(c,w);xcb_gcontext_t g=xcb_generate_id(c);xcb_create_gc(c,g,w,0,0);xcb_flush(c);sleep(2);
for(int i=0;i<60;i++){uint32_t f=i&1?0:0xffffff;xcb_change_gc(c,g,XCB_GC_FOREGROUND,&f);xcb_rectangle_t r={0,0,1280,720};xcb_poly_fill_rectangle(c,w,g,1,&r);xcb_flush(c);struct timespec t;clock_gettime(CLOCK_REALTIME,&t);printf("%.3f\n",t.tv_sec*1e3+t.tv_nsec/1e6);fflush(stdout);usleep(203000+i*700);}}
