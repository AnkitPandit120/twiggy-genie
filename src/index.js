import { z } from 'zod';
import { issueToken, userFromToken } from './auth.js';
import { runAgent } from './agent.js';
import { allergens, cities } from './catalog.js';
import { UserShop } from './commerce.js';
import { credentials, profileSchema, signupSchema, ShopError } from './schema.js';
import { handleMcp, invoke, tools } from './tools.js';
import html from '../index.html?raw';
import css from '../public/style.css?raw';
import browser from '../public/app.js?raw';

export { UserShop };

const encoder = new TextEncoder();
const sessionName = 'twiggy_session';
const chatSchema = z.object({ message: z.string().trim().min(1).max(600) });
const fileHeaders = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store', ...fileHeaders, ...headers } });
}

async function body(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw new ShopError('Send application/json.', 415);
  }
  if (Number(request.headers.get('content-length')) > 16_384) throw new ShopError('Request too large.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new ShopError('A JSON request body is required.');
  let size = 0;
  let result = '';
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 16_384) {
      await reader.cancel();
      throw new ShopError('Request too large.', 413);
    }
    result += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(result + decoder.decode()); }
  catch { throw new ShopError('Invalid JSON body.'); }
}

function makeShop(env, id) {
  const stub = env.SHOP.get(env.SHOP.idFromString(id));
  return async (action, input = {}) => {
    const response = await stub.fetch('https://internal/operation', {
      method: 'POST', body: JSON.stringify({ action, input }),
    });
    const result = await response.json();
    if (!response.ok) throw new ShopError(result.error, response.status, result.code);
    return result;
  };
}

function cookieValue(request, value, seconds) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${sessionName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}${secure}`;
}

async function authenticate(request, env, bearerOnly = false) {
  const header = request.headers.get('authorization');
  const bearer = header?.match(/^Bearer ([^ ]+)$/i)?.[1];
  const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${sessionName}=`))?.slice(sessionName.length + 1);
  const id = await userFromToken(env.SESSION_SECRET, header || bearerOnly ? bearer : cookie);
  if (!id) throw new ShopError('Sign in or supply a valid bearer token.', 401, 'UNAUTHORIZED');
  const shop = makeShop(env, id);
  return { id, shop, profile: await shop('profile') };
}

async function session(request, env, kind) {
  const limit = kind === 'eval' ? env.EVAL_RATE : env.SESSION_RATE;
  const key = request.headers.get('cf-connecting-ip') ?? 'local';
  if (limit && !(await limit.limit({ key })).success) {
    throw new ShopError('Too many new sessions. Try again in a minute.', 429, 'RATE_LIMIT');
  }
  const input = await body(request);
  const temporary = kind === 'demo' || kind === 'eval';
  let id;
  let profile;
  if (temporary) {
    id = env.SHOP.newUniqueId().toString();
    profile = await makeShop(env, id)('demo', { profile: profileSchema.parse(input) });
  } else {
    const account = (kind === 'signup' ? signupSchema : credentials).parse(input);
    id = env.SHOP.idFromName(account.email).toString();
    profile = await makeShop(env, id)(kind, account);
  }
  const seconds = temporary ? 3600 : 8 * 3600;
  const token = await issueToken(env.SESSION_SECRET, id, `${seconds}s`);
  if (kind === 'eval') return json({ token });
  return json({ profile }, kind === 'signup' ? 201 : 200, { 'set-cookie': cookieValue(request, token, seconds) });
}

function chatResponse(context, message, env) {
  const stream = new ReadableStream({
    async start(controller) {
      const emit = event => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      try {
        const result = await runAgent(context, message, emit, { ai: env.AI, enableAi: env.ENABLE_AI === 'true' });
        if (!result.cart) result.cart = await context.shop('view_cart');
        emit({ type: 'result', ...result });
      } catch (error) {
        console.error('Genie turn failed', error);
        emit({ type: 'error', message: 'Genie could not complete this turn. Check your cart before retrying.' });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { ...fileHeaders, 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}

const assets = {
  '/': [html, 'text/html'],
  '/style.css': [css, 'text/css'],
  '/app.js': [browser, 'text/javascript'],
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;
    if (['GET', 'HEAD'].includes(method) && Object.hasOwn(assets, pathname)) {
      const [asset, mime] = assets[pathname];
      return new Response(method === 'HEAD' ? null : asset, {
        headers: { ...fileHeaders, 'content-type': `${mime}; charset=utf-8` },
      });
    }

    try {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) throw new ShopError('Origin is not allowed.', 403);
      if (method === 'GET' && pathname === '/api/health') return json({ status: 'ok', app: 'Twiggy Genie' });
      if (method === 'GET' && pathname === '/api/options') return json({ cities, allergens });
      if (method === 'POST' && pathname === '/api/eval/token') return await session(request, env, 'eval');
      if (method === 'POST' && ['/api/signup', '/api/login', '/api/demo'].includes(pathname)) {
        return await session(request, env, pathname.slice(5));
      }
      if (method === 'POST' && pathname === '/api/logout') {
        return json({ ok: true }, 200, { 'set-cookie': cookieValue(request, '', 0) });
      }
      if (!pathname.startsWith('/api/') && pathname !== '/mcp') return json({ error: 'Route not found.' }, 404);
      const context = await authenticate(request, env, pathname === '/mcp');
      if (pathname === '/mcp') return await handleMcp(request, context);
      if (pathname === '/api/mcp/token' && method === 'POST') {
        return json({ token: await issueToken(env.SESSION_SECRET, context.id, '1h') });
      }
      if (pathname === '/api/profile' && method === 'GET') return json(context.profile);
      if (pathname === '/api/profile' && method === 'PUT') {
        return json(await context.shop('update_profile', profileSchema.parse(await body(request))));
      }
      if (pathname === '/api/cart' && method === 'GET') return json(await context.shop('view_cart'));
      if (pathname === '/api/orders' && method === 'GET') return json(await context.shop('orders'));
      if (pathname === '/api/chat' && method === 'POST') {
        const { message } = chatSchema.parse(await body(request));
        return chatResponse(context, message, env);
      }
      const toolName = pathname.startsWith('/api/tools/') ? pathname.slice(11) : '';
      if (method === 'POST' && Object.hasOwn(tools, toolName)) {
        return json(await invoke(context, toolName, await body(request)));
      }
      return json({ error: 'Route not found.' }, 404);
    } catch (error) {
      if (error instanceof ShopError) {
        return json({ error: error.message, code: error.code }, error.status,
          error.status === 401 ? { 'www-authenticate': 'Bearer realm="twiggy-genie"' } : {});
      }
      if (error instanceof z.ZodError) {
        return json({ error: error.issues.map(issue => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ') }, 400);
      }
      console.error('Request failed', error);
      return json({ error: 'The service could not complete your request.' }, 500);
    }
  },
};
