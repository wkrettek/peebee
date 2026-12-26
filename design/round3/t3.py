import sys; sys.path.insert(0,'.')
from app import *
import t1,random,collections,bisect
# damage: a few overwritten bytes in the middle of the film's data
for f in ('f/a.mp4','f/a.mkv'):
  for bad in (1,20,200):
    def mut(d):
        R=random.Random(5)
        for _ in range(bad):
            p=R.randrange(len(d)//10,len(d)*9//10)
            for i in range(64): d[p+i]=R.randrange(256)
        return d
    a=App(f,mut=mut); a.until(('READY',)); R=random.Random(2); c=collections.Counter()
    for i in range(120):
        a.goal(R.randrange(119000000)); x=a.until(('PICTURE','TROUBLE'),10); c[x[0] if x[0]!='TROUBLE' else str(x[2:])]+=1
        if x[0] in('gone','TIMEOUT'): print(x); break
    print(f,'damaged places',bad,dict(c)); a.close()
# TS: each jump from the start
a=App('f/a.ts',ahead=4); a.until(('READY',))
for g in (10e6,60e6,110e6):
    a.goal(int(g)); x=a.until(('PICTURE','TROUBLE'),60); print('ts',g/1e6,x[0],'needs',a.needs,'ms',round((time.time()-a.t)*1e3))
a.close()
