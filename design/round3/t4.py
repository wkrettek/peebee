import sys; sys.path.insert(0,'.')
from app import *
import collections,random
open('f/noise','wb').write(random.Random(1).randbytes(3000000))
c=collections.Counter()
for i in range(60):
    a=App('f/noise',ahead=(4,30)[i%2]); x=a.until(('READY','TROUBLE'),20); c[(4,30)[i%2],x[0] if x[0]!='gone' else x]+=1; a.close()
print(dict(c))
# goal at first picture's reported time etc: message count per jump
for ah in (4,14,160):
    a=App('f/a.mkv',ahead=ah,slots=512); a.until(('READY',)); m=a.msgs; t=time.time()
    R=random.Random(3)
    for i in range(40): a.goal(R.randrange(119000000)); a.until(('PICTURE',))
    print('ahead',ah,'msgs from helper per jump',(a.msgs-m)/40,'sent',a.loan/40); a.close()
