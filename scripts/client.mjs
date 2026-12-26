import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export const base = new URL(process.env.BASE_URL || 'http://127.0.0.1:8787');

export async function request(path, { token, method = 'GET', body, headers = {} } = {}) {
  return fetch(new URL(path, base), {
    method,
    headers: {
      ...headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body == null ? {} : { 'content-type': 'application/json' }),
    },
    ...(body == null ? {} : { body: JSON.stringify(body) }),
  });
}

export async function data(path, options) {
  const response = await request(path, options);
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
  return response.json();
}

export async function evalToken(profile) {
  return (await data('/api/eval/token', { method: 'POST', body: profile })).token;
}

export async function mcpClient(token) {
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-genie-check', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

export async function turn(token, message) {
  const response = await request('/api/chat', { token, method: 'POST', body: { message } });
  if (!response.ok) throw new Error(`Chat returned ${response.status}: ${await response.text()}`);
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  const result = events.find(event => event.type === 'result');
  if (!result) throw new Error(events.find(event => event.type === 'error')?.message ?? 'Genie produced no result.');
  return { ...result, toolCalls: events.filter(event => event.type === 'tool' && event.status === 'running').length };
}
