import '../app/lib/load-env.js';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from '../app/app.js';
import { sweepRatings } from '../app/lib/ratings.js';

const app = createApp({ serveStatic: serveStatic({ root: './' }) });
const port = Number(process.env.PORT || 3000);

// 评分待删除倒计时的定时清道夫；读取路径上还有一次惰性判定。
const timer = setInterval(() => {
  sweepRatings().catch((error) => console.error('rating sweep failed', error));
}, 5 * 60 * 1000);
timer.unref?.();

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`newikidot listening on http://localhost:${info.port}`);
});
