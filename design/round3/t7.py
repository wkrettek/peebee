import sys; sys.path.insert(0,'.')
from app import *
import collections,random
c=collections.Counter()
for i in range(150):
    def mut(d):
        i0=d.find(b'moov'); d[i0+30:i0+3000]=random.Random(i).randbytes(2970); return d
    a=App('f/late.mp4',mut=mut,slots=16,ahead=4); x=a.until(('READY','TROUBLE'),20); c[(x[0],x[1] if x[0]=='gone' else '',a.broke)]+=1; a.close()
print(dict(c))
