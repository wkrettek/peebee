// Measured trial of the player's core. Films in memory, 256 KB blocks, no packet queues, one decoder kept open.
#define _GNU_SOURCE
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/imgutils.h>
#include <libavutil/pixdesc.h>
#include <pthread.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#define BLK (256*1024)
#define DIE(...) do{fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);exit(2);}while(0)
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}

// options
static struct { int threads,slice,skip,lf,fast,first,drain,hint,need,io,naive; } O={.threads=1,.io=32};
// ---- store: the film in shared 256 KB blocks
typedef struct { int64_t size,pos; uint8_t *mem; int nblk; uint32_t *seen,gen; } Store;
static Store S; static int sock=-1; static int64_t bytes_read; static int needs;
typedef struct { uint32_t kind,ver; uint64_t run; int64_t a,b; int32_t slot,w,h,fmt; int64_t off[3]; int32_t ls[3]; char pad[128-84-4]; } Msg;
_Static_assert(sizeof(Msg)==128,"msg");
static void store_load(const char*f){
  int fd=open(f,O_RDONLY); if(fd<0)DIE("open %s",f); S.size=lseek(fd,0,SEEK_END); S.nblk=(S.size+BLK-1)/BLK;
  S.mem=mmap(0,(size_t)S.nblk*BLK,PROT_READ|PROT_WRITE,MAP_SHARED|MAP_ANONYMOUS|MAP_POPULATE,-1,0);
  if(S.mem==MAP_FAILED)DIE("mmap");
  for(int64_t p=0;p<S.size;){ssize_t n=pread(fd,S.mem+p,S.size-p,p); if(n<=0)DIE("read"); p+=n;}
  close(fd); S.seen=calloc(S.nblk,4);
}
static int st_read(void*o,uint8_t*b,int n){ (void)o;
  if(S.pos>=S.size) return AVERROR_EOF;
  int64_t k=S.pos/BLK, in=S.pos%BLK; int64_t m=FFMIN(n,FFMIN(BLK-in,S.size-S.pos));
  if(O.need&&sock>=0&&S.seen[k]!=S.gen){ Msg q={.kind=9,.a=k},r; S.seen[k]=S.gen; needs++;
    if(send(sock,&q,128,0)!=128||recv(sock,&r,128,0)!=128)DIE("need"); }
  memcpy(b,S.mem+k*BLK+in,m); S.pos+=m; bytes_read+=m; return m; }
static int64_t st_seek(void*o,int64_t p,int w){ (void)o; w&=~AVSEEK_FORCE;
  if(w==AVSEEK_SIZE)return S.size; if(w==SEEK_CUR)p+=S.pos; else if(w==SEEK_END)p+=S.size;
  if(p<0)return AVERROR(EINVAL); S.pos=p; return p; }

// ---- pictures: a fixed pool in shared memory, decoded into directly
#define NS 40
static struct { uint8_t*mem; size_t each; int busy[NS]; pthread_mutex_t m; int used,peak; } Pool={.m=PTHREAD_MUTEX_INITIALIZER};
static int zero_copy_fail;
static void slot_free(void*o,uint8_t*d){ (void)d; pthread_mutex_lock(&Pool.m); Pool.busy[(intptr_t)o]=0; Pool.used--; pthread_mutex_unlock(&Pool.m); }
static int get_buf(AVCodecContext*c,AVFrame*f,int flags){ (void)flags;
  int w=f->width,h=f->height,al[AV_NUM_DATA_POINTERS]; avcodec_align_dimensions2(c,&w,&h,al);
  int ls[4]; av_image_fill_linesizes(ls,f->format,FFALIGN(w,64)); for(int i=0;i<4;i++)ls[i]=FFALIGN(ls[i],64);
  uint8_t*pp[4]; int total=av_image_fill_pointers(pp,f->format,h,NULL,ls); if(total<0)return total;
  if(!Pool.mem||(size_t)total+4096>Pool.each){ zero_copy_fail++; return avcodec_default_get_buffer2(c,f,flags);}
  pthread_mutex_lock(&Pool.m); int s=0; while(s<NS&&Pool.busy[s])s++; if(s<NS){Pool.busy[s]=1; if(++Pool.used>Pool.peak)Pool.peak=Pool.used;} pthread_mutex_unlock(&Pool.m);
  if(s==NS){zero_copy_fail++; return AVERROR(ENOMEM);}
  uint8_t*b=Pool.mem+s*Pool.each; f->buf[0]=av_buffer_create(b,Pool.each,slot_free,(void*)(intptr_t)s,0);
  av_image_fill_pointers(f->data,f->format,h,b,ls); for(int i=0;i<4;i++)f->linesize[i]=ls[i];
  f->extended_data=f->data; return 0; }

// ---- hash
static uint64_t hash(const AVFrame*f){
  const AVPixFmtDescriptor*d=av_pix_fmt_desc_get(f->format); int bp=(d->comp[0].depth+7)/8;
  uint64_t h[4]={1,2,3,4}; const uint64_t P=0x9E3779B185EBCA87ull;
  for(int p=0;p<3;p++){ int w=f->width,hh=f->height; if(p){w=-((-w)>>d->log2_chroma_w);hh=-((-hh)>>d->log2_chroma_h);} w*=bp;
    for(int y=0;y<hh;y++){ const uint8_t*r=f->data[p]+(ptrdiff_t)y*f->linesize[p]; int x=0;
      for(;x+32<=w;x+=32) for(int i=0;i<4;i++){uint64_t v;memcpy(&v,r+x+8*i,8); h[i]=(h[i]^v)*P; h[i]^=h[i]>>29;}
      for(;x<w;x++) h[0]=(h[0]^r[x])*P; } }
  uint64_t z=0; for(int i=0;i<4;i++){z=(z^h[i])*P; z^=z>>31;} return z; }

// ---- reader
static AVFormatContext*F; static AVStream*V; static int vi,is_ts; static int64_t fdur;
static AVCodecContext*D,*D1; static AVPacket*pk; static AVFrame*fr;
static int64_t pts_of(const AVPacket*p){return p->pts!=AV_NOPTS_VALUE?p->pts:p->dts;}
static AVCodecContext* dec_open(int threads,int slice){
  const AVCodec*c=avcodec_find_decoder(V->codecpar->codec_id); if(!c)DIE("no decoder");
  AVCodecContext*x=avcodec_alloc_context3(c); avcodec_parameters_to_context(x,V->codecpar);
  x->thread_count=threads; x->thread_type=slice?FF_THREAD_SLICE:FF_THREAD_FRAME; x->pkt_timebase=V->time_base;
  if(O.fast)x->flags2|=AV_CODEC_FLAG2_FAST; if(c->capabilities&AV_CODEC_CAP_DR1)x->get_buffer2=get_buf;
  if(avcodec_open2(x,c,0)<0)DIE("open dec"); return x; }
static void film_open(const char*f){ store_load(f);
  AVIOContext*io=avio_alloc_context(av_malloc(O.io*1024),O.io*1024,0,0,st_read,0,st_seek);
  F=avformat_alloc_context(); F->pb=io; if(avformat_open_input(&F,NULL,NULL,NULL)<0)DIE("open input");
  if(avformat_find_stream_info(F,0)<0)DIE("info");
  vi=av_find_best_stream(F,AVMEDIA_TYPE_VIDEO,-1,-1,0,0); if(vi<0)DIE("no video"); V=F->streams[vi];
  for(unsigned i=0;i<F->nb_streams;i++)if((int)i!=vi)F->streams[i]->discard=AVDISCARD_ALL;
  is_ts=!strcmp(F->iformat->name,"mpegts"); AVRational r=av_guess_frame_rate(F,V,0); fdur=av_rescale_q(1,av_inv_q(r),V->time_base);
  int w=FFALIGN(V->codecpar->width,64)+128,h=FFALIGN(V->codecpar->height,64)+64; Pool.each=FFALIGN((size_t)w*h*3+65536,4096); // room for 10 bit
  Pool.mem=mmap(0,Pool.each*NS,PROT_READ|PROT_WRITE,MAP_SHARED|MAP_ANONYMOUS|MAP_POPULATE,-1,0); if(Pool.mem==MAP_FAILED)DIE("pool");
  pk=av_packet_alloc(); fr=av_frame_alloc(); }
static int rd(void){ for(;;){ int e=av_read_frame(F,pk); if(e<0)return e; if(pk->stream_index==vi)return 0; av_packet_unref(pk);} }

// ---- truth from a straight decode
typedef struct { int64_t pts; uint64_t h; } Ref; static Ref*R; static int nR;
typedef struct { int64_t pts,pos; } Key; static Key*K; static int nK;
static void ref_name(char*o,const char*f){const char*b=strrchr(f,'/');sprintf(o,"/tmp/player/r2/trial/ref/%s.%s",b?b+1:f,AV_STRINGIFY(LIBAVCODEC_VERSION_MAJOR));}
static void ref_load(const char*f){ char n[600]; ref_name(n,f); FILE*g=fopen(n,"rb"); if(!g)DIE("no ref %s",n);
  if(fread(&nR,4,1,g)!=1||fread(&nK,4,1,g)!=1)DIE("ref"); R=malloc(nR*sizeof*R);K=malloc(nK*sizeof*K);
  if(fread(R,sizeof*R,nR,g)!=(size_t)nR||fread(K,sizeof*K,nK,g)!=(size_t)nK)DIE("ref"); fclose(g);}
static int cmpk(const void*a,const void*b){int64_t x=((const Key*)a)->pts,y=((const Key*)b)->pts;return (x>y)-(x<y);}
static void do_ref(const char*f){ film_open(f); D=dec_open(1,0); int cap=1<<20; R=malloc(cap*sizeof*R);K=malloc(cap*sizeof*K); int bad=0,ord=0,np=0; double t=now();
  for(int eof=0;;){ int e=avcodec_receive_frame(D,fr); if(!e){ int64_t p=fr->best_effort_timestamp; if(fr->flags&AV_FRAME_FLAG_CORRUPT||fr->decode_error_flags)bad++;
      if(nR&&p<=R[nR-1].pts)ord++; R[nR].pts=p;R[nR++].h=hash(fr); av_frame_unref(fr); continue;} if(e==AVERROR_EOF)break;
    if(eof)break; if(rd()<0){eof=1;avcodec_send_packet(D,0);} else {np++; if(pk->flags&AV_PKT_FLAG_KEY){K[nK].pts=pts_of(pk);K[nK++].pos=pk->pos;} if(avcodec_send_packet(D,pk)<0)bad++; av_packet_unref(pk);} }
  qsort(K,nK,sizeof*K,cmpk); int64_t mg=0; for(int i=1;i<nK;i++)mg=FFMAX(mg,K[i].pts-K[i-1].pts);
  char n[600]; ref_name(n,f); FILE*g=fopen(n,"wb"); fwrite(&nR,4,1,g);fwrite(&nK,4,1,g);fwrite(R,sizeof*R,nR,g);fwrite(K,sizeof*K,nK,g);fclose(g);
  int same=0; for(int i=1;i<nR;i++)same+=R[i].h==R[i-1].h;
  printf("%s: %s %dx%d %s, %d packets %d pictures %d keyframes, longest gap %.2f s, avg %.2f s, %.1f Mbit/s, bad %d, out of order %d, same as the one before %d, reorder %d, straight+hash %.1f s\n",f,avcodec_get_name(V->codecpar->codec_id),D->width,D->height,av_get_pix_fmt_name(D->pix_fmt),np,nR,nK,mg*av_q2d(V->time_base),(R[nR-1].pts-R[0].pts)*av_q2d(V->time_base)/nK,S.size*8e-6/((R[nR-1].pts-R[0].pts)*av_q2d(V->time_base)),bad,ord,same,D->has_b_frames,(now()-t)/1e3); }

// ---- one jump
typedef struct { double t0,seek,first,exact; int64_t key,first_pts,exact_pts; uint64_t hf,hx; int sent,skipped,back,redo,lead,err; } Shot;
static AVFrame*best; static AVFrame*firstf; static void (*tell)(int,AVFrame*,Shot*);
static void flush_dec(AVCodecContext*c){avcodec_flush_buffers(c);}
static int seek_key(int64_t goal,Shot*s){ // leaves the keyframe's packet in pk; its time is at or before the goal
  if(is_ts){
    if(O.hint){ int i=nK-1; while(i>0&&K[i].pts>goal)i--; if(av_seek_frame(F,-1,K[i].pos,AVSEEK_FLAG_BYTE)<0)return -1;
      while(!rd()){ if(pk->flags&AV_PKT_FLAG_KEY)return 0; av_packet_unref(pk);} return -1; }
    int64_t back=av_rescale_q(1,(AVRational){1,1},V->time_base),start=V->start_time;
    for(;;back*=3){ int64_t to=goal-back; int beg=to<=start; s->back++;
      if(beg?av_seek_frame(F,-1,0,AVSEEK_FLAG_BYTE)<0:av_seek_frame(F,vi,to,AVSEEK_FLAG_BACKWARD)<0)return -1;
      int64_t pos=-1; int past=0; while(past<8&&!rd()){ int64_t p=pts_of(pk); if((pk->flags&AV_PKT_FLAG_KEY)&&p<=goal)pos=pk->pos; past=p>goal?past+1:0; av_packet_unref(pk);}
      if(pos>=0){ if(av_seek_frame(F,-1,pos,AVSEEK_FLAG_BYTE)<0)return -1; while(!rd()){ if(pk->flags&AV_PKT_FLAG_KEY)return 0; av_packet_unref(pk);} return -1; }
      if(beg)return -1; } }
  int64_t to=goal; for(int i=0;i<20;i++){ if(av_seek_frame(F,vi,to,AVSEEK_FLAG_BACKWARD)<0)return -1;
    int got=0; while(!rd()){ if(pk->flags&AV_PKT_FLAG_KEY){got=1;break;} av_packet_unref(pk);} if(got&&pts_of(pk)<=goal)return 0;
    if(got){to=FFMIN(to,pk->dts)-1-(i>2?fdur*24:0); av_packet_unref(pk);} else to-=fdur*24; s->back++; } return -1; }
static void took_first(AVFrame*f,Shot*s){ if(s->first)return; s->first=now(); s->first_pts=f->best_effort_timestamp; av_frame_unref(firstf); av_frame_ref(firstf,f); if(tell)tell(1,f,s); }
static int key_only(AVCodecContext*c,AVPacket*p,AVFrame*o){ avcodec_flush_buffers(c); if(avcodec_send_packet(c,p)<0)return -1; avcodec_send_packet(c,0); return avcodec_receive_frame(c,o); }
// parallel first keyframe
static struct { pthread_t t; pthread_mutex_t m; pthread_cond_t c; int state; AVPacket*p; AVFrame*f; Shot*s; } W={.m=PTHREAD_MUTEX_INITIALIZER,.c=PTHREAD_COND_INITIALIZER};
static void*worker(void*o){ (void)o; pthread_mutex_lock(&W.m); for(;;){ while(W.state!=1)pthread_cond_wait(&W.c,&W.m); pthread_mutex_unlock(&W.m);
    if(!key_only(D1,W.p,W.f))took_first(W.f,W.s); av_frame_unref(W.f); av_packet_unref(W.p); pthread_mutex_lock(&W.m); W.state=0; pthread_cond_broadcast(&W.c);} return 0; }
static void worker_wait(void){ pthread_mutex_lock(&W.m); while(W.state)pthread_cond_wait(&W.c,&W.m); pthread_mutex_unlock(&W.m); }
static int covers(int64_t p,int64_t d,int64_t goal){ return goal< p+(O.naive?d:d*7/8); }
static int jump(int64_t goal,Shot*s,int noskip){
  if(!noskip){memset(s,0,sizeof*s); s->t0=now();} s->sent=0; av_frame_unref(best); S.gen++;
  flush_dec(D); if(seek_key(goal,s)<0)return -1;
  int64_t kp=s->key=pts_of(pk), maxskip=INT64_MIN; int64_t d=pk->duration>0?pk->duration:fdur; s->seek=now();
  int only=covers(kp,d,goal); // the keyframe is the answer
  if(O.first==3&&!noskip){ pthread_mutex_lock(&W.m); av_packet_ref(W.p,pk); W.s=s; W.state=1; pthread_cond_broadcast(&W.c); pthread_mutex_unlock(&W.m);
    if(only){worker_wait(); av_packet_unref(pk); if(!s->first)return -1; s->exact=s->first; av_frame_ref(best,firstf); if(tell)tell(2,best,s); return 0;} }
  else if((O.first==2||O.first==1)&&!noskip){ AVCodecContext*c=O.first==2?D1:D; if(key_only(c,pk,fr)<0)s->err++; else {took_first(fr,s); s->sent++;}
    if(only&&s->first){av_packet_unref(pk); s->exact=s->first; av_frame_move_ref(best,fr); if(O.first==1)flush_dec(D); if(tell)tell(2,best,s); return 0;} av_frame_unref(fr); if(O.first==1)flush_dec(D); }
  int have=1,eof=0,drained=0;
  for(;;){
    int e=avcodec_receive_frame(D,fr);
    if(!e){ int64_t p=fr->best_effort_timestamp; int64_t fd=fr->duration>0?fr->duration:fdur;
      if(p<kp||(fr->flags&AV_FRAME_FLAG_CORRUPT)){s->lead++;av_frame_unref(fr);continue;} // leading picture of an open group: never shown
      if(p>goal){ av_frame_unref(fr); break; }
      if(!O.first)took_first(fr,s);
      av_frame_unref(best); av_frame_move_ref(best,fr); if(covers(p,fd,goal))break; continue; }
    if(e==AVERROR_EOF)break; if(e!=AVERROR(EAGAIN)){s->err++;continue;}
    if(eof||drained)break;
    if(!have&&rd()<0){eof=1;avcodec_send_packet(D,0);continue;} have=0;
    int64_t p=pts_of(pk); d=pk->duration>0?pk->duration:fdur; int far=!noskip&&p+3*d<goal&&!(pk->flags&AV_PKT_FLAG_KEY);
    D->skip_frame=O.skip&&far?AVDISCARD_NONREF:AVDISCARD_DEFAULT;
    D->skip_loop_filter=O.lf==1&&far?AVDISCARD_NONREF:O.lf==2&&far?AVDISCARD_ALL:AVDISCARD_DEFAULT;
    if(O.skip&&far)maxskip=FFMAX(maxskip,p);
    if(avcodec_send_packet(D,pk)<0)s->err++; s->sent++; av_packet_unref(pk);
    if(O.drain&&p<=goal&&covers(p,d,goal)){avcodec_send_packet(D,0);drained=1;} }
  if(have)av_packet_unref(pk);
  if(!best->buf[0])return -1;
  if(O.skip&&!noskip&&maxskip>=best->best_effort_timestamp){ s->redo=1; return jump(goal,s,1);} // a skipped picture might have been the answer
  s->exact=now(); if(tell)tell(2,best,s); return 0; }

static int cmpd(const void*a,const void*b){double x=*(const double*)a,y=*(const double*)b;return (x>y)-(x<y);}
static double q(double*v,int n,double p){ int i=(int)(p*n); return v[i>=n?n-1:i]; }
static void setopt(char*a){ char*e=strchr(a,'='); if(!e)DIE("opt %s",a); int v=atoi(e+1); *e=0;
#define X(n) if(!strcmp(a,#n)){O.n=v;*e='=';return;}
  X(threads)X(slice)X(skip)X(lf)X(fast)X(first)X(drain)X(hint)X(need)X(io)X(naive) DIE("opt %s",a); }
static uint64_t rng; static double rnd(void){ rng^=rng<<13;rng^=rng>>7;rng^=rng<<17; return (rng>>11)/9007199254740992.0; }
static int truth(int64_t goal){ int lo=0,hi=nR-1; while(lo<hi){int m=(lo+hi+1)/2; if(R[m].pts<=goal)lo=m;else hi=m-1;} return lo; }
static void decs(void){ if(D)avcodec_free_context(&D); if(D1)avcodec_free_context(&D1); D=dec_open(O.threads,O.slice); if(O.first>=2)D1=dec_open(1,0); }
static double load1(void){ double l=0; FILE*f=fopen("/proc/loadavg","r"); if(f){if(fscanf(f,"%lf",&l)!=1)l=-1;fclose(f);} return l; }
static double cpu(void){struct timespec t;clock_gettime(CLOCK_PROCESS_CPUTIME_ID,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
// jump FILE N SEED opts...  ("/" starts another set of options in the same process)
static void do_jump(int c,char**a){ film_open(a[0]); ref_load(a[0]); int n=atoi(a[1]); uint64_t seed=strtoull(a[2],0,0); best=av_frame_alloc(); firstf=av_frame_alloc(); W.p=av_packet_alloc();W.f=av_frame_alloc(); int wk=0;
  double *A=malloc(n*8),*B=malloc(n*8),*Q=malloc(n*8),*C=malloc(n*8);
  int def_io=O.io; for(int i=3;i<c;){ memset(&O,0,sizeof O);O.threads=1;O.io=def_io; char lab[300]=""; for(;i<c&&strcmp(a[i],"/");i++){strcat(lab,a[i]);strcat(lab," ");setopt(a[i]);} i++;
    decs(); if(O.first==3&&!wk){pthread_create(&W.t,0,worker,0);wk=1;}
    rng=seed*0x9E3779B97F4A7C15ull|1; int wp=0,wh=0,wf=0,fail=0,err=0,redo=0,back=0,lead=0; double sent=0,l0=load1(); int64_t span=R[nR-1].pts-R[0].pts+fdur; double cp=cpu(),w0=now(),hashing=0;
    for(int j=0;j<n;j++){ int64_t goal=R[0].pts+(int64_t)(rnd()*span); Shot s; int e=jump(goal,&s,0); if(O.first==3)worker_wait();
      if(e<0){fail++;printf("  FAIL jump %d goal %lld\n",j,(long long)goal);A[j]=B[j]=Q[j]=C[j]=9999;continue;}
      double h0=now(); int t=truth(goal); int64_t p=best->best_effort_timestamp; uint64_t h=hash(best); int bp=p!=R[t].pts,bh=h!=R[t].h;
      int ft=truth(s.first_pts); int bf=!s.first||R[ft].pts!=s.first_pts||hash(firstf)!=R[ft].h||s.first_pts>goal; hashing+=now()-h0;
      if((bp||bh||bf)&&wp+wh+wf<3)printf("  WRONG jump %d goal %lld: got %lld want %lld, hash %s, first %s (key %lld)\n",j,(long long)goal,(long long)p,(long long)R[t].pts,bh?"differs":"ok",bf?"wrong":"ok",(long long)s.key);
      wp+=bp;wh+=bh;wf+=bf;err+=s.err;redo+=s.redo;back+=s.back;lead+=s.lead;sent+=s.sent; Q[j]=s.seek-s.t0;A[j]=s.first-s.t0;B[j]=s.exact-s.t0;C[j]=s.sent; av_frame_unref(best);av_frame_unref(firstf); }
    double per=0; for(int j=0;j<n;j++)per+=B[j]; per/=sent; cp=cpu()-cp-hashing;
    qsort(A,n,8,cmpd);qsort(B,n,8,cmpd);qsort(Q,n,8,cmpd);qsort(C,n,8,cmpd);
    printf("%-42s find %5.1f/%5.1f | first %5.1f/%5.1f/%5.1f | exact %6.1f/%6.1f/%6.1f | pics %3.0f/%3.0f | ms/pic %.2f | cpu/jump %.0f | WRONG pts %d hash %d first %d fail %d | err %d redo %d back %d lead %d | slots %d copyfail %d | load %.2f %.0fs\n",lab,q(Q,n,.5),q(Q,n,.95),q(A,n,.5),q(A,n,.95),A[n-1],q(B,n,.5),q(B,n,.95),B[n-1],q(C,n,.5),q(C,n,.95),per,cp/n,wp,wh,wf,fail,err,redo,back,lead,Pool.peak,zero_copy_fail,l0,(now()-w0)/1e3); fflush(stdout); }}

// straight FILE N opts: pure decoding, nothing else
static void do_straight(int c,char**a){ film_open(a[0]); int n=atoi(a[1]); for(int i=2;i<c;){ memset(&O,0,sizeof O);O.threads=1; char lab[200]=""; for(;i<c&&strcmp(a[i],"/");i++){strcat(lab,a[i]);strcat(lab," ");setopt(a[i]);} i++; decs();
    av_seek_frame(F,-1,0,is_ts?AVSEEK_FLAG_BYTE:AVSEEK_FLAG_BACKWARD); D->skip_frame=O.skip?AVDISCARD_NONREF:AVDISCARD_DEFAULT; D->skip_loop_filter=O.lf?AVDISCARD_NONREF:AVDISCARD_DEFAULT; int k=0,out=0; double t=now(),cp=cpu(),dm=0;
    while(k<n){ double z=now(); int e=rd(); dm+=now()-z; if(e<0)break; k++; avcodec_send_packet(D,pk); av_packet_unref(pk); while(!avcodec_receive_frame(D,fr)){out++;av_frame_unref(fr);} } avcodec_send_packet(D,0); while(!avcodec_receive_frame(D,fr)){out++;av_frame_unref(fr);}
    printf("straight %-26s %d packets %d pictures: %.2f ms a packet, cpu %.2f, demux %.3f, load %.2f\n",lab,k,out,(now()-t)/k,(cpu()-cp)/k,dm/k,load1()); fflush(stdout);} }

// glance FILE N: random keyframes only, one thread
static void do_glance(int c,char**a){ (void)c; film_open(a[0]); ref_load(a[0]); int n=atoi(a[1]); O.hint=1; D=dec_open(1,0); double*A=malloc(n*8); rng=12345; int wrong=0,fail=0; double tot=0,sz=0;
  for(int j=0;j<n;j++){ int k=(int)(rnd()*nK); Shot s; memset(&s,0,sizeof s); double t=now(); if(seek_key(K[k].pts,&s)<0){fail++;A[j]=9999;continue;} sz+=pk->size; int e=key_only(D,pk,fr); double d=now()-t; av_packet_unref(pk); A[j]=d; tot+=d; if(e<0){fail++;continue;}
    int r=truth(fr->best_effort_timestamp); if(R[r].pts!=fr->best_effort_timestamp||R[r].h!=hash(fr)||fr->best_effort_timestamp!=K[k].pts)wrong++; av_frame_unref(fr);} qsort(A,n,8,cmpd);
  printf("glance %s: %d keyframes, %.0f KB each, ms %.1f/%.1f/%.1f = %.0f a second, wrong %d fail %d, load %.2f\n",a[0],n,sz/n/1024,q(A,n,.5),q(A,n,.95),A[n-1],1000*n/tot,wrong,fail,load1()); }

// proc FILE N SEED opts: the same through a helper process, pictures in shared memory
static void send_shot(int kind,AVFrame*f,Shot*s){ Msg m={.kind=kind,.a=f->best_effort_timestamp,.w=f->width,.h=f->height,.fmt=f->format}; double t=now(); memcpy(&m.b,&t,8); m.run=(uint64_t)s->sent; m.slot=needs;
  for(int i=0;i<3;i++){m.off[i]=f->data[i]-Pool.mem;m.ls[i]=f->linesize[i];} if(send(sock,&m,128,0)!=128)_exit(3); }
static void do_proc(int c,char**a){ film_open(a[0]); ref_load(a[0]); int n=atoi(a[1]); uint64_t seed=strtoull(a[2],0,0); for(int i=3;i<c;i++)setopt(a[i]);
  int sv[2]; if(socketpair(AF_UNIX,SOCK_SEQPACKET,0,sv))DIE("sp"); pid_t pid=fork();
  if(!pid){ close(sv[0]); sock=sv[1]; best=av_frame_alloc();firstf=av_frame_alloc();W.p=av_packet_alloc();W.f=av_frame_alloc(); decs(); if(O.first==3)pthread_create(&W.t,0,worker,0); tell=send_shot;
    Msg m; while(recv(sock,&m,128,0)==128&&m.kind==1){ Shot s; needs=0; av_frame_unref(best);av_frame_unref(firstf); if(jump(m.a,&s,0)<0){Msg e={.kind=3};send(sock,&e,128,0);} if(O.first==3)worker_wait(); } _exit(0); }
  close(sv[1]); double*A=malloc(n*8),*B=malloc(n*8),*L=malloc(n*16); int nl=0,wrong=0,fail=0,nd=0; rng=seed*0x9E3779B97F4A7C15ull|1; int64_t span=R[nR-1].pts-R[0].pts+fdur;
  for(int j=0;j<n;j++){ int64_t goal=R[0].pts+(int64_t)(rnd()*span); usleep(3000); Msg m={.kind=1,.a=goal}; double t0=now(); send(sv[0],&m,128,0); double tf=0;
    for(;;){ Msg r; if(recv(sv[0],&r,128,0)!=128)DIE("helper gone"); double t=now(); if(r.kind==9){send(sv[0],&r,128,0);nd++;continue;} if(r.kind==3){fail++;A[j]=B[j]=9999;break;} double ts;memcpy(&ts,&r.b,8); L[nl++]=t-ts; if(r.kind==1){tf=t;continue;}
      B[j]=t-t0; A[j]=tf-t0; AVFrame f={.width=r.w,.height=r.h,.format=r.fmt}; for(int i=0;i<3;i++){f.data[i]=Pool.mem+r.off[i];f.linesize[i]=r.ls[i];} int k=truth(goal); if(r.a!=R[k].pts||hash(&f)!=R[k].h)wrong++; break; } }
  close(sv[0]); waitpid(pid,0,0); qsort(A,n,8,cmpd);qsort(B,n,8,cmpd);qsort(L,nl,8,cmpd);
  printf("proc threads=%d first=%d skip=%d need=%d: first %.1f/%.1f exact %.1f/%.1f, one message %.3f/%.3f/%.3f ms, asks a jump %.1f, wrong %d fail %d, load %.2f\n",O.threads,O.first,O.skip,O.need,q(A,n,.5),q(A,n,.95),q(B,n,.5),q(B,n,.95),q(L,nl,.5),q(L,nl,.95),L[nl-1],(double)nd/n,wrong,fail,load1()); }
static void do_open(char*f){ double t=now(); store_load(f); double t1=now(); munmap(S.mem,(size_t)S.nblk*BLK); film_open(f); double t2=now(); best=av_frame_alloc();firstf=av_frame_alloc(); decs(); double t3=now(); Shot s; jump(V->start_time!=AV_NOPTS_VALUE?V->start_time:0,&s,0);
  printf("open %s: load file %.0f ms (twice), open+info+pool %.1f less that, decoder %.1f, first picture %.1f\n",f,t1-t,t2-t1-(t1-t),t3-t2,now()-t3); }
int main(int c,char**a){ av_log_set_level(AV_LOG_FATAL); if(c<3)DIE("usage"); setvbuf(stdout,0,_IOLBF,0);
  if(!strcmp(a[1],"ref"))do_ref(a[2]); else if(!strcmp(a[1],"jump"))do_jump(c-2,a+2); else if(!strcmp(a[1],"straight"))do_straight(c-2,a+2); else if(!strcmp(a[1],"glance"))do_glance(c-2,a+2); else if(!strcmp(a[1],"proc"))do_proc(c-2,a+2); else if(!strcmp(a[1],"open"))do_open(a[2]); else DIE("what"); return 0; }
