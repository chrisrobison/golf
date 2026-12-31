// Download with retries, for the slow public map and elevation servers. Works in Node and browsers.
// cache: optional { get(key) -> bytes | null, set(key, bytes) }.
export async function fetchRetry(urls, { method = 'GET', body, headers, key, cache, valid, tries = 6, wait = 4000, log = () => {}, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const list = [urls].flat();
  const id = key ?? `${method} ${list[0]} ${body ?? ''}`;
  const hit = await cache?.get(id);
  if (hit) return hit;
  let last;
  for (let n = 0; n < tries; n++) {
    const url = list[n % list.length];
    try {
      const res = await fetchFn(url, { method, body, headers, signal: AbortSignal.timeout(120000) });
      if (!res.ok) {
        last = new Error(`HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) n = tries; // our mistake
      } else {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!valid || valid(bytes)) {
          await cache?.set(id, bytes);
          return bytes;
        }
        last = new Error('the server sent an unusable reply');
      }
    } catch (e) {
      last = e;
    }
    if (n < tries - 1) {
      log(`${new URL(url).host}: ${last.message}; retrying (${n + 1}/${tries - 1})`);
      await sleep(wait * Math.min(5, n + 1));
    }
  }
  throw new Error(`Download failed: ${last.message}`);
}
