import sys
w=sys.stdout.buffer
for n in range(2880):
    row=b''.join((b'\xeb' if n>>(31-x)&1 else b'\x10')*16 for x in range(32)); w.write(row*16+b'\x80'*(512*8))
