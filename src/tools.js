import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getMenu, searchCatalog } from './catalog.js';
import { addSchema, orderId, placeSchema, restaurantId, searchSchema, ShopError } from './schema.js';

const dish = z.object({
  id: z.string(), restaurant_id: z.string(), name: z.string(), veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(), spice_level: z.number(), allergens: z.array(z.string()), price: z.number(),
  prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number(), travel_minutes: z.number(),
});
const restaurant = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), lat: z.number(), lng: z.number(),
  rating: z.number(), open_hours: z.string(), is_open: z.boolean(), price_band: z.number(),
});
const line = dish.extend({ restaurant_name: z.string(), quantity: z.number() });
const cart = z.object({ items: z.array(line), total: z.number(), revision: z.number() });
const order = z.object({
  id: z.string(), status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELED']),
  placed_at: z.number(), total: z.number(), items: z.array(line), address: z.string(),
  eta_minutes: z.number(), simulated: z.boolean(),
});
const preview = z.object({
  confirmation_id: z.string(), expires_at: z.number(), cart, address: z.string(),
  above_default_budget: z.boolean(), requires_amount_confirmation: z.boolean(),
});
const amountConfirmation = z.object({
  status: z.literal('AMOUNT_CONFIRMATION_REQUIRED'), confirmation_id: z.string(), total: z.number(),
});
const placementOutput = order.partial().extend({
  status: z.enum([...order.shape.status.options, 'AMOUNT_CONFIRMATION_REQUIRED']),
  total: z.number(),
  confirmation_id: z.string().optional(),
});
const orderInput = z.object({ order_id: orderId });
const empty = z.object({});

export const tools = {
  search_restaurants: {
    description: 'Find open restaurants and matching dishes with cuisine, diet, allergen, price, rating and delivery-time filters. Dish IDs can be used to build a cart.',
    input: searchSchema, output: z.object({
      restaurants: z.array(restaurant.extend({ dishes: z.array(dish) })),
      total: z.number(), next_offset: z.number().nullable(),
    }),
    readOnly: true,
    run: ({ profile }, input) => searchCatalog(profile, input),
  },
  get_menu: {
    description: 'Look up a restaurant, its open status and full menu. Menu dishes may conflict with preferences. Adding them always rechecks eligibility.',
    input: z.object({ restaurant_id: restaurantId }),
    output: z.object({ restaurant, dishes: z.array(dish) }),
    readOnly: true,
    run: ({ profile }, input) => {
      const menu = getMenu(profile, input.restaurant_id);
      if (!menu) throw new ShopError('Restaurant not found.', 404);
      return menu;
    },
  },
  add_to_cart: {
    description: 'Add a quantity of one dish to the cart. Fails for a closed restaurant, a different city, diet conflict or allergen conflict.',
    input: addSchema, output: cart,
    run: ({ shop }, input) => shop('edit_cart', input),
  },
  view_cart: {
    description: 'Read the caller’s cart, item quantities, prices, total and revision.',
    input: empty, output: cart, readOnly: true,
    run: ({ shop }) => shop('view_cart'),
  },
  preview_order: {
    description: 'Show the current cart, total and delivery address to the user. Ask for explicit consent before placing. The confirmation ID expires in five minutes and is invalidated by cart or profile changes.',
    input: empty, output: preview,
    run: ({ shop }) => shop('preview_order'),
  },
  place_order: {
    description: 'Place a simulated order only after the user approves the preview. Above ₹2,000, the first call returns AMOUNT_CONFIRMATION_REQUIRED and a new ID. Ask again and then send that ID and the approved accepted_total.',
    input: placeSchema, output: z.union([order, amountConfirmation]),
    run: ({ shop }, input) => shop('place_order', input),
  },
  track_order: {
    description: 'Read the simulated delivery status of an order owned by the authenticated user.',
    input: orderInput, output: order, readOnly: true,
    run: ({ shop }, input) => shop('track_order', input),
  },
  cancel_order: {
    description: 'Cancel an order the caller owns before it starts preparing. Repeat calls return the canceled order.',
    input: orderInput, output: order, destructive: true,
    run: ({ shop }, input) => shop('cancel_order', input),
  },
};

export function invoke(context, name, input = {}) {
  const tool = Object.hasOwn(tools, name) ? tools[name] : null;
  if (!tool) throw new ShopError('Unknown tool.', 404, 'TOOL_NOT_FOUND');
  return tool.run(context, tool.input.parse(input));
}

export function handleMcp(request, context) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });
    for (const [name, tool] of Object.entries(tools)) {
      server.registerTool(name, {
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: name === 'place_order' ? placementOutput : tool.output,
        annotations: { readOnlyHint: !!tool.readOnly, destructiveHint: !!tool.destructive,
          idempotentHint: !!tool.readOnly || name === 'cancel_order', openWorldHint: false },
      }, async input => {
        try {
          const result = tool.output.parse(await tool.run(context, input));
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof ShopError
            ? `${error.code}: ${error.message}` : 'The tool could not complete this request.' }] };
        }
      });
    }
    return server;
  }, { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: 16_384 });
  return handler.fetch(request);
}
