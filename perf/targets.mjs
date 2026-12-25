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
