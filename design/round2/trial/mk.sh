#!/bin/sh
# mk.sh OUT SECONDS WxH ENCODER-ARGS...   synthetic: panned fractal stills, grain, moving bars, a cut each 17.3 s
o=$1; s=$2; z=$3; shift 3
[ -f films/soft.png ] || ffmpeg -v error -y -i films/m1.png -i films/m2.png -i films/m3.png -filter_complex "[1]rotate=0.7[b];[2]hflip,eq=gamma=1.5[c];[0][b][c]hstack=3,gblur=3" films/soft.png
exec ffmpeg -v error -y -i films/soft.png -f lavfi -i "testsrc2=s=480x270:r=24" -f lavfi -i "sine=f=330:r=48000" -filter_complex "[0]loop=loop=-1:size=1,setpts=N/24/TB,crop=1920:1080:x='3840*mod(floor(t/17.3)\,3)+900+850*sin(t*0.45)':y='500+480*sin(t*0.31)',format=yuv420p,noise=c0s=5:c0f=t+u[a];[a][1]overlay=100:80,scale=$z[v]" -map "[v]" -map 2:a -r 24 -t $s "$@" -c:a aac -b:a 128k $o
