/**
 * The details page Back button (phone and desktop web). Same rule as the
 * remote's Back key in dpad.js: go back when there is a page to go back to,
 * otherwise (opened straight onto a deep link) go Home. Read at click time,
 * never during render, so the server and client markup stay the same.
 */
export function backOrHome(router) {
  if (typeof window !== 'undefined' && window.history.length > 1) router.back();
  else router.push('/');
}
