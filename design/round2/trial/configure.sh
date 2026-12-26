#!/bin/sh
# usage: configure.sh SRC PREFIX [extra]
S=$1; P=$2; shift 2
"$S/configure" --prefix="$P" --disable-everything --disable-autodetect --disable-network --disable-programs --disable-doc --disable-debug --enable-pic --enable-static --disable-shared \
 --disable-avdevice --disable-avfilter --disable-swscale --enable-swresample --enable-pthreads \
 --enable-demuxer=mov,matroska,mpegts,mpegps,avi,asf,flv,ogg,aac,ac3,eac3,dts,dtshd,truehd,mp3,flac,wav,h264,hevc,m4v,mpegvideo,hls \
 --enable-decoder=h264,hevc,vp8,vp9,av1,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,vc1,wmv1,wmv2,wmv3,mjpeg,theora,aac,aac_latm,ac3,eac3,dca,truehd,mlp,mp1,mp2,mp3,opus,vorbis,flac,alac,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le,pcm_u8,pcm_bluray,pcm_dvd,wmav1,wmav2,wmapro,wmalossless,pgssub,dvdsub,dvbsub \
 --enable-parser=h264,hevc,vp8,vp9,av1,mpegvideo,mpeg4video,vc1,mjpeg,aac,aac_latm,ac3,dca,mlp,mpegaudio,opus,vorbis,flac,dvbsub,dvdsub \
 --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,extract_extradata,vp9_superframe_split,av1_frame_merge "$@"
