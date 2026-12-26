import sys; sys.path.insert(0,'.')
from app import *
# the app reads nothing for a while: does the helper survive? 300 blocks lent at once
for ah in (100,250,320):
    a=App('f/a.mkv',ahead=4,slots=400); a.until(('READY',)); a.reader=None
    for i in range(ah): a.loan+=1; a.send(5,0,struct.pack('<QQ5I',a.loan,i%60,0,0,0,B,0))
    time.sleep(.3); print(ah,'HAVE unread, helper',('alive','exit %s'%a.p.poll())[a.p.poll() is not None],a.broke); a.close()
