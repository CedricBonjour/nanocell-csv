const SHARE_CACHE_NAME = 'nanocell-share-target';
const SHARE_CACHE_KEY = '/__shared_csv__';

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (request.method === 'GET' && url.pathname.endsWith('/app/home.html')) {
    event.respondWith(Response.redirect(`/app/${url.search}`, 301));
    return;
  }

  if (request.method !== 'POST') return;

  const isSharePath =
    url.pathname === '/app/' ||
    url.pathname === '/app' ||
    url.pathname.endsWith('/app/index.html') ||
    url.pathname.endsWith('/app/home.html');
  if (!isSharePath || !url.searchParams.has('share-target')) {
    return;
  }

  event.respondWith((async () => {
    try {
      const formData = await request.formData();
      const sharedFile = formData.get('file');
      const cache = await caches.open(SHARE_CACHE_NAME);

      if (sharedFile && typeof sharedFile === 'object' && typeof sharedFile.arrayBuffer === 'function') {
        const fileName = sharedFile.name || 'shared.csv';
        const mimeType = sharedFile.type || 'text/csv';
        const lastModified = String(sharedFile.lastModified || Date.now());
        await cache.put(
          SHARE_CACHE_KEY,
          new Response(sharedFile, {
            headers: {
              'Content-Type': mimeType,
              'X-Nanocell-Filename': encodeURIComponent(fileName),
              'X-Nanocell-Last-Modified': lastModified,
            },
          })
        );
      } else {
        const text = formData.get('text') || formData.get('url') || '';
        const title = formData.get('title') || 'shared.csv';
        if (text) {
          const safeName = /\.(csv|tsv|txt)$/i.test(String(title)) ? String(title) : 'shared.csv';
          await cache.put(
            SHARE_CACHE_KEY,
            new Response(String(text), {
              headers: {
                'Content-Type': 'text/csv;charset=utf-8',
                'X-Nanocell-Filename': encodeURIComponent(safeName),
                'X-Nanocell-Last-Modified': String(Date.now()),
              },
            })
          );
        }
      }
    } catch (err) {
      console.error('Failed to process Web Share Target payload:', err);
    }

    return Response.redirect('/app/?shared=1', 303);
  })());
});
