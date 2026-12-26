import { z } from 'zod';
import { cities, cuisines, allergens, normalizeAllergen } from './catalog.js';

export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergen = z.string().trim().max(25).transform(normalizeAllergen).pipe(z.enum(allergens));
const city = z.enum(cities);
export const profileSchema = z.object({
  city,
  address: z.string().trim().max(250).default(''),
  diet: diet.default('nonveg'),
  allergens: z.array(allergen).max(12).default([]),
  budget: z.number().int().min(1).max(100_000).default(500),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).refine(profile => (profile.lat == null) === (profile.lng == null), 'Provide both coordinates together.');

export const credentials = z.object({
  email: z.email().max(160).transform(email => email.toLowerCase()),
  password: z.string().min(10).max(128),
});
export const signupSchema = credentials.extend({ profile: profileSchema });
export const restaurantId = z.string().regex(/^R\d{3}$/);
export const dishId = z.string().regex(/^D\d{4}$/);
export const orderId = z.string().regex(/^T[A-F0-9]{16}$/i).transform(id => id.toUpperCase());
export const quantity = z.number().int().min(1).max(30);
export const searchSchema = z.object({
  query: z.string().trim().max(100).optional(),
  city: city.optional(),
  cuisine: z.enum(cuisines).optional(),
  diet: diet.optional(),
  exclude_allergens: z.array(allergen).max(12).optional(),
  restaurant_id: restaurantId.optional(),
  exclude_dish_ids: z.array(dishId).max(30).optional(),
  max_price: z.number().nonnegative().optional().describe('Maximum price of one dish, in rupees'),
  max_eta_minutes: z.number().int().positive().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  min_spice: z.number().int().min(1).max(5).optional(),
  max_spice: z.number().int().min(1).max(5).optional(),
  open_only: z.boolean().optional(),
  light: z.boolean().optional(),
  limit: z.number().int().min(1).max(20).optional(),
  offset: z.number().int().min(0).max(120).optional(),
});

export const addSchema = z.object({ dish_id: dishId, quantity: quantity.default(1) });
export const placeSchema = z.object({
  confirmation_id: z.uuid(),
  accepted_total: z.number().int().positive().optional()
    .describe('After a high-value recheck, supply the exact total along with the new confirmation ID.'),
});

export class ShopError extends Error {
  constructor(message, status = 400, code = 'INVALID_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}
