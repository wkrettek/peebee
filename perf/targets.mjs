// What SPEC.md's PERF lines mean in numbers. `v` is a result, `f` its floor. A target is where we
// aim first, not where we stop: when one is met, tighten it towards the floor.
export const TARGETS = [
  { id: 'PERF-1', what: 'start, ms', key: 'start_ms', limit: () => 50 },
  { id: 'PERF-2', what: 'idle memory, MB', key: 'memory_idle_mb', limit: () => 15 },
  { id: 'PERF-3', what: 'memory after load, MB', key: 'memory_loaded_mb', limit: () => 30 },
  { id: 'PERF-3', what: 'memory streaming, MB', key: 'memory_streaming_mb', limit: () => 30 },
  { id: 'PERF-4', what: 'idle CPU, ms per minute', key: 'idle_cpu_ms_per_min', limit: () => 1 },
  { id: 'PERF-4', what: 'idle wake-ups per second', key: 'idle_wakeups_per_s', limit: () => 0.1 },
  ...['item', 'list100', 'search', 'latest'].flatMap(n => [
    { id: 'PERF-5', what: `${n}, answers per second`, key: `${n}_rps`, limit: f => Math.round(f / 2), more: true },
    { id: 'PERF-6', what: `${n}, slowest 1%, ms`, key: `${n}_p99_ms`, limit: f => +(f * 2).toFixed(2) },
    { id: 'PERF-6', what: `${n}, one at a time, ms`, key: `${n}_alone_p50_ms`, limit: () => 0.2 }]),
  { id: 'PERF-7', what: '50 viewers, MB/s', key: 'stream50_mb_s', limit: f => Math.round(f * 0.9), more: true },
  { id: 'PERF-7', what: 'one download, MB/s', key: 'download_mb_s', limit: f => Math.round(f * 0.9), more: true },
  { id: 'PERF-7', what: 'download CPU, s per GB', key: 'download_cpu_s_per_gb', limit: f => +(f * 1.1).toFixed(3) },
  { id: 'PERF-8', what: 'first scan of 2,000 films, s', key: 'scan_s', limit: () => 1 },
  { id: 'PERF-8', what: 'rescan CPU, s', key: 'rescan_cpu_s', limit: () => 0.05 },
  { id: 'PERF-9', what: 'first picture, encoded, ms', key: 'hls_encode_first_ms', limit: f => Math.round(f * 1.1) },
  { id: 'PERF-9', what: 'seek, copied, ms', key: 'hls_copy_seek_ms', limit: f => f },
  { id: 'PERF-10', what: 'installed size, MB', key: 'install_mb', limit: () => Infinity }, // Only watched. The owner is happy with 13.5.
]

// The web client's. A frame is 17 ms, and times only come in whole frames, so `noise` allows for one.
const FRAME = 17, soon = f => f + FRAME
export const CLIENT_TARGETS = [
  { id: 'PERF-11', what: 'sign-in screen, KB', key: 'start_kb', limit: () => 400 },
  { id: 'PERF-11', what: 'sign-in screen, ms', key: 'start_ms', limit: () => 100, noise: FRAME },
  { id: 'PERF-11', what: 'sign-in screen again, ms', key: 'start_again_ms', limit: () => 70, noise: FRAME },
  { id: 'PERF-12', what: 'opening a library, ms', key: 'library_ms', limit: soon, noise: FRAME },
  { id: 'PERF-12', what: 'opening a film, ms', key: 'film_ms', limit: soon, noise: FRAME },
  { id: 'PERF-12', what: 'going back, ms', key: 'back_ms', limit: soon, noise: FRAME },
  { id: 'PERF-13', what: 'late frames scrolling, %', key: 'scroll_late_percent', limit: () => 1, noise: 1 },
  { id: 'PERF-13', what: 'CPU scrolling, ms', key: 'scroll_cpu_ms', limit: f => Math.round(f * 1.5), noise: 200 },
  { id: 'PERF-14', what: 'memory after scrolling, MB', key: 'memory_mb', limit: f => Math.round(f + 100), noise: 20 },
  { id: 'PERF-14', what: 'memory playing, MB', key: 'play_memory_mb', limit: f => Math.round(f + 100), noise: 20 },
  { id: 'PERF-15', what: 'idle CPU, ms per minute', key: 'idle_cpu_ms_per_min', limit: f => f + 60, noise: 60 },
  { id: 'PERF-16', what: 'first picture, ms', key: 'play_ms', limit: soon, noise: FRAME },
  { id: 'PERF-16', what: 'CPU playing, %', key: 'play_cpu_percent', limit: f => +(f * 1.2).toFixed(1), noise: 1 },
]

// The web client's. A frame is 17 ms, and times only come in whole frames, so `noise` allows for one.
const FRAME = 17, soon = f => f + FRAME
export const CLIENT_TARGETS = [
  { id: 'PERF-11', what: 'sign-in screen, KB', key: 'start_kb', limit: () => 400 },
  { id: 'PERF-11', what: 'sign-in screen, ms', key: 'start_ms', limit: () => 100, noise: FRAME },
  { id: 'PERF-11', what: 'sign-in screen again, ms', key: 'start_again_ms', limit: () => 70, noise: FRAME },
  { id: 'PERF-12', what: 'opening a library, ms', key: 'library_ms', limit: soon, noise: FRAME },
  { id: 'PERF-12', what: 'opening a film, ms', key: 'film_ms', limit: soon, noise: FRAME },
  { id: 'PERF-12', what: 'going back, ms', key: 'back_ms', limit: soon, noise: FRAME },
  { id: 'PERF-13', what: 'late frames scrolling, %', key: 'scroll_late_percent', limit: () => 1, noise: 1 },
  { id: 'PERF-13', what: 'CPU scrolling, ms', key: 'scroll_cpu_ms', limit: f => Math.round(f * 1.5), noise: 200 },
  { id: 'PERF-14', what: 'memory after scrolling, MB', key: 'memory_mb', limit: f => Math.round(f + 100), noise: 20 },
  { id: 'PERF-14', what: 'memory playing, MB', key: 'play_memory_mb', limit: f => Math.round(f + 100), noise: 20 },
  { id: 'PERF-15', what: 'idle CPU, ms per minute', key: 'idle_cpu_ms_per_min', limit: f => f + 60, noise: 60 },
  { id: 'PERF-16', what: 'first picture, ms', key: 'play_ms', limit: soon, noise: FRAME },
  { id: 'PERF-16', what: 'CPU playing, %', key: 'play_cpu_percent', limit: f => +(f * 1.2).toFixed(1), noise: 1 },
]
