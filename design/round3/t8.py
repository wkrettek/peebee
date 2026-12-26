import sys; sys.path.insert(0,'.')
from app import *
import collections
# which failing call: bad packet in the run-up of one GOP
def mut(d):
    p=d.find(b'mdat'); q=len(d)//2
    for i in range(40): d[q+i*3000:q+i*3000+400]=bytes(400)
    return d
a=App('f/a.mp4',mut=mut,slots=16); a.until(('READY',)); c=collections.Counter(); bad=[]
for s in range(50,70):
    for k in (0,.5):
        a.goal(int((s+k)*1e6)); x=a.until(('PICTURE','TROUBLE')); c[x[0]]+=1; 
        if x[0]!='PICTURE': bad.append(s+k)
print(dict(c),bad); a.close()
