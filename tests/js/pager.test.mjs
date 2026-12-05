// The dashboard pager: which dashboard is next/previous, the two-finger drag intent, and
// whether a released drag commits or springs back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neighbourDashboard, pagerIntent, pagerSettle } from '../../app/ui/js/pager.js';

const DASH = { main: {}, photos: {}, work: {}, claude: {} };

test('neighbourDashboard: id order, wrapping, claude skipped, from the shown dashboard', () => {
  assert.equal(neighbourDashboard(DASH, 'main', 'next'), 'photos');
  assert.equal(neighbourDashboard(DASH, 'work', 'next'), 'main', 'wraps');
  assert.equal(neighbourDashboard(DASH, 'main', 'prev'), 'work', 'wraps back');
  assert.equal(neighbourDashboard(DASH, 'nope', 'next'), 'main', 'unknown current: the first');
  assert.equal(neighbourDashboard({ main: {} }, 'main', 'next'), null, 'nowhere to go');
  assert.equal(neighbourDashboard({}, 'main', 'next'), null);
});

test('pagerIntent: horizontal two-finger travel past a small slop', () => {
  assert.equal(pagerIntent(5, 2), null, 'not yet');
  assert.equal(pagerIntent(-20, 4), 'next', 'fingers moving left bring in the next one');
  assert.equal(pagerIntent(20, -3), 'prev');
  assert.equal(pagerIntent(14, 30), 'none', 'mostly vertical: not a page drag');
});

test('pagerSettle: commit past a third of the width, or on a quick flick', () => {
  assert.equal(pagerSettle({ dx: -300, width: 800, velocity: 0 }), 'commit');
  assert.equal(pagerSettle({ dx: -200, width: 800, velocity: 0 }), 'cancel');
  assert.equal(pagerSettle({ dx: -120, width: 800, velocity: -0.8 }), 'commit', 'flick');
  assert.equal(pagerSettle({ dx: -120, width: 800, velocity: 0.8 }), 'cancel', 'flicked back');
  assert.equal(pagerSettle({ dx: 400, width: 800, velocity: 0, dir: 'prev' }), 'commit');
  assert.equal(pagerSettle({ dx: 400, width: 800, velocity: 0, dir: 'next' }), 'cancel', 'dragged the wrong way');
});
