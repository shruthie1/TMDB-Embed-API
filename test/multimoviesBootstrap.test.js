'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../lib/media/vidboltProtocol');

// The MultiMovies resolver that sent the token was removed after 67612af (the engine runs the record);
// the token reader it used stays.
test('parse only an issued JSON string; reject empty, malformed and header-injection values', () => {
    assert.equal(protocol.tokenFromHtml('window.__vbTok="fresh.token";'), 'fresh.token');
    for (const text of ['window.__vbTok="";', 'window.__vbTok=makeToken();', 'window.__vbTok="bad\\r\\nheader";', 'window.__vbTok="unterminated', '<html>legacy</html>'])
        assert.equal(protocol.tokenFromHtml(text), null);
});
