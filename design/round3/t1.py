import sys,subprocess,random,bisect,collections
from app import *
def times(f):
    o=subprocess.run(['ffprobe','-v','error','-select_streams','v:0','-show_entries','frame=best_effort_timestamp_time','-of','csv=p=0',f],capture_output=True,text=True).stdout
    st=float(subprocess.run(['ffprobe','-v','error','-show_entries','format=start_time','-of','csv=p=0',f],capture_output=True,text=True).stdout)
    h=[l.split(',')[-1].strip() for l in subprocess.run(['ffmpeg','-v','error','-i',f,'-map','0:v:0','-fps_mode','passthrough','-f','framemd5','-'],capture_output=True,text=True).stdout.splitlines() if not l.startswith('#')]
    return [round((float(x.strip(','))-st)*1e6) for x in o.split()],h
def run(f,n,goals=None,**k):
    t,h=times(f); a=App(f,**k); print('==',f,len(t),len(h),a.until(('KIND',)),a.until(('READY',)))
    R=random.Random(1); c=collections.Counter(); ex=[]
    for i in range(n):
        g=goals[i] if goals else R.randrange(t[-1]+40000)
        a.goal(g); x=a.until(('PICTURE','TROUBLE'))
        w=max(bisect.bisect_right(t,g)-1,0)
        if x[0]=='PICTURE': r='ok' if abs(x[2]-t[w])<1500 and x[5]==h[w] else 'WRONG-hash' if abs(x[2]-t[w])<1500 else 'WRONG-time'
        else: r=str(x)[:1]+x[0]
        c[r]+=1
        if r!='ok': ex.append((g,t[w],x))
        if x[0]=='gone': break
    print(dict(c),ex[:3]); a.close()
if __name__=='__main__':
    for f in ('a.mp4','a.mkv','late.mkv','late.mp4'): run('f/'+f,2,[0,3000000])
    for f in ('a.mp4','a.mkv','frag.mp4','open.mp4','open.mkv','late.mp4'): run('f/'+f,150)
