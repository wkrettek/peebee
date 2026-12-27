#!/bin/bash
# Stands in for ffmpeg on a computer with a graphics chip, because nobody here has one. It takes the options for VA-API,
# and does the same in software. It proves that Peebee asks for the right things and goes on when they fail, and nothing
# about real chips. $CHIP is a folder: `mode` in it says how the chip behaves, and `log` gets a line for each stream.
real=$(PATH=${PATH#*:} command -v ffmpeg); mode=$(cat "$CHIP/mode"); chip=; vulkan=; hybrid=; overlay=; stream=; out=()
while (($#)); do
  case $1 in
    -init_hw_device) [[ $2 == "vaapi=chip:$CHIP/renderD128" || $2 == "drm=card:$CHIP/renderD128" || $2 == "vaapi=chip@card" || $2 == "vulkan=draw@card" ]] || exit 1; chip=1; [[ $2 == "vulkan=draw@card" ]] && vulkan=1; shift ;;
    -filter_hw_device | -hwaccel_device) [[ $2 == chip || $2 == draw ]] || exit 1; shift ;;
    -hwaccel | -hwaccel_output_format) [[ $2 == vaapi ]] || exit 1; shift ;;
    h264_vaapi) [[ $chip ]] || exit 1; out+=(libx264 -preset ultrafast -sc_threshold 0) ;;
    -rc_mode | -qp) shift ;;
    -vf | -filter_complex)
      v=$2
      [[ $v == *overlay_vaapi=* ]] && overlay=1
      [[ $chip && $v == *lut3d=* ]] && hybrid=1
      v=${v//format=nv12|vaapi,hwupload,/}
      v=${v//format=p010|vaapi,hwupload=derive_device=vaapi,/}
      v=${v//format=p010|vaapi,hwupload,/}
      v=${v//deinterlace_vaapi=auto=1/bwdif=mode=send_frame:deint=interlaced}
      v=${v//scale_vaapi=/scale=}
      v=${v//:format=nv12/,format=yuv420p}
      v=${v//:format=p010,hwdownload,format=p010,hwupload,libplacebo=format=nv12:tonemapping=bt.2390:peak_detect=false:color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,hwdownload,format=nv12,hwupload=derive_device=vaapi/,format=yuv420p}
      v=${v//:format=p010,hwdownload,format=p010,hwupload,libplacebo=format=nv12:tonemapping=bt.2390:peak_detect=false:color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,hwdownload,format=nv12/,format=yuv420p}
      v=${v//:format=p010,hwdownload,format=p010/}
      v=${v//,format=bgra,hwupload/}
      v=${v//overlay_vaapi=/overlay=}
      v=${v//,format=nv12,hwupload=derive_device=vaapi/,format=yuv420p}
      v=${v//,format=nv12,hwupload/,format=yuv420p}
      out+=("$1" "$v"); shift ;;
    segment) stream=1; [[ $chip && $mode == stops ]] && out=("${out[@]::${#out[@]}-1}" -t 3.5 -f); out+=(segment) ;;
    *) out+=("$1") ;;
  esac
  shift
done
if [[ $stream ]]; then
  if [[ $vulkan ]]; then echo vulkan >> "$CHIP/log"
  elif [[ $hybrid ]]; then echo hybrid >> "$CHIP/log"
  elif [[ $overlay ]]; then echo chip-overlay >> "$CHIP/log"
  elif [[ $chip ]]; then echo chip >> "$CHIP/log"
  else echo software >> "$CHIP/log"
  fi
fi
[[ $chip && " ${out[*]}" == *"_vaapi"* || $chip && " ${out[*]}" == *"libplacebo"* ]] && { echo "an option that the stand-in doesn't know: ${out[*]}" >&2; exit 1; }
if [[ $chip ]]; then
  case $mode in
    novulkan) if [[ $vulkan ]]; then echo 'Failed to initialise Vulkan connection: -1.' >&2; exit 1; fi ;;
    refuses) echo 'Failed to initialise VAAPI connection: -1 (unknown libva error).' >&2; exit 1 ;;
    hangs) exec sleep 60 ;;
    stops) "$real" "${out[@]}"; exit 1 ;;
  esac
fi
exec "$real" "${out[@]}"
