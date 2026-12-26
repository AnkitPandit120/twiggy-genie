import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { data, evalToken, mcpClient, request, turn } from './client.mjs';

const mockProfile = { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 };
const returnHeaders = { Origin: 'https://untrusted.example' };
const [token, other] = await Promise.all([evalToken(mockProfile), evalToken(mockProfile)]);
const [mcp, otherClient] = await Promise.all([mcpClient(token), mcpClient(other)]);
const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const result = async (client, name, args) => {
  const reply = await call(client, name, args);
  assert.ok(!reply.isError, `${name}: ${JSON.stringify(reply.content)}`);
  return reply.structuredContent ?? JSON.parse(reply.content[0].text);
};

try {
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart',
  ]);
  for (const tool of tools) assert.ok(tool.outputSchema, `${tool.name} is missing an output schema`);
  assert.equal((await request('/mcp', { headers: returnHeaders })).status, 403);
  assert.equal((await request('/mcp')).status, 401);
  const menu = await result(mcp, 'get_menu', { restaurant_id: 'R001' });
  assert.equal(menu.dishes.length, 25);
  assert(!Object.hasOwn(menu.restaurant, 'description'));
  assert.equal(menu.dishes[0].eta_minutes, menu.dishes[0].prep_minutes + menu.dishes[0].travel_minutes);
  const closed = JSON.parse(await readFile(new URL('../data/restaurants.json', import.meta.url), 'utf8'))
    .find(restaurant => restaurant.city === mockProfile.city && !restaurant.is_open);
  const closedMenu = await result(mcp, 'get_menu', { restaurant_id: closed.id });
  const fails = async (client, name, args, code) => {
    const response = await call(client, name, args);
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, new RegExp(code));
  };
  await fails(mcp, 'add_to_cart', { dish_id: closedMenu.dishes[0].id }, 'RESTAURANT_CLOSED');
  await fails(mcp, 'add_to_cart', { dish_id: menu.dishes.find(dish => dish.veg_type === 'nonveg').id }, 'DIET_CONFLICT');
  await fails(mcp, 'add_to_cart', { dish_id: menu.dishes.find(dish => dish.veg_type === 'veg' && dish.allergens.includes('peanut')).id }, 'ALLERGEN_CONFLICT');
  const search = await result(mcp, 'search_restaurants', { max_price: 300, max_eta_minutes: 30 });
  assert(search.restaurants.length > 0);
  assert(search.restaurants.every(r => r.is_open && r.dishes.every(d => d.price <= 300 && d.eta_minutes <= 30)));
  await result(mcp, 'add_to_cart', { dish_id: 'D0001' });
  assert.equal((await result(otherClient, 'view_cart')).total, 0);
  const stale = await result(mcp, 'preview_order');
  await result(mcp, 'add_to_cart', { dish_id: 'D0001' });
  await fails(mcp, 'place_order', { confirmation_id: stale.confirmation_id }, 'CONFIRMATION_REQUIRED');
  const preview = await result(mcp, 'preview_order');
  await fails(otherClient, 'place_order', { confirmation_id: preview.confirmation_id }, 'CONFIRMATION_REQUIRED');
  const attempts = await Promise.all([
    call(mcp, 'place_order', { confirmation_id: preview.confirmation_id }),
    call(mcp, 'place_order', { confirmation_id: preview.confirmation_id }),
  ]);
  assert.equal(attempts.filter(reply => !reply.isError).length, 1);
  const order = attempts.find(reply => !reply.isError).structuredContent;
  assert.equal(order.status, 'PLACED');
  assert.equal((await data('/api/orders', { token })).length, 1);
  await fails(otherClient, 'track_order', { order_id: order.id }, 'ORDER_NOT_FOUND');
  assert.equal((await result(mcp, 'cancel_order', { order_id: order.id })).status, 'CANCELED');
  await result(mcp, 'add_to_cart', { dish_id: 'D0001', quantity: 10 });
  const expensive = await result(mcp, 'preview_order');
  const recheck = await result(mcp, 'place_order', { confirmation_id: expensive.confirmation_id, accepted_total: 3430 });
  assert.equal(recheck.status, 'AMOUNT_CONFIRMATION_REQUIRED');
  assert.equal((await data('/api/orders', { token })).length, 1);
  await fails(mcp, 'place_order', { confirmation_id: recheck.confirmation_id, accepted_total: 100 }, 'TOTAL_CONFIRMATION_REQUIRED');
  assert.equal((await result(mcp, 'place_order', { confirmation_id: recheck.confirmation_id, accepted_total: recheck.total })).status, 'PLACED');

  const credentials = { email: `test-${crypto.randomUUID()}@example.com`, password: 'test-password-123' };
  const signup = await request('/api/signup', { method: 'POST', body: { ...credentials, profile: mockProfile } });
  assert.equal(signup.status, 201, await signup.text());
  const login = await request('/api/login', { method: 'POST', body: credentials });
  assert.equal(login.status, 200, await login.text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const saved = await data('/api/profile', { headers: { Cookie: cookie } });
  assert.equal(saved.diet, 'veg');
  assert.equal((await request('/api/login', { method: 'POST', body: { ...credentials, password: 'another-password' } })).status, 401);

  const change = await turn(other, 'Something spicy and vegetarian');
  assert.equal(change.intent, 'preview');
  assert.equal((await turn(other, 'make it two')).cart.items[0].quantity, 2);
  const cancel = await turn(other, 'no');
  assert.equal(cancel.intent, 'declined');
  assert.equal((await turn(other, 'yes')).intent, 'clarify');
  console.log('Passed MCP contract, origin/auth, catalogue, guardrails, isolation, concurrent checkout, high-total recheck, accounts and multi-turn chat.');
} finally {
  await Promise.all([mcp.close(), otherClient.close()]);
}
