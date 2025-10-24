const ENABLED = (process.env.METRICS_ENABLED ?? 'true') === 'true'

type Counter = { [k: string]: number }
type HistBucket = { le: number, count: number }
type Hist = { buckets: HistBucket[], count: number, sum: number }

const httpCounter: Counter = {}
const httpDuration: { [route: string]: Hist } = {}

const histBounds = [50, 100, 200, 300, 500, 1000, 2000, 5000] // ms

function ensureHist(key: string): Hist {
  if (!httpDuration[key]) {
    httpDuration[key] = {
      buckets: histBounds.map(le => ({ le, count: 0 })),
      count: 0, sum: 0,
    }
  }
  return httpDuration[key]
}

export function incrHttp(method: string, route: string, status: number) {
  if (!ENABLED) return
  const key = `${method.toUpperCase()} ${route} ${status}`
  httpCounter[key] = (httpCounter[key] ?? 0) + 1
}

export function observeHttpDuration(route: string, ms: number) {
  if (!ENABLED) return
  const h = ensureHist(route)
  h.count += 1
  h.sum += ms
  for (const b of h.buckets) {
    if (ms <= b.le) b.count += 1
  }
}

export function metricsText(): string {
  if (!ENABLED) return '# metrics disabled\n'
  let out = ''
  out += '# HELP http_requests_total Total HTTP requests by method, route, status\n'
  out += '# TYPE http_requests_total counter\n'
  for (const [k, v] of Object.entries(httpCounter)) {
    const [method, route, status] = k.split(' ')
    out += `http_requests_total{method="${method}",route="${route}",status="${status}"} ${v}\n`
  }

  out += '\n# HELP http_request_duration_ms HTTP request duration histogram\n'
  out += '# TYPE http_request_duration_ms histogram\n'
  for (const [route, h] of Object.entries(httpDuration)) {
    for (const b of h.buckets) {
      out += `http_request_duration_ms_bucket{route="${route}",le="${b.le}"} ${b.count}\n`
    }
    out += `http_request_duration_ms_bucket{route="${route}",le="+Inf"} ${h.count}\n`
    out += `http_request_duration_ms_count{route="${route}"} ${h.count}\n`
    out += `http_request_duration_ms_sum{route="${route}"} ${Math.round(h.sum)}\n`
  }
  return out
}
