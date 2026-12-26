#!/usr/bin/env python3
"""The joint as a small protocol, searched breadth first over every order of events.
Two readers (V, A), a store of SLOTS film slots, GOALS jumps, and lossless, ordered sockets.
`written` = the message table of draft 2 read literally; `fixed` = the table in report.md.
Rules left open by draft 2 are given in the kindest plain reading, and named at each switch.
Checked: (1) no slot is overwritten while a reader still reads it, (2) nobody waits for ever,
(3) after the last jump both readers get their block."""
import sys
from collections import deque
SLOTS, GOALS = 2, 3
# what each reader needs for goal g: V's own block, A the same one (interleaved) or a far one
def want(r, g, far): return g*10 + (5 if far and r == 1 else 0)

def run(fixed_count, fixed_late, far):
    """fixed_count: one BACK per HAVE is counted. Else a slot is free at the first BACK (table: 'film slot S is no longer read').
    fixed_late: a HAVE that comes after its reader gave up is answered with BACK. Else it is dropped, like any answer to an old run."""
    # state: goal sent, helper goal, to_helper queue, to_app queue, readers[(phase, block, slot)], slots[(block, leases)], pending needs
    start = (0, 0, (), (), (('idle',-1,-1),)*2, ((-1,0),)*SLOTS, ())
    seen = {start: None}; todo = deque([start])
    def path(s):
        out = []
        while seen[s]: s, e = seen[s]; out.append(e)
        return out[::-1]
    while todo:
        s = todo.popleft(); goal, hg, th, ta, rd, sl, pend = s
        nxt = []
        def add(e, **k):
            d = dict(goal=goal, hg=hg, th=th, ta=ta, rd=rd, sl=sl, pend=pend); d.update(k)
            nxt.append((e, tuple(d[x] for x in ('goal','hg','th','ta','rd','sl','pend'))))
        if goal < GOALS: add(f'app: GOAL {goal+1}', goal=goal+1, th=th+(('GOAL',goal+1),))
        if th:                                   # helper takes a message
            m, rest = th[0], th[1:]
            if m[0] == 'GOAL':
                r2, out = [], ta
                for i,(ph,b,sn) in enumerate(rd):
                    if ph == 'read': out += (('BACK',i,sn),)
                    r2.append(('start', want(i,m[1],far), -1))
                add(f'helper hears GOAL {m[1]}, readers give up', hg=m[1], th=rest, ta=out, rd=tuple(r2))
            else:
                _, r, b, sn = m; ph, wb, _s = rd[r]
                if ph == 'wait' and wb == b:
                    l = list(rd); l[r] = ('read', b, sn); add(f'helper: {"VA"[r]} reads block {b} in slot {sn}', th=rest, rd=tuple(l))
                elif fixed_late: add(f'helper: late HAVE {b}, gives slot {sn} back', th=rest, ta=ta+(('BACK',r,sn),))
                else: add(f'helper: HAVE {b} is for an old jump, dropped', th=rest)
        for i,(ph,b,sn) in enumerate(rd):
            l = list(rd)
            if ph == 'start': l[i] = ('wait',b,-1); add(f'helper: NEED {"VA"[i]} {b}', rd=tuple(l), ta=ta+(('NEED',i,b),))
            if ph == 'read': l[i] = ('done',b,-1); add(f'helper: BACK slot {sn} ({"VA"[i]} done)', rd=tuple(l), ta=ta+(('BACK',i,sn),))
        if ta:
            m, rest = ta[0], ta[1:]
            if m[0] == 'NEED':
                p = tuple(x for x in pend if x[0] != m[1]) if fixed_late else pend
                add(f'app hears NEED {"VA"[m[1]]} {m[2]}', ta=rest, pend=p+((m[1],m[2]),))
            else:
                l = list(sl); b, n = l[m[2]]; l[m[2]] = (b, max(n-1,0) if fixed_count else 0); add(f'app hears BACK slot {m[2]}', ta=rest, sl=tuple(l))
        for k,(r,b) in enumerate(pend):          # app answers a NEED: from a held slot, or by filling a free one
            p = pend[:k]+pend[k+1:]
            hit = [j for j in range(SLOTS) if sl[j][0] == b]
            for j in (hit or [j for j in range(SLOTS) if sl[j][1] == 0]):
                if not hit:
                    for i,(ph,rb,sn) in enumerate(rd):
                        if ph == 'read' and sn == j:
                            return 'WRONG BYTES', path(s)+[f'app: writes block {b} into slot {j} while {"VA"[i]} still reads block {rb} there'], len(seen)
                l = list(sl); l[j] = (b, sl[j][1]+1)
                add(f'app: HAVE {b} in slot {j} for {"VA"[r]}', pend=p, sl=tuple(l), th=th+(('HAVE',r,b,j),))
        if not nxt and not all(ph == 'done' and b == want(i,GOALS,far) for i,(ph,b,_) in enumerate(rd)):
            return 'STUCK', path(s)+[f'nobody can go on. readers {rd}, slots (block, leases) {sl}, unanswered {pend}'], len(seen)
        for e,n in nxt:
            if n not in seen: seen[n] = (s,e); todo.append(n)
    return 'holds', [], len(seen)

for name,c,l in (('as written',0,0),('only late HAVE given back',0,1),('only BACKs counted',1,0),('both fixes',1,1)):
    for far in (0,1):
        r,p,n = run(c,l,far); print(f'{name:28} {"tracks far apart" if far else "same block      "} {n:7} states  {r}')
        if '-v' in sys.argv or (r != 'holds' and name in ('as written','only late HAVE given back')):
            for x in p: print('      ', x)
