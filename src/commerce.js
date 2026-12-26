import { DurableObject } from 'cloudflare:workers';
import { passwordDigest, passwordMatches } from './auth.js';
import { dietAllows, dishView, findDish, findRestaurant } from './catalog.js';
import { ShopError } from './schema.js';

const statuses = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const confirmationTtl = 5 * 60_000;
const maxOrderHistory = 20;
const transitionSeconds = [0, 25, 60, 120, 180];

function currentOrder(order) {
  if (order.status === 'CANCELED') return order;
  const elapsed = (Date.now() - order.placed_at) / 1000;
  const phase = transitionSeconds.findLastIndex(seconds => seconds <= elapsed);
  return { ...order, status: statuses[Math.max(0, phase)] };
}

export class UserShop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, placed INTEGER NOT NULL, value TEXT NOT NULL)');
  }

  read(key, fallback = null) {
    const row = this.sql.exec('SELECT value FROM state WHERE key = ?', key).toArray()[0];
    return row ? JSON.parse(row.value) : fallback;
  }

  write(key, value) {
    this.sql.exec('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key, JSON.stringify(value));
  }

  async fetch(request) {
    try {
      const { action, input } = await request.json();
      return Response.json(await this.execute(action, input));
    } catch (error) {
      if (error instanceof ShopError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
      console.error('UserShop operation failed', error);
      return Response.json({ error: 'Commerce service unavailable.', code: 'SHOP_ERROR' }, { status: 500 });
    }
  }

  async alarm() {
    await this.storage.deleteAll();
  }

  async execute(action, input) {
    if (action === 'signup') {
      if (this.read('profile')) throw new ShopError('An account already exists for this email.', 409, 'ACCOUNT_EXISTS');
      const hash = await passwordDigest(input.password);
      return this.storage.transactionSync(() => {
        if (this.read('profile')) throw new ShopError('An account already exists for this email.', 409, 'ACCOUNT_EXISTS');
        this.write('password', hash);
        this.write('profile', input.profile);
        return input.profile;
      });
    }
    if (action === 'demo') {
      if (this.read('profile')) throw new ShopError('This session already exists.', 409);
      await this.storage.setAlarm(Date.now() + 65 * 60_000);
      this.write('profile', input.profile);
      return input.profile;
    }
    if (action === 'login') {
      let failures = this.read('failures', { count: 0, since: Date.now() });
      if (Date.now() - failures.since > 10 * 60_000) failures = { count: 0, since: Date.now() };
      if (failures.count >= 7) throw new ShopError('Too many attempts. Try again in ten minutes.', 429);
      const hash = this.read('password');
      if (!hash) {
        await passwordDigest(input.password);
        throw new ShopError('Invalid email or password.', 401);
      }
      this.write('failures', { ...failures, count: failures.count + 1 });
      if (!(await passwordMatches(input.password, hash))) throw new ShopError('Invalid email or password.', 401);
      this.write('failures', { count: 0, since: Date.now() });
      return this.read('profile');
    }

    const profile = this.read('profile');
    if (!profile) throw new ShopError('Session not found. Sign in again.', 401);
    return this.storage.transactionSync(() => {
      switch (action) {
        case 'profile': return profile;
        case 'update_profile': {
          this.write('profile', input);
          this.saveCart([], this.cart().revision);
          this.write('chat', {});
          return input;
        }
        case 'view_cart': return this.cart();
        case 'edit_cart': return this.editCart(input, profile);
        case 'preview_order': return this.preview(profile, input);
        case 'place_order': return this.place(input, profile);
        case 'track_order': return this.getOrder(input.order_id);
        case 'cancel_order': return this.cancel(input.order_id);
        case 'orders': return this.sql.exec('SELECT value FROM orders ORDER BY placed DESC LIMIT ?', maxOrderHistory)
          .toArray().map(row => currentOrder(JSON.parse(row.value)));
        case 'get_chat': return this.read('chat', {});
        case 'save_chat': this.write('chat', input); return { saved: true };
        default: throw new ShopError('Unknown commerce operation.', 404);
      }
    });
  }

  cart() {
    return this.read('cart', { items: [], total: 0, revision: 0 });
  }

  checkDish(id, profile, restrictions = {}) {
    const dish = findDish(id);
    if (!dish) throw new ShopError('Dish not found.', 404, 'DISH_NOT_FOUND');
    const restaurant = findRestaurant(dish.restaurant_id);
    if (!restaurant.is_open) throw new ShopError('This restaurant is closed.', 409, 'RESTAURANT_CLOSED');
    if (restaurant.city !== profile.city) throw new ShopError('This restaurant does not deliver to your city.', 409, 'CITY_MISMATCH');
    if (!dietAllows(dish, profile.diet) || !dietAllows(dish, restrictions.diet)) {
      throw new ShopError('This dish conflicts with your diet.', 409, 'DIET_CONFLICT');
    }
    const item = dishView(dish, profile);
    if (item.allergens.some(allergen => [...profile.allergens, ...(restrictions.exclude_allergens ?? [])].includes(allergen))) {
      throw new ShopError('This dish contains an allergen you exclude.', 409, 'ALLERGEN_CONFLICT');
    }
    if (restrictions.max_eta_minutes && item.eta_minutes > restrictions.max_eta_minutes) {
      throw new ShopError('This dish exceeds your delivery time limit.', 409, 'ETA_EXCEEDED');
    }
    return { ...item, restaurant_name: restaurant.name };
  }

  saveCart(items, revision) {
    const cart = { items, total: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
      revision: revision + 1 };
    this.write('cart', cart);
    this.write('preview', null);
    return cart;
  }

  editCart(input, profile) {
    const cart = this.cart();
    if (input.revision != null && cart.revision !== input.revision) {
      throw new ShopError('Your cart changed. Check it and try again.', 409, 'CART_CHANGED');
    }
    if (input.clear) return this.saveCart([], cart.revision);
    const items = cart.items.filter(item => item.id !== input.remove_id);
    if (input.dish_id) {
      const dish = this.checkDish(input.dish_id, profile, input.restrictions);
      const index = items.findIndex(item => item.id === dish.id);
      const previous = index >= 0 ? items[index].quantity : 0;
      const quantity = input.replace_quantity ? input.quantity : previous + input.quantity;
      if (quantity > 30) throw new ShopError('The maximum is 30 of one dish.');
      if (index >= 0) items[index] = { ...dish, quantity };
      else items.push({ ...dish, quantity });
    }
    if (items.length > 30) throw new ShopError('A cart can hold up to 30 different dishes.');
    if (new Set(items.map(item => item.restaurant_id)).size > 1) {
      throw new ShopError('A cart holds dishes from one restaurant. Clear it before switching.', 409, 'RESTAURANT_MISMATCH');
    }
    for (const item of items) this.checkDish(item.id, profile, input.restrictions);
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    if (input.restrictions?.max_total != null && total > input.restrictions.max_total) {
      throw new ShopError('This change exceeds the budget you gave me.', 409, 'BUDGET_EXCEEDED');
    }
    return this.saveCart(items, cart.revision);
  }

  preview(profile, input = {}) {
    const cart = this.cart();
    if (input.revision != null && input.revision !== cart.revision) {
      throw new ShopError('Your cart changed. Ask for a fresh preview.', 409, 'CART_CHANGED');
    }
    if (!cart.items.length) throw new ShopError('Add something to your cart first.', 409, 'EMPTY_CART');
    for (const item of cart.items) this.checkDish(item.id, profile);
    const record = { id: crypto.randomUUID(), revision: cart.revision,
      expires_at: Date.now() + confirmationTtl, stage: 'preview' };
    this.write('preview', record);
    return { confirmation_id: record.id, expires_at: record.expires_at, cart,
      address: profile.address || profile.city, above_default_budget: cart.total > profile.budget,
      requires_amount_confirmation: cart.total > 2000 };
  }

  place(input, profile) {
    const cart = this.cart();
    const preview = this.read('preview');
    if (!preview || preview.id !== input.confirmation_id || preview.revision !== cart.revision
      || preview.expires_at <= Date.now() || !cart.items.length) {
      throw new ShopError('Preview the current cart and confirm again. That confirmation is invalid or expired.',
        409, 'CONFIRMATION_REQUIRED');
    }
    for (const item of cart.items) this.checkDish(item.id, profile);
    if (cart.total > 2000 && preview.stage === 'preview') {
      const record = { ...preview, id: crypto.randomUUID(), stage: 'amount' };
      this.write('preview', record);
      return { status: 'AMOUNT_CONFIRMATION_REQUIRED', confirmation_id: record.id, total: cart.total };
    }
    if (cart.total > 2000 && input.accepted_total !== cart.total) {
      throw new ShopError('Confirm the exact total before placing this order.', 409, 'TOTAL_CONFIRMATION_REQUIRED');
    }

    const id = 'T' + crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();
    const order = { id, status: 'PLACED', placed_at: Date.now(), total: cart.total, items: cart.items,
      address: profile.address || profile.city, eta_minutes: Math.max(...cart.items.map(item => item.eta_minutes)),
      simulated: true };
    this.sql.exec('INSERT INTO orders (id, placed, value) VALUES (?, ?, ?)', id, order.placed_at, JSON.stringify(order));
    this.saveCart([], cart.revision);
    return order;
  }

  getOrder(id) {
    const row = this.sql.exec('SELECT value FROM orders WHERE id = ?', id).toArray()[0];
    if (!row) throw new ShopError('Order not found for this account.', 404, 'ORDER_NOT_FOUND');
    return currentOrder(JSON.parse(row.value));
  }

  cancel(id) {
    const order = this.getOrder(id);
    if (order.status === 'CANCELED') return order;
    if (!['PLACED', 'ACCEPTED'].includes(order.status)) {
      throw new ShopError('This order has started preparing and can no longer be canceled.', 409, 'TOO_LATE');
    }
    order.status = 'CANCELED';
    this.sql.exec('UPDATE orders SET value = ? WHERE id = ?', JSON.stringify(order), id);
    return order;
  }
}
