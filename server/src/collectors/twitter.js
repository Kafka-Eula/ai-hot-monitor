import { config } from '../config.js';
import { fetchJson } from '../util/http.js';
import { normItem, withinWindow } from './normalize.js';

/**
 * 配置 SORSA_API_KEY 时只使用 Sorsa，否则保留旧接口。
 * 两种模式都遵守 TWITTER_MAX_CALLS_PER_SCAN，按查询消耗额度。
 */
async function search(query, sorsaKey) {
  if (!sorsaKey) {
    return fetchJson(
      `https://api.twitterapi.io/twitter/tweet/advanced_search?query=${encodeURIComponent(query)}&queryType=Top&cursor=`,
      { timeout: 20000, headers: { 'X-API-Key': config.twitter.apiKey } }
    );
  }
  const response = await fetch('https://api.sorsa.io/v3/search-tweets', {
    method: 'POST',
    headers: { ApiKey: sorsaKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, order: 'popular' }),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Sorsa HTTP ${response.status}`);
  return response.json();
}

export async function collect(ctx) {
  const sorsaKey = process.env.SORSA_API_KEY?.trim();
  if (!sorsaKey && !config.twitter.apiKey) {
    ctx.log('twitter', '-', '未配置 SORSA_API_KEY 或 TWITTERAPI_IO_KEY，跳过');
    return [];
  }
  let budget = config.twitter.maxCallsPerScan;
  const out = [];
  const since = Math.floor((ctx.windowStartMs ?? Date.now() - 3 * 3600e3) / 1000);
  for (const q of ctx.allQueries) {
    if (budget <= 0) break;
    budget--;
    try {
      const query = `"${q}" min_faves:20 lang:en since_time:${since}`;
      const j = await search(query, sorsaKey);
      let count = 0;
      for (const t of (j.tweets || []).slice(0, 8)) {
        if (t.isReply || t.is_reply) continue;
        const username = t.user?.username || t.user?.screenName || t.author?.userName;
        const text = t.full_text || t.text || '';
        const it = normItem({
          source: 'twitter',
          url: t.url || (t.id ? `https://x.com/${username || 'i'}/status/${t.id}` : ''),
          title: text.replace(/\s+/g, ' ').slice(0, 280),
          summary: text.slice(0, 800),
          author: username ? `@${username}` : '',
          published_at: t.created_at || t.createdAt,
          metrics: {
            likes: t.likes_count ?? t.likeCount,
            rts: t.retweet_count ?? t.retweetCount,
            views: t.view_count ?? t.viewCount,
            replies: t.reply_count ?? t.replyCount,
          },
        });
        if (it) {
          out.push(it);
          count++;
        }
      }
      ctx.log('twitter', q, `${count} tweets`);
    } catch (e) {
      ctx.log('twitter', q, e.message);
    }
  }
  return out.filter((it) => withinWindow(it, ctx.sinceIso)).slice(0, 60);
}
