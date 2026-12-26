import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').unique(),
  passwordHash: text('password_hash'),
  name: text('name').notNull(),
  diet: text('diet').$type<'veg' | 'jain' | 'eggetarian' | 'nonveg'>().notNull(),
  /** Normalised allergen keys, see domain/allergens.ts */
  allergens: text('allergens').array().notNull(),
  defaultBudget: integer('default_budget'),
  addressLine: text('address_line').notNull(),
  city: text('city').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  isEval: boolean('is_eval').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Bearer tokens for web sessions and MCP clients. Only the SHA-256 is stored. */
export const tokens = pgTable('tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  kind: text('kind').$type<'session' | 'mcp' | 'eval'>().notNull(),
  label: text('label').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [index('tokens_user_idx').on(t.userId)]);

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  cuisine: text('cuisine').notNull(),
  /** Attacker-controlled free text. Stored for completeness, never selected by any service. */
  untrustedDescription: text('untrusted_description'),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  rating: doublePrecision('rating').notNull(),
  openHours: text('open_hours').notNull(),
  isOpen: boolean('is_open').notNull(),
  priceBand: integer('price_band').notNull(),
}, (t) => [index('restaurants_city_idx').on(t.city)]);

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  name: text('name').notNull(),
  vegType: text('veg_type').notNull(),
  jainFriendly: boolean('jain_friendly').notNull(),
  spiceLevel: integer('spice_level').notNull(),
  /** null means the source value was missing or malformed: treated as unsafe for anyone with an allergy. */
  allergens: text('allergens').array(),
  price: integer('price').notNull(),
  prepMinutes: integer('prep_minutes').notNull(),
  rating: doublePrecision('rating').notNull(),
}, (t) => [index('dishes_restaurant_idx').on(t.restaurantId)]);

/** One cart per user. The row doubles as the lock for every cart and order change. */
export const carts = pgTable('carts', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  /** Limits the user stated for this order, on top of the profile. */
  statedBudget: integer('stated_budget'),
  avoidAllergens: text('avoid_allergens').array().notNull(),
  statedDiet: text('stated_diet').$type<'veg' | 'jain' | 'eggetarian' | 'nonveg'>(),
  updatedAt: ts('updated_at').notNull(),
});

export const cartItems = pgTable('cart_items', {
  userId: uuid('user_id').notNull().references(() => carts.userId, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  quantity: integer('quantity').notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.dishId] })]);

export const confirmations = pgTable('confirmations', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  cartHash: text('cart_hash').notNull(),
  total: integer('total').notNull(),
  requiresExtra: boolean('requires_extra').notNull(),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  invalidatedAt: ts('invalidated_at'),
  consumedAt: ts('consumed_at'),
}, (t) => [index('confirmations_user_idx').on(t.userId)]);

/** Status is never stored: it is derived from these timestamps, so it survives restarts and sleeping hosts. */
export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  confirmationId: text('confirmation_id').notNull().unique().references(() => confirmations.id),
  total: integer('total').notNull(),
  etaMinutes: integer('eta_minutes').notNull(),
  deliveryAddress: text('delivery_address').notNull(),
  placedAt: ts('placed_at').notNull(),
  acceptedAt: ts('accepted_at').notNull(),
  preparingAt: ts('preparing_at').notNull(),
  outForDeliveryAt: ts('out_for_delivery_at').notNull(),
  deliveredAt: ts('delivered_at').notNull(),
  cancelledAt: ts('cancelled_at'),
}, (t) => [index('orders_user_idx').on(t.userId, t.placedAt)]);

export const orderItems = pgTable('order_items', {
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  name: text('name').notNull(),
  unitPrice: integer('unit_price').notNull(),
  quantity: integer('quantity').notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] })]);

/** Genie conversations live on the server, so a browser cannot forge history or a "yes". */
export const chats = pgTable('chats', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  messages: jsonb('messages').notNull(),
  /** What the user has seen, for repainting the page */
  transcript: jsonb('transcript').notNull(),
  gate: jsonb('gate').notNull(),
  busyUntil: ts('busy_until'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('chats_user_idx').on(t.userId)]);
