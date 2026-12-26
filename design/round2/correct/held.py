"""Arrow held 3 s, a GOAL every 33 ms. One keyframe costs `cost` ms (reading + decoding). How many reach the app?
drop = the helper leaves a keyframe as soon as a newer GOAL comes ('newest wins', as draft 2 reads). finish = it finishes the one in work, then takes the newest."""
def held(cost, finish, every=33, long=3000):
    shown, worst, last, start, t = 0, 0, 0, 0, 0
    goals = list(range(0, long, every)); i = 0
    while i < len(goals):
        begin = max(t, goals[i]); done = begin + cost
        newer = [g for g in goals[i+1:] if g < done]
        if newer and not finish: t = newer[0]; i = goals.index(newer[0]); continue
        shown += 1; worst = max(worst, done-last); last = done; t = done
        i = goals.index(newer[-1]) if newer else i+1
    return shown, worst
for c in (10, 30, 40, 80, 150): print(f'{c:4} ms a keyframe   drop: {held(c,0)[0]:3} pictures, longest gap {held(c,0)[1]:5} ms    finish: {held(c,1)[0]:3}, {held(c,1)[1]:4} ms')
MB=1e6
print('\npool: pictures of a legal film the decoder may hold (H.264 MaxDpbFrames, capped at 16) + 1 being drawn')
for n,w,h,mbs,by in (('1080p level 4.1',1920,1088,32768,1.5),('1080p level 5.1',1920,1088,184320,1.5),('4K 10 bit level 5.1',3840,2160,184320,3),('4K 10 bit level 6.2',3840,2160,696320,3),('8192x4320 10 bit level 6.2',8192,4320,696320,3)):
    d=min(16,mbs//((w//16)*(h//16))); one=w*h*by/MB
    print(f'  {n:28} {d+1:3} + app 6 = {d+7:3} pictures, {(d+7)*one:6.0f} MB   (768 MB holds {int(768/one)})')
