'use strict';

// Metrics history: the store backend pieces for migration v8 (utils/store.js).
//
//   metrics_minute     one row per minute per provider: call outcomes, rows,
//                      Telugu rows, latency sum and a JSON latency histogram
//                      (lib/metrics/buckets.js) for percentiles.
//   requests_minute    one row per minute: HTTP requests, /api/streams
//                      requests, how many had a Telugu row, memo cache use.
//                      v9 adds telugu_calls (calls with >= 1 Telugu row)
//                      and telugu_hist (their latency); null on older rows.
//   request_title_day  one row per UTC day per title asked for, so
//                      "distinct titles" can be counted over a range.
//
// ts_min is the epoch-ms start of the minute; day is the epoch-ms start of the
// UTC day. Only the SQLite backend keeps history. The JSON fallback answers
// empty and says so (metricsHistory: false): an operator view that silently
// pretended to have history would be worse than one that says it has none.

const { mergeHist } = require('./buckets');

const MINUTE_COLS = ['calls', 'ok', 'empty', 'error', 'timeout', 'streams', 'telugu_rows', 'ms_sum', 'telugu_calls'];
const REQUEST_COLS = ['requests', 'stream_requests', 'telugu_hits', 'cache_hits', 'cache_lookups'];

function metricsSqlite(db) {
    const q = {
        minuteGet: db.prepare('select * from metrics_minute where ts_min=? and provider=?'),
        minutePut: db.prepare(`insert into metrics_minute (ts_min,provider,${MINUTE_COLS.join(',')},hist,telugu_hist)
            values (@ts_min,@provider,${MINUTE_COLS.map((c) => `@${c}`).join(',')},@hist,@telugu_hist)
            on conflict (ts_min,provider) do update set ${MINUTE_COLS.map((c) => `${c}=excluded.${c}`).join(', ')},
             hist=excluded.hist, telugu_hist=excluded.telugu_hist`),
        minuteRange: db.prepare('select * from metrics_minute where ts_min>=? and ts_min<? order by ts_min'),
        minuteRangeFor: db.prepare('select * from metrics_minute where ts_min>=? and ts_min<? and provider=? order by ts_min'),
        reqAdd: db.prepare(`insert into requests_minute (ts_min,${REQUEST_COLS.join(',')})
            values (@ts_min,${REQUEST_COLS.map((c) => `@${c}`).join(',')})
            on conflict (ts_min) do update set ${REQUEST_COLS.map((c) => `${c}=${c}+excluded.${c}`).join(', ')}`),
        reqRange: db.prepare('select * from requests_minute where ts_min>=? and ts_min<? order by ts_min'),
        titleAdd: db.prepare(`insert into request_title_day (day,title,hits) values (?,?,?)
            on conflict (day,title) do update set hits=hits+excluded.hits`),
        titleCount: db.prepare('select count(distinct title) as n from request_title_day where day>=?'),
        pruneMinute: db.prepare('delete from metrics_minute where ts_min<?'),
        pruneReq: db.prepare('delete from requests_minute where ts_min<?'),
        pruneTitle: db.prepare('delete from request_title_day where day<?'),
    };
    // One transaction per flush: read-merge-write keeps a minute that was
    // flushed partially (shutdown, then traffic in the same minute) additive.
    const addMinutes = db.transaction((rows) => {
        for (const r of rows) {
            const prev = q.minuteGet.get(r.ts_min, r.provider);
            const row = { ts_min: r.ts_min, provider: r.provider };
            for (const c of MINUTE_COLS) row[c] = (prev ? prev[c] || 0 : 0) + (r[c] || 0);
            row.hist = JSON.stringify(mergeHist(prev ? safeHist(prev.hist) : null, r.hist));
            row.telugu_hist = JSON.stringify(mergeHist(prev ? safeHist(prev.telugu_hist) : null, r.telugu_hist));
            q.minutePut.run(row);
        }
    });
    const addRequests = db.transaction((rows) => { for (const r of rows) q.reqAdd.run(r); });
    const addTitles = db.transaction((rows) => { for (const r of rows) q.titleAdd.run(r.day, r.title, r.hits); });
    const prune = db.transaction((beforeMin, beforeDay) => q.pruneMinute.run(beforeMin).changes
        + q.pruneReq.run(beforeMin).changes + q.pruneTitle.run(beforeDay).changes);
    return {
        metricsHistory: true,
        metricsMinuteAdd: (rows) => { if (rows.length) addMinutes(rows); },
        metricsMinuteRange: (from, to, provider) => (provider ? q.minuteRangeFor.all(from, to, provider) : q.minuteRange.all(from, to))
            .map((r) => ({ ...r, hist: safeHist(r.hist), telugu_hist: safeHist(r.telugu_hist) })),
        requestsMinuteAdd: (rows) => { if (rows.length) addRequests(rows); },
        requestsMinuteRange: (from, to) => q.reqRange.all(from, to),
        requestTitlesAdd: (rows) => { if (rows.length) addTitles(rows); },
        requestTitlesCount: (sinceDay) => q.titleCount.get(sinceDay).n,
        metricsPrune: (beforeMin, beforeDay) => prune(beforeMin, beforeDay),
    };
}

function metricsJson() {
    return {
        metricsHistory: false,
        metricsMinuteAdd: () => {},
        metricsMinuteRange: () => [],
        requestsMinuteAdd: () => {},
        requestsMinuteRange: () => [],
        requestTitlesAdd: () => {},
        requestTitlesCount: () => 0,
        metricsPrune: () => 0,
    };
}

function safeHist(s) {
    if (Array.isArray(s)) return s;
    try { const v = JSON.parse(s); return Array.isArray(v) ? v : null; } catch { return null; }
}

module.exports = { metricsSqlite, metricsJson, MINUTE_COLS, REQUEST_COLS };
