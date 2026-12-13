import { ProviderError } from '../lib/http.js';

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };

function clean(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeDdgLink(href) {
  if (!href) return '';
  try {
    if (href.startsWith('//duckduckgo.com/l/')) {
      const url = new URL(`https:${href}`);
      return url.searchParams.get('uddg') || href;
    }
    if (href.startsWith('/l/')) {
      const url = new URL(`https://duckduckgo.com${href}`);
      return url.searchParams.get('uddg') || href;
    }
  } catch {
    return href;
  }
  return href;
}

export function createSearchProvider(config) {
  const mock = Boolean(config.devMock);
  const name = mock
    ? 'mock'
    : config.search.tavilyKey
    ? 'tavily'
    : config.search.braveKey
      ? 'brave'
      : config.search.serpapiKey
        ? 'serpapi'
        : 'duckduckgo';

  async function viaTavily(query, max) {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: config.search.tavilyKey,
        query,
        max_results: max,
        search_depth: 'basic',
        include_answer: false,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ProviderError('search', `Tavily search failed (${res.status}): ${text.slice(0, 160)}`, {
        status: 502,
        code: 'search_failed',
        hint: 'Check TAVILY_API_KEY.',
      });
    }
    const payload = await res.json();
    return (payload.results || []).map((r) => ({
      title: r.title || r.url,
      url: r.url,
      snippet: clean(r.content || '').slice(0, 400),
      source: 'tavily',
    }));
  }

  async function viaBrave(query, max) {
    const res = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}`,
      {
        headers: { 'X-Subscription-Token': config.search.braveKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!res.ok) {
      throw new ProviderError('search', `Brave search failed (${res.status}).`, {
        status: 502,
        code: 'search_failed',
        hint: 'Check BRAVE_SEARCH_API_KEY.',
      });
    }
    const payload = await res.json();
    return (payload.web?.results || []).slice(0, max).map((r) => ({
      title: clean(r.title),
      url: r.url,
      snippet: clean(r.description || '').slice(0, 400),
      source: 'brave',
    }));
  }

  async function viaSerpApi(query, max) {
    const url = `https://serpapi.com/search.json?engine=google&num=${max}&q=${encodeURIComponent(query)}&api_key=${config.search.serpapiKey}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!res.ok) {
      throw new ProviderError('search', `SerpAPI search failed (${res.status}).`, {
        status: 502,
        code: 'search_failed',
        hint: 'Check SERPAPI_API_KEY.',
      });
    }
    const payload = await res.json();
    return (payload.organic_results || []).slice(0, max).map((r) => ({
      title: clean(r.title),
      url: r.link,
      snippet: clean(r.snippet || '').slice(0, 400),
      source: 'serpapi',
    }));
  }

  async function viaDuckDuckGo(query, max) {
    let html = '';
    try {
      const res = await fetch(`${config.search.ddgBase}/html/?q=${encodeURIComponent(query)}&kl=wt-wt`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          Accept: 'text/html',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) html = await res.text();
    } catch {
      html = '';
    }

    const results = [];
    const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippetRe = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippets = [];
    let sm;
    while ((sm = snippetRe.exec(html))) snippets.push(clean(sm[1]));
    let lm;
    let index = 0;
    while ((lm = linkRe.exec(html)) && results.length < max) {
      const url = decodeDdgLink(lm[1]);
      const title = clean(lm[2]);
      if (!url.startsWith('http') || !title) continue;
      results.push({ title, url, snippet: snippets[index] || '', source: 'duckduckgo' });
      index += 1;
    }
    if (results.length) return results;

    // Keyless fallback: Wikipedia summary keeps live research useful when DDG is blocked.
    try {
      const wiki = await fetch(
        `${config.search.wikiBase}/api/rest_v1/page/summary/${encodeURIComponent(query)}`,
        { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) },
      );
      if (wiki.ok) {
        const page = await wiki.json();
        if (page.extract) {
          return [
            {
              title: page.title,
              url: page.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(query)}`,
              snippet: clean(page.extract).slice(0, 500),
              source: 'wikipedia',
            },
          ];
        }
      }
    } catch {
      /* ignored: handled by the caller's empty-result branch */
    }
    return [];
  }

  async function search(query, { max = 6 } = {}) {
    const q = String(query || '').trim().slice(0, 300);
    if (!q) throw new ProviderError('search', 'A research query is required.', { status: 400, code: 'invalid_query' });
    if (mock) {
      return {
        query: q,
        provider: 'mock',
        results: [
          {
            title: `Mock source for ${q}`,
            url: 'https://example.com/mock-source',
            snippet: 'Deterministic mock search result used by the NexusPro regression test.',
            source: 'mock',
          },
        ],
        retrievedAt: new Date().toISOString(),
      };
    }
    let results = [];
    if (name === 'tavily') results = await viaTavily(q, max);
    else if (name === 'brave') results = await viaBrave(q, max);
    else if (name === 'serpapi') results = await viaSerpApi(q, max);
    else results = await viaDuckDuckGo(q, max);

    results = results.filter((r) => r.url && r.title).slice(0, max);
    if (!results.length) {
      throw new ProviderError(
        'search',
        'No live results could be retrieved for this query.',
        {
          status: 502,
          code: 'no_results',
          hint: name === 'duckduckgo'
            ? 'The keyless search endpoint returned nothing (it can be rate limited from servers). Add TAVILY_API_KEY or BRAVE_SEARCH_API_KEY for reliable live research.'
            : 'Try a different query.',
        },
      );
    }
    return { query: q, provider: name, results, retrievedAt: new Date().toISOString() };
  }

  async function verify() {
    if (mock) {
      return { status: 'ok', detail: 'Deterministic mock search provider (DEV_MOCK_PROVIDERS).', cause: '', action: '' };
    }
    if (name === 'duckduckgo') {
      return {
        status: 'ok',
        detail: 'Keyless DuckDuckGo + Wikipedia search; no search key configured.',
        cause: '',
        action: 'Optional: add TAVILY_API_KEY for higher-volume live search.',
      };
    }
    if (name === 'serpapi') {
      return { status: 'ok', detail: 'SerpAPI key configured (no free probe endpoint).', cause: '', action: '' };
    }
    try {
      const res =
        name === 'tavily'
          ? await fetch('https://api.tavily.com/search', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                api_key: config.search.tavilyKey,
                query: 'NexusPro connectivity check',
                max_results: 1,
                search_depth: 'basic',
                include_answer: false,
              }),
              signal: AbortSignal.timeout(15000),
            })
          : await fetch('https://api.search.brave.com/res/v1/web/search?q=connectivity&count=1', {
              headers: { 'X-Subscription-Token': config.search.braveKey, Accept: 'application/json' },
              signal: AbortSignal.timeout(15000),
            });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          status: 'error',
          detail: `${name} rejected the search key (${res.status}): ${text.slice(0, 120)}`,
          cause: 'The search key is invalid or its quota is exhausted.',
          action: 'Check TAVILY_API_KEY / BRAVE_SEARCH_API_KEY.',
        };
      }
      return { status: 'ok', detail: `${name} search key verified with a live query.`, cause: '', action: '' };
    } catch (error) {
      return {
        status: 'error',
        detail: `${name} unreachable: ${error.message}`,
        cause: 'Outbound network access failed.',
        action: 'Retry the check.',
      };
    }
  }

  return { search, verify, name };
}
