import random,subprocess,os,time,resource,sys
src=[("/tmp/player/harness/"+n) for n in ("h264.mp4","hevc10.mkv","mpeg2.ts","vp9.webm","av1.mkv")]
random.seed(7);res={};worst=(0,"");worstr=(0,"")
for i in range(150):
    s=src[i%5];b=bytearray(open(s,"rb").read());k=random.choice(["flip","cut","hole","head"])
    if k=="flip":
        for _ in range(random.choice([5,50,500])): b[random.randrange(len(b))]=random.randrange(256)
    elif k=="cut": b=b[:random.randrange(1000,len(b))]
    elif k=="hole":
        a=random.randrange(len(b)-70000); b[a:a+random.randrange(100,65536)]=b""
    else:
        for _ in range(20): b[random.randrange(4096)]=random.randrange(256)
    p="dmg/x"+os.path.splitext(s)[1];open(p,"wb").write(b)
    t=time.time();q=subprocess.Popen(["nice","timeout","-s","KILL","15","/usr/bin/ffmpeg","-nostdin","-v","quiet","-threads","1","-t","1.5","-i",p,"-f","null","-"])
    _,st,ru=os.wait4(q.pid,0);q.returncode=0;d=time.time()-t
    rc=os.waitstatus_to_exitcode(st);res[(k,"signal" if rc<0 or rc>=128+4 and rc in(134,136,137,139) else "ok" if rc==0 else "error")]=res.get((k,"signal" if rc in(134,136,137,139) else "ok" if rc==0 else "error"),0)+1
    r=ru.ru_maxrss/1024
    worst=max(worst,(d,s,k,rc));worstr=max(worstr,(r,s,k,rc))
for k in sorted(res):print(k,res[k])
print("slowest",worst);print("most memory MB",worstr)
