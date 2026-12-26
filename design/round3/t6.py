import sys; sys.path.insert(0,'.')
from app import *
import random,collections
L=3600*10**9; c=collections.Counter(); ex={}
end=time.time()+80; seed=0
while time.time()<end:
    seed+=1; R=random.Random(seed); f=R.choice(['f/late.mkv','f/late.mp4','f/open.mp4','f/open.mkv'])
    def mut(d):
        head=R.random()<.8
        for _ in range(R.choice([1,3,10])):
            q=R.randrange(3000 if head else len(d))
            if head and f.endswith('mp4'): q=len(d)-1-R.randrange(12000)
            d[q]=R.randrange(256)
        return d
    a=App(f,mut=mut,slots=16)
    x=a.until(('KIND','TROUBLE'),15); r=x[0]
    if r=='gone': r=str(x)
    if x[0]=='KIND':
        if abs(x[1])>L or abs(x[2])>L: r='KIND the app refuses'
        else:
            r='ok'; a.until(('READY',),5)
            for g in (0,5000000,15000000,19000000):
                a.goal(g); y=a.until(('PICTURE','TROUBLE'),15)
                if y[0]=='gone': r='died '+str(y[1:]); break
                if y[0]=='TIMEOUT': r='no answer'; break
                if y[0]=='PICTURE':
                    if not 0<=y[2]<=L or not 0<=y[3]<=L or max(y[6])>65535: r='PICTURE the app refuses'; ex.setdefault(r,(seed,f,y)); break
                elif g: r='trouble'
    c[r]+=1; ex.setdefault(r,(seed,f,x)); a.close()
print(seed,dict(c)); print(ex)
