'use strict';
// Run an Express-style (req, res) route in process and get its answer back as
// { status, headers, body }. Used by the web's own streams backend
// (lib/web/ownStreams.js) to call the /api/streams routes without HTTP.
//
// The request carries only what those routes read: params, query, protocol
// and the Host header (publicBase). `opts` is passed as the route's third
// argument.

function callRoute(handler, { params = {}, query = {}, host = 'localhost', protocol = 'http', headers = {} } = {}, opts) {
  return new Promise((resolve, reject) => {
    const out = { status: 200, headers: {} };
    let sent = false;
    const reqHeaders = { ...headers, host };
    const req = {
      params, query, protocol, headers: reqHeaders,
      // In process only (no HTTP request carries it): the answer keeps internal
      // row markers for the caller to read and strip (lib/web/ownStreams.js).
      keepInternal: true,
      get(name) { return reqHeaders[String(name).toLowerCase()]; },
    };
    const res = {
      status(code) { out.status = code; return res; },
      set(name, value) { out.headers[String(name).toLowerCase()] = String(value); return res; },
      json(body) {
        if (!sent) { sent = true; out.body = body; resolve(out); }
        return res;
      },
    };
    Promise.resolve()
      .then(() => handler(req, res, opts))
      .then(() => { if (!sent) reject(new Error('route sent no answer')); }, (e) => { if (!sent) reject(e); });
  });
}

module.exports = { callRoute };
