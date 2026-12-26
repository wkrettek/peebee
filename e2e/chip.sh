#!/bin/bash
# Stands in for ffmpeg on a computer with a graphics chip, because nobody here has one. It takes the options for VA-API,
# and does the same in software. It proves that Peebee asks for the right things and goes on when they fail, and nothing
# about real chips. $CHIP is a folder: `mode` in it says how the chip behaves, and `log` gets a line for each stream.
real=$(PATH=${PATH#*:} command -v ffmpeg); mode=$(cat "$CHIP/mode"); chip=; stream=; out=()
while (($#)); do
  case $1 in
    -init_hw_device) [[ $2 == "vaapi=chip:$CHIP/renderD128" ]] || exit 1; chip=1; shift ;;
    -filter_hw_device | -hwaccel_device) [[ $2 == chip ]] || exit 1; shift ;;
    -hwaccel | -hwaccel_output_format) [[ $2 == vaapi ]] || exit 1; shift ;;
    h264_vaapi) [[ $chip ]] || exit 1; out+=(libx264 -preset ultrafast -sc_threshold 0) ;;
    -rc_mode | -qp) shift ;;
    -vf) v=$2; if [[ $v == "format=nv12|vaapi,hwupload,"* ]]; then v=${v#*hwupload,}; v=${v/deinterlace_vaapi=auto=1/bwdif=mode=send_frame:deint=interlaced}; v=${v/scale_vaapi=/scale=}; v=${v/:format=nv12/,format=yuv420p}; fi; out+=(-vf "$v"); shift ;;
    segment) stream=1; [[ $chip && $mode == stops ]] && out=("${out[@]::${#out[@]}-1}" -t 3.5 -f); out+=(segment) ;;
    *) out+=("$1") ;;
  esac
  shift
done
[[ $stream ]] && echo "${chip:+chip}${chip:-software}" | sed 's/chip1/chip/' >> "$CHIP/log"
[[ $chip && " ${out[*]}" == *_vaapi* ]] && { echo "an option that the stand-in doesn't know: ${out[*]}" >&2; exit 1; }
if [[ $chip ]]; then
  case $mode in
    refuses) echo 'Failed to initialise VAAPI connection: -1 (unknown libva error).' >&2; exit 1 ;;
    hangs) exec sleep 60 ;;
    stops) "$real" "${out[@]}"; exit 1 ;;
  esac
fi
exec "$real" "${out[@]}"
