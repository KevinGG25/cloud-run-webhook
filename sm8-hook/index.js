import http from 'http';
import { PubSub } from '@google-cloud/pubsub';

const topicName = process.env.PUBSUB_TOPIC || 'sm8-events';
const shared = process.env.WEBHOOK_SHARED_SECRET;

const pubsub = new PubSub();

const srv = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if ((url.pathname !== '/' && url.pathname !== '/hook') || url.searchParams.get('secret') !== shared) {
      res.writeHead(403); return res.end('forbidden');
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    await pubsub.topic(topicName).publishMessage({ data: Buffer.from(body || '{}') });
    res.writeHead(200, {'content-type':'application/json'}); res.end('{"ok":true}');
  } catch (e) {
    res.writeHead(500); res.end('{"ok":false}');
  }
});

srv.listen(process.env.PORT || 8080, () => console.log('sm8-hook listening'));
