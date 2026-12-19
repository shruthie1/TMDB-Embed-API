/**
 * Server layout so this client page is built static on demand (ISR) instead of
 * rendered per request: no params are prebuilt, every id renders once and is
 * then served from the cache. Before this the page and its ?_rsc prefetches were
 * "private, no-cache, no-store" and missed the edge every time (1078 ms MISS).
 * The page reads nothing per request (no cookies, headers or search params);
 * its data comes from client fetches.
 */
export function generateStaticParams() {
  return [];
}

export const dynamicParams = true;

export default function Layout({ children }) {
  return children;
}
