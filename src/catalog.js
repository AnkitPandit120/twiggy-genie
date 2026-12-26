import dishes from '../data/dishes.json' with { type: 'json' };
import restaurants from '../data/restaurants.json' with { type: 'json' };

export const cityCenters = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};
export const cities = Object.keys(cityCenters);
export const cuisines = [...new Set(restaurants.map(restaurant => restaurant.cuisine))];
export const allergens = ['peanut', 'tree_nut', 'soy', 'gluten', 'dairy', 'egg', 'shellfish'];

const aliases = {
  peanuts: 'peanut', nuts: 'tree_nut', 'tree nuts': 'tree_nut',
  milk: 'dairy', eggs: 'egg', prawns: 'shellfish', wheat: 'gluten',
};
export const normalizeAllergen = value => aliases[value.toLowerCase()] ?? value.toLowerCase();
export const normalize = value => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const restaurantsById = new Map(restaurants.map(({ description, ...restaurant }) => [restaurant.id, restaurant]));
const dishesById = new Map(dishes.map(dish => [dish.id, dish]));
const menus = Map.groupBy(dishes, dish => dish.restaurant_id);

export const findDish = id => dishesById.get(id);
export const findRestaurant = id => restaurantsById.get(id);
export const dishNames = [...new Set(dishes.map(dish => normalize(dish.name.split(' (')[0])))];

export function dietAllows(dish, diet) {
  if (diet === 'jain') return dish.veg_type === 'veg' && dish.jain_friendly;
  if (diet === 'veg') return dish.veg_type === 'veg';
  if (diet === 'eggetarian') return dish.veg_type !== 'nonveg';
  return true;
}

export function effectiveAllergens(dish) {
  const declared = new Set(dish.allergens.map(normalizeAllergen));
  // Explicit ingredient names cover a few omissions in the synthetic metadata.
  if (/\bpeanut\b/i.test(dish.name)) declared.add('peanut');
  if (/\b(egg)\b/i.test(dish.name) || dish.veg_type === 'egg') declared.add('egg');
  if (/\b(prawn|crab|shrimp)\b/i.test(dish.name)) declared.add('shellfish');
  if (/\b(paneer|butter|custard|rasmalai)\b/i.test(dish.name)) declared.add('dairy');
  return [...declared];
}

export function dishView(dish, profile) {
  const restaurant = findRestaurant(dish.restaurant_id);
  const [cityLat, cityLng] = cityCenters[profile.city];
  const [lat, lng] = [profile.lat ?? cityLat, profile.lng ?? cityLng];
  const radians = angle => angle * Math.PI / 180;
  const a = Math.sin(radians(restaurant.lat - lat) / 2) ** 2
    + Math.cos(radians(lat)) * Math.cos(radians(restaurant.lat))
    * Math.sin(radians(restaurant.lng - lng) / 2) ** 2;
  const distance = 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  const travel_minutes = Math.max(4, Math.ceil(distance * 2));
  return {
    ...dish,
    allergens: effectiveAllergens(dish),
    eta_minutes: dish.prep_minutes + travel_minutes,
    travel_minutes,
  };
}

export function getMenu(profile, restaurantId) {
  const restaurant = findRestaurant(restaurantId);
  if (!restaurant) return null;
  return { restaurant, dishes: (menus.get(restaurantId) ?? []).map(dish => dishView(dish, profile)) };
}

export function searchCatalog(profile, filters) {
  const searchCity = filters.city ?? profile.city;
  const searchProfile = searchCity === profile.city ? profile : { city: searchCity };
  const blocked = new Set([...profile.allergens, ...(filters.exclude_allergens ?? [])]);
  const query = normalize(filters.query ?? '');
  const results = [];

  for (const restaurant of restaurantsById.values()) {
    if (restaurant.city !== searchCity || (filters.open_only !== false && !restaurant.is_open)) continue;
    if (filters.restaurant_id && restaurant.id !== filters.restaurant_id) continue;
    if (filters.cuisine && normalize(restaurant.cuisine) !== normalize(filters.cuisine)) continue;
    if (restaurant.rating < (filters.min_rating ?? 0)) continue;

    const restaurantMatches = normalize(restaurant.name).includes(query);
    const matching = [];
    for (const rawDish of menus.get(restaurant.id) ?? []) {
      if ((filters.exclude_dish_ids ?? []).includes(rawDish.id)) continue;
      if (!restaurantMatches && !normalize(rawDish.name).includes(query)) continue;
      if (!dietAllows(rawDish, profile.diet) || !dietAllows(rawDish, filters.diet)) continue;
      if (rawDish.price > (filters.max_price ?? Infinity)) continue;
      if (rawDish.spice_level < (filters.min_spice ?? 1) || rawDish.spice_level > (filters.max_spice ?? 5)) continue;
      if (filters.light && !/salad|khichdi|idli|upma|rice|chaat/i.test(rawDish.name)) continue;
      const dish = dishView(rawDish, searchProfile);
      if (dish.allergens.some(allergen => blocked.has(allergen))) continue;
      if (dish.eta_minutes > (filters.max_eta_minutes ?? Infinity)) continue;
      matching.push(dish);
    }
    matching.sort((a, b) => (b.rating - a.rating) || (a.eta_minutes - b.eta_minutes) || (a.price - b.price));
    if (matching.length) results.push({ ...restaurant, dishes: matching.slice(0, 8) });
  }

  results.sort((a, b) => (b.dishes[0].rating - a.dishes[0].rating) || (a.dishes[0].eta_minutes - b.dishes[0].eta_minutes));
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 8;
  return { restaurants: results.slice(offset, offset + limit), total: results.length,
    next_offset: offset + limit < results.length ? offset + limit : null };
}
