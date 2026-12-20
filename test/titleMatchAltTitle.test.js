'use strict';
// castletv 1384528 (review 2026-12-20): the catalogue lists
// "O.M Operation Mole (Udhiram: The Blood Wood)", TMDB says
// "O.M: Operation Mole". findTitleMatch returned null: 4 misses since deploy.
const { test } = require('node:test');
const assert = require('node:assert');
const tm = require('../utils/titleMatch');

test('a trailing bracketed alternate title is ignored for the match', () => {
    const row = { title: 'O.M Operation Mole (Udhiram: The Blood Wood)' };
    assert.equal(tm.findTitleMatch([row], 'O.M: Operation Mole'), row);
});

test('the bracket-stripped pass does not match different films', () => {
    // The bracket is not the film; only the title outside it counts.
    assert.equal(tm.findTitleMatch([{ title: 'Udhiram (O.M Operation Mole)' }], 'O.M: Operation Mole'), null);
    // A different part outside the bracket stays a different film.
    assert.equal(tm.findTitleMatch([{ title: 'O.M Operation Mole 2 (Udhiram: The Blood Wood)' }], 'O.M: Operation Mole'), null);
    assert.equal(tm.findTitleMatch([{ title: 'Operation Mole (Udhiram)' }], 'O.M: Operation Mole'), null);
    // A request for the longer title is not answered by the bare one.
    assert.equal(tm.findTitleMatch([{ title: 'Mole (Blood Wood)' }], 'Operation Mole'), null);
});

test('a bracket that holds a year is kept', () => {
    assert.equal(tm.stripTrailingAltTitle('Kaithi (2019)'), 'Kaithi (2019)');
    assert.equal(tm.stripTrailingAltTitle('Kaithi (Tamil, 2019)'), 'Kaithi (Tamil, 2019)');
    assert.equal(tm.stripTrailingAltTitle('O.M Operation Mole (Udhiram: The Blood Wood)'), 'O.M Operation Mole');
    assert.equal(tm.stripTrailingAltTitle('(Untitled)'), '(Untitled)', 'nothing left outside the bracket: unchanged');
});
