import sys; sys.path.insert(0,'.')
from app import *
a=App('f/a.mkv',ahead=14,slots=64); a.until(('READY',)); a.goal(5000000); print(a.until(('PICTURE',))[:3]); n=a.loan; t=time.time()
while time.time()-t<3: a.step()
print('paused 3 s: lent',a.loan-n,'more blocks, reader now at block',a.reader[1],'of',-(-a.size//B)); a.close()
