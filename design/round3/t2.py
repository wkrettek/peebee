import sys; sys.path.insert(0,'.')
from app import *
import t1,random,bisect,collections
# 1. overtaken first jump
def over(f,st,hold,delay=.004):
    t,h=t1.times(f); 
    if st is not None:
        d=t[0]-st; t=[x-d for x in t]
    a=App(f,ahead=1,delay=delay); a.until(('READY',))
    if hold: # overtake while the first jump is still reading
        a.goal(60000000); 
        for _ in range(hold): a.step()
        a.goal(61000000); print('  overtaken after',hold,'msgs:',a.until(('PICTURE','TROUBLE','gone'),60)[:4],'blocks read',len(a.blocks),'ms',round((time.time()-a.t)*1e3))
    r=[]
    for g in (90e6,30e6,110e6,5e6):
        a.goal(int(g)); x=a.until(('PICTURE','TROUBLE','gone'),60); w=bisect.bisect_right(t,g)-1
        r.append((x[0],'ok' if x[0]=='PICTURE' and x[5]==h[w] else 'BAD',a.needs,round((time.time()-a.t)*1e3)))
    print(f,'hold',hold,r); a.close()
for f,st in (('f/a.mkv',0),('f/frag.mp4',None),('f/a.mp4',None)):
    for hold in (0,1,2,3): over(f,st,hold)
