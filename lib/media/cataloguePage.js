'use strict';
// The catalogue page a linked record asks for a title's server links: the record
// setting `cataloguePage` (fault 5, 2026-12-27), required: no page is a default
// (wave 0 review fix 3). A page gives:
//   label   the name its texts use ("<label> page <path> has no <server> server")
//   finder  { server(title, namePattern, options), _deps: { read } }
//           (lib/linkfinder/multimovies.js is the shape)
//   settings the served config section that holds the page's settings (the app reads it)

const PAGES = Object.freeze({
    multimovies: Object.freeze({ label: 'MultiMovies', settings: 'mmhub', finder: require('../linkfinder/multimovies') }),
});

/** The page named `name`; throws on a missing or unknown name. */
function cataloguePage(name) {
    if (name == null) throw new Error('needs config.cataloguePage');
    const key = String(name);
    if (!Object.hasOwn(PAGES, key)) throw new Error(`unknown catalogue page ${key.slice(0, 40)}`);
    return PAGES[key];
}

module.exports = { cataloguePage, NAMES: Object.keys(PAGES) };
