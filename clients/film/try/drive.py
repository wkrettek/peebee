# Drives the film helper alone, for trying things: from drive import *; check("name", FILM, jumps, late=0.08) compares time and
# pixels of random jumps with what ffmpeg gives. `late` is how long each block takes, in seconds.
import os,socket,struct,subprocess,mmap,time,sys,json,hashlib,random,select
BB=256*1024
class Helper:
    def __init__(s,film,late=0.0,blocks=16,exe=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../../build/peebee-film'),rate=0):
        s.film=open(film,'rb').read(); s.late=late; s.rate=rate; s.nb=blocks
        s.fb=os.memfd_create('b'); os.ftruncate(s.fb,blocks*BB); s.b=mmap.mmap(s.fb,blocks*BB)
        s.fp=os.memfd_create('p'); os.ftruncate(s.fp,512<<20); s.p=mmap.mmap(s.fp,512<<20)
        s.fs=os.memfd_create('s'); os.ftruncate(s.fs,1<<20)
        a,c=socket.socketpair(socket.AF_UNIX,socket.SOCK_SEQPACKET); s.s=a
        f=[c.fileno(),s.fb,s.fp,s.fs]
        def pre():
            t=[os.dup2(x,40+i) for i,x in enumerate(f)]
            for i in range(4): os.dup2(40+i,3+i)
        s.k=subprocess.Popen([exe],env={},preexec_fn=pre,pass_fds=[3,4,5,6]+f,stdin=subprocess.DEVNULL); c.close()
        s.loan=0; s.busy={}; s.q=[]; s.kind=None; s.run=0; s.reads=0; s.each=0; s.unsup=0; s.ready=0
        s.send(1,0,struct.pack('<qqIIIIIIIIII',len(s.film),0,0,0,0,0,blocks,0,0,48000,8192,4320))
        t=time.time()
        while not s.ready and not s.unsup and time.time()-t<20: s.step(0.05)
    def send(s,kind,run,pay): s.s.send(struct.pack('<IIQ',kind,3,run)+pay.ljust(112,b'\0'))
    def step(s,wait):
        now=time.time()
        if s.q: wait=min(wait,max(0,s.q[0][0]-now))
        r=select.select([s.s],[],[],wait)[0]; now=time.time()
        while s.q and s.q[0][0]<=now:
            _,run,cur,byte=s.q.pop(0); blk=byte//BB
            if blk*BB>=len(s.film): s.send(6,run,struct.pack('<QIII',blk,cur,0,1)); continue
            free=[i for i in range(s.nb) if i not in s.busy.values()]
            if not free: s.q.insert(0,(now+.001,run,cur,byte)); break
            d=s.film[blk*BB:(blk+1)*BB]; sl=free[0]; s.b[sl*BB:sl*BB+len(d)]=d; s.loan+=1; s.busy[s.loan]=sl; s.reads+=1
            s.send(5,run,struct.pack('<QQIIIII',s.loan,blk,cur,0,sl,len(d),int((blk+1)*BB>=len(s.film))))
        if not r: return None
        try: m=s.s.recv(200)
        except ConnectionResetError: return ('dead',)
        if len(m)!=128: return ('dead',)
        k,v,run=struct.unpack('<IIQ',m[:16]); p=m[16:]
        if k==10:
            s.kind=dict(zip('dur start stream type codec lang w h sn sd rot matrix range prim trc'.split(),struct.unpack('<qq13I',p[:68])))
            w,h=s.kind['w'],s.kind['h']; s.each=((w+63)//32*32)*(h+32)*3 if not s.each else s.each; n=min(8,(512<<20)//s.each); s.send(19,0,struct.pack('<II',n,s.each))
        elif k==11: s.ready=1
        elif k==12:
            byte,cur,_=struct.unpack('<QII',p[:16]); s.q=[(time.time()+s.late,run,cur,byte)]
        elif k==13: s.busy.pop(struct.unpack('<Q',p[:8])[0])
        elif k==14:
            num,at,dur=struct.unpack('<Qqq',p[:24]); slot,o0,o1,o2,s0,s1,s2,w,h=struct.unpack('<9I',p[24:60]); left,top,right,bottom,sn,sd=struct.unpack('<6I',p[60:84]); rot,=struct.unpack('<H',p[84:86]); lay,bits,mat,rng,pr,tr,fld,fl=p[86:94]
            base=slot*s.each; by=2 if bits>8 else 1; out=b''
            for o,st,W,H in((o0,s0,w,h),(o1,s1,(w+1)//2,(h+1)//2),(o2,s2,(w+1)//2,(h+1)//2)):
                for y in range(H): out+=s.p[base+o+y*st:base+o+y*st+W*by]
            s.send(8,run,struct.pack('<Q',num)); return ('picture',run,at,w,h,bits,rng,rot,fld,fl,hashlib.md5(out).hexdigest(),dur)
        elif k==18:
            sc,c=struct.unpack('<II',p[:8]); 
            if sc==1: s.unsup=c
            return ('trouble',run,sc,c)
        elif k==17: return ('end',run)
        return None
    def goal(s,us,wait=10):
        s.run+=1; s.send(2,s.run,struct.pack('<QqqqIIi',s.run,us,-1,0,0,1,-1)); t=time.time(); 
        while time.time()-t<wait:
            r=s.step(0.05)
            if r and r[0]=='dead': return r,time.time()-t
            if r and r[0] in('picture','trouble') and r[1]==s.run: return r,time.time()-t
        return ('hang',),wait
    def close(s):
        s.s.close(); s.k.kill(); s.k.wait(); s.b.close(); s.p.close(); [os.close(x) for x in(s.fb,s.fp,s.fs)]
def truth(film):
    j=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries','frame=best_effort_timestamp_time,width,height,pix_fmt:format=start_time','-of','json',film]))
    st=float(j['format']['start_time']); return [(round((float(f['best_effort_timestamp_time'])-st)*1e6),f['width'],f['height']) for f in j['frames']]
def hashes(film,pix='yuv420p'):
    # each picture in its own size
    o=subprocess.check_output(['ffmpeg','-v','error','-autorotate','0','-i',film,'-map','0:v:0','-fps_mode','passthrough','-pix_fmt',pix,'-f','framemd5','-']).decode(); return [l.split(',')[-1].strip() for l in o.split('\n') if l and l[0]!='#']
def check(name,film,n=60,late=0.0,pix='yuv420p',hs=True,**kw):
    t=truth(film); H=hashes(film,pix) if hs else None; h=Helper(film,late,**kw)
    if h.unsup: print(f'{name}: says it cannot play (code {h.unsup})'); h.close(); return
    rnd=random.Random(5); bad=[]; worst=0; tr=0; tot=[]
    for i in range(n):
        us=[0,t[-1][0]][i] if i<2 else rnd.randrange(0,max(1,t[-1][0]+20000)); r,took=h.goal(us); tot.append(took)
        want=max([k for k in range(len(t)) if t[k][0]<=us+1000],default=0)
        if r[0]!='picture': bad.append((us,)+r[:1]+r[2:])
        elif abs(r[2]-t[want][0])>1500: bad.append((us,'time',r[2],'want',t[want][0],'flags',r[9]))
        elif H and r[10]!=H[want]: bad.append((us,'PIXELS',want,r[3],r[4]))
        if r[0]=='dead': break
    tot.sort(); print(f'{name}: {n-len(bad)} of {n} right, kind {h.kind["w"]}x{h.kind["h"]} range {h.kind["range"]} rot {h.kind["rotation"] if "rotation" in h.kind else h.kind["rot"]}, middle {tot[len(tot)//2]*1000:.0f} ms, {h.reads/n:.1f} blocks each', bad[:4]); h.close()
