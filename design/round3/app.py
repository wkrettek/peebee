import os,socket,struct,mmap,subprocess,time,select,fcntl
B=262144
class App:
    def __init__(s,film,ahead=4,slots=32,pics=4,pb=1920*1088*3//2,delay=0,helper='./helper',mut=None):
        s.data=open(film,'rb').read(); s.mut=mut
        if mut: s.data=mut(bytearray(s.data))
        s.size=len(s.data); s.ahead=ahead; s.slots=slots; s.delay=delay; s.pb=pb
        s.fd=os.memfd_create('f',2); os.ftruncate(s.fd,slots*B); s.m=mmap.mmap(s.fd,slots*B)
        s.pf=os.memfd_create('p',2); os.ftruncate(s.pf,pics*pb); s.pm=mmap.mmap(s.pf,pics*pb)
        a,b=socket.socketpair(socket.AF_UNIX,socket.SOCK_SEQPACKET); s.s=a
        fds=[b.fileno(),s.fd,s.pf,s.pf]
        def pre():
            t=[fcntl.fcntl(f,fcntl.F_DUPFD,20) for f in fds]
            for i,f in enumerate(t): os.dup2(f,3+i)
        s.p=subprocess.Popen([os.path.abspath(helper)],preexec_fn=pre,close_fds=False,env={}); b.close()
        s.loan=0; s.free=list(range(slots)); s.out={}; s.run=0; s.reader=None; s.needs=0; s.blocks=set(); s.msgs=0
        s.broke=None
        s.send(1,0,struct.pack('<qq10I',s.size,0,0,0,0,0,slots,pics,pb,96000,4096,2304))
    def send(s,k,run,p):
        try: s.s.send((struct.pack('<IIQ',k,3,run)+p).ljust(128,b'\0'))
        except OSError as e: s.broke=e.strerror
    def goal(s,at,hint=-1):
        s.run+=1; s.t=time.time(); s.needs=0; s.blocks=set()
        s.send(2,s.run,struct.pack('<QqqqIIi',s.run,at,hint,0,0,1,-1)); return s.run
    def lend(s):
        r=s.reader
        while r and len(s.out)<s.ahead and s.free:
            n=r[1]
            if n*B>=s.size:
                if not r[2]: s.send(6,r[0],struct.pack('<QIII',n,0,0,1)); r[2]=1
                return
            if s.delay: time.sleep(s.delay)
            sl=s.free.pop(0); d=s.data[n*B:n*B+B]; s.m[sl*B:sl*B+len(d)]=bytes(d); s.loan+=1; s.out[s.loan]=sl
            s.send(5,r[0],struct.pack('<QQ5I',s.loan,n,0,0,sl,len(d),int(n*B+B>=s.size))); r[1]+=1
    def step(s,timeout=.05):
        """one message or None; returns ('gone',)"""
        if not select.select([s.s],[],[],timeout)[0]: return None
        try: m=s.s.recv(200)
        except OSError as e: return ('gone',e.strerror,s.p.wait())
        if not m: return ('gone','eof',s.p.wait())
        s.msgs+=1; k,v,run=struct.unpack_from('<IIQ',m)
        if k==12:
            byte,=struct.unpack_from('<Q',m,16); s.needs+=1; s.blocks.add(byte//B); s.reader=[run,byte//B,0]; s.lend(); return ('need',run,byte)
        if k==13:
            l,=struct.unpack_from('<Q',m,16); s.free.append(s.out.pop(l)); s.lend(); return ('back',)
        if k==14:
            n,at,du,sl=struct.unpack_from('<QqqI',m,16); w,h=struct.unpack_from('<II',m,68)
            import hashlib
            o=sl*s.pb; hs=hashlib.md5(s.pm[o:o+w*h*3//2]).hexdigest()
            s.send(8,run,struct.pack('<Q',n)); return ('PICTURE',run,at,du,m[109],hs,struct.unpack_from('<II',m,92))
        if k==10: return ('KIND',)+struct.unpack_from('<qq',m,16)
        if k==11: return ('READY',)
        if k==17: return ('END',run)
        if k==18: return ('TROUBLE',run)+struct.unpack_from('<II',m,16)
        return (k,)
    def until(s,what,limit=20):
        e=time.time()+limit
        while time.time()<e:
            x=s.step()
            if x and x[0] in what: return x
            if x and x[0]=='gone': return x
        return ('TIMEOUT',)
    def close(s):
        s.m.close(); s.pm.close(); os.close(s.fd); os.close(s.pf); s.s.close(); s.p.kill(); s.p.wait()
