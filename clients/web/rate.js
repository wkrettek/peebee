// The quality of a film that our server encodes follows the line, as in `source/rate.blood`, which says why (#323). It is
// experimental, and only happens where the address of a piece says `Follows=1`.
const LEAST = 210000, ANY = 32000000 // Bits in a second. The second is for "nobody chose a quality".
const TIGHT = 4, PLENTY = 7 // Seconds of film in hand.
const CALM = 30000, CALMEST = 120000

export function rate() {
  let now = 0, since = 0, calm = CALM, rose = false, last = {}
  const speeds = []
  /// For the next piece, with `have` seconds of film in hand, and never more than `most`.
  function next(most, have, t) {
    if (!now || now > most) { now = most; since = t }
    if (!speeds.length) return now
    // One slow piece counts for more than one fast one.
    const usual = speeds.length / speeds.reduce((sum, s) => sum + 1 / s, 0), slow = Math.min(usual, speeds.at(-1))
    if (have < TIGHT && slow < now * 1.1 && now / 2 >= LEAST) {
      if (rose && t - since < calm) calm = Math.min(calm * 2, CALMEST)
      do now /= 2; while (now > slow / 2 && now / 2 >= LEAST)
      since = t; rose = false
    } else if (have >= PLENTY && now * 2 <= most && t - since >= calm && usual / 2 >= now * 2) {
      do now *= 2; while (now * 2 <= most && usual / 2 >= now * 2)
      since = t; rose = true
    }
    return now
  }
  return {
    /// The address to ask for instead of `url`. Asked for again, a piece is the same.
    address(url, have) {
      if (!/&Follows=1\b/.test(url)) return url
      const [, name] = /\/hls1\/main\/([^?]+)/.exec(url) ?? []
      if (!name) return url
      if (last.name !== name) {
        const most = +/[?&]VideoBitrate=(\d+)/.exec(url)?.[1] || ANY, before = now, chosen = Math.floor(next(most, have, performance.now()))
        const replaced = /[?&]VideoBitrate=\d+/.test(url) ? url.replace(/([?&])VideoBitrate=\d+/, `$1VideoBitrate=${chosen}`) : `${url}&VideoBitrate=${chosen}`
        last = { name, url: `${chosen === most ? url : replaced}${before && before !== now ? '&Joined=1' : ''}` }
      }
      return last.url
    },
    /// So many bytes came in so many milliseconds. Few of them say nothing about how fast the line is.
    came(bytes, ms) { if (Number.isFinite(bytes) && Number.isFinite(ms) && bytes >= 16384) { speeds.push(bytes * 8000 / Math.max(ms, 1)); if (speeds.length > 12) speeds.shift() } },
  }
}
