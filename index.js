import express from 'express';
import bodyParser from 'body-parser';
import {PubSub} from '@google-cloud/pubsub';
import {SecretManagerServiceClient} from '@google-cloud/secret-manager';

const app = express();
app.use(bodyParser.raw({ type: '*/*' }));

const MODE = process.env.MODE || 'pubsub';
const TOPIC = process.env.PUBSUB_TOPIC || '';
const SECRET_NAME = process.env.SECRET_NAME || 'sm8-webhook-secret'; // <— use SECRET_NAME
const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || process.env.PROJECT_ID;

const pubsub = new PubSub();
const sm = new SecretManagerServiceClient();

let cachedSecret = null;
let cachedAt = 0;
const SECRET_TTL_MS = 60_000;

async function getSharedSecret() {
  const now = Date.now();
  if (cachedSecret && now - cachedAt < SECRET_TTL_MS) return cachedSecret;
  const name = `projects/${PROJECT_ID}/secrets/${SECRET_NAME}/versions/latest`;
  const [version] = await sm.accessSecretVersion({ name });
  const val = version.payload?.data?.toString('utf8') || '';
  cachedSecret = val.trim();
  cachedAt = now;
  return cachedSecret;
}

app.post('/', async (req, res) => {
  try {
    const expected = await getSharedSecret();
    const provided = String(req.query.secret || '').trim();
    if (!expected || provided !== expected) return res.status(403).json({ ok:false, error:'forbidden' });

    const event = { headers: req.headers, body: req.body.toString('utf8'), received_at: new Date().toISOString() };

    if (MODE === 'pubsub') {
      if (!TOPIC) return res.status(500).json({ ok:false, error:'PUBSUB_TOPIC not set' });
      await pubsub.topic(TOPIC).publishMessage({ data: Buffer.from(JSON.stringify(event)) });
      return res.json({ ok:true, queued:true });
    }
    console.log('event', event);
    return res.json({ ok:true });
  } catch (e) {
    console.error('handler error', e);
    return res.status(500).json({ ok:false, error:String(e) });
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`listening on :${port}`));
