// Plays films in the <video> element under the canvas, as the app asks, and says where they are.
import { rate } from './rate.js'
const FILM = 2_000_000_000 // `FILM` in app/player.blood

// What this browser can decode, as Jellyfin's DeviceProfile. It is asked, never guessed from its name.
export function abilities() {
  const v = document.createElement('video'), sure = t => v.canPlayType(t) === 'probably'
  const video = { h264: 'avc1.640028', hevc: 'hvc1.1.6.L120.90', av1: 'av01.0.08M.08', vp9: 'vp09.00.40.08', vp8: 'vp8' }
  const audio = { aac: 'mp4a.40.2', mp3: 'mp3', ac3: 'ac-3', eac3: 'ec-3', flac: 'flac', opus: 'opus', vorbis: 'vorbis' }
  // In Matroska, browsers name H.264 as they do in MP4 but accept fewer kinds of sound.
  const boxes = { 'mp4,m4v,mov': 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' }
  const can = (type, codecs) => Object.keys(codecs).filter(c => sure(`${type}; codecs="${codecs[c]}"`))
  const direct = Object.entries(boxes).map(([Container, type]) => ({ Container, Type: 'Video', VideoCodec: can(type, video).join(), AudioCodec: can(type, audio).join() })).filter(p => p.VideoCodec)
  for (const [Container, type] of [['mp3', 'audio/mpeg'], ['flac', 'audio/flac']]) {
    if (v.canPlayType(type)) direct.push({ Type: 'Audio', Container, AudioCodec: Container })
  }
  // More than 8 bits a colour is a different decoder.
  const deep = { h264: 'avc1.6e0028', hevc: 'hvc1.2.4.L120.90', av1: 'av01.0.08M.10', vp9: 'vp09.02.40.10' }
  const flat = Object.keys(deep).filter(c => !sure(`video/mp4; codecs="${deep[c]}"`)).join()
  // A browser may decode 10 bits and still show an HDR film pale on an ordinary screen.
  const hdr = matchMedia('(dynamic-range: high), (video-dynamic-range: high)').matches
  const h264 = sure('video/mp4; codecs="avc1.640034"') ? '52' : '41'
  // What a stream can bring as it is in the file, in pieces of MP4. `hls.js` hands them to the browser this way.
  const source = self.ManagedMediaSource ?? self.MediaSource, takes = c => source?.isTypeSupported(`video/mp4; codecs="${c}"`)
  const newer = ['av1', 'hevc', 'vp9'].filter(c => takes(video[c])).join(), sounds = ['aac', 'ac3', 'eac3', 'flac', 'opus'].filter(c => takes(audio[c])).join()
  const stream = { Type: 'Video', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }
  return {
    // `hls.js` shows each piece at the time that is written in it, wherever the playlist says that it begins.
    Name: 'Peebee Web', GoesByPieceTimes: !!source && !v.webkitSetPresentationMode, DirectPlayProfiles: direct,
    TranscodingProfiles: [...(newer ? [{ ...stream, Container: 'mp4', VideoCodec: newer, AudioCodec: sounds }] : []), { ...stream, Container: 'ts', VideoCodec: 'h264', AudioCodec: 'aac' }],
    CodecProfiles: [
      ...(hdr ? [] : [{ Type: 'Video', Conditions: [{ Condition: 'Equals', Property: 'VideoRangeType', Value: 'SDR', IsRequired: false }] }]),
      // A browser plays a file's first sound and offers no other.
      { Type: 'VideoAudio', Conditions: [{ Condition: 'Equals', Property: 'IsSecondaryAudio', Value: 'false', IsRequired: false }] },
      { Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoLevel', Value: h264, IsRequired: false },
        // Browsers show both halves of such a picture at once, so moving things have ragged edges.
        { Condition: 'NotEquals', Property: 'IsInterlaced', Value: 'true', IsRequired: false }] },
      ...(flat ? [{ Type: 'Video', Codec: flat, Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false }] }] : []),
    ],
    // Request text tracks separately so the player can position them.
    SubtitleProfiles: ['vtt', 'ass', 'ssa'].map(Format => ({ Format, Method: 'External' })),
  }
}

// `hear` gets the app's events. The jobs are the app's `Do`s of the same names.
export function player(v, hear) {
  let on = false, hls = null, over = false, turn = 0, late = 0, alarm = 0, patience = 0, times = 0, alert = -1, start = 0
  // Until the film is open the element says 0, whatever was asked of it.
  const at = () => v.readyState ? v.currentTime : start
  const buffered = () => {
    if (!on) return
    const ranges = v.buffered, t = at()
    let end = 0
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= t && t < ranges.end(i)) end = ranges.end(i)
    hear({ Buffered: { end } })
  }
  for (const event of ['progress', 'seeked', 'playing']) v.addEventListener(event, buffered)
  const say = now => { if (on) hear({ Media: { now, at: at() } }) }
  const state = () => v.ended ? 'Ended' : v.paused ? 'Paused' : late === -1 ? 'Waiting' : 'Playing'
  let stallTimer = 0, waitingAt = -1
  const cancelStall = () => { if (stallTimer) { clearTimeout(stallTimer); stallTimer = 0 } }
  const ready = () => { cancelStall(); waitingAt = -1; clearTimeout(late); late = 0 }
  const running = () => on && !v.paused && !v.seeking && !v.ended && !v.error
  // Firefox sometimes says only "stalled", while there is still film in hand.
  // Give the last pictures time to play. A slow download alone isn't a wait.
  function stalled() {
    if (hls || late || !running()) return
    cancelStall()
    stallTimer = setTimeout(() => {
      stallTimer = 0
      if (late || !running()) return
      const t = v.currentTime, b = v.buffered
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.25) return
      waitingAt = t; late = -1; say('Waiting')
    }, 1000)
  }
  // A short gap, as after a jump, isn't worth a word on the screen.
  const wait = () => { if (on && !late) late = setTimeout(() => { late = -1; if (!v.paused) say('Waiting') }, 500) }
  function ring() {
    clearTimeout(alarm); alarm = 0
    if (alert < 0 || v.paused || !on || !(v.playbackRate > 0)) return
    const left = alert - at()
    if (left <= 0) { alert = -1; say(state()) } else alarm = setTimeout(ring, Math.min(left / v.playbackRate * 1000 + 1, 2147483647))
  }
  function clear() {
    on = false; turn++; alert = -1; ready(); clearTimeout(alarm); clearTimeout(patience); times = 0
    hls?.destroy(); hls = null; over = false
    v.pause(); v.removeAttribute('src'); v.load()
  }
  const go = () => v.play().catch(e => { if (e.name === 'NotAllowedError') say('Paused') }) // Other failures come as `error`.
  v.addEventListener('playing', () => { ready(); say('Playing'); ring() })
  v.addEventListener('stalled', stalled)
  v.addEventListener('progress', cancelStall)
  for (const e of ['pause', 'seeking']) v.addEventListener(e, () => { if (waitingAt >= 0) ready(); else cancelStall() })
  v.addEventListener('timeupdate', () => {
    if (!running()) return
    if (stallTimer) stalled()
    // There needn't be a "playing" either. Bytes arriving aren't enough.
    if (waitingAt >= 0 && v.currentTime > waitingAt) { ready(); ring() }
    if (late !== -1) say('Playing')
  })
  v.addEventListener('pause', () => { if (!v.ended) say('Paused') })
  v.addEventListener('seeked', () => { if (v.paused && !v.ended) say('Paused') })
  v.addEventListener('waiting', () => { wait(); finish() })
  v.addEventListener('ended', () => say('Ended'))
  v.addEventListener('error', () => { if (v.error) say('Failed') })
  // Nothing comes after what is loaded, and that has been shown.
  const finish = () => { if (over && on && !v.paused && v.readyState < 3) { over = false; say('Ended') } }
  const jobs = {
    async Play({ url, hls: list, at, going }) {
      clear(); on = true; start = at; wait()
      const mine = turn
      // Chrome can play a playlist by itself, and starts a film sooner than `hls.js`. But a jump first waits for the
      // piece that is on its way, which takes long if it has to be encoded. Safari does it well, and only that way
      // can the film go on on a television. For pieces of MP4 it was `hls.js` and not the browser that said yes, in
      // `abilities`.
      const own = v.canPlayType('application/vnd.apple.mpegurl') && !/[?&]SegmentContainer=mp4\b/.test(url) && (v.webkitSetPresentationMode || /[?&]VideoCodec=copy\b(?!.*&Rough=1\b)/.test(url))
      if (!list || own) {
        v.src = url
        if (at > 0) v.currentTime = at
      } else {
        // Only fetched when it is needed.
        const Hls = await import('./hls.js').then(m => m.default, () => null)
        if (mine !== turn) return
        if (!Hls?.isSupported()) return say('Failed')
        const follow = rate(), have = () => { for (let i = 0; i < v.buffered.length; i++) if (v.currentTime >= v.buffered.start(i) - 0.1 && v.currentTime < v.buffered.end(i)) return v.buffered.end(i) - v.currentTime; return 0 }
        // With minutes of film in hand, a better quality would be seen only after all of that.
        hls = new Hls({ startPosition: start, ...(/&Follows=1\b/.test(url) && { maxMaxBufferLength: 30, xhrSetup: (x, piece) => { const other = follow.address(piece, have()); if (other !== piece) x.open('GET', other, true) } }) })
        // A server that can't convert the film says 500 each time, and 404 if its file is gone. By itself this would
        // go on asking for a minute, while the person waits. A connection that is gone may well come back, though.
        let refused = 0, last = -1
        hls.on(Hls.Events.FRAG_LOADED, (_, e) => {
          refused = 0
          clearTimeout(patience)
          const { loading, total } = e.frag.stats; follow.came(total, loading.end - loading.first)
          // Jellyfin gives a piece with nothing in it instead, as often as it is asked.
          times = e.frag.sn === last ? times + 1 : 0; last = e.frag.sn
          if (times === 3) { over = true; hls.stopLoad(); if (mine === turn) finish() }
          // The film ended before its header said so. `hls.js` would ask for every place up to there, and never finish.
          if (e.networkDetails?.getResponseHeader?.('X-Film-Over')) { over = true; hls.stopLoad(); setTimeout(() => { if (mine === turn) finish() }, 500) }
        })
        hls.on(Hls.Events.ERROR, (_, e) => {
          const httpErr = e.response?.code >= 400
          if (e.fatal || httpErr && ++refused === 3) {
            clearTimeout(patience); patience = 0
            hls?.stopLoad()
            return say('Failed')
          }
          // Jellyfin says so once, and doesn't answer when it is asked again.
          if (httpErr && refused === 1) { clearTimeout(patience); patience = setTimeout(() => { if (mine === turn) { hls?.stopLoad(); say('Failed') } }, 6000) }
        })
        hls.loadSource(url); hls.attachMedia(v)
      }
      if (going) go()
    },
    Pause() { v.pause() },
    Resume() { go() },
    Seek({ at }) {
      start = at; alert = -1; clearTimeout(alarm); clearTimeout(patience); times = 0
      // Nobody needs the piece that is on its way any more. While the place is loaded already, there is nothing to hurry.
      const held = Array.from({ length: v.buffered.length }, (_, i) => i).some(i => at >= v.buffered.start(i) && at < v.buffered.end(i) - 0.1)
      const again = hls?.levels.length && (!held || over); over = false
      // Until the list is here there is nothing else to stop, and it wouldn't be asked for again.
      if (again) hls.stopLoad(); else if (hls) hls.config.startPosition = at
      v.currentTime = at
      if (again) hls.startLoad(at)
    },
    Alert({ at }) { alert = at; ring() },
    Volume({ level }) { if (Number.isFinite(level)) v.volume = Math.min(Math.max(level, 0), 1) },
    // Opening a film sets it back to the usual one, which is this.
    Speed({ rate }) { if (Number.isFinite(rate) && rate > 0) { v.defaultPlaybackRate = v.playbackRate = rate; ring() } },
    Stop: clear,
  }
  /// Puts the picture where the app left room for it.
  function place(surfaces) {
    const s = surfaces?.find(s => s.slotId === FILM && s.visible)
    if (v.hidden !== !s) v.hidden = !s
    if (s) { const [x, y, w, h] = s.rect, css = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`; if (v.style.cssText !== css) v.style.cssText = css }
  }
  let moved = 0
  // Browsers only allow it right after a press, and some never.
  jobs.FullScreen = ({ on }) => (on ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => hear({ FullScreen: { on: !!document.fullscreenElement } }))
  addEventListener('fullscreenchange', () => hear({ FullScreen: { on: !!document.fullscreenElement } }))
  const stir = () => { const now = performance.now(); if (!v.hidden && now - moved > 500) { moved = now; hear('Moved') } }
  for (const e of ['pointermove', 'keydown']) addEventListener(e, stir)
  // A finger that taps doesn't move. The app has to know of it before the host does.
  addEventListener('pointerdown', e => { if (!v.hidden && e.pointerType !== 'mouse') hear('Touched') }, true)
  // What the lock screen, a headset and the media keys see. The browser shows it, and tells what is pressed.
  const session = navigator.mediaSession, press = what => hear({ Remote: { press: what } })
  const presses = {
    play: () => press('Play'), pause: () => press('Pause'), stop: () => press('Stop'),
    seekbackward: e => press({ Skip: { by: -(e.seekOffset || 10) } }), seekforward: e => press({ Skip: { by: e.seekOffset || 10 } }),
    seekto: e => { if (Number.isFinite(e?.seekTime)) press({ Seek: { to: e.seekTime } }) },
  }
  let about = null
  function where() {
    if (!about || !(about.length > 0)) return
    try { session.setPositionState({ duration: about.length, playbackRate: v.playbackRate, position: Math.min(Math.max(at(), 0), about.length) }) } catch { /* Some have no such thing. */ }
  }
  function tell(film) {
    if (!session) return
    if (film?.title !== about?.title || film?.poster !== about?.poster) {
      session.metadata = film && new MediaMetadata({ title: film.title, artist: film.by, artwork: film.poster ? [{ src: film.poster }] : [] })
      // One that this browser doesn't know is an error.
      for (const [name, fn] of Object.entries(presses)) try { session.setActionHandler(name, film ? fn : null) } catch { /* Then it has no such button. */ }
    }
    about = film
    session.playbackState = !film ? 'none' : film.going ? 'playing' : 'paused'
    where()
  }
  if (session) for (const e of ['playing', 'pause', 'seeked', 'durationchange', 'ratechange']) v.addEventListener(e, where)
  // On an iPhone this changes nothing: only its own buttons do.
  v.volume = 0.5
  const loud = v.volume === 0.5
  v.volume = 1
  return { jobs, place, tell, loud, shown: () => !v.hidden }
}
